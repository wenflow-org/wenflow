<template>
  <div :class="embedded ? 'mk-page--fill oc-embedded oc-host' : 'mk-page mk-page--fill oc-host'">
    <!-- 页头（mk-pagehead 标准形态，2026-10-03 用户拍板全站统一）：页名 + 读数卡带
         2026-12-05：数据范围从表格工具栏的绿开关提到页头——它管整页 KPI 与列表。 -->
    <MkPageHead v-if="!embedded" title="学习路径">
      <template #actions>
        <!-- 2026-12-05：范围切换必须同时重拉列表与统计——只 reload 会让 KPI 卡停在上一个
             范围的数（实测切到「测试」列表 29 条、卡仍写 25）。 -->
        <ScopeSegmentedControl v-model="scope" :title="BUSINESS_SCOPE_HINT" />
      </template>
    </MkPageHead>
    <!-- 路径读数带（2026-10-26 用户走查「kpi 就一个，不太好看」）：
         原带只留「路径总数」一张，flex 栅格把独卡拉满整行 1600px，读数 20 孤零零挂左上。
         现按同组列表页（学习状态 / 复习积压）的密度补回四张真实读数：
         · 学习中 / 生成失败 —— 两个最常被点开的状态，卡本身即筛选入口（与下方胶囊共用
           同一个 statusFilter；生成失败非零时走 bad 着色，是这页唯一要动手的读数）；
         · 累计里程碑 / 累计子任务 —— stats 里已有的内容体量，不另发请求。
         计数一律取 stats（全平台 byStatus），与胶囊徽章同源；stats 未落定显「—」而不是 0。 -->
    <section v-if="!embedded" class="mk-kpi-grid" aria-label="路径读数">
      <!-- 列表整体失败时，本轮错误由下方列表错误态统一承担；KPI 带不再出第二块红条 -->
      <template v-if="statsFailed && !failed">
        <div class="oc-stats-error" role="alert">
          <span class="oc-stats-error__msg">统计加载失败</span>
          <button type="button" class="mk-btn mk-btn--sm" @click="retryAll">重试</button>
        </div>
      </template>
      <template v-else-if="!statsFailed">
        <!-- 口径标注（2026-10-28 数据审计）：本页含测试账号（列表能看到 e2e 行），
             平台总览的路径读数是仅真实用户口径——两页数字差 1 时给出解释，不让人猜 -->
        <MkKpi
          label="路径总数"
          :value="stats?.total ?? '—'"
          :value-note="stats && byStatus('abandoned') ? `含已放弃 ${byStatus('abandoned')}` : ''"
          title="全部状态的学习路径（含已下线），与列表同源。总览「路径规划 N 进行中」= 有未完成子任务的路径且不过滤路径状态（已下线也算），所以可能更多"
        />
        <MkKpi
          label="学习中"
          :value="stats ? byStatus('active') : '—'"
          clickable
          title="status=active 的路径数（不含已下线）。总览「进行中」按「有未完成子任务」统计、含已下线，两处主体不同，不是同一套统计"
          :class="{ 'oc-kpi--on': statusFilter === 'active' }"
          :aria-pressed="statusFilter === 'active'"
          @click="selectStatus('active')"
        />
        <MkKpi
          label="生成失败"
          :value="stats ? byStatus('failed') : '—'"
          :tone="stats && byStatus('failed') ? 'bad' : ''"
          clickable
          :class="{ 'oc-kpi--on': statusFilter === 'failed' }"
          :aria-pressed="statusFilter === 'failed'"
          @click="selectStatus('failed')"
        />
        <!-- 累计里程碑 / 累计子任务换成运营向读数（2026-12-05 走查）：
             那两个是静态大盘总数（227 / 1047），日常排查时既不指路也不可操作——
             看到「累计 1047 个子任务」没有下一步动作。
             「已完成」与「学习中」是一对可对照的分母：一眼看出跑通了多少、在跑多少。
             不引入「停滞」读数：2026-10-22 用户已明确撤掉停滞入口
             （判据是 24h 无写入，真实用户数日不学即命中，且重试动作对真实路径必 409）。 -->
        <MkKpi
          label="已完成"
          :value="stats ? byStatus('completed') : '—'"
          clickable
          title="status=completed 的路径数（不含已下线）"
          :class="{ 'oc-kpi--on': statusFilter === 'completed' }"
          :aria-pressed="statusFilter === 'completed'"
          @click="selectStatus('completed')"
        />
        <MkKpi label="累计里程碑" :value="stats?.totalMilestones ?? '—'" />
      </template>
    </section>

    <!-- 路径状态分布带已退役（2026-10-17 用户走查「这个也不太好，毕竟上面又 KPI」）：
         页头已有 KPI 卡带，再压一条整宽分布条等于同屏两段读数；四状态里当前三档为 0，
         条上只剩一段。状态筛选回卡头 pills（计数仍取 stats 的全平台 byStatus），
         分档形状交给表格「状态」列与 KPI。 -->

    <!-- 筛选 + 列表（单行头部与教学会话/目标对话 tab 一致：pill 组 + 搜索 + 数据口径 + 列显隐） -->
    <div class="mk-card mk-card--fill">
      <div class="mk-card__head">
        <div class="mk-filter">
          <!-- 状态筛选（2026-10-17 从退役分布带迁回）：四枚举 + 枚举外的「其它」档；
               计数取 stats 全平台 byStatus，stats 未落定时不渲染计数徽章（不把未知读成 0）。
               2026-10-22 用户「停滞有必要放在这吗」后退役：停滞判据是「active 且 24h 无写入」，
               真实用户数日不学即命中，且其救援动作只对虚拟会话可用；最近活动列本就按时间排序，
               同题不再用一枚会承诺错动作的标签表达。 -->
          <MkPillSelect
            v-model="statusFilter"
            label="状态"
            aria-label="按状态筛选"
            :options="ocStatusOptions"
            :active="statusFilter !== 'all'"
          />
        </div>
        <div class="mk-card__head-right">
          <MkFilterSearch v-model="keyword" placeholder="搜索标题或学习者" />
          <MkLoading v-if="loading && !rows.length" inline text="加载中…" />
          <span v-else-if="loading && rows.length" class="mk-card__meta">正在刷新，以下为上次数据</span>
          <MkCols
            :col-defs="colDefs"
            storage-key="wf_paths_hidden_cols_v2"
            :default-hidden="PATH_DEFAULT_HIDDEN"
            :locked="['path']"
            v-model:hidden="hiddenCols"
          />
        </div>
      </div>

      <AdminSkeletonTable v-if="loading && !rows.length" :cols="visibleColCount" flat />
      <MkEmptyState
        v-else-if="failed"
        min
        tone="error"
        title="路径列表加载失败"
        :description="loadError"
        action-text="重试"
        :action-busy="loading"
        action-busy-text="重试中…"
        @action="retryAll"
      />
      <MkEmptyState
        v-else-if="!filtered.length"
        min
        :title="emptyStateTitle"
        :description="emptyStateDescription"
        :action-text="isFiltered ? '清除筛选' : '去目标对话'"
        @action="isFiltered ? clearFilters() : goGoalConversations()"
      />
      <div v-else class="mk-table-scroll">
        <!-- 固定列宽（2026-10-22 与教学会话/目标对话同判例）：自动布局下路径/用户两列按当页
             最长文本分宽，翻页整表跳动；改 fixed + 逐列表头宽度，余量按权重摊开。
             单元格 nowrap 仍走全局 .mk-table--nowrap，长标题/主题由 .mk-cell-main/.mk-cell-text 截断 -->
        <table class="mk-table mk-table--click mk-table--nowrap mk-table--fixed oc-table">
          <thead>
            <tr>
              <th
                scope="col"
                class="mk-th--sortable oc-c-path"
                :aria-sort="ocSortState('path')"
                @click="toggleOcSort('path')"
              ><button type="button" class="mk-th__btn" @click.stop="toggleOcSort('path')">路径<span class="mk-th__caret" aria-hidden="true"></span></button></th>
              <th v-if="!hiddenCols.has('user')" scope="col" class="oc-c-user">学习者</th>
              <th
                v-if="!hiddenCols.has('status')"
                scope="col"
                class="mk-th--sortable oc-c-status"
                :aria-sort="ocSortState('status')"
                @click="toggleOcSort('status')"
              ><button type="button" class="mk-th__btn" @click.stop="toggleOcSort('status')">状态<span class="mk-th__caret" aria-hidden="true"></span></button></th>
              <!-- 2026-11-09 用户走查（图 2）：「~21h」原为右对齐、右邻「进度」左对齐，
                   数字贴左列的右缘、表头却站最左——和复习积压同一处「左空右撞」。
                   短指标列一律左对齐（判例：教学会话的「12 分钟」）。 -->
              <th
                v-if="!hiddenCols.has('hours')"
                scope="col"
                class="mk-th--sortable oc-c-hours"
                :aria-sort="ocSortState('hours')"
                @click="toggleOcSort('hours')"
              ><button type="button" class="mk-th__btn" @click.stop="toggleOcSort('hours')">预计时长<span class="mk-th__caret" aria-hidden="true"></span></button></th>
              <th
                v-if="!hiddenCols.has('progress')"
                scope="col"
                class="mk-th--sortable oc-c-progress"
                :aria-sort="ocSortState('progress')"
                @click="toggleOcSort('progress')"
              ><button type="button" class="mk-th__btn" @click.stop="toggleOcSort('progress')">进度<span class="mk-th__caret" aria-hidden="true"></span></button></th>
              <th
                v-if="!hiddenCols.has('updated')"
                scope="col"
                class="mk-th--sortable oc-c-updated"
                :aria-sort="ocSortState('updated')"
                @click="toggleOcSort('updated')"
              ><button type="button" class="mk-th__btn" @click.stop="toggleOcSort('updated')">最近活动<span class="mk-th__caret" aria-hidden="true"></span></button></th>
              <!-- R11：操作列收窄并左对齐，避免表头贴右把列间空白读成空表头格（thead/列定义一一对应）。 -->
              <th scope="col" class="oc-c-act">操作</th>
            </tr>
          </thead>
          <tbody>
            <!-- 行点击进路径详情二级页（原型 tr data-action="open-path" 进 renderPathDetail，
                 不再开抽屉；键盘可达性同 gc-row/ts-row 判例：tabindex + Enter 触发） -->
            <tr
              v-for="p in paged"
              :key="p.id"
              tabindex="0"
              :class="{ 'oc-row--menu': openMenu === p.id }"
              @click="openPath(p)"
              @keydown.enter.self.prevent="openPath(p)"
            >
              <td>
                <div class="mk-cell-main">
                  <!-- 主标识列截断上限 260px（--mk-cell-main-max）：长标题被省略号截断，补 title 全值
                       （同格更次要的 subject/id 副行都有 title，2026-10-06 审核 #37） -->
                  <strong class="mk-cell-text" :title="p.title">{{ p.title }}</strong>
                  <!-- P2-6（2026-10-04 全站评审）：独立「主题」列退役——91% 行与路径列同文
                       （库内 885/951），改作路径副行且仅当 subject≠title 渲染（28/312 行有真增量） -->
                  <span v-if="p.subject && p.subject !== p.title" class="mk-cell-sub" :title="p.subject">{{ p.subject }}</span>
                  <!-- 2026-10-23 走查：内部路径 ID（lp_1792…）副行撤除——截断后既不可复制也不可读，
                       本页搜索虽支持 ID，但 ID 的真实来源是日志，不在列表里认。 -->
                </div>
              </td>
              <td v-if="!hiddenCols.has('user')" data-label="学习者">
                <!-- 原型学习者格 .celluser = 首字母头像 + 姓名；tone 与行内虚拟/测试标记同语义
                     （MkCellAvatar 共享原语，同 GoalConversations 用户格） -->
                <!-- 学习者格五页共用（2026-12-02）：姓名作为第 2 列统一 400 字重，
                     邮箱只进 title；name 即详情入口（行点击仍进路径座舱，组件内部 stop 冒泡） -->
                <MkLearnerCell
                  :name="p.user?.name"
                  :email="p.user?.email"
                  :is-test-account="p.isTestAccount"
                  :is-virtual-learner="!!p.user?.isVirtualLearner"
                  :interactive="!!p.user?.id"
                  @select="openLearnerOf(p)"
                />
              </td>
              <td v-if="!hiddenCols.has('status')" data-label="状态"><span class="mk-badge" :class="statusBadge(p.status)">{{ statusText(p.status) }}</span></td>
              <td v-if="!hiddenCols.has('hours')" data-label="预计时长">
                <!-- 等宽数字由 .mk-table td 的 tabular-nums 承担，不再需要私有类 -->
                <span v-if="p.estimatedHours">~{{ p.estimatedHours }}h</span>
                <span v-else class="mk-na">—</span>
              </td>
              <td v-if="!hiddenCols.has('progress')" class="oc-c-progress" data-label="进度">
                <!-- 两行：上行进度条 + 右侧百分比，下行课程数与阶段数（2026-11-30）。
                     正常进行中不上绿色，满绿只留给真正 completed 的路径。 -->
                <div class="oc-progress" :title="PROGRESS_SCOPE_HINT">
                  <div class="oc-progress__top">
                    <span class="mk-minibar"><span class="mk-minibar__fill" :data-tone="progressTone(p)" :style="{ width: progressPct(p) + '%' }"></span></span>
                    <span class="oc-progress__num">{{ progressPct(p) }}%</span>
                  </div>
                  <span class="oc-progress__count mk-cell-sub">{{ progressCount(p) }}</span>
                </div>
              </td>
              <td v-if="!hiddenCols.has('updated')" :title="formatActivityAt(activityAt(p))" data-label="最近活动">
                <span class="mk-cell-sub mk-cell-value">{{ activityAgo(activityAt(p)) }}</span>
              </td>
              <td class="oc-c-act" data-label="操作">
                <!-- 操作列（2026-10-27 统一）：每行一枚一级文字动作 + ⋯ 菜单。
                     失败行的一级动作 = 「重试生成」（这页唯一要动手的动作）；
                     其它行的一级动作 = 「详情」；其余（下线恢复 / 删除）收进 ⋯。 -->
                <div class="mk-actions">
                  <button
                    v-if="p.status === 'failed'"
                    type="button"
                    class="mk-link"
                    :disabled="p.busy"
                    @click.stop="retryGeneration(p)"
                  >重试生成</button>
                  <button
                    v-else
                    type="button"
                    class="mk-link"
                    @click.stop="openPath(p)"
                  >详情</button>
                  <div class="mk-menu">
                    <button type="button" class="mk-menu__btn" aria-label="更多操作" aria-haspopup="menu" :aria-expanded="openMenu === p.id" @click.stop="toggleMenu(p.id)">⋯</button>
                    <div v-if="openMenu === p.id" class="mk-menu__pop" role="menu" aria-label="更多操作" :style="popStyle" @click.stop>
                      <button v-if="p.status === 'failed'" type="button" class="mk-menu__item" role="menuitem" @click="menuOpenDetail(p)">详情</button>
                      <button v-if="p.status !== 'archived'" type="button" class="mk-menu__item" role="menuitem" :disabled="p.busy" @click="menuArchive(p)">下线</button>
                      <button v-else type="button" class="mk-menu__item" role="menuitem" :disabled="p.busy" @click="menuRestore(p)">恢复</button>
                      <!-- 危险动作与状态动作之间留一条分隔：下线/恢复是可变状态，删除不可撤销 -->
                      <div class="mk-menu__sep" aria-hidden="true"></div>
                      <button type="button" class="mk-menu__item mk-menu__item--danger" role="menuitem" @click="menuDelete(p)">删除</button>
                    </div>
                  </div>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <!-- 翻页器常驻（判例 GoalConversations/TeachingSessions）：0 行时也保留页码与条数，
           否则整页像数据没了。Pagination 自带越界收敛 watcher。 -->
      <Pagination
        v-if="!failed"
        v-model:page="page"
        v-model:pageSize="pageSize"
        :total="filtered.length"
        :showTotal="true"
        :note="total > rows.length ? '仅载入最近 1000 条' : ''"
      />
    </div>

  </div>
</template>

<script lang="ts">
</script>

<script setup lang="ts">
import { computed, getCurrentInstance, onMounted, ref, watch } from 'vue'
import { errMsg, isPageCacheFresh, liveRefreshSeq, markPageFetched } from './live'
import { intent, openSubPage } from './store'
import { adminLearningContentApi, type LearningContentStats, type LearningPathRow } from '@/api/adminApi'
import MkPageHead from '@/components/mk/MkPageHead.vue'
import MkFilterSearch from '@/components/mk/MkFilterSearch.vue'
import MkPillSelect from '@/components/mk/MkPillSelect.vue'
import ScopeSegmentedControl from '@/components/mk/ScopeSegmentedControl.vue'
import { BUSINESS_SCOPE_HINT, type ScopeValue } from '@/components/mk/scopeSegmented'
import MkEmptyState from '@/components/mk/MkEmptyState.vue'
import MkLoading from '@/components/mk/MkLoading.vue'
import { useTableSort } from './useTableSort'
import { useRowMenu } from './useRowMenu'
import { askConfirm, doneConfirm, failConfirm } from './useConfirm'
import { toast } from '@/utils/toast'
import AdminSkeletonTable from './SkeletonTable.vue'
import Pagination from './Pagination.vue'
import MkCols from '@/components/mk/MkCols.vue'
import MkLearnerCell from '@/components/mk/MkLearnerCell.vue'
import MkKpi from '@/components/mk/MkKpi.vue'
import { statusText, statusBadge, pathRetryTypeText } from './opsShared'
import { isTestAccountUser, useListQueryState } from './learner-profile'
import { activityAt, activityAgo, formatActivityAt } from './learning-paths/activity'

/** 嵌入模式：作为「目标对话」页内「学习路径」tab 渲染（隐藏页面壳与状态条，筛选/表格/抽屉保留）；
    initialStatus：宿主深链预筛（如工作台「生成失败路径」→ 'failed'），挂载时应用。
    （原 count/stats 上报链随合并宿主退役，2026-10-02 撤页头 KPI 区时一并清除） */
const props = withDefaults(defineProps<{ embedded?: boolean; initialStatus?: string }>(), { embedded: false, initialStatus: '' })

/* 无 Router 上下文（单测直挂 / 嵌入宿主）时不注入，避免 useRouter 打警告 */
const router = getCurrentInstance()?.appContext.config.globalProperties.$router as
  | { push: (to: string) => Promise<unknown> }
  | undefined

type PathRow = LearningPathRow & { busy?: boolean; isTestAccount?: boolean }

const rows = ref<PathRow[]>([])
const total = ref(0)
const page = ref(1)
const pageSize = ref(15)
const loading = ref(false)
const failed = ref(false)
/** 失败原因（R2：错误态要显示失败原因，不能只进 toast） */
const loadError = ref('')
const keyword = ref('')
/** 状态筛选（'' 退役，哨兵 'all' 与 useListQueryState 的 pill 约定一致） */
const statusFilter = ref('all')
/** 数据范围（2026-12-05）：三档互斥，默认只看真实账号（vcheck_/e2e_ 那批会生成 0% 僵尸路径）。 */
const scope = ref<ScopeValue>('real')
/** 范围切换：列表与统计同源重拉（只重拉一边会出现「表 29 条、卡写 25」）。 */
function onScopeChange() {
  void reload(true)
  void loadStats()
}
const stats = ref<LearningContentStats | null>(null)
/* 统计拉取失败（2026-10-26）：KPI 带换成错误格 + 重试，不把「—」画成正常读数 */
const statsFailed = ref(false)

/* 列显隐（与学习组列表一致）：首列「路径」固定（主体标识），操作列固定；其余维度可隐藏 */
/* 列序（2026-10-16 教学组统一）：主体列（路径）→ 用户 → 状态 → 属性/过程（时长、进度）→ 时间（更新）→ 操作。
   2026-11-30：难度列整体撤除——存量里多为「未知」，且不改变运营动作；列菜单也不再提供。
   MkCols 菜单按本数组顺序渲染。 */
const colDefs = [
  { key: 'path', label: '路径' },
  { key: 'user', label: '学习者' },
  { key: 'status', label: '状态' },
  { key: 'hours', label: '预计时长' },
  { key: 'progress', label: '进度' },
  { key: 'updated', label: '最近活动' }
] as const
/* 2026-10-26 默认收起「预计时长」——约数不改变处理动作；仍在「列」菜单可开。
   存储键升 v2，旧本地配置不覆盖新默认。 */
const PATH_DEFAULT_HIDDEN = ['hours'] as const
const hiddenCols = ref<Set<string>>(new Set<string>(PATH_DEFAULT_HIDDEN))
/** 骨架屏列数 = 可见列数（路径 + 操作 + 未隐藏的可选列）——与 thead/列定义同源，不再写死 7。 */
const visibleColCount = computed(() => 2 + ['user', 'status', 'hours', 'progress', 'updated'].filter((k) => !hiddenCols.value.has(k)).length)

/* 状态条四态计数遗留口径：byStatus 仍供贴表分布条分段/图例（2026-10-04 状态条退役后
   dashTone 随条删除——失败抬红由分布条红段单源承载） */
const byStatus = (s: string) => stats.value?.byStatus?.[s] || 0

/* ===== 路径状态分布（newui 原型 renderPaths「路径状态分布」移植）=====
   数据源 = adminLearningContentApi.getStats() 的 byStatus（loadStats 已拉取；服务端按状态
   group-by 的全平台计数，非本页 1000 条窗口推导）。文案复用 opsShared 的 statusText
   （与「状态」列同一套）。tone：学习中蓝 / 已完成绿 / 生成失败红 / 已下线灰；
   byStatus 里四枚举之外的取值归「其它」档（仅实际出现时追加）。 */
const PATH_BAND_TONE: Record<string, string> = {
  active: 'var(--mk-blue)',
  completed: 'var(--mk-green)',
  failed: 'var(--mk-red)',
  archived: 'var(--mk-faint)'
}
interface PathBandEntry { key: string; name: string; n: number; tone: string }
const pathBand = computed<PathBandEntry[]>(() => {
  const entries: PathBandEntry[] = Object.entries(PATH_BAND_TONE).map(([key, tone]) => ({
    key,
    name: statusText(key),
    n: byStatus(key),
    tone
  }))
  let other = 0
  /* 枚举外的状态（例如真实数据里的已放弃）：聚合档仍用一个 'other' 过滤键，
     但标签把本地化后的状态名带上——列表行写着「已放弃」，筛选里只有「其它」时
     运营只能靠猜。未收录进字典的裸状态名不加（避免把英文枚举漏到界面）。 */
  const extraNames: string[] = []
  for (const [k, n] of Object.entries(stats.value?.byStatus || {})) {
    if (k in PATH_BAND_TONE) continue
    const count = Number(n) || 0
    other += count
    if (count > 0) {
      const name = statusText(k)
      if (name && name !== k && !extraNames.includes(name)) extraNames.push(name)
    }
  }
  if (other > 0) {
    const suffix = extraNames.length && extraNames.length <= 2 ? `（${extraNames.join('、')}）` : ''
    entries.push({ key: 'other', name: `其它${suffix}`, n: other, tone: 'var(--mk-faint)' })
  }
  return entries
})
const pathBandTotal = computed(() => pathBand.value.reduce((a, e) => a + e.n, 0))
/* stats 拉取失败（null）或状态合计为 0 → 计数不可用；此时 pills 仍可筛，但不渲染计数徽章 */
const pathBandReady = computed(() => !!stats.value && pathBandTotal.value > 0)

/** 卡头状态 pills（2026-10-17 从退役的分布带迁回）：与分布带同源（byStatus 全平台计数）；
    stats 未落定 → n=null，不把未知读成 0；「其它」档只在枚举外取值实际出现时追加 */
const ocStatusPills = computed<Array<{ key: string; name: string; n: number | null }>>(() => {
  const ready = pathBandReady.value
  return [
    { key: 'all', name: '全部', n: null },
    ...pathBand.value.map((e) => ({ key: e.key, name: e.name, n: ready ? e.n : null }))
  ]
})
/** 卡头「状态」下拉：计数与分布带同源（byStatus 全平台）；未就绪时不显计数。
 *  计数是全平台口径、筛选只在「最近 1000 条」窗口内进行（2026-11-22 审计 P2，与
 *  目标对话页同款）——截断时随档位披露，防止「选了计数为 0 的档 → 凭空没有」误读。 */
const ocStatusOptions = computed(() => {
  const windowHint = total.value > rows.value.length ? '计数按全部记录统计，筛选只在最近 1000 条内进行' : undefined
  return [
    /* 「全部状态」→「全部」：触发器已带「状态」label，选项不再复述（2026-11-09 走查）。 */
    { value: 'all', label: '全部' },
    ...ocStatusPills.value
      .filter((p) => p.key !== 'all')
      .map((p) => ({
        value: p.key,
        label: p.n != null ? `${p.name}（${p.n}）` : p.name,
        /* 2026-11-11（困惑测试 #21）：路径域「已完成」= 全部任务学完；目标对话页的
           「已完成」= 澄清对话谈成，两页撞词不同主体。 */
        hint: p.key === 'completed'
          ? '已完成 = 学完整条路径的全部任务；目标对话页的「已完成」= 目标对话谈成，两处主体不同'
          : windowHint
      }))
  ]
})
/** KPI 卡 / 旧 pill 入口 = 单状态筛选；再点已选中的取消回「全部」 */
function selectStatus(key: string) {
  statusFilter.value = statusFilter.value === key ? 'all' : key
}
/** 「其它」段 = 四枚举之外取值的聚合，不能按单状态等值比较（点了要真能筛出那些行） */
function pathStatusMatch(status: string, key: string): boolean {
  if (key === 'other') return !(status in PATH_BAND_TONE)
  return status === key
}

/* 客户端排序：数据全量在客户端（全量拉取）→ 排序诚实；默认保持服务端顺序。 */
const {
  toggle: toggleOcSort, sortState: ocSortState, sortRows: sortOcRows,
  sortKey: ocSortKey, sortDir: ocSortDir
} = useTableSort<PathRow>({
  /* R11（2026-12-21）：默认按「最近活动」真墙钟倒序。后端为了能下推 SQL 按 createdAt 排序，
     派生列 lastActivityAt 未排序 → 首屏会出现「昨天」在「8 小时前」之上（旧路径最近活跃）。
     默认键 = updated（activityAt：lastActivityAt，缺失回落 updatedAt），方向 desc；
     用户点其它列仍可按其排序（aria-sort 明示），第三次点击回到本默认序。 */
  defaultKey: 'updated',
  defaultDir: 'desc',
  accessors: {
    path: (p) => p.title,
    /* P2-6（2026-10-04 全站评审）：「主题」独立列退役（91% 行与路径列同文），随列撤排序 */
    hours: (p) => (typeof p.estimatedHours === 'number' && p.estimatedHours > 0 ? p.estimatedHours : null),
    status: (p) => p.status,
    progress: (p) => progressPct(p),
    /* 「更新」列按真墙钟「最近活动」排序（lastActivityAt；缺失回落 updatedAt）——虚拟路径的
       updatedAt 是模拟钟写的未来日期，直接排会霸榜（2026-10-14 用户纠偏） */
    updated: (p) => {
      const v = activityAt(p)
      return v ? new Date(v).getTime() : null
    }
  },
  storageKey: 'wf_ops_content_sort'
})

/* 客户端过滤（与教学会话/目标对话 tab 一致：全量拉最近 1000 条后本地即时过滤，无「查询」按钮） */
const filtered = computed(() => {
  const k = keyword.value.trim().toLowerCase()
  return sortOcRows(rows.value.filter((p) => {
    if (statusFilter.value !== 'all' && !pathStatusMatch(p.status, statusFilter.value)) return false
    if (!k) return true
    return `${p.title} ${p.user?.name || ''} ${p.user?.email || ''} ${p.subject || ''}`.toLowerCase().includes(k)
  }))
})
const isFiltered = computed(() => !!keyword.value.trim() || statusFilter.value !== 'all')
/* 空态标题（2026-11-01 外部评审 P2）：状态下拉会列出计数为 0 的档（如「生成失败 (0)」），
   选中后就只剩一句「当前筛选无匹配」——运营分不清是这类路径真的没有、还是和别的条件没交集。
   单状态筛选且该档为 0 时，把档名写进标题；档名与下拉同源，避免两处用词不一致。 */
const emptyStateTitle = computed(() => {
  if (!isFiltered.value) return '暂无学习路径'
  if (statusFilter.value !== 'all') {
    const name = ocStatusPills.value.find((p) => p.key === statusFilter.value)?.name
    if (name) return `当前没有「${name}」的学习路径`
  }
  return '当前筛选无匹配'
})
/** 空态第二行（2026-11-11 P0）：标题只说「没有」，这里补为什么空 + 下一步去哪。
 *  2026-11-22 审计 P3：原「先去目标对话发起一次」是平台侧做不到的动作——目标对话由
 *  学习者在端内发起，管理台只能查看链路。 */
const emptyStateDescription = computed(() =>
  isFiltered.value
    ? '当前状态或搜索条件下没有路径，可清除筛选查看全部。'
    : ''
)
function clearFilters() {
  keyword.value = ''
  statusFilter.value = 'all'
}
/* 筛选 / 页码 ↔ URL query（2026-10-13 运营走查 O2）：本页原为「只读 URL 不回写」（写入权在
   发起方）——手动筛选在刷新 / 分享 / 收藏里全部丢失。改为双向同步（缺省值不写 URL，所以
   「手动清掉的筛选被 URL 顶回来」不会发生）；URL 参数名沿用既有的 ?status=（OpsHub 待办卡
   深链已经在用），关键词/页码复用 q/page/size。组合式单点在 learner-profile.ts。
   必须在下方「筛选变化回第 1 页」的 watch 之前调用：URL 落位要发生在监听建立之前，
   否则挂载时还原出来的筛选会被当成用户改筛选、把还原的页码打回 1（Users.vue 判例）。 */
useListQueryState(
  {
    pill: statusFilter, keyword, page, pageSize,
    allowedPills: ['all', 'active', 'completed', 'failed', 'archived', 'other'],
    extra: [{
      /* 数据范围进 URL（2026-12-12 点击走查）：真实/测试/全部此前只在组件内，
         刷新或从详情返回都回到「真实」，KPI 与列表同时换一批数。默认 real 不写地址。 */
      key: 'scope',
      get: () => (scope.value === 'real' ? '' : scope.value),
      set: (v) => { scope.value = v === 'test' || v === 'all' ? v : 'real' },
      allowed: ['test', 'all'],
    }],
  },
  { pill: 'status' }
)
/* 范围变更统一走 watch：UI 点击与浏览器前进/后退（URL 回写 scope）都会重拉列表与统计。 */
watch(scope, () => { onScopeChange() })
/* 回第 1 页只监听筛选输入与排序（TeachingSessions 判例）：监听 filtered 会让数据回填
   （重挂载恢复列表态后的装载）也把页码打回第 1 页。越界收敛由 Pagination 自带 watcher 兜底。 */
watch([keyword, statusFilter, ocSortKey, ocSortDir], () => {
  page.value = 1
})
/* 出站下钻不再存快照：筛选/页码已住进 URL（上方 useListQueryState），
   详情 URL 由 AdminConsole 以 {...route.query, view, id} 拼出、返回时去掉 view/id，
   列表态自然随之还原，无需第二套机制。 */

const paged = computed(() => {
  const start = (page.value - 1) * pageSize.value
  return filtered.value.slice(start, start + pageSize.value)
})

const progressPct = (p: PathRow) => {
  /* 2026-10-31 外部评审 P1-2「进度自相矛盾」：只按已完结里程碑算，学到 1/13 课的路径在列表
     永远 0%（0/4），而学员概览画的是子任务进度 ~10%。优先子任务口径（与概览/座舱 Path 步点
     同源同数）；旧部署/无任务数据回退里程碑口径。 */
  if (p.totalTasks) return Math.min(100, Math.round(((p.completedTasks ?? 0) / p.totalTasks) * 100))
  if (!p.totalMilestones) return 0
  return Math.min(100, Math.round((p.completedMilestones / p.totalMilestones) * 100))
}
/* 进度分母读数与百分比同口径（P1-2）：有子任务计数显示课程完成数，并补阶段进度。
   2026-11-30 用户走查：`11/11 已生成` 分不清「已生成」是分母还是完成数，改为
   `11/11 课 · 阶段 2/4`；无子任务计数的旧数据退回里程碑口径。
   学员端「整体进度」按全部阶段加权，同一路径会比这里的「已生成任务」百分比小。 */
const PROGRESS_SCOPE_HINT = '按已生成的子任务计算（后续阶段生成后分母会增加）；学习者端「整体进度」按全部阶段加权，数值通常更小'
const progressCount = (p: PathRow) => {
  if (!p.totalTasks) {
    return p.totalMilestones ? `阶段 ${p.completedMilestones}/${p.totalMilestones}` : '—'
  }
  const lessons = `${p.completedTasks ?? 0}/${p.totalTasks} 课`
  return p.totalMilestones ? `${lessons} · 阶段 ${p.completedMilestones}/${p.totalMilestones}` : lessons
}
/* 进度条三态（P2）：失败 = 红（bad）/ 已完成 = 绿（ok）/ 其余（含进行中、学到 100%
   但状态未收尾）= 默认中性蓝。2026-11-30 用户走查：不再按 100% 上绿，避免
   「满绿进度条 + 学习中」自相矛盾。 */
const progressTone = (p: PathRow) => {
  if (p.status === 'failed') return 'bad'
  return p.status === 'completed' ? 'ok' : ''
}

/* 请求代际号（2026-10-06 审核 F2-3，判例 GoalConversations.statsReqSeq）：
   口径切换会同时发起列表与 stats 两笔重拉，且本页 /paths 实测可滞后数秒；
   代际比对确保只有最新一笔写回，迟到的旧口径响应不得覆盖新口径读数。 */
let listReqSeq = 0
let statsReqSeq = 0

async function reload(force = false) {
  /* 页面级 TTL 缓存（与另两 tab 同款模式）：显式刷新/口径切换传 force 绕过。
     注意（2026-10-06 审核 #39）：本组件被 AdminConsole 互斥卸载/重挂载（无 KeepAlive），
     重挂载后 rows 必为 []，此短路条件恒不成立——所以本页每次进入都会重拉一次。 */
  if (!force && isPageCacheFresh('learning-paths') && rows.value.length) return
  const seq = ++listReqSeq
  loading.value = true
  failed.value = false
  loadError.value = ''
  try {
    /* 全量拉最近 1000 条后客户端过滤（与教学会话/目标对话一致；筛选即时响应，无服务端往返） */
    const res = await adminLearningContentApi.listPaths({
      page: 1,
      limit: 1000,
      scope: scope.value,
    })
    // 已有更新的一笔在途/已回写 → 丢弃本笔（防旧口径覆盖新口径）
    if (seq !== listReqSeq) return
    const body = res.data?.data ?? res.data ?? {}
    /* 行内测试账号标记（A3 承诺「含测试口径下行内带标记」）：后端 learning-content 列表未产出
       isTestAccount，按 Users.vue:317 同源单点从 user 派生（2026-10-06 审核 #36） */
    rows.value = (body.paths || []).map((p: PathRow) => ({
      ...p,
      busy: false,
      isTestAccount: isTestAccountUser(p.user || {})
    }))
    total.value = body.pagination?.total ?? rows.value.length
    // 仅成功后标记缓存：失败不缓存，下次进入自动重拉
    markPageFetched('learning-paths')
  } catch (e) {
    if (seq !== listReqSeq) return
    failed.value = true
    loadError.value = `加载失败：${errMsg(e)}`
  } finally {
    // 只由最新一笔复位：过期响应收尾时不得把在途新请求的 loading 关掉
    if (seq === listReqSeq) loading.value = false
  }
}

async function loadStats() {
  const seq = ++statsReqSeq
  try {
    const res = await adminLearningContentApi.getStats(undefined, undefined, undefined, undefined, scope.value)
    if (seq !== statsReqSeq) return
    stats.value = res.data?.data ?? res.data
    statsFailed.value = false
  } catch {
    if (seq !== statsReqSeq) return
    stats.value = null
    statsFailed.value = true
  }
}

/** 列表 / 统计任一处重试都同时重拉两组，避免主错误态恢复后仍挂着「统计加载失败」。 */
function retryAll() {
  void reload(true)
  void loadStats()
}

async function archive(p: PathRow) {
  const ok = await askConfirm({
    title: '下线路径',
    message: `确认下线「${p.title}」？\n用户端将无法继续学习该路径。`,
    confirmText: '下线',
    busy: true,
  })
  if (!ok) return
  p.busy = true
  try {
    await adminLearningContentApi.archivePath(p.id)
    p.status = 'archived'
    toast.success('路径已下线')
    void loadStats()
    doneConfirm()
  } catch (e) {
    toast.error(`下线失败：${errMsg(e)}`)
    failConfirm()
  } finally {
    p.busy = false
  }
}

async function restore(p: PathRow) {
  // 恢复会让路径立即回到用户端可见/可学，与下线对称需要确认
  const ok = await askConfirm({
    title: '恢复路径',
    message: `确认恢复「${p.title}」？恢复后用户端立即可见并继续学习该路径。`,
    confirmText: '恢复',
    danger: false,
  })
  if (!ok) return
  p.busy = true
  try {
    await adminLearningContentApi.restorePath(p.id)
    p.status = 'active'
    toast.success('路径已恢复')
    void loadStats()
  } catch (e) {
    toast.error(`恢复失败：${errMsg(e)}`)
  } finally {
    p.busy = false
  }
}

async function remove(p: PathRow) {
  const ok = await askConfirm({
    title: '删除路径',
    message: `确认删除「${p.title}」？\n将同时删除其全部里程碑与子任务，不可撤销。`,
    confirmText: '删除',
    busy: true,
  })
  if (!ok) return
  p.busy = true
  try {
    await adminLearningContentApi.deletePath(p.id)
    rows.value = rows.value.filter((x) => x.id !== p.id)
    toast.success('路径已删除')
    void loadStats()
    doneConfirm()
  } catch (e) {
    toast.error(`删除失败：${errMsg(e)}`)
    failConfirm()
  } finally {
    p.busy = false
  }
}

/* 重试路径生成（只服务失败行）：后端按 learningPathId 找最新虚拟会话
   代发 retry-path-generation，守卫自动判 core=重建主结构 / stageDesign=补齐阶段任务；
   拒绝时 HTTP 200 + success:false，原因透传 toast（家法：修复类确认显式 danger:false） */
async function retryGeneration(p: PathRow) {
  const ok = await askConfirm({
    title: '重试路径生成',
    message: `确认对「${p.title}」重新发起生成？`,
    confirmText: '重试',
    danger: false,
    busy: true,
  })
  if (!ok) return
  p.busy = true
  try {
    const res = await adminLearningContentApi.retryGeneration(p.id)
    const body = res.data
    if (body?.success && body.data?.success) {
      toast.success(`已提交重试（${pathRetryTypeText(body.data.retryType)}）`)
      doneConfirm()
      /* G6（2026-10-10）：必须 force——reload() 非 force 时 60s TTL 内直接短路 return，
         重试提交后列表纹丝不动（行还挂在「生成失败」上，用户以为点了没生效） */
      void reload(true)
      void loadStats()
    } else {
      toast.error(`无法重试：${body?.data?.error || body?.error || '原因未知'}`)
      failConfirm()
    }
  } catch (e) {
    toast.error(`重试失败：${errMsg(e)}`)
    failConfirm()
  } finally {
    p.busy = false
  }
}

/* 行点击 → 会话座舱 Path 阶段页签（2026-10-12 拍板：路径不再有独立详情页）。
   本页只有路径 id：openSubPage('path') 落到深链适配层（PathDetail.vue），由它反查
   目标对话后带 stage=path 换开座舱。列表态由 URL 承载，返回时自动还原。 */
/** 用户格 → 学习者详情（2026-10-18 用户走查：三处列表都没有这个入口） */
function openLearnerOf(p: PathRow) {
  const id = String(p.user?.id || '')
  if (id) openSubPage('learner', id)
}
function openPath(p: PathRow) {
  closeMenu()
  openSubPage('path', p.id)
}

/** 空态出口：路径由学习者确认目标后生成，运营只能去目标对话看链路起点 */
function goGoalConversations() {
  if (router) void router.push('/admin/goal-conversations')
  else intent.scene = 'goal-conversations'
}

const { openMenu, toggleMenu, closeMenu, popStyle } = useRowMenu()
/* 菜单项执行：先关菜单再执行（避免菜单残留与整行点击冒泡） */
function menuDelete(p: PathRow) { closeMenu(); void remove(p) }
function menuArchive(p: PathRow) { closeMenu(); void archive(p) }
function menuRestore(p: PathRow) { closeMenu(); void restore(p) }
function menuOpenDetail(p: PathRow) { closeMenu(); openPath(p) }

/* 深链：独立场景形态（嵌入时由宿主 GoalConversations 消费 intent 并传 initialStatus 预筛）：
   工作台「生成失败路径」→ 预筛 failed（消费后清空，避免菜单直达被残留筛选污染）。
   URL 的读与写统一在 useListQueryState（上方）：?status= 既是 OpsHub 待办卡的入口，
   也是本页筛选的出口——刷新/复制/后退都能复原。 */
onMounted(() => {
  if (!props.embedded && ['active', 'completed', 'failed', 'archived'].includes(intent.statusFilter)) {
    statusFilter.value = intent.statusFilter
    intent.statusFilter = ''
  }
  if (props.embedded && ['active', 'completed', 'failed', 'archived'].includes(props.initialStatus)) {
    statusFilter.value = props.initialStatus
  }
  void reload()
  void loadStats()
})
/* 顶栏刷新（全站唯一刷新钮）：列表与统计一起重拉 */
watch(liveRefreshSeq, () => {
  void reload(true)
  void loadStats()
})
/* 宿主刷新联动（学习会话合并宿主「刷新」按钮 → 强制重拉：包装 force，TTL 内点击仍生效） */
defineExpose({ reload: () => void reload(true) })
</script>

<style scoped>
/* 嵌入模式（目标对话页「学习路径」tab）：fill 容器内占满，主卡片弹性 */
.oc-embedded { flex: 1; min-height: 0; overflow: hidden; }
/* 统计加载失败格：与 MkKpi 同高同圆角，不把「—」画成正常读数（spec：失败不得静默降级） */
.oc-stats-error {
  display: flex;
  align-items: center;
  gap: var(--wf-space-2);
  padding: 12px 14px;
  border-radius: var(--wf-radius-xl);
  border: 1px solid color-mix(in srgb, var(--mk-red) 35%, var(--mk-line));
  background: var(--mk-surface);
}
.oc-stats-error__msg { font-size: var(--mk-admin-fs-aux); color: var(--mk-red); }
/* 可点 KPI 的选中态（2026-10-26）：蓝只给可交互与选中，与 .lc-kpi--on / .mr-kpi--on 同一判例 */
.oc-kpi--on { border-color: var(--mk-blue); }
/* 行菜单打开中的所属行：浮层 fixed 脱离行盒，不加底色时看不出它属于哪条路径 */
.oc-row--menu { background: var(--mk-graph-flow-bg); }
/* 分布条已退役（2026-10-17）：原页面级 .oc-distband 与类名一并下线，状态筛选在卡头 pills；
   页面级间距仍由 .mk-page 的 --mk-stack-gap 统一供 */
/* 加载失败错误态已收敛共享 MkEmptyState tone="error"（role=alert + 失败原因 + 重试/busy），
   私有 .oc-error 与暗色描边覆写随撤（2026-10-06 审核 #38） */
/* 原型 .tbl td nowrap 已收敛全局修饰类 .mk-table--nowrap（2026-10-06 审核 #56），
   本页私有 .oc-list td 拷贝随撤 */
/* 两行进度（2026-11-30）：上行条 + 右侧百分比，下行「N/M 课 · 阶段 X/Y」。
   主读数（百分比）保持等宽，分母读数降为弱化副行。 */
.oc-progress { display: grid; gap: var(--wf-space-1); min-width: 0; }
.oc-progress__top { display: flex; align-items: center; gap: var(--wf-space-2); min-width: 0; }
.oc-progress__top .mk-minibar { flex: 1; min-width: 0; }
.oc-progress__num { flex: none; min-width: 34px; text-align: right; font-family: var(--mk-mono); font-size: var(--mk-admin-fs-body); color: var(--mk-muted); }
/* 课程 / 阶段读数直出（#54）：等宽数字、不抢主值 */
.oc-progress__count { font-variant-numeric: tabular-nums; white-space: nowrap; }
/* 固定列宽（2026-10-22 与教学会话/目标对话同判例）：auto 布局下路径/用户两列按当页最长
   文本分宽，翻页整表跳动；fixed 后列宽由表头定死，余量按权重摊到各列。 */
/* 2026-10-24 视觉修复：状态/最近活动这类短列此前吃掉 90/104px，路径主列只剩 170px
   被省略号截断；把富余宽度让回路径列，总宽不变（fixed 表不新增横滚）。 */
/* 2026-10-26：操作列放宽到 140px 以容纳一级「重试生成」，宽度从预计时长（78px，默认收起）让出 */
/* 2026-11-09 用户走查（图 2）：1920 下首列占 31%（512px），用户列被推到右侧留白。
   主标识列改百分比 + 上限封顶（28–32% 且 ≤440px），判例与教学会话 .ts-c-topic、
   目标对话 .gc-c-summary 一致；其余列保持像素宽度，整表在 1280 仍不横滚。 */
.oc-table .oc-c-path { width: 30%; min-width: 260px; }
/* 2026-12-12 高分辨率走查：fixed 布局不认上面的 max-width（2560 下列宽 735px），
   而首列标题仍被 .mk-cell-text 的 320px 上限切掉（实测 370 > 320，右侧半格空着）。
   列宽保持 30%（min() 百分比会被 fixed 表格当成 auto），标题与副行上限改 40em（≈40 字，随字号档放大）。 */
.oc-table td:first-child .mk-cell-text,
.oc-table td:first-child .mk-cell-sub { max-width: min(100%, 40em); }
.oc-table .oc-c-user { width: 150px; }
.oc-table .oc-c-status { width: 72px; }
.oc-table .oc-c-hours { width: 78px; }
/* 进度列两行读数需要更宽；右缘留 24px，与「最近活动」列拉开呼吸 */
.oc-table .oc-c-progress { width: 164px; }
.oc-table td.oc-c-progress { padding-right: 24px; }
.oc-table .oc-c-updated { width: 84px; }
/* R11（2026-12-21）：操作列不再吃全局 .mk-c-act 的 140px 右对齐（fixed 布局还会按比例把余量
   摊进这一列，1440 实测 191px、1920 达 264px）——表头「操作」贴最右、上一列之后一大片空白，
   看起来像多出一个空表头单元格。按内容收窄（够放「重试生成 + ⋯」），表头与动作统一左对齐，
   让表头文字紧跟「最近活动」列，空白移出表头可视区。其它列表页的 .mk-c-act 不动。 */
.oc-table .oc-c-act { width: 124px; }
.oc-table th.oc-c-act { text-align: left; }
.oc-table td.oc-c-act .mk-actions { justify-content: flex-start; }
/* fixed 档里列宽即契约：进度条的 120px 最小宽会把内容顶出单元格，归零后由 flex 吸收 */
.oc-table .oc-progress { min-width: 0; }
/* 行点击已升共享契约（table.mk-table--click + tr:focus-visible 原语，2026-10-03） */
/* 主题列：subject 字段或为学科或为生成路径时写入的目标文本（可能很长），单行省略 + hover 全文。
   fixed 布局下列宽由表头定死，文本仍必须有显式截断上限（由共享 .mk-cell-text 承担） */
/* 主题列已退役（P2-6 2026-10-04：91% 行与路径列同文）——subject≠title 时作路径列副行，
   截断走共享 .mk-cell-sub（oc-subject 私有复制此前已退役） */

/* 时长（2026-11-09 用户走查图 2）：改左对齐后不再吃 .mk-num（右对齐）——
   表头与数据原先各站一边，数字又贴着右邻「进度」。等宽数字由 .mk-table td 的
   tabular-nums 承担，本格不再需要私有类（oc-hours 属全域退役方言）。 */

/* 结构详情抽屉已退役（2026-10-01 行点击改走 PathDetail 二级页）；本页只保留列表自身样式 */

/* 状态分布卡已退役改 buckets 构成带（2026-10-04；原语 MkBuckets 已随无引用下线） */

/* 4K：进度数字跟随全站节奏。
   2026-10-06 审核 #57：≥2000 / ≥2800 两档原先把 .oc-progress__num 覆写成与基准相同的
   var(--mk-fs-micro)（token 本身已随档位变化），属零效果空转，随撤；仅保留 ≥3600 真升档 */
@media (min-width: 3600px) {
  .oc-progress__num { font-size: var(--mk-admin-fs-body); }
}
</style>
