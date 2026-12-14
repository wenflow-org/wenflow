/**
 * 条件条款解析/求值（2026-09-23；2026-11-30 补全为显式条件）。
 *
 * 通用实现：任何 skill 的编译产物都可用。当前接线方：teaching-turn（54 条）、path-task-design。
 * 条件条款只在对应输入**真的满足条件**时才发送（teaching-turn 2026-11-30 实测 54 条 / 16,842 字
 * = 编译产物的 38.1%；常驻段 25,248 字）。
 *
 * 为什么不"逐请求删 system"：规则原本在 system **前缀**里，逐请求改动会让前缀缓存整块失效
 * （连后面的 payload 一起重算），净亏。改为：system 只留常驻规则（稳定 → 可缓存），
 * 条件条款按需注入**本来就逐回合变化**的载荷尾部（`conditionalRules`）。
 *
 * 条件怎么声明（2026-11-30）：yaml 条目以 `〔when:<条件>〕` 开头即为条件条款——运行时剥掉标记、按条件求值。
 * - 条件语法：`路径`（有值即成立：null/undefined/false/空串/空数组/空对象不算）、`!`、`&&`、`||`、括号、
 *   `路径 === 字面量` / `!==`（字面量：'串'、"串"、true/false/null、数字）。路径对着**该 skill 的原始输入
 *   形状**求值，不是重排后的载荷键名（teaching-turn 的 checkpointHistory 就装配在 scenario 下）。
 * - 边界约束段**只认显式标记**：约束正文里「若输入提供 X」多半是行文，按开头猜会猜错键而静默丢条款。
 * - 执行规则段保留 2026-09-23 的「开头猜」作为回退：DB 里未重编译的旧产物行为不变。
 * - 条件写错（语法不合法）时按**成立**处理——宁可多注一条，也不静默漏掉一条硬约束；测试负责拦住写错的标记。
 */
export type ConditionalItemKind = 'rule' | 'constraint';

export const CORE_RULE_SCOPES = ['session', 'path', 'turn'] as const;
export type CoreRuleScope = (typeof CORE_RULE_SCOPES)[number];

export interface ConditionalRule {
  /**
   * 条目正文里引用的输入字段路径（旧版按开头猜出来的键，供既有脚本/诊断按 key 取条目）。
   * 显式标记的条目以 `when` 为准，`key` 只是正文里抽出的第一个路径。
   */
  key: string;
  /** 显式条件（`〔when:…〕` 标记里的原文）；null = 旧版规则（按 key 判存在 / 走 overrides） */
  when: string | null;
  /** 缓存作用域（可选；来自结构化 rule `{ when, scope, text }` 或 `〔when:...; scope:...〕`） */
  scope?: CoreRuleScope | null;
  /** 来源段：rule = 执行规则，constraint = 边界约束 */
  kind: ConditionalItemKind;
  /** 条目正文（去掉编号/项目符号与标记） */
  text: string;
}

const CONDITIONAL_RULE_LEAD = /^(?:若输入提供|如果输入提供|若 classroomEventContext)/;
/** 显式条件标记：条目正文以此开头（〔〕 不是 YAML 指示符，plain scalar 可直接以它起头） */
const CONDITIONAL_MARKER = /^〔when:(.*?)(?:;\s*scope:(session|path|turn))?〕/;

/** 将结构化条件条目序列化为编译器标准标记前缀 */
export function formatConditionalRuleMarker(
  when: string,
  text: string,
  scope?: CoreRuleScope | null
): string {
  const cleanWhen = when.trim();
  const cleanText = text.trim();
  return scope ? `〔when:${cleanWhen}; scope:${scope}〕${cleanText}` : `〔when:${cleanWhen}〕${cleanText}`;
}

/** 参与切分的段：执行规则按编号切条，边界约束按项目符号切条 */
const CONDITIONAL_SECTIONS: ReadonlyArray<{ heading: string; kind: ConditionalItemKind; itemStart: RegExp }> = [
  { heading: '## 执行规则', kind: 'rule', itemStart: /^\d+\.\s*(.*)$/ },
  { heading: '## 边界约束', kind: 'constraint', itemStart: /^-\s+(.*)$/ },
];

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** 值条件（字段常在、但值通常不满足）：不能只判"字段存在" */
const CONDITIONAL_RULE_OVERRIDES: Record<string, (input: unknown) => boolean> = {
  'controls.temporalGap': (input) =>
    (asRecord(asRecord(input).controls).temporalGap as { isLongGap?: boolean } | undefined)?.isLongGap === true,
  // 「若输入提供 behavioralProfile」抽键得顶层 `behavioralProfile`，但字段的**装配位置**是
  // `scenario.behavioralProfile`（teaching-turn-shared.ts 组 scenario 时在该键下）——缺这条覆盖时
  // hasPathValue 走顶层恒 false，规则被静默剥离，模型看不到"怎么用行为投影"（2026-10-17 实测）。
  behavioralProfile: (input) => {
    const v = asRecord(asRecord(input).scenario).behavioralProfile;
    return v != null && typeof v === 'object' && Object.keys(v as object).length > 0;
  },
};

/** 从规则正文里抽出它引用的输入字段路径（如 `scenario.materials`）。 */
function extractRuleField(ruleText: string): string {
  const backticked = ruleText.match(/`([a-zA-Z_][a-zA-Z0-9_]*(?:\.[a-zA-Z_][a-zA-Z0-9_]*)+)`/);
  if (backticked) return backticked[1];
  const plain = ruleText.match(/(?:输入提供|输入里|输入包含)\s*([a-zA-Z_][a-zA-Z0-9_]*(?:\.[a-zA-Z_][a-zA-Z0-9_]*)*)/);
  if (plain) return plain[1];
  const anyPath = ruleText.match(/([a-zA-Z_][a-zA-Z0-9_]*\.[a-zA-Z_][a-zA-Z0-9_.]*)/);
  return anyPath ? anyPath[1] : '';
}

/** 路径取值（非空即存在）：数组看长度、字符串看 trim、boolean 只认 true。 */
function hasPathValue(root: unknown, path: string): boolean {
  if (!path) return false;
  let current: unknown = root;
  for (const segment of path.split('.')) {
    if (current == null || typeof current !== 'object') return false;
    current = (current as Record<string, unknown>)[segment];
  }
  if (current == null || current === false) return false;
  if (Array.isArray(current)) return current.length > 0;
  if (typeof current === 'string') return current.trim().length > 0;
  return true;
}

// —— 显式条件求值（〔when:…〕）——
// 语法：or := and ('||' and)* ｜ and := unary ('&&' unary)* ｜ unary := '!' unary | primary
//      primary := '(' or ')' | 路径 [('===' | '!==') 字面量]
// 语义：裸路径 = 有值（isPresent）；路径缺失时 `=== 字面量` 为假、`!==` 为真。求值对象是**原始 input**。

type ConditionFn = (input: unknown) => boolean;
type ConditionLiteral = string | number | boolean | null;
type ConditionOp = '!' | '&&' | '||' | '===' | '!==' | '(' | ')';
type ConditionToken =
  | { type: 'path'; value: string }
  | { type: 'literal'; value: ConditionLiteral }
  | { type: 'op'; value: ConditionOp };

/** 路径原始取值（不判存在性） */
function readPath(root: unknown, path: string): unknown {
  let current: unknown = root;
  for (const segment of path.split('.')) {
    if (current == null || typeof current !== 'object') return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

/** 显式条件用的「有值」判定：比 hasPathValue 多一条——空对象不算有值（行为投影等在无样本时会给 `{}`） */
function isPresent(value: unknown): boolean {
  if (value == null || value === false) return false;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'string') return value.trim().length > 0;
  if (typeof value === 'object') return Object.keys(value as object).length > 0;
  if (typeof value === 'number') return Number.isFinite(value);
  return true;
}

function literalEquals(value: unknown, literal: ConditionLiteral): boolean {
  if (literal === null) return value == null;
  if (typeof literal === 'boolean') return value === literal;
  if (typeof literal === 'number') return typeof value === 'number' && value === literal;
  return typeof value === 'string' && value === literal;
}

function tokenizeCondition(source: string): ConditionToken[] | null {
  const tokens: ConditionToken[] = [];
  let index = 0;
  while (index < source.length) {
    const rest = source.slice(index);
    if (/^\s/.test(rest)) {
      index += 1;
      continue;
    }
    const op = rest.match(/^(===|!==|&&|\|\||[!()])/);
    if (op) {
      tokens.push({ type: 'op', value: op[1] as ConditionOp });
      index += op[1].length;
      continue;
    }
    const quoted = rest.match(/^'([^']*)'|^"([^"]*)"/);
    if (quoted) {
      tokens.push({ type: 'literal', value: quoted[1] ?? quoted[2] ?? '' });
      index += quoted[0].length;
      continue;
    }
    const keyword = rest.match(/^(true|false|null)\b/);
    if (keyword) {
      tokens.push({ type: 'literal', value: keyword[1] === 'null' ? null : keyword[1] === 'true' });
      index += keyword[1].length;
      continue;
    }
    const number = rest.match(/^-?\d+(?:\.\d+)?\b/);
    if (number) {
      tokens.push({ type: 'literal', value: Number(number[0]) });
      index += number[0].length;
      continue;
    }
    const path = rest.match(/^[A-Za-z_][\w]*(?:\.[\w]+)*/);
    if (path) {
      tokens.push({ type: 'path', value: path[0] });
      index += path[0].length;
      continue;
    }
    return null; // 出现语法之外的字符 → 整条条件不合法
  }
  return tokens;
}

/** 把条件原文编译成求值函数；语法不合法返回 null（调用方按「成立」兜底，不静默丢条款） */
function compileCondition(source: string): ConditionFn | null {
  const tokens = tokenizeCondition(source);
  if (!tokens || tokens.length === 0) return null;
  let position = 0;
  const peek = (): ConditionToken | undefined => tokens[position];
  const take = (): ConditionToken | undefined => tokens[position++];
  const isOp = (token: ConditionToken | undefined, value: string): boolean =>
    token?.type === 'op' && token.value === value;

  const parsePrimary = (): ConditionFn | null => {
    const token = take();
    if (!token) return null;
    if (isOp(token, '(')) {
      const inner = parseOr();
      if (!inner || !isOp(take(), ')')) return null;
      return inner;
    }
    if (token.type === 'path') {
      const path = token.value;
      const operator = peek();
      if (operator?.type === 'op' && (operator.value === '===' || operator.value === '!==')) {
        take();
        const literal = take();
        if (!literal || literal.type !== 'literal') return null;
        const expected = literal.value;
        const expectEqual = operator.value === '===';
        return (input) => literalEquals(readPath(input, path), expected) === expectEqual;
      }
      return (input) => isPresent(readPath(input, path));
    }
    // 允许 〔when:true〕 / 〔when:false〕 作占位
    if (token.type === 'literal' && typeof token.value === 'boolean') {
      const constant = token.value;
      return () => constant;
    }
    return null;
  };
  const parseUnary = (): ConditionFn | null => {
    if (isOp(peek(), '!')) {
      take();
      const inner = parseUnary();
      return inner ? (input) => !inner(input) : null;
    }
    return parsePrimary();
  };
  const parseAnd = (): ConditionFn | null => {
    let left = parseUnary();
    while (left && isOp(peek(), '&&')) {
      take();
      const right = parseUnary();
      const previous = left;
      left = right ? (input) => previous(input) && right(input) : null;
    }
    return left;
  };
  const parseOr = (): ConditionFn | null => {
    let left = parseAnd();
    while (left && isOp(peek(), '||')) {
      take();
      const right = parseAnd();
      const previous = left;
      left = right ? (input) => previous(input) || right(input) : null;
    }
    return left;
  };

  const root = parseOr();
  return root && position === tokens.length ? root : null;
}

const CONDITION_CACHE = new Map<string, ConditionFn | null>();

/** 校验条件表达式语法是否合法 */
export function validateConditionSyntax(when: string): boolean {
  return compileCondition(when.trim()) !== null;
}

/** 提取条件表达式中的全部输入路径；语法非法时返回 null */
export function extractConditionPaths(when: string): string[] | null {
  const trimmed = when.trim();
  const tokens = tokenizeCondition(trimmed);
  if (!tokens || !compileCondition(trimmed)) return null;
  const seen = new Set<string>();
  const paths: string[] = [];
  for (const token of tokens) {
    if (token.type === 'path' && !seen.has(token.value)) {
      seen.add(token.value);
      paths.push(token.value);
    }
  }
  return paths;
}

/** 单条显式条件的求值入口（也供测试/诊断直接调用）；语法不合法 → null */
export function isConditionMet(when: string, input: unknown): boolean | null {
  let compiled = CONDITION_CACHE.get(when);
  if (compiled === undefined) {
    compiled = compileCondition(when);
    CONDITION_CACHE.set(when, compiled);
  }
  return compiled ? compiled(input) : null;
}

/** 条目正文属于条件条款则返回它，否则 null（= 常驻） */
function classifyConditionalItem(body: string, kind: ConditionalItemKind): ConditionalRule | null {
  const marker = body.match(CONDITIONAL_MARKER);
  if (marker) {
    const text = body.slice(marker[0].length).replace(/^\s+/, '');
    const scope = (marker[2] as CoreRuleScope | undefined) ?? null;
    // key 从正文（而非标记）里抽：与旧版按开头猜出来的键保持一致，既有按 key 取条目的脚本不受影响；
    // 正文里没有路径时退回条件里的第一个路径（仅供诊断/按 key 取条目，判定一律以 when 为准）
    const textKey = extractRuleField(text);
    return {
      key: textKey || marker[1].match(/[A-Za-z_][\w]*(?:\.[\w]+)*/)?.[0] || '',
      when: marker[1].trim(),
      scope,
      kind,
      text,
    };
  }
  // 回退：只有执行规则段认「开头猜」（旧产物兼容）；约束段的「若输入提供」是行文，不当条件
  if (kind === 'rule' && CONDITIONAL_RULE_LEAD.test(body)) {
    return { key: extractRuleField(body), when: null, kind, text: body };
  }
  return null;
}

/**
 * 把编译产物切成「常驻提示词」与「条件条款」：条件条款从 system 里摘出（执行规则常驻部分重编号，
 * 规则之间无编号互引 → 安全），由 buildPromptInput 在条件成立时注入载荷尾部。
 * 执行规则段：显式标记 + 旧版开头猜；边界约束段：只认显式标记。
 */
export function splitConditionalRules(systemPrompt: string): { stable: string; rules: ConditionalRule[] } {
  const source = String(systemPrompt || '');
  const lines = source.split('\n');
  const rules: ConditionalRule[] = [];
  const rebuiltSections: Array<{ start: number; end: number; lines: string[] }> = [];

  for (const section of CONDITIONAL_SECTIONS) {
    const start = lines.findIndex((line) => line.trim() === section.heading);
    if (start < 0) continue;
    let end = lines.length;
    for (let index = start + 1; index < lines.length; index += 1) {
      if (/^##\s/.test(lines[index])) {
        end = index;
        break;
      }
    }

    const resident: string[] = [];
    let buffer: string[] | null = null;
    let firstItemIndex = -1;
    let lastItemEnd = start;
    const capturedBefore = rules.length;
    const flush = () => {
      if (!buffer) return;
      const body = buffer.join('\n');
      buffer = null;
      const conditional = classifyConditionalItem(body, section.kind);
      if (conditional) rules.push(conditional);
      else resident.push(body);
    };
    for (let index = start + 1; index < end; index += 1) {
      if (/^###\s/.test(lines[index])) {
        flush();
        break;
      }
      const match = lines[index].match(section.itemStart);
      if (match) {
        flush();
        if (firstItemIndex < 0) firstItemIndex = index;
        buffer = [match[1]];
        lastItemEnd = index + 1;
      } else if (buffer && lines[index].trim()) {
        buffer.push(lines[index]); // 续行（当前产物无，保留以防条目改写为多行）
        lastItemEnd = index + 1;
      }
    }
    flush();

    if (rules.length === capturedBefore) continue; // 本段没有被摘出的条目 → 原样保留
    const head = lines.slice(start + 1, firstItemIndex); // 标题与首条之间（当前产物为一个空行）
    const tail = lines.slice(lastItemEnd, end); // 末条与下一节之间（当前产物为一个空行；末段则含结尾换行）
    const body = resident.map((item, index) => (section.kind === 'rule' ? `${index + 1}. ${item}` : `- ${item}`));
    rebuiltSections.push({
      start: start + 1,
      end,
      lines: body.length > 0 ? [...head, ...body, ...tail] : (tail.length > 0 ? tail : head),
    });
  }

  if (rules.length === 0) return { stable: source, rules: [] };
  const stableLines = [...lines];
  // 从后往前替换，前面的区间的下标不受影响
  for (const section of rebuiltSections.sort((a, b) => b.start - a.start)) {
    stableLines.splice(section.start, section.end - section.start, ...section.lines);
  }
  return { stable: stableLines.join('\n'), rules };
}

/** 本轮适用的条件条款（显式条件按语法求值；旧版规则按输入存在性 / overrides 判定）。 */
export function selectApplicableItems(rules: ConditionalRule[], input: unknown): ConditionalRule[] {
  return rules.filter((rule) => {
    if (rule.when != null) {
      const met = isConditionMet(rule.when, input);
      return met === null ? true : met; // 条件写错 → 按成立兜底（多注一条，不静默丢硬约束）
    }
    const override = CONDITIONAL_RULE_OVERRIDES[rule.key];
    if (override) return override(input);
    return hasPathValue(input, rule.key);
  });
}

/** 本轮适用的条件条款正文（保持原顺序：执行规则在前、边界约束在后）。 */
export function selectApplicableRules(rules: ConditionalRule[], input: unknown): string[] {
  return selectApplicableItems(rules, input).map((rule) => rule.text);
}

/**
 * 提取条件条款引用的全部输入路径（用于前缀缓存分层：区分「整课恒定条款」与「逐回合变化条款」）。
 * 显式标记按词法器抽取（不把引号字面量或 true/false/null 误当路径）；语法非法时返回空数组（保守判为动态）。
 */
export function extractRuleConditionPaths(rule: Pick<ConditionalRule, 'when' | 'key'>): string[] {
  if (rule.when != null) {
    const tokens = tokenizeCondition(rule.when);
    if (!tokens || !compileCondition(rule.when)) return [];
    return tokens
      .filter((token): token is { type: 'path'; value: string } => token.type === 'path')
      .map((token) => token.value);
  }
  return rule.key ? [rule.key] : [];
}

/**
 * 将已命中的条件条款按「会话内恒定 / 逐回合可变」拆分为两桶（2026-12-13 前缀缓存优化）。
 * 只有当一条条款引用的**全部**路径都满足 `isStablePath` 时才归入 `stable`（可并入 system 参与 KV 复用）；
 * 任一路径可变或无法确定时一律留在 `dynamic`（保守兜底，绝不污染 system 前缀）。
 */
export function partitionConditionalItems(
  items: readonly ConditionalRule[],
  isStablePath: (path: string) => boolean
): { stable: ConditionalRule[]; dynamic: ConditionalRule[] } {
  const stable: ConditionalRule[] = [];
  const dynamic: ConditionalRule[] = [];
  for (const item of items) {
    if (item.scope === 'session' || item.scope === 'path') {
      stable.push(item);
      continue;
    }
    if (item.scope === 'turn') {
      dynamic.push(item);
      continue;
    }
    const paths = extractRuleConditionPaths(item);
    if (paths.length > 0 && paths.every(isStablePath)) {
      stable.push(item);
    } else {
      dynamic.push(item);
    }
  }
  return { stable, dynamic };
}
