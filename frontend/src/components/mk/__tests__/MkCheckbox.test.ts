/**
 * MkCheckbox 设计契约首批（2026-12-16）：
 * - 保留真实原生 input（label 关联 / 键盘 / 读屏），不是 role=checkbox 的 div 模拟；
 * - 自绘方框走 18px、4px 圆角、主色勾选态，C 端不再各写一套原生 checkbox；
 * - v-model / disabled / indeterminate 行为与原生一致。
 */
import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import MkCheckbox from '../MkCheckbox.vue';

describe('MkCheckbox', () => {
  it('renders a real native checkbox inside a label and exposes the slot as its label', () => {
    const w = mount(MkCheckbox, { props: { modelValue: false }, slots: { default: '记住我' } });
    const input = w.find('input[type="checkbox"]');
    expect(input.exists()).toBe(true);
    expect((input.element as HTMLInputElement).checked).toBe(false);
    expect(w.element.tagName).toBe('LABEL');
    expect(w.text()).toContain('记住我');
    expect(w.find('.mk-checkbox__box').exists()).toBe(true);
  });

  it('emits update:modelValue with the new checked value on change', async () => {
    const w = mount(MkCheckbox, { props: { modelValue: false } });
    await w.find('input').setValue(true);
    expect(w.emitted('update:modelValue')?.[0]).toEqual([true]);
    await w.setProps({ modelValue: true });
    expect((w.find('input').element as HTMLInputElement).checked).toBe(true);
  });

  it('keeps disabled state on the native input and does not emit when disabled', async () => {
    const w = mount(MkCheckbox, { props: { modelValue: false, disabled: true } });
    const input = w.find('input');
    expect((input.element as HTMLInputElement).disabled).toBe(true);
    expect(w.classes()).toContain('mk-checkbox--disabled');
    expect(w.emitted('update:modelValue')).toBeUndefined();
  });

  it('sets the native indeterminate property for the mixed state', async () => {
    const w = mount(MkCheckbox, { props: { modelValue: false, indeterminate: true } });
    await w.vm.$nextTick();
    expect((w.find('input').element as HTMLInputElement).indeterminate).toBe(true);
    expect(w.classes()).toContain('mk-checkbox--indeterminate');
  });

  it('uses the shared radius token (4px) rather than a pill, and keeps a visible focus ring', () => {
    const source = readFileSync(resolve(process.cwd(), 'src/components/mk/MkCheckbox.vue'), 'utf8');
    expect(source).toContain('border-radius: var(--wf-radius-xs)');
    expect(source).not.toMatch(/border-radius:\s*(?:999px|var\(--(?:mk|wf)-radius-pill\))/);
    expect(source).toContain('input:focus-visible + .mk-checkbox__box');
  });
});
