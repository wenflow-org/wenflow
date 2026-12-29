/**
 * 用户 KC 升格判定与挂载（2026-12-03）。
 *
 * 定位：课后结算里的**第二层准入裁判 + 挂载执行**。
 * - 判定只做两件事：「是不是真实断层」「主干是否已覆盖」；
 * - 挂载：attach = 把误解措辞登记为主干 KC 的别名；promote = 新建用户 KC 概念 + part_of 边挂到主干概念，
 *   并种一条 FSRS 痕迹（extractionCount=1，进复习队列）；
 * - 不进 lessonContract.coreKcs，不改变任务/路径完成度分母。
 *
 * 降级语义（运营者可以不启用决策模型）：
 * - decision disabled / not-configured → **确定性兜底**：词面/别名覆盖判断，
 *   realGap 视为 1，covered 由 backbone 匹配决定，仍会执行 attach/promote；
 * - decision timeout / error → fail-closed：hold，不建节点（运行时故障不等同于运营者主动停用）。
 *
 * 模式：
 * - KC_PROMOTION_MODE=decision-only：只落判决证据，不写图；
 * - KC_PROMOTION_MODE=apply：落判决 + 挂图；
 * - 默认：虚拟学习者 apply，真实学习者 decision-only（KC_PROMOTION_ALLOW_REAL=1 放开）。
 * - KC_PROMOTION_ENABLED=0 整体关闭。
 * - 2026-12-20（A10）：新增显式审校入口 applyReviewedEmergentKcPromotion（学习者主动提出/真实用户
 *   补丁只在人工 verified 审校后 apply；不接自动链，规则见文件尾注释）。
 */
import prisma from '../../config/database';
import { logger } from '../../utils/logger';
import {
  isDecisionEnabled,
  isJudgeGatewayConfigured,
  registerJudge,
  runJudge,
} from '../decision';
import type { JudgeDefinition } from '../decision';
import { fallbackOf, gateVerdict, recordGateTelemetry, type GateFallback } from '../gates';
import { conceptRegistryService } from './concept-registry.service';
import { normalizeConceptKey } from '../../core/concept-key';
import { EMERGENT_CANDIDATE_REVIEW_MIN_QUOTE_LENGTH, isValidReviewerId, listEmergentCandidateBoard } from './emergent-kc-promotion';

export type KcPromotionAction = 'promote' | 'attach' | 'hold' | 'skip';
export type KcPromotionMode = 'decision-only' | 'apply';

export interface KcPromotionDecision {
  action: KcPromotionAction;
  reason: string;
  realGap: number | null;
  covered: number | null;
  confidence: number;
  mode: 'decision' | 'deterministic-fallback' | 'code-gate';
  fallback?: GateFallback;
  provider?: string;
  model?: string;
  latencyMs?: number;
  parentConceptId?: string | null;
}

export interface KcPromotionApplyResult {
  patchConceptId?: string;
  parentConceptId: string;
  edgeId?: string | null;
  aliasRegistered?: boolean;
  fsrsSeeded?: boolean;
}

export interface KcPromotionLessonInput {
  userId: string;
  pathId: string | null;
  sessionId: string | null;
  eventId: string;
  occurredAt: Date;
}

export interface KcPromotionLessonSummary {
  candidates: number;
  actions: Record<KcPromotionAction, number>;
  fallbacks: number;
  applied: number;
  skipped?: string;
}

const MAX_CANDIDATES_PER_LESSON = 3;
const MAX_BACKBONE_LABELS = 40;
const DECISION_TIMEOUT_MS = 8000;

type BackboneConcept = { id: string; label: string };

interface KcPromotionJudgeInput {
  candidate: {
    source: 'misconception_ledger';
    status: string;
    confidence: number;
    occurrenceCount: number;
    conceptKey: string;
    label: string | null;
    hypothesis: string;
    evidence: string | null;
  };
  backboneKcs: string[];
  taskContext: string;
}

interface KcPromotionJudgeOutput {
  realGap: number;
  covered: number;
}

const kcPromotionJudge: JudgeDefinition<KcPromotionJudgeInput, KcPromotionJudgeOutput> = {
  id: 'kc-promotion-decision',
  label: '用户 KC 升格判定',
  stage: 'profile',
  policy: { timeoutMs: DECISION_TIMEOUT_MS, failMode: 'closed' },
  buildRequest(input) {
    return {
      state: {
        candidate: input.candidate,
        backbone_kcs: input.backboneKcs,
        task_context: input.taskContext,
      },
      questions: {
        real_gap: {
          type: 'noul',
          instructions: '候选是否代表一个真实、独立可测的知识断层（会影响后续任务验收），而不是一次性口误、兴趣支线或已解决的问题？',
        },
        covered: {
          type: 'noul',
          instructions: '这个断层是否已经被 backbone_kcs 中的某个 KC 覆盖（应挂到该 KC 下作为补丁，而不是新建节点）？',
        },
      },
    };
  },
  parse(response) {
    return {
      realGap: response.answers.real_gap?.noul ?? 0,
      covered: response.answers.covered?.noul ?? 0,
    };
  },
};

registerJudge(kcPromotionJudge);

export function resolveKcPromotionMode(isVirtual: boolean): KcPromotionMode {
  const mode = process.env.KC_PROMOTION_MODE;
  if (mode === 'decision-only') return 'decision-only';
  if (mode === 'apply') return 'apply';
  return isVirtual || process.env.KC_PROMOTION_ALLOW_REAL === '1' ? 'apply' : 'decision-only';
}

/** 纯策略：代码预过滤 + 两个二值信号；单测直接覆盖这一层。 */
export function resolvePromotionAction(input: {
  status: string;
  occurrenceCount: number;
  confidence: number;
  realGap: number | null;
  covered: number | null;
  mode?: KcPromotionDecision['mode'];
}): KcPromotionDecision {
  const mode = input.mode ?? 'decision';
  if (input.status === 'addressed') {
    return { action: 'skip', reason: 'status-addressed', realGap: null, covered: null, confidence: 1, mode: 'code-gate' };
  }
  if (input.occurrenceCount < 2 || input.confidence < 50) {
    return { action: 'hold', reason: 'insufficient-evidence', realGap: null, covered: null, confidence: 1, mode: 'code-gate' };
  }
  if (input.realGap === null || input.covered === null) {
    return { action: 'hold', reason: 'decision-unavailable', realGap: null, covered: null, confidence: 0, mode };
  }
  if (input.realGap < 0.6) {
    return {
      action: 'hold', reason: `real-gap-low(${input.realGap.toFixed(2)})`,
      realGap: input.realGap, covered: input.covered, confidence: input.realGap, mode,
    };
  }
  if (input.covered >= 0.7) {
    return {
      action: 'attach', reason: `covered-by-backbone(${input.covered.toFixed(2)})`,
      realGap: input.realGap, covered: input.covered, confidence: input.realGap, mode,
    };
  }
  return {
    action: 'promote', reason: `new-gap(${input.realGap.toFixed(2)}/${input.covered.toFixed(2)})`,
    realGap: input.realGap, covered: input.covered, confidence: input.realGap, mode,
  };
}

/** 确定性覆盖判断：候选概念已在主干集合，或 conceptKey 与主干名有词面包含关系。 */
export function deterministicCovered(
  candidate: { conceptId: string | null; conceptKey: string; canonicalLabel: string | null },
  backbone: BackboneConcept[],
): { covered: boolean; parentConceptId: string | null } {
  if (candidate.conceptId) {
    const hit = backbone.find((b) => b.id === candidate.conceptId);
    if (hit) return { covered: true, parentConceptId: hit.id };
  }
  const key = normalizeConceptKey(candidate.conceptKey || candidate.canonicalLabel || '');
  if (!key) return { covered: false, parentConceptId: null };
  for (const b of backbone) {
    const label = normalizeConceptKey(b.label);
    if (label && (label.includes(key) || key.includes(label))) {
      return { covered: true, parentConceptId: b.id };
    }
  }
  return { covered: false, parentConceptId: null };
}

function emptySummary(skipped?: string): KcPromotionLessonSummary {
  return { candidates: 0, actions: { promote: 0, attach: 0, hold: 0, skip: 0 }, fallbacks: 0, applied: 0, skipped };
}

/**
 * 读本学习者在路径下的主干 KC。锚键是用户级的（`concept_aliases` 唯一键 = userId + aliasNorm）：
 * 同一 pathId 可能在多个学习者名下各有一套锚键（库内实测存在），不带 userId 会拿到别人的 conceptId，
 * attach/promote 就会把本用户的别名和 part_of 边挂到别人的概念上。本用户没有锚键 → 空主干，
 * 由调用方 fail-closed，不借用他人的。
 */
async function loadBackbone(userId: string, pathId: string): Promise<BackboneConcept[]> {
  const aliases = await prisma.concept_aliases.findMany({
    where: { userId, aliasNorm: { startsWith: `kc:${pathId}:` } },
    select: { conceptId: true },
  });
  if (aliases.length === 0) return [];
  const ids = [...new Set(aliases.map((a) => a.conceptId))];
  const concepts = await prisma.concepts.findMany({
    where: { id: { in: ids }, userId, level: 'kc' },
    select: { id: true, canonicalLabel: true },
  });
  return concepts.map((c) => ({ id: c.id, label: c.canonicalLabel })).slice(0, MAX_BACKBONE_LABELS);
}

async function applyAttach(
  userId: string,
  candidate: { conceptKey: string; canonicalLabel: string | null },
  parentConceptId: string,
  confidence: number,
): Promise<KcPromotionApplyResult> {
  const aliasRaw = String(candidate.canonicalLabel || candidate.conceptKey || '').trim();
  let aliasRegistered = false;
  if (aliasRaw) {
    const result = await conceptRegistryService.registerAlias({
      userId,
      conceptId: parentConceptId,
      aliasRaw,
      source: 'kc-promotion',
      confidence,
    });
    aliasRegistered = result.registered;
  }
  return { parentConceptId, aliasRegistered };
}

async function upsertPartOfEdge(userId: string, patchConceptId: string, parentConceptId: string): Promise<string> {
  const existing = await prisma.concept_edges.findFirst({
    where: {
      userId, fromConceptId: patchConceptId, toConceptId: parentConceptId,
      relation: 'part_of', scope: 'user', pathId: null,
    },
    select: { id: true },
  });
  if (existing) return existing.id;
  const id = `edge_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  try {
    const created = await prisma.concept_edges.create({
      data: {
        id, userId, fromConceptId: patchConceptId, toConceptId: parentConceptId,
        relation: 'part_of', scope: 'user', pathId: null, source: 'kc-promotion', confidence: 1,
      },
      select: { id: true },
    });
    return created.id;
  } catch (error) {
    if (!/P2002/.test(String((error as { code?: string })?.code || error))) throw error;
    const again = await prisma.concept_edges.findFirst({
      where: {
        userId, fromConceptId: patchConceptId, toConceptId: parentConceptId,
        relation: 'part_of', scope: 'user', pathId: null,
      },
      select: { id: true },
    });
    if (!again) throw error;
    return again.id;
  }
}

async function seedPromotionTrace(input: {
  userId: string;
  pathId: string | null;
  conceptId: string;
  label: string;
}): Promise<boolean> {
  const now = new Date();
  const existing = await prisma.memory_traces.findUnique({
    where: { userId_conceptKey: { userId: input.userId, conceptKey: input.label } },
    select: { id: true, conceptId: true, label: true },
  });
  if (existing) {
    await prisma.memory_traces.update({
      where: { id: existing.id },
      data: {
        ...(existing.conceptId ? {} : { conceptId: input.conceptId }),
        ...(existing.label ? {} : { label: input.label }),
      },
    });
    return false;
  }
  await prisma.memory_traces.create({
    data: {
      id: `mt_${now.getTime()}_${Math.random().toString(36).slice(2, 10)}`,
      userId: input.userId,
      conceptKey: input.label,
      conceptId: input.conceptId,
      label: input.label,
      masteryScore: 0.5,
      stability: 'unknown',
      extractionCount: 1,
      source: 'kc-promotion',
      pathId: input.pathId,
      lastSeenAt: now,
      dueAt: now,
      fsrsStability: 1,
      fsrsDifficulty: 5,
      fsrsLapses: 0,
      fsrsReps: 0,
    },
  });
  return true;
}

async function applyPromote(
  input: KcPromotionLessonInput,
  candidate: { conceptKey: string; canonicalLabel: string | null },
  parentConceptId: string,
  confidence: number,
): Promise<KcPromotionApplyResult> {
  const patchLabel = `${String(candidate.conceptKey || candidate.canonicalLabel || '知识补丁').trim()}（个体补丁）`;
  const resolved = await conceptRegistryService.resolveConcept(input.userId, patchLabel, {
    level: 'kc',
    source: 'kc-promotion',
    originPathId: null,
    createIfMissing: true,
  });
  // resolveConcept 对占位概念键 / 空 userId 返回 null：没有 conceptId 就没有可挂载的补丁概念，
  // 明确抛错让调用方按「挂载失败」处理（fail-closed），而不是读 null 的属性。
  if (!resolved) {
    throw new Error('KC_PROMOTION_CONCEPT_UNRESOLVED');
  }
  const aliasRaw = String(candidate.canonicalLabel || '').trim();
  if (aliasRaw) {
    await conceptRegistryService.registerAlias({
      userId: input.userId,
      conceptId: resolved.conceptId,
      aliasRaw,
      source: 'kc-promotion',
      confidence,
    });
  }
  const edgeId = await upsertPartOfEdge(input.userId, resolved.conceptId, parentConceptId);
  const fsrsSeeded = await seedPromotionTrace({
    userId: input.userId,
    pathId: input.pathId,
    conceptId: resolved.conceptId,
    label: patchLabel,
  });
  return { patchConceptId: resolved.conceptId, parentConceptId, edgeId, fsrsSeeded };
}

async function writeDecisionEvidence(
  input: KcPromotionLessonInput,
  candidate: { id: string; conceptId: string | null; conceptKey: string; canonicalLabel: string | null; hypothesis: string; evidence: string | null; status: string; confidence: number; occurrenceCount: number },
  decision: KcPromotionDecision,
  applied: boolean,
  applyResult?: KcPromotionApplyResult,
): Promise<void> {
  const evidenceKey = `kc:promotion:${candidate.id}`;
  const payload = JSON.stringify({
    candidateId: candidate.id,
    conceptId: candidate.conceptId,
    conceptKey: candidate.conceptKey,
    canonicalLabel: candidate.canonicalLabel,
    hypothesis: candidate.hypothesis,
    evidence: candidate.evidence,
    status: candidate.status,
    ledgerConfidence: candidate.confidence,
    occurrenceCount: candidate.occurrenceCount,
    action: decision.action,
    reason: decision.reason,
    realGap: decision.realGap,
    covered: decision.covered,
    mode: decision.mode,
    fallback: decision.fallback ?? null,
    provider: decision.provider ?? null,
    model: decision.model ?? null,
    latencyMs: decision.latencyMs ?? null,
    applied,
    applyResult: applyResult ?? null,
  });
  await prisma.learner_evidence.upsert({
    where: { eventId_evidenceKey: { eventId: input.eventId, evidenceKey } },
    create: {
      id: `lev_${input.eventId}_kcp_${candidate.id}`,
      eventId: input.eventId,
      evidenceKey,
      userId: input.userId,
      pathId: input.pathId,
      sessionId: input.sessionId,
      evidenceType: 'kc:promotion-decision',
      payload,
      confidence: decision.confidence,
      occurredAt: input.occurredAt,
    },
    update: { payload, confidence: decision.confidence },
  });
}

/**
 * 课后结算入口：读本节课的误解候选 → 预过滤 → 决策/确定性兜底 → 判决证据 → 可选挂图。
 * 不抛错给上游：任何失败都按 fail-closed 记 hold，不影响课后增强证据。
 */
export async function evaluateLessonKcPromotion(input: KcPromotionLessonInput): Promise<KcPromotionLessonSummary> {
  if (process.env.KC_PROMOTION_ENABLED === '0') return emptySummary('disabled-by-env');
  if (!input.userId || !input.pathId || !input.sessionId) return emptySummary('missing-context');

  const candidates = await prisma.misconception_ledger.findMany({
    where: {
      userId: input.userId,
      lastSessionId: input.sessionId,
      status: { in: ['confirmed', 'suspected'] },
    },
    orderBy: [{ occurrenceCount: 'desc' }, { confidence: 'desc' }],
    take: MAX_CANDIDATES_PER_LESSON,
  });
  if (candidates.length === 0) return emptySummary();

  const [backbone, path, user] = await Promise.all([
    loadBackbone(input.userId, input.pathId),
    prisma.learning_paths.findUnique({ where: { id: input.pathId }, select: { title: true } }),
    prisma.users.findUnique({ where: { id: input.userId }, select: { isVirtualLearner: true } }),
  ]);
  // 挂载父节点必须来自本用户本路径的主干集合：候选自带的 conceptId / 决策模型给出的
  // parentConceptId 都可能是历史脏值或跨域概念，直接拿来建 part_of 会把补丁挂到主干之外。
  const backboneIds = new Set(backbone.map((item) => item.id));
  const mode = resolveKcPromotionMode(Boolean(user?.isVirtualLearner));
  const decisionReady = await isJudgeGatewayConfigured('kc-promotion-decision');
  const summary = emptySummary();
  summary.candidates = candidates.length;

  for (const candidate of candidates) {
    const started = Date.now();
    const pre = resolvePromotionAction({
      status: candidate.status,
      occurrenceCount: candidate.occurrenceCount,
      confidence: candidate.confidence,
      realGap: null,
      covered: null,
      mode: 'code-gate',
    });
    recordGateTelemetry(gateVerdict({
      gate: 'kc-promotion-code-gate',
      action: pre.action === 'skip' || pre.reason === 'insufficient-evidence' ? 'drop' : 'pass',
      confidence: 1,
      reason: pre.reason,
    }), { log: 'never' });

    let decision: KcPromotionDecision;
    let deterministic: { covered: boolean; parentConceptId: string | null } | null = null;
    if (pre.action === 'skip' || pre.reason === 'insufficient-evidence') {
      decision = pre;
    } else {
      deterministic = deterministicCovered(candidate, backbone);
      if (!decisionReady) {
        // 运营者主动不启用决策模型：走确定性兜底，仍然执行挂载。
        decision = resolvePromotionAction({
          status: candidate.status,
          occurrenceCount: candidate.occurrenceCount,
          confidence: candidate.confidence,
          realGap: 1,
          covered: deterministic.covered ? 1 : 0,
          mode: 'deterministic-fallback',
        });
        decision.fallback = !isDecisionEnabled() ? 'disabled' : 'not-configured';
        decision.parentConceptId = deterministic.parentConceptId;
      } else {
        try {
          const outcome = await runJudge<KcPromotionJudgeInput, KcPromotionJudgeOutput>(
            'kc-promotion-decision',
            {
              candidate: {
                source: 'misconception_ledger',
                status: candidate.status,
                confidence: candidate.confidence,
                occurrenceCount: candidate.occurrenceCount,
                conceptKey: candidate.conceptKey,
                label: candidate.canonicalLabel,
                hypothesis: candidate.hypothesis,
                evidence: candidate.evidence,
              },
              backboneKcs: backbone.map((b) => b.label),
              taskContext: path?.title || input.pathId,
            },
            { timeoutMs: DECISION_TIMEOUT_MS }
          );
          if (outcome.ok && outcome.value) {
            decision = resolvePromotionAction({
              status: candidate.status,
              occurrenceCount: candidate.occurrenceCount,
              confidence: candidate.confidence,
              realGap: outcome.value.realGap,
              covered: outcome.value.covered,
              mode: 'decision',
            });
            decision.provider = outcome.provider;
            decision.model = outcome.model;
            decision.latencyMs = Date.now() - started;
            decision.parentConceptId = candidate.conceptId ?? deterministic.parentConceptId;
          } else if (
            outcome.reason === 'disabled'
            || outcome.reason === 'not-configured'
            || outcome.reason === 'off'
          ) {
            decision = resolvePromotionAction({
              status: candidate.status,
              occurrenceCount: candidate.occurrenceCount,
              confidence: candidate.confidence,
              realGap: 1,
              covered: deterministic.covered ? 1 : 0,
              mode: 'deterministic-fallback',
            });
            decision.fallback = outcome.reason === 'disabled' ? 'disabled' : 'not-configured';
            decision.parentConceptId = deterministic.parentConceptId;
          } else {
            decision = {
              action: 'hold', reason: 'decision-unavailable', realGap: null, covered: null,
              confidence: 0, mode: 'decision',
              fallback: fallbackOf(outcome.error ?? new Error(outcome.reason || 'judge-error')),
              latencyMs: Date.now() - started,
            };
            summary.fallbacks += 1;
          }
        } catch (error) {
          decision = {
            action: 'hold', reason: 'decision-unavailable', realGap: null, covered: null,
            confidence: 0, mode: 'decision', fallback: fallbackOf(error), latencyMs: Date.now() - started,
          };
          summary.fallbacks += 1;
        }
      }
    }

    let applied = false;
    let applyResult: KcPromotionApplyResult | undefined;
    if (mode === 'apply' && (decision.action === 'attach' || decision.action === 'promote')) {
      const parentConceptId = decision.parentConceptId ?? candidate.conceptId ?? deterministic?.parentConceptId ?? null;
      if (!parentConceptId) {
        decision = { ...decision, action: 'hold', reason: 'no-parent-concept' };
      } else if (!backboneIds.has(parentConceptId)) {
        decision = { ...decision, action: 'hold', reason: 'parent-not-in-backbone' };
      } else {
        try {
          applyResult = decision.action === 'attach'
            ? await applyAttach(input.userId, candidate, parentConceptId, decision.confidence)
            : await applyPromote(input, candidate, parentConceptId, decision.confidence);
          applied = true;
          summary.applied += 1;
        } catch (error) {
          decision = {
            ...decision, action: 'hold', reason: 'apply-failed',
            fallback: fallbackOf(error),
          };
          logger.warn('[kc-promotion] 挂载失败（fail-closed，保留判决证据）', {
            candidateId: candidate.id,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }

    summary.actions[decision.action] += 1;
    recordGateTelemetry(gateVerdict({
      gate: 'kc-promotion-decision',
      action: decision.action === 'promote' || decision.action === 'attach' ? 'pass' : 'drop',
      confidence: decision.confidence,
      reason: decision.reason,
      fallback: decision.fallback,
      provider: decision.provider,
      model: decision.model,
      latencyMs: decision.latencyMs,
    }));
    await writeDecisionEvidence(input, candidate, decision, applied, applyResult);
  }

  return summary;
}

/** 供课后结算调用：吞错并记录，绝不影响增强证据。 */
export async function runKcPromotionForLesson(input: KcPromotionLessonInput): Promise<void> {
  try {
    const summary = await evaluateLessonKcPromotion(input);
    if (summary.candidates > 0) {
      logger.info('[kc-promotion] 课后升格判定完成', { ...summary, pathId: input.pathId, sessionId: input.sessionId });
    }
  } catch (error) {
    logger.warn('[kc-promotion] 课后升格判定失败（fail-closed，不阻断增强证据）', {
      pathId: input.pathId,
      sessionId: input.sessionId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/* ============================================================================
 * 学习者主动提出 / 真实用户补丁的显式审校入口（A10，2026-12-20 夜）
 * ----------------------------------------------------------------------------
 * 上方的 evaluateLessonKcPromotion 仍是「课后自动判定」路径（默认真实学习者 decision-only），
 * 这里新增的是**显式审校驱动**的 user-scope 补丁入口，只做两件事：
 * - 复用同一条 applyAttach / applyPromote 挂载逻辑（别名 / 个体补丁 + part_of + FSRS）；
 * - 前置门槛：候选存在且带 quote；最新审校记录 = verified 且 reviewerId 为显式人工（非占位）；
 *   targetKcId 能在本用户本路径主干里解析到 conceptId；label 由审校人显式给出（代码不改写语义）。
 *
 * 边界（与自动路径一致，绝不越界）：
 * - 只写用户级 concept 补丁/别名 + part_of 边 + FSRS + kc:promotion-decision 证据；
 * - 不进 lessonContract.coreKcs / 分母 / taskKcLinks / kcAnnotation / gate / BKT，也没有 truthCard；
 * - 只有显式调用本入口才会执行：课后 enrichment 不会调用它；无 verified 审校 → hold（不挂任何东西）；
 * - KC_PROMOTION_ENABLED=0 整体关闭；显式审校是本入口的授权（真实学习者也可 apply），
 *   不受 resolveKcPromotionMode 的 real-learner decision-only 默认约束。
 * ========================================================================== */

export interface ReviewedKcPromotionInput {
  userId: string;
  pathId: string;
  candidateId: string;
  /** 幂等键（同 eventId 重试 upsert 同一行；缺省由 candidateId/targetKcId/action 派生，不含 reviewId——同一候选/目标/动作的重复审校会复用同一 eventId 并覆盖同一证据行）。 */
  eventId?: string | null;
  action: 'attach' | 'promote';
  /** 审校人显式选择的主干 kcId（`kc:<pathId>:<kcId>` 锚键解析；代码不做语义匹配）。 */
  targetKcId: string;
  /** 审校人确认的措辞（个体补丁/别名一律用它，不从候选 label 自动推断）。 */
  label: string;
  /** 审校人确认的可判真假主张（只存证据审计；用户补丁没有 truthCard）。 */
  claim?: string | null;
  now?: Date;
}

export interface ReviewedKcPromotionResult {
  applied: boolean;
  action: 'attach' | 'promote' | 'hold';
  reason: string;
  parentConceptId?: string;
  patchConceptId?: string;
  edgeId?: string | null;
  aliasRegistered?: boolean;
  fsrsSeeded?: boolean;
  reviewId?: string;
  reviewerId?: string;
  evidenceWritten: boolean;
}

async function writeReviewedPromotionEvidence(input: {
  userId: string;
  pathId: string;
  candidateId: string;
  eventId: string;
  sessionId: string | null;
  occurredAt: Date;
  action: string;
  reason: string;
  applied: boolean;
  applyResult?: KcPromotionApplyResult;
  reviewerId?: string;
  reviewedAt?: string;
  reviewId?: string;
  targetKcId?: string;
  targetConceptId?: string;
  label?: string;
  claim?: string | null;
}): Promise<boolean> {
  const evidenceKey = `kc:promotion:reviewed:${input.candidateId}`;
  const payload = JSON.stringify({
    candidateId: input.candidateId,
    source: 'emergent-candidate',
    scope: 'user',
    action: input.action,
    reason: input.reason,
    mode: 'explicit-review',
    applied: input.applied,
    applyResult: input.applyResult ?? null,
    reviewerId: input.reviewerId ?? null,
    reviewedAt: input.reviewedAt ?? null,
    reviewId: input.reviewId ?? null,
    targetKcId: input.targetKcId ?? null,
    targetKcConceptId: input.targetConceptId ?? null,
    label: input.label ?? null,
    claim: input.claim ?? null,
  });
  try {
    await prisma.learner_evidence.upsert({
      where: { eventId_evidenceKey: { eventId: input.eventId, evidenceKey } },
      create: {
        id: `lev_${input.eventId}_kcp_reviewed_${input.candidateId}`,
        eventId: input.eventId,
        evidenceKey,
        userId: input.userId,
        pathId: input.pathId,
        sessionId: input.sessionId,
        evidenceType: 'kc:promotion-decision',
        actorType: 'user',
        sourceType: 'review',
        scorerType: 'human-review',
        measurementType: 'kc-promotion-reviewed',
        payload,
        confidence: 1,
        occurredAt: input.occurredAt,
      },
      update: { payload, occurredAt: input.occurredAt },
    });
    return true;
  } catch (error) {
    logger.warn('[kc-promotion] 显式审校判决证据写入失败（不改变已发生的挂载结果）', {
      candidateId: input.candidateId,
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}

/**
 * 显式审校驱动的 user-scope 补丁挂载（A10）。只由审校动作显式调用；不接课后自动链。
 * 返回结构化结果（不向调用方抛 DB/校验错误；输入非法 action 才抛）。
 */
export async function applyReviewedEmergentKcPromotion(input: ReviewedKcPromotionInput): Promise<ReviewedKcPromotionResult> {
  const userId = typeof input?.userId === 'string' ? input.userId.trim() : '';
  const pathId = typeof input?.pathId === 'string' ? input.pathId.trim() : '';
  const candidateId = typeof input?.candidateId === 'string' ? input.candidateId.trim() : '';
  const targetKcId = typeof input?.targetKcId === 'string' ? input.targetKcId.trim() : '';
  const label = typeof input?.label === 'string' ? input.label.trim() : '';
  if (input?.action !== 'attach' && input?.action !== 'promote') {
    throw new Error('KC_PROMOTION_INVALID_ACTION');
  }
  const now = input.now instanceof Date ? input.now : new Date();
  if (process.env.KC_PROMOTION_ENABLED === '0') {
    return { applied: false, action: 'hold', reason: 'disabled-by-env', evidenceWritten: false };
  }
  if (!userId || !pathId || !candidateId || !targetKcId || !label) {
    return { applied: false, action: 'hold', reason: 'missing-context', evidenceWritten: false };
  }

  const eventId = (typeof input.eventId === 'string' && input.eventId.trim())
    ? input.eventId.trim()
    : `kcp-review:${candidateId}:${targetKcId}:${input.action}`;

  const board = await listEmergentCandidateBoard(userId, { pathId });
  const item = board.items.find((candidate) => candidate.candidateId === candidateId);
  const sessionId = item?.sessionId || null;

  const recordHold = async (
    reason: string,
    extra: { reviewerId?: string; reviewedAt?: string; reviewId?: string; targetConceptId?: string } = {},
  ): Promise<ReviewedKcPromotionResult> => {
    const evidenceWritten = await writeReviewedPromotionEvidence({
      userId, pathId, candidateId, eventId, sessionId, occurredAt: now,
      action: 'hold', reason, applied: false,
      reviewerId: extra.reviewerId, reviewedAt: extra.reviewedAt, reviewId: extra.reviewId,
      targetKcId, targetConceptId: extra.targetConceptId, label, claim: input.claim ?? null,
    });
    return { applied: false, action: 'hold', reason, evidenceWritten, reviewId: extra.reviewId, reviewerId: extra.reviewerId };
  };

  if (!item) return recordHold('candidate-not-found');
  if (item.quote.trim().length < EMERGENT_CANDIDATE_REVIEW_MIN_QUOTE_LENGTH) return recordHold('candidate-missing-quote');
  if (!item.review) return recordHold('review-required');
  if (item.review.decision !== 'verified') {
    return recordHold('review-not-verified', {
      reviewerId: item.review.reviewerId, reviewedAt: item.review.reviewedAt, reviewId: item.review.reviewId,
    });
  }
  if (!isValidReviewerId(item.review.reviewerId)) return recordHold('invalid-reviewer');
  const review = item.review;

  // 审校人显式选择的主干 KC：`kc:<pathId>:<kcId>` 锚键（用户级唯一）→ conceptId → 本用户 level=kc 概念。
  let parentConceptId: string | null = null;
  try {
    const aliases = await prisma.concept_aliases.findMany({
      where: { userId, aliasNorm: `kc:${pathId}:${targetKcId}` },
      select: { conceptId: true },
    });
    const ids = [...new Set((aliases as Array<{ conceptId?: string | null }>).map((a) => a.conceptId).filter((id): id is string => typeof id === 'string' && !!id))];
    if (ids.length > 0) {
      const concepts = await prisma.concepts.findMany({
        where: { id: { in: ids }, userId, level: 'kc' },
        select: { id: true },
      });
      parentConceptId = (concepts as Array<{ id?: string }>).map((c) => c.id).find((id): id is string => typeof id === 'string' && !!id) ?? null;
    }
  } catch (error) {
    logger.warn('[kc-promotion] 显式审校：主干 KC 解析失败（fail-closed hold）', {
      candidateId, targetKcId,
      error: error instanceof Error ? error.message : String(error),
    });
    return recordHold('target-kc-lookup-failed', { reviewerId: review.reviewerId, reviewedAt: review.reviewedAt, reviewId: review.reviewId });
  }
  if (!parentConceptId) {
    return recordHold('target-kc-not-found', { reviewerId: review.reviewerId, reviewedAt: review.reviewedAt, reviewId: review.reviewId });
  }

  const candidate = { conceptKey: label, canonicalLabel: label };
  let applyResult: KcPromotionApplyResult | undefined;
  try {
    applyResult = input.action === 'attach'
      ? await applyAttach(userId, candidate, parentConceptId, 1)
      : await applyPromote({ userId, pathId, sessionId, eventId, occurredAt: now }, candidate, parentConceptId, 1);
  } catch (error) {
    logger.warn('[kc-promotion] 显式审校挂载失败（fail-closed，保留判决证据）', {
      candidateId,
      error: error instanceof Error ? error.message : String(error),
    });
    const evidenceWritten = await writeReviewedPromotionEvidence({
      userId, pathId, candidateId, eventId, sessionId, occurredAt: now,
      action: input.action, reason: 'apply-failed', applied: false,
      reviewerId: review.reviewerId, reviewedAt: review.reviewedAt, reviewId: review.reviewId,
      targetKcId, targetConceptId: parentConceptId, label, claim: input.claim ?? null,
    });
    return {
      applied: false, action: 'hold', reason: 'apply-failed', evidenceWritten,
      parentConceptId, reviewId: review.reviewId, reviewerId: review.reviewerId,
    };
  }

  const evidenceWritten = await writeReviewedPromotionEvidence({
    userId, pathId, candidateId, eventId, sessionId, occurredAt: now,
    action: input.action, reason: 'explicit-review-verified', applied: true, applyResult,
    reviewerId: review.reviewerId, reviewedAt: review.reviewedAt, reviewId: review.reviewId,
    targetKcId, targetConceptId: parentConceptId, label, claim: input.claim ?? null,
  });
  logger.info('[kc-promotion] 显式审校：user-scope 补丁已挂载', {
    userId, pathId, candidateId, action: input.action, reviewerId: review.reviewerId,
  });
  return {
    applied: true,
    action: input.action,
    reason: 'explicit-review-verified',
    ...applyResult,
    parentConceptId,
    reviewId: review.reviewId,
    reviewerId: review.reviewerId,
    evidenceWritten,
  };
}
