/**
 * 2026-12-21 R10 高优 · 原始会话数据弹层「背景透明」回归。
 *
 * 复现：真实 admin 浏览器点「原始数据」后**紧贴点击**截图，`.mk-modal__panel` 的
 * `mk-modal-in` 入场动画把 opacity 从 0 淡入 200ms；这一帧里面板半透明，底页的
 * 「学习者 a123 / 完整对话 · N 条」直接透出来（r10-raw-immediate.png）。
 * 面板的 background 本身是对的（light #fff / dark #161b22）——透明来自入场 opacity，
 * 所以这里钉住：遮罩与面板都不许再用 opacity 淡入；面板底色仍须是不透明的 --mk-surface。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const cssOnly = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '');
const src = (rel: string) => cssOnly(readFileSync(resolve(process.cwd(), rel), 'utf8'));

/** 从 `start` 起按花括号配对截出整块（含嵌套块） */
function blockFrom(css: string, start: number): string {
  const open = css.indexOf('{', start);
  if (open < 0) return '';
  let depth = 0;
  for (let i = open; i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(start, i + 1);
    }
  }
  return '';
}

describe('R10 原始数据弹层 · 首帧不透明（不再 opacity 淡入）', () => {
  const css = src('src/styles/mk-primitives/part-04.css');
  const modalAt = css.indexOf('.mk-modal {');
  const panelAt = css.indexOf('.mk-modal__panel {');
  const keyframesAt = css.indexOf('@keyframes mk-modal-in');

  it('遮罩 .mk-modal 首帧即铺满 --wf-overlay，不做 opacity 淡入', () => {
    const modal = blockFrom(css, modalAt);
    expect(modal).toContain('background: var(--wf-overlay);');
    expect(modal).not.toMatch(/animation\s*:\s*mk-fade-in/);
  });

  it('面板 .mk-modal__panel 底色为不透明 --mk-surface，且入场动画不含 opacity', () => {
    const panel = blockFrom(css, panelAt);
    expect(panel).toContain('background: var(--mk-surface, #fff);');
    const keyframes = blockFrom(css, keyframesAt);
    expect(keyframes).toContain('transform: translateY(10px) scale(0.98);');
    expect(keyframes).not.toContain('opacity');
    expect(keyframes).not.toMatch(/to\s*\{[^}]*opacity/);
  });
});
