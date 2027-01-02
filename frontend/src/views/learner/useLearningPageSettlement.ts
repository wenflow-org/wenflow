/**
 * 课堂页「结算 / 结束 / 重开 / 导航」域（`V2LearningPage.vue` 拆分第 4 块）。
 *
 * 结算是一条带门禁的长事务：先向前同步 revision，再 finalize（含关课 + 生成总结），
 * 成功才落 `completed` 与结课浮层数据；被服务端以收束门禁拒绝（409）时**不是故障**，
 * 转为页内常驻门禁提示，等用户补完再结算。结束（不计入完成）、重新开始、去反馈页
 * 都与结算共用同一套「中止在途流 → 等收尾 → 落库」的前置动作。
 */
import { computed } from 'vue';
import { aiTeachingAPI, type ExitTicket, type FinalizationResult } from '@/api/aiTeaching';
import { toast } from '@/utils/toast';
import { askConfirm } from '@/views/admin/useConfirm';
import { END_WITHOUT_FINISH_LABEL, buildFinishConfirmCopy, isEvidenceV2Report } from './closureGate';
import { applyMasteredNamesToKnowledgePoints } from './learningKp';
import type { AppRequestError, FinishAction, FinishOptions, LearningPageRuntime } from './learningPageRuntime';
import type { LearningPageStage } from './useLearningPageStage';
import type { LearningPageSession } from './useLearningPageSession';

/** 结算响应：`FinalizationResult` 之外，页面还读 exitTicket 做「最后一道题」状态收尾 */
type FinalizePayload = FinalizationResult & { exitTicket?: ExitTicket | null };

export function useLearningPageSettlement(
  rt: LearningPageRuntime,
  stage: LearningPageStage,
  page: LearningPageSession,
) {
  const {
    router,
    taskId,
    pathId,
    session,
    typing,
    actionBusy,
    finalizing,
    msgs,
    knowledgePoints,
    lessonReport,
    exitTicket,
    completed,
    settleBlock,
    finishAction,
    wrapupText,
    finishStats,
    lessonStartedAt,
    evaluationUrl,
    resumedNotice,
    openingSceneDone,
    assessTarget,
    confirmCheck,
    extensionMode,
    isReviewMode,
    input,
  } = rt;
  const {
    showSettleGate, pulseCheckpoint, displayMasteredCount,
    checkpoint, checkpointPassed, checkpointPending, finishMissingItems,
  } = stage;
  const {
    syncRevisionFromServer, startSettleProgress, onFinalizeProgress,
    scheduleEvaluationRedirect, cancelEvaluationRedirect, resetPeer, boot, sendDirect,
  } = page;

  /* ---------- 结束 ---------- */
  async function finish(
    action: FinishAction,
    opts: FinishOptions = {}
  ) {
    if (!session.value) return;
    // 本节已结算：不再静默返回（2026-11-03 教室 ⋯ 走查实锤：确认框照样弹、点了「完成并结算」后毫无变化）。
    // 入口侧已按 completed 收起，这里兜其余残留/程序化通道——把"没反应"换成一句说得清的反馈。
    if (completed.value) {
      toast.info('本节已结算，学习反馈里可以看到本次总结。');
      return;
    }
    finalizing.value = true;
    finishAction.value = action;
    try {
      startSettleProgress(action === 'end_only' ? 'end' : 'complete', opts.enterEvaluation === true);
      // 结算前向前同步 revision：complete/end 的入口会先 abort 在途流式（不走 stopGeneration），
      // 同步兜住这条路径的陈旧 revision——finalize 无 STALE 自愈，409 后只能整单失败
      await syncRevisionFromServer();
      const r = await aiTeachingAPI.finalizeSessionReliably(session.value.sessionId, {
        action,
        revision: session.value.revision,
        // 三种 action 的收尾原因统一为 manual-end（task-completed 由后端 task 完成事件单独判定）
        reason: 'manual-end',
        // 学员在门禁卡上明确点了「仍然完成结算」：只放行末问，未答小测仍由服务端硬拦
        ...(opts.confirmOpenQuestion ? { confirmOpenQuestion: true } : {})
      }, onFinalizeProgress) as unknown as FinalizePayload;
      completed.value = true;
      if (r.lessonReport) lessonReport.value = r.lessonReport;
      if (r.exitTicket !== undefined) exitTicket.value = r.exitTicket;
      // 结算成功：此前若残留门禁提示（例如上一轮 409 后用户已补答），一并收掉
      settleBlock.value = null;
      const wrapup = r.wrapup;
      /* 2026-12-22 R19：结算成功后把 wrapup.progress 已确认掌握的点同步回本地知识看板。
         完成弹窗读的就是这里的 displayMasteredCount / knowledgePoints；结算前快照若落后于
         最终 knowledgeState，会出现弹窗与反馈页（读最终看板）两个掌握数。只升不降，不改评分。 */
      const masteredFromWrapup = [
        ...(Array.isArray(wrapup?.progress?.newlyMastered) ? wrapup!.progress!.newlyMastered : []),
        ...(Array.isArray(wrapup?.progress?.unchangedMastered) ? wrapup!.progress!.unchangedMastered : []),
      ];
      if (masteredFromWrapup.length) {
        knowledgePoints.value = applyMasteredNamesToKnowledgePoints(knowledgePoints.value, masteredFromWrapup) as typeof knowledgePoints.value;
      }
      // 收尾寄语兜底链：topicSummary → learningEvaluation → practiceAdvice → knowledgeSummary，
      // 最后才落「这次学习已经记录。」（避免 wrapup 缺字段时干巴巴收尾）
      wrapupText.value =
        wrapup?.summary?.topicSummary ||
        wrapup?.summary?.learningEvaluation ||
        wrapup?.summary?.practiceAdvice ||
        wrapup?.summary?.knowledgeSummary ||
        (knowledgePoints.value.length
          ? `本次课堂已记录：掌握 ${displayMasteredCount.value}/${knowledgePoints.value.length} 个知识点。详细总结可在学习反馈中查看。`
          : '本次课堂已记录，详细总结可在学习反馈中查看。');
      const stats: Array<{ label: string; value: string | number }> = [];
      if (wrapup?.progress?.newlyMastered?.length) stats.push({ label: '新掌握知识点', value: wrapup.progress.newlyMastered.length });
      /* 时长以平台记账（wrapup.duration，扣暂停、封顶 idle）为准；evaluation.duration 是模型
         评估里的自报值，实测同一节课结课卡「1 分钟」、反馈页「54 分钟」，两个口径打架。
         模型值只在平台值缺失时兜底。 */
      const durationMinutes = wrapup?.duration ?? wrapup?.evaluation?.duration;
      if (durationMinutes) stats.push({ label: '分钟', value: Math.round(durationMinutes) });
      if (wrapup?.evaluation?.messageCount) stats.push({ label: '次对话', value: wrapup.evaluation.messageCount });
      // 总结退化/缺失时仍给可用信息：本次停留时长、发言轮次、当前知识点掌握度
      if (!stats.length) {
        const minutes = Math.max(1, Math.round((Date.now() - lessonStartedAt.value) / 60000));
        stats.push({ label: '分钟', value: minutes });
        const userTurns = msgs.value.filter((m) => m.role === 'user').length;
        if (userTurns) stats.push({ label: '轮对话', value: userTurns });
        if (knowledgePoints.value.length) stats.push({ label: '知识点', value: `${displayMasteredCount.value}/${knowledgePoints.value.length}` });
      }
      finishStats.value = stats;
      evaluationUrl.value = `/learn/${taskId.value}/evaluation/${session.value.sessionId}${pathId.value ? `?pathId=${encodeURIComponent(pathId.value)}` : ''}`;
      // 只有用户主动「完成/结束」才自动进反馈；模型判定完课的收尾别把用户从最后一条讲解上拽走
      if (opts.enterEvaluation) scheduleEvaluationRedirect();
    } catch (e) {
      // 收束门禁 409（#51 P-25）：不是故障，是「课还没到能结的状态」——检查点未答 /
      // 老师末问未回应 / 末次检查未过。此时重试结算必然再 409，引导进反馈页也只会看到
      // 「课堂还在进行中」（#115 稳定复现的死胡同）。给出后端原因原文，让用户先回应再结算；
      // 该提示常驻到条件解除，避免 4s toast 一闪而过、用户误以为结算没反应。
      const err = e as AppRequestError;
      const errorPayload = err?.response?.data?.error;
      const gateCode = String(
        (typeof errorPayload === 'string' ? errorPayload : errorPayload?.code) || err?.code || ''
      );
      const gateMessage = typeof errorPayload === 'string' ? '' : errorPayload?.message;
      if (gateCode === 'FINALIZATION_PENDING_CHECKPOINT' || gateCode === 'FINALIZATION_OPEN_QUESTION' || gateCode === 'FINALIZATION_LAST_CHECKPOINT_FAILED' || gateCode === 'LESSON_CONTRACT_NOT_MET') {
        // server=true：这是服务端的拒绝，常驻提示不能被本地检查点收卡（见 watch(checkpoint)）顺手清掉
        showSettleGate(gateCode, gateMessage || err?.message || '', true);
        return;
      }
      // 结算失败不冒充完成：保留重试入口，用户仍可去学习反馈页查看
      const msg = err?.message || gateMessage || '结算失败';
      toast.error(`课堂结算未完成：${msg}`);
      evaluationUrl.value = `/learn/${taskId.value}/evaluation/${session.value.sessionId}${pathId.value ? `?pathId=${encodeURIComponent(pathId.value)}` : ''}`;
      // 会话可能已收束但轮询异常：提供进入反馈页的途径（完成浮层不弹，直接弹全局确认引导，
      // 不再用 setTimeout（此前 timer 未在卸载清理，路由离开后弹窗会出现在下一个页面上））
      if (session.value) {
        const reason = msg.replace(/[。.]+$/, '');
        const retryTarget = finishAction.value === 'end_only' ? '「提前结束」' : '「完成本节」';
        const go = await askConfirm({
          title: '结算未完成',
          message: `本次课堂尚未完成结算：${reason}。关闭后可再次点击${retryTarget}重试，或直接查看学习反馈（反馈可能仍在生成中）。`,
          confirmText: '查看学习反馈',
          cancelText: '关闭',
          danger: false,
        });
        if (go && evaluationUrl.value) router.push(evaluationUrl.value);
      }
    } finally {
      // 成功/失败/门禁三条路都收浮层：成功由 completed 接管，失败回对话态解锁发送
      finalizing.value = false;
    }
  }

  // 后绑定出口：回合域（完课信号）与阶段域（收束卡接受、检查点回调）都经 `links.finish` 调它
  rt.links.finish = finish;
  rt.links.continuePractice = continuePractice;

  /** 2026-12-22：契约缺口卡的「继续练习」不再只 focus——按缺口 KC 发一条真实练习请求，让老师再开一轮；
      先无条件 resumeSession（后端对 active 会话是 no-op，只返回当前 revision；paused 才真正恢复），避免 send 打在暂停态。 */
  async function continuePractice() {
    if (typing.value || actionBusy.value || finalizing.value) return;
    settleBlock.value = null;
    /* 2026-12-23 用户走查：门禁上的「继续练习 / 继续学习」会替学员直接发出
       「我还想继续练「…」这个点，请针对它再给我一道题。」——学员没按发送，对话里
       却多了一条自己没写过的发言。有草稿时更糟：草稿还留在输入框，人却已经被推到
       下一轮。改成：输入框有内容就把焦点交回输入区，让学员自己决定发不发；
       只有空输入框才自动开一轮（此时「继续练习」本来就是唯一意图）。 */
    if (input.value.trim()) {
      document.querySelector<HTMLTextAreaElement>('.composer__textarea')?.focus();
      toast.info('输入框里还有没发的内容；想让我针对缺口出题，清空后点「继续练习」。');
      return;
    }
    const gaps = Array.from(new Set([
      ...(rt.lessonPhase.value?.gapKcs || []),
      ...((lessonReport.value?.missingKcs) || []),
    ].map((name) => String(name || '').trim()).filter(Boolean)));
    const prompt = gaps.length
      ? `我还想继续练「${gaps.join('」「')}」这个点，请针对它再给我一道题。`
      : '我还想继续练本节还没掌握的地方，请再给我一道题。';
    const sid = session.value?.sessionId;
    if (sid) {
      try {
        const rev = await aiTeachingAPI.resumeSession(sid, session.value!.revision);
        if (typeof rev === 'number') session.value!.revision = rev;
      } catch { /* 恢复失败则交给发送链路报错 */ }
    }
    await sendDirect(prompt);
  }

  /** 门禁卡上的「仍然完成结算」：学员明确确认末问未答也结算（见 SETTLE_GATE_COPY） */
  function settleAnyway() {
    settleBlock.value = null;
    void completeAndSettle({ confirmOpenQuestion: true });
  }

  /** 完成并结算（拍板 2026-08-21 方案 B 主路径）：计入任务/里程碑/路径完成进度 */
  async function completeAndSettle(opts: { confirmOpenQuestion?: boolean } = {}) {
    // 延伸课不结算任务（服务端也会 409）；入口在延伸模式下已隐藏，这里防程序化调用
    if (extensionMode.value) return;
    if (actionBusy.value) return;
    // 前端已知还有未作答小测：直接亮页内门禁并定位到小测，不再让用户先走一遍「确认→被拒」的假动作
    if (checkpoint.value && !checkpointPassed.value) {
      showSettleGate('FINALIZATION_PENDING_CHECKPOINT', '还有一道题没有作答，先完成这道题再结束课堂');
      pulseCheckpoint();
      return;
    }

    // 2026-12-22 用户评审后的硬门：契约未达成时不再弹「仍然完成并结算」——先回页内门禁，
    // 列出真实缺口并引导继续练习；end_only 仍可随时退出（不计完成）。
    // evidence-v2 例外：独立证据由课后 judge 生成，课内 met=false 不是缺口（后端 gate enforced=false）。
    const evidenceV2 = isEvidenceV2Report(lessonReport.value);
    if (lessonReport.value && lessonReport.value.met === false && !evidenceV2) {
      const items = finishMissingItems.value;
      showSettleGate('LESSON_CONTRACT_NOT_MET', items.length ? `还有 ${items.join('；')}，先继续练习再完成本节。` : '还有核心学习目标没有达成，先继续练习再完成本节。');
      return;
    }
    /* 完成确认：有缺口（met=false / 缺少练习）时如实列出缺口并说明会写进报告，
       不再用「先核验再计入」这种并不存在的核验动作误导学员；无缺口时才是普通确认。
       2026-12-21 用户截图反馈：「这个拦截没什么用，直接就进入结算了」。 */
    const copy = buildFinishConfirmCopy({
      missingItems: evidenceV2 ? [] : finishMissingItems.value,
      contractMet: evidenceV2 ? true : lessonReport.value?.met,
    });
    const ok = await askConfirm({ ...copy, danger: false });
    if (!ok) return;
    actionBusy.value = true;
    try {
      // 流式回复或检查点判定 in-flight：先中止在途请求并等待收尾，避免「完成浮层已弹但会话实际未结束」的假完成
      if (typing.value || checkpointPending.value) {
        rt.streamAbort?.abort();
        rt.streamAbort = null;
        for (let i = 0; i < 20 && (typing.value || checkpointPending.value); i++) {
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      }
      await finish('complete_task', { enterEvaluation: true, confirmOpenQuestion: opts.confirmOpenQuestion });
    } finally {
      actionBusy.value = false;
    }
  }

  /** 已结算后 ⋯ 菜单的唯一动作：去看本次学习反馈（2026-11-03；取代原来的说明文字，见模板注释） */
  function goToFeedback() {
    const sid = session.value?.sessionId;
    if (!sid) return;
    const url = evaluationUrl.value
      || `/learn/${taskId.value}/evaluation/${sid}${pathId.value ? `?pathId=${encodeURIComponent(pathId.value)}` : ''}`;
    // replace 而非 push：本节已是终态，回退不该再回到这间教室（与结算后的自动跳转同口径）
    router.replace(url);
  }

  async function endSession() {
    if (actionBusy.value) return;
    // 复习/延伸课借用主任务 taskId，end_only 不会复位主任务；不能对它们承诺“任务回到未开始”。
    const taskNote = extensionMode.value || isReviewMode.value ? '主任务状态不受影响' : '结束后任务回到「未开始」';
    const ok = await askConfirm({
      title: END_WITHOUT_FINISH_LABEL,
      message: `不计入完成；${taskNote}，之后可以重新学习。本次对话和学习总结会保留。`,
      confirmText: '结束学习',
      danger: false,
    });
    if (!ok) return;
    actionBusy.value = true;
    try {
      // 流式回复或检查点判定 in-flight：先中止在途请求并等待收尾，避免「完成浮层已弹但会话实际未结束」的假完成
      if (typing.value || checkpointPending.value) {
        rt.streamAbort?.abort();
        rt.streamAbort = null;
        for (let i = 0; i < 20 && (typing.value || checkpointPending.value); i++) {
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      }
      // 结束学习（不计入完成）也进总结浮层并给出反馈入口：2026-12-14 E2E 走查发现
      // end_only 结算成功后停在教室、没有任何跳转，用户不知道反馈已生成。
      // 与「完成」一致走 6 秒倒计时自动进反馈，浮层保留「留在此页」可取消。
      await finish('end_only', { enterEvaluation: true });
    } finally {
      actionBusy.value = false;
    }
  }

  async function pauseAndLeave() {
    if (session.value) {
      try {
        const rev = await aiTeachingAPI.pauseSession(session.value.sessionId, 'manual', session.value.revision);
        if (typeof rev === 'number' && session.value) session.value.revision = rev;
      } catch { /* ignore */ }
    }
    goBack();
  }

  async function restart() {
    resumedNotice.value = false;
    openingSceneDone.value = true;
    assessTarget.value = null;
    confirmCheck.value = null;
    if (actionBusy.value) return;
    if (!session.value) return;
    const ok = await askConfirm({
      title: '重新开始',
      message: '重新开始将清空当前学习进度与消息记录，此操作不可恢复。',
      confirmText: '重新开始',
      danger: true,
    });
    if (!ok) return;
    actionBusy.value = true;
    try {
      // 流式生成或检查点判定 in-flight：先中止并等它收尾再 reset（与 complete/end 同一套等待循环）。
      // 检查点提交 settle 时会把 revision 回写 session（useCheckpointFlow.ts）——不等它就 reset+boot，
      // 旧提交的收尾代码会把旧会话的 revision 写到新开课的 session 上，后续请求必 409 STALE
      rt.streamAbort?.abort();
      rt.streamAbort = null;
      for (let i = 0; i < 20 && (typing.value || checkpointPending.value); i++) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      const rev = await aiTeachingAPI.resetSession(session.value.sessionId, session.value.revision);
      session.value.revision = typeof rev === 'number' ? rev : session.value.revision + 1;
      msgs.value = [];
      checkpoint.value = null;
      checkpointPending.value = false;
      completed.value = false;
      finalizing.value = false;
      // 伴学窗同步重置（B7：上一会话内容不残留到新开课）
      resetPeer();
      await boot();
    } catch (e) {
      const err = e as AppRequestError;
      const errorPayload = err?.response?.data?.error;
      toast.error(
        err?.message
        || (typeof errorPayload === 'string' ? errorPayload : errorPayload?.message)
        || '重新开始失败，请稍后重试'
      );
    } finally {
      actionBusy.value = false;
    }
  }

  /* 完课入口的位置（2026-10-06 用户指令「把完成本课放在这里，不合适吧」）：
     原先在快捷回复之后、composer 之前常驻一颗整宽「完成本课」（原型 #wfFinishLesson 带来的），
     它压在输入流上方、与当前任务（上课）相逆 —— P2-28（2026-10-04 评审）当时已指出
     「主 CTA 与当前任务相逆、压在输入流上方易误触」，但只降了材质（lesson-cta--damped）没动位置。
     2026-10-06 先挪进 ⋯ 菜单；2026-11-06 走查又把菜单里那条撤了 —— 顶栏「完成本节」与它同 handler
     （completeAndSettle），菜单那条属重复入口且双行撑高菜单。完课入口最终只保留顶栏一处。
     2026-11-20：入口改为「可完课才出现」（见 canCompleteLesson），不再在 0/4 时提前摆出。 */
  /** 顶栏「完成本节」的 title 副文：入口只在可完课时出现，不再提示「未掌握也可完成」 */
  const finishHint = computed(() => '计入进度 · 生成本次学习总结');

  /* ---------- 导航 ---------- */
  function goBack() {
    cancelEvaluationRedirect();
    if (pathId.value) router.push(`/learning-path/${pathId.value}`);
    else router.push('/learning-paths');
  }
  function goEvaluation() {
    cancelEvaluationRedirect();
    if (evaluationUrl.value) router.push(evaluationUrl.value);
  }

  return {
    finish, settleAnyway, continuePractice, completeAndSettle, goToFeedback, endSession, pauseAndLeave, restart,
    finishHint, goBack, goEvaluation,
    /** 收束卡接受时结算：模板不直接调用，供主文件把「接受 → finish」串在同一处 */
  };
}

export type LearningPageSettlement = ReturnType<typeof useLearningPageSettlement>;
