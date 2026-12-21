<template>
  <!-- 平台生产角色卡（卡库的第二个入卡口；2026-10-25 起这是本组件的唯一语境）。
       卡 = 身份模板，落库进身份池；虚拟学习者由卡库「选角 → 派生」产生，不在本表单里建。
       提交分两段：建卡入库（秒回、立即关窗）→ 服务端后台生成第一个故事（卡墙/详情轮询状态）。 -->
  <Teleport v-if="render" to="body">
  <div v-if="createOpen" ref="maskRef" class="mk-modal">
    <div ref="panelRef" class="mk-modal__panel" role="dialog" :aria-label="dialogTitle">
      <div class="mk-modal__head">
        <h3 class="mk-modal__title">{{ dialogTitle }}</h3>
        <button type="button" class="mk-modal__close" aria-label="关闭" @click="createOpen = false"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" style="display:block"><path d="M18 6 6 18M6 6l12 12" /></svg></button>
      </div>
      <div class="mk-modal__body">
        <!-- 生产只等建卡入库（秒回）；故事由服务端后台生成，弹窗在卡入库后立即关闭 -->
        <p v-if="creating" class="mk-alert mk-alert--info" role="status">正在建卡入库…</p>
        <label class="mk-field" :class="{ 'mk-field--error': errors.name }">
          <span class="mk-field__label">称呼 <em class="mk-field__req">必填</em></span>
          <input v-model="form.name" class="mk-field__input" placeholder="例如：焦虑的转行者 / 自由职业写作者" @input="errors.name = ''" />
          <span v-if="errors.name" class="mk-field__err">{{ errors.name }}</span>
        </label>
        <label class="mk-field" :class="{ 'mk-field--error': errors.story }">
          <span class="mk-field__label">人物背景 <em class="mk-field__req">必填</em></span>
          <textarea
            v-model="form.story"
            class="mk-field__textarea"
            placeholder="职业处境、性格与长期底色"
            title="写职业处境与长期底色，不写某一次学习事件"
            @input="errors.story = ''"
          ></textarea>
          <span class="mk-field__hint">{{ form.story.length }} 字</span>
          <span v-if="errors.story" class="mk-field__err">{{ errors.story }}</span>
        </label>
        <div v-if="isLive" class="vl-ai-row">
          <!-- 单选组语言（原型 .radio-row/.radio，index.html 323-325）：role=radio + aria-checked；
               视觉仍走全局 .mk-pill（描边胶囊 = 原型 .chip/.radio 同族），选中态由 aria-checked 承载语义 -->
          <div class="vl-sample-pills" role="radiogroup" aria-label="样本类型">
            <button
              type="button"
              class="mk-pill"
              role="radio"
              :class="{ 'mk-pill--active': sampleType === 'general' }"
              :aria-checked="sampleType === 'general'"
              @click="sampleType = 'general'"
            >通用</button>
            <button
              type="button"
              class="mk-pill"
              role="radio"
              :class="{ 'mk-pill--active': sampleType === 'student' }"
              :aria-checked="sampleType === 'student'"
              title="生成传统学生样本：学段/考试节点/学期节奏/家长与同伴环境"
              @click="sampleType = 'student'"
            >传统学生</button>
          </div>
          <button type="button" class="mk-btn mk-btn--ghost vl-ai" :disabled="personaBusy" @click="generatePersona">
            {{ personaBusy ? '生成身份中…' : 'AI 生成身份' }}
          </button>
        </div>
        <p v-if="personaSeed" class="mk-alert mk-alert--ok">{{ PERSONA_BACKFILLED_NOTE }}</p>
        <details class="vl-advanced">
          <summary title="不是某次故事的目标">{{ ASPIRATION_SUMMARY }}</summary>
          <label class="mk-field">
            <input
              v-model="form.aspiration"
              class="mk-field__input"
              aria-label="长期学习倾向"
              placeholder="例如：总想补职场工具"
              title="留空则由入库后的故事定义学习需求"
            />
          </label>
        </details>
      </div>
      <div class="mk-modal__foot">
        <button type="button" class="mk-btn" @click="createOpen = false">取消</button>
        <button type="button" class="mk-btn mk-btn--primary" :disabled="creating" @click="createSample">
          {{ creating ? '建卡中…' : '生产入库' }}
        </button>
      </div>
    </div>
  </div>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { adminVirtualLearnersApi } from '@/api/adminApi'
import { liveCreateVirtual, errMsg } from './live'
import { isLive, openSubPage } from './store'
import { useEscape } from './useEscape'
import { useOverlay, useMaskClose } from './useOverlay'
import { toast } from '@/utils/toast'

/* ---------- 文案单源（R6 同文件复读治理）：同一句用户可见文案只在此定义一次，模板就地引用 ---------- */
const PERSONA_BACKFILLED_NOTE = '已回填人设'
const ASPIRATION_SUMMARY = '长期学习倾向'

/* render=false 时不渲染 Teleport（保持与拆分前一致的 tab 条件渲染语义），弹窗状态仍常驻 */
withDefaults(defineProps<{ render?: boolean }>(), { render: true })
/* 本表单只做「平台生产角色卡」：建卡即入库 → 备好第一个故事 → 留库。
   虚拟学习者不再由这里建（2026-10-25 用户「不播种，都派生」）：卡库选角派生才是建实例的入口。 */
const emit = defineEmits<{ (e: 'produced', id: string): void }>()
const dialogTitle = '平台生产 · 角色卡'

/* 生产：人设优先（学习需求由故事产生，不在创建时必填） */
const createOpen = ref(false)
const creating = ref(false)
const form = ref({ name: '', story: '', aspiration: '' })
const errors = ref<{ name?: string; story?: string }>({})

function open() {
  form.value = { name: '', story: '', aspiration: '' }
  errors.value = {}
  personaSeed.value = null
  createOpen.value = true
}

/** 平台生产：只等建卡入库（秒回）；故事改为服务端后台生成，入库后立刻关窗交还页面。 */
async function createSample() {
  errors.value = {}
  if (!form.value.name.trim()) errors.value.name = '请输入称呼'
  // 2026-12-01：不再要求先凑满 20 字——建卡秒回、故事由后台生成，
  // 一句关键词也能先入库（人设细节可以之后再「AI 生成身份」补全）。
  if (form.value.story.trim().length < 6) errors.value.story = '至少 6 字'
  if (Object.keys(errors.value).length) return

  const name = form.value.name.trim()
  creating.value = true
  try {
    const createdId = await liveCreateVirtual({
      name,
      goal: form.value.aspiration.trim(),
      story: form.value.story.trim(),
      personaSeed: personaSeed.value || undefined
    })
    if (!createdId) {
      createOpen.value = false
      toast.success('角色卡已创建，列表刷新失败')
      return
    }

    // 卡已入库：立即关闭弹窗并把状态交还页面；首故事由服务端后台生成
    createOpen.value = false
    // 建卡这一段已结束：起故事任务可能还要等一会儿（最长 15s），不能让「建卡中」跟着挂到下一次开窗
    creating.value = false
    emit('produced', createdId)
    toast.success(`「${name}」已入库，正在后台生成首个故事`, 6000, {
      label: '查看卡片',
      onClick: () => openSubPage('card', createdId)
    })

    try {
      await adminVirtualLearnersApi.startVirtualLearnerStoryGeneration(
        createdId,
        sampleType.value === 'student' ? { sampleType: 'student' } : undefined
      )
      // 让卡墙立刻拿到 generating 状态，进入轮询
      emit('produced', createdId)
    } catch (e) {
      toast.error(`卡片已入库，后台故事启动失败：${errMsg(e)}`)
      emit('produced', createdId)
    }
  } catch (e) {
    toast.error(`生产失败：${errMsg(e)}`)
  } finally {
    creating.value = false
  }
}

/* AI 生成身份：skill:simulation-persona-designer（只做人设，不依赖学习目标、不写故事） */
const personaBusy = ref(false)
const personaSeed = ref<Record<string, unknown> | null>(null)
/** AI 生成身份的样本类型：general=自由生成 / student=传统学生（课纲/考试/学期节奏） */
const sampleType = ref<'general' | 'student'>('general')
async function generatePersona() {
  if (personaBusy.value) return
  personaBusy.value = true
  try {
    const res = await adminVirtualLearnersApi.generatePersona({
      ...(sampleType.value === 'student' ? { sampleType: 'student' } : {}),
      // 只把称呼与备注交给生成器；不能把当前「人物背景」当 background 传——
      // 后端的身份锚定会把模型生成的长背景覆盖回这行短文本（2026-12-01 实测）。
      existingPersonaSeed: {
        name: form.value.name.trim() || undefined,
        nameHint: form.value.name.trim() || undefined,
        notes: form.value.story.trim() || undefined
      }
    })
    const d = res.data?.data ?? res.data ?? {}
    const seed = (d.personaSeed || d.profile || d) as Record<string, unknown>
    if (!seed || typeof seed !== 'object') {
      toast.error('生成失败，请重试')
      return
    }
    personaSeed.value = seed
    const nameFromSeed = String(seed.name || seed.nameHint || seed.occupation || '').trim()
    if (nameFromSeed) form.value.name = nameFromSeed
    const scenarioCard = seed.scenarioCard && typeof seed.scenarioCard === 'object'
      ? seed.scenarioCard as Record<string, unknown>
      : {}
    const background = String(
      seed.background || scenarioCard.background || seed.corePersonality || seed.behavioralProfileSummary || ''
    ).trim()
    if (background) form.value.story = background
    toast.success('人设已回填')
  } catch (e) {
    toast.error(`生成失败：${errMsg(e)}`)
  } finally {
    personaBusy.value = false
  }
}

const panelRef = ref<HTMLElement | null>(null)
const maskRef = ref<HTMLElement | null>(null)
/** 只有「建卡中」不可关（入库结果未知）；卡入库后弹窗会立即自动关闭 */
const closable = () => !creating.value
useOverlay(computed(() => createOpen.value), panelRef)
useMaskClose(maskRef, () => { if (closable()) createOpen.value = false })
useEscape(() => createOpen.value, () => { if (closable()) createOpen.value = false })

defineExpose({ open })
</script>

<style scoped>
/* 步骤/人设成功提示走全局 .mk-alert mk-alert--info/--ok 语气，不再页内覆写底色 */
/* AI 生成身份行：样本类型 pills（全局 mk-pill 单选词汇）+ 触发钮 + 口径 hint */
.vl-ai-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--wf-space-2);
  margin: 2px 0 4px;
}
.vl-sample-pills {
  display: inline-flex;
  gap: var(--wf-space-1);
  flex: 0 0 auto;
}
.vl-ai { flex: 0 0 auto; }
/* 高级折叠区（可选字段）：描边浅底盒，色值走 token（暗色由 token 自适应，不再打补丁） */
.vl-advanced {
  margin-top: 4px;
  border-radius: var(--wf-radius-xl);
  border: 1px solid var(--mk-line);
  background: var(--mk-surface-2);
  padding: 8px 12px;
}
.vl-advanced summary {
  cursor: pointer;
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  color: var(--mk-muted);
  list-style: none;
}
.vl-advanced summary::-webkit-details-marker { display: none; }
.vl-advanced[open] summary { margin-bottom: 8px; }

@media (min-width: 2000px) {
  .vl-ai-row { gap: var(--wf-space-3); }
  .vl-advanced { padding: 10px 14px; }
  .vl-advanced[open] summary { margin-bottom: 9px; }
}
@media (min-width: 2800px) {
  .vl-ai-row { gap: var(--wf-space-4); }
  .vl-advanced { padding: 12px 17px; }
  .vl-advanced[open] summary { margin-bottom: 11px; }
}
@media (min-width: 3600px) {
  .vl-ai-row { gap: var(--wf-space-4); }
  .vl-advanced { padding: 14px 20px; }
  .vl-advanced summary { font-size: var(--mk-fs-body); }
  .vl-advanced[open] summary { margin-bottom: 13px; }
}
</style>
