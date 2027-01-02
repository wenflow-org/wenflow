<template>
  <div :class="embedded ? 'mk-page--fill an-embedded' : 'mk-page'">
    <div v-if="!embedded" class="mk-status" :class="activeCount ? 'mk-status--ok' : 'mk-status--muted'">
      <span class="mk-status__dot"></span>
      <strong class="mk-status__title">公告中心</strong>
      <span class="mk-status__sep"></span>
      <span class="mk-status__meta">共 {{ rows.length }} 条</span>
      <span class="mk-status__meta">生效中 {{ activeCount }}</span>
      <span class="mk-status__meta">草稿 {{ draftCount }}</span>
      <span class="mk-status__meta">已下线 {{ archivedCount }}</span>
    </div>

    <!-- .mk-card--fill：列表区（.mk-table-scroll）接管高度与纵向滚动、Pagination 卡内吸底；
         与 Feedback/Notifications 同口径（原 .an-list 的 calc(100dvh - Npx) 撑高已删，T1 禁令） -->
    <div class="mk-card mk-card--fill">
      <div class="mk-card__head">
        <div class="mk-filter">
          <!-- 级别 / 状态两维筛选：形态统一走胶囊内嵌下拉（2026-10-26），
               偏离默认值时整枚转浅蓝激活态，一眼看出筛过 -->
          <MkPillSelect
            v-model="severityFilter"
            label="级别"
            aria-label="按级别筛选"
            :options="severityOptions"
            :active="!!severityFilter"
          />
          <MkPillSelect
            v-model="statusFilter"
            label="状态"
            aria-label="按状态筛选"
            :options="statusOptions"
            :active="!!statusFilter"
          />
        </div>
        <span class="mk-card__head-right">
          <AppTimeZoneNote />
          <!-- 2026-12-09 文案降噪：此处原有一枚「共 N 条 · 草稿 N」，与独立页状态条、分页器
               「共 N 条」同屏三处同数（嵌入宿主时又只剩它与分页器两处）。总数由分页器单源承担，
               草稿数在「状态」下拉选项里带计数，这枚 meta 整条撤除。 -->
          <!-- 搜索槽位统一（2026-10-15 用户拍板全站列表页）：搜索移到右组首位 -->
          <MkFilterSearch v-model="keyword" placeholder="搜索标题 / 正文" />
          <!-- 命中数只在真筛过时出（2026-10-26 动线收口）：未筛时它与分页器「共 N 条」同数同源。
               带上「匹配」二字（2026-11-02 评审）：空态下单独一个「0 / 3 条」没有主语，
               被读成工具栏里的无名计数。 -->
          <span v-if="isFiltered && filtered.length < rows.length" class="mk-card__meta">匹配 {{ filtered.length }} / 共 {{ rows.length }} 条</span>
          <!-- 主操作归位（2026-10-26 用户「重新设计一下」）：原先它独占页签条下面一整行、
               靠右悬浮在卡片之外；现在与全站列表页同语法——卡头右组 = 搜索 → 主操作。
               独立页同一条出口，原先卡内那条 .an-toolbar 也一并撤除。 -->
          <button type="button" class="mk-btn mk-btn--sm mk-btn--primary" @click="openCreate">新建公告</button>
        </span>
      </div>

      <AdminSkeletonTable v-if="liveLoading && !rows.length" :cols="7" flat />
      <!-- 失败优先于旧数据：刷新失败时不能继续把上一页的行当成本次结果 -->
      <MkEmptyState
        v-else-if="liveFailed"
        min
        tone="error"
        title="公告加载失败"
        description="公告列表加载失败，请重试。"
        action-text="重试"
        action-busy-text="重试中…"
        :action-busy="liveRetrying"
        @action="retryLive"
      />
      <div v-else-if="filtered.length" class="mk-table-scroll an-list">
      <!-- 列表区由 .mk-card--fill > .mk-table-scroll 接管纵向滚动（an-list 仅留列/单元格口径） -->
      <!-- 原型 .tbl：width:100% 自动布局（无 colgroup/无 fixed），列按内容自然分宽；
           标题列 = 原型 .wrap 白名单（双行 cell-main + 正文预览换行），
           其余列 nowrap，长内容由全局 mk-cell-main max-width / an-body 截断兜底。
           列向原型对齐（1895-1898）：标题/状态/时间/创建人为原型列；级别/过期为现状真实
           能力保留；渠道/受众后端无对应字段，按纪律不硬造。 -->
      <table class="mk-table mk-table--nowrap ann-table">
        <thead>
          <tr>
            <th scope="col" class="ann-c-title">公告</th>
            <!-- 受众（2026-11-26）：运维巡检公告此前与用户公告同列，学习者横幅里会看到「夜间体检」 -->
            <th scope="col" class="ann-c-audience">受众</th>
            <th
              scope="col"
              class="mk-th--sortable ann-c-severity"
              :aria-sort="anSortState('severity')"
              @click="toggleAnSort('severity')"
            ><button type="button" class="mk-th__btn" @click.stop="toggleAnSort('severity')">级别<span class="mk-th__caret" aria-hidden="true"></span></button></th>
            <th
              scope="col"
              class="mk-th--sortable ann-c-status"
              :aria-sort="anSortState('status')"
              @click="toggleAnSort('status')"
            ><button type="button" class="mk-th__btn" @click.stop="toggleAnSort('status')">状态<span class="mk-th__caret" aria-hidden="true"></span></button></th>
            <th
              scope="col"
              class="mk-th--sortable ann-c-published"
              :aria-sort="anSortState('published')"
              @click="toggleAnSort('published')"
            ><button type="button" class="mk-th__btn" @click.stop="toggleAnSort('published')">发布<span class="mk-th__caret" aria-hidden="true"></span></button></th>
            <th
              scope="col"
              class="mk-th--sortable ann-c-expires"
              :aria-sort="anSortState('expires')"
              @click="toggleAnSort('expires')"
            ><button type="button" class="mk-th__btn" @click.stop="toggleAnSort('expires')">过期<span class="mk-th__caret" aria-hidden="true"></span></button></th>
            <th scope="col" class="ann-c-author">创建人</th>
            <!-- 操作列走平台规范右对齐（th.mk-th--right.mk-c-act + .mk-actions）；2027-01-02 撤掉 R10 只在本页生效的左对齐特例。 -->
            <th scope="col" class="mk-th--right mk-c-act">操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="r in paged" :key="r.id">
            <td>
              <div class="mk-cell-main">
                <strong class="notice-title" :title="r.title">{{ r.title }}</strong>
                <span class="mk-cell-sub an-body" :title="r.body">{{ r.body }}</span>
              </div>
            </td>
            <td data-label="受众"><span class="mk-badge" :class="audienceBadge(r.audience)">{{ audienceText(r.audience) }}</span></td>
            <td data-label="级别"><span class="mk-badge" :class="severityBadge(r.severity)">{{ severityText(r.severity) }}</span></td>
            <td data-label="状态">
              <span class="mk-badge" :class="statusBadge(r)">{{ statusText(r) }}</span>
            </td>
            <td data-label="发布" :class="{ 'mk-na': !r.publishedAt }" :title="r.publishedAt ? fmtAppDateFull(r.publishedAt) : ''">{{ r.publishedAt ? fmtDate(r.publishedAt) : '—' }}</td>
            <td data-label="过期" :class="[r.expiresAt ? expiresTone(r.expiresAt) : 'mk-na']" :title="r.expiresAt ? expiresTitle(r.expiresAt) : ''">{{ r.expiresAt ? fmtDate(r.expiresAt) : '不过期' }}</td>
            <td data-label="创建人">
              <span v-if="r.createdBy" class="mono an-author" :title="r.createdBy">{{ r.createdBy }}</span>
              <span v-else class="mk-na">—</span>
            </td>
            <td data-label="操作" class="an-td-actions">
              <div class="mk-actions">
                <button v-if="r.status !== 'published'" type="button" class="mk-link" :disabled="r.busy" @click="publish(r)">发布</button>
                <button type="button" class="mk-link" :disabled="r.busy" @click="openEdit(r)">编辑</button>
                <div class="mk-menu">
                  <!-- aria-expanded 按行判定（审核 #168）：menuOpen 是 useRowMenu 的全局布尔，
                       任一行开菜单其余行都报 expanded=true；openMenu 才是「本行是否开」 -->
                  <button type="button" class="mk-menu__btn" aria-label="更多操作" aria-haspopup="menu" :aria-expanded="openMenu === r.id" @click.stop="toggleMenu(r.id)">⋯</button>
                  <div v-if="openMenu === r.id" class="mk-menu__pop" role="menu" aria-label="更多操作" :style="popStyle" @click.stop>
                    <!-- 2026-11-30：非破坏性高频操作平铺（发布 / 编辑），下线与删除收进 ⋯；
                         不再把红色「下线」放在「编辑」左边，降低误触。 -->
                    <button v-if="r.status === 'published'" type="button" class="mk-menu__item mk-menu__item--danger" role="menuitem" :disabled="r.busy" @click="menuArchive(r)">下线</button>
                    <button type="button" class="mk-menu__item mk-menu__item--danger" role="menuitem" :disabled="r.busy" @click="menuRemove(r)">删除</button>
                  </div>
                </div>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
      </div>

      <!-- 空态补 icon（审核 #170）：同单元反馈/通知/成就三处均为「◌」。
           2026-11-02 评审：字符图标在缺字字体下渲染成豆腐方块，改走 #icon 插槽的线性图标。
           2026-11-03：描述句「放宽筛选条件试试。」撤除——它教人操作，而「清除筛选」就在同一行；
           反馈与目标对话两页早已按同一判例删掉，此处只是补齐一致性。 -->
      <MkEmptyState
        v-else
        :title="isFiltered ? '没有匹配的公告' : '还没有公告'"
        :description="isFiltered ? '' : '发布后学习者会在公告栏看到。'"
        :action-text="isFiltered ? '清除筛选' : '新建第一条公告'"
        :action-tone="isFiltered ? 'primary' : 'quiet'" min
        @action="isFiltered ? clearFilters() : openCreate()"
      >
        <template #icon><Megaphone :size="24" :stroke-width="1.5" aria-hidden="true" /></template>
      </MkEmptyState>
      <!-- 客户端分页（T1 硬约束「列表必须分页」）：筛选后按页切片，卡内尾部吸底 -->
      <Pagination
        v-if="filtered.length"
        v-model:page="page"
        v-model:pageSize="pageSize"
        :total="filtered.length"
      />
    </div>

    <!-- 新建 / 编辑公告 -->
    <Teleport to="body">
    <div v-if="createOpen" ref="maskRef" class="mk-modal">
      <div ref="panelRef" class="mk-modal__panel an-modal" role="dialog" :aria-label="editingId ? '编辑公告' : '新建公告'">
        <div class="mk-modal__head">
          <h3 class="mk-modal__title">{{ editingId ? '编辑公告' : '新建公告' }}</h3>
          <button type="button" class="mk-modal__close" aria-label="关闭" @click="closeCreate"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" style="display:block"><path d="M18 6 6 18M6 6l12 12" /></svg></button>
        </div>
        <div class="mk-modal__body">
          <label class="mk-field" :class="{ 'mk-field--error': errors.title }">
            <!-- 标签行两端对齐（2026-12-05 走查）：计数原先独占输入框下方一整行，
                 与「标题 *」之间隔着一整行空白。挪到标签右端后，同一行内「必填标记 ←→ 用量」
                 对齐，表单少两行、纵向也更紧凑。 -->
            <span class="an-label-split">
              <span>标题 <em class="mk-field__req">*</em></span>
              <span class="an-count">{{ form.title.length }} / {{ NOTICE_TITLE_MAX }} 字</span>
            </span>
            <input v-model="form.title" class="mk-field__input" placeholder="例如：系统维护通知" :maxlength="NOTICE_TITLE_MAX" />
            <span v-if="errors.title" class="mk-field__err">{{ errors.title }}</span>
          </label>
          <!-- 级别 / 受众同行双列（2026-12-05 走查）：两维各只有 3 个选项、占不到三分之一宽；窄屏（<560px）回落单列。 -->
          <div class="an-pair">
            <label class="mk-field">
              <span class="mk-field__label">级别</span>
              <!-- 三选一分组：role=group + aria-label，每个按钮带 aria-pressed（读屏可知当前级别；
                   选中态不再只靠颜色与描边表达，与 Feedback 状态 pill 同判例） -->
              <div class="an-severity" role="group" aria-label="公告级别">
                <button
                  v-for="s in severities"
                  :key="s.id"
                  type="button"
                  class="an-sev"
                  :class="[`an-sev--${s.id}`, { 'an-sev--on': form.severity === s.id }]"
                  :aria-pressed="form.severity === s.id"
                  @click="form.severity = s.id"
                >
                  {{ s.label }}
                </button>
              </div>
            </label>
            <label class="mk-field">
              <span class="mk-field__label">受众</span>
              <div class="an-severity" role="group" aria-label="公告受众">
                <button
                  v-for="a in audiences"
                  :key="a.id"
                  type="button"
                  class="an-sev an-sev--audience"
                  :class="{ 'an-sev--on': form.audience === a.id }"
                  :aria-pressed="form.audience === a.id"
                  @click="form.audience = a.id"
                >
                  {{ a.label }}
                </button>
              </div>
              <span v-if="form.audience === 'admin'" class="mk-field__hint" title="仅记录在管理端公告列表，任何前台都不展示">仅管理端列表记录，前台不展示</span>
              <span v-else class="mk-field__hint" title="用户端横幅按发布时间倒序展示，最多 3 条最新且未过期公告">用户端最多展示 3 条最新未过期公告；更早的仅留列表</span>
            </label>
          </div>
          <label class="mk-field" :class="{ 'mk-field--error': errors.body }">
            <span class="an-label-split">
              <span>正文 <em class="mk-field__req">*</em></span>
              <span class="an-count">{{ form.body.length }} / 3000 字</span>
            </span>
            <textarea v-model="form.body" class="mk-field__textarea" rows="4" maxlength="3000"></textarea>
            <span v-if="errors.body" class="mk-field__err">{{ errors.body }}</span>
          </label>
          <div class="mk-field">
            <!-- 必填项已带 *，非必填不再追加「（可选）」：标签后半句只是把「没有 *」再说一遍 -->
            <span class="mk-field__label">过期时间</span>
            <!-- 2026-11-01 外部评审：原生 datetime-local 在中文环境把空态渲染成「年 /月/日 --:--」
                 （字间空格不均、深色下与系统配色冲突），交给 MkDateTime 统一回显 + 快捷档 -->
            <MkDateTime
              v-model="form.expiresAt"
              label="过期时间"
              placeholder="留空则不过期"
            />
            <div class="an-exp-quick">
              <button type="button" class="mk-link" @click="setExpiresInDays(7)">7 天后</button>
              <button type="button" class="mk-link" @click="setExpiresInDays(30)">30 天后</button>
              <!-- 「清空」不是第三个快捷档（2026-12-05 走查）：原先与「7 天后 / 30 天后」同为
                   亮蓝 .mk-link，读起来像第三颗快捷时间，误点后已填的时间被清掉。
                   清除是「撤销已填值」，不是预设值——改为中性弱化文字，并在右侧隔开一段距离。 -->
              <button v-if="form.expiresAt" type="button" class="an-exp-clear" @click="form.expiresAt = ''">清空</button>
            </div>
          </div>
          <!-- 2026-11-01 外部评审（三轮）：勾选框「创建后立即发布」与主按钮「创建并发布」是同一件事，
               按钮文案还跟着勾选变，「取消勾选后按钮会变成什么」全靠猜。改成两个具名出口：
               存为草稿 / 创建并发布——勾选框撤除。
               2026-11-29 走查：原「提交前发布语义」一行复述按钮字面意思，已删。 -->
        </div>
        <div class="mk-modal__foot">
          <!-- 必填未齐时主按钮置灰（与站内通知弹窗一致），但把「还缺什么」写在动作左侧：
               只填标题、看着灰按钮猜缺哪一项是这轮走查最容易卡住的地方（2026-12-12）。 -->
          <span v-if="!formComplete" class="mk-modal__need" role="status">还缺：{{ missingFieldText }}</span>
          <!-- 统一关闭路径：提交中禁关（此前绕过 closeCreate，与 Esc/遮罩/✕ 的守卫不一致） -->
          <button type="button" class="mk-btn" @click="closeCreate">取消</button>
          <template v-if="editingId">
            <button type="button" class="mk-btn mk-btn--primary" :disabled="creating || !formComplete || !formDirty" @click="saveEdit()">
              {{ creating ? '保存中…' : '保存修改' }}
            </button>
          </template>
          <template v-else>
            <button type="button" class="mk-btn" :disabled="creating || !formComplete" @click="create(false)">
              {{ creating ? '存为草稿中…' : '存为草稿' }}
            </button>
            <button type="button" class="mk-btn mk-btn--primary" :disabled="creating || !formComplete" @click="create(true)">
              {{ creating ? '发布中…' : '创建并发布' }}
            </button>
          </template>
        </div>
      </div>
    </div>
    </Teleport>
  </div>
</template>

<script setup lang="ts">
import { computed, getCurrentInstance, nextTick, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { intent } from './store'
import {
  liveAnnouncements,
  liveCreateAnnouncement,
  liveUpdateAnnouncement,
  livePublishAnnouncement,
  liveArchiveAnnouncement,
  liveDeleteAnnouncement,
  liveFailures,
  liveLoading,
  errMsg,
  type AnnouncementAudience
} from './live'
import { announcementPublishedToast, archiveAnnouncementMessage, publishAnnouncementMessage } from './announcementAudienceCopy'
import { adminAnnouncementsApi } from '@/api/adminApi'
import { useEscape } from './useEscape'
import { useOverlay, useMaskClose } from './useOverlay'
import { useRowMenu } from './useRowMenu'
import { useTableSort } from './useTableSort'
import { askConfirm, doneConfirm, failConfirm } from './useConfirm'
import { toast } from '@/utils/toast'
import AdminSkeletonTable from './SkeletonTable.vue'
import MkFilterSearch from '@/components/mk/MkFilterSearch.vue'
import MkPillSelect from '@/components/mk/MkPillSelect.vue'
import MkEmptyState from '@/components/mk/MkEmptyState.vue'
import MkDateTime from '@/components/mk/MkDateTime.vue'
import Pagination from './Pagination.vue'
import { Megaphone } from 'lucide-vue-next'
import { NOTICE_TITLE_MAX } from '@/utils/noticeTitle'
import { fmtAppDate as fmtDate, fmtAppDateFull } from './appDate'
import AppTimeZoneNote from './AppTimeZoneNote.vue'
/** 嵌入模式：作为「通知与公告」页「公告」tab 渲染（仅去掉外层壳，状态条/新建/编辑弹窗保留）。 */
withDefaults(defineProps<{ embedded?: boolean }>(), { embedded: false })

interface Row {
  id: string
  title: string
  body: string
  severity: 'info' | 'warning' | 'critical'
  status: 'draft' | 'published' | 'archived'
  audience: AnnouncementAudience
  publishedAt: string | null
  expiresAt: string | null
  createdBy: string | null
  busy?: boolean
}


const rows = computed<Row[]>(() => liveAnnouncements.value)

/* live 拉取失败态：liveFailures 由 store 的 loadLiveData 填充（announcements 域失败时置位） */
const liveFailed = ref(false)
const liveRetrying = ref(false)

/* 客户端筛选：关键词 + 级别 + 状态（与学习者域列表页同形态） */
const keyword = ref('')
const severityFilter = ref('')
/* 深链预筛（2026-10-24）：运营中心 KPI「草稿公告」卡带 ?status=draft；无 router 上下文时降级为无筛选。
   2026-10-26：只认本页状态枚举——别的页签留下的 ?status=（如反馈的 new）会让列表静默变成
   「没有匹配的公告」，读起来像公告全没了。 */
const ANNOUNCE_STATUSES = new Set(['published', 'expired', 'draft', 'archived'])
const hasRouterCtx = !!getCurrentInstance()?.appContext.config.globalProperties.$router
const announceRoute = hasRouterCtx ? useRoute() : null
const initialStatus = typeof announceRoute?.query.status === 'string' ? String(announceRoute.query.status) : ''
const statusFilter = ref(ANNOUNCE_STATUSES.has(initialStatus) ? initialStatus : '')
/* URL → 筛选持续同步（2026-11-09）：KPI「草稿公告」是切到本页签的同一次导航里把 ?status=draft
   写进去的——本组件此刻才挂载，读到的是**旧** route（status 尚未落地），只在 setup 读一次会
   停在「全部状态」，与地址栏脱节。改成 watch（immediate）后首挂载与后续 in-place 改 query
   都对齐；非本页枚举（反馈的 new 等）一律清空，不把列表筛成「没有匹配的公告」。 */
watch(
  () => announceRoute?.query?.status,
  (s) => {
    const v = typeof s === 'string' && ANNOUNCE_STATUSES.has(s) ? s : ''
    if (v !== statusFilter.value) statusFilter.value = v
  },
  { immediate: true }
)

/* 两维筛选的选项（胶囊内嵌下拉）：空值 = 不筛该维 */
const severityOptions = [
  /* 「全部级别」→「全部」：触发器已把 label（级别）与选中项并排渲染，
     选项再写「全部级别」就是「级别 全部级别」（与状态同一判例，2026-11-09）。 */
  { value: '', label: '全部' },
  { value: 'info', label: '通知' },
  { value: 'warning', label: '提醒' },
  { value: 'critical', label: '紧急' },
]
const statusOptions = [
  /* 「全部状态」→「全部」：触发器已带「状态」label，选项不再复述（2026-11-09 走查）。 */
  { value: '', label: '全部' },
  { value: 'published', label: '生效中' },
  { value: 'expired', label: '已过期' },
  { value: 'draft', label: '草稿' },
  { value: 'archived', label: '已下线' },
]

/* 客户端排序：公告全量已在 live 层（拉全量 + 客户端分页），排序诚实。
   级别/状态按语义档位排（非字典序）；发布/过期按时间戳，空值由 useTableSort 恒排末尾。
   与 Feedback/Notifications 同款交互（点击列头切换升降序，localStorage 记忆）。 */
const SEVERITY_RANK: Record<Row['severity'], number> = { info: 0, warning: 1, critical: 2 }
const STATUS_RANK: Record<string, number> = { draft: 0, published: 1, archived: 2 }
const {
  toggle: toggleAnSort, sortState: anSortState, sortRows: sortAnRows,
} = useTableSort<Row>({
  accessors: {
    severity: (r) => SEVERITY_RANK[r.severity] ?? 0,
    status: (r) => STATUS_RANK[r.status] ?? 0,
    published: (r) => (r.publishedAt ? new Date(r.publishedAt).getTime() : null),
    expires: (r) => (r.expiresAt ? new Date(r.expiresAt).getTime() : null)
  },
  storageKey: 'wf_announcements_sort'
})

const filtered = computed(() => {
  const q = keyword.value.trim().toLowerCase()
  return sortAnRows(rows.value.filter((r) => {
    if (severityFilter.value && r.severity !== severityFilter.value) return false
    if (statusFilter.value) {
      // 状态口径与徽章一致：「生效中」仅含未过期的 published；已过期拆为独立选项——
      // 过期公告仍占列表却不属于任何旧筛选项，此前只能回「全部状态」人工翻找
      const expired = r.status === 'published' && r.expiresAt && new Date(r.expiresAt).getTime() <= Date.now()
      const st = r.status === 'published' ? (expired ? 'expired' : 'published') : r.status
      if (st !== statusFilter.value) return false
    }
    if (q && !`${r.title} ${r.body}`.toLowerCase().includes(q)) return false
    return true
  }))
})
const isFiltered = computed(() => !!keyword.value.trim() || !!severityFilter.value || !!statusFilter.value)
function clearFilters() {
  keyword.value = ''
  severityFilter.value = ''
  statusFilter.value = ''
}
/* 客户端分页（T1 硬约束「列表必须分页」）：公告全量在 live 层，筛选后按页切片；
   筛选/数据变化自动回第 1 页（与 Feedback/Notifications 同款） */
const page = ref(1)
const pageSize = ref(15)
const paged = computed(() => {
  const start = (page.value - 1) * pageSize.value
  return filtered.value.slice(start, start + pageSize.value)
})
watch(filtered, () => {
  page.value = 1
})

watch(
  liveFailures,
  () => {
    liveFailed.value = !!liveFailures.value.announcements
  },
  { deep: true, immediate: true }
)

/** 重试公告拉取：页面内直连 API，成功后写回 store（同步侧栏徽章）并清除失败标记 */
async function retryLive() {
  if (liveRetrying.value) return
  liveRetrying.value = true
  try {
    const res = await adminAnnouncementsApi.list()
    const body = res.data?.data ?? res.data ?? {}
    const items = body.items || []
    liveAnnouncements.value = items.map((a: Record<string, unknown>) => ({
      id: String(a.id),
      title: String(a.title || ''),
      body: String(a.body || ''),
      severity: (a.severity as Row['severity']) || 'info',
      status: (a.status as Row['status']) || 'draft',
      audience: (a.audience as AnnouncementAudience) || 'all',
      publishedAt: (a.publishedAt as string) || null,
      expiresAt: (a.expiresAt as string) || null,
      createdBy: (a.createdBy as string) || null,
      createdAt: String(a.createdAt || '')
    }))
    const next = { ...liveFailures.value }
    delete next.announcements
    liveFailures.value = next
    liveFailed.value = false
    toast.success('公告列表已刷新')
  } catch (e) {
    liveFailed.value = true
  } finally {
    liveRetrying.value = false
  }
}

/* 统计 */
const activeCount = computed(
  () => rows.value.filter((r) => r.status === 'published' && (!r.expiresAt || new Date(r.expiresAt).getTime() > Date.now())).length
)
const draftCount = computed(() => rows.value.filter((r) => r.status === 'draft').length)
const archivedCount = computed(() => rows.value.filter((r) => r.status === 'archived').length)

/* 操作 */
const { openMenu, toggleMenu, closeMenu, popStyle } = useRowMenu()

/** 菜单项执行：先关菜单再执行（避免菜单残留） */
function menuArchive(r: Row) {
  closeMenu()
  void archive(r)
}
function menuRemove(r: Row) {
  closeMenu()
  void remove(r)
}

async function publish(r: Row) {
  const ok = await askConfirm({
    title: '发布公告',
    message: publishAnnouncementMessage(r.title, r.audience),
    confirmText: '发布',
    /* 发布是正向动作（撤回即有对应反向动作），不该吃默认红底危险样式 */
    danger: false,
    busy: true
  })
  if (!ok) return
  r.busy = true
  try {
    await livePublishAnnouncement(r.id)
    toast.success(announcementPublishedToast(r.title, r.audience))
    doneConfirm()
  } catch (e) {
    toast.error(`发布失败：${errMsg(e)}`)
    failConfirm()
  } finally {
    r.busy = false
  }
}

async function archive(r: Row) {
  const ok = await askConfirm({
    title: '下线公告',
    message: archiveAnnouncementMessage(r.title, r.audience),
    confirmText: '下线',
    busy: true
  })
  if (!ok) return
  r.busy = true
  try {
    await liveArchiveAnnouncement(r.id)
    toast.success(`「${r.title}」已下线`)
    doneConfirm()
  } catch (e) {
    toast.error(`下线失败：${errMsg(e)}`)
    failConfirm()
  } finally {
    r.busy = false
  }
}

async function remove(r: Row) {
  const ok = await askConfirm({
    title: '删除公告',
    message: `确认删除公告「${r.title}」？\n该操作不可撤销。`,
    confirmText: '删除',
    busy: true
  })
  if (!ok) return
  r.busy = true
  try {
    await liveDeleteAnnouncement(r.id)
    toast.success('公告已删除')
    doneConfirm()
  } catch (e) {
    toast.error(`删除失败：${errMsg(e)}`)
    failConfirm()
  } finally {
    r.busy = false
  }
}

/* 新建 */
const createOpen = ref(false)
const creating = ref(false)
/** 弹窗统一关闭路径：提交中禁止 Esc/遮罩/✕ 误关；有未保存改动先确认（与用户/通知表单同判例）。
    保存成功后由 create()/saveEdit() 直接关窗，不经过这里，因此成功时不会反问。 */
function closeCreate() {
  if (creating.value) return
  if (!formDirty.value) { createOpen.value = false; return }
  void (async () => {
    const ok = await askConfirm({
      title: '放弃未保存的公告改动',
      message: '标题 / 级别 / 受众 / 正文 / 过期时间的改动尚未保存。',
      confirmText: '放弃修改',
      danger: true
    })
    if (ok) createOpen.value = false
  })()
}
useEscape(() => createOpen.value, closeCreate)
const panelRef = ref<HTMLElement | null>(null)
const maskRef = ref<HTMLElement | null>(null)
useOverlay(computed(() => createOpen.value), panelRef)
useMaskClose(maskRef, closeCreate)

/* intent 快捷动作「新建公告」：真正打开新建弹窗（原实现只清空不打开，快捷动作沦为死代码，
   上游入口承诺「直达新建」却毫无反应）。openCreate 为函数声明，提升可用。 */
watch(
  () => intent.quickAction,
  (a) => {
    if (a === 'create-announcement') {
      openCreate()
      intent.quickAction = ''
    }
  },
  { immediate: true }
)
const editingId = ref('')
const form = ref({
  title: '',
  body: '',
  severity: 'info' as 'info' | 'warning' | 'critical',
  audience: 'all' as AnnouncementAudience,
  expiresAt: '',
  publishNow: true
})
/** 打开时的表单快照：关闭前据此判断有没有未保存改动（2026-11-11 可用性） */
const initialForm = ref({ ...form.value })
const formDirty = computed(() => JSON.stringify(form.value) !== JSON.stringify(initialForm.value))
const errors = ref<{ title?: string; body?: string }>({})
/** 两个必填项都填了才允许提交（2026-11-02 评审）：标题/正文为空时主按钮原本仍是实心可点，
   与发送通知弹窗「标题为空即置灰」的处理相反；提交时的校验保留作兜底。 */
const formComplete = computed(() => !!form.value.title.trim() && !!form.value.body.trim())
/** 页脚「还缺：…」——与两个必填 * 同名，指到具体字段，不写解释句 */
const missingFieldText = computed(() => {
  const missing: string[] = []
  if (!form.value.title.trim()) missing.push('标题')
  if (!form.value.body.trim()) missing.push('正文')
  return missing.join('、')
})

const severities = [
  { id: 'info' as const, label: '通知' },
  { id: 'warning' as const, label: '提醒' },
  { id: 'critical' as const, label: '紧急' }
]

/** 受众：admin 仅管理端列表记录、前台不展示；learner/all 进入用户端横幅（最多 3 条最新未过期） */
const audiences: Array<{ id: AnnouncementAudience; label: string }> = [
  { id: 'all', label: '全部用户' },
  { id: 'learner', label: '仅学习者' },
  { id: 'admin', label: '仅管理端' }
]

function openCreate() {
  editingId.value = ''
  form.value = { title: '', body: '', severity: 'info', audience: 'all', expiresAt: '', publishNow: true }
  initialForm.value = { ...form.value }
  errors.value = {}
  createOpen.value = true
}

/** 嵌入模式（合并宿主）：暴露新建入口与计数给宿主；refresh 供宿主「刷新」按钮联动 */
defineExpose({ openCreate, activeCount, draftCount, archivedCount, refresh: retryLive })

/** 编辑：预填表单（publishedAt 与发布状态保持不动） */
function openEdit(r: Row) {
  editingId.value = r.id
  form.value = {
    title: r.title,
    body: r.body,
    severity: r.severity,
    audience: r.audience,
    expiresAt: r.expiresAt ? toLocalInput(r.expiresAt) : '',
    publishNow: false
  }
  initialForm.value = { ...form.value }
  errors.value = {}
  createOpen.value = true
}

/** ISO → datetime-local 输入框值（本地时区） */
function toLocalInput(iso: string): string {
  const d = new Date(iso)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** datetime-local 产生的是无时区本地值：提交前转 ISO 时间戳，避免时区漂移 */
function toIso(v: string): string | null {
  if (!v) return null
  const d = new Date(v)
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

/** 快捷档（2026-11-01 外部评审建议）：从此刻起 N 天整点，省得手拨日历 */
function setExpiresInDays(days: number): void {
  const d = new Date()
  d.setDate(d.getDate() + days)
  d.setHours(23, 59, 0, 0)
  form.value.expiresAt = toLocalInput(d.toISOString())
}

async function saveEdit() {
  if (creating.value) return
  // 未改动不提交（按钮已禁用，这里兜底防 Enter/程序化触发）
  if (!formDirty.value) return
  errors.value = {}
  if (!form.value.title.trim()) errors.value.title = '请输入标题'
  if (!form.value.body.trim()) errors.value.body = '请输入正文'
  if (Object.keys(errors.value).length) {
    void nextTick(() => {
      panelRef.value?.querySelector<HTMLElement>('.mk-field--error input, .mk-field--error textarea')?.focus()
    })
    return
  }
  creating.value = true
  try {
    await liveUpdateAnnouncement(editingId.value, {
      title: form.value.title.trim(),
      body: form.value.body.trim(),
      severity: form.value.severity,
      audience: form.value.audience,
      expiresAt: toIso(form.value.expiresAt)
    })
    createOpen.value = false
    toast.success('公告已保存')
  } catch (e) {
    toast.error(`保存失败：${errMsg(e)}`)
  } finally {
    creating.value = false
  }
}

async function create(publishNow: boolean) {
  if (creating.value) return
  errors.value = {}
  if (!form.value.title.trim()) errors.value.title = '请输入标题'
  if (!form.value.body.trim()) errors.value.body = '请输入正文'
  if (Object.keys(errors.value).length) {
    void nextTick(() => {
      panelRef.value?.querySelector<HTMLElement>('.mk-field--error input, .mk-field--error textarea')?.focus()
    })
    return
  }
  creating.value = true
  try {
    await liveCreateAnnouncement({
      title: form.value.title.trim(),
      body: form.value.body.trim(),
      severity: form.value.severity,
      audience: form.value.audience,
      expiresAt: toIso(form.value.expiresAt),
      publishNow
    })
    createOpen.value = false
    toast.success(publishNow ? '公告已创建并发布' : '草稿已创建')
  } catch (e) {
    toast.error(`创建失败：${errMsg(e)}`)
  } finally {
    creating.value = false
  }
}

const severityText = (s: string) => ({ info: '通知', warning: '提醒', critical: '紧急' }[s] || s)
const severityBadge = (s: string) => (s === 'critical' ? 'mk-badge--bad' : s === 'warning' ? 'mk-badge--warn' : 'mk-badge--info')
/** 受众标签：仅管理端记录=仅入管理端列表、前台不展示 */
const audienceText = (a: AnnouncementAudience) => ({ all: '全部', learner: '学习者', admin: '仅管理端' }[a] || '全部')
const audienceBadge = (a: AnnouncementAudience) => (a === 'admin' ? 'mk-badge--warn' : a === 'learner' ? 'mk-badge--info' : 'mk-badge--muted')
const statusText = (r: Row) => (r.status === 'published' ? (r.expiresAt && new Date(r.expiresAt).getTime() <= Date.now() ? '已过期' : '生效中') : r.status === 'draft' ? '草稿' : '已下线')
const statusBadge = (r: Row) => (statusText(r) === '生效中' ? 'mk-badge--ok' : statusText(r) === '已过期' ? 'mk-badge--muted' : r.status === 'draft' ? 'mk-badge--info' : 'mk-badge--muted')
/** 过期列：未来显示「剩 X 天/小时」，已过显示「已过期」（timeAgo 对未来一律「刚刚」，误导） */
function expiresTone(iso: string): string {
  const t = new Date(iso).getTime()
  if (!t || Number.isNaN(t)) return ''
  const diff = t - Date.now()
  if (diff <= 0) return 'an-exp--stale'
  return diff < 24 * 3600000 ? 'an-exp--soon' : ''
}
/** 过期列主口径 = 绝对时间（YYYY-MM-DD HH:mm，与全站时间口径一致）；倒计时退到 title。
 *  同一页的发布列也改绝对时间：管理公告要能精确核对生效 / 失效时刻，
 *  相对时间（刚刚 / 2 天前）不再做列的主口径（2026-11-11 时间格式审计）。 */
function expiresTitle(iso: string): string {
  const t = new Date(iso).getTime()
  if (!t || Number.isNaN(t)) return ''
  return `${fmtAppDateFull(iso)} · ${expiresLabel(iso)}`
}
function expiresLabel(iso: string): string {
  const t = new Date(iso).getTime()
  if (!t || Number.isNaN(t)) return '不过期'
  const diff = t - Date.now()
  if (diff > 0) {
    const h = Math.floor(diff / 3600000)
    if (h < 1) return '即将过期'
    return h < 24 ? `剩 ${h} 小时` : `剩 ${Math.floor(h / 24)} 天`
  }
  return '已过期'
}
</script>

<style scoped>
/* 嵌入模式（宿主通知与公告页 flex 列内）：占满剩余高度；高度由卡内 .mk-table-scroll 接管
   （.mk-card--fill 直接子元素），不再用 calc(100dvh - Npx) 撑列表区（T1 硬约束：min-height 撑屏禁令）。
   overflow:hidden 与 Feedback.vue .fb-embedded 同口径：空态带 --mk-empty-min-h 时由宿主裁切而非撑破页面 */
.an-embedded { flex: 1 1 auto; min-height: 0; overflow: hidden; }
/* 空态居中由共享口径承担（.mk-card--fill > .mk-empty--min { flex:1; min-height:0 } + 全局
   place-content:center）。2026-10-21 曾按用户「太靠下了」在本页覆写成贴顶（start center）——
   2026-10-24 全站空态收齐时实测该覆写在本页嵌入 ops-hub 后变成「文案贴顶 + 卡底 545px 空白」，
   与全站统一形态冲突，故撤除；本页的「新建公告」动作在卡头右组，不依赖空态内的按钮位置。 */
/* 单元格 nowrap 走表级 .mk-table--nowrap（表元素已挂）；
   标题列例外（原型 td.wrap）：双行 cell-main + 正文两行预览需要换行 */
.an-list .mk-table td:first-child { white-space: normal; }
/* 2026-12-12 1280 走查：公告标题是主列，自动布局却把它压到 98px，而日期列各占 ~190px
   （单行日期只需要 ~130）。给标题列下限，日期列由自动布局回落到内容宽。 */
.ann-table .ann-c-title { min-width: 220px; }
/* 操作列：表头与动作组走平台规范右对齐（ADMIN_VISUAL_LAYER_SPEC §4.2）；2027-01-02 撤掉 R10 左对齐特例，移动端卡片内操作行仍由 ann-mobile.css 左对齐。 */
.an-body {
  max-width: 380px;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
/* 工具条（原型 249-250 .toolbar）：右侧新建主钮（原型 1894-1899） */
/* 创建人列（原型 1898 创建人 mono sub）：mono 由全局 .mono 承载，此处补字号/弱化色 */
.an-author { font-size: var(--mk-fs-micro); color: var(--mk-muted); }
/* 级别 / 受众同行双列（2026-12-05 走查）：两维各 3 个选项，原先各占一整行。
   窄屏回落单列（选项仍可换行，不挤压）。
   弹窗同时加宽到 560px：受众三颗（「全部用户 / 仅学习者 / 仅管理端」）在 480px 的两等分里
   会折成两行，反而比原单列更高——双列要成立，得先给出足够宽度。 */
.an-modal { --mk-modal-w: 560px; }
.an-pair { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--wf-space-3); align-items: start; }
@media (max-width: 560px) {
  .an-pair { grid-template-columns: minmax(0, 1fr); }
}
/* 标签行两端对齐：左「标题 *」/「正文 *」，右用量计数——同一行内完成，不再独占输入框下一行。 */
.an-count {
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
  font-variant-numeric: tabular-nums;
  font-weight: 400;
}
/* 标签行两端对齐（页面前缀，见 design:check 规则 1：mk- 前缀只给全局原语） */
.an-label-split {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--wf-space-3);
}
.an-severity { display: flex; gap: var(--wf-space-1); flex-wrap: wrap; }
.an-sev {
  padding: 6px 14px;
  border-radius: var(--wf-radius-sm);
  border: 1px solid var(--mk-line);
  background: var(--mk-surface);
  font: inherit;
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  color: var(--mk-muted);
  cursor: pointer;
}
.an-sev--on.an-sev--info { border-color: var(--mk-blue); color: var(--mk-blue-text); background: var(--mk-blue-bg, #eef5ff); }
.an-sev--on.an-sev--warning { border-color: var(--mk-amber); color: var(--mk-amber); background: var(--mk-amber-bg); }
.an-sev--on.an-sev--critical { border-color: var(--mk-red); color: var(--mk-red); background: var(--mk-red-bg); }
/* 受众三选一（2026-11-26）：与级别同一颗药丸，但选中态统一走蓝——受众不是严重度，不该用红/琥珀 */
.an-sev--on.an-sev--audience { border-color: var(--mk-blue); color: var(--mk-blue-text); background: var(--mk-blue-bg, #eef5ff); }
/* 破坏性动作统一走全局 .mk-link--danger（红字）：2026-11-02 评审指出「下线」
   在此是琥珀色，而同一后台的「撤回」「删除」是红色，危险动作在同屏有两种颜色。 */
/* 过期时间快捷档：与字段同宽左对齐，一颗颗小链接，不抢主操作 */
.an-exp-quick { display: flex; gap: var(--wf-space-3); margin-top: 2px; align-items: center; }
.an-exp-quick .mk-link { font-size: var(--mk-fs-micro); }
/* 「清空」不是快捷档（2026-12-05 走查）：中性弱化文字 + 与两枚预设之间隔一段距离，
   避免被当成第三个时间选项误点。悬停才加深并转成下划线，仍是个可点的次操作。 */
.an-exp-clear {
  margin-left: auto;
  padding: 0;
  border: 0;
  background: none;
  font: inherit;
  font-size: var(--mk-fs-micro);
  color: var(--mk-faint);
  cursor: pointer;
}
.an-exp-clear:hover { color: var(--mk-muted); text-decoration: underline; }

/* 提交前可见的发布语义：低调说明，不抢两个出口按钮 */
/* ========== 大屏/4K 适配（全站 mk 体系档位：≥2000px 字号放大；zoom 档 ≥2800px→1.15、≥3600px→1.3） ========== */
@media (min-width: 2000px) {
  /* 2026-12-12 大屏走查：自动布局把「发布 / 过期」两列各拉到 ~600px，而公告正文明明只有
     两行预览，标题列反而比日期列还窄。按比例定宽：标题吃掉剩余空间，日期/徽章列收到内容宽。 */
  .ann-table .ann-c-title { width: 36%; }
  .ann-table .ann-c-audience { width: 9%; }
  .ann-table .ann-c-severity { width: 9%; }
  .ann-table .ann-c-status { width: 10%; }
  .ann-table .ann-c-published { width: 11%; }
  .ann-table .ann-c-expires { width: 11%; }
  .ann-table .ann-c-author { width: 6%; }
  /* 2026-12-21 R10：7% 在 2000px 档只有 ~110px，装不下「发布 编辑 ⋯」整组；加到 9% 并保底 140px */
  .ann-table .mk-c-act { width: 9%; min-width: 140px; }
  .an-body { max-width: 480px; }
  .an-severity { gap: var(--wf-space-2); }
  .an-sev { padding: 8px 16px; font-size: var(--mk-fs-micro); }
}
@media (min-width: 2800px) {
  .an-body { max-width: 600px; }
  .an-severity { gap: var(--wf-space-2); }
  .an-sev { padding: 9px 18px; font-size: var(--mk-fs-micro); }
}
@media (min-width: 3600px) {
  /* 4K（zoom 1.3 档）：字号继续放大 */
  .an-body { max-width: 720px; }
  .an-severity { gap: var(--wf-space-3); }
  .an-sev { padding: 11px 22px; font-size: var(--mk-fs-body); }
}
/* 过期列 tone（批A）：24h 内即将过期琥珀、已过期弱化 */
.an-exp--soon { color: var(--mk-amber); font-weight: 600; }
.an-exp--stale { color: var(--mk-faint); }
</style>
<style scoped src="./announcements/ann-mobile.css"></style>
