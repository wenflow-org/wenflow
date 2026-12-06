import { decideBoardIntent } from '../board-intent';

describe('board-intent · 结构化字段优先于散文正则', () => {
  it('传入 explicitBoardAction=keep/none 时不被正文 SCENE_WORDS/VARIANT_WORDS 误触发换板', () => {
    const intent = decideBoardIntent({
      kind: 'split-compare',
      taskType: 'execute',
      lastTeacherText: '我们假设把水银换成酒精再试一次',
      studentText: '放到水银里会怎样',
      explicitBoardAction: 'keep',
      explicitAskAbout: 'condition',
    });

    expect(intent.exampleChange).toBe('none');
    expect(intent.changeSignal).toBe('none');
    expect(intent.askAbout).toBe('condition');
    expect(intent.hypothetical).toBeUndefined();
  });

  it('传入 explicitBoardAction=replace/update 时直接生效而不依赖散文关键词', () => {
    const replaced = decideBoardIntent({
      kind: 'concept-map',
      taskType: 'acquire',
      lastTeacherText: '继续看这段材料',
      explicitBoardAction: 'replace',
      explicitAskAbout: 'mapping',
    });
    expect(replaced.exampleChange).toBe('scene');
    expect(replaced.changeSignal).toBe('scene');
    expect(replaced.askAbout).toBe('mapping');

    const updated = decideBoardIntent({
      kind: 'state-strip',
      taskType: 'diagnose',
      lastTeacherText: '继续看这段材料',
      explicitBoardAction: 'update',
    });
    expect(updated.exampleChange).toBe('variant');
    expect(updated.changeSignal).toBe('variant-words');
  });

  it('未传结构化字段时保持既有散文正则兜底行为', () => {
    const intent = decideBoardIntent({
      kind: 'split-compare',
      taskType: 'diagnose',
      lastTeacherText: '我们换成另一种情形再试一次',
    });
    expect(intent.exampleChange).toBe('variant');
    expect(intent.changeSignal).toBe('variant-words');
    expect(intent.askAbout).toBe('fork');
  });
});
