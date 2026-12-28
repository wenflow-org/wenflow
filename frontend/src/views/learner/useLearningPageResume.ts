/**
 * 课堂页「续课分流」域（`V2LearningPage.vue` 拆分第 2 块的前半，2026-12-15）。
 *
 * 「从这继续 / 接着讲 / 补完这一句 / 回到最新」是同一出口 `dispatchResume()` 的不同分支：
 * 先看会话末尾停在哪一步（`resumeDispatch.classifyResume`），再决定要不要动 LLM。
 * 2026-12-05 走查 P0 的实录就出在这里——旧实现把主按钮写死成「一点就续讲」，
 * 老师已经回完话还会再生成一轮，两条气泡自相矛盾。
 *
 * 发送链路（`useTeachingSession`）由 `useLearningPageSession` 持有，这里只按参数取用；
 * 状态全部来自运行时容器。
 */
import { computed, nextTick } from 'vue';
import request from '@/utils/api';
import { aiTeachingAPI, createTeachingIdempotencyKey, type MessageResult } from '@/api/aiTeaching';
import { useOpeningSceneViews } from './learningScene';
import { classifyResume, type ResumeAction } from './resumeDispatch';
import { nowTime } from './learningChat';
import { toast } from '@/utils/toast';
import { awaitServerReconcile } from '@/composables/learning/sendFailureReconcile';
import { SEND_STALL_TIMEOUT_MS, SEND_TOTAL_TIMEOUT_MS } from '@/composables/learning/useTeachingSession';
import type { LearningPageRuntime } from './learningPageRuntime';
import type { LearningPageStage } from './useLearningPageStage';
import type { LearningPageSession } from './useLearningPageSession';

/**
 * 续讲幂等键：同一会话同一 revision 的重试（传输失败/用户再点一次）复用同一 key，
 * 服务端若已提交则只重放结果，不再另起一轮续讲。revision 变化 = 请求体已变，必须换 key。
 * 放模块级：组件卸载重进后仍能复用上一次失败请求的 key。
 */
let lastContinueKey: { sessionId: string; revision: number; key: string } | null = null;

export function useLearningPageResume(
  rt: LearningPageRuntime,
  stage: LearningPageStage,
  page: LearningPageSession,
) {
  const { links } = rt;
  const {
    typing,
    actionBusy,
    composerEl,
    session,
    lessonPhase,
    msgs,
    quickReplies,
    openingQuestion,
    openingScene,
    openingSceneDone,
    confirmCheck,
    assessTarget,
    completed,
    finalizing,
    resumedNotice,
  } = rt;
  const { pushMsg, scrollDown, nearBottom } = stage;
  const { sendDirect, retryLast, streamingBubbleIndex, reconcileFromServer } = page;

  /* ---------- 开场景卡片（resumed / continuation / relearn / review） ---------- */
  const {
    sceneTag, scenePrimaryText, sceneDefaultTitle, sceneSummary, sceneLead,
    sceneUnresolved, sceneMasteryWarn
  } = useOpeningSceneViews(openingScene)

  /**
   * 续课卡上「上次停在 …」的落点（2026-12-05 课堂走查）。
   * 只写课走到哪一步，不写本节要解决什么——后者是顶部大标题已经说过的话，
   * 在恢复卡里再说一遍既占地方、又把学生的注意力从「接着哪儿」拽走。
   * 仅在有具体分段信息时返回「阶段 · 第 X/Y 段」；只有泛化阶段词时返回空串，由模板兜底文案承担。
   */
  const resumeWhere = computed(() => {
    const summary = lessonPhase.value;
    if (!summary?.phase) return '';
    // 恢复条是学员面文案：不能用后端阶段名（build = 「分段建构」这类内部术语），
    // 与阶段条同一套「进入/学习/梳理/应用/检查/完成」（2026-12-12 走查截图直出）。
    const friendly = stage.PHASE_LABELS.find((item) => item.phase === summary.phase)?.label ?? summary.label;
    if (!friendly) return '';
    const seg = stage.boardFocusSegment.value;
    const total = Number(summary.segmentCount) || 0;
    // 「段」是这里唯一没被别的数字占用的量词：课次在页头（第 2/3 节），要点在右侧（0/2）
    if (seg && total > 1) return `${friendly} · 第 ${seg}/${total} 段`;
    // 只有阶段词（「进入」「学习」）时它不是「停在哪」——『上次停在「进入」』读不成句，
    // 交给模板的「上次还没学完」兜底。
    return ['进入', '学习', '梳理', '应用', '检查', '完成', '探讨', '迁移', '收束'].includes(friendly) ? '' : friendly;
  });

  /**
   * 恢复动作分流（2026-12-05 课堂走查 P0）。
   *
   * 「从这继续」此前是个写死的动作：不管上次停在会话哪一步，都发一次 resume-continue。
   * 实录就是这么出来的两条教师气泡——老师已经回完「评价词 + 追问」，点一下又从同一个
   * 例子生成了一遍，前一条说「正好点到要害」，后一条改口「只说到一半」。
   * 现在按会话末尾的真实状态分流，判定规则见 resumeDispatch.ts。
   */
  const resumeAction = computed<ResumeAction>(() => classifyResume({
    messages: msgs.value,
    completed: completed.value,
    finalizing: finalizing.value,
  }));

  /** 零请求分支：末尾已是完整的教师回复，恢复只是「把上一次的屏还原给你」。 */
  function resumeIdle() {
    openingScene.value = null;
    openingSceneDone.value = true;
    resumedNotice.value = false;
    void nextTick(() => {
      void scrollDown();
      composerEl.value?.focus();
    });
  }

  /**
   * 卡片主按钮：`resume` / `continuation` / `relearn` 统一走 `dispatchResume()`（不发伪用户消息）；
   * 仅当开课响应连开场白都缺失时才补发「开始本节」。
   */
  function startFromScene() {
    if (typing.value || actionBusy.value || !session.value) return;
    const kind = openingScene.value?.kind;
    openingSceneDone.value = true;
    resumedNotice.value = false;
    /* 接续/重学的开场白由后端开课时就写好（含第一问），点「开始本节」只该把卡片收起、
       把话轮交给学生。此前这里替学生发一条「继续上次进度」，会在开场白之后再生一轮
       「好，接着上次的往下走」，第一屏变成两条教师消息 + 一条不是学生写的用户消息。
       末尾若真有未回复/半截，dispatchResume 会按真实状态续跑/补完，不会空转。 */
    if (kind === 'resume' || kind === 'continuation' || kind === 'relearn') {
      // 开课响应连开场白一起丢了（极端失败）时，至少要有一个真实动作把课推起来
      if (!msgs.value.length) {
        void sendDirect('开始本节');
        return;
      }
      dispatchResume();
      return;
    }
    const quick = quickReplies.value[0];
    const sendText = quick || '开始复习';
    void sendDirect(sendText);
  }

  /** 短中断条幅的「接着讲」：与 resume 卡主按钮同一条链路，只是入口更轻 */
  function resumeFromBanner() {
    if (typing.value || actionBusy.value || !session.value) return;
    resumedNotice.value = false;
    dispatchResume();
  }

  /** 条幅按钮文案：只有真的要起一轮教师回复时才说「接着讲」，其余情况说的是它实际做的事 */
  const resumeBannerLabel = computed(() => {
    switch (resumeAction.value.kind) {
      case 'continue': return '接着讲';
      case 'retry': return '重新发送';
      case 'overwrite': return '补完这一句';
      default: return '回到最新';
    }
  });

  /** 「从这继续 / 接着讲」的唯一出口：先看会话停在哪儿，再决定要不要动 LLM。 */
  function dispatchResume() {
    const action = resumeAction.value;
    // 终态（已结算 / 结算在途）：落回终态视图。续讲只会在结算面板背后打出一轮幽灵回合。
    if (action.kind === 'terminal') {
      openingSceneDone.value = true;
      resumedNotice.value = false;
      return;
    }
    // 完整的教师消息结尾 = 轮到学生了。任何请求都是替他发言。
    if (action.kind === 'idle') {
      resumeIdle();
      return;
    }
    // 上一轮没送达：重发那条学习者消息（复用同一幂等键，服务端若已提交只会重放结果）
    if (action.kind === 'retry') {
      void retryLast();
      return;
    }
    // 末尾是未回复的学习者消息 / 半截教师消息：续跑这一轮。
    // overwrite 把重生成的流写回那条半截气泡本身，不叠第二条。
    void continueFromScene(action.kind === 'overwrite' ? action.index : undefined);
  }

  /**
   * 恢复续讲（resume-continue）：无学生输入的教学回合。
   * 不 push 用户气泡、不收集交互 meta；流式渲染 AI 接续开场白，响应应用与 doSend 共用。
   *
   * `overwriteIndex`（2026-12-05 课堂走查 P0）：末尾是一条半截的教师消息时，把这一轮的
   * 流直接写回那条气泡本身——它本来就该是这条回复，重生成后原地替换，不新增第二条。
   * 落点只在「流已经有内容」之后才挪过去：请求失败时半截气泡保持原样，不会被清成空白。
   */
  async function continueFromScene(overwriteIndex?: number) {
    if (typing.value || actionBusy.value || !session.value) return;
    quickReplies.value = [];
    openingQuestion.value = '';
    confirmCheck.value = null;
    assessTarget.value = null;
    /* 覆盖语义：先记住目标气泡，并把它标成「正在重写」的初始态（内容先留空，等第一个
       delta 落下来再开始长，避免旧半截和新开头在同一条气泡里对不上）。
       目标下标失效（会话在恢复期间被别处改过）就退回追加语义，不猜。 */
    const overwriteMsg = typeof overwriteIndex === 'number' && overwriteIndex >= 0
      ? msgs.value[overwriteIndex]
      : undefined;
    const overwrite = overwriteMsg?.role === 'ai' ? overwriteMsg : undefined;
    typing.value = true;
    scrollDown();
    /** 本轮续讲被看门狗/总闸判超时（与用户主动停止区分：前者要走对账，后者静默丢弃） */
    let resumeTimedOut = false;
    const s = session.value;
    // P5：续讲 revision 是必填项；缺失/非法时先向服务端拉一次最新 revision，
    // 否则请求必然 409 TEACHING_REVISION_REQUIRED——最需要恢复续讲的时刻反而恢复不了。
    if (!Number.isInteger(s.revision) || s.revision < 0) {
      try {
        const detail = await aiTeachingAPI.getSessionDetail(s.sessionId);
        if (detail && Number.isInteger(detail.revision) && detail.revision >= 0) {
          s.revision = detail.revision;
        }
      } catch {
        /* 拉取失败：沿用原值，由后端返回明确错误 */
      }
    }
    try {
      let r: MessageResult;
      const continueKey = lastContinueKey
        && lastContinueKey.sessionId === s.sessionId
        && lastContinueKey.revision === s.revision
        ? lastContinueKey.key
        : createTeachingIdempotencyKey('cont');
      lastContinueKey = { sessionId: s.sessionId, revision: s.revision, key: continueKey };
      /* 续讲与 doSend 同口径的停滞/总时长看门狗：旧实现只靠 sse 的 120s idle 超时，而服务端
         15s 一条心跳会一直续命——任务在服务端永挂（心跳持续、无 final）时 typing 永远为 true。
         中止后先走下方持续只读对账，落库即收尾。 */
      let watchdog = 0;
      const armWatchdog = () => {
        if (watchdog) window.clearTimeout(watchdog);
        watchdog = window.setTimeout(() => {
          resumeTimedOut = true;
          rt.streamAbort?.abort();
        }, SEND_STALL_TIMEOUT_MS);
      };
      armWatchdog();
      const deadline = window.setTimeout(() => {
        resumeTimedOut = true;
        rt.streamAbort?.abort();
      }, SEND_TOTAL_TIMEOUT_MS);
      try {
        rt.streamAbort = new AbortController();
        r = await aiTeachingAPI.streamContinueSession(s.sessionId, s.revision, {
          signal: rt.streamAbort.signal,
          idempotencyKey: continueKey,
          onActivity: armWatchdog,
          onDelta: (delta) => {
            if (!delta) return;
            armWatchdog();
            // 覆盖语义：第一个 delta 就把半截气泡清空并接管，之后所有增量长在同一条上
            if (overwrite && streamingBubbleIndex.value < 0) {
              overwrite.text = '';
              overwrite.incomplete = false;
              streamingBubbleIndex.value = msgs.value.indexOf(overwrite);
            }
            // 首个 delta 到达时才建 AI 气泡
            let m = streamingBubbleIndex.value >= 0 ? msgs.value[streamingBubbleIndex.value] : undefined;
            if (!m || m.role !== 'ai') {
              pushMsg({ role: 'ai', text: '', time: nowTime() });
              streamingBubbleIndex.value = msgs.value.length - 1;
              m = msgs.value[streamingBubbleIndex.value];
            }
            if (m) {
              m.text += delta;
              if (nearBottom.value) void scrollDown();
            }
          },
          onRestart: () => {
            armWatchdog();
            const m = streamingBubbleIndex.value >= 0 ? msgs.value[streamingBubbleIndex.value] : undefined;
            if (m?.role === 'ai') m.text = '';
          },
        });
      } catch (streamError) {
        // 看门狗/总闸中止：sse 会把它标成 cancelled；必须先把超时语义交给外层对账，再判主动停止
        if (resumeTimedOut) throw Object.assign(new Error('回复超时'), { turnTimedOut: true });
        // 用户离页中止：静默丢弃
        if ((streamError as { cancelled?: boolean })?.cancelled) throw streamError;
        // 传输层失败且未收到任何内容：安全回退非流式 continue
        if (!(streamError as { transport?: boolean })?.transport) throw streamError;
        if (streamingBubbleIndex.value >= 0 && !overwrite) msgs.value.splice(streamingBubbleIndex.value, 1);
        streamingBubbleIndex.value = -1;
        // 非流式回退与流式请求共用同一 Idempotency-Key：/continue 强制要求该头
        // （requireIdempotencyKey），缺失会直接 400，回退通道等于死路。
        const streamRes = await request.post(
          `/ai-teaching/sessions/${s.sessionId}/continue`,
          { revision: s.revision },
          { timeout: 120000, headers: { 'Idempotency-Key': continueKey } }
        );
        r = (streamRes.data?.data || streamRes.data) as unknown as MessageResult;
      } finally {
        if (watchdog) window.clearTimeout(watchdog);
        window.clearTimeout(deadline);
        rt.streamAbort = null;
      }
      if (lastContinueKey?.key === continueKey) lastContinueKey = null;
      session.value.revision = r.revision ?? s.revision + 1;
      const aiMsg = streamingBubbleIndex.value >= 0 ? msgs.value[streamingBubbleIndex.value] : undefined;
      await links.applyTurnResult(r, aiMsg);
    } catch (e) {
      // 用户离页中止：静默丢弃；看门狗超时中止不是用户取消，继续走对账
      if ((e as { cancelled?: boolean })?.cancelled && !resumeTimedOut) return;
      if (streamingBubbleIndex.value >= 0 && !overwrite) msgs.value.splice(streamingBubbleIndex.value, 1);
      /* final 丢失 / 连接被截断 / 看门狗超时但回合已落库：持续只读对账（与 doSend 同口径，
         2.5s 一轮、300s 窗口），对上了直接展示完整回复，不再把已送达的续讲回成失败气泡。 */
      const errShape = e as { status?: number; partialStream?: boolean; serverError?: boolean; turnTimedOut?: boolean };
      const status = Number(errShape?.status || 0);
      const transient = resumeTimedOut || errShape?.turnTimedOut === true || !!errShape?.partialStream
        || (!errShape?.serverError && (status === 0 || status >= 500));
      const outcome = await awaitServerReconcile({
        reconcile: reconcileFromServer,
        cancelled: () => !session.value || !typing.value,
        transient,
      });
      if (outcome === 'synced') {
        toast.info('已同步最新回复');
        return;
      }
      if (outcome === 'cancelled') return;
      /* 覆盖失败：半截气泡退回原样并标回 incomplete，下次「从这继续」仍会尝试覆盖它，
         而不是在它后面追加第三条。 */
      if (overwrite) overwrite.incomplete = true;
      pushMsg({ role: 'ai', text: '恢复续讲失败了，你可以直接输入消息继续。', time: nowTime(), failed: true });
    } finally {
      streamingBubbleIndex.value = -1;
      typing.value = false;
      scrollDown();
    }
  }

  return {
    resumeWhere, resumeAction, resumeIdle, startFromScene, resumeFromBanner,
    resumeBannerLabel, dispatchResume, continueFromScene,
    sceneTag, scenePrimaryText, sceneDefaultTitle, sceneSummary, sceneLead,
    sceneUnresolved, sceneMasteryWarn,
  };
}

export type LearningPageResume = ReturnType<typeof useLearningPageResume>;
