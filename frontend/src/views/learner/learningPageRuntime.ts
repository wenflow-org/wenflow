/**
 * 课堂页运行时容器（`V2LearningPage.vue` 脚本拆分的地基，2026-12-15）。
 *
 * 拆分前所有状态都摊在 2800 行 SFC 的顶层，于是「Derived 需要 Session 的 extensionMode、
 * Session 又需要 Turn 的 applyTurnResult」这类互相前置依赖，只要按职责切成多个组合式就必然
 * 形成 import 环。这里把两件事固定下来：
 *
 * 1. {@link createLearningPageRuntime} 是整个页面**唯一**的可变状态容器：所有 ref 与跨模块共享的
 *    `let`（`streamAbort` / 开课卡死计时器）在装配期创建一次，各组合式通过参数接收同一个容器，
 *    彼此之间不 import、不共享模块级变量；
 * 2. {@link LearningPageLinks} 是唯一的「向前引用」通道：后装配的模块把自己的入口函数登记进来，
 *    先装配的模块在事件回调里经 `links` 调用（回调都发生在 setup 之后，不会命中未装配窗口）。
 *
 * 容器本身不含业务判断：不请求、不改写状态、不读 DOM；它只是「页面这一屏的状态 + 跨模块出口」。
 */
import { computed, ref, type ComputedRef, type Ref } from 'vue';
import type { RouteLocationNormalizedLoaded, Router } from 'vue-router';
import type {
  ExitTicket,
  KnowledgePointStatus,
  LessonContract,
  LessonPhaseSummary,
  LessonReport,
  MessageResult,
  TeachingClosureProposal,
  TeachingSession,
} from '@/api/aiTeaching';
import type { ChatImage, ChatMsg, ChatSupplement, TeachingDiagram, TeachingFigure } from './learningChat';
import type { PeerChatItem } from './usePeerAssistant';

/** 后端会话句柄：revision 每次回合/暂停/恢复都会推进，是所有写请求的乐观锁 */
export interface TeachingSessionRef {
  sessionId: string;
  revision: number;
}

/** 本节在当前阶段的序号（「第 N / M 节」）；数据缺失时为 null（不渲染、不猜） */
export interface StageProgress {
  index: number;
  total: number;
}

/** 教学配图放大层（窄屏列宽会把图压到 ~160px，点击看原图） */
export interface VisualZoom {
  url: string;
  caption?: string | null;
}

/** 开场景卡片（后端 session.scene）的字段；其余字段由子组件按需透传 */
export interface OpeningScenePayload {
  kind?: string;
  recap?: {
    summary?: string;
    relation?: string;
    sourceTitle?: string;
    unresolved?: string[];
  };
  mastery?: Array<{
    stage: number;
    title: string;
    state: string;
    completedTasks?: number;
    totalTasks?: number;
  }>;
}

/** 知识点行：接口契约只给 name/status/progress，页面另读 id/kcId 做独立证据比对 */
export type KnowledgePointRow = KnowledgePointStatus & {
  id?: string;
  kcId?: string;
};

/** 课堂支线（停车区）状态：回合响应与恢复会话 artifacts 同一形状 */
export interface BranchInfo {
  kind: string;
  need: string;
  active: string | null;
  remaining: number;
  parkingLot: Array<{ at: string; topic: string; studentWords?: string | null }>;
}

/** 讲完一个点后的动态确认动作组（teaching-turn 的 confirmCheck） */
export interface ConfirmCheck {
  prompt: string;
  actions: Array<{ label: string; message: string }>;
}

/** 结算门禁（409）常驻提示：不是通知，是前置条件，必须留到用户真的做完 */
export type SettleGateAction = 'composer' | 'checkpoint' | 'dismiss';

export interface SettleGate {
  code: string;
  title: string;
  message: string;
  /** 按 409 原因细分的引导：为什么又被拦 + 现在该做什么 */
  guide?: string;
  action: SettleGateAction;
  actionLabel: string;
  /** 服务端 409 亲口拒绝（finish catch）才算 true：这类门禁不能被本地的检查点收卡顺手清掉 */
  server?: boolean;
}

/** 结算动作：end_only 不计入完成 */
export type FinishAction = 'complete_task' | 'end_only' | 'complete_review';

export interface FinishOptions {
  enterEvaluation?: boolean;
  confirmOpenQuestion?: boolean;
}

/** 课堂页消息气泡（applyTurnResult 收到的待定型气泡） */
export interface TurnBubble {
  role: string;
  text: string;
  confusion?: unknown[];
  images?: ChatImage[];
  diagrams?: TeachingDiagram[];
  figures?: TeachingFigure[];
  supplement?: ChatSupplement;
}

/** 回合响应：`MessageResult` 之外，页面还读两项未进接口契约的载荷字段 */
export interface TurnPayload extends MessageResult {
  activeHypothetical?: boolean;
  supplementaryMaterial?: ChatSupplement | null;
}

/**
 * 跨模块出口（后绑定）。装配顺序：stage → session → turn → settlement → lifecycle。
 * 早期模块需要晚期模块的能力时只能经这里调用，从而避免模块之间相互 import。
 */
export interface LearningPageLinks {
  /** turn：应用一轮教学回合的完整返回（session 的续讲通道在运行时调用） */
  applyTurnResult(r: TurnPayload, aiMsg?: TurnBubble): Promise<void>;
  /** settlement：结算 / 结束 / 重开（回合完课信号、检查点完课信号、收束卡接受都经它落地） */
  finish(action: FinishAction, opts?: FinishOptions): Promise<void>;
  /** settlement：契约缺口时「继续练习」——针对缺口 KC 发一条练习请求，真的再开一轮 */
  continuePractice(): Promise<void>;
  /** session：检查点讲解气泡复用流式气泡机制 */
  appendExplanationDelta(delta: string): void;
  settleExplanation(fullText: string): void;
  /** session：以数据库为准对账（检查点提交流中断时的兜底） */
  reconcileFromServer(): Promise<boolean>;
  /** turn：假设推演态回合后异步判定的补拉 */
  scheduleHypotheticalRefresh(): void;
  /** session：伴学浮窗（检查点回合与小测提交回合的触发同一入口） */
  pushPeerItem(item: PeerChatItem): void;
  openPeerByTrigger(): void;
}

function notWired(name: string): Error {
  return new Error(`课堂页运行时尚未装配 ${name}`);
}

/** 页面这一屏的全部可变状态 */
export interface LearningPageRuntime {
  /* ---------- 路由 / 环境 ---------- */
  route: RouteLocationNormalizedLoaded;
  router: Router;
  online: Ref<boolean>;
  taskId: ComputedRef<string>;
  isReviewMode: ComputedRef<boolean>;

  /* ---------- 页面身份 ---------- */
  taskTitle: Ref<string>;
  pathName: Ref<string>;
  /** 本课真实预计学习时长（分钟，任务 subtasks.estimatedMinutes 单源；缺失=不显示，不编造） */
  taskEstimatedMinutes: Ref<number | null>;
  stageProgress: Ref<StageProgress | null>;
  pathId: Ref<string>;
  /** 联网补充资料开关（闭卷模式）：开课时固化进会话，改动对下一节生效 */
  webSupplementAllowed: Ref<boolean>;

  /* ---------- 会话 ---------- */
  session: Ref<TeachingSessionRef | null>;
  /**
   * 流式发送中的 AbortController（跨模块唯一持有）：离页 / 结算 / 重开都要中止它，
   * 触发后端 res close 止损上游生成。多个模块读写同一个槽，所以留在容器里而不是模块内。
   */
  streamAbort: AbortController | null;
  initing: Ref<boolean>;
  initError: Ref<string>;
  initRetrying: Ref<boolean>;
  /** 已等待较久（≥BOOT_LONG_WAIT_SECONDS）：才给「重新尝试」出口（2026-12-22 r15） */
  initStuck: Ref<boolean>;
  /** 已等待一会儿（≥BOOT_SLOW_NOTE_SECONDS）：只温和说明仍在生成，不当失败（r15） */
  initSlow: Ref<boolean>;
  /** 开课已等待秒数（真实计时）：准备卡显示耗时（2026-12-20 r3） */
  initWaitSeconds: Ref<number>;
  /** initing 卡死出口的计时器句柄（boot 与卸载清理两处读写） */
  initStuckTimer: number;

  /* ---------- 输入与动作 ---------- */
  typing: Ref<boolean>;
  actionBusy: Ref<boolean>;
  finalizing: Ref<boolean>;
  input: Ref<string>;
  composerEl: Ref<HTMLTextAreaElement | null>;
  visualZoom: Ref<VisualZoom | null>;

  /* ---------- 消息流 ---------- */
  msgs: Ref<ChatMsg[]>;
  quickReplies: Ref<string[]>;
  postQuizReplies: Ref<string[]>;
  openingQuestion: Ref<string>;
  openingScene: Ref<OpeningScenePayload | null>;
  openingSceneDone: Ref<boolean>;
  sceneCollapsed: Ref<boolean>;

  /* ---------- 课堂状态 ---------- */
  knowledgePoints: Ref<KnowledgePointRow[]>;
  lessonContract: Ref<LessonContract | null>;
  lessonReport: Ref<LessonReport | null>;
  lessonPhase: Ref<LessonPhaseSummary | null>;
  hypotheticalActive: Ref<boolean>;
  exitTicket: Ref<ExitTicket | null>;
  branchInfo: Ref<BranchInfo | null>;
  lastTaughtPoint: Ref<string>;
  assessTarget: Ref<{ name: string } | null>;
  confirmCheck: Ref<ConfirmCheck | null>;
  checkpointWalkedPast: Ref<boolean>;

  /* ---------- 结算 ---------- */
  completed: Ref<boolean>;
  settleBlock: Ref<SettleGate | null>;
  closureProposal: Ref<TeachingClosureProposal | null>;
  closureDeclinedRevision: Ref<number | null>;
  finishAction: Ref<FinishAction | null>;
  wrapupText: Ref<string>;
  finishStats: Ref<Array<{ label: string; value: string | number }>>;
  lessonStartedAt: Ref<number>;
  evaluationUrl: Ref<string>;
  resumedNotice: Ref<boolean>;

  /* ---------- 检查点锚点 ---------- */
  checkpointEl: Ref<HTMLElement | null>;
  checkpointAttention: Ref<boolean>;

  /* ---------- 模式 ---------- */
  extensionMode: Ref<boolean>;

  /** 跨模块出口（见 LearningPageLinks） */
  links: LearningPageLinks;
}

/** 请求失败时的错误信封（axios 风格；业务错误码在 response.data.error.code） */
export interface AppRequestError {
  message?: string;
  code?: string;
  response?: {
    status?: number;
    data?: { error?: { code?: string; message?: string } | string };
  };
}

/** 开课时固化的模式标记：URL 上 `?mode=extension` 即延伸课 */
export const WEB_SUPPLEMENT_KEY = 'wenflow_allow_web_supplement';

export function createLearningPageRuntime(input: {
  route: RouteLocationNormalizedLoaded;
  router: Router;
  online: Ref<boolean>;
  /** 联网补充开关的初始值（localStorage 读取放在调用方，容器不碰存储） */
  webSupplementAllowed: boolean;
  /** 延伸模式初值（route.query.mode === 'extension'） */
  extensionMode: boolean;
}): LearningPageRuntime {
  const { route, router, online } = input;
  const taskId = computed(() => String(route.params.taskId || ''));
  const isReviewMode = computed(() => route.query.mode === 'review');
  return {
    route,
    router,
    online,
    taskId,
    isReviewMode,

    taskTitle: ref(''),
    pathName: ref(''),
    taskEstimatedMinutes: ref<number | null>(null),
    stageProgress: ref<StageProgress | null>(null),
    pathId: ref(''),
    webSupplementAllowed: ref(input.webSupplementAllowed),

    session: ref<TeachingSessionRef | null>(null),
    streamAbort: null,
    initing: ref(true),
    initError: ref(''),
    initRetrying: ref(false),
    initStuck: ref(false),
    initSlow: ref(false),
    initWaitSeconds: ref(0),
    initStuckTimer: 0,

    typing: ref(false),
    actionBusy: ref(false),
    finalizing: ref(false),
    input: ref(''),
    composerEl: ref<HTMLTextAreaElement | null>(null),
    visualZoom: ref<VisualZoom | null>(null),

    msgs: ref<ChatMsg[]>([]),
    quickReplies: ref<string[]>([]),
    postQuizReplies: ref<string[]>([]),
    openingQuestion: ref(''),
    openingScene: ref<OpeningScenePayload | null>(null),
    openingSceneDone: ref(false),
    sceneCollapsed: ref(false),

    knowledgePoints: ref<KnowledgePointRow[]>([]),
    lessonContract: ref<LessonContract | null>(null),
    lessonReport: ref<LessonReport | null>(null),
    lessonPhase: ref<LessonPhaseSummary | null>(null),
    hypotheticalActive: ref(false),
    exitTicket: ref<ExitTicket | null>(null),
    branchInfo: ref<BranchInfo | null>(null),
    lastTaughtPoint: ref(''),
    assessTarget: ref<{ name: string } | null>(null),
    confirmCheck: ref<ConfirmCheck | null>(null),
    checkpointWalkedPast: ref(false),

    completed: ref(false),
    settleBlock: ref<SettleGate | null>(null),
    closureProposal: ref<TeachingClosureProposal | null>(null),
    closureDeclinedRevision: ref<number | null>(null),
    finishAction: ref<FinishAction | null>(null),
    wrapupText: ref(''),
    finishStats: ref<Array<{ label: string; value: string | number }>>([]),
    lessonStartedAt: ref(Date.now()),
    evaluationUrl: ref(''),
    resumedNotice: ref(false),

    checkpointEl: ref<HTMLElement | null>(null),
    checkpointAttention: ref(false),

    extensionMode: ref(input.extensionMode),

    links: {
      applyTurnResult: () => Promise.reject(notWired('applyTurnResult')),
      finish: () => Promise.reject(notWired('finish')),
      continuePractice: () => Promise.reject(notWired('continuePractice')),
      appendExplanationDelta: () => { throw notWired('appendExplanationDelta'); },
      settleExplanation: () => { throw notWired('settleExplanation'); },
      reconcileFromServer: () => Promise.reject(notWired('reconcileFromServer')),
      scheduleHypotheticalRefresh: () => { throw notWired('scheduleHypotheticalRefresh'); },
      pushPeerItem: () => { throw notWired('pushPeerItem'); },
      openPeerByTrigger: () => { throw notWired('openPeerByTrigger'); },
    },
  };
}

/** 后端 `startSession` 系列响应的实际形状：TeachingSession + 课堂页额外消费的字段 */
export interface SessionStartPayload extends Omit<TeachingSession, 'mode'> {
  mode?: 'new' | 'resumed' | 'review' | 'completed' | 'extension' | 'first';
  scene?: OpeningScenePayload | null;
  activeHypothetical?: boolean;
  exitTicket?: ExitTicket | null;
  branch?: BranchInfo | null;
}

/** 任务详情（`GET /learning/tasks/:id`）：页面只回填标题/路径名与本阶段序号 */
export interface TaskDetailPayload {
  title?: string;
  displayLabel?: string;
  /** 本课真实预计学习时长（分钟，subtasks.estimatedMinutes）；缺失=不显示，不编造 */
  estimatedMinutes?: number | null;
  pathTitle?: string;
  learningPathTitle?: string;
  learningPathId?: string;
  pathId?: string;
  learningPath?: { id?: string; title?: string };
  milestones?: { subtasks?: Array<{ id?: string }> };
  milestone?: { subtasks?: Array<{ id?: string }> };
  week?: { subtasks?: Array<{ id?: string }> };
}
