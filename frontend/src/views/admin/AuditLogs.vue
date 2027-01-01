<template>
  <div class="mk-page mk-page--fill">
    <!-- 页头（newui/admin pagehead）：页名随 tab（审计日志/登录审计）+ 导出/刷新上移。
         2026-10-27 用户「这里还有很多 pill，可以加上 KPI 面板」：失败 TOP 胶囊行退役，
         页头之下补 4 卡 KPI 带（记录总数 / 失败记录 / 失败率 / 失败动作）。 -->
    <MkPageHead title="审计日志" :sub="timeZoneNote">
      <template #actions>
        <!-- 2026-11-07：时间范围同时管顶部 4 张统计卡与下方表格，位置与执行日志一致（页头，导出左侧）。
             2026-12-05 页头统一：去掉「时间范围」前缀（按钮本身写着「全部时间」），撤外层 .logs-window 包裹。 -->
        <MkPillSelect
          :model-value="timeRange"
          aria-label="时间范围"
          :options="timeRangeOptions"
          :active="timeRange !== 'all'"
          @update:model-value="applyFilters"
        />
        <button
          type="button"
          class="mk-btn mk-btn--sm"
          title="前往系统设置「数据导出」导出审计 CSV（最近 2000 条）"
          @click="goExport"
        >导出</button>
      </template>
    </MkPageHead>

    <!-- KPI 带（2026-10-27 用户「这里还有很多 pill，可以加上 KPI 面板」）：
         原「失败 25 + 各失败动作」常驻胶囊行改成读数面板。计数只在这里出现一次，
         失败下钻收敛为两条入口——「失败记录」卡（一键只看失败）与「失败动作」下拉
         （按动作下钻，选项自带次数）；卡头不再挂一排动作胶囊。
         2026-10-27 用户「kpi 和 tab 位置反了」：KPI 是页面级读数，放在页签之上；
         页签下才是筛选头与表体。
          2026-11-02 评审：三张与失败同源的卡同一套着色；OPS-07（2027-01-01）卡面正名「失败记录数」
          「失败动作种类」，后者改中性色，避免与失败率同屏三红。 -->
    <!-- 2026-11-22 审计 P2：stats 随筛选同口径变化。2026-11-29 降噪：披露行收进 KPI 区 title。 -->
    <AdminKpiStrip
      label="审计日志统计"
      :busy="statsLoading"
      :title="statsFilterActive ? `统计跟随当前筛选（${statsFilterSummary}），清空筛选后统计全部记录` : undefined"
    >
      <MkKpi
        label="记录总数"
        :value="statsLoading || (statsError && !total) ? '—' : total.toLocaleString()"
      />
      <MkKpi
        clickable
        label="失败记录数"
        :value="statsLoading || statsError ? '—' : failedCount.toLocaleString()"
        :tone="failedCount && !statsError ? 'bad' : ''"
        :class="{ 'al-kpi--on': failedOnly }"
        :aria-pressed="failedOnly"
        @click="toggleFailureOnly"
      />
      <MkKpi
        label="失败率"
        :value="statsLoading || statsError ? '—' : failedRate"
        :tone="failedCount && !statsError ? 'bad' : ''"
        :title="`失败记录 ÷ 记录总数（当前时间范围与筛选）。失败含 HTTP 非 2xx 与业务失败；不是登录失败率，也不按人去重`"
      />
      <MkKpi
        v-if="tab === 'operation'"
        label="失败动作种类"
        :value="statsLoading || statsError ? '—' : failureByAction.length"
        :title="`失败记录里出现过的不同动作种类数，不是失败次数；按动作拆的明细在「失败动作」下拉里`"
      />
    </AdminKpiStrip>

    <!-- 视图切换（2026-10-14 用户评审，与执行日志同批：此前贴在表格卡顶、通栏一条下划线，读起来像
         表格的表头）：移到页面级槽位——明细卡之上；卡片顶部回归「筛选头 + 表头」。页签为原型 .tabs
         下划线页签：12px/600、激活蓝字+2px 蓝下划线（2026-10-01 由 mk-pills 胶囊迁入） -->
    <!-- 键盘契约（审核 #154）：role=tablist/tab 兑现 roving tabindex + 左右方向键循环切换，
         每枚页签 aria-controls 到对应 role=tabpanel 的内容容器（判例 HealthCenter.vue:104-119） -->
    <div class="tabs" role="tablist" aria-label="审计视图切换" @keydown="onTabKeydown">
      <button
        v-for="(t, i) in tabs"
        :key="t.id"
        :id="`al-tab-${t.id}`"
        :ref="(el) => setTabRef(el, i)"
        type="button"
        role="tab"
        class="tab"
        :aria-selected="tab === t.id"
        :aria-controls="`al-panel-${t.id}`"
        :tabindex="tab === t.id ? 0 : -1"
        @click="switchTab(t.id)"
      >
        {{ t.label }}
      </button>
    </div>

    <!-- 单卡容器（原型 renderAudit：筛选头 + 页签体同卡）：操作审计 / 登录审计两个页签体共用一张卡
         （页签已提到页面级，卡内只留筛选头与表体） -->
    <div class="mk-card mk-card--fill">
      <!-- 筛选卡片头（关键词 / 时间范围 / 列） -->
      <div class="mk-card__head">
        <div class="mk-filter">
          <!-- 2026-11-07 用户「执行日志叫『状态 全部状态』、审计日志叫『失败动作 不过滤』」：
               这里补一枚真状态筛选，与执行日志同名同项（全部 / 仅成功 / 仅失败）。
               时间范围已上提到页头（它同时管 KPI 与表格）。 -->
          <MkPillSelect
            :model-value="statusFilter"
            label="状态"
            aria-label="按状态筛选"
            :options="statusFilterOptions"
            :active="!!statusFilter"
            @update:model-value="applyStatusFilter"
          />
          <!-- 动作大类（2026-12-02）：仿真操控高频刷屏，先把「系统与安全变更」与
               「仿真操控」分开，避免权限/密钥/账号变更被推进会话挤出首页。 -->
          <MkPillSelect
            v-if="tab === 'operation'"
            :model-value="categoryFilter"
            label="类别"
            aria-label="按动作类别筛选"
            :options="categoryOptions"
            :active="!!categoryFilter"
            @update:model-value="applyCategoryFilter"
          />
          <!-- 动作快筛（2026-10-27 从「筛选」弹层提到主栏）：Carbon 的筛选模式禁止把类别
               收进菜单/下拉——这里原本是一个只装单项的弹层，收起后只剩数字角标。选项仍是
               当前页动作聚合（口径如实写在「全部动作」之后），下钻走 keyword 搜索。 -->
          <MkPillSelect
            v-if="tab === 'operation' && !failedOnly"
            :model-value="activeActionValue"
            label="动作"
            aria-label="按动作筛选"
            :options="actionSelectOptions"
            :active="!!activeActionValue"
            @update:model-value="applyActionFilter"
          />
          <!-- 失败动作下钻（2026-10-27）：替代原先「失败 N + 每个动作一枚胶囊」的常驻行。
               2026-11-09 审计（图 6）：此前「动作」与「失败动作」并排常驻、默认值同为「全部动作」，
               读者分不清两者是 AND 还是 OR，而「状态」里已经有「仅失败」。
               两者过滤的其实是同一字段（都写 keyword 下钻），只是取值域不同——
               失败动作 = 失败记录里的动作名。故改为条件联动：只有状态 = 仅失败时才出现，
               且此时只留这一枚（「动作」让位），默认值改读「全部失败动作」。
               计数只随选项出现；空选项在失败域里读作「全部失败」。 -->
          <MkPillSelect
            v-if="tab === 'operation' && failedOnly && !statsError && failureByAction.length"
            :model-value="failedAction"
            label="失败动作"
            aria-label="按失败动作筛选（状态为仅失败时可用）"
            :options="failureSelectOptions"
            :active="!!failedAction"
            @update:model-value="applyFailureFilter"
          />
          <!-- 筛选总出口（2026-11-11 二轮走查）：时间范围 + 状态 + 动作/失败动作 + 关键词
               任一非默认即出现；清空后由 applyFilters → syncFiltersToRoute 同步 URL。 -->
          <button v-if="isFiltered" type="button" class="mk-link" @click="clearFilters">清空筛选</button>
        </div>
        <div class="mk-card__head-right">
          <!-- 搜索槽位统一（2026-10-15 用户拍板全站列表页）：搜索移到右组首位 -->
          <MkFilterSearch
            v-model="keyword"
            :placeholder="tab === 'login' ? '用户名 / IP' : '关键词'"
            @keydown.enter="applyFilters"
          />
          <!-- 列设置仅操作审计页签有效（登录表 6 列为固定列，不读 colVisible）；
               在登录页签隐藏，避免出现「勾选无效却写 localStorage 的隐式副作用」 -->
          <MkCols v-if="tab === 'operation'" :col-defs="alColDefs" :storage-key="AL_COLS_KEY" v-model:hidden="hiddenCols" />
        </div>
      </div>

    <!-- 失败统计失败提示（原「失败 TOP」常驻行已撤，统计入口收进 KPI 与失败动作下拉）。
         2026-11-09 审计（图 5）：列表本身也失败时，下方 MkEmptyState 的「重试」已经同时
         重取列表与统计（applyFilters），这里再挂一枚红「重试」就是同屏第二个入口。
         故列表失败时让位，只留下方那一枚；统计单独失败（列表仍在）时才显示本条。
         2026-12-06 全站走查：此前它挂在 .mk-filter 里，读作筛选序列的第 N 枚胶囊，
         而筛选项里没有任何一项叫「失败统计不可用」——同位置的其他页（ApiConfig / 复习积压）
         一律把取数失败的横幅放在卡头之下、表体之上一整行。挪成整行后语义回到「这张表的辅助
         读数坏了」，也不再随筛选 chip 折行漂移。 -->
    <div v-if="statsError && !loadError" class="mk-alert mk-alert--row al-stats-error" role="alert">
      <span class="mk-alert__msg">失败统计不可用</span>
      <button type="button" class="mk-alert__btn" :disabled="statsLoading" @click="fetchStats">{{ statsLoading ? '重试中…' : '重试' }}</button>
    </div>

    <!-- OPS-01：<=900px 横滑提示 + 操作列吸右（MobileTableHint；桌面不占位） -->
    <MobileTableHint v-if="!loadError && !loading && rows.length" />
    <!-- 加载失败错误态 + 重试（role=tabpanel：页签关联，审核 #154） -->
    <MkEmptyState
      v-if="loadError"
      :id="panelId"
      role="alert"
      :aria-labelledby="tabId"
      tone="error"
      title="审计日志加载失败"
      :description="loadError"
      action-text="重试"
      compact
      @action="applyFilters"
    />

    <!-- 加载中骨架 -->
    <!-- 登录表 6 列（时间/用户名/IP/结果/原因/操作），骨架列数与真实表头对齐 -->
    <AdminSkeletonTable v-else-if="loading && !rows.length" :id="panelId" role="tabpanel" :aria-labelledby="tabId" :cols="tab === 'login' ? 6 : 7" :rows="6" flat />

    <!-- 操作审计列表：<template> 使 .mk-table-scroll 与 <Pagination> 成为 .mk-card--fill 的直接
         子元素（不再被 .log-body 多包一层）——表格区 flex:1 接管纵向滚动、表头 sticky 锚在真正的
         滚动体上，分页器随卡片吸底（OPS-01：<=900px 表前给横滑提示、操作列吸右，见 MobileTableHint）。 -->
    <template v-else-if="tab === 'operation' && logs.length">
      <div ref="scrollEl" :id="panelId" role="tabpanel" :aria-labelledby="tabId" class="mk-table-scroll">
        <!-- 固定列宽（2026-10-22 与教学组三表同判例）：动作 / 目标两列在 auto 布局下按当页最长
             内容分宽（动作 262→303px、目标 171→100px），翻页整表跳动；改 fixed + 逐列表头宽度。
             列随 colVisible 增删，固定宽度只作用于当前可见列，隐藏列不参与分配。 -->
        <table class="mk-table mk-table--click mk-table--fixed al-table">
          <thead>
            <tr>
              <th
                v-if="colVisible('time')"
                scope="col"
                class="mk-th--sortable al-c-time"
                :aria-sort="alSortState('createdAt')"
                @click="toggleAlSort('createdAt')"
              ><button type="button" class="mk-th__btn" @click.stop="toggleAlSort('createdAt')">时间<span class="mk-th__caret" aria-hidden="true"></span></button></th>
              <th v-if="colVisible('admin')" scope="col" class="al-c-admin">操作者</th>
              <th v-if="colVisible('action')" scope="col" class="al-c-action">动作</th>
              <th v-if="!noTargetTypes && colVisible('tt')" scope="col" class="al-c-tt">目标类型</th>
              <th v-if="colVisible('target')" scope="col" class="al-c-target">目标</th>
              <th
                v-if="colVisible('result')"
                scope="col"
                class="mk-th--sortable al-c-result"
                :aria-sort="alSortState('success')"
                @click="toggleAlSort('success')"
              ><button type="button" class="mk-th__btn" @click.stop="toggleAlSort('success')">结果<span class="mk-th__caret" aria-hidden="true"></span></button></th>
              <th v-if="colVisible('ip')" scope="col" class="al-c-ip">IP</th>
              <!-- 2026-11-09 审计（图 6）：此前是 aria-hidden 的空表头 + 一枚缩小深灰 ▸，
                   看不出这一列是什么、也没有可读名。改为带「详情」表头的操作列，
                   行内一枚真按钮（aria-expanded 指向本行详情区），行点击仍可展开。 -->
              <th scope="col" class="mk-th--right mk-c-act al-c-expand">操作</th>
            </tr>
          </thead>
          <tbody>
            <template v-for="log in logs" :key="log.id">
              <tr
                class="log-tr"
                :class="[log.success ? 'log-tr--ok' : 'log-tr--err', { 'log-tr--open': openId === log.id }]"
                :aria-expanded="openId === log.id"
                :aria-controls="'audit-detail-drawer'"
                aria-haspopup="dialog"
                tabindex="0"
                @click="openId = openId === log.id ? '' : log.id"
                @keydown.enter.prevent="openId = openId === log.id ? '' : log.id"
                @keydown.space.prevent="openId = openId === log.id ? '' : log.id"
              >
                <td v-if="colVisible('time')" class="log-time mono" :title="fmtFull(log.createdAt)">{{ fmtTime(log.createdAt) }}</td>
                <td v-if="colVisible('admin')" class="log-admin" :title="log.adminName || log.adminId || ''">
                  <template v-if="log.adminName">{{ log.adminName }}</template>
                  <template v-else-if="log.adminId">{{ shortId(log.adminId) }}</template>
                  <span v-else class="mk-na">—</span>
                </td>
                <!-- 动作列只给可读语义名；HTTP 方法与原始路径是开发态信息，
                     收进右侧详情抽屉的「请求元数据」，列表不承担接口文档职责。 -->
                <td v-if="colVisible('action')" :title="actionLabelOf(log) || log.action">
                  <span class="log-action">{{ actionLabelOf(log) || actionText(log.action) }}</span>
                </td>
                <td v-if="!noTargetTypes && colVisible('tt')" class="log-tt">
                  <template v-if="log.targetType">{{ targetTypeText(log.targetType) }}</template>
                  <span v-else class="mk-na">—</span>
                </td>
                <td v-if="colVisible('target')" class="log-target mono" :title="targetTitle(log)">
                  <!-- 2026-11-07 用户「目标类型与目标两列都是 —，看不出动了哪个模块」：
                       只有「登记了目标类型」的 id 才是可读对象（用户/会话/插件…）；
                       没登记类型的 id（如探活接口把 provider 名写进 targetId）对外行没有意义，
                       一律回退到请求所属的模块名（由接口路径反推），原始 id 留在悬停里。 -->
                  <button
                    v-if="log.targetType && log.targetId && targetLinkOf(log)"
                    type="button"
                    class="al-target-link al-ellipsis"
                    @click.stop="openTarget(log)"
                  >{{ shortId(log.targetId) }}</button>
                  <span v-else-if="log.targetType && log.targetId" class="al-ellipsis">{{ shortId(log.targetId) }}</span>
                  <span v-else-if="moduleOf(log)" class="log-target-module al-ellipsis">{{ moduleOf(log) }}</span>
                  <span v-else-if="log.targetId" class="al-ellipsis">{{ shortId(log.targetId) }}</span>
                  <span v-else class="mk-na">—</span>
                </td>
                <!-- 结果列一行读完：结果徽章 + HTTP 状态码/耗时（2026-10-27 用户「尽量不换行，
                     做到一行」：这两项原先压在动作格第二行，把整行撑到 65px）。 -->
                <td v-if="colVisible('result')">
                  <div class="log-result-line">
                    <AdminStatusBadge :tone="log.success ? 'success' : 'danger'" :label="log.success ? '成功' : '失败'" />
                    <span v-if="log.statusCode || log.durationMs != null" class="log-result-meta mono" :title="resultMetaTitle(log)">
                      <!-- 2026-11-07 用户「200 240ms 粘在一起像六位数」：状态码深色、耗时浅灰，中间一个圆点 -->
                      <span v-if="log.statusCode" class="log-result-code">{{ log.statusCode }}</span>
                      <span v-if="log.statusCode && log.durationMs != null" class="log-result-sep" aria-hidden="true">·</span>
                      <span v-if="log.durationMs != null" class="log-result-dur">{{ fmtMs(log.durationMs) }}</span>
                    </span>
                  </div>
                </td>
                <td v-if="colVisible('ip')" class="log-ip" :title="log.ip || ''">
                  <span v-if="(log.ip || '').trim()" class="al-ellipsis">{{ ipText(log.ip) }}</span>
                  <span v-else class="mk-na">—</span>
                </td>
                <td class="mk-th--right al-act">
                  <div class="mk-actions">
                    <button
                      type="button"
                      class="mk-link"
                      :aria-expanded="openId === log.id"
                      aria-controls="audit-detail-drawer"
                      :aria-label="`查看这条审计记录的详情（${fmtTime(log.createdAt)}）`"
                      @click.stop="openId = openId === log.id ? '' : log.id"
                    >详情</button>
                  </div>
                </td>
              </tr>
            </template>
          </tbody>
        </table>
      </div>
      <!-- 传统分页（方案 A）：与执行日志同一分页器形态 -->
      <Pagination
        v-model:page="currentPage"
        v-model:pageSize="currentPageSize"
        :total="total"
        :loading="loading"
      />
    </template>

    <!-- 登录审计列表：同操作审计，.mk-table-scroll / Pagination 为 .mk-card--fill 直接子元素 -->
    <template v-else-if="tab === 'login' && attempts.length">
      <div ref="scrollEl" :id="panelId" role="tabpanel" :aria-labelledby="tabId" class="mk-table-scroll">
        <!-- 固定列宽（同上判例）；登录尝试表列少、内容短，固定后翻页也不跳 -->
        <table class="mk-table mk-table--fixed al-login-table">
          <thead>
            <tr>
              <th
                scope="col"
                class="mk-th--sortable al-c-time"
                :aria-sort="alSortState('createdAt')"
                @click="toggleAlSort('createdAt')"
              ><button type="button" class="mk-th__btn" @click.stop="toggleAlSort('createdAt')">时间<span class="mk-th__caret" aria-hidden="true"></span></button></th>
              <th scope="col" class="al-c-admin">用户名</th>
              <th scope="col" class="al-c-ip">IP</th>
              <th
                scope="col"
                class="mk-th--sortable al-c-result"
                :aria-sort="alSortState('success')"
                @click="toggleAlSort('success')"
              ><button type="button" class="mk-th__btn" @click.stop="toggleAlSort('success')">结果<span class="mk-th__caret" aria-hidden="true"></span></button></th>
              <th scope="col" class="al-c-reason">原因</th>
              <th scope="col" class="mk-th--right mk-c-act">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="a in attempts"
              :key="a.id"
              class="log-tr"
              :class="a.success ? 'log-tr--ok' : 'log-tr--err'"
            >
              <td class="log-time mono" :title="fmtFull(a.createdAt)">{{ fmtTime(a.createdAt) }}</td>
              <td class="log-admin" :title="a.username">
                <template v-if="a.username">{{ a.username }}</template>
                <span v-else class="mk-na">—</span>
              </td>
              <td class="log-ip" :title="a.ip || ''">
                <span v-if="(a.ip || '').trim()" class="al-ellipsis">{{ ipText(a.ip) }}</span>
                <span v-else class="mk-na">—</span>
              </td>
              <td><AdminStatusBadge :tone="a.success ? 'success' : 'danger'" :label="a.success ? '成功' : '失败'" /></td>
              <td class="log-reason" :title="a.success ? '' : a.reason || ''">
                <span v-if="a.success" class="mk-na">—</span>
                <template v-else>{{ reasonText(a.reason) }}</template>
              </td>
              <td class="mk-th--right al-act">
                <button
                  v-if="a.success && a.username"
                  type="button"
                  class="mk-link"
                  @click="goSessions(a.username)"
                >查看会话</button>
                <button
                  v-else-if="a.username"
                  type="button"
                  class="mk-link"
                  @click="searchUsername(a.username)"
                >查该用户名</button>
                <span v-else class="mk-na">—</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <!-- 传统分页（方案 A）：与执行日志同一分页器形态 -->
      <Pagination
        v-model:page="currentPage"
        v-model:pageSize="currentPageSize"
        :total="total"
        :loading="loading"
      />
    </template>

    <!-- 空态：一句事实 + 一个出口 -->
    <MkEmptyState
      v-else
      :id="panelId"
      role="tabpanel"
      :aria-labelledby="tabId"
      min
      :title="isFiltered ? (tab === 'login' ? '当前筛选无登录记录' : '当前筛选无审计记录') : tab === 'login' ? '暂无登录审计' : '暂无审计记录'"
      :description="emptyDescription"
      :action-text="emptyActionText"
      @action="emptyAction"
    >
      <template #icon>
        <KeyRound v-if="tab === 'login'" :size="24" :stroke-width="1.5" />
        <Lock v-else :size="24" :stroke-width="1.5" />
      </template>
    </MkEmptyState>
    </div>

    <!-- 详情统一右侧抽屉（2026-12-01）：不再在表格里展开整行原始 JSON。
         原始请求 / 变更前后都在抽屉内，表格主干保持一行一条记录。 -->
    <AdminDetailDrawer
      v-if="activeLog"
      id="audit-detail-drawer"
      :title="drawerTitle"
      :aria-label="`审计记录详情：${drawerTitle}`"
      @close="openId = ''"
    >
      <template #eyebrow>
        <AdminStatusBadge
          :tone="activeLog.success ? 'success' : 'danger'"
          :label="activeLog.success ? '成功' : '失败'"
          dot
        />
        <span class="al-drawer__kind">{{ activeLog.targetType ? targetTypeText(activeLog.targetType) : '审计记录' }}</span>
      </template>
      <template #subtitle>
        <span class="mono-id">{{ activeLog.id }}</span>
        <span aria-hidden="true">·</span>
        <span>{{ fmtFull(activeLog.createdAt) }}</span>
      </template>

      <!-- 事实条：与执行抽屉共用 .mk-facts--wide（2026-12-09 抽屉审计）。
           两处原先各写一套 repeat(auto-fit, minmax(Npx))，N 已经漂移（128 / 120），
           同一个设计意图在两张抽屉里给出不同的列数。 -->
      <dl class="mk-facts mk-facts--wide al-drawer__facts">
        <div>
          <dt>操作者</dt>
          <dd>{{ activeLog.adminName || (activeLog.adminId ? shortId(activeLog.adminId) : '—') }}</dd>
        </div>
        <div>
          <dt>目标</dt>
          <!-- 目标 ID 是这一条审计「动了谁」的唯一线索（2026-12-09 抽屉审计）：
               原先短 ID + 截断且没有 title，长 ID 只剩前几位，页脚还挂着一枚「复制目标 ID」
               ——复制入口和它要复制的值在两个位置。现在值本身带完整 title，
               复制就挂在值旁边（与执行抽屉 Trace ID 同一形态）。 -->
          <dd class="mono-id al-drawer__id" :title="activeLog.targetId || undefined">
            <span>{{ activeLog.targetId ? shortId(activeLog.targetId) : '—' }}</span>
            <button
              v-if="activeLog.targetId"
              type="button"
              class="al-drawer__copy"
              aria-label="复制目标 ID"
              title="复制目标 ID"
              @click="copyText(String(activeLog.targetId), '目标 ID')"
            ><Copy :size="14" :stroke-width="1.75" /></button>
          </dd>
        </div>
        <div>
          <dt>HTTP</dt>
          <dd class="mono-id">{{ activeLog.statusCode || '—' }}</dd>
        </div>
        <div>
          <dt>耗时</dt>
          <dd class="num-tabular">{{ activeLog.durationMs != null ? fmtMs(activeLog.durationMs) : '—' }}</dd>
        </div>
        <div>
          <dt>IP</dt>
          <dd class="mono-id" :title="activeLog.ip || undefined">{{ (activeLog.ip || '').trim() ? ipText(activeLog.ip) : '—' }}</dd>
        </div>
        <div v-if="activeLog.traceId">
          <dt>Trace</dt>
          <dd class="mono-id al-drawer__id" :title="activeLog.traceId">
            <span>{{ activeLog.traceId }}</span>
            <button
              type="button"
              class="al-drawer__copy"
              aria-label="复制 Trace ID"
              title="复制 Trace ID"
              @click="copyText(activeLog.traceId, 'Trace ID')"
            ><Copy :size="14" :stroke-width="1.75" /></button>
          </dd>
        </div>
      </dl>

      <details class="al-drawer__meta">
        <summary>请求元数据</summary>
        <dl>
          <dt>接口</dt>
          <dd class="mono-id">{{ activeLog.method }} {{ activeLog.path }}</dd>
          <dt>User-Agent</dt>
          <dd class="mono-id">{{ activeLog.userAgent || '—' }}</dd>
        </dl>
      </details>

      <section v-if="activeLog.requestJson" class="al-drawer__section">
        <div class="al-drawer__label-row">
          <span class="al-drawer__label">请求</span>
          <button type="button" class="mk-link" @click="copyText(prettyPayload(activeLog.requestJson), '请求内容')">复制</button>
        </div>
        <pre class="code-block">{{ prettyPayload(activeLog.requestJson) }}</pre>
      </section>
      <section v-if="activeLog.beforeJson" class="al-drawer__section">
        <div class="al-drawer__label-row">
          <span class="al-drawer__label">变更前</span>
          <button type="button" class="mk-link" @click="copyText(prettyPayload(activeLog.beforeJson), '变更前内容')">复制</button>
        </div>
        <pre class="code-block">{{ prettyPayload(activeLog.beforeJson) }}</pre>
      </section>
      <section v-if="activeLog.afterJson" class="al-drawer__section">
        <div class="al-drawer__label-row">
          <span class="al-drawer__label">变更后</span>
          <button type="button" class="mk-link" @click="copyText(prettyPayload(activeLog.afterJson), '变更后内容')">复制</button>
        </div>
        <pre class="code-block">{{ prettyPayload(activeLog.afterJson) }}</pre>
      </section>
      <p v-if="!activeLog.requestJson && !activeLog.beforeJson && !activeLog.afterJson" class="al-drawer__empty">无请求内容记录。</p>

      <template #footer>
        <button
          v-if="execLogHref"
          type="button"
          class="mk-btn mk-btn--ghost mk-btn--sm"
          :title="activeLog.traceId ? '按同一次请求的 trace 跳到执行日志' : '按该虚拟会话跳到执行日志'"
          @click="router.push(execLogHref)"
        >查看关联执行日志 →</button>
        <!-- 2026-12-09 抽屉审计：底栏不再放「复制目标 ID」——它复制的值在事实条里，
             复制入口已跟着值走（同执行抽屉的 Trace ID）。关闭也只留页头 ✕。 -->
      </template>
    </AdminDetailDrawer>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { Copy, KeyRound, Lock } from 'lucide-vue-next'
import { useRoute, useRouter } from 'vue-router'
import { adminAuditApi, type AuditLogQuery } from '@/api/adminApi'
import { errMsg, shortId, liveRefreshSeq } from './live'
import { appTimeZoneNote, formatAppDateTime } from './appClock'
import { prettyPayload } from './payload-format'
import MkPageHead from '@/components/mk/MkPageHead.vue'
import AdminKpiStrip from '@/components/admin/AdminKpiStrip.vue'
import AdminStatusBadge from '@/components/admin/AdminStatusBadge.vue'
import AdminDetailDrawer from '@/components/admin/AdminDetailDrawer.vue'
import { useEscape } from './useEscape'
import { detailPathOf } from './admin-shell/detailPaths'
import Pagination from './Pagination.vue'
import MkFilterSearch from '@/components/mk/MkFilterSearch.vue'
import MkPillSelect from '@/components/mk/MkPillSelect.vue'
import MkKpi from '@/components/mk/MkKpi.vue'
import MkEmptyState from '@/components/mk/MkEmptyState.vue'
import MobileTableHint from './MobileTableHint.vue'
import AdminSkeletonTable from './SkeletonTable.vue'
import { useIsNarrow } from './useIsNarrow'
import MkCols from '@/components/mk/MkCols.vue'
import { actionText, targetTypeText, ipText, pathActionText } from './statusText'
import { formatPct } from './costFormat'
import { toast } from '@/utils/toast'
import { useTableSort } from './useTableSort'

/** admin_audit_logs 行（与后端 Prisma 模型一致） */
interface AuditLogRow {
  id: string
  adminId?: string | null
  adminName?: string | null
  action: string
  targetType?: string | null
  targetId?: string | null
  beforeJson?: string | null
  afterJson?: string | null
  requestJson?: string | null
  method: string
  path: string
  statusCode: number
  success: boolean
  ip?: string | null
  userAgent?: string | null
  durationMs?: number | null
  /** 请求级 trace（ACP X-Trace-Id）：跳执行日志同一次调用 */
  traceId?: string | null
  createdAt: string
}

/** login_attempts 行（与后端 Prisma 模型一致） */
interface LoginAttemptRow {
  id: string
  scope: string
  username: string
  ip?: string | null
  success: boolean
  reason?: string | null
  createdAt: string
}

/** HTTP 方法（API 类动作显示彩色方法徽标）；非 API 动作（如「删除虚拟学习者」）返回空串 */
function methodOf(log: AuditLogRow): string {
  const m = (log.method || '').trim().toUpperCase()
  return /^(GET|POST|PUT|PATCH|DELETE|OPTIONS|HEAD)$/.test(m) ? m : ''
}

/**
 * 动作列展示（P2-16）：语义名优先；老数据（action 存原始串）按 path 兜底映射。
 * 2026-10-24 用户走查：规则没覆盖的接口会把 `/api/admin/...` 整条印在列表里（如卡库 clone）。
 * 未命中的接口按「HTTP 方法 + 模块名」兜底（新增 / 修改 / 删除 / 查看 + 模块），
 * 仍无法反推模块时才写「管理操作」——完整方法与路径留在单元格悬停和展开区的请求原文里，
 * 列表不承担接口文档的职责。
 */
const RAW_ACTION_FALLBACK = '管理操作'
const VERB_BY_METHOD: Record<string, string> = {
  POST: '新增',
  PUT: '修改',
  PATCH: '修改',
  DELETE: '删除',
  GET: '查看'
}
function actionLabelOf(log: AuditLogRow): string {
  const mapped = actionText(log.action)
  if (mapped !== log.action) return mapped
  const byPath = pathActionText(log.path, log.method)
  if (byPath) return byPath
  /* 2026-12-03 用户走查：未收录的接口此前一律写「管理操作」，同一列表里几十行看不出
     是新增、修改还是删除。规则没覆盖时按「HTTP 方法 + 模块名」给出最小可读语义；
     模块名仍反推不出（/mystery 这类）才回退「管理操作」，不编造对象。 */
  const verb = VERB_BY_METHOD[methodOf(log)]
  const module = moduleOf(log)
  if (verb && module) return `${verb}${module}`
  const raw = `${log.action || ''} ${log.path || ''}`
  return /\/api\//.test(raw) || String(log.action || '').startsWith('/') ? RAW_ACTION_FALLBACK : log.action || log.path || mapped
}

/**
 * 请求所属模块（2026-11-07 用户「目标类型 —、目标 —，看不出改了哪个模块」）。
 * 审计行只记 targetType/targetId；大量自动化接口（探活、拉模型、配置保存）两个字段都为空，
 * 于是连着两列白卷。这里用接口路径的稳定前缀反推模块名——它不编数据，只把路径说成人话：
 * 取 `/api/admin/<segment>` 与侧栏同名（`/api/admin/api-config` → 接入配置）。
 */
const PATH_MODULE_TEXT: Record<string, string> = {
  'api-config': '接入配置',
  'model-providers': '模型供应商',
  'infra-models': '基础模型',
  plugins: '插件',
  'health-center': '健康中心',
  skills: 'Skill 目录',
  'skill-model-configs': 'Skill 模型配置',
  'field-routings': '字段路由',
  'agent-prompts': 'Prompt 管理',
  'prompt-ops': 'Prompt 评测',
  'prompt-lab': 'Prompt 实验台',
  'runtime-definitions': '运行时定义',
  users: '用户账号',
  sessions: '会话',
  'session-console': '运行详情',
  announcements: '公告',
  notifications: '站内通知',
  mcp: 'MCP 服务',
  'virtual-learners': '虚拟学习者',
  'goal-conversations': '目标对话',
  'learning-content': '学习内容',
  'profile-learner-models': '学习者模型',
  'token-cost': '成本分析',
  'memory-review': '复习积压',
  'memory-traces': '记忆链路',
  'content-review': '内容审核',
  presets: '预置库',
  'session-audits': '会话评审',
  'model-registry': '模型目录',
  achievements: '成就',
  feedback: '反馈',
  export: '数据导出',
  'batch-experiments': '批量实验',
  glossary: '术语表',
}
/** 路径 → 模块名；非 /api/admin/... 的请求返回空串（不猜） */
function moduleOf(log: AuditLogRow): string {
  const path = String(log.path || '').split('?')[0]
  const m = /^\/api\/admin\/([^/]+)/.exec(path)
  if (!m) return ''
  return PATH_MODULE_TEXT[m[1]] || ''
}
/** 目标列悬停：登记了 targetId 就露全 id；否则说明这行的目标是接口本身 */
function targetTitle(log: AuditLogRow): string {
  if (log.targetType && log.targetId) return log.targetId
  const mod = moduleOf(log)
  if (mod) return log.targetId ? `${mod} · ${log.targetId}` : `${mod}（该操作没有登记具体对象）`
  return log.targetId || ''
}

/* —— 动作快筛（2026-10-05 重设计）：当前页动作聚合 → keyword 下钻 ——
   刷屏根因是自动化调用与人工操作混排（「推进虚拟会话」单动作可占当前页 70%）；
   给动作维度一个免打字的入口。下钻词取 path 稳定尾段（/wrapup /restart 这类）：
   同资源前缀（/api/admin/virtual-learners）区分不了动作，尾段（或语义键）才能。 */
interface ActionOption {
  /** 选项唯一键：METHOD·语义名（语义动作为 语义名） */
  value: string
  label: string
  /** 写入 keyword 的下钻词：语义键或 /尾段（uuid 结尾取前一段） */
  keyword: string
  count: number
  /** HTTP 方法：仅用于同语义名（如三个「管理操作」）时消歧 */
  method?: string
}
function pathDrillKeyword(path: string): string {
  const segs = path.split('?')[0].split('/').filter(Boolean)
  if (!segs.length) return ''
  const last = segs[segs.length - 1]
  // 尾段是动态 id（uuid / 纯数字）时取前一段，避免搜到不可复现的个体 id
  return /^[0-9a-f-]{16,}$|^\d+$/.test(last) ? `/${segs[segs.length - 2] ?? last}` : `/${last}`
}
const actionOptions = computed<ActionOption[]>(() => {
  if (tab.value !== 'operation') return []
  const map = new Map<string, ActionOption>()
  for (const log of logs.value) {
    const method = methodOf(log)
    const label = actionLabelOf(log)
    const key = method ? `${method}·${label}` : label
    let opt = map.get(key)
    if (!opt) {
      const kw = method
        ? pathDrillKeyword(log.path || '')
        : String(log.action || label)
      // label 兜底截断：语义映射未覆盖的原始 path 长达 60+ 字符，select option 撑爆卡头
      const shown = label.length > 26 ? `${label.slice(0, 26)}…` : label
      opt = { value: key, label: shown, keyword: kw, count: 0, method }
      map.set(key, opt)
    }
    opt.count++
  }
  /* 同一语义动作可能由多个 HTTP 方法触发（实测「管理操作」拆成 25 / 8 / 4 三项，
     下拉里三行同名，选哪个全靠猜）。只在重名时补方法后缀，不干扰唯一动作。 */
  const labelCount = new Map<string, number>()
  for (const opt of map.values()) labelCount.set(opt.label, (labelCount.get(opt.label) || 0) + 1)
  for (const opt of map.values()) {
    if (opt.method && (labelCount.get(opt.label) || 0) > 1) opt.label = `${opt.label}（${opt.method}）`
  }
  return [...map.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
})
/** 下拉选中态由 keyword 单源推导：keyword 恰好等于某动作的下钻词时高亮该动作，
    手动改搜索框 / 从失败动作下拉选一项后自动回落「全部动作」，不出现两处筛选各说各话 */
const activeActionValue = computed(
  () => actionOptions.value.find((a) => a.keyword && keyword.value.trim() === a.keyword)?.value ?? ''
)
/** 胶囊下拉的选项：计数是当前页 30 行的聚合口径（非全量 TOP），随 label 一起显示。
    2026-12-11 字体/文案走查：前缀已写「动作」，默认值不再复读「全部动作」。 */
const actionSelectOptions = computed(() => [
  { value: '', label: '全部' },
  ...actionOptions.value.map((a) => ({ value: a.value, label: `${a.label} ${a.count}` })),
])
function applyActionFilter(value: string) {
  const opt = actionOptions.value.find((a) => a.value === value)
  keyword.value = opt?.keyword ?? ''
  void applyFilters()
}

const tabs = [
  { id: 'operation', label: '操作审计' },
  { id: 'login', label: '登录审计' },
] as const
type TabId = (typeof tabs)[number]['id']

const tab = ref<TabId>('operation')
const keyword = ref('')
const timeRange = ref<'today' | 'yesterday' | 'week' | 'month' | 'all'>('all')

/** 页签 panel 关联（审核 #154）：id/aria-controls 成对，面板随当前页签取同名 id */
const panelId = computed(() => `al-panel-${tab.value}`)
const tabId = computed(() => `al-tab-${tab.value}`)

/* 深链：?tab=login 直达登录审计（会话安全页「审计日志 · 登录审计 →」跳入） */
const route = useRoute()
const router = useRouter()
if (route.query.tab === 'login') tab.value = 'login'

const logs = ref<AuditLogRow[]>([])
const attempts = ref<LoginAttemptRow[]>([])
const total = ref(0)
/** 状态筛选（2026-11-07 与执行日志统一为「全部 / 仅成功 / 仅失败」）。
    此前只有「失败域」（failedOnly 布尔），没有「仅成功」；现在一个状态值同时表达三档，
    failedOnly 变成它的派生读法（KPI 卡、失败域提示、stats 都还按失败域语义消费）。 */
const statusFilter = ref<'' | 'ok' | 'err'>('')
const failedOnly = computed(() => statusFilter.value === 'err')
/** 状态下拉选项：与执行日志同名同项（计数只在失败侧有权威读数，成功侧不编数字） */
const statusFilterOptions = computed(() => [
  { value: '', label: '全部' },
  { value: 'ok', label: '仅成功' },
  { value: 'err', label: !statsError.value && failedCount.value > 0 ? `仅失败（${failedCount.value}）` : '仅失败' }
])
function applyStatusFilter(v: string) {
  statusFilter.value = v === 'ok' || v === 'err' ? v : ''
  if (statusFilter.value !== 'err') failedAction.value = ''
  keyword.value = ''
  void applyFilters()
}
/** 动作大类：系统/安全变更与仿真操控分开（后端 category 过滤 path 前缀） */
const categoryFilter = ref<'' | 'system' | 'simulation'>('')
const categoryOptions = [
  { value: '', label: '全部' },
  { value: 'system', label: '系统与安全' },
  { value: 'simulation', label: '仿真操控' },
] as const
function applyCategoryFilter(v: string) {
  categoryFilter.value = v === 'system' || v === 'simulation' ? v : ''
  void applyFilters()
}
const failedAction = ref('')
/** P2-16：失败按动作聚合 TOP（后端 /stats 返回），作为「失败动作」下拉的下钻入口 */
const failureByAction = ref<Array<{ action: string; count: number }>>([])
/** 窗口失败条数（后端 /stats 的 failed；与失败动作聚合同一次响应） */
const failedCount = ref(0)
/** /stats 失败时单独标记：空聚合既可能表示「没有失败动作」，也可能表示统计不可用，
    不区分会让用户把请求故障误读为无失败；该状态在卡头失败统计条提供说明与重试 */
const statsError = ref('')
const statsLoading = ref(false)
/** KPI：失败率与失败动作读数（统计失败时模板显示 —，不把 0 冒充结论） */
const failedRate = computed(() =>
  total.value > 0 ? formatPct((failedCount.value / total.value) * 100) : '—'
)
/** 失败动作下拉：空值 = 不按动作下钻。状态档已由「状态」下拉表达，这里只说动作维度。
    2026-11-09 审计（图 6）：空值文案曾改「全部失败动作」以与「动作」下拉区分；
    2026-12-11 字体/文案走查：两枚下拉都已带可见前缀（动作 / 失败动作），
    默认值统一回「全部」，不再读成「失败动作 全部失败动作」。 */
const failureSelectOptions = computed(() => [
  { value: '', label: '全部' },
  ...failureByAction.value.map((f) => ({
    value: f.action,
    label: `${failureLabel(f.action)} ${f.count}`,
  })),
])
/** 当前页（1 基）；筛选/tab/每页条数变化回第 1 页 */
const page = ref(1)
/** 每页条数（与执行日志同一分页器形态：15/30/50/100，默认 30） */
const pageSize = ref(30)
const loading = ref(false)
const loadError = ref('')
const openId = ref('')
/** 当前详情记录：只从操作审计行取；登录审计没有请求负载，不参与抽屉 */
const activeLog = computed(() => logs.value.find((log) => log.id === openId.value) || null)
const drawerTitle = computed(() => (activeLog.value ? actionLabelOf(activeLog.value) : '审计记录详情'))
/** 审计 → 执行日志：优先 trace（同一次请求），无 trace 时用会话 id（虚拟会话推进类动作） */
const execLogHref = computed(() => {
  const log = activeLog.value
  if (!log) return ''
  if (log.traceId) return `/admin/execution-logs?trace=${encodeURIComponent(log.traceId)}`
  if (log.targetType === 'virtual-session' && log.targetId) {
    return `/admin/execution-logs?session=${encodeURIComponent(log.targetId)}`
  }
  return ''
})
useEscape(() => !!activeLog.value, () => { openId.value = '' })
/** 表格纵向滚动体（.mk-card--fill 的直接子元素）；翻页后回顶要滚它而非 window */
const scrollEl = ref<HTMLElement | null>(null)

/* 服务端排序：白名单 createdAt / success（operation / login 两个 tab 共用），默认时间倒序。
   排序在后端执行（不使用 sortRows）；变更回第 1 页重查，状态 localStorage 记忆。 */
const {
  sortKey: alSortKey,
  sortDir: alSortDir,
  toggle: toggleAlSort,
  sortState: alSortState,
} = useTableSort({
  keys: ['createdAt', 'success'],
  defaultKey: 'createdAt',
  defaultDir: 'desc',
  storageKey: 'wf_audit_logs_sort'
})

const rows = computed(() => (tab.value === 'operation' ? logs.value : attempts.value))

/** 目标类型列语义（P3）：当前页全部记录未写入 targetType 时隐藏该列（表头/行/网格同步），
    后端补录该字段后自动恢复显示；title 悬停说明列含义 */
const noTargetTypes = computed(() => logs.value.length > 0 && logs.value.every((l) => !l.targetType))

/* D3 表格增强：列显隐（持久化 / 点击外部与 Esc 关闭由共享 MkCols 组件承担） */
const AL_COLS_KEY = 'wf_audit_hidden_cols'
const alColDefs = [
  { key: 'time', label: '时间' },
  { key: 'admin', label: '操作者' },
  { key: 'action', label: '动作' },
  { key: 'tt', label: '目标类型' },
  { key: 'target', label: '目标' },
  { key: 'result', label: '结果' },
  { key: 'ip', label: 'IP' },
] as const
const hiddenCols = ref<Set<string>>(new Set())
/* 窄屏（≤720）：目标类型/目标/IP 次要列随 useIsNarrow 隐藏（th/td 统一走 colVisible），
   时间/操作者/动作/结果可完整放下，免 8 列横向滚动；行详情信息不丢 */
const isNarrow = useIsNarrow()
const MOBILE_HIDDEN_AL = new Set(['tt', 'target', 'ip'])
const colVisible = (key: string) => !hiddenCols.value.has(key) && !(isNarrow.value && MOBILE_HIDDEN_AL.has(key))

/* 传统分页（方案 A）：页码器 v-model 桥接；翻页 = 整页替换（replace） */
const currentPage = computed({
  get: () => page.value,
  set: (p: number) => {
    void goPage(p)
  }
})
const currentPageSize = computed({
  get: () => pageSize.value,
  set: (s: number) => {
    if (s === pageSize.value) return
    pageSize.value = s
    /* 每页条数变更：回第 1 页 + 按新 pageSize 重查 */
    void applyFilters()
  }
})

function buildParams(nextPage: number, scopeOverride?: typeof tab.value): AuditLogQuery {
  return {
    page: nextPage,
    limit: pageSize.value,
    scope: scopeOverride ?? tab.value,
    keyword: keyword.value.trim() || undefined,
    timeRange: timeRange.value === 'all' ? undefined : timeRange.value,
    sort: (alSortKey.value || undefined) as AuditLogQuery['sort'],
    order: alSortDir.value,
    /* 状态筛选（全部 / 仅成功 / 仅失败）：后端 parseSuccess 白名单 true/false */
    success: statusFilter.value === 'err' ? false : statusFilter.value === 'ok' ? true : undefined,
    category: categoryFilter.value || undefined,
    /* 失败动作下钻：服务端按归一化动作匹配（动态 id 折叠成 :id，前后缀匹配原始行） */
    action: failedAction.value || undefined,
  }
}

/** 拉取指定页并整体替换列表（total 来自后端 pagination.total，驱动页码器）。
    竞态守卫：seq 代际号 last-wins 丢弃过期响应；写入目标按「发起时」的 tab 固定，
    防止快速切 tab 后旧响应把操作审计写进登录审计（或反之） */
let fetchSeq = 0
/** 返回本次请求的代际号：调用方（applyFilters）据此判断 loading 熄灭时是否仍是当代请求 */
async function fetchPage(nextPage: number): Promise<number> {
  const seq = ++fetchSeq
  const scope = tab.value
  try {
    const res = await adminAuditApi.getAuditLogs(buildParams(nextPage, scope))
    const data = res.data?.data ?? {}
    const list = (scope === 'operation' ? data.logs : data.attempts) ?? []
    if (seq !== fetchSeq) return seq // 已有更新的请求在途/完成：丢弃本次过期响应
    if (scope === 'operation') {
      logs.value = list
    } else {
      attempts.value = list
    }
    const pagination = data.pagination
    if (pagination && typeof pagination.total === 'number') total.value = pagination.total
    page.value = nextPage
    loadError.value = ''
  } catch (e) {
    if (seq === fetchSeq) {
      // 翻页失败若保留上一页行，界面与「导出本页」会把旧记录冒充为目标页数据，故清空失败页行。
      if (scope === 'operation') logs.value = []
      else attempts.value = []
      loadError.value = errMsg(e)
    }
  }
  return seq
}

async function goPage(p: number) {
  if (p < 1 || p === page.value) return
  page.value = p
  syncFiltersToRoute()
  await fetchPage(p)
  /* 翻页替换列表后滚动回顶部：滚真正的滚动体（.mk-table-scroll），而非 window——
     本页是 .mk-page--fill 应用式布局，window 不滚，滚的是卡片内表格区。
     直接置 scrollTop（jsdom 无 scrollTo 实现，且语义等价） */
  if (scrollEl.value) scrollEl.value.scrollTop = 0
}

/* stats 独立代际号：applyFilters 并行发起列表与统计，慢的旧 stats 响应
   不得覆盖新筛选的结果（与 fetchPage 同款 last-wins 守卫） */
let statsSeq = 0
async function fetchStats() {
  const seq = ++statsSeq
  statsLoading.value = true
  statsError.value = ''
  try {
    const res = await adminAuditApi.getAuditStats(buildParams(1))
    if (seq !== statsSeq) return // 已有更新的统计请求在途/完成：丢弃过期响应
    const stats = res.data?.data?.stats
    if (stats) {
      total.value = typeof stats.total === 'number' ? stats.total : total.value
      failedCount.value = typeof stats.failed === 'number' ? stats.failed : 0
    }
    const byAction = res.data?.data?.failureByAction
    failureByAction.value = Array.isArray(byAction)
      ? byAction.filter((f: { action?: unknown; count?: unknown }) => typeof f?.action === 'string' && Number(f?.count) > 0)
      : []
  } catch (e) {
    if (seq !== statsSeq) return
    // 统计失败不能伪装成零失败动作，否则用户会把不可用误读为「没有失败」。
    statsError.value = errMsg(e)
  } finally {
    if (seq === statsSeq) statsLoading.value = false
  }
}

/** 失败聚合项展示名：语义名优先；老数据 action 为 `METHOD /path` → 取 path 兜底映射（已归一化动态 id） */
function failureLabel(action: string): string {
  const mapped = actionText(action)
  if (mapped !== action) return mapped
  const methodMatch = action.match(/^([A-Z]+)\s/)
  const method = methodMatch ? methodMatch[1] : ''
  const path = action.replace(/^[A-Z]+ /, '')
  const byPath = pathActionText(path, method)
  if (byPath) return byPath
  return /\/api\//.test(path) || path.startsWith('/') ? RAW_ACTION_FALLBACK : action
}

/** KPI「失败记录」卡：一键进入/退出失败域。若当前正按某动作下钻，先回到「全部失败」。 */
function toggleFailureOnly() {
  if (failedOnly.value && !failedAction.value) {
    statusFilter.value = ''
  } else {
    statusFilter.value = 'err'
    failedAction.value = ''
  }
  keyword.value = ''
  void applyFilters()
}

/** 失败动作下拉：选动作 = 只看失败 + 精确动作筛选；选空值 = 退出动作下钻。
    此前把动作折成 keyword=/api，选「恢复虚拟会话 4」却列出 30 行（2026-12-12 走查）。 */
function applyFailureFilter(action: string) {
  failedAction.value = action
  if (action) statusFilter.value = 'err'
  keyword.value = ''
  void applyFilters()
}

async function applyFilters() {
  loadError.value = ''
  loading.value = true
  page.value = 1
  /* 已应用关键词快照（2026-11-22 审计 P3）：「清空筛选」/KPI 口径标注 / 空态文案
     曾按输入框实时值判断——打字未回车时表格没筛、按钮却已出现。落定时机 = 发起请求。 */
  appliedKeyword.value = keyword.value.trim()
  syncFiltersToRoute()
  logs.value = []
  attempts.value = []
  openId.value = ''
  /* stats 与列表并行发起：列表返回即渲染（loading 只跟列表走），stats 晚到异步补——
     原串行 await 会让慢 stats 拖住首屏列表 */
  const pageTask = fetchPage(1)
  void fetchStats()
  /* 代际守卫：只有当代请求落地才熄 loading。并发筛选时过期请求先返回不得熄灭
     loading（否则新请求在途、rows 已清空 → 误渲染「当前筛选无审计记录」空态）。 */
  const seq = await pageTask
  if (seq === fetchSeq) loading.value = false
}

function switchTab(id: TabId) {
  if (tab.value === id) return
  tab.value = id
  /* 不先单独写 tab：applyFilters→syncFiltersToRoute 会把 tab 与筛选合成一次 replace。
     此前两次并发 replace 里第二次读的是旧 route.query（没有 tab），把刚写的 tab 又删掉了。 */
  void applyFilters()
}

/* 页签键盘契约（审核 #154）：roving tabindex（仅选中项可 Tab 进入）+ 左右方向键循环切换并移动焦点，
   兑现 role=tablist/role=tab 的 ARIA tabs 语义（判例 HealthCenter.vue:471-490） */
const tabEls = ref<(HTMLButtonElement | null)[]>([])
function setTabRef(el: unknown, i: number) {
  tabEls.value[i] = (el as HTMLButtonElement) || null
}
function onTabKeydown(e: KeyboardEvent) {
  const keys = ['ArrowRight', 'ArrowLeft', 'Home', 'End']
  if (!keys.includes(e.key)) return
  const n = tabs.length
  const cur = tabs.findIndex((t) => t.id === tab.value)
  const from = cur >= 0 ? cur : 0
  let next = from
  if (e.key === 'ArrowRight') next = (from + 1) % n
  else if (e.key === 'ArrowLeft') next = (from - 1 + n) % n
  else if (e.key === 'Home') next = 0
  else next = n - 1
  e.preventDefault()
  switchTab(tabs[next].id)
  void nextTick(() => tabEls.value[next]?.focus())
}

/** 刷新当前页（审核 #153）：保留页码与列表，只重取数据；不闪骨架、不回第 1 页 */
async function refreshPage() {
  loadError.value = ''
  loading.value = true
  const seq = await fetchPage(page.value)
  void fetchStats()
  if (seq === fetchSeq) loading.value = false
}

/* 排序变更：与筛选同义，回第 1 页重查 */
watch([alSortKey, alSortDir], () => {
  void applyFilters()
})

/* 顶栏刷新：重取当前页（与旧页头钮同一语义，保留页码与列表） */
watch(liveRefreshSeq, () => { void refreshPage() })

const appliedKeyword = ref('')
const isFiltered = computed(
  () => !!appliedKeyword.value || timeRange.value !== 'all' || !!statusFilter.value || !!categoryFilter.value
)
/** KPI 带口径披露（2026-11-22 审计 P2）：stats 与列表同走筛选参数，有筛选时披露口径 */
const statsFilterActive = isFiltered
const statsFilterSummary = computed(() => {
  const parts: string[] = []
  if (appliedKeyword.value) parts.push(`关键词「${appliedKeyword.value}」`)
  if (timeRange.value !== 'all') parts.push(timeRangeLabels[timeRange.value])
  if (statusFilter.value === 'ok') parts.push('仅成功')
  if (statusFilter.value === 'err') parts.push('仅失败')
  if (categoryFilter.value === 'system') parts.push('系统与安全')
  if (categoryFilter.value === 'simulation') parts.push('仿真操控')
  return parts.join(' · ') || '当前筛选'
})
function clearFilters() {
  keyword.value = ''
  timeRange.value = 'all'
  statusFilter.value = ''
  categoryFilter.value = ''
  failedAction.value = ''
  void applyFilters()
}
/** 空态出口：有筛选 → 清筛选；默认「全部」为空则没有更宽的时间窗可放 */
const emptyActionText = computed(() => (isFiltered.value ? '清除筛选' : ''))
function emptyAction() {
  if (isFiltered.value) clearFilters()
}

/** 目标对象可点：用户 / 会话走二级页深链（AdminShell + router/adminRoutes 的路径契约），其余类型保持纯文本 */
function targetLinkOf(log: AuditLogRow): string {
  const t = String(log.targetType || '').toLowerCase()
  return t === 'user' || t === 'session' ? t : ''
}
function openTarget(log: AuditLogRow) {
  const t = targetLinkOf(log)
  const id = String(log.targetId || '')
  if (!t || !id) return
  const view = t === 'user' ? 'user' : 'session-real'
  const scene = t === 'user' ? 'people' : 'teaching-sessions'
  void router.push(detailPathOf(scene, view, id))
}
/** 登录失败/锁定行：按该用户名重查 */
function searchUsername(username: string) {
  keyword.value = username
  void applyFilters()
}

const TIME_RANGES = ['today', 'yesterday', 'week', 'month', 'all'] as const
const timeRangeLabels = { today: '今天', yesterday: '昨天', week: '近 7 天', month: '近 30 天', all: '全部' } as const
/** 胶囊内嵌下拉的选项形态（顺序即下拉顺序，默认「全部」在最前） */
const timeRangeOptions = (['all', 'today', 'yesterday', 'week', 'month'] as const).map(
  (value) => ({ value, label: timeRangeLabels[value] })
)

/* ===== 筛选 / 页码 ↔ URL（2026-10-24）=====
   此前只有 ?tab=login 入 URL，关键词/时间/失败下钻/页码切场景或返回即复位；
   与执行日志（全量筛选入 URL）同级不同规则。键：q / range / failed / action / page / size，
   缺省值不写（today / 无关键词 / 第 1 页 / 30 条）。 */
/** 本场景的规范路径（侧栏 id → URL 的唯一映射，见 AdminConsole 的 `scene → /admin/${s}`） */
const AUDIT_SCENE_PATH = '/admin/audit-logs'
const AUDIT_FILTER_KEYS = ['q', 'range', 'failed', 'status', 'action', 'category', 'page', 'size'] as const
const AUDIT_SIZES = [15, 30, 50, 100] as const
function readFiltersFromRoute() {
  tab.value = route.query.tab === 'login' ? 'login' : 'operation'
  keyword.value = typeof route.query.q === 'string' ? route.query.q : ''
  const r = typeof route.query.range === 'string' ? route.query.range : ''
  timeRange.value = (TIME_RANGES as readonly string[]).includes(r) ? (r as typeof timeRange.value) : 'all'
  const st = typeof route.query.status === 'string' ? route.query.status : ''
  /* 老的 ?failed=1 仍认（深链/收藏）；新写法 ?status=ok|err */
  statusFilter.value = st === 'ok' || st === 'err' ? st : route.query.failed === '1' ? 'err' : ''
  const cat = typeof route.query.category === 'string' ? route.query.category : ''
  categoryFilter.value = cat === 'system' || cat === 'simulation' ? cat : ''
  failedAction.value = typeof route.query.action === 'string' ? route.query.action : ''
  const p = Number(route.query.page)
  page.value = Number.isInteger(p) && p > 0 ? p : 1
  const sz = Number(route.query.size)
  pageSize.value = (AUDIT_SIZES as readonly number[]).includes(sz) ? sz : 30
}
function auditFilterSig(): string {
  return [tab.value, keyword.value.trim(), timeRange.value, statusFilter.value, categoryFilter.value, failedAction.value, page.value, pageSize.value].join('|')
}
function syncFiltersToRoute() {
  /* 2026-11-09 走查修复（地址栏停在上一页，必现）：场景切换由 AdminConsole 的 scene watch 异步 push，
     本组件挂在 push 落地之前——此刻 route 仍是上一页，而**不带 path** 的 replace 会以旧 path 解析，
     把在途的 push 顶掉：点侧栏「审计日志」后页面切了、地址栏却还停在 /admin/overview
     （刷新/复制链接/后退全落错页，且上一页的 query 被原样带走）。
     路径还没落到本场景时直接不写回；等用户改筛选时（route 已就位）再写。 */
  if (route.path !== AUDIT_SCENE_PATH) return
  const q = { ...route.query }
  for (const k of AUDIT_FILTER_KEYS) delete q[k]
  if (tab.value === 'login') q.tab = 'login'
  else delete q.tab
  if (keyword.value.trim()) q.q = keyword.value.trim()
  if (timeRange.value !== 'all') q.range = timeRange.value
  if (statusFilter.value === 'err') q.failed = '1'
  if (statusFilter.value === 'ok') q.status = 'ok'
  if (categoryFilter.value) q.category = categoryFilter.value
  if (failedAction.value) q.action = failedAction.value
  if (page.value > 1) q.page = String(page.value)
  if (pageSize.value !== 30) q.size = String(pageSize.value)
  void router.replace({ path: AUDIT_SCENE_PATH, query: q })
}
/* 外部改动（返回/前进/手改地址）才重查：本页写回的同值改动不触发第二笔请求 */
watch(
  () => [route.query.tab, ...AUDIT_FILTER_KEYS.map((k) => route.query[k])].join('|'),
  () => {
    const before = auditFilterSig()
    readFiltersFromRoute()
    if (auditFilterSig() !== before) {
      void fetchPage(page.value)
      void fetchStats()
    }
  }
)

/** 空态说明（2026-11-11）：筛选无结果与「真的没有记录」必须说清区别，
    并给下一步；原先只有「今天」一档有说明，其余时间范围空着。 */
const emptyDescription = computed(() => {
  if (isFiltered.value) {
    const bits: string[] = []
    if (keyword.value.trim()) bits.push(`关键词「${keyword.value.trim()}」`)
    if (statusFilter.value === 'err') bits.push('状态「仅失败」')
    else if (statusFilter.value === 'ok') bits.push('状态「仅成功」')
    if (failedAction.value) bits.push(`失败动作「${failedAction.value}」`)
    if (timeRange.value !== 'all') bits.push(`时间范围「${timeRangeLabels[timeRange.value]}」`)
    return bits.length
      ? `当前筛选（${bits.join(' · ')}）没有匹配的${tab.value === 'login' ? '登录' : '审计'}记录。可放宽时间范围，或清除筛选。`
      : `当前筛选条件下没有匹配的${tab.value === 'login' ? '登录' : '审计'}记录。可清除筛选后重试。`
  }
  if (timeRange.value === 'today') return '今天没有记录。更早的审计可在「全部」时间范围查看。'
  if (timeRange.value === 'all') return '当前时间范围内没有记录。管理员操作与登录尝试发生后会自动记录在这里。'
  return `当前时间范围（${timeRangeLabels[timeRange.value]}）内没有记录。可放宽时间范围。`
})

const REASON_TEXT: Record<string, string> = {
  account_locked: '账户已锁定',
  invalid_credentials: '用户名或密码错误',
  ok: '登录成功',
}
function reasonText(reason: string | null | undefined): string {
  const key = String(reason || '').toLowerCase()
  if (!key) return '—'
  return REASON_TEXT[key] || String(reason)
}

function fmtMs(ms: number) {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`
}

/* 复制（2026-11-11 二轮走查）：目标 ID 与展开区 payload 一键复制。
   与执行日志同款兜底：Clipboard API 失败回退 execCommand，两者都失败必须 toast 明示。 */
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
    toast.error(`没有可复制的${label}`)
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
/** 结果列的紧凑读数在格内只写「200 18ms」；HTTP 口径与完整耗时放 title */
function resultMetaTitle(log: AuditLogRow): string {
  const parts: string[] = []
  if (log.statusCode) parts.push(`HTTP ${log.statusCode}`)
  if (log.durationMs != null) parts.push(fmtMs(log.durationMs))
  return parts.join(' · ')
}
/* 2026-12-21：审计时间改按应用时区（x-server-timezone），与总览/成本/日志/安全同源；页头可见标注。 */
const timeZoneNote = appTimeZoneNote()
function fmtTime(iso?: string | null): string {
  if (!iso) return '—'
  return formatAppDateTime(iso, { seconds: true }) || '—'
}
function fmtFull(iso?: string | null): string {
  return iso ? formatAppDateTime(iso, { seconds: true }) : ''
}
/* 登录审计时间与操作审计同用 fmtTime（两者实现逐字符相同，P3 合并；均始终带日期） */

onMounted(() => {
  readFiltersFromRoute()
  void applyFilters()
})

/** 会话安全深链：?user=用户名 → 只看该用户当前会话（系统设置「会话安全」页签） */
function goSessions(username: string) {
  void router.push({ path: '/admin/system-settings', query: { tab: 'security', user: username } })
}

/** 导出只有系统设置「数据导出」页签一个入口（CSV、最近 2000 条），本页不再自出 JSON */
function goExport() {
  void router.push({ path: '/admin/system-settings', query: { tab: 'export' } })
}
</script>

<style scoped>
/* 固定列宽（2026-10-22 用户「翻页不同页码时候，列宽怎么还在变呢」）：动作/目标两列在
   auto 布局下按当页最长内容分宽，翻页跳动；fixed 后按表头定死，余量按权重摊开。
   2026-12-21 走查（1280 实测）：原列宽把时间/操作者/IP 挤到溢出或截断——时间 150px 实得
   158（内容 126 < 文本 145）、操作者 145px 实得 152（内容 120 < 邮箱 136）、登录 IP 108px
   实得 136/118（`127.0.0.1（本机）` 107）。本页内衬统一 14px（全局 th 12 / td 16 错位 4px），
   按实测重排为合计 1003px；1280 内容区 1026px 摊开后时间/邮箱/本地 IP 都完整可读。
   各列实测文本：时间 145 / 操作者 136 / 动作 130 / 结果 110 / IP 107（+28 内衬）。 */
.al-table th, .al-table td,
.al-login-table th, .al-login-table td { padding-left: 14px; padding-right: 14px; }
.al-c-time { width: 173px; }
.al-c-admin { width: 164px; }
.al-c-action { width: 156px; }
.al-c-tt { width: 80px; }
.al-c-target { width: 91px; }
.al-c-result { width: 137px; }
.al-c-ip { width: 136px; }
.al-c-expand { width: 66px; }
/* 登录原因列可换行（.log-reason），240 够用；余量留给时间 / 用户名 / IP。 */
.al-c-reason { width: 240px; }
/* 登录审计：操作列在 fixed 布局里被挤到 67px，95px 的「查看会话 →」会顶出表格右缘 23px。
   锁定最小宽后由固定布局从其他列回收空间，1920 下不再横向溢出。
   选择器已比全局 .mk-c-act 高一档特异性，无需 !important。 */
.al-login-table .mk-c-act { width: 116px; }
/* 窄于 1280（内容区 < 1026px）时列宽会被压缩：操作者邮箱与 IP 改为换行，不用省略号硬切。 */
@media (max-width: 1279px) {
  .al-table .log-admin,
  .al-login-table .log-admin,
  .al-table .log-ip .al-ellipsis,
  .al-login-table .log-ip .al-ellipsis { white-space: normal; overflow-wrap: anywhere; }
}
/* fixed 档列宽即契约：行内 max-width 会顶出单元格，改成随列收缩 + 省略号 */
.al-table .log-target, .al-table .log-ip { max-width: 100%; overflow: hidden; text-overflow: ellipsis; }
/* 目标列回退的模块名：中文说明，走正文无衬线（父格是 mono） */
.log-target-module { font-family: inherit; color: var(--mk-table-secondary); }
/* td 上的 text-overflow 在表格单元里不生效（2026-10-22 实测仍切字）：内层 span 承担截断 */
.al-ellipsis { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* 目标可点（用户 / 会话）：继承单元格字号，只染字色，不撑行高 */
.al-target-link {
  max-width: 100%;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--mk-blue-text);
  font: inherit;
  font-size: var(--mk-admin-fs-body);
  font-weight: 400;
  text-align: left;
  cursor: pointer;
}
.al-target-link:hover { text-decoration: underline; }

/* 本页无统计带（原型 renderAudit 页头下直接是列表卡，2026-10-02 撤） */

/* ================= 视图切换（原型 .tabs 下划线页签） =================
   2026-10-01 由 mk-pills 胶囊迁入；样式 2026-10-05 CM1 收敛到全局 .tabs/.tab
   （mk-primitives.css），本页不再私持拷贝。 */

/* 加载失败错误态 */

/* 表格容器：全站 mk-table 标准表格（4K 由 shared.css 档位覆盖；窄屏表内横向滚动）。
   卡内内容区（原 .log-body 自绘边框随 mk-card 统一收敛，不再重复描边）。
   2026-10-06：.log-body 包裹层已拆（#139/#140），th nowrap 由 mk-primitives.css 的
   .mk-table th 承担，纵向滚动与表头 sticky 交给 .mk-card--fill > .mk-table-scroll。 */

/* 行状态：失败行左缘 2px 红条 + 结果徽章承担语义，移除整行红底以降低列表视觉噪声 */
.log-tr { cursor: pointer; }
/* 三页收口（2026-12-03）：本表主列是「动作」，第一列时间不再走全局 600。 */
.al-table tbody td:first-child { font-weight: 400; }
.log-tr--err td:first-child { box-shadow: inset 2px 0 0 var(--mk-red); }
.log-tr--open td { background: var(--mk-blue-bg); }

/* 单元格 */
.log-time {
  font-size: var(--mk-admin-fs-body);
  font-weight: 400;
  color: var(--mk-table-secondary);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.log-admin {
  font-size: var(--mk-admin-fs-body);
  color: var(--mk-table-secondary);
  font-weight: 400;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 220px;
}
/* 结果列：结果徽章 + HTTP 状态码/耗时，同排单行 */
.log-result-line { display: flex; align-items: center; gap: 4px; white-space: nowrap; }
.log-result-meta {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--mk-table-secondary);
  font-size: var(--mk-admin-fs-body);
  font-variant-numeric: tabular-nums;
}
/* 动作列：只读语义名，单行截断（完整动作与 HTTP 方法在详情抽屉）。
   2026-12-01：方法徽章移入抽屉，列表不再混入开发态接口信息。 */
.log-action {
  display: inline-block;
  font-size: var(--mk-admin-fs-body);
  font-weight: 600;
  padding: 0;
  background: transparent;
  color: var(--mk-table-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  /* 随单元格收缩：超长动作名用省略号，完整中文动作名见单元格 title */
  max-width: 100%;
}
@media (max-width: 720px) {
  td.log-admin { max-width: 140px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  td .log-action { max-width: 100%; }
}
/* 失败域 KPI 激活态：与教学组 .ts-kpi--on 同构（只改描边，不做位移） */
.al-kpi--on { border-color: var(--mk-blue); }
/* 失败统计横幅（2026-12-06 从筛选行挪出）：外形与内衬全由 .mk-alert 提供，
   本类只负责「在卡头之下占一整行」——左右留出卡头同款 16 内衬，不与表格贴边；
   flex: none 是因为 .mk-card--fill 是列向 flex，横幅不该被拉伸吃掉表格高度。
   原 padding: 2px 8px 是「塞进 chip 序列」时的紧凑值，整行后会把红底衬得过窄。 */
.al-stats-error { flex: none; margin: 10px 16px 0; }
.log-tt {
  font-size: var(--mk-admin-fs-body);
  font-weight: 400;
  color: var(--mk-table-secondary);
  white-space: nowrap;
}
.log-target {
  font-size: var(--mk-admin-fs-body);
  font-weight: 400;
  color: var(--mk-table-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.log-ip {
  font-size: var(--mk-admin-fs-body);
  font-weight: 400;
  color: var(--mk-table-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.log-reason {
  font-size: var(--mk-admin-fs-body);
  font-weight: 400;
  color: var(--mk-table-secondary);
  /* 登录失败原因可能是上游返回的整句英文：允许换行，不再一行硬切（完整值仍在 title） */
  white-space: normal;
  overflow-wrap: anywhere;
  max-width: 320px;
}
/* 详情列（2026-11-09 审计，图 6）：原为 36px 的 aria-hidden 空表头 + 一枚缩小深灰 ▸，
   读者看不出这一列是什么。改为带「详情」表头的操作列，行内主操作按钮与全站列表页
   （.mk-actions > .mk-link）同形。宽度由 .al-c-expand 给出（见上方列宽组），
   按钮文案「详情 / 收起」两字宽一致，列宽不随展开态跳动。 */

/* 详情抽屉（2026-12-01）：事实网格 + 可折叠请求元数据 + 代码负载。
   表格主干不再出现 <pre>；原始 JSON 只在抽屉里读。 */
.al-drawer__kind { font-size: var(--mk-fs-micro); color: var(--mk-muted); font-weight: 600; }
/* 事实条：栅格由 .mk-facts--wide 提供（2026-12-09 抽屉审计），这里只复位 dt/dd 的语义样式 */
.al-drawer__facts { margin: 0; }
.al-drawer__facts div { display: grid; gap: 2px; min-width: 0; }
.al-drawer__facts dt { font-size: var(--mk-fs-micro); color: var(--mk-faint); font-weight: 600; }
.al-drawer__facts dd {
  margin: 0;
  font-size: var(--mk-fs-body);
  font-weight: 600;
  color: var(--mk-ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* 带复制入口的 ID 格（目标 / Trace）：值与按钮一行，值自己省略、按钮不被压 */
.al-drawer__id { display: flex; align-items: center; gap: 5px; min-width: 0; }
.al-drawer__id > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.al-drawer__copy {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: 0;
  border-radius: var(--wf-radius-sm);
  background: transparent;
  color: var(--mk-muted);
  cursor: pointer;
}
.al-drawer__copy:hover { background: var(--mk-surface-3); color: var(--mk-ink); }
.al-drawer__meta {
  border: 0;
  border-top: 1px solid var(--mk-line);
  border-radius: 0;
  padding: 10px 0 0;
  background: transparent;
}
.al-drawer__meta summary {
  cursor: pointer;
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  color: var(--mk-muted);
}
.al-drawer__meta dl {
  margin: 8px 0 0;
  display: grid;
  grid-template-columns: 74px minmax(0, 1fr);
  gap: 4px var(--wf-space-2);
  font-size: var(--mk-fs-micro);
}
.al-drawer__meta dt { color: var(--mk-faint); }
.al-drawer__meta dd { margin: 0; color: var(--mk-ink); overflow-wrap: anywhere; }
.al-drawer__section { display: grid; gap: 5px; }
.al-drawer__label-row { display: flex; align-items: center; justify-content: space-between; gap: var(--wf-space-2); }
.al-drawer__label { font-size: var(--mk-fs-micro); font-weight: 700; letter-spacing: 0.06em; color: var(--mk-faint); }
.al-drawer__empty { margin: 0; font-size: var(--mk-fs-micro); color: var(--mk-faint); }

/* 大屏/4K 适配（全站 mk 体系档位；表格由 shared.css 档位覆盖） */
@media (min-width: 2000px) {
  .log-time,
  .log-target,
  .log-ip { font-size: var(--mk-admin-fs-body); }
  .log-admin { font-size: var(--mk-admin-fs-body); max-width: 300px; }
  .log-action { font-size: var(--mk-admin-fs-body); max-width: 520px; }
  .log-tt,
  .log-reason { font-size: var(--mk-admin-fs-body); }
}
@media (min-width: 2800px) {
  .log-time,
  .log-target,
  .log-ip { font-size: var(--mk-admin-fs-body); }
  .log-admin { font-size: var(--mk-admin-fs-body); max-width: 360px; }
  .log-action { font-size: var(--mk-admin-fs-body); max-width: 640px; }
  .log-tt,
  .log-reason { font-size: var(--mk-admin-fs-body); }
}
@media (min-width: 3600px) {
  .log-time,
  .log-target,
  .log-ip { font-size: var(--mk-admin-fs-body); }
  .log-admin { font-size: var(--mk-admin-fs-body); max-width: 420px; }
  .log-action { font-size: var(--mk-admin-fs-body); max-width: 760px; }
  .log-tt,
  .log-reason { font-size: var(--mk-admin-fs-body); }
}

/* 本页空态撑满主区剩余高度的覆写（P1-1「空态利用」→ 审核 #156 改为 flex:1 + min-height:0）
   已提升为共享口径（styles/mk-primitives.css 的 .mk-card--fill > .mk-empty--min，2026-10-24），
   本页不再重复定义；骨架/错误态/列表分支不带 mk-empty--min，不受影响。 */
</style>
