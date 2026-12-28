/**
 * Prompt 运营 · 模拟评测引擎（2026-10-24 架构优化批 1 自 routes/admin/prompt-ops.ts 迁出，逐字未改）。
 * 目标对话模拟 / 技能用例执行 / 检查项计算 / 版本解析——由 prompt-ops 路由的 run-eval 等处理器调用。
 */
import { randomUUID } from 'crypto';
import { logger } from '../../utils/logger';
import { executeSkill } from '../../skills';
import { callPrompt } from '../../composers/prompt-composer';
import { goalConversationAgentDefinition } from '../../skills/goal-conversation';
import { validatePathPlanningOutput } from '../../skills/path-planning';
import { validateStageDesignerOutput } from '../../skills/path-task-design';
import { virtualLearnerGoalDialogueSimulatorDefinition } from '../../skills/simulation-goal-dialogue';
import { virtualLearnerPersonaDesignerDefinition } from '../../skills/simulation-persona-designer';
import { resolveStorySessionDemand } from '../../core/story-demand';
import { findProfileById } from '../../core/virtual-learner-profile.repo';
import { findAgentPromptById, findAgentPromptByVersion, findActiveAgentPrompt } from '../admin/prompt-ops.repo';
type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null;
}

function asUnknownArray(value: unknown): unknown[] {
  return Array.isArray(value) ? (value as unknown[]) : [];
}

function readErrorMessage(error: unknown): unknown {
  return isRecord(error) ? error.message : undefined;
}

function hasReadyToProceed(state: unknown): boolean {
  return isRecord(state) && state.readyToProceed === true;
}

/** 模拟学习者 / 故事上下文的动态载荷（来自 DB JSON 或 skill 输出） */
export type SimLearner = Record<string, unknown>;
export type SimStory = Record<string, unknown> | null;

export interface SimulatedEvalInput {
  learner: SimLearner;
  story: SimStory;
  demandText: string;
  source: string;
}

export interface EvalCaseMessage {
  role: string;
  content: string;
  [key: string]: unknown;
}

export interface EvalCaseItem {
  messages: EvalCaseMessage[];
  previousState?: unknown;
  inputPayload?: unknown;
  expectations?: unknown;
  [key: string]: unknown;
}

export interface GoalCoreFields {
  stage?: string;
  emotion?: string;
  need?: unknown;
  understanding?: unknown;
  real_problem?: unknown;
  confirmedProposal?: unknown;
  confidence?: number;
  goalReadiness?: unknown;
  [key: string]: unknown;
}

export interface SkillEvalResult {
  userVisible?: string;
  internal?: { core?: GoalCoreFields | null } | null;
  debug?: { structuredOutputValid?: boolean } | null;
  [key: string]: unknown;
}

export interface SimTranscriptEntry {
  round: number;
  role: 'goal_agent' | 'learner';
  content: string;
  checks?: Record<string, boolean>;
  stage?: string | null;
  fields?: Record<string, unknown> | null;
  degraded?: boolean;
  error?: string;
  emotion?: unknown;
  learnerState?: unknown;
  [key: string]: unknown;
}

interface PromptRawParsed {
  parsed: unknown | null;
}

export function extractJson(text: string): unknown {
  if (!text) return null;
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidate = fenced ? fenced[1] : text;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start < 0 || end < 0 || end <= start) return null;
  try {
    return JSON.parse(candidate.slice(start, end + 1));
  } catch {
    return null;
  }
}

/**
 * Skill 评估调用器（adapter 分发）：
 * - goal-conversation：走 executeSkill（多轮对话，校验结构化输出 + 期望字段）
 * - path-planning / path-task-design：直接 callPrompt（systemPromptOverride=被评估版本）+ 契约字段校验
 * 返回 { result, parsed }，parsed 为模型原始输出 JSON（供 validator 检查）
 */
// ============================================================
// 虚拟学习者模拟输入（mode:simulated）
// ============================================================

const SIM_EVAL_FRICTION_OPTIONS = ['none', 'low', 'normal', 'high', 'stress_test'] as const;

interface SimEvalConfig {
  mode: 'simulated';
  scenario?: string;
  personaId?: string;
  dialogueRounds: number;
  frictionBudget: (typeof SIM_EVAL_FRICTION_OPTIONS)[number];
  convergeRequires: string[];
}

export function extractSimConfig(expectations: unknown): SimEvalConfig | null {
  if (!expectations || !isRecord(expectations) || expectations.mode !== 'simulated') return null;
  const frictionBudget = expectations.frictionBudget;
  return {
    mode: 'simulated',
    scenario: typeof expectations.scenario === 'string' ? expectations.scenario : undefined,
    personaId: typeof expectations.personaId === 'string' ? expectations.personaId : undefined,
    dialogueRounds: Math.max(0, Math.min(5, Number(expectations.dialogueRounds) || 1)),
    frictionBudget: typeof frictionBudget === 'string' && (SIM_EVAL_FRICTION_OPTIONS as readonly string[]).includes(frictionBudget)
      ? (frictionBudget as SimEvalConfig['frictionBudget'])
      : 'normal',
    convergeRequires: Array.isArray(expectations.convergeRequires)
      ? expectations.convergeRequires.map((s: unknown) => String(s).trim()).filter(Boolean)
      : [],
  };
}

/**
 * 构造模拟学习者（learner）与当次学生诉求（demandText）。
 * 来源①：已有虚拟人（virtual_learner_profiles）；②：场景描述即时生成（persona-designer）。
 */
export async function resolveSimulatedEvalInput(sim: {
  personaId?: string;
  scenario?: string;
}): Promise<SimulatedEvalInput> {
  let personaSeed: SimLearner | null = null;
  let story: SimStory = null;

  if (sim.personaId) {
    const profile = await findProfileById(sim.personaId);
    if (!profile) throw new Error(`模拟学习者 ${sim.personaId} 不存在`);
    const profileData = safeParse<unknown>(profile.profile, {});
    const profileRecord = isRecord(profileData) ? profileData : null;
    personaSeed =
      profileRecord?.personaSeed && isRecord(profileRecord.personaSeed)
        ? profileRecord.personaSeed
        : ((profileData as SimLearner) || null);
    const storyPool = Array.isArray(profileRecord?.storyPool) ? profileRecord.storyPool : [];
    story = (storyPool[0] as SimStory) || null;
  }

  if (!personaSeed && sim.scenario?.trim()) {
    try {
      // executeSkill 返回 output 本身（personaSeed 顶层）
      const personaOut: unknown = await executeSkill(virtualLearnerPersonaDesignerDefinition, {
        recentPersonaHints: [sim.scenario.trim()],
      });
      const personaRecord = isRecord(personaOut) ? personaOut : null;
      personaSeed = (personaRecord?.personaSeed as SimLearner) || null;
    } catch (e: unknown) {
      logger.warn('[prompt-ops] persona-designer 生成失败，使用最小人设兜底', {
        error: readErrorMessage(e),
      });
      personaSeed = {
        nameHint: '模拟学生',
        background: sim.scenario.trim(),
        motivationType: 'necessity',
        learningStyle: 'doing',
        availableTime: 'moderate',
        communicationStyle: '日常口语',
      };
    }
  }

  if (!story && sim.scenario?.trim()) {
    story = {
      id: `eval_story_${randomUUID().slice(0, 8)}`,
      visibleOpening: sim.scenario.trim(),
      goalSeed: { surfaceGoal: sim.scenario.trim(), realProblem: sim.scenario.trim() },
    };
  }

  const demand = resolveStorySessionDemand({ story, profileLearningGoal: null });
  if (!demand.text) {
    throw new Error('模拟输入无法生成学生诉求（需要 scenario，或该虚拟学习者的故事池非空）');
  }
  return {
    learner: personaSeed || {},
    story,
    demandText: demand.text,
    source: demand.source || 'scenario',
  };
}

export interface SimulatedEvalPartition<TCase> {
  keptCases: TCase[];
  /** 与 keptCases 下标一一对应 */
  keptSimConfigs: Array<SimEvalConfig | null>;
  keptSimInputs: Array<{ learner: SimLearner; story: SimStory } | null>;
  skipped: Array<{ caseId: string; caseName: string; reason: string }>;
}

/**
 * 批量评估的模拟输入展开：逐用例解析模拟输入，单用例失败（典型：引用的
 * 模拟学习者已被删除）→ 跳过该用例并记入 skipped，不让整批失败。
 * keptSimConfigs / keptSimInputs 与 keptCases 下标一一对应。
 */
export async function partitionSimulatedEvalCases<TCase extends {
  id: string;
  name: string;
  messages: EvalCaseMessage[];
  expectations: unknown;
}>(
  cases: TCase[],
  resolveInput: (sim: { personaId?: string; scenario?: string }) => Promise<SimulatedEvalInput>,
): Promise<SimulatedEvalPartition<TCase>> {
  const keptCases: TCase[] = [];
  const keptSimConfigs: Array<SimEvalConfig | null> = [];
  const keptSimInputs: Array<{ learner: SimLearner; story: SimStory } | null> = [];
  const skipped: Array<{ caseId: string; caseName: string; reason: string }> = [];

  for (let ci = 0; ci < cases.length; ci += 1) {
    const item = cases[ci];
    const sim = extractSimConfig(item.expectations);
    if (!sim) {
      keptCases.push(item);
      keptSimConfigs.push(null);
      keptSimInputs.push(null);
      continue;
    }
    try {
      const input = await resolveInput({ personaId: sim.personaId, scenario: sim.scenario });
      // 用模拟出的学生诉求替换首条 user 消息
      const firstUser = item.messages.find((m) => m.role === 'user');
      if (firstUser) firstUser.content = input.demandText;
      else item.messages.unshift({ role: 'user', content: input.demandText });
      item.expectations = {
        ...(isRecord(item.expectations) ? item.expectations : {}),
        ...sim,
      } as TCase['expectations'];
      keptCases.push(item);
      keptSimConfigs.push(sim);
      keptSimInputs.push({ learner: input.learner, story: input.story });
    } catch (e: unknown) {
      skipped.push({
        caseId: item.id,
        caseName: item.name,
        reason: (readErrorMessage(e) || '模拟输入解析失败') as string,
      });
    }
  }
  return { keptCases, keptSimConfigs, keptSimInputs, skipped };
}

/** 单轮/终轮都成立的结构检查（多轮逐轮只保留这两项，内容断言改到全局判定）。 */
export function computeGoalStructuralChecks(result: unknown): Record<string, boolean> {
  const resultRecord = isRecord(result) ? result : {};
  const debug = isRecord(resultRecord.debug) ? resultRecord.debug : null;
  const internal = isRecord(resultRecord.internal) ? resultRecord.internal : null;
  const core = internal && isRecord(internal.core) ? internal.core : null;
  return {
    structuredOutputValid: debug?.structuredOutputValid === true,
    stageValid: !!core?.stage,
  };
}

/** goal-conversation 的字段检查（既有逻辑提取，供单轮/终轮共用） */
export function computeGoalChecks(result: unknown, expectations: unknown): Record<string, boolean> {
  const resultRecord = isRecord(result) ? result : {};
  const expectationsRecord = isRecord(expectations) ? expectations : {};
  const internal = isRecord(resultRecord.internal) ? resultRecord.internal : null;
  const core = internal && isRecord(internal.core) ? internal.core : null;
  const userVisible = String(resultRecord.userVisible || '');
  const checks: Record<string, boolean> = computeGoalStructuralChecks(result);
  if (Array.isArray(expectationsRecord.mustIncludeFields)) {
    for (const field of asUnknownArray(expectationsRecord.mustIncludeFields)) {
      checks[`mustInclude:${field}`] = JSON.stringify(result).includes(String(field));
    }
  }
  if (Array.isArray(expectationsRecord.mustContainText)) {
    for (const phrase of asUnknownArray(expectationsRecord.mustContainText)) {
      checks[`mustContain:${phrase}`] = userVisible.includes(String(phrase));
    }
  }
  if (Array.isArray(expectationsRecord.mustNotInclude)) {
    for (const phrase of asUnknownArray(expectationsRecord.mustNotInclude)) {
      checks[`mustNotInclude:${phrase}`] = !userVisible.includes(String(phrase));
    }
  }
  if (typeof expectationsRecord.expectedStage === 'string' && expectationsRecord.expectedStage) {
    checks.expectedStage = core?.stage === expectationsRecord.expectedStage;
  }
  return checks;
}

export function deriveGoalSimPhase(
  round: number,
  totalRounds: number
): 'opening' | 'understanding' | 'proposal_evaluation' {
  if (round <= 1) return 'opening';
  if (round < totalRounds) return 'understanding';
  return 'proposal_evaluation';
}

/**
 * 多轮 goal 模拟的最终检查汇总（纯函数，2026-12-28）：
 * - 逐轮只保留结构诊断（roundN:structuredOutputValid / roundN:stageValid），可定位坏轮次；
 * - mustIncludeFields / expectedStage 只在最终一轮判定，mustContainText / mustNotInclude 按 allTurns 全局判定；
 * - 配置 convergeRequires 时，converged 一并进入 checks，未收敛不得 passed。
 */
export function buildMultiTurnGoalChecks(input: {
  transcript: Array<{ role: string; round: number; content: string; checks?: Record<string, boolean> }>;
  finalResult: unknown;
  expectations: unknown;
  convergeRequires: string[];
  converged: boolean;
}): Record<string, boolean> {
  const checks: Record<string, boolean> = {};
  for (const t of input.transcript) {
    if (t.role !== 'goal_agent') continue;
    for (const [k, v] of Object.entries<boolean>(t.checks || {})) {
      checks[`round${t.round}:${k}`] = v;
    }
  }
  const expectationsRecord = isRecord(input.expectations) ? input.expectations : {};
  const finalChecks = computeGoalChecks(input.finalResult, expectationsRecord);
  for (const [k, v] of Object.entries(finalChecks)) {
    if (k.startsWith('mustContain:') || k.startsWith('mustNotInclude:')) continue;
    checks[k] = v;
  }
  const joined = input.transcript
    .filter((t) => t.role === 'goal_agent')
    .map((t) => String(t.content || ''))
    .join('\n');
  if (Array.isArray(expectationsRecord.mustContainText)) {
    for (const phrase of asUnknownArray(expectationsRecord.mustContainText)) {
      checks[`allTurns:mustContain:${phrase}`] = joined.includes(String(phrase));
    }
  }
  if (Array.isArray(expectationsRecord.mustNotInclude)) {
    for (const phrase of asUnknownArray(expectationsRecord.mustNotInclude)) {
      checks[`allTurns:mustNotInclude:${phrase}`] = !joined.includes(String(phrase));
    }
  }
  if (input.convergeRequires.length) {
    for (const field of input.convergeRequires) {
      checks[`converge:${field}`] = joined.includes(String(field));
    }
    checks.converged = input.converged;
  }
  return checks;
}

/** 提取 goal 输出的结构化字段明细（评估核心），只保留展示所需键 */
export function pickGoalCoreFields(core: unknown): Record<string, unknown> | null {
  if (!isRecord(core)) return null;
  const out: Record<string, unknown> = {};
  for (const k of ['stage', 'emotion', 'need', 'understanding', 'real_problem', 'confirmedProposal', 'confidence', 'goalReadiness']) {
    const v = core[k];
    if (v !== undefined && v !== null && v !== '') out[k] = v;
  }
  return Object.keys(out).length ? out : null;
}

/** 虚拟学习者人设摘要（供结果区展示"输入"侧） */
export function pickPersonaSummary(learner: unknown): Record<string, unknown> | null {
  if (!isRecord(learner)) return null;
  const out: Record<string, unknown> = {};
  for (const k of ['nameHint', 'age', 'occupation', 'background', 'knownConcepts', 'struggleConcepts', 'learningStyle', 'availableTime', 'motivationType', 'adversarialPattern']) {
    const v = learner[k];
    if (v !== undefined && v !== null && v !== '') {
      out[k] = Array.isArray(v) ? v.slice(0, 4) : v;
    }
  }
  return Object.keys(out).length ? out : null;
}

/**
 * goal-conversation 多轮模拟评估。
 * 被测 skill 与虚拟学生交替：逐轮记录字段检查（round 前缀）+ 全局文字期望（allTurns，任一轮命中即过）+ 收敛门禁。
 */
export async function runSimulatedGoalLoop(params: {
  systemPrompt: string;
  caseItem: EvalCaseItem;
  simConfig: SimEvalConfig;
  simInput: { learner: SimLearner; story: SimStory };
}): Promise<{
  transcript: SimTranscriptEntry[];
  result: SkillEvalResult | null;
  parsed: unknown | null;
  checks: Record<string, boolean>;
  passed: boolean;
  studentTurns: number;
  converged: boolean;
}> {
  const { systemPrompt, caseItem, simConfig, simInput } = params;
  const expectations = isRecord(caseItem.expectations) ? caseItem.expectations : {};
  const { dialogueRounds, frictionBudget, convergeRequires } = simConfig;

  const transcript: SimTranscriptEntry[] = [];
  let previousLearnerState: unknown = null;
  let finalResult: SkillEvalResult | null = null;
  let finalParsed: unknown | null = null;
  let studentTurns = 0;

  let currentMessages: EvalCaseMessage[] = (caseItem.messages || []).map((m) => ({
    role: m.role === 'assistant' ? ('assistant' as const) : ('user' as const),
    content: String(m.content || ''),
  }));

  for (let round = 1; round <= dialogueRounds; round += 1) {
    const adapter = await runSkillEvalCase({
      skillId: 'skill:goal-conversation',
      systemPrompt,
      caseItem: { ...caseItem, messages: currentMessages },
    });
    finalResult = adapter.result;
    finalParsed = adapter.parsed;
    const userVisible = String(finalResult?.userVisible || '');
    transcript.push({
      round,
      role: 'goal_agent',
      content: userVisible,
      // 逐轮只记结构诊断；内容/字段/阶段断言挪到终轮与全局判定，避免把「首轮还没说出末轮话术」
      // 判成失败（此前每轮都跑 mustContainText/expectedStage，与 allTurns 语义自相矛盾）。
      checks: computeGoalStructuralChecks(finalResult),
      stage: finalResult?.internal?.core?.stage || null,
      // 结构化字段明细：评估的核心（stage/need/real_problem/confirmedProposal 等）
      fields: pickGoalCoreFields(finalResult?.internal?.core),
    });

    if (round > 1 && hasReadyToProceed(previousLearnerState)) break;
    if (round >= dialogueRounds) break;

    // executeSkill 返回 output 本身（reply/emotion/learnerState），失败 throw
    let simOut: unknown = null;
    try {
      simOut = await executeSkill(virtualLearnerGoalDialogueSimulatorDefinition, {
        learner: simInput.learner,
        story: simInput.story,
        visibleContext: {
          history: currentMessages
            .filter((m) => m.content)
            .map((m) => ({
              role: m.role === 'assistant' ? ('goal_agent' as const) : ('learner' as const),
              content: m.content,
            })),
          lastGoalAgentMessage: userVisible,
        },
        currentPhase: deriveGoalSimPhase(round, dialogueRounds),
        previousLearnerState,
        frictionBudget,
      });
    } catch (e: unknown) {
      const err = String(readErrorMessage(e) || e || 'simulator-failed');
      logger.warn('[prompt-ops] goal-dialogue-simulator 调用失败', { error: err });
      transcript.push({ round, role: 'learner', content: '[模拟器失败，提前结束]', degraded: true, error: err });
      break;
    }
    const simOutRecord = isRecord(simOut) ? simOut : null;
    const learnerReply = String(simOutRecord?.reply || '').trim();
    if (!learnerReply) {
      transcript.push({ round, role: 'learner', content: '[模拟器失败，提前结束]', degraded: true, error: 'empty learner reply' });
      break;
    }
    previousLearnerState = simOutRecord?.learnerState || null;
    studentTurns += 1;
    transcript.push({
      round,
      role: 'learner',
      content: learnerReply,
      emotion: simOutRecord?.emotion || null,
      learnerState: previousLearnerState,
    });
    currentMessages = [...currentMessages, { role: 'user' as const, content: learnerReply }];
  }

  // 收敛门禁（仅配置时参与）
  const converged =
    hasReadyToProceed(previousLearnerState) ||
    (finalResult?.internal?.core?.stage === 'confirmed' && dialogueRounds > 1);
  // 逐轮结构诊断 + 终轮/全局内容断言 + 收敛门禁（要求收敛时 converged 参与 passed）。
  const checks = buildMultiTurnGoalChecks({
    transcript,
    finalResult,
    expectations,
    convergeRequires,
    converged,
  });

  const passed = Object.values(checks).every(Boolean);
  return { transcript, result: finalResult, parsed: finalParsed, checks, passed, studentTurns, converged };
}

export async function runSkillEvalCase(params: {
  skillId: string;
  systemPrompt: string;
  caseItem: EvalCaseItem;
  input?: unknown;
}): Promise<{ result: SkillEvalResult; parsed: unknown | null }> {
  const { skillId, systemPrompt, caseItem, input } = params;
  const lastUser = [...caseItem.messages].reverse().find((m) => m.role === 'user');
  const userInput = String(lastUser?.content || '');
  const history = caseItem.messages.slice(0, -1).map((m) => ({ role: m.role, content: m.content }));
  const previousState = caseItem.previousState || {};
  const previousStateRecord = isRecord(previousState) ? previousState : null;

  if (skillId === 'skill:goal-conversation') {
    const result: unknown = await executeSkill(goalConversationAgentDefinition, {
      input: userInput,
      userId: 'admin-prompt-ops',
      conversationHistory: history,
      previousUnderstanding: previousStateRecord?.understanding || {},
      previousStage: previousStateRecord?.stage || 'understanding',
      previousState,
      maxFormatRetries: 2,
      systemPromptOverride: systemPrompt,
    });
    return { result: result as SkillEvalResult, parsed: null };
  }

  // path / stage：用 callPrompt 直接评估被指定版本的 prompt（不依赖 ACTIVE）
  if (skillId === 'skill:path-planning') {
    const previousBaseline = isRecord(previousStateRecord?.currentBaseline)
      ? previousStateRecord.currentBaseline
      : null;
    const previousResources = isRecord(previousStateRecord?.resources)
      ? previousStateRecord.resources
      : null;
    const promptInput = input || caseItem.inputPayload || {
      type: 'path',
      goal: userInput,
      currentLevel: previousBaseline?.level || 'beginner',
      metadata: { availableTime: previousResources?.timeBudget || null },
      confirmedProposal: previousStateRecord?.confirmedProposal || null,
      conversationHistory: history,
    };
    const promptInputRecord: UnknownRecord = isRecord(promptInput) ? promptInput : {};
    // 若调用方指定期望里程碑数（等同 coordinator 的 targetMilestones 注入），拼进 user 文本强制
    const expectedMilestonesCandidate = promptInputRecord.expectedMilestones;
    const expectedFromInput = typeof expectedMilestonesCandidate === 'number' && Number.isInteger(expectedMilestonesCandidate)
      ? expectedMilestonesCandidate
      : null;
    const milestoneDirective = expectedFromInput !== null
      ? `\n\n【结构规模硬约束】本次规划必须且只能输出恰好 ${expectedFromInput} 个 milestone（数量精确，不是范围建议，不得增减）。`
      : '';
    // userPayload 复用 generatePath 的文本模板（goal + 结构化输入），指令作为前缀注入
    const promptMetadata = isRecord(promptInputRecord.metadata) ? promptInputRecord.metadata : null;
    const userPayloadText = `原始学习目标：${String(promptInputRecord.goal || userInput)}
${milestoneDirective}

路径前置清洗结果（高优先级参考输入）：
${JSON.stringify({
  learnerProfile: { currentBaseline: { level: promptInputRecord.currentLevel || 'beginner' } },
  resources: { timeBudget: promptMetadata?.availableTime || null },
  confirmedProposal: promptInputRecord.confirmedProposal || null,
  planningHints: {
    targetMilestones: expectedFromInput,
    milestoneRange: expectedFromInput !== null ? [expectedFromInput, expectedFromInput] : null,
  },
}, null, 2)}

【重要】请把以上清洗结果视为上游已整理好的正式输入，据此设计路径。`;
    const promptResult = await callPrompt<UnknownRecord, PromptRawParsed>({
      agentId: 'skill:path-planning',
      defaultSystemPrompt: systemPrompt,
      requireActivePrompt: false,
      caller: { agentId: 'path-agent', skillId: 'path-planning' },
      buildUserPayload: () => userPayloadText,
      parseRawOutput: (raw: string) => {
        const parsed = extractJson(raw);
        return { parsed, extractedJson: parsed ? JSON.stringify(parsed) : null };
      },
      normalizeOutput: (parsed: unknown) => ({ parsed }),
      validateParsedOutput: () => ({ valid: true }),
      retryStrategy: { maxAttempts: 2 },
    }, { ...promptInputRecord, systemPromptOverride: systemPrompt });
    return {
      result: promptResult as unknown as SkillEvalResult,
      parsed: promptResult?.output?.parsed || null,
    };
  }

  if (skillId === 'skill:path-task-design') {
    const promptInput = input || caseItem.inputPayload || {
      milestone: { stageNumber: 1, title: '示例阶段' },
      previousMilestone: null,
      cognitiveCore: { cognitiveDomain: '示例', coreConcepts: [] },
      normalizedInput: null,
      repairHints: null,
      // 默认带一份最小资料包：否则试跑永远走不到 materialRefs 分支（有资料才要求逐字引用）
      materials: [{
        title: '示例资料',
        sourceUrl: 'https://example.com/doc',
        sections: [{ id: 's-1', title: '第一章 概述' }],
        keyPoints: [{ text: '示例要点', cite: '第一章 概述' }],
      }],
    };
    const promptInputRecord: UnknownRecord = isRecord(promptInput) ? promptInput : {};
    // 若调用方指定期望子任务数（等同 coordinator 的 targetSubtasksPerStage 注入），
    // 写进 normalizedInput.planningHints 供 prompt 强制读取
    const expectedSubtaskCandidate = promptInputRecord.expectedSubtaskCount;
    const expectedFromInput = typeof expectedSubtaskCandidate === 'number' && Number.isInteger(expectedSubtaskCandidate)
      ? expectedSubtaskCandidate
      : null;
    const rawNormalizedInput = promptInputRecord.normalizedInput;
    const normalizedInputRecord = isRecord(rawNormalizedInput) ? rawNormalizedInput : null;
    const existingPlanningHints = normalizedInputRecord?.planningHints;
    const existingPlanningHintsRecord = isRecord(existingPlanningHints) ? existingPlanningHints : null;
    const enrichedNormalizedInput =
      rawNormalizedInput && typeof rawNormalizedInput === 'object'
        ? {
            ...(normalizedInputRecord || {}),
            planningHints: expectedFromInput !== null
              ? {
                  ...(existingPlanningHintsRecord || {}),
                  targetSubtasksPerStage: expectedFromInput,
                  subtasksPerStageRange: [expectedFromInput, expectedFromInput],
                }
              : (existingPlanningHints || null),
          }
        : expectedFromInput !== null
          ? { planningHints: { targetSubtasksPerStage: expectedFromInput, subtasksPerStageRange: [expectedFromInput, expectedFromInput] } }
          : null;
    const promptResult = await callPrompt<UnknownRecord, PromptRawParsed>({
      agentId: 'skill:path-task-design',
      defaultSystemPrompt: systemPrompt,
      requireActivePrompt: false,
      caller: { skillId: 'path-task-design' },
      buildUserPayload: () => ({
        milestone: promptInputRecord.milestone,
        previousMilestone: promptInputRecord.previousMilestone || null,
        cognitiveCore: promptInputRecord.cognitiveCore,
        normalizedInput: enrichedNormalizedInput,
        materials: promptInputRecord.materials || null,
        repairHints: promptInputRecord.repairHints || null,
        __promptOverridden: true,
      }),
      parseRawOutput: (raw: string) => {
        const parsed = extractJson(raw);
        return { parsed, extractedJson: parsed ? JSON.stringify(parsed) : null };
      },
      normalizeOutput: (parsed: unknown) => ({ parsed }),
      validateParsedOutput: () => ({ valid: true }),
      retryStrategy: { maxAttempts: 2 },
    }, { ...promptInputRecord, systemPromptOverride: systemPrompt });
    return {
      result: promptResult as unknown as SkillEvalResult,
      parsed: promptResult?.output?.parsed || null,
    };
  }

  throw new Error(`不支持的评估 skill: ${skillId}`);
}

/**
 * Skill 契约校验（path/stage 复用 validator；goal 结构化校验）
 * 返回 checks 供前端逐项展示；goal 返回空 checks（由调用方基于 executeSkill result 计算）
 */
export async function runSkillChecks(params: {
  skillId: string;
  parsed: unknown;
  expectations: unknown;
  caseItem: EvalCaseItem;
}): Promise<{ checks: Record<string, boolean>; parsed: unknown }> {
  const { skillId, parsed, expectations } = params;
  const checks: Record<string, boolean> = {};

  if (skillId === 'skill:goal-conversation') {
    return { checks, parsed };
  }

  const expect = isRecord(expectations) ? expectations : {};
  if (!parsed) {
    checks.parsed = false;
    return { checks, parsed };
  }
  checks.parsed = true;
  const parsedRecord = isRecord(parsed) ? parsed : {};

  if (skillId === 'skill:path-planning') {
    const expectedMilestones = typeof expect.expectedMilestones === 'number' ? expect.expectedMilestones : null;
    const validation = validatePathPlanningOutput(parsed, expectedMilestones);
    checks.contractValid = validation.valid;
    const milestoneCount = Array.isArray(parsedRecord.milestones) ? parsedRecord.milestones.length : 0;
    checks.milestoneCount = milestoneCount as unknown as boolean;
    if (expectedMilestones !== null) {
      checks.milestoneCountMatchesExpected = milestoneCount === expectedMilestones;
    }
    checks.namePresent = typeof parsedRecord.name === 'string' && parsedRecord.name.trim().length > 0;
    checks.milestonesPresent = Array.isArray(parsedRecord.milestones) && parsedRecord.milestones.length > 0;
    checks.cognitiveCorePresent = !!parsedRecord.cognitiveCore;
    if (Array.isArray(expect.mustIncludeFields)) {
      for (const field of asUnknownArray(expect.mustIncludeFields)) {
        checks[`mustInclude:${field}`] = JSON.stringify(parsed).includes(String(field));
      }
    }
    // 人话检查：输出中必须出现的文字（覆盖 name/title/描述等自然语言内容）
    if (Array.isArray(expect.mustContainText)) {
      for (const phrase of asUnknownArray(expect.mustContainText)) {
        checks[`mustContain:${phrase}`] = JSON.stringify(parsed).includes(String(phrase));
      }
    }
  }

  if (skillId === 'skill:path-task-design') {
    const validation = validateStageDesignerOutput(parsed);
    checks.contractValid = validation.valid;
    const subtaskCount = Array.isArray(parsedRecord.subtasks) ? parsedRecord.subtasks.length : 0;
    checks.subtaskCount = subtaskCount as unknown as boolean;
    if (typeof expect.expectedSubtaskCount === 'number') {
      checks.subtaskCountMatchesExpected = subtaskCount === expect.expectedSubtaskCount;
    }
    checks.subtasksPresent = Array.isArray(parsedRecord.subtasks) && parsedRecord.subtasks.length > 0;
    if (Array.isArray(expect.mustIncludeFields)) {
      for (const field of asUnknownArray(expect.mustIncludeFields)) {
        checks[`mustInclude:${field}`] = JSON.stringify(parsed).includes(String(field));
      }
    }
    // 人话检查：输出中必须出现的文字
    if (Array.isArray(expect.mustContainText)) {
      for (const phrase of asUnknownArray(expect.mustContainText)) {
        checks[`mustContain:${phrase}`] = JSON.stringify(parsed).includes(String(phrase));
      }
    }
  }

  return { checks, parsed };
}

export async function resolvePrompt(
  canonicalAgentId: string,
  payload: unknown
): Promise<{
  systemPrompt: string;
  source: 'custom' | 'version' | 'active';
  promptVersion: number | null;
  model: string | null;
}> {
  const payloadRecord: UnknownRecord = isRecord(payload) ? payload : {};
  if (typeof payloadRecord.customPrompt === 'string' && payloadRecord.customPrompt.trim()) {
    return {
      systemPrompt: payloadRecord.customPrompt,
      source: 'custom',
      promptVersion: null,
      model: (payloadRecord.model as string) || null,
    };
  }

  if (typeof payloadRecord.promptVersionId === 'string' && payloadRecord.promptVersionId) {
    const row = await findAgentPromptById(payloadRecord.promptVersionId);
    if (!row) throw new Error(`promptVersionId ${payloadRecord.promptVersionId} 不存在`);
    return {
      systemPrompt: row.systemPrompt,
      source: 'version',
      promptVersion: row.version,
      model: (payloadRecord.model as string) || null,
    };
  }

  if (typeof payloadRecord.promptVersion === 'number') {
    const row = await findAgentPromptByVersion(canonicalAgentId, payloadRecord.promptVersion);
    if (!row) throw new Error(`promptVersion ${payloadRecord.promptVersion} 不存在`);
    return {
      systemPrompt: row.systemPrompt,
      source: 'version',
      promptVersion: row.version,
      model: (payloadRecord.model as string) || null,
    };
  }

  const active = await findActiveAgentPrompt(canonicalAgentId);
  if (!active) throw new Error(`agent ${canonicalAgentId} 当前没有 ACTIVE prompt`);
  return {
    systemPrompt: active.systemPrompt,
    source: 'active',
    promptVersion: active.version,
    model: (payloadRecord.model as string) || null,
  };
}

/**
 * skill-catalog — 用于前端可视化字段选择器 (SkillFieldPicker)
 * GET /admin/prompt-ops/skill-catalog
 *
 * 返回三级树:
 *   [
 *     {
 *       agentId: 'goal-agent',
 *       agentName: '目标 Agent',
 *       skills: [
 *         {
 *           skillId: 'skill:goal-conversation',
 *           skillName: 'goal-conversation',
 *           inputFields: [{ path, valueType, note }, ...],   // 从 ## 输入说明 json 抽
 *           outputFields: [{ path, valueType, note }, ...],  // 从 ## 输出规格 json 抽
 *         }
 *       ]
 *     }
 *   ]
 *
 * 数据源:
 *   - agent → skill 嵌套: agent-manifest.service
 *   - 字段表: 从每个 skill 的 DB ACTIVE prompt 调 parsePromptSchema 抽
 *
 * 注: 跨 stage 字段引用 (例如 path-agent 引用 goal-agent 的 surface_goal) 走 outputFields,
 * 当前 stage 内部引用 (例如 path-planning 引用上游 normalizedInput) 走 inputFields.
 */
export function safeParse<T>(value: string | null | undefined, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}
