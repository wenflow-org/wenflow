/**
 * 渐进阶段设计与路径重排共用的 KC 映射作用域裁剪纯函数（零 DB/LLM/Skill 依赖）。
 *
 * 抽离自 stage-enrichment.ts，供 stage-enrichment 与 path-replan.kc-sync 共享，
 * 避免重排路径传全量 cognitiveCore / prerequisiteTree 导致跨阶段 KC 偷跑。
 */

export interface StagePrerequisiteTreeScope extends Record<string, unknown> {
  unknownConcepts: unknown[];
  knownConcepts: unknown[];
  gapChain: unknown[];
}

/**
 * 只保留**本阶段文本里真实出现**的前置概念。
 */
export function scopePrerequisiteTreeToStage(tree: null | undefined, stageText: string): null;
export function scopePrerequisiteTreeToStage(tree: unknown, stageText: string): StagePrerequisiteTreeScope;
export function scopePrerequisiteTreeToStage(tree: unknown, stageText: string): StagePrerequisiteTreeScope | null {
  if (!tree) return null;
  const text = String(stageText || '');
  const relevant = (value: unknown): boolean => {
    const item = String(value || '').trim();
    if (!item) return false;
    if (text.includes(item)) return true;
    return item
      .split(/[、，,/／与和及]/)
      .map((part) => part.trim())
      .filter((part) => part.length >= 3)
      .some((part) => text.includes(part));
  };
  const treeRecord = tree as Record<string, unknown>;
  const rawUnknownConcepts: unknown[] = Array.isArray(treeRecord.unknownConcepts) ? treeRecord.unknownConcepts : [];
  const rawKnownConcepts: unknown[] = Array.isArray(treeRecord.knownConcepts) ? treeRecord.knownConcepts : [];
  const rawGapChain: unknown[] = Array.isArray(treeRecord.gapChain) ? treeRecord.gapChain : [];
  const unknownConcepts = rawUnknownConcepts.filter((item: unknown) => {
    const record = item && typeof item === 'object' ? item as Record<string, unknown> : null;
    return relevant(record?.concept) || relevant(record?.note);
  });
  const knownConcepts = rawKnownConcepts.filter((item: unknown) => relevant(item));
  const gapChain = rawGapChain.filter((item: unknown) => relevant(item));
  if (!unknownConcepts.length && !knownConcepts.length && !gapChain.length) return null;
  return { ...treeRecord, unknownConcepts, knownConcepts, gapChain };
}

export function scopeCognitiveCoreToStage<T extends Record<string, unknown>>(
  fullCore: T | null | undefined,
  milestones: ReadonlyArray<{ coreConcept?: unknown; coreConceptName?: unknown; coreConceptId?: unknown }>,
  subtasks: ReadonlyArray<{ linkedConcept?: unknown }>,
): { scopedCore: T | null; matchedCount: number; referenced: string[] } {
  const referencedConcepts = new Set<string>();
  for (const milestone of milestones) {
    const coreConcept = milestone.coreConcept ?? milestone.coreConceptName ?? milestone.coreConceptId;
    if (coreConcept) referencedConcepts.add(String(coreConcept));
  }
  for (const task of subtasks) {
    if (task.linkedConcept) referencedConcepts.add(String(task.linkedConcept));
  }
  if (!fullCore) {
    return { scopedCore: null, matchedCount: 0, referenced: [...referencedConcepts] };
  }
  const rawCoreConcepts: unknown = fullCore.coreConcepts;
  const scopedConcepts = Array.isArray(rawCoreConcepts)
    ? rawCoreConcepts.filter((concept: unknown) => {
        const record = concept && typeof concept === 'object'
          ? concept as { id?: unknown; name?: unknown }
          : null;
        return referencedConcepts.has(String(record?.id ?? '')) || referencedConcepts.has(String(record?.name ?? ''));
      })
    : [];
  return {
    scopedCore: {
      ...fullCore,
      coreConcepts: scopedConcepts.length ? scopedConcepts : fullCore.coreConcepts,
    } as T,
    matchedCount: scopedConcepts.length,
    referenced: [...referencedConcepts],
  };
}

export function buildStageScopeText(
  milestones: ReadonlyArray<{ title?: unknown; description?: unknown; goal?: unknown }>,
  subtasks: ReadonlyArray<{ title?: unknown; description?: unknown; acceptanceHint?: unknown; acceptanceCriteria?: unknown }>,
): string {
  return [
    ...milestones.flatMap((m) => [m.title, m.description, m.goal]),
    ...subtasks.flatMap((t) => [t.title, t.description, t.acceptanceHint, t.acceptanceCriteria]),
  ].map((part) => String(part || '')).join(' ');
}
