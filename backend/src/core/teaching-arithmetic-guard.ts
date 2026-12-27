/**
 * 教学回复算式自检（2026-10-08 内容正确性专项第一刀）。
 *
 * 背景：宽域 A 轨裁判判 3/10 课 P0 知识性错误，其中回乘演示是「明知 728÷26 真实商
 * 非 130 仍用错数据」——算式写错是**可确定性检出**的一类（其余两类：幻觉纠正、条件
 * 讲解混乱，只能靠提示词契约+裁判尺）。本模块只做一件事：从教师回复里抽
 * 「a op b = c」形态的算式并复算，返回不匹配清单。是否重试/打标由调用方（引擎）决定。
 *
 * 精度优先（误报会触发无谓重试）：
 * - 只认 + ＋ × * ÷ / 与「两侧留白的 x/X」；**故意不收 -**（日期 2026-10、区间 3-5 人全是误报源）；
 * - 除法只在「两操作数均为整数且整除」时判定（不整除时 余数表述/四舍五入写法太多样）；
 * - 容差：0.5 绝对 或 0.5% 相对（整数书写的四舍五入、小数截断不算错）；
 * - `≈`/`~` 结尾接等式的跳过（诚实的近似表述）；
 * - 连式整条求值（2026-12-06）：此前只认两个操作数，「1200+860+…+640+1580=8050」被截成末两项去复算，
 *   「= 189，189 ÷ 3」还会把逗号后面的下一个数吃进声称值。留存语料回放（10-09～12-05，27,357 条教学回合
 *   产出）：旧实现 76 次命中，75 次是这两类误报，每次白花一轮重调，其中一次把算对的式子改错。现在整条按
 *   先乘除后加减求值，任一步判不了则整条不判；
 * - 边界不清不判（2026-12-06）：式子前面紧挨着算子或另一个数的一部分（「20万×0.0005×5 = 500」里的
 *   「0.0005×5」、「1,200+860」里的「200+860」），或者声称值后面紧挨着算子、或「逗号 + 数字」
 *   （「45×3÷9 = 45×3÷9 = 15」「= 189，189 ÷ 3 = 63」）——头部或尾部定不下来，整条不判。
 */

export interface ArithmeticMismatch {
  /** 原文匹配到的完整算式（含等号与声称值） */
  expr: string;
  /** 等号后声称的值 */
  stated: number;
  /** 复算得到的值 */
  actual: number;
}

// 数值：纯数字（可带小数）。千分位写法不解析——带千分位的式子头部截不全，由下面的边界规则整条不判
const NUMBER_PATTERN = String.raw`\d+(?:\.\d+)?`;
// 算子：单字符紧邻算子（x/X 不在此列——必须两侧留白才视为乘号）与「两侧留白的 x/X」
const OPERATOR_PATTERN = String.raw`(?:\s*[+＋×*÷/]\s*|\s+[xX]\s+)`;
// 连式：≥2 个操作数用算子串起，后接 = 与声称值（单操作数对是它的特例）
const EXPR_CHAIN_RE = new RegExp(
  String.raw`(${NUMBER_PATTERN}(?:${OPERATOR_PATTERN}${NUMBER_PATTERN})+)\s*[=＝]\s*(-?${NUMBER_PATTERN})`,
  'g',
);
const OPERATOR_TOKEN_RE = new RegExp(`(${OPERATOR_PATTERN})`);
const APPROX_PREFIX_RE = /[≈~～]\s*$/;
// 式子前面紧挨着算子、负号或另一个数的一部分：它只是更长式子/记号的尾巴（「-3 + 5」的首个操作数是负数，
// 而负号不参与求值），头部没法可靠求值
const TAIL_PREFIX_RE = /[-−－+＋×*÷/xX\d,.，]$/;
// 声称值后面紧挨着算子，或「逗号 + 数字」：等号右边又是式子的开头，或把结果复述一遍接着算
const STATED_TAIL_RE = /^\s*(?:[+＋×*÷/]|[xX]\s|[,，]\d)/;

function parseNumber(raw: string): number | null {
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

function withinTolerance(stated: number, actual: number): boolean {
  if (Math.abs(stated - actual) <= 0.5) return true;
  const relative = Math.abs(actual) > 0 ? Math.abs(stated - actual) / Math.abs(actual) : Infinity;
  return relative <= 0.005;
}

/** 单步 a op b；除法只在两操作数均为整数且整除时才判定，判不了返回 null */
function applyOperator(a: number, op: string, b: number): number | null {
  switch (op) {
    case '+':
    case '＋':
      return a + b;
    case '×':
    case 'x':
    case 'X':
    case '*':
      return a * b;
    case '÷':
    case '/':
      if (b === 0) return null;
      if (!Number.isInteger(a) || !Number.isInteger(b) || a % b !== 0) return null;
      return a / b;
    default:
      return null;
  }
}

/** 连式左边按先乘除后加减求值；任一步判不了（除零/非整除）→ null，整条不判 */
function evaluateChain(left: string): number | null {
  const tokens = left.trim().split(OPERATOR_TOKEN_RE).map((token) => token.trim());
  let total = 0;
  let term = parseNumber(tokens[0] ?? '');
  if (term === null) return null;
  for (let index = 1; index < tokens.length; index += 2) {
    const operator = tokens[index];
    const value = parseNumber(tokens[index + 1] ?? '');
    if (operator === undefined || value === null) return null;
    if (operator === '+' || operator === '＋') {
      total += term;
      term = value;
      continue;
    }
    const next = applyOperator(term, operator, value);
    if (next === null) return null;
    term = next;
  }
  return total + term;
}

/** 扫描教师回复里的算式，返回计算不匹配清单（原文出现顺序，按算式去重） */
export function findArithmeticMismatches(text: string | null | undefined): ArithmeticMismatch[] {
  const value = String(text ?? '');
  if (!value) return [];
  const out: ArithmeticMismatch[] = [];
  for (const match of value.matchAll(EXPR_CHAIN_RE)) {
    const [expr, leftRaw, statedRaw] = match;
    const index = match.index ?? 0;
    // ≈ / ~ 结尾接等式 = 诚实近似，不判
    if (APPROX_PREFIX_RE.test(value.slice(Math.max(0, index - 2), index))) continue;
    if (TAIL_PREFIX_RE.test(value.slice(0, index).replace(/\s+$/, ''))) continue;
    if (STATED_TAIL_RE.test(value.slice(index + expr.length))) continue;
    const stated = parseNumber(statedRaw);
    const actual = evaluateChain(leftRaw);
    if (stated === null || actual === null || withinTolerance(stated, actual)) continue;
    out.push({ expr, stated, actual });
  }
  const seen = new Set<string>();
  return out.filter((m) => (seen.has(m.expr) ? false : (seen.add(m.expr), true)));
}

/** 把不匹配清单整理成给模型的修复指令正文 */
export function describeMismatchesForRepair(mismatches: ArithmeticMismatch[]): string {
  return mismatches
    .map((m) => `「${m.expr}」——正确结果应为 ${Number.isInteger(m.actual) ? m.actual : m.actual.toFixed(2)}`)
    .join('；');
}
