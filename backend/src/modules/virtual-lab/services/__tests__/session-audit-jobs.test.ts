/**
 * 会话评审后台任务状态（2026-12-12）：同会话去重、完成/失败、过期清理。
 */
import {
  beginAuditJob,
  finishAuditJob,
  readAuditJob,
  resetAuditJobsForTest,
} from '../session-audit-jobs';

describe('session audit jobs', () => {
  beforeEach(() => resetAuditJobsForTest());

  it('同一会话运行中只启动一次', () => {
    expect(beginAuditJob('s1', 1000)).toBe(true);
    expect(beginAuditJob('s1', 1100)).toBe(false);
    expect(readAuditJob('s1', 1200)?.status).toBe('running');
  });

  it('完成后状态为 done 并记录起止时间', () => {
    beginAuditJob('s1', 1000);
    finishAuditJob('s1', null, 2000);
    expect(readAuditJob('s1', 2500)).toMatchObject({ status: 'done', startedAt: 1000, finishedAt: 2000, error: null });
  });

  it('失败原因可被状态接口读回', () => {
    beginAuditJob('s1', 1000);
    finishAuditJob('s1', '模型超时', 2000);
    expect(readAuditJob('s1', 2500)).toMatchObject({ status: 'failed', error: '模型超时' });
  });

  it('终态超过 TTL 后清理，不再挡住下一轮', () => {
    beginAuditJob('s1', 1000);
    finishAuditJob('s1', null, 2000);
    expect(readAuditJob('s1', 2000 + 16 * 60 * 1000)).toBeNull();
    expect(beginAuditJob('s1', 2000 + 16 * 60 * 1000)).toBe(true);
  });
});
