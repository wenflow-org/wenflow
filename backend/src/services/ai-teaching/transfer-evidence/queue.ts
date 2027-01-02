/**
 * C8: transfer:evidence 持久化 pending 队列、会话发射与后台轮询 worker。
 */
import { createHash } from 'node:crypto';
import prisma from '../../../config/database';
import { logger } from '../../../utils/logger';
import {
  DEFAULT_TRANSFER_SHADOW_JUDGE_MODEL,
  EXPOSURE_JUDGE_TIMEOUT_MS,
  JUDGE_TIMEOUT_MS,
  JUDGE_VERSION,
  MAX_JUDGE_CANDIDATES,
  TRANSFER_JOB_MAX_ATTEMPTS,
  TRANSFER_JOB_PREFIX,
  TRANSFER_JOB_RETRY_BASE_MS,
  TRANSFER_JOB_SCOPE,
  type ExposureDecisionMode,
  type NormalizedTransferEvidence,
  type SemanticExposureDecision,
  type SemanticExposureJudge,
  type SemanticExposureOutcome,
  type TransferEvidenceContext,
  type TransferEvidenceDrainResult,
  type TransferEvidenceJobPayload,
  type TransferEvidenceJudge,
  type TransferEvidenceJudgeOutput,
  type TransferEvidenceMessage,
  type TransferEvidenceWriteResult,
  type TransferJudgeAgreementSummary,
  type TransferJudgeShadowOutcome,
} from './types';
import { buildTransferCriteriaByKc, rowIdFor, str, validateTransferEvidenceProposal } from './validation';
import { compareTransferJudgeOutputs, defaultJudge, judgeKeyOf, runTransferShadowJudge, withTimeout } from './judge';
import {
  applyAnswerExposureCap,
  buildSemanticExposureJudgeInput,
  composeAnswerExposureLog,
  deriveAnswerExposureLog,
  exposureModeOf,
  runSemanticExposureJudge,
  validateSemanticExposureDecisions,
  writeAnswerExposureLogs,
} from './exposure';
import {
  buildExposureLogFromT2Judge,
  matchT2JudgeForLearnerTurn,
} from './observer-exposure';
import { listTurnObservations, type TurnObservationRecord } from '../teaching-observer.service';

interface JobProjectionDb {
  upsert?: (args: Record<string, unknown>) => Promise<unknown>;
  findMany?: (args: Record<string, unknown>) => Promise<Array<{ id?: string; payload?: string }>>;
}

function jobKeyForSession(sessionId: string): string { return TRANSFER_JOB_PREFIX + sessionId; }
function jobRowIdFor(sessionId: string): string { return 'tevjob_' + createHash('sha1').update(jobKeyForSession(sessionId), 'utf8').digest('hex').slice(0, 24); }
function jobProjectionDb(): JobProjectionDb | null {
  const db = (prisma as unknown as { learner_projections?: JobProjectionDb }).learner_projections;
  return db && typeof db === 'object' ? db : null;
}
function retryDelayFor(attempts: number): number { return Math.min(10 * 60_000, TRANSFER_JOB_RETRY_BASE_MS * 2 ** Math.max(0, attempts - 1)); }
function jobSummary(result: TransferEvidenceWriteResult): NonNullable<TransferEvidenceJobPayload['result']> {
  return { written: result.written, active: result.active, needsReview: result.needsReview, capped: result.capped, exposed: result.exposed, reasons: result.reasons };
}

/**
 * 惰性桥接到 jobs 域的 transfer-evidence 重试入队（仍用动态 import，避免 ai-teaching <-> jobs 新增静态环；
 * 入队失败 fail-open）。两个失败分支共用本 helper，保持 ai-teaching -> jobs 仅一条 import 边。
 */
function scheduleTransferEvidenceRetry(input: {
  sessionId: string;
  userId: string;
  pathId: string | null;
  nextRunAt: Date;
}): void {
  void import('../../jobs/followup-tasks')
    .then(({ enqueueTransferEvidenceRetryJob }) => enqueueTransferEvidenceRetryJob(input))
    .catch(() => undefined);
}

async function persistTransferEvidenceJob(job: TransferEvidenceJobPayload): Promise<boolean> {
  const db = jobProjectionDb();
  if (!db || typeof db.upsert !== 'function') return false;
  try {
    const key = jobKeyForSession(job.session.id);
    await db.upsert({
      where: { projectionKey: key },
      create: { id: jobRowIdFor(job.session.id), projectionKey: key, userId: job.session.userId, scope: TRANSFER_JOB_SCOPE, pathId: job.session.learningPathId, taskId: job.session.taskId, version: 1, payload: JSON.stringify(job), generatedAt: new Date(job.updatedAt) },
      update: { payload: JSON.stringify(job), generatedAt: new Date(job.updatedAt), pathId: job.session.learningPathId, taskId: job.session.taskId },
    });
    return true;
  } catch (error) {
    logger.warn('[transfer-evidence] judge job persist failed (fail-open)', { sessionId: job.session.id, error: error instanceof Error ? error.message : String(error) });
    return false;
  }
}

async function readTransferEvidenceJobs(params: { userId?: string; pathId?: string } = {}): Promise<Array<{ id: string; job: TransferEvidenceJobPayload }>> {
  const db = jobProjectionDb();
  if (!db || typeof db.findMany !== 'function') return [];
  try {
    const where: Record<string, unknown> = { scope: TRANSFER_JOB_SCOPE };
    if (params.userId) where.userId = params.userId;
    if (params.pathId) where.pathId = params.pathId;
    const rows = await db.findMany({ where, orderBy: { updatedAt: 'asc' }, take: 200 });
    const out: Array<{ id: string; job: TransferEvidenceJobPayload }> = [];
    for (const row of rows) {
      try {
        const job = JSON.parse(String(row?.payload ?? '')) as TransferEvidenceJobPayload;
        if (job && job.schemaVersion === 'transfer-evidence-job-v1' && job.session && typeof job.session.id === 'string') {
          out.push({ id: String(row.id ?? jobRowIdFor(job.session.id)), job });
        }
      } catch { /* ignore malformed job rows */ }
    }
    return out;
  } catch (error) {
    logger.warn('[transfer-evidence] judge job read failed (fail-open)', { error: error instanceof Error ? error.message : String(error) });
    return [];
  }
}

function makeEmptyWrite(): TransferEvidenceWriteResult {
  return { written: 0, skipped: 0, reasons: [], rowIds: [], needsReview: 0, active: 0, capped: 0, exposed: 0 };
}

interface ExecuteJobDeps {
  judge: TransferEvidenceJudge;
  shadowJudge?: TransferEvidenceJudge;
  exposureJudge?: SemanticExposureJudge;
  exposureTimeoutMs?: number;
  now?: Date;
}

async function executeTransferEvidenceJob(job: TransferEvidenceJobPayload, deps: ExecuteJobDeps): Promise<{ result: TransferEvidenceWriteResult; evidenceUnavailable: boolean }> {
  const session = job.session;
  const context = job.context ?? {};
  const messages = Array.isArray(job.messages) ? job.messages : [];
  const criteriaByKc = buildTransferCriteriaByKc(context);
  const timeoutMs = job.timeoutMs ?? JUDGE_TIMEOUT_MS;
  const mode = exposureModeOf({ exposureMode: job.exposureMode, exposureJudge: deps.exposureJudge });
  let semanticOutcome: SemanticExposureOutcome | null = null;
  const semanticByMessage = new Map<number, SemanticExposureDecision>();
  if (mode !== 'off') {
    const exposureJudge = deps.exposureJudge ?? runSemanticExposureJudge;
    try {
      const rawOut = await withTimeout(exposureJudge(buildSemanticExposureJudgeInput(session.id, messages)), deps.exposureTimeoutMs ?? EXPOSURE_JUDGE_TIMEOUT_MS);
      const validated = validateSemanticExposureDecisions({ rawDecisions: Array.isArray(rawOut?.decisions) ? rawOut.decisions : [], messages });
      semanticOutcome = { mode, ok: true, model: str(rawOut?.model) || null, decisions: validated.decisions, invalidDecisions: validated.invalid };
      for (const decision of validated.decisions) semanticByMessage.set(decision.messageId, decision);
    } catch (error) {
      const code = error instanceof Error ? error.message : String(error);
      semanticOutcome = { mode, ok: false, model: null, decisions: [], invalidDecisions: 0, error: code };
      logger.warn('[transfer-evidence] semantic exposure judge unavailable (fail-open; no lexical fallback in on-mode)', { sessionId: session.id, mode, error: code });
    }
  }
  // 独立 exposure 日志先写：即使 judge 失败/0 候选也留下暴露日志。
  const exposureLogsWritten = await writeAnswerExposureLogs({ session, messages, mode, semanticOutcome, semanticByMessage, now: deps.now });
  const shadowEnabled = job.shadow === false ? false : (job.shadow === true || deps.shadowJudge != null);
  const shadowJudge = deps.shadowJudge ?? runTransferShadowJudge;
  const requestedShadowModel = str(job.shadowModel) || str(process.env.TRANSFER_EVIDENCE_SHADOW_MODEL) || DEFAULT_TRANSFER_SHADOW_JUDGE_MODEL;
  let output: TransferEvidenceJudgeOutput;
  let shadowSettled: PromiseSettledResult<TransferEvidenceJudgeOutput> | null = null;
  if (shadowEnabled) {
    const [aResult, bResult] = await Promise.allSettled([
      withTimeout(deps.judge({ context, criteriaByKc, messages }), timeoutMs),
      withTimeout(shadowJudge({ context, criteriaByKc, messages }), timeoutMs),
    ]);
    shadowSettled = bResult;
    if (aResult.status === 'rejected') {
      const code = aResult.reason instanceof Error ? aResult.reason.message : String(aResult.reason);
      logger.warn('[transfer-evidence] judge failed/timed out; 0 rows (fail-open, no fallback)', { sessionId: session.id, userId: session.userId, error: code });
      return { result: { ...makeEmptyWrite(), reasons: ['judge-failed:' + code], exposureLogsWritten, exposureMode: mode }, evidenceUnavailable: true };
    }
    output = aResult.value;
  } else {
    try {
      output = await withTimeout(deps.judge({ context, criteriaByKc, messages }), timeoutMs);
    } catch (error) {
      const code = error instanceof Error ? error.message : String(error);
      logger.warn('[transfer-evidence] judge failed/timed out; 0 rows (fail-open, no fallback)', { sessionId: session.id, userId: session.userId, error: code });
      return { result: { ...makeEmptyWrite(), reasons: ['judge-failed:' + code], exposureLogsWritten, exposureMode: mode }, evidenceUnavailable: true };
    }
  }
  const proposals = Array.isArray(output?.candidates) ? output.candidates.slice(0, MAX_JUDGE_CANDIDATES) : [];
  const seen = new Set<string>();
  let skipped = 0;
  const reasons: string[] = [];
  const rowIds: string[] = [];
  let needsReview = 0;
  let active = 0;
  let capped = 0;
  let exposed = 0;
  const validValues: NormalizedTransferEvidence[] = [];
  for (const proposal of proposals) {
    const validation = validateTransferEvidenceProposal({ proposal, messages, criteriaByKc, context });
    if (!validation.ok) {
      skipped += 1;
      reasons.push('reason' in validation ? validation.reason : 'invalid-proposal');
      continue;
    }
    const value = validation.value;
    const dedupeKey = value.messageId + ':' + value.kcId + ':' + value.criterionId;
    if (seen.has(dedupeKey)) { skipped += 1; reasons.push('duplicate-proposal'); continue; }
    seen.add(dedupeKey);
    validValues.push(value);
  }
  let shadowOutcome: TransferJudgeShadowOutcome | undefined;
  let shadowSummary: TransferJudgeAgreementSummary | null = null;
  if (shadowEnabled) {
    if (shadowSettled && shadowSettled.status === 'fulfilled') {
      const bOutput = shadowSettled.value;
      shadowSummary = compareTransferJudgeOutputs(validValues, Array.isArray(bOutput?.candidates) ? bOutput.candidates : []);
      shadowOutcome = {
        enabled: true, ok: true, model: str(bOutput?.model) || requestedShadowModel,
        agree: shadowSummary.agree, disagree: shadowSummary.disagree, substanceAgree: shadowSummary.substanceAgree,
        missing: shadowSummary.missing, bOnly: shadowSummary.bOnly, bInvalid: shadowSummary.bInvalid,
      };
      logger.info('[transfer-evidence] shadow judge summary', {
        sessionId: session.id, modelA: output?.model ?? null, modelB: shadowOutcome.model,
        totalA: shadowSummary.totalA, totalB: shadowSummary.totalB, agree: shadowSummary.agree,
        substanceAgree: shadowSummary.substanceAgree, disagree: shadowSummary.disagree, missing: shadowSummary.missing, bOnly: shadowSummary.bOnly, bInvalid: shadowSummary.bInvalid,
      });
    } else {
      const reason = shadowSettled && shadowSettled.status === 'rejected'
        ? (shadowSettled.reason instanceof Error ? shadowSettled.reason.message : String(shadowSettled.reason))
        : 'shadow-not-run';
      shadowOutcome = { enabled: true, ok: false, model: requestedShadowModel, error: reason };
      logger.warn('[transfer-evidence] shadow judge failed/timed out; A-only evidence unchanged (shadow is non-blocking)', { sessionId: session.id, modelB: requestedShadowModel, error: reason });
    }
  }
  if (proposals.length === 0) {
    return { result: { ...makeEmptyWrite(), reasons: ['no-candidates'], exposureLogsWritten, exposureMode: mode, ...(shadowOutcome ? { shadow: shadowOutcome } : {}) }, evidenceUnavailable: false };
  }
  if (validValues.length === 0) {
    return { result: { ...makeEmptyWrite(), skipped, reasons: Array.from(new Set(reasons)).slice(0, 20), exposureLogsWritten, exposureMode: mode, ...(shadowOutcome ? { shadow: shadowOutcome } : {}) }, evidenceUnavailable: false };
  }
  let t2Observations: TurnObservationRecord[] = [];
  if (process.env.TEACHING_ROUTING_V2 !== '0') {
    try {
      t2Observations = await listTurnObservations(session.id, { limit: 100 });
    } catch {
      t2Observations = [];
    }
  }
  const userMessageIds = messages.filter((m) => m.role === 'user').map((m) => m.id);
  for (const value of validValues) {
    const userMessage = messages.find((m) => m.id === value.messageId);
    const learnerTurnIdx = userMessageIds.indexOf(value.messageId);
    const t2Judge = learnerTurnIdx >= 0
      ? matchT2JudgeForLearnerTurn({ learnerMessageIndex: learnerTurnIdx, observations: t2Observations })
      : null;
    const exposureLog = t2Judge
      ? buildExposureLogFromT2Judge({
          judge: t2Judge,
          textLength: (userMessage?.content ?? value.quote.text).length,
          quoteLength: value.quote.text.length,
          checkedTeacherMessageCount: messages.filter((m) => m.role === 'assistant' && m.id < value.messageId).length,
        })
      : composeAnswerExposureLog(
          deriveAnswerExposureLog({
            text: userMessage?.content ?? value.quote.text,
            quoteText: value.quote.text,
            messageId: value.messageId,
            messages,
          }),
          semanticOutcome,
          mode,
          semanticByMessage.get(value.messageId) ?? null,
        );
    const cappedValue = applyAnswerExposureCap(value, exposureLog);
    const eventId = `tr:${session.id}:${value.messageId}:${value.kcId}:${value.criterionId}`;
    const evidenceKey = 'transfer:evidence';
    const id = rowIdFor(eventId);
    const shadowComparison = shadowSummary?.byKey[judgeKeyOf(value.messageId, value.kcId, value.criterionId)];
    const judgeShadow = shadowEnabled ? {
      version: 'transfer-judge-shadow-v1',
      model: shadowOutcome?.model ?? requestedShadowModel,
      ok: shadowOutcome?.ok === true,
      ...(shadowOutcome?.ok === false && shadowOutcome.error ? { error: shadowOutcome.error } : {}),
      agreement: shadowSummary ? (shadowComparison?.agreement ?? 'missing') : 'unavailable',
      quoteMatches: shadowComparison?.quoteMatches ?? false,
      fieldsAgree: shadowComparison?.fieldsAgree ?? false,
      fieldConflicts: shadowComparison?.fieldConflicts ?? [],
      bCandidate: shadowComparison?.bCandidate ?? null,
      bOnlyCount: shadowSummary?.bOnly ?? 0,
      bOnlyCandidates: shadowSummary?.bOnlyCandidates ?? [],
      bInvalidCount: shadowSummary?.bInvalid ?? 0,
    } : null;
    const payload = {
      schema: 'transfer:evidence/v1',
      kcId: value.kcId,
      conceptId: value.conceptId,
      kcName: value.kcName,
      criterionId: value.criterionId,
      criterionText: value.criterionText,
      quote: value.quote,
      level: value.level,
      independence: cappedValue.independence,
      independent: cappedValue.independent,
      correct: value.correct,
      wrongConcept: value.wrongConcept,
      confidence: value.confidence,
      truthCardVersion: value.truthCardVersion,
      truthCardSourceStatus: value.truthCardSourceStatus,
      gateEligible: cappedValue.gateEligible,
      coveredEligible: cappedValue.coveredEligible,
      status: cappedValue.status,
      statusReason: cappedValue.status === 'active' ? 'verified-truthcard' : 'pilot-draft-truthcard-needs-review',
      judge: { kind: 'single', version: JUDGE_VERSION, model: output?.model ?? null, independence: cappedValue.independenceCap.original },
      ...(judgeShadow ? { judgeShadow } : {}),
      answerExposureLog: cappedValue.answerExposureLog,
      independenceCap: cappedValue.independenceCap,
      ...(semanticOutcome ? { semanticExposure: { mode, ok: semanticOutcome.ok, model: semanticOutcome.model, invalidDecisions: semanticOutcome.invalidDecisions, ...(semanticOutcome.error ? { error: semanticOutcome.error } : {}) } } : {}),
      taskId: session.taskId,
    };
    await prisma.learner_evidence.upsert({
      where: { eventId_evidenceKey: { eventId, evidenceKey } },
      create: {
        id, eventId, evidenceKey, userId: session.userId, pathId: session.learningPathId, taskId: session.taskId,
        sessionId: session.id, evidenceType: 'transfer:evidence', recordClass: 'evidence', actorType: 'user', sourceType: 'dialogue',
        scorerType: 'model-rubric', measurementType: 'transfer', payload: JSON.stringify(payload),
        confidence: cappedValue.confidence, occurredAt: cappedValue.occurredAt,
      },
      update: { payload: JSON.stringify(payload), confidence: cappedValue.confidence, occurredAt: cappedValue.occurredAt, recordClass: 'evidence' },
    });
    rowIds.push(id);
    if (exposureLog.cap !== 'none') {
      exposed += 1;
      logger.info('[transfer-evidence] answer exposure detected; independence capped (code-side)', {
        sessionId: session.id, messageId: value.messageId, kcId: value.kcId, criterionId: value.criterionId,
        cap: exposureLog.cap, decisionSource: exposureLog.decisionSource ?? 'lexical-guard',
        originalIndependence: cappedValue.independenceCap.original, finalIndependence: cappedValue.independenceCap.final,
        maxCommonChars: exposureLog.maxCommonChars, overlapRatio: exposureLog.overlapRatio,
      });
    }
    if (cappedValue.independenceCap.applied) capped += 1;
    if (cappedValue.status === 'active') active += 1; else needsReview += 1;
  }
  return {
    result: {
      written: rowIds.length, skipped, reasons: Array.from(new Set(reasons)).slice(0, 20), rowIds, needsReview, active, capped, exposed,
      exposureLogsWritten, exposureMode: mode,
      ...(shadowOutcome ? { shadow: shadowOutcome } : {}),
    },
    evidenceUnavailable: false,
  };
}

/**
 * 为一节已收束的课堂产出 transfer:evidence（C8：先落 DB-backed job，再 judge；失败留 pending 供重试）。
 * 默认 enabled=false（零成本、零行为变化）；幂等：同 (session,message,kc,criterion) 的 eventId 固定。
 * judge 失败/超时 → 0 行（fail-open，不回落旧证据）；job 落 pending 并标 evidenceUnavailable。
 */
export async function emitTransferEvidenceForSession(args: {
  session: { id: string; userId: string; learningPathId?: string | null; taskId?: string | null; mode?: string | null };
  context: TransferEvidenceContext;
  messages: TransferEvidenceMessage[];
  enabled?: boolean;
  judge?: TransferEvidenceJudge;
  timeoutMs?: number;
  /** 影子第二 judge：只记录 B 与一致性，不改变 A 的 active/gateEligible 资格。 */
  shadow?: boolean;
  shadowJudge?: TransferEvidenceJudge;
  shadowModel?: string;
  /** C7 语义 exposure：off（默认，旧词面守卫）/ shadow（只留痕）/ on（语义决定，失败 fail-open 不回退词面）。 */
  exposureMode?: ExposureDecisionMode;
  exposureJudge?: SemanticExposureJudge;
  exposureTimeoutMs?: number;
}): Promise<TransferEvidenceWriteResult> {
  const empty = makeEmptyWrite();
  const { session, context, messages, enabled = false } = args;
  if (!enabled) return { ...empty, reasons: ['evidence-v2-disabled'] };
  if (session.mode && session.mode !== 'tutor') return { ...empty, reasons: ['session-mode-not-tutor'] };
  if (!session.id || !session.userId || !session.learningPathId || !session.taskId) {
    return { ...empty, reasons: ['session-identity-incomplete'] };
  }
  const criteriaByKc = buildTransferCriteriaByKc(context);
  if (criteriaByKc.size === 0) return { ...empty, reasons: ['no-truthcard-criteria'] };
  const userMessages = messages.filter((m) => m.role === 'user' && typeof m.content === 'string' && m.content.trim().length > 0);
  if (userMessages.length === 0) return { ...empty, reasons: ['no-user-messages'] };
  const nowIso = new Date().toISOString();
  const jobBase: TransferEvidenceJobPayload = {
    schemaVersion: 'transfer-evidence-job-v1', status: 'judging',
    session: { id: session.id, userId: session.userId, learningPathId: session.learningPathId, taskId: session.taskId, mode: session.mode ?? 'tutor' },
    context, messages, shadow: args.shadow, shadowModel: args.shadowModel, timeoutMs: args.timeoutMs, exposureMode: args.exposureMode,
    attempts: 0, maxAttempts: TRANSFER_JOB_MAX_ATTEMPTS, nextRunAt: null, lastError: null, evidenceUnavailable: false,
    createdAt: nowIso, updatedAt: nowIso,
  };
  const persisted = await persistTransferEvidenceJob(jobBase);
  const jobId = persisted ? jobRowIdFor(session.id) : undefined;
  const deps: ExecuteJobDeps = { judge: args.judge ?? defaultJudge, shadowJudge: args.shadowJudge, exposureJudge: args.exposureJudge, exposureTimeoutMs: args.exposureTimeoutMs };
  try {
    const { result, evidenceUnavailable } = await executeTransferEvidenceJob(jobBase, deps);
    if (evidenceUnavailable) {
      const attempts = 1;
      const willRetry = attempts < jobBase.maxAttempts;
      const updated: TransferEvidenceJobPayload = {
        ...jobBase, status: willRetry ? 'pending' : 'failed', attempts,
        nextRunAt: willRetry ? new Date(Date.now() + retryDelayFor(attempts)).toISOString() : null,
        lastError: result.reasons.join(',').slice(0, 500), evidenceUnavailable: true, updatedAt: new Date().toISOString(), result: jobSummary(result),
      };
      const saved = await persistTransferEvidenceJob(updated);
      if (saved && willRetry && updated.nextRunAt) {
        scheduleTransferEvidenceRetry({
          sessionId: session.id,
          userId: session.userId,
          pathId: session.learningPathId ?? null,
          nextRunAt: new Date(updated.nextRunAt!),
        });
      }
      return { ...result, evidenceUnavailable: true, ...(saved ? { jobId, jobStatus: updated.status, retryScheduled: willRetry } : {}) };
    }
    const completed: TransferEvidenceJobPayload = {
      schemaVersion: 'transfer-evidence-job-v1', status: 'completed', session: jobBase.session,
      attempts: 1, maxAttempts: jobBase.maxAttempts, nextRunAt: null, lastError: null, evidenceUnavailable: false,
      createdAt: jobBase.createdAt, updatedAt: new Date().toISOString(), result: jobSummary(result),
    };
    const saved = await persistTransferEvidenceJob(completed);
    return { ...result, evidenceUnavailable: false, ...(saved ? { jobId, jobStatus: 'completed', retryScheduled: false } : {}) };
  } catch (error) {
    const code = error instanceof Error ? error.message : String(error);
    logger.warn('[transfer-evidence] durable job execution failed; queued for retry (fail-open)', { sessionId: session.id, error: code });
    const attempts = 1;
    const willRetry = attempts < jobBase.maxAttempts;
    const updated: TransferEvidenceJobPayload = {
      ...jobBase, status: willRetry ? 'pending' : 'failed', attempts,
      nextRunAt: willRetry ? new Date(Date.now() + retryDelayFor(attempts)).toISOString() : null,
      lastError: code.slice(0, 500), evidenceUnavailable: true, updatedAt: new Date().toISOString(),
    };
    const saved = await persistTransferEvidenceJob(updated);
    if (saved && willRetry && updated.nextRunAt) {
      scheduleTransferEvidenceRetry({
        sessionId: session.id,
        userId: session.userId,
        pathId: session.learningPathId ?? null,
        nextRunAt: new Date(updated.nextRunAt!),
      });
    }
    return { ...empty, reasons: ['emit-failed:' + code], evidenceUnavailable: true, ...(saved ? { jobId, jobStatus: updated.status, retryScheduled: willRetry } : {}) };
  }
}

/**
 * 重试 DB 中到期（nextRunAt<=now）的 pending transfer-evidence job：judge 成功 → 写 row + job completed；
 * 再失败 → 退避回 pending；达到 maxAttempts → failed 且 evidenceUnavailable。
 * 由进程级轮询/运维脚本调用；不抛错（逐 job fail-open，便于 review/启动链安全调用）。
 */
export async function drainPendingTransferEvidenceJobs(options: {
  userId?: string; pathId?: string; limit?: number; now?: Date;
  judge?: TransferEvidenceJudge; shadowJudge?: TransferEvidenceJudge; exposureJudge?: SemanticExposureJudge;
  exposureMode?: ExposureDecisionMode; exposureTimeoutMs?: number;
} = {}): Promise<TransferEvidenceDrainResult> {
  const now = options.now ?? new Date();
  const limit = Math.max(1, Math.min(20, options.limit ?? 5));
  const rows = await readTransferEvidenceJobs({ userId: options.userId, pathId: options.pathId });
  const due = rows.filter(({ job }) => job.status === 'pending' && (!job.nextRunAt || new Date(job.nextRunAt).getTime() <= now.getTime()));
  const out: TransferEvidenceDrainResult = { scanned: rows.length, due: due.length, attempted: 0, succeeded: 0, stillPending: 0, exhausted: 0, written: 0, evidenceUnavailable: 0, jobIds: [] };
  for (const { id, job } of due.slice(0, limit)) {
    if (!job.context || !Array.isArray(job.messages)) {
      const updated: TransferEvidenceJobPayload = { ...job, status: 'failed', lastError: 'job-snapshot-missing', evidenceUnavailable: true, updatedAt: new Date().toISOString() };
      await persistTransferEvidenceJob(updated);
      out.exhausted += 1; out.evidenceUnavailable += 1; out.jobIds.push(id);
      continue;
    }
    out.attempted += 1; out.jobIds.push(id);
    const attempts = Math.max(0, Number(job.attempts) || 0) + 1;
    const deps: ExecuteJobDeps = {
      judge: options.judge ?? defaultJudge,
      shadowJudge: options.shadowJudge,
      exposureJudge: options.exposureJudge,
      exposureTimeoutMs: options.exposureTimeoutMs,
      now,
    };
    try {
      const jobForRun: TransferEvidenceJobPayload = { ...job, exposureMode: options.exposureMode ?? job.exposureMode, attempts };
      const { result, evidenceUnavailable } = await executeTransferEvidenceJob(jobForRun, deps);
      if (evidenceUnavailable) {
        const willRetry = attempts < Math.max(1, Number(job.maxAttempts) || TRANSFER_JOB_MAX_ATTEMPTS);
        const updated: TransferEvidenceJobPayload = {
          ...job, status: willRetry ? 'pending' : 'failed', attempts,
          nextRunAt: willRetry ? new Date(now.getTime() + retryDelayFor(attempts)).toISOString() : null,
          lastError: result.reasons.join(',').slice(0, 500), evidenceUnavailable: true, updatedAt: new Date().toISOString(), result: jobSummary(result),
        };
        await persistTransferEvidenceJob(updated);
        out.evidenceUnavailable += 1;
        if (willRetry) out.stillPending += 1; else out.exhausted += 1;
        continue;
      }
      const completed: TransferEvidenceJobPayload = {
        schemaVersion: 'transfer-evidence-job-v1', status: 'completed', session: job.session, attempts,
        maxAttempts: job.maxAttempts, nextRunAt: null, lastError: null, evidenceUnavailable: false,
        createdAt: job.createdAt, updatedAt: new Date().toISOString(), result: jobSummary(result),
      };
      await persistTransferEvidenceJob(completed);
      out.succeeded += 1; out.written += result.written;
    } catch (error) {
      const code = error instanceof Error ? error.message : String(error);
      const willRetry = attempts < Math.max(1, Number(job.maxAttempts) || TRANSFER_JOB_MAX_ATTEMPTS);
      const updated: TransferEvidenceJobPayload = {
        ...job, status: willRetry ? 'pending' : 'failed', attempts,
        nextRunAt: willRetry ? new Date(now.getTime() + retryDelayFor(attempts)).toISOString() : null,
        lastError: code.slice(0, 500), evidenceUnavailable: true, updatedAt: new Date().toISOString(),
      };
      await persistTransferEvidenceJob(updated);
      out.evidenceUnavailable += 1;
      if (willRetry) out.stillPending += 1; else out.exhausted += 1;
    }
  }
  return out;
}

let transferEvidenceQueueTimer: NodeJS.Timeout | null = null;

/** 启动进程内 DB 队列轮询（unref，不阻止退出）；返回停止函数。重复调用幂等。 */
export function startTransferEvidenceQueueWorker(options: { intervalMs?: number } = {}): () => void {
  if (transferEvidenceQueueTimer) return () => {};
  const envMs = Number(process.env.TRANSFER_EVIDENCE_QUEUE_POLL_MS);
  const intervalMs = options.intervalMs ?? (Number.isFinite(envMs) && envMs >= 5000 ? envMs : 60_000);
  transferEvidenceQueueTimer = setInterval(() => {
    void drainPendingTransferEvidenceJobs({ limit: 3 }).catch((error) => {
      logger.warn('[transfer-evidence] durable queue drain failed (will retry next tick)', { error: error instanceof Error ? error.message : String(error) });
    });
  }, intervalMs);
  transferEvidenceQueueTimer.unref?.();
  return () => { if (transferEvidenceQueueTimer) { clearInterval(transferEvidenceQueueTimer); transferEvidenceQueueTimer = null; } };
}

// 2026-12-29：重试调度已统一迁入 background_jobs 的 followup 泳道
// （teaching.transfer-evidence-retry），不再在模块顶层自启独立 setInterval。
// startTransferEvidenceQueueWorker 保留供 CLI / 显式调试使用。
