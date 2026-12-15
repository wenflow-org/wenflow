/**
 * 学生可见图面答案泄漏闸单测（不触网）。
 *
 * 锁定三件事：
 * 1) 只认结构化答案键（正确选项/expectedKeywords），不误伤普通标签；
 * 2) 未揭晓时答案叶子变 ?、结论字段撤掉，揭晓后放行；
 * 3) 白板与随堂图两条链走同一套遮蔽。
 */
import {
  collectAnswerFragments,
  findAnswerLeaks,
  protectBoardAgainstAnswers,
  protectFigureAgainstAnswers,
} from '../board-answer-leak';

const SOURCE = {
  options: [
    { id: 'a', text: '这一句是前提，用来支撑结论' },
    { id: 'b', text: '这一句是结论' },
  ],
  correctOptionIds: ['a'],
  expectedKeywords: ['前提'],
};

type TreeSpec = {
  title?: string;
  nodes: Array<{ label?: string; sub?: string }>;
  takeaway?: string;
  note?: string;
};

describe('collectAnswerFragments', () => {
  it('只收正确选项文本与 expectedKeywords，不收错误选项', () => {
    const fragments = collectAnswerFragments(SOURCE);
    expect(fragments).toContain('这一句是前提用来支撑结论');
    expect(fragments).toContain('前提');
    expect(fragments).not.toContain('这一句是结论');
  });

  it('没有答案键 → 空数组', () => {
    expect(collectAnswerFragments(null)).toEqual([]);
    expect(collectAnswerFragments({ options: [{ id: 'a', text: '前提' }] })).toEqual([]);
  });
});

describe('findAnswerLeaks', () => {
  it('短答案只认整叶相等，长答案可包含', () => {
    const leaks = findAnswerLeaks({
      rows: [
        { label: 'A①②', sub: '前提' },
        { label: '这一句是前提，用来支撑结论', sub: 'x' },
        { label: '前提条件', sub: 'y' },
      ],
    }, ['前提', '这一句是前提用来支撑结论']);
    expect(leaks.map((leak) => leak.path)).toEqual([
      'rows[0].sub',
      'rows[1].label',
    ]);
  });

  it('普通标签不误伤', () => {
    expect(findAnswerLeaks({ label: '前提条件', note: '前提' }, ['前提']))
      .toEqual([{ path: 'note', text: '前提', fragment: '前提', kind: 'answer-key' }]);
  });
});

describe('protectBoardAgainstAnswers', () => {
  const board = {
    taskId: 't1',
    revision: 1,
    figure: {
      kind: 'tree',
      stage: 'awaiting',
      conceal: 'takeaway',
      fullSpec: {
        title: '论证结构',
        nodes: [{ label: 'A①②', sub: '前提' }, { label: 'A③', sub: '结论' }],
        takeaway: 'A③ 是结论',
      },
      maskedSpec: {
        title: '论证结构',
        nodes: [{ label: 'A①②', sub: '前提' }, { label: 'A③', sub: '结论' }],
        takeaway: 'A③ 是结论',
      },
      hiddenTakeaway: 'A③ 是结论',
      slots: 0,
      focusId: null,
    },
  };

  it('未揭晓：答案叶子挖空、结论字段撤掉，fullSpec 不动', () => {
    const guarded = protectBoardAgainstAnswers(board, SOURCE, { beforeReveal: true });
    expect(guarded.masked.map((leak) => leak.path)).toEqual(['nodes[0].sub']);
    const spec = guarded.board.figure!.maskedSpec as unknown as TreeSpec;
    expect(spec.nodes[0].sub).toBe('?');
    expect(spec.nodes[1].sub).toBe('结论');
    expect(spec.takeaway).toBeUndefined();
    expect(guarded.board.figure!.hiddenTakeaway).toBeNull();
    // 教师侧完整板不被破坏
    expect((board.figure.fullSpec as unknown as TreeSpec).nodes[0].sub).toBe('前提');
  });

  it('揭晓后原样放行', () => {
    const guarded = protectBoardAgainstAnswers(board, SOURCE, { beforeReveal: false });
    expect(guarded.masked).toEqual([]);
    expect((guarded.board.figure!.maskedSpec as unknown as TreeSpec).nodes[0].sub).toBe('前提');
    expect((guarded.board.figure!.maskedSpec as unknown as TreeSpec).takeaway).toBe('A③ 是结论');
  });
});

describe('protectFigureAgainstAnswers', () => {
  it('随堂图与白板同一口径：答案叶子变 ?', () => {
    const figure = {
      kind: 'tree',
      spec: {
        nodes: [{ label: 'A①②', sub: '前提' }],
        note: 'A③ 是结论',
      },
    };
    const guarded = protectFigureAgainstAnswers(figure, SOURCE, { beforeReveal: true });
    expect(guarded.masked.map((leak) => leak.path)).toEqual(['nodes[0].sub']);
    expect((guarded.figure.spec as unknown as TreeSpec).nodes[0].sub).toBe('?');
    expect((guarded.figure.spec as unknown as TreeSpec).note).toBeUndefined();
    // 入参不被改写
    expect((figure.spec as unknown as TreeSpec).nodes[0].sub).toBe('前提');
  });
});
