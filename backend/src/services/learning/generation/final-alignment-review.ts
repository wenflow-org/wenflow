import prisma from '../../../config/database';
import { callPrompt } from '../../../composers/prompt-composer';
import { loadPromptFile } from '../../../composers/prompt-files/loader';
import { logger } from '../../../utils/logger';

/** 最终导向对齐评审：读原始 goal 契约 + 调整事件 + 最终课堂证据，独立判 verdict；只写评审记录，不改路径/课堂。 */

export type FinalAlignmentVerdict = 'aligned' | 'legitimate_deviation' | 'drift' | 'insufficient_evidence';
export type FinalAlignmentConfidence = 'high' | 'medium' | 'low';

export interface FinalAlignmentReviewOutput {
  verdict: FinalAlignmentVerdict;
  confidence: FinalAlignmentConfidence;
  summary: string;
  evidence: string[];
  caveats: string[];
  adjustedStopping?: string | null;
}

export interface FinalAlignmentReviewRecord extends FinalAlignmentReviewOutput {
  status: 'completed';
  reviewer: 'skill:final-alignment-reviewer';
  reviewerKind: 'final_alignment';
  reviewedAt: string;
  pathVersion: string | null;
}

const PROMPT = loadPromptFile('skill:final-alignment-reviewer')?.systemPrompt || '';
const VERDICTS: FinalAlignmentVerdict[] = ['aligned', 'legitimate_deviation', 'drift', 'insufficient_evidence'];
const CONFIDENCES: FinalAlignmentConfidence[] = ['high', 'medium', 'low'];

function parseJsonRecord(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'string' || !raw.trim()) return {};
  try { const v = JSON.parse(raw); return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {}; } catch { return {}; }
}

export function validateFinalAlignmentReviewOutput(parsed: unknown):
  | { valid: true; value: FinalAlignmentReviewOutput }
  | { valid: false; failureReason: string } {
  const p = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  const verdict = p.verdict;
  const confidence = p.confidence;
  const summary = typeof p.summary === 'string' ? p.summary.trim() : '';
  const evidence = Array.isArray(p.evidence) ? p.evidence.map((x) => String(x).trim()).filter(Boolean) : [];
  const caveats = Array.isArray(p.caveats) ? p.caveats.map((x) => String(x).trim()).filter(Boolean) : [];
  const failureReason = !VERDICTS.includes(verdict as FinalAlignmentVerdict)
    ? 'verdict 必须是 aligned | legitimate_deviation | drift | insufficient_evidence'
    : !CONFIDENCES.includes(confidence as FinalAlignmentConfidence)
      ? 'confidence 必须是 high | medium | low'
      : !summary ? 'summary 不能为空'
      : evidence.length === 0 ? 'evidence 至少 1 条，引用原始 stopping/课堂证据/调整记录'
      : '';
  if (failureReason) return { valid: false, failureReason };
  return {
    valid: true,
    value: {
      verdict: verdict as FinalAlignmentVerdict,
      confidence: confidence as FinalAlignmentConfidence,
      summary, evidence, caveats,
      adjustedStopping: typeof p.adjustedStopping === 'string' && p.adjustedStopping.trim() ? p.adjustedStopping.trim() : null,
    },
  };
}

function summarizeAdjustment(kind: string, payload: Record<string, unknown>, occurredAt: Date | null) {
  return {
    kind, occurredAt: occurredAt ? occurredAt.toISOString() : null,
    stageNumber: payload.stageNumber ?? null,
    baseline: payload.baseline ?? null, adjusted: payload.adjusted ?? null, direction: payload.direction ?? null,
    reasons: payload.reasons ?? null,
    redesignedTaskCount: payload.redesignedTaskCount ?? null,
    preservedCompletedTaskCount: payload.preservedCompletedTaskCount ?? null,
    reason: payload.reason ?? null, triggerSource: payload.triggerSource ?? null,
  };
}

/** 构建只读 reviewPacket；只取评审需要的证据，不把整场对话全文塞进 prompt。 */
export async function buildFinalAlignmentReviewPacket(pathId: string) {
  const path = await prisma.learning_paths.findUnique({
    where: { id: pathId },
    include: {
      milestones: { orderBy: { stageNumber: 'asc' }, include: { subtasks: { select: { id: true, status: true, estimatedMinutes: true } } } },
    },
  });
  if (!path) return null;
  const conv = await prisma.goal_conversations.findFirst({ where: { learningPathId: pathId }, select: { id: true, collectedData: true } });
  const collected = parseJsonRecord(conv?.collectedData);
  const clarification = collected.clarification && typeof collected.clarification === 'object' ? collected.clarification as Record<string, unknown> : {};
  const messages = Array.isArray(collected.messages) ? collected.messages as Array<Record<string, unknown>> : [];
  const rawGoal = messages.find((m) => m.role === 'user' && typeof m.content === 'string')?.content || null;
  const template = parseJsonRecord(path.aiPromptTemplate);
  const generation = template._generation && typeof template._generation === 'object' ? template._generation as Record<string, unknown> : {};
  const replanSnapshots = Array.isArray(template.replanSnapshots) ? template.replanSnapshots : [];
  const adjustmentsRaw = await prisma.learner_evidence.findMany({
    where: { pathId, evidenceKey: { in: ['difficulty-adjustment', 'path:adjusted'] } },
    orderBy: { occurredAt: 'asc' },
    select: { evidenceKey: true, payload: true, occurredAt: true },
  });
  const adjustments = adjustmentsRaw.map((row) => summarizeAdjustment(row.evidenceKey, parseJsonRecord(row.payload), row.occurredAt));
  const sessionsRaw = await prisma.teaching_sessions.findMany({
    where: { learningPathId: pathId },
    orderBy: { startTime: 'asc' },
    select: { id: true, status: true, duration: true, teachingState: true },
  });
  const reports = sessionsRaw.map((s) => {
    const st = parseJsonRecord(s.teachingState);
    const art = st.sessionArtifacts && typeof st.sessionArtifacts === 'object' ? st.sessionArtifacts as Record<string, unknown> : {};
    const r = art.lessonReport && typeof art.lessonReport === 'object' ? art.lessonReport as Record<string, unknown> : {};
    return {
      sessionId: s.id, status: s.status, durationMin: s.duration,
      met: r.met ?? null, independentCount: r.independentCount ?? null, requiredIndependent: r.requiredIndependent ?? null,
      coveredKcs: Array.isArray(r.coveredKcs) ? r.coveredKcs : [], missingKcs: Array.isArray(r.missingKcs) ? r.missingKcs : [],
      reasons: Array.isArray(r.reasons) ? r.reasons : [],
    };
  });
  const covered = [...new Set(reports.flatMap((r) => r.coveredKcs.map(String)))];
  const missing = [...new Set(reports.flatMap((r) => r.missingKcs.map(String)))];
  const subtasks = path.milestones.flatMap((m) => m.subtasks);
  const packet = {
    path: {
      id: path.id, title: path.title, status: path.status, topology: (path as { pathTopology?: string | null }).pathTopology ?? null,
      completedMilestones: path.completedMilestones, totalMilestones: path.totalMilestones, estimatedHours: path.estimatedHours,
      replanMode: path.replanMode, replanReason: path.replanReason, replanTriggerSource: path.replanTriggerSource,
      milestones: path.milestones.map((m) => ({ stageNumber: m.stageNumber, title: m.title, status: m.status, estimatedHours: m.estimatedHours })),
      subtasks: { total: subtasks.length, completed: subtasks.filter((t) => t.status === 'completed').length },
    },
    goalContract: {
      conversationId: conv?.id ?? null, rawGoal,
      core: clarification.core ?? null, baseline: clarification.baseline ?? null, stopping: clarification.stopping ?? null,
      constraints: clarification.constraints ?? null, assumptions: clarification.assumptions ?? null,
    },
    pathChanges: {
      replanMode: path.replanMode ?? null, replanReason: path.replanReason ?? null, replanTriggerSource: path.replanTriggerSource ?? null,
      replanSnapshotsCount: replanSnapshots.length,
      priorTaskIdsInSnapshots: replanSnapshots.map((s) => (s as { priorTaskIds?: unknown }).priorTaskIds ?? null),
    },
    adjustments,
    finalEvidence: {
      sessions: reports.length, completedSessions: reports.filter((r) => r.status === 'completed').length,
      metTrue: reports.filter((r) => r.met === true).length, coveredKcs: covered, missingKcs: missing, reports,
    },
  };
  return { packet, pathVersion: typeof generation.pathVersion === 'string' ? generation.pathVersion : null };
}

/** 独立 final-alignment reviewer 调用；返回一条待合并评审记录。 */
export async function evaluateFinalAlignmentForPath(pathId: string): Promise<{ record: FinalAlignmentReviewRecord; pathVersion: string | null } | null> {
  const built = await buildFinalAlignmentReviewPacket(pathId);
  if (!built) return null;
  if (!PROMPT) throw new Error('FINAL_ALIGNMENT_PROMPT_MISSING');
  const result = await callPrompt<unknown, FinalAlignmentReviewOutput>({
    agentId: 'skill:final-alignment-reviewer',
    defaultSystemPrompt: PROMPT,
    requireActivePrompt: false,
    caller: { skillId: 'final-alignment-reviewer' },
    buildUserPayload: (payload) => payload as Record<string, unknown>,
    validateParsedOutput: (parsed) => {
      const v = validateFinalAlignmentReviewOutput(parsed);
      if (v.valid) return { valid: true };
      return { valid: false, failureReason: (v as { failureReason?: string }).failureReason || 'invalid final alignment output' };
    },
    normalizeOutput: (parsed) => {
      const v = validateFinalAlignmentReviewOutput(parsed);
      if (v.valid) return v.value;
      throw new Error((v as { failureReason?: string }).failureReason || 'invalid final alignment output');
    },
    retryStrategy: {
      maxAttempts: 2,
      onValidationFail: ({ failureReason }) => `请只输出合法 JSON：verdict 四选一、confidence high|medium|low、summary、evidence 至少1条、caveats 数组。上次失败：${failureReason}`,
    },
  }, built.packet);
  if (!result.success || !result.output) {
    throw new Error(result.error?.message || 'FINAL_ALIGNMENT_REVIEW_FAILED');
  }
  const output = result.output;
  const record: FinalAlignmentReviewRecord = {
    ...output, status: 'completed', reviewer: 'skill:final-alignment-reviewer', reviewerKind: 'final_alignment',
    reviewedAt: new Date().toISOString(), pathVersion: built.pathVersion,
  };
  return { record, pathVersion: built.pathVersion };
}

/** 将评审记录写入 aiPromptTemplate._generation（append-only history）；失败抛出交给后台队列重试。 */
export async function runFinalAlignmentReviewForPath(pathId: string): Promise<FinalAlignmentReviewRecord | null> {
  const evaluated = await evaluateFinalAlignmentForPath(pathId);
  if (!evaluated) return null;
  const { record } = evaluated;
  await prisma.$transaction(async (tx) => {
    const current = await tx.learning_paths.findUnique({ where: { id: pathId }, select: { aiPromptTemplate: true } });
    if (!current) throw new Error('FINAL_ALIGNMENT_PATH_MISSING');
    const template = parseJsonRecord(current.aiPromptTemplate);
    const generation = template._generation && typeof template._generation === 'object' ? template._generation as Record<string, unknown> : {};
    const previousHistory = Array.isArray(generation.finalAlignmentReviewHistory) ? generation.finalAlignmentReviewHistory as unknown[] : [];
    const history = [...previousHistory, record].slice(-10);
    await tx.learning_paths.update({
      where: { id: pathId },
      data: { aiPromptTemplate: JSON.stringify({ ...template, _generation: { ...generation, finalAlignmentReview: record, finalAlignmentReviewHistory: history } }), updatedAt: new Date() },
    });
  });
  logger.info('[final-alignment-review] 完成独立最终对齐评审', { pathId, verdict: record.verdict, confidence: record.confidence, reviewer: record.reviewer });
  return record;
}
