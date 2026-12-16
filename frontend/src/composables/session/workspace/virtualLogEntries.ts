import { parseLogEntry, virtualLogPhaseZh } from '@/views/admin/sessionLog'
import { formatLogTime } from '@/views/admin/cockpitFormat'
import type { CockpitLogEntry } from '@/views/admin/useCockpitLogs'

/** 虚拟会话日志条目 → 座舱日志模型（轮询与单独日志端点共用）。 */
export function mapVirtualLogEntries(items: Record<string, unknown>[]): CockpitLogEntry[] {
  return items.map((l) => {
    const view = parseLogEntry(l)
    const phase = virtualLogPhaseZh(view.phase)
    const stamp = String(l.timestamp || l.createdAt || '')
    return {
      id: String(l.id ?? l.messageId ?? ''),
      at: stamp,
      time: formatLogTime(stamp),
      text: view.text || phase,
      view: { ...view, phase }
    }
  })
}
