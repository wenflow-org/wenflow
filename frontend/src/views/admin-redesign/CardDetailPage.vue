<template>
  <!-- 卡详情二级页（2026-10-06 抽屉退役：用户不喜欢抽屉设计，按 SkillDetail/PathDetail 家族判例
       改标准二级页 ?view=card&id=<profileId>）。卡=身份模板：本页只呈现静态卡片内容与
       「创建虚拟学习者」；运行 / 记忆属于创建出来的实例，不在卡库开运行入口
       （2026-10-24 用户「卡不是静态的吗」）。 -->
  <div v-if="d" class="mk-page cd">
    <!-- 页头不再挂「平台预置角色（卡库内「一键加载」同步）」副文（2026-11-02 文案清理）：
         同一句就是右侧「预置」来源徽章的悬停释（sourceTitle），屏上再说一遍属复述；
         「卡库内『一键加载』同步」还是隔空指路。徽章留释，副文撤。 -->
    <!-- 首字圆形头像撤除（2026-11-07）：卡名恒以「想解决」开头，200 张卡画出来是同一个字，
         既不是识别信息，还把标题推到右侧。标题本身已是合并后的一句（见 cardDisplayTitle）。 -->
    <MkDetailHero :title="pageTitle">
      <template #pills>
        <span class="mk-badge" :class="sourceBadge(d)" :title="sourceTitle(d)">{{ sourceText(d) }}</span>
        <span class="mk-badge mk-badge--muted" :title="levelTitle(d.knowledgeLevel)">{{ levelText(d.knowledgeLevel) }}</span>
        <!-- 徽标行只放运营读得懂的标签：preset: / hash: / vN 这类内部标记改到「概览 · 标识」
             一行里带全值展示（2026-11-02 评审 R18，卡墙 2026-10-24 已同规则） -->
        <span v-for="t in visibleTags.slice(0, 4)" :key="t" class="mk-badge mk-badge--muted" :title="t">{{ t }}</span>
        <span v-if="visibleTags.length > 4" class="mk-badge mk-badge--muted" :title="visibleTags.join(' · ')">+{{ visibleTags.length - 4 }}</span>
      </template>
      <template #actions>
        <button
          type="button"
          class="mk-btn mk-btn--primary"
          @click="openDerive"
        >创建虚拟学习者</button>
      </template>
    </MkDetailHero>

    <!-- 派生结果常驻条（2026-11-11 第二轮走查）：创建成功后弹层关闭，本页原先只回刷「已创建 N」，
         没有去新实例的入口，运营得回虚拟学习者列表再找人。这里直接给画像入口。 -->
    <div v-if="derivedCreated.length" class="cd-derived mk-alert mk-alert--ok" role="status">
      <span>已创建 {{ derivedCreated.length }} 个虚拟学习者</span>
      <span class="cd-derived__acts">
        <button
          v-for="c in derivedCreated.slice(0, 3)"
          :key="c.profileId"
          type="button"
          class="mk-link"
          :title="`打开「${c.name}」的虚拟画像`"
          @click="openCreated(c)"
        >打开「{{ c.name }}」画像 →</button>
        <span v-if="derivedCreated.length > 3" class="cd-derived__more">其余 {{ derivedCreated.length - 3 }} 个可在虚拟学习者列表查看</span>
      </span>
    </div>

    <!-- 来源（2026-10-16 卡=身份模板）：本页是从另一张身份卡派生出来的实例。
         给回模板的入口——运营常要从同一张身份卡再派生一个实例。
         2026-11-02 评审 R12：句子里只留「身份卡」一个称呼——此前「本卡…该身份卡…身份卡」
         混着写，读者分不清哪个是当前对象、哪个是来源。 -->
    <section v-if="d.derivedFrom" class="mk-card">
      <div class="mk-card__head">
        <h3 class="mk-card__title">身份来源</h3>
      </div>
      <div class="cd-pad">
        <p class="cd-bg">
          <!-- 句中的跳转是「跑一个动作」而不是「去一个地址」（goTemplate 走 openSubPage，
               要一并设面包屑链，RouterLink 给不了），所以用 button.mk-link —— 与全站
               「链接样式的动作按钮」同一写法，不再写 href="#" 那种假地址（2026-11-02）。 -->
          由身份卡「<button
            type="button"
            class="mk-link"
            @click="goTemplate(d.derivedFrom!.profileId)"
          >{{ d.derivedFrom.name }}</button>」派生，故事池一并沿用。派生不消耗身份卡，可以重复派生。
        </p>
      </div>
    </section>

    <div class="cd-grid">
      <div class="cd-col">
    <!-- 概览事实栅格（mk-facts 原语：div>span+strong 契约）。
         「已创建 N 个实例」落在本卡卡头：KPI 只说「已创建 2」，卡墙上任何一张卡都不显示是哪张建的。 -->
    <section class="mk-card">
      <div class="mk-card__head">
        <h3 class="mk-card__title">概览</h3>
        <div class="mk-card__head-right">
          <!-- 「builtin」是预置卡的占位卡号（卡墙 2026-10-27 判例），不是运营能用的卡号，
               不在概览卡头当读数展示（2026-11-02 评审 R17） -->
          <span v-if="cardKeyText" class="mk-card__meta mono">{{ cardKeyText }}</span>
          <!-- 「已创建 N 个实例」原本是枚带箭头的入口，点进虚拟学习者列表（2026-11-02 用户
               「无意义跳转」）：那个列表不区分来源、也不筛，落地后与侧栏直达无异，入口兑现不了
               「看这张卡建的实例」这个承诺，去掉箭头与跳转，只留读数本身。 -->
          <span v-if="derivedCount > 0" class="mk-card__meta">已创建 {{ derivedCount }} 个实例</span>
        </div>
      </div>
      <div class="cd-pad">
        <div class="mk-facts mk-facts--rows">
          <div><span>学习目标</span><strong>{{ d.goal || '—' }}</strong></div>
          <div><span>账号</span><strong class="mono">{{ d.email || '—（纯档案卡，无账号）' }}</strong></div>
          <div><span>创建时间</span><strong>{{ fmtDate(d.createdAt) }}</strong></div>
          <div><span>来源</span><strong>
            <template v-if="d.sourceRef">
              <!-- 2026-11-11 困惑测试 #48：sourceRef 是卡文档里的批次标签（Frontier-100 F100），
                   不是网址；绑成 href 会得到 href 为字面量的死链接。只有真是 URL 才做链接。 -->
              <a v-if="isHttpUrl(d.sourceRef)" :href="d.sourceRef" target="_blank" rel="noopener" class="mk-link">{{ d.sourceRef }}</a>
              <span v-else :title="SOURCE_REF_TITLE">{{ d.sourceRef }}</span>
            </template>
            <template v-else>{{ sourceText(d) }}</template>
          </strong></div>
          <!-- 内部标识留在这里给核对（2026-11-02 评审 R18）：徽标行不摊给所有人看，
               但版本与内容指纹要能读全值，不能被省略号截断 -->
          <div v-if="internalTags.length">
            <span>标识</span>
            <strong><span class="cd-ident" :title="internalTags.join(' · ')">{{ internalTags.join(' · ') }}</span></strong>
          </div>
        </div>
      </div>
    </section>

    <!-- 人设 -->
    <section class="mk-card">
      <div class="mk-card__head">
        <h3 class="mk-card__title">人设</h3>
      </div>
      <div class="cd-pad cd-sec">
        <p v-if="backgroundLead" class="cd-bg">{{ backgroundLead }}</p>
        <div v-if="d.personaFacts.length" class="mk-facts mk-facts--rows">
          <div v-for="f in d.personaFacts" :key="f.label"><span>{{ f.label }}</span><strong :class="{ 'cd-fact--long': isLongFact(f) }">{{ personaValue(f.label, f.value) }}</strong></div>
        </div>
        <p v-if="!d.background && !d.personaFacts.length" class="mk-empty--line">这张卡没有人设字段。</p>
      </div>
    </section>
      </div>

      <div class="cd-col">
    <!-- 故事池 -->
    <section class="mk-card">
      <div class="mk-card__head">
        <h3 class="mk-card__title">故事池</h3>
      </div>
      <div class="cd-pad cd-sec">
        <article v-for="(s, i) in d.stories" :key="i" class="cd-story">
          <div class="cd-story__title">{{ plainMathText(s.title || '') || `故事 ${i + 1}` }}</div>
          <p v-if="s.opening" class="cd-story__opening">「{{ cleanAuthoringText(plainMathText(s.opening)) }}」</p>
          <ul v-if="s.followUps.length" class="cd-story__hooks">
            <li v-for="(h, hi) in s.followUps" :key="hi">{{ plainMathText(cleanAuthoringText(h)) }}</li>
          </ul>
          <!-- 标签行（2026-11-07 用户「故事池底部标签与正文重复」）：
               领域与故事标题同值是卡库常态，不再把标题原样再印一枚胶囊；
               意图转中文；预算里的 horizon 与 horizonDays 是同一件事的两种写法，只留前者。 -->
          <div class="cd-story__meta">
            <span v-for="b in storyMeta(s)" :key="b.text" class="mk-badge mk-badge--muted" :title="b.title">{{ b.text }}</span>
          </div>
        </article>
        <!-- 后台生成态（2026-12-01）：入库秒回后故事在服务端异步生成。
             三种状态各有明确出口，不再用「无故事池。」把「还没生成」读成「没有」。 -->
        <div
          v-if="storyStatus === 'generating'"
          class="cd-story cd-story--state"
          role="status"
          aria-live="polite"
        >
          <div class="cd-story__title">故事生成中…</div>
          <p class="cd-story__hint">首个故事正在后台生成，完成后这里会自动刷新，不用留在本页等待。</p>
          <MkSkeleton variant="rows" :count="3" :h="12" />
        </div>
        <div
          v-else-if="storyStatus === 'failed'"
          class="cd-story cd-story--state cd-story--failed"
          role="alert"
        >
          <div class="cd-story__title">故事生成失败</div>
          <p class="cd-story__hint">{{ d.storyGenerationError || '本次没生成出故事，可以直接重试。' }}</p>
          <div class="cd-story__acts">
            <button type="button" class="mk-btn mk-btn--sm" :disabled="storyStarting" @click="startStory">
              {{ storyStarting ? '重试中…' : '重试生成' }}
            </button>
          </div>
        </div>
        <div v-else-if="!d.stories.length" class="cd-story cd-story--state">
          <div class="cd-story__title">还没有故事</div>
          <p class="cd-story__hint">故事决定这张卡的开场白与学习需求，生成后可以直接用来创建学习者。</p>
          <div class="cd-story__acts">
            <button type="button" class="mk-btn mk-btn--sm mk-btn--primary" :disabled="storyStarting" @click="startStory">
              {{ storyStarting ? '启动中…' : '生成首个故事' }}
            </button>
          </div>
        </div>
        <button
          v-if="d.stories.length && storyStatus === 'idle'"
          type="button"
          class="mk-btn mk-btn--sm cd-story__add"
          :disabled="storyStarting"
          @click="startStory"
        >{{ storyStarting ? '启动中…' : '+ 新增故事' }}</button>
      </div>
    </section>

    <!-- 随卡资料：备注句整块撤除（2026-11-07 用户「资料与备注」只重复了一遍来源：
         卡库里 notes 恒为「Frontier-100 · Frontier-100 F100（设计情景）」这类批次说明，
         同样的来历在「概览 · 来源」已经有一份）。资料真有内容时才出这张卡。 -->
    <section v-if="d.materials.length" class="mk-card">
      <div class="mk-card__head">
        <h3 class="mk-card__title">随卡资料</h3>
      </div>
      <div class="cd-pad cd-sec">
        <div class="cd-mats">
          <span v-for="m in d.materials" :key="m.title" class="mk-badge mk-badge--muted">{{ materialIcon(m.kind) }} {{ m.title }}</span>
        </div>
      </div>
    </section>
      </div>
    </div>

    <!-- 从卡派生虚拟学习者（与卡墙同一子组件；本页是单卡语境，恒只带这一张卡） -->
    <CardDeriveDialog ref="deriveRef" @created="onDerived" />
  </div>
  <div v-else class="mk-page">
    <div v-if="loading" class="cd-pad cd-sec">
      <MkSkeleton variant="identity" />
      <MkSkeleton variant="rows" :count="3" />
    </div>
    <MkEmptyState
      v-else
      tone="error"
      :title="loadError ? '卡详情加载失败' : '卡不存在或已删除'"
      :description="loadError || ''"
      action-text="重试"
      :action-busy="loading"
      action-busy-text="重试中…"
      @action="load()"
    >
      <!-- 顶栏刷新已覆盖本页，但详情取数失败时页内仍要有一个就地重试（失败不得只能离开） -->
      <button type="button" class="mk-btn mk-btn--ghost" @click="closeSubPage()">返回学习者卡库</button>
    </MkEmptyState>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import MkDetailHero from '@/components/mk/MkDetailHero.vue'
import CardDeriveDialog from './CardDeriveDialog.vue'
import MkSkeleton from '@/components/mk/MkSkeleton.vue'
import MkEmptyState from '@/components/mk/MkEmptyState.vue'
import { subPage, closeSubPage, openSubPage, setSubPageLabel } from './store'
import { adminVirtualLearnersApi } from '@/api/adminApi'
import { errMsg, liveRefreshSeq } from './live'
import { formatTime } from './cockpitFormat'
import { toast } from '@/utils/toast'
import { isInternalTag, isPlaceholderCardKey, tagDisplayText } from './cardTags'
import { cardDisplayTitle, isWallHiddenTag, tierLabel, TIER_RE, knowledgeLevelText } from './cardDisplay'
import { plainMathText } from './plainText'

/* 文案单源（R6 复读单源化）：hero 副文与来源徽章悬停释共用一份 */
const PRESET_SYNC_NOTE = '平台预置角色（卡库内「一键加载」同步）'

interface CardDetail {
  profileId: string
  /** 本卡已派生实例数（后端与卡墙同一聚合）；旧服务端无此字段时前端自行统计 */
  derivedCount?: number
  /** 模板卡是纯档案（2026-10-29），没有账号 → null */
  userId: string | null
  cardKey: string | null
  name: string
  goal: string
  knowledgeLevel: string
  tags: string[]
  preset: boolean
  sourceKind: string | null
  sourceRef: string | null
  email: string | null
  notes: string | null
  createdAt: string
  personaFacts: Array<{ label: string; value: string }>
  nickname: string | null
  nameHint: string | null
  background: string | null
  stories: Array<{
    title: string | null
    opening: string | null
    followUps: string[]
    domain: string | null
    intentType: string | null
    schoolAnchor: string | null
    budget: Record<string, unknown>
  }>
  materials: Array<{ kind: string; title: string }>
  derivedFrom: { profileId: string; cardKey: string | null; name: string } | null
  /** 后台首个故事生成状态（2026-12-01）：idle / generating / failed，存于 profile.storyGeneration */
  storyGenerationStatus?: 'idle' | 'generating' | 'failed'
  storyGenerationError?: string | null
  storyGenerationStartedAt?: string | null
}

const d = ref<CardDetail | null>(null)
/** 页头标题：与卡墙同一口径（「想解决并发编程」+「并发编程：…」合成一句），
 *  并做 LaTeX 纯文本化（2026-12-01：`$lg p-h$` 这类源码不该出现在标题上） */
const pageTitle = computed(() => (
  d.value ? cardDisplayTitle(plainMathText(d.value.name), plainMathText(d.value.goal)) : ''
))
const loading = ref(true)
/** 取数失败原因：网络/500 与「卡不存在」是两件事，此前 catch 只弹 toast，
    页面仍渲染「卡不存在或已删除」，把「没拉到」说成「没有」。 */
const loadError = ref('')
/** 本卡派生出的实例数（列表接口每行的 profile.derivedFrom.profileId 指向来源卡） */
const derivedCount = ref(0)
const profileId = computed(() => (subPage.value?.view === 'card' ? subPage.value.id || '' : ''))

async function loadDerivedCount(pid: string) {
  try {
    const res = await adminVirtualLearnersApi.getVirtualLearners({ limit: 1000 })
    const body = res.data?.data ?? res.data ?? {}
    const items = Array.isArray(body.profiles) ? body.profiles : Array.isArray(body.items) ? body.items : []
    derivedCount.value = items.filter((it: Record<string, unknown>) => {
      const p = (it.profile || {}) as Record<string, unknown>
      const df = (p.derivedFrom || {}) as Record<string, unknown>
      return String(df.profileId || '') === pid
    }).length
  } catch {
    /* 读数为空不是错误态：保持 0，页面其余部分照常可用 */
    derivedCount.value = 0
  }
}

async function load(silent = false) {
  const pid = profileId.value
  if (!pid) return
  if (!silent) {
    loading.value = true
    loadError.value = ''
  }
  try {
    const res = await adminVirtualLearnersApi.cardsDetail(pid)
    d.value = (res.data?.data ?? res.data) as CardDetail
    // 深链/刷新/从卡墙进入时 subPage 只有 id（面包屑退化成裸 ID），加载出名字后回填。
    // id 守卫：慢响应返回时用户可能已切到别的实体详情，不能把别家的面包屑改名。
    if (d.value?.name && subPage.value?.id === pid) setSubPageLabel(plainMathText(d.value.name))
    /* 同源读数优先：后端 cardsDetail 直接给全表聚合，前端不再拉 1000 条自己数
       （超过 1000 或该请求失败时，旧路径会让详情与卡墙「已派生 N」对不上） */
    if (typeof d.value?.derivedCount === 'number') derivedCount.value = d.value.derivedCount
    else void loadDerivedCount(pid)
  } catch (e) {
    // 后台轮询失败不弹 toast、不清掉页面：保持当前故事/生成态，下一次轮询再试
    if (!silent) {
      const msg = errMsg(e) || '卡详情加载失败'
      toast.error(msg)
      loadError.value = msg
    }
  } finally {
    if (!silent) loading.value = false
  }
}

/* ===== 后台故事生成（2026-12-01）=====
   卡详情轮询 profile.storyGeneration：generating 时每 4s 静默重取详情，
   完成后故事池/开场白自动出现并停表；失败则给出原因与重试入口。
   状态存在 profile JSON 上，刷新页面 / 换设备仍然成立（不是前端临时开关）。 */
const storyStatus = computed<'idle' | 'generating' | 'failed'>(
  () => d.value?.storyGenerationStatus || 'idle'
)
const storyStarting = ref(false)
const STORY_POLL_MS = 4000
let storyPollTimer: ReturnType<typeof setInterval> | null = null
function stopStoryPoll() {
  if (!storyPollTimer) return
  clearInterval(storyPollTimer)
  storyPollTimer = null
}
function ensureStoryPoll() {
  if (storyStatus.value !== 'generating' || storyPollTimer) return
  storyPollTimer = setInterval(() => { void load(true) }, STORY_POLL_MS)
}
watch(storyStatus, (status) => {
  if (status === 'generating') ensureStoryPoll()
  else stopStoryPoll()
})
onUnmounted(stopStoryPoll)

/** 生成/重试：POST 只负责起后台任务（202 秒回），状态由轮询接管 */
async function startStory() {
  const pid = d.value?.profileId
  if (!pid || storyStarting.value) return
  storyStarting.value = true
  try {
    await adminVirtualLearnersApi.startVirtualLearnerStoryGeneration(pid)
    if (d.value) {
      d.value.storyGenerationStatus = 'generating'
      d.value.storyGenerationError = null
    }
    ensureStoryPoll()
  } catch (e) {
    toast.error(`启动故事生成失败：${errMsg(e)}`)
  } finally {
    storyStarting.value = false
  }
}

/** 回派生来源的身份卡（本卡是实例时才有入口；label 用视图名，避免「同名卡 / 同名卡」） */
function goTemplate(sourceCardId: string) {
  /* from 描述「从哪一页点进来的」（store 的叠链规则），必须写**当前页**（这张实例卡），
     不能写目标卡——此前传的是目标模板 id，面包屑退回来等于原地不动。 */
  openSubPage('card', sourceCardId, { from: { view: 'card', id: profileId.value, label: '派生实例' } })
}

/* 人设首段与「背景」字段取的是同一份原文：有背景字段时不再先铺一遍无字段名的长段落，
   否则同一段话在 22 个字段里出现两次（2026-11-02 评审 R10） */
const backgroundLead = computed(() => {
  const bg = (d.value?.background || '').trim()
  if (!bg) return ''
  return (d.value?.personaFacts || []).some((f) => f.label === '背景') ? '' : cleanAuthoringText(plainMathText(bg))
})
/**
 * 徽标行只放运营标签：内部标记（preset: / hash: / vN）改到概览「标识」一行全值展示；
 * 批次标签（frontier-100）与卡号 frontier-F100 是同一件事，样本意图（repair / negative）
 * 属于故事池的意图字段——三者都不再在这一行重复（2026-11-07 用户「中英混杂、和标题重复」）。
 * 2026-12-01：sourceType / goalType（study / exam_prep）与样本意图统一走 cardTags.tagDisplayText，
 * 此前这里只译了 repair/negative/mastery，预置卡的英文枚举会裸出到徽标行。
 */
const visibleTags = computed(() => {
  const out: string[] = []
  for (const t of d.value?.tags || []) {
    if (isInternalTag(t) || isWallHiddenTag(t)) continue
    // 档位码单独一档：A–E / F1–F5B 印成「F5B · 分诊负样本」（与卡墙、筛选下拉同口径）
    const text = TIER_RE.test(String(t).trim()) ? tierLabel(String(t)) : tagDisplayText(t)
    if (!out.includes(text)) out.push(text)
  }
  return out
})
const internalTags = computed(() => (d.value?.tags || []).filter((t) => isInternalTag(t)))
/** 占位卡号（builtin）与内部 id 不进概览卡头（卡墙 2026-10-27 同判例） */
const cardKeyText = computed(() => {
  const c = d.value
  const key = (c?.cardKey || '').trim()
  if (!key || isPlaceholderCardKey(key)) return ''
  if (key === c?.profileId || key === c?.userId) return ''
  return key
})
function sourceText(c: Pick<CardDetail, 'preset' | 'sourceKind' | 'derivedFrom'>): string {
  /* 派生卡不是卡墙上的身份卡，也不该读成「自建」——它有自己的来源身份卡（2026-11-02 评审 R11） */
  if (c.derivedFrom) return '派生'
  if (c.preset) return '预置'
  if (c.sourceKind === 'web') return 'web'
  if (c.sourceKind === 'synthetic') return '合成'
  return '自建'
}
function sourceBadge(c: Pick<CardDetail, 'preset' | 'sourceKind' | 'derivedFrom'>): string {
  if (c.derivedFrom) return 'mk-badge--muted'
  if (c.preset) return 'mk-badge--info'
  if (c.sourceKind === 'web') return 'mk-badge--ok'
  return 'mk-badge--muted'
}
function sourceTitle(c: Pick<CardDetail, 'preset' | 'sourceKind' | 'derivedFrom'>): string {
  if (c.derivedFrom) return `来源：由身份卡「${c.derivedFrom.name}」派生`
  if (c.preset) return PRESET_SYNC_NOTE
  if (c.sourceKind === 'web') return '来源：网络采集卡'
  if (c.sourceKind === 'synthetic') return '来源：合成生成卡'
  return '后台手动 / AI 创建'
}
/* 知识水平译名单源化（2026-11-22 审计 P3）：原三档映射漏 elementary（裸出英文），
   且与画像/创建侧同字段两套名字——改用 cardDisplay.knowledgeLevelText 四级词表 */
function levelText(level: string): string {
  return knowledgeLevelText(level)
}
/** 等级徽章的悬停释（2026-11-11 困惑测试 #46）：它与档位徽章（A–E / F1–F5B）是两个维度，
 *  第一次看卡的人会把「入门」当成档位名。 */
function levelTitle(level: string): string {
  const name = knowledgeLevelText(level)
  return `知识水平：${name === '—' ? '未标注' : name}（与卡库档位 A–E / F1–F5B 是两个维度）`
}
/** 来源标识的悬停释（2026-11-11 困惑测试 #48）：读到「Frontier-100 F100」的人不知道它是什么。 */
const SOURCE_REF_TITLE = '来源标识：卡文档导入时写入的批次标签，不是可跳转网址。例如 Frontier-100 = 前沿 100 张评测基线、Golden-100 = 基准 100 张'
function isHttpUrl(v: string): boolean {
  return /^https?:\/\//i.test(String(v || '').trim())
}
/** 人设字段的枚举值 → 运营词（后端原样下发 reading / necessity / minimal / high；
    2026-10-23 走查「卡片详情人设表在写英文码」，同页等级/预算都已中文化，这里补齐） */
const PERSONA_ENUM_ZH: Record<string, Record<string, string>> = {
  // doing / watching / thinking / feeling 是 Kolb 学习风格枚举，预置卡里成规模出现；
  // 此前只映射到 reading/video/practice 等十种，`doing` 会裸出英文（2026-12-01 走查）。
  学习风格: {
    reading: '阅读型', video: '视频型', practice: '实践型', project: '项目型', quiz: '测验型',
    study: '系统学习', mixed: '混合型',
    doing: '实践型', watching: '观察型', thinking: '思考型', feeling: '体验型'
  },
  动机类型: { necessity: '必要型', interest: '兴趣型', curiosity: '好奇型', 'external-pressure': '外部压力', career: '职业目标', achievement: '成就型', 'problem-solving': '问题驱动' },
  可用时间: { minimal: '碎片时间', moderate: '适中', abundant: '充裕', short: '短', long: '长' },
  技术熟练度: { high: '高', medium: '中', low: '低' },
  数字素养: { high: '高', medium: '中', low: '低' },
  认知负荷容忍: { high: '高', medium: '中', low: '低' },
  认知风格: { intuitive: '直觉型', logical: '逻辑型', visual: '视觉型', practical: '实践型', mixed: '混合型' }
}
function personaValue(label: string, value: string): string {
  return cleanAuthoringText(plainMathText(PERSONA_ENUM_ZH[label]?.[value] || value))
}

/* 作者/评测元数据漏进人设（2026-11-11 困惑测试 #50）：8/200 张卡的 background / followUps
   带「预期：primary_block_type = emotion_relationship + support_need = emotional」这类程序字段。
   卡文档暂不重导（改数据要跑 fix-cards.mjs + 覆盖导入），先在展示层整句剔除：
   标记子句只去标注，同一句里的人物描述照留；全被剔空时回退原文，避免出现空背景。
   标记清单与 virtual-learners/cards/fix-cards.mjs 的 MARK 同源（只取元数据类，不含行为指令）。 */
const AUTHORING_MARK_RE = /预期：|primary_block_type|support_need|emotion_relationship|not_judgeable|physical_internalized|oneoff_operation|environment_tooling|permission_process|platform_judgment/
function cleanAuthoringText(text: string): string {
  const s = String(text || '')
  if (!AUTHORING_MARK_RE.test(s)) return s
  const kept = s.split(/(?<=[。！？；\n])/).filter((sent) => !AUTHORING_MARK_RE.test(sent))
  const out = kept.join('').trim()
  return out || s
}
/** 预算键 → 中文 + 单位（2026-11-07：此前直接拼英文键，出现「horizon 无期限」这种中英混杂） */
const BUDGET_LABEL: Record<string, { label: string; unit: string }> = {
  dailyMinutes: { label: '每日', unit: ' 分钟' },
  weeklyHours: { label: '每周', unit: ' 小时' },
  expectedHours: { label: '预期', unit: ' 小时' },
  horizonDays: { label: '周期', unit: ' 天' }
}
/** 故事意图的运营词（后端下发 repair / negative / mastery） */
const INTENT_ZH: Record<string, string> = { repair: '修复型', negative: '负样本', mastery: '掌握型' }

/** 人设字段里的长文本（背景这类整段说明）不该跟着字段名一起加粗 */
function isLongFact(f: { label: string; value: string }): boolean {
  return f.label === '背景' || String(f.value || '').trim().length > 30
}

/** 故事池的元信息胶囊：同标题的领域、中文意图、去重后的预算 */
function storyMeta(s: CardDetail['stories'][number]): Array<{ text: string; title: string }> {
  const out: Array<{ text: string; title: string }> = []
  const title = plainMathText(String(s.title || '')).replace(/\s+/g, '')
  const domain = plainMathText(String(s.domain || '').trim())
  if (domain && domain.replace(/\s+/g, '') !== title) out.push({ text: domain, title: domain })
  if (s.intentType) {
    const zh = INTENT_ZH[s.intentType] || s.intentType
    out.push({ text: `意图：${zh}`, title: `意图类型：${s.intentType}` })
  }
  if (s.schoolAnchor) out.push({ text: s.schoolAnchor, title: s.schoolAnchor })
  const b = (s.budget || {}) as Record<string, unknown>
  const hasHorizon = b.horizon != null && String(b.horizon).trim() !== ''
  for (const [k, v] of Object.entries(b)) {
    if (v == null || String(v).trim() === '') continue
    // horizon 是「周期」的自然语言写法，horizonDays 是同一个量的天数——两句一起说就是复读
    if (k === 'horizonDays' && hasHorizon) continue
    if (k === 'horizon') { out.push({ text: `周期：${String(v)}`, title: '周期' }); continue }
    const meta = BUDGET_LABEL[k]
    if (!meta) { out.push({ text: `${k} ${String(v)}`, title: k }); continue }
    out.push({ text: `${meta.label} ${String(v)}${meta.unit}`, title: `${meta.label}：${String(v)}${meta.unit}` })
  }
  return out
}
function materialIcon(kind: string): string {
  const map: Record<string, string> = { book: '书', course: '课', syllabus: '纲', note: '记' }
  return map[kind] || '记'
}
function fmtDate(iso: string): string {
  if (!iso) return '—'
  // 全站口径 `YYYY-MM-DD HH:mm`（原 toLocaleString 出 2026/11/6 21:59:59）
  return Number.isNaN(new Date(iso).getTime()) ? '—' : formatTime(iso)
}

/* ===== 派生（从这张卡创建虚拟学习者）=====
   成功后回刷本卡：派生不消耗身份卡，运营常会连着造几个实例。 */
/** 派生出的虚拟学习者（成功创建的实例）：本页直接给画像入口，不必回列表找。 */
interface DerivedInstance { profileId: string; name: string; taskCount?: number }
const derivedCreated = ref<DerivedInstance[]>([])
/* 同一组件实例从卡 A 详情切到卡 B 时，A 的派生结果条不能跟过来 */
watch(profileId, (pid, old) => {
  if (pid !== old) derivedCreated.value = []
})

const deriveRef = ref<InstanceType<typeof CardDeriveDialog> | null>(null)
function openDerive() {
  const pid = d.value?.profileId
  if (!pid) return
  deriveRef.value?.openWith([pid])
}
/** 从卡详情直接进新实例的画像页；返回落回本卡（from 链），不会丢当前卡。 */
function openCreated(c: DerivedInstance) {
  const cardId = d.value?.profileId
  if (!cardId || !c.profileId) return
  openSubPage('virtual', c.profileId, {
    from: { view: 'card', id: cardId, label: pageTitle.value }
  })
}
function onDerived(created: DerivedInstance[]) {
  derivedCreated.value = Array.isArray(created) ? created : []
  void load()
}

onMounted(load)
/* 顶栏刷新：与旧 hero 刷新钮同一入口 */
watch(liveRefreshSeq, () => { void load() })
</script>

<style scoped>
.cd-pad { padding: 16px; }
/* 派生结果条：标题与画像入口同排，窄屏换行；颜色走 mk-alert--ok 的 token */
.cd-derived {
  display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px 16px;
  margin: 12px 0 0; font-size: var(--mk-fs-micro);
}
.cd-derived__acts { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 12px; min-width: 0; }
.cd-derived__more { color: var(--mk-muted); }
/* 双栏（2026-11-07 用户「四张满宽卡片太松散」）：宽屏左 38% 放概览 + 人设，
   右 62% 放故事池；窄屏回单列，顺序不变。 */
.cd-grid { display: grid; gap: 16px; grid-template-columns: minmax(0, 1fr); }
.cd-col { display: grid; gap: 16px; align-content: start; min-width: 0; }
@media (min-width: 1024px) {
  .cd-grid { grid-template-columns: minmax(0, 38fr) minmax(0, 62fr); align-items: start; }
}
/* 长文本字段（背景这类整段说明）恢复常规字重：mk-facts 的值默认 <strong> 加粗，
   一行 60 字全加粗读完眼睛发累（2026-11-07 用户「大段正文全加粗」）。 */
.cd-fact--long { font-weight: 400; line-height: 1.65; }
.cd-sec { display: grid; gap: 10px; }
.cd-bg { margin: 0; font-size: var(--mk-fs-body); line-height: 1.6; color: var(--mk-ink); white-space: pre-wrap; }
.cd-story { display: grid; gap: 6px; min-width: 0; padding: 12px 14px; border: 1px solid var(--mk-line); border-radius: var(--mk-radius-lg); background: var(--mk-surface-2); }
.cd-story__title { font-size: var(--mk-fs-body); font-weight: 700; color: var(--mk-ink); }
.cd-story__opening { margin: 0; font-size: var(--mk-fs-body); line-height: 1.6; color: var(--mk-ink); }
.cd-story__hooks { margin: 0; padding-left: 18px; display: grid; gap: 2px; }
.cd-story__hooks li { font-size: var(--mk-fs-micro); line-height: 1.5; color: var(--mk-muted); }
/* 生成态 / 空态 / 失败态：同一个故事卡壳，虚线表示「还不是一条故事」 */
.cd-story--state { border-style: dashed; background: var(--mk-surface); }
.cd-story--failed { border-color: color-mix(in srgb, var(--mk-red) 34%, var(--mk-line)); }
.cd-story__hint { margin: 0; font-size: var(--mk-fs-micro); line-height: 1.6; color: var(--mk-muted); }
.cd-story__acts { display: flex; flex-wrap: wrap; gap: 8px; }
.cd-story__add { justify-self: start; }
/* min-width:0 让 flex/grid 子项可收缩；徽章全局 nowrap 且无上限，长 domain 会在 349px 容器里撑到 483px 溢出。 */
.cd-story__meta { display: flex; flex-wrap: wrap; gap: 4px; min-width: 0; }
.cd-story__meta :deep(.mk-badge) { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cd-mats { display: flex; flex-wrap: wrap; gap: 4px; }
/* 标识行：hash 是 64 位十六进制长串，预设卡还会追加 `preset:…`。
   2026-12-01 用户走查：`white-space:nowrap + overflow-x:auto` 在详情双栏里仍把卡片顶出边界
   （mk-facts 的 strong 是 grid 子项，min-width:auto 不会让内部滚动条生效）。
   改为可在任意字符处换行：长串折成两行，完整值仍全文可读，不再越出卡框。 */
.cd-ident {
  display: block;
  max-width: 100%;
  min-width: 0;
  font-family: var(--mk-mono);
  white-space: normal;
  overflow-wrap: anywhere;
  word-break: break-all;
}
.mono { font-family: var(--mk-mono); }
</style>
