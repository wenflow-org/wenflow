/**
 * 二维坐标图（cartesian-plot）。
 */
import type { RenderedFigure } from './shared'
import { T, uid, est, wrap, text, titleBlock, arrow } from './shared'

/* ---------------- 二维坐标图 ---------------- */

/** 文字白描边（paint-order）：标签压在曲线/虚线上时仍可读，比挪位置确定。 */
const halo = (surface: string) => `paint-order="stroke" stroke="${surface}" stroke-width="3" stroke-linejoin="round"`;

const CURVE_SAMPLES = 48;

function fmtNum(v: number): string {
  if (!Number.isFinite(v)) return '';
  const r = Math.round(v * 1000) / 1000;
  return String(Number.isInteger(r) ? r : r.toFixed(2).replace(/\.?0+$/, ''));
}

/**
 * cartesian-plot：真正的二维坐标图（2026-10-23）。
 *
 * 学生要看的是「两条曲线在同一时刻处在同一高度」这种**只有空间能表达**的关系——
 * 横轴 x、纵轴 y、曲线、等时刻辅助线。模型只给轴域、表达式/数据点、辅助线与箭头，
 * 采样与排版全部由这里确定性完成（同一份 spec 永远画出同一张图）。
 */
type Pt = [number, number];
type FigAxis = { min?: number; max?: number; label?: unknown; ticks?: number[] };
type FigSeries = {
  name?: string;
  tone: string;
  axis?: string;
  form?: string;
  a?: number;
  b?: number;
  c?: number;
  k?: number;
  points?: Pt[];
  dots?: boolean;
  dotPoints?: Pt[];
};
type FigGuide = { axis?: string; at?: number; label?: unknown };
type FigBand = { from?: number; to?: number; tone: string; label?: unknown };
type FigArea = {
  series: string;
  series2?: string;
  from?: number;
  to?: number;
  tone: string;
  label?: unknown;
  baseline?: number;
};
type FigVector = { at: Pt; dx?: number; dy?: number; label?: unknown };
type FigMark = { at: Pt; tone: string; label?: unknown };

export type CartesianSpec = {
  title?: string;
  x: FigAxis;
  y: FigAxis;
  y2: FigAxis;
  series?: FigSeries[];
  guides?: FigGuide[];
  bands?: FigBand[];
  areas?: FigArea[];
  vectors?: FigVector[];
  marks?: FigMark[];
};

export function renderCartesianPlot({ title, x, y, y2, series = [], guides = [], bands = [], areas = [], vectors = [], marks = [] }: CartesianSpec): RenderedFigure | null {
  if (!x || !y || !(Number(x.max) > Number(x.min)) || !(Number(y.max) > Number(y.min))) {
    if (process.env.FIG_DEBUG) console.error('[cartesian] 轴域缺失');
    return null;
  }
  if (!Array.isArray(series) || !series.length) {
    if (process.env.FIG_DEBUG) console.error('[cartesian] 无系列');
    return null;
  }

  const TONE: Record<string, string> = { accent: T.accent, ok: T.ok, warn: T.warn, neutral: T.muted };
  // V7（外盲评：y 轴标题被截成「降水 /10…」）：左侧让位给轴标题，按实际文字宽度给
  const padL = Math.max(62, Math.ceil(est(y.label ?? '', T.fontMicro)) + 44);
  // V6 双轴（外盲评：气温降水同轴把气温压进 1/6 高度）：y2 有效且存在右轴系列时才启用
  const hasRight = Array.isArray(series) && series.some((sv) => sv?.axis === 'right');
  const y2ok = !!y2 && Number(y2.max) > Number(y2.min) && hasRight;
  const rightAxisW = y2ok ? 34 + (y2.label ? 12 : 0) : 0;
  // 右侧留出辅助线标签栏（写在画布外侧，绝不压在数据上）；宽度按最长标签动态给
  const padR = Math.max(
    24,
    Math.min(
      130,
      14 + Math.max(0, ...(Array.isArray(guides) ? guides.map((g) => (g.label ? est(g.label, T.fontMicro) : 0)) : [])),
    ),
  ) + rightAxisW;
  const padB = 44;
  const titleH = title ? T.fontTitle + 18 : 0;
  const plotW = 560;
  const plotH = 250;
  const w = padL + plotW + padR;
  // 图例按宽度换行：条目多时（曲线 + 频闪点）一行放不下，不能压到绘图区上
  const legendRowH = 17;
  const legendRows = (() => {
    if (series.length <= 1) return 0;
    let rows = 1;
    let used = 0;
    for (const s of series) {
      const need = 13 + est(s.name, T.fontSmall) + 18;
      if (used + need > plotW) {
        rows += 1;
        used = 0;
      }
      used += need;
    }
    return rows;
  })();
  const legendH = legendRows * legendRowH;
  const legendY = titleH + 12;
  const top = titleH + legendH + 20;
  const axisY = top + plotH;
  const h = axisY + padB;

  const x0 = Number(x.min);
  const x1 = Number(x.max);
  const y0 = Number(y.min);
  const y1 = Number(y.max);
  const px = (v: number) => padL + ((v - x0) / (x1 - x0)) * plotW;
  const py = (v: number) => axisY - ((v - y0) / (y1 - y0)) * plotH;

  const parts: string[] = [...titleBlock(title, 16)];

  // 图例：颜色与曲线一一对应；单系列不占版面（标题已说明）
  if (series.length > 1) {
    let lx = padL;
    let ly = legendY;
    series.forEach((s) => {
      const need = 13 + est(s.name, T.fontSmall) + 18;
      if (lx + need > padL + plotW) {
        lx = padL;
        ly += legendRowH;
      }
      const tone = TONE[s.tone] || T.accent;
      parts.push(`<circle cx="${lx + 4}" cy="${ly - 4}" r="4" fill="${tone}"/>`);
      parts.push(text(lx + 13, ly, s.axis === 'right' ? `${s.name}（右轴）` : s.name, 't-small', 'start'));
      lx += need;
    });
  }

  // 刻度网格（只画模型给了的刻度，缺省不脑补，避免把等距当结论）
  const xTicks: number[] = Array.isArray(x.ticks) ? x.ticks : [];
  const yTicks: number[] = Array.isArray(y.ticks) ? y.ticks : [];
  let lastXLabel = Number.NEGATIVE_INFINITY;
  for (const t of xTicks) {
    const gx = px(Number(t));
    parts.push(`<line x1="${gx}" y1="${top}" x2="${gx}" y2="${axisY}" stroke="${T.line}" stroke-width="0.8" opacity="0.55"/>`);
    if (gx - lastXLabel < 34) continue;
    lastXLabel = gx;
    parts.push(text(gx, axisY + 16, fmtNum(Number(t)), 't-tiny', 'middle'));
  }
  // 刻度太密时不印数字（只留网格线）：0.6 / 0.75 / 0.8 挤在一处会压字
  let lastYLabel = Number.NEGATIVE_INFINITY;
  for (const t of yTicks) {
    const gy = py(Number(t));
    parts.push(`<line x1="${padL}" y1="${gy}" x2="${padL + plotW}" y2="${gy}" stroke="${T.line}" stroke-width="0.8" opacity="0.55"/>`);
    if (Math.abs(gy - lastYLabel) < 15) continue;
    lastYLabel = gy;
    parts.push(text(padL - 8, gy + 3.5, fmtNum(Number(t)), 't-tiny', 'end'));
  }

  // 右轴（V6 双轴）：刻度标签靠右画，与左轴互不干扰
  if (y2ok) {
    const ry0 = Number(y2.min);
    const ry1 = Number(y2.max);
    const py2 = (v: number) => axisY - ((v - ry0) / (ry1 - ry0)) * plotH;
    const rTicks: number[] = Array.isArray(y2.ticks) ? y2.ticks : [];
    parts.push(`<line x1="${padL + plotW}" y1="${top}" x2="${padL + plotW}" y2="${axisY}" stroke="${T.lineStrong}" stroke-width="1.5"/>`);
    let lastRLabel = Number.NEGATIVE_INFINITY;
    for (const t of rTicks) {
      const gy = py2(Number(t));
      if (Math.abs(gy - lastRLabel) < 15) continue;
      lastRLabel = gy;
      parts.push(text(padL + plotW + 6, gy + 3.5, fmtNum(Number(t)), 't-tiny', 'start'));
    }
    if (y2.label) parts.push(text(padL + plotW + 20, top + 8, String(y2.label), 't-tiny', 'start', `fill="${T.muted}"`));
  }

  // 坐标轴
  parts.push(`<line x1="${padL}" y1="${top}" x2="${padL}" y2="${axisY}" stroke="${T.lineStrong}" stroke-width="1.5"/>`);
  parts.push(`<line x1="${padL}" y1="${axisY}" x2="${padL + plotW}" y2="${axisY}" stroke="${T.lineStrong}" stroke-width="1.5"/>`);
  if (x.label) parts.push(text(padL + plotW, axisY + 32, x.label, 't-tiny', 'end'));
  if (y.label) parts.push(text(padL - 46, top - 6, y.label, 't-tiny', 'start'));

  // 裁剪区：曲线越界不画到画布外（不靠猜域，直接裁）
  const clipId = `tfx-clip-${uid}`;
  parts.push(`<defs><clipPath id="${clipId}"><rect x="${padL}" y="${top}" width="${plotW}" height="${plotH}"/></clipPath></defs>`);

  const drawSeries = (s: FigSeries): string[] => {
    const tone = TONE[s.tone] || T.accent;
    const out: string[] = [];
    // 右轴系列用右轴的域与映射；左轴系列不变
    const useRight = !!y2ok && s.axis === 'right';
    const yDomain = useRight ? { min: Number(y2.min), max: Number(y2.max) } : { min: y0, max: y1 };
    const toY = useRight
      ? (v: number) => axisY - ((v - Number(y2.min)) / (Number(y2.max) - Number(y2.min))) * plotH
      : (v: number) => py(v);
    let pts: Array<[number, number]> = [];
    if (s.form === 'parabola') {
      const a = Number(s.a);
      const b = Number(s.b);
      const c = Number(s.c);
      for (let i = 0; i <= CURVE_SAMPLES; i += 1) {
        const vx = x0 + ((x1 - x0) * i) / CURVE_SAMPLES;
        pts.push([vx, a * vx * vx + b * vx + c]);
      }
    } else if (s.form === 'linear') {
      const k = Number(s.k);
      const b = Number(s.b);
      pts = [
        [x0, k * x0 + b],
        [x1, k * x1 + b],
      ];
    } else {
      pts = (Array.isArray(s.points) ? s.points : []).map((p) => [Number(p[0]), Number(p[1])]);
    }
    if (!pts.length) return out;
    // 只画落在轴域里的点：曲线冲出轴域时断成多段，不把坐标画到画布外
    const inRange = (v: number, lo: number, hi: number) => v >= lo - 1e-9 && v <= hi + 1e-9;
    const visible = pts.filter(([vx, vy]) => inRange(vx, x0, x1) && inRange(vy, y0, y1));
    if (s.form === 'scatter') {
      for (const [vx, vy] of visible) out.push(`<circle cx="${px(vx)}" cy="${py(vy)}" r="4" fill="${tone}"/>`);
      return out;
    }
    // V3 改造（外盲评 V1/V2 各点名一次：气温降水图缺柱）——柱状系列：每点一根从轴底
    // 到 y 值的柱，宽度按点距自适应（两根柱不重叠），tone 淡色填充 + 描边
    if (s.form === 'bars') {
      const nB = visible.length;
      const slot = nB > 1 ? Math.min(...visible.slice(1).map(([vx], i) => px(vx) - px(visible[i][0]))) : plotW / 4;
      const bw = Math.max(8, Math.min(slot * 0.62, 46));
      const baseY = py(Math.max(y0, Math.min(0, y1)));
      for (const [vx, vy] of visible) {
        const cx = px(vx);
        const by = py(vy);
        const h = Math.max(2, baseY - by);
        out.push('<rect x="' + (cx - bw / 2).toFixed(1) + '" y="' + by.toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + h.toFixed(1) + '" fill="' + tone + '" fill-opacity="0.32" stroke="' + tone + '" stroke-width="1.4"/>');
      }
      return out;
    }
    // 连续可见点切成段（中间越界就断开，避免一条直线横穿画布）
    const segments: Array<Array<[number, number]>> = [];
    let run: Array<[number, number]> = [];
    for (const p of pts) {
      if (inRange(p[0], x0, x1) && inRange(p[1], yDomain.min, yDomain.max)) run.push(p);
      else {
        if (run.length > 1) segments.push(run);
        run = [];
      }
    }
    if (run.length > 1) segments.push(run);
    for (const seg of segments) {
      const d = seg.map(([vx, vy], i) => `${i === 0 ? 'M' : 'L'}${px(vx).toFixed(1)} ${toY(vy).toFixed(1)}`).join(' ');
      out.push(`<path d="${d}" fill="none" stroke="${tone}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>`);
    }
    // 频闪点：等时刻采样点用实心点标出来——「每一拍都在同一高度」靠点对齐才看得见
    if (s.dots) {
      for (const [vx, vy] of visible) {
        out.push(`<circle cx="${px(vx)}" cy="${toY(vy)}" r="3.6" fill="${tone}" stroke="${T.surface}" stroke-width="1.2"/>`);
      }
    }
    // 频闪点属于同一条曲线：同色实心点，不另立图例
    if (Array.isArray(s.dotPoints)) {
      for (const raw of s.dotPoints) {
        const vx = Number(raw[0]);
        const vy = Number(raw[1]);
        if (!Number.isFinite(vx) || !Number.isFinite(vy)) continue;
        if (vx < x0 || vx > x1 || vy < yDomain.min || vy > yDomain.max) continue;
        out.push(`<circle cx="${px(vx)}" cy="${toY(vy)}" r="3.8" fill="${tone}" stroke="${T.surface}" stroke-width="1.2"/>`);
      }
    }
    return out;
  };

  // 面积先画（垫在曲线下面）：v-t 图里的位移、曲线围出的剩余，本身就是答案
  // 在 [lo, hi] 区间内按曲线取样：表达式类曲线两端各取一次/均匀取点，
  // 不能用「整段定义域的两个端点再筛」——轴域比面积区间宽时会被筛成一个点（2026-10-23 实拍：面积没画出来）
  const sampleCurveInRange = (s: FigSeries | undefined, lo: number, hi: number): Array<[number, number]> => {
    if (!s) return [];
    const a0 = Math.max(lo, x0);
    const a1 = Math.min(hi, x1);
    if (!(a1 > a0)) return [];
    if (s.form === 'parabola') {
      const a = Number(s.a);
      const b = Number(s.b);
      const c = Number(s.c);
      const n = 24;
      return Array.from({ length: n + 1 }, (_, i) => {
        const vx = a0 + ((a1 - a0) * i) / n;
        return [vx, a * vx * vx + b * vx + c];
      });
    }
    if (s.form === 'linear') {
      const k = Number(s.k);
      const b = Number(s.b);
      return [[a0, k * a0 + b], [a1, k * a1 + b]];
    }
    return (Array.isArray(s.points) ? s.points : [])
      .map((p): Pt => [Number(p[0]), Number(p[1])])
      .filter(([vx]: [number, number]) => vx >= a0 - 1e-9 && vx <= a1 + 1e-9);
  };
  const curveOf = (name: string) => series.find((s) => s.name === name) || series[0];

  parts.push(`<g clip-path="url(#${clipId})">`);
  // xBand：纵向高亮带垫在最底层——「看这一段」用色块说话，不靠文字标签硬指
  for (const band of Array.isArray(bands) ? bands : []) {
    const bx1 = px(Number(band.from));
    const bx2 = px(Number(band.to));
    const tone = TONE[band.tone] || T.accent;
    parts.push(`<rect x="${Math.min(bx1, bx2).toFixed(1)}" y="${top}" width="${Math.abs(bx2 - bx1).toFixed(1)}" height="${plotH}" fill="${tone}" fill-opacity="0.10"/>`);
    parts.push(`<line x1="${Math.min(bx1, bx2).toFixed(1)}" y1="${top}" x2="${Math.min(bx1, bx2).toFixed(1)}" y2="${axisY}" stroke="${tone}" stroke-width="1" stroke-dasharray="4 4" opacity="0.7"/>`);
    parts.push(`<line x1="${Math.max(bx1, bx2).toFixed(1)}" y1="${top}" x2="${Math.max(bx1, bx2).toFixed(1)}" y2="${axisY}" stroke="${tone}" stroke-width="1" stroke-dasharray="4 4" opacity="0.7"/>`);
    if (band.label) {
      const bw = est(band.label, T.fontMicro);
      const lx = Math.min(Math.max((bx1 + bx2) / 2, padL + bw / 2 + 2), padL + plotW - bw / 2 - 2);
      parts.push(text(lx, top + 12, band.label, 't-tiny', 'middle', `fill="${tone}"`));
    }
  }
  for (const area of Array.isArray(areas) ? areas : []) {
    const curve = curveOf(area.series);
    const pts = sampleCurveInRange(curve, Number(area.from), Number(area.to));
    if (pts.length < 2) continue;
    const tone = TONE[area.tone] || T.accent;
    const labelAt = (topPts: Array<[number, number]>, botY: number) => {
      if (!area.label) return;
      // 标签放在面积的几何中心（按区间中点取曲线高度，再取与基线的中点）
      const midX = (Number(area.from) + Number(area.to)) / 2;
      let curveY = topPts[0][1];
      for (let i = 1; i < topPts.length; i += 1) {
        const [x1p, y1p] = topPts[i];
        const [x0p, y0p] = topPts[i - 1];
        if (midX >= x0p && midX <= x1p) {
          const t = x1p === x0p ? 0 : (midX - x0p) / (x1p - x0p);
          curveY = y0p + (y1p - y0p) * t;
          break;
        }
      }
      const cx = px(midX);
      const cyMid = (py(curveY) + botY) / 2;
      const labelW = est(area.label, T.fontMicro);
      const anchor = cx + labelW / 2 > padL + plotW ? 'end' : 'middle';
      parts.push(text(anchor === 'end' ? cx - 4 : cx, cyMid + 4, area.label, 't-tiny', anchor, `fill="${tone}"`));
    };
    if (area.series2) {
      // 两线夹心：出生率 vs 死亡率的差、供需剩余——「差值」用色块胖瘦直接看
      const curve2 = curveOf(area.series2);
      const pts2 = sampleCurveInRange(curve2, Number(area.from), Number(area.to));
      if (pts2.length < 2) continue;
      const n = Math.max(pts.length, pts2.length);
      const topPath = pts.map(([vx, vy]) => `${px(vx).toFixed(1)} ${py(vy).toFixed(1)}`).join(' L');
      const bottomRev = [...pts2].reverse().map(([vx, vy]) => `${px(vx).toFixed(1)} ${py(vy).toFixed(1)}`).join(' L');
      parts.push(`<path d="M${topPath} L${bottomRev} Z" fill="${tone}" fill-opacity="0.16" stroke="none"/>`);
      const midTop = pts[Math.floor(n / 2)] ?? pts[pts.length - 1];
      const midBot = pts2[Math.floor(n / 2)] ?? pts2[pts2.length - 1];
      labelAt(pts, py((midTop[1] + midBot[1]) / 2));
      continue;
    }
    const baseY = area.baseline != null ? py(Number(area.baseline)) : axisY;
    const top = pts.map(([vx, vy]) => `${px(vx).toFixed(1)} ${py(vy).toFixed(1)}`).join(' L');
    const d = `M${px(pts[0][0]).toFixed(1)} ${baseY} L${top} L${px(pts[pts.length - 1][0]).toFixed(1)} ${baseY} Z`;
    parts.push(`<path d="${d}" fill="${tone}" fill-opacity="0.14" stroke="none"/>`);
    parts.push(`<line x1="${px(pts[0][0]).toFixed(1)}" y1="${baseY}" x2="${px(pts[0][0]).toFixed(1)}" y2="${py(pts[0][1]).toFixed(1)}" stroke="${tone}" stroke-width="1" stroke-dasharray="3 3" opacity="0.7"/>`);
    parts.push(`<line x1="${px(pts[pts.length - 1][0]).toFixed(1)}" y1="${baseY}" x2="${px(pts[pts.length - 1][0]).toFixed(1)}" y2="${py(pts[pts.length - 1][1]).toFixed(1)}" stroke="${tone}" stroke-width="1" stroke-dasharray="3 3" opacity="0.7"/>`);
    labelAt(pts, baseY);
  }
  for (const s of series) parts.push(...drawSeries(s));
  parts.push('</g>');

  // 等时刻辅助线：横向虚线 + 右侧时刻标签（就是「同一时刻两球同高」的证据）。
  // 若同一高度已经有带标签的落点标注，虚线不再重复印字（两个标签贴在一起会压字）。
  const markLabelYs = (Array.isArray(marks) ? marks : [])
    .filter((m) => m?.label)
    .map((m) => py(Number(m.at[1])));
  for (const g of guides) {
    if (g.axis === 'y') {
      const gy = py(Number(g.at));
      parts.push(`<line x1="${padL}" y1="${gy}" x2="${padL + plotW}" y2="${gy}" stroke="${T.muted}" stroke-width="1" stroke-dasharray="5 4" opacity="0.75"/>`);
      const duplicated = markLabelYs.some((my) => Math.abs(my - gy) < 8);
      if (g.label && !duplicated) parts.push(text(padL + plotW + 6, gy + 3.5, g.label, 't-tiny', 'start', halo(T.surface)));
    } else {
      const gx = px(Number(g.at));
      parts.push(`<line x1="${gx}" y1="${top}" x2="${gx}" y2="${axisY}" stroke="${T.muted}" stroke-width="1" stroke-dasharray="5 4" opacity="0.75"/>`);
      if (g.label) parts.push(text(gx + 3, top + 11, g.label, 't-tiny', 'start', halo(T.surface)));
    }
  }

  // 点上的矢量箭头：初速度、落地速度这类分量，箭头长度即大小
  const vectorLabelY: number[] = [];
  for (const v of vectors) {
    const [vx, vy] = v.at;
    const tx = px(vx + Number(v.dx));
    const ty = py(vy + Number(v.dy));
    parts.push(arrow(px(vx), py(vy), tx, ty, { color: T.lineStrong, sw: 1.8 }));
    if (v.label) {
      // 同一处起笔的多个箭头（两个初速度）标签会叠在一起：挨得太近就往下让一行
      let ly = ty - 5;
      while (vectorLabelY.some((prev) => Math.abs(prev - ly) < 12)) ly += 14;
      vectorLabelY.push(ly);
      parts.push(text(tx + 4, ly, v.label, 't-tiny', 'start', halo(T.surface)));
    }
  }

  // 关键点标注（落点等）：实心点 + 标签。
  // 点在轴上时标签要抬到点上方——贴轴下方会与刻度数字打架（2026-10-23 首张样例实拍）。
  for (const m of marks) {
    const [mx, my] = m.at;
    const tone = TONE[m.tone] || T.ink;
    const cx = px(mx);
    const cy = py(my);
    parts.push(`<circle cx="${cx}" cy="${cy}" r="4.2" fill="${tone}" stroke="${T.surface}" stroke-width="1.4"/>`);
    const labelW = est(m.label, T.fontMicro);
    const anchor = cx + 8 + labelW <= padL + plotW ? 'start' : 'end';
    const lx = anchor === 'start' ? cx + 8 : cx - 8;
    const nearAxis = cy > axisY - 26;
    parts.push(text(lx, nearAxis ? cy - 9 : cy + 16, m.label, 't-tiny', anchor, `${halo(T.surface)} fill="${tone}"`));
  }

  return { svg: wrap(parts.join('\n'), w, h), width: w, height: h };
}
