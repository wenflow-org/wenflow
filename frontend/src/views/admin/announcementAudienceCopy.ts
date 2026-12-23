import type { AnnouncementAudience } from './live';

/**
 * 公告发布/下线的确认与 Toast 文案（2026-12-18 B 端验收 F1）。
 * 受众=仅管理员时，不能再说「全站用户立即可见 / 用户端」。
 */
function scopeOf(audience: AnnouncementAudience): string {
  if (audience === 'admin') return '管理员端';
  if (audience === 'learner') return '学习者端';
  return '用户端';
}

export function publishAnnouncementMessage(title: string, audience: AnnouncementAudience): string {
  const effect = audience === 'admin'
    ? '仅管理员可见，不会展示给学习者。'
    : audience === 'learner'
      ? '发布后学习者端立即可见。'
      : '发布后全站用户立即可见。';
  return `确认发布公告「${title}」？\n${effect}`;
}

export function announcementPublishedToast(title: string, audience: AnnouncementAudience): string {
  if (audience === 'admin') return `「${title}」已发布，仅管理员可见`;
  return `「${title}」已发布，${scopeOf(audience)}立即可见`;
}

export function archiveAnnouncementMessage(title: string, audience: AnnouncementAudience): string {
  return `确认下线公告「${title}」？\n下线后${scopeOf(audience)}将不再展示该公告。`;
}
