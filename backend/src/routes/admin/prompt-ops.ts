/**
 * Admin · Prompt 运营开发与评估中心
 * ============================================================
 * 服务于 /admin/agent-registry（V3.6 重构后的 Prompt 运营中心）
 *
 * 提供能力：
 *   1. agent 概览（File / DB / .ts 兜底 三源徽章）
 *   2. Prompt 试跑评估 + 运行记录（prompt_eval_runs，对接现有 prompt-stability）
 *   3. 协议视图（Goal→Path / Path→Learn 只读上下文）
 *
 * 不在此文件内做的：
 *   - 不重写 prompt-stability（仅在内部转发它处理 skill:goal-conversation）
 *   - 不动 callPrompt / defaultSystemPrompt
 */

import { Router, Request, Response, NextFunction } from 'express';
import { rejectPromptOpsRuntimeMutation } from '../../middleware/prompt-file-truth.middleware';
import { randomUUID } from 'crypto';
import { listAllActiveAgentPrompts, findEnabledEvalCasesByIds, listEnabledEvalCasesByAgent, createEvalRun } from '../../services/admin/prompt-ops.repo';
import { logger } from '../../utils/logger';
import { getCanonicalAgentId } from '../../services/agents/agent-manifest.service';
import { parsePromptSchema } from '../../services/prompt-schema';
import { listTopLevelAgents, listSkillsOfAgent } from '../../services/agents/agent-manifest.service';
import { promptHotReloadService } from '../../services/prompt-lab/prompt-hot-reload.service';
import { z } from 'zod';
import { validateBody } from '../../core/validation';
import { AppError, BadRequestError, isAppError } from '../../core/app-error';

const router = Router();
router.use(rejectPromptOpsRuntimeMutation);

interface RunEvalBody {
  agentId?: unknown;
  promptVersionId?: string | null;
  promptVersion?: number | null;
  customPrompt?: string;
  model?: string;
  repeatCount?: number;
  caseIds?: unknown;
  adhocCases?: unknown;
}

interface AdhocEvalCaseInput {
  id?: string;
  name?: string;
  messages?: EvalCaseMessage[];
  previousState?: unknown;
  expectations?: unknown;
  inputPayload?: unknown;
  input?: unknown;
}

type RunEvalCase = EvalCaseItem & {
  id: string;
  name: string;
  messages: EvalCaseMessage[];
  previousState: unknown;
  expectations: unknown;
  inputPayload: unknown;
  input?: unknown;
};

interface SkillCatalogField {
  path: string;
  name: string;
  valueType: string | null;
  enumValues: string[] | null;
  note: string;
}

interface EvalRunResult {
  caseId: string;
  caseName: string;
  runIndex: number;
  durationMs: number;
  input: {
    userInput: string;
    conversationContextCount: number;
    previousState: unknown;
  };
  output: {
    userVisible: string;
    stage: string;
    confidence: number;
    fields: Record<string, unknown> | null;
  };
  debug: {
    promptVersion: number | null;
    attemptCount: number;
    parseMode: string;
    failureType: string;
    structuredOutputValid: boolean;
  };
  checks: Record<string, boolean>;
  passed: boolean;
  transcript?: Array<Record<string, unknown>>;
  studentTurns?: number;
  converged?: boolean;
  simMeta?: {
    persona: Record<string, unknown> | null;
    story: {
      title: unknown;
      surfaceGoal: unknown;
      realProblem: unknown;
    } | null;
    demandText: string;
    frictionBudget: string;
    dialogueRounds: number;
  };
}

function asUnknownArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function readErrorMessage(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const message = (error as { message?: unknown }).message;
  return typeof message === 'string' ? message : undefined;
}

function pickSimStoryMeta(story: unknown): {
  title: unknown;
  surfaceGoal: unknown;
  realProblem: unknown;
} | null {
  if (!story) return null;
  const record = (typeof story === 'object' ? story : {}) as {
    title?: unknown;
    visibleOpening?: unknown;
    goalSeed?: { surfaceGoal?: unknown; realProblem?: unknown } | null;
  };
  return {
    title: record.title || record.visibleOpening || null,
    surfaceGoal: record.goalSeed?.surfaceGoal || null,
    realProblem: record.goalSeed?.realProblem || null,
  };
}

/**
 * run-eval 的请求信封：此前只校验 agentId 非空，其余字段（prompt 版本、用例、临时参数）
 * 由 resolvePrompt / 评测引擎按需读取。schema 只固化 agentId 必填与数字转换，
 * 未知字段透传，避免提前收紧 adhocCases 等自由结构。
 */
const runEvalBodySchema = z.object({
  agentId: z.preprocess(
    (value) => (value ? String(value) : ''),
    z.string().trim().min(1, 'agentId 必填'),
  ),
  promptVersionId: z.unknown().optional(),
  promptVersion: z.unknown().optional(),
  customPrompt: z.unknown().optional(),
  model: z.unknown().optional(),
  repeatCount: z.coerce.number().optional(),
  caseIds: z.unknown().optional(),
  adhocCases: z.unknown().optional(),
}).passthrough();

// 只读总览簇（agent-overview / skill-rules-overview / sandbox-view / protocol-view）：见 prompt-ops-overviews.ts
import { registerPromptOpsOverviewRoutes } from './prompt-ops-overviews';
registerPromptOpsOverviewRoutes(router);

// 模拟评测引擎（run-eval 背后的执行/检查/解析）：见 services/prompt-ops/simulated-eval-engine.ts
import { extractSimConfig, resolveSimulatedEvalInput, partitionSimulatedEvalCases, computeGoalChecks, runSimulatedGoalLoop, runSkillEvalCase, runSkillChecks, resolvePrompt, safeParse, pickGoalCoreFields, pickPersonaSummary } from '../../services/prompt-ops/simulated-eval-engine';
import type { EvalCaseItem, EvalCaseMessage, SimLearner, SimStory } from '../../services/prompt-ops/simulated-eval-engine';

// 兼容再导出：既有测试/脚本直接从本文件取引擎入口
export { partitionSimulatedEvalCases };

// ============================================================
// ============================================================
// 已知 .ts 文件中仍保留 defaultSystemPrompt 兜底常量的 agent（已废弃）
// 所有 prompt 已迁移至 prompts/*.md → DB agent_prompts ACTIVE，
// 硬编码 DEFAULT_PROMPT 常量已在 2026-06 架构清理中移除。
// ============================================================

// ============================================================
// POST /api/admin/prompt-ops/run-eval
// 跑评估并把结果写进 prompt_eval_runs
// 复用 prompt-stability 的逻辑（但仅当 agentId === skill:goal-conversation 时多轮）
// 其他 agent 仅做"单条试跑"占位（运营层面够用，重计算交给本地 LLM）
//
// Body:
//   {
//     agentId: string,
//     promptVersionId?: string | null,   // 选用 DB 版本
//     promptVersion?: number | null,     // 选用 DB 版本号
//     customPrompt?: string,             // 当前正在编辑的草稿内容
//     model?: string,
//     repeatCount?: number,              // 仅 goal-conversation 多轮
//     caseIds?: string[],                // DB 用例;省略=全部 enabled
//     adhocCases?: Array<{...}>          // 临时未保存的用例
//   }
// ============================================================
router.post('/run-eval', validateBody(runEvalBodySchema), async (req: Request, res: Response, next: NextFunction) => {
  const body = (req.body || {}) as RunEvalBody;
  const requestedAgentId = String(body.agentId || '').trim();
  const canonicalAgentId = getCanonicalAgentId(requestedAgentId);

  if (!canonicalAgentId) {
    next(new BadRequestError('agentId 必填'));
    return;
  }

  const SUPPORTED_EVAL_SKILLS = new Set([
    'skill:goal-conversation',
    'skill:path-planning',
    'skill:path-task-design',
  ]);

  if (!SUPPORTED_EVAL_SKILLS.has(canonicalAgentId)) {
    next(new BadRequestError(
      `当前评测器支持：${[...SUPPORTED_EVAL_SKILLS].join(', ')}；` +
      '其他 agent 请使用单条试跑（runtime-definitions/test），或实现对应的 evalAdapter',
    ));
    return;
  }

  try {
    // 解析 prompt
    const promptConfig = await resolvePrompt(canonicalAgentId, body);

    // 解析用例
    // 语义：
    //  - 显式 caseIds        → 只跑指定 DB 用例
    //  - adhocCases 且无 caseIds → 只跑 adhoc（单条试跑）
    //  - 都没有             → 全部 enabled DB 用例（批量评估）
    const caseIds = asUnknownArray(body.caseIds);
    const adhocCases = asUnknownArray(body.adhocCases) as AdhocEvalCaseInput[];
    const hasExplicitCaseFilter = caseIds.length > 0;
    const hasAdhocOnly = !hasExplicitCaseFilter && adhocCases.length > 0;
    const dbCases = hasExplicitCaseFilter
      ? await findEnabledEvalCasesByIds(canonicalAgentId, caseIds.map((s) => String(s)))
      : hasAdhocOnly
        ? []
        : await listEnabledEvalCasesByAgent(canonicalAgentId);

    const evalCases: RunEvalCase[] = [
      ...dbCases.map((c): RunEvalCase => ({
        id: c.caseId,
        name: c.name,
        messages: safeParse<EvalCaseMessage[]>(c.messagesJson, []),
        previousState: safeParse<unknown>(c.previousStateJson, null),
        expectations: safeParse<unknown>(c.expectationsJson, null),
        // DB 用例的结构化输入复用 previousStateJson 承载（path/stage 的 goal/milestone/cognitiveCore/expectedMilestones 等）
        inputPayload: safeParse<unknown>(c.previousStateJson, null),
      })),
      ...adhocCases.map((c, idx): RunEvalCase => ({
        id: c.id || `adhoc-${idx + 1}`,
        name: c.name || `Ad-hoc ${idx + 1}`,
        messages: Array.isArray(c.messages) ? c.messages : [],
        previousState: c.previousState || null,
        expectations: c.expectations || null,
        inputPayload: c.inputPayload || c.previousState || null,
        input: c.input || null,
      })),
    // simulated 用例由虚拟学习者生成输入，messages 可为空；其余要求至少一条消息
    ].filter((c) => c.messages.length > 0 || extractSimConfig(c.expectations) !== null);

    if (!evalCases.length) {
      throw new BadRequestError('没有可用的评估用例（DB 用例或 ad-hoc）');
    }

    // ---- 虚拟学习者模拟输入展开 ----
    // 单用例输入解析失败（如引用的模拟学习者已被删除）→ 跳过该用例并在
    // skipped 中报告，不让整批失败（2026-09-22 交互走查发现的功能故障）
    const { keptCases, keptSimConfigs: simConfigs, keptSimInputs: simInputs, skipped: skippedCases } =
      await partitionSimulatedEvalCases(evalCases, resolveSimulatedEvalInput);
    evalCases.length = 0;
    evalCases.push(...keptCases);
    const repeatCount = Math.max(1, Math.min(5, Number(body.repeatCount || 1)));
    const startedAt = Date.now();
    const results: EvalRunResult[] = [];
    const previousEnvModel = process.env.AI_MODEL;
    if (promptConfig.model) {
      process.env.AI_MODEL = promptConfig.model;
    }

    try {
      for (let ci = 0; ci < evalCases.length; ci += 1) {
        const item = evalCases[ci];
        const sim = simConfigs[ci];
        for (let runIdx = 0; runIdx < repeatCount; runIdx += 1) {
          const callStart = Date.now();

          // ---- 多轮 goal 模拟评估（mode:simulated + dialogueRounds>1）----
          if (sim && sim.dialogueRounds > 1 && canonicalAgentId === 'skill:goal-conversation') {
            const loop = await runSimulatedGoalLoop({
              systemPrompt: promptConfig.systemPrompt,
              caseItem: item,
              simConfig: sim,
              simInput: simInputs[ci] as { learner: SimLearner; story: SimStory },
            });
            const lastAgentTurn = [...loop.transcript].reverse().find((t) => t.role === 'goal_agent');
            const simIn = simInputs[ci];
            results.push({
              caseId: item.id,
              caseName: item.name,
              runIndex: runIdx + 1,
              durationMs: Date.now() - callStart,
              input: {
                userInput: loop.transcript[0]?.content || '',
                conversationContextCount: 0,
                previousState: item.previousState || {},
              },
              output: {
                userVisible: '',
                stage: lastAgentTurn?.stage || 'simulated',
                confidence: 0,
                // 最终一轮的结构化字段明细（评估核心）
                fields: lastAgentTurn?.fields || null,
              },
              debug: {
                promptVersion: promptConfig.promptVersion,
                attemptCount: 0,
                parseMode: 'rounds',
                failureType: 'none',
                structuredOutputValid: true,
              },
              checks: loop.checks,
              passed: loop.passed,
              transcript: loop.transcript,
              studentTurns: loop.studentTurns,
              converged: loop.converged,
              // 输入侧信息：人设摘要 + 故事 + 当次诉求（结果区展示"输入/输出"）
              simMeta: {
                persona: pickPersonaSummary(simIn?.learner),
                story: pickSimStoryMeta(simIn?.story),
                demandText: loop.transcript[0]?.content || '',
                frictionBudget: sim.frictionBudget,
                dialogueRounds: sim.dialogueRounds,
              },
            });
            continue;
          }

          // 用 adapter 分发调用（goal 走 executeSkill；path/stage 走 callPrompt + validator）
          const adapterResult = await runSkillEvalCase({
            skillId: canonicalAgentId,
            systemPrompt: promptConfig.systemPrompt,
            caseItem: item,
          });
          const durationMs = Date.now() - callStart;
          const { parsed } = adapterResult;

          // 期望检查：goal 走结构化输出检查；path/stage 走 validator 契约检查
          const expectations = item.expectations || {};
          let checks: Record<string, boolean> = {};
          if (canonicalAgentId === 'skill:goal-conversation') {
            checks = computeGoalChecks(adapterResult.result, expectations);
          } else {
            const { checks: contractChecks } = await runSkillChecks({
              skillId: canonicalAgentId,
              parsed,
              expectations,
              caseItem: item,
            });
            checks = contractChecks;
          }

          const passed = Object.values(checks).every(Boolean);

          results.push({
            caseId: item.id,
            caseName: item.name,
            runIndex: runIdx + 1,
            durationMs,
            input: {
              userInput: String(
                [...item.messages].reverse().find((m) => m.role === 'user')?.content || ''
              ),
              conversationContextCount: item.messages.length - 1,
              previousState: item.previousState || {},
            },
            output: {
              userVisible: parsed ? JSON.stringify(parsed).slice(0, 300) : '',
              stage: parsed ? 'n/a' : adapterResult.result?.internal?.core?.stage || 'understanding',
              confidence: adapterResult.result?.internal?.core?.confidence || 0,
              // goal 的结构化字段明细（评估核心）；path/stage 的 parsed 已含字段
              fields: canonicalAgentId === 'skill:goal-conversation'
                ? pickGoalCoreFields(adapterResult.result?.internal?.core)
                : null,
            },
            debug: {
              promptVersion: promptConfig.promptVersion,
              attemptCount: 0,
              parseMode: 'none',
              failureType: parsed ? 'none' : 'raw-output',
              structuredOutputValid: parsed ? true : adapterResult.result?.debug?.structuredOutputValid === true,
            },
            checks,
            passed,
            // simulated 单轮：附输入侧信息（人设摘要 + 诉求 + 模拟配置）
            ...(sim && sim.dialogueRounds <= 1
              ? {
                  simMeta: {
                    persona: pickPersonaSummary(simInputs[ci]?.learner),
                    story: pickSimStoryMeta(simInputs[ci]?.story),
                    demandText: String([...item.messages].reverse().find((m) => m.role === 'user')?.content || ''),
                    frictionBudget: sim.frictionBudget,
                    dialogueRounds: sim.dialogueRounds,
                  },
                }
              : {}),
          });
        }
      }
    } finally {
      if (typeof previousEnvModel === 'string') {
        process.env.AI_MODEL = previousEnvModel;
      } else {
        delete process.env.AI_MODEL;
      }
    }

    const totalRuns = results.length;
    const passedCount = results.filter((r) => r.passed).length;
    const structuredCount = results.filter(
      (r) => r.debug.structuredOutputValid
    ).length;

    const summary = {
      totalRuns,
      caseCount: evalCases.length,
      repeatCount,
      passedCount,
      passRate: totalRuns
        ? Number(((passedCount / totalRuns) * 100).toFixed(1))
        : 0,
      structuredSuccessRate: totalRuns
        ? Number(((structuredCount / totalRuns) * 100).toFixed(1))
        : 0,
      avgDurationMs:
        totalRuns > 0
          ? Math.round(
              results.reduce((sum, r) => sum + Number(r.durationMs || 0), 0) /
                totalRuns
            )
          : 0,
      promptSource: promptConfig.source,
      promptVersion: promptConfig.promptVersion,
      model: promptConfig.model,
    };

    const totalDuration = Date.now() - startedAt;

    // 写历史
    const runRecord = await createEvalRun({
      data: {
        id: randomUUID(),
        agentId: canonicalAgentId,
        promptVersionId: body.promptVersionId || null,
        promptVersion: body.promptVersion || null,
        promptSource: promptConfig.source,
        mode: 'eval-set',
        caseCount: evalCases.length,
        totalRuns,
        summaryJson: JSON.stringify(summary),
        resultsJson: JSON.stringify(results.slice(0, 50)),
        durationMs: totalDuration,
        triggeredBy: req.user?.userId || null,
      },
    });

    return res.json({
      success: true,
      data: {
        runId: runRecord.id,
        summary,
        results,
        skipped: skippedCases,
      },
    });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    logger.error('[admin-prompt-ops] run-eval failed:', error);
    next(new AppError(readErrorMessage(error) || '评估运行失败', { status: 500, expose: true }));
  }
});

// ============================================================
// 工具：解析 prompt 配置（来自 prompt-stability 的同名逻辑简化）
// ============================================================

/**
 * 从模型输出提取 JSON（code-fence / raw / marker）
 */
router.get('/skill-catalog', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const topAgents = listTopLevelAgents();

    // 拉所有 ACTIVE prompts 一次性 (避免 N+1)
    const allActivePrompts = await listAllActiveAgentPrompts();
    const promptMap = new Map<string, typeof allActivePrompts[0]>();
    for (const p of allActivePrompts) {
      promptMap.set(p.agentId, p);
      // 也允许去掉/加上 skill: 前缀的查询
      if (p.agentId.startsWith('skill:')) {
        promptMap.set(p.agentId.slice(6), p);
      } else {
        promptMap.set(`skill:${p.agentId}`, p);
      }
    }

    const tree = topAgents.map((agent) => {
      const skills = listSkillsOfAgent(agent.id);
      return {
        agentId: agent.id,
        agentName: agent.name,
        description: agent.description,
        monitoringGroup: agent.monitoringGroup,
        skills: skills.map((skill) => {
          const prompt = promptMap.get(skill.id);
          let inputFields: SkillCatalogField[] = [];
          let outputFields: SkillCatalogField[] = [];
          let hasPrompt = false;
          let promptVersion: number | null = null;
          if (prompt && prompt.systemPrompt) {
            hasPrompt = true;
            promptVersion = prompt.version;
            try {
              const schema = parsePromptSchema(prompt.systemPrompt);
              inputFields = (schema.inputFields || []).map((f) => ({
                path: f.path,
                name: f.path,
                valueType: f.valueType,
                enumValues: f.enumValues || null,
                note: f.note || '',
              }));
              outputFields = (schema.outputFields || []).map((f) => ({
                path: f.path,
                name: f.path,
                valueType: f.valueType,
                enumValues: f.enumValues || null,
                note: f.note || '',
              }));
            } catch (err) {
              logger.warn(`parse prompt schema failed for ${skill.id}: ${readErrorMessage(err)}`);
            }
          }
          return {
            skillId: skill.id,
            skillName: skill.name,
            description: skill.description,
            hasPrompt,
            promptVersion,
            inputFields,
            outputFields,
            inputFieldCount: inputFields.length,
            outputFieldCount: outputFields.length,
          };
        }),
      };
    });

    res.json({
      success: true,
      data: {
        agents: tree,
        totalAgents: tree.length,
        totalSkills: tree.reduce((s, a) => s + a.skills.length, 0),
        totalFields: tree.reduce(
          (s, a) => s + a.skills.reduce((ss, k) => ss + k.inputFieldCount + k.outputFieldCount, 0),
          0
        ),
      },
    });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    logger.error('skill-catalog 失败:', error);
    next(new AppError(readErrorMessage(error) || '加载 skill 目录失败', { status: 500, expose: true }));
  }
});

router.get('/reload-status', (_req: Request, res: Response) => {
  return res.json({
    success: true,
    data: promptHotReloadService.getStatus(),
  });
});

router.post('/reload', async (_req: Request, res: Response, next: NextFunction) => {
  const result = await promptHotReloadService.reloadNow('manual');
  if (!result.ok) {
    next(new AppError(result.error || '提示词热重载失败', {
      status: 500,
      expose: true,
      details: result,
    }));
    return;
  }
  return res.json({
    success: true,
    data: result,
  });
});

export default router;
