/**
 * 靶盘组（bullseye）与区间条（range-bar）。
 */
import type { RenderedFigure } from './shared'
import { T, est, tint, wrap, rect, text, titleBlock, wrapLines, balancedWrap, fitText } from './shared'

/* ---------------- 十四、靶盘组（稳不稳 × 准不准的几何原型） ---------------- */

/**
 * bullseye：2×2 四个靶盘，点落在哪儿 = 稳不稳/准不准。
 * 为什么不复用 quadrant：quadrant 的靶盘只是可选小图标，模型十个有九个不画；
 * 「信度×效度」这类内容的第一性问题就是几何分布，把它做成独立图型，模型只需要给点坐标。
 * 点坐标取 [-1,1] 归一化（0,0 = 靶心），由模型给、代码换算，避免像素级坐标进入提示词。
 */
type BullRowLabel = { label?: unknown; sub?: unknown };
type BullCell = { tone?: string; dots?: number[][]; title?: unknown; desc?: unknown };

export type BullseyeSpec = {
  title?: string;
  colLabels?: string[];
  rowLabels?: BullRowLabel[];
  cells?: BullCell[];
  note?: string;
};

export function renderBullseye({ title, colLabels = [], rowLabels = [], cells = [], note }: BullseyeSpec): RenderedFigure {
  const cellW = 300;
  const cellH = 152;
  const gapX = 16;
  const gapY = 18;
  // V6 修复（外盲评：行标签「低」被裁掉）：padL 按最长行标签动态给
  const rowLabelW = Math.max(0, ...rowLabels.map((lab) => est(lab?.label ?? String(lab), T.fontKey)));
  const padL = Math.max(104, Math.ceil(rowLabelW) + 26);
  const pad = 18;
  const titleH = title ? T.fontTitle + 20 : 0;
  const W = Math.ceil(padL + cellW * 2 + gapX + pad);
  const top = titleH + 40;
  const noteLines = note ? wrapLines(note, W - pad * 2, T.fontSmall) : [];
  const h = Math.ceil(top + cellH * 2 + gapY + (noteLines.length ? noteLines.length * 18 + 18 : 10));

  const parts: string[] = [...titleBlock(title, pad)];
  const xs = [padL, padL + cellW + gapX];
  colLabels.forEach((lab: string, c: number) =>
    parts.push(text(xs[c] + cellW / 2, titleH + 30, fitText(lab, cellW - 10, T.fontKey), 't-key')),
  );
  rowLabels.forEach((lab, r: number) => {
    const y = top + r * (cellH + gapY) + cellH / 2;
    parts.push(text(padL - 18, y - 2, fitText(lab?.label ?? String(lab), padL - 26, T.fontKey), 't-key', 'end'));
    if (lab?.sub) parts.push(text(padL - 18, y + 16, lab.sub, 't-tiny', 'end'));
  });

  cells.slice(0, 4).forEach((cell, idx: number) => {
    const x = xs[idx % 2];
    const y = top + Math.floor(idx / 2) * (cellH + gapY);
    const tone = cell.tone === 'ok' ? T.ok : cell.tone === 'warn' ? T.warn : cell.tone === 'accent' ? T.accent : T.muted;
    const soft = cell.tone === 'ok' ? T.okSoft : cell.tone === 'warn' ? T.warnSoft : cell.tone === 'accent' ? T.accentSoft : T.soft;
    parts.push(rect(x, y, cellW, cellH, { r: 12, fill: soft, stroke: tone, sw: cell.tone === 'warn' ? 1.8 : 1.2 }));

    const tx = x + 54;
    const ty = y + cellH / 2;
    const R = 44;
    parts.push(`<circle cx="${tx}" cy="${ty}" r="${R}" fill="${T.surface}" stroke="${T.line}" stroke-width="${T.stroke}"/>`);
    parts.push(`<circle cx="${tx}" cy="${ty}" r="${R * 0.66}" fill="none" stroke="${T.line}" stroke-width="1"/>`);
    parts.push(`<circle cx="${tx}" cy="${ty}" r="${R * 0.33}" fill="${tint(tone, 0.1)}" stroke="${tone}" stroke-width="1.2"/>`);
    parts.push(`<circle cx="${tx}" cy="${ty}" r="2.4" fill="${tone}"/>`);

    (cell.dots || []).forEach((p: number[]) => {
      const dx = Number(p?.[0]);
      const dy = Number(p?.[1]);
      if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
      const px = tx + Math.max(-1, Math.min(1, dx)) * (R - 7);
      const py = ty + Math.max(-1, Math.min(1, dy)) * (R - 7);
      parts.push(`<circle cx="${px}" cy="${py}" r="3.7" fill="${tone}"/>`);
    });

    const bx = x + 108;
    parts.push(text(bx, y + 34, cell.title || '', 't-key', 'start', `fill="${tone}"`));
    wrapLines(cell.desc, cellW - 122, T.fontSmall)
      .slice(0, 3)
      .forEach((ln: string, i: number) => parts.push(text(bx, y + 58 + i * 18, ln, 't-small', 'start')));
  });

  noteLines.forEach((ln: string, i: number) => {
    parts.push(text(pad, h - 10 - (noteLines.length - 1 - i) * 18, ln, 't-small', 'start'));
  });

  return { svg: wrap(parts.join('\n'), W, h), width: W, height: h };
}

/* ---------------- 区间条（数值范围并排） ---------------- */

/**
 * 区间条（2026-10-21 外审 #4~#7/#13~#15）。
 *
 * 每组「从 A 到 B」占一行，条的长度就是区间本身。位置线只有一根轴，把波动幅度
 * 横着画在日期轴上会被读成「周二到周六 = 0.7 个点」——量纲错位。这里让每组有独立轨道，
 * 共同的数值域只决定横向对齐，不冒充时间。
 */
type RangeRow = { from?: number; to?: number; label?: unknown; tone: string };
type RangeMark = { at?: number; label?: unknown };

export type RangeBarSpec = { title?: string; unit?: string; rows?: RangeRow[]; marks?: RangeMark[]; note?: string };

export function renderRangeBar({ title, unit, rows = [], marks = [], note }: RangeBarSpec): RenderedFigure | null {
  // 至少两条区间才有「并排比较」的意义；单条区间退回文字讲
  if (!Array.isArray(rows) || rows.length < 2) return null;
  const padX = 16;
  const labelW = 132;
  const rowH = 48;
  const bandH = 16;
  const titleH = title ? T.fontTitle + 20 : 0;
  const top = titleH + 16;
  const w = 640;
  const plotX = padX + labelW;
  const plotW = w - plotX - padX - 8;
  const bodyH = rows.length * rowH;
  const axisY = top + bodyH + 10;
  // note 以前是单行直排：长句直接穿出右边界（2026-10-22 夜间跑批实测 24px）
  const noteLines = note ? balancedWrap(note, w - padX * 2, T.fontSmall) : [];
  const noteH = noteLines.length ? noteLines.length * 18 + 8 : 0;
  const h = axisY + 24 + noteH;

  const values = rows.flatMap((r) => [Number(r.from), Number(r.to)]).concat(marks.map((m) => Number(m.at)));
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const pad = hi > lo ? (hi - lo) * 0.08 : Math.max(Math.abs(hi) * 0.1, 1);
  const min = lo - pad;
  const max = hi + pad;
  const xOf = (v: number) => plotX + ((v - min) / (max - min)) * plotW;
  const fmt = (v: unknown) => {
    const n = Number(v);
    return Number.isFinite(n) ? String(Math.round(n * 100) / 100) : '';
  };

  const TONE: Record<string, { fill: string; stroke: string; ink: string }> = {
    accent: { fill: T.accentSoft, stroke: T.accent, ink: T.accentInk },
    ok: { fill: T.okSoft, stroke: T.ok, ink: T.ok },
    warn: { fill: T.warnSoft, stroke: T.warn, ink: T.warn },
    neutral: { fill: T.soft, stroke: T.muted, ink: T.muted },
  };

  const parts: string[] = [...titleBlock(title, padX)];

  rows.forEach((row, i: number) => {
    const y = top + i * rowH;
    const tone = TONE[row.tone] || TONE.accent;
    const x1 = xOf(Number(row.from));
    const x2 = xOf(Number(row.to));
    parts.push(text(padX, y + bandH + 6, row.label, 't-label', 'start'));
    parts.push(rect(x1, y + 4, Math.max(6, x2 - x1), bandH, { r: bandH / 2, fill: tone.fill, stroke: tone.stroke, sw: 1.2 }));
    // 端点数值贴在两端的条内/条外：短条时挪到条外，右侧放不下就翻到左侧，避免压出画布
    const spanW = x2 - x1;
    const valueText = `${fmt(row.from)}${unit || ''} – ${fmt(row.to)}${unit || ''}`;
    const valueW = est(valueText, T.fontMicro);
    if (spanW >= valueW + 12) {
      parts.push(text((x1 + x2) / 2, y + 4 + bandH / 2 + 4, valueText, 't-tiny', 'middle'));
    } else if (x2 + 8 + valueW <= w - padX) {
      parts.push(text(x2 + 8, y + 4 + bandH / 2 + 4, valueText, 't-tiny', 'start'));
    } else {
      parts.push(text(Math.max(padX + labelW - 8, x1 - 8), y + 4 + bandH / 2 + 4, valueText, 't-tiny', 'end'));
    }
  });

  // 共享数值轴：只画端点刻度，避免把区间条读成时间轴
  parts.push(`<line x1="${plotX}" y1="${axisY}" x2="${plotX + plotW}" y2="${axisY}" stroke="${T.line}" stroke-width="1"/>`);
  parts.push(text(plotX, axisY + 16, `${fmt(min)}${unit || ''}`, 't-tiny', 'start'));
  parts.push(text(plotX + plotW, axisY + 16, `${fmt(max)}${unit || ''}`, 't-tiny', 'end'));

  // 参考点（如「汇报的均值差」）：虚线穿过所有轨道
  marks.forEach((mark) => {
    const x = xOf(Number(mark.at));
    parts.push(`<line x1="${x}" y1="${top}" x2="${x}" y2="${axisY}" stroke="${T.accent}" stroke-width="1" stroke-dasharray="4 4"/>`);
    if (mark.label) parts.push(text(x, top - 4, mark.label, 't-tiny', 'middle', `fill="${T.accentInk}"`));
  });

  noteLines.forEach((ln: string, i: number) => {
    parts.push(text(padX, axisY + 24 + 10 + i * 18, ln, 't-small', 'start'));
  });
  return { svg: wrap(parts.join('\n'), w, h), width: w, height: h };
}
