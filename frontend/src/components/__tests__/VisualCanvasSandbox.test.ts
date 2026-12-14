import { afterEach, describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import TeachingFigure from '../TeachingFigure.vue';
import VisualCanvasSandbox from '../VisualCanvasSandbox.vue';

describe('TeachingFigure visual-canvas sandbox', () => {
  it('renders VisualCanvasSandbox iframe with strict sandbox and CSP for visual-canvas kind', () => {
    const wrapper = mount(TeachingFigure, {
      props: {
        figure: {
          engine: 'visual-canvas',
          kind: 'visual-canvas' as never,
          caption: null,
          spec: {
            title: '《差序格局》水波纹同心圆',
            visualSummary: '以己为中心的同心圆波纹',
            interactive: true,
            mode: 'replace',
            html: '<div class="demo"><svg viewBox="0 0 600 260"><circle cx="300" cy="130" r="80" /></svg></div>',
          },
        },
      },
    });

    const iframe = wrapper.find('iframe.wf-sandbox__frame');
    expect(iframe.exists()).toBe(true);
    expect(iframe.attributes('sandbox')).toBe('allow-scripts');
    const srcdoc = iframe.attributes('srcdoc') || '';
    expect(srcdoc).toContain("default-src 'none'");
    expect(srcdoc).toContain('viewBox="0 0 600 260"');
    // 2026-12-11 课后总结走查：模型固定三列网格在 280px 画布里逐字竖排。
    // 沙箱在窄屏把被挤扁的多列网格折成「首列独占 + 后两列左右」。
    expect(srcdoc).toContain('normalizeNarrowGrids');
    expect(srcdoc).toContain("data-wf-narrow");
    expect(srcdoc).toContain("grid-template-columns', 'minmax(0, 1fr) auto'");
    expect(srcdoc).toContain('@media (max-width: 480px)');
    expect(wrapper.find('.wf-sandbox__title').text()).toBe('《差序格局》水波纹同心圆');
    expect(wrapper.find('.wf-sandbox__badge').text()).toBe('可交互');
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('iframe 一直没回执高度时自动重建（后台标签页/零宽容器首帧失布局）', async () => {
    vi.useFakeTimers();
    const wrapper = mount(VisualCanvasSandbox, {
      props: { html: '<div class="demo">内容</div>', title: '板书' },
    });
    const first = wrapper.find('iframe').element;
    vi.advanceTimersByTime(1600);
    await nextTick();
    const second = wrapper.find('iframe').element;
    expect(second).not.toBe(first);
    wrapper.unmount();
  });

  it('忽略非本 iframe 来源的高度回执（防跨窗口伪造）', async () => {
    const wrapper = mount(VisualCanvasSandbox, {
      props: { html: '<div class="demo">内容</div>' },
    });
    const before = wrapper.find('iframe').element.getAttribute('style');

    window.dispatchEvent(
      new MessageEvent('message', {
        data: { type: 'wf-canvas-height', id: 'spoof', height: 2000 },
        origin: 'https://evil.example',
        source: null,
      })
    );
    await nextTick();

    const after = wrapper.find('iframe').element.getAttribute('style');
    expect(after).toBe(before);
    expect(after).not.toContain('2000px');
    wrapper.unmount();
  });
});
