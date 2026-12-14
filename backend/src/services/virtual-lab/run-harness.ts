/**
 * 虚拟学习者 · 端到端跑数 harness 的**纯函数部分**（不触网、不读库，便于单测）。
 *
 * 背景（跑数脚本化提案 / 虚拟学习者跑数观察）：手工跑数反复要处理三件事，容易出错且难复现——
 *   ① 用**可丢弃**学习者跑（不污染真实画像/统计，跑完级联删除）；
 *   ② 路径尚未生成好时 `advance-day runTasks` 会返回 `started:false`，此时**不消耗模拟日**，
 *      应等就绪后重试同一天（跑数观察 Fix D：去掉"先推进再回滚"）；
 *   ③ 另一进程重启后端会掐断在途请求（ECONNRESET / 502 / 503），应**断点续跑**而不是从头再来。
 *
 * 本模块把上述判定固化为纯函数；HTTP/落库粘合见 `scripts/simulate-learner-e2e.ts`。
 */
import {
  buildFunctionalEvidence,
  classifyRunTerminal,
  normalizeStageScope,
  normalizeStageScopeName,
  type FunctionalEvidence,
  type RunOutcome,
  type RunStageScopeName,
  type StageScope,
} from '../../modules/virtual-lab/run-outcome';

export {
  buildFunctionalEvidence,
  classifyRunTerminal,
  normalizeStageScope,
  type FunctionalEvidence,
  type RunOutcome,
  type RunStageScopeName,
  type StageScope,
} from '../../modules/virtual-lab/run-outcome';

/** advance-day 一轮的处置分类 */
export type AdvanceKind =
  /** 当天确实上了课，模拟日已推进 */
  | 'advanced'
  /** 路径未就绪等原因没上课，模拟日**未消耗** → 等就绪后重试同一天 */
  | 'day-not-started'
  /** 传输/繁忙类问题（网络中断、租约忙、429/502/503/504）→ 退避重试 */
  | 'retryable'
  /** 会话已完成（终局，正常结束） */
  | 'completed'
  /** 会话已失败（终局） */
  | 'failed'
  /** 其它契约/参数错误（终局，需人看） */
  | 'fatal';

export interface AdvanceOutcome {
  kind: AdvanceKind;
  /** 本次请求的 HTTP 状态（0 = 网络中断），供调用方做 429 等差异化退避 */
  httpStatus: number;
  /** 模拟日（YYYY-MM-DD，UTC）；未知为 null */
  simulatedDay: string | null;
  /** 当天完成的课次数（响应里的 learning.chunks，未知为 null） */
  lessons: number | null;
  detail: string;
}

/** 会话阶段（终局判定） */
export type SessionPhase = 'active' | 'completed' | 'failed';

/**
 * 教学回合「模型抖动」暂停的识别（新发现问题 #3）。
 *
 * 与后端 `TEACHING_TURN_STEP_PAUSED` 标记（`runtimeStats.lastError`）以及 teaching-turn 的
 * 结构化校验失败码对应：这类失败是**可续跑暂停**，不是会话终局，harness 应重试同一天。
 */
const TEACHING_TURN_RETRYABLE_PATTERN = /TEACHING_TURN_STEP_PAUSED|TEACHING_TURN_(REPLY_MISSING|REQUIRED_BLOCK_MISSING|REPLY_COMPLETION_MISMATCH|OUTPUT_NOT_OBJECT|OUTPUT_INVALID)/i;

/** 文案/错误码是否表示"教学回合模型抖动（可重试同一天）"。 */
export function isRetryableTeachingPauseMessage(message: string): boolean {
  return TEACHING_TURN_RETRYABLE_PATTERN.test(message);
}

export interface TeachingPauseSignal {
  paused: boolean;
  code: string | null;
  message: string | null;
  at: string | null;
}

/**
 * 从会话详情 `stageResults` 读取教学暂停标记（后端新发现问题 #3 写入
 * `runtimeStats.lastError = { code, message, stage, retryable, at }`）。
 *
 * 权威判据是 `retryable === true`（或 code/message 命中抖动模式）；字段缺失 → 未暂停，
 * 与改动前行为一致。
 */
export function classifyTeachingTurnPause(stageResults: unknown): TeachingPauseSignal {
  const empty: TeachingPauseSignal = { paused: false, code: null, message: null, at: null };
  if (!isRecord(stageResults)) return empty;
  const stats = isRecord(stageResults.runtimeStats) ? stageResults.runtimeStats : null;
  const lastError = stats && isRecord(stats.lastError) ? stats.lastError : null;
  if (!lastError) return empty;
  const code = asString(lastError.code) || null;
  const message = asString(lastError.message) || null;
  const retryable = lastError.retryable === true
    || isRetryableTeachingPauseMessage(code || '')
    || isRetryableTeachingPauseMessage(message || '');
  return { paused: retryable, code, message, at: asString(lastError.at) || null };
}

export interface RunFinding {
  code: string;
  detail: string;
}

/**
 * 单次运行尝试的归档（续跑/重试不覆盖历史）。
 * `outcome` 为空表示该次尝试被中断且没有落终态，续跑时按 interrupted 处理。
 */
export interface RunAttemptSummary {
  attempt: number;
  startedAt: string | null;
  finishedAt: string | null;
  outcome: RunOutcome | 'interrupted';
  round: number;
  maxDays: number | null;
  sessionId: string | null;
  findings: RunFinding[];
}

/** 断点续跑状态（落在一个 JSON 文件里，进程被杀后同命令可续） */
export interface RunState {
  version: 1;
  runId: string;
  learnerName: string;
  /** 会话级模拟时钟起始日（YYYY-MM-DD，UTC） */
  baseDate: string | null;
  profileId: string | null;
  userId: string | null;
  sessionId: string | null;
  /** 已完成的模拟日轮数 */
  round: number;
  goalStepsAcknowledged?: number;
  findings: RunFinding[];
  /** 当前第几次尝试（从 1 起）；旧 state 缺省为 1 */
  attempt: number;
  /** 当前尝试开始时刻（旧 state 回退 updatedAt） */
  attemptStartedAt: string;
  /** 历次尝试归档：续跑只清空当前 findings，不丢历史 */
  attempts: RunAttemptSummary[];
  /** 显式阶段范围（声明式；功能验证/报告共用） */
  stageScope: StageScope | null;
  /** 当前/最近一次终态（canonical；与 exitCode 解耦） */
  outcome: RunOutcome | null;
  /** 实际到达的阶段（累积；续跑不丢） */
  stagesReached: RunStageScopeName[];
  /** 功能验证证据（与效果分完全解耦） */
  functional: FunctionalEvidence | null;
  updatedAt: string;
}

export interface HarnessArgs {
  baseUrl: string;
  adminName: string;
  adminPassword: string | null;
  learnerName: string;
  learningGoal: string;
  maxDays: number;
  baseDaysAgo: number;
  /** 等路径就绪的最长时间（毫秒）；超过则放弃当天并记 finding */
  readyTimeoutMs: number;
  keep: boolean;
  statePath: string | null;
  resumeSessionId: string | null;
  /** 建议处置采样臂：keep/later/preview 只留痕，adopt 走真实 replan 并在成功后记执行档 */
  advisoryResponse: 'keep' | 'later' | 'preview' | 'adopt' | null;
  /**
   * 本 case 是否预期「不生成学习路径」（answer-only / oneoff 直答 / referral 物理边界）。
   * true 时 goal 阶段正常终局（no-path / 学习者离场）按成功处理，不记 goal-not-converged。
   */
  expectNoPath: boolean;
  /** 创建后用 persona-designer 生成完整人设（friction/情绪触发/背景），而不是空壳跑数人设 */
  realisticPersona: boolean;
  /** 显式阶段范围（--stages=goal,path,teaching）；缺省按 expect 推导 */
  stages: RunStageScopeName[];
  /** 显式声明终态（--expected-terminal=completed|no-path|learner-ended|observation-exhausted|any） */
  expectedTerminal: StageScope['expectedTerminal'] | null;
}

const RETRYABLE_HTTP = new Set([408, 425, 429, 502, 503, 504, 524]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const asString = (value: unknown): string => (typeof value === 'string' ? value : '');

/** 从错误文案识别"会话已终局"（已完成/已失败）；识别不出返回 fatal（未知错误需人看）。 */
function terminalKindFromMessage(message: string): 'completed' | 'failed' | 'fatal' {
  if (/会话已完成|已完成|completed/i.test(message)) return 'completed';
  if (/会话已失败|已失败|failed/i.test(message)) return 'failed';
  return 'fatal';
}

/**
 * `POST /sessions/:id/advance-day` 的响应 → 处置分类（纯函数，供 harness 决策）。
 *
 * 判定顺序即"终局优先"：认证/参数错误先判死，再判网络/繁忙可重试，最后看 200 的 body
 * 是否"当天真上了课"。注意 `success=true` 但 `learning.started=false` 属**未消耗模拟日**，
 * 必须重试同一天（对应 Fix D），不能计入 maxDays。
 */
export function classifyAdvanceResponse(input: { httpStatus: number; body?: unknown }): AdvanceOutcome {
  const { httpStatus } = input;
  const body = input.body;
  const data = isRecord(body) ? (isRecord(body.data) ? body.data : null) : null;
  const errorText = isRecord(body) ? asString(body.error) : '';
  const simulatedDay = data && typeof data.simulatedDay === 'string'
    ? data.simulatedDay
    : data && typeof data.simulatedDay === 'number' ? String(data.simulatedDay) : null;
  const learning = data && isRecord(data.learning) ? data.learning : null;
  const lessons = learning && typeof learning.chunks === 'number' ? learning.chunks : null;
  const done = (kind: AdvanceKind, detail: string, overrides: Partial<AdvanceOutcome> = {}): AdvanceOutcome =>
    ({ kind, httpStatus, simulatedDay, lessons, detail, ...overrides });

  if (httpStatus === 0) {
    return done('retryable', '网络中断（后端可能正在重启）', { simulatedDay: null, lessons: null });
  }
  if (RETRYABLE_HTTP.has(httpStatus)) {
    return done('retryable', `http=${httpStatus}（上游/网关繁忙）`);
  }
  if (httpStatus === 401 || httpStatus === 403) {
    return done('fatal', `http=${httpStatus} 认证失败（检查 E2E_ADMIN_NAME/PASSWORD）`);
  }
  if (httpStatus === 409) {
    // 409 有三种语义：会话已终局（完成/失败）、时钟/天数上限（终止）、会话租约忙（可重试）
    const terminal = terminalKindFromMessage(errorText);
    if (terminal !== 'fatal') return done(terminal, errorText);
    if (/已达模拟天数上限|课表为空|日期模拟未开启/.test(errorText)) {
      return done('fatal', `http=409 ${errorText}`);
    }
    return done('retryable', `http=409 会话忙（${errorText || '租约冲突'}）`);
  }
  if (httpStatus !== 200) {
    return done(terminalKindFromMessage(errorText), `http=${httpStatus} ${errorText}`.trim());
  }
  if (isRecord(body) && body.success === false) {
    if (/未就绪|生成中|尚未就绪/.test(errorText)) {
      return done('day-not-started', `路径未就绪：${errorText}`, { lessons: 0 });
    }
    const terminal = terminalKindFromMessage(errorText);
    if (terminal !== 'fatal') return done(terminal, errorText);
    if (/租约|busy|进行中|正在执行|稍后重试/.test(errorText)) {
      return done('retryable', `会话忙：${errorText}`);
    }
    return done('fatal', errorText || 'success=false');
  }
  // 新发现问题 #3：教学回合模型抖动 → 后端保持 running 并回滚当天（reverted），
  // 属**可重试同一天**，不能当成"路径未就绪"空等。后端会在下一次 advance-day 重试同一回合。
  const learningError = learning ? asString(learning.error) : '';
  if (learningError && isRetryableTeachingPauseMessage(learningError)) {
    return done('retryable', `教学回合模型抖动（可续跑，重试同一天）：${learningError.slice(0, 160)}`, { lessons: 0 });
  }
  if (data?.reverted === true) {
    return done(
      'day-not-started',
      `时钟未推进（当天未上课，模拟日未消耗）${learningError ? `：${learningError.slice(0, 200)}` : ''}`,
      { lessons: 0 }
    );
  }
  if (learning && learning.started === false) {
    return done('day-not-started', `当天未开课：${asString(learning.error) || '路径未就绪'}`, { lessons: 0 });
  }
  return done('advanced', `模拟日 ${simulatedDay ?? '?'} 已推进`);
}

/**
 * 会话 status → 阶段（终局判定；未知值一律视为进行中，由 maxDays 兜底）。
 *
 * `retryablePause=true`（会话详情带 `classifyTeachingTurnPause().paused`）时，即便后端因历史
 * 路径写入了 `failed`，也按**进行中**处理——新发现问题 #3 的暂停是可续跑的，harness 应重试
 * 而非直接上报 `session-failed`。`completed` 不受影响。
 */
export function classifySessionStatus(
  status: unknown,
  options: { retryablePause?: boolean } = {}
): SessionPhase {
  if (status === 'completed') return 'completed';
  if (status === 'failed') return options.retryablePause === true ? 'active' : 'failed';
  return 'active';
}

/**
 * `GET /sessions/:id/path-status` → 路径是否就绪。
 *
 * 权威信号是 `path.canStartLearning`（`learning.service` 依据 path 状态 + 阶段生成状态 + 任务数算出）。
 * 注意：**本函数只用于日志/诊断**，不作为 harness 的等待门——`advance-day` 才是权威就绪信号，
 * 否则一旦 path-status 不可用（限流/异常）就会死等到超时。
 */
export function isPathReady(data: unknown): boolean {
  if (!isRecord(data)) return false;
  if (asString(data.learningPathId).length === 0) return false;
  const path = isRecord(data.path) ? data.path : null;
  if (path && typeof path.canStartLearning === 'boolean') return path.canStartLearning;
  const status = asString(data.status);
  if (['generating', 'not_started', 'not_found', 'failed', 'archived', 'deleted'].includes(status)) return false;
  const pathContext = isRecord(data.pathContext) ? data.pathContext : null;
  return asString(pathContext?.currentTaskTitle).length > 0;
}

/**
 * `path-status.pathGeneration` → 路径生成**失败**信号（纯函数）。
 *
 * 背景（新发现问题 #2）：路径生成失败时 `learning_paths.status='failed'`，但 harness 只把
 * `advance-day` 的「未就绪」当作等待信号，于是空等满 `readyTimeoutMs`（默认 30 分钟）才报泛化的
 * `path-not-ready-timeout`。本函数把「已经失败」从「还没好」里拆出来，供 harness 立即止损
 * 或触发有界自愈重试。
 *
 * 权威信号来自后端 admin `path-status` 的 `pathGeneration`
 * （`pathId / status / retryAllowed / retryType`，由 `learning.service.getPathGenerationRetry` 计算）。
 * 字段缺失/不可解析 → `pending`，保持与改动前一致的「继续等」行为。
 */
export type PathGenerationState = 'pending' | 'failed-retryable' | 'failed-terminal';

export interface PathGenerationSignal {
  state: PathGenerationState;
  pathId: string | null;
  /** `learning_paths.status` */
  status: string;
  retryAllowed: boolean;
  retryType: 'core' | 'stageDesign' | null;
}

export function classifyPathGeneration(raw: unknown): PathGenerationSignal {
  if (!isRecord(raw)) {
    return { state: 'pending', pathId: null, status: '', retryAllowed: false, retryType: null };
  }
  const pathId = asString(raw.pathId) || null;
  const status = asString(raw.status);
  const retryAllowed = raw.retryAllowed === true;
  const retryType = raw.retryType === 'core' || raw.retryType === 'stageDesign' ? raw.retryType : null;
  if (status === 'failed') {
    return {
      // 允许重试但拿不到 retryType 时按终局处理：宁可失败上报，也不打无类型重试。
      state: retryAllowed && retryType ? 'failed-retryable' : 'failed-terminal',
      pathId,
      status,
      retryAllowed,
      retryType,
    };
  }
  return { state: 'pending', pathId, status, retryAllowed, retryType };
}

/** 指数退避（毫秒）：attempt 从 1 起 */
export function nextBackoffMs(attempt: number, baseMs = 5_000, maxMs = 60_000): number {
  const exponent = Math.max(0, Math.floor(attempt) - 1);
  return Math.min(maxMs, baseMs * 2 ** Math.min(exponent, 10));
}

/** 默认可丢弃学习者名（带时间戳，便于在管理台辨认与清理） */
export function defaultLearnerName(now: Date): string {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  return `[e2e] 跑数 ${stamp}`;
}

export function createRunState(input: { runId: string; learnerName: string }): RunState {
  const now = new Date().toISOString();
  return {
    version: 1,
    runId: input.runId,
    learnerName: input.learnerName,
    baseDate: null,
    profileId: null,
    userId: null,
    sessionId: null,
    round: 0,
    findings: [],
    attempt: 1,
    attemptStartedAt: now,
    attempts: [],
    stageScope: null,
    outcome: null,
    stagesReached: [],
    functional: null,
    updatedAt: now,
  };
}

function parseAttempts(raw: unknown): RunAttemptSummary[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    if (!isRecord(item)) return [];
    const attempt = Number(item.attempt);
    const outcome = asString(item.outcome);
    return [{
      attempt: Number.isFinite(attempt) && attempt > 0 ? Math.floor(attempt) : 0,
      startedAt: asString(item.startedAt) || null,
      finishedAt: asString(item.finishedAt) || null,
      outcome: (outcome === 'interrupted' || RUN_OUTCOME_VALUES.has(outcome))
        ? outcome as RunAttemptSummary['outcome']
        : 'interrupted',
      round: typeof item.round === 'number' && item.round >= 0 ? Math.floor(item.round) : 0,
      maxDays: typeof item.maxDays === 'number' && item.maxDays >= 0 ? Math.floor(item.maxDays) : null,
      sessionId: asString(item.sessionId) || null,
      findings: Array.isArray(item.findings)
        ? item.findings.flatMap((finding) => isRecord(finding) && typeof finding.code === 'string'
          ? [{ code: finding.code, detail: asString(finding.detail) }]
          : [])
        : [],
    }];
  });
}

const RUN_OUTCOME_VALUES = new Set([
  'completed', 'expected-no-path', 'learner-ended', 'observation-exhausted',
  'retry-exhausted', 'interrupted', 'failed',
]);

function parseStageScope(raw: unknown): StageScope | null {
  if (!isRecord(raw)) return null;
  const stages = Array.isArray(raw.stages)
    ? raw.stages.filter((item): item is string => typeof item === 'string')
    : [];
  return normalizeStageScope({
    expectedTerminal: ['completed', 'no-path', 'learner-ended', 'observation-exhausted', 'any'].includes(asString(raw.expectedTerminal))
      ? raw.expectedTerminal as StageScope['expectedTerminal']
      : null,
    stages,
    observationDays: typeof raw.observationDays === 'number' ? raw.observationDays : null,
  });
}

/** 解析状态文件；结构不符或版本不识别返回 null（视为"从头跑"）。 */
export function parseRunState(raw: unknown): RunState | null {
  if (!isRecord(raw)) return null;
  if (raw.version !== 1) return null;
  if (typeof raw.sessionId !== 'string' || raw.sessionId.length === 0) return null;
  const findings = Array.isArray(raw.findings)
    ? raw.findings.flatMap((item) =>
        isRecord(item) && typeof item.code === 'string'
          ? [{ code: item.code, detail: asString(item.detail) }]
          : [],
      )
    : [];
  const updatedAt = asString(raw.updatedAt) || new Date().toISOString();
  const attempt = typeof raw.attempt === 'number' && raw.attempt >= 1 ? Math.floor(raw.attempt) : 1;
  return {
    version: 1,
    runId: asString(raw.runId) || 'resumed',
    learnerName: asString(raw.learnerName),
    baseDate: asString(raw.baseDate) || null,
    profileId: asString(raw.profileId) || null,
    userId: asString(raw.userId) || null,
    sessionId: raw.sessionId,
    round: typeof raw.round === 'number' && raw.round >= 0 ? Math.floor(raw.round) : 0,
    goalStepsAcknowledged: typeof raw.goalStepsAcknowledged === 'number' && Number.isSafeInteger(raw.goalStepsAcknowledged)
      ? Math.max(0, raw.goalStepsAcknowledged)
      : undefined,
    findings,
    attempt,
    attemptStartedAt: asString(raw.attemptStartedAt) || updatedAt,
    attempts: parseAttempts(raw.attempts),
    stageScope: parseStageScope(raw.stageScope),
    outcome: RUN_OUTCOME_VALUES.has(asString(raw.outcome)) ? asString(raw.outcome) as RunOutcome : null,
    stagesReached: Array.isArray(raw.stagesReached)
      ? raw.stagesReached.map((item) => typeof item === 'string' ? item : '').filter(Boolean) as RunStageScopeName[]
      : [],
    functional: isRecord(raw.functional) ? raw.functional as unknown as FunctionalEvidence : null,
    updatedAt,
  };
}

/**
 * 开始一次新的运行尝试。
 *
 * - **保留历次尝试**：把上一轮的终态/轮次/findings 归档到 `attempts`，再清空当前 findings。
 *   否则断点续跑成功后，汇总里会混入上一轮已失效的问题（实测 `retry-exhausted`），
 *   而历史尝试又完全丢失。
 * - 上一轮没有落终态（进程被杀/异常）→ 归档为 `interrupted`，指出这是可续跑中断。
 * - 历史详情仍在同目录的 `<state>.log` 里，归档同时保留结构化摘要。
 */
export function beginRunAttempt(state: RunState): RunState {
  const now = new Date().toISOString();
  const hasAttemptHistory = state.attempt >= 1
    && (state.sessionId || state.findings.length > 0 || state.round > 0 || state.attempts.length > 0);
  const archived: RunAttemptSummary = {
    attempt: state.attempt || 1,
    startedAt: state.attemptStartedAt || null,
    finishedAt: now,
    outcome: state.outcome || 'interrupted',
    round: state.round || 0,
    maxDays: state.stageScope?.observationDays ?? null,
    sessionId: state.sessionId || null,
    findings: [...state.findings],
  };
  return {
    ...state,
    findings: [],
    attempt: (state.attempt || 1) + 1,
    attemptStartedAt: now,
    attempts: hasAttemptHistory ? [...state.attempts, archived] : state.attempts,
    outcome: null,
    functional: null,
    updatedAt: now,
  };
}

/**
 * 解析 CLI 参数（`--k=v` / 开关）。凭据只从 env 取，**不落到命令行历史**。
 * env：`VIRTUAL_LAB_BASE_URL`、`E2E_ADMIN_NAME`、`E2E_ADMIN_PASSWORD`。
 */
export function parseHarnessArgs(argv: string[], env: Record<string, string | undefined>): HarnessArgs {
  const args: HarnessArgs = {
    baseUrl: (env.VIRTUAL_LAB_BASE_URL || 'http://127.0.0.1:3001').replace(/\/+$/, ''),
    adminName: env.E2E_ADMIN_NAME || env.INIT_ADMIN_NAME || 'admin',
    adminPassword: env.E2E_ADMIN_PASSWORD || env.INIT_ADMIN_PASSWORD || null,
    learnerName: '',
    learningGoal: '端到端跑数：验证虚拟学习者在日期模拟下能连续多日上课',
    maxDays: 6,
    baseDaysAgo: 21,
    // 路径生成 + 阶段设计可能耗时数分钟；同一天"未就绪"累计超过该时长才放弃
    readyTimeoutMs: 30 * 60_000,
    keep: false,
    statePath: null,
    resumeSessionId: null,
    advisoryResponse: null,
    expectNoPath: false,
    realisticPersona: false,
    stages: [],
    expectedTerminal: null,
  };

  const numberArg = (name: string, value: string, min: number, max: number): number => {
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
      throw new Error(`${name} 必须是 ${min}..${max} 的数字，收到：${value}`);
    }
    return parsed;
  };

  for (const arg of argv) {
    if (arg === '--keep') { args.keep = true; continue; }
    if (arg === '--realistic-persona') { args.realisticPersona = true; continue; }
    if (!arg.startsWith('--')) continue;
    const eq = arg.indexOf('=');
    const key = eq >= 0 ? arg.slice(2, eq) : arg.slice(2);
    const value = eq >= 0 ? arg.slice(eq + 1) : '';
    switch (key) {
      case 'base-url': args.baseUrl = value.replace(/\/+$/, ''); break;
      case 'name': args.learnerName = value.trim(); break;
      case 'goal': args.learningGoal = value.trim() || args.learningGoal; break;
      case 'days': args.maxDays = numberArg('--days', value, 1, 60); break;
      case 'base-days-ago': args.baseDaysAgo = numberArg('--base-days-ago', value, 1, 3650); break;
      case 'ready-timeout-ms': args.readyTimeoutMs = numberArg('--ready-timeout-ms', value, 0, 6 * 3600_000); break;
      case 'state': args.statePath = value.trim() || null; break;
      case 'session': args.resumeSessionId = value.trim() || null; break;
      case 'expect': {
        const expected = value.trim().toLowerCase();
        if (!['path', 'no-path'].includes(expected)) {
          throw new Error('--expect 只能是 path 或 no-path');
        }
        args.expectNoPath = expected === 'no-path';
        break;
      }
      case 'advisory-response': {
        const action = value.trim().toLowerCase();
        if (!['keep', 'later', 'preview', 'adopt'].includes(action)) {
          throw new Error('--advisory-response 只能是 keep/later/preview/adopt');
        }
        args.advisoryResponse = action as HarnessArgs['advisoryResponse'];
        break;
      }
      case 'stages': {
        const stages = value.split(',').map((item) => item.trim()).filter(Boolean);
        const normalized = stages.map(normalizeStageScopeName);
        if (normalized.some((item) => item === null)) {
          throw new Error('--stages 只能是 goal/path/teaching/completion/review（逗号分隔）');
        }
        args.stages = normalized as RunStageScopeName[];
        break;
      }
      case 'expected-terminal': {
        const expected = value.trim().toLowerCase();
        if (!['completed', 'no-path', 'learner-ended', 'observation-exhausted', 'any'].includes(expected)) {
          throw new Error('--expected-terminal 只能是 completed/no-path/learner-ended/observation-exhausted/any');
        }
        args.expectedTerminal = expected as StageScope['expectedTerminal'];
        break;
      }
      case 'admin-name': args.adminName = value.trim() || args.adminName; break;
      case 'admin-password': throw new Error('请用环境变量 E2E_ADMIN_PASSWORD 传密码，不要放进命令行');
      case 'keep': break; // 开关形式（--keep）已在上面的分支处理
      case 'realistic-persona': break; // 开关形式已在上面的分支处理
      default:
        throw new Error(`未知参数：${arg}`);
    }
  }
  return args;
}
