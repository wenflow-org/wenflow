<template>
  <!-- 指令与字段（core YAML · 只读检视）。
       2026-12-01 用户「系统内做只读检视与试跑（Inspector），代码与契约变更交给 AI」：
       撤除查看/编辑两态、表单/源码/预览三档与保存/发布动作。
       2026-12-05 用户「同一份定义铺了三遍」：
        ① 输入契约 / 输出契约 并排在同一张卡里（结构化，日常巡检不用翻源码）；
        ② System Prompt 与 YAML 源码合成一张「源码」卡，分段切换（默认编译后 Prompt），
           卡头带只读路径与复制——原来上下两块代码区把同一份定义念两遍，
           页签顶部还单独占一行复述路径；
        ③ 流程降为契约卡内的一段（阶段 / 终止本来就是契约的一部分）。 -->
  <div class="sdp-pw">
    <section class="mk-card">
      <div class="mk-card__head">
        <h3 class="mk-card__title">契约</h3>
        <div class="mk-card__head-right">
          <span class="mk-card__meta">{{ readInputs.length }} 输入 · {{ readOutputs.length }} 输出</span>
        </div>
      </div>
        <div class="sdp-pw__body">
        <MkLoading v-if="!coreLoaded && !coreMissing" inline text="契约加载中…" />
        <template v-else>
          <p class="sdp-pw__legend">
            来源前缀：skill: 上游 Skill · sandbox: 编排注入 · user: 用户 / 平台。字段说明为 core YAML 原文，面向生成引擎。
          </p>
          <div class="sdp-contracts">
            <div class="sdp-contract">
              <div class="sdp-contract__head">
                <span class="sdp-contract__title">输入契约</span>
                <span class="sdp-contract__count">{{ readInputs.length }}</span>
              </div>
              <div v-for="(f, i) in readInputs" :key="`in-${f.ref}-${i}`" class="sdp-crow">
                <span class="mono sdp-crow__name" :title="f.name || f.ref">{{ f.name || '—' }}</span>
                <span class="mk-badge mk-badge--muted" :title="`来源声明：${f.ref || '—'}`">{{ refSourceLabel(f.ref) }}</span>
                <span class="sdp-crow__desc" :title="cleanDesc(f.desc || f.note || '')">{{ cleanDesc(f.desc || f.note || f.ref || '—') }}</span>
                <span class="mono sdp-crow__type" :title="f.type || '—'">{{ f.type || '—' }}</span>
              </div>
              <p v-if="!readInputs.length" class="mk-empty--line">core YAML 未声明输入（inputs）。</p>
            </div>
            <div class="sdp-contract">
              <div class="sdp-contract__head">
                <span class="sdp-contract__title">输出契约</span>
                <span class="sdp-contract__count">{{ readOutputs.length }}</span>
              </div>
              <div v-for="(f, i) in readOutputs" :key="`out-${f.name}-${i}`" class="sdp-crow">
                <span class="mono sdp-crow__name" :title="f.name || ''">{{ f.name || '—' }}</span>
                <span class="mono sdp-crow__type" :title="f.type || '—'">{{ f.type || '—' }}</span>
                <span class="sdp-crow__desc" :title="cleanDesc(f.desc || '')">{{ cleanDesc(f.desc || '—') }}</span>
              </div>
              <p v-if="!readOutputs.length" class="mk-empty--line">core YAML 未声明输出字段（fields）。</p>
            </div>
          </div>

          <!-- 流程：core 状态机 / 运行时阶段 / 终止条件。本来也是契约的一部分，
               原先单独一张卡在无声明时占整行版面。 -->
          <div class="sdp-flow">
            <span class="sdp-flow__label">流程</span>
            <div class="sdp-flow__body">
              <div v-if="coreStateNodes.length" class="sdp-flowrow">
                <span class="sdp-flowrow__label">core 状态机</span>
                <span class="sdp-flowrow__chips">
                  <span v-for="(n, i) in coreStateNodes" :key="`sn-${i}`" class="mk-badge mk-badge--muted mono">{{ n }}</span>
                </span>
              </div>
              <div v-if="runtimePhases.length" class="sdp-flowrow">
                <span class="sdp-flowrow__label">运行时阶段</span>
                <span class="sdp-flowrow__chips">
                  <span
                    v-for="p in runtimePhases"
                    :key="p"
                    class="mk-badge mono"
                    :class="p === runtimeDefaultPhase ? 'mk-badge--info' : 'mk-badge--muted'"
                    :title="p === runtimeDefaultPhase ? '默认阶段' : ''"
                  >{{ p }}</span>
                </span>
              </div>
              <div v-if="coreTerminations.length || runtimeTerminalPhases.length" class="sdp-flowrow">
                <span class="sdp-flowrow__label">终止</span>
                <span class="sdp-flowrow__chips">
                  <span v-for="(t, i) in coreTerminations" :key="`ct-${i}`" class="mk-badge mk-badge--muted">{{ t }}</span>
                  <span v-for="t in runtimeTerminalPhases" :key="`rt-${t}`" class="mk-badge mk-badge--muted mono">{{ t }}</span>
                </span>
              </div>
              <p v-if="!hasFlow" class="sdp-flow__empty">未声明阶段或终止条件（单轮调用）。</p>
            </div>
          </div>
          <!-- 0 行字段流向的归因（原先占整张空卡）：收敛成一句灰字，放在契约区末尾 -->
          <p v-if="routingNote" class="sdp-pw__note">{{ routingNote }}</p>
        </template>
      </div>
    </section>

    <section class="mk-card">
      <div class="mk-card__head">
        <h3 class="mk-card__title">源码</h3>
        <div class="mk-card__head-right">
          <!-- 同一份定义的两个视图（编译产物 / 源文件）：分段切换，不再上下各铺一遍。 -->
          <div class="mk-seg" role="tablist" aria-label="源码视图" @keydown="onSourceTabKeydown">
            <button
              type="button"
              role="tab"
              class="mk-seg__item"
              :class="{ 'mk-seg__item--active': sourceView === 'prompt' }"
              :aria-selected="sourceView === 'prompt'"
              :tabindex="sourceView === 'prompt' ? 0 : -1"
              @click="sourceView = 'prompt'"
            >编译后 Prompt</button>
            <button
              type="button"
              role="tab"
              class="mk-seg__item"
              :class="{ 'mk-seg__item--active': sourceView === 'yaml' }"
              :aria-selected="sourceView === 'yaml'"
              :tabindex="sourceView === 'yaml' ? 0 : -1"
              @click="sourceView = 'yaml'"
            >YAML 源码</button>
          </div>
        </div>
      </div>
      <div class="sdp-pw__body">
        <div class="sdp-src__bar">
          <span class="mono sdp-src__file" title="核心文件路径">prompts/core/{{ skillId }}.yaml</span>
          <span class="mk-badge mk-badge--muted">只读</span>
          <button type="button" class="mk-link sdp-src__copy" @click="copyCorePath">复制路径</button>
        </div>

        <template v-if="sourceView === 'prompt'">
          <div class="sdp-src__meta">
            <span>{{ promptState }}</span>
            <button type="button" class="mk-link" @click="emit('open-prompt')">查看 Prompt</button>
          </div>
          <!-- P0 错误态（2026-11-11）：拉取失败时此前只剩一句「暂无生效 Prompt。」——
               把「请求失败」读成「确实没有生效版本」。失败给可读原因 + 重试，空态只在成功但无版本时出现。 -->
          <div v-if="promptError" class="mk-alert mk-alert--row" role="alert">
            <span class="mk-alert__msg">生效 Prompt 加载失败：{{ promptError }}</span>
            <button type="button" class="mk-alert__btn" @click="emit('reload')">重试</button>
          </div>
          <pre v-else class="sdp-pw__pre sdp-pw__pre--scroll">{{ systemPrompt || '暂无生效 Prompt。' }}</pre>
        </template>

        <template v-else>
          <p class="sdp-pw__region" title="只读检视：契约与提示词的变更请修改仓库中的 YAML，或在 AI 工作流里完成">
            只读检视。修改请落到仓库文件 / AI 工作流，本页不写回。
          </p>
          <MkLoading v-if="!coreLoaded && !coreMissing" inline text="核心文件加载中…" />
          <p v-else-if="coreMissing" class="mk-empty--line">该 Skill 暂无核心文件（prompts/core/{{ skillId }}.yaml）。</p>
          <div v-else class="sdp-codehl sdp-codehl--read">
            <pre class="sdp-codehl__pre mono"><code v-html="coreHighlighted"></code></pre>
          </div>
        </template>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
/**
 * 指令与字段页签（只读 Inspector）：
 *  - 契约（输入 + 输出 + 流程）/ 源码（编译后 Prompt ↔ YAML 源码分段切换）；
 *  - 不提供任何写库、写文件、发布动作（2026-12-01 用户拍板）；
 *  - 修改入口 = 仓库文件 / AI，页面只负责给出文件路径与事实读数。
 */
import { computed, ref, watch } from 'vue'
import hljs from 'highlight.js/lib/core'
import yaml from 'highlight.js/lib/languages/yaml'
import 'highlight.js/styles/github-dark.css'
import { adminPromptWorkbenchApi } from '@/api/adminApi'
import { toast } from '@/utils/toast'
import MkLoading from '@/components/mk/MkLoading.vue'
import { onTabRowKeydown } from '@/utils/rovingTablist'

hljs.registerLanguage('yaml', yaml)

const props = defineProps<{
  skillId: string
  reloadTick: number
  /** 生效 Prompt 全文（截断与来源文案在查看态里处理） */
  systemPrompt: string
  promptState: string
  /** 生效 Prompt 拉取失败的可读原因；非空时查看态给错误态 + 重试，而不是「暂无生效 Prompt」 */
  promptError?: string
  /** 运行时契约（Prompt 清单）：流程行读它的阶段集合与终止阶段 */
  runtimeContract: {
    businessState?: { phases?: string[]; defaultPhase?: string; terminalPhases?: string[] }
  } | null
  /** 0 行字段流向时在契约区末尾补一句归因（原先是整张空卡，占一整块版面）。
      非空即渲染，内容由宿主按「不适用 / 服务层直接调用」决定。 */
  routingNote?: string
}>()
const emit = defineEmits<{ (e: 'open-prompt'): void; (e: 'reload'): void }>()

const runtimePhases = computed(() => props.runtimeContract?.businessState?.phases ?? [])
const runtimeDefaultPhase = computed(() => props.runtimeContract?.businessState?.defaultPhase ?? '')
const runtimeTerminalPhases = computed(() => props.runtimeContract?.businessState?.terminalPhases ?? [])

/** 源码视图：编译产物是日常巡检要看的，源码是按需查证 → 默认前者 */
const sourceView = ref<'prompt' | 'yaml'>('prompt')
/** 分段切换的键盘契约（roving tabindex + 左右方向键），与全站 tablist 同款 */
function onSourceTabKeydown(e: KeyboardEvent) {
  onTabRowKeydown(e, (i) => { sourceView.value = i === 0 ? 'prompt' : 'yaml' })
}

interface CoreField { name?: string; type?: string; ref?: string; desc?: string; note?: string }
const coreText = ref('')
const coreSnap = ref<Record<string, unknown> | null>(null)
const coreLoaded = ref(false)
const coreMissing = ref(false)
let coreRequested = false

/** core YAML 的 inputs 声明（来源前缀人话） */
const readInputs = computed<CoreField[]>(() => (coreSnap.value?.inputs ?? []) as CoreField[])
/** core YAML 的 fields 声明 = 这个 Skill 的产出契约。
 *  2026-12-05：此前只能切到 YAML 源码里逐行找 fields，运营/开发无法在上半屏看清输出边界。 */
const readOutputs = computed<CoreField[]>(() => (coreSnap.value?.fields ?? []) as CoreField[])
function cleanDesc(raw: string): string {
  return raw.replace(/\*\*([^*]+)\*\*/g, '$1')
}
function refSourceLabel(ref?: string): string {
  const r = String(ref || '')
  if (r.startsWith('skill:')) return '上游 Skill'
  if (r.startsWith('sandbox:')) return '编排注入'
  if (r.startsWith('user:')) return '用户 / 平台'
  return '声明'
}

/** 原型 steps / ranklist 的字段名（当前 core schema 无这些字段 → 一律空态，防御式读取） */
function toStringList(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw
      .map((x) => {
        if (x && typeof x === 'object') {
          const o = x as Record<string, unknown>
          return String(o.name ?? o.label ?? o.title ?? o.state ?? o.id ?? '')
        }
        return String(x)
      })
      .filter(Boolean)
  }
  if (raw && typeof raw === 'object') {
    return Object.entries(raw as Record<string, unknown>).map(([k, v]) => `${k}：${v == null ? '—' : String(v)}`)
  }
  return raw == null ? [] : [String(raw)]
}
const coreStateNodes = computed(() => toStringList(coreSnap.value?.stateMachine ?? coreSnap.value?.states))
const coreTerminations = computed(() => toStringList(coreSnap.value?.termination ?? coreSnap.value?.terminations ?? coreSnap.value?.limits))
const hasFlow = computed(() =>
  !!(coreStateNodes.value.length || coreTerminations.value.length || runtimePhases.value.length || runtimeTerminalPhases.value.length)
)

/** 只读 YAML 高亮（不再有 textarea / 覆盖层同步滚动） */
const coreHighlighted = computed(() => {
  if (!coreText.value) return ''
  try {
    return hljs.highlight(coreText.value, { language: 'yaml', ignoreIllegals: true }).value
  } catch {
    return coreText.value.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c] || c)
  }
})

async function ensureCoreLoaded() {
  if (coreRequested) return
  coreRequested = true
  const id = props.skillId
  try {
    const res = await adminPromptWorkbenchApi.getCore(id)
    if (id !== props.skillId) return
    coreText.value = res.data?.raw || ''
    coreSnap.value = (res.data?.core || null) as Record<string, unknown> | null
    coreLoaded.value = true
    coreMissing.value = false
  } catch (e) {
    if (id !== props.skillId) return
    coreText.value = ''
    coreSnap.value = null
    coreLoaded.value = false
    coreMissing.value = true
    const status = (e as { response?: { status?: number } })?.response?.status
    if (status !== 404) {
      // 非 404 允许重试；404 视为该 skill 无核心文件，保持锁定
      coreRequested = false
      toast.error('核心文件读取失败')
    }
  }
}

function legacyCopy(text: string): boolean {
  try {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.setAttribute('readonly', '')
    ta.style.position = 'fixed'
    ta.style.top = '0'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(ta)
    return ok
  } catch {
    return false
  }
}
async function copyCorePath() {
  const path = `prompts/core/${props.skillId}.yaml`
  let ok = false
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(path)
      ok = true
    }
  } catch {
    ok = false
  }
  if (!ok) ok = legacyCopy(path)
  if (ok) toast.success('已复制核心文件路径')
  else toast.error(`复制失败，请手动复制：${path}`)
}

/* 切换 skill / 回滚后：复位并从磁盘重拉 */
watch(
  [() => props.skillId, () => props.reloadTick],
  () => {
    coreRequested = false
    coreLoaded.value = false
    coreMissing.value = false
    coreText.value = ''
    coreSnap.value = null
    void ensureCoreLoaded()
  },
  { immediate: true }
)
</script>

<style scoped>
.sdp-pw {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 14px;
  align-items: start;
}
.sdp-pw__legend { margin: 0 0 10px; font-size: var(--mk-fs-micro); line-height: 1.55; color: var(--mk-muted); }
.sdp-pw__region {
  margin: 0 0 8px;
  font-size: var(--mk-fs-micro);
  color: var(--mk-faint);
  line-height: 1.6;
}
/* 0 行字段流向的归因：一句灰字，不再占一整张卡 */
.sdp-pw__note {
  margin: 12px 0 0;
  padding-top: 10px;
  border-top: 1px solid var(--mk-line);
  font-size: var(--mk-fs-micro);
  line-height: 1.6;
  color: var(--mk-faint);
}
.sdp-pw__body {
  display: grid;
  gap: 2px;
  align-content: start;
  padding: 12px 16px;
}
/* 输入 / 输出契约并排（宽屏两列，窄屏一列）：日常巡检一块屏看完字段边界 */
.sdp-contracts {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px 20px;
  align-items: start;
}
.sdp-contract { min-width: 0; }
.sdp-contract__head {
  display: flex;
  align-items: baseline;
  gap: 8px;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--mk-line);
}
.sdp-contract__title { font-size: var(--mk-fs-micro); font-weight: 600; color: var(--mk-ink); }
.sdp-contract__count { font-size: var(--mk-fs-micro); color: var(--mk-faint); }
/* 契约行：字段名 · 来源小签 · 说明 · 类型 */
.sdp-crow {
  display: grid;
  grid-template-columns: minmax(120px, 1.1fr) auto minmax(0, 2fr) auto;
  gap: 6px 10px;
  align-items: baseline;
  padding: 7px 0;
  border-bottom: 1px solid var(--mk-line);
}
.sdp-crow__name { font-size: var(--mk-fs-micro); font-weight: 600; color: var(--mk-ink); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
/* 说明行：core YAML 的 desc 可以很长（goal-conversation 的 reply 一段就有 200 字），
   全量铺开会把整张卡撑成一屏。两行截断 + 悬停看全文——扫读看边界，逐字核对再悬停。 */
.sdp-crow__desc {
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
  line-height: 1.55;
  overflow-wrap: anywhere;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
}
.sdp-crow__type { font-size: var(--mk-fs-micro); color: var(--mk-faint); text-align: right; }
/* 流程：契约卡内的一段，不再单独成卡 */
.sdp-flow {
  display: grid;
  grid-template-columns: 92px minmax(0, 1fr);
  gap: 4px 12px;
  align-items: baseline;
  margin-top: 14px;
  padding-top: 12px;
  border-top: 1px solid var(--mk-line);
}
.sdp-flow__label { font-size: var(--mk-fs-micro); font-weight: 600; color: var(--mk-muted); }
.sdp-flow__body { display: grid; gap: 8px; }
.sdp-flow__empty { margin: 0; font-size: var(--mk-fs-micro); color: var(--mk-faint); }
.sdp-flowrow { display: grid; grid-template-columns: 92px minmax(0, 1fr); gap: 4px 12px; align-items: baseline; }
.sdp-flowrow__label { font-size: var(--mk-fs-micro); font-weight: 600; color: var(--mk-muted); }
.sdp-flowrow__chips { display: flex; flex-wrap: wrap; gap: 6px; }
/* 源码卡工具行：只读路径 + 复制（原先在页签最顶部单独占一行） */
.sdp-src__bar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--mk-line);
}
.sdp-src__file { font-size: var(--mk-fs-micro); color: var(--mk-faint); }
.sdp-src__copy { margin-left: auto; }
.sdp-src__meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding-top: 10px;
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
}
/* 编译后 Prompt：容器内滚动展示全文 */
.sdp-pw__pre { margin: 0; }
.sdp-pw__pre--scroll { max-height: 460px; overflow-y: auto; }
.sdp-pw__pre {
  font-size: var(--mk-fs-micro);
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-word;
  font-family: var(--mk-mono);
}
/* 只读 YAML 预览：高亮层不再叠 textarea，直接作为滚动容器 */
.sdp-codehl {
  position: relative;
  min-height: min(36vh, 420px);
  max-height: min(64vh, 560px);
  display: flex;
  flex-direction: column;
  border: 1px solid var(--mk-code-border, #1c2a40);
  border-radius: var(--mk-radius-xl);
  background: var(--mk-code-bg, #0d1420);
  overflow: hidden;
}
.sdp-codehl__pre {
  position: absolute;
  inset: 0;
  margin: 0;
  padding: 12px 12px 26px;
  overflow: auto;
  background: var(--mk-code-bg);
  color: var(--mk-code-fg);
  font-size: var(--mk-fs-micro);
  line-height: 1.6;
  white-space: pre;
}
@media (max-width: 900px) {
  .sdp-contracts { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 760px) {
  .sdp-crow { grid-template-columns: minmax(0, 1fr); }
  .sdp-crow__type { text-align: left; }
  .sdp-flow { grid-template-columns: minmax(0, 1fr); }
  .sdp-flowrow { grid-template-columns: minmax(0, 1fr); }
}
@media (min-width: 2000px) {
  .sdp-codehl__pre { font-size: var(--mk-fs-micro); }
  .sdp-pw__pre { font-size: var(--mk-fs-micro); }
}
@media (min-width: 2800px) {
  .sdp-codehl__pre { font-size: var(--mk-fs-micro); }
  .sdp-pw__pre { font-size: var(--mk-fs-micro); }
}
@media (min-width: 3600px) {
  .sdp-codehl__pre { font-size: var(--mk-fs-emphasis); }
  .sdp-pw__pre { font-size: var(--mk-fs-body); }
}
</style>
