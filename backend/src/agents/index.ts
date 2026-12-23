/**
 * Agents 入口文件
 *
 * 统一导出所有 Agent
 */

// 协议
export { 
  AgentType, 
  AgentCategory, 
  AgentInput, 
  AgentOutput, 
  AgentDefinition,
  AgentContext,
  AgentExecutionRequest,
  AgentExecutionResult,
  LearningSignal,
  ProgressMetrics
} from './protocol';

// Path Agent
export { pathAgentDefinition, pathAgentHandler as pathAgentHandlerFn } from '../skills/path-planning';

// Goal Conversation Agent
export {
  goalConversationAgentDefinition,
  goalConversationAgentHandler,
  runGoalConversationAgent
} from '../skills/goal-conversation';

// User Profile Agent
export {
  learnerModelAgentDefinition,
  learnerModelAgentHandler as learnerModelAgentHandlerFn,
  LearnerModelAgent,
  learnerModelAgent
} from './profile-learner-model-agent';

export {
  teachingTurnAgentDefinition,
  teachingTurnAgentHandler,
} from '../skills/teaching-turn';

export {
  sessionWrapupAgentDefinition,
  sessionWrapupAgent,
  sessionWrapupAgentHandler,
} from '../skills/teaching-wrapup';

// Simulation Orchestrator Agent
export {
  simulationOrchestratorAgentDefinition,
  simulationOrchestratorAgentHandler,
  simulationOrchestrator
} from './simulation-agent';

// 所有 Agent 定义
import type { AgentDefinition, AgentInput, AgentContext, AgentOutput } from './protocol';
import { pathAgentDefinition, pathAgentHandler as pathAgentHandlerFn } from '../skills/path-planning';
import { learnerModelAgentDefinition, learnerModelAgentHandler as learnerModelAgentHandlerFn } from './profile-learner-model-agent';
import { goalConversationAgentDefinition, goalConversationAgentHandler } from '../skills/goal-conversation';
import { teachingTurnAgentDefinition, teachingTurnAgentHandler } from '../skills/teaching-turn';
import { peerAgentDefinition, peerAgentHandler } from '../skills/teaching-peer-reinforcement';
import { sessionWrapupAgentDefinition, sessionWrapupAgentHandler } from '../skills/teaching-wrapup';
import { simulationOrchestratorAgentDefinition, simulationOrchestratorAgentHandler } from './simulation-agent';
import { getAgentManifest } from '../services/agents/agent-manifest.service';
import { logger } from '../utils/logger';

export const allAgentDefinitions: AgentDefinition[] = [
  pathAgentDefinition,
  learnerModelAgentDefinition,
  goalConversationAgentDefinition,
  teachingTurnAgentDefinition,
  peerAgentDefinition,
  sessionWrapupAgentDefinition,
  simulationOrchestratorAgentDefinition
];

type AgentHandler = {
  bivarianceHack(input: unknown, context: unknown): Promise<unknown>;
}['bivarianceHack'];

export const agentHandlers: Record<string, AgentHandler> = {
  'skill:path-planning': pathAgentHandlerFn,
  'skill:profile-learner-model': learnerModelAgentHandlerFn,
  'skill:goal-conversation': goalConversationAgentHandler,
  'skill:teaching-turn': teachingTurnAgentHandler,
  'skill:teaching-peer-reinforcement': peerAgentHandler,
  'skill:teaching-wrapup': sessionWrapupAgentHandler,
  'simulation-agent': simulationOrchestratorAgentHandler
};

/**
 * 注册所有官方 Agent 到 Gateway
 *
 * 真理源：agent-manifest.service.ts。`allAgentDefinitions` 必须与 manifest 中
 * runtimeEnabled 的条目对齐——manifest 缺失或 runtimeEnabled=false 的不注册。
 * 注意：核心 LLM 能力单元（goal/path/teaching/peer/wrapup）在 manifest 里 kind='skill'，
 * 业务主链通过 skills/executeSkill 调用并计入 skill_registrations 统计；
 * 此处的 gateway.registerAgent 仅用于 gateway 侧 agent-registry 的可发现性。
 */
export async function registerOfficialAgents(gateway: {
  registerAgent: (definition: AgentDefinition, handler: (input: AgentInput, context: AgentContext) => Promise<AgentOutput>) => Promise<string>
}): Promise<void> {
  const registered: Array<{ id: string; name: string }> = [];
  const skipped: Array<{ id: string; name: string }> = [];
  for (const definition of allAgentDefinitions) {
    const manifest = getAgentManifest(definition.id);
    if (manifest && !manifest.runtimeEnabled) {
      skipped.push({ id: definition.id, name: definition.name });
      continue;
    }

    const handler = agentHandlers[definition.id];
    if (handler) {
      await gateway.registerAgent(
        definition,
        handler as (input: AgentInput, context: AgentContext) => Promise<AgentOutput>
      );
      registered.push({ id: definition.id, name: definition.name });
    }
  }
  if (skipped.length > 0) {
    logger.info(`[agents] skipped disabled official agent${skipped.length > 1 ? 's' : ''}`, {
      agentIds: skipped.map(item => item.id)
    });
  }
  logger.info(`[agents] registered ${registered.length} official agents`, {
    agentIds: registered.map(item => item.id),
    agentNames: registered.map(item => item.name)
  });
}

