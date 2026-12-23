/**
 * 虚拟学习者会话工厂。
 *
 * 负责"人设 + 故事"的会话启动：选中故事 → 组装 storyContext → 创建 virtual_sessions 行。
 * 同时被 admin 路由与实验矩阵批量运行器复用，保证单一实现。
 */

import { randomUUID as uuidv4, randomBytes } from 'crypto';
import bcrypt from 'bcryptjs';
import prisma from '../../config/database';
import blackboxVirtualLearnerRunner from './blackbox-runner';
import { withKeyedLock } from '../../utils/keyed-lock';
import { appendSessionLogs } from '../../services/platform/virtual-session-log-store';
import { cleanDisplayName } from './services/card-display-name';
import type { StageResults, VirtualSessionRow } from './vlab-types';

export const SIMULATION_FRICTION_BUDGETS = ['none', 'low', 'normal', 'high', 'stress_test'] as const;
export type SimulationFrictionBudget = typeof SIMULATION_FRICTION_BUDGETS[number];

export interface StoryPoolEntry {
  id?: string;
  storyId?: string;
  title?: string;
  storyTitle?: string;
  storyTriggerEvent?: string;
  triggerEvent?: string;
  sourceType?: string | null;
  storyOutline?: string;
  outline?: string;
  visibleOpening?: string;
  hiddenDetails?: unknown;
  misdiagnosis?: string;
  pressurePoints?: unknown;
  behaviorHooks?: unknown;
  problemKnowledge?: unknown;
  goalSeed?: unknown;
  disclosurePlan?: unknown;
  budget?: unknown;
  status?: string;
  createdAt?: string;
  [key: string]: unknown;
}

export interface StoryPoolProfileSource {
  id?: string | null;
  userId?: string | null;
  profile?: string | null;
}

export interface NormalizedStoryPool {
  changed: boolean;
  profileData: Record<string, unknown> & { storyPool: StoryPoolEntry[] };
  storyPool: StoryPoolEntry[];
}

export interface CreateSessionForProfileOptions {
  storyId?: string;
  storyIndex?: number;
  frictionBudget?: SimulationFrictionBudget;
  blackboxOperatorId?: string;
  experimentId?: string | null;
  parentRunId?: string | null;
  actorProfileOverride?: Record<string, unknown> | null;
  storyContextOverride?: Record<string, unknown> | null;
  hasStoryContextOverride?: boolean;
  experimentSnapshotOverride?: Record<string, unknown> | null;
  /**
   * 开放专题包（2026-12-07）：验课时把包 id 绑到模拟会话。
   * 落到 `stageResults.simulationConfig.topicPackId`，主讲链路（simulation.execution.step）
   * 据此把 topicPackId 传给 startConversation —— 模拟学习者因此走与 C 端入口完全相同的
   * 专题注入路径（边界声明 + 包内资料全集），而不是另开一条「验课专用」分支。
   */
  topicPackId?: string | null;
  /**
   * 分诊守门哨兵显式放行（2026-12-17）：故事 `goalSeed.expectPlan === false` 默认拒绝启动，
   * 只有 golden-eval / 手工评测等显式传 true 才允许（这类故事不会生成学习路径）。
   */
  allowTriageStory?: boolean;
}

export interface CreatedVirtualSession extends VirtualSessionRow {
  storyContext: Record<string, unknown> | null | undefined;
  experiment: StageResults['experiment'] | null;
}

export function parseJson<T = unknown>(value: string | null | undefined, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function normalizeText(value: unknown) {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * 审计标注（`primaryBlockType` / `blockTypeEvidence` / `recurrence`）是**作者/评审侧**元数据，
 * 不进入模拟学习者的上下文：避免"观测影响被测对象"——扮演者若知道自己被标成
 * permission_process / emotion_relationship，可能改变表演。只影响 storyContext，
 * 不改存储里的 `virtual_learner_profiles.profile.storyPool`（源头标注仍在）。
 *
 * 2026-11-24 补：卡库旧版把评测标注（`expect` / `group` / `focus` / `webSource` /
 * `privateMaterialBrief`）也放在 goalSeed 里。运行时不消费这些字段，若漏进 storyContext
 * 等于把「该不该出路径 / 作者的诊断结论」直接喂给扮演者，故一并剥离。
 */
const AUTHOR_ANNOTATION_KEYS = [
  'primaryBlockType', 'blockTypeEvidence', 'recurrence',
  'expect', 'group', 'focus', 'webSource', 'privateMaterialBrief',
] as const;

export function stripAuthorAnnotations(goalSeed: unknown): Record<string, unknown> | null {
  if (!goalSeed || typeof goalSeed !== 'object') return null;
  const rest = { ...(goalSeed as Record<string, unknown>) };
  for (const key of AUTHOR_ANNOTATION_KEYS) delete rest[key];
  return rest;
}

function normalizeStoryId(value: unknown) {
  return normalizeText(value).toLowerCase();
}

export function normalizeStoryPoolData(
  profileData: Record<string, unknown> | null | undefined,
): NormalizedStoryPool {
  const storyPoolField = profileData?.storyPool;
  const rawStoryPool: unknown[] = Array.isArray(storyPoolField) ? storyPoolField : [];
  const usedIds = new Set<string>();
  let changed = false;

  const storyPool: StoryPoolEntry[] = rawStoryPool
    .filter((story: unknown): story is StoryPoolEntry => !!story && typeof story === 'object')
    .map((story: StoryPoolEntry, index: number): StoryPoolEntry => {
      const nextStory: StoryPoolEntry = { ...story };
      const rawId = normalizeStoryId(story.id);

      if (!rawId || usedIds.has(rawId)) {
        nextStory.id = `story_${uuidv4()}`;
        changed = true;
      }

      const nextId = normalizeStoryId(nextStory.id);
      usedIds.add(nextId);

      if (!normalizeText(nextStory.title)) {
        nextStory.title = `故事 ${index + 1}`;
        changed = true;
      }

      return nextStory;
    });

  const baseProfileData: Record<string, unknown> = profileData && typeof profileData === 'object' ? profileData : {};
  return {
    changed,
    profileData: {
      ...baseProfileData,
      storyPool,
    },
    storyPool,
  };
}

export async function ensureProfileStoryPool(
  profile: StoryPoolProfileSource | null | undefined,
): Promise<NormalizedStoryPool> {
  const profileId = profile?.id;
  const fallbackNormalized = () => normalizeStoryPoolData(parseJson<Record<string, unknown>>(profile?.profile, {}));
  if (!profileId || !profile) return fallbackNormalized();

  // #170：与课后记忆回写（`vlab-profile:<userId>` 锁）共用同一行画像 JSON。
  // 锁内重新读取画像再归一化 storyPool，避免拿锁外的旧快照整包写回、回滚同期写入的记忆字段。
  const userId = profile.userId || (await prisma.virtual_learner_profiles.findUnique({
    where: { id: profileId },
    select: { userId: true },
  }))?.userId;
  if (!userId) return fallbackNormalized();

  return withKeyedLock(`vlab-profile:${userId}`, async () => {
    const fresh = await prisma.virtual_learner_profiles.findUnique({
      where: { id: profileId },
      select: { profile: true },
    });
    const normalized = normalizeStoryPoolData(parseJson<Record<string, unknown>>(fresh?.profile ?? profile?.profile, {}));

    if (normalized.changed) {
      await prisma.virtual_learner_profiles.update({
        where: { id: profileId },
        data: { profile: JSON.stringify(normalized.profileData) },
      });
      profile.profile = JSON.stringify(normalized.profileData);
    }

    return normalized;
  });
}

export function buildStorySignature(story: StoryPoolEntry | null | undefined) {
  return {
    title: normalizeText(story?.title || story?.storyTitle),
    triggerEvent: normalizeText(story?.storyTriggerEvent || story?.triggerEvent),
  };
}

export function isSameStory(
  story: StoryPoolEntry | null | undefined,
  sessionStory: StoryPoolEntry | null | undefined,
): boolean {
  if (!story || !sessionStory) return false;

  const storyId = normalizeStoryId(story.id || story.storyId);
  const sessionStoryId = normalizeStoryId(sessionStory.storyId || sessionStory.id);
  const storySignature = buildStorySignature(story);
  const sessionSignature = buildStorySignature(sessionStory);

  if (storyId && sessionStoryId && storyId === sessionStoryId) {
    if (!storySignature.title || !sessionSignature.title || storySignature.title === sessionSignature.title) {
      if (!storySignature.triggerEvent || !sessionSignature.triggerEvent || storySignature.triggerEvent === sessionSignature.triggerEvent) {
        return true;
      }
    }
  }

  return !!storySignature.title
    && !!storySignature.triggerEvent
    && storySignature.title === sessionSignature.title
    && storySignature.triggerEvent === sessionSignature.triggerEvent;
}

export function getStoryPool(profile: StoryPoolProfileSource | null | undefined): StoryPoolEntry[] {
  const profileData = parseJson<Record<string, unknown>>(profile?.profile, {});
  return normalizeStoryPoolData(profileData).storyPool;
}

export function pickStoryFromPool(
  profile: StoryPoolProfileSource | null | undefined,
  storyId?: string,
  storyIndex?: number,
): StoryPoolEntry | null {
  const stories = getStoryPool(profile);
  if (!stories.length) return null;

  if (storyId) {
    const matched = stories.find((story) => story.id === storyId);
    if (matched) return matched;
  }

  if (Number.isFinite(storyIndex)) {
    const index = Math.max(0, Math.min(stories.length - 1, Number(storyIndex)));
    return stories[index];
  }

  return stories[0];
}

export function createStorySelectionError(
  message: string,
  code: string,
): Error & { status: number; code: string } {
  const error = new Error(message) as Error & { status: number; code: string };
  error.status = 400;
  error.code = code;
  return error;
}

/**
 * 分诊守门哨兵故事判据（纯函数）：`goalSeed.expectPlan === false`。
 * 这类故事只走分诊/转介，不生成学习路径；普通运行默认拒绝启动，显式 allowTriageStory 才放行。
 */
export function isTriageStory(story: Record<string, unknown> | null | undefined): boolean {
  if (!story || typeof story !== 'object') return false;
  const goalSeed = story.goalSeed;
  return !!goalSeed && typeof goalSeed === 'object' && (goalSeed as Record<string, unknown>).expectPlan === false;
}

/**
 * 纯档案卡的 owner 惰性补建（2026-12-04 座舱盲盒修复的连带缺陷）。
 *
 * 2026-10-29 拍板「卡库不是账号，只是档案」：卡导入只建 `virtual_learner_profiles`（userId=null），
 * 只有派生（cloneCardsToLearners）才建 users 行。但 `virtual_sessions.userId` 是必填外键，
 * 于是从卡墙直接发起实验会 prisma 校验失败 500（`Argument 'users' is missing`），
 * 前端只看到「启动失败」，运营完全不知道是数据形态问题。
 *
 * 处理：启动会话时若档案无 owner，就地补一个 isVirtualLearner 账号并写回 userId——
 * 账号是会话归属与技术需要，不改变「卡是可复制的模板」这一语义（派生的副本另有自己的账号）。
 */
async function ensureProfileOwner(profile: { id: string; userId: string | null; learningGoal: string | null; profile: string | null }): Promise<string> {
  if (profile.userId) return profile.userId;

  const parsed = parseJson<Record<string, unknown>>(profile.profile, {});
  const seed = (parsed.personaSeed || {}) as Record<string, unknown>;
  const scenarioCard = (seed.scenarioCard || {}) as Record<string, unknown>;
  const rawName = String(
    seed.nickname
    || seed.nameHint
    || scenarioCard.learnerName
    || parsed.cardKey
    || profile.learningGoal
    || '虚拟学习者'
  ).trim();
  const name = cleanDisplayName(rawName) || '虚拟学习者';

  const userId = uuidv4();
  const user = await prisma.users.create({
    data: {
      id: userId,
      email: `virtual_${userId.slice(0, 8)}@test.local`,
      name,
      password: await bcrypt.hash(randomBytes(32).toString('hex'), 10),
      role: 'user',
      currentLevel: 'beginner',
      isAdmin: false,
      isVirtualLearner: true,
      updatedAt: new Date()
    }
  });
  // 写回档案，后续每次启动都复用同一账号（会话归属、材料目录、统计口径都按 userId 走）
  await prisma.virtual_learner_profiles.update({ where: { id: profile.id }, data: { userId: user.id } });
  console.info('[session-factory] 纯档案卡补建 owner 账号', { profileId: profile.id, userId: user.id, name });
  return user.id;
}

export async function createSessionForProfile(
  profileId: string,
  options: CreateSessionForProfileOptions = {}
): Promise<CreatedVirtualSession | null> {
  const profile = await prisma.virtual_learner_profiles.findUnique({
    where: { id: profileId }
  });
  if (!profile) return null;

  if (!options.hasStoryContextOverride) {
    await ensureProfileStoryPool(profile);
  }

  const hasStoryOverride = options.hasStoryContextOverride === true;
  let selectedStoryId = typeof options.storyId === 'string' && options.storyId.trim()
    ? options.storyId.trim()
    : undefined;
  let selectedStoryIndex = Number.isFinite(options.storyIndex) ? Number(options.storyIndex) : undefined;

  // 顶层模型：虚拟人 → 多故事；每个故事产生学习需求后才与平台交互，并对应一套 Path。
  // 启动会话必须绑定明确故事；仅当故事池只有 1 条时允许自动选中。
  if (!hasStoryOverride) {
    const stories = getStoryPool(profile);
    if (!stories.length) {
      throw createStorySelectionError(
        '请先为该虚拟人生成故事；故事产生学习需求后才能与平台交互',
        'STORY_REQUIRED'
      );
    }
    if (!selectedStoryId && selectedStoryIndex === undefined) {
      if (stories.length === 1) {
        selectedStoryId = stories[0]?.id || undefined;
        selectedStoryIndex = 0;
      } else {
        throw createStorySelectionError(
          '一人多故事时必须指定 storyId：每个故事对应一套学习路径（Path）',
          'STORY_SELECTION_REQUIRED'
        );
      }
    }
  }

  const story = hasStoryOverride
    ? options.storyContextOverride
    : pickStoryFromPool(profile, selectedStoryId, selectedStoryIndex);
  if (!hasStoryOverride && !story) {
    throw createStorySelectionError(
      '指定的故事不存在，请从该虚拟人的故事池中选择',
      'STORY_NOT_FOUND'
    );
  }
  /* 2026-12-17 启动兜底：分诊守门哨兵（story.goalSeed.expectPlan=false）不生成学习路径。
     卡墙/内置卡库已排除它们，但历史派生实例、直接 API 调用仍可能指定哨兵故事——
     默认 400 拒绝，避免又跑出 learningPathId=null 的空路径会话；golden-eval / 手工评测显式放行。 */
  if (isTriageStory(story as Record<string, unknown> | null | undefined) && options.allowTriageStory !== true) {
    throw createStorySelectionError(
      '这个故事是分诊守门样例，不会生成学习路径，不能作为普通实验运行',
      'TRIAGE_STORY_NOT_RUNNABLE'
    );
  }
  const storyBudget = !hasStoryOverride && story && story.budget && typeof story.budget === 'object'
    ? story.budget as { maxRetriesPerStep?: unknown; maxRetriesTotal?: unknown }
    : null;
  const storyContext = hasStoryOverride ? options.storyContextOverride : (story
    ? {
        storyId: story.id || null,
        title: story.title || '故事',
        sourceType: story.sourceType || null,
        outline: story.storyOutline || story.outline || '',
        triggerEvent: story.triggerEvent || story.storyTriggerEvent || '',
        visibleOpening: story.visibleOpening || '',
        hiddenDetails: Array.isArray(story.hiddenDetails) ? story.hiddenDetails : [],
        misdiagnosis: story.misdiagnosis || '',
        pressurePoints: Array.isArray(story.pressurePoints) ? story.pressurePoints : [],
        behaviorHooks: Array.isArray(story.behaviorHooks) ? story.behaviorHooks : [],
        problemKnowledge: story.problemKnowledge || null,
        goalSeed: stripAuthorAnnotations(story.goalSeed),
        disclosurePlan: story.disclosurePlan || null,
        // 故事级预算覆盖（可选）：单步重试 / 会话总 AI 调用上限；缺省继承角色级
        budget: storyBudget
          ? {
              ...(Number.isFinite(Number(storyBudget.maxRetriesPerStep)) ? { maxRetriesPerStep: Math.min(20, Math.max(1, Math.round(Number(storyBudget.maxRetriesPerStep)))) } : {}),
              ...(Number.isFinite(Number(storyBudget.maxRetriesTotal)) ? { maxRetriesTotal: Math.min(1000, Math.max(1, Math.round(Number(storyBudget.maxRetriesTotal)))) } : {})
            }
          : undefined,
      }
    : null);

  // 难度默认链：本次请求指定 > 画像运行偏好 > 全局 normal
  const profilePrefs = (parseJson<Record<string, unknown>>(profile.profile, {}).runtimePrefs || {}) as Record<string, unknown>;
  const rawFrictionBudget = profilePrefs.frictionBudget;
  const defaultFriction: SimulationFrictionBudget = typeof rawFrictionBudget === 'string'
    && (SIMULATION_FRICTION_BUDGETS as readonly string[]).includes(rawFrictionBudget)
    ? rawFrictionBudget as SimulationFrictionBudget
    : 'normal';
  const frictionBudget = options.frictionBudget || defaultFriction;
  // 每课回合上限初始值：画像运行偏好（三级驾驶舱可对会话临时覆盖）
  const turnCapPerLesson = Number.isFinite(Number(profilePrefs.turnCapPerLesson))
    ? Math.min(100, Math.max(1, Math.round(Number(profilePrefs.turnCapPerLesson))))
    : undefined;
  const actorProfile: Record<string, unknown> = options.actorProfileOverride || {
    profile: parseJson<Record<string, unknown>>(profile.profile, {}),
    learningGoal: profile.learningGoal,
    knownConcepts: parseJson<unknown[]>(profile.knownConcepts, []),
    struggleConcepts: parseJson<unknown[]>(profile.struggleConcepts, []),
    personalityTraits: parseJson<Record<string, unknown>>(profile.personalityTraits, {})
  };
  const blackboxState = options.blackboxOperatorId
    ? await blackboxVirtualLearnerRunner.createExperimentState({
        operatorId: options.blackboxOperatorId,
        actorProfile,
        story: storyContext ?? null,
        frictionBudget,
        experimentId: options.experimentId || null,
        parentRunId: options.parentRunId || null,
        experimentSnapshotOverride: options.experimentSnapshotOverride || null
      })
    : {};
  const stageResultsObject: StageResults = {
    ...(storyContext ? {
      story: storyContext,
      learnerContext: actorProfile.profile,
    } : {}),
    simulationConfig: {
      frictionBudget,
      ...(turnCapPerLesson !== undefined ? { turnCapPerLesson } : {}),
      ...(options.topicPackId ? { topicPackId: options.topicPackId } : {})
    },
    ...blackboxState
  };
  const stageResults = JSON.stringify(stageResultsObject);

  const session = await prisma.virtual_sessions.create({
    data: {
      id: uuidv4(),
      virtualProfileId: profileId,
      // 纯档案卡（userId=null）先补 owner：virtual_sessions.userId 是必填外键
      userId: await ensureProfileOwner(profile),
      status: 'created',
      currentStage: 'goal',
      logs: '[]',
      stageResults,
    }
  });

  // 首条生命周期日志（2026-12-04 座舱盲盒修复）：此前会话创建后日志子表零行，
  // 座舱「会话日志」显示「暂无日志」，运营分不清是排队中、还是根本没起来。
  // 建会话即落一条可读起点，后续每条阶段推进都接在它后面。
  await appendSessionLogs(session.id, [{
    timestamp: new Date().toISOString(),
    phase: 'stage-transition',
    details: {
      output: {
        action: 'session-created',
        stage: 'goal',
        storyTitle: storyContext?.title || null,
        mode: blackboxState && Object.keys(blackboxState).length ? 'blackbox' : 'assisted',
        frictionBudget
      }
    }
  }]).catch((error: unknown) => {
    // 日志写失败不能挡住建会话（观察面缺一条，不影响实验本身）
    console.warn('[session-factory] 首条生命周期日志写入失败（不阻断建会话）', {
      sessionId: session.id,
      error: error instanceof Error ? error.message : String(error)
    });
  });

  return { ...session, storyContext, experiment: stageResultsObject.experiment || null };
}
