import { describe, expect, it, vi, beforeEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { chooseMkSelect, mkSelectValue } from '@/components/mk/__tests__/mkSelect';
import V2Library from '../V2Library.vue';

const mockLibrary = vi.fn();
const mockRead = vi.fn();
const mockRemove = vi.fn();
const mockUpload = vi.fn();

vi.mock('@/api/materials', () => ({
  getMaterialLibrary: (...args: unknown[]) => mockLibrary(...args),
  readMaterial: (...args: unknown[]) => mockRead(...args),
  removeMaterial: (...args: unknown[]) => mockRemove(...args),
  uploadMaterial: (...args: unknown[]) => mockUpload(...args),
}));
vi.mock('@/utils/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

function baseItem(overrides: Record<string, unknown> = {}) {
  return {
    id: 'm1',
    name: '公司合规手册.md',
    ext: '.md',
    format: 'md',
    size: 2048,
    charCount: 12000,
    structure: {
      pageCount: null, slideCount: 0, sheetCount: 0, headingCount: 3,
      tableCount: 0, listCount: 0, paragraphCount: 0, chunkCount: 0,
    },
    anchors: [{ heading: '合规风险管理', location: '1', preview: '' }],
    warnings: [],
    createdAt: '2026-10-01T00:00:00.000Z',
    origin: 'upload',
    brief: {
      docType: '手册',
      subject: '公司合规',
      audience: '员工',
      overview: '公司合规与风险管理的基础要求。',
      naturalDivisions: ['按主题'],
      toc: [{ title: '合规风险管理', gist: '风险识别与处理' }],
    },
    ...overrides,
  };
}

function libraryOf(items: Array<Record<string, unknown>>) {
  const uploads = items.filter((item) => item.origin !== 'web');
  return {
    items,
    library: {
      total: items.length,
      uploadCount: uploads.length,
      webCount: items.length - uploads.length,
      totalBytes: items.reduce((sum, item) => sum + (Number(item.size) || 0), 0),
      quotaBytes: 200 * 1024 * 1024,
    },
  };
}

const mountGlobal = {
  stubs: {
    V2Nav: true,
    V2Footer: { template: '<footer class="v2footer" />' },
    RouterLink: { template: '<a><slot /></a>' },
  },
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe('V2Library', () => {
  it('空库渲染上传空态', async () => {
    mockLibrary.mockResolvedValue(libraryOf([]));
    const w = mount(V2Library, { global: mountGlobal });
    await flushPromises();

    expect(w.text()).toContain('资料库还是空的');
    expect(w.text()).toContain('上传资料');
  });

  // 2026-11-04：空库同屏曾出现两个「上传资料」（页头 PRIMARY + 空态 CTA）。
  // 上传入口每屏只保留一个：空态走居中 CTA，有资料后走页头按钮（同 V2LearningPaths）。
  it('上传入口每屏仅一个：空态走居中 CTA，有资料走页头按钮', async () => {
    mockLibrary.mockResolvedValue(libraryOf([]));
    const empty = mount(V2Library, { global: mountGlobal });
    await flushPromises();
    expect(empty.findAll('button.library__upload').length).toBe(0);
    expect(empty.findAll('button.v2result__action').length).toBe(1);
    expect(empty.findAll('button').filter((b) => b.text().includes('上传资料')).length).toBe(1);

    mockLibrary.mockResolvedValue(libraryOf([baseItem()]));
    const filled = mount(V2Library, { global: mountGlobal });
    await flushPromises();
    expect(filled.findAll('button.library__upload').length).toBe(1);
    expect(filled.findAll('button.v2result__action').length).toBe(0);
  });

  it('渲染资料、统计与来源，并支持搜索过滤', async () => {
    mockLibrary.mockResolvedValue(
      libraryOf([
        baseItem({
          usage: {
            pathCount: 1,
            adoptedPathCount: 1,
            refCount: 2,
            paths: [
              { pathId: 'p1', pathTitle: '健康管理师备考路径', adopted: true, refCount: 2, updatedAt: null },
            ],
          },
        }),
        baseItem({
          id: 'w1',
          name: '联网指南.md',
          origin: 'web',
          brief: null,
          anchors: [],
        }),
      ])
    );
    const w = mount(V2Library, { global: mountGlobal });
    await flushPromises();

    expect(w.text()).toContain('公司合规手册.md');
    expect(w.text()).toContain('联网指南.md');
    // 2026-12-16：来源页签改 MkSubTabs（count 走 __count 小角标，文案不再带空格）。
    expect(w.findAll('.library__tools .mk-subtab').map((tab) => tab.text())).toEqual(['全部2', '我上传1', '联网采集1']);
    expect(w.text()).toContain('健康管理师备考路径');
    expect(w.text()).toContain('引用 2 处');

    await w.find('input[type="search"]').setValue('合规');
    expect(w.text()).toContain('公司合规手册.md');
    expect(w.text()).not.toContain('联网指南.md');
  });

  it('顶部「已用」与资料卡同源：联网采集也计入，不再出现 73 KB 却写 0 B（R10）', async () => {
    mockLibrary.mockResolvedValue(
      libraryOf([
        baseItem({ id: 'u1', size: 12 * 1024 }),
        baseItem({ id: 'w1', name: '《指南》.pdf', origin: 'web', size: 72 * 1024 }),
      ])
    );
    const w = mount(V2Library, { global: mountGlobal });
    await flushPromises();
    expect(w.find('.library__sub').text()).toBe('2 份 · 已用 84 KB / 200 MB');
  });

  it('来源页签走 MkSubTabs：点击/方向键切换过滤，aria 关联结果 tabpanel', async () => {
    mockLibrary.mockResolvedValue(
      libraryOf([
        baseItem(),
        baseItem({ id: 'w1', name: '联网指南.md', origin: 'web', brief: null, anchors: [] }),
      ]),
    );
    const w = mount(V2Library, { global: mountGlobal });
    await flushPromises();

    const tabs = () => w.findAll('.library__tools .mk-subtab');
    expect(tabs().length).toBe(3);
    expect(tabs()[1].attributes('aria-selected')).toBe('false');
    expect(tabs()[1].attributes('aria-controls')).toBe('library-filter-panel-upload');
    expect(w.find('#library-filter-panel-all').exists()).toBe(true);
    expect(w.find('#library-filter-panel-all').attributes('role')).toBe('tabpanel');

    await tabs()[1].trigger('click');
    await flushPromises();
    expect(tabs()[1].attributes('aria-selected')).toBe('true');
    expect(w.text()).toContain('公司合规手册.md');
    expect(w.text()).not.toContain('联网指南.md');
    expect(w.find('#library-filter-panel-upload').exists()).toBe(true);

    // 方向键在同一行页签间移动并切换（MkSubTabs 键盘契约），切到「联网采集」。
    await tabs()[1].trigger('keydown', { key: 'ArrowRight' });
    await flushPromises();
    expect(tabs()[2].attributes('aria-selected')).toBe('true');
    expect(w.text()).not.toContain('公司合规手册.md');
    expect(w.text()).toContain('联网指南.md');
  });

  it('预览读取正文并展示摘要/原文', async () => {
    mockLibrary.mockResolvedValue(libraryOf([baseItem()]));
    mockRead.mockResolvedValue({ ...baseItem(), markdown: '合规风险管理的原文。' });
    const w = mount(V2Library, { global: mountGlobal });
    await flushPromises();

    await w.findAll('button').find((button) => button.text().includes('预览'))!.trigger('click');
    await flushPromises();

    expect(mockRead).toHaveBeenCalledWith('m1');
    expect(w.text()).toContain('合规风险管理的原文。');
  });

  it('删除弹层显示使用警示', async () => {
    mockLibrary.mockResolvedValue(
      libraryOf([
        baseItem({
          usage: {
            pathCount: 5,
            adoptedPathCount: 5,
            refCount: 9,
            paths: [
              { pathId: 'p1', pathTitle: '健康管理师备考路径', adopted: true, refCount: 4, updatedAt: null },
              { pathId: 'p2', pathTitle: '营养师基础路径', adopted: true, refCount: 3, updatedAt: null },
              { pathId: 'p3', pathTitle: '心理咨询入门路径', adopted: true, refCount: 2, updatedAt: null },
              { pathId: 'p4', pathTitle: '第四条路径', adopted: true, refCount: 0, updatedAt: null },
              { pathId: 'p5', pathTitle: '第五条路径', adopted: true, refCount: 0, updatedAt: null },
            ],
          },
        }),
        baseItem({ id: 'm2', name: '未引用资料.md' }),
      ])
    );
    const w = mount(V2Library, { global: mountGlobal });
    await flushPromises();

    await w.findAll('button').find((button) => button.text().includes('删除'))!.trigger('click');
    expect(w.text()).toContain('删除资料');
    expect(w.text()).toContain('原文、解析内容与检索索引将永久删除，无法恢复');
    expect(w.text()).toContain('这份资料已被 5 条路径引用');
    expect(w.text()).toContain('健康管理师备考路径、营养师基础路径、心理咨询入门路径 等 5 条');
    expect(w.text()).toContain('这些路径中引用它的原文将无法再打开，路径也不会自动重建');
    expect(w.text()).not.toContain('第四条路径');

    await w.findAll('button').find((button) => button.text() === '取消')!.trigger('click');
    const deleteButtons = w.findAll('button').filter((button) => button.text().includes('删除'));
    await deleteButtons[deleteButtons.length - 1].trigger('click');
    expect(w.text()).not.toContain('这份资料已被');
  });

  it('使用状态筛选与搜索叠加，空结果走无匹配出口', async () => {
    mockLibrary.mockResolvedValue(
      libraryOf([
        baseItem({
          usage: {
            pathCount: 1,
            adoptedPathCount: 1,
            refCount: 2,
            paths: [
              { pathId: 'p1', pathTitle: '健康管理师备考路径', adopted: true, refCount: 2, updatedAt: null },
            ],
          },
        }),
        baseItem({ id: 'm2', name: '未引用资料.md' }),
      ])
    );
    const w = mount(V2Library, { global: mountGlobal });
    await flushPromises();

    await chooseMkSelect(w, '使用状态筛选', 'used');
    expect(w.text()).toContain('公司合规手册.md');
    expect(w.text()).not.toContain('未引用资料.md');

    await chooseMkSelect(w, '使用状态筛选', 'unused');
    expect(w.text()).toContain('未引用资料.md');
    expect(w.text()).not.toContain('公司合规手册.md');

    await chooseMkSelect(w, '使用状态筛选', 'used');
    await w.find('input[type="search"]').setValue('不存在的关键词');
    expect(w.text()).toContain('没有匹配的资料');

    await w.findAll('button').find((button) => button.text().includes('清空筛选'))!.trigger('click');
    expect(w.text()).toContain('公司合规手册.md');
    expect(w.text()).toContain('未引用资料.md');
    expect(mkSelectValue(w, '使用状态筛选')).toBe('all');
  });
});
