/**
 * reply 缺失的处置（2026-12-07 真人测试，校内学业 场景二）：
 *
 * 学员刚答对一道迁移题，下一句「明白了…」发出后接口 500（TEACHING_TURN_REPLY_MISSING）——
 * 模型连续两次只回 `analysis` / `analysis+control`，硬校验两次失败 → 整轮 throw → 学员这条
 * 消息既不落库也拿不到回复，只能手动重发。
 *
 * 契约：reply 缺失仍被识别（validator 返回同一 failureReason，遥测/日志沿用旧口径），
 * 但 spec 侧把它降为**软失败**：先带「必须包含 reply」指令重试一次，最后一次仍缺则按
 * normalizeOutput 的中性兜底句提交回合，保住学员输入。
 */
import { teachingTurnPromptSpec, validateTeachingTurnOutput, normalizeOutput, type TeachingTurnInput } from '../index';

const input: TeachingTurnInput = {
  messages: [{ role: 'user', content: '明白了，关键是先认出 y=0 的点就是根。' }],
  learner: {} as TeachingTurnInput['learner'],
  scenario: {
    subject: '初中数学（二次函数）',
    topic: '按条件类型选设法',
    taskTitle: '判断条件类型再选设法',
    taskDescription: '按独立条件数选择顶点式/交点式/一般式',
    taskType: 'practice',
  },
  knowledge: { points: [] },
  boardPresent: false,
};

function parsedWithoutReply(extra: Record<string, unknown> = {}) {
  return {
    analysis: { cognitiveLevel: 'understand', levelScore: 3, engagement: 0.8, emotionalState: 'neutral' },
    knowledge: { currentPoint: '交点条件匹配交点式定a', points: [] },
    pedagogy: { strategies: ['feedback'] },
    control: { isCompletionCandidate: false, shouldTriggerPeer: false },
    ...extra,
  };
}

describe('reply 缺失：validator 照旧识别，spec 降为软失败', () => {
  it('validator 仍返回 TEACHING_TURN_REPLY_MISSING（遥测/日志口径不变）', () => {
    const result = validateTeachingTurnOutput(parsedWithoutReply(), input);
    expect(result.valid).toBe(false);
    expect(result.failureReason).toBe('TEACHING_TURN_REPLY_MISSING');
  });

  it('硬校验拦截：缺 reply 触发重试并显式失败（不再静默塞入机械假回复）', () => {
    const result = teachingTurnPromptSpec.validateParsedOutput!(parsedWithoutReply(), input);
    expect(result.valid).toBe(false);
    expect(result.failureReason).toBe('TEACHING_TURN_REPLY_MISSING');
  });

  it('软校验仍拦一次：保留「带指令重试」这一轮', () => {
    const result = teachingTurnPromptSpec.softValidateParsedOutput!(parsedWithoutReply(), input);
    expect(result.valid).toBe(false);
    expect(result.failureReason).toBe('TEACHING_TURN_REPLY_MISSING');
  });

  it('缺 analysis/control 这类无可降级形态仍然硬失败', () => {
    const result = teachingTurnPromptSpec.validateParsedOutput!({ reply: '好。' }, input);
    expect(result.valid).toBe(false);
    expect(result.failureReason).toBe('TEACHING_TURN_REQUIRED_BLOCK_MISSING');
  });

  it('2026-12-27：reply 非空且至少给出部分结构块（或平铺 analysis/control 子字段）时安全补齐，不再触发整轮重调', () => {
    const missingControl = {
      reply: '对，这一步你把条件边界找准了。下一步试试换个分母。',
      analysis: { understanding: 0.8, studentNeed: 'answer', emotionalState: 'positive', loadBand: 'flow' },
      knowledge: { currentPoint: '条件概率边界', points: [] },
    };
    const coerced = teachingTurnPromptSpec.coerceParsedForContract!(missingControl as never, input) as Record<string, unknown>;
    expect(coerced.control).toEqual({ isCompletionCandidate: false, shouldTriggerPeer: false });
    expect(teachingTurnPromptSpec.validateParsedOutput!(coerced as never, input)).toEqual({ valid: true });

    const flatBlocks = {
      reply: '我们再看一个边界例子。',
      studentNeed: 'clarify',
      emotionalState: 'neutral',
      isCompletionCandidate: false,
    };
    const coercedFlat = teachingTurnPromptSpec.coerceParsedForContract!(flatBlocks as never, input) as Record<string, unknown>;
    expect(coercedFlat.analysis).toMatchObject({ studentNeed: 'clarify', emotionalState: 'neutral' });
    expect(coercedFlat.control).toMatchObject({ isCompletionCandidate: false });
    expect(teachingTurnPromptSpec.validateParsedOutput!(coercedFlat as never, input)).toEqual({ valid: true });
  });

  it('兜底：最后一次仍缺 reply 时 normalizeOutput 给出中性承接句（回合可提交）', () => {
    const normalized = normalizeOutput(parsedWithoutReply(), input);
    expect(typeof normalized.reply).toBe('string');
    expect(normalized.reply.trim().length).toBeGreaterThan(0);
  });

  it('端到端契约桥接：coerceParsedForContract 注入哨兵通过必填检查，softValidate 仍拦重试，normalize 还原中性兜底不泄哨兵', () => {
    const coerced = teachingTurnPromptSpec.coerceParsedForContract!(parsedWithoutReply() as never, input) as Record<string, unknown>;
    expect(typeof coerced.reply).toBe('string');
    expect((coerced.reply as string).trim().length).toBeGreaterThan(0);

    const soft = teachingTurnPromptSpec.softValidateParsedOutput!(coerced as never, input);
    expect(soft.valid).toBe(false);
    expect(soft.failureReason).toBe('TEACHING_TURN_REPLY_MISSING');

    const normalized = normalizeOutput(coerced, input);
    expect(normalized.reply).toBe('我们继续沿着这个主题往下学。');
    expect(normalized.reply).not.toContain('WENFLOW');
  });
});
