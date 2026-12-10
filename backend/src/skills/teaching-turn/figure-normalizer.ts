import { logger } from '../../utils/logger';
import type { TeachingFigure, TeachingFigureKind, TeachingTurnOutput, TeachingVisualIntent } from './types';
import {
  FIGURE_CAPTION_MAX,
  FIGURE_GUIDES_MAX,
  FIGURE_KINDS,
  FIGURE_LABEL_MAX,
  FIGURE_MARKS_MAX,
  FIGURE_PALETTES,
  FIGURE_SPAN_LABEL_MAX,
  FIGURE_SPANS_MAX,
  FIGURE_TICKS_MAX,
  FIGURE_UNIT_MAX,
  FIGURE_WHY_MAX,
  RETIRED_FIGURE_KINDS,
  SPEC,
  chineseOrdinal,
  normalizeAxisUnit,
  normalizeDash,
  normalizeFocus,
  normalizeSide,
  normalizeTone,
  specArithmeticErrors,
  toBoundedInt,
  toFigureLabel,
  toFigureText,
  toFiniteNumber,
  toStringList,
} from './figure-normalizer.primitives';
import {
  normalizeBipartiteSpec,
  normalizeBoardSpec,
  normalizeBullseyeSpec,
  normalizeCartesianPlotSpec,
  normalizeCycleSpec,
  normalizeMatrixSpec,
  normalizeQuadrantSpec,
  normalizeSegmentMap,
  normalizeTreeSpec,
  normalizeVennSpec,
} from './figure-spec-normalizers';
import { normalizeVisualCanvasSpec } from './visual-canvas-guard';
export { scrubAnswerBearingFigure } from './figure-normalizer.primitives';


/**
 * 上一次拒图的原因（模块级，只用于日志归因，不参与任何判定）。
 *
 * 2026-12-05：拒图原因此前完全没进日志，只剩「被拒绝」一个结论——于是「验证器太严」
 * 和「模型结构给错」无法区分，每次复盘都只能猜。`normalizeFigure` 有十余条 `return null`
 * 分支，逐条加参数会污染调用方签名，所以放一个只写不读判定的诊断变量。
 */
let lastRejectionReason: string | null = null;
/** 位置线拒图的具体分支（同上，只用于日志归因） */
let lastPositionLineRejection: string | null = null;

export function normalizeFigureOrLog(raw: unknown): { figure: NonNullable<TeachingTurnOutput['figure']> } | null {
  lastRejectionReason = null;
  lastPositionLineRejection = null;
  const result = normalizeFigure(raw);
  if (!result && raw && typeof raw === 'object') {
    const record = raw as Record<string, unknown>;
    logger.warn('[teaching-figure] 模型给了 figure 但被归一化拒绝，本轮不出图', {
      kind: typeof record.kind === 'string' ? record.kind : null,
      keys: Object.keys(record).slice(0, 12),
      hasSpec: Boolean(record.spec),
      reason: lastRejectionReason,
    });
  }
  return result;
}

function normalizeFigure(raw: unknown): { figure: NonNullable<TeachingTurnOutput['figure']> } | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const kindRaw = typeof record.kind === 'string' ? record.kind.trim().toLowerCase() : '';
  const kind = kindRaw || 'position-line';
  if (!FIGURE_KINDS.has(kind)) {
    lastRejectionReason = `unknown-kind: ${kind}`;
    return null;
  }
  if (!isFigureKindEnabled(kind)) {
    lastRejectionReason = `kind-disabled: ${kind}`;
    return null;
  }
  // 文字装框类图型退役（用户 2026-10-23：「这不叫图，叫制表信息」）。
  // grid/compare/bins/ladder 的本质是「带边框的排版文字」，学生读的是框里的句子，
  // 不是几何；这类内容用正文 Markdown 表格更清楚，也不该占掉一节课的出图名额。
  if (RETIRED_FIGURE_KINDS.has(kind)) {
    logger.warn('[teaching-figure] 图型已退役（文字装框类），本轮不出图', { kind });
    lastRejectionReason = `retired-kind: ${kind}`;
    return null;
  }
  const caption = toFigureText(record.caption, FIGURE_CAPTION_MAX);
  const why = toFigureText(record.why, FIGURE_WHY_MAX);
  const paletteRaw = typeof record.palette === 'string' ? record.palette.trim().toLowerCase() : '';
  const palette = FIGURE_PALETTES.has(paletteRaw) ? (paletteRaw as TeachingFigure['palette']) : null;

  if (kind === 'position-line') {
    const figure = normalizePositionLineFigure(record);
    if (!figure) {
      // 位置线是本平台最常用的图型，拒掉的具体原因必须能查（无有效 marks / 计数单位 /
      // 跨量纲混画 / 域为空等分支都在 normalizePositionLineFigure 里）
      lastRejectionReason = `position-line-invalid: ${lastPositionLineRejection ?? 'unknown'}`;
    }
    return figure ? { figure: { ...figure, caption, ...(why ? { why } : {}), ...(palette ? { palette } : {}) } } : null;
  }
  const specRaw = record.spec && typeof record.spec === 'object' ? (record.spec as Record<string, unknown>) : record;
  if (kind === 'visual-canvas') {
    const normalizedCanvas = normalizeVisualCanvasSpec(specRaw);
    if (!normalizedCanvas.spec) {
      lastRejectionReason = `visual-canvas-invalid: ${normalizedCanvas.reason}`;
      return null;
    }
    return {
      figure: {
        engine: 'visual-canvas',
        kind: 'visual-canvas',
        caption,
        ...(why ? { why } : {}),
        spec: normalizedCanvas.spec as unknown as Record<string, unknown>,
        ...(palette ? { palette } : {}),
      },
    };
  }
  const spec = normalizeFigureSpec(kind as TeachingFigureKind, specRaw);
  if (!spec) {
    lastRejectionReason = `spec-invalid: ${kind}`;
    return null;
  }
  // V8：图内算式复算，算错整张拒绝（见 specArithmeticErrors 注释）
  const arithmeticErrors: string[] = [];
  specArithmeticErrors(spec, arithmeticErrors);
  if (arithmeticErrors.length) {
    logger.warn('[teaching-turn] 图内算式复算不一致，整图丢弃', { kind, errors: arithmeticErrors.slice(0, 3) });
    lastRejectionReason = `arithmetic-mismatch: ${arithmeticErrors.slice(0, 2).join('; ')}`;
    return null;
  }
  return { figure: { engine: 'svg', kind: kind as TeachingFigureKind, caption, ...(why ? { why } : {}), spec, ...(palette ? { palette } : {}) } };
}

/**
 * 出图归一化的对外入口（探针/离线评测用）。
 *
 * 与线上同一条路径：白名单 → 图型开关 → 退役图型拒绝 → 各图型字段校验。
 * 探针必须走它，否则「模型给图了」和「这张图真的能下发」是两件事。
 */
export function normalizeTeachingFigureForProbe(raw: unknown): { figure: TeachingFigure | null; reason: string } {
  if (!raw || typeof raw !== 'object') return { figure: null, reason: 'no-figure' };
  const kind = String((raw as Record<string, unknown>).kind ?? '');
  const before = RETIRED_FIGURE_KINDS.has(kind) ? 'retired-kind' : null;
  const result = normalizeFigure(raw);
  if (!result) return { figure: null, reason: before ?? 'rejected-by-normalizer' };
  return { figure: result.figure, reason: 'ok' };
}

/** 新图型灰度开关：`TEACHING_FIGURE_SPEC_DISABLED=1` 时只保留位置线（回滚用）。 */
function isFigureKindEnabled(kind: string): boolean {
  if (kind === 'position-line') return true;
  return process.env.TEACHING_FIGURE_SPEC_DISABLED !== '1';
}

/**
 * 归一化位置线图（2026-09-27 Scope B 既有契约，2026-10-18 从 normalizeFigure 拆出）。
 *
 * 规则（宁缺毋滥 + 确定性可渲染）：
 * - **必须至少有一个有效 mark**（没有对象就没有位置关系，整块丢弃）；
 * - 数值域由代码统一推导：取 axis/ticks/marks/spans/guides 的全部取值求并集，两端各留 4% 余量——
 *   模型给的 min/max 只作为单位与刻度的来源，**不得把取值挡在域外**（挡了就是画错图）；
 * - marks 按 at 升序、去重（同位置只留第一个）；spans 要求 from≠to；越界/非法项丢弃；
 * - 各数组超上限截断；标签超长丢弃该条（不截断成半句话）。
 */
function normalizePositionLineFigure(record: Record<string, unknown>): Omit<TeachingFigure, 'caption'> | null {

  const rawMarks = Array.isArray(record.marks) ? record.marks : [];
  // 三种「下方标注」的分工（2026-10-20 两轮外部视觉审校定的）：
  //   spans = 跨度/距离（A 到 B 隔多远）；
  //   group = 归类/共性（这几个点是同一类）——画成花括号，花括号的语义就是「归在一起」；
  //   tag   = 单个点的短标签。
  // 用区间线表达「同一性」会被读成跨度，用重复标签又会被读成「重复的题」——两种都试过，都不行。
  const marks: Array<{ at: number; label: string; dir: 'right' | 'left' | 'none' }> = [];
  for (const item of rawMarks) {
    if (!item || typeof item !== 'object') continue;
    const mark = item as Record<string, unknown>;
    const at = toFiniteNumber(mark.at);
    const label = toFigureLabel(mark.label, FIGURE_LABEL_MAX);
    if (at === null || !label) continue;
    const dirRaw = typeof mark.dir === 'string' ? mark.dir.trim().toLowerCase() : '';
    const dir = dirRaw === 'right' || dirRaw === 'left' ? dirRaw : 'none';
    marks.push({ at, label, dir });
    if (marks.length >= FIGURE_MARKS_MAX) break;
  }
  if (!marks.length) {
    lastPositionLineRejection = 'no-valid-marks';
    return null;
  }

  const axisRecord = record.axis && typeof record.axis === 'object' ? (record.axis as Record<string, unknown>) : null;
  const unit = normalizeAxisUnit(axisRecord?.unit);
  // 位置线的轴必须是**量**（米/秒/℃/元/百分比）。
  // 「题/个/条/种/类/项/步」是计数或序号，不是可以排先后远近的量——
  // 2026-10-20 实跑里模型把「第1/2/3道题」画成了一条位置线，看着像坐标系，其实是三个并列项：
  // 这类内容该用 bins/compare，不该借位置线的壳。
  const COUNTER_UNITS = new Set([
    '题', '题号', '道', '道题', '个', '条', '种', '类', '项', '步', '次', '序号', '排名',
  ]);
  if (unit && COUNTER_UNITS.has(unit.trim())) {
    lastPositionLineRejection = `counter-unit: ${unit}`;
    return null;
  }
  const ticks: Array<{ at: number; label: string | null }> = [];
  for (const item of Array.isArray(axisRecord?.ticks) ? (axisRecord?.ticks as unknown[]) : []) {
    if (!item || typeof item !== 'object') continue;
    const tick = item as Record<string, unknown>;
    const at = toFiniteNumber(tick.at);
    if (at === null) continue;
    ticks.push({ at, label: toFigureLabel(tick.label, FIGURE_LABEL_MAX) });
    if (ticks.length >= FIGURE_TICKS_MAX) break;
  }

  let group: { from: number; to: number; label: string } | null = null;
  if (record.group && typeof record.group === 'object') {
    const g = record.group as Record<string, unknown>;
    const from = toFiniteNumber(g.from);
    const to = toFiniteNumber(g.to);
    const label = toFigureText(g.label, FIGURE_SPAN_LABEL_MAX);
    if (from !== null && to !== null && from !== to && label) {
      group = { from: Math.min(from, to), to: Math.max(from, to), label };
    }
  }
  const spans: Array<{ from: number; to: number; label: string }> = [];
  for (const item of Array.isArray(record.spans) ? (record.spans as unknown[]) : []) {
    if (!item || typeof item !== 'object') continue;
    const span = item as Record<string, unknown>;
    const from = toFiniteNumber(span.from);
    const to = toFiniteNumber(span.to);
    const label = toFigureLabel(span.label, FIGURE_SPAN_LABEL_MAX);
    if (from === null || to === null || from === to || !label) continue;
    spans.push({ from: Math.min(from, to), to: Math.max(from, to), label });
    if (spans.length >= FIGURE_SPANS_MAX) break;
  }

  const guides: Array<{ at: number; label: string | null }> = [];
  for (const item of Array.isArray(record.guides) ? (record.guides as unknown[]) : []) {
    if (!item || typeof item !== 'object') continue;
    const guide = item as Record<string, unknown>;
    const at = toFiniteNumber(guide.at);
    if (at === null) continue;
    guides.push({ at, label: toFigureLabel(guide.label, FIGURE_LABEL_MAX) });
    if (guides.length >= FIGURE_GUIDES_MAX) break;
  }

  // 数值域 = 所有取值的并集（模型的 min/max 不得把取值挡在域外）
  const allValues = [
    ...marks.map((m) => m.at),
    ...ticks.map((t) => t.at),
    ...spans.flatMap((s) => [s.from, s.to]),
    ...(group ? [group.from, group.to] : []),
    ...guides.map((g) => g.at),
    toFiniteNumber(axisRecord?.min),
    toFiniteNumber(axisRecord?.max),
  ].filter((v): v is number => v !== null);
  if (!allValues.length) {
    lastPositionLineRejection = 'empty-domain';
    return null;
  }
  const lo = Math.min(...allValues);
  const hi = Math.max(...allValues);
  // 单点/零宽域：给一个人造跨度，否则除零（刻度仍是诚实的最小刻度）
  const pad = hi > lo ? (hi - lo) * 0.04 : Math.max(Math.abs(hi) * 0.1, 1);
  const axis = { min: lo - pad, max: hi + pad, unit, ticks };

  const dedupedMarks = marks
    .sort((a, b) => a.at - b.at)
    .filter((mark, index, list) => index === 0 || mark.at !== list[index - 1].at);

  /* 铁律 1（2026-10-21 走查 #8~#11）：时间轴上的水平线段天然读作「时长」。
     拿它去标「数值涨跌幅度」是跨量纲混画——周二到周六会被读成 4 天，而不是 0.7 个点。
     这类内容该用 range-bar / compare，不该借位置线的壳。 */
  const TIME_UNITS = new Set(['秒', '毫秒', 'ms', 's', '分', '分钟', '小时', '时', '天', '日', '周', '星期', '月', '年']);
  const MAGNITUDE_SPAN = /(幅度|涨跌|涨|跌|差值|差距|差额|百分比|个点|转化率|%)/;
  if (unit && TIME_UNITS.has(unit.trim().toLowerCase()) && spans.some((s) => MAGNITUDE_SPAN.test(s.label))) {
    lastPositionLineRejection = 'time-axis-magnitude-span';
    return null;
  }

  /* 铁律 2（走查 #10/#11）：只有「最高/最低」两个锚点、没有真实刻度、还挂一条跨度线——
     实际是一条伪装成位置线的区间条，图上没有任何可核对的信息，整块丢弃。 */
  const RANGE_EDGE = /(最高|最低|最大|最小)/;
  const edgeMarks = dedupedMarks.filter((m) => RANGE_EDGE.test(m.label));
  if (dedupedMarks.length < 3 && ticks.length === 0 && spans.length >= 1 && edgeMarks.length >= 2) {
    lastPositionLineRejection = 'disguised-range-bar';
    return null;
  }

  return {
    engine: 'svg',
    kind: 'position-line',
    axis,
    marks: dedupedMarks,
    spans,
    ...(group ? { group } : {}),
    guides,
  };
}

/* ---------------- 结构图规格归一化（2026-10-18 扩图型） ---------------- */

function normalizeFigureSpec(kind: TeachingFigureKind, raw: Record<string, unknown>): Record<string, unknown> | null {
  switch (kind) {
    case 'matrix':
      return normalizeMatrixSpec(raw);
    case 'quadrant':
      return normalizeQuadrantSpec(raw);
    case 'bipartite':
      return normalizeBipartiteSpec(raw);
    case 'board':
      return normalizeBoardSpec(raw);
    case 'balance':
      return normalizeBalanceSpec(raw);
    case 'cycle':
      return normalizeCycleSpec(raw);
    case 'tree':
      return normalizeTreeSpec(raw);
    case 'venn':
      return normalizeVennSpec(raw);
    case 'bullseye':
      return normalizeBullseyeSpec(raw);
    case 'range-bar':
      return normalizeRangeBarSpec(raw);
    case 'cartesian-plot':
      return normalizeCartesianPlotSpec(raw);
    case 'concept-map':
      return normalizeConceptMapSpec(raw);
    case 'split-compare':
      return normalizeSplitCompareSpec(raw);
    case 'state-strip':
      return normalizeStateStripSpec(raw);
    default:
      return null;
  }
}


/** balance：两边各自的分量（weight 由代码换算成倾角，模型只给数）。 */
function normalizeBalanceSide(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object') return null;
  const side = value as Record<string, unknown>;
  const head = toFigureLabel(side.head, SPEC.labelMax);
  if (!head) return null;
  const items = toStringList(side.items, SPEC.itemsMax, SPEC.itemTextMax);
  const sub = toFigureText(side.sub, SPEC.subMax);
  const weight = toBoundedInt(side.weight, 0, 10);
  return { head, items, ...(sub ? { sub } : {}), ...(weight !== null ? { weight } : {}) };
}

function normalizeBalanceSpec(raw: Record<string, unknown>): Record<string, unknown> | null {
  const left = normalizeBalanceSide(raw.left);
  const right = normalizeBalanceSide(raw.right);
  if (!left || !right) return null;
  if (!(left.items as unknown[]).length || !(right.items as unknown[]).length) return null;
  const title = toFigureText(raw.title, SPEC.titleMax);
  const note = toFigureText(raw.note, SPEC.noteMax);
  const pivotLabel = toFigureText(raw.pivotLabel, SPEC.subMax);
  const focus = normalizeSide(raw.focus, ['left', 'right']);
  return {
    left,
    right,
    ...(pivotLabel ? { pivotLabel } : {}),
    ...(focus ? { focus } : {}),
    ...(title ? { title } : {}),
    ...(note ? { note } : {}),
  };
}

/**
 * split-compare（2026-10-26）：正误并排对比画布。
 *
 * 为什么单独一种图型：纠错语境下学生要看的不是「正确的抽象描述」，而是
 * **自己的做法和正确做法差在哪一步**——左右并排、行行对齐，delta 一句话点破分叉点。
 * 这是「动作诊所」节奏（diagnose/refine 任务）的专属图型，也是误区预判（misconceptionHints）
 * 的首选载体；compare 是双栏列表（已退役），split-compare 的两栏是**同一动作的两种走法**，
 * 行与行之间有对应关系，不是两段文字。
 *
 * 约束：left/right 必填（head ≤18 字，rows 1~4，每行 label 必填 ≤18 字、sub 可选 ≤22 字）；
 * delta 可选（label ≤22 字，at 为 1-based 行号、越界丢弃）；tone 只认四种。
 */
function normalizeSplitCompareSpec(raw: Record<string, unknown>): Record<string, unknown> | null {
  const normalizePanel = (panelRaw: unknown): Record<string, unknown> | null => {
    if (!panelRaw || typeof panelRaw !== 'object') return null;
    const panel = panelRaw as Record<string, unknown>;
    // 栏头允许到 30 字：渲染侧折两行（14.5px × 2 行），不再把长栏头截成歧义半句
    const head = toFigureText(panel.head, 30);
    if (!head) return null;
    const rows: Array<Record<string, unknown>> = [];
    const seen = new Set<string>();
    for (const item of Array.isArray(panel.rows) ? panel.rows : []) {
      if (!item || typeof item !== 'object' || rows.length >= 4) continue;
      const row = item as Record<string, unknown>;
      // 40 字（英文句子按字符计，26 字会把 "I have finished the report yesterday" 截成半句）；
      // 超长截断加 …，渲染侧折三行
      const label = toFigureText(row.label, 40);
      if (!label || seen.has(label)) continue;
      seen.add(label);
      const sub = toFigureText(row.sub, SPEC.subMax);
      const tone = normalizeTone(row.tone, ['ok', 'warn', 'accent', 'neutral']);
      rows.push({
        label,
        ...(sub ? { sub } : {}),
        ...(tone ? { tone } : {}),
      });
    }
    if (!rows.length) return null;
    const tone = normalizeTone(panel.tone, ['ok', 'warn', 'accent', 'neutral']);
    return { head, rows, ...(tone ? { tone } : {}) };
  };
  const left = normalizePanel(raw.left);
  const right = normalizePanel(raw.right);
  if (!left || !right) return null;
  // 「逐句对账表」拒绝（2026-11-12 实证 st_1794451502004：订票回复逐句回看被装进 split-compare，
  // 右栏「有没有依据」判定整列可见——老师提问的瞬间答案就印在题干正下方；两轮重画时
  // 有/没有口径还当场反转）。split-compare 是「同一动作的两种走法」的正误交锋，
  // 不是「句子 vs 来源判断」的制表对账：右栏头带「有没有/依据/来源」语义、或右栏多行
  // 以「有：/没有：」开头的，整图拒绝——对账该用 matrix（判定格留白让学生填）或直接写正文。
  const rightHead = String(right.head || '');
  const rightRows = right.rows as Array<Record<string, unknown>>;
  // 「逐句对账表」的判据（2026-12-05 收紧）：
  //   要拒绝的是**右栏整列是判定结果**（句子 → 有/没有依据），因为判定的瞬间学生就看到了答案；
  //   而不是任何提到「依据/来源」的对照。此前只要右栏头含「依据|来源|出处」就整图拒绝，
  //   实测误杀面很大：`条款依据`、`假设顺序（先讲调减依据）`、`材料原句（依据）` 这些都是
  //   正常的正误并排（左栏错误做法、右栏正确依据），拒掉之后这节课就没有对比图可看了。
  //   现在要求**两条同时成立**才拒：① 右栏整列是判定式（有：/没有： 或 是/否/成立/不成立开头的短行）；
  //   ② 右栏行数 ≥2 且占比 ≥60%（单条判定不构成"对账表"）。
  const verdictRowRe = /^(?:有|没有|无|是|否|成立|不成立|对|错|可以|不可以)[：:，,\s]/;
  const verdictRows = rightRows.filter((r) => verdictRowRe.test(String(r.label || ''))).length;
  const verdictShare = rightRows.length > 0 ? verdictRows / rightRows.length : 0;
  const headNamesVerdict = /(有没有|是否有|对不对|成立吗|能不能)/.test(rightHead);
  if ((headNamesVerdict && rightRows.length >= 2) || (rightRows.length >= 2 && verdictRows >= 2 && verdictShare >= 0.6)) {
    logger.warn('[TeachingTurnAgent] split-compare 右栏整列是判定结果（会把答案印在题干下方），整图拒绝——对账用 matrix 留白或正文', {
      rightHead,
      verdictRows,
      rightRows: rightRows.length,
      verdictShare: Math.round(verdictShare * 100) / 100,
    });
    return null;
  }
  // V8：两栏行数差 >2 = 对照不成立（差 1~2 行由渲染侧「?」空槽兜住，差 3+ 才整图拒绝）
  const leftLen = (left.rows as unknown[]).length;
  const rightLen = (right.rows as unknown[]).length;
  if (Math.abs(leftLen - rightLen) > 2) return null;
  // 两栏内容完全相同 = 不是对比（外盲评 V4 #2：两侧代码一字不差，学生看不到差异）
  const leftSeq = (left.rows as Array<Record<string, unknown>>).map((r) => r.label).join('');
  const rightSeq = (right.rows as Array<Record<string, unknown>>).map((r) => r.label).join('');
  if (leftSeq === rightSeq) return null;
  // at 是 1-based 行号，超过两栏最大行数就是指向不存在的行——高亮会落空，直接丢
  const rowCount = Math.max((left.rows as unknown[]).length, (right.rows as unknown[]).length);
  let delta: Record<string, unknown> | null = null;
  if (raw.delta && typeof raw.delta === 'object') {
    const deltaRaw = raw.delta as Record<string, unknown>;
    const deltaLabel = toFigureText(deltaRaw.label, SPEC.deltaMax);
    if (deltaLabel) {
      let at = toFiniteNumber(deltaRaw.at);
      // 标签里点名了「第 n 步/行」就按标签落点：模型给的 at 与它自己写的句子打架时
      // （白板 v4 实拍：标签「分叉在第二步」+ at=1），学生读到的是两句话矛盾，标签才算数
      const named = deltaLabel.match(/第\s*([0-9一二三四五六七八九十两]+)\s*[步行]/);
      const namedAt = named ? chineseOrdinal(named[1]) : null;
      if (namedAt !== null && namedAt !== at && namedAt >= 1 && namedAt <= rowCount) at = namedAt;
      delta = { label: deltaLabel, ...(at !== null && at >= 1 && at <= rowCount ? { at: Math.floor(at) } : {}) };
    }
  }
  const title = toFigureText(raw.title, SPEC.titleMax);
  return {
    left,
    right,
    ...(delta ? { delta } : {}),
    ...(title ? { title } : {}),
  };
}

/**
 * state-strip（2026-10-26）：状态条带——不回头的进程分帧速写。
 *
 * 为什么单独一种图型：过程类知识（三次握手、编译四步、消化流程、翻案时间线）的
 * 本体是「状态随阶段推进」，cycle 画成环会误导（它不回原点），cartesian 又没有
 * 离散阶段轴。条带帧间箭头就是「下一步」，帧内要点是该时刻的状态快照。
 *
 * 约束：frames 2~8（label ≤18 字），每帧 items 0~3 条（≤18 字）；同一条目跨帧
 * 复用由模型自己重写（渲染不做状态对齐）；note ≤160 字；tone 只认四种。
 *
 * 上限 5→8（2026-11-12 实测修复）：8 轮对话的板书在归一化时被截成 5 帧，标题仍写
 * 「八轮对话」——学生看到的图与任务/老师嘴里的帧数对不上，模型还把系统自己的截断
 * 归因成「学生误以为板书只有五轮」并写进卡点。超过 8 帧仍会丢，丢帧时在 spec 上记
 * `truncatedFrames`，boardContext（describeBoardForTeacher）显式声明是系统截断，
 * 防止模型再把残缺板书归因给学习者。
 */
const STATE_STRIP_MAX_FRAMES = 8;
function normalizeStateStripSpec(raw: Record<string, unknown>): Record<string, unknown> | null {
  const frames: Array<Record<string, unknown>> = [];
  let droppedFrames = 0;
  for (const item of Array.isArray(raw.frames) ? raw.frames : []) {
    if (!item || typeof item !== 'object') continue;
    if (frames.length >= STATE_STRIP_MAX_FRAMES) {
      droppedFrames += 1;
      continue;
    }
    const frame = item as Record<string, unknown>;
    const label = toFigureLabel(frame.label, SPEC.labelMax);
    if (!label) continue;
    const items: string[] = [];
    const seen = new Set<string>();
    for (const rawItem of Array.isArray(frame.items) ? frame.items : []) {
      if (items.length >= 3) break;
      const text = typeof rawItem === 'string' ? toFigureLabel(rawItem, SPEC.labelMax) : null;
      if (!text || seen.has(text)) continue;
      seen.add(text);
      items.push(text);
    }
    const tone = normalizeTone(frame.tone, ['ok', 'warn', 'accent', 'neutral']);
    frames.push({ label, items, ...(tone ? { tone } : {}) });
  }
  if (frames.length < 2) return null;
  const title = toFigureText(raw.title, SPEC.titleMax);
  const note = toFigureText(raw.note, SPEC.noteMax);
  if (droppedFrames > 0) {
    logger.warn('[TeachingTurnAgent] state-strip 帧数超上限已截断（boardContext 会向模型声明系统截断）', {
      kept: frames.length,
      dropped: droppedFrames,
    });
  }
  return {
    frames,
    ...normalizeSegmentMap(raw.frameSegments, frames.length, 'frameSegments'),
    ...(droppedFrames > 0 ? { truncatedFrames: droppedFrames } : {}),
    ...(title ? { title } : {}),
    ...(note ? { note } : {}),
  };
}

/** ladder：2~6 级台阶，state 决定实心/描边/虚线。 */
/**
 * range-bar（2026-10-21）：多组「从 A 到 B」的区间并排比较。
 *
 * 为什么单独一种图型：位置线只有一根轴，把「新组 3.1~3.8」「旧组 2.9~3.6」「均值差 0.5」
 * 挤到同一根线上，模型只能把 ΔY 画成 ΔX——落在现实中就是「周二到周六 = 0.7 个点」这种
 * 数学上自相矛盾的图（外审走查 #4~#7/#13~#15）。区间有自己的轨道：每条一行，长度就是区间。
 *
 * 契约：rows 2~4 条（label 必填、from/to 必为数字且不相等，顺序由代码归一）；
 * unit 走短单位白名单；marks 最多 2 个参考点（如「汇报的均值差」）；tone 只认四种。
 */
function normalizeRangeBarSpec(raw: Record<string, unknown>): Record<string, unknown> | null {
  const rows: Array<Record<string, unknown>> = [];
  for (const item of Array.isArray(raw.rows) ? raw.rows : []) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    const label = toFigureLabel(row.label, SPEC.labelMax);
    if (!label) continue;
    const a = toFiniteNumber(row.from);
    const b = toFiniteNumber(row.to);
    if (a === null || b === null || a === b) continue;
    const tone = normalizeTone(row.tone, ['ok', 'warn', 'accent', 'neutral']);
    rows.push({
      label,
      from: Math.min(a, b),
      to: Math.max(a, b),
      ...(tone ? { tone } : {}),
    });
    if (rows.length >= 4) break;
  }
  if (rows.length < 2) return null;

  const marks: Array<Record<string, unknown>> = [];
  for (const item of Array.isArray(raw.marks) ? raw.marks : []) {
    if (!item || typeof item !== 'object') continue;
    const mark = item as Record<string, unknown>;
    const at = toFiniteNumber(mark.at);
    if (at === null) continue;
    const label = toFigureText(mark.label, SPEC.subMax);
    marks.push({ at, ...(label ? { label } : {}) });
    if (marks.length >= 2) break;
  }

  const title = toFigureText(raw.title, SPEC.titleMax);
  const note = toFigureText(raw.note, SPEC.noteMax);
  const unit = normalizeAxisUnit(raw.unit);
  return {
    rows,
    ...(marks.length ? { marks } : {}),
    ...(unit ? { unit } : {}),
    ...(title ? { title } : {}),
    ...(note ? { note } : {}),
  };
}

/**
 * concept-map：概念图（2026-10-23 用户定调：要概念可视化，不是出题）。
 *
 * 与其它图型的区别：节点不是「这一轮提到的对象」，而是**知识结构里的概念要素**
 * （概念/过程/量/条件），边不是「指向」，而是**有名字的关系**（产生/供给/构成/依赖/导致/对比）。
 * 学生看图是在建立知识结构，不是在核对某个答案。
 *
 * 约束：
 * - 节点 2~10 个、边 1~14 条；边必须两端都在节点里（悬空边丢弃）；
 * - 关系名（≤10 字）能带就带：带名的边保留名字；没名字的边保留为结构线
 *   （2026-11-28 对齐 895ed6fb——关系名可以由教学补足，先不因缺名丢掉整段结构；
 *   渲染层把无标签边画成裸箭头，同端点边合并时后到带名会回填）；
 * - 允许 layer（0~3）指定层级，缺省由渲染器按最长路径自动分层。
 */
function normalizeConceptMapSpec(raw: Record<string, unknown>): Record<string, unknown> | null {
  const nodes: Array<Record<string, unknown>> = [];
  const seen = new Set<string>();
  for (const item of Array.isArray(raw.nodes) ? raw.nodes : []) {
    if (!item || typeof item !== 'object') continue;
    const node = item as Record<string, unknown>;
    const id = toFigureLabel(node.id, 24);
    const label = toFigureLabel(node.label, SPEC.labelMax);
    if (!id || !label || seen.has(id)) continue;
    seen.add(id);
    const sub = toFigureText(node.sub, SPEC.subMax);
    const tone = normalizeTone(node.tone, ['accent', 'ok', 'warn', 'neutral']);
    const layer = toBoundedInt(node.layer, 0, 3);
    nodes.push({ id, label, ...(sub ? { sub } : {}), ...(tone ? { tone } : {}), ...(layer !== null ? { layer } : {}) });
    if (nodes.length >= 10) break;
  }
  if (nodes.length < 2) return null;

  const edges: Array<Record<string, unknown>> = [];
  const edgeByKey = new Map<string, number>();
  for (const item of Array.isArray(raw.edges) ? raw.edges : []) {
    if (!item || typeof item !== 'object') continue;
    const edge = item as Record<string, unknown>;
    const from = toFigureLabel(edge.from, 24);
    const to = toFigureLabel(edge.to, 24);
    const label = toFigureLabel(edge.label, 10);
    if (!from || !to || from === to || !seen.has(from) || !seen.has(to)) continue;
    // V8（外盲评：两条边挤成一条，学生分不清 A→B 是一个关系还是两个）：同端点合并，
    // 关系名并成「A、B」——并列关系本来就是一个关系
    const key = `${from}${to}`;
    const existing = edgeByKey.get(key);
    if (existing !== undefined) {
      const prev = edges[existing];
      const prevLabel = String(prev.label ?? '');
      if (label && prevLabel && !prevLabel.split('、').includes(label) && prevLabel.length + label.length + 1 <= 10) {
        prev.label = `${prevLabel}、${label}`;
      } else if (label && !prevLabel) {
        prev.label = label;
      }
      continue;
    }
    const tone = normalizeTone(edge.tone, ['accent', 'ok', 'warn', 'neutral']);
    const dash = normalizeDash(edge.dash);
    edgeByKey.set(key, edges.length);
    edges.push({ from, to, ...(label ? { label } : {}), ...(tone ? { tone } : {}), ...(dash ? { dash } : {}) });
    if (edges.length >= 14) break;
  }
  if (!edges.length) return null;

  // 没有任何边连到的节点是孤岛：概念图里它既不属于结构也不解释什么，剪掉。
  const used = new Set<string>();
  for (const e of edges) {
    used.add(String(e.from));
    used.add(String(e.to));
  }
  const kept = nodes.filter((n) => used.has(String(n.id)));
  if (kept.length < 2) return null;

  const title = toFigureText(raw.title, SPEC.titleMax);
  const readout = toFigureText(raw.takeaway, SPEC.noteMax);
  return {
    nodes: kept,
    edges,
    ...(title ? { title } : {}),
    ...(readout ? { takeaway: readout } : {}),
  };
}

/**
 * cartesian-plot：二维科学坐标图（2026-10-23）。
/**
 * 归一化老师请求的课堂结构图（契约见 `TeachingTurnOutput.diagram`，2026-09-27 双通道重构）。
 *
 * 规则（宁缺毋滥）：
 * - 只认 mermaid（缺省 engine 视为 mermaid；其他引擎值 → 整块丢弃）；
 * - `code` 非空才保留；剥掉模型习惯包的 ```mermaid 围栏；裁行过滤后超过长度上限 → 丢弃
 *   （截断必然产生坏语法，丢弃比截断诚实）；
 * - **出口过滤危险/干扰指令**：`%%{` 配置块、`click`、`href` 整行剔除——
 *   前端 securityLevel:'strict' 是二道防线，这里是首道（纵深防御）；
 * - `caption` 裁长；空串归 null。
 */
const VISUAL_INTENT_RELATIONS = new Set(['position', 'range', 'trajectory', 'split', 'overlap', 'hierarchy', 'cycle', 'matrix', 'structure', 'none']);
const VISUAL_INTENT_KINDS = new Set<TeachingFigureKind>([
  'position-line', 'range-bar', 'cartesian-plot', 'split-compare', 'venn', 'tree', 'cycle', 'matrix', 'concept-map', 'state-strip',
]);

/**
 * 视觉意图归一化（2026-11-26）：模型只交关系与焦点，不写绘图 JSON。
 * need=false / focus 为空 → 不产出（等于本轮不介入）；relation 未知按 structure 兜底；
 * kindHint 只接受白名单图型，避免模型把非法形状带进视觉节点。
 */
export function normalizeVisualIntent(raw: unknown): { visualIntent: TeachingVisualIntent } | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  if (record.need !== true) return null;
  const focus = String(record.focus ?? '').trim().slice(0, 120);
  if (!focus) return null;
  const relationRaw = String(record.relation ?? '').trim();
  const relation = (VISUAL_INTENT_RELATIONS.has(relationRaw) ? relationRaw : 'structure') as TeachingVisualIntent['relation'];
  const kindRaw = String(record.kindHint ?? '').trim() as TeachingFigureKind;
  const kindHint = VISUAL_INTENT_KINDS.has(kindRaw) ? kindRaw : null;
  return { visualIntent: { need: true, relation, focus, ...(kindHint ? { kindHint } : {}) } };
}

export function normalizeDiagram(raw: unknown): { diagram: NonNullable<TeachingTurnOutput['diagram']> } | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const engine = typeof record.engine === 'string' ? record.engine.trim().toLowerCase() : '';
  if (engine && engine !== 'mermaid') return null;
  let code = typeof record.code === 'string' ? record.code.trim() : '';
  if (!code) return null;
  code = code.replace(/^```(?:mermaid)?[ \t]*\r?\n/i, '').replace(/\r?\n?```[ \t]*$/, '');
  const filtered = code
    .split('\n')
    .filter((line) => !/^\s*%%\{/.test(line) && !/^\s*click\b/i.test(line) && !/^\s*href\b/i.test(line))
    .join('\n')
    .trim();
  if (!filtered || filtered.length > 1500) return null;
  const caption = typeof record.caption === 'string' ? record.caption.trim().slice(0, 200) : '';
  return { diagram: { engine: 'mermaid', code: filtered, caption: caption || null } };
}

/**
 * 归一化教师补充请求（活的 path 批次 E）。
 * 宁缺毋滥：topic 非空才保留；query 裁长；编排层做真正裁决（每 session 至多一次、
 * 主线未覆盖才准用），模型只负责把"缺什么"说清楚。
 */
export function normalizeSupplement(value: unknown): { supplement: { topic: string; query: string | null } } | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  const topic = typeof record.topic === 'string' ? record.topic.trim().slice(0, 80) : '';
  if (!topic) return null;
  const query = typeof record.query === 'string' && record.query.trim()
    ? record.query.trim().slice(0, 120)
    : null;
  return { supplement: { topic, query } };
}

/**
 * 归一化老师请求的教学配图（契约见 `TeachingTurnOutput.visual`）。
 *
 * 规则（与其它可选输出同风格：宁缺毋滥）：
 * - `prompt` 非空才保留（空/非字符串 → 整块丢弃，不编造）；
 * - `caption` / `kind` 裁长；空串归一成 null；
 * - 单张（本字段天然只有一张），真正的"要不要画"由代码闸门裁决（服务侧）。
 */
export function normalizeVisual(raw: unknown): { visual: NonNullable<TeachingTurnOutput['visual']> } | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const prompt = typeof record.prompt === 'string' ? record.prompt.trim().slice(0, 800) : '';
  if (!prompt) return null;
  const caption = typeof record.caption === 'string' ? record.caption.trim().slice(0, 200) : '';
  const kind = typeof record.kind === 'string' ? record.kind.trim().slice(0, 40) : '';
  return { visual: { prompt, caption: caption || null, kind: kind || null } };
}
