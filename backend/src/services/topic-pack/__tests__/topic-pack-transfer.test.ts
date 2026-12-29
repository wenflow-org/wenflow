/**
 * 专题包导入 / 导出（三期）：形状校验、校验和闸门、slug 冲突不覆盖、导入默认 draft。
 *
 * 全部走 mock：prisma / 解析器 / 资料存储都不真读写。
 * 这批断言守的是「共建」场景最容易出事的四件事：
 * 1. 不认识的版本必须拒绝（结构演进后旧包不能静默导入成半残）；
 * 2. 正文校验和不匹配的份必须拒收（不能把改过的文件当成原包资料）；
 * 3. 同名包不覆盖，自动加后缀（共建时同名是常态）；
 * 4. 导入出来的包默认 draft、入口关闭（未经审阅的包不得直接对外）。
 */
import { createHash } from 'crypto';

// jest.mock 的工厂在模块提升时执行，只能引用「mock」前缀的变量
const prismaMock = {
  topic_packs: {
    create: jest.fn(),
    findUnique: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
  },
  topic_pack_materials: {
    upsert: jest.fn(),
    findUnique: jest.fn(),
    findMany: jest.fn(),
  },
};

const materialStoreMock = {
  readMaterialFromOwners: jest.fn(),
  writeMaterial: jest.fn(),
  purgeOwnerMaterials: jest.fn(),
};

jest.mock('../../../config/database', () => ({ __esModule: true, default: prismaMock }));
jest.mock('../../materials/material-store', () => materialStoreMock);
jest.mock('../../materials/document-parser', () => ({
  MAX_UPLOAD_BYTES: 10 * 1024 * 1024,
  parseDocument: jest.fn(async (_buf: Buffer, name: string) => ({
    status: 'ok',
    markdown: `# ${name}\n\n正文内容足够长，能通过解析闸门。`,
    ext: '.md',
    format: 'markdown',
    structure: { headingCount: 1 },
    anchors: [],
    warnings: [],
  })),
}));
jest.mock('../topic-pack-atlas.service', () => ({
  enqueueTopicPackIndex: jest.fn(),
}));

import {
  exportTopicPack,
  importTopicPack,
  TOPIC_PACK_EXPORT_VERSION,
  TOPIC_PACK_IMPORT_FAILED_DETAIL_LIMIT,
  TOPIC_PACK_IMPORT_HARD_MATERIAL_LIMIT,
} from '../topic-pack-transfer.service';
import { TOPIC_PACK_MATERIAL_LIMIT, topicOwnerKey } from '../topic-pack.contract';
import { TopicPackError } from '../topic-pack.service';

function sha256(text: string): string {
  return `sha256:${createHash('sha256').update(text).digest('hex')}`;
}

const PACK_ROW = {
  id: 'pack-1',
  slug: 'linear-algebra',
  title: '二次函数专题',
  summary: '初三专题',
  audience: '初三学生',
  scopeInclude: JSON.stringify(['二次函数']),
  scopeExclude: JSON.stringify(['竞赛题']),
  status: 'active',
  entryEnabled: true,
  accessCodeHash: 'hash',
  createdBy: 'admin-1',
  createdAt: new Date('2026-12-07T00:00:00Z'),
  updatedAt: new Date('2026-12-07T00:00:00Z'),
  lastSyncedAt: null,
  _count: { materials: 1 },
};

const MATERIAL_ROWS = [
  { materialId: 'm-1', displayName: '第一章.md', sourceKind: 'upload', ordinal: 0, sourceRef: null, contentHash: null, packId: 'pack-1' },
];

describe('专题包导出', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    prismaMock.topic_packs.findUnique.mockResolvedValue(PACK_ROW);
    prismaMock.topic_pack_materials.findUnique.mockResolvedValue(null);
  });

  it('导出声明 + 正文 + 校验和，不含口令哈希/创建人等运维字段', async () => {
    materialStoreMock.readMaterialFromOwners.mockReturnValue({
      record: { id: 'm-1', name: '第一章.md' },
      markdown: '# 第一章\n\n内容',
      ownerKey: 'topic-pack-1',
    });
    prismaMock.topic_pack_materials.findMany.mockResolvedValue(MATERIAL_ROWS);

    const bundle = await exportTopicPack('pack-1');

    expect(bundle.format).toBe('topic-pack');
    expect(bundle.version).toBe(TOPIC_PACK_EXPORT_VERSION);
    expect(bundle.pack.scopeExclude).toEqual(['竞赛题']);
    expect(bundle.materials[0].checksum).toBe(sha256('# 第一章\n\n内容'));
    expect(JSON.stringify(bundle)).not.toContain('accessCodeHash');
    expect(JSON.stringify(bundle)).not.toContain('createdBy');
  });
});

describe('专题包导入', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    prismaMock.topic_packs.findUnique.mockResolvedValue(null); // slug 不冲突
    prismaMock.topic_packs.create.mockImplementation(
      async ({ data }: { data: { slug: string; title: string; status: string; entryEnabled: boolean } }) => ({
        ...PACK_ROW,
        id: 'pack-new',
        slug: data.slug,
        title: data.title,
        status: data.status,
        entryEnabled: data.entryEnabled,
      })
    );
    prismaMock.topic_pack_materials.upsert.mockImplementation(async ({ create }: { create: unknown }) => create);
    materialStoreMock.writeMaterial.mockReturnValue(undefined);
  });

  const validBundle = (overrides: Record<string, unknown> = {}) => {
    const markdown = '# 第一章\n\n二次函数的定义与图像。';
    return {
      format: 'topic-pack',
      version: TOPIC_PACK_EXPORT_VERSION,
      exportedAt: new Date().toISOString(),
      pack: {
        slug: 'linear-algebra',
        title: '二次函数专题',
        summary: '初三专题',
        audience: '初三学生',
        scopeInclude: ['二次函数'],
        scopeExclude: ['竞赛题'],
      },
      materials: [{ displayName: '第一章.md', sourceKind: 'upload', checksum: sha256(markdown), markdown }],
      ...overrides,
    };
  };

  it('合法包：建新包（draft + 入口关闭），逐份解析落库', async () => {
    const result = await importTopicPack(validBundle(), 'admin-1');
    expect(result.packId).toBe('pack-new');
    expect(result.added).toEqual(['第一章.md']);
    expect(result.failed).toEqual([]);
    expect(result.failedCount).toBe(0);
    expect(result.failedTruncated).toBe(0);
    expect(prismaMock.topic_packs.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'draft', entryEnabled: false, createdBy: 'admin-1' }),
    }));
    expect(materialStoreMock.writeMaterial).toHaveBeenCalledTimes(1);
  });

  it('正文校验和不匹配：该份拒收，其余照常导入（不整体失败）', async () => {
    const bundle = validBundle();
    bundle.materials = [
      { displayName: '被改过的.md', sourceKind: 'upload', checksum: sha256('原始正文'), markdown: '# 被改过\n\n内容不同。' },
      { displayName: '正常.md', sourceKind: 'upload', checksum: sha256(bundle.materials.at(0)!.markdown), markdown: bundle.materials.at(0)!.markdown },
    ];
    const result = await importTopicPack(bundle, 'admin-1');
    expect(result.checksumMismatch).toBe(1);
    expect(result.added).toEqual(['正常.md']);
    expect(result.failed.map((f) => f.name)).toEqual(['被改过的.md']);
  });

  it('不认识的版本 / 非专题格式：直接拒绝（不半残导入）', async () => {
    await expect(importTopicPack(validBundle({ version: 99 }), null)).rejects.toBeInstanceOf(TopicPackError);
    await expect(importTopicPack(validBundle({ format: 'learner-card' }), null)).rejects.toBeInstanceOf(TopicPackError);
    expect(prismaMock.topic_packs.create).not.toHaveBeenCalled();
  });

  it('没有任何资料：拒绝（空壳包对学习者无意义）', async () => {
    await expect(importTopicPack(validBundle({ materials: [] }), null)).rejects.toBeInstanceOf(TopicPackError);
  });

  it('slug 冲突：自动加后缀，不覆盖既有包', async () => {
    prismaMock.topic_packs.findUnique
      .mockResolvedValueOnce(PACK_ROW) // linear-algebra 已存在
      .mockResolvedValueOnce(null); // linear-algebra-2 可用
    const result = await importTopicPack(validBundle(), null);
    expect(result.slug).toBe('linear-algebra-2');
  });

  it('超过单包上限：只导入前 TOPIC_PACK_MATERIAL_LIMIT 份，其余如实报 failed（不静默丢）', async () => {
    const total = TOPIC_PACK_MATERIAL_LIMIT + 1;
    const materials = Array.from({ length: total }, (_, index) => {
      const displayName = `第${index + 1}章.md`;
      const markdown = `# 第${index + 1}章\n\n内容 ${index + 1}`;
      return { displayName, sourceKind: 'upload', checksum: sha256(markdown), markdown };
    });
    const result = await importTopicPack(validBundle({ materials }), 'admin-1');

    expect(result.added).toHaveLength(TOPIC_PACK_MATERIAL_LIMIT);
    expect(result.failed).toEqual([{ name: `第${total}章.md`, reason: `超过 ${TOPIC_PACK_MATERIAL_LIMIT} 份上限，未导入` }]);
    expect(materialStoreMock.writeMaterial).toHaveBeenCalledTimes(TOPIC_PACK_MATERIAL_LIMIT);
  });

  it('超长标题（>80 字）：拒绝导入，不创建非法包', async () => {
    const bundle = validBundle();
    bundle.pack = { ...bundle.pack, title: '长'.repeat(81) };
    await expect(importTopicPack(bundle, null)).rejects.toThrow('方向名称不能超过 80 字');
    expect(prismaMock.topic_packs.create).not.toHaveBeenCalled();
  });

  it('D5-09：failed 明细只保留前 N 条，其余汇总为 failedCount/failedTruncated', async () => {
    const valid = Array.from({ length: TOPIC_PACK_MATERIAL_LIMIT }, (_, index) => {
      const displayName = `有效${index + 1}.md`;
      const markdown = `# 有效${index + 1}\n\n正文 ${index + 1}`;
      return { displayName, sourceKind: 'upload', checksum: sha256(markdown), markdown };
    });
    const overflow = 25;
    const extras = Array.from({ length: overflow }, (_, index) => ({
      displayName: `超限${index + 1}.md`,
      sourceKind: 'upload',
      checksum: sha256('x'),
      markdown: '# x',
    }));
    const result = await importTopicPack(validBundle({ materials: [...valid, ...extras] }), 'admin-1');

    expect(result.added).toHaveLength(TOPIC_PACK_MATERIAL_LIMIT);
    expect(result.failed).toHaveLength(TOPIC_PACK_IMPORT_FAILED_DETAIL_LIMIT);
    expect(result.failedCount).toBe(overflow);
    expect(result.failedTruncated).toBe(overflow - TOPIC_PACK_IMPORT_FAILED_DETAIL_LIMIT);
    expect(result.failed[0]).toEqual({ name: '超限1.md', reason: `超过 ${TOPIC_PACK_MATERIAL_LIMIT} 份上限，未导入` });
  });

  it('D5-09：materialsRaw 超过硬上限直接 400，不建包也不逐条展开', async () => {
    const materials = Array.from({ length: TOPIC_PACK_IMPORT_HARD_MATERIAL_LIMIT + 1 }, (_, index) => ({
      displayName: `第${index + 1}章.md`,
      markdown: '# x',
    }));
    await expect(importTopicPack(validBundle({ materials }), null)).rejects.toMatchObject({
      name: 'TopicPackError',
      status: 400,
      message: expect.stringContaining(String(TOPIC_PACK_IMPORT_HARD_MATERIAL_LIMIT)),
    });
    expect(prismaMock.topic_packs.create).not.toHaveBeenCalled();
  });

  it('D5-14：全部资料失败 → 回滚删除空包并清理资料目录，不返回成功', async () => {
    const bundle = validBundle();
    bundle.materials = [
      { displayName: '空.md', sourceKind: 'upload', checksum: '', markdown: '   ' },
      { displayName: '坏.md', sourceKind: 'upload', checksum: sha256('原始'), markdown: '# 被改过' },
    ];
    await expect(importTopicPack(bundle, 'admin-1')).rejects.toMatchObject({
      name: 'TopicPackError',
      status: 400,
      message: expect.stringContaining('没有任何资料通过校验'),
    });
    expect(prismaMock.topic_packs.delete).toHaveBeenCalledWith({ where: { id: 'pack-new' } });
    expect(materialStoreMock.purgeOwnerMaterials).toHaveBeenCalledWith(topicOwnerKey('pack-new'));
    expect(prismaMock.topic_packs.update).not.toHaveBeenCalled();
  });

  it('D5-14：写入中途抛错 → 补偿删除已建包与已写正文（不留半成品）', async () => {
    materialStoreMock.writeMaterial
      .mockImplementationOnce(() => undefined)
      .mockImplementationOnce(() => {
        throw new Error('disk full');
      });
    const markdown = '# 第一章\n\n内容';
    const bundle = validBundle();
    bundle.materials = [
      { displayName: '一.md', sourceKind: 'upload', checksum: sha256(markdown), markdown },
      { displayName: '二.md', sourceKind: 'upload', checksum: sha256(markdown), markdown },
    ];
    await expect(importTopicPack(bundle, 'admin-1')).rejects.toThrow('disk full');
    expect(prismaMock.topic_packs.delete).toHaveBeenCalledWith({ where: { id: 'pack-new' } });
    expect(materialStoreMock.purgeOwnerMaterials).toHaveBeenCalledWith(topicOwnerKey('pack-new'));
  });

  it('D5-14：建包遇 P2002 slug 竞态 → 重新查重取下一个后缀重试，不落 500', async () => {
    prismaMock.topic_packs.findUnique
      .mockResolvedValueOnce(null) // 第一次查重：linear-algebra 可用
      .mockResolvedValueOnce(PACK_ROW) // 重试查重：已被并发请求占用
      .mockResolvedValueOnce(null); // linear-algebra-2 可用
    prismaMock.topic_packs.create.mockImplementationOnce(async () => {
      throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002', meta: { target: ['slug'] } });
    });
    const result = await importTopicPack(validBundle(), 'admin-1');
    expect(result.slug).toBe('linear-algebra-2');
    expect(prismaMock.topic_packs.create).toHaveBeenCalledTimes(2);
  });
});
