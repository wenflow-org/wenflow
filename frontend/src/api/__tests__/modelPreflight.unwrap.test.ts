// @vitest-environment node
/**
 * 模型与路由全链路自检：adminAxios 原样返回 AxiosResponse，API 方法必须解包响应体，
 * 否则健康中心卡片会把 { success, data } 当报告，report.summary 为 undefined，界面卡在检测中。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { postMock } = vi.hoisted(() => ({ postMock: vi.fn() }));
vi.mock('@/api/admin/client', () => ({ adminAxios: { post: postMock } }));

import { adminApiConfigApi } from '../adminApi';

describe('adminApiConfigApi.runModelRegistryPreflight', () => {
  beforeEach(() => postMock.mockReset());

  it('返回响应体里的 data 报告，而不是 AxiosResponse', async () => {
    const report = { checkedAt: '2027-01-02T00:00:00.000Z', summary: { totalSkills: 1, okSkills: 1, failedSkills: 0, uniqueTargets: 1, totalDurationMs: 10 }, targets: [], skills: [] };
    postMock.mockResolvedValue({ data: { success: true, data: report } });
    const res = await adminApiConfigApi.runModelRegistryPreflight();
    expect(postMock).toHaveBeenCalledWith('/admin/models/registry/preflight');
    expect(res).toEqual({ success: true, data: report });
    expect(res.data.summary.totalDurationMs).toBe(10);
  });
});