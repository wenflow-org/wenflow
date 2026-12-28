/**
 * LearnerDetail 学习者阶段切换 + FSRS 到期三态回归：
 * - 教学会话 pane 的阶段切换器：档位/计数从会话窗口的 milestoneIndex 派生（零新后端契约），
 *   单阶段不渲染，多阶段可筛选，meta 显示「N / M 条」；
 * - 到期列三态：timeAgo 对未来时间返回「刚刚」的失真修复（逾期 N 天 / 今天到期 / N 天后）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { nextTick } from 'vue';
import { chooseMkSelect, mkSelectLabels } from '@/components/mk/__tests__/mkSelect';
import { MK_CHART_PALETTES } from '@/components/mk/chartPalette';
import { evidenceLowConfidence } from '../evidence';

const listSessions = vi.hoisted(() => vi.fn());
const listGoals = vi.hoisted(() => vi.fn());
const listPaths = vi.hoisted(() => vi.fn());
const getMemoryTraces = vi.hoisted(() => vi.fn());
const getLearnerEvidence = vi.hoisted(() => vi.fn().mockResolvedValue({ items: [], domain: [], loadCurve: [] }));

const routeQuery = vi.hoisted(() => ({ tab: 'sessions' } as Record<string, string>));
const routerReplace = vi.hoisted(() => vi.fn());
const routerPush = vi.hoisted(() => vi.fn());

vi.mock('vue-router', () => ({
  useRoute: () => ({ query: routeQuery }),
  useRouter: () => ({ push: routerPush, replace: routerReplace }),
}));
vi.mock('../store', async () => {
  const { ref } = await import('vue');
  return {
    subPage: ref({ view: 'learner', id: 'u1', label: '' }),
    openSubPage: vi.fn(),
    setSubPageLabel: vi.fn(),
  };
});
vi.mock('../live', async () => {
  const { ref } = await import('vue');
  return {
    liveRefreshSeq: ref(0),
    liveLearners: ref([{ userId: 'u1', name: '测试学习者', pathId: 'lp1' }]),
    // 用户域：概览「账号信息」卡复用（与 UserAccountPane 同源），不新增接口
    liveUsers: ref([]),
    // 虚拟档案列表：boot 全量载入，学习者详情用它反查「虚拟档案 →」互跳入口（默认空 = 真人账号）
    liveVirtuals: ref([]),
  liveGetLearnerDetail: vi.fn().mockResolvedValue({
    model: {
      name: '测试学习者',
      knowledgeMemory: {
        currentPath: {
          learningPathId: 'lp1',
          pathTitle: '测试路径',
          progress: { totalTasks: 10, completedTasks: 3, totalMilestones: 3, completedMilestones: 1 },
          conceptStates: [],
        },
        globalSignals: {},
      },
    },
  }),
  liveGetLearnerEvidence: getLearnerEvidence,
  liveGetLearnerPredictions: vi.fn().mockResolvedValue(null),
  liveRecomputeLearner: vi.fn(),
  liveGetMemoryTraces: getMemoryTraces,
  timeAgo: (iso: string) => String(iso).slice(0, 10),
  errMsg: (e: unknown) => String(e),
  };
});
vi.mock('../evidence', () => ({
  evidenceDotTone: () => 'muted',
  evidenceLowConfidence: vi.fn(() => false),
  evidenceSignalZh: () => '',
  evidenceTypeZh: (t: string) => t,
  evidenceFullTooltip: () => '',
  evidenceConfidenceTone: () => 'muted',
  evidenceDensityTooltip: () => '',
  evidenceDetailText: (s: string) => s,
}));
vi.mock('../learner-profile', () => ({
  conceptBarTone: () => 'muted',
  conceptBarWidth: () => 0,
  memoryReviewUrl: (id: string) => `/admin/memory-review?userId=${id}`,
  transferReadinessZh: () => '—',
  misconceptionRiskZh: () => '—',
  // 叙述洞察渲染前会过一遍句读清洗；mock 里保持恒等，避免 undefined 把 computed 炸掉
  tidyNarrativeText: (s: string) => s,
  normalizeLearnerTab: (t: string) => t,
  levelFromXp: () => 1,
  // 等级词汇单点（LearnerDetail EN_ZH/画像卡引用，2026-10-02 起）
  levelWordZh: (v?: string | null) =>
    (({ beginner: '入门', intermediate: '进阶', advanced: '高级' } as Record<string, string>)[String(v || '').toLowerCase()] || String(v || '')),
  levelBadgeZh: (xp: number, level?: string | null) => {
    const l = `L${Math.floor(Math.sqrt(Math.max(0, xp) / 100)) + 1}`
    const word = (({ beginner: '入门', intermediate: '进阶', advanced: '高级' } as Record<string, string>)[String(level || '').toLowerCase()] || String(level || ''))
    return !word || word === l ? l : `${l} · ${word}`
  },
}));
vi.mock('@/api/adminApi', () => ({
  adminAuthApi: { getMe: vi.fn(async () => ({ data: { data: { id: '' } } })) },
  adminTeachingSessionsApi: { list: listSessions },
  adminGoalConversationsApi: { list: listGoals },
  // 路径视角开关的选项来源（GET /paths?userId=）
  adminLearningContentApi: { listPaths },
  // 记忆页签嵌入的 MemoryReview 面板会在挂载时拉明细：给 resolved 值防空 catch 炸响
  adminMemoryReviewApi: { detail: vi.fn().mockResolvedValue({ data: { data: null } }), recompute: vi.fn(), apply: vi.fn(), reject: vi.fn(), rollback: vi.fn(), conceptGraph: vi.fn() },
  // 必须给 resolved 值：loadDetail 对它 .then，undefined 会在 try 内同步抛 TypeError 炸掉后续 loadLdSessions
  getUserIncludingDeleted: vi.fn().mockResolvedValue({ data: { data: {} } }),
  // 证据页新增的建议归因命中率读侧（2026-10-21）：同样必须有函数，否则同步 TypeError 落进详情 catch
  adminOpsApi: { insightReliability: vi.fn().mockResolvedValue({ data: { data: null } }) },
  // 课堂只读预览抽屉（2026-11-11）：打开行时才请求 session-console
  adminVirtualLearnersApi: {
    getRealSessionConsole: vi.fn().mockResolvedValue({
      data: {
        data: {
          kind: 'teaching',
          sessionId: 's1',
          teaching: { topic: '会话 s1', status: 'completed', messages: [], wrapup: null },
        },
      },
    }),
  },
}));
vi.mock('../statusText', async () => {
  // 建议徽章读运营口径（2026-10-22）：用真实实现，别在 mock 里另写一份文案
  const actual = await vi.importActual<typeof import('../statusText')>('../statusText')
  return {
    ...actual,
    statusText: (s: string) => s,
    // C10 上收后教学 pane 徽章走 sessionStatusBadgeCls；本 mock 只需可调用返回空串（断言不涉及配色）
    sessionStatusBadgeCls: () => '',
    // 2026-10-11 深设计：进度列复用共享 statusText.sessionProgress* 四件套
    sessionProgressPct: (p: { taskIndex: number; totalTasks: number } | null) =>
      p && p.totalTasks > 0 ? Math.round((p.taskIndex / p.totalTasks) * 100) : null,
    sessionProgressText: (p: { taskIndex: number; totalTasks: number } | null) =>
      p && p.totalTasks > 0 ? `任务 ${p.taskIndex}/${p.totalTasks}` : '—',
    sessionProgressTone: () => null,
    sessionProgressDone: (s: string) => s === 'completed' || s === 'succeeded',
  }
});
vi.mock('../useConfirm', () => ({ askConfirm: vi.fn() }));
vi.mock('@/utils/toast', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }));
const copyText = vi.hoisted(() => vi.fn().mockResolvedValue(true));
vi.mock('@/utils/clipboard', () => ({ copyText }));

import LearnerDetail from '../LearnerDetail.vue';
import { liveUsers, liveVirtuals, liveGetLearnerDetail, liveLearners, type LiveVirtual } from '../live';
import { openSubPage, subPage } from '../store';
import { adminMemoryReviewApi } from '@/api/adminApi';

function sessionRow(id: string, milestoneIndex: number | null, status = 'completed') {
  return {
    id,
    topic: `会话 ${id}`,
    subject: 'concept-teaching',
    status,
    startTime: new Date().toISOString(),
    messageCount: 4,
    duration: 300,
    progress: milestoneIndex == null ? null : { milestoneIndex, totalMilestones: 3 },
  };
}

async function mountLd(sessions: ReturnType<typeof sessionRow>[]) {
  listSessions.mockResolvedValue({ data: { data: { items: sessions } } });
  const w = mount(LearnerDetail, {
    global: {
      stubs: {
        // 命名 + 接 props：压力曲线用例要读 option.xAxis.data 断言轴域
        MkChart: { name: 'MkChart', props: ['option'], template: '<div class="stub-chart" />' },
        // 命名 + 接 props：路径视角用例要断言页级作用域已接管（show-path-rail=false）
        MkGraphExplorer: { name: 'MkGraphExplorer', props: ['nodes', 'edges', 'paths', 'pathId', 'showPathRail'], template: '<div class="stub-graph" />' },
        RouterLink: { template: '<a><slot /></a>' },
        Teleport: { template: '<div class="stub-teleport"><slot /></div>' },
      },
    },
  });
  await flushPromises();
  return w;
}

describe('LearnerDetail 教学会话 pane：视角 + 阶段筛选', () => {
  /** 工具栏两组 chips 的选择器（2026-10-11 深设计：视角组与阶段组同排分域） */
  const stageChips = (w: ReturnType<typeof mount>) =>
    w.findAll('.ld-filtbar__grp[aria-label="按阶段筛选课堂"] .mk-pill');
  const viewChips = (w: ReturnType<typeof mount>) =>
    w.findAll('.ld-filtbar__grp[aria-label="课堂视角"] .mk-pill');

  beforeEach(() => {
    setActivePinia(createPinia());
    listSessions.mockReset();
    getMemoryTraces.mockReset().mockResolvedValue([]);
  });

  it('多阶段：阶段 chips 按里程碑升序带计数，点击筛选', async () => {
    const w = await mountLd([
      sessionRow('s1', 1),
      sessionRow('s2', 1),
      sessionRow('s3', 2),
      sessionRow('s4', null), // 无归因行不进档位，但留在「全部阶段」
    ]);
    // 列方言回归（2026-10-11 用户走查：阶段从身份副行拆成独立列；列序按叙事重排）
    // 2026-10-21：状态后补「课堂」列（正课/复习课/延伸课）
    // 2026-12-05：撤「课堂 ID」列——它把课堂主列压到 257px、任务标题整列截断，
    //   ID 移入只读抽屉副标题（可复制）
    expect(w.findAll('#ld-panel-sessions thead th').map((t) => t.text())).toEqual([
      '课堂', '阶段', '进度', '状态', '课堂类型', '互动', '课后总结', '时间',
    ]);
    const chips = stageChips(w);
    expect(chips.length).toBe(3); // 全部阶段 + 里程碑1 + 里程碑2
    expect(chips[0].text()).toContain('全部阶段 · 4');
    expect(chips[1].text()).toContain('里程碑 1 · 2');
    expect(chips[2].text()).toContain('里程碑 2 · 1');

    await chips[2].trigger('click');
    await flushPromises();
    const rows = w.findAll('tbody .ld-pane-row');
    expect(rows.length).toBe(1);
    expect(rows[0].text()).toContain('s3');
    // 阶段独立成列，身份副行只留路径
    expect(rows[0].findAll('td')[1].text()).toContain('里程碑 2/3');
    expect(rows[0].findAll('td')[0].text()).not.toContain('里程碑');
  });

  it('回到「全部阶段」恢复全量；切人/重载后失效档位自动复位', async () => {
    const w = await mountLd([sessionRow('s1', 1), sessionRow('s2', 2)]);
    await stageChips(w)[2].trigger('click');
    await flushPromises();
    expect(w.findAll('tbody .ld-pane-row').length).toBe(1);

    await stageChips(w)[0].trigger('click');
    await flushPromises();
    expect(w.findAll('tbody .ld-pane-row').length).toBe(2);
  });

  it('单阶段：不渲染阶段切换器（单档即全部）', async () => {
    const w = await mountLd([sessionRow('s1', 1), sessionRow('s2', 1)]);
    expect(w.find('.ld-filtbar__grp[aria-label="按阶段筛选课堂"]').exists()).toBe(false);
  });

  it('视角默认「有效」：隐藏废弃重试；头部读数给 有效/废弃 分档', async () => {
    const w = await mountLd([
      sessionRow('s1', 1),
      sessionRow('s2', 1, 'discarded'),
      sessionRow('s3', 1, 'discarded'),
    ]);
    expect(viewChips(w).map((c) => c.text())).toEqual(['有效 · 1', '已废弃 · 2', '窗口全部 · 3']);
    // 2026-10-23 走查：分档计数只在 pills 上，卡头只留作用域（不再复读 有效/废弃）
    const meta = w.find('#ld-panel-sessions .mk-card__meta').text();
    expect(meta).toContain('当前路径');
    expect(meta).not.toContain('有效');
    const rows = w.findAll('tbody .ld-pane-row');
    expect(rows.length).toBe(1);
    expect(rows[0].text()).toContain('s1');
  });

  it('切「已废弃」只看废弃；「窗口全部」恢复全量', async () => {
    const w = await mountLd([
      sessionRow('s1', 1),
      sessionRow('s2', 1, 'discarded'),
      sessionRow('s3', 1, 'timeout'),
    ]);
    await viewChips(w)[1].trigger('click');
    await flushPromises();
    let rows = w.findAll('tbody .ld-pane-row');
    expect(rows.length).toBe(1);
    expect(rows[0].text()).toContain('s2');

    // 超时/失败属有效信号会话（有教学过程），只有 discarded 算废弃
    await viewChips(w)[0].trigger('click');
    await flushPromises();
    rows = w.findAll('tbody .ld-pane-row');
    expect(rows.map((r) => r.text().match(/s\d/)?.[0])).toEqual(['s1', 's3']);

    await viewChips(w)[2].trigger('click');
    await flushPromises();
    expect(w.findAll('tbody .ld-pane-row').length).toBe(3);
  });

  it('有效视角为空时给切视角提示（不显示"暂无会话"）', async () => {
    const w = await mountLd([sessionRow('s1', 1, 'discarded'), sessionRow('s2', 1, 'discarded')]);
    expect(w.findAll('tbody .ld-pane-row').length).toBe(0);
    expect(w.text()).toContain('已重置');
    expect(w.text()).toContain('切「已废弃」或「窗口全部」查看');
  });

  it('互动/产物列消费接口现成字段：知识点数、总结档、建议徽章', async () => {
    listSessions.mockResolvedValue({
      data: {
        data: {
          items: [
            {
              ...sessionRow('s1', 1),
              knowledgePointCount: 3,
              wrapup: { status: 'complete', summary: {} },
              advisory: { shouldSuggest: true, priority: 'high', ui: { title: '建议重排', body: '理由' } },
            },
            {
              ...sessionRow('s2', 1, 'timeout'),
              knowledgePointCount: 1,
              wrapup: { status: 'summary-only', summary: {} },
            },
          ],
        },
      },
    });
    const w = mount(LearnerDetail, {
      global: {
        stubs: {
          MkChart: { template: '<div class="stub-chart" />' },
          MkGraphExplorer: { template: '<div class="stub-graph" />' },
          RouterLink: { template: '<a><slot /></a>' },
          Teleport: { template: '<div class="stub-teleport"><slot /></div>' },
        },
      },
    });
    await flushPromises();
    const rows = w.findAll('tbody .ld-pane-row');
    expect(rows[0].text()).toContain('知识 3 点');
    expect(rows[0].text()).toContain('有总结');
    // 建议徽章走运营口径（2026-10-22）：不搬学员端标题「建议重排」，只报处置状态
    expect(rows[0].text()).toContain('待确认调整');
    expect(rows[0].text()).not.toContain('建议重排');
    expect(rows[1].text()).toContain('降级总结');
    /* 2026-12-05 列降噪：完整总结退成纯文本、不再挂绿胶囊（一屏十行同值时，
       连排绿块把「正常存在」画成成就，异常档反而被淹没）。异常档仍是徽章。 */
    expect(rows[0].find('.ld-sess-out__ok').exists()).toBe(true);
    expect(rows[0].html()).not.toContain('mk-badge--ok');
    expect(rows[1].find('.mk-badge--warn').exists()).toBe(true);
    /* 阶段列同样退回次级文字：该列值域只有「里程碑 N/总数」，同档位连排同色蓝标
       不携带任何区分信息。 */
    expect(rows[0].find('.mk-badge--info').exists()).toBe(false);
  });

  /* 2026-12-05 走查 P0：课堂 ID 不再占列表的独立一列。142px 的等宽机器串把「课堂」
     主列压到 257px，任务标题整列只剩 `…`；ID 只在排查时用得上，改由抽屉副标题承载。 */
  it('会话列表不再输出课堂 ID 列（ID 移入只读抽屉）', async () => {
    const longId = 'teaching_user_9c353e6e-0c8e-46e5-b764-a4d4bc50dbcb';
    const w = await mountLd([sessionRow(longId, 1)]);
    expect(w.find('#ld-panel-sessions tbody .ld-col-id').exists()).toBe(false);
    const headers = w.findAll('#ld-panel-sessions thead th').map((th) => th.text());
    expect(headers).not.toContain('课堂 ID');
    expect(headers).toContain('课堂');
  });

  /* 2026-12-21 用户走查：延伸课仅 1 条老师开场消息（messageCount = teaching_session_messages 的
     role=user 条数 = 0），列表原写作「0 回合」，和抽屉「对话记录 1 条」对不上。
     统一按「学习者发言」口径写：0 次发言；抽屉另列消息总数并标出学习者发言数。 */
  it('延伸课只有老师开场消息：列表写「0 次发言」而非「0 回合」，title 说明不含老师消息', async () => {
    const w = await mountLd([
      { ...sessionRow('s-ext', 1, 'timeout'), mode: 'extension', messageCount: 0, topic: '延伸课：用二维箭头判断独立方向' },
      { ...sessionRow('s-tutor', 1, 'completed'), messageCount: 4 },
    ] as never);
    const rows = w.findAll('tbody .ld-pane-row');
    expect(rows).toHaveLength(2);
    expect(rows[0].text()).toContain('延伸课');
    expect(rows[0].text()).toContain('0 次发言');
    expect(rows[0].text()).not.toContain('0 回合');
    expect(rows[0].find('.ld-ia').attributes('title')).toContain('0 次学习者发言');
    expect(rows[0].find('.ld-ia').attributes('title')).toContain('不含老师消息');
    // 正课 messageCount=4 仍是学习者发言数（不是总消息数）
    expect(rows[1].text()).toContain('4 次发言');
    expect(rows[1].text()).not.toContain('回合');
  });

  it('概览「最近课堂」副行同口径写「学习者发言 N 次」，不再把 messageCount 写成「N 条消息」', async () => {
    const prev = routeQuery.tab;
    routeQuery.tab = 'overview';
    try {
      const w = await mountLd([
        { ...sessionRow('s-ext', 1, 'timeout'), mode: 'extension', messageCount: 0, topic: '延伸课：用二维箭头判断独立方向', subject: '线性代数' },
      ] as never);
      const row = w.findAll('.mk-row').find((r) => r.text().includes('延伸课：用二维箭头判断独立方向'))!;
      expect(row.text()).toContain('学习者发言 0 次');
      expect(row.text()).not.toContain('0 条消息');
    } finally {
      routeQuery.tab = prev;
    }
  });
});

describe('LearnerDetail 记忆与复习 pane（2026-10-11 深设计）', () => {
  const day = 86400000;
  const trace = (over: Record<string, unknown>) => ({
    conceptKey: 'kc-x', label: '知识点', masteryScore: 0.5, stability: 'developing',
    extractionCount: 1, lastSeenAt: new Date(Date.now() - 2 * day).toISOString(),
    fsrsStability: 0.5, fsrsDifficulty: 6.4, ktMasteryEma: 0.8,
    dueAt: new Date(Date.now() + day).toISOString(), retrievability: 0.9,
    updatedAt: new Date().toISOString(), ...over
  });
  const mountMemory = async (rows: ReturnType<typeof trace>[]) => {
    getMemoryTraces.mockResolvedValue(rows);
    const w = await mountLd([]);
    return w;
  };

  beforeEach(() => {
    setActivePinia(createPinia());
    routeQuery.tab = 'memory';
    listSessions.mockReset().mockResolvedValue({ data: { data: { items: [] } } });
    getMemoryTraces.mockReset();
  });

  it('记忆与调度页签：FSRS 普查表列方言含掌握度；调度面板随页签合并挂载（2026-11-09 页签裁并）', async () => {
    const w = await mountMemory([trace({})]);
    // 合并后单一页签：普查表列 = 知识点 / 掌握度 / 记忆强度 / 复习到期 / 回忆记录 / 状态
    expect(w.findAll('#ld-panel-memory thead th').map((t) => t.text())).toEqual([
      '知识点', '掌握度', '记忆强度', '复习到期', '回忆记录', '状态',
    ]);
    // 操作列已撤（无单点复习接口）；调度面板（温故计划/归并审计/回滚）随 MemoryReview 一并进入本页签
    expect(w.findAll('#ld-panel-memory tbody button').length).toBe(0);
    expect(w.find('#ld-panel-memory .mk-card__head .mk-link').exists()).toBe(false);
    expect(w.find('#ld-panel-memory .mr-panels').exists(), '合并后页签应渲染调度面板').toBe(true);
    // 本夹具的 review-detail mock 返回 null → 面板显示暂无兜底（栏与卡片按明细有无渲染）
    expect(w.find('#ld-panel-memory .mr-panels').text()).toContain('暂无可复盘的记忆数据');
  });

  it('掌握度列与证据 / 图谱同源：台账 35% 覆盖 traces 的 FSRS 85%（2026-12-03）', async () => {
    const detailMock = vi.mocked(liveGetLearnerDetail as unknown as ReturnType<typeof vi.fn>);
    const original = detailMock.getMockImplementation();
    detailMock.mockImplementation(async () => ({
      model: { name: '测试学习者' },
      // rawDetail 直接读顶层 knowledgeMemory（loadDetail 里的 model 回落只服务 currentPath）
      knowledgeMemory: {
        globalBackground: {
          conceptLedger: [{ conceptKey: 'kc-x', label: '知识点', masteryScore: 0.35, evidenceCount: 2 }],
        },
        currentPath: {
          learningPathId: 'lp1',
          pathTitle: '测试路径',
          progress: { totalTasks: 10, completedTasks: 3, totalMilestones: 3, completedMilestones: 1 },
          conceptStates: [],
        },
        globalSignals: {},
      },
    }));
    try {
      const w = await mountMemory([trace({ label: '知识点', masteryScore: 0.85 })]);
      const row = w.find('#ld-panel-memory tbody tr');
      const cells = row.findAll('td').map((td) => td.text());
      expect(cells[1]).toBe('35%');
      // 记忆强度仍是 FSRS 可提取率，不跟着台账走
      expect(cells[2]).toBe('90%');
    } finally {
      if (original) detailMock.mockImplementation(original);
    }
  });

  it('旧深链 ?tab=memory-ops 回落到合并后的「记忆」页签（normalizeLdTab 别名）', async () => {
    routeQuery.tab = 'memory-ops';
    const ops = await mountMemory([trace({})]);
    // 合并后不再有独立 memory-ops 面板；旧深链落 memory，调度面板就在 memory 页签里
    expect(ops.find('#ld-panel-memory-ops').exists()).toBe(false);
    expect(ops.find('#ld-panel-memory .mr-panels').exists(), '旧深链应回落 memory 并渲染调度面板').toBe(true);
  });

  it('排序：待复习（逾期最久在前）→ 有痕迹未到期 → 未初始化压尾', async () => {
    const w = await mountMemory([
      trace({ conceptKey: 'k-ok', label: '稳固点', retrievability: 1, dueAt: new Date(Date.now() + day).toISOString() }),
      trace({ conceptKey: 'k-uninit', label: '未初始化点', retrievability: null, dueAt: null, extractionCount: 0, lastSeenAt: null }),
      trace({ conceptKey: 'k-due2', label: '逾期两点', retrievability: 0.3, dueAt: new Date(Date.now() - 2 * day).toISOString() }),
      trace({ conceptKey: 'k-due7', label: '逾期七点', retrievability: 0.31, dueAt: new Date(Date.now() - 7 * day).toISOString() }),
    ]);
    const labels = w.findAll('#ld-panel-memory tbody tr').map((tr) => tr.find('td').text());
    expect(labels).toEqual(['逾期七点', '逾期两点', '稳固点', '未初始化点']);
  });

  it('列头排序（2026-10-18）：记忆强度首击升序（弱在前）、回忆记录首击降序（多在前）', async () => {
    const rows = [
      trace({ conceptKey: 'k-a', label: '甲', retrievability: 0.9, dueAt: new Date(Date.now() + day).toISOString(), extractionCount: 2 }),
      trace({ conceptKey: 'k-b', label: '乙', retrievability: 0.3, dueAt: new Date(Date.now() + day).toISOString(), extractionCount: 9 }),
      trace({ conceptKey: 'k-c', label: '丙', retrievability: 0.6, dueAt: new Date(Date.now() + day).toISOString(), extractionCount: 5 }),
    ];
    const w = await mountMemory(rows);
    const labelsOf = () => w.findAll('#ld-panel-memory tbody tr').map((tr) => tr.find('td').text());

    // 记忆强度：首击升序 → 30% → 60% → 90%
    const strengthTh = w.findAll('#ld-panel-memory thead th').find((t) => t.text() === '记忆强度')!;
    await strengthTh.find('.mk-th__btn').trigger('click');
    await nextTick();
    expect(labelsOf()).toEqual(['乙', '丙', '甲']);
    expect(strengthTh.attributes('aria-sort')).toBe('ascending');

    // 再击 → 降序
    await strengthTh.find('.mk-th__btn').trigger('click');
    await nextTick();
    expect(labelsOf()).toEqual(['甲', '丙', '乙']);

    // 回忆记录：首击降序（9 次 → 5 次 → 2 次）
    const extractTh = w.findAll('#ld-panel-memory thead th').find((t) => t.text() === '回忆记录')!;
    await extractTh.find('.mk-th__btn').trigger('click');
    await nextTick();
    expect(labelsOf()).toEqual(['乙', '丙', '甲']);
    expect(extractTh.attributes('aria-sort')).toBe('descending');
  });

  it('压暗只标「未初始化」：待复习行即使没有强度读数也不压暗', async () => {
    const w = await mountMemory([
      trace({ conceptKey: 'k-due-null', label: '逾期无读数', retrievability: null, dueAt: new Date(Date.now() - day).toISOString(), extractionCount: 1 }),
      trace({ conceptKey: 'k-uninit', label: '未初始化点', retrievability: null, dueAt: null, extractionCount: 0, lastSeenAt: null }),
    ]);
    const rows = w.findAll('#ld-panel-memory tbody tr');
    expect(rows[0].classes()).not.toContain('ld-memrow--uninit');
    expect(rows[1].classes()).toContain('ld-memrow--uninit');
  });

  it('状态列是圆点 + 文字（非实心徽章）；「未初始化」用中性灰而不是 info 蓝（2026-11-11 / 2026-12-05）', async () => {
    /* 2026-12-05 Quiet UI 降噪：记忆表状态列原为实心彩标（.mk-badge--ok/warn/muted），
       一列全是胶囊时色块盖过读数。改成「圆点 + 文字」：常态 ok 走中性灰点，
       只有真异常（warn/bad）才上色。判据 title 保留。 */
    const w = await mountMemory([
      trace({ conceptKey: 'k-uninit', label: '未初始化点', retrievability: null, dueAt: null, extractionCount: 0, lastSeenAt: null }),
      trace({ conceptKey: 'k-ok', label: '稳固点', retrievability: 0.95, dueAt: new Date(Date.now() + day).toISOString() }),
    ]);
    const states = w.findAll('#ld-panel-memory tbody .ld-state');
    const uninit = states.find((s) => s.text() === '未初始化')!;
    expect(uninit.attributes('data-tone')).toBe('muted');
    expect(uninit.attributes('title')).toContain('尚无记忆记录');
    const ok = states.find((s) => s.text() === '稳固')!;
    expect(ok.attributes('title')).toContain('可提取率 ≥ 80%');
  });

  it('卡头读数给出状态分档；回忆记录输出「N 次 · 最近 时间」', async () => {
    const w = await mountMemory([
      trace({ conceptKey: 'k-a', label: '甲', retrievability: 0.3, dueAt: new Date(Date.now() - day).toISOString(), extractionCount: 15 }),
      trace({ conceptKey: 'k-b', label: '乙', retrievability: 1, dueAt: new Date(Date.now() + day).toISOString(), extractionCount: 4 }),
      trace({ conceptKey: 'k-c', label: '丙', retrievability: null, dueAt: null, extractionCount: 0, lastSeenAt: null }),
    ]);
    // 2026-10-23：状态分档由 pills 承载，卡头只留作用域标注
    const meta = w.find('#ld-panel-memory .mk-card__meta');
    expect(meta.text()).toContain('跨全部路径');
    const chips = w.findAll('.ld-filtbar[aria-label="按复习状态筛选"] .mk-pill').map((c) => c.text());
    expect(chips).toEqual(['全部 · 3', '待复习 · 1', '稳固 · 1', '未初始化 · 1']);
    expect(w.find('#ld-panel-memory tbody tr').text()).toContain('15 次 · 最近');
  });

  it('视角 chips：分档计数从行派生，点击只看该档', async () => {
    const w = await mountMemory([
      trace({ conceptKey: 'k-a', label: '甲', retrievability: 0.3, dueAt: new Date(Date.now() - day).toISOString() }),
      trace({ conceptKey: 'k-b', label: '乙', retrievability: 1, dueAt: new Date(Date.now() + day).toISOString() }),
      trace({ conceptKey: 'k-c', label: '丙', retrievability: null, dueAt: null, extractionCount: 0, lastSeenAt: null }),
    ]);
    const chips = w.findAll('.ld-filtbar[aria-label="按复习状态筛选"] .mk-pill');
    expect(chips.map((c) => c.text())).toEqual(['全部 · 3', '待复习 · 1', '稳固 · 1', '未初始化 · 1']);
    await chips[1].trigger('click');
    await flushPromises();
    const rows = w.findAll('#ld-panel-memory tbody tr');
    expect(rows.length).toBe(1);
    expect(rows[0].text()).toContain('甲');
  });
});

describe('LearnerDetail FSRS 到期三态（timeAgo 未来时间失真修复）', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    routeQuery.tab = 'memory';
    listSessions.mockReset().mockResolvedValue({ data: { data: { items: [] } } });
  });

  it('未到期显示「N 天后」而非「刚刚」；已逾期显示「已逾期 N 天」；绝对时刻进 title', async () => {
    const day = 86400000;
    // 半天偏移：floor 前留余量，避免夹具创建到断言之间的毫秒流逝把 3 天砍成 2 天
    getMemoryTraces.mockResolvedValue([
      { conceptKey: 'k1', label: '未来概念', retrievability: 0.9, dueAt: new Date(Date.now() + 3.5 * day).toISOString(), extractionCount: 1 },
      { conceptKey: 'k2', label: '逾期概念', retrievability: 0.3, dueAt: new Date(Date.now() - 2.5 * day).toISOString(), extractionCount: 1 },
    ]);
    const w = await mountLd([]);
    // tab=memory：到期列在记忆与复习 pane 表格
    const html = w.html();
    expect(html).toContain('3 天后');
    expect(html).toContain('已逾期 2 天');
    expect(html).not.toContain('>刚刚<');
  });
});

describe('LearnerDetail 证据时间线分段切换（2026-11-09 纵向压缩）', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    routeQuery.tab = 'evidence';
    listSessions.mockReset().mockResolvedValue({ data: { data: { items: [] } } });
    getMemoryTraces.mockReset().mockResolvedValue([]);
    getLearnerEvidence.mockReset();
  });

  it('默认展示事件时间线；切到「校准记录」后展示校准行、隐藏事件列表', async () => {
    getLearnerEvidence.mockResolvedValue({
      items: [
        { type: 'task-completed', detail: '完成练习', signal: 'mastery', score: 0.8, happenedAt: '2026-10-01T08:00:00Z', conceptKeys: ['概念甲'] },
      ],
      domain: [],
      loadCurve: [],
      calibrationDetails: [
        {
          type: 'checkpoint:result',
          kind: 'checkpoint',
          detail: '预测 0% · 实际 通过（作答覆盖全部要点）',
          predictedPct: 0,
          passed: true,
          rationale: '作答覆盖全部要点',
          conceptKey: 'cpt_aaa',
          conceptName: '概念甲',
          happenedAt: '2026-10-01T09:00:00Z',
        },
        {
          type: 'task:difficulty:adjustment',
          kind: 'difficulty',
          detail: '上调 5 → 6',
          direction: '上调',
          baseline: 5,
          adjusted: 6,
          applied: true,
          reasons: ['课堂压力高', '概念记忆脆弱', '前置知识缺口', '可加速推进'],
          happenedAt: '2026-10-02T09:00:00Z',
        },
        {
          type: 'checkpoint:result',
          kind: 'checkpoint',
          detail: '预测 70% · 实际 未通过（选项集合不一致（正确 B，作答 C））',
          predictedPct: 70,
          passed: false,
          rationale: '选项集合不一致（正确 B，作答 C）',
          conceptKey: 'cpt_bbb',
          happenedAt: '2026-10-03T09:00:00Z',
        },
      ],
    });
    const w = await mountLd([]);

    // 卡顶分段切换：事件时间线 (N) / 校准记录 (N)
    const seg = w.findAll('#ld-panel-evidence .mk-seg__item');
    const labels = seg.map((b) => b.text());
    expect(labels.some((t) => t.startsWith('事件时间线'))).toBe(true);
    expect(labels.some((t) => t.startsWith('校准记录'))).toBe(true);

    // 默认 = 事件时间线：事件行在，校准块不在
    expect(w.find('#ld-panel-evidence .ld-evidence').exists()).toBe(true);
    expect(w.find('#ld-panel-evidence .ld-calib').exists()).toBe(false);

    // 切到校准记录：标准表出现（类型 / 预测·调整 / 实测·状态 / 偏差判定 / 依据 / 时间），事件列表让位
    const calibBtn = w.findAll('#ld-panel-evidence .mk-seg__item').find((b) => b.text().startsWith('校准记录'))!;
    await calibBtn.trigger('click');
    await nextTick();
    expect(w.find('#ld-panel-evidence .ld-calib').exists()).toBe(true);
    expect(w.find('#ld-panel-evidence .ld-calib').text()).toContain('偏差判定');
    expect(w.find('#ld-panel-evidence .ld-evidence').exists()).toBe(false);
    // 预测 0% 却通过 → 偏差判定列标「严重低估」，依据列收成短句；概念显示可读名而不是 cpt_ 内部 id
    const rows = w.findAll('.ld-calib__table tbody tr');
    expect(rows.length).toBe(3);
    expect(rows[0].find('.ld-calib__verdict').text()).toBe('严重低估');
    expect(rows[0].find('.ld-calib__basis-btn').text()).toBe('作答覆盖要点');
    expect(rows[0].find('.ld-calib__concept').text()).toBe('概念甲');
    // 多理由只露前两条，其余收进展开态
    expect(rows[1].find('.ld-calib__value').text()).toContain('5 → 6');
    expect(rows[1].find('.ld-calib__basis-btn').text()).toBe('课堂压力高、概念记忆脆弱 等 4 项');
    // 选项不一致 → 短句优先给「作答哪个、正确哪个」
    expect(rows[2].find('.ld-calib__verdict').text()).toBe('高估');
    expect(rows[2].find('.ld-calib__basis-btn').text()).toBe('作答 C，正确 B');
    // 类型筛选：检查点预测只留预测行
    const typeBtn = w.findAll('.ld-calib__seg .mk-seg__item').find((b) => b.text().includes('检查点预测'))!;
    await typeBtn.trigger('click');
    await nextTick();
    expect(w.findAll('.ld-calib__table tbody tr').length).toBe(2);
    // 列表容器限高内滚（源码级已锁 440px，这里锁容器存在）
    expect(w.find('#ld-panel-evidence .ld-ev-scroll').exists()).toBe(true);
  });

  it('带 sessionId 的证据行给出可见「查看课堂」入口，点击即开只读预览（2026-11-11 第二轮）', async () => {
    getLearnerEvidence.mockResolvedValue({
      items: [
        {
          type: 'task-completed',
          detail: '完成练习',
          signal: 'mastery',
          score: 0.8,
          happenedAt: '2026-10-01T08:00:00Z',
          sessionId: 'teaching_user_x',
          taskId: 'st_1',
        },
      ],
      domain: [],
      loadCurve: [],
      calibrationDetails: [],
    });
    const w = await mountLd([]);
    const row = w.find('#ld-panel-evidence .ld-ev--link');
    expect(row.exists(), '带 sessionId 的行应渲染为可点行').toBe(true);
    expect(row.find('.ld-ev__go').text()).toBe('查看课堂 →');

    await row.trigger('click');
    await flushPromises();
    expect(w.find('.ld-sess-drawer').exists(), '点击后应打开课堂只读预览抽屉').toBe(true);
    w.unmount();
  });
});

/* 2026-12-05 六页签去重：压力曲线从证据页底部「学习压力记录」卡搬到了概览右栏
   「学习状态汇总」——同一批 LSS/KTL/LF/LSB 只在概览出现一次。曲线本身的
   B 案固定跨度语义不变，这一组用例随之改到 overview 页签下取图。 */
describe('LearnerDetail 压力曲线 x 轴（B 案固定跨度：42/90 档真正控制轴宽，2026-10-13 用户拍板）', () => {
  const dayKey = (offset: number) => {
    const d = new Date();
    d.setDate(d.getDate() - offset);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const labelOf = (key: string) => {
    const [, m, d] = key.split('-');
    return `${Number(m)}月${Number(d)}日`;
  };

  beforeEach(() => {
    setActivePinia(createPinia());
    // 曲线现在住在概览右栏（2026-12-05 去重），不在证据页
    routeQuery.tab = 'overview';
    listSessions.mockReset().mockResolvedValue({ data: { data: { items: [] } } });
    getMemoryTraces.mockReset().mockResolvedValue([]);
    getLearnerEvidence.mockReset();
  });

  it('B 案固定跨度：轴宽恒等于所选档位（点 42 天档），右端锚到今天、左侧留空', async () => {
    getLearnerEvidence.mockResolvedValue({
      items: [],
      domain: [],
      loadCurve: [
        { date: dayKey(28), lss: null, lf: null, lsb: null },
        ...[4, 3, 2, 1, 0].map((o) => ({ date: dayKey(o), lss: 40 + o, lf: 41 + o, lsb: 20 + o })),
      ],
    });
    const w = await mountLd([]);
    // 默认档 2026-10-31 起为「近 7 天」；本用例验证 42 档的固定跨度，先点 42 档
    await w.findAll('.mk-seg__item').find((b) => b.text() === '42 天')!.trigger('click');
    await nextTick();
    const chart = w.findComponent({ name: 'MkChart' });
    expect(chart.exists(), 'evidence 页签应渲染压力曲线').toBe(true);
    const labels = (chart.props('option') as { xAxis: { data: string[] } }).xAxis.data;
    // 轴宽=42（所选档），右端=today；数据落在右侧 5 天，左侧按档位留空
    expect(labels).toHaveLength(42);
    expect(labels[labels.length - 1]).toBe(labelOf(dayKey(0)));
    expect(labels[0]).toBe(labelOf(dayKey(41)));
  });

  it('有值时轴宽=档位；全空值回落空态', async () => {
    getLearnerEvidence.mockResolvedValue({
      items: [],
      domain: [],
      loadCurve: [41, 40, 39].map((o) => ({ date: dayKey(o), lss: 30 + (41 - o), lf: 30, lsb: 20 })),
    });
    let w = await mountLd([]);
    await w.findAll('.mk-seg__item').find((b) => b.text() === '42 天')!.trigger('click');
    await nextTick();
    const labels = (w.findComponent({ name: 'MkChart' }).props('option') as { xAxis: { data: string[] } }).xAxis.data;
    // B 案：轴宽=42（所选档），起点恒为窗口起点
    expect(labels[0]).toBe(labelOf(dayKey(41)));
    expect(labels).toHaveLength(42);

    getLearnerEvidence.mockResolvedValue({ items: [], domain: [], loadCurve: [{ date: dayKey(9), lss: null, lf: null, lsb: null }] });
    w = await mountLd([]);
    expect(w.findComponent({ name: 'MkChart' }).exists()).toBe(false);
    expect(w.text()).toContain('暂无压力记录');
  });

  /** 图例圆点的 inline background 在 jsdom 里可能被归一化成 rgb(...)，统一转回 6 位 hex 比较 */
  const asHex = (v: string) => {
    const rgb = v.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
    return rgb ? `#${[rgb[1], rgb[2], rgb[3]].map((n) => Number(n).toString(16).padStart(2, '0')).join('')}` : v.toLowerCase();
  };
  const seriesColorOf = (option: { series: Array<{ name: string; lineStyle: { color: string } }> }, key: string) =>
    option.series.find((s) => s.name.includes(key))!.lineStyle.color;

  it('四读数共用自适应纵轴（2026-12-03），KTL 入图，四条折线各有固定系列色且与图例圆点同源', async () => {
    getLearnerEvidence.mockResolvedValue({
      items: [],
      domain: [],
      loadCurve: [
        { date: dayKey(1), lss: 27.9, ktl: 41.3, lf: 100, lsb: -62.5 },
        { date: dayKey(0), lss: 28.1, ktl: 42.5, lf: 99, lsb: 5 },
      ],
    });
    const w = await mountLd([]);
    const option = w.findComponent({ name: 'MkChart' }).props('option') as {
      yAxis: { min: number; max: number; splitNumber: number }
      series: Array<{ name: string; data: Array<number | null>; lineStyle: { color: string } }>
      visualMap?: unknown
    };
    // 纵轴按当前窗口极值收敛到 25 的整数倍：LSB=-62.5 下探到 -75，LF=100 顶到 100
    // 2026-12-22 R18：纵轴改按步长对齐（-62.5..100 → 步长 50 → -100..100），刻度等距无 off-interval 补点
    expect(option.yAxis).toMatchObject({ min: -100, max: 100, interval: 50, splitNumber: 4 });
    const names = option.series.map((s) => s.name);
    expect(names.some((n) => n.includes('KTL'))).toBe(true);
    expect(names.some((n) => n.includes('LSS'))).toBe(true);
    // KTL 不再从图例/折线里消失
    expect(option.series.find((s) => s.name.includes('KTL'))!.data).toEqual([41.3, 42.5]);
    // 2026-12-21：不再挂 visualMap（阈值逐段着色在健康档会四条全绿）；固定系列色与图例圆点同源
    expect(option.visualMap).toBeUndefined();
    const expected = [MK_CHART_PALETTES.light.success, MK_CHART_PALETTES.light.warn, MK_CHART_PALETTES.light.danger, MK_CHART_PALETTES.light.primary];
    expect(['LSS', 'KTL', 'LF', 'LSB'].map((k) => seriesColorOf(option, k))).toEqual(expected);
    expect(new Set(expected).size).toBe(4);
    const dots = w.findAll('.ld-load__dot');
    expect(dots).toHaveLength(4);
    expect(dots.map((d) => asHex((d.element as HTMLElement).style.backgroundColor))).toEqual(expected.map(asHex));
  });

  it('2026-12-21 回归：四条指标全落在健康档时，四条折线仍是四种可区分的颜色（用户「全画成绿色」）', async () => {
    // 本机虚拟学习者陈宇同型数据：LSS 17~26 / KTL 23~26 / LF 12~26 / LSB 0~11 全在绿桶
    getLearnerEvidence.mockResolvedValue({
      items: [],
      domain: [],
      loadCurve: [
        { date: dayKey(2), lss: 26.25, ktl: 26.25, lf: 26.25, lsb: 0 },
        { date: dayKey(1), lss: 21.52, ktl: 24.94, lf: 18.38, lsb: 6.56 },
        { date: dayKey(0), lss: 17.65, ktl: 23.69, lf: 12.86, lsb: 10.83 },
      ],
    });
    const w = await mountLd([]);
    const option = w.findComponent({ name: 'MkChart' }).props('option') as {
      series: Array<{ name: string; data: Array<number | null>; lineStyle: { color: string } }>
      visualMap?: unknown
    };
    const colors = ['LSS', 'KTL', 'LF', 'LSB'].map((k) => seriesColorOf(option, k));
    expect(new Set(colors).size).toBe(4);
    expect(colors).toEqual([
      MK_CHART_PALETTES.light.success, MK_CHART_PALETTES.light.warn,
      MK_CHART_PALETTES.light.danger, MK_CHART_PALETTES.light.primary,
    ]);
    // 四条数据的值都在健康档，但折线不再因此被染成同一种绿
    expect(option.visualMap).toBeUndefined();
    const dots = w.findAll('.ld-load__dot');
    expect(dots.map((d) => asHex((d.element as HTMLElement).style.backgroundColor))).toEqual(colors.map(asHex));
  });

  it('42 天同型 fixture（全健康档）：四条线固定四色；图例项 LSS/KTL/LF/LSB 逐项同色；tooltip 同名同色 marker', async () => {
    // 与用户截图同型：42 天、四指标绝大多数落在健康档（仅 LSS 首日 46 越过 40 阈值）
    const curve = Array.from({ length: 42 }, (_, t) => ({
      date: dayKey(41 - t),
      lss: t === 0 ? 46 : Number((20 + 3 * Math.sin(t / 5)).toFixed(2)),
      ktl: Number((24 + 2 * Math.cos(t / 7)).toFixed(2)),
      lf: Number((16 + 4 * Math.sin(t / 4 + 1)).toFixed(2)),
      lsb: Number((5 + 5 * Math.sin(t / 6 + 2)).toFixed(2)),
    }));
    getLearnerEvidence.mockResolvedValue({ items: [], domain: [], loadCurve: curve });
    const w = await mountLd([]);
    await w.findAll('.mk-seg__item').find((b) => b.text() === '42 天')!.trigger('click');
    await nextTick();
    const option = w.findComponent({ name: 'MkChart' }).props('option') as {
      xAxis: { data: string[] };
      visualMap?: unknown;
      tooltip: { formatter: (raw: unknown) => string };
      series: Array<{
        name: string;
        data: Array<number | null>;
        lineStyle: { color: string };
        itemStyle?: { color: string };
        tooltip?: { show?: boolean };
      }>;
    };
    expect(option.xAxis.data).toHaveLength(42);
    expect(option.visualMap).toBeUndefined();
    const pal = MK_CHART_PALETTES.light;
    const expected = [pal.success, pal.warn, pal.danger, pal.primary];
    const keys = ['LSS', 'KTL', 'LF', 'LSB'];
    // 图例项：按 LSS/KTL/LF/LSB 顺序带各自指标名，圆点与同名 series 同色（LSB 是第四色蓝，不是健康绿）
    const legendItems = w.findAll('.ld-load__zones span');
    expect(legendItems).toHaveLength(4);
    expect(legendItems.map((s) => s.text())).toEqual([
      expect.stringContaining('LSS 学习压力'),
      expect.stringContaining('KTL 学习负荷'),
      expect.stringContaining('LF 学习疲劳'),
      expect.stringContaining('LSB 状态平衡'),
    ]);
    // LSB 是差值（负荷 − 疲劳），口径说明留在 title 里
    expect(legendItems[3].attributes('title')).toContain('整体状态＝学习负荷 − 学习疲劳');
    keys.forEach((key, i) => {
      const series = option.series.find((s) => s.name.includes(key))!;
      expect(series.lineStyle.color).toBe(expected[i]);
      expect(series.itemStyle?.color).toBe(expected[i]);
      const dot = legendItems[i].find('.ld-load__dot');
      expect(dot.exists()).toBe(true);
      expect(asHex((dot.element as HTMLElement).style.backgroundColor)).toBe(asHex(expected[i]));
    });
    // 阈值/警戒语义仍在：0 平衡线与 60 疲劳警戒线作为无声参考线保留，不再承担逐段染色
    const refs = option.series.filter((s) => s.tooltip?.show === false);
    expect(refs.map((s) => s.name)).toEqual(['平衡线', '疲劳警戒']);
    expect(refs.map((s) => s.data[0])).toEqual([0, 60]);
    // tooltip：marker 颜色 = 该 series 的固定色，四行同名读数按序输出
    const last = curve[41];
    const values = [last.lss, last.ktl, last.lf, last.lsb];
    const params = keys.map((key, i) => ({
      dataIndex: 41,
      seriesName: option.series.find((s) => s.name.includes(key))!.name,
      marker: `<span style="background-color:${expected[i]}"></span>`,
      value: values[i],
    }));
    const html = option.tooltip.formatter(params);
    expect(html).toContain(last.date);
    keys.forEach((key, i) => {
      expect(html).toContain(`background-color:${expected[i]}`);
      expect(html).toContain(option.series.find((s) => s.name.includes(key))!.name);
    });
    expect(html).toContain('LSB 状态平衡 7.8');
    // 图例与 series 的色值集合严格 4 色（LSS≠LSB，不再「图例 4 色、折线全绿」）
    expect(new Set(expected).size).toBe(4);
    w.unmount();
  });

  it('深色主题：图例圆点与四条折线同步切到 dark 色板，四色仍互异且 LSB 不回落成绿', async () => {
    document.documentElement.dataset.theme = 'dark';
    getLearnerEvidence.mockResolvedValue({
      items: [],
      domain: [],
      loadCurve: [
        { date: dayKey(2), lss: 26.25, ktl: 26.25, lf: 26.25, lsb: 0 },
        { date: dayKey(1), lss: 21.52, ktl: 24.94, lf: 18.38, lsb: 6.56 },
        { date: dayKey(0), lss: 17.65, ktl: 23.69, lf: 12.86, lsb: 10.83 },
      ],
    });
    let w: Awaited<ReturnType<typeof mountLd>> | null = null;
    try {
      w = await mountLd([]);
      expect(document.documentElement.dataset.theme).toBe('dark');
      const option = w.findComponent({ name: 'MkChart' }).props('option') as {
        series: Array<{ name: string; lineStyle: { color: string }; itemStyle: { color: string } }>;
      };
      const pal = MK_CHART_PALETTES.dark;
      const expected = [pal.success, pal.warn, pal.danger, pal.primary];
      expect(['LSS', 'KTL', 'LF', 'LSB'].map((k) => seriesColorOf(option, k))).toEqual(expected);
      expect(new Set(expected).size).toBe(4);
      expect(seriesColorOf(option, 'LSB')).not.toBe(seriesColorOf(option, 'LSS'));
      const dots = w.findAll('.ld-load__dot');
      expect(dots.map((d) => asHex((d.element as HTMLElement).style.backgroundColor))).toEqual(expected.map(asHex));
      for (const key of ['LSS', 'KTL', 'LF', 'LSB']) {
        const s = option.series.find((x) => x.name.includes(key))!;
        expect(s.itemStyle.color).toBe(s.lineStyle.color);
      }
    } finally {
      w?.unmount();
      delete document.documentElement.dataset.theme;
    }
  });

  it('HIGHRES-B-02（2026-12-21 改）：固定系列色后不再挂 visualMap，单桶数据也不会触发 ECharts 空 stops 崩溃', async () => {
    getLearnerEvidence.mockResolvedValue({
      items: [],
      domain: [],
      loadCurve: [
        { date: dayKey(1), lss: 25.5, ktl: 100, lf: 100, lsb: 0 },
        { date: dayKey(0), lss: 20.5, ktl: 100, lf: 100, lsb: 89.25 },
      ],
    });
    const w = await mountLd([]);
    const option = w.findComponent({ name: 'MkChart' }).props('option') as {
      series: Array<{ name: string; data: Array<number | null>; lineStyle: { color: string } }>
      visualMap?: unknown
    };
    // 以前四条都只占一个桶 → 全部不挂 visualMap；现在压根不挂 visualMap（无空 stops 抛错面）
    expect(option.visualMap).toBeUndefined();
    const by = (key: string) => option.series.find((s) => s.name.includes(key))!;
    expect(by('LSB').data).toEqual([0, 89.25]);
    // 即使 LSB 全正、KTL/LF 全 >70，也按系列身份各出一色（不再按桶撞色）
    expect(new Set(['LSS', 'KTL', 'LF', 'LSB'].map((k) => by(k).lineStyle.color)).size).toBe(4);
  });

  it('90 天档真正拉满 90 个横轴刻度（2026-12-03 用户反馈「90 天不延伸」的回归）', async () => {
    getLearnerEvidence.mockResolvedValue({
      items: [],
      domain: [],
      loadCurve: [10, 9, 8].map((o) => ({ date: dayKey(o), lss: 30, ktl: 40, lf: 20, lsb: 5 })),
    });
    const w = await mountLd([]);
    await w.findAll('.mk-seg__item').find((b) => b.text() === '90 天')!.trigger('click');
    await nextTick();
    const labels = (w.findComponent({ name: 'MkChart' }).props('option') as { xAxis: { data: string[] } }).xAxis.data;
    expect(labels).toHaveLength(90);
    expect(labels[0]).toBe(labelOf(dayKey(89)));
    expect(labels[89]).toBe(labelOf(dayKey(0)));
  });

  it('窄幅数据（20~30）纵轴收到 0~50，不再被固定轴压成贴地线', async () => {
    getLearnerEvidence.mockResolvedValue({
      items: [],
      domain: [],
      loadCurve: [
        { date: dayKey(1), lss: 30, ktl: 25, lf: 22, lsb: 3 },
        { date: dayKey(0), lss: 31, ktl: 26, lf: 23, lsb: 4 },
      ],
    });
    const w = await mountLd([]);
    const option = w.findComponent({ name: 'MkChart' }).props('option') as { yAxis: { min: number; max: number } };
    expect(option.yAxis).toEqual(expect.objectContaining({ min: 0, max: 50 }));
  });

  it('近 7 天默认贴合最早有值日，不再左侧留 5 天空档', async () => {
    getLearnerEvidence.mockResolvedValue({
      items: [],
      domain: [],
      loadCurve: [
        { date: dayKey(2), lss: 30, ktl: 40, lf: 20, lsb: 20 },
        { date: dayKey(0), lss: 31, ktl: 41, lf: 21, lsb: 20 },
      ],
    });
    const w = await mountLd([]);
    const labels = (w.findComponent({ name: 'MkChart' }).props('option') as { xAxis: { data: string[] } }).xAxis.data;
    // day-2 到 day0 共 3 个点；不是固定 7 天
    expect(labels).toHaveLength(3);
    expect(labels[0]).toBe(labelOf(dayKey(2)));
    expect(labels[labels.length - 1]).toBe(labelOf(dayKey(0)));
  });

  it('跨日模拟：曲线含真实今天之后的有值日时，轴末锚到最新模拟日而非截断在真实今天', async () => {
    getLearnerEvidence.mockResolvedValue({
      items: [],
      domain: [],
      // 真实今天有值 + 两个未来模拟日有值（calculatedAt 落在未来）
      loadCurve: [
        { date: dayKey(0), lss: 50, lf: 20, lsb: 30 },
        { date: dayKey(-3), lss: 52, lf: 22, lsb: 30 },
        { date: dayKey(-7), lss: 55, lf: 25, lsb: 30 },
      ],
    });
    const w = await mountLd([]);
    await w.findAll('.mk-seg__item').find((b) => b.text() === '42 天')!.trigger('click');
    await nextTick();
    const labels = (w.findComponent({ name: 'MkChart' }).props('option') as { xAxis: { data: string[] } }).xAxis.data;
    // 轴宽=42（所选档），轴末 = 最新模拟日（今天 +7）；未来点不被丢弃
    expect(labels).toHaveLength(42);
    expect(labels[labels.length - 1]).toBe(labelOf(dayKey(-7)));
    expect(labels).toContain(labelOf(dayKey(-3)));
    expect(labels).toContain(labelOf(dayKey(0)));
  });

  it('R18 42 天首屏：关闭过渡动画；Y 轴刻度对齐步长不重叠；X 轴固定 4 个日期（含首尾）不重叠', async () => {
    // 近 7 天温和（纵轴 0..50），更早含 LSB -22 / LF 100（42 天纵轴 -25..100）。
    // 旧版切 42 天时 ECharts 400ms 补间会把旧 7 点按 index 形变到新 42 点、旧日期标签穿过新标签：
    // 过渡帧出现 Y 轴 -25 与 0 叠字、X 轴日期叠字、折线散点/折返。
    const curve = Array.from({ length: 42 }, (_, t) => ({
      date: dayKey(41 - t),
      lss: t === 8 ? 72 : 20,
      ktl: t === 8 ? 86 : 24,
      lf: t === 8 ? 100 : 16,
      lsb: t === 8 ? -22 : 5,
    }));
    getLearnerEvidence.mockResolvedValue({ items: [], domain: [], loadCurve: curve });
    const w = await mountLd([]);
    const chart = w.findComponent({ name: 'MkChart' });
    const opt7 = chart.props('option') as { yAxis: { min: number; max: number; interval: number } };
    expect(opt7.yAxis).toMatchObject({ min: 0, max: 50, interval: 10 });
    const click = async (text: string) => {
      await w.findAll('.mk-seg__item').find((b) => b.text() === text)!.trigger('click');
      await nextTick();
    };
    await click('42 天');
    const option = chart.props('option') as {
      animation?: boolean;
      grid: { right: number };
      xAxis: { data: string[]; axisLabel: { interval: (index: number) => boolean; hideOverlap?: boolean } };
      yAxis: { min: number; max: number; interval: number; splitNumber: number };
    };
    expect(option.animation).toBe(false);
    expect(option.yAxis).toMatchObject({ min: -25, max: 100, interval: 25, splitNumber: 4 });
    // 刻度值严格等距（min + k*interval），6 个刻度：不再出现 -25 与 0 只差 25、90 与 100 只差 10 的 off-interval 补点
    const ticks: number[] = [];
    for (let v = option.yAxis.min; v <= option.yAxis.max + 1e-9; v += option.yAxis.interval) ticks.push(Number(v.toFixed(2)));
    expect(ticks).toEqual([-25, 0, 25, 50, 75, 100]);
    expect(ticks).toHaveLength(6);
    // X 轴：固定 0/14/28/41 四个标签（含首尾 11-11 与 12-22），相邻 ≥13 类目
    expect(option.xAxis.data).toHaveLength(42);
    const shown = option.xAxis.data.map((_, i) => i).filter((i) => option.xAxis.axisLabel.interval(i));
    expect(shown).toEqual([0, 14, 28, 41]);
    expect(shown.map((i) => option.xAxis.data[i])).toEqual([
      labelOf(dayKey(41)), labelOf(dayKey(27)), labelOf(dayKey(13)), labelOf(dayKey(0)),
    ]);
    for (let i = 1; i < shown.length; i++) expect(shown[i] - shown[i - 1]).toBeGreaterThanOrEqual(13);
    // grid.right 留出末日期标签的半宽（61px/2≈31px）
    expect(option.grid.right).toBeGreaterThanOrEqual(40);
    // 90 天与 7 天档同样固定首尾、不依赖 hideOverlap 兜底
    await click('90 天');
    const opt90 = chart.props('option') as typeof option;
    expect(opt90.animation).toBe(false);
    expect(opt90.xAxis.data.filter((_, i) => opt90.xAxis.axisLabel.interval(i))).toEqual([
      labelOf(dayKey(89)), labelOf(dayKey(59)), labelOf(dayKey(29)), labelOf(dayKey(0)),
    ]);
    await click('近 7 天');
    const opt7b = chart.props('option') as typeof option;
    expect(opt7b.animation).toBe(false);
    expect(opt7b.xAxis.data.filter((_, i) => opt7b.xAxis.axisLabel.interval(i))).toEqual([
      labelOf(dayKey(6)), labelOf(dayKey(4)), labelOf(dayKey(2)), labelOf(dayKey(0)),
    ]);
    w.unmount();
  });
});

describe('证据时间线语义（2026-12-01）', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    routeQuery.tab = 'evidence';
    getMemoryTraces.mockReset().mockResolvedValue([]);
    vi.mocked(evidenceLowConfidence).mockImplementation((score: number) => Number(score) < 0.5);
    listSessions.mockReset().mockResolvedValue({
      data: {
        data: {
          items: [{
            id: 's1',
            topic: '细胞呼吸第3课',
            subject: '生物',
            status: 'completed',
            startTime: '2026-11-30T10:00:00Z',
            messageCount: 4,
            progress: { milestoneIndex: 3, totalMilestones: 4 },
          }],
        },
      },
    });
    getLearnerEvidence.mockReset().mockResolvedValue({
      items: [{
        type: 'evaluation',
        score: 0.2,
        signal: 'mastery',
        detail: '低置信评估',
        sessionId: 's1',
        taskId: 'st_1796034490776_bhahy57_3_3',
        happenedAt: '2026-11-30T10:05:00Z',
      }],
      domain: [{
        type: 'path:created',
        score: 1,
        signal: 'incomplete',
        detail: '路径 A',
        happenedAt: '2026-11-30T09:00:00Z',
      }],
      loadCurve: [],
      calibrationDetails: [],
    });
  });
  afterEach(() => {
    vi.mocked(evidenceLowConfidence).mockImplementation(() => false);
  });

  it('低置信事件不再绿「掌握」；只有教学事件有置信条；来源改课名不露内部 ID', async () => {
    // mountLd 的入参会覆盖 listSessions mock，必须把课堂行从这里传进去
    const w = await mountLd([{
      id: 's1',
      topic: '细胞呼吸第3课',
      subject: '生物',
      status: 'completed',
      startTime: '2026-11-30T10:00:00Z',
      messageCount: 4,
      progress: { milestoneIndex: 3, totalMilestones: 4 },
    }] as never);
    await flushPromises();
    const low = w.findAll('.ld-ev').find((row) => row.text().includes('低置信评估'))!;
    expect(low.find('.ld-ev__signal').text()).toBe('待确认');
    expect(low.find('.ld-ev__lack').exists()).toBe(true);
    expect(low.find('.ld-ev__conf em').text()).toBe('置信 20%');
    expect(low.text()).toContain('第 3 课 · 细胞呼吸第3课');
    expect(low.text()).not.toContain('st_179603449');

    const pathRow = w.findAll('.ld-ev').find((row) => row.text().includes('路径 A'))!;
    // 路径创建/生成是过程完成度，不画掌握度置信条
    expect(pathRow.find('.ld-ev__conf').exists()).toBe(false);
    expect(pathRow.text()).not.toContain('100%');
  });

  it('反复困惑只保留发生 ≥2 次的记录', async () => {
    const detailMock = vi.mocked(liveGetLearnerDetail as unknown as ReturnType<typeof vi.fn>);
    const original = detailMock.getMockImplementation();
    const knowledgeMemory = {
      currentPath: { learningPathId: 'lp1', pathTitle: '测试路径', conceptStates: [] },
      globalSignals: {},
      globalBackground: {
        conceptLedger: [],
        reusableFoundations: [],
        blockedFoundations: [],
        recurringConfusions: [
          { label: '只错一次', count: 1, pattern: '单次误解' },
          { label: '反复错两次', count: 2, pattern: '反复误解' },
        ],
      },
    };
    detailMock.mockResolvedValue({
      knowledgeMemory,
      model: { name: '测试学习者', knowledgeMemory },
    } as never);
    try {
      const w = await mountLd([]);
      const card = w.findAll('.mk-card').find((c) => c.find('.mk-card__title').text() === '概念信号与背景')!;
      expect(card.text()).toContain('反复错两次');
      expect(card.text()).not.toContain('只错一次');
    } finally {
      if (original) detailMock.mockImplementation(original);
    }
  });
});

describe('四读数出处标注 + 虚拟档案互跳', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    listSessions.mockReset();
    getMemoryTraces.mockReset().mockResolvedValue([]);
    liveVirtuals.value = [];
  });

  /* 2026-10-19 文案优化：短标改说「全部路径汇总 · 取样 X」，长释改说「取自单次会话」 */
  it('卡头标出「全部路径汇总」出处（与虚拟档案页的单次会话快照区分开）', async () => {
    // 共享 mock 的详情没有 dynamicState（学习状态追踪卡随之不渲染），本用例整体替换详情响应
    const detailMock = vi.mocked(liveGetLearnerDetail as unknown as ReturnType<typeof vi.fn>);
    const original = detailMock.getMockImplementation();
    detailMock.mockResolvedValue({
      model: {
        name: '测试学习者',
        knowledgeMemory: { currentPath: null, globalSignals: {} },
      },
      dynamicState: { metrics: { lss: 2.7, ktl: 7.8, lf: 1.9, lsb: 5.9 } },
      freshness: { generatedAt: new Date().toISOString(), confidence: 0.2 },
    });
    // 学习状态追踪卡在「概览」页签（本文件其余用例默认落在 sessions 页签）
    const prevTab = routeQuery.tab;
    routeQuery.tab = 'overview';
    try {
      const w = await mountLd([]);
      const metas = w.findAll('.mk-card__meta').map((m) => m.text());
      expect(metas.some((t) => t.includes('全部路径汇总')), `实际 meta: ${JSON.stringify(metas)}`).toBe(true);
      // 长释必须点明另一页的来源，否则「数字打架」的观感照旧
      const note = w.find('.mk-card__meta[title*="取自单次会话"]');
      expect(note.exists()).toBe(true);
    } finally {
      routeQuery.tab = prevTab;
      if (original) detailMock.mockImplementation(original);
    }
  });

  it('真人账号（无绑定虚拟档案）不出「虚拟档案」入口', async () => {
    const w = await mountLd([]);
    expect(w.text()).not.toContain('虚拟档案');
  });

  it('虚拟账号：出现「虚拟档案 →」，点击 openSubPage(virtual, profileId, from=学习者)', async () => {
    liveVirtuals.value = [{ id: 'p1', raw: { userId: 'u1' } } as unknown as LiveVirtual];
    const w = await mountLd([]);
    await flushPromises();
    const btn = w.findAll('button').find((b) => b.text().includes('虚拟档案'));
    expect(btn, '虚拟账号应出现互跳入口').toBeTruthy();
    // 2026-10-20 用户「大小不一致」：hero 动作位统一默认档，不再和「重算档案」一高一矮
    expect(btn!.classes()).toContain('mk-btn');
    expect(btn!.classes()).not.toContain('mk-btn--sm');
    await btn!.trigger('click');
    expect(openSubPage).toHaveBeenCalledWith(
      'virtual',
      'p1',
      expect.objectContaining({ from: expect.objectContaining({ view: 'learner', id: 'u1' }) })
    );
  });
});

/**
 * 路径视角（页级作用域开关，2026-10-14 第二步）：
 * 一个学习者可并存多条路径，此前页面焊死在「当前路径」上（只有图谱自带路径轨）。
 * 现由开关驱动 概念掌握/证据/图谱/教学会话；记忆与行为基线不随它走。
 */
describe('LearnerDetail 路径视角（页级作用域开关）', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    routeQuery.tab = 'sessions';
    listSessions.mockReset().mockResolvedValue({ data: { data: { items: [] } } });
    getMemoryTraces.mockReset().mockResolvedValue([]);
    listPaths.mockReset().mockResolvedValue({
      data: {
        data: {
          paths: [
            { id: 'lp1', title: '测试路径', status: 'active', updatedAt: '2026-10-14T00:00:00Z' },
            { id: 'lp2', title: '另一条路径', status: 'archived', updatedAt: '2026-10-01T00:00:00Z' },
          ],
        },
      },
    });
  });

  it('选择器列出名下每条路径，最近活跃路径被标出', async () => {
    const w = await mountLd([]);
    expect(w.find('#ld-scope-path').exists()).toBe(true);
    const opts = mkSelectLabels(w as never, '路径范围');
    const current = opts.find((t) => t.includes('测试路径')) || '';
    const other = opts.find((t) => t.includes('另一条路径')) || '';
    expect(current).toContain('学习中'); // 路径域文案，不是全局字典的「进行中」
    expect(current).toContain('最近活跃');
    expect(other).toContain('已下线');
    expect(other).not.toContain('最近活跃');
    // 选项按学习者收窄取得（不是拉全库再前端过滤）
    expect(listPaths).toHaveBeenCalledWith(expect.objectContaining({ userId: 'u1' }));
  });

  /* 2026-12-05 六页签去重：这一档改称「全部路径汇总」——证据页底部原先那组带
     「全路径汇总」角标的卡撤了，跨路径口径现在只剩这一个入口。 */
  it('证据/图谱/教学会话/记忆提供「全部路径汇总」档（2026-11-30，2026-12-05 改称）', async () => {
    const w = await mountLd([]);
    const texts = mkSelectLabels(w as never, '路径范围');
    expect(texts[0]).toBe('全部路径汇总');
  });

  it('概览不提供「全部路径」档：概览左栏只读单条路径', async () => {
    routeQuery.tab = 'overview';
    const w = await mountLd([]);
    const texts = mkSelectLabels(w as never, '路径范围');
    expect(texts.some((t) => t.includes('全部路径'))).toBe(false);
    routeQuery.tab = 'sessions';
  });

  it('「全部路径」跨路径取数；回到概览自动复位到最近活跃路径', async () => {
    const w = await mountLd([]);
    await chooseMkSelect(w as never, '路径范围', '__all_paths__');
    await flushPromises();
    // pathId 缺省 = 跨全部路径，不是回落到当前路径
    const allArgs = listSessions.mock.lastCall?.[0] as { pathId?: string };
    expect(allArgs.pathId).toBeUndefined();
    await w.find('#ld-tab-overview').trigger('click');
    await flushPromises();
    expect(listSessions).toHaveBeenLastCalledWith(expect.objectContaining({ pathId: 'lp1' }));
  });

  it('默认作用域 = 该学习者的当前路径（与改动前行为一致）', async () => {
    await mountLd([]);
    expect(listSessions).toHaveBeenCalledWith(expect.objectContaining({ pathId: 'lp1' }));
  });

  it('从复习积压带 pathScope=all 进 memory：首次加载就保持全部路径汇总，不落单路径', async () => {
    routeQuery.tab = 'memory';
    routeQuery.pathScope = 'all';
    const detailMock = vi.mocked(liveGetLearnerDetail as unknown as ReturnType<typeof vi.fn>);
    detailMock.mockClear();
    listSessions.mockClear();
    try {
      const w = await mountLd([]);
      await flushPromises();
      // 首次详情/会话读都按全路径（不带 pathId），而不是默认的 lp1
      expect(detailMock.mock.calls[0][1]).toBeUndefined();
      const lastArgs = listSessions.mock.lastCall?.[0] as { pathId?: string };
      expect(lastArgs.pathId).toBeUndefined();
      expect(w.find('#ld-scope-path').exists()).toBe(true);
      expect(w.text()).toContain('全部路径汇总');
    } finally {
      routeQuery.tab = 'sessions';
      delete routeQuery.pathScope;
    }
  });

  it('作用域未定（名单里查不到该学习者）时：详情请求不带 pathId，读数在响应回来后写实为「当前路径」', async () => {
    // liveLearners 里没有这个人（虚拟/测试账号不在默认视角）→ base 为空 → 无 pathId 可传
    const learners = (await import('../live')).liveLearners as unknown as { value: unknown[] };
    const detailMock = vi.mocked(liveGetLearnerDetail as unknown as ReturnType<typeof vi.fn>);
    const backup = learners.value;
    learners.value = [];
    detailMock.mockClear();
    try {
      const w = await mountLd([]);
      // 首次详情请求确实没带 pathId（后端按当前 active 路径回落）
      expect(detailMock.mock.calls[0][1]).toBeUndefined();
      // 响应里的 currentPath 把作用域写实 → 后续（会话）请求带上该路径，且不产生第二次详情重读
      expect(listSessions).toHaveBeenLastCalledWith(expect.objectContaining({ pathId: 'lp1' }));
      expect(detailMock.mock.calls.length).toBe(1);
      expect(w.find('#ld-panel-sessions .mk-card__meta').text()).toContain('当前路径');
    } finally {
      learners.value = backup;
    }
  });

  it('从记忆全部路径点「概览」：页签真的切走；折返记忆仍恢复全部路径（不再被旧 URL 拽回单路径）', async () => {
    routeQuery.tab = 'memory';
    routeQuery.pathScope = 'all';
    const detailMock = vi.mocked(liveGetLearnerDetail as unknown as ReturnType<typeof vi.fn>);
    detailMock.mockClear();
    try {
      const w = await mountLd([]);
      await flushPromises();
      expect(w.find('#ld-panel-memory').exists()).toBe(true);
      expect(w.text()).toContain('全部路径汇总');

      await w.find('#ld-tab-overview').trigger('click');
      await flushPromises();
      // 旧实现：scope 复位触发 soft 重读 → 按未更新的 ?tab=memory 回写，页签卡在记忆且被重置成单路径
      expect(w.find('#ld-panel-overview').exists()).toBe(true);
      expect(w.find('#ld-panel-memory').exists()).toBe(false);

      await w.find('#ld-tab-memory').trigger('click');
      await flushPromises();
      expect(w.find('#ld-panel-memory').exists()).toBe(true);
      expect(w.text()).toContain('全部路径汇总');
      expect(detailMock.mock.lastCall?.[1]).toBeUndefined();
      w.unmount();
    } finally {
      routeQuery.tab = 'sessions';
      delete routeQuery.pathScope;
    }
  });

  it('手动切「全部路径汇总」写 pathScope=all 到 URL；切回单路径移除，刷新/折返不串口径', async () => {
    routeQuery.tab = 'sessions';
    delete routeQuery.pathScope;
    routerReplace.mockClear();
    const w = await mountLd([]);
    await chooseMkSelect(w as never, '路径范围', '__all_paths__');
    await flushPromises();
    expect(routerReplace).toHaveBeenLastCalledWith({ query: expect.objectContaining({ pathScope: 'all' }) });
    // 模拟 URL 已随 replace 更新；切回单路径应把 pathScope 提示删掉
    routeQuery.pathScope = 'all';
    await chooseMkSelect(w as never, '路径范围', 'lp2');
    await flushPromises();
    const lastArg = routerReplace.mock.lastCall?.[0] as { query?: Record<string, unknown> } | undefined;
    expect(lastArg?.query?.pathScope).toBeUndefined();
    delete routeQuery.pathScope;
    w.unmount();
  });

  it('切到非当前路径：标注用所选路径名（不说「当前路径」），请求带该 pathId', async () => {
    const w = await mountLd([]);
    await chooseMkSelect(w as never, '路径范围', 'lp2');
    await flushPromises();
    expect(listSessions).toHaveBeenLastCalledWith(expect.objectContaining({ pathId: 'lp2' }));
    const meta = w.find('#ld-panel-sessions .mk-card__meta');
    expect(meta.text()).toContain('路径 另一条路径');
    expect(meta.attributes('title')).toContain('节课堂（窗口上限）');
    expect(meta.attributes('title')).not.toContain('不是该学习者的「当前路径」');
    // 单条路径下串档告警不再出现（档位天然同源）
    expect(meta.attributes('title')).not.toContain('同序号里程碑会合到同一档');
  });

  it('切到非当前路径后，「· 最近活跃」标记仍留在该学习者自己的最近路径上', async () => {
    const detailMock = vi.mocked(liveGetLearnerDetail as unknown as ReturnType<typeof vi.fn>);
    const original = detailMock.getMockImplementation();
    // 按路径取值时快照的 currentPath 就是所选路径（后端语义）——用它暴露「拿 currentPath 判当前」这种错法
    detailMock.mockImplementation(async (_id: string, pathId?: string) => ({
      model: {
        name: '测试学习者',
        knowledgeMemory: {
          currentPath: {
            learningPathId: pathId || 'lp1',
            pathTitle: pathId === 'lp2' ? '另一条路径' : '测试路径',
            progress: { totalTasks: 4, completedTasks: 1, totalMilestones: 2, completedMilestones: 1 },
            conceptStates: [],
          },
          globalSignals: {},
        },
      },
    }));
    try {
      const w = await mountLd([]);
      await chooseMkSelect(w as never, '路径范围', 'lp2');
      await flushPromises();
      const opts = mkSelectLabels(w as never, '路径范围');
      expect(opts.find((t) => t.includes('测试路径'))).toContain('· 最近活跃');
      expect(opts.find((t) => t.includes('另一条路径'))).not.toContain('最近活跃');
      // 读数也必须说这是「所选路径」而不是「当前路径」
      expect(w.find('#ld-panel-sessions .mk-card__meta').text()).toContain('路径 另一条路径');
    } finally {
      if (original) detailMock.mockImplementation(original);
    }
  });

  it('记忆块的路径作用域控件与筛选口径同屏（2026-12-05 P0-4 反转 2026-11-09 裁定）', async () => {
    /* 2026-11-09 的裁定是「数据本来就不随开关走」，但 2026-12-05 查明 memoryPaneRows
       确实按概念台账 sourcePaths 收窄：20 条痕迹被静默压成 2 条，卡头还写「跨全部路径」。
       控件必须出现，让读到的数与自己能改的筛选一致。 */
    routeQuery.tab = 'memory';
    // 卡体 v-if="memoryPaneRows.length"：无痕迹时整卡不渲染
    getMemoryTraces.mockResolvedValue([
      {
        conceptKey: 'kc-x', label: '知识点', masteryScore: 0.5, stability: 'developing',
        extractionCount: 1, lastSeenAt: new Date().toISOString(), fsrsStability: 0.5,
        fsrsDifficulty: 6, ktMasteryEma: null, dueAt: new Date(Date.now() + 86400000).toISOString(),
        retrievability: 0.9, updatedAt: new Date().toISOString(),
      },
    ]);
    const w = await mountLd([]);
    await flushPromises();
    expect(w.find('#ld-scope-path').exists()).toBe(true);
    const meta = w.find('#ld-panel-memory .mk-card__meta');
    expect(meta.text()).toContain('跨全部路径');
    // 2026-10-22 用户裁定：作用域由短标表达；2026-11-29 文案重设计后口径说明统一挂 title
    expect(meta.attributes('title')).toContain('按学习者统计');
  });

  it('图谱不吃自带的路径轨（作用域已由页级接管，避免一屏两个同义控件）', async () => {
    routeQuery.tab = 'graph';
    const w = await mountLd([]);
    const graph = w.findComponent({ name: 'MkGraphExplorer' });
    expect(graph.exists()).toBe(true);
    expect(graph.props('showPathRail')).toBe(false);
    expect(graph.props('pathId')).toBe('lp1'); // 取值仍由页级作用域决定
  });
});

/**
 * 概览对象轴（2026-10-19 用户拍板）：
 * 账号页的「最近活动」把「最近会话」的对象行又列了一遍，已撤；目标对话迁到概览，
 * 与会话同轴并列；右侧只保留「路径与目标事件」，不再合并同一批会话。
 *
 * 2026-12-05 六页签去重：目标对话与路径/目标事件读的是同一段叙事（当前路径下产生过
 * 哪些目标、路径随后怎么变），原先各占一张卡（91px + 366px）。合成一张卡的两个小节：
 * 上「目标对话」（保留状态徽章与点击进座舱），下「路径与目标事件」时间线。
 * 不再是一条合并流——时间线只收 isDomainEvidence，合并会丢掉目标对话的 click 入口。
 */
describe('LearnerDetail 概览：目标对话 + 路径与目标事件（同卡两节）', () => {
  beforeEach(() => {
    listSessions.mockReset().mockResolvedValue({ data: { data: { items: [] } } });
    getMemoryTraces.mockReset().mockResolvedValue([]);
    listGoals.mockReset().mockResolvedValue({
      data: {
        data: {
          conversations: [
            { id: 'gc-same-path', description: '地理大题怎么练', status: 'completed', learningPathId: 'lp1', createdAt: '2026-10-18T10:00:00Z' },
            { id: 'gc-other-path', description: '另一个路径的目标', status: 'active', learningPathId: 'lp-other', createdAt: '2026-10-17T10:00:00Z' }
          ]
        }
      }
    });
    getLearnerEvidence.mockResolvedValue({
      items: [],
      domain: [{ type: 'path:generated', detail: '3 个任务 / 1 个里程碑', signal: 'incomplete', score: 1, happenedAt: '2026-10-18T09:00:00Z' }],
      loadCurve: [],
      calibrationDetails: [],
    });
    routeQuery.tab = 'overview';
  });
  afterEach(() => {
    routeQuery.tab = 'sessions';
  });

  it('三张卡分工：右侧只放「路径与目标事件」，对象轴保留「最近目标对话」「最近课堂」', async () => {
    const w = await mountLd([]);
    const titles = w.findAll('.mk-card__title').map((t) => t.text());
    expect(titles).toContain('路径与目标事件');
    // 目标对话不再是独立卡片，而是同一张卡内的一个分节
    expect(titles).not.toContain('最近目标对话');
    expect(w.find('.ld-goalsub__title').text()).toBe('目标对话');
    expect(titles).not.toContain('最近动态');
    expect(titles).not.toContain('学习动态');
    expect(titles).not.toContain('证据动态');
    // 会话预览仍是独立卡（左栏另一对象轴）
    expect(titles).toContain('最近课堂');
  });

  it('目标对话跟随页级路径作用域，行点击进只读座舱', async () => {
    const w = await mountLd([]);
    const text = w.text();
    expect(text).toContain('地理大题怎么练');
    // 别的路径的目标不进当前作用域
    expect(text).not.toContain('另一个路径的目标');
    expect(text).toContain('最近 1 条 · 当前路径');

    const row = w.findAll('.mk-row').find((r) => r.text().includes('地理大题怎么练'))!;
    expect(row.exists()).toBe(true);
    await row.trigger('click');
    expect(openSubPage).toHaveBeenCalledWith(
      'session-real',
      'gc-same-path',
      expect.objectContaining({ from: expect.objectContaining({ id: 'u1' }) })
    );
  });

  /* 2026-10-18 真课实测：目标上存的是路径创建时的临时前缀（lp_x），真实路径末尾还带 _xxxxx。
     严格相等会把本路径的目标全过滤空；按带 _ 边界的同源 id 匹配两边都认。 */
  it('目标存临时前缀、路径带后缀时仍归入当前作用域', async () => {
    const originalPath = liveLearners.value[0].pathId;
    liveLearners.value[0].pathId = 'lp1_oyjo73i';
    listGoals.mockResolvedValue({
      data: {
        data: {
          conversations: [
            { id: 'gc-prefix', description: '临时前缀目标', status: 'completed', learningPathId: 'lp1', createdAt: '2026-10-18T10:00:00Z' }
          ]
        }
      }
    });
    try {
      const w = await mountLd([]);
      expect(w.text()).toContain('临时前缀目标');
      expect(w.text()).toContain('最近 1 条 · 当前路径');
    } finally {
      liveLearners.value[0].pathId = originalPath;
    }
  });

  /* 深链进虚拟学习者不带 ?includeTest 时，靠账号身份兜底：会话与目标两张卡必须与详情同源，
     否则详情有数据、两张卡空读数（2026-10-18 走查）。 */
  it('深链进虚拟账号不带 includeTest：会话与目标对话仍按 includeTest 拉取', async () => {
    const original = subPage.value;
    subPage.value = { view: 'learner', id: 'virtual_demo', label: '' };
    listSessions.mockClear();
    listGoals.mockClear();
    try {
      const w = await mountLd([]);
      expect(listSessions).toHaveBeenCalledWith(expect.objectContaining({ userId: 'virtual_demo', includeTest: true }));
      expect(listGoals).toHaveBeenCalledWith(expect.objectContaining({ userId: 'virtual_demo', includeTest: true }));
      w.unmount();
    } finally {
      subPage.value = original;
    }
  });

  it('深链进非虚拟测试账号不带 includeTest：详情回传 isTestAccount 后补拉，会话/目标对话均按 includeTest 拉取', async () => {
    const { getUserIncludingDeleted } = await import('@/api/adminApi');
    const userMock = getUserIncludingDeleted as unknown as ReturnType<typeof vi.fn>;
    const origUser = userMock.getMockImplementation();
    const detailMock = vi.mocked(liveGetLearnerDetail);
    const origDetail = detailMock.getMockImplementation();
    const original = subPage.value;
    subPage.value = { view: 'learner', id: 'u_test_deep', label: '' };
    listSessions.mockClear();
    listGoals.mockClear();
    detailMock.mockClear();
    userMock.mockResolvedValue({
      data: {
        data: {
          id: 'u_test_deep',
          name: 'E2E 测试账号',
          email: 'e2e_deep@example.com',
          isVirtualLearner: false,
          isTestAccount: true,
        },
      },
    });
    try {
      const w = await mountLd([]);
      expect(detailMock.mock.calls.some((c) => c[0] === 'u_test_deep' && c[2] === true)).toBe(true);
      expect(listSessions).toHaveBeenCalledWith(expect.objectContaining({ userId: 'u_test_deep', includeTest: true }));
      expect(listGoals).toHaveBeenCalledWith(expect.objectContaining({ userId: 'u_test_deep', includeTest: true }));
      w.unmount();
    } finally {
      subPage.value = original;
      if (origUser) userMock.mockImplementation(origUser);
      if (origDetail) detailMock.mockImplementation(origDetail);
    }
  });
});

/* 2026-10-21 教学组剔除虚拟学习者后，「学习详情 →」是唯一进虚拟账号学习档案的入口：
   列表兜底（liveLearners）永远取不到它，快照也可能没有 userName / 路径（totalTasks=0）。
   此前这种「稀疏详情」直接落「详情加载失败」，把「还没有学习数据」说成加载错误。 */
describe('LearnerDetail 稀疏虚拟账号：不报加载失败，读数不造假', () => {
  it('没有路径/课堂的虚拟账号：按账号记录渲染，hero 不展示默认的趋势/疲劳', async () => {
    const { getUserIncludingDeleted } = await import('@/api/adminApi');
    const userMock = getUserIncludingDeleted as unknown as ReturnType<typeof vi.fn>;
    const origUser = userMock.getMockImplementation();
    const detailMock = vi.mocked(liveGetLearnerDetail);
    const origDetail = detailMock.getMockImplementation();
    const original = subPage.value;
    subPage.value = { view: 'learner', id: 'virtual_sparse', includeTest: true };
    routeQuery.tab = 'overview';
    userMock.mockResolvedValue({
      data: { data: { id: 'virtual_sparse', name: '孙浩', email: 'virtual_sparse@test.local', isVirtualLearner: true } },
    });
    detailMock.mockResolvedValue({
      model: { knowledgeMemory: { currentPath: { progress: {} }, globalSignals: {} } },
    });
    try {
      const w = await mountLd([]);
      const text = w.text();
      expect(text).not.toContain('详情加载失败');
      // 名字/邮箱由账号记录兜底（不再是裸 id）
      expect(text).toContain('孙浩');
      expect(text).toContain('virtual_sparse@test.local');
      // 没有学习数据 → 不画「趋势：稳定 / 疲劳：低」（那是默认值，不是读数）
      expect(w.text()).not.toContain('趋势：');
      expect(w.text()).not.toContain('疲劳：');
      w.unmount();
    } finally {
      subPage.value = original;
      if (origUser) userMock.mockImplementation(origUser);
      if (origDetail) detailMock.mockImplementation(origDetail);
      routeQuery.tab = 'sessions';
    }
  });
});

/* 2026-11-02 P1-1：进度卡的路径状态徽章原先只由任务完成率推导（0/16=0 → 「未开始」），
   不看 learning_paths.status。真实场景里路径已上过课、子任务却还没被标记完成，
   徽章于是与同屏的路径状态、最近课堂互相打架。改为以路径清单带来的 status 为准
   （active → 学习中），清单给不出状态时才回落到完成率推导。 */
describe('LearnerDetail 进度卡路径状态徽章（P1-1）', () => {
  /** 详情载荷：路径 active、但一条子任务都没标完成（看板尚未回写任务完成） */
  function zeroProgressDetail() {
    return {
      model: {
        name: '测试学习者',
        knowledgeMemory: {
          currentPath: {
            learningPathId: 'lp1',
            pathTitle: '测试路径',
            progress: { totalTasks: 16, completedTasks: 0, totalMilestones: 3, completedMilestones: 0 },
            conceptStates: [],
          },
          globalSignals: {},
        },
      },
    };
  }

  it('已开课但 0/16 任务完成：徽章报路径状态「学习中」，不再推导成「未开始」', async () => {
    const detailMock = vi.mocked(liveGetLearnerDetail);
    const origDetail = detailMock.getMockImplementation();
    setActivePinia(createPinia());
    routeQuery.tab = 'overview';
    listSessions.mockReset().mockResolvedValue({ data: { data: { items: [] } } });
    listPaths.mockReset().mockResolvedValue({
      data: { data: { paths: [{ id: 'lp1', title: '测试路径', status: 'active', updatedAt: '2026-10-14T00:00:00Z' }] } },
    });
    detailMock.mockResolvedValue(zeroProgressDetail() as never);
    try {
      const w = await mountLd([]);
      const card = w.findAll('.mk-card').find((c) => c.find('.mk-card__title').text() === '路径进度');
      expect(card, '路径进度卡应存在').toBeTruthy();
      const badge = card!.find('.mk-badge');
      expect(badge.text()).toBe('学习中');
      /* 2026-12-05 五页降噪：常态状态（学习中 / 已完成）退回中性软标，
         只有失败保留警示色（见 opsShared.PATH_STATUS_BADGE）。 */
      expect(badge.classes()).toContain('mk-badge--muted');
      expect(badge.attributes('title')).toBe('路径状态：学习中');
      w.unmount();
    } finally {
      if (origDetail) detailMock.mockImplementation(origDetail);
      routeQuery.tab = 'sessions';
    }
  });

  it('100% 且仍在学习中：百分比旁标注已生成任务与阶段分母，说明不是全部课程学完', async () => {
    const detailMock = vi.mocked(liveGetLearnerDetail);
    const origDetail = detailMock.getMockImplementation();
    setActivePinia(createPinia());
    routeQuery.tab = 'overview';
    listSessions.mockReset().mockResolvedValue({ data: { data: { items: [] } } });
    listPaths.mockReset().mockResolvedValue({
      data: { data: { paths: [{ id: 'lp1', title: '测试路径', status: 'active', updatedAt: '2026-10-14T00:00:00Z' }] } },
    });
    detailMock.mockResolvedValue({
      model: {
        name: '测试学习者',
        knowledgeMemory: {
          currentPath: {
            learningPathId: 'lp1',
            pathTitle: '测试路径',
            progress: { totalTasks: 11, completedTasks: 11, totalMilestones: 4, completedMilestones: 3 },
            conceptStates: [],
          },
          globalSignals: {},
        },
      },
    } as never);
    try {
      const w = await mountLd([]);
      const card = w.findAll('.mk-card').find((c) => c.find('.mk-card__title').text() === '路径进度');
      expect(card, '路径进度卡应存在').toBeTruthy();
      const note = card!.find('.ld-progress__note');
      expect(note.exists()).toBe(true);
      expect(note.text()).toContain('已生成任务 11/11');
      expect(note.text()).toContain('阶段 3/4');
      expect(note.attributes('title')).toContain('不是全部课程学完');
      w.unmount();
    } finally {
      if (origDetail) detailMock.mockImplementation(origDetail);
      routeQuery.tab = 'sessions';
    }
  });

  it('路径清单给不出状态时回落到完成率推导（0/16 → 未开始），不凭空写「学习中」', async () => {
    const detailMock = vi.mocked(liveGetLearnerDetail);
    const origDetail = detailMock.getMockImplementation();
    setActivePinia(createPinia());
    routeQuery.tab = 'overview';
    listSessions.mockReset().mockResolvedValue({ data: { data: { items: [] } } });
    listPaths.mockReset().mockResolvedValue({ data: { data: { paths: [] } } });
    detailMock.mockResolvedValue(zeroProgressDetail() as never);
    try {
      const w = await mountLd([]);
      const card = w.findAll('.mk-card').find((c) => c.find('.mk-card__title').text() === '路径进度');
      expect(card!.find('.mk-badge').text()).toBe('未开始');
      w.unmount();
    } finally {
      if (origDetail) detailMock.mockImplementation(origDetail);
      routeQuery.tab = 'sessions';
    }
  });
});

/* 2026-11-09 用户实测（user_sim19）：路径已下线（archived）时后端下发顶层 displayPath 作展示兜底，
   快照 currentPath 为空。此前 hasSnapshotPath 把顶层 model.pathTitle 也当 active 路径 → 徽章「进行中」、
   进度卡无「（已下线）」后缀，与真实状态矛盾。锁住只认快照锚点：路径名带「（已下线）」、徽章「已下线」、
   pct 与里程碑取 displayPath，且路径范围下拉选中同一条路径。 */
describe('LearnerDetail 已下线兜底路径（user_sim19 回归）', () => {
  function archivedDetail() {
    return {
      model: {
        name: '测试学习者',
        // 顶层 pathTitle 是展示兜底（不是 active 锚点）——不能据此判 active
        pathTitle: '行测资料分析速算 25 分钟做完 20 题',
        knowledgeMemory: {
          // 快照只锚 active 路径 → 已下线时无 pathTitle；里程碑读数仍从 progress 取
          currentPath: { progress: { completedMilestones: 5, totalMilestones: 15 }, conceptStates: [] },
          globalSignals: {},
        },
      },
      displayPath: {
        id: 'lp-archived',
        title: '行测资料分析速算 25 分钟做完 20 题',
        status: 'archived',
        totalTasks: 15,
        completedTasks: 5,
      },
    };
  }

  it('徽章读「已下线」、路径名带（已下线）后缀、进度取 displayPath、作用域回填该路径', async () => {
    const detailMock = vi.mocked(liveGetLearnerDetail);
    const origDetail = detailMock.getMockImplementation();
    // 真实场景（user_sim19）：路径已下线 → 学习者列表行不带 pathId / pathTitle，
    // 展示信息只能来自详情接口的 displayPath。清空列表行的路径兜底才能复现。
    const origLearners = JSON.parse(JSON.stringify(liveLearners.value));
    liveLearners.value = [{ userId: 'u1', name: '测试学习者', pathId: undefined, pathTitle: null, email: '', currentTask: null, currentMilestone: null, trend: 'flat', fatigue: '低', confidence: 0.8, generatedAt: '2026-10-01T08:00:00Z', struggling: [], fragile: [] } as never];
    setActivePinia(createPinia());
    routeQuery.tab = 'overview';
    listSessions.mockReset().mockResolvedValue({ data: { data: { items: [] } } });
    getMemoryTraces.mockReset().mockResolvedValue([]);
    listPaths.mockReset().mockResolvedValue({
      data: { data: { paths: [{ id: 'lp-archived', title: '行测资料分析速算 25 分钟做完 20 题', status: 'archived', updatedAt: '2026-09-01T00:00:00Z' }] } },
    });
    detailMock.mockResolvedValue(archivedDetail() as never);
    try {
      const w = await mountLd([]);
      const card = w.findAll('.mk-card').find((c) => c.find('.mk-card__title').text() === '路径进度');
      expect(card, '路径进度卡应存在').toBeTruthy();
      // 徽章：真实状态 archived → 「已下线」，不得误读成「进行中/学习中」
      const badge = card!.find('.mk-badge');
      expect(badge.text()).toBe('已下线');
      expect(badge.text()).not.toBe('进行中');
      // 路径名带（已下线）后缀，并保留原路径名
      const pathText = card!.find('.ld-progress strong').text();
      expect(pathText).toContain('行测资料分析速算 25 分钟做完 20 题');
      expect(pathText).toContain('已下线');
      // 里程碑分母取 displayPath 的 5/15
      expect(card!.text()).toContain('里程碑 5/15');
      // pct 33% = 5/15，落在进度条填充宽度上（不是文本）
      const fill = card!.find('.ld-progress__bar .mk-minibar__fill');
      expect(fill.attributes('style')).toContain('width: 33%');
      // 路径范围下拉已回填该路径（不再停在「该学习者暂无学习路径」占位）
      const opts = mkSelectLabels(w as never, '路径范围');
      expect(opts.some((t) => t.includes('行测资料分析速算 25 分钟做完 20 题'))).toBe(true);
      w.unmount();
    } finally {
      liveLearners.value = origLearners;
      if (origDetail) detailMock.mockImplementation(origDetail);
      routeQuery.tab = 'sessions';
    }
  });
});

/* 2026-11-02 P1-2：概览「概念掌握」与证据「概念信号与背景」原先在「当前路径」标签下摆的
   是学习者级概念清单（同页图谱才是路径级），掌握分档还各叫一套名字。这里锁住：
   （a）两张卡片把真实作用域写进可见卡头，（b）四档名与图谱同源（utils/conceptBands）。 */
describe('LearnerDetail 概念卡作用域与分档名（P1-2）', () => {
  function ledgerDetail() {
    // 与真实响应同形：接口把快照摊在 data 顶层（route 里读 snapshot.knowledgeMemory），
    // 页内 computeds 也读 rawDetail.knowledgeMemory；model 只为 hero 的姓名兜底
    const knowledgeMemory = {
      currentPath: {
        learningPathId: 'lp1',
        pathTitle: '测试路径',
        progress: { totalTasks: 16, completedTasks: 0, totalMilestones: 3, completedMilestones: 0 },
        conceptStates: [],
      },
      globalSignals: {
        masteredConcepts: ['变量'],
        strugglingConcepts: ['递归'],
        fragileConcepts: ['闭包'],
      },
      globalBackground: {
        conceptLedger: [
          { label: '变量', masteryScore: 0.9 },
          { label: '递归', masteryScore: 0.6 },
          { label: '闭包', masteryScore: 0.3 },
          // score=0 是「无有效信号」哨兵；即便 familiarity 写了 fragile 也不能透出 stability
          { label: '生成器', masteryScore: 0, familiarity: 'fragile', extractionCount: 3 },
        ],
      },
    };
    return {
      userName: '测试学习者',
      knowledgeMemory,
      model: { name: '测试学习者', knowledgeMemory },
    };
  }

  it('概览「概念掌握」卡头报用户级作用域，不再挂「当前路径」', async () => {
    const detailMock = vi.mocked(liveGetLearnerDetail);
    const origDetail = detailMock.getMockImplementation();
    setActivePinia(createPinia());
    routeQuery.tab = 'overview';
    listSessions.mockReset().mockResolvedValue({ data: { data: { items: [] } } });
    listPaths.mockReset().mockResolvedValue({ data: { data: { paths: [] } } });
    detailMock.mockResolvedValue(ledgerDetail() as never);
    try {
      const w = await mountLd([]);
      const card = w.findAll('.mk-card').find((c) => c.find('.mk-card__title').text() === '概念掌握');
      expect(card, '概念掌握卡应存在').toBeTruthy();
      const meta = card!.find('.mk-card__meta').text();
      expect(meta).toContain('4 个已进入教学');
      expect(meta).toContain('跨全部路径');
      expect(meta).not.toContain('当前路径');
      // 2026-11-29 文案重设计：口径解释（按学习者统计）移到 title 悬停
      expect(card!.find('.mk-card__meta').attributes('title')).toContain('按学习者统计');
      // 2026-11-30：结论行下补极简分段掌握条，四档比例与结论同源
      const bar = card!.find('.ld-conceptbar');
      expect(bar.exists()).toBe(true);
      expect(bar.findAll('.ld-conceptbar__seg').length).toBeGreaterThan(0);
      expect(bar.attributes('aria-label')).toContain('概念掌握分布');
      w.unmount();
    } finally {
      if (origDetail) detailMock.mockImplementation(origDetail);
      routeQuery.tab = 'sessions';
    }
  });

  it('证据「概念信号与背景」卡头同样报用户级作用域，四档名与图谱一致', async () => {
    const detailMock = vi.mocked(liveGetLearnerDetail);
    const origDetail = detailMock.getMockImplementation();
    setActivePinia(createPinia());
    routeQuery.tab = 'evidence';
    listSessions.mockReset().mockResolvedValue({ data: { data: { items: [] } } });
    listPaths.mockReset().mockResolvedValue({ data: { data: { paths: [] } } });
    detailMock.mockResolvedValue(ledgerDetail() as never);
    try {
      const w = await mountLd([]);
      const card = w.findAll('.mk-card').find((c) => c.find('.mk-card__title').text() === '概念信号与背景');
      expect(card, '概念信号与背景卡应存在').toBeTruthy();
      const meta = card!.find('.mk-card__meta').text();
      expect(meta).toContain('跨全部路径');
      // 2026-11-29 文案重设计：口径解释（按学习者统计）移到 title 悬停
      expect(card!.find('.mk-card__meta').attributes('title')).toContain('按学习者统计');
      // 2026-12-03：四色胶囊墙改为概念与证据表；按风险排序（记忆偏弱 → 进行中 → 待学习 → 已掌握）
      expect(card!.findAll('.ld-cstatus').map((s) => s.text())).toEqual([
        '记忆偏弱', '进行中', '待学习', '已掌握',
      ]);
      expect(card!.find('.ld-ce__table').exists()).toBe(true);
      expect(card!.find('.ld-sig-tier').exists()).toBe(false);
      w.unmount();
    } finally {
      if (origDetail) detailMock.mockImplementation(origDetail);
      routeQuery.tab = 'sessions';
    }
  });

  /* 2026-12-05 口径走查：conceptStats 原有一个 `.slice(0, 16)`，而概览卡头用
     conceptBars.length（不截断）。实测有学习者台账 54 条 → 概览说 54、证据页
     「展开全部 N 个概念」最多只到 16，同一页两个数字差 3 倍。折叠本就由
     CONCEPT_ROW_PREVIEW + 展开按钮负责，数据层再切一刀让「展开全部」名不副实。 */
  it('台账超过 16 条时证据表不截断：卡头数与「展开全部」指向同一批概念', async () => {
    const detailMock = vi.mocked(liveGetLearnerDetail);
    const origDetail = detailMock.getMockImplementation();
    setActivePinia(createPinia());
    routeQuery.tab = 'evidence';
    listSessions.mockReset().mockResolvedValue({ data: { data: { items: [] } } });
    listPaths.mockReset().mockResolvedValue({ data: { data: { paths: [] } } });
    const detail = ledgerDetail();
    // 造 20 条台账（> 旧的 16 上限），互不重名，避免被去重
    detail.knowledgeMemory.globalBackground.conceptLedger = Array.from({ length: 20 }, (_, i) => ({
      label: `概念${i + 1}`,
      masteryScore: 0.9,
      evidenceCount: 20 - i,
    }));
    detailMock.mockResolvedValue(detail as never);
    try {
      const w = await mountLd([]);
      const card = w.findAll('.mk-card').find((c) => c.find('.mk-card__title').text() === '概念信号与背景');
      expect(card, '概念信号与背景卡应存在').toBeTruthy();
      expect(card!.find('.ld-ce__more').text()).toContain('展开全部 20 个概念');
      await card!.find('.ld-ce__more').trigger('click');
      expect(card!.findAll('tbody tr')).toHaveLength(20);
      w.unmount();
    } finally {
      if (origDetail) detailMock.mockImplementation(origDetail);
      routeQuery.tab = 'sessions';
    }
  });

  /* 2026-11-29 跨 Tab 口径统一：图谱接口的 masteryScore 来自 memory_traces，
     画像/证据读 conceptLedger，同一批概念实测两套读数（图谱 .85/stable，台账 .79/.62）。
     图谱节点按概念名回到台账；台账里没有的组成部分在卡头单独披露数量。 */
  it('图谱节点掌握度按台账对齐，未进入教学的概念单独披露', async () => {
    const detailMock = vi.mocked(liveGetLearnerDetail);
    const origDetail = detailMock.getMockImplementation();
    const graphMock = vi.mocked(adminMemoryReviewApi.conceptGraph);
    const origGraph = graphMock.getMockImplementation();
    setActivePinia(createPinia());
    routeQuery.tab = 'graph';
    listSessions.mockReset().mockResolvedValue({ data: { data: { items: [] } } });
    listPaths.mockReset().mockResolvedValue({ data: { data: { paths: [] } } });
    const knowledgeMemory = {
      currentPath: {
        learningPathId: 'lp1',
        pathTitle: '测试路径',
        progress: { totalTasks: 16, completedTasks: 0, totalMilestones: 3, completedMilestones: 0 },
        conceptStates: [],
      },
      globalSignals: {},
      globalBackground: {
        conceptLedger: [
          { label: '变量', masteryScore: 0.9 },
          { label: '递归', masteryScore: 0.6 },
          { label: '闭包', masteryScore: 0.3 },
          // score=0 是「无有效信号」哨兵；即便 familiarity 写了 fragile 也不能透出 stability
          { label: '生成器', masteryScore: 0, familiarity: 'fragile', extractionCount: 3 },
        ],
      },
    };
    detailMock.mockResolvedValue({
      userName: '测试学习者',
      knowledgeMemory,
      model: { name: '测试学习者', knowledgeMemory },
    } as never);
    graphMock.mockResolvedValue({
      data: {
        data: {
          nodes: [
            { id: 'n1', label: '变量', level: 'kc', masteryScore: 0.85, stability: 'stable', extractionCount: 1 },
            { id: 'n2', label: '递归', level: 'kc', masteryScore: 0.85, stability: 'stable', extractionCount: 1 },
            { id: 'n3', label: '闭包', level: 'kc', masteryScore: 0.85, stability: 'stable', extractionCount: 1 },
            { id: 'n4', label: '生成器', level: 'kc', masteryScore: 0.85, stability: 'stable', extractionCount: 1 },
            // 图谱接口对没进台账的节点也可能自带 masteryScore/stable；视图必须一律压成 null，
            // 否则图例会报「已掌握 5」，与台账的 3 个打架。
            { id: 'n5', label: '尚未教学的组成部分', level: 'kc', masteryScore: 0.85, stability: 'stable', extractionCount: 1 },
          ],
          edges: [],
          meta: { nodeCount: 5, edgeCount: 0, totalConcepts: 5, truncated: false, paths: [] },
        },
      },
    } as never);
    try {
      const w = await mountLd([]);
      await flushPromises();
      await nextTick();
      const graph = w.findComponent({ name: 'MkGraphExplorer' });
      const nodes = graph.props('nodes') as Array<{ label: string; masteryScore: number | null; stability: string | null; extractionCount?: number }>;
      const byLabel = new Map(nodes.map((n) => [n.label, n]));
      expect(byLabel.get('变量')!.masteryScore).toBe(0.9);
      expect(byLabel.get('递归')!.masteryScore).toBe(0.6);
      expect(byLabel.get('递归')!.stability).toBeNull();
      expect(byLabel.get('闭包')!.masteryScore).toBe(0.3);
      expect(byLabel.get('生成器')!.masteryScore).toBeNull();
      expect(byLabel.get('生成器')!.stability).toBeNull();
      expect(byLabel.get('生成器')!.extractionCount).toBe(0);
      // 台账没有的节点：即使图谱接口给了 0.85/stable，也必须显示为未测量
      expect(byLabel.get('尚未教学的组成部分')!.masteryScore).toBeNull();
      expect(byLabel.get('尚未教学的组成部分')!.stability).toBeNull();
      // extractionCount>0 会让 graphSemantics 把它当「真测过 0 分」，必须一并归零
      expect(byLabel.get('尚未教学的组成部分')!.extractionCount).toBe(0);
      /* 2026-12-05 跨 Tab 口径 P0：卡头改用「另 N 个未进入教学」——`已进入教学` 与
         概览/证据同源（台账），图谱自有概念是「另外」一批，不是同一批的「其中」。 */
      expect(w.text()).toContain('另 1 个未进入教学');
      w.unmount();
    } finally {
      if (origDetail) detailMock.mockImplementation(origDetail);
      if (origGraph) graphMock.mockImplementation(origGraph);
      routeQuery.tab = 'sessions';
    }
  });

  /* 2026-12-05 跨 Tab 口径 P0（真库复现）：后端 buildGraphView 按当前路径**有效边的
     端点**收敛节点，路径重跑清掉 path 级边后，部分已进入教学的概念从画布消失——
     实测学习者 123「乡土社会结构」路径：台账 16 条、画布只 13 条，「概览说 16 个已进入
     教学，图谱只数得到 13」。这里锁定：台账有、图谱接口没返回的概念必须补成无边节点，
     掌握度仍按台账读数，卡头与图例才能与概览对上。 */
  it('台账有而图谱接口没画的概念补成无边节点，掌握度仍按台账', async () => {
    const detailMock = vi.mocked(liveGetLearnerDetail);
    const origDetail = detailMock.getMockImplementation();
    const graphMock = vi.mocked(adminMemoryReviewApi.conceptGraph);
    const origGraph = graphMock.getMockImplementation();
    setActivePinia(createPinia());
    routeQuery.tab = 'graph';
    listSessions.mockReset().mockResolvedValue({ data: { data: { items: [] } } });
    listPaths.mockReset().mockResolvedValue({ data: { data: { paths: [] } } });
    const knowledgeMemory = {
      currentPath: {
        learningPathId: 'lp1',
        pathTitle: '测试路径',
        progress: { totalTasks: 3, completedTasks: 0, totalMilestones: 1, completedMilestones: 0 },
        conceptStates: [],
      },
      globalSignals: {},
      globalBackground: {
        conceptLedger: [
          { label: '变量', masteryScore: 0.9, evidenceCount: 4 },
          // 这两条台账有、图谱接口没返回（path 级边被清，只剩 pathId=null 的投影边）
          { label: '还原土气的谋生根据', masteryScore: 0.644, extractionCount: 2, evidenceCount: 2 },
          { label: '按原文核验概念', masteryScore: 0, evidenceCount: 7 },
        ],
      },
    };
    detailMock.mockResolvedValue({
      userName: '测试学习者',
      knowledgeMemory,
      model: { name: '测试学习者', knowledgeMemory },
    } as never);
    graphMock.mockResolvedValue({
      data: {
        data: {
          nodes: [
            { id: 'n1', label: '变量', level: 'kc', masteryScore: 0.5, stability: 'developing', extractionCount: 1 },
          ],
          edges: [],
          meta: { nodeCount: 1, edgeCount: 0, totalConcepts: 1, truncated: false, paths: [] },
        },
      },
    } as never);
    try {
      const w = await mountLd([]);
      await flushPromises();
      await nextTick();
      const graph = w.findComponent({ name: 'MkGraphExplorer' });
      const nodes = graph.props('nodes') as Array<{ id: string; label: string; masteryScore: number | null; extractionCount?: number }>;
      const byLabel = new Map(nodes.map((n) => [n.label, n]));
      expect(nodes.length).toBe(3);
      // 画布节点仍按台账覆盖掌握度
      expect(byLabel.get('变量')!.masteryScore).toBe(0.9);
      // 补出来的节点带台账掌握度
      expect(byLabel.get('还原土气的谋生根据')!.masteryScore).toBe(0.644);
      expect(byLabel.get('还原土气的谋生根据')!.extractionCount).toBe(2);
      // 台账 score=0 哨兵行：补出来的节点同样不得给掌握度/提取次数
      expect(byLabel.get('按原文核验概念')!.masteryScore).toBeNull();
      expect(byLabel.get('按原文核验概念')!.extractionCount).toBe(0);
      // 卡头：3 个已进入教学，图谱无自有概念，缺口数量进 title 悬停
      expect(w.text()).toContain('3 个已进入教学');
      expect(w.text()).not.toContain('未进入教学');
      expect(w.find('.mk-card__meta').attributes('title')).toContain('已按教学清单补成无关联节点');
      w.unmount();
    } finally {
      if (origDetail) detailMock.mockImplementation(origDetail);
      if (origGraph) graphMock.mockImplementation(origGraph);
      routeQuery.tab = 'sessions';
    }
  });

  /* 2026-11-02 P1-6：脚注原先把「0 + 1 + 1 + 2 = 4，与卡头对得上」这种实现侧加总自检
     直接印给用户。只保留「另有 N 个标签不在当前概念清单里」这一句对读者有意义的披露；
     没有清单外标签时整行不出现。 */
  it('概念信号脚注只披露清单外的标签，不输出四档加总自检', async () => {
    const detailMock = vi.mocked(liveGetLearnerDetail);
    const origDetail = detailMock.getMockImplementation();
    setActivePinia(createPinia());
    routeQuery.tab = 'evidence';
    listSessions.mockReset().mockResolvedValue({ data: { data: { items: [] } } });
    listPaths.mockReset().mockResolvedValue({ data: { data: { paths: [] } } });
    try {
      const clean = ledgerDetail();
      detailMock.mockResolvedValue(clean as never);
      const noOutside = await mountLd([]);
      const cleanCard = noOutside.findAll('.mk-card').find((c) => c.find('.mk-card__title').text() === '概念信号与背景');
      expect(cleanCard!.find('.ld-sig-sec__foot').exists()).toBe(false);
      expect(cleanCard!.text()).not.toContain('对得上');
      noOutside.unmount();

      // 清单外多一个标签：脚注点名它，且不再出现「a + b + c = N」这类算式
      const withOutside = ledgerDetail();
      withOutside.knowledgeMemory.globalSignals.masteredConcepts = ['变量', '读取Excel表对象'];
      detailMock.mockResolvedValue(withOutside as never);
      const w = await mountLd([]);
      const card = w.findAll('.mk-card').find((c) => c.find('.mk-card__title').text() === '概念信号与背景');
      const foot = card!.find('.ld-sig-sec__foot');
      expect(foot.exists()).toBe(true);
      expect(foot.text()).toBe('另有 1 个标签不在当前概念清单里、未计入：读取Excel表对象');
      expect(card!.text()).not.toContain('对得上');
      expect(card!.text()).not.toContain('只数概念清单里的那些');
      w.unmount();
    } finally {
      if (origDetail) detailMock.mockImplementation(origDetail);
      routeQuery.tab = 'sessions';
    }
  });
});

/* 2026-11-02 P1-8：画像 KV 原先按字段原样 String()（读到 moderate / 0.5 / true），
   「这格是实测还是默认常量」又只靠整页「证据为空」一枚徽章兜底——有目标对话没上过课时，
   认知/偏好来自对话、行为基线仍是默认值，一枚徽章会把整卡标错。改为逐格标注 + 口径翻译。 */
describe('LearnerDetail 画像 KV：分档词表 / 量纲 / 逐格来源（P1-8）', () => {
  function profileDetail() {
    return {
      userName: '测试学习者',
      knowledgeMemory: {
        currentPath: {
          learningPathId: 'lp1',
          pathTitle: '测试路径',
          progress: { totalTasks: 16, completedTasks: 0, totalMilestones: 3, completedMilestones: 0 },
          conceptStates: [],
        },
        globalSignals: {},
      },
      profile: {
        cognitive: {
          metacognitionLevel: 'high', confusionPattern: 'none',
          priorKnowledgeStructure: 'blank', selfAssessmentAccuracy: 'accurate',
        },
        behavioral: {
          avgResponseTime: 10, avgMessageLength: 50, avgInteractionInterval: 5,
          engagementLevel: 0.5, consistencyScore: 0.5,
        },
        preferences: {
          theoryVsPractice: 'practice-first', sessionLength: 'medium',
          preferredDifficulty: 'medium', prefersHints: true,
        },
        emotional: {
          motivationTrigger: 'interest', urgencyLevel: 'medium', confidenceLevel: 'anxious',
          frustrationTolerance: 0.5, rewardSensitivity: 'medium',
        },
        history: { totalSessions: 0, totalMessages: 0, avgSessionDuration: 0 },
        curriculumControls: { taskGranularityLevel: 'medium', conceptDensityLevel: 'medium', reviewFrequencyLevel: 'medium' },
        derivedInsights: {
          learningVelocity: 0.5, optimalSessionLength: 30, recommendedDifficulty: 'medium',
          suggestedApproach: '采用平衡的学习方式',
        },
      },
      /* 只有认知一项/偏好一项/情绪一项来自对话；行为基线、课程控制与派生数值仍是默认常量 */
      profileSources: {
        cognitive: ['metacognitionLevel'],
        behavioral: [],
        learning: [],
        preferences: ['theoryVsPractice'],
        emotional: ['confidenceLevel'],
        history: [],
        curriculumControls: [],
        derivedInsights: ['recommendedDifficulty'],
      },
    };
  }

  async function mountProfile() {
    const detailMock = vi.mocked(liveGetLearnerDetail);
    setActivePinia(createPinia());
    routeQuery.tab = 'profile';
    listSessions.mockReset().mockResolvedValue({ data: { data: { items: [] } } });
    listPaths.mockReset().mockResolvedValue({ data: { data: { paths: [] } } });
    detailMock.mockResolvedValue(profileDetail() as never);
    return mountLd([]);
  }

  function kvRow(w: Awaited<ReturnType<typeof mountProfile>>, label: string) {
    return w.findAll('.ld-kv__row').find((r) => r.find('span').text() === label)!;
  }
  /** 读数文本（不含紧随其后的「规则推导」标注） */
  function kvValue(w: Awaited<ReturnType<typeof mountProfile>>, label: string) {
    return kvRow(w, label).find('strong').text().replace('规则推导', '')
  }

  it('枚举翻成中文分档，比率标成百分比并带量纲说明', async () => {
    const w = await mountProfile();
    const detailMock = vi.mocked(liveGetLearnerDetail);
    const origDetail = detailMock.getMockImplementation();
    try {
      expect(kvValue(w, '元认知水平')).toBe('高');
      expect(kvValue(w, '困惑模式')).toBe('暂无明显模式');
      expect(kvValue(w, '是否偏好提示')).toBe('需要提示');
      expect(kvValue(w, '自信水平')).toBe('容易紧张');
      // 行为基线数据源已退役：无来源时不再把默认常量渲染成读数（priorAsDash → —）
      expect(kvValue(w, '投入度')).toBe('—');
      expect(kvRow(w, '投入度').find('strong').attributes('title')).toBe('课堂互动的投入程度，0-100%');
      expect(kvValue(w, '学习速度')).toBe('50%');
      w.unmount();
    } finally {
      if (origDetail) detailMock.mockImplementation(origDetail);
      routeQuery.tab = 'sessions';
    }
  });

  it('默认值改用「灰字 + 卡头一句图例」：不再逐格挂胶囊，实测格不上灰', async () => {
    const w = await mountProfile();
    const detailMock = vi.mocked(liveGetLearnerDetail);
    const origDetail = detailMock.getMockImplementation();
    try {
      // 实测：正常墨色
      expect(kvRow(w, '元认知水平').find('.ld-kv__val--prior').exists()).toBe(false);
      expect(kvRow(w, '自信水平').find('.ld-kv__val--prior').exists()).toBe(false);
      // 默认：读数格上灰（同屏 11 枚「初始默认值」胶囊已撤）
      for (const label of ['困惑模式', '平均响应（秒）', '平均消息长度（字）', '互动间隔（分钟）', '投入度', '一致性', '学习速度']) {
        expect(kvRow(w, label).find('strong').classes()).toContain('ld-kv__val--prior');
      }
      // 规则建议（非实测非默认）不上灰，但仍标「规则推导」
      expect(kvRow(w, '建议方式').find('.ld-kv__val--prior').exists()).toBe(false)
      expect(kvRow(w, '建议方式').find('.ld-kv__derived').text()).toBe('规则推导')
      // 图例在卡头说一次，不再逐格复读标签文字
      expect(w.text()).toContain('灰字 = 初始默认值')
      // 只剩「规则推导」这一类标注；「初始默认值」胶囊已全部撤除
      expect(w.findAll('.ld-kv__derived')).toHaveLength(1)
      w.unmount();
    } finally {
      if (origDetail) detailMock.mockImplementation(origDetail);
      routeQuery.tab = 'sessions';
    }
  });
});

describe('LearnerDetail · 页签 URL 同步（2026-11-09 走查）', () => {
  // 本组会把 routeQuery.tab 留在最后点过的页签，复位到文件默认值，避免污染后续 describe
  afterEach(() => { routeQuery.tab = 'sessions' })

  it('从 ?tab=evidence 进来后点「概览」：URL 里的 tab 参数被删掉，不再「界面在概览、URL 在证据」', async () => {
    routeQuery.tab = 'evidence';
    routerPush.mockClear();
    const w = await mountLd([]);
    await flushPromises();
    expect(w.find('#ld-panel-evidence').exists()).toBe(true);

    await w.find('#ld-tab-overview').trigger('click');
    await flushPromises();
    expect(w.find('#ld-panel-overview').exists()).toBe(true);
    // 回默认页签 = 从 query 里删掉 tab（早前用展开空对象的方式删，旧值原地留着）
    const lastCall = routerPush.mock.calls.at(-1)!;
    expect(lastCall[0]).toEqual({ query: {} });

    // 非默认页签仍写着 tab=…
    routeQuery.tab = 'overview';
    routerPush.mockClear();
    await w.find('#ld-tab-graph').trigger('click');
    await flushPromises();
    expect(routerPush.mock.calls.at(-1)![0]).toEqual({ query: { tab: 'graph' } });
    w.unmount();
  });

  it('点五个页签都走 push（后退可回上一个页签），URL 与面板同步', async () => {
    routeQuery.tab = 'overview';
    routerPush.mockClear();
    const w = await mountLd([]);
    await flushPromises();

    const cases: Array<[string, string, string | undefined]> = [
      ['ld-tab-profile', 'ld-panel-profile', 'profile'],
      ['ld-tab-evidence', 'ld-panel-evidence', 'evidence'],
      ['ld-tab-graph', 'ld-panel-graph', 'graph'],
      ['ld-tab-sessions', 'ld-panel-sessions', 'sessions'],
      ['ld-tab-memory', 'ld-panel-memory', 'memory'],
    ];
    for (const [tabId, panelId, queryTab] of cases) {
      routerPush.mockClear();
      await w.find(`#${tabId}`).trigger('click');
      await flushPromises();
      expect(w.find(`#${panelId}`).exists(), `${queryTab} 面板应显示`).toBe(true);
      expect(routerPush.mock.calls.at(-1)?.[0]).toEqual({ query: { tab: queryTab } });
      // 模拟 router 已落位到新 URL：下一次点击的 cur 才是上一个页签
      routeQuery.tab = queryTab as string;
    }
    w.unmount();
  });

  it('带 ?tab=memory 刷新：直接落在记忆页签（URL 是唯一真相）', async () => {
    routeQuery.tab = 'memory';
    const w = await mountLd([]);
    await flushPromises();
    expect(w.find('#ld-panel-memory').exists()).toBe(true);
    w.unmount();
  });
});

describe('LearnerDetail · 身份信息复制（2026-11-11 第二轮）', () => {
  it('邮箱与用户 ID 各一枚复制按钮：复制全文，并给「已复制」反馈', async () => {
    liveUsers.value = [{
      id: 'u1',
      name: '测试学习者',
      email: 'student@example.com',
      isAdmin: false,
      isVirtualLearner: false,
      isTestAccount: false,
      xp: 0,
      currentLevel: 'L1',
      lastLoginAt: '2026-11-10T09:30:00Z',
      createdAt: '2026-11-01T08:00:00Z',
      paths: 1,
      sessions: 2,
    }];
    routeQuery.tab = 'overview';
    copyText.mockClear();
    const w = await mountLd([]);
    await flushPromises();
    /* 2026-12-05 六页签去重：账号信息不再是概览右栏的卡，六项账号级静态属性
       收进页头 hero 的事实行（#facts 槽）——不随页签、不随路径范围变，页头才是它
       的位置；邮箱本就已在 hero 的 sub 里出现过，卡里再列一遍是同一事实两处。 */
    const facts = w.find('.mk-hero__facts');
    expect(facts.exists(), '页头账号事实行应存在').toBe(true);
    const buttons = facts.findAll('.ld-copy');
    expect(buttons.length, '只给邮箱与用户 ID 两枚，不逐行铺').toBe(2);
    expect(buttons.map((b) => b.text())).toEqual(['复制', '复制']);

    await buttons[0].trigger('click');
    await flushPromises();
    expect(copyText).toHaveBeenLastCalledWith('student@example.com');
    expect(buttons[0].text()).toBe('已复制');

    await buttons[1].trigger('click');
    await flushPromises();
    expect(copyText).toHaveBeenLastCalledWith('u1');
    w.unmount();
    liveUsers.value = [];
    routeQuery.tab = 'sessions';
  });
});

/**
 * 2026-11-10 概览两张卡的可读性修复：
 *  1) 最近目标对话行左侧已有状态徽章（已完成），副行再写「已生成学习路径」是把同一结论说两遍；
 *     只有「已完成却没挂路径」这种异常才需要补一句。
 *  2) 学习状态追踪右侧常驻一列「取值参考」（0–100 · 参考 40–70 …），同质、看一次就够，
 *     收进卡头的小问号，行内只留柱条与读数。
 */
describe('LearnerDetail 概览：目标对话副行 + 取值参考小问号', () => {
  beforeEach(() => {
    listSessions.mockReset().mockResolvedValue({ data: { data: { items: [] } } });
    getMemoryTraces.mockReset().mockResolvedValue([]);
    listPaths.mockReset().mockResolvedValue({ data: { data: { paths: [] } } });
    routeQuery.tab = 'overview';
  });
  afterEach(() => {
    routeQuery.tab = 'sessions';
  });

  function goalRowIn(w: Awaited<ReturnType<typeof mountLd>>, text: string) {
    const row = w.findAll('.mk-row').find((r) => r.text().includes(text));
    expect(row, `未找到目标行：${text}`).toBeTruthy();
    return row!;
  }

  it('已完成且挂上路径：不再复读「已生成学习路径」', async () => {
    listGoals.mockReset().mockResolvedValue({
      data: { data: { conversations: [
        { id: 'g-done', description: '目标已完成', status: 'completed', learningPathId: 'lp1', createdAt: '2026-10-18T10:00:00Z' }
      ] } }
    });
    const w = await mountLd([]);
    const row = goalRowIn(w, '目标已完成');
    expect(row.text()).not.toContain('已生成学习路径');
    // 副行整块不渲染（MkRow 的 v-if="sub"）
    expect(row.find('.mk-row__sub').exists()).toBe(false);
    expect(row.text()).toContain('已完成');
  });

  it('已完成却没有路径：仍补「未生成学习路径」——这才是这一列需要被看见的异常', async () => {
    /* 作用域收到某条路径时，没挂路径的目标本就被过滤掉（goalInScope），
       故先切到「全部路径」才看得见这一行。 */
    listGoals.mockReset().mockResolvedValue({
      data: { data: { conversations: [
        { id: 'g-miss', description: '目标没挂路径', status: 'completed', learningPathId: null, createdAt: '2026-10-18T10:00:00Z' }
      ] } }
    });
    const detailMock = vi.mocked(liveGetLearnerDetail as unknown as ReturnType<typeof vi.fn>);
    const originalDetail = detailMock.getMockImplementation();
    const originalPath = liveLearners.value[0].pathId;
    liveLearners.value[0].pathId = '';
    detailMock.mockResolvedValue({
      model: { name: '测试学习者', knowledgeMemory: { currentPath: null, globalSignals: {} } }
    });
    try {
      const w = await mountLd([]);
      expect(goalRowIn(w, '目标没挂路径').text()).toContain('未生成学习路径');
    } finally {
      liveLearners.value[0].pathId = originalPath;
      if (originalDetail) detailMock.mockImplementation(originalDetail);
    }
  });

  it('学习状态追踪：四行取值参考收进卡头「?」，行内不再有参考列', async () => {
    const detailMock = vi.mocked(liveGetLearnerDetail as unknown as ReturnType<typeof vi.fn>);
    const original = detailMock.getMockImplementation();
    detailMock.mockResolvedValue({
      model: { name: '测试学习者', knowledgeMemory: { currentPath: null, globalSignals: {} } },
      dynamicState: { metrics: { lss: 2.7, ktl: 7.8, lf: 1.9, lsb: 5.9 } },
      freshness: { generatedAt: new Date().toISOString(), confidence: 0.2 }
    });
    try {
      const w = await mountLd([]);
      const help = w.find('.ld-lsm__help');
      expect(help.exists()).toBe(true);
      expect(help.find('.ld-lsm__help-btn').text()).toBe('?');
      expect(help.find('.ld-lsm__help-btn').attributes('aria-label')).toBe('取值参考');
      // 逐行参考带都在弹层里（默认收起 = details 没有 open）
      const items = help.findAll('.ld-lsm__help-pop li');
      expect(items.length).toBe(4);
      expect(items.map((i) => i.text()).join(' | ')).toContain('参考');
      expect(help.attributes('open')).toBeUndefined();
      // 行内不再常驻参考文字；2×2 指标格不再有进度条（LSB 负数不能画成正向条）
      expect(w.find('.ld-lsm__hint').exists()).toBe(false);
      expect(w.findAll('.ld-lsm__cell').length).toBe(4);
      expect(w.find('.ld-lsm__track').exists()).toBe(false);
      expect(w.text()).toContain('学习状态汇总');
    } finally {
      if (original) detailMock.mockImplementation(original);
    }
  });
});

/* 2026-11-11 多路径串台修复（用户评审 P0）：
   （a）证据页概念信号/密度按台账 sourcePaths 收窄到当前路径；
   （b）画像叙述只取当前路径自己的目标对话，不再拿全局最近一次（可能是另一条路径）顶替；
   （c）探索主题/挣扎概念取该路径的课堂历史，不与另一条路径混排。 */
describe('LearnerDetail 多路径作用域：概念与叙述按路径收窄', () => {
  function scopedDetail(overrides: Record<string, unknown> = {}) {
    const knowledgeMemory = {
      currentPath: {
        learningPathId: 'lp1',
        pathTitle: '心理学路径',
        progress: { totalTasks: 20, completedTasks: 10, totalMilestones: 5, completedMilestones: 2 },
        conceptStates: [],
      },
      globalSignals: {
        masteredConcepts: ['变量'],
        strugglingConcepts: ['递归', '闭包'],
        fragileConcepts: [],
      },
      globalBackground: {
        conceptLedger: [
          { label: '变量', sourcePaths: ['lp1'], masteryScore: 0.9 },
          { label: '递归', sourcePaths: ['lp1', 'lp2'], masteryScore: 0.6 },
          { label: '闭包', sourcePaths: ['lp2'], masteryScore: 0.3 },
        ],
      },
    };
    return {
      userName: '测试学习者',
      knowledgeMemory,
      model: { name: '测试学习者', knowledgeMemory },
      ...overrides,
    };
  }

  it('概念信号/密度按 sourcePaths 收窄：另一条路径的概念不出现', async () => {
    const detailMock = vi.mocked(liveGetLearnerDetail);
    const origDetail = detailMock.getMockImplementation();
    setActivePinia(createPinia());
    routeQuery.tab = 'evidence';
    listSessions.mockReset().mockResolvedValue({ data: { data: { items: [] } } });
    listPaths.mockReset().mockResolvedValue({
      data: { data: { paths: [{ id: 'lp1', title: '心理学路径', status: 'active', updatedAt: new Date().toISOString() }] } },
    });
    detailMock.mockResolvedValue(scopedDetail() as never);
    try {
      const w = await mountLd([]);
      const card = w.findAll('.mk-card').find((c) => c.find('.mk-card__title').text() === '概念信号与背景');
      expect(card, '概念信号与背景卡应存在').toBeTruthy();
      const text = card!.text();
      expect(text).toContain('2 个已进入教学');
      // 2026-11-29 文案重设计：可见行 = 读数 + 作用域短标；口径进 title
      expect(text).toContain('2 个已进入教学 · 当前路径');
      expect(text).not.toContain('仅统计该路径概念');
      expect(card!.find('.mk-card__meta').attributes('title')).toContain('只统计已进入教学的概念');
      expect(text).not.toContain('闭包');
      // 概念表同样按 sourcePaths 收窄：变量→已掌握、递归→进行中，另一条路径的闭包被排除
      const rows = card!.findAll('.ld-ce__table tbody tr');
      expect(rows.length).toBe(2);
      expect(rows.map((r) => r.find('strong').text())).toEqual(['递归', '变量']);
      w.unmount();
    } finally {
      if (origDetail) detailMock.mockImplementation(origDetail);
      routeQuery.tab = 'sessions';
    }
  });

  it('记忆空态不再把「当前路径没有」说成「该学习者没有」：另一条路径有记录时给出条数与切换入口', async () => {
    const detailMock = vi.mocked(liveGetLearnerDetail);
    const origDetail = detailMock.getMockImplementation();
    setActivePinia(createPinia());
    routeQuery.tab = 'memory';
    listSessions.mockReset().mockResolvedValue({ data: { data: { items: [] } } });
    listPaths.mockReset().mockResolvedValue({
      data: { data: { paths: [{ id: 'lp1', title: '心理学路径', status: 'active', updatedAt: new Date().toISOString() }] } },
    });
    detailMock.mockResolvedValue(scopedDetail() as never);
    getMemoryTraces.mockResolvedValue([
      {
        conceptKey: '闭包', label: '闭包', masteryScore: 0.5, stability: 'stable',
        extractionCount: 1, lastSeenAt: new Date().toISOString(), fsrsStability: 5,
        fsrsDifficulty: 5, ktMasteryEma: null, dueAt: new Date(Date.now() + 86400000).toISOString(),
        retrievability: 0.9, updatedAt: new Date().toISOString(),
      },
    ]);
    try {
      const w = await mountLd([]);
      const pane = w.find('#ld-panel-memory');
      // 表格按当前路径（lp1）收窄：闭包只在 lp2 → 表为空
      expect(pane.find('.mk-table').exists()).toBe(false);
      // 卡头如实标注作用域，空态说明指向另一条路径
      // 2026-11-29 文案重设计：可见行=短标（当前路径），口径进 title
      expect(pane.find('.mk-card__meta').text()).toContain('当前路径');
      expect(pane.find('.mk-card__meta').attributes('title')).toContain('仅统计该路径记忆');
      const empty = pane.text();
      expect(empty).not.toContain('该学习者还没有记忆记录');
      expect(empty).toContain('其他路径还有 1 条记忆记录');
      /* 2026-12-05（P0-4）：本页签现在自带路径范围选择器（SCOPE_TABS 含 memory），
         空态不必再让读者绕到「证据」页签去切——断言改成指向本页的路径范围控件。
         注意控件挂在页签行右侧（`#ld-panel-memory` 之外），故按整页查。 */
      expect(empty).toContain('路径范围');
      expect(w.find('#ld-scope-path').exists()).toBe(true);
      w.unmount();
    } finally {
      if (origDetail) detailMock.mockImplementation(origDetail);
      routeQuery.tab = 'sessions';
    }
  });

  it('画像叙述只认当前路径：全局叙述是另一条路径时不得顶上', async () => {
    const detailMock = vi.mocked(liveGetLearnerDetail);
    const origDetail = detailMock.getMockImplementation();
    setActivePinia(createPinia());
    routeQuery.tab = 'profile';
    listSessions.mockReset().mockResolvedValue({ data: { data: { items: [] } } });
    listPaths.mockReset().mockResolvedValue({
      data: { data: { paths: [{ id: 'lp1', title: '心理学路径', status: 'active', updatedAt: new Date().toISOString() }] } },
    });
    detailMock.mockResolvedValue(scopedDetail({
      profile: {
        narrativeInsights: { goalNarrative: '奶茶店目标：学会排班', motivationNarrative: '奶茶店经营需要' },
        history: { topicsExplored: ['奶茶店分时客流'], conceptsStruggled: ['时间戳归集'] },
        narrativeSource: { goalTitle: '奶茶店排班目标', completedAt: '2026-11-11T10:00:00.000Z', learningPathId: 'lp2' },
      },
      pathContext: {
        pathId: 'lp1',
        narrative: {
          narrativeInsights: { goalNarrative: '心理学目标：看懂主要流派', motivationNarrative: '一直有兴趣' },
          narrativeSource: { goalTitle: '系统了解心理学流派', completedAt: '2026-11-09T15:00:00.000Z', learningPathId: 'lp1' },
          personaCapturedAt: '2026-11-09T15:00:00.000Z',
        },
        history: {
          totalSessions: 18,
          totalMessages: 232,
          avgSessionDuration: 3,
          topicsExplored: ['米勒的数字广度实验'],
          conceptsStruggled: ['混淆流派前提'],
        },
      },
    }) as never);
    try {
      const w = await mountLd([]);
      const card = w.find('.ld-pf-narr');
      expect(card.exists()).toBe(true);
      const text = card.text();
      expect(text).toContain('心理学目标：看懂主要流派');
      expect(text).toContain('米勒的数字广度实验');
      expect(text).toContain('系统了解心理学流派');
      expect(text).not.toContain('奶茶店目标');
      expect(text).not.toContain('奶茶店分时客流');
      w.unmount();
    } finally {
      if (origDetail) detailMock.mockImplementation(origDetail);
      routeQuery.tab = 'sessions';
    }
  });

  it('当前路径没有目标对话叙述：显示说明，不回落另一条路径', async () => {
    const detailMock = vi.mocked(liveGetLearnerDetail);
    const origDetail = detailMock.getMockImplementation();
    setActivePinia(createPinia());
    routeQuery.tab = 'profile';
    listSessions.mockReset().mockResolvedValue({ data: { data: { items: [] } } });
    listPaths.mockReset().mockResolvedValue({
      data: { data: { paths: [{ id: 'lp1', title: '心理学路径', status: 'active', updatedAt: new Date().toISOString() }] } },
    });
    detailMock.mockResolvedValue(scopedDetail({
      profile: {
        narrativeInsights: { goalNarrative: '奶茶店目标：学会排班' },
        history: { topicsExplored: ['奶茶店分时客流'] },
        narrativeSource: { goalTitle: '奶茶店排班目标', completedAt: '2026-11-11T10:00:00.000Z' },
      },
      pathContext: { pathId: 'lp1', narrative: null, history: { topicsExplored: [], conceptsStruggled: [] } },
    }) as never);
    try {
      const w = await mountLd([]);
      const card = w.find('.ld-pf-narr');
      expect(card.exists()).toBe(true);
      expect(card.text()).toContain('当前路径暂无目标对话叙述');
      expect(card.text()).not.toContain('奶茶店目标');
      w.unmount();
    } finally {
      if (origDetail) detailMock.mockImplementation(origDetail);
      routeQuery.tab = 'sessions';
    }
  });

  /* 2026-12-09 走查（截图反馈「展开其余 4 条，点了还是这个」）：
     summary 恒读「展开其余 N 条」不随开合变化，展开段另起 <ol> 又从 1 编号，
     读起来像「点了没反应 / 同样四条又来一遍」。契约：开合两态各有文案，展开段序号接续。 */
  it('叙述清单折叠：summary 有「展开 / 收起」两态，展开段从第 4 条接续编号', async () => {
    const detailMock = vi.mocked(liveGetLearnerDetail);
    const origDetail = detailMock.getMockImplementation();
    setActivePinia(createPinia());
    routeQuery.tab = 'profile';
    listSessions.mockReset().mockResolvedValue({ data: { data: { items: [] } } });
    listPaths.mockReset().mockResolvedValue({
      data: { data: { paths: [{ id: 'lp1', title: '化学路径', status: 'active', updatedAt: new Date().toISOString() }] } },
    });
    const history = {
      totalSessions: 2,
      totalMessages: 28,
      avgSessionDuration: 3,
      topicsExplored: ['原电池', '电解池', '电极电势', '盐桥', '金属腐蚀'],
      conceptsStruggled: ['电极角色', '电子流向', '负极钝化', '内电路载流子'],
    };
    detailMock.mockResolvedValue(scopedDetail({
      profile: {
        narrativeInsights: { goalNarrative: '看懂电化学', motivationNarrative: '带高三化学' },
        history,
        narrativeSource: { goalTitle: '电化学路径', completedAt: '2026-12-08T10:00:00.000Z' },
      },
      pathContext: {
        pathId: 'lp1',
        narrative: { narrativeInsights: { goalNarrative: '看懂电化学' } },
        history,
      },
    }) as never);
    try {
      const w = await mountLd([]);
      const details = w.findAll('.ld-insights__more');
      expect(details.length).toBe(2); // 两个清单节都超 3 条
      const first = details[0];
      // 收起态文案（可见）
      expect(first.find('.ld-more-closed').text()).toBe('展开其余 2 条');
      // 展开态文案存在且为「收起」（CSS 按 [open] 二选一显示）
      expect(first.find('.ld-more-open').text()).toBe('收起');
      // 展开段接续第 4 条起编号，不再从 1 重排
      const more = first.find('ol.ld-insights__list');
      expect(more.attributes('start')).toBe('4');
      expect(more.findAll('li').length).toBe(2);
      // 第二组（挣扎过概念 4 条）同理：剩 1 条，展开段从第 4 条起
      const second = details[1];
      expect(second.find('.ld-more-closed').text()).toBe('展开其余 1 条');
      expect(second.find('ol.ld-insights__list').attributes('start')).toBe('4');
      w.unmount();
    } finally {
      if (origDetail) detailMock.mockImplementation(origDetail);
      routeQuery.tab = 'sessions';
    }
  });
});

describe('LearnerDetail 多路径作用域：记忆表按路径概念收窄', () => {
  const trace = (label: string) => ({
    conceptKey: `kc-${label}`,
    label,
    masteryScore: 0.5,
    stability: 'developing',
    extractionCount: 2,
    lastSeenAt: new Date().toISOString(),
    fsrsStability: 1,
    fsrsDifficulty: 5,
    ktMasteryEma: null,
    dueAt: new Date(Date.now() + 86400000).toISOString(),
    retrievability: 0.9,
    updatedAt: new Date().toISOString(),
  });

  it('当前路径只保留台账里属于该路径的概念；另一条路径的痕迹不显示', async () => {
    const detailMock = vi.mocked(liveGetLearnerDetail);
    const origDetail = detailMock.getMockImplementation();
    setActivePinia(createPinia());
    routeQuery.tab = 'memory';
    listSessions.mockReset().mockResolvedValue({ data: { data: { items: [] } } });
    listPaths.mockReset().mockResolvedValue({
      data: { data: { paths: [{ id: 'lp1', title: '心理学路径', status: 'active', updatedAt: new Date().toISOString() }] } },
    });
    getMemoryTraces.mockReset().mockResolvedValue([trace('变量'), trace('递归'), trace('闭包')]);
    const knowledgeMemory = {
      currentPath: {
        learningPathId: 'lp1',
        pathTitle: '心理学路径',
        progress: { totalTasks: 20, completedTasks: 10, totalMilestones: 5, completedMilestones: 2 },
        conceptStates: [],
      },
      globalBackground: {
        conceptLedger: [
          { label: '变量', sourcePaths: ['lp1'], masteryScore: 0.9 },
          { label: '递归', sourcePaths: ['lp1', 'lp2'], masteryScore: 0.6 },
          { label: '闭包', sourcePaths: ['lp2'], masteryScore: 0.3 },
        ],
      },
    };
    detailMock.mockResolvedValue({
      userName: '测试学习者',
      knowledgeMemory,
      model: { name: '测试学习者', knowledgeMemory },
    } as never);
    try {
      const w = await mountLd([]);
      await flushPromises();
      const rows = w.findAll('#ld-panel-memory tbody tr');
      expect(rows.length).toBe(2);
      expect(rows.map((r) => r.text()).join(' ')).not.toContain('闭包');
      expect(w.find('#ld-panel-memory .mk-card__meta').text()).toContain('当前路径');
      expect(w.find('#ld-panel-memory .mk-card__meta').attributes('title')).toContain('仅统计该路径记忆');
      w.unmount();
    } finally {
      if (origDetail) detailMock.mockImplementation(origDetail);
      routeQuery.tab = 'sessions';
    }
  });
});

/* 2026-11-11 学习者详情评审剩余三项：
   1) 教学会话行点击改为只读预览抽屉，头部「展开全屏监控」才进原课堂页；
   2) 概览「当前进度」增加学习路径卡片组，点卡即切页级路径范围；
   3) 证据页概念信号由文字墙改 pill，点档位/概念筛选概念证据密度。 */
describe('LearnerDetail 教学会话：只读预览抽屉', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    routeQuery.tab = 'sessions';
    listSessions.mockReset().mockResolvedValue({ data: { data: { items: [sessionRow('s1', 1)] } } });
    getMemoryTraces.mockReset().mockResolvedValue([]);
    listPaths.mockReset().mockResolvedValue({ data: { data: { paths: [] } } });
    vi.mocked(openSubPage).mockClear();
  });

  it('行点击打开抽屉而不整页跳转；「展开全屏监控」才调用 openSessionCockpit', async () => {
    const w = await mountLd([sessionRow('s1', 1)]);
    const row = w.find('tbody .ld-pane-row');
    expect(row.exists()).toBe(true);
    await row.trigger('click');
    await flushPromises();
    // 抽屉已开，但尚未发生整页跳转
    expect(w.find('.ld-sess-drawer').exists()).toBe(true);
    expect(openSubPage).not.toHaveBeenCalled();

    const expand = w.findAll('.ld-sess-drawer__actions button').find((b) => b.text() === '展开全屏监控');
    expect(expand, '抽屉头部应有「展开全屏监控」').toBeTruthy();
    await expand!.trigger('click');
    expect(openSubPage).toHaveBeenCalledWith(
      'session-real',
      's1',
      expect.objectContaining({ from: expect.objectContaining({ id: 'u1' }) })
    );
    // 展开后抽屉关闭，回到页内
    expect(w.find('.ld-sess-drawer').exists()).toBe(false);
    w.unmount();
  });

  it('主题按钮同样打开抽屉（行内入口与整行一致）', async () => {
    const w = await mountLd([sessionRow('s1', 1)]);
    await w.find('.ld-topic-btn').trigger('click');
    await flushPromises();
    expect(w.find('.ld-sess-drawer').exists()).toBe(true);
    expect(openSubPage).not.toHaveBeenCalled();
    w.unmount();
  });
});

describe('LearnerDetail 概览：学习路径卡片组', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    routeQuery.tab = 'overview';
    listSessions.mockReset().mockResolvedValue({ data: { data: { items: [] } } });
    getMemoryTraces.mockReset().mockResolvedValue([]);
    listPaths.mockReset().mockResolvedValue({
      data: {
        data: {
          paths: [
            {
              id: 'lp1', title: '测试路径', status: 'active', updatedAt: '2026-10-14T00:00:00Z',
              totalMilestones: 3, completedMilestones: 1, totalTasks: 10, completedTasks: 4,
              lastActivityAt: '2026-10-14T00:00:00Z',
            },
            {
              id: 'lp2', title: '另一条路径', status: 'archived', updatedAt: '2026-10-01T00:00:00Z',
              totalMilestones: 5, completedMilestones: 5, totalTasks: 20, completedTasks: 20,
              lastActivityAt: '2026-10-01T00:00:00Z',
            },
          ],
        },
      },
    });
  });
  afterEach(() => {
    routeQuery.tab = 'sessions';
  });

  it('列出名下每条路径的里程碑/任务/百分比，最近路径带浅灰「最近活跃」标识', async () => {
    const w = await mountLd([]);
    const cards = w.findAll('.ld-pathcard');
    expect(cards.length).toBe(2);
    const first = cards[0].text();
    expect(first).toContain('测试路径');
    // 2026-12-05：正在查看的那条不再复读里程碑/任务/百分比（卡片顶部进度条与卡头已承载），
    // 标题也独占整行——「最近活跃」降到枚举行，标题不再被挤成孤字折行
    expect(first).not.toContain('里程碑 1/3');
    expect(first).not.toContain('完成 40%');
    expect(first).toContain('学习中');
    expect(first).toContain('最近活跃');
    // 实心蓝高亮只留给正在查看的路径；「最近活跃」不再是蓝框/蓝底
    expect(cards[0].classes()).toContain('ld-pathcard--selected')
    expect(cards[0].find('.ld-pathcard__recent').exists()).toBe(true)
    expect(cards[0].find('.ld-pathcard__badges .ld-pathcard__recent').exists()).toBe(true)
    const second = cards[1].text();
    expect(second).toContain('另一条路径');
    expect(second).toContain('里程碑 5/5');
    expect(second).toContain('任务 20/20');
    expect(second).toContain('完成 100%');
    expect(second).toContain('已下线');
    expect(second).not.toContain('最近活跃');
    w.unmount();
  });

  it('点任意卡片即切页级路径范围（走既有 watch 重读，不另造数据流）', async () => {
    const w = await mountLd([]);
    await w.findAll('.ld-pathcard')[1].trigger('click');
    await flushPromises();
    expect(listSessions).toHaveBeenLastCalledWith(expect.objectContaining({ pathId: 'lp2' }));
    w.unmount();
  });
});

describe('LearnerDetail 证据页：概念与证据表联动时间线', () => {
  function scopedDetail() {
    const knowledgeMemory = {
      currentPath: {
        learningPathId: 'lp1',
        pathTitle: '心理学路径',
        progress: { totalTasks: 20, completedTasks: 10, totalMilestones: 5, completedMilestones: 2 },
        conceptStates: [],
      },
      globalSignals: { masteredConcepts: ['变量'], strugglingConcepts: ['递归'], fragileConcepts: [] },
      globalBackground: {
        conceptLedger: [
          { label: '变量', sourcePaths: ['lp1'], evidenceCount: 3, masteryScore: 0.9 },
          { label: '递归', sourcePaths: ['lp1'], evidenceCount: 1, masteryScore: 0.6 },
          { label: '闭包', sourcePaths: ['lp2'], evidenceCount: 2, masteryScore: 0.3 },
        ],
      },
    };
    return { userName: '测试学习者', knowledgeMemory, model: { name: '测试学习者', knowledgeMemory } };
  }

  beforeEach(() => {
    setActivePinia(createPinia());
    routeQuery.tab = 'evidence';
    listSessions.mockReset().mockResolvedValue({ data: { data: { items: [] } } });
    getMemoryTraces.mockReset().mockResolvedValue([]);
    getLearnerEvidence.mockReset();
    listPaths.mockReset().mockResolvedValue({
      data: { data: { paths: [{ id: 'lp1', title: '心理学路径', status: 'active', updatedAt: new Date().toISOString() }] } },
    });
  });
  afterEach(() => {
    routeQuery.tab = 'sessions';
  });

  it('三组诊断收进单列 Tab：默认反复出现，切换查看被驳 / 可复用基础', async () => {
    const detailMock = vi.mocked(liveGetLearnerDetail);
    const origDetail = detailMock.getMockImplementation();
    const knowledgeMemory = {
      currentPath: {
        learningPathId: 'lp1',
        pathTitle: '心理学路径',
        progress: { totalTasks: 20, completedTasks: 10, totalMilestones: 5, completedMilestones: 2 },
        conceptStates: [],
        // 新快照由后端按 pathId 收窄；这里给 scopedBackground，避免自由文本被概念台账标签再次过滤
        scopedBackground: {
          recurringConfusions: [{ label: '递归', count: 3, pattern: '边界条件未收敛' }],
          blockedFoundations: ['循环不变量'],
          reusableFoundations: ['变量'],
        },
      },
      globalSignals: { masteredConcepts: ['变量'], strugglingConcepts: ['递归'], fragileConcepts: [] },
      globalBackground: {
        conceptLedger: [
          { label: '变量', sourcePaths: ['lp1'], evidenceCount: 3, masteryScore: 0.9 },
          { label: '递归', sourcePaths: ['lp1'], evidenceCount: 1, masteryScore: 0.6 },
        ],
      },
    };
    detailMock.mockResolvedValue({ userName: '测试学习者', knowledgeMemory, model: { name: '测试学习者', knowledgeMemory } } as never);
    getLearnerEvidence.mockResolvedValue({ items: [], domain: [], loadCurve: [] });
    try {
      const w = await mountLd([]);
      const tabs = w.findAll('.ld-sig-tabs [role="tab"]');
      expect(tabs.map((t) => t.text())).toEqual(['反复出现 (1)', '被驳基础 (1)', '可复用基础 (1)']);
      expect(tabs[0].attributes('aria-selected')).toBe('true');
      expect(w.find('.ld-sig-list').text()).toContain('边界条件未收敛');

      await tabs[1].trigger('click');
      await flushPromises();
      expect(w.find('.ld-sig-list').text()).toContain('循环不变量');
      expect(w.findAll('.ld-sig-tabs [role="tab"]')[1].attributes('aria-selected')).toBe('true');

      await w.findAll('.ld-sig-tabs [role="tab"]')[2].trigger('click');
      await flushPromises();
      expect(w.find('.ld-sig-list').text()).toContain('变量');
      w.unmount();
    } finally {
      if (origDetail) detailMock.mockImplementation(origDetail);
    }
  });

  it('概念表按风险排序：记忆薄弱在首行，最近证据 / 状态 / 掌握度 / 证据同表', async () => {
    const detailMock = vi.mocked(liveGetLearnerDetail);
    const origDetail = detailMock.getMockImplementation();
    detailMock.mockResolvedValue(scopedDetail() as never);
    getLearnerEvidence.mockResolvedValue({ items: [], domain: [], loadCurve: [] });
    try {
      const w = await mountLd([]);
      const rows = w.findAll('.ld-ce__table tbody tr');
      expect(rows.length).toBe(2);
      // 进行中（递归）排已掌握（变量）之前，闭包属于另一条路径不出现
      expect(rows.map((r) => r.find('strong').text())).toEqual(['递归', '变量']);
      // 2026-12-06：概念名与状态列之间补「最近证据」（台账 lastSeenAt；夹具无该字段时为 —）
      expect(rows[0].findAll('td').map((td) => td.text())).toEqual(['递归', '—', '进行中', '60%', '1 条 →']);
      expect(w.find('.ld-ce__table thead').text()).toContain('最近证据');
      expect(w.find('.ld-ce__table thead').text()).toContain('掌握度');
      expect(w.find('.ld-ce__table thead').text()).toContain('证据');
      w.unmount();
    } finally {
      if (origDetail) detailMock.mockImplementation(origDetail);
    }
  });

  it('点概念行证据条数筛时间线，清除后恢复全部事件', async () => {
    const detailMock = vi.mocked(liveGetLearnerDetail);
    const origDetail = detailMock.getMockImplementation();
    detailMock.mockResolvedValue(scopedDetail() as never);
    getLearnerEvidence.mockResolvedValue({
      items: [
        { type: 'task-completed', detail: '变量练习', signal: 'mastery', score: 0.8, happenedAt: '2026-10-01T08:00:00Z', conceptKeys: ['变量'] },
        { type: 'task-completed', detail: '递归练习', signal: 'mastery', score: 0.7, happenedAt: '2026-10-02T08:00:00Z', conceptKeys: ['递归'] },
      ],
      domain: [],
      loadCurve: [],
    });
    try {
      const w = await mountLd([]);
      expect(w.findAll('#ld-panel-evidence .ld-evidence .ld-ev').length).toBe(2);
      const variableRow = w.findAll('.ld-ce__table tbody tr').find((r) => r.text().includes('变量'))!;
      await variableRow.find('.ld-ce__ev').trigger('click');
      await flushPromises();

      // 时间线只留与「变量」相关的 1 条，结论行给出 1 / 2
      expect(w.findAll('#ld-panel-evidence .ld-evidence .ld-ev').length).toBe(1);
      expect(w.find('#ld-panel-evidence .mk-section__conclusion').text()).toContain('关联 1 / 2 条');

      await w.find('.ld-ev-tools .mk-link').trigger('click');
      await flushPromises();
      expect(w.findAll('#ld-panel-evidence .ld-evidence .ld-ev').length).toBe(2);
      w.unmount();
    } finally {
      if (origDetail) detailMock.mockImplementation(origDetail);
    }
  });

  it('概念筛选无可关联事件时给出清除入口，不留下空白黑洞', async () => {
    const detailMock = vi.mocked(liveGetLearnerDetail);
    const origDetail = detailMock.getMockImplementation();
    detailMock.mockResolvedValue(scopedDetail() as never);
    getLearnerEvidence.mockResolvedValue({
      items: [
        { type: 'task-completed', detail: '其他事件', signal: 'mastery', score: 0.8, happenedAt: '2026-10-01T08:00:00Z', conceptKeys: ['概念甲'] },
      ],
      domain: [],
      loadCurve: [],
    });
    try {
      const w = await mountLd([]);
      const variableRow = w.findAll('.ld-ce__table tbody tr').find((r) => r.text().includes('变量'))!;
      await variableRow.find('.ld-ce__ev').trigger('click');
      await flushPromises();
      expect(w.find('.ld-ev-filterempty').text()).toContain('没有与「变量」关联的证据');
      await w.find('.ld-ev-filterempty button').trigger('click');
      await flushPromises();
      expect(w.findAll('#ld-panel-evidence .ld-evidence .ld-ev').length).toBe(1);
      w.unmount();
    } finally {
      if (origDetail) detailMock.mockImplementation(origDetail);
    }
  });
});

describe('LearnerDetail 详情主重试：同时重拉详情与路径清单（state-matrix P2-1）', () => {
  let prevLearners: typeof liveLearners.value;
  beforeEach(() => {
    prevLearners = liveLearners.value;
    liveLearners.value = [];
    routeQuery.tab = 'overview';
  });
  afterEach(() => {
    liveLearners.value = prevLearners;
    routeQuery.tab = 'sessions';
  });

  it('详情失败 + 路径清单失败：点顶部主重试一次，两部分一起恢复', async () => {
    const detailMock = vi.mocked(liveGetLearnerDetail);
    const origDetail = detailMock.getMockImplementation();
    detailMock.mockReset();
    detailMock.mockRejectedValueOnce(new Error('service down'));
    detailMock.mockResolvedValue({
      model: {
        name: '测试学习者',
        knowledgeMemory: {
          currentPath: {
            learningPathId: 'lp1', pathTitle: '测试路径',
            progress: { totalTasks: 10, completedTasks: 3, totalMilestones: 3, completedMilestones: 1 },
            conceptStates: [],
          },
          globalSignals: {},
        },
      },
    } as never);
    listPaths.mockReset();
    listPaths.mockRejectedValueOnce(new Error('service down'));
    listPaths.mockResolvedValue({ data: { data: { paths: [{ id: 'lp1', title: '恢复路径', status: 'active' }] } } });
    try {
      const w = await mountLd([]);
      await flushPromises();
      expect(w.find('.mk-empty--error').exists()).toBe(true);
      expect(w.text()).toContain('详情加载失败');
      expect(listPaths).toHaveBeenCalledTimes(1);
      await w.find('.mk-empty__action').trigger('click');
      await flushPromises();
      await nextTick();
      await flushPromises();
      expect(w.find('.mk-empty--error').exists()).toBe(false);
      expect(w.find('.ld-scope__error').exists()).toBe(false);
      expect(w.text()).not.toContain('路径清单读取失败');
      expect(listPaths.mock.calls.length).toBeGreaterThanOrEqual(2);
      expect(detailMock.mock.calls.length).toBeGreaterThanOrEqual(2);
      w.unmount();
    } finally {
      if (origDetail) detailMock.mockImplementation(origDetail);
      listPaths.mockReset();
      listPaths.mockResolvedValue({ data: { data: { paths: [] } } });
    }
  });
});
