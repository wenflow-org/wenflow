<template>
  <div v-if="detailError" class="mk-page ld">
    <!-- 返回入口在壳层顶栏（面包屑 back）；错误态保留重试 -->
    <MkEmptyState
      tone="error"
      title="详情加载失败"
      description="暂时无法获取该学习者的完整档案。"
      action-text="重试"
      @action="retrySoftReload"
    />
  </div>
  <div v-else-if="loading" class="mk-page ld">
    <!-- 审核 #25（2026-10-06）：整页加载改用骨架屏（与同页「账号与许可」区块骨架同源），不再 spinner + 文字——同一详情页两种加载语言，且切人/刷新会先转圈再出骨架。
         版式对齐 hero(identity) / statstrip(cards×4) / 页签内容(cards×2) 的实际高度。 -->
    <div class="ld-skel" aria-hidden="true">
      <MkSkeleton variant="identity" :avatar="48" />
      <MkSkeleton variant="cards" :count="4" :h="64" :cols="4" :radius="10" />
      <MkSkeleton variant="cards" :count="4" :h="140" :cols="2" :radius="12" />
    </div>
  </div>
  <div v-else-if="d" class="mk-page ld" :class="{ 'ld--fit': tab === 'graph' && !graphEmergentCandidates.length && (graphLoading || graphError || graphViewNodes.length > 0) }">
    <!-- 同一学习者切路径作用域失败：保留上次数据，但常驻标旧，不能只靠会消失的 toast -->
    <div v-if="softReloadFailed" class="mk-alert mk-alert--row" role="alert">
      <span class="mk-alert__msg">当前路径数据读取失败，以下为上次结果</span>
      <button type="button" class="mk-alert__btn" @click="retrySoftReload">重试</button>
    </div>

    <!-- 页头身份 / 趋势疲劳 / 账号事实行（2026-12 拆分：LearnerSummaryHeader） -->
    <LearnerSummaryHeader
      :d="d"
      :sparse-account="sparseAccount"
      :trend-text="trendText"
      :trend-badge="trendBadge"
      :fatigue-badge="fatigueBadge"
      :snapshot-label="snapshotLabel"
      :snapshot-badge="snapshotBadge"
      :snapshot-hint="snapshotHint"
      :account-fields="accountFields"
      :copy-btn-text="copyBtnText"
      :linked-virtual-profile="linkedVirtualProfile"
      :recomputing="recomputing"
      @copy-account-field="copyAccountField"
      @open-virtual-profile="openVirtualProfile"
      @recompute="recompute"
    />

    <!-- 页级 statstrip 已撤（2026-10-11 用户走查「拿掉不要了」）：四格读数的实体都在归属页签
         （路径进度→概览当前进度卡、知识信号→证据信号卡、复习到期→记忆与复习、最近会话→教学会话），
         常驻条整条成为纯复读；跨页签定位由页签栏本身承担。历史：P2（2026-10-04）曾按账号轴隐藏、
         2026-10-05 收敛共享 MkStatStrip、2026-10-11 上午重设计为四格可点条，同日整体撤除 -->

    <!-- Tab 栏（6 → 3 合并：总览 / 画像 / 证据；旧 tab 名由 normalizeLearnerTab 重定向）。
         形态换 MkSubTabs（newui/admin 下划线式，替换胶囊 mk-pill）。

         路径作用域（页级开关）挂在本行右端（2026-10-24 用户「这个切换位置换一下」）：
         它和页签同属「看哪一块」的导航层，单独占一行会在 hero 与页签之间多出一条空带；
         窄屏放不下时整组换行并右对齐。一个学习者可并存多条路径，原先页面焊死在「当前路径」上——
         读者既看不见还有别的路径、也切不过去（只有图谱一处自带路径轨）。本开关驱动
         「概念掌握 / 证据 / 当前进度 / 图谱 / 教学会话」；记忆与行为基线不随它走（见 title）。

         概览这类按单条路径读的页签不提供跨路径档：学习者模型快照**没有跨路径聚合口径**——不传 pathId 时
         后端自动回落到「该学习者 status=active 且 updatedAt 最新的那条」
         （LearnerKnowledgeMemoryService.build 的 path 解析：
         `input.learningPathId ? findUnique : findFirst(active, updatedAt desc)`），是回落不是求和。
         给一个做不出区别的档位等于假动作，故概览只做「选哪一条」。
         证据 / 图谱 / 教学会话 / 记忆四页签的端点真接受 pathId=null，那一档叫「全部路径汇总」。 -->
    <div class="ld-tabbar">
      <MkSubTabs
        :tabs="tabs.map((t) => ({ key: t.id, label: t.label }))"
        :model-value="tab"
        id-base="ld"
        @update:model-value="switchTab"
      />
      <!-- 2026-11-09 走查（全局筛选器悖论）：这个下拉放在页签行右端，位置读起来像「管这一页」，
           而「画像」「记忆与调度」两页的数据根本不按路径取（后端快照是学习者级）；
           于是同一屏上到处写着「不随『路径范围』收窄」，控件却一直摆着——读者分不清它到底管什么。
           判据：**只在受它控制的三页签出现**（概览 / 证据 / 图谱 / 教学会话），
           不受控的两页签不渲染这个控件，页面也就不会出现自相矛盾的承诺。
           2026-11-30：证据/图谱/教学会话补「全部路径」档（这些端点本就支持 pathId=null
           的跨路径口径）；概览仍按单条路径读，切回来会复位到最近活跃路径。
           2026-12-05（记忆与调度 P0-4）：memory 页签的行集本来就按路径收窄，
           控件却在这里被隐藏——20 条痕迹被静默压成 2 条，卡头还写「全部路径」。
           现在它归入受控页签，筛选口径与操作入口同屏。 -->
      <div v-if="scopeAppliesToTab" class="ld-scope" role="group" aria-label="路径范围">
        <label class="ld-scope__label" for="ld-scope-path">路径范围</label>
        <div class="ld-scope__select">
          <MkSelect
            id="ld-scope-path"
            :model-value="scopeSelectValue"
            :options="scopeSelectOptions"
            placeholder="该学习者暂无学习路径"
            aria-label="路径范围"
            block
            :disabled="pathOptionsLoading || !pathOptions.length"
            @update:model-value="onScopeSelect"
          />
        </div>
        <!-- 路径选项加载态走共享原语，转圈挂在选择器之后：选择器不被挤位 -->
        <MkLoading v-if="pathOptionsLoading" inline min />
        <!-- 取数失败不复用「暂无」占位（2026-11-22 审计）：就地报错 + 重试 -->
        <span v-else-if="pathOptionsError" class="ld-scope__error" role="alert">
          路径清单读取失败
          <button type="button" class="mk-link" @click="retryPathOptions">重试</button>
        </span>
      </div>
    </div>

    <!-- ============ 总览：进度 + 概念掌握图形 + 活跃 + 会话 + 建议行动 ============ -->
    <div v-if="tab === 'overview'" class="ld-grid" id="ld-panel-overview" role="tabpanel" aria-labelledby="ld-tab-overview">
      <div class="ld-col">
        <section class="mk-card">
          <div class="mk-card__head">
            <h3 class="mk-card__title">路径进度</h3>
            <!-- 审核 #22（2026-10-06）：原「学习路径」页签读数并入本卡——里程碑分母 + 路径状态徽章
                 （页签已撤，下钻入口即右侧「查看路径结构 →」，同页不再复读一处卡片栅格）
                 2026-11-30 左分右总：标题由「当前进度」改「路径进度」，与右栏「学习状态汇总」
                 的全局身份分开——本卡只读当前选中路径。 -->
            <span
              v-if="pathInfo && pathInfo.total"
              class="mk-card__meta"
              :title="`里程碑完成 ${pathInfo.done}/${pathInfo.total}`"
            >里程碑 {{ pathInfo.done }}/{{ pathInfo.total }}</span>
            <span
              v-if="currentPathId && pathInfo"
              class="mk-badge"
              :class="`mk-badge--${pathStatus.tone}`"
              :title="`路径状态：${pathStatus.text}`"
            >{{ pathStatus.text }}</span>
            <!-- P2（2026-10-04 全站评审）：卡头 0% badge 与阶段/「正在做」两行撤——正上方 statstrip
                 已逐项承载同三个事实（0% / 阶段 / 任务），卡内只留增量：路径名 + 里程碑分母 + 进度条 -->
            <button v-if="currentPathId" type="button" class="mk-link" @click="openPathDetail">查看路径结构 →</button>
          </div>
          <div v-if="currentPathId" class="ld-progress">
            <strong>{{ d.path }}</strong>
            <!-- 2026-11-09 走查：进度条光秃秃一根蓝条，没有百分比也没有任务数。
                 根因是 2026-10-04 那次「卡头 0% badge 撤除」的理由写的是「正上方 statstrip
                 已承载 0% / 阶段 / 任务」——而那条页级 statstrip 在 2026-10-11 就整体撤了，
                 理由随参照物一起消失，读数却没人补回来。这里把百分比补回条子右端（读数字，
                 不是读长度），任务数仍由下面的「当前里程碑」一行承担。 -->
            <div class="ld-progress__row">
              <span class="mk-minibar ld-progress__bar"><i class="mk-minibar__fill" :style="{ width: d.pct + '%' }"></i></span>
              <span class="ld-progress__pct mono" :title="`路径进度 ${d.pct}%`">{{ d.pct }}%</span>
              <!-- 2026-11-30：100% 与路径状态「学习中」同屏会被读成「已学完却仍在校验」。
                   100% 是「已生成任务全部完成」，不是全部课程学完；把任务/阶段分母搬到数字旁说明口径。 -->
              <span
                v-if="d.pct >= 100 && pathInfo && pathInfo.total && d.taskTotal"
                class="ld-progress__note"
                :title="`路径进度 100% 表示已生成的 ${d.taskTotal} 个任务全部完成，不是全部课程学完。阶段按里程碑统计。`"
              >已生成任务 {{ d.taskDone }}/{{ d.taskTotal }}（阶段 {{ pathInfo.done }}/{{ pathInfo.total }}）</span>
            </div>
            <p v-if="milestoneTasks" class="ld-progress__task">当前里程碑：已完成 {{ milestoneTasks.done }}/{{ milestoneTasks.total }} 个任务</p>
          </div>
          <!-- 无路径时不画 0% 进度条（2026-12-02）：全宽空进度条会被读成「有一个刚开始的路径」 -->
          <p v-else class="mk-empty mk-empty--line">{{ '尚未开始学习' }}</p>

          <!-- 学习路径卡片组（2026-11-11 P1）：原先路径切换只藏在页签行的下拉里，
               读者看不见名下还有别的路径、也读不到各自的里程碑/任务/最近活动。
               一张卡一条路径，点击即切页级路径范围（既有 watch 重读）；当前路径有「当前」标识。
               只有一条路径时不重复铺卡，主卡已经承载全部信息。 -->
          <div v-if="pathCardRows.length > 1" class="ld-pathcards" role="group" aria-label="学习路径">
            <div class="ld-pathcards__head">
              <span class="ld-pathcards__title">学习路径</span>
              <span class="ld-pathcards__actions">
                <span class="ld-pathcards__meta">{{ pathCardRows.length }} 条</span>
                <!-- 2026-12-02：几十条路径全量平铺会把单卡挤到折行、顶飞下方路径详情。
                     默认只露最近活跃的一行（4 张），其余按需展开；页签行的「路径范围」下拉仍是完整清单。 -->
                <button
                  v-if="pathCardRows.length > PATH_CARD_ROW_LIMIT"
                  type="button"
                  class="mk-link"
                  :aria-expanded="pathCardsExpanded"
                  @click="pathCardsExpanded = !pathCardsExpanded"
                >{{ pathCardsExpanded ? '收起' : `展开全部 ${pathCardRows.length} 条` }} ▾</button>
              </span>
            </div>
            <div class="ld-pathcards__grid">
              <button
                v-for="p in visiblePathCards"
                :key="p.id"
                type="button"
                class="ld-pathcard"
                :class="{ 'ld-pathcard--selected': p.isSelected }"
                :aria-pressed="p.isSelected"
                :title="`查看「${p.title}」的路径数据`"
                @click="selectScopePath(p.id)"
              >
                <span class="ld-pathcard__top">
                  <strong class="ld-pathcard__title">{{ p.title }}</strong>
                </span>
                <span class="ld-pathcard__badges">
                  <span class="mk-badge" :class="`mk-badge--${p.statusTone}`">{{ p.statusLabel }}</span>
                  <!-- 2026-11-30：学习者「最近活跃」不是「正在查看」。前者是用户级事实，
                       用浅灰轻标签；实心蓝高亮唯一留给页级正在查看的路径（p.isSelected）。
                       2026-12-05：标签从标题行移到枚举行——标题独占整行宽度，不再被挤成
                       「图」单字掉到第二行。 -->
                  <span v-if="p.isCurrent" class="ld-pathcard__recent">最近活跃</span>
                  <span v-if="p.isSelected" class="ld-pathcard__on">正在查看</span>
                </span>
                <!-- 正在查看的那条不再复读里程碑 / 任务 / 百分比：卡片顶部的进度条与卡头
                     已经是同一组读数（2026-12-05 走查「同屏三遍」）。其余路径保留读数，
                     因为它们在别处看不到。 -->
                <span v-if="!p.isSelected" class="ld-pathcard__stats">
                  <span>里程碑 <b>{{ p.milestoneText }}</b></span>
                  <span>任务 <b>{{ p.taskText }}</b></span>
                  <span title="按已生成的子任务计算。学习者端「整体进度」按全部阶段加权，数值通常更小">完成 <b>{{ p.pct }}%</b></span>
                </span>
                <span class="ld-pathcard__activity" :title="p.activityTitle || undefined">最近活动 {{ p.activityText }}</span>
              </button>
            </div>
          </div>
        </section>

        <section class="mk-card">
          <div class="mk-card__head">
            <h3 class="mk-card__title">概念掌握</h3>
            <span class="mk-card__meta" :title="conceptScopeTitle">{{ conceptBars.length }} 个已进入教学 · {{ conceptScopeMeta }}</span>
          </div>
          <!-- T2 硬约束 2：结论行常驻（数字全部由 conceptBars 的 band 派生，与证据四档/图谱同源） -->
          <p v-if="conceptBars.length" class="mk-section__conclusion">
            {{ conceptBandSummary }}。
          </p>
          <!-- 极简分段掌握条：只表达四档比例，不重复逐个概念明细（明细在图谱节点详情）。 -->
          <div
            v-if="conceptBars.length"
            class="ld-conceptbar"
            role="img"
            :aria-label="`概念掌握分布：${conceptBandSummary}`"
          >
            <span
              v-for="s in conceptBandSegments"
              :key="s.band"
              class="ld-conceptbar__seg"
              :class="`is-${s.band}`"
              :style="{ flexGrow: s.count }"
              :title="`${CONCEPT_BAND_LABEL[s.band]} ${s.count} 个`"
            ></span>
          </div>
          <!-- 逐概念明细已并入「知识图谱」页签的节点详情（2026-10-20 用户拍板）：
               可迁移 / 误解风险 / 证据数三样与侧栏的记忆强度、提取练习是同一个概念的读数，
               同一份事实只在一个地方出现；本卡只留上面那行结论与概念总数 -->
          <button
            v-if="conceptBars.length"
            type="button"
            class="mk-link ld-concepts__more"
            @click="tab = 'graph'"
          >去图谱逐个查看 →</button>
          <p v-else class="mk-empty mk-empty--line">
            {{ '暂无概念掌握数据' }}
          </p>
        </section>

        <!-- 最近会话（真实接口 userId 过滤）：填平原左栏下方空旷，行点击下钻只读座舱 -->
        <section class="mk-card">
          <div class="mk-card__head">
            <h3 class="mk-card__title">最近课堂</h3>
            <span class="mk-card__meta">
              <MkLoading v-if="ldSessLoading" inline min text="加载中…" />
              <template v-else-if="ldSessError">加载失败 <button type="button" class="mk-link" @click="retryLdSessions">重试</button></template>
              <!-- 「最近」语义恒在：左栏只取有效会话窗口前 5 条，裸「N 条」会被读成总量 -->
              <!-- 0 条时不写「最近 0 节」：条数为零的事实由下面的单行空态承担 -->
              <template v-else-if="recentSessionRows.length">{{ sessionPreviewMeta }}</template>
            </span>
          </div>
          <!-- 审核 #23（2026-10-06）：原卡头 MkLoading + MkRowList :loading 同时出两个转圈——
               卡头文案保留为全卡唯一加载信号，列表 loading 撤；同时把空态挂起条件补上
               ldSessLoading，避免加载中先闪「暂无教学会话」 -->
          <!-- 2026-12-02：空态收敛为单行（原「暂无课堂」+ 副行说明 + 卡头「最近 0 节」三处重复） -->
          <MkRowList :empty="!recentSessionRows.length && !ldSessLoading && !ldSessError" :empty-text="discardedHiddenCount ? '暂无有效课堂' : '暂无课堂记录'">
            <MkRow
              v-for="s in recentSessionRows"
              :key="s.id"
              clickable
              :title="s.topic"
              :sub="s.subText"
              :time="s.startAgo"
              @click="openSessionPreview(s.id)"
            >
              <template #lead>
                <span class="mk-badge" :class="sessBadgeCls(s.status)">{{ statusText(s.status) || '—' }}</span>
              </template>
              <template #trail>
                <span :title="s.startAbs || undefined">{{ s.startAgo }}</span>
              </template>
            </MkRow>
          </MkRowList>
        </section>

        <!-- 路径与目标事件（2026-11-30 左分右总；2026-12-05 合卡）：
             原先「最近目标对话」与「路径与目标事件」是两张 91px / 366px 的卡，读的却是
             同一段叙事——当前路径下产生过哪些目标对话、路径随后怎么变。合成一张卡：
             上半段是目标对话（可点进只读座舱），下半段是路径/目标域事件时间线。
             对象轴与时间轴仍在同一卡内分区，不混排（时间轴只收 isDomainEvidence 的事件，
             目标对话本身不在其中，合并成一条流会丢 click 入口）。 -->
        <section v-if="activityFeed.length || recentGoalRows.length || ldGoalLoading || ldGoalError" class="mk-card">
          <div class="mk-card__head">
            <h3 class="mk-card__title">路径与目标事件</h3>
            <span class="mk-card__meta">
              <MkLoading v-if="ldGoalLoading" inline min text="加载中…" />
              <template v-else-if="ldGoalError">加载失败 <button type="button" class="mk-link" @click="retryLdGoals">重试</button></template>
              <template v-else>最近 {{ activityFeed.length }} 条</template>
            </span>
          </div>
          <!-- 目标对话小节：只在本路径有目标对话时出现（无目标对话不占位、不写空态——
               下半段的事件时间线已经说明这条路径的历史） -->
          <div v-if="recentGoalRows.length" class="ld-goalsub">
            <div class="ld-goalsub__head">
              <span class="ld-goalsub__title">目标对话</span>
              <span class="ld-goalsub__meta">{{ goalPreviewMeta }}</span>
            </div>
            <MkRowList :empty="false">
              <MkRow
                v-for="g in recentGoalRows"
                :key="g.id"
                clickable
                :title="g.summary"
                :sub="g.subText"
                :time="g.createdAgo"
                @click="openSessionCockpit(g.id)"
              >
                <template #lead>
                  <span class="mk-badge" :class="sessBadgeCls(g.status)">{{ statusText(g.status) || '—' }}</span>
                </template>
                <template #trail>
                  <span :title="g.createdAbs || undefined">{{ g.createdAgo }}</span>
                </template>
              </MkRow>
            </MkRowList>
          </div>
          <!-- 路径/目标域事件时间线 -->
          <div v-if="activityFeed.length" class="ld-sessions">
            <component
              :is="s.clickable ? 'button' : 'div'"
              v-for="(s, i) in activityFeed"
              :key="i"
              class="ld-session"
              :class="{ 'ld-session--clickable': s.clickable }"
              :type="s.clickable ? 'button' : undefined"
              :title="s.clickable ? (s.preview ? '打开这条会话的只读预览' : '打开这条目标对话的运行详情') : undefined"
              @click="s.clickable && s.sessionId ? (s.preview ? openSessionPreview(s.sessionId) : openSessionCockpit(s.sessionId)) : undefined"
            >
              <span class="ld-session__dot" :class="`is-${s.tone}`"></span>
              <div class="ld-session__main">
                <strong>{{ s.titles.map((t) => evidenceTypeZh(t)).join(' + ') }}<span v-if="s.count > s.titles.length" class="ld-session__x">×{{ s.count }}</span></strong>
                <span>{{ s.result }}</span>
                <span v-if="s.concepts && s.concepts.length" class="ld-chips">
                  <span v-for="c in s.concepts.slice(0, 3)" :key="c" class="ld-chip" :title="c">{{ c }}</span>
                </span>
              </div>
              <span class="ld-session__time" :title="absTime(s.at)">{{ s.time }}</span>
            </component>
          </div>
          <!-- 两个小节都空、也没有加载/失败：这一条路径确实没有任何目标与路径事件 -->
          <p v-else-if="!recentGoalRows.length" class="mk-empty mk-empty--line">{{ '暂无目标与路径事件' }}</p>
        </section>

        <!-- 「学习者画像」kv 卡已撤（2026-10-11 走查）：邮箱与 hero 重复、层级/路径数/注册时间
             与「账号与许可」页签三重覆盖。左栏只放随路径切换的「分」视图。 -->
      </div>

      <div class="ld-col ld-col--sticky">
        <!-- （原「7 天活跃趋势」卡已移除：trend7d 无任何数据来源，恒为 0 的假卡只会渲染
             「学习者产生会话后将自动生成」的误导空态；后端 profile-learner-models 无按日活跃接口） -->

        <!-- 学习状态汇总（2026-11-30 左分右总；2026-12-05 证据页去重）：
             四读数 + 四线趋势图在这里一次讲完。此前同一份 LSS/KTL/LF/LSB 在证据页底部的
             「学习压力记录」又画了一遍（连区间切换和图例一起），概览右栏只有四个数字、
             证据页底部却是一整张 260px 高的图——同一批读数两个家，且概览那栏下半截空着。
             现在数据源与区间切换都归这里，证据页底部整组撤除。 -->
        <section v-if="dynamicState" class="mk-card">
          <div class="mk-card__head">
            <h3 class="mk-card__title">学习状态汇总</h3>
            <!-- 四码不在卡头复读：2×2 每格的标签各带码（LSS 学习压力…），卡头只说到来源与取样时刻 -->
            <span class="mk-card__meta" :title="latestLoadPoint
              ? `全部路径汇总，四项读数取最新一条学习压力记录，与下方曲线同源。\n虚拟档案页的读数取自单次会话，两处口径不同，数值本就不相等。`
              : loadCaliberTitle">
              {{ latestLoadPoint ? `全部路径汇总 · 截至 ${latestLoadPoint.date}` : loadCaliberNote.label }}
            </span>
            <!-- 取值参考收进「?」：四格同质、看一次就够；默认收起，点开才展开。
                 用 <details> 而不是 title：键盘/读屏能展开，触控也不依赖悬停。 -->
            <details class="ld-lsm__help">
              <summary class="ld-lsm__help-btn" aria-label="取值参考" title="取值参考">?</summary>
              <ul class="ld-lsm__help-pop">
                <li v-for="r in learningStateRows" :key="r.label"><b>{{ r.label }}</b> · {{ r.hint }}</li>
              </ul>
            </details>
          </div>
          <div class="ld-lsm">
            <div v-for="r in learningStateRows" :key="r.label" class="ld-lsm__cell" :data-tone="r.tone">
              <div class="ld-lsm__cell-head">
                <span class="ld-lsm__label">{{ r.label }}</span>
                <span class="ld-lsm__band">{{ r.bandLabel }}</span>
              </div>
              <strong class="ld-lsm__val">{{ r.value }}</strong>
            </div>
            <!-- 2026-11-11（困惑测试 #11）：四值全「—」而卡头写「取样 刚刚」，读者以为漏数；
                 缺观测是真状态，要说出来。 -->
            <p v-if="!metricsScored" class="ld-lsm__empty" title="四项指标需要学习任务观测数据。快照本身已生成，不影响其它页签。">
              暂无足够课量，四项指标暂不出分
            </p>
          </div>
        </section>

        <!-- 四线趋势（2026-12-05 从证据页底部迁入）：同一批 LSS/KTL/LF/LSB 的时间序列。
             单独成卡而不是塞进「学习状态汇总」——四格读数来自快照（dynamicState），
             曲线来自 learning_metrics 日记录（evidence 接口 loadCurve），两者是不同数据源：
             快照缺失但日记录有时，曲线仍该画出来（旧证据页的卡就没有 dynamicState 前置）。
             区间切换只有图需要，跟着这张卡走。
             不再排「当前读数行」——上方四格就是当前值（同 latestLoadPoint × toDisplayHundred
             口径），图上再列一遍四个数等于同屏写两次。 -->
        <section class="mk-card ld-lsm__trend">
          <div class="mk-card__head">
            <h3 class="mk-card__title">学习压力趋势</h3>
            <!-- 区间切换是控件，不跟数据有无走：全空态下也要能点（原证据页的卡就是这样），
                 数据落在别的窗口时两张卡才能切回来。 -->
            <div class="mk-seg">
              <button type="button" class="mk-seg__item" :class="{ 'mk-seg__item--active': loadRange === 7 }" @click="loadRange = 7">近 7 天</button>
              <button type="button" class="mk-seg__item" :class="{ 'mk-seg__item--active': loadRange === 42 }" @click="loadRange = 42">42 天</button>
              <button type="button" class="mk-seg__item" :class="{ 'mk-seg__item--active': loadRange === 90 }" @click="loadRange = 90">90 天</button>
            </div>
            <span v-if="hasLoad && loadDisplayDay" class="ld-load__chip" :class="`ld-load__chip${loadZoneChip.cls}`" :title="loadZoneChip.title">
              {{ loadZoneChip.text }}
            </span>
          </div>
          <div v-if="hasLoad" class="ld-lsm__trend-body">
            <MkChart :option="loadChartOption" height="200px" />
            <div class="ld-load__zones">
              <span><i class="ld-load__dot is-lss"></i>{{ LOAD_ZONE_LSS }}</span>
              <span><i class="ld-load__dot is-ktl"></i>{{ LOAD_ZONE_KTL }}</span>
              <span><i class="ld-load__dot is-lf"></i>{{ LOAD_ZONE_LF }}</span>
              <span :title="LOAD_ZONE_LSB_TITLE"><i class="ld-load__dot is-lsb"></i>{{ LOAD_ZONE_LSB }}</span>
            </div>
          </div>
          <!-- 无日记录时卡仍在（原证据页那张卡也这样）：整块不渲染会让概览右栏
               在零课量账号下少一块，读者分不清「没有数据」还是「页面坏了」。 -->
          <p v-else class="mk-empty mk-empty--line">{{ '暂无压力记录' }}</p>
        </section>

        <!-- 2026-11-09 页签裁并：原「账号与许可」页签（UserAccountPane）的账户基础字段并入概览右栏，
             复用共享 .mk-facts 六格 kv；原「建议行动」卡与「画像」页签的建议内容重复，已移除。 -->
        <!-- 账号信息卡已撤（2026-12-05 六页签去重）：六项账号级静态属性收进页头
             hero 的事实行（见上方 #facts 槽），概览右栏不再为「这个账号是谁」单开一张卡。 -->

        <!-- 「关联实体」卡已撤（2026-10-11 用户走查）：两个入口分别是本页「账号与许可」「证据」
             页签的跳转——同一实体的自有页签不该以"关联记录"形态复读页签栏 -->
      </div>
    </div>

    <!-- ============ 画像：认知 + 偏好情绪 + 行为历史 + 课程控制 + 派生 + 记忆 + 教学建议 ============ -->
    <div v-else-if="tab === 'profile'" class="ld-tabpage" id="ld-panel-profile" role="tabpanel" aria-labelledby="ld-tab-profile">
      <template v-if="profile">
        <!-- 2026-10-10 走查：零证据账号的画像卡直渲先验常量（自评准确度=准确 / 平均响应=10s…），
             逐卡阅读易把先验当成实测。
             2026-10-11 走查：六张 kv 卡改双列栅格，六张散卡并为三张（卡内 .ld-pf-sub 双列子组），
             叙述洞察为第四卡；FSRS 表撤（记忆与复习页签单源）；概念信号与背景迁证据页签；
             教学控制/强调避免迁概览建议行动。
             2026-11-02 P1-8：卡头那枚「初始默认值」徽章只看「证据列表为空」——有目标对话、
             还没上过课时，认知/偏好来自对话（实测）而行为基线仍是默认常量，一枚徽章会把整卡
             一起标错。改为逐格标注（后端 profileSources 逐字段判来源），每行自己说这一格是不是默认值。 -->
        <div class="ld-pf-grid">
        <section class="mk-card">
          <div class="mk-card__head">
            <h3 class="mk-card__title">认知与偏好</h3>
            <span v-if="cognitiveMeta" class="mk-card__meta" :title="cognitiveMetaTitle">{{ cognitiveMeta }}</span>
          </div>
          <div class="ld-pf-sub">
            <div>
              <h4 class="ld-pf-sub__h">认知特征</h4>
              <div class="ld-kv">
                <div v-for="kv in cognitiveRows" :key="kv.label" class="ld-kv__row">
                  <span>{{ kv.label }}</span>
                  <!-- 2026-11-09 走查：原来每一格后面缀一枚「初始默认值」胶囊，实测同屏 11 枚，
                     把真正要看的数值淹掉。改为「默认值用灰字」+ 卡头一句说明（见各卡 mk-card__meta），
                     一格一个字都不多写。 -->
                  <strong :class="{ 'ld-kv__val--prior': kv.prior }" :title="kv.hint || (kv.prior ? PRIOR_FIELD_TITLE : undefined)">{{ kv.value }}<em v-if="kv.derived" class="ld-kv__derived" :title="DERIVED_FIELD_TITLE">{{ DERIVED_FIELD_LABEL }}</em></strong>
                </div>
              </div>
            </div>
            <div>
              <h4 class="ld-pf-sub__h">偏好与情绪</h4>
              <div class="ld-kv">
                <div v-for="kv in preferenceRows" :key="kv.label" class="ld-kv__row">
                  <span>{{ kv.label }}</span>
                  <!-- 2026-11-09 走查：原来每一格后面缀一枚「初始默认值」胶囊，实测同屏 11 枚，
                     把真正要看的数值淹掉。改为「默认值用灰字」+ 卡头一句说明（见各卡 mk-card__meta），
                     一格一个字都不多写。 -->
                  <strong :class="{ 'ld-kv__val--prior': kv.prior }" :title="kv.hint || (kv.prior ? PRIOR_FIELD_TITLE : undefined)">{{ kv.value }}<em v-if="kv.derived" class="ld-kv__derived" :title="DERIVED_FIELD_TITLE">{{ DERIVED_FIELD_LABEL }}</em></strong>
                </div>
              </div>
            </div>
          </div>
        </section>
        <section v-if="curriculumRows.length || liveControlRows.length" class="mk-card">
          <div class="mk-card__head">
            <h3 class="mk-card__title">课程控制</h3>
            <span v-if="anyPrior(curriculumRows)" class="mk-card__meta" :title="PRIOR_FIELD_TITLE">{{ PRIOR_LEGEND }}</span>
            <!-- 8 项来自同一份快照推导：后缀挂一次在卡头，不再每行重复「规则推导」 -->
            <span v-if="dynamicRows.length" class="mk-card__meta" :title="metricsObserved ? DERIVED_FIELD_TITLE : PRIOR_FIELD_TITLE">
              {{ metricsObserved ? DERIVED_FIELD_LABEL : '初始默认值' }}
            </span>
          </div>
          <div class="ld-pf-sub">
            <div v-if="curriculumRows.length || liveControlRows.length">
              <!-- 子组标题原与卡题同名（「课程控制」套「课程控制」），删掉让第一组直接起表 -->
              <div class="ld-kv">
                <div v-for="kv in curriculumRows" :key="kv.label" class="ld-kv__row">
                  <span>{{ kv.label }}</span>
                  <!-- 2026-11-09 走查：原来每一格后面缀一枚「初始默认值」胶囊，实测同屏 11 枚，
                     把真正要看的数值淹掉。改为「默认值用灰字」+ 卡头一句说明（见各卡 mk-card__meta），
                     一格一个字都不多写。行内「规则推导」后缀同理——卡头已经挂了一枚。 -->
                  <strong :class="{ 'ld-kv__val--prior': kv.prior }" :title="kv.hint || (kv.prior ? PRIOR_FIELD_TITLE : undefined)">{{ kv.value }}</strong>
                </div>
                <!-- 当前生效调控（2026-11-23 控制面投影）：原先是三列栅格里的第四张孤卡；
                     2026-11-29 并入「课程控制」同一组，卡高不再参差，也不再多出一张只有三行的卡。 -->
                <div v-for="kv in liveControlRows" :key="`live-${kv.label}`" class="ld-kv__row">
                  <span>{{ kv.label }}</span>
                  <strong :title="kv.hint">{{ kv.value }}</strong>
                </div>
              </div>
            </div>
            <!-- 调控参数与节奏建议（2026-12-05 六页签去重）：原在证据页底部「趋势与建议」卡，
                 与本卡是同一份快照推导出的同一批调控参数——画像写「推进策略 / 节奏模式」，
                 证据页底又写「近期趋势 / 建议节奏 / 提示时机」，两处同屏不同组。
                 合并到本卡右列：左列是课程侧控制，右列是节奏与建议。 -->
            <div v-if="dynamicRows.length">
              <h4 class="ld-pf-sub__h">节奏与建议</h4>
              <div class="ld-kv">
                <div v-for="kv in dynamicRows" :key="kv.label" class="ld-kv__row">
                  <span>{{ kv.label }}</span>
                  <strong :class="{ 'ld-kv__val--prior': kv.prior }" :title="kv.hint || (kv.prior ? PRIOR_FIELD_TITLE : undefined)">{{ kv.value }}</strong>
                </div>
              </div>
            </div>
          </div>
        </section>
        <section v-if="behaviorRows.length || historyRows.length || derivedRows.length" class="mk-card ld-pf-behavior">
          <div class="mk-card__head">
            <h3 class="mk-card__title">行为基线与派生洞察</h3>
            <span v-if="anyPrior(behaviorRows, historyRows)" class="mk-card__meta" :title="PRIOR_FIELD_TITLE">{{ PRIOR_LEGEND }}</span>
            <span class="mk-card__meta" :title="allPathsScope.title">{{ scopePathId ? '行为基线跨全部路径' : allPathsScope.label }}</span>
          </div>
          <div class="ld-pf-sub">
            <div v-if="behaviorRows.length">
              <h4 class="ld-pf-sub__h">学习行为基线</h4>
              <div class="ld-kv">
                <div v-for="kv in behaviorRows" :key="kv.label" class="ld-kv__row">
                  <span>{{ kv.label }}</span>
                  <!-- 2026-11-09 走查：原来每一格后面缀一枚「初始默认值」胶囊，实测同屏 11 枚，
                     把真正要看的数值淹掉。改为「默认值用灰字」+ 卡头一句说明（见各卡 mk-card__meta），
                     一格一个字都不多写。 -->
                  <strong :class="{ 'ld-kv__val--prior': kv.prior }" :title="kv.hint || (kv.prior ? PRIOR_FIELD_TITLE : undefined)">{{ kv.value }}<em v-if="kv.derived" class="ld-kv__derived" :title="DERIVED_FIELD_TITLE">{{ DERIVED_FIELD_LABEL }}</em></strong>
                </div>
              </div>
            </div>
            <div v-if="historyRows.length">
              <h4 class="ld-pf-sub__h">互动历史
                <span class="ld-pf-sub__scope">{{ scopePathId ? '当前路径' : allPathsScope.label }}</span>
              </h4>
              <div class="ld-kv">
                <div v-for="kv in historyRows" :key="kv.label" class="ld-kv__row">
                  <span>{{ kv.label }}</span>
                  <!-- 2026-11-09 走查：原来每一格后面缀一枚「初始默认值」胶囊，实测同屏 11 枚，
                     把真正要看的数值淹掉。改为「默认值用灰字」+ 卡头一句说明（见各卡 mk-card__meta），
                     一格一个字都不多写。 -->
                  <strong :class="{ 'ld-kv__val--prior': kv.prior }" :title="kv.hint || (kv.prior ? PRIOR_FIELD_TITLE : undefined)">{{ kv.value }}<em v-if="kv.derived" class="ld-kv__derived" :title="DERIVED_FIELD_TITLE">{{ DERIVED_FIELD_LABEL }}</em></strong>
                </div>
              </div>
            </div>
            <div v-if="derivedRows.length">
              <h4 class="ld-pf-sub__h">派生洞察</h4>
              <div class="ld-kv">
                <div v-for="kv in derivedRows" :key="kv.label" class="ld-kv__row">
                  <span>{{ kv.label }}</span>
                  <strong :class="{ 'ld-kv__val--prior': kv.prior }" :title="kv.hint || (kv.prior ? PRIOR_FIELD_TITLE : undefined)">{{ kv.value }}<em v-if="kv.derived" class="ld-kv__derived" :title="DERIVED_FIELD_TITLE">{{ DERIVED_FIELD_LABEL }}</em></strong>
                </div>
              </div>
            </div>
          </div>
        </section>
        <!-- 叙述洞察通栏卡（2026-10-11 走查：长文本与参数卡解耦——上排三张参数卡收成等高水平带，
             叙述独占通栏按语义分区 + 两栏文本流，不再把同行参数卡拉出半屏空洞） -->
        <section v-if="narrativeSections.length || historyNarrativeSections.length || narrativeScopeNotice" class="mk-card ld-pf-narr">
          <div class="mk-card__head">
            <h3 class="mk-card__title">叙述洞察</h3>
            <span v-if="narrativeSource" class="mk-card__meta" :title="narrativeSourceTitle">{{ narrativeSourceLabel }}</span>
          </div>
          <!-- 2026-11-11 多路径串台修复：叙述只取当前路径自己的目标对话；该路径没有时
               明确说「暂无」，不再把另一条路径的目标与背景搬过来充数。 -->
          <p v-if="narrativeScopeNotice" class="ld-narr-scope">{{ narrativeScopeNotice }}</p>
          <div class="ld-insights ld-insights--cols">
            <div v-for="g in narrativeFlowSections" :key="g.key" class="ld-insights__sec">
              <h4 v-if="g.label" class="ld-insights__h">{{ g.label }}</h4>
              <!-- 历史主题是课堂标题的清单（实测 8 条、单条 15–25 字），原先顿号连排成
                   一段 177 字的文本墙，条目边界读不出来。改成逐条列：
                   前 3 条常显，其余折进「展开」——需要逐条核对时再展开，不占半屏。 -->
              <template v-if="NARRATIVE_LIST_SECTIONS.has(g.label)">
                <ol class="ld-insights__list">
                  <li v-for="(t, i) in g.items.slice(0, NARRATIVE_LIST_PREVIEW)" :key="i">{{ t }}</li>
                </ol>
                <details v-if="g.items.length > NARRATIVE_LIST_PREVIEW" class="ld-insights__more">
                  <!-- 2026-12-09 走查：summary 原先恒读「展开其余 N 条」，点开也不变，
                       加上展开段另起一个 <ol> 又从 1 编号，读起来像「点了没反应 / 同样四条又来一遍」。
                       现在 summary 随开合切换文案，展开段接续前 3 条的序号。 -->
                  <summary>
                    <span class="ld-more-closed">展开其余 {{ g.items.length - NARRATIVE_LIST_PREVIEW }} 条</span>
                    <span class="ld-more-open">收起</span>
                  </summary>
                  <ol class="ld-insights__list" :start="NARRATIVE_LIST_PREVIEW + 1">
                    <li v-for="(t, i) in g.items.slice(NARRATIVE_LIST_PREVIEW)" :key="`m${i}`">{{ t }}</li>
                  </ol>
                </details>
              </template>
              <p v-for="(t, i) in (NARRATIVE_LIST_SECTIONS.has(g.label) ? [] : g.items)" :key="`p${i}`">{{ t }}</p>
            </div>
          </div>
        </section>
        </div>
      </template>
      <MkEmptyState
        v-else
        title="暂无认知画像数据"
        description="重算快照后生成。"
      />
    </div>

    <!-- 证据页（2026-12 拆分：LearnerEvidenceTab） -->
    <LearnerEvidenceTab
      v-else-if="tab === 'evidence'"
      :evidence="evidence"
      :evidence-failed="evidenceFailed"
      :calibration-details="calibrationDetails"
      :prediction-calib="predictionCalib"
      :insight-reliability="insightReliability"
      :timeline-view="timelineView"
      :calib-type-filter="calibTypeFilter"
      :expanded-calib-keys="expandedCalibKeys"
      :evidence-concept="evidenceConcept"
      :signal-tier-rows="signalTierRows"
      :signal-tier-foot="signalTierFoot"
      :foundations="foundations"
      :recurring-confusions="recurringConfusions"
      :concept-stats="conceptStats"
      :concept-evidence-rows="conceptEvidenceRows"
      :sig-head-meta="sigHeadMeta"
      :concept-scope-meta="conceptScopeMeta"
      :concept-scope-title="conceptScopeTitle"
      :ld-session-rows="ldSessionRows"
      @retry-evidence="retryEvidence"
      @reload-prediction="reloadPredictionCalib"
      @update:timelineView="timelineView = $event"
      @update:calibTypeFilter="calibTypeFilter = $event"
      @update:evidenceConcept="evidenceConcept = $event"
      @toggle-calib-basis="toggleCalibBasis"
      @filter-concept="filterEvidenceByConcept"
      @clear-concept="clearEvidenceConcept"
      @open-session="openSessionPreview"
    />
    <!-- 知识图谱（2026-12 拆分：LearnerGraphTab） -->
    <LearnerGraphTab
      v-else-if="tab === 'graph'"
      :graph-meta="graphMeta"
      :graph-count-title="graphCountTitle"
      :scope-note="scopeNote"
      :graph-entered-count="graphEnteredCount"
      :graph-only-count="graphOnlyCount"
      :graph-view-nodes="graphViewNodes"
      :graph-edges="graphEdges"
      :scope-path-id="scopePathId"
      :graph-theme="graphTheme"
      :graph-loading="graphLoading"
      :graph-error="graphError" :graph-emergent-candidates="graphEmergentCandidates"
      :concept-facts="conceptFacts"
    />
    <!-- 教学会话（2026-12 拆分：LearnerSessionsTab） -->
    <LearnerSessionsTab
      v-else-if="tab === 'sessions'"
      :ld-sess-loading="ldSessLoading"
      :ld-sess-error="ldSessError"
      :ld-session-rows="ldSessionRows"
      :ld-session-meta-title="ldSessionMetaTitle"
      :scope-note="scopeNote"
      :ld-sess-views="ldSessViews"
      :ld-sess-view="ldSessView"
      :ld-stage-chips="ldStageChips"
      :ld-stage-filter="ldStageFilter"
      :ld-sess-view-rows="ldSessViewRows"
      :ld-session-rows-filtered="ldSessionRowsFiltered"
      :ld-sess-empty-title="ldSessEmptyTitle"
      :ld-sess-empty-desc="ldSessEmptyDesc"
      @update:view="ldSessView = $event"
      @update:stageFilter="ldStageFilter = $event"
      @open-session="openSessionPreview"
    />
    <!-- 记忆与调度（2026-12 拆分：LearnerMemoryTab） -->
    <LearnerMemoryTab
      v-else-if="tab === 'memory'"
      :memory-pane-rows="memoryPaneRows"
      :memory-rows-filtered="memoryRowsFiltered"
      :mem-meta-text="memMetaText"
      :mem-meta-title="memMetaTitle"
      :mem-views="memViews"
      :mem-view="memView"
      :mem-sort-state="memSortState"
      :memory-empty-desc="memoryEmptyDesc"
      :user-id="subPage?.id || ''"
      @update:view="onMemView"
      @toggle-sort="toggleMemSort"
    />

    <!-- ============ 操作记录（原型 2184-2187）：feed/feedrow；口径见注释 ============ -->
    <!-- 「学习事件」页签已撤（2026-10-11 用户拍板）：与「证据」时间线同源同量（liveEvidence 单源），
         贫化流水副本零独有信息；旧深链 ?tab=audit 由 normalizeLdTab 回落证据页签 -->

    <!-- 课堂只读预览抽屉（全页唯一实例）：教学会话行点击复用，Esc/遮罩关闭，
         头部「展开全屏监控」仍走 openSessionCockpit 进入原课堂页 -->
    <LearnerSessionPreviewDrawer
      :open="!!sessionPreviewId"
      :session-id="sessionPreviewId"
      @close="closeSessionPreview"
      @expand="expandSessionPreview"
    />
  </div>
</template>
<script setup lang="ts">
import { computed } from 'vue'
import { subPage } from './store'
import { statusText } from './statusText'
import { evidenceDotTone, evidenceSignalZh, evidenceTypeZh } from './evidence'
import { statusText as pathStatusText, statusBadge as pathStatusBadge } from './opsShared'
import {
  learnerMetric, toDisplayHundred, toDisplayHundredSigned, toneOfHundred,
  LEARNER_METRIC_BAND_HUNDRED, type LearnerMetricKey,
} from '@/utils/learnerMetrics'
import type { EChartsCoreOption } from 'echarts/core'
import MkChart from '@/components/mk/MkChart.vue'
import MkSelect from '@/components/mk/MkSelect.vue'
import MkEmptyState from '@/components/mk/MkEmptyState.vue'
import MkLoading from '@/components/mk/MkLoading.vue'
import MkSkeleton from '@/components/mk/MkSkeleton.vue'
import MkSubTabs from '@/components/mk/MkSubTabs.vue'
import MkRowList from '@/components/mk/MkRowList.vue'
import MkRow from '@/components/mk/MkRow.vue'
import LearnerSessionPreviewDrawer from './LearnerSessionPreviewDrawer.vue'
import LearnerSummaryHeader from './learner-detail/LearnerSummaryHeader.vue'
import LearnerEvidenceTab from './learner-detail/LearnerEvidenceTab.vue'
import LearnerGraphTab from './learner-detail/LearnerGraphTab.vue'
import LearnerSessionsTab from './learner-detail/LearnerSessionsTab.vue'
import LearnerMemoryTab from './learner-detail/LearnerMemoryTab.vue'
import { MK_CHART_PALETTES } from '@/components/mk/chartPalette'
import { CONCEPT_BAND_LABEL } from '@/utils/conceptBands'
import { useLearnerDetail } from '@/composables/admin/useLearnerDetail'
import { useLearnerSessions } from '@/composables/admin/useLearnerSessions'
import { useLearnerProfileCards } from '@/composables/admin/useLearnerProfileCards'
import { useLearnerConcepts } from '@/composables/admin/useLearnerConcepts'
import { useLearnerLoadCurve } from '@/composables/admin/useLearnerLoadCurve'
import { useLearnerMemory } from '@/composables/admin/useLearnerMemory'
import {
  absTime, anyPrior, isDomainEvidence, sessBadgeCls,
  DERIVED_FIELD_LABEL, DERIVED_FIELD_TITLE, PRIOR_FIELD_TITLE, PRIOR_LEGEND,
  type ActivityEntry,
} from '@/composables/admin/learnerDetailShared'
import '@/views/admin/learner-detail/learner-detail.css'

/* 核心取数 / 页签 / 路径作用域 / 会话窗口（单实例，详见 useLearnerDetail.ts） */
const core = useLearnerDetail()
const {
  isDark, liveEvidence, evidenceFailed, calibrationDetails, expandedCalibKeys, calibTypeFilter,
  timelineView, evidenceConcept, predictionCalib, insightReliability,
  detailError, softReloadFailed, sparseAccount, loading, d, graphTheme,
  tab, tabs, switchTab, scopePathId, scopeAppliesToTab, scopeSelectOptions, scopeSelectValue,
  onScopeSelect, selectScopePath, scopeNote, allPathsScope, pathOptions, pathOptionsLoading, pathOptionsError,
  retryPathOptions, pathCardRows, visiblePathCards, pathCardsExpanded, pathInfo, currentPathId,
  graphNodes, graphEdges, graphMeta, graphLoading, graphError, graphEmergentCandidates,
  ldSessionRows, ldSessView, ldStageFilter, ldSessLoading, ldSessError,
  ldGoalRows, ldGoalLoading, ldGoalError, retryLdSessions, retryLdGoals,
  retryEvidence, retrySoftReload, reloadPredictionCalib, loadRange,
  accountFields, copyBtnText, copyAccountField,
  snapshotLabel, snapshotBadge, snapshotHint, loadCaliberNote, loadCaliberTitle,
  linkedVirtualProfile, recomputing,
  sessionPreviewId, openSessionPreview, closeSessionPreview, expandSessionPreview,
  openSessionCockpit, openPathDetail, openVirtualProfile, recompute,
  PATH_CARD_ROW_LIMIT,
} = core

/* 教学会话 / 目标对话派生视图 */
const {
  activeSessionRows, recentSessionRows, discardedHiddenCount, sessionPreviewMeta,
  ldSessViews, ldSessViewRows, ldSessionMetaTitle, ldStageChips, ldSessionRowsFiltered,
  ldSessEmptyTitle, ldSessEmptyDesc, recentGoalRows, goalPreviewMeta,
} = useLearnerSessions({
  rows: ldSessionRows,
  goalRows: ldGoalRows,
  view: ldSessView,
  stageFilter: ldStageFilter,
  scopePathId,
})
/* 压力趋势派生（ECharts option 仍在下方主文件：源码契约锁定了参考线配色字面量） */
const { latestLoadPoint, loadSeries, hasLoad, loadDisplayDay, loadZoneChip } = useLearnerLoadCurve({
  loadCurveRaw: core.loadCurveRaw,
  loadRange,
})
/* 画像卡片数据 */
const {
  profile, dynamicState, cognitiveRows, preferenceRows, behaviorRows, historyRows,
  historyNarrativeSections, liveControlRows, curriculumRows, derivedRows,
  narrativeSections, narrativeFlowSections, narrativeScopeNotice,
  narrativeSource, narrativeSourceLabel, narrativeSourceTitle,
  cognitiveMeta, cognitiveMetaTitle, dynamicRows, metricsObserved,
  NARRATIVE_LIST_SECTIONS, NARRATIVE_LIST_PREVIEW,
} = useLearnerProfileCards({
  rawDetail: core.rawDetail,
  evidence: liveEvidence,
  scopePathId,
})
/* 概念 / 信号 / 图谱对齐 */
const {
  conceptBars, conceptBandSummary, conceptBandSegments, conceptScopeMeta, conceptScopeTitle,
  conceptStats, conceptEvidenceRows, signalTierRows, foundations, recurringConfusions,
  sigHeadMeta, signalTierFoot, graphViewNodes, graphOnlyCount, graphEnteredCount, graphCountTitle,
  conceptFacts, milestoneTasks, conceptLedgerScoped, ledgerHasSourcePaths,
  ledgerMasteryByLabel, scopedLabelSet,
} = useLearnerConcepts({
  rawDetail: core.rawDetail,
  graphNodes,
  d,
  scopePathId,
  learnerCurrentPathId: core.learnerCurrentPathId,
  pathOptions,
})
/* 记忆与调度普查表 */
const {
  memoryPaneRows, memoryRowsFiltered, memView, memViews, memSortState,
  toggleMemSort, memMetaText, memMetaTitle, memoryEmptyDesc,
} = useLearnerMemory({
  memoryTraces: core.memoryTraces,
  conceptLedgerScoped,
  ledgerHasSourcePaths,
  ledgerMasteryByLabel,
  scopedLabelSet,
  scopePathId,
  learnerCurrentPathId: core.learnerCurrentPathId,
  pathOptions,
  allPathsScope,
})
/** 证据记录：后端 profile-learner-models 证据接口 */
const evidence = computed(() => liveEvidence.value)
/** 是否有「可出分」的指标观测（2026-12-02）：sources.learning 有记录，或日记录里存在非零读数。
    全 0 的日记录（0 课量账号也会生成一行默认值）不算观测——否则右栏一边写
    「暂无足够课量，四项指标暂不出分」、四格一边显示 0.0 与「持平」，同屏自相矛盾。 */
const metricsScored = computed(() => {
  if (metricsObserved.value) return true
  const point = latestLoadPoint.value as Record<string, unknown> | null
  if (!point) return false
  return ['lss', 'ktl', 'lf', 'lsb'].some((key) => Number(point[key] ?? 0) !== 0)
})
const trendText = computed(() => (d.value?.trend === 'up' ? '↗ 上升' : d.value?.trend === 'down' ? '↘ 下降' : '→ 稳定'))
const trendBadge = computed(() => (d.value?.trend === 'up' ? 'mk-badge--ok' : d.value?.trend === 'down' ? 'mk-badge--bad' : 'mk-badge--muted'))
const fatigueBadge = computed(() => (d.value?.fatigue === '高' ? 'mk-badge--bad' : d.value?.fatigue === '中' ? 'mk-badge--warn' : 'mk-badge--ok'))
/* ---------- 学习状态汇总（右栏用户全局区） ----------
   与证据 tab 指标卡同源（dynamicState.metrics / 最新一条 learning_metrics）。
   2026-11-30 左分右总：本卡是跨路径的「总」，固定放右栏顶部；不随页级路径范围切换。 */
const LSM_BAND_LABEL: Record<LearnerMetricKey, Record<'ok' | 'warn' | 'bad', string>> = {
  lss: { ok: '平稳', warn: '偏高', bad: '高压' },
  ktl: { ok: '顺畅', warn: '累积', bad: '过载' },
  lf: { ok: '轻', warn: '中等', bad: '疲劳' },
  lsb: { ok: '正向', warn: '轻度负向', bad: '负向' },
}
const learningStateRows = computed(() => {
  const m = (dynamicState.value?.metrics || {}) as Record<string, number>
  /* 2026-12-02 口径统一：与「暂无足够课量」提示同一判据（metricsScored）——
     全 0 日记录不算观测，四格显示 —，不再出现 0.0 / 持平。 */
  const observed = metricsScored.value
  const missingOf = (hundred: number | null) => !observed || hundred == null
  const row = (key: LearnerMetricKey) => {
    const def = learnerMetric(key)
    const latest = latestLoadPoint.value
    /* LSB 走有符号换算：否则 −7.2 被裁成 0 → 本行渲染成「—」，
       与曲线上的 −7.2 凑成第二种读数。有日记录时直接取它，与曲线同源。 */
    const hundred = latest && latest[key] != null
      ? Number(latest[key])
      : (key === 'lsb' ? toDisplayHundredSigned(m[key]) : toDisplayHundred(m[key]))
    const missing = missingOf(hundred)
    const t = toneOfHundred(key, missing ? null : hundred)
    const tone = (t === '' ? 'muted' : t) as 'ok' | 'warn' | 'bad' | 'muted'
    return {
      label: def.label,
      value: missing ? '—' : (key === 'lsb' ? `${hundred! > 0 ? '+' : ''}${hundred!.toFixed(1)}` : hundred!.toFixed(1)),
      tone,
      bandLabel: missing
        ? '待观测'
        : key === 'lsb' && hundred === 0
          ? '持平'
          : LSM_BAND_LABEL[key][tone as 'ok' | 'warn' | 'bad'],
      hint: LEARNER_METRIC_BAND_HUNDRED[key].band,
    }
  }
  return [row('lss'), row('ktl'), row('lf'), row('lsb')]
})
/* ---------- 总览：路径卡状态徽章 ----------
   路径状态徽章以 learning_paths.status 为准（active→学习中），不再只由任务完成率推导。 */
const pathStatus = computed<{ text: string; tone: 'ok' | 'info' | 'bad' | 'muted' }>(() => {
  const p = pathInfo.value
  if (!p) return { text: '未开始', tone: 'muted' }
  const declared = pathOptions.value.find((o) => o.id === p.id)?.status || ''
  if (declared) {
    return {
      text: pathStatusText(declared),
      tone: pathStatusBadge(declared).replace('mk-badge--', '') as 'ok' | 'info' | 'bad' | 'muted',
    }
  }
  if (p.pct >= 100) return { text: '已完成', tone: 'ok' }
  if (p.pct > 0) return { text: '进行中', tone: 'info' }
  return { text: '未开始', tone: 'muted' }
})
/* ---------- 概览活动时间线 ---------- */
/** 最近动态连续合并（2026-10-11 用户拍板）：相邻且同概念+同结果的事件折叠为一条——
    每轮课会成对产出「教学会话」+「总结」两条事件，逐条列出读感重复；合并后类型并排
    「教学会话 + 总结」，×N 为组内条数。只合并相邻条目，交叉出现仍各占一行。 */
const recentActivityMerged = computed(() => {
  const out: ActivityEntry[] = []
  for (const s of d.value?.sessions || []) {
    const prev = out[out.length - 1]
    if (prev && prev.result === s.result && (prev.concepts || []).join('|') === (s.concepts || []).join('|')) {
      if (!prev.titles.includes(s.title)) prev.titles.push(s.title)
      prev.count++
      continue
    }
    out.push({ at: s.at, time: s.time, titles: [s.title], result: s.result, tone: s.tone, concepts: s.concepts, count: 1, sessionId: s.sessionId, preview: !!s.sessionId })
  }
  return out
})
/** 路径与目标事件（2026-11-29 去重）：左栏已经有「最近课堂」「最近目标对话」两个对象轴列表，
    右栏不再合并同一批课堂/目标。本卡只保留**不在这两个列表里的路径/目标域事件**
    （路径创建、路径生成、目标澄清等），与左侧对象轴明确分工。
    sessionId 已在课堂列表出现的证据行仍过滤掉（课堂行可点进座舱，信息更全）。 */
const ACTIVITY_FEED_LIMIT = 6
const activityFeed = computed<ActivityEntry[]>(() => {
  const items: ActivityEntry[] = []
  const listedSessions = new Set(activeSessionRows.value.map((r) => r.id))
  for (const e of recentActivityMerged.value) {
    if (e.sessionId && listedSessions.has(e.sessionId)) continue
    items.push(e)
  }
  for (const e of evidence.value) {
    if (!isDomainEvidence(e.title)) continue
    const at = e.happenedAt ? new Date(e.happenedAt).getTime() : 0
    items.push({
      at: Number.isFinite(at) ? at : 0,
      time: e.time,
      titles: [e.title],
      /* 标题已写明动作（路径生成 / 路径创建 / 目标澄清），正文再挂一次「生成 · 」是复读：
         有 detail 就只放 detail，没有 detail 才回落信号词。 */
      result: e.detail || evidenceSignalZh(e.signal, e.title) || '—',
      tone: evidenceDotTone(e.signal, e.score, e.title),
      concepts: e.concepts,
      count: 1,
    })
  }
  return items.sort((a, b) => b.at - a.at).slice(0, ACTIVITY_FEED_LIMIT)
})
/* ---------- 证据页：概念筛选 / 校准展开（状态在主 composable，事件回写） ---------- */
function filterEvidenceByConcept(label: string) {
  evidenceConcept.value = label
  timelineView.value = 'events'
}
function clearEvidenceConcept() {
  evidenceConcept.value = ''
}
function toggleCalibBasis(key: string) {
  const next = new Set(expandedCalibKeys.value)
  if (next.has(key)) next.delete(key); else next.add(key)
  expandedCalibKeys.value = next
}
/** 记忆表视角（子组件抛出的字符串收窄回联合类型，保持单实例状态在主 SFC） */
function onMemView(v: string) {
  memView.value = v as typeof memView.value
}
/* ---------- 学习压力曲线（健康度/疲劳度 EWMA，风格对齐用户侧 V2LearningState） ---------- */
const LOAD_ZONE_LSS = `${learnerMetric('lss').label}（0-100，越高越累）`
const LOAD_ZONE_KTL = `${learnerMetric('ktl').label}（慢速均值，越高累积越久）`
// 2026-11-29 管理端走查：此处原写「LF 疲劳度」，与 learnerMetrics 的单点标签
// 「LF 学习疲劳」及同页指标卡不一致（同一读数两个名字）。改为取单点定义。
const LOAD_ZONE_LF = `${learnerMetric('lf').label}（0-100，≥60 警戒）`
const LOAD_ZONE_LSB = learnerMetric('lsb').label
// 2026-11-29 正文降噪：计算式从图例可见行移到这里（图例只报指标名 + 单位口径）。
const LOAD_ZONE_LSB_TITLE = '整体状态＝学习负荷 − 学习疲劳。负值表示疲劳已超过负荷。'
/* ECharts option：四条读数共用一把尺，但尺子按当前窗口极值自适应（下限 0，上限保底 50）。
   2026-12-03 用户走查：固定 −100…100 把 20~40 的常态读数压成贴地线，下半区整片浪费；
   改为 25 的整数倍收敛，窄幅数据也能占满图高，有负值（LSB）时才向下扩。
   配色语义与上方 KPI 一致：LSS/KTL 按阈值分段（绿/琥珀/红），LF 高=红，LSB 正=绿、负=红；
   visualMap 按 y 值给折线逐段上色，不再让「LSB −62.5」整条画成健康绿。 */
const loadChartOption = computed<EChartsCoreOption>(() => {
  const pal = MK_CHART_PALETTES[isDark.value ? 'dark' : 'light'];
  const labels = loadSeries.value.map((p) => p.label)
  const lss = loadSeries.value.map((p) => p.lss)
  const ktl = loadSeries.value.map((p) => p.ktl)
  const lf = loadSeries.value.map((p) => p.lf)
  const lsb = loadSeries.value.map((p) => p.lsb)
  /* HIGHRES-B-02（2026-12-19）：ECharts 6 的 pieces visualMap 在「所有有限点都落进
     同一个 piece」时生成空 stops，getVisualGradient 读 colorStopsInRange[0].coord 直接抛
     TypeError；12-18/19 两天 LSS 20.5~25.5、KTL/LF 100、LSB 0~89.25 都同片，导致每次加载
     报错且 LSB 缺线。只有跨至少 2 个 piece 才挂 visualMap；单桶改用同桶兜底色
     （全 >70 的 KTL 仍红、LSB 全正仍绿），不再依赖单点 guard。 */
  const lssBucket = (v: number) => (v <= 40 ? 0 : v <= 70 ? 1 : 2)
  const lfBucket = (v: number) => (v <= 40 ? 0 : v < 60 ? 1 : 2)
  const lsbBucket = (v: number) => (v >= 0 ? 1 : 0)
  const finiteVals = (series: Array<number | null>) =>
    series.filter((v): v is number => v != null && Number.isFinite(v))
  const hasSegment = (series: Array<number | null>, bucket: (v: number) => number) =>
    new Set(finiteVals(series).map(bucket)).size >= 2
  const singleBucketColor = (
    series: Array<number | null>,
    bucket: (v: number) => number,
    palette: string[],
  ) => {
    const buckets = new Set(finiteVals(series).map(bucket))
    return buckets.size === 1 ? palette[[...buckets][0]] ?? palette[0] : palette[0]
  }
  const lssFallback = singleBucketColor(lss, lssBucket, [pal.success, pal.warn, pal.danger])
  const ktlFallback = singleBucketColor(ktl, lssBucket, [pal.success, pal.warn, pal.danger])
  const lfFallback = singleBucketColor(lf, lfBucket, [pal.success, pal.warn, pal.danger])
  const lsbFallback = singleBucketColor(lsb, lsbBucket, [pal.danger, pal.success])
  return {
    animationDuration: 400,
    grid: { left: 34, right: 16, top: 18, bottom: 26 },
    tooltip: {
      trigger: 'axis',
      confine: true,
      valueFormatter: (v: unknown) => (v == null ? '—' : Number(v).toFixed(1)),
      /* 轴数据仍用紧凑 label（ECharts 分类轴按它分档），但悬停头与刻度文字改为全站
         YYYY-MM-DD——此前悬停显示「11月11日」，与同页「当日记录 YYYY-MM-DD」两套口径。 */      formatter: (raw: unknown) => {
        const arr = (Array.isArray(raw) ? raw : [raw]) as Array<{
          dataIndex?: number
          seriesName?: string
          marker?: string
          value?: unknown
        }>
        const idx = arr[0]?.dataIndex ?? 0
        const day = loadSeries.value[idx]
        const head = day?.dateText || ''
        const rows = arr
          .filter((p) => p.value != null)
          .map((p) => `${p.marker || ''}${p.seriesName || ''} ${Number(p.value).toFixed(1)}`)
        return [head, ...rows].filter(Boolean).join('<br/>')
      },
    },
    legend: { show: false },
    xAxis: {
      type: 'category',
      data: labels,
      boundaryGap: false,
      axisTick: { show: false },
      axisLabel: {
        fontSize: 11,
        interval: Math.max(0, Math.floor(labels.length / 8)),
        hideOverlap: true,
        formatter: (value: string, index: number) => loadSeries.value[index]?.dateText || value
      },
    },
    yAxis: (() => {
      /* 2026-12-03 用户走查：原先硬锁 -100~100，四条曲线全挤在 0~30 的窄缝里，
         下半区整片死黑。改为按当前窗口极值自适应：有负值才向下扩，上限保底 50。 */
      const vals = [...lss, ...ktl, ...lf, ...lsb].filter((v): v is number => v != null && Number.isFinite(v))
      const lo = Math.min(0, ...(vals.length ? vals : [0]))
      const hi = Math.max(50, ...(vals.length ? vals : [0]))
      return {
        type: 'value' as const,
        min: Math.floor(lo / 25) * 25,
        max: Math.ceil(hi / 25) * 25,
        splitNumber: 4,
        axisLabel: { fontSize: 11 },
      }
    })(),
    visualMap: [
      ...(hasSegment(lss, lssBucket) ? [{ show: false, seriesIndex: 0, dimension: 1, pieces: [
        { lte: 40, color: pal.success }, { gt: 40, lte: 70, color: pal.warn }, { gt: 70, color: pal.danger },
      ] }] : []),
      ...(hasSegment(ktl, lssBucket) ? [{ show: false, seriesIndex: 1, dimension: 1, pieces: [
        { lte: 40, color: pal.success }, { gt: 40, lte: 70, color: pal.warn }, { gt: 70, color: pal.danger },
      ] }] : []),
      ...(hasSegment(lf, lfBucket) ? [{ show: false, seriesIndex: 2, dimension: 1, pieces: [
        { lte: 40, color: pal.success }, { gt: 40, lt: 60, color: pal.warn }, { gte: 60, color: pal.danger },
      ] }] : []),
      ...(hasSegment(lsb, lsbBucket) ? [{ show: false, seriesIndex: 3, dimension: 1, pieces: [
        { gte: 0, color: pal.success }, { lt: 0, color: pal.danger },
      ] }] : []),
    ],
    series: [
      {
        name: learnerMetric('lss').label,
        type: 'line',
        data: lss,
        smooth: true,
        symbol: 'circle',
        symbolSize: 4,
        connectNulls: false,
        // 分段色由 visualMap 覆盖；兜底色与当前 KPI 同源（低压力=绿）
        lineStyle: { width: 2, color: lssFallback },
        itemStyle: { color: lssFallback },
      },
      {
        name: learnerMetric('ktl').label,
        type: 'line',
        data: ktl,
        smooth: true,
        symbol: 'circle',
        symbolSize: 4,
        connectNulls: false,
        // KTL 在 40–70 的常态档是琥珀，和 KPI 的 is-mid 一致
        lineStyle: { width: 2, color: ktlFallback },
        itemStyle: { color: ktlFallback },
      },
      {
        name: learnerMetric('lf').label,
        type: 'line',
        data: lf,
        smooth: true,
        symbol: 'circle',
        symbolSize: 4,
        connectNulls: false,
        lineStyle: { width: 2, color: lfFallback },
        itemStyle: { color: lfFallback },
      },
      {
        name: learnerMetric('lsb').label,
        type: 'line',
        data: lsb,
        smooth: true,
        symbol: 'circle',
        symbolSize: 4,
        connectNulls: false,
        // 负值必须红；visualMap 会按 0 分界逐段着色，兜底用红避免「负值画绿」复现
        lineStyle: { width: 2, color: lsbFallback },
        itemStyle: { color: lsbFallback },
      },
      /* 参考线：LSB=0 平衡线（灰虚）与 LF=60 疲劳警戒线（红虚）。
         2026-12-13 对比度复核：原先两条 rgba 写死亮色，暗色卡面上只有约 1.1:1；
         按主题取「亮底深灰 / 暗底浅灰」与深浅两档红。 */
      {
        name: '平衡线',
        type: 'line',
        data: Array(labels.length).fill(0),
        silent: true,
        symbol: 'none',
        lineStyle: { type: 'dashed', width: 1, color: isDark.value ? 'rgba(230,237,247,0.45)' : 'rgba(23,32,51,0.55)' },
        tooltip: { show: false },
      },
      {
        name: '疲劳警戒',
        type: 'line',
        // 与图例同刻度：loadCurve 是 0-100，警戒线 = 60（原 6 属 0-10 口径的残留）
        data: Array(labels.length).fill(60),
        silent: true,
        symbol: 'none',
        lineStyle: { type: 'dashed', width: 1, color: isDark.value ? '#f87171' : '#b91c1c' },
        tooltip: { show: false },
      },
    ],
  }
})
</script>
<style scoped>
/* 根元素定位规则留在主文件（其余页面级样式见 learner-detail/learner-detail.css，等价迁移）。 */
.ld { gap: var(--wf-space-4); }
/* 整页骨架（审核 #25）：段间距与真实 hero/statstrip/页签内容一致，避免加载完跳一次 */
.ld-skel { display: grid; gap: var(--wf-space-4); }
/* 2026-12-12 窄屏走查：tab 页里放的是宽表（记忆总表 872px）。单列 grid 的隐式轨道
   按 min-content 撑开，卡片跟着长到 873px、被 .mk-page 裁掉，而 .mk-table-scroll
   自身宽度也是 872——横向滚动条永远不出现，右侧列直接消失。轨道必须可收缩。 */
.ld-tabpage { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--wf-space-4); align-content: start; }
/* 主区双栏（左 2fr 主内容 · 右 1fr 侧栏） */
.ld-grid {
  display: grid;
  grid-template-columns: minmax(0, 2fr) minmax(0, 1fr);
  gap: var(--wf-space-4);
  align-items: start;
}
.ld-col { display: grid; gap: var(--wf-space-4); align-content: start; }
/* 2026-12-02：桌面双栏时右栏吸顶；≤1100 落单列不启用，否则会钉在视口里压住左栏。 */
@media (min-width: 1101px) { .ld-col--sticky { position: sticky; top: 16px; align-self: start; } }
/* 2026-12-18 B-MOBILE-01：外部 learner-detail.css 的 1100 单列规则被本 SFC 的 scoped .ld-grid 压过，
   390 下右栏被挤到 ~110px；在这里同断点落单列（轨道 0 下限，避免宽内容撑破）。 */
@media (max-width: 1100px) { .ld-grid { grid-template-columns: minmax(0, 1fr); } }
/* 页签 + 路径作用域同一行（2026-10-24 用户「这个切换位置换一下」）。
   页签 flex 撑满，下划线从页签一直画到作用域左侧；作用域靠右、与页签垂直居中。
   窄屏放不下时作用域整组换行并右对齐（不压缩 select 到不可读）。 */
.ld-tabbar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px var(--wf-space-3); }
.ld-tabbar :deep(.mk-subtabs) { flex: 1 1 auto; min-width: 0; }
.ld-scope {
  display: flex; flex-wrap: wrap; align-items: center; gap: 8px;
  margin-left: auto;
  /* 2026-12-12 窄屏走查：默认 min-width:auto 让「路径范围 + 长路径名」按 min-content
     撑到 411px，390 屏上整块右溢被裁（选择器右半边点不到）。允许收缩后内部自动换行。 */
  min-width: 0; max-width: 100%;
}
.ld-scope__label { font-size: var(--mk-admin-fs-aux); color: var(--mk-faint); }
/* 路径名 +「（学习中）· 当前」经常超过 340px；原生 select 不会自动省略，
   340 封顶会把末字和箭头一起切掉（Windows 显示缩放不改变 CSS 布局，不是成因）。
   与页签同排后收紧到 360，给 8 个页签留出不下折的宽度；窄屏回落整行。
   纵向：共享档 height:32 + 上下 7px 内衬后内容区只剩 16px，而行高 1.4≈20px，
   中文字形底部会被切；本控件压缩上下内衬并收紧行高，保持 32px 外观高度。 */
.ld-scope__select {
  /* 只定宽：触发器视觉由 MkSelect 承担；360 上限避免长路径名把页签行挤折 */
  max-width: min(360px, 100%);
}
/* 2026-12-12 高分辨率走查：2560 下页签行右侧空着，路径名却仍在 360px 里被切
   （实测文字 426 > 可视 320）；宽屏把选择器放宽到 480。 */
@media (min-width: 1920px) {
  .ld-scope__select { max-width: min(480px, 100%); }
}
/* 路径清单取数失败（2026-11-22 审计）：就地报错 + 重试，不复用「暂无」占位 */
.ld-scope__error {
  display: inline-flex; align-items: center; gap: var(--wf-space-1);
  font-size: var(--mk-fs-micro); color: var(--mk-red); white-space: nowrap;
}
.ld-scope__error .mk-link { font-size: var(--mk-fs-micro); }
/* 源码契约测试锁定：记忆未初始化行必须走实色 faint，不得用容器 opacity 弱化。 */
.ld-memrow--uninit > td { color: var(--mk-faint); }
/* ---- 图谱页签「一屏」（2026-11-10 用户走查：这一页也做成一屏） ----
   上面那套 --ld-graph-h 是「视口 − 固定 chrome」的估算，窗口高度或缩放档一变就差几十像素：
   1920×1080 实测卡底离视口底还差 121px（空一截），4K 缩放档则反过来被裁。
   大屏改成纯 flex：页面吃满内容区 → 卡片吃剩余高度 → 画布吃卡片剩余高度，不再有任何常数，
   4K 的 zoom 也自动跟着走（百分比高度在 zoom 内是逻辑坐标，不需要 ÷zoom 换算）。
   窄屏/矮窗口不启用，保持原来的自然流 + 页面滚动（见 @media 外的 calc 档）。 */
@media (min-width: 900px) and (min-height: 640px) {
  .ld.ld--fit {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
    /* 本页整屏不滚（.mshell__content > * 默认 overflow-y:auto，这里收回滚动权） */
    overflow: hidden;
    padding-bottom: var(--mk-page-pad-b-fill);
  }
  .ld.ld--fit .ld-tabpage { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; }
  .ld.ld--fit :deep(#ld-panel-graph > .mk-card) { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; }
  .ld.ld--fit :deep(#ld-panel-graph .mk-ge) { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; }
  /* .mk-ge 是 MkGraphExplorer 的根（带本页 scope 属性）；再往里是组件内部节点，
     必须走 :deep() 才命得中 */
  .ld.ld--fit :deep(.mk-ge__card) { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; }
  /* 单行 1fr：画布拿到确定高度，height:100% 才有参照物 */
  .ld.ld--fit :deep(.mk-ge__body) { flex: 1 1 auto; min-height: 0; grid-template-rows: minmax(0, 1fr); }
  .ld.ld--fit :deep(.mk-ge__canvas) {
    flex: 1 1 auto; min-height: 0;
    display: flex; flex-direction: column;
    /* 图例必须留在盒子内、画布在上：写死 height:100% 会把图例顶到盒外，
       放大后节点就压到图例上（用户侧同一处的修法，2026-11-10） */
    overflow: hidden;
  }
  .ld.ld--fit :deep(.mk-graph-wrap) { flex: 1 1 0%; min-height: 0; display: flex; flex-direction: column; }
  .ld.ld--fit :deep(.mk-graph) { flex: 1 1 0%; min-height: 0; }
  /* 页面整屏不滚之后，侧栏（图谱概览 / 节点详情的关系分组）必须自己滚：
     否则内容超出画布行高的部分被页面直接裁掉，且没有任何滚动出口。 */
  .ld.ld--fit :deep(.mk-ge__side) { overflow-y: auto; }
}
</style>
