<template>
  <!-- 虚拟学习者容量与实验环境：三项设置（最高 RPM / 最高并发 / 日期模拟）。
       卡片外壳与「保存」由宿主承担——三项是同一份设置接口，分开保存会让「改了两项只按一个」
       的另一项悄悄没生效，脏态也只跟着改过的那一项走。 -->
  <div class="vl-settings">
    <p class="vl-settings__intro" title="出站速率、自动运行并发与模拟日历。保存后对下一次运行生效，不影响真实学习者。">只作用于虚拟学习者跑批</p>
    <div class="vl-settings__limits">
    <div class="vl-settings__block">
      <div class="vl-settings__label">最高 RPM</div>
      <div class="vl-settings__row">
        <input
          v-model.number="rpmInput"
          type="number"
          min="0"
          max="100000"
          step="10"
          class="mk-field__input vl-rpm__input"
          aria-label="虚拟学习者最高出站 RPM"
          :disabled="loadFailed"
          @input="rpmDirty = true"
        />
        <span class="vl-rpm__unit">次 / 分 · 0 = 不限</span>
        <span class="vl-settings__read">{{ rpmReadout }}</span>
      </div>
    </div>

    <div class="vl-settings__block">
      <div class="vl-settings__label">最高并发</div>
      <div class="vl-settings__row">
        <input
          v-model.number="concurrencyInput"
          type="number"
          min="1"
          max="200"
          step="1"
          class="mk-field__input vl-rpm__input"
          aria-label="自动运行最高并发上限"
          :disabled="loadFailed"
          @input="concurrencyDirty = true"
        />
        <span class="vl-rpm__unit">个会话 · 1–200</span>
        <span class="vl-settings__read">{{ concurrencyReadout }}</span>
      </div>
      <span class="vl-settings__blockhint">自动运行同时推进的会话数，超出的运行会排队。</span>
    </div>
    </div>
    <!-- 2026-10-28 用户「rpm 全站共享，虚拟学习者单独设置最高 rpm 就行了」：
         这里只是虚拟学习者自己的上限，不是全站额度——两者同时生效，说清免得被读成二选一。 -->
    <p class="vl-settings__hint">
      <a class="mk-link" href="/admin/system-settings?tab=api" title="实际调用仍占用「模型与接入」里的全站 RPM 共享额度；这里是虚拟学习者自己的上限，两者同时生效">查看全站额度 →</a>
    </p>

    <!-- 日期模拟默认收起：它是一整套模拟日历（每天几节、每周几天、上课星期…），
         展开后比整张卡其余内容加起来还高。 -->
    <details class="vl-settings__block vl-settings__date">
      <summary class="vl-settings__summary">
        <span class="vl-settings__label">日期模拟</span>
        <span class="vl-settings__summary-meta">{{ dayEnabled ? '已开启 · 跑批按模拟日历推进' : '已关闭 · 跑批按真实时间' }}</span>
      </summary>
      <SimulatedDaySettings
        ref="dayRef"
        managed
        @enabled="dayEnabled = $event"
        @dirty="dayDirty = $event"
        @failed="dayLoadFailed = $event"
      />
    </details>

    <p v-if="failed" class="vl-rpm__failed" role="alert">设置未加载，保存已禁用（请刷新重试）</p>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { adminVirtualLearnersApi } from '@/api/adminApi'
import { toast } from '@/utils/toast'
import { errMsg } from './live'
import SimulatedDaySettings from './SimulatedDaySettings.vue'

const props = withDefaults(defineProps<{
  /** 自动运行并发读数（used/limit/queued）：与最高并发输入行同源 */
  concurrency?: { used: number; limit: number; queued: number }
  concurrencyUnavailable?: boolean
  /** 最高出站速率读数（在途 / 排队） */
  rpm?: { inFlight: number; queued: number; rpm: number }
  rpmSavedLimit?: number
  rpmUnavailable?: boolean
}>(), {
  concurrency: () => ({ used: 0, limit: 0, queued: 0 }),
  concurrencyUnavailable: false,
  rpm: () => ({ inFlight: 0, queued: 0, rpm: 0 }),
  rpmSavedLimit: 0,
  rpmUnavailable: false
})

const emit = defineEmits<{
  (e: 'dirty', v: boolean): void
  (e: 'saving', v: boolean): void
  (e: 'failed', v: boolean): void
}>()

/* 最高 RPM（0 = 不限）：与全站共享 RPM 是两条同时生效的上限 */
const rpmInput = ref(0)
const rpmDirty = ref(false)
/* 最高并发（自动运行全局并发上限，1–200） */
const concurrencyInput = ref(1)
const concurrencyDirty = ref(false)
/** 设置未加载位：getVirtualLabSettings 失败时置位——写控件禁用，禁止拿初始值覆盖服务端配置 */
const loadFailed = ref(false)
const saving = ref(false)

const dayRef = ref<InstanceType<typeof SimulatedDaySettings> | null>(null)
const dayEnabled = ref(false)
const dayDirty = ref(false)
const dayLoadFailed = ref(false)

const dirty = computed(() => rpmDirty.value || concurrencyDirty.value || dayDirty.value)
const failed = computed(() => loadFailed.value || dayLoadFailed.value)

/* 读数与上限输入行同源：输入框里的值就是上限，在途 / 排队挂在右侧 */
const rpmReadout = computed(() => {
  if (props.rpmUnavailable) return '读数不可用'
  const cap = props.rpmSavedLimit > 0 ? `${props.rpmSavedLimit}/分` : '不限'
  const queued = props.rpm.queued > 0 ? ` · 排队 ${props.rpm.queued}` : ''
  return `在途 ${props.rpm.inFlight} / 上限 ${cap}${queued}`
})
const concurrencyReadout = computed(() => {
  if (props.concurrencyUnavailable) return '读数不可用'
  const c = props.concurrency
  const full = c.used >= c.limit ? ' · 已满' : ''
  const queued = c.queued > 0 ? ` · 排队 ${c.queued}` : ''
  return `在跑 ${c.used} / 上限 ${c.limit}${full}${queued}`
})

watch(dirty, (v) => emit('dirty', v), { immediate: true })
watch(failed, (v) => emit('failed', v), { immediate: true })

async function loadSettings() {
  try {
    const res = await adminVirtualLearnersApi.getVirtualLabSettings()
    const s = res.data?.data?.settings ?? {}
    const rpm = Math.max(0, Number(s.virtualLearnerRpmLimit ?? 0) || 0)
    if (!rpmDirty.value) rpmInput.value = rpm
    const limit = Math.max(1, Number(s.autopilotConcurrencyLimit ?? 1))
    if (!concurrencyDirty.value) concurrencyInput.value = limit
    loadFailed.value = false
  } catch {
    /* 保留上次值（若有）；首访失败置失败位，控件不把「没拉到」当默认值覆盖服务端 */
    loadFailed.value = true
  }
}

/** 三项一次提交：改了两项却只按一个保存的另一项，不会留在未生效状态 */
async function save() {
  if (saving.value || !dirty.value || failed.value) return
  const rpmValue = Math.max(0, Math.min(100000, Math.round(Number(rpmInput.value) || 0)))
  const limitValue = Math.max(1, Math.min(200, Math.round(Number(concurrencyInput.value) || 1)))
  rpmInput.value = rpmValue
  concurrencyInput.value = limitValue
  saving.value = true
  emit('saving', true)
  try {
    const res = await adminVirtualLearnersApi.updateVirtualLabSettings({
      virtualLearnerRpmLimit: rpmValue,
      autopilotConcurrencyLimit: limitValue,
      dateSimulation: dayRef.value?.payload()
    })
    rpmDirty.value = false
    concurrencyDirty.value = false
    const saved = res.data?.data?.settings?.dateSimulation
    dayRef.value?.markSaved(saved)
    toast.success('容量与实验环境已保存')
  } catch (e) {
    toast.error(errMsg(e) || '保存失败')
  } finally {
    saving.value = false
    emit('saving', false)
  }
}

defineExpose({ save })

onMounted(() => {
  void loadSettings()
})
</script>

<style scoped>
/* 两项设置内联进宿主的「调用参数」栅格：自身不再有卡片边框，节奏交由宿主的 ac-group 承担 */
/* 2026-10-26：设置改为在右侧抽屉里呈现（原先占列表下方整行）。抽屉内宽足够，
   两条上限并排两列，不再各占一行、右侧留一大片空；窄容器回单列。
   容器查询而不是媒体查询：抽屉宽 560px，与视口宽无关。 */
.vl-settings {
  display: grid;
  gap: var(--wf-space-3);
  container-type: inline-size;
}
.vl-settings__limits {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--wf-space-3) var(--wf-space-4);
}
@container (max-width: 380px) {
  .vl-settings__limits { grid-template-columns: minmax(0, 1fr); }
}
.vl-settings__block { display: grid; gap: var(--wf-space-2); min-width: 0; align-content: start; }
.vl-settings__label { font-size: var(--mk-fs-micro); font-weight: 700; color: var(--mk-muted); }
/* 可折叠的日期模拟：summary 承担段标题，右侧给一个展开提示 */
.vl-settings__date { gap: var(--wf-space-2); }
.vl-settings__summary { display: flex; align-items: center; gap: var(--wf-space-2); cursor: pointer; list-style: none; }
.vl-settings__summary::-webkit-details-marker { display: none; }
.vl-settings__summary::before { content: '▸'; color: var(--mk-faint); }
.vl-settings__date[open] .vl-settings__summary::before { content: '▾'; }
.vl-settings__row { display: flex; align-items: center; gap: var(--wf-space-2); flex-wrap: wrap; }
.vl-rpm__input { width: 84px; }
.vl-rpm__unit {
  font-size: var(--mk-fs-micro);
  color: var(--mk-faint);
  white-space: nowrap;
}
/* 读数：数字等宽，与输入框同一行 */
.vl-settings__read {
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
/* 与全站共享额度的关系：一句小字，不另开一组设置 */
.vl-settings__hint {
  margin: 0;
  font-size: var(--mk-fs-micro);
  line-height: 1.5;
  color: var(--mk-faint);
}
/* 设置未加载提示（#59）：失败态红字，与「未保存」脏态区分 */
.vl-rpm__failed {
  margin: 0;
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  color: var(--mk-red);
}
/* 抽屉不是表单墙：先一句说明这张卡管什么，再把每个上限的影响写在字段下面 */
.vl-settings__intro {
  margin: 0;
  font-size: var(--mk-fs-micro);
  line-height: 1.6;
  color: var(--mk-muted);
}
.vl-settings__blockhint {
  font-size: var(--mk-fs-micro);
  line-height: 1.45;
  color: var(--mk-faint);
}
.vl-settings__summary-meta {
  margin-left: auto;
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
  white-space: nowrap;
}
</style>
