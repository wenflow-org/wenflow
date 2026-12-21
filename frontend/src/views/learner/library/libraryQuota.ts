/**
 * 资料库配额/顶部摘要口径（2026-12-21 R10）。
 * 已用字节与下方资料卡同源：全部资料（含联网采集）；旧响应缺字段时逐级回退。
 */
import type { MaterialLibraryStats } from '@/api/materials';

export function libraryUsedBytes(stats: MaterialLibraryStats): number {
  return stats.usedBytes ?? stats.totalBytes ?? stats.uploadBytes;
}

export function formatLibrarySummary(
  stats: MaterialLibraryStats,
  formatBytes: (bytes: number) => string
): string {
  const used = formatBytes(libraryUsedBytes(stats));
  const quota = stats.quotaBytes > 0 ? ` / ${formatBytes(stats.quotaBytes)}` : '';
  return `${stats.total} 份 · 已用 ${used}${quota}`;
}
