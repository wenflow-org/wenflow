import { summarizeJudgeCallLogs } from '../judge-call-log.service';

describe('summarizeJudgeCallLogs', () => {
  it('空记录返回空摘要且 successRate=null', async () => {
    const out = await summarizeJudgeCallLogs(7, {
      prismaClient: {
        judge_call_logs: {
          create: async () => undefined,
          findMany: async () => [],
        },
      },
    });
    expect(out.totalCalls).toBe(0);
    expect(out.successRate).toBeNull();
    expect(out.byJudge).toEqual([]);
  });

  it('按 judgeId 聚合调用数、成功率、平均/P95 延迟与最近错误', async () => {
    const now = new Date('2027-01-02T06:00:00Z');
    const out = await summarizeJudgeCallLogs(7, {
      now,
      prismaClient: {
        judge_call_logs: {
          create: async () => undefined,
          findMany: async () => [
            { judgeId: 'teaching-precheck', ok: true, model: 'startlux-decision-27b-autothink', latencyMs: 800, errorMessage: null, createdAt: now },
            { judgeId: 'teaching-precheck', ok: false, model: 'startlux-decision-27b-autothink', latencyMs: 1200, errorMessage: 'timeout', createdAt: new Date(now.getTime() - 60_000) },
            { judgeId: 'teaching-precheck', ok: true, model: 'startlux-decision-27b-autothink', latencyMs: 600, errorMessage: null, createdAt: new Date(now.getTime() - 120_000) },
            { judgeId: 'schema-hypothesis', ok: true, model: 'startlux-decision-27b-autothink', latencyMs: 400, errorMessage: null, createdAt: now },
          ],
        },
      },
    });
    expect(out.totalCalls).toBe(4);
    expect(out.okCalls).toBe(3);
    expect(out.failedCalls).toBe(1);
    expect(out.byJudge[0]).toMatchObject({
      judgeId: 'teaching-precheck',
      calls: 3,
      okCalls: 2,
      failedCalls: 1,
      p95LatencyMs: 1200,
      lastError: 'timeout',
    });
    expect(out.byJudge[1].judgeId).toBe('schema-hypothesis');
  });
});
