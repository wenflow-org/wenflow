// @jest-environment node
jest.mock('../../../config/telemetry-database', () => ({
  __esModule: true,
  default: { $queryRawUnsafe: jest.fn() },
}));
jest.mock('../../../config/system-database', () => ({ __esModule: true, default: {} }));

import telemetryPrisma from '../../../config/telemetry-database';
import { variantCallMetricsAligned } from '../prompt-lab-versions.repo';

const queryRawUnsafe = (telemetryPrisma as unknown as { $queryRawUnsafe: jest.Mock }).$queryRawUnsafe;

describe('variantCallMetricsAligned · 版本卡同 KPI 口径', () => {
  beforeEach(() => queryRawUnsafe.mockReset());

  it('按版本 + 未归因 + 其他版本分桶，total 恒等于三者之和', async () => {
    queryRawUnsafe.mockResolvedValue([
      { v: 5, n: 3, ok: 3, dsum: 3000, dn: 3 },
      { v: 6, n: 2, ok: 1, dsum: 1000, dn: 2 },
      { v: null, n: 1, ok: 0, dsum: 100, dn: 1 },
      { v: 3, n: 1, ok: 1, dsum: 50, dn: 1 },
    ]);
    const since = Date.UTC(2026, 11, 14, 0, 0, 0);
    const r = await variantCallMetricsAligned('skill:s', 's', since, [5, 6, 7]);
    expect(r).not.toBeNull();
    expect(r!.byVersion['5']).toEqual({ calls: 3, successRate: 1, avgDurationMs: 1000 });
    expect(r!.byVersion['6']).toEqual({ calls: 2, successRate: 0.5, avgDurationMs: 500 });
    expect(r!.byVersion['7']).toEqual({ calls: 0, successRate: null, avgDurationMs: null });
    expect(r!.unattributed).toEqual({ calls: 1, successRate: 0, avgDurationMs: 100 });
    expect(r!.otherVersions).toEqual({ calls: 1, successRate: 1, avgDurationMs: 50 });
    expect(r!.total).toEqual({ calls: 7, successRate: 5 / 7, avgDurationMs: 593 });
    expect(Object.values(r!.byVersion).reduce((n, m) => n + m.calls, 0) + r!.unattributed.calls + r!.otherVersions.calls).toBe(r!.total.calls);
  });

  it('SQL 与统一成功率同源：窗口 + 剔除上游/基础设施失败与 caller_abort 条件', async () => {
    queryRawUnsafe.mockResolvedValue([]);
    const since = Date.UTC(2026, 11, 14, 0, 0, 0);
    await variantCallMetricsAligned('skill:s', 's', since, [5]);
    const [sql, ...params] = queryRawUnsafe.mock.calls[0] as [string, ...unknown[]];
    expect(sql).toContain('FROM prompt_call_logs');
    expect(sql).toContain('createdAt >= ?');
    expect(sql).toContain('GROUP BY systemPromptVersion');
    expect(sql).toContain('errorCode NOT IN (?, ?, ?, ?)');
    expect(sql).toContain('errorCode NOT LIKE ?');
    expect(params[0]).toBe('skill:s');
    expect(params[1]).toBe('s');
    expect(params[2]).toBe(since);
    expect(params.slice(3)).toEqual(['RETRY_BUDGET_EXHAUSTED', 'ATTEMPT_TIMEOUT', 'NETWORK_TRANSIENT', 'RATE_LIMITED', '%CALLER_ABORTED%']);
  });

  it('all 窗口不加时间条件；查询失败返回 null，不把结果伪装成 0', async () => {
    queryRawUnsafe.mockResolvedValueOnce([]);
    await variantCallMetricsAligned('skill:s', 's', null, [5]);
    const [sql, ...params] = queryRawUnsafe.mock.calls[0] as [string, ...unknown[]];
    expect(sql).not.toContain('createdAt >= ?');
    expect(params).toHaveLength(7);
    queryRawUnsafe.mockRejectedValueOnce(new Error('db down'));
    await expect(variantCallMetricsAligned('skill:s', 's', null, [5])).resolves.toBeNull();
  });
});
