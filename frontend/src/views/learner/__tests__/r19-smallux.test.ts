/**
 * R19 小瑕疵回归（源码漂移护栏）：
 * 1) 未开始的当前课不能因为路径里前面课有进度就显示「继续学习」；
 * 2) 反馈页「学习数据指标」展开后文案/aria-expanded 必须同步；
 * 3) 开场场景折叠条「展开详情」要有 aria-expanded=false。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const here = resolve(__dirname, '..');
const read = (rel: string) => readFileSync(resolve(here, rel), 'utf8');

describe('R19 小瑕疵', () => {
  it('路径页当前课按钮动词只看本课状态，不再被路径 hasProgress 污染', () => {
    const src = read('path-detail/PathStagesSection.vue');
    expect(src).not.toContain('hasProgress');
    expect(src).toContain("task.status === 'in_progress' ? '继续学习' : '开始学习'");
  });

  it('学习数据指标展开提示与 aria-expanded 随状态更新', () => {
    const src = read('../../components/CompletionCard.vue');
    expect(src).toContain(':aria-expanded="metricsOpen ? \'true\' : \'false\'"');
    expect(src).toContain("metricsOpen ? '收起详情' : '展开详情'");
    expect(src).toContain('metricsOpen.value = !!(event.target as HTMLDetailsElement | null)?.open');
  });

  it('开场折叠条「展开详情」带 aria-expanded', () => {
    const src = read('learning/LearningOpeningScene.vue');
    expect(src).toMatch(/class="oscene__expand"[^>]*aria-expanded="false"/);
  });

  it('浮层背景不再半透明；板书弹窗留出底部空间；伴学球在板书栏打开时抬高', () => {
    const finish = read('learning/styles/V2LearningPage.part-04.css');
    expect(finish).toMatch(/\.learn \.finish \{[^}]*background: var\(--canvas\);/s);
    expect(finish).toMatch(/\.learn \.settle \{[^}]*background: var\(--canvas\);/s);
    const board = read('learning/styles/V2LearningPage.part-06.css');
    expect(board).toContain('rgba(15, 23, 42, 0.94)');
    expect(board).toContain('padding: 8px 8px 24px');
    const rail = read('learning/styles/V2LearningPage.part-01.css');
    expect(rail).toContain('.learn .learn__body--with-board .peerfab { bottom: 132px; }');
  });
})
