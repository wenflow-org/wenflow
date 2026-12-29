/**
 * MCP 快照同步回归（D5-12 / D5-15）：
 * 1) 同名标题按文档序号区分，不再互相覆盖；
 * 2) 上游改名/删除后，本次未出现的同来源快照被软归档 + 删行，且不误伤其他来源；
 * 3) 满额时先判 slots 再用内存 existingIds 判断，不再逐份查 DB / 解析；
 * 4) 响应文档数超过上限时截断并记一条失败。
 */
const mockPrisma = {
  topic_packs: { findUnique: jest.fn(), update: jest.fn() },
  topic_pack_materials: {
    count: jest.fn(),
    findMany: jest.fn(),
    findUnique: jest.fn(),
    upsert: jest.fn(),
    delete: jest.fn(),
  },
};
const mockParseDocument = jest.fn();

jest.mock('../../../config/database', () => ({ __esModule: true, default: mockPrisma }));
jest.mock('../../materials/material-store', () => ({
  writeMaterial: jest.fn(),
  archiveMaterial: jest.fn(),
  deleteMaterial: jest.fn(),
  readRecord: jest.fn(() => undefined),
  readRecordFromOwners: jest.fn(() => null),
  readMaterialFromOwners: jest.fn(() => null),
  purgeOwnerMaterials: jest.fn(),
}));
jest.mock('../../materials/document-parser', () => ({
  MAX_UPLOAD_BYTES: 10 * 1024 * 1024,
  parseDocument: (...args: unknown[]) => mockParseDocument(...args),
}));
jest.mock('../../../core/mcp/McpGateway', () => ({ mcpGateway: { callTool: jest.fn() } }));
jest.mock('../topic-pack-atlas.service', () => ({ enqueueTopicPackIndex: jest.fn() }));
jest.mock('../../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import { mcpGateway } from '../../../core/mcp/McpGateway';
import { archiveMaterial } from '../../materials/material-store';
import { syncFromMcp, syncFromUpload } from '../topic-pack-sync.service';
import { TOPIC_PACK_MATERIAL_LIMIT } from '../topic-pack.contract';

const PACK_ID = 'pack-1';

interface IndexRow {
  id: string;
  packId: string;
  materialId: string;
  sourceKind: string;
  displayName: string;
  sourceRef: string | null;
  contentHash: string | null;
  ordinal: number;
  createdAt: Date;
}
interface ByMaterialId {
  where: { packId_materialId: { packId: string; materialId: string } };
}
interface UpsertArgs extends ByMaterialId {
  create: Omit<IndexRow, 'id' | 'createdAt'>;
  update: Partial<IndexRow>;
}

let rows: IndexRow[] = [];
const callTool = mcpGateway.callTool as jest.Mock;

beforeEach(() => {
  jest.clearAllMocks();
  rows = [];
  mockParseDocument.mockImplementation(async (buffer: Buffer) => ({
    status: 'ok',
    markdown: buffer.toString('utf-8'),
    ext: '.md',
    format: 'markdown',
    structure: { headingCount: 1 },
    anchors: [],
    warnings: [],
  }));
  mockPrisma.topic_packs.findUnique.mockResolvedValue({ id: PACK_ID, slug: 'kb', status: 'active' });
  mockPrisma.topic_packs.update.mockResolvedValue({});
  mockPrisma.topic_pack_materials.count.mockImplementation(async () => rows.length);
  mockPrisma.topic_pack_materials.findMany.mockImplementation(async () => [...rows]);
  mockPrisma.topic_pack_materials.findUnique.mockImplementation(async (args: ByMaterialId) => (
    rows.find((row) => row.materialId === args.where.packId_materialId.materialId) ?? null
  ));
  mockPrisma.topic_pack_materials.upsert.mockImplementation(async (args: UpsertArgs) => {
    const index = rows.findIndex((row) => row.materialId === args.create.materialId);
    const next: IndexRow = {
      ...(index >= 0 ? rows[index] : { id: `row-${rows.length + 1}`, createdAt: new Date() }),
      ...args.create,
      ...args.update,
    };
    if (index >= 0) rows[index] = next;
    else rows.push(next);
    return next;
  });
  mockPrisma.topic_pack_materials.delete.mockImplementation(async (args: ByMaterialId) => {
    const index = rows.findIndex((row) => row.materialId === args.where.packId_materialId.materialId);
    if (index < 0) throw new Error('记录不存在');
    return rows.splice(index, 1)[0];
  });
});

function mcpText(markdown: string) {
  return { content: [{ type: 'text', text: markdown }] };
}

describe('syncFromMcp：快照 ID 与消失检测（D5-12）', () => {
  it('同名标题按文档序号区分：两份都入库，不再互相覆盖', async () => {
    const text = '# 概述\n\n第一份内容\n\n# 概述\n\n第二份内容';
    callTool.mockResolvedValueOnce(mcpText(text));
    const first = await syncFromMcp(PACK_ID, { toolId: 'kb:search' });
    expect(first.added).toEqual(['概述.md', '概述.md']);
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((row) => row.materialId)).size).toBe(2);

    callTool.mockResolvedValueOnce(mcpText(text));
    const again = await syncFromMcp(PACK_ID, { toolId: 'kb:search' });
    expect(again.updated).toEqual(['概述.md', '概述.md']);
    expect(again.added).toEqual([]);
    expect(rows).toHaveLength(2);
  });

  it('上游改名/删除：本次未出现的同来源快照被软归档 + 删行，不误伤上传与其他 MCP 工具', async () => {
    await syncFromUpload(PACK_ID, [{ originalName: '上传.md', buffer: Buffer.from('# 上传\n\n正文') }]);
    callTool.mockResolvedValueOnce(mcpText('# 其他工具\n\n正文'));
    await syncFromMcp(PACK_ID, { toolId: 'other:tool' });
    callTool.mockResolvedValueOnce(mcpText('# A\n\n正文A\n\n# B\n\n正文B'));
    await syncFromMcp(PACK_ID, { toolId: 'kb:search' });
    const bRow = rows.find((row) => row.displayName === 'B.md');
    expect(bRow).toBeTruthy();

    callTool.mockResolvedValueOnce(mcpText('# A\n\n正文A\n\n# C\n\n正文C'));
    const result = await syncFromMcp(PACK_ID, { toolId: 'kb:search' });
    expect(result.removed).toEqual(['B.md']);
    expect(result.added).toEqual(['C.md']);
    expect(archiveMaterial).toHaveBeenCalledWith(expect.any(String), bRow!.materialId);
    expect(rows.map((row) => row.displayName).sort()).toEqual(['A.md', 'C.md', '上传.md', '其他工具.md'].sort());
  });

  it('同名标题改名：旧快照被摘除，新标题入库', async () => {
    callTool.mockResolvedValueOnce(mcpText('# 旧标题\n\n正文'));
    await syncFromMcp(PACK_ID, { toolId: 'kb:search' });
    expect(rows.map((row) => row.displayName)).toEqual(['旧标题.md']);

    callTool.mockResolvedValueOnce(mcpText('# 新标题\n\n正文'));
    const result = await syncFromMcp(PACK_ID, { toolId: 'kb:search' });
    expect(result.added).toEqual(['新标题.md']);
    expect(result.removed).toEqual(['旧标题.md']);
    expect(rows.map((row) => row.displayName)).toEqual(['新标题.md']);
  });
});

describe('syncFromMcp：满额与截断上限（D5-15）', () => {
  it('满额后新文档直接报上限：不解析、不逐份查 topic_pack_materials', async () => {
    for (let i = 0; i < TOPIC_PACK_MATERIAL_LIMIT; i += 1) {
      rows.push({
        id: `seed-${i}`,
        packId: PACK_ID,
        materialId: `seed-m-${i}`,
        sourceKind: 'upload',
        displayName: `已有${i}.md`,
        sourceRef: null,
        contentHash: null,
        ordinal: i,
        createdAt: new Date(),
      });
    }
    mockPrisma.topic_pack_materials.findUnique.mockClear();
    mockParseDocument.mockClear();
    const text = Array.from({ length: 5 }, (_, i) => `# 新文档${i + 1}\n\n正文 ${i + 1}`).join('\n\n');
    callTool.mockResolvedValueOnce(mcpText(text));

    const result = await syncFromMcp(PACK_ID, { toolId: 'kb:search' });
    expect(result.added).toEqual([]);
    expect(result.failed).toHaveLength(5);
    expect(result.failed.every((item) => item.reason === `已达到 ${TOPIC_PACK_MATERIAL_LIMIT} 份上限`)).toBe(true);
    expect(mockParseDocument).not.toHaveBeenCalled();
    expect(mockPrisma.topic_pack_materials.findUnique).not.toHaveBeenCalled();
    expect(rows).toHaveLength(TOPIC_PACK_MATERIAL_LIMIT);
  });

  it('响应文档数超过上限：只处理前 TOPIC_PACK_MATERIAL_LIMIT 份并记一条失败，不切出无界文档', async () => {
    const text = Array.from({ length: TOPIC_PACK_MATERIAL_LIMIT + 50 }, (_, i) =>
      `# 文档${i + 1}\n\n正文 ${i + 1}`
    ).join('\n\n');
    callTool.mockResolvedValueOnce(mcpText(text));

    const result = await syncFromMcp(PACK_ID, { toolId: 'kb:search' });
    expect(result.added).toHaveLength(TOPIC_PACK_MATERIAL_LIMIT);
    expect(result.failed).toEqual([
      {
        name: 'MCP 同步',
        reason: `MCP 返回文档超过 ${TOPIC_PACK_MATERIAL_LIMIT} 份上限，仅同步前 ${TOPIC_PACK_MATERIAL_LIMIT} 份`,
      },
    ]);
    expect(mockParseDocument).toHaveBeenCalledTimes(TOPIC_PACK_MATERIAL_LIMIT);
    expect(rows).toHaveLength(TOPIC_PACK_MATERIAL_LIMIT);
  });
});
