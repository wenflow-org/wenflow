// V2NotifCenter 纯展示辅助（从 SFC 抽出，控制单文件体积棘轮）。
import { timeAgo } from '@/views/admin/live';
import type { ActiveSessionInfo } from '@/api/aiTeaching';

/** 相对时间的绝对口径（title）：YYYY-MM-DD HH:mm；接受 ISO 字符串或毫秒数 */
export function absoluteTime(t?: string | number | null): string {
  if (t === null || t === undefined || t === '' || t === 0) return '';
  const d = new Date(t);
  if (Number.isNaN(d.getTime())) return '';
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-${dd} ${hh}:${mi}`;
}

/**
 * 课堂条目副文（2026-12-21 R11 合并两档）：起始时刻 + 最近活跃 + 已几轮，
 * 全部来自接口读数，不猜测状态（状态徽章由 status → teachingSessionStatusLabel 给出）。
 */
export function sessionDetail(s: ActiveSessionInfo): string {
  const parts: string[] = [];
  const started = s.startTime ? new Date(s.startTime) : null;
  if (started && !Number.isNaN(started.getTime())) {
    const hh = String(started.getHours()).padStart(2, '0');
    const mm = String(started.getMinutes()).padStart(2, '0');
    parts.push(`始于 ${hh}:${mm}`);
  }
  if (s.lastActiveAt) {
    const t = new Date(s.lastActiveAt);
    if (!Number.isNaN(t.getTime())) parts.push(`最近活跃 ${timeAgo(s.lastActiveAt)}`);
  }
  if (s.messageCount) parts.push(`已 ${s.messageCount} 轮`);
  return parts.join(' · ') || '尚未开始对话';
}
