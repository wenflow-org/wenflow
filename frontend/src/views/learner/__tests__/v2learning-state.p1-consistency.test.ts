/**
 * P1 C 端一致性（2026-12-20）学习状态页：
 * ① 趋势曲线暂无 lsb、但已有真实学习记录/调控建议时，不得再说「完成第一次学习后…」；
 * ② 调控建议「继续「…」」标题与学习台同源（paths → pickCurrentTask → tasks），
 *    取不到按 summary.taskTitle → stageTitle 回退，且链接直达当前课节。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import V2LearningState from '../V2LearningState.vue';

const getMock = vi.hoisted(() => vi.fn());
const postMock = vi.hoisted(() => vi.fn());

vi.mock('@/utils/api', () => ({
  default: { get: getMock, post: postMock }
}));
vi.mock('@/api/metrics', () => ({
  metricsAPI: { getCurrentState: vi.fn(async () => ({ lss: 30, ktl: 1, lf: 20, lsb: 50 })) }
}));
vi.mock('@/api/learning', () => ({
  learningAPI: { getPaths: vi.fn(async () => []), requestPathReplan: vi.fn() }
}));
vi.mock('../V2Nav.vue', () => ({ default: { template: '<nav class="stub-nav" />' } }));
vi.mock('../V2Footer.vue', () => ({ default: { template: '<footer class="stub-footer" />' } }));
vi.mock('@/components/AiContentNote.vue', () => ({ default: { template: '<p class="stub-ai-note" />' } }));

function localDateKey(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
/** 近 7 天都有行，但 lsb 全 null：/state/trends 还没形成曲线读数（hasAnyLoad=false）。 */
function trendsWithNullLsb() {
  const now = new Date();
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(now);
    d.setDate(now.getDate() - (6 - i));
    return { date: localDateKey(d), lss: null, ktl: 0, lf: 0, lsb: null };
  });
}
const STAGE = '阶段名：辨析图片体积编码与并发请求对传输段的放大';
function guidancePayload(overrides: Record<string, unknown> = {}) {
  return {
    copy: {
      todayActions: [{ title: '继续学习', desc: '接着上次进度', action: '继续学习', to: 'continue-learning' }],
      warningCopy: ''
    },
    summary: { path: { pathId: 'lp-1', stageTitle: STAGE } },
    decisions: [],
    ...overrides
  };
}
function pathWithTasks(overrides: Record<string, unknown> = {}) {
  return {
    id: 'lp-1',
    title: 'Web 请求链路与加载性能瓶颈判定',
    status: 'active',
    milestones: [
      {
        title: STAGE,
        subtasks: [
          { id: 't-done', title: '已完成的课', status: 'completed' },
          { id: 't-now', title: '真实课节名：对照一组并发加载记录', status: 'in_progress' },
          { id: 't-next', title: '下一节课', status: 'todo' }
        ]
      }
    ],
    ...overrides
  };
}
interface MockOpts {
  trends?: unknown[];
  sessions?: unknown[];
  nodes?: unknown[];
  paths?: unknown[] | 'fail';
  guidance?: Record<string, unknown>;
}
function mockApi(opts: MockOpts = {}) {
  getMock.mockImplementation((url: string) => {
    const u = String(url);
    if (u.includes('/users/me/sessions')) return Promise.resolve({ success: true, data: opts.sessions ?? [] });
    if (u.includes('/learning/concept-graph')) return Promise.resolve({ success: true, data: { nodes: opts.nodes ?? [] } });
    if (u.includes('/state/trends')) return Promise.resolve({ success: true, data: { trends: opts.trends ?? [], range: 'recent' } });
    if (u.includes('/state/warnings')) return Promise.resolve({ success: true, data: { warnings: [] } });
    if (u.includes('/ai-teaching/review/due')) return Promise.resolve({ success: true, data: { items: [] } });
    if (u.includes('/ai-teaching/review/plan')) return Promise.resolve({ success: true, data: { items: [] } });
    if (u.includes('/learning/paths')) {
      if (opts.paths === 'fail') return Promise.reject(new Error('boom'));
      return Promise.resolve({ success: true, data: opts.paths ?? [] });
    }
    if (u.includes('/adaptive-guidance/copy')) {
      return Promise.resolve({ success: true, data: opts.guidance ?? guidancePayload() });
    }
    return Promise.resolve({ success: true, data: {} });
  });
}
const SESSION = () => ({ startTime: new Date().toISOString(), durationMinutes: 30 });
const MASTERED_NODE = { stability: 'stable', masteryScore: 0.92 };

describe('学习状态页 P1 一致性（2026-12-20）', () => {
  beforeEach(() => {
    getMock.mockReset();
    postMock.mockReset();
  });

  it('已有学习记录但曲线还没读数：不再说「完成第一次学习后」，下方调控建议正常保留', async () => {
    mockApi({
      trends: trendsWithNullLsb(),
      sessions: [SESSION()],
      nodes: [MASTERED_NODE],
      paths: [],
      guidance: guidancePayload()
    });
    const w = mount(V2LearningState);
    await flushPromises();

    // 不是整页空态：趋势区走「曲线在积累」空态，调控建议照常渲染
    expect(w.find('.state__hero').exists()).toBe(false);
    const empty = w.find('.chart__empty--first');
    expect(empty.exists()).toBe(true);
    expect(empty.text()).toContain('已有学习记录');
    expect(empty.text()).not.toContain('完成第一次学习后');
    expect(w.find('.guide__plan').text()).toContain('继续「');
    expect(w.find('.advisory').text()).toContain('调控建议');
    // R10：曲线卡不再给第二个同义「去开始学习」主入口——已有记录时改为互补的「查看学习记录」，
    // 「继续学习」只由下方调控建议给一次（单一主入口 / 明确分工）
    expect(empty.text()).not.toContain('去开始学习');
    expect(empty.find('.chart__empty-link').text()).toContain('查看学习记录');
    expect(empty.find('.chart__empty-link').attributes('to')).toBe('/user/learning-history');
    expect(w.findAll('.chart__empty-cta').length).toBe(0);
    expect(w.findAll('.adv-btn--primary').map((n) => n.text())).toEqual(['继续学习']);
  });

  it('尚无学习记录时曲线空态保留「去开始学习」：此时调控建议没有同义主入口', async () => {
    mockApi({
      trends: [],
      sessions: [],
      // 仅有未掌握的知识点：页面不是整页空态，但还没有任何学习记录
      nodes: [{ stability: 'unknown', masteryScore: 0.1 }],
      paths: [],
      guidance: guidancePayload({ copy: { todayActions: [], warningCopy: '' }, summary: {}, decisions: [] })
    });
    const w = mount(V2LearningState);
    await flushPromises();

    expect(w.find('.state__hero').exists()).toBe(false);
    const empty = w.find('.chart__empty--first');
    expect(empty.exists()).toBe(true);
    expect(empty.text()).toContain('完成第一次学习后');
    expect(empty.text()).not.toContain('查看学习记录');
    expect(empty.find('.chart__empty-link').exists()).toBe(false);
    expect(empty.find('.chart__empty-cta').text()).toBe('去开始学习');
    // R13：无记录时的主 CTA 与 /knowledge-map 同入口，直达 /goal-conversation（不再中转空路径页）
    expect(empty.find('.chart__empty-cta').attributes('to')).toBe('/goal-conversation');
    expect(empty.text()).toContain('先规划第一个目标');
    expect(w.find('.adv-btn--primary').exists()).toBe(false);
  });

  it('调控建议「继续…」用学习台同源课节名（paths→pickCurrentTask），不用阶段名；链接直达当前课节', async () => {
    const decoy = pathWithTasks({
      id: 'lp-other',
      milestones: [{ title: '别的阶段', subtasks: [{ id: 't-other', title: '别的课节', status: 'in_progress' }] }]
    });
    mockApi({
      trends: trendsWithNullLsb(),
      sessions: [SESSION()],
      nodes: [MASTERED_NODE],
      // 两条路径时按 guidance.summary.path.pathId 命中当前路径，而不是数组第一条
      paths: [decoy, pathWithTasks()],
      guidance: guidancePayload()
    });
    const w = mount(V2LearningState);
    await flushPromises();

    const plan = w.find('.guide__plan').text();
    expect(plan).toContain('真实课节名：对照一组并发加载记录');
    expect(plan).not.toContain(STAGE);
    expect(plan).not.toContain('别的课节');
    const cta = w.find('.adv-btn--primary');
    expect(cta.text()).toBe('继续学习');
    expect(cta.attributes('to')).toBe('/learn/t-now?pathId=lp-1');
  });

  it('paths 读取失败：回退 guidance.summary.path.taskTitle/taskId，不拖垮页面', async () => {
    mockApi({
      trends: trendsWithNullLsb(),
      sessions: [SESSION()],
      nodes: [MASTERED_NODE],
      paths: 'fail',
      guidance: guidancePayload({
        summary: { path: { pathId: 'lp-1', stageTitle: STAGE, taskTitle: '快照课节名', taskId: 't-snap' } }
      })
    });
    const w = mount(V2LearningState);
    await flushPromises();

    expect(w.find('.state__hero').exists()).toBe(false);
    const plan = w.find('.guide__plan').text();
    expect(plan).toContain('快照课节名');
    expect(plan).not.toContain(STAGE);
    expect(w.find('.adv-btn--primary').attributes('to')).toBe('/learn/t-snap?pathId=lp-1');
  });

  it('paths 无可用任务且 summary 无 taskTitle：最后回退阶段名（不显示空标题）', async () => {
    mockApi({
      trends: trendsWithNullLsb(),
      sessions: [SESSION()],
      nodes: [MASTERED_NODE],
      paths: [],
      guidance: guidancePayload()
    });
    const w = mount(V2LearningState);
    await flushPromises();

    const plan = w.find('.guide__plan').text();
    expect(plan).toBe(`继续「${STAGE}」`);
    expect(w.find('.adv-btn--primary').attributes('to')).toBe('/learning-path/lp-1');
  });
});
