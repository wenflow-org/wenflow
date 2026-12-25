import { describe, expect, it } from 'vitest';
import { teachingTurnStageHintOf } from '../teachingTurnStageHint';

describe('teachingTurnStageHintOf（回合后段进度事件 → 单行状态文案）', () => {
  it('guarding / peer / board 各自映射为不泄露推理与正文的一句话', () => {
    expect(teachingTurnStageHintOf('guarding')).toBe('正在梳理并校验老师这句回复…');
    expect(teachingTurnStageHintOf('peer')).toBe('同学正在想怎么接这句话…');
    expect(teachingTurnStageHintOf('board')).toBe('正在把本节重点画到板书上…');
    for (const stage of ['guarding', 'peer', 'board']) {
      const hint = teachingTurnStageHintOf(stage)!;
      expect(hint.endsWith('…')).toBe(true);
      expect(hint).not.toContain('{');
    }
  });

  it('补充材料阶段与未知 stage 不接管回合后段提示（返回 null，沿用既有 sourcing 文案）', () => {
    expect(teachingTurnStageHintOf('searching')).toBeNull();
    expect(teachingTurnStageHintOf('fusing')).toBeNull();
    expect(teachingTurnStageHintOf('reading-link')).toBeNull();
    expect(teachingTurnStageHintOf('')).toBeNull();
    expect(teachingTurnStageHintOf(undefined)).toBeNull();
  });
});