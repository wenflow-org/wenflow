/**
 * 每页条数的「全局记忆」回填标记（2026-12-21 R10）。
 *
 * Pagination 会把用户上次选过的每页条数（wf_page_size）回填给任何默认 15 的列表；
 * 这是全局偏好，不该变成新列表 URL 里的 ?size=100。useListQueryState 靠这个一次性标记
 * 区分「Pagination 记忆回填」与「用户在本页亲手改每页条数」：前者只改状态不写 URL，
 * 后者照旧写回本列表路由的 ?size=。
 */
let pendingRestore = false

export function markPageSizeRestore(): void {
  pendingRestore = true
}

/** 读取并清除「本次 pageSize 变化来自全局记忆回填」标记。 */
export function consumePageSizeRestore(): boolean {
  const hit = pendingRestore
  pendingRestore = false
  return hit
}

/** 页面没有消费方（例如未接 useListQueryState 的列表）时，在微任务末尾清掉，避免污染下一次导航。 */
export function clearPageSizeRestore(): void {
  pendingRestore = false
}
