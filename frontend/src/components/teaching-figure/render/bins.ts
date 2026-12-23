/**
 * 分类与层级图型：收纳箱（bins）、天平（balance）、阶梯（ladder）。
 */
import type { RenderedFigure } from './shared'
import { T, est, tint, shadowId, shadowDef, wrap, rect, text, titleBlock, wrapLines, balancedWrap, fitText } from './shared'

/* ---------------- 七、收纳箱（分类/归位：条目的「所属」是容器关系） ---------------- */

/**
 * bins：每个箱子是一个容器，条目**画在箱子里面**。
 * 与 compare 的区别：compare 是两条并列分支（对等），bins 是「这些东西归到哪一堆」（包含关系）。
 * 用形状承载语义——学生一眼看到的是「谁在谁里面」，而不是两列等宽的卡片。
 */
/**
 * bins 条目 chip 的最小宽度。
 * 版式：chip 左内衬 30 起排文字，右侧标记 end 锚在 chip 右内衬 8 处，两者至少留 8px 空隙。
 * chipW ≥ 30 + 文字 + 8 + 标记 + 8，binW = chipW + 20（左右各 10）。
 */
function binsItemWidth(item: unknown): number {
  const isObj = item !== null && typeof item === 'object';
  const label = isObj ? (item as { label?: unknown }).label : item;
  const mark = isObj ? (item as { mark?: unknown }).mark : null;
  return 66 + est(label, T.fontBody) + (mark ? est(mark, T.fontMicro) : 0);
}

type BinEntry = string | { label?: unknown; mark?: unknown };
type Bin = { label?: unknown; tone?: string; items?: BinEntry[] };

export type BinsSpec = { title?: string; bins?: Bin[]; note?: string; focus?: number };

export function renderBins({ title, bins = [], note, focus }: BinsSpec): RenderedFigure {
  const binGap = 18;
  const padX = 14;
  const headH = 34;
  const chipH = 30;
  const chipGap = 8;

  const binW = Math.max(
    150,
    ...bins.map((b) => Math.max(est(b.label, T.fontKey) + 44, ...(b.items || []).map(binsItemWidth), 120)),
  );
  const maxItems = Math.max(1, ...bins.map((b) => (b.items || []).length));
  const bodyH = maxItems * (chipH + chipGap) + 14;
  const titleH = title ? T.fontTitle + 20 : 0;
  // note 的可用宽度是画布减去两侧内衬；此前用「分箱宽 + 单侧内衬」，末行会捅出右边界
  const binsW = bins.length * binW + (bins.length - 1) * binGap;
  const noteLines = note ? balancedWrap(note, binsW, T.fontSmall) : [];
  const noteW = noteLines.length ? Math.max(...noteLines.map((l: string) => est(l, T.fontSmall))) : 0;
  const w = Math.ceil(Math.max(padX * 2 + binsW, noteW + padX * 2));
  const h = titleH + headH + bodyH + (noteLines.length ? noteLines.length * 18 + 12 : 0) + 8;

  const parts: string[] = [...titleBlock(title, padX)];
  const sid = shadowId();
  parts.push(shadowDef(sid));

  bins.forEach((bin, bi: number) => {
    const x = padX + bi * (binW + binGap);
    const y = titleH;
    const tone =
      bin.tone === 'warn'
        ? { color: T.warn, soft: T.warnSoft }
        : bin.tone === 'ok'
          ? { color: T.ok, soft: T.okSoft }
          : { color: T.accent, soft: T.accentSoft };
    const isFocus = Number.isInteger(focus) ? focus === bi : false;

    // 容器：体是**浅底**、条目是白卡片——层级来自「容器在下、条目在上」，不是靠描边
    parts.push(rect(x, y, binW, headH + bodyH, { r: 12, fill: tint(tone.color, 0.05), stroke: tone.color, sw: isFocus ? 2 : 1.4, filter: isFocus ? sid : '' }));
    parts.push(`<path d="M${x + 1} ${y + headH} h${binW - 2}" stroke="${tone.color}" stroke-width="1.4" opacity=".45"/>`);
    parts.push(`<rect x="${x + 1}" y="${y + 1}" width="${binW - 2}" height="${headH - 1}" rx="11" fill="${tone.soft}"/>`);
    parts.push(text(x + binW / 2, y + 22, bin.label, 't-key', 'middle', `fill="${tone.color}"`));

    (bin.items || []).forEach((item, i: number) => {
      const label = typeof item === 'string' ? item : item.label;
      const mark = typeof item === 'object' ? item.mark : null;
      const iy = y + headH + 8 + i * (chipH + chipGap);
      const iw = binW - 20;
      parts.push(rect(x + 10, iy, iw, chipH, { r: 7, fill: T.surface, stroke: T.line, sw: T.stroke }));
      parts.push(`<circle cx="${x + 21}" cy="${iy + chipH / 2}" r="2.6" fill="${tone.color}"/>`);
      parts.push(text(x + 30, iy + chipH / 2 + 4.5, label, 't-label', 'start'));
      if (mark) parts.push(text(x + 10 + iw - 8, iy + chipH / 2 + 4, mark, 't-tiny', 'end', `fill="${tone.color}"`));
    });
  });

  noteLines.forEach((ln: string, i: number) => {
    parts.push(text(padX, titleH + headH + bodyH + 18 + i * 18, ln, 't-small', 'start'));
  });

  return { svg: wrap(parts.join('\n'), w, h), width: w, height: h };
}

/* ---------------- 八、天平（权衡：两边各自的分量） ---------------- */

/**
 * balance：一个支点 + 一根横梁 + 两个托盘。倾斜方向表示哪边更重（`weight` 由代码换算成倾角）。
 * 与 compare 的区别：compare 说「有什么不同」，balance 说「哪边压得住」——用于取舍/权衡类内容。
 * 几何要点：托盘从横梁端点**竖绳吊下**，随梁一起升降（真实天平的样子）；
 * 若把两个托盘画在同一水平线上、只把绳子画斜，看起来像 A 字架而不是天平。
 */
type BalanceSide = { head?: unknown; sub?: unknown; weight?: number; items?: string[] };

export type BalanceSpec = {
  title?: string;
  left: BalanceSide;
  right: BalanceSide;
  pivotLabel?: string;
  note?: string;
  focus?: string;
};

export function renderBalance({ title, left, right, pivotLabel, note, focus }: BalanceSpec): RenderedFigure {
  const W = 620;
  const padX = 20;
  const titleH = title ? T.fontTitle + 20 : 0;
  const cx = W / 2;
  const armY = titleH + 60;
  const L = 178;
  const panW = 208;
  const panH = 34;
  const rope = 52;
  const itemH = 26;

  const lw = Number(left.weight) || 0;
  const rw = Number(right.weight) || 0;
  // >0 表示左边更重（左边下沉）。倾角随分量差放大：差得少也要看得出方向，差得多也不夸张成跷跷板。
  const diff = lw - rw;
  const lean = diff === 0 ? 0 : Math.sign(diff) * (0.04 + 0.09 * Math.min(1, Math.abs(diff) / 10));
  const dy = L * Math.sin(lean);
  const leftX = cx - L * Math.cos(lean);
  const leftY = armY + dy;
  const rightX = cx + L * Math.cos(lean);
  const rightY = armY - dy;

  const panTopL = leftY + rope;
  const panTopR = rightY + rope;

  // 每侧的条目装进一张浅卡片：卡宽随内容走（托盘宽是最小值），但不得探进中间的支架
  const layout = (data: BalanceSide, x: number, beamY: number, panTop: number, tone: string, soft: string, isFocus: boolean) => {
    const items: string[] = data.items || [];
    const need = Math.max(0, ...items.map((it) => est(it, T.fontSmall) + 34));
    const cardW = Math.min(Math.max(panW, need), 280);
    const cardX = Math.round(Math.min(Math.max(x - cardW / 2, padX), W - padX - cardW));
    const cardY = Math.round(panTop + panH + (data.sub ? 28 : 18));
    const cardH = Math.max(1, items.length) * itemH + 14;
    return { data, x, beamY, panTop, tone, soft, isFocus, items, cardW, cardX, cardY, cardH };
  };

  const sides = [
    layout(
      left,
      leftX,
      leftY,
      panTopL,
      focus === 'right' ? T.muted : T.accent,
      focus === 'right' ? T.soft : T.accentSoft,
      focus !== 'right',
    ),
    layout(
      right,
      rightX,
      rightY,
      panTopR,
      focus === 'left' ? T.muted : T.accent,
      focus === 'left' ? T.soft : T.accentSoft,
      focus !== 'left',
    ),
  ];

  const contentBottom = Math.max(...sides.map((s) => s.cardY + s.cardH));
  const standBaseY = Math.max(armY + 96, contentBottom - 20);
  const noteLines = note ? wrapLines(note, W - padX * 2, T.fontSmall) : [];
  const h = contentBottom + (noteLines.length ? noteLines.length * 18 + 18 : 16);

  const parts: string[] = [...titleBlock(title, padX)];

  // 支架（在托盘后面）
  parts.push(
    `<path d="M${cx - 32} ${standBaseY} L${cx} ${armY + 2} L${cx + 32} ${standBaseY} Z" fill="${T.soft}" stroke="${T.line}" stroke-width="${T.stroke}"/>`,
  );

  for (const side of sides) {
    parts.push(
      `<line x1="${side.x}" y1="${side.beamY}" x2="${side.x}" y2="${side.panTop}" stroke="${T.lineStrong}" stroke-width="${T.stroke}"/>`,
    );
    parts.push(
      rect(side.x - panW / 2, side.panTop, panW, panH, {
        r: 9,
        fill: side.soft,
        stroke: side.tone,
        sw: side.isFocus ? T.strokeStrong : 1.2,
      }),
    );
    parts.push(text(side.x, side.panTop + 22, side.data.head, 't-key', 'middle', `fill="${side.tone}"`));
    if (side.data.sub) parts.push(text(side.x, side.panTop + 50, side.data.sub, 't-tiny'));

    // 托盘上的东西：卡片承载，避免条目像散落的注释
    parts.push(rect(side.cardX, side.cardY, side.cardW, side.cardH, { r: 8, fill: T.surface, stroke: T.line, sw: T.stroke }));
    side.items.forEach((it, i) => {
      const iy = side.cardY + 16 + i * itemH;
      parts.push(`<circle cx="${side.cardX + 14}" cy="${iy - 4}" r="2.4" fill="${side.tone}" opacity=".75"/>`);
      parts.push(text(side.cardX + 24, iy, it, 't-label', 'start'));
    });
  }

  // 横梁压在绳子之上、托盘之上，视觉上「托住」两端
  parts.push(`<line x1="${leftX}" y1="${leftY}" x2="${rightX}" y2="${rightY}" stroke="${T.lineStrong}" stroke-width="2.6" stroke-linecap="round"/>`);
  parts.push(`<circle cx="${cx}" cy="${armY}" r="5" fill="${T.surface}" stroke="${T.lineStrong}" stroke-width="${T.strokeStrong}"/>`);
  if (pivotLabel) parts.push(text(cx, standBaseY + 18, pivotLabel, 't-tiny', 'middle'));

  noteLines.forEach((ln: string, i: number) => {
    parts.push(text(padX, contentBottom + 24 + i * 18, ln, 't-small', 'start'));
  });

  return { svg: wrap(parts.join('\n'), W, h), width: W, height: h };
}

/* ---------------- 九、阶梯（层级/进度：位置本身就是信息） ---------------- */

/**
 * ladder：从左下往右上的台阶，每级一个阶段。`state` 决定实心/描边/虚线。
 * 与 matrix 的区别：不比较两维，只表达「先到哪、再到哪」——层级与进度的形状。
 */
type LadderStep = { label?: unknown; sub?: unknown; state?: string };

export type LadderSpec = { title?: string; steps?: LadderStep[]; note?: string; focus?: number };

export function renderLadder({ title, steps = [], note, focus }: LadderSpec): RenderedFigure {
  // 步名长度决定卡片宽度：此前固定 150px，九字以上直接捅出边框（外审实拍 #3/#4）。
  // 超过两行的步名收到两行 + 省略号，卡片高度同步加一行。
  const labelLines: string[][] = steps.map((step) => {
    const lines = wrapLines(step.label, 200, T.fontKey);
    if (lines.length <= 2) return lines;
    return [lines[0], fitText(lines.slice(1).join(''), 200, T.fontKey)];
  });
  const widest = Math.max(0, ...labelLines.flat().map((line) => est(line, T.fontKey)));
  const stepW = Math.min(240, Math.max(150, widest + 30));
  // 子标题单行时会被截断（「卡在______，手当时没有下一个动作…」），允许两行并按行数加高。
  // 底高 68 而不是 62：62 时步名与子标题的基线只差 10px，两行 bbox 会压在一起（夜间跑批 #58/#503）。
  const subLines: string[][] = steps.map((step) => {
    if (!step.sub) return [];
    const lines = wrapLines(step.sub, stepW - 24, T.fontMicro);
    if (lines.length <= 2) return lines;
    return [lines[0], fitText(lines.slice(1).join(''), stepW - 24, T.fontMicro)];
  });
  const labelWrap = labelLines.some((lines) => lines.length > 1);
  const extraSub = Math.max(0, ...subLines.map((lines) => lines.length - 1));
  const stepH = 68 + (labelWrap ? 22 : 0) + extraSub * 14;
  const rise = 34;
  const padX = 20;
  const titleH = title ? T.fontTitle + 20 : 0;
  const baseY = titleH + 40 + (steps.length - 1) * rise + stepH;
  const w = Math.ceil(padX * 2 + steps.length * stepW + (steps.length - 1) * 8);
  const noteLines = note ? wrapLines(note, w - padX * 2, T.fontSmall) : [];
  const h = baseY + (noteLines.length ? noteLines.length * 18 + 16 : 18);

  const parts: string[] = [...titleBlock(title, padX)];
  const sid = shadowId();
  parts.push(shadowDef(sid));

  steps.forEach((step, i: number) => {
    const x = padX + i * (stepW + 8);
    const y = baseY - stepH - i * rise;
    const state = step.state || (focus === i ? 'current' : 'todo');
    const filled = state === 'done' || state === 'current';
    const color = state === 'current' ? T.accent : state === 'done' ? T.ok : T.line;
    const fill = state === 'current' ? T.accentSoft : state === 'done' ? T.okSoft : T.surface;
    parts.push(
      rect(x, y, stepW, stepH, {
        r: 9,
        fill,
        stroke: color,
        sw: state === 'current' ? T.strokeStrong : T.stroke,
        dash: state === 'todo' ? '5 4' : '',
        filter: state === 'current' ? sid : '',
      }),
    );
    // 状态不只靠颜色：当前级加左侧竖轨、已完成级加勾（红绿之外的双编码，色盲可读）
    if (state === 'current') {
      parts.push(`<rect x="${x}" y="${y + 4}" width="3" height="${stepH - 8}" rx="1.5" fill="${T.accent}"/>`);
    }
    if (state === 'done') {
      parts.push(text(x + stepW - 12, y + 22, '√', 't-tiny', 'end', `fill="${T.ok}"`));
    }
    parts.push(text(x + 14, y + 22, `${i + 1}`, 't-tiny', 'start', `fill="${color}"`));
    labelLines[i].forEach((line, li) => {
      parts.push(text(x + 14, y + 42 + li * 18, line, state === 'todo' ? 't-label' : 't-key', 'start'));
    });
    subLines[i].forEach((line, li) => {
      const sy = y + stepH - 10 - (subLines[i].length - 1 - li) * 14;
      parts.push(text(x + stepW - 12, sy, line, 't-tiny', 'end'));
    });
    void filled;
  });

  // 台阶本身就是「上行」的形状，再加箭头是多余墨水——省掉
  noteLines.forEach((ln: string, i: number) => {
    parts.push(text(padX, baseY + 26 + i * 18, ln, 't-small', 'start'));
  });

  return { svg: wrap(parts.join('\n'), w, h), width: w, height: h };
}
