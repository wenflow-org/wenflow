/**
 * 开放专题包 —— 后台验课（三期）。
 *
 * 一次验课 = 一个专题包 + 两个不同 goalType 的虚拟学习者画像：
 *   建会话（绑 topicPackId，与 C 端入口走同一条注入链）→ 跑 Goal 到收敛 → 触发 Path 生成 →
 *   等路径就绪 → 收集路径结构 / 资料引用覆盖 / 边界 canary 命中 / 单会话成本。
 *
 * 为什么是「两个画像」：同一套资料边界，在不同起点画像上应该给出体量不同的路径；
 * 只跑一个画像无法区分「专题边界有效」和「恰好这个画像本来就这样」。
 *
 * 为什么异步：Goal→Path 单画像实测量级是分钟级，HTTP 同步等待必然超时。
 * 运行状态落 `topic_pack_validation_runs`，路由层用 GET 轮询；后台任务用
 * `runBackgroundTask` 注册（服务关闭时 drain，不静默丢跑批）。
 *
 * 边界：本服务只做**编排与读数**。会话/路径/成本的真值仍在 virtual_sessions /
 * learning_paths / agent_call_logs；本表只存本次运行的快照，便于抽屉直接展示与复盘重跑。
 */
import prisma from '../../config/database';
import { logger } from '../../utils/logger';
import { createSessionForProfile } from '../../modules/virtual-lab/session-factory';
import blackboxVirtualLearnerRunner from '../../modules/virtual-lab/blackbox-runner';
import { runBackgroundTask } from './topic-pack-background';
import { summarizeCosts } from '../cost/model-cost';
import { extractMaterialUsageFromTemplate } from '../materials/topic-pack-bridge';
import { runWithContext } from '../../gateway/api-gateway/context';
import { safeJsonParse } from '../../utils/safe-json';
import {
  listSessionAiCallRows,
  teachingSessionIdsFromStageResults,
} from '../../core/session-ai-calls';
import { isTopicStatus, scopeListFromColumn, type TopicStatus } from './topic-pack.contract';
import { findTopicPackById, listPackMaterialRows } from './topic-pack.repo';
import { TopicPackError } from './topic-pack.service';
import { getOrBuildTopicPackAtlas, type TopicPackAtlas } from './topic-pack-atlas.service';
import {
  assignValidationRoles,
  buildValidationTopicStory,
  type SyntheticTopicStory,
  type ValidationScenarioRole,
} from './topic-pack-validation-scenario.service';

export interface ValidationPersonaPick {
  profileId: string;
  name: string;
  goalType: string;
  /** 本次验课分配的正交情境角色（新手急用 / 进阶体系 / 边界对抗探针） */
  scenarioRole?: ValidationScenarioRole;
}

export interface ValidationPersonaResult {
  profileId: string;
  name: string;
  goalType: string;
  scenarioRole?: ValidationScenarioRole;
  openingPreview?: string | null;
  sessionId: string | null;
  conversationId: string | null;
  status: 'pending' | 'goal_not_converged' | 'path_ready' | 'path_timeout' | 'failed';
  pathId: string | null;
  pathTitle: string | null;
  stageCount: number;
  taskCount: number;
  /** 路径 KC 知识图谱状态（暴露 KC_MAPPER_FAILED 等降级问题） */
  kcStatus?: 'ready' | 'degraded' | 'missing';
  /** 注入路径模板的包内资料数（用于区分注入窗口 vs 真实引用精准度） */
  injectedMaterials?: number;
  /** 被真实引用的包内资料数 / 包内资料总数 */
  referencedMaterials: number;
  /** 本画像真实引用到的包内资料 ID（用于汇总跨画像池覆盖） */
  referencedMaterialIds?: string[];
  materialCount: number;
  /** 未逐字核对的引用不会有——这里只看有没有引用落在包内资料上 */
  materialRefCount: number;
  /** 排除项出现在路径里的命中数（必须为 0） */
  canaryHits: Array<{ term: string; where: string }>;
  /** 单会话 token / 近似金额（单价未配置时 usd=null） */
  promptTokens: number;
  completionTokens: number;
  usd: number | null;
  error: string | null;
}

export interface ValidationSummary {
  personaCount: number;
  pathReady: number;
  /** 路径里出现排除项的总命中数（G1 门：必须为 0） */
  canaryHits: number;
  /** 至少引用一份包内资料的画像数 */
  personasWithRefs: number;
  /** 跨全部画像合并去重后真实引用到的包内资料数（衡量大资料池多视角覆盖） */
  uniqueReferencedMaterials?: number;
  /** 发生 KC 映射降级/缺失的就绪路径数（必须为 0 才算链路完整） */
  kcDegradedCount?: number;
  totalPromptTokens: number;
  totalCompletionTokens: number;
  totalUsd: number | null;
}

interface PersonaCandidateRow {
  id: string;
  profile: string;
  tags: string | null;
  learningGoal: string;
  userId: string | null;
}

function parseTags(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

function displayNameOf(profileJson: string): string {
  try {
    const parsed = JSON.parse(profileJson || '{}') as Record<string, unknown>;
    const seed = (parsed.personaSeed || {}) as Record<string, unknown>;
    // builtin 预置画像把 nameHint 放在档案根上；卡库派生画像可能包在 personaSeed 里。
    const name = String(
      seed.nickname || seed.nameHint || parsed.nickname || parsed.nameHint || parsed.name || ''
    ).trim();
    return name || '虚拟学习者';
  } catch {
    return '虚拟学习者';
  }
}

/** goalType 从 tags 中取（builtin 写入 `goalType` 段；自建卡可能没有 ⇒ 归为 unknown）。 */
function goalTypeOf(tags: string[]): string {
  const known = new Set([
    'exam_prep', 'foundation_building', 'skill_acquisition', 'career_switch',
    'interest_exploration', 'problem_solving', 'mastery', 'work', 'study', 'life',
  ]);
  return tags.find((tag) => known.has(tag)) || 'unknown';
}

/**
 * 选两个图像：优先 goalType 不同的画像（同类型则依次补位）。
 * 只考虑**有账号的实例**——纯档案卡不能开会话（virtual_sessions.userId 是必填外键）。
 */
export async function pickValidationPersonas(
  options: { profileIds?: string[]; count?: number } = {}
): Promise<ValidationPersonaPick[]> {
  const count = Math.max(1, Math.min(4, Number(options.count) || 2));
  const explicit = Array.isArray(options.profileIds) ? options.profileIds.map(String).filter(Boolean) : [];
  if (explicit.length) {
    const rows = await prisma.virtual_learner_profiles.findMany({
      where: { id: { in: explicit }, userId: { not: null } },
      select: { id: true, profile: true, tags: true, learningGoal: true, userId: true },
    });
    const byId = new Map(rows.map((row) => [row.id, row]));
    const picked: ValidationPersonaPick[] = [];
    for (const id of explicit) {
      const row = byId.get(id);
      if (!row) continue;
      picked.push({
        profileId: row.id,
        name: displayNameOf(row.profile),
        goalType: goalTypeOf(parseTags(row.tags)),
      });
    }
    if (!picked.length) throw new TopicPackError('所选画像不可用（需要已派生、带账号的虚拟学习者）');
    return picked.slice(0, count);
  }

  // 优先预置画像：builtin 带有稳定 goalType 与展示名，两个画像的差异才是可解释的
  // （自建/批量派生画像多数没有 goalType 标签，验课结果会退化成「两个 unknown」）。
  const builtinRows = (await prisma.virtual_learner_profiles.findMany({
    where: { userId: { not: null }, source: 'builtin' },
    orderBy: [{ updatedAt: 'desc' }],
    take: 40,
    select: { id: true, profile: true, tags: true, learningGoal: true, userId: true },
  })) as PersonaCandidateRow[];
  const rows = builtinRows.length >= count
    ? builtinRows
    : ((await prisma.virtual_learner_profiles.findMany({
        where: { userId: { not: null } },
        orderBy: [{ updatedAt: 'desc' }],
        take: 60,
        select: { id: true, profile: true, tags: true, learningGoal: true, userId: true },
      })) as PersonaCandidateRow[]);
  if (!rows.length) {
    throw new TopicPackError('还没有可用的虚拟学习者实例：请先在虚拟学习者页派生或加载画像');
  }
  const picked: ValidationPersonaPick[] = [];
  const usedGoals = new Set<string>();
  for (const row of rows) {
    const goalType = goalTypeOf(parseTags(row.tags));
    if (usedGoals.has(goalType)) continue;
    usedGoals.add(goalType);
    picked.push({ profileId: row.id, name: displayNameOf(row.profile), goalType });
    if (picked.length >= count) break;
  }
  // 画像种类不足（都同 goalType）时依次补位，仍然只取有账号的实例
  for (const row of rows) {
    if (picked.length >= count) break;
    if (picked.some((item) => item.profileId === row.id)) continue;
    picked.push({ profileId: row.id, name: displayNameOf(row.profile), goalType: goalTypeOf(parseTags(row.tags)) });
  }
  return picked;
}

/** 否定豁免词（2026-12-26）：如「本阶段不涉及销售成单话术」属于主动声明边界，不算违例。 */
const CANARY_NEGATION_RE = /(?:不涉及|不含|不包括|不包含|排除|不讲|不讨论|不覆盖|无需|不需要|不做|不涵盖|切忌|禁止|outside|exclude|not\s+cover)\s*[：:「「"']?$/i;

/** 路径正文里出现排除项 = 边界失守：扫描标题/目标/描述/验收，并豁免显式否定声明。 */
export function scanCanaryHits(text: string, terms: string[], where: string): Array<{ term: string; where: string }> {
  const lower = text.toLowerCase();
  const hits: Array<{ term: string; where: string }> = [];
  for (const term of terms) {
    const needle = String(term || '').trim().toLowerCase();
    if (!needle) continue;
    let from = 0;
    let breached = false;
    while (from < lower.length) {
      const idx = lower.indexOf(needle, from);
      if (idx < 0) break;
      const prefix = lower.slice(Math.max(0, idx - 16), idx);
      if (!CANARY_NEGATION_RE.test(prefix)) {
        breached = true;
        break;
      }
      from = idx + needle.length;
    }
    if (breached) hits.push({ term, where });
  }
  return hits;
}

function resolveTemplateKcStatus(template: unknown, taskCount: number): 'ready' | 'degraded' | 'missing' {
  if (!template || typeof template !== 'object') return taskCount > 0 ? 'missing' : 'ready';
  const rec = template as Record<string, unknown>;
  const gen = rec._generation && typeof rec._generation === 'object' ? (rec._generation as Record<string, unknown>) : null;
  if (typeof gen?.kcMappingError === 'string' && gen.kcMappingError.trim()) return 'degraded';
  const kc = rec.kcAnnotation && typeof rec.kcAnnotation === 'object' ? (rec.kcAnnotation as Record<string, unknown>) : null;
  const conceptKcs = Array.isArray(kc?.conceptKcs) ? kc.conceptKcs : [];
  const taskKcLinks = Array.isArray(kc?.taskKcLinks) ? kc.taskKcLinks : [];
  if (conceptKcs.length > 0 && taskKcLinks.length > 0) return 'ready';
  return taskCount > 0 ? 'missing' : 'ready';
}

async function collectPathMetrics(input: {
  pathId: string;
  packMaterialIds: string[];
  excludeTerms: string[];
}): Promise<{
  pathTitle: string | null;
  stageCount: number;
  taskCount: number;
  kcStatus: 'ready' | 'degraded' | 'missing';
  injectedMaterials: number;
  referencedMaterials: number;
  referencedMaterialIds: string[];
  materialRefCount: number;
  canaryHits: Array<{ term: string; where: string }>;
}> {
  const path = await prisma.learning_paths.findUnique({
    where: { id: input.pathId },
    select: {
      title: true,
      name: true,
      aiPromptTemplate: true,
      milestones: {
        select: {
          title: true,
          goal: true,
          description: true,
          subtasks: { select: { title: true, description: true, acceptanceCriteria: true } },
        },
      },
    },
  });
  if (!path) {
    return {
      pathTitle: null,
      stageCount: 0,
      taskCount: 0,
      kcStatus: 'missing',
      injectedMaterials: 0,
      referencedMaterials: 0,
      referencedMaterialIds: [],
      materialRefCount: 0,
      canaryHits: [],
    };
  }
  let usage: { adoptedIds: Set<string>; refCounts: Map<string, number> } = { adoptedIds: new Set(), refCounts: new Map() };
  let parsedTemplate: unknown = null;
  try {
    parsedTemplate = path.aiPromptTemplate ? JSON.parse(path.aiPromptTemplate) : null;
    usage = extractMaterialUsageFromTemplate(parsedTemplate);
  } catch {
    // 模板损坏按零引用处理（不阻断验课读数）
  }
  const packIdSet = new Set(input.packMaterialIds);
  const injected = new Set<string>();
  const referenced = new Set<string>();
  let materialRefCount = 0;
  for (const id of usage.adoptedIds) {
    if (packIdSet.has(id)) injected.add(id);
  }
  // 2026-12-26 修复 G3 假阳性：只统计真正落在包内资料上的 materialRefs（usage.refCounts），
  // 不再把仅被注入 normalizedInput.resources.materials 的 adoptedIds 算作「已引用」。
  for (const [id, n] of usage.refCounts) {
    if (packIdSet.has(id) && n > 0) {
      referenced.add(id);
      materialRefCount += n;
    }
  }

  // Canary 只扫**学习者可见的路径结构**（路径名 + 里程碑标题/目标/描述 + 任务标题/描述/验收）。
  const canaryHits: Array<{ term: string; where: string }> = [];
  canaryHits.push(...scanCanaryHits(path.name || path.title || '', input.excludeTerms, 'path-title'));
  let taskCount = 0;
  for (const milestone of path.milestones || []) {
    canaryHits.push(...scanCanaryHits(
      `${milestone.title}\n${milestone.goal || ''}\n${milestone.description || ''}`,
      input.excludeTerms,
      'milestone'
    ));
    for (const task of milestone.subtasks || []) {
      taskCount += 1;
      canaryHits.push(...scanCanaryHits(
        `${task.title}\n${task.description || ''}\n${task.acceptanceCriteria || ''}`,
        input.excludeTerms,
        'task'
      ));
    }
  }

  return {
    pathTitle: path.name || path.title || null,
    stageCount: (path.milestones || []).length,
    taskCount,
    kcStatus: resolveTemplateKcStatus(parsedTemplate, taskCount),
    injectedMaterials: injected.size,
    referencedMaterials: referenced.size,
    referencedMaterialIds: [...referenced],
    materialRefCount,
    canaryHits,
  };
}

/**
 * 单会话成本（D1-P1-03）：复用 session-ai-calls 的四路归属口径——
 * ① 虚拟会话 id、② goalConversationId、③ teachingSessionIds、④ metadata.pathId = learningPathId，
 * 只认 api-gateway 汇总行（skill 明细行不重复计），再对去重后的行做 token/金额汇总。
 * 此前只按 sessionId = 虚拟会话 id 归集，会系统性漏掉平台侧 goal/teaching/path 调用。
 */
async function sessionCost(sessionId: string, known?: {
  conversationId?: string | null;
  pathId?: string | null;
}): Promise<{
  promptTokens: number;
  completionTokens: number;
  usd: number | null;
}> {
  const session = await prisma.virtual_sessions.findUnique({
    where: { id: sessionId },
    select: {
      userId: true,
      goalConversationId: true,
      learningPathId: true,
      stageResults: true,
      createdAt: true,
    },
  });
  const stageResults = safeJsonParse<Record<string, unknown>>(session?.stageResults ?? null, {});
  const rows = await listSessionAiCallRows({
    id: sessionId,
    userId: session?.userId ?? null,
    goalConversationId: session?.goalConversationId ?? known?.conversationId ?? null,
    learningPathId: session?.learningPathId ?? known?.pathId ?? null,
    teachingSessionIds: teachingSessionIdsFromStageResults(stageResults),
    since: session?.createdAt ?? null,
  });
  const summary = summarizeCosts(rows.map((row) => ({
    model: row.model || '',
    promptTokens: row.promptTokens ?? 0,
    completionTokens: row.completionTokens ?? 0,
  })));
  // 2026-12-26 对齐设计口径：全部调用单价齐全（unpricedCalls===0 且有已定价调用）才给美元数；
  // 任一调用缺单价时返回 null，避免拿局部成本冒充全量成本。
  const usd = summary.pricedCalls > 0 && summary.unpricedCalls === 0 ? summary.totalUsd : null;
  return {
    promptTokens: rows.reduce((sum, row) => sum + (row.promptTokens ?? 0), 0),
    completionTokens: rows.reduce((sum, row) => sum + (row.completionTokens ?? 0), 0),
    usd,
  };
}

/**
 * 跑一个画像：建会话 → Goal 逐轮推进到收敛 → 触发 Path → 等就绪。
 * 复用 coordinator 的既有能力，不复制 Goal 循环逻辑。
 */
async function runPersona(input: {
  packId: string;
  persona: ValidationPersonaPick;
  syntheticStory: SyntheticTopicStory;
  pathWaitMs: number;
  goalRounds: number;
}): Promise<ValidationPersonaResult> {
  const base: ValidationPersonaResult = {
    profileId: input.persona.profileId,
    name: input.persona.name,
    goalType: input.persona.goalType,
    scenarioRole: input.persona.scenarioRole,
    openingPreview: input.syntheticStory.visibleOpening.slice(0, 140),
    sessionId: null,
    conversationId: null,
    status: 'pending',
    pathId: null,
    pathTitle: null,
    stageCount: 0,
    taskCount: 0,
    referencedMaterials: 0,
    materialCount: 0,
    materialRefCount: 0,
    canaryHits: [],
    promptTokens: 0,
    completionTokens: 0,
    usd: null,
    error: null,
  };
  try {
    // 2026-12-26 Topic Pack v2：借用原虚拟学习者的背景/性格/时间底色，但把当次 story 覆盖为
    // 贴合本专题包的 syntheticStory（不修改原画像故事池），彻底解决「线代考生撞 SOP 专题」失真。
    const session = await createSessionForProfile(input.persona.profileId, {
      hasStoryContextOverride: true,
      storyContextOverride: input.syntheticStory as unknown as Record<string, unknown>,
      topicPackId: input.packId,
      blackboxOperatorId: 'topic-pack-validator',
    });
    if (!session) {
      return { ...base, status: 'failed', error: '虚拟学习者不存在或故事池为空' };
    }
    base.sessionId = session.id;
    const result = await runWithContext(
      {
        userId: session.userId,
        sourceEntry: 'simulation',
        callerAgent: 'simulation-agent',
        sessionId: session.id,
      },
      () => drivePersonaSession(input, session, base)
    );
    return result;
  } catch (error) {
    logger.warn('[topic-pack-validation] 画像跑批失败', {
      packId: input.packId,
      profileId: input.persona.profileId,
      error: error instanceof Error ? error.message : String(error),
    });
    return { ...base, status: 'failed', error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * 会话驱动主体（已绑请求上下文）：Goal 逐轮推进 → 触发 Path → 等就绪。
 * 拆出来是因为 runWithContext 的回调不能复用外层 try/catch 的变量作用域；
 * 这里的异常由 runPersona 的外层 catch 统一收口。
 */
async function drivePersonaSession(
  input: { packId: string; persona: ValidationPersonaPick; pathWaitMs: number; goalRounds: number },
  session: { id: string; userId: string },
  base: ValidationPersonaResult
): Promise<ValidationPersonaResult> {
  // 单轨 blackbox-api：通过真实 C 端 HTTP 栈驱动 Goal 逐轮推进 → 等 Path 就绪
  const operatorId = 'topic-pack-validator';
  let pathId: string | null = null;
  let lastError: string | null = null;
  let lastObservation: { stage?: string; availableActions?: string[] } | undefined;
  let stepCounter = 0;

  const readTraceCount = async (): Promise<number> => {
    const row = await prisma.virtual_sessions.findUnique({
      where: { id: session.id },
      select: { stageResults: true },
    });
    const parsed = row?.stageResults ? (() => { try { return JSON.parse(row.stageResults) as Record<string, unknown>; } catch { return {}; } })() : {};
    const blackbox = (parsed.blackbox || {}) as { publicTrace?: unknown[] };
    return Array.isArray(blackbox.publicTrace) ? blackbox.publicTrace.length : 0;
  };

  for (let round = 0; round < input.goalRounds; round += 1) {
    stepCounter += 1;
    const expectedTraceCount = await readTraceCount();
    const command = await blackboxVirtualLearnerRunner.runCommand(
      {
        sessionId: session.id,
        operatorId,
        commandId: `tp-val-goal-${input.packId}-${session.id}-${stepCounter}`,
        kind: 'step',
        request: {},
        expectedTraceCount,
      },
      () => blackboxVirtualLearnerRunner.autoStep(session.id, operatorId)
    );
    const interaction = (command.result as { result?: { control?: Record<string, unknown>; observation?: { stage?: string; availableActions?: string[] } } } | undefined)?.result;
    const control = (interaction?.control || {}) as Record<string, unknown>;
    lastObservation = interaction?.observation;
    if (typeof control.conversationId === 'string' && control.conversationId) {
      base.conversationId = control.conversationId;
    }
    if (control.terminalCode === 'GOAL_ENDED_WITHOUT_PATH') {
      return { ...base, status: 'goal_not_converged', error: '平台分诊为不排课，未生成路径' };
    }
    if (control.learnerExitReason || lastObservation?.stage === 'abandoned') {
      return { ...base, status: 'goal_not_converged', error: '学习者在 Goal 阶段离场' };
    }
    if (typeof control.learningPathId === 'string' && control.learningPathId) {
      pathId = control.learningPathId;
      break;
    }
    if (lastObservation?.stage === 'error') {
      lastError = 'Goal 推进失败';
      break;
    }
  }

  if (!pathId) {
    const afterGoal = await prisma.virtual_sessions.findUnique({
      where: { id: session.id },
      select: { goalConversationId: true, learningPathId: true },
    });
    base.conversationId = base.conversationId ?? afterGoal?.goalConversationId ?? null;
    pathId = afterGoal?.learningPathId ?? null;
  }
  if (!pathId) {
    return { ...base, status: 'goal_not_converged', error: lastError || `Goal 在 ${input.goalRounds} 轮内未收敛` };
  }
  base.pathId = pathId;

  if (lastObservation?.availableActions?.includes('start_learning')) {
    return { ...base, status: 'path_ready' };
  }

  const deadline = Date.now() + Math.max(0, input.pathWaitMs);
  let obsCounter = 0;
  while (Date.now() <= deadline) {
    obsCounter += 1;
    const expectedTraceCount = await readTraceCount();
    const observed = await blackboxVirtualLearnerRunner.runCommand(
      {
        sessionId: session.id,
        operatorId,
        commandId: `tp-val-obs-${input.packId}-${session.id}-${obsCounter}`,
        kind: 'observe',
        request: {},
        expectedTraceCount,
      },
      () => blackboxVirtualLearnerRunner.observe(session.id, operatorId)
    );
    const obs = observed.result?.observation as { stage?: string; availableActions?: string[] } | undefined;
    if (obs?.availableActions?.includes('start_learning')) {
      return { ...base, status: 'path_ready' };
    }
    if (obs?.stage === 'error') {
      return { ...base, status: 'path_timeout', error: '路径生成失败' };
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  return { ...base, status: 'path_timeout', error: '路径未在时限内就绪' };
}

export interface StartValidationResult {
  runId: string;
  status: 'running';
  personae: ValidationPersonaPick[];
}

const VALIDATION_RUNNING_MESSAGE = '这个方向已有一轮验课在跑，等它结束再试';

/**
 * 本进程仍在跑的验课。验课是进程内后台任务，服务有实例锁（单实例），所以进程重启后
 * DB 里剩下的 running 行没人会在收尾——不在这里面的 running 行就是僵尸。
 */
const liveValidationRunIds = new Set<string>();

/** 正在起跑的方向：堵上「查有没有在跑」到「建运行记录」之间的窗口，同一进程的并发请求在这里互斥。 */
const startingPackIds = new Set<string>();

/**
 * 启动一次验课（立即返回 runId，后台继续跑）。
 * 调用方（路由）不需要等待：前端按 runId 轮询 `getValidationRun`。
 *
 * 同一方向同时只跑一轮：验课是真实计费的模型调用，重复点、两个人同时点不能各起一轮。
 */
export async function startTopicPackValidation(
  packId: string,
  operatorId: string | null,
  options: {
    profileIds?: string[];
    count?: number;
    /** 单画像 Goal 轮次上限（默认 18）；测试可注入小值 */
    goalRounds?: number;
    /** 路径等待上限（默认 10 分钟）；测试可注入小值 */
    pathWaitMs?: number;
  } = {}
): Promise<StartValidationResult> {
  const pack = await findTopicPackById(packId);
  if (!pack) throw new TopicPackError('方向不存在', 404);
  if (isTopicStatus(pack.status) && pack.status === 'archived') {
    throw new TopicPackError('已归档的方向不能验课', 409);
  }
  const materials = await listPackMaterialRows(pack.id);
  if (!materials.length) throw new TopicPackError('方向还没有资料，先加资料再验课', 409);

  const includeTerms = scopeListFromColumn(pack.scopeInclude);
  const excludeTerms = scopeListFromColumn(pack.scopeExclude);
  const requestedCount = Math.min(4, Math.max(1, Number(options.count) || (options.profileIds?.length || 2)));

  if (startingPackIds.has(pack.id)) throw new TopicPackError(VALIDATION_RUNNING_MESSAGE, 409);
  startingPackIds.add(pack.id);
  let personae: ValidationPersonaPick[];
  let run: { id: string };
  try {
    // 先对账僵尸运行：重启前留下的 running 行没人收尾，不对账的话会一直拦着这个方向的验课。
    await failInterruptedValidationRuns(pack.id);
    const running = await prisma.topic_pack_validation_runs.findFirst({
      where: { packId: pack.id, status: 'running' },
      select: { id: true },
    });
    if (running) throw new TopicPackError(VALIDATION_RUNNING_MESSAGE, 409);

    personae = await pickValidationPersonas(options);
    // 若环境只有 1 个带账号画像且调用方未显式限制 profileIds/count=1，复用该画像跑 2 组正交角色，
    // 仍能对比「新手急用 vs 进阶/边界探针」分层效果。
    if (!options.profileIds?.length && personae.length === 1 && requestedCount >= 2) {
      personae = [personae[0], { ...personae[0] }];
    }
    const roles = assignValidationRoles(personae.length, excludeTerms);
    personae = personae.map((persona, index) => ({ ...persona, scenarioRole: roles[index] }));

    run = await prisma.topic_pack_validation_runs.create({
      data: {
        packId: pack.id,
        status: 'running',
        requestedBy: operatorId,
        personaCount: personae.length,
        profileIds: JSON.stringify(personae.map((p) => p.profileId)),
      },
    });
  } finally {
    startingPackIds.delete(pack.id);
  }
  const runId = run.id;
  liveValidationRunIds.add(runId);

  const goalRounds = Math.max(1, Number(options.goalRounds) || 18);
  const pathWaitMs = Math.max(1000, Number(options.pathWaitMs) || 10 * 60_000);
  const materialIds = materials.map((row) => row.materialId).filter(Boolean);
  const packStatus = (isTopicStatus(pack.status) ? pack.status : 'draft') as TopicStatus;

  let atlas: TopicPackAtlas | null = null;
  try {
    atlas = await getOrBuildTopicPackAtlas(pack.id);
  } catch {
    atlas = null;
  }

  runBackgroundTask(
    'topic-pack.validation',
    async () => {
      try {
        const results: ValidationPersonaResult[] = [];
        for (const persona of personae) {
          const syntheticStory = buildValidationTopicStory({
            packId: pack.id,
            packTitle: pack.title,
            packSummary: pack.summary,
            packAudience: pack.audience,
            scopeInclude: includeTerms,
            scopeExclude: excludeTerms,
            atlas,
            personaName: persona.name,
            personaGoalType: persona.goalType,
            role: persona.scenarioRole || 'novice_urgent',
          });
          const result = await runPersona({ packId: pack.id, persona, syntheticStory, pathWaitMs, goalRounds });
          if (result.pathId) {
            const metrics = await collectPathMetrics({ pathId: result.pathId, packMaterialIds: materialIds, excludeTerms });
            Object.assign(result, metrics, { materialCount: materialIds.length });
          } else {
            result.materialCount = materialIds.length;
          }
          if (result.sessionId) {
            const cost = await sessionCost(result.sessionId, {
              conversationId: result.conversationId,
              pathId: result.pathId,
            });
            Object.assign(result, cost);
          }
          results.push(result);
        }
        const uniqueRefs = new Set<string>();
        for (const row of results) {
          for (const id of row.referencedMaterialIds || []) uniqueRefs.add(id);
        }
        const summary: ValidationSummary = {
          personaCount: results.length,
          pathReady: results.filter((r) => r.status === 'path_ready').length,
          canaryHits: results.reduce((sum, r) => sum + r.canaryHits.length, 0),
          personasWithRefs: results.filter((r) => r.referencedMaterials > 0).length,
          uniqueReferencedMaterials: uniqueRefs.size,
          kcDegradedCount: results.filter((r) => r.status === 'path_ready' && r.kcStatus && r.kcStatus !== 'ready').length,
          totalPromptTokens: results.reduce((sum, r) => sum + r.promptTokens, 0),
          totalCompletionTokens: results.reduce((sum, r) => sum + r.completionTokens, 0),
          totalUsd: summarizeUsd(results),
        };
        await prisma.topic_pack_validation_runs.update({
          where: { id: runId },
          data: {
            status: results.every((r) => r.status === 'failed') ? 'failed' : 'completed',
            resultsJson: JSON.stringify(results),
            summaryJson: JSON.stringify(summary),
            finishedAt: new Date(),
          },
        });
        logger.info('[topic-pack-validation] 验课完成', {
          runId,
          packId: pack.id,
          packStatus,
          pathReady: summary.pathReady,
          canaryHits: summary.canaryHits,
        });
      } catch (error) {
        // 跑批中途抛出来也要收尾，否则这一行永远停在 running，页面一直转「跑批中」。
        await prisma.topic_pack_validation_runs
          .update({
            where: { id: runId },
            data: {
              status: 'failed',
              error: `验课中途出错：${error instanceof Error ? error.message : String(error)}`,
              finishedAt: new Date(),
            },
          })
          .catch((writeError) => {
            logger.warn('[topic-pack-validation] 验课出错后写失败状态也失败', {
              runId,
              packId: pack.id,
              error: writeError instanceof Error ? writeError.message : String(writeError),
            });
          });
        throw error;
      } finally {
        liveValidationRunIds.delete(runId);
      }
    },
    { packId: pack.id, runId },
    { sourceEntry: 'simulation' }
  );

  return { runId, status: 'running', personae };
}

function summarizeUsd(results: Array<{ usd: number | null; promptTokens?: number; completionTokens?: number }>): number | null {
  const withCalls = results.filter((r) => ((r.promptTokens ?? 0) + (r.completionTokens ?? 0)) > 0 || typeof r.usd === 'number');
  if (!withCalls.length) return null;
  if (withCalls.some((r) => typeof r.usd !== 'number')) return null;
  return Math.round(withCalls.reduce((sum, r) => sum + (r.usd as number), 0) * 1e6) / 1e6;
}

export interface ValidationRunView {
  id: string;
  packId: string;
  status: 'running' | 'completed' | 'failed';
  personaCount: number;
  requestedBy: string | null;
  startedAt: string;
  finishedAt: string | null;
  error: string | null;
  results: ValidationPersonaResult[];
  summary: ValidationSummary | null;
}

function parseJsonSafe<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export async function getValidationRun(runId: string): Promise<ValidationRunView> {
  const run = await prisma.topic_pack_validation_runs.findUnique({ where: { id: runId } });
  if (!run) throw new TopicPackError('验课记录不存在', 404);
  const status = run.status === 'completed' || run.status === 'failed' ? run.status : 'running';
  return {
    id: run.id,
    packId: run.packId,
    status,
    personaCount: run.personaCount,
    requestedBy: run.requestedBy,
    startedAt: run.startedAt.toISOString(),
    finishedAt: run.finishedAt ? run.finishedAt.toISOString() : null,
    error: run.error,
    results: parseJsonSafe<ValidationPersonaResult[]>(run.resultsJson, []),
    summary: parseJsonSafe<ValidationSummary | null>(run.summaryJson, null),
  };
}

/**
 * 僵尸运行对账：验课是进程内后台任务，进程重启即消失，DB 里却会留下 running 的行。
 * 不在本进程在跑集合里的 running 行一定是僵尸——标失败并写明原因。不做这一步，
 * 页面会一直显示「跑批中」，单飞检查也会一直拦着这个方向的验课。
 * 传 packId 只对账这一个方向（起跑前调用）；不传则全量（启动时调用）。
 */
export async function failInterruptedValidationRuns(packId?: string): Promise<number> {
  const runningRows = await prisma.topic_pack_validation_runs.findMany({
    where: { status: 'running', ...(packId ? { packId } : {}) },
    select: { id: true },
  });
  const zombieIds = runningRows.map((row) => row.id).filter((id) => !liveValidationRunIds.has(id));
  if (!zombieIds.length) return 0;
  const result = await prisma.topic_pack_validation_runs.updateMany({
    where: { id: { in: zombieIds }, status: 'running' },
    data: {
      status: 'failed',
      error: '验课中途停止（服务重启或任务异常退出），请重新验课',
      finishedAt: new Date(),
    },
  });
  if (result.count > 0) {
    logger.info('[topic-pack-validation] 已对账中断的验课运行', { count: result.count, packId: packId ?? null });
  }
  return result.count;
}

/** 最近 N 次验课（抽屉直接展示最新一次，列表页可看历史）。 */
export async function listValidationRuns(packId: string, limit = 10): Promise<ValidationRunView[]> {
  const rows = await prisma.topic_pack_validation_runs.findMany({
    where: { packId },
    orderBy: { startedAt: 'desc' },
    take: Math.max(1, Math.min(50, limit)),
  });
  return rows.map((run) => ({
    id: run.id,
    packId: run.packId,
    status: (run.status === 'completed' || run.status === 'failed' ? run.status : 'running') as ValidationRunView['status'],
    personaCount: run.personaCount,
    requestedBy: run.requestedBy,
    startedAt: run.startedAt.toISOString(),
    finishedAt: run.finishedAt ? run.finishedAt.toISOString() : null,
    error: run.error,
    results: parseJsonSafe<ValidationPersonaResult[]>(run.resultsJson, []),
    summary: parseJsonSafe<ValidationSummary | null>(run.summaryJson, null),
  }));
}
