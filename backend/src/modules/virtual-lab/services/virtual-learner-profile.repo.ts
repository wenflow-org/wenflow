import prisma from '../../../config/database';
import type { Prisma } from '@prisma/client';
import { withKeyedLock } from '../../../utils/keyed-lock';
import { INSTANCE_PROFILE_WHERE } from './instance-scope';

/**
 * 虚拟学习者画像/账号仓储（modules/virtual-lab/routes/virtual-learners.ts 的取数层）。
 * 由 route 下沉：DB 直连集中于此，路由层保留请求语义与业务编排；
 * 返回类型一律走推断（与原路由内联调用完全同型）。
 */

/** 故事生成的「最近样本」提示数据源（buildRecentScenarioHints） */
export function findRecentProfilesForHints() {
  return prisma.virtual_learner_profiles.findMany({
    take: 12,
    orderBy: { createdAt: 'desc' },
    select: {
      profile: true,
      learningGoal: true,
      notes: true,
    },
  });
}

export { findProfileById } from '../../../core/virtual-learner-profile.repo';

/** 批量存在性检查（评估用例列表标记「人设引用失效」用；避免逐条 findUnique） */
export async function filterExistingProfileIds(ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set<string>();
  const rows = await prisma.virtual_learner_profiles.findMany({
    where: { id: { in: ids } },
    select: { id: true },
  });
  return new Set(rows.map((r) => r.id));
}

/** 记忆池遗忘曲线数据源（memory_traces 全量，按最近触达倒序） */
export function findMemoryTracesByUser(userId: string) {
  return prisma.memory_traces.findMany({
    where: { userId },
    orderBy: { lastSeenAt: 'desc' },
  });
}

/** 故事摘要视图：画像 + 用户 + 最近 200 条会话 */
export function findProfileWithRecentSessions(id: string) {
  return prisma.virtual_learner_profiles.findUnique({
    where: { id },
    include: {
      users: {
        select: { id: true, email: true, name: true }
      },
      sessions: {
        orderBy: { updatedAt: 'desc' },
        take: 200,
      },
    },
  });
}

/** 详情视图：比故事摘要多 currentLevel */
export function findProfileDetail(id: string) {
  return prisma.virtual_learner_profiles.findUnique({
    where: { id },
    include: {
      users: {
        select: {
          id: true,
          email: true,
          name: true,
          currentLevel: true
        }
      },
      sessions: {
        orderBy: { updatedAt: 'desc' },
        take: 200
      }
    }
  });
}

/** 投影 token 签发用：画像 + 用户基本信息 */
export function findProfileForProjectionToken(id: string) {
  return prisma.virtual_learner_profiles.findUnique({
    where: { id },
    include: {
      users: {
        select: { id: true, email: true, name: true }
      }
    }
  });
}

/** advance-day 时钟解析用：仅取 profile JSON 列 */
export function findProfileJsonById(profileId: string) {
  return prisma.virtual_learner_profiles.findUnique({ where: { id: profileId }, select: { profile: true } });
}

/**
 * 故事池整体回写（生成/编辑/删除故事共用）。
 *
 * #170：profile 是整包 JSON，课后记忆回写会在同一行写 knownConcepts / recentCompleted /
 * selfAssessmentAccuracy。调用方在锁外读到的 `updatedProfile` 是**旧快照**，直接整包写回会
 * 回滚这段窗口内的记忆写入。这里与记忆写者共用 `vlab-profile:<userId>` 锁，并在锁内**重新读取**
 * 画像，只把 storyPool 合并进去——其余键取最新值，不丢更新。
 */
export async function updateStoryPoolLocked(id: string, storyPool: unknown[]) {
  const row = await prisma.virtual_learner_profiles.findUnique({
    where: { id },
    select: { userId: true },
  });
  if (!row) throw new Error('虚拟用户不存在');

  return withKeyedLock(`vlab-profile:${row.userId}`, async () => {
    const fresh = await prisma.virtual_learner_profiles.findUnique({
      where: { id },
      select: { profile: true },
    });
    let profileData: Record<string, unknown> = {};
    try {
      profileData = JSON.parse(fresh?.profile || '{}') as Record<string, unknown>;
    } catch {
      profileData = {};
    }
    const next = { ...profileData, storyPool };
    const updated = await prisma.virtual_learner_profiles.update({
      where: { id },
      data: { profile: JSON.stringify(next), updatedAt: new Date() },
    });
    return { ...updated, profileData: next };
  });
}

/**
 * 后台故事生成状态（2026-12-01）：卡片入库后故事在服务端异步生成，前端轮询这个字段。
 * 与 storyPool 共用同一把 profile 锁，锁内重新读取后只合并 storyGeneration，避免回滚
 * 并发写入的 knownConcepts / recentCompleted / storyPool。
 */
export async function updateStoryGenerationState(
  id: string,
  state: {
    status: 'idle' | 'generating' | 'failed';
    error?: string | null;
    startedAt?: string | null;
    finishedAt?: string | null;
  }
) {
  const row = await prisma.virtual_learner_profiles.findUnique({
    where: { id },
    select: { userId: true },
  });
  if (!row) throw new Error('虚拟用户不存在');

  return withKeyedLock(`vlab-profile:${row.userId}`, async () => {
    const fresh = await prisma.virtual_learner_profiles.findUnique({
      where: { id },
      select: { profile: true },
    });
    let profileData: Record<string, unknown> = {};
    try {
      profileData = JSON.parse(fresh?.profile || '{}') as Record<string, unknown>;
    } catch {
      profileData = {};
    }
    const prev = profileData.storyGeneration && typeof profileData.storyGeneration === 'object'
      ? profileData.storyGeneration as Record<string, unknown>
      : {};
    const storyGeneration = {
      ...prev,
      ...state,
      error: state.error ?? null,
      updatedAt: new Date().toISOString(),
    };
    const next = { ...profileData, storyGeneration };
    const updated = await prisma.virtual_learner_profiles.update({
      where: { id },
      data: { profile: JSON.stringify(next), updatedAt: new Date() },
    });
    return { ...updated, profileData: next };
  });
}

/** 画像字段部分更新（PUT /:id） */
export function updateProfileFields(id: string, data: Record<string, unknown>) {
  return prisma.virtual_learner_profiles.update({
    where: { id },
    data
  });
}

export function updateUserName(userId: string, name: string) {
  return prisma.users.update({ where: { id: userId }, data: { name } });
}

export function createVirtualLearnerUser(args: { data: Prisma.usersCreateInput }) {
  return prisma.users.create(args);
}

export function createVirtualLearnerProfile(args: { data: Prisma.virtual_learner_profilesUncheckedCreateInput }) {
  return prisma.virtual_learner_profiles.create(args);
}

/**
 * 虚拟学习者列表的取数范围 = **实例**（2026-10-25 拍板「不播种、都派生」）。
 *
 * 卡库是身份池（导入卡 / 平台生产 / 预置一键加载都只往池里放**模板卡**），实例主要来自
 * 「选角 → 派生」（`card-import.service.cloneCardsToLearners`）；批量实验也直接建实例
 * （2026-11-09 补标：此前不写标记，建的实例不进列表/统计/清理，成为孤儿数据）。
 * 二者同一张表，判据是 `profile` JSON 里的来源标记（`derivedFrom` / `origin`，见 instance-scope.ts）——
 * 模板卡两个键都不写。卡墙按 `derivedFrom` 反向过滤（`getCardWallIndex` 的 `!c.derivedFrom`），
 * 此处补齐另一半：列表不把模板卡当人列。
 *
 * 标记在 `profile` JSON 里、没有独立列，故按 JSON 子串判定（不改 schema：本库客户端的
 * 迁移面受共享生成物约束，见 `prisma/schema.prisma` 的平台数据库说明）。
 */
/** 列表页：实例 + 会话样本（20 条足供列表活跃/最近摘要与兼容字段）+ 会话计数（范围见 INSTANCE_PROFILE_WHERE）。
 *  样本窗口从 50 收到 20：调用方只取前 3 条活跃/最近运行，其余会话样本仍携带 stageResults 大 JSON。 */
export function listProfilesWithSessionSamples(skip: number, limit: number) {
  return prisma.virtual_learner_profiles.findMany({
    where: INSTANCE_PROFILE_WHERE,
    skip,
    take: limit,
    orderBy: { createdAt: 'desc' },
    include: {
      users: {
        select: {
          id: true,
          email: true,
          name: true,
          currentLevel: true,
          createdAt: true
        }
      },
      sessions: {
        select: {
          id: true,
          status: true,
          currentStage: true,
          createdAt: true,
          updatedAt: true,
          stageResults: true,
          goalConversationId: true,
          learningPathId: true,
          currentTaskId: true,
          completedTasks: true,
          totalTasks: true
        },
        orderBy: { createdAt: 'desc' },
        take: 20
      },
      _count: {
        select: { sessions: true }
      }
    }
  });
}

/** 列表分页总数与「实例数」读数同源：只数实例（范围与 INSTANCE_PROFILE_WHERE 一致），
    否则分页器会把身份池里的模板卡也算进来，与列表行数对不上。 */
export function countProfiles() {
  return prisma.virtual_learner_profiles.count({ where: INSTANCE_PROFILE_WHERE });
}

/**
 * 「按创建时间清理」的候选（2026-11-09 改服务端取数）。
 *
 * 背景：判定原先在清理向导里对**当前载入页**的行做（列表一次最多 1000 行），
 * 超过一页的实例静默漏删——向导报「将删除 3 人」时库里可能还有几百个同龄实例，
 * 运营以为清干净了。这里改成服务端按实例全集查询（年龄 + 会话数 + 标签 + 名字），
 * 运行态由调用方用同一套 `classifySessionRunPhase` 判定（autopilot 状态是唯一真值，
 * 不能在 SQL 里用 session.status 近似）。
 */
export function listCleanupCandidatesBefore(cutoff: Date) {
  return prisma.virtual_learner_profiles.findMany({
    where: { ...INSTANCE_PROFILE_WHERE, createdAt: { lt: cutoff } },
    select: {
      id: true,
      createdAt: true,
      tags: true,
      users: { select: { name: true } },
      _count: { select: { sessions: true } },
    },
    orderBy: { createdAt: 'asc' },
  });
}

/** 清理向导的分母：实例总数（用于「豁免 N 人」的可复算口径） */
export function countAllInstances() {
  return countProfiles();
}

/** 每个画像已生成的路径数（distinct learningPathId）：一个故事可衍生多条路径，
    同一路径的多次会话不重复计。列表页用它与故事条数并置，避免把多路径学习者读成一条路径。 */
export function groupPathCountsByProfile(profileIds: string[]) {
  if (!profileIds.length) {
    return Promise.resolve([] as Array<{ virtualProfileId: string; learningPathId: string | null }>);
  }
  return prisma.virtual_sessions.groupBy({
    by: ['virtualProfileId', 'learningPathId'],
    where: { virtualProfileId: { in: profileIds }, learningPathId: { not: null } },
  });
}

/** 学习路径标题（列表「进行中」列按路径归并时要有名字，只回标题不回整条路径） */
export function findLearningPathTitles(ids: string[]) {
  if (!ids.length) return Promise.resolve([] as Array<{ id: string; title: string }>);
  return prisma.learning_paths.findMany({
    where: { id: { in: ids } },
    select: { id: true, title: true },
  });
}

/* ---------- 卡库（card-import.service）取数 ---------- */

/** 全量卡的查重索引取数：profile JSON + tags（cardKey/同源扫描用） */
export function findAllProfilesForCardIndex() {
  return prisma.virtual_learner_profiles.findMany({
    select: { id: true, profile: true, tags: true, userId: true },
  });
}

/** 导出用：自建卡（presetKey 为空）。
 *  id 必带：纯档案模板卡没有 userId，随卡资料按 `card-<id>` 归属键读取（2026-10-29）。 */
export function findCustomCardsForExport() {
  return prisma.virtual_learner_profiles.findMany({
    where: { presetKey: null },
    select: { id: true, profile: true, learningGoal: true, knowledgeLevel: true, tags: true, notes: true, userId: true },
  });
}

/** 卡墙索引取数（2026-10-05 卡库改版）：全部卡（预置+自建）带展示列与账号信息，新卡在前。
 *  known/struggleConcepts/personalityTraits 供「卡 → 虚拟学习者」派生时随身份带走（2026-10-16）。
 *  2026-10-29：模板卡是纯档案，userId/users 均为空——展示名走档案内字段，不依赖账号。 */
export function findProfilesForCardWall() {
  return prisma.virtual_learner_profiles.findMany({
    select: {
      id: true,
      userId: true,
      profile: true,
      tags: true,
      learningGoal: true,
      knowledgeLevel: true,
      knownConcepts: true,
      struggleConcepts: true,
      personalityTraits: true,
      presetKey: true,
      source: true,
      notes: true,
      createdAt: true,
      users: { select: { name: true, email: true } },
    },
    orderBy: { createdAt: 'desc' },
  });
}

/** 卡导入更新路径：按 profileId 取归属 userId（自带资料要写进该用户的资料库） */
export async function findProfileUserIdById(id: string): Promise<string | null> {
  const r = await prisma.virtual_learner_profiles.findUnique({ where: { id }, select: { userId: true } });
  return r?.userId ?? null;
}
