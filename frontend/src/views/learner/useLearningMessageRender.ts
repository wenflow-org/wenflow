/**
 * 课堂消息渲染域：Mermaid 占位批渲染 + 代码块装饰（语言头/复制/高亮）。
 * 从 V2LearningPage.vue 拆分，行为与缓存策略逐字保持一致。
 */
import { nextTick, watch } from 'vue';

import { useIsDark } from '@/composables/useIsDark';
import { ensureMermaidConfig } from '@/utils/mermaidTheme';
import { toast } from '@/utils/toast';
import { cachedMessageHtmlWithMermaid } from '@/utils/messageMarkdown';

import hljs from 'highlight.js/lib/core';
import bash from 'highlight.js/lib/languages/bash';
import c from 'highlight.js/lib/languages/c';
import cpp from 'highlight.js/lib/languages/cpp';
import java from 'highlight.js/lib/languages/java';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import plaintext from 'highlight.js/lib/languages/plaintext';
import python from 'highlight.js/lib/languages/python';
import sql from 'highlight.js/lib/languages/sql';
import typescript from 'highlight.js/lib/languages/typescript';
import xml from 'highlight.js/lib/languages/xml';
import yaml from 'highlight.js/lib/languages/yaml';

type MermaidNode = HTMLElement & { __mermaidSrc?: string };

/** 按需注册（与 MarkdownRenderer.vue 同口径的常用教学语言子集） */
const LEARN_HLJS_LANGS: Array<[string, unknown]> = [
  ['python', python], ['javascript', javascript], ['typescript', typescript],
  ['java', java], ['c', c], ['cpp', cpp], ['bash', bash], ['shell', bash],
  ['json', json], ['yaml', yaml], ['xml', xml], ['sql', sql], ['plaintext', plaintext],
];
for (const [name, def] of LEARN_HLJS_LANGS) hljs.registerLanguage(name, def as never);
hljs.registerAliases(['js', 'jsx', 'mjs', 'node'], { languageName: 'javascript' });
hljs.registerAliases(['ts', 'tsx'], { languageName: 'typescript' });
hljs.registerAliases(['py'], { languageName: 'python' });
hljs.registerAliases(['sh', 'zsh'], { languageName: 'bash' });
hljs.registerAliases(['html', 'xhtml', 'vue', 'svg'], { languageName: 'xml' });
hljs.registerAliases(['yml'], { languageName: 'yaml' });
hljs.registerAliases(['c++', 'hpp'], { languageName: 'cpp' });
hljs.registerAliases(['txt', 'text'], { languageName: 'plaintext' });

export function useLearningMessageRender() {
  const isDark = useIsDark();

  /* AI 气泡里的 ```mermaid 由 renderAiMessageHtml 转成 .mermaid 占位；v-html 不会等异步渲染，
     故在消息 DOM 更新后由本页批量跑一次 mermaid.run。模块级单例 + 300ms 防抖：
     流式期间内容不断变化，等稳定后再渲染，避免半截源码反复报错。 */
  let mermaidPromise: Promise<{ run: (opts: { nodes: HTMLElement[] }) => Promise<void>; initialize: (config: unknown) => void }> | null = null;
  let mermaidTimer: number | null = null;
  async function loadMermaid() {
    if (!mermaidPromise) {
      mermaidPromise = import('mermaid')
        .then((mod) => mod.default as unknown as { run: (opts: { nodes: HTMLElement[] }) => Promise<void>; initialize: (config: unknown) => void })
        .catch((error) => {
          mermaidPromise = null;
          throw error;
        });
    }
    const mermaid = await mermaidPromise;
    // 深色课堂里 Markdown 图也必须用 dark 主题；否则节点是浅色纸面，和气泡形成白块。
    // 配置签名由 ensureMermaidConfig 统一去重，避免覆盖 TeachingDiagram 的自然尺寸配置。
    ensureMermaidConfig(mermaid, { dark: isDark.value, lightTheme: 'default' });
    return mermaid;
  }
  /** 课堂里所有 Markdown mermaid 占位（排除 TeachingDiagram 自己管理的结构图） */
  function mermaidNodes(): MermaidNode[] {
    if (typeof document === 'undefined') return [];
    const host = document.querySelector('.tutor');
    if (!host) return [];
    return Array.from(host.querySelectorAll<MermaidNode>('.mermaid')).filter((node) => !node.closest('.teaching-diagram'));
  }
  /** 明暗切换后 Mermaid 不会自己换色：把源码放回占位节点，等下一轮重新 run */
  function resetMermaidNodes() {
    for (const node of mermaidNodes()) {
      if (!node.__mermaidSrc) continue;
      node.removeAttribute('data-processed');
      node.textContent = node.__mermaidSrc;
    }
  }
  async function renderMermaidBubbles() {
    const nodes = mermaidNodes().filter((node) => !node.hasAttribute('data-processed'));
    if (!nodes.length) return;
    for (const node of nodes) {
      if (!node.__mermaidSrc) node.__mermaidSrc = node.textContent || '';
    }
    try {
      const mermaid = await loadMermaid();
      await mermaid.run({ nodes });
    } catch (error) {
      console.warn('Mermaid render failed:', error);
    }
  }
  function scheduleMermaidRender() {
    if (mermaidTimer) window.clearTimeout(mermaidTimer);
    mermaidTimer = window.setTimeout(() => {
      void nextTick().then(renderMermaidBubbles);
    }, 300);
  }
  watch(isDark, () => {
    resetMermaidNodes();
    scheduleMermaidRender();
  });

  /* ---------- 代码块（原型 .wf-code：语言头 + 复制 + 语法高亮） ----------
     markdown-it 只吐 <pre><code class="language-x">，头部条/复制键/token 上色都在这里补齐：
     消毒后的 HTML 再走一次本地装饰（新增的是我们自己生成的标记，不引入任何外部输入）。
     结果按消息对象缓存——流式期间只有正在增长的那条消息会重算。 */
  const codeBlockCache = new WeakMap<object, { text: string; html: string }>();

  function decorateCodeBlocks(html: string): string {
    const host = document.createElement('div');
    host.innerHTML = html;
    for (const pre of Array.from(host.querySelectorAll('pre'))) {
      if (pre.parentElement?.classList.contains('codeblock')) continue;
      const code = pre.querySelector('code');
      const langRaw = code?.className.match(/language-([\w+#-]+)/)?.[1] || '';
      const lang = langRaw.toLowerCase();
      if (code && lang && hljs.getLanguage(lang)) {
        try {
          code.innerHTML = hljs.highlight(code.textContent || '', { language: lang, ignoreIllegals: true }).value;
        } catch { /* 高亮失败：保留纯文本 */ }
      }
      const wrap = document.createElement('div');
      wrap.className = 'codeblock';
      const head = document.createElement('div');
      head.className = 'codeblock__head';
      const label = document.createElement('span');
      label.className = 'codeblock__lang';
      label.textContent = lang || 'text';
      const copy = document.createElement('button');
      copy.type = 'button';
      copy.className = 'codeblock__copy';
      copy.setAttribute('aria-label', '复制代码');
      copy.textContent = '复制';
      head.append(label, copy);
      pre.parentElement?.insertBefore(wrap, pre);
      wrap.append(head, pre);
    }
    return host.innerHTML;
  }

  /** 气泡内点击代理：复制键由 v-html 注入，事件挂在 Vue 绑定的气泡元素上 */
  async function onCodeCopy(e: MouseEvent) {
    const btn = (e.target as HTMLElement | null)?.closest?.('.codeblock__copy') as HTMLElement | null;
    if (!btn) return;
    const text = btn.closest('.codeblock')?.querySelector('pre')?.textContent || '';
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      const prev = btn.textContent || '复制';
      btn.textContent = '已复制';
      window.setTimeout(() => { if (btn.isConnected) btn.textContent = prev; }, 1600);
    } catch {
      toast.error('复制失败，可手动选中代码复制');
    }
  }

  /** 气泡 HTML：消毒渲染 → 代码块装饰（语言头/复制/高亮），按消息对象缓存。
   *  流式渲染记忆化：直接调渲染函数会在每个 delta 触发全列表重渲染 + 全部历史消息重跑
   *  markdown/DOMPurify（50 条消息 × 每秒数十 delta 开销显著）。 */
  const htmlFor = (m: { text: string }) => {
    const raw = cachedMessageHtmlWithMermaid(m);
    if (typeof document === 'undefined' || raw.indexOf('<pre') === -1) return raw;
    const hit = codeBlockCache.get(m);
    if (hit && hit.text === m.text) return hit.html;
    const html = decorateCodeBlocks(raw);
    codeBlockCache.set(m, { text: m.text, html });
    return html;
  };

  function disposeMermaid(): void {
    if (mermaidTimer) window.clearTimeout(mermaidTimer);
    mermaidTimer = null;
  }

  return { htmlFor, onCodeCopy, scheduleMermaidRender, renderMermaidBubbles, disposeMermaid };
}
