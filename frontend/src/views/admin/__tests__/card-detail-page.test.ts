/**
 * 卡详情二级页（2026-10-06 抽屉退役）：?view=card&id=<profileId> 标准二级页，
 * 全字段可视（概览事实/人设/故事池/随卡资料/标签）；卡=静态身份模板，只提供「创建虚拟学习者」。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';

// 轮询测试用假定时器；失败中断时也要还原，避免影响同文件其余用例
afterEach(() => { vi.useRealTimers(); });

const { openSubPageMock, setSubPageLabelMock } = vi.hoisted(() => ({
  openSubPageMock: vi.fn(),
  setSubPageLabelMock: vi.fn()
}));

vi.mock('../store', async () => {
  const { ref } = await import('vue');
  return {
    subPage: ref({ view: 'card', id: 'p1' }),
    openSubPage: openSubPageMock,
    setSubPageLabel: setSubPageLabelMock,
    closeSubPage: vi.fn(),
  };
});

const { cardsTasksMock, cardsCloneMock, getVirtualsMock, startStoryMock, cardsDeleteMock } = vi.hoisted(() => ({
  cardsTasksMock: vi.fn(),
  cardsCloneMock: vi.fn(),
  cardsDeleteMock: vi.fn(async () => ({ data: { success: true } })),
  /* 后台故事生成（2026-12-01）：POST 只起任务，状态走轮询 */
  startStoryMock: vi.fn(async () => ({ data: { data: { status: 'generating' } } })),
  /* 本卡派生出的实例数：列表接口每行的 profile.derivedFrom.profileId 指向来源卡 */
  getVirtualsMock: vi.fn(async () => ({
    data: {
      data: {
        profiles: [
          { id: 'i1', profile: { derivedFrom: { profileId: 'p1' } } },
          { id: 'i2', profile: { derivedFrom: { profileId: 'p1' } } },
          { id: 'i3', profile: { derivedFrom: { profileId: 'other' } } },
        ],
      },
    },
  })),
}));

vi.mock('@/api/adminApi', () => ({
  adminVirtualLearnersApi: {
    /* 创建面板（CardDeriveDialog）走这两个端点 */
    cardsTasks: cardsTasksMock,
    cardsClone: cardsCloneMock,
    startVirtualLearnerStoryGeneration: startStoryMock,
    getVirtualLearners: getVirtualsMock,
    cardsDelete: cardsDeleteMock,
    cardsDetail: vi.fn(async () => ({
      data: {
        data: {
          profileId: 'p1', userId: 'u1', cardKey: 'w6-math-01', name: '高一学生小陈', goal: '高中数学·函数补差',
          knowledgeLevel: 'beginner', tags: ['数学'], preset: false, sourceKind: 'web',
          sourceRef: 'https://example.com/note', email: 'c1@vl.local', notes: 'E2E 素材', createdAt: '2026-10-05T00:00:00Z',
          personaFacts: [{ label: '可用时间', value: '每天 60 分钟' }],
          nickname: null, nameHint: '高一学生', background: '县城重点高中高一在读，函数基础薄弱',
          stories: [{ title: '函数补差', opening: '我这次月考函数只考了 58 分。', followUps: ['平时函数作业完成情况如何？'], domain: '高中数学·函数', intentType: null, schoolAnchor: null, budget: { dailyMinutes: 60 } }],
          materials: [{ kind: 'book', title: '人教版必修一' }],
        },
      },
    })),
  },
}));

vi.mock('@/utils/toast', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));
vi.mock('../live', async () => {
  const { ref } = await import('vue');
  return { liveRefreshSeq: ref(0), errMsg: (e: unknown) => String(e) };
});
vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }) }));

import CardDetailPage from '../CardDetailPage.vue';
import CardDeriveDialog from '../CardDeriveDialog.vue';

describe('CardDetailPage（卡详情二级页）', () => {
  it('全字段可视：概览事实/人设/故事池（开场白+追问+预算）/资料/标签备注', async () => {
    const w = mount(CardDetailPage);
    await flushPromises();
    const t = w.text();
    expect(t).toContain('高一学生小陈');
    expect(t).toContain('高中数学·函数补差');
    expect(t).toContain('县城重点高中高一在读');
    expect(t).toContain('每天 60 分钟');
    expect(t).toContain('我这次月考函数只考了 58 分');
    expect(t).toContain('平时函数作业完成情况如何');
    expect(t).toContain('人教版必修一');
    expect(t).toContain('c1@vl.local');
    expect(t).toContain('人教版必修一');
    /* 2026-11-07：「资料与备注」整块撤除——notes 在卡库里恒为「Frontier-100 · …（设计情景）」
       这类批次说明，与「概览 · 来源」重复；随卡资料有内容时才单独成卡。 */
    expect(t).not.toContain('资料与备注');
    expect(t).not.toContain('E2E 素材');
    // 面包屑回填：深链/从卡墙进入时 subPage 只有 id，加载出名字后写回（否则面包屑是裸 UUID）
    expect(setSubPageLabelMock).toHaveBeenCalledWith('高一学生小陈');
  });

  /** 2026-10-18 用户走查：卡库侧此前只有卡头勾选框能到创建面板，读作没有流程。
   *  卡详情页是「我想从这张卡造一个」最自然的落点，hero 加主操作。 */
  it('hero 主操作「派生学习者」：就地开派生面板（单卡），不到别的页面', async () => {
    cardsTasksMock.mockResolvedValueOnce({
      data: { data: { groups: [{ profileId: 'p1', name: '高一学生小陈', tasks: [{ id: 'story-1', title: '函数补差', opening: null }] }] } },
    } as never);
    const w = mount(CardDetailPage);
    await flushPromises();

    const act = w.findAll('button').find((b) => b.text().includes('派生学习者'))!;
    expect(act, 'hero 缺创建主操作').toBeTruthy();
    // 卡是静态身份模板：hero 只留创建，不提供运行/记忆视图入口（2026-10-24 用户拍板）
    expect(act.classes()).toContain('mk-btn--primary');
    expect(w.find('.mk-hero__actions').text()).not.toContain('运行与记忆');

    await act.trigger('click');
    await flushPromises();
    expect(cardsTasksMock).toHaveBeenCalledWith(['p1']);
    expect(openSubPageMock).not.toHaveBeenCalled();
    expect(document.body.querySelector('.cdd-task__pick')).toBeTruthy();
    w.unmount();
  });

  it('自建卡暴露 ⋯ 删除入口；已派生时置灰并说明下一步', async () => {
    const w = mount(CardDetailPage);
    await flushPromises();
    await flushPromises();
    const menu = w.find('.cd-more');
    expect(menu.exists()).toBe(true);
    await menu.find('.mk-menu__btn').trigger('click');
    await flushPromises();
    const item = w.find('.cd-more .mk-menu__item');
    expect(item.text()).toBe('删除卡');
    /* getVirtualsMock 给 p1 挂了 2 个实例 → 不可删，理由写进 title */
    expect(item.attributes('disabled')).toBeDefined();
    expect(item.attributes('title')).toContain('已有 2 个派生实例');
    expect(cardsDeleteMock).not.toHaveBeenCalled();
    w.unmount();
  });

  it('卡库是静态模板：页内不出现「运行与记忆」等运行入口', async () => {
    const w = mount(CardDetailPage);
    await flushPromises();
    // 整页（含概览卡头/人设/故事池）都不提供切到运行视图的按钮
    expect(w.text()).not.toContain('运行与记忆');
    expect(w.findAll('button').some((b) => b.text().includes('到虚拟学习者'))).toBe(false);
    expect(openSubPageMock).not.toHaveBeenCalled();
    w.unmount();
  });

  /** 2026-10-26：KPI 只说「已创建 2」，卡墙上任何一张卡都不显示是哪张建的——
   *  实例数落到单卡粒度。2026-12-09：概览卡头那份与 facts 行、「已派生实例」卡头
   *  三处同值，卡头一份已删，口径改由 facts 行单源承载。 */
  it('概览 facts 行给出「已派生 N 个学习者」：按 derivedFrom.profileId 归到本卡', async () => {
    const w = mount(CardDetailPage);
    await flushPromises();
    expect(getVirtualsMock).toHaveBeenCalled();
    const head = w.findAll('.mk-card__head').find((h) => h.text().includes('概览'))!;
    expect(head.text()).not.toContain('已派生');
    expect(w.find('.mk-facts--rows').text()).toContain('已派生 2 个学习者');
    w.unmount();
  });

  it('R18：hash: / preset: 这类内部标识不进徽标行，收进折叠的「技术标识」且指纹只露短串', async () => {
    const HASH = 'hash:f6c06c0a45c595c1572dc3106721f65b0593f16b8';
    const { adminVirtualLearnersApi } = await import('@/api/adminApi');
    vi.mocked(adminVirtualLearnersApi.cardsDetail).mockResolvedValueOnce({
      data: {
        data: {
          profileId: 'p1', userId: 'u1', cardKey: 'k1', name: '高一学生小陈', goal: '函数补差',
          knowledgeLevel: 'beginner', tags: ['preset:kaoyan-retake', 'v4', HASH, '数学'], preset: false, sourceKind: 'web',
          sourceRef: null, email: null, notes: null, createdAt: '2026-10-05T00:00:00Z',
          personaFacts: [], nickname: null, nameHint: null, background: null, stories: [], materials: [],
        },
      },
    } as never);
    const w = mount(CardDetailPage);
    await flushPromises();
    const pills = w.find('.mk-hero__pills');
    expect(pills.text()).not.toContain('hash:');
    expect(pills.text()).not.toContain('preset:');
    // 运营读得懂的标签仍留在徽标行
    expect(pills.findAll('.mk-badge').some((c) => c.text() === '数学')).toBe(true);
    // 核对用的内部标识收进折叠区：64 位指纹只露短串，完整值靠复制按钮
    const tech = w.find('.cd-tech');
    expect(tech.exists()).toBe(true);
    expect(tech.find('summary').text()).toContain('技术标识');
    const identText = w.findAll('.cd-ident').map((i) => i.text()).join(' ');
    expect(identText).toContain('hash:');
    expect(identText).toContain('preset:kaoyan-retake');
    expect(identText).not.toContain(HASH);
    expect(w.find('.cd-tech__copy').exists()).toBe(true);
  });

  it('R10：人设里已有「背景」字段时，不再用同一段原文再铺一遍首段', async () => {
    const { adminVirtualLearnersApi } = await import('@/api/adminApi');
    vi.mocked(adminVirtualLearnersApi.cardsDetail).mockResolvedValueOnce({
      data: {
        data: {
          profileId: 'p1', userId: 'u1', cardKey: 'k1', name: '高一学生小陈', goal: '函数补差',
          knowledgeLevel: 'beginner', tags: [], preset: false, sourceKind: 'web',
          sourceRef: null, email: null, notes: null, createdAt: '2026-10-05T00:00:00Z',
          personaFacts: [{ label: '背景', value: '县城重点高中在读，函数基础薄弱' }],
          nickname: null, nameHint: null, background: '县城重点高中在读，函数基础薄弱', stories: [], materials: [],
        },
      },
    } as never);
    const w = mount(CardDetailPage);
    await flushPromises();
    expect(w.findAll('.cd-bg')).toHaveLength(0);
    // 同一段原文只出现一次（人设表里的「背景」行）
    expect(w.text().split('县城重点高中在读，函数基础薄弱')).toHaveLength(2);
  });

  /* 2026-11-11 困惑测试 #46/#48/#50：档位码要有中文释义；来源标识是批次标签时不做死链接；
     人设背景里的作者/评测元数据不上屏（卡文档暂不重导，展示层整句剔除）。 */
  it('来源标签不绑死链接；档位与等级各有释义；背景里的作者元数据不上屏', async () => {
    const { adminVirtualLearnersApi } = await import('@/api/adminApi');
    vi.mocked(adminVirtualLearnersApi.cardsDetail).mockResolvedValueOnce({
      data: {
        data: {
          profileId: 'p1', userId: 'u1', cardKey: 'frontier-F100', name: '想解决裁员后的情绪沟通', goal: '裁员后的情绪与家庭沟通',
          knowledgeLevel: 'beginner', tags: ['F5B'], preset: false, sourceKind: 'synthetic',
          sourceRef: 'Frontier-100 F100', email: null, notes: null, createdAt: '2026-10-05T00:00:00Z',
          personaFacts: [{ label: '背景', value: '今天上午刚被裁，坐在车里不敢上楼跟老婆说。预期：primary_block_type = emotion_relationship + support_need = emotional' }],
          nickname: null, nameHint: null, background: null, stories: [], materials: [],
        },
      },
    } as never);
    const w = mount(CardDetailPage);
    await flushPromises();
    // #48：批次标签不是 URI，不能产生 href 为字面量的死链接；说明它是什么
    expect(w.find('a[href="Frontier-100 F100"]').exists()).toBe(false);
    expect(w.find('a[href^="http"]').exists()).toBe(false);
    expect(w.text()).toContain('Frontier-100 F100');
    // #46：档位码带中文释义；「零基础」标明是知识水平而非档位（2026-11-22 审计：
    // 与画像/创建侧同字段同四级词表，beginner=零基础 而非旧「入门」）
    const pills = w.find('.mk-hero__pills');
    expect(pills.text()).toContain('F5B · 分诊负样本');
    const level = pills.findAll('.mk-badge').find((b) => b.text() === '零基础')!;
    expect(level.attributes('title')).toContain('知识水平');
    // #50：程序字段整句剔除，人物描述保留
    expect(w.text()).not.toContain('primary_block_type');
    expect(w.text()).toContain('今天上午刚被裁');
    w.unmount();
  });

  it('R17：占位卡号 builtin 不进概览卡头', async () => {    const { adminVirtualLearnersApi } = await import('@/api/adminApi');
    vi.mocked(adminVirtualLearnersApi.cardsDetail).mockResolvedValueOnce({
      data: {
        data: {
          profileId: 'p2', userId: 'u2', cardKey: 'builtin', name: '吴倩', goal: '二战上岸',
          knowledgeLevel: 'beginner', tags: [], preset: true, sourceKind: null,
          sourceRef: null, email: null, notes: null, createdAt: '2026-10-05T00:00:00Z',
          personaFacts: [], nickname: null, nameHint: null, background: null, stories: [], materials: [],
        },
      },
    } as never);
    const w = mount(CardDetailPage);
    await flushPromises();
    const overview = w.findAll('.mk-card').find((c) => c.text().includes('概览'))!;
    expect(overview.text()).not.toContain('builtin');
  });

  it('派生成功后卡详情直接给新实例入口（不必回列表找人），返回落回本卡', async () => {
    const w = mount(CardDetailPage);
    await flushPromises();

    const dialog = w.findComponent(CardDeriveDialog);
    dialog.vm.$emit('created', [
      { profileId: 'new-1', userId: 'u9', name: '吴倩', cardKey: 'w6-math-01', taskCount: 1 }
    ]);
    await flushPromises();

    const bar = w.find('.cd-derived');
    expect(bar.exists()).toBe(true);
    expect(bar.text()).toContain('已派生 1 个学习者');
    expect(bar.text()).toContain('打开「吴倩」画像');

    await bar.find('button').trigger('click');
    expect(openSubPageMock).toHaveBeenCalledWith('virtual', 'new-1', {
      from: { view: 'card', id: 'p1', label: expect.any(String) }
    });
    w.unmount();
  });

  /* ===== 2026-12-01：后台故事生成态（入库秒回后故事异步生成） ===== */
  const detailFixture = (over: Record<string, unknown> = {}) => ({
    profileId: 'p1', userId: 'u1', cardKey: 'w6-math-01', name: '高一学生小陈', goal: '高中数学·函数补差',
    knowledgeLevel: 'beginner', tags: [], preset: false, sourceKind: 'web', sourceRef: null,
    email: null, notes: null, createdAt: '2026-10-05T00:00:00Z',
    personaFacts: [], nickname: null, nameHint: null, background: null,
    stories: [], materials: [], derivedFrom: null, ...over,
  });
  const setDetail = async (over: Record<string, unknown>) => {
    const { adminVirtualLearnersApi } = await import('@/api/adminApi');
    vi.mocked(adminVirtualLearnersApi.cardsDetail).mockResolvedValueOnce({ data: { data: detailFixture(over) } } as never);
  };

  it('idle 且无故事：给「生成首个故事」出口，不再显示「无故事池。」', async () => {
    await setDetail({ stories: [] });
    const w = mount(CardDetailPage);
    await flushPromises();
    expect(w.text()).toContain('还没有故事');
    expect(w.text()).not.toContain('无故事池');
    const btn = w.findAll('button').find((b) => b.text() === '生成首个故事')!;
    expect(btn).toBeTruthy();
    startStoryMock.mockClear();
    await btn.trigger('click');
    await flushPromises();
    expect(startStoryMock).toHaveBeenCalledWith('p1');
    // 起任务后立刻进入生成态（202 秒回），不用等下一次轮询
    expect(w.text()).toContain('故事生成中…');
    w.unmount();
  });

  it('failed：显示失败原因 + 重试入口，点击重试重新起任务', async () => {
    await setDetail({
      stories: [],
      storyGenerationStatus: 'failed',
      storyGenerationError: '模型超时',
    });
    const w = mount(CardDetailPage);
    await flushPromises();
    expect(w.text()).toContain('故事生成失败');
    expect(w.text()).toContain('模型超时');
    startStoryMock.mockClear();
    const retry = w.findAll('button').find((b) => b.text() === '重试生成')!;
    expect(retry).toBeTruthy();
    await retry.trigger('click');
    await flushPromises();
    expect(startStoryMock).toHaveBeenCalledWith('p1');
    expect(w.text()).toContain('故事生成中…');
    w.unmount();
  });

  it('generating：显示生成中骨架并轮询，故事落库后自动出现并停表', async () => {
    vi.useFakeTimers();
    const { adminVirtualLearnersApi } = await import('@/api/adminApi');
    vi.mocked(adminVirtualLearnersApi.cardsDetail).mockResolvedValueOnce({
      data: { data: detailFixture({ stories: [], storyGenerationStatus: 'generating' }) },
    } as never);
    vi.mocked(adminVirtualLearnersApi.cardsDetail).mockResolvedValueOnce({
      data: { data: detailFixture({
        stories: [{
          title: '函数补差第一课', opening: '函数又只考了 58 分。', followUps: [],
          domain: '高中数学·函数', intentType: null, schoolAnchor: null, budget: {},
        }],
        storyGenerationStatus: 'idle',
      }) },
    } as never);

    const w = mount(CardDetailPage);
    await flushPromises();
    expect(w.text()).toContain('故事生成中…');

    const before = vi.mocked(adminVirtualLearnersApi.cardsDetail).mock.calls.length;
    await vi.advanceTimersByTimeAsync(4000);
    await flushPromises();
    expect(vi.mocked(adminVirtualLearnersApi.cardsDetail).mock.calls.length).toBeGreaterThan(before);
    expect(w.text()).not.toContain('故事生成中…');
    expect(w.text()).toContain('函数补差第一课');
    expect(w.text()).toContain('函数又只考了 58 分');

    // 已收敛到 idle：轮询停止
    const settled = vi.mocked(adminVirtualLearnersApi.cardsDetail).mock.calls.length;
    await vi.advanceTimersByTimeAsync(8000);
    await flushPromises();
    expect(vi.mocked(adminVirtualLearnersApi.cardsDetail).mock.calls.length).toBe(settled);
    vi.useRealTimers();
    w.unmount();
  });

  it('开发态外露：LaTeX 源码转纯文本、doing / study / exam_prep 等英文枚举转中文', async () => {
    await setDetail({
      tags: ['study', 'exam_prep'],
      personaFacts: [
        { label: '学习风格', value: 'doing' },
        { label: '背景', value: '跑贝叶斯模型总是报 $hat{R} > 1.05$，不会看迹图。' },
      ],
      stories: [{
        title: '制冷系统压焓图（$lg p-h$ 图）', opening: '现场调回路全靠瞎凑 $K_p, K_i, K_d$。',
        followUps: ['阈值是 $<0.4$ 吗？'], domain: '制冷系统压焓图（$lg p-h$ 图）',
        intentType: null, schoolAnchor: null, budget: {},
      }],
    });
    const w = mount(CardDetailPage);
    await flushPromises();
    const t = w.text();
    // 卡墙/详情标题与正文不再出现公式定界符与命令源码
    expect(t).not.toContain('$');
    expect(t).not.toContain('hat{R}');
    expect(t).toContain('R\u0302 > 1.05');
    expect(t).toContain('lg p-h');
    expect(t).toContain('Kp, Ki, Kd');
    // 英文枚举转中文
    expect(t).toContain('实践型');
    expect(t).not.toContain('doing');
    expect(w.text()).toContain('学习');
    expect(w.text()).toContain('考试备战');
    expect(t).not.toContain('exam_prep');
    w.unmount();
  });
});
