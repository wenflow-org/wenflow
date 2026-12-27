/**
 * C 端移动走查回归（2026-12-11，390×844）。
 *
 * 这一批修的是窄屏挤压、重复错误、小触控目标与信息密度：
 *  - 路径详情交付物不再把「展开全文」压成竖排；
 *  - 方案确认双按钮在手机上上下排，不再把「继续微调方向」折行；
 *  - 「已了解 3/7」分子不再被窄屏隐藏；
 *  - 确认失败只在方案面板里给一次重试；
 *  - 主入口触控目标抬到 44；
 *  - 引导切换与首页演示不再有可感知的长空窗。
 *
 * 采用源码断言：这些规则全部是响应式 CSS / 模板分支，组件快照看不到媒体查询。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';
import { readLearningPageSource } from '../../../test-utils/learningPageSource';
import { goalConversationBundle } from '../../../test-utils/goalConversationBundle';
import { pathDetailBundle } from '../../../test-utils/pathDetailBundle';

const here = dirname(fileURLToPath(import.meta.url));
const read = (path: string) => readFileSync(resolve(here, path), 'utf8');

const pathDetail = pathDetailBundle.source;
const goal = goalConversationBundle.source;
const goalLive = read('../useGoalLive.ts');
const proposal = read('../../../components/goal/GoalProposalPanel.vue');
const learningPage = readLearningPageSource();
const onboarding = read('../V2Onboarding.vue');
const paths = read('../V2LearningPaths.vue');
const home = read('../../HomeNext.vue');
const graphExplorer = read('../../../components/mk/MkGraphExplorer.vue');

describe('路径详情：窄屏交付物与阶段密度', () => {
  it('交付物改为两列网格，展开键独占一行且 44 高', () => {
    expect(pathDetail).toContain('.hero__deliverable > .hero__desc-toggle');
    expect(pathDetail).toContain('grid-column: 1 / -1;');
    expect(pathDetail).toMatch(/\.hero__deliverable > \.hero__desc-toggle \{[^}]*min-height: 44px/);
  });

  it('阶段标题不再重复「阶段 N ·」前缀（编号已由 .stage__no 展示），给长标题让出整行', () => {
    expect(pathDetail).toContain('<strong>{{ stage.title }}</strong>');
    expect(pathDetail).not.toContain('class="stage__title-prefix"');
  });

  it('「本课要解决」预览压到 2 行，看本课目标视觉盒 40、热区 44', () => {
    expect(pathDetail).toMatch(/\.task__goal-preview \{[^}]*-webkit-line-clamp: 2/);
    expect(pathDetail).toMatch(/\.task__goal-toggle \{ position: relative; min-height: 40px; \}/);
    expect(pathDetail).toMatch(/\.task__goal-toggle::before \{[^}]*inset: -2px/);
  });

  it('展开的本课目标保留标签/正文清晰两列结构并采用柔和内嵌面', () => {
    expect(pathDetail).toMatch(/\.task__goal-detail \{[\s\S]*?border-radius: var\(--wf-radius-md\)/);
    expect(pathDetail).toContain('class="task__goal-label"');
    expect(pathDetail).toContain('class="task__goal-value"');
  });
});

describe('目标规划：计数、入口顶栏与触控', () => {
  it('「已了解」不再只剩分母', () => {
    expect(goal).not.toMatch(/\.panel__count-k \{ display: none; \}/);
  });

  it('入口态保留品牌顶栏，只有进入会话后才撤', () => {
    expect(goal).toContain('.goal:not(.goal--entry) .v2nav-bar');
  });

  it('灵感胶囊与换一批保持 44；附件按钮仅图标，「换一批」保留简短文字', () => {
    expect(goal).toMatch(/\.scene-card \{ height: 44px/);
    expect(goal).toMatch(/\.cards-nav__btn \{[^}]*height: 44px/);
    expect(goal).toMatch(/\.goal \.composer__attach-label \{ display: none;/);
    expect(goal).toMatch(/\.goal \.cards-nav__label \{ display: inline;/);
    expect(goal).not.toMatch(/\.composer__attach-label \{ display: inline/);
  });

  it('入口输入框与灵感胶囊之间的距离在移动端也拉开', () => {
    expect(goal).toMatch(/@media \(max-width: 1100px\) \{[^}]*?\.goal \.entry__cards \{ margin-top: 24px; \}/);
  });

  it('手机档「换一批」与标题留在独立头部行，三颗胶囊单列居中对齐', () => {
    expect(goal).toMatch(/\.goal \.entry__cards \{[\s\S]*?display: grid;[\s\S]*?justify-items: center;/);
    expect(goal).toMatch(/@media \(max-width: 640px\) \{[\s\S]*?\.entry__cards-list \{[\s\S]*?grid-template-columns: minmax\(0, 1fr\);[\s\S]*?justify-items: center/);
  });

  it('确认失败不再往聊天流里再塞一条带重试的失败气泡', () => {
    expect(goalLive).toContain("action !== 'start' && action !== 'supplement' && action !== 'confirm'");
  });
});

describe('方案确认：窄屏按钮与空标题', () => {
  it('手机档双按钮上下排，主操作在上', () => {
    expect(proposal).toMatch(/@media \(max-width: 640px\)/);
    expect(proposal).toMatch(/\.proposal__foot \.btn-primary \{ order: -1; \}/);
    expect(proposal).toMatch(/\.proposal__foot \.btn-ghost,[\s\S]*?min-height: 44px/);
  });

  it('每一项大纲由左侧序号徽标标明位次，有前缀才加粗前缀、不再拼冗余「阶段 N：」', () => {
    expect(proposal).toContain('<strong v-if="stageHead(s)">{{ stageHead(s) }}</strong>');
    expect(proposal).not.toContain('`阶段 ${i + 1}：`');
  });
});

describe('课堂与引导：密度、热区与时序', () => {
  it('手机档阶段步收进要点浮层后全部可见，不再在顶部隐藏未来项', () => {
    expect(learningPage).not.toContain('.lessonbar__step:not(.is-done):not(.is-current) { display: none; }');
    expect(learningPage).toContain('class="lessonbar__steps kp__phase-steps"');
  });

  it('课堂发送键与入口顶栏热区到 44', () => {
    expect(learningPage).toMatch(/\.composer__send \{ width: 44px; height: 44px; \}/);
    expect(learningPage).toContain('.learn__back::before');
  });

  it('引导切换压缩到 80/160ms，并在过渡期挡住旧页点击', () => {
    expect(onboarding).toMatch(/\.ob-swap-enter-active \{[\s\S]*?0\.16s[\s\S]*?pointer-events: none/);
    expect(onboarding).toMatch(/\.ob-swap-leave-active \{[\s\S]*?0\.08s[\s\S]*?pointer-events: none/);
    expect(onboarding).toMatch(/\.ob__back \{[\s\S]*?min-height: 44px/);
  });
});

describe('列表与首页：可读性与演示节奏', () => {
  it('暗色「生成中」徽章提高对比，排序箭头抬到 14px', () => {
    expect(paths).toContain("[data-theme='dark'] .pcard__badge--cyan");
    expect(paths).toMatch(/\.paths__sort :deep\(\.mk-select__trigger > svg\) \{ width: 14px/);
  });

  it('首页演示的输入中阶段不再停半秒以上', () => {
    expect(home).toContain('[2, 320]');
    expect(home).not.toContain('[2, 550]');
  });

  it('多列卡片为标题预留两行高度，避免首行卡片进度条上方空带（2026-12-18 BC 视觉走查）', () => {
    expect(paths).toMatch(/@media \(min-width: 1024px\) \{[\s\S]*?\.pcard__title \{ min-height: 2\.8em; \}/);
  });
});

describe('知识图谱：窄屏建议区', () => {
  it('「建议先看」独占一行，三颗建议同宽左对齐并带行尾箭头', () => {
    expect(graphExplorer).toMatch(/@media \(max-width: 900px\)[\s\S]*?\.mk-ge__summary-label \{ flex: 0 0 100%/);
    expect(graphExplorer).toMatch(/\.mk-ge__suggest-chip \{[\s\S]*?width: 100%;[\s\S]*?border-radius: var\(--wf-radius-md\)/);
    expect(graphExplorer).toMatch(/\.mk-ge__suggest-chip::after \{/);
  });
});
