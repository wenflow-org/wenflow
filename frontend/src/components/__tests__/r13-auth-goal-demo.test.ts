/**
 * R13：认证页右侧「目标信息」演示卡的计数/进度必须与可见字段同源。
 * 用户可见 5 个字段（3 已收集 + 1 正在聊 + 1 待补充），旧文案「已收集 3 / 6」与 5 行打架。
 * 现改为由 fields 数组算 doneCount / totalCount / --demo-bar，断言锁 3/5 与 60%。
 */
import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import AuthGoalDemo from '@/components/ui/AuthGoalDemo.vue';

function mountDemo() {
  return mount(AuthGoalDemo);
}

describe('AuthGoalDemo（R13）', () => {
  it('计数与可见行一致：已收集 3 / 5，5 行字段，3 行已完成', () => {
    const w = mountDemo();
    const fields = w.findAll('.demo__field');
    expect(fields).toHaveLength(5);
    expect(w.findAll('.demo__field--done')).toHaveLength(3);
    expect(w.find('.demo__panel-head span').text()).toBe('已收集 3 / 5');
    expect(w.find('.demo__panel-head').text()).not.toContain('3 / 6');
    expect(fields.map((f) => f.find('small').text())).toEqual([
      '想解决的问题',
      '学习动机',
      '背景经验',
      '期望周期',
      '可用时间',
    ]);
  });

  it('进度条读的是同一份计数：aria 3/5，宽度 60%', () => {
    const w = mountDemo();
    const bar = w.find('.demo__panel-bar');
    expect(bar.attributes('role')).toBe('progressbar');
    expect(bar.attributes('aria-valuenow')).toBe('3');
    expect(bar.attributes('aria-valuemin')).toBe('0');
    expect(bar.attributes('aria-valuemax')).toBe('5');
    expect(bar.find('i').attributes('style')).toContain('--demo-bar: 60%');
  });

  it('源码不再手写 3 / 6 或 50% 进度，避免再次漂移', async () => {
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const src = readFileSync(resolve(process.cwd(), 'src/components/ui/AuthGoalDemo.vue'), 'utf8');
    expect(src).not.toContain('已收集 3 / 6');
    expect(src).not.toContain('width: 50%');
    expect(src).toContain('已收集 {{ doneCount }} / {{ totalCount }}');
  });
});