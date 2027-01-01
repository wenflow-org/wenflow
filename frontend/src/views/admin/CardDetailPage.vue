<template>
  <!-- 卡详情二级页（2026-10-06 抽屉退役：用户不喜欢抽屉设计，按 SkillDetail/PathDetail 家族判例
       改标准二级页 ?view=card&id=<profileId>）。卡=身份模板：本页只呈现静态卡片内容与
       「派生学习者」；运行 / 记忆属于派生出来的实例，不在卡库开运行入口
       （2026-10-24 用户「卡不是静态的吗」）。 -->
  <div v-if="d" class="mk-page cd">
    <!-- 页头不再挂「平台预置角色（卡库内「一键加载」同步）」副文（2026-11-02 文案清理）：
         同一句就是右侧「预置」来源徽章的悬停释（sourceTitle），屏上再说一遍属复述；
         「卡库内『一键加载』同步」还是隔空指路。徽章留释，副文撤。 -->
    <!-- 首字圆形头像撤除（2026-11-07）：卡名恒以「想解决」开头，200 张卡画出来是同一个字，
         既不是识别信息，还把标题推到右侧。标题本身已是合并后的一句（见 cardDisplayTitle）。 -->
    <MkDetailHero :title="pageTitle" :sub="behaviorSummary">
      <template #pills>
        <span class="mk-badge" :class="sourceBadge(d)" :title="sourceTitle(d)">{{ sourceText(d) }}</span>
        <span class="mk-badge mk-badge--muted" :title="levelTitle(d.knowledgeLevel)">{{ levelText(d.knowledgeLevel) }}</span>
        <!-- 徽标行只放运营读得懂的标签：preset: / hash: / vN 这类内部标记改到「概览 · 标识」
             一行里带全值展示（2026-11-02 评审 R18，卡墙 2026-10-24 已同规则） -->
        <span v-for="t in visibleTags.slice(0, 4)" :key="t" class="mk-badge mk-badge--muted" :title="t">{{ t }}</span>
        <span v-if="visibleTags.length > 4" class="mk-badge mk-badge--muted" :title="visibleTags.join(' · ')">+{{ visibleTags.length - 4 }}</span>
      </template>
      <template #actions>
        <!-- 低频管理动作收进 ⋯（2026-12-12）：卡库此前没有删除入口，导入错卡只能走接口。
             只对自建/导入卡显示；预置卡不出现入口，已派生的卡置灰说明下一步。 -->
        <div v-if="d && !d.preset" class="mk-menu cd-more">
          <button
            type="button"
            class="mk-menu__btn"
            aria-label="更多操作"
            aria-haspopup="menu"
            :aria-expanded="menuOpen"
            @click.stop="toggleMenu('card')"
          >⋯</button>
          <div v-if="menuOpen" class="mk-menu__pop" role="menu" aria-label="更多操作" :style="popStyle" @click.stop>
            <button
              type="button"
              class="mk-menu__item mk-menu__item--danger"
              role="menuitem"
              :disabled="!canDelete || deleting"
              :title="deleteBlockedReason || '删除这张自建/导入卡'"
              @click="removeCard"
            >{{ deleting ? '删除中…' : '删除卡' }}</button>
          </div>
        </div>
        <button
          type="button"
          class="mk-btn mk-btn--primary"
          @click="openDerive"
        >派生学习者</button>
      </template>
    </MkDetailHero>

    <!-- 派生结果常驻条（2026-11-11 第二轮走查）：创建成功后弹层关闭，本页原先只回刷「已创建 N」，
         没有去新实例的入口，运营得回虚拟学习者列表再找人。这里直接给画像入口。 -->
    <div v-if="derivedCreated.length" class="cd-derived mk-alert mk-alert--ok" role="status">
      <span>已派生 {{ derivedCreated.length }} 个学习者</span>
      <span class="cd-derived__acts">
        <button
          v-for="c in derivedCreated.slice(0, 3)"
          :key="c.profileId"
          type="button"
          class="mk-link"
          :title="`查看「${c.name}」的虚拟画像`"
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
      <!-- 左主栏 62%（2026-12-03 用户走查）：只放结构化人设——原先 38% 窄栏把 20+ 行键值
           叠成一根超长条，右栏故事只有一条、下面整片留空。事实读数与故事/实例一起归右辅栏。 -->
      <div class="cd-col cd-col--main">
    <!-- 人设（2026-12-03 三层重构）：行为标签提到页头副标题；基础属性 4 列网格；
         背景 / 既往尝试通栏；心理与学习机制并排两块。短值不再各占一整行。 -->
    <section class="mk-card">
      <div class="mk-card__head">
        <h3 class="mk-card__title">人设</h3>
      </div>
      <div class="cd-pad cd-sec">
        <p v-if="backgroundLead" class="cd-bg">{{ backgroundLead }}</p>
        <!-- 基础属性：2 行 × 4 列紧凑网格 -->
        <div v-if="basicFacts.length" class="cd-basic">
          <div v-for="f in basicFacts" :key="f.label" class="cd-basic__cell">
            <span class="cd-basic__label">{{ f.label }}</span>
            <strong class="cd-basic__val" :title="personaValue(f.label, f.value)">{{ personaValue(f.label, f.value) }}</strong>
          </div>
        </div>
        <!-- 叙事背景：通栏整段 -->
        <div v-if="narrativeFacts.length" class="cd-narr">
          <div v-for="f in narrativeFacts" :key="f.label" class="cd-narr__item">
            <span class="cd-narr__label">{{ f.label }}</span>
            <p class="cd-narr__text">{{ cleanAuthoringText(plainMathText(f.value)) }}</p>
          </div>
        </div>
        <!-- 双栏特质区：左心理与表达、右学习机制 -->
        <div v-if="psychFacts.length || learnFacts.length" class="cd-traits">
          <div v-if="psychFacts.length" class="cd-traits__block">
            <h4 class="cd-traits__title">心理与表达</h4>
            <div class="cd-traits__grid">
              <div v-for="f in psychFacts" :key="f.label" class="cd-trait">
                <span>{{ f.label }}</span>
                <strong>{{ personaValue(f.label, f.value) }}</strong>
              </div>
            </div>
          </div>
          <div v-if="learnFacts.length" class="cd-traits__block">
            <h4 class="cd-traits__title">学习机制</h4>
            <div class="cd-traits__grid">
              <div v-for="f in learnFacts" :key="f.label" class="cd-trait">
                <span>{{ f.label }}</span>
                <strong>{{ personaValue(f.label, f.value) }}</strong>
              </div>
            </div>
          </div>
        </div>
        <!-- 其余档案：不丢字段，收在末尾两列里 -->
        <div v-if="otherFacts.length" class="cd-other">
          <h4 class="cd-traits__title">其他档案</h4>
          <div class="mk-facts mk-facts--rows">
            <div v-for="f in otherFacts" :key="f.label"><span>{{ f.label }}</span><strong :class="{ 'cd-fact--long': isLongFact(f) }">{{ personaValue(f.label, f.value) }}</strong></div>
          </div>
        </div>
        <p v-if="!d.background && !d.personaFacts.length" class="mk-empty--line">这张卡没有人设字段。</p>
      </div>
    </section>

    <!-- 概览（2026-12-05 用户走查 P0）：原先在右辅栏顶部，而左主栏只有一张很矮的人设卡，
         左下半屏空出 60%+ 纯黑；右栏却连叠概览/故事池/已派生实例/技术标识四张。
         现在概览与「已派生实例」下移到左栏紧接人设，右栏专注故事池与技术标识，
         两栏高度自然咬合。 -->
    <section class="mk-card">
      <div class="mk-card__head">
        <h3 class="mk-card__title">概览</h3>
      </div>
      <div class="cd-pad">
        <div class="mk-facts mk-facts--rows">
          <div><span>学习目标</span><strong>{{ d.goal || '—' }}</strong></div>
          <div><span>派生状态</span><strong>{{ derivedCount > 0 ? `已派生 ${derivedCount} 个学习者` : '尚未派生' }}</strong></div>
        </div>
      </div>
    </section>

    <!-- 已派生实例（2026-12-05 从右辅栏下移到左主栏，紧接概览）：与概览同属「这张卡被怎么用」，
         放一起读才连贯；同时把左栏原本大段空黑填上。点实例直接进画像（from 链落回本卡）。 -->
    <section class="mk-card">
      <div class="mk-card__head">
        <h3 class="mk-card__title">已派生实例</h3>
        <span v-if="derivedCount" class="mk-card__meta">{{ derivedCount }} 个</span>
      </div>
      <div class="cd-pad cd-sec">
        <button
          v-for="it in derivedInstances.slice(0, 6)"
          :key="it.profileId"
          type="button"
          class="cd-inst"
          :title="`打开「${it.name}」的虚拟画像`"
          @click="openInstance(it)"
        >
          <span class="cd-inst__name">{{ it.name }}</span>
          <span class="cd-inst__go">画像 →</span>
        </button>
        <!-- 空态文案（2026-12-05 走查）：原「还没有实例，派生会拿到身份卡，可以重新派生」
             把「派生会拿到身份卡」与「可以重新派生」两句叠在一起，读起来拗口且重复。 -->
        <p v-if="!derivedCount" class="cd-story__hint">同一张身份卡支持多次派生。</p>
        <p v-else-if="derivedCount > derivedInstances.length" class="cd-story__hint">其余 {{ derivedCount - derivedInstances.length }} 个可在虚拟学习者列表查看。</p>
      </div>
    </section>
      </div>

      <aside class="cd-col cd-col--side">
    <!-- 故事池 -->
    <section class="mk-card">
      <div class="mk-card__head">
        <h3 class="mk-card__title">故事池</h3>
      </div>
      <div class="cd-pad cd-sec">
        <article v-for="(s, i) in d.stories" :key="i" class="cd-story">
          <!-- 故事标题（2026-12-05 走查 P0）：合成卡的故事标题与页面 H1 是同一句
               （都是 cardDisplayTitle 合并出的学习目标）。只有一个故事时再印一遍纯属复读，
               改印中性序号；多故事时仍保留标题（此时它是区分信息）。 -->
          <div class="cd-story__title">{{ storyHeading(s, i) }}</div>
          <p v-if="s.opening" class="cd-story__opening">「{{ cleanAuthoringText(plainMathText(s.opening)) }}」</p>
          <ul v-if="storyHooks(s).length" class="cd-story__hooks">
            <li v-for="(h, hi) in storyHooks(s)" :key="hi">{{ h }}</li>
          </ul>
          <!-- 标签行（2026-11-07 用户「故事池底部标签与正文重复」）：
               领域与故事标题同值是卡库常态，不再把标题原样再印一枚胶囊；
               意图转中文；预算里的 horizon 与 horizonDays 是同一件事的两种写法，只留前者。 -->
          <div class="cd-story__meta">
            <span v-for="b in storyMeta(s)" :key="b.text" class="mk-badge mk-badge--muted" :title="b.title">{{ b.text }}</span>
          </div>
          <div v-if="storyAnchorFields(s).length" class="cd-story__anchor">
            <div v-for="f in storyAnchorFields(s)" :key="f.label" class="cd-story__anchor-row"><span class="cd-story__anchor-k">{{ f.label }}</span><span class="cd-story__anchor-v">{{ f.value }}</span></div>
          </div>
          <details v-if="hasStoryDeep(s)" class="cd-story__deep">
            <summary>故事大纲、隐藏误区与披露计划</summary>
            <div class="cd-story__deep-body">
              <p v-if="s.storyOutline"><b>故事大纲：</b>{{ plainMathText(s.storyOutline) }}</p>
              <p v-if="s.triggerEvent"><b>触发事件：</b>{{ plainMathText(s.triggerEvent) }}</p>
              <p v-if="s.misdiagnosis"><b>典型误诊：</b>{{ plainMathText(s.misdiagnosis) }}</p>
              <p v-if="s.hiddenDetails?.length"><b>隐藏细节：</b>{{ s.hiddenDetails.map((x) => plainMathText(x)).join('；') }}</p>
              <p v-if="s.disclosurePlan && Object.keys(s.disclosurePlan).length"><b>披露计划：</b>{{ formatDisclosure(s.disclosurePlan) }}</p>
            </div>
          </details>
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
          <p class="cd-story__hint">故事决定这张卡的开场白与学习需求，生成后可以直接用来派生学习者。</p>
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

    <!-- 技术标识（默认折叠）：64 位指纹与占位邮箱属于核对面，不该铺在首屏最显眼处。
         默认只露短 ID；展开后可读全值并逐个复制。 -->
    <details class="mk-card cd-tech">
      <summary class="cd-tech__summary">
        <h3 class="mk-card__title">技术标识</h3>
        <span class="cd-tech__short mono" :title="d.profileId">{{ shortProfileId }}</span>
        <span class="cd-tech__toggle">展开</span>
      </summary>
      <div class="cd-pad cd-sec">
        <div class="mk-facts mk-facts--rows">
          <div v-if="emailText"><span>账号</span><strong class="mono">{{ emailText }}</strong></div>
          <div v-if="cardKeyText"><span>卡号</span><strong class="mono">{{ cardKeyText }}</strong></div>
          <div v-if="hashTag" class="cd-tech__hashrow">
            <span>内容标识</span>
            <strong class="mono"><span class="cd-ident">{{ shortHash }}</span></strong>
            <button type="button" class="mk-link cd-tech__copy" @click="copyText(hashTag, '内容标识')">复制</button>
          </div>
          <div v-if="internalTags.length && internalTagsWithoutHash.length">
            <span>内部标识</span>
            <strong><span class="cd-ident">{{ internalTagsWithoutHash.join(' · ') }}</span></strong>
          </div>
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
        </div>
      </div>
    </details>
      </aside>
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
import { personaDisplayName, cardDisplayTitle, isWallHiddenTag, tierLabel, TIER_RE, knowledgeLevelText, stripTemplateBackground } from './cardDisplay'
import { plainMathText } from './plainText'
import { askConfirm } from './useConfirm'
import { storyAnchorFields } from './cardStoryAnchor'
import './sim-responsive.css'
import { useRowMenu } from './useRowMenu'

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
    storyOutline?: string | null
    triggerEvent?: string | null
    followUps: string[]
    hiddenDetails?: string[]
    misdiagnosis?: string | null
    disclosurePlan?: Record<string, unknown> | null
    domain: string | null
    intentType: string | null
    /** 接口实际回传对象（textbook / examScope / schoolPace）；兼容历史 JSON 字符串 */
    schoolAnchor: string | Record<string, unknown> | null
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
/** 本卡派生出的实例数 + 实例清单（列表接口每行的 profile.derivedFrom.profileId 指向来源卡） */
const derivedCount = ref(0)
/** 右栏「已派生实例」清单（最多展示 6 个，其余只报数） */
const derivedInstances = ref<DerivedInstance[]>([])
const profileId = computed(() => (subPage.value?.view === 'card' ? subPage.value.id || '' : ''))

/* 删卡（2026-12-12）：仅自建/导入、且没有派生实例的模板卡可删。 */
const { menuOpen, toggleMenu, closeMenu, popStyle } = useRowMenu()
const deleting = ref(false)
const deleteBlockedReason = computed(() =>
  derivedCount.value > 0
    ? `已有 ${derivedCount.value} 个派生实例，请先到虚拟学习者列表删除实例`
    : ''
)
const canDelete = computed(() => !!d.value && !d.value.preset && !deleteBlockedReason.value)

async function removeCard() {
  closeMenu()
  const card = d.value
  if (!card || card.preset || derivedCount.value > 0) return
  const ok = await askConfirm({
    title: '删除卡',
    message: `确认删除卡「${card.name}」？\n卡库记录与随卡资料会一并删除，不可撤销。`,
    confirmText: '删除',
    danger: true
  })
  if (!ok) return
  deleting.value = true
  try {
    await adminVirtualLearnersApi.cardsDelete(card.profileId)
    toast.success('卡已删除')
    /* 列表组件在二级页打开时已卸载，关闭后会重新挂载并拉最新索引，无需额外广播。 */
    closeSubPage()
  } catch (e) {
    toast.error(`删除失败：${errMsg(e)}`)
  } finally {
    deleting.value = false
  }
}

async function loadDerivedInstances(pid: string) {
  try {
    const res = await adminVirtualLearnersApi.getVirtualLearners({ limit: 1000 })
    const body = res.data?.data ?? res.data ?? {}
    const items = Array.isArray(body.profiles) ? body.profiles : Array.isArray(body.items) ? body.items : []
    const mine = items.filter((it: Record<string, unknown>) => {
      const p = (it.profile || {}) as Record<string, unknown>
      const df = (p.derivedFrom || {}) as Record<string, unknown>
      return String(df.profileId || '') === pid
    })
    /* 后端 detail 已给 derivedCount 时以它为准；实例清单只是右栏明细 */
    if (typeof d.value?.derivedCount !== 'number') derivedCount.value = mine.length
    derivedInstances.value = mine.slice(0, 6).map((it: Record<string, unknown>) => {
      const profile = (it.profile || {}) as Record<string, unknown>
      const rawName = String(
        (profile.personaSeed as Record<string, unknown> | undefined)?.nickname
        || profile.nickname
        || profile.name
        || it.userName
        || it.id
        || ''
      )
      return { profileId: String(it.id || ''), name: personaDisplayName(rawName) }
    }).filter((it: DerivedInstance) => it.profileId)
  // eslint-disable-next-line local/no-silent-empty-catch -- 读数为空不是错误态：由拓扑派生，页面其余部分照常可用
  } catch {
    /* 读数为空不是错误态：保持 0，页面其余部分照常可用 */
    derivedInstances.value = []
    if (typeof d.value?.derivedCount !== 'number') derivedCount.value = 0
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
       （超过 1000 或该请求失败时，旧路径会让详情与卡墙「已派生 N」对不上）。
       有实例时再拉一次清单（右栏明细），没有就清空，不多打一次列表接口。 */
    if (typeof d.value?.derivedCount === 'number') derivedCount.value = d.value.derivedCount
    if ((d.value?.derivedCount ?? 1) > 0) void loadDerivedInstances(pid)
    else derivedInstances.value = []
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
/* ===== 人设三层分组（2026-12-03 用户走查）=====
   原先 20+ 行键值各占一整行，`年龄 40` / `数字素养 中` 这种两字值也铺满一行。
   现在按信息角色拆成：基础属性 4 列网格 / 叙事通栏 / 心理与表达 + 学习机制双栏 / 其余档案。
   标签只认后端 PERSONA_FACT_LABELS 的中文名；没有的字段自然不占位。 */
const BASIC_LABELS = ['年龄', '职业', '教育背景', '学习风格', '学习风格偏好', '动机类型', '可用时间', '技术熟练度', '数字素养'] as const
const NARRATIVE_LABELS = ['背景', '既往尝试', '口语原话样本'] as const
const PSYCH_LABELS = ['核心性格', '表达与性格六维', '沟通风格', '动机', '动机取向', '情绪基线', '复原力模式', '抗辩模式'] as const
const LEARN_LABELS = ['自我认知模式', '元认知档案', '认知负荷容忍', '自我调节风格', '求助模式', '记忆修复模式', '计划执行力', '过载反应', '已有基础', '卡点概念', '典型踩坑模式'] as const

const allPersonaFacts = computed(() => d.value?.personaFacts || [])
const factMap = computed(() => new Map(allPersonaFacts.value.map((f) => [f.label, f])))
function takeFacts(labels: readonly string[]): Array<{ label: string; value: string }> {
  return labels.map((l) => factMap.value.get(l)).filter((f): f is { label: string; value: string } => !!f)
}
const basicFacts = computed(() => takeFacts(BASIC_LABELS))
const narrativeFacts = computed(() => takeFacts(NARRATIVE_LABELS))
const psychFacts = computed(() => takeFacts(PSYCH_LABELS))
const learnFacts = computed(() => takeFacts(LEARN_LABELS))
const LISTED_LABELS = new Set<string>([...BASIC_LABELS, ...NARRATIVE_LABELS, ...PSYCH_LABELS, ...LEARN_LABELS, '行为档案'])
const otherFacts = computed(() => allPersonaFacts.value.filter((f) => !LISTED_LABELS.has(f.label)))
/** 页头副标题：行为档案就是这张卡的一句话人设（2026-12-03 从底部标签行提到姓名下方） */
const behaviorSummary = computed(() => {
  const f = factMap.value.get('行为档案')
  return f ? cleanAuthoringText(plainMathText(f.value)) : ''
})

/* ===== 技术标识（默认折叠）===== */
const hashTag = computed(() => internalTags.value.find((t) => t.startsWith('hash:')) || '')
const internalTagsWithoutHash = computed(() => internalTags.value.filter((t) => !t.startsWith('hash:')))
const shortProfileId = computed(() => {
  const id = d.value?.profileId || ''
  return id.length > 18 ? `${id.slice(0, 10)}…${id.slice(-4)}` : id
})
const shortHash = computed(() => {
  const h = hashTag.value
  return h.length > 22 ? `${h.slice(0, 13)}…${h.slice(-7)}` : h
})
/** 占位邮箱（@preset.local）是系统生成的无投递地址，进折叠区也不再展示 */
const emailText = computed(() => {
  const email = (d.value?.email || '').trim()
  return email && !/@preset\.local$/i.test(email) ? email : ''
})

function sourceText(c: Pick<CardDetail, 'preset' | 'sourceKind' | 'derivedFrom'>): string {  /* 派生卡不是卡墙上的身份卡，也不该读成「自建」——它有自己的来源身份卡（2026-11-02 评审 R11） */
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

/* 合成卡背景的模板前缀剥离已上移到 cardDisplay.stripTemplateBackground
   （2026-12-05：卡详情页与虚拟画像页共用同一条清洗规则，避免两处各写一份正则）。 */
function cleanAuthoringText(text: string): string {
  const s = stripTemplateBackground(String(text || ''))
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

/** 故事标题：只有一个故事且标题与页面 H1 同句时改印「故事 1」，
 *  否则（多故事、或标题确有区分度）原样显示（2026-12-05 走查 P0）。 */
function storyHeading(s: CardDetail['stories'][number], index: number): string {
  const t = plainMathText(String(s.title || '')).trim()
  if (!t) return `故事 ${index + 1}`
  const sameAsPageTitle = t.replace(/\s+/g, '') === String(pageTitle.value || '').replace(/\s+/g, '')
  if (sameAsPageTitle && (d.value?.stories.length ?? 0) <= 1) return `故事 ${index + 1}`
  return t
}

/** 故事追问钩子的展示层去重（2026-12-05 走查 P0）：
 *  合成卡的 behaviorHooks 是「<提问>——<补充>」的三连模板，其中
 *  ① 「这次希望拿到什么结果？——<学习目标>」整句就是把标题/学习目标再抄一遍；
 *  ② 「你现在卡在哪一步？——（补充：<起点与卡点>）」的补充段与左栏「背景」里的起点重复。
 *  故事卡上方已经给了完整第一人称引文（visibleOpening），下面这三条逐条复述只是噪声。
 *  规则：先剥掉提问前缀只看补充内容；与标题/引文重合度过高（包含或被包含）的直接不渲染。
 *  至少保留 1 条——追问钩子是这张故事的结构信息，删空了不如留最强的一条。 */
function storyHooks(s: CardDetail['stories'][number]): string[] {
  const title = plainMathText(String(s.title || '')).replace(/\s+/g, '')
  const opening = plainMathText(String(s.opening || '')).replace(/\s+/g, '')
  const cleaned = (s.followUps || [])
    .map((h) => plainMathText(cleanAuthoringText(String(h || ''))).trim())
    .filter(Boolean)
  const isRedundant = (line: string) => {
    // 剥掉「提问——」前缀，只比较补充内容
    const body = line.replace(/^[^—-]{0,20}[—-]{1,2}\s*/, '').replace(/^[（(]补充[：:]\s*/, '').replace(/[）)]\s*$/, '').replace(/\s+/g, '')
    if (!body) return false
    if (title && (body.includes(title) || title.includes(body))) return true
    if (opening && (opening.includes(body) || body.includes(opening))) return true
    return false
  }
  const kept = cleaned.filter((line) => !isRedundant(line))
  return kept.length ? kept : cleaned.slice(0, 1)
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
  const b = (s.budget || {}) as Record<string, unknown>
  const hasHorizon = b.horizon != null && String(b.horizon).trim() !== ''
  for (const [k, v] of Object.entries(b)) {
    if (v == null || String(v).trim() === '') continue
    // horizon 是「周期」的自然语言写法，horizonDays 是同一个量的天数——两句一起说就是复读
    if (k === 'horizonDays' && hasHorizon) continue
    if (k === 'horizon') { out.push({ text: `周期：${String(v)}`, title: '周期' }); continue }
    if (k === 'deadline' && typeof v === 'object') {
      const dl = v as Record<string, unknown>
      const dlText = [dl.text, dl.daysLeft != null ? `剩${dl.daysLeft}天` : dl.date].filter(Boolean).join(' · ')
      if (dlText) out.push({ text: `截止：${dlText}`, title: `硬截止约束（${dl.kind || 'deadline'}）` })
      continue
    }
    const meta = BUDGET_LABEL[k]
    if (!meta) { out.push({ text: `${k} ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`, title: k }); continue }
    out.push({ text: `${meta.label} ${String(v)}${meta.unit}`, title: `${meta.label}：${String(v)}${meta.unit}` })
  }
  return out
}
function hasStoryDeep(s: CardDetail['stories'][number]): boolean {
  return !!(
    s.storyOutline
    || s.triggerEvent
    || s.misdiagnosis
    || (s.hiddenDetails && s.hiddenDetails.length)
    || (s.disclosurePlan && Object.keys(s.disclosurePlan).length)
  )
}
function formatDisclosure(plan: Record<string, unknown>): string {
  const parts: string[] = []
  if (plan.idealProbe) parts.push(`理想探针：${String(plan.idealProbe)}`)
  if (plan.turnToReveal) parts.push(`第 ${String(plan.turnToReveal)} 轮浮出`)
  if (Array.isArray(plan.stages) && plan.stages.length) {
    parts.push(`阶段规则：${plan.stages.map((x) => (typeof x === 'object' ? JSON.stringify(x) : String(x))).join(' / ')}`)
  }
  if (!parts.length) return JSON.stringify(plan)
  return plainMathText(parts.join('；'))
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

/* ===== 派生（从这张卡派生学习者）=====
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
/** 右栏实例清单：点进画像页，返回落回本卡（from 链） */
function openInstance(it: DerivedInstance) {
  const cardId = d.value?.profileId
  if (!cardId || !it.profileId) return
  openSubPage('virtual', it.profileId, {
    from: { view: 'card', id: cardId, label: pageTitle.value }
  })
}

/** 指纹复制（折叠区）：只露短串，完整值一键复制，不再把 64 位 hash 铺在首屏 */
async function copyText(text: string, label: string) {
  try {
    await navigator.clipboard.writeText(text)
    toast.success(`${label}已复制`)
  } catch {
    toast.error('复制失败，请在展开区手动选择')
  }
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
  display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: var(--wf-space-2) var(--wf-space-4);
  margin: 12px 0 0; font-size: var(--mk-fs-micro);
}
.cd-derived__acts { display: flex; align-items: center; flex-wrap: wrap; gap: var(--wf-space-1) var(--wf-space-3); min-width: 0; }
.cd-derived__more { color: var(--mk-muted); }
/* 双栏（2026-12-03 用户走查）：人设是主体 → 左主栏 62%，右辅栏 38% 放故事池 /
   已派生实例 / 技术标识。原先左 38% 把 20+ 行键值叠成超长条、右 62% 只有一条故事，
   两栏高度差出一整屏的空白。窄屏回单列，顺序不变。 */
.cd-grid { display: grid; gap: var(--wf-space-4); grid-template-columns: minmax(0, 1fr); }
.cd-col { display: grid; gap: var(--wf-space-4); align-content: start; min-width: 0; }
@media (min-width: 1024px) {
  .cd-grid { grid-template-columns: minmax(0, 62fr) minmax(0, 38fr); align-items: start; }
}

/* 基础属性：flex 换行，末行字段自动撑满；边框画在单元格上，空行不再露出容器灰底（SIM-12） */
.cd-basic { display: flex; flex-wrap: wrap; gap: 0; border-top: 1px solid var(--mk-line); border-left: 1px solid var(--mk-line); }
.cd-basic__cell {
  flex: 1 1 150px;
  min-width: 0;
  padding: 8px 10px;
  background: var(--mk-surface);
  border-right: 1px solid var(--mk-line);
  border-bottom: 1px solid var(--mk-line);
  display: grid;
  gap: 2px;
}
.cd-basic__label { font-size: var(--mk-fs-micro); color: var(--mk-muted); }
.cd-basic__val {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--mk-fs-body);
  font-weight: 700;
  color: var(--mk-ink);
}
/* 叙事背景：通栏整段，标签在上、正文不加粗 */
.cd-narr { display: grid; gap: var(--wf-space-3); }
.cd-narr__item { display: grid; gap: var(--wf-space-1); min-width: 0; }
.cd-narr__label { font-size: var(--mk-fs-micro); font-weight: 700; color: var(--mk-muted); }
.cd-narr__text { margin: 0; font-size: var(--mk-fs-body); line-height: 1.65; color: var(--mk-ink); white-space: pre-wrap; }
/* 双栏特质区：心理与表达 / 学习机制 */
.cd-traits { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--wf-space-4); }
@media (max-width: 900px) {
  .cd-traits { grid-template-columns: minmax(0, 1fr); }
}
.cd-traits__block { min-width: 0; display: grid; gap: var(--wf-space-2); align-content: start; }
.cd-traits__title {
  margin: 0;
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  letter-spacing: 0.04em;
  color: var(--mk-faint);
}
.cd-traits__grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--wf-space-2) var(--wf-space-3); }
.cd-trait { min-width: 0; display: grid; gap: 1px; padding: 6px 0; border-bottom: 1px dashed var(--mk-line); }
.cd-trait span { font-size: var(--mk-fs-micro); color: var(--mk-muted); }
.cd-trait strong { font-size: var(--mk-fs-body); color: var(--mk-ink); overflow-wrap: anywhere; }
.cd-other { display: grid; gap: var(--wf-space-2); }
/* 已派生实例：一行一个可点条目 */
.cd-inst {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wf-space-2);
  width: 100%;
  padding: 7px 2px;
  border: 0;
  border-bottom: 1px solid var(--mk-line);
  background: transparent;
  color: var(--mk-ink);
  font: inherit;
  font-size: var(--mk-fs-body);
  text-align: left;
  cursor: pointer;
}
.cd-inst:hover .cd-inst__name { color: var(--mk-blue-text); }
.cd-inst__name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
.cd-inst__go { flex: none; font-size: var(--mk-fs-micro); color: var(--mk-muted); }
/* 技术标识折叠区 */
.cd-tech { overflow: hidden; }
.cd-tech__summary {
  display: flex;
  align-items: center;
  gap: var(--wf-space-2);
  padding: 12px 16px;
  cursor: pointer;
  list-style: none;
}
.cd-tech__summary::-webkit-details-marker { display: none; }
.cd-tech__short { font-size: var(--mk-fs-micro); color: var(--mk-faint); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cd-tech__toggle { margin-left: auto; font-size: var(--mk-fs-micro); color: var(--mk-muted); }
.cd-tech[open] .cd-tech__toggle { visibility: hidden; }
.cd-tech .mk-facts--rows > .cd-tech__hashrow { grid-template-columns: 96px minmax(0, 1fr) auto; align-items: center; }
.cd-tech__copy { flex: none; font-size: var(--mk-fs-micro); }
/* 长文本字段（背景这类整段说明）恢复常规字重：mk-facts 的值默认 <strong> 加粗，
   一行 60 字全加粗读完眼睛发累（2026-11-07 用户「大段正文全加粗」）。 */
.cd-fact--long { font-weight: 400; line-height: 1.65; }
.cd-sec { display: grid; gap: var(--wf-space-3); }
.cd-bg { margin: 0; font-size: var(--mk-fs-body); line-height: 1.6; color: var(--mk-ink); white-space: pre-wrap; }
.cd-story { display: grid; gap: var(--wf-space-1); min-width: 0; padding: 12px 14px; border-left: 2px solid var(--mk-line); }
.cd-story__title { font-size: var(--mk-fs-body); font-weight: 700; color: var(--mk-ink); }
.cd-story__opening { margin: 0; font-size: var(--mk-fs-body); line-height: 1.6; color: var(--mk-ink); }
.cd-story__hooks { margin: 0; padding-left: 18px; display: grid; gap: 2px; }
.cd-story__hooks li { font-size: var(--mk-fs-micro); line-height: 1.5; color: var(--mk-muted); }
/* 生成态 / 空态 / 失败态：同一个故事卡壳，虚线表示「还不是一条故事」 */
.cd-story--state { border-left-style: dashed; }
.cd-story--failed { border-left-color: color-mix(in srgb, var(--mk-red) 34%, var(--mk-line)); }
.cd-story__hint { margin: 0; font-size: var(--mk-fs-micro); line-height: 1.6; color: var(--mk-muted); }
.cd-story__acts { display: flex; flex-wrap: wrap; gap: var(--wf-space-2); }
.cd-story__add { justify-self: start; }
/* min-width:0 让 flex/grid 子项可收缩；徽章全局 nowrap 且无上限，长 domain 会在 349px 容器里撑到 483px 溢出。 */
.cd-story__meta { display: flex; flex-wrap: wrap; gap: var(--wf-space-1); min-width: 0; }
.cd-story__meta :deep(.mk-badge) { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cd-mats { display: flex; flex-wrap: wrap; gap: var(--wf-space-1); }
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
.cd-story__deep { margin-top: 4px; font-size: var(--mk-fs-micro); color: var(--mk-muted); }
.cd-story__deep summary { cursor: pointer; user-select: none; color: var(--mk-blue-text); }
.cd-story__deep-body {
  display: grid; gap: 4px; margin-top: 6px; padding: 8px 10px;
  border-radius: var(--wf-radius-md); background: var(--mk-surface-2); color: var(--mk-ink);
}
.cd-story__deep-body p { margin: 0; line-height: 1.5; }
</style>
