import { emitTeachingTurnProgress } from '../teaching-turn-engine.progress';
import { emitSupplementProgress } from '../teaching-turn-engine.progress';
import { runWithContext } from '../../../gateway/api-gateway/context';

async function withStream(fn: () => void): Promise<unknown[]> {
  const events: unknown[] = [];
  await runWithContext({ streamRequest: { enabled: true, onStream: (event: unknown) => events.push(event) } }, async () => { fn(); });
  return events;
}

describe('emitTeachingTurnProgress：回合后段阶段事件', () => {
  it('guarding / peer / board 只发粗粒度 progress 事件（不带正文或推理）', async () => {
    for (const stage of ['guarding', 'peer', 'board'] as const) {
      const events = await withStream(() => emitTeachingTurnProgress(stage));
      expect(events).toEqual([{ type: 'progress', stage, topic: '' }]);
    }
  });

  it('非流式/无请求上下文静默不抛；补充材料阶段仍走既有事件形状', async () => {
    expect(() => emitTeachingTurnProgress('board')).not.toThrow();
    const events = await withStream(() => emitSupplementProgress('searching', '光合作用'));
    expect(events).toEqual([{ type: 'progress', stage: 'searching', topic: '光合作用' }]);
    // 进度渲染失败永不影响回合
    await runWithContext({ streamRequest: { enabled: true, onStream: () => { throw new Error('closed'); } } }, async () => {
      expect(() => emitTeachingTurnProgress('peer')).not.toThrow();
    });
  });
});