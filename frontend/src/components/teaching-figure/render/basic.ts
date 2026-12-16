/**
 * 基础图型：网格（grid）与棋盘（board）。
 */
import type { RenderedFigure } from './shared'
import { T, est, esc, color, dash, tint, wrap, rect, text, titleBlock, arrow, wrapLines, fitText } from './shared'

/* ---------------- 一、网格（二维排布，每格是内容） ---------------- */

/**
 * 各图型的输入形状（2026-10-30 类型化）：spec 来自后端 JSON、天然松散，
 * 做法是「已知字段按渲染实际用法具体化，其余保持 unknown」。叶子字段大量走
 * esc/est/text 这类 unknown 入参（不引入任何新的运行时收窄），只有进算术、
 * Map 键、白名单索引（TONE/GLYPH）的字段才收成 number/string。
 */
type GridCell = {
  r?: number;
  c?: number;
  text?: unknown;
  mask?: unknown;
  ghost?: unknown;
  hl?: unknown;
  mark?: unknown;
  markColor?: unknown;
};

export type GridSpec = {
  title?: string;
  cells?: GridCell[];
  rows: number;
  cols: number;
  rowLabels?: string[];
  colLabels?: string[];
  note?: string;
  focus?: { row?: number; col?: number };
};

export function renderGrid({ title, cells = [], rows, cols, rowLabels = [], colLabels = [], note, focus }: GridSpec): RenderedFigure {
  const labelW = rowLabels.length ? Math.max(44, Math.ceil(Math.max(...rowLabels.map((l: string) => est(l, 12)))) + 16) : 0;
  const headH = colLabels.length ? 30 : 0;
  const titleH = title ? T.fontTitle + 18 : 0;

  let maxText = 0;
  for (const c of cells) maxText = Math.max(maxText, est(c.text ?? '', T.fontBody));
  const ch = 40;
  /** 列宽要同时容下格内文字与列标题；标题再长也有上限，超出走省略号（否则两列标题会压在一起） */
  const colWArr = Array.from({ length: cols }, (_: unknown, c: number) => {
    const lab = colLabels[c] ? Math.min(Math.ceil(est(colLabels[c], T.fontSmall)) + 14, 200) : 0;
    return Math.max(56, Math.ceil(maxText) + 26, lab);
  });
  const colWAt = (c: number) => colWArr[c] ?? colWArr[0] ?? 56;
  const colX = (c: number) => {
    let x = 0;
    for (let i = 0; i < c; i++) x += colWAt(i);
    return x;
  };
  const colsTotalW = colX(cols);

  const gridW = labelW + colsTotalW + 24;
  const titleW = title ? 12 + est(title, T.fontTitle) + 16 : 0;
  const noteLines = note ? wrapLines(note, 620, T.fontSmall) : [];
  const noteW = noteLines.length ? Math.max(...noteLines.map((l: string) => est(l, T.fontSmall))) + 24 : 0;
  const w = Math.ceil(Math.max(gridW, titleW, noteW));
  const h = titleH + headH + rows * ch + (noteLines.length ? noteLines.length * 18 + 8 : 0) + 12;

  const ox = Math.round((w - gridW) / 2) + 12 + labelW;
  const oy = 12 + titleH + headH;
  const map = new Map(cells.map((c) => [`${c.r},${c.c}`, c]));
  const parts: string[] = [...titleBlock(title)];
  const focusRow = Number.isInteger(focus?.row) ? focus?.row ?? null : null;
  const focusCol = Number.isInteger(focus?.col) ? focus?.col ?? null : null;

  colLabels.forEach((lab: string, c: number) => {
    const cwi = colWAt(c);
    const isFocus = focusCol === c;
    parts.push(
      text(
        ox + colX(c) + cwi / 2,
        12 + titleH + 19,
        fitText(lab, cwi - 8, T.fontSmall),
        isFocus ? 't-key' : 't-small',
        'middle',
        isFocus ? `fill="${T.accentInk}"` : '',
      ),
    );
  });
  rowLabels.forEach((lab: string, r: number) => {
    const isFocus = focusRow === r;
    parts.push(
      text(ox - 10, oy + r * ch + ch / 2 + 4, lab, isFocus ? 't-key' : 't-small', 'end', isFocus ? `fill="${T.accentInk}"` : ''),
    );
  });

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const cell = map.get(`${r},${c}`);
      const cwi = colWAt(c);
      const x = ox + colX(c);
      const y = oy + r * ch;
      const isFocus = (focusRow !== null && focusRow === r) || (focusCol !== null && focusCol === c);
      const hasFocus = focusRow !== null || focusCol !== null;
      let fill = T.surface;
      let stroke = T.line;
      let dashAttr = '';
      let txtColor = hasFocus && !isFocus ? T.muted : T.ink;
      if (cell?.mask) {
        fill = T.surface;
        stroke = tint(T.accent, 0.45);
        dashAttr = '5 4';
      }
      if (cell?.ghost) {
        fill = T.soft;
        stroke = T.line;
        dashAttr = '4 3';
        txtColor = T.faint;
      }
      if (cell?.hl === 'accent') fill = T.accentSoft;
      if (cell?.hl === 'warn') fill = T.warnSoft;
      if (cell?.hl === 'ok') fill = T.okSoft;
      if (isFocus && !cell?.mask) fill = cell?.hl ? fill : tint(T.accent, 0.07);
      parts.push(rect(x + 1.5, y + 1.5, cwi - 3, ch - 3, { r: 7, fill, stroke, sw: isFocus ? T.strokeStrong : T.stroke, dash: dashAttr }));
      if (isFocus) {
        parts.push(`<rect x="${x + 1.5}" y="${y + 5}" width="3" height="${ch - 10}" rx="1.5" fill="${T.accent}"/>`);
      }
      if (cell?.mask) {
        parts.push(
          `<text x="${x + cwi / 2}" y="${y + ch / 2 + 4.5}" text-anchor="middle" style="font-size:${T.fontSmall}px;fill:${T.accent}">待你回答</text>`,
        );
      } else if (cell?.text) {
        parts.push(
          `<text x="${x + cwi / 2}" y="${y + ch / 2 + 4.5}" class="${isFocus ? 't-key' : 't-label'}" text-anchor="middle" fill="${txtColor}">${esc(
            cell.text,
          )}</text>`,
        );
      }
      if (cell?.mark) {
        parts.push(text(x + cwi - 8, y + 14, cell.mark, 't-tiny', 'end', `fill="${color(cell.markColor, T.warn)}"`));
      }
    }
  }
  noteLines.forEach((ln: string, i: number) => {
    parts.push(text(12, oy + rows * ch + 20 + i * 18, ln, 't-small', 'start'));
  });

  return { svg: wrap(parts.join('\n'), w, h), width: w, height: h };
}

/* ---------------- 二、棋盘（二维空间） ---------------- */

const GLYPH: Record<string, string> = {
  R: '车',
  N: '马',
  B: '象',
  A: '士',
  K: '将',
  C: '炮',
  P: '卒',
  r: '车',
  n: '马',
  b: '相',
  a: '仕',
  k: '帅',
  c: '炮',
  p: '兵',
};

type BoardPoint = { col: number; rank: number };
type BoardPiece = { col: number; rank: number; key: string; hl?: unknown };
type BoardFile = { col: number; label?: unknown; tone?: unknown };
type BoardArrow = {
  a1?: BoardPoint;
  a2?: BoardPoint;
  label?: unknown;
  tone?: unknown;
  dash?: unknown;
  col: number;
  from: number;
  to: number;
  side?: unknown;
};
type BoardMark = { col: number; rank: number; color?: unknown };

export type BoardSpec = {
  title?: string;
  pieces?: BoardPiece[];
  files?: BoardFile[];
  arrows?: BoardArrow[];
  marks?: BoardMark[];
  note?: string;
  size?: number;
  panelLabel?: string;
};

export function renderBoard({ title, pieces = [], files = [], arrows = [], marks = [], note, size = 46, panelLabel }: BoardSpec): RenderedFigure {
  const padL = 30;
  const padR = 30;
  const sizeCjk = T.fontSmall;
  const headH = title || panelLabel ? T.fontTitle + 20 : 10;
  const padT = headH + Math.round(size * 0.52) + 8;
  const bottomLabelExtra = (arrows || []).some(
    (a) => a.a1 && a.a2 && a.a1.rank === a.a2.rank && Math.max(a.a1.rank, a.a2.rank) >= 8 && a.label,
  )
    ? 34
    : 0;
  const padB = 26 + bottomLabelExtra;

  const boardW = padL + 8 * size + padR;
  const titleW = title ? 12 + est(title, T.fontTitle) + 14 : 0;
  const panelW = panelLabel ? est(panelLabel, T.fontMicro) + 16 + 14 : 0;
  const w0 = Math.max(boardW, titleW + panelW);
  const noteLines = note ? wrapLines(note, Math.max(360, w0 - 24), sizeCjk) : [];
  const noteW = noteLines.length ? Math.max(...noteLines.map((l: string) => est(l, sizeCjk))) + 24 : 0;
  const w = Math.ceil(Math.max(w0, noteW));
  const boardX = Math.round((w - 8 * size) / 2);
  const h = padT + 9 * size + padB + (noteLines.length ? noteLines.length * 17 + 8 : 0);

  const at = (col: number, rank: number) => ({ x: boardX + col * size, y: padT + rank * size });

  const parts: string[] = [...titleBlock(title)];
  if (panelLabel) {
    parts.push(
      `<rect x="${w - 12 - est(panelLabel, T.fontMicro) - 16}" y="8" width="${est(panelLabel, T.fontMicro) + 16}" height="18" rx="9" fill="${T.accentSoft}"/>`,
      text(w - 12 - 8, 21, panelLabel, 't-tiny', 'end', `fill="${T.accentInk}"`),
    );
  }

  for (const f of files) {
    const x = at(f.col, 0).x;
    const fill = f.tone === 'warn' ? tint(T.warn, 0.1) : f.tone === 'ok' ? tint(T.ok, 0.1) : tint(T.accent, 0.09);
    parts.push(`<rect x="${x - size / 2}" y="${padT - size / 2}" width="${size}" height="${9 * size}" fill="${fill}"/>`);
    if (f.label) {
      parts.push(
        text(x, padT - size / 2 - 6, f.label, 't-tiny', 'middle', `fill="${f.tone === 'warn' ? T.warn : T.accent}"`),
      );
    }
  }

  for (let r = 0; r <= 9; r++) {
    const a = at(0, r);
    const b = at(8, r);
    parts.push(`<line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" stroke="${T.line}" stroke-width="${T.stroke}"/>`);
  }
  for (let c = 0; c <= 8; c++) {
    const a = at(c, 0);
    const b = at(c, 9);
    parts.push(`<line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" stroke="${T.line}" stroke-width="${T.stroke}"/>`);
  }
  const riverTop = at(0, 4).y;
  const riverBottom = at(0, 5).y;
  parts.push(`<rect x="${at(0, 4).x}" y="${riverTop + 1}" width="${8 * size}" height="${size - 2}" fill="${T.surface}"/>`);
  parts.push(`<line x1="${at(0, 4).x}" y1="${riverTop}" x2="${at(8, 4).x}" y2="${riverTop}" stroke="${T.line}" stroke-width="${T.stroke}"/>`);
  parts.push(`<line x1="${at(0, 5).x}" y1="${riverBottom}" x2="${at(8, 5).x}" y2="${riverBottom}" stroke="${T.line}" stroke-width="${T.stroke}"/>`);
  parts.push(text(at(2, 0).x, riverTop + size / 2 + 4, '楚 河', 't-tiny', 'middle', `fill="${T.faint}"`));
  parts.push(text(at(6, 0).x, riverTop + size / 2 + 4, '汉 界', 't-tiny', 'middle', `fill="${T.faint}"`));

  const diag = (c1: number, r1: number, c2: number, r2: number) => {
    const a = at(c1, r1);
    const b = at(c2, r2);
    parts.push(`<line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" stroke="${T.line}" stroke-width="${T.stroke}"/>`);
  };
  diag(3, 0, 5, 2);
  diag(5, 0, 3, 2);
  diag(3, 7, 5, 9);
  diag(5, 7, 3, 9);

  for (const a of arrows) {
    const strokeColor = a.tone === 'warn' ? T.warn : a.tone === 'ok' ? T.ok : T.accent;
    if (a.a1 && a.a2) {
      const p1 = at(a.a1.col, a.a1.rank);
      const p2 = at(a.a2.col, a.a2.rank);
      const horiz = a.a1.rank === a.a2.rank;
      const dx = p2.x - p1.x;
      const dy = p2.y - p1.y;
      const len = Math.hypot(dx, dy) || 1;
      const adjacent = len < size * 1.5;
      const shrink = adjacent ? size * 0.18 : size * 0.46;
      const x1 = p1.x + (dx / len) * shrink;
      const y1 = p1.y + (dy / len) * shrink;
      const x2 = p2.x - (dx / len) * shrink;
      const y2 = p2.y - (dy / len) * shrink;
      const curve = adjacent ? { cx: (x1 + x2) / 2, cy: Math.min(y1, y2) - size * 0.9 } : null;
      parts.push(arrow(x1, y1, x2, y2, { color: strokeColor, dash: dash(a.dash) || '6 4', sw: 2, curve }));
      if (a.label) {
        const lw = est(a.label, T.fontMicro) + 12;
        const mx = (x1 + x2) / 2;
        const my = (y1 + y2) / 2;
        const bottomRows = Math.max(a.a1.rank, a.a2.rank) >= 8;
        let lx = mx;
        let ly = horiz ? (bottomRows ? my + 26 : my - 16) : my;
        if (adjacent) ly = Math.max(y1, y2) + 30;
        if (!horiz) lx = mx + size * 0.7 + lw / 2;
        if (lx - lw / 2 < 8) lx = mx + size * 0.7 + lw / 2;
        if (lx + lw / 2 > w - 8) lx = mx - size * 0.7 - lw / 2;
        parts.push(
          `<rect x="${lx - lw / 2}" y="${ly - 9}" width="${lw}" height="18" rx="5" fill="${T.surface}" stroke="${strokeColor}" stroke-opacity=".45"/>`,
          text(lx, ly + 4, a.label, 't-tiny', 'middle', `fill="${strokeColor}"`),
        );
      }
      continue;
    }
    const x = at(a.col, 0).x;
    const y1 = at(a.col, a.from).y;
    const y2 = at(a.col, a.to).y;
    parts.push(arrow(x, y1 - size * 0.28, x, y2 + size * 0.28, { color: strokeColor, dash: dash(a.dash) || '6 4', sw: 2 }));
    if (a.label) {
      const ly = (y1 + y2) / 2;
      const lw = est(a.label, T.fontMicro) + 12;
      const right = x + size * 0.62 + lw / 2;
      let lx = a.side === 'left' ? x - size * 0.62 - lw / 2 : right;
      if (a.side !== 'left' && right + lw / 2 > w - 10) lx = x - size * 0.62 - lw / 2;
      if (lx - lw / 2 < 8 || lx + lw / 2 > w - 8) lx = x;
      parts.push(
        `<rect x="${lx - lw / 2}" y="${ly - 9}" width="${lw}" height="18" rx="5" fill="${T.surface}" stroke="${strokeColor}" stroke-opacity=".45"/>`,
        text(lx, ly + 4, a.label, 't-tiny', 'middle', `fill="${strokeColor}"`),
      );
    }
  }

  for (const m of marks || []) {
    const p = at(m.col, m.rank);
    parts.push(
      `<circle cx="${p.x}" cy="${p.y}" r="${size * 0.44}" fill="none" stroke="${color(m.color, T.warn)}" stroke-width="2" stroke-dasharray="4 3"/>`,
    );
  }

  for (const pc of pieces) {
    const p = at(pc.col, pc.rank);
    const red = pc.key === pc.key.toLowerCase();
    const fill = pc.hl === 'warn' ? T.warnSoft : pc.hl === 'accent' ? T.accentSoft : T.surface;
    const stroke = red ? '#b02a2a' : '#23283a';
    parts.push(`<circle cx="${p.x}" cy="${p.y}" r="${size * 0.4}" fill="${fill}" stroke="${stroke}" stroke-width="1.6"/>`);
    parts.push(
      `<text x="${p.x}" y="${p.y + size * 0.13}" text-anchor="middle" fill="${stroke}" style="font-size:${Math.round(
        size * 0.42,
      )}px;font-weight:650">${GLYPH[pc.key] || ''}</text>`,
    );
  }

  noteLines.forEach((ln: string, i: number) => {
    parts.push(text(12, padT + 9 * size + size * 0.5 + 16 + bottomLabelExtra + i * 17, ln, 't-small', 'start'));
  });

  return { svg: wrap(parts.join('\n'), w, h), width: w, height: h };
}
