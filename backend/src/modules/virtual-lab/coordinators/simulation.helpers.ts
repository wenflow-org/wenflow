// 模拟协调器 - 模块级纯工具函数（自 simulation.coordinator.ts 抽离，行为保持不变；无 this / prisma）
import { asErrorLike } from '../../../modules/virtual-lab/vlab-types';
import type {
  SimulatorSkillOutput,
  SimulationMilestone,
  SimulationTask,
  StageResults,
  VirtualLearnerProfileRow,
  VirtualSessionWithProfile
} from '../../../modules/virtual-lab/vlab-types';
import type {
  ConversationHistoryItem,
  GoalConcernPool,
  KnowledgePointState,
  LearnerLatentState,
  PersonalityTraits,
  SimulationContext,
  VirtualLearnerProfile,
  VirtualLearnerProfileData
} from './simulation.types';
import { safeJsonParse } from '../../../utils/safe-json';
import { getRequestContext } from '../../../gateway/api-gateway/context';
import { normalizeFrictionBudget, type FrictionBudget } from '../../../skills/virtual-learner-shared';
import { LEARN_TASK_TURN_BUDGET } from './simulation.constants';

/** 判断错误是否为 LLM Provider 可重试错误（过载/超时/JSON 解析失败） */
export function isProviderRetryable(errorMsg: string): boolean {
  const e = errorMsg.toLowerCase();
  // turn_budget_exhausted 是课时预算闸门的显式终止信号：若被当作可重试，
  // 自动循环会静默 restartLearningPhase 把 turns 归零，预算形同虚设
  // retry_budget_exhausted 同理：总 AI 调用预算耗尽后 restart 只会再次耗尽，空转恢复次数
  if (e.includes('turn_budget_exhausted') || e.includes('retry_budget_exhausted')) return false;
  return e.includes('provider') || e.includes('retry') || e.includes('timeout')
    || e.includes('overload') || e.includes('budget') || e.includes('503')
    || e.includes('does not contain valid json') || e.includes('response does not contain');
}

// #106：租约/DB_BUSY 判定单源化到 core/lease-protocol，保留原导出名供既有调用方使用
export { isPrismaErrorCode, isLeaseDatabaseBusyError } from '../../../core/lease-protocol';

export function sanitizeVisibleDialogue(text: string): string {
  if (!text) return '';

  return text
    .replace(/<[^>]+>/g, ' ')
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

export function inferLearningPhase(learnerState: LearnerLatentState | null | undefined): 'trying' | 'blocked' | 'verifying' | 'ready_to_close' {
  const state = learnerState || {};
  const blockerCount = Array.isArray(state.remainingBlockers) ? state.remainingBlockers.length : 0;
  const cognitiveLoad = typeof state.cognitiveLoad === 'number' ? state.cognitiveLoad : 0;
  const misconceptionRisk = typeof state.misconceptionRisk === 'number' ? state.misconceptionRisk : 0;
  const taskUnderstanding = typeof state.taskUnderstanding === 'number' ? state.taskUnderstanding : 0;

  if (state.readyForNextTask === true) return 'ready_to_close';
  if (blockerCount > 0 || cognitiveLoad >= 0.72 || misconceptionRisk >= 0.7) return 'blocked';
  if (taskUnderstanding >= 0.7) return 'verifying';
  return 'trying';
}

export function getRunnableTasks(tasks: SimulationTask[] = []) {
  return tasks.filter(task => task.status !== 'completed');
}

export function countTaskProgress(milestones: SimulationMilestone[], completedTaskId?: string | null) {
  const tasks = milestones.flatMap((milestone) => milestone?.subtasks || []);
  return {
    totalTasks: tasks.length,
    completedTasks: tasks.filter((task) => task.status === 'completed' || task.id === completedTaskId).length
  };
}

/**
 * 任务概念名的统一读取口径：任务行实际列是 linkedConceptName / coreConcept，
 * 不存在 linkedConcept 列（旧代码读 task.linkedConcept 恒 undefined，导致概念锚点丢失）。
 * 保留 linkedConcept 作为测试替身/旧对象的最后兜底，读取顺序与 blackbox-runner 一致。
 */
export function resolveTaskConceptName(
  task?: Pick<SimulationTask, 'linkedConceptName' | 'coreConcept' | 'linkedConcept'> | null,
): string | null {
  for (const candidate of [task?.linkedConceptName, task?.coreConcept, task?.linkedConcept]) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
  }
  return null;
}

export function isRetryableLearnUpstreamError(error: unknown) {
  const message = String(asErrorLike(error).message || error || '').toLowerCase();
  // 注意：不匹配 "retry budget" —— RETRY_BUDGET_EXHAUSTED 是网关的终止信号，
  // 上层若将其视为可重试，等于每次重试都重新发放预算，预算形同虚设。
  return /structured_output_invalid|invalid chat completion|finish_reason|length|empty content|reply completion mismatch|api request canceled|fetch failed|timeout|timed out|econnreset|socket|network|rate.?limit|\b429\b|\b502\b|\b503\b|\b504\b|\b529\b/.test(message);
}

/** 请求级取消检测（客户端断开 / 上层 abort）；无 abortSignal（如自动驾驶）时恒为 false */
export function isRequestAborted(): boolean {
  try {
    return getRequestContext().abortSignal?.aborted === true;
  } catch {
    return false;
  }
}

/**
 * 当前 Path 是否已（含 force）接受过评审。
 *
 * 用于跳过"重复评审"（虚拟学习者跑数观察 #1）：`resolvePathReview` 若看不到已接受状态，
 * 每次 `advance-day` 都会重跑一次评审 LLM 并反复触顶 replan 上限。
 * 条件：`path_review.status === 'accepted'` 且 `reviewedPathId` 与当前 path 一致
 * （Path 换版后 reviewedPathId 会不同 → 仍需重新评审）。
 */
export function isPathReviewAlreadyAcceptedForCurrentPath(
  stageResults: unknown,
  learningPathId: string | null | undefined
): boolean {
  if (!learningPathId || !stageResults || typeof stageResults !== 'object') return false;
  const review = (stageResults as Record<string, unknown>).path_review;
  if (!review || typeof review !== 'object') return false;
  const state = review as Record<string, unknown>;
  return state.status === 'accepted' && state.reviewedPathId === learningPathId;
}

/**
 * 中止类错误（客户端断开 / 进程重启导致 in-flight 上游调用被取消）。
 *
 * 与 `isRetryableLearnUpstreamError` 的区别是**语义**：这里回答"是不是被中止"，
 * 用于决定**是否把虚拟会话终局化（failed）**，而不是"能否重试"。
 *
 * 背景（虚拟学习者跑数观察 #3）：`advance-day runTasks` 在 HTTP 请求上下文里跑，
 * 另一次进程重启把 in-flight LLM 调用取消 → `API request canceled` → 被当作"上游重试耗尽"
 * → 会话 **failed**（不可恢复）。而正确语义是"中断、保留当前 task 可续跑"。
 */
export function isAbortLikeLearnError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === 'REQUEST_ABORTED' || code === 'ABORT_ERR' || code === 'ECONNRESET') return true;
  const message = String(asErrorLike(error).message || error || '').toLowerCase();
  return /request_aborted|api request canceled|aborted|abort_err|econnreset|socket hang up|请求已取消/.test(message);
}

/** 上游突发不可用的网关 category（预算耗尽会继承最后一次真实失败的 category）。 */
const TRANSIENT_UPSTREAM_CATEGORIES = new Set(['network', 'provider_timeout', 'provider_http', 'rate_limit', 'quota']);
/** 文案兜底（category 被包装丢失时用）。2026-10-13 夜跑补：上游 404「Model ... is not supported by
 *  any configured account in this group」（type=model_not_found）的语义是**账号池此刻没有可用账号
 *  服务该模型**——容量轮换突发，不是「模型不存在」；遥测实证 53 次全 retryable=false 直落终局 failed。 */
const TRANSIENT_UPSTREAM_MESSAGE_RE = /retry budget exhausted|upstream_5\d\d|\b50[234]\b|\b529\b|\b429\b|provider_timeout|timed out|timeout|fetch failed|socket hang up|econnreset|rate.?limit|insufficient quota|network error|not supported by any configured account/i;

/**
 * 「中断窗口」类课堂冲突（`TeachingSessionConflictError` 的子集，由
 * `TeachingSessionRepository.claimOperation` 抛出）。
 *
 * #153：进程重启 / 网关超时会让重入撞上这两码，而它们都只是"这次是从中途重入"，不是"这节课坏了"：
 *   - `TEACHING_SESSION_STALE`：上一回合其实已经提交、只是「教师回合已提交」与「虚拟侧状态写回」
 *     之间被中断 → 旧 revision 过期（现读 revision 重试一次即可继续）；
 *   - `TEACHING_SESSION_BUSY`：崩溃进程遗留的操作租约还没到期（`TEACHING_OPERATION_LEASE_MS`
 *     = 2 分钟，`core/lease-protocol.ts`）→ 等租约自动释放后可续跑。
 *
 * 两个码都必须归类为**可续跑**（非终局）：否则一次重启就让整节课 `failed`，只能人工
 * `restart-learning`（与 `simulation.execution.ts` 的 #46 收束兜底同口径）。
 * 不包括 `TEACHING_SESSION_STATE_CHANGED` / `FINALIZATION_*` —— 那些是课堂状态本身变了
 * （已结束等），不属于中断窗口，保持原有语义。
 */
const RESUMABLE_TEACHING_SESSION_CONFLICT_CODES = new Set([
  'TEACHING_SESSION_STALE',
  'TEACHING_SESSION_BUSY',
]);

/** 上一回合已提交但虚拟侧状态未写回 → 快照 revision 过期；可用「现读 revision + 重试一次」恢复。 */
export function isTeachingSessionStaleError(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === 'TEACHING_SESSION_STALE';
}

/** 中断窗口类课堂冲突（STALE / BUSY）：可续跑，会话不得终局化为 failed。 */
export function isResumableTeachingSessionConflictError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && RESUMABLE_TEACHING_SESSION_CONFLICT_CODES.has(code);
}

/**
 * #206：**终局类**课堂错误——课堂状态本身已经变了（并发收束/已结束 → `TEACHING_SESSION_STATE_CHANGED`），
 * 或收束操作已被接管/失效（`FINALIZATION_*`）。它们与「中断窗口」相反：重试不会让它们变可续跑，
 * 必须原样交给上层分类器（该终局化就终局化），不能被重试兜底里的原始 `STALE` 覆盖后静默。
 */
export function isTerminalTeachingSessionConflictError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code !== 'string') return false;
  return code === 'TEACHING_SESSION_STATE_CHANGED' || code.startsWith('FINALIZATION_');
}

/**
 * #206：把一个错误的「重试来源」作为**附加信息**挂到终局错误上（非枚举属性，不改变主错误码/消息）。
 * 用途：`STALE → 重试 → STATE_CHANGED` 抛出的仍是 `STATE_CHANGED`，但保留「本次是重试后的失败」
 * 供上层/日志对账；不可写时不阻断（附加信息尽力而为）。
 */
export function attachStaleRetryContext(terminalError: unknown, staleError: unknown): void {
  const target = terminalError as { staleRetry?: unknown } | null;
  if (!target || typeof target !== 'object') return;
  if (target.staleRetry !== undefined) return;
  try {
    Object.defineProperty(target, 'staleRetry', {
      value: { code: 'TEACHING_SESSION_STALE', message: asErrorLike(staleError).message || String(staleError) },
      enumerable: false,
      configurable: true,
      writable: true,
    });
  } catch {
    // 附加信息尽力而为：不可写（冻结/宿主对象）时保留终局错误本身即可
  }
}

/**
 * #204：本函数所在收尾流程（`endSession(end_only)`）是否**仍会产出 `lesson:completed`**。
 *
 * 教学链路的 `task:completed`（带 `sessionId`）默认把投影键刷新让给同一次收尾的
 * `lesson:completed`；一旦授课会话已经不处于「可再收束」状态（completed 幂等分支 / superseded /
 * failed 等状态拒绝），endSession 只会幂等返回或抛 STATE_CHANGED，**不会再产出**
 * `lesson:completed` —— 此时结算方必须自己补刷，否则该次收尾对投影键 0 次刷新（#204）。
 *
 * 判据与 `TeachingSessionRepository.claimFinalization` 的 `allowedStatuses`（end_only）同口径：
 * active / paused / timeout / finalizing / finalization_failed 才可能真正收束并产出事件。
 */
export function willEmitLessonCompletedOnEnd(status: string | null | undefined): boolean {
  return status === 'active'
    || status === 'paused'
    || status === 'timeout'
    || status === 'finalizing'
    || status === 'finalization_failed';
}

/**
 * 「上游突发不可用」类错误（**会话级**判定，2026-09-23 四学段测试 I-1）。
 *
 * 单次调用的重试预算被 5xx/超时/限流耗尽，说明的是"**这次上游没给到**"，而不是"这节课坏了"；
 * 不应据此把整个会话打成终态 `failed`（用户看到"这节课没回应"，只能人工 `restart-learning`）。
 *
 * 与 `isRetryableLearnUpstreamError` 的区别（层次不同，别混）：
 *   - 那个决定**单次调用内**要不要重试；预算耗尽是网关的终止信号，当成可重试会让预算形同虚设；
 *   - 这个决定**会话**要不要终态。
 *
 * 判据优先级：中断窗口冲突（#153，非终局可续跑）→ 网关 category → statusCode → 文案
 * （包装丢字段时仍能识别预算耗尽）。
 */
export function isTransientUpstreamLearnError(error: unknown): boolean {
  // #153：课堂冲突带 category='conflict'，若走下面的 category 分支会被直接判成"非上游突发"
  // 从而终局化——中断窗口内的两码必须先短路为可续跑。
  if (isResumableTeachingSessionConflictError(error)) return true;
  const record = (error ?? {}) as { category?: unknown; statusCode?: unknown };
  const category = typeof record.category === 'string' ? record.category : '';
  if (category) return TRANSIENT_UPSTREAM_CATEGORIES.has(category);
  const statusCode = Number(record.statusCode);
  if (Number.isFinite(statusCode) && (statusCode >= 500 || statusCode === 429)) return true;
  return TRANSIENT_UPSTREAM_MESSAGE_RE.test(String(asErrorLike(error).message || error || ''));
}

export function boundTaskCompletionError(error: unknown): string {
  const message = asErrorLike(error).message || String(error || '任务完成失败');
  return message.length > 1000 ? `${message.slice(0, 997)}...` : message;
}

/**
 * 「推进入口」终态闸门（全量测试报告 #10：僵尸回收后仍被写 path-review/stage-transition 推进日志）。
 *
 * abandoned（含 stale 回收）与 failed 是终态：一切**推进**入口（path 阶段推进/评审/重规划、
 * 开课）必须拒绝，否则回收后仍会继续产生进度与日志，终局语义不收敛。
 * 唯一的显式复活通道是 restartLearningPhase / restartPathPhase——它们会先把会话恢复为
 * running 再进入这些入口，因此不会撞闸门。
 */
export function terminalProgressBlockReason(session: { status?: string | null } | null | undefined): string | null {
  const status = String(session?.status || '');
  if (status === 'failed' || status === 'abandoned') return `学习已停止（${status}）`;
  return null;
}

export function findTaskInPath(milestones: SimulationMilestone[], taskId?: string | null) {
  if (!taskId) return null;

  for (let milestoneIdx = 0; milestoneIdx < milestones.length; milestoneIdx += 1) {
    const milestone = milestones[milestoneIdx];
    const subtasks = milestone?.subtasks || [];
    const taskIdx = subtasks.findIndex((task) => task.id === taskId);
    if (taskIdx >= 0) {
      return { milestone, milestoneIdx, task: subtasks[taskIdx], taskIdx };
    }
  }

  return null;
}

/**
 * 会话任务指针与当前路径对账。
 *
 * 路径重排（尤其是课堂收束后按建议触发的后台重排）会替换/删除下游任务，
 * 而虚拟会话仍可能拿着旧 currentTaskId；下一次开课就会撞「指定任务不存在」，
 * 被跑批 harness 当成「路径未就绪」空等到超时。这里把「指针已失效」
 * 从「路径还没生成」里拆出来，并给出新路径上第一个可运行任务。
 */
export function resolveStaleTaskRecovery(
  milestones: SimulationMilestone[],
  currentTaskId?: string | null
): { stale: boolean; taskId: string | null } {
  if (!currentTaskId) return { stale: false, taskId: null };
  if (findTaskInPath(milestones, currentTaskId)) {
    return { stale: false, taskId: currentTaskId };
  }
  // 与完成判定同一口径：先看「第一个待办里程碑」。若它还在等后台阶段设计
  // （0 个 subtask），不能跳到更后面已落地的任务，更不能把它当路径已完成（A3-02）。
  const pending = findNextPendingMilestone(milestones);
  if (!pending || pending.reason === 'design') return { stale: true, taskId: null };
  const next = (pending.milestone.subtasks || []).find((task) => task.status !== 'completed');
  return { stale: true, taskId: next?.id ?? null };
}

/**
 * 找到「下一个该学」的里程碑：跳过已完成里程碑，返回第一个任务未完成、或任务尚未设计落地的阶段。
 *
 * 渐进式阶段设计（task-completion.service 的 triggerNextStageDesign）是 fail-open 的后台任务：
 * stage N 结算时只保证 stage N+1 的里程碑骨架在，任务会在几十秒后才落库。完成判定若只看
 * 已落库的 subtask，就会把「骨架阶段、0 任务」当成路径完成——2026-12-01 虚拟学习者实证：
 * 会话被提前写成 completed，阶段 2 任务生成后再无人推进。
 * reason='design' 表示该阶段等待任务设计，不能据此判完成。
 */
export function findNextPendingMilestone(
  milestones: SimulationMilestone[]
): { milestone: SimulationMilestone; reason: 'tasks' | 'design' } | null {
  const ordered = [...(milestones || [])].sort(
    (a, b) => Number(a?.stageNumber ?? 0) - Number(b?.stageNumber ?? 0)
  );
  for (const milestone of ordered) {
    if (milestone?.status === 'completed') continue;
    const tasks = milestone?.subtasks || [];
    if (tasks.length === 0) return { milestone, reason: 'design' };
    if (tasks.some((task) => task?.status !== 'completed')) return { milestone, reason: 'tasks' };
  }
  return null;
}

export function buildProgressAfterTaskCompletion(milestones: SimulationMilestone[], completedTaskId: string) {
  const flattenedTasks = milestones.flatMap((milestone: SimulationMilestone, milestoneIdx: number) =>
    (milestone?.subtasks || []).map((task: SimulationTask) => ({ milestone, milestoneIdx, task }))
  );
  const completedTaskIdx = flattenedTasks.findIndex((item) => item.task.id === completedTaskId);
  const isRunnable = (item: { milestone: SimulationMilestone; milestoneIdx: number; task: SimulationTask }) =>
    item.task.id !== completedTaskId && item.task.status !== 'completed';
  const nextTask = flattenedTasks.find((item, index: number) => index > completedTaskIdx && isRunnable(item))
    || flattenedTasks.find(isRunnable)
    || null;

  if (!nextTask) {
    return {
      isPathCompleted: true,
      currentTask: null,
      progress: {
        currentMilestone: milestones.length,
        currentMilestoneTitle: null,
        currentTaskIdx: 0,
        currentTaskId: null,
        currentTaskTitle: null,
        totalMilestones: milestones.length
      }
    };
  }

  const runnableTasks = (nextTask.milestone.subtasks || [])
    .filter((task) => task.id !== completedTaskId && task.status !== 'completed');
  return {
    isPathCompleted: false,
    currentTask: nextTask.task,
    progress: {
      currentMilestone: nextTask.milestoneIdx,
      currentMilestoneTitle: nextTask.milestone.title || null,
      currentTaskIdx: Math.max(0, runnableTasks.findIndex((task) => task.id === nextTask.task.id)),
      currentTaskId: nextTask.task.id,
      currentTaskTitle: nextTask.task.title || null,
      totalMilestones: milestones.length
    }
  };
}

export function isGoalConverged(stage?: string | null) {
  return stage === 'ready' || stage === 'completed';
}

export function parseProfileData(profileRecord: VirtualLearnerProfileRow): VirtualLearnerProfile {
  const profileData = safeJsonParse<VirtualLearnerProfileData>(profileRecord.profile, {});
  const knownConcepts = safeJsonParse<string[]>(profileRecord.knownConcepts, []);
  const struggleConcepts = safeJsonParse<string[]>(profileRecord.struggleConcepts, []);
  // A1（2026-11-21）：traits 列是权威源；老数据/创建链路常把它嵌在 profile JSON 里，
  // 列空时必须回退读取，否则同一份人设在库里、模拟器却永远拿到 {}（实测 186 个画像命中）。
  const traitsFromColumn = safeJsonParse<PersonalityTraits>(profileRecord.personalityTraits, {});
  const traitsFromProfile = profileData?.personalityTraits;
  const personalityTraits = Object.keys(traitsFromColumn).length
    ? traitsFromColumn
    : (traitsFromProfile && typeof traitsFromProfile === 'object' ? traitsFromProfile : {});

  return {
    id: profileRecord.id,
    // 列可空（模板卡没有关联账号）；模拟会话必然挂在有账号的画像上，取不到时给空串
    userId: profileRecord.userId ?? '',
    profile: profileData,
    learningGoal: profileRecord.learningGoal,
    knowledgeLevel: (profileRecord.knowledgeLevel || 'beginner') as VirtualLearnerProfile['knowledgeLevel'],
    knownConcepts,
    struggleConcepts,
    personalityTraits,
    // 列可空：按「没有」传（undefined），不把 null 塞进模拟器载荷
    simulationPrompt: profileRecord.simulationPrompt ?? undefined,
    simulationModel: profileRecord.simulationModel ?? undefined,
    simulationTemperature: profileRecord.simulationTemperature ?? undefined
  };
}

/**
 * 负荷画像（结构化字段）的层级容错解析（2026-09-23，I-13）。
 *
 * 内置 preset 把 `availableTime` / `cognitiveLoadTolerance` 放在 profile **顶层**；
 * 但创建 VL 的调用方常把整套人设塞进 `personaSeed`（与 presets.yaml 书写形状一致）。
 * 历史的顶层-only 读取让后者静默失效（learnerLoadProfile=null → 负荷收紧从不执行）。
 * 本函数顶层优先，`personaSeed` 兜底，两处都没有才返回空画像。
 */
export interface LearnerLoadProfileShape {
  availableTime?: string | null;
  loadTolerance?: string | null;
}

export function resolveLearnerLoadProfile(profileData: Record<string, unknown> | null | undefined): LearnerLoadProfileShape {
  const top = profileData && typeof profileData === 'object' ? profileData : {};
  const nested = (top.personaSeed && typeof top.personaSeed === 'object' ? top.personaSeed : {}) as Record<string, unknown>;
  const availableTime = typeof top.availableTime === 'string'
    ? top.availableTime
    : typeof nested.availableTime === 'string' ? nested.availableTime : null;
  const loadTolerance = typeof top.cognitiveLoadTolerance === 'string'
    ? top.cognitiveLoadTolerance
    : typeof nested.cognitiveLoadTolerance === 'string' ? nested.cognitiveLoadTolerance : null;
  return { availableTime, loadTolerance };
}

/**
 * 时间口径（2026-12-10 用户确认，写在这里防止后来者"修"错方向）：
 *
 * 这些时间字段都是**参考量**，不是契约。学习者对自己要投入多少时间的估计天然不确定，
 * 平台提供的是学习支持，"什么时候学、学多久"由学习者的实际行为决定。真正硬的只有
 * **物理约束**（ddl / 考试日期 / 截止日期），它决定 horizon。
 *
 * 由此推出的三条，都不要当成数据缺陷去"订正"：
 *   1. `expectedHours` 与 `learning_paths.estimatedHours`、各里程碑学时合计三者不必相等，
 *      也不做对表校验——它们分别是学习者自报参考、规划器整体估计、分阶段估计；
 *   2. 路径学时超过卡上 expectedHours 不算 bug（105 天×45 分钟是可用时间，6h 是自报投入，
 *      两者本来就不是一个维度）；
 *   3. 唯一例外是**评测链路**（mergeScenarioBudgetIntoTimeDimensions）仍按 expectedHours
 *      锚定体量——那是为了让不同场景卡的评测结果横向可比，不是给产品链路定契约。
 * 反之，唯一值得报警的跨字段冲突是「内容体量 > 窗口可用容量」——那不是估计误差，
 * 是物理上排不进去（见 card-import 的校验）。
 */

/**
 * 硬截止（可选）：场景里唯一「确定」的时间约束——考试日 / 交稿日 / 什么时候必须用上。
 * 卡上没写（或 kind='none'）就表示没有硬截止，只有日历窗口，时间安排由学习者行为决定。
 */
export interface ScenarioDeadline {
  kind: 'exam' | 'deadline' | 'usage' | 'none';
  /** 人话标签（「期末全校统考」「周五交稿」），喂给 Goal 开场用 */
  text: string | null;
  /** ISO 日期（YYYY-MM-DD），卡片知道具体哪天时给 */
  date: string | null;
  /** 相对本次模拟开始的天数（卡是模板，绝对日期会过期；不写则按 horizonDays 排期） */
  daysLeft: number | null;
}

/** 场景卡预算（数值型，非法/缺失字段为 null；deadline 缺省为 null） */
export interface ScenarioBudgetShape {
  dailyMinutes: number | null;
  horizonDays: number | null;
  expectedHours: number | null;
  /** 硬截止；null/缺省 = 卡片没声明（只有窗口，无死线）。resolveScenarioBudget 总会显式给 null */
  deadline?: ScenarioDeadline | null;
}

const SCENARIO_DEADLINE_KINDS = new Set(['exam', 'deadline', 'usage', 'none']);

/** 解析卡上的 `budget.deadline`：宽容归一，kind 不认识按 deadline 处理；没信息量返回 null。 */
export function parseScenarioDeadline(raw: unknown): ScenarioDeadline | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const kindRaw = typeof obj.kind === 'string' ? obj.kind.trim().toLowerCase() : '';
  const kind = (SCENARIO_DEADLINE_KINDS.has(kindRaw) ? kindRaw : 'deadline') as ScenarioDeadline['kind'];
  if (kind === 'none') return null;
  const text = typeof obj.text === 'string' && obj.text.trim() ? obj.text.trim() : null;
  const date = typeof obj.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(obj.date.trim()) ? obj.date.trim() : null;
  const days = Number(obj.daysLeft);
  const daysLeft = Number.isFinite(days) && days > 0 ? Math.round(days) : null;
  if (!text && !date && daysLeft === null) return null;
  return { kind, text, date, daysLeft };
}

/**
 * 这张卡是否期待学习计划（默认 true）。分诊负样本（情绪危机 / 不可判定 / 一次性操作）声明
 * `goalSeed.expectPlan: false`：它们本来就不该排课，开场再补一句「每天能挤出 20 分钟、
 * 内容量 1.5 小时」既不真实（危机里的人不会这么说话），也会把 goal 往「制定计划」上带。
 * 只影响开场是否注入时间自述，不进入任何 persona 提示词。
 */
export function resolveExpectPlan(profileData: Record<string, unknown> | null | undefined): boolean {
  const top = profileData && typeof profileData === 'object' ? profileData : {};
  const nested = (top.personaSeed && typeof top.personaSeed === 'object' ? top.personaSeed : {}) as Record<string, unknown>;
  const card = ((top.scenarioCard && typeof top.scenarioCard === 'object' ? top.scenarioCard : null)
    || (nested.scenarioCard && typeof nested.scenarioCard === 'object' ? nested.scenarioCard : null)) as Record<string, unknown> | null;
  return card?.expectPlan !== false;
}

/**
 * 学习者场景卡的预算锚（2026-10-02 小陈案例 P0-2）。
 * budget 只存在于 profile JSON（personaSeed.scenarioCard.budget / 顶层 scenarioCard.budget），
 * 此前从不进 path 生成链 ⇒ 锚链塌光、path 学时自由发挥（60h 预算排出 101h 且无声明）。
 * 顶层与 personaSeed 两处都读，与 resolveLearnerLoadProfile 同一套层级容错。
 */
export function resolveScenarioBudget(profileData: Record<string, unknown> | null | undefined): ScenarioBudgetShape | null {
  const top = profileData && typeof profileData === 'object' ? profileData : {};
  const nested = (top.personaSeed && typeof top.personaSeed === 'object' ? top.personaSeed : {}) as Record<string, unknown>;
  const card = ((top.scenarioCard && typeof top.scenarioCard === 'object' ? top.scenarioCard : null)
    || (nested.scenarioCard && typeof nested.scenarioCard === 'object' ? nested.scenarioCard : null)) as Record<string, unknown> | null;
  const raw = (card?.budget && typeof card.budget === 'object' ? card.budget : null) as Record<string, unknown> | null;
  if (!raw) return null;
  const num = (value: unknown): number | null => {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  };
  const dailyMinutes = num(raw.dailyMinutes);
  const horizonDays = num(raw.horizonDays);
  const expectedHours = num(raw.expectedHours);
  const deadline = parseScenarioDeadline(raw.deadline);
  if (dailyMinutes === null && horizonDays === null && expectedHours === null && !deadline) return null;
  return { dailyMinutes, horizonDays, expectedHours, deadline };
}

/**
 * 把场景卡预算映射成 goal 层 time_dimensions 形状（path 生成链的结构化学时锚入口：
 * derivePlanningHints 用 totalSessions × sessionsLengthMin 推 targetTotalHours，
 * stage-enrichment 容量对表用同两字段）。字段缺一的组合按可算的算，全缺返回 null。
 */
export function buildTimeDimensionsFromBudget(budget: ScenarioBudgetShape): {
  totalSessions: number;
  sessionsLengthMin: number;
  sessionsLengthSource: 'explicit';
  totalWeeks: number | null;
  estimatedHours: number | null;
} | null {
  const dailyMinutes = budget.dailyMinutes;
  const sessionsFromHours = budget.expectedHours !== null && dailyMinutes !== null
    ? Math.max(1, Math.ceil((budget.expectedHours * 60) / dailyMinutes))
    : null;
  if (dailyMinutes === null || sessionsFromHours === null) return null;
  /* 排期窗口优先用硬截止的天数（= 真正不能拖的那段），卡上没声明 deadline 才退回日历窗口。
     两者通常相等（考试就在窗口末尾）；不等时以硬截止为准——窗口可以宽，死线不能挪。 */
  const windowDays = budget.deadline?.daysLeft ?? budget.horizonDays;
  return {
    totalSessions: sessionsFromHours,
    sessionsLengthMin: dailyMinutes,
    sessionsLengthSource: 'explicit',
    totalWeeks: windowDays !== null ? Math.max(1, Math.ceil(windowDays / 7)) : null,
    estimatedHours: budget.expectedHours,
  };
}

/**
 * 生成虚拟学习者在 Goal 开场里「自己说」的时间交代（2026-12-10 时间模型）。
 *
 * 两段语气必须不同，这是整个卡时间设计的落点：
 *   - **硬截止当事实说**：考试/交稿/能用上的日子是确定的物理约束，「时间是死的」；
 *   - **投入与节奏当估摸说**：每天能挤多久、内容量多少都是学习者的主观估计，
 *     明说「估摸」「不一定」——平台据此刻度排课，但真学起来由行动决定。
 * 缺哪段就只说另一段；两段都没有返回空串（调用方不追加空行）。
 */
export function buildLearnerBudgetLine(budget: ScenarioBudgetShape | null | undefined): string {
  if (!budget) return '';
  const parts: string[] = [];
  const deadline = budget.deadline;
  if (deadline) {
    const label = deadline.text
      || (deadline.kind === 'exam' ? '考试' : deadline.kind === 'usage' ? '要用上' : '截止');
    if (deadline.date) {
      parts.push(`时间是死的：${label}定在 ${deadline.date}${deadline.daysLeft !== null ? `（只剩 ${deadline.daysLeft} 天）` : ''}，这个拖不得。`);
    } else if (deadline.daysLeft !== null) {
      parts.push(`时间是死的：${label}就在 ${deadline.daysLeft} 天后，这个拖不得。`);
    } else {
      parts.push(`时间是死的：${label}，这个拖不得。`);
    }
  }
  const reference: string[] = [];
  /* 窗口只在「没有具体死线日期」时进估摸段：有 date/daysLeft 时死线本身已经交代了时间，
     再叠一句窗口读起来自相矛盾。没有 deadline 的卡也不能把窗口弄丢——旧版开场里
     「105 天内」是 goal 推断节奏的唯一数字，丢了会让容量收窄没有输入。 */
  const hasDeadlineWhen = !!deadline && (deadline.date !== null || deadline.daysLeft !== null);
  if (!hasDeadlineWhen && budget.horizonDays !== null) reference.push(`前后大概还有 ${budget.horizonDays} 天可以安排`);
  if (budget.dailyMinutes !== null) reference.push(`平时大概能挤出 ${budget.dailyMinutes} 分钟`);
  if (budget.expectedHours !== null) reference.push(`内容量我估摸着 ${budget.expectedHours} 小时左右`);
  if (reference.length) {
    parts.push(`${reference.join('，')}——不过都只是我自己的估摸，真学起来快慢不一定。`);
  }
  return parts.length ? `\n\n${parts.join('')}` : '';
}

/**
 * 虚拟学习者评测：把场景卡预算合并进 goal 的 time_dimensions，并把
 * `objectiveScopeHours` 锚到卡上的 expectedHours（R4 外部评审 P0）。
 *
 * 为什么必须覆盖而不是「LLM 有值就不动」：R4 实测 F88 的场景卡是 7 天×30 分钟
 * （expectedHours=3.5），goal 却按 5 个阶段估成 32h，路径合法地排到 27.5h；
 * F71 反过来从 9.5h 塌到 1.5h。场景卡预算是虚拟学习者的 ground truth，评测链路
 * 以它为准才能让体量指标可比。真实用户链路不调用本函数。
 * （口径边界见 ScenarioBudgetShape：时间字段在产品链路上只是参考量，此处锚定仅为评测可比。）
 */
export function mergeScenarioBudgetIntoTimeDimensions(
  existing: Record<string, unknown> | null | undefined,
  budget: ScenarioBudgetShape | null | undefined
): Record<string, unknown> | null {
  if (!budget) return existing ?? null;
  const dailyMinutes = budget.dailyMinutes;
  const capacityHours = budget.expectedHours
    ?? (dailyMinutes !== null && budget.horizonDays !== null
      ? (dailyMinutes * budget.horizonDays) / 60
      : null);
  if (capacityHours === null || !(capacityHours > 0)) return existing ?? null;
  const mapped = dailyMinutes !== null
    ? buildTimeDimensionsFromBudget({ ...budget, expectedHours: capacityHours })
    : null;
  return {
    ...(existing || {}),
    ...(mapped || {}),
    // 场景卡预算就是本次评测的总量契约；允许按内容微调由后续 stage 容量夹处理，
    // 但 objective 不再被 LLM 的自由估放大/压塌。
    objectiveScopeHours: Math.max(0.1, Math.round(capacityHours * 10) / 10),
    estimatedHours: Math.max(0.1, Math.round(capacityHours * 10) / 10),
  };
}

/**
 * 负荷「行为描述」（散文）的唯一解析入口（2026-09-21）。
 *
 * 字段分工：
 * - `overloadReaction`（散文）= 信息一多/步骤太密时的**可观察表现** → 模拟器表现层（本文件的注入与注意力惩罚）
 * - `cognitiveLoadTolerance`（枚举 low|normal|high）= **等级** → 机器判定（path-planning-hints 的资源收紧）
 *
 * 兼容老数据：2026-09-21 之前 `cognitiveLoadTolerance` 里写的是散文（且由 overloadReaction 兜底复制），
 * 那种数据仍然当行为描述用；枚举值不算行为描述。
 */
export function resolveOverloadBehaviorText(
  profile: { overloadReaction?: unknown; cognitiveLoadTolerance?: unknown } | null | undefined
): string {
  const p = profile && typeof profile === 'object' ? profile : {};
  const reaction = typeof p.overloadReaction === 'string' ? p.overloadReaction.trim() : '';
  if (reaction) return reaction;
  const legacy = typeof p.cognitiveLoadTolerance === 'string' ? p.cognitiveLoadTolerance.trim() : '';
  if (!legacy) return '';
  // 新数据的 cognitiveLoadTolerance 是枚举，不算行为描述
  return /^(low|normal|high|低|中|高|极低)$/i.test(legacy) ? '' : legacy;
}

export function buildStoryBehaviorBias(storyContext?: SimulationContext['storyContext']): Partial<LearnerLatentState> {
  if (!storyContext) return {};

  const pressurePoints = Array.isArray(storyContext.pressurePoints) ? storyContext.pressurePoints : [];
  const behaviorHooks = Array.isArray(storyContext.behaviorHooks) ? storyContext.behaviorHooks : [];
  const text = [...pressurePoints, ...behaviorHooks].join('；');

  const partial: Partial<LearnerLatentState> = {};

  if (text.includes('焦虑') || text.includes('紧张') || text.includes('压力')) {
    partial.frustrationLevel = 0.34;
    partial.confusionLevel = 0.54;
  }

  if (text.includes('追问') || text.includes('确认') || text.includes('求助')) {
    partial.wantsClarification = true;
  }

  if (text.includes('保留') || text.includes('质疑') || text.includes('防御')) {
    partial.readyToAdvance = false;
  }

  if (text.includes('装懂') || text.includes('先猜') || text.includes('模糊带过')) {
    partial.selfPerceivedMastery = 0.58;
    partial.actualMastery = 0.38;
  }

  return partial;
}

export function buildDefaultLearnerState(
  profile: VirtualLearnerProfile,
  currentStage: 'goal' | 'path' | 'teaching'
): LearnerLatentState {
  const traits = profile.personalityTraits || {};
  const p = profile.profile || {};

  const patienceBase = traits.patience === 'low' ? 0.35 : traits.patience === 'high' ? 0.78 : 0.58;
  const enthusiasmBase = traits.enthusiasm === 'low' ? 0.4 : traits.enthusiasm === 'high' ? 0.76 : 0.58;
  // 行为描述优先读 overloadReaction（老数据回退 cognitiveLoadTolerance 里的散文）
  const attentionPenalty = resolveOverloadBehaviorText(p).includes('信息一多') ? 0.12 : 0;
  const frustrationBoost = p.emotionalBaseline || (Array.isArray(p.emotionalTriggers) && p.emotionalTriggers.length) ? 0.08 : 0;
  const helpSeeking = typeof p.helpSeekingPattern === 'string' ? p.helpSeekingPattern : '';
  const wantsClarificationByTrait = traits.questionStyle === 'clarifying'
    || traits.questionStyle === 'challenging'
    || helpSeeking.includes('追问')
    || helpSeeking.includes('确认')
    || helpSeeking.includes('具体例子');

  return {
    motivationLevel: enthusiasmBase,
    attentionLevel: Math.max(0.2, patienceBase - attentionPenalty),
    persistenceLevel: patienceBase,
    confusionLevel: currentStage === 'goal' ? 0.48 : 0.32,
    frustrationLevel: Math.min(0.75, 0.18 + frustrationBoost),
    goalReadiness: currentStage === 'goal' ? 0.28 : currentStage === 'path' ? 0.6 : undefined,
    wantsClarification: currentStage === 'goal' ? wantsClarificationByTrait : undefined,
    readyToAdvance: currentStage === 'goal' ? false : undefined,
    selfPerceivedMastery: profile.knowledgeLevel === 'beginner' ? 0.24 : profile.knowledgeLevel === 'advanced' ? 0.72 : 0.5,
    actualMastery: profile.knowledgeLevel === 'beginner' ? 0.2 : profile.knowledgeLevel === 'advanced' ? 0.75 : 0.48,
    memoryStrength: p.memoryRepairPattern ? 0.42 : 0.5,
    remainingUnknowns: currentStage === 'goal' ? ['真实问题还没有完全说清', '还不确定哪种方式真正适合自己'] : undefined,
    stableErrorStyle: Array.isArray(p.failurePatterns) ? p.failurePatterns.slice(0, 2) : undefined
  };
}

export function mapGoalStageToLearnerPhase(goalStage?: string | null) {
  const normalized = String(goalStage || '').toLowerCase();
  if (normalized === 'proposing' || normalized === 'ready' || normalized === 'completed') {
    return 'proposal_evaluation' as const;
  }
  return 'understanding' as const;
}

export function resolveSimLearnerState(skillOutput: SimulatorSkillOutput, fallback: Record<string, unknown> = {}) {
  const envelope = skillOutput?.runtimeEnvelope as { contextUpdate?: { nextState?: Record<string, unknown> } } | undefined;
  const fromEnvelope = envelope?.contextUpdate?.nextState;
  if (fromEnvelope && typeof fromEnvelope === 'object') return fromEnvelope;
  if (skillOutput?.learnerState && typeof skillOutput.learnerState === 'object') {
    return skillOutput.learnerState;
  }
  return fallback || {};
}

export function buildGoalConcernPool(profile: VirtualLearnerProfile, goalState: SimulationContext['goalState']): GoalConcernPool {
  const primary = new Set<string>();
  const secondary = new Set<string>();
  const hidden = new Set<string>();
  const understanding = goalState?.understanding || {};
  const background = understanding?.background || {};

  primary.add('我真正想解决的问题可能和表面目标不完全一样');

  if (profile.profile?.priorAttempts || understanding?.pain_points) {
    primary.add('我之前试过类似学习，但效果不好，担心这次还是学不会');
  }

  if (profile.profile?.availableTime === 'minimal' || background?.available_time || background?.expected_time) {
    secondary.add('我的时间可能不稳定，担心学不完或者坚持不下去');
  }

  if (profile.struggleConcepts?.length) {
    primary.add(`我对某些关键点长期卡住，比如：${profile.struggleConcepts.slice(0, 2).join('、')}`);
  }

  if (profile.knowledgeLevel === 'beginner') {
    secondary.add('我担心自己基础不够，容易跟不上');
  }

  if (profile.personalityTraits?.questionStyle === 'none') {
    hidden.add('即使我没完全懂，也可能不会第一时间主动问出来');
  }

  if (profile.personalityTraits?.patience === 'low') {
    hidden.add('如果过程太绕或太长，我可能会失去耐心');
  }

  if (profile.profile?.motivationType === 'career' || profile.profile?.motivationType === 'necessity') {
    secondary.add('我希望学习结果尽快能用，不太想学很多暂时用不上的内容');
  }

  if (profile.profile?.emotionalBaseline) {
    hidden.add(`这件事会牵动我的情绪底色：${profile.profile.emotionalBaseline}`);
  }

  if (Array.isArray(profile.profile?.emotionalTriggers) && profile.profile.emotionalTriggers.length) {
    hidden.add(`有些情境会明显放大我的压力，比如：${profile.profile.emotionalTriggers.slice(0, 2).join('、')}`);
  }

  if (profile.profile?.helpSeekingPattern) {
    hidden.add(`我在求助上有固定习惯：${profile.profile.helpSeekingPattern}`);
  }

  if (profile.profile?.adversarialPattern) {
    secondary.add(`如果建议不贴近现实，我可能会先保留或质疑：${profile.profile.adversarialPattern}`);
  }

  const overloadText = resolveOverloadBehaviorText(profile.profile);
  if (overloadText) {
    secondary.add(`我的信息承载方式有边界：${overloadText}`);
  }

  if (profile.profile?.metacognitiveProfile) {
    hidden.add(`我未必能马上准确说清卡点根因：${profile.profile.metacognitiveProfile}`);
  }

  if (profile.profile?.memoryRepairPattern) {
    hidden.add(`即使我忘了或没真懂，也可能先按自己的习惯处理：${profile.profile.memoryRepairPattern}`);
  }

  return {
    primary: Array.from(primary),
    secondary: Array.from(secondary),
    hidden: Array.from(hidden)
  };
}

export function flattenGoalConcernPool(concernPool: GoalConcernPool): string[] {
  return [...(concernPool.primary || []), ...(concernPool.secondary || []), ...(concernPool.hidden || [])];
}

export function parseStageResultsPayload(raw: string | null | undefined): StageResults {
  try {
    return (JSON.parse(raw || '{}') || {}) as StageResults
  } catch {
    return {}
  }
}

export function parseStoryContextFromStageResults(stageResults: StageResults): SimulationContext['storyContext'] {
  return (stageResults?.story || null) as SimulationContext['storyContext'];
}

/**
 * 课时闸门：同一 task 的回合数硬上限。取三者的最大值——
 * - LEARN_TASK_TURN_BUDGET（默认 40）：未配置时的兜底，防手动单步无限拖堂
 * - authorizedTurns（executeAutoLearning 的 maxTurns）：驾驶舱「回合上限」本次输入
 * - 会话生效回合上限（autopilot.maxTurns ?? simulationConfig.turnCapPerLesson）：画像偏好/自动驾驶透传
 * 任一来源调高即放宽，避免「配置 60 却在第 41 回合被默认闸门提前终态化」。
 */
export function resolveLearnTurnBudget(stageResults: StageResults, authorizedTurns?: number): number {
  const simConfig = (stageResults.simulationConfig || {}) as Record<string, unknown>;
  const autopilotState = (stageResults.autopilot || {}) as Record<string, unknown>;
  const candidates = [LEARN_TASK_TURN_BUDGET];
  const authorized = Number(authorizedTurns);
  if (Number.isFinite(authorized) && authorized > 0) candidates.push(Math.min(100, Math.round(authorized)));
  const sessionCap = Number(autopilotState.maxTurns ?? simConfig.turnCapPerLesson);
  if (Number.isFinite(sessionCap) && sessionCap > 0) candidates.push(Math.min(100, Math.round(sessionCap)));
  return Math.max(...candidates);
}

export function sanitizeVisibleContextMessage(
  message: { content?: unknown; images?: ConversationHistoryItem['images'] },
  role: 'learner' | 'goal_agent'
) {
  const content = sanitizeVisibleDialogue(typeof message?.content === 'string' ? message.content : '');
  if (!content) return null;
  // 配图随上下文保留（#123）：模拟器请求组装时转 image_url 内容块；判据/落库投影仍只用文本
  const images = Array.isArray(message?.images)
    ? message.images.filter((image) => image?.url)
    : [];
  return images.length > 0 ? { role, content, images } : { role, content };
}

export function trimLearningConversationHistory(
  history: Array<{ role: string; content: string; images?: ConversationHistoryItem['images'] }> = []
): ConversationHistoryItem[] {
  if (!Array.isArray(history) || history.length === 0) return [];
  return history.slice(-6).map((item): ConversationHistoryItem => ({
    role: item.role === 'assistant' ? 'assistant' : 'user',
    content: sanitizeVisibleDialogue(typeof item?.content === 'string' ? item.content : ''),
    // 配图跟随消息一起截取（#123）：只保留最近 6 条窗口内的图
    ...(Array.isArray(item?.images) && item.images.length > 0
      ? { images: item.images.filter((image) => image?.url) }
      : {}),
  })).filter((item) => item.content);
}

/**
 * phaseFocus 以模拟器（LLM 基于对话+看板）判断为主，编排器只做钳制：
 * 1. 模拟器上次输出的 phaseFocus 若合法且非孤立 ready_to_close（需 readyForNextTask=true），直接沿用；
 * 2. 否则回退阈值机推断（首轮/缺失/非法/自相矛盾时兜底）。
 */
export function resolveLearnerPhase(learnerState: LearnerLatentState | null | undefined): 'trying' | 'blocked' | 'verifying' | 'ready_to_close' {
  const state = learnerState || {};
  const current = state.phaseFocus;
  const VALID_PHASES: Array<'trying' | 'blocked' | 'verifying' | 'ready_to_close'> = ['trying', 'blocked', 'verifying', 'ready_to_close'];
  if (VALID_PHASES.includes(current as (typeof VALID_PHASES)[number])) {
    if (current === 'ready_to_close' && state.readyForNextTask !== true) {
      return inferLearningPhase(state);
    }
    return current as (typeof VALID_PHASES)[number];
  }
  return inferLearningPhase(state);
}

/**
 * P1-12/GD-1：显式拒绝判定——模型明示不愿继续时应尊重自评，代码的任何钳制/终态收敛
 * 都不得把它翻转为「同意」。
 *
 * 只认显式位（=== false / === true），缺省值不算拒绝：
 * - willingToTry === false   （明确不愿先试）
 * - readyToProceed === false （明确不愿继续让系统生成正式路径）
 * - wantsClarification === true（仍要求澄清，尚未同意）
 */
export function hasExplicitGoalRefusal(learnerState: Partial<LearnerLatentState> | null | undefined): boolean {
  const state = learnerState || {};
  return state.willingToTry === false || state.readyToProceed === false || state.wantsClarification === true;
}

export function mergeLearnerState(
  profile: VirtualLearnerProfile,
  learnerState: Partial<LearnerLatentState> | undefined,
  currentStage: 'goal' | 'path' | 'teaching',
  storyContext?: SimulationContext['storyContext']
): LearnerLatentState {
  const merged = {
    ...buildDefaultLearnerState(profile, currentStage),
    ...buildStoryBehaviorBias(storyContext),
    ...(learnerState || {})
  };

  if (currentStage === 'goal') {
    if (typeof merged.goalReadiness !== 'number' || !Number.isFinite(merged.goalReadiness)) {
      merged.goalReadiness = buildDefaultLearnerState(profile, currentStage).goalReadiness;
    }

    // P1-12/GD-1：显式拒绝优先——readyToProceed===false / willingToTry===false /
    // wantsClarification===true 时数值钳制不得升 readyToAdvance 为 true
    // （旧实现只看 readyToAdvance!==false，可把 readyToProceed=false 的明示不同意翻转）。
    // goalReadiness 在类型上仍是可选：不是数字时两个比较都按「不成立」处理，与直接拿 undefined 比较一致。
    const goalReadiness = merged.goalReadiness;
    if (
      !hasExplicitGoalRefusal(merged) &&
      goalReadiness !== undefined && goalReadiness >= 0.78 &&
      merged.wantsClarification === false &&
      merged.readyToAdvance !== false
    ) {
      merged.readyToAdvance = true;
    }

    if (goalReadiness !== undefined && goalReadiness < 0.55) {
      merged.readyToAdvance = false;
    }
  }

  if (currentStage === 'teaching') {
    if (typeof merged.taskUnderstanding !== 'number' || !Number.isFinite(merged.taskUnderstanding)) {
      merged.taskUnderstanding = merged.understandingLevel;
    }

    if (typeof merged.helpSeekingReadiness !== 'number' || !Number.isFinite(merged.helpSeekingReadiness)) {
      merged.helpSeekingReadiness = merged.wantsClarification ? 0.7 : 0.35;
    }

    if (typeof merged.readyForNextTask !== 'boolean') {
      merged.readyForNextTask = !!(merged.taskUnderstanding !== undefined && merged.taskUnderstanding >= 0.72 && merged.misconceptionRisk !== undefined && merged.misconceptionRisk < 0.45);
    }
  }

  return merged;
}

export function buildGoalVisibleContext(
  history: Array<{ role: 'user' | 'assistant'; content: string; images?: ConversationHistoryItem['images'] }>,
  lastAssistantMessage: string
) {
  const visibleHistory = history.flatMap((item) => {
    if (item.role === 'user') {
      const learner = sanitizeVisibleContextMessage(item, 'learner');
      return learner ? [learner] : [];
    }
    const goalAgent = sanitizeVisibleContextMessage(item, 'goal_agent');
    return goalAgent ? [goalAgent] : [];
  });

  return {
    history: visibleHistory,
    lastGoalAgentMessage: sanitizeVisibleDialogue(lastAssistantMessage || visibleHistory.filter((item) => item.role === 'goal_agent').slice(-1)[0]?.content || '')
  };
}

export function buildSimulationContext(
  profile: VirtualLearnerProfile,
  conversationHistory: Array<{ role: 'user' | 'assistant'; content: string }>,
  lastAssistantMessage: string,
  currentStage: 'goal' | 'path' | 'teaching',
  storyContext?: SimulationContext['storyContext'],
  goalState?: SimulationContext['goalState'],
  learnerState?: Partial<LearnerLatentState>,
  knowledgeState?: KnowledgePointState[],
  learningState?: SimulationContext['learningState']
): SimulationContext {
  return {
    profile,
    conversationHistory,
    currentStage,
    lastAssistantMessage,
    storyContext,
    goalState,
    learnerState: mergeLearnerState(profile, learnerState, currentStage, storyContext),
    knowledgeState,
    learningState
  };
}

export function finalizeGoalLearnerState(
  profile: VirtualLearnerProfile,
  learnerState: Partial<LearnerLatentState>,
  storyContext?: SimulationContext['storyContext'],
  finalStage?: string | null
): LearnerLatentState {
  const merged = mergeLearnerState(profile, learnerState, 'goal', storyContext);

  if (finalStage === 'ready' || finalStage === 'completed') {
    // P1-12/GD-1：状态机 final 阶段的强制收敛改为「仅当无显式拒绝」。
    // 是否拒绝只看模型显式位（raw learnerState，缺省/默认值不算）：明示 false 的
    // readyToAdvance/readyToProceed、明示 true 的 wantsClarification、明示不愿先试。
    // 命中时原样保留模型自评（不改写 readyToAdvance/remainingUnknowns/goalReadiness），
    // 阶段收敛语义由 goal 阶段机（isGoalConverged）独立承载，不代签「同意」。
    const explicitRefusal = hasExplicitGoalRefusal(learnerState) || learnerState?.readyToAdvance === false;
    if (explicitRefusal) {
      return merged;
    }
    return {
      ...merged,
      goalReadiness: Math.max(typeof merged.goalReadiness === 'number' ? merged.goalReadiness : 0.28, 0.86),
      wantsClarification: false,
      readyToAdvance: true,
      remainingUnknowns: []
    };
  }

  return merged;
}

/**
 * P1-12/GD-1：代发 confirmProposal 的诚实判据。
 *
 * 此前协调器直接以 `learnerState.readyToAdvance === true` 代发确认，而该字段被
 * 数值钳制/终态收敛改写，可把「明示不同意」翻成同意 → 平台替学习者代签。
 * 现在只认模型显式同意位，并要求无任何显式拒绝信号：
 * - readyToAdvance 必须为 true（缺省/非 true 一律不代发）
 * - readyToProceed 不得为 false
 * - wantsClarification 不得为 true
 * 防卡死由 goal agent 侧轮次上限承担（见 execution.ts 注释），不伪造学习者同意。
 */
export function shouldAutoConfirmGoalProposal(learnerState: LearnerLatentState | null | undefined): boolean {
  const state = learnerState || {};
  if (state.readyToAdvance !== true) return false;
  if (state.readyToProceed === false) return false;
  if (state.wantsClarification === true) return false;
  return true;
}

export function inferDisclosedGoalConcerns(reply: string, concernPool: GoalConcernPool, disclosed: string[]): string[] {
  const next = new Set(disclosed);
  const text = (reply || '').toLowerCase();

  const flatPool = flattenGoalConcernPool(concernPool);

  const concernKeywords = flatPool.map(item => ({
    item,
    keywords: item
      .replace(/[，。；：,.:]/g, ' ')
      .split(/\s+/)
      .filter(word => word.length >= 2)
  }));

  for (const { item, keywords } of concernKeywords) {
    if (keywords.some(keyword => text.includes(keyword.toLowerCase()))) {
      next.add(item);
    }
  }

  return Array.from(next);
}

/**
 * 新课堂的初始可见历史：只含老师开场白。
 * 外部审计 P0-1：切课/重开时旧实现浅拷贝 learningState，上一课对话原样带进新课；
 * 而开场白只写日志、从不进入历史，学习者第一轮看不到老师开场。
 */
export function buildLessonOpeningHistory(welcomeMessage?: string | null): ConversationHistoryItem[] {
  const content = typeof welcomeMessage === 'string' ? welcomeMessage.trim() : '';
  return content ? [{ role: 'assistant', content }] : [];
}

export function buildLearningProgressSnapshot(milestones: SimulationMilestone[], milestoneIdx: number, taskIdx: number) {
  const milestone = milestones[milestoneIdx];
  const tasks = getRunnableTasks(milestone?.subtasks || []);
  const task = tasks[taskIdx] || null;

  return {
    currentMilestone: milestoneIdx,
    currentMilestoneTitle: milestone?.title || null,
    currentTaskIdx: task ? taskIdx : 0,
    currentTaskId: task?.id || null,
    currentTaskTitle: task?.title || null,
    totalMilestones: milestones.length
  };
}

/**
 * 从 session.stageResults.simulationConfig 读取本次会话的 frictionBudget
 * 默认 'normal' (真实人物常态)
 */
export function getSessionFrictionBudget(session: VirtualSessionWithProfile): FrictionBudget {
  const stageResults = parseStageResultsPayload(session?.stageResults)
  return normalizeFrictionBudget(stageResults?.simulationConfig?.frictionBudget)
}

export function getSessionPromptOverrides(session: VirtualSessionWithProfile): { goalAgent?: string; pathAgent?: string } | undefined {
  const overrides = parseStageResultsPayload(session?.stageResults)?.systemPromptOverrides;
  if (!overrides || typeof overrides !== 'object') return undefined;
  const overridesRecord = overrides as Record<string, unknown>;

  const goalAgent = typeof overridesRecord.goalAgent === 'string' ? overridesRecord.goalAgent.trim() : '';
  const pathAgent = typeof overridesRecord.pathAgent === 'string' ? overridesRecord.pathAgent.trim() : '';
  return goalAgent || pathAgent ? { goalAgent: goalAgent || undefined, pathAgent: pathAgent || undefined } : undefined;
}
