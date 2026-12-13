/**
 * #41（2026-10-20）学习状态页数据门回归：
 *
 * 三张 KPI 全 0（连续天数 / 本周分钟 / 已掌握知识点都为 0）时，页面不得出现
 * 「你已投入时间」「有点疲劳」这类 skill 生成文案，也不得出现由 decisions 派生的
 * 「系统已自动处理」块——否则同一屏自相矛盾。
 *
 * 病根：旧实现用 hasAnyLoad（/state/trends 逐日后向填充，只要窗口里有一天 metric，
 * 整窗 lsb 都非空）当数据门；本用例故意让 trends 返回有值数据、KPI 全 0。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import V2LearningState from '../V2LearningState.vue';

const getMock = vi.hoisted(() => vi.fn());
const postMock = vi.hoisted(() => vi.fn());
const requestPathReplanMock = vi.hoisted(() => vi.fn());

vi.mock('@/utils/api', () => ({
  default: { get: getMock, post: postMock }
}));

vi.mock('@/api/metrics', () => ({
  metricsAPI: {
    getCurrentState: vi.fn(async () => ({ lss: 30, ktl: 1, lf: 20, lsb: -10 }))
  }
}));

vi.mock('@/api/learning', () => ({
  learningAPI: {
    getPaths: vi.fn(async () => []),
    requestPathReplan: requestPathReplanMock
  }
}));

vi.mock('../V2Nav.vue', () => ({ default: { template: '<nav class="stub-nav" />' } }));
vi.mock('../V2Footer.vue', () => ({ default: { template: '<footer class="stub-footer" />' } }));
vi.mock('@/components/AiContentNote.vue', () => ({ default: { template: '<p class="stub-ai-note" />' } }));

/** 疲劳语义的 skill 文案 + pace 决策卡：KPI 全 0 时这些都不该渲染 */
const FATIGUE_COPY = {
  headline: '你已投入时间',
  subtitle: '最近有点疲劳，先稳住节奏',
  todayActions: [],
  pathHint: '',
  nextStep: '今天轻量学习',
  paceHint: '放慢一点',
  emptyStateCopy: '',
  warningCopy: '近 7 天疲劳度持续高于健康度'
};

function trendsWithLsB() {
  const now = new Date();
  const out: Array<Record<string, unknown>> = [];
  for (let i = 5; i >= 0; i--) {
    const d = new Date(now);
    d.setDate(now.getDate() - i);
    out.push({
      date: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`,
      ktl: 0.1,
      lf: 0.3,
      lsb: -0.2
    });
  }
  return out;
}

function mockApi(opts: {
  sessions?: unknown[];
  nodes?: unknown[];
  warnings?: unknown[];
  decisions?: unknown[];
  todayActions?: unknown[];
}) {
  getMock.mockImplementation((url: string) => {
    const u = String(url);
    if (u.includes('/users/me/sessions')) return Promise.resolve({ success: true, data: opts.sessions ?? [] });
    if (u.includes('/learning/concept-graph')) return Promise.resolve({ success: true, data: { nodes: opts.nodes ?? [] } });
    if (u.includes('/state/trends')) return Promise.resolve({ success: true, data: { trends: trendsWithLsB(), range: 'recent' } });
    if (u.includes('/state/warnings')) return Promise.resolve({ success: true, data: { warnings: opts.warnings ?? [] } });
    if (u.includes('/ai-teaching/review/due')) return Promise.resolve({ success: true, data: { items: [] } });
    if (u.includes('/ai-teaching/review/plan')) return Promise.resolve({ success: true, data: { items: [] } });
    if (u.includes('/adaptive-guidance/copy')) {
      return Promise.resolve({
        success: true,
        data: {
          copy: { ...FATIGUE_COPY, todayActions: opts.todayActions ?? [] },
          decisions: opts.decisions ?? [
            {
              id: 'pace',
              kind: 'pace',
              captured: '近 7 天疲劳度持续高于健康度',
              judgment: '继续加量，吸收效率会下降',
              action: '建议今天轻量学习或休息',
              priority: 'info',
              at: null
            }
          ]
        }
      });
    }
    return Promise.resolve({ success: true, data: {} });
  });
}

describe('学习状态页数据门（#41）', () => {
  beforeEach(() => {
    getMock.mockReset();
    postMock.mockReset();
    requestPathReplanMock.mockReset();
    postMock.mockResolvedValue({ success: true, data: { status: 'redesigned-stage' } });
  });

  it('三 KPI 全 0（趋势有后向填充值）：不渲染 skill 文案，advisory 落中性空态（#41 原判例）', async () => {
    mockApi({ sessions: [], nodes: [] });
    const w = mount(V2LearningState);
    await flushPromises();

    expect(w.find('.guide__diag').exists()).toBe(false);
    expect(w.find('.advisory__sub').exists()).toBe(false);
    const text = w.text();
    expect(text).not.toContain('你已投入时间');
    expect(text).not.toContain('有点疲劳');
    expect(text).not.toContain('近 7 天疲劳度持续高于健康度');
    expect(text).toContain('完成第一次学习后，这里会出现 AI 建议。');
  });

  it('真·全空态（趋势无数据且 KPI 全 0）：收成一张 state__hero 整卡，碎片空卡不渲染', async () => {
    mockApi({ sessions: [], nodes: [] });
    // 覆写 trends 为空数组：stateEmpty = !hasAnyLoad && !hasKpiData
    getMock.mockImplementation((url: string) => {
      const u = String(url);
      if (u.includes('/state/trends')) return Promise.resolve({ success: true, data: { trends: [], range: 'recent' } });
      return Promise.resolve({ success: true, data: {} });
    });
    const w = mount(V2LearningState);
    await flushPromises();

    const text = w.text();
    expect(w.find('.state__hero').exists()).toBe(true);
    expect(text).toContain('还没有可分析的学习记录');
    expect(text).toContain('完成一次学习后，这里会出现学习负荷曲线、AI 建议与掌握分布。');
    expect(text).toContain('去开始学习');
    /* 碎片空卡退场：AI 建议卡 / 趋势图空壳 / 三张 0 值 KPI */
    expect(w.find('.advisory').exists()).toBe(false);
    expect(w.find('.chart__empty--first').exists()).toBe(false);
    expect(w.find('.kpis').exists()).toBe(false);
  });

  it('读取中（请求未返回）：显示读取中占位，不用空态冒充「没学过」', async () => {
    // sessions 永不 resolve：stateLoading 依赖 kpiLoading（!sessionsLoaded）
    getMock.mockImplementation((url: string) => {
      const u = String(url);
      if (u.includes('/users/me/sessions')) return new Promise(() => {});
      if (u.includes('/state/trends')) return Promise.resolve({ success: true, data: { trends: [], range: 'recent' } });
      return Promise.resolve({ success: true, data: {} });
    });
    const w = mount(V2LearningState);
    await flushPromises();

    expect(w.find('.state__hero').text()).toContain('正在读取你的学习记录');
    expect(w.find('.kpis').exists()).toBe(false);
  });

  it('读取失败（各数据源拒绝）：不出「正在积累中」空态，给可重试的失败提示', async () => {
    getMock.mockImplementation((url: string) => {
      const u = String(url);
      if (u.includes('/state/trends')) return Promise.reject(new Error('boom'));
      if (u.includes('/users/me/sessions')) return Promise.reject(new Error('boom'));
      if (u.includes('/learning/concept-graph')) return Promise.reject(new Error('boom'));
      if (u.includes('/ai-teaching/review/due')) return Promise.reject(new Error('boom'));
      return Promise.resolve({ success: true, data: {} });
    });
    const w = mount(V2LearningState);
    await flushPromises();

    expect(w.find('.state__hero').exists()).toBe(false);
    expect(w.text()).toContain('学习时长与连续天数暂时无法读取');
    expect(w.text()).toContain('重新读取');
    expect(w.find('.chart__empty').exists()).toBe(true);
  });

  it('近 7 天有真实分钟：正常渲染 skill 文案与自动处理块', async () => {
    mockApi({
      sessions: [{ startTime: new Date().toISOString(), durationMinutes: 30 }],
      nodes: []
    });
    const w = mount(V2LearningState);
    await flushPromises();

    // 2026-11-06 审计 §3：学习台首页的破冰引导（headline/warningCopy）整段移出本页卡片，
    // compact 档只留一行本页自有的结论；自动处理与已执行两节合并为「近期自动调控记录」一条流水
    expect(w.find('.guide__title').exists()).toBe(false);
    expect(w.text()).not.toContain('你已投入时间');
    expect(w.text()).toContain('当前无需调整，有需要时会在这里提醒。');
    expect(w.find('.advisory__sub').exists()).toBe(true);
    expect(w.text()).toContain('近期自动调控记录');
  });

  /* 2026-12-13 高数据账号走查：单条路径调整在卡头出现一次（查看并确认调整 / 保持原计划），
     下方「待我处理」卡片里又出现一次（查看影响范围 / 保持原计划），同屏两组确认入口。 */
  it('单条待确认调整：动作只在卡片里出现一次，不在卡头复读', async () => {
    mockApi({
      sessions: [{ startTime: new Date().toISOString(), durationMinutes: 30 }],
      nodes: [],
      todayActions: [{ title: '查看当前路径', desc: '回到当前任务确认状态影响', action: '查看当前路径', to: 'path-detail' }],
      decisions: [
        {
          id: 'adj-1',
          kind: 'path-adjust',
          pathId: 'lp-1',
          pathTitle: '乡土社会结构：概念界定与题目审读',
          captured: '「区分公德与私德标准」仍不稳定',
          judgment: '之后的推进方式需要重新确认',
          body: '系统判断当前学习者状态与知识背景提示，之后的推进方式需要重新确认。',
          at: '2026-12-10T10:19:00.000Z',
          priority: 'warning'
        }
      ]
    });
    const w = mount(V2LearningState);
    await flushPromises();

    expect(w.findAll('.ctl-card')).toHaveLength(1);
    expect(w.find('.ctl-card').text()).toContain('系统判断当前学习者状态与知识背景提示');
    // 卡头不再有第二组确认入口，也不再复读「查看当前路径」类建议
    expect(w.find('.advisory__actions').exists()).toBe(false);
    expect(w.find('.guide__plan').exists()).toBe(false);
    expect(w.text()).not.toContain('查看并确认调整');
    expect(w.text()).not.toContain('回到当前任务确认状态影响');
    // 「保持原计划」全页只剩卡片里那一颗
    expect(w.text().match(/保持原计划/g)).toHaveLength(1);
    expect(w.findAll('.ctl-card__actions button').map((b) => b.text()))
      .toEqual(['查看调整方案', '打开路径', '保持原计划']);
  });

  it('调整方案预览：先只诊断不执行，确认后才提交重排', async () => {
    mockApi({
      sessions: [{ startTime: new Date().toISOString(), durationMinutes: 30 }],
      decisions: [
        {
          id: 'adj-2',
          kind: 'path-adjust',
          pathId: 'lp-1',
          pathTitle: '乡土社会结构',
          captured: '「区分公德与私德标准」仍不稳定',
          judgment: '推进方式需要重新确认',
          body: '先补强基础再进入下一阶段。',
          at: '2026-12-10T10:19:00.000Z',
          priority: 'warning',
          recommendation: 'reinforce'
        }
      ]
    });
    requestPathReplanMock.mockResolvedValue({
      data: {
        status: 'awaiting-confirmation',
        signal: {
          recommendation: 'reinforce',
          scope: 'next_milestone',
          rationale: '「公德与私德」连续两次练习不稳定，先补强再推进。'
        },
        request: { stageNumber: 2 }
      }
    });
    const w = mount(V2LearningState);
    await flushPromises();

    await w.findAll('.ctl-card__actions button').find((b) => b.text() === '查看调整方案')!.trigger('click');
    await flushPromises();

    const preview = w.find('.ctl-card__preview');
    expect(preview.exists()).toBe(true);
    expect(preview.text()).toContain('先补强再推进');
    expect(preview.text()).toContain('「公德与私德」连续两次练习不稳定');
    // 范围按预览响应的执行落点展示（stageNumber=2），不再并排 AI 诊断口径的「影响下一阶段」
    expect(preview.text()).toContain('影响范围：第 2 阶段');
    expect(preview.text()).not.toContain('影响下一阶段');
    expect(preview.text()).toContain('确认前不会改动');
    // 预览只诊断，没有执行
    expect(requestPathReplanMock).toHaveBeenCalledWith('lp-1', expect.objectContaining({ previewOnly: true }));
    expect(postMock).not.toHaveBeenCalled();

    await preview.findAll('button').find((b) => b.text() === '采纳并调整')!.trigger('click');
    await flushPromises();

    expect(postMock).toHaveBeenCalledTimes(1);
    const [url, payload] = postMock.mock.calls[0];
    expect(url).toBe('/learning/paths/lp-1/replan');
    expect(payload.previewOnly).toBeUndefined();
  });

  it('同时有真预警时：诊断/建议破冰话术退场，预警接管（2026-11-05 PC 自查矛盾修复）', async () => {
    mockApi({
      sessions: [{ startTime: new Date().toISOString(), durationMinutes: 30 }],
      nodes: [],
      warnings: [
        { level: 'critical', title: '学习疲劳预警', message: '连续 3 天急性负荷高于适应基座' }
      ]
    });
    const w = mount(V2LearningState);
    await flushPromises();

    // 破冰话术（"还没到需要提醒疲劳的程度"）不得与真预警同屏
    expect(w.find('.guide__diag').exists()).toBe(false);
    expect(w.find('.guide__plan').exists()).toBe(false);
    expect(w.text()).toContain('学习疲劳预警');
  });
});
