/**
 * 重排资料顺序：ordinal 必须唯一且连续——部分列表/重复 id 不能让未传入的行撞号。
 */
const mockPrisma = {
  topic_packs: { findUnique: jest.fn() },
  topic_pack_materials: { findMany: jest.fn(), update: jest.fn() },
};

jest.mock('../../../config/database', () => ({ __esModule: true, default: mockPrisma }));
jest.mock('../../materials/material-store', () => ({}));
jest.mock('../../materials/document-parser', () => ({ MAX_UPLOAD_BYTES: 1, parseDocument: jest.fn() }));
jest.mock('../../../core/mcp/McpGateway', () => ({ mcpGateway: { callTool: jest.fn() } }));
jest.mock('../../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import { reorderPackMaterials } from '../topic-pack-sync.service';

const PACK_ID = 'pack-1';
const rows = [
  { materialId: 'm1', ordinal: 0 },
  { materialId: 'm2', ordinal: 1 },
  { materialId: 'm3', ordinal: 2 },
];

function updatedOrder(): Array<[string, number]> {
  return mockPrisma.topic_pack_materials.update.mock.calls.map(
    (call: [{ where: { packId_materialId: { materialId: string } }; data: { ordinal: number } }]) =>
      [call[0].where.packId_materialId.materialId, call[0].data.ordinal] as [string, number],
  );
}

describe('reorderPackMaterials：ordinal 唯一且连续', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockPrisma.topic_packs.findUnique.mockResolvedValue({ id: PACK_ID, slug: 'kb', status: 'active' });
    mockPrisma.topic_pack_materials.findMany.mockResolvedValue(rows);
    mockPrisma.topic_pack_materials.update.mockResolvedValue({});
  });

  it('只传部分 id：其余资料按原顺序追加，不保留旧 ordinal 造成撞号', async () => {
    await reorderPackMaterials(PACK_ID, ['m3']);
    expect(updatedOrder()).toEqual([['m3', 0], ['m1', 1], ['m2', 2]]);
  });

  it('重复 id：去重后再编号，不让同一资料占用两个 ordinal', async () => {
    await reorderPackMaterials(PACK_ID, ['m2', 'm2', 'm1']);
    expect(updatedOrder()).toEqual([['m2', 0], ['m1', 1], ['m3', 2]]);
  });

  it('未知 id 被忽略，已知资料仍全部获得连续 ordinal', async () => {
    await reorderPackMaterials(PACK_ID, ['ghost', 'm1']);
    expect(updatedOrder()).toEqual([['m1', 0], ['m2', 1], ['m3', 2]]);
  });
});
