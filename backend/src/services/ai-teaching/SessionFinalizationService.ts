import { createHash, randomUUID } from 'crypto';
import prisma from '../../config/database';
import learningService from '../learning/learning.service';
import aiTeachingCoordinator from './AITeachingCoordinator';
import { classifyFinalizationError } from './FinalizationErrors';
import {
  getSessionFinalizationState,
  type FinalizeAction,
  type SessionFinalizationState
} from './SessionFinalizationPolicy';
import {
  teachingSessionRepository,
  type TeachingSessionRecord
} from './TeachingSessionRepository';
import { logger } from '../../utils/logger';
import { now } from '../../core/clock';
import { FinalizationLeaseGuard } from './FinalizationLeaseGuard';
// 课内温故回写抽到叶子模块（避免本服务 ↔ AITeachingCoordinator 成环，18 号报告 N10）
import { applyWarmupExtractionForSession, enqueueReviewCompletedEvent } from './warmup-writeback';
// 非正常终态判定（幽灵课 / 弃跑状态泄漏）：叶子方向的单向依赖，不成环（lifecycle 不 import 本服务）
import { isAbnormalSessionClosure } from './teaching-session-lifecycle';
import { recordDistressAbandonEvidence } from '../learner/distress-signal';
import { evaluateSessionClosable } from './teaching-closure';
import { evaluateLessonContractGate } from './lesson-contract';
import { computeEffectiveDurationMinutes, hasLearnerTurn } from './teaching-session-views';
import { parseSessionArtifacts } from './checkpoint-shared';
import { mapKnowledgeStatusToMastery } from '../memory/memory-trace.service';
import { validateTaskTerminalConsistency } from './terminal-consistency';

/** 开放课堂状态（与 open-session-clearance 同口径）：还有这些会话时任务不能复位。 */
const OPEN_TEACHING_STATUSES = ['initializing', 'active', 'paused', 'timeout', 'finalizing'] as const;

/**
 * end_only 收尾后把「化石 in_progress」复位为 todo（2026-12-12 破坏性流程走查）。
 *
 * 提前结束（不计完成）与超时收尾都会让会话终态化，但任务仍停在 in_progress：
 * 路径页继续显示「继续学习」，整条重建把它当「当前任务尚未结束」永久拦截，
 * 而界面上又没有「暂停/放弃当前任务」入口——学员被卡死在无法完成、无法重排的死路里。
 * 复位只动 in_progress，不碰 completed；会话与学习痕迹全部保留。
 */
async function resetTaskAfterEndOnly(
  taskId?: string | null,
  userId?: string | null,
  mode?: string | null,
): Promise<void> {
  if (!taskId || !userId) return;
  // D3-08（2026-12-29）：review/extension 借用主任务 taskId，结束一节复习课/延伸课
  // 不能把学员正在学的主任务 in_progress 复位成 todo；仅 tutor（或历史/空 mode）复位。
  if (mode === 'review' || mode === 'extension') return;
  try {
    const openLeft = await prisma.teaching_sessions.count({
      where: { taskId, userId, status: { in: [...OPEN_TEACHING_STATUSES] } }
    });
    if (openLeft > 0) return;
    await prisma.subtasks.updateMany({
      where: { id: taskId, userId, status: 'in_progress' },
      data: { status: 'todo', updatedAt: new Date() }
    });
  } catch (error) {
    // 复位失败不影响课堂结算本身；下一次进入/重排仍会暴露缺口
    logger.warn('[SessionFinalization] end_only 后复位任务失败（不影响结算）', { taskId, error });
  }
}

export interface FinalizeSessionInput {
  sessionId: string;
  userId: string;
  action: FinalizeAction;
  operationId?: string;
  revision?: number;
  actualMinutes?: number;
  subjectiveDifficulty?: number;
  endReason?: 'manual-end' | 'learner-abandoned' | 'task-completed';
  /**
   * 学员在门禁提示后**明确确认**「最后一问没答也照样结算」（2026-11-03）。
   * 只豁免末问那条启发式判据；未答小测 / 末次检查题仍硬拦（见 evaluateSessionClosable 参数说明）。
   */
  confirmOpenQuestion?: boolean;
}

/**
 * 收束后的学习者投影状态（2026-12-16，投影状态口径修复）。
 * - not_started：会话尚未 completed（含 abandoned 等终态），本来就不会产生完成投影；
 * - pending：会话已 completed，但完成事件尚未被学习者投影消费者落库；
 * - completed：learner_evidence 已有该会话的完成事件行（证据投影与 learner_projections 在同一事务写入）。
 * 注意：仅表示「投影是否已落库」，不表示 LLM 增强等异步扩展步骤是否完成。
 */
export type FinalizationProjectionStatus = 'not_started' | 'pending' | 'completed';

function finalizationState(session: TeachingSessionRecord): SessionFinalizationState | null {
  const stored = getSessionFinalizationState(session.teachingState);
  if (stored) return stored;
  // 「收束完成」的口径是状态机闭合（status==='completed'），不是 wrapup 是否落库：
  // 幽灵课按设计把 wrapup 留 NULL（见 teaching-session-lifecycle.ts 收束写入处），
  // 若这里再以 wrapup 为准，completed 的幽灵课会被判成「没结束」而永久卡死（#239）。
  if (session.status !== 'completed') return null;
  return {
    sessionClosure: 'completed',
    taskCompletion: 'not_started',
    reviewCompletion: 'not_started',
    lastAction: 'end_only',
    lastOperationId: '',
    lastRequestedAt: session.updatedAt.toISOString(),
    lastCompletedAt: (session.endTime || session.updatedAt).toISOString()
  };
}

function finalizationRequest(input: FinalizeSessionInput): Record<string, unknown> {
  return {
    action: input.action,
    actualMinutes: input.actualMinutes ?? null,
    subjectiveDifficulty: input.subjectiveDifficulty ?? null,
    endReason: input.endReason ?? null
  };
}

function finalizationRequestIdentity(input: FinalizeSessionInput) {
  const requestJson = JSON.stringify(finalizationRequest(input));
  return {
    requestJson,
    requestHash: createHash('sha256').update(requestJson).digest('hex')
  };
}

/**
 * 结算/台账的有效时长唯一口径（2026-11-21）。
 *
 * 优先级：
 * 1. 会话 `duration` 列——收束时已由 `computeEffectiveDurationMinutes` 写入，是课后概要/
 *    反馈页/学习历史共读的同一份值；
 * 2. `computeEffectiveDurationMinutes` 现场重算——兼容 duration 缺失的历史会话
 *    （已收束时函数按 endTime 计，不会像旧实现那样越读越高）；
 * 3. 客户端 `actualMinutes`——仅作为两条服务端路径都拿不到数值时的历史兜底。
 *
 * 为什么放在这里：此前 `complete_task` 把前端算的 `actualMinutes` 原样写进今日调度台账、
 * 任务完成指标与学习报告，而课后概要/反馈页读的是服务端 `duration`——同一次收束出现
 * 「反馈 31 分钟 / 台账 18 分钟」。幂等请求身份仍按入参 `actualMinutes` 计算，重试/重放
 * 语义不变；本次起写台账/指标改用服务端有效时长。
 */
function resolveEffectiveDurationMinutes(
  session: TeachingSessionRecord,
  legacyActualMinutes?: number
): number | undefined {
  const stored = Number(session.duration);
  if (Number.isFinite(stored) && stored > 0) return stored;
  // 无学生回合 = 无学习证据：空会话/只有开场白的收束不产生学习时长（2026-12-02 连续记录修复）。
  // 只在消息已水合且有 startTime 时判定——缺 startTime 的异常/历史记录仍走下面的兜底与
  // 客户端 actualMinutes 回落，避免把「没带消息」误判成「空会话」。
  const startValid = session.startTime instanceof Date && Number.isFinite(session.startTime.getTime());
  if (Array.isArray(session.messages) && startValid && !hasLearnerTurn(session)) return 0;
  // 历史夹具/异常记录可能缺 startTime（纯时长计算无法成立）：不因重算让结算整体失败。
  if (startValid) {
    try {
      const computed = computeEffectiveDurationMinutes(session);
      if (Number.isFinite(computed) && computed > 0) return computed;
    } catch {
      /* fall through to legacy input */
    }
  }
  const legacy = Number(legacyActualMinutes);
  return Number.isFinite(legacy) && legacy > 0 ? legacy : undefined;
}

/**
 * 同一次 finalize(complete_task) 内部会先自动 end_only（关课堂）再 complete_task（任务结算）。
 * 两步若共用同一个客户端 Idempotency-Key，会撞 session_finalization_operations 的
 * (sessionId, idempotencyKey) 唯一键：第二步被幂等守卫判为「同 key 不同请求」而 409
 * FINALIZATION_IDEMPOTENCY_KEY_REUSED，导致课堂关了但任务不结算。
 * 这里派生出确定性的独立键——同一次客户端请求重放仍幂等，同时与 complete_task 的键隔离。
 */
function derivedClosureOperationId(operationId: string): string {
  return `${operationId}#closure`;
}

/**
 * 温故回写的入队前置（F2 入队侧收紧，2026-10-06）：
 * `review:completed` 只在 endSession **真正成功**后入队——
 * - `endSession` 抛错：调用点在此之前就抛出，本函数根本走不到（入队为 0）；
 * - `endSession` 仍 `processing`：上面已 early-return（入队为 0）；
 * - 正常返回：再要求会话**确实是 completed 且已有 wrapup**，否则不入队。
 *
 * 为什么还要这一层：`assertOwnership` 之后读到的会话可能因并发（另一路收束/清场）状态漂移，
 * 或 endSession 幂等命中 `status='completed'` 分支却未落 wrapup；此时入队会把「没真正收束的课」
 * 写进记忆引擎（消费端按 (consumerId,eventId) 幂等，跨事件不去重——二次收束会产生重复 review:completed，
 * 见 FIX-REPORT §5-7）。消费端去重由另一路负责，这里只管入队侧。
 *
 * 非正常终态（`endReason==='learner-abandoned'` 等，见 isAbnormalSessionClosure）：温故额度属正式轨，
 * 一律不入队（幽灵课泄漏面）。
 */
function shouldEnqueueWarmupWriteback(
  session: TeachingSessionRecord,
  endReason: string | undefined
): boolean {
  if (isAbnormalSessionClosure({ endReason, status: session.status })) return false;
  return session.status === 'completed' && !!session.wrapup;
}

// 课内温故回写的实现已迁到 `warmup-writeback.ts`；此处 re-export 保持既有引用（含测试）不变。
export { collectWarmupReviewItems, hasLearnerTurnAfter } from './warmup-writeback';
export type { WarmupReviewItem } from './warmup-writeback';

export class SessionFinalizationService {
  async finalize(input: FinalizeSessionInput) {
    const session = await teachingSessionRepository.assertOwnership(input.sessionId, input.userId);
    // 口径：回合内契约 met 只写入报告、不拦对话收束；但 complete_task 结算仍由下方
    // evaluateLessonContractGate 做硬门校验（未达标抛 409 LESSON_CONTRACT_NOT_MET）。
    // 结构性的待答检查点仍由 evaluateSessionClosable 把守。
    // 完成声明不能由客户端自己填 reason=learner-abandoned 绕过收束门：
    // 只有非 complete_task 的结束通道才看客户端 endReason；任务完成走 task-completed 的既有结算语义。
    // （第一性原理：结束方式由 action 表达，不由 request body 的字符串决定义务是否存在。）
    const closureEndReason = input.action === 'complete_task' ? undefined : input.endReason;
    // #51 P-25：机械收束门禁——末问未答 / 检查点未闭合时先拒绝结算（放弃/异常终态豁免）
    const closable = evaluateSessionClosable({
      messages: session.messages,
      teachingState: session.teachingState,
      endReason: closureEndReason,
      // 复习课有界收束：截断的正是教师下一问，允许带着未答问题/未答检查点收课
      //（未答复习点按「本次无观测」跳过，不写假数据）。
      // end_only = 主动退出（结束学习，不计入完成）：退出通道不该被「先答题」挡住，
      // 否则真人只能关页走 abandoned 豁免（2026-10-21）。
      allowOpenQuestion: input.action === 'complete_review' || input.action === 'end_only',
      // 2026-12-18：显式 complete_task 本身就是学员的收课决定——未答末问只记入待验证，不再用
      // awaitingLearnerResponse 语义旗标拦完成（仍保留 pendingCheckpoint 的结构门）。
      waiveOpenQuestion: input.confirmOpenQuestion === true || input.action === 'complete_task',
      // 课堂已闭合（status='completed'）后再结算：待答/末答判据已不可满足（重进课堂是新建一节，
      // 不是恢复原会话），继续拦会把「完成任务」变成死路（2026-12-07 真人测试 P0）。
      // 契约门在下方 complete_task 分支独立把守。
      sessionAlreadyClosed: input.action === 'complete_task' && session.status === 'completed',
    });
    if (!closable.closable) {
      const error = new Error(closable.message || '课堂还有未完成的问答');
      (error as { code?: string; status?: number }).code = closable.code;
      (error as { status?: number }).status = 409;
      throw error;
    }
    const operationId = input.operationId || randomUUID();
    const requestIdentity = finalizationRequestIdentity(input);

    // 延伸课（#124）：既不结算任务也不确认复习——只允许 end_only。
    // 放在 complete_review 分支之前：延伸课调 complete_review 同样必须被拒。
    if (session.mode === 'extension' && input.action !== 'end_only') {
      const error = new Error('延伸课堂不结算任务；结束时请使用「结束学习」（end_only）');
      (error as { code?: string; status?: number }).code = 'FINALIZATION_ACTION_MODE_MISMATCH';
      (error as { code?: string; status?: number }).status = 409;
      throw error;
    }

    if (input.action === 'complete_review') {
      // 复习课完成：走标准收束（wrapup + lesson:completed），随后把看板中已推进
      // （非 review/pending）的复习点回写记忆引擎（复习即提取，extractionCount+1、lastSeenAt 刷新）
      const result = await aiTeachingCoordinator.endSession(
        input.sessionId,
        input.endReason || 'review-completed',
        input.revision,
        operationId,
        requestIdentity.requestHash,
        requestIdentity.requestJson
      );
      if (result.status === 'processing') {
        return {
          operationId: result.operationId,
          status: 'processing' as const,
          pollAfterMs: 1500,
          revision: result.revision
        };
      }
      const completedSession = await teachingSessionRepository.assertOwnership(input.sessionId, input.userId);
      // 复习结果收束落库 + 入队抽为公共实现（D3-07：自动重试成功路径复用同一段）。
      await this.persistReviewCompletion(completedSession, input.endReason);
      return this.completedResponse(completedSession, result.operationId, {
        status: 'skipped',
        alreadyCompleted: false
      });
    }

    if (input.action === 'end_only') {
      // 异常闭课分支（修复批 20-①，F_001 状态脱同步）：learner-abandoned 的 end_only 不再走
      // complete_task 结算链——39 秒中止课曾落 status='completed' + 任务完成指标 true，与实验
      // 回执 abandoned 脱同步，并污染完成课计数族。落 status='abandoned'、不产 wrapup/结算；
      // 操作响应保持 completed（runner endTeaching 以操作状态为准）。
      if (isAbnormalSessionClosure({ endReason: input.endReason, status: session.status })) {
        // 2026-11-23 P0-2：学习者主动弃课 → 落一条控制面信号（不进学习指标）。
        // 「一键清场」也用 learner-abandoned，但 operationId 前缀是 abandon:，属管理员动作，排除。
        const administrativeClearance = operationId.startsWith('abandon:');
        // 迟到 learner-abandoned beacon 打到已 completed/abandoned 的会话：repo 幂等返回原终态，
        // 但若这里仍写控制面信号，已完成的课会被记上一条「弃课」证据。只在会话仍非终态时记录。
        if (
          input.endReason === 'learner-abandoned'
          && !administrativeClearance
          && session.status !== 'completed'
          && session.status !== 'abandoned'
        ) {
          await recordDistressAbandonEvidence({
            userId: session.userId,
            sessionId: session.id,
            pathId: session.learningPathId,
            taskId: session.taskId,
            endReason: input.endReason,
            occurredAt: now(),
          });
        }
        const abandonedSession = await teachingSessionRepository.abandonSessionFinalization(
          input.sessionId,
          input.endReason || 'learner-abandoned',
        );
        // 迟到 abandon 守卫（2026-12-16）：对已 completed/abandoned 的会话，abandonSessionFinalization
        // 幂等返回原终态；此时不能再 resetTaskAfterEndOnly——它不是一次真正的「弃课收尾」，
        // 否则可能把已结算任务（或重启后的 in_progress 任务）错误复位为 todo。
        const wasTerminal = session.status === 'completed' || session.status === 'abandoned';
        if (!wasTerminal && abandonedSession?.status === 'abandoned') {
          await resetTaskAfterEndOnly(
            abandonedSession.taskId || session.taskId,
            abandonedSession.userId || session.userId,
            abandonedSession.mode || session.mode,
          );
        }
        return this.completedResponse(abandonedSession, operationId, {
          // taskCompletion='skipped'（批 21，CRIT_METRICS_MISMATCH u04 reeval22 critical）：结算确实被
          // 跳过，对 abandon 课声称 completed 会让 runner trace 与 control 台账（taskCompleted=false）
          // 冲突；runner 契约只看顶层操作态 completed，此字段语义归位不影响收口。
          status: 'skipped',
          alreadyCompleted: false,
        });
      }
      const result = await aiTeachingCoordinator.endSession(
        input.sessionId,
        input.endReason || 'manual-end',
        input.revision,
        operationId,
        requestIdentity.requestHash,
        requestIdentity.requestJson
      );
      if (result.status === 'processing') {
        return {
          operationId: result.operationId,
          status: 'processing' as const,
          pollAfterMs: 1500,
          revision: result.revision
        };
      }
      const completedSession = await teachingSessionRepository.assertOwnership(input.sessionId, input.userId);
      await this.applyWarmupExtractionGuarded(completedSession, input.endReason);
      await resetTaskAfterEndOnly(completedSession.taskId, completedSession.userId, completedSession.mode);
      return this.completedResponse(completedSession, result.operationId, {
        status: 'skipped',
        alreadyCompleted: false
      });
    }

    if (session.mode === 'review') {
      const error = new Error('复习课堂不能完成原任务');
      (error as { code?: string; status?: number }).code = 'FINALIZATION_ACTION_MODE_MISMATCH';
      (error as { code?: string; status?: number }).status = 409;
      throw error;
    }

    // 2026-12-22 用户评审后的硬门：没有达成核心契约就不能把任务算完成。
    // 过载降级/evidence-v2/旧无契约会话由 evaluateLessonContractGate 自身的 enforced 口径放行；
    // end_only 仍是随时可走的「结束学习（不计入完成）」出口。
    if (input.action === 'complete_task') {
      const gate = evaluateLessonContractGate(session.teachingState as Record<string, unknown>);
      if (gate.enforced && !gate.met) {
        const detail = gate.reasons.length ? gate.reasons.join('；') : '核心学习目标还没有达成';
        const error = new Error(`本课还有学习目标没有达成：${detail}。先继续练习，或选择「结束学习（不计入完成）」。`);
        (error as { code?: string; status?: number }).code = 'LESSON_CONTRACT_NOT_MET';
        (error as { code?: string; status?: number }).status = 409;
        throw error;
      }
    }
    const activeFinalization = session.operationId
      && session.operationKind?.startsWith('finalize:')
      && session.operationLeaseExpiresAt
      && session.operationLeaseExpiresAt > new Date();
    // claim 的乐观锁基准：auto-end 会前进 revision，走完 auto-end 后以 endResult 为准（见下）
    let claimRevision = input.revision;
    if (session.status !== 'completed' && !activeFinalization) {
      // complete_task 前置要求会话已结束，但前端 finish('complete_task') 不会先调 end——
      // 这里与 end_only/complete_review 一致，自动先结束课堂生成 wrapup，
      // 否则教学完成后的自动收束必然 409 FINALIZATION_SESSION_NOT_CLOSED（真实用户高频场景）。
      // 前置判据只看 status：completed 即已闭合，wrapup 可为 NULL（幽灵课，#239）。
      const endResult = await aiTeachingCoordinator.endSession(
        input.sessionId,
        // 固定记为 task-completed：这是「为完成任务而自动关课」，同时作为重进补结算的标记
        // （用户主动「结束学习（不计入完成）」走 end_only 分支，reason 仍是 manual-end，不会被误结算）
        'task-completed',
        input.revision,
        // 关键：自动 end_only 用派生键，不能与下面的 complete_task 共用客户端 Idempotency-Key，
        // 否则 (sessionId,key) 唯一键冲突 → FINALIZATION_IDEMPOTENCY_KEY_REUSED。
        // 不传 requestHash/requestJson：交由 endSession 生成 end_only 自身的请求身份，
        // 避免该行出现「action=end_only、requestJson 却是 complete_task」的记录。
        derivedClosureOperationId(operationId)
      );
      if (endResult.status === 'processing') {
        return {
          operationId: endResult.operationId,
          status: 'processing' as const,
          pollAfterMs: 1500,
          revision: endResult.revision
        };
      }
      const ended = await teachingSessionRepository.assertOwnership(input.sessionId, input.userId);
      // 收束判据 = 状态机已闭合（status==='completed'），不看 wrapup：幽灵课按设计留 NULL
      //（teaching-session-lifecycle.ts 的非正常终态分支），若仍要求 wrapup 存在，自动关课之后
      // 必然抛 FINALIZATION_SESSION_NOT_CLOSED，而此刻 /end 也已无法再用 → 永久卡死（#239）。
      if (ended.status !== 'completed') {
        const error = new Error('课堂收束尚未完成，请稍后重试');
        (error as { code?: string; status?: number }).code = 'FINALIZATION_SESSION_NOT_CLOSED';
        (error as { code?: string; status?: number }).status = 409;
        throw error;
      }
      // auto-end 已把 session.revision 前进（end 消耗一次乐观锁）：后续 claim 若仍拿客户端
      // 旧 revision 校验，必然 TEACHING_SESSION_STALE（实测：单步 complete_task 必 409）。
      // 因此 claim 改用 auto-end 返回的最新 revision。
      claimRevision = endResult.revision ?? ended.revision ?? input.revision;
    }

    const claim = await teachingSessionRepository.claimFinalization(
      input.sessionId,
      'complete_task',
      operationId,
      requestIdentity.requestHash,
      requestIdentity.requestJson,
      claimRevision
    );
    if (claim.status === 'processing') {
      return {
        operationId: claim.operationId,
        status: 'processing' as const,
        pollAfterMs: 1500,
        revision: claim.session.revision
      };
    }
    if (claim.status === 'completed') {
      const replayedTaskCompletion = claim.result?.taskCompletion as { alreadyCompleted?: boolean } | undefined;
      return this.completedResponse(claim.session, operationId, {
        status: 'completed',
        alreadyCompleted: replayedTaskCompletion?.alreadyCompleted !== false
      });
    }

    const leaseGuard = new FinalizationLeaseGuard(input.sessionId, claim.operationId, claim.leaseOwner);
    leaseGuard.start();
    // 服务端有效时长是结算台账/任务指标/学习报告的唯一来源（见 resolveEffectiveDurationMinutes）。
    // 客户端 actualMinutes 只保留在幂等请求身份里，不再直接写账。
    const effectiveMinutes = resolveEffectiveDurationMinutes(claim.session, input.actualMinutes);
    try {
      const completion = await learningService.completeTask({
        taskId: session.taskId,
        userId: session.userId,
        actualMinutes: effectiveMinutes,
        subjectiveDifficulty: input.subjectiveDifficulty,
        // #105 观测统一：事件记录收束通道与会话 id（真人与 VL 都可能走 finalize，轨道由 isVirtualLearner 派生）
        completionSource: 'teaching-finalize',
        sessionId: input.sessionId,
        // #147 缺口（回归 #204）：会话在本次 finalize 之前就已闭合（end_only 补结算 / complete_task
        // 重试——上面因此跳过了 auto-end）时，本次不会再产出 lesson:completed，教学投影没有别的刷新方；
        // 声明出去让 completeTask 补做 eager 刷新，避免该次收尾对投影键 0 次刷新。这里用顶部快照（auto-end
        // 之前的 status）判断，正常链路（本次 auto-end 关课）恒为 false，仍由 lesson:completed 消费者刷新。
        // 判据同上：闭合 = status==='completed'，幽灵课的 wrapup 按设计为 NULL 也必须算「已闭合」（#239）。
        sessionClosedBeforeCompletion: session.status === 'completed',
        // 时钟域：模拟链路下把任务完成时间落在模拟日（无模拟上下文时 now() === new Date()，
        // 现网行为不变）。否则 completedAt 会用真墙钟，污染概念账本 lastSeenAt → 延迟锚题跨域比较。
        asOf: now(),
      });
      await leaseGuard.assertOwned();
      // #52 第③例：终态一致性——收束即将把 taskCompletion 记成 completed，
      // 必须同时观测到任务行已是 completed；否则会话 completed / 任务未完成会长期错账。
      // 失败交给下面统一的 catch 落成 finalization_failed（异常终态），可被管理端异常 KPI 看到。
      const terminalConsistency = validateTaskTerminalConsistency(completion);
      if (!terminalConsistency.ok) {
        const error = new Error(terminalConsistency.message);
        (error as { code?: string; status?: number }).code = 'FINALIZATION_TERMINAL_INCONSISTENCY';
        (error as { status?: number }).status = 500;
        throw error;
      }
      const completedSession = await teachingSessionRepository.completeFinalizationStep(
        input.sessionId,
        claim.operationId,
        claim.leaseOwner,
        'complete_task'
        , {
          taskCompletion: {
            status: 'completed',
            alreadyCompleted: completion.alreadyCompleted === true
          }
        }
      );
      await this.applyWarmupExtractionGuarded(completedSession, input.endReason);
      return this.completedResponse(completedSession, claim.operationId, {
        status: 'completed',
        alreadyCompleted: completion.alreadyCompleted === true
      });
    } catch (error) {
      const info = classifyFinalizationError(error);
      try {
        await teachingSessionRepository.failFinalization(
          input.sessionId,
          claim.operationId,
          claim.leaseOwner,
          'complete_task',
          info.code === 'FINALIZATION_PERSISTENCE_FAILED' ? 'TASK_COMPLETION_FAILED' : info.code,
          info.retryable
        );
      } catch (markError) {
        logger.error('[Finalization] 任务完成失败状态持久化失败', {
          sessionId: input.sessionId,
          operationId: claim.operationId,
          error: markError instanceof Error ? markError.message : String(markError)
        });
      }
      throw error;
    } finally {
      await leaseGuard.stop();
    }
  }

  async getStatus(sessionId: string, userId: string) {
    let session = await teachingSessionRepository.assertOwnership(sessionId, userId, { light: true });
    if (
      session.operationId
      && session.operationKind?.startsWith('finalize:')
      && (!session.operationLeaseExpiresAt || session.operationLeaseExpiresAt <= new Date())
    ) {
      await teachingSessionRepository.recoverExpiredFinalizations(1, sessionId, session.operationId);
      session = await teachingSessionRepository.assertOwnership(sessionId, userId, { light: true });
    }
    const state = finalizationState(session);
    const isProcessing = !!(
      session.operationId
      && session.operationKind?.startsWith('finalize:')
      && session.operationLeaseExpiresAt
      && session.operationLeaseExpiresAt > new Date()
    );
    return {
      operationId: state?.lastOperationId || null,
      status: isProcessing
        ? 'processing'
        : session.status === 'finalization_failed' || state?.taskCompletion === 'failed'
          ? 'failed'
          : session.status === 'completed' ? 'completed' : 'not_started',
      revision: session.revision,
      session: {
        id: session.id,
        status: session.status,
        mode: session.mode
      },
      finalization: state,
      wrapup: session.wrapup,
      advisory: session.advisory,
      projectionStatus: await this.resolveProjectionStatus(session)
    };
  }

  /**
   * 投影状态真实口径（2026-12-16）：旧实现把 completed 会话的 projectionStatus 恒写 'pending'，
   * 收束 10 分钟后 DB 里投影/证据已落库仍返回 pending。现在以该会话的完成事件是否已进入
   * learner_evidence（LearnerEvidenceProjector 与 learner_projections 同事务写入）为准；
   * 读取失败时保守回落 pending（不误报 completed，也不影响收束响应）。
   */
  private async resolveProjectionStatus(session: TeachingSessionRecord): Promise<FinalizationProjectionStatus> {
    if (session.status !== 'completed') return 'not_started';
    try {
      const projected = await prisma.learner_evidence.findFirst({
        where: { sessionId: session.id, evidenceType: { in: ['lesson:completed', 'task:completed'] } },
        select: { id: true }
      });
      return projected ? 'completed' : 'pending';
    } catch (error) {
      logger.warn('[SessionFinalization] 读取投影状态失败，按 pending 返回', { sessionId: session.id, error });
      return 'pending';
    }
  }

  private async completedResponse(
    session: TeachingSessionRecord,
    operationId: string,
    taskCompletion: { status: 'completed' | 'skipped'; alreadyCompleted: boolean }
  ) {
    return {
      operationId,
      status: 'completed' as const,
      revision: session.revision,
      session: {
        id: session.id,
        status: session.status,
        mode: session.mode
      },
      taskCompletion,
      wrapup: session.wrapup,
      // 课堂契约报告（2026-11-19）：结课浮层/反馈页直接展示「主线覆盖 + 独立证据 + 支线/停车区」，
      // 与引擎每回合写入的 lessonReport 同源，不另算一遍。
      lessonReport: parseSessionArtifacts(session.teachingState).lessonReport || null,
      advisory: session.advisory,
      reviewItems: [],
      projectionStatus: await this.resolveProjectionStatus(session),
      finalization: finalizationState(session)
    };
  }

  /**
   * 复习结果收束落库 + 入队（D3-07 抽公共实现）：
   * `complete_review` 正常路径与「收束失败自动重试成功」路径共用同一段。
   * - 复习课完成标记：前端以 reviewCompletion==='completed' 判定收束完成（否则永远走兜底文案）。
   *   判据同 #239：收束完成看状态机（status==='completed'），不看 wrapup——短复习课也可能是
   *   幽灵课（wrapup 留 NULL），若以此拦住标记，前端会一直判「未完成」而反复重试。
   * - 断链修复 P0-1/2 + 单一写入者（2026-09-17）：复习结果**只采集**，写入统一走 review:completed
   *   事件消费者（幂等/可重放）。入队前置（F2 收紧）：endSession 已真正成功（completed + wrapup），
   *   且非弃跑等非正常终态。
   */
  private async persistReviewCompletion(
    completedSession: TeachingSessionRecord,
    endReason: string | undefined,
  ): Promise<void> {
    if (completedSession.status === 'completed') {
      await teachingSessionRepository.markReviewCompleted(completedSession.id).catch((error: unknown) => {
        logger.warn('[finalize] 复习课完成标记写入失败（不影响收束）:', error);
      });
    }
    const reviewItems = await this.collectReviewOutcomes(completedSession);
    if (reviewItems.length > 0 && shouldEnqueueWarmupWriteback(completedSession, endReason)) {
      await enqueueReviewCompletedEvent(completedSession, reviewItems);
    }
  }

  /**
   * D3-07（2026-12-29）：收束失败由 `retryFailedFinalizations` 用 `end_only` 自动重试成功后，
   * 若会话是复习课（mode=review 或失败请求原本是 complete_review），补跑
   * markReviewCompleted + collectReviewOutcomes + enqueueReviewCompletedEvent。
   * 正常 complete_review 已走上面的分支；这里只服务自动重试成 end_only 的补偿路径。
   */
  async completeReviewAfterRetry(
    sessionId: string,
    userId: string,
    endReason?: string,
  ): Promise<boolean> {
    const session = await teachingSessionRepository.assertOwnership(sessionId, userId);
    if (session.status !== 'completed') return false;
    await this.persistReviewCompletion(session, endReason);
    return true;
  }

  /**
   * 复习课结果**采集**（不写库）：把看板中已推进（非 review/pending）的复习点映射为
   * `review:completed` 的事件项，返回给调用方发事件。
   *
   * 2026-09-17（审计 §4.2(1) / §5.2 P2「双写」）：此前这里同时做三件事——
   * `recordExtraction(fsrsGrade)` 写一次 FSRS、紧接着 `bumpReviewInterval(grade)` 又写一次，
   * 事件消费者读到的已是"应用过两次"的状态、再应用第三次 ⇒ 间隔被过度拉长、
   * `extractionCount` 重复自增。现在**只采集**：记忆引擎的唯一写入者是
   * `ReviewCompletedConsumer`（幂等 + 可重放）；误解干扰（活跃误解 → stability ×0.85）
   * 也随之下移到该消费者，避免两条路径分叉。
   */
  private async collectReviewOutcomes(session: TeachingSessionRecord): Promise<Array<{
    conceptKey: string;
    label: string | null;
    /**
     * 可选稳定身份键（#94 写入侧稳定键）：看板项从模型输出带回的 KC 局部序号。
     * 随事件 payload 到消费者，写入侧据此锚定概念身份；缺失回落文本名（现行为）。
     */
    kcId: string | null;
    status: string;
    progress: number;
    masteryScore: number;
    rating: 'again' | 'hard' | 'good' | 'easy';
  }>> {
    try {
      const points: unknown[] = Array.isArray(session.knowledgeState)
        ? session.knowledgeState
        : (() => {
            try {
              const parsed = typeof session.knowledgeState === 'string' ? JSON.parse(session.knowledgeState) : session.knowledgeState;
              return Array.isArray(parsed) ? parsed : [];
            } catch {
              return [];
            }
          })();
      const progressed = points.filter((entry): entry is {
        name: string;
        status: string;
        progress?: unknown;
        kcId?: unknown;
      } => {
        if (!entry || typeof entry !== 'object') return false;
        const p = entry as Record<string, unknown>;
        return typeof p.name === 'string'
          && typeof p.status === 'string'
          && p.status !== ''
          && p.status !== 'review'
          && p.status !== 'pending';
      });
      if (progressed.length === 0) return [];
      const items = progressed.map((p) => {
        const progress = Number(p.progress) || 0;
        const mappedStatus = p.status === 'mastered' || p.status === 'learning' || p.status === 'pending' || p.status === 'review'
          ? p.status
          : 'learning';
        const { masteryScore } = mapKnowledgeStatusToMastery(mappedStatus, progress);
        return {
          conceptKey: p.name,
          label: p.name,
          // #94：看板项若带稳定键就带上（原样透传，不做名字推断）；没有就是 null
          kcId: typeof p.kcId === 'string' && p.kcId.trim() ? p.kcId.trim() : null,
          status: p.status,
          progress,
          masteryScore,
          rating: (p.status === 'mastered'
            ? (progress >= 100 ? 'easy' : 'good')
            : 'hard') as 'again' | 'hard' | 'good' | 'easy',
        };
      });
      logger.info('[SessionFinalization] 复习结果已采集（由事件消费者写入记忆引擎）', {
        sessionId: session.id,
        userId: session.userId,
        itemCount: items.length,
      });
      return items;
    } catch (error) {
      logger.warn('[SessionFinalization] 复习结果采集失败（不影响收束）', {
        sessionId: session.id,
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  }

  /**
   * 课内温故回写（记忆层闭环）：把本堂课内温故的实测结果送进复习事件链
   * （实现见叶子模块 `warmup-writeback.ts`；与超时兜底共用同一实现）。
   */
  private async applyWarmupExtraction(session: TeachingSessionRecord): Promise<void> {
    return applyWarmupExtractionForSession(session);
  }

  /**
   * 入队侧收紧后的温故回写（F2）：只有 endSession 真正成功（completed + wrapup）且非弃跑等
   * 非正常终态时才回写。判定不通过 → 只留一条日志，不调用叶子模块（= 不入队 review:completed）。
   */
  private async applyWarmupExtractionGuarded(
    session: TeachingSessionRecord,
    endReason: string | undefined
  ): Promise<void> {
    if (!shouldEnqueueWarmupWriteback(session, endReason)) {
      logger.info('[SessionFinalization] 跳过温故回写（收束未真正成功或属非正常终态）', {
        sessionId: session.id,
        status: session.status,
        hasWrapup: !!session.wrapup,
        endReason: endReason ?? null,
      });
      return;
    }
    return this.applyWarmupExtraction(session);
  }
}

export const sessionFinalizationService = new SessionFinalizationService();
