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
export function promoteCheckpointMastery<T extends TeachingKnowledgePointState>(
  points: T[],
  conceptName: string | null | undefined,
  judgedBy?: 'code' | 'model-rubric' | 'model-reference',
): T[] {
  if (judgedBy === 'model-reference') return points;
  const name = String(conceptName || '').trim().toLowerCase();
  if (!name) return points;
  return points.map((point) => (
    point.name.trim().toLowerCase() === name
      ? { ...point, status: 'mastered' as const, progress: Math.max(Number(point.progress) || 0, 100) }
      : point
  ));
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
export function promoteIndependentKcsMastery<T extends TeachingKnowledgePointState>(
  points: T[],
  independentKcs: readonly string[] | null | undefined,
): T[] {
  const names = new Set((independentKcs ?? []).map((name) => String(name || '').trim().toLowerCase()).filter(Boolean));
  if (!names.size) return points;
  return points.map((point) => (
    names.has(String(point.name || '').trim().toLowerCase())
      ? { ...point, status: 'mastered' as const, progress: 100 }
      : point
  ));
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
