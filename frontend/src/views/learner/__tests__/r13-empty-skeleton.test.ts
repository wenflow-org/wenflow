/**
 * R13：空态/加载骨架满宽 + 学习台空态「上次规划」恢复入口 + 示例/成就可点提示。
 * - 源码契约：三个 loading 容器不再用居中窄条；学习台骨架轨道与最终双栏一致；
 *   英雄卡 ::before 蓝竖条已移除；示例链有可见下划线；成就提示改为链接；
 *   路径页 0 条路径时不再挂 AI 声明。
 * - 组件行为：有 recentGoals 记录时 empty 态出现「上次规划」→ 该会话深链；
 *   已有路径（active）与无记录时不出现；成就提示渲染为指向 /user/achievements 的链接。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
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
const push = vi.hoisted(() => vi.fn());
const userState = vi.hoisted(() => ({
  user: { id: 'u-r13', name: '123' } as { id?: string; name?: string } | null,
}));

vi.mock('@/utils/api', () => ({ default: { get: getMock } }));
vi.mock('@/api/learning', () => ({
  learningAPI: { getStats, getPaths, getAdaptiveGuidance, retryPathEnrichment: vi.fn(), retryPathGeneration: vi.fn() },
}));
vi.mock('@/api/aiTeaching', () => ({
  aiTeachingAPI: { getRetentionProbesDue, answerRetentionProbe: vi.fn() },
}));
vi.mock('@/stores/user', () => ({ useUserStore: () => userState }));
vi.mock('vue-router', () => ({ useRouter: () => ({ push }) }));
vi.mock('../V2Nav.vue', () => ({ default: { template: '<nav class="stub-nav" />' } }));
vi.mock('../V2Footer.vue', () => ({ default: { template: '<footer class="stub-footer" />' } }));

import V2Dashboard from '../V2Dashboard.vue';

const RouterLinkStub = {
  props: ['to'],
  template: '<a v-bind="$attrs" :data-to="typeof to === \'string\' ? to : JSON.stringify(to)"><slot /></a>',
  inheritAttrs: false,
};

interface DashOptions {
  paths?: Array<Record<string, unknown>>;
  achievements?: Array<Record<string, unknown>>;
  sessions?: Array<Record<string, unknown>>;
}

async function mountDashboard(options: DashOptions = {}) {
  getStats.mockResolvedValue({});
  getPaths.mockResolvedValue(options.paths ?? []);
  getAdaptiveGuidance.mockResolvedValue(null);
  getRetentionProbesDue.mockResolvedValue([]);
  getMock.mockImplementation((url: string) => {
    if (String(url).includes('/users/me/sessions')) return Promise.resolve({ data: options.sessions ?? [] });
    if (String(url).includes('/ai-teaching/review/plan')) return Promise.resolve({ data: { items: [] } });
    if (String(url).includes('/ai-teaching/review/due')) return Promise.resolve({ data: { items: [] } });
    if (String(url).includes('/achievements/all')) return Promise.resolve({ data: options.achievements ?? [] });
    return Promise.resolve({ data: {} });
  });
  const w = mount(V2Dashboard, { global: { stubs: { RouterLink: RouterLinkStub } } });
  await flushPromises();
  return w;
}

function makePath() {
  return {
    id: 'lp-r13', title: 'R13 路径', status: 'active',
    generationLifecycle: { phase: 'ready', canStartLearning: true },
    milestones: [{ title: '阶段一', subtasks: [{ id: 'task-1', title: '任务一', status: 'todo', estimatedMinutes: 20 }] }],
  };
}

function seedRecentGoal(userId: string, id = 'gc_1797865666492_3kqnuzw') {
  localStorage.setItem(`wf_goal_recent:${userId}`, JSON.stringify([
    { id, preview: '帮我系统梳理行为经济学与认知偏差', at: Date.now() },
  ]));
}

describe('R13 骨架满宽与空态回访（源码契约）', () => {
  const dashboard = read('../V2Dashboard.vue');
  const paths = read('../V2LearningPaths.vue');
  const achievements = read('../V2Achievements.vue');
  const skeleton = read('../../../components/ui/SkeletonLoader.vue');

  it('SkeletonLoader 始终占满内容列，学习台三组骨架轨道与最终双栏一致', () => {
    const rootRule = skeleton.match(/\.skeleton-loader \{([^}]*)\}/)?.[1] ?? '';
    expect(rootRule).toContain('width: 100%');
    expect(rootRule).toContain('min-width: 0');
    expect(skeleton).toContain('grid-template-columns: 1.55fr minmax(340px, 1fr);');
    expect(skeleton).toContain('@media (max-width: 1023px)');
  });

  it('学习台 loading 容器不再居中收缩/留 64px 顶部空白，骨架全宽', () => {
    expect(dashboard).not.toMatch(/\.dash__loading\s*\{[^}]*justify-items/);
    expect(dashboard).not.toMatch(/\.dash__loading\s*\{[^}]*padding/);
    const rule = dashboard.match(/\.dash__loading \{([^}]*)\}/)?.[1] ?? '';
    expect(rule).toContain('display: grid');
    expect(rule).toContain('width: 100%');
    expect(dashboard).toContain('class="dash__loading"');
  });

  it('学习路径 loading 容器不再居中收缩，骨架首帧即占内容列；0 路径隐藏 AI 声明', () => {
    expect(paths).not.toMatch(/\.paths__loading\s*\{[^}]*justify-items/);
    expect(paths).not.toMatch(/\.paths__loading\s*\{[^}]*padding/);
    expect(paths).toContain('<div v-if="loading" class="paths__loading">');
    expect(paths).toMatch(/v-if="!loading && !loadError && cards\.length"[^>]*class="paths__ai-note"/);
  });

  it('成就 loading 复用最终 .grid 且内层 display:contents（已有满宽修复回归锁）', () => {
    expect(achievements).toContain('class="grid ach__loading"');
    expect(achievements).toContain('.ach__loading :deep(.skeleton-loader--cards) { display: contents; }');
    expect(achievements).not.toMatch(/\.ach__loading\s*\{[^}]*justify-items/);
  });

  it('英雄卡/行动卡左缘短竖条 ::before 已移除（不再被圆角裁出一截）', () => {
    expect(dashboard).not.toMatch(/^\.action::before\s*\{/m);
    expect(dashboard).not.toMatch(/^\.action--empty::before\s*\{/m);
    expect(dashboard).not.toMatch(/^\.action--alert::before\s*\{/m);
    const actionRule = dashboard.match(/^\.action \{([^}]*)\}/m)?.[1] ?? '';
    expect(actionRule).not.toContain('::before');
  });

  it('三个示例链已是明显可点的带边框芯片（R14 取代 R13 下划线文字链，可点提示不回退）', () => {
    const rule = dashboard.match(/\.example \{([^}]*)\}/)?.[1] ?? '';
    expect(rule).toContain('border: 1px solid');
    expect(rule).toContain('background: color-mix(');
    expect(rule).toContain('min-height: 40px');
    expect(rule).not.toMatch(/(^|[;\s])height\s*:/);
    expect(dashboard).toContain('class="action__examples-label"');
    expect(dashboard).toMatch(/\.example:hover \{[^}]*background:/);
  });

  it('成就提示是可点的 /user/achievements 链接，样式不增占位高度', () => {
    expect(dashboard).toContain('class="week__note week__note--achv week__note--link"');
    expect(dashboard).toContain('to="/user/achievements"');
    expect(dashboard).toMatch(/\.week__note--link:hover/);
  });
});

describe('R13 学习台空态「上次规划」恢复入口', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    userState.user = { id: 'u-r13', name: '123' };
    localStorage.clear();
    getMock.mockReset(); getStats.mockReset(); getPaths.mockReset(); getAdaptiveGuidance.mockReset(); getRetentionProbesDue.mockReset();
  });

  it('empty 态 + 有 recentGoals 记录 → 出现「上次规划」深链，指向该会话', async () => {
    seedRecentGoal('u-r13');
    const w = await mountDashboard({ paths: [] });
    const resume = w.find('.action__resume');
    expect(resume.exists()).toBe(true);
    expect(resume.text()).toContain('上次规划');
    expect(resume.text()).toContain('帮我系统梳理行为经济学与认知偏差');
    expect(resume.attributes('data-to')).toContain('gc_1797865666492_3kqnuzw');
    expect(resume.attributes('data-to')).toContain('V2GoalConversation');
  });

  it('无 recentGoals 记录时不到处挂恢复入口', async () => {
    const w = await mountDashboard({ paths: [] });
    expect(w.find('.action--empty').exists()).toBe(true);
    expect(w.find('.action__resume').exists()).toBe(false);
  });

  it('已有学习路径（active）时保持原行动卡，不被「上次规划」干扰', async () => {
    seedRecentGoal('u-r13');
    const w = await mountDashboard({ paths: [makePath()] });
    expect(w.find('.action--empty').exists()).toBe(false);
    expect(w.find('.action__resume').exists()).toBe(false);
    expect(w.find('.action__title').exists()).toBe(true);
  });

  it('成就「初学者 0/1」提示渲染为指向 /user/achievements 的链接', async () => {
    const w = await mountDashboard({
      paths: [],
      achievements: [{ id: 'first_task', name: '初学者', description: '完成 1 个任务', type: 'milestone', unlocked: false, progress: { current: 0, total: 1, percentage: 0 } }],
    });
    const note = w.find('.week__note--achv');
    expect(note.exists()).toBe(true);
    expect(note.element.tagName).toBe('A');
    expect(note.text()).toContain('成就「初学者」');
    expect(note.attributes('data-to')).toBe('/user/achievements');
  });
});
