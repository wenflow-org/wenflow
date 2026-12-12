import {
  accumulateCheckpointAnswerStats,
  buildCheckpointAction,
  checkpointFallbackRate,
  isCheckpointFallback,
  resolveCheckpointDraft,
  type VisibleCheckpoint,
} from '../blackbox-checkpoint'

const CHECKPOINT: VisibleCheckpoint = {
  id: 'cp1',
  type: 'single_choice',
  question: '哪个是条件类型？',
  options: [
    { id: 'A', text: 'T extends U' },
    { id: 'B', text: 'Array<T>' },
  ],
  allowSkip: true,
}

describe('buildCheckpointAction（黑盒检查点作答动作）', () => {
  it('单选：取合法选项且只取一个', () => {
    const action = buildCheckpointAction(CHECKPOINT, { selectedOptionIds: ['B', 'A'] });
    expect(action).toEqual({
      type: 'submit_answer',
      answer: 'B. Array<T>',
      checkpointId: 'cp1',
      selectedOptionIds: ['B'],
    });
  });

  it('多选：保留全部合法选项，丢弃不存在的 id', () => {
    const multi: VisibleCheckpoint = { ...CHECKPOINT, type: 'multi_choice' };
    const action = buildCheckpointAction(multi, { selectedOptionIds: ['A', 'Z', 'B'] });
    expect(action).toMatchObject({ type: 'submit_answer', checkpointId: 'cp1', selectedOptionIds: ['A', 'B'] });
  });

  it('简答：草案文本作为作答', () => {
    const short: VisibleCheckpoint = { id: 'cp2', type: 'short_answer', question: '说说为什么' };
    const action = buildCheckpointAction(short, { answerText: '  因为类型会被擦除  ' });
    expect(action).toEqual({ type: 'submit_answer', answer: '因为类型会被擦除', checkpointId: 'cp2' });
  });

  it('无草案且允许跳过 → 走检查点提交接口的 skip（不是任务级 skip）', () => {
    const action = buildCheckpointAction(CHECKPOINT, null);
    expect(action).toEqual({ type: 'submit_answer', answer: '（跳过这个检查点）', checkpointId: 'cp1', skip: true });
  });

  it('无草案且不允许跳过 → 退化为第一个选项（不卡死链路）', () => {
    const noSkip: VisibleCheckpoint = { ...CHECKPOINT, allowSkip: false };
    const action = buildCheckpointAction(noSkip, undefined);
    expect(action).toEqual({
      type: 'submit_answer',
      answer: 'A. T extends U',
      checkpointId: 'cp1',
      selectedOptionIds: ['A'],
    });
  });

  it('草案里的非法选项 id 不参与判定（不误当作作答）', () => {
    const action = buildCheckpointAction(CHECKPOINT, { selectedOptionIds: ['ZZZ'] })
    // 非法 id 被丢弃 → 落到"允许跳过"分支
    expect(action).toMatchObject({ type: 'submit_answer', checkpointId: 'cp1', skip: true })
  });
});

/**
 * 兜底作答必须可计数（2026-11-30，外部评审风险 #5「测量污染」）：
 * 无草稿且不允许跳过时 harness 选中第一个选项——不是模拟器的判断，会系统性制造答错样本。
 */
describe('兜底作答可计数（resolveCheckpointDraft / accumulateCheckpointAnswerStats）', () => {
  const noSkip: VisibleCheckpoint = { ...CHECKPOINT, allowSkip: false }

  it('选择题草案只给了文本 → 不当作作答（平台会判「提交的选项无效」）', () => {
    // 2026-12-10 实跑：single_choice 只收到 answerText，提交后平台 400「提交的选项无效」。
    // allowSkip=true → 走 skip；不允许跳过 → 首选项兜底。绝不能把文本塞给选择题接口。
    expect(resolveCheckpointDraft(CHECKPOINT, { answerText: ' 选 A，因为主元列 ' })).toBe('skip')
    expect(buildCheckpointAction(CHECKPOINT, { answerText: ' 选 A，因为主元列 ' })).toMatchObject({
      type: 'submit_answer',
      checkpointId: 'cp1',
      skip: true,
    })
    expect(resolveCheckpointDraft(noSkip, { answerText: ' 选 A ' })).toBe('fallback-first-option')
    expect(buildCheckpointAction(noSkip, { answerText: ' 选 A ' })).toMatchObject({
      checkpointId: 'cp1',
      selectedOptionIds: ['A'],
    })
  })

  it('resolveCheckpointDraft 与 buildCheckpointAction 同口径：三类模拟器作答 + 两类兜底', () => {
    expect(resolveCheckpointDraft(CHECKPOINT, { selectedOptionIds: ['B'] })).toBe('picked')
    expect(resolveCheckpointDraft(CHECKPOINT, null)).toBe('skip')
    expect(resolveCheckpointDraft(noSkip, undefined)).toBe('fallback-first-option')
    expect(resolveCheckpointDraft({ id: 'cp3', type: 'short_answer', question: '说说为什么' }, { answerText: ' 因为 ' })).toBe('text')
    expect(resolveCheckpointDraft({ id: 'cp3', type: 'short_answer', question: '说说为什么' }, undefined)).toBe('fallback-no-draft')
    expect(isCheckpointFallback('fallback-first-option')).toBe(true)
    expect(isCheckpointFallback('fallback-no-draft')).toBe(true)
    expect(isCheckpointFallback('skip')).toBe(false)
  })

  it('非法选项 id 被丢弃后按无草稿处理——落入兜底，而不是被当成作答', () => {
    expect(resolveCheckpointDraft(noSkip, { selectedOptionIds: ['ZZZ'] })).toBe('fallback-first-option')
  })

  it('accumulateCheckpointAnswerStats：每次提交 +1，只有兜底才累加 fallbacks 及其细分', () => {
    let stats = accumulateCheckpointAnswerStats(undefined, 'picked')
    expect(stats).toEqual({ submits: 1, fallbacks: 0, firstOption: 0, noDraft: 0 })
    stats = accumulateCheckpointAnswerStats(stats, 'skip')
    stats = accumulateCheckpointAnswerStats(stats, 'fallback-first-option')
    expect(stats).toEqual({ submits: 3, fallbacks: 1, firstOption: 1, noDraft: 0 })
    // 缺失 / 非法的旧计数按 0 计，不产生 NaN
    expect(accumulateCheckpointAnswerStats({ submits: 'x', fallbacks: -3 }, 'fallback-no-draft'))
      .toEqual({ submits: 1, fallbacks: 1, firstOption: 0, noDraft: 1 })
  })

  it('checkpointFallbackRate：没有提交或没有计数 → null（「没统计」不是 0）', () => {
    expect(checkpointFallbackRate(undefined)).toBeNull()
    expect(checkpointFallbackRate(null)).toBeNull()
    expect(checkpointFallbackRate({ submits: 0, fallbacks: 0 })).toBeNull()
    expect(checkpointFallbackRate({ submits: 4, fallbacks: 1 })).toBe(0.25)
  });
});
