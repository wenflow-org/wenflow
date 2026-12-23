/**
 * V2GoalConversation 源码契约测试的聚合读取器。
 *
 * 2026-12-14 拆分后，页面由「主 SFC + goal-conversation/ 子组件 + learning/goal-conversation
 * composable + 独立样式」组成。契约测试不再逐字只读主文件，而是：
 *  - source：按固定顺序拼接主 SFC / 子组件 / composable / CSS（保持原有断言的可检索性）；
 *  - templateRoot：把主模板里的自定义分区组件递归展开成其模板根节点，得到与拆分前
 *    语义等价的 AST（.chat__dock、AiContentNote 计数、img 计数等仍按整页统计）；
 *  - parseErrors：主 SFC 与所有子组件模板的解析错误并集；
 *  - styles：独立 CSS 文本（拆分前是 descriptor.styles 的拼接）。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { parse } from 'vue/compiler-sfc';

import { readCssBundle } from './cssBundle';

export interface GoalTplNode {
  type: number;
  tag?: string;
  props?: Array<{ name?: string; value?: { content?: string } }>;
  children?: GoalTplNode[];
}

const here = dirname(fileURLToPath(import.meta.url));
const learnerDir = resolve(here, '../views/learner');
const goalConversationDir = resolve(learnerDir, 'goal-conversation');
const composablesDir = resolve(here, '../composables/learning/goal-conversation');

const MAIN_FILE = resolve(learnerDir, 'V2GoalConversation.vue');

/** 页面分区子组件：键是模板里的标签名 */
const COMPONENT_FILES: Record<string, string> = {
  GoalEntryState: resolve(goalConversationDir, 'GoalEntryState.vue'),
  GoalInfoPanel: resolve(goalConversationDir, 'GoalInfoPanel.vue'),
  GoalProposalOverlay: resolve(goalConversationDir, 'GoalProposalOverlay.vue')
};

/** 拼接顺序固定：子组件保持入口 → 左栏 → 浮层的视觉顺序；composable 按依赖顺序。 */
const COMPONENT_ORDER = ['GoalEntryState', 'GoalInfoPanel', 'GoalProposalOverlay'];

const VIEW_ORDER = [
  resolve(goalConversationDir, 'goalConversationConstants.ts'),
  resolve(goalConversationDir, 'useGoalScenes.ts')
];

const COMPOSABLE_ORDER = [
  resolve(composablesDir, 'useGoalViewport.ts'),
  resolve(composablesDir, 'useGoalMaterials.ts'),
  resolve(composablesDir, 'useGoalInput.ts'),
  resolve(composablesDir, 'useGoalStatusCopy.ts'),
  resolve(composablesDir, 'useGoalFields.ts'),
  resolve(composablesDir, 'useGoalProposalFlow.ts'),
  resolve(composablesDir, 'useGoalStageNav.ts'),
  resolve(composablesDir, 'useGoalChatScroll.ts'),
  resolve(composablesDir, 'useGoalMessageEditing.ts'),
  resolve(composablesDir, 'useGoalGenerationTracking.ts'),
  resolve(composablesDir, 'useGoalRecentGoals.ts'),
  resolve(composablesDir, 'useGoalConversation.ts')
];

const CSS_FILE = resolve(goalConversationDir, 'goal-conversation.css');

function read(path: string): string {
  return readFileSync(path, 'utf8');
}

interface ParsedSfc {
  root: GoalTplNode | undefined;
  errors: unknown[];
}

function parseSfc(path: string): ParsedSfc {
  const { descriptor, errors } = parse(read(path));
  return {
    root: descriptor.template?.ast as unknown as GoalTplNode | undefined,
    errors: errors as unknown[]
  };
}

function cloneNode(node: GoalTplNode): GoalTplNode {
  return {
    ...node,
    props: node.props?.map((prop) => ({ ...prop })),
    children: node.children?.map(cloneNode)
  };
}

/**
 * 把分区组件节点替换成其模板根节点（单根），再递归展开。
 * 这样 AST 里的类名/标签计数与拆分前的内联模板等价；组件的 v-if / props 不参与
 * 静态结构断言（拆分前这些分支同样全部存在于 AST 中）。
 */
function expandNode(
  node: GoalTplNode,
  roots: Map<string, GoalTplNode | undefined>
): GoalTplNode {
  if (node.type === 1 && node.tag && COMPONENT_FILES[node.tag]) {
    const childRoot = roots.get(node.tag);
    const rootsOfChild = (childRoot?.children || []).filter((child) => child.type === 1);
    if (rootsOfChild.length === 1) {
      return expandNode(cloneNode(rootsOfChild[0]), roots);
    }
  }
  return {
    ...node,
    props: node.props?.map((prop) => ({ ...prop })),
    children: (node.children || []).map((child) => expandNode(child, roots))
  };
}

function buildBundle() {
  const mainSource = read(MAIN_FILE);
  const componentSources = COMPONENT_ORDER.map((tag) => read(COMPONENT_FILES[tag]));
  const viewSources = VIEW_ORDER.map(read);
  const composableSources = COMPOSABLE_ORDER.map(read);
  const cssSource = readCssBundle(CSS_FILE);

  const mainParsed = parseSfc(MAIN_FILE);
  const componentRoots = new Map<string, GoalTplNode | undefined>();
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
      ...viewSources,
      ...composableSources,
      cssSource
    ].join('\n'),
    templateRoot,
    parseErrors,
    styles: cssSource,
    styleBlocks: [cssSource]
  };
}

export const goalConversationBundle = buildBundle();
