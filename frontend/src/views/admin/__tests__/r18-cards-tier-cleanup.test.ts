/**
 * R18 · 卡库档位回退 + 清理菜单候选门控（2026-12-22 复验）。
 *
 * 本地真实库 56 张卡全带档位；「9 行全是 —」的同型来源是 tags 没带档位码的导入 / 自建卡：
 * - tags 没档位码但后端 tier / golden 卡号有 → 必须显示真实档位；
 * - 真的一点档位信号都没有 → 显示 —（不编造）；导入时 eval.group 是合法档位码会补进 tags（后端测试）。
 * 清理项：只有 candidates > 0 才红色可点；0 / NaN / 负数都必须禁用且中性，
 * 点击（含绕过原生 disabled 的 trigger）不得打开清理向导、不得请求预览。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { nextTick } from 'vue';

const { cardsIndexMock, cleanupPreviewMock } = vi.hoisted(() => ({ cardsIndexMock: vi.fn(), cleanupPreviewMock: vi.fn() }));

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
    cardsCleanupPreview: cleanupPreviewMock,
    cardsCleanup: vi.fn(),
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
import CardCleanupMenuItem from '../CardCleanupMenuItem.vue';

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

beforeEach(() => {
  cardsIndexMock.mockReset();
  cleanupPreviewMock.mockReset();
});
afterEach(() => {
  document.body.innerHTML = '';
});

describe('R18 · 清理菜单候选门控（0 候选不可点，有候选红色可点）', () => {
  it('0 候选：disabled + aria-disabled=true + 中性无 danger；点击不触发预览/弹窗', async () => {
    seed([{ ...baseCard, profileId: 'p1', cardKey: 'golden-A04-x', name: '卡一', goal: '目标一', tags: ['A'], derivedCount: 1 }], 0);
    const w = mount(VirtualLearnerCards);
    await flushPromises();
    const btn = await openMenu(w);
    expect((btn.element as HTMLButtonElement).disabled).toBe(true);
    expect(btn.attributes('aria-disabled')).toBe('true');
    expect(btn.classes()).not.toContain('mk-menu__item--danger');
    expect(btn.attributes('title')).toContain('没有可清理');

    // 原生 disabled 之外再守一层：即使事件被直接派发，也不得 emit open / 打开向导
    await btn.trigger('click');
    await flushPromises();
    await nextTick();
    expect(cleanupPreviewMock).not.toHaveBeenCalled();
    expect(document.body.querySelector('.mk-modal__panel[aria-label="清理 / 清空卡库"]')).toBeNull();
    expect(w.find('.vlc-more .mk-menu__pop').exists()).toBe(true);
    w.unmount();
  });

  it('有候选：可点 + danger 红 + 无 aria-disabled；点击打开向导并请求 scope=all 预览', async () => {
    seed([
      { ...baseCard, profileId: 'p1', cardKey: 'golden-A04-x', name: '卡一', goal: '目标一', tags: ['A'] },
      { ...baseCard, profileId: 'p2', cardKey: 'golden-B14-y', name: '卡二', goal: '目标二', tags: ['B'] },
    ], 2);
    cleanupPreviewMock.mockResolvedValue({
      data: { data: { scope: 'all', totalTemplateCards: 2, matchedCount: 2, deletable: [], protectedCards: [], bundledAvailable: false, bundledTotal: 0 } },
    });
    const w = mount(VirtualLearnerCards);
    await flushPromises();
    const btn = await openMenu(w);
    expect((btn.element as HTMLButtonElement).disabled).toBe(false);
    expect(btn.attributes('aria-disabled')).toBeUndefined();
    expect(btn.classes()).toContain('mk-menu__item--danger');
    expect(btn.attributes('title')).toContain('可清理 2 张');

    await btn.trigger('click');
    await flushPromises();
    await nextTick();
    expect(cleanupPreviewMock).toHaveBeenCalledWith('all');
    expect(document.body.querySelector('.mk-modal__panel[aria-label="清理 / 清空卡库"]')).not.toBeNull();
    w.unmount();
  });
});

describe('R18 · CardCleanupMenuItem 单一启用判据（NaN / 负数不得变成「深灰可点」）', () => {
  it.each([0, Number.NaN, -3])('candidates=%s → 禁用 + 中性 + 点击不 emit open', async (candidates) => {
    const w = mount(CardCleanupMenuItem, { props: { candidates } });
    const btn = w.find('button');
    expect((btn.element as HTMLButtonElement).disabled).toBe(true);
    expect(btn.attributes('aria-disabled')).toBe('true');
    expect(btn.classes()).not.toContain('mk-menu__item--danger');
    await btn.trigger('click');
    expect(w.emitted('open')).toBeUndefined();
    w.unmount();
  });

  it('candidates 缺省（undefined）→ 按 0 处理：禁用', () => {
    const w = mount(CardCleanupMenuItem);
    expect((w.find('button').element as HTMLButtonElement).disabled).toBe(true);
    w.unmount();
  });

  it('candidates=2 → 可点 + danger + 点击 emit open', async () => {
    const w = mount(CardCleanupMenuItem, { props: { candidates: 2 } });
    const btn = w.find('button');
    expect((btn.element as HTMLButtonElement).disabled).toBe(false);
    expect(btn.attributes('aria-disabled')).toBeUndefined();
    expect(btn.classes()).toContain('mk-menu__item--danger');
    await btn.trigger('click');
    expect(w.emitted('open')).toHaveLength(1);
    w.unmount();
  });
});

describe('R18 · 表格档位列：导入 / 自建卡有档位信号就显示真实档位，无信号才 —', () => {
  it('后端 tier / golden 卡号 / 导入卡自带档位标签都出真实档位；无任何信号才 —', async () => {
    seed([
      // tags 没带档位码，后端 tier 给出 F5A
      { ...baseCard, profileId: 'p-tier', cardKey: 'r18-import-tier', name: '卡A', goal: '目标A', tags: ['自定义'], tier: 'F5A' },
      // tags 与 tier 都没有，golden 卡号可回推 E
      { ...baseCard, profileId: 'p-key', cardKey: 'golden-E03-catti-ce-only', name: '卡B', goal: '目标B', tags: ['自定义'] },
      // 导入卡：tags 自带档位码 B → 真实档位
      { ...baseCard, profileId: 'p-import', cardKey: 'r18-import-demo', name: '卡C', goal: '目标C', tags: ['自定义', 'B'], sourceKind: null },
      // 自建卡：无档位码、无 tier、非 golden 卡号 → —（不编造）
      { ...baseCard, profileId: 'p-none', cardKey: 'r18-import-no-tier', name: '卡D', goal: '目标D', tags: ['自定义'], sourceKind: null },
      // 旧后端：tier 字段缺省且无档位信号 → —
      { ...baseCard, profileId: 'p-legacy', cardKey: 'r18-legacy-no-tier', name: '卡E', goal: '目标E', tags: ['自定义'] },
    ], 4);
    const w = mount(VirtualLearnerCards);
    await flushPromises();
    // 卡片视图同口径：有档位的显示档位徽标，无档位的不补假徽标
    expect(w.find('.vlc-wall').text()).toContain('B · 工程实操');
    const tableTab = w.findAll('.mk-subtab').find((b) => b.text().includes('表格'));
    await tableTab!.trigger('click');
    await nextTick();
    await flushPromises();
    const rows = w.findAll('.vlc-table tbody tr');
    const tierByName = Object.fromEntries(rows.map((r) => {
      const tds = r.findAll('td');
      return [tds[0].text().trim(), tds[2].text().trim()];
    }));
    expect(tierByName['卡A']).toBe('F5A · 诊断纠偏');
    expect(tierByName['卡B']).toBe('E · 窄目标');
    expect(tierByName['卡C']).toBe('B · 工程实操');
    expect(tierByName['卡D']).toBe('—');
    expect(tierByName['卡E']).toBe('—');
    w.unmount();
  });
});
