import {
  COMPLETION_DEFERRAL_ABSOLUTE_CAP,
  COMPLETION_DEFERRAL_CAP,
  shouldDeferCompletionForClosure,
} from '../teaching-closure';

/**
 * 2026-12-10：末问判据只认结构化信号——待答检查点 / 本轮新出题 / 模型声明
 * control.awaitingLearnerResponse。不再扫正文问号或「请发给我」类祈使句。
 */
describe('收口闭合门禁 shouldDeferCompletionForClosure', () => {
  const base = {
    pendingCheckpoint: null as unknown,
    checkpointEmittedThisTurn: false,
    awaitingLearnerResponse: false,
    priorDeferrals: 0,
  };

  it('干净收尾（不等作答、无检查点）→ 放行完成', () => {
    const d = shouldDeferCompletionForClosure({
      ...base,
      reply: '今天这三个点你都自己走通了，回去记得复习，有问题随时来问。',
    });
    expect(d.defer).toBe(false);
    expect(d.reason).toBeNull();
  });

  it('模型声明仍在等学员作答 → 延迟一轮', () => {
    const d = shouldDeferCompletionForClosure({
      ...base,
      reply: '三国之后紧接着的是哪一段？A.晋 B.南北朝 C.秦汉',
      awaitingLearnerResponse: true,
    });
    expect(d.defer).toBe(true);
    expect(d.reason).toBe('awaiting-learner-response');
  });

  it('正文有问号但模型声明不在等 → 放行（不再按问号猜）', () => {
    const d = shouldDeferCompletionForClosure({
      ...base,
      reply: '今天就到这儿，好吗？',
      awaitingLearnerResponse: false,
    });
    expect(d.defer).toBe(false);
  });

  it('遗留未答检查点 → 延迟（优先于等作答声明）', () => {
    const d = shouldDeferCompletionForClosure({
      ...base,
      reply: '这道题你先想想，今天就到这儿。',
      pendingCheckpoint: { id: 'cp_1', question: '…' },
      awaitingLearnerResponse: true,
    });
    expect(d.defer).toBe(true);
    expect(d.reason).toBe('pending-checkpoint-unanswered');
  });

  it('本回合新产出检查题 → 延迟（优先于等作答声明、次于遗留 pending）', () => {
    const d = shouldDeferCompletionForClosure({
      ...base,
      reply: '最后考你一道？',
      checkpointEmittedThisTurn: true,
      awaitingLearnerResponse: true,
    });
    expect(d.reason).toBe('checkpoint-emitted-this-turn');
    expect(shouldDeferCompletionForClosure({
      ...base,
      reply: '最后考你一道？',
      checkpointEmittedThisTurn: true,
      awaitingLearnerResponse: true,
      pendingCheckpoint: { id: 'cp_old' },
    }).reason).toBe('pending-checkpoint-unanswered');
  });

  it(`活力兜底：全会话累计延迟到 ${COMPLETION_DEFERRAL_ABSOLUTE_CAP} 次后放行（防永不收敛）`, () => {
    const d = shouldDeferCompletionForClosure({
      ...base,
      reply: '还有什么想问的吗？',
      pendingCheckpoint: { id: 'cp_1' },
      checkpointEmittedThisTurn: true,
      awaitingLearnerResponse: true,
      priorDeferrals: COMPLETION_DEFERRAL_ABSOLUTE_CAP,
      capGraceUsed: true,
    });
    expect(d.defer).toBe(false);
    expect(d.reason).toBeNull();
  });

  it('到顶后的最后一问给一次宽限：先让学员作答，下一回合才放行（P0-2）', () => {
    const grace = shouldDeferCompletionForClosure({
      ...base,
      reply: '最后核对一处：要是表底还有合计，你框打印区域时框到哪儿？',
      awaitingLearnerResponse: true,
      priorDeferrals: COMPLETION_DEFERRAL_ABSOLUTE_CAP,
    });
    expect(grace.defer).toBe(true);
    expect(grace.capGrace).toBe(true);
    expect(grace.reason).toBe('awaiting-learner-response');

    const afterGrace = shouldDeferCompletionForClosure({
      ...base,
      reply: '最后核对一处：要是表底还有合计，你框打印区域时框到哪儿？',
      awaitingLearnerResponse: true,
      priorDeferrals: COMPLETION_DEFERRAL_ABSOLUTE_CAP + 1,
      capGraceUsed: true,
    });
    expect(afterGrace.defer).toBe(false);
  });

  it('同一道题重复延迟到上限 → 放行；换新题则重新获得额度（P0-2）', () => {
    const repeated = shouldDeferCompletionForClosure({
      ...base,
      reply: '这题再想想？',
      pendingCheckpoint: { id: 'cp_1', question: '一页宽为什么还叠？' },
      awaitingLearnerResponse: true,
      priorDeferrals: 3,
      previousDeferredQuestion: '一页宽为什么还叠？',
      priorDeferralsForSameQuestion: COMPLETION_DEFERRAL_CAP,
    });
    expect(repeated.defer).toBe(false);

    const newQuestion = shouldDeferCompletionForClosure({
      ...base,
      reply: '最后一问：手机上能不能整行读完，看哪儿？',
      awaitingLearnerResponse: true,
      priorDeferrals: 3,
      previousDeferredQuestion: '一页宽为什么还叠？',
      priorDeferralsForSameQuestion: COMPLETION_DEFERRAL_CAP,
    });
    expect(newQuestion.defer).toBe(true);
    expect(newQuestion.reason).toBe('awaiting-learner-response');
  });

  it('首次延迟：等作答声明在 cap-1 内仍然拦', () => {
    const d = shouldDeferCompletionForClosure({
      ...base,
      reply: '今天就到这儿，好吗？',
      awaitingLearnerResponse: true,
      priorDeferrals: COMPLETION_DEFERRAL_CAP - 1,
    });
    expect(d.defer).toBe(true);
  });

  it('客套收尾（有问题随时告诉我）但模型声明不在等 → 不延迟', () => {
    const d = shouldDeferCompletionForClosure({
      ...base,
      reply: '今天这三个点你都自己走通了，今天就到这里，有问题随时告诉我。',
      awaitingLearnerResponse: false,
    });
    expect(d.defer).toBe(false);
    expect(d.reason).toBeNull();
  });

  it('无问号但要求交付（把结果发给我）由模型声明承担 → 延迟', () => {
    const d = shouldDeferCompletionForClosure({
      ...base,
      reply: '今天就到这儿，把你整理好的三条线索发给我。',
      awaitingLearnerResponse: true,
    });
    expect(d.defer).toBe(true);
    expect(d.reason).toBe('awaiting-learner-response');
  });

  it('等作答声明同样受活力兜底约束（cap 到顶 + 宽限已用 → 放行）', () => {
    const d = shouldDeferCompletionForClosure({
      ...base,
      reply: '到这儿，把你整理好的三条线索发给我。',
      awaitingLearnerResponse: true,
      priorDeferrals: COMPLETION_DEFERRAL_ABSOLUTE_CAP,
      capGraceUsed: true,
    });
    expect(d.defer).toBe(false);
  });
});
