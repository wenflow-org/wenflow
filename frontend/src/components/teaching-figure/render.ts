/**
 * 教学图确定性渲染器（前端）：结构化规格 → 自包含 SVG 字符串。
 *
 * 来源：离线验证稿 `.zcode/skills/learn-visual-aids/scripts/render.mjs`（89 张图跑过几何/内容双重检查）。
 * 2026-10-19 增加**视觉语言层**（`style.ts`）：调色板 / 字阶 / 线宽 / 焦点强调 / 新图元（bins·balance·ladder）。
 *
 * 三条不变量：
 *   ① 同一份 spec 永远画出同一张图（无随机、无联网、无时间）；
 *   ② 模型给的值只进**文本**与**白名单属性**（颜色只认 hex、虚线只认数字），<style> 用 `.tfx` 作用域；
 *   ③ 版式判据（宽高、避让）与主题无关——换主题只改观感，不改几何。
 *
 * 2026-12-16：按职责拆到 `./render/*`（shared / 各图型模块）；本文件保留原路径的全部对外导出，
 * 只负责主题上下文设置、图型分派与异常兜底。
 */

import { materialForPalette, resolveTheme } from './style';
import { applyRenderState, captureRenderState } from './render/shared';
import type { RenderOptions, RenderedFigure } from './render/shared';
import { renderBoard, renderGrid } from './render/basic';
import type { BoardSpec, GridSpec } from './render/basic';
import { renderCompare } from './render/compare';
import type { CompareSpec } from './render/compare';
import { renderBipartite, renderQuadrant } from './render/relations';
import type { BipartiteSpec, QuadrantSpec } from './render/relations';
import { renderMatrix } from './render/matrix';
import type { MatrixSpec } from './render/matrix';
import { renderBalance, renderBins, renderLadder } from './render/bins';
import type { BalanceSpec, BinsSpec, LadderSpec } from './render/bins';
import { renderCycle, renderTree, renderVenn } from './render/hierarchy';
import type { CycleSpec, TreeSpec, VennSpec } from './render/hierarchy';
import { renderBullseye, renderRangeBar } from './render/scales';
import type { BullseyeSpec, RangeBarSpec } from './render/scales';
import { renderCartesianPlot } from './render/cartesian';
import type { CartesianSpec } from './render/cartesian';
import { renderSplitCompare, renderStateStrip } from './render/strips';
import type { SplitCompareSpec, StateStripSpec } from './render/strips';
import { renderConceptMap } from './render/concept-map';
import type { ConceptMapSpec } from './render/concept-map';

export type { RenderOptions, RenderedFigure } from './render/shared';

/* ---------------- 分派 ---------------- */

/**
 * 按图型分派。任何异常都返回 null（fail-open：宁可不画，也不要把课堂页面弄坏）。
 * 未知 kind 同样返回 null——白名单在后端已过滤一次，这里是二道防线。
 */
export function renderSpecFigure(
  kind: string,
  spec: Record<string, unknown> | null | undefined,
  options: RenderOptions = {},
): RenderedFigure | null {
  if (!spec || typeof spec !== 'object') return null;
  const previous = captureRenderState();
  const dark = !!options.dark;
  applyRenderState(
    resolveTheme(options.palette, undefined, dark),
    options.material ?? materialForPalette(options.palette),
    dark,
    true,
  );
  try {
    switch (kind) {
      case 'grid':
        return renderGrid(spec as GridSpec);
      case 'matrix':
        return renderMatrix(spec as MatrixSpec, options.targetWidth);
      case 'compare':
        return renderCompare(spec as CompareSpec, options.targetWidth);
      case 'quadrant':
        return renderQuadrant(spec as QuadrantSpec);
      case 'bipartite':
        return renderBipartite(spec as BipartiteSpec);
      case 'board':
        return renderBoard(spec as BoardSpec);
      case 'bins':
        return renderBins(spec as BinsSpec);
      case 'balance':
        return renderBalance(spec as BalanceSpec);
      case 'ladder':
        return renderLadder(spec as LadderSpec);
      case 'cycle':
        return renderCycle(spec as CycleSpec);
      case 'tree':
        return renderTree(spec as TreeSpec);
      case 'venn':
        return renderVenn(spec as VennSpec);
      case 'bullseye':
        return renderBullseye(spec as BullseyeSpec);
      case 'range-bar':
        return renderRangeBar(spec as RangeBarSpec);
      case 'cartesian-plot':
        return renderCartesianPlot(spec as CartesianSpec);
      case 'concept-map':
        return renderConceptMap(spec as ConceptMapSpec);
      case 'split-compare':
        return renderSplitCompare(spec as SplitCompareSpec, options.targetWidth);
      case 'state-strip':
        return renderStateStrip(spec as StateStripSpec, options.targetWidth);
      default:
        return null;
    }
  } catch (err) {
    if (process.env.FIG_DEBUG) console.error('[renderSpecFigure]', err);
    return null;
  } finally {
    applyRenderState(previous.theme, previous.material, previous.dark);
  }
}
