import { ref, type Ref } from 'vue'
import type { TopicPackAtlasSummary } from '@wenflow/contracts'
import { adminTopicPacksApi } from '@/api/adminApi'
import { askConfirm, doneConfirm, failConfirm } from '../useConfirm'
import { toast } from '@/utils/toast'
import {
  errorMessage,
  unwrapData,
  type PackDetail,
  type PackMaterial,
  type SyncEnvelope,
  type SyncResult,
} from './topicPackHelpers'

export interface UseTopicPackMaterialsOptions {
  detail: Ref<PackDetail | null>
  openDetailRefresh: () => Promise<void>
  loadStats: () => Promise<void>
}

export function useTopicPackMaterials(options: UseTopicPackMaterialsOptions) {
  const { detail, openDetailRefresh, loadStats } = options

  const materials = ref<PackMaterial[]>([])
  /** 资料池加载失败：不能把失败伪装成「还没有资料」，运营会据此重复上传。 */
  const materialsError = ref(false)
  const localDirPath = ref('')
  const mcpToolId = ref('')
  const mcpQuery = ref('')
  const syncing = ref(false)
  const reindexing = ref(false)
  const reordering = ref(false)
  const syncMessage = ref('')
  const syncFailed = ref<Array<{ name: string; reason: string }>>([])
  const fileInputEl = ref<HTMLInputElement | null>(null)
  /** 这次打开后资料有没有增减（上传 / 同步成功过）。动过资料，上一次验课就代表不了现在的资料池。 */
  const materialsChanged = ref(false)
  /** 资料池里展开的来源面板（本地目录 / MCP）；上传是常驻按钮，不需要面板。 */
  const sourcePanel = ref<'' | 'local' | 'mcp'>('')

  function toggleSourcePanel(panel: 'local' | 'mcp') {
    sourcePanel.value = sourcePanel.value === panel ? '' : panel
  }

  async function loadMaterials(id: string = detail.value?.id || '') {
    if (!id) return
    try {
      const res = await adminTopicPacksApi.materials(id)
      if (detail.value?.id !== id) return
      const data = res?.data?.data || res?.data || {}
      materials.value = Array.isArray(data.items) ? data.items : []
      materialsError.value = false
    } catch {
      if (detail.value?.id !== id) return
      materials.value = []
      materialsError.value = true
    }
  }

  function applySyncResult(res: SyncEnvelope | null | undefined, requested: number) {
    const data: SyncResult = res?.data?.data || res?.data || { added: [], updated: [], removed: [], failed: [] }
    const added = data.added?.length || 0
    const updated = data.updated?.length || 0
    const removed = data.removed?.length || 0
    const failed = data.failed || []
    syncFailed.value = failed
    if (added + updated + removed > 0 && failed.length === 0) materialsChanged.value = true
    syncMessage.value = `新增 ${added} · 更新 ${updated} · 摘除 ${removed} · 失败 ${failed.length}`
    if (requested > 0 && added + updated + failed.length < requested) {
      syncMessage.value += `（共选择 ${requested} 份）`
    }
    if (failed.length === 0) toast.success(syncMessage.value)
    else toast.error(`有 ${failed.length} 份未入库，失败原因已列在资料面板`)
    void Promise.all([loadMaterials(), openDetailRefresh()])
  }

  async function onPickFiles(event: Event) {
    const input = event.target as HTMLInputElement
    const files = Array.from(input.files || [])
    input.value = ''
    if (!detail.value || files.length === 0) return
    syncing.value = true
    syncMessage.value = ''
    syncFailed.value = []
    try {
      const res = await adminTopicPacksApi.uploadMaterials(detail.value.id, files)
      applySyncResult(res, files.length)
    } catch (error) {
      toast.error(errorMessage(error, '上传资料失败'))
    } finally {
      syncing.value = false
    }
  }

  async function syncLocalDir() {
    if (!detail.value) return
    const path = localDirPath.value.trim()
    if (!path) {
      toast.error('请填写要挂载的子目录')
      return
    }
    syncing.value = true
    syncMessage.value = ''
    syncFailed.value = []
    try {
      const res = await adminTopicPacksApi.syncLocalDir(detail.value.id, path)
      applySyncResult(res, 0)
    } catch (error) {
      toast.error(errorMessage(error, '本地目录同步失败'))
    } finally {
      syncing.value = false
    }
  }

  async function syncMcp() {
    if (!detail.value) return
    const toolId = mcpToolId.value.trim()
    if (!toolId) return
    let params: Record<string, unknown> = {}
    const query = mcpQuery.value.trim()
    if (query) {
      if (query.startsWith('{')) {
        try {
          const parsed = JSON.parse(query)
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            params = parsed as Record<string, unknown>
          } else {
            toast.error('MCP JSON 参数必须是对象（例如 {"q":"关键词"}）')
            return
          }
        } catch {
          toast.error('MCP JSON 参数格式不正确')
          return
        }
      } else {
        const eq = query.indexOf('=')
        if (eq > 0) params[query.slice(0, eq).trim()] = query.slice(eq + 1).trim()
        else params.query = query
      }
    }
    syncing.value = true
    syncMessage.value = ''
    syncFailed.value = []
    try {
      const res = await adminTopicPacksApi.syncMcp(detail.value.id, { toolId, params })
      applySyncResult(res, 0)
    } catch (error) {
      toast.error(errorMessage(error, 'MCP 同步失败'))
    } finally {
      syncing.value = false
    }
  }

  async function reindexPack() {
    if (!detail.value || reindexing.value) return
    reindexing.value = true
    try {
      const res = await adminTopicPacksApi.reindex(detail.value.id)
      const summary = unwrapData<TopicPackAtlasSummary>(res)
      if (summary && detail.value) {
        detail.value = { ...detail.value, atlas: summary }
      }
      toast.success('已触发索引重建，后台低并发更新摘要与向量')
    } catch (error) {
      toast.error(errorMessage(error, '重建索引失败'))
    } finally {
      reindexing.value = false
    }
  }

  async function moveMaterial(index: number, delta: -1 | 1) {
    if (!detail.value || reordering.value) return
    const target = index + delta
    if (target < 0 || target >= materials.value.length) return
    const next = [...materials.value]
    const [moved] = next.splice(index, 1)
    next.splice(target, 0, moved)
    const previous = materials.value
    materials.value = next
    reordering.value = true
    try {
      await adminTopicPacksApi.reorderMaterials(detail.value.id, next.map((item) => item.materialId))
      toast.success('资料排序已更新')
    } catch (error) {
      materials.value = previous
      toast.error(errorMessage(error, '重排资料失败'))
    } finally {
      reordering.value = false
    }
  }

  async function detach(materialId: string) {
    if (!detail.value) return
    const ok = await askConfirm({
      title: '摘除资料',
      message: '摘除后该资料会同时从磁盘删除，无法从方向恢复。',
      confirmText: '摘除',
      danger: true,
    })
    if (!ok) return
    try {
      await adminTopicPacksApi.detachMaterial(detail.value.id, materialId)
      doneConfirm()
      toast.success('资料已摘除')
      await Promise.all([loadMaterials(), openDetailRefresh(), loadStats()])
    } catch (error) {
      failConfirm()
      toast.error(errorMessage(error, '摘除失败'))
    }
  }

  return {
    materials,
    materialsError,
    localDirPath,
    mcpToolId,
    mcpQuery,
    syncing,
    reindexing,
    reordering,
    syncMessage,
    syncFailed,
    fileInputEl,
    materialsChanged,
    sourcePanel,
    toggleSourcePanel,
    loadMaterials,
    onPickFiles,
    syncLocalDir,
    syncMcp,
    reindexPack,
    moveMaterial,
    detach,
  }
}
