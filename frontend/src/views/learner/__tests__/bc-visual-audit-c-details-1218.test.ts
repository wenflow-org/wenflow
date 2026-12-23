/**
 * BC 视觉走查 C 端细节修复回归（2026-12-18 c-desktop / c-states）。
 *
 *  C-STATES-01  /user/agent-logs 详情弹窗：body 由 grid 改纵向 flex，折叠节不再互相覆盖，超高可滚；
 *  C-DESKTOP-01 日期筛选输入加宽到 156px（1440 仍单行），完整显示 yyyy/mm/dd；
 *  C-STATES-03  /learning-state 趋势悬停浮层按实测宽夹边（left:0 量宽 + translateX）；
 *  C-STATES-04  390 评估页「待巩固知识点」标签/日期上下两行，日期不折行；
 *  C-STATES-05  评估指标 ⓘ 说明改为卡内文档流；390 本节表现 3 项降 2 列；
 *  C-DESKTOP-04 目标规划左栏值 5 行封顶 + 被裁时给可点击「展开全文」。
 *
 * 规则全部是响应式 CSS / 模板分支 / 布局测量，源码断言比组件快照更贴近真实约束；
 * GoalFieldValue 的「被裁才出按钮」另有 jsdom 行为测试（mock 元素高度）。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { nextTick } from 'vue';

import GoalFieldValue from '../goal-conversation/GoalFieldValue.vue';

const here = dirname(fileURLToPath(import.meta.url));
const read = (path: string) => readFileSync(resolve(here, path), 'utf8');
const squash = (text: string) => text.replace(/\s+/g, ' ');

const logs = read('../../user/AgentLogs.vue');
const state = read('../V2LearningState.vue');
const evalCss = read('../../learningEvaluation/eval-responsive.css');
const completion = read('../../../components/CompletionCard.vue');
const goalPanel = read('../goal-conversation/GoalInfoPanel.vue');
const goalValue = read('../goal-conversation/GoalFieldValue.vue');

describe('C-STATES-01 / C-DESKTOP-01 · 调用日志详情弹窗与日期筛选', () => {
  it('detail 弹窗 body 是纵向 flex，子项不收缩，超高由 body 滚动（不再被 grid 均分压盖）', () => {
    expect(logs).toContain('.uc-dialog--detail .uc-dialog__body { display: flex; flex-direction: column; }');
    expect(logs).toContain('.uc-dialog--detail .uc-dialog__body > * { flex: none; }');
    expect(logs).not.toContain('min-height: min-content;');
  });

  it('日期输入加宽到 156px，筛选栏列间距收到 12px 以保住 1440 单行', () => {
    expect(logs).toMatch(/\.filter-dates input \{[^}]*width: 156px;/);
    expect(logs).toMatch(/\.filters \{[^}]*gap: var\(--wf-space-3\);/);
    // 窄屏仍走自适应宽度，不写死 156
    expect(logs).toMatch(/@media \(max-width: 1100px\)[\s\S]*?\.filter-dates input \{[^}]*width: auto;/);
  });
});

describe('C-STATES-03 · 学习状态趋势浮层贴边', () => {
  it('浮层按实测宽计算左右夹边，不再用 14%~86% 百分比猜', () => {
    expect(state).not.toContain('Math.min(86, Math.max(14');
    expect(state).toContain('const cw = chart.clientWidth, w = tip.offsetWidth;');
    expect(state).toContain('const rawLeft = (d.x / chartW) * cw - w / 2;');
    expect(state).toContain('const x = Math.round(Math.max(8, Math.min(cw - w - 8, rawLeft)));');
    expect(state).toContain("tip.style.left = '0px'; tip.style.transform = 'none';");
    expect(state).toContain("left: '0px', transform: `translateX(${tipLeftPx.value}px)`");
    // 量宽时不能被 left 挤压：CSS 默认 still 居中；inline 定位改 left:0 + translateX
    expect(state).toMatch(/\.ff-tip \{[^}]*left: 50%;[\s\S]*?max-width: min\(340px, 88%\);/);
    expect(state).not.toContain('width: max-content');
  });
});

describe('C-STATES-04 / C-STATES-05 · 评估页 390 排布与指标说明', () => {
  it('待巩固知识点：标签可均衡换行、日期不收缩不折行；390 上下两行', () => {
    expect(evalCss).toMatch(/\.evaluation-review-plan__date \{[^}]*flex-shrink: 0;[^}]*white-space: nowrap;/);
    expect(evalCss).toContain('text-wrap: pretty;');
    expect(evalCss).toMatch(/@media \(max-width: 640px\) \{[\s\S]*?\.evaluation-review-plan__list li \{[\s\S]*?flex-direction: column;/);
  });

  it('390 本节表现 3 项指标改为 2 列、末项占满整行', () => {
    expect(evalCss).toMatch(/@media \(max-width: 640px\) \{[\s\S]*?\.metrics-grid--three\)? \{[\s\S]*?grid-template-columns: repeat\(2, minmax\(0, 1fr\)\);/);
    expect(evalCss).toMatch(/\.metrics-grid--three > \.metric-card:last-child:nth-child\(odd\)\)\s*\{\s*grid-column: 1 \/ -1;\s*\}/);
  });

  it('指标 ⓘ 说明改卡内文档流（不再 absolute 浮层盖邻居），模板把它放在读数之后', () => {
    const cc = squash(completion);
    const bodyRule = cc.match(/\.metric-help__body \{[^}]*\}/)?.[0] ?? '';
    expect(bodyRule).toContain('margin: 8px 0 0;');
    expect(bodyRule).not.toContain('position: absolute');
    expect(bodyRule).not.toContain('z-index');
    expect(cc).not.toContain('55vw');
    expect(cc).toMatch(/\.metric-help__btn \{ position: absolute; top: 4px; right: 4px;/);
    for (const key of ['sessionMetricCards', 'longTermMetricCards']) {
      const start = completion.indexOf(`v-for="item in ${key}"`);
      const end = key === 'sessionMetricCards' ? completion.indexOf('v-for="item in longTermMetricCards"') : completion.length;
      const seg = completion.slice(start, end);
      expect(seg.indexOf('class="metric-value"'), key + ' 的说明应在读数之后').toBeGreaterThan(-1);
      expect(seg.indexOf('class="metric-help"')).toBeGreaterThan(seg.indexOf('class="metric-value"'));
    }
  });
});

describe('C-DESKTOP-04 · 目标规划左栏已了解的情况', () => {
  it('值改为 GoalFieldValue 渲染；默认 5 行（手机 4 行）clamp，被裁才有可点「展开全文」', () => {
    expect(goalPanel).toContain('<GoalFieldValue v-if="f.value" :value="f.value" />');
    expect(goalPanel).not.toContain('class="field__value"');
    expect(goalValue).toContain(".goal .field__value { -webkit-line-clamp: 5; }");
    expect(goalValue).toMatch(/@media \(max-width: 1100px\) \{[\s\S]*?-webkit-line-clamp: 4;/);
    expect(goalValue).toContain('useClampedText');
    expect(goalValue).toContain('v-if="overflow"');
    expect(goalValue).toContain('class="field__value-toggle"');
    expect(goalValue).toContain(':aria-expanded="expanded"');
    expect(goalValue).toContain(':title="value"');
    expect(goalValue).toMatch(/\.goal \.field__value--expanded \{ display: block; -webkit-line-clamp: unset; overflow: visible; \}/);
  });
});

describe('GoalFieldValue：被裁才出「展开全文」，键盘/触屏可展开收起', () => {
  const proto = HTMLElement.prototype;
  let savedScroll: PropertyDescriptor | undefined;
  let savedClient: PropertyDescriptor | undefined;
  let wide = true;

  beforeEach(() => {
    savedScroll = Object.getOwnPropertyDescriptor(proto, 'scrollHeight');
    savedClient = Object.getOwnPropertyDescriptor(proto, 'clientHeight');
    Object.defineProperty(proto, 'scrollHeight', {
      configurable: true,
      get(this: HTMLElement) {
        if (!this.classList?.contains('field__value')) return savedScroll?.get?.call(this) ?? 0;
        return wide ? 100 : 60;
      }
    });
    Object.defineProperty(proto, 'clientHeight', {
      configurable: true,
      get(this: HTMLElement) {
        if (!this.classList?.contains('field__value')) return savedClient?.get?.call(this) ?? 0;
        return 60;
      }
    });
  });

  afterEach(() => {
    if (savedScroll) Object.defineProperty(proto, 'scrollHeight', savedScroll);
    else delete (proto as unknown as Record<string, unknown>).scrollHeight;
    if (savedClient) Object.defineProperty(proto, 'clientHeight', savedClient);
    else delete (proto as unknown as Record<string, unknown>).clientHeight;
  });

  it('长值：出现按钮，点开显示全文（class 解除 clamp），再点收起', async () => {
    wide = true;
    const w = mount(GoalFieldValue, { props: { value: '想解决的问题：'.repeat(20) } });
    await flushPromises();
    await nextTick();
    await nextTick();
    const btn = w.find('.field__value-toggle');
    expect(btn.exists()).toBe(true);
    expect(btn.text()).toBe('展开全文');
    expect(w.find('.field__value').attributes('title')).toContain('想解决的问题');
    await btn.trigger('click');
    await nextTick();
    expect(w.find('.field__value').classes()).toContain('field__value--expanded');
    expect(w.find('.field__value-toggle').text()).toBe('收起');
    await w.find('.field__value-toggle').trigger('click');
    await nextTick();
    await nextTick();
    expect(w.find('.field__value').classes()).not.toContain('field__value--expanded');
    expect(w.find('.field__value-toggle').text()).toBe('展开全文');
    w.unmount();
  });

  it('短值：不出现展开按钮', async () => {
    wide = false;
    const w = mount(GoalFieldValue, { props: { value: '25 分钟' } });
    await flushPromises();
    await nextTick();
    await nextTick();
    expect(w.find('.field__value-toggle').exists()).toBe(false);
    expect(w.find('.field__value').text()).toBe('25 分钟');
    w.unmount();
  });
});
