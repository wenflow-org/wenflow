/** R20：反馈页回看走 MarkdownRenderer；验证中文标点收尾的加粗确实渲染成 <strong>。 */
import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import MarkdownRenderer from '../MarkdownRenderer.vue';

describe('MarkdownRenderer R20 中文加粗', () => {
  it('中文句末标点收尾的 ** 后紧跟汉字也闭合，不露星号', () => {
    const w = mount(MarkdownRenderer, { props: { content: '前面那**问题从「做什么」变成了「凭什么知道」。**接下来我们看例子。' } });
    expect(w.find('strong').text()).toBe('问题从「做什么」变成了「凭什么知道」。');
    expect(w.text()).not.toContain('**');
  });
});
