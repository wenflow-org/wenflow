/**
 * 删除虚拟学习者后总数同步（2026-12-12 点击走查）。
 *
 * 实测：删掉一个实例后列表剩 6 行，卡头仍写「共 7 位学习者 · 本次载入 6 位」，
 * 要等下一次刷新才对上。原因是 liveDeleteVirtual 只摘了本地数组，没减分页 total。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const deleteMock = vi.hoisted(() => vi.fn(async () => ({ data: {} })));

vi.mock('@/api/adminApi', () => ({
  adminVirtualLearnersApi: {
    deleteVirtualLearner: deleteMock,
    listVirtualLearners: vi.fn(async () => ({ data: { data: { items: [], pagination: { total: 0 } } } })),
  },
}));

import { liveVirtuals, liveVirtualsTotal, liveDeleteVirtual } from '../live';

describe('liveDeleteVirtual：列表与总数一起减', () => {
  beforeEach(() => {
    deleteMock.mockClear();
    liveVirtuals.value = [
      { id: 'vl-1', name: '甲' },
      { id: 'vl-2', name: '乙' },
    ] as never;
    liveVirtualsTotal.value = 7;
  });

  it('删除成功后行与总数同时减一', async () => {
    await liveDeleteVirtual('vl-1');
    expect(deleteMock).toHaveBeenCalledWith('vl-1');
    expect(liveVirtuals.value.map((v: { id: string }) => v.id)).toEqual(['vl-2']);
    expect(liveVirtualsTotal.value).toBe(6);
  });

  it('总数不会被减成负数', async () => {
    liveVirtualsTotal.value = 0;
    await liveDeleteVirtual('vl-2');
    expect(liveVirtualsTotal.value).toBe(0);
  });
});
