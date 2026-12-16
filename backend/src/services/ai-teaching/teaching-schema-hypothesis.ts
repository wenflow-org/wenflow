/**
 * 假设推演态（2026-12-04，路线 A）。
 *
 * 背景：学员要求「改成财务先审」时，老师会把「许可」说成「已经改了」，而板书不会变；
 * 四轮提示词都没压住。单条最高优先级 turnDirective 能压住当轮，但 T3 之后学员不再提「改」，
 * 决策模型不会再次触发，老师又滑回把假设顺序当基准。
 *
 * 做法（零延迟、零关键词）：
 * - 回合提交后异步跑一次 `schema_change_request` 判定（输入：学员原话 + 老师回复 + 板面在场性）；
 * - 命中结果只放在进程内 pending 表里，等**下一回合**开始时取走，随那一回合的 commit 写入
 *   `teachingState.activeHypothetical`（避免 teachingState 整包 JSON 的异步覆盖，见
 *   teaching-observer.service.ts 的同类口径：晚到即丢，不回头改历史状态）；
 * - 假设态期间不再调用判定，直接按状态注入 turnDirective；
 * - 清除时机是确定性的：检查点产生/作答、教学阶段切换、或超过 TTL 回合。
 */
import { logger } from '../../utils/logger';
import { decide } from '../decision';
import { fallbackOf, gateVerdict, recordGateTelemetry } from '../gates';
import { runTeachingPrecheck, type TeachingPrecheck } from './teaching-precheck.service';

/** 假设态最多持续多少个回合（兜底，防止一直粘到结课）。 */
export const SCHEMA_HYPOTHESIS_TTL_TURNS = 6;

interface PendingSignal {
  revision: number;
  active: boolean;
  /** 写入时刻：信号只在短窗口内有效，session 没有下一回合时由 TTL 清扫，防 Map 无界增长。 */
  createdAt: number;
}

/** 进程内待取信号：key=sessionId。晚到即丢（与 turn_observations 同口径）。 */
const pendingSignals = new Map<string, PendingSignal>();
const PENDING_SIGNAL_TTL_MS = 30 * 60 * 1000;
const PENDING_SIGNAL_MAX_ENTRIES = 1000;

function prunePendingSignals(now: number): void {
  for (const [key, signal] of pendingSignals) {
    if (now - signal.createdAt > PENDING_SIGNAL_TTL_MS) pendingSignals.delete(key);
  }
  while (pendingSignals.size >= PENDING_SIGNAL_MAX_ENTRIES) {
    const oldestKey = pendingSignals.keys().next().value as string | undefined;
    if (oldestKey === undefined) break;
    pendingSignals.delete(oldestKey);
  }
}

export interface SchemaHypothesisDetectionInput {
  sessionId: string;
  /** 本回合提交后的 revision（commit 成功后调用方传 session.revision + 1）。 */
  revision: number;
  learnerMessage: string;
  teacherReply: string;
  boardPresent: boolean;
  /**
   * 本轮回合前已经拿到的 precheck。若其中 schemaChangeRequest 已为 true，
   * 直接复用信号，不再为同一句话发第二次决策调用。
   */
  preTurnPrecheck?: TeachingPrecheck | null;
}

export interface SchemaHypothesisDetectionOptions {
  /** 测试注入；缺省走 services/decision.decide */
  decideImpl?: typeof decide;
}

function recordSchemaHypothesisTelemetry(
  confidence: number,
  reason: string,
  extra: { fallback?: 'disabled' | 'not-configured' | 'timeout' | 'error'; latencyMs?: number; provider?: string } = {},
): void {
  recordGateTelemetry(gateVerdict({
    gate: 'teaching-schema-hypothesis-decision',
    action: 'pass',
    confidence,
    reason,
    ...extra,
  }), { log: 'anomaly' });
}

/**
 * 回合提交后异步判定一次。不 await、不抛错、不阻塞回复。
 * 只在有板书时判定：没有板书就没有「改板书结构」这件事。
 */
export function enqueueSchemaHypothesisDetection(
  input: SchemaHypothesisDetectionInput,
  options: SchemaHypothesisDetectionOptions = {},
): void {
  if (!input.boardPresent) return;
  const learnerMessage = String(input.learnerMessage || '').trim();
  if (!learnerMessage) return;

  // 回合前 precheck 已经判出 true：同一句话不必再发一次判定（省一次 2~3s 外部调用）。
  if (input.preTurnPrecheck?.schemaChangeRequest === true) {
    const now = Date.now();
    prunePendingSignals(now);
    pendingSignals.set(input.sessionId, { revision: input.revision, active: true, createdAt: now });
    recordSchemaHypothesisTelemetry(
      input.preTurnPrecheck.schemaChangeConfidence ?? 1,
      'reused-turn-precheck',
      { provider: 'teaching-precheck' },
    );
    return;
  }

  const timeoutMs = Number(process.env.TEACHING_SCHEMA_HYPOTHESIS_TIMEOUT_MS || 15000);
  const startedAt = Date.now();

  void runTeachingPrecheck({
    message: learnerMessage,
    teacherQuestion: null,
    boardPresent: true,
    // 老师刚说完的话是判定「许可 vs 已改」的关键上下文，但不参与任何关键词匹配。
    recentMessages: input.teacherReply
      ? [{ role: 'assistant', content: String(input.teacherReply).slice(0, 600) }]
      : [],
  }, {
    decideImpl: options.decideImpl ?? decide,
    timeoutMs,
    // 这里只关心 schema_change_request，不再重复发 14 个意图问题。
    questionKeys: ['schema_change_request'],
  })
    .then((result) => {
      recordSchemaHypothesisTelemetry(
        result?.schemaChangeConfidence ?? 0,
        result?.schemaChangeRequest === true ? 'schema-change' : 'no-change',
        { latencyMs: Date.now() - startedAt },
      );
      if (result?.schemaChangeRequest !== true) return;
      const now = Date.now();
      prunePendingSignals(now);
      pendingSignals.set(input.sessionId, { revision: input.revision, active: true, createdAt: now });
      logger.info('[teaching-schema-hypothesis] 检测到改结构请求（异步，下一回合生效）', {
        sessionId: input.sessionId,
        revision: input.revision,
        confidence: result.schemaChangeConfidence ?? 0,
      });
    })
    .catch((error) => {
      recordSchemaHypothesisTelemetry(0, 'schema-hypothesis-error', {
        fallback: fallbackOf(error),
        latencyMs: Date.now() - startedAt,
      });
      logger.warn('[teaching-schema-hypothesis] 异步判定失败（忽略）', {
        sessionId: input.sessionId,
        errorMessage: error instanceof Error ? error.message : String(error),
      });
    });
}

export interface SchemaHypothesisStateInput {
  sessionId: string;
  /** 上一回合提交后的 revision（= 本回合读取时的 session.revision）。 */
  previousRevision: number;
  /** 上一回合的会话 blob（形状由会话层定义，这里只读 activeHypothetical 一段）。 */
  previousState: Record<string, unknown> | null | undefined;
  /** 本回合消息数（含本轮学员消息），用于 TTL。 */
  messageCount: number;
  /** 本回合刚作答/刚产生检查点 → 假设态结束。 */
  checkpointTouched: boolean;
  /** 教学阶段发生了切换 → 假设态结束。 */
  phaseChanged: boolean;
}

export interface SchemaHypothesisState {
  active: boolean;
  /** 起始消息数（写回状态，用于 TTL）。 */
  sinceMessages?: number;
}

/**
 * 本回合是否处于假设推演态。
 * 优先级：本回合刚取到的异步信号 > 上一回合延续（受 TTL/检查点/阶段切换约束）。
 */
export function resolveSchemaHypothesisState(input: SchemaHypothesisStateInput): SchemaHypothesisState {
  const signal = pendingSignals.get(input.sessionId);
  if (signal) {
    pendingSignals.delete(input.sessionId);
    if (signal.revision === input.previousRevision && signal.active
      && Date.now() - signal.createdAt <= PENDING_SIGNAL_TTL_MS) {
      return { active: true, sinceMessages: input.messageCount };
    }
  }

  const previous = input.previousState?.activeHypothetical as
    | { active?: boolean; sinceMessages?: number }
    | undefined;
  if (previous?.active !== true) return { active: false };
  if (input.checkpointTouched || input.phaseChanged) return { active: false };

  const sinceMessages = Number(previous.sinceMessages);
  if (!Number.isFinite(sinceMessages) || sinceMessages <= 0) {
    return { active: true, sinceMessages: input.messageCount };
  }
  const age = input.messageCount - sinceMessages;
  if (age > SCHEMA_HYPOTHESIS_TTL_TURNS) return { active: false };
  return { active: true, sinceMessages };
}

/**
 * 把假设态写回本次提交的 teachingState（就地改）。
 *
 * 两条规则：本回合仍有假设态且本轮没产生新检查点 → 落库；否则清掉。
 * 检查点意味着回到板上口径的考核，假设推演到此为止。
 *
 * 放在这里而不是 commit：commit 已超 1000 行分层硬顶，假设态的读写应成对收在本模块。
 */
export function applySchemaHypothesisState(
  target: { activeHypothetical?: unknown },
  hypothesis: SchemaHypothesisState | undefined,
  checkpointTouched: boolean,
  messageCount: number,
): boolean {
  const active = hypothesis?.active === true && !checkpointTouched;
  if (active) {
    target.activeHypothetical = {
      active: true,
      sinceMessages: Number(hypothesis?.sinceMessages) || messageCount,
      updatedAt: new Date().toISOString(),
    };
  } else if (target.activeHypothetical) {
    delete target.activeHypothetical;
  }
  return active;
}

/**
 * 回合提交后是否需要再判定一次「学员在要求改结构」。
 *
 * 假设态已生效的回合不再判定（零额外调用）；本轮产生检查点时也不判定（已回考核主线）。
 */
export function shouldDetectSchemaHypothesis(
  hypothesis: SchemaHypothesisState | undefined,
  checkpointTouched: boolean,
): boolean {
  return hypothesis?.active !== true && !checkpointTouched;
}

/** 测试用：清空进程内待取信号。 */
export function resetSchemaHypothesisSignals(): void {
  pendingSignals.clear();
}
