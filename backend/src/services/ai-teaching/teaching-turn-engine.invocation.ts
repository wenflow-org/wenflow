/**
 * 教学回合引擎 · 阶段 3（invokeTeachingSkill）：
 * 装配教学回合输入并调用 teaching-turn（含学生链接/补充材料围栏与同轮复调），
 * 产出原始模型输出、运行时信封与补充材料同步结果。
 */
import { logger } from '../../utils/logger';
import { executeSkill } from '../../skills';
import { teachingTurnAgentDefinition } from '../../skills/teaching-turn';
import { } from './KnowledgeStateService';
import {
  MAX_EXIT_TICKET_ATTEMPTS,
} from './lesson-contract';
import { fenceLearnerMessagesForModel, fenceUntrustedValue } from './input-fence';
import { withoutPeerSideChat } from './teaching-main-transcript';
import {
  fetchSupplementMaterialSync,
  supplementStatusForScenario,
  supplementSyncPlan,
  buildSupplementPayload,
  type SupplementSlot,
  type SupplementSyncOutcome,
} from './teaching-supplement.service';
import { isPluginEnabledSync } from '../plugins/plugin-states.service';
import { getRequestContext } from '../../gateway/api-gateway/context';
import type { AgentOutput } from '../../agents/protocol';
import { CHECKPOINT_MAX_ATTEMPTS } from './checkpoint-shared';
import {
  isCheckpointRetryCoolingDown,
  hasOnlyAlreadyFailedGaps,
} from './teaching-checkpoint';
import {
  withTimeoutSignal,
} from './teaching-classroom-flow';

import { boardPromptInputForTeacher } from './board-state';
import { isInteractiveBoardEnabled } from './teaching-board-design.service';
import { shouldDeferWholeStructureFigure } from './visual-planner';
import {
  buildTeachingTurnInput,
  extractTeachingOutput,
  extractTeachingPromptDebug,
} from './teaching-turn-shared';
import { emitSupplementProgress } from './teaching-turn-engine.progress';
import { recallTopicPackExcerptsForTurn } from './teaching-context-materials';
import type { TeachingKnowledgePointState } from './TeachingSessionRepository';
import type {
  TeachingTurnInvokedState,
  TeachingTurnPhaseState,
} from './teaching-turn-engine.types';

export interface WidgetOpportunityResult {
  suggested: true;
  preferredKind: 'viewpoint-clash' | 'criteria-matrix' | 'param-explorer';
  reason: string;
}

export function resolveWidgetOpportunity(params: {
  routingV2Enabled?: boolean;
  emitCheckpoint?: boolean;
  pendingCheckpoint?: boolean;
  hasCheckpointVerdict?: boolean;
  previousTeachingAssistantCount: number;
  phase?: string | null;
  phaseProfile?: string | null;
  turnDirectiveSource?: string | null;
  roteParaphrase?: boolean;
  hasTaskMaterial?: boolean;
  taskType?: string | null;
  recentMessages: Array<{ role?: string; figures?: unknown[] }>;
}): WidgetOpportunityResult | null {
  const enabled = params.routingV2Enabled ?? (process.env.TEACHING_ROUTING_V2 !== '0');
  if (!enabled) return null;
  if (params.emitCheckpoint || params.pendingCheckpoint || params.hasCheckpointVerdict) return null;
  if (params.previousTeachingAssistantCount < 1) return null;
  if (params.phase === 'orient' || params.phase === 'close') return null;
  if (params.turnDirectiveSource === 'emotionalDistress') return null;

  const recentAssistant = params.recentMessages.filter((m) => m.role === 'assistant').slice(-2);
  const inCooldown = recentAssistant.some((m) =>
    Array.isArray(m.figures) && m.figures.some((f) => {
      const fig = f as { board?: unknown; spec?: { interactiveBoard?: unknown } } | null;
      return fig?.board === false && Boolean(fig?.spec?.interactiveBoard);
    }));
  if (inCooldown) return null;

  if (params.turnDirectiveSource === 'challenge' || params.roteParaphrase === true || params.phaseProfile === 'dialogue') {
    return {
      suggested: true,
      preferredKind: 'viewpoint-clash',
      reason: '本轮适合用双观点交锋卡请学生选边并指出击穿证据',
    };
  }
  if (params.hasTaskMaterial && ['diagnose', 'deconstruct', 'acquire'].includes(String(params.taskType || ''))) {
    return {
      suggested: true,
      preferredKind: 'criteria-matrix',
      reason: '本轮有具象样本与判据，适合用对照标尺微组件展开对比',
    };
  }
  return null;
}

export async function invokeTeachingSkill(ctx: TeachingTurnPhaseState): Promise<TeachingTurnInvokedState> {
  const { sessionId, session, message, options, context, updatedMessages, previousTeachingState, sessionArtifacts, previousLessonReport, frozenKnowledgeState, submittedCheckpointAttempts, checkpointCorrectAnswer, exitTicketVerdict, exitTicketAttempts, exitTicketCorrectAnswer, phaseView, promptPrecheck, precheck, schemaHypothesis, independentGapKcs, previousTeachingAssistantCount, supplementPromotion, resumedEvent, visualOpportunity, boardForTurn, anchorTarget, linkPlan, studentLinkOutcome } = ctx;
  const turnInput = await buildTeachingTurnInput({
    ...session,
    // 断线续讲：把 session-resumed 追加进本轮可见事件（非续讲回合不带该键，行为不变）。
    ...(resumedEvent
      ? {
          teachingState: {
            ...previousTeachingState,
            classroomEventHistory: [
              ...(Array.isArray(previousTeachingState.classroomEventHistory)
                ? previousTeachingState.classroomEventHistory
                : []),
              resumedEvent,
            ],
          },
        }
      : {}),
    // B2/Q14：喂给模型前对学习者消息做输入围栏（正常文本原样；疑似注入被打标为不可信数据）。
    // 落库消息保持原文（见上方 updatedMessages），因此这里传的是围栏后的浅拷贝。
    // 伴学是独立于导师的 side-chat（peer:true）：落库/回放都保留，但主导师模型输入不能把它当
    // 学员主回答或自己的历史回复（否则老师可能误读“学生已答/自己已问”，并污染教学轮次）。
    messages: fenceLearnerMessagesForModel(withoutPeerSideChat(updatedMessages)),
    // 模型可见的看板投影（F1 修复轮 b）：evidenceSource 是服务端权威标注，只落库不进提示词
    //（提示词载荷与修复前逐字节一致，也避免模型回显该字段）。
    knowledgeState: frozenKnowledgeState.map((point: TeachingKnowledgePointState) => ({
      name: point.name,
      status: point.status,
      progress: point.progress,
    })),
  }, context, {
    anchorTarget,
    // 检查点作答回合：把**客观裁决**显式送进本轮输入（报告 #14），让老师反馈口径与系统记录一致。
    // 2026-12-07：此前只注入 judgedBy==='code'；简答题升级到 model-rubric 语义复核后，复核负裁决
    // 不进这里（checkpointVerdict=null），老师按自己的判断写「答对了」，与存档 passed=false 打架。
    // 但也不能把 model-reference 当权威：它是「无答案键 → 模型自评掌握度」的弱信号，老师称学生答对
    // 时它常因知识点尚未晋升而判 false，拿它去压制老师会把一次正确回答硬说成错。故：
    // code（答案键）/ model-rubric（语义复核）→ 注入；model-reference（无答案键）→ 不注入。
    checkpointVerdict: options.checkpointJudgement
      && options.checkpointJudgement.judgedBy !== 'model-reference'
      ? {
          passed: options.checkpointJudgement.passed,
          detail: options.checkpointJudgement.detail ?? null,
          ...((options.checkpointJudgement.passed || submittedCheckpointAttempts >= CHECKPOINT_MAX_ATTEMPTS) && checkpointCorrectAnswer
            ? { correctAnswer: checkpointCorrectAnswer }
            : {}),
        }
      : null,
    exitTicketVerdict: exitTicketVerdict
      ? {
          ...exitTicketVerdict,
          // 2026-12-08：与课内检查点同一口径（见上面 checkpointVerdict 的注入条件）——
          // 答案键只在「答对 / 重答次数用尽」时才交给老师。此前终检路径无条件透传：
          // 学生还有一次重答机会时老师手里就握着正确答案，等于把泄底通道留在终检这条
          // 最该干净的路径上（与 checkpoint-feedback-guard 的 P0-1 同域）。
          ...((exitTicketVerdict.passed
            || exitTicketAttempts >= MAX_EXIT_TICKET_ATTEMPTS)
            && exitTicketCorrectAnswer
            ? { correctAnswer: exitTicketCorrectAnswer }
            : {}),
        }
      : null,
    ...(phaseView
      ? { emitCheckpoint: phaseView.emitCheckpoint, lessonPhase: phaseView }
      : {}),
    // 契约缺证据时必须给一次落证据的机会：常规节奏闸门按「当前焦点已考过/已收口」关闭，
    // 真课里就出现「核心 KC 缺独立证据、老师只能在正文里口头提问、证据永不落账」的死结。
    // 阶段协议下出题时机只有阶段机一个权威：forceCheckpoint 旁路不参与（它正是「小测跑步机」的发动机）。
    precheck: promptPrecheck,
    // 行为仲裁（不出题 / 材料可见性 / 掌握锁）用原始判定：模型给的确定值，shadow 也生效。
    behaviorPrecheck: precheck,
    activeHypothetical: schemaHypothesis.active,
    forceCheckpoint: !phaseView
      && previousLessonReport?.met === false
      && !previousTeachingState.pendingCheckpoint
      && ((Array.isArray(previousLessonReport.missingKcs) && previousLessonReport.missingKcs.length > 0)
        || independentGapKcs.length > 0)
      && previousTeachingAssistantCount >= 2
      // 2026-11-24 真跑复盘：刚判错就换题重测同一 KC（intervention 里也一样）会让课堂变成审讯。
      // 契约补证仍要落，但至少先让教师把「为什么错」讲两轮——冷却期由 checkpointHistory 的判错时刻计算。
      && !isCheckpointRetryCoolingDown(session, previousTeachingState)
      // 更强一层：唯一缺口就是刚判错的那个 KC 时，再测也拿不到「独立证据」（学生已被讲解/纠错），
      // 只会无限追打。此时停手，让本节 met=false 诚实收口，独立验证留给下一节。
      && !hasOnlyAlreadyFailedGaps([
        ...(Array.isArray(previousLessonReport.missingKcs) ? previousLessonReport.missingKcs : []),
        ...independentGapKcs,
      ], previousTeachingState),
  });
  // 教师补充材料（批次 E）：上一轮请求已入库 → 本轮把就绪载荷送进 scenario（模型可引用出处讲）。
  // 未就绪/刚过期 → 诚实回执 supplementStatus（supplementStatusForScenario）：此前零注入，
  // 学生秒回时老师只能「装失忆」，过期则静默吞掉承诺、永不交代（2026-11-22 切口 C）。
  if (supplementPromotion.payload) {
    // T7-01：网页采集的补充材料是外部文本（数据不是指令）——命中注入信号时包 UNTRUSTED 边界。
    (turnInput.scenario as Record<string, unknown>).supplementaryMaterial = fenceUntrustedValue(supplementPromotion.payload);
  } else if (context.topicPackId && message) {
    // 2026-12-26 Topic Pack v2：专题路径在学生实质追问时，按需从包内已有缓存向量的其它资料补充检索 ≤2 段，
    // 复用 supplementaryMaterial 动态尾部槽位（不击穿 KV 前缀缓存；非专题路径零执行）。
    const topicRag = await recallTopicPackExcerptsForTurn({
      topicPackId: context.topicPackId,
      query: message,
      excludeMaterialIds: (context.activeTaskMaterialExcerpts || []).map((item) => item.materialId),
    });
    if (topicRag) {
      (turnInput.scenario as Record<string, unknown>).supplementaryMaterial = fenceUntrustedValue({
        topic: topicRag.topic,
        source: topicRag.source,
        excerpt: topicRag.excerpt,
      });
    }
  }
  const supplementStatus = supplementStatusForScenario(
    supplementPromotion,
    sessionArtifacts.supplement as SupplementSlot | undefined
  );
  if (supplementStatus) {
    (turnInput.scenario as Record<string, unknown>).supplementStatus = supplementStatus;
  }
  // 教学配图时机（代码裁决 → **显式**送进本轮输入）：上一轮画了字符结构 / 学生在描述位置 /
  // 当前任务本身就是结构化关系 → 本轮给模型一次出图机会。
  // 为什么必须显式送：实测埋在 2 万字 system prompt 里的规则会被忽略，写进本轮输入才生效。
  // 阶段协议下板书已在屏幕上时不再给「出图时机」：老师的一次性配图本来就会让位给常驻板（见下方 figure 分支），
  // 再塞一个出图信号只会让它白写一张 figure、或在正文里依赖一张不会出现的图。
  // 但「整课结构图」在点名/建构阶段不给机会：这一阶段正在一段一段建，预先画全图等于剧透后几段
  // 的关系（分段/时间邻近都破了）。等整合/迁移/审错再给，才是一张总结图。
  const deferWholeStructureFigure = shouldDeferWholeStructureFigure({
    phase: phaseView?.state.phase ?? null,
    hasBoard: Boolean(boardForTurn),
    reason: visualOpportunity?.reason ?? null,
  });
  const opportunityForTurn = deferWholeStructureFigure ? null : visualOpportunity;
  if (deferWholeStructureFigure) {
    logger.info('[AITeaching] 点名/建构阶段不给整课结构图机会（防剧透，留到整合后）', {
      sessionId: session.id,
      taskId: session.taskId,
      phase: phaseView?.state.phase ?? null,
    });
  }
  if (opportunityForTurn && !(phaseView && boardForTurn)) {
    (turnInput as { visualOpportunity?: typeof visualOpportunity }).visualOpportunity = opportunityForTurn;
  }
  // 白板上下文：**每轮都注入**——有板时是「板上写了什么」，没板时是一句正向的
  // 「本任务暂无板书，不要提及或假设任何图」（2026-11-03 心理学走查 S3-3）。
  // 为什么没板也要说话：提示词里「无 boardContext 则禁止看图指代」埋在 system prompt 里，
  // 真人走查实测会被忽略——模型靠"字段缺席"自己推断不出限制，于是假设有一块板并描述它的
  // 排布（一手「两栏」、一手「两个圈」）。正向告知写进本轮输入才生效。
  // 语义不翻转：figure/diagram 丢弃闸看的是 `board` 真值；提示词侧已按内容判（2026-11-03，rule15）；
  // #244 起文案与校验器信号同源（boardReachesStudent：degenerate 首版板永不下发，不得声称有板）。
  Object.assign(turnInput, boardPromptInputForTeacher(boardForTurn));
  if (isInteractiveBoardEnabled()) {
    (turnInput as unknown as Record<string, unknown>).boardCapabilities = '左栏白板默认只承载 Typed knowledgeCanvas 整课地图（无全局图时左栏直出本课材料）；当轮结构对照与微交互（viewpoint-clash / criteria-matrix / text-anatomy / param-explorer / step-stepper / hypothesis-toggle / case-switcher）统一由导师通过 interactiveWidget 字段按需内联产出（需含 schema:"interactive-board/v1"）。严禁回复「给不了交互组件/不支持对比卡」，请按需直接产出。';
  }
  const widgetOpportunity = resolveWidgetOpportunity({
    emitCheckpoint: Boolean(turnInput.controls?.emitCheckpoint),
    pendingCheckpoint: Boolean((previousTeachingState as { pendingCheckpoint?: unknown } | null)?.pendingCheckpoint),
    hasCheckpointVerdict: Boolean(turnInput.controls?.checkpointVerdict),
    previousTeachingAssistantCount,
    phase: phaseView?.state.phase ?? null,
    phaseProfile: phaseView?.state.profile ?? null,
    turnDirectiveSource: turnInput.controls?.turnDirective?.source ?? null,
    roteParaphrase: precheck?.roteParaphrase === true,
    hasTaskMaterial: Boolean(context.taskMaterialPayload),
    taskType: context.taskType ?? null,
    recentMessages: updatedMessages as Array<{ role?: string; figures?: unknown[] }>,
  });
  if (widgetOpportunity && turnInput.controls) {
    turnInput.controls.widgetOpportunity = widgetOpportunity;
  }
  const learnerBoardState = options.interactionMeta?.boardState?.trim();
  if ((boardForTurn || isInteractiveBoardEnabled()) && learnerBoardState) {
    (turnInput as unknown as Record<string, unknown>).learnerBoardAction = fenceUntrustedValue({
      note: '学生在发言前刚在交互组件/白板上做了以下操作，可自然引用其当前选择、参数或切换的情境来接着讲解/追问',
      summary: learnerBoardState,
    });
  }
  // —— 学生贴链接·回合前预抓（2026-11-23，DeepSeek 调研 ③ 修正落法）——
  // URL 在调用模型前就能用正则确定性抽出：预抓（SSE reading-link 状态行）→ 注入本轮输入 →
  // **只调一次** teaching-turn（与 control.supplement 的二次调用不同路——那条路必须先答一轮
  // 才知道要不要搜；这条不需要）。独立配额（学生自带学习材料 ≠ 老师补料的每课 1 次）；
  // 闭卷/SSRF/配额不抓 → linkStatus 注入降级提示，老师明确说明而不是装没看见。
  let studentLinkPayload: { url: string; title: string; excerpt: string } | null = null;
  let studentLinkStatus: { status: string; url: string } | null = null;
  let studentLinkReadAttempted = false;
  if (linkPlan.action === 'read' && studentLinkOutcome) {
    studentLinkReadAttempted = true;
    if (studentLinkOutcome.ok && studentLinkOutcome.excerpt) {
      // T7-01：学生贴的链接抓回来的标题/摘录同样是外部文本，先围栏再注入。
      studentLinkPayload = fenceUntrustedValue({ url: studentLinkOutcome.url, title: studentLinkOutcome.title || '学生发来的链接', excerpt: studentLinkOutcome.excerpt });
      logger.info('[AITeaching] 学生链接已读取并注入本轮', {
        sessionId,
        url: studentLinkOutcome.url,
        durationMs: studentLinkOutcome.durationMs,
        chars: studentLinkOutcome.excerpt.length,
      });
    } else {
      studentLinkStatus = { status: studentLinkOutcome.code || 'unreadable', url: linkPlan.url };
      logger.info('[AITeaching] 学生链接读取失败，注入降级提示', {
        sessionId,
        url: linkPlan.url,
        code: studentLinkOutcome.code,
        durationMs: studentLinkOutcome.durationMs,
      });
    }
  } else if (linkPlan.action === 'skip' && (linkPlan.reason === 'closed-book' || linkPlan.reason === 'web-disabled' || linkPlan.reason === 'unsafe-url') && linkPlan.url) {
    studentLinkStatus = {
      status: linkPlan.reason === 'closed-book' ? 'closed-mode' : linkPlan.reason === 'web-disabled' ? 'web-disabled' : 'unsafe',
      url: linkPlan.url,
    };
  }
  if (studentLinkPayload) {
    (turnInput.scenario as Record<string, unknown>).studentLinkMaterial = studentLinkPayload;
  }
  if (studentLinkStatus) {
    (turnInput.scenario as Record<string, unknown>).linkStatus = studentLinkStatus;
  }
  // 教学回合 wall-clock 超时兜底：LLM 挂起时避免操作租约（2min + 30s 心跳续租）被占导致会话内所有操作 409 BUSY；
  // 超时走 releaseOperation + 客户端重试路径（revision 未递增，重试安全）。
  // 阈值对齐 platform_settings.aiReliability.defaultRequestTimeoutMs（300s）：
  // 旧值 90s 会误杀正常回合——教学回合含 2 次 LLM 调用（模拟器 + teaching-turn），上游慢时单次即可超 90s。
  // 175-3：必须用 withTimeoutSignal 把超时信号透传进 executeSkill（→ callPrompt → gateway）——
  // 旧写法 withTimeout 自建的 controller 无人消费，超时 reject 后底层模型调用仍在跑，而 finally 已经
  // releaseOperation，于是「租约已释放但仍在烧 token」，并发新请求会与幽灵回合双花同一份预算。
  const turnStartedAt = Date.now();
  // let（非 const）：补充材料同轮复调（下方 sync 块）成功时会把整个回合结果换成本轮二次调用产出
  let turnResult = (await withTimeoutSignal(
    (signal) => executeSkill(teachingTurnAgentDefinition, turnInput, {
      contextEnvelope: {
        schemaVersion: 'context-envelope/v1',
        principal: { userId: session.userId },
        // conversationId 双写教学会话 id（与 goal 链路「会话标识双写」同模式）：
        // 供 resolveCacheSessionKey 做前缀缓存会话亲和，缺省会退化为 agentId（全体用户共享暖前缀）。
        session: { sessionId: session.id, conversationId: session.id, taskId: session.taskId },
      },
      abortSignal: signal,
    }),
    300_000,
    'TEACHING_TURN_TIMEOUT: 教学回合执行超过 300 秒'
  )) as AgentOutput;
  if (!turnResult.success) {
    throw new Error(typeof turnResult.error === 'string' ? turnResult.error : turnResult.error?.message || 'TEACHING_TURN_FAILED');
  }

  let turnRuntimeEnvelope = turnResult?.runtimeEnvelope || null;
  let rawTeachingOutput = extractTeachingOutput(turnResult);
  let promptDebug = extractTeachingPromptDebug(turnResult);
  // —— 教师补充材料·同轮同步复调（2026-11-23 设计定稿，外审「隔轮异步违约」正解）——
  // 主路径：截获 control.supplement → 带硬预算同步采集（search→选源→fetch→入库，与备课采集
  // 同源裁决 + 防注入纪律）→ 成功则同轮二次调用融合（与下方算式修复块同形态：scenario 注入 +
  // 共享前缀 KV 缓存；restart 事件让前端清掉草稿改流式展示），第二段产出作为本轮正式回复，
  // 槽位直写 delivered。失败/超时/闭卷 → 什么都不换：草稿过渡句照常落轮，既有异步链
  //（后台采集 + 下轮晋升 + supplementStatus 诚实回执）原样兜底——昨天的诚实回执从主路径
  // 降级为兜底层，一层不废。
  let supplementSyncOutcome: SupplementSyncOutcome | null = null;
  let supplementSyncSlot: SupplementSlot | null = null;
  let supplementSyncPayload: ReturnType<typeof buildSupplementPayload> = null;
  {
    const firstRequest = rawTeachingOutput?.control?.supplement;
    // supplementSyncPlan 对空请求恒为 false；先判非空只为把 firstRequest 收窄成可用请求
    if (firstRequest && supplementSyncPlan(firstRequest, sessionArtifacts.supplement as SupplementSlot | undefined, sessionArtifacts, isPluginEnabledSync('web'))) {
      const syncStartedAt = Date.now();
      const topic = String(firstRequest.topic);
      emitSupplementProgress('searching', topic);
      const outcome = await fetchSupplementMaterialSync(session.userId, topic, String(firstRequest.query || topic));
      if (outcome.ok && outcome.materialId) {
        const payload = buildSupplementPayload(session.userId, outcome.materialId, topic);
        if (payload) {
          emitSupplementProgress('fusing', topic);
          // T7-01：同轮补充材料（网页采集）注入前做同样的疑似注入围栏。
          (turnInput.scenario as Record<string, unknown>).supplementaryMaterial = fenceUntrustedValue(payload);
          // recall 前重置 delta 消费位 + 发 restart：前端清掉草稿文本，改流式展示融合后的正式回复
          const streamRequest = getRequestContext()?.streamRequest;
          if (streamRequest) {
            streamRequest.consumed = false;
            streamRequest.onStream?.({ type: 'restart', attempt: 2 });
          }
          try {
            const recallResult = (await withTimeoutSignal(
              (signal) => executeSkill(teachingTurnAgentDefinition, turnInput, {
                contextEnvelope: {
                  schemaVersion: 'context-envelope/v1',
                  principal: { userId: session.userId },
                  session: { sessionId: session.id, conversationId: session.id, taskId: session.taskId },
                },
                abortSignal: signal,
              }),
              300_000,
              'SUPPLEMENT_RECALL_TIMEOUT: 补充材料融合重调超时'
            )) as AgentOutput;
            if (recallResult.success) {
              const fused = extractTeachingOutput(recallResult);
              if (fused?.reply) {
                turnResult = recallResult;
                turnRuntimeEnvelope = recallResult?.runtimeEnvelope || null;
                rawTeachingOutput = fused;
                promptDebug = extractTeachingPromptDebug(recallResult);
                supplementSyncOutcome = { ...outcome, ok: true, durationMs: Date.now() - syncStartedAt };
                supplementSyncPayload = payload;
                supplementSyncSlot = {
                  status: 'delivered',
                  topic,
                  query: String(firstRequest.query || topic),
                  requestedAt: new Date().toISOString(),
                  requestedTurn: updatedMessages.length,
                  deliveredTurn: updatedMessages.length,
                  materialId: payload.materialId,
                  materialTitle: payload.title,
                  sourceUrl: payload.sourceUrl,
                };
              }
            }
          } catch (error) {
            logger.warn('[AITeaching] 补充材料融合重调失败，按草稿过渡句放行（异步链兜底）', {
              sessionId,
              topic,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }
      }
      if (!supplementSyncOutcome) {
        supplementSyncOutcome = { ...outcome, ok: false, durationMs: Date.now() - syncStartedAt };
      }
      logger.info('[AITeaching] 补充材料同轮复调收口', {
        sessionId,
        topic,
        mode: supplementSyncOutcome.ok ? 'sync' : 'fallback',
        outcomeError: outcome.error ?? null,
        durationMs: supplementSyncOutcome.durationMs,
        materialId: outcome.materialId ?? null,
      });
    }
  }
  return Object.assign(ctx, { turnInput, supplementStatus, deferWholeStructureFigure, opportunityForTurn, studentLinkPayload, studentLinkStatus, studentLinkReadAttempted, turnStartedAt, turnResult, turnRuntimeEnvelope, rawTeachingOutput, promptDebug, supplementSyncOutcome, supplementSyncSlot, supplementSyncPayload });
}
