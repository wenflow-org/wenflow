import type { TeachingFigure } from './types';
import {
  BOARD_KEYS,
  SPEC,
  normalizeDash,
  normalizeFocus,
  normalizeHex,
  normalizeSide,
  normalizeTone,
  toBoundedInt,
  toFigureLabel,
  toFigureText,
  toFiniteNumber,
  toStringList,
  toStringListFixed,
} from './figure-normalizer.primitives';

/**
 * cartesian-plot：连续坐标系。
 * 为什么必须补这个图型：平抛课被画成 5 张文字表格、光合曲线被画成网格——
 * 因为渲染器里没有「横轴 x、纵轴 y、曲线、等时刻辅助线」这套东西，模型只能把公式塞进格子。
 * 这里不追求通用绘图库，只收课堂上真正需要的四样：曲线（折线/抛物线/一次函数/散点）、
 * 等值辅助线、点上的矢量箭头、落点标注。
 *
 * 约束（与其它图型一致：宁缺毋滥）：
 * - 轴必须有确定区间（min<max）；刻度由代码生成，模型只给「希望在哪里标」，越界即丢；
 * - 系列最多 3 条、每条最多 1 个表达式或 40 个点——课堂图不是数据面板；
 * - 表达式用 a/b/c（抛物线 y=ax²+bx+c）或 k/b（一次函数）承载，由渲染器按轴域采样，
 *   模型不必（也不许）自己列几十个点，否则它就会开始编数。
 */
export function normalizeCartesianPlotSpec(raw: Record<string, unknown>): Record<string, unknown> | null {
  const axisOf = (value: unknown, labelMax: number) => {
    if (!value || typeof value !== 'object') return null;
    const axis = value as Record<string, unknown>;
    const min = toFiniteNumber(axis.min);
    const max = toFiniteNumber(axis.max);
    if (min === null || max === null || !(max > min)) return null;
    const label = toFigureText(axis.label, labelMax);
    const ticksRaw = Array.isArray(axis.ticks) ? axis.ticks : [];
    const ticks = ticksRaw
      .map((t) => toFiniteNumber(t))
      .filter((t): t is number => t !== null && t >= min && t <= max)
      .filter((t, i, arr) => arr.indexOf(t) === i)
      .sort((a, b) => a - b)
      .slice(0, 8);
    return { min, max, ...(label ? { label } : {}), ...(ticks.length ? { ticks } : {}) };
  };
  const x = axisOf(raw.x, SPEC.labelMax);
  const y = axisOf(raw.y, SPEC.labelMax);
  if (!x || !y) return null;
  // V6 双轴：y2 只在存在 right 轴系列时才生效（孤立 y2 是模型笔误，丢掉）
  const y2 = axisOf(raw.y2, SPEC.labelMax);

  const series: Array<Record<string, unknown>> = [];
  for (const item of Array.isArray(raw.series) ? raw.series : []) {
    if (!item || typeof item !== 'object') continue;
    const s = item as Record<string, unknown>;
    // 系列名是图例，不是几何标签：放宽到 26 字并按 … 截断，而不是整条系列作废。
    // 2026-10-23 广度扫测：滴定曲线的系列名写成了「0.1 mol/L HCl 用 0.1 mol/L NaOH 滴定」(35 字)，
    // 18 字上限把整张图判死，学生什么都没看到。
    const name = toFigureText(s.name, 26);
    if (!name) continue;
    const tone = normalizeTone(s.tone, ['accent', 'ok', 'warn', 'neutral']) || undefined;
    const formRaw = typeof s.form === 'string' ? s.form.trim().toLowerCase() : '';
    // 频闪点先解析：既可能是附加在曲线上的点，也可能是曲线本身的采样点（只有它没 points 时）
    const dotPointsEarly: Array<[number, number]> = [];
    if (Array.isArray(s.dotPoints)) {
      for (const raw of s.dotPoints) {
        if (!Array.isArray(raw) || raw.length < 2) continue;
        const dx = toFiniteNumber(raw[0]);
        const dy = toFiniteNumber(raw[1]);
        if (dx === null || dy === null) continue;
        dotPointsEarly.push([dx, dy]);
        if (dotPointsEarly.length >= 24) break;
      }
    }
    const out: Record<string, unknown> = { name, form: formRaw === 'scatter' ? 'scatter' : formRaw === 'parabola' ? 'parabola' : formRaw === 'linear' ? 'linear' : formRaw === 'bars' ? 'bars' : 'points' };
    if (out.form === 'parabola') {
      const a = toFiniteNumber(s.a);
      const b = toFiniteNumber(s.b);
      const c = toFiniteNumber(s.c);
      if (a === null || b === null || c === null || a === 0) continue;
      out.a = a;
      out.b = b;
      out.c = c;
    } else if (out.form === 'linear') {
      const k = toFiniteNumber(s.k);
      const b = toFiniteNumber(s.b);
      if (k === null || b === null) continue;
      out.k = k;
      out.b = b;
    } else {
      const points: Array<[number, number]> = [];
      for (const p of Array.isArray(s.points) ? s.points : []) {
        if (!Array.isArray(p) || p.length < 2) continue;
        const px = toFiniteNumber(p[0]);
        const py = toFiniteNumber(p[1]);
        if (px === null || py === null) continue;
        points.push([px, py]);
        if (points.length >= 40) break;
      }
      // 只给 dotPoints、没给 points 的曲线：把 dotPoints 当作曲线顶点（并保留为频闪点）。
      // 2026-10-23 广度扫测：滴定曲线把 15 个采样点全写进 dotPoints，模型被整条判死后学生看不到图。
      if (!points.length && dotPointsEarly.length) {
        for (const raw of dotPointsEarly) points.push(raw);
      }
      const minPoints = out.form === 'scatter' || out.form === 'bars' ? 1 : 2;
      if (points.length < minPoints) continue;
      out.points = points;
      if (s.dots === true) out.dots = true;
    }
    // 频闪点：曲线用 form=parabola/linear 表达，等时刻位置另给 dotPoints——
    // 这样「曲线 + 每一拍的点」仍是**同一个系列**（同一颜色、一条图例），
    // 不会让学生以为点和线是两回事（外审 2026-10-23：两条同名系列色几乎一样，分不清）。
    if (Array.isArray(s.dotPoints) && s.dotPoints.length) {
      const dots: Array<[number, number]> = [];
      for (const p of s.dotPoints) {
        if (!Array.isArray(p) || p.length < 2) continue;
        const dx = toFiniteNumber(p[0]);
        const dy = toFiniteNumber(p[1]);
        if (dx === null || dy === null) continue;
        dots.push([dx, dy]);
        if (dots.length >= 24) break;
      }
      if (dots.length) out.dotPoints = dots;
    }
    if (tone) out.tone = tone;
    // 双轴：只有右侧确实有轴（y2 有效）才保留 axis:'right'，否则退回左轴
    if (y2 && (s as Record<string, unknown>).axis === 'right') out.axis = 'right';
    series.push(out);
    if (series.length >= 3) break;
  }
  if (!series.length) return null;

  const guides: Array<Record<string, unknown>> = [];
  for (const item of Array.isArray(raw.guides) ? raw.guides : []) {
    if (!item || typeof item !== 'object') continue;
    const g = item as Record<string, unknown>;
    const axis = g.axis === 'x' ? 'x' : g.axis === 'y' ? 'y' : null;
    const at = toFiniteNumber(g.at);
    const bounds = axis === 'x' ? x : axis === 'y' ? y : null;
    if (!axis || at === null || !bounds || at < bounds.min || at > bounds.max) continue;
    const label = toFigureLabel(g.label, SPEC.subMax);
    guides.push({ axis, at, ...(label ? { label } : {}) });
    if (guides.length >= 6) break;
  }

  const vectors: Array<Record<string, unknown>> = [];
  for (const item of Array.isArray(raw.vectors) ? raw.vectors : []) {
    if (!item || typeof item !== 'object') continue;
    const v = item as Record<string, unknown>;
    const at = Array.isArray(v.at) ? v.at : null;
    const px = at ? toFiniteNumber(at[0]) : null;
    const py = at ? toFiniteNumber(at[1]) : null;
    const dx = toFiniteNumber(v.dx);
    const dy = toFiniteNumber(v.dy);
    if (px === null || py === null || dx === null || dy === null) continue;
    if (dx === 0 && dy === 0) continue;
    const label = toFigureLabel(v.label, SPEC.subMax);
    vectors.push({ at: [px, py], dx, dy, ...(label ? { label } : {}) });
    if (vectors.length >= 6) break;
  }

  // 落点/关键点标注：只标老师这一轮真的要学生看的那一两个点，多了就是贴纸。
  const marks: Array<Record<string, unknown>> = [];
  for (const item of Array.isArray(raw.marks) ? raw.marks : []) {
    if (!item || typeof item !== 'object') continue;
    const m = item as Record<string, unknown>;
    const at = Array.isArray(m.at) ? m.at : null;
    const px = at ? toFiniteNumber(at[0]) : null;
    const py = at ? toFiniteNumber(at[1]) : null;
    const label = toFigureLabel(m.label, SPEC.subMax);
    if (px === null || py === null || !label) continue;
    const tone = normalizeTone(m.tone, ['accent', 'ok', 'warn', 'neutral']);
    marks.push({ at: [px, py], label, ...(tone ? { tone } : {}) });
    if (marks.length >= 4) break;
  }

  // 面积：v-t 图下的位移、需求/供给曲线围出的剩余、函数与 x 轴围成的面积——
  // 这类「面积就是答案」的课没有阴影就只剩一条线（广度扫测 #3 判词：学生要看见的是面积）。
  const areas: Array<Record<string, unknown>> = [];
  for (const item of Array.isArray(raw.areas) ? raw.areas : []) {
    if (!item || typeof item !== 'object') continue;
    const a = item as Record<string, unknown>;
    const from = toFiniteNumber(a.from);
    const to = toFiniteNumber(a.from2 ?? a.to);
    if (from === null || to === null || from === to) continue;
    const lo = Math.min(from, to);
    const hi = Math.max(from, to);
    if (hi <= x.min || lo >= x.max) continue;
    const seriesName = toFigureText(a.series, SPEC.labelMax);
    // series2：两条曲线之间的夹心填充（人口出生/死亡率之差、供需剩余）。给了两名就忽略 baseline。
    const series2Name = toFigureText(a.series2, SPEC.labelMax);
    const base = series2Name ? null : toFiniteNumber(a.baseline);
    const label = toFigureLabel(a.label, SPEC.subMax);
    const tone = normalizeTone(a.tone, ['accent', 'ok', 'warn', 'neutral']);
    areas.push({
      from: Math.max(lo, x.min),
      to: Math.min(hi, x.max),
      ...(seriesName ? { series: seriesName } : {}),
      ...(series2Name ? { series2: series2Name } : {}),
      ...(base !== null ? { baseline: base } : {}),
      ...(label ? { label } : {}),
      ...(tone ? { tone } : {}),
    });
    if (areas.length >= 3) break;
  }

  // xBand：纵向高亮带（滴定突跃区间、均衡价格邻域）。给「看这一段」一个色块，
  // 不再让模型用文字标签硬指——2026-10-24 外审 #5 的修法。
  const bands: Array<Record<string, unknown>> = [];
  for (const item of Array.isArray(raw.bands) ? raw.bands : []) {
    if (!item || typeof item !== 'object') continue;
    const bnd = item as Record<string, unknown>;
    const from = toFiniteNumber(bnd.from);
    const to = toFiniteNumber(bnd.to);
    if (from === null || to === null || from === to) continue;
    const lo = Math.min(from, to);
    const hi = Math.max(from, to);
    if (hi <= x.min || lo >= x.max) continue;
    const label = toFigureLabel(bnd.label, SPEC.subMax);
    const tone = normalizeTone(bnd.tone, ['accent', 'ok', 'warn', 'neutral']);
    bands.push({
      from: Math.max(lo, x.min),
      to: Math.min(hi, x.max),
      ...(label ? { label } : {}),
      ...(tone ? { tone } : {}),
    });
    if (bands.length >= 3) break;
  }

  const title = toFigureText(raw.title, SPEC.titleMax);
  const rightSeries = series.some((sv) => sv.axis === 'right');
  return {
    x,
    y,
    ...(y2 && rightSeries ? { y2 } : {}),
    series,
    ...(guides.length ? { guides } : {}),
    ...(bands.length ? { bands } : {}),
    ...(areas.length ? { areas } : {}),
    ...(vectors.length ? { vectors } : {}),
    ...(marks.length ? { marks } : {}),
    ...(title ? { title } : {}),
  };
}

/**
 * 留白槽位（2026-10-20）：模型只标「这一格留给学生」，不填答案。
 * 课上直接填好答案的图会把思考步骤替学生做完——用户点名的失败模式。
 * `?` / `？` / `待定` / `mask:true` 都归一成同一个占位符 `?`，渲染层画成虚线待填。
 */
export function normalizeSlot(value: unknown, mask: unknown, max: number): string | null {
  if (mask === true) return '?';
  const text = toFigureLabel(value, max);
  if (!text) return null;
  if (text === '?' || text === '？' || text === '待定' || text === '…') return '?';
  return text;
}

/** cycle：3~6 个节点首尾相接（阶段回流），一个可选的环心说明。 */
export function normalizeCycleSpec(raw: Record<string, unknown>): Record<string, unknown> | null {
  const nodes: Array<Record<string, unknown>> = [];
  for (const item of Array.isArray(raw.nodes) ? raw.nodes : []) {
    if (!item || typeof item !== 'object') continue;
    const node = item as Record<string, unknown>;
    const label = normalizeSlot(node.label, node.mask, SPEC.labelMax);
    if (!label) continue;
    const sub = toFigureText(node.sub, SPEC.subMax);
    const tone = normalizeTone(node.tone, ['accent', 'ok', 'warn']);
    nodes.push({ label, ...(sub ? { sub } : {}), ...(tone ? { tone } : {}), ...(label === '?' ? { mask: true } : {}) });
    if (nodes.length >= 6) break;
  }
  if (nodes.length < 3) return null;
  const title = toFigureText(raw.title, SPEC.titleMax);
  const note = toFigureText(raw.note, SPEC.noteMax);
  const center = toFigureText(raw.center, SPEC.subMax);
  return {
    nodes,
    ...(center ? { center } : {}),
    ...(title ? { title } : {}),
    ...(note ? { note } : {}),
  };
}

/** tree：一个根长出 2~6 个分支，每个分支最多挂两条要点（第三条一定是在写段落）。 */
export function normalizeTreeSpec(raw: Record<string, unknown>): Record<string, unknown> | null {
  const rootRaw = (raw.root && typeof raw.root === 'object' ? raw.root : {}) as Record<string, unknown>;
  const rootLabel = toFigureLabel(rootRaw.label, SPEC.labelMax);
  if (!rootLabel) return null;
  const rootSub = toFigureText(rootRaw.sub, SPEC.subMax);
  const branches: Array<Record<string, unknown>> = [];
  for (const item of Array.isArray(raw.branches) ? raw.branches : []) {
    if (!item || typeof item !== 'object') continue;
    const branch = item as Record<string, unknown>;
    const label = normalizeSlot(branch.label, branch.mask, SPEC.labelMax);
    if (!label) continue;
    const sub = toFigureText(branch.sub, SPEC.subMax);
    const tone = normalizeTone(branch.tone, ['accent', 'ok', 'warn']);
    const items: string[] = [];
    for (const rawItem of Array.isArray(branch.items) ? branch.items : []) {
      const text = typeof rawItem === 'string' ? normalizeSlot(rawItem, null, SPEC.itemTextMax) : null;
      if (text) items.push(text);
      if (items.length >= 2) break;
    }
    branches.push({
      label,
      ...(sub ? { sub } : {}),
      ...(items.length ? { items } : {}),
      ...(tone ? { tone } : {}),
      ...(label === '?' ? { mask: true } : {}),
    });
    if (branches.length >= 6) break;
  }
  if (branches.length < 2) return null;
  const title = toFigureText(raw.title, SPEC.titleMax);
  const note = toFigureText(raw.note, SPEC.noteMax);
  return {
    root: { label: rootLabel, ...(rootSub ? { sub: rootSub } : {}) },
    branches,
    ...(title ? { title } : {}),
    ...(note ? { note } : {}),
  };
}

/** venn：两个概念的重叠区（易混/边界）。两侧各 2~4 条例子，交集最多 2 条短例。 */
export function normalizeVennSide(value: unknown, itemsMax: number): Record<string, unknown> | null {
  if (!value || typeof value !== 'object') return null;
  const side = value as Record<string, unknown>;
  const head = toFigureLabel(side.head, SPEC.labelMax);
  if (!head) return null;
  const items = toStringList(side.items, itemsMax, SPEC.itemTextMax);
  return { head, ...(items.length ? { items } : {}) };
}

export function normalizeVennSpec(raw: Record<string, unknown>): Record<string, unknown> | null {
  const left = normalizeVennSide(raw.left, 4);
  const right = normalizeVennSide(raw.right, 4);
  if (!left || !right) return null;
  const overlap = normalizeVennSide(raw.overlap, 2);
  const title = toFigureText(raw.title, SPEC.titleMax);
  const note = toFigureText(raw.note, SPEC.noteMax);
  return {
    left,
    right,
    ...(overlap ? { overlap } : {}),
    ...(title ? { title } : {}),
    ...(note ? { note } : {}),
  };
}

/**
 * bullseye：2×2 靶盘，点坐标取 [-1,1]（0,0 = 靶心）。
 * 坐标只做一次 clamp：越界的点会被画到靶外，看起来像"数据错了"，不如直接夹回边缘。
 */
export function normalizeBullseyeSpec(raw: Record<string, unknown>): Record<string, unknown> | null {
  const colLabels = toStringList(raw.colLabels, 2, SPEC.labelMax);
  if (colLabels.length < 2) return null;
  const rowLabels: Array<Record<string, unknown>> = [];
  for (const item of Array.isArray(raw.rowLabels) ? raw.rowLabels : []) {
    const record = (item && typeof item === 'object' ? item : { label: item }) as Record<string, unknown>;
    const label = toFigureLabel(record.label, SPEC.labelMax);
    if (!label) continue;
    const sub = toFigureText(record.sub, SPEC.subMax);
    rowLabels.push({ label, ...(sub ? { sub } : {}) });
    if (rowLabels.length >= 2) break;
  }
  if (rowLabels.length < 2) return null;
  const cells: Array<Record<string, unknown>> = [];
  for (const item of Array.isArray(raw.cells) ? raw.cells : []) {
    if (!item || typeof item !== 'object') continue;
    const cell = item as Record<string, unknown>;
    const title = toFigureLabel(cell.title, SPEC.labelMax);
    if (!title) continue;
    const desc = toFigureText(cell.desc, SPEC.noteMax);
    const tone = normalizeTone(cell.tone, ['ok', 'warn', 'accent', 'neutral']);
    const dots: number[][] = [];
    for (const dot of Array.isArray(cell.dots) ? cell.dots : []) {
      if (!Array.isArray(dot) || dot.length < 2) continue;
      const x = Number(dot[0]);
      const y = Number(dot[1]);
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      dots.push([Math.max(-1, Math.min(1, x)), Math.max(-1, Math.min(1, y))]);
      if (dots.length >= 12) break;
    }
    cells.push({ title, ...(desc ? { desc } : {}), ...(tone ? { tone } : {}), ...(dots.length ? { dots } : {}) });
    if (cells.length >= 4) break;
  }
  if (cells.length < 4) return null;
  const title = toFigureText(raw.title, SPEC.titleMax);
  const note = toFigureText(raw.note, SPEC.noteMax);
  return {
    colLabels,
    rowLabels,
    cells,
    ...(title ? { title } : {}),
    ...(note ? { note } : {}),
  };
}


export const MATRIX_TONES = ['hit', 'miss', 'dup', 'key'] as const;
/**
 * matrix 的列上限（2026-11-26）：与其它图型的 SPEC.colsMax 解耦——
 * 实录里 7 列的三阶段对比表被截成 6 列，任务点名的「丙酮酸」正好是丢掉的那一列。
 */
export const MATRIX_COLS_MAX = 8;
/** 单元格文本上限：对照表的一格是「2 丙酮酸 + 6 H₂O」这种短语，不是句子 */
export const MATRIX_CELL_TEXT_MAX = 24;
/** 教学段上限（板书按段逐步露出：rowSegments / frameSegments 的取值 1..N） */
export const BOARD_SEGMENT_MAX = 4;

/** 每行/每帧所属的教学段（1 基）：长度必须与行/帧数一致，否则整组丢弃（不让半截分段错位）。 */
export function normalizeSegmentMap(value: unknown, count: number, key: 'rowSegments' | 'frameSegments'): Record<string, number[]> {
  if (!Array.isArray(value) || value.length !== count) return {};
  const segments: number[] = [];
  for (const item of value) {
    const n = Math.trunc(Number(item));
    if (!Number.isInteger(n) || n < 1 || n > BOARD_SEGMENT_MAX) return {};
    segments.push(n);
  }
  if (segments.some((n, i) => i > 0 && n < segments[i - 1])) return {};
  // 段号必须连续（2026-11-26 工程外审）：模型可能给 [1,1,3,3] 这种带洞的段号——
  // 段数按最大值算 3，而教学段按「不同段号」只得到 2 段，第 3 段永远等不到露出。
  // 这里按出现顺序重映射成 1..N，保证 boardSegmentCount === 教学段数。
  const distinct = [...new Set(segments)].sort((a, b) => a - b);
  return { [key]: segments.map((n) => distinct.indexOf(n) + 1) };
}

/**
 * matrix：对照表 / 二维命中矩阵。
 *
 * 两种形态（2026-11-26 课堂重设计）：
 *  - **带文字的对照表**：`cells[].t` 是这一格的短语（课件表、物质—场所表）。此前 matrix 只能放 ✓/—/≡，
 *    任务要的是一张三阶段对比表时，绘图员只能画出一屏勾叉——学生读不出任何内容，还把
 *    「第二阶段的水」「第三阶段的 [H]」读反。现在文字直接上板，一行一Predicate，不再用勾叉冒充内容。
 *  - **命中矩阵**：`cells[].tone`（hit/miss/dup/key），用于对账类课堂。
 * `rowSegments` 给每行标教学段，板书按段逐步露出（见 lesson-phase.ts）。
 */
export function normalizeMatrixSpec(raw: Record<string, unknown>): Record<string, unknown> | null {
  const rowLabels = toStringList(raw.rowLabels, SPEC.rowsMax, SPEC.labelMax);
  const colLabels = toStringList(raw.colLabels, MATRIX_COLS_MAX, SPEC.labelMax);
  if (rowLabels.length < 2 || colLabels.length < 2) return null;
  const cells: Array<Record<string, unknown>> = [];
  const seen = new Set<string>();
  for (const item of Array.isArray(raw.cells) ? raw.cells : []) {
    if (!item || typeof item !== 'object') continue;
    const cell = item as Record<string, unknown>;
    const r = toBoundedInt(cell.r, 0, rowLabels.length - 1);
    const c = toBoundedInt(cell.c, 0, colLabels.length - 1);
    if (r === null || c === null || seen.has(`${r},${c}`)) continue;
    const text = toFigureText(cell.t ?? cell.text, MATRIX_CELL_TEXT_MAX);
    const tone = normalizeTone(cell.tone, MATRIX_TONES);
    if (!tone && !text) continue;
    seen.add(`${r},${c}`);
    cells.push({ r, c, ...(tone ? { tone } : {}), ...(text ? { t: text } : {}) });
    if (cells.length >= rowLabels.length * colLabels.length) break;
  }
  if (!cells.length) return null;
  const legend: Array<Record<string, unknown>> = [];
  for (const item of Array.isArray(raw.legend) ? raw.legend : []) {
    if (!item || typeof item !== 'object') continue;
    const entry = item as Record<string, unknown>;
    const text = toFigureLabel(entry.text, SPEC.labelMax);
    const fill = normalizeHex(entry.fill);
    if (!text || !fill) continue;
    const stroke = normalizeHex(entry.stroke);
    legend.push({ text, fill, ...(stroke ? { stroke } : {}) });
    if (legend.length >= SPEC.legendMax) break;
  }
  const title = toFigureText(raw.title, SPEC.titleMax);
  const note = toFigureText(raw.note, SPEC.noteMax);
  const focus = normalizeFocus(raw.focus, ['row', 'col'], { rows: rowLabels.length, cols: colLabels.length });
  return {
    rowLabels,
    colLabels,
    cells,
    ...normalizeSegmentMap(raw.rowSegments, rowLabels.length, 'rowSegments'),
    ...(legend.length ? { legend } : {}),
    ...(focus ? { focus } : {}),
    ...(title ? { title } : {}),
    ...(note ? { note } : {}),
  };
}



/** quadrant：2×2，四格各自有标题（顺序：左上、右上、左下、右下）。 */
export function normalizeQuadrantSpec(raw: Record<string, unknown>): Record<string, unknown> | null {
  const rawCells = Array.isArray(raw.cells) ? raw.cells : [];
  if (rawCells.length < 4) return null;
  const cells: Array<Record<string, unknown>> = [];
  for (const item of rawCells.slice(0, 4)) {
    if (!item || typeof item !== 'object') return null;
    const cell = item as Record<string, unknown>;
    const title = toFigureLabel(cell.title, SPEC.labelMax);
    if (!title) return null;
    const body = toStringList(cell.body, SPEC.bodyLinesMax, SPEC.bodyLineMax);
    const tone = normalizeTone(cell.tone, ['ok', 'warn', 'neutral', 'muted']) || 'neutral';
    const out: Record<string, unknown> = { title, body, tone };
    const icon = cell.icon;
    if (icon && typeof icon === 'object') {
      const iconRecord = icon as Record<string, unknown>;
      if (iconRecord.kind === 'target') {
        const dots: Array<[number, number]> = [];
        for (const dot of Array.isArray(iconRecord.dots) ? iconRecord.dots : []) {
          if (!Array.isArray(dot) || dot.length < 2) continue;
          const dx = toFiniteNumber(dot[0]);
          const dy = toFiniteNumber(dot[1]);
          if (dx === null || dy === null || Math.abs(dx) > 28 || Math.abs(dy) > 28) continue;
          dots.push([dx, dy]);
          if (dots.length >= SPEC.dotsMax) break;
        }
        out.icon = { kind: 'target', dots };
      }
    }
    cells.push(out);
  }
  const colLabels = toStringList(raw.colLabels, 2, SPEC.labelMax);
  const rowLabels: Array<Record<string, unknown>> = [];
  for (const item of Array.isArray(raw.rowLabels) ? raw.rowLabels : []) {
    if (!item || typeof item !== 'object') continue;
    const entry = item as Record<string, unknown>;
    const label = toFigureLabel(entry.label, SPEC.labelMax);
    if (!label) continue;
    const sub = toFigureText(entry.sub, SPEC.subMax);
    rowLabels.push({ label, ...(sub ? { sub } : {}) });
    if (rowLabels.length >= 2) break;
  }
  const title = toFigureText(raw.title, SPEC.titleMax);
  const note = toFigureText(raw.note, SPEC.noteMax);
  return {
    cells,
    ...(colLabels.length ? { colLabels } : {}),
    ...(rowLabels.length ? { rowLabels } : {}),
    ...(title ? { title } : {}),
    ...(note ? { note } : {}),
  };
}

export function normalizeBipartiteSide(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object') return null;
  const side = value as Record<string, unknown>;
  const nodes: Array<Record<string, unknown>> = [];
  for (const item of Array.isArray(side.nodes) ? side.nodes : []) {
    if (!item || typeof item !== 'object') continue;
    const node = item as Record<string, unknown>;
    const id = toFigureLabel(node.id, 24);
    const label = toFigureLabel(node.label, SPEC.labelMax);
    if (!id || !label) continue;
    const tone = normalizeTone(node.tone, ['accent', 'ok', 'warn', 'neutral']);
    nodes.push({ id, label, ...(tone ? { tone } : {}) });
    if (nodes.length >= SPEC.nodesMax) break;
  }
  if (!nodes.length) return null;
  const head = toFigureText(side.head, SPEC.subMax);
  return { nodes, ...(head ? { head } : {}) };
}

/** bipartite：左右两列 + 连线（多对多映射；连线交叉本身就是信息）。 */
export function normalizeBipartiteSpec(raw: Record<string, unknown>): Record<string, unknown> | null {
  const left = normalizeBipartiteSide(raw.left);
  const right = normalizeBipartiteSide(raw.right);
  if (!left || !right) return null;
  const leftIds = new Set((left.nodes as Array<Record<string, unknown>>).map((n) => String(n.id)));
  const rightIds = new Set((right.nodes as Array<Record<string, unknown>>).map((n) => String(n.id)));
  const edges: Array<Record<string, unknown>> = [];
  for (const item of Array.isArray(raw.edges) ? raw.edges : []) {
    if (!item || typeof item !== 'object') continue;
    const edge = item as Record<string, unknown>;
    const from = toFigureLabel(edge.from, 24);
    const to = toFigureLabel(edge.to, 24);
    if (!from || !to) continue;
    // 允许模型把方向写反：只要一端在左、另一端在右就接受
    const forward = leftIds.has(from) && rightIds.has(to);
    const backward = rightIds.has(from) && leftIds.has(to);
    if (!forward && !backward) continue;
    const tone = normalizeTone(edge.tone, ['accent', 'ok', 'warn', 'neutral']);
    const dash = normalizeDash(edge.dash);
    edges.push({ from, to, ...(tone ? { tone } : {}), ...(dash ? { dash } : {}) });
    if (edges.length >= SPEC.edgesMax) break;
  }
  if (!edges.length) return null;
  // 没有任何连线的节点是孤岛：外审 #7/#8/#13/#14 四张二分图里，右列内层列表全悬着，
  // 学生最该看到的"两个槽位共用同一个内层"一条线都没画。连线才是这类图的信息，孤岛一律剪掉；
  // 剪完某一侧空了就没有对照关系，整张作废。
  const used = new Set<string>();
  for (const e of edges) {
    used.add(String(e.from));
    used.add(String(e.to));
  }
  const pruneSide = (side: Record<string, unknown>) =>
    (side.nodes as Array<Record<string, unknown>>).filter((n) => used.has(String(n.id)));
  const leftKept = pruneSide(left);
  const rightKept = pruneSide(right);
  if (!leftKept.length || !rightKept.length) return null;
  left.nodes = leftKept;
  right.nodes = rightKept;
  const title = toFigureText(raw.title, SPEC.titleMax);
  const note = toFigureText(raw.note, SPEC.noteMax);
  const width = toBoundedInt(raw.width, 520, 720) || 640;
  // focus：只保留两端都存在的节点 id（最多 4 个），避免模型给出不存在的 id 让渲染器画空环
  const knownIds = new Set([
    ...(left.nodes as Array<Record<string, unknown>>).map((n) => String(n.id)),
    ...(right.nodes as Array<Record<string, unknown>>).map((n) => String(n.id)),
  ]);
  const focus: string[] = [];
  for (const item of Array.isArray(raw.focus) ? raw.focus : []) {
    const id = toFigureLabel(item, 24);
    if (!id || !knownIds.has(id) || focus.includes(id)) continue;
    focus.push(id);
    if (focus.length >= 4) break;
  }
  return {
    left,
    right,
    edges,
    width,
    ...(focus.length ? { focus } : {}),
    ...(title ? { title } : {}),
    ...(note ? { note } : {}),
  };
}

export function normalizeBoardPoint(value: unknown): { col: number; rank: number } | null {
  if (!value || typeof value !== 'object') return null;
  const point = value as Record<string, unknown>;
  const col = toBoundedInt(point.col, 0, 8);
  const rank = toBoundedInt(point.rank, 0, 9);
  if (col === null || rank === null) return null;
  return { col, rank };
}

/** board：中国象棋（9 列 × 10 行）；坐标由模型给，越界即丢。 */
export function normalizeBoardSpec(raw: Record<string, unknown>): Record<string, unknown> | null {
  const pieces: Array<Record<string, unknown>> = [];
  for (const item of Array.isArray(raw.pieces) ? raw.pieces : []) {
    if (!item || typeof item !== 'object') continue;
    const piece = item as Record<string, unknown>;
    const point = normalizeBoardPoint(piece);
    const key = typeof piece.key === 'string' ? piece.key.trim() : '';
    if (!point || !BOARD_KEYS.has(key)) continue;
    const hl = normalizeTone(piece.hl, ['accent', 'warn']);
    pieces.push({ ...point, key, ...(hl ? { hl } : {}) });
    if (pieces.length >= SPEC.piecesMax) break;
  }
  if (pieces.length < 2) return null;

  const files: Array<Record<string, unknown>> = [];
  for (const item of Array.isArray(raw.files) ? raw.files : []) {
    if (!item || typeof item !== 'object') continue;
    const file = item as Record<string, unknown>;
    const col = toBoundedInt(file.col, 0, 8);
    if (col === null) continue;
    const label = toFigureText(file.label, 10);
    const tone = normalizeTone(file.tone, ['accent', 'warn', 'ok']);
    files.push({ col, ...(label ? { label } : {}), ...(tone ? { tone } : {}) });
    if (files.length >= SPEC.filesMax) break;
  }

  const arrows: Array<Record<string, unknown>> = [];
  for (const item of Array.isArray(raw.arrows) ? raw.arrows : []) {
    if (!item || typeof item !== 'object') continue;
    const arrow = item as Record<string, unknown>;
    const label = toFigureText(arrow.label, 10);
    const tone = normalizeTone(arrow.tone, ['accent', 'warn', 'ok']);
    const dash = normalizeDash(arrow.dash);
    const common = { ...(label ? { label } : {}), ...(tone ? { tone } : {}), ...(dash ? { dash } : {}) };
    const a1 = normalizeBoardPoint(arrow.a1);
    const a2 = normalizeBoardPoint(arrow.a2);
    if (a1 && a2) {
      arrows.push({ a1, a2, ...common });
    } else {
      const col = toBoundedInt(arrow.col, 0, 8);
      const from = toBoundedInt(arrow.from, 0, 9);
      const to = toBoundedInt(arrow.to, 0, 9);
      if (col === null || from === null || to === null || from === to) continue;
      arrows.push({ col, from, to, ...common });
    }
    if (arrows.length >= SPEC.arrowsMax) break;
  }

  const marks: Array<Record<string, unknown>> = [];
  for (const item of Array.isArray(raw.marks) ? raw.marks : []) {
    const point = normalizeBoardPoint(item);
    if (!point) continue;
    const color = normalizeHex((item as Record<string, unknown>)?.color);
    marks.push({ ...point, ...(color ? { color } : {}) });
    if (marks.length >= SPEC.arrowsMax) break;
  }

  const title = toFigureText(raw.title, SPEC.titleMax);
  const panelLabel = toFigureText(raw.panelLabel, 12);
  const note = toFigureText(raw.note, SPEC.noteMax);
  const size = toBoundedInt(raw.size, 38, 56) || 46;
  return {
    pieces,
    size,
    ...(files.length ? { files } : {}),
    ...(arrows.length ? { arrows } : {}),
    ...(marks.length ? { marks } : {}),
    ...(title ? { title } : {}),
    ...(panelLabel ? { panelLabel } : {}),
    ...(note ? { note } : {}),
  };
}

