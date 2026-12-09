/**
 * 批量态必须有常驻退出位（2026-12-08 外部走查 P2-1）。
 *
 * 事故形态：点开「批量选择」后一张卡都不勾 —— 「批量选择」按钮因 `!pickMode` 隐藏，
 * 而唯一能退出批量态的「取消选择」挂在 `v-if="selected.length"` 的批量条里，
 * selected 为 0 时整条不渲染。两条出口同时归零，用户只能刷新或切页。
 *
 * 2026-12-09：原用例读 `.vue` 源码正则来锁模板（`/ !pickMode /`、`/ exitPickMode\(\) /`），
 * 属已下线的源码扫描型断言。这里改挂载后按渲染结果断言——同一个缺陷由
 * 「批量态下按钮文案变成退出、点它回到非批量态、勾选一并清空」三条行为覆盖。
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

/** 卡头那颗批量开关：非批量态写「批量选择」，批量态写「退出批量」 */
function pickToggle(w: ReturnType<typeof mount>) {
  return w.findAll('button').find((b) => /批量选择|退出批量/.test(b.text()));
}

describe('VirtualLearnerCards · 批量态退出入口（P2-1）', () => {
  beforeEach(() => {
    cardsIndexMock.mockReset();
    cardsIndexMock.mockImplementation(async () => ({
      data: {
        data: {
          // 两张卡：pagedCards 非空，批量开关才会渲染
          cards: [
            { profileId: 'p1', userId: 'u1', cardKey: 'k1', name: '甲', goal: '目标一', opening: null, knowledgeLevel: 'beginner', tags: [], preset: false, sourceKind: 'web', email: null },
            { profileId: 'p2', userId: 'u2', cardKey: 'k2', name: '乙', goal: '目标二', opening: null, knowledgeLevel: 'beginner', tags: [], preset: false, sourceKind: 'web', email: null },
          ],
          summary: { total: 2, builtin: 0, custom: 2 },
        },
      },
    }));
  });

  it('批量态下开关仍然在，文案变成「退出批量」（不能整颗藏掉）', async () => {
    const w = mount(VirtualLearnerCards);
    await flushPromises();

    const before = pickToggle(w);
    expect(before).toBeTruthy();
    expect(before!.text()).toContain('批量选择');

    await before!.trigger('click');
    await nextTick();

    const during = pickToggle(w);
    // 关键：一颗都不勾的时候，这颗按钮必须还在，且可退出
    expect(during).toBeTruthy();
    expect(during!.text()).toContain('退出批量');
    expect(during!.attributes('aria-pressed')).toBe('true');

    w.unmount();
  });

  it('点「退出批量」回到非批量态，勾选框的常驻可见态随批量态一起撤掉', async () => {
    const w = mount(VirtualLearnerCards);
    await flushPromises();

    await pickToggle(w)!.trigger('click');
    await nextTick();
    // 批量态：勾选框常驻可见（不必悬停）
    expect(w.findAll('.vlc-card__pick--always').length).toBe(2);

    await pickToggle(w)!.trigger('click');
    await nextTick();

    expect(pickToggle(w)!.text()).toContain('批量选择');
    expect(pickToggle(w)!.attributes('aria-pressed')).toBe('false');
    expect(w.findAll('.vlc-card__pick--always').length).toBe(0);

    w.unmount();
  });

  it('退出后再进入，上一轮的勾选不残留', async () => {
    const w = mount(VirtualLearnerCards);
    await flushPromises();

    await pickToggle(w)!.trigger('click');
    await nextTick();
    const box = w.find('.vlc-card__pick input');
    expect(box.exists()).toBe(true);
    await box.trigger('change');
    await nextTick();
    // 勾上一条后批量条出现（有「取消选择」）
    expect(w.text()).toContain('取消选择');

    // 从开关退出（而不是点批量条里的取消），勾选同样要清
    await pickToggle(w)!.trigger('click');
    await nextTick();
    await pickToggle(w)!.trigger('click');
    await nextTick();

    expect(w.text()).not.toContain('取消选择');
    const reBox = w.find('.vlc-card__pick input');
    expect(reBox.exists()).toBe(true);
    expect((reBox.element as HTMLInputElement).checked).toBe(false);

    w.unmount();
  });
});
