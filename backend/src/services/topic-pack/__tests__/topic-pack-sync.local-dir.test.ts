/**
 * 本地目录重扫的回归：重扫不能把还在目录里的资料摘掉。
 *
 * 2026-12-14 修的一个数据丢失问题：名额检查排在「记为已见」之前，资料池一满（或换扫另一个
 * 子目录），目录里明明还在的文件全被判成「消失」，索引与磁盘正文一起删掉。
 * 这里用真实临时目录 + 内存版索引（prisma mock）跑真实的 syncFromLocalDir，守四件事：
 * 1) 满员重扫不摘已有资料，新文件如实报满额；
 * 2) 换扫另一个目录不动上一个目录的资料；扫回同一个目录、文件确实不在了才摘；
 * 3) 解析不过、内容变化都保留原记录；
 * 4) 目录清单被截断时不做消失检测，并说明原因。
 */
import fs from 'fs/promises';
import os from 'os';
import path from 'path';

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
jest.mock('../../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import { archiveMaterial, writeMaterial } from '../../materials/material-store';
import { mcpGateway } from '../../../core/mcp/McpGateway';
import {
  LOCAL_DIR_MAX_FILES,
  syncFromLocalDir,
  syncFromMcp,
  syncFromUpload,
} from '../topic-pack-sync.service';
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

/** 内存版索引：行为对齐 prisma（count / findMany / findUnique / upsert / delete）。 */
let rows: IndexRow[] = [];
let root = '';

beforeEach(async () => {
  jest.clearAllMocks();
  rows = [];
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'wf-topic-sync-'));
  process.env.TOPIC_PACK_ALLOWED_ROOTS = root;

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

afterEach(async () => {
  delete process.env.TOPIC_PACK_ALLOWED_ROOTS;
  await fs.rm(root, { recursive: true, force: true });
});

async function makeDir(name: string): Promise<string> {
  await fs.mkdir(path.join(root, name), { recursive: true });
  return name;
}

async function writeFile(sub: string, name: string, body: string): Promise<void> {
  await fs.writeFile(path.join(root, sub, name), `# ${name}\n\n${body}\n`);
}

function sync(sub: string) {
  return syncFromLocalDir(PACK_ID, sub);
}

function names(): string[] {
  return rows.map((row) => row.displayName).sort();
}

describe('syncFromLocalDir：重扫不丢资料', () => {
  it('资料池满员时重扫：目录里还在的文件一份不摘，新文件如实报满额', async () => {
    const kb = await makeDir('kb');
    for (let i = 1; i <= TOPIC_PACK_MATERIAL_LIMIT; i += 1) await writeFile(kb, `${i}.md`, `正文 ${i}`);
    expect((await sync(kb)).added).toHaveLength(TOPIC_PACK_MATERIAL_LIMIT);

    await writeFile(kb, 'overflow.md', '目录里新增的文件');
    const again = await sync(kb);
    expect(again.removed).toEqual([]);
    expect(again.added).toEqual([]);
    expect(rows).toHaveLength(TOPIC_PACK_MATERIAL_LIMIT);
    expect(again.failed).toEqual([{ name: 'overflow.md', reason: `已达到 ${TOPIC_PACK_MATERIAL_LIMIT} 份上限` }]);
    expect(archiveMaterial).not.toHaveBeenCalled();
  });

  it('换扫另一个子目录：上一个目录挂进来的资料不动', async () => {
    const a = await makeDir('a');
    const b = await makeDir('b');
    await writeFile(a, 'x.md', 'A 的正文');
    await writeFile(b, 'y.md', 'B 的正文');
    await sync(a);

    const second = await sync(b);
    expect(second.added).toEqual(['y.md']);
    expect(second.removed).toEqual([]);
    expect(names()).toEqual(['x.md', 'y.md']);
    expect(archiveMaterial).not.toHaveBeenCalled();
  });

  it('扫回同一个目录、文件确实不在了才摘除', async () => {
    const a = await makeDir('a');
    await writeFile(a, 'x.md', 'X 的正文');
    await writeFile(a, 'y.md', 'Y 的正文');
    await sync(a);
    const yId = rows.find((row) => row.displayName === 'y.md')?.materialId;

    await fs.rm(path.join(root, a, 'y.md'));
    const again = await sync(a);
    expect(again.removed).toEqual(['y.md']);
    expect(names()).toEqual(['x.md']);
    expect(archiveMaterial).toHaveBeenCalledWith(expect.any(String), yId);
  });

  it('文件解析不过：这一轮不更新，原记录留着并报失败', async () => {
    const a = await makeDir('a');
    await writeFile(a, 'x.md', '原来的正文');
    await sync(a);

    mockParseDocument.mockResolvedValueOnce({ status: 'rejected', rejectReason: '文件已损坏' });
    await writeFile(a, 'x.md', '改坏的正文');
    const again = await sync(a);
    expect(again.removed).toEqual([]);
    expect(again.failed).toEqual([{ name: 'x.md', reason: '文件已损坏' }]);
    expect(names()).toEqual(['x.md']);
    expect(writeMaterial).toHaveBeenCalledTimes(1);
  });

  it('满员时有文件内容变了：直接更新，不占新名额', async () => {
    const kb = await makeDir('kb');
    for (let i = 1; i <= TOPIC_PACK_MATERIAL_LIMIT; i += 1) await writeFile(kb, `${i}.md`, `正文 ${i}`);
    await sync(kb);
    const before = rows.find((row) => row.displayName === '5.md')?.contentHash;

    await writeFile(kb, '5.md', '改过的正文');
    const again = await sync(kb);
    expect(again.updated).toEqual(['5.md']);
    expect(again.removed).toEqual([]);
    expect(rows).toHaveLength(TOPIC_PACK_MATERIAL_LIMIT);
    expect(rows.find((row) => row.displayName === '5.md')?.contentHash).not.toBe(before);
  });

  it('目录文件数超过上限：清单不完整，不做消失检测并说明原因', async () => {
    const a = await makeDir('a');
    await writeFile(a, 'x.md', 'X 的正文');
    await writeFile(a, 'y.md', 'Y 的正文');
    await sync(a);
    await fs.rm(path.join(root, a, 'y.md'));
    for (let i = 0; i < LOCAL_DIR_MAX_FILES; i += 1) {
      await writeFile(a, `new-${String(i).padStart(2, '0')}.md`, '新文件');
    }

    const again = await sync(a);
    expect(again.removed).toEqual([]);
    expect(names()).toContain('y.md');
    expect(archiveMaterial).not.toHaveBeenCalled();
    expect(again.failed).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: '消失检测', reason: expect.stringContaining('清单不完整') })])
    );
  });
});

describe('满员时更新已有资料（upload / mcp）：不占新名额，不误报上限', () => {
  it('upload：满员后上传同名修订版 → updated，不新增超额行', async () => {
    for (let i = 1; i <= TOPIC_PACK_MATERIAL_LIMIT; i += 1) {
      const result = await syncFromUpload(PACK_ID, [{
        originalName: `${i}.md`,
        buffer: Buffer.from(`# ${i}\n\n正文 ${i}`),
      }]);
      expect(result.added).toEqual([`${i}.md`]);
    }
    expect(rows).toHaveLength(TOPIC_PACK_MATERIAL_LIMIT);

    const revision = await syncFromUpload(PACK_ID, [{
      originalName: '1.md',
      buffer: Buffer.from('# 1\n\n修订后的正文'),
    }]);

    expect(revision.failed).toEqual([]);
    expect(revision.updated).toEqual(['1.md']);
    expect(revision.added).toEqual([]);
    expect(rows).toHaveLength(TOPIC_PACK_MATERIAL_LIMIT);
  });

  it('mcp：满员后重同步同一快照 → updated；返回文档数超过上限时如实报失败且不新增超额行', async () => {
    const callTool = mcpGateway.callTool as jest.Mock;
    const fullText = Array.from(
      { length: TOPIC_PACK_MATERIAL_LIMIT },
      (_, i) => `# 文档${i + 1}\n\n正文 ${i + 1}`
    ).join('\n\n');
    callTool.mockResolvedValueOnce({ content: [{ type: 'text', text: fullText }] });
    const first = await syncFromMcp(PACK_ID, { toolId: 'kb:search' });
    expect(first.added).toHaveLength(TOPIC_PACK_MATERIAL_LIMIT);
    expect(first.failed).toEqual([]);
    expect(rows).toHaveLength(TOPIC_PACK_MATERIAL_LIMIT);

    callTool.mockResolvedValueOnce({
      content: [{ type: 'text', text: fullText.replace('正文 1', '更新后的快照') }],
    });
    const updated = await syncFromMcp(PACK_ID, { toolId: 'kb:search' });
    expect(updated.updated).toContain('文档1.md');
    expect(updated.failed).toEqual([]);
    expect(updated.removed).toEqual([]);
    expect(rows).toHaveLength(TOPIC_PACK_MATERIAL_LIMIT);

    callTool.mockResolvedValueOnce({
      content: [{ type: 'text', text: `${fullText}\n\n# 新文档\n\n不占新名额` }],
    });
    const blocked = await syncFromMcp(PACK_ID, { toolId: 'kb:search' });
    expect(blocked.added).toEqual([]);
    expect(blocked.failed).toEqual([
      {
        name: 'MCP 同步',
        reason: `MCP 返回文档超过 ${TOPIC_PACK_MATERIAL_LIMIT} 份上限，仅同步前 ${TOPIC_PACK_MATERIAL_LIMIT} 份`,
      },
    ]);
    expect(rows).toHaveLength(TOPIC_PACK_MATERIAL_LIMIT);
  });
});

// Windows 路径不分大小写；区分大小写的系统上换个大小写就是另一个（不存在的）目录，无从测起。
const itOnWindows = process.platform === 'win32' ? it : it.skip;

describe('syncFromLocalDir：路径写法变化', () => {
  it('传文件路径（而非目录）：按 400 业务错误拒绝，不落 500', async () => {
    await makeDir('kb');
    await writeFile('kb', 'x.md', '正文');

    await expect(sync('kb/x.md')).rejects.toMatchObject({ name: 'TopicPackError', status: 400 });
    await expect(sync(path.join(root, 'kb', 'x.md'))).rejects.toMatchObject({ name: 'TopicPackError', status: 400 });
    expect(rows).toHaveLength(0);
  });

  itOnWindows('路径只变了大小写：认回原记录，不重复入库也不重写', async () => {
    const kb = await makeDir('kb');
    await writeFile(kb, 'x.md', 'X 的正文');
    await sync(kb);

    const again = await sync('KB');
    expect(again.added).toEqual([]);
    expect(again.removed).toEqual([]);
    expect(names()).toEqual(['x.md']);
    expect(writeMaterial).toHaveBeenCalledTimes(1);
  });
});
