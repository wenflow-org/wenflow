<template>
  <!-- 试跑：输入 + 执行链路 + 输出。
       2026-11-06 整合：「当前生效 Prompt」搬进协议页签的查看态（那边已有全文与查看弹层），
       「最近调用」并入运行时页签（同批日志的列表与 KPI 同窗口，不再两处各取一份）——
       本页只负责「跑一次、看这次的结果」。 -->
  <div class="sdp-pane">
    <section class="mk-card">
      <div class="mk-card__head">
        <h3 class="mk-card__title">试跑</h3>
        <div class="mk-card__head-right">
          <!-- 两档（2026-11-10 用户「提示词试跑挂在虚拟学习者列表不合适」）：
               直接跑一次给 JSON；或用人设模拟——那条入口原来在虚拟学习者行菜单里，
               测的其实是本页提示词，挪回提示词自己的页面。 -->
          <div v-if="supportsPersona" class="mk-seg" role="group" aria-label="试跑方式">
            <button type="button" class="mk-seg__item" :class="{ 'mk-seg__item--active': trialMode === 'manual' }" @click="trialMode = 'manual'">手动输入</button>
            <button type="button" class="mk-seg__item" :class="{ 'mk-seg__item--active': trialMode === 'persona' }" @click="trialMode = 'persona'">用人设模拟</button>
          </div>
          <!-- 「填入示例输入」（2026-11-08 用户「让管理员手写冷冰冰的 JSON 太难用了」）：
               骨架值全是类型占位（""/0/false），直接点上跑必然失败。这里按输入契约给一组
               能跑通的示例值，点一下即填好，随后可直接「开始试跑」。 -->
          <template v-if="trialMode === 'manual'">
            <button type="button" class="mk-link" :disabled="trialRunning" title="优先填入最近一次真实调用用过的输入。没有记录时重置为输入契约的必填骨架" @click="fillSampleInput">填入示例输入</button>
            <button type="button" class="mk-link" :disabled="!trialInput.trim() || trialRunning" @click="formatTrialJson">格式化</button>
            <!-- 按钮文案只由「是否真的在跑」决定（2026-11-08 用户截图里的「运行中…」是旧版把
                 disabled 误当 isRunning 的写法，本处已按 trialRunning 单一判据）。 -->
            <!-- 2026-11-11（困惑测试 #83）：主按钮无任何副作用说明，第一次不敢点。 -->
            <button
              type="button"
              class="mk-btn mk-btn--primary mk-btn--sm"
              :disabled="trialRunning"
              title="真实调用一次该 Skill 的当前生效模型配置（按模型单价计费）：结果会计入执行日志、调用统计与成功率。不改任何线上配置，也不计入虚拟学习者统计"
              @click="runTrial"
            >
              {{ trialRunning ? '运行中…' : '▶ 开始试跑' }}
            </button>
          </template>
        </div>
      </div>
      <!-- 临时参数覆盖（2026-12-03）：单 Skill 调参闭环——先改这一跑的参数看效果，
           不必先把线上配置改掉再改回来。空 = 继承线上，填了才随本次请求下发。 -->
      <div v-if="trialMode === 'manual'" class="sdp-trial__ov">
        <span class="sdp-trial__ovtitle">临时参数覆盖<em>仅本次试跑</em></span>
        <span class="sdp-trial__ovbase" :title="`线上生效：${onlineSummary}`">线上：{{ onlineSummary }}</span>
        <MkModelPicker
          v-model="ovModel"
          :options="pickerOptions"
          allow-inherit
          inherit-label="继承线上模型"
          compact
          class="sdp-trial__ovmodel"
          aria-label="临时模型"
        />
        <label class="sdp-trial__ovfield">
          温度
          <input v-model.number="ovTemperature" class="mk-input" type="number" min="0" max="2" step="0.1" placeholder="继承" />
        </label>
        <label class="sdp-trial__ovfield">
          maxTokens
          <input v-model.number="ovMaxTokens" class="mk-input" type="number" min="256" max="131072" step="256" placeholder="继承" />
        </label>
        <button v-if="hasOverride" type="button" class="mk-link" @click="resetOverrides">恢复继承</button>
      </div>
      <div v-if="trialMode === 'manual'" class="sdp-trial__body sdp-trial__grid">
        <div class="sdp-trial__col">
          <div class="sdp-trial__colhead">
            <h4>输入</h4>
            <span class="mk-card__meta">JSON · 按输入契约</span>
          </div>
          <!-- 试跑输入（JSON 语法高亮覆盖层） -->
          <div class="sdp-codehl sdp-codehl--json">
            <pre class="sdp-codehl__pre mono" aria-hidden="true"><code v-html="trialHighlighted"></code></pre>
            <textarea
              ref="trialTextareaRef"
              v-model="trialInput"
              class="sdp-json mono sdp-codehl__ta"
              rows="7"
              wrap="off"
              spellcheck="false"
              placeholder='{}'
              @input="syncTrialHlScroll()"
              @scroll="syncTrialHlScroll"
            ></textarea>
          </div>
          <!-- 默认载荷是按输入契约生成的骨架（值为类型示例），此前只有空白 JSON，读者不知道该填什么
               （2026-11-02 评审）。这里把契约里的输入字段列出来，并说明骨架各值的来处。 -->
          <p v-if="inputDecls.length" class="sdp-trial__decl">
            输入字段（仅含必填 {{ inputDecls.length }} 项，骨架只注入必填字段<template v-if="optionalInputCount > 0">。其余 {{ optionalInputCount }} 个可选字段见「指令与字段 → 输入契约」，可按契约自行添加</template>。值为类型示例）：
            <code v-for="d in inputDecls" :key="d.name" class="mono" :title="`${d.name}${d.type ? ': ' + d.type : ''}`">{{ d.name }}{{ d.type ? `: ${d.type}` : '' }}</code>
          </p>
          <p v-else class="sdp-trial__decl">该 Skill 的输入契约没有声明必填输入，可直接在编辑器里写任意 JSON。</p>
        </div>

        <div class="sdp-trial__col">
          <div class="sdp-trial__colhead">
            <h4>运行结果</h4>
            <!-- 成功/失败由下方 badge 承担：此前标题右侧再写一遍「成功」，同一屏两个成功 -->
            <span v-if="!trialResult" class="mk-card__meta">尚未运行</span>
          </div>
          <div v-if="trialResult" class="sdp-trial__meta">
            <span class="mk-badge" :class="trialResult.success ? 'mk-badge--ok' : 'mk-badge--bad'">
              {{ trialResult.success ? '成功' : '失败' }}
            </span>
            <span class="mk-badge mk-badge--muted">耗时 <b class="mono">{{ trialResult.duration ?? '—' }}ms</b></span>
            <span class="mk-badge mk-badge--muted">{{ trialResult.cached ? '缓存' : '实时' }}</span>
            <button type="button" class="mk-link" title="保留已填输入，仅清除本次运行结果" @click="clearTrial">清除结果</button>
          </div>
          <div v-if="trialError" class="mk-alert mk-alert--row" role="alert">
            <span class="mk-alert__msg">{{ trialError }}</span>
            <!-- P0 错误态：可读原因 + 重试入口（输入仍保留，重试即按同一载荷再跑一次） -->
            <button type="button" class="mk-alert__btn" :disabled="trialRunning" @click="runTrial">重试</button>
          </div>
          <pre v-if="trialOutputText" class="sdp-output mono">{{ trialOutputText }}</pre>
          <!-- 执行链路（原型 renderSkillDetail 2332-2335：OK/ERR pill + 步骤名 + ms）。
               真实试跑只回最终输出，无逐步链路 → 跑过显「仅返回最终输出」，未跑显占位 -->
          <div class="sdp-steps">
            <div class="mk-section__head">
              <h4>执行链路</h4>
              <span class="mk-card__meta">{{ trialSteps.length ? `${trialSteps.length} 步` : '—' }}</span>
            </div>
            <div v-for="(s, i) in trialSteps" :key="`${s.label}-${i}`" class="sdp-step">
              <span class="mk-badge" :class="s.ok ? 'mk-badge--ok' : 'mk-badge--bad'">{{ s.ok ? 'OK' : 'ERR' }}</span>
              <span class="sdp-step__label" :title="s.label">{{ s.label }}</span>
              <span class="mono sdp-step__ms">{{ s.ms != null ? `${s.ms} ms` : '—' }}</span>
            </div>
            <p v-if="!trialSteps.length" class="mk-empty--line" :title="trialResult ? '本次试跑仅返回最终输出' : '尚未试跑'">
              <!-- 2026-11-04 文案口径修复：原句「点「运行预览」后这里显示每一步的耗时。」是教用法式句式，
                   按既定口径只报状态（未运行过、无逐步明细），不教操作。 -->
              {{ trialResult ? '本次试跑仅返回最终输出，暂无逐步明细。' : '尚未运行过，暂无逐步明细。' }}
            </p>
          </div>
        </div>
      </div>
      <PersonaTrial v-else :skill-id="skillId" />
    </section>
  </div>
</template>

<script setup lang="ts">
/**
 * 试跑 tab：输入 + 执行链路 + 输出（只负责「跑一次」）。
 * 生效 Prompt 在协议页签的查看态，调用历史在运行时页签（2026-11-06 整合）。
 */
import { computed, ref, watch } from 'vue'
import hljs from 'highlight.js/lib/core'
import json from 'highlight.js/lib/languages/json'
import 'highlight.js/styles/github-dark.css'
import { adminPromptWorkbenchApi, adminSkillsApi } from '@/api/adminApi'
import MkModelPicker from '@/components/mk/MkModelPicker.vue'
import { useModelCatalog } from '@/composables/useModelCatalog'
import { toast } from '@/utils/toast'
import { errText, buildTrialInputFromContract, type TrialInputDecl } from './sdp-shared'
import PersonaTrial from './persona-trial.vue'

hljs.registerLanguage('json', json)

const props = defineProps<{
  skillId: string
  refreshTick: number
  /** 从「最近调用」载入的真实入参（token 变化即触发，避免同一条重复点击无反应） */
  seed?: { input: string; token: number } | null
}>()
const emit = defineEmits<{ (e: 'dirty', p: { dirty: boolean; label: string }): void }>()

/* 两档试跑：手动给 JSON / 用人设模拟（2026-11-10 从「虚拟学习者」行菜单迁入）。
   只有评测适配器认识的两个 Skill 才有第二档——其余 Skill 塞人设也跑不通。 */
const trialMode = ref<'manual' | 'persona'>('manual')
const supportsPersona = computed(() => ['goal-conversation', 'path-planning'].includes(props.skillId))

/* ---------- 试跑 ---------- */
/* 默认载荷由该 Skill 的输入契约（core.yaml inputs）生成，见 loadTrialDefault（#15）：
   此前硬编码 {"input": "用一句话介绍你自己"}，与契约不符的 Skill 点「运行预览」必然失败。 */
const EMPTY_TRIAL_INPUT = '{}'
const trialInput = ref(EMPTY_TRIAL_INPUT)
const trialRunning = ref(false)
const trialResult = ref<{ success?: boolean; duration?: number; cached?: boolean; output?: unknown; data?: unknown } | null>(null)
const trialError = ref('')

const trialOutputText = computed(() => {
  if (!trialResult.value) return ''
  const payload = trialResult.value.output ?? trialResult.value.data ?? trialResult.value
  return typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2)
})

function formatTrialJson() {
  try {
    trialInput.value = JSON.stringify(JSON.parse(trialInput.value), null, 2)
  } catch (e) {
    toast.error(`JSON 不合法：${errText(e)}`)
  }
}

function clearTrial() {
  trialResult.value = null
  trialError.value = ''
}

/** 填入示例输入（2026-11-08）：优先用该 Skill 最近一次成功真实调用的载荷——
    生产里真吃过的形状，粘进去就能跑；一条都没有时才回落契约骨架（并说明来历）。 */
async function fillSampleInput() {
  const id = props.skillId
  if (!id || trialRunning.value) return
  try {
    const res = await adminSkillsApi.getSampleInput(id)
    if (id !== props.skillId) return
    const sample = (res.data?.data ?? null) as { json?: string; origin?: string; calledAt?: string } | null
    if (sample?.json) {
      adoptTrialInput(sample.json)
      toast.success('已填入最近一次真实调用用过的输入')
      return
    }
    /* 无真实调用：回落契约骨架（与 loadTrialDefault 同一份）。
       2026-11-11（困惑测试 #84）：输入本来就已经是骨架时，重填同样的 44 字符让按钮读作坏了——
       不重写、只提示。 */
    const before = trialInput.value
    await loadTrialDefault(id)
    if (trialInput.value === before) {
      toast.info('当前输入已经是输入契约骨架（暂无真实调用示例），请按字段提示补全后再试跑')
      return
    }
    toast.info('该 Skill 暂无成功调用记录，已按输入契约填入骨架，请按其提示补全')
  } catch (e) {
    toast.error(`填入示例输入失败：${errText(e)}`)
  }
}

/** 执行链路（原型 vrow：OK/ERR pill + 步骤名 + ms）：testSkill 只回最终输出 → 多为空态，
    按原型口径防御式读 steps，后端补齐逐步链路后无需改渲染 */
interface TrialStep { label: string; ms?: number; ok: boolean }
const trialSteps = computed<TrialStep[]>(() => {
  const raw = (trialResult.value as Record<string, unknown> | null)?.steps
  if (!Array.isArray(raw)) return []
  return raw
    .map((s): TrialStep => {
      const o = (s || {}) as Record<string, unknown>
      const msRaw = o.ms ?? o.durationMs
      return {
        label: String(o.name ?? o.t ?? o.step ?? o.title ?? ''),
        ms: msRaw == null ? undefined : Number(msRaw),
        ok: o.ok !== false && o.success !== false && o.status !== 'error' && o.error == null
      }
    })
    .filter((s) => !!s.label)
})

async function runTrial() {
  const id = props.skillId
  let payload: unknown
  try {
    payload = JSON.parse(trialInput.value || '{}')
  } catch (e) {
    toast.error(`输入 JSON 不合法：${errText(e)}`)
    return
  }
  if (trialRunning.value) return
  trialRunning.value = true
  trialError.value = ''
  try {
    const overrides = trialOverrides()
    const res = Object.keys(overrides).length
      ? await adminSkillsApi.trialSkill(id, { input: payload, overrides })
      : await adminSkillsApi.testSkill(id, payload)
    if (id !== props.skillId) return
    trialResult.value = res.data?.data ?? res.data ?? null
    // 已运行 → 输入被消费，不算未保存改动（#118）
    adoptTrialInput(trialInput.value)
  } catch (e) {
    if (id !== props.skillId) return
    trialResult.value = null
    trialError.value = `试跑失败：${errText(e)}`
  } finally {
    trialRunning.value = false
  }
}

/* ---------- 临时参数覆盖（2026-12-03）----------
   默认继承线上生效模型 / 温度 / maxTokens；填了才通过 /trial 的 overrides 注入本次执行，
   不写 skill_model_configs，跑完即失效。 */
const { pickerOptions, load: loadModelCatalog } = useModelCatalog()
const ovModel = ref('')
const ovTemperature = ref<number | ''>('')
const ovMaxTokens = ref<number | ''>('')
const onlineConfig = ref<{ model: string; temperature: number | null; maxTokens: number | null }>({
  model: '',
  temperature: null,
  maxTokens: null
})
const hasOverride = computed(
  () => !!ovModel.value.trim() || ovTemperature.value !== '' || ovMaxTokens.value !== ''
)
const onlineSummary = computed(() => {
  const c = onlineConfig.value
  const parts = [
    c.model ? c.model : '平台默认模型',
    c.temperature != null ? `T ${c.temperature}` : null,
    c.maxTokens != null ? `maxTokens ${c.maxTokens}` : null
  ].filter(Boolean)
  return parts.join(' · ')
})
async function loadOnlineConfig(id: string) {
  try {
    const res = await adminSkillsApi.getSkillModelConfig(id)
    if (id !== props.skillId) return
    const raw = (res.data?.data || null) as {
      model?: string | null
      generationParams?: { model?: string | null; temperature?: number | null; maxTokens?: number | null } | null
    } | null
    const gp = raw?.generationParams || null
    onlineConfig.value = {
      model: String(gp?.model || raw?.model || ''),
      temperature: gp?.temperature ?? null,
      maxTokens: gp?.maxTokens ?? null
    }
  } catch {
    onlineConfig.value = { model: '', temperature: null, maxTokens: null }
  }
}
function resetOverrides() {
  ovModel.value = ''
  ovTemperature.value = ''
  ovMaxTokens.value = ''
}
function trialOverrides(): { model?: string; temperature?: number; maxTokens?: number } {
  const out: { model?: string; temperature?: number; maxTokens?: number } = {}
  if (ovModel.value.trim()) out.model = ovModel.value.trim()
  if (ovTemperature.value !== '' && Number.isFinite(Number(ovTemperature.value))) out.temperature = Number(ovTemperature.value)
  if (ovMaxTokens.value !== '' && Number.isFinite(Number(ovMaxTokens.value))) out.maxTokens = Math.trunc(Number(ovMaxTokens.value))
  return out
}

/* 试跑输入 JSON 高亮覆盖层 */
const trialTextareaRef = ref<HTMLTextAreaElement | null>(null)
function syncTrialHlScroll() {
  const ta = trialTextareaRef.value
  if (!ta) return
  const pre = ta.parentElement?.querySelector('.sdp-codehl__pre') as HTMLElement | null
  if (pre) {
    pre.scrollTop = ta.scrollTop
    pre.scrollLeft = ta.scrollLeft
  }
}
const trialHighlighted = computed(() => {
  if (!trialInput.value) return ''
  try {
    return hljs.highlight(trialInput.value, { language: 'json', ignoreIllegals: true }).value
  } catch {
    return trialInput.value.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c] || c)
  }
})

/* 切换 skill / 发布后复位本次结果 */
watch(
  [() => props.skillId, () => props.refreshTick],
  () => {
    trialResult.value = null
    trialError.value = ''
  },
  { immediate: true }
)

/** 该 Skill 输入契约里的必填输入（展示用）：默认载荷就是按它生成的骨架。
 *  2026-11-02 评审「只给一个每字段都是空对象的 JSON，没有字段说明或示例」——
 *  把字段名与类型列在编辑器下方，读者才知道该往哪儿填。 */
const inputDecls = ref<TrialInputDecl[]>([])
/** 契约声明的输入总数（含可选）：试跑骨架只注入必填项，两处数字差要在标签里说清 */
const inputTotal = ref(0)
const optionalInputCount = computed(() => Math.max(0, inputTotal.value - inputDecls.value.length))

/** 程序化填入（「填入示例输入」与契约骨架）统一走这里：都算**新的基线**。
    2026-11-09 走查：示例是"看一眼就能用"的便利功能，点完就走不该被判成未保存修改
    （实测点一下示例、再点侧栏任意页 → 弹「离开 Skill 详情 · 有未保存的修改（试跑输入）」）。
    手工改过的值仍然算脏（见 reportTrialDirty）。 */
/** 程序化改写输入的代次：异步契约骨架回来时若已有更新的输入（如宿主 seed），不得覆盖。 */
let trialInputRevision = 0
function adoptTrialInput(next: string) {
  trialInputRevision += 1
  trialInput.value = next
  trialBase = next
  emit('dirty', { dirty: false, label: '试跑输入' })
}

/** 按该 Skill 输入契约生成默认载荷（#15）：契约不可读时回落空对象 `{}`，绝不再塞无关的 input 键 */
async function loadTrialDefault(id: string) {
  const revisionAtStart = trialInputRevision
  const res = await adminPromptWorkbenchApi.getCore(id).catch(() => null)
  if (id !== props.skillId) return
  const inputs = (res?.data?.core?.inputs ?? []) as TrialInputDecl[]
  // 骨架里的键就是这些必填输入（buildTrialInputFromContract 只收必填项，可选的不注入）
  inputDecls.value = inputs.filter((i) => i?.name && !String(i.type || '').trim().endsWith('?'))
  inputTotal.value = inputs.filter((i) => !!i?.name).length
  /* 初始挂载时 seed 可能在契约请求在途期间由 immediate watch 写入（载入试跑首次打开试跑页）；
     只有这期间没有任何更晚的 adopt 才能用骨架落输入，否则会把真实入参静默盖掉。 */
  if (trialInputRevision !== revisionAtStart) return
  adoptTrialInput(buildTrialInputFromContract(inputs))
}

/* #118：试跑输入改动上报宿主脏态（此前切 Skill/离开页面会静默丢弃）。
   基线 = 该 Skill 的契约默认载荷；切换 skill 时重新生成并复位。
   2026-11-09 走查：**程序化填入**（契约骨架 / 最近一次真实调用的示例 / 跑过一次的输入）
   一律重新取基线（见 adoptTrialInput），只有运营手写的值才算未保存改动——
   否则「点一下示例、再点侧栏任意页」会被离开守卫拦一次。 */
let trialBase = EMPTY_TRIAL_INPUT
function reportTrialDirty() {
  emit('dirty', { dirty: trialInput.value !== trialBase, label: '试跑输入' })
}
watch(trialInput, reportTrialDirty)
watch(() => props.skillId, (id) => {
  void loadTrialDefault(id)
  void loadOnlineConfig(id)
  void loadModelCatalog()
  resetOverrides()
}, { immediate: true })

/** 「最近调用 → 载入试跑」：宿主把真实入参写进 seed，token 变化即采用。
 *  immediate：试跑页签是首次访问才挂载的，挂载时 seed.token 已经是 prop 初值；
 *  没有 immediate 这个 watch 永远不跑，输入会落回契约骨架（载入试跑静默失效）。 */
watch(() => props.seed?.token, () => {
  const next = props.seed?.input
  if (!next) return
  trialMode.value = 'manual'
  adoptTrialInput(next)
  clearTrial()
}, { immediate: true })
</script>

<style scoped>
.sdp-pane { display: grid; gap: 14px; align-content: start; }
/* 卡身：与协议 / 工程页签同一档内边距 */
.sdp-trial__ov {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--wf-space-2) var(--wf-space-3);
  padding: 10px 16px;
  border-bottom: 1px solid var(--mk-line);
  background: var(--mk-surface-2);
}
.sdp-trial__ovtitle { font-size: var(--mk-fs-micro); font-weight: 700; color: var(--mk-ink); }
.sdp-trial__ovtitle em { margin-left: 6px; font-style: normal; font-weight: 400; color: var(--mk-faint); }
.sdp-trial__ovbase { font-size: var(--mk-fs-micro); color: var(--mk-muted); }
.sdp-trial__ovmodel { width: 260px; max-width: 100%; }
.sdp-trial__ovfield {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
}
.sdp-trial__ovfield .mk-input { width: 96px; }
.sdp-trial__body { display: grid; gap: 10px; align-content: start; padding: 12px 16px; }
/* 2026-12-01 用户：桌面端输入 / 结果 50:50；窄屏回落单列。 */
.sdp-trial__grid {
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  align-items: start;
  gap: var(--wf-space-4);
}
.sdp-trial__col { display: grid; gap: 10px; align-content: start; min-width: 0; }
.sdp-trial__colhead { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; }
.sdp-trial__colhead h4 { margin: 0; font-size: var(--mk-fs-body); color: var(--mk-ink); }
@media (max-width: 1100px) {
  .sdp-trial__grid { grid-template-columns: minmax(0, 1fr); }
}
/* 输入契约字段清单（编辑器下方）：一行小字 + 等宽字段名，避免再开一块表格占版面 */
.sdp-trial__decl { margin: 0; font-size: var(--mk-fs-micro); color: var(--mk-faint); line-height: 1.9; }
.sdp-trial__decl code {
  display: inline-block;
  max-width: 100%;
  margin-right: 8px;
  padding: 1px 6px;
  border-radius: var(--wf-radius-sm);
  background: var(--mk-surface-2);
  color: var(--mk-muted);
  /* 字段芯片是一整枚词：不在 taskContext / 类型名中间折行，过长时整芯片省略，title 仍可看全 */
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  vertical-align: bottom;
}
.sdp-trial__meta { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
.sdp-trial__meta b { color: var(--mk-ink); font-weight: 600; }

.sdp-json {
  width: 100%;
  padding: 10px 12px;
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-xl);
  font-size: var(--mk-fs-micro);
  line-height: 1.6;
  resize: vertical;
  background: var(--mk-surface-2);
}
.sdp-json:focus { outline: none; border-color: var(--mk-blue); }

/* 试跑 JSON 覆盖层：高度受控（rows=7 等效），浅色容器与深色高亮层分离 */
.sdp-codehl--json,
.sdp-codehl--json .sdp-codehl__pre,
.sdp-codehl--json .sdp-codehl__ta { min-height: 0; }
.sdp-codehl--json { height: 180px; position: relative; display: flex; flex-direction: column; border-radius: var(--wf-radius-xl); overflow: hidden; }
.sdp-codehl--json .sdp-codehl__pre,
.sdp-codehl--json .sdp-codehl__ta { height: 100%; padding: 10px 12px; font-size: var(--mk-fs-micro); }
.sdp-codehl--json .sdp-codehl__pre {
  position: absolute;
  inset: 0;
  margin: 0;
  overflow: auto;
  scrollbar-width: none;
  background: var(--mk-code-bg);
  color: var(--mk-code-fg);
  white-space: pre;
  pointer-events: none;
}
.sdp-codehl--json .sdp-codehl__pre::-webkit-scrollbar { display: none; }
.sdp-codehl--json .sdp-codehl__ta {
  position: relative;
  z-index: 1;
  background: transparent;
  border: 0;
  border-radius: 0;
  resize: none;
  color: transparent;
  caret-color: var(--mk-code-fg);
}
.sdp-codehl--json .sdp-codehl__ta::placeholder { color: var(--mk-muted); }
.sdp-output {
  margin: 0;
  padding: 12px;
  border-radius: var(--wf-radius-xl);
  background: var(--mk-code-bg, #101826);
  border: 1px solid var(--mk-code-border, #1c2a40);
  color: var(--mk-code-fg, #9db8dc);
  font-size: var(--mk-fs-micro);
  line-height: 1.65;
  /* 输出是代码/JSON：保留原始换行与缩进，长行走横向滚动而不是折行
     （折行会把一行 JSON 折成多段，缩进层级读不出来；与输入编辑器 wrap=off 同一口径）。 */
  white-space: pre;
  word-break: normal;
  overflow-wrap: normal;
  max-height: 320px;
  overflow: auto;
}
/* 执行链路（试跑卡内的子区块：分隔线 + 步骤行） */
.sdp-steps { display: grid; gap: 6px; padding-top: 10px; border-top: 1px solid var(--mk-line); }
.sdp-step {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  gap: var(--wf-space-2);
  align-items: center;
  font-size: var(--mk-fs-micro);
}
.sdp-step__label { color: var(--mk-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sdp-step__ms { color: var(--mk-faint); text-align: right; }

/* 4K：字号跟随壳层放大 */
@media (min-width: 3600px) {
  .sdp-json { font-size: var(--mk-fs-emphasis); padding: 14px 16px; }
  .sdp-codehl--json { height: 240px; }
  .sdp-codehl--json .sdp-codehl__pre,
  .sdp-codehl--json .sdp-codehl__ta { padding: 14px 16px; font-size: var(--mk-fs-emphasis); }
  .sdp-output { font-size: var(--mk-fs-emphasis); padding: 16px; max-height: 420px; }
  .sdp-step { font-size: var(--mk-fs-body); }
}
</style>
