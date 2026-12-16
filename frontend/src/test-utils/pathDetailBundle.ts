/**
 * V2LearningPathDetail 源码契约测试的聚合读取器。
 *
 * 2026-12 拆分后，页面由「主 SFC + path-detail/ 子组件 + path-detail 组合式 + 独立 CSS」
 * 组成。契约测试不再逐字只读主文件，而是：
 *  - source：按固定顺序拼接主 SFC / 子组件 / composable / 纯函数 / CSS（保持原断言可检索）；
 *  - templateRoot：把主模板里的 path-detail 分区组件递归展开为其模板根节点，得到与拆分前
 *    语义等价的 AST（.task/.task-edit 归属、阅读弹窗计数等仍按整页统计）；
 *  - parseErrors：主 SFC 与所有子组件模板的解析错误并集；
 *  - styles：独立 CSS 文本（拆分前是 descriptor.styles 的拼接）。
 */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { parse } from 'vue/compiler-sfc';

import { readCssBundle } from './cssBundle';

export interface PathDetailTplNode {
  type: number;
  tag?: string;
  props?: Array<{ name?: string; value?: { content?: string } }>;
  children?: PathDetailTplNode[];
}

const here = dirname(fileURLToPath(import.meta.url));
const learnerDir = resolve(here, '../views/learner');
const detailDir = resolve(learnerDir, 'path-detail');

const MAIN_FILE = resolve(learnerDir, 'V2LearningPathDetail.vue');
const CSS_FILE = resolve(detailDir, 'path-detail.css');

const COMPONENT_FILES: Record<string, string> = {
  PathGenerationBar: resolve(detailDir, 'PathGenerationBar.vue'),
  PathHero: resolve(detailDir, 'PathHero.vue'),
  PathStagesSection: resolve(detailDir, 'PathStagesSection.vue'),
  PathSideModal: resolve(detailDir, 'PathSideModal.vue'),
  PathAdjustDialog: resolve(detailDir, 'PathAdjustDialog.vue'),
  PathMaterialReader: resolve(detailDir, 'PathMaterialReader.vue'),
};

/** 拼接顺序固定：主 SFC → 子组件（入口到弹层）→ 纯函数/组合式 → 样式。 */
const COMPONENT_ORDER = [
  'PathGenerationBar',
  'PathHero',
  'PathStagesSection',
  'PathSideModal',
  'PathAdjustDialog',
  'PathMaterialReader',
];

const MODULE_ORDER = [
  resolve(detailDir, 'types.ts'),
  resolve(detailDir, 'pathDetailView.ts'),
  resolve(detailDir, 'usePathDetailData.ts'),
  resolve(detailDir, 'usePathStagesView.ts'),
  resolve(detailDir, 'usePathAdjust.ts'),
  resolve(detailDir, 'usePathStructuralEdit.ts'),
  resolve(detailDir, 'usePathSideInfo.ts'),
  resolve(detailDir, 'usePathNavigation.ts'),
  resolve(here, '../composables/learning/useClampedText.ts'),
];

function read(path: string): string {
  return readFileSync(path, 'utf8');
}

interface ParsedSfc {
  root: PathDetailTplNode | undefined;
  errors: unknown[];
}

function parseSfc(path: string): ParsedSfc {
  const { descriptor, errors } = parse(read(path));
  return {
    root: descriptor.template?.ast as unknown as PathDetailTplNode | undefined,
    errors: errors as unknown[],
  };
}

function cloneNode(node: PathDetailTplNode): PathDetailTplNode {
  return {
    ...node,
    props: node.props?.map((prop) => ({ ...prop })),
    children: node.children?.map(cloneNode),
  };
}

/**
 * 把分区组件节点替换成其模板根节点（单根），再递归展开。
 * 组件的 v-if / props 不参与静态结构断言（拆分前这些分支同样全部存在于 AST 中）。
 */
function expandNode(
  node: PathDetailTplNode,
  roots: Map<string, PathDetailTplNode | undefined>,
): PathDetailTplNode {
  if (node.type === 1 && node.tag && COMPONENT_FILES[node.tag]) {
    const childRoot = roots.get(node.tag);
    const elementRoots = (childRoot?.children || []).filter((child) => child.type === 1);
    if (elementRoots.length === 1) {
      return expandNode(cloneNode(elementRoots[0]), roots);
    }
  }
  return {
    ...node,
    props: node.props?.map((prop) => ({ ...prop })),
    children: (node.children || []).map((child) => expandNode(child, roots)),
  };
}

function buildBundle() {
  const mainSource = read(MAIN_FILE);
  const componentSources = COMPONENT_ORDER.map((tag) => read(COMPONENT_FILES[tag]));
  const moduleSources = MODULE_ORDER.map(read);
  const cssSource = readCssBundle(CSS_FILE);

  const mainParsed = parseSfc(MAIN_FILE);
  const componentRoots = new Map<string, PathDetailTplNode | undefined>();
  const parseErrors: unknown[] = [...mainParsed.errors];
  for (const tag of COMPONENT_ORDER) {
    const parsed = parseSfc(COMPONENT_FILES[tag]);
    componentRoots.set(tag, parsed.root);
    parseErrors.push(...parsed.errors);
  }

  const templateRoot = mainParsed.root
    ? expandNode(mainParsed.root, componentRoots)
    : undefined;

  return {
    mainSource,
    source: [
      mainSource,
      ...componentSources,
      ...moduleSources,
      cssSource,
    ].join('\n'),
    templateRoot,
    parseErrors,
    styles: cssSource,
  };
}

export const pathDetailBundle = buildBundle();

/** 列出 path-detail/ 下所有文件（供需要逐文件断言的测试使用）。 */
export function listPathDetailFiles(): string[] {
  return readdirSync(detailDir).sort().map((name) => resolve(detailDir, name));
}
