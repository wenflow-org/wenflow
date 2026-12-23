/**
 * 课堂页源码契约读取器。
 *
 * 页面已按 `views/learner/learning/*` 子组件与 `composables/learning/*` 组合式拆分，
 * 但历史契约测试仍以「单文件源码」为输入。这里把主文件、相关子组件、组合式与样式表
 * 聚合成一份等价的 SFC 文本：
 *
 *  - `<template>`：主模板中的子组件按使用位置原地展开（保留原顺序与属性）；
 *  - `<script>`：主脚本 + 子组件脚本 + 相关组合式源码顺序拼接；
 *  - `<style>`：模块级 CSS（选择器统一以 `.learn` 为页面根命名空间）。
 *
 * 断言语义不变：仍是同一批文案 / class / 选择器与相对顺序，只是不再要求它们
 * 物理上位于同一个 .vue 文件。
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { parse } from 'vue/compiler-sfc';

import { readCssBundle } from './cssBundle';

const here = dirname(fileURLToPath(import.meta.url));
const learnerDir = resolve(here, '../views/learner');
const learningDir = resolve(learnerDir, 'learning');
const composablesDir = resolve(here, '../composables/learning');

const mainFilePath = resolve(learnerDir, 'V2LearningPage.vue');

const read = (path: string): string => readFileSync(path, 'utf8');

function listFiles(dir: string, ext: string): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const entry of entries) {
    if (entry === '__tests__' || entry.startsWith('.')) continue;
    const full = resolve(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...listFiles(full, ext));
    } else if (entry.endsWith(ext)) {
      out.push(full);
    }
  }
  return out;
}

function sfcParts(source: string): { template: string; script: string; styles: string } {
  const { descriptor } = parse(source);
  return {
    template: descriptor.template?.content ?? '',
    script: `${descriptor.script?.content ?? ''}\n${descriptor.scriptSetup?.content ?? ''}`,
    styles: descriptor.styles.map((style) => style.content).join('\n'),
  };
}

/** 找标签开标签的结束 `>`（跳过引号内的 `>`）。 */
function tagEnd(text: string, start: number): number {
  let quote = '';
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === quote && text[i - 1] !== '\\') quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '>') return i;
  }
  return -1;
}

function rootOpenTagEnd(template: string): number {
  let i = 0;
  while (i < template.length) {
    if (/\s/.test(template[i])) {
      i += 1;
      continue;
    }
    if (template.startsWith('<!--', i)) {
      const end = template.indexOf('-->', i + 4);
      i = end < 0 ? template.length : end + 3;
      continue;
    }
    break;
  }
  if (template[i] !== '<') return -1;
  return tagEnd(template, i);
}

function mergeClassAttrs(rootOpen: string, usageOpen: string): string {
  const classOf = (tag: string): string | null => {
    const m = /(?:^|\s)class\s*=\s*"([^"]*)"/.exec(tag);
    return m ? m[1] : null;
  };
  const rootClass = classOf(rootOpen);
  const usageClass = classOf(usageOpen);
  if (!usageClass) return rootOpen;
  if (!rootClass) {
    return rootOpen.replace(/\s*(?=\/?>$)/, ` class="${usageClass}"`);
  }
  const merged = [...new Set([...rootClass.split(/\s+/), ...usageClass.split(/\s+/)].filter(Boolean))].join(' ');
  return rootOpen.replace(/((?:^|\s)class\s*=\s*")[^"]*(")/, `$1${merged}$2`);
}

/**
 * 只把「结构语义」属性带到子组件根节点：分支指令（v-if / v-else-if / v-else）
 * 与静态 class。其余 props / 事件 / ref 属于运行时接线，不应出现在源码契约文本里
 * （否则续课条这类「不许再贴某个 prop」的断言会被使用点的 prop 名误伤）。
 */
function injectUsageAttrs(rootOpen: string, usageOpen: string, tag: string): string {
  const attrs = usageOpen.slice(1 + tag.length, -1).replace(/\/$/, '');
  const directive = /\b(?:v-if|v-else-if|v-else)(?:\s*=\s*"[^"]*")?/g;
  const kept: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = directive.exec(attrs)) !== null) kept.push(match[0].trim());
  const merged = mergeClassAttrs(rootOpen, usageOpen);
  const selfClosing = /\/\s*>$/.test(merged);
  const body = selfClosing ? merged.slice(0, merged.lastIndexOf('/')).trimEnd() : merged.slice(0, -1).trimEnd();
  const suffix = selfClosing ? ' />' : '>';
  return kept.length ? `${body} ${kept.join(' ')}${suffix}` : `${body}${suffix}`;
}

function inlineTemplate(template: string, components: Map<string, string>, depth = 0): string {
  if (depth > 8) return template;
  let out = '';
  let i = 0;
  while (i < template.length) {
    const ch = template[i];
    if (ch !== '<' || template[i + 1] === '/' || template[i + 1] === '!') {
      out += ch;
      i += 1;
      continue;
    }
    const nameMatch = /^<([A-Za-z][\w.-]*)/.exec(template.slice(i));
    const tag = nameMatch?.[1];
    if (!tag || !components.has(tag)) {
      out += ch;
      i += 1;
      continue;
    }
    const openEnd = tagEnd(template, i);
    if (openEnd < 0) {
      out += ch;
      i += 1;
      continue;
    }
    const usageOpen = template.slice(i, openEnd + 1);
    const selfClosing = /\/\s*>$/.test(usageOpen);
    let after = openEnd + 1;
    if (!selfClosing) {
      const close = template.indexOf(`</${tag}>`, openEnd + 1);
      if (close < 0) {
        out += ch;
        i += 1;
        continue;
      }
      after = close + `</${tag}>`.length;
    }
    const childTpl = inlineTemplate(components.get(tag) as string, components, depth + 1);
    const rootEnd = rootOpenTagEnd(childTpl);
    if (rootEnd < 0) {
      out += usageOpen;
      i = after;
      continue;
    }
    const rootOpen = childTpl.slice(0, rootEnd + 1);
    const mergedOpen = injectUsageAttrs(rootOpen, usageOpen, tag);
    out += mergedOpen + childTpl.slice(rootEnd + 1);
    i = after;
  }
  return out;
}

function componentMap(): Map<string, string> {
  const files = listFiles(learningDir, '.vue');
  const map = new Map<string, string>();
  for (const file of files) {
    const tag = basename(file, '.vue');
    map.set(tag, sfcParts(read(file)).template);
  }
  /* 课堂主体舞台（2026-12-15 第二刀）：`.tutor` 主体外迁到 learner 根目录，与 learning/ 子组件
     同样按使用位置原地内联，历史模板断言（.tutor 直接孩子、resume-line 等）才继续命中。 */
  const tutorStage = resolve(learnerDir, 'LearningTutorStage.vue');
  if (existsSync(tutorStage)) {
    map.set('LearningTutorStage', sfcParts(read(tutorStage)).template);
  }
  return map;
}

/** 仅聚合「拆分产物」：主文件原来的逻辑迁到这些新组合式里，历史契约才需要一起看。
 *  既有工具模块（learningScene / learningChat / usePeerAssistant …）不属于页面源码锁范围。
 *  顺序 = 装配顺序（stage → session → turn → settlement → lifecycle），状态容器放最后：
 *  它只声明容器字段，不参与任何历史断言里「先出现 / 后出现」的相对次序判定
 *  （例如 `continueFromScene(...)` 之后才出现 `const wrapupText = ref('')`）。 */
const AGGREGATED_MODULES = [
  'useLearningPageController',
  'useLearningCoreState',
  'useLearningLessonState',
  'useLearningSessionLogic',
  'useLearningSettlementLogic',
  'useLearningResumeLogic',
  'useLearningUiLogic',
  'useLearningMessageRender',
  'useLearningPageFrame',
  'useLearningPageStage',
  'useLearningPageSession',
  'explanationBubble',
  'useLearningPageResume',
  'useLearningPageTurn',
  'useLearningPageSettlement',
  'useLearningPageLifecycle',
  'learningPageRuntime',
];

function orderedComposables(): string[] {
  const all = [
    ...listFiles(learningDir, '.ts'),
    ...listFiles(learnerDir, '.ts'),
    ...listFiles(composablesDir, '.ts'),
  ];
  const found: string[] = [];
  for (const name of AGGREGATED_MODULES) {
    const file = all.find((candidate) => basename(candidate, '.ts') === name);
    if (file) found.push(file);
  }
  return found;
}

/** 主文件 + 子组件 + 组合式 + 样式表聚合后的等价源码。 */
export function readLearningPageSource(): string {
  const main = sfcParts(read(mainFilePath));
  const components = componentMap();
  const template = inlineTemplate(main.template, components);

  const componentScripts: string[] = [];
  const componentStyles: string[] = [];
  for (const file of listFiles(learningDir, '.vue')) {
    const parts = sfcParts(read(file));
    componentScripts.push(parts.script);
    componentStyles.push(parts.styles);
  }

  const script = [main.script, ...componentScripts, ...orderedComposables().map(read)].join('\n');
  const styles = [readCssBundle(resolve(learningDir, 'V2LearningPage.css')), ...componentStyles].join('\n');

  return `<template>\n${template}\n</template>\n<script setup lang="ts">\n${script}\n</script>\n<style scoped>\n${styles}\n</style>\n`;
}

/** 仅样式表（含子组件 scoped 块），供需要 CSS 原文的断言使用。 */
export function readLearningPageStyles(): string {
  return sfcParts(readLearningPageSource()).styles;
}

/** 主文件路径，供需要自行读取原始文件（如 mount）的测试使用。 */
export const learningPageFile = mainFilePath;
