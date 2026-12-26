// AI 内容安全渲染工具：统一 markdown + 消毒配置（XSS 收敛）
// 消毒配置单一来源见 ./sanitize-config（与 components/MarkdownRenderer.vue 共享）
import MarkdownIt from 'markdown-it';
import DOMPurify from 'dompurify';
import { buildAiContentSanitizeConfig } from './sanitize-config';
import { normalizePipeTables } from './markdownTables';
import { normalizeMermaidLabels } from './mermaidCode';

// 原始 HTML 一律丢弃（html:false），仅渲染 markdown 生成的标签
const md: MarkdownIt = new MarkdownIt({
  html: false,
  breaks: true,
  linkify: true,
});

const SANITIZE_CONFIG = buildAiContentSanitizeConfig();

/**
 * R19：中文句末标点紧贴 ** 收尾、后面又紧跟汉字时，CommonMark 不把该 ** 视为右闭合
 * （如「**问题…知道。**接下来」），星号原样露给学员。补一个空格让收尾可闭合；
 * 只在「中文标点 + ** + 字母/数字」这一边界生效，不改其余 markdown。
 */
export function normalizeCjkBoldBoundary(text: string): string {
  return text.replace(/([。！？；：」』）])\*\*(?=[\p{L}\p{N}])/gu, '$1** ');
}

/**
 * 模型常在加粗标记内侧多打空格（`** 先比时间**`、`** 一样，就回 304**`）。
 * CommonMark 只认「开标记后紧跟非空白」为 left-flanking，这类写法整对星号原样漏给学员。
 * 这里只收「开标记后有空白 / 闭标记前有空白」的成对标记，把内侧空白 trim 掉；
 * 代码块与行内代码原样跳过，其余 markdown 一个字符都不动。
 */
const CODE_SEGMENT_SPLIT = /(```[\s\S]*?```|`[^`\n]*`)/;
export function normalizeLooseBoldMarkers(text: string): string {
  if (!text || !text.includes('**')) return text;
  return text
    .split(CODE_SEGMENT_SPLIT)
    .map((segment, index) => {
      // 奇数下标是 split 捕获到的代码片段：原样返回，绝不改写代码内容
      if (index % 2 === 1) return segment;
      return segment.replace(/\*\*[ \t\u3000]+([^*\n]+?)[ \t\u3000]*\*\*/gu, (match, inner: string) => {
        const trimmed = inner.trim();
        return trimmed ? `**${trimmed}**` : match;
      });
    })
    .join('');
}

/**
 * AI 文本进入 markdown-it 之前的单源规整（表格、加粗边界、松垮加粗标记）。
 * 三处渲染入口（气泡 / 带 mermaid 气泡 / MarkdownRenderer）必须都走这里，
 * 否则同一段老师在气泡里正常、在卡片里露星号。
 */
export function normalizeAiMarkdown(text: string | null | undefined): string {
  const base = normalizePipeTables(text || '');
  return normalizeLooseBoldMarkers(normalizeCjkBoldBoundary(base));
}

/**
 * 将不可信的 AI 文本渲染为安全的 HTML 字符串（配合 v-html 使用）。
 * 输入为纯文本/markdown；输出已通过 DOMPurify 严格清洗。
 */
export function renderAiMessageHtml(text: string | null | undefined): string {
  const rendered = md.render(normalizeAiMarkdown(text));
  return DOMPurify.sanitize(rendered, SANITIZE_CONFIG) as unknown as string;
}

const HTML_CACHE_LIMIT = 120;
const HTML_CACHE_MAX_TEXT_LENGTH = 50_000;
const htmlCache = new Map<string, string>();

/**
 * 带 LRU 缓存的 renderAiMessageHtml（管理端座舱等轮询页面用：同一批消息每轮重渲染时
 * 避免重复跑 markdown + DOMPurify；按内容短键缓存，超长内容不缓存防止内存膨胀）。
 */
export function renderAiMessageHtmlCached(text: string | null | undefined): string {
  const key = text || '';
  if (key.length > HTML_CACHE_MAX_TEXT_LENGTH) return renderAiMessageHtml(key);
  const hit = htmlCache.get(key);
  if (hit !== undefined) {
    htmlCache.delete(key);
    htmlCache.set(key, hit);
    return hit;
  }
  const html = renderAiMessageHtml(key);
  htmlCache.set(key, html);
  if (htmlCache.size > HTML_CACHE_LIMIT) {
    const oldest = htmlCache.keys().next().value;
    if (oldest !== undefined) htmlCache.delete(oldest);
  }
  return html;
}

const TRAILING_ASK_RE = /[?？]|(?:你来|请你|试着|答一句|说一句|写一句|写两条|挑出|压成一句|选一个|先说说|判断一下|说说看|回想一下)/;

/**
 * 课堂气泡阅读锚点：若多段回复的最后一个块级元素是简短的提问/行动收束段，
 * 标记为 `.wf-turn-ask`，让学习者 0.5 秒锁定「这一轮我要回答什么」。
 * 仅在 DOMPurify 清洗后的安全 HTML 上给末尾 `<p>` 追加固定 class，不引入任何未清洗内容。
 */
export function highlightTrailingPromptParagraph(safeHtml: string): string {
  const trimmed = safeHtml.trim();
  if (!trimmed) return safeHtml;
  // 必须至少有 2 个块级段落/列表/引用，单段短句不额外加框
  const blockStarts = trimmed.match(/<(?:p|ul|ol|blockquote|pre|table|div)\b/gi);
  if (!blockStarts || blockStarts.length < 2) return safeHtml;

  const lastPStart = trimmed.toLowerCase().lastIndexOf('<p>');
  if (lastPStart < 0) return safeHtml;
  const tail = trimmed.slice(lastPStart);
  const lastPMatch = tail.match(/^<p>([\s\S]*?)<\/p>\s*$/i);
  if (!lastPMatch) return safeHtml;
  const inner = lastPMatch[1];
  // 排除嵌套其他段落的异常情况
  if (/<\/p>/i.test(inner)) return safeHtml;
  const plainText = inner.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
  if (plainText.length < 6 || plainText.length > 150) return safeHtml;
  if (!TRAILING_ASK_RE.test(plainText)) return safeHtml;

  return `${trimmed.slice(0, lastPStart)}<p class="wf-turn-ask">${inner}</p>`;
}

/**
 * 课堂气泡专用：把 ```mermaid 转成 .mermaid 占位，交给宿主异步 run；
 * 同时为多段回复末尾的提问/行动收束段打上 `.wf-turn-ask` 视觉锚点。
 */
export function renderAiMessageHtmlWithMermaid(text: string | null | undefined): string {
  const rendered = md.render(normalizeAiMarkdown(text));
  const withMermaid = rendered
    .replace(/<pre><code class="language-mermaid">([\s\S]*?)<\/code><\/pre>/g, (_m, code: string) => `<div class="mermaid">${normalizeMermaidLabels(code)}</div>`)
    .replace(/<pre><code class="hljs language-mermaid">([\s\S]*?)<\/code><\/pre>/g, (_m, code: string) => `<div class="mermaid">${normalizeMermaidLabels(code)}</div>`);
  const sanitized = DOMPurify.sanitize(withMermaid, SANITIZE_CONFIG) as unknown as string;
  return highlightTrailingPromptParagraph(sanitized);
}
