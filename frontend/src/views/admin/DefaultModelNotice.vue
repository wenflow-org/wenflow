<template>
  <!-- 默认模型不在已挂载模型列表中（SYS-01）：默认值来自 DB platform_api_configs.defaultModel，
       不会因为列表里没这一行而失效——未单独指定模型的 Skill 仍继承它。此处把「默认仍在生效」
       与「列表两行未使用」的口径一次讲清，并给出继承数量与下钻入口。 -->
  <div v-if="missing" class="mpp-orphan" role="status">
    <span class="mpp-orphan__icon" aria-hidden="true">!</span>
    <div class="mpp-orphan__body">
      <strong class="mpp-orphan__title" :title="orphanTitle">平台默认模型 <span class="mono">{{ defaultId }}</span> 不在下方模型列表中</strong>
      <p class="mpp-orphan__text">
        未单独指定模型的 Skill 仍继承它<template v-if="usageState === 'ready' && inherited > 0">，共 {{ inherited }} 个</template>。
      </p>
      <p v-if="usageState === 'ready' && (inherited > 0 || explicit > 0)" class="mpp-orphan__usage">
        <button
          v-if="inherited > 0"
          type="button"
          class="mk-link mpp-orphan__link"
          :title="`查看默认继承 ${defaultId} 的 Skill`"
          @click="emit('openSkills', defaultId)"
        >默认继承 {{ inherited }} 个 Skill →</button>
        <span v-if="inherited > 0 && explicit > 0" aria-hidden="true"> · </span>
        <span v-if="explicit > 0" class="mpp-orphan__explicit">另有 {{ explicit }} 个 Skill 显式指定它——该模型未挂载，调用会失败</span>
      </p>
      <p v-else-if="usageState === 'ready'" class="mpp-orphan__usage">当前没有 Skill 继承它。</p>
      <p v-else-if="usageState === 'loading'" class="mpp-orphan__usage">正在统计继承它的 Skill…</p>
      <p v-else class="mpp-orphan__usage">路由覆盖读取失败，暂无法统计继承数量（不影响默认继续生效）。</p>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { normalizeModelRef } from './modelRoutingUsage'

const props = withDefaults(defineProps<{
  defaultModel?: string
  modelIds?: string[]
  usageState?: 'loading' | 'ready' | 'failed'
  inherited?: number
  explicit?: number
}>(), {
  defaultModel: '',
  modelIds: () => [],
  usageState: 'loading',
  inherited: 0,
  explicit: 0,
})

const emit = defineEmits<{ openSkills: [modelId: string] }>()

/** 平台默认可能是裸 id，也可能是 platform/<id> 限定式；下钻与统计统一按裸 id。 */
const defaultId = computed(() => normalizeModelRef(props.defaultModel))
const missing = computed(() => {
  const raw = props.defaultModel.trim()
  if (!raw) return false
  return !props.modelIds.some((id) => id === raw || id === defaultId.value || `platform/${id}` === raw)
})
const hasList = computed(() => props.modelIds.length > 0)
/** 口径与操作步骤不再上屏（文案去噪）：保留在标题悬停里，页面只留「默认仍在生效 + 继承数量 + 下钻」。 */
const orphanTitle = computed(() => {
  const base = `平台默认模型 ${defaultId.value} 不在下方模型列表中`
  return hasList.value
    ? `${base}；下方「无 Skill 指定」仅表示没有 Skill 显式指定该模型（不等于不生效）；点任一行「设为默认」可把默认改回列表中的模型，或用「手动填写 ID」加入它。`
    : `${base}；可把它加入本页，或添加任一模型后设为默认。`
})
</script>

<style scoped>
.mpp-orphan {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid color-mix(in srgb, var(--mk-amber) 45%, var(--mk-line));
  border-radius: var(--wf-radius-lg);
  background: var(--mk-amber-bg);
  min-width: 0;
}
.mpp-orphan__icon {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  margin-top: 1px;
  border-radius: var(--wf-radius-pill);
  background: var(--mk-amber);
  color: var(--mk-surface);
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  line-height: 1;
}
.mpp-orphan__body { display: grid; gap: 3px; min-width: 0; }
.mpp-orphan__title { font-size: var(--mk-fs-body); color: var(--mk-ink); overflow-wrap: anywhere; }
.mpp-orphan__text { margin: 0; font-size: var(--mk-fs-micro); line-height: 1.55; color: var(--mk-muted); }
.mpp-orphan__usage { margin: 0; font-size: var(--mk-fs-micro); line-height: 1.5; color: var(--mk-muted); }
.mpp-orphan__link { font-size: var(--mk-fs-micro); }
.mpp-orphan__explicit { color: var(--mk-red); }
@media (max-width: 640px) {
  .mpp-orphan { padding: 8px 10px; }
}
</style>
