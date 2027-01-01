/**
 * 互动板 / 视觉画布设计一致性护栏（2027-01-02）：
 * 新功能不得再自带一套 Tailwind 调色板；颜色、字号、圆角、间距必须走平台 token，
 * 否则同一课堂里会出现「平台一套、互动板另一套」的非标观感。
 */
import { describe, expect, it } from 'vitest';
import InteractiveBoardSource from '../interactive-board/InteractiveBoardCanvas.vue?raw';
import CriteriaMatrixSource from '../interactive-board/CriteriaMatrixBoard.vue?raw';
import TextAnatomySource from '../interactive-board/TextAnatomyBoard.vue?raw';
import VisualCanvasSandboxSource from '../VisualCanvasSandbox.vue?raw';

describe('互动板设计一致性（平台 token）', () => {
  it('InteractiveBoardCanvas 用平台 token 映射，不再保留独立浅/深两套色值', () => {
    expect(InteractiveBoardSource).toContain('--wf-accent: var(--blue)');
    expect(InteractiveBoardSource).toContain('--wf-border: var(--line)');
    expect(InteractiveBoardSource).toContain('--wf-ink: var(--ink)');
    expect(InteractiveBoardSource).not.toContain('--wf-accent: #2563eb');
    expect(InteractiveBoardSource).not.toContain('--wf-accent: #60a5fa');
    expect(InteractiveBoardSource).not.toContain('.wfi-root--dark {');
  });

  it('CriteriaMatrix / TextAnatomy 不再写死 Tailwind 红与旧色值', () => {
    expect(CriteriaMatrixSource).not.toContain('#dc2626');
    expect(CriteriaMatrixSource).toContain('var(--red)');
    expect(TextAnatomySource).not.toContain('#dc2626');
    expect(TextAnatomySource).toContain('var(--mk-fs-body)');
  });

  it('画布外壳标题/徽章/放大按钮用平台 token 与圆角阶梯', () => {
    expect(VisualCanvasSandboxSource).toContain('background: var(--surface)');
    expect(VisualCanvasSandboxSource).toContain('color: var(--blue-deep)');
    expect(VisualCanvasSandboxSource).toContain('border-radius: var(--wf-radius-sm)');
    expect(VisualCanvasSandboxSource).not.toContain('#2563eb');
    expect(VisualCanvasSandboxSource).not.toContain('#60a5fa');
  });
});