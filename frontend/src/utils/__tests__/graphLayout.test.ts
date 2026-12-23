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
import { fitLayeredView, layeredGraphPositions, type LayeredLayoutEdge } from '../graphLayout';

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

  it('同一层节点过多、压缩后行距/列距低于标签尺寸 → 回退力导向', () => {
    // 8 个根概念 + 1 个共同后继：单路径里大量概念没有前置边时的典型形状。
    // 自然高 7×150=1050，被 424px 可用高压缩后行距只剩 ~60px、列距 ~105px，
    // 12 字标签（约 144px）必然互相压住；此时分层图不可读，应交给力导向。
    const roots = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
    const edges = roots.map((id) => prereq(id, 'Z'));
    expect(layeredGraphPositions([...roots.map(node), node('Z')], edges, BOX)).toBeNull();
  });
});

describe('fitLayeredView（取景盒等比收缩）', () => {
  const BASE = { left: 96, top: 40, right: 112, bottom: 140 };
  /* avail 是「扣掉基础留白后的可用区」，所以取景盒 = avail - 额外加上的居中留白 */
  const viewOf = (insets: typeof BASE, avail: { width: number; height: number }) => ({
    width: avail.width - (insets.left - BASE.left) - (insets.right - BASE.right),
    height: avail.height - (insets.top - BASE.top) - (insets.bottom - BASE.bottom)
  });

  it('4K 宽画布 + 高度被压缩时仍保持数据宽高比（节点不再拉成椭圆）', () => {
    // 23 节点 / 14 层 × 4 行：自然包围盒 3900 × 528；4K 下可用区 1492 × 290
    const span = { width: 3900, height: 528 };
    const avail = { width: 1492, height: 290 };
    const insets = fitLayeredView(span, avail, BASE);
    const view = viewOf(insets, avail);
    expect(view.width / view.height).toBeCloseTo(span.width / span.height, 5);
    // 等比 contain：装不下时至少有一轴用满可用区，且两轴都不溢出
    expect(view.width).toBeLessThanOrEqual(avail.width + 1e-6);
    expect(view.height).toBeLessThanOrEqual(avail.height + 1e-6);
    expect(Math.max(view.width / avail.width, view.height / avail.height)).toBeCloseTo(1, 5);
  });

  it('自然尺寸装得下时保持 1:1，只居中、不放大', () => {
    const span = { width: 600, height: 352 };
    const avail = { width: 1500, height: 600 };
    const insets = fitLayeredView(span, avail, BASE);
    const view = viewOf(insets, avail);
    expect(view.width).toBeCloseTo(span.width, 5);
    expect(view.height).toBeCloseTo(span.height, 5);
    const extraX = (avail.width - span.width) / 2;
    const extraY = (avail.height - span.height) / 2;
    expect(insets.left).toBeCloseTo(BASE.left + extraX, 5);
    expect(insets.top).toBeCloseTo(BASE.top + extraY, 5);
  });

  it('单列（数据宽度为 0）按 ECharts 的 ±1 扩轴口径算：2 × 高度，仍等比', () => {
    const span = { width: 0, height: 528 };
    const avail = { width: 1492, height: 290 };
    const insets = fitLayeredView(span, avail, BASE);
    const view = viewOf(insets, avail);
    expect(view.width / view.height).toBeCloseTo(2 / 528, 5);
  });

  it('单行（数据高度为 0）同理，不产生垂直方向的无穷缩放', () => {
    const span = { width: 1200, height: 0 };
    const avail = { width: 1492, height: 290 };
    const insets = fitLayeredView(span, avail, BASE);
    const view = viewOf(insets, avail);
    expect(view.width / view.height).toBeCloseTo(1200 / 2, 5);
  });

  it('可用区为 0 时不产生 NaN', () => {
    const insets = fitLayeredView({ width: 600, height: 300 }, { width: 0, height: 0 }, BASE);
    for (const v of Object.values(insets)) expect(Number.isFinite(v)).toBe(true);
  });

  it('稀疏图传 maxScale：3 节点 300×176 取景盒放大到 2.4 倍并保持居中', () => {
    const span = { width: 300, height: 176 };
    const avail = { width: 1634, height: 1387 };
    const insets = fitLayeredView(span, avail, BASE, 2.4);
    const view = viewOf(insets, avail);
    expect(view.width).toBeCloseTo(300 * 2.4, 5);
    expect(view.height).toBeCloseTo(176 * 2.4, 5);
    expect(insets.left - BASE.left).toBeCloseTo(insets.right - BASE.right, 5);
    expect(insets.top - BASE.top).toBeCloseTo(insets.bottom - BASE.bottom, 5);
  });

  it('maxScale 受可用区 contain 限制；不传/传 1 保持 1:1（1440/1920 不退化）', () => {
    const span = { width: 300, height: 176 };
    const tight = { width: 800, height: 300 };
    const tightView = viewOf(fitLayeredView(span, tight, BASE, 4), tight);
    expect(tightView.height).toBeCloseTo(300, 5);
    expect(tightView.width / tightView.height).toBeCloseTo(300 / 176, 5);
    const wide = { width: 1634, height: 1387 };
    expect(viewOf(fitLayeredView(span, wide, BASE), wide).width).toBeCloseTo(300, 5);
    expect(viewOf(fitLayeredView(span, wide, BASE, 1), wide).width).toBeCloseTo(300, 5);
  });
});
