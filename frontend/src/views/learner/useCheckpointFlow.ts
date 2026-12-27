/**
 * 检查点域（V2LearningPage.vue 拆分）：
 * 状态 refs + 流式提交（onJudgement 先行上锁、判定后 delta 逐段补齐）、
 * 跳过、传输失败回退非流式、「已处理」对账收起；checkpointCloseTimer 内聚并在 dispose 清理
 */
import { nextTick, ref, watch, type Ref } from 'vue';
import { toast } from '@/utils/toast';
import {
  aiTeachingAPI,
  type Checkpoint,
  type CheckpointOption,
  type CheckpointSubmitPayload,
  type CheckpointSubmitResult,
  type LessonContract,
  type LessonReport,
  type ExitTicket,
  type LessonPhaseSummary,
  type MessageResult,
  type StudentBoardPayload,
} from '@/api/aiTeaching';
import { extractApiError } from '@/utils/apiError';
import { isCheckpointAlreadyHandled } from '@/utils/checkpoint';
import { sessionStorageSafe } from '@/utils/storage';

function createCheckpointKey(checkpointId: string): string {
  const uuid = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `k${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  return `cp-${checkpointId}:${uuid}`;
}

/**
 * 讲解的落点（2026-11-02 用户定调：讲解是教学正文，归对话区）。
 *
 * 此前讲解用 delta 逐段填进**小测卡**（checkpointFeedback），答对后再整段归档进聊天流——
 * 同一段文字先在卡里播一遍、收起后又完整出现一遍；而卡片操作行里的「导师正在讲解…」读起来
 * 像"讲解会留在这个面板"。现在：卡片只报判定（短暂显示后收起），讲解直接由页面在对话区
 * 建一条流式导师气泡（与正常发送路径同一套机制），无 delta 的非流式回退也走 settle 落全文。
 */
export interface ExplanationSink {
  append(delta: string): void;
  /** 收尾：以整段正文补齐/落定（流式被截断、或根本没走流式时都靠它） */
  settle(fullText: string): void;
}

export type CheckpointState = Omit<Checkpoint, 'type' | 'title'> & {
  type?: Checkpoint['type'] | string;
  title?: string;
};

export function useCheckpointFlow(
  session: Ref<{ sessionId: string; revision: number } | null>,
  typing: Ref<boolean>,
  completed: Ref<boolean>,
  explanation?: ExplanationSink,
  /** 提交回合带回的契约四件套落点（2026-11-22：小测是拿证据的主通道，契约卡据此实时跳变） */
  onContractState?: (state: {
    lessonContract?: LessonContract | null;
    lessonReport?: LessonReport | null;
    exitTicket?: ExitTicket | null;
    branch?: MessageResult['branch'] | null;
    /** 课堂阶段摘要（课堂阶段协议，2026-11-26）：提交回合也要推进顶部阶段条 */
    lessonPhase?: LessonPhaseSummary | null;
    /** 板书/结构图/配图、知识点进度、伴学触发与完课信号 */
    board?: StudentBoardPayload | null;
    figures?: MessageResult['figures'];
    diagrams?: MessageResult['diagrams'];
    images?: MessageResult['images'];
    knowledgePoint?: string | null;
    knowledgePoints?: MessageResult['knowledgePoints'];
    confirmCheck?: MessageResult['confirmCheck'] | null;
    peerTriggered?: boolean;
    peerMessage?: string | null;
    peerStrategy?: string | null;
    peerFollowUpQuestions?: string[];
    isCompletion?: boolean;
    /** 结构化收束卡（2026-12-10）：完课回合下发 */
    closureProposal?: MessageResult['closureProposal'];
    reArmed?: boolean;
    /** 假设推演态（后端回合后异步判定，2026-12-04） */
    activeHypothetical?: boolean;
  }) => void,
  /**
   * 提交流在中止/失败且**判定从未到达**时的对账钩子：服务端可能已经判完并落库，
   * 只是 SSE 没把 final 送回来。返回 true 表示已从数据库同步到结果（页面会重建消息区）。
   */
  onStallReconcile?: () => Promise<boolean>
) {
  const checkpoint = ref<CheckpointState | null>(null);
  const selectedOptions = ref<string[]>([]);
  const answerText = ref('');
  const checkpointFeedback = ref('');
  const checkpointPassed = ref(false);
  /** 检查点提交 in-flight：与导师流式（typing）分离，避免「停止生成」按钮误显、结算等待遗漏 */
  const checkpointPending = ref(false);
  /** 检查点通过后的展示窗口内锁：防止 1.6s 内重复提交同一检查点 */
  const checkpointSubmitting = ref(false);
  /** 代码裁决已出、导师讲解仍在流式到达（期间不给「继续」，避免讲解被截断） */
  const checkpointStreaming = ref(false);
  /** 本轮裁决/讲解全文待落聊天流（F-W 2026-10-10 新人走查：此前该文本只活在卡片里，
      答对 3 秒自动收起后连同「下一问」一起消失，聊天流不追加、刷新才在历史里见到。
      页面在卡片关闭/被下一个检查点替换时消费它补一条导师消息，保证所见即所存） */
  const lastSettledReply = ref<{ checkpointId: string; text: string } | null>(null);
  /** 本轮的作答回显（2026-10-31 复验）：成功落库后由页面补一条 user 气泡，与刷新后的历史一致 */
  const lastAnswerEcho = ref<{ checkpointId: string; text: string } | null>(null);
  /** 本课错题记录（用于课内错题抽屉回看，答错时写入、讲解落定后补全解释） */
  const sessionMistakes = ref<Array<{
    checkpointId: string;
    title: string;
    question: string;
    userAnswer: string;
    explanation: string;
    time: string;
  }>>([]);
  /** 检查点通过后的自动关闭 timer（提交/卸载时清理，防竞态） */
  let checkpointCloseTimer = 0;
  /** 判定窗：代码裁决到位后卡片只亮这么久就收起（讲解此时已在对话区流式上屏） */
  const VERDICT_FLASH_MS = 900;
  /** 判定到位 → 亮一下判定再收起卡片（答对/答错一致；重复调用只保留最后一次） */
  function scheduleCardCollapse() {
    window.clearTimeout(checkpointCloseTimer);
    checkpointCloseTimer = window.setTimeout(() => {
      checkpoint.value = null;
      checkpointFeedback.value = '';
      checkpointSubmitting.value = false;
    }, VERDICT_FLASH_MS);
  }
  /** 讲解流停滞阈值：流式提交在「导师正在讲解…」阶段挂住时，超时后保留判定并允许继续（#113） */
  const CHECKPOINT_STALL_TIMEOUT_MS = 90_000;

  /* ---------- 在途作答草稿（#113：挂起后刷新，已选答案不能消失） ----------
     只存「检查点 id + 选择 + 文字」到 sessionStorage；刷新后按 id 匹配恢复成「可重试」。
     服务端若其实已消费，重交会命中 already-handled 分支（已有处理），不会被当成失败。 */
  const CP_DRAFT_PREFIX = 'wenflow:cp-draft:';
  const CP_DRAFT_TTL_MS = 30 * 60 * 1000;
  const draftKey = () => (session.value ? `${CP_DRAFT_PREFIX}${session.value.sessionId}` : '');
  function saveDraft(checkpointId: string) {
    const key = draftKey();
    if (!key) return;
    try {
      sessionStorageSafe.setItem(key, JSON.stringify({
        checkpointId,
        selectedOptions: selectedOptions.value,
        answerText: answerText.value,
        ts: Date.now(),
      }));
    } catch { /* 隐私模式/配额满：草稿不阻断提交 */ }
  }
  function clearDraft() {
    const key = draftKey();
    if (!key) return;
    try { sessionStorageSafe.removeItem(key); } catch { /* 同上 */ }
  }
  let restoredDraftFor: string | null = null;
  function restoreDraftFor(cp: CheckpointState | null) {
    const key = draftKey();
    if (!key || !cp?.id || restoredDraftFor === cp.id) return;
    restoredDraftFor = cp.id;
    try {
      const raw = sessionStorageSafe.getItem(key);
      if (!raw) return;
      const draft = JSON.parse(raw);
      if (!draft || draft.checkpointId !== cp.id || Date.now() - Number(draft.ts) > CP_DRAFT_TTL_MS) {
        sessionStorageSafe.removeItem(key);
        return;
      }
      const validIds = new Set((Array.isArray(cp.options) ? cp.options : []).map((o: CheckpointOption) => String(o?.id ?? '')));
      if (Array.isArray(draft.selectedOptions)) {
        selectedOptions.value = draft.selectedOptions
          .map((v: unknown) => String(v))
          .filter((v: string) => validIds.size === 0 || validIds.has(v));
      }
      if (typeof draft.answerText === 'string') answerText.value = draft.answerText;
      if (selectedOptions.value.length > 0 || answerText.value.trim()) {
        toast.info('已恢复上次未提交的作答');
      }
    } catch { /* 草稿损坏：当没有 */ }
  }

  // 检查点从详情/回合结果挂上来时恢复草稿（同一 id 只恢复一次，避免重复 toast）
  watch(checkpoint, (cp) => restoreDraftFor(cp));

  function toggleOption(id: string) {
    if (!checkpoint.value) return;
    if (checkpoint.value.type === 'multi_choice') {
      const i = selectedOptions.value.indexOf(id);
      if (i >= 0) selectedOptions.value.splice(i, 1);
      else selectedOptions.value.push(id);
    } else {
      selectedOptions.value = [id];
    }
  }

  /** 收起检查点卡片并复位本地状态 */
  function resetCheckpointUi() {
    window.clearTimeout(checkpointCloseTimer);
    checkpoint.value = null;
    checkpointFeedback.value = '';
    checkpointPassed.value = false;
    checkpointSubmitting.value = false;
    checkpointStreaming.value = false;
    selectedOptions.value = [];
    answerText.value = '';
  }

  /** 用户读完反馈后手动收起检查点（答错时不再提供重交入口） */
  function dismissCheckpoint() {
    resetCheckpointUi();
  }

  /** 尽力向前同步 revision（撞上「已处理」时用；失败不阻断，下次进页面会重拉） */
  async function resyncSessionRevision(): Promise<void> {
    if (!session.value) return;
    try {
      const detail = await aiTeachingAPI.getSessionDetail(session.value.sessionId);
      if (detail && Number.isInteger(detail.revision)) session.value.revision = detail.revision;
    } catch {
      /* 忽略 */
    }
  }

  async function submitCheckpoint() {
    // checkpointPending 必须一并拦住：提交请求内含一次教学回合（LLM，数十秒），
    // 期间再点一次会打出第二个必然失败的请求（走查实测：第一次 200、第二次 404
    // → 误报「提交失败，再试一次」，且卡片留在页面上反复失败）
    // completed 一并拦住：完课面板弹出后检查点不应再可交（服务端已终态化，提交必然失败）
    if (completed.value || !checkpoint.value || !session.value || typing.value || checkpointSubmitting.value || checkpointPending.value) return;
    // 空值校验：空选项/空简答直接提示，不消耗一轮 AI 判定
    if (checkpoint.value.options?.length && !selectedOptions.value.length) {
      checkpointFeedback.value = '请先选择一个选项';
      return;
    }
    if (!checkpoint.value.options?.length && !answerText.value.trim()) {
      checkpointFeedback.value = '请先写下你的回答';
      return;
    }
    const payload: CheckpointSubmitPayload = {};
    const options: CheckpointOption[] = Array.isArray(checkpoint.value.options) ? checkpoint.value.options : [];
    if (options.length) {
      payload.selectedOptionIds = selectedOptions.value;
      // 兼容旧后端：short_answer 却带选项时后端只认 answerText；补上选中项文本，
      // 至少不会因空 answerText 抛“缺少作答内容”。新后端会按形状归一成选择题。
      if (checkpoint.value.type === 'short_answer') {
        const byId = new Map(options.map((o) => [String(o?.id ?? ''), String(o?.text ?? '')]));
        payload.answerText = selectedOptions.value.map((id) => byId.get(id) || id).join('；');
      }
    } else {
      payload.answerText = answerText.value;
    }
    /* 作答回显（2026-10-31 复验 P0-2 遗留）：后端把这条作答作为 user 消息落库，但直播流从不追加气泡
       —— 刷新后历史里能看见、刷新前看不见，同一段对话两种样子。文本格式必须与后端落库一致
       （teaching-session-ops.ts resolveCheckpointAnswer：简答取 answerText，选择题 `${id}. ${text}` 用「；」连）。
       这里只生成文本，由页面在成功落库后补一条用户气泡。 */
    const answerEcho = payload.answerText
      ? `我的答案：${payload.answerText}`
      : `我的答案：${selectedOptions.value
          .map((id) => {
            const option = options.find((o) => String(o?.id ?? '') === String(id));
            return option ? `${option.id}. ${option.text}` : String(id);
          })
          .join('；')}`;
    // 记住提交时的会话对象：提交含一次教学回合（可达数十秒），期间用户可能「重新开始」
    // 换了新会话——settle 后旧 revision 不得回写到新会话（restart 有等待循环，这里兜底）
    const sessionAtSubmit = session.value;
    /** 代码裁决是否已到（决定失败分支是"讲解没送达"还是"提交失败"）；catch 里要读，故在 try 外声明 */
    let judgementArrived = false;
    // 先落草稿再发请求：挂起/刷新时用户的选择还在（#113）
    saveDraft(String(checkpoint.value.id));
    checkpointPending.value = true;
    checkpointFeedback.value = '';
    checkpointStreaming.value = false;
    try {
      const checkpointId = checkpoint.value.id;
      const sessionId = session.value.sessionId;
      const revision = session.value.revision;
      const checkpointIdempotencyKey = createCheckpointKey(checkpointId);
      let r: CheckpointSubmitResult;
      // 讲解流停滞看门狗（#113）：90s 内没有 judgement/delta 就中止，别让卡片永远停在
      // 「导师正在讲解…」。判定已到的情况会被外层 catch 保留（只丢讲解，不丢对错）。
      const submitCtrl = new AbortController();
      let submitWatchdog = window.setTimeout(() => submitCtrl.abort(), CHECKPOINT_STALL_TIMEOUT_MS);
      const armSubmitWatchdog = () => {
        window.clearTimeout(submitWatchdog);
        submitWatchdog = window.setTimeout(() => submitCtrl.abort(), CHECKPOINT_STALL_TIMEOUT_MS);
      };
      try {
        // 流式提交（走查 B-1）：先到 `judgement`（代码裁决的对错，立即可得），
        // 导师讲解随后用 delta 逐段补齐；因此用户可以"秒知对错"而不用干等整个教学回合。
        r = await aiTeachingAPI.streamSubmitCheckpoint(sessionId, checkpointId, payload, revision, {
          signal: submitCtrl.signal,
          idempotencyKey: checkpointIdempotencyKey,
          // 心跳也算进展（2026-10-31 走查 P0-2）：讲解回合 final 前可整段无字节，只靠
          // onDelta 喂狗会在 90s 处把健康慢回合掐断，用户看到的是「回答正确，可继续」+ 丢了讲解
          onActivity: armSubmitWatchdog,
          onJudgement: (j: { passed: boolean; judgedBy: string; detail: string | null }) => {
            armSubmitWatchdog();
            judgementArrived = true;
            checkpointPassed.value = j.passed === true;
            // 立即上锁：代码已判定，不再允许重交（重交必然 404，见走查 P2）
            checkpointSubmitting.value = true;
            checkpointStreaming.value = true;
            // 卡片只报对错判定，不承载讲解（讲解归对话区，见 ExplanationSink 注释）
            checkpointFeedback.value = j.passed ? '回答正确' : '这道没答对';
            // 作答气泡在**判定到位**时就入流（不能等 settle）：讲解 delta 紧随其后到达，
            // 晚一步补气泡会让「我的答案：…」排在讲解后面，对话顺序就反了。
            // 判定已到 = 服务端消费了该检查点，这条作答必然已落库，回显不会凭空多一条。
            if (session.value === sessionAtSubmit) {
              lastAnswerEcho.value = { checkpointId, text: answerEcho };
            }
            if (j.passed === true) {
              // 答对时 900ms 后自动收起，把高度还给对话流
              scheduleCardCollapse();
            } else if (session.value === sessionAtSubmit) {
              // 答错时保留卡片直到用户点「明白了，继续」（或新题覆盖），并沉淀进本课错题清单
              const cpNow = checkpoint.value;
              const existingIdx = sessionMistakes.value.findIndex((m) => m.checkpointId === checkpointId);
              const entry = {
                checkpointId,
                title: String(cpNow?.title || '随堂检查'),
                question: String(cpNow?.question || ''),
                userAnswer: answerEcho,
                explanation: '',
                time: new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }),
              };
              if (existingIdx >= 0) sessionMistakes.value.splice(existingIdx, 1, entry);
              else sessionMistakes.value.push(entry);
            }
          },
          onDelta: (t: string) => {
            // 空文本 delta 不算可见进展：不喂看门狗、不上屏（#113——网关若吐空 chunk 心跳，
            // 「90s 无讲解即中止」会被永久喂住，状态行一直挂着只能刷新）
            if (!t) return;
            armSubmitWatchdog();
            // 会话已被替换（重新开课）时不再往新会话的对话流里写旧回合的讲解
            if (session.value === sessionAtSubmit) explanation?.append(t);
          },
        });
      } catch (streamError: unknown) {
        // 连接层失败且**未收到任何内容**时才安全回退（收到过 judgement/delta 就不能重发：
        // 服务端可能已经消费了检查点）；回退请求与流式请求共用同一幂等键
        if (!extractApiError(streamError).transport) throw streamError;
        r = await aiTeachingAPI.submitCheckpoint(sessionId, checkpointId, payload, revision, checkpointIdempotencyKey);
      } finally {
        window.clearTimeout(submitWatchdog);
      }
      // 会话已被替换（重新开课）时不再回写：旧会话的 revision 写到新会话上必 409
      if (session.value === sessionAtSubmit) {
        session.value.revision = r.revision ?? session.value.revision + 1;
      }
      checkpointPassed.value = r.passed === true;
      // 卡片只报判定（讲解正文归对话区，不再回写进卡片）
      checkpointFeedback.value = r.passed ? '回答正确' : '这道没答对';
      // 答错就地换题面重答（#50，同 cpId；2026-11-22 走查实锤）：提交响应带回更新后的
      // 待答检查点（答案键已剥离）。旧卡收起后必须把新卡挂回来——否则新题只剩正文文本，
      // 学员只能抄题手打答案（绕开代码裁决）或刷新页面等 /detail 恢复。答对/跳过/到顶强消
      // 时服务端不给该字段，reArmed 为空，保持收卡不动。
      const reArmed = (r.passed === false && r.checkpoint && session.value === sessionAtSubmit)
        ? r.checkpoint
        : null;
      if (session.value === sessionAtSubmit) {
        // 流式路径已在 onJudgement 补过作答气泡；非流式回退（没有 judgement 回调）在这里补，
        // 并等 watcher 把它推进对话流后再落讲解——否则「我的答案」会排在讲解后面。
        if (!judgementArrived) {
          lastAnswerEcho.value = { checkpointId, text: answerEcho };
          await nextTick();
        }
        // 讲解全文收尾（2026-11-02：归对话区）。流式已建的走 settle 补齐/落定；
        // 没有 delta 的（传输回退非流式、或网关只吐 final）由 settle 直接落一条。
        // 未注入 sink 的宿主保留旧口径：挂给 lastSettledReply，由页面在卡片关闭时补进聊天流。
        const fullText = String(r.feedback || r.hint || '');
        if (r.passed === false) {
          const existingIdx = sessionMistakes.value.findIndex((m) => m.checkpointId === checkpointId);
          if (existingIdx >= 0) {
            sessionMistakes.value[existingIdx] = { ...sessionMistakes.value[existingIdx], explanation: fullText };
          } else {
            sessionMistakes.value.push({
              checkpointId,
              title: String(checkpoint.value?.title || '随堂检查'),
              question: String(checkpoint.value?.question || ''),
              userAnswer: answerEcho,
              explanation: fullText,
              time: new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }),
            });
          }
        }
        if (explanation) explanation.settle(fullText);
        else if (fullText) lastSettledReply.value = { checkpointId, text: fullText };
      }
      checkpointStreaming.value = false;
      // 提交成功后服务端已消费该检查点：一律上锁。
      // 答错时旧实现保持可提交（nextAction='review'），用户重交必然 404（走查 P2）
      checkpointSubmitting.value = true;
      // 契约四件套随提交回合下发（2026-11-22 链路#1 走查实锤）：首答即对后契约卡必须
      // 当场跳变，而不是等下一条普通消息/刷新才把「独立答对 1/1」送到屏上。
      if (session.value === sessionAtSubmit && onContractState) {
        onContractState({
          lessonContract: r.lessonContract ?? null,
          lessonReport: r.lessonReport ?? null,
          exitTicket: r.exitTicket ?? null,
          branch: r.branch ?? null,
          lessonPhase: r.lessonPhase ?? null,
          board: r.board !== undefined ? r.board : undefined,
          figures: Array.isArray(r.figures) ? r.figures : undefined,
          diagrams: Array.isArray(r.diagrams) ? r.diagrams : undefined,
          images: Array.isArray(r.images) ? r.images : undefined,
          knowledgePoint: r.knowledgePoint ?? null,
          knowledgePoints: Array.isArray(r.knowledgePoints) ? r.knowledgePoints : undefined,
          confirmCheck: r.confirmCheck ?? null,
          peerTriggered: r.peerTriggered === true,
          peerMessage: r.peerMessage ?? null,
          peerStrategy: r.peerStrategy ?? null,
          peerFollowUpQuestions: Array.isArray(r.peerFollowUpQuestions) ? r.peerFollowUpQuestions : undefined,
          isCompletion: r.isCompletion === true,
          closureProposal: r.closureProposal ?? null,
          reArmed: Boolean(reArmed),
        });
      }
      clearDraft();
      // 流式路径的卡片收起由 onJudgement 的判定窗负责；非流式回退没有 judgement，从这里起算。
      // 有换题面重答卡时优先挂新卡（清掉可能还在走的判定窗收起 timer）。
      if (reArmed) {
        window.clearTimeout(checkpointCloseTimer);
        checkpoint.value = reArmed;
        checkpointFeedback.value = '';
        checkpointPassed.value = false;
        checkpointSubmitting.value = false;
        selectedOptions.value = [];
        answerText.value = '';
      } else if (!judgementArrived && r.passed === true) {
        scheduleCardCollapse();
      }
    } catch (e: unknown) {
      if (isCheckpointAlreadyHandled(e)) {
        // 服务端已消费 / 已作废 / 响应丢失后重试（「理解检查不存在或已处理」= 404 语义）：
        // 不算失败——受控收卡 + 向前同步 revision，用一句「翻篇」把状态说清，不弹错。
        resetCheckpointUi();
        clearDraft();
        await resyncSessionRevision();
        toast.info('这道题已经翻篇了，我们接着往下');
      } else {
        // 判错路径已经「上锁 + 只有继续按钮」，若此后流断掉（讲解没到 final），
        // 必须把讲解中状态清掉，否则状态行会一直挂着（子代理回归走查发现的边界）。
        // 对错已由代码裁决得到，保留它即可。
        if (judgementArrived) {
          checkpointStreaming.value = false;
          // 卡片已在判定窗内收起，讲解没送达这件事由 toast 单说一次，不再往卡片回写文本
          // （2026-11-02：卡片只报判定；回写会让一个已经不存在的卡片复活一句话）
          if (checkpoint.value) {
            checkpointFeedback.value = checkpointPassed.value ? '回答正确，可继续。' : '这道没答对，可继续。';
          }
          toast.info('导师讲解没能送达，对错判定不受影响，可继续。');
        } else {
          /* 看门狗/传输中断且一条判定都没到：先按数据库对账——判分回合可能已经完成，
             只是最后一段流丢了。对上了就直接展示已落库的答案与判词，不再让用户
             「刷新一下才看得到」；没对上才落回可重试的失败态。 */
          // 服务端带内 error（已即时拒绝）保留原文，别把真实原因吞成通用「再试一次」。
          const errInfo = extractApiError(e);
          const serverMessage = errInfo.serverError && errInfo.message.trim()
            ? errInfo.message.trim()
            : '';
          checkpointFeedback.value = '正在同步判分结果…';
          const recovered = await onStallReconcile?.();
          if (recovered) {
            checkpointFeedback.value = '';
            clearDraft();
            toast.info('已同步判分结果');
          } else {
            checkpointFeedback.value = serverMessage ? `提交失败：${serverMessage}` : '提交失败，再试一次';
          }
        }
      }
    } finally {
      checkpointPending.value = false;
      checkpointStreaming.value = false;
    }
  }

  async function skipCheckpoint() {
    if (completed.value || !checkpoint.value || !session.value || typing.value || checkpointPending.value || checkpointSubmitting.value) return;
    // 必答检查点没有跳过出口：模板不渲染「跳过」按钮，这里兜底拦截
    // Esc 等旁路，防止绕过后端「跳过」计数
    if (checkpoint.value.allowSkip === false) return;
    const cp = checkpoint.value;
    const sessionAtSkip = session.value;
    clearDraft();
    checkpoint.value = null;
    checkpointPending.value = true;
    try {
      const r = await aiTeachingAPI.submitCheckpoint(session.value.sessionId, cp.id, { skip: true }, session.value.revision);
      // 会话已被替换（重新开课）时不再回写：旧会话的 revision 写到新会话上必 409
      if (session.value === sessionAtSkip) {
        session.value.revision = typeof r?.revision === 'number' ? r.revision : session.value.revision + 1;
      }
    } catch (e: unknown) {
      toast.error(extractApiError(e, '跳过检查点失败').message);
      // 失败恢复检查点，允许用户重试或改作答
      checkpoint.value = cp;
    } finally {
      checkpointPending.value = false;
    }
  }

  /** 卸载清理：通过后的自动收起 timer */
  function disposeCheckpoint() {
    window.clearTimeout(checkpointCloseTimer);
  }

  return {
    checkpoint, selectedOptions, answerText, checkpointFeedback, checkpointPassed,
    checkpointPending, checkpointSubmitting, checkpointStreaming, lastSettledReply, lastAnswerEcho,
    sessionMistakes,
    toggleOption, dismissCheckpoint, submitCheckpoint, skipCheckpoint, disposeCheckpoint
  };
}
