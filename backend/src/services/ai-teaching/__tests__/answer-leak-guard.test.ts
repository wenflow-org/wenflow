/**
 * 防泄题专项治理 Phase 1 回归测试（2026-12-26）：
 * 1) withheldContext 构建：只传未揭晓问句与待验证 KC，绝不混入答案键原文；
 * 2) auditVisualCanvasAgainstLeaks：typed knowledgeCanvas 与 legacy html 均拦答案键与显式剧透判词，不误伤中性现象节点；
 * 3) designVisualCanvasBoard 闭环：命中泄题先定向重画一次，仍泄题 fail-safe 退回 keep 并打遥测；
 * 4) checkpoint-feedback-guard 非字母泄题：拦简答要点/完整改写泄题与选项独占子句泄题，不误伤问句/否定/最小线索；
 * 5) collectPersistentBoardVisibleText：常驻 visual-canvas 白板文本可被布题轮复述检测采集。
 */
const mockCallPrompt = jest.fn();
const mockRecordDegradation = jest.fn();

jest.mock('../../../composers/prompt-composer', () => ({
  callPrompt: (...args: unknown[]) => mockCallPrompt(...args),
}));
jest.mock('../../../skills/degradation-telemetry', () => ({
  recordDegradation: (...args: unknown[]) => mockRecordDegradation(...args),
}));
jest.mock('../../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import {
  auditExitTicketItemLeak,
  auditVisualCanvasAgainstLeaks,
  buildBoardWithheldContext,
  collectPersistentBoardVisibleText,
  extractTrailingOpenQuestion,
  sanitizeOpeningFigureAgainstSpoilers,
  shouldDeferTeachingReplyStream,
} from '../answer-leak-guard';
import { designVisualCanvasBoard } from '../teaching-board-design.service';
import { stripUngroundedAnswerClaims } from '../checkpoint-feedback-guard';
import { isCheckpointAnswerAlreadyGiven } from '../teaching-checkpoint';
import type { BoardState } from '../board-state';

const REF = { kcId: 'kc-sql-leftmost', truthCardVersion: 'truthCard/v1@2026-12-20.1' };

function makeTypedCanvas(labels: string[], title = '联合索引命中排查') {
  return {
    action: 'replace',
    figure: {
      kind: 'visual-canvas',
      spec: {
        title,
        knowledgeCanvas: {
          schema: 'knowledge-canvas/v1',
          title,
          kcRefs: [REF],
          skeleton: { kind: 'case-grid', id: 'sk-1', frozen: false },
          nodes: labels.map((label, idx) => ({
            id: `n-${idx}`,
            label,
            role: 'case',
            status: 'hypothesis',
          })),
          edges: [],
          layers: { skeleton: true, boundary: false, misconception: false, evidence: false, tension: false },
          evidenceAnchors: [],
          misconceptions: [],
          patchSeq: 0,
        },
      },
    },
  };
}

describe('Phase 1-A：withheldContext 与白板防泄题硬闸', () => {
  beforeEach(() => {
    mockCallPrompt.mockReset();
    mockRecordDegradation.mockReset();
  });

  it('extractTrailingOpenQuestion 抽取末尾有效开放问句，忽略过短语气词', () => {
    expect(extractTrailingOpenQuestion('先看 Q1 命中了两列。再看 Q2，它想用上联合索引得先过哪一列的关？')).toBe(
      '再看 Q2，它想用上联合索引得先过哪一列的关？',
    );
    expect(extractTrailingOpenQuestion('这句没有问号。')).toBeNull();
  });

  it('buildBoardWithheldContext 只含问题与未过关 KC，绝不携带答案键', () => {
    const ctx = buildBoardWithheldContext({
      teacherReply: '对比 Q1 和 Q2，Q2 为什么走了全表扫描？',
      awaitingCheckpoint: true,
      unverifiedKcs: ['联合索引最左前缀匹配', '索引列函数导致有序性破坏'],
    });
    expect(ctx).not.toBeNull();
    expect(ctx?.openQuestion).toContain('Q2 为什么走了全表扫描');
    expect(ctx?.awaitingCheckpoint).toBe(true);
    expect(ctx?.unverifiedKcs).toEqual(['联合索引最左前缀匹配', '索引列函数导致有序性破坏']);
    expect(buildBoardWithheldContext({ teacherReply: '今天先聊到这里。', awaitingCheckpoint: false, unverifiedKcs: [] })).toBeNull();
  });

  it('auditVisualCanvasAgainstLeaks：拦 typed 节点命中检查点答案键与显式剧透判词，放行中性现象标签', () => {
    const answerSource = {
      expectedKeywords: ['跳过最左列', 'YEAR函数破坏有序性'],
    };
    const withheld = buildBoardWithheldContext({ teacherReply: 'Q2 为什么没走索引？', awaitingCheckpoint: true });

    const leaked = auditVisualCanvasAgainstLeaks({
      figure: makeTypedCanvas(['Q1 两列命中', 'Q2 跳过最左列']).figure,
      withheldContext: withheld,
      answerSource,
    });
    expect(leaked.some((i) => i.code === 'CHECKPOINT_ANSWER_KEY_LEAK')).toBe(true);

    const spoilerTitle = auditVisualCanvasAgainstLeaks({
      figure: makeTypedCanvas(['Q1 两列命中', 'Q2 全表扫描'], '正确答案：必须带 user_id').figure,
      withheldContext: withheld,
    });
    expect(spoilerTitle.some((i) => i.code === 'BOARD_SPOILER_CONCLUSION')).toBe(true);

    const clean = auditVisualCanvasAgainstLeaks({
      figure: makeTypedCanvas(['Q1 两列命中', 'Q2 全表扫描', 'Q3 年函数条件']).figure,
      withheldContext: withheld,
      answerSource,
    });
    expect(clean).toEqual([]);
  });

  it('auditVisualCanvasAgainstLeaks：legacy HTML 剥离 style 后检出可见文本答案泄漏', () => {
    const answerSource = {
      options: [
        { id: 'A', text: '索引列套函数破坏有序性' },
        { id: 'B', text: '表数据量太小' },
      ],
      correctOptionIds: ['A'],
    };
    const htmlFig = {
      kind: 'visual-canvas',
      spec: {
        title: '查询对比',
        html: '<div class="wf-canvas"><style>.x{color:var(--wf-ink)}</style><svg viewBox="0 0 200 100"><text>结论：索引列套函数破坏有序性</text></svg></div>',
      },
    };
    const issues = auditVisualCanvasAgainstLeaks({ figure: htmlFig, answerSource });
    expect(issues.some((i) => i.code === 'CHECKPOINT_ANSWER_KEY_LEAK')).toBe(true);
  });

  it('designVisualCanvasBoard：首次泄题触发定向重画并成功，且 answerSource 绝不进 LLM payload', async () => {
    mockCallPrompt
      .mockResolvedValueOnce({ success: true, output: makeTypedCanvas(['Q1 两列命中', 'Q2 跳过最左列']) })
      .mockResolvedValueOnce({ success: true, output: makeTypedCanvas(['Q1 两列命中', 'Q2 全表扫描']) });

    const withheldContext = buildBoardWithheldContext({
      teacherReply: 'Q2 为什么走全表扫描？',
      awaitingCheckpoint: true,
      unverifiedKcs: ['联合索引最左前缀匹配'],
    });
    const res = await designVisualCanvasBoard(
      {
        task: { title: '索引排查', description: '对比 SQL', taskType: 'diagnose', material: 'Q1/Q2' },
        scenario: { subject: 'MySQL', topic: '索引', learnerLevel: 'intermediate' },
        studentSays: '我猜是因为少写了一列。',
        teacherReply: 'Q2 为什么走全表扫描？',
        knowledgeRefs: [REF],
        withheldContext,
        answerSource: { expectedKeywords: ['跳过最左列'] },
      },
      { sessionId: 's-leak-1', taskId: 't-leak-1' },
    );

    expect(res.outcome).toBe('figure');
    expect(mockCallPrompt).toHaveBeenCalledTimes(2);
    // 绝不能把 answerSource 序列化进喂给模型的 payload！
    const sentPayload = mockCallPrompt.mock.calls[0][1] as Record<string, unknown>;
    expect('answerSource' in sentPayload).toBe(false);
    expect(sentPayload.withheldContext).toEqual(withheldContext);
  });

  it('designVisualCanvasBoard：重画后仍泄题 → fail-safe 退回 keep 并记 MODEL_ANSWER_LEAK 遥测', async () => {
    mockCallPrompt.mockResolvedValue({ success: true, output: makeTypedCanvas(['Q2 跳过最左列']) });
    const res = await designVisualCanvasBoard(
      {
        task: { title: '索引排查', description: '对比 SQL', taskType: 'diagnose' },
        scenario: { subject: 'MySQL', topic: '索引', learnerLevel: 'intermediate' },
        studentSays: '不知道',
        teacherReply: 'Q2 为什么走全表扫描？',
        knowledgeRefs: [REF],
        withheldContext: buildBoardWithheldContext({ teacherReply: 'Q2 为什么走全表扫描？', awaitingCheckpoint: true }),
        answerSource: { expectedKeywords: ['跳过最左列'] },
      },
      { sessionId: 's-leak-2', taskId: 't-leak-2' },
    );
    expect(res.outcome).toBe('keep');
    expect(res.reason).toContain('board-answer-leak-blocked');
    expect(mockRecordDegradation).toHaveBeenCalledWith(
      expect.objectContaining({
        faultCategory: 'MODEL_ANSWER_LEAK',
        mitigationApplied: 'block-spoiler-board-fallback-keep',
      }),
    );
  });
});

describe('Phase 1-B：判错重答轮非字母泄题守卫与常驻白板扫描', () => {
  it('简答题未共享答案键时，剥离直接说出完整改写/核心要点的泄题句', () => {
    const shortCheckpoint = {
      question: '如何改写 Q3 的 WHERE 条件，让 created_at 能用上索引？',
      expectedKeywords: ['范围查询|created_at >= "2026-01-01" AND created_at < "2027-01-01"', '去掉 YEAR 函数|不在索引列套函数'],
    };
    const reply =
      '这一步还没对上：YEAR(created_at) 破坏了索引排序。'
      + '正确写法是直接改成范围查询 created_at >= "2026-01-01" AND created_at < "2027-01-01"。'
      + '你再结合时间区间想想怎么改？';

    const res = stripUngroundedAnswerClaims(reply, shortCheckpoint, { passed: false, answerKeyShared: false });
    expect(res.applied).toBe(true);
    expect(res.stripped).toHaveLength(1);
    expect(res.reply).not.toContain('2026-01-01');
    expect(res.reply).toContain('这一步还没对上');
    expect(res.reply).toContain('你再结合时间区间想想怎么改？');
  });

  it('简答题正常的引导线索与问句不被误剥（低误报保障）', () => {
    const shortCheckpoint = {
      question: '如何改写 Q3 的 WHERE 条件，让 created_at 能用上索引？',
      expectedKeywords: ['范围查询|时间区间', '去掉函数'],
    };
    const hintReply =
      '这一步还没对上：B+ 树里存的是原始时间值，套了函数就对不上序了。'
      + '如果不套函数、换成时间区间来写，条件可以怎么表达？';

    const res = stripUngroundedAnswerClaims(hintReply, shortCheckpoint, { passed: false, answerKeyShared: false });
    expect(res.applied).toBe(false);
    expect(res.stripped).toHaveLength(0);
    expect(res.reply).toBe(hintReply);
  });

  it('选择题未共享答案键时，即使不写选项字母、直接说出正确选项独占子句也会被剥离', () => {
    const choiceCheckpoint = {
      question: 'Q3 里 created_at 未用上索引的主要原因是？',
      options: [
        { id: 'A', text: '索引列套函数破坏了原始有序性' },
        { id: 'B', text: '表里数据行数太少' },
      ],
      correctOptionIds: ['A'],
    };
    const reply = '这一步还没对上。其实本质就是索引列套函数破坏了原始有序性。再看看 Q3 的条件写法？';
    const res = stripUngroundedAnswerClaims(reply, choiceCheckpoint, { passed: false, answerKeyShared: false });
    expect(res.applied).toBe(true);
    expect(res.reply).not.toContain('索引列套函数破坏了原始有序性');
    expect(res.reply).toContain('再看看 Q3 的条件写法？');
  });

  it('answerKeyShared=true 时不拦截正常讲透答案', () => {
    const shortCheckpoint = {
      question: '如何改写 Q3？',
      expectedKeywords: ['created_at >= "2026-01-01"'],
    };
    const reply = '正确写法是直接改成 created_at >= "2026-01-01"。';
    const res = stripUngroundedAnswerClaims(reply, shortCheckpoint, { passed: false, answerKeyShared: true });
    expect(res.applied).toBe(false);
    expect(res.reply).toBe(reply);
  });

  it('collectPersistentBoardVisibleText 能采集常驻 typed visual-canvas 白板文本供复述检测识别', () => {
    const board = {
      taskId: 't1',
      revision: 1,
      figure: {
        kind: 'visual-canvas',
        maskedSpec: makeTypedCanvas(['Q1 两列命中', 'Q2 跳过最左列导致全表扫描']).figure.spec,
      },
    } as unknown as BoardState;
    const text = collectPersistentBoardVisibleText(board);
    expect(text).toContain('Q2 跳过最左列导致全表扫描');
    const recall = isCheckpointAnswerAlreadyGiven(
      {
        question: 'Q2 为什么全表扫描？',
        type: 'short_answer',
        expectedKeywords: ['跳过最左列导致全表扫描'],
      },
      [text],
    );
    expect(recall.recall).toBe(true);
  });
});

describe('Phase 2：高危轮流式控流 + 开场防剧透 + 防泄题（终检同构/自泄）', () => {
  it('shouldDeferTeachingReplyStream：常规讲解轮不延后；判错重答未共享答案键与出题轮延后流式', () => {
    // 常规讲解轮：实时流式透传，首字零回退
    expect(shouldDeferTeachingReplyStream({ controls: { emitCheckpoint: false } })).toBe(false);
    // 答对轮（已共享答案键）：不延后
    expect(shouldDeferTeachingReplyStream({
      controls: { emitCheckpoint: false, checkpointVerdict: { passed: true, correctAnswer: 'A. 选项' } },
    })).toBe(false);
    // 判错重答次数用完（已共享答案键）：不延后
    expect(shouldDeferTeachingReplyStream({
      controls: { emitCheckpoint: false, checkpointVerdict: { passed: false, correctAnswer: 'A. 选项' } },
    })).toBe(false);
    // 判错重答且未共享答案键：必须延后过防泄硬闸
    expect(shouldDeferTeachingReplyStream({
      controls: { emitCheckpoint: false, checkpointVerdict: { passed: false, correctAnswer: null } },
    })).toBe(true);
    // 终检判错重答且未共享答案键：延后
    expect(shouldDeferTeachingReplyStream({
      controls: { emitCheckpoint: false, exitTicketVerdict: { passed: false, correctAnswer: null } },
    })).toBe(true);
    // 本轮出题轮：延后
    expect(shouldDeferTeachingReplyStream({
      controls: { emitCheckpoint: true },
    })).toBe(true);
  });

  it('sanitizeOpeningFigureAgainstSpoilers：清洗 note/caption/title 显式剧透，保留中性原话图', () => {
    const spoiled = {
      kind: 'state-strip',
      caption: '正确答案是片段B接不下去',
      spec: {
        title: '答案是：片段B冷场',
        frames: [{ label: '片段A', items: ['乙：哦，好吃吗？'] }],
        note: '结论是片段B因为转到自己减肥导致断链。',
      },
    };
    const cleaned = sanitizeOpeningFigureAgainstSpoilers(spoiled, { openingMode: 'predict' });
    expect(cleaned.sanitized).toHaveLength(3);
    expect(cleaned.figure.caption).toBeNull();
    expect(cleaned.figure.spec.title).toBe('材料对比速览');
    expect(cleaned.figure.spec.note).toBe('只摆材料原话，结论留给你判断。');

    const neutral = {
      kind: 'state-strip',
      caption: null,
      spec: {
        title: '三段闲聊：同一开场，三种接法',
        frames: [{ label: '片段A', items: ['乙：哦，好吃吗？'] }],
        note: '只列材料原话，哪一段接不下去留给你判断。',
      },
    };
    const untouched = sanitizeOpeningFigureAgainstSpoilers(neutral, { openingMode: 'example-first' });
    expect(untouched.sanitized).toEqual([]);
    expect(untouched.figure).toBe(neutral);
  });

  it('auditExitTicketItemLeak：拦截课内原题复用/高同构题面与题干自泄，放行真正新情境题', () => {
    const avoid = [
      '表 orders 建有联合索引 (user_id, status, created_at)，SELECT * FROM orders WHERE user_id = 101 AND YEAR(created_at) = 2026 为什么无法用上 created_at 索引？',
    ];
    // 1) 几乎照抄原题（只改个数字 101 -> 202）→ 命中同构泄题
    const nearDup = auditExitTicketItemLeak({
      question: '表 orders 建有联合索引 (user_id, status, created_at)，SELECT * FROM orders WHERE user_id = 202 AND YEAR(created_at) = 2026 为什么无法用上 created_at 索引？',
      avoidQuestions: avoid,
    });
    expect(nearDup.leaked).toBe(true);
    expect(nearDup.kind).toBe('isomorphic-question');

    // 2) 题干自泄答案字母
    const selfLeak = auditExitTicketItemLeak({
      question: '下面哪条 SQL 会导致索引失效？（提示：正确答案是 B）',
      avoidQuestions: avoid,
    });
    expect(selfLeak.leaked).toBe(true);
    expect(selfLeak.kind).toBe('stem-self-leak');

    // 3) 真正换新表与新情境 → 放行
    const novel = auditExitTicketItemLeak({
      question: '表 payments 建有联合索引 (merchant_id, pay_time)，查询 WHERE merchant_id = 88 AND DATE(pay_time) = "2026-05-01" 时，按三步排查口径哪一步会卡住？',
      avoidQuestions: avoid,
    });
    expect(novel.leaked).toBe(false);
  });
});
