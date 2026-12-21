<template>
  <div :class="embedded ? 'mk-page--fill oa-embedded' : 'mk-page'">
    <!-- 2026-12-09 文案降噪：状态条原在域标题后再报一遍「成就定义 N / 解锁 M」，
         与工具栏右侧的「N 个成就 · M 次解锁」同屏两处同数（独立页时还有分页器「共 N 条」）。
         读数只留工具栏一处，状态条退回到只有域标题与状态点。 -->
    <div v-if="!embedded" class="mk-status mk-status--ok">
      <span class="mk-status__dot"></span>
      <strong class="mk-status__title">成就管理</strong>
    </div>

    <!-- 子视图切换 + 工具栏（2026-12-04 用户走查）：不再用第二条蓝下划线与宿主页签叠罗汉，
         改用与「事件时间线 / 校准记录」同款的轻量分段胶囊；右侧按查看内容挂类别筛选或搜索。 -->
    <div class="oa-toolbar">
      <div class="mk-seg oa-seg" role="tablist" aria-label="成就视图切换" @keydown="onAchTabKeydown">
        <button type="button" role="tab" id="oa-tab-defs" :ref="(el) => setAchTabRef(el, 0)" :tabindex="achTab === 'defs' ? 0 : -1" aria-controls="oa-panel-defs" class="mk-seg__item" :class="{ 'mk-seg__item--active': achTab === 'defs' }" :aria-selected="achTab === 'defs'" @click="switchAchTab('defs')">成就定义</button>
        <button type="button" role="tab" id="oa-tab-records" :ref="(el) => setAchTabRef(el, 1)" :tabindex="achTab === 'records' ? 0 : -1" aria-controls="oa-panel-records" class="mk-seg__item" :class="{ 'mk-seg__item--active': achTab === 'records' }" :aria-selected="achTab === 'records'" @click="switchAchTab('records')">解锁记录</button>
      </div>
      <!-- 页面自身的真实读数：成就定义 N · 解锁 M。宿主页级四张运营 KPI 与成就无关，已不在本页签显示。 -->
      <span class="oa-toolbar__meta">{{ defs.length }} 个成就 · {{ totalUnlocked }} 次解锁</span>
      <div class="oa-toolbar__right">
        <MkSelect
          v-if="achTab === 'defs'"
          v-model="defType"
          :options="defTypeOptions"
          size="sm"
          borderless
          aria-label="按类别筛选成就定义"
        />
        <MkFilterSearch
          v-else
          v-model="recordSearch"
          placeholder="搜索姓名 / 邮箱"
          aria-label="搜索姓名 / 邮箱"
          @update:model-value="onRecordSearchInput"
        />
      </div>
    </div>

    <!-- 成就定义（原型 1890-1893 卡片栅格：每卡 名 strong + grow + 状态 badge；
         副行 描述 sub；底行 已解锁 b mono N 人 + grow）。原型底行右侧为「解锁率」，
         但 /admin/achievements/definitions 只回 unlockCount（默认口径，已排除虚拟学习者），
         缺「总学习者」分母——按无数据不硬造，右侧改显真实奖励 +XP；「手动发放」能力保留。 -->
    <div v-if="achTab === 'defs'" id="oa-panel-defs" role="tabpanel" aria-labelledby="oa-tab-defs" class="mk-card">
      <AdminSkeletonTable v-if="defsLoading && !defs.length" :cols="6" flat />
      <div v-else-if="defs.length" class="oa-defs">
        <!-- 成就定义 = 配置表，不是 C 端徽章墙：单行表格、类别归组排序、中性标签，
             手动发放收进行尾 ⋯，低频动作不再铺满首屏。 -->
        <MkEmptyState
          v-if="!filteredDefs.length"
          min
          title="该类别下暂无成就"
          action-text="查看全部类别"
          @action="defType = 'all'"
        />
        <div v-else class="mk-table-scroll oa-defs__scroll">
          <table class="mk-table mk-table--dense mk-table--nowrap mk-table--fixed oa-defs-table">
            <thead>
              <tr>
                <th scope="col" class="ach-c-def-name">成就</th>
                <th scope="col" class="ach-c-def-type">类别</th>
                <th scope="col" class="ach-c-def-cond">触发条件</th>
                <th scope="col" class="mk-num ach-c-def-xp">奖励成长值</th>
                <th scope="col" class="mk-num ach-c-def-unlocked">已解锁</th>
                <th scope="col" class="mk-th--right mk-c-act ach-c-def-act">操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="d in filteredDefs" :key="d.id">
                <td>
                  <div class="oa-def">
                    <AchIcon :type="d.type" mono />
                    <strong :title="d.name">{{ d.name }}</strong>
                  </div>
                </td>
                <td><span class="mk-badge mk-badge--muted oa-type">{{ typeText(d.type) }}</span></td>
                <td>
                  <span class="oa-cond" :title="reqTitle(d.requirement)">
                    <template v-if="d.requirement.type === 'mastered_concepts'"><RouterLink class="ac-card__term" :to="glossaryTermLink('已掌握知识点')">已掌握知识点</RouterLink> {{ d.requirement.value }} 个</template><template v-else-if="d.requirement.type === 'custom'">{{ d.description || '由后台规则判定' }}</template><template v-else>{{ reqText(d.requirement) }}</template>
                  </span>
                </td>
                <td class="mk-num">+{{ d.xpReward }}</td>
                <td class="mk-num">{{ d.unlockCount }} 人</td>
                <td class="mk-c-act">
                  <div class="mk-actions">
                    <div class="mk-menu">
                      <button
                        type="button"
                        class="mk-menu__btn"
                        aria-label="更多操作"
                        aria-haspopup="menu"
                        :aria-expanded="openMenu === `def-${d.id}`"
                        @click.stop="toggleMenu(`def-${d.id}`)"
                      >⋯</button>
                      <div v-if="openMenu === `def-${d.id}`" class="mk-menu__pop" role="menu" aria-label="更多操作" :style="popStyle" @click.stop>
                        <button type="button" class="mk-menu__item" role="menuitem" @click="menuGrant(d)">手动发放</button>
                      </div>
                    </div>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
      <MkEmptyState
        v-else-if="defsFailed" tone="error"
        title="成就定义加载失败"
        description="无法读取成就定义清单，读数可能不完整。"
        action-text="重试"
        @action="loadDefs"
      />
      <!-- 原先缺 v-else 兜底：后端返回空数组时卡内什么都不渲染（审计 附 A #10） -->
      <MkEmptyState
        v-else
        title="暂无成就定义"
        action-text="刷新"
        @action="loadDefs"
      />
    </div>

    <!-- 解锁记录 -->
    <div v-else id="oa-panel-records" role="tabpanel" aria-labelledby="oa-tab-records" class="mk-card mk-card--fill">
      <AdminSkeletonTable v-if="recordsLoading && !records.length" :cols="6" flat />
      <!-- 失败优先于旧数据：刷新失败时不能继续把上一页的行当成本次结果 -->
      <MkEmptyState
        v-else-if="recordsFailed"
        min
        tone="error"
        title="解锁记录加载失败"
        description="无法读取解锁记录，读数可能不完整。"
        action-text="重试"
        @action="reloadRecords"
      />
      <div v-else-if="records.length" class="mk-table-scroll ac-list">
        <!-- 固定列宽（2026-10-22 与教学组三表同判例）：成就/用户两列在 auto 布局下按当页最长
             名称分宽，翻页整表跳动；fixed 后按表头定死，余量按权重摊开。双行单元格由
             mk-cell-main 全局 max-width 截断兜底 -->
        <table class="mk-table mk-table--nowrap mk-table--fixed ach-table">
          <thead>
            <tr>
              <th scope="col" class="ach-c-title">成就</th>
              <th scope="col" class="ach-c-user">学习者</th>
              <th scope="col" class="ach-c-type">类型</th>
              <th
                scope="col"
                class="mk-th--right mk-th--sortable ach-c-xp"
                :aria-sort="achSortState('xpReward')"
                @click="toggleAchSort('xpReward')"
              ><button type="button" class="mk-th__btn" @click.stop="toggleAchSort('xpReward')">成长值<span class="mk-th__caret" aria-hidden="true"></span></button></th>
              <th
                scope="col"
                class="mk-th--sortable ach-c-earned"
                :aria-sort="achSortState('earnedAt')"
                @click="toggleAchSort('earnedAt')"
              ><button type="button" class="mk-th__btn" @click.stop="toggleAchSort('earnedAt')">解锁时间<span class="mk-th__caret" aria-hidden="true"></span></button></th>
              <th scope="col" class="mk-th--right mk-c-act">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="r in records" :key="r.id">
              <td>
                <div class="mk-cell-main">
                  <strong><span class="ac-icon">
                    <img v-if="r.iconUrl && !failedIconIds.has(r.id)" :src="r.iconUrl" alt="" class="ac-icon-img" @error="markIconFailed(r.id)" />
                    <AchIcon v-else :type="r.type" mono />
                  </span> {{ r.title }}</strong>
                  <span class="mk-cell-sub" :title="formatRecordDescription(r.description)">{{ formatRecordDescription(r.description) }}</span>
                </div>
              </td>
              <td>
                <MkLearnerCell
                  :name="r.user?.name"
                  :email="r.user?.email || r.userId"
                  primary
                />
              </td>
              <td><span class="mk-badge mk-badge--muted oa-type">{{ typeText(r.type) }}</span></td>
              <td class="mk-num">+{{ r.xpReward }}</td>
              <td :title="fmtDate(r.earnedAt)">{{ timeAgo(r.earnedAt) }}</td>
              <td class="mk-c-act">
                <div class="mk-actions">
                  <div class="mk-menu">
                    <button
                      type="button"
                      class="mk-menu__btn"
                      aria-label="更多操作"
                      aria-haspopup="menu"
                      :aria-expanded="openMenu === `rec-${r.id}`"
                      @click.stop="toggleMenu(`rec-${r.id}`)"
                    >⋯</button>
                    <div v-if="openMenu === `rec-${r.id}`" class="mk-menu__pop" role="menu" aria-label="更多操作" :style="popStyle" @click.stop>
                      <button type="button" class="mk-menu__item mk-menu__item--danger" role="menuitem" :disabled="r.busy" @click="menuRevoke(r)">撤回</button>
                    </div>
                  </div>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <MkEmptyState
        v-else
        :title="isRecordsFiltered ? '没有符合筛选条件的解锁记录' : '还没有解锁记录'"
        min
        :action-text="isRecordsFiltered ? '清除筛选' : ''"
        @action="clearRecordsFilters"
      />
      <!-- 分页器常驻（2026-11-02 评审）：此前只有超过一页才出现，个位数记录时
           连「共 N 条」都没有，与反馈 / 公告列表的读数方式不一致 -->
      <Pagination
        v-if="totalRecords > 0"
        v-model:page="recordPage"
        v-model:pageSize="pageSize"
        :total="totalRecords"
        :loading="recordsLoading"
        show-total
        @update:page="reloadRecords"
      />
    </div>

    <!-- 手动发放弹窗 -->
    <Teleport to="body">
      <div v-if="grantOpen" ref="maskRef" class="mk-modal">
        <div ref="panelRef" class="mk-modal__panel" role="dialog" aria-label="手动发放成就">
          <div class="mk-modal__head">
            <h3 class="mk-modal__title">手动发放成就</h3>
            <button type="button" class="mk-modal__close" aria-label="关闭" @click="closeGrant"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" style="display:block"><path d="M18 6 6 18M6 6l12 12" /></svg></button>
          </div>
          <div class="mk-modal__body">
            <div class="mk-field">
              <span class="mk-field__label">成就</span>
              <div class="ac-grant-target">
                <AchIcon :type="grantTarget?.type" size="lg" />
                <div>
                  <strong>{{ grantTarget?.name }}</strong>
                  <!-- 与背后表格的触发条件同一支格式化（2026-12-05 走查）：定义侧文案是
                       「完成第一个任务」，表格经 formatRecordDescription 显示成「完成 1 个任务」，
                       弹窗原先直出原文——同一个条件在两处两种写法。 -->
                  <span class="mk-cell-sub">{{ formatRecordDescription(grantTarget?.description) }}</span>
                </div>
                <!-- 成长值标签与成就定义卡的 .oa-xp 同款（2026-11-02 评审：同一枚奖励标签；XP → 成长值）
                     在定义页是蓝、在发放弹窗是绿） -->
                <span class="oa-xp" :title="`奖励成长值 ${grantTarget?.xpReward}`">+{{ grantTarget?.xpReward }} 成长值</span>
              </div>
              <!-- 2026-11-02 评审曾补一句「由发起入口确定，不可更换」防误读；2026-11-29 走查删除：
                   从成就卡点进来就是发这一枚，身份卡不挂单选控件，不需要额外说明。 -->
            </div>
            <label class="mk-field" :class="{ 'mk-field--error': errors.user }">
              <span class="mk-field__label">学习者</span>
              <input v-model="grantSearch" class="mk-field__input" placeholder="搜索姓名 / 邮箱" @input="searchGrantUser" />
              <span v-if="errors.user" class="mk-field__err">{{ errors.user }}</span>
            </label>
            <div v-if="grantResults.length" class="ac-candidates">
              <button
                v-for="u in grantResults"
                :key="u.id"
                type="button"
                class="ac-candidate"
                :class="{ 'ac-candidate--on': grantUserId === u.id }"
                @click="grantUserId = u.id"
              >
                <strong>{{ u.name || u.email }}</strong>
                <span class="mk-cell-sub" :title="u.email">{{ u.email }}</span>
              </button>
            </div>
            <p v-else-if="grantSearchFailed" class="ac-none ac-none--error">搜索失败，请稍后重试</p>
            <p v-else-if="grantSearched" class="ac-none">没有匹配学习者</p>
            <div v-if="grantError" class="mk-alert" role="alert">{{ grantError }}</div>
          </div>
          <div class="mk-modal__foot">
            <!-- 与公告 / 通知弹层同一件（2026-12-12 走查）：置灰主按钮左侧写明缺项，
                 颁发最容易卡在「搜到了但没点选」。 -->
            <span v-if="!grantUserId" class="mk-modal__need" role="status">还缺：选择学习者</span>
            <!-- 统一关闭路径：发放中禁关（与 Esc/遮罩/✕ 同守卫） -->
            <button type="button" class="mk-btn" @click="closeGrant">取消</button>
            <button type="button" class="mk-btn mk-btn--primary" :disabled="!grantUserId || granting" @click="confirmGrant">
              <!-- 按钮直说这次会发多少成长值：原先写死「+XP」，读不出数值（2026-11-02 评审；XP → 成长值）。
                   分隔改用中点（2026-12-05 走查）：全角括号在等宽按钮里左右留白不匀，
                   右端明显比左端宽；两段之间只需一个视觉停顿。 -->
              {{ granting ? '发放中…' : `确认发放 · +${grantTarget?.xpReward ?? 0} 成长值` }}
            </button>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<script setup lang="ts">
import { computed, getCurrentInstance, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import { useTableSort } from './useTableSort'
import { timeAgo, errMsg } from './live'
import { adminAchievementsApi, adminUsersApi, type AchievementDef, type AchievementRecord } from '@/api/adminApi'
import { useEscape } from './useEscape'
import { useOverlay, useMaskClose } from './useOverlay'
import { askConfirm, doneConfirm, failConfirm } from './useConfirm'
import { toast } from '@/utils/toast'
import AdminSkeletonTable from './SkeletonTable.vue'
import Pagination from './Pagination.vue'
import MkFilterSearch from '@/components/mk/MkFilterSearch.vue'
import MkSelect from '@/components/mk/MkSelect.vue'
import MkLearnerCell from '@/components/mk/MkLearnerCell.vue'
import AchIcon from './AchIcon.vue'
import MkEmptyState from '@/components/mk/MkEmptyState.vue'
import { useRowMenu } from './useRowMenu'

/** 嵌入模式：作为运营中心「成就」tab 渲染（仅去掉外层状态条；宿主承载刷新）。 */
withDefaults(defineProps<{ embedded?: boolean }>(), { embedded: false })

/** 页签可寻址（2026-10-24）：宿主已占 ?tab=，子视图用 ?sub=defs|records。
    「解锁记录」常被运维链接直指（如「谁拿了成就」），此前只能落到定义页再手点。
    无 router 上下文（单测/独立挂载）时降级为纯组件内状态。 */
const hasRouterCtx = !!getCurrentInstance()?.appContext.config.globalProperties.$router
const achRoute = hasRouterCtx ? useRoute() : null
const achRouter = hasRouterCtx ? useRouter() : null

const achTab = ref<'defs' | 'records'>(achRoute?.query.sub === 'records' ? 'records' : 'defs')
/** 解锁记录列表是否已过期（2026-12-12 写入走查）：在「成就定义」页签手动发放后，
    记录页签此前只在「列表为空」时重拉——只要本会话逛过一次记录页，切回来仍是发放前那份，
    头部「17 次解锁」和列表 16 行同时出现。发放时若不在记录页，置位这里，切回即重拉。 */
const recordsStale = ref(false)
function applyAchTab(t: 'defs' | 'records') {
  if (achTab.value === t) return
  achTab.value = t
  if (t === 'records' && (recordsStale.value || (!records.value.length && !recordsLoading.value))) {
    void reloadRecords()
  }
}
/** URL 与页签双向：点击写 ?sub=（defs 为默认值，删键保持地址干净）；浏览器后退由 watcher 回放 */
function switchAchTab(t: 'defs' | 'records') {
  applyAchTab(t)
  if (!achRoute || !achRouter) return
  const cur = typeof achRoute.query.sub === 'string' ? achRoute.query.sub : ''
  if (cur === (t === 'records' ? 'records' : '')) return
  const query = { ...achRoute.query }
  if (t === 'records') query.sub = 'records'
  else delete query.sub
  void achRouter.push({ query })
}
watch(() => achRoute?.query.sub, (v) => {
  applyAchTab(v === 'records' ? 'records' : 'defs')
})

/* 页签键盘契约（审核 #167）：roving tabindex + 左右方向键循环切换并移动焦点 */
const ACH_TABS = ['defs', 'records'] as const
const achTabEls = ref<(HTMLButtonElement | null)[]>([])
function setAchTabRef(el: unknown, i: number) {
  achTabEls.value[i] = (el as HTMLButtonElement) || null
}
function onAchTabKeydown(e: KeyboardEvent) {
  const keys = ['ArrowRight', 'ArrowLeft', 'Home', 'End']
  if (!keys.includes(e.key)) return
  const n = ACH_TABS.length
  const cur = ACH_TABS.indexOf(achTab.value)
  const from = cur >= 0 ? cur : 0
  let next = from
  if (e.key === 'ArrowRight') next = (from + 1) % n
  else if (e.key === 'ArrowLeft') next = (from - 1 + n) % n
  else if (e.key === 'Home') next = 0
  else next = n - 1
  e.preventDefault()
  switchAchTab(ACH_TABS[next])
  void nextTick(() => achTabEls.value[next]?.focus())
}

/* 定义 */
const defs = ref<AchievementDef[]>([])
const defsLoading = ref(false)
const defsFailed = ref(false)

const typeText = (t: string) => ({ milestone: '里程碑', streak: '连续学习', completion: '完成度', mastery: '掌握', social: '社交' }[t] || t)
/** 类别归组顺序：与成就图标语义一致，未知类型排在末尾（按名称兜底）。 */
const DEF_TYPE_ORDER = ['milestone', 'streak', 'completion', 'mastery', 'social']
const defType = ref('all')
const defTypeOptions = computed(() => {
  const seen = new Set(defs.value.map((d) => d.type))
  const ordered = [...DEF_TYPE_ORDER.filter((t) => seen.has(t)), ...[...seen].filter((t) => !DEF_TYPE_ORDER.includes(t)).sort()]
  return [
    { value: 'all', label: '全部类别' },
    ...ordered.map((t) => ({ value: t, label: typeText(t) })),
  ]
})
/** 默认按「类别 + 门槛数值升序」排列（2026-12-05 验收）：
    里程碑 1→10→50→100、连续 3→7→30 天、掌握 3→5→10 个；无门槛的 custom 规则排在本类末尾。
    同门槛再按名称稳定排序，避免后端返回顺序变化导致整表跳动。 */
const reqThreshold = (r: AchievementDef['requirement']) => {
  if (r.type === 'custom') return Number.POSITIVE_INFINITY
  const n = Number(r.value)
  return Number.isFinite(n) ? n : Number.POSITIVE_INFINITY
}
const filteredDefs = computed(() => {
  const rows = defType.value === 'all' ? defs.value : defs.value.filter((d) => d.type === defType.value)
  const rank = (t: string) => {
    const i = DEF_TYPE_ORDER.indexOf(t)
    return i < 0 ? DEF_TYPE_ORDER.length : i
  }
  return [...rows].sort((a, b) =>
    rank(a.type) - rank(b.type)
    || reqThreshold(a.requirement) - reqThreshold(b.requirement)
    || a.name.localeCompare(b.name, 'zh')
  )
})
/** 记录副标题与定义页统一数字口径：去掉「第一个 / 第一条」中文序数。 */
function formatRecordDescription(text: string | null | undefined) {
  const src = (text || '').trim()
  if (!src) return ''
  /* 旧解锁记录的 description 是解锁当时抄下的快照：2026-10-23 前「掌握知识点」
     叫 KTL（学习负荷，高＝坏），所以会看到与现有定义矛盾的 KTL达到5.0/7.0。
     ktl_5/7/9 的阈值对应 3/5/10 个知识点（见 achievement-system.ts），只归一这组旧快照。 */
  const normalized = src
    .replace(/完成第一个任务/g, '完成 1 个任务')
    .replace(/完成第一条学习路径/g, '完成 1 条路径')
    .replace(/完成第一条路径/g, '完成 1 条路径')
    .replace(/^连续 (\d+) 天学习$/, '连续学习 $1 天')
  if (!/KTL\s*达到/.test(normalized)) return normalized
  const mastered: Record<number, number> = { 5: 3, 7: 5, 9: 10 }
  const toMastered = (v: string) => {
    const n = mastered[Math.round(Number(v))]
    return n ? `掌握 ${n} 个知识点` : `KTL达到${v}`
  }
  return normalized.replace(
    /KTL\s*达到\s*(\d+(?:\.\d+)?)(?:\s*\/\s*(\d+(?:\.\d+)?))?/g,
    (_m, a: string, b?: string) => (b ? `${toMastered(a)} / ${toMastered(b)}` : toMastered(a)),
  )
}
const reqText = (r: AchievementDef['requirement']) => {
  const t = r.type
  if (t === 'task_count') return `完成 ${r.value} 个任务`
  if (t === 'streak_days') return `连续学习 ${r.value} 天`
  if (t === 'path_completion') return `完成 ${r.value} 条路径`
  if (t === 'mastered_concepts') return `掌握 ${r.value} 个知识点`
  return `按后台规则判定`
}
/** 术语 → 术语表深链：?q= 由 AdminGlossary 读取并预填搜索，让成就卡里的裸缩写可点可查
    （此前术语解释只塞在 title 悬停里，不可发现也不可点，走查 #32） */
function glossaryTermLink(term: string) {
  return { path: '/admin/glossary', query: { q: term } }
}
/** 条件列的补充说明：展开本行未显示的判定口径（掌握度阈值等） */
const reqTitle = (r: AchievementDef['requirement']) => {
  if (r.type === 'mastered_concepts') return `记忆痕迹中掌握度 ≥ 80% 且真实提取过的知识点达到 ${r.value} 个`
  if (r.type === 'task_count') return `累计完成 ${r.value} 个学习任务`
  if (r.type === 'streak_days') return `连续学习天数达到 ${r.value} 天`
  if (r.type === 'path_completion') return `完成 ${r.value} 条学习路径`
  return '由后台规则判定（未在本页展开具体阈值）'
}

async function loadDefs() {
  defsLoading.value = true
  defsFailed.value = false
  try {
    const res = await adminAchievementsApi.getDefinitions()
    defs.value = (res.data?.data ?? res.data) || []
  } catch (e) {
    defsFailed.value = true
  } finally {
    defsLoading.value = false
  }
}

/* 记录 */
const records = ref<Array<AchievementRecord & { busy?: boolean }>>([])
/** 旧记录带的 iconUrl 可能已失效：加载失败就回退 AchIcon，不能留一个空图标位。 */
const failedIconIds = ref<Set<string>>(new Set())
function markIconFailed(id: string) {
  failedIconIds.value.add(id)
}
const totalRecords = ref(0)

/**
 * 头部「解锁」总览：默认在「成就定义」tab 时 records 尚未加载，totalRecords 恒为 0，
 * 与表格「已解锁」列（来自 defs.unlockCount）矛盾。改由定义侧 unlockCount 求和，
 * 保证头部与表格同源一致（记录 tab 加载后 totalRecords 应与之相等）。
 */
const totalUnlocked = computed(() => {
  const sum = defs.value.reduce((n, d) => n + (d.unlockCount || 0), 0)
  return sum > 0 ? sum : totalRecords.value
})

const recordPage = ref(1)
const pageSize = ref(15)
const recordsLoading = ref(false)
const recordsFailed = ref(false)
const recordSearch = ref('')
/* 服务端搜索做 250ms 防抖：与其余页签一样只保留输入框，输入即查；
   翻页时读输入框当前值，不会出现「已查词 / 草稿词」两套口径。 */
let searchTimer: ReturnType<typeof setTimeout> | undefined
onBeforeUnmount(() => {
  if (searchTimer) clearTimeout(searchTimer)
})
/* 服务端排序：白名单 earnedAt / xpReward，默认解锁时间倒序；变更回第 1 页重查。 */
const {
  sortKey: achSortKey,
  sortDir: achSortDir,
  toggle: toggleAchSort,
  sortState: achSortState,
} = useTableSort({
  keys: ['earnedAt', 'xpReward'],
  defaultKey: 'earnedAt',
  defaultDir: 'desc',
  storageKey: 'wf_achievements_records_sort'
})
/* 排序变更：回第 1 页重查（与筛选同义） */
watch([achSortKey, achSortDir], () => {
  recordPage.value = 1
  void reloadRecords()
})

/** 输入是否形如用户 id：user_/virtual_ 前缀 + uuid 体（auth.service 注册生成）。
    命中时仍走 userId 精确匹配兼容分支；普通姓名/邮箱走 q 模糊。 */
const USER_ID_LIKE = /^(?:user|virtual)_[0-9a-f-]{8,}$/i

async function reloadRecords() {
  recordsLoading.value = true
  recordsFailed.value = false
  try {
    // 搜索语义对齐占位符「按姓名/邮箱」：常规输入作为 q 模糊传给后端（原先误作 userId
    // 精确匹配，搜索恒为空）。q 不在 adminApi 的 params 类型里（该文件本次只读未改），此处收窄一次。
    const term = recordSearch.value.trim()
    const search: { userId?: string; q?: string } = term
      ? (USER_ID_LIKE.test(term) ? { userId: term } : { q: term })
      : {}
    const res = await adminAchievementsApi.getRecords({
      page: recordPage.value,
      limit: pageSize.value,
      ...search,

      sort: (achSortKey.value || undefined) as 'earnedAt' | 'xpReward',
      order: achSortDir.value,
    } as Parameters<typeof adminAchievementsApi.getRecords>[0])
    const body = res.data?.data ?? res.data ?? {}
    records.value = (body.records || []).map((r) => ({ ...r, busy: false }))
    failedIconIds.value = new Set()
    totalRecords.value = body.pagination?.total ?? records.value.length
    recordsStale.value = false
  } catch (e) {
    recordsFailed.value = true
  } finally {
    recordsLoading.value = false
  }
}

/** 记录页签是否处于筛选态（按输入框当前词判断） */
const isRecordsFiltered = computed(() => !!recordSearch.value.trim())
/** 搜索输入（含清空 ×）：防抖后回第 1 页重查；清空立即重查。
    页码停在越界页会显示空列表，所以每次改词都重置到第 1 页。 */
function onRecordSearchInput(value: string) {
  if (searchTimer) clearTimeout(searchTimer)
  searchTimer = setTimeout(() => {
    searchTimer = undefined
    reloadRecordsFromFirstPage()
  }, value ? 250 : 0)
}
/** 筛选提交（输入防抖 / 清除 / 换页大小）：回第 1 页重查 */
function reloadRecordsFromFirstPage() {
  if (searchTimer) {
    clearTimeout(searchTimer)
    searchTimer = undefined
  }
  recordPage.value = 1
  void reloadRecords()
}
/** 清除记录筛选：清空搜索并立即回第 1 页重查 */
function clearRecordsFilters() {
  recordSearch.value = ''
  reloadRecordsFromFirstPage()
}
/* 每页条数变化：回第 1 页重查（此前只传 :page-size 不监听 @update:pageSize，
   下拉可选但列表恒按固定条数渲染，是死控件） */
watch(pageSize, () => { reloadRecordsFromFirstPage() })

function fmtDate(iso?: string | null): string {
  if (!iso) return '—'
  const d = new Date(iso)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/* 行内 ⋯ 菜单：低频动作（手动发放 / 撤回）不再逐行平铺 */
const { openMenu, toggleMenu, closeMenu, popStyle } = useRowMenu()
function menuGrant(d: AchievementDef) {
  closeMenu()
  openGrant(d)
}
function menuRevoke(r: AchievementRecord & { busy?: boolean }) {
  closeMenu()
  void revoke(r)
}

/* 撤回 */
async function revoke(r: AchievementRecord & { busy?: boolean }) {
  const ok = await askConfirm({
    title: '撤回成就',
    message: `确认撤回「${r.title}」（${r.user?.name || '未知学习者'}）？\n将扣回 ${r.xpReward} XP。`,
    confirmText: '撤回',
    busy: true,
  })
  if (!ok) return
  r.busy = true
  try {
    await adminAchievementsApi.revoke(r.id)
    // 行级乐观更新：记录行即刻消失、分页读数自减
    records.value = records.value.filter((x) => x.id !== r.id)
    totalRecords.value = Math.max(0, totalRecords.value - 1)
    toast.success('成就已撤回')
    // 写后重取（#12）：徽标「成就 N」读 totalUnlocked（= defs.unlockCount 求和），
    // 本地删行不会改 defs——须重拉定义让 unlockCount 归位并重新上报宿主计数。
    void loadDefs()
    doneConfirm()
  } catch (e) {
    toast.error(`撤回失败：${errMsg(e)}`)
    failConfirm()
  } finally {
    r.busy = false
  }
}

/* 发放 */
const grantOpen = ref(false)
/** 弹窗统一关闭路径：发放中（granting）禁止 Esc/遮罩/✕/取消 误关——请求仍在跑却失去上下文 */
function closeGrant() {
  if (!granting.value) grantOpen.value = false
}
useEscape(() => grantOpen.value, closeGrant)
const panelRef = ref<HTMLElement | null>(null)
const maskRef = ref<HTMLElement | null>(null)
useOverlay(computed(() => grantOpen.value), panelRef)
useMaskClose(maskRef, closeGrant)

const grantTarget = ref<AchievementDef | null>(null)
const grantSearch = ref('')
const grantResults = ref<Array<{ id: string; name: string; email: string }>>([])
const grantSearched = ref(false)
const grantSearchFailed = ref(false)
const grantUserId = ref('')
const granting = ref(false)
const grantError = ref('')
const errors = ref<{ user?: string }>({})

function openGrant(d: AchievementDef) {
  grantTarget.value = d
  grantSearch.value = ''
  grantResults.value = []
  grantSearched.value = false
  grantSearchFailed.value = false
  grantUserId.value = ''
  grantError.value = ''
  errors.value = {}
  grantOpen.value = true
}

let grantTimer: ReturnType<typeof setTimeout> | undefined
function searchGrantUser() {
  clearTimeout(grantTimer)
  const q = grantSearch.value.trim()
  if (q.length < 2) {
    grantResults.value = []
    grantSearched.value = false
    grantSearchFailed.value = false
    return
  }
  grantTimer = setTimeout(async () => {
    try {
      grantSearchFailed.value = false
      const res = await adminUsersApi.getUsers({ page: 1, limit: 8, search: q })
      const body = res.data?.data ?? res.data ?? {}
      const users = body.users || body.items || []
      grantResults.value = users.map((u: Record<string, unknown>) => ({
        id: String(u.id),
        name: String(u.name || ''),
        email: String(u.email || ''),
      }))
      grantSearched.value = true
    } catch {
      // 搜索失败不能显示成「没有匹配学习者」：那是把失败读成空结果
      grantResults.value = []
      grantSearched.value = false
      grantSearchFailed.value = true
    }
  }, 300)
}

async function confirmGrant() {
  if (granting.value) return
  if (!grantUserId.value || !grantTarget.value) { errors.value.user = '请选择学习者'; return }
  granting.value = true
  grantError.value = ''
  try {
    await adminAchievementsApi.grant(grantUserId.value, grantTarget.value.id)
    grantOpen.value = false
    toast.success(`已向学习者发放「${grantTarget.value.name}」（+${grantTarget.value.xpReward} XP）`)
    void loadDefs()
    if (achTab.value === 'records') void reloadRecords()
    else recordsStale.value = true
  } catch (e) {
    grantError.value = errMsg(e)
  } finally {
    granting.value = false
  }
}

/** 宿主刷新联动（运营中心宿主「刷新」按钮 → 重拉定义与记录） */
defineExpose({ refresh: () => { void loadDefs(); void reloadRecords() } })

onMounted(() => {
  void loadDefs()
  if (achTab.value === 'records') void reloadRecords()
})
</script>

<style scoped>
/* 固定列宽（2026-10-22 与教学组三表同判例）：成就/用户两列在 auto 布局下按当页最长
   名称分宽，翻页跳动；fixed 后按表头定死，余量按权重摊开。 */
/* 成就列为唯一弹性列：宽屏富余宽度全部给标题/条件，压缩中间两列的黑洞 */
.ach-c-title { width: auto; min-width: 360px; }
.ach-c-user { width: 210px; }
.ach-c-type { width: 92px; }
.ach-c-xp { width: 72px; }
.ach-c-earned { width: 112px; }

/* 嵌入模式（运营中心宿主 flex 列内）：根挂 .mk-page--fill（模板）与反馈/公告/通知三页签同形——
   记录卡 .mk-card--fill 由此拿到确定高度，「卡片内滚动区接管纵向滚动、Pagination 吸底」契约生效。
   overflow-y 保留 auto：成就定义页签是普通卡（非 fill），内容超出时仍需根级可滚（对齐宿主 .oh-body 判例）。 */
.oa-embedded { flex: 1 1 auto; min-height: 0; overflow-y: auto; }
.ac-list { min-height: 120px; }
.ac-icon { margin-right: 4px; }
/* 记录行图标：后端填了 iconUrl 时用真图；补尺寸约束（与 AchIcon 20×20 同档），
   避免未来 iconUrl 有值时无约束 <img> 把行高撑坏（审核 #165，原类零定义） */
.ac-icon-img {
  width: 20px;
  height: 20px;
  border-radius: var(--wf-radius-sm);
  object-fit: cover;
  vertical-align: -4px;
}

/* 工具栏：子视图分段 + 真实读数 + 右侧筛选/搜索 */
.oa-toolbar { display: flex; align-items: center; gap: var(--wf-space-3); flex-wrap: wrap; padding: 0 2px; min-width: 0; }
.oa-toolbar__meta { font-size: var(--mk-fs-micro); color: var(--mk-muted); font-variant-numeric: tabular-nums; }
.oa-toolbar__right { margin-left: auto; display: flex; align-items: center; gap: var(--wf-space-2); flex-wrap: wrap; min-width: 0; }
.oa-toolbar__right :deep(.mk-filter__input) { min-width: 240px; max-width: 100%; }

/* 成就定义：单行配置表（2026-12-04 撤卡片墙） */
.oa-defs { padding: 0; min-width: 0; }
/* 面板本身允许收缩：表格宽于视口时由 .oa-defs__scroll 内部横滚，
   不能把 min-content 反推给页面（2026-12-05 验收 P1：操作列/顶栏右侧被顶出视口）。 */
#oa-panel-defs,
#oa-panel-records { min-width: 0; max-width: 100%; }
.oa-defs__scroll { overflow-x: auto; max-width: 100%; min-width: 0; }
.oa-defs-table { width: 100%; min-width: 760px; --mk-list-row-h: 46px; }
/* 列宽按角色定比例（2026-12-05 用户验收）：条件列不再吃掉整张表的余量。
   数值列收窄到内容量级（2026-12-05 二次走查）：两列各自只有「+100」「12 人」这种三四个字符，
   原先 9% / 17% 的比例在宽屏上被摊到 280~595px，右对齐的文字孤零零漂在空格子右侧——
   对齐全站规范（右对齐 + tabular-nums）本身没问题，问题在列宽给得太多。
   省下的宽度还给成就名与触发条件两条文本列。 */
.oa-defs-table .ach-c-def-name { width: 24%; }
.oa-defs-table .ach-c-def-type { width: 9%; }
.oa-defs-table .ach-c-def-cond { width: 33%; min-width: 0; }
.oa-defs-table .ach-c-def-xp { width: 7%; }
.oa-defs-table .ach-c-def-unlocked { width: 10%; }
.oa-defs-table .ach-c-def-act { width: 17%; }
/* 4K（2026-12-12 多分辨率走查）：百分比在 3840 下仍把「操作」撑到 ~595px（列里只有一枚「…」），
   奖励成长值 / 已解锁也各占 200+。宽屏改短列定宽，剩余宽度全部给触发条件。 */
@media (min-width: 2200px) {
  .oa-defs-table .ach-c-def-name { width: 26%; }
  .oa-defs-table .ach-c-def-type { width: 160px; }
  .oa-defs-table .ach-c-def-cond { width: auto; }
  .oa-defs-table .ach-c-def-xp { width: 140px; }
  .oa-defs-table .ach-c-def-unlocked { width: 180px; }
  .oa-defs-table .ach-c-def-act { width: 180px; }
}
/* 解锁记录：成就列收窄，学习者左移，避免标题与学习者之间裂开近半屏空白。 */
.ach-table .ach-c-title { width: 32%; min-width: 0; }
.ach-table .ach-c-user { width: 21%; }
.ach-table .ach-c-type { width: 9%; }
.ach-table .ach-c-xp { width: 8%; }
.ach-table .ach-c-earned { width: 18%; }
.ach-table .mk-c-act { width: 12%; }
.oa-def {
  display: flex;
  align-items: center;
  gap: var(--wf-space-2);
  min-width: 0;
}
.oa-def strong {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 600;
  color: var(--mk-ink);
}
.oa-type { font-weight: 400; }
.oa-cond {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--mk-muted);
}
/* 条件格内可点术语：静默时可读作正文，只留虚线下划线提示可点；悬停才转链接色。
   2026-12-05 验收：整列三行蓝字在单色表格里过于抢眼，蓝色留给真正的交互态。 */
.ac-card__term {
  display: inline-block;
  /* 桌面命中区：17px 术语补 4px 透明内衬到 25px，负外边距抵消，行高不变 */
  padding-block: 4px;
  margin-block: -4px;
  color: inherit;
  text-decoration: underline dotted;
  text-underline-offset: 3px;
  text-decoration-color: var(--mk-line);
  cursor: pointer;
}
.ac-card__term:hover { color: var(--mk-blue-text); text-decoration-color: currentColor; }

/* ================= 视图切换（原型 .tabs 下划线页签） =================
   样式 2026-10-05 CM1 收敛到全局 .tabs/.tab（mk-primitives.css），本页不再私持拷贝。
   嵌入根已改挂 .mk-page--fill（flex 列 + gap 12px），页签与卡片的节奏由 gap 承担——
   原 block 布局下补的 margin-bottom 不再需要（否则 12+12 双份间距）。 */

/* 原型 .tbl td：nowrap（长内容由 mk-cell-main/mk-cell-text 全局 max-width 截断兜底）。
   2026-10-05 CM6：收敛为全局修饰类 .mk-table--nowrap（表元素已挂该 class）。 */



.ac-grant-target {
  display: flex;
  align-items: center;
  gap: var(--wf-space-2);
  padding: 10px 12px;
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-xl);
  background: var(--mk-surface);
}
.ac-grant-target > div { flex: 1; display: grid; gap: 1px; min-width: 0; }
.ac-grant-target strong { font-size: var(--mk-fs-body); }

.ac-candidates { display: grid; gap: var(--wf-space-2); max-height: 220px; overflow-y: auto; }
.ac-candidate {
  display: grid;
  gap: 1px;
  padding: 8px 10px;
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-sm);
  background: var(--mk-surface);
  font: inherit;
  text-align: left;
  cursor: pointer;
  width: 100%;
}
.ac-candidate:hover { border-color: color-mix(in srgb, var(--mk-blue) 40%, transparent); }
.ac-candidate--on { border-color: var(--mk-blue); box-shadow: 0 0 0 2px color-mix(in srgb, var(--mk-blue) 12%, transparent); }
.ac-candidate strong { font-size: var(--mk-fs-micro); }
.ac-none { color: var(--mk-faint); font-size: var(--mk-fs-micro); text-align: center; padding: 10px 0; }
.ac-none--error { color: var(--mk-red); }

/* 4K：弹窗内容跟随全站节奏 */
@media (min-width: 2000px) {
  .ac-candidate strong { font-size: var(--mk-fs-body); }
  .ac-candidate { padding: 10px 12px; }
  .ac-none { font-size: var(--mk-fs-body); }
}
@media (min-width: 2800px) {
  .ac-candidate strong { font-size: var(--mk-fs-body); }
  .ac-candidate { padding: 12px 14px; }
  .ac-none { font-size: var(--mk-fs-body); }
}
@media (min-width: 3600px) {
  .ac-candidate strong { font-size: var(--mk-fs-emphasis); }
  .ac-candidate { padding: 14px 16px; }
  .ac-none { font-size: var(--mk-fs-emphasis); }
}

/* 成长值列 chip（批E）：沿用 Users 等级色阶语义（奖励值蓝调胶囊） */
.oa-xp {
  display: inline-block;
  padding: 1px 8px;
  border-radius: var(--wf-radius-pill);
  font-variant-numeric: tabular-nums;
  font-weight: 700;
  font-size: var(--mk-fs-micro);
  background: color-mix(in srgb, var(--mk-blue) 12%, transparent);
  color: var(--mk-accent-deep);
}
</style>
