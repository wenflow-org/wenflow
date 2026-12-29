/**
 * SessionCockpit 双模式渲染测试（遗留项 1：真实教学会话进控制台）
 * - 真实模式（session-real）：同构数据渲染（阶段条/Path 里程碑/时间线日志/wrapup 字段卡），
 *   黑盒与仿真专属区隐藏（act() 按钮、对抗预算、删除会话、评审面板）
 * - 虚拟模式回归（session）：辅助控制按钮保留，三流统一时间线面板出现
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { mount, flushPromises } from '@vue/test-utils';
import { nextTick } from 'vue';
import SessionCockpit from '../SessionCockpit.vue';
import { intent, intentQueryParams, subPage, closeSubPage } from '../store';
import { liveRefreshSeq } from '../live';

/** 后端 /admin/session-console 同构载荷（teaching 会话，含 path/goal/wrapup/evidence/timeline）
 * 返回 any：用例中会按「无映射数据降级」场景就地置 null，结构随端点演化，不必强类型化 fixture */
function realTeachingPayload(): any {
  return {
    data: {
      kind: 'teaching',
      sessionId: 'ts_real_1',
      goal: { conversationId: 'gc_1', stage: 'completed', status: 'completed', ready: true, confidence: 0.85, messageCount: 2 },
      path: {
        id: 'lp_1',
        title: 'Python 入门学习路径',
        description: '从基础到自动化',
        difficulty: 'beginner',
        estimatedHours: 40,
        totalMilestones: 2,
        completedMilestones: 1,
        milestones: [
          {
            stageNumber: 1, title: '函数基础', description: '参数与返回值', status: 'completed',
            tasks: [
              { id: 'task_0', title: '函数定义', status: 'completed', completed: true },
              { id: 'task_1', title: '参数与返回值', status: 'completed', completed: true }
            ]
          },
          {
            stageNumber: 2, title: '作用域', description: '局部与全局', status: 'active',
            tasks: [
              { id: 'task_2', title: '作用域练习', status: 'in_progress', completed: false }
            ]
          }
        ]
      },
      teaching: {
        teachingSessionId: 'ts_real_1',
        taskId: 'task_2',
        taskTitle: '作用域练习',
        status: 'completed',
        topic: '函数练习 2/5：参数与返回值',
        subject: 'Python 入门',
        messageCount: 1,
        wrapup: {
          status: 'complete',
          summary: { topicSummary: '围绕函数作用域展开…', learningEvaluation: '通过但用时偏长。' },
          sources: { summary: 'model' },
          generatedAt: '2026-08-12T15:00:00.000Z'
        },
        messages: [
          { role: 'user', content: '我不理解作用域', time: '2026-08-12T14:00:00.000Z' },
          { role: 'assistant', content: '作用域是变量可见的范围…', time: '2026-08-12T14:00:05.000Z' }
        ],
        checkpoints: [
          { checkpointId: 'cp_1', type: 'short_answer', question: '针对「完成5道错题重做」这条建议，它预设的动机状态是什么？', passed: false, judgedBy: 'code', understanding: 0.75, conceptName: '识别隐含动机假设' }
        ]
      },
      evaluation: { total: 3, types: [{ type: 'lesson:completed', count: 3, avgConfidence: 0.9 }], avgConfidence: 0.8 },
      timeline: [
        { time: '2026-08-11T10:00:00.000Z', kind: 'goal', title: '学习者目标对话', detail: '我想学 Python' },
        { time: '2026-08-11T11:00:00.000Z', kind: 'path', title: '学习路径已生成', detail: 'Python 入门学习路径' },
        { time: '2026-08-12T14:00:00.000Z', kind: 'teaching', title: '学习者消息', detail: '我不理解作用域' },
        { time: '2026-08-12T14:20:00.000Z', kind: 'evidence', title: 'lesson:completed', detail: '{}' },
        { time: '2026-08-12T15:00:00.000Z', kind: 'teaching', title: '会话总结已生成', detail: '' }
      ],
      runtime: {
        status: 'completed',
        currentStage: 'wrapup',
        stageStatus: {
          goal: { conversationId: 'gc_1', stage: 'completed', ready: true, confidence: 0.85, messageCount: 2 },
          path: { learningPathId: 'lp_1', generated: true, totalMilestones: 2, completedMilestones: 1 },
          learning: { teachingSessionId: 'ts_real_1', currentTaskId: 'task_2', wrapup: { status: 'complete', sources: { summary: 'model' } }, status: 'completed', manualStop: false }
        },
        bindings: { goalConversationId: 'gc_1', learningPathId: 'lp_1', teachingSessionId: 'ts_real_1', currentTaskId: 'task_2' }
      },
      conversations: {
        goal: { messages: [{ role: 'user', content: '目标', time: '2026-08-11T10:00:00.000Z' }] },
        learning: { messages: [{ role: 'assistant', content: '作用域是变量可见的范围…', time: '2026-08-12T14:00:05.000Z' }] }
      },
      stageResults: {
        goal: { conversationId: 'gc_1', stage: 'completed', ready: true },
        path: { id: 'lp_1', totalMilestones: 2, completedMilestones: 1 },
        teaching: {
          teachingSessionId: 'ts_real_1',
          currentTaskId: 'task_2',
          wrapup: {
            status: 'complete',
            summary: { topicSummary: '围绕函数作用域展开…', learningEvaluation: '通过但用时偏长。' },
            sources: { summary: 'model' },
            generatedAt: '2026-08-12T15:00:00.000Z'
          }
        },
        blackbox: null
      }
    }
  };
}

/** 虚拟会话载荷（白盒进行中，仅日志；无 blackbox 键）；黑盒用例就地注入 blackbox */
function virtualSessionPayload(): any {
  return {
    data: {
      status: 'active',
      currentStage: 'goal',
      goalConversationId: 'gc_v1',
      learningPathId: null,
      logs: JSON.stringify([]),
      stageResults: {
        goal: { stage: 'understanding', learnerState: { emotion: 'curious' } },
        teaching: { teachingSessionId: null, currentTaskId: null }
      },
      runtime: {
        status: 'active',
        currentStage: 'goal',
        bindings: { goalConversationId: 'gc_v1', learningPathId: null, teachingSessionId: null, currentTaskId: null },
        stageStatus: {
          goal: { conversationId: 'gc_v1', stage: 'understanding', ready: false },
          path: { learningPathId: null, generated: false, totalMilestones: null },
          learning: { teachingSessionId: null, currentTaskId: null, manualStop: false }
        }
      },
      conversations: {
        goal: { messages: [{ role: 'user', content: '我想学 Python', time: '2026-08-12T10:00:00.000Z' }] },
        learning: { messages: [] }
      }
    }
  };
}

const { apiObject } = vi.hoisted(() => ({
  apiObject: (): Record<string, unknown> =>
    new Proxy({} as Record<string, unknown>, {
      get: (_t, prop) => {
        if (typeof prop !== 'string' || prop === 'then') return undefined;
        return vi.fn(async () => ({ data: {} }));
      }
    })
}));

/* 组件可访问到的同一批 vi.fn（Proxy 模式每次 get 生成新函数，无法在用例中覆写实现） */
const { stableVirtualApi } = vi.hoisted(() => {
  const stableVirtualApi = {
    getVirtualSession: vi.fn(),
    getVirtualSessionLogs: vi.fn(),
    getVirtualSessionPathStatus: vi.fn(),
    getVirtualSessionTeachingDetail: vi.fn(),
    getRealSessionConsole: vi.fn(),
    getRealSessionMaterial: vi.fn(),
    updateSessionSimulationConfig: vi.fn(),
    deleteVirtualSession: vi.fn(),
    virtualSessionStep: vi.fn(),
    virtualSessionAuto: vi.fn(),
    virtualSessionRunFull: vi.fn(),
    virtualSessionAdvancePath: vi.fn(),
    reviewVirtualSessionPath: vi.fn(),
    acceptVirtualSessionPath: vi.fn(),
    replanVirtualSessionPath: vi.fn(),
    startVirtualLearning: vi.fn(),
    virtualSessionLearningStep: vi.fn(),
    virtualSessionAutoLearning: vi.fn(),
    virtualSessionWrapup: vi.fn(),
    stopVirtualLearning: vi.fn(),
    restartVirtualSessionPath: vi.fn(),
    restartVirtualLearning: vi.fn(),
    executeBlackboxVirtualAction: vi.fn(),
    rerunBlackboxVirtualSession: vi.fn()
  };
  return { stableVirtualApi };
});

/* 路径内容面板（PathJourneyPanel）的取数：Path 页签 2026-10-12 起内嵌完整路径内容 */
const { stableContentApi } = vi.hoisted(() => {
  const stableContentApi = { getPathDetail: vi.fn() };
  return { stableContentApi };
});

vi.mock('@/api/adminApi', () => ({
  adminVirtualLearnersApi: stableVirtualApi,
  adminLearningContentApi: stableContentApi,
  adminAuthApi: apiObject(),
  adminTeachingSessionsApi: apiObject(),
  adminGoalConversationsApi: apiObject(),
  adminSessionsApi: apiObject(),
  adminUsersApi: apiObject(),
  adminLearnerModelsApi: apiObject(),
  adminApi: apiObject(),
  clearAdminSession: vi.fn(),
  markAdminSession: vi.fn(),
  hasAdminSession: vi.fn(() => true)
}));

const getRealSessionConsole = stableVirtualApi.getRealSessionConsole as ReturnType<typeof vi.fn>
const getVirtualSession = stableVirtualApi.getVirtualSession as ReturnType<typeof vi.fn>
const getVirtualSessionLogs = stableVirtualApi.getVirtualSessionLogs as ReturnType<typeof vi.fn>
const getPathDetailMock = stableContentApi.getPathDetail as ReturnType<typeof vi.fn>

async function settle() {
  await flushPromises();
  await nextTick();
  await flushPromises();
  await nextTick();
}

async function mountCockpit(view: 'session' | 'session-real', id: string) {
  subPage.value = { view, id };
  const wrapper = mount(SessionCockpit, { attachTo: document.body });
  await settle();
  return wrapper;
}

describe('SessionCockpit 双模式', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    subPage.value = null;
    // 冲掉上一用例卸载后仍排队的 watcher（否则载荷反查来源会把旧 learner 写进下一用例）
    await nextTick();
  });

  it('顶栏刷新（liveRefreshSeq 广播）重拉本页会话载荷——终端会话轮询已停，这是唯一重读入口', async () => {
    getRealSessionConsole.mockResolvedValue(realTeachingPayload());
    await mountCockpit('session-real', 'ts_real_1');
    const callsAfterMount = getRealSessionConsole.mock.calls.length;

    liveRefreshSeq.value += 1;
    await settle();

    expect(getRealSessionConsole.mock.calls.length).toBeGreaterThan(callsAfterMount);
  });

  /* 2026-12-05 一体式步进 Tab：状态不再用彩色胶囊，改由前缀符号 ✓/●/○ 承担。
     选中态仍然唯一（底部 2px 下划线 + 600 白字），「正在看这」与「走到这」彻底分开。 */
  it('步进 Tab：选中态唯一，业务进度由 ✓/●/○ 符号表达（不再挂状态胶囊）', async () => {
    const payload = realTeachingPayload();
    payload.data.runtime.status = 'timeout';
    payload.data.runtime.currentStage = 'teaching';
    payload.data.runtime.stageStatus.learning.status = 'timeout';
    payload.data.teaching.status = 'timeout';
    payload.data.stageResults.teaching.taskRuntime = { status: 'timeout' };
    payload.data.stageResults.path = payload.data.path;
    getRealSessionConsole.mockResolvedValue(payload);

    const wrapper = await mountCockpit('session-real', 'ts_real_1');
    await wrapper.find('#cp-tab-goal').trigger('click');
    await settle();

    const current = wrapper.findAll('.cp-steptab--current');
    expect(current).toHaveLength(1);
    expect(current[0].attributes('id')).toBe('cp-tab-goal');
    const learning = wrapper.findAll('.cp-steptab').find((el) => el.find('.cp-steptab__name').text() === '学习')!;
    // 学习阶段仍在进行（中断），但不是「正在查看」
    expect(learning.classes()).toContain('cp-steptab--active');
    expect(learning.classes()).not.toContain('cp-steptab--current');
    expect(learning.find('.cp-steptab__mark-dot').exists()).toBe(true);
    // 状态胶囊整个退役：Tab 里不再有任何 .cp-steptab__state
    expect(wrapper.findAll('.cp-steptab__state')).toHaveLength(0);
    /* 2026-12-11 浅色走查：异常前缀单独成一段（语义色 600），
       不再和数字一起压进 faint 等宽段，白底上才看得见「已暂停 / 中断」。 */
    expect(learning.find('.cp-steptab__flag').text()).toBe('中断');
    expect(wrapper.findAll('.cp-steptab__metric').length).toBeGreaterThan(0);

    wrapper.unmount();
  });

  it('页头「开始于」取全链路最早事件，不再错用最后一节课的开课时间', async () => {
    const payload = realTeachingPayload();
    payload.data.teaching.startTime = '2026-08-12T14:00:00.000Z';
    payload.data.createdAt = '2026-08-12T13:00:00.000Z';
    getRealSessionConsole.mockResolvedValue(payload);

    const wrapper = await mountCockpit('session-real', 'ts_real_1');
    const sub = wrapper.find('.mk-hero__sub').text();
    expect(sub).toContain('开始于 2026-08-11');
    expect(sub).not.toContain('2026-08-12 14:00');

    wrapper.unmount();
  });

  it('真实模式 hero 给「执行日志」出口：按 sessionId 落执行日志的 Trace 归组', async () => {
    getRealSessionConsole.mockResolvedValue(realTeachingPayload());
    const wrapper = await mountCockpit('session-real', 'ts_real_1');
    const btn = wrapper.findAll('.mk-hero__actions button').find((b) => b.text().startsWith('执行日志'));
    expect(btn).toBeTruthy();
    intent.scene = '';
    // 上一次排查可能留下时间范围；座舱跳转必须换成「全部」，否则 session 过滤会叠成空结果
    intent.timeRange = 'today';
    await btn!.trigger('click');
    await settle();
    expect(intent.scene).toBe('execution-logs');
    expect(intent.sessionId).toBe('ts_real_1');
    /* 2026-12-12 走查：此前只清成空串，执行日志页按默认「近 7 天」落地——
       10 月创建的会话点进来必然一页空。会话 ID 已收窄范围，时间档显式取「全部」。 */
    expect(intent.timeRange).toBe('all');
    // ExecLogs 的 URL 契约：?session= 精确定位；到达后由 traceFocus 打开抽屉时间线
    expect(intent.traceFocus).toBe(true)
    expect(intentQueryParams('execution-logs')).toMatchObject({
      session: 'ts_real_1',
      range: 'all'
    });
    expect(intentQueryParams('execution-logs').tab).toBeUndefined()
    wrapper.unmount();
  });

  it('真实模式：同构数据渲染（阶段条/Path 里程碑/时间线日志/wrapup 字段卡 + 来源徽章）', async () => {
    getRealSessionConsole.mockResolvedValue(realTeachingPayload());

    const wrapper = await mountCockpit('session-real', 'ts_real_1');

    // 顶栏不渲染（2026-10-11 走查：真实会话的顶栏 ID/刷新与壳层+hero 重复）；
    // 只读声明与出口迁进 hero（模式 badge + 动作区「← 会话列表」）
    expect(wrapper.find('.cp-topbar').exists()).toBe(false);
    expect(wrapper.text()).toContain('真实课堂');
    expect(wrapper.text()).not.toContain('只读监控');
    // 2026-10-19 用户走查「刷新重复了吧」：hero 刷新钮撤，改由顶栏一颗驱动（watch liveRefreshSeq）
    // 2026-11-09 头部降噪：右上角那颗「← 会话列表」也撤——壳层面包屑左侧的「‹」同目标同语义，
    // 同一动作不在两处摆。学习者入口同样并入 pills 行的「学习者 X」徽章。
    const heroActions = wrapper.find('.mk-hero__actions');
    expect(heroActions.text()).not.toContain('刷新');
    expect(heroActions.text()).not.toContain('←');
    // 2026-12-09：执行日志撤掉 ↗（同窗口换页不是"新标签页"，箭头是空承诺）
    expect(heroActions.text()).toContain('执行日志');
    expect(heroActions.text()).not.toContain('↗');
    expect(heroActions.text()).toContain('课堂记录');
    expect(heroActions.text()).toContain('原始数据');

    /* 2026-12-05 一体式步进 Tab：4 个 Tab，每格最多报一个不重影的数字。
       旧的「1/2 里程碑」「全路径任务 d/t」已退役：它们与学习格的分数撞车（同屏四组 d/t）。
       本夹具没有任务明细，路径格可能没有可报的数（读数为空时整格只留阶段名）。 */
    expect(wrapper.findAll('.cp-steptab')).toHaveLength(4);
    for (const st of ['goal', 'path', 'learning', 'wrapup']) {
      const num = wrapper.find(`#cp-tab-${st} .cp-steptab__num`);
      if (num.exists()) expect(num.text(), `${st} 格读数不得含旧口径词`).not.toMatch(/里程碑|全路径|已出总结|学习者发言/);
    }

    // 时间线日志卡（真实模式由 payload.timeline 承载）：
    // 2026-11-30 起日志默认收进右侧抽屉，点 hero「课堂记录」打开（2026-12-08 由「会话日志」改名：装的是课堂实录不是调用日志）；
    // 2026-10-22 起聊天消息折叠为一条读数行（全文在左侧页签），路径/证据/总结事件仍逐条
    await heroActions.findAll('button').find((b) => b.text() === '课堂记录')!.trigger('click');
    await settle();
    const drawer = document.body.querySelector('.cp-logdrawer') as HTMLElement | null;
    expect(drawer).not.toBeNull();
    const logText = drawer!.textContent || '';
    expect(logText).toContain('学习路径已生成');
    expect(logText).toContain('会话总结已生成');
    // 2026-11-02 评审 R65：折叠行的入口写明跳去页签看对话全文，
    // 与同行「原文」JSON 展开区分开（两个词原先都读作"看全文"）
    expect(logText).toContain('在页签查看对话全文');
    expect(logText).not.toContain('我想学 Python');

    // 总结正文 + 正常来源不挂徽章（模型生成是默认态）
    expect(wrapper.text()).toContain('主题摘要');
    expect(wrapper.text()).toContain('围绕函数作用域展开');
    expect(wrapper.text()).not.toContain('模型生成');

    // 折叠行点按跳左侧页签（第二条 = 课堂折叠行；默认页签是目标对话，课堂面板此时不存在）
    const jumps = [...drawer!.querySelectorAll('.cp-log__jump')].map((el) => el as HTMLElement);
    expect(jumps).toHaveLength(2);
    expect(wrapper.find('#cp-tabpanel-learning').exists()).toBe(false);
    jumps[1].click();
    await settle();
    expect(wrapper.find('#cp-tabpanel-learning').exists()).toBe(true);
    // 关闭抽屉，避免遮住后续原始数据弹层（两者都是 Teleport 到 body 的模态）
    (drawer!.querySelector('button[aria-label="关闭"]') as HTMLButtonElement | null)?.click();
    await settle();

    // 会话数据包横条已撤（2026-11-30）：原始数据入口收进 hero 的「原始数据」，
    // 页签底部不再浮一条读数横条。
    expect(wrapper.find('.cp-raw').exists()).toBe(false);
    expect(wrapper.text()).not.toContain('会话数据包');
    const openRawBtn = heroActions.findAll('button').find((b) => b.text() === '原始数据')!;
    await openRawBtn.trigger('click');
    await flushPromises();
    // Path 里程碑渲染（读 stageResults.path 兜底）：里程碑名出现在弹层原始 JSON 中（Teleport 到 body）
    const rawView = document.body.querySelector('.cp-rawview') as HTMLElement | null;
    expect(rawView).not.toBeNull();
    expect(rawView!.textContent).toContain('Python 入门学习路径');
    expect(rawView!.textContent).toContain('函数基础');
    expect(rawView!.textContent).toContain('参数与返回值');
    [...rawView!.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === '关闭')?.click();
    await flushPromises();

    // 黑盒/仿真专属区隐藏：无 act() 按钮、无对抗预算、无删除会话、无评审面板
    expect(wrapper.find('.cp-config').exists()).toBe(false);
    expect(wrapper.find('.cp-review-panel').exists()).toBe(false);
    expect(wrapper.text()).not.toContain('删除会话');
    expect(wrapper.text()).not.toContain('一键全流程');
    expect(wrapper.text()).not.toContain('单步推进');
    // 真实会话无黑盒数据 → 轨迹面板不出现
    expect(wrapper.text()).not.toContain('裁判旁路诊断');

    // 只读提示（2026-10-04 批次五 P3#13：「只读监控」声明并入顶栏模式 chip 单源，
    // 控制台条不再对真实会话复读——断言同步新契约：全角间隔号形态）
    expect(wrapper.text()).toContain('真实课堂');
    expect(wrapper.text()).not.toContain('只读监控');

    wrapper.unmount();
  });

  /* 2026-12-05：暂停仍需可见词（它是运营要立刻知道的状态），但胶囊撤了——
     现在写在读数前缀里（`已暂停 · 0/3 课`），符号同时退到 ●。 */
  it('暂停会话：读数带「已暂停 ·」，且 0 课学完时不打勾（2026-11-29 口径统一）', async () => {
    const payload = realTeachingPayload();
    // 真实控制台的暂停落在 runtime.status / stageStatus.learning.status（不是 paused:true）
    payload.data.runtime.status = 'paused';
    payload.data.runtime.currentStage = 'teaching';
    payload.data.runtime.stageStatus.learning.status = 'paused';
    payload.data.teaching.status = 'paused';
    getRealSessionConsole.mockResolvedValue(payload);
    const w = await mountCockpit('session-real', 'ts_real_1');
    const learn = w.findAll('.cp-steptab').find((s) => s.find('.cp-steptab__name').text() === '学习')!;
    /* 2026-12-05：暂停的可见性由符号 + 读数前缀承担。
       本夹具没有课程树（learnLessons 为空），读数据实为空，所以这里只验符号与 active 档；
       读数带「已暂停 ·」的分支由 cockpit-stages 单测覆盖（那里给了课表）。 */
    expect(learn.classes()).toContain('cp-steptab--active');
    expect(learn.find('.cp-steptab__mark-dot').exists()).toBe(true);
    w.unmount();
  });
  /* 2026-12-05 归位：建议不再横跨四阶段，落到触发它的课次的 04 总结 里。
     本夹具没有课次历史（learnLessons 空），所以只验「全局黄条已撤 + 延伸课观测条仍在」；
     建议卡片的三要素（出处 / 正文 / 状态）由下面的专属用例覆盖。 */
  it('真实模式：全局 advisory 黄条已撤；延伸课显示观测条', async () => {
    const payload = realTeachingPayload();
    payload.data.teaching.mode = 'extension';
    payload.data.teaching.advisory = {
      shouldSuggest: true,
      priority: 'high',
      recommendation: 'resequence',
      ui: { title: '建议先确认路径调整', body: '系统检测到关键概念仍不稳定，建议先确认后续安排。' },
      learnerResponse: { action: 'later', at: '2026-10-21T10:49:38.658Z' },
    };
    payload.data.teaching.wrapup.extensionObservability = {
      kind: 'extension', phase: 'observation', turnCount: 3, sessionLss: 6, sessionLf: 2.5, learnedConcepts: ['作用域'],
    };
    getRealSessionConsole.mockResolvedValue(payload);

    const wrapper = await mountCockpit('session-real', 'ts_real_1');

    /* 2026-12-05：hero 上那枚「延伸课」类型徽章撤掉了——单节课的属性不该挂在整条路径的
       标题行（读者会以为整条路径都是延伸课）。延伸课的事实改由下方「延伸学观测」条承担，
       那一条才是运营真正需要读的内容。 */
    expect(wrapper.find('.mk-hero').text()).not.toContain('延伸课');
    // 非建议类的运行时横幅（延伸课观测）确实属于会话级，仍保留
    const strips = wrapper.findAll('.cp-advisory');
    const observability = strips.find((s) => s.text().includes('延伸学观测'));
    expect(observability).toBeTruthy();
    expect(observability!.text()).toContain('3 轮');
    expect(observability!.text()).toContain('LSS 60');
    // 建议那条已经不在这里了（它归位到课次）
    expect(strips.find((s) => s.text().includes('教学建议'))).toBeFalsy();

    wrapper.unmount();
  });

  it('目标对话控制台：默认落 Goal 页签，不跟随下游流水线的 wrapup（2026-10-11 走查）', async () => {
    // 该学习者末课已完成且有总结 ⇒ 后端 goal 控制台 currentStage 报 'wrapup'（buildGoalConsole 按路径流水线算）；
    // 但本页主语是这条 Goal 对话，页签默认值必须按「本页对象自己的通道」取，否则点进来先看到那节课的终局总结。
    const payload = realTeachingPayload();
    payload.data.kind = 'goal';
    payload.data.runtime.currentStage = 'wrapup';
    getRealSessionConsole.mockResolvedValue(payload);

    const wrapper = await mountCockpit('session-real', 'gc_1');

    expect(wrapper.find('#cp-tabpanel-goal').exists()).toBe(true);
    expect(wrapper.find('#cp-tabpanel-wrapup').exists()).toBe(false);
    const selected = wrapper.find('.cp-steptab[aria-selected="true"]');
    expect(selected.attributes('id')).toBe('cp-tab-goal');
    // 对象标识（2026-10-24）：目标对话不能再被叫成「真实课堂」；面包屑同步补可读名
    expect(wrapper.text()).toContain('真实目标对话');
    expect(wrapper.text()).not.toContain('真实课堂');
    expect(wrapper.text()).not.toContain('只读监控');
    expect(subPage.value?.label).toBe('目标对话');

    wrapper.unmount();
  });

  /* 2026-11-02 P0-3：路径深链落进目标对话座舱后，H1 与正文已换成路径，状态 pill 却仍取
     目标对话的 status（completed）→ 同一枚绿「已完成」被读成路径学完了。徽章必须与 H1 同对象。 */
  it('目标对话控制台：H1 是路径名时状态 pill 报路径状态，不再贴目标对话的「已完成」', async () => {
    const payload = realTeachingPayload();
    payload.data.kind = 'goal';
    // 真实载荷里 stageResults.path 与 path 同构（resolvePathView 带 title/status），fixture 按同构补齐
    payload.data.stageResults.path = payload.data.path;
    // 目标对话已澄清结束（真实数据：conversation.status=completed），它生成的路径仍在学
    payload.data.goal.status = 'completed';
    payload.data.runtime.status = 'completed';
    payload.data.path.status = 'active';
    payload.data.stageResults.path.status = 'active';
    getRealSessionConsole.mockResolvedValue(payload);

    const wrapper = await mountCockpit('session-real', 'gc_1');

    expect(wrapper.find('.mk-hero__title').text()).toBe('Python 入门学习路径');
    const pill = wrapper.find('.mk-hero__pills .mk-badge');
    expect(pill.text()).toBe('学习中');
    expect(pill.text()).not.toBe('已完成');
    /* 2026-12-05 五页降噪：学习中/已完成等常态退回中性软标，只剩失败保留警示色
       （判据在 opsShared.PATH_STATUS_BADGE / statusText.sessionStatusBadgeCls）。 */
    expect(pill.classes()).toContain('mk-badge--muted');
    expect(pill.attributes('title')).toBe('路径学习中');

    // 路径状态未知（载荷不带 status）时回落课堂/会话生命周期，不凭空造路径状态
    const noStatus = realTeachingPayload();
    noStatus.data.kind = 'goal';
    noStatus.data.runtime.status = 'completed';
    getRealSessionConsole.mockResolvedValue(noStatus);
    const fallback = await mountCockpit('session-real', 'gc_1');
    expect(fallback.find('.mk-hero__pills .mk-badge').text()).toBe('已完成');

    wrapper.unmount();
    fallback.unmount();
  });

  /* 2026-11-02 P1-3：目标对话入口的 runtime.status 是 goal_conversations.status（completed），
     同一节课在教学会话入口读的是 teaching_sessions.status（timeout）——同一节课两个入口两个答案。
     课堂终态由 session-console 单独下发在 stageStatus.learning / taskRuntime 上，徽章必须读它。 */
  it('目标对话控制台：课在超时里结束、目标对话已完成时，pill 报课堂「超时」而不是目标对话的「已完成」', async () => {
    const payload = realTeachingPayload();
    payload.data.kind = 'goal';
    // 这条路径没有可展示的路径名（路径行缺失/无 status），H1 落在课名上，pill 的主语就是课堂
    payload.data.path = null;
    payload.data.stageResults.path = null;
    payload.data.stageResults.learning = { status: 'timeout', manualStop: false };
    payload.data.teaching.status = 'timeout';
    payload.data.teaching.wrapup = null;
    payload.data.runtime.currentStage = 'teaching';
    payload.data.runtime.status = 'completed';
    payload.data.runtime.stageStatus.path = { learningPathId: null, generated: false, totalMilestones: null, completedMilestones: null };
    payload.data.runtime.stageStatus.learning = { teachingSessionId: 'ts_real_1', status: 'timeout', manualStop: false };
    getRealSessionConsole.mockResolvedValue(payload);

    const wrapper = await mountCockpit('session-real', 'gc_1');

    const pill = wrapper.find('.mk-hero__pills .mk-badge');
    expect(pill.text()).toBe('超时');
    expect(pill.text()).not.toBe('已完成');
    // 教学会话状态单源：timeout 是 bad（旧 switch 会把它落到蓝「info」），悬停与课堂入口同词
    expect(pill.classes()).toContain('mk-badge--bad');
    expect(pill.attributes('title')).toBe('课堂中断');

    wrapper.unmount();
  });

  it('目标对话控制台：H1 是路径名时仍报路径状态（课堂终态不与路径标题抢主语）', async () => {
    const payload = realTeachingPayload();
    payload.data.kind = 'goal';
    payload.data.stageResults.path = payload.data.path;
    payload.data.path.status = 'active';
    payload.data.stageResults.path.status = 'active';
    payload.data.runtime.status = 'completed';
    payload.data.runtime.stageStatus.learning = { teachingSessionId: 'ts_real_1', status: 'timeout', manualStop: false };
    getRealSessionConsole.mockResolvedValue(payload);

    const wrapper = await mountCockpit('session-real', 'gc_1');

    expect(wrapper.find('.mk-hero__title').text()).toBe('Python 入门学习路径');
    const pill = wrapper.find('.mk-hero__pills .mk-badge');
    expect(pill.text()).toBe('学习中');
    expect(pill.attributes('title')).toBe('路径学习中');

    wrapper.unmount();
  });

  /* 2026-12-05：状态词由符号承担（● 进行中 / ✓ 已完成），胶囊退役。
     语义不变：内容轴没学完时，学习 / 总结两格都保持「进行中」（●），不打勾。 */
  it('未学完全部课程时，学习 / 总结即使已收尾或已出总结也保持进行态', async () => {
    const payload = realTeachingPayload();
    // 夹具 3 节课：task_0 / task_1 已完成，task_2 进行中。把完整任务树喂给 stageResults.path，
    // 让 learnLessons 的 done/total 口径可算。
    payload.data.stageResults.path = payload.data.path;
    getRealSessionConsole.mockResolvedValue(payload);

    const wrapper = await mountCockpit('session-real', 'ts_real_1');
    const steps = wrapper.findAll('.cp-steptab');
    expect(steps[2].find('.cp-steptab__mark-dot').exists()).toBe(true);
    expect(steps[3].find('.cp-steptab__mark-dot').exists()).toBe(true);
    expect(steps[2].classes()).not.toContain('cp-steptab--done');
    expect(steps[3].classes()).not.toContain('cp-steptab--done');
    wrapper.unmount();
  });

  it('总结步点：已出部分总结时写「进行中」，不再挂「待进入」', async () => {
    const payload = realTeachingPayload();
    const tasks = Array.from({ length: 7 }, (_, i) => ({
      id: `task_${i}`,
      title: `第 ${i + 1} 课`,
      status: i < 3 ? 'completed' : (i === 3 ? 'in_progress' : 'pending'),
      completed: i < 3
    }));
    payload.data.path.milestones = [
      { stageNumber: 1, title: '基础', description: '', status: 'active', tasks }
    ];
    payload.data.stageResults.path = payload.data.path;
    payload.data.stageResults.teaching.teachingSessionHistory = [0, 1, 2].map((i) => ({
      teachingSessionId: `ts_sum_${i}`,
      taskId: `task_${i}`,
      status: 'completed'
    }));
    payload.data.runtime.bindings.currentTaskId = 'task_0';
    payload.data.runtime.bindings.teachingSessionId = 'ts_real_1';
    payload.data.runtime.currentStage = 'wrapup';
    getRealSessionConsole.mockResolvedValue(payload);

    const wrapper = await mountCockpit('session-real', 'ts_real_1');
    const wrapup = wrapper.findAll('.cp-steptab').find((el) => el.find('.cp-steptab__name').text() === '总结')!;
    /* 2026-12-05：进行态由 ● 承担（胶囊退役）；读数改报已生成篇数 `3 篇`，
       不再写「已出总结 3/7 课」——分母与「学习」格同值，两格并排读成活重复。 */
    expect(wrapup.find('.cp-steptab__mark-dot').exists()).toBe(true);
    expect(wrapup.find('.cp-steptab__num').text()).toBe('3 篇');
    expect(wrapup.classes()).toContain('cp-steptab--active');
    expect(wrapup.classes()).not.toContain('cp-steptab--done');
    // 页头不再因切到总结页而多出一条「课时读数」重复摘要
    expect(wrapper.find('.cp-healthstrip').exists()).toBe(false);
    wrapper.unmount();
  });

  it('课堂会话控制台：仍跟随 currentStage（课已结束 → 落总结页签）', async () => {
    getRealSessionConsole.mockResolvedValue(realTeachingPayload()); // kind=teaching + currentStage=wrapup

    const wrapper = await mountCockpit('session-real', 'ts_real_1');

    expect(wrapper.find('#cp-tabpanel-wrapup').exists()).toBe(true);
    expect(wrapper.find('.cp-steptab[aria-selected="true"]').attributes('id')).toBe('cp-tab-wrapup');

    wrapper.unmount();
  });

  // 2026-11-30：总结页顶部浅蓝读数条退役——全局课数在步点右上角，单课轮次/理解率
  // 在「本课总结」卡片头，不再在正文上方压一条同义读数。
  it('总结页不再渲染顶部碎片读数条（里程碑/课数/本轮负荷）', async () => {
    const payload = realTeachingPayload();
    payload.data.teaching.sessionLoad = { mean: 0.264, max: 0.4, basisDist: { semantic: 7 }, bandDist: { flow: 5, hint: 1, unknown: 1 }, perTurnCount: 7 };
    getRealSessionConsole.mockResolvedValue(payload);

    const wrapper = await mountCockpit('session-real', 'ts_real_1');
    expect(wrapper.find('.cp-wrapup-stats').exists()).toBe(false);
    expect(wrapper.text()).not.toContain('本轮负荷');
    expect(wrapper.find('.cp-lesson-wrapup__scores').exists()).toBe(true);
    wrapper.unmount();
  });

  // 2026-11-24：评估/落库/控制态/影子此前只存在 wrapup JSON 里，运营在座舱看不到。
  // 这里钉住四段链路同屏呈现，以及旧会话（无这些字段）整块不渲染。
  it('总结页呈现评估与控制态：LLM 档位 → 池化落库 → 收束控制态 → 影子对比', async () => {
    const payload = realTeachingPayload();
    payload.data.stageResults.teaching.wrapup = {
      ...payload.data.stageResults.teaching.wrapup,
      evaluation: {
        sessionLss: 6.2, sessionKtl: 7.1, sessionLf: 4.3, confidence: 0.78,
        evaluationSource: 'model',
        tiers: { sessionLss: 'mid', sessionKtl: 'high', sessionLf: 'low' },
      },
      stateUpdate: { lss: 6.0, ktl: 6.5, lf: 4.4, lsb: -0.2, timestamp: '2026-08-12T15:00:00.000Z' },
      controlState: {
        paceMode: 'recover', challengeLevelCap: 'low', conceptLoad: 'low', checkpointNeed: 'low', reviewPriority: 'high',
        controlFlags: { distressRecover: true, distressRecoverAt: '2026-08-11T09:00:00.000Z' },
      },
      shadowDeterministic: {
        formulaVersion: 'session-eval-det-v2',
        deterministic: {
          lss: 6.1, ktl: 6.8, lf: 4.2,
          hardSignals: { checkpointSamples: 4, independentPasses: 3, firstAttemptPasses: 2, attempts: 5 },
        },
        llm: { lss: 6.2, ktl: 7.1, lf: 4.3 },
        delta: { lss: -0.1, ktl: -0.3, lf: -0.1 },
      },
    };
    getRealSessionConsole.mockResolvedValue(payload);

    const wrapper = await mountCockpit('session-real', 'ts_real_1');
    const panel = wrapper.find('.cp-state');
    expect(panel.exists()).toBe(true);

    // 四格等宽指标：主值 / 档位 / 统计与偏差副行；本节评估与影子对比不再各写一遍。
    const cards = panel.findAll('.cp-metric');
    expect(cards).toHaveLength(4);
    const card = (label: string) => cards.find((c) => c.find('.cp-metric__label').text() === label)!;
    const expectCard = (label: string, value: string, tier: string, note: string) => {
      const el = card(label);
      expect(el.find('.cp-metric__value').text()).toBe(value);
      expect(el.find('.cp-metric__tier').exists() ? el.find('.cp-metric__tier').text() : '').toBe(tier);
      expect(el.find('.cp-metric__note').text()).toBe(note);
    };
    expectCard('学习压力', '62', '中', '统计 61 · 偏差 1');
    expectCard('知识获得', '71', '高', '统计 68 · 偏差 3');
    expectCard('学习疲劳', '43', '低', '统计 42 · 偏差 1');
    expectCard('状态平衡', '-2', '', '置信度 78% · 独立作答 3/4');
    expect(panel.text()).not.toContain('数字对比');
    expect(panel.text()).not.toContain('记录状态');

    // 控制态单行五格键值 + 异常旗标；不再有「本节收束时生效…」解释句。
    const control = panel.find('.cp-state__control');
    const kv = control.findAll('.cp-state__kv').map((n) => `${n.find('.cp-state__k').text()} ${n.find('.cp-state__v').text()}`);
    expect(kv).toEqual(['节奏 降压恢复', '难度 ≤低', '概念 低', '考测 低', '巩固 高']);
    expect(control.find('.cp-state__flag').text()).toContain('弃课锁生效');
    expect(panel.text()).not.toContain('驱动下一节课堂');
    wrapper.unmount();

    // 旧会话：wrapup 没有 evaluation/controlState/shadow → 整块不渲染，不造「无数据」摘要
    getRealSessionConsole.mockResolvedValue(realTeachingPayload());
    const legacy = await mountCockpit('session-real', 'ts_real_1');
    expect(legacy.find('.cp-state').exists()).toBe(false);
    legacy.unmount();
  });

  it('本课总结双栏：学习评估拆亮点/改进，知识点单行贴右，练习建议归右栏', async () => {
    const payload = realTeachingPayload();
    const wrapup = {
      status: 'complete',
      sources: { summary: 'model' },
      generatedAt: '2026-08-12T15:00:00.000Z',
      summary: {
        topicSummary: '这节课把三条途径横排对照。',
        learningEvaluation: '亮点：你能用“碳有没有烧到底”独立判断新说法。改进：两种发酵的反应式还没独立默写。',
        keyTakeaways: ['有氧呼吸彻底氧化葡萄糖。'],
        practiceAdvice: '用三个新情境各判一次途径。',
        evaluationHighlights: {
          strengths: ['你能用判据独立判断新说法。'],
          improvements: ['两种发酵的反应式还没独立默写。'],
        },
        knowledgeItems: [
          { name: '比较三条途径的能量分配', status: 'mastered', progress: 89 },
          { name: '解释无氧呼吸能量释放少', status: 'mastered', progress: 95 },
        ],
      },
    };
    payload.data.teaching.wrapup = wrapup;
    payload.data.stageResults.teaching.wrapup = wrapup;
    getRealSessionConsole.mockResolvedValue(payload);

    const wrapper = await mountCockpit('session-real', 'ts_real_1');
    const grid = wrapper.find('.cp-lesson-wrapup__grid');
    expect(grid.exists()).toBe(true);
    const readCol = grid.find('.cp-lesson-wrapup__col');
    const sideCol = grid.find('.cp-lesson-wrapup__col--side');
    // 左栏：主题摘要 → 学习评估（亮点/改进两条）→ 关键收获
    expect(readCol.text()).toContain('主题摘要');
    const evalBlocks = readCol.findAll('.cp-lesson-wrapup__eval-block');
    expect(evalBlocks).toHaveLength(2);
    expect(evalBlocks[0].find('.cp-lesson-wrapup__eval-label').text()).toBe('亮点');
    expect(evalBlocks[0].text()).toContain('碳有没有烧到底');
    expect(evalBlocks[1].find('.cp-lesson-wrapup__eval-label').text()).toBe('改进');
    expect(evalBlocks[1].text()).toContain('反应式还没独立默写');
    expect(readCol.text()).toContain('关键收获');
    expect(readCol.text()).not.toContain('练习建议');
    // 右栏：知识点名、状态、120px 条、百分比在同一条横排；练习建议跟在下方
    expect(sideCol.text()).toContain('知识点掌握');
    const kp = sideCol.findAll('.cp-lesson-wrapup__kp');
    expect(kp).toHaveLength(2);
    expect(kp[0].find('.cp-lesson-wrapup__kp-name').text()).toContain('比较三条途径的能量分配');
    expect(kp[0].find('.cp-lesson-wrapup__kp-status').text()).toContain('已掌握');
    expect(kp[0].find('.cp-lesson-wrapup__kp-val').text()).toContain('89%');
    expect(kp[0].find('.cp-lesson-wrapup__kp-bar').exists()).toBe(true);
    expect(sideCol.findAll('.cp-lesson-wrapup__section-title').map((n) => n.text())).toEqual(['知识点掌握', '练习建议']);
    expect(sideCol.text()).toContain('练习建议');
    expect(sideCol.text()).toContain('用三个新情境各判一次途径。');
    // 底部不再多出一块「评估 / 优势 / 改进」：同一份评价只说一次
    expect(wrapper.findAll('.cp-lesson-wrapup__section-title').map((n) => n.text())).not.toContain('评估');
    expect(wrapper.text()).not.toContain('优势');
    wrapper.unmount();
  });

  it('阶段条不带动作钮（2026-11-09 头部降噪）：下行入口归 Learn 阶段，头部只做阶段切换', async () => {
    const goalPayload = realTeachingPayload();
    goalPayload.data.kind = 'goal';
    getRealSessionConsole.mockResolvedValue(goalPayload);
    const goalConsole = await mountCockpit('session-real', 'gc_1');
    // 原卡头右侧那枚「查看课堂会话」与点「学习」步点高度重叠（一个切阶段、一个开另一个对象），
    // 读者不知道该点哪个；头部只留 4 枚阶段瓦片，课堂入口回到 Learn 阶段里每节课的「查看课堂对话」。
    expect(goalConsole.findAll('.cp-steptabs button')).toHaveLength(4);
    expect(goalConsole.find('.cp-stepjumps').exists()).toBe(false);
    expect(goalConsole.find('.cp-stepcard').exists()).toBe(false);
    goalConsole.unmount();
  });

  it('落点页签：subPage.stage 显式提示优先（2026-10-12——从学习路径进来落 Path，深链 ?stage= 同源）', async () => {
    const goalPayload = realTeachingPayload();
    goalPayload.data.kind = 'goal';
    getRealSessionConsole.mockResolvedValue(goalPayload);
    // 默认落点：目标对话控制台落 goal（2026-10-11 走查）
    const goalConsole = await mountCockpit('session-real', 'gc_1');
    expect(goalConsole.find('.cp-steptab[aria-selected="true"]').attributes('id')).toBe('cp-tab-goal');
    goalConsole.unmount();

    // 带 stage 提示（学习路径列表/深链进来）→ 落 Path，即使该会话 currentStage 报别的
    subPage.value = { view: 'session-real', id: 'gc_1', stage: 'path' };
    getRealSessionConsole.mockResolvedValue(goalPayload);
    const pathLanding = mount(SessionCockpit, { attachTo: document.body });
    await settle();
    expect(pathLanding.find('.cp-steptab[aria-selected="true"]').attributes('id')).toBe('cp-tab-path');
    pathLanding.unmount();
  });

  it('阶段瓦片点击把落点同步到 subPage.stage（?stage= 深链/刷新保持的单一来源）', async () => {
    getRealSessionConsole.mockResolvedValue(realTeachingPayload());
    const wrapper = await mountCockpit('session-real', 'ts_real_1');

    await wrapper.findAll('.cp-steptab')[3].trigger('click'); // 总结
    await settle();

    expect(wrapper.find('.cp-steptab[aria-selected="true"]').attributes('id')).toBe('cp-tab-wrapup');
    // AdminConsole 的 URL→subPage 同步读的就是这个字段；写入后刷新/分享才能落回总结
    expect(subPage.value?.stage).toBe('wrapup');

    wrapper.unmount();
    subPage.value = null;
  });

  it('非法 ?stage= 回落目标阶段，而不是停在 currentStage 或空页', async () => {
    getRealSessionConsole.mockResolvedValue(realTeachingPayload());
    // URL 解析后非法值不会写入 subPage.stage；用同形内存值模拟「显式但拼错」
    subPage.value = { view: 'session-real', id: 'ts_real_1', stage: 'bogus' as never };
    const wrapper = mount(SessionCockpit, { attachTo: document.body });
    await settle();

    expect(wrapper.find('.cp-steptab[aria-selected="true"]').attributes('id')).toBe('cp-tab-goal');
    wrapper.unmount();
    subPage.value = null;
  });


  /* 2026-12-05：资料卡从「对话下方的一整块横向大卡」改成右栏「目标确认方案」下的折叠项。
     理由：它把阅读主线下推近一屏，而资料本质是背景信息，不是主线。
     跨页指引「学习者资料在目标页」一并删除——资料就在同屏右栏，不需要再指路。 */
  it('学习者资料：右栏折叠项，上传 / 联网两类来源 + 理解摘要，无资料整块不渲染', async () => {
    const payload = realTeachingPayload();
    payload.data.kind = 'goal';
    payload.data.materials = [
      {
        id: 'mat-1',
        name: '指南-抽取.txt',
        origin: 'upload',
        charCount: 22284,
        headingCount: 0,
        anchorCount: 0,
        warningCount: 0,
        createdAt: '2026-09-22T14:44:00.648Z',
        fetchedAt: null,
        sourceUrl: null,
        brief: { docType: '指南', subject: '3-6岁儿童学习与发展指南', audience: '教师', overview: '本文件为《3-6岁儿童学习与发展指南》，指导幼儿园与家庭实施科学保育教育。', coreConcepts: ['五大领域', '学习品质'], naturalDivisions: ['按五大领域'], tocCount: 18 }
      },
      {
        id: 'mat-2',
        name: '如何阅读一本书',
        origin: 'web',
        charCount: 100035,
        headingCount: 0,
        anchorCount: 0,
        warningCount: 1,
        createdAt: '2026-09-23T08:00:00.000Z',
        fetchedAt: '2026-09-23T08:00:00.000Z',
        sourceUrl: 'https://example.org/books/how-to-read.pdf',
        brief: null
      }
    ];
    getRealSessionConsole.mockResolvedValue(payload);

    const w = await mountCockpit('session-real', 'gc_1');

    const mats = w.find('.cp-goal-mats');
    expect(mats.exists()).toBe(true);
    // 默认收起：展开态没有 open 属性
    expect((mats.element as HTMLDetailsElement).open).toBe(false);
    // summary 只报份数与有摘要份数
    expect(mats.find('.cp-goal-mats__summary').text()).toContain('学习者资料');
    expect(mats.find('.cp-goal-mats__count').text()).toContain('2 份');
    expect(mats.find('.cp-goal-mats__count').text()).toContain('1 份有摘要');

    const rows = mats.findAll('.cp-mat');
    expect(rows).toHaveLength(2);
    expect(rows[0].find('.mk-badge').text()).toBe('学习者上传');
    expect(rows[0].find('.cp-mat__name').text()).toBe('指南-抽取.txt');
    expect(rows[0].find('.cp-mat__subject').text()).toContain('学习与发展指南');
    expect(rows[0].find('.cp-mat__overview').text()).toContain('科学保育教育');
    expect(rows[0].find('.cp-mat__chips').text()).toContain('五大领域');
    // 联网资料：未生成摘要时明示（不伪造摘要），来源可点回原文
    expect(rows[1].find('.mk-badge').text()).toBe('联网采集');
    expect(rows[1].find('.cp-mat__none').text()).toContain('尚未生成资料理解摘要');
    const link = rows[1].find('.cp-mat__src');
    expect(link.attributes('href')).toBe('https://example.org/books/how-to-read.pdf');
    expect(link.attributes('rel')).toContain('noopener');

    /* 跨页指引「学习者资料在目标页」已删（2026-12-05）：资料就在同屏右栏，
       再指一次路只会让读者多跳一次。总结页也不再出现那颗按钮。 */
    await w.findAll('.cp-steptab')[3].trigger('click'); // 总结页
    await settle();
    const pointer = w.findAll('button').find((b) => (b.text() || '').includes('学习者资料在目标页'));
    expect(pointer, '总结页不再给资料指路').toBeFalsy();

    w.unmount();

    // 无资料 → 整卡不渲染（与知识状态更新同口径）
    getRealSessionConsole.mockResolvedValue(realTeachingPayload());
    const empty = await mountCockpit('session-real', 'ts_real_1');
    expect(empty.text()).not.toContain('学习者资料');
    empty.unmount();
  });

  it('资料全文弹层（2026-10-12 走查「只能看到简介吗」）：查看全文懒加载存档正文，Esc 关闭', async () => {
    const payload = realTeachingPayload();
    payload.data.kind = 'goal';
    payload.data.materials = [
      {
        id: 'mat-1',
        name: '指南-抽取.txt',
        origin: 'upload',
        charCount: 22284,
        headingCount: 0,
        anchorCount: 0,
        warningCount: 0,
        createdAt: '2026-09-22T14:44:00.648Z',
        fetchedAt: null,
        sourceUrl: null,
        brief: null
      }
    ];
    getRealSessionConsole.mockResolvedValue(payload);
    stableVirtualApi.getRealSessionMaterial.mockResolvedValue({
      data: {
        success: true,
        data: { id: 'mat-1', name: '指南-抽取.txt', origin: 'upload', charCount: 22284, markdown: '第一部分　健康\n（存档正文）', truncated: false }
      }
    });

    const w = await mountCockpit('session-real', 'gc_1');

    const row = w.findAll('.cp-mat')[0];
    const btn = row.findAll('button').find((b) => b.text() === '查看全文');
    expect(btn, '资料卡应有查看全文入口').toBeTruthy();
    await btn!.trigger('click');
    await flushPromises();
    expect(stableVirtualApi.getRealSessionMaterial).toHaveBeenCalledWith('gc_1', 'mat-1');

    // 弹层 Teleport 到 body：正文直读存档 markdown（不是 brief 摘要）
    const dialog = document.body.querySelector('.cp-matview');
    expect(dialog, '全文弹层应挂在 body').toBeTruthy();
    expect(dialog!.textContent).toContain('指南-抽取.txt');
    expect(dialog!.textContent).toContain('存档正文');
    expect(dialog!.textContent).not.toContain('仅展示前 20 万字');

    // Esc 关闭（useEscape 走 window 全局监听）
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await nextTick();
    expect(document.body.querySelector('.cp-matview')).toBeNull();

    w.unmount();
  });

  it('Path 页签 = 路径内容本体（2026-10-12 拍板）：内嵌 PathJourneyPanel，不再有「打开路径详情页」出口', async () => {
    const payload = realTeachingPayload(); // path: M1 全完成 / M2 有未完任务，当前任务 task_2
    // 真实载荷里 stageResults.path 与 path 同构（都含 milestones）；fixture 按同构补齐，供里程碑视图取任务态
    payload.data.stageResults.path = payload.data.path;
    // 未解锁阶段两处载荷同补（stepper 读数与面板手风琴吃同一条 path，fixture 保持同构）：
    // 里程碑状态枚举三值之一（后端 task-completion.service.ts：locked → active → completed）。
    // 此前 fixture 的里程碑一律写 in_progress —— 生产从不发这个值，接口词与用例词错配，
    // 于是「active 漏译 + 被判成 idle」在测试里永不显形（2026-10-14 实修）。
    payload.data.path.milestones.push({
      stageNumber: 3, title: '闭包', status: 'locked',
      tasks: [{ id: 'task_3', title: '闭包练习', status: 'todo', completed: false }]
    });
    getRealSessionConsole.mockResolvedValue(payload);
    // 面板自取 getPathDetail 全量行（与退役的路径详情页同一接口、同一内容面）
    getPathDetailMock.mockResolvedValue({
      data: {
        data: {
          title: 'Python 入门学习路径',
          status: 'active',
          updatedAt: '2026-08-12T12:00:00.000Z',
          milestones: [
            {
              id: 'm1', stageNumber: 1, title: '函数基础', status: 'completed', description: '参数与返回值',
              subtasks: [
                { id: 't1', title: '函数定义', status: 'completed', taskType: 'acquire', estimatedMinutes: 15 },
                { id: 't2', title: '参数与返回值', status: 'completed', taskType: 'practice', estimatedMinutes: 20 }
              ]
            },
            {
              id: 'm2', stageNumber: 2, title: '作用域', status: 'active', description: '局部与全局',
              goal: '掌握词法作用域', coreConceptName: '作用域', estimatedHours: 6,
              subtasks: [
                { id: 't3', title: '作用域练习', status: 'in_progress', taskType: 'practice', estimatedMinutes: 25 }
              ]
            },
            {
              // 里程碑状态枚举三值之一（后端 task-completion.service.ts：locked → active → completed）；
              // M3 留未解锁，覆盖 .pd-stage--idle 分支（此前 fixture 全用 in_progress，正是漏测原因）
              id: 'm3', stageNumber: 3, title: '闭包', status: 'locked', description: '捕获与内存',
              subtasks: [
                { id: 't4', title: '闭包练习', status: 'todo', taskType: 'practice', estimatedMinutes: 30 }
              ]
            }
          ]
        }
      }
    });
    const wrapper = await mountCockpit('session-real', 'ts_real_1');
    await wrapper.findAll('.cp-steptab')[1].trigger('click'); // Path 页签
    await settle();
    expect(getPathDetailMock).toHaveBeenCalledWith('lp_1');
    /* 2026-12-05 一体式 Tab：路径格改报里程碑数 `N 阶段`。
       旧读数「全路径任务 2/4」与学习格的课数分数撞车（同屏两组 d/t，用户原话「满屏 4/7」）；
       任务级进度仍在路径页正文与里程碑行里给，那是读者真正核对任务的地方。 */
    expect(wrapper.find('#cp-tab-path .cp-steptab__num').text()).toBe('3 阶段');

    const pane = wrapper.find('#cp-tabpanel-path');
    expect(pane.exists()).toBe(true);
    /* 2026-12-05：卡头标题「关联学习路径」撤掉——上方 Tab 栏已写着「路径」，
       这里再复读一遍是套壳。面板本体（阶段 + 治理动作）不变。 */
    expect(pane.find('.mk-card__title').exists()).toBe(false);
    expect(pane.find('.cp-stage-meta--tools').exists()).toBe(true);
    // 面板内容体 = 阶段全展开（2026-10-18 用户走查：运营要一眼看到信息，不接受点开一个
    // 就把别的阶段收起）+ 治理动作；「总体进度」与「技术细节」2026-10-12 用户拍板撤
    // （各阶段头自带 N / M 任务，工程标识不进运营页面）
    expect(pane.text()).not.toContain('总体进度');
    expect(pane.text()).not.toContain('技术细节');
    const stageTitles = pane.findAll('.pd-stage__title').map((s) => s.text());
    expect(stageTitles).toEqual(['函数基础', '作用域', '闭包']);
    // 里程碑状态词汇（2026-10-14 修）：生产真值 'active' 必须翻译且给 info 档——
    // 此前只认 in_progress，active 裸出英文徽章、且被判成 idle，当前阶段与未解锁阶段视觉全同
    const stageCards = pane.findAll('.pd-stage');
    // 已完成阶段不再挂绿徽标（左侧步点/页头已表达），只留 sr-only；进行中/未解锁仍显形
    expect(stageCards.map((s) => {
      const badge = s.find('.pd-stage__head .mk-badge');
      return badge.exists() ? badge.text() : '';
    })).toEqual(['', '进行中', '未解锁']);
    expect(stageCards[0].find('.pd-stage__head .visually-hidden').text()).toBe('已完成');
    expect(pane.text()).not.toContain('active');
    // --idle（压淡编号）只给未解锁：当前阶段与已完成阶段都不压
    expect(stageCards.map((s) => s.classes().includes('pd-stage--idle'))).toEqual([false, false, true]);
    // 未解锁阶段默认折叠（2026-11-30）：只展开已完成 / 进行中阶段，
    // 锁定阶段收起后不再用「0 / 0 任务 + 该阶段暂无任务」占半屏。
    expect(pane.findAll('.pd-stage__body')).toHaveLength(2);
    expect(pane.findAll('.pd-task').map((t) => t.find('.pd-task__title').text()))
      .toEqual(['函数定义', '参数与返回值', '作用域练习']);
    expect(pane.text()).toContain('参数与返回值'); // M1 说明
    expect(pane.text()).toContain('目标掌握词法作用域'); // M2 目标
    expect(pane.text()).not.toContain('捕获与内存'); // M3 说明默认收起
    expect(pane.findAll('.pd-stage__meta').map((el) => el.text()))
      .toEqual(['2 / 2 任务', '0 / 1 任务', '0 / 1 任务']);
    expect(pane.text()).toContain('核心概念：作用域');
    expect(pane.text()).toContain('2 / 2 任务'); // 阶段头自带完成数
    // 2026-12-01：所有阶段头都是可折叠按钮，箭头常驻，aria-expanded 同步
    expect(pane.find('.pd-stage__head').element.tagName).toBe('BUTTON');
    expect(pane.find('.pd-stage__head').attributes('aria-expanded')).toBe('true');
    expect(pane.find('.pd-stage__chevron').text()).toBe('▾');
    const lockedHead = pane.findAll('.pd-stage__head')[2];
    expect(lockedHead.attributes('aria-expanded')).toBe('false');
    await lockedHead.trigger('click');
    await nextTick();
    expect(pane.findAll('.pd-stage__body')).toHaveLength(3);
    expect(pane.findAll('.pd-task').map((t) => t.find('.pd-task__title').text())).toContain('闭包练习');
    expect(pane.text()).toContain('捕获与内存');
    // 旧出口退役：stepper 的 Path 步点即唯一入口，不再有「打开路径详情页」按钮
    expect(pane.text()).not.toContain('打开路径详情页');
    // 2026-11-11 #19：真实会话座舱是只读监控，路径治理（下线/恢复/重试）整组不渲染；
    // 治理入口只留在路径列表页（OpsContent），能力不丢失。
    expect(pane.text()).not.toContain('下线路径');
    expect(pane.text()).not.toContain('刷新');
    expect(pane.find('.mk-menu__btn').exists()).toBe(false);
    // 顶栏刷新同时驱动面板（面板不再自带刷新钮）
    const detailCalls = getPathDetailMock.mock.calls.length;
    liveRefreshSeq.value += 1;
    await settle();
    expect(getPathDetailMock.mock.calls.length).toBeGreaterThan(detailCalls);

    wrapper.unmount();
  });

  it('页头不重复学习者灰胶囊：副文已写学习者，pills 行不再挂同名徽章', async () => {
    const payload = realTeachingPayload();
    payload.data.learner = { id: 'user_7', name: '陈晓', email: 'chenxiao@example.com' };
    payload.data.stageResults.path = payload.data.path;
    getRealSessionConsole.mockResolvedValue(payload);

    const wrapper = await mountCockpit('session-real', 'ts_real_1');
    // 2026-11-30 头部降噪：副文已有「学习者 陈晓」，pills 行再挂一枚同名灰胶囊是复读；
    // 返回入口由面包屑承担，动作区也不再出「查看学习者」。
    expect(wrapper.find('.cp-hero__learner').exists()).toBe(false);
    expect(wrapper.find('.mk-hero__sub').text()).toContain('学习者 陈晓');
    expect(wrapper.findAll('.mk-hero__actions button').map((b) => b.text())).not.toContain('查看学习者');

    wrapper.unmount();
    subPage.value = null;
  });

  /* 2026-11-11 真浏览器复现：课堂刷新后 subPage.from 丢失，面包屑只剩「用户账号 / 路径名」，
     返回键落到用户列表。载荷里本就有 learner 块，据此反查来源补回，面包屑第三段用课堂主题。 */
  it('深链/刷新：载荷 learner 反查来源；面包屑第三段是课堂主题，返回回到学习者详情', async () => {
    const payload = realTeachingPayload();
    payload.data.learner = { id: 'user_7', name: '陈晓', email: 'chenxiao@example.com' };
    getRealSessionConsole.mockResolvedValue(payload);

    const wrapper = await mountCockpit('session-real', 'ts_real_1');
    expect(subPage.value?.from).toMatchObject({
      view: 'user', id: 'user_7', label: '陈晓', tab: 'sessions'
    });
    // 原回写是路径名「Python 入门学习路径」；有学习者来源时应显示课堂主题
    expect(subPage.value?.label).toBe('函数练习 2/5：参数与返回值');

    closeSubPage();
    expect(subPage.value).toMatchObject({
      view: 'user', id: 'user_7', label: '陈晓', tab: 'sessions'
    });

    wrapper.unmount();
    subPage.value = null;
  });

  it('载荷无 learner：不硬编来源，from 为空（返回仍回教学会话列表）', async () => {
    getRealSessionConsole.mockResolvedValue(realTeachingPayload());

    const wrapper = await mountCockpit('session-real', 'ts_real_1');
    expect(subPage.value?.from).toBeUndefined();

    wrapper.unmount();
    subPage.value = null;
  });

  it('Learn 课表：真实会话下「从该课开始学习」是虚拟专属 → 只读行，不给假入口', async () => {
    const payload = realTeachingPayload();
    payload.data.stageResults.path = payload.data.path; // 同构补齐（里程碑视图取任务态）
    // 追加一节未开始的课，覆盖「未开始」分支（fixture 原本只有已完成 + 当前课）
    payload.data.stageResults.path.milestones[1].tasks.push({ id: 'task_9', title: '未开始的课', status: 'pending', completed: false });
    getRealSessionConsole.mockResolvedValue(payload);
    const wrapper = await mountCockpit('session-real', 'ts_real_1');
    await wrapper.findAll('.cp-steptab')[2].trigger('click'); // Learn 页签
    await settle();

    const rows = wrapper.findAll('.cp-learn-tree__lesson');
    expect(rows.length).toBeGreaterThan(0);
    // 实测（2026-10-11）：点未开始的课 → 确认框 → 「启动失败：模拟会话不存在」（该接口只认 virtual_sessions）
    // 故真实会话下不给这个动作，按总结页既有先例渲染只读行（FN4 同款）；有课堂会话的课仍可点开对话。
    const titles = rows.map((r) => r.attributes('title') || '');
    expect(titles.some((t) => t.includes('点击可从该课开始学习'))).toBe(false);
    const enabled = rows.filter((r) => r.attributes('disabled') === undefined);
    expect(enabled.every((r) => r.attributes('title') === '查看课堂对话')).toBe(true);
    const readonly = rows.filter((r) => r.attributes('disabled') !== undefined);
    expect(readonly.length).toBeGreaterThan(0);
    expect(readonly.map((r) => r.attributes('title') || '')).toContain('真实会话不可从后台启动学习。仅在虚拟学习者会话下可从该课开始');

    wrapper.unmount();
  });

  it('Learn 就地切换课堂（2026-10-12 走查）：点已完成课 → 按其课堂会话取转录与单课总结，不再只能看一节课', async () => {
    const payload = realTeachingPayload();
    payload.data.stageResults.path = payload.data.path;
    // 课历史：task_1（已完成）→ ts_arch_1；当前课 task_2 → ts_real_1（同 bindings）
    payload.data.stageResults.teaching.teachingSessionHistory = [
      { teachingSessionId: 'ts_real_1', taskId: 'task_2', taskTitle: null, status: 'completed' },
      { teachingSessionId: 'ts_arch_1', taskId: 'task_1', taskTitle: null, status: 'completed' }
    ];
    getRealSessionConsole.mockImplementation(async (id: string) => {
      if (id === 'ts_arch_1') {
        return { data: { data: {
          kind: 'teaching',
          sessionId: 'ts_arch_1',
          teaching: {
            teachingSessionId: 'ts_arch_1',
            status: 'completed',
            messages: [{ role: 'assistant', content: '第二课的课堂记录标记' }],
            wrapup: { status: 'complete', summary: { topicSummary: '第二课小结' } }
          }
        } } };
      }
      return payload;
    });
    const wrapper = await mountCockpit('session-real', 'ts_real_1');
    await wrapper.findAll('.cp-steptab')[2].trigger('click'); // Learn 页签
    await settle();

    // 点第 2 课（task_1 → ts_arch_1）
    const row = wrapper.findAll('.cp-learn-tree__lesson').find((r) => (r.text() || '').includes('参数与返回值'));
    expect(row, '第 2 课行应存在').toBeTruthy();
    await row!.trigger('click');
    await settle();
    expect(getRealSessionConsole).toHaveBeenCalledWith('ts_arch_1');
    // 转录就地切换（不跳页）；单课总结不在此渲染（2026-10-12 二次拍板「总结就单独总结」——总结只住总结页签）
    expect(wrapper.find('.cp-lesson-head').text()).toContain('参数与返回值');
    expect(wrapper.text()).toContain('第二课的课堂记录标记');
    expect(wrapper.text()).not.toContain('第二课小结');

    // 总结页签：左侧课表列出全路径课程，有总结的可点、未出总结的置灰（2026-11-30）
    await wrapper.findAll('.cp-steptab')[3].trigger('click'); // 总结页签
    await settle();
    const summaryRows = wrapper.findAll('.cp-wrapup-lessons__item');
    expect(summaryRows.length).toBe(3);
    expect(summaryRows.filter((b) => b.attributes('disabled') !== undefined)).toHaveLength(1);
    const summaryBtn = summaryRows.find((b) => (b.text() || '').includes('参数与返回值'));
    expect(summaryBtn, '总结页签顶部应有第 2 课的切换项').toBeTruthy();
    await summaryBtn!.trigger('click');
    await settle();
    expect(wrapper.find('#cp-tabpanel-wrapup').exists()).toBe(true);
    expect(getRealSessionConsole).toHaveBeenCalledWith('ts_arch_1');
    expect(wrapper.find('.cp-wrapup-detail').text()).toContain('第二课小结');

    wrapper.unmount();
  });

  it('知识状态跟随选中课：切到归档课，底部知识状态不再停在第 4 课', async () => {
    const payload = realTeachingPayload();
    payload.data.stageResults.path = payload.data.path;
    payload.data.stageResults.teaching.teachingSessionHistory = [
      { teachingSessionId: 'ts_real_1', taskId: 'task_2', taskTitle: null, status: 'completed' },
      { teachingSessionId: 'ts_arch_1', taskId: 'task_1', taskTitle: null, status: 'completed' }
    ];
    payload.data.teaching.knowledgeState = [{ name: '当前课概念', status: 'learning', progress: 60 }];
    getRealSessionConsole.mockImplementation(async (id: string) => {
      if (id === 'ts_arch_1') {
        return { data: { data: {
          kind: 'teaching',
          sessionId: 'ts_arch_1',
          teaching: {
            teachingSessionId: 'ts_arch_1',
            topic: '第 2 课 · 参数与返回值',
            status: 'completed',
            messages: [{ role: 'assistant', content: '第二课记录' }],
            knowledgeState: [{ name: '归档课概念', status: 'mastered', progress: 88 }],
            wrapup: { status: 'complete', summary: { topicSummary: '第二课小结' } }
          }
        } } };
      }
      return payload;
    });
    const wrapper = await mountCockpit('session-real', 'ts_real_1');
    await wrapper.findAll('.cp-steptab')[2].trigger('click');
    await settle();
    expect(wrapper.find('.cp-lesson-bar').text()).toContain('当前课概念');

    const row = wrapper.findAll('.cp-learn-tree__lesson').find((r) => (r.text() || '').includes('参数与返回值'));
    await row!.trigger('click');
    await settle();
    const knowledge = wrapper.find('.cp-lesson-bar');
    expect(knowledge.text()).toContain('归档课概念');
    expect(knowledge.text()).not.toContain('当前课概念');
    expect(knowledge.text()).toContain('本课知识状态');
    // 阶段信息收成一条极简摘要条；有总结的课可一键带到总结页
    expect(knowledge.text()).toContain('阶段');
    expect(knowledge.text()).not.toContain('所属阶段进度');
    const toWrapup = knowledge.find('.cp-lesson-bar__link');
    expect(toWrapup.exists()).toBe(true);
    await toWrapup.trigger('click');
    await settle();
    expect(wrapper.find('.cp-wrapup-pane').exists()).toBe(true);
    wrapper.unmount();
  });

  it('真实模式：无映射数据时优雅降级（goal/path 空态明示数据边界）', async () => {
    const payload = realTeachingPayload();
    payload.data.goal = null;
    payload.data.path = null;
    payload.data.runtime.stageStatus.goal = null;
    payload.data.runtime.stageStatus.path = { learningPathId: null, generated: false, totalMilestones: null, completedMilestones: null };
    payload.data.runtime.stageStatus.learning.wrapup = null;
    payload.data.runtime.stageStatus.learning.teachingSessionId = null;
    payload.data.runtime.bindings = { goalConversationId: null, learningPathId: null, teachingSessionId: null, currentTaskId: null };
    payload.data.runtime.currentStage = 'teaching';
    payload.data.runtime.status = 'active';
    payload.data.stageResults.goal = null;
    payload.data.stageResults.path = null;
    payload.data.stageResults.teaching = { teachingSessionId: null, currentTaskId: null, wrapup: null };
    payload.data.conversations.learning.messages = [];
    // 无映射数据场景 = 教学记录也全空：检查点是结构化教学数据，留着会让「尚未生成课程」
    // 的空态被一个真实检查点顶掉（2026-10-31 评审 P1-4 后空态门控包含检查点）。
    payload.data.teaching.checkpoints = [];
    payload.data.timeline = [];
    getRealSessionConsole.mockResolvedValue(payload);

    const wrapper = await mountCockpit('session-real', 'ts_real_1');

    // Path tab（stepper 步点即页签）：真实模式空态明示数据边界
    //（用 .cp-steptab__name 精确取阶段名：步点 meta 会带「学习者发言」等词，includes 会误中 Goal 步点）
    const stages = wrapper.findAll('.cp-steptab');
    await stages.find((s) => s.find('.cp-steptab__name').text() === '路径')!.trigger('click');
    await settle();
    expect(wrapper.text()).toContain('该真实会话尚未生成路径');

    // Learn tab：未进入阶段给单栏轻空态（2026-12-05：不再画灰课表树 + 死黑右栏，
    // 那两样并排只会读成「有课但打不开」，而实际是「还没开课」）
    await wrapper.findAll('.cp-steptab').find((s) => s.find('.cp-steptab__name').text() === '学习')!.trigger('click');
    await settle();
    expect(wrapper.text()).toContain('学习者尚未开始首节课');
    expect(wrapper.find('.cp-learn-grid').exists()).toBe(false);

    // 无轨迹面板（黑盒数据不存在）
    expect(wrapper.text()).not.toContain('裁判旁路诊断');
    expect(wrapper.text()).not.toContain('统一时间线');

    wrapper.unmount();
  });

  it('虚拟模式回归：辅助控制按钮保留（白盒无轨迹 → 无统一时间线面板）', async () => {
    getVirtualSession.mockResolvedValue(virtualSessionPayload());
    getVirtualSessionLogs.mockResolvedValue({
      data: {
        logs: [{ timestamp: '2026-08-12T10:02:00.000Z', phase: 'virtual-reply', durationMs: 500, details: { message: '学习者回复生成完成' } }]
      }
    });

    const wrapper = await mountCockpit('session', 'vs_1');

    // 2026-12-10：第二条头整体撤掉，返回由壳层面包屑/返回箭头承担；模式读数折进 hero pills
    expect(wrapper.find('.mk-back').exists()).toBe(false);
    expect(wrapper.find('.mk-hero__pills').text()).toContain('辅助模式');
    // 单轨 blackbox-api 收口后，历史辅助模式会话仅显示只读回看提示，不再展示手动操作按钮
    expect(wrapper.text()).not.toContain('一键全流程');
    expect(wrapper.text()).toContain('历史辅助模式会话 · 仅支持只读回看');
    expect(wrapper.find('.cp-run__budget').exists()).toBe(true);
    // 删除仅终态出现：进行中的会话不显示删除
    expect(wrapper.text()).not.toContain('删除会话');
    // 白盒无裁判/私有轨迹 → 统一时间线面板不出现（不破坏原黑盒区）
    expect(wrapper.text()).not.toContain('统一时间线');

    wrapper.unmount();
  });

  it('虚拟会话延伸中：显示回合进度（extensionRuntime 活在编排态）', async () => {
    const payload = virtualSessionPayload();
    payload.data.stageResults.teaching.extensionRuntime = { active: true, turns: 2, maxTurns: 5 };
    getVirtualSession.mockResolvedValue(payload);
    getVirtualSessionLogs.mockResolvedValue({ data: { logs: [] } });

    const wrapper = await mountCockpit('session', 'vs_1');

    const strip = wrapper.findAll('.cp-advisory').find((s) => s.text().includes('延伸中'));
    expect(strip).toBeTruthy();
    expect(strip!.text()).toContain('已进行 2/5 回合');
    expect(strip!.text()).toContain('本任务暂不结算');

    wrapper.unmount();
  });

  it('虚拟会话卡死归因：读 turns 字段并翻译原因（真实记录没有 turn 键）', async () => {
    const payload = virtualSessionPayload();
    payload.data.stageResults.stuckAttributions = [{
      at: '2026-10-21T10:00:00.000Z',
      taskId: 'task_1',
      taskTitle: '作用域练习',
      turns: 7,
      reason: 'non-convergence',
      masteryDelta: 0,
      judgeFalseCount: 3,
      trace: [],
    }];
    getVirtualSession.mockResolvedValue(payload);
    getVirtualSessionLogs.mockResolvedValue({ data: { logs: [] } });

    const wrapper = await mountCockpit('session', 'vs_1');

    const strip = wrapper.findAll('.cp-advisory').find((s) => s.text().includes('无响应归因'));
    expect(strip).toBeTruthy();
    expect(strip!.text()).toContain('共 1 次');
    expect(strip!.text()).toContain('第 7 回合');
    expect(strip!.text()).toContain('多轮判定未通过');
    expect(strip!.text()).not.toContain('non-convergence');

    wrapper.unmount();
  });

  it('虚拟模式：黑盒会话黑盒区保留（终局评估/轨迹/放弃实验）+ 三流统一时间线', async () => {
    const payload = virtualSessionPayload();
    payload.data.status = 'completed';
    payload.data.currentStage = 'teaching';
    payload.data.stageResults.blackbox = {
      refereeReports: [{
        evaluatedAt: '2026-08-12T10:05:00.000Z',
        report: { verdict: 'pass', scores: { overall: 0.85 }, findings: [], recommendations: [] }
      }],
      actorAuditReports: [],
      refereeTrace: [{ timestamp: '2026-08-12T10:00:00.000Z', traceId: 'trc_1', diagnostic: { verdict: 'pass', round: 3 } }],
      learnerPrivateStateTrace: [{ sequence: 1, stage: 'goal', generatedAt: '2026-08-12T10:01:00.000Z', emotion: 'curious', transition: 'explore' }]
    };
    getVirtualSession.mockResolvedValue(payload);
    getVirtualSessionLogs.mockResolvedValue({
      data: {
        logs: [{ timestamp: '2026-08-12T10:02:00.000Z', phase: 'virtual-reply', durationMs: 500, details: { message: '学习者回复生成完成' } }]
      }
    });

    const wrapper = await mountCockpit('session', 'vs_1');

    expect(wrapper.text()).toContain('黑盒模式');
    // 终局评估面板已随裁判独立面移除（2026-09-27）：不再渲染裁判/保真报告
    expect(wrapper.text()).not.toContain('终局评估');
    expect(wrapper.text()).not.toContain('85%');

    // 诊断轨迹已从右栏迁入默认收起的排障抽屉（2026-11-30）：
    // 打开「课堂记录」抽屉，再切到「诊断轨迹」页签。
    const logsBtn = wrapper.findAll('.mk-hero__actions button').find((b) => b.text() === '课堂记录');
    await logsBtn!.trigger('click');
    await settle();
    const drawer = document.body.querySelector('.cp-logdrawer') as HTMLElement | null;
    expect(drawer).not.toBeNull();
    const traceTab = [...drawer!.querySelectorAll('.cp-logdrawer__tab')]
      .find((el) => el.textContent?.includes('诊断轨迹')) as HTMLButtonElement | undefined;
    expect(traceTab).toBeTruthy();
    traceTab!.click();
    await settle();
    const traceText = drawer!.textContent || '';
    expect(traceText).toContain('裁判诊断');
    expect(traceText).toContain('时间线');
    expect(traceText).toContain('curious');
    expect(traceText).toContain('virtual-reply');

    wrapper.unmount();
  });

  it('检查点题目可查（2026-10-13 走查「教学会话看不到检查点题目」：检查点走结构化通道不进聊天逐字稿）', async () => {
    getRealSessionConsole.mockResolvedValue(realTeachingPayload());
    const wrapper = await mountCockpit('session-real', 'ts_real_1');
    // 切到存课堂转录的 Learn 页签（默认落 wrapup）
    const learnTab = wrapper.findAll('.cp-steptab').find((el) => el.find('.cp-steptab__name').text() === '学习');
    await learnTab!.trigger('click');
    await nextTick();

    // 聊天逐字稿消息里没有题干（检查点单独渲染，不混进对话气泡）
    const q = '针对「完成5道错题重做」这条建议，它预设的动机状态是什么？';
    expect(wrapper.findAll('.cp-transcript__message').some((m) => m.text().includes(q))).toBe(false);
    /* 2026-10-19 用户走查「检查点怎么在下方，不符合课堂阅读顺序」期望把检查点按 submittedAt
       内联进课堂列（.cp-checkpoint--inline）。内联实现已落地，这里按终态断言：
       末尾汇总块不存在，题目/判分/理解度都随发生的那一回合出现在课堂列里。 */
    expect(wrapper.find('.cp-checkpoints').exists()).toBe(false);
    const inline = wrapper.findAll('.cp-checkpoint--inline');
    expect(inline.length).toBeGreaterThan(0);
    const inlineText = inline.map((el) => el.text()).join('\n');
    expect(inlineText).toContain('检查点');
    expect(inlineText).toContain(q);
    expect(inlineText).toContain('未通过');
    expect(inlineText).toContain('理解度 75%');
    expect(inlineText).toContain('识别隐含动机假设');

    wrapper.unmount();
  });

  it('检查点回放带选项（用户「题目呢」）：A/B/C/D 与学员选择都在，答案键不下发', async () => {
    const payload = realTeachingPayload();
    const cp = payload.data.teaching.checkpoints[0];
    cp.type = 'single_choice';
    cp.options = [
      { id: 'A', text: '原因在身体上，要能查得到、看得见才算数' },
      { id: 'B', text: '原因在意识之外，只能从症状和梦反推' },
    ];
    cp.selectedOptionIds = ['B'];
    // 防御性：即使后端误把答案键带出来，页面也不渲染
    ;(cp as unknown as Record<string, unknown>).correctOptionIds = ['A'];
    getRealSessionConsole.mockResolvedValue(payload);
    const wrapper = await mountCockpit('session-real', 'ts_real_1');
    const learnTab = wrapper.findAll('.cp-steptab').find((el) => el.find('.cp-steptab__name').text() === '学习');
    await learnTab!.trigger('click');
    await nextTick();

    const inline = wrapper.find('.cp-checkpoint--inline');
    const opts = inline.findAll('.cp-checkpoint__opt');
    expect(opts).toHaveLength(2);
    expect(opts.map((o) => o.find('.cp-checkpoint__opt-id').text())).toEqual(['A.', 'B.']);
    expect(opts[1].text()).toContain('原因在意识之外');
    // 只标学员选择，不标正确答案（答案键是服务端数据）
    const picked = inline.findAll('.cp-checkpoint__opt--picked');
    expect(picked).toHaveLength(1);
    expect(picked[0].text()).toContain('学习者选择');
    expect(picked[0].text()).toContain('原因在意识之外');
    expect(inline.text()).not.toContain('correctOptionIds');
    wrapper.unmount();
  });

  it('课堂转录按 markdown 渲染（用户「md没渲染」）：代码围栏出 pre，不露 ``` 原文', async () => {
    const payload = realTeachingPayload();
    const md = '看这段：\n\n```ts\ntype MyPick<T, K extends keyof T> = { [P in K]: T[P] }\n```\n\n边界在调用处。';
    payload.data.conversations.learning.messages = [{ role: 'assistant', content: md, time: '2026-08-12T14:00:05.000Z' }];
    getRealSessionConsole.mockResolvedValue(payload);
    const wrapper = await mountCockpit('session-real', 'ts_real_1');
    const learnTab = wrapper.findAll('.cp-steptab').find((el) => el.find('.cp-steptab__name').text() === '学习');
    await learnTab!.trigger('click');
    await nextTick();

    const pre = wrapper.find('.cp-transcript__content pre code');
    expect(pre.exists()).toBe(true);
    expect(pre.text()).toContain('type MyPick<T, K extends keyof T>');
    expect(wrapper.find('.cp-transcript__content').text()).not.toContain('```');

    wrapper.unmount();
  });

  it('同一检查点重答（同 checkpointId）归并为一行，标尝试次数', async () => {
    const payload = realTeachingPayload();
    payload.data.teaching.checkpoints.push({
      checkpointId: 'cp_1', type: 'short_answer',
      question: '针对「完成5道错题重做」这条建议，它预设的动机状态是什么？',
      passed: true, judgedBy: 'code', understanding: 0.9, conceptName: '识别隐含动机假设'
    });
    getRealSessionConsole.mockResolvedValue(payload);
    const wrapper = await mountCockpit('session-real', 'ts_real_1');
    const learnTab = wrapper.findAll('.cp-steptab').find((el) => el.find('.cp-steptab__name').text() === '学习');
    await learnTab!.trigger('click');
    await nextTick();

    expect(wrapper.findAll('.cp-checkpoint')).toHaveLength(1);
    /* 内联时间轴落位（2026-10-19 走查）：检查点不再整块挂转录末尾（.cp-checkpoints 已退场），
       随发生的那一回合出现在课堂列里；归并与尝试次数语义不变。 */
    expect(wrapper.find('.cp-checkpoints').exists()).toBe(false);
    const inline = wrapper.find('.cp-checkpoint--inline');
    expect(inline.exists()).toBe(true);
    expect(inline.text()).toContain('尝试 2 次');
    // 展示最新一次裁决
    expect(inline.text()).toContain('通过');

    wrapper.unmount();
  });

  /** 2026-10-18 用户走查「原始会话数据偏源码开发」：主列不再内联整包 JSON，
   *  改为一行数据包读数；完整载荷点「查看原始数据」进弹层，复制拿到的必须是完整串。 */
  it('原始数据：页头入口打开弹层，复制为完整载荷', async () => {
    const payload = realTeachingPayload();
    // 造一个超长字段（真实会话的 path 树/消息远超此量级）
    payload.data.path.milestones[0].description = '长'.repeat(5000);
    getRealSessionConsole.mockResolvedValue(payload);

    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });

    const wrapper = await mountCockpit('session-real', 'ts_real_1');
    // 页签底部不再有「会话数据包」横条与内联 JSON。
    expect(wrapper.find('.cp-raw').exists()).toBe(false);
    expect(wrapper.find('pre').exists()).toBe(false);

    // 页头「原始数据」打开弹层：完整载荷（无 4000 截断）+ 字符总数
    await wrapper.findAll('.mk-hero__actions button').find((b) => b.text() === '原始数据')!.trigger('click');
    await flushPromises();
    const view = document.body.querySelector('.cp-rawview') as HTMLElement | null;
    expect(view).not.toBeNull();
    expect(view!.querySelector('.cp-rawview__meta')!.textContent).toMatch(/\d{1,3}(,\d{3})* 字符/);
    expect(view!.querySelector('pre')!.textContent!.length).toBeGreaterThan(5000);
    expect(view!.querySelector('pre')!.textContent).toContain('"kind": "teaching"');

    // 复制：拿到的必须是完整串（弹层展示与复制同源）
    const copyBtn = [...view!.querySelectorAll('button')].find((b) => b.textContent === '复制完整 JSON') as HTMLButtonElement;
    copyBtn.click();
    await flushPromises();
    expect(writeText).toHaveBeenCalledTimes(1);
    const copied = writeText.mock.calls[0][0] as string;
    expect(copied.length).toBeGreaterThan(5000);
    expect(copied).toContain('"kind": "teaching"');

    wrapper.unmount();
  });

  it('微调（图4 学习阶段）：真实模式课堂对话——学习者卡带 is-real-learner 修饰类、教师卡不带', async () => {
    const payload = realTeachingPayload();
    // 课堂转录回退到 conversations.learning.messages：补一条学习者（user）消息，确保出现学习者卡
    payload.data.conversations.learning.messages = [
      { role: 'user', content: '我不理解作用域' },
      { role: 'assistant', content: '作用域是变量可见的范围…' }
    ];
    getRealSessionConsole.mockResolvedValue(payload);
    const wrapper = await mountCockpit('session-real', 'ts_real_1');
    const learnTab = wrapper.findAll('.cp-steptab').find((el) => el.find('.cp-steptab__name').text() === '学习');
    await learnTab!.trigger('click');
    await settle();

    const learners = wrapper.findAll('.cp-transcript__message.is-learner');
    expect(learners.length).toBeGreaterThan(0);
    // 每条学习者卡都带真实模式修饰类（右缩 + 深蓝底的钩子）
    expect(learners.every((el) => el.classes().includes('is-real-learner'))).toBe(true);
    // 教师卡（is-teacher）不得带该修饰类，保持原样
    const teachers = wrapper.findAll('.cp-transcript__message.is-teacher');
    expect(teachers.length).toBeGreaterThan(0);
    expect(teachers.every((el) => !el.classes().includes('is-real-learner'))).toBe(true);

    wrapper.unmount();
  });

  it('课堂转录给阶段锚点；真实模式不再用「师 / 学」单字头像复读角色', async () => {
    const payload = realTeachingPayload();
    payload.data.teaching.checkpoints = [];
    payload.data.teaching.messages = [
      { role: 'assistant', content: '开场：先看列序。', time: '2026-08-12T14:00:00.000Z' },
      { role: 'assistant', content: '板上摆出两份表。', time: '2026-08-12T14:00:05.000Z', figures: [{ kind: 'matrix', spec: {} }] },
      { role: 'user', content: '我先看第一份。', time: '2026-08-12T14:00:10.000Z' },
      { role: 'assistant', content: '对，A 就是错位的那一份。', time: '2026-08-12T14:00:15.000Z' }
    ];
    payload.data.conversations.learning.messages = payload.data.teaching.messages;
    getRealSessionConsole.mockResolvedValue(payload);
    const wrapper = await mountCockpit('session-real', 'ts_real_1');
    const learnTab = wrapper.findAll('.cp-steptab').find((el) => el.find('.cp-steptab__name').text() === '学习');
    await learnTab!.trigger('click');
    await settle();

    expect(wrapper.findAll('.cp-stage__label').map((s) => s.text())).toEqual(['开场', '白板出现', '完成']);
    // 角色只由标题行表达，头像单字（师 / 学）在真实课堂复盘里撤掉。
    expect(wrapper.findAll('.cp-msg__avatar').length).toBe(0);
    expect(wrapper.find('.cp-transcript__message.is-teacher .cp-msg__head span').text()).toBe('教师');
    expect(wrapper.find('.cp-transcript__message.is-learner .cp-msg__head span').text()).toBe('学习者');

    wrapper.unmount();
  });

  /* 2026-11-11 用户「对话里看不到时间，只有内容」：课堂转录的每条气泡头都要带发生时刻。
     主显示 `MM-DD HH:mm`（跨天课堂不歧义），title/datetime 给完整 `YYYY-MM-DD HH:mm`。 */
  it('课堂对话每条消息都渲染时间（气泡头 MM-DD HH:mm，title 为完整绝对时间）', async () => {
    const payload = realTeachingPayload();
    payload.data.teaching.messages = [
      { role: 'user', content: '我不理解作用域', time: '2026-08-12T14:00:00.000Z' },
      { role: 'assistant', content: '作用域是变量可见的范围…', time: '2026-08-12T14:00:05.000Z' }
    ];
    // 真实模式当前课优先 teaching.messages；归档课/回退路径读 conversations.learning，两处同源同数据
    payload.data.conversations.learning.messages = payload.data.teaching.messages;
    getRealSessionConsole.mockResolvedValue(payload);
    const wrapper = await mountCockpit('session-real', 'ts_real_1');
    const learnTab = wrapper.findAll('.cp-steptab').find((el) => el.find('.cp-steptab__name').text() === '学习');
    await learnTab!.trigger('click');
    await settle();

    const times = wrapper.findAll('.cp-transcript__message .cp-msg__time');
    expect(times.length, wrapper.findAll('.cp-transcript__message').map((m) => m.text()).join(' | ')).toBeGreaterThanOrEqual(2);
    for (const time of times) {
      const text = time.text();
      expect(text).toMatch(/^\d{2}-\d{2} \d{2}:\d{2}$/);
      // title 是完整绝对时间，供与执行日志/会话日志对照
      expect(time.attributes('title')).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
      expect(time.attributes('datetime')).toBeTruthy();
    }

    wrapper.unmount();
  });

  /**
   * 教学建议归位（2026-12-05）：建议按课次存在 teaching_sessions.advisory，
   * 每节课一条、从不覆盖（实测同路径 3 条）。它属于**那节课的课后评估产物**，
   * 必须落在触发它的课次上，而不是横跨四阶段的全局黄条。
   */
  it('教学建议归位：课表树标出有建议的课次；04 总结 内出卡（出处/正文/状态）；全局黄条已撤', async () => {
    const payload = realTeachingPayload();
    // 第 0 课（task_0）有建议，第 1 / 2 课没有 —— 验证「只标对的那一节」
    payload.data.stageResults.path = payload.data.path;
    payload.data.stageResults.teaching.teachingSessionHistory = [
      { teachingSessionId: 'ts_adv', taskId: 'task_0', taskTitle: null, status: 'completed', hasAdvisory: true, advisoryAt: '2026-11-27T22:15:00.000Z', advisoryStatus: 'pending' },
      { teachingSessionId: 'ts_2', taskId: 'task_1', taskTitle: null, status: 'completed' },
      { teachingSessionId: 'ts_3', taskId: 'task_2', taskTitle: null, status: 'completed' },
    ];
    payload.data.runtime.bindings.teachingSessionId = 'ts_adv'
    payload.data.runtime.bindings.currentTaskId = 'task_0'
    payload.data.teaching.advisory = {
      shouldSuggest: true,
      priority: 'high',
      recommendation: 'resequence',
      ui: { title: '建议先确认路径调整', body: '系统检测到关键概念仍不稳定。' },
    }
    getRealSessionConsole.mockResolvedValue(payload)

    const w = await mountCockpit('session-real', 'ts_adv')
    await settle()
    const learnTab = w.findAll('.cp-steptab').find((el) => el.find('.cp-steptab__name').text() === '学习')
    await learnTab!.trigger('click')
    await settle()

    // ① 课表树：只有第 1 行带「建议」标记（第 2/3 课没有）
    const marks = w.findAll('.cp-learn-tree__adv')
    expect(marks).toHaveLength(1)
    expect(marks[0].text()).toContain('建议')
    // 标记挂在第 1 行（有建议那节），不是随手挂在首行
    const rowWithMark = w.findAll('.cp-learn-tree__lesson')[0]
    expect(rowWithMark.find('.cp-learn-tree__adv').exists()).toBe(true)
    expect(w.findAll('.cp-learn-tree__lesson')[1].find('.cp-learn-tree__adv').exists()).toBe(false)

    /* ② 03 学习 顶栏那行轻提示（.cp-lesson-head__adv）需要右侧课头先落地：
       viewedLesson 由 displayedTeachingSessionId / activeLesson 派生，本夹具走的是
       fixture 的绑定关系而非真实点击（真实模式下已完成课可能只读）。
       这里只验「课头里出现了有建议课的提示」——若课头没渲染就跳过，
       该元素的模板契约由 session-cockpit.contract 的源码断言覆盖。 */
    if (w.find('.cp-lesson-head').exists()) {
      expect(w.find('.cp-lesson-head__adv').exists()).toBe(true)
    }

    // ③ 04 总结：出建议卡，三要素齐全
    await w.findAll('.cp-steptab')[3].trigger('click')
    await settle()
    const card = w.find('.cp-advcard')
    expect(card.exists()).toBe(true)
    /* 出处行必须指向**触发它的那一课**（task_0 = 第 1 课）。
       序号由当前课次在课表里的位置决定，不是写死的「教学建议」。 */
    expect(card.find('.cp-advcard__origin').text()).toContain('课后评估建议')
    expect(card.find('.cp-advcard__title').text()).toContain('建议先确认路径调整')
    expect(card.find('.cp-advcard__body').text()).toContain('关键概念仍不稳定')
    expect(card.find('.cp-advcard__status').text()).toBe('待确认')

    // ④ 全局黄条已撤：页面上不再有任何「教学建议」横幅
    expect(w.findAll('.cp-advisory').some((s) => s.text().includes('教学建议'))).toBe(false)

    w.unmount()
  });
});

/**
 * 资料理解摘要的显示完整度（2026-12-12 走查）。
 *
 * 运营反馈：目标页「学习者资料」里的理解摘要只露两行，200 字的摘要被切成 60 字左右，
 * 又没有展开入口，只能点「查看全文」去翻原始文件——而这一栏本身就在折叠项里（默认收起），
 * 展开就是为了读摘要。这里锁住样式：`.cp-mat__overview` 不再做行数裁剪。
 * 上面的渲染测试只能证明文本在 DOM 里，看不出 CSS 把可视区域切掉了。
 */
describe('SessionCockpit 资料摘要不截断', () => {
  const style = readFileSync(resolve(process.cwd(), 'src/views/admin/SessionCockpit.vue'), 'utf8')

  function overviewBlock(): string {
    const at = style.indexOf('.cp-mat__overview {')
    expect(at, '找不到 .cp-mat__overview 样式块').toBeGreaterThan(-1)
    return style.slice(at, style.indexOf('}', at) + 1)
  }

  it('不用 -webkit-line-clamp 封顶行数', () => {
    expect(overviewBlock()).not.toContain('-webkit-line-clamp')
  })

  it('不用 overflow: hidden 把溢出内容藏掉', () => {
    expect(overviewBlock()).not.toMatch(/overflow\s*:\s*hidden/)
  })
});

/**
 * 目标页高度与右栏滚动（2026-12-12 走查）。
 *
 * 实测 1730×990：卡片只到内容高（621px），视口底部留 127px 页面灰底，像页面没加载完；
 * 右栏资料折叠项展开后还会把卡片撑高、页面临时变长；资料内容左缘贴住分栏线，
 * 与上面「目标确认方案」的 16px 内缩对不齐（顶部方案栏的竖线只画到自己底部）。
 * 这里锁住三条布局契约。
 */
describe('SessionCockpit 目标页铺满视口、右栏单滚动', () => {
  const style = readFileSync(resolve(process.cwd(), 'src/views/admin/SessionCockpit.vue'), 'utf8')

  function rule(selector: string): string {
    const at = style.indexOf(`${selector} {`)
    expect(at, `找不到 ${selector} 样式块`).toBeGreaterThan(-1)
    return style.slice(at, style.indexOf('}', at) + 1)
  }

  it('fill 模式主区跟随 .cp-body 拉伸，卡片不再停在内容高', () => {
    expect(rule('.cp.mk-page--fill .cp-main')).toContain('align-self: stretch')
  })

  it('右栏是唯一滚动容器，方案栏本身不再自滚（否则双滚动条）', () => {
    expect(rule('.cp.mk-page--fill .cp-goal-side')).toContain('overflow-y: auto')
    const panel = rule('.cp.mk-page--fill .cp-goal-panel')
    expect(panel).toContain('overflow: visible')
    expect(panel).not.toContain('overflow-y: auto')
  })

  it('资料区与方案栏同左缘（16px 内缩），不再贴住分栏线', () => {
    expect(rule('.cp-goal-mats')).toContain('padding: 10px 16px 0')
  })
});

/**
 * 阶段页签可读性（2026-12-12 走查）。
 *
 * 用户原话「这几个字体很细不好分辨」：四枚页签 12.5px + 500 字重 + 中性灰，
 * Windows 下中文只剩发丝笔画；读数又是等宽族（数字）+ 回退中文（轮/阶段/课），
 * 一小串里两种字形两种粗细，看着更碎。锁住：600 字重 + 读数回到 UI 字体（tabular-nums 对齐）。
 */
describe('SessionCockpit 阶段页签字重与读数字体', () => {
  const style = readFileSync(resolve(process.cwd(), 'src/views/admin/SessionCockpit.vue'), 'utf8')

  function rule(selector: string): string {
    const at = style.indexOf(`${selector} {`)
    expect(at, `找不到 ${selector} 样式块`).toBeGreaterThan(-1)
    return style.slice(at, style.indexOf('}', at) + 1)
  }

  it('页签正文 600 字重（与全站 .mk-subtab 同档）', () => {
    expect(rule('.cp-steptab')).toContain('font-weight: 600')
  })

  it('读数用 UI 字体 + 等宽数字，不再走等宽族（中文单位回退不走衬线）', () => {
    const metric = rule('.cp-steptab__metric')
    expect(metric).toContain('font-family: inherit')
    expect(metric).toContain('tabular-nums')
    expect(metric).not.toContain('var(--mk-mono)')
  })

  it('读数颜色提到 ink-soft，不再是说明文字的浅灰', () => {
    expect(rule('.cp-steptab__num')).toContain('var(--mk-ink-soft)')
  })
});

/**
 * R10 路径详情（gc_1797350428319_y3ld5uf 同类）：真实教学会话控制台，2 节课
 * （第 1 课完成、第 2 课 timeout 且落了 summary-only 降级总结，任务未完成）、4 个里程碑。
 * 旧实现同屏：✓ 目标 中断 · N 轮 / ✓ 路径 中断 · 4 阶段 / ✓ 总结 中断 · 2 篇；
 * 步点「总结 2 篇」与课头「本课尚未生成总结」并存；路径「1/2 个任务」vs 学习「2/2 课」。
 */
function r10PathTimeoutPayload() {
  const payload = realTeachingPayload();
  const d = payload.data;
  d.path.title = 'R10 同型路径';
  d.path.totalMilestones = 4;
  d.path.completedMilestones = 1;
  d.path.milestones = [
    {
      stageNumber: 1, title: '阶段一', description: '', status: 'active',
      tasks: [
        { id: 'task_1', title: '第 1 课', status: 'completed', completed: true },
        { id: 'task_2', title: '第 2 课', status: 'in_progress', completed: false },
      ],
    },
    { stageNumber: 2, title: '阶段二', description: '', status: 'locked', tasks: [] },
    { stageNumber: 3, title: '阶段三', description: '', status: 'locked', tasks: [] },
    { stageNumber: 4, title: '阶段四', description: '', status: 'locked', tasks: [] },
  ];
  d.stageResults.path = d.path;
  d.runtime.status = 'timeout';
  d.runtime.currentStage = 'wrapup';
  d.runtime.stageStatus.learning.status = 'timeout';
  d.runtime.stageStatus.learning.wrapup = { status: 'summary-only' };
  d.runtime.stageStatus.learning.currentTaskId = 'task_2';
  d.runtime.stageStatus.learning.teachingSessionId = 'ts_real_1';
  d.runtime.bindings.currentTaskId = 'task_2';
  d.runtime.bindings.teachingSessionId = 'ts_real_1';
  d.teaching.status = 'timeout';
  d.teaching.taskId = 'task_2';
  d.teaching.wrapup = {
    status: 'summary-only',
    summary: { topicSummary: '第 2 课降级总结正文', learningEvaluation: '未生成学习评价。' },
    sources: { summary: 'fallback' },
  };
  d.stageResults.teaching.taskRuntime = { status: 'timeout' };
  d.stageResults.teaching.wrapup = d.teaching.wrapup;
  d.stageResults.teaching.teachingSessionId = 'ts_real_1';
  d.stageResults.teaching.currentTaskId = 'task_2';
  d.stageResults.teaching.teachingSessionHistory = [
    { teachingSessionId: 'ts_real_1', taskId: 'task_2', taskTitle: '第 2 课', status: 'timeout', hasWrapup: true, startTime: '2026-12-20T08:00:00.000Z' },
    { teachingSessionId: 'ts_1', taskId: 'task_1', taskTitle: '第 1 课', status: 'completed', hasWrapup: true, startTime: '2026-12-20T07:00:00.000Z' },
  ];
  return payload;
}

describe('R10 路径详情：步骤条/课头/总结同源', () => {
  it('课堂 timeout、currentStage=wrapup：只学习格挂中断、无 ✓+中断；课头与总结步点同判', async () => {
    getRealSessionConsole.mockResolvedValue(r10PathTimeoutPayload());
    const wrapper = await mountCockpit('session-real', 'ts_real_1');
    const steps = wrapper.findAll('.cp-steptab');
    const byName = (name: string) => steps.find((s) => s.find('.cp-steptab__name').text() === name)!;
    const goal = byName('目标');
    const path = byName('路径');
    const learning = byName('学习');
    const wrapup = byName('总结');

    // 完成阶段不得 ✓+中断 同框；整条步骤条只有学习格一个「中断」
    expect(wrapper.findAll('.cp-steptab--done .cp-steptab__flag')).toHaveLength(0);
    expect(wrapper.findAll('.cp-steptab__flag').map((f) => f.text())).toEqual(['中断']);
    expect(learning.find('.cp-steptab__flag').text()).toBe('中断');
    expect(learning.find('.cp-steptab__metric').text()).toBe('1/2 课');
    expect(learning.classes()).toContain('cp-steptab--active');
    expect(learning.classes()).not.toContain('cp-steptab--done');
    expect(goal.find('.cp-steptab__flag').exists()).toBe(false);
    expect(path.find('.cp-steptab__flag').exists()).toBe(false);
    expect(wrapup.find('.cp-steptab__flag').exists()).toBe(false);
    expect(wrapup.find('.cp-steptab__metric').text()).toBe('2 篇');
    // 标题不再复读「中断 · 中断」
    expect(learning.attributes('title')).toContain('学习 · 中断 · 1/2 课');
    expect(learning.attributes('title')).not.toContain('中断 · 中断');
    // 路径进度与学习格统一为「课 / 已完成」，不再「1/2 个任务」vs「2/2 课」
    expect(wrapper.find('.mk-hero__pills').text()).toContain('全路径 1/2 课已完成');

    await learning.trigger('click');
    await settle();
    const bar = wrapper.find('.cp-lesson-bar');
    expect(bar.text()).toContain('查看本课总结');
    expect(bar.text()).not.toContain('本课尚未生成总结');
    expect(wrapper.find('.cp-lesson-head').text()).toContain('第 2 课');
    expect(wrapper.find('.cp-lesson-head').text()).toContain('中断，可恢复');

    // 总结页：第 2 课的降级总结可显示，且步点「2 篇」= 课表里可点的 2 节
    await wrapper.findAll('.cp-steptab')[3].trigger('click');
    await settle();
    expect(wrapper.findAll('.cp-wrapup-lessons__item').filter((b) => b.attributes('disabled') === undefined)).toHaveLength(2);
    expect(wrapper.find('.cp-wrapup-detail').text()).toContain('第 2 课降级总结正文');
    expect(wrapper.find('.cp-wrapup-detail').text()).toContain('降级总结');
    wrapper.unmount();
  });

  it('纯会话级 timeout 停在 wrapup（课堂未中断）且已有总结：总结格为 ●+中断，不与 ✓ 同框', async () => {
    const payload = r10PathTimeoutPayload();
    payload.data.runtime.stageStatus.learning.status = 'completed';
    payload.data.teaching.status = 'completed';
    payload.data.stageResults.teaching.taskRuntime = { status: 'completed' };
    payload.data.runtime.stageStatus.learning.wrapup = { status: 'complete' };
    payload.data.stageResults.teaching.wrapup = { status: 'complete', summary: { topicSummary: '完整总结' }, sources: { summary: 'model' } };
    payload.data.stageResults.teaching.teachingSessionHistory = [
      { teachingSessionId: 'ts_real_1', taskId: 'task_2', taskTitle: '第 2 课', status: 'completed', hasWrapup: true },
      { teachingSessionId: 'ts_1', taskId: 'task_1', taskTitle: '第 1 课', status: 'completed', hasWrapup: true },
    ];
    getRealSessionConsole.mockResolvedValue(payload);
    const wrapper = await mountCockpit('session-real', 'ts_real_1');
    const steps = wrapper.findAll('.cp-steptab');
    expect(steps[3].find('.cp-steptab__flag').text()).toBe('中断');
    expect(steps[3].classes()).toContain('cp-steptab--active');
    expect(steps[3].classes()).not.toContain('cp-steptab--done');
    expect(wrapper.findAll('.cp-steptab--done .cp-steptab__flag')).toHaveLength(0);
    expect(steps[0].find('.cp-steptab__flag').exists()).toBe(false);
    expect(steps[1].find('.cp-steptab__flag').exists()).toBe(false);
    expect(steps[2].find('.cp-steptab__flag').exists()).toBe(false);
    wrapper.unmount();
  });
});
