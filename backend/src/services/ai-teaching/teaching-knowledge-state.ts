/**
 * 教学知识点状态机纯函数域（架构审计 §5 行动 #2：AITeachingCoordinator 按领域拆分）
 *
 * 职责：知识点状态归一（normalizeKnowledgePoints/cloneKnowledgePoints）、冻结态解冻
 * （normalizeFrozenKnowledgeState）、模型输出的知识增量计算（computeKnowledgeDelta：
 * 新点并入/进展推进/可疑点判别）、过早下一步话术检测与知识状态对账（reconcile*）。
 * MAX_KNOWLEDGE_POINTS 为合并上限护栏。自 AITeachingCoordinator 头部迁出，行为不变。
 */
import type { TeachingKnowledgePointState } from './TeachingSessionRepository';
import type { ArbitratedTeachingKnowledgePointState } from './KnowledgeStateService';
import type { TeachingScenarioContext } from './TeachingContextBuilder';
import type { TeachingTurnOutput } from '../../skills/teaching-turn';

export interface KnowledgePointStatus {
  name: string;
  status: 'pending' | 'learning' | 'mastered' | 'review';
  progress: number;
}

export function normalizeKnowledgePoints(points: TeachingKnowledgePointState[]): KnowledgePointStatus[] {
  return points.map((point) => ({
    name: point.name,
    status: point.status,
    progress: point.progress,
  }));
}

/**
 * 检查点独立通过后同步知识看板（2026-12-04 验收补修）。
 *
 * 此前检查点通过只写 lessonReport.independentKcs：课堂页据此显示 1/1，但
 * knowledgeState 仍是 pending，结课总结与评估页继续读看板，显示 0/1。两页口径打架。
 * 检查点通过本身就是无提示独立作答，按已掌握回写；模型派生判分（model-reference）
 * 没有独立传感器，不在此列。未命中概念名时保持原数组不变。
 */
export interface CheckpointMasteryPromotionOptions {
  /** 同题作答次数（<=1 才算首答独立证据；>1 重答通过不晋升 mastered，封顶 learning/79） */
  attempts?: number;
  /** 题目发出前已给过答案/强提示（复述不算独立证据） */
  answerAlreadyGiven?: boolean;
  /** 该概念在本课是否已取得其它独立证据（若已有则保留 mastered，不被重答回调） */
  hasIndependentEvidence?: boolean;
}

export function promoteCheckpointMastery<T extends TeachingKnowledgePointState>(
  points: T[],
  conceptName: string | null | undefined,
  judgedBy?: 'code' | 'model-rubric' | 'model-reference',
  options?: CheckpointMasteryPromotionOptions,
): T[] {
  if (judgedBy === 'model-reference') return points;
  const name = String(conceptName || '').trim().toLowerCase();
  if (!name) return points;
  const isIndependent = (options?.attempts === undefined || options.attempts <= 1)
    && options?.answerAlreadyGiven !== true;
  return points.map((point) => {
    if (point.name.trim().toLowerCase() !== name) return point;
    if (isIndependent) {
      return { ...point, status: 'mastered' as const, progress: Math.max(Number(point.progress) || 0, 100) };
    }
    if (options?.hasIndependentEvidence === true) return point;
    // 非独立通过（重答/复述）不得与 lessonReport 独立证据口径分叉：
    // 即使模型当轮自报 mastered/≥80，也封顶在 learning/79，待后续独立验证（如终检）再晋升。
    return { ...point, status: 'learning' as const, progress: DEPTH_GATE_PENDING_PROGRESS };
  });
}

/**
 * 对话独立证据通过后同步知识看板（2026-12-19 口径打通）。
 *
 * 此前 dialogue profile 的 `ktEstimate.conceptMastery` 合格证据只写进
 * lessonReport.dialogueEvidence → coveredKcs/independentKcs；knowledgeState 仍 learning
 * （progress 75–85），前端顶部靠 independentKcs 兜底显示“已掌握”，wrapup
 * 又对齐 knowledgeState 写“仍在学”。这里把合同最终承认的 independentKcs 同步成
 * mastered，与 `promoteCheckpointMastery` 的检查点通道同一口径（后续模型负证据仍可由
 * knowledgeStateService.merge 的 code 仲裁降级；该函数本身不做语义判定）。
 */
/** 已有独立证据但尚无边界/反例证据时看板可到的最高进度（不写 80/100，避免 mastered 假绿灯） */
export const DEPTH_GATE_PENDING_PROGRESS = 79;

/**
 * 2026-12-25 走查补闸：R22 对话课里模型自己也会把 knowledge.points 写成 mastered/90（模型自评），
 * 绕过 promoteIndependentKcsMastery 的硬性晋升闸——合同 independentKcs=[]、证据 independent:false/hinted:true，
 * 但同步看板已亮 mastered。模型自评不能高于合同已核验的独立证据：
 * 对核心 KC 中「未同时拿到独立证据 + depthChecked 证据」的点，把已虚高的 mastered / progress≥80
 * 统一封顶为 learning / 79；verified 内的点保持不变（随后仍可由 promote 写入 mastered/100）。
 * 只影响 R22 对话课的核心 KC，不动其它课型/非核心点的模型判断。
 */
export function capUnverifiedCoreMastery<T extends TeachingKnowledgePointState>(
  points: T[],
  coreKcNames: readonly string[],
  verifiedKcs: readonly string[] | null | undefined,
): T[] {
  const keyOf = (name: unknown) => String(name || '').trim().toLowerCase();
  const core = new Set((coreKcNames ?? []).map(keyOf).filter(Boolean));
  const verified = new Set((verifiedKcs ?? []).map(keyOf).filter(Boolean));
  if (!core.size) return points;
  return points.map((point) => {
    const name = keyOf(point.name);
    if (!core.has(name) || verified.has(name)) return point;
    const progress = Number(point.progress);
    const tooHigh = point.status === 'mastered' || (Number.isFinite(progress) && progress >= 80);
    if (!tooHigh) return point;
    return {
      ...point,
      status: 'learning' as const,
      progress: Math.min(Number.isFinite(progress) ? Math.max(0, progress) : 0, DEPTH_GATE_PENDING_PROGRESS),
    };
  });
}

export interface IndependentMasteryDepthGate {
  /** 本课契约是否要求边界/反例辨析（LessonContract.requireDepthCheck）。缺省/false = 旧课口径不设闸。 */
  requireDepthCheck?: boolean;
  /** 已有 depthChecked:true 独立证据的 KC 名（来自同一份 lessonEvidence，大小写/空白归一后比对）。 */
  depthCheckedKcs?: readonly string[] | null;
}

/**
 * 2026-12-24 R22 补闸（真课走查）：独立证据通过只代表「答对了」，不等于「过了边界/反例深度闸」。
 * 旧实现无条件写 mastered/100，于是 requireDepthCheck:true 的对话课在 depthCheckMet:false 时
 * 同步看板已经亮绿灯（与 lessonReport met:false 分叉，学员以为自己已掌握）。
 * 结构性规则：只有同 KC 出现 `depthChecked:true` 的独立证据才允许晋升 mastered/100；
 * 尚无深度证据的 KC 最高写 learning / 79（保留「已取得正面独立证据」的进展，但绝不假绿灯）；
 * 收束提案与完成门不受影响（本函数只回写看板状态，不拦下课）。
 */
export function promoteIndependentKcsMastery<T extends TeachingKnowledgePointState>(
  points: T[],
  independentKcs: readonly string[] | null | undefined,
  depthGate?: IndependentMasteryDepthGate,
): T[] {
  const keyOf = (name: unknown) => String(name || '').trim().toLowerCase();
  const names = new Set((independentKcs ?? []).map(keyOf).filter(Boolean));
  if (!names.size) return points;
  const enforceDepth = depthGate?.requireDepthCheck === true;
  const depthChecked = new Set((depthGate?.depthCheckedKcs ?? []).map(keyOf).filter(Boolean));
  return points.map((point) => {
    const name = keyOf(point.name);
    if (!names.has(name)) return point;
    if (!enforceDepth || depthChecked.has(name)) {
      return { ...point, status: 'mastered' as const, progress: 100 };
    }
    return { ...point, status: 'learning' as const, progress: DEPTH_GATE_PENDING_PROGRESS };
  });
}

/**
 * 授予证据标注（F1 修复轮 b）随克隆保留：knowledgeState 是 JSON 列，evidenceSource 落库后
 * 经此往返；此前 pick 字段的克隆会把它剥掉，授予处标注形同虚设。仅内部权威面携带——
 * normalizeKnowledgePoints（客户端投影）刻意不透出，前端形状不变。
 */
function carryEvidenceSource(
  point: TeachingKnowledgePointState,
): Pick<ArbitratedTeachingKnowledgePointState, 'evidenceSource'> | Record<string, never> {
  const source = (point as ArbitratedTeachingKnowledgePointState).evidenceSource;
  return typeof source === 'string' ? { evidenceSource: source } : {};
}

/**
 * 稳定身份键（KC 身份，2026-10-19）随克隆保留：kcId 是**模型从 scenario.taskKcs 原样回填**
 * 的 KC 局部序号，结算链（recordSessionOutcome → recordExtraction）据此锚定概念身份。
 * 与 evidenceSource 同一条理由：knowledgeState 是 JSON 列，pick 字段的克隆会把它剥掉，
 * 「写入侧稳定键」就在中途丢失。仅内部权威面携带——normalizeKnowledgePoints（客户端投影）
 * 刻意不透出，前端形状不变。缺失（旧数据/模型没填）时不写该字段。
 */
function carryKcId(
  point: TeachingKnowledgePointState,
): Pick<TeachingKnowledgePointState, 'kcId'> | Record<string, never> {
  const kcId = point.kcId;
  return typeof kcId === 'string' && kcId.trim() ? { kcId: kcId.trim() } : {};
}

export function cloneKnowledgePoints(points: TeachingKnowledgePointState[] | null | undefined): ArbitratedTeachingKnowledgePointState[] {
  if (!Array.isArray(points)) return [];
  return points
    .filter((point) => point && typeof point.name === 'string' && point.name.trim())
    .map((point) => ({
      name: point.name.trim(),
      status: point.status,
      progress: Number.isFinite(point.progress) ? Number(point.progress) : 0,
      ...carryKcId(point),
      ...carryEvidenceSource(point),
    }));
}

/** 合并后知识点的总数上限（防止模型每轮新增点导致无限膨胀） */
export const MAX_KNOWLEDGE_POINTS = 12;

export function normalizeFrozenKnowledgeState(
  frozenPoints: TeachingKnowledgePointState[] | null | undefined,
  currentPoints: TeachingKnowledgePointState[] | null | undefined,
): ArbitratedTeachingKnowledgePointState[] {
  const frozen = cloneKnowledgePoints(frozenPoints);
  const current = cloneKnowledgePoints(currentPoints);
  if (frozen.length === 0) {
    return current.slice(0, MAX_KNOWLEDGE_POINTS);
  }

  const frozenMap = new Map(
    frozen.map((point) => [point.name.trim().toLowerCase(), point])
  );
  const currentMap = new Map(
    current.map((point) => [point.name.trim().toLowerCase(), point])
  );

  const merged = frozen.map((point, index) => {
    const currentPoint = currentMap.get(point.name.trim().toLowerCase()) as
      | ArbitratedTeachingKnowledgePointState
      | undefined;
    return {
      name: point.name,
      status: currentPoint?.status || point.status || (index === 0 ? 'learning' : 'pending'),
      progress: currentPoint ? Math.max(point.progress || 0, currentPoint.progress || 0) : (point.progress || 0),
      // 稳定身份键：本回合合并结果优先，其次保留冻结面的历史键（两处都没有则不写字段）
      ...(carryKcId(currentPoint ?? point).kcId ? carryKcId(currentPoint ?? point) : carryKcId(point)),
      // 本回合合并结果的授予标注优先，其次保留冻结面的历史标注（F1 修复轮 b）
      ...(currentPoint?.evidenceSource
        ? { evidenceSource: currentPoint.evidenceSource }
        : carryEvidenceSource(point)),
    };
  });

  // 保留模型/合并中新出现的点（不在种子集合里）：追加到末尾，避免新发现被静默丢弃
  for (const currentPoint of current) {
    if (!frozenMap.has(currentPoint.name.trim().toLowerCase())) {
      merged.push({ ...currentPoint });
    }
    if (merged.length >= MAX_KNOWLEDGE_POINTS) break;
  }
  return merged;
}

export function hasPrematureNextStepLanguage(reply: string): boolean {
  if (!reply || typeof reply !== 'string') return false;
  const text = reply.trim();
  if (!text) return false;

  const patterns = [
    /进入下一环节/,
    /进入下一个环节/,
    /进入下一步任务/,
    /进入下一个任务/,
    /接下来.*下一环节/,
    /接下来.*下一个任务/,
    /后续.*下一个任务/,
  ];

  return patterns.some((pattern) => pattern.test(text));
}

export function computeKnowledgeDelta(
  initialPoints: TeachingKnowledgePointState[],
  finalPoints: TeachingKnowledgePointState[]
) {
  const initialMap = new Map(initialPoints.map((point) => [point.name, point]));
  const finalMap = new Map(finalPoints.map((point) => [point.name, point]));
  const names = Array.from(new Set([...initialMap.keys(), ...finalMap.keys()]));

  const newlyMastered: string[] = [];
  const movedToReview: string[] = [];
  const stillLearning: string[] = [];
  const unchangedMastered: string[] = [];

  for (const name of names) {
    const before = initialMap.get(name);
    const after = finalMap.get(name);
    if (!after) continue;

    if (after.status === 'mastered') {
      if (!before || before.status !== 'mastered') {
        newlyMastered.push(name);
      } else {
        unchangedMastered.push(name);
      }
      continue;
    }

    if (after.status === 'review' && before?.status !== 'review') {
      movedToReview.push(name);
      continue;
    }

    if (after.status === 'learning' || after.status === 'pending') {
      stillLearning.push(name);
    }
  }

  return {
    newlyMastered,
    movedToReview,
    stillLearning,
    unchangedMastered,
  };
}

function normalizeConcept(value: string | null | undefined): string | null {
  if (!value || typeof value !== 'string') return null;
  const normalized = value.trim().replace(/\s+/g, ' ');
  return normalized || null;
}

function pruneOverlyBroadCoreConceptPoints(
  points: TeachingKnowledgePointState[],
  coreConcept: string | null,
): TeachingKnowledgePointState[] {
  const normalizedCoreConcept = normalizeConcept(coreConcept);
  const normalizedPoints = points.filter((point) => normalizeConcept(point.name));

  if (!normalizedCoreConcept) {
    return normalizedPoints;
  }

  const hasFinerPoint = normalizedPoints.some((point) => normalizeConcept(point.name) !== normalizedCoreConcept);
  if (!hasFinerPoint) {
    return normalizedPoints;
  }

  const filtered = normalizedPoints.filter((point) => normalizeConcept(point.name) !== normalizedCoreConcept);
  return filtered.length > 0 ? filtered : normalizedPoints;
}

export function reconcileTeachingKnowledgeState(
  context: TeachingScenarioContext,
  output: TeachingTurnOutput,
  existingPoints: TeachingKnowledgePointState[]
) {
  const coreConcept = context.taskProfile.coreConcept || context.taskProfile.linkedConceptName || null;
  const filteredOutputPoints = pruneOverlyBroadCoreConceptPoints(output.knowledge.points, coreConcept).slice(0, 5);
  const filteredExistingPoints = pruneOverlyBroadCoreConceptPoints(existingPoints, coreConcept);
  const normalizedCurrentPoint = normalizeConcept(output.knowledge.currentPoint || null);
  const currentPointExists = !!normalizedCurrentPoint && [
    ...filteredOutputPoints,
    ...filteredExistingPoints,
  ].some((point) => normalizeConcept(point.name) === normalizedCurrentPoint);

  const currentPoint = currentPointExists
    ? output.knowledge.currentPoint
    : filteredOutputPoints[0]?.name || filteredExistingPoints[0]?.name || null;

  return {
    teachingOutput: {
      ...output,
      knowledge: {
        ...output.knowledge,
        currentPoint,
        points: filteredOutputPoints,
      }
    } as TeachingTurnOutput,
    existingPoints: filteredExistingPoints,
  };
}
