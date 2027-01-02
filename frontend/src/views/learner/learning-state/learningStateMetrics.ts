/**
 * 学习状态页纯计算与指标定义（拆分自 V2LearningState.vue）。
 *
 * 相对量分档口径与后端 services/learning/learning-load-verdict 同源：
 *   acwr = 学习疲劳 ÷ 学习负荷（≤0.85 精力充沛 · 0.85–1.15 最优训练区 · ≥1.15 需要减量 · ≥1.5 疲劳过高）
 */
import { longTermStateBandOf } from '@/utils/learnerMetrics';

export type MetricKey = 'lsb' | 'lss' | 'ktl' | 'lf';

export const LOAD_ACWR = { high: 1.5, medium: 1.15, recovered: 0.85, minKtl: 2.5 } as const;

export function acwrOf(ktl?: number | null, lf?: number | null): number | null {
  if (typeof ktl !== 'number' || typeof lf !== 'number') return null;
  if (!Number.isFinite(ktl) || !Number.isFinite(lf)) return null;
  return ktl >= LOAD_ACWR.minKtl ? lf / ktl : null;
}

export interface StateBand {
  key: 'fresh' | 'optimal' | 'draining' | 'overloaded' | 'pending';
  tone: 'green' | 'blue' | 'amber' | 'red';
  color: string;
  /** KPI 小签（≤4 字，窄屏两列不折行） */
  kpiNote: string;
  zone: { cls: 'fresh' | 'optimal' | 'risk'; label: string };
  verdict: string;
}

export interface Zone {
  cls: 'fresh' | 'optimal' | 'risk';
  label: string;
}

export interface TrendPoint {
  date: string;
  label: string;
  ktl: number | null;   // 长期学习负荷
  lf: number | null;    // 疲劳
  lsb: number | null;   // 整体状态 = KTL − LF
  mature?: boolean;     // 该日 PMC 基座是否成熟（未成熟时不做疲劳分区）
  minutes: number;      // 当日时长（仅展示背景柱，不参与状态计算）
  zone: Zone | null;
  x: number;
  ky: number | null;
  ly: number | null;
  sy: number | null;
  bx: number;
  by: number;
  bh: number;
}

export function stateBandOf(ktl?: number | null, lf?: number | null, mature?: boolean): StateBand {
  const acwr = acwrOf(ktl, lf);
  if (mature === false || acwr === null) {
    return {
      key: 'pending', tone: 'blue', color: 'var(--blue-deep)', kpiNote: '暂不定档',
      zone: { cls: 'optimal', label: '积累中' },
      verdict: '学习负荷还在积累，按既定节奏学习即可。'
    };
  }
  if (acwr >= LOAD_ACWR.high) {
    return {
      key: 'overloaded', tone: 'red', color: 'var(--red-ink)', kpiNote: '疲劳过高',
      zone: { cls: 'risk', label: '疲劳过高' },
      verdict: '疲劳已明显高于近期水平：今天优先休息，或只做轻量复习，等疲劳降下来再加量。'
    };
  }
  if (acwr >= LOAD_ACWR.medium) {
    return {
      key: 'draining', tone: 'amber', color: 'var(--amber-ink)', kpiNote: '需要减量',
      zone: { cls: 'risk', label: '需要减量' },
      verdict: '疲劳略高于近期负荷：今天可以照常学习，但把新内容减量、多做巩固。'
    };
  }
  if (acwr <= LOAD_ACWR.recovered) {
    // HOME-04/10（2027-01-01）：统一用「精力充沛」；长期负荷偏高时补一句减量提醒，
    // 避免「整体状态精力充沛」与「学习负荷长期偏高」同屏却各说各话。
    const loadCaveat = typeof ktl === 'number' && ktl >= 70
      ? '；长期学习负荷积累较多，可照常推进，但注意控制单日增量、保证休息'
      : '';
    return {
      key: 'fresh', tone: 'green', color: 'var(--green-ink)', kpiNote: '精力充沛',
      zone: { cls: 'fresh', label: '精力充沛' },
      verdict: `整体状态精力充沛，适合按计划推进新内容${loadCaveat}。`
    };
  }
  return {
    key: 'optimal', tone: 'blue', color: 'var(--blue-deep)', kpiNote: '最优训练区',
    zone: { cls: 'optimal', label: '最优训练区' },
    verdict: '整体状态在最优训练区（整体状态 0 分是负荷与疲劳平衡，不是低分），适合常规学习。'
  };
}

/** 指标读数口径：统一一位小数（此前 18.38 / 26.06 两位小数是虚假精度） */
export function fmtMetric(v: unknown): string {
  if (typeof v !== 'number' || !Number.isFinite(v)) return '—';
  const rounded = Math.round(v * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

export const metricOptions: Array<{ key: MetricKey; label: string }> = [
  { key: 'lsb', label: '整体状态' },
  { key: 'lss', label: '学习压力' },
  { key: 'ktl', label: '学习负荷' },
  { key: 'lf', label: '学习疲劳' }
];

export function toneOf(
  key: MetricKey,
  v: number | null | undefined,
  mature?: boolean,
  ktl?: number | null,
  lf?: number | null
): { tone: string; color: string; note: string } {
  if (v === null || v === undefined || Number.isNaN(v)) return { tone: 'blue', color: 'var(--muted)', note: '积累中' };
  if (key === 'lsb') {
    if (mature === false) return { tone: 'blue', color: 'var(--blue-deep)', note: '暂不定档' };
    if (typeof lf === 'number' && lf > 85) return { tone: 'red', color: 'var(--red-ink)', note: '疲劳过高' };
    if (typeof lf === 'number' && lf > 60) return { tone: 'amber', color: 'var(--amber-ink)', note: '疲劳累积' };
    const band = stateBandOf(ktl, lf, mature);
    if (!band) return { tone: 'blue', color: 'var(--blue-deep)', note: '暂不定档' };
    return { tone: band.tone, color: band.color, note: band.kpiNote };
  }
  if (key === 'ktl') {
    if (mature === false || !v) return { tone: 'blue', color: 'var(--blue-deep)', note: '积累中' };
    if (v >= 70) return { tone: 'amber', color: 'var(--amber-ink)', note: '长期偏高' };
    if (v <= 40) return { tone: 'green', color: 'var(--green-ink)', note: '较低' };
    return { tone: 'blue', color: 'var(--blue-deep)', note: '适中' };
  }
  if (key === 'lss') {
    if (v <= 50) return { tone: 'green', color: 'var(--green-ink)', note: '适中' };
    if (v <= 75) return { tone: 'amber', color: 'var(--amber-ink)', note: '偏高' };
    return { tone: 'red', color: 'var(--red-ink)', note: '过高' };
  }
  if (v <= 40) return { tone: 'green', color: 'var(--green-ink)', note: '较低' };
  if (v <= 60) return { tone: 'blue', color: 'var(--blue-deep)', note: '适中' };
  if (v <= 85) return { tone: 'amber', color: 'var(--amber-ink)', note: '偏高' };
  return { tone: 'red', color: 'var(--red-ink)', note: '过高' };
}

export const METRIC_TIPS: Record<MetricKey, string> = {
  lsb: '整体状态看的是近期疲劳相对长期负荷的表现，分为精力充沛、最优训练区、需要减量三档；0 分代表两者平衡、不是低分。它和「学习负荷」不是加减关系，所以「100 分精力充沛」与「学习负荷长期偏高」可以同时成立：前者看近期恢复，后者看长期积累',
  lss: '近期学习安排带来的压力；分数越高，说明近期安排越紧；只展示当前读数，趋势图未画入',
  ktl: '长期学习负荷的累积，越高说明长期积累越多、变化平缓；「长期偏高」不等于今天必须减量，是否减量要结合近期疲劳判断',
  lf: '近期学习累积的疲劳；分数越高，说明越需要休息'
};

/** 指标 → 图例圆点色（与折线/虚线同源） */
export const DOT_CLS: Record<string, string> = {
  lsb: 'ff-dot--lsb',
  ktl: 'ff-dot--fitness',
  lf: 'ff-dot--fatigue',
  lss: 'ff-dot--plain'
};

export const dotClsOf = (key: string) => DOT_CLS[key] ?? 'ff-dot--plain';

/** 单日分区：与指标卡/结论行同一判据（绝对疲劳安全阀 + 相对量 acwr）。 */
export function zoneOfDay(ktl: number | null, lf: number | null, lsb: number | null, mature?: boolean): Zone | null {
  if (lsb === null) return null;
  const band = longTermStateBandOf(ktl, lf, mature);
  const cls: Zone['cls'] = band.key === 'fresh'
    ? 'fresh'
    : band.key === 'overloaded' || band.key === 'draining'
      ? 'risk'
      : 'optimal';
  return { cls, label: band.level };
}

export const ADVISORY_ICONS = {
  bulb: '<svg viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" d="M9 21a1 1 0 0 0 1 1h4a1 1 0 0 0 1-1v-1H9v1zm3-19a7 7 0 0 0-4 12.74c.6.52 1 1.31 1 2.26v1h6v-1c0-.95.4-1.74 1-2.26A7 7 0 0 0 12 2z"/></svg>',
  warn: '<svg viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" d="M12 2 1 21h22L12 2zm0 6 7 12H5l7-12zm-1 4v3h2v-3h-2zm0 4v2h2v-2h-2z"/></svg>',
  play: '<svg viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" d="M8 5v14l11-7z"/></svg>',
  layers: '<svg viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" d="m12 2 10 5-10 5L2 7l10-5zm0 7.6L18.9 7 12 4.4 5.1 7 12 9.6zM2 12l10 5 10-5v2l-10 5L2 14v-2zm0 5 10 5 10-5v2l-10 5L2 19v-2z" opacity=".9"/></svg>',
  plus: '<svg viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" d="M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6V5z"/></svg>',
  medal2: '<svg viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" d="M12 2a7 7 0 0 0-4 12.74V22l4-2 4 2v-7.26A7 7 0 0 0 12 2z"/></svg>',
  home: '<svg viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" d="m12 3 9 8h-3v9h-4v-6h-4v6H6v-9H3l9-8z"/></svg>',
} as const;
