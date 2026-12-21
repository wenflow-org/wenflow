<template>
  <!-- 卡库清理 / 清空卡表（2026-12-16）：按范围（全部无实例卡 / 旧版退场合成卡 / 合成卡 / 自建卡）
       先做干跑预览（区分「可安全清除」与「已有派生实例受保护」），确认后清除卡档案及 card-<profileId> 资料目录；
       可选清理后顺手同步当前内置卡库（一键完成旧卡表换血）。 -->
  <Teleport v-if="render" to="body">
    <div v-if="state.open" ref="maskRef" class="mk-modal">
      <div ref="panelRef" class="mk-modal__panel" role="dialog" aria-label="清理 / 清空卡库">
        <div class="mk-modal__head">
          <h3 class="mk-modal__title">清理 / 清空卡库</h3>
          <button type="button" class="mk-modal__close" aria-label="关闭" @click="close"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" style="display:block"><path d="M18 6 6 18M6 6l12 12" /></svg></button>
        </div>
        <div class="mk-modal__body">
          <p class="mk-alert mk-alert--info">
            只删除无账号的纯档案身份卡及随卡资料，不影响已派生的虚拟学习者实例；已有实例的身份卡会自动跳过保护。
          </p>

          <div class="clc-scopes" role="radiogroup" aria-label="清理范围">
            <label
              v-for="opt in SCOPE_OPTIONS"
              :key="opt.value"
              class="clc-scope"
              :class="{ 'is-active': state.scope === opt.value }"
            >
              <input
                v-model="state.scope"
                type="radio"
                :value="opt.value"
                :disabled="state.busy"
              />
              <span class="clc-scope__text">
                <strong>{{ opt.label }}</strong>
                <small>{{ opt.desc }}</small>
              </span>
            </label>
          </div>

          <p v-if="state.loading" class="clc-footnote">正在统计清理清单…</p>
          <p v-else-if="state.loadError" class="clc-footnote clc-footnote--error">
            预览加载失败：{{ state.loadError }}
          </p>
          <template v-else-if="preview">
            <p class="clc-summary">
              当前卡库共 <b>{{ preview.totalTemplateCards }}</b> 张身份卡，命中范围 <b>{{ preview.matchedCount }}</b> 张：
              可安全清除 <b>{{ preview.deletable.length }}</b> 张<template v-if="preview.protectedCards.length">，受实例保护跳过 <b>{{ preview.protectedCards.length }}</b> 张</template>。
            </p>
            <p v-if="preview.protectedCards.length" class="mk-alert mk-alert--warn clc-warn">
              有 {{ preview.protectedCards.length }} 张命中卡已有派生实例，默认跳过（若要彻底清除，请先到「虚拟学习者」列表删除对应实例）。
            </p>
            <div v-if="preview.deletable.length" class="clc-list">
              <div v-for="item in previewRows" :key="item.profileId" class="clc-item">
                <span class="clc-name" :title="item.name">{{ item.name }}</span>
                <span v-if="item.cardKey" class="mk-badge mk-badge--muted clc-key">{{ item.cardKey }}</span>
                <span class="clc-src">{{ item.sourceKind === 'synthetic' ? '合成' : '自建' }}</span>
              </div>
              <p v-if="preview.deletable.length > previewRows.length" class="clc-footnote">
                仅展示前 {{ previewRows.length }} 条，共可清除 {{ preview.deletable.length }} 张。
              </p>
            </div>
            <MkEmptyState
              v-else
              title="当前范围内没有可清除的身份卡"
              compact
            />

            <label
              v-if="preview.bundledAvailable && (state.scope === 'all' || state.scope === 'stale_bundled' || state.scope === 'synthetic')"
              class="clc-resync"
            >
              <input v-model="state.resyncAfter" type="checkbox" :disabled="state.busy" />
              <span>清理后立即覆盖同步当前内置卡库（{{ preview.bundledTotal }} 张）</span>
            </label>
          </template>
        </div>

        <div class="mk-modal__foot">
          <button type="button" class="mk-btn" :disabled="state.busy" @click="close">取消</button>
          <button
            type="button"
            class="mk-btn mk-btn--danger"
            :disabled="!canExecute || state.busy || state.loading || !!state.loadError"
            @click="confirmClear"
          >
            {{ state.busy ? '处理中…' : executeLabel }}
          </button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, reactive, ref, toRef, watch } from 'vue'
import { adminVirtualLearnersApi } from '@/api/adminApi'
import { errMsg } from './live'
import { askConfirm, doneConfirm, failConfirm } from './useConfirm'
import { toast } from '@/utils/toast'
import { useEscape } from './useEscape'
import { useMaskClose, useOverlay } from './useOverlay'
import MkEmptyState from '@/components/mk/MkEmptyState.vue'

export type CardCleanupScope = 'all' | 'synthetic' | 'custom' | 'stale_bundled'

interface ClearPreviewItem {
  profileId: string
  cardKey: string | null
  name: string
  sourceKind: string | null
  derivedCount: number
}

interface CardLibraryClearPreview {
  scope: CardCleanupScope
  totalTemplateCards: number
  matchedCount: number
  deletable: ClearPreviewItem[]
  protectedCards: ClearPreviewItem[]
  bundledAvailable: boolean
  bundledTotal: number
}

const SCOPE_OPTIONS: Array<{ value: CardCleanupScope; label: string; desc: string }> = [
  { value: 'all', label: '清空全部无实例卡', desc: '彻底清除卡库内全部未派生身份卡与随卡资料' },
  { value: 'stale_bundled', label: '仅清旧版已退场卡', desc: '仅删不在当前内置卡库中的历史合成卡，保留现行卡' },
  { value: 'synthetic', label: '仅清合成卡', desc: '清除全部合成来源身份卡，保留自建与导入卡' },
  { value: 'custom', label: '仅清自建 / 导入卡', desc: '清除手动创建与外部导入的身份卡，保留合成卡' },
]

withDefaults(defineProps<{ render?: boolean }>(), { render: true })
const emit = defineEmits<{ (e: 'done'): void }>()

const state = reactive({
  open: false,
  busy: false,
  loading: false,
  loadError: '',
  scope: 'all' as CardCleanupScope,
  resyncAfter: false,
})

const preview = ref<CardLibraryClearPreview | null>(null)
const previewRows = computed(() => (preview.value?.deletable || []).slice(0, 30))

const maskRef = ref<HTMLElement | null>(null)
const panelRef = ref<HTMLElement | null>(null)
const openRef = toRef(state, 'open')

function close(): void {
  if (state.busy) return
  state.open = false
}

useEscape(() => openRef.value, close)
useOverlay(openRef, panelRef)
useMaskClose(maskRef, close)

async function loadPreview(): Promise<void> {
  state.loading = true
  state.loadError = ''
  try {
    const res = await adminVirtualLearnersApi.cardsCleanupPreview(state.scope)
    preview.value = (res.data?.data ?? res.data ?? null) as CardLibraryClearPreview | null
  } catch (e) {
    preview.value = null
    state.loadError = errMsg(e) || '卡库预览失败'
  } finally {
    state.loading = false
  }
}

watch(() => state.scope, () => {
  if (state.open && !state.busy) void loadPreview()
})

function open(initialScope: CardCleanupScope = 'all', resyncDefault = false): void {
  state.scope = initialScope
  state.resyncAfter = resyncDefault
  state.busy = false
  state.loadError = ''
  preview.value = null
  state.open = true
  void loadPreview()
}

const canExecute = computed(() => {
  const delCount = preview.value?.deletable.length ?? 0
  return delCount > 0 || (state.resyncAfter && !!preview.value?.bundledAvailable)
})

const executeLabel = computed(() => {
  const n = preview.value?.deletable.length ?? 0
  if (state.resyncAfter) {
    return n > 0 ? `清除 ${n} 张并同步内置卡库` : '覆盖同步内置卡库'
  }
  return `清除 ${n} 张卡`
})

async function confirmClear(): Promise<void> {
  const p = preview.value
  if (!p || state.busy || !canExecute.value) return
  const n = p.deletable.length
  const scopeLabel = SCOPE_OPTIONS.find((x) => x.value === state.scope)?.label || state.scope
  const confirmVerb = state.resyncAfter ? (n > 0 ? '清理并同步' : '覆盖同步') : '清理'
  const ok = await askConfirm({
    title: scopeLabel,
    message: state.resyncAfter
      ? `将清除 ${n} 张无实例身份卡并覆盖刷新当前内置卡库（${p.bundledTotal} 张），被清除的档案与随卡资料不可撤销。`
      : `将清除 ${n} 张无实例身份卡。\n对应的档案与随卡资料会一并删除，不可撤销。`,
    confirmText: confirmVerb,
    danger: n > 0,
  })
  if (!ok) return

  state.busy = true
  try {
    let deletedCount = 0
    let skippedCount = 0
    if (n > 0) {
      const res = await adminVirtualLearnersApi.cardsCleanup(state.scope)
      const d = (res.data?.data ?? res.data ?? {}) as {
        deletedCount?: number
        skippedProtectedCount?: number
        errors?: Array<{ profileId: string; error: string }>
      }
      deletedCount = Number(d.deletedCount || 0)
      skippedCount = Number(d.skippedProtectedCount || 0)
      if (d.errors?.length) {
        toast.warning(`已清除 ${deletedCount} 张，${d.errors.length} 张失败`)
      }
    }

    if (state.resyncAfter && p.bundledAvailable) {
      const syncRes = await adminVirtualLearnersApi.cardsLibraryLoad({ update: true })
      const sd = (syncRes.data?.data ?? syncRes.data ?? {}) as {
        summary?: { created?: number; updated?: number; skipped?: number; failed?: number } | null
      }
      const ss = sd?.summary
      toast.success(
        `已清除 ${deletedCount} 张${skippedCount ? `（受保护跳过 ${skippedCount} 张）` : ''}；同步内置卡库：新增 ${ss?.created ?? 0} · 更新 ${ss?.updated ?? 0}`,
      )
    } else {
      toast.success(`已清除 ${deletedCount} 张身份卡${skippedCount ? `（已有派生实例跳过 ${skippedCount} 张）` : ''}`)
    }

    state.open = false
    emit('done')
    doneConfirm()
  } catch (e) {
    toast.error(`卡库清理失败：${errMsg(e)}`)
    failConfirm()
  } finally {
    state.busy = false
  }
}

defineExpose({ open })
</script>

<style scoped>
.clc-scopes {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--wf-space-2);
  margin-top: 10px;
}
.clc-scope {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 8px 10px;
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-lg);
  background: var(--mk-surface-2);
  cursor: pointer;
}
.clc-scope.is-active {
  border-color: var(--mk-blue);
  background: color-mix(in srgb, var(--mk-blue) 7%, var(--mk-surface));
}
.clc-scope input { margin-top: 3px; accent-color: var(--mk-blue); }
.clc-scope__text { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.clc-scope__text strong { font-size: var(--mk-fs-micro); color: var(--mk-ink); }
.clc-scope__text small { font-size: 11px; color: var(--mk-muted); line-height: 1.35; }
.clc-summary { margin: 12px 0 0; font-size: var(--mk-fs-micro); color: var(--mk-ink); }
.clc-warn { margin-top: 8px; }
.clc-list {
  display: flex;
  flex-direction: column;
  gap: var(--wf-space-1);
  max-height: 200px;
  overflow-y: auto;
  margin-top: 8px;
}
.clc-item {
  display: flex;
  align-items: center;
  gap: var(--wf-space-2);
  padding: 6px 10px;
  border-radius: var(--wf-radius-md);
  background: var(--mk-surface-2);
  border: 1px solid var(--mk-line);
  font-size: var(--mk-fs-micro);
}
.clc-name { font-weight: 600; color: var(--mk-ink); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.clc-key { flex: none; font-family: var(--mk-mono); }
.clc-src { margin-left: auto; flex: none; color: var(--mk-muted); }
.clc-resync {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 10px;
  font-size: var(--mk-fs-micro);
  color: var(--mk-ink);
  cursor: pointer;
}
.clc-resync input { accent-color: var(--mk-blue); }
.clc-footnote { margin: 8px 0 0; font-size: var(--mk-fs-micro); color: var(--mk-muted); }
.clc-footnote--error { color: var(--mk-red-text, #c23934); }
</style>
