/**
 * 站内通知 · 点击走查（2026-12-12）。
 *
 * 1) 类型筛选漏了 deadline：实测列表 14 条全是「截止提醒」，筛选器里却选不到该类型；
 *    系统生成的截止提醒不可手动发送，但必须可筛。
 * 2) 发送弹窗的字数计数单独占输入框下一行，与新建公告弹窗（标签行两端对齐）不是同一排法。
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const src = readFileSync(resolve(process.cwd(), 'src/views/admin-redesign/Notifications.vue'), 'utf8');

describe('站内通知：筛选类型覆盖真实数据', () => {
  it('类型筛选包含 deadline / 截止提醒', () => {
    const filterBlock = src.match(/const kindOptions = \[[\s\S]*?\]/)?.[0] ?? '';
    expect(filterBlock).toContain("{ value: 'deadline', label: '截止提醒' }");
  });

  it('发送弹窗仍不提供 deadline（系统生成，不接受手动发送）', () => {
    const sendBlock = src.match(/const NOTIFICATION_KIND_OPTIONS = \[[\s\S]*?\]/)?.[0] ?? '';
    expect(sendBlock).not.toContain('deadline');
    expect(sendBlock).toContain('系统通知');
  });
});

describe('站内通知：发送弹窗计数与公告弹窗同一排法', () => {
  it('标题/正文标签行两端对齐并承载计数', () => {
    expect(src.match(/class="mk-field__label nt-label-split"/g)).toHaveLength(2);
    expect(src).toMatch(/\.nt-label-split \{ display: flex;[\s\S]*?justify-content: space-between;/);
  });

  it('计数不再独占输入框下一行', () => {
    // 标题输入后不应再跟一个孤立的 hint 计数节点
    expect(src).not.toMatch(/<input[^>]*placeholder="例如：课程更新提醒"[^>]*\/>\s*<span class="mk-field__hint">/);
  });
});
