import type { TeachingFigure } from './types';

export const FIGURE_MARKS_MAX = 6;
export const FIGURE_SPANS_MAX = 3;
export const FIGURE_GUIDES_MAX = 4;
export const FIGURE_TICKS_MAX = 8;
/** 图内文本上限：标签是教学信息，超长说明模型没在"画图"而是在"写段落"——宁缺毋滥 */
export const FIGURE_LABEL_MAX = 16;
export const FIGURE_SPAN_LABEL_MAX = 24;
export const FIGURE_CAPTION_MAX = 200;
/** 出图理由：一句话，按「为什么这里需要图 / 为什么用这个形状」写，超长截断 */
export const FIGURE_WHY_MAX = 60;
export const FIGURE_UNIT_MAX = 8;

/** 图型白名单（2026-10-18 扩图型；flow 不在此列——节点-边类继续走 mermaid）。 */
export const FIGURE_KINDS: ReadonlySet<string> = new Set([
  'position-line',
  'grid',
  'matrix',
  'compare',
  'quadrant',
  'bipartite',
  'board',
  // 2026-10-19：按「关系形状」补三种——包含（bins）、权衡（balance）、层级（ladder）。
  // 它们与 compare 的差别不是外观，而是语义：并排≠包含，并列≠谁压得住，列表≠先后。
  'bins',
  'balance',
  'ladder',
  // 2026-10-20：按「几何隐喻」补四种——闭环（cycle）、辐射树（tree）、交集（venn）、靶盘（bullseye）。
  // 用户点名的失败模式：能一眼看出几何差别的结构被压成了白框填字（信效度画成四格文字、
  // 多对多画成打勾矩阵）。这四种让关系本身有形状，模型只负责给节点和点坐标。
  'cycle',
  'tree',
  'venn',
  'bullseye',
  // 2026-10-21：区间条（range-bar）。多组「从 A 到 B」的波动/范围并排比较——
  // 挤在一维位置线上必然把 ΔY 画成 ΔX（走查 #4~#7/#13~#15 的根因），给它自己的轨道。
  'range-bar',
  // 2026-10-23：二维科学坐标图（cartesian-plot）。函数曲线/平抛轨迹/实验数据点——
  // 手机里那节平抛课该出的「频闪等时轨迹」就是它，此前系统只能拿 grid 表格硬塞。
  'cartesian-plot',
  // 2026-10-23 晚：概念图（concept-map）。用户点破方向：要的不是「讲完一处配一张答案图」，
  // 而是把**概念本身**摆出来——要素有哪些、彼此是什么关系、从哪来、导致什么。
  'concept-map',
  // 2026-10-26：正误对比画布（split-compare）。动作诊所节奏的专属图型——
  // 把「易错做法 vs 正确做法」左右并排，delta 指出分叉在哪一步；
  // 误区纠错靠嘴说学生只能对号入座，并排一摆差异自己跳出来。
  'split-compare',
  // 2026-10-26：状态条带（state-strip）。过程类知识的三/四帧速写——
  // 每帧一个时刻/阶段，帧内几条要点，帧间箭头表示推进；
  // cycle 是回到原点的环，state-strip 是不回头的进程（握手、编译、消化、翻案）。
  'state-strip',
  // 2026-12-10：生成式知识可视化画布（visual-canvas）。由模型直接生成语义化 SVG / 克制微交互 HTML，
  // 经后端静态安全守卫 + 前端沙箱 iframe 隔离渲染，替代呆板的「大纲填空」式板书。
  'visual-canvas',
]);

/**
 * 已退役图型：仍留在类型与渲染器里（历史消息还要能显示），但**新的出图一律拒绝**。
 * 用户 2026-10-23 判定这四种「从视觉传达上根本不是图」：grid 是网格表、compare 是双栏列表、
 * bins 是分栏列表、ladder 是台阶列表——都只是在给句子加圆角边框。
 */
export const RETIRED_FIGURE_KINDS: ReadonlySet<string> = new Set(['grid', 'compare', 'bins', 'ladder']);

/** 调色板白名单：由服务端按学科盖章，模型不给也行。 */
export const FIGURE_PALETTES: ReadonlySet<string> = new Set(['indigo', 'earth', 'tech', 'warm', 'violet', 'mono']);

/**
 * 结构图规格上限：单一来源，前后端渲染器也按这个量级出图。
 * 超过上限不是"截断"而是"丢弃该条"——多出来的一定是模型把段落塞进格子。
 */
export const SPEC = {
  rowsMax: 8,
  colsMax: 6,
  cellTextMax: 26,
  cellMarkMax: 4,
  titleMax: 42,
  noteMax: 160,
  labelMax: 18,
  subMax: 22,
  // 分叉说明是一句结论（「分叉在第二步：得数单位是 s/m，不是 m/s」），按副标注的 22 字会被切在半句上；
  // 渲染侧对 delta 整条折行、盒子高度自适应，所以放宽到一句话的长度
  deltaMax: 44,
  itemsMax: 8,
  itemTextMax: 26,
  nodesMax: 8,
  edgesMax: 14,
  piecesMax: 32,
  arrowsMax: 8,
  filesMax: 4,
  legendMax: 4,
  bodyLinesMax: 4,
  bodyLineMax: 26,
  dotsMax: 6,
} as const;

/** 棋盘棋子：大写黑方 / 小写红方（只认中国象棋七种）。 */
export const BOARD_KEYS = new Set(['R', 'N', 'B', 'A', 'K', 'C', 'P', 'r', 'n', 'b', 'a', 'k', 'c', 'p']);


/** 数值字段归一：只认有限数（含数字字符串）；其余 → null */
export function toFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim()) {
    const n = Number(value.trim());
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** 图内序号字样 → 数字（「第二步」「第 2 行」「第十二步」）。认不出返回 null。 */
export function chineseOrdinal(token: string): number | null {
  const t = token.trim();
  if (/^\d+$/.test(t)) return Number(t);
  const digit: Record<string, number> = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  if (t === '十') return 10;
  const m = t.match(/^([一二两三四五六七八九])?十([一二三四五六七八九])?$/);
  if (m) return (m[1] ? digit[m[1]] : 1) * 10 + (m[2] ? digit[m[2]] : 0);
  return digit[t] ?? null;
}

/** 图内文本归一：去控制字符、裁长、空串归 null（用于可选文本：caption/unit） */
export function toFigureText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  // 有意匹配控制字符区间替换为空格（文本清洗用途），非残留控制码
  // eslint-disable-next-line no-control-regex
  const text = value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  // 超长必须留痕：直接 slice 会印出「I had dinner, then wat」这种半截句（2026-10-23 外部视觉评审实拍）
  if (text.length > max) return text.slice(0, Math.max(1, max - 1)) + '…';
  return text || null;
}

/**
 * 轴单位归一（2026-10-21 走查 #9）：单位是给学习者看的一个短词，不是注释栏。
 * 实跑里模型把「（示意，非真实数值）」塞进 unit，被截成半截括号印在左上角。
 * 只接受短单位（米/天/ms/个百分点/%/°）；含括号、逗号、空格或整句一律丢弃（返回 null）。
 * 用码点白名单而不是正则：`\uXXXX` 转义在本项目多层工具链里被吃掉过。
 */
export function normalizeAxisUnit(raw: unknown): string | null {
  const text = toFigureText(raw, 12);
  if (!text) return null;
  if (text.length > 6) return null;
  const allowed = (ch: string): boolean => {
    const code = ch.codePointAt(0) ?? 0;
    if (code >= 0x4e00 && code <= 0x9fa5) return true; // 汉字
    if (code >= 0x30 && code <= 0x39) return true; // 0-9
    if (code >= 0x41 && code <= 0x5a) return true; // A-Z
    if (code >= 0x61 && code <= 0x7a) return true; // a-z
    return ch === '%' || ch === '°' || ch === '/' || ch === '·' || ch === '.';
  };
  for (const ch of text) {
    if (!allowed(ch)) return null;
  }
  return text;
}

/**
 * 图内文本归一（严格版）：超长 → null，**不截断**。
 * 标签是教学信息本身，截成半句话比没有更糟；可选文本（tick/guide 的 label）超长则丢标签保位置。
 */
export function toFigureLabel(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  // 有意匹配控制字符区间替换为空格（同上，清洗用途）
  // eslint-disable-next-line no-control-regex
  const text = value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  if (!text || text.length > max) return null;
  return text;
}

/**
 * 归一化老师给的教学图（契约见 `TeachingTurnOutput.figure`）。
 *
 * 入口只做两件事：**白名单图型** + **交给对应图型的归一化**。
 * `position-line` 沿用 2026-09-27 的既有契约（顶层 axis/marks/spans/guides）；
 * 其余图型走 `spec`，每个分支都**重建一个新对象**——模型多给的字段一律不进入渲染层
 * （前端会把 spec 直接拼进 SVG，白名单是首道防线）。
 */
/**
 * 出口包装：模型给了 figure 但归一化拒绝时**留一条 warn**。
 * 静默丢弃会让「reply 里写着『这张对照表』、消息里却没有图」变成不可观测的悬空引用——
 * 2026-10-20 实跑里整节 0 图就是靠这条日志才定位到是块被拒，而不是模型没画。
 */
/**
 * 图内算式复算（2026-10-27 V8）：外盲评多轮抓到图里算式/数值自相矛盾。
 * engine 的算式校验只覆盖 reply，图内文字此前是无人核验区。
 * 只认「数字 运算 数字 = 数字」的确定式（用「≈」的不算），相对误差 >1% 判错——
 * 一张图里出现算错的式子，学生对着它推理只会把错推得更远，整张拒绝比下发更安全。
 */
export function specArithmeticErrors(value: unknown, out: string[], depth = 0): void {
  if (depth > 6 || out.length >= 8) return;
  if (typeof value === 'string') {
    for (const m of value.matchAll(/(\d+(?:\.\d+)?)\s*([+\-×÷xX*/])\s*(\d+(?:\.\d+)?)\s*=\s*(\d+(?:\.\d+)?)/g)) {
      const a = Number(m[1]);
      const b = Number(m[3]);
      const claimed = Number(m[4]);
      const op = m[2];
      const actual = op === '+' ? a + b : op === '-' ? a - b : op === '×' || op === 'x' || op === 'X' || op === '*' ? a * b : a / b;
      if (!Number.isFinite(actual) || b === 0) continue;
      const denom = Math.max(Math.abs(actual), 1e-9);
      if (Math.abs(actual - claimed) / denom > 0.01) out.push(`${m[0]}（应为 ${Math.round(actual * 1000) / 1000}）`);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) specArithmeticErrors(item, out, depth + 1);
    return;
  }
  if (value && typeof value === 'object') {
    for (const v of Object.values(value as Record<string, unknown>)) specArithmeticErrors(v, out, depth + 1);
  }
}

export const ANSWER_BEARING_MARK_RE = /(峰|最高|最低|谷底|顶不住|答案|交点|落点|结论|正确|应为|撑不住)/;

/**
 * 出题轮剥离图上「直接指认答案」的标注（2026-11-24）。
 * 只处理 cartesian-plot 的 marks：曲线与数据点保留，学生仍要自己读图；
 * 峰位/最高/落点这类 marks 等于把答案印在题干下方，检查点会退化成送分题。
 */
export function scrubAnswerBearingFigure<T extends { kind?: string; spec?: Record<string, unknown> } | null | undefined>(
  figure: T,
  hasCheckpoint: boolean,
): T {
  if (!hasCheckpoint || !figure || figure.kind !== 'cartesian-plot') return figure;
  const spec = figure.spec && typeof figure.spec === 'object' ? figure.spec : null;
  const marks = Array.isArray(spec?.marks) ? spec.marks : null;
  if (!marks) return figure;
  const kept = marks.filter((mark: unknown) => {
    const label = mark && typeof mark === 'object' ? (mark as Record<string, unknown>).label : '';
    return !ANSWER_BEARING_MARK_RE.test(String(label ?? ''));
  });
  if (kept.length === marks.length) return figure;
  return { ...figure, spec: { ...spec, marks: kept } } as T;
}


export function toBoundedInt(value: unknown, min: number, max: number): number | null {
  const n = toFiniteNumber(value);
  if (n === null) return null;
  const i = Math.trunc(n);
  return i >= min && i <= max ? i : null;
}

export function toStringList(value: unknown, maxItems: number, maxLen: number): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    // 模型常把条目写成 {"label": "…"}（bins/compare 示例就是对象形态）；
    // 只认字符串会把整栏条目清空，导致整张图被归一化拒绝（2026-10-22 真课丢图）。
    const raw = item && typeof item === 'object'
      ? (item as Record<string, unknown>).label ?? (item as Record<string, unknown>).text ?? (item as Record<string, unknown>).value
      : item;
    const text = toFigureLabel(raw, maxLen);
    if (text) out.push(text);
    if (out.length >= maxItems) break;
  }
  return out;
}

/**
 * 定长标签列表：按声明的列数/行数补空串。
 * 不能直接用 toStringList —— 它会丢掉缺失项，导致后面的标签整体左移
 * （2026-10-23 外部视觉评审实拍：3 列表格只给 2 个列标题，第二个标题落到了第一列上）。
 */
export function toStringListFixed(value: unknown, count: number, maxLen: number): string[] {
  const filled = toStringList(value, count, maxLen);
  while (filled.length < count) filled.push('');
  return filled;
}

export function normalizeTone(value: unknown, allowed: readonly string[]): string | null {
  const tone = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return allowed.includes(tone) ? tone : null;
}

/** 颜色只认十六进制：spec 会被前端拼进 SVG 属性，这是首道注入防线。 */
export function normalizeHex(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  return /^#[0-9a-fA-F]{3,8}$/.test(value.trim()) ? value.trim() : null;
}

/** 虚线只认「数字 + 空格/逗号」：同上，属性注入的首道防线。 */
export function normalizeDash(value: unknown): string | null {
  if (value === true) return '4 3';
  if (typeof value !== 'string') return null;
  return /^[0-9][0-9\s,.]{0,18}$/.test(value.trim()) ? value.trim() : null;
}


/**
 * 焦点：只允许「哪一行/哪一列/哪一侧」，不允许模型指定颜色或自由坐标。
 * `bounds` 是表格的真实行列数（不含上界）：越界焦点会指向不存在的行/列，
 * 保留下来只会让前端白算一次高亮，直接丢掉。
 */
export function normalizeFocus(
  raw: unknown,
  allowed: readonly string[],
  bounds?: { rows?: number; cols?: number },
): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of ['row', 'col'] as const) {
    if (!allowed.includes(key)) continue;
    const limit = bounds?.[key === 'row' ? 'rows' : 'cols'];
    if (limit !== undefined && limit < 1) continue;
    const n = toBoundedInt(record[key], 0, limit !== undefined ? limit - 1 : 15);
    if (n !== null) out[key] = n;
  }
  const side = normalizeSide(record.side, allowed);
  if (side) out.side = side;
  return Object.keys(out).length ? out : null;
}

export function normalizeSide(value: unknown, allowed: readonly string[]): string | null {
  const side = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return allowed.includes(side) ? side : null;
}

