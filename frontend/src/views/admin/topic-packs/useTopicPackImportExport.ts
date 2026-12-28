import { ref, type Ref } from 'vue'
import { adminTopicPacksApi } from '@/api/adminApi'
import { toast } from '@/utils/toast'
import { errorMessage, unwrapData, type PackDetail } from './topicPackHelpers'

/** 导出文件的结构（与后端 TopicPackExportBundle 对齐；导入端要求顶层就是它）。 */
interface TopicPackBundle {
  format: unknown
  skipped?: unknown
}

export interface UseTopicPackImportExportOptions {
  detail: Ref<PackDetail | null>
  syncMessage: Ref<string>
  syncFailed: Ref<Array<{ name: string; reason: string }>>
  reload: (targetPage?: number) => Promise<void>
  openFromList: (id: string) => Promise<void>
  closeMenu: () => void
}

export function useTopicPackImportExport(options: UseTopicPackImportExportOptions) {
  const { detail, syncMessage, syncFailed, reload, openFromList, closeMenu } = options

  const exporting = ref(false)
  const importing = ref(false)
  const importInputEl = ref<HTMLInputElement | null>(null)

  function pickImportFile() {
    importInputEl.value?.click()
  }

  /** 导入：读 JSON → 交后端建新方向（draft）→ 刷新列表并打开新方向。 */
  async function onImportFile(event: Event) {
    const input = event.target as HTMLInputElement
    const file = input.files?.[0]
    input.value = ''
    if (!file || importing.value) return
    importing.value = true
    try {
      const raw = await file.text()
      let bundle: unknown
      try {
        bundle = JSON.parse(raw)
      } catch {
        toast.error('这个文件不是有效的 JSON')
        return
      }
      const res = await adminTopicPacksApi.importPack(bundle)
      const data = res?.data?.data || res?.data || {}
      const added = Array.isArray(data.added) ? data.added.length : 0
      const failedItems: Array<{ name: string; reason: string }> = Array.isArray(data.failed)
        ? data.failed.map((item: { name?: unknown; reason?: unknown } | null) => ({
            name: typeof item?.name === 'string' && item.name ? item.name : '未命名资料',
            reason: typeof item?.reason === 'string' && item.reason ? item.reason : '未知原因',
          }))
        : []
      const failed = failedItems.length
      if (failed) toast.error(`已导入 ${added} 份，${failed} 份未入库，失败原因已列在资料面板`)
      else toast.success(`已导入 ${added} 份资料，新方向为草稿状态`)
      await reload(1)
      if (data.packId) {
        await openFromList(String(data.packId))
        // openDetail 开头会清空同步结果：必须等新方向详情就绪后再回填导入失败明细
        if (failedItems.length) {
          syncFailed.value = failedItems
          syncMessage.value = `已导入 ${added} 份 · 失败 ${failedItems.length}`
        }
      }
    } catch (error) {
      toast.error((error as { message?: string })?.message || '导入失败')
    } finally {
      importing.value = false
    }
  }

  /** 导出：下载成 JSON 文件（声明 + 资料正文 + 校验和），可拿去另一实例导入。 */
  async function exportPack() {
    if (!detail.value || exporting.value) return
    exporting.value = true
    try {
      const bundle = unwrapData<TopicPackBundle>(await adminTopicPacksApi.exportPack(detail.value.id))
      if (!bundle || bundle.format !== 'topic-pack') {
        toast.error('导出失败：接口没有返回方向数据')
        return
      }
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `topic-pack-${detail.value.slug}.json`
      link.click()
      URL.revokeObjectURL(url)
      const skipped = Array.isArray(bundle.skipped) ? bundle.skipped.length : 0
      toast.success(skipped ? `已导出（${skipped} 份正文缺失被跳过）` : '已导出方向')
    } catch (error) {
      toast.error(errorMessage(error, '导出失败'))
    } finally {
      exporting.value = false
    }
  }

  /** 菜单项：先收菜单再执行。菜单弹层拦住了点击冒泡，不主动收会一直挂着。 */
  function exportFromMenu() {
    closeMenu()
    void exportPack()
  }

  return {
    exporting,
    importing,
    importInputEl,
    pickImportFile,
    onImportFile,
    exportPack,
    exportFromMenu,
  }
}
