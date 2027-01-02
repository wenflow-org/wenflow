<template>
  <div class="mk-page mk-page--fill lc-host">
    <!-- 2026-10-04 用户拍板：学习状态从「用户账号」宿主 tab 释放为独立页（/admin/learner-state，
         同 2026-09-29 教学三页拆页先例）；旧深链 /admin/people?tab=state 与 /admin/learner-center、
         /admin/profile-learner-models 由路由/宿主重定向兼容。一屏工作台：观测栏（KPI + 可点置信分段条）
         静态贴顶 + 表格区内滚，首行 530px 入首屏。 -->
    <MkPageHead title="学习状态">
      <template #actions>
        <ScopeSegmentedControl :model-value="liveLearnersScope" :title="BUSINESS_SCOPE_HINT" @update:model-value="setLiveLearnersScope" />
      </template>
    </MkPageHead>
    <!-- 后端学习者域窗口截断口径（2026-10-04 解锁 50→500；2026-10-10 窗口 500→2000，
         有多少加载多少）：只在真截断（total > 已载）时出现并给真实数字，全量加载后整条消失。
         2026-12-09 文案降噪：原句「共 N 位学习者，当前显示前 M 位」把总数说了两遍
         （分页器已有「共 N 条」），此处只报窗口这一件分页器没有的事实。 -->
    <div v-if="learnerTotal != null && learnerTotal > liveLearners.length" class="mk-status mk-status--muted">
      <span class="mk-status__dot"></span>
      <span class="mk-status__meta">仅显示前 {{ liveLearners.length }} 位</span>
    </div>
    <!-- 审核 #17（2026-10-06）：已有旧行时刷新失败此前无任何呈现（loadFailed 要求列表为空），
         页面继续把上次结果当当前值——补一条行内告警 + 重试出口（对照 Feedback.vue 行内告警判例） -->
    <div v-if="refreshFailed" class="mk-alert mk-alert--row" role="alert">
      <span class="mk-alert__msg">快照刷新失败，以下为上次结果。</span>
      <button type="button" class="mk-alert__btn" @click="retryLoad">重试</button>
    </div>

    <!-- 学习状态概览 KPI 带（2026-10-04 用户拍板：按同组形态拆出工作台卡到页级，
         页头/口径条之下、内容卡之上，与记忆复习 KPI 栅格同形同节拍）。
         2026-10-26：读数卡不再随 rows.length 消失：0 行显 0，加载失败显「—」，
         不让「没人」与「没读到」同版面。三张档位卡（需关注 / 观察 / 低置信）可点即筛、
         再点取消，与卡头胶囊组共用同一个 `pill` 状态（同记忆复习「需人工确认」判例）。 -->
    <section class="mk-kpi-grid lc-kpi" aria-label="学习状态概览">
      <MkKpi
        label="学习者"
        :value="kpiValue(learnerTotalText)"
        :hint="learnerKpiHint"
        :title="learnerCountTitle"
        :tone="loadFailed ? 'muted' : ''"
      />
      <MkKpi
        label="需关注"
        :value="kpiValue(riskCount)"
        :title="riskTitle"
        :tone="loadFailed ? 'muted' : riskCount ? 'warn' : ''"
        clickable
        :class="{ 'lc-kpi--on': pill === 'risk' }"
        :aria-pressed="pill === 'risk'"
        @click="togglePill('risk')"
      />
      <!-- 常态档「疲劳=中」原先只活在 pill 里：KPI 带补一张可点的「观察」，删 pill 后这批人不丢 -->
      <MkKpi
        label="观察"
        :value="kpiValue(watchCount)"
        :title="watchTitle"
        :tone="loadFailed ? 'muted' : ''"
        clickable
        :class="{ 'lc-kpi--on': pill === 'watch' }"
        :aria-pressed="pill === 'watch'"
        @click="togglePill('watch')"
      />
      <MkKpi
        label="低置信学习者"
        :value="kpiValue(lowConfCount)"
        :title="lowConfTitle"
        :tone="loadFailed ? 'muted' : lowConfCount ? 'warn' : ''"
        clickable
        :class="{ 'lc-kpi--on': pill === 'lowconf' }"
        :aria-pressed="pill === 'lowconf'"
        @click="togglePill('lowconf')"
      />
      <!-- 「平均置信度」与「数据覆盖率」合并为一张（2026-12-05 走查）：
           两者都是置信度的衍生读数——均值说明「评估准不准」，覆盖率说明「这个均值是基于
           多少人有数据算出来的」（4/13 位 vs 31/76 位时，同一个 60% 的含义完全不同）。
           拆成两张卡时单卡只有 120px 宽，还比其余四页多出一张。现在主值给均值、
           副行给覆盖率，一张卡说完整。 -->
      <MkKpi
        label="平均置信度"
        :value="kpiValue(avgConfText)"
        :value-note="loadFailed ? '' : coverageFractionText"
        :title="loadFailed ? '' : `${avgConfHint}｜覆盖率：${coverageTitle}`"
        :tone="loadFailed ? 'muted' : ''"
      />
    </section>

    <!-- 置信度分布带已退役（2026-10-17 用户走查「学习状态也是」）：五档里当前三档为 0、
         实际只有 2 位有任务的学习者分坐两端，图上只剩两段；「低置信」chip 与可排序的
         「置信」列已覆盖定位需求，平均/低置信口径留在 KPI 卡。 -->

    <!-- 发送成功的结果条：给这一趟一个可核对的落点（toast 一闪而过，通知页可按该学习者筛）。
         2026-12-12 视觉走查：补 mk-alert--ok——此前落默认错误色，成功提示被画成红条。 -->
    <div v-if="sentTo" class="mk-alert mk-alert--row mk-alert--ok" role="status">
      <span class="mk-alert__msg">{{ sentTo.kind === 'invite' ? '邀请已发送' : '提醒已发送' }}给「{{ sentTo.name }}」</span>
      <button type="button" class="mk-alert__btn" @click="goNotifications(sentTo.id)">查看通知</button>
    </div>

    <div class="mk-card mk-card--fill">
      <!-- 失败态整块收起工具栏：pill / 搜索 / 列 在没有数据时都点不出结果，
           使用者会先试搜索再回到「重试」（2026-10-26 走查；全部重算已收进行内 ⋯） -->
      <div v-if="!loadFailed" class="mk-card__head">
        <div class="mk-filter">
          <!-- 风险筛选归位（2026-10-26 二次走查）：上一轮把入场做成「KPI 卡可点」并撤掉卡头
               胶囊，但全站列表页的卡头左侧都是 chips，这页空着只剩两个文字链，看着像没做完。
               现按同类页（记忆复习 / 目标对话）的既有判定恢复胶囊组：胶囊是筛选的正式入口，
               KPI 卡保留可点作为同一状态的快捷入口——两者共用 `pill` 一个状态，不会各走各的。 -->
          <MkPillSelect
            v-model="lcPillSelect"
            label="风险"
            aria-label="按风险筛选"
            :options="lcPillOptions"
            :active="pill !== 'all'"
          />
        </div>
        <div class="mk-card__head-right">
          <!-- 搜索槽位统一（2026-10-15 用户拍板全站列表页）：搜索移到右组首位 -->
          <MkFilterSearch v-model="keyword" placeholder="搜索名称 / 邮箱 / ID" />
          <!-- 全部重算作用于「当前筛选」的整批人，不是某一行：放在工具栏搜索框旁，
               不再藏进任意一行的 ⋯（2026-11-29 B 端表格操作基线：行内只做本行动作）。 -->
          <button
            v-if="recomputingAll"
            type="button"
            class="mk-btn mk-btn--sm"
            title="停止本轮批量重算"
            @click="recomputeAbort = true"
          >停止 {{ recomputeProgress }}/{{ recomputeTotal }}</button>
          <button
            v-else
            type="button"
            class="mk-btn mk-btn--sm"
            :disabled="!filtered.length"
            title="对当前筛选命中的全部学习者重算状态快照（点击前会二次确认，可随时停止）"
            @click="recomputeAll"
          >全部重算</button>
          <MkCols
            :col-defs="lcColDefs"
            storage-key="wf_learner_hidden_cols_v3"
            :locked="['learner']"
            v-model:hidden="lcHiddenCols"
          />
          <!-- 后端学习者域窗口截断口径单源住在页头状态条；筛选命中数单源住在分页器（「共 N 条」），
               卡头不再渲染「N / N 人」——同屏与分页器复读（CP1，2026-10-04 全站评审口径） -->
        </div>
      </div>

      <AdminSkeletonTable v-if="liveLoading && !rows.length" :cols="7" flat />
      <!-- 审核 #17（2026-10-06）：加载失败走原语错误档（红系图标 + role=alert + 重试中反馈），
           不再与中性空态同款 -->
      <div v-else-if="loadFailed" class="lc-fail" :title="liveFailureRaw.learners || undefined">
        <MkEmptyState
          min
          tone="error"
          title="学习者快照加载失败"
          :description="liveFailures.learners"
          action-text="重试"
          :action-busy="liveLoading"
          action-busy-text="重试中…"
          @action="retryLoad"
        />
      </div>
      <!-- 一屏工作台（2026-10-04 用户拍板「顶部紧凑宏观观测 + 下部排查表格」；同日 KPI 已按同组形态
           拆到页级；2026-10-05 置信度分段条随「分段条在上」移出卡到页面级）：点击分段下钻筛选
           表格，表格区内滚升入首屏，分页器保持卡尾吸底。 -->
      <div v-else class="lc-body">

      <!-- 固定列宽（2026-10-22 与教学组三表同判例）：用户/当前进度/置信/风险四列在 auto 布局下
           按当页最长内容分宽，翻页整表跳动；fixed 后按表头定死，余量按权重摊开。
           长昵称/长任务仍由 mk-cell-main 上限与下方 max-width 截断兜底。
           0 行不渲染滚动容器（2026-10-24 全站空态收齐）：它带 flex:1 会吃满卡高，把空态顶到卡底 -->
      <div v-if="filtered.length" class="mk-table-scroll lc-tablewrap">
      <table v-if="filtered.length" class="mk-table mk-table--click mk-table--nowrap mk-table--fixed lc-table">
        <thead>
          <tr>
            <th v-if="!lcHiddenCols.has('learner')" scope="col" class="lc-c-learner">学习者</th>
            <th v-if="!lcHiddenCols.has('progress')" scope="col" class="lc-c-progress">当前学习内容</th>
            <!-- 2026-11-30：趋势与疲劳拆回两列。二者是独立维度（趋势看方向、疲劳看负担），
                 合并后「稳定 低」既挤又读不出哪个是哪个；正常态不再上色/上徽章。 -->
            <th v-if="!lcHiddenCols.has('trend')" scope="col" class="lc-c-trend">趋势</th>
            <th v-if="!lcHiddenCols.has('fatigue')" scope="col" class="lc-c-fatigue">疲劳</th>
            <!-- 列序（2026-10-27 用户「这个列的顺序，和其他的页面不太一样」）：
                 身份 → 当前进度 → 状态信号（趋势、疲劳、风险摘要）→ 数值指标（置信度）→ 时间 → 操作。
                 风险摘要是默认排序「风险优先」的判据，放在置信度之前，需关注的原因先被看到。 -->
            <th v-if="!lcHiddenCols.has('risk')" scope="col" class="lc-c-risk" title="用户级跨路径并集：合并该学习者全部学习路径的知识点（globalSignals），不是左侧这条路径独有">风险摘要</th>
            <!-- 审核 #20（2026-10-06）：置信 / 更新接共享 useTableSort（Users.vue 同写法）。
                 2026-10-26：排序补回默认序的出口——再点当前排序列回到「风险优先 → 更新时间新→旧」。 -->
            <th
              v-if="!lcHiddenCols.has('conf')"
              scope="col"
              class="mk-th--sortable lc-c-conf"
              :aria-sort="lcSortState('conf')"
              @click="toggleLcSort('conf')"
            ><button type="button" class="mk-th__btn" :title="CONFIDENCE_TITLE" @click.stop="toggleLcSort('conf')">置信度<span class="mk-th__caret" aria-hidden="true"></span></button></th>
            <th
              v-if="!lcHiddenCols.has('updated')"
              scope="col"
              class="mk-th--sortable lc-c-updated"
              :aria-sort="lcSortState('updated')"
              @click="toggleLcSort('updated')"
            ><button type="button" class="mk-th__btn" @click.stop="toggleLcSort('updated')">数据更新<span class="mk-th__caret" aria-hidden="true"></span></button></th>
            <th scope="col" class="mk-th--right mk-c-act">操作</th>
          </tr>
        </thead>
        <tbody>
          <!-- 行点击进学习者详情；键盘等价：tabindex + Enter 触发（对齐 gc-row/oc-row 判例）。
               行内控件的回车不劫持：仅当事件源就是行本身（target === currentTarget）才开详情，
               聚焦「详情/干预/重算」等行内按钮时回车走按钮自身动作（EG1） -->
          <tr v-for="r in paged" :key="r.id" class="lc-row" tabindex="0" @click="openDetail(r)" @keydown.enter="($event.target === $event.currentTarget) && openDetail(r)">
            <td v-if="!lcHiddenCols.has('learner')">
              <!-- 学习者格五页共用（2026-12-02）：本表第 1 列，姓名 600；
                   邮箱只进 title，不再逐行铺副文本 -->
              <MkLearnerCell
                :name="r.name"
                :email="r.email"
                :is-test-account="r.isTestAccount"
                :is-virtual-learner="isVirtualRow(r)"
                primary
              />
            </td>
            <td v-if="!lcHiddenCols.has('progress')" data-label="当前学习内容">
              <!-- 审核 #18（2026-10-06）：任务/路径（与邮箱同理）被 max-width 截断，
                   补 title 全值——被截掉的部分不再无处可查 -->
              <div class="mk-cell-main lc-task">
                <!-- 「单主列原则」：本表只有第 1 列 600；当前进度是第 2 列，正文 400 -->
                <span class="progress-title" :title="progressCellTitle(r)">{{ progressMainTitle(r) }}</span>
                <!-- 副行只放路径真值：任务为空时主行已写「未开始」，副行再补一句「尚未开始学习」
                     等于同一状态写两遍（2026-10-29 冗余副文审计）。
                     路径与「共 N 条路径」角标同一行（2026-11-02 P1-7）：角标原先独占第三行，
                     被本列的限高整段裁掉，多路径学员在表里又只剩一条路径。
                     QW4：已下线路径的历史完成量也放这一行（路径无 active 时不占位）。 -->
                <span v-if="r.path || extraPathCount(r) > 0 || progressNote(r)" class="mk-cell-subline">
                  <span v-if="r.path" class="mk-cell-sub" :title="r.path">{{ r.path }}</span>
                  <span v-if="progressNote(r)" class="mk-cell-sub" :title="progressNote(r)">{{ progressNote(r) }}</span>
                  <!-- 2026-11-01 外部评审 P1：本列只展示「最近更新的那条在学路径」，
                       多路径学员看起来像只有一条（同一学员在学习路径列表里明明有 2 条）。
                       这里把总数标出来，读成「其中一条」而不是「全部」；单路径学员不标，
                       因为上一行路径名已经就是全部了。 -->
                  <span
                    v-if="extraPathCount(r) > 0"
                    class="mk-badge mk-badge--sm mk-badge--muted"
                    :title="`该学习者共有 ${r.pathCount} 条在学路径，本列展示的是最近更新的那条，另外 ${extraPathCount(r)} 条可在「学习路径」列表查看`"
                  >共 {{ r.pathCount }} 条路径</span>
                </span>
              </div>
            </td>
            <td v-if="!lcHiddenCols.has('trend')" data-label="趋势">
              <!-- 还没开始学的人（无当前任务）不能按快照默认值报「稳定」：
                   那等于把「还没学过」读成「状态良好」，同一行的「当前进度」却写着「未开始」。
                   与 rate-utils 的「缺数据 ≠ 0」同一条纪律，两格都显「—」。 -->
              <span
                v-if="r.hasLearningState"
                class="lc-trend"
                :class="`lc-trend--${r.trend}`"
              >{{ trendText(r.trend) }}</span>
              <span v-else class="mk-na" title="还没有开始学习，趋势无从计算">—</span>
            </td>
            <td v-if="!lcHiddenCols.has('fatigue')" class="lc-fatigue" data-label="疲劳">
              <!-- 低疲劳是常态，安静成灰字；中 / 高才是要看的异常，才给琥珀 / 红徽章。 -->
              <template v-if="r.hasLearningState">
                <span v-if="r.fatigue === '低'" class="lc-fatigue--low">低</span>
                <span v-else class="mk-badge mk-badge--sm" :class="fatigueBadge(r.fatigue)">{{ r.fatigue }}</span>
              </template>
              <span v-else class="mk-na" title="还没有开始学习，疲劳无从计算">—</span>
            </td>
              <td v-if="!lcHiddenCols.has('risk')" class="lc-riskcell" data-label="风险摘要" :title="r.risk ? `跨路径（用户级并集，合并全部学习路径）· ${r.risk}` : ''">
              <span v-if="r.risk" class="risk-text">{{ r.risk }}</span>
              <span v-else class="mk-na">—</span>
            </td>
            <!-- 2026-11-09 用户走查：置信度格去掉 mk-num——它本是左对齐格（.lc-conf-cell 早就
                 text-align:left 覆盖了 mk-num 的右对齐），却因挂着 mk-num 让右侧「数据更新」列
                 吃到 `.mk-table td.mk-num + td { padding-left: 24px }` 的补偿内衬，
                 同一张表里各列左内衬忽大忽小。左对齐格不再挂数字列类。 -->
            <td v-if="!lcHiddenCols.has('conf')" class="lc-conf-cell" data-label="置信度">
              <span
                v-if="r.confidence != null && r.task"
                class="conf"
                :class="{ 'conf--low': evidenceLowConfidence(r.confidence) }"
                :title="CONFIDENCE_TITLE"
              >
                <span class="mono">{{ Math.round(r.confidence * 100) }}%</span><em v-if="evidenceLowConfidence(r.confidence)" class="conf__lack">证据不足</em>
              </span>
              <span v-else class="mk-na">—</span>
            </td>
            <td v-if="!lcHiddenCols.has('updated')" data-label="数据更新">
              <span v-if="isUpdating(r.id)" class="lc-updated">重算中…</span>
              <!-- 2026-11-30：撤绿点。相对时间本身已表达新鲜度，状态列才承载颜色语义。 -->
              <span v-else-if="r.updated" class="lc-fresh" :title="updatedCellTitle(r)">{{ r.updated }}</span>
              <span v-else class="mk-na">—</span>
            </td>
            <td data-label="操作">
              <!-- 操作列（2026-10-27 曾因行点击可用而撤掉详情；2026-11-29 恢复显式入口）：
                   五张学习列表的操作列统一为「详情 · ⋯」（2026-12-05 走查）。
                   「发提醒 / 发邀请」原先是每行常驻的亮蓝文字——一屏十几行连排，
                   连 100% 掌握者和测试号都亮着，抢掉了「需关注」这层真正的行动信号。
                   它是低频人工动作，收进 ⋯ 菜单（与「重算」并列）；行内只留详情。
                   「发提醒」实际就是给这个人发一条站内信（adminNotificationsApi.send）。 -->
              <div class="mk-actions">
                <button
                  type="button"
                  class="mk-link"
                  @click.stop="openDetail(r)"
                >详情</button>
                <div class="mk-menu">
                  <button type="button" class="mk-menu__btn" aria-label="更多操作" aria-haspopup="menu" :aria-expanded="rowMenu === r.id" @click.stop="toggleRowMenu(r.id)">⋯</button>
                  <div v-if="rowMenu === r.id" class="mk-menu__pop" role="menu" aria-label="更多操作" :style="rowPopStyle" @click.stop>
                    <!-- 对「未开始」且没有任何在学路径的空白账号，给的却是「发提醒」，而预填正文是
                         「希望保持当前学习节奏」——对该账号语义不成立（2026-11-01 外部评审 P2），
                         这类行改为「发邀请」。测试账号没有这个动作，菜单里不出现。 -->
                    <button
                      v-if="isLive && !r.isTestAccount"
                      type="button"
                      class="mk-menu__item"
                      role="menuitem"
                      :title="notStarted(r) ? '发送站内邀请（站内信）：该学习者还没有开始任何学习' : '填写提醒内容后发送，发出后可在「站内通知」删除'"
                      @click="closeRowMenu(); openIntervene(r)"
                    >{{ notStarted(r) ? '发邀请' : '发提醒' }}</button>
                    <div v-if="isLive && !r.isTestAccount" class="mk-menu__sep" role="separator" aria-hidden="true"></div>
                    <button
                      type="button"
                      class="mk-menu__item"
                      role="menuitem"
                      :disabled="recomputingAll || isUpdating(r.id)"
                      @click="closeRowMenu(); recompute(r)"
                    >{{ isUpdating(r.id) ? '重算中…' : '重算' }}</button>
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
          min
          :title="isFiltered ? '当前筛选无学习者' : '暂无学习者快照'"
          :description="isFiltered ? '当前筛选条件下没有学习者，清除筛选可查看全部。' : ''"
          :action-text="isFiltered ? '清除筛选' : '查看学习者'"
          @action="isFiltered ? clearFilters() : goPeople()"
        />
      </div>
      <!-- 客户端分页（统一 mk-pagination 页码器）：筛选后按页切片；lc-body 外 = 卡尾吸底恒可见 -->
      <Pagination
        v-if="filtered.length"
        v-model:page="page"
        v-model:pageSize="pageSize"
        :total="filtered.length"
        :showTotal="true"
        unit="位学习者"
      />
    </div>

    <!-- C2 干预动线：风险学习者 → 查看会话 / 发送站内提醒（对标英跃"过程管理"） -->
    <Teleport to="body">
      <div v-if="intervene" ref="interveneMaskRef" class="mk-modal">
        <div ref="intervenePanelRef" class="mk-modal__panel" role="dialog" :aria-label="interveneIsInvite ? '发送学习邀请' : '发送站内提醒'">
          <div class="mk-modal__head">
            <h3 class="mk-modal__title">{{ interveneIsInvite ? '学习邀请' : '站内提醒' }} · {{ intervene.name }}</h3>
            <button type="button" class="mk-modal__close" aria-label="关闭" @click="intervene = null"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" style="display:block"><path d="M18 6 6 18M6 6l12 12" /></svg></button>
          </div>
          <div class="mk-modal__body">
            <div v-if="intervene.risk" class="lc-iv__risk" :class="{ 'lc-iv__risk--hot': riskBoxHot(intervene) }">
              <strong>风险摘要</strong>
              <span>{{ intervene.risk }}</span>
            </div>
            <div class="lc-iv__actions">
              <button type="button" class="mk-btn mk-btn--ghost" @click="goInterveneSession(intervene)">查看学习详情</button>
            </div>
            <!-- 2026-10-31 二轮评审 P2：第一格是标题不是动作复述——Label 改「提醒标题 *」；
                 内容本就选填（COPY 约定 R7：非必填不标注），不再加误导性必填星号 -->
            <label class="mk-field">
              <span class="mk-field__label">{{ interveneIsInvite ? '邀请标题' : '提醒标题' }} <em class="mk-field__req">*</em></span>
              <input v-model="interveneTitle" class="mk-field__input" placeholder="例如：学习状态提醒" />
            </label>
            <label class="mk-field">
              <span class="mk-field__label">{{ interveneIsInvite ? '邀请内容' : '提醒内容' }}</span>
              <textarea v-model="interveneBody" class="mk-field__textarea" rows="3" placeholder="例如：检测到学习疲劳偏高，建议休息后继续学习"></textarea>
            </label>
          </div>
          <div class="mk-modal__foot">
            <button type="button" class="mk-btn" @click="intervene = null">取消</button>
            <button type="button" class="mk-btn mk-btn--primary" :disabled="interveneSending || !interveneTitle.trim()" @click="sendIntervene">
              {{ interveneSending ? '发送中…' : (interveneIsInvite ? '发送邀请' : '发送提醒') }}
            </button>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<script setup lang="ts">
import { computed, getCurrentInstance, onBeforeUnmount, ref, watch } from 'vue'
import { openSubPage, isLive, LEARNER_DETAIL_LANDING } from './store'
import { liveLearners, liveLearnersTotal, liveRecomputeLearner, refreshLiveLearners, liveLoading, liveFailures, liveFailureRaw, loadLiveData, timeAgo, errMsg, liveLearnersScope, setLiveLearnersScope } from './live'
import ScopeSegmentedControl from '@/components/mk/ScopeSegmentedControl.vue'
import { BUSINESS_SCOPE_HINT } from '@/components/mk/scopeSegmented'
import { evidenceLowConfidence } from './evidence'
import { askConfirm } from './useConfirm'
import { toast } from '@/utils/toast'
import AdminSkeletonTable from './SkeletonTable.vue'
import Pagination from './Pagination.vue'
import MkFilterSearch from '@/components/mk/MkFilterSearch.vue'
import MkPillSelect from '@/components/mk/MkPillSelect.vue'
import MkEmptyState from '@/components/mk/MkEmptyState.vue'
import MkCols from '@/components/mk/MkCols.vue'
import MkKpi from '@/components/mk/MkKpi.vue'
import MkLearnerCell from '@/components/mk/MkLearnerCell.vue'
import { useOverlay, useMaskClose } from './useOverlay'
import { useEscape } from './useEscape'
import { useRowMenu } from './useRowMenu'
import { useTableSort } from './useTableSort'
import { useListQueryState } from './learner-profile'
import { statusText as pathStatusText } from './opsShared'
import { adminNotificationsApi, adminLearnerModelsApi } from '@/api/adminApi'
import MkPageHead from '@/components/mk/MkPageHead.vue'

/** 绝对时间悬停口径（全站统一 YYYY-MM-DD HH:mm）：toLocaleString 会渲染成 2026/11/11，禁止 */
function absDateTime(value?: string | number | null): string {
  if (value == null || value === '') return ''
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

interface Row {
  id: string
  name: string
  email: string
  isVirtualLearner?: boolean
  isTestAccount?: boolean
  path: string
  task: string
  trend: 'up' | 'down' | 'flat'
  fatigue: '低' | '中' | '高'
  /** 有没有可判读的学习状态（有当前任务/里程碑）。false 时趋势与疲劳显「—」 */
  hasLearningState: boolean
  risk: string
  updated: string
  /** 快照重建时刻（悬停披露，与「数据更新」区分开） */
  recomputedAt?: string
  confidence?: number
  /** 更新时间戳（用于排序） */
  ts?: number
  /** 当前活跃路径 ID：重算必须带上，否则后端写 global 口径投影而本页读 path 口径 */
  pathId?: string
  /** 在学路径总数（后端 activePathCount）：>1 时「当前进度」列标「共 N 条路径」 */
  pathCount?: number | null
  /** 无 active 路径时的兜底路径（已下线 / 已完成 / 生成失败等），含历史完成进度；active 路径存在时为 null */
  fallbackPath?: { status: string; completedTasks: number; totalTasks: number } | null
}

const keyword = ref('')
/* P1-3 列显隐（公共组件 MkCols）：首列「用户」固定（主体标识），操作列固定；
   进度/趋势/疲劳/风险/置信/更新 可隐藏。
   2026-11-30：趋势与疲劳拆回两列（独立维度，各自可排序阅读；正常态不抢颜色）。 */
const lcColDefs = [
  { key: 'learner', label: '学习者' },
  { key: 'progress', label: '当前学习内容' },
  { key: 'trend', label: '趋势' },
  { key: 'fatigue', label: '疲劳' },
  { key: 'risk', label: '风险摘要' },
  { key: 'conf', label: '置信度' },
  { key: 'updated', label: '数据更新' },
] as const
/* 审核 #12（2026-10-06）：风险摘要列不再默认隐藏——它是 KPI「需关注」的判据之一
   （isRisk 含 !!r.risk），默认收起会让「需关注」筛出的行在可见列里全像正常值，看不出被抓原因。
   默认集变更必须升存储键（v2→v3，Users.vue CM8 判例）：旧键已被历史访问写回，
   不升键则老本地配置（risk 隐藏）会盖掉新默认。 */
const lcHiddenCols = ref<Set<string>>(new Set())

/** 数据更新格悬停：先说「哪一刻的数据」，再说「档案什么时候重算过」——
    两者此前混成一个读数，批重建把全表刷成同一分钟（2026-10-23） */
function updatedCellTitle(r: Row): string | undefined {
  const parts: string[] = []
  if (r.ts) parts.push(`数据截至 ${absDateTime(r.ts)}`)
  if (r.recomputedAt) parts.push(`档案重算 ${absDateTime(r.recomputedAt)}`)
  return parts.length ? parts.join('；') : undefined
}
function openDetail(r: Row) {
  /* 落点页签：本列表读的是趋势 / 疲劳 / 置信 / 风险摘要，同口径内容在详情的「证据」页签
     （判据与常量单点在 store 的 LEARNER_DETAIL_LANDING）。 */
  openSubPage('learner', r.id, { tab: LEARNER_DETAIL_LANDING.learnerState })
}

/* —— C2 干预动线：风险学习者 → 查看会话 / 发送站内提醒 —— */
const intervene = ref<Row | null>(null)
/** 「发邀请」与「发提醒」是同一张弹窗的两个分支：未开始的学习者走邀请支线，命名跟着分支走 */
const interveneIsInvite = computed(() => !!intervene.value && notStarted(intervene.value))
const interveneTitle = ref('')
const interveneBody = ref('')
const interveneSending = ref(false)
/** 发送成功后的落点（页内结果条 + 去通知页核对，不靠一闪而过的 toast） */
const sentTo = ref<{ id: string; name: string; kind: 'invite' | 'remind' } | null>(null)
/* 干预弹窗行为四件套（2026-09-26 弹层对齐）：此前全目录唯一一个零钩子弹窗 */
const interveneMaskRef = ref<HTMLElement | null>(null)
const intervenePanelRef = ref<HTMLElement | null>(null)
useOverlay(computed(() => !!intervene.value), intervenePanelRef)
useMaskClose(interveneMaskRef, () => { intervene.value = null })
useEscape(() => !!intervene.value, () => { intervene.value = null })

/** 「未开始」判定：没有当前任务且没有在学路径（列表里主行写「未开始」的那些空白账号）。
    它们的指标全是「—」，按快照默认值会落进「疲劳：低」分支，于是提醒正文变成
    「希望保持当前学习节奏」——对从未开始学习的账号说不通（2026-11-01 外部评审 P2）。 */
function notStarted(r: Row): boolean {
  return !r.task && !r.path
}
/** 当前进度主标题（2026-11-09 审计 QW4）：有活跃任务显任务名；无活跃任务但有兜底路径（已下线等）
 *  显「<路径状态>」并区分有无历史完成；其余显未开始。状态词复用 opsShared 的路径域字典
 *  （archived → 已下线），不在页面内另造词。 */
function progressMainTitle(r: Row): string {
  if (r.task) return r.task
  const fb = r.fallbackPath
  if (fb) {
    const status = pathStatusText(fb.status)
    // 有历史完成：主标题只写状态，具体进度由 progressNote 表达
    if (fb.completedTasks > 0) return status
    // 一次都没完成：带上「未开始」，与真正的新账号区分（不写 0%，也不与有进度者混同）
    return `${status} · 未开始`
  }
  return '未开始'
}
/** 当前进度格悬停（2026-11-11 困惑测试 #35）：兜底路径的「已下线」是**学习路径状态**，
   不是账号状态——原 title 只复读同一句，读者容易把离线账号状态与路径下架混在一起。 */
function progressCellTitle(r: Row): string {
  if (r.task) return r.task
  const fb = r.fallbackPath
  if (fb) return `${pathStatusText(fb.status)}：指学习路径状态（不是账号状态），这一格是该路径自己的历史完成进度`
  return '还没有开始学习'
}
/** 当前进度副注（QW4）：兜底路径有历史完成时给「历史进度 N%」并附「已完成/总任务」分子分母，
 *  0 完成不写百分比，与真正的新账号可区分。 */
function progressNote(r: Row): string {
  const fb = r.fallbackPath
  if (!fb || !fb.totalTasks || !fb.completedTasks) return ''
  const pct = Math.round((fb.completedTasks / fb.totalTasks) * 100)
  return `历史进度 ${pct}%（${fb.completedTasks}/${fb.totalTasks}）`
}
function openIntervene(r: Row) {
  sentTo.value = null
  intervene.value = r
  if (notStarted(r)) {
    interveneTitle.value = '开启学习邀请'
    interveneBody.value = '你还没有开始第一个学习目标。可以从建立一次目标对话开始，我们会据此为你生成学习路径。'
    return
  }
  interveneTitle.value = r.fatigue === '高' ? '学习状态提醒：学习疲劳偏高' : '学习状态提醒'
  interveneBody.value = r.risk
    ? `检测到学习状态需关注（跨路径用户级并集，合并全部学习路径）：${r.risk}。建议调整学习节奏或补充练习。`
    : r.fatigue === '中'
      /* 「中」是常态档不是异常（2026-11-22 审计 P3）：原「检测到疲劳度中」既不通顺
         又把常态说成异常事件，改说节奏建议。 */
      ? '近期学习节奏偏满，建议适当休息后继续学习。'
      : r.fatigue !== '低'
        ? '学习疲劳偏高，建议适当休息后继续学习。'
        : '希望保持当前学习节奏，如有困难可随时反馈。'
}
/** 本列只展示一条在学路径：>1 时给出「共 N 条路径」角标（后端 activePathCount） */
function extraPathCount(r: Row): number {
  return Math.max(0, (r.pathCount || 0) - (r.path ? 1 : 0))
}
/** 与行内「详情」同一落点：弹窗里的风险摘要就在证据页签 */
function goInterveneSession(r: Row) {
  intervene.value = null
  openDetail(r)
}
/** 站内通知页按该学习者筛（后端 list 支持 userId） */
const appRouter = getCurrentInstance()?.appContext.config.globalProperties.$router as
  | { push: (loc: { path: string; query: Record<string, string> }) => Promise<unknown> }
  | undefined
function goNotifications(userId: string) {
  void appRouter?.push({ path: '/admin/ops-hub', query: { tab: 'inapp', userId } })
}
/** 空态出口：没有快照时回到账号列表确认账号是否已建立 / 是否还没开始学习 */
function goPeople() {
  void appRouter?.push({ path: '/admin/people', query: {} })
}
async function sendIntervene() {
  const r = intervene.value
  if (!r || !interveneTitle.value.trim()) return
  const kind = notStarted(r) ? 'invite' : 'remind'
  interveneSending.value = true
  try {
    await adminNotificationsApi.send({
      title: interveneTitle.value.trim(),
      body: interveneBody.value.trim() || undefined,
      // 审核 #19（2026-10-06）：kind 只能用后端白名单 ['system','announcement','achievement']，
      // 原 'learning' 会被静默回落成 'system'，通知列表里恒显示「系统」且按学习类筛不出。
      // 直接写 system 与后端实际落库一致；「学习提醒」语义由 title 承载。
      kind: 'system',
      scope: 'user',
      userId: r.id
    })
    sentTo.value = { id: r.id, name: r.name, kind }
    intervene.value = null
  } catch (e) {
    toast.error(errMsg(e))
  } finally {
    interveneSending.value = false
  }
}

/** 行内 ⋯（重算 / 全部重算）：与卡头其余工具并列，单一溢出入口 */
const { openMenu: rowMenu, toggleMenu: toggleRowMenu, closeMenu: closeRowMenu, popStyle: rowPopStyle } = useRowMenu()

/** P1#16 数据层接线：liveLearnersTotal=后端分页 total；真窗口显「N · 已载 M」，
 *  total 未知才退「已加载 N」（2026-10-04 解锁 500 窗口后全量加载成常态，等值时念「已加载」=假截断暗示） */
const learnerTotal = computed(() => liveLearnersTotal.value)
const learnerTotalText = computed(() => {
  const t = learnerTotal.value
  if (t != null) return t === rows.value.length ? fmtCount(t) : `${fmtCount(t)} · 已加载 ${fmtCount(rows.value.length)}`
  return rows.value.length ? `已加载 ${fmtCount(rows.value.length)}` : '0'
})
/** 「用户账号」KPI 口径 hint（2026-10-15 KPI 审计）：随页头「真实/测试」互斥视角变化——
    真实视角绝不提虚拟/测试账号（否则读者以为数里混了假账号）；两视角都含未开始学习的账号。 */
/* 2026-10-21 用户「除了 kpi 面板，其他地方也有这种文案」：副行只留「含未开始学习的账号」这条
   会改变读数含义的范围说明；视角（真实 / 测试）由右上角开关表达，不再复述 */
const learnerKpiHint = ''
const rows = computed<Row[]>(() =>
  liveLearners.value.map((m) => {
    /* 数据更新列读「学习证据最后变化」而非快照重建时刻：一次列表请求会把过期投影整批重建，
       用 generatedAt 会让全表显示同一分钟（2026-10-23 用户「怎么都是 37 分钟呢」）。
       dataUpdatedAt 三态：有值＝数据截至那一刻；null＝没有学习证据（显示「—」）；
       undefined＝旧后端还没这个字段（回退旧读数，等后端一起升级）。 */
    const dataAt = m.dataUpdatedAt === undefined ? m.generatedAt : m.dataUpdatedAt
    return {
    id: m.userId,
    name: m.name,
    email: m.email,
    isVirtualLearner: m.isVirtualLearner,
    isTestAccount: m.isTestAccount,
    path: m.pathTitle || '',
    task: m.currentTask || m.currentMilestone || '',
    trend: m.trend,
    fatigue: m.fatigue as Row['fatigue'],
    /* 趋势/疲劳是「学到一半的状态」，只有已经开始学习（有当前任务）才有分母。
       判据不用 dataUpdatedAt：那列包含建目标、生成路径这类目标域证据，而这类证据
       不产生任何学习状态信号——快照的 trend/fatigue 此时仍是构造默认值，照报就是
       「未开始」旁边写「稳定 / 疲劳：低」（2026-10-26 有数据走查实见）。
       与本页置信度列同一口径（`r.task && r.confidence != null`）。 */
    hasLearningState: !!m.currentTask || !!m.currentMilestone,
    /* 2026-11-30：疲劳不再写进风险摘要——它已经有自己的「疲劳」列与红徽章，
       同一事实在相邻两列复读既占宽又让风险摘要失去「概念问题」的专指。 */
    risk: m.struggling.length
      ? `「${m.struggling[0]}」等 ${m.struggling.length} 个概念掌握薄弱`
      : m.fragile.length
        ? `「${m.fragile[0]}」等 ${m.fragile.length} 个概念待巩固`
        : '',
    updated: dataAt ? relTime(dataAt) : '',
    confidence: m.confidence,
    ts: dataAt ? new Date(dataAt).getTime() : undefined,
    recomputedAt: m.generatedAt || '',
    pathId: m.pathId,
    pathCount: typeof m.activePathCount === 'number' ? m.activePathCount : null,
    fallbackPath: m.fallbackPath ?? null
    }
  })
)

/** 虚拟学习者识别（审核 #11）：优先用后端回传的 isVirtualLearner（users 表真列，与
    Users.vue 同源）；旧后端响应无此字段时按创建约定兜底（email = virtual_<uuid>@test.local，
    见 virtual-learners.ts），真实用户口径（REAL_USER_WHERE）已排除该前缀，不会误判。
    仅决定身份标记的「虚拟 / 测试」分档。 */
const isVirtualRow = (r: Row) => r.isVirtualLearner === true || (r.isVirtualLearner === undefined && /^virtual_/i.test(r.email))

/* 筛选入口 = KPI 卡（2026-10-26）：点中即筛、再点取消。同一数字不再有「不能点的卡」与
   「能点的胶囊」两个版本。 */
const pill = ref<'all' | 'risk' | 'watch' | 'lowconf'>('all')
function togglePill(p: 'risk' | 'watch' | 'lowconf') {
  pill.value = pill.value === p ? 'all' : p
}

/* P1#17 告警拆档：原 isRisk 把「疲劳=中」（常见常态档）也计入需关注 → 计数虚高、告警疲劳。
   收窄：趋势降 ∨ 疲劳高 ∨ 有风险摘要 = 需关注；疲劳=中 且非需关注 = 「观察」（单独 pill 计数） */
const isRisk = (r: Row) => r.trend === 'down' || r.fatigue === '高' || !!r.risk
const isWatch = (r: Row) => !isRisk(r) && r.fatigue === '中'
/** 干预弹窗风险框分档（审核 #15，2026-10-06）：框体渲染条件就是 `intervene.risk`，
    而 isRisk 含 `!!r.risk` → 恒真，琥珀底（需关注语义）成为死样式。分档改用不含摘要
    本身的判据——趋势降 / 疲劳高走红（异常语义），仅概念挣扎 / 待巩固的摘要走琥珀。 */
const riskBoxHot = (r: Row) => r.trend === 'down' || r.fatigue === '高'
const riskCount = computed(() => rows.value.filter(isRisk).length)
const watchCount = computed(() => rows.value.filter(isWatch).length)
/* lowConfCount 随「低置信 KPI 与分档条同口径」移居 confRows 段（惰性求值，先引用后定义无碍） */

/* —— 学习状态分析层（原型 renderPeople state 分支：①统计四卡 ②分布直方图 ③排行）——
   原型以 LSB（学习状态平衡分，-30~30）作逐人评分；本仓快照域（live.ts LiveLearner）
   无该字段，不硬造 LSB，改用快照唯一逐人分数 confidence（0~1）做分布。
   口径 = rows 全集（随「含测试账号」范围联动），不随 pill / 搜索筛选变化；
   有学习任务（r.task）才有有效置信度，与表格置信列的「—」口径一致 */
const confRows = computed(() => rows.value.filter((r) => r.task && r.confidence != null))
/* 置信度口径（2026-11-11 困惑测试 #31）：这一列是**评估结果的可信度**，不是掌握程度。
   此前列头/单元格/均值卡三处 title 全空，100% 置信 + 「2 个概念掌握薄弱」同行被读成
   自相矛盾（实际是「系统很有把握：他这两块确实薄弱」）。 */
const CONFIDENCE_TITLE = '置信度＝系统对该学习者评估结果的可信度（按证据量与覆盖度评估），不是掌握程度。100% 表示很有把握评估准确，薄弱概念照样成立。低于 50% 标「证据不足」，结论仅供参考。'
/** 低置信 KPI 与均值同一口径（有任务的快照）：无任务行在表里置信列本显「—」，
    计入会与均值对不上。 */
const lowConfCount = computed(() => confRows.value.filter((r) => evidenceLowConfidence(r.confidence ?? 1)).length)
/** 卡头胶囊组（2026-10-26）：与 KPI 三卡同源同值，交互也共用 `pill`。
    计数口径 = 当前范围（含测试账号开关）下的全集，不随搜索词变化——与 KPI 一致。 */
const lcPills = computed<Array<{ key: 'all' | 'risk' | 'watch' | 'lowconf'; label: string; n: number | null }>>(() => [
  { key: 'all', label: '全部', n: rows.value.length },
  { key: 'risk', label: '需关注', n: riskCount.value },
  { key: 'watch', label: '观察', n: watchCount.value },
  { key: 'lowconf', label: '低置信', n: lowConfCount.value }
])
/** 卡头「风险」下拉的字符串代理（pill 是字面量联合，select 值需先收窄） */
const lcPillSelect = computed({
  get: () => pill.value,
  set: (v: string) => { pill.value = (v as 'all' | 'risk' | 'watch' | 'lowconf') }
})
const lcPillOptions = computed(() => [
  { value: 'all', label: '全部' },
  ...lcPills.value
    .filter((p) => p.key !== 'all')
    .map((p) => ({ value: p.key, label: p.n != null ? `${p.label}（${p.n}）` : p.label }))
])

const avgConfText = computed(() => {
  if (!confRows.value.length) return '—'
  const avg = confRows.value.reduce((s, r) => s + (r.confidence ?? 0), 0) / confRows.value.length
  return Math.round(avg * 100) + '%'
})
/* 2026-10-23：疲劳高 / 趋势下降两个派生计数随卡片撤除（同上注释）——它们仍参与
   isRisk 与「需关注」判定，只是不再单独占一张读数卡。 */
/** 合并卡副行的 X/Y：「有数据 / 已加载」——均值背后到底几个人，比百分比更好核对。
    2026-12-05 六卡→五卡时由独立卡挪到这里（原 coverageNote / confCoverageText 随卡撤除）。 */
const coverageFractionText = computed(() =>
  loadFailed.value || !rows.value.length ? '' : `${confRows.value.length}/${rows.value.length} 位`
)
/** 覆盖率口径（2026-11-11 困惑测试 #32）：分子是「有学习任务且测得置信度」，不是「有快照」
    （已加载学习者人人有快照）；未开始学习的用户计入分母。
    2026-12-09：分子/分母已由数值行注记（coverageFractionText）就地给出，title 只补
    注记说不出的那件事——未开始学习的账号也在分母里。 */
const coverageTitle = computed(
  () => `分子是有学习任务且测得置信度的学习者，未开始学习的学习者计入分母`
)
/** 平均值必须带基数：n= 之外的行（无任务/无快照）不进均值，读数才知道它代表谁。
    2026-11-11（困惑测试 #31/#32）：有数据时也要给口径——此前有样本即返回空串，
    均值卡悬停为空，且「30%」与「用户账号 36」并排会被读成 36 人平均。 */
const avgConfHint = computed(() => {
  if (!confRows.value.length) return '暂无有学习任务的学习者'
  return `有学习任务的 ${confRows.value.length} 位学习者置信度均值（无任务学习者不计入）。${CONFIDENCE_TITLE}`
})
/** 概览六卡口径（2026-11-11 困惑测试 #32）：分母/阈值必须可查，与教学会话页同律。 */
const learnerCountTitle = computed(
  () => `当前加载的学习者账号数，含未开始学习的账号（虚拟 / 测试账号的范围由右上角开关控制）`
)
const riskTitle = computed(
  () => `趋势下降、疲劳高、或有风险摘要（薄弱 / 待巩固概念）三条命中任一条即计入，共 ${riskCount.value} 人`
)
const watchTitle = computed(
  () => `不属需关注、且疲劳=中的学习者（常态观察档），共 ${watchCount.value} 人`
)
const lowConfTitle = computed(
  () => `有学习任务且置信度低于 50%（证据不足）的学习者，共 ${lowConfCount.value} 人。低置信是「评估证据不够」，不代表学得差`
)
/** 直方图五档已随分布带退役（2026-10-17）：口径阈值仍锚定 50% 低置信线，
    由「低置信」KPI 与 chip 承载（<50%），分档细节交给可排序的「置信」列。 */

/* 表头排序（审核 #20，2026-10-06）：置信 / 更新两列接共享 useTableSort
   （与 Users.vue 同写法：mk-th--sortable + aria-sort + .mk-th__btn）。
   数据完整性：live 学习者域全量拉取（窗口截断另有页头状态条如实标注），客户端排序口径诚实。 */
const {
  sortKey: lcSortKey,
  sortDir: lcSortDir,
  toggle: toggleLcSort,
  sortState: lcSortState,
  sortRows: sortLcRows,
} = useTableSort<Row>({
  accessors: {
    /* 2026-11-11（困惑测试 #34）：排序口径必须等于显示口径——已下线学员后端快照残留
       confidence，但 currentTask 为空，格子显「—」；原 accessor 仍按数值排，
       降序时「—」行插在 100% 与 20% 之间。与表格显示条件（r.task && confidence!=null）对齐后，
       无任务行恒按空值排末尾。 */
    conf: (r) => (r.task && r.confidence != null ? r.confidence : null),
    updated: (r) => r.ts ?? null
  },
  storageKey: 'wf_learner_sort'
})

const filtered = computed(() => {
  let list = rows.value
  if (pill.value === 'risk') list = rows.value.filter(isRisk)
  if (pill.value === 'watch') list = rows.value.filter(isWatch)
  if (pill.value === 'lowconf') list = confRows.value.filter((r) => evidenceLowConfidence(r.confidence ?? 1))
  // 关键词搜索
  const kw = keyword.value.trim().toLowerCase()
  if (kw) {
    list = list.filter((r) =>
      r.name?.toLowerCase().includes(kw) ||
      r.email?.toLowerCase().includes(kw) ||
      r.id?.toLowerCase().includes(kw)
    )
  }
  // 审核 #20（2026-10-06）：未点表头排序时保持默认序「先找有问题的人」（风险优先，
  // 组内更新时间新→旧，口径写进「操作」列表头 title）；点「置信」「更新」后由共享 hook 接管。
  if (!lcSortKey.value) {
    return [...list].sort((a, b) => {
      const riskDiff = Number(isRisk(a)) - Number(isRisk(b))
      if (riskDiff) return -riskDiff
      return (b.ts ?? 0) - (a.ts ?? 0)
    })
  }
  return sortLcRows(list)
})

const isFiltered = computed(() => pill.value !== 'all' || !!keyword.value.trim())
function clearFilters() {
  pill.value = 'all'
  keyword.value = ''
}

/** live 学习者域拉取失败（且列表为空）→ 错误态；空态只在真正无数据时展示 */
const loadFailed = computed(
  () => isLive.value && !liveLoading.value && !!(liveFailures.value.learners || liveFailures.value.spans) && !liveLearners.value.length
)
/** 取数失败时读数转「—」：0 是「没人」，— 是「没读到」，两者不能同版面；
 *  首载尚未返回时同样显「—」，不把「还没读到」渲染成 0。 */
function kpiValue<T extends string | number>(v: T): T | '—' {
  return loadFailed.value || (liveLoading.value && !rows.value.length) ? '—' : v
}
/** 审核 #17（2026-10-06）：已有旧行时刷新失败——loadFailed 不覆盖（它要求列表为空），
    单独给「旧结果 + 行内告警 + 重试」通路，避免失败被静默当成当前值 */
const refreshFailed = computed(
  () => isLive.value && !liveLoading.value && !!liveFailures.value.learners && liveLearners.value.length > 0
)
function retryLoad() {
  void loadLiveData()
}

/* 客户端分页（P2：替代「加载更多」——统一 mk-pagination 页码器）：
   数据全量在客户端（live 拉取），筛选后按页切片 */
const page = ref(1)
const pageSize = ref(15)

/* 筛选 / 页码 ↔ URL query（F1-2）：进学习者详情时本组件被整个卸载（AdminConsole 用详情
   组件替换当前页），组件内 ref 随之清零——返回（面包屑 / 浏览器后退）后靠 URL 还原搜索词、
   pill、页码与置信分段下钻；深链 / 刷新同样还原。共享单点在 learner-profile.ts；
   调用必须在下一条「筛选变化回第 1 页」watch 之前：URL 落位要先于监听建立，否则挂载时
   还原出来的筛选会被当成用户改筛选、把还原的页码打回 1。 */
useListQueryState({
  pill,
  keyword,
  page,
  pageSize,
  allowedPills: ['all', 'risk', 'watch', 'lowconf'],
  pillAliases: { stale: 'lowconf' },
  extra: [{
    /* 数据范围进 URL（2026-12-12 点击走查）：学习状态此前刷新即回「真实」，
       与同组其它页一样改由 ?scope= 承载（默认 real 不写）。setLiveLearnersScope
       内部会重拉列表，URL 回写由本 helper 的 scope watcher 负责。 */
    key: 'scope',
    get: () => (liveLearnersScope.value === 'real' ? '' : liveLearnersScope.value),
    set: (v) => { void setLiveLearnersScope(v === 'test' || v === 'all' ? v : 'real') },
    allowed: ['test', 'all'],
  }],
})

const paged = computed(() => {
  const start = (page.value - 1) * pageSize.value
  return filtered.value.slice(start, start + pageSize.value)
})
/* 筛选变化回第 1 页：监听筛选输入而非 filtered 结果（TeachingSessions 判例）——快照重拉 /
   口径切换同样会让 filtered 重算，监听结果会把还原的页码打回 1；越界页码由 Pagination 收敛 */
watch([pill, keyword, lcSortKey, lcSortDir], () => {
  page.value = 1
})

/** 趋势纯文案（2026-11-30：不带箭头；只有「下降」着色，其余弱化） */
const trendText = (t: string) => (t === 'up' ? '上升' : t === 'down' ? '下降' : '稳定')
/** 疲劳徽章只服务异常档：中=琥珀、高=红；低走灰字（模板单独渲染，不挂徽章） */
const fatigueBadge = (f: string) => (f === '高' ? 'mk-badge--bad' : 'mk-badge--warn')

/* 重算 */
const recomputingAll = ref(false)
const recomputeProgress = ref(0)
/** 本批目标数（按筛选命中计数，非全窗口 500）与中止标志（审核 #14：可停止、离页即止） */
const recomputeTotal = ref(0)
const recomputeAbort = ref(false)
onBeforeUnmount(() => { recomputeAbort.value = true })
/** 行级重算中状态：独立 Set，保证模板能及时响应重渲染 */
const updatingIds = ref<Set<string>>(new Set())
const isUpdating = (id: string) => updatingIds.value.has(id)

async function recompute(row: Row) {
  if (isUpdating(row.id)) return
  const ok = await askConfirm({
    title: '重算快照',
    message: `确认重算「${row.name}」的学习者快照？将重新分析其学习状态与概念掌握情况。`,
    confirmText: '重算',
    danger: false
  })
  if (!ok) return
  updatingIds.value = new Set(updatingIds.value).add(row.id)
  try {
    // 必须带 pathId：不带时后端把快照写到 global 口径键，而本页行数据读 path 口径键，
    // 结果「点了重算但行内更新/趋势/置信不变」（详情页早已传 pathId，此处对齐）
    await liveRecomputeLearner(row.id, row.pathId)
    toast.success(`「${row.name}」快照已重算`)
  } catch (e) {
    toast.error(`重算失败：${errMsg(e)}`)
  } finally {
    const next = new Set(updatingIds.value)
    next.delete(row.id)
    updatingIds.value = next
  }
}

async function recomputeAll() {
  // 审核 #14（2026-10-06）：原对 rows 全窗口（上限 500 人）逐个顺序重算——无上限、无中止、
  // 无失败名单，进度只写在按钮文案里，离开页面循环仍在跑。改为：按当前筛选命中计数、
  // 超阈值提示分批、可中止、失败行进 toast 明细、批量中禁用行内重算。
  const targets = filtered.value
  if (recomputingAll.value || !targets.length) return
  const confirmed = await askConfirm({
    title: '重算学习状态快照',
    message: `确认重算当前筛选命中的 ${targets.length} 位学习者的状态快照？\n将逐个重新生成统计快照（不会重复发起课程对话），耗时取决于人数，开始后可随时点「停止」中止。`
      + (targets.length > 50 ? `\n当前命中 ${targets.length} 人（超过 50），建议先筛选分批。` : ''),
    confirmText: `重算 ${targets.length} 人`,
    danger: false
  })
  if (!confirmed) return
  recomputingAll.value = true
  recomputeAbort.value = false
  recomputeProgress.value = 0
  recomputeTotal.value = targets.length
  const failed: string[] = []
  let ok = 0
  try {
    for (const r of targets) {
      if (recomputeAbort.value) break
      updatingIds.value = new Set(updatingIds.value).add(r.id)
      try {
        // 循环内只调重算接口、不刷列表：liveRecomputeLearner 每次附带全量重拉学习者域，
        // N 人重算会触发 N 次全量请求；改为循环结束统一刷新一次。pathId 与单行重算同口径。
        await adminLearnerModelsApi.recompute(r.id, r.pathId ? { pathId: r.pathId } : undefined)
        ok++
      } catch {
        failed.push(r.name || r.id)
      } finally {
        const next = new Set(updatingIds.value)
        next.delete(r.id)
        updatingIds.value = next
        recomputeProgress.value++
      }
    }
    // 循环结束统一刷新一次（与列表同口径）
    try {
      await refreshLiveLearners()
    } catch {
      toast.error('重算完成，但列表刷新失败，请手动刷新')
    }
    const stopped = recomputeAbort.value ? '已停止：' : '重算完成：'
    if (failed.length) {
      const shown = failed.slice(0, 3).join('、')
      toast.error(`${stopped}${ok} 成功 · ${failed.length} 失败（${shown}${failed.length > 3 ? ' 等' : ''}）`)
    } else if (recomputeAbort.value) {
      toast.error(`${stopped}${ok} 成功 · ${targets.length - ok} 未执行`)
    } else {
      toast.success(`已重算 ${ok} 个快照`)
    }
  } finally {
    recomputingAll.value = false
    recomputeAbort.value = false
    recomputeTotal.value = 0
  }
}

/* 供单测直接断言「当前进度」主标题与历史进度副注规则（2026-11-09 审计 QW4），无需整页挂载 */
defineExpose({ progressMainTitle, progressNote })
</script>

<style scoped>
.lc-row { cursor: pointer; }
/* 键盘可达（对齐 gc-row/oc-row 判例）：行可聚焦，焦点态描边提示当前位置 */
.lc-row:focus-visible { outline: 2px solid var(--mk-blue); outline-offset: -2px; }
/* ================= 一屏工作台（2026-10-04 用户拍板「观测栏 + 排查表格」） =================
   lc-body 为 flex 列：表格区（lc-tablewrap，带 mk-table-scroll 保 sticky 表头）内滚升入首屏；
   观测栏（置信度分段条）2026-10-05 随「分段条在上」移出卡到页面级（lc-analytics 随撤，
   页面级间距由 .mk-page 的 --mk-stack-gap 统一供）；逐人条形排行与竖向直方图整层退役。 */
.lc-body { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; }
/* lc-body 里的整页空态：吃掉表区剩余高度并居中（同共享的 .mk-card--fill > .mk-empty--min 口径；
   本页空态挂 lc-body 而非卡片直下，故需补一条，2026-10-24 全站空态收齐） */
.lc-body > .mk-empty--min { flex: 1; min-height: 0; }
/* 失败态外层：只用来挂后端原文的悬停提示（原文不上屏，见 live.ts errMsg 的 RAW_ERROR_RE） */
.lc-fail { flex: 1; min-height: 0; display: flex; }
.lc-fail > .mk-empty--min { flex: 1; min-height: 0; }
/* 2026-11-09 审计 #1：表格滚动区底部加渐隐遮罩与留白，最后一行不被腰斩贴着分页栏。
   保留内部滚动（mk-card--fill 固定卡高，改页面级滚动会让表格溢出卡体而非整页滚动，反而破坏壳体）。
   留白 16px 大于遮罩渐隐区 12px，渐隐只落在空白区，不裁任何字形。 */
.lc-tablewrap {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding-bottom: 16px;
  -webkit-mask-image: linear-gradient(to bottom, black 0, black calc(100% - 12px), transparent 100%);
  mask-image: linear-gradient(to bottom, black 0, black calc(100% - 12px), transparent 100%);
}
/* 固定列宽下单元格自身就是截断边界，行内 max-width 再收一档只会更早截断 */
.lc-task .mk-cell-sub { max-width: 100%; }
/* 原型 .tbl td：nowrap（表自动布局判例见 Users.vue；长内容由上方 max-width 截断兜底）。
   2026-10-05 CM6：收敛为全局修饰类 .mk-table--nowrap（表元素已挂该 class）。 */
/* （原页头计数锚点 .mk-status__meta-link 的暗色覆盖随死状态条删除；
   该暗色规则早已提升为 shared.css 全局，其余页面的计数锚点不受影响） */
/* 趋势列（2026-11-30）：纯文字，正常态弱化；只有「下降」是异常，才着红。 */
.lc-trend { font-size: var(--mk-admin-fs-body); font-weight: 400; color: var(--mk-muted); white-space: nowrap; }
.lc-trend--down { color: var(--mk-red); font-weight: 400; }
/* 疲劳列：低疲劳是常态，不挂徽章不抢色；中 / 高由共享徽章承担琥珀 / 红。 */
.lc-fatigue { font-size: var(--mk-admin-fs-body); white-space: nowrap; }
.lc-fatigue--low { color: var(--mk-muted); }

/* 主任务与风险摘要都是「一眼要读完」的句子：两行截断（title 仍有全文），
   不再用单行 nowrap 把语义切成半句（2026-10-24 复核）。
   2026-10-26 有数据走查：主行两行 + 副行一行 = 93px，而同行其他行是 68px，
   一张表里两种行高看起来像排版坏了 → 当时给整格加了 44px 限高。
   2026-11-02 P1-7：这个限高只够两行主任务，路径副行和「共 N 条路径」角标被整段裁掉
   （裁剪不报错，所以一直没人发现）。行高的边界交给下面的主行 clamp 就够：最多两行主任务
   + 一行路径/角标，不会被当页最长的那条任务撑高，也不再裁掉信息。 */
.lc-table .lc-task .progress-title {
  font-weight: 400;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  white-space: normal;
  overflow: hidden;
  overflow-wrap: anywhere;
}
.risk-text {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  /* 中性正文色（2026-12-05 降噪）：原为琥珀色，整列几十行一起刷成亮黄，
     整张表右半边一片告警，读起来像每一行都出了事故。
     风险摘要是「这个人在哪卡住了」的说明文字，不是严重度——严重度由「需关注」KPI
     与风险行筛选项表达。需要强调时靠内容本身（「等 5 个概念掌握薄弱」已被读到）。 */
  color: var(--mk-ink);
  font-size: var(--mk-admin-fs-body);
  max-width: 100%;
  overflow: hidden;
  white-space: normal;
  overflow-wrap: anywhere;
}
/* 固定列宽（2026-10-22 与教学组三表同判例）：学习者/当前进度/置信/风险四列在 auto 布局下
   按当页最长内容分宽（风险摘要曾把列撑到 180px 上限），翻页整表跳动；fixed 后按表头定死。
   宽度按 1280 现值校准并留余量，1200 档无横滚。 */
/* 2026-10-24 视觉修复：趋势/置信/更新三列在多数行是短读数，把宽度让给学习者、当前进度
   与风险摘要（风险文案此前 150px 内被 ellipsis 截成半句）；总宽基本不变避免 1280 横滚。 */
.lc-c-learner { width: 200px; }
.lc-c-progress { width: 190px; }
.lc-c-trend { width: 66px; }
.lc-c-fatigue { width: 52px; }
.lc-c-conf { width: 115px; }
.lc-c-risk { width: 174px; }
.lc-c-updated { width: 68px; }
@media (max-width: 1279px) {
  /* 1200 档：学习者/进度/风险三列各收一档，表格不横滚、操作列保持可见 */
  .lc-c-learner { width: 115px; }
  .lc-c-progress { width: 175px; }
  .lc-c-risk { width: 170px; }
}
/* 操作列宽度由全局 .mk-c-act 统一（2026-10-27） */
/* fixed 档里列宽即契约：换行格 min-width 会把短内容顶出单元格 */
.lc-table .mk-cell-text--wrap, .lc-table .mk-cell-main .mk-cell-text--wrap { min-width: 0; max-width: 100%; }
/* 更新列：相对时间不换行（"4 分钟前"拆行问题）；2026-11-30 去掉绿点，只留安静文本 */
.lc-updated { white-space: nowrap; color: var(--mk-faint); font-size: var(--mk-admin-fs-body); }
.lc-fresh { white-space: nowrap; color: var(--mk-muted); font-size: var(--mk-admin-fs-body); }
/* 测试账号的 disabled 占位：只占宽保证「详情」竖线对齐，不再像一个可点动作 */
.conf { display: inline-flex; align-items: center; gap: var(--wf-space-1); font-variant-numeric: tabular-nums; font-weight: 400; color: var(--mk-muted); cursor: help; }
/* 「证据不足」（2026-12-05 降噪）：原是琥珀实心底 + 700 字重，与「异常」同级，
   一屏几十行连排成一条黄色带。它是次级说明（这个数别太当真），不是待处理异常——
   退成极浅灰软标：仍在，但不抢「需关注 / 异常」的注意力。 */
.conf__lack {
  font-style: normal;
  font-size: var(--mk-admin-fs-aux);
  font-weight: 400;
  color: var(--mk-muted);
  background: var(--mk-surface-3);
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-sm);
  padding: 1px 6px;
  margin-left: 6px;
}
.conf--low { color: var(--mk-muted); }
/* 置信格左对齐：百分比 + 「证据不足」徽章左缘起排，各行读数同起点；
   原 56px 迷你条已撤（2026-10-22 用户「信息密度比较高」）——数值本身已带两位有效数字，
   条只重复了同一读数一次，且低置信行多了徽章把条推来推去。 */
.lc-conf-cell { text-align: left; }

@media (min-width: 2000px) {
  .risk-text { font-size: var(--mk-admin-fs-body); }
}

/* ================= C2 站内提醒动线 ================= */
/* 2026-10-27 用户「干预还两种颜色，是干嘛呢」：风险行把「干预」染琥珀只重复了左侧风险列，
   动作本身没有第二种语义——已撤 .lc-intervene--hot，所有行动作统一 .mk-link 蓝。 */
.lc-iv__risk {
  display: grid;
  gap: var(--wf-space-1);
  padding: 10px 12px;
  border-radius: var(--wf-radius-xl);
  background: var(--mk-amber-bg);
  border: 1px solid color-mix(in srgb, var(--mk-amber) 30%, var(--mk-line));
  color: var(--mk-amber);
}
.lc-iv__risk--hot { background: var(--mk-red-bg); border-color: color-mix(in srgb, var(--mk-red) 30%, var(--mk-line)); color: var(--mk-red); }
.lc-iv__risk strong { font-size: var(--mk-fs-micro); font-weight: 800; letter-spacing: 0.04em; }
.lc-iv__risk span { font-size: var(--mk-fs-micro); line-height: 1.6; }
.lc-iv__actions { display: flex; gap: var(--wf-space-2); flex-wrap: wrap; }
/* 可点 KPI 的选中态：蓝只给可交互与选中（2026-10-26：KPI 即筛选入口） */
.lc-kpi--on { border-color: var(--mk-blue); }
/* 本页是 6 张卡的 KPI 带，共享原语的 180px 换行基准下，1280 与 1440 两档都只排得下 5 张，
   第 6 张独占第二行并被 flex-grow 拉成整行（卡面 986px 里只有「数据覆盖率 27%」约 90px 内容，
   2026-11-03 视觉走查）——正是外部评审在「访问与注册」点出的「左挤右空大白板」同款。
   收到 150px：1280 内容宽 986 恰好容得下 6×151 + 5×16 间距，六个读数一行读齐。 */
.lc-kpi > * { flex-basis: 150px; }
</style>
