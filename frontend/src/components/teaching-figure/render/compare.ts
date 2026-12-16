/**
 * 对比图型：并排对比（compare）与链式对比（compare-chain）。
 */
import type { RenderedFigure } from './shared'
import { T, est, wrapChars, tint, wrap, rect, text, titleBlock, wrapLines, fitText } from './shared'

/* ---------------- 三、对比（两条并排的分支） ---------------- */

const COMPARE_TONES: Record<string, { color: string; soft: string; ink: string }> = {
  ok: { color: T.ok, soft: T.okSoft, ink: T.ok },
  accent: { color: T.accent, soft: T.accentSoft, ink: T.accentInk },
  warn: { color: T.warn, soft: T.warnSoft, ink: T.warn },
  neutral: { color: T.muted, soft: T.soft, ink: T.muted },
};

/**
 * 链路形态的 compare（2026-10-20 实跑教训）。
 *
 * 为什么不能只画两栏文字卡：学生卡住的不是「ZK 重、Raft 轻」这句话，而是**代价落在哪一跳上**。
 * 文字卡把「两套集群 / 两次独立共识」压成一句副标题，画面里一个集群、一条网络线都没有——
 * 那还不如直接读段落。这里把关系摆成几何：客户端在**集群边界之外**，每穿过一次边界就是一次网络往返，
 * 边界上的序号就是跳数；省掉一次共识的那一栏，边界上就少一个序号、节点里多一枚「内置·合一」。
 * 差异因此落在**线段和节点**上，而不是飘在两栏中间的一句气泡里。
 */
/** compare 链路侧栏：chain 节点 / items / 徽标都是模型给的松散 JSON。 */
type CompareChainNode = {
  label?: unknown;
  sub?: unknown;
  merged?: unknown;
  from?: unknown;
  rtt?: unknown;
  /** 直接进 COMPARE_TONES 白名单索引，所以收成 string */
  tone: string;
};

type CompareSide = {
  head?: unknown;
  sub?: unknown;
  badge?: unknown;
  badgeTone: string;
  client?: unknown;
  boundaryLabel?: unknown;
  items: string[];
  chain?: CompareChainNode[];
};

type CompareChainSpec = {
  title?: string;
  left: CompareSide;
  right: CompareSide;
  note?: string;
  leftTone?: string;
  rightTone?: string;
  focus?: string;
};

function renderCompareChain({ title, left, right, note, leftTone = 'ok', rightTone = 'accent', focus }: CompareChainSpec, targetWidth?: number): RenderedFigure {
  // 面板宽随宿主卡片放宽（外评 #2）：节点标签「同步调用通知服务」在 330 面板里正好挤成两行
  const panelW = Math.max(330, Math.min(Math.round(((targetWidth || 0) - 44 - 16) / 2), 520));
  const gap = 16;
  const padX = 14;
  const W = padX * 2 + panelW * 2 + gap;
  const titleH = title ? T.fontTitle + 20 : 0;
  // 栏头留够两行（标题+徽标）+ 区域标签骑边的高度，否则「集群边界」会压到徽标
  const headH = 66;
  const bodyTop = titleH + headH;
  // 节点高度按真实文字算：标签最多两行、副标题最多两行，
  // 固定 52px 会把「元数据变更与业务写入落同一条 Log」这类副标题截成半句。
  const nodeGap = 12;
  const nodeXOff = 58;
  // 卡左内衬 26：跳数圆圈骑在边界上（r=8.5），留 16 会让箭头尖和圆圈叠在一起
  const nodePad = 26;
  const nodeW = panelW - nodeXOff - nodePad * 2;

  const nodesOf = (side: CompareSide): CompareChainNode[] => (Array.isArray(side?.chain) ? side.chain : []);
  const itemsOf = (side: CompareSide): string[] => (Array.isArray(side?.items) ? side.items : []);
  // 每张卡按自己的文字量取高：统一高度会让只有两行字的卡空出半张脸，
  // 而三行字的卡又贴到边框——卡片高度跟内容走，两栏各自堆叠。
  const measureNode = (node: CompareChainNode) => {
    const textW = nodeW - 24;
    const labelLines = wrapLines(String(node?.label || ''), textW, T.fontBody).slice(0, 2).length;
    const subLines = node?.sub ? wrapLines(String(node.sub), textW, T.fontMicro).slice(0, 2).length : 0;
    // 合一徽标固定在卡片底部一行：它会占掉 18px，但不抢标题宽度（否则长名字会被挤成两行半）
    return 22 + labelLines * 17 + subLines * 14 + (node?.merged ? 18 : 0);
  };
  const layoutOf = (side: CompareSide) => {
    const nodes = nodesOf(side);
    const heights = nodes.map(measureNode);
    const offsets: number[] = [];
    let acc = 0;
    heights.forEach((h) => { offsets.push(acc); acc += h + nodeGap; });
    return { heights, offsets, total: heights.length ? acc - nodeGap : 0 };
  };
  const leftLayout = layoutOf(left);
  const rightLayout = layoutOf(right);
  const rowsH = Math.max(leftLayout.total, rightLayout.total);
  const itemRows = Math.max(itemsOf(left).length, itemsOf(right).length);
  const itemsH = itemRows ? 14 + itemRows * 17 : 0;
  // 边界框底部留 18px 标签条：节点卡贴着框底时，「集群边界」四个字会被压掉
  const borderH = (rowsH || 60) + 18;
  const bodyH = borderH + 16 + itemsH;
  const noteLines = note ? wrapLines(note, W - padX * 2, T.fontSmall) : [];
  const h = Math.ceil(bodyTop + bodyH + 10 + (noteLines.length ? noteLines.length * 18 + 10 : 0));

  const parts: string[] = [...titleBlock(title, padX)];

  const panel = (side: CompareSide, layout: { heights: number[]; offsets: number[]; total: number }, x: number, toneName: string, sideKey: 'left' | 'right') => {
    const tone = COMPARE_TONES[toneName] || COMPARE_TONES.neutral;
    const nodes = nodesOf(side);
    const items = itemsOf(side);
    const isFocus = focus === sideKey;

    // 栏头：结论在上、徽标在下——并排会让「18 字标题 + 24 字徽标」挤成一行
    parts.push(text(x, titleH + 16, side.head, 't-key', 'start', `fill="${isFocus ? tone.ink : T.ink}"`));
    const badgeTone = COMPARE_TONES[side.badgeTone] || tone;
    if (side.badge) parts.push(text(x, titleH + 34, side.badge, 't-micro', 'start', `fill="${badgeTone.ink}"`));

    // 边界：客户端画在框**外**，箭头穿过边框 = 一次跨界往返。
    // 标签由内容决定（架构=集群边界；同进程请求链=组件异步边界），默认保持旧文案。
    const boundaryLabel = String(side.boundaryLabel || '集群边界');
    const borderX = x + nodeXOff;
    const borderW = panelW - nodeXOff;
    parts.push(rect(borderX, bodyTop, borderW, borderH, {
      r: 10,
      fill: tint(tone.color, 0.05),
      stroke: tone.color,
      sw: isFocus ? T.strokeStrong : 1.2,
    }));
    // 区域标签骑在边框**顶边**上：放框底会被读成只圈住最后一张卡（外部视觉审校实测）
    const labelW = est(boundaryLabel, T.fontMicro) + 16;
    parts.push(rect(borderX + 12, bodyTop - 18, labelW, 16, { r: 8, fill: T.surface, stroke: tone.color, sw: 1 }));
    parts.push(text(borderX + 12 + labelW / 2, bodyTop - 6.5, boundaryLabel, 't-tiny', 'middle', `fill="${tone.ink}"`));

    const stackTop = bodyTop + Math.max(0, (rowsH - layout.total) / 2);
    const client = side.client || '客户端';
    const clientW = 50;
    const clientH = 26;
    // 客户端左移 6px：跳数圆圈骑在边界上，否则它会压住客户端的右边框
    const clientX = x - 6;
    const firstCy = stackTop + (layout.heights[0] || 60) / 2;
    parts.push(rect(clientX, firstCy - clientH / 2, clientW, clientH, { r: 7, fill: T.surface, stroke: T.lineStrong, sw: T.stroke }));
    parts.push(text(clientX + clientW / 2, firstCy + 4, client, 't-tiny', 'middle'));

    // 每一跳从客户端出发穿过边界：第 1 跳直连，第 2 跳起走左侧竖干再横进。
    // 缺省即串联（2026-10-22）：真课 10 张链路图 47 跳**没有一跳**写 from，
    // 结果每跳都从客户端并联射出，「响应回来」也画成往外发。要并联扇出必须显式写 from:'client'。
    const isSerial = (node: CompareChainNode, i: number) => i > 0 && (node?.from === 'prev' || node?.from == null);
    const trunkX = clientX + clientW + 8;
    const directIdx = nodes.map((n, i) => (isSerial(n, i) ? -1 : i)).filter((i: number) => i >= 0);
    const lastDirect = directIdx.length ? directIdx[directIdx.length - 1] : 0;
    const lastCy = stackTop + layout.offsets[lastDirect] + (layout.heights[lastDirect] || 60) / 2;
    if (directIdx.length > 1) {
      parts.push(`<line x1="${trunkX}" y1="${firstCy}" x2="${trunkX}" y2="${lastCy}" stroke="${tone.color}" stroke-width="1.4" opacity="0.55"/>`);
    }
    nodes.forEach((node, i) => {
      const nh = layout.heights[i] || 60;
      const ny = stackTop + layout.offsets[i];
      const cy = ny + nh / 2;
      const nodeTone = COMPARE_TONES[node.tone] || tone;
      const entryX = borderX + nodePad;
      if (isSerial(node, i)) {
        // 顺序链路：从上一张卡底下拉一条竖箭头下来，**不跨边界、不占跳数**
        const prev = i - 1;
        const prevBottom = stackTop + layout.offsets[prev] + (layout.heights[prev] || 60);
        const ax = entryX + 26;
        parts.push(`<line x1="${ax}" y1="${prevBottom}" x2="${ax}" y2="${ny - 3}" stroke="${tone.color}" stroke-width="1.7"/>`);
        parts.push(`<polygon points="${ax - 4.6},${ny - 10} ${ax},${ny - 1} ${ax + 4.6},${ny - 10}" fill="${tone.color}"/>`);
      } else {
        // 竖干 → 边界：这段就是一次网络往返
        parts.push(`<line x1="${trunkX}" y1="${cy}" x2="${entryX - 8}" y2="${cy}" stroke="${tone.color}" stroke-width="1.7"/>`);
        // 跳数标在**边界上**：数一眼边界上的序号，就是这条路径跨了几次集群。
        // 先垫一圈白底：边界线到徽标前就断开，读作「线上的一次跨集群」，而不是数字压着线。
        const bx = borderX;
        const hopNo = nodes.slice(0, i + 1).filter((n, k) => !isSerial(n, k)).length;
        parts.push(`<circle cx="${bx}" cy="${cy}" r="11.5" fill="${T.surface}"/>`);
        parts.push(`<circle cx="${bx}" cy="${cy}" r="8.5" fill="${T.surface}" stroke="${tone.color}" stroke-width="1.6"/>`);
        parts.push(text(bx, cy + 3.6, String(hopNo), 't-micro', 'middle', `fill="${tone.ink}"`));
        parts.push(`<polygon points="${entryX - 11},${cy - 4.6} ${entryX - 1},${cy} ${entryX - 11},${cy + 4.6}" fill="${tone.color}"/>`);
        // rtt：这条请求要等回话，箭头补一个反向的（往返，不是单向投递）
        // rtt：这一跳不是单向投递——同一个箭头上再补一个朝客户端的方向，
        // 表示「发出去、还要等它回来」；另画一条回程线会和跳数圆圈挤在一起。
        if (node.rtt) {
          parts.push(`<polygon points="${trunkX + 19},${cy - 4.2} ${trunkX + 11},${cy} ${trunkX + 19},${cy + 4.2}" fill="${tone.color}"/>`);
        }
      }

      parts.push(rect(entryX, ny, nodeW, nh, {
        r: 8,
        fill: node.merged ? T.okSoft : T.surface,
        stroke: nodeTone.color,
        sw: node.merged ? 1.5 : T.stroke,
      }));
      const textW = nodeW - 24;
      const labelLines = wrapLines(String(node.label || ''), textW, T.fontBody).slice(0, 2);
      const subLines = node.sub ? wrapLines(String(node.sub), textW, T.fontMicro).slice(0, 2) : [];
      const textH = labelLines.length * 17 + subLines.length * 14;
      const textCy = node.merged ? ny + (nh - 18) / 2 : cy;
      let ty = textCy - textH / 2 + 12;
      labelLines.forEach((ln: string) => { parts.push(text(entryX + 12, ty, ln, 't-label', 'start')); ty += 17; });
      subLines.forEach((ln: string, si: number) => { parts.push(text(entryX + 12, ty + 2 + si * 14, ln, 't-tiny', 'start', `fill="${T.muted}"`)); });
      if (node.merged) {
        const pw = est('内置·合一', T.fontMicro) + 18;
        const px = entryX + nodeW - pw - 10;
        const py = ny + nh - 24;
        parts.push(rect(px, py, pw, 18, { r: 9, fill: T.okSoft, stroke: T.ok, sw: 1 }));
        parts.push(text(px + pw / 2, py + 13, '内置·合一', 't-tiny', 'middle', `fill="${T.ok}"`));
      }
    });

    // 痛点 / 收口：贴着本栏底部，说的是这一栏的结论
    if (items.length) {
      const iy = bodyTop + borderH + 14;
      items.forEach((it: string, i: number) => {
        parts.push(`<circle cx="${x + 4}" cy="${iy + i * 17 - 3.5}" r="2.6" fill="${tone.color}"/>`);
        parts.push(text(x + 13, iy + i * 17, it, 't-tiny', 'start', `fill="${T.muted}"`));
      });
    }
  };

  panel(left, leftLayout, padX, leftTone, 'left');
  panel(right, rightLayout, padX + panelW + gap, rightTone, 'right');

  noteLines.forEach((ln: string, i: number) => {
    parts.push(text(padX, h - 8 - (noteLines.length - 1 - i) * 18, ln, 't-small', 'start'));
  });

  return { svg: wrap(parts.join('\n'), W, h), width: W, height: h };
}

export type CompareSpec = {
  title?: string;
  left: CompareSide;
  right: CompareSide;
  divider?: string;
  note?: string;
  leftTone?: string;
  rightTone?: string;
  focus?: string;
};

export function renderCompare({ title, left, right, divider, note, leftTone = 'ok', rightTone = 'accent', focus }: CompareSpec, targetWidth?: number): RenderedFigure {
  // 两侧给了请求链路 → 走拓扑模式：跳数由边界上的序号和箭头本身表达
  if ((Array.isArray(left?.chain) && left.chain.length) || (Array.isArray(right?.chain) && right.chain.length)) {
    return renderCompareChain({ title, left, right, note, leftTone, rightTone, focus }, targetWidth);
  }
  const gap = 156;
  const padX = 16;
  // 列宽随宿主卡片放宽（外评 #2）：268 是 724 总宽下的存量值，宽卡上仍按它排右侧就空了
  const colW = Math.max(268, Math.min(Math.round(((targetWidth || 0) - padX * 2 - gap) / 2), 460));
  const w = padX * 2 + colW * 2 + gap;
  // 条目允许三行：两行时 19 字的因果句仍会被截掉最后一个动作（2026-10-22 夜间跑批 #269）
  const itemTextW = colW - 46;
  const rows = Math.max(left.items.length, right.items.length);
  const itemLineCount = (side: CompareSide) =>
    (Array.isArray(side?.items) ? side.items : []).reduce(
      (max: number, it: unknown) => Math.max(max, Math.min(3, wrapLines(String(it ?? ''), itemTextW, T.fontBody).length)),
      1,
    );
  const itemH = 36 + (Math.max(itemLineCount(left), itemLineCount(right)) - 1) * 16;
  // 标题与副标题也允许两行：19 字的标题单行会被截成「…先做前…」，正好丢掉结论（夜间跑批 #269）
  const wrapMax = (str: unknown, maxW: number, size: number, maxLines: number) => {
    const raw = wrapLines(str, maxW, size);
    if (raw.length <= maxLines) return raw;
    return [...raw.slice(0, maxLines - 1), fitText(raw.slice(maxLines - 1).join(''), maxW, size)];
  };
  const headLinesOf = (side: CompareSide) => wrapMax(side?.head ?? '', colW - 24, T.fontKey, 2);
  const subLinesOf = (side: CompareSide) => (side?.sub ? wrapMax(side.sub, colW - 24, T.fontMicro, 2) : []);
  const headH = 36 + (Math.max(headLinesOf(left).length, headLinesOf(right).length) - 1) * 18;
  const TONES: Record<string, { color: string; soft: string; ink: string }> = {
    ok: { color: T.ok, soft: T.okSoft, ink: T.ok },
    accent: { color: T.accent, soft: T.accentSoft, ink: T.accentInk },
    neutral: { color: T.muted, soft: T.soft, ink: T.muted },
    warn: { color: T.warn, soft: T.warnSoft, ink: T.warn },
  };

  const parts: string[] = [];
  let y = 0;
  if (title) {
    parts.push(...titleBlock(title, padX));
    y = T.fontTitle + 20;
  }

  const headY = y + 8;
  const subLineCount = Math.max(subLinesOf(left).length, subLinesOf(right).length);
  const subBlock = subLineCount ? 14 + (subLineCount - 1) * 14 : 0;
  const bodyTop = headY + headH + 10 + subBlock;
  const h = bodyTop + rows * itemH + 16 + (note ? 26 : 0);
  const cols = [
    { x: padX, ...(TONES[leftTone] || TONES.ok), data: left, tone: leftTone },
    { x: padX + colW + gap, ...(TONES[rightTone] || TONES.accent), data: right, tone: rightTone },
  ];
  for (const col of cols) {
    const isFocus = focus === (col === cols[0] ? 'left' : 'right');
    parts.push(
      rect(col.x, headY, colW, headH, { r: 9, fill: col.soft, stroke: col.color, sw: isFocus ? T.strokeStrong : 1.3 }),
    );
    // 焦点侧：顶部加一条强调轨（信号，不增加信息）
    if (isFocus) parts.push(`<rect x="${col.x + 10}" y="${headY - 3}" width="${colW - 20}" height="3" rx="1.5" fill="${col.color}"/>`);
    const heads = headLinesOf(col.data);
    heads.forEach((line: string, li: number) => {
      const ly = headY + 23 + (li - (heads.length - 1) / 2) * 18;
      parts.push(text(col.x + colW / 2, ly, line, 't-key', 'middle', `fill="${col.ink}"`));
    });
    subLinesOf(col.data).forEach((line: string, li: number) => {
      parts.push(text(col.x + colW / 2, headY + headH + 14 + li * 14, line, 't-tiny'));
    });
    col.data.items.forEach((it: string, i: number) => {
      const iy = bodyTop + i * itemH;
      const cy = iy + (itemH - 8) / 2;
      parts.push(rect(col.x + 8, iy, colW - 16, itemH - 8, { r: 7, fill: T.surface, stroke: T.line, sw: T.stroke }));
      parts.push(`<circle cx="${col.x + 24}" cy="${cy}" r="3" fill="${col.color}"/>`);
      const raw = wrapLines(String(it ?? ''), itemTextW, T.fontBody);
      const lines = raw.length <= 3 ? raw : [...raw.slice(0, 2), fitText(raw.slice(2).join(''), itemTextW, T.fontBody)];
      lines.forEach((line: string, li: number) => {
        const y = cy + 4.5 + (li - (lines.length - 1) / 2) * 16;
        parts.push(text(col.x + 36, y, line, 't-label', 'start'));
      });
    });
  }

  if (divider) {
    const cx = padX + colW + gap / 2;
    const cy = bodyTop + (rows * itemH) / 2 - 4;
    parts.push(
      `<line x1="${cx}" y1="${headY + 4}" x2="${cx}" y2="${h - (note ? 32 : 8)}" stroke="${T.line}" stroke-dasharray="5 5"/>`,
    );
    // 桥接框宽度由栏间距决定；文字必须按框宽换行，否则长句直接捅穿矩形（2026-10-21 走查 #16）
    const boxW = gap - 16;
    const maxDividerChars = Math.max(6, Math.floor((boxW - 16) / (T.fontMicro * 0.95)));
    // 均衡换行：先按框宽粗切，再按行数重排。否则 20 字的一句话会切成
    //「…波动还 / 小」，末行只剩一个字（2026-10-21 目检 #22）。
    const lines = String(divider).split('\n').flatMap((line: string) => {
      const rough = wrapChars(line, maxDividerChars);
      if (rough.length < 2) return rough;
      const total = Array.from(line).length;
      return wrapChars(line, Math.max(6, Math.ceil(total / rough.length)));
    });
    const shown = lines.length > 4
      ? lines.slice(0, 4).map((l: string, i: number) => (i === 3 ? l.slice(0, -1) + '…' : l))
      : lines;
    const bw = Math.min(gap - 16, Math.max(96, Math.max(...shown.map((l: string) => est(l, T.fontMicro))) + 20));
    const bh = 14 + shown.length * 16;
    parts.push(rect(cx - bw / 2, cy - bh / 2, bw, bh, { r: 9, fill: T.surface, stroke: T.line }));
    shown.forEach((l: string, i: number) => parts.push(text(cx, cy - bh / 2 + 18 + i * 16, l, 't-tiny')));
  }
  if (note) parts.push(text(padX, h - 8, note, 't-small', 'start'));

  return { svg: wrap(parts.join('\n'), w, h), width: w, height: h };
}
