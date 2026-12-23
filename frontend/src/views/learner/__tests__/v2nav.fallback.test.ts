/**
 * V2Nav（P3-1：用户信息未加载时的兜底名）回归测试：
 * 兜底名必须为通用「学习者」（曾为「同学」），有用户信息时显示真实用户名。
 * 2026-09-30 壳改版：顶栏收成头像-only（原型同款），用户名移进头像菜单头 —— 先开菜单再断言。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import V2Nav from '../V2Nav.vue';

vi.mock('vue-router', () => ({
  useRoute: () => ({ path: '/dashboard', name: 'V2Dashboard' }),
  useRouter: () => ({ push: vi.fn() })
}));

const userMock = vi.hoisted(() => ({
  user: null as { id: string; name: string } | null,
  logout: vi.fn()
}));

vi.mock('@/stores/user', () => ({
  useUserStore: () => userMock
}));

vi.mock('@/utils/toast', () => ({
  toast: { success: vi.fn() }
}));

async function mountNav() {
  const w = mount(V2Nav);
  await flushPromises();
  // 用户名住在头像菜单头里：点开菜单才能断言
  await w.find('.v2nav__avatar').trigger('click');
  return w;
}

describe('V2Nav 用户兜底名（P3-1）', () => {
  beforeEach(() => {
    userMock.user = null;
  });

  it('用户信息未加载：兜底为通用「学习者」（非「同学」）', async () => {
    const w = await mountNav();
    const name = w.find('.v2nav__name');
    expect(name.text()).toBe('学习者');
    expect(w.text()).not.toContain('同学');
  });

  it('用户信息未加载：头像字母取兜底名首字', async () => {
    const w = mount(V2Nav);
    await flushPromises();
    expect(w.find('.v2nav__avatar i').text()).toBe('学');
  });

  it('有用户信息：显示真实用户名', async () => {
    userMock.user = { id: 'u1', name: '小明' };
    const w = await mountNav();
    expect(w.find('.v2nav__name').text()).toBe('小明');
  });

  it('长用户名在下拉里显示全名，不再被截成 wf_test_202…（菜单放宽 + 允许换行）', async () => {
    const longName = 'wf_test_20261220_long_account_name';
    userMock.user = { id: 'u1', name: longName };
    const w = await mountNav();
    expect(w.find('.v2nav__name').text()).toBe(longName);
    const src = readFileSync(resolve(process.cwd(), 'src/views/learner/V2Nav.vue'), 'utf8');
    const nameRule = src.slice(src.indexOf('.v2nav__name {'), src.indexOf('}', src.indexOf('.v2nav__name {')));
    expect(nameRule).toContain('white-space: normal');
    expect(nameRule).toContain('overflow-wrap: anywhere');
    expect(nameRule).not.toContain('text-overflow: ellipsis');
    const menuRule = src.slice(src.indexOf('.v2nav__menu {'), src.indexOf('}', src.indexOf('.v2nav__menu {')));
    expect(menuRule).toContain('width: max-content');
    expect(menuRule).toContain('max-width: min(calc(320px * var(--mk-fs-scale)), calc(100vw - 24px))');
  });

  it('资料库常驻顶栏与底部 dock，头像菜单不再重复放一份', async () => {
    const w = await mountNav();
    expect(w.find('.v2nav-topnav').text()).toContain('资料库');
    expect(w.findAll('.v2nav__dock-item').length).toBe(6);
    expect(w.find('.v2nav__dock').text()).toContain('资料库');
    // 2026-12-21 用户截图：顶栏已有资料库，头像菜单里再放一条是重复入口 → 撤掉旧捷径
    expect(w.find('.v2nav__menu').text()).not.toContain('资料库');
  });

  it('资料库与其余 5 项同源同序：顶栏与 dock 都从 items 渲染，链接可直接点到 /library', async () => {
    const w = await mountNav();
    const expected = ['学习台', '目标规划', '学习路径', '知识图谱', '学习状态', '资料库'];
    const top = w.findAll('.v2nav-topnav__link');
    const dock = w.findAll('.v2nav__dock-item');
    expect(top.map((n) => n.text())).toEqual(expected);
    expect(dock.map((n) => n.text())).toEqual(expected);
    expect(top.map((n) => n.attributes('to'))).toEqual(['/dashboard', '/goal-conversation', '/learning-paths', '/knowledge-map', '/learning-state', '/library']);
    expect(dock.map((n) => n.attributes('to'))).toEqual(['/dashboard', '/goal-conversation', '/learning-paths', '/knowledge-map', '/learning-state', '/library']);
    // 任何 width 都不允许再用「少一项」的旧配置：6 列 dock 与 6 个顶栏项严格同数
    expect(top.length).toBe(dock.length);
  });
});
