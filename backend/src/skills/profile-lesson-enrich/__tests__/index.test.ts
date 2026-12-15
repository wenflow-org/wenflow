const mockCallPrompt = jest.fn();

jest.mock('../../../composers/prompt-composer', () => ({ callPrompt: mockCallPrompt }));

import { lessonKnowledgeEnricher } from '../index';
import type { LessonKnowledgeEnricherInput, LessonKnowledgeEnricherOutput } from '../index';
import type { PromptCallSpec } from '../../../composers/types';

type EnrichSpec = PromptCallSpec<LessonKnowledgeEnricherInput, LessonKnowledgeEnricherOutput>;

const input: LessonKnowledgeEnricherInput = {
  // 2026-11-09：台账新增「可追溯」硬约束——概念必须在知识看板或输入文本里出现，
  // 否则不进台账（模型凭空造的概念会让「N 个概念」不可复现）。这里给出 A/B/C
  // 三个看板概念，让「不注入伪值」的用例仍能覆盖全部三条输出。
  knowledgeState: [
    { name: 'A', status: 'mastered', progress: 100 },
    { name: 'B', status: 'learning', progress: 50 },
    { name: 'C', status: 'learning', progress: 50 },
  ],
  knowledgeDelta: { newlyMastered: ['A'] },
  taskContext: { learningPathId: 'path-1', taskId: 'task-1' },
};

describe('profile-lesson-enrich 失败显式传播', () => {
  beforeEach(() => jest.clearAllMocks());

  it('callPrompt 抛错 → handler 直接 throw（不再返回 success:true + fallback 伪数据）', async () => {
    mockCallPrompt.mockRejectedValue(new Error('provider timeout'));
    await expect(lessonKnowledgeEnricher(input)).rejects.toThrow('provider timeout');
    expect(mockCallPrompt).toHaveBeenCalledTimes(1);
  });

  it('callPrompt success:false → handler throw（保留错误信息）', async () => {
    mockCallPrompt.mockResolvedValue({
      success: false,
      error: { code: 'SKILL_X_FAILED', message: 'validation failed' },
      debug: { durationMs: 12 },
    });
    await expect(lessonKnowledgeEnricher(input)).rejects.toThrow('validation failed');
  });
});

describe('profile-lesson-enrich 非 JSON 重试', () => {
  beforeEach(() => jest.clearAllMocks());

  it('一次有界重试 + 纠偏话术（此前 maxAttempts=1，一次散文即整条失败）', async () => {
    mockCallPrompt.mockResolvedValue({ success: true, output: {}, debug: { durationMs: 1 } });

    await lessonKnowledgeEnricher(input);

    const spec = mockCallPrompt.mock.calls[0][0];
    expect(spec.retryStrategy?.maxAttempts).toBe(2);
    expect(spec.retryStrategy?.onValidationFail({ failureReason: 'response does not contain valid JSON object' }))
      .toContain('JSON');
  });
});

describe('profile-lesson-enrich normalize（不注入伪值）', () => {
  beforeEach(() => jest.clearAllMocks());

  it('模型输出空数组 → 输出保持空数组，不注入伪置信度/伪台账', async () => {
    mockCallPrompt.mockImplementation(async (spec: EnrichSpec, payload: LessonKnowledgeEnricherInput) => {
      const normalized = spec.normalizeOutput({}, payload);
      return { success: true, output: normalized, debug: { durationMs: 5 } };
    });

    const result = await lessonKnowledgeEnricher(input);

    expect(result.success).toBe(true);
    expect(result.quality).toBe('model');
    expect(result.output?.conceptLedger).toEqual([]);
    expect(result.output?.reusableFoundations).toEqual([]);
    expect(result.output?.blockedFoundations).toEqual([]);
    expect(result.output?.transferSignals).toEqual([]);
    expect(result.output?.recurringConfusions).toEqual([]);
    // 摘要缺省 → 空字符串（空即空，不脑补）
    expect(result.output?.knowledgeStateSummary).toBe('');
  });

  it('knowledgeStateSummary 原样保留（trim），非字符串 → 空字符串', async () => {
    mockCallPrompt.mockImplementation(async (spec: EnrichSpec, payload: LessonKnowledgeEnricherInput) => {
      const normalized = spec.normalizeOutput(
        { knowledgeStateSummary: '  学习者已掌握 CSV 结构，合并聚合仍脆弱。建议下一任务先复习分组聚合。  ' },
        payload
      );
      return { success: true, output: normalized, debug: { durationMs: 5 } };
    });

    const result = await lessonKnowledgeEnricher(input);
    expect(result.output?.knowledgeStateSummary).toBe(
      '学习者已掌握 CSV 结构，合并聚合仍脆弱。建议下一任务先复习分组聚合。'
    );

    mockCallPrompt.mockImplementation(async (spec: EnrichSpec, payload: LessonKnowledgeEnricherInput) => {
      const normalized = spec.normalizeOutput({ knowledgeStateSummary: 42 }, payload);
      return { success: true, output: normalized, debug: { durationMs: 5 } };
    });
    const result2 = await lessonKnowledgeEnricher(input);
    expect(result2.output?.knowledgeStateSummary).toBe('');
  });

  it('模型产出的 confidence 原样保留（不覆盖为 0.8/0.65 等伪值）', async () => {
    mockCallPrompt.mockImplementation(async (spec: EnrichSpec, payload: LessonKnowledgeEnricherInput) => {
      const normalized = spec.normalizeOutput({
        conceptLedger: [
          { conceptKey: 'A', label: 'A', familiarity: 'stable', transferReadiness: 'high', misconceptionRisk: 'low', evidenceCount: 3 },
        ],
        transferSignals: [{ conceptKey: 'A', label: 'A', readiness: 'high', confidence: 0.91 }],
        recurringConfusions: [{ conceptKey: 'B', label: 'B', pattern: 'p', confidence: 0.73, count: 2 }],
      }, payload);
      return { success: true, output: normalized, debug: { durationMs: 5 } };
    });

    const result = await lessonKnowledgeEnricher(input);

    expect(result.success).toBe(true);
    expect(result.output?.transferSignals?.[0].confidence).toBe(0.91);
    expect(result.output?.recurringConfusions?.[0].confidence).toBe(0.73);
    expect(result.output?.conceptLedger?.[0].evidenceCount).toBe(3);
  });

  it('部分字段缺失时仅做字段级归一化（confidence 缺省 clamp，不注入整段伪数组）', async () => {
    mockCallPrompt.mockImplementation(async (spec: EnrichSpec, payload: LessonKnowledgeEnricherInput) => {
      const normalized = spec.normalizeOutput({
        conceptLedger: [{ conceptKey: 'A', label: 'A' }],
        transferSignals: [{ conceptKey: 'A', label: 'A', readiness: 'high' }],
      }, payload);
      return { success: true, output: normalized, debug: { durationMs: 5 } };
    });

    const result = await lessonKnowledgeEnricher(input);

    expect(result.output?.conceptLedger).toHaveLength(1);
    expect(result.output?.conceptLedger?.[0].evidenceCount).toBe(0);
    expect(result.output?.transferSignals?.[0].confidence).toBe(0.5);
    expect(result.output?.recurringConfusions).toEqual([]);
  });

  it('evidenceCount 缺失/非法时按 0 处理（不虚报为 1）', async () => {
    mockCallPrompt.mockImplementation(async (spec: EnrichSpec, payload: LessonKnowledgeEnricherInput) => {
      const normalized = spec.normalizeOutput({
        conceptLedger: [
          { conceptKey: 'A', label: 'A', evidenceCount: undefined },
          { conceptKey: 'B', label: 'B', evidenceCount: -2 },
          { conceptKey: 'C', label: 'C', evidenceCount: 'abc' },
        ],
      }, payload);
      return { success: true, output: normalized, debug: { durationMs: 5 } };
    });

    const result = await lessonKnowledgeEnricher(input);

    expect(result.output?.conceptLedger?.map((c) => c.evidenceCount)).toEqual([0, 0, 0]);
  });
});
