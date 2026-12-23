<template>
  <div class="markdown-renderer" ref="rendererRef" v-html="renderedHtml"></div>
</template>

<script setup lang="ts">
import { computed, ref, watch, onMounted, nextTick } from 'vue';
import MarkdownIt from 'markdown-it';
import 'highlight.js/styles/github-dark.css';
import 'katex/dist/katex.min.css';
import katex from 'katex';
import texmath from 'markdown-it-texmath';
// 按需注册常用语言，避免 highlight.js 全量语言包（约 1MB）
import hljs from 'highlight.js/lib/core';
import javascript from 'highlight.js/lib/languages/javascript';
import typescript from 'highlight.js/lib/languages/typescript';
import python from 'highlight.js/lib/languages/python';
import java from 'highlight.js/lib/languages/java';
import c from 'highlight.js/lib/languages/c';
import cpp from 'highlight.js/lib/languages/cpp';
import csharp from 'highlight.js/lib/languages/csharp';
import go from 'highlight.js/lib/languages/go';
import rust from 'highlight.js/lib/languages/rust';
import sql from 'highlight.js/lib/languages/sql';
import bash from 'highlight.js/lib/languages/bash';
import shell from 'highlight.js/lib/languages/shell';
import powershell from 'highlight.js/lib/languages/powershell';
import json from 'highlight.js/lib/languages/json';
import yaml from 'highlight.js/lib/languages/yaml';
import xml from 'highlight.js/lib/languages/xml';
import css from 'highlight.js/lib/languages/css';
import markdown from 'highlight.js/lib/languages/markdown';
import php from 'highlight.js/lib/languages/php';
import ruby from 'highlight.js/lib/languages/ruby';
import swift from 'highlight.js/lib/languages/swift';
import kotlin from 'highlight.js/lib/languages/kotlin';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import ini from 'highlight.js/lib/languages/ini';
import plaintext from 'highlight.js/lib/languages/plaintext';

const HLJS_LANGUAGES: Record<string, Parameters<typeof hljs.registerLanguage>[1]> = {
  javascript, typescript, python, java, c, cpp, csharp, go, rust, sql,
  bash, shell, powershell, json, yaml, xml, css, markdown,
  php, ruby, swift, kotlin, dockerfile, ini, plaintext,
};
for (const [name, lang] of Object.entries(HLJS_LANGUAGES)) {
  hljs.registerLanguage(name, lang);
}
// 常用别名
hljs.registerAliases(['js', 'jsx', 'mjs', 'node'], { languageName: 'javascript' });
hljs.registerAliases(['ts', 'tsx'], { languageName: 'typescript' });
hljs.registerAliases(['py'], { languageName: 'python' });
hljs.registerAliases(['sh', 'zsh'], { languageName: 'bash' });
hljs.registerAliases(['ps1', 'pwsh'], { languageName: 'powershell' });
hljs.registerAliases(['html', 'xhtml', 'vue', 'svg'], { languageName: 'xml' });
hljs.registerAliases(['yml'], { languageName: 'yaml' });
hljs.registerAliases(['md'], { languageName: 'markdown' });
hljs.registerAliases(['c#', 'cs'], { languageName: 'csharp' });
hljs.registerAliases(['c++'], { languageName: 'cpp' });
hljs.registerAliases(['txt', 'text'], { languageName: 'plaintext' });
import DOMPurify from 'dompurify';
import { buildAiContentSanitizeConfig } from '@/utils/sanitize-config';
import { normalizePipeTables } from '@/utils/markdownTables';
import { normalizeCjkBoldBoundary } from '@/utils/sanitize';
import { normalizeMermaidLabels } from '@/utils/mermaidCode';
import { useIsDark } from '@/composables/useIsDark';
import { ensureMermaidConfig } from '@/utils/mermaidTheme';

const isDark = useIsDark();

// mermaid 体积大且仅在出现图表时才需要，按需动态加载（模块级单例）。
// 加载失败时重置 promise 允许下次重试，否则 rejected promise 会永久缓存，
// 后续所有图表渲染全部跳过（弱网首屏失败 = 整场会话图表报废）。
let mermaidPromise: Promise<typeof import('mermaid').default> | null = null;
function loadMermaid() {
  if (!mermaidPromise) {
    mermaidPromise = import('mermaid').then((mod) => mod.default).catch((error) => {
      mermaidPromise = null;
      throw error;
    });
  }
  return mermaidPromise.then((mermaid) => {
    // 与课堂共用同一份配置守卫：明暗切换、以及 TeachingDiagram 的自然尺寸配置
    // 交替渲染时，都会按完整签名重新 initialize。
    ensureMermaidConfig(mermaid, { dark: isDark.value, lightTheme: 'default' });
    return mermaid;
  });
}

const props = defineProps<{
  content: string;
}>();

const rendererRef = ref<HTMLElement | null>(null);

// 原始 HTML 已禁用；这里仅清洗 Markdown/KaTeX 生成的结构和 Mermaid 文本占位。
// 配置与 utils/sanitize.ts 共享单一来源；allowStyleAttr: true 是 KaTeX 内联样式的合法豁免。
const SANITIZE_CONFIG = buildAiContentSanitizeConfig({ allowStyleAttr: true });

function sanitizeHtml(html: string): string {
  return DOMPurify.sanitize(html, SANITIZE_CONFIG) as unknown as string;
}

// 显式标注类型：highlight 回调中引用了 md 自身，需打破循环类型推断
const md: MarkdownIt = new MarkdownIt({
  html: false,
  breaks: true,
  linkify: true,
  highlight: (str: string, lang: string) => {
    if (lang === 'mermaid') {
      return `<pre class="mermaid-code">${md.utils.escapeHtml(str)}</pre>`;
    }
    if (lang && hljs.getLanguage(lang)) {
      return `<pre><code class="hljs language-${lang}">${hljs.highlight(str, { language: lang, ignoreIllegals: true }).value}</code></pre>`;
    }
    return `<pre><code class="hljs">${md.utils.escapeHtml(str)}</code></pre>`;
  },
});

md.use(texmath, { engine: katex, delimiters: ['dollars', 'brackets'] });

function postProcessMermaid(html: string): string {
  return html
    .replace(/<pre><code class="language-mermaid">([\s\S]*?)<\/code><\/pre>/g, (_m, code: string) => `<div class="mermaid">${normalizeMermaidLabels(code)}</div>`)
    .replace(/<pre class="mermaid-code">([\s\S]*?)<\/pre>/g, (_m, code: string) => `<div class="mermaid">${normalizeMermaidLabels(code)}</div>`);
}

// 串行化渲染，避免内容快速变化时并发 mermaid.run 操作同批节点
let mermaidRunQueue: Promise<void> = Promise.resolve();

type MermaidEl = HTMLElement & { __mermaidSrc?: string };
async function renderMermaidDiagrams() {
  const host = rendererRef.value;
  if (!host) return;
  const mermaidElements = Array.from(host.querySelectorAll<MermaidEl>('.mermaid'));
  if (mermaidElements.length === 0) return;
  for (const el of mermaidElements) {
    if (!el.__mermaidSrc && el.textContent) el.__mermaidSrc = el.textContent;
  }

  mermaidRunQueue = mermaidRunQueue.then(async () => {
    if (!rendererRef.value) return; // 组件已卸载
    try {
      const mermaid = await loadMermaid();
      if (!rendererRef.value) return;
      await mermaid.run({ nodes: mermaidElements });
    } catch (e) {
      console.warn('Mermaid render failed:', e);
    }
  });
  return mermaidRunQueue;
}

/** 明暗切换：Mermaid 的 SVG 主题不会自动更新，把源码放回占位后重画 */
async function rerenderForTheme() {
  const host = rendererRef.value;
  if (!host) return;
  for (const el of host.querySelectorAll<MermaidEl>('.mermaid')) {
    if (!el.__mermaidSrc) continue;
    el.removeAttribute('data-processed');
    el.textContent = el.__mermaidSrc;
  }
  await nextTick();
  await renderMermaidDiagrams();
}

const renderedHtml = computed(() => {
  const raw = md.render(normalizeCjkBoldBoundary(normalizePipeTables(props.content ?? '')));
  return sanitizeHtml(postProcessMermaid(raw));
});

watch(renderedHtml, async () => {
  await nextTick();
  await renderMermaidDiagrams();
});

watch(isDark, () => {
  void rerenderForTheme();
});

onMounted(async () => {
  await nextTick();
  await renderMermaidDiagrams();
});
</script>

<style scoped>
/* 登记例外：本组件是自包含的 GitHub 风格 Markdown 阅读主题（浅色正文 #1f2328 / 发丝线 #d0d7de /
   深色块 #161b22 + 成对的 [data-theme='dark'] 覆写）。字面量为该主题的成对取值，
   改成 --mk-* 会改动全部 AI 内容面的观感（墨色/线色的色相偏移），超出机械合规范围，
   保留并在此登记；交互色（链接蓝）除外——蓝是全站唯一交互色，已归 --mk-blue。
   字体不属该主题登记范围：2026-10-23 用户「全站字体检查」——正文本该跟全站 --mk-sans，
   代码块跟全站 --mk-mono（此前正文 -apple-system / 代码 SFMono，等于第三、第四套字体）。 */
.markdown-renderer {
  font-family: var(--mk-sans);
  font-size: calc(16px * var(--mk-fs-scale));
  line-height: 1.8;
  color: #1f2328;
  word-wrap: break-word;
}

.markdown-renderer :deep(h1),
.markdown-renderer :deep(h2),
.markdown-renderer :deep(h3),
.markdown-renderer :deep(h4),
.markdown-renderer :deep(h5),
.markdown-renderer :deep(h6) {
  margin-top: 24px;
  margin-bottom: 16px;
  font-weight: 600;
  line-height: 1.25;
  color: #1f2328;
}

.markdown-renderer :deep(h1) {
  font-size: 2em;
  padding-bottom: 0.3em;
  border-bottom: 1px solid #d0d7de;
}

.markdown-renderer :deep(h2) {
  font-size: 1.5em;
  padding-bottom: 0.3em;
  border-bottom: 1px solid #d0d7de;
}

.markdown-renderer :deep(h3) {
  font-size: 1.25em;
}

.markdown-renderer :deep(p) {
  margin-top: 0;
  margin-bottom: 16px;
}

.markdown-renderer :deep(strong) {
  font-weight: 600;
  color: #24292f;
}

.markdown-renderer :deep(a) {
  /* 蓝 = 全站唯一交互色（--mk-blue）：GitHub 蓝 #0969da 退役，暗色由令牌自翻转 */
  color: var(--mk-blue-text);
  text-decoration: none;
}

.markdown-renderer :deep(a:hover) {
  text-decoration: underline;
}

.markdown-renderer :deep(img) {
  max-width: 100%;
  height: auto;
  box-sizing: border-box;
}

.markdown-renderer :deep(pre) {
  padding: 16px;
  overflow: auto;
  font-size: 85%;
  line-height: 1.45;
  /* 代码块固定深底：GitHub 风格阅读面的有意的「纸中黑板」，无对应令牌，保留登记 */
  background-color: #161b22;
  border-radius: var(--wf-radius-sm);
  margin-bottom: 16px;
}

.markdown-renderer :deep(pre code) {
  padding: 0;
  margin: 0;
  font-size: 100%;
  background-color: transparent;
  color: #e6edf3;
  font-family: var(--mk-mono);
}

.markdown-renderer :deep(code) {
  padding: 0.2em 0.4em;
  margin: 0;
  font-size: 85%;
  background-color: rgba(175, 184, 193, 0.2);
  border-radius: var(--wf-radius-sm);
  font-family: var(--mk-mono);
}

.markdown-renderer :deep(blockquote) {
  margin: 0 0 16px 0;
  padding: 0 1em;
  color: #656d76;
  border-left: 0.25em solid #d0d7de;
}

.markdown-renderer :deep(blockquote > :first-child) {
  margin-top: 0;
}

.markdown-renderer :deep(blockquote > :last-child) {
  margin-bottom: 0;
}

.markdown-renderer :deep(table) {
  display: block;
  width: max-content;
  max-width: 100%;
  overflow: auto;
  margin-bottom: 16px;
  border-spacing: 0;
  border-collapse: collapse;
}

.markdown-renderer :deep(table th),
.markdown-renderer :deep(table td) {
  padding: 6px 13px;
  border: 1px solid #d0d7de;
}

.markdown-renderer :deep(table tr) {
  background-color: #ffffff;
  border-top: 1px solid #d0d7de;
}

.markdown-renderer :deep(table tr:nth-child(2n)) {
  background-color: #f6f8fa;
}

.markdown-renderer :deep(ul),
.markdown-renderer :deep(ol) {
  margin-top: 0;
  margin-bottom: 16px;
  padding-left: 2em;
}

.markdown-renderer :deep(li) {
  margin-top: 0.25em;
}

.markdown-renderer :deep(hr) {
  height: 0.25em;
  padding: 0;
  margin: 24px 0;
  background-color: #d0d7de;
  border: 0;
}

.markdown-renderer :deep(.katex-display) {
  margin: 1em 0;
  overflow-x: auto;
  overflow-y: hidden;
}

.markdown-renderer :deep(.mermaid) {
  text-align: center;
  margin: 16px 0;
}

.markdown-renderer :deep(.mermaid svg) {
  max-width: 100%;
  height: auto;
}

/* ===== 暗色模式（data-theme=dark）：Markdown 正文原为固定浅色 GitHub 风格，覆写为深色 ===== */
[data-theme='dark'] .markdown-renderer {
  color: #efeff0;
}

[data-theme='dark'] .markdown-renderer :deep(h1),
[data-theme='dark'] .markdown-renderer :deep(h2),
[data-theme='dark'] .markdown-renderer :deep(h3),
[data-theme='dark'] .markdown-renderer :deep(h4),
[data-theme='dark'] .markdown-renderer :deep(h5),
[data-theme='dark'] .markdown-renderer :deep(h6) {
  color: #efeff0;
}

[data-theme='dark'] .markdown-renderer :deep(h1),
[data-theme='dark'] .markdown-renderer :deep(h2) {
  border-bottom-color: #313235;
}

[data-theme='dark'] .markdown-renderer :deep(strong) {
  color: #efeff0;
}

[data-theme='dark'] .markdown-renderer :deep(code):not(pre code) {
  background-color: rgba(230, 237, 247, 0.1);
  color: #efeff0;
}

[data-theme='dark'] .markdown-renderer :deep(blockquote) {
  color: #aaacb1;
  border-left-color: #313235;
}

[data-theme='dark'] .markdown-renderer :deep(hr) {
  background-color: #313235;
}

[data-theme='dark'] .markdown-renderer :deep(table th),
[data-theme='dark'] .markdown-renderer :deep(table td) {
  border-color: #313235;
}

[data-theme='dark'] .markdown-renderer :deep(table tr) {
  background-color: #1e1e20;
  border-top-color: #313235;
}

[data-theme='dark'] .markdown-renderer :deep(table tr:nth-child(2n)) {
  background-color: #19191a;
}
</style>
