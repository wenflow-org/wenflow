/**
 * 知识点面板域（V2LearningPage.vue 拆分）：状态判定纯函数 + 面板汇总 computeds
 */
import { computed, type Ref } from 'vue';

export interface KnowledgePointLike {
  id?: string | null;
  kcId?: string | null;
  name?: string | null;
  status?: string | null;
  progress?: number | string | null;
}

export function isMastered(kp: KnowledgePointLike) {
  return ['mastered', 'completed', 'done'].includes(String(kp.status || '').toLowerCase());
}
function isCurrent(kp: KnowledgePointLike) {
  return ['learning', 'in_progress', 'current', 'teaching'].includes(String(kp.status || '').toLowerCase());
}
/** 单点完成度 0-100：已掌握算满；否则取 progress（夹取到 0-100） */
function kpProgressPct(kp: KnowledgePointLike) {
  if (isMastered(kp)) return 100;
  const raw = Number(kp.progress);
  if (Number.isFinite(raw)) return Math.max(0, Math.min(100, Math.round(raw)));
  return 0;
}
export function kpCls(kp: KnowledgePointLike) {
  return { 'kp__item--done': isMastered(kp), 'kp__item--current': isCurrent(kp) };
}
export function kpStatusText(kp: KnowledgePointLike) {
  if (isMastered(kp)) return '已掌握';
  const pct = kpProgressPct(kp);
  if (isCurrent(kp)) return pct > 0 ? `学习中 · ${pct}%` : '学习中';
  return pct > 0 ? `进行中 · ${pct}%` : '待学习';
}

export function useKnowledgePanel(knowledgePoints: Ref<Array<KnowledgePointLike>>) {
  const masteredCount = computed(() => knowledgePoints.value.filter(isMastered).length);
  /** 进行中（未掌握且已有进度）的点数 */
  const inProgressCount = computed(
    () => knowledgePoints.value.filter((kp) => !isMastered(kp) && kpProgressPct(kp) > 0).length
  );
  /** 加权完成度：按各点 progress 求均值（不再只数 mastered，避免 80-90% 显示成 0%） */
  const weightedProgressPct = computed(() => {
    const list = knowledgePoints.value;
    if (!list.length) return 0;
    return Math.round(list.reduce((sum, kp) => sum + kpProgressPct(kp), 0) / list.length);
  });
  return { masteredCount, inProgressCount, weightedProgressPct };
}

function normalizeMasteryKey(value: unknown): string {
  return String(value ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

export interface MasteryCountOptions {
  /** 契约最终承认的独立证据点名（lessonReport.independentKcs；调用方仅在 met=true 时传入） */
  independentKcs?: readonly string[] | null;
  /** 结算 wrapup.progress 已确认掌握的点名（newlyMastered + unchangedMastered） */
  masteredNames?: readonly string[] | null;
}

/**
 * 掌握数唯一口径（2026-12-22 R19 掌握数打架）：
 * 课内要点条（displayMasteredCount）、完成弹窗、学习反馈页（CompletionCard）共用本函数。
 *
 * 归并三类同源事实（只做展示对账，不改任何评分/晋升阈值）：
 *  1. 平台知识看板 status 为 mastered/completed/done 的点；
 *  2. 契约最终承认的独立证据点名（lessonReport.independentKcs，调用方仅在 met=true 时传入）；
 *  3. 结算 wrapup.progress 已确认掌握的点名（兼容看板未及时回写/旧数据）。
 */
export function countMasteredKnowledgePoints(
  knowledgePoints: ReadonlyArray<KnowledgePointLike> | null | undefined,
  opts: MasteryCountOptions = {},
): number {
  const list = Array.isArray(knowledgePoints) ? knowledgePoints.filter((kp) => !!kp) : [];
  if (!list.length) return 0;
  const independent = new Set((opts.independentKcs || []).map(normalizeMasteryKey).filter(Boolean));
  const named = new Set((opts.masteredNames || []).map(normalizeMasteryKey).filter(Boolean));
  let count = 0;
  for (const kp of list) {
    const name = normalizeMasteryKey(kp.name);
    const id = normalizeMasteryKey(kp.id ?? kp.kcId);
    if (isMastered(kp) || (name && independent.has(name)) || (id && independent.has(id)) || (name && named.has(name))) {
      count += 1;
    }
  }
  return Math.min(list.length, count);
}

/**
 * 结算成功后把 wrapup.progress 已确认掌握的点同步进本地知识看板（只升不降、只影响展示）。
 * 返回新数组（不改入参）；没有命中时返回原数组的浅拷贝。
 */
export function applyMasteredNamesToKnowledgePoints<T extends KnowledgePointLike>(
  knowledgePoints: readonly T[] | null | undefined,
  masteredNames: readonly string[] | null | undefined,
): T[] {
  const list = Array.isArray(knowledgePoints) ? [...knowledgePoints] : [];
  const names = new Set((masteredNames || []).map(normalizeMasteryKey).filter(Boolean));
  if (!list.length || !names.size) return list;
  return list.map((kp) => {
    if (!kp || isMastered(kp)) return kp;
    if (!names.has(normalizeMasteryKey(kp.name))) return kp;
    return { ...kp, status: 'mastered', progress: Math.max(Number(kp.progress) || 0, 100) };
  });
}
