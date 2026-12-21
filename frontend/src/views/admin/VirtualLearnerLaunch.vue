<template>
  <!-- 发起实验：角色详情与列表共用。多数画像只有 1–2 个故事，右侧抽屉大半屏是空的；
       2026-12-17 改为 680px 居中弹窗，故事摘要、运行流程与设置收在一列，底部两个出口说清去向。 -->
  <Teleport v-if="render" to="body">
  <div v-if="launchTarget" ref="launchMaskRef" class="mk-modal">
    <div ref="launchPanelRef" class="mk-modal__panel vl-launch" role="dialog" aria-modal="true" aria-label="发起实验">
      <div class="mk-modal__head">
        <h3 class="mk-modal__title">发起实验 · {{ launchTarget.name }}</h3>
        <button type="button" class="mk-modal__close" aria-label="关闭" @click="launchTarget = null"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" style="display:block"><path d="M18 6 6 18M6 6l12 12" /></svg></button>
      </div>
      <div class="mk-modal__body vl-launch__body">
        <p class="vl-launch__lead">选一个故事开始运行；开始后会自动推进，可随时在运行详情里暂停或继续。</p>
        <!-- 故事 ≤5 时直接平铺单选卡：标题 + 背景摘要 + 已跑次数，扫一眼就能定位。 -->
        <div
          v-if="launchStories.length && launchStories.length <= 5"
          class="vl-story-picker"
          role="radiogroup"
          aria-label="选择故事"
        >
          <button
            v-for="st in launchStories"
            :key="st.id"
            type="button"
            role="radio"
            class="vl-story-option"
            :class="{ 'is-selected': launchForm.storyId === st.id }"
            :aria-checked="launchForm.storyId === st.id"
            @click="launchForm.storyId = st.id"
          >
            <span class="vl-story-option__top">
              <strong>{{ st.title }}</strong>
              <span>{{ st.runCount ? `运行 ${st.runCount} 次` : '未运行' }}</span>
            </span>
            <span v-if="st.outline" class="vl-story-option__outline">{{ st.outline }}</span>
            <span class="vl-story-option__meta">{{ st.pathCount }} 条路径</span>
          </button>
        </div>
        <label v-else class="mk-field vl-launch-story">
          <span class="mk-field__label">选择故事 <em class="mk-field__req">必填</em></span>
          <MkSelect
            v-model="launchForm.storyId"
            :options="launchStoryOptions"
            :placeholder="launchStoryPlaceholder"
            :disabled="launchStoriesLoading"
            aria-label="选择故事"
            block
          />
        </label>

        <div class="vl-launch-plan" aria-label="本次运行流程">
          <span class="vl-launch-plan__label">本次运行</span>
          <span class="vl-launch-plan__steps">{{ planStepsText }}</span>
        </div>

        <details class="vl-launch-more">
          <summary>更多设置</summary>
          <!-- 单列：两列时短字段（运行模式）与长说明并排，另一列只剩一个下拉，
               上下永远对不齐（2026-12-05 走查）。 -->
          <div class="vl-launch-more__body">
            <label class="mk-field">
              <span class="mk-field__label">运行模式</span>
              <MkSelect
                v-model="launchForm.mode"
                :options="MODE_OPTIONS"
                aria-label="运行模式"
                block
              />
              <!-- 2026-12-10 起跑走查：评审报告只对全流程（blackbox-api）生成；
                   快速模拟跑完去报告页会 409「当前会话不是 blackbox-api 实验」。
                   在选档处直接写明报告可用性，避免跑完才发现入口是死的。 -->
              <span class="vl-launch-mode-hint">{{ launchForm.mode === 'assisted'
                ? '只跑目标 → 路径 → 课堂，不生成评审报告'
                : '含学习状态与复习；跑完可生成评审报告' }}</span>
            </label>
            <label class="mk-field">
              <span class="mk-field__label">对抗度</span>
              <MkSelect
                v-model="launchForm.friction"
                :options="FRICTION_OPTIONS"
                aria-label="对抗度"
                block
              />
            </label>
          </div>
        </details>
      </div>
      <div class="mk-modal__foot">
        <button
          type="button"
          class="mk-btn"
          :disabled="launchBusy || !launchForm.storyId"
          title="开始运行，但不打开运行详情；稍后可在「运行记录」查看"
          @click="startLaunch('background')"
        >{{ launchBusy && launchAction === 'background' ? '正在提交…' : '后台运行' }}</button>
        <button
          type="button"
          class="mk-btn mk-btn--primary"
          :disabled="launchBusy || !launchForm.storyId"
          title="开始运行，并打开运行详情查看实时进度"
          @click="startLaunch('cockpit')"
        >{{ launchBusy && launchAction === 'cockpit' ? '正在打开…' : '开始运行并查看' }}</button>
      </div>
    </div>
  </div>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { adminVirtualLearnersApi } from '@/api/adminApi'
import { errMsg, refreshLiveVirtuals } from './live'
import { openSubPage, isLive } from './store'
import { useEscape } from './useEscape'
import { useOverlay, useMaskClose } from './useOverlay'
import { toast } from '@/utils/toast'
import { FRICTION_OPTIONS, type FrictionBudget } from './vlab'
import MkSelect from '@/components/mk/MkSelect.vue'
import type { LaunchStory } from './virtualLearnersTypes'

type LaunchAction = 'cockpit' | 'background'

const MODE_OPTIONS = [
  { value: 'blackbox', label: '全流程模拟（推荐）' },
  { value: 'assisted', label: '快速模拟（单条路径）' }
] as const

/* render=false 时不渲染 Teleport（保持与拆分前一致的 tab 条件渲染语义），弹窗状态仍常驻 */
withDefaults(defineProps<{ render?: boolean }>(), { render: true })

/* 启动成功事件：父页面负责在 cockpit 档进入座舱；background 档留下刷新读数。 */
const emit = defineEmits<{ started: [session: Record<string, unknown>, action: LaunchAction] }>()

/** 启动目标（父页面行内「发起实验」按钮传入；只依赖 id/name/storyCount） */
interface LaunchTarget {
  id: string
  name: string
  storyCount: number
}

const launchTarget = ref<LaunchTarget | null>(null)
/** 两处入口（打开前/加载后）同一句提示，写成常量避免同文件复读 */
const NO_STORY_HINT = '还没有故事，先去画像页生成'
/** 分诊守门故事（triage / expectPlan=false）只用于评测，不生成学习路径；
 *  不能出现在普通「发起实验」里——否则用户会拿到一张「已完成但未生成路径」的空结果页。 */
const NO_RUNNABLE_STORY_HINT = '该学习者只有分诊评测故事，不会生成学习路径，不能作为普通实验运行'
function isRunnableStory(st: Record<string, unknown>): boolean {
  const gs = (st.goalSeed && typeof st.goalSeed === 'object' ? st.goalSeed : {}) as Record<string, unknown>
  return gs.expectPlan !== false
}
const launchForm = ref({
  storyId: '',
  mode: 'blackbox' as 'assisted' | 'blackbox',
  friction: 'normal' as FrictionBudget
})
const launchBusy = ref(false)
const launchAction = ref<LaunchAction>('cockpit')
const launchStoriesLoading = ref(false)
const launchStories = ref<LaunchStory[]>([])

/** 故事下拉选项：标签沿用原 option 文案（已生成路径数 / 是否运行过）。
 *  2026-11-02 评审 R2：原来写成「已生成 N 条路径（已运行 M 次）」，在 480px 弹窗里
 *  必被省略号吃掉后半句；压成短句后整条读全，下拉弹层也不再截断。 */
const launchStoryOptions = computed(() =>
  launchStories.value.map((st) => ({
    value: st.id,
    label: st.runCount
      ? `${st.title} · ${st.pathCount} 条路径 · 运行 ${st.runCount} 次`
      : `${st.title} · ${st.pathCount} 条路径 · 未运行`
  }))
)
/** 空值占位：加载中 / 待选 / 无故事三种状态（原 disabled option 的文案） */
const launchStoryPlaceholder = computed(() => {
  if (launchStoriesLoading.value) return '加载故事中…'
  return launchStories.value.length ? '请选择故事' : '暂无故事，请先在画像页生成'
})

/** 本次运行流程：与运行模式的执行范围同词，收起「更多设置」时也能看到将发生什么。 */
const planStepsText = computed(() =>
  launchForm.value.mode === 'assisted'
    ? '目标对话 → 路径规划 → 教学课堂（快速模拟，不生成评审报告）'
    : '目标对话 → 路径规划 → 教学课堂 → 课后评估 → 复习')

const launchPanelRef = ref<HTMLElement | null>(null)
const launchMaskRef = ref<HTMLElement | null>(null)
useOverlay(computed(() => !!launchTarget.value), launchPanelRef)
useMaskClose(launchMaskRef, () => { if (!launchBusy.value) launchTarget.value = null })
useEscape(() => !!launchTarget.value, () => { if (!launchBusy.value) launchTarget.value = null })

/** 父页面触发：加载故事并打开启动抽屉。presetStoryId 来自故事行「用此故事发起」。 */
async function open(s: LaunchTarget, presetStoryId = '') {
  if (s.storyCount === 0 && isLive.value) {
    toast.error(NO_STORY_HINT)
    openSubPage('virtual', s.id)
    return
  }
  launchTarget.value = s
  launchForm.value = { storyId: '', mode: 'blackbox', friction: 'normal' }
  launchStories.value = []
  launchStoriesLoading.value = true
  try {
    const res = await adminVirtualLearnersApi.getVirtualLearnerStories(s.id)
    const body = res.data?.data ?? res.data ?? {}
    const rawList = Array.isArray(body.stories) ? body.stories : []
    /* 2026-12-17：内置卡库曾把 4 张分诊哨兵（expectPlan=false）混进普通学习者。
       普通发起流程只展示可生成路径的学习故事；分诊样例仅留给 golden-eval 显式评测。 */
    const list = rawList.filter((st: Record<string, unknown>) => isRunnableStory(st))
    launchStories.value = list.map((st: Record<string, unknown>, index: number) => {
      const stats = (st.stats || {}) as Record<string, unknown>
      const latest = (st.latestRun || {}) as Record<string, unknown>
      const bindings = (latest.bindings || {}) as Record<string, unknown>
      return {
        id: String(st.storyId || st.id || st.key || `story-${index}`),
        title: String(st.storyTitle || st.title || `故事 ${index + 1}`),
        outline: String(st.storyOutline || st.outline || st.summary || st.description || ''),
        runCount: Number(stats.totalRuns ?? 0),
        pathCount: Number(stats.pathCount ?? 0),
        pathId: bindings.learningPathId ? String(bindings.learningPathId) : null
      }
    })
    if (!launchStories.value.length) {
      const triageOnly = rawList.length > 0
      toast.error(triageOnly ? NO_RUNNABLE_STORY_HINT : NO_STORY_HINT)
      launchTarget.value = null
      if (!triageOnly) openSubPage('virtual', s.id)
      return
    }
    const preset = launchStories.value.find((st) => st.id === presetStoryId)
    if (preset) launchForm.value.storyId = preset.id
    else if (launchStories.value.length === 1) launchForm.value.storyId = launchStories.value[0].id
  } catch (e) {
    toast.error(`加载故事失败：${errMsg(e)}`)
    launchTarget.value = null
  } finally {
    launchStoriesLoading.value = false
  }
}

async function startLaunch(action: LaunchAction) {
  const target = launchTarget.value
  if (!target || launchBusy.value) return
  if (!launchForm.value.storyId) {
    toast.error('请选择故事')
    return
  }
  launchBusy.value = true
  launchAction.value = action
  try {
    const payload = {
      storyId: launchForm.value.storyId,
      frictionBudget: launchForm.value.friction,
      /* 两档都直接开跑（2026-12-04 座舱盲盒修复）：此前「发起并进入座舱」传 off，
         会话建出来停在 created、没有驱动、日志空白，用户进座舱只能干等（吴之遥实证）。
         座舱现在有 暂停/继续/终止，进舱即跑才是「发起实验」的语义；
         想先看初始条件再手动启动的，用「后台自动运行」旁的手动入口。 */
      autopilot: 'final' as const
    }
    const res =
      launchForm.value.mode === 'blackbox'
        ? await adminVirtualLearnersApi.startBlackboxVirtualSession(target.id, payload)
        : await adminVirtualLearnersApi.startVirtualSession(target.id, payload)
    const session = res.data?.data ?? res.data ?? {}
    const storyTitle = launchStories.value.find((x) => x.id === launchForm.value.storyId)?.title || '故事'
    const autopilotState = String(session.autopilot || '')
    launchTarget.value = null
    if (action === 'cockpit') {
      if (autopilotState === 'queued') toast.success(`已发起「${storyTitle}」，自动运行名额已满，已排队；打开运行详情可看排队位次`)
      else if (autopilotState === 'failed') toast.warning(`已创建「${storyTitle}」，自动运行启动失败`)
      else toast.success(`已发起「${storyTitle}」，已开始运行，正在打开运行详情`)
    } else if (autopilotState === 'started') {
      toast.success(`已开始运行「${storyTitle}」`)
    } else if (autopilotState === 'queued') {
      toast.success(`自动运行名额已满，「${storyTitle}」已排队，轮到即自动运行`)
    } else if (autopilotState === 'failed') {
      toast.warning(`已创建「${storyTitle}」的会话，自动运行启动失败`)
    } else if (autopilotState === 'off') {
      toast.info(`已创建「${storyTitle}」的会话，尚未启动`)
    } else {
      toast.info(`已创建「${storyTitle}」的会话，未确认自动运行启动`)
    }
    emit('started', session, action)
    void refreshLiveVirtuals()
  } catch (e) {
    toast.error(`启动失败：${errMsg(e)}`)
  } finally {
    launchBusy.value = false
  }
}

defineExpose({ open })
</script>

<style scoped>
/* 居中弹窗：故事摘要、运行流程与更多设置在一列里自上而下读 */
.mk-modal__panel.vl-launch { width: min(680px, 100%); }
.vl-launch__body { gap: var(--wf-space-3); }
.vl-launch__lead { margin: 0; font-size: var(--mk-fs-micro); line-height: 1.65; color: var(--mk-muted); }
.vl-launch-plan { display: flex; align-items: baseline; gap: var(--wf-space-2); flex-wrap: wrap; padding: 10px 12px; border: 1px solid var(--mk-line); border-radius: var(--wf-radius-md); background: var(--mk-surface-2); }
.vl-launch-plan__label { flex: none; font-size: var(--mk-fs-micro); font-weight: 700; color: var(--mk-muted); }
.vl-launch-plan__steps { font-size: var(--mk-fs-micro); line-height: 1.6; color: var(--mk-ink); }
/* 必填标记走全局 .mk-field__req（原页内 .vl-req 蓝色是另一套「必填」语言） */
.vl-launch-story { min-width: 0; }
/* 故事标题是这条下拉的决策依据：弹层里允许折行读全，不做省略号截断 */
.vl-launch-story :deep(.mk-listbox-opt) { white-space: normal; }
.vl-launch-story :deep(.mk-listbox-opt__label) { overflow: visible; text-overflow: clip; }
/* 平铺故事单选（≤5 个）：一张卡只回答「哪个故事、跑过几次、讲什么」。 */
.vl-story-picker { display: grid; gap: var(--wf-space-2); }
.vl-story-option {
  display: grid;
  gap: var(--wf-space-1);
  width: 100%;
  padding: 10px 12px;
  text-align: left;
  font: inherit;
  color: var(--mk-ink);
  background: var(--mk-surface-2);
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-lg);
  cursor: pointer;
}
.vl-story-option:hover { background: var(--mk-hover-surface); }
.vl-story-option:focus-visible { outline: 2px solid var(--mk-blue); outline-offset: 1px; }
.vl-story-option.is-selected { border-color: var(--mk-blue); background: var(--mk-blue-bg); }
.vl-story-option__top { display: flex; align-items: baseline; justify-content: space-between; gap: var(--wf-space-2); }
.vl-story-option__top strong { min-width: 0; font-size: var(--mk-fs-body); }
.vl-story-option__top span,
.vl-story-option__meta { font-size: var(--mk-fs-micro); color: var(--mk-muted); white-space: nowrap; }
.vl-story-option__outline {
  font-size: var(--mk-fs-micro);
  line-height: 1.55;
  color: var(--mk-muted);
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
  overflow: hidden;
}
.vl-launch-more { margin-top: 0; }
.vl-launch-more > summary { cursor: pointer; font-size: var(--mk-fs-micro); color: var(--mk-muted); list-style: none; }
.vl-launch-more > summary::-webkit-details-marker { display: none; }
.vl-launch-more > summary::before { content: '▸'; margin-right: 6px; color: var(--mk-faint); }
.vl-launch-more[open] > summary::before { content: '▾'; }
.vl-launch-more__body { display: grid; gap: var(--wf-space-4); margin-top: 10px; align-items: start; }
.vl-launch-mode-hint { display: block; margin-top: 5px; font-size: var(--mk-fs-micro); line-height: 1.5; color: var(--mk-muted); }
</style>
