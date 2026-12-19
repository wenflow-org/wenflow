/**
 * 切换路径不闪烁（2026-12-17 用户走查）：
 * - 路由挂载不再把整页从 opacity:0 淡入（去掉 .route-fade-in）；
 * - 详情预取缓存：hover/focus/pointerdown 与路由守卫共用同一请求，take 即删；
 * - 详情页 setup 消费预取时首帧即有内容、不进 loading；
 * - 路由守卫只在站内导航时预取，并带 1.2s 上限不阻塞。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';

const getPathDetail = vi.hoisted(() => vi.fn());

vi.mock('@/api/learning', () => ({
  learningAPI: {
    getPathDetail,
    getPathGenerationStatus: vi.fn(),
    listPathReplanSnapshots: vi.fn(async () => []),
  },
}));
vi.mock('@/api/aiTeaching', () => ({ aiTeachingAPI: {} }));
vi.mock('@/api/metrics', () => ({ metricsAPI: { getCurrentState: vi.fn(async () => null) } }));
vi.mock('vue-router', () => ({
  useRoute: () => ({ params: { id: 'lp_test' }, query: {} }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock('../V2Nav.vue', () => ({ default: { template: '<nav class="stub-nav" />' } }));
vi.mock('../V2Footer.vue', () => ({ default: { template: '<footer class="stub-footer" />' } }));

import V2LearningPathDetail from '../V2LearningPathDetail.vue';
import { clearPathDetailPrefetch, peekPrefetchedPathDetail, prefetchPathDetail, takePrefetchedPathDetail } from '../path-detail/pathDetailCache';

const here = dirname(fileURLToPath(import.meta.url));

function payload() {
  return {
    id: 'lp_test', title: '预取路径', name: '预取路径',
    summary: '预取路径的简介', description: '描述',
    firstDeliverable: '能独立排出一份班表',
    sceneSummary: { title: '为什么总排不好班', timeBudget: '每天 1 小时' },
    milestones: [{ id: 'm1', stageNumber: 1, title: '阶段一', description: '阶段一说明', status: 'in_progress', subtasks: [{ id: 't1', title: '任务一', description: '任务一说明', status: 'in_progress' }] }],
  };
}

let mounted: ReturnType<typeof mount> | null = null;
afterEach(() => { mounted?.unmount(); mounted = null; clearPathDetailPrefetch(); });
beforeEach(() => { getPathDetail.mockReset(); clearPathDetailPrefetch(); });

describe('切换路径不闪烁（2026-12-17）', () => {
  it('路由挂载不再给整页 opacity:0 → 1 的 route-fade-in 动画', () => {
    const app = readFileSync(resolve(here, '../../../App.vue'), 'utf8');
    expect(app).not.toContain('class="route-fade-in"');
    expect(app).not.toMatch(/\.route-fade-in\s*\{/);
    expect(app).not.toContain('@keyframes route-fade-in');
  });

  it('同一路径并发预取只发一次请求；take 取走即删，不复用给下一次', async () => {
    getPathDetail.mockResolvedValue(payload());
    const [a, b] = await Promise.all([prefetchPathDetail('lp_test'), prefetchPathDetail('lp_test')]);
    expect(getPathDetail).toHaveBeenCalledTimes(1);
    expect(a.id).toBe('lp_test');
    expect(b.id).toBe('lp_test');
    expect(peekPrefetchedPathDetail('lp_test')).toBeTruthy();
    expect(takePrefetchedPathDetail('lp_test')?.title).toBe('预取路径');
    expect(peekPrefetchedPathDetail('lp_test')).toBeNull();
    expect(takePrefetchedPathDetail('lp_test')).toBeNull();
  });

  it('详情 setup 消费预取路径：首帧即有 hero/stage，不出现整页 .detail__loading', async () => {
    getPathDetail.mockResolvedValue(payload());
    await prefetchPathDetail('lp_test');
    // onMounted 的静默刷新先挂起，断言首帧来自预取而不是 loading
    getPathDetail.mockReturnValueOnce(new Promise(() => {}));
    mounted = mount(V2LearningPathDetail, { global: { stubs: { teleport: true, 'router-link': true } } });
    expect(mounted.find('.detail__loading').exists()).toBe(false);
    expect(mounted.find('.hero h1').text()).toBe('预取路径');
    expect(mounted.find('.stage').exists()).toBe(true);
    await flushPromises();
  });

  it('没有预取时仍走原 loading 兜底（冷启动不白屏）', async () => {
    getPathDetail.mockReturnValue(new Promise(() => {}));
    mounted = mount(V2LearningPathDetail, { global: { stubs: { teleport: true, 'router-link': true } } });
    expect(mounted.find('.detail__loading').exists()).toBe(true);
    await flushPromises();
  });

  it('路由守卫只在站内切路径时预取（from.matched 非空），带 1.2s 上限并兜底放行', () => {
    const router = readFileSync(resolve(here, '../../../router/index.ts'), 'utf8');
    expect(router).toContain("from.matched.length > 0");
    expect(router).toContain("to.name === 'V2LearningPathDetail'");
    expect(router).toContain('waitForPathDetailPrefetch');
    const cache = readFileSync(resolve(here, '../path-detail/pathDetailCache.ts'), 'utf8');
    expect(cache).toContain('1200');
    expect(cache).toContain('maxWaitMs');
  });

  it('路径列表在悬停 / 聚焦 / pointerdown 时预热详情缓存', () => {
    const list = readFileSync(resolve(here, '../V2LearningPaths.vue'), 'utf8');
    expect(list).toContain('prefetchPathDetail');
    expect(list).toContain('@mouseenter="prefetchPathDetail(card.id)');
    expect(list).toContain('@focusin="prefetchPathDetail(card.id)');
    expect(list).toContain('@pointerdown="prefetchPathDetail(card.id)');
  });
});
