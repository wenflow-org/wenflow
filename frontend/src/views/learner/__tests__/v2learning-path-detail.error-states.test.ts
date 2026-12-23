/**
 * EDGE-02：路径详情 404 不是“重试就会好”的瞬时失败。
 * 404 → “这条学习路径不存在或已删除” + 主出口“返回路径列表”，不出现“重试”；
 * 非 404 → 保留原“路径详情加载失败。重试”并可重试恢复。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RouterLinkStub, flushPromises, mount } from '@vue/test-utils';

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
  title: '恢复成功的路径',
  name: '恢复成功的路径',
  description: '测试路径',
  status: 'active',
  generationLifecycle: { phase: 'ready' },
  milestones: [
    {
      id: 'm1',
      stageNumber: 1,
      title: '阶段一',
      status: 'active',
      subtasks: [{ id: 't1', title: '任务一', status: 'active', estimatedMinutes: 30, order: 0 }],
    },
  ],
  firstDeliverable: '一个可验收的交付物',
  sceneSummary: {
    title: '测试场景',
    problemBackground: '测试背景',
    firstDeliverable: '一个可验收的交付物',
    targetState: '能独立完成',
    timeBudget: '每天 30 分钟',
  },
};

function errorWithStatus(status: number, message: string) {
  // api 拦截器会同时给 status 与 response.status；保留 response 让 retryOnceOnTransient 正确判为非瞬时。
  return { status, response: { status }, message };
}

function mountPage() {
  return mount(V2LearningPathDetail, {
    global: {
      stubs: { RouterLink: RouterLinkStub, teleport: true },
    },
  });
}

describe('路径详情 404 / 非 404 错误态', () => {
  beforeEach(() => {
    getPathDetail.mockReset();
    listPathReplanSnapshots.mockClear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('404：显示不存在文案与主出口“返回路径列表”，不给“重试”', async () => {
    getPathDetail.mockRejectedValueOnce(errorWithStatus(404, '学习路径不存在'));
    const w = mountPage();
    await flushPromises();

    expect(getPathDetail).toHaveBeenCalledTimes(1);
    const errorbar = w.find('.errorbar');
    expect(errorbar.exists()).toBe(true);
    expect(errorbar.text()).toContain('这条学习路径不存在或已删除');
    expect(errorbar.find('button').exists()).toBe(false);
    expect(w.text()).not.toContain('路径详情加载失败');
    const back = w.findAllComponents(RouterLinkStub).find((link) => link.text() === '返回路径列表');
    expect(back, '404 缺少主出口“返回路径列表”').toBeTruthy();
    expect(back!.props('to')).toBe('/learning-paths');
    w.unmount();
  });

  it('非 404：保留“加载失败 + 重试”，点重试可以恢复', async () => {
    getPathDetail
      .mockRejectedValueOnce(errorWithStatus(422, '暂时读不到'))
      .mockResolvedValueOnce(payload);
    const w = mountPage();
    await flushPromises();

    expect(getPathDetail).toHaveBeenCalledTimes(1);
    expect(w.find('.errorbar').text()).toContain('路径详情加载失败');
    const retry = w.find('.errorbar__retry');
    expect(retry.exists()).toBe(true);
    expect(retry.text()).toBe('重试');

    await retry.trigger('click');
    await flushPromises();
    expect(getPathDetail).toHaveBeenCalledTimes(2);
    expect(w.find('.errorbar').exists()).toBe(false);
    expect(w.text()).toContain('恢复成功的路径');
    w.unmount();
  });
});
