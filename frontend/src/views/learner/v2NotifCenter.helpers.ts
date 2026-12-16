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

/** 会话条目副文：起始时刻 + 已进行轮次（都来自接口，不猜测状态） */
export function openSessionDetail(s: ActiveSessionInfo): string {
  const parts: string[] = [];
  const started = s.startTime ? new Date(s.startTime) : null;
  if (started && !Number.isNaN(started.getTime())) {
    const hh = String(started.getHours()).padStart(2, '0');
    const mm = String(started.getMinutes()).padStart(2, '0');
    parts.push(`始于 ${hh}:${mm}`);
  }
  if (s.messageCount) parts.push(`已 ${s.messageCount} 轮`);
  return parts.join(' · ') || '尚未开始对话';
}

/**
 * 空闲档副文：说清"多久没动了"——这是空闲与进行中的唯一差别所在。
 * 服务端给的 lastActiveAt 是每会话最近一条消息时间；缺失时退回起始时刻口径。
 */
export function idleSessionDetail(s: ActiveSessionInfo): string {
  const parts: string[] = [];
  if (s.lastActiveAt) {
    const t = new Date(s.lastActiveAt);
    if (!Number.isNaN(t.getTime())) parts.push(`最近活跃 ${timeAgo(s.lastActiveAt)}`);
  }
  if (!parts.length) parts.push(openSessionDetail(s));
  else if (s.messageCount) parts.push(`已 ${s.messageCount} 轮`);
  return parts.join(' · ');
}
