/**
 * 生成式知识可视化画布（visual-canvas）的规格归一化与静态安全守卫。
 *
 * 纵深防御第一道防线（后端）：
 * - 校验标题、视觉摘要与 HTML 载荷上限；
 * - 静态拦截外链、网络请求、宿主逃逸、Cookie/Storage 访问、答题文本输入框；
 * - 合法片段交由前端 `<iframe sandbox="allow-scripts">` + 严格 CSP 隔离渲染（第二道防线）。
 */

export interface VisualCanvasSpec {
  title: string;
  html: string;
  visualSummary: string;
  interactive: boolean;
  mode: 'grow' | 'replace';
}

export const VISUAL_CANVAS_HTML_MAX = 24000;
export const VISUAL_CANVAS_TITLE_MAX = 60;
export const VISUAL_CANVAS_SUMMARY_MAX = 400;

interface HtmlViolationRule {
  code: string;
  pattern: RegExp;
}

const FORBIDDEN_HTML_RULES: HtmlViolationRule[] = [
  { code: 'forbidden-tag', pattern: /<\s*(?:iframe|object|embed|applet|meta|base|link|form|textarea)\b/i },
  { code: 'text-input-quiz', pattern: /<\s*input\b(?![^>]*\btype\s*=\s*["']?(?:range|checkbox|radio)["']?)[^>]*>/i },
  { code: 'external-url', pattern: /\b(?:src|href|action|xlink:href)\s*=\s*["']?\s*(?:https?:|\/\/|javascript:|vbscript:)/i },
  { code: 'css-external-url', pattern: /@import\b|url\(\s*["']?\s*(?:https?:|\/\/)/i },
  { code: 'network-api', pattern: /\b(?:fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon)\b/i },
  { code: 'host-escape', pattern: /\b(?:window\s*\.\s*parent|window\s*\.\s*top|top\s*\.\s*location|parent\s*\.\s*location|document\s*\.\s*domain|window\s*\.\s*open)\b/i },
  { code: 'storage-access', pattern: /\b(?:document\s*\.\s*cookie|localStorage|sessionStorage|indexedDB)\b/i },
  { code: 'dynamic-code', pattern: /\b(?:eval\s*\(|new\s+Function\b)/i },
];

/** 剥除模型偶尔包在 html 字段外的 markdown 代码块围栏 */
function stripCodeFence(raw: string): string {
  return raw
    .trim()
    .replace(/^```(?:html|svg|xml)?[ \t]*\r?\n/i, '')
    .replace(/\r?\n?```[ \t]*$/, '')
    .trim();
}

export function validateVisualCanvasHtml(html: string): { ok: true } | { ok: false; reason: string } {
  if (!html || html.length < 24) return { ok: false, reason: 'html-too-short' };
  if (html.length > VISUAL_CANVAS_HTML_MAX) return { ok: false, reason: 'html-too-large' };
  if (!/<\s*(?:svg|div|section|article|canvas|figure|main)\b/i.test(html)) {
    return { ok: false, reason: 'missing-visual-root' };
  }
  for (const rule of FORBIDDEN_HTML_RULES) {
    if (rule.pattern.test(html)) {
      return { ok: false, reason: rule.code };
    }
  }
  return { ok: true };
}

export function normalizeVisualCanvasSpec(
  raw: Record<string, unknown>,
): { spec: VisualCanvasSpec; reason: 'ok' } | { spec: null; reason: string } {
  const title = String(raw.title ?? '').trim().slice(0, VISUAL_CANVAS_TITLE_MAX);
  if (!title) return { spec: null, reason: 'missing-title' };

  const htmlRaw = typeof raw.html === 'string' ? stripCodeFence(raw.html) : '';
  const check = validateVisualCanvasHtml(htmlRaw);
  if (!check.ok) return { spec: null, reason: check.reason };

  const summaryRaw = String(raw.visualSummary ?? raw.summary ?? '').trim().slice(0, VISUAL_CANVAS_SUMMARY_MAX);
  const visualSummary = summaryRaw || title;

  const interactive = raw.interactive === true
    || /<\s*script\b/i.test(htmlRaw)
    || /<\s*(?:button|select|input)\b/i.test(htmlRaw);
  const mode: 'grow' | 'replace' = raw.mode === 'grow' ? 'grow' : 'replace';

  return {
    spec: {
      title,
      html: htmlRaw,
      visualSummary,
      interactive,
      mode,
    },
    reason: 'ok',
  };
}
