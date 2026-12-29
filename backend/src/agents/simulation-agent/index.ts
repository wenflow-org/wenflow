/**
 * Simulation Orchestrator Agent - 编排器代理（单轨 blackbox-api）
 *
 * 真正的编排逻辑在 modules/virtual-lab/blackbox-runner.ts。
 */

import { randomUUID as uuidv4 } from 'crypto';
import prisma from '../../config/database';
import { logger } from '../../utils/logger';
import { AgentDefinition, AgentContext, AgentInput, AgentOutput } from '../protocol';
import blackboxVirtualLearnerRunner from '../../modules/virtual-lab/blackbox-runner';

export const simulationOrchestratorAgentDefinition: AgentDefinition = {
  id: 'simulation-agent',
  name: '虚拟用户模拟编排器',
  version: '2.0.0',
  type: 'custom',
  category: 'simulation',
  description: '编排虚拟用户黑盒模拟流程：Goal对话 → Path生成 → Learning阶段 → 课后评估与复习。',
  capabilities: [
    'goal-simulation',
    'path-simulation',
    'learning-simulation',
    'evaluation'
  ],
  // 文档性元数据：不参与运行时分发（blackbox-runner 直接执行，不经过事件总线）
  subscribes: [],
  // 文档性元数据：不参与运行时发布（当前无 dispatch/emit 消费链）
  publishes: ['simulation:completed', 'simulation:failed'],
  inputSchema: {
    type: 'object',
    properties: {
      type: { type: 'string', enum: ['single-step', 'observe'] },
      goal: { type: 'string', description: '模拟目标' },
      metadata: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', description: '模拟会话ID' },
          userId: { type: 'string', description: '虚拟用户ID' }
        }
      }
    },
    required: ['type']
  },
  outputSchema: {
    type: 'object',
    properties: {
      success: { type: 'boolean' },
      userVisible: { type: 'string', description: '用户可见的执行结果' },
      internal: {
        type: 'object',
        properties: {
          stage: { type: 'string' },
          results: { type: 'array' }
        }
      }
    }
  },
  stats: {
    callCount: 0,
    successRate: 0,
    avgLatency: 0
  }
};

async function readExpectedTraceCount(sessionId: string): Promise<number> {
  const row = await prisma.virtual_sessions.findUnique({
    where: { id: sessionId },
    select: { stageResults: true },
  });
  if (!row?.stageResults) return 0;
  try {
    const parsed = JSON.parse(row.stageResults) as { blackbox?: { publicTrace?: unknown[] } };
    return Array.isArray(parsed.blackbox?.publicTrace) ? parsed.blackbox.publicTrace.length : 0;
  } catch {
    return 0;
  }
}

export async function simulationOrchestratorAgentHandler(
  input: AgentInput,
  context: AgentContext
): Promise<AgentOutput> {
  const startTime = Date.now();
  const traceId = context.metadata?.traceId || uuidv4();

  try {
    const operationType = input.type as string;
    const sessionId = input.metadata?.sessionId as string;
    const operatorId = (input.metadata?.userId || context.userId || 'simulation-agent') as string;

    logger.info('[simulation-agent] 开始执行', { traceId, operationType, sessionId, operatorId });

    if (!sessionId) {
      return {
        success: false,
        error: { code: 'INVALID_INPUT', message: '缺少 sessionId' },
        metadata: {
          agentId: 'simulation-agent',
          agentName: '虚拟用户模拟编排器',
          agentType: 'custom',
          confidence: 0,
          generatedAt: new Date().toISOString()
        }
      };
    }

    const expectedTraceCount = await readExpectedTraceCount(sessionId);
    const commandId = `sim-agent-${operationType}-${Date.now()}-${uuidv4().slice(0, 8)}`;
    let stage = 'unknown';
    let result: unknown;

    if (operationType === 'single-step') {
      const cmd = await blackboxVirtualLearnerRunner.runCommand(
        { sessionId, operatorId, commandId, kind: 'step', request: {}, expectedTraceCount },
        () => blackboxVirtualLearnerRunner.autoStep(sessionId, operatorId)
      );
      result = cmd.result;
      stage = (cmd.result as { result?: { observation?: { stage?: string } } } | undefined)?.result?.observation?.stage || 'unknown';
    } else if (operationType === 'observe') {
      const cmd = await blackboxVirtualLearnerRunner.runCommand(
        { sessionId, operatorId, commandId, kind: 'observe', request: {}, expectedTraceCount },
        () => blackboxVirtualLearnerRunner.observe(sessionId, operatorId)
      );
      result = cmd.result;
      stage = (cmd.result as { observation?: { stage?: string } } | undefined)?.observation?.stage || 'unknown';
    } else {
      return {
        success: false,
        error: { code: 'INVALID_OPERATION', message: `未知的操作类型: ${operationType}` },
        metadata: {
          agentId: 'simulation-agent',
          agentName: '虚拟用户模拟编排器',
          agentType: 'custom',
          confidence: 0,
          generatedAt: new Date().toISOString()
        }
      };
    }

    const duration = Date.now() - startTime;
    logger.info('[simulation-agent] 执行完成', { traceId, operationType, duration, stage });

    return {
      success: true,
      userVisible: `模拟操作 ${operationType} 执行成功`,
      internal: {
        core: {
          stage,
          confidence: 0.9,
          isCompleted: false
        },
        result
      },
      schemaVersion: 'agent-output-v1',
      metadata: {
        agentId: 'simulation-agent',
        agentName: '虚拟用户模拟编排器',
        agentType: 'custom',
        confidence: 0.9,
        generatedAt: new Date().toISOString()
      }
    };
  } catch (error) {
    const duration = Date.now() - startTime;
    const message = error && typeof error === 'object'
      && typeof (error as { message?: unknown }).message === 'string'
      ? (error as { message: string }).message
      : String(error);
    logger.error('[simulation-agent] 执行失败', { traceId, error: message, duration });

    return {
      success: false,
      error: { code: 'ORCHESTRATOR_ERROR', message },
      schemaVersion: 'agent-output-v1',
      metadata: {
        agentId: 'simulation-agent',
        agentName: '虚拟用户模拟编排器',
        agentType: 'custom',
        confidence: 0,
        generatedAt: new Date().toISOString()
      }
    };
  }
}
