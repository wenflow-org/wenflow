/**
 * 通知 / 公告标题长度契约（2026-12-01 全项目审计 P2）：
 *
 * ① 两套后台表单共用同一个上限（50 字），不再一个是 50、一个是 100；
 * ② 管理表、用户端公告横幅、通知中心统一用 .notice-title 单行省略；
 * ③ 完整标题仍以 DOM 文本存在，并挂 title 供悬停查看；
 * ④ 全局 .notice-title 的截断实现只有一处，避免各页自己写一套。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { NOTICE_TITLE_MAX } from '@/utils/noticeTitle';

const here = dirname(fileURLToPath(import.meta.url));
const read = (p: string) => readFileSync(resolve(here, p), 'utf8');

const notifications = read('../Notifications.vue');
const announcements = read('../Announcements.vue');
const banner = read('../../../components/AnnouncementBanner.vue');
const notifCenter = read('../../v2/V2NotifCenter.vue');
const primitives = read('../../../styles/mk-shared-primitives.css');
const adminOnlyPrimitives = read('../../../styles/mk-primitives.css');

describe('通知 / 公告标题长度契约', () => {
  it('上限 50 字，且两套表单都引用同一个常量', () => {
    expect(NOTICE_TITLE_MAX).toBe(50);
    for (const source of [notifications, announcements]) {
      expect(source).toContain("from '@/utils/noticeTitle'");
      expect(source).toContain(':maxlength="NOTICE_TITLE_MAX"');
      expect(source).toContain('/ {{ NOTICE_TITLE_MAX }} 字');
    }
    expect(announcements).not.toContain('maxlength="100"');
    expect(notifications, '通知页不应再保留本地 TITLE_MAX 副本').not.toContain('const TITLE_MAX = 50');
  });

  it('管理表 / 公告横幅 / 通知中心统一挂 .notice-title，并保留完整标题', () => {
    expect(notifications).toContain('<strong class="notice-title" :title="n.title">');
    expect(announcements).toContain('<strong class="notice-title" :title="r.title">');
    expect(banner).toContain('<strong class="anb__title notice-title" :title="current.title">');
    expect(notifCenter).toContain('<strong class="notice-title" :title="n.title">');
  });

  it('全局只定义一处单行省略规则', () => {
    // 规则迁到全局 shared 层（2026-12-08）：用户端公告横幅/通知中心也加载它；
    // 管理端专用的 mk-primitives.css 不得再留一份副本。
    const rule = primitives.match(/\.notice-title \{[^}]+\}/)?.[0] ?? '';
    expect(rule).toContain('white-space: nowrap');
    expect(rule).toContain('overflow: hidden');
    expect(rule).toContain('text-overflow: ellipsis');
    expect(adminOnlyPrimitives, '管理端样式不应再定义 .notice-title').not.toMatch(/\.notice-title \{[^}]+\}/);
    // 页面级不再各写一份标题截断
    for (const source of [banner, notifCenter]) {
      expect(source).not.toMatch(/strong[^{]*\{[^}]*text-overflow:\s*ellipsis/);
    }
  });
});
