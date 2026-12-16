/**
 * 对照表图型（matrix）：glyph / text / stacked 三种落版。
 */
import type { RenderedFigure } from './shared'
import { T, hostW, est, color, tint, wrap, rect, text, titleBlock, wrapLines, balancedWrap, fitText } from './shared'

/* ---------------- 六、对照表（2D 命中矩阵） ---------------- */

type MatrixCell = { r?: number; c?: number; tone?: string; t?: unknown };
type MatrixLegendItem = { text?: unknown; fill?: unknown; stroke?: unknown };

export type MatrixSpec = {
  title?: string;
  rowLabels: string[];
  colLabels: string[];
  cells: MatrixCell[];
  note?: string;
  legend?: MatrixLegendItem[];
  focus?: { row?: number; col?: number };
  /**
   * 本段正在讲的板书行（课堂阶段协议 · 信号化）：前端按当前 build 段号从 rowSegments 推出，
   * 只做视觉强调（底色 + 左侧强调轨），不改任何内容。与 focus.row 并行存在：
   * focus 是「老师这轮指的某个坐标」，activeRows 是「这一段讲到哪几行」。
   */
  activeRows?: number[];
  /** 按段露出（课堂阶段协议）：false = 这一行还没讲到，画成空的虚线槽，不出格子内容 */
  rowRevealed?: unknown;
};

const MATRIX_COL_MIN = 96;
const MATRIX_COL_MAX = 216;
const MATRIX_CELL_PAD_X = 9;
const MATRIX_CELL_PAD_Y = 7;
const MATRIX_LINE_H = 18;
const MATRIX_PENDING_TEXT = '还没讲到';

const cellText = (cell: MatrixCell | undefined): string => (typeof cell?.t === 'string' ? cell.t.trim() : '');

/** key 的原义是「关键」：此前画成 ≡（两边同一项），学生读到的是一屏等号 */
function matrixGlyph(tone: string | undefined): string {
  return tone === 'hit' ? '√' : tone === 'miss' ? '—' : tone === 'dup' ? '叠' : tone === 'key' ? '◆' : '';
}

/** 每一行是否已露出；没有分段信息（存量板）时全部视为已露出 */
function rowRevealFlags(rowRevealed: unknown, rows: number): boolean[] {
  const flags = Array.isArray(rowRevealed) ? (rowRevealed as unknown[]) : [];
  return Array.from({ length: rows }, (_, r) => flags[r] !== false);
}

/** 没露出的行：整行一条虚线空槽 + 一句说明（格子内容此时不在 spec 里，不会漏画） */
function matrixPendingRow(x: number, y: number, width: number, height: number): string[] {
  return [
    rect(x, y + 4, width, height - 8, { r: 6, fill: 'none', stroke: T.line, dash: '6 4' }),
    text(x + width / 2, y + height / 2 + 4, MATRIX_PENDING_TEXT, 't-small', 'middle', `fill="${T.faint}"`),
  ];
}

/**
 * matrix（2026-11-26 课堂阶段协议起承担「整课板书」）：两条路径。
 *  - 纯符号矩阵（√/—/叠/◆）：逐轮配图时代的对账判定，版式不变；
 *  - 带文字的对照表：板书的主体形态——列宽按内容、格子内折行；宿主放不下时每行一张卡竖排。
 * 两条路径都认 rowRevealed：没讲到的行是虚线空槽（点名阶段整块板就是「行列名 + 空槽」的骨架）。
 * 骨架态（格子全空）也要走对照表路径：按 rowRevealed 是否存在来判，不能按「有没有文字」判——
 * 否则手机上的骨架态会被当成符号矩阵退回横表，右侧整块被裁掉。
 */
export function renderMatrix(spec: MatrixSpec, targetWidth?: number): RenderedFigure | null {
  if (!Array.isArray(spec.rowLabels) || !spec.rowLabels.length || !Array.isArray(spec.colLabels) || !spec.colLabels.length) return null;
  return spec.cells.some((cell) => cellText(cell)) || Array.isArray(spec.rowRevealed)
    ? renderMatrixText(spec, targetWidth)
    : renderMatrixGlyph(spec);
}

function renderMatrixGlyph({ title, rowLabels, colLabels, cells, note, legend = [], focus, rowRevealed, activeRows = [] }: MatrixSpec): RenderedFigure {
  const labelW = Math.max(...rowLabels.map((l: string) => est(l, 12))) + 22;
  /** 列宽先看清列标题要多少（8 字以上按 94px 就装不下），再夹在 94–190 之间 */
  const cwLabel = colLabels.reduce(
    (m: number, l: string) => Math.max(m, Math.ceil(Math.max(...String(l).split('\n').map((x: string) => est(x, T.fontSmall)))) + 14),
    0,
  );
  const cw = Math.max(94, Math.min(190, cwLabel));
  const ch = 36;
  const headH = 42;
  const revealed = rowRevealFlags(rowRevealed, rowLabels.length);

  // 符号没有图例学生只能猜（实录：≡ 被读成等号）；模型没给图例时按实际用到的符号补一行
  const glyphLegend = legend.length === 0
    ? [['hit', '√ 有'], ['miss', '— 无'], ['dup', '叠 重复'], ['key', '◆ 关键']]
      .filter(([tone]) => cells.some((cell) => cell.tone === tone))
      .map(([, label]) => label as string)
      .join('　　')
    : '';
  const hasLegend = legend.length > 0 || !!glyphLegend;

  const matrixW = 14 + labelW + colLabels.length * cw + 14;
  const titleW = title ? 12 + est(title, T.fontTitle) + 12 : 0;
  const noteW = note ? 12 + est(note, T.fontSmall) + 12 : 0;
  const legendW = legend.reduce((sum: number, l: MatrixLegendItem) => sum + 15 + est(l.text, T.fontMicro) + 16, 12);
  const w = Math.ceil(Math.max(matrixW, titleW, noteW, legendW));

  const h = (title ? T.fontTitle + 18 : 0) + headH + rowLabels.length * ch + 26 + (note ? 22 : 0) + (hasLegend ? 22 : 0);

  const parts: string[] = [];
  let oy = 0;
  if (title) {
    parts.push(...titleBlock(title));
    oy = T.fontTitle + 18;
  }

  const ox = Math.round((w - matrixW) / 2) + 14;
  const focusRow = Number.isInteger(focus?.row) ? focus?.row ?? null : null;
  const focusCol = Number.isInteger(focus?.col) ? focus?.col ?? null : null;

  // 焦点行/列：表头用强调色 + 底色 + 左侧强调轨；非焦点文字降为次级色（层次靠「退后」，不靠加大）
  if (focusRow !== null) {
    parts.push(
      `<rect x="${ox}" y="${oy + headH + focusRow * ch}" width="${labelW + colLabels.length * cw}" height="${ch}" fill="${tint(
        T.accent,
        0.06,
      )}"/>`,
    );
    parts.push(
      `<rect x="${ox - labelW}" y="${oy + headH + focusRow * ch + 4}" width="3" height="${ch - 8}" rx="1.5" fill="${T.accent}"/>`,
    );
  }
  if (focusCol !== null) {
    parts.push(
      `<rect x="${ox + labelW + focusCol * cw}" y="${oy + headH - 8}" width="${cw}" height="${rowLabels.length * ch + 8}" fill="${tint(
        T.accent,
        0.06,
      )}"/>`,
    );
  }
  // 当前段正在讲的行（信号化，d≈0.46）：比焦点弱一档的底色 + 左侧轨，讲完自动换到下一行
  for (const r of activeRows) {
    if (!Number.isInteger(r) || r < 0 || r >= rowLabels.length || r === focusRow || !revealed[r]) continue;
    parts.push(`<rect x="${ox}" y="${oy + headH + r * ch}" width="${labelW + colLabels.length * cw}" height="${ch}" fill="${tint(T.accent, 0.09)}"/>`);
    parts.push(`<rect x="${ox - labelW}" y="${oy + headH + r * ch + 4}" width="3" height="${ch - 8}" rx="1.5" fill="${T.accent}"/>`);
  }

  const hasFocus = focusRow !== null || focusCol !== null;
  colLabels.forEach((lab: string, c: number) => {
    const cx = ox + labelW + c * cw + cw / 2;
    const lines = lab.split('\n');
    const isFocus = focusCol === c;
    lines.forEach((l: string, i: number) =>
      parts.push(
        text(cx, oy + 18 + i * 14, fitText(l, cw - 6, T.fontSmall), isFocus ? 't-key' : 't-small', 'middle', isFocus ? `fill="${T.accentInk}"` : ''),
      ),
    );
  });
  rowLabels.forEach((lab: string, r: number) => {
    const isFocus = focusRow === r;
    const dim = (hasFocus && !isFocus) || !revealed[r];
    parts.push(
      text(
        ox + labelW - 12,
        oy + headH + r * ch + ch / 2 + 4,
        lab,
        isFocus ? 't-key' : 't-label',
        'end',
        isFocus ? `fill="${T.accentInk}"` : dim ? `fill="${revealed[r] ? T.muted : T.faint}"` : '',
      ),
    );
  });

  const map = new Map(cells.map((c) => [`${c.r},${c.c}`, c]));
  for (let r = 0; r < rowLabels.length; r++) {
    const rowY = oy + headH + r * ch;
    if (!revealed[r]) {
      parts.push(...matrixPendingRow(ox + labelW, rowY, colLabels.length * cw, ch));
      continue;
    }
    for (let c = 0; c < colLabels.length; c++) {
      const cell = map.get(`${r},${c}`);
      const x = ox + labelW + c * cw;
      const tone = cell?.tone;
      const fill =
        tone === 'hit' ? T.okSoft : tone === 'miss' ? T.soft : tone === 'dup' ? T.warnSoft : tone === 'key' ? T.accentSoft : T.surface;
      const stroke = tone === 'hit' ? tint(T.ok, 0.35) : tone === 'dup' ? tint(T.warn, 0.35) : tone === 'key' ? tint(T.accent, 0.35) : T.line;
      parts.push(rect(x + 2, rowY + 2, cw - 4, ch - 4, { r: 6, fill, stroke, sw: T.stroke }));
      const glyph = matrixGlyph(tone);
      if (glyph) {
        const gcolor = tone === 'hit' ? T.ok : tone === 'dup' ? T.warn : tone === 'key' ? T.accent : T.faint;
        parts.push(
          `<text x="${x + cw / 2}" y="${rowY + ch / 2 + 5}" text-anchor="middle" style="font-size:${T.fontBody}px;font-weight:600;fill:${gcolor}">${glyph}</text>`,
        );
      }
    }
  }

  const ly = h - 8;
  if (note) parts.push(text(12, h - (hasLegend ? 26 : 8), note, 't-small', 'start'));
  if (legend.length) {
    let lx = 12;
    for (const l of legend) {
      parts.push(
        `<rect x="${lx}" y="${ly - 9}" width="10" height="10" rx="3" fill="${color(l.fill, T.surface)}" stroke="${color(l.stroke, T.lineStrong)}" stroke-width="1"/>`,
      );
      parts.push(text(lx + 15, ly, l.text, 't-tiny', 'start'));
      lx += 15 + est(l.text, T.fontMicro) + 16;
    }
  } else if (glyphLegend) {
    parts.push(text(12, ly, glyphLegend, 't-tiny', 'start', `fill="${T.muted}"`));
  }

  return { svg: wrap(parts.join('\n'), w, h), width: w, height: h };
}

/**
 * 带文字的对照表（整课板书的主体形态）。
 * 版式判据全部由内容算出：列宽 = max(列标题, 该列最长一格)，夹在 96–216；行高 = 该行最多折了几行。
 * 宿主比自然宽还窄时转竖排（renderMatrixStacked）——同一份内容，不让学生横向滚动着读板书。
 */
function renderMatrixText(spec: MatrixSpec, targetWidth?: number): RenderedFigure | null {
  const { title, rowLabels, colLabels, cells, note } = spec;
  const revealed = rowRevealFlags(spec.rowRevealed, rowLabels.length);

  const labelW = Math.max(...rowLabels.map((label: string) => est(label, T.fontBody))) + 22;
  const headW = (label: string): number =>
    Math.ceil(Math.max(...String(label).split('\n').map((line: string) => est(line, T.fontSmall)))) + 14;
  const colW = colLabels.map((_: string, c: number) => {
    const widest = cells.reduce(
      (max, cell) => (Number(cell.c) === c && cellText(cell)
        ? Math.max(max, est(cellText(cell), T.fontBody) + MATRIX_CELL_PAD_X * 2)
        : max),
      0,
    );
    return Math.max(MATRIX_COL_MIN, Math.min(MATRIX_COL_MAX, Math.max(headW(colLabels[c]), widest)));
  });
  const naturalW = 14 + labelW + colW.reduce((sum, width) => sum + width, 0) + 14;
  if (targetWidth && Math.round(targetWidth) < naturalW) {
    return renderMatrixStacked(spec, Math.max(264, Math.round(targetWidth)), revealed);
  }

  // 宽卡撑满：多出来的宽度按列均分（上限 1040，与其它图型一致）
  const W = Math.ceil(hostW(targetWidth, naturalW, 1040));
  const stretch = Math.max(0, Math.floor((W - naturalW) / colW.length));
  const cols = colW.map((width) => width + stretch);
  const colX = cols.map((_: number, c: number) => cols.slice(0, c).reduce((sum, width) => sum + width, 0));
  const gridW = cols.reduce((sum, width) => sum + width, 0);

  const headH = 42;
  const cellAt = (r: number, c: number): MatrixCell | undefined => cells.find((cell) => Number(cell.r) === r && Number(cell.c) === c);
  /* 宽表不截断格子（2026-12-05 课堂走查）：横表是学生对照讲解看的那一份，
     此前统一 `.slice(0, 4)` 把「原句依据」这类长格切成 4 行后**静默丢掉尾巴**，
     既没省略号也看不出被裁，学生照着板读会发现原话少了一截。改为行高跟着内容长，
     列宽已按内容算（MATRIX_COL_MAX），再长就靠灯箱横向滚动承接。 */
  const cellLines = rowLabels.map((_: string, r: number) =>
    cols.map((_: number, c: number) => {
      const value = cellText(cellAt(r, c));
      return value ? wrapLines(value, cols[c] - 4 - MATRIX_CELL_PAD_X * 2, T.fontBody) : [];
    }));
  const rowH = rowLabels.map((_: string, r: number) => (revealed[r]
    ? Math.max(40, Math.max(0, ...cellLines[r].map((lines) => lines.length)) * MATRIX_LINE_H + MATRIX_CELL_PAD_Y * 2)
    : 40));
  const rowY = rowH.map((_: number, r: number) => rowH.slice(0, r).reduce((sum, height) => sum + height, 0));

  const titleH = title ? T.fontTitle + 18 : 0;
  const titleW = title ? 24 + est(title, T.fontTitle) : 0;
  const w = Math.ceil(Math.max(W, titleW));
  const noteLines = note ? balancedWrap(note, w - 24, T.fontSmall) : [];
  const h = Math.ceil(titleH + headH + rowH.reduce((sum, height) => sum + height, 0) + 10 + (noteLines.length ? noteLines.length * 16 + 6 : 0));

  const parts: string[] = [...titleBlock(title)];
  const ox = 14;
  const bodyTop = titleH + headH;
  const focusRow = Number.isInteger(spec.focus?.row) ? spec.focus?.row ?? null : null;
  const focusCol = Number.isInteger(spec.focus?.col) ? spec.focus?.col ?? null : null;
  const activeRowSet = new Set((Array.isArray(spec.activeRows) ? spec.activeRows : []).filter((r) => Number.isInteger(r)));
  if (focusRow !== null && revealed[focusRow]) {
    parts.push(`<rect x="${ox}" y="${bodyTop + rowY[focusRow]}" width="${labelW + gridW}" height="${rowH[focusRow]}" fill="${tint(T.accent, 0.06)}"/>`);
    parts.push(`<rect x="${ox - 3}" y="${bodyTop + rowY[focusRow] + 4}" width="3" height="${rowH[focusRow] - 8}" rx="1.5" fill="${T.accent}"/>`);
  }
  // 当前段正在讲的行：底色 + 左侧轨（信号化）。未露出的行不亮——它还没讲到。
  for (const r of activeRowSet) {
    if (!revealed[r] || r === focusRow || r < 0 || r >= rowLabels.length) continue;
    parts.push(`<rect x="${ox}" y="${bodyTop + rowY[r]}" width="${labelW + gridW}" height="${rowH[r]}" fill="${tint(T.accent, 0.09)}"/>`);
    parts.push(`<rect x="${ox - 3}" y="${bodyTop + rowY[r] + 4}" width="3" height="${rowH[r] - 8}" rx="1.5" fill="${T.accent}"/>`);
  }
  if (focusCol !== null) {
    parts.push(`<rect x="${ox + labelW + colX[focusCol]}" y="${bodyTop - 6}" width="${cols[focusCol]}" height="${rowH.reduce((sum, height) => sum + height, 0) + 6}" fill="${tint(T.accent, 0.06)}"/>`);
  }
  // 表头：列名居中；表头下一条细线把「列名」和「内容」分开
  colLabels.forEach((label: string, c: number) => {
    const cx = ox + labelW + colX[c] + cols[c] / 2;
    const isFocus = focusCol === c;
    String(label).split('\n').forEach((line: string, i: number) =>
      parts.push(text(cx, titleH + 24 + i * 14, fitText(line, cols[c] - 6, T.fontSmall), isFocus ? 't-key' : 't-small', 'middle', isFocus ? `fill="${T.accentInk}"` : '')),
    );
  });
  parts.push(`<line x1="${ox + labelW}" y1="${bodyTop - 6}" x2="${ox + labelW + gridW}" y2="${bodyTop - 6}" stroke="${T.line}" stroke-width="1"/>`);

  rowLabels.forEach((label: string, r: number) => {
    const isFocus = focusRow === r || (activeRowSet.has(r) && revealed[r]);
    parts.push(
      text(
        ox + labelW - 12,
        bodyTop + rowY[r] + rowH[r] / 2 + 4,
        label,
        isFocus ? 't-key' : 't-label',
        'end',
        isFocus ? `fill="${T.accentInk}"` : revealed[r] ? '' : `fill="${T.faint}"`,
      ),
    );
  });

  for (let r = 0; r < rowLabels.length; r++) {
    const top = bodyTop + rowY[r];
    if (!revealed[r]) {
      parts.push(...matrixPendingRow(ox + labelW, top, gridW, rowH[r]));
      continue;
    }
    for (let c = 0; c < colLabels.length; c++) {
      const cell = cellAt(r, c);
      const x = ox + labelW + colX[c];
      const tone = cell?.tone;
      const isKey = tone === 'key';
      const fill = isKey ? T.accentSoft : tone === 'hit' ? T.okSoft : tone === 'dup' ? T.warnSoft : T.surface;
      const stroke = isKey ? tint(T.accent, 0.35) : tone === 'hit' ? tint(T.ok, 0.35) : tone === 'dup' ? tint(T.warn, 0.35) : T.line;
      parts.push(rect(x + 2, top + 2, cols[c] - 4, rowH[r] - 4, { r: 6, fill, stroke, sw: T.stroke }));
      const ink = isKey ? T.accentInk : T.ink;
      const weight = isKey ? ' font-weight="600"' : '';
      const lines = cellLines[r][c];
      if (lines.length) {
        lines.forEach((line: string, i: number) =>
          parts.push(text(x + 2 + MATRIX_CELL_PAD_X, top + 2 + MATRIX_CELL_PAD_Y + 13 + i * MATRIX_LINE_H, line, 't-label', 'start', `fill="${ink}"${weight}`)),
        );
      } else {
        const glyph = matrixGlyph(tone);
        if (glyph) {
          parts.push(
            `<text x="${x + cols[c] / 2}" y="${top + rowH[r] / 2 + 5}" text-anchor="middle" style="font-size:${T.fontBody}px;font-weight:600;fill:${isKey ? T.accent : T.faint}">${glyph}</text>`,
          );
        }
      }
    }
  }

  if (noteLines.length) {
    const noteTop = bodyTop + rowH.reduce((sum, height) => sum + height, 0) + 18;
    noteLines.forEach((line: string, i: number) => parts.push(text(14, noteTop + i * 16, line, 't-small', 'start')));
  }

  return { svg: wrap(parts.join('\n'), w, h), width: w, height: h };
}

/**
 * 窄宿主（手机）上的对照表：每行一张卡——行名做卡头，格子里写「列名 内容」。
 * 和横表是同一份内容，只是把「列」折进每一行；没讲到的行是一张虚线空卡。
 */
function renderMatrixStacked(spec: MatrixSpec, width: number, revealed: boolean[]): RenderedFigure {
  const { title, rowLabels, colLabels, cells, note } = spec;
  const padX = 12;
  const labelColW = Math.max(
    72,
    Math.min(132, Math.ceil(Math.max(...colLabels.map((label: string) => est(label, T.fontSmall)))) + 12),
  );
  const valueW = width - padX * 2 - labelColW;
  const cardW = width - padX * 2;
  const headLines = rowLabels.map((label: string) => balancedWrap(label, cardW - 24, T.fontKey).slice(0, 2));
  const headH = headLines.map((lines: string[]) => 26 + (lines.length - 1) * (T.fontKey + 3));
  const cellAt = (r: number, c: number): MatrixCell | undefined => cells.find((cell) => Number(cell.r) === r && Number(cell.c) === c);
  const entries = rowLabels.map((_: string, r: number) =>
    (revealed[r] ? colLabels : []).map((colLabel: string, c: number) => {
      const cell = cellAt(r, c);
      const value = cellText(cell);
      return {
        colLabel,
        tone: cell?.tone,
        glyph: value ? '' : matrixGlyph(cell?.tone),
        lines: value ? balancedWrap(value, valueW - 8, T.fontBody).slice(0, 4) : [],
      };
    }));
  const bodyH = entries.map((list) => (list.length
    ? list.reduce((sum, entry) => sum + Math.max(MATRIX_LINE_H, entry.lines.length * MATRIX_LINE_H) + 6, 8)
    : 30));
  const gap = 10;
  const activeRowSet = new Set((Array.isArray(spec.activeRows) ? spec.activeRows : []).filter((r) => Number.isInteger(r)));
  // 标题折行（2026-11-28 移动端走查）：窄卡竖排时画布只有 ~264px，
  // 「三条竞业限制示例：补偿、期限、人员范围」323px 单行直出会被 SVG 视口
  // 裁掉末段（overflow:hidden）。竖排里行名/格值/脚注都过 balancedWrap，
  // 标题按同一口径折行（最多两行）；单行时几何与旧版完全一致。
  const titleLines = title ? balancedWrap(title, width - padX * 2, T.fontTitle).slice(0, 2) : [];
  const titleH = titleLines.length ? (titleLines.length - 1) * (T.fontTitle + 5) + T.fontTitle + 18 : 0;
  const cardsH = rowLabels.reduce((sum, _label, r) => sum + headH[r] + bodyH[r], 0) + Math.max(0, rowLabels.length - 1) * gap;
  const noteLines = note ? balancedWrap(note, width - 24, T.fontSmall) : [];
  const h = Math.ceil(titleH + cardsH + (noteLines.length ? noteLines.length * 16 + 16 : 12));

  const parts: string[] = titleLines.map((line, i) =>
    text(padX, T.fontTitle + 6 + i * (T.fontTitle + 5), line, 't-title', 'start'),
  );
  let top = titleH;
  rowLabels.forEach((_: string, r: number) => {
    const pending = !revealed[r];
    const cardH = headH[r] + bodyH[r];
    const active = activeRowSet.has(r) && !pending;
    parts.push(rect(padX, top, cardW, cardH, { r: T.radius, fill: pending ? 'none' : T.surface, stroke: active ? T.accent : T.line, sw: active ? 1.5 : 1, dash: pending ? '6 4' : '' }));
    // 卡头（行名）：强调色底；没讲到的行用中性底、次级字
    parts.push(rect(padX, top, cardW, headH[r], { r: T.radius, fill: pending ? T.soft : T.accentSoft, stroke: 'none', sw: 0 }));
    parts.push(`<rect x="${padX}" y="${top + headH[r] - 8}" width="${cardW}" height="8" fill="${pending ? T.soft : T.accentSoft}"/>`);
    headLines[r].forEach((line: string, i: number) =>
      parts.push(text(padX + 12, top + 18 + i * (T.fontKey + 3), line, 't-key', 'start', `fill="${pending ? T.muted : T.accentInk}"`)),
    );
    if (pending) {
      parts.push(text(padX + 12, top + headH[r] + 19, MATRIX_PENDING_TEXT, 't-small', 'start', `fill="${T.faint}"`));
    } else {
      let cursor = top + headH[r] + 8;
      for (const entry of entries[r]) {
        const lineCount = Math.max(1, entry.lines.length);
        const isKey = entry.tone === 'key';
        parts.push(text(padX + 12, cursor + 13, entry.colLabel, 't-small', 'start', `fill="${T.muted}"`));
        if (entry.lines.length) {
          entry.lines.forEach((line: string, i: number) =>
            parts.push(text(padX + 12 + labelColW, cursor + 13 + i * MATRIX_LINE_H, line, 't-label', 'start', `fill="${isKey ? T.accentInk : T.ink}"${isKey ? ' font-weight="600"' : ''}`)),
          );
        } else if (entry.glyph) {
          parts.push(
            `<text x="${padX + 12 + labelColW}" y="${cursor + 14}" style="font-size:${T.fontBody}px;font-weight:600;fill:${isKey ? T.accent : T.faint}">${entry.glyph}</text>`,
          );
        } else {
          parts.push(text(padX + 12 + labelColW, cursor + 13, '—', 't-small', 'start', `fill="${T.faint}"`));
        }
        cursor += Math.max(MATRIX_LINE_H, lineCount * MATRIX_LINE_H) + 6;
      }
    }
    top += cardH + gap;
  });

  if (noteLines.length) {
    noteLines.forEach((line: string, i: number) => parts.push(text(14, top + 8 + i * 16, line, 't-small', 'start')));
  }

  return { svg: wrap(parts.join('\n'), width, h), width, height: h };
}
