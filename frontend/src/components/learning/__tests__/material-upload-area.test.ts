/**
 * MaterialUploadArea：资料挂载器（2026-11-21 语义重构）的关键约束回归。
 *
 * 约束来源（资料跟路径生成走）：
 *   1. chips 展示的是**本次目标显式挂载**的资料（v-model），不再等于用户资料库；
 *   2. chip × = 从本次目标摘掉（emit 全量列表），**不调 DELETE /materials**——删文件只在 /library；
 *   3. 挂载选择弹层：只列上传来源（联网资料不冒充），勾选回填，上限 3 份；
 *   4. 上传成功 → 自动挂载；被拒收（扫描件等）→ 展示后端中文原因，且**不进挂载列表**；
 *   5. accept 只放开文本型扩展名；同一文件可重复选择（input.value 必须清空）。
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { mount, flushPromises } from '@vue/test-utils';
import MaterialUploadArea from '../MaterialUploadArea.vue';
import type { UploadedMaterial } from '@/api/materials';

const mockLibrary = vi.fn();
const mockUpload = vi.fn();
const mockRemove = vi.fn();

vi.mock('@/api/materials', () => ({
  getMaterialLibrary: (...args: unknown[]) => mockLibrary(...args),
  uploadMaterial: (...args: unknown[]) => mockUpload(...args),
  removeMaterial: (...args: unknown[]) => mockRemove(...args),
}));

function libraryOf(items: Array<Record<string, unknown>>) {
  const uploads = items.filter((item) => item.origin !== 'web');
  return {
    items,
    library: {
      total: items.length,
      uploadCount: uploads.length,
      webCount: items.length - uploads.length,
      uploadBytes: uploads.reduce((sum, item) => sum + (Number(item.size) || 0), 0),
      totalBytes: items.reduce((sum, item) => sum + (Number(item.size) || 0), 0),
      quotaBytes: 200 * 1024 * 1024,
    },
  };
}

const mountGlobal = {
  stubs: {
    RouterLink: { template: '<a><slot /></a>' },
    teleport: true,
  },
};

function baseMaterial(overrides: Record<string, unknown> = {}) {
  return {
    id: 'm1',
    name: '指南.txt',
    ext: '.txt',
    format: 'text',
    size: 100,
    charCount: 1200,
    structure: {
      pageCount: null, slideCount: 0, sheetCount: 0, headingCount: 3,
      tableCount: 0, listCount: 0, paragraphCount: 0, chunkCount: 0,
    },
    anchors: [],
    warnings: [],
    createdAt: '2026-09-22T00:00:00.000Z',
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockLibrary.mockResolvedValue(libraryOf([]));
});

/** v-model 双向绑定挂载：把组件 emit 的列表回写进 props，模拟父页面的真实接法 */
function mountVModel(initial: UploadedMaterial[] = []) {
  const state = { value: initial as UploadedMaterial[] };
  const wrapper = mount(MaterialUploadArea, {
    props: { modelValue: state.value },
    attrs: {
      'onUpdate:modelValue': (value: UploadedMaterial[]) => {
        state.value = value;
        void wrapper.setProps({ modelValue: value });
      },
    },
    global: mountGlobal,
  });
  return wrapper;
}

describe('MaterialUploadArea（挂载器语义）', () => {
  it('库和挂载都为空时整体退场（不占输入框上方的行）', async () => {
    const w = mount(MaterialUploadArea, { global: mountGlobal });
    await flushPromises();
    expect(w.classes()).toContain('mat-upload--empty');
  });

  it('空库点「资料」：弹层打开时不再套空态 display:none（否则弹层被祖先一起藏掉）', async () => {
    const w = mount(MaterialUploadArea, { global: mountGlobal });
    await flushPromises();
    await (w.vm as unknown as { openPicker: () => Promise<void> }).openPicker();
    await flushPromises();
    expect(w.classes(), '弹层打开仍带空态类 → position:fixed 弹层随祖先 display:none 消失').not.toContain('mat-upload--empty');
    expect(w.find('.mat-upload__picker').exists()).toBe(true);
  });

  it('库里有文件但未挂载 → 不渲染任何说明行（不占输入框上方空间），库文件也不冒充 chips', async () => {
    mockLibrary.mockResolvedValue(libraryOf([baseMaterial()]));
    const w = mount(MaterialUploadArea, { global: mountGlobal });
    await flushPromises();
    expect(w.classes()).not.toContain('mat-upload--empty');
    // 说明性文案彻底撤出 composer（2026-11-21 走查）：挂载语义只在挂载弹层里交代
    expect(w.find('.mat-upload__meta').exists()).toBe(false);
    expect(w.find('.mat-upload__note').exists()).toBe(false);
    // 库文件不再冒充已挂载 chips
    expect(w.find('.mat-upload__chips').exists()).toBe(false);
  });

  it('挂载弹层底栏只留上传新文件与完成；无管理资料库、无「最多 3 份/勾选后」冗余文案', async () => {
    mockLibrary.mockResolvedValue(libraryOf([baseMaterial()]));
    const w = mount(MaterialUploadArea, { global: mountGlobal });
    await flushPromises();
    await (w.vm as unknown as { openPicker: () => Promise<void> }).openPicker();
    await flushPromises();
    expect(w.text()).not.toContain('管理资料库');
    expect(w.find('.mat-upload__picker-lib').exists()).toBe(false);
    expect(w.find('.mat-upload__picker-browse').exists()).toBe(false);
    expect(w.find('.mat-upload__picker-upload').text()).toContain('上传新文件');
    expect(w.find('.mat-upload__picker-done').text()).toBe('完成');
    // 空挂载打开 → 默认直接进资料库 tab，不用先点「从资料库选择」
    const tabs = w.findAll('.mk-subtab');
    expect(tabs.map((t) => t.text())).toEqual(['本次挂载0', '资料库1']);
    expect(tabs[1].attributes('aria-selected')).toBe('true');
    expect(w.find('.mat-upload__picker-hint').exists()).toBe(false);
    expect(w.find('.mat-upload__picker-sub').exists()).toBe(false);
    expect(w.text()).not.toContain('勾选后');
    expect(w.text()).not.toContain('最多');
    expect(w.text()).not.toContain('随本次目标进入路径生成');
  });

  it('v-model 挂载列表 → chips 展示；× 只摘挂载并 emit 全量列表，不删库文件', async () => {
    const m1 = baseMaterial();
    const m2 = baseMaterial({ id: 'm2', name: '笔记.md', charCount: 800 });
    const w = mount(MaterialUploadArea, {
      props: { modelValue: [m1, m2] },
      global: mountGlobal,
    });
    await flushPromises();

    const chips = w.findAll('.mat-upload__chip:not(.mat-upload__chip--more)');
    expect(chips.length).toBe(2);
    expect(chips[0].text()).toContain('指南.txt');

    await w.find('.mat-upload__chip-x').trigger('click');
    await flushPromises();

    const updates = w.emitted('update:modelValue');
    expect(updates).toBeTruthy();
    const latest = (updates as unknown[][][]).at(-1)![0] as Array<{ id: string }>;
    expect(latest.map((item) => item.id)).toEqual(['m2']);
    // 关键：摘掉 ≠ 删除资料库文件
    expect(mockRemove).not.toHaveBeenCalled();
  });

  it('挂载选择弹层：有挂载先看本次已挂载；切资料库后只列上传来源、勾选回填、第 4 份被禁用', async () => {
    const uploads = [1, 2, 3, 4].map((i) => baseMaterial({ id: `m${i}`, name: `资料${i}.txt` }));
    const web = baseMaterial({ id: 'w1', name: '联网资料.md', origin: 'web' });
    mockLibrary.mockResolvedValue(libraryOf([...uploads, web]));
    const w = mount(MaterialUploadArea, {
      props: { modelValue: [uploads[0], uploads[1], uploads[2]] },
      global: mountGlobal,
    });
    await flushPromises();

    await (w.vm as unknown as { openPicker: () => Promise<void> }).openPicker();
    await flushPromises();

    // 已挂载时默认先看本次已挂载的 3 份，资料库不抢首屏
    expect(w.findAll('.mat-upload__picker-row').length).toBe(3);
    const libraryTab = w.findAll('.mk-subtab').find((t) => t.text().includes('资料库'))!;
    expect(libraryTab.attributes('aria-selected')).toBe('false');

    // 切到资料库 tab → 未挂载的第 4 份出现，联网资料仍不进弹层
    await libraryTab.trigger('click');
    await flushPromises();
    expect(w.findAll('.mk-subtab').find((t) => t.text().includes('资料库'))!.attributes('aria-selected')).toBe('true');
    const rows = w.findAll('.mat-upload__picker-row');
    expect(rows.length).toBe(4); // 已挂载 3 + 库里未挂载 1；联网资料被过滤
    expect(w.text()).not.toContain('联网资料.md');
    // 前 3 份已挂载（勾选），第 4 份 disabled
    const boxes = w.findAll('.mat-upload__picker-row input[type="checkbox"]');
    expect((boxes[0].element as HTMLInputElement).checked).toBe(true);
    expect((boxes[3].element as HTMLInputElement).disabled).toBe(true);
  });

  it('新对话（什么都没挂）打开弹层直接落在资料库页；切「本次挂载」才看空态', async () => {
    mockLibrary.mockResolvedValue(libraryOf([baseMaterial()]));
    const w = mount(MaterialUploadArea, { global: mountGlobal });
    await flushPromises();
    await (w.vm as unknown as { openPicker: () => Promise<void> }).openPicker();
    await flushPromises();

    expect(w.findAll('.mat-upload__picker-row').length).toBe(1);
    expect(w.find('.mat-upload__picker-empty').exists()).toBe(false);
    await w.findAll('.mk-subtab')[0].trigger('click');
    await flushPromises();
    expect(w.findAll('.mat-upload__picker-row').length).toBe(0);
    expect(w.find('.mat-upload__picker-empty').text()).toContain('还没有挂载资料');
  });

  it('资料多时：本地搜索按文件名过滤，显示匹配计数，无结果给空态', async () => {
    const many = Array.from({ length: 24 }, (_, i) => baseMaterial({
      id: `m${i}`,
      name: i === 0 ? '量子力学笔记.pdf' : `课程资料-${i}.txt`,
    }));
    mockLibrary.mockResolvedValue(libraryOf(many));
    const w = mount(MaterialUploadArea, { global: mountGlobal });
    await flushPromises();
    await (w.vm as unknown as { openPicker: () => Promise<void> }).openPicker();
    await flushPromises();

    expect(w.findAll('.mat-upload__picker-row').length).toBe(24);
    expect(w.find('.mat-upload__picker-result').text()).toBe('共 24 份');
    const search = w.find('.mat-upload__picker-search');
    await search.setValue('量子');
    await flushPromises();
    expect(w.findAll('.mat-upload__picker-row').length).toBe(1);
    expect(w.findAll('.mat-upload__picker-row')[0].text()).toContain('量子力学笔记.pdf');
    expect(w.find('.mat-upload__picker-result').text()).toBe('找到 1 / 24 份');
    await search.setValue('不存在的关键词');
    await flushPromises();
    expect(w.findAll('.mat-upload__picker-row').length).toBe(0);
    expect(w.find('.mat-upload__picker-empty').text()).toContain('没有找到匹配的资料');
    await search.setValue('');
    await flushPromises();
    expect(w.findAll('.mat-upload__picker-row').length).toBe(24);
  });

  it('设计色：挂载器的交互强调用暗色可读的 --mk-blue-text，不回到暗底深蓝 --blue-deep', () => {
    const src = [readFileSync(resolve(process.cwd(), 'src/components/learning/MaterialUploadArea.vue'), 'utf8'),
      readFileSync(resolve(process.cwd(), 'src/components/learning/MaterialUploadArea.css'), 'utf8')].join('\n');
    expect(src).not.toContain('--blue-deep');
    expect(src).toContain('--mk-blue-text');
    // 次操作「上传新文件」常态是正文色描边按钮，悬停才提亮；不做成暗底蓝字。
    const uploadRule = src.slice(src.indexOf('.mat-upload__picker-upload {'), src.indexOf('}', src.indexOf('.mat-upload__picker-upload {')));
    expect(uploadRule).toContain('color: var(--ink)');
  });

  it('弹层取消勾选 → emit 列表摘掉该项', async () => {
    const m1 = baseMaterial();
    const m2 = baseMaterial({ id: 'm2', name: '笔记.md', charCount: 800 });
    mockLibrary.mockResolvedValue(libraryOf([m1, m2]));
    const w = mount(MaterialUploadArea, {
      props: { modelValue: [m1] },
      global: mountGlobal,
    });
    await flushPromises();
    await (w.vm as unknown as { openPicker: () => Promise<void> }).openPicker();
    await flushPromises();

    // m1 已挂载（勾选）→ 再点取消勾选
    const firstBox = w.find('.mat-upload__picker-row input[type="checkbox"]');
    expect((firstBox.element as HTMLInputElement).checked).toBe(true);
    await firstBox.setValue(false);
    await flushPromises();

    const updates = w.emitted('update:modelValue');
    const latest = (updates as unknown[][][]).at(-1)![0] as Array<{ id: string }>;
    expect(latest).toEqual([]);
  });

  it('上传成功 → 自动挂载（emit 含新项），完整元信息在 title', async () => {
    mockUpload.mockResolvedValue(baseMaterial());
    mockLibrary
      .mockResolvedValueOnce(libraryOf([]))
      .mockResolvedValueOnce(libraryOf([baseMaterial()]));
    const w = mountVModel();
    await flushPromises();

    await (w.vm as unknown as { addFiles: (files: File[]) => Promise<void> })
      .addFiles([new File(['x'], '指南.txt', { type: 'text/plain' })]);
    await flushPromises();

    expect(mockUpload).toHaveBeenCalledTimes(1);
    const updates = w.emitted('update:modelValue');
    const latest = (updates as unknown[][][]).at(-1)![0] as Array<{ id: string; name: string }>;
    expect(latest.map((item) => item.id)).toEqual(['m1']);
    const chip = w.find('.mat-upload__chip');
    expect(chip.text()).toContain('指南.txt');
    expect(chip.attributes('title')).toContain('1200 字');
    expect(chip.attributes('title')).toContain('3 个小标题');
  });

  it('被拒收（扫描件）→ 展示后端中文原因，且不进挂载列表', async () => {
    mockUpload.mockRejectedValue({ message: '这份文件没有可提取的文本（多为扫描件或图片型 PDF），暂时读不了' });
    const w = mount(MaterialUploadArea, { global: mountGlobal });
    await flushPromises();

    await (w.vm as unknown as { addFiles: (files: File[]) => Promise<void> })
      .addFiles([new File(['x'], '扫描件.pdf')]);
    await flushPromises();

    expect(w.find('.mat-upload__error').text()).toContain('没有可提取的文本');
    expect(w.find('.mat-upload__chips').exists()).toBe(false);
    expect(w.emitted('update:modelValue')).toBeFalsy();
  });

  it('多选上传时逐份处理并自动挂载：一份失败不影响其余', async () => {
    mockUpload
      .mockRejectedValueOnce({ message: '暂不支持 .doc' })
      .mockResolvedValueOnce(baseMaterial({ id: 'm2', name: '笔记.md', charCount: 800 }));
    mockLibrary
      .mockResolvedValueOnce(libraryOf([]))
      .mockResolvedValueOnce(libraryOf([baseMaterial({ id: 'm2', name: '笔记.md', charCount: 800 })]));
    const w = mount(MaterialUploadArea, { global: mountGlobal });
    await flushPromises();

    await (w.vm as unknown as { addFiles: (files: File[]) => Promise<void> })
      .addFiles([new File(['x'], '旧.doc'), new File(['y'], '笔记.md')]);
    await flushPromises();

    expect(mockUpload).toHaveBeenCalledTimes(2);
    expect(w.find('.mat-upload__error').text()).toContain('暂不支持 .doc');
    const updates = w.emitted('update:modelValue');
    const latest = (updates as unknown[][][]).at(-1)![0] as Array<{ id: string }>;
    expect(latest.map((item) => item.id)).toEqual(['m2']);
  });

  it('挂载满 3 份后再拖入上传：不自动追加并提示上限', async () => {
    const attached = [1, 2, 3].map((i) => baseMaterial({ id: `m${i}`, name: `资料${i}.txt` }));
    mockUpload.mockResolvedValue(baseMaterial({ id: 'm9', name: '新文件.txt' }));
    const w = mount(MaterialUploadArea, {
      props: { modelValue: attached },
      global: mountGlobal,
    });
    await flushPromises();

    await (w.vm as unknown as { addFiles: (files: File[]) => Promise<void> })
      .addFiles([new File(['x'], '新文件.txt', { type: 'text/plain' })]);
    await flushPromises();

    expect(w.find('.mat-upload__error').text()).toContain('最多挂载 3 份');
    const updates = w.emitted('update:modelValue');
    // 满载时不上报新列表（挂载集不变）
    expect(updates).toBeFalsy();
  });

  it('accept 只放开文本型扩展名，不含图片与 legacy .doc', async () => {
    const w = mount(MaterialUploadArea, { global: mountGlobal });
    await flushPromises();
    const accept = w.find('input[type="file"]').attributes('accept') || '';
    expect(accept).toContain('.pdf');
    expect(accept).toContain('.docx');
    expect(accept).toContain('.pptx');
    expect(accept).toContain('.txt');
    expect(accept).not.toContain('.png');
    expect(accept).not.toContain('.doc,');
  });

  it('选择文件后清空 input.value，保证同名文件可再次选择', async () => {
    mockUpload.mockResolvedValue(baseMaterial());
    const w = mount(MaterialUploadArea, { global: mountGlobal });
    await flushPromises();

    const input = w.find('input[type="file"]').element as HTMLInputElement;
    Object.defineProperty(input, 'files', {
      value: [new File(['x'], 'a.txt', { type: 'text/plain' })],
      configurable: true,
    });
    await w.find('input[type="file"]').trigger('change');
    await flushPromises();

    expect(mockUpload).toHaveBeenCalledTimes(1);
    expect(input.value).toBe('');
  });
});
