import type { PathReplanContentSnapshot } from './path-replan-snapshot';

/** 重排后内容快照（append-only）：与 replanSnapshots（重排前/回退基准）分开，不参与回退。 */
export interface ReplanAfterSnapshot extends PathReplanContentSnapshot {
  runId: string;
  stageNumber: number;
  capturedAt: string;
}

const KEEP_AFTER_SNAPSHOTS = 20;

export function readReplanAfterSnapshots(parsedTemplate: Record<string, unknown> | null | undefined): ReplanAfterSnapshot[] {
  const raw = parsedTemplate?.replanAfterSnapshots;
  if (!Array.isArray(raw)) return [];
  return raw.filter((s): s is ReplanAfterSnapshot => !!s && typeof s === 'object' && typeof (s as { id?: unknown }).id === 'string' && Array.isArray((s as { milestones?: unknown }).milestones));
}

export function appendReplanAfterSnapshot(parsedTemplate: Record<string, unknown> | null | undefined, snapshot: ReplanAfterSnapshot): Record<string, unknown> {
  const existing = readReplanAfterSnapshots(parsedTemplate);
  return { ...(parsedTemplate || {}), replanAfterSnapshots: [snapshot, ...existing].slice(0, KEEP_AFTER_SNAPSHOTS) };
}
