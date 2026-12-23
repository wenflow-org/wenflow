/**
 * 卡库「加载内置卡库」与空库引导（2026-12-04 用户拍板：不再预制，以加载 / 导入为主）。
 *
 * 背景：卡库曾由启动期自动播种（仅空库），运营看不到「加载」这个动作，新库打开时
 * 100 张卡凭空出现。改成显式加载后：
 * 1. 空库时主操作是「加载内置卡库」，而不是让人以为卡库坏了；
 * 2. 加载是幂等补缺，结果如实报「新增 / 跳过 / 失败」；
 * 3. 精简部署没有内置卡库文件时，空态退回「导入第一张卡」，按钮不显示。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';

const {
  openSubPageMock,
  cardsIndexMock,
  libraryInfoMock,
  libraryLoadMock,
  cleanupPreviewMock,
  cleanupExecMock,
  batchDeleteMock,
} = vi.hoisted(() => ({
  openSubPageMock: vi.fn(),
  cardsIndexMock: vi.fn(),
  libraryInfoMock: vi.fn(),
  libraryLoadMock: vi.fn(),
  cleanupPreviewMock: vi.fn(),
  cleanupExecMock: vi.fn(),
  batchDeleteMock: vi.fn(),
}));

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
    cardsExport: vi.fn(),
    cardsDetail: vi.fn(),
    cardsValidate: vi.fn(),
    cardsImport: vi.fn(),
    generatePersona: vi.fn(),
    startVirtualLearnerStoryGeneration: vi.fn(),
    cardsTasks: vi.fn(),
    cardsClone: vi.fn(),
    cardsLibraryInfo: libraryInfoMock,
    cardsLibraryLoad: libraryLoadMock,
    cardsCleanupPreview: cleanupPreviewMock,
    cardsCleanup: cleanupExecMock,
    cardsBatchDelete: batchDeleteMock,
  },
}));
vi.mock('../useConfirm', () => ({
  askConfirm: vi.fn(async () => true),
  doneConfirm: vi.fn(),
  failConfirm: vi.fn(),
}));
vi.mock('@/utils/toast', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));
vi.mock('../live', async () => {
  const { ref } = await import('vue');
  return {
    errMsg: (e: unknown) => String(e),
    markVirtualsMutated: vi.fn(),
    liveCreateVirtual: vi.fn(),
    liveRefreshSeq: ref(0),
  };
});

import VirtualLearnerCards from '../VirtualLearnerCards.vue';
import { toast } from '@/utils/toast';

const emptyIndex = () => ({
  data: { data: { cards: [], summary: { total: 0, builtin: 0, custom: 0, derived: 0 } } },
});

const mountPage = async () => {
  const w = mount(VirtualLearnerCards);
  await flushPromises();
  return w;
};

describe('卡库加载内置卡库（2026-12-04 不再预制）', () => {
  beforeEach(() => {
    openSubPageMock.mockClear();
    cardsIndexMock.mockReset().mockImplementation(async () => emptyIndex());
    libraryInfoMock.mockReset().mockImplementation(async () => ({ data: { data: { available: true, total: 100 } } }));
    libraryLoadMock.mockReset().mockImplementation(async () => ({
      data: {
        data: {
          results: [{ cardKey: 'golden-a', action: 'created' }],
          summary: { total: 100, created: 100, updated: 0, skipped: 0, failed: 0 },
        },
      },
    }));
    (toast.success as unknown as ReturnType<typeof vi.fn>).mockClear();
    (toast.error as unknown as ReturnType<typeof vi.fn>).mockClear();
    (toast.warning as unknown as ReturnType<typeof vi.fn>).mockClear();
  });

  it('空库时主操作是「加载内置卡库（N 张）」，并给出「或导入」的次入口', async () => {
    const w = await mountPage();
    const empty = w.find('.mk-empty');
    expect(empty.text()).toContain('卡库还是空的');
    expect(empty.text()).toContain('加载内置卡库（100 张）');
    expect(empty.text()).toContain('或导入自己的卡文档');
    expect(w.find('.vlc-empty__alt').exists()).toBe(true);
    w.unmount();
  });

  it('点「加载内置卡库」调后端并报新增 / 跳过，随后刷新卡墙', async () => {
    const w = await mountPage();
    cardsIndexMock.mockClear();
    await w.find('.mk-empty__action').trigger('click');
    await flushPromises();

    expect(libraryLoadMock).toHaveBeenCalledTimes(1);
    expect(toast.success).toHaveBeenCalledWith('内置卡库已加载：新增 100 · 跳过 0');
    expect(cardsIndexMock).toHaveBeenCalled();
    w.unmount();
  });

  it('部分卡失败时用 warning 而非 success（不让失败混进「已加载」的成功口径）', async () => {
    libraryLoadMock.mockImplementation(async () => ({
      data: {
        data: {
          results: [{ cardKey: 'broken', action: 'failed', reason: 'dup' }],
          summary: { total: 100, created: 98, updated: 0, skipped: 1, failed: 1 },
        },
      },
    }));
    const w = await mountPage();
    await w.find('.mk-empty__action').trigger('click');
    await flushPromises();

    expect(toast.warning).toHaveBeenCalledWith('内置卡库已加载：新增 98 · 跳过 1 · 失败 1');
    expect(toast.success).not.toHaveBeenCalled();
    w.unmount();
  });

  it('精简部署没有内置卡库文件时：不显示加载按钮，空态引导导入', async () => {
    libraryInfoMock.mockImplementation(async () => ({
      data: { data: { available: false, total: 0, reason: '当前部署不包含内置卡库文件（精简部署属预期），请改用导入卡' } },
    }));
    const w = await mountPage();

    expect(w.find('.mk-empty').text()).toContain('导入第一张卡');
    expect(w.find('.mk-empty').text()).toContain('精简部署');
    expect(w.find('.vlc-empty__alt').exists()).toBe(false);
    // 页头也不出现加载按钮
    const headerButtons = w.findAll('.mk-pagehead button').map((b) => b.text());
    expect(headerButtons.some((t) => t.includes('加载卡库'))).toBe(false);
    w.unmount();
  });

  it('页头「同步预置卡库」在库还有缺口时可见；库已满时自动隐去', async () => {
    const w = await mountPage();
    /* 2026-12-05 走查 P0：低频的加载动作从「顶栏常驻 + 叫『加载卡库 (100 张)』」
       改为「有缺口才出现 + 叫『同步预置卡库』」——它做的是幂等补缺，
       预置卡全量入库后常驻顶栏只是误触风险。 */
    const header = w.findAll('button').map((b) => b.text());
    expect(header.some((t) => t.includes('同步预置卡库'))).toBe(true);
    // 旧文案不再出现
    expect(header.some((t) => t.includes('加载卡库（100 张）'))).toBe(false);
    w.unmount()
  })

  it('库内卡数已达预置总量时，「同步预置卡库」不再出现在顶栏', async () => {
    /* 用一张真实形态的卡 + summary.total=100 表达「库已满」——
       libraryNeedsSync 只读 summary.total 与 libraryInfo.total，不需要真渲染 100 张卡。 */
    cardsIndexMock.mockImplementation(async () => ({
      data: {
        data: {
          cards: [{
            profileId: 'p0', userId: 'u0', cardKey: 'golden-0', name: '卡0',
            goal: '', opening: null, knowledgeLevel: 'beginner', tags: [], preset: true, sourceKind: 'synthetic', email: null,
          }],
          summary: { total: 100, builtin: 100, custom: 0, derived: 0 },
        },
      },
    }))
    const w = await mountPage()
    const header = w.findAll('button').map((b) => b.text())
    expect(header.some((t) => t.includes('同步预置卡库'))).toBe(false)
    w.unmount()
  })

  it('库内总数高于内置卡库时展示「旧版退场卡」提醒与清理入口，并支持批量删除选中卡', async () => {
    libraryInfoMock.mockImplementation(async () => ({ data: { data: { available: true, total: 60 } } }));
    cardsIndexMock.mockImplementation(async () => ({
      data: {
        data: {
          cards: [
            {
              profileId: 'p-1', userId: null, cardKey: 'golden-1', name: '卡一',
              goal: '目标一', opening: '开场白一', knowledgeLevel: 'beginner', tags: ['A'], preset: false, sourceKind: 'synthetic', email: null,
            },
            {
              profileId: 'p-2', userId: null, cardKey: 'golden-2', name: '卡二',
              goal: '目标二', opening: '开场白二', knowledgeLevel: 'intermediate', tags: ['B'], preset: false, sourceKind: 'synthetic', email: null,
            },
          ],
          summary: { total: 100, builtin: 0, custom: 0, derived: 0 },
        },
      },
    }));
    batchDeleteMock.mockResolvedValue({ data: { data: { deleted: ['p-1'], skipped: [], errors: [] } } });

    const w = await mountPage();
    expect(w.text()).toContain('当前库内共 100 张卡，现行内置卡库为 60 张');

    // 进入批量模式并选中第一张卡，触发批量删除
    const pickBtn = w.findAll('button').find((b) => b.text() === '批量选择');
    expect(pickBtn).toBeDefined();
    await pickBtn!.trigger('click');
    const checkbox = w.find('.vlc-card__pick input[type="checkbox"]');
    await checkbox.setValue(true);
    await flushPromises();

    const batchDelBtn = w.findAll('button').find((b) => b.text() === '批量删除');
    expect(batchDelBtn).toBeDefined();
    await batchDelBtn!.trigger('click');
    await flushPromises();
    expect(batchDeleteMock).toHaveBeenCalledWith(['p-1']);
    w.unmount();
  })
})
