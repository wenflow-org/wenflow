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
      <!-- 选卡步要展示 100+ 张卡的检索列表，720px 宽的 --wide 档偏窄（每行信息挤成两行）；
           这里按 picker 步单独加宽到 760px，选故事步仍走 --wide。 -->
      <div
        ref="panelRef"
        class="mk-modal__panel"
        :class="pickerStep ? 'cdd-panel--picker' : 'mk-modal__panel--wide'"
        role="dialog"
        aria-label="派生学习者"
      >
        <div class="mk-modal__head">
          <!-- 2026-11-11（困惑测试 #43）：入口叫「从卡库派生」，弹层原名「创建虚拟学习者」；
               加上派生路径，三处入口仍共用同一弹层。 -->
          <h3 class="mk-modal__title">{{ pickerStep ? '派生学习者 · 选择身份卡' : '派生学习者' }}</h3>
          <button type="button" class="mk-modal__close" aria-label="关闭" @click="close"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" style="display:block"><path d="M18 6 6 18M6 6l12 12" /></svg></button>
        </div>

        <div class="mk-modal__body">
          <!-- 选卡步：只有 openPicker 进来才有。
               2026-10-31 二轮评审 P1：只列 2 字人名没法区分卡——人名右侧跟卡面目标摘要（浅灰小字）。 -->
          <template v-if="pickerStep">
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
              <li v-for="c in filteredPickerCards" :key="c.profileId" class="cdd-card">
                <label class="cdd-card__row">
                  <!-- 勾选框：固定不收缩、与首行文字基线对齐（2026-12-04 排版修复：
                       此前复用 .mk-field--switch（grid + flex-wrap），文本一长整块折到勾选框下方） -->
                  <input
                    class="cdd-card__check"
                    type="checkbox"
                    :checked="pickerPicked.includes(c.profileId)"
                    @change="togglePickCard(c.profileId)"
                  />
                  <span class="cdd-card__body">
                    <!-- 第一行：左主标题（单行省略）/ 右侧中性软标签 + 等宽卡号（禁止断词） -->
                    <span class="cdd-card__line">
                      <span class="cdd-card__title" :title="pickerTitle(c)">{{ pickerTitle(c) }}</span>
                      <span class="cdd-card__meta">
                        <span v-if="pickerBadgeFor(c)" class="cdd-card__badge">{{ pickerBadgeFor(c) }}</span>
                        <span v-if="pickerKey(c)" class="cdd-card__key mono" :title="c.cardKey">{{ pickerKey(c) }}</span>
                      </span>
                    </span>
                    <!-- 第二行：目标描述（中性灰，两行截断） -->
                    <span v-if="pickerSummary(c)" class="cdd-card__summary" :title="pickerSummary(c)">{{ pickerSummary(c) }}</span>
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
                <p v-if="!g.tasks.length" class="mk-empty--line">这张卡没有故事。</p>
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
                  placeholder="如：批次 A / 实验目的"
                />
              </label>

              <div v-if="failed.length" class="cdd-failed" role="alert">
                <strong>有 {{ failed.length }} 张卡没派生成功</strong>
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
            v-if="!pickerStep && pickerCards.length"
            type="button"
            class="mk-btn"
            :disabled="busy || loading"
            @click="backToPicker"
          >上一步</button>
          <button
            v-if="pickerStep"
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
            {{ busy ? '派生中…' : `派生 ${derivable.length} 个学习者` }}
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
import { cardTier, compareTier, tierLabel } from './cardDisplay'
import { pickerTitle, pickerSummary, pickerBadge as pickerBadgeModel, pickerKey, type PickerCard } from './cardDeriveModel'
import { toast } from '@/utils/toast'

interface Task { id: string; title: string; opening: string | null }
interface TaskGroup { profileId: string; name: string; tasks: Task[] }
interface CreatedItem { profileId: string; userId: string; name: string; cardKey: string; taskCount: number }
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
/** 显式选卡步：第 2 步（选故事）也保留 pickerCards 作为「能回上一步」的凭据 */
const pickerStep = ref(false)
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
  const tiers = [...new Set(pickerCards.value.map((c) => String(c.tier || '').trim() || cardTier(c.tags || [], c.cardKey || '')).filter(Boolean))].sort(compareTier)
  return [
    { value: '', label: '全部档位' },
    ...tiers.map((t) => ({ value: t, label: tierLabel(t) }))
  ]
})
const filteredPickerCards = computed(() => {
  const kw = pickerKeyword.value.trim().toLowerCase()
  return pickerCards.value.filter((c) => {
    if (pickerSource.value && pickerSourceKey(c) !== pickerSource.value) return false
    if (pickerTier.value && (String(c.tier || '').trim() || cardTier(c.tags || [], c.cardKey || '')) !== pickerTier.value) return false
    if (!kw) return true
    return [c.name, c.profileId, c.goal, c.summary, c.cardKey]
      .filter(Boolean)
      .some((v) => String(v).toLowerCase().includes(kw))
  })
})
function pickerBadgeFor(c: PickerCard) { return pickerBadgeModel(c, pickerSourceLabel) }
/** 至少留了 1 个任务的卡才会被创建（0 任务的卡后端也会拒，挡在前面省一轮往返） */
const derivable = computed(() => groups.value.filter((g) => pickedCount(g.profileId) > 0))
const footNote = computed(() => (pickerStep.value ? '' : derivable.value.length ? '' : '每张卡至少要留下 1 个故事'))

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
  /* 回上一步再前进时：已加载过故事的卡沿用原来的勾选（只去掉已不存在的任务）；
     第一次加载 / 新加进来的卡才默认全选。此前这里无条件重建成「全选」，
     用户在第 2 步取消过的故事一回退就丢。 */
  const previousGroups = new Map(groups.value.map((g) => [g.profileId, g]))
  const previousPicked = picked.value
  loading.value = true
  error.value = ''
  try {
    const res = await adminVirtualLearnersApi.cardsTasks(ids)
    const d = (res.data?.data ?? res.data) as { groups: TaskGroup[] }
    const next = d?.groups ?? []
    groups.value = next
    const map: Record<string, string[]> = {}
    for (const g of next) {
      const wasLoaded = (previousGroups.get(g.profileId)?.tasks.length ?? 0) > 0
      const prev = previousPicked[g.profileId]
      if (wasLoaded && Array.isArray(prev)) {
        const taskIds = new Set(g.tasks.map((t) => t.id))
        map[g.profileId] = prev.filter((id) => taskIds.has(id))
      } else {
        map[g.profileId] = g.tasks.map((t) => t.id)
      }
    }
    picked.value = map
  } catch (e) {
    error.value = errMsg(e) || '请检查网络后重试'
  } finally {
    loading.value = false
  }
}

function openWith(profileIds: string[]) {
  if (!profileIds.length) return
  pickerStep.value = false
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
  pickerStep.value = true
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
  /* 不调用会清空 pickerCards 的 openWith：候选卡/勾选/搜索要留到第 2 步，供「上一步」返回改选。 */
  pickerStep.value = false
  /* 已选过的卡复用现有分组与故事勾选；只有本次新加入的卡才去拉故事并默认全选。
     否则「上一步 → 下一步」会丢掉第 2 步里取消的勾选。 */
  const existing = new Map(groups.value.map((g) => [g.profileId, g]))
  const missing: string[] = []
  groups.value = pickerPicked.value.map((id) => {
    const g = existing.get(id)
    if (g) return g
    missing.push(id)
    return { profileId: id, name: id, tasks: [] }
  })
  const nextPicked: Record<string, string[]> = {}
  for (const id of pickerPicked.value) {
    if (picked.value[id]) nextPicked[id] = picked.value[id]
  }
  picked.value = nextPicked
  failed.value = []
  open.value = true
  if (missing.length) void load()
}

function backToPicker() {
  if (busy.value || loading.value || !pickerCards.value.length) return
  pickerStep.value = true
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
    toast.error(errMsg(e) || '派生失败')
  } finally {
    busy.value = false
  }
}

defineExpose({ openWith, openPicker })
</script>

<style scoped>
/* 选卡步的面板宽度（2026-12-04 排版修复）：720px 宽时「标题 + 档位 + 卡号」正好挤爆，
   每行被迫折成两段。760px 下 100+ 张卡的检索列表一行能读全，一次约可见 7–8 条。 */
.cdd-panel--picker {
  width: min(760px, 100%);
}
@media (min-width: 1440px) {
  .cdd-panel--picker { width: min(820px, 100%); }
}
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
  gap: var(--wf-space-2);
  margin-bottom: 8px;
}
.cdd-picker-bar > .mk-search { flex: 1 1 240px; min-width: 0; }
.cdd-picker-bar :deep(.mk-filter__input) { width: 100%; max-width: none; }
.cdd-picker__meta { flex: none; font-size: var(--mk-fs-micro); color: var(--mk-muted); white-space: nowrap; }
.cdd-group {
  display: grid;
  gap: var(--wf-space-2);
  padding: 12px 14px;
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-lg);
  background: var(--mk-surface-2);
}
.cdd-group__head { display: flex; align-items: baseline; justify-content: space-between; gap: var(--wf-space-2); }
.cdd-group__name { font-size: var(--mk-fs-body); color: var(--mk-ink); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cdd-group__meta { font-size: var(--mk-fs-micro); color: var(--mk-muted); flex: none; }
.cdd-tasks { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--wf-space-2); }
.cdd-task { display: grid; gap: 2px; min-width: 0; }
.cdd-task__pick { align-items: flex-start; }
.cdd-task__pick input[type='checkbox'] { accent-color: var(--mk-blue, #2f6ae0); cursor: pointer; margin-top: 2px; flex: none; }
.cdd-task__title { font-size: var(--mk-fs-body); color: var(--mk-ink); line-height: 1.5; min-width: 0; }
.cdd-task__opening { margin: 0; padding-left: 26px; font-size: var(--mk-fs-micro); color: var(--mk-muted); line-height: 1.5; }
.cdd-failed { padding: 10px 12px; border-radius: var(--wf-radius-lg); background: var(--mk-red-bg, #fef2f2); color: var(--mk-red, #dc2626); font-size: var(--mk-fs-micro); }
.cdd-failed ul { margin: 4px 0 0; padding-left: 18px; }
.cdd-foot__note { font-size: var(--mk-fs-micro); color: var(--mk-muted); margin-right: auto; }
/* 选卡列表（2026-12-04 排版修复）
   此前是 <li> 里直接放 .mk-field--switch（grid，且带 flex-wrap: wrap）：
   文本一长，整块内容折到勾选框下方，勾选框孤零零悬在文字上方；列表 padding:0
   又让首项的勾选框顶边被滚动区切掉。现在改为「行容器 flex 两行」+ 行分隔线 + 悬停态。 */
.cdd-cards {
  list-style: none;
  margin: 0;
  /* 上下留 4px：滚动区首/末项的 1px 底边与勾选框不再贴边被裁 */
  padding: 4px 0;
  display: block;
  max-height: min(46vh, 420px);
  overflow-y: auto;
  overscroll-behavior: contain;
}
.cdd-card {
  border-bottom: 1px solid var(--mk-line);
}
.cdd-card:last-child { border-bottom: 0; }
.cdd-card__row {
  display: flex;
  align-items: flex-start;
  gap: var(--wf-space-3);
  padding: 10px 12px;
  cursor: pointer;
  border-radius: var(--wf-radius-sm);
  transition: background var(--wf-duration-fast) var(--wf-ease-out);
}
.cdd-card__row:hover { background: var(--mk-surface-2); }
/* 勾选框固定不收缩、与首行文字基线对齐（margin-top 补偿 13px 行的视觉中线） */
.cdd-card__check {
  flex: 0 0 auto;
  margin: 3px 0 0;
  accent-color: var(--mk-blue, #2f6ae0);
  cursor: pointer;
}
.cdd-card__body { display: grid; gap: 2px; min-width: 0; flex: 1 1 auto; }
/* 第一行：左标题吃满、右元信息不收缩 */
.cdd-card__line {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--wf-space-2);
  min-width: 0;
}
.cdd-card__title {
  font-size: var(--mk-fs-body);
  font-weight: 600;
  color: var(--mk-ink);
  line-height: 1.45;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.cdd-card__meta {
  display: flex;
  align-items: baseline;
  gap: var(--wf-space-2);
  flex: 0 0 auto;
  white-space: nowrap;
}
.cdd-card__badge { font-size: var(--mk-fs-micro); color: var(--mk-faint); }
/* 卡号：等宽 + 禁止断词（此前 golden-E10-excel-oneoff 会在连字符处被硬拆成两行） */
.cdd-card__key {
  font-size: var(--mk-fs-micro);
  color: var(--mk-faint);
  white-space: nowrap;
}
.cdd-card__summary {
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
  line-height: 1.5;
  /* 两行截断：目标句长短不一，最多两行，避免单条撑高整个列表 */
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
</style>
