import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import TeachingFigure from '../TeachingFigure.vue';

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
    expect(wrapper.find('.wf-sandbox__title').text()).toBe('《差序格局》水波纹同心圆');
    expect(wrapper.find('.wf-sandbox__badge').text()).toBe('可交互');
  });
});
