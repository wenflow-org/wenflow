/**
 * 人员轴「人类可读性」修复回归（2026-10-02 评审 P1#14/15/16/17 + P2）：
 * - LearnerCenter isRisk 拆档：需关注=趋势降 ∨ 疲劳高 ∨ 有风险摘要；疲劳=中 单列「观察」
 * - LearnerCenter KPI 学习者=「已加载 N」（live.ts 未透出后端 total 前的诚实口径）
 * - LearnerCenter 风险摘要带量级 + 平均置信度卡面只留读数
 * 2026-10-26：KPI 即筛选入口（卡头 pill 行撤除）；干预弹窗出口收口（删「查看执行日志」，
 * 「查看学习详情」与行内「详情」同落证据页签）；发送成功给可核对落点。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import LearnerCenter from '../LearnerCenter.vue';
import { chooseFilter, filterOptions, filterValue } from './filter-controls';
import { liveLearners } from '../live';
import { subPage } from '../store';

const { apiObject, getUserDetail, listSessions } = vi.hoisted(() => {
  const apiObject = (): Record<string, unknown> =>
    new Proxy({} as Record<string, unknown>, {
      get: (_t, prop) => {
        if (typeof prop !== 'string' || prop === 'then') return undefined;
        return vi.fn(async () => ({ data: {} }));
      }
    });
  // 详情接口：带 _count（会话总数 40）与 XP/层级（等级词汇断言用）；
  // deletedAt 是「账号已软删」的唯一信号，默认 null。显式标注 string|null——
  // 写成字面量 null 会把 mock 的载荷类型锁死，已删除态用例就覆写不进时间戳
  const getUserDetail = vi.fn<() => Promise<{
    data: { data: { deletedAt: string | null; user: Record<string, unknown> } }
  }>>(async () => {
    const deletedAt: string | null = null
    return {
      data: {
        data: {
          deletedAt,
          user: {
            name: '测试用户',
            email: 't@x.com',
            createdAt: '2026-08-01T00:00:00Z',
            xp: 120,
            currentLevel: 'intermediate',
            _count: { teaching_sessions: 40, learning_paths: 3 }
          }
        }
      }
    }
  })
  // 会话列表：limit=5 窗口返回 5 条（角标应为「最近 5 / 共 40」而非裸 5）
  const listSessions = vi.fn(async () => ({
    data: {
      data: {
        items: Array.from({ length: 5 }, (_, i) => ({
          id: `s-${i + 1}`,
          topic: `会话 ${i + 1}`,
          subject: 'concept-teaching',
          status: 'completed',
          startTime: '2026-09-30T10:00:00Z',
          messageCount: 4,
          duration: 60
        }))
      }
    }
  }));
  return { apiObject, getUserDetail, listSessions };
});

vi.mock('@/api/adminApi', () => ({
  adminAuthApi: { getMe: vi.fn(async () => ({ data: { data: { id: '' } } })) },
  adminUsersApi: apiObject(),
  adminTeachingSessionsApi: { list: listSessions },
  adminGoalConversationsApi: apiObject(),
  adminNotificationsApi: apiObject(),
  adminLearnerModelsApi: apiObject(),
  adminMemoryReviewApi: apiObject(),
  adminMemoryTracesApi: apiObject(),
  getUserIncludingDeleted: getUserDetail,
  getDeletedUsers: vi.fn(async () => ({ data: { data: { users: [] } } })),
  restoreUser: vi.fn(async () => ({ data: {} }))
}));

async function settle() {
  await flushPromises();
  await nextTick();
  await flushPromises();
}

function learner(p: Partial<typeof liveLearners.value[number]>) {
  return {
    userId: 'x', name: '匿名', email: '', pathTitle: null, currentTask: null, currentMilestone: null,
    trend: 'flat' as const, fatigue: '低', confidence: 0.8, generatedAt: '2026-10-01T08:00:00Z',
    struggling: [] as string[], fragile: [] as string[], ...p
  };
}

describe('LearnerCenter 告警拆档与口径（P1#16/17 + P2）', () => {
  beforeEach(() => {
    // 甲：疲劳中（常态档）→ 只进「观察」；乙：趋势降 → 需关注；丙：疲劳高 → 需关注；
    // 丁：两个概念挣扎（有风险摘要）→ 需关注；风险摘要要带量级
    liveLearners.value = [
      learner({ userId: 'jia', name: '甲', currentTask: '任务A', fatigue: '中', confidence: 0.6 }),
      learner({ userId: 'yi', name: '乙', currentTask: '任务B', trend: 'down', confidence: 0.5 }),
      learner({ userId: 'bing', name: '丙', currentTask: '任务C', fatigue: '高', confidence: 0.4 }),
      learner({ userId: 'ding', name: '丁', currentTask: '任务D', confidence: 0.3, struggling: ['X', 'Y'] })
    ];
    subPage.value = null;
  });

  it('行点击落在「证据」页签；操作列以「详情」开头，并保留「发提醒」+ ⋯', async () => {
    const w = mount(LearnerCenter);
    await settle();
    const row = w.find('tbody tr');
    await row.trigger('click');
    expect(subPage.value).toMatchObject({ view: 'learner', tab: 'evidence' });
    expect(subPage.value?.id).toBeTruthy();
    // 五张学习列表统一显式「详情」入口（行点击仍直达证据页签）；
    // 2026-12-05：提醒动作收进 ⋯，行内可见动作只剩「详情」
    const labels = row.findAll('.mk-actions button').map((b) => b.text());
    expect(labels[0]).toBe('详情');
    expect(labels).not.toContain('干预');
    expect(labels).not.toContain('发提醒');
    await row.find('.mk-actions .mk-menu__btn').trigger('click');
    await nextTick();
    const remind = row.findAll('.mk-menu__pop .mk-menu__item').find((b) => b.text() === '发提醒')!;
    expect(remind.exists()).toBe(true);
    expect(remind.attributes('title')).toContain('填写提醒内容');
    w.unmount();
  });

  /* 2026-10-26：干预弹窗原先两个出口都到不了这个人——「查看执行日志」落全站日志首页
     （执行日志没有学习者维度），「查看学习详情」落概览（找不到弹窗里那条风险摘要）。
     现在只留一个，且与行点击同落证据页签。2026-10-27 入口改名「发提醒」：动作就是站内信。 */
  it('站内提醒弹窗：删「查看执行日志」；「查看学习详情」与行点击同落证据页签', async () => {
    const w = mount(LearnerCenter);
    await settle();
    const riskRow = w.findAll('tbody tr').find((r) => r.text().includes('乙'))!;
    await riskRow.find('.mk-actions .mk-menu__btn').trigger('click');
    await nextTick();
    const intervene = riskRow.findAll('.mk-menu__pop .mk-menu__item').find((b) => b.text() === '发提醒')!;
    await intervene.trigger('click');
    await settle();
    const modal = document.body.querySelector('.mk-modal')!;
    expect(modal.textContent).toContain('站内提醒 · 乙');
    const labels = Array.from(modal.querySelectorAll('button')).map((b) => b.textContent?.trim());
    expect(labels).toContain('查看学习详情');
    expect(labels).not.toContain('查看执行日志');
    // 弹窗底部那句解释也撤了
    expect(modal.textContent).not.toContain('站内通知中');

    const detailBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>('.mk-modal button'))
      .find((b) => b.textContent?.trim() === '查看学习详情')!;
    detailBtn.click();
    await settle();
    expect(subPage.value).toMatchObject({ view: 'learner', id: 'yi', tab: 'evidence' });
    w.unmount();
    document.body.innerHTML = '';
  });

  /* 发送成功不再只有一闪而过的 toast：页内留结果条，带「查看通知」按该学习者筛 */
  it('发送提醒成功 → 页内结果条 + 「查看通知」指向 ops-hub?tab=inapp&userId=', async () => {
    const w = mount(LearnerCenter);
    await settle();
    const riskRow = w.findAll('tbody tr').find((r) => r.text().includes('乙'))!;
    await riskRow.find('.mk-actions .mk-menu__btn').trigger('click');
    await nextTick();
    await riskRow.findAll('.mk-menu__pop .mk-menu__item').find((b) => b.text() === '发提醒')!.trigger('click');
    await settle();
    const modal = document.body.querySelector<HTMLElement>('.mk-modal')!;
    // 标题已预填，直接发送
    const send = Array.from(modal.querySelectorAll<HTMLButtonElement>('button')).find((b) => b.textContent?.trim() === '发送提醒')!;
    send.click();
    await settle();
    const bar = w.find('.mk-alert--row');
    expect(bar.classes()).toContain('mk-alert--ok');
    expect(bar.text()).toContain('提醒已发送给「乙」');
    expect(bar.findAll('button').some((b) => b.text() === '查看通知')).toBe(true);
    w.unmount();
    document.body.innerHTML = '';
  });

  /* 未开始的学习者走「发邀请」支线（2026-12-12 走查）：发送成功后结果条仍写
     「提醒已发送」——动作名和弹窗标题（学习邀请）对不上，用户会以为发错了东西。 */
  it('邀请分支成功 → 结果条写「邀请已发送」', async () => {
    liveLearners.value = [learner({ userId: 'wu', name: '戊' })];
    subPage.value = null;
    const w = mount(LearnerCenter);
    await settle();
    const row = w.find('tbody tr');
    await row.find('.mk-actions .mk-menu__btn').trigger('click');
    await nextTick();
    const invite = row.findAll('.mk-menu__pop .mk-menu__item').find((b) => b.text() === '发邀请')!;
    expect(invite.exists()).toBe(true);
    await invite.trigger('click');
    await settle();
    const modal = document.body.querySelector<HTMLElement>('.mk-modal')!;
    expect(modal.textContent).toContain('学习邀请 · 戊');
    const send = Array.from(modal.querySelectorAll<HTMLButtonElement>('button'))
      .find((b) => b.textContent?.trim() === '发送邀请')!;
    send.click();
    await settle();
    const bar = w.find('.mk-alert--row');
    expect(bar.classes()).toContain('mk-alert--ok');
    expect(bar.text()).toContain('邀请已发送给「戊」');
    expect(bar.text()).not.toContain('提醒已发送');
    w.unmount();
    document.body.innerHTML = '';
  });

  it('需关注收窄（不含疲劳=中）；卡头胶囊与 KPI 卡共用同一个筛选状态', async () => {
    const w = mount(LearnerCenter);
    await settle();
    /* 2026-10-26 二次走查：卡头恢复胶囊组（全站列表页的筛选正式入口），KPI 卡保留可点作快捷入口，
       两者共用 `pill` 一个状态——不会出现两套各走各的筛选 */
    const opts = filterOptions(w as never, '风险').map((t) => t.replace(/（\d+）$/, ''));
    expect(opts.slice(0, 4)).toEqual(['全部', '需关注', '观察', '低置信']);
    const kpi = (label: string) =>
      w.findAll('.mk-kpi').find((c) => c.find('.mk-kpi__label').text().trim() === label)!;
    expect(kpi('观察').find('.mk-kpi__num').text()).toBe('1'); // 甲（疲劳中）
    expect(kpi('需关注').find('.mk-kpi__num').text()).toBe('3'); // 乙（趋势降）/ 丙（疲劳高）/ 丁（风险摘要）；甲不再计入
    expect(kpi('需关注').classes()).toContain('mk-kpi--clickable');

    // 点「观察」卡 → 只剩甲；卡头同名胶囊同步高亮（同一状态）
    await kpi('观察').trigger('click');
    await nextTick();
    const rows = w.findAll('tbody tr').map((r) => r.text());
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain('甲');
    expect(kpi('观察').classes()).toContain('lc-kpi--on');
    expect(filterValue(w as never, '风险')).toBe('watch');
    // 再选下拉的「全部」→ 取消筛选
    await chooseFilter(w as never, '风险', '全部');
    await nextTick();
    expect(w.findAll('tbody tr')).toHaveLength(4);
    w.unmount();
  });

  it('KPI「学习者」显「已加载 N」；卡面不再挂口径副行（2026-10-21）', async () => {
    const w = mount(LearnerCenter);
    await settle();
    const kpi = (label: string) => {
      const card = w.findAll('.mk-kpi').find((c) => c.find('.mk-kpi__label').text().trim() === label);
      expect(card, `缺少 KPI：${label}`).toBeTruthy();
      return card!.text();
    };
    expect(kpi('学习者')).toContain('已加载 4');
    // P2（2026-10-04 全站评审）：「快照单次最多加载 50 条」不再进 hint（单源=本页状态条，拆页后住学习状态页头）
    // 2026-10-21 用户「除了 kpi 面板，其他地方也有这种文案」：视角复述撤出副行（右上角开关自明），
    // 只留会改变读数含义的范围说明
    expect(kpi('学习者')).not.toContain('仅真实用户');
    // 2026-10-21 用户「不要了」：KPI 卡面只留 label + 读数，范围说明只在 title
    expect(kpi('学习者')).not.toContain('含未开始学习的账号');
    expect(kpi('学习者')).not.toContain('50 条');

    // 数据层接线后：liveLearnersTotal 有值且 ≠ 窗口数 → 显「N · 已载 M」
    const { liveLearnersTotal } = await import('../live');
    (liveLearnersTotal as unknown as { value: number | null }).value = 137;
    await nextTick();
    expect(kpi('学习者')).toContain('137 · 已加载 4');
    expect(kpi('需关注')).not.toContain('疲劳高'); // 构成说明只在 title
    w.unmount();
  });

  it('数据更新列读学习证据时间，不读快照重算时间（批重建曾把全表刷成同一分钟）', async () => {
    // 2026-10-23 用户「怎么都是 37 分钟呢」：generatedAt 是列表请求整批重建的快照时间，
    // 用它当列会让所有学习者同屏同值；列读 dataUpdatedAt（freshness.basedOn 最新一条）
    const twoDaysAgo = new Date(Date.now() - 2 * 86400000).toISOString();
    const tenDaysAgo = new Date(Date.now() - 10 * 86400000).toISOString();
    const sameBatchBuild = '2026-10-23T02:12:27.000Z';
    liveLearners.value = [
      learner({ userId: 'a', name: '甲', currentTask: '任务A', generatedAt: sameBatchBuild, dataUpdatedAt: twoDaysAgo }),
      learner({ userId: 'b', name: '乙', currentTask: '任务B', generatedAt: sameBatchBuild, dataUpdatedAt: tenDaysAgo }),
      learner({ userId: 'c', name: '丙', currentTask: '', generatedAt: sameBatchBuild, dataUpdatedAt: null }),
    ];
    const w = mount(LearnerCenter);
    await settle();
    const heads = w.findAll('th').map((t) => t.text());
    expect(heads).toContain('数据更新');
    expect(heads).not.toContain('档案更新');
    // 甲 2 天、乙 10 天，各不相同；丙无学习数据 → 「—」，不拿重建时间冒充
    const cellsText = w.findAll('tbody tr').map((r) => r.findAll('td').at(-2)!.text())
    expect(cellsText[0]).toContain('2 天前')
    expect(cellsText[1]).toContain('10 天前')
    expect(cellsText[2]).toBe('—')
    const tip = w.findAll('tbody tr').at(0)!.findAll('td').at(-2)!.find('.lc-fresh').attributes('title') || ''
    expect(tip).toContain('数据截至')
    expect(tip).toContain('档案重算')
    w.unmount()
    liveLearners.value = []
  });

  it('风险摘要带量级「X 等 2 个概念掌握薄弱」；平均置信度卡面只有读数', async () => {
    // 审核 #12：风险摘要列不再默认隐藏（默认集变更同时升键 v2→v3）；本用例播种「全列显示」
    // 的列偏好，仍锁行内量级文案的渲染契约
    localStorage.setItem('wf_learner_hidden_cols_v3', JSON.stringify([]));
    const w = mount(LearnerCenter);
    await settle();
    const dingRow = w.findAll('tbody tr').find((r) => r.text().includes('丁'));
    expect(dingRow!.text()).toContain('「X」等 2 个概念掌握薄弱');
    /* 2026-11-01：KPI 卡内不放说明文字，口径改挂卡根 title（悬停可见、读屏可读） */
    const avg = w.findAll('.mk-kpi').find((c) => c.text().includes('平均置信度'));
    expect(avg!.find('.mk-kpi__hint').exists()).toBe(false);
    expect(avg!.attributes('title')).toContain('置信度')
    w.unmount();
    localStorage.removeItem('wf_learner_hidden_cols_v3');
    liveLearners.value = [];
  });

  it('列序与其他列表一致：身份 → 进度 → 状态信号 → 数值 → 时间 → 操作', async () => {
    localStorage.setItem('wf_learner_hidden_cols_v3', JSON.stringify([]));
    const w = mount(LearnerCenter);
    await settle();
    expect(w.findAll('.lc-table thead th').map((th) => th.text().trim())).toEqual([
      '学习者',
      '当前学习内容',
      '趋势',
      '疲劳',
      '风险摘要',
      '置信度',
      '数据更新',
      '操作'
    ]);
    w.unmount();
    localStorage.removeItem('wf_learner_hidden_cols_v3');
  });

  it('低置信 KPI 与均值同口径（无任务快照不计）；基数差异由 KPI 披露（分布带已于 2026-10-17 退役）', async () => {
    // 四人都有任务 + 戊无任务且低置信（0.2）：旧口径会把戊算进低置信 → 与紧邻的分布对不上
    liveLearners.value = [
      learner({ userId: 'jia', name: '甲', currentTask: '任务A', confidence: 0.6 }),
      learner({ userId: 'yi', name: '乙', currentTask: '任务B', confidence: 0.5 }),
      learner({ userId: 'bing', name: '丙', currentTask: '任务C', confidence: 0.4 }),
      learner({ userId: 'ding', name: '丁', currentTask: '任务D', confidence: 0.3 }),
      learner({ userId: 'wu', name: '戊', currentTask: null, confidence: 0.2 })
    ];
    const w = mount(LearnerCenter);
    await settle();
    const kpiCard = (label: string) => {
      const card = w.findAll('.mk-kpi').find((c) => c.find('.mk-kpi__label').text().trim() === label);
      expect(card, `缺少 KPI：${label}`).toBeTruthy();
      return card!;
    };
    expect(kpiCard('低置信学习者').find('.mk-kpi__num').text()).toBe('2'); // 丙/丁；无任务的戊不计（旧口径=3）
    // 2026-11-01：口径改挂卡根 title（悬停可见），卡内仍不放说明行
    expect(kpiCard('低置信学习者').find('.mk-kpi__hint').exists()).toBe(false);
    expect(kpiCard('低置信学习者').attributes('title')).toContain('证据不足')

    // 分布带已退役：无任务行不计的口径由「低置信学习者」卡与列表过滤共同承载
    expect(w.find('.mk-distband').exists()).toBe(false);

    // 点「低置信学习者」卡 → 与 KPI 同口径：戊不出现，行数=KPI 读数（否则计数/过滤再打架）
    await kpiCard('低置信学习者').trigger('click');
    await nextTick();
    const rowsText = w.findAll('tbody tr').map((r) => r.text());
    expect(rowsText).toHaveLength(2);
    expect(rowsText.some((t) => t.includes('戊'))).toBe(false);
    w.unmount();
    liveLearners.value = [];
  });
});

/* 2026-11-02 P1-7：「当前进度」格原先 max-height:44px + overflow:hidden，只够两行主任务；
   路径副行与「共 N 条路径」角标（第三行）被整段裁掉，多路径学员在列表里又只剩一条路径。
   裁切是布局级的，jsdom 量不到像素高度，这里锁两件事：角标与路径同一副行、整格不再限高。 */
describe('LearnerCenter 当前进度格：路径与路径数角标不被裁（P1-7）', () => {
  beforeEach(() => {
    liveLearners.value = [
      learner({ userId: 'duo', name: '多路径', currentTask: '整理周报', pathTitle: '运营周报自动合并清洗出表', activePathCount: 2 }),
      learner({ userId: 'one', name: '单路径', currentTask: '函数练习', pathTitle: 'Python 入门', activePathCount: 1 })
    ];
    subPage.value = null;
  });

  function progressCell(w: ReturnType<typeof mount>, name: string) {
    const row = w.findAll('tbody tr').find((r) => r.text().includes(name))!;
    return row.find('.lc-task');
  }

  it('路径与「共 N 条路径」角标同一副行，整格只有主任务 + 一行副文', async () => {
    const w = mount(LearnerCenter);
    await settle();
    const cell = progressCell(w, '多路径');
    const subline = cell.find('.mk-cell-subline');
    expect(subline.exists(), '副行要包住路径与角标').toBe(true);
    expect(subline.find('.mk-cell-sub').text()).toBe('运营周报自动合并清洗出表');
    expect(subline.find('.mk-badge').text()).toBe('共 2 条路径');
    // 副行只占一格：主任务（第 2 列正文 400，用 span）+ 副行；第三行不存在
    expect(Array.from(cell.element.children).map((el) => el.tagName.toLowerCase())).toEqual(['span', 'span']);
    w.unmount();
  });

  it('单路径学员不标路径数（上一行路径名就是全部）', async () => {
    const w = mount(LearnerCenter);
    await settle();
    const cell = progressCell(w, '单路径');
    expect(cell.find('.mk-cell-sub').text()).toBe('Python 入门');
    expect(cell.find('.mk-badge').exists()).toBe(false);
    w.unmount();
  });


});
