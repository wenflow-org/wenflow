/**
 * R14：/dashboard 空态三个示例目标必须是「一眼可点」的控件（取代 R13 的蓝色下划线文字链）。
 * - DOM：真实 vue-router 渲染原生 <a href="/goal-conversation?seed=...">（左键站内跳、中键不被劫持）；
 *   每条是「标题 + 圆形箭头」芯片，分组有「点一个示例试试」说明并带 aria 关联；3 条 starter 文案/顺序不变。
 * - CSS 源码契约：边框 + 浅蓝底 + 箭头，hover/focus 明显，40/44px 热区，文案可换行（不固定 height），
 *   用主题 token 自动适配 light/dark。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createMemoryHistory, createRouter } from 'vue-router';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(resolve(here, rel), 'utf8');

const getMock = vi.hoisted(() => vi.fn());
const getStats = vi.hoisted(() => vi.fn());
const getPaths = vi.hoisted(() => vi.fn());
const getAdaptiveGuidance = vi.hoisted(() => vi.fn());
const getRetentionProbesDue = vi.hoisted(() => vi.fn());
const userState = vi.hoisted(() => ({ user: { id: 'u-r14', name: '123' } as { id?: string; name?: string } | null }));

vi.mock('@/utils/api', () => ({ default: { get: getMock } }));
vi.mock('@/api/learning', () => ({
  learningAPI: { getStats, getPaths, getAdaptiveGuidance, retryPathEnrichment: vi.fn(), retryPathGeneration: vi.fn() }
}));
vi.mock('@/api/aiTeaching', () => ({
  aiTeachingAPI: { getRetentionProbesDue, answerRetentionProbe: vi.fn() }
}));
vi.mock('@/stores/user', () => ({ useUserStore: () => userState }));
vi.mock('../V2Nav.vue', () => ({ default: { template: '<nav class="stub-nav" />' } }));
vi.mock('../V2Footer.vue', () => ({ default: { template: '<footer class="stub-footer" />' } }));

import V2Dashboard from '../V2Dashboard.vue';
import { GOAL_STARTERS } from '../goal-conversation/useGoalScenes';

function makeRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/dashboard', name: 'V2Dashboard', component: { template: '<div />' } },
      { path: '/goal-conversation', name: 'V2GoalConversation', component: { template: '<div />' } },
      { path: '/:pathMatch(.*)*', component: { template: '<div />' } }
    ]
  });
}
let wrapper: VueWrapper | null = null;
let router: ReturnType<typeof makeRouter>;

async function mountDashboard(paths: Array<Record<string, unknown>> = []) {
  getStats.mockResolvedValue({});
  getPaths.mockResolvedValue(paths);
  getAdaptiveGuidance.mockResolvedValue(null);
  getRetentionProbesDue.mockResolvedValue([]);
  getMock.mockImplementation((url: string) => {
    if (String(url).includes('/users/me/sessions')) return Promise.resolve({ data: [] });
    if (String(url).includes('/ai-teaching/review/plan')) return Promise.resolve({ data: { items: [] } });
    if (String(url).includes('/ai-teaching/review/due')) return Promise.resolve({ data: { items: [] } });
    if (String(url).includes('/achievements/all')) return Promise.resolve({ data: [] });
    return Promise.resolve({ data: {} });
  });
  router = makeRouter();
  await router.push('/dashboard');
  await router.isReady();
  wrapper = mount(V2Dashboard, { global: { plugins: [router] } });
  await flushPromises();
  await nextTick();
  return wrapper;
}

beforeEach(() => {
  setActivePinia(createPinia());
  userState.user = { id: 'u-r14', name: '123' };
  localStorage.clear();
  getMock.mockReset(); getStats.mockReset(); getPaths.mockReset(); getAdaptiveGuidance.mockReset(); getRetentionProbesDue.mockReset();
});

afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
  document.body.innerHTML = '';
  localStorage.clear();
});

describe('R14 /dashboard 空态示例目标：仍是带 seed 的原生链接', () => {
  it('三个示例仍是原生 <a>，href 指向 /goal-conversation?seed= 且 seed/text 与 GOAL_STARTERS 同源', async () => {
    const w = await mountDashboard();
    const links = w.findAll('.action__examples a.example');
    expect(links).toHaveLength(3);
    expect(links.map((l) => l.find('.example__text').text())).toEqual(GOAL_STARTERS.map((s) => s.text));
    links.forEach((link, i) => {
      expect(link.element.tagName).toBe('A');
      expect(link.attributes('target')).toBeUndefined();
      const url = new URL(link.attributes('href') ?? '', 'http://localhost');
      expect(url.pathname).toBe('/goal-conversation');
      expect(url.searchParams.get('seed')).toBe(GOAL_STARTERS[i].seed);
      expect(link.find('.example__go svg').exists()).toBe(true);
      expect(link.find('.example__go').attributes('aria-hidden')).toBe('true');
    });
  });

  it('左键走站内路由并带 seed；中键不被 RouterLink 拦截（留给浏览器按原生 href 开新页）', async () => {
    const w = await mountDashboard();
    const links = w.findAll('.action__examples a.example');
    const before = router.currentRoute.value.fullPath;
    let preventedByRouter: boolean | null = null;
    const observe = (e: MouseEvent) => { preventedByRouter = e.defaultPrevented; e.preventDefault(); };
    const middleLink = links[1].element as HTMLAnchorElement;
    middleLink.addEventListener('click', observe);
    middleLink.dispatchEvent(new MouseEvent('click', { button: 1, bubbles: true, cancelable: true }));
    middleLink.removeEventListener('click', observe);
    await flushPromises(); await nextTick();
    expect(preventedByRouter).toBe(false);
    expect(router.currentRoute.value.fullPath).toBe(before);
    await links[0].trigger('click');
    await flushPromises(); await nextTick();
    expect(router.currentRoute.value.path).toBe('/goal-conversation');
    expect(router.currentRoute.value.query.seed).toBe(GOAL_STARTERS[0].seed);
  });

  it('示例分组有「点一个示例试试」说明与 aria-labelledby；每条芯片 = 标题 + 圆形箭头', async () => {
    const w = await mountDashboard();
    const group = w.find('.action__examples');
    expect(group.attributes('role')).toBe('group');
    expect(group.attributes('aria-labelledby')).toBe('dash-examples-label');
    const label = w.find('#dash-examples-label');
    expect(label.exists()).toBe(true);
    expect(label.text()).toContain('点一个示例试试');
    const links = w.findAll('.action__examples .example');
    expect(links).toHaveLength(3);
    for (const link of links) {
      expect(link.find('.example__text').text().length).toBeGreaterThan(0);
      expect(link.find('.example__go svg').exists()).toBe(true);
    }
  });

  it('已有学习路径（active）时不渲染空态示例分组', async () => {
    const w = await mountDashboard([{
      id: 'lp-r14', title: 'R14 路径', status: 'active',
      generationLifecycle: { phase: 'ready', canStartLearning: true },
      milestones: [{ title: '阶段一', subtasks: [{ id: 'task-1', title: '任务一', status: 'todo', estimatedMinutes: 20 }] }],
    }]);
    expect(w.find('.action--empty').exists()).toBe(false);
    expect(w.find('.action__examples').exists()).toBe(false);
  });
});

describe('R14 /dashboard 示例芯片：CSS 可点性 / 热区 / 换行 / 主题契约', () => {
  const dashboard = read('../V2Dashboard.vue');
  const rule = dashboard.match(/^\.example \{([^}]*)\}/m)?.[1] ?? '';
  const labelRule = dashboard.match(/^\.action__examples-label \{([^}]*)\}/m)?.[1] ?? '';
  const listRule = dashboard.match(/^\.action__examples-list \{([^}]*)\}/m)?.[1] ?? '';
  const textRule = dashboard.match(/^\.example__text \{([^}]*)\}/m)?.[1] ?? '';
  const goRule = dashboard.match(/^\.example__go \{([^}]*)\}/m)?.[1] ?? '';

  it('模板：分组说明 + 标题文本 + 箭头，仍由 seed 生成 to（不新增 JS 假按钮）', () => {
    expect(dashboard).toContain('role="group" aria-labelledby="dash-examples-label"');
    expect(dashboard).toContain('id="dash-examples-label" class="action__examples-label"');
    expect(dashboard).toContain('点一个示例试试');
    expect(dashboard).toContain('class="example__text"');
    expect(dashboard).toContain('class="example__go" aria-hidden="true"');
    expect(dashboard).toMatch(/import \{[^}]*ArrowRight[^}]*\} from 'lucide-vue-next'/);
    expect(dashboard).toContain(":to=\"{ path: '/goal-conversation', query: { seed: e.seed } }\" class=\"example\"");
  });

  it('芯片本体：1px 边框 + 浅蓝底 + 圆角 + 箭头圆底，不再是透明无边的下划线文字', () => {
    expect(rule).toContain('border: 1px solid');
    expect(rule).toContain('border-radius: var(--wf-radius-md)');
    expect(rule).toMatch(/background:\s*color-mix\(in srgb, var\(--blue\) \d+%, var\(--surface\)\)/);
    expect(rule).toMatch(/text-decoration:\s*none/);
    expect(rule).not.toContain('background: transparent');
    expect(rule).not.toContain('border: 0');
    expect(goRule).toContain('border-radius: 50%');
    expect(goRule).toMatch(/background:\s*color-mix\(in srgb, var\(--blue\) \d+%, transparent\)/);
    // 用主题 token + color-mix 自动适配 light/dark（不写死浅色十六进制）
    expect(rule).toContain('var(--blue-deep)');
    expect(rule).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(goRule).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(labelRule).toContain('var(--muted)');
  });

  it('热区在 36–44px 档：默认 min-height 40、≤560 一列 44；不固定 height，长文案可换行撑高', () => {
    const minHeight = Number(rule.match(/min-height:\s*(\d+)px/)?.[1]);
    expect(minHeight).toBeGreaterThanOrEqual(36);
    expect(minHeight).toBeLessThanOrEqual(44);
    expect(rule).not.toMatch(/(^|[;\s])height\s*:/);
    expect(rule).toContain('max-width: 100%');
    expect(rule).toContain('min-width: 0');
    expect(rule).toMatch(/display:\s*inline-flex/);
    expect(rule).toContain('justify-content: space-between');
    expect(textRule).toContain('min-width: 0');
    expect(textRule).toContain('overflow-wrap: anywhere');
    expect(listRule).toContain('flex-wrap: wrap');
    const mobile = dashboard.match(/@media \(max-width: 560px\) \{([^\n]*)\}/m)?.[1] ?? '';
    expect(mobile).toContain('.action__examples-list { display: grid; grid-template-columns: minmax(0, 1fr); }');
    expect(mobile).toContain('.example { min-height: 44px; }');
  });

  it('hover / focus-visible 都有明显变化（边框 + 底色 + 箭头反色 + 焦点环）', () => {
    const hover = dashboard.match(/^\.example:hover \{([^}]*)\}/m)?.[1] ?? '';
    expect(hover).toContain('border-color:');
    expect(hover).toContain('background:');
    expect(hover).toContain('box-shadow: var(--wf-shadow-raised)');
    const hoverGo = dashboard.match(/^\.example:hover \.example__go \{([^}]*)\}/m)?.[1] ?? '';
    expect(hoverGo).toContain('background: var(--blue)');
    expect(hoverGo).toContain('color: var(--text-on-primary)');
    expect(hoverGo).toContain('transform: translateX(2px)');
    const focus = dashboard.match(/^\.example:focus-visible \{([^}]*)\}/m)?.[1] ?? '';
    expect(focus).toMatch(/outline:\s*2px solid var\(--blue\)/);
    expect(focus).toContain('outline-offset: 2px');
    expect(focus).toContain('border-color:');
    expect(focus).toContain('background:');
  });
});
