import { commitTeachingTurn } from './teaching-turn-engine.commit';
import { assembleTurnContext, resolveTurnPhaseAndContract } from './teaching-turn-engine.context';
import { invokeTeachingSkill } from './teaching-turn-engine.invocation';
import { evaluateTurnPostSkill } from './teaching-turn-engine.evaluation';
/**
 * 教学回合引擎（架构审计 §5 行动 #2：AITeachingCoordinator 按领域拆分）
 *
 * 职责：开场生成（generateOpening：模式决策 + LLM + 确定性兜底 + 超时护栏）与
 * 学生消息处理主回路（processStudentMessage：输入围栏 → 教学回合 LLM → 阶段推进 →
 * 检查点出题/判分挂载 → 知识增量与暖场合并 → 状态与事件落库）。
 * 两函数不触及 orchestrator 实例状态（纯数据进出 + 仓储/服务协作），按普通函数迁出；
 * facade 保留同名委托，行为与拆分前逐一等价。
 *
 * Phase 3.2.2：主回路按阶段拆到独立模块（context/invocation/evaluation/commit），
 * 本文件只保留入口编排与租约生命周期，阶段内的数据流经强类型回合上下文显式传递。
 */
import { TeachingOperationLeaseGuard } from './TeachingOperationLeaseGuard';
import { teachingSessionRepository } from './TeachingSessionRepository';
import type { ProcessStudentMessageOptions } from './AITeachingCoordinator';
import { requireTeachingRevision } from './teaching-turn-shared';
import { assertLearnerTurnInput } from './teaching-turn-preparation';
import type {
  DeferredEvidenceEntry,
  TeachingTurnProcessResult,
} from './teaching-turn-engine.types';

export { generateOpening, appendExitTicketToReply, ensureCheckpointQuestionVisible, stripLearnerNarrationOpening, resolveCompletionScope, computeLearnerShortAckStreak, hasUnverifiablePriorClaim, COMPLETION_SCOPE_OUT_MIN_TURNS } from './teaching-turn-preparation';
export async function processStudentMessage(
  sessionId: string,
  message: string,
  options: ProcessStudentMessageOptions = {},
): Promise<TeachingTurnProcessResult> {
  const hasLearnerImages = assertLearnerTurnInput(options, message);

  const operationClaim = options.operationClaim || await teachingSessionRepository.claimOperation(
    sessionId,
    options.checkpointId ? `checkpoint:${options.checkpointId}` : 'message',
    ['active', 'timeout'],
    requireTeachingRevision(options.expectedRevision)
  );
  // P2：回合期间心跳续租。操作租约已缩短到 2 分钟，教学回合可能含多次 LLM 调用跑几分钟，
  // 不续租会被并发请求误判为陈旧而抢占（进程崩溃则无人续租，最多 2 分钟自动释放）。
  const operationLeaseGuard = new TeachingOperationLeaseGuard(sessionId, operationClaim.operationId);
  operationLeaseGuard.start();
  let committed = false;
  /**
   * #173-1①：回合证据写入延后到 `commitTurnState` 成功之后执行。
   *
   * 此前三处证据写（checkpoint:result / anchor:result / checkpoint:attempt）都在提交**之前**，
   * 而它们各自 best-effort 吞错 ⇒ 提交失败回滚后「证据在、状态不在」：证据表里记了一次作答，
   * 教学状态却退回作答前（重试会再记一次，成功率分母与校准样本双双失真）。
   * 口径对齐同文件 `recordMisconceptions`（提交成功后写、失败只 warn）：接受「提交后崩溃丢证据」，
   * 比留下无法对账的孤儿证据更可控。
   */
  const deferredEvidence: DeferredEvidenceEntry[] = [];

  try {
    // 阶段 1：输入围栏后的上下文装配（会话/契约/终检/温故/补充槽/知识冻结/意图判定起跑）。
    const assembledCtx = await assembleTurnContext({
      sessionId,
      message,
      options,
      hasLearnerImages,
      operationClaim,
      deferredEvidence,
    });
    // 阶段 2：板书准备与阶段/契约决策（阶段视图、学生链接、锚题、续讲事件、假设推演态）。
    const phaseCtx = await resolveTurnPhaseAndContract(assembledCtx);
    // 阶段 3：教学回合输入装配 + 主 LLM 调用 + 补充材料同轮同步复调。
    const invokedCtx = await invokeTeachingSkill(phaseCtx);
    // 阶段 4：回复护栏、判分评估、伴学、阶段推进、可见回复与配图管线。
    const evaluatedCtx = await evaluateTurnPostSkill(invokedCtx);

    const commitOut = await commitTeachingTurn({
      ...evaluatedCtx,
      ...evaluatedCtx.evaluation,
    });
    committed = commitOut.committed;
    return commitOut.result;
  } finally {
    operationLeaseGuard.stop();
    if (!committed) {
      await teachingSessionRepository.releaseOperation(sessionId, operationClaim.operationId);
    }
  }
}
