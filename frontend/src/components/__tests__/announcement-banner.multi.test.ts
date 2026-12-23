/**
 * R11-A（2026-12-21）：后台两条「生效中」公告在 C 端只能看到一条。
 * 根因是 AnnouncementBanner 只取 items 里第一条未 dismissed 的公告（必须关掉第一条才轮到
 * 第二条）；接口 /announcements/active 本身正常（limit 3）。修复：同一 sticky 容器内逐行
 * 列出全部未关闭的生效公告，逐条可关；--wf-anb-h 与各浮层的 `.anb` 底边量法取整叠高度。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { nextTick } from 'vue';

const api = vi.hoisted(() => ({ get: vi.fn() }));

vi.mock('@/utils/api', () => ({ default: api }));
vi.mock('@/stores/user', () => ({ useUserStore: () => ({ isLoggedIn: true }) }));
vi.mock('vue-router', () => ({ useRoute: () => ({ path: '/dashboard' }) }));
vi.mock('@/utils/zoom', () => ({ resolveVisualScale: () => 1 }));

import AnnouncementBanner from '../AnnouncementBanner.vue';

const ITEMS = [
  { id: 'ann-platform', title: '平台体验通知：欢迎参与体验反馈', body: '新版学习台已上线。', severity: 'info' },
  { id: 'ann-version', title: '版本更新：学习路径体验优化', body: '优化了路径生成与展示。', severity: 'warning' },
];

async function mountWithItems(items: unknown[] = ITEMS) {
  api.get.mockResolvedValue({ data: { data: { items } } });
  const w = mount(AnnouncementBanner, { attachTo: document.body });
  await flushPromises();
  await nextTick();
  return w;
}

describe('AnnouncementBanner · R11 多条生效公告同时可见', () => {
  beforeEach(() => {
    localStorage.clear();
    api.get.mockReset();
    document.documentElement.style.removeProperty('--wf-anb-h');
  });

  it('两条都生效时一次渲染两行，不必先关闭第一条', async () => {
    const w = await mountWithItems();
    // 外层仍是单个 sticky 容器（--wf-anb-h / syncPanelTop 的 .anb 底边量法量到整叠）
    expect(w.findAll('.anb')).toHaveLength(1);
    const rows = w.findAll('.anb__row');
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.find('.anb__title').text())).toEqual([
      '平台体验通知：欢迎参与体验反馈',
      '版本更新：学习路径体验优化',
    ]);
    expect(rows[0].classes()).toContain('anb__row--info');
    expect(rows[1].classes()).toContain('anb__row--warning');
    expect(localStorage.getItem('wenflow_announcement_dismissed')).toBeNull();
    w.unmount();
  });

  it('逐条关闭：关掉第一条后第二条仍在；全部关闭后横幅卸载', async () => {
    const w = await mountWithItems();
    await w.findAll('.anb__row')[0].find('.anb__close').trigger('click');
    await nextTick();
    const rows = w.findAll('.anb__row');
    expect(rows).toHaveLength(1);
    expect(rows[0].find('.anb__title').text()).toBe('版本更新：学习路径体验优化');
    expect(JSON.parse(localStorage.getItem('wenflow_announcement_dismissed') || '[]')).toEqual(['ann-platform']);

    await rows[0].find('.anb__close').trigger('click');
    await nextTick();
    expect(w.findAll('.anb__row')).toHaveLength(0);
    expect(w.find('.anb').exists()).toBe(false);
    expect(JSON.parse(localStorage.getItem('wenflow_announcement_dismissed') || '[]')).toEqual([
      'ann-platform',
      'ann-version',
    ]);
    w.unmount();
  });

  it('localStorage 已关闭过的一条只隐藏它自己，其余生效公告照常展示', async () => {
    localStorage.setItem('wenflow_announcement_dismissed', JSON.stringify(['ann-version']));
    const w = await mountWithItems();
    const rows = w.findAll('.anb__row');
    expect(rows).toHaveLength(1);
    expect(rows[0].find('.anb__title').text()).toBe('平台体验通知：欢迎参与体验反馈');
    w.unmount();
  });
});
