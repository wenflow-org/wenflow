/* eslint-disable @typescript-eslint/no-explicit-any */
import prisma from '../../config/database';
import { logger } from '../../utils/logger';
import { getAPIGateway } from '../../gateway/api-gateway';
import type { ChatMessage } from '../../gateway/api-gateway';
import type { TeachingSessionRecord } from './TeachingSessionRepository';
import type { TeachingScenarioContext } from './TeachingContextBuilder';
import type { AnchorProbePlan } from '../learner/anchor-probe';
import { shouldRunAnchorProbe, partitionDelayedAnchorCandidates, selectAnchorCandidates, evaluateAnchorProbeOutcome } from '../learner/anchor-probe';
import { recordDegradation, degradationCause } from '../../skills/degradation-telemetry';
import {
  ANCHOR_RESULT_LOOKBACK,
  summarizeAnchorEvidence,
  buildAnchorSignalSource,
  buildDelayedAnchorCandidatesFromLearnerSignals,
  resolveDelayedAnchorDays,
  deriveTurnsSinceLastProbe,
  buildAnchorCandidatesFromLearnerSignals,
  buildAnchorResultEvidence,
  anchorResultEvidenceKey,
} from './anchor-probe-emit';
import { simulatedNowOr } from '../../services/virtual-lab/simulation-clock-context';
import { buildEvidenceProvenance } from '../learner/evidence-provenance';
import {
  CHECKPOINT_MAX_ATTEMPTS,
  normalizeForKeywordMatch,
  parseSessionArtifacts,
  resolveUnderstandingReading,
  type CheckpointConceptAttribution,
} from './checkpoint-shared';
import {
  type TeachingCheckpoint,
  getPendingCheckpoint,
  normalizeCheckpointShape,
} from './teaching-checkpoint';

export function checkpointConceptPayloadFields(checkpoint: TeachingCheckpoint): Record<string, unknown> {
  if (!checkpoint.conceptKey) return {};
  return {
    conceptName: checkpoint.conceptName ?? null,
    conceptKey: checkpoint.conceptKey,
    conceptSource: checkpoint.conceptSource ?? 'derived',
  };
}

/**
 * `checkpoint:result` 证据的幂等键（确定性派生，不含时间戳）。
 *
 * 键空间与同域两条证据互不重叠：`checkpoint:result:<id>`（本键）、
 * `checkpoint-attempt:<id>`、`anchor:<id>`——三者同属 @@unique([eventId, evidenceKey]) 命名空间，
 * 必须逐字母不同，否则一次 upsert 会覆盖另一类证据。
 */
export function checkpointResultEventId(checkpointId: string): string {
  return `checkpoint:${checkpointId}`;
}

/**
 * 检查点结果留痕（`learner_evidence` type=`checkpoint:result`）。
 *
 * 为什么单独留痕：这是**独立于 LLM 自评**的第一手观测（`judgedBy='code'` 时）——
 * 第 3 步的"目标成功率带"（§7 P1-1）与效度检验（§8 E5）都以它为输入。
 * 无答案键时也照记，但标 `judgedBy='model-reference'`，**不得**混进独立信号。
 * 置信度按来源给：code=0.95（可复算）、model-reference=0.6（模型派生，含自证风险）。
 *
 * 幂等（#173-1②）：`(eventId, evidenceKey)` 完全由 checkpointId 派生（**不含时间戳**），
 * 重试/重放走 upsert 只更新同一行。此前 eventId 带 `at.getTime()`：网关超时后同一次提交重试
 * 会新建一行，同一道题在证据表里叠加多条（成功率分母虚高、重放无法识别）。代价是同题的
 * 多次作答收敛为「最新一次结果」这一行（历史逐次样本不再各自成行，见 #173-1 口径）。
 */
export async function recordCheckpointResultEvidence(
  session: TeachingSessionRecord,
  checkpoint: TeachingCheckpoint,
  result: {
    passed: boolean;
    judgedBy: 'code' | 'model-rubric' | 'model-reference';
    detail: string | null;
    submission: { selectedOptionIds?: string[] };
    /**
     * #96 阈值拟合前置：判分**之前**系统对该概念的掌握度预测（0-1）与来源。
     * 无可用预测时 predictedMastery=null（不猜）；旧调用方不传则不落这几个字段，形状与历史行一致。
     */
    prediction?: {
      predictedMastery: number | null;
      source: 'kt-estimate' | 'knowledge-state' | 'none';
      understanding: number | null;
    } | null;
  },
): Promise<void> {
  try {
    // 时间戳只进 `occurredAt`（观测时刻），**不进**幂等键：同 key 的重试必须命中同一行。
    const at = simulatedNowOr();
    const eventId = checkpointResultEventId(checkpoint.id);
    const evidenceKey = `checkpoint:result:${checkpoint.id}`;
    const payload = JSON.stringify({
      checkpointId: checkpoint.id,
      type: checkpoint.type,
      passed: result.passed,
      judgedBy: result.judgedBy,
      detail: result.detail,
      /** 判定通道置信度：code 可复算 0.95；model-rubric 为独立 rubric 复核 0.85（2026-11-08 分级判分）；model-reference 含自证风险 0.6（与行级 confidence 同源） */
      judgeConfidence: result.judgedBy === 'code' ? 0.95 : result.judgedBy === 'model-rubric' ? 0.85 : 0.6,
      // 概念归属（F1 修复轮 a）：失败证据知道自己是哪个概念的
      ...checkpointConceptPayloadFields(checkpoint),
      ...(result.submission.selectedOptionIds?.length
        ? { selectedOptionIds: result.submission.selectedOptionIds }
        : {}),
      // #96：判分前的系统预测（用于校准表/阈值拟合）；source='none' 时 predictedMastery 为 null
      ...(result.prediction
        ? {
            predictedMastery: result.prediction.predictedMastery,
            predictionSource: result.prediction.source,
            understanding: result.prediction.understanding,
          }
        : {}),
    });
    const confidence = result.judgedBy === 'code' ? 0.95 : result.judgedBy === 'model-rubric' ? 0.85 : 0.6;
    const prov = await buildEvidenceProvenance(
      session.userId,
      'checkpoint',
      result.judgedBy === 'code' ? 'code' : result.judgedBy === 'model-rubric' ? 'model-rubric' : 'model-reference',
      'observation',
    );
    await prisma.learner_evidence.upsert({
      where: { eventId_evidenceKey: { eventId, evidenceKey } },
      create: {
        // 行 id 同键派生：重试不再产生第二个 `lev_cp_...` 副本
        id: `lev_cp_${checkpoint.id}`,
        eventId,
        evidenceKey,
        userId: session.userId,
        pathId: session.learningPathId ?? null,
        taskId: session.taskId ?? null,
        sessionId: session.id,
        evidenceType: 'checkpoint:result',
        ...prov,
        payload,
        confidence,
        occurredAt: at,
      },
      // 答错重答 = 同一道题的下一次观测，按最新一次结果覆盖（唯一行，不叠加）
      update: { ...prov, payload, confidence, occurredAt: at },
    });
    logger.info('[AITeaching] 检查点结果留痕', {
      sessionId: session.id,
      checkpointId: checkpoint.id,
      passed: result.passed,
      judgedBy: result.judgedBy,
    });
  } catch (error) {
    logger.warn('[AITeaching] 检查点结果留痕失败（不影响判定与课堂）', {
      sessionId: session.id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * 检查点尝试留痕（`learner_evidence` type=`checkpoint:attempt`）：失败/跳过终局的分母补齐（H1）。
 *
 * 为什么单独留痕：`checkpoint:result` 只在「有作答」时产生——跳过、重答到顶强消、会话收尾时仍挂起
 * （被聊天绕过/超时，收尾会静默清掉 pending）三种**未作答收场**此前不落任何证据行，使任何以
 * 「留痕作答」为分母的成功率/覆盖率都是上界（LEARNING_SCIENCE_AUDIT §3.9 遗留，2026-10-05 测量工作流 H1）。
 *
 * 纪律：**只留痕、不改写**——不参与掌握/难度/信念判定，也不被现有信号消费（与锚题纪律一致）。
 * 幂等：同一 checkpointId 的终局唯一——(eventId, evidenceKey) 由 checkpointId 派生并命中唯一约束，
 * 收尾重试/重复触发只保留一行。
 *
 * 终局可升级（#173-1③）：此前 `update: {}` 让**第一行**永占——`unresolved`（收尾时仍挂起）
 * 先落，则之后同一道题真答到顶的 `attempts_exhausted` 永远写不进去，「答不上来」被永久记成
 * 「没等到作答」（测量口径失真：分母里这题的终局无法更正）。现在按终局强度单调升级：
 * unresolved（最弱，仅表示没等到作答）< skipped / attempts_exhausted（学员侧终局）。
 * 同级只保留第一行（不覆盖，重复触发仍幂等）。
 */
export const ATTEMPT_OUTCOME_RANK: Record<'skipped' | 'attempts_exhausted' | 'unresolved', number> = {
  unresolved: 0,
  skipped: 1,
  attempts_exhausted: 1,
};

/** 读出口径的终局（payload 解析失败/形状异常 → null，按"无既有终局"处理）。 */
export function parseAttemptOutcome(payload: unknown): 'skipped' | 'attempts_exhausted' | 'unresolved' | null {
  if (typeof payload !== 'string' || !payload) return null;
  try {
    const parsed = JSON.parse(payload) as { outcome?: unknown };
    const outcome = parsed?.outcome;
    return outcome === 'skipped' || outcome === 'attempts_exhausted' || outcome === 'unresolved'
      ? outcome
      : null;
  } catch {
    return null;
  }
}

/**
 * 读已有 `checkpoint:attempt` 行的终局（读失败一律视为「无既有终局」）。
 * best-effort 留痕域：读不到不该阻断写入——upsert 本身对同一 (eventId, evidenceKey) 幂等。
 */
export async function readPriorAttemptOutcome(eventId: string, evidenceKey: string) {
  try {
    const existing = await prisma.learner_evidence.findUnique({
      where: { eventId_evidenceKey: { eventId, evidenceKey } },
      select: { payload: true },
    });
    return existing ? parseAttemptOutcome(existing.payload) : null;
  } catch {
    return null;
  }
}

export async function recordCheckpointAttemptEvidence(
  session: TeachingSessionRecord,
  checkpoint: TeachingCheckpoint,
  result: {
    /** skipped=学员主动跳过；attempts_exhausted=重答到顶强消；unresolved=会话收尾时仍挂起（被聊天绕过/超时） */
    outcome: 'skipped' | 'attempts_exhausted' | 'unresolved';
    /** 到顶时的累计作答次数（仅 attempts_exhausted 有意义） */
    attempts?: number;
  },
): Promise<void> {
  try {
    const at = simulatedNowOr();
    const eventId = `checkpoint-attempt:${checkpoint.id}`;
    const evidenceKey = `checkpoint:attempt:${checkpoint.id}`;
    const payload = JSON.stringify({
      checkpointId: checkpoint.id,
      type: checkpoint.type,
      title: checkpoint.title,
      outcome: result.outcome,
      // 概念归属（F1 修复轮 a）：attempts_exhausted/skipped/unresolved 终局同样带归属
      ...checkpointConceptPayloadFields(checkpoint),
      ...(typeof result.attempts === 'number' ? { attempts: result.attempts } : {}),
    });
    // 终局强度单调：先看已有行的终局，弱于本次才允许升级（#173-1③）。
    // 同级重复触发直接返回（幂等），更强的一行不被更弱的终局降级。
    const priorOutcome = await readPriorAttemptOutcome(eventId, evidenceKey);
    if (priorOutcome && ATTEMPT_OUTCOME_RANK[priorOutcome] >= ATTEMPT_OUTCOME_RANK[result.outcome]) {
      logger.info('[AITeaching] 检查点尝试留痕已存在且终局不弱于本次，保留原行（幂等）', {
        sessionId: session.id,
        checkpointId: checkpoint.id,
        priorOutcome,
        outcome: result.outcome,
      });
      return;
    }
    const prov = await buildEvidenceProvenance(session.userId, 'checkpoint', 'system', 'process');
    await prisma.learner_evidence.upsert({
      where: { eventId_evidenceKey: { eventId, evidenceKey } },
      create: {
        id: `lev_cpa_${checkpoint.id}_${at.getTime()}`,
        eventId,
        evidenceKey,
        userId: session.userId,
        pathId: session.learningPathId ?? null,
        taskId: session.taskId ?? null,
        sessionId: session.id,
        evidenceType: 'checkpoint:attempt',
        ...prov,
        payload,
        confidence: 1,
        occurredAt: at,
      },
      // 终局可升级（#173-1③）：unresolved → skipped/attempts_exhausted 就地更正同一行。
      update: { ...prov, payload, confidence: 1, occurredAt: at },
    });
    if (priorOutcome) {
      logger.info('[AITeaching] 检查点尝试留痕终局升级', {
        sessionId: session.id,
        checkpointId: checkpoint.id,
        from: priorOutcome,
        to: result.outcome,
      });
    }
    logger.info('[AITeaching] 检查点尝试留痕', {
      sessionId: session.id,
      checkpointId: checkpoint.id,
      outcome: result.outcome,
      ...(typeof result.attempts === 'number' ? { attempts: result.attempts } : {}),
    });
  } catch (error) {
    logger.warn('[AITeaching] 检查点尝试留痕失败（不影响课堂）', {
      sessionId: session.id,
      checkpointId: checkpoint.id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * 锚题探针 · 回合内目标解析（本接线里唯一的 I/O 点）。
 *
 * 仅在**本轮满足出检查点条件**（`emitCheckpoint=true`，即 `shouldEmitCheckpoint` 为真）时才接线——
 * 探针复用检查点这一个测量槽位（`anchor-probe` 纪律 3：不与检查点抢采样）。随后按优先级解析：
 * 1. **延迟锚题（Q8）**：已掌握/已完成点距上次接触达到 N 个自然日（UTC 日界，env
 *    `TEACHING_DELAYED_ANCHOR_DAYS`，默认 7）→ 做一次保持率复测，产出"间隔 vs 保持率"样本；
 *    以 `lastProbeAt` 做同间隔冷却，避免同一窗口内重复投放。
 * 2. **独立证伪探针（Q13/B4）**：用 `shouldRunAnchorProbe` 过闸（间隔 72h、轮次、退避、无 pending 检查点），
 *    从 `mastered/struggling` 候选 `limit:1` 选一个目标。
 *
 * 任何一步不满足 / 读取失败 → 返回 null，链路**与不接线时逐字节一致**（不注入、不落标记、不写证据）。
 * 数据来源：`learnerProjection.relevantKnowledge.mastered/struggling`（由 memory_traces + 会话看板派生）；
 * `fragile` 被有意排除，`turnsSinceLastProbe` 用 `消息数 − lastCheckpointTurn` 近似，详见 anchor-probe-emit.ts。
 */
export async function resolveAnchorProbeTarget(params: {
  userId: string;
  teachingState: Record<string, any> | null | undefined;
  emitCheckpoint: boolean;
  learnerProjection: TeachingScenarioContext['learnerProjection'] | null | undefined;
  /** 全量已掌握概念 lastSeenAt（不受 recentConceptLedger 12 条截断；见 TeachingContextBuilder） */
  masteredLastSeenAt?: Record<string, string> | null;
  messageCount: number;
  now: Date;
  /**
   * 本节契约还缺独立证据的 KC（2026-12-07）。非空时本轮**不出锚题**——探针复用检查点槽位，
   * 锚题探的是上一课已掌握/在挣扎的概念，一旦抢占，契约缺口这个 KC 就落不了证据，
   * 整节课 met=false，最后卡住「完成任务」。契约缺口优先于测量深化。
   */
  contractGapKcs?: readonly string[] | null;
}): Promise<AnchorProbePlan | null> {
  if (!params.emitCheckpoint) return null;
  // 契约缺口轮让位：把本轮唯一的检查点槽位留给契约要求的 KC。
  if (Array.isArray(params.contractGapKcs) && params.contractGapKcs.length > 0) return null;
  try {
    const rows = await prisma.learner_evidence.findMany({
      where: { userId: params.userId, evidenceType: 'anchor:result' },
      orderBy: { occurredAt: 'desc' },
      take: ANCHOR_RESULT_LOOKBACK,
      select: { occurredAt: true, payload: true },
    });
    const { lastProbeAt, probesSinceLastFlag } = summarizeAnchorEvidence(rows);
    const signalSource = buildAnchorSignalSource(params.learnerProjection, params.masteredLastSeenAt);

    // 优先：延迟锚题（Q8 测量深化）——已完成点经过 N 个自然日后复测保持率。
    const delayed = partitionDelayedAnchorCandidates(
      buildDelayedAnchorCandidatesFromLearnerSignals(signalSource),
      {
        now: params.now,
        minIntervalDays: resolveDelayedAnchorDays(process.env.TEACHING_DELAYED_ANCHOR_DAYS),
        lastProbeAt,
        limit: 1,
      },
    );
    // 跨时钟域/非法时间戳：显式跳过并留痕（绝不静默钳制）。正常"未到间隔"不在此列，避免噪声。
    const crossDomain = delayed.skipped.filter((item) => item.reason === 'future-timestamp');
    const invalidTime = delayed.skipped.filter((item) => item.reason === 'invalid-time');
    if (crossDomain.length > 0 || invalidTime.length > 0) {
      logger.warn('[anchor-probe] 延迟锚题候选时间戳异常，已跳过并留痕（跨时钟域/非法时间）', {
        userId: params.userId,
        now: params.now.toISOString(),
        crossDomain: crossDomain.map((item) => ({ conceptKey: item.conceptKey, completedAt: item.completedAt })),
        invalidTime: invalidTime.map((item) => ({ conceptKey: item.conceptKey, completedAt: item.completedAt })),
      });
    }
    if (crossDomain.length > 0) {
      recordDegradation({
        source: 'ai-teaching/anchor-probe',
        faultCategory: 'ANCHOR_CANDIDATE_SKIPPED',
        severity: 'P3_NOTICE',
        impactedDimensions: ['anchorProbe.delayed.completedAt'],
        mitigationApplied: 'skip-cross-domain-candidate',
        rootCauseMessage: `delayed anchor candidate timestamp after now (clock-domain mismatch): ${crossDomain
          .map((item) => item.conceptKey)
          .join(',')
          .slice(0, 200)}`,
      });
    }
    if (delayed.plans[0]) return delayed.plans[0];

    // 其次：独立证伪探针（Q13/B4）
    const decision = shouldRunAnchorProbe({
      now: params.now,
      lastProbeAt,
      hasPendingCheckpoint: getPendingCheckpoint(params.teachingState) !== null,
      turnsSinceLastProbe: deriveTurnsSinceLastProbe(
        params.messageCount,
        params.teachingState?.lastCheckpointTurn,
      ),
      probesSinceLastFlag,
    });
    if (!decision.shouldRun) return null;

    const candidates = buildAnchorCandidatesFromLearnerSignals(signalSource);
    const plans = selectAnchorCandidates(candidates, { limit: 1 });
    return plans[0] ?? null;
  } catch (error) {
    // 允许降级，不允许未打标的降级：读取失败 → 本轮不投放，结构化遥测留痕，链路照常。
    logger.warn('[anchor-probe] 目标解析失败（本轮不投放，链路照常）', {
      userId: params.userId,
      error: error instanceof Error ? error.message : String(error),
    });
    recordDegradation({
      source: 'ai-teaching/anchor-probe',
      faultCategory: 'DB_READ_FAILED',
      severity: 'P3_NOTICE',
      impactedDimensions: ['anchorProbeTarget'],
      mitigationApplied: 'return-null-skip-turn',
      rootCauseMessage: degradationCause(error),
    });
    return null;
  }
}

/**
 * 独立锚题结果留痕（`learner_evidence` type=`anchor:result`）。
 *
 * 触发条件（全部满足）：该检查点带 `purpose='anchor'`、由**代码裁决**（`judgedBy='code'`，纪律 1）、
 * 且 `anchorExpectedBelief` 合法。`evaluateAnchorProbeOutcome` 只产出"证伪/一致"标记，
 * **绝不改写** knowledge/mastery/difficulty/BKT（纪律 2）；证伪时打 `warn` 提示人工复核。
 *
 * 幂等：`(eventId, evidenceKey)` 由 checkpointId 派生并命中唯一约束，同一检查点重复提交只保留一行
 * （答错重答时按最新一次结果 upsert），不会重复计数。
 */
export async function recordAnchorProbeResult(
  session: TeachingSessionRecord,
  checkpoint: TeachingCheckpoint,
  passed: boolean,
): Promise<void> {
  const expected = checkpoint.anchorExpectedBelief;
  if (expected !== 'mastered' && expected !== 'struggling') return;
  try {
    const outcome = evaluateAnchorProbeOutcome({ expected, passed });
    const anchorKind = checkpoint.anchorKind ?? 'independent';
    const row = buildAnchorResultEvidence({
      checkpointId: checkpoint.id,
      conceptKey: checkpoint.anchorConceptKey ?? null,
      expected,
      passed,
      signal: outcome.signal,
      falsified: outcome.falsified,
      anchorKind,
      intervalDays: checkpoint.anchorIntervalDays ?? null,
      userId: session.userId,
      pathId: session.learningPathId ?? null,
      taskId: session.taskId ?? null,
      sessionId: session.id,
      occurredAt: simulatedNowOr(),
    });
    const { eventId, evidenceKey } = anchorResultEvidenceKey(checkpoint.id);
    const prov = await buildEvidenceProvenance(session.userId, 'anchor', 'code', 'observation');
    await prisma.learner_evidence.upsert({
      where: { eventId_evidenceKey: { eventId, evidenceKey } },
      create: { ...row, ...prov },
      update: { ...prov, payload: row.payload, confidence: row.confidence, occurredAt: row.occurredAt },
    });
    if (outcome.falsified) {
      logger.warn('[anchor-probe] 独立锚题证伪既有信念（仅标记待复核，不改写掌握/难度/BKT）', {
        sessionId: session.id,
        checkpointId: checkpoint.id,
        conceptKey: checkpoint.anchorConceptKey ?? null,
        expected,
        anchorKind,
        intervalDays: checkpoint.anchorIntervalDays ?? null,
        passed,
        signal: outcome.signal,
      });
    } else {
      logger.info('[anchor-probe] 独立锚题结果留痕', {
        sessionId: session.id,
        checkpointId: checkpoint.id,
        conceptKey: checkpoint.anchorConceptKey ?? null,
        expected,
        anchorKind,
        intervalDays: checkpoint.anchorIntervalDays ?? null,
        passed,
        signal: outcome.signal,
      });
    }
  } catch (error) {
    logger.warn('[anchor-probe] 探针结果留痕失败（不影响判定与课堂）', {
      sessionId: session.id,
      checkpointId: checkpoint.id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * 检查点答案键的字段名：只用于服务端代码裁决，**任何客户端投影都不得携带**。
 * 逐键剥离而**不是**按路径白名单下探——`teachingState` 里同一份答案键有多处副本
 * （顶层 `pendingCheckpoint`、`checkpointHistory`、`sessionArtifacts`、
 * `lastRuntimeEnvelope.artifact.control.checkpoint`，消息里还有历史 `promptDebug`），
 * 白名单漏一处就是一次泄漏（240：`/detail` 的 `state.lastRuntimeEnvelope` 漏剥）。
 */
