/**
 * 知识图谱节点标签折行。
 *
 * 标签按自然词边界折，英文单词/标识符不拆断；只有超过 maxLines 行时才在最后一行
 * 末尾加省略号，前面的行不加。桌面固定两行；窄画布行宽只有 6–7 字，两行装不下
 * 18–20 字的概念名，关键词（标签的区分部分常在句尾）正好被省略号吃掉，
 * 故窄画布允许第三行（2026-12-03 多分辨率走查 P2-9）。
 */
const WORD_CHAR = /[A-Za-z0-9_./:%+-]/;

/** ASCII 按 1 个宽度单位，中文/全角按 2 个；perLine 以「中文字数」计。 */
function charUnits(ch: string): number {
  return ch.charCodeAt(0) > 0xff ? 2 : 1;
}

function textUnits(text: string): number {
  let n = 0;
  for (const ch of text) n += charUnits(ch);
  return n;
}

type WordSegmenter = { segment: (text: string) => Iterable<{ segment: string }> };
const SegmenterCtor = (Intl as unknown as {
  Segmenter?: new (locale?: string, options?: { granularity: 'word' }) => WordSegmenter;
}).Segmenter;

/** 把一段切成 token：ASCII 词整体保留，连续中文（Segmenter 已分词）也整体保留。 */
function pushSegmentTokens(tokens: string[], segment: string): void {
  if (![...segment].some((ch) => WORD_CHAR.test(ch))) {
    if (segment) tokens.push(segment);
    return;
  }
  let word = '';
  let cjk = '';
  for (const ch of segment) {
    if (WORD_CHAR.test(ch)) {
      if (cjk) { tokens.push(cjk); cjk = ''; }
      word += ch;
      continue;
    }
    if (word) { tokens.push(word); word = ''; }
    cjk += ch;
  }
  if (cjk) tokens.push(cjk);
  if (word) tokens.push(word);
}

/**
 * 2026-12-22 R20：中文按 Intl.Segmenter 的自然词切 token，避免「答案」「中的」「怀疑」被折行拆开；
 * 不支持 Segmenter 的环境退回逐字切。英文/标识符仍整体不拆。
 */
function tokenize(text: string): string[] {
  const tokens: string[] = [];
  if (SegmenterCtor) {
    const segmenter = new SegmenterCtor('zh-Hans', { granularity: 'word' });
    for (const part of segmenter.segment(text)) pushSegmentTokens(tokens, part.segment);
    return tokens;
  }
  pushSegmentTokens(tokens, text);
  return tokens;
}

function truncateToUnits(text: string, maxUnits: number): string {
  let out = '';
  let used = 0;
  for (const ch of text) {
    const next = charUnits(ch);
    if (used + next > maxUnits - 2) break;
    out += ch;
    used += next;
  }
  return `${out}…`;
}

export function wrapGraphLabel(text: string, perLine: number, maxLines = 2): string {
  const value = String(text ?? '');
  if (!value) return value;
  const maxUnits = Math.max(4, perLine) * 2;
  const cap = Math.max(2, maxLines);
  const lines: string[] = [];
  let line = '';
  let used = 0;

  for (const token of tokenize(value)) {
    const tokenUnits = textUnits(token);
    const nextIsCjk = token.charCodeAt(0) > 0xff;
    const prevIsLatin = /[A-Za-z0-9_./:%+-]$/.test(line);
    if (line && prevIsLatin && nextIsCjk && used >= maxUnits - 3) {
      lines.push(line);
      line = '';
      used = 0;
    }
    if (line && used + tokenUnits > maxUnits) {
      lines.push(line);
      line = '';
      used = 0;
    }
    line += token;
    used += tokenUnits;
  }
  if (line) lines.push(line);

  /* 末行孤字（2026-12-03 多分辨率走查 P2-9）：「suggest结论 / 句」最后一行只剩一个汉字，
     读起来像掉了一个字。上一行也以汉字收尾时，把那个字挪下来凑成两个
     （「suggest结 / 论句」）。英文单词是整体 token，不会被拆开。 */
  if (lines.length > 1) {
    const last = lines[lines.length - 1];
    const prev = lines[lines.length - 2];
    if (last.length === 1 && prev.length > 1 && prev.charCodeAt(prev.length - 1) > 0xff) {
      lines[lines.length - 2] = prev.slice(0, -1);
      lines[lines.length - 1] = prev.slice(-1) + last;
    }
  }

  if (lines.length <= 1) return lines[0] ?? value;
  if (lines.length <= cap) return lines.join('\n');
  const tail = truncateToUnits(lines.slice(cap - 1).join(''), maxUnits);
  return [...lines.slice(0, cap - 1), tail].join('\n');
}
