import type { AnnouncementAudience } from './live';

/**
 * 公告发布/下线的确认与 Toast 文案（2026-12-18 B 端验收 F1；2026-12-30 H-10 修正）。
 * - admin 受众只进入管理端公告列表，任何前台都不展示；
 * - learner / all 进入用户端公告横幅：按发布时间倒序最多展示 3 条最新且未过期公告，
 *   更早的仅保留在管理端列表、不在横幅展示；
 * - 不再使用「立即可见」的绝对承诺。
 */
const ACTIVE_BANNER_LIMIT = 3;

function surfaceOf(audience: AnnouncementAudience): string {
  return audience === 'learner' ? '学习者端' : '用户端';
}

export function publishAnnouncementMessage(title: string, audience: AnnouncementAudience): string {
  const head = `公告「${title}」`;
  if (audience === 'admin') return `${head}\n仅记录在管理端列表，前台不展示。`;
  return `${head}\n发布后状态为「已发布」。仅未过期公告进入${surfaceOf(audience)}横幅，最多展示 ${ACTIVE_BANNER_LIMIT} 条最新公告；更早的仅留管理端列表。`;
}

export function announcementPublishedToast(title: string, audience: AnnouncementAudience): string {
  if (audience === 'admin') return `「${title}」已发布，仅记录在管理端列表`;
  return `「${title}」已发布；${surfaceOf(audience)}横幅最多展示 ${ACTIVE_BANNER_LIMIT} 条最新未过期公告`;
}

export function archiveAnnouncementMessage(title: string, audience: AnnouncementAudience): string {
  const head = `公告「${title}」`;
  if (audience === 'admin') return `${head}\n下线后状态变为已下线，仍留管理端列表；前台不展示。`;
  return `${head}\n下线后${surfaceOf(audience)}将不再展示该公告。`;
}
