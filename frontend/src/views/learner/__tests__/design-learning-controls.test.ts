/**
 * C 端学习域控件圆角、页内导航与 checkbox 原语静态/行为契约（2026-12-16 设计契约首批，task-19）。
 *
 * 锁住：
 *   · 学习页主操作 / 分段器 / 门禁按钮 8px；分段器外轨 12、项 8、总高约 36 且左对齐 fit-content；
 *   · 资料库页签统一 MkSubTabs（不再自绘 .library__tab 胶囊 + rovingTablist 手写键盘）；
 *   · 学习状态 / 目标对话 / 路径 / 课后总结 / 通知等页的可点控件 8px，进度条 / 轻量 tag / 圆形小图标钮继续 pill；
 *   · C 端资料挂载与孤立概念勾选统一 MkCheckbox 原语（根 label，保留真实原生 input）。
 */
import { describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cssPx } from '../../../test-utils/cssPx';
import { readCssBundle } from '../../../test-utils/cssBundle';
import { readEvaluationPageSource } from '../../../test-utils/evaluationPageSource';

vi.mock('@/api/materials', () => ({
  getMaterialLibrary: vi.fn(),
  uploadMaterial: vi.fn(),
  removeMaterial: vi.fn(),
}));
vi.mock('../../../components/mk/MkGraph.vue', () => ({
  default: {
    name: 'MkGraph',
    props: ['nodes', 'edges', 'theme', 'height', 'hideIsolated'],
    template: '<div class="stub-graph" />',
  },
  relationStyleOf: () => ({ width: 2, type: 'solid', color: '#ccc' }),
}));

import * as materialsApi from '@/api/materials';
import MaterialUploadArea from '../../../components/learning/MaterialUploadArea.vue';
import MkGraphExplorer from '../../../components/mk/MkGraphExplorer.vue';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(resolve(here, rel), 'utf8');
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/<!--[\s\S]*?-->/g, '');

const learningCss = readCssBundle(resolve(here, '../learning/V2LearningPage.css'));
const library = read('../V2Library.vue');
const state = read('../V2LearningState.vue');
const goalCss = readCssBundle(resolve(here, '../goal-conversation/goal-conversation.css'));
const gapsDrawer = read('../learning/GapsDrawer.vue');
const feedback = read('../../../components/learning/SessionFeedbackPanel.vue');
const completion = read('../../../components/CompletionCard.vue');
const evaluation = readEvaluationPageSource();
const notif = read('../V2NotifCenter.vue');
const paths = read('../V2LearningPaths.vue');
const pathDetail = readCssBundle(resolve(here, '../path-detail/path-detail.css'));
const materialUpload = read('../../../components/learning/MaterialUploadArea.vue');
const graphExplorer = read('../../../components/mk/MkGraphExplorer.vue');

/** 取选择器自己的声明块（同 design-account-controls 的取法）：优先行首精确匹配；
 *  传 mustDeclare 时跳过共享/媒体块等未声明该属性的候选，继续找真正声明了它的规则。 */
function ruleOf(src: string, selector: string, mustDeclare?: string): string {
  const css = strip(src);
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const patterns = [
    new RegExp(`(?:^|\\n)[ \\t]*${esc} \\{`, 'gm'),
    new RegExp(`(?:^|\\n)[^{}\\n]*${esc}(?![\\w-])[^{}\\n]*\\{`, 'gm'),
  ];
  for (const re of patterns) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(css))) {
      const start = m.index + (css[m.index] === '\n' ? 1 : 0);
      let depth = 0;
      let block = '';
      for (let i = css.indexOf('{', start); i < css.length; i += 1) {
        if (css[i] === '{') depth += 1;
        if (css[i] === '}') {
          depth -= 1;
          if (depth === 0) { block = css.slice(start, i + 1); break; }
        }
      }
      if (!mustDeclare || declOf(block, mustDeclare) !== null) return block;
    }
  }
  throw new Error(`没找到独立的规则 ${selector}${mustDeclare ? `（含 ${mustDeclare}）` : ''}`);
}

function declOf(rule: string, prop: string): string | null {
  const body = rule.slice(rule.indexOf('{') + 1, rule.lastIndexOf('}'));
  for (const chunk of body.split(';')) {
    const at = chunk.indexOf(':');
    if (at < 0) continue;
    if (chunk.slice(0, at).trim() === prop) return chunk.slice(at + 1).trim();
  }
  return null;
}

const radiusOf = (src: string, selector: string): number | null =>
  cssPx(declOf(ruleOf(src, selector, 'border-radius'), 'border-radius'));

describe('学习页：主操作 / 门禁 / 分段器圆角（8 / 12）', () => {
  it('知识点视图切换是 36px 高左对齐 fit-content 分段器（外轨 12 / 项 8）', () => {
    const rail = ruleOf(learningCss, '.learn .kp__views');
    expect(radiusOf(learningCss, '.learn .kp__views')).toBe(12);
    expect(rail).toContain('display: inline-flex;');
    expect(rail).toContain('align-self: flex-start;');
    expect(rail).not.toMatch(/radius-pill/);
    // 外轨 3px 上下内衬 + 30px 项高 = 36px 紧凑档。
    expect(rail).toContain('padding: 3px;');
    const item = ruleOf(learningCss, '.learn .kp__view');
    expect(radiusOf(learningCss, '.learn .kp__view')).toBe(8);
    expect(item).toContain('height: 30px;');
    expect(item).not.toMatch(/radius-pill/);
    expect(ruleOf(learningCss, '.learn .kp__view--on')).toContain('background: var(--surface);');
  });

  it('发送 / 学习门禁 / 恢复条 / 重试 / 编辑 / 板书等操作按钮全部 8px', () => {
    const selectors = [
      '.learn .kp-btn',
      '.learn .gate__go',
      '.learn .gate__still',
      '.learn .gate__end',
      '.learn .tutor__resume-go',
      '.learn .tutor__resume-restart',
      '.learn .tutor__jump-bottom',
      '.learn .composer__send',
      '.learn .peerdock__send',
      '.learn .msg__retry',
      '.learn .msg__edit-cancel',
      '.learn .msg__material-toggle',
      '.learn .lessonbar__board',
      '.learn .peerfab',
      '.learn__state-link',
    ];
    for (const sel of selectors) {
      expect(radiusOf(learningCss, sel), `${sel} 应是 8px 控件档`).toBe(8);
      expect(ruleOf(learningCss, sel, 'border-radius'), `${sel} 又变回 pill`).not.toMatch(/radius-pill|border-radius:\s*50%/);
    }
    // 发送钮不再圆形化（主 CTA 不得圆形）。
    const send = ruleOf(learningCss, '.learn .composer__send');
    expect(send).toContain('width: 32px; height: 32px;');
  });

  it('进度条 / 轻量 tag / 开关轨道 / 骨架 / 圆形小图标钮继续 pill 或 50%', () => {
    for (const sel of [
      '.learn .kp__bar',
      '.learn .oscene__tag',
      '.learn .oscene__chip',
      '.learn .msg__chip',
      '.learn .msg__supplement-tag',
      '.learn .kp__need',
      '.learn__menu-switch',
      '.learn .stage-skel__composer-line',
      '.learn .lessonbar__step',
      '.learn .lessonbar__kp',
      '.learn .lessonbar__gaps',
    ]) {
      expect(radiusOf(learningCss, sel), `${sel} 应保留 pill`).toBe(999);
    }
    for (const sel of [
      '.learn .composer__img-btn',
      '.learn .composer__pending-del',
      '.learn .peerdock__min',
      '.learn .gate__close',
      '.learn .stage-card__warn',
    ]) {
      expect(ruleOf(learningCss, sel, 'border-radius'), `${sel} 是圆形小图标钮/装饰`).toMatch(/border-radius:\s*50%/);
    }
  });
});

describe('资料库：页签统一 MkSubTabs + 主控件 8px', () => {
  it('模板用 MkSubTabs（idBase 关联 tabpanel），不再自绘 .library__tab 与手写键盘', () => {
    expect(library).toContain("import MkSubTabs from '@/components/mk/MkSubTabs.vue';");
    expect(library).toMatch(/<MkSubTabs[\s\S]*?:tabs="tabs"[\s\S]*?:model-value="filter"[\s\S]*?id-base="library-filter"/);
    expect(library).toContain('role="tabpanel"');
    expect(library).toContain(':aria-labelledby="`library-filter-tab-${filter}`"');
    expect(library).not.toContain('onTabRowKeydown');
    expect(library).not.toContain('onFilterKeydown');
    expect(library).not.toContain("@/utils/rovingTablist");
    const css = strip(library);
    expect(css).not.toContain('.library__tabs');
    expect(css).not.toContain('.library__tab {');
    expect(css).not.toContain('.library__tab--active');
  });
  it('上传主按钮与搜索框走 8px；排序/使用状态仍是 MkSelect', () => {
    expect(radiusOf(library, '.library__upload')).toBe(8);
    expect(radiusOf(library, '.library__search')).toBe(8);
    expect(ruleOf(library, '.library__upload')).not.toMatch(/radius-pill/);
    expect(ruleOf(library, '.library__search')).not.toMatch(/radius-pill/);
    expect(library).toContain('<MkSelect v-model="sort"');
    expect(library).toContain('<MkSelect v-model="usageFilter"');
  });
});

describe('学习状态 / 目标对话 / 路径 / 课后总结 / 通知控件圆角', () => {
  it('学习状态时间窗分段项 6→8（保留 26px 紧凑高度与 12px 字号）', () => {
    const item = ruleOf(state, '.seg__item', 'border-radius');
    expect(cssPx(declOf(item, 'border-radius'))).toBe(8);
    expect(item).toContain('min-height: 26px;');
    expect(item).toContain('font-size: calc(12px * var(--mk-fs-scale));');
    expect(ruleOf(state, '.seg__item', 'border-radius')).not.toMatch(/radius-pill/);
  });

  it('目标对话：36px 场景选择 chip 与回到底部按钮 8px；小圆删除钮/进度条/计数 pill 保留', () => {
    expect(radiusOf(goalCss, '.goal .scene-card')).toBe(8);
    expect(ruleOf(goalCss, '.goal .scene-card')).toContain('height: 36px;');
    expect(radiusOf(goalCss, '.goal .chat__jump')).toBe(8);
    expect(radiusOf(goalCss, '.goal .composer__send')).toBe(8);
    expect(ruleOf(goalCss, '.goal .recent__remove', 'border-radius')).toMatch(/border-radius:\s*50%/);
    expect(radiusOf(goalCss, '.goal .panel__bar')).toBe(999);
    expect(radiusOf(goalCss, '.goal .composer__attach-count')).toBe(999);
  });

  it('GapsDrawer 动作按钮 8px，待自测 chip 继续 pill', () => {
    expect(radiusOf(gapsDrawer, '.gaps-drawer__btn')).toBe(8);
    expect(ruleOf(gapsDrawer, '.gaps-drawer__btn')).not.toMatch(/radius-pill/);
    expect(radiusOf(gapsDrawer, '.gaps-drawer__chip')).toBe(999);
  });

  it('课后反馈提交键与 CompletionCard 决策按钮 8px；ⓘ 圆钮 / 小 tag 保留', () => {
    expect(radiusOf(feedback, '.feedback-btn')).toBe(8);
    expect(ruleOf(feedback, '.feedback-btn', 'border-radius')).not.toMatch(/radius-pill/);
    expect(radiusOf(completion, '.completion-btn')).toBe(8);
    expect(ruleOf(completion, '.completion-btn')).not.toMatch(/radius-pill/);
    expect(ruleOf(completion, '.metric-help__btn', 'border-radius')).toMatch(/border-radius:\s*50%/);
    expect(radiusOf(completion, '.metrics-fold__pill')).toBe(999);
  });

  it('评价页对话切换键 8px；通知中心重试键 8px、铃铛保持圆形', () => {
    expect(radiusOf(evaluation, '.evaluation-transcript-card .evaluation-transcript-toggle')).toBe(8);
    expect(ruleOf(evaluation, '.evaluation-transcript-card .evaluation-transcript-toggle', 'border-radius')).not.toMatch(/radius-pill/);
    expect(radiusOf(notif, '.nc__retry')).toBe(8);
    expect(ruleOf(notif, '.nc__bell', 'border-radius')).toMatch(/border-radius:\s*50%/);
    // 通知面板页签本来就是下划线式（MkSubTabs 风格），本次保留不动。
    expect(notif).toContain('.nc__tab--on::after');
  });

  it('路径页：状态筛选 chip / 底部筛选面板选项 / 完成微调 / 背景信息头都是 8px；进度条与知识点 tag 保留 pill', () => {
    expect(radiusOf(paths, '.paths__filter-opt')).toBe(8);
    expect(ruleOf(paths, '.paths__filter-opt')).not.toMatch(/radius-pill/);
    // 36px 高可点筛选钮超过 ≤28px 轻量 tag 例外阈值，按控件档 8px。
    expect(radiusOf(paths, '.filter')).toBe(8);
    expect(ruleOf(paths, '.filter')).not.toMatch(/radius-pill/);
    expect(radiusOf(paths, '.pcard__bar')).toBe(999);
    expect(radiusOf(pathDetail, '.detail .structural-edit-bar__done')).toBe(8);
    expect(radiusOf(pathDetail, '.detail-portal .detail-note__more')).toBe(8);
    expect(radiusOf(pathDetail, '.detail .task__kc')).toBe(999);
  });
});

describe('C 端 checkbox 统一走 MkCheckbox（保留真实原生 input）', () => {
  it('资料挂载弹层：行根是 MkCheckbox（label），原生 input 仍可被选择器找到', () => {
    expect(materialUpload).toContain("import MkCheckbox from '@/components/mk/MkCheckbox.vue';");
    expect(materialUpload).toMatch(/<MkCheckbox[\s\S]*?class="mat-upload__picker-row"[\s\S]*?:model-value="isAttached\(item\.id\)"[\s\S]*?@update:model-value="toggle\(item\)"/);
    expect(materialUpload).not.toContain('<label');
    expect(materialUpload).not.toMatch(/type="checkbox"/);
  });

  it('孤立概念：MkCheckbox 接管勾选，删除只服务原生 input 的 CSS 与 onIsolatedChange', () => {
    expect(graphExplorer).toContain("import MkCheckbox from './MkCheckbox.vue'");
    expect(graphExplorer).toMatch(/<MkCheckbox[\s\S]*?class="mk-ge__check"[\s\S]*?:model-value="!hideIsolated"[\s\S]*?@update:model-value="\(v\) => \(hideIsolated = !v\)"/);
    expect(graphExplorer).toContain('孤立概念');
    expect(graphExplorer).not.toContain('onIsolatedChange');
    expect(graphExplorer).not.toMatch(/type="checkbox"/);
    expect(strip(graphExplorer)).not.toMatch(/input\[type=['"]checkbox['"]\]\s*\{/);
  });

  it('资料挂载弹层行为：真实 input 切换 emit 全量列表；第 4 份禁用；行根为 label', async () => {
    const mk = (i: number) => ({
      id: `m${i}`,
      name: `资料${i}.txt`,
      ext: '.txt',
      format: 'text',
      size: 100,
      charCount: 100,
      structure: { pageCount: null, slideCount: 0, sheetCount: 0, headingCount: 0, tableCount: 0, listCount: 0, paragraphCount: 0, chunkCount: 0 },
      anchors: [],
      warnings: [],
      createdAt: '2026-01-01T00:00:00.000Z',
      origin: 'upload' as const,
    });
    const all = [1, 2, 3, 4].map(mk);
    vi.mocked(materialsApi.getMaterialLibrary).mockResolvedValue({
      items: all,
      library: { total: 4, uploadCount: 4, webCount: 0, uploadBytes: 400, totalBytes: 400, quotaBytes: 1000 },
    } as never);
    const w = mount(MaterialUploadArea, {
      props: { modelValue: [all[0], all[1], all[2]] },
      global: { stubs: { RouterLink: { template: '<a><slot /></a>' }, teleport: true } },
    });
    await flushPromises();
    await (w.vm as unknown as { openPicker: () => Promise<void> }).openPicker();
    await flushPromises();
    await w.findAll('.mk-subtab').find((t) => t.text().includes('资料库'))!.trigger('click');
    await flushPromises();

    const rows = w.findAll('.mat-upload__picker-row');
    expect(rows.length).toBe(4);
    expect(rows.every((r) => r.element.tagName === 'LABEL')).toBe(true);
    expect(rows.every((r) => r.classes().includes('mk-checkbox'))).toBe(true);
    const boxes = w.findAll('.mat-upload__picker-row input[type="checkbox"]');
    expect(boxes.length).toBe(4);
    expect((boxes[0].element as HTMLInputElement).checked).toBe(true);
    expect((boxes[3].element as HTMLInputElement).disabled).toBe(true);

    // 取消勾选第 1 份 → 摘掉并 emit 余下列表（真实原生 input 的 change 驱动）。
    await boxes[0].setValue(false);
    await flushPromises();
    const updates = w.emitted('update:modelValue');
    expect(updates).toBeTruthy();
    const latest = (updates as unknown[][][]).at(-1)![0] as Array<{ id: string }>;
    expect(latest.map((it) => it.id)).toEqual(['m2', 'm3']);
  });

  it('孤立概念行为：MkCheckbox 的原生 input 勾选后解除隐藏，计数文案仍在', async () => {
    const w = mount(MkGraphExplorer, {
      props: { nodes: [{ id: 'a', label: '概念甲' }, { id: 'b', label: '概念乙' }], edges: [] },
      global: { stubs: { teleport: true } },
    });
    const check = w.find('.mk-ge__check');
    expect(check.exists()).toBe(true);
    expect(check.element.tagName).toBe('LABEL');
    expect(check.text()).toContain('孤立概念');
    expect(check.text()).toContain('2');
    expect(w.findComponent({ name: 'MkGraph' }).props('hideIsolated')).toBe(true);
    const input = check.find('input[type="checkbox"]');
    expect(input.exists()).toBe(true);
    expect((input.element as HTMLInputElement).checked).toBe(false);
    await input.setValue(true);
    await flushPromises();
    expect(w.findComponent({ name: 'MkGraph' }).props('hideIsolated')).toBe(false);
    expect((input.element as HTMLInputElement).checked).toBe(true);
    w.unmount();
  });
});
