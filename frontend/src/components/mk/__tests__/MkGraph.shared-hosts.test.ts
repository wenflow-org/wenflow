/**
 * 知识图谱组件是 C 端与 B 端共用的（2026-12-05 走查，用户点名「要联合 b 端看一下」）。
 *
 * 宿主只有两个：
 *   - C 端：views/v2/V2KnowledgeMap.vue（知识图谱页）
 *   - B 端：views/admin-redesign/LearnerDetail.vue（学习者详情 · 图谱页签）
 *
 * 2026-12-05 那批可读性修复（小图放大到 2.4 档、小图行宽 14 字、概念芯片允许折行两行）
 * 全部落在组件内部，所以两端同时生效——这正是本套护栏要钉住的性质：
 * 读数口径只能有一处。若哪天有人为了「只改 C 端」而在宿主里写 override，
 * 两端读数就会分叉（同一位学习者在 C 端看到 14 字一行、B 端看到 10 字一行）。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(resolve(here, rel), 'utf8');

const GRAPH = read('../MkGraph.vue');
const EXPLORER = read('../MkGraphExplorer.vue');
const C_HOST = read('../../../views/v2/V2KnowledgeMap.vue');
const B_HOST = read('../../../views/admin-redesign/LearnerDetail.vue');

/** 剥掉注释：宿主注释里会复述组件内部值（如「与 MkGraph 的 perLine 一致」），
    不剥会把说明文字当成真在写 override。 */
const bare = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/<!--[\s\S]*?-->/g, '');

describe('图谱组件：C/B 两端共用一套读数口径', () => {
  it('小图档位（zoom 2.4 / 行宽 14 字）只定义在组件里，宿主不得重定义', () => {
    expect(GRAPH, '小图放大档丢了').toContain('lastGraphNodeCount <= 8 ? 2.4 : 1.5');
    expect(GRAPH, '小图行宽档丢了').toContain('nodes.length <= 8 ? 14');

    for (const [name, host] of [['C 端', C_HOST], ['B 端', B_HOST]] as const) {
      const src = bare(host);
      expect(src, `${name}自己写了小图缩放倍率：两端读数会分叉`).not.toMatch(/2\.4/);
      expect(src, `${name}自己写了标签行宽：两端折行结果会分叉`).not.toMatch(/perLine/);
    }
  });

  it('概念芯片（建议先看）允许两行，且宿主不得回退成截断', () => {
    expect(EXPLORER).toContain('-webkit-line-clamp: 2');
    expect(EXPLORER, '完整名字要进 title（两行之外还有兜底出口）').toContain(':title="n.label"');
    for (const [name, host] of [['C 端', C_HOST], ['B 端', B_HOST]] as const) {
      expect(bare(host), `${name}覆写了建议芯片的截断口径`).not.toContain('mk-ge__suggest-chip');
    }
  });

  /**
   * 两端宿主都只允许改「盒子高度链」和「控件热区」。决定读数的节点
   * （缩放倍率、标签行宽、节点/连线配色、芯片截断）必须留在组件里——
   * 一旦某个宿主开始覆写它们，C 端与 B 端看到的同一张图就会不一样。
   */
  it('两端宿主的 :deep 都不碰读数口径', () => {
    const READOUT = [
      '.mk-ge__suggest-chip',
      '.mk-ge__suggest',
      '.mk-ge__summary',
      '.mk-ge__legend',
      '.mk-graph__',
    ];
    for (const [name, host] of [['C 端', C_HOST], ['B 端', B_HOST]] as const) {
      const deeps = [...bare(host).matchAll(/:deep\((\.mk-[^)]+)\)/g)].map((m) => m[1]);
      expect(deeps.length, `${name}一处图谱 override 都没有，说明宿主接线变了`).toBeGreaterThan(0);
      for (const sel of deeps) {
        for (const bad of READOUT) {
          expect(sel, `${name}覆写了 ${sel}：这是组件读数口径，两端会分叉`).not.toContain(bad);
        }
      }
    }
  });
});
