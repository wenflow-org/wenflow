/**
 * 公告横幅标题契约（2026-12-01）：标题与通知共用 50 字上限，
 * 横幅里单行省略，但完整标题必须仍在 DOM 与 title 属性里。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';

const api = vi.hoisted(() => ({ get: vi.fn() }));

vi.mock('@/utils/api', () => ({ default: api }));
vi.mock('@/stores/user', () => ({ useUserStore: () => ({ isLoggedIn: true }) }));
vi.mock('vue-router', () => ({ useRoute: () => ({ path: '/dashboard' }) }));
vi.mock('@/utils/zoom', () => ({ resolveVisualScale: () => 1 }));

import AnnouncementBanner from '../AnnouncementBanner.vue';

const TITLE_50 = '这是一条用于验证公告标题长度契约的公告标题'.padEnd(50, '长');

describe('AnnouncementBanner 标题长度契约', () => {
  beforeEach(() => {
    localStorage.clear();
    api.get.mockReset();
    api.get.mockResolvedValue({
      data: { data: { items: [{ id: 'a1', title: TITLE_50, body: '公告正文', severity: 'info' }] } }
    });
  });

  it('标题挂 .notice-title 单行省略，完整 50 字仍在文本与 title 中', async () => {
    const w = mount(AnnouncementBanner);
    await flushPromises();

    const title = w.find('.anb__title');
    expect(title.exists()).toBe(true);
    expect(title.classes()).toContain('notice-title');
    expect(title.attributes('title')).toBe(TITLE_50);
    expect(title.text()).toBe(TITLE_50);
    w.unmount();
  });
});
