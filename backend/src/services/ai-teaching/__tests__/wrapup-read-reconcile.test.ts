/**
 * 读侧收口回归（LLM-CLASS-02 / LLM-CLASS-03）：复用 QA 长课真实 completed 会话的持久化形态，
 * 不新建 LLM 回合、不改库，只验证读投影能把历史不一致数据对回平台单一事实源。
 */
import { reconcileWrapupForRead } from '../wrapup-read-reconcile';
import type { SessionWrapupSummary } from '../../../skills/teaching-wrapup';

const PLATFORM_POINTS = [{ name: '泛型 extends 约束限定可传入类型', status: 'learning', progress: 88, kcId: 'kc-1a' }];

const QA_LAST_TEACHER_MESSAGE = '对，你这一步把 TypeScript 的判断口径说透了——它只看结构上有没有那个成员、类型对不对得上，不管语义是不是一回事。\n\n'
  + '这节课你从四段声明一路走到这里，最让你觉得「原来是这样」的是哪一处？或者还有哪块想接着问？';

function legacyWrapup() {
  const summary: SessionWrapupSummary = {
    topicSummary: '这节课你把 extends 当成一道「形状门槛」来读。',
    knowledgeSummary: '已掌握：泛型 extends 约束限定可传入类型；仍在学：约束体内仅可安全访问约束成员',
    practiceAdvice: '1. 下节课开场先判这个现场。',
    learningEvaluation: '亮点：能稳定判读四段约束。',
    knowledgeItems: [
      { name: '泛型 extends 约束限定可传入类型', status: 'mastered', progress: 88, evidence: '你独立判出 A 的 id 类型不符、B 通过、D 的 boolean 不满足 string | number' },
      { name: '约束体内仅可安全访问约束成员', status: 'learning', progress: 70, evidence: '还没在新声明上独立复验一次' },
    ],
    keyTakeaways: ['extends 后面那半截是一道门槛。'],
    actionPlan: [
      '待验证：或者还有哪块想接着问？',
      '下节课开场先判这个现场：function f<T extends { length: number }>(v: T) {} 里传 { length: 3, name: \'x\' } 和 { size: 3 }，哪个能过、为什么。',
      '找公司代码库里任意一段带 extends 的泛型声明。',
    ],
    evaluationHighlights: { strengths: ['能稳定判读四段约束'], improvements: [] },
    metricInterpretation: { session: '节奏顺畅。', longTerm: '可继续延伸。' },
    summaryVersion: 'v2',
  };
  return {
    status: 'complete',
    sources: { summary: 'model', evaluation: 'model' },
    summary,
    progress: { newlyMastered: [], movedToReview: [], stillLearning: ['泛型 extends 约束限定可传入类型'], unchangedMastered: [] },
    closureAudit: { openQuestion: true, code: 'FINALIZATION_OPEN_QUESTION', question: '或者还有哪块想接着问？', deferredTimes: 0 },
  };
}

function context() {
  return {
    knowledgePoints: PLATFORM_POINTS,
    messages: [
      { role: 'user', content: '能过。数组也有 length: number。' },
      { role: 'assistant', content: QA_LAST_TEACHER_MESSAGE },
    ],
  };
}

describe('reconcileWrapupForRead（历史 completed 会话只读修正）', () => {
  it('知识点：0/1 页头与列表同源（learning 88），幽灵点移出，已掌握文案不再出现', () => {
    const result = reconcileWrapupForRead(legacyWrapup(), context()) as ReturnType<typeof legacyWrapup>;
    expect(result.summary.knowledgeItems).toHaveLength(1);
    expect(result.summary.knowledgeItems[0]).toMatchObject({ status: 'learning', progress: 88 });
    expect(result.summary.knowledgeItems[0].evidence).toContain('你独立判出 A 的 id 类型不符');
    expect(result.summary.knowledgeSummary).toBe('仍在学：泛型 extends 约束限定可传入类型');
  });

  it('待验证：旧碎句补全为完整收尾问句并移到 openQuestion，其余建议原样保留', () => {
    const result = reconcileWrapupForRead(legacyWrapup(), context()) as ReturnType<typeof legacyWrapup>;
    // 2026-12-23：未答末问不再留在 actionPlan（那里只放可执行的下一步）
    expect(result.summary.openQuestion).toBe('这节课你从四段声明一路走到这里，最让你觉得「原来是这样」的是哪一处？或者还有哪块想接着问？');
    expect(result.summary.actionPlan).toHaveLength(2);
    expect(result.summary.actionPlan[0]).toContain('下节课开场先判这个现场');
    expect(result.summary.actionPlan[1]).toBe('找公司代码库里任意一段带 extends 的泛型声明。');
  });

  it('幂等：对齐后的 wrapup 再读一次原样返回（同一引用）', () => {
    const once = reconcileWrapupForRead(legacyWrapup(), context());
    const twice = reconcileWrapupForRead(once, context());
    expect(twice).toBe(once);
  });

  it('无平台看板 / 无消息时不动已持久化内容', () => {
    const source = legacyWrapup();
    expect(reconcileWrapupForRead(source, { knowledgePoints: [], messages: [] })).toBe(source);
    expect(reconcileWrapupForRead(source, undefined)).toBe(source);
  });

  // R19（2026-12-22）：真实 completed 会话里出现过 `待验证：说说你的依据。`（教师末句
  // 「你会怎么回他？说说你的依据。」被旧 lastTeacherUtterance 只取末句）。读侧要补回完整问句。
  it('R19：旧「待验证：说说你的依据。」按 messages 补全为「……你会怎么回他？说说你的依据。」', () => {
    const summary: SessionWrapupSummary = {
      ...legacyWrapup().summary,
      actionPlan: [
        '待验证：说说你的依据。',
        '打开你自己博客的 Network 面板，找一张慢图，把各段毫秒数抄下来相加。',
      ],
    };
    const legacy = { ...legacyWrapup(), summary };
    const result = reconcileWrapupForRead(legacy, {
      knowledgePoints: PLATFORM_POINTS,
      messages: [
        { role: 'user', content: '我先把各段耗时相加。' },
        { role: 'assistant', content: '你这一步抓得很稳。\n\n顺着这个，假如朋友看到 Initial connection 加 SSL 有 80 多毫秒，你会怎么回他？说说你的依据。' },
      ],
    }) as ReturnType<typeof legacyWrapup>;
    expect(result.summary.openQuestion).toBe('顺着这个，假如朋友看到 Initial connection 加 SSL 有 80 多毫秒，你会怎么回他？说说你的依据。');
    expect(result.summary.actionPlan).toEqual(['打开你自己博客的 Network 面板，找一张慢图，把各段毫秒数抄下来相加。']);
  });

  it('R19：旧「待验证：<纯陈述>」不是问题 → 无完整末问时落通用说明，不把陈述句当建议', () => {
    const summary: SessionWrapupSummary = {
      ...legacyWrapup().summary,
      actionPlan: ['待验证：你刚才自己写出了系数，说明这个「凑出来」的画面你已经抓住了。'],
    };
    const legacy = { ...legacyWrapup(), summary };
    const result = reconcileWrapupForRead(legacy, {
      knowledgePoints: PLATFORM_POINTS,
      messages: [{ role: 'assistant', content: '你刚才自己写出了系数，说明这个「凑出来」的画面你已经抓住了。' }],
    }) as ReturnType<typeof legacyWrapup>;
    expect(result.summary.openQuestion).toBe('最后提出的问题尚未得到学员回答');
    expect(result.summary.actionPlan).toEqual([]);
  });
});
