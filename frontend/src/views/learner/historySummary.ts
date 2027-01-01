/**
 * 学习历史摘要清洗（R15）：topicSummary 与消息 fallback 共用同一套 Markdown 清洗。
 * 只处理「行首」的引用/标题/列表/编号前缀，避免误伤正文里的连字符、书名与英文名；
 * 行内只去链接语法与 * / ` / ~ 等强调标记，不再全局删除 # 与 >（C#、a > b 保持原样）。
 */
export interface SummarySource {
  teachingState?: string | null;
  messages?: string | null;
  wrapup?: string | null;
}

/** 单行行首的 Markdown 块级前缀：引用、标题、无序/有序列表、字母编号、括号编号。 */
function stripLeadingBlockMarkers(line: string): string {
  let s = line.trimStart();
  for (let i = 0; i < 8; i += 1) {
    const before = s;
    s = s.replace(/^(?:>\s*)+/, '').replace(/^#{1,6}\s+/, '');
    // 无序列表：- / * / + / • 等，必须后跟空白（避免误删 -5°C、-A 等正文）
    s = s.replace(/^[-*+•▪‣·]\s+/, '');
    // 有序列表：1. / 1) / 1． / 1、；小数点（1.5）与年份（2024.）不匹配
    s = s.replace(/^\d{1,3}(?:[.)．]|、)(?=\s|[^\dA-Za-z]|$)\s*/, '');
    // 字母/罗马编号：A. / B) / IV.；后面紧跟英文名（A. Smith）时保留，避免误伤英文名
    s = s.replace(/^[A-Za-z]{1,4}[.)、．](?!\s*[A-Za-z])\s*/, '');
    // 括号编号：(1) / （A） 等
    s = s.replace(/^[(（]\s*(?:\d{1,3}|[A-Za-z]{1,4})\s*[)）]\s*/, '');
    if (s === before) break;
  }
  return s;
}

/** 去掉行内 Markdown 标记；# 与 > 只在行首当块级标记处理，正文里的 C# / a > b 不动。 */
function stripInlineMarkdown(text: string): string {
  return text
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\*\*|__|[*`~]/g, '');
}

/** 统一摘要清洗：逐行去块级前缀与行内标记 → 合并空白 → 去首尾空白。 */
export function cleanSummaryText(text: string): string {
  if (!text) return '';
  const cleaned = String(text)
    .split(/\r?\n/)
    .map((line) => {
      let s = line.trim();
      if (!s) return '';
      for (let i = 0; i < 6; i += 1) {
        const before = s;
        s = stripLeadingBlockMarkers(s);
        s = stripInlineMarkdown(s);
        s = stripLeadingBlockMarkers(s);
        if (s === before) break;
      }
      // 只有列表符/空强调标记的残行（如单独一行「- 」）视为空行
      return /^[-*+•▪‣·]+$/.test(s) ? '' : s;
    })
    .filter(Boolean)
    .join(' ');
  return cleaned.replace(/\s+/g, ' ').trim();
}

/** 摘要截断：60 字上限 + 省略号（清洗在前，列表符不占截断名额）。 */
export function snippetText(text: string, max = 60): string {
  const trimmed = text.trim();
  return trimmed.length > max ? `${trimmed.slice(0, max)}…` : trimmed;
}

function parseJson(value: unknown): unknown {
  if (value && typeof value === 'object') return value;
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

/** GL-09（2027-01-01）：超时/降级会话的兜底占位摘要（后端固定模板）在列表里连续重复、
 *  不含任何学习内容。识别后不再把它当摘要展示，改走消息兜底或留空，避免同句刷屏。 */
const PLACEHOLDER_SUMMARY_MARKS = [
  '本次会话未正常结束',
  '本次学习记录生成遇到问题',
  '为你保留了基础总结',
  '为你保留了基础学习记录',
];
export function isPlaceholderSummary(text: string): boolean {
  return PLACEHOLDER_SUMMARY_MARKS.some((mark) => text.includes(mark));
}

/**
 * 会话摘要：当堂 topicSummary（教学态 / wrapup，真实数据的 summary 在 wrapup.summary.topicSummary）
 * 优先，没有才退回最后一条消息原文；两条来源都走 cleanSummaryText，再按 60 字截断。
 */
export function sessionSummaryOf(session: SummarySource, max = 60): string {
  interface SummaryRecord {
    topicSummary?: unknown;
    knowledgeSummary?: unknown;
    summary?: { topicSummary?: unknown } | null;
  }
  const state = parseJson(session.teachingState) as SummaryRecord | null;
  const wrapup = parseJson(session.wrapup) as SummaryRecord | null;
  const rawTopic = state?.topicSummary || state?.summary?.topicSummary
    || wrapup?.summary?.topicSummary || wrapup?.topicSummary || state?.knowledgeSummary;
  if (typeof rawTopic === 'string') {
    const topic = cleanSummaryText(rawTopic);
    if (topic && !isPlaceholderSummary(topic)) return snippetText(topic, max);
  }
  const msg = parseJson(session.messages);
  if (Array.isArray(msg) && msg.length) {
    const last = msg[msg.length - 1] as { content?: unknown; text?: unknown } | null;
    const text = cleanSummaryText(String(last?.content || last?.text || ''));
    if (text && !isPlaceholderSummary(text)) return snippetText(text, max);
  }
  return '';
}
