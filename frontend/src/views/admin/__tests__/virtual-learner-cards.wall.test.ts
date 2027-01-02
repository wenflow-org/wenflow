/**
 * 学习者卡库卡墙（2026-10-05 卡库改版，用户「有卡啊得，导入是功能，卡展示也是，
 * 方便从卡库选人到虚拟学习者」；2026-10-06 二级页化——用户不喜欢抽屉设计：
 * 点卡=卡详情二级页（?view=card&id=）、导入=卡导入二级页（?view=card-import），
 * 两个 mk-drawer 退役，走 SkillDetail/PathDetail 家族标准二级页机制）。
 * 2026-10-08 平台生产（用户「卡库用来选角色……卡库可以外部导入，可以平台生产」）：
 * 卡库的第二个入卡口 = 同一份新建表单的 library 语境（建卡入库 + 备好第一个故事，留库不跳画像）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import MkPillSelect from '@/components/mk/MkPillSelect.vue';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const readCss = (rel: string) => readFileSync(resolve(here, rel), 'utf8').replace(/\r\n/g, '\n');

// 轮询测试用假定时器；失败中断时也要还原
afterEach(() => { vi.useRealTimers(); });

const { openSubPageMock, cardsIndexMock, liveCreateVirtualMock, startStoryMock, generatePersonaMock, cardsTasksMock, cardsCloneMock } = vi.hoisted(() => ({
  openSubPageMock: vi.fn(),
  cardsIndexMock: vi.fn(),
  liveCreateVirtualMock: vi.fn(),
  startStoryMock: vi.fn(),
  generatePersonaMock: vi.fn(),
  cardsTasksMock: vi.fn(),
  cardsCloneMock: vi.fn(),
}));

// RouterLink 也 mock 掉：创建成功结果条用真路由链接（2026-11-03 起，替代 href="#" + @click.prevent），
// 不 stub 的话模板解析不到组件、整棵渲染失败（本条 mock 原先只有 useRouter）。
vi.mock('vue-router', () => ({
  useRouter: () => ({ push: vi.fn() }),
  RouterLink: { props: ['to'], template: '<a><slot /></a>' },
}));
vi.mock('../store', async () => {
  const { ref } = await import('vue');
  return {
    isLive: ref(true),
    openSubPage: openSubPageMock,
    subPage: ref(null),
    closeSubPage: vi.fn(),
    intent: { agentFilter: '', statusFilter: '', quickAction: '' },
  };
});

vi.mock('@/api/adminApi', () => ({
  adminVirtualLearnersApi: {
    cardsIndex: cardsIndexMock,
    cardsExport: vi.fn(async () => ({ data: { data: { count: 1, content: 'cards: []' } } })),
    cardsDetail: vi.fn(),
    cardsValidate: vi.fn(),
    cardsImport: vi.fn(),
    /* 平台生产：人设生成（可选）+ 起后台故事任务 */
    generatePersona: generatePersonaMock,
    startVirtualLearnerStoryGeneration: startStoryMock,
    /* 卡→虚拟学习者（身份池主操作） */
    cardsTasks: cardsTasksMock,
    cardsClone: cardsCloneMock,
    /* 加载内置卡库（2026-12-04）：探测 + 幂等加载 */
    cardsLibraryInfo: vi.fn(async () => ({ data: { data: { available: true, total: 100 } } })),
    cardsLibraryLoad: vi.fn(async () => ({ data: { data: { results: [], summary: { total: 100, created: 100, updated: 0, skipped: 0, failed: 0 } } } })),
  },
}));

vi.mock('@/utils/toast', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));
vi.mock('../live', async () => {
  const { ref } = await import('vue');
  return {
    errMsg: (e: unknown) => String(e),
    markVirtualsMutated: vi.fn(),
    liveCreateVirtual: liveCreateVirtualMock,
    /* 顶栏刷新广播（2026-10-26 本页接上 watch(liveRefreshSeq)） */
    liveRefreshSeq: ref(0),
  };
});

import VirtualLearnerCards from '../VirtualLearnerCards.vue';
import { toast } from '@/utils/toast';

const mountPage = async () => {
  const w = mount(VirtualLearnerCards);
  await flushPromises();
  return w;
};

/* 弹窗走 Teleport 到 body（confirm/新建同族），断言与操作都落在 document.body 上 */
function bodyButton(text: string): HTMLButtonElement | undefined {
  return Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.trim() === text) as HTMLButtonElement | undefined;
}
function setField(selector: string, value: string) {
  const el = document.body.querySelector(selector) as HTMLInputElement | HTMLTextAreaElement | null;
  if (!el) throw new Error(`field not found: ${selector}`);
  el.value = value;
  el.dispatchEvent(new Event('input'));
}

describe('学习者卡库卡墙（2026-10-05 卡库改版 / 2026-10-06 二级页化）', () => {
  beforeEach(() => {
    openSubPageMock.mockClear();
    cardsIndexMock.mockReset();
    cardsIndexMock.mockImplementation(async () => ({
      data: {
        data: {
          cards: [
            { profileId: 'p1', userId: 'u1', cardKey: 'w6-math-01', name: '高一学生小陈', goal: '高中数学·函数补差', opening: '我这次月考函数只考了 58 分。', knowledgeLevel: 'beginner', tags: ['数学'], preset: false, sourceKind: 'web', email: 'c1@vl.local' },
            { profileId: 'p2', userId: 'u2', cardKey: 'preset-eng-01', name: '英语复读生', goal: '英语阅读', opening: null, knowledgeLevel: 'intermediate', tags: [], preset: true, sourceKind: null, email: 'p2@vl.local' },
          ],
          summary: { total: 2, builtin: 1, custom: 1 },
        },
      },
    }));
    liveCreateVirtualMock.mockReset();
    liveCreateVirtualMock.mockImplementation(async () => 'p-new');
    generatePersonaMock.mockReset();
    generatePersonaMock.mockImplementation(async () => ({ data: { data: { personaSeed: { name: '开面馆的老周' } } } }));
    startStoryMock.mockReset();
    startStoryMock.mockImplementation(async () => ({ data: {} }));
    cardsTasksMock.mockReset();
    cardsTasksMock.mockImplementation(async () => ({
      data: {
        data: {
          groups: [
            { profileId: 'p1', name: '高一学生小陈', tasks: [{ id: 'story-1', title: '函数补差第一课', opening: '我这次月考函数只考了 58 分。' }] },
            { profileId: 'p2', name: '英语复读生', tasks: [{ id: 'story-2', title: '长难句拆解', opening: null }] },
          ],
        },
      },
    }));
    cardsCloneMock.mockReset();
    cardsCloneMock.mockImplementation(async (items: Array<{ profileId: string }>) => ({
      data: { data: { created: items.map((it) => ({ profileId: `new-${it.profileId}`, userId: 'u', name: 'n', cardKey: 'k', taskCount: 1 })), failed: [] } },
    }));
    (toast.success as unknown as ReturnType<typeof vi.fn>).mockClear();
    (toast.error as unknown as ReturnType<typeof vi.fn>).mockClear();
  });

  it('来源读数改筛选胶囊（不再独占一排 tab）+ 卡墙渲染身份卡与来源徽章', async () => {
    const w = await mountPage();
    // 2026-12-03：两张 KPI 卡撤掉，读数与筛选合并为工具栏筛选
    expect(w.findAll('.mk-kpi')).toHaveLength(0);
    /* 2026-12-12 用户「三层 tab 真是天才」：档位、来源两排 tab 收进卡头，
       只剩「档位 / 来源」两个带计数的筛选胶囊（AdminFilterSelect）。
       来源计数仍在选项里（全部 / 合成 / 自建），只是展开下拉才看到。
       2026-12-04：预置档随平台预置 VL 退役（卡库只剩合成 / 自建）。
       2026-12-05 走查 P0：「已派生」从互斥单选里拆出，改为独立复选开关。 */
    const selects = w.findAllComponents(MkPillSelect);
    expect(selects).toHaveLength(2);
    expect(selects[0].text()).toContain('档位');
    expect(selects[1].text()).toContain('来源');
    const srcOpts = selects[1].props('options') as Array<{ label: string; count?: number; value: string }>;
    expect(srcOpts.map((o) => `${o.label}${o.count}`)).toEqual(['全部2', '预置1', '合成0', '自建1']);
    expect(w.find('.vlc-derivedonly').exists()).toBe(true);
    const wall = w.findAll('.vlc-card');
    expect(wall).toHaveLength(2);
    /* 2026-12-05：默认按档位正序（无档位的卡落到 cardKey 序），两张卡都是无档位卡，
       顺序不再等于 mock 数组顺序——按内容断言，不依赖绝对次序。 */
    const wallText = wall.map((c) => c.text()).join('\n')
    expect(wallText).toContain('高一学生小陈')
    expect(wallText).toContain('web')
    // 视图切换：页面级下划线页签（卡片 / 表格），不再在卡头里套灰槽分段控件
    expect(w.findAll('.mk-subtab').map((x) => x.text())).toEqual(['卡片', '表格']);
    expect(w.find('.vlc-viewseg').exists()).toBe(false);
  });

  it('派生实例不进卡墙（卡库＝身份池），只剩身份卡', async () => {
    cardsIndexMock.mockImplementation(async () => ({
      data: {
        data: {
          cards: [
            { profileId: 'p1', userId: 'u1', cardKey: 'w6-math-01', name: '高一学生小陈', goal: '函数补差', opening: null, knowledgeLevel: 'beginner', tags: [], preset: false, sourceKind: 'web', email: null, derivedFrom: null },
            { profileId: 'p2', userId: 'u2', cardKey: 'vl-abc', name: '高一学生小陈的实例', goal: '函数补差', opening: null, knowledgeLevel: 'beginner', tags: [], preset: false, sourceKind: 'web', email: null, derivedFrom: '高一学生小陈' },
          ],
          summary: { total: 1, builtin: 0, custom: 2, derived: 1 },
        },
      },
    }));
    const w = await mountPage();
    const wall = w.findAll('.vlc-card');
    expect(wall).toHaveLength(1);
    expect(wall[0].text()).toContain('高一学生小陈');
    expect(wall[0].text()).not.toContain('实例');
    expect(w.findAll('.mk-pill').some((p) => p.text().includes('只看身份池'))).toBe(false);
    w.unmount();
  });

  it('身份池已被派空：空态指向虚拟学习者，不说成卡库空', async () => {
    cardsIndexMock.mockImplementation(async () => ({
      data: {
        data: {
          cards: [],
          summary: { total: 0, builtin: 0, custom: 1, derived: 1 },
        },
      },
    }));
    const w = await mountPage();
    expect(w.findAll('.vlc-card')).toHaveLength(0);
    expect(w.text()).toContain('身份池已派空');
    expect(w.text()).toContain('去虚拟学习者');
    expect(w.text()).not.toContain('卡库还是空的');
    w.unmount();
  });

  /** 2026-10-18 用户走查「从卡库想创建一个虚拟学习者，为什么没有流程」：
   *  此前唯一入口是卡头那个无标签勾选框，运营读作没有流程——卡面补一枚动作（2026-10-19 文案统一为「创建学习者」）。 */
  it('卡面「派生学习者」：单卡一键进同一派生面板，且不误触进卡详情', async () => {
    const w = await mountPage();
    const derive = w.findAll('.vlc-derive-btn');
    expect(derive, '卡面缺创建入口').toHaveLength(2);

    /* 2026-12-05：卡墙默认按档位正序（无档位的卡退到 cardKey 序），首张不再恒定是 p1。
       这里按卡面标题定位目标卡，避免测试依赖绝对顺序。 */
    const targetCard = w.findAll('.vlc-card').find((c) => c.text().includes('高一学生小陈'))!
    await targetCard.find('.vlc-derive-btn').trigger('click')
    await flushPromises()
    // 只带这一张卡
    expect(cardsTasksMock).toHaveBeenCalledWith(['p1']);
    // 点它不进卡详情（卡整体是 role=button，必须 stop 冒泡）
    expect(openSubPageMock).not.toHaveBeenCalled();
    // 面板已开（Teleport 到 body）
    expect(document.body.querySelector('.cdd-task__pick')).toBeTruthy();
    w.unmount();
  });

  it('选角 → 勾任务 → 派生学习者（卡=身份模板，卡留在库里）', async () => {
    const w = await mountPage();
    const picks = w.findAll('.vlc-card__pick input');
    expect(picks, '卡面缺少选角勾选框').toHaveLength(2);
    await picks[0].setValue(true);
    await picks[1].setValue(true);
    await nextTick();

    const bar = w.find('.mk-batchbar');
    expect(bar.exists()).toBe(true);
    expect(bar.text()).toContain('已选 2 张身份卡');

    await bar.findAll('button').find((b) => b.text() === '派生学习者')!.trigger('click');
    await flushPromises();
    /* 2026-12-05：卡墙改档位正序后，勾选顺序不再恒等于 mock 数组顺序（无档位卡按 cardKey 排）。
       这里断言集合而非顺序——测试关心的是「两张卡都被带上」。 */
    const sentIds = (cardsTasksMock.mock.calls[0][0] as string[]).slice().sort()
    expect(sentIds).toEqual(['p1', 'p2']);
    // 面板 Teleport 到 body（与弹窗同族），任务勾选框要按 body 查
    const tasks = Array.from(document.body.querySelectorAll('.cdd-task__pick input')) as HTMLInputElement[];
    expect(tasks).toHaveLength(2);
    // 默认全选（一张卡的任务通常都要跑）
    expect(tasks.every((t) => t.checked)).toBe(true);

    // 取消 p2 的唯一任务 → 该卡不参与创建（面板里说清剩余数量）
    tasks[1].checked = false;
    tasks[1].dispatchEvent(new Event('change'));
    await nextTick();
    const submit = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('个学习者'))!;
    expect(submit.textContent).toContain('派生 1 个学习者');
    submit.dispatchEvent(new Event('click'));
    await flushPromises();

    expect(cardsCloneMock).toHaveBeenCalledWith([{ profileId: 'p1', storyIds: ['story-1'] }], undefined);
    // 创建出实例后清勾选、回刷卡墙，并在卡墙顶部留一条持久结果条
    expect(w.find('.mk-batchbar').exists()).toBe(false);
    expect(w.find('.vlc-created').text()).toContain('已派生 1 个学习者');
    expect(cardsIndexMock.mock.calls.length).toBeGreaterThanOrEqual(2);
    w.unmount();
  });

  it('创建部分失败：逐卡点名原因留在面板内，成功的照常回刷卡墙', async () => {
    cardsCloneMock.mockImplementationOnce(async () => ({
      data: { data: { created: [{ profileId: 'new-p1', userId: 'u', name: '高一学生小陈', cardKey: 'k', taskCount: 1 }], failed: [{ profileId: 'p2', reason: '未勾选任何任务' }] } },
    }));
    const w = await mountPage();
    const picks = w.findAll('.vlc-card__pick input');
    await picks[0].setValue(true);
    await picks[1].setValue(true);
    await nextTick();
    await w.find('.mk-batchbar').findAll('button').find((b) => b.text() === '派生学习者')!.trigger('click');
    await flushPromises();
    const submit = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('个学习者'))!;
    submit.dispatchEvent(new Event('click'));
    await flushPromises();
    // 创建结果改用卡墙顶部持久结果条（toast 3 秒消失，而实例不在这面墙上）
    expect(w.find('.vlc-created').text()).toContain('已派生 1 个学习者');
    expect(w.find('.vlc-created').text()).toContain('查看这个学习者');
    const failed = document.body.querySelector('.cdd-failed');
    expect(failed?.textContent).toContain('英语复读生');
    expect(failed?.textContent).toContain('未勾选任何任务');
    w.unmount();
  });

  it('卡面只留运营看得懂的「场景 / 目标」：preset:/hash:/版本等内部标记不上墙', async () => {
    const HASH = 'hash:f6c06c0a45c595c1572dc3106721f65b0593f16b8';
    cardsIndexMock.mockImplementation(async () => ({
      data: {
        data: {
          cards: [
            {
              profileId: 'p9', userId: 'u9', cardKey: 'builtin', name: '孙浩', goal: '理综提分',
              opening: null, knowledgeLevel: 'beginner',
              tags: ['preset:gaokao-science', 'v4', HASH, 'study', 'exam_prep', 'in_scope'],
              preset: true, sourceKind: null, email: null,
            },
          ],
          summary: { total: 1, builtin: 1, custom: 0 },
        },
      },
    }));
    const w = await mountPage();
    const chips = w.findAll('.vlc-card__tags .mk-badge');
    /* 2026-11-07：来源徽标从卡头挪到卡脚这一行（来源与档位、卡号同一行底栏），
       所以这里第一枚是来源，后面才是卡标签。
       2026-12-20：预置档退役后旧库仍可能留有 preset=true，卡墙与详情/派生弹窗统一写「预置」。 */
    expect(chips.map((c) => c.text())).toEqual(['预置', '学习', '考试备战']);
    // 2026-10-26：标签不再挂「场景类型 / 目标类型」注释型 title
    // （首枚是来源徽标，它自带来源释义的 title；卡标签在它之后）
    expect(chips[0].text()).toBe('预置');
    expect(chips[1].attributes('title')).toBeUndefined();
    expect(chips[2].attributes('title')).toBeUndefined();
    expect(w.find('.vlc-card__tags').text()).not.toContain('preset:');
    expect(w.find('.vlc-card__tags').text()).not.toContain('hash:');
    expect(w.find('.vlc-card__more').exists()).toBe(false);
    expect(w.find('.vlc-card__version').exists()).toBe(false);
    w.unmount();
  });

  it('自定义卡的未知标签按原样显示，最多两枚，不编造数据', async () => {
    cardsIndexMock.mockImplementation(async () => ({
      data: {
        data: {
          cards: [
            { profileId: 'p10', userId: 'u10', cardKey: 'w6-x', name: '小周', goal: '函数补差', opening: null, knowledgeLevel: 'beginner', tags: ['数学', '高一', '人教版'], preset: false, sourceKind: 'web', email: null },
          ],
          summary: { total: 1, builtin: 0, custom: 1 },
        },
      },
    }));
    const w = await mountPage();
    // 首枚是来源（2026-11-07 移入底栏），其后是卡自带的标签（最多两枚）
    expect(w.findAll('.vlc-card__tags .mk-badge').map((c) => c.text())).toEqual(['web', '数学', '高一']);
    w.unmount();
  });

  it('点卡 → 卡详情二级页（openSubPage card + profileId，抽屉退役）', async () => {
    const w = await mountPage();
    expect(w.find('.mk-drawer').exists()).toBe(false);
    /* 2026-12-05：卡墙改档位正序后首张不再恒定是 p1，按卡面标题定位目标卡。 */
    const targetCard = w.findAll('.vlc-card').find((c) => c.text().includes('高一学生小陈'))!
    await targetCard.trigger('click');
    /* 面包屑与详情 H1 必须同源（2026-12-05 P0）：详情 H1 用 cardDisplayTitle(name, goal)
       合并出的标题，此前面包屑取默认卡名，同一张卡两处两个标题。
       现在显式传 label = 列表卡面标题（本卡名比目标更短，合并后仍是卡名）。 */
    expect(openSubPageMock).toHaveBeenCalledWith('card', 'p1', { label: '高一学生小陈' });
  });

  /* 2026-10-27 用户「高度不一样，内部的信息密度也不高」：
     卡脚钉底（同一行按钮同基线）+ 只印有区分度的信息（builtin 占位卡号 / 全同难度不上卡面）。
     2026-12-09：原先另有一条读 `.vue` 源码正则断言「卡体是纵向 flex、按钮 margin-top:auto」的
     用例，已随源码扫描型守卫一并移除——它锁的是写法而非渲染结果。 */

  it('「builtin」占位卡号不上卡面（预置卡统一值，不区分任何两张卡）', async () => {
    cardsIndexMock.mockImplementation(async () => ({
      data: {
        data: {
          cards: [
            { profileId: 'p9', userId: 'u9', cardKey: 'builtin', name: '孙浩', goal: '理综提分', opening: null, knowledgeLevel: 'beginner', tags: [], preset: true, sourceKind: null, email: null },
            { profileId: 'p10', userId: 'u10', cardKey: 'w6-x', name: '小周', goal: '函数补差', opening: null, knowledgeLevel: 'beginner', tags: [], preset: false, sourceKind: 'web', email: null },
          ],
          summary: { total: 2, builtin: 1, custom: 1 },
        },
      },
    }));
    const w = await mountPage();
    expect(w.text()).not.toContain('builtin');
    // 自定义卡的真实卡号仍有区分度，照常上卡面
    expect(w.text()).toContain('w6-x');
    w.unmount();
  });

  it('难度只在有区分度时上卡面：整面墙同级 → 不印；混级 → 逐卡印', async () => {
    const card = (id: string, level: string) => ({ profileId: id, userId: 'u' + id, cardKey: 'k-' + id, name: '学习者' + id, goal: '目标', opening: null, knowledgeLevel: level, tags: [], preset: false, sourceKind: null, email: null });
    cardsIndexMock.mockImplementation(async () => ({
      data: { data: { cards: [card('a', 'beginner'), card('b', 'beginner')], summary: { total: 2, builtin: 0, custom: 2 } } },
    }));
    const same = await mountPage();
    expect(same.findAll('.vlc-card__level')).toHaveLength(0);
    same.unmount();

    cardsIndexMock.mockImplementation(async () => ({
      data: { data: { cards: [card('a', 'beginner'), card('b', 'advanced')], summary: { total: 2, builtin: 0, custom: 2 } } },
    }));
    const mixed = await mountPage();
    // 2026-11-22 审计：与画像/创建侧同字段同四级词表（beginner=零基础、advanced=进阶）
    expect(mixed.findAll('.vlc-card__level').map((x) => x.text())).toEqual(['零基础', '进阶']);
    mixed.unmount();
  });

  /* 2026-10-27 密度收口：目标是抽象的，真正会被开的那节课是首个任务。
     卡面直接给任务标题；「1 个任务」这种全墙同值不印。 */
  it('首个任务标题上卡面；多任务时才标任务数', async () => {
    cardsIndexMock.mockImplementation(async () => ({
      data: {
        data: {
          cards: [
            { profileId: 'p1', userId: 'u1', cardKey: 'k1', name: '郑凯', goal: '回本', opening: null, knowledgeLevel: 'beginner', tags: [], preset: true, sourceKind: null, email: null, taskCount: 1, firstTaskTitle: '亏了三万的那只基金' },
            { profileId: 'p2', userId: 'u2', cardKey: 'k2', name: '苏晴', goal: '重返职场', opening: null, knowledgeLevel: 'beginner', tags: [], preset: true, sourceKind: null, email: null, taskCount: 3, firstTaskTitle: '停在三年前的简历' },
          ],
          summary: { total: 2, builtin: 2, custom: 0 },
        },
      },
    }));
    const w = await mountPage();
    const tasks = w.findAll('.vlc-card__task');
    expect(tasks.map((t) => t.text())).toEqual(['场景亏了三万的那只基金', '场景停在三年前的简历']);
    // 只有多任务的卡标数量
    const foot = w.findAll('.vlc-card__foot');
    expect(foot[0].text()).not.toContain('个任务');
    expect(foot[1].text()).toContain('3 个任务');
    w.unmount();
  });

  /* 2026-11-04 评审：卡库实况——learningGoal（=goalSeed.domain）与 story.title 同源同值，
     name 又常是「想解决 + 目标」，卡面读成「想解决X / X / 场景X」三行同一句话。 */
  it('三行同义复述去重：目标行与卡名同源、场景行与目标同值时都不上卡面', async () => {
    cardsIndexMock.mockImplementation(async () => ({
      data: {
        data: {
          cards: [
            // 首卡即 eval 取证的那张：name=想解决+goal，goal=firstTaskTitle（三行同文）
            { profileId: 'p1', userId: 'u1', cardKey: 'frontier-F100', name: '想解决纯情绪宣泄/急性心理危机（非学习诉求）', goal: '纯情绪宣泄/急性心理危机（非学习诉求）', opening: '今天上午刚被公司裁员了。', knowledgeLevel: 'beginner', tags: [], preset: false, sourceKind: 'synthetic', email: null, taskCount: 1, firstTaskTitle: '纯情绪宣泄/急性心理危机（非学习诉求）' },
            // 次卡：目标与场景真不同，两行都要留
            { profileId: 'p2', userId: 'u2', cardKey: 'k2', name: '郑凯', goal: '回本', opening: null, knowledgeLevel: 'beginner', tags: [], preset: true, sourceKind: null, email: null, taskCount: 1, firstTaskTitle: '亏了三万的那只基金' },
          ],
          summary: { total: 2, builtin: 1, custom: 1 },
        },
      },
    }));
    const w = await mountPage();
    const cards = w.findAll('.vlc-card');
    // 首卡三行同义 → 只留卡名，目标行与「场景」行都不印（开场白是独立内容，保留）
    expect(cards[0].find('.vlc-card__goal').exists()).toBe(false);
    expect(cards[0].find('.vlc-card__task').exists()).toBe(false);
    expect(cards[0].find('.vlc-card__opening').exists()).toBe(true);
    // 次卡两行各有区分度 → 都保留
    expect(cards[1].find('.vlc-card__goal').text()).toBe('回本');
    expect(cards[1].find('.vlc-card__task').text()).toBe('场景亏了三万的那只基金');
    w.unmount();
  });

  it('老接口没有任务字段：不渲染任务行，也不把「不知道」写成 0 个任务', async () => {
    cardsIndexMock.mockImplementation(async () => ({
      data: {
        data: {
          cards: [{ profileId: 'p1', userId: 'u1', cardKey: 'k1', name: '老卡', goal: '目标', opening: null, knowledgeLevel: 'beginner', tags: [], preset: false, sourceKind: null, email: null }],
          summary: { total: 1, builtin: 0, custom: 1 },
        },
      },
    }));
    const w = await mountPage();
    expect(w.find('.vlc-card__task').exists()).toBe(false);
    expect(w.find('.vlc-card__foot').text()).not.toContain('任务');
    w.unmount();
  });

  it('搜索过滤（名称/Key/目标/标签任一命中）', async () => {
    const w = await mountPage();
    // 卡头的第一个 input 现在是「只看已派生」复选（2026-12-12 筛选收进卡头），搜索按类名定位
    await w.find('.mk-filter__input').setValue('函数');
    expect(w.findAll('.vlc-card')).toHaveLength(1);
  });

  it('导入卡 → 卡导入二级页（openSubPage card-import，抽屉退役）', async () => {
    const w = await mountPage();
    const btn = w.findAll('button').find((b) => b.text() === '导入卡')!;
    await btn.trigger('click');
    /* 2026-10-31 二轮评审 P2：'new' 是路由占位不是文案，入口用 label 覆盖面包屑显示名 */
    expect(openSubPageMock).toHaveBeenCalledWith('card-import', 'new', { label: '导入卡' });
    expect(w.find('.mk-drawer').exists()).toBe(false);
  });

  it('平台生产：工具条入口打开库语境的同一份表单（标题/步骤/主钮都换成生产口径）', async () => {
    const w = await mountPage();
    const btn = w.findAll('button').find((b) => b.text() === '平台生产');
    expect(btn, '卡库缺少「平台生产」入口').toBeTruthy();
    await btn!.trigger('click');
    await nextTick();
    const body = document.body.textContent || '';
    expect(body).toContain('平台生产 · 角色卡');
    expect(body).toContain('生产入库');
    // 2026-10-22 用户裁定：四步流程说明（逐条复述表单与按钮）整块撤除
    expect(body).not.toContain('生产入库（建卡 + 备好第一个故事）');
    expect(body).not.toContain('到虚拟学习者起跑');
    bodyButton('取消')?.dispatchEvent(new Event('click'));
    await flushPromises();
    w.unmount();
  });

  it('提交生产：建卡秒回关窗 → 启动后台故事生成 → 回刷卡墙，且不跳画像页', async () => {
    const w = await mountPage();
    await w.findAll('button').find((b) => b.text() === '平台生产')!.trigger('click');
    await nextTick();
    setField('.mk-modal__panel input.mk-field__input', '开面馆的老周');
    setField('.mk-modal__panel textarea.mk-field__textarea', '四十五岁，开了家小面馆，想学会记线上账，性子慢但认死理，怕麻烦。');
    await nextTick();
    cardsIndexMock.mockClear();
    bodyButton('生产入库')!.dispatchEvent(new Event('click'));
    await flushPromises();
    expect(liveCreateVirtualMock).toHaveBeenCalledWith(
      expect.objectContaining({ name: '开面馆的老周', story: expect.stringContaining('开了家小面馆') })
    );
    // 2026-12-01 改成真正的后台流：建卡成功即关窗，故事生成只负责起任务（202 秒回）
    expect(startStoryMock).toHaveBeenCalledWith('p-new', undefined);
    expect(cardsIndexMock.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(toast.success).toHaveBeenCalledWith(
      expect.stringContaining('已入库，正在后台生成首个故事'),
      6000,
      expect.objectContaining({ label: '查看卡片' })
    );
    // 弹窗立刻关闭，不再等故事生成
    expect(document.body.textContent || '').not.toContain('平台生产 · 角色卡');
    // 关键差异：生产留在卡库（learners 语境才跳画像页）
    expect(openSubPageMock).not.toHaveBeenCalled();
    w.unmount();
  });

  it('故事生成启动失败：卡已入库照样回刷卡墙，报错口径说明卡在库里而非整单失败', async () => {
    startStoryMock.mockImplementationOnce(async () => {
      throw new Error('skill 超时');
    });
    const w = await mountPage();
    await w.findAll('button').find((b) => b.text() === '平台生产')!.trigger('click');
    await nextTick();
    setField('.mk-modal__panel input.mk-field__input', '开面馆的老周');
    setField('.mk-modal__panel textarea.mk-field__textarea', '四十五岁，开了家小面馆，想学会记线上账，性子慢但认死理，怕麻烦。');
    await nextTick();
    cardsIndexMock.mockClear();
    bodyButton('生产入库')!.dispatchEvent(new Event('click'));
    await flushPromises();
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('卡片已入库'));
    expect(cardsIndexMock.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(openSubPageMock).not.toHaveBeenCalled();
    w.unmount();
  });

  it('AI 生成身份：长背景回填到「人物背景」输入框，且不把当前短背景当锚点回传', async () => {
    const LONG_BG = '四十五岁，在城南开了二十年面馆，记账全靠手写小本，性子慢但认死理，怕麻烦也怕欠人情。';
    generatePersonaMock.mockResolvedValueOnce({
      data: { data: { personaSeed: { name: '开面馆的老周', background: LONG_BG } } },
    });
    const w = await mountPage();
    await w.findAll('button').find((b) => b.text() === '平台生产')!.trigger('click');
    await nextTick();
    setField('.mk-modal__panel input.mk-field__input', '老周');
    setField('.mk-modal__panel textarea.mk-field__textarea', '短背景一句话');
    await nextTick();

    bodyButton('AI 生成身份')!.dispatchEvent(new Event('click'));
    await flushPromises();

    expect(generatePersonaMock).toHaveBeenCalledTimes(1);
    const payload = generatePersonaMock.mock.calls[0][0] as {
      existingPersonaSeed: { background?: string; notes?: string }
    };
    // 关键回归：当前短文本不能再作为 background 传给后端——身份锚定会把它覆盖回模型生成的长背景
    expect(payload.existingPersonaSeed.background).toBeUndefined();
    expect(payload.existingPersonaSeed.notes).toContain('短背景一句话');

    const textarea = document.body.querySelector('.mk-modal__panel textarea') as HTMLTextAreaElement;
    expect(textarea.value).toBe(LONG_BG);
    expect((document.body.querySelector('.mk-modal__panel input.mk-field__input') as HTMLInputElement).value).toBe('开面馆的老周');
    // 回填后可以正常提交（校验以回填后的长背景为准）
    const submit = bodyButton('生产入库') as HTMLButtonElement;
    expect(submit.disabled).toBe(false);
    bodyButton('取消')?.dispatchEvent(new Event('click'));
    await flushPromises();
    w.unmount();
  });

  it('只填名称 + 一句关键词也能生产（不再先凑满 20 字）', async () => {
    const w = await mountPage();
    await w.findAll('button').find((b) => b.text() === '平台生产')!.trigger('click');
    await nextTick();
    setField('.mk-modal__panel input.mk-field__input', '开面馆的老周');
    setField('.mk-modal__panel textarea.mk-field__textarea', '开面馆的老板');
    await nextTick();
    liveCreateVirtualMock.mockClear();
    bodyButton('生产入库')!.dispatchEvent(new Event('click'));
    await flushPromises();
    expect(liveCreateVirtualMock).toHaveBeenCalledWith(
      expect.objectContaining({ name: '开面馆的老周', story: '开面馆的老板' })
    );
    expect(document.body.textContent || '').not.toContain('至少 6 字');
    expect(startStoryMock).toHaveBeenCalledWith('p-new', undefined);
    w.unmount();
  });

  /* ===== 2026-12-01：后台故事生成态 + 卡面开发态外露 ===== */

  const baseCard = (over: Record<string, unknown> = {}) => ({
    profileId: 'p1', userId: 'u1', cardKey: 'w6-math-01', name: '高一学生小陈', goal: '高中数学·函数补差',
    opening: null, knowledgeLevel: 'beginner', tags: [], preset: false, sourceKind: 'web', email: null,
    derivedFrom: null, ...over,
  })

  it('卡面徽标：generating 显示「故事生成中…」，failed 显示「故事生成失败」并带原因', async () => {
    cardsIndexMock.mockImplementation(async () => ({
      data: { data: {
        cards: [
          baseCard({ profileId: 'p1', name: '生成中的卡', storyGenerationStatus: 'generating' }),
          baseCard({ profileId: 'p2', name: '失败的卡', storyGenerationStatus: 'failed', storyGenerationError: '模型超时' }),
        ],
        summary: { total: 2, builtin: 0, custom: 2, derived: 0 },
      } },
    }));
    const w = await mountPage();
    expect(w.findAll('.vlc-card')[0].text()).toContain('故事生成中…');
    const failed = w.findAll('.vlc-card')[1];
    expect(failed.text()).toContain('故事生成失败');
    expect(failed.find('.mk-badge--bad').attributes('title')).toContain('模型超时');
    w.unmount();
  });

  it('卡头状态区：故事生成中/失败与「已派生」收进同一组 .vlc-card__status（窄卡整组上移到标题上方）', async () => {
    cardsIndexMock.mockImplementation(async () => ({
      data: { data: {
        cards: [
          baseCard({ profileId: 'p1', name: '生成中的卡', storyGenerationStatus: 'generating', derivedCount: 2 }),
          baseCard({ profileId: 'p2', name: '失败的卡', storyGenerationStatus: 'failed', storyGenerationError: '模型超时' }),
          baseCard({ profileId: 'p3', name: '普通卡', storyGenerationStatus: 'idle', derivedCount: 1 }),
        ],
        summary: { total: 3, builtin: 0, custom: 3, derived: 3 },
      } },
    }));
    const w = await mountPage();
    const cards = w.findAll('.vlc-card');
    const status = cards[0].find('.vlc-card__status');
    expect(status.exists()).toBe(true);
    expect(status.text()).toContain('故事生成中…');
    expect(status.find('.vlc-derived-soft').text()).toContain('已派生 2');
    // 失败态也在同一状态区（此前是三个独立 flex 子项）
    expect(cards[1].find('.vlc-card__status').text()).toContain('故事生成失败');
    // 普通卡只有已派生时也走同一状态区
    expect(cards[2].find('.vlc-card__status').text()).toContain('已派生 1');
    w.unmount();
  });

  it('窄卡（≤346px 容器）状态区整组 order:-1 上移，不再只提「已派生」把生成中徽章留在标题下', () => {
    const simResponsiveCss = readCss('../sim-responsive.css');
    expect(simResponsiveCss).toContain('.mk-page.vlc-page .vlc-card__status { order: -1; flex: 0 0 100%; }');
    expect(simResponsiveCss).not.toContain('.mk-page.vlc-page .vlc-derived-soft { order: -1; flex: 0 0 100%; }');
    // 两处窄卡规则（≤720 移动端 + @container ≤346px）都指向状态区
    expect(simResponsiveCss.match(/\.mk-page\.vlc-page \.vlc-card__status \{ order: -1; flex: 0 0 100%; \}/g)?.length).toBe(2);
  });

  it('生成中的卡会静默轮询卡库：故事落库后徽标消失、开场白出现，并停止轮询', async () => {
    vi.useFakeTimers();
    cardsIndexMock.mockImplementationOnce(async () => ({
      data: { data: {
        cards: [baseCard({ storyGenerationStatus: 'generating' })],
        summary: { total: 1, builtin: 0, custom: 1, derived: 0 },
      } },
    }));
    const w = mount(VirtualLearnerCards);
    await flushPromises();
    expect(w.text()).toContain('故事生成中…');

    cardsIndexMock.mockImplementation(async () => ({
      data: { data: {
        cards: [baseCard({ storyGenerationStatus: 'idle', opening: '函数又只考了 58 分。', firstTaskTitle: '函数补差第一课' })],
        summary: { total: 1, builtin: 0, custom: 1, derived: 0 },
      } },
    }));
    const before = cardsIndexMock.mock.calls.length;
    await vi.advanceTimersByTimeAsync(4000);
    await flushPromises();
    expect(cardsIndexMock.mock.calls.length).toBeGreaterThan(before);
    expect(w.text()).not.toContain('故事生成中…');
    expect(w.text()).toContain('函数又只考了 58 分');

    // 已无 generating：表停掉，再走 8s 不再请求
    const settled = cardsIndexMock.mock.calls.length;
    await vi.advanceTimersByTimeAsync(8000);
    await flushPromises();
    expect(cardsIndexMock.mock.calls.length).toBe(settled);
    vi.useRealTimers();
    w.unmount();
  });

  it('卡面开发态外露收口：LaTeX 源码转纯文本、英文枚举标签转中文', async () => {
    cardsIndexMock.mockImplementation(async () => ({
      data: { data: {
        cards: [baseCard({
          name: '想搞懂制冷系统压焓图（$lg p-h$ 图）热力循环故障诊断',
          goal: '制冷系统压焓图（$lg p-h$ 图）热力循环故障诊断',
          tags: ['study', 'exam_prep'],
        })],
        summary: { total: 1, builtin: 0, custom: 1, derived: 0 },
      } },
    }));
    const w = await mountPage();
    const card = w.find('.vlc-card');
    expect(card.find('.vlc-card__name').text()).toContain('lg p-h');
    expect(card.text()).not.toContain('$');
    expect(card.text()).toContain('学习');
    expect(card.text()).toContain('考试备战');
    expect(card.text()).not.toContain('study');
    expect(card.text()).not.toContain('exam_prep');
    w.unmount();
  });
});

