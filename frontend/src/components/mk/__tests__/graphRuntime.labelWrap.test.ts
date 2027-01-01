import { describe, it, expect } from 'vitest';
import { layeredLabelWrap, resolveGraphLabelWrap } from '../graphRuntime';
import { wrapGraphLabel } from '@/utils/graphLabel';

/* 2027-01-01 UX 复核 HOME-06：1440/2560 分层小图（≤8 节点）标签截断与顶边裁切回归锁。
 *  - 原预留 32px 时 162px 列距只放 8 字，18 字概念名 2 行（16 字）被截成「…」；
 *  - 改为预留 24px 后 9 字/行，18 字长标签两行完整显示；小图仍保留 3 行上限兜底。 */
describe('graphRuntime.layeredLabelWrap（HOME-06 二次优化）', () => {
  it('小图 162px 列距放宽到 9 字/行，18 字概念名两行完整显示不截断', () => {
    const { perLine, lines } = layeredLabelWrap(162, 14, 14);
    expect(perLine).toBe(9);
    expect(lines).toBe(3);
    const long = wrapGraphLabel('前提与结论的支撑关系及隐含前提补齐', perLine, lines);
    expect(long).not.toContain('…');
    expect(long.split('\n').join('')).toBe('前提与结论的支撑关系及隐含前提补齐');
    expect(wrapGraphLabel('推理形式有效性与前提真实性的双重条件', perLine, lines)).not.toContain('…');
  });
  it('密集分层图（basePerLine 12）在 162px 列距仍限 2 行，不额外长高', () => {
    expect(layeredLabelWrap(162, 14, 12)).toEqual({ perLine: 9, lines: 2 });
  });
  it('极窄列距仍回退 2 行 / 最少 5 字，避免和下一行节点顶在一起', () => {
    expect(layeredLabelWrap(90, 14, 14)).toEqual({ perLine: 5, lines: 2 });
    expect(layeredLabelWrap(120, 14, 12)).toEqual({ perLine: 6, lines: 3 });
  });
  it('窄屏与力导向不走 layeredLabelWrap（口径不变）', () => {
    expect(resolveGraphLabelWrap({ layered: true, narrow: true, pitch: 162, fontSize: 12, basePerLine: 6 })).toEqual({ perLine: 6, lines: 4 });
    expect(resolveGraphLabelWrap({ layered: false, narrow: false, pitch: 0, fontSize: 14, basePerLine: 10 })).toEqual({ perLine: 10, lines: 2 });
  });
});