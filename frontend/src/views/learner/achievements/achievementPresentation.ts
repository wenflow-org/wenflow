/**
 * 成就页展示口径（V2Achievements + 详情/分享弹窗共用）：
 * 类型文案/图标与图标 aria-label 统一走 achievementIcons.ts，日期/分享文案/进度只留一份实现。
 */
import { achIconMeta, achTypeLabel } from '@/views/admin/achievementIcons';

export interface AchievementView {
  id: string;
  name: string;
  description: string;
  /** 后端历史字段（曾放 emoji）；界面按 type 渲染图标，不直接展示。 */
  icon?: string;
  /** 接口仍返回的历史奖励值；2026-12-16 去游戏化后界面不再展示。 */
  xpReward?: number;
  type: string;
  unlocked: boolean;
  progress?: { current: number; total: number; percentage: number };
  earnedAt?: string | Date;
}

export interface AchievementProgress { current: number; total: number; percentage: number }

/** 类型 → C 端色块色调（milestone/streak/completion/mastery/efficiency/social）。 */
export const ACH_TYPE_TONE: Record<string, string> = {
  milestone: 'milestone',
  streak: 'streak',
  completion: 'complete',
  mastery: 'mastery',
  efficiency: 'efficiency',
  social: 'social',
};

export function achievementTone(type: string): string {
  return ACH_TYPE_TONE[type] || 'neutral';
}

export function achievementIcon(type: string) {
  return achIconMeta(type).icon;
}

export function achievementTypeLabel(type: string): string {
  return achTypeLabel(type);
}

/** 分享文案唯一来源（去游戏化：不带奖励值）；预览、复制与系统分享共用同一句。 */
export function buildAchievementShareText(name: string): string {
  return `我在问流解锁了成就「${name}」`;
}

export function achProgressOf(a: AchievementView): AchievementProgress {
  return a.progress ?? { current: 0, total: 1, percentage: 0 };
}

export function achProgressPct(a: AchievementView): number {
  const p = achProgressOf(a);
  return p.percentage ?? (p.total ? Math.round((p.current / p.total) * 100) : 0);
}

/* 进度数字格式化：整数不显示小数，小数最多 1 位 */
export function fmtAchNum(n: number): string {
  if (n === null || n === undefined || Number.isNaN(n)) return '0';
  return Number.isInteger(n) ? String(n) : (Math.round(n * 10) / 10).toString();
}

export function formatAchDate(d?: string | Date): string {
  if (!d) return '';
  const date = new Date(d);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getMonth() + 1}月${date.getDate()}日`;
}

/** 日期的机器口径（title/弹窗）：YYYY-MM-DD HH:mm。 */
export function formatAchDateTime(d?: string | Date): string {
  if (!d) return '';
  const date = new Date(d);
  if (Number.isNaN(date.getTime())) return '';
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mi = String(date.getMinutes()).padStart(2, '0');
  return `${date.getFullYear()}-${mm}-${dd} ${hh}:${mi}`;
}
