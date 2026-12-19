/**
 * V2LearningPathDetail 调整策略门控 + 调整记录（replanLineage）回归：
 * - 调整弹窗三场景按 path.adjustmentPolicy.allowedModes 门控：不在集合内的入口禁用并给原因；
 *   旧路径无策略（undefined/null）= 全放行；recommendedMode 默认选中并给「推荐」引导标记。
 * - 路径说明弹层里的「调整记录」只在确有调整（replanLineage 或重排快照）时渲染；
 *   没有调整记录时整段不出现，也不写「还没有调整过 / 初始创建于」占位说明（2026-12-17）。
 * 口径：后端 learning.helpers.parsePathAdjustmentPolicy（无策略 null = 不限制；数组即允许集合）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';

const getPathDetail = vi.hoisted(() => vi.fn());
const routeQuery = vi.hoisted(() => ({}) as Record<string, unknown>);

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
  useRoute: () => ({ params: { id: 'lp_test' }, query: routeQuery }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

vi.mock('../V2Nav.vue', () => ({ default: { template: '<nav class="stub-nav" />' } }));
vi.mock('../V2Footer.vue', () => ({ default: { template: '<footer class="stub-footer" />' } }));

import V2LearningPathDetail from '../V2LearningPathDetail.vue';

function pathPayload(extra: Record<string, unknown> = {}) {
  return {
    id: 'lp_test',
    title: '测试路径',
    name: '测试路径',
    description: '测试描述',
    milestones: [],
    ...extra,
  };
}

/** 有学习记录的最小路径：AI 诊断入口需要至少一条完成/进行中的任务。 */
function milestonesWithProgress() {
  return [{
    stageNumber: 1,
    title: '阶段一',
    subtasks: [{ id: 't1', title: '已完成任务', status: 'completed' }],
  }];
}

// 2026-11-12 CI 实测：组件错误路径的 1500ms 重试 setTimeout 在 worker 关闭瞬间才触发
// load()，留下 pending 的 onUserConsoleLog（EnvironmentTeardownError，全量用例 2803/2803
// 通过但进程 exit 1）。本文件不验证定时器行为——长延时（重试/轮询）一律不排程，杜绝竞态。
// 2026-11-21 全量跑批复现同一路径：未 stub 的 <router-link> 每次挂载都刷 Vue warn，
// 控制台 RPC 在 worker 关闭时仍 pending。补 router-link stub + 显式卸载，双管齐下。
const realSetTimeout = window.setTimeout.bind(window);
const mountedWrappers: Array<{ unmount: () => void }> = [];
beforeEach(() => {
  vi.spyOn(window, 'setTimeout').mockImplementation(((handler: TimerHandler, timeout?: number) => {
    if ((timeout ?? 0) > 200) return 0 as unknown as number;
    return realSetTimeout(handler, timeout);
  }) as typeof window.setTimeout);
});
afterEach(async () => {
  mountedWrappers.splice(0).forEach((w) => w.unmount());
  await flushPromises();
  vi.mocked(window.setTimeout).mockRestore();
});

async function mountDetail(extra: Record<string, unknown> = {}) {
  getPathDetail.mockResolvedValue(pathPayload(extra));
  const w = mount(V2LearningPathDetail, { global: { stubs: { 'router-link': true, teleport: true } } });
  mountedWrappers.push(w);
  await flushPromises();
  return w;
}

async function openDialog(w: ReturnType<typeof mount>) {
  await w.find('.hero__actions .btn-ghost').trigger('click');
  await flushPromises();
}

describe('V2LearningPathDetail 调整策略门控', () => {
  beforeEach(() => {
    getPathDetail.mockReset();
    for (const key of Object.keys(routeQuery)) delete routeQuery[key];
  });

  it('旧路径无 adjustmentPolicy 且有学习记录：三个场景入口 + 逐条微调全部可点', async () => {
    const w = await mountDetail({ milestones: milestonesWithProgress() });
    await openDialog(w);
    const modes = w.findAll('.adjust-mode');
    // 2026-11-30：单条任务的增删收进调整弹窗，作为第四个手动入口。
    expect(modes.length).toBe(4);
    expect(modes[3].text()).toContain('逐条微调任务');
    for (const btn of modes) expect(btn.attributes('disabled')).toBeUndefined();
  });

  it('零进度：auto 禁用并说明没有诊断依据，rebuild/reshape 仍可点', async () => {
    const w = await mountDetail();
    await openDialog(w);
    const [rebuild, reshape, auto] = w.findAll('.adjust-mode');
    expect(rebuild.attributes('disabled')).toBeUndefined();
    expect(reshape.attributes('disabled')).toBeUndefined();
    expect(auto.attributes('disabled')).toBeDefined();
    expect(auto.text()).toContain('还没有学习记录');
  });

  it('allowedModes 仅 expand/compress：rebuild 与 auto 禁用带原因，reshape 可点', async () => {
    const w = await mountDetail({
      adjustmentPolicy: { allowedModes: ['expand', 'compress'], recommendedMode: null, triggerSource: 'system' },
    });
    await openDialog(w);
    const [rebuild, reshape, auto] = w.findAll('.adjust-mode');
    expect(rebuild.attributes('disabled')).toBeDefined();
    expect(rebuild.text()).toContain('这条路径当前仅开放：扩展内容、压缩内容');
    expect(reshape.attributes('disabled')).toBeUndefined();
    expect(auto.attributes('disabled')).toBeDefined();
    expect(auto.text()).toContain('仅开放');
  });

  it('allowedModes 仅 replan：reshape 禁用，rebuild/auto 可点', async () => {
    const w = await mountDetail({
      milestones: milestonesWithProgress(),
      adjustmentPolicy: { allowedModes: ['replan'], recommendedMode: null, triggerSource: 'ai-teaching' },
    });
    await openDialog(w);
    const [rebuild, reshape, auto] = w.findAll('.adjust-mode');
    expect(rebuild.attributes('disabled')).toBeUndefined();
    expect(reshape.attributes('disabled')).toBeDefined();
    expect(auto.attributes('disabled')).toBeUndefined();
  });

  it('recommendedMode=replan 且有学习记录：打开弹窗默认落到 AI 诊断填写步并带推荐标记，换一种方式后场景卡带「推荐」角标', async () => {
    const w = await mountDetail({
      milestones: milestonesWithProgress(),
      adjustmentPolicy: { allowedModes: ['expand', 'compress', 'replan'], recommendedMode: 'replan', triggerSource: null },
    });
    await openDialog(w);
    // 默认选中：直接进入 auto 场景的填写步（模式选择页被跳过）
    expect(w.find('.adjust-modes').exists()).toBe(false);
    expect(w.find('.adjust-form__mode-hint').text()).toContain('AI 诊断建议');
    expect(w.find('.adjust-form__rec').text()).toBe('按你的情况推荐');
    // 换一种方式：场景选择页里 auto 卡带「推荐」角标
    await w.find('.adjust-form__back').trigger('click');
    await flushPromises();
    const [rebuild, reshape, auto] = w.findAll('.adjust-mode');
    expect(rebuild.find('.adjust-mode__rec').exists()).toBe(false);
    expect(reshape.find('.adjust-mode__rec').exists()).toBe(false);
    expect(auto.find('.adjust-mode__rec').text()).toBe('推荐');
  });

  it('recommendedMode=replan 但零进度：不推荐 AI 诊断，改推荐整条重新规划', async () => {
    const w = await mountDetail({
      adjustmentPolicy: { allowedModes: ['expand', 'compress', 'replan'], recommendedMode: 'replan', triggerSource: null },
    });
    await openDialog(w);
    // 零进度没有诊断依据：策略的 replan 推荐落到 rebuild，并直接进入填写步
    expect(w.find('.adjust-form__mode-hint').text()).toContain('整条重新规划');
    expect(w.find('.adjust-form__rec').text()).toBe('按你的情况推荐');
  });
});

describe('V2LearningPathDetail 调整记录（replanLineage）', () => {
  beforeEach(() => {
    getPathDetail.mockReset();
    for (const key of Object.keys(routeQuery)) delete routeQuery[key];
  });

  it('无 lineage 的存量路径：不渲染调整记录段（不出空态段）', async () => {
    const w = await mountDetail();
    const lineageSection = w.findAll('.detail-note__section').find((c) => c.text().includes('调整记录'));
    expect(lineageSection).toBeUndefined();
  });

  it('从未调整过：不出「调整记录」段，也不写「还没有调整过 / 初始创建于」占位说明', async () => {
    /* 2026-12-05 走查：后端 replanLineage 恒下发对象，全 null 也是对象。此前只判
       「有没有对象」，新建路径点开也是一张「调整记录」卡，展开只有一行「调整时间」。
       2026-12-17 走查：连「这条路径还没有调整过，初始创建于 …」这句说明也删掉——
       没有调整记录就整段不出现；给一条 finalDeliverable + sceneSummary 让「路径说明」入口出现。 */
    const w = await mountDetail({
      createdAt: '2026-12-04T11:58:00.000Z',
      firstDeliverable: '能把一整笔报销从提交跟到打款',
      sceneSummary: { title: '一次把报销流程走通' },
      replanLineage: { sourcePathId: null, replanMode: null, triggerSource: null, reason: null },
    });
    const lineageSection = w.findAll('.detail-note__section').find((c) => c.text().includes('调整记录'));
    expect(lineageSection, '没调整过却出了「调整记录」段：初始创建被冒充成一次调整').toBeUndefined();
    await w.find('.hero__deliverable-more').trigger('click');
    await flushPromises();
    const modal = w.find('.detail-note');
    expect(modal.text()).not.toContain('调整记录');
    expect(modal.text(), '「还没有调整过」占位说明又回来了').not.toContain('还没有调整过');
    expect(modal.text(), '「初始创建于」占位说明又回来了').not.toContain('初始创建于');
    expect(modal.find('.detail-note__section--outcome').text()).toContain('能把一整笔报销从提交跟到打款');
  });

  it('有 lineage：调整记录直接展示人话方式/时间/来源/原因，源路径不同才给链接', async () => {
    const w = await mountDetail({
      createdAt: '2026-11-29T04:01:38.027Z',
      firstDeliverable: '能把一整笔报销从提交跟到打款',
      sceneSummary: { title: '一次把报销流程走通' },
      replanLineage: {
        sourcePathId: 'lp_prev',
        replanMode: 'overwrite',
        triggerSource: 'ai-teaching',
        reason: '第二阶段太难，先补基础再推进',
      },
    });
    await w.find('.hero__deliverable-more').trigger('click');
    await flushPromises();
    const modal = w.find('.detail-note');
    const section = modal.findAll('.detail-note__section').find((c) => c.text().includes('调整记录'));
    expect(section, '有调整记录却没渲染「调整记录」段').toBeDefined();
    // 弹层里直接平铺，不再需要点开折叠头
    expect(section!.find('.sidecard__head').exists()).toBe(false);
    const text = section!.text();
    expect(text).toContain('整条路径重新生成');
    expect(text).toContain('11月29日');
    expect(text).toContain('根据课堂表现调整');
    expect(text).toContain('第二阶段太难');
    expect(text, '后台审计词「覆盖原路径」又回来了').not.toContain('覆盖原路径');
    const link = section!.find('.lineage-link');
    expect(link.exists()).toBe(true);
    expect(link.attributes('to')).toBe('/learning-path/lp_prev');
  });

  it('overwrite 自指（sourcePathId=当前路径）：不给「查看来源」链接，通用重建原因不再复读', async () => {
    const w = await mountDetail({
      firstDeliverable: '能把一整笔报销从提交跟到打款',
      sceneSummary: { title: '一次把报销流程走通' },
      replanLineage: {
        sourcePathId: 'lp_test',
        replanMode: 'overwrite',
        triggerSource: 'api',
        reason: '用户选择整条重建',
      },
    });
    await w.find('.hero__deliverable-more').trigger('click');
    await flushPromises();
    const section = w.find('.detail-note').findAll('.detail-note__section').find((c) => c.text().includes('调整记录'));
    expect(section).toBeDefined();
    expect(section!.find('.lineage-link').exists()).toBe(false);
    expect(section!.text()).toContain('你在页面上调整');
    expect(section!.text(), '通用重建原因与调整方式重复').not.toContain('调整原因');
    expect(section!.text()).not.toContain('页面操作');
  });
});
