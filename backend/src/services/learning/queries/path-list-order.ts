// 学习路径列表排序（内存排序，避免 SQLite/Postgres 的 NULLS FIRST/LAST 差异）：
// 置顶优先 → 置顶时间新的在前 → 其余按创建时间新的在前。
// 用纯函数放进独立模块，方便单测与 overview 复用。

export interface PinnedSortablePath {
  pinnedAt?: Date | string | null;
  createdAt?: Date | string | null;
}

function toEpoch(value: Date | string | null | undefined): number | null {
  if (value instanceof Date) {
    const time = value.getTime();
    return Number.isFinite(time) ? time : null;
  }
  if (typeof value === 'string' && value.trim()) {
    const time = Date.parse(value);
    return Number.isFinite(time) ? time : null;
  }
  return null;
}

/** 返回新数组（不改入参）：置顶路径恒在最前；未置顶按 createdAt 倒序。 */
export function sortPathsPinnedFirst<T extends PinnedSortablePath>(paths: readonly T[]): T[] {
  return paths
    .map((path, index) => ({ path, index, pinned: toEpoch(path.pinnedAt), created: toEpoch(path.createdAt) ?? 0 }))
    .sort((a, b) => {
      const aPinned = a.pinned !== null;
      const bPinned = b.pinned !== null;
      if (aPinned !== bPinned) return aPinned ? -1 : 1;
      if (aPinned && bPinned && a.pinned !== b.pinned) return b.pinned - a.pinned;
      if (a.created !== b.created) return b.created - a.created;
      return a.index - b.index;
    })
    .map((entry) => entry.path);
}
