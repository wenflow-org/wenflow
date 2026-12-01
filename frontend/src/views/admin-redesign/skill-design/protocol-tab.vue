<template>
  <!-- 协议（core YAML · 只读检视）。
       2026-12-01 用户「系统内做只读检视与试跑（Inspector），代码与契约变更交给 AI」：
       撤除查看/编辑两态、表单/源码/预览三档与保存/发布动作；核心文件改为只读语法高亮预览，
       并提供「复制路径」，把修改动作交给 AI / 代码仓库。 -->
  <div class="sdp-pw">
    <div class="sdp-pw__bar">
      <span class="sdp-pw__seglabel">核心文件</span>
      <span class="sdp-pw__file mono">prompts/core/{{ skillId }}.yaml</span>
      <span class="mk-badge mk-badge--muted">只读</span>
      <button type="button" class="mk-link sdp-pw__copy" @click="copyCorePath">复制路径</button>
    </div>

    <div class="sdp-pw__grid">
      <section class="mk-card">
        <div class="mk-card__head">
          <h3 class="mk-card__title">输入契约</h3>
          <span class="mk-card__meta">{{ readInputs.length }} 字段</span>
        </div>
        <div class="sdp-pw__body">
          <MkLoading v-if="!coreLoaded && !coreMissing" inline text="输入声明加载中…" />
          <template v-else>
            <p class="sdp-pw__legend">
              来源前缀：skill: 上游 Skill · sandbox: 编排注入 · user: 用户 / 平台。字段说明为 core YAML 原文，面向生成引擎。
            </p>
            <div v-for="(f, i) in readInputs" :key="`${f.ref}-${i}`" class="sdp-crow">
              <span class="mono sdp-crow__name" :title="f.name || f.ref">{{ f.name || '—' }}</span>
              <span class="mk-badge mk-badge--muted" :title="`来源声明：${f.ref || '—'}`">{{ refSourceLabel(f.ref) }}</span>
              <span class="sdp-crow__desc" :title="cleanDesc(f.desc || f.note || '')">{{ cleanDesc(f.desc || f.note || f.ref || '—') }}</span>
              <span class="mono sdp-crow__type" :title="f.type || '—'">{{ f.type || '—' }}</span>
            </div>
            <p v-if="!readInputs.length" class="mk-empty--line">core YAML 未声明输入（inputs）。</p>
          </template>
        </div>
      </section>

      <div class="sdp-pw__col">
        <section class="mk-card">
          <div class="mk-card__head">
            <h3 class="mk-card__title">流程</h3>
            <span class="mk-card__meta">{{ flowMeta }}</span>
          </div>
          <div class="sdp-pw__body sdp-pw__flow">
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
            <p v-if="!hasFlow" class="mk-empty--line">core YAML 与运行时清单都没有声明阶段或终止条件。</p>
          </div>
        </section>
      </div>
    </div>

    <section class="mk-card">
      <div class="mk-card__head">
        <h3 class="mk-card__title">System Prompt</h3>
        <div class="mk-card__head-right">
          <span class="mk-card__meta">{{ promptState }}</span>
          <button type="button" class="mk-btn mk-btn--sm" @click="emit('open-prompt')">查看 Prompt</button>
        </div>
      </div>
      <div class="sdp-pw__body">
        <!-- P0 错误态（2026-11-11）：拉取失败时此前只剩一句「暂无生效 Prompt。」——
             把「请求失败」读成「确实没有生效版本」。失败给可读原因 + 重试，空态只在成功但无版本时出现。 -->
        <div v-if="promptError" class="mk-alert mk-alert--row" role="alert">
          <span class="mk-alert__msg">生效 Prompt 加载失败：{{ promptError }}</span>
          <button type="button" class="mk-alert__btn" @click="emit('reload')">重试</button>
        </div>
        <pre v-else class="sdp-pw__pre sdp-pw__pre--scroll">{{ systemPrompt || '暂无生效 Prompt。' }}</pre>
      </div>
    </section>

    <section class="mk-card">
      <div class="mk-card__head">
        <h3 class="mk-card__title">核心文件</h3>
        <div class="mk-card__head-right">
          <span class="mk-card__meta mono">prompts/core/{{ skillId }}.yaml</span>
          <button type="button" class="mk-link" @click="copyCorePath">复制路径</button>
        </div>
      </div>
      <div class="sdp-pw__body">
        <p class="sdp-pw__region" title="只读检视：契约与提示词的变更请修改仓库中的 YAML，或在 AI 工作流里完成">
          只读检视。修改请落到仓库文件 / AI 工作流，本页不写回。
        </p>
        <MkLoading v-if="!coreLoaded && !coreMissing" inline text="核心文件加载中…" />
        <p v-else-if="coreMissing" class="mk-empty--line">该 Skill 暂无核心文件（prompts/core/{{ skillId }}.yaml）。</p>
        <div v-else class="sdp-codehl sdp-codehl--read">
          <pre class="sdp-codehl__pre mono"><code v-html="coreHighlighted"></code></pre>
        </div>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
/**
 * 协议页签（只读 Inspector）：
 *  - 输入契约 / 流程 / 生效 Prompt / 核心文件 YAML 预览；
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

hljs.registerLanguage('yaml', yaml)

const props = defineProps<{
  skillId: string
  reloadTick: number
  /** 生效 Prompt 全文（截断与来源文案在查看态里处理） */
  systemPrompt: string
  promptState: string
  /** 生效 Prompt 拉取失败的可读原因；非空时查看态给错误态 + 重试，而不是「暂无生效 Prompt」 */
  promptError?: string
  /** 运行时契约（Prompt 清单）：查看态的「流程」卡读它的阶段集合与终止阶段 */
  runtimeContract: {
    businessState?: { phases?: string[]; defaultPhase?: string; terminalPhases?: string[] }
  } | null
}>()
const emit = defineEmits<{ (e: 'open-prompt'): void; (e: 'reload'): void }>()

const runtimePhases = computed(() => props.runtimeContract?.businessState?.phases ?? [])
const runtimeDefaultPhase = computed(() => props.runtimeContract?.businessState?.defaultPhase ?? '')
const runtimeTerminalPhases = computed(() => props.runtimeContract?.businessState?.terminalPhases ?? [])

interface CoreInput { name?: string; type?: string; ref?: string; desc?: string; note?: string }
const coreText = ref('')
const coreSnap = ref<Record<string, unknown> | null>(null)
const coreLoaded = ref(false)
const coreMissing = ref(false)
let coreRequested = false

/** core YAML 的 inputs 声明（来源前缀人话） */
const readInputs = computed<CoreInput[]>(() => (coreSnap.value?.inputs ?? []) as CoreInput[])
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
const flowMeta = computed(() => {
  const parts: string[] = []
  if (runtimePhases.value.length) parts.push(`${runtimePhases.value.length} 个运行时阶段`)
  if (coreStateNodes.value.length) parts.push(`${coreStateNodes.value.length} 个 core 状态`)
  return parts.join(' · ') || '无流程声明'
})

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
/* 只读工具条：左对象名 + 路径，右侧只读徽章 / 复制路径 */
.sdp-pw__bar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.sdp-pw__seglabel { font-size: var(--mk-fs-micro); font-weight: 600; color: var(--mk-muted); white-space: nowrap; }
.sdp-pw__file { font-size: var(--mk-fs-micro); color: var(--mk-faint); }
.sdp-pw__copy { margin-left: auto; }
.sdp-pw__legend { margin: 0 0 8px; font-size: var(--mk-fs-micro); line-height: 1.55; color: var(--mk-muted); }
.sdp-pw__region {
  margin: 0;
  font-size: var(--mk-fs-micro);
  color: var(--mk-faint);
  line-height: 1.6;
}
/* 输入 / 输出契约并排（宽屏两列，窄屏一列） */
.sdp-pw__grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
  align-items: start;
}
.sdp-pw__body {
  display: grid;
  gap: 2px;
  align-content: start;
  padding: 12px 16px;
}
.sdp-pw__col { display: grid; gap: 14px; align-content: start; }
/* 契约行：字段名 · 来源/类型小签 · 说明 · 类型 */
.sdp-crow {
  display: grid;
  grid-template-columns: minmax(120px, 1.1fr) auto minmax(0, 2fr) auto;
  gap: 6px 10px;
  align-items: baseline;
  padding: 7px 0;
  border-bottom: 1px solid var(--mk-line);
}
.sdp-crow__name { font-size: var(--mk-fs-micro); font-weight: 600; color: var(--mk-ink); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sdp-crow__desc { font-size: var(--mk-fs-micro); color: var(--mk-muted); line-height: 1.55; overflow-wrap: anywhere; }
.sdp-crow__type { font-size: var(--mk-fs-micro); color: var(--mk-faint); text-align: right; }
.sdp-pw__flow { gap: 10px; }
.sdp-flowrow { display: grid; grid-template-columns: 92px minmax(0, 1fr); gap: 4px 12px; align-items: baseline; }
.sdp-flowrow__label { font-size: var(--mk-fs-micro); font-weight: 600; color: var(--mk-muted); }
.sdp-flowrow__chips { display: flex; flex-wrap: wrap; gap: 6px; }
/* System Prompt：容器内滚动展示全文 */
.sdp-pw__pre--scroll { max-height: 460px; overflow-y: auto; }
.sdp-pw__pre {
  font-size: var(--mk-fs-micro);
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-word;
  margin: 0;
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
  .sdp-pw__grid { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 760px) {
  .sdp-crow { grid-template-columns: minmax(0, 1fr); }
  .sdp-crow__type { text-align: left; }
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
