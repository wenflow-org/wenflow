/**
 * 学习者卡库 · 表格视图「档位」列回归（2026-12-21 走查）。
 *
 * 现象报告：表格视图每行「档位」都显示「—」，而卡片视图有值。
 * 现实现两视图读同一份 cards[].tags、同一个 cardTier()/tierLabel() 口径；
 * 这里挂载后切到表格，锁住「有档位标签的卡在表格里显示中文档位、无档位标签才显示 —」。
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
vi.mock('@/utils/toast', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));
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
  userId: 'u1', opening: null, knowledgeLevel: 'beginner', preset: false, sourceKind: 'synthetic', email: null,
  derivedFrom: null, taskCount: 1, firstTaskTitle: null, derivedCount: 0,
};

describe('VirtualLearnerCards · 表格视图档位列', () => {
  beforeEach(() => {
    cardsIndexMock.mockReset();
    cardsIndexMock.mockImplementation(async () => ({
      data: {
        data: {
          cards: [
            { ...baseCard, profileId: 'p1', cardKey: 'frontier-F95', name: '卡一', goal: '目标一', tags: ['frontier-100', 'F5A', 'repair'], taskCount: 2 },
            { ...baseCard, profileId: 'p2', cardKey: 'golden-E03-catti', name: '卡二', goal: '目标二', tags: ['golden-100', 'E', 'mastery'] },
            { ...baseCard, profileId: 'p3', cardKey: 'custom-1', name: '卡三', goal: '目标三', tags: ['自定义'] },
          ],
          summary: { total: 3, builtin: 0, custom: 3, derived: 0 },
        },
      },
    }));
  });

  it('切到表格：档位列按 tags 映射为「档位码 · 中文名」，不是一律 —', async () => {
    const w = mount(VirtualLearnerCards);
    await flushPromises();
    // 卡片视图：同一张卡也显示档位标签（两视图同源）
    expect(w.find('.vlc-wall').text()).toContain('F5A · 诊断纠偏');

    const tableTab = w.findAll('.mk-subtab').find((b) => b.text().includes('表格'));
    expect(tableTab).toBeTruthy();
    await tableTab!.trigger('click');
    await nextTick();
    await flushPromises();

    const rows = w.findAll('.vlc-table tbody tr');
    expect(rows.length).toBe(3);
    const tierOf = (i: number) => rows[i].findAll('td')[2].text().trim();
    // 卡墙默认按档位正序：E（golden）在 F5A（frontier）前，无档位卡排最后
    expect(tierOf(0)).toBe('E · 窄目标');
    expect(tierOf(1)).toBe('F5A · 诊断纠偏');
    // 没有任何档位标签的卡才回退「—」
    expect(tierOf(2)).toBe('—');
    w.unmount();
  });
});
