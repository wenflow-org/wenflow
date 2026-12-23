/**
 * 课堂页「生命周期 / 离开清理」域（`V2LearningPage.vue` 拆分第 5 块）。
 *
 * 页面级事件与终态清理都在这里：Esc 语义（弹层优先、编辑态直返、菜单自管）、
 * 切标签页的 pause/resume 串行链、pagehide 的 sendBeacon 兜底、卸载时的中止与暂停、
 * 结算中的离开确认，以及切课（taskId 变化）时的重开。
 *
 * 这些动作要同时碰会话（boot / 对账 / 暂停）、回合（停止生成）与检查点（跳过 / 释放），
 * 因此放在装配链最后：前面几块的能力都以参数形式直接接收，无需 `links`。
 */
import { onBeforeUnmount, onMounted, watch } from 'vue';
import * as VueRouter from 'vue-router';
import { aiTeachingAPI } from '@/api/aiTeaching';
import { API_BASE_URL } from '@/utils/api';
import { toast } from '@/utils/toast';
import { askConfirm } from '@/views/admin/useConfirm';
import type { SessionStartPayload } from './learningPageRuntime';
import type { LearningPageRuntime } from './learningPageRuntime';
import type { LearningPageStage } from './useLearningPageStage';
import type { LearningPageSession } from './useLearningPageSession';
import type { LearningPageSettlement } from './useLearningPageSettlement';
import type { LearningPageTurn } from './useLearningPageTurn';
import { nowTime } from './learningChat';

export function useLearningPageLifecycle(
  rt: LearningPageRuntime,
  stage: LearningPageStage,
  page: LearningPageSession,
  settlement: LearningPageSettlement,
  turn: LearningPageTurn,
) {
  const {
    route, taskId, session, typing, finalizing, completed, msgs, knowledgePoints,
    quickReplies, postQuizReplies, openingQuestion, lessonContract, lessonReport,
    hypotheticalActive, extensionMode, taskTitle, pathName, stageProgress,
    assessTarget, confirmCheck,
  } = rt;
  const stopGeneration = turn.stopGeneration;
  const {
    boardOpen, supplementPreview, closeSupplement, kpOpen, closeKp,
    checkpoint, checkpointSubmitting, dismissCheckpoint, skipCheckpoint, disposeCheckpoint,
    syncVvh, onVisualViewportResize, onKpDocClick, scheduleMermaidRender, disposeMermaid,
    openingMaterial, checkpointFeedback, checkpointPending, pushMsg,
  } = stage;
  const {
    boot, startSessionByMode, reconcileFromServer, cancelEvaluationRedirect,
    resetPeer, abortPeer,
  } = page;
  const { goBack } = settlement;

  /* ---------- 键盘快捷键 ---------- */
  /* Esc 由页面自管 window keydown（不走 useKeyboardShortcuts）：处理器需要拿到事件目标——
     焦点处于输入区（composer/检查点作答/消息编辑框）或弹层时必须直返，
     否则编辑态 Esc 会冒泡误触「停止生成/跳过检查点」（跳过会真调后端计一次跳过）。
     菜单开着时由 ImmersiveMenu 在 document 层 stopPropagation，本处理器收不到。 */
  function onPageKeydown(e: KeyboardEvent) {
    if (e.key !== 'Escape') return;
    // 板书放大层在场：Esc 只关它
    if (boardOpen.value) {
      e.preventDefault();
      boardOpen.value = false;
      return;
    }
    // 补充资料弹层在场：Esc 只关弹层
    if (supplementPreview.value.open) {
      e.preventDefault();
      closeSupplement();
      return;
    }
    // 目标守卫：焦点在输入控件内 → 交给元素自身（如编辑框的 @keydown.esc 退出编辑）
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT' || t.isContentEditable)) return;
    // 知识点浮窗开着：Esc 收起（优先于停止生成/跳过检查点这类有副作用的动作）
    if (kpOpen.value) {
      closeKp();
      return;
    }
    // 目标守卫：焦点在任何弹层/菜单弹层内 → 不做全局动作（确认框、伴学窗等自带 Esc 语义）
    if (t && typeof t.closest === 'function' && t.closest('[role="dialog"], .imm-menu__pop')) return;
    if (completed.value) return;
    // 结算浮层在场：Esc 不做任何页面动作（停止生成/跳过检查点都会误触）
    if (finalizing.value) return;
    // 流式生成中：中止
    if (typing.value && rt.streamAbort) {
      stopGeneration();
      return;
    }
    // 检查点可见：已提交（含答错上锁）时 Esc 收起，未提交时才「跳过」
    if (checkpoint.value && checkpointSubmitting.value) {
      dismissCheckpoint();
      return;
    }
    // 必答检查点（allowSkip:false）没有跳过出口：Esc 不绕过（与「跳过」按钮渲染条件同口径）
    if (checkpoint.value && checkpoint.value.allowSkip !== false) {
      skipCheckpoint();
    }
  }
  /* 关闭标签页/整页刷新时 Vue 不会走 onBeforeUnmount，
     用 pagehide + sendBeacon 兜底记暂停，避免时长统计把闲置时间算进去。 */
  function onPageHide() {
    rt.streamAbort?.abort();
    abortPeer();
    // 结算在途（finalizing）不记暂停：会话已在 finalizing，pause 必 409，且会打乱结算状态
    if (!session.value || completed.value || finalizing.value) return;
    const payload = JSON.stringify({ reason: 'pagehide', revision: session.value.revision });
    const blob = new Blob([payload], { type: 'application/json' });
    navigator.sendBeacon?.(`${API_BASE_URL}/ai-teaching/sessions/${session.value.sessionId}/pause`, blob);
  }

  /* 切换标签页/窗口：隐藏时暂停、切回可见时恢复，学习时长只计页面激活时间。
     pause/resume 返回值（服务端 revision+1 后的新值）写回 session.value.revision，
     避免本地 revision 落后导致 resume/后续请求触发 TEACHING_SESSION_STALE 409 后会话永久卡死。
     操作串行化：先等 pause 落定并回写 revision，再发 resume，杜绝并发导致的 expectedRevision 冲突。 */
  let lifecycleChain: Promise<void> = Promise.resolve();

  /** resume 失败后的会话恢复：重新 startSession 拿新 revision（服务端会 resume 同一会话），
      无法恢复时明确提示刷新，绝不静默忽略。 */
  async function recoverSession(sid: string) {
    const cur = session.value;
    if (!cur || cur.sessionId !== sid || completed.value) return;
    try {
      const s = (await startSessionByMode()) as unknown as SessionStartPayload;
      if (!session.value || session.value.sessionId !== sid) return;
      session.value = { sessionId: s.sessionId, revision: s.revision ?? 0 };
      if (s.mode === 'resumed') {
        // 同一会话在后端恢复：本地消息仍有效，仅同步新 revision 与知识点状态
        if (Array.isArray(s.knowledgePoints) && s.knowledgePoints.length) {
          knowledgePoints.value = s.knowledgePoints;
        }
        toast.info('已恢复课堂连接');
      } else if (s.mode === 'completed') {
        /* 任务已结算（如另一标签页完成结算 / 恢复时后端已终态）：绝不能走下面的「重新开课」分支——
           旧实现会 msgs=[]、completed=false、finalizing=false 并 push 开场白，把已完成的课堂打回新开课。
           保留消息与终态，只同步 revision 并落 completed。 */
        session.value = { sessionId: s.sessionId, revision: s.revision ?? session.value.revision };
        completed.value = true;
        toast.info('本节已完成结算，可在学习反馈中查看总结');
      } else {
        // 旧会话已失效、服务端重新开课：清空本地展示并按新开场白初始化
        msgs.value = [];
        checkpoint.value = null;
        checkpointFeedback.value = '';
        checkpointPending.value = false;
        completed.value = false;
        finalizing.value = false;
        openingQuestion.value = '';
        postQuizReplies.value = [];
        assessTarget.value = null;
        confirmCheck.value = null;
        resetPeer();
        quickReplies.value = (s.opening?.quickReplies || [])
          .map((q) => q.text || q)
          .filter((text): text is string => typeof text === 'string' && text.length > 0);
        if (Array.isArray(s.knowledgePoints) && s.knowledgePoints.length) {
          knowledgePoints.value = s.knowledgePoints;
        }
        const openingText = s.opening?.message || s.welcomeMessage;
        openingMaterial.value = s.opening?.material && typeof s.opening.material.text === 'string'
          ? { title: s.opening.material.title, text: s.opening.material.text }
          : null;
        if (openingText) pushMsg({ role: 'ai', text: openingText, time: nowTime() });
        // 摸底 question 收进面板作一行可选引导（与 boot 一致）；无动作时仍 push 气泡
        if (s.opening?.question) {
          if (quickReplies.value.length) openingQuestion.value = String(s.opening.question);
          else pushMsg({ role: 'ai', text: String(s.opening.question), time: nowTime() });
        }
        toast.info('已重新开课');
      }
      if (s.lessonContract) lessonContract.value = s.lessonContract;
      if (s.lessonReport) lessonReport.value = s.lessonReport;
      if (typeof s.activeHypothetical === 'boolean') hypotheticalActive.value = s.activeHypothetical;
    } catch {
      toast.error('课堂连接恢复失败，请刷新页面后继续');
    }
  }

  function onVisibilityChange() {
    if (!session.value || completed.value) return;
    const sid = session.value.sessionId;
    const hidden = document.hidden;
    lifecycleChain = lifecycleChain.then(async () => {
      const s = session.value;
      if (!s || s.sessionId !== sid || completed.value) return;
      /* 结算在途：不能 pause/resume（旧实现切走→pause 409，切回→resume 撞 STALE→recoverSession→
         startSession 在已 completed 的任务上返回 mode='completed'→走「重新开课」清空整页）。
         结算期只读对账：最终化由并行 GET 监视器收尾，这里回前台补一次 detail 同步。 */
      if (finalizing.value) {
        if (!hidden) void reconcileFromServer();
        return;
      }
      try {
        if (hidden) {
          const rev = await aiTeachingAPI.pauseSession(sid, 'hidden', s.revision);
          if (typeof rev === 'number' && session.value?.sessionId === sid) session.value.revision = rev;
        } else {
          try {
            const rev = await aiTeachingAPI.resumeSession(sid, s.revision);
            if (typeof rev === 'number' && session.value?.sessionId === sid) session.value.revision = rev;
          } catch {
            await recoverSession(sid);
          }
          // 回到前台：若后台在本标签不可见期间已落库了新回复/检查点，按数据库补拉一次
          if (await reconcileFromServer()) toast.info('已同步最新回复');
        }
      } catch {
        // pause 失败不致命：会话仍可交互，下次 visible 时由 resume/恢复逻辑兜底
      }
    });
  }

  function onBeforeUnload(e: BeforeUnloadEvent) {
    if (!finalizing.value) return;
    e.preventDefault();
    e.returnValue = '';
  }

  let registerBeforeRouteLeave: ((guard: () => Promise<boolean> | boolean) => void) | null = null;
  try {
    const candidate = (VueRouter as Record<string, unknown>).onBeforeRouteLeave;
    if (typeof candidate === 'function') {
      registerBeforeRouteLeave = candidate as (guard: () => Promise<boolean> | boolean) => void;
    }
  } catch {
    registerBeforeRouteLeave = null;
  }
  if (registerBeforeRouteLeave) {
    registerBeforeRouteLeave(async () => {
      if (!finalizing.value) return true;
      return Boolean(await askConfirm({
        title: '正在完成课堂结算',
        message: '学习总结仍在生成中，现在离开可能导致总结未能及时展示。',
        confirmText: '仍要离开',
        danger: false,
      }));
    });
  }

  watch(taskId, (next, prev) => {
    if (!next || next === prev) return;
    taskTitle.value = '';
    pathName.value = '';
    stageProgress.value = null;
    extensionMode.value = route.query.mode === 'extension';
    resetPeer();
    void boot();
  });

  onMounted(() => {
    boot();
    syncVvh();
    window.visualViewport?.addEventListener('resize', onVisualViewportResize);
    window.visualViewport?.addEventListener('scroll', onVisualViewportResize);
    scheduleMermaidRender();
    window.addEventListener('keydown', onPageKeydown);
    window.addEventListener('resize', stage.onWindowResize);
    window.addEventListener('beforeunload', onBeforeUnload);
    window.addEventListener('pagehide', onPageHide);
    document.addEventListener('visibilitychange', onVisibilityChange);
    document.addEventListener('click', onKpDocClick);
  });
  onBeforeUnmount(() => {
    window.removeEventListener('keydown', onPageKeydown);
    window.removeEventListener('resize', stage.onWindowResize);
    window.removeEventListener('beforeunload', onBeforeUnload);
    window.visualViewport?.removeEventListener('resize', onVisualViewportResize);
    window.visualViewport?.removeEventListener('scroll', onVisualViewportResize);
    disposeMermaid();
    window.clearTimeout(rt.initStuckTimer);
    rt.initing.value = false; // 卸载后 busy waiter 的 poll / 迟到 boot 不再续跑
    cancelEvaluationRedirect();
    rt.streamAbort?.abort();
    abortPeer();
    disposeCheckpoint();
    window.removeEventListener('pagehide', onPageHide);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    document.removeEventListener('click', onKpDocClick);
    if (session.value && !completed.value && !finalizing.value) {
      aiTeachingAPI.pauseSession(session.value.sessionId, 'pagehide', session.value.revision).catch(() => {});
    }
  });

  return { onPageKeydown, onPageHide, onVisibilityChange, onBeforeUnload, recoverSession, goBack };
}

export type LearningPageLifecycle = ReturnType<typeof useLearningPageLifecycle>;
