/**
 * R13 /library 上传规则同源 + 站点页脚（v2footer）回归。
 *
 * A：文案 / input accept / 上传前拦截 / 单文件与总计大小提示必须来自
 *    utils/materialUpload 同一份清单，并与后端 document-parser.types.ts 的
 *    SUPPORTED_DOCUMENT_EXTS / LEGACY_DOCUMENT_EXTS / MAX_UPLOAD_BYTES 对齐。
 * B：V2Footer 在 loading / 空态 / 有内容 / 加载失败时都只渲染一次且在页尾。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';

const mockLibrary = vi.fn();
const mockUpload = vi.fn();
vi.mock('@/api/materials', () => ({
  getMaterialLibrary: (...args: unknown[]) => mockLibrary(...args),
  readMaterial: vi.fn(async () => ({ markdown: '' })),
  removeMaterial: vi.fn(async () => ({})),
  uploadMaterial: (...args: unknown[]) => mockUpload(...args),
}));
const { success } = vi.hoisted(() => ({ success: vi.fn() }));
vi.mock('@/utils/toast', () => ({ toast: { success, error: vi.fn() } }));

import V2Library from '../V2Library.vue';
import {
  MATERIAL_MAX_UPLOAD_BYTES,
  MATERIAL_UPLOAD_ACCEPT,
  MATERIAL_UPLOAD_EXTS,
  MATERIAL_UPLOAD_FORMAT_HINT,
  MATERIAL_UPLOAD_FORMATS,
  MATERIAL_UPLOAD_LEGACY_EXTS,
  formatMaterialBytes,
  formatMaterialUploadLimit,
  formatMaterialUploadRules,
  materialUploadProblem,
} from '@/utils/materialUpload';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../../../..');
const backendTypes = readFileSync(resolve(repoRoot, 'backend/src/services/materials/document-parser.types.ts'), 'utf8');
const backendParser = readFileSync(resolve(repoRoot, 'backend/src/services/materials/document-parser.ts'), 'utf8');
const backendRoutes = readFileSync(resolve(repoRoot, 'backend/src/routes/materials.routes.ts'), 'utf8');

function parseStringArray(source: string, name: string): string[] {
  const match = new RegExp(`export const ${name}\\s*=\\s*\\[([\\s\\S]*?)\\](?:\\s*as const)?\\s*;`).exec(source);
  expect(match, `后端缺少 ${name}`).toBeTruthy();
  return [...match![1].matchAll(/'([^']+)'/g)].map((item) => item[1]);
}

function parseByteConstant(source: string, name: string): number {
  const match = new RegExp(`export const ${name}\\s*=\\s*([0-9_ *]+);`).exec(source);
  expect(match, `后端缺少 ${name}`).toBeTruthy();
  return match![1].split('*').reduce((product, part) => product * Number(part.replace(/[_\\s]/g, '')), 1);
}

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
    anchors: [],
    warnings: [],
    createdAt: '2026-10-01T00:00:00.000Z',
    origin: 'upload',
    brief: null,
    ...overrides,
  };
}

function libraryOf(items: Array<Record<string, unknown>>, quotaBytes = 200 * 1024 * 1024) {
  const totalBytes = items.reduce((sum, item) => sum + (Number(item.size) || 0), 0);
  return {
    items,
    library: {
      total: items.length,
      uploadCount: items.length,
      webCount: 0,
      uploadBytes: totalBytes,
      totalBytes,
      usedBytes: totalBytes,
      quotaBytes,
    },
  };
}

const mountGlobal = {
  stubs: {
    V2Nav: true,
    V2Footer: { template: '<footer class="v2footer">footer</footer>' },
    RouterLink: { template: '<a><slot /></a>' },
  },
};

async function mountLibrary() {
  const w = mount(V2Library, { global: mountGlobal });
  await flushPromises();
  return w;
}

function fileOfSize(name: string, size: number): File {
  const file = new File(['x'], name);
  Object.defineProperty(file, 'size', { value: size, configurable: true });
  return file;
}

async function pickFiles(w: VueWrapper, files: File[]) {
  const input = w.find('input[type="file"]');
  Object.defineProperty(input.element, 'files', { value: files, configurable: true });
  await input.trigger('change');
  await flushPromises();
}

/** 页脚必须是 .v2-page 根节点的最后一个元素，且全页只有一个。 */
function expectFooterAtPageEnd(w: VueWrapper) {
  const root = w.element as HTMLElement;
  expect(root.classList.contains('v2-page')).toBe(true);
  expect(w.findAll('.v2footer').length).toBe(1);
  expect(root.lastElementChild?.classList.contains('v2footer')).toBe(true);
}

beforeEach(() => {
  vi.clearAllMocks();
  mockLibrary.mockResolvedValue(libraryOf([]));
});

describe('上传规则与后端同源', () => {
  it('前端允许的扩展名 = 后端 SUPPORTED_DOCUMENT_EXTS（OFFICE + PLAIN）', () => {
    const office = parseStringArray(backendTypes, 'OFFICE_DOCUMENT_EXTS').map((ext) => ext.replace(/^\./, ''));
    const plain = parseStringArray(backendTypes, 'PLAIN_TEXT_EXTS').map((ext) => ext.replace(/^\./, ''));
    expect([...MATERIAL_UPLOAD_EXTS].sort()).toEqual([...office, ...plain].sort());
    // 后端能解析的 RTF / EPUB 不再被前端 accept 漏掉
    expect(MATERIAL_UPLOAD_EXTS).toEqual(expect.arrayContaining(['rtf', 'epub', 'csv']));
  });

  it('旧版 .doc/.ppt/.xls 在后端是 legacy 名单，前端不放进 accept 且提示另存', () => {
    const legacy = parseStringArray(backendTypes, 'LEGACY_DOCUMENT_EXTS').map((ext) => ext.replace(/^\./, ''));
    expect([...MATERIAL_UPLOAD_LEGACY_EXTS].sort()).toEqual([...legacy].sort());
    const acceptParts = MATERIAL_UPLOAD_ACCEPT.split(',');
    for (const ext of legacy) {
      expect(acceptParts).not.toContain(`.${ext}`);
      const problem = materialUploadProblem({ name: `旧文档.${ext}`, size: 1024 }, 0, 200 * 1024 * 1024);
      expect(problem).toContain('另存为 .docx / .pptx / .xlsx');
    }
  });

  it('单文件上限与后端 MAX_UPLOAD_BYTES 同值，且路由与解析器都执行该上限', () => {
    expect(MATERIAL_MAX_UPLOAD_BYTES).toBe(parseByteConstant(backendTypes, 'MAX_UPLOAD_BYTES'));
    expect(MATERIAL_MAX_UPLOAD_BYTES).toBe(10 * 1024 * 1024);
    expect(backendRoutes).toMatch(/limits:\s*\{\s*fileSize:\s*MAX_UPLOAD_BYTES/);
    expect(backendParser).toContain('file.byteLength > MAX_UPLOAD_BYTES');
  });
});

describe('accept / 文案 / 大小提示同一来源', () => {
  it('accept 由格式清单生成：包含 docx/pptx/xlsx/rtf/epub，不含旧格式', () => {
    expect(MATERIAL_UPLOAD_ACCEPT).toBe(MATERIAL_UPLOAD_EXTS.map((ext) => `.${ext}`).join(','));
    for (const ext of ['docx', 'pptx', 'xlsx', 'rtf', 'epub']) {
      expect(MATERIAL_UPLOAD_ACCEPT.split(',')).toContain(`.${ext}`);
    }
    for (const legacy of ['.doc', '.ppt', '.xls']) {
      expect(MATERIAL_UPLOAD_ACCEPT.split(',')).not.toContain(legacy);
    }
    // 每个 label 都来自同一份格式清单
    expect(MATERIAL_UPLOAD_FORMAT_HINT).toBe(MATERIAL_UPLOAD_FORMATS.map((format) => format.label).join(' / '));
  });

  it('格式文案写清 Word(.docx) / PPT(.pptx) / Excel(.xlsx)，不再用会误导的泛称', () => {
    expect(MATERIAL_UPLOAD_FORMAT_HINT).toContain('Word(.docx)');
    expect(MATERIAL_UPLOAD_FORMAT_HINT).toContain('PPT(.pptx)');
    expect(MATERIAL_UPLOAD_FORMAT_HINT).toContain('Excel(.xlsx)');
    expect(MATERIAL_UPLOAD_FORMAT_HINT).not.toMatch(/Word \/ PPT \/ Excel/);
    const rules = formatMaterialUploadRules(200 * 1024 * 1024);
    expect(rules).toContain('Word(.docx)');
    expect(rules).toContain('单文件 ≤ 10 MB');
    expect(rules).toContain('总计 200 MB');
    expect(rules).toContain('旧版 .doc / .ppt / .xls 不支持');
  });

  it('单文件/总计提示由同一上限与 quotaBytes 生成（loading 不先写不限）', () => {
    expect(formatMaterialBytes(MATERIAL_MAX_UPLOAD_BYTES)).toBe('10 MB');
    expect(formatMaterialUploadLimit(200 * 1024 * 1024)).toBe('单文件 ≤ 10 MB，总计 200 MB');
    expect(formatMaterialUploadLimit(50 * 1024 * 1024)).toBe('单文件 ≤ 10 MB，总计 50 MB');
    expect(formatMaterialUploadLimit(0)).toBe('单文件 ≤ 10 MB，总计不限');
    expect(formatMaterialUploadLimit(0, true)).toBe('单文件 ≤ 10 MB');
  });

  it('上传前拦截对每个 accept 扩展名放行、对旧格式与超限文件返回原因', () => {
    for (const ext of MATERIAL_UPLOAD_EXTS) {
      expect(materialUploadProblem({ name: `资料.${ext}`, size: 1024 }, 0, 200 * 1024 * 1024)).toBeNull();
    }
    expect(materialUploadProblem({ name: '超大.pdf', size: MATERIAL_MAX_UPLOAD_BYTES + 1 }, 0, 200 * 1024 * 1024))
      .toContain('超过单文件上限（10 MB）');
    expect(materialUploadProblem({ name: '恰好.pdf', size: MATERIAL_MAX_UPLOAD_BYTES }, 0, 200 * 1024 * 1024)).toBeNull();
    expect(materialUploadProblem({ name: '旧.ppt', size: 1024 }, 0, 200 * 1024 * 1024)).toContain('另存为');
    expect(materialUploadProblem({ name: '空.txt', size: 0 }, 0, 200 * 1024 * 1024)).toContain('空文件');
  });

  it('MaterialUploadArea 复用同一 accept 常量，不再手写第二份', () => {
    const src = readFileSync(resolve(here, '../../../components/learning/MaterialUploadArea.vue'), 'utf8');
    expect(src).toContain("import { MATERIAL_UPLOAD_ACCEPT as ACCEPT } from '@/utils/materialUpload';");
    expect(src).not.toContain('const ACCEPT =');
  });
});

describe('V2Library 页面：accept / 文案 / 大小提示', () => {
  it('input accept 直接取同源常量，格式与上限收进上传按钮 title 悬停提示', async () => {
    mockLibrary.mockResolvedValue(libraryOf([baseItem()]));
    const w = await mountLibrary();
    expect(w.find('input[type="file"]').attributes('accept')).toBe(MATERIAL_UPLOAD_ACCEPT);
    expect(w.find('.library__rules-details').exists()).toBe(false);
    const title = w.find('.library__upload').attributes('title') || '';
    expect(title).toContain('Word(.docx)');
    expect(title).toContain('PPT(.pptx)');
    expect(title).toContain('Excel(.xlsx)');
    expect(title).toContain('单文件 ≤ 10 MB，总计 200 MB');
    expect(title).toContain('旧版 .doc / .ppt / .xls 不支持');
    w.unmount();
  });

  it('超过单文件上限时不上传并给出 10 MB 提示；恰好 10 MB 可上传', async () => {
    const w = await mountLibrary();
    mockLibrary.mockClear();
    await pickFiles(w, [fileOfSize('超大.pdf', MATERIAL_MAX_UPLOAD_BYTES + 1)]);
    expect(mockUpload).not.toHaveBeenCalled();
    expect(w.find('[role="alert"]').text()).toContain('超过单文件上限（10 MB）');

    mockUpload.mockResolvedValue(baseItem({ name: '恰好.pdf' }));
    await pickFiles(w, [fileOfSize('恰好.pdf', MATERIAL_MAX_UPLOAD_BYTES)]);
    expect(mockUpload).toHaveBeenCalledTimes(1);
    w.unmount();
  });

  it('旧版 .doc 走同源提示（另存为），不发上传请求', async () => {
    const w = await mountLibrary();
    await pickFiles(w, [fileOfSize('旧文档.doc', 1024)]);
    expect(mockUpload).not.toHaveBeenCalled();
    expect(w.find('[role="alert"]').text()).toContain('旧版 .doc / .ppt / .xls 不支持');
    expect(w.find('[role="alert"]').text()).toContain('另存为 .docx / .pptx / .xlsx');
    w.unmount();
  });
});

describe('V2Library 页脚与精简页头：三态均在页尾且不常驻格式折叠栏', () => {
  it('loading 态：不渲染常驻格式折叠栏、页脚在页尾', async () => {
    let resolveLibrary: (value: unknown) => void = () => {};
    mockLibrary.mockReturnValue(new Promise((resolve) => { resolveLibrary = resolve; }));
    const w = mount(V2Library, { global: mountGlobal });
    await flushPromises();
    expect(w.find('.library__loading').exists()).toBe(true);
    expect(w.find('.library__rules-details').exists()).toBe(false);
    expectFooterAtPageEnd(w);
    resolveLibrary(libraryOf([]));
    await flushPromises();
    expect(w.text()).toContain('资料库还是空的');
    expectFooterAtPageEnd(w);
    w.unmount();
  });

  it('空态：页脚在页尾', async () => {
    const w = await mountLibrary();
    expect(w.text()).toContain('资料库还是空的');
    expectFooterAtPageEnd(w);
    w.unmount();
  });

  it('有内容：不渲染常驻格式折叠栏，上传按钮 title 保留规则说明，页脚在页尾', async () => {
    mockLibrary.mockResolvedValue(libraryOf([baseItem()]));
    const w = await mountLibrary();
    expect(w.text()).toContain('公司合规手册.md');
    expect(w.find('.library__rules-details').exists()).toBe(false);
    expect(w.find('.library__upload').attributes('title')).toContain('单文件 ≤ 10 MB，总计 200 MB');
    expectFooterAtPageEnd(w);
    w.unmount();
  });

  it('加载失败：页脚仍在页尾', async () => {
    mockLibrary.mockRejectedValue(new Error('boom'));
    const w = await mountLibrary();
    expect(w.text()).toContain('资料库加载失败');
    expect(w.find('.library__rules-details').exists()).toBe(false);
    expectFooterAtPageEnd(w);
    w.unmount();
  });
});
