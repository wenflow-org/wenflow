/**
 * 虚拟学习者运行控制单测（单轨 blackbox-api）：
 * resumeAutopilotOf 直接调用 autopilotStart（不再有 assisted 的 resumeVirtualSession 前置）。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const api = vi.hoisted(() => ({
  getVirtualLearnerStories: vi.fn(),
  autopilotStart: vi.fn(),
  autopilotStop: vi.fn(),
  terminateVirtualSessions: vi.fn(),
}));

vi.mock('@/api/adminApi', () => ({ adminVirtualLearnersApi: api }));
vi.mock('@/views/admin/live', () => ({ errMsg: (e: unknown) => (e instanceof Error ? e.message : String(e)) }));

import { resumeAutopilotOf } from '../virtualRunControl';

beforeEach(() => {
  vi.clearAllMocks();
  api.getVirtualLearnerStories.mockResolvedValue({
    data: { data: { stories: [{ id: 'st1', title: 's', latestRun: { sessionId: 's1', status: 'running' } }] } },
  });
});

describe('resumeAutopilotOf', () => {
  it('单轨 blackbox-api：直接启动自动驾驶，跳过终态会话', async () => {
    api.autopilotStart.mockResolvedValueOnce({});
    const result = await resumeAutopilotOf('p1');
    expect(api.autopilotStart).toHaveBeenCalledWith('s1', { target: 'final' });
    expect(result).toEqual({ done: 1, skipped: 0, failed: 0 });
  });

  it('已在运行（已有全自动运行）→ 计入 skipped，不报失败', async () => {
    api.autopilotStart.mockRejectedValueOnce(new Error('已有全自动运行'));
    const result = await resumeAutopilotOf('p1');
    expect(result).toEqual({ done: 0, skipped: 1, failed: 0 });
  });

  it('非预期错误 → 计入 failed', async () => {
    api.autopilotStart.mockRejectedValueOnce(new Error('网络超时'));
    const result = await resumeAutopilotOf('p1');
    expect(result).toEqual({ done: 0, skipped: 0, failed: 1 });
  });
});
