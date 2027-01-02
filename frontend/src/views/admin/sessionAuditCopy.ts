/** 会话评审报告列表：复制完整会话 ID（SIM-14）。剪贴板不可用时明确提示，不静默失败。 */
import { copyText } from '@/utils/clipboard'
import { toast } from '@/utils/toast'

export async function copySessionId(id: string): Promise<void> {
  const ok = await copyText(id)
  if (ok) toast.success('已复制会话 ID')
  else toast.error('复制失败，请手动选中会话 ID 复制')
}
