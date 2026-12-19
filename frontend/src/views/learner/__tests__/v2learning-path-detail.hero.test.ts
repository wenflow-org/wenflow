/**
 * V2LearningPathDetail Hero 描述回归：
 * - 详情页 Hero 必须优先展示 AI 摘要（path.summary，path-planning 的 1-2 句人话总结），
 *   不得直接把目标原文（path.description，可能几百字）整段铺出来 —— 与列表页
 *   V2LearningPaths（p.summary || p.description）口径一致。
 * - Hero 不再重复出现「内容由 AI 生成…」提示（页脚保留全站统一那条）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';

const getPathDetail = vi.hoisted(() => vi.fn());

vi.mock('@/api/learning', () => ({
  learningAPI: {
    getPathDetail,
    getPathGenerationStatus: vi.fn(),
  },
}));

vi.mock('@/api/aiTeaching', () => ({ aiTeachingAPI: {} }));
vi.mock('@/api/metrics', () => ({ metricsAPI: { getCurrentState: vi.fn(async () => null) } }));

vi.mock('vue-router', () => ({
  useRoute: () => ({ params: { id: 'lp_test' }, query: {} }),
  useRouter: () => ({ push: vi.fn() }),
}));

vi.mock('../V2Nav.vue', () => ({ default: { template: '<nav class="stub-nav" />' } }));
vi.mock('../V2Footer.vue', () => ({ default: { template: '<footer class="stub-footer" />' } }));

import V2LearningPathDetail from '../V2LearningPathDetail.vue';

const SUMMARY = '适合一个人在家复习、计划一崩就熬夜加码的二战考生：把重启动作做成崩溃当下会撞进眼里的收尾。';
const RAW_DESCRIPTION = '偏离后没有「最小重启标准」，且该标准在崩溃当下无法被主动想起、也无法被外部形式有效承载。'.repeat(8);

async function mountDetail() {
  getPathDetail.mockResolvedValue({
    id: 'lp_test',
    title: '二战在家备考偏离重启入门',
    name: '二战在家备考偏离重启入门',
    summary: SUMMARY,
    description: RAW_DESCRIPTION,
    milestones: [],
  });
  const w = mount(V2LearningPathDetail, { global: { stubs: { teleport: true } } });
  await flushPromises();
  return w;
}

describe('V2LearningPathDetail Hero', () => {
  beforeEach(() => {
    getPathDetail.mockReset();
  });

  it('优先渲染 AI 摘要 summary，不铺原始 description 原文', async () => {
    const w = await mountDetail();
    const desc = w.find('.hero__desc');
    expect(desc.exists()).toBe(true);
    expect(desc.text()).toContain('适合一个人在家复习');
    expect(desc.text()).not.toContain('最小重启标准');
  });

  it('summary 缺失时回落 description（兼容老数据）', async () => {
    getPathDetail.mockResolvedValue({
      id: 'lp_test',
      title: '测试路径',
      name: '测试路径',
      summary: null,
      description: '兜底描述',
      milestones: [],
    });
    const w = mount(V2LearningPathDetail, { global: { stubs: { teleport: true } } });
    await flushPromises();
    expect(w.find('.hero__desc').text()).toBe('兜底描述。');
  });

  it('Hero 不再出现 AI 提示，页脚保留全站统一那条', async () => {
    const w = await mountDetail();
    expect(w.find('.hero .ai-note').exists()).toBe(false);
    expect(w.find('.detail__ai-note .ai-note').exists()).toBe(true);
  });

  it('学完这条路径与路径说明收敛成一个入口：交付物块里带「路径说明」触发，actions 不再重复同名按钮', async () => {
    getPathDetail.mockResolvedValue({
      id: 'lp_test',
      title: '二战在家备考偏离重启入门',
      summary: SUMMARY,
      description: RAW_DESCRIPTION,
      firstDeliverable: '能用一张重启卡把偏离后的第一步接上',
      sceneSummary: { title: '二战在家备考不崩', timeBudget: '每天 1 小时' },
      milestones: [],
    });
    const w = mount(V2LearningPathDetail, { global: { stubs: { teleport: true } } });
    await flushPromises();
    const box = w.find('.hero__deliverable');
    expect(box.exists()).toBe(true);
    expect(box.find('.hero__deliverable-tag').text()).toBe('学完这条路径');
    expect(box.find('.hero__deliverable-line').text()).toContain('能用一张重启卡把偏离后的第一步接上');
    const trigger = box.find('.hero__deliverable-more');
    expect(trigger.exists(), '交付物块里没有路径说明入口').toBe(true);
    expect(trigger.text()).toContain('路径说明');
    expect(trigger.attributes('aria-haspopup')).toBe('dialog');
    expect(w.findAll('.hero__actions button').map((b) => b.text().trim())).not.toContain('路径说明');
  });

  it('旧路径没有交付物时保留独立的「路径说明」按钮，不出现空交付物块', async () => {
    getPathDetail.mockResolvedValue({
      id: 'lp_test', title: '测试路径', summary: SUMMARY, description: RAW_DESCRIPTION,
      sceneSummary: { title: '一次把报销流程走通' }, milestones: [],
    });
    const w = mount(V2LearningPathDetail, { global: { stubs: { teleport: true } } });
    await flushPromises();
    expect(w.find('.hero__deliverable').exists()).toBe(false);
    const fallback = w.findAll('.hero__actions .btn-ghost').find((b) => b.text().trim() === '路径说明');
    expect(fallback).toBeTruthy();
    expect(fallback!.attributes('title')).toBe('查看路径说明');
  });

  it('路径说明弹层内容优先：学完这条路径 → 你最初的问题 → 为什么这样安排 → 学习节奏；无目录式副标', async () => {
    getPathDetail.mockResolvedValue({
      id: 'lp_test',
      title: '二战在家备考偏离重启入门',
      summary: SUMMARY,
      description: RAW_DESCRIPTION,
      firstDeliverable: '能用一张重启卡把偏离后的第一步接上',
      sceneSummary: {
        title: '二战在家备考不崩',
        problemBackground: RAW_DESCRIPTION,
        firstDeliverable: '第一阶段产出示例',
        targetState: '目标状态示例',
        planningFocus: ['阶段一：做卡', '阶段二：跑闭环'],
        timeBudget: '每天 1 小时',
      },
      milestones: [],
    });
    const w = mount(V2LearningPathDetail, { global: { stubs: { teleport: true } } });
    await flushPromises();
    const modal = w.find('.detail-note');
    expect(modal.exists()).toBe(true);
    expect(modal.find('.detail-note__title').text()).toBe('路径说明');
    expect(modal.text(), '目录式解释副标又回来了').not.toContain('设计依据、学习资料与调整历史');
    expect(modal.text(), '设计意图折叠卡/旧标签又回来了').not.toContain('设计意图');
    expect(modal.findAll('.detail-note__label').map((n) => n.text())).toEqual([
      '学完这条路径', '你最初的问题', '为什么这样安排', '学习节奏'
    ]);
    const outcome = modal.find('.detail-note__section--outcome');
    expect(outcome.text()).toContain('能用一张重启卡把偏离后的第一步接上');
    expect(modal.find('.detail-note__text--lead').text()).toBe('二战在家备考不崩');
    const bg = modal.findAll('.detail-note__section').find((n) => n.text().includes('为什么这样安排'))!;
    expect(bg.text()).toContain(RAW_DESCRIPTION);
    expect(modal.find('.detail-note__meta').text()).toContain('时间投入');
    expect(modal.find('.detail-note__meta').text()).toContain('每天 1 小时');
    // 2026-11-25 已去重的「预计产出 / 目标状态 / 规划焦点」不再回来
    expect(modal.text()).not.toContain('预计产出');
    expect(modal.text()).not.toContain('目标状态');
    expect(modal.text()).not.toContain('规划焦点');
    // 内容直接平铺：不再有折叠头 / 单行预览占位
    expect(modal.find('.sidecard__head').exists()).toBe(false);
    expect(modal.find('.sidecard__preview').exists()).toBe(false);
    expect(modal.findAll('.detail-note__section--outcome').length).toBe(1);
  });

  it('路径说明：问题背景与标题相同时不重复展示「为什么这样安排」', async () => {
    getPathDetail.mockResolvedValue({
      id: 'lp_test',
      title: '测试路径',
      summary: SUMMARY,
      description: RAW_DESCRIPTION,
      sceneSummary: { title: RAW_DESCRIPTION, problemBackground: RAW_DESCRIPTION },
      milestones: [],
    });
    const w = mount(V2LearningPathDetail, { global: { stubs: { teleport: true } } });
    await flushPromises();
    const modal = w.find('.detail-note');
    expect(modal.text()).toContain('你最初的问题');
    expect(modal.findAll('.detail-note__label').map((n) => n.text())).not.toContain('为什么这样安排');
    // 标题与背景同一段只出现一次（正文 / 标签各一处计数仍为 1 个正文节点）
    expect(modal.findAll('.detail-note__text').length).toBe(1);
  });

});
