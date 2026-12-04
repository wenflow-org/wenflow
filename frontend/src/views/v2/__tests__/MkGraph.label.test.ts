/**
 * 知识图谱节点标签护栏（2026-10-08 用户侧视觉检查）
 *
 * 病根：标签字号是 narrow ? 10 : 11，低于仓库 12px 的文本下限，节点名难以辨认；
 * 画布内文字由 ECharts 绘制、不是 DOM 文本，mobile:spec 的 fonts 门禁永远看不到它，
 * 所以这条一直没人管。字号提到 12 后，每行字数与行高必须同步调整，
 * 否则单字变宽会把画布挤得更糊（每行少一个字，两行后的整体标签宽度基本不变）。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(resolve(here, '../../../components/mk/MkGraph.vue'), 'utf8');

function numberAfter(prop: string): number[] {
  const found: number[] = [];
  const re = new RegExp(`${prop}\\s*:\\s*([^,\\n]+)`, 'g');
  let m = re.exec(source);
  while (m) {
    for (const n of m[1].matchAll(/\d+/g)) found.push(Number(n[0]));
    m = re.exec(source);
  }
  return found;
}

describe('知识图谱：节点标签可辨认性', () => {
  it('标签字号不低于 12px（原先 10/11 低于文本下限）', () => {
    const sizes = numberAfter('fontSize');
    expect(sizes.length, '源码里读不到 fontSize').toBeGreaterThan(0);
    for (const s of sizes) {
      expect(s, `字号 ${s} < 12：节点名辨认困难`).toBeGreaterThanOrEqual(12);
    }
  });

  it('行高不小于字号（12px 字挤在 12px 行高里会互相压）', () => {
    const lineHeights = numberAfter('lineHeight');
    expect(lineHeights.length).toBeGreaterThan(0);
    const minFont = Math.min(...numberAfter('fontSize'));
    for (const lh of lineHeights) {
      expect(lh, `行高 ${lh} < 字号 ${minFont}`).toBeGreaterThanOrEqual(minFont);
    }
  });

  it('每行字数与字号配套（窄屏收窄；小图一行读完；分层/力导向维持原档）', () => {
    /* 2026-12-05：小图（≤8 节点）单独一档 14 字——放大到 2.4 档后横向空间足够，
       「事实信息与情绪信号」这类 9 字名不再被拆成「事实信息与情/绪信号」。 */
    expect(source, '小图行宽档丢了').toContain('nodes.length <= 8 ? 14');
    const narrowMatch = /const perLine = narrow \? (\d+) :/.exec(source);
    expect(narrowMatch, '读不到 perLine 的窄屏档').toBeTruthy();
    expect(Number(narrowMatch![1]), '窄屏每行字数没收窄，12px 字会互相压').toBeLessThanOrEqual(6);
    /* 分层 / 力导向两档仍嵌在小图档内侧：(nodes.length <= 8 ? 14 : (layered ? 12 : 10)) */
    const layeredMatch = /layered \? (\d+) : (\d+)\)/.exec(source);
    expect(layeredMatch, '读不到分层/力导向档').toBeTruthy();
    const layeredWide = Number(layeredMatch![1]);
    expect(layeredWide, '分层布局仍被切在 10 字，12 字概念名会掉孤字').toBeGreaterThanOrEqual(10);
    expect(layeredWide, '单行过长会顶到下一列节点').toBeLessThanOrEqual(12);
    expect(Number(layeredMatch![2]), '力导向单行过长会压邻居').toBeLessThanOrEqual(10);
  });

  it('窄画布标签行数放宽到四行、桌面仍两行（2026-12-03 多分辨率走查 P2-9）', () => {
    /* 6 字 × 2 行只装得下 12 字，18–20 字概念名的区分词（常在句尾）被省略号吃掉。
       只往上长、不加宽：横向占位不变，相邻层标签不会因变宽互相压住。 */
    expect(source, '窄屏行数档丢了').toContain('const labelLines = narrow ? 4 : 2');
    expect(source, 'formatter 没把行数传给折行函数').toContain(
      "wrapGraphLabel(params?.name ?? '', perLine, labelLines)"
    );
  });

  it('标签按缩放分级：小图常显，大图全览只画点线，放大后才出字', () => {
    /* 2026-11-29 用户走查：199 个概念全览时全部标签同时画出会叠成一团灰字，
       标准做法是设缩放阈值——低倍只画点/线，放大到可读比例再批量显示。 */
    expect(source, '大图节点数阈值丢了').toContain('const LARGE_GRAPH_NODES = 60');
    expect(source, '大图出标签的缩放档丢了').toContain('const LARGE_GRAPH_LABEL_ZOOM = 1.35');
    expect(source, '大图低倍应整屏收标').toContain(
      'return zoom >= labelZoomThreshold(lastGraphNodeCount, isNarrow.value)'
    );
    expect(source, '窄屏密集档要在全览收标、放大到 1.2 再出字').toContain(
      'if (narrow && isDenseLabelGraph(nodeCount, true)) return 1.2'
    );
    expect(source, '首帧标签开关未走分级判据').toContain('show: labelsOnAt(initialZoom)');
    expect(source, 'roam 档只重建 option（局部改 series 会画丢节点符号）').toContain(
      '整张 option 重建而不是局部改 series'
    );
    expect(source, '禁止再对 graph 系列做局部 label.setOption').not.toContain(
      'chart.setOption({ series: [{ label'
    );
    expect(source, '小图仍要常显').toContain('const keepAllLabels = nodes.length <= 20 && !narrow');
    expect(source, '小图必须关掉 hideOverlap').toContain('labelLayout: { hideOverlap: !keepAllLabels }');
    expect(source, '不再按 labelWorthy 决定常显').not.toContain('show: labelWorthy.has(node.id)');
  });

  it('选中聚焦只留当前节点 + 直接关联节点的标签（无关节点置灰且不出字）', () => {
    expect(source, '未计算选中邻域').toContain('const selectedNeighbors = selectedId');
    expect(source, '选中态标签未收窄到邻域').toContain(
      '...(selectedNeighbors ? { show: selectedNeighbors.has(node.id) } : {})'
    );
    expect(source, '直接关联节点不应被置灰').toContain(
      'const dimmedBySelect = !!selectedId && !relatedToSelected'
    );
  });

  it('角落 +/− 缩放以画布中心为原点（否则整图飞向左上角、只剩边线）', () => {
    expect(source).toContain('originX: chart.getWidth() / 2');
    expect(source).toContain('originY: chart.getHeight() / 2');
  });
});
