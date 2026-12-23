/**
 * R14 中优 · 新路径生成中文案回归：
 * 1) 占位标题「个性化学习路径」不得上卡：生成中优先用目标主题（description/显式 goalTitle/topic），
 *    拿不到才回退「你的学习路径」；core→stage_design 阶段推进时静默重拉，接住正式标题；
 * 2) 详情「路径准备中」空态改正向进度说明，不再写「还没有阶段与任务」；失败态保留失败横幅+重试，
 *    空态给「尚未生成 + 可重试」；
 * 3) 生成中整卡不再挂「后续课程准备中，已就绪部分可继续学习」（此时并无已就绪部分）；
 *    已可学渐进式卡的这句允许换行，1440 三栏下不被 ellipsis 截断。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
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
  useRoute: () => ({ params: { id: 'lp_r14gen' }, query: routeQuery.value }),
}));

import V2LearningPaths from '../V2LearningPaths.vue';
import V2LearningPathDetail from '../V2LearningPathDetail.vue';
import { normalizePathCard, resolveGoalTopic, resolvePathDisplayTitle } from '../learningPathCardModel';

const GOAL = '我想系统学习一些教学方法，pbl或者苏格拉底啊等等等';
const GOAL_TOPIC = '系统学习一些教学方法';
const FID = 'lp_r14gen';
const now = '2026-12-22T00:00:00.000Z';

function generatingRow(extra: Record<string, any> = {}): Record<string, any> {
  return {
    id: FID, userId: 'u1', title: '个性化学习路径', name: '个性化学习路径',
    description: GOAL, subject: '综合', status: 'generating', difficulty: 'beginner', estimatedHours: 0,
    totalMilestones: 0, completedMilestones: 0, pinnedAt: null, aiGenerated: true,
    createdAt: now, updatedAt: now, deadline: null, deadlineText: null,
    replanMode: null, replanReason: null, replanTriggerSource: null, sourcePathId: null,
    activeGenerationRunId: null, activeGenerationRun: null, milestones: [],
    summary: null, generationStatus: null, generationRun: null,
    canStartLearning: false, learningBlockedReason: null,
    replanLineage: { sourcePathId: null, replanMode: null, triggerSource: null, reason: null },
    totalStages: 0,
    learningProgress: { completedTasks: 0, startedTasks: 0, inProgressTasks: 0, totalTasks: 0, completedStages: 0, totalStages: 0, percent: 0 },
    taskSummary: { total: 0, completed: 0, progress: 0 },
    ...extra,
  };
}

function readyRow(extra: Record<string, any> = {}): Record<string, any> {
  return {
    ...generatingRow(),
    title: '教学方法谱系与评价匹配判断框架', name: '教学方法谱系与评价匹配判断框架', status: 'active',
    description: '适合已知道 PBL、苏格拉底式提问等名称的学习者。', subject: '教育学',
    totalMilestones: 1, milestones: [{
      id: 'm1', stageNumber: 1, title: '阶段一', goal: '目标', estimatedHours: 1, status: 'active', order: 0,
      coreConceptId: null, coreConceptName: null,
      subtasks: [{ id: 't1', title: '任务一', status: 'todo', estimatedMinutes: 30, completedAt: null, order: 0 }],
    }],
    canStartLearning: true,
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

async function mountList(rows: Record<string, any>[]) {
  apiGet.mockImplementation(async (url: string) => {
    if (url === '/learning/paths') return { data: JSON.parse(JSON.stringify(rows)) };
    if (String(url).endsWith('/generation-status')) return { data: {} };
    return { data: {} };
  });
  const w = mount(V2LearningPaths, {
    attachTo: document.body,
    global: {
      stubs: {
        V2Nav: true, V2Footer: true, AiContentNote: true, V2ResultState: true, SkeletonLoader: true, MkSelect: true,
        RouterLink: { props: ['to'], template: '<a><slot /></a>' },
      },
    },
  });
  mounted.push(w);
  await settle();
  return w;
}

function detailResponse(row: Record<string, any>, lifecycle: Record<string, any> | null) {
  return { ...row, generationLifecycle: lifecycle };
}

async function mountDetail(row: Record<string, any>, lifecycle: Record<string, any> | null) {
  apiGet.mockImplementation(async (url: string) => {
    if (String(url).endsWith('/replan-snapshots')) return { data: [] };
    if (String(url).endsWith('/generation-status')) return { data: lifecycle ?? {} };
    if (url === `/learning/paths/${row.id}`) return { data: detailResponse(row, lifecycle) };
    return { data: {} };
  });
  const w = mount(V2LearningPathDetail, {
    global: {
      stubs: {
        teleport: true, 'router-link': true, V2Nav: true, V2Footer: true,
      },
    },
  });
  mounted.push(w);
  await settle();
  return w;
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

describe('R14 生成中卡片标题：目标主题优先，不回退通用占位名', () => {
  it('占位标题「个性化学习路径」→ 用 description 的首个目标分句当标题，整卡生成中不置 designActive', () => {
    const card = normalizePathCard(generatingRow({
      generationLifecycle: lifecycleDto('core', 'processing'),
    }));
    expect(card.title).toBe(GOAL_TOPIC);
    expect(card.title).not.toContain('个性化学习路径');
    expect(card.kind).toBe('generating');
    expect(card.phaseText).toBe('路径生成中…');
    expect(card.designActive).toBe(false);
    expect(card.lifecyclePhase).toBe('core');
  });

  it('显式 goalTitle/topic 优先于 description；subject 非泛化时兜底；都拿不到才回退「你的学习路径」', () => {
    expect(resolveGoalTopic({ title: '个性化学习路径', goalTitle: '数据分析入门', description: GOAL })).toBe('数据分析入门');
    expect(resolveGoalTopic({ topic: '时间管理', description: GOAL })).toBe('时间管理');
    expect(resolveGoalTopic({ description: '', subject: '心理学' })).toBe('心理学');
    expect(resolveGoalTopic({ description: '', subject: '综合' })).toBe('');
    expect(resolvePathDisplayTitle({ title: '个性化学习路径', description: '' }, 'generating')).toBe('你的学习路径');
    expect(resolvePathDisplayTitle({ title: '', description: '' }, 'failed')).toBe('你的学习路径');
  });

  it('正式标题/用户改名/完成态原样保留，不套目标主题', () => {
    expect(resolvePathDisplayTitle({ title: '我改的名字', description: GOAL }, 'generating')).toBe('我改的名字');
    expect(resolvePathDisplayTitle({ title: '正式标题', description: GOAL })).toBe('正式标题');
    expect(resolvePathDisplayTitle({ title: '', name: '', description: GOAL })).toBe('未命名路径');
    const ready = normalizePathCard(readyRow({
      generationLifecycle: lifecycleDto('ready', 'ready', true),
      generationStatus: { core: 'succeeded', stageDesign: 'succeeded' },
    }));
    expect(ready.title).toBe('教学方法谱系与评价匹配判断框架');
    expect(ready.kind).toBe('ready');
    expect(ready.designActive).toBe(false);
  });

  it('失败占位行也用目标主题；失败态徽标/重试文案与错误原因保持原样', () => {
    const card = normalizePathCard(generatingRow({
      status: 'failed',
      generationStatus: { core: 'failed', stageDesign: 'pending' },
      generationLifecycle: { ...lifecycleDto('core', 'failed'), errorMessage: '模型调用超时' },
      learningBlockedReason: '模型调用超时',
    }));
    expect(card.kind).toBe('failed');
    expect(card.title).toBe(GOAL_TOPIC);
    expect(card.retryLabel).toBe('重新生成路径');
    expect(card.errorText).toContain('模型调用超时');
    expect(card.designActive).toBe(false);
  });

  it('列表生成中卡：显示目标主题标题 + 生成中进度，不出现「已就绪部分可继续学习」与占位名', async () => {
    const w = await mountList([generatingRow()]);
    expect(w.find('.pcard__title').text()).toBe(GOAL_TOPIC);
    expect(w.find('.pcard__title').text()).not.toContain('个性化学习路径');
    expect(w.find('.pcard__generating').text()).toContain('路径生成中…');
    expect(w.find('.pcard').text()).not.toContain('已就绪部分可继续学习');
    expect(w.find('.pcard').text()).not.toContain('后续课程准备中');
    expect(w.find('.pcard__badge').text()).toBe('生成中');
  });

  it('可学渐进式卡（stage_design + canStartLearning）仍显示「后续课程准备中，已就绪部分可继续学习」完整句', async () => {
    const w = await mountList([readyRow({
      generationStatus: { core: 'succeeded', stageDesign: 'processing' },
      generationRun: { runId: 'r1', phase: 'stageDesign', status: 'processing', progress: 10, completedItems: 0, totalItems: 4 },
    })]);
    const note = w.find('.pcard__anchor--note');
    expect(note.exists()).toBe(true);
    expect(note.text()).toBe('后续课程准备中，已就绪部分可继续学习');
    expect(note.classes()).toContain('pcard__anchor');
  });

  it('core→stage_design 阶段推进时静默重拉列表，接住后端落库的正式标题（不闪 loading 骨架）', async () => {
    vi.useFakeTimers();
    let phase = 'core';
    let title = '个性化学习路径';
    apiGet.mockImplementation(async (url: string) => {
      if (url === '/learning/paths') return { data: [generatingRow({ title, name: title })] };
      if (String(url).endsWith('/generation-status')) return { data: lifecycleDto(phase, phase === 'core' ? 'processing' : 'queued') };
      return { data: {} };
    });
    const w = mount(V2LearningPaths, {
      attachTo: document.body,
      global: { stubs: { V2Nav: true, V2Footer: true, AiContentNote: true, V2ResultState: true, SkeletonLoader: true, MkSelect: true, RouterLink: { props: ['to'], template: '<a><slot /></a>' } } },
    });
    mounted.push(w);
    await settle();
    expect(w.find('.pcard__title').text()).toBe(GOAL_TOPIC);
    phase = 'stage_design';
    title = '教学方法谱系与评价匹配判断框架';
    await vi.advanceTimersByTimeAsync(5000);
    await settle();
    expect(w.find('.pcard__title').text()).toBe('教学方法谱系与评价匹配判断框架');
    expect(w.find('.paths__loading').exists()).toBe(false);
  });
});

describe('R14 详情页生成中态：正向说明 + 保留失败/完成态', () => {
  it('生成中空态：正向说明「正在根据你的目标安排阶段与课程」+ 1–2 分钟预期，不写「还没有阶段与任务」', async () => {
    const w = await mountDetail(generatingRow(), lifecycleDto('core', 'processing'));
    expect(w.find('.hero h1').text()).toBe(GOAL_TOPIC);
    expect(w.find('.genbar').text()).toContain('正在生成路径…');
    const empty = w.find('.stages__empty');
    expect(empty.text()).toContain('路径准备中');
    expect(empty.text()).toContain('正在根据你的目标安排阶段与课程');
    expect(empty.text()).toContain('通常 1–2 分钟');
    expect(empty.text()).not.toContain('还没有阶段与任务');
  });

  it('失败态：保留失败横幅与重试按钮，空态不冒充「准备中」，不写「还没有阶段与任务」', async () => {
    const failedRow = generatingRow({
      status: 'failed',
      generationStatus: { core: 'failed', stageDesign: 'pending' },
      learningBlockedReason: '模型调用超时',
    });
    const lc = { ...lifecycleDto('core', 'failed'), errorMessage: '模型调用超时', retryAllowed: true, retryType: 'core' };
    const w = await mountDetail(failedRow, lc);
    expect(w.find('.hero h1').text()).toBe(GOAL_TOPIC);
    expect(w.find('.genbar').text()).toContain('路径生成失败');
    expect(w.find('.genbar').text()).toContain('重新生成路径');
    const empty = w.find('.stages__empty');
    expect(empty.text()).toContain('阶段与课程尚未生成');
    expect(empty.text()).toContain('可以点击上方按钮重试');
    expect(empty.text()).not.toContain('还没有阶段与任务');
  });

  it('完成态保留既有文案：正式标题原样，不出生成中/失败横幅，空阶段仍是中性空态', async () => {
    const doneRow = readyRow({ status: 'completed', title: '已完成路径', name: '已完成路径', milestones: [], totalMilestones: 0 });
    const w = await mountDetail(doneRow, lifecycleDto('ready', 'ready', true));
    expect(w.find('.hero h1').text()).toBe('已完成路径');
    expect(w.find('.genbar').exists()).toBe(false);
    expect(w.find('.stages__empty').text()).toContain('还没有阶段与任务');
    expect(w.find('.stages__empty').text()).not.toContain('正在根据你的目标安排');
  });

  it('静态契约：生成中整卡不渲染 designActive 句；该句可换行（非 nowrap/ellipsis）', () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const listSrc = readFileSync(resolve(here, '../V2LearningPaths.vue'), 'utf8');
    expect(listSrc).toContain("v-if=\"card.designActive && card.kind !== 'generating'\"");
    expect(listSrc).toMatch(/\.pcard__anchor--note \{[^}]*white-space: normal;[^}]*overflow: visible;[^}]*text-overflow: clip;/);
    // 空态说明不再写死负向主行
    const stagesSrc = readFileSync(resolve(here, '../path-detail/PathStagesSection.vue'), 'utf8');
    expect(stagesSrc).not.toContain('<strong>还没有阶段与任务</strong>');
  });
});
