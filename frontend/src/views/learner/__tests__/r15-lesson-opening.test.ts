/**
 * R15 第1课开场：课堂头显示真实「预计学习时长」；A/B/C 型材料开场 state-strip 时间线
 * 复用既有确定性 TeachingFigure 渲染器（1440 横排 / 390 竖排，均不横向溢出）。
 */
import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import LearningHeader from '../learning/LearningHeader.vue';
import { renderSpecFigure } from '../../../components/teaching-figure/render';

const headerProps = {
  taskTitle: '从三段闲聊片段里辨出谁在给、谁在接',
  pathName: '闲聊延续机制与自然接话框架',
  stageProgress: { index: 1, total: 3 },
  hypotheticalActive: false, initing: false, canCompleteLesson: false, showReadyBanner: false,
  closureVisible: false, finalizing: false, finishHint: '', initError: '', isLocked: false,
  liveState: '', session: null, completed: false, extensionMode: false, webSupplementAllowed: true, hasSideRail: false,
};

describe('R15 课堂头 · 预计学习时长', () => {
  it('有真实任务预计分钟时明确显示「预计学习时长 N 分钟」，且保留节次', () => {
    const w = mount(LearningHeader, { props: { ...headerProps, estimatedMinutes: 25 }, global: { stubs: { ImmersiveMenu: true } } });
    const small = w.find('.learn__title small').text();
    expect(small).toContain('预计学习时长 25 分钟');
    expect(small).toContain('第 1 / 3 节');
    expect(small.indexOf('预计学习时长')).toBeLessThan(small.indexOf('闲聊延续'));
  });

  it('无预计时长（null/缺省）不凭空显示、不编造', () => {
    const w = mount(LearningHeader, { props: { ...headerProps, estimatedMinutes: null }, global: { stubs: { ImmersiveMenu: true } } });
    expect(w.find('.learn__title small').text()).not.toContain('预计学习时长');
  });

  it('V2LearningPage 把 taskEstimatedMinutes 传给页头；boot 用任务详情 estimatedMinutes 单源并挂开场 figure', () => {
    const page = readFileSync(resolve(__dirname, '../V2LearningPage.vue'), 'utf8');
    expect(page).toContain(':estimated-minutes="taskEstimatedMinutes"');
    const session = readFileSync(resolve(__dirname, '../useLearningPageSession.ts'), 'utf8');
    expect(session).toContain('task?.estimatedMinutes');
    expect(session).toContain('s.opening?.figure ? { figures: [s.opening.figure] } : {}');
  });
});

const stripSpec = {
  title: '材料速览：片段A / 片段B / 片段C',
  frames: [
    { label: '片段A', items: ['乙：哦，好吃吗？'], tone: 'neutral' },
    { label: '片段B', items: ['乙：我最近在减肥，都不敢吃面。'], tone: 'neutral' },
    { label: '片段C', items: ['乙：真的？我路过好几次都没进去。'], tone: 'neutral' },
  ],
  note: '只摆材料原话，结论留给你判断。',
};

describe('R15 开场可视化 · state-strip 复用确定性渲染', () => {
  it('宽屏（1440 容器）横排输出三帧原文，不写结论', () => {
    const out = renderSpecFigure('state-strip', stripSpec, { targetWidth: 960 });
    expect(out).not.toBeNull();
    expect(out!.svg).toContain('片段A');
    expect(out!.svg).toContain('片段B');
    expect(out!.svg).toContain('片段C');
    expect(out!.svg).toContain('乙：哦，好吃吗？');
    expect(out!.svg).not.toContain('结论是');
    expect(out!.width).toBeGreaterThan(600);
  });

  it('390 窄屏转为竖排卡片，宽度贴合容器且文字仍完整', () => {
    const out = renderSpecFigure('state-strip', stripSpec, { targetWidth: 350 });
    expect(out).not.toBeNull();
    expect(out!.width).toBe(350);
    expect(out!.height).toBeGreaterThan(200);
    expect(out!.svg).toContain('片段A');
    expect(out!.svg).toContain('乙：我最近在减肥，都不敢吃面。');
  });
});
