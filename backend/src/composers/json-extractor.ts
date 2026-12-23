/**
 * JSON 提取器（共享核心）
 *
 * 三套提取逻辑在 2026-08 合入本模块（原 skills/structured-output-parser 已退役；
 * goal-conversation 的 structured-validator 复用本核心，仅保留领域校验）：
 *  - extractJsonObject：默认路径（callPrompt），先最简贪婪提取，失败后依次降级：
 *    直接 parse → 剥离代码围栏 → 修复残缺 JSON → 截取首个完整 JSON 对象。
 *    容错链在 2026-08-30 加入（修复 profile-learning-predict 等默认路径 INVALID_JSON 失败）。
 *  - extractStructuredPayloadWithDialogue：3 级策略（raw-trailing → code-fence → JSON: marker）
 *    + 不完整 JSON 修复 + 对话文本拆分（goal 阶段等需要"正文 + JSON"分离的场景）
 */

/**
 * 修复「字符串值内未转义的直引号」（2026-09-25 真课实测）：模型复述学员原话时常把
 * 弯引号 “…” 规范成直引号且忘记转义——`{"reply":"你把两盆的"不浇"拆成了两个机制"}`
 * 整段 JSON 直接非法（此前只能靠重试兜底 = 每回合两遍模型钱，真课实测 88% 中招）。
 * 判定规则：字符串内的 `"` 只有紧跟结构字符（/,/}/]/EOF）时才是收尾引号，其余补转义。
 */
function escapeInnerQuotes(raw: string): string {
  let out = '';
  let inString = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (escaped) {
      out += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      out += ch;
      escaped = true;
      continue;
    }
    if (ch !== '"') {
      out += ch;
      continue;
    }
    if (!inString) {
      out += ch;
      inString = true;
      continue;
    }
    let j = i + 1;
    while (j < raw.length && /\s/.test(raw[j])) j += 1;
    const next = j < raw.length ? raw[j] : '';
    // 结构字符：值串收尾（, } ] / EOF）与键串收尾（:）
    if (next === '' || next === ',' || next === '}' || next === ']' || next === ':') {
      out += ch;
      inString = false;
    } else {
      out += '\\"';
    }
  }
  return out;
}

/**
 * 双重编码的 JSON：模型把整个对象当字符串又序列化了一遍
 * （`"{\"reply\":\"…\",\"learnerState\":{…}}"`）。直接 JSON.parse 得到的是字符串，
 * 上层按字段取值就变成 missing reply——2026-10-22 夜间跑批里韩磊连续三次栽在这上面。
 */
function unwrapStringifiedJson(parsed: unknown): unknown {
  let value = parsed;
  for (let i = 0; i < 2 && typeof value === 'string'; i += 1) {
    const text = value.trim();
    if (!/^[[{]/.test(text)) break;
    try {
      value = JSON.parse(text);
    } catch {
      break;
    }
  }
  return value;
}

function findBalancedJsonObjectBounds(text: string): { start: number; end: number } | null {
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      if (start !== -1) inString = true;
      continue;
    }
    if (ch === '{') {
      if (start === -1) start = i;
      depth += 1;
    } else if (ch === '}' && start !== -1) {
      depth -= 1;
      if (depth === 0) {
        return { start, end: i + 1 };
      }
    }
  }
  return null;
}

function parseJsonLooseRaw(raw: string): { json: string; parsed: unknown } | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  // 1) 直接 parse
  try {
    return { json: raw.trim(), parsed: JSON.parse(raw.trim()) };
  } catch { /* fall through */ }
  // 2) 剥离 ```json / ``` 代码围栏后 parse
  const fenceMatch = raw.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
  if (fenceMatch) {
    try {
      return { json: fenceMatch[1], parsed: JSON.parse(fenceMatch[1]) };
    } catch { /* fall through */ }
  }
  // 3) 修复残缺 JSON（补右括号/尾逗号/冒号）后 parse。
  //    先剥离到首个 '{'，避免 ```json 前缀/解释文字干扰括号配对与 JSON.parse。
  const firstBrace = raw.indexOf('{');
  if (firstBrace !== -1) {
    const jsonish = raw.slice(firstBrace);
    // 截断的代码围栏：补上闭合标记后再按"围栏内 JSON"修复
    try {
      return { json: jsonish, parsed: safeJsonParse(jsonish) };
    } catch { /* fall through */ }
    // 3b) 字符串值内未转义直引号（模型复述学员弯引号的高发故障）
    try {
      const escaped = escapeInnerQuotes(jsonish);
      if (escaped !== jsonish) {
        return { json: escaped, parsed: safeJsonParse(escaped) };
      }
    } catch { /* fall through */ }
  }
  // 4) 截取首个完整 JSON 对象（字符串感知跨层括号配对，丢弃尾部截断/多余文本）
  const bounds = findBalancedJsonObjectBounds(raw);
  if (bounds) {
    const slice = raw.slice(bounds.start, bounds.end);
    try {
      return { json: slice, parsed: JSON.parse(slice) };
    } catch { /* fall through */ }
    // 4b) 括号配对截取 + 内嵌引号修复（组合拳）
    try {
      const escaped = escapeInnerQuotes(slice);
      return { json: escaped, parsed: safeJsonParse(escaped) };
    } catch { /* fall through */ }
  }
  return null;
}

function parseJsonLoose(raw: string): { json: string; parsed: unknown } | null {
  const result = parseJsonLooseRaw(raw);
  if (!result) return null;
  const unwrapped = unwrapStringifiedJson(result.parsed);
  if (unwrapped === result.parsed) return result;
  return { json: typeof unwrapped === 'string' ? result.json : JSON.stringify(unwrapped), parsed: unwrapped };
}

export function extractJsonObject(raw: string): { extractedJson: string | null; parsed: unknown | null } {
  const result = parseJsonLoose(raw);
  return result
    ? { extractedJson: result.json, parsed: result.parsed }
    : { extractedJson: raw?.trim() ? raw.match(/\{[\s\S]*\}/)?.[0] ?? null : null, parsed: null };
}

// ============================================================
// 3 级策略提取（含修复与对话文本拆分）
// ============================================================

export type StructuredParseMode = 'json-marker' | 'code-fence' | 'raw-json' | 'none';

export interface StructuredPayloadParseResult {
  parsedJson: unknown | null;
  dialogueText: string;
  parseMode: StructuredParseMode;
  /** 任一策略检测到 JSON 片段但解析失败（用于失败归因：json_parse_error vs missing_json_block） */
  parseError: boolean;
}

/**
 * 尝试修复不完整 JSON（缺右括号/尾逗号/末尾冒号/奇数引号）。
 * 修复仍是尽力而为，失败由调用方走下一级策略或判定解析失败。
 */
/**
 * 去掉 `}` / `]` 前的结构性尾逗号（`{"a":1,}` → `{"a":1}`）。
 *
 * 不能用 `/,\s*([}\]])/g` 直接替换：那会把**字符串内部**的 `,}` 也一起吃掉——
 * 实测键名 `"yb'}+,}X?c"` 被改成 `"yb'}+}X?c"`，键名静默损坏（2026-12-08 属性测试抓到）。
 * 这里按字符串状态逐个判断，只有结构位的逗号才删。
 */
function dropTrailingCommas(jsonStr: string): string {
  let out = '';
  let inString = false;
  let escaped = false;
  for (let i = 0; i < jsonStr.length; i += 1) {
    const ch = jsonStr[i];
    if (inString) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === ',') {
      let j = i + 1;
      while (j < jsonStr.length && /\s/.test(jsonStr[j])) j += 1;
      const next = jsonStr[j];
      if (next === '}' || next === ']') continue; // 结构性尾逗号：丢掉
    }
    out += ch;
  }
  return out;
}

function fixIncompleteJson(jsonStr: string): string {
  let fixed = jsonStr.trim();
  const stack: Array<'{' | '['> = [];
  let inString = false;
  let escaped = false;

  for (let i = 0; i < fixed.length; i += 1) {
    const ch = fixed[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{' || ch === '[') {
      stack.push(ch);
    } else if (ch === '}' && stack[stack.length - 1] === '{') {
      stack.pop();
    } else if (ch === ']' && stack[stack.length - 1] === '[') {
      stack.pop();
    }
  }

  // 先闭合未结束的字符串，再清理尾部逗号/冒号并按 LIFO 栈补齐外层容器
  if (inString) {
    if (escaped) fixed = fixed.slice(0, -1);
    fixed += '"';
  }
  fixed = fixed.replace(/,\s*$/, '');
  fixed = fixed.replace(/:\s*$/, ': null');
  while (stack.length > 0) {
    const opener = stack.pop();
    fixed += opener === '{' ? '}' : ']';
  }
  fixed = dropTrailingCommas(fixed);
  return fixed;
}

function safeJsonParse(jsonStr: string): unknown {
  try {
    return JSON.parse(jsonStr);
  } catch {
    return JSON.parse(fixIncompleteJson(jsonStr));
  }
}

function extractJsonFromJsonMarker(content: string): { parsedJson: unknown | null; dialogueText: string; parseError: boolean } {
  const jsonIndex = content.lastIndexOf('JSON:');
  if (jsonIndex === -1) return { parsedJson: null, dialogueText: content, parseError: false };

  const afterJson = content.substring(jsonIndex + 5).trim();
  const bounds = findBalancedJsonObjectBounds(afterJson);

  if (!bounds) {
    return { parsedJson: null, dialogueText: content, parseError: false };
  }

  const jsonStart = bounds.start;
  const jsonEnd = bounds.end;

  try {
    const parsedJson = safeJsonParse(afterJson.substring(jsonStart, jsonEnd));
    return { parsedJson, dialogueText: content.substring(0, jsonIndex).trim(), parseError: false };
  } catch {
    return { parsedJson: null, dialogueText: content, parseError: true };
  }
}

function extractJsonFromCodeFence(content: string): { parsedJson: unknown | null; dialogueText: string; parseError: boolean } {
  const patterns = [/```json\s*([\s\S]*?)\s*```/, /```\s*([\s\S]*?\})\s*```/];
  let sawFence = false;

  for (const pattern of patterns) {
    const match = content.match(pattern);
    if (!match) continue;
    sawFence = true;
    try {
      const parsedJson = safeJsonParse(match[1]);
      return { parsedJson, dialogueText: content.split(match[0])[0].trim(), parseError: false };
    } catch {
      continue;
    }
  }

  return { parsedJson: null, dialogueText: content, parseError: sawFence };
}

function extractRawTrailingJson(content: string): { parsedJson: unknown | null; dialogueText: string; parseError: boolean } {
  const rawJsonMatch = content.match(/\{[\s\S]*\}$/);
  if (!rawJsonMatch) return { parsedJson: null, dialogueText: content, parseError: false };

  try {
    const parsedJson = safeJsonParse(rawJsonMatch[0]);
    return {
      parsedJson,
      dialogueText: content.substring(0, content.length - rawJsonMatch[0].length).trim(),
      parseError: false
    };
  } catch {
    return { parsedJson: null, dialogueText: content, parseError: true };
  }
}

/**
 * 3 级策略提取：raw-trailing → code-fence → JSON: marker。
 * 返回 JSON 与"正文"（对话文本）的拆分，供"正文 + 结构化 JSON"混合输出场景消费。
 */
export function extractStructuredPayloadWithDialogue(content: string): StructuredPayloadParseResult {
  const unwrap = (r: StructuredPayloadParseResult): StructuredPayloadParseResult => {
    if (!r.parsedJson) return r;
    const unwrapped = unwrapStringifiedJson(r.parsedJson);
    return unwrapped === r.parsedJson ? r : { ...r, parsedJson: unwrapped };
  };
  let parsedJson: unknown | null = null;
  let dialogueText = content;
  let parseError = false;

  ({ parsedJson, dialogueText, parseError } = extractRawTrailingJson(content));
  if (parsedJson) {
    return unwrap({ parsedJson, dialogueText, parseMode: 'raw-json', parseError: false });
  }

  ({ parsedJson, dialogueText, parseError } = extractJsonFromCodeFence(content));
  if (parsedJson) {
    return unwrap({ parsedJson, dialogueText, parseMode: 'code-fence', parseError: false });
  }

  ({ parsedJson, dialogueText, parseError } = extractJsonFromJsonMarker(content));
  if (parsedJson) {
    return unwrap({ parsedJson, dialogueText, parseMode: 'json-marker', parseError: false });
  }

  return { parsedJson: null, dialogueText: content, parseMode: 'none', parseError };
}
