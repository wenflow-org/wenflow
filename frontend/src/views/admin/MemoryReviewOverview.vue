<template>
  <!-- 记忆与复习 · 跨用户总览（2026-10-12 用户拍板恢复：独立页退役时跨用户积压视图跟着没了，
       本页从 git 历史原样找回列表态——按待复习量排序的用户列表 + 到期时间轴下钻）。
       单用户明细不在这里：点行进学习者详情「记忆与复习 / 记忆调度」页签；
       旧深链 /admin/memory-review?userId=… 转发 learner 详情（见 onMounted）。 -->
  <div class="mr mk-page mk-page--fill">
    <!-- 页头（newui/admin pagehead）：页名与侧栏条目一致（2026-10-26 走查：侧栏已改
         「复习积压」——本页回答的是积压量，不是复习机制；页头却还叫「记忆与复习观测」）。
         原状态条与作用域开关整体退役 -->
    <MkPageHead title="复习积压">
      <template #actions>
        <ScopeSegmentedControl v-model="scope" :title="BUSINESS_SCOPE_HINT" />
      </template>
    </MkPageHead>
    <!-- 页头 KPI 带（2026-09-28）：页级绝对值只在这里出现一次；口径说明进各卡 title。
         B5-F3-2：取数未落定前显「—」+「取数中…」（不渲染裸 0），栅格挂 aria-busy。
         2026-10-12 用户走查「怎么双 kpi」：原为两段栅格（量值五卡 + 碎片率三卡），1920 下
         两段卡宽不一致（5 卡 ~310px vs 3 卡 ~530px），读作两套 KPI——并为一条单带。
         两域取数语义各自保留：碎片域（fragmentation）缺失仍显 '—' +「指标未取到」，不当 0。 -->
    <section class="mk-kpi-grid" :aria-busy="kpiPending || undefined">
      <MkKpi
        v-for="card in headKpiCards"
        :key="card.label"
        :label="card.label"
        :value="card.value"
        :value-note="card.valueNote"
        :hint="card.hint"
        :tone="card.tone"
        :title="card.title"
        :clickable="card.clickable"
        :class="{ 'mr-kpi--on': card.clickable && mrPill === 'attention' }"
        :aria-pressed="card.clickable ? mrPill === 'attention' : undefined"
        :aria-busy="kpiPending || undefined"
        @click="card.clickable ? (mrPill = mrPill === 'attention' ? 'all' : 'attention') : undefined"
      />
    </section>

    <!-- 到期时间轴分布带已退役（2026-10-17 用户走查「记忆与复习也不要了」）：
         该带是教学组最后一条 MkDistBand。它的两个作用分别有更直接的承载——
         到期总量在 KPI「当前到期」，逐用户到期量在「待复习」列且列表本就按到期倒序；
         200 条痕迹窗口的六档分桶只够说明「哪几天有几个点」，不值得占一整行。
         附带收益：页面不再额外拉一次最近 200 条痕迹（原来只为这条带）。 -->
    <div class="mk-card mk-card--fill">
      <div class="mk-card__head">
        <!-- 无卡题（2026-10-16 用户走查「其他地方表格都是没有表名称，用户列表几个字去掉」）：
             全站列表卡头一律「工具栏头」形态——筛选/搜索在左、窗口口径与列设置在右，
             不写「XX 列表」这种可由表头自明的标题。口径 meta 归右组贴右缘
             （首个子元素若为 meta 会被 .mk-card__head > :first-child 拉满行、文字贴左）。
             2026-10-17 用户「参考学习组做一些 pill」：分布带退役后左组是空的，
             补三枚复习状态快筛（有待复习 / 未复习 / 需关注），计数按当前页计算。 -->
        <div class="mk-filter">
          <MkPillSelect
            v-model="mrPillSelect"
            label="状态"
            aria-label="按复习状态筛选"
            :options="mrPillOptions"
            :active="mrPill !== 'all'"
          />
          <!-- 2026-10-26 用户走查「我非常讨厌这种文案」：原「仅当前页 · 共 N 位」口径行撤除。
               它复述的是分页机制本身，不是读数也不是可操作信息；「共 N 位」还与本页底部分页器
               的「共 N 位用户」逐字复读（同一事实两处出现）。 -->
        </div>
        <!-- 2026-10-23 用户「这种文案，不要」：卡头 meta 原样复述分页/排序/筛选的作用机制
             （「在全部用户里排好再分页，不是只排当前页」「快速筛选只作用于当前页」），
             既不是读数也不是可操作信息。页码与每页条数由底部 Pagination 自明，排序由列头
             caret 表达——这里整块撤掉，不再另写一行说明。 -->
        <!-- 2026-10-26 用户走查「搜索框 + 列 该有」：复习积压是学习组五张列表里唯一缺搜索与列设置的
             （图 2 走查）——用户量一大无法定位特定用户。右组补 MkFilterSearch + MkCols，
             与学习组其它列表同形态；搜索只在当前页命中（服务端分页只回本页行），
             列收起只控表头 / 行渲染。 -->
        <div class="mk-card__head-right">
          <MkFilterSearch v-model="keyword" placeholder="搜索名称 / 邮箱 / ID" aria-label="搜索学习者" />
          <MkCols
            :col-defs="mrColDefs"
            storage-key="wf_memory_review_hidden_cols"
            :default-hidden="[...mrDefaultHidden]"
            :locked="['user']"
            v-model:hidden="mrHiddenCols"
          />
        </div>
      </div>
      <!-- 取数失败不得渲染成「暂无数据」（R2）：有旧行时保留旧行并给带重试的 .mk-alert -->
      <div v-if="error && rows.length" class="mk-alert mk-alert--row" role="alert">
        <span class="mk-alert__msg">{{ error }}</span>
        <button type="button" class="mk-alert__btn" :disabled="loading" @click="refreshAll">{{ loading ? '重试中…' : '重试' }}</button>
      </div>
      <MkEmptyState
        v-if="error && !rows.length"
        min
        tone="error"
        title="复习积压加载失败"
        :description="error"
        action-text="重试"
        :action-busy="loading"
        action-busy-text="重试中…"
        @action="refreshAll"
      />
      <AdminSkeletonTable v-else-if="loading && !rows.length" :cols="9" :rows="userPageSize" flat />
      <!-- 整页无数据（2026-10-24 用户「空数据的时候，页面很奇怪，没有统一设计」）：
          min → 空态吃掉卡内剩余高度并在其中居中（.mk-card--fill > .mk-empty--min 共享口径），
          不再「文案贴顶 + 下方六百像素空白」 -->
      <MkEmptyState
        v-else-if="!loading && !rows.length"
        min
        title="暂无记忆痕迹数据"
        description=""
        action-text="查看教学会话"
        @action="goTeachingSessions"
      />
      <!-- 用户列表（行点击跳学习者详情，EG1：回车不劫持行内按钮）。
           0 行不渲染滚动容器（2026-10-24 全站空态收齐）：它带 flex:1 会吃满卡高，
           空态在容器内只能贴顶；改挂卡级 + min，与上面「整页无数据」同一形态。 -->
      <div v-else-if="filteredRows.length" class="mk-table-scroll">
        <table class="mk-table mk-table--click mk-table--fixed mr-table">
          <!-- 列集（2026-10-17 二次调整）：相邻列各画一条比例条会读成一排「重叠的条」，
               重要读数一律给独立列——待复习只留数字（颜色表达压力），记忆强度单独一列带条，
               最近复习与需关注也各自成列，不再把两项塞进同一格上下叠放。
               2026-11-09 用户走查（图 5）按「运营处理优先级」重排列序：
               用户 → 待复习（最核心积压数）→ 需关注（人工确认项）→ 记忆痕迹（总量）→
               记忆强度（掌握质量）→ 待合并同义词 / 未归类记忆（异常待整理）→ 最近复习 → 操作。
               同期对齐统一改左：短指标列（记忆痕迹 / 待复习 / 未归类记忆 / 记忆强度）原为右对齐，
               与左对齐表头各站一边、又与相邻左对齐列挤在一起（「9」紧贴「待确认 4」、
               「66%」紧贴「9 天前」），逐列左对齐后表头与数据共用一条垂直基准线。 -->
          <thead>
            <tr>
              <th scope="col" class="mk-th--sortable mr-c-user" :aria-sort="userSortState('name')"
                v-if="!mrHiddenCols.has('user')"
                @click="toggleUserSort('name')"
              ><button type="button" class="mk-th__btn" @click.stop="toggleUserSort('name')">学习者<span class="mk-th__caret" aria-hidden="true"></span></button></th>
              <th scope="col" class="mk-th--sortable mk-num mr-c-due" :aria-sort="userSortState('due')"
                v-if="!mrHiddenCols.has('due')"
                @click="toggleUserSort('due')"
              ><button type="button" class="mk-th__btn" @click.stop="toggleUserSort('due')">待复习<span class="mk-th__caret" aria-hidden="true"></span></button></th>
              <!-- 2026-11-09 走查 P2：需关注 是状态列（薄弱 / 待确认），不再右对齐（mk-th--right 撤除） -->
              <th scope="col" class="mk-th--sortable mr-c-weak" :aria-sort="userSortState('weak')"
                v-if="!mrHiddenCols.has('weak')"
                @click="toggleUserSort('weak')"
              ><button type="button" class="mk-th__btn" title="需关注：存在薄弱（FSRS 强度 < 40%）记忆痕迹，或待人工确认的归并项（与「需关注」筛选同判据，按当前页计算）" @click.stop="toggleUserSort('weak')">需关注<span class="mk-th__caret" aria-hidden="true"></span></button></th>
              <th scope="col" class="mk-th--sortable mr-c-traces" :aria-sort="userSortState('traces')"
                v-if="!mrHiddenCols.has('traces')"
                @click="toggleUserSort('traces')"
              ><button type="button" class="mk-th__btn" @click.stop="toggleUserSort('traces')">记忆痕迹<span class="mk-th__caret" aria-hidden="true"></span></button></th>
              <th scope="col" class="mk-th--sortable mr-c-strength" :aria-sort="userSortState('strength')"
                v-if="!mrHiddenCols.has('strength')"
                @click="toggleUserSort('strength')"
              ><button type="button" class="mk-th__btn" @click.stop="toggleUserSort('strength')">记忆强度<span class="mk-th__caret" aria-hidden="true"></span></button></th>
              <!-- 2026-11-09 走查 P2：待合并同义词 含「未观察」等文字态，按状态列左对齐（mk-num 撤除） -->
              <th scope="col" class="mk-th--sortable mr-c-prop" :aria-sort="userSortState('proposed')"
                v-if="!mrHiddenCols.has('prop')"
                @click="toggleUserSort('proposed')"
              ><button type="button" class="mk-th__btn" @click.stop="toggleUserSort('proposed')">待合并同义词<span class="mk-th__caret" aria-hidden="true"></span></button></th>
              <th scope="col" class="mk-th--sortable mk-num mr-c-scatter" :aria-sort="userSortState('scatter')"
                v-if="!mrHiddenCols.has('scatter')"
                @click="toggleUserSort('scatter')"
              ><button type="button" class="mk-th__btn" @click.stop="toggleUserSort('scatter')">未归类记忆<span class="mk-th__caret" aria-hidden="true"></span></button></th>
              <th scope="col" class="mk-th--sortable mr-c-last" :aria-sort="userSortState('lastReviewed')"
                v-if="!mrHiddenCols.has('last')"
                @click="toggleUserSort('lastReviewed')"
              ><button type="button" class="mk-th__btn" @click.stop="toggleUserSort('lastReviewed')">最近复习<span class="mk-th__caret" aria-hidden="true"></span></button></th>
              <th scope="col" class="mk-th--right mk-c-act">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="row in filteredRows"
              :key="row.userId"
              :data-mr-row="row.userId"
              tabindex="0"
              @click="openLearner(row.userId)"
              @keydown.enter.self.prevent="openLearner(row.userId)"
            >
              <td v-if="!mrHiddenCols.has('user')">
                <!-- 学习者格五页共用（2026-12-02）：本表第 1 列，姓名 600；
                     邮箱/用户 ID 只进 title，不再把内部 UUID 当副行漏出来 -->
                <MkLearnerCell
                  :name="row.name"
                  :email="row.email"
                  :is-test-account="row.isTestAccount"
                  :is-virtual-learner="row.isVirtualLearner"
                  primary
                />
              </td>
              <!-- 2026-11-01 外部评审 P1：「记忆痕迹 4」与「记忆强度 83%」并排时，
                   83% 其实是 3 条的平均（未初始化的痕迹没有强度、不计入平均），
                   读者会以为 4 条都参与了平均。把未计入平均的条数就地标出来。
                   2026-11-09 用户走查（图 5）：按运营处理优先级重排——待复习（积压数）最前，
                   需关注（人工确认项）次之，记忆痕迹（总量）与记忆强度（质量）随后。
                   同期四个短指标列改左对齐（2026-11-09）。
                   2026-12-05 改回右对齐：那次的问题其实是**表头没跟着右对齐**（表头在左、
                   数字在右各站一边），全站原语 `.mk-table th.mk-num{text-align:right}` 正是为它存在。
                   左对齐的代价实测更糟——「待复习 13」列宽 78px、文字 31px，右侧空 47px；
                   「未归类记忆 0」空 57px，短数字全贴在左边。现表头与单元格同挂 mk-num。 -->
              <td v-if="!mrHiddenCols.has('due')" class="mk-num" data-label="待复习">
                <!-- 只留数字：比例条移到「记忆强度」列，避免与相邻列的另一条并排读成一条 -->
                <span class="mr__due-num" :class="`mr__due-num--${dueTone(row)}`">{{ fmtCount(row.due) }}</span>
              </td>
              <!-- 2026-11-09 走查 P2：需关注 状态列（含「无」单字），去掉 mk-num 左对齐 -->
              <td v-if="!mrHiddenCols.has('weak')" data-label="需关注">
                <div v-if="row.weak > 0 || row.audit?.ambiguous" class="mr__focus">
                  <span v-if="row.weak > 0" class="mk-badge mk-badge--sm mk-badge--warn">薄弱 {{ fmtCount(row.weak) }}</span>
                  <!-- 待人工确认的同义归并：确认 / 驳回在「记忆调度」页签，点数字直达。
                       2026-11-02 走查：title 原为「…记忆条目：点击到「记忆调度」确认或驳回」，
                       后半句是操作说明 + 隔空指路（去哪一页改），撤除；只留对读数的定义——
                       「待确认 N」去掉定义就无从解读，且定义不描述本页版面。 -->
                  <!-- 2026-11-09 走查 P3：待确认 N 原是蓝色链接（mk-link），读起来像普通操作、失去警示感；
                       改成带琥珀底色的警告徽章（与同格「薄弱」徽章同一语义族），仍 @click.stop 可达记忆调度 -->
                  <button
                    v-if="row.audit?.ambiguous"
                    type="button"
                    class="mk-badge mk-badge--sm mk-badge--warn mr__act-badge"
                    title="模型判定为同义、等待人工确认合并的记忆条目"
                    @click.stop="openOps(row.userId)"
                  >待确认 {{ fmtCount(row.audit.ambiguous) }}</button>
                </div>
                <span v-else class="mr__none">无</span>
              </td>
              <td v-if="!mrHiddenCols.has('traces')" data-label="记忆痕迹">
                <span class="mr__num">{{ fmtCount(row.traces) }}</span>
                <span
                  v-if="uninitializedTraces(row) > 0"
                  class="mk-cell-sub mr__traces-sub"
                  :title="`${fmtCount(row.traces)} 条记忆痕迹里，有 ${fmtCount(uninitializedTraces(row))} 条还没有记忆强度（未初始化），不计入「记忆强度」的平均值`"
                >未初始化 {{ fmtCount(uninitializedTraces(row)) }}</span>
              </td>
              <td v-if="!mrHiddenCols.has('strength')" data-label="记忆强度">
                <!-- 2026-11-09 用户走查（图 5）+ 设计语言收敛：本页与「记忆调度」页
                     （MemoryReview.vue）都在讲「记忆强度」这一个字段，原先是两套读法
                     （这里「条 + 右对齐 %」、那里「.mk-meter 横排」）。统一走全站原语
                     .mk-meter：条子吃剩余宽度、数值固定槽，左对齐落在单元格里。 -->
                <span
                  v-if="row.avgStrength != null"
                  class="mk-meter"
                  :title="`按 ${row.tracesWithStrength ?? row.traces} 条有强度的痕迹取平均（另有 ${uninitializedTraces(row)} 条未初始化，不计入）`"
                >
                  <span class="mk-minibar mk-meter__bar" aria-hidden="true"><i class="mk-minibar__fill" :style="{ width: strengthPct(row) + '%' }"></i></span>
                  <em class="mk-meter__val">{{ strengthPct(row) }}%</em>
                </span>
                <span v-else class="mk-na">—</span>
              </td>
              <!-- 2026-11-09 走查 P2：待合并同义词 含「未观察」文字态，去掉 mk-num 左对齐 -->
              <td v-if="!mrHiddenCols.has('prop')" data-label="待合并同义词">
                <!-- 0 与「没观察」必须分开：审计投影是按用户跑观察才有的 -->
                <span
                  v-if="row.audit === null"
                  class="mr__none"
                  title="还没有对该学习者跑过归并观察——此列数字要先观察才有依据，与「观察过、结果为 0」不是一回事"
                >未观察</span>
                <button
                  v-else-if="row.proposed"
                  type="button"
                  class="mk-link mr__act"
                  @click.stop="openOps(row.userId)"
                >{{ fmtCount(row.proposed) }}</button>
                <span v-else class="mr__none">0</span>
              </td>
              <td v-if="!mrHiddenCols.has('scatter')" class="mk-num" data-label="未归类记忆">
                <button
                  v-if="row.scatter"
                  type="button"
                  class="mk-link mr__act"
                  @click.stop="openOps(row.userId)"
                >{{ fmtCount(row.scatter) }}</button>
                <span v-else class="mr__none">0</span>
              </td>
              <td :title="row.lastReviewedAt ? fullTime(row.lastReviewedAt) : undefined" v-if="!mrHiddenCols.has('last')" data-label="最近复习">
                <span v-if="row.lastReviewedAt" class="mk-cell-sub mk-cell-value">{{ relTime(row.lastReviewedAt) }}</span>
                <span v-else class="mr__none">未复习</span>
              </td>
              <td data-label="操作">
                <!-- 行可点（整行进详情），但只靠整行可点新人看不出这里有二级页：
                     补一颗明面上的「详情」（2026-10-19 用户建议），落点与整行点击同一个
                     openLearner（学习者的「记忆与复习」页签）。@click.stop 防与整行点击重复触发。 -->
                <div class="mk-actions">
                  <!-- 2026-12-12 走查：观察一次约 10–30 秒，原来只有 ⋯ 菜单里的按钮文案会变，
                       菜单一关就毫无反馈；在行内常驻一枚进行中标记。 -->
                  <span v-if="recomputingId === row.userId" class="mk-cell-sub" role="status">观察中…</span>
                  <button
                    type="button"
                    class="mk-link"
                    @click.stop="openLearner(row.userId)"
                  >详情</button>
                  <!-- 「重新观察」收进 ⋯（2026-12-05 五页统一）：它是低频维护动作，
                       原先每行常驻蓝色文字，与「详情」同权平铺。 -->
                  <div class="mk-menu">
                    <button
                      type="button"
                      class="mk-menu__btn"
                      aria-label="更多操作"
                      aria-haspopup="menu"
                      :aria-expanded="openMenu === row.userId"
                      @click.stop="toggleMenu(row.userId)"
                    >⋯</button>
                    <div v-if="openMenu === row.userId" class="mk-menu__pop" role="menu" aria-label="更多操作" :style="popStyle" @click.stop>
                      <button
                        type="button"
                        class="mk-menu__item"
                        role="menuitem"
                        title="重新跑一次该学习者的记忆复盘（归并观察），结果实时刷新。只记录建议，不改动记忆痕迹"
                        :disabled="recomputingId === row.userId"
                        @click="closeMenu(); recompute(row.userId, row.name)"
                      >{{ recomputingId === row.userId ? '观察中…' : '重新观察' }}</button>
                    </div>
                  </div>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <!-- 快筛 / 搜索筛空：给一个回「全部 + 清空搜索」的出口即可 -->
      <MkEmptyState
        v-else
        min
        title="没有符合条件的学习者"
        description="当前筛选条件下没有学习者，清除筛选可查看全部。"
        action-text="显示全部"
        @action="clearFilters"
      />
      <!-- 服务端分页（审核 #41）：total=后端全量有痕迹用户数（totals.users）；v-model:pageSize 接住条数变更。
           0 行不渲染（2026-10-24 用户「空数据的时候页面很奇怪」）：此前空数据页挂着
           「共 0 条 · 第 1 / 1 页」+ 每页条数下拉，指着一个没有任何行的列表翻页。
           快筛只作用于当前页 → 2026-11-09 走查把 note 改成带本页命中数的实话（见 scopeNote），
           否则「共 6 位用户」与表格 5 行同屏对不上。 -->
      <Pagination
        v-if="totals.users > 0"
        v-model:page="userPage"
        v-model:pageSize="userPageSize"
        :total="totals.users"
        :loading="loading"
        unit="位学习者"
        :note="scopeNote"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { adminMemoryReviewApi } from '@/api/adminApi'
import MkEmptyState from '@/components/mk/MkEmptyState.vue'
import MkKpi from '@/components/mk/MkKpi.vue'
import MkPageHead from '@/components/mk/MkPageHead.vue'
import MkLearnerCell from '@/components/mk/MkLearnerCell.vue'
import MkPillSelect from '@/components/mk/MkPillSelect.vue'
import MkFilterSearch from '@/components/mk/MkFilterSearch.vue'
import ScopeSegmentedControl from '@/components/mk/ScopeSegmentedControl.vue'
import { BUSINESS_SCOPE_HINT, type ScopeValue } from '@/components/mk/scopeSegmented'
import { useRowMenu } from './useRowMenu'
import MkCols from '@/components/mk/MkCols.vue'
import { localStorageSafe } from '@/utils/storage'
import AdminSkeletonTable from './SkeletonTable.vue'
import Pagination from './Pagination.vue'
import { useTableSort } from './useTableSort'
import { askConfirm } from './useConfirm'
import { LEARNER_DETAIL_LANDING } from './store'
import { detailPathOf } from './admin-shell/detailPaths'
import { useListQueryState } from './learner-profile'
import { toast } from '@/utils/toast'
import { errMsg, shortId, timeAgo, liveRefreshSeq } from './live'

/** 绝对时间悬停口径（全站统一 YYYY-MM-DD HH:mm）：toLocaleString 会渲染成 2026/11/11，禁止 */
function absDateTime(value?: string | null): string {
  if (!value) return ''
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return String(value)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}
/** 计数统一千分位；null / 非法值不伪装成 0 */
function fmtCount(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(Number(n))) return '—'
  return Number(n).toLocaleString('zh-CN')
}
/** 相对时间；timeAgo 超过 30 天会回落成 2026/11/11（违反全站绝对时间口径），此时改绝对时间 */
function relTime(value?: string | null): string {
  /* 2026-12-05 五页口径统一：超过 30 天由 timeAgo 退回 `YYYY-MM-DD`（不带时分），
     这里不再替换成 absDateTime 的「YYYY-MM-DD HH:mm」——同一个「多久没复习」的读数，
     学习路径只到日、本页到分钟，跨页对比时会被读成两种精度。
     完整时间仍在单元格 title（fullTime）里，需要精确值时悬停可查。 */
  return timeAgo(value)
}

interface AuditUserSummary {
  mode: string
  generatedAt: string
  candidates: number
  proposed: number
  autoApplicable: number
  ambiguous: number
  drops: number
  applied: number
  deleted: number
}

interface OverviewRow {
  userId: string
  name: string | null
  email: string | null
  isVirtualLearner: boolean
  /** 行内「测试」备注（2026-10-21 拍板：测试账号照常计入，只加备注） */
  isTestAccount?: boolean
  traces: number
  due: number
  audit: AuditUserSummary | null
  /** 按次留档的归并凭据计数（权威；审计滚动窗口之外的历史归并也计入） */
  merges?: { rollbackable: number; rolledBack: number }
  /* 原型 renderMemory 三列：薄弱 = FSRS 强度<40% 的痕迹数；平均强度 0-1，null = 无带 FSRS 强度的痕迹 */
  weak: number
  avgStrength: number | null
  /** 有 FSRS 强度的痕迹条数（avgStrength 的分母；traces 是全量，含未初始化） */
  tracesWithStrength?: number | null
  lastReviewedAt: string | null
  /** 模型判定为同义、待人工确认的记忆条目数（audit.proposed；没跑过归并观察的用户为 0） */
  proposed: number
  /** 未挂靠到标准概念的记忆标识数（列表列名「未归类记忆」） */
  scatter: number
}

/** 碎片率指标（R7 outlet 域契约 D）。字段缺失 → KPI 显 '—'（不把缺失当 0）。 */
interface FragmentationMetrics {
  duplicateLabelRatio?: number
  unattachedKeys?: number
  pendingReview?: number
}

const loading = ref(false)
const busy = ref(false)
const error = ref('')
/* 口径整组统一（2026-10-04 用户拍板）：get/set 走 live.ts 共享态，本页 watch 负责整页重新统计 */
/* 跨用户总览排序（2026-10-18 用户走查「5 列缺排序」）：服务端分页，排序键必须下发后端、
   在切片之前生效（useTableSort 头注的服务端模式）；这里只用它的状态/语义（caret + aria-sort）。 */
const {
  toggle: toggleUserSort,
  sortState: userSortState,
  sortKey: userSortKey,
  sortDir: userSortDir
} = useTableSort({
  keys: ['name', 'traces', 'due', 'weak', 'proposed', 'scatter', 'strength', 'lastReviewed'],
  defaultKey: 'due',
  defaultDir: 'desc',
  // 姓名/强度/最近复习首击升序（名字正序、最弱的在前、最久没复习的在前——「最该关注的在前」
  // 在时间列上的写法就是最久没复习的排头），其余首击降序（最多的在前）
  defaultDirOf: { name: 'asc', strength: 'asc', lastReviewed: 'asc' }
})
watch([userSortKey, userSortDir], () => {
  // 排序变了从第 1 页看（否则停在旧页会读作「排序没生效」）
  if (userPage.value !== 1) userPage.value = 1
  else void loadOverview()
})

const rows = ref<OverviewRow[]>([])
/* 用户列表服务端分页（审核 #41）：页码驱动 offset，totals.users 作分页 total */
const userPage = ref(1)
/* 2026-11-09 走查 P4：默认每页条数与学习组其它列表对齐（15），不再是 50。
   初值必须与下面 useListQueryState 的 defaultPageSize 同值，否则首次进入会被改写成 15 并多打一次请求。 */
const userPageSize = ref(15)
/** 数据范围（2026-12-05）：三档互斥，默认只看真实账号；列表与 totals 同源收窄。 */
const scope = ref<ScopeValue>('real')
function onScopeChange() {
  userPage.value = 1
  void loadOverview()
}
/* 行内 ⋯ 菜单（2026-12-05）：低频维护动作「重新观察」从常驻蓝字收进菜单。 */
const { openMenu, toggleMenu, closeMenu, popStyle } = useRowMenu()
/* 表头搜索（2026-11-09 走查 P2：学习组列表里唯一缺搜索的，用户量大时无法定位）：纯客户端、
   只命中当前页（服务端分页只回本页行），按 姓名 / 邮箱 / 短 id 匹配。声明提到快筛 watch 之前，
   否则 watch([mrPill, keyword]) 会读到未声明的 keyword。 */
const keyword = ref('')
watch(userPage, () => {
  void loadOverview()
})
watch(userPageSize, () => {
  if (userPage.value !== 1) {
    userPage.value = 1
  } else {
    void loadOverview()
  }
})

/* ===== 复习状态快筛（2026-10-17 用户「参考学习组做一些 pill」）=====
   三枚条件都直接来自行数据，计数按当前页计算——服务端分页只回 limit 条，
   用全库数字当 pill 计数会与本页行对不上。范围由卡头「仅当前页 · 共 N 位」与分页器 note 常驻写明。
   切筛选回第 1 页：否则在第 2 页勾选后看到的只是第 2 页命中的行。 */
type MrPill = 'all' | 'due' | 'unreviewed' | 'attention'
const mrPill = ref<MrPill>('all')
/* 返回态 URL 化（2026-10-24）：此前页码/筛选只在内存，从详情返回必回第 1 页。
   每页条数初值 50 必须与 defaultPageSize 同值，否则首次进入会被改写成 15 并多打一次请求。 */
useListQueryState(
  {
    pill: mrPill,
    /* 2026-11-09：本页补了搜索框，搜索词一并 URL 化（进详情返回 / 刷新后仍保留，与学习组其它列表同口径） */
    keyword,
    page: userPage,
    pageSize: userPageSize,
    allowedPills: ['all', 'due', 'unreviewed', 'attention'],
    defaultPageSize: 15,
    extra: [{
      /* 数据范围进 URL（2026-12-12 点击走查）：默认 real 不写地址，刷新/返回保持同一批读数。 */
      key: 'scope',
      get: () => (scope.value === 'real' ? '' : scope.value),
      set: (v) => { scope.value = v === 'test' || v === 'all' ? v : 'real' },
      allowed: ['test', 'all'],
    }],
  },
  { pill: 'mr' }
)
watch(scope, () => { onScopeChange() })
/* 切筛选 / 搜索回第 1 页：否则停留在旧页读到的是别的筛选结果（与学习组其它列表同口径）。
   搜索只作用于当前页，回到第 1 页才能看到本页全部命中行。 */
watch([mrPill, keyword], () => {
  if (userPage.value !== 1) userPage.value = 1
})
/** 清除筛选：回「全部」并清空搜索；URL 由 useListQueryState 同步删除 */
function clearFilters() {
  mrPill.value = 'all'
  keyword.value = ''
}
const mrPills = computed<Array<{ key: MrPill; label: string; n: number | null }>>(() => {
  const due = rows.value.filter((r) => r.due > 0).length
  const unreviewed = rows.value.filter((r) => !r.lastReviewedAt).length
  const attention = rows.value.filter((r) => r.weak > 0 || !!r.audit?.ambiguous).length
  return [
    { key: 'all', label: '全部', n: null },
    { key: 'due', label: '有待复习', n: due },
    { key: 'unreviewed', label: '未复习', n: unreviewed },
    { key: 'attention', label: '需关注', n: attention }
  ]
})
/** 卡头「状态」下拉的字符串代理（mrPill 是字面量联合） */
const mrPillSelect = computed({
  get: () => mrPill.value,
  set: (v: string) => { mrPill.value = (v as MrPill) }
})
const mrPillOptions = computed(() => [
  { value: 'all', label: '全部' },
  ...mrPills.value
    .filter((p) => p.key !== 'all')
    .map((p) => ({
      value: p.key,
      label: p.n != null ? `${p.label}（${p.n}）` : p.label,
      /* 2026-11-11（困惑测试 #37）：同一件事在卡上叫「需人工确认 4」（全库条数）、
         筛选里叫「需关注（1）」（当前页人数）——括号里的数必须说明是人数还是条数。 */
      hint: p.key === 'attention'
        ? '当前页命中的人数（不是全库待人工确认条数）'
        : p.key === 'due'
          ? '当前页有到期未复习痕迹的学习者数'
          : p.key === 'unreviewed'
            ? '当前页还没有复习记录的学习者数'
            : undefined
    }))
])

const visibleRows = computed(() => {
  if (mrPill.value === 'due') return rows.value.filter((r) => r.due > 0)
  if (mrPill.value === 'unreviewed') return rows.value.filter((r) => !r.lastReviewedAt)
  if (mrPill.value === 'attention') return rows.value.filter((r) => r.weak > 0 || !!r.audit?.ambiguous)
  return rows.value
})

/* 表头搜索（2026-11-09 走查 P2：五张学习组列表里唯一缺搜索的，用户量大时无法定位）：
   纯客户端、只命中当前页（服务端分页只回本页行，与快筛同口径）；按 姓名 / 邮箱 / 短 id 匹配，
   大小写不敏感且去空。筛选 / 搜索都只作用于当前页，因此都为空时才落到「没有符合条件的用户」。
   keyword 的声明已提到快筛 watch 之前，这里只接过滤计算。 */
const filteredRows = computed(() => {
  const list = visibleRows.value
  const kw = keyword.value.trim().toLowerCase()
  if (!kw) return list
  return list.filter((r) => {
    const sub = (r.name ?? '').toLowerCase().includes(kw)
    const email = (r.email ?? '').toLowerCase().includes(kw)
    const id = shortId(r.userId).toLowerCase().includes(kw)
    return sub || email || id
  })
})

/* 分页器的口径补充（2026-11-09 走查）：快筛与搜索都只作用**本页行**，而分页器的
   「共 N 位用户」是后端全量（服务端分页只回 limit 条）——两个数不同口径却挨着渲染。
   实测：切「有待复习（5）」后表格 5 行、页脚仍写「共 6 位用户」，读起来像少了一行。
   这里把本页命中数写出来，与旁边的全量数各自可对：共 6 位用户 · 本页命中 5 位。 */
const scopeNote = computed(() => {
  const narrowed = mrPill.value !== 'all' || !!keyword.value.trim()
  if (!narrowed) return ''
  return `筛选只作用本页 · 本页命中 ${fmtCount(filteredRows.value.length)} 位`
})

/* 列显隐（P1-3 公共组件 MkCols）：首列「用户」固定（主体标识）与操作列固定，其余可收起，
   键 localStorage 持久化。
   2026-11-09 补齐：此前复习积压是学习组列表里唯一没有列设置的。
   2026-11-09 走查（图 5）：列序与表头同步按运营处理优先级重排（待复习 → 需关注 → 记忆痕迹
   → 记忆强度 → 待合并同义词 → 未归类记忆 → 最近复习），列菜单顺序与表列一致。 */
const mrHiddenCols = ref<Set<string>>(new Set<string>())
const mrColDefs = [
  { key: 'user', label: '学习者' },
  { key: 'due', label: '待复习' },
  { key: 'weak', label: '需关注' },
  { key: 'traces', label: '记忆痕迹' },
  { key: 'strength', label: '记忆强度' },
  { key: 'prop', label: '待合并同义词' },
  { key: 'scatter', label: '未归类记忆' },
  { key: 'last', label: '最近复习' }] as const

/**
 * 首访默认收起的列（2026-12-05 走查）：某一列在**当前整页数据里全是 0** 时，
 * 它占着一整列宽度却零信息——实测「未归类记忆」四行全是 0。
 * 只在首次进入时按当时数据判定；用户手动在列菜单打开后不再自动收回
 * （MkCols 只在「仍是默认集」时出「恢复默认」，人工调整会被尊重）。
 */
const mrDefaultHidden = computed<string[]>(() => {
  const hide: string[] = []
  const all = rows.value
  if (all.length && all.every((r) => !r.scatter)) hide.push('scatter')
  return hide
})
/**
 * 首访按数据自动收起零列（2026-12-05）。
 *
 * 为什么不能只靠 :default-hidden：MkCols 在 onMounted 读它，而本页 rows 是异步拉来的，
 * 那一刻 rows 还是空数组 → 计算出 []，静默失效（实测清空 localStorage 后「未归类记忆」
 * 仍然显示）。这里等数据到达再写一次，且**只在首访**（localStorage 无记录）时写：
 * 用户手动在列菜单调过之后，不再替他改。
 */
const MR_COLS_STORAGE_KEY = 'wf_memory_review_hidden_cols'
function applyZeroColumnDefault() {
  try {
    if (localStorageSafe.getItem(MR_COLS_STORAGE_KEY) != null) return
    const zero = mrDefaultHidden.value
    if (!zero.length) return
    if (mrHiddenCols.value.has('scatter')) return
    mrHiddenCols.value = new Set([...mrHiddenCols.value, ...zero])
  } catch {
    /* 隐私模式忽略 */
  }
}
watch(() => rows.value.length, (n) => { if (n) applyZeroColumnDefault() }, { immediate: true })
const totals = ref({
  users: 0,
  traces: 0,
  due: 0,
  usersWithAudit: 0,
  proposed: 0,
  autoApplicable: 0,
  ambiguous: 0,
  applied: 0,
  deleted: 0,
  fragmentation: null as FragmentationMetrics | null
})
const overviewReady = ref(false)
const kpiPending = computed(() => !overviewReady.value && !error.value)

const duePct = computed(() => (totals.value.traces ? Math.round((totals.value.due / totals.value.traces) * 100) : 0));

/* 到期示警阈值（P1#13）：占全部痕迹 ≥20% 或人均 ≥5 条才抬警示；阈值写入 KPI title 披露 */
const DUE_WARN_PCT = 20
const DUE_WARN_PER_USER = 5
const dueWarn = computed(() => {
  const t = totals.value
  if (!t.due) return false
  const pct = t.traces ? (t.due / t.traces) * 100 : 100
  const perUser = t.users ? t.due / t.users : t.due
  return pct >= DUE_WARN_PCT || perUser >= DUE_WARN_PER_USER
})
const dueCardTitle = computed(() => {
  const t = totals.value
  // 抬警示的阈值一并披露（2026-11-22 审计 P3）：此前只有代码注释知道「占比 ≥20% 或人均 ≥5」
  return `到该复习而未复习 ${fmtCount(t.due)} 条，占全部记忆痕迹 ${duePct.value}%。占比 ≥${DUE_WARN_PCT}% 或人均 ≥${DUE_WARN_PER_USER} 条时抬警示`
})

/* 到期时间轴窗口与下钻计算已随分布带退役（2026-10-17）：页面不再额外拉最近 200 条痕迹，
   到期口径由 KPI「当前到期」与「待复习」列承担。 */

interface OverviewCard {
  label: string
  value: string | number
  /** 数值行内的小注记（仅「同一条读数的状态补充」用，如未观察时的「未观察」） */
  valueNote?: string
  /** 副行可缺省：只放取数三态，不写口径自述 */
  hint?: string
  /** 悬停只留读数本身（如「到该复习而未复习 N 条，占全部记录 X%」），不写机制与阈值说明 */
  title?: string
  tone?: 'ok' | 'warn' | 'bad' | 'muted' | ''
  /** 可点：点中落到对应快筛（「需人工确认」→ 需关注） */
  clickable?: boolean
}

/** 页级绝对值单一来源；失败/未落定一律 '—'（R2 + B5-F3-2），不静默归零 */
const overviewCards = computed<OverviewCard[]>(() => {
  const t = totals.value;
  /* 刷新失败但有旧行：KPI 与列表同口径保留旧值，标注「上次结果」；只有首载失败才置 — */
  const failed = !!error.value && !rows.value.length
  const stale = !!error.value && !!rows.value.length
  const pending = kpiPending.value
  const na = failed || pending
  const val = (v: number) => (na ? '—' : fmtCount(v))
  const numTone = (tone: OverviewCard['tone']): OverviewCard['tone'] => (failed ? 'bad' : pending || stale ? 'muted' : tone)
  const numHint = (text: string) => (failed ? '取数失败' : pending ? '取数中…' : stale ? '上次结果' : text)
  /* 待审队列已并入此卡（2026-10-22 用户「合并了」）：需人工确认的不是只有 ambiguous，
     同义概念待确认 + 模糊候选 + 未归类记忆清理建议才是完整的「人审待办」。口径取
     fragmentation.pendingReview；后端旧版没这个字段时退回 ambiguous，不静默归零。 */
  const reviewQueue = totals.value.fragmentation?.pendingReview
  /* 归并审计是「按用户跑观察」才有的投影：一条都没有时，需人工确认/待合并同义词的 0 不是
     「观察过、很干净」，而是「还没观察」。两者必须分开显示（2026-10-23 用户
     「为什么包括测试的也是很多0」——26 位测试用户、55 条痕迹，审计读数全是 0）。
     这个数必须与卡内其它读数同一个用户集（默认视图已排除虚拟学习者）：投影按全库数时，
     只有虚拟学习者被观察过也会 > 0，本卡于是把「没人观察」印成 0（2026-11-02 P1-5，
     后端 totals 已改成只在当前视图内计数）。 */
  const noAudit = (t.usersWithAudit ?? 0) === 0
  return [
    { label: '有记忆痕迹的学习者', value: val(t.users), hint: '当前视图内有至少一条记忆痕迹的学习者数', tone: numTone('') },
    { label: '记忆痕迹', value: val(t.traces), hint: '一条「概念—学习者」记忆记录，含掌握度与复习计划，不是会话数', tone: numTone('') },
    { label: '当前到期', value: val(t.due), hint: numHint(''), tone: numTone(dueWarn.value ? 'warn' : ''), title: dueCardTitle.value },
    {
      label: '需人工确认',
      /* 还没跑过观察时主位仍是一道「—」（与同排数字保持同一节奏），
         缺失原因用数值行内的小注记「未观察」补，不再把大号中文塞进数字位
         （2026-11-29 走查：五张卡里唯独这张字宽失控）。 */
      value: na ? '—' : noAudit ? '—' : (reviewQueue ?? t.ambiguous),
      valueNote: undefined,
      /* 2026-12-09 文案降噪：原 hint 是 80 字、把「两个数为何不同源」整套辩护摆上屏。
         卡面只留「是什么数的条数」，不同源的说明交给点卡后的筛选标题承担。 */
      hint: '全库待人审条数：人审档建议 + 需人工确认对 + 散键清理建议',
      tone: numTone(noAudit ? 'muted' : (reviewQueue ?? t.ambiguous) > 0 ? 'warn' : ''),
      /* 确认 / 驳回 / 回滚在「记忆调度」页签：卡可点，落到需关注快筛（同一批人） */
      clickable: !noAudit
    },
    /* 2026-10-23：待归并建议 / 未归类记忆不再占 KPI 卡——两项都能落到「哪位学习者」，
       改由列表的「待合并同义词」「未归类记忆」两列承载，页头只留列表无法表达的读数
       （2026-11-01 外部评审 P1：两列原名是内部算法/存储黑话，产品与运营读不懂，
        已改成业务可读文案） */
  ];
});

/* 碎片率 KPI 行（R7 outlet 域契约 D）：后端未部署（字段整体缺失）→ '—' +「指标未取到」。
   2026-10-22 起只留两卡：「待审队列」并入「需人工确认」，不再同维度说两遍。 */
const fragmentationCards = computed<OverviewCard[]>(() => {
  const frag = totals.value.fragmentation
  const failed = !!error.value && !rows.value.length
  const stale = !!error.value && !!rows.value.length
  const pending = kpiPending.value
  const na = failed || pending
  const numTone = (tone: OverviewCard['tone']): OverviewCard['tone'] => (failed ? 'bad' : pending || stale ? 'muted' : tone)
  /* 副行只留取数状态（2026-10-21）：口径与包含关系全部进 title */
  const stateHint = (missing: boolean) =>
    failed ? '取数失败' : pending ? '取数中…' : stale ? '上次结果' : missing ? '指标未取到' : ''
  const ratio = frag?.duplicateLabelRatio
  const hasDenominator = (totals.value.traces ?? 0) > 0
  return [
    {
      label: '措辞重复率',
      value: na || ratio == null || !hasDenominator ? '—' : `${Math.round(ratio * 100)}%`,
      hint: [stateHint(!frag || ratio == null), '含义相同、措辞重复的记忆记录占比。达到 20% 标需关注'].filter(Boolean).join(' · '),
      tone: numTone(!na && hasDenominator && ratio != null && ratio >= 0.2 ? 'warn' : '')
    },
  ];
});

/** 页头 KPI 单带（2026-10-12 用户走查「怎么双 kpi」）：量值五卡 + 治理碎片两卡合成一条，
    不再两段栅格——1920 下两段卡宽不一致（5 卡 ~310px vs 3 卡 ~530px），读作两套 KPI。
    两域取数语义各自保留：fragmentation 缺失仍由 fragmentationCards 出 '—' +「指标未取到」 */
const headKpiCards = computed<OverviewCard[]>(() => [...overviewCards.value, ...fragmentationCards.value])

/** 到期压力档：0=安静；占痕迹 ≥50% 或绝对数 ≥12 = 重压（红）；其余 = 提醒（琥珀） */
function dueTone(row: OverviewRow): 'none' | 'warn' | 'high' {
  if (!row.due) return 'none';
  const pct = row.traces ? (row.due / row.traces) * 100 : 100;
  return pct >= 50 || row.due >= 12 ? 'high' : 'warn';
}
function strengthPct(row: OverviewRow): number {
  return row.avgStrength == null ? 0 : Math.round(row.avgStrength * 100);
}
/** 未初始化痕迹数 = 全量痕迹 − 有强度的痕迹（后端 tracesWithStrength 缺失时按 0 处理，不臆造） */
function uninitializedTraces(row: OverviewRow): number {
  const withStrength = row.tracesWithStrength
  if (withStrength == null) return 0
  return Math.max(0, row.traces - withStrength)
}
function fullTime(iso: string): string {
  return absDateTime(iso);
}

/* last-wins 代际号（P2）：切口径/翻页时旧响应不得覆盖新状态 */
let overviewSeq = 0

async function loadOverview() {
  const seq = ++overviewSeq
  loading.value = true
  error.value = ''
  try {
    const res = await adminMemoryReviewApi.overview({
      limit: userPageSize.value,
      offset: (userPage.value - 1) * userPageSize.value,
      // 口径随页头三段器走（2026-12-05）：后端按 scope 解析数据范围。
      // 虚拟学习者的记忆在虚拟学习者详情里看。
      scope: scope.value,
      sort: userSortKey.value,
      order: userSortDir.value
    })
    if (seq !== overviewSeq) return
    const body = res.data?.data ?? res.data ?? {}
    /* 2026-10-23 用户「列的信息就很少，但是 kpi 信息很多」：把原来只住在 KPI 的两项
       （待归并建议 / 未归类记忆）搬到行上——它们本来就有逐用户读数，只是没接出来。 */
    rows.value = (Array.isArray(body.users) ? body.users : []).map((u: Record<string, any>) => ({
      ...u,
      proposed: Number(u.audit?.proposed ?? 0),
      scatter: Number(u.unattachedScatterKeys ?? 0)
    }))
    if (!rows.value.length && userPage.value > 1) {
      userPage.value = 1
      return
    }
    totals.value = { ...totals.value, ...(body.totals || {}) }
    overviewReady.value = true
  } catch (e) {
    if (seq !== overviewSeq) return
    error.value = errMsg(e)
  } finally {
    if (seq === overviewSeq) loading.value = false
  }
}

/** 概览（分布带退役后只剩这一路取数） */
async function refreshAll() {
  await loadOverview()
}

/* 顶栏刷新广播：本页数据（概览 + 碎片率）不在 live 域里，靠这条把顶栏那颗接过来 */
watch(liveRefreshSeq, () => { void refreshAll() })

/** 行内「重新观察」进行中标记：只转该行按钮文案，不锁整页 */
const recomputingId = ref('')

async function recompute(userId: string, name?: string | null) {
  if (recomputingId.value) return
  /* B5-F3-5：行级写动作补确认（observe 语义，仍写审计投影行） */
  const ok = await askConfirm({
    title: '重新观察',
    message: `确认对「${name || shortId(userId)}」重新跑一次记忆复盘？`
      + '将重新观察其记忆痕迹与归并建议（只记录建议，不改动记忆痕迹），结果实时刷新。'
      + '记忆痕迹较多时需要几十秒，期间行内保持「观察中…」，请不要关闭页面。',
    confirmText: '重新观察',
    danger: false
  })
  if (!ok) return
  busy.value = true
  recomputingId.value = userId
  error.value = ''
  try {
    await adminMemoryReviewApi.recompute(userId)
    await loadOverview()
    toast.success('已完成一次记忆复盘')
  } catch (e) {
    /* 行级动作失败只提示本行，不把整页共用 error 置上——否则顶部失败条、KPI 的
       「取数失败」与仍完整的列表会同时出现，把一次观察失败渲染成整页故障。 */
    toast.error(`重新观察失败：${errMsg(e)}`)
  } finally {
    busy.value = false
    recomputingId.value = ''
  }
}

const route = useRoute()
const router = useRouter()

/** 行 → 学习者详情并落在「记忆与复习」页签：本列表读的就是 FSRS 普查读数（记忆痕迹 / 待复习 /
 *  记忆强度），与详情同名页签同源同口径。落点常量单点在 store 的 LEARNER_DETAIL_LANDING。 */
function openLearner(userId: string) {
  /* 列表数字是账号级全路径口径：落到详情必须带「全部路径汇总」，否则详情默认的当前路径
     可能是 0 条记忆，读者会以为待复习 13 条凭空消失。 */
  void router.push({
    path: detailPathOf('memory-review', 'learner', userId),
    query: { tab: LEARNER_DETAIL_LANDING.memoryReview, pathScope: 'all' },
  })
}

/** 行内待办数字（待确认 / 待合并同义词 / 未归类记忆）→ 「记忆调度」页签：确认、驳回、回滚都在那里 */
function openOps(userId: string) {
  /* 这些数字同样是账号级全路径口径（待确认 20 等），不能落到详情默认的当前单路径；
     与整行点击同一落点，并显式带 pathScope=all（memory-ops 由 normalizeLdTab 归一到 memory）。 */
  void router.push({
    path: detailPathOf('memory-review', 'learner', userId),
    query: { tab: 'memory-ops', pathScope: 'all' },
  })
}
/** 整页无数据时的下一步：没有记忆痕迹通常意味着课堂 / 抽取没在跑 */
function goTeachingSessions() {
  void router.push('/admin/teaching-sessions')
}
onMounted(async () => {
  // 旧深链 /admin/memory-review?userId=… → 学习者详情「记忆与复习」页签：
  // 本列表读的就是 FSRS 普查，落到同名页签才看得到被点的那条记忆（与行点击同一落点常量）
  const queryUserId = typeof route.query.userId === 'string' ? route.query.userId : ''
  if (queryUserId) {
    const { userId: _drop, ...rest } = route.query
    router.replace({ path: detailPathOf('memory-review', 'learner', queryUserId), query: { ...rest, tab: LEARNER_DETAIL_LANDING.memoryReview, pathScope: 'all' } })
    return
  }
  await loadOverview()
})
</script>
<style scoped>
/* 固定列宽（2026-10-22 与教学组三表同判例）：学习者列在 auto 布局下按当页最长姓名分宽，
   翻页整表跳动；fixed 后按表头定死，余量按权重摊开。
   2026-11-03 视觉走查重校：上一版在校准后又长出两处——身份列改显邮箱（最长
   lin.jianwei@wenflow.local ≈146px）、操作列随全局 .mk-c-act 提到 140px，
   九列合计 1052 超出行宽 985，1280 下表底出现横滚条、且被切掉的正好是「详情 / 重新观察」
   （要横向滚动才能点到行操作）。按各列实测所需重分余量：身份 207 / 痕迹 83 / 待复习 72 /
   需关注 72 / 待合并同义词 98 / 未归类记忆 86 / 记忆强度 134 / 最近复习 86 / 操作 132，
   合计 978 ≤ 985，1280 无横滚。
   2026-11-09 用户走查（图 5）：列序改为运营处理优先级（待复习 → 需关注 → 痕迹 → 强度 →
   同义词 → 未归类 → 最近复习），各列所需宽度不变，只把声明顺序跟上。 */
.mr-c-user { width: 216px; }
.mr-c-due { width: 74px; }
.mr-c-weak { width: 74px; }
.mr-c-traces { width: 92px; }
.mr-c-strength { width: 132px; }
.mr-c-prop { width: 92px; }
.mr-c-scatter { width: 76px; }
.mr-c-last { width: 88px; }
/* 操作列宽度由全局 .mk-c-act 统一（2026-10-27） */
.mr { display: flex; flex-direction: column; }
/* ===== 用户列表（2026-09-28：表头回归——行列表没有表头，右侧裸数字无从解读）===== */
/* 待复习：只出数字，颜色表达压力（0=弱化 / 琥珀=提醒 / 琥珀加粗=重压）；占比口径进 title。
   2026-11-09 走查 P3 色彩语义闭环：到期压力统一琥珀系，与 KPI「当前到期」的琥珀警示同族
   （红色是「失败」语义，会读成两回事）；重压档用加粗与提醒档区分，不引入第二种色。 */
/* 待复习：只出数字，颜色表达压力（0=弱化 / 琥珀=提醒 / 琥珀重压）。字重一律 400——
   2026-12-02 用户走查：本表曾连续四列加粗（姓名 / 待复习 / 痕迹 / 强度），
   中间的 0 与「无」反显细虚；重压只靠琥珀色区分，不再飙粗。
   占比口径进 title。 */
.mr__due-num { font-variant-numeric: tabular-nums; font-weight: 400; }
.mr__due-num--none { color: var(--mk-faint); }
.mr__due-num--warn { color: var(--mk-amber); }
.mr__due-num--high { color: var(--mk-amber); }
/* 记忆痕迹计数：同属数值列，与待复习/强度同一字重档 */
.mr__num { font-variant-numeric: tabular-nums; font-weight: 400; }
/* 需关注：薄弱徽章 + 待确认入口（后者可点直达「记忆调度」）；无事项出一行「无」，不留空列 */
.mr__focus { display: inline-flex; align-items: center; gap: var(--wf-space-1); flex-wrap: wrap; }
.mr__none { color: var(--mk-faint); font-size: var(--mk-admin-fs-body); }
/* 行内数字按钮：读数是可点的入口，样式仍按数字（tabular-nums），只借 .mk-link 的交互语义。
   1–2 位数字只有 8–9px 宽，这里补到 24×24 的命中盒；负外边距抵掉内衬，列宽不变。 */
.mr__act {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 24px;
  min-height: 24px;
  margin-inline: -4px;
  padding: 0 4px;
  font-size: var(--mk-admin-fs-body);
  font-variant-numeric: tabular-nums;
}
/* 待确认徽章按钮：借 .mk-badge--warn 的底/边/色（字号字重由它给），只补原生 button 缺的指针；
   font-family / color 已由 main.css 的 button 归一承接，不再重复写 font:inherit（会把徽章字号盖掉） */
.mr__act-badge { display: inline-flex; align-items: center; min-height: 24px; cursor: pointer; }
/* 触控热区（2026-12-03 多分辨率走查 P2-3）：待确认徽章是筛选入口，手机上只有 21px 高。
   胶囊有底色，直接补内边距会把胶囊画高——改用一层透明覆盖层把命中盒撑到 37px。 */
@media (hover: none), (pointer: coarse), (max-width: 1024px) {
  .mr__act-badge { position: relative; }
  .mr__act-badge::before {
    content: '';
    position: absolute;
    inset: calc(-1 * var(--mk-space-2)) 0;
  }
}
/* 可点 KPI 的选中态：蓝只给可交互与选中 */
.mr-kpi--on { border-color: var(--mk-blue); }
/* 记忆强度已收进全站原语 .mk-meter（2026-11-09 设计语言收敛）：
   私有 .mr__strength / .mr__strength-pct / .mr__bar 三件套随之退役——
   与「记忆调度」页的同一字段不再各写一套读法。 */
/* 未初始化痕迹的角标（2026-11-01 外部评审 P1）：弱色小字，压在痕迹数下面，不与数字抢视线 */
.mr__traces-sub { display: block; font-size: var(--mk-admin-fs-aux); }
/* 窄屏（2026-10-17 实测）：八张 KPI 卡竖排后高于视口，fill 布局把列表卡压成 1px 高，
   表格整块不可达（页面滚到底也看不到）。窄屏让卡片按内容高度展开，改由页面容器滚动。
   媒体查询必须留在文件末尾：桌面 fill 规则在上面，插在前面会被盖回死代码。 */
@media (max-width: 900px) {
  .mr .mk-card--fill { flex: none; }
}
</style>
