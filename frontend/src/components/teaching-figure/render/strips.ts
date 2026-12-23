/**
 * 并排正误对比（split-compare）与状态条带（state-strip）。
 */
import type { RenderedFigure } from './shared'
import { T, hostW, wrap, rect, text, titleBlock, balancedWrap } from './shared'

/**
 * split-compare（2026-10-26）：正误并排对比画布。
 * 布局：左右两栏「同一步的两种走法」行行对齐（行高按两栏取大统一，保证第 n 行对第 n 行），
 * 中缝 vs 圆片；delta.at 在两栏对应行加强调描边；底部一条分叉说明。
 *
 * `placeholder:'none'`（2026-10-27 减负口径）：这块板是参考板不是考卷，
 * 一侧缺行时不补「?」空框——否则白板又变成一张挂着问号的题。
 */
type SplitRow = { label?: unknown; sub?: unknown };
type SplitSide = { rows: SplitRow[]; tone: string; head?: unknown };
type SplitDelta = { at?: number; label?: unknown };

export type SplitCompareSpec = {
  title?: string;
  left: SplitSide;
  right: SplitSide;
  delta?: SplitDelta;
  placeholder?: string;
};

export function renderSplitCompare({ title, left, right, delta, placeholder }: SplitCompareSpec, targetWidth?: number): RenderedFigure | null {
  // 契约与归一化一致：两栏都必须有至少一行——空栏不是对比
  if (!left || !right || !Array.isArray(left.rows) || !left.rows.length || !Array.isArray(right.rows) || !right.rows.length) return null;
  // 宽卡撑满（外评 #2）：窄列把栏头/条目挤成单字折行
  const W = hostW(targetWidth, 620, 1040);
  const padX = 20;
  const titleH = title ? T.fontTitle + 20 : 6;
  const gapMid = 56;
  const colW = Math.round((W - padX * 2 - gapMid) / 2);
  // 栏头允许折两行（英语栏头「现在完成时 have finished」单行放不下，硬截会变成歧义半句）
  const headLinesOf = (col: SplitSide) => balancedWrap(String(col?.head ?? ''), colW - 24, T.fontKey).slice(0, 2);
  const headH = 12 + Math.max(1, headLinesOf(left).length, headLinesOf(right).length) * (T.fontKey + 3);
  const TONE: Record<string, { color: string; soft: string; ink: string }> = {
    ok: { color: T.ok, soft: T.okSoft, ink: T.ok },
    warn: { color: T.warn, soft: T.warnSoft, ink: T.warn },
    accent: { color: T.accent, soft: T.accentSoft, ink: T.accentInk },
    neutral: { color: T.muted, soft: T.soft, ink: T.muted },
  };
  const lt = TONE[left.tone] || TONE.warn;
  const rt = TONE[right.tone] || TONE.ok;
  const rowCount = Math.max(left.rows.length, right.rows.length);
  // 行高按两栏同一行取大（行行对齐是这张图的语义核心）：
  // label 可折三行（英文句子 40 字符放不进 238px 单行），sub 再占一行
  const labelWrap = (row?: SplitRow) => (row ? balancedWrap(String(row.label ?? ''), colW - 24, T.fontBody).slice(0, 3) : []);
  const subWrap = (row?: SplitRow) => (row && row.sub ? balancedWrap(row.sub, colW - 24, T.fontMicro).slice(0, 1) : []);
  const rowHs: number[] = [];
  for (let i = 0; i < rowCount; i += 1) {
    const a = left.rows[i];
    const b = right.rows[i];
    const labelLines = Math.max(1, labelWrap(a).length, labelWrap(b).length);
    const hasSub = Boolean((a && a.sub) || (b && b.sub));
    rowHs.push(Math.max(30, labelLines * 17 + (hasSub ? 14 : 0) + 12));
  }
  const bodyTop = titleH + headH + 10;
  const bodyH = rowHs.reduce((m, v) => m + v, 0) + 8;
  const deltaH = delta && delta.label ? 40 : 8;
  const h = bodyTop + bodyH + deltaH + 14;
  const parts: string[] = [...titleBlock(title)];
  const colTop = titleH + 6;

  const drawCol = (col: SplitSide, x: number, tone: { color: string; soft: string; ink: string }) => {
    parts.push(rect(x, colTop, colW, headH + bodyH + 4, { r: T.radius, fill: T.surface, stroke: T.line }));
    parts.push(rect(x, colTop, colW, headH, { r: T.radius, fill: tone.soft, stroke: 'none', sw: 0 }));
    // 圆角头部：盖一块矩形把下沿两个圆角补直
    parts.push('<rect x="' + x + '" y="' + (colTop + headH - 8) + '" width="' + colW + '" height="8" fill="' + tone.soft + '"/>');
    const hls = headLinesOf(col);
    hls.forEach((line, li) => {
      parts.push(text(x + colW / 2, colTop + 16 + li * (T.fontKey + 3), line, 't-key', 'middle', 'fill="' + tone.ink + '"'));
    });
    let y = bodyTop;
    for (let i = 0; i < rowCount; i += 1) {
      const row = col.rows[i];
      const rh = rowHs[i];
      const hi = delta && Number.isInteger(Number(delta.at)) && Number(delta.at) === i + 1;
      if (row) {
        // V7（外盲评：右栏 '?' 配绿色 ok 色调像「已完成」）：待填行一律中性虚线槽，不继承面板色
        const masked = String(row.label ?? '') === '?' || String(row.label ?? '') === '？';
        if (masked) {
          parts.push(rect(x + 6, y + 2, colW - 12, rh - 4, { r: 6, fill: 'none', stroke: T.faint, sw: 1.1, dash: '4 4' }));
          parts.push(text(x + colW / 2, y + rh / 2 + 5, '?', 't-label', 'middle', 'fill="' + T.faint + '"'));
        } else {
          if (hi) parts.push(rect(x + 6, y + 1, colW - 12, rh - 2, { r: 6, fill: tone.soft, stroke: tone.color, sw: 1.4 }));
          const lls = labelWrap(row);
          lls.forEach((line, li) => parts.push(text(x + 12, y + 18 + li * 17, line, 't-label', 'start', 'fill="' + T.ink + '"')));
          const sls = subWrap(row);
          sls.forEach((line) => parts.push(text(x + 12, y + 18 + lls.length * 17 + 2, line, 't-tiny', 'start', 'fill="' + T.muted + '"')));
        }
      } else {
        // V3 改造（外盲评：一侧只写一半/留白时行错位，分叉线指到空处）——缺行侧画
        // 「?」虚线空槽占位，行行对齐的语义不塌；学生要补的就是这一格。
        // 减负板（placeholder:'none'）不补：那是参考板，不是待填的卷子。
        if (placeholder !== 'none') {
          parts.push(rect(x + 6, y + 2, colW - 12, rh - 4, { r: 6, fill: 'none', stroke: T.faint, sw: 1.1, dash: '4 4' }));
          parts.push(text(x + colW / 2, y + rh / 2 + 5, '?', 't-label', 'middle', 'fill="' + T.faint + '"'));
        }
      }
      if (i > 0) parts.push('<line x1="' + (x + 10) + '" y1="' + y + '" x2="' + (x + colW - 10) + '" y2="' + y + '" stroke="' + T.line + '" stroke-width="0.8"/>');
      y += rh;
    }
  };

  drawCol(left, padX, lt);
  drawCol(right, W - padX - colW, rt);

  // 行对齐虚线（V2 改造，外盲评：左右卡片被读成两段独立文字）——第 n 行对第 n 行
  // 的连线就是「同一步的两种走法」这个语义本身；分叉行（delta.at）不画，让差异自己断开
  {
    let ry = bodyTop;
    for (let i = 0; i < rowCount; i += 1) {
      const midY = ry + rowHs[i] / 2;
      const isFork = delta && Number(delta.at) === i + 1;
      if (!isFork) {
        parts.push(`<line x1="${padX + colW + 6}" y1="${midY}" x2="${W - padX - colW - 6}" y2="${midY}" stroke="${T.line}" stroke-width="0.9" stroke-dasharray="3 4"/>`);
      }
      ry += rowHs[i];
    }
  }

  // 中缝 vs：同一动作的两种走法在此分岔
  const vsY = colTop + headH / 2;
  parts.push('<line x1="' + W / 2 + '" y1="' + (colTop + 8) + '" x2="' + W / 2 + '" y2="' + (vsY - 17) + '" stroke="' + T.line + '" stroke-width="1"/>');
  parts.push('<line x1="' + W / 2 + '" y1="' + (vsY + 17) + '" x2="' + W / 2 + '" y2="' + (colTop + headH + bodyH - 4) + '" stroke="' + T.line + '" stroke-width="1"/>');
  parts.push('<circle cx="' + W / 2 + '" cy="' + vsY + '" r="15" fill="' + T.surface + '" stroke="' + T.lineStrong + '" stroke-width="1.2"/>');
  parts.push(text(W / 2, vsY + 4, 'vs', 't-tiny', 'middle', 'fill="' + T.muted + '"'));

  if (delta && delta.label) {
    const dy = bodyTop + bodyH + 8;
    const lines = balancedWrap(String(delta.label), W - padX * 2 - 34, T.fontSmall);
    const boxH = Math.max(30, 12 + lines.length * 16);
    parts.push(rect(padX, dy, W - padX * 2, boxH, { r: 8, fill: T.accentSoft, stroke: 'none', sw: 0 }));
    parts.push('<path d="M' + (padX + 12) + ' ' + (dy + boxH / 2 - 5) + ' l8 5 l-8 5 Z" fill="' + T.accentInk + '"/>');
    lines.forEach((line, li) => parts.push(text(padX + 28, dy + 19 + li * 16, line, 't-small', 'start', 'fill="' + T.accentInk + '" font-weight="600"')));
  }
  return { svg: wrap(parts.join('\n'), W, h), width: W, height: h };
}

/**
 * state-strip（2026-10-26）：状态条带——不回头的进程分帧速写。
 * 布局：2~8 帧横排（上限与后端 normalizeStateStripSpec 对齐，2026-11-12 从 5 放宽，
 * 修复「八轮对话只显示五帧」的板书-任务不一致），帧间箭头「下一步」；每帧头部条 + 状态要点若干行（折行）。
 */
type StripFrame = { label?: unknown; tone: string; items?: unknown[] };

export type StateStripSpec = {
  title?: string;
  frames?: StripFrame[];
  note?: string;
  /** 按段露出（课堂阶段协议）：false = 这一帧还没讲到——帧名在、帧内状态还没出现 */
  frameRevealed?: unknown;
};

export function renderStateStrip(spec: StateStripSpec, targetWidth?: number): RenderedFigure | null {
  const { title, note, frameRevealed } = spec;
  const frames = spec.frames || [];
  if (!Array.isArray(frames) || frames.length < 2) return null;
  // 宽卡撑满（外评 #2）：620 塞进 1080 卡右侧全空、帧宽却只够单字折行
  const W = hostW(targetWidth, 620, 1040);
  const padX = 20;
  const titleH = title ? T.fontTitle + 20 : 6;
  const n = frames.length;
  // 按段露出（课堂阶段协议）：没讲到的帧保留帧名（学生先认识「有哪几步」），帧内状态讲到才出现
  const hasRevealMap = Array.isArray(frameRevealed);
  const revealFlags = hasRevealMap ? (frameRevealed as unknown[]) : [];
  const revealed = frames.map((_f, i: number) => revealFlags[i] !== false);
  // 窄宿主（手机）放不下横排条带：改为竖排——帧自上而下、箭头向下，同一份内容，不横向滚动
  if (targetWidth && Math.round(targetWidth) < 620) {
    return renderStateStripVertical({ title, note, frames, revealed }, Math.round(targetWidth));
  }
  // 帧多时间距收窄（>6 帧）：8 帧等分时 30px 间隙要吃掉 210px 宽度，帧宽只剩 ~98px，文字折行过碎
  const gap = n > 6 ? 16 : 30;
  const fw = Math.round((W - padX * 2 - (n - 1) * gap) / n);
  // 帧名可能比帧宽长（4 帧 × 年号/长地名时必超）：按帧宽折行，帧头高度随行数长高。
  // 不折行时标签会横穿相邻帧，并在右边缘被裁掉（2026-10-27 盲评实拍）。
  const labelLines: string[][] = frames.map((f) =>
    balancedWrap(String(f.label ?? ''), fw - 18, T.fontKey).slice(0, 2),
  );
  const maxLabelLines = Math.max(1, ...labelLines.map((ls) => ls.length));
  const headH = 10 + maxLabelLines * (T.fontKey + 3);
  const TONE: Record<string, { color: string; soft: string; ink: string }> = {
    ok: { color: T.ok, soft: T.okSoft, ink: T.ok },
    warn: { color: T.warn, soft: T.warnSoft, ink: T.warn },
    accent: { color: T.accent, soft: T.accentSoft, ink: T.accentInk },
    neutral: { color: T.muted, soft: T.soft, ink: T.muted },
  };
  // 每帧行数（items 折行后的总行数），帧高按最高帧对齐
  const frameLines: string[][] = frames.map((f) => {
    const items: string[] = Array.isArray(f.items) ? f.items.filter((x): x is string => typeof x === 'string' && Boolean(x.trim())).slice(0, 3) : [];
    const out: string[] = [];
    for (const it of items) {
      const lines = balancedWrap(it, fw - 20, T.fontSmall);
      // 每项最多 4 行：原先只留 2 行会把长条目直接截掉（2026-10-27 盲评：帧内文字断成半截句）
      out.push(...lines.slice(0, 4));
    }
    return out;
  });
  const maxLines = Math.max(1, ...frameLines.map((ls) => ls.length));
  const bodyH = maxLines * 17 + 12;
  const frameH = headH + bodyH + 8;
  const noteLines = note ? balancedWrap(note, W - padX * 2 - 8, T.fontSmall) : [];
  const noteH = noteLines.length ? 12 + noteLines.length * 16 : 0;
  const h = titleH + frameH + noteH + 30;
  const parts: string[] = [...titleBlock(title)];
  const top = titleH + 16;

  // 时基轨道（V2 改造，外盲评：帧框等大、读不出「推进」）：统一一条横轨，
  // 每帧一个进度点（已走过的实心、未走的空心），把「不回头」画在帧框之外
  const trackY = top - 10;
  {
    const x0 = padX + fw / 2;
    const x1 = padX + (n - 1) * (fw + gap) + fw / 2;
    parts.push(`<line x1="${x0}" y1="${trackY}" x2="${x1}" y2="${trackY}" stroke="${T.line}" stroke-width="1.2"/>`);
    for (let i = 0; i < n; i += 1) {
      const cx = padX + i * (fw + gap) + fw / 2;
      // 带露出图时进度点即进度：讲到的实心、没讲到的空心
      const solid = hasRevealMap ? revealed[i] : i === 0;
      parts.push(`<circle cx="${cx}" cy="${trackY}" r="4.5" fill="${solid ? T.accent : T.surface}" stroke="${solid ? T.accent : T.lineStrong}" stroke-width="1.4"/>`);
    }
  }

  frames.forEach((f, i: number) => {
    const pending = !revealed[i];
    const tone = pending ? TONE.neutral : TONE[f.tone] || TONE.neutral;
    const ink = pending ? T.muted : tone.ink;
    const soft = pending ? T.soft : tone.soft;
    const x = padX + i * (fw + gap);
    parts.push(rect(x, top, fw, frameH, { r: T.radius, fill: pending ? 'none' : T.surface, stroke: pending ? T.line : i === n - 1 ? T.lineStrong : T.line, dash: pending ? '6 4' : '' }));
    parts.push(rect(x, top, fw, headH, { r: T.radius, fill: soft, stroke: 'none', sw: 0 }));
    parts.push('<rect x="' + x + '" y="' + (top + headH - 8) + '" width="' + fw + '" height="8" fill="' + soft + '"/>');
    // 帧序号 + 帧名（帧名按帧宽折行，避免横穿相邻帧）
    parts.push(text(x + 10, top + 16, String(i + 1), 't-tiny', 'start', 'fill="' + ink + '" font-weight="700"'));
    labelLines[i].forEach((line, li) => {
      parts.push(
        text(x + fw / 2 + 5, top + 16 + li * (T.fontKey + 3), line, 't-key', 'middle', 'fill="' + ink + '"'),
      );
    });
    const ls = frameLines[i];
    ls.forEach((line, li) => parts.push(text(x + 10, top + headH + 20 + li * 17, line, 't-small', 'start', 'fill="' + T.ink + '"')));
    if (pending) parts.push(text(x + fw / 2, top + headH + bodyH / 2, '还没讲到', 't-small', 'middle', 'fill="' + T.faint + '"'));
    else if (!ls.length) parts.push(text(x + fw / 2, top + headH + bodyH / 2, '—', 't-small', 'middle', 'fill="' + T.faint + '"'));
    // 帧间箭头
    if (i < n - 1) {
      const ax1 = x + fw + 4;
      const ax2 = x + fw + gap - 4;
      const ay = top + frameH / 2;
      parts.push('<line x1="' + ax1 + '" y1="' + ay + '" x2="' + (ax2 - 7) + '" y2="' + ay + '" stroke="' + T.lineStrong + '" stroke-width="1.6"/>');
      parts.push('<path d="M' + ax2 + ' ' + ay + ' l-8 -4 l1.8 8.4 Z" fill="' + T.lineStrong + '"/>');
    }
  });

  if (noteLines.length) {
    const ny = top + frameH + 10;
    noteLines.forEach((line, li) => parts.push(text(padX + 4, ny + li * 16, line, 't-small', 'start', 'fill="' + T.muted + '"')));
  }
  return { svg: wrap(parts.join('\n'), W, h), width: W, height: h };
}

/** 窄宿主上的竖排条带：每一帧一张横卡（帧名做卡头），卡与卡之间一段向下的「下一步」连接。 */
function renderStateStripVertical(
  { title, note, frames, revealed }: { title?: string; note?: string; frames: StripFrame[]; revealed: boolean[] },
  targetWidth: number,
): RenderedFigure {
  const W = Math.max(264, targetWidth);
  const padX = 14;
  const cardW = W - padX * 2;
  const linkH = 22;
  const n = frames.length;
  const items = frames.map((f) =>
    (Array.isArray(f.items) ? f.items.filter((x): x is string => typeof x === 'string' && Boolean(x.trim())).slice(0, 3) : []));
  const frameLines = items.map((list, i: number) =>
    (revealed[i] ? list.flatMap((item) => balancedWrap(item, cardW - 24, T.fontSmall).slice(0, 4)) : []));
  const labelLines = frames.map((f) => balancedWrap(String(f.label ?? ''), cardW - 46, T.fontKey).slice(0, 2));
  const headH = labelLines.map((lines: string[]) => 30 + (lines.length - 1) * (T.fontKey + 3));
  const bodyH = frameLines.map((lines: string[], i: number) => (revealed[i] ? Math.max(24, lines.length * 17) + 10 : 30));
  const titleH = title ? T.fontTitle + 18 : 6;
  const noteLines = note ? balancedWrap(note, cardW, T.fontSmall) : [];
  const h = Math.ceil(
    titleH + headH.reduce((sum, value, i) => sum + value + bodyH[i], 0) + (n - 1) * linkH + (noteLines.length ? noteLines.length * 16 + 14 : 14),
  );
  const parts: string[] = [...titleBlock(title)];
  let top = titleH;
  frames.forEach((f, i: number) => {
    const pending = !revealed[i];
    const tone = pending
      ? { soft: T.soft, ink: T.muted }
      : f.tone === 'ok' ? { soft: T.okSoft, ink: T.ok }
        : f.tone === 'warn' ? { soft: T.warnSoft, ink: T.warn }
          : f.tone === 'accent' ? { soft: T.accentSoft, ink: T.accentInk }
            : { soft: T.soft, ink: T.muted };
    parts.push(rect(padX, top, cardW, headH[i] + bodyH[i], { r: T.radius, fill: pending ? 'none' : T.surface, stroke: T.line, dash: pending ? '6 4' : '' }));
    parts.push(rect(padX, top, cardW, headH[i], { r: T.radius, fill: tone.soft, stroke: 'none', sw: 0 }));
    parts.push(`<rect x="${padX}" y="${top + headH[i] - 8}" width="${cardW}" height="8" fill="${tone.soft}"/>`);
    parts.push(text(padX + 12, top + 20, String(i + 1), 't-tiny', 'start', `fill="${tone.ink}" font-weight="700"`));
    labelLines[i].forEach((line, li) => parts.push(text(padX + 30, top + 20 + li * (T.fontKey + 3), line, 't-key', 'start', `fill="${tone.ink}"`)));
    if (pending) {
      parts.push(text(padX + 12, top + headH[i] + 19, '还没讲到', 't-small', 'start', `fill="${T.faint}"`));
    } else {
      frameLines[i].forEach((line, li) => parts.push(text(padX + 12, top + headH[i] + 20 + li * 17, line, 't-small', 'start', `fill="${T.ink}"`)));
      if (!frameLines[i].length) parts.push(text(padX + 12, top + headH[i] + 20, '—', 't-small', 'start', `fill="${T.faint}"`));
    }
    top += headH[i] + bodyH[i];
    if (i < n - 1) {
      const cx = padX + 20;
      parts.push(`<line x1="${cx}" y1="${top + 2}" x2="${cx}" y2="${top + linkH - 8}" stroke="${T.lineStrong}" stroke-width="1.6"/>`);
      parts.push(`<path d="M${cx} ${top + linkH - 1} l-4 -8 l8 0 Z" fill="${T.lineStrong}"/>`);
      top += linkH;
    }
  });
  if (noteLines.length) {
    noteLines.forEach((line, li) => parts.push(text(padX + 2, top + 12 + li * 16, line, 't-small', 'start', `fill="${T.muted}"`)));
  }
  return { svg: wrap(parts.join('\n'), W, h), width: W, height: h };
}
