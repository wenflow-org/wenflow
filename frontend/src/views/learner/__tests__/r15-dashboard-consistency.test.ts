/**
 * R15 /dashboard 生成中与阶段 1 就绪文案一致性回归：
 * 1) 左右两卡不再打架：生成中右卡必须说「路径还在生成」，不能再说「随时可以切入」；
 *    active 可学态才给「随时可以开始」的承诺。
 * 2) 「路径总进度 0%」不折行：CSS 契约（读数 span 定宽 nowrap、说明 span 收缩）+ DOM 类名。
 * 3) 同屏单位词统一为「任务」：阶段计数 / 今日进度 / 周节奏提示不再混用「节课 / 小节」。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';

const getMock = vi.hoisted(() => vi.fn());
const getStats = vi.hoisted(() => vi.fn());
const getPaths = vi.hoisted(() => vi.fn());
const getAdaptiveGuidance = vi.hoisted(() => vi.fn());
const getRetentionProbesDue = vi.hoisted(() => vi.fn());
const push = vi.hoisted(() => vi.fn());
const userState = vi.hoisted(() => ({ user: { id: 'u-r15', name: '123' } as { id?: string; name?: string } | null }));

vi.mock('@/utils/api', () => ({ default: { get: getMock } }));
vi.mock('@/api/learning', () => ({
  learningAPI: {
    getStats, getPaths, getAdaptiveGuidance,
    retryPathEnrichment: vi.fn(),
    retryPathGeneration: vi.fn(),
  },
}));
vi.mock('@/api/aiTeaching', () => ({
  aiTeachingAPI: { getRetentionProbesDue, answerRetentionProbe: vi.fn() },
}));
vi.mock('@/stores/user', () => ({ useUserStore: () => userState }));
vi.mock('vue-router', () => ({ useRouter: () => ({ push }) }));
vi.mock('../V2Nav.vue', () => ({ default: { template: '<nav class="stub-nav" />' } }));
vi.mock('../V2Footer.vue', () => ({ default: { template: '<footer class="stub-footer" />' } }));

import V2Dashboard from '../V2Dashboard.vue';

const HERE = dirname(fileURLToPath(import.meta.url));
const DASHBOARD_SFC = readFileSync(resolve(HERE, '..', 'V2Dashboard.vue'), 'utf8');

function makeReadyPath(overrides: Record<string, unknown> = {}) {
  return {
    id: 'lp-r15-ready',
    title: '概率论与数理统计：从随机事件到参数估计',
    status: 'active',
    updatedAt: '2026-12-22T00:00:00.000Z',
    generationLifecycle: { phase: 'stage_design', status: 'processing', canStartLearning: true, completedStages: 1, totalStages: 2, design: { active: true } },
    milestones: [
      {
        title: '阶段 1：随机事件与概率空间',
        goal: '能用自己的话说清样本空间、事件与概率三条公理的关系。',
        subtasks: [
          { id: 'task-1', title: '第 1 节：样本空间与事件关系', status: 'todo', estimatedMinutes: 20 },
          { id: 'task-2', title: '第 2 节：概率公理与加法公式', status: 'todo', estimatedMinutes: 20 },
          { id: 'task-3', title: '第 3 节：条件概率与独立性', status: 'todo', estimatedMinutes: 20 },
        ],
      },
      { title: '阶段 2：随机变量与常见分布', goal: '识别常见分布各自的适用条件。', subtasks: [] },
    ],
    ...overrides,
  };
}

function makeGeneratingPath() {
  return {
    id: 'lp-r15-generating',
    title: '概率论与数理统计：从随机事件到参数估计',
    status: 'generating',
    updatedAt: '2026-12-22T00:00:00.000Z',
    generationLifecycle: { phase: 'core', status: 'processing', canStartLearning: false, completedStages: 0, totalStages: 2 },
    milestones: [
      { title: '阶段 1：随机事件与概率空间', goal: '能用自己的话说清样本空间、事件与概率三条公理的关系，并对给定时段判断概率计算是否成立。', subtasks: [] },
      { title: '阶段 2：随机变量与常见分布', goal: '能识别常见分布各自的适用条件。', subtasks: [] },
    ],
  };
}

interface MountOptions { paths: Array<Record<string, unknown>>; sessions?: Array<Record<string, unknown>>; guidance?: Record<string, unknown> | null; }

async function mountDashboard(options: MountOptions) {
  getStats.mockResolvedValue({});
  getPaths.mockResolvedValue(options.paths);
  getAdaptiveGuidance.mockResolvedValue(options.guidance ?? null);
  getRetentionProbesDue.mockResolvedValue([]);
  getMock.mockImplementation((url: string) => {
    const u = String(url);
    if (u.includes('/users/me/sessions')) return Promise.resolve({ data: options.sessions ?? [] });
    if (u.includes('/achievements/all')) return Promise.resolve({ data: [] });
    if (u.includes('/ai-teaching/review/')) return Promise.resolve({ data: { items: [] } });
    return Promise.resolve({ data: {} });
  });
  const w = mount(V2Dashboard, { global: { stubs: { RouterLink: { template: '<a><slot /></a>' } } } });
  await flushPromises();
  return w;
}

beforeEach(() => {
  setActivePinia(createPinia());
  userState.user = { id: 'u-r15', name: '123' };
  localStorage.clear();
  getMock.mockReset(); getStats.mockReset(); getPaths.mockReset(); getAdaptiveGuidance.mockReset(); getRetentionProbesDue.mockReset(); push.mockReset();
});

describe('R15 /dashboard 生成中两卡不再打架', () => {
  it('生成中 + 尚无学习记录：左卡「正在生成…」，右卡明确路径还在生成、不给「随时可以切入」承诺', async () => {
    const w = await mountDashboard({ paths: [makeGeneratingPath()], sessions: [] });
    expect(w.find('.action--gen').exists()).toBe(true);
    expect(w.find('.action--gen').text()).toContain('正在生成…');
    const weekNote = w.find('.week__note').text();
    expect(weekNote).toContain('路径还在生成');
    expect(weekNote).toContain('生成完成后才能开始');
    expect(weekNote).not.toContain('随时可以');
    expect(weekNote).not.toContain('还没开始学习');
  });

  it('active 可学态才给「随时可以开始」；生成中不再出现该句', async () => {
    const ready = await mountDashboard({ paths: [makeReadyPath()], sessions: [] });
    expect(ready.find('.week__note').text()).toBe('还没开始学习，随时可以从第一个任务切入');
    ready.unmount();
    const gen = await mountDashboard({ paths: [makeGeneratingPath()], sessions: [] });
    expect(gen.text()).not.toContain('随时可以');
  });

  it('失败态右卡同样不承诺「随时可以」', async () => {
    const failed = makeGeneratingPath();
    failed.generationLifecycle = { phase: 'core', status: 'failed', canStartLearning: false, completedStages: 0, totalStages: 2 };
    failed.status = 'failed';
    const w = await mountDashboard({ paths: [failed], sessions: [] });
    expect(w.find('.action--alert').exists()).toBe(true);
    const weekNote = w.find('.week__note').text();
    expect(weekNote).toContain('路径尚未就绪');
    expect(weekNote).not.toContain('随时可以');
  });
});

describe('R15 /dashboard 「路径总进度 0%」单行 CSS 契约', () => {
  const rule = (selector: string) => {
    const start = DASHBOARD_SFC.indexOf(selector + ' {');
    return start >= 0 ? DASHBOARD_SFC.slice(start, DASHBOARD_SFC.indexOf('}', start) + 1) : '';
  };

  it('生成中路径卡：进度读数 span 定宽不换行，阶段说明 span 收缩负责换行', async () => {
    const w = await mountDashboard({ paths: [makeGeneratingPath()], sessions: [] });
    const pct = w.find('.path__nums-pct');
    expect(pct.exists()).toBe(true);
    expect(pct.text()).toBe('路径总进度 0%');
    expect(w.find('.path__nums-note').exists()).toBe(true);
    expect(w.find('.path__nums-note').text()).toContain('本阶段');
    const pctRule = rule('.path__nums-pct');
    expect(pctRule).toContain('white-space: nowrap');
    expect(pctRule).toContain('flex: 0 0 auto');
    const noteRule = rule('.path__nums-note');
    expect(noteRule).toContain('min-width: 0');
    expect(noteRule).not.toContain('white-space: nowrap');
  });

  it('行动卡底栏的「路径总进度」也定宽不折行', async () => {
    const w = await mountDashboard({ paths: [makeReadyPath()], sessions: [] });
    const pct = w.find('.action__path-pct');
    expect(pct.exists()).toBe(true);
    expect(pct.text()).toMatch(/^路径总进度 \d+%$/);
    const ruleText = rule('.action__path-pct');
    expect(ruleText).toContain('white-space: nowrap');
    expect(ruleText).toContain('flex: 0 0 auto');
  });
});

describe('R15 /dashboard 同屏单位词统一为「任务」', () => {
  it('阶段 1 就绪 + 尚无学习记录：阶段计数 / 今日进度 / 周节奏提示三种位置都只用「任务」', async () => {
    const w = await mountDashboard({ paths: [makeReadyPath()], sessions: [] });
    expect(w.find('.action__tag').text()).toBe('阶段 1 / 2 · 本阶段 3 个任务');
    expect(w.find('.action__today').text()).toContain('今日已学 0 分钟 · 这个任务还没开始');
    expect(w.find('.week__note').text()).toBe('还没开始学习，随时可以从第一个任务切入');
    const screenText = w.find('.dash__left').text() + ' ' + w.find('.week').text();
    expect(screenText).not.toContain('小节');
    expect(screenText).not.toContain('节课');
    expect(screenText).toContain('任务');
  });

  it('前置缺口建议与「今日任务」状态签也用「任务」口径', async () => {
    const w = await mountDashboard({
      paths: [makeReadyPath()],
      sessions: [],
      guidance: { summary: { path: { recommendedAction: 'review-prerequisites' } } },
    });
    expect(w.find('.action__reason').text()).toContain('这个任务先补基础再推进');
    expect(w.find('.action__reason').text()).not.toContain('这节课');
    expect(w.find('.action__today-state').text()).toBe('今日任务 · 未开始');
  });
});

describe('R15 /dashboard 生成中路径标题使用目标主题（与列表/详情同源）', () => {
  it('生成中 title 仍是占位「个性化学习路径」：眉标与右栏路径卡都显示 goalTitle 目标主题', async () => {
    const p = makeGeneratingPath();
    Object.assign(p, {
      title: '个性化学习路径',
      name: '个性化学习路径',
      goalTitle: '概率论与数理统计：从随机事件到参数估计',
      description: '我想系统学习概率论与数理统计，并能独立完成参数估计。',
    });
    const w = await mountDashboard({ paths: [p], sessions: [] });
    expect(w.find('.action--gen .action__from').text()).toBe('来自路径「概率论与数理统计：从随机事件到参数估计」');
    expect(w.find('.path__title strong').text()).toBe('概率论与数理统计：从随机事件到参数估计');
    expect(w.find('.action--gen').text()).not.toContain('个性化学习路径');
    expect(w.find('.path__title strong').text()).not.toContain('个性化学习路径');
  });

  it('无 goalTitle 时回退 description 首分句（去掉第一人称）；都拿不到才用「你的学习路径」', async () => {
    const fromDesc = makeGeneratingPath();
    Object.assign(fromDesc, { title: '个性化学习路径', goalTitle: '', description: '我想系统学习概率论与数理统计，并能独立完成参数估计。' });
    const w1 = await mountDashboard({ paths: [fromDesc], sessions: [] });
    expect(w1.find('.action--gen .action__from').text()).toContain('系统学习概率论与数理统计');
    expect(w1.find('.action--gen').text()).not.toContain('个性化学习路径');
    w1.unmount();

    const empty = makeGeneratingPath();
    Object.assign(empty, { title: '个性化学习路径', goalTitle: '', description: '', subject: '综合' });
    const w2 = await mountDashboard({ paths: [empty], sessions: [] });
    expect(w2.find('.path__title strong').text()).toBe('你的学习路径');
    expect(w2.find('.action--gen').text()).not.toContain('个性化学习路径');
  });

  it('正式标题（含用户改名）原样保留，不被 goalTitle 覆盖', async () => {
    const p = makeGeneratingPath();
    Object.assign(p, { title: '我改的名字', goalTitle: '概率论与数理统计：从随机事件到参数估计' });
    const w = await mountDashboard({ paths: [p], sessions: [] });
    expect(w.find('.path__title strong').text()).toBe('我改的名字');
    expect(w.find('.action--gen .action__from').text()).toBe('来自路径「我改的名字」');
  });

  it('失败态占位标题同样用目标主题（与生成态共用 helper）', async () => {
    const p = makeGeneratingPath();
    Object.assign(p, {
      title: '个性化学习路径',
      status: 'failed',
      goalTitle: '概率论与数理统计：从随机事件到参数估计',
      generationLifecycle: { phase: 'core', status: 'failed', canStartLearning: false, completedStages: 0, totalStages: 2 },
    });
    const w = await mountDashboard({ paths: [p], sessions: [] });
    expect(w.find('.action--alert').exists()).toBe(true);
    expect(w.find('.action--alert .action__from').text()).toBe('路径「概率论与数理统计：从随机事件到参数估计」');
    expect(w.find('.path__title strong').text()).toBe('概率论与数理统计：从随机事件到参数估计');
    expect(w.text()).not.toContain('个性化学习路径');
  });
});