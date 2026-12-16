/**
 * 统一判定层调用留痕单测：行构造、环境开关、旁路落库失败不影响主链。
 */
import {
  buildJudgeCallLogRow,
  persistJudgeCall,
  shouldPersistJudgeCall,
} from '../judge-call-log.service';
import type { JudgeOutcome } from '../judge.types';

const liveOutcome: JudgeOutcome = {
  judgeId: 'unit-judge',
  ok: true,
  value: { hit: true },
  provider: 'systemone',
  model: 'startlux-decision',
  latencyMs: 123.7,
  attempts: ['systemone#1'],
  mode: 'live',
  failMode: 'open',
};

describe('judge call log', () => {
  it('构造落库行：归属键与 attempts 序列化，不携带判定输入', () => {
    const row = buildJudgeCallLogRow(liveOutcome, {
      sessionId: 'sess-1',
      userId: 'user-1',
      pathId: 'path-1',
    });
    expect(row).toEqual({
      judgeId: 'unit-judge',
      mode: 'live',
      ok: true,
      reason: null,
      provider: 'systemone',
      model: 'startlux-decision',
      latencyMs: 123,
      attempts: JSON.stringify(['systemone#1']),
      errorMessage: null,
      sessionId: 'sess-1',
      userId: 'user-1',
      pathId: 'path-1',
    });
  });

  it('失败行截断错误信息，不落巨大异常文本', () => {
    const row = buildJudgeCallLogRow({
      ...liveOutcome,
      ok: false,
      reason: 'timeout',
      error: new Error('x'.repeat(1200)),
    });
    expect(row.reason).toBe('timeout');
    expect(row.errorMessage).toHaveLength(500);
  });

  it('开关语义：仅实际尝试落库；测试/显式关闭不落库', () => {
    expect(shouldPersistJudgeCall(liveOutcome, { NODE_ENV: 'production' } as NodeJS.ProcessEnv)).toBe(true);
    expect(shouldPersistJudgeCall(liveOutcome, { NODE_ENV: 'test' } as NodeJS.ProcessEnv)).toBe(false);
    expect(shouldPersistJudgeCall(liveOutcome, { NODE_ENV: 'production', JEST_WORKER_ID: '1' } as NodeJS.ProcessEnv)).toBe(false);
    expect(shouldPersistJudgeCall(liveOutcome, { NODE_ENV: 'production', JUDGE_CALL_LOG_DISABLED: '1' } as NodeJS.ProcessEnv)).toBe(false);
    const noAttempts: JudgeOutcome = { ...liveOutcome, ok: false, reason: 'disabled', attempts: [] };
    expect(shouldPersistJudgeCall(noAttempts, { NODE_ENV: 'production' } as NodeJS.ProcessEnv)).toBe(false);
  });

  it('旁路写入：成功 created；写库异常 dropped 且不抛出', async () => {
    const create = jest.fn(async () => ({}));
    const created = await persistJudgeCall(liveOutcome, { sessionId: 's1' }, {
      prismaClient: { judge_call_logs: { create } },
      env: { NODE_ENV: 'production' } as NodeJS.ProcessEnv,
    });
    expect(created).toBe('created');
    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({ judgeId: 'unit-judge', sessionId: 's1' }),
    });

    const dropped = await persistJudgeCall(liveOutcome, undefined, {
      prismaClient: { judge_call_logs: { create: async () => { throw new Error('db down'); } } },
      env: { NODE_ENV: 'production' } as NodeJS.ProcessEnv,
    });
    expect(dropped).toBe('dropped');

    const skipped = await persistJudgeCall(liveOutcome, undefined, { env: { NODE_ENV: 'test' } as NodeJS.ProcessEnv });
    expect(skipped).toBe('skipped');
  });
});
