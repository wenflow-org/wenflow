/**
 * 路径详情已完成态（2026-11-11 用户侧走查 #5 / #6）
 *
 * ① 「全部任务已完成」原来渲染成 .btn-ghost 的禁用 span——状态被画成控件（原则 5）。
 *    现在是状态说明 + 「查看学习记录 ›」文字链；「调整路径」保留为次按钮。
 * ② 右侧「设计意图」收起时只有标题与箭头，像空卡：补一行实际内容摘要，展开后不复述。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';

const getPathDetail = vi.hoisted(() => vi.fn());
const listPathReplanSnapshots = vi.hoisted(() => vi.fn(async () => []));

vi.mock('@/api/learning', () => ({
  learningAPI: {
    getPathDetail,
    getPathGenerationStatus: vi.fn(),
    listPathReplanSnapshots,
    applyStructuralEdit: vi.fn(),
  },
}));
vi.mock('@/api/aiTeaching', () => ({ aiTeachingAPI: {} }));
vi.mock('@/api/metrics', () => ({ metricsAPI: { getCurrentState: vi.fn(async () => null) } }));
vi.mock('@/utils/toast', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock('@/views/admin/useConfirm', () => ({ askConfirm: vi.fn(async () => true) }));
vi.mock('vue-router', () => ({
  useRoute: () => ({ params: { id: 'lp_test' }, query: {} }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock('../V2Nav.vue', () => ({ default: { template: '<nav />' } }));
vi.mock('../V2Footer.vue', () => ({ default: { template: '<footer />' } }));

import V2LearningPathDetail from '../V2LearningPathDetail.vue';

const payload = {
  id: 'lp_test',
  title: '测试路径',
  name: '测试路径',
  description: '描述',
  status: 'completed',
  generationLifecycle: { phase: 'ready' },
  milestones: [
    {
      id: 'm1',
      stageNumber: 1,
      title: '阶段一',
      status: 'active',
      subtasks: [
        { id: 't1', title: '已完成的任务', status: 'completed', estimatedMinutes: 30, order: 0 },
      ],
    },
  ],
  firstDeliverable: '能独立排出一个不炸班的班表',
  sceneSummary: {
    title: '把客流排班这件事拆开',
    problemBackground: '周末客流峰值靠拍脑袋，排班总是前松后紧。',
    firstDeliverable: '一份下周排班表',
    targetState: '能独立排班',
    timeBudget: '每天 1 小时',
  },
};

let mounted: ReturnType<typeof mount> | null = null;

async function mountDetail() {
  getPathDetail.mockResolvedValue(payload);
  mounted = mount(V2LearningPathDetail, {
    global: { stubs: { RouterLink: { template: '<a><slot /></a>' }, teleport: true } },
  });
  await flushPromises();
  return mounted;
}

describe('路径详情 · 已完成态不是禁用按钮（走查 #5）', () => {
  afterEach(() => {
    mounted?.unmount();
    mounted = null;
  });

  beforeEach(() => {
    getPathDetail.mockReset();
    listPathReplanSnapshots.mockClear();
  });

  it('状态说明 + 学习记录链，不再有「全部任务已完成」的 btn-ghost', async () => {
    const w = await mountDetail();
    expect(w.find('.hero__done').text()).toContain('1 个任务已全部完成');
    expect(w.find('.hero__done-link').text()).toContain('查看学习记录');
    expect(w.find('.hero__actions span.btn-ghost').exists()).toBe(false);
    const ghostTexts = w.findAll('.hero__actions .btn-ghost').map((el) => el.text());
    expect(ghostTexts).not.toContain('全部任务已完成');
  });

  it('「调整路径」仍是次按钮（已完成路径上用于续写/重排，不是主行动）', async () => {
    const w = await mountDetail();
    const adjust = w.findAll('.hero__actions .btn-ghost').find((el) => el.text().includes('调整路径'));
    expect(adjust, '调整路径入口被一并删掉了').toBeTruthy();
  });
});

describe('路径详情 · 路径说明弹层直接呈现内容（2026-12-17 走查）', () => {
  afterEach(() => {
    mounted?.unmount();
    mounted = null;
  });

  beforeEach(() => {
    getPathDetail.mockReset();
    listPathReplanSnapshots.mockClear();
  });

  it('弹层内容直接平铺：交付物 / 问题背景 / 时间投入可见，不再有折叠预览或空态占位', async () => {
    const w = await mountDetail();
    const modal = w.find('.detail-note');
    expect(modal.exists()).toBe(true);
    // 旧的「设计意图」折叠头 + 单行预览占位不再存在
    expect(modal.find('.sidecard__head').exists()).toBe(false);
    expect(modal.find('.sidecard__preview').exists()).toBe(false);
    expect(modal.find('.sidecard__body').exists()).toBe(false);
    // 真正的信息全部直接展示
    expect(modal.find('.detail-note__outcome').text()).toContain('能独立排出一个不炸班的班表');
    expect(modal.find('.detail-note__text--lead').text()).toBe('把客流排班这件事拆开');
    const bg = modal.findAll('.detail-note__section').find((n) => n.text().includes('为什么这样安排'))!;
    expect(bg.text()).toContain('周末客流峰值靠拍脑袋');
    expect(modal.find('.detail-note__meta').text()).toContain('时间投入');
    expect(modal.find('.detail-note__meta').text()).toContain('每天 1 小时');
    // 没调整过：不出现「调整历史」空壳，也不出现「还没有调整过 / 初始创建于」占位说明
    expect(modal.text()).not.toContain('调整历史');
    expect(modal.text()).not.toContain('还没有调整过');
    expect(modal.text()).not.toContain('初始创建于');
  });
});
