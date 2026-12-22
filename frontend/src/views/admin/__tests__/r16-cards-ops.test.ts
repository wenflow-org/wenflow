/**
 * R16 · 学习者卡库档位兜底 + 清理按钮候选门控（2026-12-22）。
 *
 * 本地真实库是 56 张带档位 tags 的合成卡；「9 行全是 —」来自 tags 没带档位码的旧/自建卡，
 * 因此这里锁：tags 没有档位码时按后端 tier / golden 卡号回推，仍填不出真实档位才显示 —（不编造）。
 * 清理项：有「无实例、非预置」候选才红色可点；候选为 0 时禁用并退为中性（不进空弹窗）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { nextTick } from 'vue';

const { cardsIndexMock } = vi.hoisted(() => ({ cardsIndexMock: vi.fn() }));

vi.mock('vue-router', () => ({
  useRouter: () => ({ push: vi.fn() }),
  RouterLink: { props: ['to'], template: '<a><slot /></a>' },
}));
vi.mock('../store', async () => {
  const { ref } = await import('vue');
  return {
    isLive: ref(true),
    openSubPage: vi.fn(),
    subPage: ref(null),
    closeSubPage: vi.fn(),
    intent: { agentFilter: '', statusFilter: '', quickAction: '' },
  };
});
vi.mock('@/api/adminApi', () => ({
  adminVirtualLearnersApi: {
    cardsIndex: cardsIndexMock,
    cardsExport: vi.fn(async () => ({ data: { data: { count: 0, content: '' } } })),
    cardsDetail: vi.fn(),
    cardsValidate: vi.fn(),
    cardsImport: vi.fn(),
    generatePersona: vi.fn(),
    startVirtualLearnerStoryGeneration: vi.fn(),
    cardsTasks: vi.fn(async () => ({ data: { data: { groups: [] } } })),
    cardsClone: vi.fn(),
    cardsLibraryInfo: vi.fn(async () => ({ data: { data: { available: false, total: 0 } } })),
    cardsLibraryLoad: vi.fn(),
  },
}));
vi.mock('../useConfirm', () => ({ askConfirm: vi.fn(async () => true), doneConfirm: vi.fn(), failConfirm: vi.fn() }));
vi.mock('@/utils/toast', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() } }));
vi.mock('../live', async () => {
  const { ref } = await import('vue');
  return {
    errMsg: (e: unknown) => String(e),
    markVirtualsMutated: vi.fn(),
    liveCreateVirtual: vi.fn(async () => 'p-new'),
    liveRefreshSeq: ref(0),
  };
});

import VirtualLearnerCards from '../VirtualLearnerCards.vue';

const baseCard = {
  userId: null, opening: null, knowledgeLevel: 'beginner', preset: false, sourceKind: 'synthetic', email: null,
  derivedFrom: null, taskCount: 1, firstTaskTitle: null, derivedCount: 0,
};

function seed(cards: unknown[], cleanupCandidates: number) {
  cardsIndexMock.mockResolvedValue({
    data: { data: { cards, summary: { total: cards.length, builtin: 0, custom: cards.length, derived: 0, cleanupCandidates } } },
  });
}

async function openMenu(w: ReturnType<typeof mount>) {
  await w.find('.vlc-more .mk-menu__btn').trigger('click');
  await nextTick();
  return w.findAll('.vlc-more .mk-menu__item').find((b) => b.text().includes('清理 / 清空卡库'))!;
}

describe('R16 · 卡库档位识别（tags → tier 字段 → golden 卡号兜底）', () => {
  beforeEach(() => { cardsIndexMock.mockReset(); });

  it('表格档位列：tags 档位码 / 后端 tier / golden 卡号回推都能出真实档位；无档位信号才是 —', async () => {
    seed([
      { ...baseCard, profileId: 'p1', cardKey: 'golden-E03-catti-ce-only', name: '卡一', goal: '目标一', tags: ['golden-100', 'E', 'mastery'] },
      // tags 没带档位码，但后端 tier 字段给出了 F5A
      { ...baseCard, profileId: 'p2', cardKey: 'frontier-F95', name: '卡二', goal: '目标二', tags: ['frontier-100', 'repair'], tier: 'F5A' },
      // tags 与 tier 都没有：golden-<A-E><序号>-… 卡号能回推 B
      { ...baseCard, profileId: 'p3', cardKey: 'golden-B14-c-pointer', name: '卡三', goal: '目标三', tags: ['自定义'] },
      // frontier 的 F02 是卡号不是档位；vl-* 无档位 → 不编造
      { ...baseCard, profileId: 'p4', cardKey: 'vl-12345678', name: '卡四', goal: '目标四', tags: ['自定义'] },
    ], 3);
    const w = mount(VirtualLearnerCards);
    await flushPromises();
    // 卡片视图同样有档位徽标（p3 靠卡号回推补出 B · 工程实操）
    expect(w.find('.vlc-wall').text()).toContain('B · 工程实操');

    const tableTab = w.findAll('.mk-subtab').find((b) => b.text().includes('表格'));
    await tableTab!.trigger('click');
    await nextTick();
    await flushPromises();
    const rows = w.findAll('.vlc-table tbody tr');
    const tierOf = (i: number) => rows[i].findAll('td')[2].text().trim();
    // 档位正序：B → E → F5A → 无档位
    expect(rows.length).toBe(4);
    expect(tierOf(0)).toBe('B · 工程实操');
    expect(tierOf(1)).toBe('E · 窄目标');
    expect(tierOf(2)).toBe('F5A · 诊断纠偏');
    expect(tierOf(3)).toBe('—');
    w.unmount();
  });
});

describe('R16 · 「清理 / 清空卡库」按真实候选态启用/上色', () => {
  beforeEach(() => { cardsIndexMock.mockReset(); });

  it('无候选（全部已派生/预置）：菜单项禁用、中性色、title 说明原因', async () => {
    seed([
      { ...baseCard, profileId: 'p1', cardKey: 'golden-A04-x', name: '卡一', goal: '目标一', tags: ['A'], derivedCount: 1 },
      { ...baseCard, profileId: 'p2', cardKey: 'preset-1', name: '卡二', goal: '目标二', tags: [], preset: true },
    ], 0);
    const w = mount(VirtualLearnerCards);
    await flushPromises();
    const btn = await openMenu(w);
    expect((btn.element as HTMLButtonElement).disabled).toBe(true);
    expect(btn.classes()).not.toContain('mk-menu__item--danger');
    expect(btn.attributes('title')).toContain('没有可清理');
    w.unmount();
  });

  it('有候选：菜单项可点、保持红色危险态，title 报可清理张数', async () => {
    seed([
      { ...baseCard, profileId: 'p1', cardKey: 'golden-A04-x', name: '卡一', goal: '目标一', tags: ['A'] },
      { ...baseCard, profileId: 'p2', cardKey: 'golden-B14-y', name: '卡二', goal: '目标二', tags: ['B'] },
    ], 2);
    const w = mount(VirtualLearnerCards);
    await flushPromises();
    const btn = await openMenu(w);
    expect((btn.element as HTMLButtonElement).disabled).toBe(false);
    expect(btn.classes()).toContain('mk-menu__item--danger');
    expect(btn.attributes('title')).toContain('可清理 2 张');
    w.unmount();
  });

  it('旧后端没有 cleanupCandidates：按卡墙数据同口径推导（无实例非预置才算候选）', async () => {
    cardsIndexMock.mockResolvedValue({
      data: { data: { cards: [
        { ...baseCard, profileId: 'p1', cardKey: 'golden-A04-x', name: '卡一', goal: '目标一', tags: ['A'], derivedCount: 1 },
        { ...baseCard, profileId: 'p2', cardKey: 'golden-B14-y', name: '卡二', goal: '目标二', tags: ['B'] },
      ], summary: { total: 2, builtin: 0, custom: 2, derived: 1 } } },
    });
    const w = mount(VirtualLearnerCards);
    await flushPromises();
    const btn = await openMenu(w);
    expect((btn.element as HTMLButtonElement).disabled).toBe(false);
    expect(btn.classes()).toContain('mk-menu__item--danger');
    w.unmount();
  });
});
