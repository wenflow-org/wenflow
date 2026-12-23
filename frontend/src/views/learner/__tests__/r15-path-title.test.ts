/**
 * R15 中优 · /learning-paths 生成中卡片标题：
 * 1) 后端列表新增 goalTitle 投影（目标会话 understanding.surface_goal），前端优先消费；
 *    core 完成后 description 被 AI 摘要覆盖时，列表仍显示真实目标主题；
 * 2) 占位标题在任何生命周期分支（generating/failed/ready 竞态）都不上卡；
 *    空洞 goalTitle（「个性化学习路径」「你的学习路径」等）不被当成显式主题；
 * 3) 正式标题 / 完成态 / 用户改名原样保留。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { nextTick } from 'vue';
/* eslint-disable @typescript-eslint/no-explicit-any -- 后端多版本 DTO 宽松夹具 */

const apiGet = vi.hoisted(() => vi.fn());
const apiPatch = vi.hoisted(() => vi.fn());
const apiDelete = vi.hoisted(() => vi.fn());
const apiPost = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }));
const pushMock = vi.hoisted(() => vi.fn());
const replaceMock = vi.hoisted(() => vi.fn());
const routeQuery = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));

vi.mock('@/utils/api', () => ({
  default: { get: apiGet, patch: apiPatch, delete: apiDelete, post: apiPost },
  AI_REQUEST_TIMEOUT: 300000,
}));
vi.mock('@/utils/toast', () => ({ toast }));
vi.mock('@/api/aiTeaching', () => ({ aiTeachingAPI: {} }));
vi.mock('@/api/metrics', () => ({ metricsAPI: { getCurrentState: vi.fn(async () => null) } }));
vi.mock('vue-router', () => ({
  useRouter: () => ({ push: pushMock, replace: replaceMock }),
  useRoute: () => ({ params: {}, query: routeQuery.value }),
}));

import V2LearningPaths from '../V2LearningPaths.vue';
import { normalizePathCard, resolveGoalTopic, resolvePathDisplayTitle } from '../learningPathCardModel';

const GOAL = '我想系统学习一些教学方法，pbl或者苏格拉底啊等等等';
const GOAL_TOPIC = '系统学习一些教学方法';
const SUMMARY = '适合已知道 PBL、苏格拉底式提问等名称、想系统铺开教学方法谱系并配上评价思路的学习者，按平台默认节奏推进。';
const FID = 'lp_r15title';
const now = '2026-12-22T00:00:00.000Z';

function pathRow(extra: Record<string, any> = {}): Record<string, any> {
  return {
    id: FID, userId: 'u1', title: '个性化学习路径', name: '个性化学习路径',
    description: SUMMARY, subject: '综合', status: 'generating', difficulty: 'beginner', estimatedHours: 0,
    totalMilestones: 0, completedMilestones: 0, pinnedAt: null, aiGenerated: true,
    createdAt: now, updatedAt: now, deadline: null, deadlineText: null,
    replanMode: null, replanReason: null, replanTriggerSource: null, sourcePathId: null,
    activeGenerationRunId: null, activeGenerationRun: null, milestones: [],
    summary: null, generationStatus: {}, generationRun: null,
    canStartLearning: false, learningBlockedReason: null,
    replanLineage: { sourcePathId: null, replanMode: null, triggerSource: null, reason: null },
    totalStages: 0,
    learningProgress: { completedTasks: 0, startedTasks: 0, inProgressTasks: 0, totalTasks: 0, completedStages: 0, totalStages: 0, percent: 0 },
    taskSummary: { total: 0, completed: 0, progress: 0 },
    goalTitle: GOAL,
    ...extra,
  };
}

function lifecycleDto(phase: string, status: string, canStartLearning = false): Record<string, any> {
  const active = phase !== 'ready' && (status === 'queued' || status === 'processing');
  return {
    lifecycle: `${phase}_${status}`, phase, status, runId: null, heartbeatAt: now,
    retryAllowed: false, retryType: null, completedStages: 0, totalStages: 0, currentStageNumber: null,
    errorMessage: null, canStartLearning,
    learningProgress: { completedTasks: 0, startedTasks: 0, inProgressTasks: 0, totalTasks: 0, completedStages: 0, totalStages: 0, percent: 0 },
    design: { active, status: active ? status : null, phase, progressive: false, completedStages: 0, totalStages: 0, designedStages: 0, totalPathStages: 0 },
  };
}

const mounted: Array<{ unmount: () => void }> = [];

async function settle() {
  await flushPromises();
  await nextTick();
  await flushPromises();
}

function listStubs() {
  return {
    V2Nav: true, V2Footer: true, AiContentNote: true, V2ResultState: true, SkeletonLoader: true, MkSelect: true,
    RouterLink: { props: ['to'], template: '<a><slot /></a>' },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  routeQuery.value = {};
  document.body.innerHTML = '';
  apiPatch.mockResolvedValue({ data: {} });
  apiDelete.mockResolvedValue({ data: {} });
  apiPost.mockResolvedValue({ data: {} });
});

afterEach(() => {
  vi.useRealTimers();
  for (const w of mounted.splice(0)) w.unmount();
  document.body.innerHTML = '';
});

describe('R15 目标主题投影：goalTitle 优先于会被摘要覆盖的 description', () => {
  it('后端 goalTitle（目标原文）→ 目标主题，即使 description 已是 core 摘要', () => {
    const card = normalizePathCard(pathRow({ generationLifecycle: lifecycleDto('core', 'processing') }));
    expect(card.title).toBe(GOAL_TOPIC);
    expect(card.title).not.toContain('个性化学习路径');
    expect(card.title).not.toContain('适合已知道');
    expect(card.kind).toBe('generating');
  });

  it('显式 goalTitle 优先于 description；无 goalTitle 时才用 description 首分句', () => {
    expect(resolveGoalTopic({ title: '个性化学习路径', goalTitle: '数据分析入门', description: SUMMARY })).toBe('数据分析入门');
    expect(resolveGoalTopic({ title: '个性化学习路径', description: GOAL })).toBe(GOAL_TOPIC);
  });

  it('空洞 goalTitle（占位/回退名）不当显式主题，继续回退 description / subject', () => {
    for (const hollow of ['个性化学习路径', '你的学习路径', '学习路径', '我的学习路径', '未命名路径', '学习路径规划']) {
      expect(resolveGoalTopic({ title: '个性化学习路径', goalTitle: hollow, description: GOAL })).toBe(GOAL_TOPIC);
    }
    expect(resolveGoalTopic({ title: '个性化学习路径', goalTitle: '你的学习路径', description: '', subject: '心理学' })).toBe('心理学');
    expect(resolveGoalTopic({ title: '个性化学习路径', goalTitle: '你的学习路径', description: '', subject: '综合' })).toBe('');
  });

  it('拿不到目标主题时回退「你的学习路径」，绝不显示占位名', () => {
    const card = normalizePathCard(pathRow({ goalTitle: null, description: '', subject: '综合', generationLifecycle: lifecycleDto('core', 'processing') }));
    expect(card.title).toBe('你的学习路径');
    expect(resolvePathDisplayTitle({ title: '个性化学习路径', description: '' }, 'generating')).toBe('你的学习路径');
  });
});

describe('R15 占位标题在所有生命周期分支都不上卡', () => {
  it('竞态：生命周期已 ready 但标题仍是占位 → 用目标主题，不显示「个性化学习路径」', () => {
    const card = normalizePathCard(pathRow({
      status: 'active',
      generationLifecycle: lifecycleDto('ready', 'ready', true),
      canStartLearning: true,
      milestones: [{ id: 'm1', stageNumber: 1, title: '阶段一', subtasks: [] }],
    }));
    expect(card.kind).toBe('ready');
    expect(card.title).toBe(GOAL_TOPIC);
    expect(card.title).not.toContain('个性化学习路径');
  });

  it('正式标题 / 完成态 / 用户改名原样保留，不被 goalTitle 覆盖', () => {
    const formal = normalizePathCard(pathRow({
      title: '教学方法谱系与评价匹配判断框架', name: '教学方法谱系与评价匹配判断框架', status: 'active',
      generationLifecycle: lifecycleDto('stage_design', 'processing'),
    }));
    expect(formal.title).toBe('教学方法谱系与评价匹配判断框架');
    const completed = normalizePathCard(pathRow({
      title: '已完成路径', name: '已完成路径', status: 'completed',
      generationLifecycle: lifecycleDto('ready', 'ready', true),
    }));
    expect(completed.title).toBe('已完成路径');
    expect(completed.kind).toBe('completed');
    expect(resolvePathDisplayTitle({ title: '我改的名字', goalTitle: GOAL, description: GOAL }, 'generating')).toBe('我改的名字');
  });
});

describe('R15 /learning-paths 列表渲染与轮询', () => {
  it('首屏直接拿到 core 生成中行（title 占位 + goalTitle + description 摘要）→ 卡片显示目标主题', async () => {
    apiGet.mockImplementation(async (url: string) => {
      if (url === '/learning/paths') return { data: [pathRow()] };
      if (String(url).endsWith('/generation-status')) return { data: lifecycleDto('core', 'processing') };
      return { data: {} };
    });
    const w = mount(V2LearningPaths, { attachTo: document.body, global: { stubs: listStubs() } });
    mounted.push(w);
    await settle();
    expect(w.find('.pcard__title').text()).toBe(GOAL_TOPIC);
    expect(w.find('.pcard__title').text()).not.toContain('个性化学习路径');
    expect(w.find('.pcard').text()).not.toContain('适合已知道');
    expect(w.find('.pcard__generating').text()).toContain('路径生成中…');
  });

  it('首屏直接拿到 stage_design 行（正式标题已落库）→ 正式标题原样显示', async () => {
    apiGet.mockImplementation(async (url: string) => {
      if (url === '/learning/paths') return { data: [pathRow({
        title: '教学方法谱系与评价匹配判断框架', name: '教学方法谱系与评价匹配判断框架', status: 'active',
        description: SUMMARY, goalTitle: GOAL,
      })] };
      if (String(url).endsWith('/generation-status')) return { data: lifecycleDto('stage_design', 'processing') };
      return { data: {} };
    });
    const w = mount(V2LearningPaths, { attachTo: document.body, global: { stubs: listStubs() } });
    mounted.push(w);
    await settle();
    expect(w.find('.pcard__title').text()).toBe('教学方法谱系与评价匹配判断框架');
  });

  it('core→stage_design 推进时静默重拉，接住正式标题（goalTitle 行首屏也成立）', async () => {
    vi.useFakeTimers();
    let phase = 'core';
    let title = '个性化学习路径';
    let description = SUMMARY;
    apiGet.mockImplementation(async (url: string) => {
      if (url === '/learning/paths') return { data: [pathRow({ title, name: title, description, goalTitle: GOAL })] };
      if (String(url).endsWith('/generation-status')) return { data: lifecycleDto(phase, phase === 'core' ? 'processing' : 'queued') };
      return { data: {} };
    });
    const w = mount(V2LearningPaths, { attachTo: document.body, global: { stubs: listStubs() } });
    mounted.push(w);
    await settle();
    expect(w.find('.pcard__title').text()).toBe(GOAL_TOPIC);
    phase = 'stage_design';
    title = '教学方法谱系与评价匹配判断框架';
    description = SUMMARY;
    await vi.advanceTimersByTimeAsync(5000);
    await settle();
    expect(w.find('.pcard__title').text()).toBe('教学方法谱系与评价匹配判断框架');
    expect(w.find('.paths__loading').exists()).toBe(false);
  });
});