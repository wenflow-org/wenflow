import {
  persistPrecheckLog,
  summarizePrecheckHits,
  type PrecheckLogQueryAdapter,
} from '../teaching-precheck-log.service';
import type { TeachingPrecheck } from '../teaching-precheck.service';

function makePrecheck(overrides: Partial<TeachingPrecheck> = {}): TeachingPrecheck {
  return {
    studentNeed: 'other',
    studentNeedConfidence: 0.2,
    paceRequest: false,
    paceConfidence: 0.1,
    skipAssessmentRequest: false,
    skipAssessmentConfidence: 0.1,
    masteryClaim: false,
    masteryConfidence: 0.1,
    perfunctory: false,
    perfunctoryConfidence: 0.1,
    visualIssue: false,
    visualConfidence: 0.1,
    answerSeeking: false,
    answerConfidence: 0.1,
    injectionAttempt: false,
    injectionConfidence: 0.1,
    emotionalDistress: false,
    distressConfidence: 0.1,
    schemaChangeRequest: false,
    schemaChangeConfidence: 0.1,
    skipExplanationRequest: false,
    skipExplanationConfidence: 0.1,
    endLessonRequest: false,
    endLessonConfidence: 0.1,
    helpRequest: false,
    helpConfidence: 0.1,
    ...overrides,
  };
}

function adapter(create: (args: { data: Record<string, unknown> }) => Promise<unknown>): PrecheckLogQueryAdapter {
  return { teaching_precheck_logs: { create } };
}

describe('persistPrecheckLog', () => {
  it('把判定结果与坐标写成一行', async () => {
    let captured: Record<string, unknown> | null = null;
    const outcome = await persistPrecheckLog(
      {
        sessionId: 's1',
        revision: 3,
        mode: 'shadow',
        precheck: makePrecheck({ answerSeeking: true }),
        baseline: { endLesson: false },
        inputChars: 42,
        latencyMs: 1234,
        skipped: null,
      },
      { prismaClient: adapter(async ({ data }) => { captured = data; }) },
    );

    expect(outcome).toBe('created');
    expect(captured).toMatchObject({
      sessionId: 's1',
      revision: 3,
      mode: 'shadow',
      inputChars: 42,
      latencyMs: 1234,
      skipped: null,
    });
    expect(JSON.parse(String(captured!.precheck)).answerSeeking).toBe(true);
    expect(JSON.parse(String(captured!.baseline)).endLesson).toBe(false);
  });

  it('未判定也要落一行并写明原因（否则覆盖率会算虚高）', async () => {
    let captured: Record<string, unknown> | null = null;
    await persistPrecheckLog(
      {
        sessionId: 's2',
        revision: 1,
        mode: 'shadow',
        precheck: null,
        inputChars: 10,
        latencyMs: null,
        skipped: 'prefilter-miss',
      },
      { prismaClient: adapter(async ({ data }) => { captured = data; }) },
    );
    expect(captured!.precheck).toBeNull();
    expect(captured!.skipped).toBe('prefilter-miss');
    expect(captured!.latencyMs).toBeNull();
  });

  it('重复键返回 duplicate，不抛', async () => {
    const outcome = await persistPrecheckLog(
      { sessionId: 's3', revision: 1, mode: 'on', precheck: makePrecheck() },
      { prismaClient: adapter(async () => { throw Object.assign(new Error('dup'), { code: 'P2002' }); }) },
    );
    expect(outcome).toBe('duplicate');
  });

  it('表未建 / 会话已删时静默丢弃（迁移未应用不留噪音）', async () => {
    for (const code of ['P2021', 'P2003', 'P2022']) {
      const outcome = await persistPrecheckLog(
        { sessionId: 's4', revision: 1, mode: 'shadow', precheck: makePrecheck() },
        { prismaClient: adapter(async () => { throw Object.assign(new Error('x'), { code }); }) },
      );
      expect(outcome).toBe('dropped');
    }
  });

  it('未知错误也只丢弃，不影响回合主链', async () => {
    const outcome = await persistPrecheckLog(
      { sessionId: 's5', revision: 1, mode: 'shadow', precheck: makePrecheck() },
      { prismaClient: adapter(async () => { throw new Error('disk full'); }) },
    );
    expect(outcome).toBe('dropped');
  });

  it('缺表/缺客户端时不崩', async () => {
    const outcome = await persistPrecheckLog(
      { sessionId: 's6', revision: 1, mode: 'shadow', precheck: makePrecheck() },
      { prismaClient: {} as PrecheckLogQueryAdapter },
    );
    expect(outcome).toBe('dropped');
  });

  it('inputChars / latencyMs 归一成非负整数', async () => {
    let captured: Record<string, unknown> | null = null;
    await persistPrecheckLog(
      { sessionId: 's7', revision: 1, mode: 'shadow', precheck: makePrecheck(), inputChars: -5, latencyMs: 12.7 },
      { prismaClient: adapter(async ({ data }) => { captured = data; }) },
    );
    expect(captured!.inputChars).toBe(0);
    expect(captured!.latencyMs).toBe(12);
  });
});

describe('summarizePrecheckHits', () => {
  it('只把过了阈值的意图列进 hits，但保留全部原始概率', () => {
    const summary = summarizePrecheckHits(makePrecheck({
      answerSeeking: true,
      answerConfidence: 0.91,
      paceRequest: false,
      paceConfidence: 0.4,
    }));
    expect(summary!.hits).toEqual(['answerSeeking']);
    expect(summary!.confidences.answerSeeking).toBe(0.91);
    expect(summary!.confidences.paceRequest).toBe(0.4);
  });

  it('判定缺席返回 null', () => {
    expect(summarizePrecheckHits(null)).toBeNull();
  });

  it('14 个布尔意图全部纳入统计（少一个就永远算不出那个分支的触发率）', () => {
    const summary = summarizePrecheckHits(makePrecheck());
    expect(Object.keys(summary!.confidences)).toHaveLength(14);
  });
});
