<template>
  <!-- 从卡创建虚拟学习者（2026-10-16 用户拍板：卡库=身份池，卡是身份模板、虚拟学习者是由它创建的实例）。
       面板：逐卡列出它的任务（故事池），勾中的任务随身份一起带走；一张卡创建出 1 个虚拟学习者。
       两种打开方式：
       - openWith(profileIds)：卡已选定（卡库单卡 / 批量栏 / 卡详情）；
       - openPicker(cards)：先在本面板选卡（多选），下一步再选任务——虚拟学习者页的主操作
         用它，创建完人留在本页。
       部分失败不整体回滚——按 created/failed 分别汇报，与批量新建「投产半成不报成整单失败」同判例。 -->
  <Teleport v-if="open" to="body">
    <div ref="maskRef" class="mk-modal">
      <div ref="panelRef" class="mk-modal__panel mk-modal__panel--wide" role="dialog" aria-label="创建虚拟学习者">
        <div class="mk-modal__head">
          <!-- 2026-11-11（困惑测试 #43）：入口叫「从卡库派生」，弹层原名「创建虚拟学习者」；
               加上派生路径，三处入口仍共用同一弹层。 -->
          <h3 class="mk-modal__title">{{ pickerCards.length ? '从卡库派生 · 创建虚拟学习者' : '创建虚拟学习者' }}</h3>
          <button type="button" class="mk-modal__close" aria-label="关闭" @click="close">✕</button>
        </div>

        <div class="mk-modal__body">
          <!-- 选卡步：只有 openPicker 进来才有。
               2026-10-31 二轮评审 P1：只列 2 字人名没法区分卡——人名右侧跟卡面目标摘要（浅灰小字）。 -->
          <template v-if="pickerCards.length">
            <p class="cdd-lead">已选 {{ pickerPicked.length }} 张身份卡</p>
            <!-- 选卡搜索（M-4，2026-10-29 夜审）：卡库一次给全（实测 286+ 张），找特定卡
                 只能滚动长列表。按卡名 / 卡 id / 目标过滤，与卡库页同款搜索框与命中计数。 -->
            <div class="cdd-picker-bar">
              <MkFilterSearch v-model="pickerKeyword" placeholder="搜索名称 / 卡号 / 目标" />
              <!-- 来源 / 档位筛选（2026-12-01 走查）：选卡列表此前只有关键词，100+ 张卡时
                   无法像卡库页那样先收范围；选项只列墙上真实存在的值。 -->
              <MkSelect
                v-if="pickerSourceOptions.length > 1"
                v-model="pickerSource"
                :options="pickerSourceOptions"
                size="sm"
                borderless
                aria-label="按来源筛选"
              />
              <MkSelect
                v-if="pickerTierOptions.length > 1"
                v-model="pickerTier"
                :options="pickerTierOptions"
                size="sm"
                borderless
                aria-label="按档位筛选"
              />
              <span class="cdd-picker__meta">
                <template v-if="pickerFiltered">命中 {{ filteredPickerCards.length }} / 共 {{ pickerCards.length }} 张</template>
                <template v-else>共 {{ pickerCards.length }} 张</template>
              </span>
            </div>
            <MkEmptyState v-if="!filteredPickerCards.length" min title="没有命中的卡" />
            <ul v-else class="cdd-cards">
              <li v-for="c in filteredPickerCards" :key="c.profileId">
                <label class="mk-field mk-field--switch cdd-card__pick">
                  <input
                    type="checkbox"
                    :checked="pickerPicked.includes(c.profileId)"
                    @change="togglePickCard(c.profileId)"
                  />
                  <!-- 2026-11-11（困惑测试 #43）：合成卡 name 恒为「想解决 + goal」，原样并排印两遍
                       读作渲染错误；改走全站 cardDisplayTitle 去重，并把搜索承诺的卡号显示出来。 -->
                  <span class="cdd-task__title" :title="pickerTitle(c)">
                    {{ pickerTitle(c) }}
                    <span v-if="pickerSummary(c)" class="cdd-card__summary">{{ pickerSummary(c) }}</span>
                    <!-- 运营读得懂的识别信息：来源 + 档位；原始 vl- id / builtin 不上列表 -->
                    <span v-if="pickerBadge(c)" class="cdd-card__badge">{{ pickerBadge(c) }}</span>
                    <span v-if="pickerKey(c)" class="cdd-card__key mono">{{ pickerKey(c) }}</span>
                  </span>
                </label>
              </li>
            </ul>
          </template>

          <template v-else>
            <p class="cdd-lead">已选 {{ groups.length }} 张身份卡</p>

            <MkLoading v-if="loading" text="读取故事中…" min />
            <MkEmptyState
              v-else-if="error"
              tone="error"
              title="故事读取失败"
              :description="error"
              action-text="重试"
              :action-busy="loading"
              @action="load"
            />

            <template v-else>
              <div v-for="g in groups" :key="g.profileId" class="cdd-group">
                <div class="cdd-group__head">
                  <strong class="cdd-group__name">{{ g.name }}</strong>
                  <span class="cdd-group__meta">{{ pickedCount(g.profileId) }} / {{ g.tasks.length }} 个故事</span>
                </div>
                <p v-if="!g.tasks.length" class="mk-empty--line">这张卡没有故事，无法创建。</p>
                <ul v-else class="cdd-tasks">
                  <li v-for="t in g.tasks" :key="t.id" class="cdd-task">
                    <label class="mk-field mk-field--switch cdd-task__pick">
                      <input
                        type="checkbox"
                        :checked="isPicked(g.profileId, t.id)"
                        @change="toggle(g.profileId, t.id)"
                      />
                      <span class="cdd-task__title">{{ t.title }}</span>
                    </label>
                    <p v-if="t.opening" class="cdd-task__opening">「{{ t.opening }}」</p>
                  </li>
                </ul>
              </div>

              <label class="mk-field">
                <span class="mk-field__label">备注</span>
                <input
                  v-model="note"
                  class="mk-field__input"
                  placeholder="这批虚拟学习者的用途"
                />
              </label>

              <div v-if="failed.length" class="cdd-failed" role="alert">
                <strong>有 {{ failed.length }} 张卡没创建成功</strong>
                <ul>
                  <li v-for="f in failed" :key="f.profileId">{{ f.name }}：{{ f.reason }}</li>
                </ul>
              </div>
            </template>
          </template>
        </div>

        <div class="mk-modal__foot">
          <span class="cdd-foot__note">{{ footNote }}</span>
          <button type="button" class="mk-btn" :disabled="busy" @click="close">取消</button>
          <button
            v-if="pickerCards.length"
            type="button"
            class="mk-btn mk-btn--primary"
            :disabled="!pickerPicked.length"
            @click="confirmPick"
          >下一步：选故事</button>
          <button
            v-else
            type="button"
            class="mk-btn mk-btn--primary"
            :disabled="busy || loading || !derivable.length"
            @click="submit"
          >
            {{ busy ? '创建中…' : `创建 ${derivable.length} 个虚拟学习者` }}
          </button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
/** 卡→虚拟学习者创建面板。父组件经 ref 调 openWith(profileIds) / openPicker(cards) 打开；
 *  成功创建后 emit('created', created) 由父组件决定落点（卡库回刷卡墙、列表页回刷并高亮）。 */
import { computed, ref } from 'vue'
import MkLoading from '@/components/mk/MkLoading.vue'
import MkEmptyState from '@/components/mk/MkEmptyState.vue'
import MkFilterSearch from '@/components/mk/MkFilterSearch.vue'
import MkSelect from '@/components/mk/MkSelect.vue'
import { adminVirtualLearnersApi } from '@/api/adminApi'
import { errMsg, markVirtualsMutated } from './live'
import { useEscape } from './useEscape'
import { useMaskClose, useOverlay } from './useOverlay'
import { cardDisplayTitle, cardTier, compareTier, shortCardKey, tierLabel } from './cardDisplay'
import { isInternalTag, isPlaceholderCardKey } from './cardTags'
import { plainMathText } from './plainText'
import { toast } from '@/utils/toast'

interface Task { id: string; title: string; opening: string | null }
interface TaskGroup { profileId: string; name: string; tasks: Task[] }
interface CreatedItem { profileId: string; userId: string; name: string; cardKey: string; taskCount: number }
/** 选卡候选项：带上卡库同一套来源 / 档位字段，列表才能像卡墙一样筛 */
interface PickerCard {
  profileId: string
  name: string
  goal?: string
  summary?: string
  cardKey?: string
  tags?: string[]
  preset?: boolean
  sourceKind?: string | null
}

const emit = defineEmits<{ (e: 'created', created: CreatedItem[]): void }>()

const open = ref(false)
const maskRef = ref<HTMLElement | null>(null)
const panelRef = ref<HTMLElement | null>(null)
const loading = ref(false)
const busy = ref(false)
const error = ref('')
const groups = ref<TaskGroup[]>([])
const failed = ref<Array<{ profileId: string; name: string; reason: string }>>([])
const note = ref('')
/** profileId → 勾中的任务 id（默认全选：一张卡的任务通常都要跑，取消个别才是少数派操作） */
const picked = ref<Record<string, string[]>>({})
/** 选卡步（openPicker 才有）：候选卡 + 已勾的卡 id（goal 供搜索命中，2026-10-29 M-4；summary = 卡面目标，跟人名一起展示——2026-10-31 三轮评审，与上游字段兼容并存） */
const pickerCards = ref<PickerCard[]>([])
const pickerPicked = ref<string[]>([])
/** 选卡筛选：关键词 + 来源 + 档位（与卡库页同一组口径，2026-12-01） */
const pickerKeyword = ref('')
const pickerSource = ref('')
const pickerTier = ref('')
const pickerFiltered = computed(
  () => !!pickerKeyword.value.trim() || !!pickerSource.value || !!pickerTier.value
)
function pickerSourceKey(c: PickerCard): string {
  if (c.preset) return 'preset'
  if (c.sourceKind === 'web') return 'web'
  if (c.sourceKind === 'synthetic') return 'synthetic'
  return 'custom'
}
function pickerSourceLabel(c: PickerCard): string {
  const key = pickerSourceKey(c)
  return { preset: '预置', web: 'web', synthetic: '合成', custom: '自建' }[key] || key
}
const pickerSourceOptions = computed(() => {
  const keys = [...new Set(pickerCards.value.map(pickerSourceKey))]
  const labels: Record<string, string> = { preset: '预置', web: 'web', synthetic: '合成', custom: '自建' }
  return [{ value: '', label: '全部来源' }, ...keys.map((k) => ({ value: k, label: labels[k] || k }))]
})
const pickerTierOptions = computed(() => {
  const tiers = [...new Set(pickerCards.value.map((c) => cardTier(c.tags || [])).filter(Boolean))].sort(compareTier)
  return [
    { value: '', label: '全部档位' },
    ...tiers.map((t) => ({ value: t, label: tierLabel(t) }))
  ]
})
const filteredPickerCards = computed(() => {
  const kw = pickerKeyword.value.trim().toLowerCase()
  return pickerCards.value.filter((c) => {
    if (pickerSource.value && pickerSourceKey(c) !== pickerSource.value) return false
    if (pickerTier.value && cardTier(c.tags || []) !== pickerTier.value) return false
    if (!kw) return true
    return [c.name, c.profileId, c.goal, c.summary, c.cardKey]
      .filter(Boolean)
      .some((v) => String(v).toLowerCase().includes(kw))
  })
})
/** 选卡行标题：把「想解决 X」与 X 合并成一句（全站 cardDisplayTitle 口径） */
function pickerTitle(c: PickerCard) {
  return cardDisplayTitle(plainMathText(c.name), plainMathText(c.goal || c.summary || ''))
}
/** 灰字副行只在它与标题不是同一句时出现（否则就是同一句话印两遍） */
function pickerSummary(c: PickerCard) {
  const title = pickerTitle(c)
  const s = plainMathText(String(c.summary || c.goal || '').trim())
  return s && s !== title ? s : ''
}
/** 运营读得懂的来源 + 档位；不印内部枚举 */
function pickerBadge(c: PickerCard): string {
  const tier = cardTier(c.tags || [])
  return [pickerSourceLabel(c), tier ? tierLabel(tier) : ''].filter(Boolean).join(' · ')
}
/** 卡号只在真有识别度时显示：builtin / preset:… / hash:… / vl-<profileId 前缀> 都是开发态 */
function pickerKey(c: PickerCard): string {
  const key = String(c.cardKey || '').trim()
  if (!key || isPlaceholderCardKey(key) || isInternalTag(key)) return ''
  if (/^vl-[0-9a-z]{6,}$/i.test(key)) return ''
  return shortCardKey(key)
}

/** 至少留了 1 个任务的卡才会被创建（0 任务的卡后端也会拒，挡在前面省一轮往返） */
const derivable = computed(() => groups.value.filter((g) => pickedCount(g.profileId) > 0))
const footNote = computed(() => (pickerCards.value.length ? '' : derivable.value.length ? '' : '每张卡至少要留下 1 个故事'))

function isPicked(profileId: string, taskId: string): boolean {
  return (picked.value[profileId] || []).includes(taskId)
}
function pickedCount(profileId: string): number {
  return (picked.value[profileId] || []).length
}
function toggle(profileId: string, taskId: string) {
  const cur = picked.value[profileId] || []
  picked.value[profileId] = cur.includes(taskId) ? cur.filter((x) => x !== taskId) : [...cur, taskId]
}
function togglePickCard(profileId: string) {
  const i = pickerPicked.value.indexOf(profileId)
  if (i >= 0) pickerPicked.value.splice(i, 1)
  else pickerPicked.value.push(profileId)
}

async function load() {
  const ids = groups.value.map((g) => g.profileId)
  if (!ids.length) return
  loading.value = true
  error.value = ''
  try {
    const res = await adminVirtualLearnersApi.cardsTasks(ids)
    const d = (res.data?.data ?? res.data) as { groups: TaskGroup[] }
    const next = d?.groups ?? []
    groups.value = next
    // 勾选态按新任务清单重建（重试后任务可能变过，保留旧勾选会创建出对不上的任务）
    const map: Record<string, string[]> = {}
    for (const g of next) map[g.profileId] = g.tasks.map((t) => t.id)
    picked.value = map
  } catch (e) {
    error.value = errMsg(e) || '故事读取失败'
  } finally {
    loading.value = false
  }
}

function openWith(profileIds: string[]) {
  if (!profileIds.length) return
  pickerCards.value = []
  pickerPicked.value = []
  pickerKeyword.value = ''
  groups.value = profileIds.map((id) => ({ profileId: id, name: id, tasks: [] }))
  failed.value = []
  note.value = ''
  open.value = true
  void load()
}

/** 选卡 → 选任务：候选卡一次给全，勾中的卡进入下一步 */
function openPicker(cards: PickerCard[]) {
  if (!cards.length) return
  pickerCards.value = cards
  pickerPicked.value = []
  pickerKeyword.value = ''
  pickerSource.value = ''
  pickerTier.value = ''
  groups.value = []
  failed.value = []
  note.value = ''
  open.value = true
}

function confirmPick() {
  if (!pickerPicked.value.length) return
  openWith([...pickerPicked.value])
}

function close() {
  if (busy.value) return
  open.value = false
}

useEscape(() => open.value, close)
useOverlay(open, panelRef)
useMaskClose(maskRef, close)

async function submit() {
  const items = derivable.value.map((g) => ({ profileId: g.profileId, storyIds: picked.value[g.profileId] || [] }))
  if (!items.length) return
  busy.value = true
  failed.value = []
  try {
    const res = await adminVirtualLearnersApi.cardsClone(items, note.value.trim() || undefined)
    const d = (res.data?.data ?? res.data) as { created: CreatedItem[]; failed: Array<{ profileId: string; reason: string }> }
    const created = d?.created ?? []
    const rawFailed = d?.failed ?? []
    const nameOf = (pid: string) => groups.value.find((g) => g.profileId === pid)?.name || pid
    if (created.length) {
      // 虚拟学习者域多了一份 boot 快照之外的新实例：打变更时间戳，「虚拟学习者」列表
      // 挂载时据此单域重拉（M-6，2026-10-29 夜审），不吃旧数据
      markVirtualsMutated()
      emit('created', created)
    }
    if (rawFailed.length) {
      // 失败逐条留面板内（toast 一闪而过，哪张卡为什么失败要说清楚）
      failed.value = rawFailed.map((f) => ({ profileId: f.profileId, name: nameOf(f.profileId), reason: f.reason }))
      const kept = new Set(rawFailed.map((f) => f.profileId))
      groups.value = groups.value.filter((g) => kept.has(g.profileId))
    } else {
      open.value = false
    }
  } catch (e) {
    toast.error(errMsg(e) || '创建失败')
  } finally {
    busy.value = false
  }
}

defineExpose({ openWith, openPicker })
</script>

<style scoped>
.cdd-lead {
  margin: 0 0 4px;
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
  line-height: 1.6;
}
/* 选卡筛选行：搜索框吃满剩余宽度（此前 .mk-search 是 inline-flex，flex:1 只拉宽外壳，
   内部 input 仍缩在左侧，右侧留出一大片白）；来源/档位下拉与命中计数靠右。 */
.cdd-picker-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 8px;
}
.cdd-picker-bar > .mk-search { flex: 1 1 240px; min-width: 0; }
.cdd-picker-bar :deep(.mk-filter__input) { width: 100%; max-width: none; }
.cdd-picker__meta { flex: none; font-size: var(--mk-fs-micro); color: var(--mk-muted); white-space: nowrap; }
.cdd-group {
  display: grid;
  gap: 6px;
  padding: 12px 14px;
  border: 1px solid var(--mk-line);
  border-radius: var(--mk-radius-lg);
  background: var(--mk-surface-2);
}
.cdd-group__head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
.cdd-group__name { font-size: var(--mk-fs-body); color: var(--mk-ink); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cdd-group__meta { font-size: var(--mk-fs-micro); color: var(--mk-muted); flex: none; }
.cdd-tasks { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
.cdd-task { display: grid; gap: 2px; min-width: 0; }
.cdd-task__pick { align-items: flex-start; }
.cdd-task__pick input[type='checkbox'] { accent-color: var(--mk-blue, #2f6ae0); cursor: pointer; margin-top: 2px; flex: none; }
.cdd-task__title { font-size: var(--mk-fs-body); color: var(--mk-ink); line-height: 1.5; min-width: 0; }
.cdd-task__opening { margin: 0; padding-left: 26px; font-size: var(--mk-fs-micro); color: var(--mk-muted); line-height: 1.5; }
.cdd-failed { padding: 10px 12px; border-radius: var(--mk-radius-lg); background: var(--mk-red-bg, #fef2f2); color: var(--mk-red, #dc2626); font-size: var(--mk-fs-micro); }
.cdd-failed ul { margin: 4px 0 0; padding-left: 18px; }
.cdd-foot__note { font-size: var(--mk-fs-micro); color: var(--mk-muted); margin-right: auto; }
.cdd-cards { list-style: none; margin: 0; padding: 0; display: grid; gap: 4px; max-height: 320px; overflow-y: auto; }
.cdd-card__pick { align-items: flex-start; }
.cdd-card__pick input[type='checkbox'] { accent-color: var(--mk-blue, #2f6ae0); cursor: pointer; margin-top: 2px; flex: none; }
.cdd-card__summary { margin-left: 8px; font-size: var(--mk-fs-micro); color: var(--mk-muted); }
.cdd-card__badge { margin-left: 8px; font-size: var(--mk-fs-micro); color: var(--mk-faint); }
/* 卡号（2026-11-11 困惑测试 #43）：搜索承诺可按卡号命中，列表里必须看得到 */
.cdd-card__key { margin-left: 8px; font-size: var(--mk-fs-micro); color: var(--mk-faint); }
</style>
