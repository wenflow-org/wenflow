/**
 * 关系图型：二分连线图（bipartite）与四象限（quadrant）。
 */
import type { RenderedFigure } from './shared'
import { T, est, dash, tint, wrap, rect, text, titleBlock, wrapLines, fitText } from './shared'

/* ---------------- 四、二分连线图（多对多关系） ---------------- */

type BiNode = { id: string; label?: unknown; tone?: string };
type BiSide = { nodes: BiNode[]; head?: unknown };
type BiEdge = { from: string; to: string; tone?: string; dash?: unknown };

export type BipartiteSpec = {
  title?: string;
  left: BiSide;
  right: BiSide;
  edges?: BiEdge[];
  note?: string;
  width?: number;
  focus?: unknown;
};

export function renderBipartite({ title, left, right, edges = [], note, width = 640, focus }: BipartiteSpec): RenderedFigure {
  const TONE: Record<string, { color: string; soft: string }> = {
    accent: { color: T.accent, soft: T.accentSoft },
    ok: { color: T.ok, soft: T.okSoft },
    warn: { color: T.warn, soft: T.warnSoft },
    neutral: { color: T.muted, soft: T.soft },
  };
  const titleH = title ? T.fontTitle + 20 : 0;
  const headH = 30;
  const rowH = 54;
  const nodeH = 36;
  const rw = 180;
  const lx = 24;
  const rx = width - 24 - rw;
  const rows = Math.max(left.nodes.length, right.nodes.length);
  const noteLines = note ? wrapLines(note, width - 24, T.fontSmall) : [];
  const hasDashedEdge = edges.some((e) => dash(e.dash));
  const legendH = hasDashedEdge ? 18 : 0;
  const h = titleH + headH + rows * rowH + (noteLines.length ? noteLines.length * 18 + 12 : 0) + legendH + 12;

  const parts: string[] = [...titleBlock(title)];
  const headY = titleH + 16;
  parts.push(text(lx + rw / 2, headY, left.head || '', 't-small'));
  parts.push(text(rx + rw / 2, headY, right.head || '', 't-small'));

  const top = titleH + headH;
  const nodeY = (i: number) => top + i * rowH;
  const byId = new Map<string, { n: BiNode; side: 'L' | 'R'; i: number }>();
  left.nodes.forEach((n, i) => byId.set(n.id, { n, side: 'L', i }));
  right.nodes.forEach((n, i) => byId.set(n.id, { n, side: 'R', i }));
  const focusIds = new Set<string>(Array.isArray(focus) ? focus.map((f: unknown) => String(f)) : []);

  // 连线画在节点下面：交叉处干净
  for (const e of edges) {
    const a = byId.get(e.from);
    const b = byId.get(e.to);
    if (!a || !b) continue;
    const t = TONE[e.tone || (a.side === 'L' ? a.n.tone : b.n.tone) || 'accent'] || TONE.accent;
    const isFocusEdge = focusIds.has(e.from) || focusIds.has(e.to);
    const x1 = lx + rw;
    const y1 = nodeY(a.i) + nodeH / 2;
    const x2 = rx;
    const y2 = nodeY(b.i) + nodeH / 2;
    const cx = (x1 + x2) / 2;
    parts.push(
      `<path d="M${x1} ${y1} C${cx} ${y1}, ${cx} ${y2}, ${x2} ${y2}" fill="none" stroke="${t.color}" stroke-width="${
        isFocusEdge ? 2.6 : 1.8
      }"${dash(e.dash) ? ` stroke-dasharray="${dash(e.dash)}"` : ''} stroke-linecap="round" opacity="${
        isFocusEdge ? 1 : 0.72
      }"/>`,
    );
  }

  const node = (n: BiNode, i: number, x: number) => {
    const t = TONE[n.tone || 'neutral'] || TONE.neutral;
    const y = nodeY(i);
    const isFocus = focusIds.has(String(n.id));
    parts.push(
      rect(x, y, rw, nodeH, {
        r: 9,
        fill: n.tone ? t.soft : isFocus ? tint(T.accent, 0.07) : T.surface,
        stroke: isFocus ? T.accent : n.tone ? t.color : T.line,
        sw: isFocus ? T.strokeStrong : n.tone ? 1.5 : T.stroke,
      }),
    );
    parts.push(
      text(x + rw / 2, y + nodeH / 2 + 4.5, n.label, isFocus || n.tone ? 't-key' : 't-label', 'middle', n.tone ? `fill="${t.color}"` : ''),
    );
  };
  left.nodes.forEach((n, i) => node(n, i, lx));
  right.nodes.forEach((n, i) => node(n, i, rx));

  noteLines.forEach((ln: string, i: number) =>
    parts.push(text(12, h - 8 - legendH - (noteLines.length - 1 - i) * 18, ln, 't-small', 'start')),
  );

  // 虚线有语义就必须有图例（知识类 skill 的通行做法：虚线=次要/条件性关系，不能让学生猜）
  if (hasDashedEdge) {
    const ly = h - 8;
    const right = width - 12;
    const dashLegend = '虚线 = 次要 / 附带关系';
    parts.push(text(right, ly, dashLegend, 't-tiny', 'end'));
    const labelW = est(dashLegend, T.fontMicro);
    const dashX = right - labelW - 30;
    parts.push(`<path d="M${dashX} ${ly - 4} h18" stroke="${T.lineStrong}" stroke-width="1.4" stroke-dasharray="4 3"/>`);
    parts.push(`<path d="M${dashX - 34} ${ly - 4} h18" stroke="${T.lineStrong}" stroke-width="1.4"/>`);
    parts.push(text(dashX - 40, ly, '实线', 't-tiny', 'end'));
  }
  return { svg: wrap(parts.join('\n'), width, h), width, height: h };
}

/* ---------------- 五、四象限 ---------------- */

type QuadRowLabel = { label?: unknown; sub?: unknown };
type QuadCell = { tone?: string; icon?: { kind?: unknown; dots?: number[][] }; title?: unknown; body?: string[] };

export type QuadrantSpec = {
  title?: string;
  colLabels?: string[];
  rowLabels?: QuadRowLabel[];
  cells?: QuadCell[];
  note?: string;
};

export function renderQuadrant({ title, colLabels = [], rowLabels = [], cells = [], note }: QuadrantSpec): RenderedFigure {
  const TONE: Record<string, { color: string; soft: string }> = {
    ok: { color: T.ok, soft: T.okSoft },
    warn: { color: T.warn, soft: T.warnSoft },
    neutral: { color: T.muted, soft: T.soft },
    muted: { color: T.faint, soft: T.soft },
  };
  const W = 680;
  const padL = 108;
  const cw = 264;
  const gapX = 14;
  const chh = 106;
  const top = 68;
  const gapY = 14;
  const titleH = title ? T.fontTitle + 20 : 0;
  const h = titleH + top + chh * 2 + gapY + (note ? 30 : 0) + 10;

  const parts: string[] = [...titleBlock(title)];
  const xs = [padL + 8, padL + 8 + cw + gapX];
  colLabels.forEach((lab: string, c: number) => parts.push(text(xs[c] + cw / 2, titleH + 50, fitText(lab, cw - 8, T.fontSmall), 't-small')));
  rowLabels.forEach((lab, r: number) => {
    parts.push(text(padL, titleH + top + r * (chh + gapY) + chh / 2 - 2, lab.label, 't-key', 'end'));
    if (lab.sub) parts.push(text(padL, titleH + top + r * (chh + gapY) + chh / 2 + 15, lab.sub, 't-tiny', 'end'));
  });

  cells.forEach((cell, idx: number) => {
    const x = xs[idx % 2];
    const y = titleH + top + Math.floor(idx / 2) * (chh + gapY);
    const t = TONE[cell.tone || 'neutral'] || TONE.neutral;
    parts.push(rect(x, y, cw, chh, { r: 11, fill: t.soft, stroke: t.color, sw: cell.tone === 'warn' ? 1.8 : 1.3 }));

    if (cell.icon && cell.icon.kind === 'target') {
      const cx = x + 48;
      const cy = y + chh / 2;
      parts.push(`<circle cx="${cx}" cy="${cy}" r="30" fill="${T.surface}" stroke="${T.line}" stroke-width="${T.stroke}"/>`);
      parts.push(`<circle cx="${cx}" cy="${cy}" r="19" fill="none" stroke="${T.line}" stroke-width="1"/>`);
      parts.push(`<circle cx="${cx}" cy="${cy}" r="8" fill="none" stroke="${t.color}" stroke-width="1.2"/>`);
      for (const d of cell.icon.dots || []) {
        parts.push(`<circle cx="${cx + d[0]}" cy="${cy + d[1]}" r="3" fill="${t.color}" opacity=".9"/>`);
      }
    }

    const tx = x + 96;
    parts.push(text(tx, y + 30, cell.title || '', 't-key', 'start', `fill="${t.color}"`));
    (cell.body || []).forEach((ln: string, i: number) => parts.push(text(tx, y + 52 + i * 18, ln, 't-small', 'start')));
  });

  if (note) parts.push(text(12, h - 8, note, 't-small', 'start'));
  return { svg: wrap(parts.join('\n'), W, h), width: W, height: h };
}
