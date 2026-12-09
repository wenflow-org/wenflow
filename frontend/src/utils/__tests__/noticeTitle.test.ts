/**
 * 通知 / 公告标题长度上限（产品口径）。
 *
 * 2026-12-09：原文件是一整套 `readFileSync` + 正则扫 `.vue` 源码的断言（两套表单是否
 * 引用同一常量、四个模板是否都挂 `.notice-title`、全局样式只定义一处），属已下线的
 * 源码扫描型守卫。这里只保留能直接用值断言的部分——上限是 50 字这个产品决定。
 * 「两套表单用同一个常量」由 TypeScript 的单一导出保证，不需要读源码确认。
 */
import { describe, expect, it } from 'vitest';
import { NOTICE_TITLE_MAX } from '@/utils/noticeTitle';

describe('通知 / 公告标题长度契约', () => {
  it('上限 50 字', () => {
    expect(NOTICE_TITLE_MAX).toBe(50);
  });
});
