import { logger } from '../../utils/logger';
import { getFallbackStrategies, normalizeStrategy } from './teaching-strategy';
import { findArithmeticMismatches, type ArithmeticMismatch } from '../../core/teaching-arithmetic-guard';
import { normalizeForKeywordMatch, resolveCheckpointStemGap, resolveUnderstandingReading } from '../../services/ai-teaching/checkpoint-shared';
import { enforceMasteryPromotionLock } from '../../services/ai-teaching/teaching-precheck-arbiter';
import { LOAD_BAND_INDEX, isLoadBand, resolveLoadBand } from '../../services/learning/load-band';
import { recordDegradation } from '../degradation-telemetry';
import { normalizeDiagram, normalizeFigureOrLog, normalizeSupplement, normalizeVisual, normalizeVisualIntent } from './figure-normalizer';
import { scrubAnswerBearingFigure } from './figure-normalizer.primitives';
import { applyObservableEvidenceGate, detectObservableEvidence } from './observable-evidence';
import { ALLOWED_HELP_SEEKING_TYPES, ALLOWED_STUDENT_NEEDS, type TeachingHelpSeekingType, type TeachingTurnInput, type TeachingTurnKnowledgePoint, type TeachingTurnOutput } from './types';
import { evaluateAcceptanceCriteriaEvidence, evaluateCompletionByTaskProfile } from './index';

type UnknownRecord = Record<string, unknown>;

function asRecord(value: unknown): UnknownRecord {
  return value !== null && typeof value === 'object' ? (value as UnknownRecord) : {};
}

export const ALLOWED_COGNITIVE_LEVELS = ['remember', 'understand', 'apply', 'analyze', 'evaluate', 'create'] as const;
export const ALLOWED_EMOTIONAL_STATES = ['positive', 'neutral', 'frustrated', 'confused', 'bored'] as const;
export const ALLOWED_KNOWLEDGE_STATUSES = ['pending', 'learning', 'mastered', 'review'] as const;
export const ALLOWED_LOAD_BASIS = ['semantic', 'structure', 'pacing', 'combined', 'absent'] as const;

/** knowledge 对象的子字段：Q9 契约漂移容错时按此名单从顶层回填（见 resolveKnowledgeBlock） */
export const KNOWLEDGE_SUBFIELD_KEYS = ['currentPoint', 'points', 'confirmCheck'] as const;
/** analysis 对象的子字段：与 knowledge 对称的平铺回收（2026-12-27 消除高频 REQUIRED_BLOCK_MISSING 重调） */
export const ANALYSIS_SUBFIELD_KEYS = [
  'cognitiveLevel',
  'levelScore',
  'understanding',
  'engagement',
  'misconceptions',
  'rsmAttempts',
  'helpSeekingType',
  'studentNeed',
  'emotionalState',
  'loadBand',
  'ktEstimate',
] as const;
/** control 对象的子字段：与 knowledge 对称的平铺回收 */
export const CONTROL_SUBFIELD_KEYS = [
  'isCompletionCandidate',
  'shouldTriggerPeer',
  'awaitingLearnerResponse',
  'segmentDone',
  'voidCheckpoint',
  'checkpoint',
  'warmupOutcomes',
  'supplement',
] as const;

/** kcId 归一（透传而非改写）：去空白、限长；空/非字符串 → undefined（不得伪造） */
export function normalizeKcId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, 120) : undefined;
}

/** 本课契约声明的 KC（scenario.taskKcs，path-kc-mapping 产出）：kcId + name 用于校验模型回填。 */
interface DeclaredKc { kcId: string; name: string }

/** 返回 null = 本课未声明 kcId（不收紧，旧行为）；空字符串/非字符串忽略。 */
function declaredKcList(input: TeachingTurnInput): DeclaredKc[] | null {
  const taskKcs = Array.isArray(input.scenario?.taskKcs) ? input.scenario.taskKcs : [];
  const list: DeclaredKc[] = [];
  for (const kc of taskKcs) {
    const id = normalizeKcId((kc as { kcId?: unknown } | null)?.kcId);
    if (!id) continue;
    const name = String((kc as { name?: unknown } | null)?.name ?? '').trim();
    list.push({ kcId: id, name });
  }
  return list.length > 0 ? list : null;
}

function normalizeKcName(value: unknown): string {
  return String(value ?? '').trim().toLowerCase().replace(/\s+/g, '');
}

/**
 * 模型回填的 kcId 只有命中本课 taskKcs 才保留；伪造/串台的 kcId 直接丢弃（T7-02）。
 * 与 matchKc 同口径：当同条记录的名字精确命中**另一个**声明 KC 时，以名字为准（丢弃冲突 kcId）。
 */
function acceptDeclaredKcId(value: unknown, declared: DeclaredKc[] | null, rawName?: unknown): string | undefined {
  const kcId = normalizeKcId(value);
  if (!kcId) return undefined;
  if (!declared) return kcId;
  if (!declared.some((kc) => kc.kcId === kcId)) return undefined;
  const name = normalizeKcName(rawName);
  if (name) {
    const exact = declared.find((kc) => normalizeKcName(kc.name) === name);
    if (exact && exact.kcId !== kcId) return undefined;
  }
  return kcId;
}


/**
 * Phase 2 internal canonical sidecar.
 * Coordinator 仍负责知识状态合并和持久化，所以不在此阶段声明 transition。
 */

export function normalizeConceptName(value: string | null | undefined): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

export function normalizeAllowedStrategy(value: unknown) {
  return normalizeStrategy(typeof value === 'string' ? value : undefined);
}

export function deriveFallbackStrategies(input: TeachingTurnInput): string[] {
  return getFallbackStrategies(input.scenario.taskProfile?.knowledgeType ?? undefined);
}

export function filterOverlyBroadKnowledgePoints(points: TeachingTurnKnowledgePoint[], input: TeachingTurnInput): TeachingTurnKnowledgePoint[] {
  const coreConcept = normalizeConceptName(input.scenario.taskProfile?.coreConcept || input.scenario.taskProfile?.linkedConceptName || '');
  const hasFinerPrimaryConcept = points.some((point) => normalizeConceptName(point.name) && normalizeConceptName(point.name) !== coreConcept);

  if (!coreConcept || !hasFinerPrimaryConcept) {
    return points;
  }

  const filtered = points.filter((point) => normalizeConceptName(point.name) !== coreConcept);
  return filtered.length > 0 ? filtered : points;
}
/**
 * Q9 契约漂移容错：模型偶发把 knowledge 的子字段（currentPoint / points / confirmCheck）平铺到顶层，
 * 而不是包在 `knowledge` 对象里（field-hit-rate 审计实测漂移，多为输出格式抖动，非第二套契约）。
 * 这里把它们回填进 `knowledge`：正常嵌套形态优先，平铺键仅在嵌套缺失该键时兜底——
 * 避免因整块知识看板被静默丢弃而丢失课堂状态。不改变正常输出语义。
 */
export function resolveKnowledgeBlock(parsed: Record<string, unknown>): Record<string, unknown> {
  const nested = parsed.knowledge && typeof parsed.knowledge === 'object' && !Array.isArray(parsed.knowledge)
    ? parsed.knowledge as Record<string, unknown>
    : {};
  const block: Record<string, unknown> = { ...nested };
  for (const key of KNOWLEDGE_SUBFIELD_KEYS) {
    if (block[key] === undefined && parsed[key] !== undefined) block[key] = parsed[key];
  }
  return block;
}

export function resolveAnalysisBlock(parsed: Record<string, unknown>): Record<string, unknown> | null {
  const hasNested = !!parsed.analysis && typeof parsed.analysis === 'object' && !Array.isArray(parsed.analysis);
  const block: Record<string, unknown> = hasNested ? { ...(parsed.analysis as Record<string, unknown>) } : {};
  let recovered = false;
  for (const key of ANALYSIS_SUBFIELD_KEYS) {
    if (block[key] === undefined && parsed[key] !== undefined) {
      block[key] = parsed[key];
      recovered = true;
    }
  }
  return hasNested || recovered ? block : null;
}

export function resolveControlBlock(parsed: Record<string, unknown>): Record<string, unknown> | null {
  const hasNested = !!parsed.control && typeof parsed.control === 'object' && !Array.isArray(parsed.control);
  const block: Record<string, unknown> = hasNested ? { ...(parsed.control as Record<string, unknown>) } : {};
  let recovered = false;
  for (const key of CONTROL_SUBFIELD_KEYS) {
    if (block[key] === undefined && parsed[key] !== undefined) {
      block[key] = parsed[key];
      recovered = true;
    }
  }
  return hasNested || recovered ? block : null;
}

/**
 * reply 缺失软降级占位符（内部契约桥接）：
 * validateParsedOutput 已把「缺 reply 但其余结构块齐备」降为软失败，
 * coerceParsedForContract 用此哨兵通过 fields 必填检查，再由 softValidateParsedOutput 识别并触发
 * 一次带指令重试；若最终仍缺，normalizeOutput 将其还原为中性兜底句，绝不外泄。
 */
export const SOFT_MISSING_REPLY_SENTINEL = '__WENFLOW_SOFT_MISSING_REPLY__';

/** 导出以便回归测试（不可观测口径：understanding 的 null 必须原样保留到闸门层） */
export function normalizeOutput(parsed: Record<string, unknown>, input: TeachingTurnInput): TeachingTurnOutput {
  const rawReply = typeof parsed.reply === 'string' ? parsed.reply.trim() : '';
  const reply = rawReply && rawReply !== SOFT_MISSING_REPLY_SENTINEL
    ? rawReply
    : '我们继续沿着这个主题往下学。';

  const analysis = asRecord(parsed.analysis);
  const knowledge = resolveKnowledgeBlock(parsed);
  const pedagogy = asRecord(parsed.pedagogy);
  const control = asRecord(parsed.control);
  const points = Array.isArray(knowledge.points) ? knowledge.points : [];
  const declaredKcs = declaredKcList(input);
  const fallbackStrategies = deriveFallbackStrategies(input);
  // acceptance-evidence-evaluator（44 条正则）已退役且生产零消费；仅在显式开启
  // ENABLE_RETIRED_ACCEPTANCE_EVIDENCE=1 时计算观测信号，默认不再每轮空跑 44 条正则。
  const runRetiredEvaluator = process.env.ENABLE_RETIRED_ACCEPTANCE_EVIDENCE === '1';
  const acceptanceEvidence = runRetiredEvaluator ? evaluateAcceptanceCriteriaEvidence(input) : null;
  const taskCompletionEvidence = runRetiredEvaluator ? evaluateCompletionByTaskProfile(input) : null;
  const normalizedStrategies = Array.isArray(pedagogy.strategies)
    ? Array.from(new Set(pedagogy.strategies
        .map((item: unknown) => normalizeAllowedStrategy(item))
        .filter(Boolean))) as string[]
    : [];

  if (Array.isArray(pedagogy.strategies) && pedagogy.strategies.length > 0 && normalizedStrategies.length === 0) {
    logger.warn('[TeachingTurnAgent] 检测到非法 pedagogy.strategies，已自动回退到默认策略', {
      rawStrategies: pedagogy.strategies,
      fallbackStrategies,
      taskTitle: input.scenario.taskTitle,
      topic: input.scenario.topic,
    });
  }

  let normalizedKnowledgePoints = filterOverlyBroadKnowledgePoints(
    points.map((point: unknown): TeachingTurnKnowledgePoint => {
      const pointRecord = asRecord(point);
      // T7-02：kcId 必须属于本课 taskKcs；伪造/串台 id 丢弃（按名字匹配），绝不写入错误身份键。
      const acceptedKcId = acceptDeclaredKcId(pointRecord.kcId, declaredKcs, pointRecord.name);
      return {
        name: typeof pointRecord.name === 'string' ? pointRecord.name : '',
        // kcId 透传（不改写、不按名字推断）：模型没给或不在契约内就没有——写入侧回落自由文本名
        ...(acceptedKcId ? { kcId: acceptedKcId } : {}),
        status: typeof pointRecord.status === 'string'
          && (ALLOWED_KNOWLEDGE_STATUSES as readonly string[]).includes(pointRecord.status)
          ? pointRecord.status as TeachingTurnKnowledgePoint['status']
          : 'pending',
        progress: Number.isFinite(pointRecord.progress)
          ? Math.max(0, Math.min(100, Math.round(Number(pointRecord.progress))))
          : 0,
      };
    })
      .filter((point) => point.name),
    input,
  );

  // #54 P-28：平台可观测证据门——规则 15 只是提示词，完成判定此前 100% 信任模型。
  // 离线动作 / 学生无实质发言时：不得判完成，且本轮不得把知识点升为 mastered。
  const observableEvidence = detectObservableEvidence(input.messages, reply);
  if (observableEvidence.offlineAction || !observableEvidence.substantiveUserTurn) {
    const gated = applyObservableEvidenceGate(normalizedKnowledgePoints, observableEvidence);
    const downgraded = gated.filter((point, index) => point.status !== normalizedKnowledgePoints[index].status).length;
    normalizedKnowledgePoints = gated;
    logger.warn('[TeachingTurnAgent] 可观测证据不足，本轮不推进掌握/完成', {
      taskTitle: input.scenario.taskTitle,
      offlineAction: observableEvidence.offlineAction,
      substantiveUserTurn: observableEvidence.substantiveUserTurn,
      lastUserText: observableEvidence.lastUserText,
      downgradedKnowledgePoints: downgraded,
    });
  }

  // 口头宣称掌握硬锁：当 controls.lockMasteryPromotion=true 时，代码直接锁死新增 mastered 晋升
  normalizedKnowledgePoints = enforceMasteryPromotionLock(
    input.knowledge?.points ?? [],
    normalizedKnowledgePoints,
    input.controls?.lockMasteryPromotion === true,
  );

  const normalizedCurrentPoint = typeof knowledge.currentPoint === 'string' && knowledge.currentPoint.trim()
    ? knowledge.currentPoint.trim()
    : null;
  const currentPointRemovedByFilter = normalizedCurrentPoint
    && normalizeConceptName(input.scenario.taskProfile?.coreConcept || input.scenario.taskProfile?.linkedConceptName || '')
    && !normalizedKnowledgePoints.some((point) => point.name === normalizedCurrentPoint);
  // 与 return 里的 knowledge.currentPoint 同值：检查点概念归属（engine 侧）与泄漏豁免共用
  const resolvedCurrentPoint = currentPointRemovedByFilter
    ? normalizedKnowledgePoints[0]?.name || null
    : normalizedCurrentPoint;
  // 内容正确性第二刀（2026-10-08）：检查点出口的确定性筛查——题面/选项算式复算（带错题
  // 放行的伤害大于本轮不出题，命中即整题丢弃）+ 简答答案键泄漏检测（照抄可见文本即可
  // 骗过判分的要点剔除，全空降级为无标准键）。命中均打遥测，绝不阻塞课堂。
  const controlCheckpoint = asRecord(control.checkpoint);
  const screenedCheckpoint = typeof controlCheckpoint.question === 'string' && controlCheckpoint.question.trim()
    ? screenCheckpointOutput(controlCheckpoint, reply, resolvedCurrentPoint)
    : null;
  // 完成判定（2026-08-30 改为 LLM 语义判定）：
  // 此前用 acceptanceCriteria 关键词硬匹配（evaluateByCriteria/evaluateByProfile）拦截完成信号，
  // 对口语化/创作类任务（如视频剪辑 demo 的 diagnose/refine 任务）产生系统性假阴性，
  // 学生语义上已达标但措辞不匹配即被拦截，导致回合膨胀。
  // 现在：isCompletionCandidate 由 LLM 基于对话语义自行判断（提示词 rule 18/19/21），
  // 评估器输出仅作为观测信号透传（completionCandidateEvidence），不再参与完成门禁。
  const requestedCompletionCandidate = !!control.isCompletionCandidate;
  // #54：完成判定必须有平台可观测证据（纯文本产出）。规则 15 的离线动作或空转发言不构成完成。
  const resolvedCompletionCandidate = requestedCompletionCandidate
    && !observableEvidence.offlineAction
    && observableEvidence.substantiveUserTurn;

  // 观测信号：规则判定（关键词匹配）结果，仅用于与 LLM 判定对比，不参与完成门禁
  if (acceptanceEvidence && taskCompletionEvidence) {
    const completionEvidenceSatisfied = acceptanceEvidence.hasCriteria
      ? acceptanceEvidence.matched
      : taskCompletionEvidence.matched;

    // 观测：LLM 语义判定与规则判定（关键词匹配）的分歧，用于评估"LLM 判定方案"的收敛质量
    if (requestedCompletionCandidate && !completionEvidenceSatisfied) {
      logger.warn('[TeachingTurnAgent] completionCandidate 与规则证据判定分歧（观测信号，不再拦截）', {
        taskTitle: input.scenario.taskTitle,
        taskType: input.scenario.taskType,
        acceptanceCriteria: acceptanceEvidence.acceptanceCriteria,
        acceptanceMatched: acceptanceEvidence.matched,
        acceptanceDecision: acceptanceEvidence.decision,
        taskCompletionMatched: taskCompletionEvidence.matched,
        taskCompletionReason: taskCompletionEvidence.reason,
      });
    }
  }

  // 最近一条用户消息：误解台账的逐字核对窗（confusionPoints 现在与之同源，见 resolveConfusionPoints）
  const lastLearnerMessage = [...(input.messages || [])].reverse().find((message) => message?.role === 'user')?.content || '';

  // 2026-11-24「空气读数课」：本轮要出检查点时，图上的答案标注（峰位/最高/落点/结论）
  // 会被学生直接读走，检查点就退化成送分。出题轮把答案型 marks 从 cartesian-plot 里摘掉；
  // 曲线/数据点本身保留（学生仍需自己读图），只去掉直接指认答案的标注。
  const normalizedFigure = normalizeFigureOrLog(parsed.figure)?.figure ?? null;
  const answerSafeFigure = scrubAnswerBearingFigure(normalizedFigure, Boolean(screenedCheckpoint));

  return {
    reply,
    analysis: {
      cognitiveLevel: (typeof analysis.cognitiveLevel === 'string' && (ALLOWED_COGNITIVE_LEVELS as readonly string[]).includes(analysis.cognitiveLevel))
        ? analysis.cognitiveLevel
        : 'understand',
      levelScore: Number.isFinite(analysis.levelScore) ? Number(analysis.levelScore) : 2,
      // 无读数保留为 null（2026-11-01）：旧实现把「模型没给出可支撑的读数」一律填成 0.5（中性），
      // 与「真的读数是 0.5」不可区分；现在 null 一路带到闸门，由消费方按「不可观测」处理
      // （不加速出题、不触发低理解度伴学），见 services/ai-teaching/checkpoint-shared.ts。
      understanding: resolveUnderstandingReading(analysis.understanding),
      confusionPoints: resolveConfusionPoints(analysis.misconceptions, lastLearnerMessage),
      ...(normalizeMisconceptions(analysis.misconceptions, lastLearnerMessage)),
      ...(normalizeKtEstimate(analysis.ktEstimate, declaredKcs)),
      ...(normalizeRsmAttempts(analysis.rsmAttempts)),
      ...(normalizeHelpSeekingType(analysis.helpSeekingType)),
      // 学生诉求分型（2026-11-19）：白名单投影，非法值不落键（引擎回退 answer）。
      ...((ALLOWED_STUDENT_NEEDS as readonly string[]).includes(String(analysis.studentNeed || ''))
        ? { studentNeed: analysis.studentNeed as typeof ALLOWED_STUDENT_NEEDS[number] }
        : {}),
      engagement: Number.isFinite(analysis.engagement) ? Number(analysis.engagement) : 0.5,
      emotionalState: (typeof analysis.emotionalState === 'string' && (ALLOWED_EMOTIONAL_STATES as readonly string[]).includes(analysis.emotionalState))
        ? analysis.emotionalState
        : 'neutral',
      // 2026-11-23 P1-5：档位为权威，数值只做兼容映射。
      // - 模型显式给 loadBand → 用档位中点（消灭回合级伪精确）；
      // - 只有 legacy numeric → 原样保留（旧会话/旧夹具行为不变），档位由阈值反推；
      // - 两者都缺 → unknown（0.5），loadBasis 必须是 absent。
      ...(() => {
        const rawLoadBand = (analysis as { loadBand?: unknown }).loadBand;
        const explicitBand = isLoadBand(rawLoadBand);
        // legacy「无证据」契约：loadIndex=0.5 + loadBasis=absent。没有显式档位时，
        // 这条必须落 unknown，而不是被 numeric 反推成 flow——否则"没看见"会变成"正常"。
        const explicitAbsent = analysis.loadBasis === 'absent';
        const loadBand = !explicitBand && explicitAbsent
          ? 'unknown'
          : resolveLoadBand(rawLoadBand, analysis.loadIndex);
        const legacyNumeric = Number.isFinite(analysis.loadIndex)
          ? Math.max(0, Math.min(1, Number(analysis.loadIndex)))
          : null;
        const rawBasis = typeof analysis.loadBasis === 'string'
          && (ALLOWED_LOAD_BASIS as readonly string[]).includes(analysis.loadBasis)
          && analysis.loadBasis !== 'absent'
          ? analysis.loadBasis
          : null;
        return {
          loadBand,
          loadIndex: explicitBand
            ? LOAD_BAND_INDEX[loadBand]
            : explicitAbsent
              ? LOAD_BAND_INDEX.unknown
              : (legacyNumeric ?? LOAD_BAND_INDEX[loadBand]),
          // 不变量：unknown ⇔ absent；有档位但没给依据时按文本语义（semantic）兜底。
          loadBasis: loadBand === 'unknown' ? 'absent' : (rawBasis ?? 'semantic'),
        };
      })(),
    },
    knowledge: {
      currentPoint: resolvedCurrentPoint,
      points: normalizedKnowledgePoints.slice(0, 5),
      ...(normalizeConfirmCheck(knowledge.confirmCheck, resolvedCurrentPoint)),
    },
    pedagogy: {
      strategies: normalizedStrategies.length > 0 ? normalizedStrategies : fallbackStrategies,
    },
    control: {
      isCompletionCandidate: resolvedCompletionCandidate,
      shouldTriggerPeer: !!control.shouldTriggerPeer,
      // 检查点作废通道（2026-11-07）：本出口是 control 的白名单投影，未在此声明的字段会被静默丢弃——
      // 模型输出的 control.voidCheckpoint 必须显式透传，否则引擎永远收不到作废信号。
      ...(control.voidCheckpoint === true ? { voidCheckpoint: true } : {}),
      // 课堂阶段协议（2026-11-26）：build 阶段教师声明「本段讲完了」（学生岔开提问时保持 false）。
      // 同为白名单投影：不透传引擎永远收不到，分段只能靠 3 轮兜底推进。
      ...(control.segmentDone === true ? { segmentDone: true } : {}),
      // 结构化「本轮在等学员作答」（2026-12-07）：收束入口 409 只认这个声明 + pendingCheckpoint，
      // 不再扫正文问号。缺省 false（不声明 = 不等待）。
      ...(control.awaitingLearnerResponse === true ? { awaitingLearnerResponse: true } : {}),
      ...(acceptanceEvidence && taskCompletionEvidence
        ? {
            completionCandidateEvidence: acceptanceEvidence.hasCriteria
              ? acceptanceEvidence
              : {
                  hasCriteria: false,
                  acceptanceCriteria: null,
                  anchorTokens: [],
                  matchedTokens: [],
                  matchedRatio: taskCompletionEvidence.matched ? 1 : 0,
                  learnerEvidenceExcerpt: taskCompletionEvidence.learnerEvidenceExcerpt,
                  decision: taskCompletionEvidence.matched ? 'accepted' : 'rejected',
                  reason: taskCompletionEvidence.reason,
                },
          }
        : {}),
      ...(screenedCheckpoint ? { checkpoint: screenedCheckpoint } : {}),
      ...(normalizeWarmupOutcomes(control.warmupOutcomes) ?? {}),
      ...(normalizeSupplement(control.supplement) ?? {}),
    },
    ...(normalizeVisual(parsed.visual) ?? {}),
    ...(normalizeDiagram(parsed.diagram) ?? {}),
    ...(answerSafeFigure ? { figure: answerSafeFigure } : {}),
    ...(normalizeVisualIntent(parsed.visualIntent) ?? {}),
  };
}



/**
 * 归一化课内温故的结构化结果（契约见 TeachingTurnOutput.control.warmupOutcomes）。
 * 规则（与其它可选输出的归一化同风格：宁缺毋滥，不编造）：
 * - 每条必须能定位到计划项（`itemIndex` 非负整数，或非空 `conceptKey`），否则丢弃；
 * - `recall` 只认三值（大小写/空格容错）；缺失或非法 → 丢弃该条（**不默认猜成一个等级**）；
 * - 去重（同一下标/键只留第一条）；最多 5 条（温故上限 3 个点，留冗余）。
 */
export function normalizeWarmupOutcomes(
  value: unknown,
): { warmupOutcomes: NonNullable<TeachingTurnOutput['control']['warmupOutcomes']> } | null {
  if (!Array.isArray(value)) return null;
  const allowed = new Set(['unaided', 'with-hint', 'failed']);
  const seen = new Set<string>();
  const items: NonNullable<TeachingTurnOutput['control']['warmupOutcomes']> = [];
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue;
    const entry = raw as Record<string, unknown>;
    const rawIndex = entry.itemIndex;
    const index = typeof rawIndex === 'number' && Number.isInteger(rawIndex) && rawIndex >= 0
      ? rawIndex
      : undefined;
    const conceptKey = typeof entry.conceptKey === 'string' ? entry.conceptKey.trim().slice(0, 200) : '';
    if (index === undefined && !conceptKey) continue;
    const recall = typeof entry.recall === 'string' ? entry.recall.trim().toLowerCase() : '';
    if (!allowed.has(recall)) continue;
    const dedupeKey = index !== undefined ? `i:${index}` : `k:${conceptKey}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    items.push({
      ...(index !== undefined ? { itemIndex: index } : {}),
      ...(conceptKey ? { conceptKey } : {}),
      recall: recall as 'unaided' | 'with-hint' | 'failed',
      ...(typeof entry.evidence === 'string' && entry.evidence.trim()
        ? { evidence: entry.evidence.trim().slice(0, 200) }
        : {}),
    });
    if (items.length >= 5) break;
  }
  return items.length > 0 ? { warmupOutcomes: items } : null;
}

/**
 * 读答案键时兼容历史/别名字段。
 *
 * 2026-11-21：新检查点必须在展示前带可用答案键，但旧模型输出/历史补偿链路里出现过
 * `correctOption`（单数）、`correctOptions`、`answerOptionIds` 等写法；只认
 * `correctOptionIds` 会把它们误判成「无键」而丢弃一道本来可判的题。这里统一收口，
 * 新写侧仍只输出 `correctOptionIds` / `expectedKeywords`。
 */
export function readAnswerKeyValue(value: Record<string, unknown>, keys: readonly string[]): unknown {
  for (const key of keys) {
    const raw = value?.[key];
    if (raw === undefined || raw === null) continue;
    if (Array.isArray(raw)) return raw;
    if (typeof raw === 'string' && raw.trim()) return [raw];
  }
  return undefined;
}

export const LEGACY_CHOICE_KEY_FIELDS = [
  'correctOptionIds',
  'correctOptionId',
  'correctOption',
  'correctOptions',
  'answerOptionIds',
  'answerOptionId',
] as const;
export const LEGACY_SHORT_ANSWER_KEY_FIELDS = [
  'expectedKeywords',
  'keywords',
  'answerKeywords',
  'expectedAnswers',
] as const;

/** 归一化可选检查点输出：question 必填、type/options 兜底校验 */
export function normalizeCheckpoint(value: Record<string, unknown>): NonNullable<TeachingTurnOutput['control']['checkpoint']> {
  const options = Array.isArray(value.options)
    ? value.options
        .filter((option: unknown) => {
          const item = asRecord(option);
          return typeof item.id === 'string' && typeof item.text === 'string';
        })
        .slice(0, 5)
        .map((option: unknown) => {
          const item = asRecord(option);
          return { id: String(item.id), text: String(item.text) };
        })
    : [];
  const wantsChoice = value.type === 'single_choice' || value.type === 'multi_choice';
  const type = wantsChoice && options.length >= 2
    ? (value.type as 'single_choice' | 'multi_choice')
    : 'short_answer';
  // 答案键（2026-09-17，审计 §7 P1-1「独立传感器」）：只在校验得住时才留下——
  // 选择题的 id 必须真实存在于 options（否则是模型编的，宁可没有键，也不要做错误的代码裁决）；
  // 简答要点限 1-3 条（与 core yaml「只给 1-3 个核心词」同口径）、每条 ≤40 字。键**不下发给学生**（coordinator 侧负责剥离）。
  const optionIds = new Set(options.map((option) => option.id));
  const rawChoiceKey = readAnswerKeyValue(value, LEGACY_CHOICE_KEY_FIELDS);
  const correctOptionIds = type !== 'short_answer' && Array.isArray(rawChoiceKey)
    ? Array.from(new Set(rawChoiceKey
        .filter((id: unknown): id is string => typeof id === 'string' && optionIds.has(id))
        .map((id: string) => id.trim())
        .filter(Boolean)))
    : [];
  if (type === 'single_choice' && correctOptionIds.length > 1) correctOptionIds.length = 1;
  const rawShortAnswerKey = readAnswerKeyValue(value, LEGACY_SHORT_ANSWER_KEY_FIELDS);
  const expectedKeywords = type === 'short_answer' && Array.isArray(rawShortAnswerKey)
    ? rawShortAnswerKey
        .filter((keyword: unknown): keyword is string => typeof keyword === 'string' && Boolean(keyword.trim()))
        .map((keyword: string) => keyword.trim().slice(0, 40))
        .slice(0, 3)
    : [];
  return {
    question: String(value.question).trim(),
    type,
    ...(type !== 'short_answer' ? { options } : {}),
    ...(correctOptionIds.length > 0 ? { correctOptionIds } : {}),
    ...(expectedKeywords.length > 0 ? { expectedKeywords } : {}),
    ...(typeof value.conceptName === 'string' && value.conceptName.trim()
      ? { conceptName: value.conceptName.trim().slice(0, 60) }
      : {}),
    ...(typeof value.hint === 'string' && value.hint.trim() ? { hint: value.hint.trim() } : {}),
  };
}

/* ─────────────── 检查点出口内容正确性筛查（第二刀，2026-10-08） ───────────────
 * 宽域 A 轨 3/10 课 P0 的**可确定性检出**形态扩到检查点出口：
 * ① 题面/选项算式复算（findArithmeticMismatches）——带错题放行会让学生长期记住错误算式，
 *   伤害大于本轮回退为不出题（与「绝不阻塞课堂」纪律一致：丢检查点，课堂照常）；
 * ② 简答答案键泄漏（filterAnswerLeakingKeywords）——判分口径（normalizeForKeywordMatch
 *   + 同义组任一写法包含即命中）下，要点写法出现在作答前可见文本（题干/选项/hint/reply）里
 *   = 照抄即可骗过代码裁决（全量测试报告 14/15 号结论的病根），该要点剔除；全空则降级为
 *   无标准键（expectedKeywords 整字段省略 → judgeCheckpointAnswer 返回 null → model-reference）。
 * 豁免：考点即概念名（每个写法归一后都等于当前教学点名）——「说出概念名」型简答的合法形态。
 */

/** 题面与每个选项文本的算式复算（纯函数，供单测）；命中清单按出现顺序返回 */
export function findCheckpointArithmeticMismatches(
  question: string,
  options?: Array<{ id: string; text: string }>,
): ArithmeticMismatch[] {
  return [
    ...findArithmeticMismatches(question),
    ...(options ?? []).flatMap((option) => findArithmeticMismatches(option?.text)),
  ];
}

export interface AnswerKeywordLeakScreen {
  /** 泄漏剔除后仍保留的要点（原始写法，含「|」同义组） */
  keptKeywords: string[];
  /** 命中泄漏被剔除的要点（原始写法，供遥测/日志复核） */
  leakedKeywords: string[];
  /**
   * 判分力不足、被剔除的要点（2026-12-05）。
   *
   * 病根：判分口径是「组内任一写法出现即满足」，于是 `就`/`水`/`结论`/`判断` 这类 ≤2 字写法
   * 让要点形同虚设——任何作答都命中。实测被剔除的 127 条要点里 91 条含 ≤2 字写法。
   * 这类要点留着是假判分，但不能和「泄漏」混为一谈：泄漏是模型把答案写进了题干，
   * 这里是模型给的要点本身不成立。分开记账，提示词侧才有得修。
   */
  unusableKeywords: string[];
}

/**
 * 要点里最短写法低于这个长度就认为不具判分力。
 *
 * 2026-12-05 定为 2（只拦**单字**）：`分类`/`结论`/`判断` 这类双字词虽是虚词但仍可能承载
 * 学科判断（此前把阈值试成 3 时，`分类` 被误杀，正是本条要避免的误伤）；
 * 真正的送分点是 `就`/`水`/`超` 这种单字——任何作答都能命中。
 * 双字虚词交给提示词侧（要求要点含学科名词），不在这里一刀切。
 */
export const KEYWORD_MIN_ALTERNATIVE_CHARS = 2;

/**
 * 简答答案键泄漏检测（纯函数，供单测）。
 *
 * 口径与判分（judgeCheckpointAnswer）严格同源：要点按「|」拆同义组、normalizeForKeywordMatch
 * 归一后做包含判定。**任一**写法出现在**任一**可见文本里 → 整个要点（同义组）剔除——
 * 判分是「组内任一写法出现即满足」，学生照抄可见文本即可命中该组，留着等于白送。
 */
export function filterAnswerLeakingKeywords(params: {
  expectedKeywords: string[];
  /** 作答前学生可见文本：question / options 文本 / hint / 本轮 reply */
  visibleTexts: Array<string | null | undefined>;
  /** 检查点归属概念名（当前教学点名）：考点即概念名时豁免 */
  conceptName?: string | null;
}): AnswerKeywordLeakScreen {
  const concept = normalizeForKeywordMatch(params.conceptName);
  const haystacks = (params.visibleTexts || [])
    .map((text) => normalizeForKeywordMatch(text))
    .filter(Boolean);
  const keptKeywords: string[] = [];
  const leakedKeywords: string[] = [];
  const unusableKeywords: string[] = [];
  for (const keyword of params.expectedKeywords || []) {
    const raw = String(keyword ?? '').trim();
    if (!raw) continue;
    const alternatives = raw
      .split(/[|｜]/)
      .map(normalizeForKeywordMatch)
      .filter(Boolean);
    if (alternatives.length === 0) {
      keptKeywords.push(raw);
      continue;
    }
    // 概念名豁免（严格版）：每个写法都必须就是概念名本身——「简答要求说出概念名」的
    // 合法形态，题干/回复提到被考查的概念属正当行为，不得按泄漏误杀。
    if (concept && alternatives.every((alt) => alt === concept)) {
      keptKeywords.push(raw);
      continue;
    }
    // 判分力下限（2026-12-05）：组内**所有**写法都短于阈值时才判——「|」并列是给同义写法用的，
    // 只要有一条够长（如「两个月|超期」），这组仍能区分答对答错，不该整组丢。
    if (alternatives.every((alt) => alt.length < KEYWORD_MIN_ALTERNATIVE_CHARS)) {
      unusableKeywords.push(raw);
      continue;
    }
    const leaked = haystacks.some((haystack) => alternatives.some((alt) => haystack.includes(alt)));
    (leaked ? leakedKeywords : keptKeywords).push(raw);
  }
  return { keptKeywords, leakedKeywords, unusableKeywords };
}

export type NormalizedCheckpoint = NonNullable<TeachingTurnOutput['control']['checkpoint']>;

/**
 * 检查点出口筛查接线（normalizeOutput 调用；遥测只打标、不阻塞——最坏情况本轮回退为不出题）。
 * 返回 null = 丢弃检查点（本轮不出题）。
 */
export function screenCheckpointOutput(
  value: Record<string, unknown>,
  reply: string,
  conceptName?: string | null,
): NormalizedCheckpoint | null {
  const checkpoint = normalizeCheckpoint(value);
  const arithmetic = findCheckpointArithmeticMismatches(checkpoint.question, checkpoint.options);
  if (arithmetic.length > 0) {
    logger.warn('[TeachingTurnAgent] 检查点题面/选项算式复算不匹配，丢弃检查点（本轮回退为不出题）', {
      mismatches: arithmetic.map((m) => m.expr),
    });
    recordDegradation({
      source: 'ai-teaching/teaching-turn-checkpoint',
      faultCategory: 'MODEL_ARITHMETIC_MISMATCH',
      severity: 'P2_DEGRADED',
      impactedDimensions: ['checkpoint.question', 'checkpoint.options'],
      mitigationApplied: 'drop-checkpoint-skip-question-this-turn',
      rootCauseMessage: arithmetic.map((m) => m.expr).join('; '),
    });
    return null;
  }
  // 题面完整性（2026-12-04 外部深测 P0-2）：模型声明选择题却没给 options，或题面问
  // 「下面哪句说法有问题」却没有任何句子/选项可读——normalizeCheckpoint 会把前者降级成
  // short_answer，前端于是渲染出一张只有「小测」徽标 + 空题干 + 输入框的卡，学员只能跳过。
  // 这类题不可作答，直接丢（课堂照常继续，下一轮按正常时机再出）。
  const stemGap = resolveCheckpointStemGap({
    question: checkpoint.question,
    options: (value?.options as unknown) ?? checkpoint.options,
    declaredType: value?.type,
  });
  if (stemGap) {
    logger.warn('[TeachingTurnAgent] 检查点题面引用了选项/材料却没有给出，丢弃检查点（本轮回退为不出题）', {
      kind: stemGap.kind,
      snippet: stemGap.snippet,
      declaredType: value?.type ?? null,
      optionCount: Array.isArray(value?.options) ? value.options.length : 0,
    });
    recordDegradation({
      source: 'ai-teaching/teaching-turn-checkpoint',
      faultCategory: 'MODEL_CHECKPOINT_MISSING_OPTIONS',
      severity: 'P2_DEGRADED',
      impactedDimensions: ['checkpoint.question', 'checkpoint.options'],
      mitigationApplied: 'drop-checkpoint-missing-stem-material',
      rootCauseMessage: `${stemGap.kind}: ${stemGap.snippet}`,
    });
    return null;
  }
  // 新检查点必须在展示前带可用答案键（2026-11-21）：选择题没有 correctOptionIds、或键里的 id
  // 不在 options 里时，判分只能退回 model-reference——题目仍会占掉一次「独立证据」槽位却
  // 判不了对错。这里直接丢弃本题（课堂照常继续，不阻塞），下一轮按正常出题时机再出。
  // 简答不在此列：确实不适合给要点时，model-reference 是显式允许的弱证据通道
  // （见 lesson-contract 的证据来源口径），不能一律判死。
  if (checkpoint.type !== 'short_answer' && (checkpoint.correctOptionIds?.length ?? 0) === 0) {
    logger.warn('[TeachingTurnAgent] 选择题检查点缺少可用答案键，丢弃检查点（本轮回退为不出题）', {
      type: checkpoint.type,
      optionCount: checkpoint.options?.length ?? 0,
    });
    recordDegradation({
      source: 'ai-teaching/teaching-turn-checkpoint',
      faultCategory: 'MODEL_ANSWER_KEY_MISSING',
      severity: 'P2_DEGRADED',
      impactedDimensions: ['checkpoint.correctOptionIds'],
      mitigationApplied: 'drop-checkpoint-missing-answer-key',
      rootCauseMessage: `choice checkpoint without valid answer key (type=${checkpoint.type}, options=${checkpoint.options?.length ?? 0})`,
    });
    return null;
  }
  const keywords = checkpoint.expectedKeywords;
  if (keywords && keywords.length > 0) {
    // 2026-12-07：`expectedKeywords` 的语义已收窄为「考察焦点」，简答判分改由主模型 rubric
    // 独占裁决、**不再做字面命中判定**（见 teaching-checkpoint.judgeCheckpointAnswer）。
    // 因此这里不再「泄漏即剔除 / 全泄漏即丢题」——焦点词出现在 reply 里不再等于送分：
    // 裁判判的是「有没有回答题干所问」，照抄一句焦点词也答不对一道因果题。
    // 只保留遥测（焦点词是否与可见文本重合），用于观察出题质量，不改题、不丢题。
    const { leakedKeywords, unusableKeywords } = filterAnswerLeakingKeywords({
      expectedKeywords: keywords,
      visibleTexts: [
        checkpoint.question,
        ...(checkpoint.options ?? []).map((option) => option.text),
        checkpoint.hint,
        reply,
      ],
      conceptName,
    });
    if (leakedKeywords.length > 0 || unusableKeywords.length > 0) {
      logger.info('[TeachingTurnAgent] 简答考察焦点与可见文本重合/写法过短（仅遥测，不再删题）', {
        leaked: leakedKeywords,
        unusable: unusableKeywords,
      });
    }
  }
  return checkpoint;
}

/** 引文逐字核对用的空白归一（与 `material-refs.ts#isQuoteVerbatim` 同口径）。 */
export function normalizeForQuote(text: unknown): string {
  return String(text ?? '').replace(/\s+/g, ' ').trim();
}

/**
 * evidence 必须是**学生本轮原话的逐字片段**（2026-09-23 采纳外部评审建议）。
 *
 * 为什么从"提示词建议"升级为"代码硬约束"：此前只在规则里要求"evidence 必须引用学生本轮原话
 * （不可定位则不输出该项）"，但归一化只做了 `trim().slice(0,300)`——**模型修饰过的"引文"照样落库**，
 * 误解台账的证据链就虚了。这里照本仓既有做法（`material-refs.ts#isQuoteVerbatim`）逐字核对，
 * **核对不过就丢弃该条**（宁缺勿编：没有可定位的证据，就不该断言学生有这个误解）。
 */
export function isVerbatimEvidence(evidence: unknown, learnerMessage: unknown): boolean {
  const quote = normalizeForQuote(evidence);
  if (quote.length < 2) return false;
  const haystack = normalizeForQuote(learnerMessage);
  if (!haystack) return false;
  return haystack.includes(quote);
}

/** 逐字核对失败的成因（2026-12-05：三种成因的处理完全不同，必须分开看） */
export type VerbatimMissCause =
  /** 本轮没有学生输入（续讲/系统触发轮）——无从核对，不是模型的错 */
  | 'no-learner-message'
  /** evidence 太短（<2 字），无法定位 */
  | 'evidence-too-short'
  /** 模型把原话改写过（转述/缩写/补标点）——证据方向可信，但不是逐字 */
  | 'paraphrased';

/**
 * 判定 evidence 为何没通过逐字核对。
 *
 * 为什么要这一步：实测 `MODEL_AFFIRMATION`/台账里 455 次"误解台账 evidence 逐字核对未通过"，
 * 其中 449 次是**一条不剩全丢**。只看这个数字会以为「模型从来给不出证据」，
 * 但抽样核对通过成功的调用是 6/6 命中——说明判据没问题，是这批轮次的成因不同：
 * 有的轮次学生根本没说话（`no-learner-message`），有的是模型做了转述（`paraphrased`）。
 * 两者都不该按「编造证据」处理，也不该继续占用同一个告警名。
 */
export function classifyVerbatimMiss(
  evidence: unknown,
  learnerMessage: unknown,
): VerbatimMissCause | null {
  if (isVerbatimEvidence(evidence, learnerMessage)) return null;
  if (!normalizeForQuote(learnerMessage)) return 'no-learner-message';
  if (normalizeForQuote(evidence).length < 2) return 'evidence-too-short';
  return 'paraphrased';
}

/**
 * 转述容忍度：evidence 里有足够长的连续片段出现在学生原话里，说明这条证据**指向**学生说过的话，
 * 只是模型做了改写。
 *
 * 实测病根形态（2026-12-05）：`EV: 这假设'获客渠道稳定且转化率高'成立；客单价翻倍，得先证明…`
 * 对 `LM: 客户数从400涨到1000，这假设'获客渠道稳定且转化率高'成立；客单价翻倍，得先证明…`
 * ——模型掐头了，但引号内那段是逐字的学生原话，语义完全对得上。
 * 丢弃它等于把一条真证据当编造，而不丢弃又违背「证据必须可定位」。
 * 折中：允许「evidence 的某个 ≥8 字窗口出现在学生原话里」，同时把该条标成 paraphrased，
 * 台账可查——证据仍然可定位，只是不是整段逐字。
 */
export const PARAPHRASE_WINDOW_CHARS = 8;

export function isLocatableEvidence(evidence: unknown, learnerMessage: unknown): boolean {
  if (isVerbatimEvidence(evidence, learnerMessage)) return true;
  const quote = normalizeForQuote(evidence).replace(/\s+/g, '');
  const haystack = normalizeForQuote(learnerMessage).replace(/\s+/g, '');
  if (quote.length < PARAPHRASE_WINDOW_CHARS || !haystack) return false;
  for (let i = 0; i + PARAPHRASE_WINDOW_CHARS <= quote.length; i += 1) {
    if (haystack.includes(quote.slice(i, i + PARAPHRASE_WINDOW_CHARS))) return true;
  }
  return false;
}

/**
 * ktEstimate.conceptMastery[].evidence 的**模型自述护栏**（2026-10-22，T8 边界集实测 T8B-11）。
 *
 * 证据窗随 memory_traces.ktEvidence 落库后是检查器/审计的核对材料，但实测出现模型把
 * **自己的估计过程**写进 evidence（「本轮尚未作答，依据历史稳定掌握记录保守估计」——
 * 通篇没有学生言行，是模型在解释自己为何这么估）。与误解台账 2026-09-23 同轨迹：
 * 提示词早已要求「学生原话依据」，仍被偶发无视 → 升级确定性兜底。
 *
 * 与 isVerbatimEvidence 的刻意差异：掌握度窗口允许**转述**（T8 实测多数合法证据是白描
 * 转述而非逐字引用，逐字核对会误杀），黑名单只杀「说话人不是学生」的自述条目——命中
 * 即丢弃 evidence（mastery 保留：θ−d 路由信号另有累积依据；列语义「无证据 = 不落」）。
 */
export const KT_MODEL_NARRATION_RE = /(尚未作答|尚未回答|没有作答|未作答|保守估计|依据历史|根据历史|历史掌握|掌握记录|系统记录|课堂记录|无充分证据|历史稳定|依据稳定)/;

export function sanitizeKtEvidence(evidence: unknown): string | undefined {
  if (typeof evidence !== 'string') return undefined;
  const t = evidence.trim().slice(0, 200);
  if (!t) return undefined;
  if (KT_MODEL_NARRATION_RE.test(t)) {
    logger.warn('[TeachingTurnAgent] ktEstimate evidence 疑似模型自述（黑名单命中），已丢弃', {
      sample: t.slice(0, 60),
    });
    return undefined;
  }
  return t;
}

type NormalizedMisconception = NonNullable<TeachingTurnOutput['analysis']['misconceptions']>[number] & {
  evidenceParaphrased?: boolean;
};

/** 归一化结构化误解台账（G-R-R Phase 1）：过滤缺证据项 + **evidence 逐字核对**，置信度收敛到 0|25|50|75|100 五档 */
export function normalizeMisconceptions(value: unknown, learnerMessage = ''): { misconceptions?: NonNullable<TeachingTurnOutput['analysis']['misconceptions']> } {
  if (!Array.isArray(value) || value.length === 0) return {};
  const mapped: NormalizedMisconception[] = value
    .filter((item: unknown) => {
      const record = asRecord(item);
      return typeof record.hypothesis === 'string' && Boolean(record.hypothesis.trim());
    })
    .slice(0, 8)
    .map((item: unknown) => {
      const record = asRecord(item);
      return {
        conceptKey: typeof record.conceptKey === 'string' ? record.conceptKey.trim().slice(0, 120) : '',
        hypothesis: String(record.hypothesis).trim().slice(0, 300),
        canonicalLabel: typeof record.canonicalLabel === 'string' && record.canonicalLabel.trim()
          ? record.canonicalLabel.trim().slice(0, 200)
          : null,
        confidence: [0, 25, 50, 75, 100].includes(Number(record.confidence)) ? Number(record.confidence) : 50,
        evidence: typeof record.evidence === 'string' ? record.evidence.trim().slice(0, 300) : '',
        status: record.status === 'confirmed' || record.status === 'addressed' ? String(record.status) : 'suspected',
      };
    });
  // 证据可定位性核对（2026-12-05 放宽为「逐字 或 转述窗口」）：
  //   - 逐字命中 → 照常保留；
  //   - 只有 ≥8 字窗口命中（模型改写过）→ 保留但标 evidenceParaphrased，台账可查；
  //   - 完全定位不到学生原话 → 丢弃该条（不是清空 evidence，而是整条不要）。
  // 放宽原因：实录 455 次「逐字核对未通过」里 449 次一条不剩全丢，其中典型形态是模型掐掉了
  // 学生句首（`EV: 这假设'获客渠道稳定'成立…` 对 `LM: 客户数从400涨到1000，这假设'获客渠道稳定'成立…`），
  // 引号内那段确实是逐字原话。这条证据是真的，只是不完整——丢弃等于把真证据当编造。
  const items = mapped
    .map((item) => {
      const cause = classifyVerbatimMiss(item.evidence, learnerMessage);
      if (cause === null) return item;
      if (cause === 'paraphrased' && isLocatableEvidence(item.evidence, learnerMessage)) {
        return { ...item, evidenceParaphrased: true };
      }
      return null;
    })
    .filter((item): item is NormalizedMisconception => item !== null);
  if (items.length < mapped.length) {
    const causes = mapped
      .map((item) => classifyVerbatimMiss(item.evidence, learnerMessage))
      .filter((cause): cause is VerbatimMissCause => cause !== null);
    const tally = causes.reduce<Record<string, number>>((acc, cause) => {
      acc[cause] = (acc[cause] || 0) + 1;
      return acc;
    }, {});
    logger.warn('[TeachingTurnAgent] 误解台账 evidence 无法定位到学生原话，已丢弃', {
      reported: mapped.length,
      kept: items.length,
      dropped: mapped.length - items.length,
      // 成因拆开（2026-12-05）：`no-learner-message` 是续讲轮的正常现象，
      // `paraphrased` 是模型改写，`evidence-too-short` 是给得太短——三者处理方式完全不同。
      causes: tally,
      hadLearnerMessage: Boolean(normalizeForQuote(learnerMessage)),
    });
  }
  return items.length > 0 ? { misconceptions: items } : {};
}

/**
 * confusionPoints 归一化（2026-11-12 收口：卡点 chip 只认**有证据的误解**）。
 *
 * 此前 LLM 直接输出的 confusionPoints 原样采纳、零核对——上屏闸门（confusionEvidenced，
 * 来自逐字核对通过的 misconceptions）与 chip 内容（软通道）不同源：一条有证据的误解
 * 打开门，编造的卡点文案照样填进去。实测（2026-11-12 跑步咨询会话）：模型把系统板书
 * 截断脑补成「误以为板书只有五轮、不清楚任务要观察什么」并上屏成卡点，而学生看到的
 * 确实只有 5 帧——归因与事实相反。现在统一从**逐字核对通过**的 misconceptions 派生
 * （canonicalLabel 优先，其次 hypothesis），模型不再有免检通道；没有有证据的误解就不上屏。
 */
export function resolveConfusionPoints(rawMisconceptions: unknown, learnerMessage: string): string[] {
  const normalized = normalizeMisconceptions(rawMisconceptions, learnerMessage);
  if (!normalized.misconceptions?.length) return [];
  const derived = normalized.misconceptions
    .map((m) => m.canonicalLabel || m.hypothesis)
    .filter(Boolean) as string[];
  return Array.from(new Set(derived)).slice(0, 5);
}

/**
 * 万能确认词（放到哪节课都成立）：命中且 label 不带当前点名时，改写成带点名的具体动作。
 * 2026-11-02 用户反馈「快选没什么意义」——"掌握了，继续 / 再讲一遍"每节课一字不差，
 * 学生看不出点下去会讲哪个点；core 规则已要求带点名，这里是模型不照做时的确定性兜底。
 */
export const GENERIC_CONFIRM_LABEL_RE =
  /^(掌握了?[，,]?继续|继续|再讲一遍|再讲一次|再听一遍|懂了|明白了|不太懂|没掌握|不会|再练一个|下一个|好的)$/;

/** 点名截短：保证改写后的 label 不超过 12 字（positive「…」懂了=11 / negative「…」还没懂=12） */
export function clipSignedPoint(point: string): string {
  const trimmed = point.trim();
  return trimmed.length > 6 ? `${trimmed.slice(0, 6)}…` : trimmed;
}

/** 归一化确认动作组（knowledge.confirmCheck）：恰好 2 个动作、字段限长；不合法返回空 */
export function normalizeConfirmCheck(value: unknown, currentPoint?: string | null): { confirmCheck?: NonNullable<TeachingTurnOutput['knowledge']['confirmCheck']> } {
  if (!value || typeof value !== 'object') return {};
  const record = value as Record<string, unknown>;
  const rawActions = Array.isArray(record.actions) ? record.actions : [];
  const pointLabel = clipSignedPoint(String(currentPoint || ''));
  const actions = rawActions
    .filter((action: unknown) => {
      const entry = asRecord(action);
      return typeof entry.label === 'string' && Boolean(entry.label.trim())
        && typeof entry.message === 'string' && Boolean(entry.message.trim());
    })
    .slice(0, 2)
    .map((action: unknown, index: number) => {
      const entry = asRecord(action);
      const rawLabel = String(entry.label).trim();
      const isGeneric = GENERIC_CONFIRM_LABEL_RE.test(rawLabel.replace(/\s/g, ''));
      // 顺序语义见 core：actions[0]=正面（认可继续）、actions[1]=反面（还需要帮助）
      const label = isGeneric && pointLabel
        ? (index === 0 ? `「${pointLabel}」懂了` : `「${pointLabel}」还没懂`)
        : rawLabel;
      return {
        label: label.slice(0, 12),
        message: String(entry.message).trim().slice(0, 120),
      };
    });
  if (actions.length !== 2) return {};
  return {
    confirmCheck: {
      prompt: typeof record.prompt === 'string' ? record.prompt.trim().slice(0, 40) : '',
      actions,
    },
  };
}

/**
 * 归一化回合级知识状态估计（θ−d 路由信号）：数值钳制、推荐值白名单、kcId 透传。
 * kcId 是**稳定身份键**（可选）：原样保留（去空白/限长），不做任何按名字推断的补写——
 * 模型没回填就没有，写入侧回落自由文本名（见 memory-trace.service resolveConceptIdSafe）。
 * evidence 走 KT_MODEL_NARRATION_RE 黑名单（见 sanitizeKtEvidence）。
 */
export function normalizeKtEstimate(
  value: unknown,
  declaredKcs: DeclaredKc[] | null = null,
): { ktEstimate?: NonNullable<TeachingTurnOutput['analysis']['ktEstimate']> } {
  if (!value || typeof value !== 'object') return {};
  const record = value as Record<string, unknown>;
  const conceptMastery = Array.isArray(record.conceptMastery)
    ? record.conceptMastery
        .filter((item: unknown) => {
          const entry = asRecord(item);
          return typeof entry.conceptKey === 'string' && Boolean(entry.conceptKey.trim());
        })
        .slice(0, 5)
        .map((item: unknown) => {
          const entry = asRecord(item);
          const evidence = sanitizeKtEvidence(entry.evidence);
          const acceptedKcId = acceptDeclaredKcId(entry.kcId, declaredKcs, entry.conceptKey);
          const rawVerdict = typeof entry.verdict === 'string' ? entry.verdict.trim().toLowerCase() : '';
          const verdict: 'pass' | 'partial' | 'fail' | null = rawVerdict === 'pass' || rawVerdict === 'partial' || rawVerdict === 'fail' ? rawVerdict : null;
          /* 2026-12-24：模型自报本次 pass 的独立性（无提示/有提示/已给答案）——仅做枚举白名单，不改写语义。 */
          const rawIndependence = typeof entry.independence === 'string' ? entry.independence.trim().toLowerCase() : '';
          const independence: 'unaided' | 'hinted' | 'answer_revealed' | undefined = rawIndependence === 'unaided' || rawIndependence === 'hinted' || rawIndependence === 'answer_revealed' ? rawIndependence : undefined;
          /* R22：depthCheck 是模型按深度放行闸输出的边界/反例证据；此前归一化白名单把它丢了，
             导致 prompt 让模型输出、评估端却永远收不到。原样保留 kind/passed，evidence 走同一护栏。 */
          const rawDepth = asRecord(entry.depthCheck);
          const depthEvidence = sanitizeKtEvidence(rawDepth.evidence);
          const depthKind = typeof rawDepth.kind === 'string' ? rawDepth.kind.trim().slice(0, 24) : '';
          const depthCheck = rawDepth && (depthKind || depthEvidence || rawDepth.passed !== undefined)
            ? {
                ...(depthKind ? { kind: depthKind } : {}),
                ...(depthEvidence ? { evidence: depthEvidence } : {}),
                passed: rawDepth.passed === true,
              }
            : undefined;
          return {
            conceptKey: String(entry.conceptKey).trim().slice(0, 120),
            ...(acceptedKcId ? { kcId: acceptedKcId } : {}),
            mastery: Number.isFinite(Number(entry.mastery)) ? Math.max(0, Math.min(1, Number(entry.mastery))) : 0.5,
            ...(verdict ? { verdict } : {}),
            ...(independence ? { independence } : {}),
            ...(evidence ? { evidence } : {}),
            ...(depthCheck ? { depthCheck } : {}),
          };
        })
    : undefined;
  const result: NonNullable<TeachingTurnOutput['analysis']['ktEstimate']> = {};
  if (conceptMastery && conceptMastery.length > 0) result.conceptMastery = conceptMastery;
  if (Number.isFinite(Number(record.currentTaskDifficulty))) {
    result.currentTaskDifficulty = Math.max(0, Math.min(1, Number(record.currentTaskDifficulty)));
  }
  if (typeof record.recommendation === 'string' && ['consolidate', 'advance', 'challenge', 'scaffold'].includes(record.recommendation)) {
    result.recommendation = record.recommendation;
  }
  return Object.keys(result).length > 0 ? { ktEstimate: result } : {};
}

/** 归一化 PF 解法尝试台账：过滤缺方法描述的项，outcome 收敛到四值 */
export function normalizeRsmAttempts(value: unknown): { rsmAttempts?: NonNullable<TeachingTurnOutput['analysis']['rsmAttempts']> } {
  if (!Array.isArray(value) || value.length === 0) return {};
  const items = value
    .filter((item: unknown) => {
      const entry = asRecord(item);
      return typeof entry.method === 'string' && Boolean(entry.method.trim());
    })
    .slice(0, 6)
    .map((item: unknown) => {
      const entry = asRecord(item);
      return {
        method: String(entry.method).trim().slice(0, 200),
        outcome: typeof entry.outcome === 'string' && ['stuck', 'partial', 'wrong', 'success'].includes(entry.outcome)
          ? String(entry.outcome)
          : 'partial',
        evidence: typeof entry.evidence === 'string' ? entry.evidence.trim().slice(0, 300) : '',
      };
    });
  return items.length > 0 ? { rsmAttempts: items } : {};
}

/**
 * 归一化求助行为分流为三档强枚举（2026-12-09 起提示词已改为枚举输出）。
 *
 * 历史自由文本仍然兼容（存量会话/夹具），按中文标签优先、英文参考词兜底的顺序归类；
 * 归不进去的一律丢弃——自由描述进不了统计也驱动不了软拦截，留着只会稀释信号。
 */
export function normalizeHelpSeekingType(value: unknown): { helpSeekingType?: TeachingHelpSeekingType } {
  if (typeof value !== 'string') return {};
  const raw = value.trim();
  if (!raw) return {};
  const lower = raw.toLowerCase();
  const exact = ALLOWED_HELP_SEEKING_TYPES.find((item) => item === lower);
  if (exact) return { helpSeekingType: exact };
  // 中文标签优先：「执行性求助（…avoidant…）」这类中英矛盾的旧写法按中文归类
  if (/执行性|直接要答案|要答案|索要指令|跳过思考/.test(raw)) return { helpSeekingType: 'executive' };
  if (/回避性|回避|拖延|转移话题/.test(raw)) return { helpSeekingType: 'avoidant' };
  if (/工具性|最小提示|给点提示|自己继续/.test(raw)) return { helpSeekingType: 'instrumental' };
  if (/executive/.test(lower)) return { helpSeekingType: 'executive' };
  if (/avoidant/.test(lower)) return { helpSeekingType: 'avoidant' };
  if (/instrumental/.test(lower)) return { helpSeekingType: 'instrumental' };
  return {};
}

/**
 * 上线载荷里的对话历史：只保留 角色 / 内容 / 时间（走查 B-3）。
 *
 * 此前每条消息的 `analysis`（理解度/困惑点/情绪/负荷…）随历史一起进载荷，但
 * **teaching-turn 的规则与代码都不读历史消息的 analysis** —— 规则里的
 * `analysis.*`（第 87/104/108/109 条）指的是**本轮要产出的** analysis，
 * 上一轮的分析另走 `analysisStage`（双引擎试点）单独字段。
 * 而 `teaching-wrapup` 的输入是**另处组装**且明确声明"含 analysis 标注"，
 * 因此不受此处影响。
 * 收益：逐条 analysis 让单轮 prompt 多出约 1–2k tokens（首轮实测 ~14.5k），
 * 裁掉可降 TTFT；不影响模型可见的对话文本。
 * 时间戳同样不发：skill 的输入契约就是 `{ role, content }`，且 prompt 未引用消息时间。
 */
