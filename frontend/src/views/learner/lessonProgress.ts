/**
 * 课堂契约展示口径（2026-12-16 过载降级复核）：
 * 后端在系统判定「过载降级」后会把完成门槛收窄为 effectiveRequiredIndependent（通常 1）并
 * 在 LessonReport 上记 overloadDowngraded / relaxedByOverload / effectiveRequiredIndependent。
 * 前端只做读投影：有效门槛存在时用它展示，原始 requiredIndependent 仍保留在报告里供审计。
 */
import type { LessonReport } from '@/api/aiTeaching';

type ProgressReport = Partial<Pick<
  LessonReport,
  'overloadDowngraded' | 'relaxedByOverload' | 'effectiveRequiredIndependent' | 'requiredIndependent'
>>;

/** 课堂是否处于过载降级（系统主动放宽负荷）的报告口径。 */
export function isOverloadRelaxedReport(report: ProgressReport | null | undefined): boolean {
  return report?.overloadDowngraded === true || report?.relaxedByOverload === true;
}

/**
 * 独立证据的有效门槛：relaxed / 有效值存在时用 effectiveRequiredIndependent；
 * 否则保持原回退链（报告 requiredIndependent → 契约 minIndependentEvidence → 0）。
 */
export function resolveEffectiveRequiredIndependent(
  report: ProgressReport | null | undefined,
  fallback: number | undefined,
): number {
  const raw = report?.requiredIndependent ?? fallback ?? 0;
  const useEffective = report?.effectiveRequiredIndependent != null
    || report?.relaxedByOverload === true
    || report?.overloadDowngraded === true;
  return useEffective ? (report?.effectiveRequiredIndependent ?? raw) : raw;
}

/** 与旧模板同文案：超额时不再伪装成 2/1 进度，改「达标线」。 */
export function formatIndependentProgressLabel(done: number, required: number): string {
  return done > required && required > 0
    ? `${done} 个知识点（达标线 ${required}）`
    : `${done}/${required} 个知识点`;
}
