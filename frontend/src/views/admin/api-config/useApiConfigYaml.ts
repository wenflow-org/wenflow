import { computed, nextTick, ref, type ComputedRef, type Ref } from 'vue'
import { adminPlatformSettingsApi, adminModelProvidersApi, adminInfraModelsApi } from '@/api/adminApi'
import type { AdminReliabilitySettingsUpdateRequest } from '@wenflow/contracts'
import { errMsg, liveSaveApiConfig, liveSetDefaultModel, loadLiveData } from '../live'
import { useEscape } from '../useEscape'
import { useOverlay } from '../useOverlay'
import { askConfirm } from '../useConfirm'
import { copyText } from '@/utils/clipboard'
import { toast } from '@/utils/toast'
import {
  normalizeInfraPatch,
  normalizeModelPayload,
  parseInfraView,
  parseProviderRows,
  serializeConfigText,
  validateYamlText,
  yamlDecisionFromView,
  yamlInfraFromView,
  yamlModelFromView,
  type ParsedYamlDoc,
  type YamlSnapshot,
} from './apiConfigYaml'

const CONFIG_TEXT_EMPTY = ''

export interface UseApiConfigYamlOptions {
  cfg: Ref<{ apiUrl?: string; defaultModel?: string } | null | undefined>
  formApiUrl: () => string
  reliability: Ref<AdminReliabilitySettingsUpdateRequest | null>
  saving: Ref<boolean>
  connDirty: ComputedRef<boolean>
  loadReliability: () => Promise<void>
  refreshProviders: () => Promise<unknown> | unknown
  refreshInfra: () => Promise<unknown> | unknown
}

export function useApiConfigYaml(
  options: UseApiConfigYamlOptions,
) {
  const { cfg, formApiUrl, reliability, saving, connDirty, loadReliability, refreshProviders, refreshInfra } = options

  const configTextOpen = ref(false)
  const configTextDraft = ref('')
  const configTextOriginal = ref('')
  const configTextSnapshot = ref<YamlSnapshot | null>(null)
  const configTextError = ref('')
  const configTextLoading = ref(false)
  const configTextSaving = ref(false)

  const configTextDirty = computed(() => configTextDraft.value !== configTextOriginal.value)
  const yamlValidation = computed(() => (configTextLoading.value ? null : validateYamlText(configTextDraft.value)))
  const yamlStatusClass = computed(() => {
    if (configTextLoading.value) return 'ac-yaml-status--muted'
    if (yamlValidation.value && !yamlValidation.value.ok) return 'ac-yaml-status--bad'
    return configTextDirty.value ? 'ac-yaml-status--dirty' : 'ac-yaml-status--ok'
  })
  const yamlStatusText = computed(() => {
    if (configTextLoading.value) return '读取中…'
    if (yamlValidation.value && !yamlValidation.value.ok) return yamlValidation.value.error
    return configTextDirty.value ? '已修改 · 语法校验通过' : '语法校验通过 · 未修改'
  })
  const canApplyConfigText = computed(
    () => !configTextLoading.value && !configTextSaving.value && configTextDirty.value && Boolean(yamlValidation.value?.ok),
  )

  function onYamlTab(e: KeyboardEvent): void {
    const el = e.target as HTMLTextAreaElement | null
    if (!el) return
    const start = el.selectionStart
    const end = el.selectionEnd
    configTextDraft.value = `${configTextDraft.value.slice(0, start)}  ${configTextDraft.value.slice(end)}`
    void nextTick(() => {
      el.selectionStart = el.selectionEnd = start + 2
    })
  }

  function resetConfigText(): void {
    configTextDraft.value = configTextOriginal.value
    configTextError.value = ''
  }

  async function loadConfigTextSnapshot(): Promise<void> {
    const [providersRes, infraRes] = await Promise.all([
      adminModelProvidersApi.get(),
      adminInfraModelsApi.get(),
    ])
    const platform = parseProviderRows(providersRes).find((p) => p.id === 'platform')
    if (!platform) throw new Error('模型注册表缺少平台通道')
    const infra = parseInfraView(infraRes)
    const text = serializeConfigText(platform, infra, cfg.value, formApiUrl(), reliability.value)
    configTextDraft.value = text
    configTextOriginal.value = text
    configTextSnapshot.value = {
      text,
      apiUrl: cfg.value?.apiUrl ?? formApiUrl() ?? '',
      maxUpstreamAttempts: reliability.value?.maxUpstreamAttempts ?? null,
      retryBaseDelayMs: reliability.value?.retryBaseDelayMs ?? null,
      platformRpmLimit: reliability.value?.platformRpmLimit ?? null,
      defaultModel: cfg.value?.defaultModel ?? '',
      platformModels: [...(platform.models ?? [])],
      infra,
    }
  }

  const INFRA_KIND_LABELS: Record<'embedding' | 'rerank' | 'decision', string> = {
    embedding: '向量模型配置',
    rerank: '重排模型配置',
    decision: '决策模型配置',
  }

  /** 应用前预览：与下方 applyConfigText 的判定逐项同源（模型用同一 canon 比较、连接/策略回退同一快照），
      只用于确认框把「将发生什么」和「失败时哪些已生效」说清楚；不发起任何写请求。 */
  interface YamlApplyPlan {
    addIds: string[]
    updateIds: string[]
    removeIds: string[]
    connectionLines: string[]
    reliabilityLines: string[]
    infraLabels: string[]
    hasChanges: boolean
  }

  function buildApplyPlan(
    doc: ParsedYamlDoc,
    snap: YamlSnapshot,
    rel: AdminReliabilitySettingsUpdateRequest | null,
  ): YamlApplyPlan {
    const addIds: string[] = []
    const updateIds: string[] = []
    const removeIds: string[] = []
    if (Array.isArray(doc.models)) {
      const prevById = new Map(snap.platformModels.map((m) => [m.id, m]))
      const nextById = new Map(doc.models.map((m) => [String(m.id).trim(), m]))
      for (const [id, nextModel] of nextById.entries()) {
        const prev = prevById.get(id)
        if (!prev) addIds.push(id)
        else if (JSON.stringify(yamlModelFromView(prev)) !== JSON.stringify(nextModel)) updateIds.push(id)
      }
      for (const id of prevById.keys()) {
        if (!nextById.has(id)) removeIds.push(id)
      }
    }

    const conn = doc.connection ?? {}
    const nextUrl = typeof conn.baseUrl === 'string' ? conn.baseUrl.trim() : snap.apiUrl
    const nextKey = typeof conn.apiKey === 'string' ? conn.apiKey.trim() : ''
    const nextDefault = typeof doc.defaultModel === 'string' && doc.defaultModel.trim()
      ? doc.defaultModel.trim()
      : snap.defaultModel
    const connectionLines: string[] = []
    if (nextUrl !== snap.apiUrl) connectionLines.push(`服务地址：${snap.apiUrl || '未设置'} → ${nextUrl || '未设置'}`)
    if (nextKey) connectionLines.push('更新 API Key')
    if (nextDefault !== snap.defaultModel) {
      connectionLines.push(`默认模型：${snap.defaultModel || '未设置'} → ${nextDefault || '未设置'}`)
    }

    const reliabilityLines: string[] = []
    if (rel) {
      const nextAttempts = typeof conn.maxUpstreamAttempts === 'number' ? conn.maxUpstreamAttempts : snap.maxUpstreamAttempts
      const nextDelay = typeof conn.retryBaseDelayMs === 'number' ? conn.retryBaseDelayMs : snap.retryBaseDelayMs
      const nextRpm = typeof conn.platformRpmLimit === 'number' ? conn.platformRpmLimit : snap.platformRpmLimit
      if (nextAttempts !== null && nextDelay !== null && nextRpm !== null) {
        if (nextAttempts !== snap.maxUpstreamAttempts) {
          reliabilityLines.push(`最大尝试 ${snap.maxUpstreamAttempts ?? '未设置'} → ${nextAttempts}`)
        }
        if (nextDelay !== snap.retryBaseDelayMs) {
          reliabilityLines.push(`重试 ${snap.retryBaseDelayMs ?? '未设置'} → ${nextDelay} 毫秒`)
        }
        if (nextRpm !== snap.platformRpmLimit) {
          reliabilityLines.push(`RPM ${snap.platformRpmLimit ?? '未设置'} → ${nextRpm}`)
        }
      }
    }

    const infraLabels: string[] = []
    for (const kind of ['embedding', 'rerank', 'decision'] as const) {
      const nextSec = doc[kind]
      if (!nextSec) continue
      const prevSec = kind === 'decision' ? yamlDecisionFromView(snap.infra.decision) : yamlInfraFromView(snap.infra[kind])
      if (JSON.stringify(nextSec) !== JSON.stringify(prevSec)) infraLabels.push(INFRA_KIND_LABELS[kind])
    }

    return {
      addIds,
      updateIds,
      removeIds,
      connectionLines,
      reliabilityLines,
      infraLabels,
      hasChanges: addIds.length > 0
        || updateIds.length > 0
        || removeIds.length > 0
        || connectionLines.length > 0
        || reliabilityLines.length > 0
        || infraLabels.length > 0,
    }
  }

  function buildApplyMessage(plan: YamlApplyPlan): string {
    if (!plan.hasChanges) {
      return '未检测到实际差异（可能只有格式或注释变化），不会写入。'
    }
    const lines: string[] = []
    const modelParts: string[] = []
    if (plan.addIds.length) modelParts.push(`新增 ${plan.addIds.length}（${plan.addIds.join('、')}）`)
    if (plan.updateIds.length) modelParts.push(`修改 ${plan.updateIds.length}（${plan.updateIds.join('、')}）`)
    if (plan.removeIds.length) modelParts.push(`删除 ${plan.removeIds.length}（${plan.removeIds.join('、')}）`)
    if (modelParts.length) lines.push(`模型：${modelParts.join('；')}`)
    if (plan.connectionLines.length) lines.push(`连接与默认模型：${plan.connectionLines.join('；')}`)
    if (plan.reliabilityLines.length) lines.push(`调用策略：${plan.reliabilityLines.join('；')}`)
    if (plan.infraLabels.length) lines.push(`基础设施：${plan.infraLabels.join('、')}`)
    const notes = [
      `逐项生效，失败不回滚${plan.removeIds.length ? '；删除的模型需重新添加' : ''}。`,
      '语法校验不代表上游可调用。',
    ]
    return [
      '将应用 YAML：',
      ...lines.map((line) => `· ${line}`),
      ...notes,
    ].join('\n')
  }

  async function openConfigText(): Promise<void> {
    if (saving.value || configTextLoading.value) return
    if (connDirty.value) {
      toast.error('连接设置还有未保存的改动，先保存再用 YAML 配置')
      return
    }
    configTextOpen.value = true
    configTextError.value = ''
    configTextDraft.value = CONFIG_TEXT_EMPTY
    configTextOriginal.value = CONFIG_TEXT_EMPTY
    configTextLoading.value = true
    try {
      await loadConfigTextSnapshot()
    } catch (e) {
      configTextError.value = `读取当前配置失败：${errMsg(e)}`
    } finally {
      configTextLoading.value = false
    }
  }

  async function applyConfigText(): Promise<void> {
    if (!canApplyConfigText.value || !configTextSnapshot.value) return
    const check = validateYamlText(configTextDraft.value)
    if (!check.ok) {
      configTextError.value = check.error
      return
    }
    const doc = check.doc
    const snap = configTextSnapshot.value
    /* 先确认再写：正文由同一份快照算出「将发生的变更」，语法校验只保证结构可解析。
       取消时不发任何写请求，草稿与错误保持原样。 */
    const plan = buildApplyPlan(doc, snap, reliability.value)
    const ok = await askConfirm({
      title: '应用 YAML 配置',
      message: buildApplyMessage(plan),
      confirmText: '应用配置',
    })
    if (!ok) return
    configTextSaving.value = true
    configTextError.value = ''
    /** 成功摘要（按配置段聚合，供成功 toast） */
    const applied: string[] = []
    /** 每一步真正写入成功的动作（失败时逐项列出已生效内容；只按 API 调用成功后追加） */
    const appliedSteps: string[] = []
    let writesCompleted = false
    try {
      // 1. 平台对话模型增删改（先写模型库，再设默认模型，避免默认模型指向尚未登记的新 ID）
      if (Array.isArray(doc.models)) {
        const prevById = new Map(snap.platformModels.map((m) => [m.id, m]))
        const nextById = new Map(doc.models.map((m) => [String(m.id).trim(), m]))
        const toAdd: Array<Record<string, unknown>> = []
        const toUpdate: Array<{ id: string; payload: Record<string, unknown> }> = []
        const toRemove: string[] = []
        for (const [id, nextModel] of nextById.entries()) {
          const prev = prevById.get(id)
          if (!prev) {
            toAdd.push(normalizeModelPayload(nextModel))
          } else {
            const prevCanon = JSON.stringify(yamlModelFromView(prev))
            const nextCanon = JSON.stringify(nextModel)
            if (prevCanon !== nextCanon) {
              toUpdate.push({ id, payload: normalizeModelPayload(nextModel, prev) })
            }
          }
        }
        for (const id of prevById.keys()) {
          if (!nextById.has(id)) toRemove.push(id)
        }
        if (toAdd.length) {
          await adminModelProvidersApi.addModels('platform', toAdd)
          const addedIds = toAdd.map((item) => String(item.id))
          appliedSteps.push(`新增模型 ${addedIds.length} 个（${addedIds.join('、')}）`)
        }
        for (const item of toUpdate) {
          const rest = { ...item.payload }
          delete rest.id
          await adminModelProvidersApi.updateModel('platform', item.id, rest)
          appliedSteps.push(`修改模型 ${item.id}`)
        }
        for (const id of toRemove) {
          await adminModelProvidersApi.removeModel('platform', id)
          appliedSteps.push(`删除模型 ${id}`)
        }
        const totalModelChanges = toAdd.length + toUpdate.length + toRemove.length
        if (totalModelChanges > 0) applied.push(`对话模型 ${totalModelChanges} 项`)
      }

      // 2. 主通道连接（地址 / 可选密钥）与默认模型
      const conn = doc.connection ?? {}
      const nextUrl = typeof conn.baseUrl === 'string' ? conn.baseUrl.trim() : snap.apiUrl
      const nextKey = typeof conn.apiKey === 'string' ? conn.apiKey.trim() : ''
      const nextDefault = typeof doc.defaultModel === 'string' && doc.defaultModel.trim() ? doc.defaultModel.trim() : snap.defaultModel
      const connChanged = nextUrl !== snap.apiUrl || Boolean(nextKey)
      const defaultChanged = nextDefault !== snap.defaultModel
      if (connChanged) {
        await liveSaveApiConfig({
          apiUrl: nextUrl,
          apiKey: nextKey,
          defaultModel: nextDefault,
        } as Parameters<typeof liveSaveApiConfig>[0])
        appliedSteps.push('主通道连接')
        if (defaultChanged) appliedSteps.push('平台默认模型')
        applied.push(defaultChanged ? '主通道连接与平台默认模型' : '主通道连接')
      } else if (defaultChanged) {
        await liveSetDefaultModel({ defaultModel: nextDefault })
        appliedSteps.push('平台默认模型')
        applied.push('平台默认模型')
      }

      // 3. 调用策略（重试 / 间隔 / RPM）
      const rel = reliability.value
      const nextAttempts = typeof conn.maxUpstreamAttempts === 'number' ? conn.maxUpstreamAttempts : snap.maxUpstreamAttempts
      const nextDelay = typeof conn.retryBaseDelayMs === 'number' ? conn.retryBaseDelayMs : snap.retryBaseDelayMs
      const nextRpm = typeof conn.platformRpmLimit === 'number' ? conn.platformRpmLimit : snap.platformRpmLimit
      if (
        rel
        && nextAttempts !== null
        && nextDelay !== null
        && nextRpm !== null
        && (nextAttempts !== snap.maxUpstreamAttempts || nextDelay !== snap.retryBaseDelayMs || nextRpm !== snap.platformRpmLimit)
      ) {
        const nextRel = {
          ...rel,
          maxUpstreamAttempts: nextAttempts,
          retryBaseDelayMs: nextDelay,
          platformRpmLimit: nextRpm,
        }
        await adminPlatformSettingsApi.updateReliabilitySettings(nextRel)
        appliedSteps.push('调用策略')
        applied.push('调用策略')
      }

      // 4. 基础设施模型（embedding / rerank / decision）
      const infraPatch: Record<string, unknown> = {}
      for (const kind of ['embedding', 'rerank', 'decision'] as const) {
        const nextSec = doc[kind]
        if (!nextSec) continue
        const prevSec = kind === 'decision' ? yamlDecisionFromView(snap.infra.decision) : yamlInfraFromView(snap.infra[kind])
        if (JSON.stringify(nextSec) !== JSON.stringify(prevSec)) {
          infraPatch[kind] = normalizeInfraPatch(kind, nextSec)
        }
      }
      if (Object.keys(infraPatch).length) {
        await adminInfraModelsApi.update(infraPatch)
        const labels = (Object.keys(infraPatch) as Array<'embedding' | 'rerank' | 'decision'>)
          .map((kind) => INFRA_KIND_LABELS[kind])
        appliedSteps.push(labels.join('、'))
        applied.push('向量/重排/决策配置')
      }

      writesCompleted = appliedSteps.length > 0
      await Promise.all([
        loadLiveData(),
        loadReliability(),
        refreshProviders(),
        refreshInfra(),
      ])
      await loadConfigTextSnapshot()
      toast.success(applied.length ? `YAML 配置已应用（${applied.join('、')}）` : '配置已是最新，无需更新')
    } catch (e) {
      const detail = errMsg(e)
      let failMessage: string
      if (writesCompleted) {
        /* 写入已全部完成、仅应用后的刷新失败：不能再说「其余未写入」 */
        failMessage = `配置已写入，但应用后的页面刷新失败：${detail}。已生效：${appliedSteps.join('；') || '无'}；请手动刷新页面核对。`
      } else if (appliedSteps.length) {
        failMessage = `应用失败：${detail}。已生效：${appliedSteps.join('；')}；其余未写入，未回滚。`
      } else {
        failMessage = `应用失败：${detail}。未写入任何改动，配置保持原样。`
      }
      configTextError.value = failMessage
      toast.error(failMessage)
    } finally {
      configTextSaving.value = false
    }
  }

  function closeConfigText(): void {
    if (configTextSaving.value) return
    configTextOpen.value = false
    configTextError.value = ''
  }

  useEscape(() => configTextOpen.value, closeConfigText)
  /* 模态预览的焦点/滚动（2026-12-08）：本抽屉没有独立的遮罩层可挂 useMaskClose，
     但既是模态就该有焦点陷阱与背景锁滚。面板节点由 AdminDetailDrawer 暴露，这里取它。 */
  const configTextDrawerRef = ref<{ panelEl?: HTMLElement | null } | null>(null)
  const configTextPanelEl = computed<HTMLElement | null>(() => configTextDrawerRef.value?.panelEl ?? null)
  useOverlay(configTextOpen, configTextPanelEl)

  async function copyConfigText(): Promise<void> {
    if (!configTextDraft.value.trim()) return
    const ok = await copyText(configTextDraft.value)
    if (ok) toast.success('YAML 已复制')
    else toast.error('复制失败，请手动选中文本复制')
  }

  return {
    configTextOpen,
    configTextDraft,
    configTextError,
    configTextLoading,
    configTextSaving,
    configTextDirty,
    yamlStatusClass,
    yamlStatusText,
    canApplyConfigText,
    configTextDrawerRef,
    onYamlTab,
    resetConfigText,
    openConfigText,
    applyConfigText,
    closeConfigText,
    copyConfigText,
  }
}
