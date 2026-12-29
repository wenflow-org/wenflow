/**
 * 专题包同步并发（D5-11）：同一 packId 的 upload 串行执行，slots/nextOrdinal 不再被并发读改写。
 * 用内存版索引 + 可控解析延迟制造「两个请求同时看到同一份状态」的窗口。
 */
const mockPrisma = {
  topic_packs: { findUnique: jest.fn(), update: jest.fn() },
  topic_pack_materials: {
    count: jest.fn(),
    findMany: jest.fn(),
    findUnique: jest.fn(),
    upsert: jest.fn(),
    delete: jest.fn(),
    update: jest.fn(),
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

import { reorderPackMaterials, syncFromUpload } from '../topic-pack-sync.service';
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
let releaseFirstParse: () => void = () => {};
let firstParseStarted: Promise<void> = Promise.resolve();
let parseCalls = 0;
let activeParses = 0;
let maxActiveParses = 0;

beforeEach(() => {
  jest.clearAllMocks();
  rows = [];
  parseCalls = 0;
  activeParses = 0;
  maxActiveParses = 0;
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  releaseFirstParse = release;
  let markStarted: () => void = () => {};
  firstParseStarted = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  mockParseDocument.mockImplementation(async (buffer: Buffer) => {
    const index = parseCalls;
    parseCalls += 1;
    activeParses += 1;
    maxActiveParses = Math.max(maxActiveParses, activeParses);
    try {
      if (index === 0) {
        markStarted();
        await gate;
      }
      return {
        status: 'ok',
        markdown: buffer.toString('utf-8'),
        ext: '.md',
        format: 'markdown',
        structure: { headingCount: 1 },
        anchors: [],
        warnings: [],
      };
    } finally {
      activeParses -= 1;
    }
  });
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
  mockPrisma.topic_pack_materials.update.mockImplementation(async (args: { where: { packId_materialId: { materialId: string } }; data: { ordinal: number } }) => {
    const row = rows.find((item) => item.materialId === args.where.packId_materialId.materialId);
    if (row) row.ordinal = args.data.ordinal;
    return row;
  });
});

function file(name: string) {
  return { originalName: name, buffer: Buffer.from(`# ${name}\n\n正文`) };
}

describe('syncFromUpload 并发串行化（D5-11）', () => {
  it('满额前 1 个名额并发上传：只有一个请求成功，另一个如实报上限，不会突破 100 份', async () => {
    for (let i = 0; i < TOPIC_PACK_MATERIAL_LIMIT - 1; i += 1) {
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

    const first = syncFromUpload(PACK_ID, [file('并发A.md')]);
    await firstParseStarted;
    const second = syncFromUpload(PACK_ID, [file('并发B.md')]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    // 第一个请求解析未结束时，第二个请求不应进入解析（被 pack 锁挡在 requirePack 之前）。
    expect(parseCalls).toBe(1);
    expect(maxActiveParses).toBe(1);

    releaseFirstParse();
    const [firstResult, secondResult] = await Promise.all([first, second]);
    expect(firstResult.added).toEqual(['并发A.md']);
    expect(secondResult.added).toEqual([]);
    expect(secondResult.failed).toEqual([
      { name: '并发B.md', reason: `已达到 ${TOPIC_PACK_MATERIAL_LIMIT} 份上限` },
    ]);
    expect(rows).toHaveLength(TOPIC_PACK_MATERIAL_LIMIT);
    expect(new Set(rows.map((row) => row.ordinal)).size).toBe(rows.length);
  });

  it('空包并发上传两份：ordinal 不重复（0/1），不出现两行都拿 0', async () => {
    const first = syncFromUpload(PACK_ID, [file('并发A.md')]);
    await firstParseStarted;
    const second = syncFromUpload(PACK_ID, [file('并发B.md')]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(parseCalls).toBe(1);

    releaseFirstParse();
    const [firstResult, secondResult] = await Promise.all([first, second]);
    expect(firstResult.added).toEqual(['并发A.md']);
    expect(secondResult.added).toEqual(['并发B.md']);
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.ordinal).sort((a, b) => a - b)).toEqual([0, 1]);
    expect(maxActiveParses).toBe(1);
  });

  it('重排与上传并发：上传等待重排完成后再取 nextOrdinal，最终 ordinal 不撞号', async () => {
    for (const [index, materialId] of ['m1', 'm2'].entries()) {
      rows.push({
        id: `seed-${index}`,
        packId: PACK_ID,
        materialId,
        sourceKind: 'upload',
        displayName: `${materialId}.md`,
        sourceRef: null,
        contentHash: null,
        ordinal: index,
        createdAt: new Date(),
      });
    }
    let releaseSecondUpdate: () => void = () => {};
    const secondUpdateGate = new Promise<void>((resolve) => {
      releaseSecondUpdate = resolve;
    });
    let updateCalls = 0;
    mockPrisma.topic_pack_materials.update.mockImplementation(async (args: {
      where: { packId_materialId: { materialId: string } };
      data: { ordinal: number };
    }) => {
      updateCalls += 1;
      if (updateCalls === 2) await secondUpdateGate;
      const row = rows.find((item) => item.materialId === args.where.packId_materialId.materialId);
      if (row) row.ordinal = args.data.ordinal;
      return row;
    });

    const reorder = reorderPackMaterials(PACK_ID, ['m2', 'm1']);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(updateCalls).toBe(2);

    const upload = syncFromUpload(PACK_ID, [file('并发新资料.md')]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    // 重排未完成时上传不得进入解析（否则会读到重排中间态的 ordinal 并撞号）。
    expect(parseCalls).toBe(0);

    releaseSecondUpdate();
    releaseFirstParse();
    await Promise.all([reorder, upload]);
    expect(rows).toHaveLength(3);
    expect(new Set(rows.map((row) => row.ordinal)).size).toBe(3);
    expect(rows.map((row) => row.ordinal).sort((a, b) => a - b)).toEqual([0, 1, 2]);
  });
});
