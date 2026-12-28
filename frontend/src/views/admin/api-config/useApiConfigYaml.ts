import { computed, nextTick, ref, type ComputedRef, type Ref } from 'vue'
import { adminPlatformSettingsApi, adminModelProvidersApi, adminInfraModelsApi } from '@/api/adminApi'
import type { AdminReliabilitySettingsUpdateRequest } from '@wenflow/contracts'
import { errMsg, liveSaveApiConfig, liveSetDefaultModel, loadLiveData } from '../live'
import { useEscape } from '../useEscape'
import { useOverlay } from '../useOverlay'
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
  type YamlSnapshot,
} from './apiConfigYaml'

const CONFIG_TEXT_EMPTY = ''

export interface UseApiConfigYamlOptions {
  cfg: Ref<{ apiUrl?: string; defaultModel?: string; defaultEvaluationModel?: string } | null | undefined>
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
      defaultEvaluationModel: cfg.value?.defaultEvaluationModel ?? '',
      platformModels: [...(platform.models ?? [])],
      infra,
    }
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
    configTextSaving.value = true
    configTextError.value = ''
    const applied: string[] = []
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
        if (toAdd.length) await adminModelProvidersApi.addModels('platform', toAdd)
        for (const item of toUpdate) {
          const rest = { ...item.payload }
          delete rest.id
          await adminModelProvidersApi.updateModel('platform', item.id, rest)
        }
        for (const id of toRemove) {
          await adminModelProvidersApi.removeModel('platform', id)
        }
        const totalModelChanges = toAdd.length + toUpdate.length + toRemove.length
        if (totalModelChanges > 0) applied.push(`对话模型 ${totalModelChanges} 项`)
      }

      // 2. 主通道连接（地址 / 可选密钥）与默认模型
      const conn = doc.connection ?? {}
      const nextUrl = typeof conn.baseUrl === 'string' ? conn.baseUrl.trim() : snap.apiUrl
      const nextKey = typeof conn.apiKey === 'string' ? conn.apiKey.trim() : ''
      const nextDefault = typeof doc.defaultModel === 'string' && doc.defaultModel.trim() ? doc.defaultModel.trim() : snap.defaultModel
      const nextEval = typeof doc.defaultEvaluationModel === 'string' && doc.defaultEvaluationModel.trim()
        ? doc.defaultEvaluationModel.trim()
        : nextDefault
      const connChanged = nextUrl !== snap.apiUrl || Boolean(nextKey)
      const defaultChanged = nextDefault !== snap.defaultModel || nextEval !== snap.defaultEvaluationModel
      if (connChanged) {
        await liveSaveApiConfig({
          apiUrl: nextUrl,
          apiKey: nextKey,
          defaultModel: nextDefault,
          defaultEvaluationModel: nextEval,
        } as Parameters<typeof liveSaveApiConfig>[0])
        applied.push('主通道连接')
      } else if (defaultChanged) {
        await liveSetDefaultModel({ defaultModel: nextDefault })
        applied.push('默认模型')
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
        applied.push('向量/重排/决策配置')
      }

      await Promise.all([
        loadLiveData(),
        loadReliability(),
        refreshProviders(),
        refreshInfra(),
      ])
      await loadConfigTextSnapshot()
      toast.success(applied.length ? `YAML 配置已应用（${applied.join('、')}）` : '配置已是最新，无需更新')
    } catch (e) {
      configTextError.value = `应用失败：${errMsg(e)}`
      toast.error(`YAML 应用失败：${errMsg(e)}`)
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
