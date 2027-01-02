<template>
  <div class="mk-page mk-page--fill">
    <!-- 页头：页名 + 时间窗 + 导出。答案暴露日志并入本页第二页签，不再单列侧栏场景。 -->
    <MkPageHead title="执行日志" :sub="activeView === 'logs' ? timeZoneNote : ''">
      <template #actions>
        <template v-if="activeView === 'logs'">
          <div class="logs-window">
            <MkPillSelect
              :model-value="timeRange"
              aria-label="时间范围"
              :options="timeRangeOptions"
              :active="timeRangeActive"
              @update:model-value="onTimeRangeChange($event)"
            />
            <div v-if="timeRange === 'custom'" class="logs-window__custom">
              <label class="logs-window__field">
                <span class="mk-cell-sub">开始时间</span>
                <input v-model="customStart" type="datetime-local" class="mk-filter__input" aria-label="开始时间" :aria-invalid="customRangeInvalid" @change="applyServerQuery()" />
              </label>
              <label class="logs-window__field" :class="{ 'mk-field--error': customRangeInvalid }">
                <span class="mk-cell-sub">结束时间</span>
                <input v-model="customEnd" type="datetime-local" class="mk-filter__input" aria-label="结束时间" :aria-invalid="customRangeInvalid" @change="applyServerQuery()" />
                <span v-if="customRangeInvalid" class="mk-field__err">开始时间需早于结束时间</span>
              </label>
            </div>
          </div>
          <button
            type="button"
            class="mk-btn mk-btn--sm"
            :disabled="!logs.length"
            title="导出当前页日志 JSON（保留当前筛选）"
            @click="exportJson"
          >导出</button>
        </template>
      </template>
    </MkPageHead>
    <div class="tabs exec-view-tabs" role="tablist" aria-label="执行日志视图切换" @keydown="onViewTabKeydown">
      <button
        v-for="(v, i) in EXEC_VIEWS"
        :key="v.id"
        :id="`el-view-${v.id}`"
        :ref="(el) => setViewTabRef(el, i)"
        type="button"
        role="tab"
        class="tab"
        :aria-selected="activeView === v.id"
        :aria-controls="`el-panel-${v.id}`"
        :tabindex="activeView === v.id ? 0 : -1"
        @click="switchView(v.id)"
      >{{ v.label }}</button>
    </div>
    <!-- 页级 KPI 带（2026-10-27）：列表页统一形态 section.mk-kpi-grid + MkKpi（原 MkStatStrip
         是详情页读数条，在本页不成带）；失败数仍由卡头「失败」pill 单源；
         不随 logs.length 隐藏，无行读「—」，避免下方页签与明细卡整体上跳。 -->
    <AdminKpiStrip v-show="activeView === 'logs'" label="执行读数">
      <!-- 2026-11-07 用户「同组三页指标卡数量不齐」：执行日志此前只有 3 张（成功率/P50/P99），
           漏掉了最基础的总量与失败数；补成 4 张，与审计日志 / 健康中心同构。
           失败数在卡头「失败（N）」下拉里也有，但那是筛选入口的计数（同屏两处同一读数是
           用户点名的「不齐」本身导致的重复，取舍：KPI 给当眼前一档的结论，筛选入口给筛选辅助）。 -->
      <!-- 可点口径（2026-11-11 二轮走查）：调用总数 = 「全部调用」的总出口，有筛选时可点清空；
           成功率 / P50 / P99 是只读读数（没有对应筛选），title 明说只读。 -->
      <MkKpi
        class="exec-kpi-total"
        label="调用总数"
        :value="callsTotalText"
        :value-note="callsTotalNote"
        :title="callsTotalTitle"
        :clickable="isFiltered"
        @click="clearFilter"
      />
      <MkKpi label="成功率" :value="successRateText" :tone="successKpiTone" :title="successRateTitle" />
      <MkKpi label="耗时 P50" :value="latencyP50" :value-note="latencyP50 === '—' ? '' : '同筛选 · 不限状态'" :title="latencyTitle" />
      <MkKpi label="耗时 P99" :value="latencyP99" :value-note="latencyP99 === '—' ? '' : '同筛选 · 不限状态'" :title="latencyTitle" />
    </AdminKpiStrip>

    <!-- 单卡容器：筛选头 + 日志主表同卡。Trace 不再是顶层浏览 Tab——同一链路的全部
         span 聚合在行详情抽屉的「调用时间线」里，点表格蓝色 Trace ID 直接落到那里。 -->
    <div v-show="activeView === 'logs'" class="mk-card mk-card--fill">
      <!-- ===== 日志流（唯一主视图） ===== -->
      <!-- 卡片常驻（对齐 Users.vue：常驻筛选头同卡，骨架/错误/空态/表格/分页都在卡片内）。
           旧实现把渲染条件挂在卡片外壳（v-else-if="filtered.length"），空列表时状态 pills / 搜索 /
           筛选 / 列设置 / 页码器整组消失，只剩一页没有任何筛选出口的死路空态 -->
      <div id="el-panel-logs" class="exec-tabpanel">
      <div class="mk-card__head">
        <!-- 左侧筛选组（对齐 Users：pills + 搜索框） -->
        <div class="mk-filter">
          <MkPillSelect
            v-model="agentFilter"
            label="节点"
            aria-label="按节点（Skill）筛选"
            :options="agentSelectOptions"
            :active="!!agentFilter"
          />
          <!-- 2026-10-27 用户「需要统一调整」：来源也归维度下拉——失败/超时/成功是状态维度，
               测试调用是来源维度；常驻 chip 组退场，计数进 option 文案（单一出处）。 -->
          <MkPillSelect
            v-model="statusFilter"
            label="状态"
            aria-label="按状态筛选"
            :options="statusSelectOptions"
            :active="!!statusFilter"
          />
          <MkPillSelect
            v-model="sourceSelect"
            label="来源"
            aria-label="按来源筛选"
            :options="sourceSelectOptions"
            :active="!!testFilter"
          />
          <!-- 筛选总出口（2026-11-11 二轮走查）：时间范围 + 状态 + 节点 + 来源 + 关键词
               组合后，任何一项非默认即出现；清空后同步 URL（filterSnapshot 写回）。 -->
          <button v-if="isFiltered" type="button" class="mk-link" @click="clearFilter">清空筛选</button>
        </div>
        <!-- 右侧：自动刷新 / 列 / 筛选（筛选=节点 / Trace ID / 会话 ID 三个精确定位项；
             触发钮与「列」同为文字动作，激活时带生效数角标） -->
        <div class="mk-card__head-right">
          <!-- 搜索槽位统一（2026-10-15 用户拍板全站列表页）：搜索移到右组首位。
               审核 #127：搜索框补 aria-label（MkFilterSearch inheritAttrs:false + v-bind="$attrs"，
               属性直达内层 input），与同工具栏 Trace ID / 会话输入的显式标签口径一致 -->
          <!-- 2026-11-07 用户「工具栏太杂乱」：原先是 搜索 + 自动刷新 + 列 + 按 ID 定位 + 健康中心
               五件套，最后那个蓝字链接与左侧导航重复。现在搜索框的 placeholder 里点明
               「也能搜 Trace / 会话 ID」，并在搜索框下方给一个「精确命中」的补充输入口——
               按 ID 定位不再是独立浮层：
               搜索框本身已按 keyword 搜 input/output/error；trace/session 是精确匹配参数，
               二者语义不同，所以保留一个可展开的「精确 ID」入口，但收进搜索框的附属行。 -->
          <div class="exec-search">
            <MkFilterSearch
              v-model="keyword"
              placeholder="搜索内容 / Trace / 会话 ID"
              aria-label="搜索内容、错误、Trace 或会话 ID（回车查询）"
              @keydown.enter="onSearchEnter"
            />
            <button
              type="button"
              class="mk-link exec-search__adv"
              :class="{ 'mk-link--active': advOpen }"
              :aria-expanded="advOpen"
              aria-label="按 Trace ID 或会话 ID 精确定位"
              @click="advOpen = !advOpen"
            >
              <Filter :size="13" :stroke-width="1.75" />精确 ID<span v-if="advancedFilterCount" class="mk-pill__count">{{ advancedFilterCount }}</span>
            </button>
            <div v-if="advOpen" class="mk-adv__mask" @click="advOpen = false"></div>
            <div v-show="advOpen" class="mk-adv__pop exec-search__pop" @click.stop>
              <label class="mk-adv__field">
                <span class="mk-cell-sub">{{ TRACE_FIELD_LABEL }}</span>
                <input v-model="traceId" class="mk-filter__input" :aria-label="TRACE_FIELD_LABEL" placeholder="粘贴后回车定位" @keydown.enter="applyServerQuery()" />
              </label>
              <label class="mk-adv__field">
                <span class="mk-cell-sub">会话 ID</span>
                <input v-model="sessionId" class="mk-filter__input" aria-label="按会话 ID 筛选" placeholder="粘贴后回车筛选" @keydown.enter="applyServerQuery()" />
              </label>
            </div>
          </div>
          <label class="log-auto"><input type="checkbox" v-model="autoRefresh" /> 自动刷新</label>
          <MkCols :col-defs="colDefs" :storage-key="COLS_KEY" :default-hidden="DEFAULT_HIDDEN" v-model:hidden="hiddenCols" />
          <span class="mk-card__meta" v-if="errorCategory">类别「{{ errorCategory }}」<button type="button" class="mk-link" @click="errorCategory = ''; applyServerQuery()">×</button></span>
          <span v-if="listRefreshing" class="mk-card__meta exec-updating" role="status" aria-live="polite">更新中…</span>
        </div>
      </div>
      <!-- 三态均在卡片内（对齐 Users.vue）：首载骨架 / 加载失败 / 表格；筛选头常驻不随数据空否消失。
           骨架撑满卡片剩余高度（行高均分），分页位同时占位，避免卡底一大片空白 -->
      <!-- OPS-01：<=900px 横滑提示 + 操作列吸右（MobileTableHint；桌面不占位） -->
      <MobileTableHint v-if="logs.length" />
      <div v-if="skeletonVisible" class="exec-skel">
        <AdminSkeletonTable class="exec-skel__table" :cols="visibleColCount" :rows="6" flat />
        <div class="exec-skel__foot" aria-hidden="true"></div>
      </div>
      <MkEmptyState
        v-else-if="liveLogsError && !logs.length"
        min
        tone="error"
        title="日志加载失败"
        :description="liveLogsError"
        action-text="重试"
        @action="retryLiveLogs"
      />
      <div v-else-if="logs.length" class="mk-table-scroll" :aria-busy="listRefreshing">
        <!-- 固定列宽（2026-10-22 与教学组三表同判例）：Skill / Trace / 消息三列在 auto 布局下
             按当页最长内容分宽（消息列 348→437px），翻页整表跳动；改 fixed + 逐列表头宽度，
             余量按权重摊开。长内容列仍由 max-width 截断兜底；列全开时容器横向滚动，见 .mk-table-scroll -->
        <table class="mk-table mk-table--click mk-table--fixed mk-table--nowrap exec-table">
          <thead>
            <tr>
              <!-- 列序 = 原型 renderObserve 日志表：时间 | 状态 | Skill | Trace | 消息 | 耗时
                   （2026-10-02 用户拍板「表格的列按新UI调整」）；类型/模型/输入输出为
                   真实数据扩展列，收进列设置。
                   表头写「状态」不写「级别」（2026-11-02 评审）：格内是成功/超时/失败，
                   与卡头「状态」筛选、审计页「结果」同一批状态词；「级别」会被读成
                   日志等级（信息/警告/错误）。内部 key 仍叫 status，不动存储键。 -->
              <th
                v-if="!hiddenCols.has('time')"
                scope="col"
                class="mk-th--sortable ex-c-time"
                :aria-sort="logSortState('calledAt')"
                @click="toggleLogSort('calledAt')"
              ><button type="button" class="mk-th__btn" @click.stop="toggleLogSort('calledAt')">时间<span class="mk-th__caret" aria-hidden="true"></span></button></th>
              <th v-if="!hiddenCols.has('status')" scope="col" class="ex-c-level">状态</th>
              <th v-if="!hiddenCols.has('kind')" scope="col" class="ex-c-kind" :title="KIND_COL_TITLE">类型</th>
              <th v-if="!hiddenCols.has('agent')" scope="col" class="ex-c-agent">Skill</th>
              <th v-if="!hiddenCols.has('trace')" scope="col" class="ex-c-trace">Trace</th>
              <th v-if="!hiddenCols.has('msg')" scope="col" class="ex-c-msg">消息</th>
              <th v-if="!hiddenCols.has('model')" scope="col" class="ex-c-model">模型</th>
              <th v-if="!hiddenCols.has('tokens')" scope="col" class="ex-c-tokens">输入 / 输出</th>
              <th
                v-if="!hiddenCols.has('dur')"
                scope="col"
                class="right mk-th--sortable ex-c-dur"
                :aria-sort="logSortState('durationMs')"
                @click="toggleLogSort('durationMs')"
              ><button type="button" class="mk-th__btn" :title="durTierTitle" @click.stop="toggleLogSort('durationMs')">耗时<span class="mk-th__caret" aria-hidden="true"></span></button></th>
              <!-- 2026-11-09 审计（图 4）：本页此前没有任何详情入口——行点击能展开，但没有任何
                   可见提示（没有箭头、没有操作列）。按控制台列表页判例补最右「操作」列，
                   主操作「详情」与行点击同一落点（openLog），行点击保持不变。 -->
              <th scope="col" class="mk-th--right mk-c-act">操作</th>
            </tr>
          </thead>
          <tbody>
            <template v-for="log in shown" :key="log.id">
              <!-- 行可键盘选中：Enter/Space 打开右侧详情，↑/↓ 在同一页内切条。
                   审核 #107 去掉 role=button（保留 tr 行语义/列头关联），补 Space 处理
                   （非 button 元素 Space 默认滚页）。 -->
              <tr
                class="exec-row"
                :class="[`exec-row--${log.status}`, { 'exec-row--test': isTestLog(log), 'exec-row--open': openId === log.id }]"
                tabindex="0"
                :data-log-id="log.id"
                :aria-expanded="openId === log.id"
                aria-controls="exec-detail-drawer"
                @click="openRow($event, log.id)"
                @keydown="onRowKeydown($event, log)"
              >
                <td v-if="!hiddenCols.has('time')"><span class="mono exec-time" :title="fmtFull(log.ts)">{{ fmtTime(log.ts) }}</span></td>
                <td v-if="!hiddenCols.has('status')"><span class="exec-status" :class="`exec-status--${log.status}`">{{ statusText[log.status] }}</span></td>
                <td v-if="!hiddenCols.has('kind')">
                  <span class="exec-kind-group">
                    <span class="mk-badge" :class="`mk-badge--${kindTone(log)}`">{{ kindText(log) }}</span>
                    <span v-if="isTestLog(log)" class="exec-test-tag">测试</span>
                  </span>
                </td>
                <!-- Skill 格显完整名。OPS-06（2027-01-01）：已注册 Skill 是进 Skill 详情页的下钻，
                     静止态须有链接线索（蓝字+虚线下划线+↗）；可访问名「打开 Skill 详情：」与操作列「日志详情」区分。 -->
                <td v-if="!hiddenCols.has('agent')"><span
                  class="mono exec-stage"
                  :class="{ 'exec-stage--link': isRegisteredSkill(log.agent) }"
                  :title="isRegisteredSkill(log.agent) ? `打开 Skill 详情：${log.agent}（进入 Skill 详情页）` : `${log.agent}（流程节点，没有独立 Skill 详情）`"
                  :role="isRegisteredSkill(log.agent) ? 'button' : undefined"
                  :tabindex="isRegisteredSkill(log.agent) ? 0 : undefined"
                  :aria-label="isRegisteredSkill(log.agent) ? `打开 Skill 详情：${log.agent}` : undefined"
                  @click.stop="isRegisteredSkill(log.agent) ? openSkillDrawer(log.agent) : undefined"
                  @keydown.enter.stop.prevent="isRegisteredSkill(log.agent) ? openSkillDrawer(log.agent) : undefined"
                  @keydown.space.stop.prevent="isRegisteredSkill(log.agent) ? openSkillDrawer(log.agent) : undefined"
                >{{ log.agent }}</span></td>
                <td v-if="!hiddenCols.has('trace')">
                  <span class="exec-tracecell">
                    <span class="mono exec-trace" :title="log.traceId" role="button" tabindex="0" :aria-label="`打开链路 ${shortTrace(log.traceId)} 的调用时间线`" @click.stop="openTraceFor(log)" @keydown.enter.stop.prevent="openTraceFor(log)" @keydown.space.stop.prevent="openTraceFor(log)">{{ shortTrace(log.traceId) }}</span>
                    <button
                      type="button"
                      class="exec-copy-btn"
                      :title="`复制 Trace ID：${log.traceId}`"
                      :aria-label="`复制 Trace ID ${log.traceId}`"
                      @click.stop="copyTrace(log.traceId)"
                    >
                      <Copy :size="14" :stroke-width="1.75" />
                    </button>
                  </span>
                </td>
                <td v-if="!hiddenCols.has('msg')">
                  <div class="exec-cell" :class="{ 'exec-cell--bare': msgBare(log) }">
                    <!-- 主行：错误行显示错误摘要（红）；成功行显示调用内容预览。
                         2026-11-07 用户「成功行第一行是个孤零零的 —，把每行撑高一倍」：
                         成功且无内容摘要时整行不渲染，会话/错误码等副行直接当主行——
                         单行高度让红色失败行更醒目（原「执行完成」已按同一判据撤除）。 -->
                    <div v-if="!msgBare(log)" class="exec-cell__line">
                      <strong v-if="log.status === 'err'" class="exec-title exec-title--err" :title="log.title || log.detail">{{ log.title || log.detail }}</strong>
                      <strong v-else-if="contentPreview(log)" class="exec-title exec-title--preview" :title="contentPreview(log)">{{ contentPreview(log) }}</strong>
                      <strong v-else class="exec-title exec-title--ok" title="这次调用没有记录内容摘要">—</strong>
                    </div>
                    <div class="exec-cell__line exec-cell__sub">
                      <span v-if="msgBare(log) && !hasCellSub(log)" class="mk-na">—</span>
                      <span v-if="log.errorCode" class="tline__errcode mono" :title="log.errorCode">{{ errorCodeLabel(log.errorCode) ?? `[${log.errorCategory || 'err'}] ${log.errorCode}` }}</span>
                      <span v-if="log.statusCode && log.statusCode >= 400" class="tline__http mono">HTTP {{ log.statusCode }}</span>
                      <span v-if="log.recoveredByRetry" class="tline__recovered">重试 {{ (log.attempts || 1) - 1 }} 次后成功</span>
                      <span v-if="promptOf(log)?.drift" class="tline__drift">{{ TERMS.driftRuntime }}</span>
                      <span v-if="log.sessionId" class="tline__session mono" :class="{ 'tline__session--lead': msgBare(log) }" role="button" tabindex="0" :aria-label="`按会话 ${log.sessionId} 筛选`" @click.stop="filterBySession(log.sessionId)" @keydown.enter.stop.prevent="filterBySession(log.sessionId)" @keydown.space.stop.prevent="filterBySession(log.sessionId)">会话 {{ shortTrace(log.sessionId) }}</span>
                    </div>
                  </div>
                </td>
                <td v-if="!hiddenCols.has('model')">
                  <span v-if="log.model" class="mono exec-model__name" :title="log.model">{{ log.model }}</span>
                  <span v-else class="mk-na">—</span>
                </td>
                <td v-if="!hiddenCols.has('tokens')">
                  <div class="exec-tok" :title="tokensTitle(log)">
                    <b v-if="tokensSum(log) != null" class="exec-tok__num">{{ tokensSum(log)!.toLocaleString() }}</b>
                    <span v-else class="mk-na">未统计</span>
                    <span class="mk-cell-sub">{{ tokensSplitText(log) }}</span>
                  </div>
                </td>
                <td v-if="!hiddenCols.has('dur')" class="right"><span class="mk-latency exec-dur" :class="latencyTone(log.durationMs)" :title="`${fmtMs(log.durationMs)}（P90 ${latencyP90} · P99 ${latencyP99}）`">{{ fmtMs(log.durationMs) }}</span></td>
                <!-- 操作列：主操作「日志详情」= 行点击同一落点（打开右侧详情抽屉；OPS-06 正名，区别于 Skill 下钻）。
                     aria-expanded 让读屏知道这枚按钮控制的是哪一条日志详情；stop 冒泡避免与行点击叠加。 -->
                <td class="right">
                  <div class="mk-actions">
                    <button
                      type="button"
                      class="mk-link"
                      :aria-expanded="openId === log.id"
                      :aria-label="`查看日志详情（${fmtTime(log.ts)}）`"
                      @click.stop="openLog(log.id)"
                    >日志详情</button>
                  </div>
                </td>
              </tr>
            </template>
          </tbody>
        </table>
      </div>

      <!-- 空态（卡片内，对齐 Users.vue）：区分「筛选无结果 / 直达未命中 / 真的没日志」，
           自带 description 与逃生动作，最低高度撑满卡片剩余空间而不是一行标题 -->
      <MkEmptyState
        v-else
        min
        :title="emptyTitle"
        :description="emptyDesc"
        :action-text="emptyActionText"
        @action="emptyAction"
      />
      <!-- 口径说明（2026-11-28 走查）2026-11-29 降噪：合并口径收进页码器 title，
           正文不再常驻一段「行数为什么少于总数」。 -->
      <Pagination
        v-if="logs.length"
        v-model:page="currentPage"
        v-model:pageSize="currentPageSize"
        :total="liveLogsTotal"
        :loading="liveLogsLoading"
        unit="条记录"
        :title="`同一调用链的网关与 Skill 记录合并为一行，可见行数会少于「共 ${liveLogsTotal.toLocaleString()} 条记录」。被并入的记录 ${liveLogsRowsMerged.toLocaleString()} 条`"
      />
      </div>
    </div>

    <!-- 答案暴露日志：原独立页并入本页第二页签 -->
    <AnswerExposureLogs v-if="activeView === 'exposure'" />

    <!-- 右侧详情抽屉：无遮罩，左侧列表位置与滚动都不动；↑/↓ 切条时右侧直接换内容。
         点行默认「输入与输出」，点表格蓝色 Trace ID 默认「调用时间线」并聚合整条链路。 -->
    <ExecLogDetailDrawer
      v-if="selectedLog && activeView === 'logs'"
      ref="detailDrawerRef"
      :log="selectedLog"
      :detail="detailCache[selectedLog.id] ?? null"
      :prompt="promptOf(selectedLog) ?? null"
      :loading="detailLoading === selectedLog.id"
      :failed="!!detailFailed[selectedLog.id]"
      :initial-tab="detailTab"
      :open-seq="detailOpenSeq"
      @close="closeDetail"
      @retry="retryDetail(selectedLog.id)"
      @open-trace="openTraceFor(selectedLog)"
      @filter-session="filterBySession"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch, type ComponentPublicInstance } from 'vue'
import { Copy, Filter } from 'lucide-vue-next'
import { useEscape } from './useEscape'
import { useRoute, useRouter } from 'vue-router'
import { toast } from '@/utils/toast'
import { intent, openSkillDrawer, clearInvestigation, dataSource, liveSkillStatsMap } from './store'
import { fetchLogDetail, reloadLiveSpans, liveRefreshSeq, liveLoading, liveLogsLoading, liveLogsError, liveLogsTotal, liveLogsPage, liveLogsPageSize, liveLogStats, livePromptIndex, liveLogsFiltered, liveLogsRowsMerged, loadPromptIndex, type LogDetail, type PromptMetaRow, type SpanQuery } from './live'
import { useSafePolling } from '@/composables/useSafePolling'
import AdminSkeletonTable from './SkeletonTable.vue'
import MkCols from '@/components/mk/MkCols.vue'
import MkEmptyState from '@/components/mk/MkEmptyState.vue'
import Pagination from './Pagination.vue'
import MkFilterSearch from '@/components/mk/MkFilterSearch.vue'
import MkPillSelect from '@/components/mk/MkPillSelect.vue'
import MkKpi from '@/components/mk/MkKpi.vue'
import MkPageHead from '@/components/mk/MkPageHead.vue'
import AdminKpiStrip from '@/components/admin/AdminKpiStrip.vue'
import MobileTableHint from './MobileTableHint.vue'
import ExecLogDetailDrawer from './ExecLogDetailDrawer.vue'
import AnswerExposureLogs from './AnswerExposureLogs.vue'
type ExecDrawerTab = 'io' | 'prompt' | 'timeline'
/* 文案单源（R6 复读单源化）：筛选项可见标签与其 aria-label 共用一份 */
const TRACE_FIELD_LABEL = '链路 ID'
/* shortTrace 单源自 terms.ts（2026-10-06 审核 #121）：表格 Trace 列与抽屉链路瀑布同规则，
   同一 traceId/sessionId 跨视图形态一致 */
import { TERMS, errorCodeLabel, shortTrace } from './terms'
import { useTableSort } from './useTableSort'
import { rateToneOf, RATE_THRESHOLD_NOTE, type RateTone } from './rate-utils'
import { appTimeZoneNote, formatAppDateTime } from './appClock'

const route = useRoute()
const router = useRouter()
/* 时间列与后端同源：应用时区（响应头 x-server-timezone），页头标注避免 PST 浏览器读成 8 小时前/后 */
const timeZoneNote = appTimeZoneNote()
type ExecView = 'logs' | 'exposure'
const EXEC_VIEWS: ReadonlyArray<{ id: ExecView; label: string }> = [
  { id: 'logs', label: '调用日志' },
  { id: 'exposure', label: '答案暴露日志' },
]
/** 答案暴露日志不再单列场景：执行日志页第二页签（?tab=answer-exposure）。
    其余遗留 ?tab=trace 只剥掉键；?tab=cost 仍转投成本分析。 */
const activeView = computed<ExecView>(() => (route.query.tab === 'answer-exposure' ? 'exposure' : 'logs'))
function switchView(id: ExecView) {
  if (activeView.value === id) return
  const q = { ...route.query }
  if (id === 'exposure') {
    q.tab = 'answer-exposure'
  } else {
    delete q.tab
    // 切回调用日志时清掉答案暴露日志的筛选键，避免地址栏残留无效参数
    for (const k of ['userId', 'pathId', 'sessionId', 'limit']) delete q[k]
  }
  void router.replace({ query: q })
}
const viewTabEls = ref<(HTMLButtonElement | null)[]>([])
function setViewTabRef(el: unknown, i: number) {
  viewTabEls.value[i] = (el as HTMLButtonElement) || null
}
function onViewTabKeydown(e: KeyboardEvent) {
  const keys = ['ArrowRight', 'ArrowLeft', 'Home', 'End']
  if (!keys.includes(e.key)) return
  const n = EXEC_VIEWS.length
  const from = Math.max(0, EXEC_VIEWS.findIndex((v) => v.id === activeView.value))
  let next = from
  if (e.key === 'ArrowRight') next = (from + 1) % n
  else if (e.key === 'ArrowLeft') next = (from - 1 + n) % n
  else if (e.key === 'Home') next = 0
  else next = n - 1
  e.preventDefault()
  switchView(EXEC_VIEWS[next].id)
  void nextTick(() => viewTabEls.value[next]?.focus())
}
watch(
  () => route.query.tab,
  (t) => {
    if (t === 'cost') {
      const q = { ...route.query }
      delete q.tab
      void router.replace({ path: '/admin/token-cost', query: q })
      return
    }
    if (typeof t === 'string' && t && t !== 'answer-exposure') {
      const q = { ...route.query }
      delete q.tab
      void router.replace({ query: q })
    }
  },
  { immediate: true }
)

const openId = ref('')
/** 详情抽屉打开时的默认页签：点行 = 输入输出，点 Trace ID = 调用时间线 */
const detailTab = ref<ExecDrawerTab>('io')
/** 每次打开/切换详情自增：同一行重复点 Trace 也能重新落到时间线 */
const detailOpenSeq = ref(0)
const statusFilter = ref('')
const agentFilter = ref('')
/* 时间档：快捷枚举（today/yesterday/week/month/all）+ 小时级自定义窗（15m/1h，排障最常用
   的「最近一刻钟/一小时」档）+ 自定义时间段（custom，始末任选，2026-10-16 用户走查新增）。
   后两类都不传 timeRange（后端枚举校验会 400），换算成 startTime/endTime（ISO）下发——
   后端精确时间优先且 statsWhere 与行查询同窗口，口径一致。 */
type ExecTimeRange = 'today' | 'yesterday' | 'week' | 'month' | 'all' | '15m' | '1h' | 'custom'
/* 默认近 7 天：侧栏「执行日志」角标统计的是近 7 天失败数，默认窗口必须同口径 */
const timeRange = ref<ExecTimeRange>('week')
const timeRangeOptions: Array<{ value: ExecTimeRange; label: string }> = [
  { value: '15m', label: '近 15 分钟' },
  { value: '1h', label: '近 1 小时' },
  { value: 'today', label: '今天' },
  { value: 'yesterday', label: '昨天' },
  { value: 'week', label: '近 7 天' },
  { value: 'month', label: '近 30 天' },
  { value: 'all', label: '全部' },
  { value: 'custom', label: '自定义时间段' },
]
/* 自定义时间段的本地输入值（datetime-local，无时区；下发前转 ISO，避免时区漂移）。
   两端都可留空 = 只设一端（只看某时点之前 / 之后），与后端 startTime/endTime 各自可选一致。 */
const customStart = ref('')
const customEnd = ref('')
/** ISO → datetime-local 输入值（本地时区），与 Announcements.toLocalInput 同口径 */
function toLocalInput(iso: string): string {
  const d = new Date(iso)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}
/** datetime-local（无时区本地值）→ ISO；空/非法返回 ''（不下发该端） */
function localInputToIso(v: string): string {
  if (!v) return ''
  const d = new Date(v)
  return Number.isNaN(d.getTime()) ? '' : d.toISOString()
}
/** 开始晚于结束 = 矛盾区间：行内报错并拦住查询，不把空结果伪装成「该时段无日志」 */
const customRangeInvalid = computed(() => {
  if (timeRange.value !== 'custom') return false
  const s = localInputToIso(customStart.value)
  const e = localInputToIso(customEnd.value)
  return !!s && !!e && new Date(s).getTime() > new Date(e).getTime()
})
/** 快捷档 → 始末本地输入值（切入自定义时回填，省得从空白手填；'all' 留空=不限两端）。
    本地日界用 getFullYear/Month/Date 构造，不用 toISOString 切片（UTC 切日会错一天）。 */
function presetToRange(r: ExecTimeRange): { start: string; end: string } {
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  const dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate())
  switch (r) {
    case '15m': return { start: toLocalInput(new Date(now.getTime() - 15 * 60_000).toISOString()), end: '' }
    case '1h': return { start: toLocalInput(new Date(now.getTime() - 3_600_000).toISOString()), end: '' }
    case 'yesterday': {
      const y = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
      const s = dayStart(y)
      const e = new Date(y.getFullYear(), y.getMonth(), y.getDate(), 23, 59)
      return { start: `${s.getFullYear()}-${pad(s.getMonth() + 1)}-${pad(s.getDate())}T00:00`, end: `${e.getFullYear()}-${pad(e.getMonth() + 1)}-${pad(e.getDate())}T23:59` }
    }
    case 'week': return { start: toLocalInput(new Date(dayStart(now).getTime() - 6 * 86_400_000).toISOString()), end: '' }
    case 'month': return { start: toLocalInput(new Date(dayStart(now).getTime() - 30 * 86_400_000).toISOString()), end: '' }
    case 'all': return { start: '', end: '' }
    case 'custom': return { start: '', end: '' }
    default: return { start: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T00:00`, end: '' } // today
  }
}
/** 上一次非自定义档（切入自定义时按它回填始末） */
let lastPresetRange: ExecTimeRange = 'week'
/** 切档：入自定义先按上一档回填，随后下发；区间矛盾（开始晚于结束）时不下发，行内已报错。
    始末输入就地展开在时间胶囊下方，不再打开「按 ID 定位」弹层。 */
function onTimeRangeChange(value: string) {
  timeRange.value = value as ExecTimeRange
  if (timeRange.value === 'custom') {
    if (!customStart.value && !customEnd.value) {
      const { start, end } = presetToRange(lastPresetRange)
      customStart.value = start
      customEnd.value = end
    }
  } else {
    lastPresetRange = timeRange.value
  }
  if (!customRangeInvalid.value) void applyServerQuery()
}
const CUSTOM_WINDOW_MS: Partial<Record<ExecTimeRange, number>> = { '15m': 15 * 60_000, '1h': 3_600_000 }
const isCustomWindow = (r: ExecTimeRange): r is '15m' | '1h' => r in CUSTOM_WINDOW_MS
/** 自定义窗起点取整到分钟：同档内查询签名稳定（不因 Date.now 漂移绕过 applyServerQuery 去重） */
function customWindowStart(r: '15m' | '1h'): string {
  const ms = CUSTOM_WINDOW_MS[r] ?? 3_600_000
  return new Date(Math.floor((Date.now() - ms) / 60_000) * 60_000).toISOString()
}
const keyword = ref('')
const traceId = ref('')
const sessionId = ref('')
const errorCategory = ref('')
/** 测试日志筛选（服务端参数）：'' = 默认（后端已排除测试）/ only = 仅看测试 */
const testFilter = ref<'only' | ''>('')
const autoRefresh = ref(false)
const advOpen = ref(false)
/* 弹层 Esc 关闭走共享 useEscape（与教学会话同一外壳 .mk-adv*） */
useEscape(() => advOpen.value, () => { advOpen.value = false })
/* 详情抽屉同样走 Esc；列表行的 ↑/↓ 与抽屉共存，不抢焦点 */
useEscape(() => !!openId.value, closeDetail)

/** 选中一条日志：右侧抽屉切换内容，左侧列表不滚动/不重排；Prompt 契约按需懒加载。
 *  tab 默认输入输出；从表格蓝色 Trace ID 进入时直接落调用时间线。 */
function openLog(id: string, tab: ExecDrawerTab = 'io') {
  detailTab.value = tab
  detailOpenSeq.value += 1
  openId.value = id
  if (!Object.keys(livePromptIndex.value).length) {
    void loadPromptIndex()
  }
}
/** 表格 Trace ID → 抽屉时间线并聚合该 Trace 下全部 span */
function openTraceFor(log: { id: string }) {
  openLog(log.id, 'timeline')
}
/** 消息列会话链接：按会话精确筛选列表（不再有独立 Trace 浏览页签） */
function filterBySession(id: string) {
  sessionId.value = id
  void applyServerQuery()
}
function closeDetail() {
  openId.value = ''
}
/* 切到答案暴露日志时收起调用详情抽屉，避免返回时残留旧选中 */
watch(activeView, (view) => {
  if (view === 'exposure') closeDetail()
})

/**
 * 抽屉焦点管理（2026-12-01 P2）：
 * - 打开时记录触发元素并聚焦 `.admin-drawer__panel`（容器 tabindex=-1）；
 * - 关闭（含 Esc）后焦点回到触发元素；
 * - 不做焦点陷阱：抽屉是无遮罩侧栏，列表行的 ↑/↓ 切条仍可共存。
 */
const detailDrawerRef = ref<ComponentPublicInstance | null>(null)
let detailTriggerEl: HTMLElement | null = null
watch(openId, async (id, previousId) => {
  if (id) {
    // 抽屉开着时点另一行「详情」也要把回焦目标换成新触发元素（不是首次打开时的旧按钮）；
    // 若焦点已经在抽屉内，保留原触发元素，避免关闭后回焦到即将卸载的节点。
    const active = document.activeElement
    const drawerRoot = detailDrawerRef.value?.$el
    if (active instanceof HTMLElement && !(drawerRoot instanceof HTMLElement && drawerRoot.contains(active))) {
      detailTriggerEl = active
    }
    if (previousId) return
    await nextTick()
    const root = detailDrawerRef.value?.$el
    const panel = root instanceof HTMLElement
      ? root.querySelector<HTMLElement>('.admin-drawer__panel')
      : null
    panel?.focus({ preventScroll: true })
    return
  }
  const target = detailTriggerEl
  detailTriggerEl = null
  if (target && document.contains(target)) target.focus({ preventScroll: true })
})
/** 行点击同时把焦点留在行上，随后 ↑/↓ 才能连续切条 */
function openRow(e: MouseEvent, id: string) {
  openLog(id)
  if (e.currentTarget instanceof HTMLElement) e.currentTarget.focus()
}
/**
 * 行内键盘：Enter/Space 打开详情，↑/↓ 在当前页切条。
 * 只处理行自身（e.target === e.currentTarget）；行内 Skill/Trace 链接的按键照常走自己的落点。
 */
function onRowKeydown(e: KeyboardEvent, log: { id: string }) {
  if (e.target !== e.currentTarget) return
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault()
    openLog(log.id)
    return
  }
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
  e.preventDefault()
  const list = shown.value
  const index = list.findIndex((l) => l.id === log.id)
  const next = list[index + (e.key === 'ArrowDown' ? 1 : -1)]
  if (!next) return
  openLog(next.id)
  void nextTick(() => {
    const rows = document.querySelectorAll<HTMLElement>('tr.exec-row[data-log-id]')
    const row = Array.from(rows).find((r) => r.dataset.logId === next.id)
    row?.focus()
  })
}

/* —— 复制 trace（原型契约：执行日志行内复制 trace → toast 反馈）——
   navigator.clipboard 在 http 非安全上下文不存在（或权限被拒）：
   先走 Clipboard API，失败回退 execCommand('copy')；两者都失败必须 toast.error 明示，
   绝不静默失败（用户至少能拿到完整 Trace ID 手动复制）。 */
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
async function copyText(text: string | null | undefined, label: string) {
  const value = String(text ?? '').trim()
  if (!value) {
    toast.error(`该行没有 ${label}`)
    return
  }
  let ok = false
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value)
      ok = true
    }
  } catch {
    ok = false
  }
  if (!ok) ok = legacyCopy(value)
  if (ok) toast.success(`已复制 ${label}`)
  else toast.error(`复制失败，请手动复制：${value}`)
}
function copyTrace(traceId: string) {
  return copyText(traceId, 'Trace ID')
}

/* D3 表格增强：列显隐（localStorage 持久化）。列集/列序 2026-10-02 对齐原型 renderObserve
   （时间|状态|Skill|Trace|消息|耗时），key 升 v2：旧存储按旧列集持久化，不清会盖掉新默认 */
const COLS_KEY = 'wf_exec_hidden_cols_v2'
/* 类型列口径（2026-11-04）：同一调用链的网关记录与 Skill 记录合并为一行，本页可见行数会少于
   页码器「共 N 条记录」的记录数——这是该列唯一能分辨合并行来源（网关 / Skill）的地方，口径就收在
   本列 title。此前它挂在 Trace 列，d681ed52 删列 title 时整段丢失，页码器侧的解释又被判定为装配
   自述撤下，现网一度两头皆无（用户走查 2026-11-04）。此处补回，与 live.ts 的 liveLogsRowsMerged 同源设计。 */
const KIND_COL_TITLE = '记录来源（网关 / Skill / 调用）。同一调用链的网关记录与 Skill 记录合并为一行，所以本页可见行数会少于「共 N 条记录」的记录数'
const colDefs = [
  { key: 'time', label: '时间' },
  { key: 'status', label: '状态' },
  { key: 'kind', label: '类型' },
  { key: 'agent', label: 'Skill' },
  { key: 'trace', label: 'Trace' },
  { key: 'msg', label: '消息' },
  { key: 'model', label: '模型' },
  { key: 'tokens', label: '输入 / 输出' },
  { key: 'dur', label: '耗时' },
] as const
/* 类型是同一 trace 的网关行与 Skill 行合并后唯一能分辨来源的列，默认可见；
   模型 / 输入输出为真实数据扩展列，收进列设置。 */
const DEFAULT_HIDDEN = ['model', 'tokens']
const hiddenCols = ref<Set<string>>(new Set())
/* 可见列数 = 可隐藏列中可见的数量 + 1（恒在的操作列）。详情行 colspan 与骨架列数共用此值 */
const visibleColCount = computed(() => colDefs.length - hiddenCols.value.size + 1)

/* prompt 契约维度：与执行日志同 traceId 关联（版本/漂移/tokens/JSON） */
onMounted(() => {
  // 首屏必须触发服务端查询：liveLogsFiltered 只有 applyServerQuery 一个写入点，
  // 不查则页面永远空列表（后端有数据也显示「暂无日志」）
  void applyServerQuery()
})
watch(dataSource, () => {
  // 数据源/注册表切换即使查询参数未变也必须重拉，force 绕过同签名去重
  void applyServerQuery(true)
})
/** 2026-12-04 高分屏逐按钮验收：节点格此前对网关/流程行也开 Skill 详情，
 *  api-gateway 等非注册 Skill 会落「未找到该 Skill」并发 404。只有注册表里的 Skill 才可点。 */
const isRegisteredSkill = (agent: string): boolean => {
  const id = String(agent || '').replace(/^skill:/, '')
  return Object.keys(liveSkillStatsMap.value ?? {}).some((key) => key.replace(/^skill:/, '') === id)
}

function promptOf(log: { traceId: string; agent: string }): PromptMetaRow | undefined {
  const list = livePromptIndex.value[log.traceId]
  if (!list?.length) return undefined
  const agentId = `skill:${log.agent}`
  return list.find((p) => p.agentId === agentId || p.agentId.replace(/^skill:/, '') === log.agent)
}

/* ---------- 消息列的单行判据（2026-11-07）---------- */
type MsgRow = { status: string; traceId: string; agent: string; errorCode?: string | null; statusCode?: number | null; recoveredByRetry?: boolean | null; sessionId?: string | null }
/**
 * 「无主行」：成功且没有内容摘要。这类行此前主行印一个 —、副行印会话，把一行撑成两行；
 * 现在主行整行不渲染，副行（会话 / 重试 / 漂移）直接当主行读，普通成功行回到单行高度。
 */
function msgBare(log: MsgRow): boolean {
  return log.status !== 'err' && !contentPreview(log as never)
}
/** 副行是否有内容：bare 行若副行也空，必须给一个 — 兜底，不能留空格子 */
function hasCellSub(log: MsgRow): boolean {
  return Boolean(
    log.errorCode
    || (log.statusCode && log.statusCode >= 400)
    || log.recoveredByRetry
    || promptOf(log)?.drift
    || log.sessionId
  )
}
/*
 * 搜索框回车（2026-11-07）：placeholder 写的是「内容、错误、Trace 或会话 ID」，后端 keyword 只搜
 * input/output/error，搜不到 trace/session，所以形如 ID 的输入仍按精确 ID 直达。
 * 2026-12-09：按前缀分流——`se:` → sessionId（查 metadata），`tr:` / `log:` → traceId。
 * 2026-12-22 R18（用户：零匹配时输入框被清空）：**不再把文本从输入框搬走/清空**。ID 语义改由
 * 查询派生（q 照常写 URL，刷新/分享同样还原）；输入始终留在框里，零匹配时看得见自己搜了什么。
 * 同时带 q 会让后端再按 input/output/error 做一次 contains（两边 AND 必然 0 行），故派生 ID 时
 * keyword 不下发。只有用户主动点「清空筛选」/搜索框 × / 空态出口才清空。
 */
function searchIdOf(q: string): { traceId?: string; sessionId?: string } | null {
  if (/^se:[\w-]{8,}$/.test(q)) return { sessionId: q.slice(3) }
  if (/^(?:tr|log):[\w-]{8,}$/.test(q)) return { traceId: q.startsWith('log:') ? q : q.slice(3) }
  /* 裸 ID 只认库里的真实形态（实采 428 条 traceId / 19 条 sessionId 全命中）：trace = <13位>-<随机>、
     gw-<13位>-<随机>、评测/探针 …-<13位时间戳>；session = gc_<13位>_<随机>、*_user_<uuid>_<uuid>；其它长串是关键词。 */
  if (/^\d{13}-[a-z0-9]{6,}$/.test(q) || /^gw-\d{13}-[a-z0-9]{4,}$/.test(q) || /^[a-z][a-z0-9.-]*-\d{13}$/.test(q)) return { traceId: q }
  if (/^gc_\d{13}_[a-z0-9]+$/.test(q) || /^[a-z][a-z0-9_]*_user_[0-9a-f-]{36}_[0-9a-f-]{36}$/.test(q)) return { sessionId: q }
  return null
}
const searchId = computed(() => {
  const q = keyword.value.trim()
  return q && !traceId.value.trim() && !sessionId.value.trim() ? searchIdOf(q) : null
})
function onSearchEnter() {
  applyServerQuery()
}

/* 成功调用的内容预览（消息列主行）：从契约层提取输出摘要，
   让列表行有信息量而非恒显「执行完成」（与状态列冗余）。
   优先级：extractedJson 的键列表 > normalizedOutput 摘要 > userPayload 摘要；均无则空（回落弱化「—」）。 */
/** 内容预览：返回单行全量文本，由 .exec-title 的 ellipsis 负责视觉截断（title 悬停看全）。
 *  2026-10-24 修复：原在数据层硬切 32 字并补「…」，title 却挂的是「执行完成」——
 *  截掉的部分无处可查；纯 JSON 键名预览（{"a":…}）无信息量，回落空值（消息格显「—」）。 */
function contentPreview(log: { traceId: string; agent: string }): string {
  const p = promptOf(log)
  if (!p) return ''
  const out = p.normalizedOutput?.trim() || p.userPayload?.trim()
  if (!out) return ''
  if (/^[{[]/.test(out)) return ''
  return out.replace(/\s+/g, ' ').trim()
}

/* Tokens 列语义（P2）：传输层（agent_call_logs.promptTokens/completionTokens）优先——
   有真实用量展示实际值；无 token 数据的行显示「未统计」（区别于 0，工具提示说明数据来源与含义） */
type TokenRow = { traceId: string; agent: string; promptTokens?: number | null; completionTokens?: number | null }
function tokensSum(log: TokenRow): number | null {
  if (log.promptTokens != null || log.completionTokens != null) return (log.promptTokens ?? 0) + (log.completionTokens ?? 0)
  return null
}
function tokensSplitText(log: TokenRow): string {
  if (log.promptTokens != null || log.completionTokens != null) return `输入 ${log.promptTokens ?? 0} · 输出 ${log.completionTokens ?? 0}`
  const p = promptOf(log)
  /* 2026-11-02 文案清理：契约层也没有 token 时回空串，不再回「未统计」——该格的
     主行（tokensSum 为 null 时）已经写着「未统计」，副行再写一遍＝同一格同一句话
     说两遍。有契约 token 时仍照旧显示（那时主行是「未统计」而副行是唯一的用量）。 */
  return p?.tokens || ''
}
function tokensTitle(log: TokenRow): string {
  if (log.promptTokens != null || log.completionTokens != null) {
    return `输入 ${log.promptTokens ?? 0} / 输出 ${log.completionTokens ?? 0} token（网关记录）`
  }
  const p = promptOf(log)
  if (p?.tokens) return `${p.tokens}（调用记录）`
  return '该日志未记录 token 用量'
}

/* live 模式：服务端筛选（时间范围/关键词/状态/节点/traceId/sessionId/错误类别）。
   reloadLiveSpans 写入独立的 liveLogsFiltered（不污染全局 liveSpans）；
   并发与 last-wins 由 live.ts 串行化保证（loading 反馈见 liveLogsLoading） */
/* 服务端排序：复用 useTableSort 的状态/语义（排序在后端执行，不调用 sortRows）。
   默认时间倒序；点表头「时间 / 耗时」切换，变更后回第 1 页重查。
   只暴露列表自身列——token 列是网关行合并口径，不适合服务端排序。 */
const {
  sortKey: logSortKey,
  sortDir: logSortDir,
  toggle: toggleLogSort,
  sortState: logSortState,
} = useTableSort({
  keys: ['calledAt', 'durationMs'],
  defaultKey: 'calledAt',
  defaultDir: 'desc',
  storageKey: 'wf_exec_logs_sort'
})

function currentQuery(): SpanQuery {
  /* 'err' → status=failed（未成功，含超时）：与胶囊「仅失败（error+timeout）」逐行相等。
     渲染层仍按行标签区分 超时 / 失败（后端 statusText），所以「失败」这个词在这里是
     「没成功」的统称，「超时」是其中一类——与总览 usage.failed7d / 失败归因同口径。 */
  const status = statusFilter.value === 'err' ? 'failed' : statusFilter.value === 'warn' ? 'timeout' : statusFilter.value === 'ok' ? 'success' : undefined
  const range = timeRange.value
  const base: SpanQuery = {
    keyword: searchId.value ? undefined : keyword.value.trim() || undefined,
    status,
    agentId: agentFilter.value || undefined,
    traceId: traceId.value.trim() || searchId.value?.traceId || undefined,
    sessionId: sessionId.value.trim() || searchId.value?.sessionId || undefined,
    errorCategory: errorCategory.value || undefined,
    /* 测试日志筛选上移服务端（P0 分页正确性）：仅看测试 = sourceEntry=system-canary；
       默认/排除态不传该参数（后端默认视图已排除 canary），页码 total 与行数保持一致 */
    sourceEntry: testFilter.value === 'only' ? 'system-canary' : undefined,
    sort: (logSortKey.value || undefined) as SpanQuery['sort'],
    order: logSortDir.value
  }
  /* 小时级自定义窗（15m/1h）换算 startTime 下发（后端枚举不认这两档，传了会 400） */
  if (isCustomWindow(range)) return { ...base, startTime: customWindowStart(range) }
  /* 自定义时间段（custom）：始末任选，两端都空视为「全部」；矛盾区间（开始晚于结束）不发查询，
     返回最近一次已生效的查询以免把矛盾区间当成「无结果」（见 customRangeInvalid 行内报错） */
  if (range === 'custom') {
    if (customRangeInvalid.value) return lastAppliedQuery ?? { ...base, timeRange: 'all' }
    const startTime = localInputToIso(customStart.value)
    const endTime = localInputToIso(customEnd.value)
    if (!startTime && !endTime) return { ...base, timeRange: 'all' }
    return { ...base, ...(startTime ? { startTime } : {}), ...(endTime ? { endTime } : {}) }
  }
  return { ...base, timeRange: range }
}
/* 最近一次已生效的查询（矛盾区间期间沿用，避免把「填错」伪装成「该时段无日志」） */
let lastAppliedQuery: SpanQuery | null = null

/* 上次已下发查询签名：同签名重复触发（显式调用与 watch 叠加、URL 回写回环）直接跳过，
   消除深链/筛选改动造成的重复请求；真正变化仍每次下发（last-wins 串行化由 live.ts 保证） */
let lastQuerySig = ''
async function applyServerQuery(force = false) {
  const q = currentQuery()
  const sig = JSON.stringify(q)
  if (!force && sig === lastQuerySig) return
  lastQuerySig = sig
  lastAppliedQuery = q
  /* 筛选/搜索/traceId/sessionId 直达/每页条数等变化：回第 1 页（传统分页语义） */
  await reloadLiveSpans(q)
}

/** 自动刷新：保留当前页码重查（区别于筛选变化回第 1 页） */
function refreshLivePage() {
  return reloadLiveSpans(currentQuery(), liveLogsPage.value)
}

/* 传统分页：页码器 v-model 桥接。翻页 = reloadLiveSpans(page) 整页替换 + 滚动回顶；
   每页条数变更 = 回第 1 页 + 按新 pageSize 重查 */
const currentPage = computed({
  get: () => liveLogsPage.value,
  set: (p: number) => {
    void goPage(p)
  }
})
const currentPageSize = computed({
  get: () => liveLogsPageSize.value,
  set: (s: number) => {
    if (s === liveLogsPageSize.value) return
    liveLogsPageSize.value = s
    void reloadLiveSpans(currentQuery())
  }
})
async function goPage(p: number) {
  if (p < 1 || p === liveLogsPage.value) return
  await reloadLiveSpans(currentQuery(), p)
  /* 翻页替换列表后滚动回顶部（列表长于视口时保持位置感） */
  window.scrollTo(0, 0)
}

/* P0 分页正确性：状态/节点/测试过滤上移服务端（status/agentId/sourceEntry 参数，API 已支持），
   消除「本地过滤 × 服务端分页」组合缺陷（旧实现下第 2 页整页被滤掉时，
   「加载更多」空转无感知变化） */
watch([statusFilter, agentFilter, testFilter], () => {
  void applyServerQuery()
})

/* 服务端排序变化：与筛选同义，回第 1 页重查 */
watch([logSortKey, logSortDir], () => {
  void applyServerQuery()
})

/* P0 修复：错误横幅重试（同签名也必须重发，force 绕过去重） */
function retryLiveLogs() {
  void applyServerQuery(true)
}

/* 自动刷新：setTimeout 链 + 并发守卫 + 指数退避 */
const { start: startAutoRefresh, stop: stopAutoRefresh } = useSafePolling(
  () => refreshLivePage(),
  {
    interval: 10000,
    maxBackoff: 60000,
    circuitBreakerThreshold: 5,
    skipWhenHidden: true,
  }
)
watch(autoRefresh, (on) => {
  if (on) {
    startAutoRefresh()
  } else {
    stopAutoRefresh()
  }
})

/* 顶栏刷新（liveRefreshSeq）：重拉当前页日志；保留页码与筛选，
   与自动刷新共用同一入口（此前顶栏刷新只刷全局壳层，日志正文不动）。 */
watch(liveRefreshSeq, () => { void refreshLivePage() })

/* 导出当前筛选结果为 JSON */
function exportJson() {
  const blob = new Blob([JSON.stringify(filtered.value, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `execution-logs-${Date.now()}.json`
  a.click()
  URL.revokeObjectURL(url)
}

/* 「只看失败」次按钮与错误摘要条均已撤（2026-10-04 外部评审 / 2026-10-11 用户拍板）：
   失败筛选单源留在卡头失败 pill；错误分布与健康入口走健康中心页。 */

/* live 模式：展开行时拉真实 input/output + 重试时间线 */
const DETAIL_CACHE_MAX = 50
const detailCache = ref<Record<string, LogDetail>>({})
const detailLoading = ref('')
/** 详情拉取失败标记（与「无 payload 记录」区分） */
const detailFailed = ref<Record<string, boolean>>({})

/** 简单 LRU：插入新条目，超过上限时淘汰最早插入的条目 */
function setDetail(id: string, d: LogDetail) {
  const next = { ...detailCache.value, [id]: d }
  const keys = Object.keys(next)
  if (keys.length > DETAIL_CACHE_MAX) {
    for (const k of keys.slice(0, keys.length - DETAIL_CACHE_MAX)) delete next[k]
  }
  detailCache.value = next
}

async function loadDetail(id: string) {
  if (detailCache.value[id]) return
  detailLoading.value = id
  try {
    const d = await fetchLogDetail(id)
    setDetail(id, d)
    const f = { ...detailFailed.value }
    delete f[id]
    detailFailed.value = f
  } catch {
    // 不写占位缓存:此前失败详情被空缓存占位后无法重试(仅 LRU 淘汰才能重拉)
    detailFailed.value = { ...detailFailed.value, [id]: true }
  } finally {
    if (detailLoading.value === id) detailLoading.value = ''
  }
}
function retryDetail(id: string) {
  detailFailed.value = { ...detailFailed.value, [id]: false }
  void loadDetail(id)
}
watch(openId, (id) => {
  if (id) void loadDetail(id)
})

// 从排查意图进入时应用过滤（含失败归因跳转的错误类别与时间范围）。
// 消费即清（防幽灵重放）：intent 是模块级单例，应用后若保留，之后从侧栏普通点进
// 执行日志会被 AdminConsole 的 intentQueryParams 再次带上旧 agent/status。
// 筛选本体已落在本地 ref + URL query，清 intent 不影响当前视图；
// clearInvestigation 会再触发本 watch 一次，consuming 标志跳过该次回环。
let consumingIntent = false
watch(
  () => [intent.agentFilter, intent.statusFilter, intent.errorCategory, intent.timeRange],
  () => {
    if (consumingIntent) {
      consumingIntent = false
      return
    }
    agentFilter.value = intent.agentFilter
    statusFilter.value = intent.statusFilter
    if (intent.errorCategory) errorCategory.value = intent.errorCategory
    const TR = ['today', 'yesterday', 'week', 'month', 'all', '15m', '1h'] as const
    if ((TR as readonly string[]).includes(intent.timeRange)) timeRange.value = intent.timeRange as typeof timeRange.value
    consumingIntent = true
    clearInvestigation()
  },
  { immediate: true }
)

/* —— 筛选 ↔ URL query 双向同步（P0 动线修复：总览「去排查」的故障视图刷新/分享不再丢失）——
   全量快照语义：agent/status/cat/range/q/trace/session/test，缺省参数 = 该项默认值。
   URL → 筛选（深链/刷新/前进后退）；筛选 → URL（replace，不压历史栈）。
   注册在 intent watch 之后：深链直达时 URL 权威（覆盖 intent 空值回写）；
   站内跳转时 AdminConsole 已把 intent 带进 query，两源一致不抖动。 */
const FILTER_QUERY_KEYS = ['agent', 'status', 'cat', 'range', 'q', 'trace', 'session', 'test', 'from', 'to'] as const
const EL_TIME_RANGES = ['today', 'yesterday', 'week', 'month', 'all', '15m', '1h', 'custom'] as const
/** 自定义档在 URL 里拆成 from/to 两个本地时间串（range=custom）；两者都空 = 不限期 */
const queryVal = (v: unknown): string => (typeof v === 'string' ? v : '')
/* 上次 URL 筛选签名：route watch 对比完整查询签名，任一筛选变化即重查。
   此前仅 status/agent/test 的 ref watch 触发重查，前进/后退/深链改
   q/trace/session 时只改 URL 列表不刷新 */
let lastUrlSig = FILTER_QUERY_KEYS.map((k) => queryVal(route.query[k])).join('\u0001')
/* G1（2026-10-10）：q/trace/session 是「回车查询」语义（placeholder/aria-label 均注明回车查询，
   输入项不在 applyServerQuery 的 ref watch 内），但筛选→URL 回写 watch 会把每次键入 router.replace
   成 ?q=，环回触发本 watch → applyServerQuery，退化成逐键打服务端查询。
   修法：非首次触发（oldVals 存在）且新旧 query 差异仅在 q/trace/session 三键（其余键全等）时，
   只把三个输入 ref 同步成 URL 值、不调 applyServerQuery——输入项的查询触发只留 Enter/显式控件。
   取舍：浏览器后退改了 q 的场景同样只同步不重查（列表仍是旧关键词结果），用户按 Enter 再查；
   immediate 首跑保持现行为（深链 ?q= 仍全量应用，刷新/分享可还原不受影响）。 */
const INPUT_ONLY_QUERY_KEYS = new Set(['q', 'trace', 'session'])
watch(
  () => FILTER_QUERY_KEYS.map((k) => route.query[k]),
  (vals, oldVals) => {
    const [agent, status, cat, range, q, trace, session, test, from, to] = vals.map(queryVal)
    agentFilter.value = agent
    statusFilter.value = ['err', 'warn', 'ok'].includes(status) ? status : ''
    errorCategory.value = cat
    keyword.value = q
    traceId.value = trace
    sessionId.value = session
    timeRange.value = (EL_TIME_RANGES as readonly string[]).includes(range)
      ? (range as typeof timeRange.value)
      : 'week' /* 无 range 参数（直接进页）= 页面默认档近 7 天；today 只由显式深链带入（2026-10-31 外部评审复检：fallback=today 让直接打开又回到今天，与侧栏 14 条口径冲突） */
    /* 自定义档的始末：URL 存本地 datetime-local 串，直接回填输入框（不转 ISO，避免时区往返） */
    customStart.value = range === 'custom' ? from : ''
    customEnd.value = range === 'custom' ? to : ''
    testFilter.value = test === 'only' ? 'only' : ''
    const sig = vals.map(queryVal).join('\u0001')
    if (sig === lastUrlSig) return
    lastUrlSig = sig
    /* 仅回车查询三键变化：ref 已同步为 URL 值（上方赋值），此处不再触发服务端重查。
       例外：跨页 openTrace/openSession（intent.traceFocus）必须真正重查，否则停在上一页数据。 */
    if (oldVals && !intent.traceFocus) {
      const changed = FILTER_QUERY_KEYS.filter((_, i) => queryVal(vals[i]) !== queryVal(oldVals[i]))
      if (changed.length > 0 && changed.every((k) => INPUT_ONLY_QUERY_KEYS.has(k))) return
    }
    void applyServerQuery()
  },
  { immediate: true }
)
/** 当前筛选快照（仅含非默认值；键与 URL query 同名——深链写回与快照同一形状） */
function filterSnapshot(): Record<string, string> {
  const desired: Record<string, string> = {}
  if (agentFilter.value) desired.agent = agentFilter.value
  if (statusFilter.value) desired.status = statusFilter.value
  if (errorCategory.value) desired.cat = errorCategory.value
  if (timeRange.value !== 'week') desired.range = timeRange.value /* 默认档近 7 天不写 URL，与时间档默认值同一口径 */
  /* 自定义档：始末各占一键（缺端不写），URL 存本地串以便刷新/分享精确还原 */
  if (timeRange.value === 'custom') {
    if (customStart.value) desired.from = customStart.value
    if (customEnd.value) desired.to = customEnd.value
  }
  if (keyword.value.trim()) desired.q = keyword.value.trim()
  if (traceId.value.trim()) desired.trace = traceId.value.trim()
  if (sessionId.value.trim()) desired.session = sessionId.value.trim()
  if (testFilter.value) desired.test = testFilter.value
  return desired
}

watch(
  [statusFilter, agentFilter, timeRange, keyword, traceId, sessionId, errorCategory, testFilter, customStart, customEnd],
  () => {
    const desired = filterSnapshot()
    const cur = route.query
    if (FILTER_QUERY_KEYS.every((k) => queryVal(cur[k]) === (desired[k] || ''))) return
    const next = { ...cur }
    for (const k of FILTER_QUERY_KEYS) delete next[k]
    Object.assign(next, desired)
    void router.replace({ query: next })
  },
  { immediate: true }
)

const logs = computed(() => liveLogsFiltered.value)
/** 跨页 openTrace 深链：筛选结果到达后，直接打开首条的调用时间线抽屉。
 *  以前这里切的是顶层 Trace 页签；页签退役后同一动线落在抽屉时间线。 */
watch(
  () => [intent.traceFocus, logs.value.length] as const,
  ([focus, count]) => {
    if (!focus || !count) return
    const wantedTrace = traceId.value.trim()
    const wantedSession = sessionId.value.trim()
    const target = wantedTrace
      ? logs.value.find((l) => l.traceId === wantedTrace)
      : wantedSession
        ? logs.value.find((l) => l.sessionId === wantedSession)
        : logs.value[0]
    // 深链目标还没出现在当前结果里（旧页数据/查询在途）：保持 focus，等目标到达再开
    if (!target) return
    intent.traceFocus = false
    openLog(target.id, 'timeline')
  },
  { immediate: true }
)
/** 首载骨架：查询在途且还没有行 */
const skeletonVisible = computed(() => (liveLoading.value || liveLogsLoading.value) && !logs.value.length)
/* 列表可见加载态（EG7）：已有数据时的重查（排序/筛选/翻页）此前无任何反馈，
   该查询实测可达 30s，用户易误判「箭头变了、数据没变」。卡片头「更新中」角标 +
   表格降透明，收起骨架条件（骨架只在无数据首载显示）。 */
const listRefreshing = computed(() => (liveLoading.value || liveLogsLoading.value) && logs.value.length > 0)
/* 筛选弹层生效计数（EG17）：目前面板内仅 Trace ID / 会话 ID 两项；
   面板收起时按钮上仍有徽章，状态不丢。 */
/** 时间档是否偏离默认（'week'）：自定义档即便两端留空也算非默认（用户显式选过自定义）。
    与 isFiltered、清空筛选同一判据（单源，勿各写一遍）。 */
const timeRangeActive = computed(() => timeRange.value !== 'week')
/** 「按 ID 定位」弹层生效数：Trace ID / 会话 ID 任一激活即计（收起也不丢状态）。
    节点与时间档已提上主行，不再计入。 */
const advancedFilterCount = computed(
  () => (traceId.value.trim() ? 1 : 0) + (sessionId.value.trim() ? 1 : 0)
)
/* 节点下拉数据源不能只来自当前页 30 行（截断后筛不到页外的 skill）。
   组合两源：注册表 skill 全集（liveSkillStatsMap，boot 域预载，去掉 skill: 前缀与行内
   agent 口径对齐）+ 当前页实际出现的节点（网关/流程行不在注册表） */
const agentOptions = computed(() => {
  const set = new Set<string>()
  for (const k of Object.keys(liveSkillStatsMap.value ?? {})) set.add(k.replace(/^skill:/, ''))
  for (const s of logs.value) set.add(s.agent)
  return [...set].sort()
})
/** 胶囊内嵌下拉的选项形态（首项「全部」= 清空该维） */
const agentSelectOptions = computed(() => [
  { value: '', label: '全部' },
  ...agentOptions.value.map((a) => ({ value: a, label: a }))
])

/** 连通性/探活测试日志识别：sourceEntry = system-canary（模型接入页探活 + 测试连接产生） */
const isTestLog = (l: { sourceEntry?: string }) => l.sourceEntry === 'system-canary'
/* testFilter 声明在上方筛选 ref 区（需早于 requery watch 引用）。
   旧三态的「排除测试」与默认视图语义重合（后端默认排除 canary），已并入默认态 */

/* P0 分页正确性：测试日志筛选随查询上移服务端（sourceEntry 参数），
   与 status/agentId 同批修复「本地过滤 × 服务端分页」组合缺陷。
   节点/状态复滤已删：服务端按 agentId 过滤（skill:/agent: 前缀规范化，兼容裸名），
   行内 agent 是去前缀的裸名——URL 带 skill: 前缀时旧客户端复滤会把整表滤空 */
const filtered = computed(() => logs.value)

const shown = computed(() => filtered.value)
/** 当前抽屉对应的日志：筛选/翻页后行不在本页时自动收起，避免抽屉停在上一条。 */
const selectedLog = computed(() => shown.value.find((l) => l.id === openId.value) || null)
watch(shown, (list) => {
  if (openId.value && !list.some((l) => l.id === openId.value)) closeDetail()
})

/* 口径与 AuditLogs 一致：时间范围非默认值也计入筛选态，空态才显示「当前筛选无日志」而非「暂无日志」 */
const isFiltered = computed(() => !!(testFilter.value || agentFilter.value || statusFilter.value || keyword.value.trim() || traceId.value.trim() || sessionId.value.trim() || errorCategory.value || timeRangeActive.value))
/* traceId/sessionId 服务端查询未命中时的空态提示（与抽屉链路瀑布的空态互补：
   此处是服务端精确查询的直接未命中）。返回裸值，展示层做 shortTrace 截断 + 完整值回显 */
const traceMiss = computed(() => {
  if (filtered.value.length) return ''
  if (traceId.value.trim()) return traceId.value.trim()
  if (sessionId.value.trim()) return sessionId.value.trim()
  if (searchId.value) return searchId.value.traceId || searchId.value.sessionId || ''
  return ''
})
/* 空态：只留一句事实 + 一个出口。有筛选 → 只放宽时间范围；无筛选 → 切近 7 天 */
const emptyTitle = computed(() =>
  traceMiss.value
    ? `未找到「${shortTrace(traceMiss.value)}」的日志`
    : isFiltered.value ? '当前筛选无日志' : '暂无日志'
)
/** 空态说明（2026-11-11）：筛选组合为空时不能拿「近 7 天没有执行记录」冒充全局结论，
    只说清是哪些条件把结果筛空了；下一步由空态的出口按钮承担，不在这里复述。 */
const emptyDesc = computed(() => {
  if (traceMiss.value) return `完整值为 ${traceMiss.value}`
  if (isFiltered.value) {
    const bits: string[] = []
    if (agentFilter.value) bits.push(`节点「${agentFilter.value}」`)
    if (statusFilter.value) {
      const st = ({ ok: '仅成功', err: '仅失败', warn: '仅超时' } as Record<string, string>)[statusFilter.value]
      if (st) bits.push(`状态「${st}」`)
    }
    if (testFilter.value === 'only') bits.push('来源「仅测试调用」')
    if (keyword.value.trim()) bits.push(`关键词「${keyword.value.trim()}」`)
    if (errorCategory.value) bits.push(`类别「${errorCategory.value}」`)
    if (timeRangeActive.value) bits.push(`时间范围「${timeRangeOptions.find((o) => o.value === timeRange.value)?.label || timeRange.value}」`)
    return bits.length
      ? `当前筛选（${bits.join(' · ')}）没有匹配的执行记录。`
      : '当前筛选条件下没有匹配的执行记录。'
  }
  if (timeRange.value === 'today') return '今天没有执行记录。'
  if (timeRange.value === 'week') return '近 7 天没有执行记录。'
  if (timeRange.value === 'all') return '当前时间范围内没有执行记录。'
  return `当前时间范围（${timeRangeOptions.find((o) => o.value === timeRange.value)?.label || timeRange.value}）内没有执行记录。`
})
/* 2026-12-22 R18：全页筛选出口统一叫「清空筛选」（工具栏 / 空态 / 调用总数卡 title 同一词，不再按
   关键词/其它筛选拆成多套词）。R16 语义保留：有任意非时间筛选（含关键词）→ 一次「清空筛选」
   同时清掉关键词并回默认时间窗；仅时间窗收窄 → 「查看全部时间」只放宽时间；全空（默认时间窗
   也不计筛选）→ 不渲染出口按钮。 */
const nonTimeFilterActive = computed(() => !!(keyword.value.trim() || testFilter.value || agentFilter.value || statusFilter.value || traceId.value.trim() || sessionId.value.trim() || errorCategory.value))
const emptyActionText = computed(() => nonTimeFilterActive.value ? '清空筛选' : timeRange.value !== 'all' ? '查看全部时间' : '')
function emptyAction() {
  if (nonTimeFilterActive.value) { clearFilter(); return }
  if (timeRange.value !== 'all') { timeRange.value = 'all'; lastPresetRange = 'all'; void applyServerQuery(); return }
}
/* 全量统计来自后端 stats（非 200 行样本）。B22/F8-1：liveStats 只由本页查询写入
   （live.ts reloadLiveSpans 单源），与表格行同一次响应、同窗口同筛选；
   壳层 week/200 行采样不再写它，页首读数不会因 Shell 刷新翻成周数字。
   查询在途（读数已作废）/查询失败 → liveStats 为 null，页首回落样本或「—」。 */
const liveStats = computed(() => liveLogStats.value)
/** 读数作废在途：窗口/筛选刚变化（live.ts 已清空旧读数）且新查询未落地——
    此间不得用上一窗口的表格样本冒充当前窗口读数（B22/F8-1） */
const statsPending = computed(() => liveLogsLoading.value && liveStats.value === null)
/* 成功率：stats 就绪 → 全窗口口径；作废在途 → 「—」（骨架语义，不给 0/旧窗数字）；
   其余（响应缺 stats 的兜底）→ 本页样本估算并在 hint 披露。 */
const successRate = computed(() => {
  const st = liveStats.value
  if (st) return st.total ? Math.round((st.success / st.total) * 1000) / 10 : '—'
  if (statsPending.value) return '—'
  if (!logs.value.length) return '—'
  const ok = logs.value.filter((l) => l.status === 'ok').length
  return Math.round((ok / logs.value.length) * 1000) / 10
})
/* 调用总数卡（2026-11-07）：值 = 窗口内总条数，失败数写在同一张卡的读数上——
   「70 · 失败 4」让「成功率 94%」有分母可对，不必再回头数表格行。
   stats 未就绪时读「—」（与成功率同纪律：不拿上一窗口或本页样本冒充）。
   2026-11-08 审计：这里的失败数 = **未成功**（error + timeout），与同屏「仅��败」胶囊、
   成功率分母、总览「失败 N 次」四处同口径；此前只数 error，与胶囊/下钻三处不同数。
   2026-11-09 审计（图 4）：失败数从主值里拆出来走 valueNote——主值只放总数，
   失败数作为行内注记（更小字号）单独染红，主值保持正常墨色。 */
const callsTotalText = computed(() => {
  const st = liveStats.value
  if (st) return st.total.toLocaleString()
  if (statsPending.value) return '—'
  if (!logs.value.length) return '—'
  return logs.value.length.toLocaleString()
})
/** 行内注记：仅在有失败时出现（失败 = 未成功，含超时）；无失败 / 未就绪时留空 */
const callsTotalNote = computed(() => {
  const st = liveStats.value
  if (st) {
    const failed = st.error + st.timeout
    return failed > 0 ? `失败 ${failed.toLocaleString()}` : ''
  }
  if (statsPending.value || !logs.value.length) return ''
  const failed = logs.value.filter((l) => l.status !== 'ok').length
  return failed > 0 ? `失败 ${failed.toLocaleString()}` : ''
})
const callsTotalTitle = computed(() => {
  /* 2026-12-06 数据复查：本卡数的是**日志行**（网关层每次模型调用 + Skill/Agent 每次执行，
     一次执行会产生两行），所以同窗口的总览「调用次数」只数 Skill/Agent 执行时，两数天然不同
     （实测 162 行 vs 112 次）。补一句单位说明，避免被读成同一份数据对不上。 */
  const base = liveStats.value
    ? '当前时间窗与筛选下的全部日志行（网关层模型调用 + Skill/Agent 执行各一行）。总览的「调用次数」只数执行、不重复计网关行，故两数不同。失败 = 未成功，含超时'
    : '按当前页样本估算，翻页或筛选后随之变化'
  const failCount = liveStats.value
    ? liveStats.value.error + liveStats.value.timeout
    : (statsPending.value || !logs.value.length ? 0 : logs.value.filter((l) => l.status !== 'ok').length)
  const fail = failCount > 0
    ? `失败 ${failCount.toLocaleString()} 次可在卡头「状态 → 仅失败」查看`
    : ''
  const action = isFiltered.value
    ? '清空筛选后查看默认时间窗全部调用'
    : '只读读数，当前无筛选'
  return [base, fail, action].filter(Boolean).join(' · ')
})
/** 成功率没有对应筛选：明确只读，避免用户点空卡；阈值与 Skills 同句披露 */
const successRateTitle = computed(
  () => `只读读数：按当前时间窗与筛选计算成功调用占比，${RATE_THRESHOLD_NOTE}。筛选请用卡头「状态」下拉`
)

/** KPI 显示值：数字档补 %；未就绪档直接「—」（不出现「—%」这种残缺读数） */
const successRateText = computed(() => (successRate.value === '—' ? '—' : `${successRate.value}%`))

/* B3 观测深度：延迟分位（P50/P99，全量已结束调用；对标 Langfuse 观测台核心指标）。
   M-3（2026-10-29 夜审）：与全窗口成功率并排的读数必须同窗——stats 带 latencyPercentiles
   （全窗聚合、毫秒，空窗时为 null）时优先服务端值；stats 未带该字段或字段为 null 时
   才回退当前页样本估算，此时卡面 title 注明「按当前页样本估算」，不冒充全窗读数。
   2026-12-02：失败/超时调用的耗时正是排查上游卡顿的依据，分位不再只取成功行——
   筛成「仅失败」时仍统计同窗口全部已结束调用，不再把 P50/P99 置空。 */
const backendP50 = computed(() => liveStats.value?.latencyPercentiles?.p50 ?? null)
const backendP99 = computed(() => liveStats.value?.latencyPercentiles?.p99 ?? null)
/** 当前展示的 P50/P99 是否为当前页样本估算（决定 KPI title 的口径披露） */
const latencyEstimated = computed(() =>
  backendP50.value == null
  && backendP99.value == null
  && !statsPending.value
  && logs.value.some((l) => typeof l.durationMs === 'number' && l.durationMs >= 0)
)
const latencyTitle = computed(() => (latencyEstimated.value
  ? '按当前页样本估算，翻页或筛选后随之变化。统计全部已结束调用（含成功 / 超时 / 失败）。只读读数'
  : '按当前筛选的同一窗口全部已结束调用统计（含成功 / 超时 / 失败），与成功率同一窗口；状态筛选（成功/失败/超时）不参与耗时分位口径，节点/关键词/时间等筛选仍生效。只读读数'))
const latencyP50 = computed(() => {
  const v = backendP50.value
  if (v != null) return fmtMs(v)
  // 读数作废在途与成功率同纪律：不用上一窗口的表格样本冒充当前窗口读数（B22/F8-1）
  if (statsPending.value) return '—'
  return percentileOf(logs.value.map((l) => l.durationMs), 0.5)
})
const latencyP99 = computed(() => {
  const v = backendP99.value
  if (v != null) return fmtMs(v)
  if (statsPending.value) return '—'
  return percentileOf(logs.value.map((l) => l.durationMs), 0.99)
})
function percentileOf(durations: number[], q: number): string {
  const arr = durations.filter((d) => typeof d === 'number' && d >= 0).sort((a, b) => a - b)
  if (!arr.length) return '—'
  const idx = Math.min(arr.length - 1, Math.max(0, Math.round((arr.length - 1) * q)))
  return fmtMs(arr[idx])
}
function percentileMsOf(durations: unknown[], q: number): number | null {
  const arr = durations.filter((d): d is number => typeof d === 'number' && d >= 0).sort((a, b) => a - b)
  if (!arr.length) return null
  const idx = Math.min(arr.length - 1, Math.max(0, Math.round((arr.length - 1) * q)))
  return arr[idx]
}
/* 行级设计（批B）：行耗时 vs 全局分位 → 三档 tone（≥P99 红 / ≥P90 琥珀 / 其余默认）。
   审核 #105：琥珀档原用 P50（中位数）→ 约半数行被着色，分级失去「把慢行挑出来」的区分度；
   提到 P90（后端 stats 有 p90 就用，否则成功样本取 0.9 分位）。 */
const latencyP99Ms = computed(() => {
  const st = liveStats.value
  if (st && st.latencyPercentiles?.p99 != null) return st.latencyPercentiles.p99
  return percentileMsOf(logs.value.map((l) => l.durationMs), 0.99)
})
const latencyP90Ms = computed(() => {
  const st = liveStats.value
  const backendP90 = st?.latencyPercentiles?.p90
  if (backendP90 != null) return backendP90
  return percentileMsOf(logs.value.map((l) => l.durationMs), 0.9)
})
const latencyP90 = computed(() => {
  const st = liveStats.value
  const backendP90 = st?.latencyPercentiles?.p90
  if (backendP90 != null) return fmtMs(backendP90)
  return percentileOf(logs.value.map((l) => l.durationMs), 0.9)
})
function latencyTone(durationMs: unknown): string {
  const d = typeof durationMs === 'number' ? durationMs : -1
  if (d < 0) return ''
  if (latencyP99Ms.value != null && d >= latencyP99Ms.value) return 'mk-latency--slow'
  if (latencyP90Ms.value != null && d >= latencyP90Ms.value) return 'mk-latency--warn'
  return ''
}
/** 耗时列分档说明（2026-11-02 评审）：行耗时按窗口分位着色（≥P90 琥珀 / ≥P99 红），
    阈值此前只在一个个格子的悬停提示里，列头没有任何说法；这里把分档与当前阈值挂在列头上。
    阈值取自当前窗口（与行着色同一个 latencyP9*Ms），冷启动未就绪时不编数字。 */
const durTierTitle = computed(() => {
  const p90 = latencyP90Ms.value
  const p99 = latencyP99Ms.value
  if (p90 == null && p99 == null) return '当前时间窗内的单次调用耗时，慢的调用会着色'
  const parts = ['当前时间窗内的单次调用耗时']
  if (p90 != null) parts.push(`≥ P90 ${fmtMs(p90)} 显琥珀色`)
  if (p99 != null) parts.push(`≥ P99 ${fmtMs(p99)} 显红色`)
  return parts.join(' · ')
})
/* 2026-10-04 状态条退役：原状态条基调 statusTone（muted/bad/ok）随条删除，ok/bad 语义改由
   成功率 KPI 卡着色承载；muted 空态档不再需要（KPI 带 v-if="logs.length"）。
   2026-10-04 外部评审拍板再解耦：成功率是监控指标不是故障告警——「有失败就标红」把 95%
   的健康读数读成系统故障（红 KPI + 红告警条上下夹页签）。改只跟数值走，不跟「是否有失败日志」走；
   错误明细由卡内告警条单源承载，同一事实不重复渲染。
   2026-12-06 全站走查：阈值改走 rate-utils 单点。此前这里只有 <90 红一档（90–97 仍绿），
   而 Skill 目录 / 详情页同一个「成功率」KPI 在 90–97 是琥珀——同一个 95% 两个页面两种颜色。
   现在两档齐备（<90 红 / <97 琥珀），title 同步披露阈值，与 Skills 的 RATE_THRESHOLD_NOTE 同句。 */
const successKpiTone = computed<RateTone>(() => {
  /* 未就绪档（successRate 为「—」）不着色：Number('—')=NaN，dist 走 muted——
     把「读数还没加载/无样本」染成健康的绿是伪读数（2026-10-15 KPI 审计）。 */
  const rate = Number(successRate.value)
  return rateToneOf(Number.isFinite(rate) ? rate : null)
})
/** 测试日志计数：默认态读后端 stats.canary（默认视图已排除 canary，行内数不到）；
    仅看测试态 = 该查询的 total（口径即测试行数）。
    B22/F8-1：默认态 stats 未就绪时返回 null（option 文案不渲染计数）——0 会被读成
    「本窗口 0 条测试日志」的伪读数；入口本身常驻可点不变。 */
const testCount = computed<number | null>(() => {
  if (testFilter.value === 'only') return liveLogsTotal.value
  return liveStats.value ? liveStats.value.canary ?? 0 : null
})
/** 来源维度（2026-10-27 统一）：原先「仅看测试」是常驻多选 chip，现归入维度下拉，
    与状态并列；计数只出现在 option 文案里（同一读数不两处渲染）。 */
const sourceSelect = computed<string>({
  get: () => testFilter.value,
  set: (v) => { testFilter.value = v === 'only' ? 'only' : '' }
})
const sourceSelectOptions = computed(() => [
  /* 2026-12-11 字体/文案走查：胶囊前缀已经是「来源」，值再写「全部来源」会读成
     「来源 全部来源」（截图实测）。默认值与状态维一致，只写「全部」。 */
  { value: '', label: '全部' },
  { value: 'only', label: testCount.value == null ? '仅测试调用' : `仅测试调用（${testCount.value.toLocaleString()}）` }
])
/** 卡头「状态」下拉：计数取当前窗口 stats；未就绪时不显计数（不把未知读成 0） */
/* 2026-11-07 用户「执行日志叫『状态 全部状态』、审计日志叫『失败动作 不过滤』，两页各一套」：
   统一成「状态 · 全部 / 仅成功 / 仅失败 / 仅超时」。
   2026-11-08 修口径（审计）：口径按平台统一的那一条走——**「失败」= 没成功（含超时）**，
   超时是失败的原因分类（失败归因里的 provider_timeout 桶），不是并列的第三档；
   总览「今日/近 7 天失败 N 次」下钻过来必须拿到同一批行，故「仅失败」发 status=failed（未成功）。
   旧写法发 status=error（后端用 NOT buildTimeoutCondition() 排除超时）→ 胶囊写 7、列表出 4 行，
   且与总览的数对不上。「仅超时」保留为更窄的快捷档（行内状态列本就区分 超时/失败 两种标签），
   它让超时既能被单看、也不会因为并进失败而找不到。 */
const statusSelectOptions = computed(() => {
  const st = liveStats.value
  const failed = st ? st.error + st.timeout : null
  return [
    { value: '', label: '全部' },
    { value: 'ok', label: st?.success != null ? `仅成功（${st.success.toLocaleString()}）` : '仅成功' },
    { value: 'err', label: failed != null ? `仅失败（${failed.toLocaleString()}）` : '仅失败' },
    { value: 'warn', label: st?.timeout != null ? `仅超时（${st.timeout.toLocaleString()}）` : '仅超时' }
  ]
})

function clearFilter() {
  testFilter.value = ''
  agentFilter.value = ''
  statusFilter.value = ''
  keyword.value = ''
  traceId.value = ''
  sessionId.value = ''
  errorCategory.value = ''
  timeRange.value = 'week' // 时间范围计入 isFiltered 口径，清除时需一并还原（默认=近 7 天）
  lastPresetRange = 'week'
  customStart.value = ''
  customEnd.value = ''
  clearInvestigation()
  /* 服务端筛选下必须重查：仅清本地值不会刷新列表（traceId/sessionId 不在 watch 内，
     避免输入即查询；状态/节点变化由 watch 触发，此处兜底全清场景） */
  void applyServerQuery()
}

const fmtMs = (ms: number) => (ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`)
/* 绝对时间：全站统一 YYYY-MM-DD HH:mm:ss（日志排查需要秒；不再用 MM-DD 的紧凑写法，
   同一页不再出现两套日期口径） */
function fmtTime(ts?: number): string {
  if (!ts) return '—'
  return formatAppDateTime(ts, { seconds: true }) || '—'
}
/* 短标识：单源自 ./terms 的 shortTrace（2026-10-06 审核 #121），本页不再私持实现。
   旧实现 `/^(\w{2}):?([\w-]+)$/` 会给无冒号的纯 ID 造出「17:」「14:」这种假前缀，已废弃。 */
/* 绝对时间 tooltip：YYYY-MM-DD HH:MM:SS（与审计页同格式）；ts 为 epoch 毫秒 */
function fmtFull(ts?: number | null): string {
  if (!ts) return ''
  return formatAppDateTime(ts, { seconds: true })
}
/* 类型列：按执行层（api-gateway→网关 / skill→Skill） */
function kindText(log: { kind: 'flow' | 'call'; execLayer?: string }): string {
  if (log.kind === 'flow') return '流程'
  if (log.execLayer === 'skill') return 'Skill'
  if (log.execLayer === 'api-gateway') return '网关'
  return '调用'
}
function kindTone(log: { kind: 'flow' | 'call'; execLayer?: string }): string {
  if (log.kind === 'flow') return 'flow'
  if (log.execLayer === 'skill') return 'skill'
  return 'call'
}
/* 状态列文本（旧 statusBadge 语义：成功/超时/失败） */
const statusText = { ok: '成功', warn: '超时', err: '失败' } as const
</script>

<style scoped src="./ExecLogs.css"></style>
