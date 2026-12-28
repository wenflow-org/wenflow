import { buildCheckpointLearnerVisibleMessage } from '../coordinators/simulation.checkpoint-helpers';

describe('buildCheckpointLearnerVisibleMessage（R-03 动态选项 id 转义回归）', () => {
  it('选项 id 含正则元字符 A(1) 时不抛异常，并能正确识别提及', () => {
    const checkpoint = {
      id: 'cp-1',
      options: [{ id: 'A(1)', text: '条件事件' }],
    } as never;
    const msg = buildCheckpointLearnerVisibleMessage(
      checkpoint,
      { selectedOptionIds: ['A(1)'] },
      '我选 A(1)',
    );
    expect(msg).toBe('我选 A(1)');
  });

  it('选项 id 含竖线 A|B 时按字面量匹配，不把仅含 A 的回复误判为已提及', () => {
    const checkpoint = {
      id: 'cp-2',
      options: [{ id: 'A|B', text: '联合事件' }],
    } as never;
    const msg = buildCheckpointLearnerVisibleMessage(
      checkpoint,
      { selectedOptionIds: ['A|B'] },
      '我觉得选 A',
    );
    expect(msg).toBe('我的答案：A|B. 联合事件');
  });
});
