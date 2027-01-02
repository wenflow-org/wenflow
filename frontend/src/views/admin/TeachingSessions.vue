<template>
  <div :class="embedded ? 'mk-page--fill ts-embedded ts-host' : 'mk-page mk-page--fill ts-host'">
    <!-- 教学会话页头（embedded 由宿主承载，本组件不渲染页头）。
         本页 20s 静默轮询 + 顶栏刷新（watch liveRefreshSeq）；拉取失败走错误条重试钮。
         2026-12-05：数据范围从表格工具栏的绿开关提到页头——它管整页 KPI 与列表。 -->
    <MkPageHead v-if="!embedded" title="教学会话">
      <template #actions>
        <ScopeSegmentedControl v-model="scope" :title="BUSINESS_SCOPE_HINT" />
      </template>
    </MkPageHead>

    <!-- 会话 KPI（空态也保留同一排 KPI，与学习业务其余四页一致）：需关注 / 异常 / 缺总结 / 有建议 / 完结率。
         2026-10-27 用户「去掉这个 pill，综合设计 KPI 面板和筛选」：KPI 是读数的唯一出处，
         也是可点即筛的快捷入口；卡头不再常驻任何 chip——
         · 需关注（派生视图）→ 点卡筛选，卡头只出现「已应用」可移除胶囊；
         · 异常（失败 / 收尾失败 / 超时）→ 点卡落到「状态」下拉的「异常」档；
         · 缺总结 → 落到「总结」下拉；有建议（服务端开关）→ 点卡筛选，卡头出现可移除胶囊；
         · 完结率只读。 -->
    <p v-if="!embedded && rows.length && loadFailed" class="ts-stale-note">以下 KPI 与列表均为上次结果</p>
    <!-- 2026-11-22 审计 P2：「有建议」是服务端过滤，生效时 KPI 分母随之换掉。
         2026-11-29 正文降噪：口径改挂 KPI 区 title，不再常驻提示条。 -->
    <section
      v-if="!embedded && (rows.length || !refreshing)"
      class="mk-kpi-grid"
      aria-label="教学会话运维关注量"
      :title="onlyAdvisory ? '当前只统计「有建议」的会话' : undefined"
    >
      <MkKpi
        clickable
        label="需关注"
        :value="attentionCount"
        :tone="attentionCount ? 'warn' : ''"
        :title="`失败 / 已超时、已完成但没写出总结、或带建议（附注）的会话合计 ${attentionCount} 节`"
        :class="{ 'ts-kpi--on': pill === 'attention' }"
        :aria-pressed="pill === 'attention'"
        @click="pill = pill === 'attention' ? 'all' : 'attention'"
      />
      <MkKpi
        label="异常"
        :value="abnormalSessionCount"
        :tone="abnormalSessionCount ? 'bad' : ''"
        :hint="abnormalHeap ? '异常堆积' : ''"
        hint-tone="bad"
        :clickable="!!abnormalSessionCount || statusFilter === 'abnormal'"
        :title="`失败 / 收尾失败 / 已超时合计 ${abnormalSessionCount}${abnormalHeap ? `（≥ ${TS_BAD_THRESHOLD}，异常堆积）` : ''}`"
        :class="{ 'ts-kpi--on': statusFilter === 'abnormal' }"
        :aria-pressed="abnormalSessionCount || statusFilter === 'abnormal' ? statusFilter === 'abnormal' : undefined"
        @click="toggleStatusFilter('abnormal')"
      />
      <MkKpi
        clickable
        label="缺总结"
        :value="missingWrapupCount"
        :tone="missingWrapupCount ? 'warn' : ''"
        :title="`已结束（完成 / 失败 / 已超时 / 已废弃 / 收尾失败）但没有写出总结的会话合计 ${missingWrapupCount} 节。与「需关注」不是包含关系：已废弃的课缺总结但不算需关注，进行中带建议的课算需关注但不缺总结`"
        :class="{ 'ts-kpi--on': wrapFilter === 'missing' }"
        :aria-pressed="wrapFilter === 'missing'"
        @click="wrapFilter = wrapFilter === 'missing' ? '' : 'missing'"
      />
      <MkKpi
        clickable
        label="有建议"
        :value="advisoryCount"
        :title="`带课后建议（附注）的会话合计 ${advisoryCount} 节`"
        :class="{ 'ts-kpi--on': onlyAdvisory }"
        :aria-pressed="onlyAdvisory"
        @click="toggleOnlyAdvisory"
      />
      <MkKpi
        label="完结率"
        :value="completionRate"
        :value-note="completedSessionNote"
        :title="`状态=已完成的会话 ${completedSessionCount} 节，占当前已加载全部 ${rows.length} 节（含进行中 / 已暂停等所有状态。分母是列表加载窗口，不是后端全量）`"
      />
    </section>

    <!-- 首载占位（2026-10-06 审核 #44）：KPI 带以 rows.length 为渲染条件，
         首载整块不存在，数据到达后插入把主表卡下推；改为首载渲染等高 .mk-skeleton 占位
         （R3 卡片区加载态），主表卡位置不跳。2026-10-17 分布带退役后只补 KPI 一排。 -->
    <section
      v-if="!embedded && refreshing && !rows.length && !loadFailed"
      class="mk-kpi-grid"
      aria-hidden="true"
    >
      <div v-for="n in 5" :key="n" class="mk-skeleton ts-skel-kpi"></div>
    </section>

    <!-- G5（2026-10-10）：深链未命中提示由常驻 alert 横幅改为一次性 toast（见 script 区 watch），
         此前横幅无关闭出口、?session= 不清就永久挂着 -->

    <div class="mk-card mk-card--fill">
      <div class="mk-card__head">
        <div class="mk-filter">
          <!-- 筛选区语法（2026-10-27 用户「去掉这个 pill，综合设计 KPI 面板和筛选」后定稿）：
               KPI 卡带 = 读数 + 一键筛选入口；卡头只留两种东西——
               ① 派生视图的「已应用」胶囊：只有当前生效才出现（需关注 / 有建议），点叉即清；
                  常驻 chip 组（有建议 / 异常）全部退役——它们的读数与入口都在 KPI 卡上；
               ② 维度（单选）= 一次一维的胶囊下拉，全部可见。
                  异常是状态维度的组合档（失败 / 收尾失败 / 超时），落在「状态」下拉里，
                  点 KPI「异常」卡与在下拉里选「异常」是同一个状态，不再各走一套。 -->
          <button
            v-for="view in appliedViews"
            :key="view.key"
            type="button"
            class="mk-pill mk-pill--active ts-view-chip"
            :title="`清除「${view.label}」视图`"
            @click="view.clear()"
          >{{ view.label }}<X :size="12" :stroke-width="2.5" aria-hidden="true" /></button>
          <MkPillSelect
            v-model="statusFilter"
            label="状态"
            aria-label="按状态筛选"
            :options="statusSelectOptions"
            :active="!!statusFilter"
          />
          <AdminFilterSelect
            v-model="wrapFilter"
            label="总结"
            aria-label="按总结筛选"
            :options="wrapSelectOptions"
            :active="!!wrapFilter"
          />
          <MkPillSelect
            v-model="modeFilter"
            label="课型"
            aria-label="按课型筛选"
            :options="modeSelectOptions"
            :active="!!modeFilter"
          />
          <MkPillSelect
            v-model="dateFilter"
            label="开始时间"
            aria-label="按开始时间筛选"
            :options="dateSelectOptions"
            :active="!!dateFilter"
          />
        </div>
        <div class="mk-card__head-right">
          <!-- 搜索槽位统一（2026-10-15 用户拍板全站列表页）：搜索移到右组首位 -->
          <MkFilterSearch v-model="keyword" placeholder="搜索主题 / 学习者 / 邮箱" />
          <!-- 口径切换/刷新加载反馈（2026-10-06 审核 F2-3）：列表接口实测可滞后数秒，
               此前全程无加载提示；这里给一处文字化「正在加载」（MkLoading 共享原语，
               含 role=status）。常驻卡头，切换口径时位置不跳。 -->
          <MkLoading v-if="refreshing" inline text="加载中…" />
          <MkCols
            :col-defs="tsColDefs"
            storage-key="wf_teaching_hidden_cols_v4"
            :default-hidden="TS_DEFAULT_HIDDEN"
            :locked="['classroom']"
            v-model:hidden="tsHiddenCols"
          />
          <span v-if="truncated" class="mk-card__meta">共 {{ fmtCount(listTotal) }} 节 · 当前显示最近 {{ fmtCount(LIST_LIMIT) }} 节</span>
        </div>
      </div>

      <div v-if="loadFailed" class="mk-alert mk-alert--row ts-error" role="alert">
        <span class="mk-alert__msg">{{ rows.length ? '教学会话刷新失败' : '教学会话加载失败' }}{{ loadError ? `：${loadError}` : '' }}{{ rows.length ? '（以下为上次结果）' : '' }}</span>
        <button type="button" class="mk-alert__btn" :disabled="refreshing" @click="refreshNow">{{ refreshing ? '重试中…' : '重试' }}</button>
      </div>

      <AdminSkeletonTable v-if="refreshing && !rows.length && !loadFailed" :cols="tsVisibleColCount" flat />
      <!-- 0 行不渲染滚动容器（2026-10-24 全站空态收齐）：它带 flex:1 会吃满卡高，把空态顶到卡底
           （实测文案上方 603px 空白）；空态改挂卡级 + min，吃掉卡内剩余高度并居中 -->
      <div v-else-if="filtered.length" class="mk-table-scroll ts-table-scroll">
        <!-- 固定列宽（2026-10-22 用户「翻页不同页码时候，列宽怎么还在变呢」）：自动布局下课堂/用户
             两列按当页最长内容分宽，翻页就跳；改 fixed + 逐列表头宽度，课堂列吸收余量。
             单元格 nowrap 不变，长内容仍由 .mk-cell-main / .mk-cell-sub 的 max-width 截断兜底。 -->
        <table v-if="filtered.length" class="mk-table mk-table--click mk-table--nowrap mk-table--fixed ts-table">
          <thead>
            <tr>
              <th
                scope="col"
                class="mk-th--sortable ts-c-topic"
                :aria-sort="tsSortState('topic')"
                @click="toggleTsSort('topic')"
              ><button type="button" class="mk-th__btn" @click.stop="toggleTsSort('topic')">课堂<span class="mk-th__caret" aria-hidden="true"></span></button></th>
              <th
                v-if="!tsHiddenCols.has('user')"
                scope="col"
                class="mk-th--sortable ts-c-user"
                :aria-sort="tsSortState('user')"
                @click="toggleTsSort('user')"
              ><button type="button" class="mk-th__btn" @click.stop="toggleTsSort('user')">学习者<span class="mk-th__caret" aria-hidden="true"></span></button></th>
              <th
                v-if="!tsHiddenCols.has('status')"
                scope="col"
                class="mk-th--sortable ts-c-status"
                :aria-sort="tsSortState('status')"
                @click="toggleTsSort('status')"
              ><button type="button" class="mk-th__btn" @click.stop="toggleTsSort('status')">状态<span class="mk-th__caret" aria-hidden="true"></span></button></th>
              <th
                v-if="!tsHiddenCols.has('mode')"
                scope="col"
                class="ts-c-mode"
              >课型</th>
              <th
                v-if="!tsHiddenCols.has('track')"
                scope="col"
                class="ts-c-track"
              >完成方式</th>
              <th
                v-if="!tsHiddenCols.has('duration')"
                scope="col"
                class="mk-th--sortable ts-c-dur"
                :aria-sort="tsSortState('interact')"
                @click="toggleTsSort('interact')"
              ><button type="button" class="mk-th__btn" @click.stop="toggleTsSort('interact')">时长<span class="mk-th__caret" aria-hidden="true"></span></button></th>
              <th v-if="!tsHiddenCols.has('messages')" scope="col" class="ts-c-msg">学习者发言</th>
              <th v-if="!tsHiddenCols.has('knowledge')" scope="col" class="ts-c-kp">知识点</th>
              <th v-if="!tsHiddenCols.has('output')" scope="col" class="ts-c-out">总结 · 建议</th>
              <th v-if="!tsHiddenCols.has('attention')" scope="col" class="ts-c-att">关注</th>
              <th
                v-if="!tsHiddenCols.has('start')"
                scope="col"
                class="mk-th--sortable ts-c-start"
                :aria-sort="tsSortState('start')"
                @click="toggleTsSort('start')"
              ><button type="button" class="mk-th__btn" @click.stop="toggleTsSort('start')">开始时间<span class="mk-th__caret" aria-hidden="true"></span></button></th>
              <!-- 操作列（2026-11-09 对齐图 1 学习路径 / 全站表格操作规范）：每行一枚主操作「详情」，
                   进与行点击同一个只读座舱（openSessionCockpit）；本页无次级动作，故只露「详情」。
                   列宽走全局 .mk-c-act（140px），与图 1 / 目标对话一致；课堂 / 操作在 MkCols 固定不可隐藏。 -->
              <th scope="col" class="mk-th--right mk-c-act">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="(r, i) in paged"
              :key="r.id || `row-${i}`"
              class="ts-row"
              tabindex="0"
              @click="openRow(r)"
              @keydown.enter.self.prevent="openRow(r)"
            >
              <td>
                <div class="mk-cell-main">
                  <div class="ts-title-row">
                    <strong :title="r.topic">{{ r.topic }}</strong>
                    <!-- 同一任务第 N 次尝试（2026-12-08 走查）：同 taskId 在加载窗口内出现 ≥2 次才标，
                         单次尝试不加噪。分母是加载窗口，不是后端全量（跨页历史尝试数不到）。 -->
                    <span
                      v-if="attemptIndexBySessionId.get(r.id)"
                      class="mk-badge mk-badge--sm ts-attempt"
                      :title="`同一任务在当前列表窗口内共 ${attemptIndexBySessionId.get(r.id)!.total} 次会话，这是第 ${attemptIndexBySessionId.get(r.id)!.no} 次。多次可能是重试或补课，按开始时间升序编号。分母是列表加载窗口，不是后端全量。`"
                    >第 {{ attemptIndexBySessionId.get(r.id)!.no }}/{{ attemptIndexBySessionId.get(r.id)!.total }} 次</span>
                  </div>
                  <!-- 副行并档（2026-10-06 审核 #39）：原「学科·任务类型」与「总结摘要」两行
                       合成一条（全文仍留 title），会话列三行并回两行，行高向全站 66px 档收敛 -->
                  <!-- 2026-11-01 外部评审 P2：副行原样带一截 8 位会话哈希（` · e69f0968`），
                       同批课堂的标题前缀本来就一样，截断后一整屏只能靠这串晦涩哈希区分，
                       看起来像复制粘贴。哈希退到悬停（完整 id 在座舱/日志里），副行只留可读信息。 -->
                  <!-- 2026-12-21 R11：副行的「任务 X」必须完整可读——学科段允许省略号，
                       任务标签 flex:none 不被挤掉（1280 下曾截成「… · 任务 …」）。 -->
                  <span class="mk-cell-sub ts-sub" :class="{ 'ts-summary': tsSubNote(r) }" :title="sessionSubTitle(r)"><span class="ts-sub__subject">{{ r.subject }}</span><template v-if="r.taskType && taskTypeText(r.taskType) !== '—'"><span class="ts-sub__sep" aria-hidden="true"> · </span><span class="ts-sub__task">任务 {{ taskTypeText(r.taskType) }}</span></template><template v-if="tsSubNote(r)"><span class="ts-sub__sep" aria-hidden="true"> · </span><span class="ts-sub__note">{{ tsSubNote(r)!.text }}</span></template></span>
                </div>
              </td>
              <td v-if="!tsHiddenCols.has('user')" data-label="学习者">
                <!-- 学习者格五页共用（2026-12-02）：姓名作为第 2 列统一 400 字重；
                     邮箱不再占一行副文本，只进 title（重名仍可悬停核对） -->
                <MkLearnerCell
                  :name="r.userName"
                  :email="r.email"
                  :is-test-account="r.isTestAccount"
                  :is-virtual-learner="r.isVirtualLearner"
                  :interactive="!!r.userId"
                  @select="openLearner(r.userId)"
                />
              </td>
              <td v-if="!tsHiddenCols.has('status')" data-label="状态">
                <!-- 2026-10-27 用户「还是太多数据了，为什么放那么多」：状态列只留一枚状态徽章。
                     进度 x/y、低参与 / 手动结束等从属说明全部收进 title，行内不再复述。 -->
                <div class="ts-status" :title="statusTitle(r)">
                  <span class="mk-badge ts-status__main" :class="statusBadge(r.status)">{{ teachingSessionStatusLabel(r.status) }}</span>
                </div>
              </td>
              <td v-if="!tsHiddenCols.has('mode')" data-label="课型">
                <!-- 2026-10-27：课型是分类值（正课/复习课/延伸课），不是需要着色的状态，去掉胶囊改纯文本。 -->
                <span class="ts-mode">{{ sessionModeText(r.mode) }}</span>
              </td>
              <td v-if="!tsHiddenCols.has('track')" data-label="完成方式">
                <div class="ts-track">
                  <span v-if="r.closure" class="ts-track__mode">{{ closureSourceText(r.closure.completionSource) }}</span>
                  <span v-else class="mk-na">—</span>
                </div>
              </td>
              <td v-if="!tsHiddenCols.has('duration')" data-label="时长">
                <div class="ts-ia ts-ia--dur" :title="interactTitle(r)">
                  <span v-if="r.duration" class="ts-ia__dur">{{ fmtDuration(r.duration) }}</span>
                  <span v-else class="mk-na" :title="durationEmptyTitle(r)">{{ durationEmptyText(r) }}</span>
                </div>
              </td>
              <td v-if="!tsHiddenCols.has('messages')" data-label="学习者发言">
                <div class="ts-ia ts-ia--msg" :title="interactTitle(r)">{{ fmtCount(r.messageCount) }} 条</div>
              </td>
              <td v-if="!tsHiddenCols.has('knowledge')" data-label="知识点">
                <div class="ts-ia ts-ia--kp" :title="interactTitle(r)">
                  <span v-if="r.knowledgePointCount">{{ r.knowledgePointCount }} 个</span>
                  <span v-else class="mk-na">—</span>
                </div>
              </td>
              <td v-if="!tsHiddenCols.has('output')" data-label="总结 · 建议">
                <!-- 2026-12-08 降噪（A+）：这一列只放「例外」，不再复读正常态。
                     · 正常完课/未到生成时机 → 空白。状态列已有「已完成」，
                       「有总结」在这屏是零增量信息（总结档位仍可从 KPI 与筛选查）。
                     · 缺总结 → 保留琥珀徽章，它是运营唯一要处置的总结异常。
                     · 异常 → 不再出现：状态列的红胶囊已是同一事实，相邻两列复读。
                     · 有建议 → 保留，它是 KPI「有建议」唯一的逐行落点。 -->
                <div class="ts-out" :title="wrapupCellTitle(r)">
                  <span v-if="wrapupTier(r) === 'missing'" class="mk-badge mk-badge--warn">缺总结</span>
                  <!-- 建议信号按处置态出徽章：仍需人看 = 「有建议」，学员已保持原计划 = 「已保持计划」。
                       只有高优先级上色，中/低走中性描边——否则一列暖色胶囊会压过左侧状态与右侧关注度。 -->
                  <span
                    v-if="r.hasAdvisory"
                    class="mk-badge mk-badge--sm"
                    :class="advisoryOpsBadgeCls(r.advisory)"
                    :title="advisoryOpsTitle(r.advisory)"
                  >{{ r.advisory?.learnerResponse?.action === 'keep' ? '已保持计划' : '有建议' }}</span>
                </div>
              </td>
              <td v-if="!tsHiddenCols.has('attention')" data-label="关注">
                <span
                  class="ts-att"
                  :class="`ts-att--${r.attention}`"
                >{{ r.attention === 'high' ? '高' : r.attention === 'medium' ? '中' : '低' }}</span>
              </td>
              <td v-if="!tsHiddenCols.has('start')" class="ts-c-start" data-label="开始时间">
                <span v-if="r.startAt" class="mk-cell-sub mk-cell-value" :title="startAbsTitle(r)">{{ r.startAt }}</span>
                <span v-else class="mk-na">—</span>
              </td>
              <!-- 操作列（课堂 / 操作为 MkCols 固定列）：主操作「详情」与行点击进同一个只读座舱。
                   2026-11-09 用户走查（图 3）「右侧操作列只有 详情，建议和图 1、图 2 一样保持
                   详情 ...」：补 ⋯ 菜单，把「看这个人 / 看这次课的总结」这类点名动作收进来
                   （仍不放执行日志入口——2026-10-19 用户拍板：工程排查面不进运营列表）。
                   详情 stop 冒泡，避免连带触发行点击进座舱两次。 -->
              <td data-label="操作">
                <div class="mk-actions">
                  <button
                    type="button"
                    class="mk-link"
                    :disabled="!r.id"
                    @click.stop="openSessionCockpit(r.id)"
                    @keydown.enter.stop.prevent="openSessionCockpit(r.id)"
                  >详情</button>
                  <div class="mk-menu">
                    <button type="button" class="mk-menu__btn" aria-label="更多操作" aria-haspopup="menu" :aria-expanded="openMenu === r.id" @click.stop="toggleMenu(r.id)">⋯</button>
                    <div v-if="openMenu === r.id" class="mk-menu__pop" role="menu" aria-label="更多操作" :style="popStyle" @click.stop>
                      <button
                        type="button"
                        class="mk-menu__item"
                        role="menuitem"
                        :disabled="!r.userId"
                        @click="goLearner(r)"
                      >查看学习者</button>
                      <!-- 没有总结就没有可看的页签：进行中 / 已结束缺总结都禁用，
                           不再把读者带进空页签（2026-11-29 B 端表格操作基线）。 -->
                      <button
                        type="button"
                        class="mk-menu__item"
                        role="menuitem"
                        :disabled="!r.id || wrapupTier(r) !== 'complete'"
                        :title="wrapupTier(r) === 'complete' ? '查看本次课堂的课后总结' : wrapupMenuDisabledTitle(r)"
                        @click="goWrapupTab(r)"
                      >查看课后总结</button>
                    </div>
                  </div>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <MkEmptyState
        v-else-if="!loadFailed || isFiltered"
        min
        :title="isFiltered ? '当前筛选无教学会话' : '暂无教学会话'"
        :description="isFiltered ? '当前筛选条件下没有教学会话，清除筛选可查看全部。' : ''"
        :action-text="isFiltered ? '清除筛选' : '查看学习者'"
        @action="isFiltered ? clearFilters() : goLearners()"
      />
      <!-- 客户端分页（统一 mk-pagination 页码器）：筛选后按页切片 -->
      <Pagination
        v-if="filtered.length"
        v-model:page="page"
        v-model:pageSize="pageSize"
        :total="filtered.length"
        :showTotal="true"
        :note="truncated ? `已载入 ${fmtCount(rows.length)} 节内统计` : ''"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { dataSource, openSubPage } from './store'
import { isDegradedWrapup } from './cockpitWrapup'
import { useSessionDrill } from './useSessionDrill'
import { useRowMenu } from './useRowMenu'
import { useListQueryState } from './learner-profile'
import { timeAgo, isPageCacheFresh, liveRefreshSeq, markPageFetched, errMsg } from './live'
import { sessionProgressTitle, taskTypeText, taskTypeTitle, sessionStatusBadgeCls as statusBadge, closureSourceText, sessionModeText, advisoryOpsTitle, advisoryOpsBadgeCls } from './statusText'
import { teachingSessionStatusLabel } from '@/utils/teachingSessionStatus'
import type { SessionProgress, OpsAdvisoryLike } from './statusText'
import { adminTeachingSessionsApi } from '@/api/adminApi'
import { useSafePolling } from '@/composables/useSafePolling'
import AdminSkeletonTable from './SkeletonTable.vue'
import Pagination from './Pagination.vue'
import MkFilterSearch from '@/components/mk/MkFilterSearch.vue'
import ScopeSegmentedControl from '@/components/mk/ScopeSegmentedControl.vue'
import { BUSINESS_SCOPE_HINT, type ScopeValue } from '@/components/mk/scopeSegmented'
import MkPillSelect from '@/components/mk/MkPillSelect.vue'
import AdminFilterSelect from '@/components/mk/AdminFilterSelect.vue'
import { useTableSort } from './useTableSort'
import MkCols from '@/components/mk/MkCols.vue'
import MkEmptyState from '@/components/mk/MkEmptyState.vue'
import MkLoading from '@/components/mk/MkLoading.vue'
import MkPageHead from '@/components/mk/MkPageHead.vue'
import MkLearnerCell from '@/components/mk/MkLearnerCell.vue'
import MkKpi from '@/components/mk/MkKpi.vue'

import { X } from 'lucide-vue-next'
import { toast } from '@/utils/toast'

/** 嵌入模式：作为「学习会话」页「教学会话」tab 渲染（宿主状态条承载域计数，本组件不上状态条）。
    （原 count/stats 上报链随合并宿主退役，2026-10-02 撤页头 KPI 区时一并清除） */
withDefaults(defineProps<{ embedded?: boolean }>(), { embedded: false })

interface WrapupSummary {
  topicSummary?: string
  knowledgeSummary?: string
  practiceAdvice?: string
  learningEvaluation?: string
}

interface Row {
  id: string
  userId: string
  /** 任务 id（后端 platform-teaching-sessions 已下发）：用于标出「同一任务第 N 次尝试」。
      2026-12-08 走查：同一任务三行并列（进行中/已完成/缺总结）时无归组、无次数角标，
      要判断「这学员到底会没会」得自己比时间。taskId 是唯一可归组的键。 */
  taskId: string
  topic: string
  subject: string
  taskType: string
  /** 课堂类型：tutor=正课 / review=复习课 / extension=延伸课（后两者不结算任务） */
  mode: string
  userName: string
  email: string
  /** 测试/审计备注标记（行内「测试」） */
  isVirtualLearner: boolean
  isTestAccount: boolean
  status: string
  /** 收束原因（后端从 teachingState.sessionArtifacts.endReason 读）：manual-end / task-completed /
      learner-abandoned；老会话缺失为 null。只用于给 completed 行加「手动结束」标注。 */
  endReason: string | null
  duration: number
  messageCount: number
  knowledgePointCount: number
  wrapupStatus: string
  hasAdvisory: boolean
  attention: 'high' | 'medium' | 'low'
  startAt: string
  /** 原始开始时间戳（日期范围筛选用） */
  startTime?: string
  wrapup: WrapupSummary | null
  /** 降级总结：超时/收束失败兜底（summary-only/*-fallback），练习建议是学习者向占位，后台不原样展示 */
  wrapupDegraded: boolean
  /** 评估失败：wrapup.sources.evaluation 非 model（failed / unavailable） */
  wrapupEvalFallback: boolean
  advisory: OpsAdvisoryLike | null
  progress: SessionProgress | null
  /** #105 收束观测（后端统一口径）：该会话任务完成事件的轨道/通道；null = 无收束记录 */
  closure: { track: string; completionSource: string } | null
}

const rows = ref<Row[]>([])
const refreshing = ref(false)
const loadFailed = ref(false)
/** 失败原因（P0：错误态要给可读原因，不能只吞成一句「加载失败」） */
const loadError = ref('')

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
  const rel = timeAgo(value)
  return /^\d{4}[-/]/.test(rel) ? absDateTime(value) : rel
}

/* 列表拉取上限：文案与实现共用同一常量，避免再次漂移
   （此前文案写「最近 100 条」而实现是 limit: 1000 —— 审计 附 A #9） */
const LIST_LIMIT = 1000

/* 终态集合：只有终态（completed/failed/timeout/discarded/finalization_failed）会话
   才适用「缺总结」口径；initializing/active/paused/finalizing 等非终态总结尚未到
   生成时机，缺失是正常过程态（此前把进行中会话也算「缺总结」，页头恒 warn、
   pill 计数虚高 —— P1） */
const TERMINAL_STATUSES = new Set(['completed', 'failed', 'timeout', 'discarded', 'finalization_failed'])
const isTerminal = (s: string) => TERMINAL_STATUSES.has(s)

/* 列表真实总量（后端 body.total）：达 LIST_LIMIT 上限时用于真实截断提示 */
const listTotal = ref(0)
/* 后端是否真的返回了 total：false 时卡头 meta 的「共 N」退化为已加载窗口行数 */
const totalFromBackend = ref(false)
/* 「只看有建议」服务端过滤（评审 §5 可点穿）：接 adminApi 既有 onlyWithAdvisory 参数 */
const onlyAdvisory = ref(false)
const truncated = computed(() => rows.value.length >= LIST_LIMIT)

/**
 * 同一任务的第几次尝试（2026-12-08 走查）。
 *
 * 同一任务常出现多行（进行中 / 已完成 / 缺总结），此前无归组、无次数角标，
 * 判断「这学员到底会没会」得自己比时间。这里按 taskId 在**当前已加载窗口**内
 * 按开始时间升序编号：只有同一 taskId 出现 ≥2 次才给角标（单次尝试不打扰）。
 * 口径写清：分母是列表加载窗口，不是后端全量——跨页的历史尝试数不到。
 */
const attemptIndexBySessionId = computed<Map<string, { no: number; total: number }>>(() => {
  const byTask = new Map<string, Row[]>()
  for (const row of rows.value) {
    if (!row.taskId) continue
    const list = byTask.get(row.taskId) ?? []
    list.push(row)
    byTask.set(row.taskId, list)
  }
  const out = new Map<string, { no: number; total: number }>()
  for (const list of byTask.values()) {
    if (list.length < 2) continue
    const ordered = [...list].sort((a, b) => new Date(a.startTime || 0).getTime() - new Date(b.startTime || 0).getTime())
    ordered.forEach((row, index) => out.set(row.id, { no: index + 1, total: ordered.length }))
  }
  return out
})

/* 请求代际号（2026-10-06 审核 F2-3，判例 GoalConversations.statsReqSeq）：
   本页列表接口实测可滞后数秒，且 20s 轮询与口径切换/手动刷新会并发；
   代际比对确保只有最新一笔写回 rows/总数，迟到的旧口径响应不得覆盖新口径。 */
let fetchSeq = 0

/** 数据范围（2026-12-05）：三档互斥，默认只看真实账号。
    声明必须在 fetchRows 之前——下方的 watch 是 immediate 的，挂载当帧就会调用 fetchRows，
    放在后面会命中 TDZ（实测报 "Cannot access ... before initialization"，整页加载失败）。 */
const scope = ref<ScopeValue>('real')

/* 静默拉取：成功即整表替换；失败保留旧数据（轮询不闪空态），并标记错误条。
   force = true 绕过页面级 TTL 缓存（显式刷新/口径切换/轮询用） */
async function fetchRows(force = false): Promise<boolean> {
  // 页面级 TTL 缓存：切换页面回来时跳过重复请求（轮询/显式刷新传 force 不受影响）
  if (!force && isPageCacheFresh('teaching-sessions') && rows.value.length) return true
  const seq = ++fetchSeq
  try {
    const res = await adminTeachingSessionsApi.list({
      limit: LIST_LIMIT,
      scope: scope.value,
      ...(onlyAdvisory.value ? { onlyWithAdvisory: true } : {})
    })
    // 已有更新的一笔在途/已回写 → 丢弃本笔（防旧口径覆盖新口径）
    if (seq !== fetchSeq) return true
    const body = res.data?.data ?? res.data ?? {}
    const items = body.items || []
    rows.value = items.map((s: Record<string, unknown>) => mapRow(s))
    /* 后端总量：达上限时给「共 N 条 · 仅显示最近 LIST_LIMIT 条」的真实截断提示（此前前端未用）。
       后端未回 total（非法/缺失）时兜底为窗口行数，且 totalFromBackend=false 禁止「全量」措辞 */
    const total = Number(body.total)
    totalFromBackend.value = Number.isFinite(total) && total > 0
    listTotal.value = totalFromBackend.value ? total : rows.value.length
    loadFailed.value = false
    loadError.value = ''
    markPageFetched('teaching-sessions')
    return true
  } catch (e) {
    if (seq === fetchSeq) {
      loadFailed.value = true
      loadError.value = errMsg(e)
    }
    return false
  }
}

/** 「只看有建议」toggle：服务端过滤切换后必须强制重拉（绕过 TTL 缓存） */
async function toggleOnlyAdvisory() {
  onlyAdvisory.value = !onlyAdvisory.value
  refreshing.value = true
  try {
    await fetchRows(true)
  } finally {
    refreshing.value = false
  }
}

async function refreshNow() {
  if (refreshing.value) return
  refreshing.value = true
  try {
    await fetchRows(true)
  } finally {
    refreshing.value = false
  }
}

/* G4：停留页面时静默轮询，避免状态过期（setTimeout 链 + 并发守卫 + 指数退避）。
   轮询传 force 绕过 TTL 缓存，保证每次 tick 都真实拉取；
   immediate:false —— 首拉由下方 watch 负责，避免同帧重复请求 */
const { start: startPolling } = useSafePolling(
  async () => { await fetchRows(true) },
  {
    interval: 20000,
    maxBackoff: 120000,
    circuitBreakerThreshold: 5,
    skipWhenHidden: true,
    immediate: false,
  }
)

watch(
  () => dataSource.value,
  async () => {
    refreshing.value = true
    try {
      const ok = await fetchRows()
      if (!ok) rows.value = []
    } finally {
      refreshing.value = false
    }
    // 首拉完成后再启动静默轮询（immediate:false，不会与首拉重复请求）
    startPolling()
  },
  { immediate: true }
)

/* 顶栏刷新（全站唯一刷新钮）：轮询之外的一次显式重拉 */
watch(liveRefreshSeq, () => { void fetchRows(true) })

/** 用户名兜底：userName → 邮箱前缀 → 「用户 ·尾4位」（不把裸 cuid 显示给运营） */
function displayName(s: Record<string, unknown>): string {
  const name = String(s.userName || '').trim()
  if (name) return name
  const email = String(s.email || '').trim()
  if (email && email.includes('@')) return email.slice(0, email.indexOf('@')) || email
  const uid = String(s.userId || '').trim()
  return uid ? `学习者 ·${uid.slice(-4)}` : '学习者'
}

/** 用户格 → 学习者详情（2026-10-18 用户走查：三处列表都没有这个入口） */
function openLearner(userId: string) {
  const id = String(userId || '')
  if (id) openSubPage('learner', id)
}
/** 空态出口：教学会话由学习者在端内发起，平台侧只能去看学习者 */
function goLearners() {
  if (router) void router.push('/admin/people')
}

/* ===== 完成方式列（#105 读侧接入）=====
   方式/轨道来自后端统一收束观测（closure），不是本页自算；无记录展示「—」，
   不用用户身份字段回填（回填/猜测正是 #105 要消灭的分叉口径）。
   文案字典单源在 statusText.ts（closureSourceText），与总览「完课量」KPI 共用。 */

/* ===== 课堂类型列（2026-10-21）=====
   复习课 / 延伸课不结算任务，列表原先与正课无法区分；类型读自 teaching_sessions.mode。
   文案/徽章单源在 statusText.ts（学习者详情页共用）。 */

function mapRow(s: Record<string, unknown>): Row {
  const wrapup = (s.wrapup as Record<string, unknown>) || null
  const summary = (wrapup?.summary as WrapupSummary) || null
  /* 后端 ReplanAdvisory：{shouldSuggest, priority, recommendation, scope, rationale, reasonCodes,
     learnerResponse:{action,at}, ui:{title,body,options}}；ui.* 是学员端文案，这里只留运营要用的
     字段（处置态/原因/范围），措辞由 statusText.advisoryOps* 单点给出 */
  const rawAdvisory = (s.advisory as Record<string, unknown>) || null
  const advisory = rawAdvisory
    ? {
        priority: String(rawAdvisory.priority || ''),
        recommendation: String(rawAdvisory.recommendation || ''),
        scope: String(rawAdvisory.scope || ''),
        reasonCodes: Array.isArray(rawAdvisory.reasonCodes) ? rawAdvisory.reasonCodes.map(String) : [],
        rationale: String(rawAdvisory.rationale || ''),
        learnerResponse: (rawAdvisory.learnerResponse as OpsAdvisoryLike['learnerResponse']) || null,
        ui: (rawAdvisory.ui as OpsAdvisoryLike['ui']) || null
      }
    : null
  const advisoryRelevant = !!advisory && rawAdvisory?.shouldSuggest !== false && !['none', ''].includes(advisory.priority)
  const wrapupStatus = wrapup?.status === 'complete' ? 'complete' : 'missing'
  const rawPracticeAdvice = String(summary?.practiceAdvice || '')
  const wrapupDegraded = isDegradedWrapup(wrapup, rawPracticeAdvice)
  /* 评估来源：artifact.sources.evaluation（teaching-wrapup 落库形状）；兼容顶层 evaluationSource。
     只有明确记为 model 才算评估成功——缺来源字段的老产物不猜。 */
  const wrapupSources = (wrapup?.sources as Record<string, unknown>) || null
  const evalSource = String(wrapupSources?.evaluation ?? wrapup?.evaluationSource ?? '')
  const wrapupEvalFallback = !!wrapup && evalSource !== '' && evalSource !== 'model'
  const attention: Row['attention'] =
    s.status === 'failed' || s.status === 'timeout' || (s.status === 'completed' && wrapupStatus === 'missing')
      ? 'high'
      : advisoryRelevant && advisory?.priority === 'high'
        ? 'high'
        : advisoryRelevant
          ? 'medium'
          : 'low'
  /* #105 收束观测：后端字段直通；缺失/空对象按「无收束记录」null（模板走中性「—」） */
  const rawClosure = (s.closure as Record<string, unknown>) || null
  return {
    /* s.id 缺失不得拼出 "undefined"（控制台按钮/抽屉标题已由 v-if="r.id" 守卫） */
    id: s.id ? String(s.id) : '',
    userId: String(s.userId || ''),
    taskId: s.taskId ? String(s.taskId) : '',
    /* 兜底不展示裸 cuid：主题回「未命名会话」；用户缺失降级邮箱前缀 → 「用户 ·尾4位」 */
    topic: String(s.topic || '未命名课堂'),
    subject: String(s.subject || '—'),
    taskType: String(s.taskType || ''),
    mode: String(s.mode || 'tutor'),
    userName: displayName(s),
    email: String(s.email || ''),
    isVirtualLearner: !!s.isVirtualLearner,
    isTestAccount: !!s.isTestAccount,
    status: String(s.status || ''),
    endReason: s.endReason ? String(s.endReason) : null,
    duration: Number(s.duration || 0),
    messageCount: Number(s.messageCount || 0),
    knowledgePointCount: Number(s.knowledgePointCount || 0),
    wrapupStatus,
    hasAdvisory: advisoryRelevant,
    attention,
    startAt: relTime(String(s.startTime || '')),
    startTime: s.startTime ? String(s.startTime) : undefined,
    wrapup: summary,
    wrapupDegraded,
    wrapupEvalFallback,
    advisory,
    progress: (s.progress as SessionProgress) || null,
    closure: rawClosure
      ? { track: String(rawClosure.track || 'legacy'), completionSource: String(rawClosure.completionSource || 'unknown') }
      : null
  }
}

/* 筛选 */
const pill = ref('all')
const keyword = ref('')
const statusFilter = ref('')
const modeFilter = ref('')
const dateFilter = ref('')
/* 总结筛选（degraded / eval-failed / missing）：总览「评估失败」「降级总结」的落地入口 */
const wrapFilter = ref('')

/* P1-3 列显隐（公共组件 MkCols）：首列课堂固定（主体标识），操作列固定；其余可隐藏。
   2026-10-22 用户「信息噪点太多了需要优化，可能要拿掉一些列」：默认只留
   课堂 / 用户 / 状态 / 时长 / 进度 / 产物 / 开始时间 / 操作 八列——
   · 完成方式：真实视角绝大多数行是「—」，逐条通道在详情/座舱里看；
   · 消息、知识点：条数读数与「时长 + 进度」重复，且「N 个」本身不可行动；
   · 关注：高/中/低三档在真实数据里近乎恒定，页头「需关注」KPI 与 chips 已承担分诊。
   四项都留在「列」菜单里可随时打开（升存储键 v2，旧本地配置不覆盖新默认）。 */
const TS_DEFAULT_HIDDEN = ['mode', 'track', 'messages', 'knowledge', 'attention'] as const
const tsColDefs = [
  { key: 'classroom', label: '课堂' },
  { key: 'user', label: '学习者' },
  { key: 'status', label: '状态' },
  { key: 'mode', label: '课型' },
  { key: 'track', label: '完成方式' },
  { key: 'duration', label: '时长' },
  { key: 'messages', label: '学习者发言' },
  { key: 'knowledge', label: '知识点' },
  { key: 'output', label: '总结 · 建议' },
  { key: 'attention', label: '关注' },
  { key: 'start', label: '开始时间' },
] as const
const tsHiddenCols = ref<Set<string>>(new Set<string>(TS_DEFAULT_HIDDEN))
/* 宽度分档（2026-10-22 起的默认密度；2026-11-01 走查 P41 重构显隐规则）：
   · 默认隐藏交给 TS_DEFAULT_HIDDEN（各断点同一份）：完成方式/消息/知识点/关注在
     任何窗口宽度都默认收起，默认密度不随视口变化。
   · 用户勾选即所见（P41）：完成方式/知识点/关注不再按视口强制覆盖——旧规则「窄档勾了
     也不显」让列菜单出现勾了却不出现的列（实测 1264px 勾「完成方式」无效）。现在窄档
     勾选即出现，多出的宽度走 .mk-table-scroll 横向滚动（列宽仍按 .ts-c-* 定死）。
    · 2026-12-21 R11：「开始时间」改为所有宽度默认可见（顶部就有按开始时间筛选，
      列表却曾在 <1440 把这一列强制收起）。窄档不再走 unavailable，收紧列宽（见文末
      @media (max-width:1439px)）后 1280 仍不出横向滚动；存储键升 v4，旧的自定义隐藏集
      不覆盖新默认（旧配置里若藏过 start 会继续藏）。 */
/* 首载骨架列数 = 当前可见列数（课型等 defs + 操作列），避免骨架到真表横向跳一格 */
const tsVisibleColCount = computed(() => 1 + tsColDefs.filter((c) => !tsHiddenCols.value.has(c.key)).length)
/* 视图态（2026-10-27 筛选重建）：原先「焦点 chips」把三个不同维度的东西并成一组单选胶囊
   （进行中 = 状态的一档、需关注 = 派生视图、缺总结 = 总结的一档），和右侧维度下拉各自背一份
   同一个数（选 chip「缺总结」时「总结」下拉仍显示「全部总结」）。现在真正派生的口径只剩
   「需关注 / 有建议」，以「已应用」胶囊出现，点一下清除；其余维度回到各自的下拉。
   页头 KPI 卡承接全部一键入口（需关注 / 异常 / 缺总结 / 有建议）。
   兼容旧深链：?focus=active / missing 仍会筛，胶囊也按同一张表给出可读名。 */
const VIEW_LABELS: Record<string, string> = { attention: '需关注', active: '进行中', missing: '缺总结' }
/* 派生视图的「已应用」胶囊（2026-10-27）：只有没有维度下拉可承载的视图才在这里出现；
   有下拉的（缺总结 / 异常）由下拉自身显示当前值，不再多出一枚重复 token。 */
const appliedViews = computed(() => {
  const views: Array<{ key: string; label: string; clear: () => void }> = []
  if (pill.value !== 'all') {
    const label = VIEW_LABELS[pill.value]
    if (label) views.push({ key: 'view', label, clear: () => { pill.value = 'all' } })
  }
  if (onlyAdvisory.value) {
    views.push({ key: 'advisory', label: '有建议', clear: toggleOnlyAdvisory })
  }
  return views
})

/* 状态筛选选项（对齐后端枚举：initializing/active/paused/timeout/superseded/failed/finalizing/finalization_failed/completed/discarded）。
   「异常」是失败 / 收尾失败 / 超时的组合档：KPI 卡与下拉共用这一个值，不再单独维护 abnormalOnly 开关。 */
const statusOptions = [
  { value: 'initializing', label: teachingSessionStatusLabel('initializing') }, { value: 'active', label: teachingSessionStatusLabel('active') },
  { value: 'paused', label: teachingSessionStatusLabel('paused') }, { value: 'timeout', label: teachingSessionStatusLabel('timeout') },
  { value: 'superseded', label: teachingSessionStatusLabel('superseded') }, { value: 'failed', label: teachingSessionStatusLabel('failed') },
  { value: 'finalizing', label: teachingSessionStatusLabel('finalizing') }, { value: 'finalization_failed', label: teachingSessionStatusLabel('finalization_failed') },
  { value: 'completed', label: teachingSessionStatusLabel('completed') }, { value: 'discarded', label: teachingSessionStatusLabel('discarded') },
 ]
/** 胶囊内嵌下拉的选项组（空值 = 不筛该维）。课型 / 开始时间 2026-10-27 从「筛选」弹层提到主栏：
    Carbon 的筛选模式明确要求「多个类别不得收进菜单/下拉」。
    2026-11-02 P2-1：每档带上当前窗口的条数，与 KPI 卡同源同批 rows（执行日志 / 反馈 /
    虚拟学习者三页的下拉都是这么标的）。计数取**未筛**的 rows，否则选中一档后其它档会全变 0；
    首载/失败时 rows 为空且分不清「没有数据」和「还没到」，此时只列名字不写 0。 */
const statusOptionCounts = computed<Record<string, number>>(() => {
  const out: Record<string, number> = {}
  for (const row of rows.value) out[row.status] = (out[row.status] || 0) + 1
  return out
})
const statusSelectOptions = computed(() => {
  const withCount = (label: string, count: number) => (rows.value.length ? `${label}（${fmtCount(count)}）` : label)
  return [
    { value: '', label: '全部' },
    // 档名与 ABNORMAL_STATUSES 三态对齐（2026-11-22 审计 P3：漏「收尾失败」，筛出的行像「档名对不上」）
    { value: 'abnormal', label: withCount('异常（失败 · 收尾失败 · 已超时）', abnormalSessionCount.value) },
    ...statusOptions.map((o) => ({ value: o.value, label: withCount(o.label, statusOptionCounts.value[o.value] || 0) }))
  ]
})
/* 空值项一律写「全部」（2026-11-09 走查）：此前是「全部总结 / 全部课型 / 全部时间」，
   而触发器本身已经带维度前缀（「总结 全部总结」），读出来是结巴；三个下拉的「不筛选」
   语义也本该同名——同一枚控件（MkPillSelect）里只有「状态」写的是「全部」。 */
/* 总结筛选（2026-12-03）：四档异常/正向用统一 AdminFilterSelect：
   有总结绿点、降级琥珀点、评估失败/缺总结红点；计数取「除总结维以外」的当前结果，
   选中一档后其它档仍可读。副文案压到 10 字左右并去开发黑话。 */
const WRAP_FILTER_KEYS = ['complete', 'degraded', 'eval-failed', 'missing'] as const
const wrapCountBase = computed(() => filterTeachingRows(rows.value, { includeWrap: false }))
const wrapOptionCounts = computed<Record<string, number>>(() => {
  const out: Record<string, number> = {}
  for (const key of WRAP_FILTER_KEYS) out[key] = 0
  for (const row of wrapCountBase.value) {
    for (const key of WRAP_FILTER_KEYS) {
      if (matchesWrapFilter(row, key)) out[key] += 1
    }
  }
  return out
})
const wrapSelectOptions = computed(() => {
  const showCounts = rows.value.length > 0
  const count = (n: number) => (showCounts ? n : undefined)
  const counts = wrapOptionCounts.value
  return [
    { value: '', label: '全部', count: count(wrapCountBase.value.length) },
    { value: 'complete', label: '有总结', count: count(counts.complete), tone: 'ok' as const, dividerBefore: true },
    {
      value: 'degraded',
      label: '降级总结',
      hint: '内容不完整',
      count: count(counts.degraded),
      tone: 'warn' as const,
      dividerBefore: true,
    },
    {
      value: 'eval-failed',
      label: '评估失败',
      hint: '总结已出，评估调用失败',
      count: count(counts['eval-failed']),
      tone: 'bad' as const,
    },
    {
      value: 'missing',
      label: '缺总结',
      count: count(counts.missing),
      tone: 'bad' as const,
    },
  ]
})
const modeSelectOptions = [
  { value: '', label: '全部' },
  { value: 'tutor', label: '正课' },
  { value: 'review', label: '复习课' },
  { value: 'extension', label: '延伸课' },
]
const dateSelectOptions = [
  { value: '', label: '全部' },
  // 档位窗口按课堂「开始时间」判断；没有开始时间戳的行（行内时间列显「—」）不参与该筛选，
  // 展开时随档位直接披露（2026-11-22 审计 P3：此前这一口径决定不可见）
  { value: '7d', label: '近 7 天', hint: '按课堂开始时间，缺开始时间的课堂不计入' },
  { value: '30d', label: '近 30 天', hint: '按课堂开始时间筛选，缺开始时间的课堂不参与' },
]

/* 异常读数：失败/收尾失败/超时合计（与进度列中断态、时间线失败/超时的排查口径一致）。
   KPI 卡与「状态」下拉的「异常」档同源同判据；阈值告警由 KPI 的红色 tone + 「异常堆积」hint 承载。 */
const ABNORMAL_STATUSES = new Set(['failed', 'finalization_failed', 'timeout'])
const abnormalSessionCount = computed(() =>
  rows.value.filter((r) => ABNORMAL_STATUSES.has(r.status)).length
)

/* ===== 完结率（2026-10-17 分布带退役后从带副文迁入 KPI）=====
   口径 = 已加载会话窗口（rows，最近 LIST_LIMIT 条），非后端全量；后端两位小数的
   46.15% 在这里四舍五入成 46%，避免小样本假精度。 */
const completionRate = computed(() => {
  const total = rows.value.length
  if (!total) return '—'
  return `${Math.round((rows.value.filter((r) => r.status === 'completed').length / total) * 100)}%`
})

/* 完结率副注（2026-11-09 推广图 5 指标卡副文案）：已完结 / 已加载总数，与 KPI 数字同源同批 rows。
   分母取已加载窗口（与 completionRate 同一口径），后端未回 total 时也无可用全量，故不臆造。 */
const completedSessionCount = computed(() => rows.value.filter((r) => r.status === 'completed').length)
const completedSessionNote = computed(() => (rows.value.length ? `已完成 ${fmtCount(completedSessionCount.value)}/${fmtCount(rows.value.length)}` : ''))

/* 客户端排序：数据全量在客户端（全量拉取）→ 排序诚实；默认保持服务端顺序。 */
const {
  toggle: toggleTsSort, sortState: tsSortState, sortRows: sortTsRows,
  sortKey: tsSortKey, sortDir: tsSortDir
} = useTableSort<Row>({
  accessors: {
    topic: (r) => r.topic,
    user: (r) => r.userName,
    status: (r) => r.status,
    interact: (r) => r.duration,
    start: (r) => r.startTime || r.startAt
  },
  storageKey: 'wf_teaching_sessions_sort'
})

function filterTeachingRows(source: Row[], opts: { includeWrap?: boolean } = {}): Row[] {
  let list = source
  if (pill.value === 'active') list = list.filter((r) => r.status === 'active')
  if (pill.value === 'attention') list = list.filter((r) => r.attention !== 'low')
  if (pill.value === 'missing') list = list.filter(isMissingWrapup)
  if (statusFilter.value === 'abnormal') {
    list = list.filter((r) => ABNORMAL_STATUSES.has(r.status))
  } else if (statusFilter.value) {
    list = list.filter((r) => r.status === statusFilter.value)
  }
  if (opts.includeWrap !== false && wrapFilter.value) {
    list = list.filter((r) => matchesWrapFilter(r, wrapFilter.value))
  }
  if (modeFilter.value) {
    list = list.filter((r) => (r.mode || 'tutor') === modeFilter.value)
  }
  if (dateFilter.value === '7d' || dateFilter.value === '30d') {
    const cutoff = Date.now() - (dateFilter.value === '7d' ? 7 : 30) * 86400000
    list = list.filter((r) => {
      // 无时间戳的行不拦截（行内时间列显「—」可辨认）；但这是不可见的口径决定，
      // 档名承诺「近 7 天」却在混入任意老的行——KPI title 处已同步披露（2026-11-22 审计 P3）
      if (!r.startTime) return true
      const t = new Date(r.startTime).getTime()
      return Number.isFinite(t) && t >= cutoff
    })
  }
  const q = keyword.value.trim().toLowerCase()
  if (q) list = list.filter((r) => `${r.topic} ${r.userName} ${r.email} ${r.id}`.toLowerCase().includes(q))
  return list
}

const filtered = computed(() => sortTsRows(filterTeachingRows(rows.value)))

/** 状态下拉与「异常」KPI 卡共用：再点同一档 = 取消（与 KPI 卡的按下态同一语法） */
function toggleStatusFilter(value: string) {
  statusFilter.value = statusFilter.value === value ? '' : value
}

/** 总结筛选四档：有总结（正向）/ 降级总结（兜底来源）/ 评估失败（evaluation 非 model）/ 缺总结（终态无产物） */
function matchesWrapFilter(r: Row, key: string): boolean {
  if (key === 'complete') return r.wrapupStatus === 'complete'
  if (key === 'degraded') return r.wrapupDegraded
  if (key === 'eval-failed') return r.wrapupEvalFallback
  if (key === 'missing') return isMissingWrapup(r)
  return true
}

const isFiltered = computed(() => pill.value !== 'all' || !!statusFilter.value || !!wrapFilter.value || !!modeFilter.value || !!dateFilter.value || !!keyword.value.trim() || onlyAdvisory.value)
function clearFilters() {
  const hadOnlyAdvisory = onlyAdvisory.value
  pill.value = 'all'
  statusFilter.value = ''
  wrapFilter.value = ''
  modeFilter.value = ''
  dateFilter.value = ''
  keyword.value = ''
  /* 「有建议」是服务端过滤参数：只改本地不生效，需强制重拉（绕过 TTL 缓存） */
  if (hadOnlyAdvisory) {
    onlyAdvisory.value = false
    refreshing.value = true
    void fetchRows(true).finally(() => { refreshing.value = false })
  }
}

/* 客户端分页（P2：替代「加载更多」——统一 mk-pagination 页码器）：
   数据全量在客户端（live 拉取），筛选后按页切片；
   筛选输入 / 排序变化时回第 1 页：20s 轮询整表替换 rows 也会让 filtered 重算，
   若监听 filtered 会把用户所在页打回第 1 页（P2）——故监听筛选输入与排序而非结果 */
const page = ref(1)
const pageSize = ref(15)

/* 筛选 / 页码 ↔ URL query（2026-10-13 运营走查 O2）：本页是「逐条排查异常会话」的主页面，
   而筛选此前只活在内存里——实测点「异常18」→ 进详情 → 返回（或刷新）都回到全部 167 条，
   逐条看要重筛一遍，也没法把「这批异常」的链接发给同事。与 用户与学习者 / 学习状态 /
   虚拟学习者 / 学习路径 同一组合式单点（learner-profile.ts useListQueryState）。
   焦点视图、状态/总结/课型/时间维度、有建议开关全部进 URL：
   缺省值不写（URL 短且人可读），空结果也不怕深链缺失。
   必须在下方「筛选变化回第 1 页」的 watch 之前调用：URL 落位要发生在监听建立之前，
   否则挂载时还原出来的筛选会被当成用户改筛选、把还原的页码打回 1（Users.vue 判例）。 */
useListQueryState(
  {
    pill,
    keyword,
    page,
    pageSize,
    allowedPills: ['all', 'active', 'attention', 'missing'],
    extra: [
      {
        key: 'adv',
        get: () => statusFilter.value,
        set: (v) => (statusFilter.value = v),
        allowed: [...statusOptions.map((o) => o.value), 'abnormal']
      },
      /* 旧深链兼容：2026-10-27 前「异常」是独立开关（abn=1），现并入状态下拉（adv=abnormal）。
         只读不写：落位时映射到同一个状态，随后由 adv 接管 URL 表达。 */
      { key: 'abn', get: () => '', set: (v) => { if (v === '1') statusFilter.value = 'abnormal' }, allowed: ['1'] },
      { key: 'mode', get: () => modeFilter.value, set: (v) => (modeFilter.value = v), allowed: ['tutor', 'review', 'extension'] },
      { key: 'date', get: () => dateFilter.value, set: (v) => (dateFilter.value = v) },
      { key: 'wrap', get: () => wrapFilter.value, set: (v) => (wrapFilter.value = v), allowed: ['complete', 'degraded', 'eval-failed', 'missing'] },
      { key: 'advisory', get: () => (onlyAdvisory.value ? '1' : ''), set: (v) => (onlyAdvisory.value = v === '1'), allowed: ['1'] },
      /* 数据范围进 URL（2026-12-12 点击走查）：默认 real 不写，刷新/返回后仍是同一批课堂。 */
      {
        key: 'scope',
        get: () => (scope.value === 'real' ? '' : scope.value),
        set: (v) => { scope.value = v === 'test' || v === 'all' ? v : 'real' },
        allowed: ['test', 'all']
      }
    ]
  }
)
watch(scope, () => { refreshNow() })

const paged = computed(() => {
  const start = (page.value - 1) * pageSize.value
  return filtered.value.slice(start, start + pageSize.value)
})
watch([pill, statusFilter, wrapFilter, modeFilter, dateFilter, keyword, tsSortKey, tsSortDir, onlyAdvisory], () => {
  page.value = 1
})

const advisoryCount = computed(() => rows.value.filter((r) => r.hasAdvisory).length)
/* P1：只有终态会话的总结缺失才算运营口径「缺总结」；非终态缺失是过程态（未生成） */
const missingWrapupCount = computed(() => rows.value.filter(isMissingWrapup).length)
const attentionCount = computed(() => rows.value.filter((r) => r.attention !== 'low').length)

/* 总结口径三档（P1）：complete=有总结；终态缺失=缺总结（运营关注，warn）；
   非终态缺失=未生成（总结尚未到生成时机，muted 不做告警）。
   页头基调与「缺总结」pill 同源：missingWrapupCount 只数终态缺失，避免只要有
   进行中会话页头就恒 warn、计数虚高。 */
const wrapupTier = (r: Row): 'complete' | 'missing' | 'pending' =>
  r.wrapupStatus === 'complete' ? 'complete' : isTerminal(r.status) ? 'missing' : 'pending'
/* 缺总结的悬停说明：降级总结并入同一档（与 KPI / 总结下拉同口径），区别只在 title。 */
const wrapupMissingTitle = (r: Row): string =>
  r.wrapupDegraded ? '降级总结：生成走了兜底来源，内容不完整' : '缺总结：会话结束后没有生成总结'
/** ⋯ 菜单里「查看课后总结」为何不可点：与总结格同一套三档口径 */
const wrapupMenuDisabledTitle = (r: Row): string =>
  wrapupTier(r) === 'missing' ? `${wrapupMissingTitle(r)}，没有可查看的课后总结` : '会话尚未结束，课后总结尚未生成'
/* 总结格悬停：总结首句 + 档位说明 + 建议处置。行内只放例外（缺总结 / 有建议），
   正常完课不再出声；「这节课学了什么」的入口退到悬停与 ⋯ 菜单（2026-12-08 A+ 降噪）。 */
const wrapupCellTitle = (r: Row): string => {
  const tier = wrapupTier(r)
  const base =
    tier === 'complete' ? '有总结' : tier === 'missing' ? wrapupMissingTitle(r) : '未生成：会话尚未结束，总结尚未到生成时机'
  const parts = [base]
  const lead = wrapupLead(r)
  if (lead) parts.push(lead)
  if (r.hasAdvisory) parts.push(advisoryOpsTitle(r.advisory))
  return parts.join(' · ')
}
/** 总结首句（只进悬停）：topicSummary 是写给学习者的 ≤2 句长文，抽第一句并夹到 60 字，
 *  避免悬停一屏。降级总结是固定兜底模板（「本次会话未正常结束…」），不当作内容预览。 */
function wrapupLead(r: Row): string {
  if (r.wrapupDegraded) return ''
  const text = String(r.wrapup?.topicSummary || '').replace(/\s+/g, ' ').trim()
  if (!text) return ''
  const first = text.split(/(?<=[。！？!?])/)[0] || text
  return first.length > 60 ? `${first.slice(0, 60)}…` : first
}
const isMissingWrapup = (r: Row) => wrapupTier(r) === 'missing'

/* 状态列从属说明（2026-10-27）：低参与 / 手动结束描述「这次课怎么结束的」，
   不是独立状态档；2026-10-27 起连行内文本也不占，只进状态格的 title。 */
const statusNote = (r: Row): string => {
  if (r.status !== 'completed') return ''
  const notes: string[] = []
  /* 2026-11-11（困惑测试 #30）：裸词「手动结束」没有主语与含义——ops 脚本收束悬挂会话也记这个原因，
     不必是人点的。把完整子句还给 title（该解释句在 2026-10-27 搬进 title 的提交里丢了，属回归）。 */
  if (r.endReason === 'manual-end') {
    notes.push('手动结束：非任务完成结算——学习者点「结束学习」或系统主动结束悬挂课都会记这个原因，任务未必做完')
  }
  if ((r.messageCount ?? 0) < 2) notes.push('低参与')
  return notes.join(' · ')
}

/* 状态格悬停：结果由徽章承担，进度定位与结束方式在这里补全，行内不再复述。 */
const statusTitle = (r: Row): string => [statusNote(r), progressTitle(r)].filter(Boolean).join(' · ')

/* 用户格悬停：邮箱 / 用户 ID 只留一处可查，不再每行铺一条副行（同 MkLearnerCell）。 */

/* P3（设计评审 4.3-9）：异常态（失败/收尾失败/超时）会话列副行是后端降级模板句
   「本次会话未正常结束，为你保留了基础学习记录。」——与状态徽章同事实且首屏多行同文。
   命中模板句时改显行内已有的增量信息（时长优先，缺时长用开始时间；两者皆缺撤副行不硬凑）。
   后端模板句不动，title 保留降级总结原文供排查。 */
const ABNORMAL_SUMMARY_MARK = '本次会话未正常结束'
/* 会话列副行：只报运营扫表要的两件事——学科 · 任务类型，异常态用时长/开始时间替代。
   课后总结（wrapup.summary.topicSummary）是写给学习者的长句（「本节课围绕…」「为你保留了
   基础总结」），截断到 300px 后既读不全又占行高，2026-10-23 运营视角走查后只留 title 全文。 */
const tsSubNote = (r: Row): { text: string; title?: string } | null => {
  const summary = String(r.wrapup?.topicSummary || '')
  if (!ABNORMAL_STATUSES.has(r.status) || !summary.includes(ABNORMAL_SUMMARY_MARK)) return null
  /* 2026-10-24：异常行副行不再复述「时长 N」——右侧已有独立时长列，同值同屏两遍；
     只有没有时长读数时才退回开始时间（那是时长列给不出的信息）。 */
  if (r.duration > 0) return null
  if (r.startAt) return { text: `开始于 ${r.startAt}`, title: '异常会话：此处显示开始时间' }
  return null
}

/** 会话列副行文案（#39 行高并档）：学科 · 任务类型 [+ 异常态替代]。
 *  2026-11-11（困惑测试 #30）：后缀「获取/拆解/…」与筛选条「课型（正课/复习课）」是两套分类，
 *  同屏撞名。副行前缀「任务」把它标成另一维度。 */
/** 会话列副行 title：任务类型原文 + 课后总结全文（副行不再承载学员向长句，全文退到悬停）；
 *  会话 id 也在这里（2026-11-01 外部评审 P2：原先哈希占着副行正文，退到悬停后仍可核对）。 */
function sessionSubTitle(r: Row): string | undefined {
  const summary = String(r.wrapup?.topicSummary || '')
  const parts = [taskTypeTitle(r.taskType), tsSubNote(r)?.title]
  if (summary && !tsSubNote(r)) parts.push(`课后总结：${summary}`)
  if (r.id) parts.push(`会话 ID：${String(r.id)}`)
  const kept = parts.filter(Boolean)
  return kept.length ? kept.join('；') : undefined
}

/* 异常堆积告警（原页头状态条 mk-status--bad 的同一判据，2026-10-04 状态条退役后迁往
   工具条右组「异常」chip）：失败 / 收尾失败 / 超时合计 ≥ TS_BAD_THRESHOLD → chip 转红，
   阈值在 chip title 披露（告警条件化纪律：着色必须带阈值）。
   原 warn / ok / muted 三档只服务状态条底色，随状态条一并退役——彼时 warn 的
   「终态缺总结 / 待关注」信号由缺总结 / 待关注 chips 的计数直接可见，不靠底色转译。 */
const TS_BAD_THRESHOLD = 10
const abnormalHeap = computed(() => abnormalSessionCount.value >= TS_BAD_THRESHOLD)

const route = useRoute()
const router = useRouter()
/* G5（2026-10-10）：深链未命中由常驻 alert 横幅改为一次性 toast——判例 GoalConversations
   ?goal= 未命中（toast.warning），两页行为归一；此前横幅无关闭出口，?session= 不清就永久挂着。
   missToasted 仅作去重：本 watch 同时监听 rows.length，翻页/轮询回填会重复进未命中分支，
   不能每次都弹；?session= 被清或命中后复位，下次深链未命中可再提示。 */
let missToasted = false
/* ?session= 语义（2026-10-01 对齐原型习惯：会话行 → 二级详情页，不再开抽屉）：
   深链直达座舱只读监控（session-real），随后清掉查询参数避免与座舱返回冲突 */
watch(
  // 同时监听行数：刷新场景下 immediate 触发时 rows 尚未返回，仅监听 query 会错过恢复时机
  [() => route.query.session, () => rows.value.length],
  ([sid]) => {
    const id = typeof sid === 'string' ? sid : ''
    if (!id) { missToasted = false; return }
    const r = rows.value.find((x) => x.id === id)
    if (r) {
      missToasted = false
      openSubPage('session-real', id)
      const q = { ...route.query }; delete q.session
      void router.replace({ query: q })
    } else if (rows.value.length > 0 && !missToasted) {
      missToasted = true
      // 明示而非静默忽略：可能超出最近 LIST_LIMIT 条或已被删除（文案对齐 GoalConversations）
      toast.warning(`未能定位该会话：可能不在最近 ${LIST_LIMIT} 条内，或已被删除`)
    }
  },
  { immediate: true }
)
/** 座舱跳转族收尾：清理 URL 深链（?session=）是唯一动作 */
function closeDetail() {
  const q = { ...route.query }; delete q.session; void router.replace({ query: q })
}

/** 真实教学会话与控制台数据契约不兼容（座舱仅服务虚拟会话）：轻量深链 = 学习者详情 / 只读座舱。
    链路（Trace 按 sessionId 归组）行内入口已下线（2026-10-19 用户拍板：工程排查面不进运营列表），
    故这里不再取 goTrace。 */
const { goConsole, goLearner } = useSessionDrill(closeDetail)
/** 行内 ⋯ 菜单（2026-11-09 走查图 3：操作列补齐「详情 ...」，与目标对话 / 学习路径同构） */
const { openMenu, toggleMenu, popStyle } = useRowMenu()

/** 行点击落点：缺总结的课堂直接落座舱总结页签（否则默认页签看不到该处理的东西） */
function openRow(r: Row) {
  if (!r.id) return
  if (isMissingWrapup(r)) {
    closeDetail()
    openSubPage('session-real', r.id, { stage: 'wrapup' })
    return
  }
  goConsole(r)
}

/** 操作列「详情」：与行点击进同一个只读座舱（openRow），按会话 id 定位行后落点一致。
   本页无次级动作，故不挂 ⋯ 菜单；按钮 stop 冒泡，避免与行点击的座舱跳转叠加。 */
function openSessionCockpit(id: string) {
  if (!id) return
  const r = rows.value.find((x) => x.id === id)
  if (r) openRow(r)
}

/** ⋯ 菜单「查看课后总结」：直接落座舱的总结页签（不重跑 openRow 的缺总结分支判断，
 *  否则「有总结」的课会被带进默认页签、需要再点一次）。 */
function goWrapupTab(r: Row) {
  if (!r.id || wrapupTier(r) !== 'complete') return
  closeDetail()
  openSubPage('session-real', r.id, { stage: 'wrapup' })
}

/* 状态映射统一走共享字典（对齐后端枚举：initializing/active/paused/timeout/superseded/failed/finalizing/finalization_failed/completed/discarded） */
/* 状态徽章已上收共享单源 statusText.sessionStatusBadgeCls（收尾批 C10，import 别名 statusBadge——语义逐值等价迁移） */
/* 建议徽章带优先级色（T3）：high=bad / medium=warn / 其余 info */
/* 任务类型字典已上收共享单源 statusText.ts（F2-2：路径详情同批枚举不再各自维护一份） */
/* 时长格式化。后端 duration 的单位是**分钟**（computeEffectiveDurationMinutes = ms/60000），不是秒——
   原先按秒解释，3 分钟的课在列表里显示成「3 秒」；1 分钟以内后端已封底为 1，只需「N 分钟 / N 小时 M 分」两档。 */
const fmtDuration = (minutes: number) => {
  if (minutes < 60) return `${minutes} 分钟`
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  return m ? `${h} 小时 ${m} 分` : `${h} 小时`
}
/** 时间列悬停：本地化绝对时刻 YYYY-MM-DD HH:mm（后端原始 ISO 为 UTC 带 Z，直出跨时区读不出真实时刻——审核 #38） */
function startAbsTitle(r: Row): string | undefined {
  if (!r.startTime) return r.startAt || undefined
  return absDateTime(r.startTime) || r.startAt || undefined
}
/** 时长 0 的两种成因（L-09）：无发言=未开始，有发言=后端未记录有效时长；可见文案与 title 都要区分 */
const durationEmptyText = (r: Row) => (r.messageCount ? '未记录' : '未开始')
const durationEmptyTitle = (r: Row) => (r.messageCount ? '时长未记录：学习者已有发言，但本次课堂没有记录到有效时长' : '未开始：学习者还没有发言，时长尚未产生')
/** 时长 / 消息 / 知识点共用的悬停读数：拆列后知识点在窄档不占列宽，读数仍可查 */
function interactTitle(r: Row): string | undefined {
  if (!r.duration) return durationEmptyTitle(r)
  const parts = [`时长 ${fmtDuration(r.duration)}`, `${fmtCount(r.messageCount)} 次学习者发言`]
  if (r.knowledgePointCount) parts.push(`${fmtCount(r.knowledgePointCount)} 个知识点`)
  return parts.join(' · ')
}
/** 进度工具提示（人话）：阶段 n/m · 第 x 个任务（共 y 个）。
 *  写成「第 x 个」而不是「任务 x/y」，是因为后端 taskIndex 是**位置**不是完成数——
 *  「任务 1/4」容易被读成「4 个里做完了 1 个」。 */
function progressTitle(r: Row): string {
  return sessionProgressTitle(r.progress, { withMilestone: true })
}

/* 宿主刷新联动（学习会话合并宿主「刷新」按钮 → refreshNow） */
defineExpose({ refreshNow })
</script>

<style scoped>/* 嵌入模式（宿主学习会话页 flex 列内）：占满剩余高度，表格区内滚（对齐 oc-embedded 先例） */
/* 首载占位（#44）：等比 MkKpi 卡一排（16px 内边距 + 三行内容 ≈ 114px）。
   2026-10-17 分布带退役，原 ts-skel-distband 占位随之下线 */
.ts-skel-kpi { height: 114px; border-radius: var(--wf-radius-xl); }
.ts-embedded { flex: 1; min-height: 0; overflow: hidden; }/* 总结预览行（P1-2）：副行语义走 .mk-cell-sub（截断/灰阶原语承担）；页私有只留 help 悬停。
   2026-10-14 用户质询「怎么会有 emoji」：原 ::before 给副行加了个记事本 emoji 前缀，且对所有带
   topicSummary 的行生效——包括异常会话那条降级替代文案（显示的是兜底读数「开始于 …」，加总结
   前缀更不符）。管理端不用 emoji（判例 AchIcon：2026-09-14 摘除后端成就图标那批，改色块 + 首字标）。
   去掉前缀，信息由文案本身与 title 承担。 */
.ts-summary { cursor: help; }
/* 标题 + 尝试次数角标同一行（2026-12-08）：mk-cell-main 是单列 grid，
   直接塞角标会掉到第三行；这里用 flex 让角标紧贴标题右侧，标题仍可省略号截断。 */
.ts-title-row { display: flex; align-items: center; gap: var(--wf-space-1); min-width: 0; }
.ts-title-row strong { min-width: 0; }
.ts-attempt { flex: none; }
/* 行首关注度色条已撤（2026-10-03 用户拍板：与「关注」列同源冗余、语义不可发现）；
   关注度由「关注」列（高/中/低 色字 + title）单源承载 *//* 关注度列：小色点 + 文字（从徽章降级，不占徽章位） */
.ts-att { font-size: var(--mk-admin-fs-body); font-weight: 600; color: var(--mk-faint); white-space: nowrap; }.ts-att--high { color: var(--mk-red); }.ts-att--medium { color: var(--mk-amber); }.ts-att--low { color: var(--mk-faint); }
/* 固定列宽（2026-10-22 用户「翻页不同页码时候，列宽怎么还在变呢」）：auto 布局下
   课堂/用户两列按当页最长内容分宽（课堂 135→340px、用户 169→256px），翻页整表跳动。
   fixed 档下按表头宽度定死，余量按各列宽度权重摊开；隐藏列（显隐集 / 窄档 unavailable）
   的宽度不参与分配。 */
/* 2026-10-24 视觉修复：状态（204）/课后总结（190）/开始时间（92）在多数行是短内容，
   富余宽度让给课堂主列；状态列仍够放下「已完成 + x/y」一行。 */
/* 固定列宽（2026-10-22 用户「翻页不同页码时候，列宽怎么还在变呢」）：fixed 档下按表头宽度定死，
   余量按各列宽度权重摊开；隐藏列（显隐集 / 窄档 unavailable）的宽度不参与分配。
   2026-11-09 宽屏失衡修复：课堂列改用百分比 + 上限封顶（28–32% 且 ≤460px），不再随宽屏无限吞掉
   余量把用户列顶到右侧留大片空白；其余列给固定像素宽度，整行信息分布更匀称。
   所有列宽度之和恒 ≤ 容器宽（百分比 + 固定像素），1280 起不出现横向滚动。 */
/* 学习者列（2026-12-05 走查修复）：150px 减去左右内衬 32 + 头像 28 + 间距 9，
   姓名只剩 81px（约 11 字）——虚拟学习者的 `vcheck_mv8xnjngn` 这类 18 字符账号名
   被截成 `vcheck_mv8…`，而它们恰恰是运营要区分的对象。放到 180px，姓名有 111px。
   1440 下课堂主列仍留 291px（≥ 260 min-width），不触发横向滚动。 */
.ts-c-user { width: 180px; }
.ts-c-status { width: 150px; }
.ts-c-track { width: 84px; }
.ts-c-dur { width: 96px; }
.ts-c-msg { width: 66px; }
.ts-c-kp { width: 62px; }
/* 课型去徽章后是纯文本（最长「复习课」3 字），宽度从 88 收到 72，让给时长列。 */
.ts-c-mode { width: 72px; }
/* 2026-12-08 降噪（A+）：列内只留例外——缺总结琥珀徽章 + 建议处置徽章。
   最宽组合「缺总结 + 已保持计划」约 140px，190px 单元格（内容区 158px）单行放得下，
   不会把这一格折成两层、破坏纵向扫描线。 */
.ts-c-out { width: 190px; }
.ts-c-att { width: 50px; }
/* 开始时间列（2026-12-05 走查修复二次）：relTime 超过 30 天退回绝对时间
   `2026-10-21 10:30`，13px 正文实测 110px，单元格左右内衬各 16px——内容区至少要
   142px。原宽 80 → 116 仍不够（1440 下实测单元格 116px、内容区 84px），分钟位继续
   被硬切。按实测给 148px 并禁止换行：宁可让「课堂」主列少 30px，也不让时间在字中间折断。 */
.ts-c-start { width: 148px; white-space: nowrap; }
/* 操作列宽与全站表（目标对话 / 学习路径）一致，走全局 .mk-c-act（140px + 右对齐），
   本页不再私写 xx-c-act 宽度（list-cell-dialect 契约）。 */
/* 课堂列：主标识列。百分比（28–32%）吸收大部分余量，min 兜底——
   2026-12-12 高分辨率走查：fixed 布局不认 max-width，2560 下列宽仍是 735px、而文字被 300/340 的上限切在半截；
   min() 百分比会被 fixed 表格当成 auto（实测首列吃掉 73%），列宽保持 30%，改为让首列文字跟列宽走（见下）。 */
.ts-c-topic { width: 30%; min-width: 260px; }
/* 课堂列吸收余量后可能远超 .mk-cell-main 的 300/360 上限，让文本跟着列宽走（否则右侧留空白）。
   选择器必须落到表体的 td：ts-c-topic 只挂在 th 上，写成 `.ts-c-topic .mk-cell-main strong`
   时从不命中单元格，主行仍按 --mk-cell-main-max 的 300px 截断，而这一列可宽到 ~520px——
   整屏标题因此都断在同一串前缀上。 */
/* 会话列主/副行跟着列宽走（2026-12-12）：原 300px 上限在 2560 下把
   「利润与现金流… · 任务 · 拆解」切在列中间；上限改 40em（≈40 字/行，随字号档放大），
   列宽不够时回落 100%。 */
.ts-row td:first-child .mk-cell-main strong, .ts-row td:first-child .mk-cell-sub { max-width: min(100%, 40em); }
/* 2026-12-21 R11：副行「学科 · 任务 X」拆成弹性的学科段 + 不收缩的任务标签，
   1280 下学科过长只省略学科，不再把「任务 建模」截成「任务 …」。 */
.ts-sub { display: flex; align-items: center; min-width: 0; }
.ts-sub__subject { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
 .ts-sub__sep, .ts-sub__task, .ts-sub__note { flex: none; white-space: nowrap; }
/* 2026-12-21 R11：<1440 仍须让「开始时间」默认可见。各固定列在窄档收紧一点，
   1280 实测：课堂 260 + 学习者 152 + 状态 106 + 时长 80 + 总结 140 + 开始 148 + 操作 140
   = 1026px = 容器内宽，不产生横向滚动。 */
@media (max-width: 1439px) {
  .ts-c-user { width: 152px; } .ts-c-status { width: 106px; } .ts-c-dur { width: 80px; } .ts-c-out { width: 140px; }
}
/* 固定列内不允许内容越界挤压邻列（徽章/按钮按内容裁切，悬停 title 仍在） */
.ts-table td { overflow: hidden; }
/* 2026-11-09 审计 #1（底部腰斩）：表格滚动区底部加渐隐遮罩与留白，最后一行不被分页栏切掉一半。
   保留内部滚动——mk-card--fill 锁卡片高度，改页面级滚动会溢出卡体（同 LearnerCenter .lc-tablewrap 判例）。 */
.ts-table-scroll {
  padding-bottom: 16px;
  -webkit-mask-image: linear-gradient(to bottom, var(--mk-ink) 0, var(--mk-ink) calc(100% - 12px), transparent 100%);
  mask-image: linear-gradient(to bottom, var(--mk-ink) 0, var(--mk-ink) calc(100% - 12px), transparent 100%);
}
/* 筛选弹层里的字段（标签在上、控件在下；外壳 .mk-adv* 是共享原语） */
/* 原型 .tbl td：nowrap（表格为 fixed，列宽由表头决定；
   长内容由 .ts-summary-preview / .mk-cell-main / .mk-cell-sub 的 max-width 截断兜底）。
   2026-10-05 CM6：收敛为全局修饰类 .mk-table--nowrap（表元素已挂该 class），本页不再私持拷贝 *//* 进度列：数字 x/y + 迷你条（mk-minibar 复用，会话域统一进度表达） */
/* 互动列（批B）：时长主值+副行。副行 messageCount/知识点 nowrap 撑到 109px 溢出 70px 单元格、
   压到「进度」列（走查 #37）：容器限宽到单元格内宽并裁切，副行由 mk-cell-sub 自带省略号截断 */
/* 完成归属列（#105 读侧接入）：徽章（真实 / 虚拟 / 未标记）+ 通道副行垂直两行（同 .ts-ia 判例）。
   .ts-track / .ts-ia / .ts-status 这些 display:grid|flex 的容器一律是 td 内层 div：
   直接挂在 td 上会让表格单元脱离表格布局，整行塌成竖排（2026-10-19 实测行高 271px、
   各格错位）。改列时只动 td 的 v-if，别把类挪回 td。 */
.ts-track { display: grid; gap: 2px; justify-items: start; }
.ts-ia { display: grid; gap: 2px; justify-items: start; max-width: 100%; min-width: 0; overflow: hidden; }.ts-ia > * { min-width: 0; max-width: 100%; }/* 时长格：容器别再裁主值（2026-10-21 用户「时长被截断」：td 81px / 内容盒 49px /「27 分钟」53px，
   被 overflow:hidden 切掉 4px）。.ts-ia 的 min-width:0 + overflow:hidden 本是给副行省略号用的，
   主值只有 4~6 个字，让回 max-content，auto 布局才会按字宽给这列留位 */
.ts-ia--dur { overflow: visible; }.ts-ia--dur > .ts-ia__dur { min-width: max-content; max-width: none; white-space: nowrap; }.ts-ia__dur { font-variant-numeric: tabular-nums; font-weight: 400; }/* 可点 KPI 的选中态（2026-10-27）：与同组 gc-/oc-/lc-/mr- 同一判例，蓝只给可交互与选中 */
.ts-kpi--on { border-color: var(--mk-blue); }
/* 分布带已退役（2026-10-17）：原页面级 .ts-distband 与类名一并下线，状态筛选在卡头下拉；
   页面级间距仍由 .mk-page 的 --mk-stack-gap 统一供 *//* 状态徽章：固定最小宽度，筛选不同状态时列宽不跳动（"已被替代"最长 4 字）。
   锚点用稳定类 .ts-status（2026-10-06 审核 #37）：原 td:nth-child(3) 在用户列被
   隐藏后失配（状态列变第 2 个 td），切换状态筛选时列宽照样跳动——正是本规则要防的。
   该类挂在 td 内层 div 上（display:flex 不能挂 td，见上方 .ts-track 注释）。
   68px = 4 字 × micro 档 + 徽章内边距，容得下最长档。
   2026-10-27 用户「还是太多数据了」：格内只留这一枚徽章，进度 / 结束方式全部进 title。 */
.ts-status { display: flex; flex-wrap: wrap; align-items: center; gap: var(--wf-space-1); max-width: 100%; }.ts-status .ts-status__main { min-width: 64px; justify-content: center; }/* 可点异常徽章已迁工具条右组「异常」chip（2026-10-04 分布卡退役后两度搬家，ts-badge-toggle 随撤） */
/* 课型去胶囊（2026-10-27）：分类值直接用正文文本，不为「正课」这类常态值着色；默认收起，列菜单可开。 */
.ts-mode { white-space: nowrap; }
/* 产物格：只渲染例外（缺总结 / 有建议），正常完课留空——避免一列都是低价值正向词。
   2026-12-08 A+：删掉常驻的「有总结」弱化文字与重复的「异常」弱化文字（状态列已表达）。 */
.ts-out { display: flex; flex-wrap: wrap; align-items: center; gap: var(--wf-space-1); }/* 加载失败错误条：形态回归共享 .mk-alert--row（红底/字号/按钮形态），页私有只留外边距 */
.ts-error { margin: 0 16px 10px; }
.ts-stale-note { margin: 0 16px 6px; color: var(--mk-muted); font-size: var(--mk-admin-fs-aux); }/* 状态分布卡已退役改 buckets 构成带（2026-10-04；原语 MkBuckets 已随无引用下线）。
   4K：抽屉加宽 + 字号跟随壳层放大（置于基础样式之后确保覆盖） */
@media (min-width: 2000px) {
}/* 3600+（zoom 1.3 档）：抽屉在 2800 基础上再放大一档 */
@media (min-width: 3600px) {
}

</style>
