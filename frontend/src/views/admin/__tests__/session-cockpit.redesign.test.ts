/**
 * SessionCockpit 会话监控页骨架对齐原型 renderSessionDetail（2026-10-01 重排）。
 *
 * 断言 = 原型版式的每一块 + 数据诚实性：
 *  - hero（头像「S」/ 会话主题主标题 + 会话 ID 副行 meta（2026-10-04 批次五 P2-7）/ 学习者·科目·开始于副文 /
 *    状态 + 阶段 pills——回合 pill 已撤（P3#13：回合数单源=阶段推进卡）/ 真实能力动作）
 *  - 教学闭环定位（原型 .loop 五环）2026-10-19 拍板下线：与下方 stepper 同源同态、属纯重复，
 *    本文件只保留「不得回归」的断言
 *  - 阶段推进（.stepper done/active/idle 三态 + 卡头「阶段已推进 N / 4」+ statstrip 三读数）
 *  - 双栏 grid(1.5fr/1fr)：回合记录表（# / 类型 / 内容 / 时间；原型 Token/耗时/解答分无真数据不硬造）
 *    + 知识状态更新 ranklist（真实掌握度；无数据整卡不渲染）
 *  - 保留功能：advisory 条、stepper 步点即阶段页签导航
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { nextTick } from 'vue';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import SessionCockpit from '../SessionCockpit.vue';
import { subPage } from '../store';
import { confirmState, settleConfirm } from '../useConfirm';

// 组件源码路径（用于「栅格规则 / 绑定是否仅真实模式」的静态回归断言）。
// import.meta.url 在部分 vitest 环境下非 file 协议，故用 dirname 兜底到 cwd。
const SESSION_COCKPIT_SRC = (() => {
  try {
    return resolve(dirname(fileURLToPath(import.meta.url)), '../SessionCockpit.vue');
  } catch {
    return resolve(process.cwd(), 'src/views/admin/SessionCockpit.vue');
  }
})();

const { stableVirtualApi, apiObject } = vi.hoisted(() => {
  const stableVirtualApi = {
    getVirtualSession: vi.fn(),
    getVirtualSessionLogs: vi.fn(),
    getVirtualSessionPathStatus: vi.fn(),
    getVirtualSessionTeachingDetail: vi.fn(),
    getRealSessionConsole: vi.fn(),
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
    terminateVirtualSessions: vi.fn(),
    restartVirtualSessionPath: vi.fn(),
    restartVirtualLearning: vi.fn(),
    executeBlackboxVirtualAction: vi.fn(),
    rerunBlackboxVirtualSession: vi.fn(),
    autopilotStart: vi.fn(),
    autopilotStop: vi.fn(),
    getVirtualSessionSimulationClock: vi.fn()
  };
  const apiObject = (): Record<string, unknown> =>
    new Proxy({} as Record<string, unknown>, {
      get: (_t, prop) => {
        if (typeof prop !== 'string' || prop === 'then') return undefined;
        return vi.fn(async () => ({ data: {} }));
      }
    });
  return { stableVirtualApi, apiObject };
});

vi.mock('@/api/adminApi', () => ({
  adminVirtualLearnersApi: stableVirtualApi,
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

/** 真实教学会话载荷：含 subject/startTime/knowledgeState/advisory/goal+课堂消息（进行中）
 * 返回 any：结构随端点演化、用例中就地置 null 降级，不必强类型化（同 sessionCockpit.real.test.ts 口径；
 * 该文件在 .eslintrc allowlist，本文件不在——就地 disable，2026-10-04 批次五顺手补漏） */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function realTeachingPayload(): any {
  const learningMessages = [
    { role: 'user', content: '我不理解函数参数', time: '2026-09-30T09:01:00.000Z' },
    { role: 'assistant', content: '参数是函数定义里的占位变量…', time: '2026-09-30T09:01:10.000Z' }
  ];
  return {
    data: {
      kind: 'teaching',
      sessionId: 'ts_re_1',
      goal: { conversationId: 'gc_1', stage: 'completed', status: 'completed', ready: true, confidence: 0.8, messageCount: 1 },
      path: null,
      teaching: {
        teachingSessionId: 'ts_re_1',
        taskId: 'task_1',
        taskTitle: '函数练习',
        subject: 'Python 入门',
        topic: '函数',
        status: 'running',
        startTime: '2026-09-30T09:00:00.000Z',
        messageCount: 2,
        knowledgeState: [
          { name: '变量与赋值', status: 'mastered', progress: 92 },
          { name: '函数参数', status: 'learning', progress: 46 },
          { name: '作用域', status: 'review', progress: null }
        ],
        wrapup: null,
        advisory: { priority: 'high', title: '学习者连续两次卡在参数概念', text: '建议下轮降低抽象度' },
        messages: learningMessages
      },
      evaluation: { total: 0, types: [] },
      timeline: [],
      runtime: {
        status: 'running',
        currentStage: 'teaching',
        stageStatus: {
          goal: { conversationId: 'gc_1', ready: true },
          path: { learningPathId: 'lp_1', generated: true },
          learning: { teachingSessionId: 'ts_re_1', currentTaskId: 'task_1', manualStop: false }
        },
        bindings: { goalConversationId: 'gc_1', learningPathId: 'lp_1', teachingSessionId: 'ts_re_1', currentTaskId: 'task_1' }
      },
      conversations: {
        goal: {
          messages: [
            { role: 'user', content: '我想学 Python', time: '2026-09-30T08:30:00.000Z' },
            { role: 'assistant', content: '好的，先聊聊你的基础…', time: '2026-09-30T08:30:10.000Z' }
          ]
        },
        learning: { messages: learningMessages }
      },
      stageResults: {
        goal: { ready: true },
        path: { id: 'lp_1' },
        teaching: { teachingSessionId: 'ts_re_1', wrapup: null },
        blackbox: null
      },
      advisory: { priority: 'high', title: '学习者连续两次卡在参数概念', text: '建议下轮降低抽象度' }
    }
  };
}

/** 虚拟会话载荷：Learn 进行中（goal/path 已过、learning 当前、wrapup 未进），无任何知识数据 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function virtualLearningPayload(): any {
  return {
    data: {
      status: 'active',
      currentStage: 'teaching',
      stageResults: {
        goal: { stage: 'completed', ready: true },
        path: { id: 'lp_v1' },
        teaching: { teachingSessionId: null, currentTaskId: null, wrapup: null }
      },
      runtime: {
        status: 'active',
        currentStage: 'teaching',
        stageStatus: {
          goal: { conversationId: 'gc_v1', ready: true },
          path: { learningPathId: 'lp_v1', generated: true },
          learning: { teachingSessionId: null, currentTaskId: null, manualStop: false }
        },
        bindings: { goalConversationId: 'gc_v1', learningPathId: 'lp_v1', teachingSessionId: null, currentTaskId: null }
      },
      conversations: {
        goal: { messages: [{ role: 'user', content: '我想学 Python', time: '2026-09-30T08:30:00.000Z' }] },
        learning: {
          messages: [
            { role: 'user', content: '开始上课吧', timestamp: '2026-09-30T10:00:00.000Z' },
            { role: 'assistant', content: '好的，我们从一个例子开始…', timestamp: '2026-09-30T10:00:05.000Z' }
          ]
        }
      },
      profile: { userName: '王小明' }
    }
  };
}

/** 黑盒会话载荷（报告 #37）：experiment+blackbox 双键触发 isBlackbox，status 由用例给定 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function blackboxPayload(status: string, over: Record<string, unknown> = {}): any {
  const { stageResults: overStage, ...rest } = over as { stageResults?: Record<string, unknown> }
  return {
    data: {
      id: 'vs_bb_1',
      status,
      currentStage: 'teaching',
      updatedAt: '2026-12-04T08:40:00.000Z',
      stageResults: {
        experiment: { mode: 'blackbox-api', experimentId: 'exp1', runId: 'run1' },
        blackbox: { publicTrace: [{ timestamp: '2026-10-04T10:00:00.000Z', observation: { stage: 'goal' } }] },
        goal: {}, path: {}, teaching: {},
        ...(overStage || {})
      },
      runtime: { status, currentStage: 'teaching', stageStatus: {}, bindings: {} },
      conversations: { goal: { messages: [] }, learning: { messages: [] } },
      profile: { userName: '想搞懂科学哲学主线' },
      ...rest
    }
  };
}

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

beforeEach(() => {
  vi.clearAllMocks();
  subPage.value = null;
  stableVirtualApi.getVirtualSessionLogs.mockResolvedValue({ data: { logs: [] } });
  stableVirtualApi.getVirtualSessionPathStatus.mockResolvedValue({ data: {} });
  stableVirtualApi.getVirtualSessionTeachingDetail.mockResolvedValue({ data: {} });
  stableVirtualApi.getVirtualSessionSimulationClock.mockResolvedValue({ data: null });
});

describe('SessionCockpit 会话监控页（renderSessionDetail 骨架落点）', () => {
  it('hero：头像取身份首字（不写死 S）+ 会话主题主标题 + ID 副行 meta + 科目/开始于副文 + 状态/阶段 pills；真实能力动作，不搬原型假钮', async () => {
    stableVirtualApi.getRealSessionConsole.mockResolvedValue(realTeachingPayload());
    const w = await mountCockpit('session-real', 'ts_re_1');

    // 2026-11-01 外部评审 P2：原先写死 avatar="S"（换学员/换路径都还是 S）。
    // 该 fixture 无 profile.userName、path 与 storyContext 也为空 ⇒ 落到课堂域兜底「课」
    expect(w.find('.mk-hero__avatar').text()).toBe('课');
    // 主标题 = 会话主题（teaching.topic）：截断裸 ID 不再做 24px/700 主标题（2026-10-04 全站评审 P2-7）
    expect(w.find('.mk-hero__title').text()).toBe('函数');
    // 2026-10-23 走查：截断会话 ID 也从 pills 行撤下（完整 ID 在 URL / 数据包 / 日志里）
    expect(w.find('.cp-hero__id').exists()).toBe(false);
    const sub = w.find('.mk-hero__sub').text();
    expect(sub).toContain('Python 入门');
    expect(sub).toContain('开始于');

    // 2026-11-09 头部降噪：阶段 pill（只写阶段名的蓝胶囊）撤——当前阶段由 stepper 高亮瓦片表达；
    // 「正课」这类默认课堂类型也不再挂标签。剩下的 pill 只报状态与只读声明。
    const pills = w.findAll('.mk-hero__pills .mk-badge').map((b) => b.text());
    expect(pills[0]).toBe('进行中');
    // 只读声明（原顶栏 meta 迁入；2026-12-10 起第二条头整体撤掉，真实会话更不会出现）
    expect(pills[1]).toBe('真实课堂');
    expect(pills).toHaveLength(2);

    // 真实会话只读：hero 动作区只剩确定性出口——刷新已收归顶栏一颗（2026-10-19 用户走查
    // 「刷新重复了吧」，页内改为 watch liveRefreshSeq 接住顶栏刷新），无生命周期控制、
    // 原型假钮（导出日志）与危险动作（中断会话）不出现。
    // 2026-10-26：异常会话的唯一排查出口「执行日志」放在座舱里（列表侧不摆第二颗钮）。
    // 2026-11-09 头部降噪：返回钮（← 教学会话列表）撤——壳层面包屑左侧的「‹」同目标同语义；
    // 学习者入口并入 pills 行徽章。动作区只剩确定性出口。
    const acts = w.findAll('.mk-hero__actions button').map((b) => b.text());
    /* 2026-12-08 走查：①「会话日志」改名「课堂记录」——抽屉里装的是逐轮课堂事件 + 白板快照，
       不是调用/错误日志，叫日志会让人先找错地方。
       2026-12-09 用户「执行日志还带个箭头干嘛」：↗ 的约定是「新标签页 / 站外」，
       这里是同窗口内的场景切换，箭头等于空承诺——撤掉，「会离开本页」改由 title 说明。 */
    expect(acts).toEqual(['课堂记录', '原始数据', '执行日志']);
    expect(w.text()).not.toContain('导出日志');
    expect(w.text()).not.toContain('中断会话');

    w.unmount();
  });

  it('黑盒运行态卡：未运行时给出开始入口与起点说明，不把空主区当「已跑」', async () => {
    // 2026-12-04 座舱盲盒修复：黑盒会话此前主区整片空白，看不出后台在不在跑
    const payload = blackboxPayload('created', {
      stageResults: { blackbox: { publicTrace: [], control: {} } },
    });
    stableVirtualApi.getVirtualSession.mockResolvedValue(payload);
    const w = await mountCockpit('session', 'vs_bb_new');
    const card = w.find('.cp-bbstate');
    expect(card.exists()).toBe(true);
    expect(card.text()).toContain('尚未运行');
    expect(card.text()).toContain('已运行');
    // 2026-12-18 生命周期统一：主操作「开始运行」只在顶部控制台出现一次；
    // 侧栏卡只留状态读数与课堂记录/执行日志两个只读出口，不再重复长一颗开始钮。
    const consoleBtns = w.findAll('.cp-console__actions button').map((b) => b.text());
    expect(consoleBtns).toEqual(['开始运行', '终止实验']);
    expect(card.findAll('button').map((b) => b.text())).toEqual(['课堂记录', '执行日志']);
    expect(w.find('.mk-hero__pills .mk-badge').text()).toBe('尚未运行');
    w.unmount();
  });

  it('黑盒运行态卡：运行中显示步骤、心跳与运行中状态词', async () => {
    const payload = blackboxPayload('running', {
      stageResults: {
        autopilot: {
          status: 'running',
          steps: 6,
          startedAt: '2026-12-04T08:30:00.000Z',
          heartbeatAt: '2026-12-04T08:40:00.000Z'
        },
      },
    });
    stableVirtualApi.getVirtualSession.mockResolvedValue(payload);
    const w = await mountCockpit('session', 'vs_bb_run');
    const card = w.find('.cp-bbstate');
    expect(card.text()).toContain('运行中');
    expect(card.text()).toContain('已推进 6 步');
    expect(card.text()).toContain('心跳');
    // 2026-12-18 用户走查：黑盒运行态卡归右栏；左主区恢复真实阶段内容，运行中也能切页签
    expect(w.find('.cp-sidebar .cp-bbstate').exists(), '黑盒运行态卡应在右栏').toBe(true);
    expect(w.find('.cp-main .cp-bbstate').exists(), '黑盒运行态卡不应再占左侧主区').toBe(false);
    const tabs = w.findAll('.cp-steptab');
    expect(tabs.length).toBe(4);
    expect(tabs.every((t) => t.attributes('disabled') === undefined), '运行中页签应可切换').toBe(true);
    // 2026-12-18 用户补充：空数据的页签也要能切换；切过去统一用 MkEmptyState（图标盘 + 标题 + 说明，
    // 居中、吃满卡片），不再各自手写 cp-none / cp-stage-empty 小字（「空态设计不对，参考其他的空态设计」）
    const tabsToTry: Array<[string, string, string]> = [
      ['目标', 'cp-tabpanel-goal', '尚未产生目标对话'],
      ['路径', 'cp-tabpanel-path', '尚未生成学习路径'],
      ['学习', 'cp-tabpanel-learning', '学习者尚未开始首节课'],
      ['总结', 'cp-tabpanel-wrapup', '还没有课后总结'],
    ];
    for (const [label, panelId, emptyTitle] of tabsToTry) {
      const tab = w.findAll('.cp-steptab').find((t) => t.text().includes(label))!;
      await tab.trigger('click');
      await settle();
      expect(tab.attributes('aria-selected'), `点「${label}」后应选中`).toBe('true');
      const panel = w.find(`#${panelId}`);
      expect(panel.exists(), `空数据也应切到「${label}」页`).toBe(true);
      const empty = panel.find('.mk-empty');
      expect(empty.exists(), `「${label}」空态应走共享 MkEmptyState`).toBe(true);
      expect(empty.find('.mk-empty__icon svg').exists(), `「${label}」空态应带图标盘`).toBe(true);
      expect(empty.find('strong').text()).toBe(emptyTitle);
      expect(empty.classes()).not.toContain('mk-empty--compact');
      expect(panel.find('.cp-none,.cp-stage-empty,.cp-learn-empty').exists(), '不应退回私有空态样式').toBe(false);
      expect(w.find('.cp-sidebar .cp-bbstate').exists()).toBe(true);
      expect(w.find('.cp-main .cp-bbstate').exists()).toBe(false);
    }
    // 运行中主操作是「暂停」；终止仍在，重跑禁用
    const btns = w.findAll('.cp-console__actions button').map((b) => b.text());
    expect(btns).toContain('暂停');
    expect(btns).toContain('终止实验');
    w.unmount();
  });

  /* 2026-12-10 用户走查「已完成但整页只剩状态」：终态还讲运行中的语言（心跳、
     可暂停/继续/终止），「仅看学习者」是死控件，主区没有结论。终态分叉后只留结果。 */
  it('黑盒终态：不放心跳/暂停文案与死控件，给结束时间、阶段结论和内容计数', async () => {
    const payload = blackboxPayload('completed', {
      stageResults: {
        autopilot: {
          status: 'completed',
          steps: 1,
          startedAt: '2026-12-10T02:44:00.000Z',
          completedAt: '2026-12-10T02:44:16.000Z'
        },
        blackbox: { publicTrace: [], control: { platformStage: 'goal' } },
        goal: {}, path: {}, teaching: {}
      },
      conversations: {
        goal: { messages: [{ role: 'user', content: '帮我把两张表拼起来', at: '2026-12-10T02:44:10.000Z' }] },
        learning: { messages: [] }
      },
      runtime: {
        status: 'completed',
        currentStage: 'goal',
        stageStatus: {},
        bindings: { goalConversationId: 'gc_bb_1' }
      }
    });
    stableVirtualApi.getVirtualSession.mockResolvedValue(payload);
    const w = await mountCockpit('session', 'vs_bb_done');

    const card = w.find('.cp-bbstate');
    expect(card.text()).not.toContain('心跳');
    expect(card.text()).toContain('结束于');
    expect(card.text()).toContain('停在目标阶段；路径、学习、总结未进入。');
    expect(card.text()).toContain('学习者发言 1');
    expect(card.text()).toContain('公开轨迹 0 条');
    // 终态没有进程控制：「按原输入重跑」并入 hero，整条控制台不再渲染
    expect(w.find('.cp-console').exists()).toBe(false);
    expect(w.findAll('.mk-hero__actions button').map((b) => b.text())).toContain('按原输入重跑');
    // 终态解开盲盒：目标页签能看到学习者发言，页签可切
    expect(w.text()).toContain('帮我把两张表拼起来');
    // 仅看学习者恢复为有效筛选（终态黑盒渲染对话后才有意义）
    expect(w.find('.cp-steptabs__check').exists()).toBe(true);
    const tabs = w.findAll('.cp-steptab');
    expect(tabs.map((t) => t.attributes('disabled'))).toEqual([undefined, undefined, undefined, undefined]);
    const pathTab = tabs.find((t) => t.text().includes('路径'))!;
    await pathTab.trigger('click');
    expect(pathTab.attributes('aria-selected')).toBe('true');
    expect(w.find('.cp-bbstate').exists()).toBe(true);
    // 不再把「未生成路径」说成「目标未确认」——与阶段条 ✓ / 右栏结论保持一致
    expect(w.text()).toContain('本次黑盒运行在目标阶段结束，未生成路径。');
    // 卡头不再与 hero 复读「已完成」
    expect(card.find('.mk-card__meta').exists()).toBe(false);
    w.unmount();
  });

  it('hero 运行上下文：模式/预算折进 pills，不再有第二条头', async () => {
    stableVirtualApi.getVirtualSession.mockResolvedValue(blackboxPayload('completed'));
    const unlimited = await mountCockpit('session', 'vs_bb_unlimited');
    // 顶栏整条撤掉后，页面只剩壳层一条头 + hero
    expect(unlimited.find('.cp-topbar').exists()).toBe(false);
    expect(unlimited.find('.mk-hero__pills').text()).toContain('黑盒模式');
    expect(unlimited.find('.cp-budget-badge').text()).toBe('AI 调用 0/不限');
    expect(unlimited.find('.cp-budget-badge').classes()).toContain('mk-badge--muted');
    expect(unlimited.find('.mk-minibar').exists()).toBe(false);
    unlimited.unmount();

    stableVirtualApi.getVirtualSession.mockResolvedValue(
      blackboxPayload('running', { budget: { costCeiling: 10 } })
    );
    const limited = await mountCockpit('session', 'vs_bb_limited');
    expect(limited.find('.cp-budget-badge').text()).toBe('AI 调用 0/10');
    limited.unmount();
  });

  it('hero 危险动作：删除单独成组，与只读出口之间有分隔线', async () => {
    stableVirtualApi.getVirtualSession.mockResolvedValue(blackboxPayload('completed'));
    const w = await mountCockpit('session', 'vs_bb_danger');
    expect(w.find('.cp-hero__danger-sep').exists()).toBe(true);
    const acts = w.findAll('.mk-hero__actions button').map((b) => b.text());
    expect(acts[acts.length - 1]).toBe('删除');
    expect(w.find('.mk-hero__actions .mk-btn--danger').text()).toBe('删除');
    w.unmount();
  });

  it('黑盒中断：把失败原因拉到卡内告警条，且隐藏全部终止入口', async () => {
    const payload = blackboxPayload('abandoned', {
      stageResults: {
        autopilot: { status: 'failed', lastError: '上游模型超时（gateway 504）' },
      },
    });
    stableVirtualApi.getVirtualSession.mockResolvedValue(payload);
    const w = await mountCockpit('session', 'vs_bb_dead');
    const alert = w.find('.cp-bbstate__alert');
    expect(alert.exists()).toBe(true);
    expect(alert.text()).toContain('已中断');
    expect(alert.text()).toContain('上游模型超时');
    // 终态不再给终止（两颗重复按钮的问题一并收口）
    expect(w.findAll('.cp-console__actions button').map((b) => b.text())).not.toContain('终止实验');
    expect(w.find('.mk-hero__actions').text()).not.toContain('终止');
    w.unmount();
  });

  it('黑盒进程控制：已暂停给继续运行 + 终止实验；重跑只在终态 hero；辅助模式不出现', async () => {
    // 2026-12-18 生命周期统一：默认黑盒 fixture 已有公开轨迹且驱动未跑 → 相位=已暂停；
    // 主操作只有「继续运行」+「终止实验」，禁用态重跑从控制台撤掉（终态 hero 才出现）。
    stableVirtualApi.getVirtualSession.mockResolvedValue(blackboxPayload('active'));
    const paused = await mountCockpit('session', 'vs_bb_1');
    const pausedBtns = paused.findAll('.cp-console__actions button');
    expect(pausedBtns.map((b) => b.text())).toEqual(['继续运行', '终止实验']);
    expect(pausedBtns.find((b) => b.text() === '继续运行')!.attributes('disabled')).toBeUndefined();
    expect(pausedBtns.find((b) => b.text() === '终止实验')!.attributes('disabled')).toBeUndefined();
    expect(paused.find('.cp-console__actions').text()).not.toContain('按原输入重跑');
    expect(paused.find('.cp-bbstate').text()).toContain('已暂停（可继续运行）');
    expect(paused.find('.cp-bbstate').text()).toContain('已暂停：点「继续运行」从断点续跑');
    expect(paused.find('.cp-bbstate').text()).toContain('最后活动');
    expect(paused.findAll('.cp-bbstate button').map((b) => b.text())).toEqual(['课堂记录', '执行日志']);
    expect(paused.find('.mk-hero__pills .mk-badge').text()).toBe('已暂停');
    paused.unmount();

    // 终态黑盒：重跑可点 —— 会新建会话 + 重新消耗 AI 调用，故先二次确认（2026-10-19 运营走查）
    stableVirtualApi.getVirtualSession.mockResolvedValue(blackboxPayload('completed'));
    stableVirtualApi.rerunBlackboxVirtualSession.mockResolvedValue({ data: { data: { id: 'vs_bb_new' } } });
    const done = await mountCockpit('session', 'vs_bb_1');
    const doneRerun = done.findAll('.mk-hero__actions button').find((b) => b.text() === '按原输入重跑')!;
    expect(doneRerun.attributes('disabled')).toBeUndefined();
    await doneRerun.trigger('click');
    await settle();
    // 弹确认框、且此刻还没打扰后端
    expect(confirmState.open).toBe(true);
    expect(confirmState.title).toBe('按原输入重跑');
    expect(confirmState.message).toContain('消耗新的 AI 调用');
    expect(stableVirtualApi.rerunBlackboxVirtualSession).not.toHaveBeenCalled();
    // 取消 → 不发请求（原实现直接重跑，无任何确认）
    settleConfirm(false);
    await settle();
    expect(stableVirtualApi.rerunBlackboxVirtualSession).not.toHaveBeenCalled();
    // 二次点击并确认 → 才发请求
    await doneRerun.trigger('click');
    await settle();
    settleConfirm(true);
    await settle();
    expect(stableVirtualApi.rerunBlackboxVirtualSession).toHaveBeenCalledWith('vs_bb_1');
    done.unmount();

    // 辅助模式：黑盒人工入口不出现
    stableVirtualApi.getVirtualSession.mockResolvedValue(virtualLearningPayload());
    const assisted = await mountCockpit('session', 'vs_1');
    expect(assisted.findAll('.cp-console__actions button').map((b) => b.text())).not.toContain('终止实验');
    assisted.unmount();
  });

  it('黑盒生命周期统一：正在暂停 / 排队中 各只有一张控制面与一套状态词', async () => {
    // 2026-12-18 用户「暂停后控制区很奇怪，不同生命周期要统一」：
    // 正在暂停（stopRequested=true、主循环仍可能在收尾）不给继续/开始/重跑，
    // 侧栏只读状态；「已暂停」只能等真正停住后出现。
    stableVirtualApi.getVirtualSession.mockResolvedValue(blackboxPayload('running', {
      stageResults: {
        autopilot: { status: 'running', stopRequested: true, steps: 3, startedAt: '2026-12-04T08:30:00.000Z', heartbeatAt: '2026-12-04T08:40:00.000Z' },
      },
    }));
    const stopping = await mountCockpit('session', 'vs_bb_stopping');
    expect(stopping.find('.mk-hero__pills .mk-badge').text()).toBe('正在暂停');
    const stoppingBtns = stopping.findAll('.cp-console__actions button');
    expect(stoppingBtns.map((b) => b.text())).toEqual(['正在暂停（等待当前回合返回）…', '终止实验']);
    expect(stoppingBtns[0].attributes('disabled')).toBeDefined();
    expect(stopping.find('.cp-console__actions').text()).not.toContain('按原输入重跑');
    expect(stopping.find('.cp-console__actions').text()).not.toContain('继续运行');
    expect(stopping.find('.cp-console__note').text()).toContain('正在等待当前回合收尾');
    const stoppingCard = stopping.find('.cp-bbstate');
    expect(stoppingCard.classes()).toContain('cp-bbstate--warn');
    expect(stoppingCard.find('.mk-card__meta').text()).toBe('正在暂停');
    expect(stoppingCard.text()).toContain('正在暂停：等当前回合返回后停住');
    expect(stoppingCard.text()).toContain('正在等待当前回合收尾');
    expect(stoppingCard.text()).not.toContain('已暂停：点「继续运行」');
    expect(stoppingCard.findAll('button').map((b) => b.text())).toEqual(['课堂记录', '执行日志']);
    expect(stopping.find('.cp-run').text()).toContain('正在暂停 · 等待当前回合收口');
    expect(stopping.find('.cp-run').text()).not.toContain('已请求停止自动运行');
    stopping.unmount();

    // 排队中：唯一主操作是取消排队；hero / 卡片 / 运行状态同读「排队中」。
    stableVirtualApi.getVirtualSession.mockResolvedValue(blackboxPayload('running', {
      stageResults: { autopilot: { status: 'queued', queuePosition: 2 } },
    }));
    const queued = await mountCockpit('session', 'vs_bb_queued');
    expect(queued.find('.mk-hero__pills .mk-badge').text()).toBe('排队中');
    expect(queued.findAll('.cp-console__actions button').map((b) => b.text()))
      .toEqual(['取消排队（第 2 位）', '终止实验']);
    expect(queued.find('.cp-bbstate .mk-card__meta').text()).toBe('排队中');
    expect(queued.find('.cp-console__note').text()).toContain('正在排队等待运行名额');
    queued.unmount();
  });

  it.each(['timeout', 'finalization_failed', 'discarded', 'superseded'])(
    '异常终态 %s 也按终态处理：当前阶段读数挂「中断」，自动运行按钮禁用（D8 扩展）',
    async (status) => {
      const payload = virtualLearningPayload();
      payload.data.status = status;
      payload.data.currentStage = 'path';
      payload.data.runtime.status = status;
      payload.data.runtime.currentStage = 'path';
      payload.data.stageResults.path = {};
      payload.data.runtime.stageStatus.path = { learningPathId: 'lp_v1', generated: true };
      stableVirtualApi.getVirtualSession.mockResolvedValue(payload);
      const w = await mountCockpit('session', 'vs_1');
      const steps = w.findAll('.cp-steptab');
      expect(steps[1].classes()).toContain('cp-steptab--active');
      expect(steps[1].find('.cp-steptab__num').text()).toContain('中断');
      const ap = w.findAll('button').find((b) => b.text() === '自动运行');
      expect(ap, '终态会话不再提供可点的自动运行').toBeTruthy();
      expect(ap!.attributes('disabled')).toBeDefined();
      w.unmount();
    }
  );

  it('已放弃会话停在 Path：当前阶段读数挂「中断」，不再写「进行中」（D8）', async () => {
    const payload = virtualLearningPayload();
    payload.data.status = 'abandoned';
    payload.data.currentStage = 'path';
    payload.data.runtime.status = 'abandoned';
    payload.data.runtime.currentStage = 'path';
    payload.data.stageResults.path = {};
    payload.data.runtime.stageStatus.path = { learningPathId: 'lp_v1', generated: true };
    stableVirtualApi.getVirtualSession.mockResolvedValue(payload);
    const w = await mountCockpit('session', 'vs_1');
    const steps = w.findAll('.cp-steptab');
    expect(steps[1].classes()).toContain('cp-steptab--active');
    expect(steps[1].find('.cp-steptab__num').text()).toContain('中断');
    w.unmount();
  });

  it('虚拟控制台：H1 同为路径名，状态 pill 仍报运行态（不由真实控制台的路径状态规则改写）', async () => {
    // 2026-11-02 P0-3 的规则只改真实控制台：虚拟控制台的可操作对象是整个虚拟运行，
    // 运行态（进行中/已放弃）不能被「路径学习中」顶掉。
    stableVirtualApi.getVirtualSession.mockResolvedValue(virtualLearningPayload());
    stableVirtualApi.getVirtualSessionPathStatus.mockResolvedValue({
      data: { status: 'active', path: { id: 'lp_v1', title: 'Python 虚拟路径', status: 'active' } }
    });
    const w = await mountCockpit('session', 'vs_1');
    expect(w.find('.mk-hero__title').text()).toBe('Python 虚拟路径');
    expect(w.find('.mk-hero__pills .mk-badge').text()).toBe('进行中');
    w.unmount();
  });

  it('自动运行启动前二次确认：说清终点/回合上限/预算，取消则不调用后端（D9）', async () => {
    stableVirtualApi.getVirtualSession.mockResolvedValue(virtualLearningPayload());
    const w = await mountCockpit('session', 'vs_1');
    const btn = w.findAll('.cp-console__actions button').find((b) => b.text() === '自动运行')!;
    expect(btn).toBeTruthy();
    await btn.trigger('click');
    await settle();
    expect(confirmState.open).toBe(true);
    expect(confirmState.title).toBe('启动自动运行');
    expect(confirmState.message).toContain('路径全部完成');
    expect(confirmState.message).toContain('成本护栏');
    expect(stableVirtualApi.autopilotStart).not.toHaveBeenCalled();
    settleConfirm(false);
    await settle();
    expect(stableVirtualApi.autopilotStart).not.toHaveBeenCalled();
    await btn.trigger('click');
    await settle();
    settleConfirm(true);
    await settle();
    expect(stableVirtualApi.autopilotStart).toHaveBeenCalledWith('vs_1', { maxTurns: expect.any(Number) });
    w.unmount();
  });

  it('「每课回合上限」只声明本屏临时值与越界处理（不再解释机制、不再指路画像）', async () => {
    stableVirtualApi.getVirtualSession.mockResolvedValue(virtualLearningPayload());
    const w = await mountCockpit('session', 'vs_1');
    await w.findAll('.cp-steptab')[2].trigger('click'); // Learn 页签（回合上限只在这一页出现）
    await settle();
    const cap = w.find('.cp-turn-cap');
    expect(cap.exists()).toBe(true);
    expect(cap.attributes('title')).not.toContain('保存');
    expect(cap.attributes('title')).toContain('本屏临时值');
    expect(cap.attributes('title')).not.toContain('运行预算');
    expect(w.find('.cp-turn-cap-label').attributes('title')).toContain('只作用于接下来这一次推进');
    w.unmount();
  });

  it('顶栏按钮簇与状态徽章同源（2026-10-19 运营走查；五轮 P7 收紧）：自动运行已停的会话不再给「暂停/继续」', async () => {
    // 复现原缺陷：会话 status 仍是 running、autopilot.status 已是 stopped。
    // 修前 lifeStateCockpit 只看 status+isPaused → 判 running → 顶栏给「暂停」，
    // 而同屏状态徽章/运行状态卡按 runLifecycleState 判 paused → 一个会话两个状态词。
    const payload = virtualLearningPayload();
    payload.data.status = 'running';
    payload.data.runtime.status = 'running';
    payload.data.stageResults.autopilot = { status: 'stopped' };
    stableVirtualApi.getVirtualSession.mockResolvedValue(payload);
    const w = await mountCockpit('session', 'vs_1');
    const heroBtns = w.find('.cp-hero, .mk-hero, .cp').findAll('.mk-btn').map((b) => b.text());
    // 2026-10-31 五轮评审 P7：自动运行停机（会话未冻结）时 hero「继续」与操作栏主钮
    // 「自动运行」同义——hero 只留 终止，恢复推进统一走操作栏「自动运行」
    expect(heroBtns).not.toContain('继续');
    expect(heroBtns).not.toContain('暂停');
    w.unmount();
  });

  it('启动窗口：会话 status 仍是 created、autopilot 已在跑时，徽章读「进行中」', async () => {
    const payload = virtualLearningPayload();
    payload.data.status = 'created';
    payload.data.runtime.status = 'created';
    payload.data.stageResults.autopilot = { status: 'running', steps: 0 };
    stableVirtualApi.getVirtualSession.mockResolvedValue(payload);
    const w = await mountCockpit('session', 'vs_1');
    expect(w.find('.mk-hero__pills .mk-badge').text()).toBe('进行中');
    w.unmount();
  });

  it('辅助模式暂停：徽章与运行状态卡同读「已暂停」，主操作改「继续运行」', async () => {
    // 2026-12-10 启停走查：会话 status 仍是 running、autopilot.status=stopped 时，
    // 修前 hero 写「进行中」、卡 meta 也写「进行中」，与右栏「已停止自动运行」互相打架。
    const payload = virtualLearningPayload();
    payload.data.status = 'running';
    payload.data.runtime.status = 'running';
    payload.data.stageResults.autopilot = { status: 'stopped', steps: 4 };
    stableVirtualApi.getVirtualSession.mockResolvedValue(payload);
    const w = await mountCockpit('session', 'vs_1');
    expect(w.find('.mk-hero__pills .mk-badge').text()).toBe('已暂停');
    const cardMeta = w.findAll('.mk-card__meta').map((n) => n.text());
    expect(cardMeta).toContain('已暂停');
    const actionTexts = w.findAll('.cp-console__actions button').map((b) => b.text());
    expect(actionTexts).toContain('继续运行');
    expect(actionTexts).not.toContain('自动运行');
    w.unmount();
  });

  it('辅助模式运行中：主操作写「暂停」而不是「停止自动运行」', async () => {
    const payload = virtualLearningPayload();
    payload.data.status = 'running';
    payload.data.runtime.status = 'running';
    payload.data.stageResults.autopilot = { status: 'running', steps: 2 };
    stableVirtualApi.getVirtualSession.mockResolvedValue(payload);
    const w = await mountCockpit('session', 'vs_1');
    const actionTexts = w.findAll('.cp-console__actions button').map((b) => b.text());
    expect(actionTexts).toContain('暂停');
    expect(actionTexts).not.toContain('停止自动运行');
    w.unmount();
  });

  it('终止走会话级终止（dryRun=false），不再只停教学循环', async () => {
    // 2026-12-10 启停走查：goal/path 阶段点「终止」原先调 stop-learning，只落 manualStop，
    // 会话仍 running，顶栏却同时出现「重试/终止/删除」与「自动运行」。
    const payload = virtualLearningPayload();
    payload.data.status = 'running';
    payload.data.currentStage = 'goal';
    payload.data.runtime.status = 'running';
    payload.data.runtime.currentStage = 'goal';
    stableVirtualApi.getVirtualSession.mockResolvedValue(payload);
    const w = await mountCockpit('session', 'vs_1');
    const stop = w.find('.mk-hero__actions').findAll('button').find((b) => b.text() === '终止')!;
    expect(stop).toBeTruthy();
    await stop.trigger('click');
    await settle();
    expect(confirmState.title).toBe('终止会话');
    settleConfirm(true);
    await settle();
    expect(stableVirtualApi.terminateVirtualSessions).toHaveBeenCalledWith({
      sessionIds: ['vs_1'],
      dryRun: false
    });
    expect(stableVirtualApi.stopVirtualLearning).not.toHaveBeenCalled();
    w.unmount();
  });

  it('运行状态面板接线：自动运行排队时给出位次（驱动器行；纯函数另有专测）', async () => {
    const payload = virtualLearningPayload();
    payload.data.stageResults.autopilot = { status: 'queued', queuePosition: 2 };
    stableVirtualApi.getVirtualSession.mockResolvedValue(payload);
    const w = await mountCockpit('session', 'vs_1');
    const lines = w.findAll('.cp-run__autopilot-result').map((n) => n.text());
    expect(lines.some((t) => t.includes('排队中 · 第 2 位'))).toBe(true);
    expect(lines.every((t) => !t.includes('最后心跳'))).toBe(true); // 排队不报心跳（没有主循环在跑）
    w.unmount();
  });

  it('「教学闭环定位」卡已下线（2026-10-19 用户走查「这不重复吗」→ 拍板删卡）：五环与 stepper 同源同态，属纯重复', async () => {
    // 原卡：前四环由 stageDone/stageActive 派生（与下方 stepper 同一对判据）、第五环「记忆复习」
    // 无对应阶段恒「未进入」，即不含 stepper 之外的任何会话状态，只多出一套更长的阶段名。
    // 负信息修正（2026-10-06 审核 #46）随之失去载体——阶段状态唯一落点是 stepper 瓦片。
    stableVirtualApi.getVirtualSession.mockResolvedValue(virtualLearningPayload());
    const w = await mountCockpit('session', 'vs_1');
    expect(w.findAll('.cp-loop__step')).toHaveLength(0);
    expect(w.findAll('.cp-loop__arrow')).toHaveLength(0);
    expect(w.text()).not.toContain('教学闭环定位');
    // 阶段状态仍完整可读（迁移目标在位）：四枚瓦片 + done/active/idle
    const steps = w.findAll('.cp-steptab');
    expect(steps).toHaveLength(4);
    expect(steps.map((s) => s.classes().find((c) => c.startsWith('cp-steptab--')))).toEqual([
      'cp-steptab--done', 'cp-steptab--done', 'cp-steptab--active', 'cp-steptab--idle'
    ]);
    w.unmount();

    stableVirtualApi.getRealSessionConsole.mockResolvedValue(realTeachingPayload());
    const real = await mountCockpit('session-real', 'ts_re_1');
    expect(real.text()).not.toContain('教学闭环定位');
    real.unmount();
  });

  /* 2026-12-05 一体式单行步骤 Tab：done/active/idle 三态改由前缀标记表达，
     状态胶囊与「已完成」文字标全部退役；读数每格只报一个不重影的数字。
     2026-12-14：标记从 ✓/●/○ 字符换成 Lucide Check + CSS 圆点。 */
  it('阶段推进：单行 Tab 的三态图形（无外层卡与卡头）；点击切换阶段页签', async () => {
    stableVirtualApi.getVirtualSession.mockResolvedValue(virtualLearningPayload());
    const w = await mountCockpit('session', 'vs_1');

    const steps = w.findAll('.cp-steptab');
    expect(steps).toHaveLength(4);
    // 三态按 class 判定（标记与颜色同源，读同一份 stepState）
    expect(steps[0].classes()).toContain('cp-steptab--done');
    expect(steps[1].classes()).toContain('cp-steptab--done');
    expect(steps[2].classes()).toContain('cp-steptab--active');
    expect(steps[3].classes()).toContain('cp-steptab--idle');
    // 标记：已完成 Check / 进行中与未进入圆点（未进入多一枚 is-idle）
    expect(steps[0].find('.cp-steptab__mark svg').exists()).toBe(true);
    expect(steps[0].find('.cp-steptab__mark-dot').exists()).toBe(false);
    expect(steps[2].find('.cp-steptab__mark-dot').exists()).toBe(true);
    expect(steps[3].find('.cp-steptab__mark-dot').exists()).toBe(true);
    expect(steps[3].find('.cp-steptab__mark').classes()).toContain('is-idle');
    // 读数只报学习者发言轮次（不含「学习者发言」前缀，四个 Tab 并排要短）
    expect(steps[0].find('.cp-steptab__num').text()).toBe('1 轮');
    // 状态胶囊体系整体退役
    expect(w.findAll('.cp-steptab__state')).toHaveLength(0);
    expect(w.findAll('.cp-steptab__done')).toHaveLength(0);

    // 2026-11-09 头部降噪：外层卡与整个卡头（标题 /「阶段已推进 N / 4」/ 下游直达按钮）撤除，
    // 阶段条压成一行 40px 的分段步骤条；完成口径改由本条 title 承担。
    expect(w.find('.cp-stepcard').exists()).toBe(false);
    expect(w.find('.cp-stepjumps').exists()).toBe(false);
    expect(w.find('.cp-steptabs').attributes('title')).toContain('阶段完成');
    expect(w.findAll('.cp-steptabs .mk-stat')).toHaveLength(0);
    expect(w.find('.cp-stepstrip').exists()).toBe(false);

    // stepper 步点即阶段页签（原 cp-stage tab 导航收敛至此）：点击 Goal → Goal 对话卡出现
    await steps[0].trigger('click');
    await settle();
    expect(w.find('[role="tabpanel"][aria-labelledby="cp-tab-goal"]').exists()).toBe(true);
    expect(w.text()).toContain('目标对话');

    w.unmount();
  });

  it('回合记录：真实会话不渲染（阶段面板已承载同一份转录，同屏再列一张是重复）', async () => {
    stableVirtualApi.getRealSessionConsole.mockResolvedValue(realTeachingPayload());
    const w = await mountCockpit('session-real', 'ts_re_1');

    // 2026-10-11 走查「goal 阶段对话记录会和记录会不会重复了」：真实控制台的阶段面板就是转录本体，
    // 回合记录曾是它的表格翻版（也曾把 Goal 段错拼进来），故真实模式整卡不渲染。
    expect(w.find('.cp-turns').exists()).toBe(false);
    expect(w.text()).not.toContain('回合记录');
    // 2026-10-18 用户走查「这类文案」：装配自述句（按序合并）从可见 meta 撤下，
    // 范围事实留「目标与课堂两段」，合并规则进卡头 title
    expect(w.text()).not.toContain('按序合并');

    w.unmount();
  });

  it('回合记录：Goal 页只补课堂段（目标段由对话卡承载；卡归位 Goal 页）', async () => {
    stableVirtualApi.getVirtualSession.mockResolvedValue(virtualLearningPayload());
    const w = await mountCockpit('session', 'vs_1');
    await w.findAll('.cp-steptab')[0].trigger('click'); // Goal 页签（2026-10-12 四页拆分：回合记录归位 Goal 页）
    await settle();

    // 2026-10-31 三轮评审 P1：Goal 页签上方「目标对话」气泡卡已全文渲染目标段，回合表
    // 再逐字复读且时间列全是「—」——此页签只补课堂段（learn- 行），卡名改「课堂回合」
    const rows = w.findAll('.cp-turns tbody tr');
    expect(rows).toHaveLength(2); // 2 条课堂（目标段 1 条不再复读）
    expect(rows[0].find('.mk-badge').text()).toBe('虚拟学习者');
    expect(rows[1].find('.mk-badge').text()).toBe('教师');
    expect(w.text()).toContain('课堂回合');
    // 尾部「目标段由对话卡全文呈现」已撤（2026-11-03）：它解释哪张卡承载哪一段，属布局自述
    // 2026-11-30：抬头「2 条课堂对话」也撤除——下方表格行数已给出同一读数
    expect(w.text()).not.toContain('条课堂对话');

    w.unmount();
  });

  it('知识状态更新：真实 knowledgeState 渲染为本课状态胶囊（progress 缺失回退状态词，不硬造 ±Δ）', async () => {
    stableVirtualApi.getRealSessionConsole.mockResolvedValue(realTeachingPayload());
    const w = await mountCockpit('session-real', 'ts_re_1');
    await w.findAll('.cp-steptab')[2].trigger('click'); // Learn 页签（2026-10-12 四页拆分：卡归位 Learn 页）
    await settle();

    const pills = w.findAll('.cp-know-pill');
    expect(pills.map((r) => r.find('.cp-know-pill__name').text())).toEqual(['变量与赋值', '函数参数', '作用域']);
    expect(pills.map((r) => r.find('.cp-know-state').text())).toEqual(['已掌握', '学习中', '待复习']);
    expect(pills.filter((p) => p.find('.cp-know-pill__val').exists()).map((r) => r.find('.cp-know-pill__val').text())).toEqual(['92%', '46%']);
    // 原型的 ±百分比增量为假数据：后端无增量字段，页面不得出现 ± 值
    expect(w.find('.cp-know-list').text()).not.toMatch(/[+-]\d+%/);

    w.unmount();
  });

  it('知识状态更新：只渲染在 Learn 页（2026-10-12 四页拆分：课堂数据不进别的阶段页）+ 进度与状态两维并列', async () => {
    const payload = realTeachingPayload(); // kind=teaching + currentStage=wrapup ⇒ 默认落总结页签
    payload.data.teaching.knowledgeState = [
      { name: '定位与列式环节', status: 'learning', progress: 100 },
      { name: '估算耗时判断', status: 'mastered', progress: 100 }
    ];
    stableVirtualApi.getRealSessionConsole.mockResolvedValue(payload);
    const w = await mountCockpit('session-real', 'ts_re_1');

    // Goal 页不渲染
    await w.findAll('.cp-steptab')[0].trigger('click');
    await settle();
    expect(w.text()).not.toContain('本课知识状态');

    await w.findAll('.cp-steptab')[2].trigger('click'); // Learn 页签
    await settle();
    const bar = w.find('.cp-lesson-bar');
    expect(bar.exists()).toBe(true);
    const pills = bar.findAll('.cp-know-pill');
    // 2026-10-11 走查：进度与状态是两维，原先只显进度，100% + status=learning 被读成「已掌握」
    expect(pills[0].find('.cp-know-pill__val').text()).toBe('100%');
    expect(pills[0].find('.cp-know-state').text()).toBe('学习中');
    expect(pills[0].find('.cp-know-state').attributes('data-tone')).toBe('info');
    expect(pills[1].find('.cp-know-state').text()).toBe('已掌握');
    // 2026-12-01：状态来源跟着选中课点名；没有课映射时回落「会话知识状态」，不再写死「最近一次课堂」
    expect(bar.text()).toContain('本课知识状态');
    expect(bar.text()).not.toContain('最近一次课堂');

    // 切到 总结 页 → 整卡退场（课堂数据不进总结页）
    await w.findAll('.cp-steptab')[3].trigger('click');
    await settle();
    expect(w.text()).not.toContain('本课知识状态');

    w.unmount();
  });

  /* 2026-12-05 归位：advisory 不再是一条横跨四阶段的常驻横幅，
     而是落到触发它的那一节课的 04 总结 里。本夹具只喂了扁平 title/text、
     没有课次历史，所以这里验的是「全局黄条已不存在」而不是「卡片出现」——
     卡片渲染由 sessionCockpit.real 的建议用例覆盖。 */
  it('无知识数据整卡不渲染（双栏收单栏）；虚拟会话 hero 副文带学习者名；全局 advisory 条已撤', async () => {
    const payload = virtualLearningPayload();
    payload.data.advisory = { priority: 'low', title: '节奏偏慢', text: '可适当加快' };
    stableVirtualApi.getVirtualSession.mockResolvedValue(payload);
    const w = await mountCockpit('session', 'vs_1');

    expect(w.text()).not.toContain('本课知识状态');
    // 2026-10-12 四页拆分：共享 .cp-detail-grid 退役（会话级卡片归位各阶段页）
    expect(w.find('.cp-detail-grid').exists()).toBe(false);

    expect(w.find('.mk-hero__sub').text()).toContain('学习者 王小明');

    // 2026-12-05：那条横跨四阶段的常驻黄条已撤（建议归位到课次）
    expect(w.find('.cp-advisory').exists()).toBe(false);

    w.unmount();
  });

  it('目标页宽屏两栏：右栏直接复用 C 端确认面板（只读），不再手写扁平字段', async () => {
    const src = readFileSync(SESSION_COCKPIT_SRC, 'utf8');
    // 2026-12-03 收口：全局组（目标 / 路径）共用 1fr + 320px，切 Tab 右栏竖线不动
    expect(src).toMatch(/\.cp-goal-grid\s*\{[\s\S]{0,200}?grid-template-columns:\s*minmax\(0,\s*1fr\)\s+320px/)
    expect(src).not.toContain('max-width: 760px')

    const payload = realTeachingPayload();
    // 后端 goal.proposal = { proposal: collectedData.confirmedProposal, confirmation: lastConfirmation }
    payload.data.goal.proposal = {
      proposal: {
        real_problem: '周报取数全靠手动复制',
        first_deliverable: '独立写出周报取数查询',
        plannedMilestones: 3,
        previewStages: ['取数基础：认识 SELECT 与 WHERE', '聚合与分组：GROUP BY', '周报实战：口径对齐'],
        // 历史会话可能残留已退役字段：前端应忽略，不再渲染快速自测。
        prerequisiteDiagnostics: [
          { probeId: 'p1', targetConcept: 'SQL', question: '你是否写过 WHERE 条件？', options: [{ id: 'A', text: '写过' }, { id: 'B', text: '没写过' }] }
        ]
      },
      confirmation: { at: '2026-09-30T08:35:00.000Z', channel: 'chat', replyPreview: '就按这个方案' }
    };
    payload.data.conversations.goal.messages = [
      { role: 'user', content: '我想学 SQL 取数', time: '2026-09-30T08:30:00.000Z' },
      { role: 'assistant', content: '先聊聊你的基础…', time: '2026-09-30T08:30:10.000Z' },
      { role: 'user', content: '会一点 SELECT', time: '2026-09-30T08:31:00.000Z' },
      { role: 'assistant', content: '我整理了三个方向，请确认', time: '2026-09-30T08:34:00.000Z' },
      { role: 'user', content: '就按这个方案', time: '2026-09-30T08:35:00.000Z' }
    ];
    stableVirtualApi.getRealSessionConsole.mockResolvedValue(payload);
    const w = await mountCockpit('session-real', 'ts_re_1');
    await w.findAll('.cp-steptab')[0].trigger('click'); // 目标对话页签
    await settle();

    const grid = w.find('.cp-goal-grid');
    expect(grid.exists()).toBe(true);
    expect(grid.find('.cp-goal-convo').exists()).toBe(true);
    const panel = grid.find('.cp-goal-panel');
    expect(panel.exists()).toBe(true);
    expect(panel.find('.cp-goal-panel__title').text()).toContain('目标确认方案');
    // 复用 C 端面板结构（预计产出 / 路径大纲），后台不再有第二套字段块
    expect(panel.find('.proposal').exists()).toBe(true);
    expect(panel.findAll('.cp-goal-panel__stat')).toHaveLength(0);
    expect(panel.find('.proposal__row').text()).toContain('预计产出');
    expect(panel.find('.proposal__row').text()).toContain('独立写出周报取数查询');
    expect(panel.find('.proposal__stages-label').text()).toContain('3 个方向');
    expect(panel.findAll('.pstep')).toHaveLength(3);
    // 静态前置自测已退役：历史字段即使还在 payload 里也不再渲染
    expect(panel.find('.probe__q').exists()).toBe(false);
    expect(panel.find('.proposal__probes').exists()).toBe(false);
    // 只读模式：确认 / 继续微调 / 关闭一律不可见
    expect(panel.find('.proposal__foot').exists()).toBe(false);
    expect(panel.find('.proposal__x').exists()).toBe(false);
    // 已确认状态与确认轮次（第 5 条用户消息）
    expect(panel.find('.mk-badge').text()).toBe('已确认 · 第 5 轮确认');
    // 对话仍在左栏
    expect(grid.find('.cp-goal-convo .cp-transcripts').exists()).toBe(true);
    // 2026-12-18 用户走查：左栏顶部「N 条对话 · 已确认」口径行撤掉——对话本身、目标页签轮数、
    // 右栏确认徽章已把同一信息说清，不再在左栏顶贴一行占位复读。
    expect(grid.find('.cp-goal-convo .cp-stage-meta').exists()).toBe(false);
    expect(grid.find('.cp-goal-convo').text()).not.toContain('条对话');
    // 事件锚点：展示面板落在确认前最近一条助手消息后，确认落在用户确认消息后
    expect(grid.findAll('.cp-goal-event').map((n) => n.text())).toEqual([
      '── 向学习者展示了目标确认面板 · 同步至方案预览 ──',
      '── 学习者已确认方案，进入路径生成 ──'
    ]);

    w.unmount();
  });

  it('目标页右栏：C 端已了解的情况（4/7 三态）与目标确认方案同时显示，只读不重复 C 端动作', async () => {
    const payload = realTeachingPayload();
    payload.data.goal.stage = 'completed';
    payload.data.goal.status = 'completed';
    payload.data.goal.learnerProfile = {
      stage: 'completed',
      understanding: {
        surface_goal: '对 AI 为什么会涌现、为什么会产生幻觉一直停留在科普层面',
        pain_points: ['对 AI 为什么会涌现、为什么会产生幻觉一直停留在科普层面', '不想只学提示词技巧'],
        background_experience: '日常高频使用 AI；了解科普层面的涌现与幻觉说法',
        available_resources: { time_per_session: '25分钟' },
        success_criteria: { observable_result: '能用训练目标与下一 token 预测机制解释涌现与幻觉的成因' }
      },
      collected: { surface_goal: '对 AI 为什么会涌现、为什么会产生幻觉一直停留在科普层面', motivation: null, expected_time: null }
    };
    payload.data.goal.proposal = {
      proposal: { real_problem: '对 AI 为什么会涌现、为什么会产生幻觉一直停留在科普层面', first_deliverable: '能解释涌现与幻觉的成因', plannedMilestones: 2 },
      confirmation: { at: '2026-09-30T08:35:00.000Z', channel: 'chat' }
    };
    stableVirtualApi.getRealSessionConsole.mockResolvedValue(payload);
    const w = await mountCockpit('session-real', 'ts_re_1');
    await w.findAll('.cp-steptab')[0].trigger('click');
    await settle();

    const side = w.find('.cp-goal-side');
    expect(side.find('.cp-goal-understood').exists()).toBe(true);
    expect(side.find('.cp-goal-understood__title').text()).toContain('C 端已了解的情况');
    expect(side.find('.cp-goal-understood__count').text().replace(/\s+/g, '')).toBe('5/7');
    expect(side.find('.cp-goal-understood__stage').text().trim()).not.toBe('');
    expect(side.findAll('.up-field--done')).toHaveLength(5);
    expect(side.findAll('.up-field--default')).toHaveLength(0);
    expect(side.findAll('.up-tag').map((n) => n.text())).toEqual(['○学习动机', '○期望周期']);
    // 目标确认方案仍在右侧，不被新面板顶掉
    expect(side.find('.cp-goal-panel').exists()).toBe(true);
    expect(side.find('.cp-goal-panel__title').text()).toContain('目标确认方案');
    // 只读对照：不出现 C 端专属操作
    expect(side.find('.cp-goal-understood').text()).not.toContain('开始新规划');
    w.unmount();
  });

  it('目标页：仅看学习者过滤助手长段追问；未确认时右栏标「预览中 · 待确认」', async () => {
    const payload = realTeachingPayload();
    payload.data.goal.stage = 'collecting';
    payload.data.goal.status = 'active';
    payload.data.goal.proposal = {
      proposal: { real_problem: '周报取数全靠手动复制', first_deliverable: '独立写出周报取数查询', plannedMilestones: 2, previewStages: ['取数基础', '周报实战'] },
      confirmation: null
    };
    payload.data.conversations.goal.messages = [
      { role: 'user', content: '我想学 SQL 取数', time: '2026-09-30T08:30:00.000Z' },
      { role: 'assistant', content: '先聊聊你的基础…', time: '2026-09-30T08:30:10.000Z' },
      { role: 'user', content: '会一点 SELECT', time: '2026-09-30T08:31:00.000Z' },
      { role: 'assistant', content: '我整理了三个方向，请确认', time: '2026-09-30T08:34:00.000Z' }
    ];
    payload.data.runtime.currentStage = 'goal';
    payload.data.runtime.stageStatus.goal = { conversationId: 'gc_1', ready: false };
    payload.data.runtime.stageStatus.path = {};
    payload.data.runtime.bindings = { goalConversationId: 'gc_1' };
    payload.data.path = null;
    payload.data.stageResults.goal = {};
    payload.data.stageResults.path = null;
    stableVirtualApi.getRealSessionConsole.mockResolvedValue(payload);
    const w = await mountCockpit('session-real', 'ts_re_1');
    await w.findAll('.cp-steptab')[0].trigger('click');
    await settle();

    expect(w.find('.cp-goal-panel .mk-badge').text()).toBe('预览中 · 待确认');
    expect(w.find('.cp-goal-panel .proposal__row').text()).toContain('独立写出周报取数查询');
    // 未确认：只有「展示面板」锚点，没有确认锚点
    expect(w.findAll('.cp-goal-event').map((n) => n.text())).toEqual(['── 向学习者展示了目标确认面板 · 同步至方案预览 ──']);

    /* 2026-12-05：「仅看学习者」从目标卡头挪到步进 Tab 栏右端，形态也从 aria-pressed
       按钮改成 checkbox（它本质是一个持续生效的过滤开关，不是一次性动作）。 */
    const filter = w.find('.cp-steptabs__check input[type="checkbox"]');
    expect((filter.element as HTMLInputElement).checked).toBe(false);
    expect(w.findAll('.cp-goal-msg.is-teacher')).toHaveLength(2);
    await filter.setValue(true);
    await settle();
    expect(w.findAll('.cp-goal-msg.is-teacher')).toHaveLength(0);
    expect(w.findAll('.cp-goal-msg.is-learner')).toHaveLength(2);
    expect(w.find('.cp-goal-convo').text()).not.toContain('先聊聊你的基础');

    w.unmount();
  });

  it('微调（图4 学习阶段）：真实模式课堂对话——学习者卡带 is-real-learner、教师卡不带', async () => {
    stableVirtualApi.getRealSessionConsole.mockResolvedValue(realTeachingPayload());
    const w = await mountCockpit('session-real', 'ts_re_1');
    const learn = w.findAll('.cp-steptab').find((el) => el.find('.cp-steptab__name').text() === '学习')!;
    await learn.trigger('click');
    await settle();

    const learners = w.findAll('.cp-transcript__message.is-learner');
    expect(learners.length).toBeGreaterThan(0);
    // 每条学习者卡都带真实模式修饰类（右缩 + 深蓝底的钩子）
    expect(learners.every((el) => el.classes().includes('is-real-learner'))).toBe(true);
    // 教师卡（is-teacher）不得带该修饰类，保持原样
    const teachers = w.findAll('.cp-transcript__message.is-teacher');
    expect(teachers.length).toBeGreaterThan(0);
    expect(teachers.every((el) => !el.classes().includes('is-real-learner'))).toBe(true);

    w.unmount();
  });

  it('微调（图4）回归：学习者卡修饰类严格绑定 isRealMode——虚拟控制台（session）绝不带 is-real-learner', async () => {
    // 同用 .cp-transcript__message.is-learner 的虚拟控制台，若绑定不是「仅真实模式」，就会被误伤；
    // 源码断言保证修饰类只在 isRealMode 为真时出现，虚拟分支回落为纯 'is-learner'。
    const src = readFileSync(SESSION_COCKPIT_SRC, 'utf8');
    expect(src).toMatch(/isRealMode\s*\?\s*'is-learner is-real-learner'\s*:\s*'is-learner'/);

    // 真发一个虚拟挂载做对照：虚拟模式学习者卡确实不带该修饰类
    stableVirtualApi.getVirtualSession.mockResolvedValue(virtualLearningPayload());
    const w = await mountCockpit('session', 'vs_1');
    const learn = w.findAll('.cp-steptab').find((el) => el.find('.cp-steptab__name').text() === '学习')!;
    await learn.trigger('click');
    await settle();
    const learners = w.findAll('.cp-transcript__message.is-learner');
    // 虚拟课堂即便无转录也不应误带；有转录时同样不能带
    expect(learners.every((el) => !el.classes().includes('is-real-learner'))).toBe(true);
    w.unmount();
  });

  it('面板归一：头部 / 左主区 / 右栏同一套 mk-card 壳，空目标态不再重复「暂无记录」', async () => {
    const payload = virtualLearningPayload();
    payload.data.status = 'running';
    payload.data.currentStage = 'goal';
    payload.data.stageResults = {
      goal: { stage: 'in-progress', ready: false },
      path: null,
      teaching: {},
      autopilot: { status: 'running', steps: 0, mode: 'assisted' }
    };
    payload.data.runtime = {
      status: 'running',
      currentStage: 'goal',
      stageStatus: { goal: {}, path: {}, learning: {} },
      bindings: { goalConversationId: 'gc_v1' }
    };
    payload.data.conversations.goal.messages = [];
    stableVirtualApi.getVirtualSession.mockResolvedValue(payload);
    const w = await mountCockpit('session', 'vs_empty_goal');

    // 1) 头部：hero + 控制台在同一张 mk-card 里（2026-12-17 前是裸 hero + 独立圆角控制条）
    const head = w.find('.cp-headpanel');
    expect(head.exists()).toBe(true);
    expect(head.classes()).toContain('mk-card');
    expect(head.find('.cp-hero').exists()).toBe(true);
    expect(head.find('.cp-console').exists()).toBe(true);
    expect(w.find('.cp-headpanel > .cp-console').exists()).toBe(true);
    // 2) 右栏：预生成路径卡与折叠的运行状态是同一套 mk-card / 卡头 / cp-aside-body；
    //    运行状态不再用私有 cp-sidebar__section 自画描边圆角
    expect(w.findAll('.cp-sidebar > .mk-card').length).toBeGreaterThanOrEqual(2);
    expect(w.find('.cp-sidebar__section').classes()).toContain('mk-card');
    expect(w.find('.cp-sidebar__section .cp-aside-body').exists()).toBe(true);
    // 3) 控件：本页不再混用第二套 .cp-btn；控制台、hero、右栏全部走 mk-btn
    expect(w.find('.cp-console').findAll('.cp-btn')).toHaveLength(0);
    expect(w.find('.cp-console').findAll('.mk-btn').length).toBeGreaterThan(0);
    // 4) 虚拟学习者头像与画像页同语义（tone=learner → 紫），不再默认蓝
    expect(w.find('.mk-hero__avatar').classes()).toContain('mk-hero__avatar--learner');
    // 5) 空目标态：不再先挂「暂无记录」再挂「尚未产生目标对话」；统一用标准 MkEmptyState
    expect(w.find('.cp-stage-meta').exists()).toBe(false);
    const empty = w.find('.cp-goal-convo .mk-empty');
    expect(empty.exists()).toBe(true);
    expect(empty.text()).toContain('尚未产生目标对话');
    expect(empty.text()).toContain('自动运行开始后');
    expect(empty.classes()).not.toContain('mk-empty--compact');
    w.unmount();
  });

});

describe('SessionCockpit 首载失败错误态（state-matrix P2-2）', () => {
  it('全失败只显示 role=alert 错误态，不露截断 ID/加载中/页签/骨架；重试一次恢复', async () => {
    stableVirtualApi.getRealSessionConsole
      .mockRejectedValueOnce(new Error('service down'))
      .mockResolvedValueOnce(realTeachingPayload());
    const w = await mountCockpit('session-real', 'ts_re_1');
    const err = w.find('.mk-empty--error');
    expect(err.exists()).toBe(true);
    expect(err.attributes('role')).toBe('alert');
    expect(w.text()).toContain('会话数据加载失败');
    expect(w.find('.cp-headpanel').exists()).toBe(false);
    expect(w.find('.mk-skeleton').exists()).toBe(false);
    expect(w.text()).not.toContain('加载中');
    expect(w.text()).not.toContain('ts_re_1');
    await w.find('.mk-empty__action').trigger('click');
    await settle();
    expect(stableVirtualApi.getRealSessionConsole).toHaveBeenCalledTimes(2);
    expect(w.find('.mk-empty--error').exists()).toBe(false);
    expect(w.find('.mk-hero__title').text()).toBe('函数');
    w.unmount();
  });
});
