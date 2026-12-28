/**
 * 涌现候选升格：校验 mapping 输出（回显 sourceCandidateId）并写入路径级版本账本（CAS）。
 */
import prisma from '../../../config/database';
import { logger } from '../../../utils/logger';
import { normalizeTruthCardWithDiagnostics, type TruthCardV1 } from '../../../core/truth-card';
import {
  EMERGENT_CANDIDATE_PROMOTION_EVIDENCE_KEY,
  EMERGENT_CANDIDATE_PROMOTION_SCHEMA,
  EMERGENT_CANDIDATE_REVIEW_MIN_QUOTE_LENGTH,
  EMERGENT_KC_PROMOTION_KEEP_VERSIONS,
  EMERGENT_KC_PROMOTION_LEDGER_SCHEMA,
  EMERGENT_KC_PROMOTION_TEMPLATE_KEY,
  EmergentPromotionError,
  KC_TAXONOMY_VALUES,
  asRecord,
  fail,
  isValidReviewerId,
  nonEmptyString,
  sha1Hex,
  type EmergentCandidatePromotionRecord,
  type EmergentPromotionDelta,
  type EmergentPromotionLedger,
  type PromoteMappedCandidateInput,
  type PromoteMappedCandidateResult,
  type PromotedTaskKcLink,
} from './types';
import { loadPromotionEvidenceRows } from './review';
import {
  collectAnnotationConceptIds,
  collectAnnotationKcIds,
  findExistingTaskLinkIndex,
  parseEmergentCandidatePromotionRecord,
  parseTemplateJson,
  readEmergentPromotionLedger,
} from './ledger';
import { listEmergentCandidateBoard } from './board';

interface ParsedMappingKc {
  conceptId: string;
  kcId: string;
  name: string;
  shortLabel: string;
  taxonomy: string;
  claim: string;
  truthCard: TruthCardV1;
  prerequisiteKCs: string[];
  taskKcLinks: PromotedTaskKcLink[];
  /** 对应 mapping 输出里的 linking 信息（用于 delta）。 */
  rawKc: Record<string, unknown>;
}

function extractMappingKcsByCandidate(mappingOutput: unknown, candidateId: string): Array<{ conceptId: string; kc: Record<string, unknown> }> {
  const record = asRecord(mappingOutput);
  const out: Array<{ conceptId: string; kc: Record<string, unknown> }> = [];
  const groups = Array.isArray(record?.conceptKcs) ? record!.conceptKcs as unknown[] : [];
  for (const group of groups) {
    const groupRecord = asRecord(group);
    if (!groupRecord) continue;
    const conceptId = nonEmptyString(groupRecord.conceptId) ?? '';
    const kcs = Array.isArray(groupRecord.kcs) ? groupRecord.kcs as unknown[] : [];
    for (const kc of kcs) {
      const kcRecord = asRecord(kc);
      if (!kcRecord) continue;
      if (nonEmptyString(kcRecord.sourceCandidateId) === candidateId) {
        out.push({ conceptId, kc: kcRecord });
      }
    }
  }
  return out;
}

function buildPromotionValidation(
  mappingOutput: unknown,
  candidateId: string,
  context: {
    template: Record<string, unknown>;
    annotation: Record<string, unknown> | null;
    ledger: EmergentPromotionLedger | null;
  },
): ParsedMappingKc {
  const { template, annotation, ledger } = context;
  const matches = extractMappingKcsByCandidate(mappingOutput, candidateId);
  if (matches.length === 0) {
    fail('mapping-missing-candidate', 'mappingOutput has no KC echoing sourceCandidateId for this candidate');
  }
  if (matches.length > 1) {
    fail('mapping-ambiguous-candidate', 'mappingOutput contains more than one KC for the same candidateId');
  }
  const { conceptId: rawConceptId, kc } = matches[0];
  const conceptId = nonEmptyString(rawConceptId);
  const kcId = nonEmptyString(kc.kcId);
  if (!conceptId) fail('mapping-missing-concept', 'candidate KC has no parent conceptId');
  if (!kcId) fail('mapping-missing-kc-id', 'candidate KC has no kcId');
  if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/.test(kcId)) {
    fail('mapping-invalid-kc-id', 'kcId must be a stable id (letters/digits/_.:- , <= 80 chars)');
  }

  const existingKcIds = collectAnnotationKcIds(annotation, ledger);
  if (existingKcIds.has(kcId)) fail('kc-id-collision', 'kcId already exists in this path; refusing to overwrite an existing KC');

  const conceptIds = collectAnnotationConceptIds(template, annotation);
  if (conceptIds.size > 0 && !conceptIds.has(conceptId)) {
    fail('unknown-concept-id', 'conceptId does not match any concept group / coreConcept in this path');
  }

  const name = nonEmptyString(kc.name);
  const shortLabel = nonEmptyString(kc.shortLabel);
  if (!name) fail('mapping-missing-name', 'candidate KC has no name');
  if (!shortLabel) fail('mapping-missing-short-label', 'candidate KC has no shortLabel');
  const taxonomy = nonEmptyString(kc.taxonomy);
  if (!taxonomy || !KC_TAXONOMY_VALUES.includes(taxonomy)) {
    fail('mapping-invalid-taxonomy', 'taxonomy must be one of factual|conceptual|procedural|metacognitive');
  }

  // truthCard：强制 draft（模型不得自报 verified；路径升格不等于真值审校）+ 权威身份收口。
  const rawCard = asRecord(kc.truthCard);
  if (!rawCard) fail('mapping-missing-truth-card', 'candidate KC has no truthCard object');
  const forcedDraft: Record<string, unknown> = {
    ...rawCard,
    sourceStatus: 'draft',
    reviewedBy: null,
  };
  delete forcedDraft.reviewedAt;
  if (Array.isArray(forcedDraft.authorityRefs)) {
    forcedDraft.authorityRefs = (forcedDraft.authorityRefs as unknown[]).map((ref) => {
      const r = asRecord(ref);
      return r ? { ...r, verifiedBy: null, verifiedAt: null } : ref;
    });
  }
  const normalized = normalizeTruthCardWithDiagnostics(forcedDraft, { conceptId, kcId });
  if (!normalized.card) {
    fail('mapping-invalid-truth-card', `truthCard is structurally invalid: ${[...normalized.errors].slice(0, 6).join('; ')}`);
  }
  const truthCard = normalized.card;
  // criteria id 身份收口：必须以 kcId 加点号开头（与 kc-annotation remap 口径一致；此处不校验 .cN 序号形状）。
  const badCriterion = truthCard.criteria.find((c) => !c.id.startsWith(`${kcId}.`));
  if (badCriterion) {
    fail('mapping-criterion-id-mismatch', 'truthCard criteria ids must be prefixed with the KC id');
  }
  if (truthCard.claim !== truthCard.claim.trim() || !truthCard.claim) {
    fail('mapping-invalid-claim', 'truthCard.claim is required');
  }

  const prereqRaw = Array.isArray(kc.prerequisiteKCs) ? kc.prerequisiteKCs as unknown[] : [];
  const prerequisiteKCs: string[] = [];
  for (const raw of prereqRaw) {
    const id = nonEmptyString(raw);
    if (!id) fail('mapping-invalid-prerequisite', 'prerequisiteKCs must be non-empty kcId strings');
    if (id === kcId) fail('mapping-invalid-prerequisite', 'prerequisiteKCs must not reference itself');
    if (!existingKcIds.has(id)) fail('mapping-unknown-prerequisite', `prerequisite KC does not exist in this path: ${id}`);
    if (!prerequisiteKCs.includes(id)) prerequisiteKCs.push(id);
  }

  const allLinksRaw = Array.isArray(asRecord(mappingOutput)?.taskKcLinks) ? asRecord(mappingOutput)!.taskKcLinks as unknown[] : [];
  const existingLinks = [
    ...(Array.isArray(annotation?.taskKcLinks) ? annotation!.taskKcLinks as unknown[] : []),
    ...((ledger?.versions ?? []).flatMap((version) => version.delta.taskKcLinks)),
  ]
    .map((link) => asRecord(link))
    .filter((link): link is Record<string, unknown> => !!link);
  const taskKcLinks: PromotedTaskKcLink[] = [];
  for (const rawLink of allLinksRaw) {
    const link = asRecord(rawLink);
    if (!link || !Array.isArray(link.linkedKCs)) continue;
    const linkedKCs = link.linkedKCs
      .map((id) => nonEmptyString(id))
      .filter((id): id is string => !!id);
    if (!linkedKCs.includes(kcId)) continue;
    for (const id of linkedKCs) {
      if (id !== kcId && !existingKcIds.has(id)) {
        fail('mapping-unknown-linked-kc', `taskKcLinks references an unknown kcId: ${id}`);
      }
    }
    const taskId = nonEmptyString(link.taskId);
    const taskKey = nonEmptyString(link.taskKey);
    const taskTitle = nonEmptyString(link.taskTitle);
    if (!taskId && !taskKey && !taskTitle) {
      fail('mapping-unknown-task-link', 'taskKcLinks entry must echo taskKey/taskTitle or carry a bound taskId');
    }
    const matchesExisting = findExistingTaskLinkIndex(existingLinks, { taskId: taskId ?? undefined, taskKey: taskKey ?? undefined, taskTitle: taskTitle ?? undefined }) >= 0;
    if (!matchesExisting && !taskId) {
      fail('mapping-unknown-task-link', 'taskKcLinks entry matches no existing task link and carries no bound taskId');
    }
    taskKcLinks.push({
      ...(taskKey ? { taskKey } : {}),
      ...(taskTitle ? { taskTitle } : {}),
      ...(taskId ? { taskId } : {}),
      linkedKCs: Array.from(new Set(linkedKCs)),
    });
  }
  if (taskKcLinks.length === 0) {
    fail('mapping-missing-task-links', 'mappingOutput links the candidate KC to no task');
  }

  return {
    conceptId,
    kcId,
    name,
    shortLabel,
    taxonomy,
    claim: truthCard.claim,
    truthCard,
    prerequisiteKCs,
    taskKcLinks,
    rawKc: kc,
  };
}

function buildPromotionDelta(parsed: ParsedMappingKc, candidateId: string, promotionId: string): EmergentPromotionDelta {
  const kcRecord: Record<string, unknown> = {
    kcId: parsed.kcId,
    name: parsed.name,
    shortLabel: parsed.shortLabel,
    taxonomy: parsed.taxonomy,
    prerequisiteKCs: parsed.prerequisiteKCs,
    truthCard: parsed.truthCard,
    sourceCandidateId: candidateId,
    promotionId,
  };
  const node: Record<string, unknown> = {
    kcId: parsed.kcId,
    name: parsed.name,
    taxonomy: parsed.taxonomy,
    conceptId: parsed.conceptId,
    shortLabel: parsed.shortLabel,
    claim: parsed.truthCard.claim,
    truthCardVersion: parsed.truthCard.truthCardVersion,
  };
  return {
    conceptKcs: [{ conceptId: parsed.conceptId, kcs: [kcRecord] }],
    taskKcLinks: parsed.taskKcLinks.map((link) => ({ ...link, linkedKCs: [...link.linkedKCs] })),
    kcGraph: {
      nodes: [node],
      edges: parsed.prerequisiteKCs.map((from) => ({ from, to: parsed.kcId, relation: 'prerequisite' })),
    },
  };
}

/**
 * 把 path-kc-mapping 的候选升格输出落到路径级版本账本（按版本追加，模板只保留最近 EMERGENT_KC_PROMOTION_KEEP_VERSIONS 版）：
 * CAS 更新 aiPromptTemplate.emergentKcPromotion 并同步写 learner_evidence 审计行。
 */
export async function promoteMappedCandidateToPath(input: PromoteMappedCandidateInput): Promise<PromoteMappedCandidateResult> {
  const userId = nonEmptyString(input?.userId);
  const pathId = nonEmptyString(input?.pathId);
  const candidateId = nonEmptyString(input?.candidateId);
  const eventId = nonEmptyString(input?.eventId);
  if (!userId || !pathId || !candidateId || !eventId) fail('invalid-context', 'userId/pathId/candidateId/eventId are required');
  if (eventId.length > 220) fail('invalid-event-id', 'eventId is too long');
  const now = input.now instanceof Date ? input.now : new Date();

  const board = await listEmergentCandidateBoard(userId, { pathId });
  const item = board.items.find((candidate) => candidate.candidateId === candidateId);
  if (!item) fail('candidate-not-found', 'candidate does not exist in this user/path candidate ledger');
  if (item.promotion) {
    if (item.promotion.promotionId && item.review) {
      const rows = await loadPromotionEvidenceRows(userId, pathId);
      for (const row of rows) {
        const promotion = parseEmergentCandidatePromotionRecord(row.payload);
        if (promotion && promotion.candidateId === candidateId) {
          if (promotion.eventId === eventId) {
            const ledger = readEmergentPromotionLedger(
              (await prisma.learning_paths.findUnique({ where: { id: pathId }, select: { aiPromptTemplate: true } }))?.aiPromptTemplate ?? null,
            );
            return {
              promotion,
              pathVersion: promotion.pathVersion,
              idempotent: true,
              ledger: ledger ?? { schema: EMERGENT_KC_PROMOTION_LEDGER_SCHEMA, version: promotion.pathVersion, updatedAt: promotion.promotedAt, versions: [] },
            };
          }
          fail('already-promoted', 'candidate has already been promoted to this path');
        }
      }
    }
    fail('already-promoted', 'candidate has already been promoted to this path');
  }
  if (!item.review) fail('review-required', 'candidate has no explicit review record; refusing to promote');
  if (item.review.decision !== 'verified') fail('review-not-verified', `candidate latest review is ${item.review.decision}; only verified can be promoted`);
  if (item.quote.trim().length < EMERGENT_CANDIDATE_REVIEW_MIN_QUOTE_LENGTH) {
    fail('candidate-missing-quote', 'candidate has no verifiable quote; refusing to promote');
  }
  if (!isValidReviewerId(item.review.reviewerId)) fail('invalid-reviewer', 'review reviewerId is not an explicit human reviewer');

  let lastConflict: unknown = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const path = await prisma.learning_paths.findUnique({
      where: { id: pathId },
      select: { id: true, userId: true, aiPromptTemplate: true },
    }) as { id: string; userId?: string | null; aiPromptTemplate: string | null } | null;
    if (!path || (path.userId && path.userId !== userId)) fail('path-not-found', 'learning path does not exist for this user');
    const rawTemplate: string | null = typeof path.aiPromptTemplate === 'string' ? path.aiPromptTemplate : null;
    const template = parseTemplateJson(rawTemplate);
    const annotation = asRecord(template.kcAnnotation);
    const existingLedger = readEmergentPromotionLedger(template);

    const parsed = buildPromotionValidation(input.mappingOutput, candidateId, { template, annotation, ledger: existingLedger });
    const promotionId = 'kcp_' + sha1Hex(`${pathId}|${candidateId}|${item.review.reviewId}`).slice(0, 20);
    const promotion: EmergentCandidatePromotionRecord = {
      schema: EMERGENT_CANDIDATE_PROMOTION_SCHEMA,
      promotionId,
      candidateId,
      userId,
      pathId,
      eventId,
      reviewId: item.review.reviewId,
      reviewerId: item.review.reviewerId,
      reviewedAt: item.review.reviewedAt,
      kcId: parsed.kcId,
      conceptId: parsed.conceptId,
      name: parsed.name,
      shortLabel: parsed.shortLabel,
      taxonomy: parsed.taxonomy,
      claim: parsed.claim,
      truthCard: parsed.truthCard,
      prerequisiteKCs: parsed.prerequisiteKCs,
      taskKcLinks: parsed.taskKcLinks,
      promotedAt: now.toISOString(),
      pathVersion: (existingLedger?.version ?? 0) + 1,
    };
    const delta = buildPromotionDelta(parsed, candidateId, promotionId);
    const nextLedger: EmergentPromotionLedger = {
      schema: EMERGENT_KC_PROMOTION_LEDGER_SCHEMA,
      version: (existingLedger?.version ?? 0) + 1,
      updatedAt: now.toISOString(),
      versions: [
        ...(existingLedger?.versions ?? []),
        { version: promotion.pathVersion, createdAt: now.toISOString(), promotions: [promotion], delta },
      ].slice(-EMERGENT_KC_PROMOTION_KEEP_VERSIONS),
    };
    const nextTemplateString = JSON.stringify({ ...template, [EMERGENT_KC_PROMOTION_TEMPLATE_KEY]: nextLedger });
    const promotionPayload = JSON.stringify(promotion);
    const promotionEventId = eventId;
    const promotionEvidenceKey = `kc:emergent-promotion:${candidateId}`;
    const evidenceRowId = 'lev_kcp_' + sha1Hex(`${pathId}|${candidateId}|${eventId}`).slice(0, 24);
    try {
      await prisma.$transaction(async (tx) => {
        const updated = await tx.learning_paths.updateMany({
          where: {
            id: pathId,
            userId,
            ...(rawTemplate === null ? { aiPromptTemplate: null } : { aiPromptTemplate: rawTemplate }),
          },
          data: { aiPromptTemplate: nextTemplateString, updatedAt: now },
        });
        if (updated.count !== 1) {
          throw new EmergentPromotionError('path-write-conflict', 'path template changed concurrently');
        }
        await tx.learner_evidence.upsert({
          where: { eventId_evidenceKey: { eventId: promotionEventId, evidenceKey: promotionEvidenceKey } },
          create: {
            id: evidenceRowId,
            eventId: promotionEventId,
            evidenceKey: promotionEvidenceKey,
            userId,
            pathId,
            taskId: parsed.taskKcLinks[0]?.taskId ?? null,
            sessionId: item.sessionId || null,
            evidenceType: EMERGENT_CANDIDATE_PROMOTION_EVIDENCE_KEY,
            actorType: 'user',
            sourceType: 'promotion',
            scorerType: 'human-review',
            measurementType: 'kc-candidate-promotion',
            payload: promotionPayload,
            confidence: 1,
            occurredAt: now,
          },
          update: { payload: promotionPayload, occurredAt: now },
        });
      });
      return { promotion, pathVersion: promotion.pathVersion, idempotent: false, ledger: nextLedger };
    } catch (error) {
      if (error instanceof EmergentPromotionError && error.code === 'path-write-conflict') {
        lastConflict = error;
        continue;
      }
      throw error;
    }
  }
  logger.warn('[emergent-kc-promotion] 路径升格 CAS 连续冲突，放弃写入（不覆盖并发模板）', {
    pathId, candidateId, error: lastConflict instanceof Error ? lastConflict.message : String(lastConflict),
  });
  fail('path-write-conflict', 'path template kept changing concurrently; promotion was not written');
}
