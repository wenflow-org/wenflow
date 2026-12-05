// @vitest-environment node
/**
 * 知识图谱 LR 分层布局（utils/graphLayout）单测。
 *
 * 锁三件事：
 *  ① 前置边把节点从左往右排（source 在左、target 在右）；
 *  ② 节点按固定层距/行距排版（少节点不铺满画布、多节点由调用方统一缩放）；
 *  ③ 没有前置关系（空图 / 只有「属于」/ 成环）时不会死循环，无法分层时返回 null。
 */
import { describe, expect, it } from 'vitest';
import { layeredGraphPositions, type LayeredLayoutEdge } from '../graphLayout';

const node = (id: string) => ({ id });
const prereq = (from: string, to: string): LayeredLayoutEdge => ({
  fromConceptId: from,
  toConceptId: to,
  relation: 'prerequisite',
});
const partOf = (from: string, to: string): LayeredLayoutEdge => ({
  fromConceptId: from,
  toConceptId: to,
  relation: 'part_of',
});
const BOX = { width: 900, height: 520 };

function xOf(map: Map<string, { x: number; y: number }>, id: string): number {
  const p = map.get(id);
  if (!p) throw new Error(`missing ${id}`);
  return p.x;
}

describe('layeredGraphPositions', () => {
  it('链式前置逐层向右：A → B → C 的 x 严格递增', () => {
    const pos = layeredGraphPositions(
      [node('A'), node('B'), node('C')],
      [prereq('A', 'B'), prereq('B', 'C')],
      BOX
    )!;
    expect(pos).not.toBeNull();
    expect(xOf(pos, 'A')).toBeLessThan(xOf(pos, 'B'));
    expect(xOf(pos, 'B')).toBeLessThan(xOf(pos, 'C'));
  });

  it('分支前置共用后继：两个前置节点同列、后继在右列', () => {
    const pos = layeredGraphPositions(
      [node('A'), node('B'), node('C')],
      [prereq('A', 'C'), prereq('B', 'C')],
      BOX
    )!;
    expect(xOf(pos, 'A')).toBeCloseTo(xOf(pos, 'B'), 5);
    expect(xOf(pos, 'C')).toBeGreaterThan(xOf(pos, 'A'));
    expect(pos.get('A')!.y).not.toBeCloseTo(pos.get('B')!.y, 5);
  });

  it('节点按固定层距/行距排版：4 层 3 行 = 780×300，不随画布放大', () => {
    const nodes = ['A', 'B', 'C', 'D', 'E', 'F'].map(node);
    const edges = [prereq('A', 'D'), prereq('B', 'D'), prereq('C', 'D'), prereq('D', 'E'), prereq('E', 'F')];
    const pos = layeredGraphPositions(nodes, edges, BOX)!;
    // 4 层：A/B/C → D → E → F，层距固定 260，整体以图心为原点
    expect(xOf(pos, 'B') - xOf(pos, 'A')).toBeCloseTo(0, 5);
    expect(xOf(pos, 'D') - xOf(pos, 'A')).toBeCloseTo(260, 5);
    expect(xOf(pos, 'F') - xOf(pos, 'A')).toBeCloseTo(780, 5);
    const ys = ['A', 'B', 'C'].map((id) => pos.get(id)!.y).sort((a, b) => a - b);
    expect(ys[1] - ys[0]).toBeCloseTo(150, 5);
    expect(ys[2] - ys[1]).toBeCloseTo(150, 5);
  });

  it('层距/行距可由调用方覆盖（大图收紧、少节点放宽）', () => {
    const pos = layeredGraphPositions(
      [node('A'), node('B'), node('C')],
      [prereq('A', 'B'), prereq('B', 'C')],
      BOX,
      { layerGap: 220, rowGap: 120 }
    )!;
    expect(xOf(pos, 'B') - xOf(pos, 'A')).toBeCloseTo(220, 5);
    expect(xOf(pos, 'C') - xOf(pos, 'B')).toBeCloseTo(220, 5);
  });

  it('成环不卡死：所有节点都有坐标', () => {
    const pos = layeredGraphPositions(
      [node('A'), node('B'), node('C')],
      [prereq('A', 'B'), prereq('B', 'A'), prereq('B', 'C')],
      BOX
    )!;
    expect(pos.size).toBe(3);
    expect(xOf(pos, 'C')).toBeGreaterThanOrEqual(xOf(pos, 'B'));
  });

  it('没有前置关系 / 只有属于 / 单节点 → null（回退力导向）', () => {
    expect(layeredGraphPositions([node('A'), node('B')], [], BOX)).toBeNull();
    expect(layeredGraphPositions([node('A'), node('B')], [partOf('B', 'A')], BOX)).toBeNull();
    expect(layeredGraphPositions([node('A')], [prereq('A', 'A')], BOX)).toBeNull();
  });

  it('画布过窄（留白吃掉可用区）时返回 null，不产生拥挤的分层', () => {
    expect(layeredGraphPositions([node('A'), node('B')], [prereq('A', 'B')], { width: 100, height: 100 })).toBeNull();
    // 课堂浮窗/手机单栏：320~400px 宽，扣掉右侧标签留白后不足 280 → 回退力导向
    expect(layeredGraphPositions([node('A'), node('B')], [prereq('A', 'B')], { width: 400, height: 400 })).toBeNull();
  });
});
