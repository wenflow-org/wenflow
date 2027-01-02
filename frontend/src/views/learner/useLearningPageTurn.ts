/**
 * 课堂页「回合应用 + 消息操作 + 停止生成」域（`V2LearningPage.vue` 拆分第 3 块）。
 *
 * 一轮教学回合的完整返回在这里落成界面：AI 气泡定型（含卡点 chip）、伴学触发、知识看板、
 * 确认动作组、检查点、契约/报告/阶段/板书、以及完课信号 → 收束卡。
 * 发送链路（`useTeachingSession`）与恢复续讲（session 域）共用这一个应用函数，
 * 保证「发消息」与「接着讲」两条通道的长尾行为逐项一致。
 *
 * 结算（`finish`）属于晚期模块：这里只经 `links.finish` 调用，不 import 结算模块。
 */
import { computed } from 'vue';
import { aiTeachingAPI } from '@/api/aiTeaching';
import { useMessageActions } from './useMessageActions';
import { nowTime } from './learningChat';
import type { LearningPageRuntime, TurnBubble, TurnPayload } from './learningPageRuntime';
import type { LearningPageStage } from './useLearningPageStage';
import type { LearningPageSession } from './useLearningPageSession';

/* 空响应占位文案单源（同一句在两条分支复用，同文件复读由 R6 治理） */
const EMPTY_REPLY_TEXT = '（本轮没有收到回复，你可以换个说法再试一次。）';

export function useLearningPageTurn(
  rt: LearningPageRuntime,
  stage: LearningPageStage,
  page: LearningPageSession,
) {
  const { links } = rt;
  const {
    session,
    typing,
    msgs,
    completed,
    knowledgePoints,
    lessonContract,
    lessonReport,
    lessonPhase,
    hypotheticalActive,
    exitTicket,
    branchInfo,
    lastTaughtPoint,
    assessTarget,
    confirmCheck,
    closureProposal,
    closureDeclinedRevision,
    extensionMode,
    isReviewMode,
  } = rt;
  const {
    pushMsg, scrollDown, mergeLessonPhase, boardPayloadToFigure, currentBoardState,
    checkpoint, checkpointFeedback, selectedOptions, answerText, checkpointSubmitting,
  } = stage;
  const {
    doSend, requestStop, syncRevisionFromServer, streamingBubbleIndex,
  } = page;

  /** 最后一条 AI 消息的下标：「再回答一次」入口只对它开放——追加语义下保留旧答案，
   *  只把对应问题作为新一轮发送；历史中段的消息不开放（避免新回答接到错误位置） */
  const lastAiIndex = computed(() => {
    for (let i = msgs.value.length - 1; i >= 0; i--) {
      if (msgs.value[i].role === 'ai') return i;
    }
    return -1;
  });

  const {
    hoveredMsgId, onBubbleEnter, onBubbleLeave, copyMessage, sendMessageFeedback,
    editingMsgId, editingText, canEditMessage, startEdit, cancelEdit, saveEdit, regenerateMessage
  } = useMessageActions({ msgs, typing, completed, session, doSend })

  function stopGeneration() {
    requestStop();
    const hadActive = !!rt.streamAbort;
    /* 半截气泡打标（2026-12-05 课堂走查 P0）：学生点「停止」时流里已经写出了一段，
       这段回复是人为截断的。标成 incomplete 之后，「从这继续」才会走「原地覆盖重生成」
       而不是把它当成老师说完的话、在后面再叠一条。 */
    let gotText = false;
    if (streamingBubbleIndex.value >= 0) {
      const m = msgs.value[streamingBubbleIndex.value];
      if (m?.role === 'ai' && String(m.text || '').trim()) {
        m.incomplete = true;
        gotText = true;
      }
    }
    rt.streamAbort?.abort();
    rt.streamAbort = null;
    // 没有在途请求但 UI 仍卡在「停止生成」（历史挂起态）：直接复位，否则用户只能刷新
    if (!hadActive && typing.value) {
      streamingBubbleIndex.value = -1;
      typing.value = false;
    }
    /* 一个字都没等到就停止：此前聊天流只剩一条用户消息，既没有失败提示、也没有重试入口，
       用户只能改口重打。补一条可重试的失败气泡，与真正的失败分支同一套恢复方式。 */
    if (hadActive && typing.value && !gotText) {
      pushMsg({ role: 'ai', text: '已停止生成', time: nowTime(), failed: true });
    }
    // 中止后立即向前同步：用户「停止 → 完成并结算」是常见路径，不等下一步才补
    void syncRevisionFromServer();
  }

  let hypotheticalRefreshTimers: Array<ReturnType<typeof setTimeout>> = [];
  /**
   * 假设态是回合后异步判定的：本轮响应里还没有（T2 命中、T3 才随载荷带）。
   * 回合结束后补两次短延迟拉取，只读 state.activeHypothetical；失败静默、不打断课堂。
   */
  function scheduleHypotheticalRefresh() {
    hypotheticalRefreshTimers.forEach((timer) => clearTimeout(timer));
    hypotheticalRefreshTimers = [];
    const sessionId = session.value?.sessionId;
    if (!sessionId) return;
    const check = async () => {
      try {
        const detail = await aiTeachingAPI.getSessionDetail(sessionId);
        /* 只认确定性布尔值：/detail 的 teachingState 里是 { active } 而不是回合载荷的平铺字段 */
        const state = detail?.state as { activeHypothetical?: { active?: boolean } } | undefined;
        const active = state?.activeHypothetical?.active;
        if (typeof active === 'boolean') hypotheticalActive.value = active;
      } catch {
        /* 概率性状态条：失败保持当前值 */
      }
    };
    hypotheticalRefreshTimers = [2500, 9000].map((delay) => setTimeout(() => { void check(); }, delay));
  }
  links.scheduleHypotheticalRefresh = scheduleHypotheticalRefresh;

  /**
   * 应用一轮教学回合的完整返回（AI 气泡定型 + 卡点 chip + 伴学 + 知识看板 + 确认动作组 + 检查点 + 收束）。
   * doSend 与 continueFromScene（恢复续讲）共用，保证两条通道行为一致。
   */
  async function applyTurnResult(r: TurnPayload, aiMsg?: TurnBubble | undefined) {  // 导师回复（附带本轮捕获到的卡点，作为气泡下方的依据 chip）
    // 口径（2026-11-01 走查修复）：只有**有原话证据**的卡点才上 chip。`confusionPoints` 是软通道，
    // 模型可自由给出且无证据要求（实测 51.9% 的回合都有，chip 出现在 32.7% 的回合）——学生会觉得
    // 老师每句话都在「挖卡点」。`confusionEvidenced` 由后端按硬通道（misconceptions 的 evidence
    // 能逐字定位到学生原话）算出；软通道数据仍随 analysis 下发，供遥测与复盘，只是不进 chip。
    const confusion = r.analysis?.confusionEvidenced === true && Array.isArray(r.analysis?.confusionPoints)
      ? r.analysis.confusionPoints.map((p: unknown) => String(p || '').trim()).filter(Boolean).slice(0, 2)
      : [];
    if (aiMsg?.role === 'ai') {
      aiMsg.text = r.aiResponse || aiMsg.text;
      aiMsg.confusion = confusion;
      if (Array.isArray(r.images) && r.images.length) aiMsg.images = r.images;
      if (Array.isArray(r.diagrams) && r.diagrams.length) aiMsg.diagrams = r.diagrams;
      if (Array.isArray(r.figures) && r.figures.length) aiMsg.figures = r.figures;
      // 教师补充材料卡片（批次 E）：承诺的"下轮补充"在本轮送达
      if (r.supplementaryMaterial?.materialId) aiMsg.supplement = r.supplementaryMaterial;
    } else if (r.aiResponse) {
      pushMsg({ role: 'ai', text: r.aiResponse, time: nowTime(), confusion, ...(Array.isArray(r.images) && r.images.length ? { images: r.images } : {}), ...(Array.isArray(r.diagrams) && r.diagrams.length ? { diagrams: r.diagrams } : {}), ...(Array.isArray(r.figures) && r.figures.length ? { figures: r.figures } : {}), ...(r.supplementaryMaterial ? { supplement: r.supplementaryMaterial } : {}) });
    }
    // 兜底：AI 全程未返回任何内容（空响应）时给占位气泡，避免本轮「无声消失」
    if (!r.aiResponse && (!aiMsg || !aiMsg.text.trim())) {
      if (aiMsg?.role === 'ai') {
        aiMsg.text = EMPTY_REPLY_TEXT;
      } else {
        pushMsg({ role: 'ai', text: EMPTY_REPLY_TEXT, time: nowTime() });
      }
    }
    // 伴学触发：进独立浮动窗，不占主对话区（平台蓝，和课堂主按钮同色系）。
    // 频控：冷却期（60s）内或用户手动收起过 → 仅累计未读红点，不强制展开，避免打扰循环
    if (r.peerTriggered && r.peerMessage) {
      links.pushPeerItem({
        role: 'peer',
        text: String(r.peerMessage),
        time: nowTime(),
        strategy: r.peerStrategy || null,
        followUps: Array.isArray(r.peerFollowUpQuestions)
          ? r.peerFollowUpQuestions.filter((q) => typeof q === 'string' && q.trim()).slice(0, 3)
          : [],
      });
      links.openPeerByTrigger();
    }
    if (Array.isArray(r.knowledgePoints) && r.knowledgePoints.length) {
      knowledgePoints.value = r.knowledgePoints;
      if (r.knowledgePoint) lastTaughtPoint.value = String(r.knowledgePoint);
      // AI 本轮讲完后：若指向某个当前点且没有客观 checkpoint，则在该点形成待确认边界
      assessTarget.value = !r.checkpoint && r.knowledgePoint
        ? { name: String(r.knowledgePoint) }
        : null;
      // 动态确认动作组（teaching-turn 输出）优先；未输出则回退固定文案
      const cc = r.confirmCheck;
      confirmCheck.value = (cc && Array.isArray(cc.actions) && cc.actions.length === 2)
        ? {
            prompt: String(cc.prompt || '').trim(),
            actions: cc.actions
              .filter((a) => a && typeof a.label === 'string' && typeof a.message === 'string')
              .map((a) => ({ label: a.label, message: a.message })),
          }
        : null;
    } else {
      assessTarget.value = null;
      confirmCheck.value = null;
    }
    // 完课回合不落检查点：服务端已终态化（提交必 409），卡片只会成为面板后的死入口
    if (r.checkpoint && !r.isCompletion) {
      checkpoint.value = r.checkpoint;
      checkpointFeedback.value = '';
      selectedOptions.value = [];
      answerText.value = '';
      checkpointSubmitting.value = false;
      assessTarget.value = null; // 有客观验证题，不再弹快选确认
      confirmCheck.value = null;
    } else {
      // 服务端本轮没有下发 checkpoint（作废 / 已消费 / 完课回合）：把本地旧卡收起来。
      // 入户实证：模型在正文宣布弃题、话题已推进，但单槽 pendingCheckpoint 让旧卡在屏幕上
      // 继续可点约 65 分钟；服务端撤销后本轮 checkpoint 为 null，这里必须同步收卡，
      // 否则学生点提交只会拿到「理解检查不存在或已处理」。
      checkpoint.value = null;
    }
    // 课堂契约/支线（2026-11-19）：契约稳定；报告与支线每回合更新，契约卡实时显示覆盖度
    if (r.lessonContract) lessonContract.value = r.lessonContract;
    if (r.lessonReport) lessonReport.value = r.lessonReport;
    if (typeof r.activeHypothetical === 'boolean') hypotheticalActive.value = r.activeHypothetical;
    // 假设态由回合后异步判定，本轮响应里还没有（T2 命中、T3 才随载荷带）；补两次短延迟拉取。
    scheduleHypotheticalRefresh();
    if (r.exitTicket !== undefined) exitTicket.value = r.exitTicket;
    if (r.branch) branchInfo.value = r.branch;
    if (r.lessonPhase !== undefined) lessonPhase.value = mergeLessonPhase(r.lessonPhase);
    if (r.board !== undefined) currentBoardState.value = boardPayloadToFigure(r.board);
    if (r.isCompletion) {
      // 延伸课不自动结算（#124）：服务端延伸会话已抑制完成信号，这里再兜一层旧载荷——
      // 延伸段由学习者主动「结束学习」（end_only）收尾。
      if (!extensionMode.value) {
        // 2026-12-10：完成信号 → 结构化收束卡，学员接受才结算。
        const proposal = r.closureProposal || null;
        if (proposal) {
          if (proposal.revision !== closureDeclinedRevision.value) {
            closureProposal.value = proposal;
            void scrollDown();
          }
        } else {
          /* R19：自动收束（无结构化收束卡的旧载荷）里 finish() 会等完整结算链
             （关课 → wrapup 模型 → 任务结算，实测数十秒到数分钟）。此前在这里 await，
             把 doSend 的 finally（typing=false）一起拖住，全文已出完仍显示
             「本回合仍在生成…」直到结算结束/刷新。改为后台发起：回合立即收尾，
             结算进度浮层由 finalizing 接管；结果通知/错误仍由 finish 自己处理。 */
          void links.finish(isReviewMode.value ? 'complete_review' : 'complete_task');
        }
      }
    } else {
      closureProposal.value = null;
    }
  }
  links.applyTurnResult = applyTurnResult;

  return {
    lastAiIndex,
    hoveredMsgId, onBubbleEnter, onBubbleLeave, copyMessage, sendMessageFeedback,
    editingMsgId, editingText, canEditMessage, startEdit, cancelEdit, saveEdit, regenerateMessage,
    stopGeneration, scheduleHypotheticalRefresh, applyTurnResult,
  };
}

export type LearningPageTurn = ReturnType<typeof useLearningPageTurn>;
