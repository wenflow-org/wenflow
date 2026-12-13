<template>
  <div v-if="detailError" class="mk-page ld">
    <!-- 返回入口在壳层顶栏（面包屑 back）；错误态保留重试 -->
    <MkEmptyState
      tone="error"
      title="详情加载失败"
      description="暂时无法获取该学习者的完整档案。"
      action-text="重试"
      @action="loadDetail(subPage?.id)"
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
  <div v-else-if="d" class="mk-page ld" :class="{ 'ld--fit': tab === 'graph' }">
    <!-- 同一学习者切路径作用域失败：保留上次数据，但常驻标旧，不能只靠会消失的 toast -->
    <div v-if="softReloadFailed" class="mk-alert mk-alert--row" role="alert">
      <span class="mk-alert__msg">当前路径数据读取失败，以下为上次结果</span>
      <button type="button" class="mk-alert__btn" @click="retrySoftReload">重试</button>
    </div>

    <!-- 详情页头（newui/admin hero 形态，MkDetailHero）：返回钮在壳层顶栏，页内不重复 -->
    <MkDetailHero :avatar="d.name.charAt(0)" :title="d.name" :sub="d.email">
      <template #pills>
        <!-- 稀疏详情（虚拟学习者常态：无路径/无概念/无课堂）不展示趋势与疲劳：
             这两项在没有学习数据时是默认值（稳定 / 低），画出来等于把「没数据」说成读数。
             2026-12-02：0 课量账号连「档案置信」也不展示——先验置信度同样不是实测；
             页头只留一条安静的「尚未开始学习」。 -->
        <span v-if="sparseAccount" class="mk-badge mk-badge--muted">尚未开始学习</span>
        <template v-else>
          <span class="mk-badge" :class="trendBadge">趋势：{{ trendText }}</span>
          <span class="mk-badge" :class="fatigueBadge">疲劳：{{ d.fatigue }}</span>
          <!-- 「档案 置信 100%」会读成两个并列词；snapshotLabel 已以「置信」开头，直接拼成「档案置信」 -->
          <span class="mk-badge" :class="snapshotBadge" :title="snapshotHint">档案{{ snapshotLabel }}</span>
        </template>
      </template>
      <template #actions>
        <button v-if="linkedVirtualProfile" type="button" class="mk-btn" title="同一账号的仿真档案视图（故事池 / 运行 / 运行预算）" @click="openVirtualProfile">
          虚拟档案 →
        </button>
        <!-- 2026-11-11（困惑测试 #15）：按钮无说明，读者不知道重算什么、会不会覆盖画像。 -->
        <button
          type="button"
          class="mk-btn"
          :disabled="recomputing"
          title="从学习记录重新生成该学习者的档案快照：同步执行（通常几秒），只重建派生快照，原始学习数据不动。结果会覆盖现有快照"
          @click="recompute"
        >
          {{ recomputing ? '重算中…' : '重算档案' }}
        </button>
      </template>
      <!-- 账号事实行（2026-12-05 六页签去重）：原先概览右栏有一张 225px 的「账号信息」卡，
           六项都是账号级静态属性——不随页签、不随路径范围变，页头才是它们的位置。
           邮箱本来就已在 hero 的 sub 里出现过一次，卡里再列一遍是同一事实两处。
           复制入口跟着搬：只给邮箱与用户 ID 两项，不逐行铺。 -->
      <template #facts>
        <div v-for="f in accountFields" :key="f.label" class="ld-hero-fact">
          <dt>{{ f.label }}</dt>
          <dd :title="f.title || undefined">
            <span :class="{ 'ld-hero-fact__mono': f.label === '用户 ID' }">{{ f.value }}</span>
            <button
              v-if="f.copy"
              type="button"
              class="ld-copy"
              :title="`复制${f.label}到剪贴板`"
              :aria-label="`复制${f.label}`"
              @click="copyAccountField(f.label, f.copy)"
            >{{ copyBtnText(f.label) }}</button>
          </dd>
        </div>
      </template>
    </MkDetailHero>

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
          <p v-else class="ld-none">{{ '尚未开始学习' }}</p>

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
          <p v-else class="ld-none">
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
              :title="s.clickable ? (s.preview ? '打开这条会话的只读预览' : '打开这条目标对话的只读座舱') : undefined"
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
          <p v-else-if="!recentGoalRows.length" class="ld-none">{{ '暂无目标与路径事件' }}</p>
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
          <p v-else class="ld-none">{{ '暂无压力记录' }}</p>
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

    <!-- ============ 证据：全局信号 + 左时间线 / 右曲线·建议·密度 两栏 ============ -->
    <div v-else-if="tab === 'evidence'" class="ld-tabpage" id="ld-panel-evidence" role="tabpanel" aria-labelledby="ld-tab-evidence">
      <div v-if="evidenceFailed" class="mk-alert mk-alert--row" role="alert">
        <span class="mk-alert__msg">学习事件读取失败，以下读数可能不完整</span>
        <button type="button" class="mk-alert__btn" @click="retryEvidence">重试</button>
      </div>
      <!-- 指标卡横排已撤（2026-10-11 用户走查）：LSS/KTL/LF/LSB 与「学习压力记录」曲线同族指标，
           当前值并入曲线卡头部读数行（.ld-load__hits），不再占页宽一整排 -->

      <!-- 概念信号与背景（2026-10-11 用户走查三修）：撤堆条与折叠，三组全部常驻可见——
           组一概念信号（学没学会）、组二教学基础（能不能踩）、组三反复困惑（在哪跌倒，此前只有计数没实体）。
           原始句子无「概念名|诊断」字段结构，标签化方案维持否决 -->
      <section v-if="signalTierRows.some((t) => t.n > 0) || foundations.reusable.length || foundations.blocked.length || recurringConfusions.length" class="mk-card">
        <div class="mk-card__head">
          <h3 class="mk-card__title">概念信号与背景</h3>
          <!-- 作用域纠错（2026-11-02 外部评审 P1）：卡内三组（概念信号 / 教学基础 / 反复困惑）
               全部取自 globalBackground 与 globalSignals，这两份是学习者级、跨全部路径的数据，
               原先卡头挂「当前路径」而数字不随页级开关变，同一页的图谱又确实是路径级，两套概念
               集合并列在同一个词下；作用域改写进可见的卡头文字，不再只藏在悬停里 -->
          <span class="mk-card__meta" :title="conceptScopeTitle">{{ sigHeadMeta }} · {{ conceptScopeMeta }}</span>
        </div>
        <div class="ld-sigbody">
          <!-- 概念与证据轻表格（2026-12-03 用户走查）：一张表回答「谁弱、掌握多少、几条证据」，
               不再用四色胶囊墙占掉首屏；证据数可点，直接筛下方时间线。 -->
          <div v-if="conceptEvidenceRows.length" class="ld-ce">
            <div class="ld-ce__head">
              <span class="ld-ce__title" :title="SIG_TIER_NOTE">概念与证据</span>
              <span class="ld-ce__note">按风险排序 · 点证据条数筛时间线</span>
            </div>
            <!-- 2026-12-12 窄屏走查：五列最小宽约 377px，390 屏上表格右溢被裁且没有滚动条。
                 与列表页同原语：窄屏横向滚动 + 右缘渐隐提示，桌面无变化。 -->
            <div class="mk-table-scroll">
            <table class="mk-table mk-table--dense ld-ce__table">
              <thead>
                <tr>
                  <th scope="col">概念</th>
                  <th scope="col">最近证据</th>
                  <th scope="col">状态</th>
                  <th scope="col" class="mk-num">掌握度</th>
                  <th scope="col" class="mk-num">证据</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="c in conceptRowsVisible" :key="c.label">
                  <td><strong :title="c.label">{{ c.label }}</strong></td>
                  <td class="ld-ce__time" :title="c.lastSeenAt ? absTime(c.lastSeenAt) : ''">
                    <span v-if="c.lastSeenAt">{{ timeAgo(c.lastSeenAt) }}</span>
                    <span v-else class="mk-na">—</span>
                  </td>
                  <td>
                    <span class="ld-cstatus" :class="conceptStatusCls(c.statusKey)">{{ c.statusLabel }}</span>
                  </td>
                  <td class="mk-num" :title="masteryTitle(c)">
                    <span v-if="c.masteryPct === null" class="mk-na">—</span>
                    <span v-else>{{ c.masteryPct }}%</span>
                  </td>
                  <td class="mk-num">
                    <button
                      v-if="c.count > 0"
                      type="button"
                      class="mk-link ld-ce__ev"
                      :title="evidenceDensityTooltip(c.label, c.count)"
                      @click="filterEvidenceByConcept(c.label)"
                    >{{ c.count }} 条 →</button>
                    <span v-else class="mk-na">{{ '0 条' }}</span>
                  </td>
                </tr>
              </tbody>
            </table>
            </div>
            <button
              v-if="conceptEvidenceRows.length > CONCEPT_ROW_PREVIEW"
              type="button"
              class="mk-link ld-ce__more"
              @click="conceptRowsExpanded = !conceptRowsExpanded"
            >{{ conceptRowsExpanded ? '收起' : `展开全部 ${conceptEvidenceRows.length} 个概念` }}</button>
          </div>

          <!-- 单列 Tab（2026-12-03）：三列窄栏平铺 → 一次只看一组，默认按排查优先级落位。
               2026-12-09 降噪：本页签只管卡内这一组（概念表下方的基础/困惑清单），
               原 .mk-seg 灰底胶囊槽在白卡里叠出第三层（灰页 → 白卡 → 灰子块）。
               改为贴卡的下划线页签：一条 1px 底线即本分区唯一分隔线，选中项 2px 下划线。 -->
          <div v-if="foundations.reusable.length || foundations.blocked.length || recurringConfusions.length" class="ld-sig-block">
            <div class="ld-sig-tabs" role="tablist" aria-label="教学基础与反复出现" @keydown="onSigTabKeydown">
              <button
                v-for="t in sigTabItems"
                :key="t.key"
                type="button"
                role="tab"
                class="ld-sig-tab"
                :aria-selected="activeSigTab === t.key"
                :tabindex="activeSigTab === t.key ? 0 : -1"
                @click="selectSigTab(t.key)"
              >{{ t.label }} ({{ t.count }})</button>
            </div>
            <ul
              v-if="activeSigTab === 'confusion'"
              class="ld-fnd ld-fnd--rc ld-sig-list"
              :class="{ 'ld-sig-list--expanded': sigTabExpanded }"
            >
              <li v-for="rc in sigTabSlice(recurringConfusions)" :key="rc.label" class="ld-fnd__item ld-fnd__item--warn">
                <span class="ld-rc__main">
                  <strong class="ld-rc__label">{{ rc.label }}</strong>
                  <span class="ld-rc__pattern">{{ rc.pattern }}</span>
                </span>
                <em class="ld-rc__count">{{ rc.count }} 次</em>
              </li>
            </ul>
            <ul
              v-else
              class="ld-fnd ld-sig-list"
              :class="{ 'ld-sig-list--expanded': sigTabExpanded }"
            >
              <li
                v-for="c in sigTabSlice(activeSigList)"
                :key="c"
                class="ld-fnd__item"
                :class="activeSigTab === 'blocked' ? 'ld-fnd__item--bad' : 'ld-fnd__item--ok'"
              >{{ c }}</li>
            </ul>
            <p v-if="activeSigCount === 0" class="ld-sig-empty ld-sig-empty--inline">该分组暂无记录</p>
            <button
              v-if="activeSigCount > SIG_COL_PREVIEW"
              type="button"
              class="mk-link ld-sig-list__more"
              @click="toggleSigTab"
            >{{ sigTabExpanded ? '收起' : `展开全部 ${activeSigCount} 条` }}</button>
          </div>
          <p v-if="signalTierFoot" class="ld-sig-sec__foot">{{ signalTierFoot }}</p>
          <p v-else-if="!conceptEvidenceRows.length && !foundations.reusable.length && !foundations.blocked.length && !recurringConfusions.length" class="ld-sig-empty">暂无可复用基础、被驳基础或反复出现记录</p>
        </div>
      </section>

      <div class="ld-ev-calib">
        <!-- 预测校准：实证命中率 + 校准分布 + 最近预测 vs 实际。
             读取失败显式报错可重试；零样本显式说「尚未产生预测记录」，不再整卡隐身
             （2026-11-22 外部评审 P2.2：失败/空样本此前与 null 一起被 v-if 吞掉） -->
        <section v-if="predictionCalib && predictionCalib.loadError" class="mk-card">
          <div class="mk-card__head">
            <h3 class="mk-card__title">预测校准</h3>
          </div>
          <div class="ld-none" role="alert">
            预测校准数据读取失败
            <span class="ld-none__hint">{{ predictionCalib.loadError }}</span>
            <button type="button" class="mk-btn mk-btn--ghost" @click="reloadPredictionCalib">重试</button>
          </div>
        </section>
        <section v-else-if="predictionCalib && (predictionCalib.stats.total > 0 || predictionCalib.recent.length)" class="mk-card">
          <div class="mk-card__head">
            <h3 class="mk-card__title" :title="CALIB_META_TITLE">预测校准</h3>
          </div>
          <div class="ld-cal">
            <div class="ld-cal__hits">
              <div class="ld-cal__hit">
                <span>卡壳命中率</span>
                <strong :class="calHitCls(predictionCalib?.stats.stallHitRate)">
                  {{ predictionCalib?.stats.stallHitRate != null ? `${Math.round(predictionCalib.stats.stallHitRate * 100)}%` : '—' }}
                </strong>
                <!-- 分子分母一起显示：此前只写 n，读者无法知道 9/12 里的 9 是多少 -->
                <em :title="calHitTitle(predictionCalib?.stats.stallHits)">
                  {{ predictionCalib?.stats.stallHits ?? 0 }} / {{ predictionCalib?.stats.total ?? 0 }}
                  <template v-if="(predictionCalib?.stats.total ?? 0) < 5"> · 样本不足</template>
                </em>
              </div>
              <div class="ld-cal__hit">
                <span>基调命中率</span>
                <strong :class="calHitCls(predictionCalib?.stats.toneHitRate)">
                  {{ predictionCalib?.stats.toneHitRate != null ? `${Math.round(predictionCalib.stats.toneHitRate * 100)}%` : '—' }}
                </strong>
                <em :title="calHitTitle(predictionCalib?.stats.toneHits)">
                  {{ predictionCalib?.stats.toneHits ?? 0 }} / {{ predictionCalib?.stats.total ?? 0 }}
                  <template v-if="(predictionCalib?.stats.total ?? 0) < 5"> · 样本不足</template>
                </em>
              </div>
              <!-- 建议归因可靠性（2026-10-21）：可证伪断言（replan_attribution）的命中率，
                   此前只在 insight-calibration 服务里，管理端无读数。分母不是预测记录数，
                   而是真正产生过可核对建议归因的课次，故与左侧两张卡不同分母。 -->
              <div class="ld-cal__hit">
                <span :title="INSIGHT_RATE_TITLE">建议归因命中率</span>
                <strong :class="calHitCls(insightReliability?.hitRate)">
                  {{ insightReliability?.hitRate != null ? `${Math.round(insightReliability.hitRate * 100)}%` : '—' }}
                </strong>
                <em :title="INSIGHT_RATE_TITLE">
                  {{ insightReliability?.hits ?? 0 }} / {{ insightReliability?.n ?? 0 }}
                  <template v-if="(insightReliability?.n ?? 0) < 5"> · 样本不足</template>
                </em>
              </div>
            </div>
            <details class="ld-cal-details">
              <summary class="mk-section__summary">校准分布与最近预测</summary>
              <div class="ld-cal__grid">
                <section class="ld-cal__panel" aria-label="校准分布">
                  <div class="ld-cal__table-head ld-cal__table-head--left">
                    <span>预测风险区间</span><span>实际卡壳率</span><span>样本</span>
                  </div>
                  <div
                    v-for="b in predictionCalib?.stats.calibration ?? []"
                    :key="b.range"
                    class="ld-cal__bucket"
                    :class="{ 'is-low-sample': b.n > 0 && b.n < 3 }"
                  >
                    <span class="ld-cal__range">{{ b.range }}</span>
                    <div class="ld-cal__measure">
                      <span class="ld-cal__track" :title="calBucketTitle(b)">
                        <!-- 期望带 = 该风险桶理论上应落的卡壳区间；空桶只画灰带，不画假条 -->
                        <span class="ld-cal__expected" :style="calExpectedBandStyle(b)"></span>
                        <i
                          v-if="b.n > 0 && b.hardRate != null"
                          class="ld-cal__fill"
                          :class="calBucketFillCls(b)"
                          :style="{ width: calBarWidth(b) }"
                        ></i>
                      </span>
                      <span class="ld-cal__val">{{ b.hardRate != null ? `${Math.round(b.hardRate * 100)}%` : '—' }}</span>
                    </div>
                    <span class="ld-cal__n">
                      {{ b.n }}<em v-if="b.n > 0 && b.n < 3">低样本</em>
                    </span>
                  </div>
                  <!-- 2026-12-09 文案降噪：原四句把绘图规则（灰带 = 期望卡壳区间、±5pp 按中性、
                       n<3 不判色）整套摆在卡底。上屏只留「这批数从哪来、排除了谁」这一句事实；
                       其余规则进 title（颜色与「低样本」字样本身已自证）。 -->
                  <p
                    class="ld-cal__note"
                    title="灰带为期望卡壳区间。偏差 ±5pp 内按中性，样本少于 3 不判色"
                  >
                    仅统计已结课样本（n={{ predictionCalib?.stats.total ?? 0 }}，不含待观察）
                  </p>
                </section>
                <section class="ld-cal__panel" aria-label="最近预测与实际对照">
                  <div class="ld-cal__table-head ld-cal__table-head--right">
                    <span>任务</span><span>预测 · 风险 / 基调 / 深度</span><span>实测</span><span>判定</span>
                  </div>
                  <div v-if="predictionCalib?.recent?.length" class="ld-cal__recent">
                    <div v-for="p in predictionCalib.recent.slice(0, 5)" :key="p.id" class="ld-cal__row">
                      <!-- 2026-12-02：可读课名优先；任务已删/历史记录缺失时不再暴露内部 ID，悬停 title 里留 ID 排查 -->
                      <span class="ld-cal__task" :title="[p.rationale, p.taskId ? `任务 ID：${p.taskId}` : ''].filter(Boolean).join('\n')">{{ p.taskTitle || '任务已删除' }}</span>
                      <span class="ld-cal__pred">
                        <b>{{ Math.round(p.stallRisk * 100) }}%</b>
                        <span>·</span>{{ calToneZh(p.predictedTone) }}
                        <span>·</span>{{ calDepthZh(p.suggestedDepth) }}
                      </span>
                      <span class="ld-cal__outcome" :class="calOutcomeCls(p.outcome)">
                        <i class="ld-cal__dot"></i>{{ calOutcomeZh(p.outcome) }}
                      </span>
                      <span class="ld-cal__verdict" :class="calVerdictCls(p)">
                        {{ calVerdictZh(p) }}
                      </span>
                    </div>
                  </div>
                  <p v-else class="ld-cal__empty">最近预测暂未回写结果。</p>
                </section>
              </div>
            </details>
          </div>
        </section>
        <section v-else-if="predictionCalib && !predictionCalib.loadError" class="mk-card">
          <div class="mk-card__head">
            <h3 class="mk-card__title">预测校准</h3>
          </div>
          <div class="ld-none">
            尚未产生预测记录
          </div>
        </section>
      </div>
      <div class="ld-ev-grid">
        <!-- 左栏：证据时间线（主内容） -->
        <section ref="evidenceMainEl" class="mk-card ld-ev-main">
          <div class="mk-card__head">
            <h3 class="mk-card__title">证据时间线</h3>
            <!-- 概念筛选（2026-12-03）：与上方概念表的「N 条 →」同一状态；选项带掌握度与条数，
                 选中后只留与该概念关联的事件，不再让右侧密度表成为断链孤岛。
                 2026-12-06：校准记录是路径全量、按概念筛不动它，切到该视图时收起这颗筛选，
                 并在视图内显式说明（避免「挂着一个概念筛选、列表却全量」的误导）。 -->
            <div v-if="timelineView === 'events'" class="mk-card__head-right ld-ev-tools">
              <MkSelect
                v-model="evidenceConcept"
                :options="evidenceConceptOptions"
                size="sm"
                borderless
                placeholder="按概念筛选"
                aria-label="按概念筛选证据时间线"
              />
              <button v-if="evidenceConcept" type="button" class="mk-link" @click="clearEvidenceConcept">清除</button>
            </div>
            <!-- 教学域 items 接口侧 limit=20，learner_evidence 域事件全量并入（见 loadDetail 合并处）
                 ——渲染条数=响应条数，口径写「教学域仅近 20 条」防「共 N 条」误读（2026-10-11 走查修正：
                 域合并后「仅最近 20 条」已失实） -->
            <!-- 卡头 meta 只留图形编码图例——条数/低置信计数归结论行（2026-10-11 用户走查：两处复读）。
                 2026-10-23 用户「这文案为什么还在」：图例本身也是在复述图形怎么读，整句撤除——
                 圆点色阶与信号档同名（可迁移/待巩固/证据不足），横条长度由行尾读数兜住。 -->
          </div>
          <!-- 2026-11-09 压缩：事件时间线 / 校准记录 改为卡顶分段切换，默认事件时间线；
               两视图各自限高 440px 内滚，消除 30 条校准重复预测刷屏。 -->
          <div class="ld-ev-switch" role="group" aria-label="证据时间线视图">
            <div class="mk-seg">
              <button
                type="button" class="mk-seg__item"
                :class="{ 'mk-seg__item--active': timelineView === 'events' }"
                :aria-pressed="timelineView === 'events'"
                @click="timelineView = 'events'"
              >事件时间线 {{ evidence.length }}</button>
              <button
                type="button" class="mk-seg__item"
                :class="{ 'mk-seg__item--active': timelineView === 'calibration' }"
                :aria-pressed="timelineView === 'calibration'"
                @click="timelineView = 'calibration'"
              >校准记录 {{ calibrationDetails.length }}</button>
            </div>
          </div>
          <!-- 事件时间线视图 -->
          <template v-if="timelineView === 'events'">
            <!-- T2 硬约束 2「结论与细节分层」：结论行常驻可见，明细折叠。
                 结论文字完全取自本卡已有数据（条数 + 卡片里本来就标的「证据不足」），未新增判断。
                 P2 口径：「共 N 条」改「最近 N 条」——接口侧 limit=20，列表不是全量。
                 2026-10-18 用户走查「这类文案」：两个限定语（教学域截断、低置信仅供参照）从结论行
                 移入 title——结论行只报两个读数，悬停仍能看到它们成立的前提。 -->
            <p
              v-if="evidence.length"
              class="mk-section__conclusion"
              :title="EVIDENCE_CONCLUSION_TITLE"
            >
              <template v-if="evidenceConcept">概念「{{ evidenceConcept }}」关联 {{ evidenceFiltered.length }} / {{ evidence.length }} 条<template v-if="evidenceConceptLedgerCount != null">（最近事件窗口，累计 {{ evidenceConceptLedgerCount }} 条）</template></template>
              <template v-else>学习事件 {{ evidence.length }} 条（教学 + 目标 / 路径）</template>
              ，其中
              {{ evidenceFiltered.filter((e) => evidenceLowConfidence(e.score) && !isDomainEvidence(e.title)).length }} 条置信度低于 50%。<MkHint :text="EVIDENCE_CONCLUSION_TITLE" label="学习事件" />
            </p>
            <div class="ld-ev-scroll">
              <!-- 明细常驻（2026-10-11 用户走查「折叠干嘛」）：监控窗改内滚后折叠失去职责——
                   它挡住的正是视口内的滚动容器，结论行本就常驻其上；撤 details 直接渲染。
                   P2：带 sessionId 的行可点下钻只读预览（与教学会话 pane 同一抽屉，可再展开全屏监控）
                   2026-10-31 外部评审 P2-6：校准明细块与事件列表之间原无小标题，校准块只有一两条时
                   下方首行读成「孤立悬空行」——列表补小节标题（同 ld-calib__head 层级）。 -->
              <div v-if="evidenceFiltered.length" class="ld-ev-details">
                <span
                  class="ld-calib__head ld-ev-listhead"
                  :title="EVIDENCE_LIST_TITLE"
                >事件时间线<MkHint :text="EVIDENCE_LIST_TITLE" label="事件时间线" /></span>
                <div class="ld-evidence">
                <div
                  v-for="(e, i) in evidenceFiltered"
                  :key="i"
                  class="ld-ev"
                  :class="{ 'ld-ev--link': !!e.sessionId }"
                  :role="e.sessionId ? 'button' : undefined"
                  :tabindex="e.sessionId ? 0 : undefined"
                  :title="e.sessionId ? '打开该事件的只读详情' : undefined"
                  @click="e.sessionId && openSessionPreview(e.sessionId)"
                  @keydown.enter="e.sessionId && openSessionPreview(e.sessionId)"
                  @keydown.space.prevent="e.sessionId && openSessionPreview(e.sessionId)"
                >
                  <span class="ld-ev__rail" aria-hidden="true"></span>
                  <span
                    class="ld-ev__dot"
                    :class="`is-${evidenceRowTone(e)}`"
                    :title="evidenceFullTooltip(e.title, e.signal, e.score, { sessionId: e.sessionId, taskId: e.taskId, happenedAt: e.happenedAt })"
                  ></span>
                  <div class="ld-ev__main">
                    <div class="ld-ev__top">
                      <strong>{{ evidenceTypeZh(e.title) }}</strong>
                      <span class="ld-ev__signal" :class="`is-${evidenceRowTone(e)}`">{{ evidenceRowSignal(e) || '—' }}</span>
                      <span v-if="evidenceRowLowConfidence(e)" class="ld-ev__lack" title="置信度低于 50%，结论仅供参考">证据不足</span>
                      <MkHint
                        class="ld-ev__hint"
                        :text="evidenceFullTooltip(e.title, e.signal, e.score, { sessionId: e.sessionId, taskId: e.taskId, happenedAt: e.happenedAt })"
                        label="事件证据说明"
                        @click.stop
                      />
                    </div>
                    <span v-if="e.detail" class="ld-ev__detail">{{ e.detail }}</span>
                    <!-- 只有教学/评估类事件才有「掌握度置信」这条轴；路径创建/生成的过程完成度
                         不是学习成败，画 100% 绿条会被读成掌握度。 -->
                    <span v-if="!isDomainEvidence(e.title)" class="ld-ev__conf" :title="evidenceFullTooltip(e.title, e.signal, e.score, { sessionId: e.sessionId, taskId: e.taskId, happenedAt: e.happenedAt })">
                      <!-- 2026-12-06：原先条的宽度 = 置信百分比，0% 退化成一颗小点、60% 却是半条，
                           左缘对不齐也读不出「满格是多少」。改成固定轨道 + 内填百分比。 -->
                      <span class="ld-ev__track" aria-hidden="true">
                        <i
                          class="ld-ev__confbar"
                          :class="`is-${evidenceConfidenceTone(e.score)}`"
                          :style="{ width: Math.max(0, Math.round(e.score * 100)) + '%' }"
                        ></i>
                      </span>
                      <em>置信 {{ Math.round(e.score * 100) }}%</em>
                    </span>
                    <span v-if="e.concepts.length" class="ld-chips">
                      <span v-for="c in e.concepts.slice(0, 4)" :key="c" class="ld-chip" :title="c">{{ c }}</span>
                    </span>
                    <span v-if="e.sessionId || e.taskId" class="ld-ev__src">
                      {{ evidenceSourceText(e) }}
                      <!-- 2026-11-11 第二轮「从证据回到具体课堂」：整行可点原先只有悬停光标提示，
                           键盘用户也看不到入口。补一枚可见的「查看课堂」文案（行本身仍是按钮，
                           文案不单独聚焦，避免 role=button 内再嵌一个交互控件）。 -->
                      <span v-if="e.sessionId" class="ld-ev__go">{{ evidenceOpenText(e.title) }} →</span>
                    </span>
                  </div>
                  <span class="ld-ev__time" :title="absTime(e.happenedAt) || e.time">{{ e.time }}</span>
                </div>
              </div>
              </div>
              <p v-else-if="evidence.length" class="ld-none ld-ev-filterempty">
                没有与「{{ evidenceConcept }}」关联的证据
                <button type="button" class="mk-link" @click="clearEvidenceConcept">查看全部事件</button>
              </p>
              <p v-else class="ld-none">
                {{ '暂无证据记录' }}
              </p>
            </div>
          </template>
          <!-- 校准记录视图（2026-12-06 用户走查：原始日志一行一坨读不出误判）：
               改成标准表：类型 / 预测·调整 / 实测·状态 / 偏差判定 / 依据 / 时间。
               类型筛选把「检查点预测」与「难度调整」分开；偏差判定列把
               「预测 0% 却通过」这类高价值校准样本一秒拎出来。 -->
          <template v-else>
            <div class="ld-ev-scroll">
              <div v-if="calibrationDetails.length" class="ld-calib">
                <div class="ld-calib__bar">
                  <span
                    class="ld-calib__head"
                    :title="`校准记录＝判分前预测 · 复习结果（FSRS rating） · 难度调整。接口按发生时间倒序最多取 30 条，当前 ${calibrationDetails.length} 条。与学习事件时间线是两个不相交的集合`"
                  >校准记录 {{ calibRows.length }} / {{ calibrationDetails.length }} 条</span>
                  <div class="mk-seg ld-calib__seg" role="group" aria-label="按校准类型筛选">
                    <button
                      v-for="t in calibTypeTabs"
                      :key="t.key"
                      type="button"
                      class="mk-seg__item"
                      :class="{ 'mk-seg__item--active': calibTypeFilter === t.key }"
                      :aria-pressed="calibTypeFilter === t.key"
                      @click="calibTypeFilter = t.key"
                    >{{ t.label }} {{ t.count }}</button>
                  </div>
                </div>
                <!-- 概念筛选只作用于事件时间线；校准记录是路径全量，切过来时显式说明，
                     不再让上方那颗概念筛选读起来像对整卡生效。 -->
                <p v-if="evidenceConcept" class="ld-calib__scope" role="note">
                  校准记录为路径全量视图，不受概念「{{ evidenceConcept }}」筛选影响（概念筛选只作用于事件时间线）
                </p>
                <div v-if="calibRows.length" class="mk-table-scroll">
                  <table class="mk-table mk-table--dense ld-calib__table">
                    <colgroup>
                      <col class="ld-calib__col-type" />
                      <col class="ld-calib__col-value" />
                      <col class="ld-calib__col-status" />
                      <col class="ld-calib__col-verdict" />
                      <col />
                      <col class="ld-calib__col-time" />
                    </colgroup>
                    <thead>
                      <tr>
                        <th scope="col">类型</th>
                        <th scope="col">预测 / 调整</th>
                        <th scope="col">实测 / 状态</th>
                        <th scope="col">偏差判定</th>
                        <th scope="col">依据</th>
                        <th scope="col" class="mk-num">时间</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr v-for="(c, i) in calibRows" :key="calibRowKey(c, i)">
                        <td>
                          <span class="mk-badge mk-badge--sm" :class="calibBadgeCls(c.type)">{{ calibTypeText(c.type) }}</span>
                          <span v-if="c.conceptName || c.conceptKey" class="ld-calib__concept" :title="c.conceptKey">{{ c.conceptName || c.conceptKey }}</span>
                        </td>
                        <td class="ld-calib__value">
                          <template v-if="calibKind(c) === 'checkpoint'">
                            <strong>{{ c.predictedPct != null ? `${c.predictedPct}%` : '—' }}</strong>
                            <span v-if="calibSourceShort(c)" class="ld-calib__src">{{ calibSourceShort(c) }}</span>
                          </template>
                          <template v-else-if="calibKind(c) === 'review'">
                            <strong>{{ c.rating ? (CALIB_RATING_ZH[String(c.rating)] || c.rating) : '—' }}</strong>
                          </template>
                          <template v-else>
                            <strong>{{ c.baseline ?? '—' }} → {{ c.adjusted ?? '—' }}</strong>
                            <span class="ld-calib__src">{{ c.direction || '—' }}</span>
                          </template>
                        </td>
                        <td>
                          <template v-if="calibKind(c) === 'checkpoint'">
                            <span class="ld-calib__status" :class="c.passed ? 'is-ok' : 'is-bad'">{{ c.passed ? '通过' : '未通过' }}</span>
                          </template>
                          <template v-else-if="calibKind(c) === 'review'">
                            <span class="ld-calib__status">掌握 {{ c.masteryPct != null ? `${c.masteryPct}%` : '—' }}</span>
                          </template>
                          <template v-else>
                            <span class="ld-calib__status" :class="c.applied ? '' : 'is-muted'">{{ c.applied ? '已生效' : '未生效' }}</span>
                          </template>
                        </td>
                        <td>
                          <span
                            v-if="calibVerdict(c).text"
                            class="ld-calib__verdict"
                            :class="`is-${calibVerdict(c).cls}`"
                            :title="calibVerdict(c).title"
                          >{{ calibVerdict(c).text }}</span>
                          <span v-else class="mk-na">—</span>
                        </td>
                        <td class="ld-calib__basis">
                          <button
                            v-if="calibBasis(c)"
                            type="button"
                            class="ld-calib__basis-btn"
                            :class="{ 'is-expanded': expandedCalibKeys.has(calibRowKey(c, i)) }"
                            :title="calibBasisFull(c)"
                            @click="toggleCalibBasis(calibRowKey(c, i))"
                          >{{ expandedCalibKeys.has(calibRowKey(c, i)) ? calibBasisFull(c) : calibBasis(c) }}</button>
                          <span v-else class="mk-na">—</span>
                        </td>
                        <td class="mk-num ld-calib__time" :title="absTime(c.happenedAt)">{{ timeAgo(c.happenedAt) }}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
                <p v-else class="ld-none">该类型暂无记录</p>
              </div>
              <p v-else class="ld-none">
                {{ '暂无校准记录' }}
              </p>
            </div>
          </template>
        </section>
      </div>

      <!-- 全路径汇总已撤（2026-12-05 六页签去重）：
           学习压力四读数 + 四线趋势图 → 概览右栏「学习状态汇总」（同一份读数的唯一位）；
           趋势与建议 8 项 → 画像「课程控制」卡（同为调控参数，此前画像写一份、这里又写一份）。
           证据页从此只讲当前路径切片的证据，不再在页底挂一整组学习者级卡片。 -->
    </div>

    <!-- ============ 知识图谱：概念图画布（节点=概念，边=前置/属于）
         卡片走 .mk-card 原语（原 ld-card* 是不存在的私有类，渲染成无样式裸块） ============ -->
    <div v-else-if="tab === 'graph'" class="ld-tabpage" id="ld-panel-graph" role="tabpanel" aria-labelledby="ld-tab-graph">
      <section class="mk-card">
        <div class="mk-card__head">
          <h3 class="mk-card__title">知识图谱</h3>
          <span v-if="graphMeta" class="mk-card__meta" :title="graphCountTitle">
            <template v-if="graphMeta.truncated">{{ GRAPH_TRUNCATED_NOTE }} {{ graphMeta.totalConcepts }} 个 · </template>
            {{ scopeNote.label }} · {{ graphEnteredCount }} 个已进入教学<template v-if="graphOnlyCount"> · 另 {{ graphOnlyCount }} 个未进入教学</template>
          </span>
        </div>
        <MkGraphExplorer
          :nodes="graphViewNodes"
          :edges="graphEdges"
          :paths="graphMeta?.paths ?? []"
          :path-id="scopePathId || null"
          :show-path-rail="false"
          :default-hide-isolated="false"
          :default-side-open="false"
          :theme="graphTheme"
          :loading="graphLoading"
          :error="graphError"
          height="100%"
          :concept-facts="conceptFacts"
          empty-hint="这位学习者还没有概念图数据，路径生成后会自动补齐前置依赖并生成图谱。"
        />
      </section>
    </div>

    <!-- ============ 教学会话（2026-10-11 深设计）：列方言对齐平台「教学会话」页 ============ -->
    <div v-else-if="tab === 'sessions'" class="ld-tabpage" id="ld-panel-sessions" role="tabpanel" aria-labelledby="ld-tab-sessions">
      <section class="mk-card">
        <div class="mk-card__head">
          <!-- 与侧栏「教学会话」同名不同量：这里只看本账号最近 20 节（默认有效），量在全量列表 -->
          <h3 class="mk-card__title" title="本账号最近 20 节课堂（默认只看有效课堂）。平台全量课堂见侧栏「教学会话」">教学会话</h3>
          <!-- 2026-10-23 走查：卡头原来写「N 节 · 有效 N · 废弃 N」，与下一条工具栏的三枚
               pills（有效 / 已废弃 / 窗口全部）是同一组计数读了两遍——读数归 pills，
               卡头只保留加载中/失败的即时状态。 -->
          <span v-if="ldSessLoading || ldSessError" class="mk-card__meta">
            <MkLoading v-if="ldSessLoading" inline min text="加载中…" />
            <template v-else>加载失败</template>
          </span>
          <!-- 读数归 pills；卡头只留作用域（会话列表随页级路径范围收窄，必须自明）
               + 触及窗口上限时的截断披露 -->
          <span v-else class="mk-card__meta" :title="ldSessionMetaTitle">
            {{ scopeNote.label }}<template v-if="ldSessionRows.length >= LD_SESSION_WINDOW"> · 近 {{ LD_SESSION_WINDOW }} 节窗口</template>
          </span>
        </div>
        <!-- 工具栏：视角（有效/废弃重试/窗口全部）+ 阶段（>1 阶段才出）。视角默认「有效」——
             仿真驱动的 1 秒废弃重试是驱动产物，不是教学事件（与概览「最近会话」预览同一口径） -->
        <div v-if="!ldSessLoading && !ldSessError && ldSessionRows.length" class="ld-filtbar">
          <div class="ld-filtbar__grp" role="group" aria-label="课堂视角">
            <button
              v-for="v in ldSessViews" :key="v.key" type="button" class="mk-pill"
              :class="{ 'mk-pill--active': ldSessView === v.key }" :aria-pressed="ldSessView === v.key"
              :title="v.title" @click="ldSessView = v.key"
            >{{ v.label }} · {{ v.count }}</button>
          </div>
          <div v-if="ldStageChips.length > 1" class="ld-filtbar__grp" role="group" aria-label="按阶段筛选课堂">
            <button
              type="button" class="mk-pill" :class="{ 'mk-pill--active': ldStageFilter === 'all' }"
              :aria-pressed="ldStageFilter === 'all'" @click="ldStageFilter = 'all'"
            >全部阶段 · {{ ldSessViewRows.length }}</button>
            <button
              v-for="c in ldStageChips" :key="c.key" type="button" class="mk-pill"
              :class="{ 'mk-pill--active': ldStageFilter === c.key }" :aria-pressed="ldStageFilter === c.key"
              @click="ldStageFilter = c.key"
            >{{ c.label }} · {{ c.count }}</button>
          </div>
        </div>
        <div v-if="ldSessionRowsFiltered.length" class="mk-table-scroll">
          <!-- 行整行可点（打开只读座舱）：挂 --click 才有 pointer 光标；键盘入口由主题格的原生
               button 承担（审核 #20），行本身不设 tabindex，避免与按钮重复落在 Tab 序里。 -->
          <table class="mk-table mk-table--click">
            <thead>
              <!-- 列方言对齐平台页（2026-10-06 审核 #39「三行并两行」同法），并按用户走查
                   把「阶段」拆回独立列（里程碑是被 阶段切换器 直接筛选的维度，混在身份副行里
                   既读不出可筛性、也让副行变成两件事的拼盘）：会话身份=主题+路径，阶段单列。
                   列序按「读一条会话的叙事」重排（2026-10-11）：身份 → 课程位置（阶段→进度，
                   两级位置相邻）→ 结果状态 → 过程量（互动）→ 产出（课后总结）→ 元信息（时间/ID） -->
              <tr><th scope="col">课堂</th><th scope="col">阶段</th><th scope="col">进度</th><th scope="col">状态</th><th scope="col">课堂类型</th><th scope="col">互动</th><th scope="col">课后总结</th><th scope="col">时间</th></tr>
            </thead>
            <tbody>
              <tr v-for="s in ldSessionRowsFiltered" :key="s.id" class="ld-pane-row" @click="openSessionPreview(s.id)">
                <td>
                  <!-- 审核 #20（2026-10-06）：整行可点（鼠标）但完全不可聚焦，键盘用户打不开任何会话。
                       主题格给出行级真按钮入口（原生 button，Enter/Space/焦点环天然可用）。 -->
                  <div class="mk-cell-main">
                    <strong :title="s.topic">
                      <button type="button" class="ld-topic-btn" :title="`打开只读预览：${s.topic}`" @click.stop="openSessionPreview(s.id)">{{ s.topic }}</button>
                    </strong>
                    <span class="mk-cell-sub" :title="s.skill">{{ s.skill }}</span>
                  </div>
                </td>
                <td>
                  <!-- 阶段列降噪（2026-12-05 教学会话走查）：这一列的值域只有「里程碑 N/总数」，
                       同一档位的课连着排十几行同色蓝标，色块本身不携带任何区分信息，
                       只把整张表推成彩色。改成与时间列同档的次级文字，值照旧可读。 -->
                  <span v-if="s.stage !== '—'" class="ld-sub" :title="`按里程碑归属：${s.stage}`">{{ s.stage }}</span>
                  <span v-else class="ld-sub">—</span>
                </td>
                <td>
                  <!-- 进度优先于「已完成」字样（2026-10-11 深设计）：状态列已写状态，
                       这里再写一次是同屏复读；有进度数据就出真实行程（完成态给绿条+绿字数），
                       完成后本节只推进到路径的 x/y 这本就是要点（原先被「已完成」盖掉） -->
                  <span v-if="sessionProgressPct(s.progress) !== null" class="ld-prog" :title="ldProgTitle(s)">
                    <span class="ld-prog__num">{{ sessionProgressText(s.progress, s.status) }}</span>
                    <span class="mk-minibar ld-prog__bar">
                      <i class="mk-minibar__fill" :data-tone="sessionProgressTone(s.status) || undefined" :style="{ width: (sessionProgressPct(s.progress) ?? 0) + '%' }"></i>
                    </span>
                  </span>
                  <span v-else class="ld-sub">—</span>
                </td>
                <td>
                  <span class="mk-badge" :class="sessPaneBadgeCls(s.status)">{{ statusText(s.status) || '—' }}</span>
                  <!-- 低参与标注（平台页拍板 #1 判例）：completed 但用户消息 <2 条——状态机确属终态，
                       运营口径单独标注，避免「完成」被读成真实参与过 -->
                  <span
                    v-if="s.lowPart" class="mk-badge mk-badge--sm mk-badge--muted"
                    title="低参与：完成时学习者消息不足 2 条，无真实学习参与证据"
                  >低参与</span>
                </td>
                <td>
                  <span class="mk-badge" :class="sessionModeBadgeCls(s.mode)" :title="sessionModeTitle(s.mode)">{{ sessionModeText(s.mode) }}</span>
                </td>
                <td>
                  <div class="ld-ia" :title="ldInteractTitle(s)">
                    <b class="ld-ia__dur" :class="{ 'ld-ia__dur--long': s.durationMin >= LD_IDLE_LONG_MINUTES }">{{ s.duration }}</b>
                    <span class="mk-cell-sub">{{ s.turns }} 回合 · 知识 {{ s.kpCount }} 点</span>
                  </div>
                </td>
                <td>
                  <!-- 完整总结退成纯文本、异常档才挂徽章（2026-12-05 降噪，理由见 ldWrapupDone） -->
                  <span v-if="ldWrapupDone(s)" class="ld-sess-out__ok" :title="ldWrapupTitle(s)">{{ ldWrapupText(s) }}</span>
                  <span v-else class="mk-badge" :class="ldWrapupBadgeCls(s)" :title="ldWrapupTitle(s)">{{ ldWrapupText(s) }}</span>
                  <span
                    v-if="s.advisory" class="mk-badge ld-adv" :class="advisoryOpsBadgeCls(s.advisory)"
                    :title="advisoryOpsTitle(s.advisory)"
                  ><span class="ld-adv__txt">{{ advisoryOpsText(s.advisory) }}</span></span>
                </td>
                <!-- 开始时间是相对人话（「3 天前」）→ 无衬线。
                     课堂 ID 不再单独占列（2026-12-05 走查 P0）：142px 的等宽短 ID 把一个
                     纯排查用的机器串摆成第 9 列，把「课堂」主列压到 257px、任务标题
                     整列 `…` 截断。ID 移进抽屉副标题（可复制），表里只留人读的内容。 -->
                <td class="ld-sub" :title="s.startAbs || undefined">{{ s.startAgo }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <!-- ◌ 在字体缺 U+25CC 时只剩两笔短线、读作「图标没加载」（OpsContent 同判例），
             换共享 lucide Inbox（2026-11-22 审计 P3） -->
        <MkEmptyState
          v-else-if="!ldSessLoading && !ldSessError"
          :title="ldSessEmptyTitle" :description="ldSessEmptyDesc"
        >
          <template #icon><Inbox :size="22" :stroke-width="1.7" /></template>
        </MkEmptyState>
      </section>
    </div>

    <!-- ============ 记忆与调度（FSRS 普查 + 调度治理，2026-11-09 页签裁并） ============ -->
    <div v-else-if="tab === 'memory'" class="ld-tabpage" id="ld-panel-memory" role="tabpanel" aria-labelledby="ld-tab-memory">
      <section v-if="memoryPaneRows.length" class="mk-card">
        <div class="mk-card__head">
          <!-- 与侧栏「记忆与复习」同名不同粒度：这里按概念逐项做 FSRS 普查，那边按用户汇总待复习量 -->
          <h3 class="mk-card__title" :title="memoryPaneTitle">{{ MEMORY_PANE_TITLE }}</h3>
          <span class="mk-card__meta" :title="memMetaTitle">{{ memMetaText }}</span>
        </div>
        <!-- 视角（按复习状态分档）：把「待复习」这一档单独拎出来看，是这张表唯一的可动作子集。
             操作列已撤（2026-10-11）：后端无单点复习接口，每行按钮都是同一个学习者级深链、
             不携带该行身份——逐行重复按钮等于暗示不存在的单点复习功能，入口收归卡头单链接。 -->
        <div class="ld-filtbar" role="group" aria-label="按复习状态筛选">
          <div class="ld-filtbar__grp">
            <button
              v-for="v in memViews" :key="v.key" type="button" class="mk-pill"
              :class="{ 'mk-pill--active': memView === v.key }" :aria-pressed="memView === v.key"
              :title="v.title" @click="memView = v.key"
            >{{ v.label }} · {{ v.count }}</button>
          </div>
        </div>
        <div class="mk-table-scroll">
          <table class="mk-table ld-memtable">
            <!-- 列宽契约（2026-12-05 Quiet UI 降噪 · P1）：此前「知识点」列吃光剩余宽度，
                 与右侧读数之间裂开一大段纯黑空白；两列都画宽色条时整页又成了双排彩虹。
                 现在：知识点列有上限、读数列定宽，掌握度留一根 56px 极细单色微条当强弱锚点，
                 记忆强度只出右对齐等宽数字（不再画条——两列并排画条正是噪声主源）。 -->
            <colgroup>
              <col class="ld-memtable__col-concept" />
              <col class="ld-memtable__col-meter" />
              <col class="ld-memtable__col-num" />
              <col class="ld-memtable__col-due" />
              <col class="ld-memtable__col-extract" />
              <col class="ld-memtable__col-state" />
            </colgroup>
            <thead>
              <!-- 「来源」列名与取值不符（值是回忆次数与最近回忆时间，不是来源）→ 更名；
                   2026-11-11 用户「提取史是个什么说法」：「提取」是记忆学词汇，运营读起来像数据提取，
                   列名改成「回忆记录」——它回答的就是「这个概念被想起来几次、最后一次是什么时候」。
                   lastSeenAt 一并消费（原先只出计数，最近回忆时间被 title 藏着）。 -->
              <tr>
                <th scope="col" class="mk-th--sortable" :aria-sort="memSortState('concept')"
                  title="点列头排序：按知识点名称（中文拼音序）"
                  @click="toggleMemSort('concept')"
                ><button type="button" class="mk-th__btn" @click.stop="toggleMemSort('concept')">知识点<span class="mk-th__caret" aria-hidden="true"></span></button></th>
                <th scope="col" class="mk-th--sortable" :aria-sort="memSortState('mastery')"
                  title="与证据 / 图谱使用同一概念记录。点列头排序：升序 = 掌握度最弱的在前（没有掌握读数的行恒排末尾）"
                  @click="toggleMemSort('mastery')"
                ><button type="button" class="mk-th__btn" @click.stop="toggleMemSort('mastery')">掌握度<span class="mk-th__caret" aria-hidden="true"></span></button></th>
                <th scope="col" class="mk-th--sortable" :aria-sort="memSortState('strength')"
                  title="点列头排序：升序 = 记忆强度最弱的在前（没有强度读数的行恒排末尾）"
                  @click="toggleMemSort('strength')"
                ><button type="button" class="mk-th__btn" @click.stop="toggleMemSort('strength')">记忆强度<span class="mk-th__caret" aria-hidden="true"></span></button></th>
                <th scope="col" class="mk-th--sortable" :aria-sort="memSortState('due')"
                  title="点列头排序：升序 = 逾期最久的在前（没有到期时间的行恒排末尾）"
                  @click="toggleMemSort('due')"
                ><button type="button" class="mk-th__btn" @click.stop="toggleMemSort('due')">复习到期<span class="mk-th__caret" aria-hidden="true"></span></button></th>
                <th scope="col" class="mk-th--sortable" :aria-sort="memSortState('extract')"
                  title="点列头排序：降序 = 回忆次数最多的在前"
                  @click="toggleMemSort('extract')"
                ><button type="button" class="mk-th__btn" @click.stop="toggleMemSort('extract')">回忆记录<span class="mk-th__caret" aria-hidden="true"></span></button></th>
                <th scope="col" class="mk-th--sortable" :aria-sort="memSortState('state')"
                  title="点列头排序：按复习状态分档（待复习 → 稳固 → 学习中 → 薄弱 → 未初始化）"
                  @click="toggleMemSort('state')"
                ><button type="button" class="mk-th__btn" @click.stop="toggleMemSort('state')">状态<span class="mk-th__caret" aria-hidden="true"></span></button></th>
              </tr>
            </thead>
            <tbody>
              <!-- 降透明度只标「未初始化」（无任何记忆痕迹），不标「无强度读数」：
                   待复习行可能同样没有 retrievability（FSRS 未算出），但它恰恰是最该看的一行 -->
              <tr v-for="r in memoryRowsFiltered" :key="r.key" :class="{ 'ld-memrow--uninit': r.uninit }">
                <td class="ld-strong ld-memtable__concept" :title="r.label">{{ r.label }}</td>
                <td class="ld-memtable__mastery">
                  <!-- 掌握度：保留一根 56px 极细单色微条 + 右对齐等宽数值。
                       微条只表达强弱梯度（低掌握度用克制红），不再画成通栏宽条。 -->
                  <span v-if="r.mastery != null" class="ld-metric" :title="`掌握度 ${r.mastery}%`">
                    <span class="ld-metric__bar"><i :data-tone="r.masteryTone" :style="{ width: r.mastery + '%' }"></i></span>
                    <em class="ld-metric__val" :class="{ 'ld-metric__val--low': r.mastery < 40 }">{{ r.mastery }}%</em>
                  </span>
                  <span v-else class="ld-none">—</span>
                </td>
                <td class="ld-memtable__num">
                  <!-- 记忆强度：只出右对齐等宽数字（2026-12-05 Quiet UI）。
                       与掌握度并排各画一条宽色条是整页噪声的主源，且上下两表绿/蓝撞色。 -->
                  <em
                    v-if="r.strength != null" class="ld-metric__val ld-metric__val--solo"
                    :class="{ 'ld-metric__val--low': r.strength < 40 }" :title="r.strengthTitle"
                  >{{ r.strength }}%</em>
                  <span v-else class="ld-none">—</span>
                </td>
                <td class="ld-sub" :class="{ 'ld-due--overdue': r.overdue }" :title="r.dueAbs || undefined">{{ r.due }}</td>
                <td class="ld-sub" :title="r.seenAbs || undefined">{{ r.extract }}</td>
                <td>
                  <!-- 状态：实心彩标退回「圆点 + 文字」（2026-12-05 Quiet UI）——一列全是胶囊时色块盖过读数 -->
                  <span class="ld-state" :data-tone="r.tone" :title="r.stateTitle">
                    <i class="ld-state__dot" aria-hidden="true"></i>{{ r.stateText }}
                  </span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
      <!-- 空态进卡（2026-11-06 用户「有的空态是这样有的空态又是图二这样」）：
           这一段平时是一张带卡头的 mk-card（含普查口径 meta），空态却裸在页面底色上，
           与相邻的「图谱」页签（空态在图卡里）读成两套。空态占据被替换内容的容器，
           卡头保留——它交代这张表是什么，不因没有数据而消失。 -->
      <section v-else class="mk-card">
        <div class="mk-card__head">
          <h3 class="mk-card__title" :title="memoryPaneTitle">{{ MEMORY_PANE_TITLE }}</h3>
          <span class="mk-card__meta" :title="memMetaTitle">{{ memMetaText }}</span>
        </div>
        <MkEmptyState title="暂无记忆数据" :description="memoryEmptyDesc" />
      </section>
      <!-- 调度与治理（温故计划 / 归并审计 / 同族重复 / 回滚）随 MemoryReview 一并进入本页签：
           到期清单预览与上方 FSRS 普查为同一概念集，故省略（omit-due-preview）；
           归并审计与同族重复在嵌入态压缩为单行轻量状态条（compact-audit），回滚动作仍可展开触达。 -->
      <!-- 空态已由宿主卡承担：无 FSRS 行时不再挂载子组件，否则同一「没有记忆数据」会出两套文案 -->
      <MemoryReview v-if="memoryPaneRows.length" :user-id="subPage?.id || ''" :omit-due-preview="true" :compact-audit="true" />
    </div>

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
import { computed, nextTick, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Inbox } from 'lucide-vue-next'
import { subPage, openSubPage, setSubPageLabel } from './store'
import { isDegradedWrapup } from './cockpitWrapup'
import { formatTime } from './cockpitFormat'
import { liveLearners, liveUsers, liveVirtuals, liveRefreshSeq, liveGetLearnerDetail, liveGetLearnerEvidence, liveGetLearnerPredictions, liveRecomputeLearner, liveGetMemoryTraces, timeAgo, errMsg, type LearnerEvidenceRaw, type LoadCurvePoint, type PredictionCalibration, type MemoryTraceRow, type CalibrationDetailItem } from './live'
import { evidenceDotTone, evidenceLowConfidence, evidenceSignalZh, evidenceTypeZh, evidenceFullTooltip, evidenceConfidenceTone, evidenceDensityTooltip, evidenceDetailText } from './evidence'
import { transferReadinessZh, misconceptionRiskZh, normalizeLearnerTab, levelWordZh, tidyNarrativeText } from './learner-profile'
import {
  learnerMetric,
  toDisplayHundred,
  toDisplayHundredSigned,
  toneOfHundred,
  LEARNER_METRIC_BAND_HUNDRED,
  type LearnerMetricKey,
} from '@/utils/learnerMetrics'
// pathStatusText / pathStatusBadge：路径域状态文案与徽章（active → 「学习中」；全局字典是「进行中」）。
// 本文件已从 './statusText' 引入同名 statusText（会话域），故此处显式改名，避免两条文案链混用。
import { loadCaliber, panelScopeNote, statusText as pathStatusText, statusBadge as pathStatusBadge } from './opsShared'
import { profileFieldText, profileFieldHint, type ProfileSection } from './learner-profile-fields'
import { useTableSort } from './useTableSort'
import { adminLearningContentApi, adminMemoryReviewApi, adminTeachingSessionsApi, adminGoalConversationsApi, adminOpsApi, getUserIncludingDeleted } from '@/api/adminApi'
import {
  statusText,
  sessionStatusBadgeCls,
  sessionProgressPct,
  sessionProgressText,
  sessionProgressTitle,
  sessionProgressTone,
  sessionModeText,
  sessionModeBadgeCls,
  sessionModeTitle,
  advisoryOpsText,
  advisoryOpsTitle,
  advisoryOpsBadgeCls
} from './statusText'
import type { SessionProgress, OpsAdvisoryLike } from './statusText'
import type { ConceptBarTone, ConceptLedgerItem, LearnerTab } from './learner-profile'
import { askConfirm } from './useConfirm'
import { toast } from '@/utils/toast'
import type { EChartsCoreOption } from 'echarts/core'
import MkChart from '@/components/mk/MkChart.vue'
import MkSelect from '@/components/mk/MkSelect.vue'
import { onTabRowKeydown } from '@/utils/rovingTablist'
import MkGraphExplorer from '@/components/mk/MkGraphExplorer.vue'
import type { MkGraphConceptFacts } from '@/components/mk/MkGraph.vue'
import type { MkGraphNode, MkGraphEdge } from '@/components/mk/MkGraph.vue'
import MkEmptyState from '@/components/mk/MkEmptyState.vue'
import MkLoading from '@/components/mk/MkLoading.vue'
import MkSkeleton from '@/components/mk/MkSkeleton.vue'
import MkDetailHero from '@/components/mk/MkDetailHero.vue'
import MkSubTabs from '@/components/mk/MkSubTabs.vue'
import MemoryReview from './MemoryReview.vue'
import MkHint from './MkHint.vue'
import MkRowList from '@/components/mk/MkRowList.vue'
import MkRow from '@/components/mk/MkRow.vue'
import { copyText } from '@/utils/clipboard'
import LearnerSessionPreviewDrawer from './LearnerSessionPreviewDrawer.vue'
import { useIsDark } from '@/composables/useIsDark'
import { MK_CHART_PALETTES } from '@/components/mk/chartPalette'
import { CONCEPT_BAND_LABEL } from '@/utils/conceptBands'
import { conceptBandOf, type ConceptBand } from '@/utils/graphSemantics'

const isDark = useIsDark()

/* ---------- 文案单源（R6 同文件复读治理）：同一句用户可见文案只在此定义一次，模板/脚本就地引用 ---------- */
/* 图例文案：默认值不再逐格挂胶囊，改为「灰字 = 初始默认值」一句（2026-11-09 走查） */
const PRIOR_LEGEND = '灰字 = 初始默认值'
const PRIOR_FIELD_TITLE = '这一格还没有学习记录支撑，展示的是平台初始默认值，会随学习记录积累更新'
const DERIVED_FIELD_LABEL = '规则推导'
const DERIVED_FIELD_TITLE = '这一格由已采集的数据按固定规则推导，不是直接测量值。规则见后端对应字段的注释'
/** 卡头图例只在卡内确实有默认值格时出现（无默认值的卡不挂一句用不上的说明） */
function anyPrior(...groups: Array<Array<{ prior?: boolean }>>): boolean {
  return groups.some((rows) => rows.some((r) => r.prior))
}
const LOAD_ZONE_LSS = `${learnerMetric('lss').label}（0-100，越高越累）`
const LOAD_ZONE_KTL = `${learnerMetric('ktl').label}（慢速均值，越高累积越久）`
// 2026-11-29 管理端走查：此处原写「LF 疲劳度」，与 learnerMetrics 的单点标签
// 「LF 学习疲劳」及同页指标卡不一致（同一读数两个名字）。改为取单点定义。
const LOAD_ZONE_LF = `${learnerMetric('lf').label}（0-100，≥60 警戒）`
const LOAD_ZONE_LSB = learnerMetric('lsb').label
// 2026-11-29 正文降噪：计算式从图例可见行移到这里（图例只报指标名 + 单位口径）。
const LOAD_ZONE_LSB_TITLE = '整体状态＝学习负荷 − 学习疲劳。负值表示疲劳已超过负荷。'
/* 2026-11-01 外部评审 P0：证据 Tab 的概念信号（掌握度）与「记忆与复习」里的记忆强度
   （FSRS 可提取率）是两条独立轴，各自都对，但同屏并列且不说明关系时会被读成自相矛盾
   （「进行中」vs「稳固 93%」）。这里把两条轴的关系写在概念信号的悬停说明里。 */
const SIG_TIER_NOTE = '概念信号按概念清单的掌握度分档（来自学习证据与课堂表现）。'
  + '\n与概览概念掌握、知识图谱共用同一组判据（45% / 80%）：同一概念在四处应是同一档。'
  + '\n图谱还会包含尚未进入教学的组成部分，那些节点不计入本卡的「已进入教学」概念清单。'
  + '\n「记忆与调度」里的记忆强度是按 FSRS 可提取率算的另一条轴：一个概念可以先在掌握度上仍是「进行中」，同时因为刚刚复习过而记忆强度回升。两条轴判据不同，可以同时出现，不是互相矛盾。'
/* 证据时间线的口径原本只挂在结论行/列表头的 title 上，移动端不可达（2026-12-01 P2）；
   抽成常量后桌面 title 与移动端「说明」入口共用同一句。 */
const EVIDENCE_CONCLUSION_TITLE =
  '学习事件＝教学类（课堂 / 任务 / 总结 / 评估）与目标·路径类事件合并后的时间线。' +
  '接口教学类只取近 20 条、目标路径类全量并入，故是「最近」而非「共」。低置信计数仅供参考，不构成「证据不足」判定'
const EVIDENCE_LIST_TITLE = '教学类事件接口侧只取近 20 条，目标与路径类事件全量并入，带会话的行可进只读座舱'
const CALIB_META_TITLE = '预测与实际情况的吻合率（非学习者自评）'
const INSIGHT_RATE_TITLE = '分母是真正产生过可核对建议归因的课次，不是全部预测记录。'
  + '两类读数样本不同，所以 1/8 与 9/12 不能直接相减或相加。'
/** 概念数值掌握度的悬停说明（2026-11-09 补）：与图谱节点、画像台账同一口径（取业务时间最新的证据信号）。
    说明它是测量值而非三档标签，运营才能看出「0.9 掉到 0.35」这种退化。 */
const MASTERY_TOOLTIP = '数值掌握度（0–100%）：按该概念业务时间最新的学习证据算出，与知识图谱节点、画像记录同一统计方式。'
  + '\n三档「迁移就绪」只回答稳不稳，读不出退化幅度——同一概念这次 90% 下次 35% 就是退化。'
  + '\n缺该值（显示「—」）表示这批数据没测到（纯模型蒸馏行或旧快照），不按 0 计——'
  + '\n上游的 0 是「无有效信号」的哨兵值，直接显示会把「没测」说成「测过了、很低」。'
const GRAPH_TRUNCATED_NOTE = '仅显示部分概念，共'
const MEMORY_PANE_TITLE = '记忆与到期概念总表'
/* 卡头悬停全文单源：空态卡与满数据卡共用同一句（文案守卫 R6 同文件重复） */
const memoryPaneTitle = `${MEMORY_PANE_TITLE}：本账号按概念逐项做的 FSRS 普查。平台按学习者汇总待复习量见侧栏「记忆与复习」`
/** 路径 stage 兜底文案（快照 / 列表两处同源） */
const milestoneStageText = (p: { completedMilestones?: unknown; totalMilestones?: unknown }) =>
  String(p.totalMilestones ? `已完成 ${p.completedMilestones ?? 0}/${p.totalMilestones} 个里程碑` : '')

interface Detail {
  name: string
  email: string
  trend: 'up' | 'down' | 'flat'
  fatigue: string
  path: string
  stage: string
  task: string
  pct: number
  /** 进度分母口径（P2 双分母标注）：pct 按路径全部任务折算，与「当前里程碑」行的里程碑内分母区分 */
  taskDone: number
  taskTotal: number
  concepts: { mastered: string[]; struggling: string[]; fragile: string[] }
  /** at：事件绝对时刻（ms）。2026-11-09：学习动态要与「最近课堂/最近目标对话」按真实时间
      合并成一条时间线，只留「8 天前」这种展示串排不了序。 */
  sessions: { at: number; time: string; title: string; result: string; tone: 'ok' | 'warn' | 'bad' | 'muted'; concepts?: string[]; sessionId?: string }[]
  snapshot: { version: string; generatedAt: string }
}

interface EvidenceItem {
  title: string
  detail: string
  time: string
  score: number
  signal: string
  concepts: string[]
  sessionId?: string
  taskId?: string
  happenedAt?: string
}

const liveDetail = ref<Detail | null>(null)
const rawDetail = ref<Record<string, unknown> | null>(null)
const liveEvidence = ref<EvidenceItem[]>([])
/** 证据域读取失败：不能静默替换成空数组，让「读不到」与「确实没有」同版面 */
const evidenceFailed = ref(false)
function retryEvidence() {
  const a = ldRecentArgs.value
  if (a) void loadDetail(a.id, { soft: true })
}
/** 校准/复习明细（2026-10-21）：检查点判分前预测、逐概念复习 rating、难度调整——**
 *  此前只在 learner_evidence.payload，证据页只有一行泛化标题。 */
const calibrationDetails = ref<CalibrationDetailItem[]>([])
/* 校准记录改表（2026-12-06）：按发生时间归档后行序会随筛选变，展开态不能再用数组下标，
   用「类型 + 时刻 + 任务」做稳定键；同时给一档类型筛选（全部 / 检查点 / 复习 / 难度）。 */
const expandedCalibKeys = ref(new Set<string>())
const calibTypeFilter = ref<'all' | 'checkpoint' | 'review' | 'difficulty'>('all')
const CALIB_RATING_ZH: Record<string, string> = { again: '重来', hard: '困难', good: '良好', easy: '轻松' }
function calibRowKey(c: CalibrationDetailItem, i: number): string {
  return `${c.type}|${c.happenedAt}|${c.taskId || ''}|${i}`
}
function calibKind(c: CalibrationDetailItem): 'checkpoint' | 'review' | 'difficulty' {
  if (c.kind) return c.kind
  if (c.type === 'checkpoint:result') return 'checkpoint'
  if (c.type === 'review:completed') return 'review'
  return 'difficulty'
}
const calibTypeTabs = computed(() => {
  const counts = { checkpoint: 0, review: 0, difficulty: 0 }
  for (const c of calibrationDetails.value) counts[calibKind(c)] += 1
  return [
    { key: 'all' as const, label: '全部', count: calibrationDetails.value.length },
    { key: 'checkpoint' as const, label: '检查点预测', count: counts.checkpoint },
    { key: 'review' as const, label: '复习评分', count: counts.review },
    { key: 'difficulty' as const, label: '难度调整', count: counts.difficulty },
  ].filter((t) => t.key === 'all' || t.count > 0)
})
const calibRows = computed(() =>
  calibTypeFilter.value === 'all'
    ? calibrationDetails.value
    : calibrationDetails.value.filter((c) => calibKind(c) === calibTypeFilter.value)
)
function toggleCalibBasis(key: string) {
  const next = new Set(expandedCalibKeys.value)
  if (next.has(key)) next.delete(key); else next.add(key)
  expandedCalibKeys.value = next
}
/** 预测来源短标（表列里只放 2 字，长解释进悬停）。 */
function calibSourceShort(c: CalibrationDetailItem): string {
  if (c.predictionSource === 'kt-estimate') return 'KT'
  if (c.predictionSource === 'knowledge-state') return '知识状态'
  return ''
}
/**
 * 偏差判定（2026-12-06）：看校准记录的核心诉求是「哪条判准了、哪条翻车」。
 * 判分预测是 0–100% 的掌握度，实测只有通过/未通过——以 50% 为「预期通过」的分界：
 * 预测 ≥50% 却没过 = 高估；预测 <50% 却过了 = 低估；极端档（≥80% / ≤20%）标「严重」。
 * 只做提示，不改任何判定；没有预测的旧记录显「—」。
 */
function calibVerdict(c: CalibrationDetailItem): { text: string; cls: string; title: string } {
  if (calibKind(c) !== 'checkpoint') return { text: '', cls: 'none', title: '' }
  const pct = c.predictedPct
  if (pct == null) return { text: '无预测', cls: 'none', title: '该条没有判分前预测，无法判断偏差' }
  const passed = c.passed === true
  const expected = pct >= 50
  if (passed === expected) {
    return { text: '吻合', cls: 'ok', title: `预测 ${pct}% 与实际「${passed ? '通过' : '未通过'}」方向一致` }
  }
  const severe = (passed && pct <= 20) || (!passed && pct >= 80)
  const text = passed ? (severe ? '严重低估' : '低估') : (severe ? '严重高估' : '高估')
  return {
    text,
    cls: severe ? 'bad' : 'warn',
    title: `预测 ${pct}% 与实际「${passed ? '通过' : '未通过'}」相反${severe ? '，偏差极端' : ''}`,
  }
}
/**
 * 依据摘要（2026-12-06）：判分理由原样是机械日志（「选项集合与答案键一致 (B)」、
 * 三层嵌套括号的模型复核说明），一行读不下来。表里只放短句，点开看原文：
 *  - 选项判定 →「选项命中 B」（字母是真正有用的信息，不能被括号裁掉）；
 *  - 语义复核 →「词面未全命中，语义复核」；
 *  - 其余取第一个逗号前的分句，超过 28 字截断。
 */
function calibBasisFull(c: CalibrationDetailItem): string {
  if (calibKind(c) === 'difficulty') return (c.reasons || []).join(' · ') || c.detail || ''
  const raw = String(c.rationale || '').trim()
  return raw
}
function calibBasis(c: CalibrationDetailItem): string {
  if (calibKind(c) === 'difficulty') {
    const reasons = c.reasons || []
    if (!reasons.length) return ''
    // 真实记录常带 4–6 条理由，全塞进一格会挤掉别的列；表里只给前两条，其余进展开态
    return reasons.length > 2 ? `${reasons.slice(0, 2).join('、')} 等 ${reasons.length} 项` : reasons.join('、')
  }
  const raw = calibBasisFull(c)
  if (!raw) return ''
  const option = /选项集合与答案键一致\s*[（(]\s*([A-Za-z])/.exec(raw)
  if (option) return `选项命中 ${option[1].toUpperCase()}`
  const mismatch = /选项集合不一致\s*[（(]\s*正确\s*([A-Za-z]+)[，,]\s*作答\s*([A-Za-z]+)/.exec(raw)
  if (mismatch) return `作答 ${mismatch[2].toUpperCase()}，正确 ${mismatch[1].toUpperCase()}`
  if (/语义复核/.test(raw)) return '词面未全命中，语义复核'
  if (/作答包含全部要点|作答覆盖全部要点/.test(raw)) return '作答覆盖要点'
  const firstClause = raw.split(/[，。；;（(]/)[0].trim()
  return firstClause.length > 28 ? `${firstClause.slice(0, 28)}…` : firstClause
}
/** 证据时间线卡的分段视图：默认事件时间线，切换查看校准记录（2026-11-09 压缩） */
const timelineView = ref<'events' | 'calibration'>('events')
const memoryTraces = ref<MemoryTraceRow[]>([])
/** 学习压力记录曲线：learning_metrics 历史（LSS/KTL/LF/LSB），来自 evidence 接口 loadCurve */
const loadCurveRaw = ref<LoadCurvePoint[]>([])
/** 最新一条学习压力日记录：读数行与曲线共用它，避免快照与日记录各四舍五入出两个数。
 *  曲线按日期升序返回，但这里不依赖顺序，取 date 最大的一条。 */
const latestLoadPoint = computed<LoadCurvePoint | null>(() => {
  let latest: LoadCurvePoint | null = null
  for (const p of loadCurveRaw.value) {
    if (!latest || String(p.date) > String(latest.date)) latest = p
  }
  return latest
})
/** 预测校准（实证命中率 + 最近预测），异步加载失败为 null */
const predictionCalib = ref<PredictionCalibration | null>(null)
/** 预测校准的加载序号：loadDetail 与手动重试共用，迟响应不写穿新数据 */
const predictionCalibSeq = ref(0)
async function reloadPredictionCalib() {
  const a = ldRecentArgs.value
  if (!a) return
  const seq = ++predictionCalibSeq.value
  const calib = await liveGetLearnerPredictions(a.id, a.includeTest)
  if (seq !== predictionCalibSeq.value) return
  predictionCalib.value = calib
}
/** 建议归因可靠性（2026-10-21）：insight-calibration 的命中率，n<5 时 hitRate=null */
const insightReliability = ref<{ n: number; hits: number; misses: number; hitRate: number | null } | null>(null)
const recomputing = ref(false)

/**
 * 页签（原型 renderLearnerDetail 2159-2163：subtabs 由 4 项扩到 8 项）。
 * 名称对齐原型：总览→概览、知识图谱→图谱；新增 学习路径/教学会话/记忆与复习/操作记录。
 * 其后两轮裁并：学习路径（审核 #22）与学习事件（2026-10-11）撤除；
 * 2026-10-12 用户拍板「页面滚动太长，拆成两个 tab」：记忆与复习拆出「记忆调度」
 * （温故计划/归并审计/回滚——调度与治理动作台），本页签留 FSRS 普查表（读数）。
 * 新增 id 只在本页扩展——共享的 learner-profile.ts `LearnerTab` 仍是 4 项联合（未改动），
 * 本地 normalizeLdTab 先识别本地项，再回落共享 normalizeLearnerTab 处理旧 6-tab 深链重定向。
 */
const LD_TAB_IDS = ['overview', 'profile', 'evidence', 'graph', 'sessions', 'memory'] as const
type LdTab = (typeof LD_TAB_IDS)[number] | LearnerTab
/** 撤页签后的旧深链兼容落点（判例=审核 #22 的 ?tab=paths）：
 *  paths→overview（路径读数归「当前进度」卡）；audit→evidence（学习事件流水与证据时间线
 *  同源同量——liveEvidence 单源富渲染，贫化副本零独有信息，2026-10-11 用户拍板撤除）；
 *  2026-11-09 页签裁并：「账号与许可」并入「概览」→ account→overview；
 *  「记忆调度」并入「记忆与调度」→ memory-ops→memory。 */
const LD_TAB_ALIAS: Record<string, (typeof LD_TAB_IDS)[number]> = {
  paths: 'overview',
  audit: 'evidence',
  account: 'overview',
  'memory-ops': 'memory'
}
function isLdTab(v: unknown): v is (typeof LD_TAB_IDS)[number] {
  return typeof v === 'string' && (LD_TAB_IDS as readonly string[]).includes(v)
}
function normalizeLdTab(v: unknown): LdTab {
  const s = String(v || '').toLowerCase()
  if (LD_TAB_ALIAS[s]) return LD_TAB_ALIAS[s]
  return isLdTab(s) ? s : normalizeLearnerTab(s)
}

/* 缺省落点「概览」：无落点提示的入口（画像「查真实学习者」、会话列表下钻、裸深链）用它。
   列表条目自带落点页签（?tab=，常量单点在 store 的 LEARNER_DETAIL_LANDING）：学习状态列表
   落「证据」、记忆与复习列表落「记忆与复习」——2026-10-18 用户走查改「一律概览」为按列表主题
   落点（旧约定 2026-10-11「两轴入口一致」）。无学习数据的账号轴入口由 loadDetail 兜底切
   「账号与许可」（见该处注释）。 */
const tab = ref<LdTab>('overview')

const tabs = [
  { id: 'overview' as const, label: '概览' },
  { id: 'profile' as const, label: '画像' },
  { id: 'evidence' as const, label: '证据' },
  { id: 'graph' as const, label: '图谱' },
  { id: 'sessions' as const, label: '教学会话' },
  // 2026-11-09 页签裁并：「记忆调度」并入本页签，温故计划/归并审计/回滚等调度治理动作
  // 随 MemoryReview 一并进入「记忆与调度」，与 FSRS 普查表合并为单一页签；账号轴（?view=user）
  // 的账户与许可信息并入「概览」右栏，本页签不再单列「账号与许可」。
  { id: 'memory' as const, label: '记忆与调度' }
]

/* ── 知识图谱（概念图画布）：进入 tab 才加载，避免给总览页拖一个额外请求 ── */
const graphNodes = ref<MkGraphNode[]>([])
const graphEdges = ref<MkGraphEdge[]>([])
const graphMeta = ref<{ nodeCount: number; edgeCount: number; totalConcepts: number; truncated: boolean; paths: Array<{ id: string; title: string | null }> } | null>(null)
const graphLoading = ref(false)
const graphError = ref('')
/** 当前学习路径 ID（currentPath.learningPathId / 列表兜底 base.pathId）：路径详情下钻用。
 *  注意它**随作用域走**（选哪条就是哪条）——「查看路径结构」要打开当前在读的那条。 */
const currentPathId = ref<string | null>(null)
/** 该学习者**自己的**当前路径（status=active 且 updatedAt 最新），不随上方的筛选变。
 *  用途：路径下拉的「· 最近活跃」标记、作用域读数里「所选是不是当前路径」的判据。
 *  与 currentPathId 分开是必须的——后者在按路径取值时会被快照回写成所选路径，
 *  拿它判断「当前」会让刚选中的陌生路径自称「当前路径」（实测踩到）。 */
const learnerCurrentPathId = ref<string>('')
/**
 * 学习路径 pane 的卡数据（原型 2165-2171）：直接来自快照 currentPath 与列表兜底，
 * 不复用「当前进度」卡 DOM——它已是该学习者能拿到的全部路径信息（快照只存当前路径）。
 */
const pathInfo = ref<{ id: string | null; title: string; stage: string; task: string; done: number; total: number; pct: number } | null>(null)

/* ---------- 路径作用域（页级开关：单路径 / 全部路径）----------
   一个学习者可并存多条路径，而详情页原先焊死在「当前路径」上——读者既看不见还有别的路径、
   也切不过去（只有图谱一处自带路径轨）。现升为页级开关，驱动「当前进度 / 概念掌握 / 证据 /
   图谱 / 教学会话」；「记忆与复习」「行为基线」不随它走：
   · 记忆块结构性不可分区——memory_traces 以 (userId, conceptKey) 唯一，一个概念只有一条痕迹
     （pathId 记的是最后写入的那条），按路径切会静默吞掉在另一条路径学过的概念；
   · 行为基线本就按用户聚合（证据先验），不含路径概念。
   词汇与长释单点在 opsShared.ts 的 panelScopeNote()。 */
const scopePathId = ref<string>('')   // '' = 未定或「全部路径」（后端按 pathId:null 聚合）；选中即按该路径收窄
/** 2026-11-30：显式「全部路径」档。'' 本身仍是「还没落定/跨路径」，不能拿来当用户选择——
 *  loadDetail 会把空作用域回填成当前路径。这个布尔值才表示读者主动选了全部路径。 */
const scopeAllPaths = ref(false)
/** 下拉里的全部路径哨兵值（真实路径 id 都是 lp_*，不会撞） */
const ALL_PATHS_SCOPE = '__all_paths__'
/** 「换学习者时复位作用域」的抑制旗标：那种赋值不是读者在切作用域，不该触发一次重读 */
let applyingScopeDefault = false
/** 学习者名下的路径清单（选择器 + 概览「学习路径」卡片组共用）。
 *  2026-11-11 概览多路径卡：接口已返回里程碑/任务计数与最近活动，直接映射进选项，
 *  卡片组不再为每张卡补发详情请求。 */
interface LdPathOption {
  id: string
  title: string
  status: string
  updatedAt: string
  totalMilestones: number
  completedMilestones: number
  totalTasks: number
  completedTasks: number
  lastActivityAt: string
}
const pathOptions = ref<LdPathOption[]>([])
const pathOptionsLoading = ref(false)
/** 路径清单取数失败：不复用「暂无」占位（2026-11-22 审计 P2——失败渲染成「该学习者
 *  暂无学习路径」会把接口故障读成没配置），选择器旁给错误提示 + 重试 */
const pathOptionsError = ref(false)
/** 学习者名下的路径清单（选择器选项）。
 *  includeTest 恒开：这里已按 userId 收窄，「真实/测试」闸门只会把虚拟学习者的路径整批滤空。 */
/** 路径清单失败重试：重发当前实体的清单请求 */
function retryPathOptions() {
  const id = subPage.value?.id || ''
  if (id) void loadPathOptions(String(id))
}
async function loadPathOptions(userId: string) {
  pathOptionsLoading.value = true
  pathOptionsError.value = false
  try {
    const res = await adminLearningContentApi.listPaths({ userId, limit: 100, includeTest: true })
    const rows = res?.data?.data?.paths || []
    pathOptions.value = rows.map((p) => ({
      id: String(p.id),
      title: String(p.title || p.id),
      status: String(p.status || ''),
      updatedAt: String(p.updatedAt || ''),
      totalMilestones: Number(p.totalMilestones || 0),
      completedMilestones: Number(p.completedMilestones || 0),
      totalTasks: Number(p.totalTasks || 0),
      completedTasks: Number(p.completedTasks || 0),
      lastActivityAt: String(p.lastActivityAt || '')
    }))
  } catch {
    pathOptions.value = []
    pathOptionsError.value = true
  } finally {
    pathOptionsLoading.value = false
  }
}
/** 支持「全部路径」档的页签：这三个页签的取数端点本就接受 pathId=null 的跨路径口径。
 *  概览/画像仍按单条路径读（概览切回来会复位到学习者当前路径）。
 *  2026-12-05（记忆与调度走查 P0-4）：memory 加入——它的行集本来就按 conceptLedger 的
 *  sourcePaths 收窄（见 memoryPaneRows），成员表却把这个控件藏起来，于是页面在用户
 *  无法察觉、也无法修改的情况下把 20 条痕迹压成 2 条，还只写一行静态「全部路径」。
 *  端点侧该页签读的是学习者级快照 + 概念台账，切「全部路径」不重拉数据，只是解除过滤。 */
const SCOPE_ALL_TABS: LdTab[] = ['evidence', 'graph', 'sessions', 'memory']
const scopeAllApplies = computed(() => SCOPE_ALL_TABS.includes(tab.value))
/** 作用域下拉的选项：全部路径 + 路径标题/状态；「当前」改叫「最近活跃」，
 *  与路径卡的浅灰标签同词，避免和页级「正在查看」抢语义。
 *  2026-12-05 六页签去重：这一档改称「全部路径汇总」——证据页底部原先那组带
 *  「全路径汇总」角标的卡撤了，跨路径口径现在只剩这一个入口，措辞要能承担同一语义
 *  （不再只是个空泛的「全部路径」）。 */
const scopeSelectOptions = computed(() => [
  ...(scopeAllApplies.value ? [{ value: ALL_PATHS_SCOPE, label: '全部路径汇总' }] : []),
  ...pathOptions.value.map((p) => ({
    value: p.id,
    label: `${p.title}（${pathStatusText(p.status)}）${p.id === learnerCurrentPathId.value ? ' · 最近活跃' : ''}`
  }))
])
const scopeSelectValue = computed(() => (scopeAllPaths.value ? ALL_PATHS_SCOPE : scopePathId.value))
function onScopeSelect(v: string) {
  if (v === ALL_PATHS_SCOPE) {
    if (scopeAllPaths.value) return
    scopeAllPaths.value = true
    /* 从具体路径切到全部：scopePathId 变空会触发下面的 watch 重读；
       若它本来就是空（还没落定），手动补一次，避免点了没反应。 */
    if (scopePathId.value) scopePathId.value = ''
    else void reloadScope()
  } else {
    scopeAllPaths.value = false
    if (v === scopePathId.value) return
    scopePathId.value = v
  }
}
/** 作用域重读（watch(scopePathId) 与「全部路径首次落定」共用；不闪整页骨架） */
async function reloadScope() {
  const id = subPage.value?.id
  if (!id) return
  graphNodes.value = []
  graphEdges.value = []
  graphMeta.value = null
  graphError.value = ''
  await loadDetail(id, { soft: true })
  if (tab.value === 'graph') void loadConceptGraph(String(id), scopePathId.value || null)
}

/** 概览「学习路径」卡片组（2026-11-11 P1）：一张卡一条路径，读数全部取自 listPaths，
 *  不为卡片补发详情请求。pct 优先按子任务口径（与「当前进度」主卡同源），缺任务数时回退里程碑。 */
interface LdPathCard extends LdPathOption {
  pct: number
  isCurrent: boolean
  isSelected: boolean
  statusLabel: string
  statusTone: string
  activityText: string
  activityTitle: string
  milestoneText: string
  taskText: string
}
const pathCardRows = computed<LdPathCard[]>(() =>
  pathOptions.value.map((p) => {
    const pct = p.totalTasks > 0
      ? Math.round((p.completedTasks / p.totalTasks) * 100)
      : p.totalMilestones > 0
        ? Math.round((p.completedMilestones / p.totalMilestones) * 100)
        : 0
    const activityRaw = p.lastActivityAt || p.updatedAt
    const statusLabel = p.status
      ? pathStatusText(p.status)
      : pct >= 100 ? '已完成' : pct > 0 ? '进行中' : '未开始'
    return {
      ...p,
      pct,
      isCurrent: p.id === learnerCurrentPathId.value
        || (!learnerCurrentPathId.value && p.id === currentPathId.value),
      isSelected: p.id === scopePathId.value,
      statusLabel,
      statusTone: p.status
        ? pathStatusBadge(p.status).replace('mk-badge--', '')
        : pct >= 100 ? 'ok' : pct > 0 ? 'info' : 'muted',
      activityText: activityRaw ? timeAgo(activityRaw) : '—',
      activityTitle: activityRaw ? absTime(activityRaw) : '',
      milestoneText: p.totalMilestones > 0 ? `${p.completedMilestones}/${p.totalMilestones}` : '—',
      taskText: p.totalTasks > 0 ? `${p.completedTasks}/${p.totalTasks}` : '—'
    }
  })
)
/** 卡片组默认一行：桌面 4 列时正好 4 张；路径更多时其余按需展开（2026-12-02 26 条压测）。
    页签行的「路径范围」下拉始终是完整清单，限行不影响切换任何一条路径。 */
const PATH_CARD_ROW_LIMIT = 4
const pathCardsExpanded = ref(false)
const visiblePathCards = computed(() =>
  pathCardsExpanded.value ? pathCardRows.value : pathCardRows.value.slice(0, PATH_CARD_ROW_LIMIT)
)
/** 点卡片即切页级路径范围：走既有 watch(scopePathId) 重读，不另造数据流 */
function selectScopePath(id: string) {
  if (!id) return
  scopeAllPaths.value = false
  if (id !== scopePathId.value) scopePathId.value = id
}
/** 作用域读数：'' = 请求发 `pathId: null`，概念图返回的是**跨全部路径并集**
 *  （concept-graph.service 的 SCOPE_USER 投影；本文件 loadConceptGraph 注释也这么写）。
 *  此前这里把 '' 标成「当前路径」，与实际取数口径相反——没有「当前路径」的账号
 *  （虚拟学习者等）卡头写着当前路径、图里却是全部路径的并。 */
const scopeNote = computed(() => {
  const title = pathOptions.value.find((p) => p.id === scopePathId.value)?.title || ''
  if (!scopePathId.value) return panelScopeNote('all-paths')
  return scopePathId.value === learnerCurrentPathId.value
    ? panelScopeNote('current-path', { pathTitle: title || pathInfo.value?.title || '' })
    : panelScopeNote('path', { pathTitle: title })
})
const allPathsScope = computed(() => panelScopeNote('all-paths'))
/** 学习者画像 kv 卡：用户详情补充的层级/路径数/注册时间（后端 findUserDetailForAdmin） */
const userRecord = ref<{ currentLevel: string; xp: number; pathCount: number; createdAt: string } | null>(null)
/** 概览右栏「账号信息」卡（2026-11-09 页签裁并：原「账号与许可」页签的账户基础字段并入此处）：
 *  复用账户信息卡同一数据源（用户域 liveUsers）+ 详情接口已回填的邮箱/注册时间
 *  （liveDetail / userRecord），不新增任何接口调用。 */
const accountBase = computed(() => liveUsers.value.find((u) => u.id === subPage.value?.id))
const accountFields = computed<Array<{ label: string; value: string; title?: string; copy?: string }>>(() => {
  const b = accountBase.value
  const id = subPage.value?.id || ''
  const joinedRaw = String(userRecord.value?.createdAt || b?.createdAt || '')
  const joined = joinedRaw ? timeAgo(joinedRaw) : ''
  const joinedAbs = joinedRaw ? absTime(joinedRaw) : ''
  const lastLoginAbs = b?.lastLoginAt ? absTime(String(b.lastLoginAt)) : ''
  /* 「最近活跃」取代「最后登录」（2026-12-05 走查）：免密续期不重走登录接口，
     最后登录会比同屏的「最近课堂 / 路径创建」旧好几天，读起来自相矛盾。
     活跃时间取三处里最近的一次：登录、最近一节课堂、最近路径活动。 */
  const activeCandidates = [
    b?.lastLoginAt ? { at: String(b.lastLoginAt), src: '登录' } : null,
    ...ldSessionRows.value.map((r) => (r.startTs ? { at: new Date(r.startTs).toISOString(), src: '课堂' } : null)),
    ...pathOptions.value
      .filter((p) => p.lastActivityAt)
      .map((p) => ({ at: p.lastActivityAt, src: '路径活动' })),
  ].filter((x): x is { at: string; src: string } => !!x && Number.isFinite(new Date(x.at).getTime()))
  const lastActive = activeCandidates.sort((x, y) => new Date(y.at).getTime() - new Date(x.at).getTime())[0]
  const acctType = b?.isVirtualLearner ? '虚拟学习者' : b?.isTestAccount ? '测试账号' : '正式账号'
  const email = liveDetail.value?.email || b?.email || ''
  return [
    { label: '邮箱', value: email || '—', copy: email || undefined },
    { label: '角色', value: b?.isAdmin ? '管理员' : '用户' },
    { label: '账号类型', value: acctType },
    { label: '加入时间', value: joined || '—', title: joinedAbs || undefined },
    {
      label: '最近活跃',
      value: lastActive ? timeAgo(lastActive.at) : '—',
      title: lastActive
        ? `${absTime(lastActive.at)}（最近${lastActive.src}）${lastLoginAbs ? `\n最后登录：${lastLoginAbs}` : ''}`
        : (lastLoginAbs ? `最后登录：${lastLoginAbs}` : undefined)
    },
    { label: '用户 ID', value: shortId(id), title: id || undefined, copy: id || undefined }
  ]
})
/* 复制身份信息（2026-11-11 第二轮）：两项各一枚按钮，不逐行铺；反馈只在按钮文案上停留 1.8s。 */
const copyFeedback = ref<{ key: string; ok: boolean } | null>(null)
let copyTimer: ReturnType<typeof setTimeout> | undefined
async function copyAccountField(key: string, text?: string) {
  if (!text) return
  const ok = await copyText(text)
  copyFeedback.value = { key, ok }
  if (copyTimer) clearTimeout(copyTimer)
  copyTimer = setTimeout(() => { copyFeedback.value = null }, 1800)
}
function copyBtnText(key: string): string {
  const f = copyFeedback.value
  if (!f || f.key !== key) return '复制'
  return f.ok ? '已复制' : '复制失败'
}
/** 跟随 admin 主题（暗色用同族配色，见 MkGraph 的 colorOf）。
 *  审核 #17（2026-10-06）：原直接读 document.documentElement.dataset.theme，
 *  无响应依赖 → 运行时切主题时图谱 Edge/画布配色停在亮色。复用响应式 isDark
 *  （useIsDark 的 MutationObserver 跟随 data-theme），与同文件图表同源。 */
const graphTheme = computed<'light' | 'dark'>(() => (isDark.value ? 'dark' : 'light'))
/** 图谱加载序号：深链落图谱页签时，作用域回填会触发按当前路径重拉——首次按缺省（跨全部路径）
    发出的那次若晚到，会把正确结果覆盖回去。last-wins 守卫（2026-11-04）。 */
let graphLoadSeq = 0
async function loadConceptGraph(userId: string, pathId: string | null = scopePathId.value || null) {
  if (!userId) return
  const seq = ++graphLoadSeq
  graphLoading.value = true
  graphError.value = ''
  try {
    const res = await adminMemoryReviewApi.conceptGraph(userId, pathId ? { pathId } : undefined)
    if (seq !== graphLoadSeq) return
    const data = res?.data?.data ?? res?.data ?? {}
    graphNodes.value = Array.isArray(data.nodes) ? data.nodes : []
    graphEdges.value = Array.isArray(data.edges) ? data.edges : []
    graphMeta.value = data.meta ?? null
  } catch (error) {
    if (seq !== graphLoadSeq) return
    graphError.value = `概念图加载失败：${errMsg(error)}`
    graphNodes.value = []
    graphEdges.value = []
    graphMeta.value = null
  } finally {
    if (seq === graphLoadSeq) graphLoading.value = false
  }
}
/** 路径轨已上移到页级（ld-scope）：同一个作用域同时管图与「概念掌握/证据/教学会话」，
 *  故图内不再自带路径轨（避免一屏两个同义控件）——作用域变化由 watch(scopePathId) 统一重拉。
 *  2026-11-09：只有这几页签的内容真按路径取；「画像」「记忆与调度」是学习者级快照，
 *  不渲染该控件（见模板注释）。
 *  2026-12-05 修正（记忆与调度走查 P0-4）：memory 页签**确实**按路径取数
 *  （memoryPaneRows 用概念台账 sourcePaths 收窄），把控件藏起来等于替用户做了
 *  一个看不见也无法撤销的筛选决定。它归入受控页签。 */
const SCOPE_TABS: LdTab[] = ['overview', 'evidence', 'graph', 'sessions', 'memory']
const scopeAppliesToTab = computed(() => SCOPE_TABS.includes(tab.value))
// 进入图 tab 时按需加载（同一学习者只加载一次；切走不清空，回来即见）
watch([tab, () => subPage.value?.id], ([t, id]) => {
  if (t === 'graph' && id && !graphNodes.value.length && !graphLoading.value) void loadConceptGraph(String(id))
})

/* P0-2 tab 路由化：?tab= 深链/刷新保持（与 subPage 的 view/id 同级，不侵入 AdminConsole 机制） */
const tabRoute = useRoute()
const tabRouter = useRouter()
// URL → tab（深链/刷新/前进后退）
watch(
  () => tabRoute.query.tab,
  (t) => {
    if (typeof t === 'string' && t && t !== tab.value) tab.value = normalizeLdTab(t)
  },
  { immediate: true }
)
// tab → URL：用户点页签走 push（浏览器后退可回上一个页签）；程序化变更（深链落位/兜底回落）
// 仍走 replace，避免加载阶段凭空多出历史条目。
let tabPushOnNextChange = false
watch(tab, (t) => {
  /* 2026-11-30：「全部路径」只对证据/图谱/教学会话生效。回到概览时复位到学习者
     最近活跃路径——概览左栏是单条路径的「分」视图，不接受跨路径并集。 */
  if (t === 'overview' && scopeAllPaths.value) {
    scopeAllPaths.value = false
    scopePathId.value = learnerCurrentPathId.value || currentPathId.value || ''
  }
  const usePush = tabPushOnNextChange
  tabPushOnNextChange = false
  const cur = tabRoute.query.tab
  const target = t === 'overview' ? undefined : t
  if (cur === target) return
  /* 2026-11-09 走查实测：从列表带 ?tab=evidence 进来、点「概览」后地址栏仍留着 tab=evidence。
     原因是删参数用了展开空对象：`{ ...query, ...(target ? { tab: target } : {}) }`——
     target 为空时那一段什么都不贡献，旧 tab 原地留在 query 里，界面在概览、URL 却在证据。
     回默认页签必须显式 delete。 */
  const nextQuery = { ...tabRoute.query }
  if (target) nextQuery.tab = target
  else delete nextQuery.tab
  const nav = usePush ? tabRouter.push : tabRouter.replace
  void nav({ query: nextQuery })
})

/** 深链兼容：旧 6-tab 名（cognitive/dynamic/memory/teaching）重定向到新 tab（本地页签优先，撤除项走别名回落） */
function switchTab(id: string) {
  const next = normalizeLdTab(id)
  if (next === tab.value) return
  tabPushOnNextChange = true
  tab.value = next
}

/** 详情加载：成功全量数据；失败但有列表兜底 → 显示兜底；失败且无兜底 → 明确错误态 */
const detailError = ref(false)
/** soft 重读（同一学习者切路径作用域）失败：保留旧画像，但页面必须常驻标旧 */
const softReloadFailed = ref(false)
function retrySoftReload() {
  const a = ldRecentArgs.value
  if (a) void loadDetail(a.id, { soft: true })
}
/** 请求超时保护：详情接口挂起时不再无限「加载中…」，超时后走兜底/错误态 */
function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('详情请求超时')), ms)
    p.then(
      (v) => { clearTimeout(timer); resolve(v) },
      (e) => { clearTimeout(timer); reject(e) }
    )
  })
}

/** 详情加载序号：id 快速切换时旧请求后到会覆盖新数据——last-wins 守卫（忙时新加载不被丢弃，直接重跑） */
let detailLoadSeq = 0
/** 上次成功发起加载的学习者 id：区分「换人」与「同人重算」 */
let lastLoadedId: string | null = null

/** 换学习者时清空派生 state：graphNodes/predictionCalib/memoryTraces/loadCurveRaw 等是
    异步独立加载的模块级 ref，不重置会把上一个人的图谱/校准/压力曲线渲染到新详情页上 */
function resetDerivedState(id: string) {
  liveDetail.value = null
  rawDetail.value = null
  liveEvidence.value = []
  calibrationDetails.value = []
  expandedCalibKeys.value = new Set()
  calibTypeFilter.value = 'all'
  /* 换人时证据时间线回到默认「事件时间线」：此前该 ref 不重置，从有校准记录的账号切到
     只验证过事件（校准 0 条）的账号，会停在空 Tab 显示「暂无校准记录」，与「事件时间线 2」打架。 */
  timelineView.value = 'events'
  pathCardsExpanded.value = false
  memoryTraces.value = []
  loadCurveRaw.value = []
  predictionCalib.value = null
  insightReliability.value = null
  ldSessionRows.value = []
  ldGoalRows.value = []
  /* 换人时在途请求的 finally 会被 stale 守卫跳过，若这里不复位会永久停在「加载中」 */
  ldSessLoading.value = false
  ldSessError.value = false
  ldGoalLoading.value = false
  ldGoalError.value = false
  currentPathId.value = null
  pathInfo.value = null
  userRecord.value = null
  // 图谱仅在进入 graph tab 时按需加载（无 watch 兜底重拉）：
  // 只在真正换人时清空；同人重算/刷新若也清空会留下一张再不加载的空图
  if (id !== lastLoadedId) {
    graphNodes.value = []
    graphEdges.value = []
    graphMeta.value = null
  }
}

// ===== 最近会话（概览左栏 + 教学会话 pane；teaching-sessions 支持 userId 过滤，行点击下钻只读座舱） =====
interface LdSessionRow {
  id: string
  topic: string
  subText: string
  status: string
  /** 课堂类型：tutor=正课 / review=复习课 / extension=延伸课（后两者不结算任务） */
  mode: string
  startAgo: string
  /** 开始时刻（ms）：与证据事件合并成学习动态时间线时排序用（2026-11-09） */
  startTs: number
  /** 时间列 title：本地化绝对时刻（后端 ISO 是 UTC，直读会差时区） */
  startAbs: string
  /** 会话身份副行（后端 subject = 学习路径名）／阶段标签（progress 里程碑，同格并副行） */
  skill: string
  stage: string
  /** 阶段切换器用数值序号（stage 展示串之外的原始 milestoneIndex；缺省 null 不入档） */
  msIndex: number | null
  /** 互动列副行：回合（口径=用户消息条数，后端无独立回合计数） */
  turns: string
  /** 互动列主值：时长（后端 duration 单位是分钟 → N 分钟） */
  duration: string
  /** 时长原值（互动列档位：<60s 秒退弱化 / ≥1500s 长时琥珀，与平台页同阈值） */
  durationMin: number
  /** 消息条数（互动列副行 + 低参与判定同源） */
  msgCount: number
  /** 教学产出知识点数（后端 knowledgePointCount，现成字段原先未消费） */
  kpCount: number
  /** 任务级进度（进度列 minibar；与平台页同源 statusText.sessionProgress*） */
  progress: SessionProgress | null
  /** 收尾总结档（同平台页 wrapupTier 语义：complete / missing / pending） */
  wrapupTier: 'complete' | 'missing' | 'pending'
  wrapupDegraded: boolean
  /** 重规划建议（后端 ReplanAdvisory 降维，平台页同款；无有效建议为 null） */
  advisory: OpsAdvisoryLike | null
  /** 低参与标注（completed 且用户消息 <2：与平台页拍板 #1、零证据门同阈值） */
  lowPart: boolean
}
const ldSessionRows = ref<LdSessionRow[]>([])
/** 概览左栏「最近会话」卡只取前 5 条；教学会话 pane 用全量（同源） */
/* 概览「最近会话」预览默认排除已废弃（2026-10-11 走查：仿真跑批的废弃会话把真实记录顶出
   预览，5 条里 4 条同名废弃）；教学会话页签仍看全量窗口。meta 如实标注隐藏了多少条。 */
const activeSessionRows = computed(() => ldSessionRows.value.filter((r) => r.status !== 'discarded'))
const recentSessionRows = computed(() => activeSessionRows.value.slice(0, 5))
const discardedHiddenCount = computed(() => ldSessionRows.value.length - activeSessionRows.value.length)
const sessionPreviewMeta = computed(() => {
  const shown = recentSessionRows.value.length
  if (discardedHiddenCount.value) return `最近 ${shown} 节有效 · 已隐藏废弃 ${discardedHiddenCount.value}`
  /* 「窗口 N」不是总数：预览只有最近 20 节的加载窗（LD_SESSION_WINDOW），写成「共」
     会被读成该账号课堂总量（2026-11-22 审计 P3） */
  return ldSessionRows.value.length > shown ? `最近 ${shown} 节 · 窗口 ${ldSessionRows.value.length}` : `最近 ${shown} 节`
})
/** statstrip「最近会话」格已随定位条撤除（2026-10-11）；有效/总数口径仍由预览 meta 承载 */
/** 教学会话窗口上限（loadLdSessions 请求 limit 与此同源）：达上限时 meta 可见文案改
    「最近 20 条（窗口上限）」，不再让截断值被读成总量（审核 #24，2026-10-06） */
const LD_SESSION_WINDOW = 20

/* ---------- 会话视角（2026-10-11 深设计）----------
   窗口里过半是「已废弃」会话（实测 20 条中 14 条），真教学事件被顶出视线。
   语义核准（后端）：discarded 的唯一写入点是 resetSession（POST /sessions/:id/reset），
   即**学习者点「重新开始」后作废的旧会话**；users.ts 注释明确其时长按真实有效时长保留、
   仍属学习记录（不是可丢的脏数据）。口径与概览「最近会话」预览一致（废弃 = discarded）；
   超时/失败仍算有效（有教学过程与产出，是要看的信号）。 */
const ldSessView = ref<'active' | 'discarded' | 'all'>('active')
/* 有效行复用概览「最近会话」的同一过滤（activeSessionRows，本文件下方定义） */
const ldSessDiscardedRows = computed(() => ldSessionRows.value.filter((r) => r.status === 'discarded'))
const ldSessViews = computed(() => [
  { key: 'active' as const, label: '有效', count: activeSessionRows.value.length, title: '有教学内容的课堂，含超时与失败的信号记录，不含重置作废的旧课堂' },
  { key: 'discarded' as const, label: '已废弃', count: ldSessDiscardedRows.value.length, title: '学习者点「重新开始」后作废的旧课堂，时长按真实有效时长保留，仍属学习记录' },
  { key: 'all' as const, label: '窗口全部', count: ldSessionRows.value.length, title: `最近 ${LD_SESSION_WINDOW} 节窗口内的全部课堂（含已废弃）` }
])
const ldSessViewRows = computed(() =>
  ldSessView.value === 'active'
    ? activeSessionRows.value
    : ldSessView.value === 'discarded'
      ? ldSessDiscardedRows.value
      : ldSessionRows.value
)
/* 卡头读数已撤（见模板 2026-10-23 注）：计数由工具栏 pills 单点承载；title 仍是窗口口径，
   跨路径时补里程碑串档告警，单条路径下档位天然同源不再告警。 */
const ldSessionMetaTitle = computed(() => {
  const base = `该学习者最近 ${LD_SESSION_WINDOW} 节课堂（窗口上限）`
  return scopePathId.value
    ? base
    : `${base}\n注意：「里程碑 N」档位按各会话自己的里程碑序号归并，跨路径时不同路径的同序号里程碑会合到同一档。`
})

/* ---------- 阶段切换器（用户诉求「切换学习者不同阶段」）----------
   档位从会话行的 milestoneIndex 派生（后端 deriveTeachingSessionProgress 已归因，零新契约）；
   只在当前视角内有 >1 阶段时渲染（单档即全部，无筛选价值）。计数随视角走，避免跨视角误读。 */
const ldStageFilter = ref<string>('all')
const ldStageChips = computed(() => {
  const counts = new Map<number, number>()
  for (const r of ldSessViewRows.value) if (r.msIndex != null) counts.set(r.msIndex, (counts.get(r.msIndex) || 0) + 1)
  return [...counts.keys()].sort((a, b) => a - b).map((i) => ({ key: String(i), label: `里程碑 ${i}`, count: counts.get(i) as number }))
})
const ldSessionRowsFiltered = computed(() => {
  if (ldStageFilter.value === 'all') return ldSessViewRows.value
  const idx = Number(ldStageFilter.value)
  return ldSessViewRows.value.filter((r) => r.msIndex === idx)
})
/* 空态分流：窗口空 / 当前视角空（提示切视角） / 视角内阶段筛选空 */
const ldSessEmptyTitle = computed(() => (ldSessionRows.value.length ? '当前视角无课堂' : '暂无课堂'))
const ldSessEmptyDesc = computed(() => {
  if (!ldSessionRows.value.length) return ''
  if (!ldSessViewRows.value.length) {
    return ldSessView.value === 'active'
      ? `窗口内 ${ldSessDiscardedRows.value.length} 节已重置，切「已废弃」或「窗口全部」查看。`
      : '当前视角内没有课堂，换个视角看看。'
  }
  return '当前阶段档位下没有课堂，切回「全部阶段」。'
})

/* 课后总结列（总结 / 建议）——文案与档位照抄平台「教学会话」页，跨页同读法 */
function ldWrapupText(r: LdSessionRow): string {
  if (r.wrapupTier === 'complete') return '有总结'
  if (r.wrapupTier === 'missing') return r.wrapupDegraded ? '降级总结' : '缺总结'
  return '未生成'
}
/* 课后总结列降噪（2026-12-05 教学会话走查）：完整总结不再挂绿标。
   一屏 15 行里 12 行都是「有总结」，连排绿块把「总结正常存在」画成了成就，
   真正要人看的「缺总结 / 降级总结」反倒埋进同一片饱和色。改法与平台「教学会话」页
   同一分级：完整档退成纯文本，只有异常档保留徽章。 */
function ldWrapupDone(r: LdSessionRow): boolean {
  return r.wrapupTier === 'complete'
}
function ldWrapupBadgeCls(r: LdSessionRow): string {
  return r.wrapupTier === 'missing' ? 'mk-badge--warn' : 'mk-badge--muted'
}
function ldWrapupTitle(r: LdSessionRow): string {
  if (r.wrapupTier === 'complete') return '收尾总结完整生成'
  if (r.wrapupTier === 'pending') return '课堂未到终态，总结尚未生成'
  return r.wrapupDegraded ? '总结不完整' : '终态课堂缺少收尾总结'
}
/* 互动列 title：长时是信号注记而非故障（与平台页同一 25 分钟阈值）。
   后端 duration 的单位是**分钟**（computeEffectiveDurationMinutes），不是秒——
   原先按秒解释，3 分钟的课在列表里显示成「3 秒」（2026-10-20 跑数时发现）。 */
const LD_IDLE_LONG_MINUTES = 25
function ldInteractTitle(r: LdSessionRow): string {
  const base = `${r.turns} 回合 · 知识 ${r.kpCount} 点`
  if (r.durationMin >= LD_IDLE_LONG_MINUTES) return `${base} · 时长 ≥ 25 分钟按长时标注（信号，非故障）`
  return base
}
function ldProgTitle(r: LdSessionRow): string {
  if (!r.progress) return '无任务级进度数据'
  const pos = sessionProgressTitle(r.progress, { withMilestone: true })
  return pos ? `路径任务进度：${pos}` : '无任务级进度数据'
}
const ldSessLoading = ref(false)
const ldSessError = ref(false)
/** 最近课堂/目标对话的重试参数：失败后卡头「重试」复用同一次 id + 口径 */
const ldRecentArgs = ref<{ id: string; includeTest: boolean } | null>(null)
function retryLdSessions() {
  const a = ldRecentArgs.value
  if (a) void loadLdSessions(a.id, a.includeTest)
}
function retryLdGoals() {
  const a = ldRecentArgs.value
  if (a) void loadLdGoals(a.id, a.includeTest)
}
/** 状态徽章降噪（有意域差异，收尾批 C10 登记）：仅异常态上色、正常态全灰——列表降噪视图；全彩版见 statusText.sessionStatusBadgeCls 单源 */
const sessBadgeCls = (s: string) =>
  s === 'failed' || s === 'timeout' || s === 'discarded' || s === 'finalization_failed'
    ? 'mk-badge--bad'
    : s === 'superseded'
      ? 'mk-badge--warn'
      : 'mk-badge--muted'

function openSessionCockpit(sessionId: string) {
  const sp = subPage.value
  openSubPage('session-real', sessionId, sp ? { from: { view: sp.view, id: sp.id, label: liveDetail.value?.name } } : undefined)
}

/* 课堂只读预览（2026-11-11 学习者详情评审 P1）：教学会话行点击先在右侧抽屉里看
   对话记录与单课总结，需要完整监控时再从抽屉进入原课堂页（openSessionCockpit 不变）。
   数据按需加载（抽屉组件打开时才请求 /admin/session-console/:id）。 */
const sessionPreviewId = ref('')
function openSessionPreview(sessionId: string) {
  if (sessionId) sessionPreviewId.value = sessionId
}
function closeSessionPreview() {
  sessionPreviewId.value = ''
}
function expandSessionPreview() {
  const id = sessionPreviewId.value
  if (!id) return
  sessionPreviewId.value = ''
  openSessionCockpit(id)
}

/* ===== 最近目标对话（2026-10-19 用户拍板：对象轴与「最近会话」并列） =====
   目标对话接口不支持 pathId，故由行上的 learningPathId 在客户端跟随页级路径作用域；
   includeTest 与同页会话读数同源。 */
interface LdGoalRow {
  id: string
  summary: string
  status: string
  subText: string
  createdAgo: string
  /** 时间列悬停用的绝对时刻（YYYY-MM-DD HH:mm，与全站口径一致） */
  createdAbs: string
  createdTs: number
  learningPathId: string
}
const ldGoalRows = ref<LdGoalRow[]>([])
const ldGoalLoading = ref(false)
const ldGoalError = ref(false)
/** 概览只取前 4 条（与会话预览 5 条同量级） */
const LD_GOAL_PREVIEW = 4
/* 目标对话上的 learningPathId 可能是路径创建时的临时前缀（真实 id 末尾还带 _xxxxx），
   故按「带 _ 边界的同源 id」匹配；严格相等会把本路径的目标全部过滤掉（实测：
   目标存 lp_1792431234902，路径实际是 lp_1792431234902_oyjo73i）。 */
function goalInScope(g: LdGoalRow): boolean {
  const pid = scopePathId.value
  if (!pid) return true
  const gid = g.learningPathId
  if (!gid) return false
  return pid === gid || pid.startsWith(`${gid}_`) || gid.startsWith(`${pid}_`)
}
const activeGoalRows = computed(() => ldGoalRows.value.filter(goalInScope))
const recentGoalRows = computed(() => activeGoalRows.value.slice(0, LD_GOAL_PREVIEW))
const goalPreviewMeta = computed(() => {
  const shown = recentGoalRows.value.length
  const scope = scopePathId.value ? ' · 当前路径' : ''
  return activeGoalRows.value.length > shown
    ? `最近 ${shown} 条 · 共 ${activeGoalRows.value.length}${scope}`
    : `最近 ${shown} 条${scope}`
})
/** goal 摘要（对齐 GoalConversations.summaryOf：description 优先，兜底解析 collectedData） */
function goalSummaryOf(c: Record<string, unknown>): string {
  if (c.description) return String(c.description)
  try {
    const cd = JSON.parse(String(c.collectedData || '{}'))
    return String(cd.goal || cd.learningGoal || cd.objective || cd.target || '—')
  } catch {
    return '—'
  }
}

/** 会话时长（后端 duration 单位：分钟）→ 「N 分钟 / N 小时 M 分」；0/缺省显 — */
function formatDuration(minutes: number): string {
  if (!minutes || minutes <= 0) return '—'
  if (minutes < 60) return `${minutes} 分钟`
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  return m ? `${h} 小时 ${m} 分` : `${h} 小时`
}

/** 教学会话 pane 状态徽章：已上收共享单源 statusText.sessionStatusBadgeCls（收尾批 C10；别名超集逐值等价迁移） */
function sessPaneBadgeCls(s: string): string {
  return sessionStatusBadgeCls(s)
}

/** 当前学习路径 → 会话座舱 Path 阶段页签（2026-10-12 拍板：路径不再有独立详情页；
 *  view=path 是深链适配层，解析出对话后带本页 from 换开座舱，返回键回到这个学习者） */
function openPathDetail() {
  const sp = subPage.value
  /* 记来源：从本详情进路径后，面包屑返回要回到这个学习者（含原页签），
     而不是一级列表——同页开真实会话（openSession）的既有做法。 */
  if (currentPathId.value) {
    openSubPage('path', currentPathId.value, sp ? { from: { view: sp.view, id: sp.id, label: liveDetail.value?.name } } : undefined)
  }
}

async function loadLdSessions(id: string, includeTest: boolean) {
  const seq = detailLoadSeq
  ldSessLoading.value = true
  ldSessError.value = false
  const stale = () => seq !== detailLoadSeq || subPage.value?.id !== id
  try {
    // limit 20：教学会话 pane 需要更完整列表（原概览卡只展示 5 条，由 recentSessionRows 截取）
    // pathId：随页级路径作用域走（空 = 跨全部路径）；teaching_sessions.learningPathId 单列直连
    // includeTest：与详情同源（深链不带 includeTest 时，虚拟账号由账号身份兜底）
    const res = await adminTeachingSessionsApi.list({
      userId: id,
      limit: LD_SESSION_WINDOW,
      includeTest,
      ...(scopePathId.value ? { pathId: scopePathId.value } : {})
    })
    // 竞态守卫与 loadDetail 同款：换人/重载后丢弃旧响应
    if (stale()) return
    const body = res.data?.data ?? res.data ?? {}
    ldSessionRows.value = ((body.items as Record<string, unknown>[]) || []).map((s) => {
      const progress = (s.progress || null) as SessionProgress | null
      /* 产物列两条来源（降维口径照抄平台「教学会话」页 mapRow，保证跨页同读法）：
         wrapup.status/sources → 总结档；advisory.ui/{shouldSuggest,priority} → 有效建议 */
      const wrapup = (s.wrapup || null) as Record<string, unknown> | null
      const summary = (wrapup?.summary || null) as Record<string, unknown> | null
      const rawAdvisory = (s.advisory || null) as Record<string, unknown> | null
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
      const status = String(s.status || '')
      const msgCount = Number(s.messageCount || 0)
      const durationMin = Number(s.duration || 0)
      const terminal = ['completed', 'succeeded', 'failed', 'timeout', 'finalization_failed', 'discarded', 'superseded'].includes(status)
      return {
        id: String(s.id),
        topic: String(s.topic || s.taskId || '未命名课堂'),
        subText: `${String(s.subject || '—')} · ${msgCount} 条消息`,
        status,
        mode: String(s.mode || 'tutor'),
        startAgo: timeAgo(String(s.startTime || '')),
        startTs: s.startTime ? new Date(String(s.startTime)).getTime() || 0 : 0,
        startAbs: s.startTime ? absTime(String(s.startTime)) : '',
        skill: String(s.subject || s.taskType || '—'),
        stage: progress && progress.totalMilestones ? `里程碑 ${progress.milestoneIndex || 0}/${progress.totalMilestones}` : '—',
        msIndex: progress && typeof progress.milestoneIndex === 'number' && progress.milestoneIndex > 0 ? progress.milestoneIndex : null,
        turns: String(msgCount),
        duration: formatDuration(durationMin),
        durationMin,
        msgCount,
        kpCount: Number(s.knowledgePointCount || 0),
        progress,
        wrapupTier: wrapup?.status === 'complete' ? 'complete' : terminal ? 'missing' : 'pending',
        wrapupDegraded: isDegradedWrapup(wrapup, summary?.practiceAdvice),
        advisory: advisoryRelevant ? advisory : null,
        lowPart: (status === 'completed' || status === 'succeeded') && msgCount < 2
      }
    })
    // 换人/重载后旧筛选档可能已不存在（阶段集合随会话窗口变化）→ 回到「全部」
    if (!ldStageChips.value.some((c) => c.key === ldStageFilter.value)) ldStageFilter.value = 'all'
  } catch {
    if (!stale()) ldSessError.value = true
  } finally {
    if (!stale()) ldSessLoading.value = false
  }
}

async function loadLdGoals(id: string, includeTest: boolean) {
  const seq = detailLoadSeq
  ldGoalLoading.value = true
  ldGoalError.value = false
  const stale = () => seq !== detailLoadSeq || subPage.value?.id !== id
  try {
    const api = adminGoalConversationsApi
    if (!api?.list) return
    const res = await api.list({
      userId: id,
      limit: 12,
      includeTest
    })
    if (stale()) return
    const body = res.data?.data ?? res.data ?? {}
    ldGoalRows.value = ((body.conversations as Record<string, unknown>[]) || [])
      .map((c) => ({
        id: String(c.id),
        summary: goalSummaryOf(c),
        status: String(c.status || ''),
        /* 2026-11-10 用户「左侧已经有了已完成，下方就不要再有已生成学习路径了」：
           状态徽章已经说了结果，副行只在**异常**时补一句——已完成却没挂路径，
           才是扫描这一列时真正需要看见的那格；两行都在说同一件事的旧写法撤掉。 */
        subText: c.learningPathId ? '' : '未生成学习路径',
        createdAgo: timeAgo(String(c.createdAt || '')),
        createdAbs: absTime(String(c.createdAt || '')),
        createdTs: new Date(String(c.createdAt || '')).getTime() || 0,
        learningPathId: String(c.learningPathId || '')
      }))
      .sort((a, b) => b.createdTs - a.createdTs)
  } catch {
    if (!stale()) ldGoalError.value = true
  } finally {
    if (!stale()) ldGoalLoading.value = false
  }
}

/** 稀疏详情：虚拟学习者常见（没有路径/概念/课堂），此时 hero 不展示由默认值派生的读数。
    非虚拟账号走的是下面的错误/账号页兜底，不会到这一步。 */
const sparseAccount = ref(false)

async function loadDetail(id: string | undefined, opts: { soft?: boolean } = {}) {
  if (!id) return
  const seq = ++detailLoadSeq
  // soft = 同一学习者换路径作用域的重读：不撤 liveDetail（loading 是 computed(!liveDetail)，
  // 撤了整页骨架会闪一次），也不清派生态——下方各赋值本就全量覆盖，且路径作用域只改数据的
  // 取值范围、不改页面结构，用骨架遮住整页是过度反应。
  if (!opts.soft) resetDerivedState(id)
  lastLoadedId = id
  detailError.value = false
  softReloadFailed.value = false
  sparseAccount.value = false
  // 深链保持：URL 明确带 ?tab= 时尊重它，否则回落总览。
  // （此前无条件置 'overview'，会把 ?tab=profile/evidence/graph 的深链与刷新全部冲掉——
  //  与上方「P0-2 tab 路由化：?tab= 深链/刷新保持」的约定相矛盾，实测发现。）
  const urlTab = typeof tabRoute.query.tab === 'string' ? tabRoute.query.tab.trim() : ''
  // 落点来源：?tab=（列表条目带进来的落点页签，或读者自己切过的页签）> 轴默认。
  // 2026-10-11 曾统一为「概览」；2026-10-18 改为按列表主题落点（学习状态→证据、
  // 记忆与复习→记忆与调度），由列表页带 ?tab=（映射单点在 store 的 LEARNER_DETAIL_LANDING）。
  // 2026-11-09 页签裁并：账号轴（?view=user，从「用户账号」进）原有学习数据时默认落
  // 「账号与许可」页签；该页签已并入「概览」（账户与许可信息落在概览右栏），故默认落「概览」。
  const axisDefault: LdTab = 'overview'
  tab.value = urlTab ? normalizeLdTab(urlTab) : axisDefault
  const base = liveLearners.value.find((l) => l.userId === id)
  // 路径作用域：取页级开关的值（'' = 全部路径 → 不传 pathId，后端走 global 聚合）。
  // 开关的默认值在「换学习者」watch 里置为该学习者的当前路径（= 本改动前的行为）。
  const pathId = scopePathId.value || undefined
  // 面包屑先以列表兜底名回写（详情加载成功后覆盖为详情名）
  if (base?.name) setSubPageLabel(base.name)
  // 竞态守卫：任一 await 之后 id 已变（或已触发更新的加载）→ 丢弃本响应
  const stale = () => seq !== detailLoadSeq || subPage.value?.id !== id
  // 用户记录先查一步（单行主键查询）：详情页是**用户作用域**页面，虚拟/测试口径从账号自身
  // 身份来，不取决于入口——2026-10-12 记忆页签合并后深链（重定向/总览 KPI/画像菜单）都不带
  // includeTest，虚拟账号的 traces/evidence 被全局口径拒成空（普查表「暂无记忆数据」与调度
  // 面板 46 条同屏矛盾，实测证据端点直接 404「需显式包含」）。
  let accountIsTest = !!base?.isVirtualLearner || /^virtual_/.test(id)
  let accountIsVirtual = !!base?.isVirtualLearner
  let accountName = ''
  let userRow: Record<string, unknown> | null = null
  const initialIncludeTest = subPage.value?.includeTest || accountIsTest
  try {
    // 账号信息与学习者详情/证据并行，避免多等一跳 RTT；若账号补查后发现是虚拟学习者且此前未带 includeTest，再补刷一次。
    const [recRes, initialDetailRes, initialEvidenceRes] = await Promise.all([
      getUserIncludingDeleted(id).catch(() => null),
      withTimeout(liveGetLearnerDetail(id, pathId, initialIncludeTest), 12000) as Promise<Record<string, unknown>>,
      liveGetLearnerEvidence(id, pathId, initialIncludeTest).catch(() => {
        if (!stale()) evidenceFailed.value = true
        return { items: [], domain: [], loadCurve: [], calibrationDetails: [] }
      }),
    ])
    if (stale()) return
    userRow = (recRes?.data?.data ?? recRes?.data ?? null) as Record<string, unknown> | null
    if (userRow && (userRow as Record<string, unknown>).isVirtualLearner === true) {
      accountIsTest = true
      accountIsVirtual = true
    }
    accountName = String((userRow as Record<string, unknown> | null)?.name || '')
    const includeTest = subPage.value?.includeTest || accountIsTest
    ldRecentArgs.value = { id, includeTest }

    let raw = initialDetailRes
    let evidenceRes = initialEvidenceRes
    if (includeTest && !initialIncludeTest) {
      ;[raw, evidenceRes] = await Promise.all([
        withTimeout(liveGetLearnerDetail(id, pathId, true), 12000) as Promise<Record<string, unknown>>,
        liveGetLearnerEvidence(id, pathId, true).catch(() => {
          if (!stale()) evidenceFailed.value = true
          return { items: [], domain: [], loadCurve: [], calibrationDetails: [] }
        }),
      ])
      if (stale()) return
    }
    // 画像/证据/概览多处 computeds 读 rawDetail（:1370-1382）——此前只在 resetDerivedState
    // 里置 null、从未回填，导致画像页签 10 张卡、证据页签指标卡、概览学习状态追踪全部
    // 只落空态。这里补齐唯一的赋值点。
    rawDetail.value = raw
    const model = (raw.model as Record<string, unknown>) || raw
    const km = ((model.knowledgeMemory as Record<string, unknown>) || (raw.knowledgeMemory as Record<string, unknown>) || {}) as Record<string, unknown>
    const currentPath = (km.currentPath || {}) as Record<string, unknown>
    // 路径详情下钻的真实 ID：优先快照里的 currentPath.learningPathId，列表兜底 base.pathId
    currentPathId.value = String(currentPath.learningPathId || base?.pathId || '') || null
    // 开关读数落定：名单里查不到该学习者（虚拟/测试账号不在默认视角）时 scopePathId 仍是 ''，
    // 而本次响应的数据就是「当前路径」那份 → 把作用域写实成这条路径。
    // 不触发重读：加载用的就是同一份数据，只是把「隐式回落」标成显式的路径。
    if (!scopeAllPaths.value && !scopePathId.value && currentPathId.value) {
      applyingScopeDefault = true
      scopePathId.value = currentPathId.value
      applyingScopeDefault = false
      // 本次是「不带 pathId」的请求，故快照的 currentPath 就是该学习者自己的当前路径。
      // 按路径取值时不覆盖——那时 currentPath 反映的是所选路径，不是「当前路径」。
      if (!learnerCurrentPathId.value) learnerCurrentPathId.value = currentPathId.value
      // 2026-11-04：深链/刷新直接落到「图谱」页签时，图会在本作用域落定**之前**就按缺省 pathId
      // 拉一次——而 concept-graph 端点的缺省 pathId=null 是「跨全部路径并集」（本例 35），卡头却随
      // 上面回填写成「当前路径」（本例应 16）：同一页既报 35 又标当前路径，与「概念掌握」卡的跨路径
      // 台账数也对不上。作用域刚从空回填成当前路径、此刻又停在图谱页签 → 按该路径重拉（第一次的
      // 结果由 loadConceptGraph 的序号守卫丢弃），与开关对齐。
      if (tab.value === 'graph') {
        graphNodes.value = []
        graphEdges.value = []
        graphMeta.value = null
        void loadConceptGraph(String(id), currentPathId.value)
      }
    }
    const progress = (currentPath.progress || {}) as Record<string, number>
    const totalTasks = Number(progress.totalTasks || 0)
    /* 展示路径兜底（2026-11-08 审计）：快照只锚 active 路径（后端 #205，防止学员端被引导
       继续学一条已下线路径）。学习者路径一旦被下线，currentPath 恒空 → 本页「当前进度」写
       「尚未开始学习」，而下方照常列着他 5 节已完成的课堂，同一份数据在 100 像素内自相矛盾。
       后端详情路由为此单独下发 displayPath（含已下线路径的真实完成度），只喂展示，不参与锚点。 */
    const displayPath = (raw.displayPath || null) as
      | { id?: string; title?: string; status?: string; stage?: string; totalTasks?: number; completedTasks?: number }
      | null
    /* String(undefined) 会得到字面量 "undefined"（真值），把后面的「快照 → 展示兜底」顺序短路掉；
       currentPath.pathTitle 在无 active 路径时必须按空串处理（2026-11-09 实测：进度卡读成
       「undefined（已下线）」）。 */
    const snapshotPathTitle = typeof currentPath.pathTitle === 'string' ? currentPath.pathTitle : ''
    const modelPathTitle = typeof model.pathTitle === 'string' ? model.pathTitle : ''
    // 只认快照锚点（knowledgeMemory.currentPath.pathTitle）判断「是否有 active 路径」：
    // 顶层 model.pathTitle 是后端为已下线路径额外下发的展示兜底，不能当作 active 路径，
    // 否则会把「已下线」路径误读成「进行中」（与路径真实状态矛盾）。
    const hasSnapshotPath = Boolean(snapshotPathTitle)
    const shownPathTitle = snapshotPathTitle || modelPathTitle || String(displayPath?.title || '')
    const shownPathStatus = String(hasSnapshotPath ? 'active' : (displayPath?.status || ''))
    const shownTotalTasks = totalTasks || Number(displayPath?.totalTasks || 0)
    const shownCompletedTasks = totalTasks ? Number(progress.completedTasks || 0) : Number(displayPath?.completedTasks || 0)
    if (!hasSnapshotPath && displayPath?.id) {
      /* 让「查看路径结构 →」、路径下拉与页级作用域都指向这条已下线路径（否则按钮不渲染、
         下拉停在「该学习者暂无学习路径」的占位，与进度卡各说各话）。
         作用域赋值要抑制 watch(scopePathId) 的重读：本次数据就是这条路径的，无需再请求一次。 */
      if (!currentPathId.value) currentPathId.value = String(displayPath.id)
      if (!learnerCurrentPathId.value) learnerCurrentPathId.value = String(displayPath.id)
      if (!scopeAllPaths.value && !scopePathId.value) {
        applyingScopeDefault = true
        scopePathId.value = String(displayPath.id)
        applyingScopeDefault = false
      }
    }
    const globalSignals = (km.globalSignals || {}) as Record<string, unknown>
    const conceptStates = Array.isArray(currentPath.conceptStates)
      ? (currentPath.conceptStates as { label?: string; status?: string }[])
      : []
    // 审核 #15（2026-10-06）：不存在的 userId 深链——详情接口对未知 id 返回 200 空壳
    // （data 里有 scope.userId 但无 userName、无任务），列表兜底也没有。必须走既有错误态，
    // 否则渲染出「趋势：→ 稳定 / 疲劳：低 / 路径 0%」的假详情。
    // 账号轴（?view=user）的账户与许可信息现已并入「概览」右栏（数据随 loadDetail 一并取回），
    // 故不再单独跳转账号页签，缺学习数据时直接落「概览」即可。
    if (!base && !model.userName && !shownTotalTasks) {
      /* 虚拟学习者例外（2026-10-21）：它没有快照 userName、也可能还没生成路径（totalTasks=0），
         但账号记录确实存在且是有名有姓的仿真身份。既然教学组已不再列虚拟账号（列表兜底 base
         永远取不到），跨页入口「学习详情 →」只能靠账号记录认出它——否则整页报「详情加载失败」，
         而它其实只是「还没有学习数据」。下方各卡照常落空态。 */
      if (accountIsVirtual) {
        // 继续按稀疏详情渲染（name 由账号记录兜底，见 liveDetail）
      } else if (subPage.value?.view === 'user') {
        // 账号轴入口（用户账号）且无任何学习侧数据（测试账号常态）：账户与许可信息已并入概览，
        // 直接落「概览」右栏展示即可
        tab.value = 'overview'
      } else {
        detailError.value = true
        return
      }
    }
    const completedTasks = shownCompletedTasks
    const pct = shownTotalTasks > 0 ? Math.round((completedTasks / shownTotalTasks) * 100) : 0
    // 学习路径 pane 卡数据：快照 currentPath + 列表兜底（快照只含当前路径，故栅格通常单卡）
    pathInfo.value = {
      id: currentPathId.value,
      title: shownPathTitle,
      stage: base?.currentMilestone || milestoneStageText(progress),
      task: base?.currentTask || '',
      done: Number(progress.completedMilestones || 0),
      total: Number(progress.totalMilestones || 0),
      pct
    }
    const mapEvidence = (e: Record<string, unknown>): EvidenceItem => {
      const raw = e as LearnerEvidenceRaw
      return {
        title: String(raw.type || raw.kind || '学习事件'),
        detail: evidenceDetailText(raw.detail || raw.signal || ''),
        time: timeAgo(String(raw.happenedAt || raw.createdAt || '')),
        signal: String(raw.signal || ''),
        score: Number(raw.score || 0),
        concepts: Array.isArray(raw.conceptKeys) ? raw.conceptKeys.map(String) : [],
        sessionId: raw.sessionId ? String(raw.sessionId) : undefined,
        taskId: raw.taskId ? String(raw.taskId) : undefined,
        happenedAt: raw.happenedAt ? String(raw.happenedAt) : undefined
      }
    }
    // 教学域 4 类 + 目标/路径域（learner_evidence 表持久化事件）合并为完整时间线，按时间倒序。
    // 2026-12-02：同一事件的重复行（历史脚本重复落库/生成链重放）在页面上完全无法区分——
    // 后端已在 listDomainEvidence 按「类型+路径+时刻+payload」去重，这里再做一层同签名防御
    // （标题+正文+来源+时刻全同才折叠），保证「路径与目标事件」不再出现两条一模一样的记录。
    const seenEvidence = new Set<string>()
    const merged = [
      ...evidenceRes.items.map(mapEvidence),
      ...evidenceRes.domain.map(mapEvidence)
    ].filter((e) => {
      const key = [e.title, e.detail, e.signal, e.happenedAt || '', e.sessionId || '', e.taskId || '', e.concepts.join(',')].join('|')
      if (seenEvidence.has(key)) return false
      seenEvidence.add(key)
      return true
    }).sort((a, b) => {
      const ta = a.happenedAt ? new Date(a.happenedAt).getTime() : 0
      const tb = b.happenedAt ? new Date(b.happenedAt).getTime() : 0
      return tb - ta
    })
    liveEvidence.value = merged
    /* 切换路径范围后只剩事件、没有校准记录时，不把「校准记录」空 Tab 留在前台
       （2026-12-02：上一条路径停在「校准记录 30」，切到 verify_probe_1123 这类
       校准 0 条、事件 2 条的路径，卡片会只显示「暂无校准记录」）。换人时的复位见
       resetDerivedState；这里补同一学习者换路径作用域的落点。 */
    if (timelineView.value === 'calibration'
      && !(evidenceRes.calibrationDetails || []).length
      && merged.length > 0) {
      timelineView.value = 'events'
    }
    evidenceFailed.value = false
    calibrationDetails.value = evidenceRes.calibrationDetails || []
    loadCurveRaw.value = evidenceRes.loadCurve || []
    // 校准/记忆痕迹：fire-and-forget 但必须带序号守卫，否则旧 id 的迟响应会写穿新详情
    // predictionCalibSeq 同时供手动「重试」与加载器互斥（外部评审 P2.2）
    const calibSeq = ++predictionCalibSeq.value
    void liveGetLearnerPredictions(id, includeTest).then((calib) => {
      if (stale() || calibSeq !== predictionCalibSeq.value) return
      predictionCalib.value = calib
    })
    void adminOpsApi.insightReliability(id, currentPathId.value || undefined)
      .then((res) => {
        if (stale()) return
        insightReliability.value = res.data?.data ?? null
      })
      .catch(() => {
        if (stale()) return
        insightReliability.value = null
      })
    void liveGetMemoryTraces({ userId: id, includeVirtual: includeTest })
      .then((rows) => {
        if (stale()) return
        memoryTraces.value = rows
      })
      .catch(() => {
        if (stale()) return
        memoryTraces.value = []
      })
    // 2026-12-02：判据从「仅虚拟账号」放宽到「没有任何学习骨架」——真实测试号 0 路径时
    // 页头此前仍标 疲劳: 低 / 趋势: 稳定 / 档案置信 30%，都是先验默认值，等于给空号套结论。
    sparseAccount.value = !totalTasks && !String(currentPath.pathTitle || model.pathTitle || '') && conceptStates.length === 0
    liveDetail.value = {
      name: base?.name || String(model.userName || accountName || id),
      email: base?.email || String((userRow as Record<string, unknown> | null)?.email || ''),
      trend: base?.trend || 'flat',
      fatigue: base?.fatigue || '低',
      path: shownPathTitle
        ? `${shownPathTitle}${shownPathStatus && shownPathStatus !== 'active' ? `（${pathStatusText(shownPathStatus)}）` : ''}`
        : '尚未开始学习',
      stage: base?.currentMilestone || milestoneStageText(progress) || String(displayPath?.stage || ''),
      task: base?.currentTask || '未开始',
      pct,
      taskDone: completedTasks,
      taskTotal: shownTotalTasks,
      concepts: {
        mastered: (globalSignals.masteredConcepts as string[]) || [],
        struggling: base?.struggling || conceptStates.filter((c) => c.status === 'struggling').map((c) => String(c.label)),
        fragile: base?.fragile || conceptStates.filter((c) => c.status === 'fragile').map((c) => String(c.label))
      },
      sessions: liveEvidence.value.slice(0, 6).map((e) => ({
        at: e.happenedAt ? new Date(e.happenedAt).getTime() || 0 : 0,
        time: e.time,
        title: e.title,
        /* 2026-11-01 外部评审 P1：原先把 signal 词（「创建」/「生成」）当成整条结果，
           detail 里带的**路径名**被 `||` 短路掉——「学习动态」于是只剩「路径创建 / 路径生成」
           两两成对、看不出是哪条路径，被读成系统重复触发了两次。改为「动作 · 对象」拼起来。 */
        result: [evidenceSignalZh(e.signal, e.title), e.detail].filter(Boolean).join(' · ') || '—',
        tone: evidenceDotTone(e.signal, e.score, e.title),
        concepts: e.concepts,
        sessionId: e.sessionId
      })),
      snapshot: {
        version: base
          ? base.confidence == null
            ? '置信未知'
            : `置信 ${(base.confidence * 100).toFixed(0)}%${evidenceLowConfidence(base.confidence) ? ' · 证据不足' : ''}`
          : '—',
        generatedAt: timeAgo(base?.generatedAt)
      }
    }
    // 面包屑回写详情名（内部 ID → 中文名；title 仍保留全 ID）
    setSubPageLabel(liveDetail.value.name)
    // 用户记录：主流程前段已取（含 isVirtualLearner 定虚拟/测试口径），此处仅回填
    // 「学习者画像」kv 卡的层级/路径数/注册时间与 h1 姓名（快照里没存昵称的账号，否则 h1 是裸 user_id）
    if (userRow) {
      const u = userRow as Record<string, unknown>
      const counts = (u._count || {}) as Record<string, unknown>
      userRecord.value = {
        currentLevel: String(u.currentLevel || ''),
        xp: Number(u.xp || 0),
        pathCount: Number(counts.learning_paths || 0),
        createdAt: String(u.createdAt || '')
      }
      const nm = String(u.name || '')
      if (nm && liveDetail.value && liveDetail.value.name === id) {
        liveDetail.value = { ...liveDetail.value, name: nm, email: String(u.email || liveDetail.value.email) }
        setSubPageLabel(nm)
      }
    }
    // 总览左栏「最近会话」「最近目标对话」：独立接口，失败不影响主详情
    void loadLdSessions(id, includeTest)
    void loadLdGoals(id, includeTest)
  } catch (e) {
    if (stale()) return
    /* soft 重读失败：保留上一份路径数据，页面顶部常驻「上次结果」；不要用列表快照覆盖 */
    if (opts.soft && liveDetail.value) {
      softReloadFailed.value = true
      return
    }
    if (base) {
      // 列表兜底：详情接口失败时至少展示列表里已有的信息
      liveDetail.value = {
        name: base.name,
        email: base.email,
        trend: base.trend,
        fatigue: base.fatigue,
        path: base.pathTitle || '尚未开始学习',
        stage: base.currentMilestone || '',
        task: base.currentTask || '未开始',
        pct: 0,
        taskDone: 0,
        taskTotal: 0,
        concepts: { mastered: [], struggling: base.struggling || [], fragile: base.fragile || [] },
        sessions: [],
        snapshot: {
          version: base.confidence == null
            ? '置信未知'
            : `置信 ${(base.confidence * 100).toFixed(0)}%${evidenceLowConfidence(base.confidence) ? ' · 证据不足' : ''}`,
          generatedAt: timeAgo(base.generatedAt)
        }
      }
      setSubPageLabel(base.name)
      // 列表兜底也保留路径下钻能力（pathId 来自 liveLearners 列表行）
      currentPathId.value = base.pathId || null
      pathInfo.value = base.pathId
        ? { id: base.pathId, title: base.pathTitle || '尚未开始学习', stage: base.currentMilestone || '', task: base.currentTask || '', done: 0, total: 0, pct: 0 }
        : null
      toast.error(`详情接口暂时不可用，已显示列表快照：${errMsg(e)}`)
    } else {
      detailError.value = true
    }
  }
}

/**
 * 记忆与复习（归并凭据 / 回滚 / 到期明细）：跨页深链到 `/admin/memory-review?userId=…`。
 * 该页已支持 `userId` 深链（见 MemoryReview.vue 的 onMounted 注释），此前缺的正是"从学习者详情进去"这一环。
 */
watch(
  () => subPage.value?.id,
  (id) => {
    // 换学习者：路径作用域复位到该学习者的当前路径（= 本改动前的默认行为），并载入路径清单。
    // 置旗标抑制下面那个 watch——复位是「随换人重来」，不是读者切作用域，别重复发起一次重读。
    const base = liveLearners.value.find((l) => l.userId === id)
    applyingScopeDefault = true
    scopeAllPaths.value = false
    scopePathId.value = base?.pathId || ''
    applyingScopeDefault = false
    // 学习者自己的当前路径（不随筛选变）：名单口径优先，名单里没有（虚拟/测试账号不在默认视角）
    // 时留空，由首份快照回填（见 loadDetail）
    learnerCurrentPathId.value = base?.pathId || ''
    if (id) void loadPathOptions(String(id))
    void loadDetail(id)
  },
  { immediate: true, flush: 'sync' }
)

/* 路径作用域切换（页级开关的唯一副作用点）：同一学习者按所选路径重读。
   soft=1 不闪整页骨架；图缓存同步失效（旧图是另一条路径的，留着就是串数据）。
   「教学会话」随 loadDetail 一起重拉（pathId 已进该请求）。
   flush:'sync' 是必需的——复位/写实那两处靠 applyingScopeDefault 抑制本 watch，
   而默认的 'pre' 会把回调推到下一 tick，那时旗标早已复位，抑制就失效了（实测多发一次重读）。 */
watch(scopePathId, () => {
  if (applyingScopeDefault) return
  void reloadScope()
}, { flush: 'sync' })

/* 顶栏刷新（liveRefreshSeq）：详情页此前不响应全局刷新，正文停在旧快照。
   与路径作用域重读同用 soft，避免整页骨架闪；图页签同步重拉当前作用域。 */
watch(liveRefreshSeq, () => {
  const id = subPage.value?.id
  if (!id) return
  void loadDetail(id, { soft: true })
  if (tab.value === 'graph') void loadConceptGraph(String(id), scopePathId.value || null)
})

async function recompute() {
  const id = subPage.value?.id
  if (!id || recomputing.value) return
  const name = liveDetail.value?.name || id
  const ok = await askConfirm({
    title: '重算快照',
    message: `确认重算「${name}」的学习者快照？将重新分析其学习状态与概念掌握情况。\n同步执行（通常几秒）。只重建派生快照，原始学习数据不动，结果会覆盖现有快照。`,
    confirmText: '重算',
    danger: false
  })
  if (!ok) return
  recomputing.value = true
  try {
    const base = liveLearners.value.find((l) => l.userId === id)
    // 2026-11-22 审计 P2：重算目标要与页面读数同口径——本页读的是 path 作用域快照，
    // 原来传名单行的 base?.pathId（虚拟学习者/不在名单窗口内时 undefined）会静默落
    // global 作用域：toast「快照已重算」但页面数据不变（LearnerCenter 已修过同款病灶）。
    // 优先用页面当前路径作用域，名单行的 active 路径仅作兜底。
    const targetPathId = scopePathId.value || base?.pathId || ''
    await liveRecomputeLearner(id, targetPathId || undefined)
    toast.success('快照已重算')
    const prevTab = tab.value
    await loadDetail(id)
    tab.value = prevTab
  } catch (e) {
    toast.error(`重算失败：${errMsg(e)}`)
  } finally {
    recomputing.value = false
  }
}

const loading = computed(() => !liveDetail.value && !detailError.value)

/** statstrip 已整体撤除（2026-10-11 用户走查）：pctTitle/sessionStrip* 随之退役；
 *  四格读数各由归属页签承载，页签间定位交给页签栏 */

const d = computed<Detail | null>(() => {
  if (detailError.value) return null
  return liveDetail.value || null
})

/** 学习动态的一行（证据事件 / 课堂 / 目标对话三种来源合并后的统一形态） */
interface ActivityEntry {
  /** 绝对时刻（ms）：三种来源合并排序的唯一依据 */
  at: number
  time: string
  titles: string[]
  result: string
  tone: 'ok' | 'warn' | 'bad' | 'muted'
  concepts?: string[]
  /** 组内条数（证据事件的相邻合并用；课堂/目标恒为 1） */
  count: number
  /** 有会话/对话 id 时整行可点：教学会话走预览抽屉，目标对话进完整座舱 */
  sessionId?: string
  clickable?: boolean
  /** 教学会话条目走只读预览抽屉；目标对话仍进完整座舱（对象不同，入口保持各自语义） */
  preview?: boolean
}
/* ---------- Tab 数据推导 ---------- */
const profile = computed(() => (rawDetail.value?.profile || null) as Record<string, unknown> | null)

/** 路径 ID 同源判定：目标对话上的 learningPathId 可能是建路径时的前缀（真实 id 末尾还带 _xxxxx），
 *  严格相等会把本路径的目标全漏掉。目标对话与概念台账的 sourcePaths 都用这一条。 */
function samePathId(a: string, b: string): boolean {
  if (!a || !b) return false
  return a === b || a.startsWith(`${b}_`) || b.startsWith(`${a}_`)
}

/** 路径作用域的画像补充（后端 2026-11-11）：叙述只取该路径自己的目标对话，
 *  history 只数该路径的课堂。后端旧版没有这个字段时回落到全局 profile（保持旧行为）。 */
interface LdPathNarrativeSource {
  conversationId?: string
  goalTitle?: string
  completedAt?: string | null
  learningPathId?: string | null
}
interface LdPathNarrative {
  narrativeInsights?: Record<string, unknown> | null
  narrativeSource?: LdPathNarrativeSource | null
  personaCapturedAt?: string | null
}
interface LdPathHistory {
  totalSessions?: number
  totalMessages?: number
  avgSessionDuration?: number
  topicsExplored?: string[]
  conceptsStruggled?: string[]
}
const pathContext = computed(() => {
  const raw = rawDetail.value?.pathContext as
    | { pathId?: string; narrative?: LdPathNarrative | null; history?: LdPathHistory | null }
    | null
    | undefined
  return raw || null
})
/** 后端返回的路径补充是否就是当前选中路径（正常恒真；切换中/旧响应时防串读） */
const pathContextMatchesScope = computed(() => {
  const pc = pathContext.value
  if (!pc) return false
  if (!scopePathId.value) return true
  return !pc.pathId || samePathId(String(pc.pathId), scopePathId.value)
})
/** 当前路径的历史：路径上下文存在时只认它；取不到（null）就显示为空，
 *  不回落到最近 50 节跨路径的 profile.history（那正是串台来源）。 */
const scopedHistory = computed<Record<string, unknown> | null>(() => {
  const pc = pathContext.value
  if (pc) return pathContextMatchesScope.value ? ((pc.history || null) as Record<string, unknown> | null) : null
  return (profile.value?.history || null) as Record<string, unknown> | null
})
/** 当前路径的叙述：路径上下文存在时只认它；该路径没有已完成目标对话 → null（显示说明）。 */
const scopedNarrative = computed<LdPathNarrative | null>(() => {
  const pc = pathContext.value
  if (pc) return pathContextMatchesScope.value ? (pc.narrative || null) : null
  // 旧后端：保持原行为
  return profile.value
    ? {
        narrativeInsights: (profile.value.narrativeInsights || null) as Record<string, unknown> | null,
        narrativeSource: (profile.value.narrativeSource || null) as LdPathNarrativeSource | null,
        personaCapturedAt: (profile.value.personaCapturedAt || null) as string | null
      }
    : null
})
const dynamicState = computed(() => (rawDetail.value?.dynamicState || null) as Record<string, unknown> | null)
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
      count: 1
    })
  }
  return items.sort((a, b) => b.at - a.at).slice(0, ACTIVITY_FEED_LIMIT)
})
const knowledgeMemory = computed(() => (rawDetail.value?.knowledgeMemory || null) as Record<string, unknown> | null)
/** 证据记录：后端 profile-learner-models 证据接口 */
const evidence = computed(() => liveEvidence.value)

/** 后端快照的英文枚举 → 中文（参照 LearnerCenter mapTrend/mapFatigue 模式） */
const EN_ZH: Record<string, string> = {
  high: '高', medium: '中', low: '低',
  intuitive: '直觉型', logical: '逻辑型', visual: '视觉型', practical: '实践型', mixed: '混合型',
  'concept-confusion': '概念混淆', 'application-difficulty': '应用困难', 'principle-misunderstanding': '原理误解', none: '无',
  scattered: '零散', systematic: '系统', blank: '空白',
  overconfident: '偏高', accurate: '准确', underconfident: '偏低',
  video: '视频', reading: '阅读', practice: '实践',
  'theory-first': '理论优先', 'practice-first': '实践优先', balanced: '均衡',
  short: '短', long: '长',
  easy: '简单', hard: '挑战',
  interest: '兴趣驱动', 'problem-solving': '问题驱动', 'external-pressure': '外部压力', career: '职业目标',
  confident: '自信', moderate: '适中', anxious: '焦虑',
  improving: '上升', stable: '稳定', declining: '下降',
  rising: '上升', falling: '下降',
  strong: '良好', weak: '较弱',
  slow: '放缓', fast: '加快',
  immediate: '即时', delayed: '延迟', 'on-request': '按需',
  small: '小步', large: '大步',
  true: '是', false: '否',
  /* 用户详情 currentLevel（学习者画像 kv 卡层级）——等级词汇单点在 learner-profile.ts levelWordZh */
  beginner: levelWordZh('beginner'), intermediate: levelWordZh('intermediate'), advanced: levelWordZh('advanced'),
  unknown: levelWordZh('unknown')
}
const zh = (v: unknown): string => {
  const s = String(v ?? '')
  return EN_ZH[s] ?? s
}

/** 会话/任务/用户 ID 缩短显示。
    2026-11-09 走查实测 Bug：原实现「≤8 位原样、否则取末 8 位」把 user_sim19（10 位）
    切成 er_sim19——前缀被吃掉，账号卡片里印出一个不存在的 ID。
    短的（含 user_sim19 这类「前缀 + 短序号」）一律原样；只对真的长 ID 省略中间，
    首段保留类型前缀（ts_ / gc_ / path_ …），比只看末段更能认出这是什么东西。 */
function shortId(id?: string): string {
  if (!id) return ''
  const s = String(id)
  return s.length <= 18 ? s : `${s.slice(0, 12)}…${s.slice(-6)}`
}

/* 课堂 ID 已从列表撤出（2026-12-05 走查 P0）：142px 的等宽机器串把「课堂」主列压到
   257px、任务标题整列 `…`。完整 ID 现在在抽屉副标题里（可复制），列表只留人读字段。 */

/** 全站绝对时间口径：YYYY-MM-DD HH:mm（不再用 toLocaleString——它会输出 2026/11/11）。 */
function absTime(value?: string | number | null): string {
  if (value == null || value === '') return ''
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return ''
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

/** 是否为 goal/path 域证据（目标澄清/路径事件：置信度=过程完成度，不套学习成败语义） */
function isDomainEvidence(type: string): boolean {
  return ['goal:understanding:updated', 'path:created', 'path:generated', 'path:adjusted', 'path:completed'].includes(type)
}

/** 证据行的可见入口文案：课堂走「查看课堂」，目标域会话走「查看对话」——同一个抽屉
   在目标会话下渲染的是目标对话预览，写成「查看课堂」会指错对象。 */
function evidenceOpenText(type: unknown): string {
  return String(type || '').toLowerCase().startsWith('goal:') ? '查看对话' : '查看课堂'
}

/** 2026-12-01：低置信教学事件此前同挂绿色「掌握」+ 橙色「证据不足」+ 0% 进度条，
   三种语义互相打架。低置信行统一降为灰点 +「待确认」，不再冒充已掌握。 */
function evidenceRowLowConfidence(e: EvidenceItem): boolean {
  return evidenceLowConfidence(e.score) && !isDomainEvidence(e.title)
}
function evidenceRowTone(e: EvidenceItem): string {
  return evidenceRowLowConfidence(e) ? 'muted' : evidenceDotTone(e.signal, e.score, e.title)
}
function evidenceRowSignal(e: EvidenceItem): string {
  return evidenceRowLowConfidence(e) ? '待确认' : evidenceSignalZh(e.signal, e.title)
}
/** 事件来源改用课名，不再把 teaching_use… / st_179… 这类内部 ID 铺在时间线上。
   会话列表与证据并行加载，课名晚到也没关系——computed 会在 ldSessionRows 回填后自动更新。 */
function evidenceSourceText(e: EvidenceItem): string {
  if (e.sessionId) {
    const s = ldSessionRows.value.find((row) => row.id === e.sessionId)
    if (s) return `${s.msIndex ? `第 ${s.msIndex} 课 · ` : ''}${s.topic}`
    return '课堂'
  }
  return e.taskId ? '任务' : ''
}

/* 校准明细（2026-10-21）：类型中文与徽章色；未知类型回落原文，不猜 */
function calibTypeText(type: string): string {
  if (type === 'checkpoint:result') return '检查点预测'
  if (type === 'review:completed') return '复习结果'
  if (type === 'task:difficulty:adjustment') return '难度调整'
  return type
}
function calibBadgeCls(type: string): string {
  if (type === 'checkpoint:result') return 'mk-badge--info'
  if (type === 'review:completed') return 'mk-badge--ok'
  return 'mk-badge--muted'
}

/** 逐字段来源（后端 profileSources，2026-11-02 P1-8）：旧快照没有这个字段时为 null */
const profileSources = computed<Record<string, string[]> | null>(() => {
  const s = rawDetail.value?.profileSources
  return s && typeof s === 'object' ? (s as Record<string, string[]>) : null
})
/** 这一格是「初始默认值」还是「有数据支撑」：后端逐字段下发后不再只看整页证据空不空——
    有目标对话但没上过课时，认知/偏好是对话产出的，行为基线仍是默认常量。 */
function isPriorProfileField(section: ProfileSection, key: string): boolean {
  const sources = profileSources.value
  // 旧后端没有逐字段来源：退回原来的全局判据（该账号没有任何学习证据）
  if (!sources) return !evidence.value.length
  return !(sources[section] || []).includes(key)
}

/** 是否有任何画像输入被观测过：用于「规则推导」类字段的兜底标注
    （规则文本不在 sources 里，但只要它的输入有观测，就不该标成「初始默认值」）。 */
const anyProfileSource = computed(() => {
  const sources = profileSources.value
  if (!sources) return evidence.value.length > 0
  return Object.values(sources).some((list) => Array.isArray(list) && list.length > 0)
})

/** 学习指标是否真的被观测：dynamicState 整段都由 metrics 派生，没有 metrics 时全是默认值 */
const metricsObserved = computed(() => {
  const sources = profileSources.value
  if (!sources) return evidence.value.length > 0
  return (sources.learning || []).length > 0
})

/** 是否有「可出分」的指标观测（2026-12-02）：sources.learning 有记录，或日记录里存在非零读数。
    全 0 的日记录（0 课量账号也会生成一行默认值）不算观测——否则右栏一边写
    「暂无足够课量，四项指标暂不出分」、四格一边显示 0.0 与「持平」，同屏自相矛盾。 */
const metricsScored = computed(() => {
  if (metricsObserved.value) return true
  const point = latestLoadPoint.value as Record<string, unknown> | null
  if (!point) return false
  return ['lss', 'ktl', 'lf', 'lsb'].some((key) => Number(point[key] ?? 0) !== 0)
})

/** 画像 KV 的一行：value 已按画像口径翻译，hint 是量纲说明。
    prior=这一格是「初始默认值」；derived=这一格由已观测输入按固定规则推导（不是直接测量）。 */
interface ProfileKvRow { label: string; value: string; hint: string; prior: boolean; derived?: boolean }

function kvRows(
  obj: Record<string, unknown> | null,
  labels: Record<string, string>,
  section?: ProfileSection,
  opts?: {
    priorAsDash?: boolean
    /** 这些键是规则推导产物：输入被观测时标「规则推导」而不是「实测」 */
    derivedKeys?: string[]
    /** 该键不在 sources 里、但页面其它输入有观测时，也按「规则推导」展示（如 suggestedApproach） */
    derivedFallback?: boolean
    /** 整段统一标注：值由已观测数据推导 */
    derivedOverride?: boolean
    /** 整段统一标注：没有可用输入，展示的是默认值 */
    priorOverride?: boolean
    /** 指定键的展示文案（覆盖通用词表，避免 mixed 被译成思维风格的「混合型」） */
    valueText?: Record<string, (v: unknown) => string>
  }
): ProfileKvRow[] {
  if (!obj) return []
  /* 后端原始浮点直出（23.06896551724138 / 0.9266399999999999）显示层收敛：
     小数 ≥5 位 → 四舍五入到 2 位（2026-10-11 走查） */
  const tidy = (v: unknown) => {
    const s = zh(v)
    return /^-?\d+\.\d{5,}$/.test(s) ? Number(s).toFixed(2) : s
  }
  return Object.entries(labels)
    .filter(([key]) => obj[key] != null && obj[key] !== '')
    .map(([key, label]) => {
      let prior = section ? isPriorProfileField(section, key) : (opts?.priorOverride ?? false)
      let derived = false
      if (opts?.derivedOverride) {
        prior = false
        derived = true
      } else if (opts?.derivedKeys?.includes(key)) {
        if (!prior) {
          derived = true
        } else if (opts?.derivedFallback) {
          prior = false
          derived = true
        }
      }
      const override = opts?.valueText?.[key]
      return {
        label,
        // 枚举/比率按画像口径翻译（moderate → 一般、0.5 → 50%），其余仍走原兜底；
        // priorAsDash 段（行为基线）在无观测时不渲染默认常量，避免被读成实测。
        value: opts?.priorAsDash && prior
          ? '—'
          : override
            ? override(obj[key])
            : profileFieldText(key, obj[key], tidy),
        hint: profileFieldHint(key),
        prior,
        derived
      }
    })
}

const cognitiveRows = computed(() =>
  kvRows((profile.value?.cognitive || null) as Record<string, unknown> | null, {
    metacognitionLevel: '元认知水平',
    confusionPattern: '困惑模式',
    priorKnowledgeStructure: '先备知识结构',
    selfAssessmentAccuracy: '自评准确度'
  }, 'cognitive')
)

const preferenceRows = computed(() => [
  ...kvRows((profile.value?.preferences || null) as Record<string, unknown> | null, {
    theoryVsPractice: '理论 vs 实践',
    sessionLength: '单次时长',
    preferredDifficulty: '难度偏好',
    prefersHints: '是否偏好提示'
  }, 'preferences'),
  ...kvRows((profile.value?.emotional || null) as Record<string, unknown> | null, {
    motivationTrigger: '动机触发',
    urgencyLevel: '紧迫感',
    confidenceLevel: '自信水平',
    frustrationTolerance: '挫败耐受',
    rewardSensitivity: '奖励敏感度'
  }, 'emotional')
])

/** 画像补充展示：学习行为基线（behavioral）——运营价值：判断「节奏是否适合当前干预」 */
const behaviorRows = computed(() =>
  // 2026-11-09 运营字段真值核查：这五格的数据源（EMA 行为基线）已退役，
  // fetchBaselineData 恒返回 null → 永远回落 DEFAULT_BEHAVIORAL 常量，
  // 所有学习者显示同一组数字（10s / 50字 / 5min / 50% / 50%）。
  // 仍保留格子与「初始默认值」徽标（结构可扩展），但不再把死常量渲染成读数。
  kvRows((profile.value?.behavioral || null) as Record<string, unknown> | null, {
    avgResponseTime: '平均响应（秒）',
    avgMessageLength: '平均消息长度（字）',
    avgInteractionInterval: '互动间隔（分钟）',
    engagementLevel: '投入度',
    consistencyScore: '一致性'
  }, 'behavioral', { priorAsDash: true })
)

/** 画像补充展示：互动历史（history）——运营价值：总盘子与主题分布，判断是否深耕单一主题。
    「探索主题 / 挣扎过概念」是长列表，留在窄列 KV 里会把同行参数卡拉出半屏空洞
    （2026-10-31 外部评审拍板：数值暂缓、仅挪这两项）→ 移到下方叙述洞察通栏卡；此处只留数值行 */
const historyRows = computed(() => {
  const h = scopedHistory.value
  if (!h) return [] as ProfileKvRow[]
  return kvRows(h, {
    // 2026-11-09 口径修正：totalSessions 现在是真 count；消息数/时长仍按最近 50 节聚合，
    // 标签必须写清窗口，否则「总消息数」会被读成全量。
    // 2026-11-11：多路径串台修复后，这一组数字随页级路径范围收窄（只数该路径）。
    totalSessions: '总课堂数',
    totalMessages: '近 50 节消息数',
    avgSessionDuration: '近 50 节平均时长（分钟）'
  }, 'history')
})

/** 叙述洞察追加段：互动历史里的两个长列表（探索主题 / 挣扎过概念）。
    通栏卡两栏文本流承载长列表，窄列 KV 不再被撑爆。
    2026-11-11：来源改为**当前路径**的 history（后端 pathContext.history），
    不再把两条互不相干路径的课堂主题/误解并进同一张卡。
    2026-12-05 历史主题折叠：原先 `topics.join('、')` 把 8 条课堂主题连成一段 177 字的
    文本墙（「阎云翔说…、『先问清了对象是谁』…、那块石头丢下去之后…」），在通栏卡里
    占掉三四行却读不出条目边界。改成一条一项，模板里默认只展开前 3 条、其余折起。 */
const historyNarrativeSections = computed<{ label: string; items: string[] }[]>(() => {
  const h = scopedHistory.value
  if (!h) return []
  const arr = (v: unknown) => (Array.isArray(v) ? v.map(String).filter((s) => s.trim()).slice(0, 8) : [])
  const sections: { label: string; items: string[] }[] = []
  const topics = arr(h.topicsExplored)
  if (topics.length) sections.push({ label: '探索主题', items: topics })
  const struggled = arr(h.conceptsStruggled)
  if (struggled.length) sections.push({ label: '挣扎过概念', items: struggled })
  return sections
})

/** 画像补充展示：当前生效调控（2026-11-23 控制面投影）——运营排障看「系统现在怎么控这个人的课」。
    卡面只留档位，触发语义放 title：把触发条件塞进读数括号会把真正要看的档位淹掉，
    三行 KV 的布局本身已经说明「谁在什么档」；需要排障时悬停看触发条件。
    不堆任何派生标签——镜像推导类字段已随三档退役移除。paceMode/challengeLevelCap/avoid 此前
    页面不可见（同屏不复读检查通过），FSRS 温故负载在「记忆与调度」页签单源展示，这里不重复。 */
const LIVE_CONTROL_ZH: Record<string, string> = {
  recover: '降压恢复',
  steady: '按序推进',
  push: '放开推进'
}
const liveControlRows = computed(() => {
  const rows: ProfileKvRow[] = []
  const cs = (rawDetail.value?.learningControlState || null) as Record<string, unknown> | null
  if (cs) {
    const flags = (cs.controlFlags || null) as Record<string, unknown> | null
    const distressLocked = flags?.distressRecover === true
    const distressAt = typeof flags?.distressRecoverAt === 'string' ? formatTime(flags.distressRecoverAt) : ''
    if (distressLocked) {
      rows.push({
        label: '弃课恢复锁',
        value: distressAt ? `生效中（${distressAt} 触发，72h 内或完成下一节后解除）` : '生效中（72h 内或完成下一节后解除）',
        hint: '近 72h 有主动弃课/崩溃事件：强制 paceMode=recover、难度封顶 low。只影响控制态，不改写分数',
        prior: false,
        derived: true,
      })
    }
    if (typeof cs.paceMode === 'string') {
      const base = LIVE_CONTROL_ZH[cs.paceMode] || String(cs.paceMode)
      rows.push({ label: '节奏模式', value: distressLocked && cs.paceMode === 'recover' ? `${base} · 弃课锁` : base, hint: '课堂推进节奏：疲劳/高负荷时降压恢复，余力充足时放开推进', prior: false, derived: true })
    }
    if (typeof cs.challengeLevelCap === 'string') {
      const capZh: Record<string, string> = { low: '低', medium: '中', high: '高' }
      rows.push({ label: '挑战封顶', value: capZh[cs.challengeLevelCap] || String(cs.challengeLevelCap), hint: '本课挑战难度上限，高疲劳/压力/脆弱概念时封到低', prior: false, derived: true })
    }
    if (typeof cs.conceptLoad === 'string') {
      const clZh: Record<string, string> = { low: '低（少引入新概念，先巩固）', medium: '中', high: '高' }
      rows.push({ label: '概念密度', value: clZh[cs.conceptLoad] || String(cs.conceptLoad), hint: '本课新概念投放密度。low 不等于跳过契约必需 KC', prior: false, derived: true })
    }
    if (typeof cs.checkpointNeed === 'string') {
      const cpZh: Record<string, string> = { high: '高（趋势下滑/多点挣扎）', medium: '中', low: '低（恢复期减考测，契约闸门不受影响）' }
      rows.push({ label: '考测需求', value: cpZh[cs.checkpointNeed] || String(cs.checkpointNeed), hint: '是否主动加检查点。代码闸门的强制出题不受此字段影响', prior: false, derived: true })
    }
    if (typeof cs.reviewPriority === 'string') {
      const rpZh: Record<string, string> = { high: '高', medium: '中', low: '低' }
      rows.push({ label: '巩固优先级', value: rpZh[cs.reviewPriority] || String(cs.reviewPriority), hint: '前置缺口/严重挣扎/失衡时优先巩固，到期队列见「记忆与调度」页签', prior: false, derived: true })
    }
  }
  const avoid = (rawDetail.value?.teachingHints as { avoid?: unknown } | null | undefined)?.avoid
  if (Array.isArray(avoid) && avoid.length) {
    rows.push({ label: '排斥形式', value: avoid.map(String).slice(0, 5).join('、'), hint: '课堂提示词强规则：本轮 reply 必须避免这些教学形式', prior: false, derived: true })
  }
  return rows
})

/** 画像补充展示：课程控制（curriculumControls）——2026-11-23 三档退役
    （taskGranularityLevel / conceptDensityLevel / reviewFrequencyLevel 全仓零功能消费且
    名不副实：课程结构由 CLT 契约 + 体量真值表控制、复习节奏归 FSRS，见后端 types.ts 记账），
    只留 progressionStrategyNote 一行。若运营需要看「现在系统怎么控这个人的课」，
    应投影真正生效的控制面（paceMode / challengeLevelCap / FSRS 温故负载），不是镜像推导。 */
const curriculumRows = computed(() =>
  kvRows((profile.value?.curriculumControls || null) as Record<string, unknown> | null, {
    progressionStrategyNote: '推进策略'
  }, 'curriculumControls', {
    derivedKeys: ['progressionStrategyNote']
  })
)

/** 画像补充展示：派生洞察（derivedInsights）——运营价值：速度/最佳时长/建议方式直接落到干预动作 */
const derivedRows = computed(() => {
  const dv = (profile.value?.derivedInsights || null) as Record<string, unknown> | null
  if (!dv) return [] as ProfileKvRow[]
  const rows = kvRows(dv, {
    learningVelocity: '学习速度',
    optimalSessionLength: '最佳单次时长（分钟）',
    recommendedDifficulty: '推荐难度',
    suggestedApproach: '建议方式'
  }, 'derivedInsights', {
    // suggestedApproach 是规则拼装的文本，不在 sources 里；但只要画像输入有观测，
    // 它就不是「初始默认值」，标「规则推导」才准确（2026-11-09 口径核查）。
    derivedKeys: ['suggestedApproach'],
    derivedFallback: anyProfileSource.value
  })
  const arr = (v: unknown) => (Array.isArray(v) ? v.map(String) : [])
  if (arr(dv.strengths).length) rows.push({ label: '路径内优势', value: arr(dv.strengths).slice(0, 5).join('、'), hint: '当前学习路径里积累的表现，不代表入学前的先备基础；与「先备知识结构」可以同时成立', prior: false })
  if (arr(dv.riskFactors).length) rows.push({ label: '风险因素', value: arr(dv.riskFactors).slice(0, 5).join('、'), hint: '', prior: false })
  return rows
})

/** 叙述洞察分区：后端 narrativeInsights 是带语义字段名的对象（此前 Object.values 展平丢键，
 *  五段长文挤一卡无可读层级）。按业务维度归五组打小标、空字段不渲染（2026-10-11 走查采纳外部评审）。
 *  数组形态（旧快照）回退为无标单组平铺 */
const NARRATIVE_GROUPS: { label: string; keys: string[] }[] = [
  { label: '目标与动机', keys: ['goalNarrative', 'motivationNarrative'] },
  { label: '背景与现状', keys: ['backgroundContextNote'] },
  { label: '时间与自述', keys: ['timeConstraintNote', 'selfAssessmentNote'] },
  { label: '学习偏好', keys: ['contentReceptionPattern', 'practicePreferenceNote'] },
  { label: '卡点与教学适配', keys: ['frictionPatternNote', 'effectiveTeachingPattern', 'supportStyleNote', 'taskGranularityNote'] }
]
const narrativeSections = computed<{ label: string; items: string[] }[]>(() => {
  const sections: { label: string; items: string[] }[] = []
  // 2026-11-11：只用**当前路径**的叙述（后端 pathContext.narrative）；不再回落到全局最近一次
  // 目标对话，否则心理学路径下会摆着奶茶店的「目标与动机」。
  const n = scopedNarrative.value?.narrativeInsights
  if (n) {
    if (Array.isArray(n)) {
      // 叙述正文展示前过一遍兜底清洗（tidyNarrativeText）：历史快照里残留的「。；」句读
      // 连排与裸露等级枚举（intermediate）在这一层修掉，见 learner-profile.ts 注释
      const items = n.map((x) => tidyNarrativeText(String(x))).filter((s) => s.trim())
      if (items.length) sections.push({ label: '', items })
    } else {
      const o = n as Record<string, unknown>
      const val = (k: string) => tidyNarrativeText(o[k] == null ? '' : String(o[k]).trim())
      sections.push(...NARRATIVE_GROUPS.map((g) => ({ label: g.label, items: g.keys.map(val).filter((s) => s) })).filter((g) => g.items.length))
    }
  }
  return sections
})

/** 叙述洞察的最终阅读顺序（2026-12-05 三栏平衡）：
 *  目标与动机 → 背景与现状 → 时间与自述 → 探索主题 → 学习偏好 → 挣扎过概念 → 卡点与教学适配。
 *  「探索主题 / 挣扎过概念」原来整段接在末尾，于是右栏叠两段、中栏「背景与现状」下方留白；
 *  拆开插到中间两段之后后，CSS 多栏按高度均衡分栏时三栏高度接近。
 *  数组形态的旧快照没有语义分组，整段作为一格放在最前，不参与重排。 */
/** 逐条列的分区（课堂主题 / 挣扎概念清单）与前 3 条常显阈值（2026-12-05 折叠历史主题）：
 *  这两组是「清单」不是「叙述」，逐条渲染后条目边界才读得出来；其余分区仍是段落文案。 */
const NARRATIVE_LIST_SECTIONS = new Set(['探索主题', '挣扎过概念'])
const NARRATIVE_LIST_PREVIEW = 3
const narrativeFlowSections = computed<Array<{ key: string; label: string; items: string[] }>>(() => {
  const out: Array<{ key: string; label: string; items: string[] }> = []
  const topics = historyNarrativeSections.value.find((g) => g.label === '探索主题')
  const struggled = historyNarrativeSections.value.find((g) => g.label === '挣扎过概念')
  const placed = new Set<string>()
  const push = (label: string, items?: string[]) => {
    if (!items || !items.length || placed.has(label)) return
    placed.add(label)
    out.push({ key: label, label, items })
  }
  for (const g of narrativeSections.value) {
    push(g.label, g.items)
    if (g.label === '时间与自述') push('探索主题', topics?.items)
    if (g.label === '学习偏好') push('挣扎过概念', struggled?.items)
  }
  // 没有对应锚点（旧快照 / 缺该组）时补在末尾，不静默丢数据
  push('探索主题', topics?.items)
  push('挣扎过概念', struggled?.items)
  return out
})

/** 该路径没有目标对话叙述时的说明：不再拿另一条路径的叙述顶上，也不静默显示空白。 */
const narrativeScopeNotice = computed(() => {
  if (!pathContext.value) return ''
  if (scopedNarrative.value) return ''
  return '当前路径暂无目标对话叙述。叙述洞察只展示该路径自己的目标对话内容，不会混入其他路径的目标与背景。'
})

/** 叙述洞察的出处：这一卡取自**当前路径**的最近一次已完成目标对话，不是跨目标聚合——
 *  同一学习者可有多个互不相干的目标（实测同账号并存「幼师考指南」「AI 教育平台」「和猫沟通」）。
 *  2026-11-11：可见标签补上目标标题；只写日期时读者无法判断这是不是当前路径的那次对话。 */
const narrativeSource = computed(() => {
  const s = (scopedNarrative.value?.narrativeSource || null) as {
    goalTitle?: string
    completedAt?: string | null
    learningPathId?: string | null
  } | null
  return s && s.goalTitle ? s : null
})
const narrativeSourceLabel = computed(() => {
  const s = narrativeSource.value
  if (!s) return '源自最近一次目标对话'
  const title = String(s.goalTitle || '').trim()
  const short = title.length > 16 ? `${title.slice(0, 16)}…` : title
  const stamp = absTime(s.completedAt).slice(0, 10)
  /* 路径范围与出处的可见关系：这一卡只取当前路径自己的目标对话（title 里写明）。
     可见标签补「当前路径」，否则读者会把「源自某目标」读成学习者级聚合。 */
  const scope = pathContext.value ? '当前路径 · ' : ''
  return stamp ? `${scope}源自「${short}」· ${stamp}` : `${scope}源自「${short}」`
})
const narrativeSourceTitle = computed(() => {
  const s = narrativeSource.value
  if (!s) return ''
  const at = s.completedAt ? new Date(s.completedAt) : null
  const pad = (n: number) => String(n).padStart(2, '0')
  const stamp = at && !Number.isNaN(at.getTime())
    ? `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}:${pad(at.getMinutes())}`
    : '完成时间未知'
  return `「${s.goalTitle}」· ${stamp} 完成\n本段只反映当前路径这次目标对话，不是该学习者的全部背景（同一学习者可有多个目标）。`
})

/** 人设字段（认知/偏好/情绪）的采集时点：只在目标对话阶段写入，教学表现不回写。
    2026-11-09 画像链路核查：界面必须能看出这是「哪天的快照」，否则会被读成当前状态。 */
const personaCapturedLabel = computed(() => {
  // 认知/偏好/情绪卡仍是用户级画像（跨路径），采集时点沿用全局 profile；路径叙述的出处由
  // 叙述卡自己的 meta（目标标题 + 日期）表达。
  const raw = profile.value?.personaCapturedAt as string | null | undefined
  if (!raw) return ''
  const at = new Date(raw)
  if (Number.isNaN(at.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  // 可见行只留月-日（年份进 title）：卡头同时还有「灰字 = 初始默认值」，
  // 写全 2026-11-28 会把「认知与偏好」标题挤成两行。
  return `采集于 ${pad(at.getMonth() + 1)}-${pad(at.getDate())}`
})
const personaCapturedTitle = computed(() => {
  const raw = profile.value?.personaCapturedAt as string | null | undefined
  if (!raw) return ''
  const at = new Date(raw)
  if (Number.isNaN(at.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  const full = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`
  return `这组字段在 ${full} 的目标对话阶段采集，之后的教学表现不会回写。界面据此标出采集时点，避免把旧快照读成当前状态。`
})
const cognitiveMeta = computed(() => {
  const parts: string[] = []
  if (anyPrior(cognitiveRows.value, preferenceRows.value)) parts.push(PRIOR_LEGEND)
  if (personaCapturedLabel.value) parts.push(personaCapturedLabel.value)
  return parts.join(' · ')
})
const cognitiveMetaTitle = computed(() => {
  const parts: string[] = []
  if (anyPrior(cognitiveRows.value, preferenceRows.value)) parts.push(PRIOR_FIELD_TITLE)
  if (personaCapturedTitle.value) parts.push(personaCapturedTitle.value)
  return parts.join('\n')
})

/* metricCards 已退役（2026-12-05 六页签去重）：它唯一的消费者是证据页底部
   「学习压力记录」卡里的读数行，那张卡已并入概览右栏「学习状态汇总」。
   那张卡上方 2×2 四格读的就是同一份 latestLoadPoint（同 toDisplayHundred 口径），
   图例也逐条带 0–100 区间说明，再排一行读数属于同一屏写两次。 */

const dynamicRows = computed(() => {
  /* recommendedInteraction 是 {hintTiming, encouragement, challenge} 对象，拆三项展示 */
  const ri = dynamicState.value?.recommendedInteraction
  const riRows: ProfileKvRow[] = []
  if (ri != null) {
    const o = ri as Record<string, unknown>
    /* 互动建议由 personalization.generateInteraction 从画像字段规则推导；没有 metrics 时整段是默认值。
       与其它画像格一致：有观测 → 「规则推导」，无观测 → 「初始默认值」。 */
    const badge = { derived: metricsObserved.value, prior: !metricsObserved.value }
    if (typeof o === 'string') {
      riRows.push({ label: '建议互动', value: zh(o), hint: '', ...badge })
    } else {
      if (o.hintTiming != null && o.hintTiming !== '') riRows.push({ label: '提示时机', value: zh(o.hintTiming), hint: '', ...badge })
      if (o.encouragement != null && o.encouragement !== '') riRows.push({ label: '鼓励方式', value: zh(o.encouragement), hint: '', ...badge })
      if (o.challenge != null && o.challenge !== '') riRows.push({ label: '挑战设计', value: zh(o.challenge), hint: '', ...badge })
    }
  }
  return [
    ...kvRows(dynamicState.value, {
      recentTrend: '近期趋势',
      fatigueRisk: '疲劳风险',
      confidenceTrend: '置信趋势',
      recentSessionQuality: '近期会话质量'
    }, undefined, {
      derivedOverride: metricsObserved.value,
      priorOverride: !metricsObserved.value,
      // `mixed` 在通用词表里是「思维风格=混合型」；会话质量语义应为「一般」。
      valueText: { recentSessionQuality: (v) => ({ strong: '强', mixed: '一般', weak: '弱' } as Record<string, string>)[String(v)] ?? zh(v) }
    }),
    ...kvRows(dynamicState.value, {
      recommendedPacing: '建议节奏'
    }, undefined, {
      derivedOverride: metricsObserved.value,
      priorOverride: !metricsObserved.value
    }),
    ...riRows
  ]
})

/** 卡头一行：账本规模（三档信号在「概念信号」组、反复困惑在第三组各有实体，不再复读进卡头）。
    量与概览同口径同词（「N 个概念」）——同一页两处计数单位不再一个「项」一个「个」。 */
const sigHeadMeta = computed<string | null>(() => {
  // 卡头计数与下面的四档同源：按路径收窄后不能再报全局台账条数（否则四档加总对不上卡头）。
  // 口径（「已进入教学」vs 图谱全量）移到卡头 title，可见行只留读数（2026-11-29 文案重设计）。
  const ledger = conceptBars.value.length
  return ledger ? `${ledger} 个已进入教学` : null
})

/** 信号三档原始数组（globalSignals 三组概念名） */
const signalTiers = computed<Record<'mastered' | 'struggling' | 'fragile', string[]>>(() => {
  const gs = (knowledgeMemory.value as Record<string, unknown> | null)?.globalSignals
  const o = (gs && typeof gs === 'object' ? gs : {}) as Record<string, unknown>
  const arr = (k: string): string[] => {
    const v: unknown = o[k]
    return Array.isArray(v) ? v.map(String) : []
  }
  return { mastered: arr('masteredConcepts'), struggling: arr('strugglingConcepts'), fragile: arr('fragileConcepts') }
})

/** 信号四档（学没学会）：直接复用 conceptBars 的 band（45% / 80% 判据，与图谱、学习端同源）。
 *
 *  名字与图谱四档同源（utils/conceptBands）：键名仍是 mastered/struggling/fragile（点的颜色按它走，
 *  依次对应图谱的 stable/learning/fragile/unknown），但**叫法**不再自造一套——此前这套行叫
 *  「挣扎 / 脆弱 / 未开始」，同页图谱叫「进行中 / 记忆偏弱 / 待学习」，同一批概念两套名字。
 *
 *  2026-11-29 跨 Tab 口径统一：原先四档由后端 globalSignals 三组（非穷尽、55% 卡点线）反推，
 *  台账里 0.79 / 0.70 / 0.62 的三颗概念全被归进「待学习」，而图谱同一批节点按 80% 线显示
 *  「已掌握」或「进行中」，概览结论又是第三套「待巩固」。现在统一从 conceptBars 的 band 计数，
 *  概览结论、本卡四档、概念与证据表、图谱节点四处同档；图谱多出的未教学概念由卡头单独披露。
 *
 *  清单外标签仍单独列 `outside`，不静默丢掉。 */
const signalTierRows = computed(() => {
  const bars = conceptBars.value
  const ledgerSet = new Set(bars.map((b) => b.label.trim()))
  const byBand = (band: ConceptBand) => bars.filter((b) => b.band === band).map((b) => b.label)
  // 清单外标签没有路径归属：按路径收窄时不猜它属于哪条路径，一律不展示（脚注也随之消失）。
  const pathScoped = !!scopePathId.value && ledgerHasSourcePaths.value
  const outside = pathScoped ? [] : [
    ...signalTiers.value.mastered,
    ...signalTiers.value.struggling,
    ...signalTiers.value.fragile
  ].filter((n) => n.trim() && !ledgerSet.has(n.trim()))
  return [
    { key: 'mastered', label: CONCEPT_BAND_LABEL.stable, n: byBand('stable').length, names: byBand('stable') },
    { key: 'struggling', label: CONCEPT_BAND_LABEL.learning, n: byBand('learning').length, names: byBand('learning') },
    { key: 'fragile', label: CONCEPT_BAND_LABEL.fragile, n: byBand('fragile').length, names: byBand('fragile') },
    { key: 'untouched', label: CONCEPT_BAND_LABEL.unknown, n: byBand('unknown').length, names: byBand('unknown') },
    { key: 'outside', label: '不在概念清单', n: outside.length, names: outside }
  ]
})
/* 三组诊断收进单列 Tab（2026-12-03 用户走查）：三列窄栏把每条长诊断折成 2-3 行，
   默认顺序按排查优先级「反复出现 → 被驳基础 → 可复用基础」，一次只展开一组。
   每组默认前 5 条，展开后组内限高内滚。 */
type SigTabKey = 'confusion' | 'blocked' | 'reusable'
const SIG_COL_PREVIEW = 5
const sigTabChoice = ref<SigTabKey | null>(null)
const sigTabExpanded = ref(false)
const sigTabItems = computed<Array<{ key: SigTabKey; label: string; count: number }>>(() => [
  { key: 'confusion', label: '反复出现', count: recurringConfusions.value.length },
  { key: 'blocked', label: '被驳基础', count: foundations.value.blocked.length },
  { key: 'reusable', label: '可复用基础', count: foundations.value.reusable.length },
])
/** 用户没点过时按排查优先级落到第一个有数据的分组；点过之后尊重用户选择（含空组）。 */
const activeSigTab = computed<SigTabKey>(() => {
  if (sigTabChoice.value) return sigTabChoice.value
  if (recurringConfusions.value.length) return 'confusion'
  if (foundations.value.blocked.length) return 'blocked'
  return 'reusable'
})
const activeSigCount = computed(() => sigTabItems.value.find((t) => t.key === activeSigTab.value)?.count ?? 0)
const activeSigList = computed<string[]>(() =>
  activeSigTab.value === 'blocked' ? foundations.value.blocked : foundations.value.reusable
)
function selectSigTab(key: SigTabKey) {
  sigTabChoice.value = key
  sigTabExpanded.value = false
}
function onSigTabKeydown(e: KeyboardEvent) {
  onTabRowKeydown(e, (i) => {
    const key = sigTabItems.value[i]?.key
    if (key) selectSigTab(key)
  })
}
function sigTabSlice<T>(list: T[]): T[] {
  return sigTabExpanded.value ? list : list.slice(0, SIG_COL_PREVIEW)
}
function toggleSigTab() {
  sigTabExpanded.value = !sigTabExpanded.value
}

/** 概念信号脚注：只披露读者需要知道的那一件异常——有标签不在卡头的概念清单里时点名它们
 *  （四档只数清单里的概念，不点名就成了「四档加起来比卡头总数多」的说不清）。
 *  「0 + 1 + 1 + 2 = 4，与卡头对得上」这类加总自检是写代码时的验证手段，不是用户要读的信息，
 *  2026-11-02 P1-6 起不再印出来。 */
const signalTierFoot = computed(() => {
  const outside = signalTierRows.value.find((t) => t.key === 'outside')
  if (!outside || !outside.names.length) return ''
  return `另有 ${outside.n} 个标签不在当前概念清单里、未计入：${outside.names.join('、')}`
})

/* 概念与证据轻表格（2026-12-03）：
   顶部不再铺四色胶囊墙，也不在右下角重复一份概念表——一张 4 列表把「状态 / 掌握度 /
   证据条数」放在同一行，按风险（记忆薄弱 → 证据最少）排序，点「N 条 →」直接筛时间线。 */
const conceptStatusByLabel = computed(() => {
  const map = new Map<string, { key: string; label: string }>()
  for (const t of signalTierRows.value) {
    for (const n of t.names) map.set(n.trim(), { key: t.key, label: t.label })
  }
  return map
})
const conceptEvidenceRows = computed(() => conceptStats.value
  .map((c) => {
    const st = conceptStatusByLabel.value.get(c.label.trim())
    return { ...c, statusKey: st?.key ?? 'untouched', statusLabel: st?.label ?? CONCEPT_BAND_LABEL.unknown }
  })
  .sort((a, b) => {
    const rank = (k: string) => k === 'fragile' ? 0 : k === 'struggling' ? 1 : k === 'untouched' ? 2 : 3
    return rank(a.statusKey) - rank(b.statusKey)
      || a.count - b.count
      || (a.masteryPct ?? 101) - (b.masteryPct ?? 101)
      || a.label.localeCompare(b.label, 'zh')
  }))
const CONCEPT_ROW_PREVIEW = 6
const conceptRowsExpanded = ref(false)
const conceptRowsVisible = computed(() =>
  conceptRowsExpanded.value ? conceptEvidenceRows.value : conceptEvidenceRows.value.slice(0, CONCEPT_ROW_PREVIEW)
)
/** 只有「记忆薄弱」保留警示色；已掌握/进行中/待学习都压成低饱和中性胶囊。 */
function conceptStatusCls(key: string): string {
  if (key === 'fragile') return 'is-fragile'
  if (key === 'mastered') return 'is-mastered'
  if (key === 'struggling') return 'is-learning'
  return ''
}
/** 时间线概念筛选：点概念行的「N 条」或卡头下拉都能改它。 */
const evidenceConcept = ref('')
const evidenceConceptOptions = computed(() => [
  { value: '', label: '全部概念' },
  ...conceptStats.value.map((c) => ({
    value: c.label,
    label: `${c.label} · ${c.masteryPct === null ? '—' : `${c.masteryPct}%`} · ${c.count} 条`
  }))
])
const evidenceFiltered = computed(() => {
  const label = evidenceConcept.value.trim()
  if (!label) return evidence.value
  return evidence.value.filter((e) => e.concepts.some((c) => c.trim() === label))
})
/* 概念台账的累计证据数（跨全部历史）——时间线只列最近一批事件，两个数同屏时
   结论行把台账值一并给出（2026-12-06 计数口径），读者不再以为有一处算错了。 */
const evidenceConceptLedgerCount = computed<number | null>(() => {
  const label = evidenceConcept.value.trim()
  if (!label) return null
  const row = conceptStats.value.find((c) => c.label.trim() === label)
  return row ? row.count : null
})
const evidenceMainEl = ref<HTMLElement | null>(null)
function filterEvidenceByConcept(label: string) {
  evidenceConcept.value = label
  timelineView.value = 'events'
  void nextTick(() => {
    const el = evidenceMainEl.value
    if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'start', behavior: 'smooth' })
  })
}
function clearEvidenceConcept() {
  evidenceConcept.value = ''
}
watch(scopePathId, () => {
  evidenceConcept.value = ''
})

/** 概念台账（原始，用户级快照）。 */
const conceptLedgerRaw = computed<ConceptLedgerItem[]>(() => {
  const gb = (knowledgeMemory.value as Record<string, unknown> | null)?.globalBackground
  const ledger = (gb && typeof gb === 'object' ? (gb as Record<string, unknown>).conceptLedger : undefined)
  return Array.isArray(ledger) ? (ledger as ConceptLedgerItem[]) : []
})
/** 台账是否带路径来源：旧快照没有 sourcePaths——此时不能假装能按路径收窄，
 *  卡头继续写「跨全部路径」，避免把「没筛选」说成「筛过了」。 */
const ledgerHasSourcePaths = computed(() =>
  conceptLedgerRaw.value.some((item) => Array.isArray(item.sourcePaths) && item.sourcePaths.length > 0)
)
/** 当前路径的台账：sourcePaths 命中页级路径才保留（同一概念在两条路径都学过 → 两条都保留）。
 *  未选路径或快照不带来源时返回全量（旧行为）。 */
const conceptLedgerScoped = computed<ConceptLedgerItem[]>(() => {
  const scope = scopePathId.value
  if (!scope || !ledgerHasSourcePaths.value) return conceptLedgerRaw.value
  return conceptLedgerRaw.value.filter((item) => {
    const paths = Array.isArray(item.sourcePaths) ? item.sourcePaths.map(String) : []
    return paths.some((p) => samePathId(p, scope))
  })
})
/** 概念卡（概览「概念掌握」、证据「信号与背景」）的卡头元信息（2026-11-29 文案重设计）：
 *  可见 = 主读数 + 作用域短标；口径解释（为什么和图谱数不一致、旧快照为何不收窄）
 *  全部进 title 悬停，不再把「仅统计… / 不随…收窄 /（已进入教学）」堆进可见行。 */
const conceptScopeMeta = computed(() => {
  if (scopePathId.value && ledgerHasSourcePaths.value) {
    if (scopePathId.value === learnerCurrentPathId.value) return panelScopeNote('current-path').label
    const title = pathOptions.value.find((p) => p.id === scopePathId.value)?.title || ''
    return panelScopeNote('path', { pathTitle: title }).label
  }
  return allPathsScope.value.label
})
const conceptScopeTitle = computed(() => {
  if (scopePathId.value && ledgerHasSourcePaths.value) {
    return '统计方式：只统计已进入教学的概念。知识图谱另含尚未学习的知识组件，因此图谱的概念数会更大。'
  }
  return '说明：旧快照没有路径来源，概念按学习者统计，不随「路径范围」收窄。'
})

/** 概念台账里的概念名（与卡头「N 个概念」同源，保证第四档能与之加总闭合）。
 *  台账缺失（旧快照）时返回空：四档一档也数不到，信号里的标签全部由脚注披露为
 *  「不在当前概念清单里」，重算快照后自然补齐。 */
const conceptLedgerLabels = computed<string[]>(() =>
  conceptLedgerScoped.value
    .map((x) => String(x.label || x.conceptKey || ''))
    .filter(Boolean)
)
/** 教学基础/反复困惑也是概念名清单：按路径收窄时只保留当前路径台账里出现过的名字。
 *  旧快照没有 sourcePaths 时不筛（保持旧行为），卡头也照实写「跨全部路径」。 */
const scopedLabelSet = computed(() => new Set(conceptLedgerLabels.value.map((n) => n.trim())))
function conceptLabelInScope(name: string): boolean {
  if (!scopePathId.value || !ledgerHasSourcePaths.value) return true
  return scopedLabelSet.value.has(name.trim())
}

/** 该路径自己的教学基础/反复困惑（后端 2026-11-11 按证据行 pathId 收窄）：
 *  自由文本名单无法用概念 sourcePaths 过滤，故后端单独给一份；旧快照无此字段时
 *  回落到全局名单 + 概念标签过滤（见 foundations / recurringConfusions）。 */
const scopedBackground = computed(() => {
  const cp = (knowledgeMemory.value as Record<string, unknown> | null)?.currentPath as Record<string, unknown> | undefined
  const sb = cp?.scopedBackground
  return sb && typeof sb === 'object' ? (sb as Record<string, unknown>) : null
})

/** 反复困惑（在哪跌倒）：对话证据提炼的重复误解，概念+复发次数+模式说明 */
const recurringConfusions = computed<{ label: string; count: number; pattern: string }[]>(() => {
  const scoped = scopedBackground.value
  const raw = scoped && Array.isArray(scoped.recurringConfusions)
    ? scoped.recurringConfusions
    : (() => {
        const gb = (knowledgeMemory.value as Record<string, unknown> | null)?.globalBackground
        if (!gb || typeof gb !== 'object') return []
        const rc = (gb as Record<string, unknown>).recurringConfusions
        return Array.isArray(rc) ? rc : []
      })()
  return (raw as Record<string, unknown>[])
    .map((x) => ({
      label: String(x.label || x.conceptKey || ''),
      count: Number(x.count || 0),
      pattern: String(x.pattern || '')
    }))
    // 「反复」至少出现 2 次；旧快照曾把只发生 1 次的误解也塞进来，与组名自相矛盾。
    .filter((x) => x.count >= 2)
    // 旧快照没有 scopedBackground 时，只能按台账标签兜底过滤；新快照已由后端按 pathId 收窄。
    .filter((x) => scoped ? true : conceptLabelInScope(x.label))
})

const foundations = computed<{ reusable: string[]; blocked: string[] }>(() => {
  const scoped = scopedBackground.value
  if (scoped) {
    return {
      reusable: Array.isArray(scoped.reusableFoundations) ? scoped.reusableFoundations.map(String) : [],
      blocked: Array.isArray(scoped.blockedFoundations) ? scoped.blockedFoundations.map(String) : []
    }
  }
  const gb = (knowledgeMemory.value as Record<string, unknown> | null)?.globalBackground
  if (!gb || typeof gb !== 'object') return { reusable: [], blocked: [] }
  const o = gb as Record<string, unknown>
  return {
    reusable: (Array.isArray(o.reusableFoundations) ? o.reusableFoundations.map(String) : [])
      .filter(conceptLabelInScope),
    blocked: (Array.isArray(o.blockedFoundations) ? o.blockedFoundations.map(String) : [])
      .filter(conceptLabelInScope)
  }
})

/** 概览建议行动卡的强调/避免 chips（2026-10-11 走查自画像页签迁入） */

/* ---------- 概念掌握图形化（conceptLedger 单源，旧快照回退三组列表） ---------- */
interface ConceptBar {
  label: string
  tone: ConceptBarTone
  band: ConceptBand
  readiness: string
  risk: string
  riskTone: 'ok' | 'warn' | 'bad'
  evidenceCount: number
}

/** 概念台账的掌握档位（与图谱/学习端共用 45% / 80% 判据）。
 *  台账 masteryScore 的 0 是「无有效信号」哨兵，先归「待学习」，不按 0 分算成记忆偏弱；
 *  其余直接复用 conceptBandOf，保证同一概念在概览、证据、图谱三处同档。 */
function ledgerBandOf(item: ConceptLedgerItem): ConceptBand {
  const score = Number(item.masteryScore)
  if (!Number.isFinite(score) || score <= 0) return 'unknown'
  return conceptBandOf({
    masteryScore: score,
    extractionCount: Number(item.evidenceCount || 0),
    stability: String(item.familiarity || '').toLowerCase()
  })
}
function bandTone(band: ConceptBand): ConceptBarTone {
  return band === 'stable' ? 'ok' : band === 'learning' ? 'warn' : band === 'fragile' ? 'bad' : 'muted'
}

/** 概念台账全量（不再截前 24 条）：概览卡已不铺列表，结论行要按全量报数，
 *  截断会让「共 N 个概念」少报（实测该学习者台账 41 条，截断后只报 24） */
const conceptBars = computed<ConceptBar[]>(() => {
  // 2026-11-11：概念条与卡头一起按页级路径收窄（sourcePaths 命中）；旧快照无来源时退回全量。
  const ledger = conceptLedgerScoped.value
  if (ledger.length) {
    return ledger.map((item) => {
      const band = ledgerBandOf(item)
      return {
        label: String(item.label || item.conceptKey || '未命名概念'),
        band,
        tone: bandTone(band),
        readiness: transferReadinessZh(item.transferReadiness),
        risk: misconceptionRiskZh(item.misconceptionRisk),
        riskTone: (String(item.misconceptionRisk || '').toLowerCase() === 'high' ? 'bad' : String(item.misconceptionRisk || '').toLowerCase() === 'medium' ? 'warn' : 'ok') as ConceptBar['riskTone'],
        evidenceCount: Number(item.evidenceCount || 0)
      }
    })
  }
  // 旧快照回退：无 ledger 时按 mastered/struggling/fragile 三组构建
  const c = d.value?.concepts
  if (!c) return []
  const fallback: ConceptBar[] = []
  for (const label of c.mastered || []) fallback.push({ label, band: 'stable', tone: 'ok', readiness: '可迁移', risk: '低', riskTone: 'ok', evidenceCount: 0 })
  for (const label of c.fragile || []) fallback.push({ label, band: 'fragile', tone: 'warn', readiness: '待巩固', risk: '中', riskTone: 'warn', evidenceCount: 0 })
  for (const label of c.struggling || []) fallback.push({ label, band: 'learning', tone: 'bad', readiness: '不宜迁移', risk: '高', riskTone: 'bad', evidenceCount: 0 })
  return fallback
})

/** 概览结论与证据四档共用的计数：直接取 conceptBars 的 band，
 *  同一批概念在概览结论、概念信号、概念与证据表、图谱统计四处同档。 */
const conceptBandCounts = computed<Record<ConceptBand, number>>(() => {
  const counts: Record<ConceptBand, number> = { stable: 0, learning: 0, fragile: 0, unknown: 0 }
  for (const c of conceptBars.value) counts[c.band]++
  return counts
})
const conceptBandSummary = computed(() => {
  const order: ConceptBand[] = ['stable', 'learning', 'fragile', 'unknown']
  return order
    .filter((band) => conceptBandCounts.value[band] > 0)
    .map((band) => `${conceptBandCounts.value[band]} 个${CONCEPT_BAND_LABEL[band]}`)
    .join('、')
})
/** 概念掌握卡的分段条（2026-11-30）：结论行只有文字，卡片下半截空旷；
 *  按四档计数画一条极简比例条，颜色/顺序与图谱图例、证据四档同源。 */
const conceptBandSegments = computed(() => {
  const order: ConceptBand[] = ['stable', 'learning', 'fragile', 'unknown']
  return order
    .filter((band) => conceptBandCounts.value[band] > 0)
    .map((band) => ({ band, count: conceptBandCounts.value[band] }))
})

/** 图谱节点详情的概念事实索引（概念名 → 可迁移 / 误解风险 / 证据数）。
 *  台账 conceptKey 就是概念名，图节点 label 也是同一份 canonical 概念名，按 label 对得上；
 *  对不上的节点不渲染这三行（不拿别的概念读数顶上）。 */
const conceptFacts = computed<Record<string, MkGraphConceptFacts>>(() => {
  const out: Record<string, MkGraphConceptFacts> = {}
  for (const c of conceptBars.value) {
    const key = c.label.trim().replace(/\s+/g, ' ')
    if (!key) continue
    out[key] = { readiness: c.readiness, risk: c.risk, riskTone: c.riskTone, evidenceCount: c.evidenceCount }
  }
  return out
})

/* ---------- 图谱节点与台账对齐（2026-11-29 跨 Tab 口径统一） ----------
   图谱接口的 masteryScore 来自 memory_traces，画像/概览/证据读的是概念台账，
   同一批概念实测会给出两套读数（图谱四颗 0.85/stable，台账 .88/.79/.62/.70），
   同页于是出现「图谱已掌握 4、证据已掌握 1」。台账是这页三处共用的口径，
   图节点按概念名对齐到台账的 masteryScore；台账没有的概念（尚未进入教学的组成部分）
   保持「待学习」，并在图谱卡头显式报出数量，不再让两处计数互相矛盾。
   台账的 familiarity 只映射 stable/fragile 两档；practiced/seen 不伪造 stability。 */
function graphLabelKey(label: unknown): string {
  return String(label || '').trim().replace(/\s+/g, ' ')
}
const ledgerByLabel = computed(() => {
  const map = new Map<string, ConceptLedgerItem>()
  for (const item of conceptLedgerScoped.value) {
    const key = graphLabelKey(item.label || item.conceptKey)
    if (key) map.set(key, item)
  }
  return map
})
/** 记忆表「掌握度」列与证据 / 图谱同源（2026-12-03 用户跨 Tab 巡检）：
   此前该列直读 memory_traces.masteryScore（FSRS 遗留掌握度，复习后会停在 0.85），
   与同页概念台账的 20-60% 并排出现，同一词两个数。台账有该概念时一律用台账值；
   台账整体缺失（旧快照）才回退 traces，并且表头 tooltip 会说明来源。 */
const ledgerMasteryByLabel = computed(() => {
  const map = new Map<string, number>()
  for (const item of conceptLedgerScoped.value) {
    const key = graphLabelKey(item.label || item.conceptKey)
    const score = Number(item.masteryScore)
    if (key && Number.isFinite(score) && score > 0) map.set(key, score)
  }
  return map
})
/** 台账行 → 图节点的掌握字段（图谱接口自带的读数一律不用，以台账为准）。
 *  台账 score=0 是「无有效信号」哨兵（ledgerBandOf 也按 unknown 处理）：这种行即便
 *  familiarity 写了 fragile 也不能透出 stability——图谱图例按 stability 判档，会把它
 *  从「待学习」挪到「记忆偏弱」。conceptBandOf 还把 extractionCount>0 视为「0 分也是
 *  真测过」，同一行必须一并归零。 */
function ledgerMasteryFields(
  item: ConceptLedgerItem,
  /** 名义上的提取次数：画布节点取图谱接口给的，补出来的节点用台账证据条数兜底 */
  extractionCount = Number(item.evidenceCount || 0)
): Pick<MkGraphNode, 'masteryScore' | 'stability' | 'extractionCount'> {
  const score = Number(item.masteryScore)
  const familiarity = String(item.familiarity || '').toLowerCase()
  const measured = Number.isFinite(score) && score > 0
  return {
    masteryScore: measured ? score : null,
    stability: measured && (familiarity === 'stable' || familiarity === 'fragile') ? familiarity : null,
    extractionCount: measured ? extractionCount : 0
  }
}

/** 图谱接口没画、但台账里已经进入教学的概念（2026-12-05 跨 Tab 口径 P0）。
 *
 *  根因：后端 `buildGraphView` 按当前路径**有效边的端点**收敛节点。路径重跑时
 *  `clearPathEdges` 清掉 path 级边，只留下 `pathId=null` 的跨路径投影边，这些概念就
 *  从图里消失了——但它们明明还在概念台账里上课、有掌握度。实测学习者 123 的
 *  「乡土社会结构」路径：台账 16 条，画布只画了 13 条，缺的 3 条（以结构视角解释现象 /
 *  还原土气的谋生根据 / 按原文核验概念）在 `concept_edges` 里只剩用户级边。
 *  前端按台账补齐成无边节点：概览说「16 个已进入教学」，图谱也必须能数到同一批 16 个。
 *  顺序沿用台账顺序（掌握度高的在前），补齐节点排在画布节点之后，不打断原有拓扑。 */
const graphLedgerOnlyNodes = computed<MkGraphNode[]>(() => {
  const ledger = conceptLedgerScoped.value
  if (!ledger.length) return []
  const drawn = new Set(graphNodes.value.map((n) => graphLabelKey(n.label)))
  const out: MkGraphNode[] = []
  for (const item of ledger) {
    const label = graphLabelKey(item.label || item.conceptKey)
    if (!label || drawn.has(label)) continue
    out.push({
      id: `ledger:${graphLabelKey(item.conceptKey) || label}`,
      label,
      level: 'kc',
      taxonomy: null,
      lastSeenAt: null,
      practice: null,
      ...ledgerMasteryFields(item)
    })
  }
  return out
})

const graphViewNodes = computed<MkGraphNode[]>(() => {
  const map = ledgerByLabel.value
  const drawn = graphNodes.value.map((node) => {
    const item = map.get(graphLabelKey(node.label))
    /* 2026-11-30：台账没有这个节点，它就是「还没进入教学」——不能再把图谱接口
       自带的 masteryScore/stability 原样透出，否则图例会把 20 节点报成「已掌握 15」，
       与台账的 13 个打架。未进入教学 = 未测量，两个字段一律 null。 */
    if (!item) return { ...node, masteryScore: null, stability: null, extractionCount: 0 }
    return { ...node, ...ledgerMasteryFields(item, node.extractionCount ?? 0) }
  })
  return [...drawn, ...graphLedgerOnlyNodes.value]
})
/** 图谱里尚未进入教学台账的概念数（通常是路径的知识组件）；卡头用它解释图谱与概览的计数差 */
const graphOnlyCount = computed(() => {
  if (!graphNodes.value.length) return 0
  const known = ledgerByLabel.value
  return graphNodes.value.filter((n) => !known.has(graphLabelKey(n.label))).length
})
/** 图谱卡头的「已进入教学」数（2026-12-05 跨 Tab 口径统一）：
 *  与概览「概念掌握」卡头、证据「概念与证据」卡头读同一份 `conceptBars`。
 *  此前这里用「图谱节点 − 台账缺失」反算，图谱多挂载的未开讲节点（图谱接口自带、
 *  但台账还没有的概念）被算成已进入，同一路径在概览/证据报 3、图谱报 4。 */
const graphEnteredCount = computed(() => conceptBars.value.length)
/** 卡头要披露的缺口：台账里已进入教学、图谱接口却没画出、由前端补成无边节点的数量。
 *  有值时说明后端图数据缺边（见 graphLedgerOnlyNodes），运维该重物化这条路径。 */
const graphBackfilledCount = computed(() => graphLedgerOnlyNodes.value.length)
const graphCountTitle = computed(() => {
  const parts = ['「已进入教学」与概览、证据同源，只统计已进入教学的清单里的概念。']
  if (graphOnlyCount.value) parts.push(`图谱另含 ${graphOnlyCount.value} 个尚未进入教学的组成部分，不计入掌握档位。`)
  if (graphBackfilledCount.value) {
    parts.push(`其中 ${graphBackfilledCount.value} 个概念图谱接口没有返回连线，已按教学清单补成无关联节点，掌握度仍按清单读数显示。`)
  }
  return parts.join('')
})

/** 台账数值掌握度 → 百分数（无测量依据返回 null，界面显示「—」）。
 *
 *  2026-11-09 真数据核对（隔离实例 6 个虚拟人、10 条台账）：其中 8 条是「0 条证据 + 掌握度 0」——
 *  按数值直渲染会给出 8 个「掌握 0%」，读起来像"测过了、很低"，与事实（这批概念根本没测到）相反。
 *  上游 SSOT（resolveMasteryScore）的 0 是「无有效信号」的哨兵值，与「测出来确实是 0」不可区分；
 *  2026-11-29 跨 Tab 统一：`0` 一律归「待学习」并显示「—」，不再出现同一概念
 *  「图谱待学习、密度 0%」并排的矛盾。有正数掌握度但暂无证据时仍显示（模型推算），
 *  行内 title 会注明「仅供参照」。 */
function masteryPctOf(item: ConceptLedgerItem): number | null {
  const score = Number(item.masteryScore)
  if (!Number.isFinite(score) || score <= 0) return null
  return Math.round(Math.min(1, Math.max(0, score)) * 100)
}

/** 掌握度列的悬停文案：有值但无证据行时说清来源，避免被当成「凭空推算」或「测量结果」（2026-11-11，2026-12-04 修口径）。
 *  「证据」列数的是可核对的证据行（结课/任务完成/蒸馏/教学看板）；掌握度来自业务时间最新的测量信号
 *  （会话看板 / 记忆痕迹），两者不是同一份账——少数情况下会有「有掌握度、证据行 0 条」。 */
function masteryTitle(stat: { masteryPct: number | null; count: number }): string {
  if (stat.masteryPct === null) return '该概念没有可用的掌握度测量'
  if (stat.count === 0) {
    return '掌握度来自该概念最近一次测量信号（会话知识看板或记忆痕迹）；'
      + '证据列统计的是可核对的证据行（结课 / 任务完成 / 课后蒸馏），两者口径不同，短暂为 0 条不代表没有测量'
  }
  return MASTERY_TOOLTIP
}

/** 证据页「概念与证据表」：优先 ledger（evidenceCount），回退 conceptStates（masteryScore 归一化）。
 *  排序：有证据的概念置顶（按条数降序），无证据的沉底折叠，避免 14 行「0 证据」刷屏。
 *
 *  ⚠ 不再截断到 16 条（2026-12-05 口径走查）：这里原有一个 `.slice(0, 16)`，而
 *  概览「概念掌握」卡头用的是 `conceptBars.length`（不截断）。实测有学习者台账 54 条，
 *  于是同一页里概览说「54 个」、证据页「展开全部 N 个概念」却永远到不了 16 以上——
 *  读者会以为证据缺了一大半。折叠本来就是 `.ld-ce__more` 按钮 + CONCEPT_ROW_PREVIEW
 *  负责的事（默认 6 行、可展开），数据层再切一刀只会让「展开全部」名不副实。 */
const conceptStats = computed<{ label: string; count: number; tone: ConceptBarTone; width: number; masteryPct: number | null; lastSeenAt: string | null }[]>(() => {
  const km = knowledgeMemory.value as Record<string, unknown> | null
  // 2026-11-11：与概念信号口径一致，按当前路径的 sourcePaths 收窄。
  const ledger = conceptLedgerScoped.value
  if (ledger.length) {
    const max = Math.max(1, ...ledger.map((i) => Number(i.evidenceCount || 0)))
    return ledger
      .map((item) => ({
        label: String(item.label || item.conceptKey || '未命名概念'),
        count: Number(item.evidenceCount || 0),
        tone: bandTone(ledgerBandOf(item)),
        /* 数值掌握度（2026-11-09 补）：三档 familiarity 看不出「0.9 掉到 0.35」的退化。 */
        masteryPct: masteryPctOf(item),
        /* 2026-12-06：台账带的 lastSeenAt——概念名与右侧状态列之间原本空出 60%，
           补一列「最近证据」既填掉空带，也回答「这条数是什么时候的」。 */
        lastSeenAt: typeof item.lastSeenAt === 'string' && item.lastSeenAt ? item.lastSeenAt : null,
        /* 0 条就画 0 宽：原先给 8% 的「可见性下限」，于是标着「暂无」的四行各挂一小截
           有色条，读起来像"有证据但很少"（2026-11-02 评审 R23）。 */
        width: Number(item.evidenceCount || 0) > 0
          ? Math.max(8, Math.round((Number(item.evidenceCount || 0) / max) * 100))
          : 0
      }))
      .sort((a, b) => (b.count > 0 ? 1 : 0) - (a.count > 0 ? 1 : 0) || b.count - a.count || a.label.localeCompare(b.label, 'zh'))
  }
  const states = (km?.currentPath as Record<string, unknown> | undefined)?.conceptStates
  if (Array.isArray(states) && states.length) {
    const max = Math.max(1, ...(states as { masteryScore?: number }[]).map((s) => Number(s.masteryScore || 0) * 100))
    return (states as { label?: string; masteryScore?: number }[])
      .map((s) => ({
        label: String(s.label || '未命名概念'),
        count: Math.round(Number(s.masteryScore || 0) * 100),
        tone: 'muted' as ConceptBarTone,
        // 老快照回退：0 同样是「无信号」哨兵（与台账口径一致），不显示成「掌握 0%」
        masteryPct: Number(s.masteryScore || 0) > 0 ? Math.round(Number(s.masteryScore) * 100) : null,
        lastSeenAt: null,
        width: Math.max(8, Math.round((Number(s.masteryScore || 0) * 100 / max) * 100))
      }))
  }
  return []
})

const milestoneTasks = computed<{ done: number; total: number } | null>(() => {
  const km = knowledgeMemory.value as Record<string, unknown> | null
  const p = (km?.currentPath as Record<string, unknown> | undefined)?.progress as Record<string, unknown> | undefined
  const total = Number(p?.totalTasksInMilestone || 0)
  const done = Number(p?.completedTasksInMilestone ?? 0)
  return total > 0 ? { done, total } : null
})

/* ---------- 学习压力记录曲线（learning_metrics 真实指标：LSS/LF/LSB 历史趋势） ---------- */
/* 2026-10-31 外部评审 P2-6：新增「近 7 天」档——新学员只有最近两三天数据，42/90 固定跨度
   左侧全空、三条线挤右缘；固定跨度决策不变（B 案），只是补一个短窗档。
   2026-10-31 三轮评审：默认档改「近 7 天」——42 天默认下左侧大片空白的观感不变，
   新档必须成为默认才有意义；看长跨度再点 42/90。 */
const loadRange = ref<7 | 42 | 90>(7)
/** 压力趋势点（含坐标）：直接来自 learning_metrics 历史，无分钟 EWMA 推导 */
type LoadPoint = {
  date: string
  /** 可见的绝对日期（全站 YYYY-MM-DD 口径）；图表轴仍用紧凑的 label */
  dateText: string
  label: string
  lss: number | null
  ktl: number | null
  lf: number | null
  lsb: number | null
}
const loadSeries = computed<LoadPoint[]>(() => {
  const days = loadRange.value
  const fmtKey = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  const map = new Map(loadCurveRaw.value.map((p) => [p.date, p]))
  const hasVal = (p?: { lss: number | null; ktl: number | null; lf: number | null; lsb: number | null }) =>
    !!p && (p.lss != null || p.ktl != null || p.lf != null || p.lsb != null)
  if (!loadCurveRaw.value.some(hasVal)) return []
  /* 42/90 保持固定跨度（2026-10-13 用户拍板「切了没作用」）：x 轴宽度恒等于档位。
     2026-12-01 用户走查：近 7 天只有两天有记录时，左侧 5 天全是空白坐标、折线挤在右缘，
     默认短窗改为贴合「窗口内最早有值日」，有几条数据就画几天；42/90 仍是固定跨度。
     右端锚点 = max(真实今天, 曲线里最新有值日)：跨日模拟下 learning_metrics 的业务日期
     （calculatedAt）可落在真实今天之后，锚在真实今天会把模拟日整条丢出窗口；真实用户不受影响。 */
  let endKey = fmtKey(new Date())
  for (const p of loadCurveRaw.value) {
    if (hasVal(p) && p.date > endKey) endKey = p.date
  }
  const end = new Date(endKey + 'T00:00:00')
  let startOffset = days - 1
  if (days === 7) {
    const cutoff = new Date(end)
    cutoff.setDate(cutoff.getDate() - (days - 1))
    const cutoffKey = fmtKey(cutoff)
    let earliestInWindow = ''
    for (const p of loadCurveRaw.value) {
      if (!hasVal(p) || p.date > endKey || p.date < cutoffKey) continue
      if (!earliestInWindow || p.date < earliestInWindow) earliestInWindow = p.date
    }
    if (earliestInWindow) {
      const diff = Math.round((end.getTime() - new Date(earliestInWindow + 'T00:00:00').getTime()) / 86400000)
      startOffset = Math.max(0, Math.min(days - 1, diff))
    }
  }
  const out: Omit<LoadPoint, 'x' | 'ylss' | 'ylf' | 'ylsb'>[] = []
  for (let i = startOffset; i >= 0; i--) {
    const d = new Date(end)
    d.setDate(d.getDate() - i)
    const key = fmtKey(d)
    const p = map.get(key)
    out.push({
      date: key,
      dateText: key,
      label: `${d.getMonth() + 1}月${d.getDate()}日`,
      lss: p?.lss ?? null,
      ktl: p?.ktl ?? null,
      lf: p?.lf ?? null,
      lsb: p?.lsb ?? null
    })
  }
  return out as LoadPoint[]
})
const hasLoad = computed(() => loadSeries.value.some((p) => p.lss != null || p.ktl != null || p.lf != null || p.lsb != null))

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
  /* 单点窗口没有“折线段”：ECharts 的 pieces visualMap 会在 getVisualGradient 里
     读不到 coord 并抛错（2026-12-10 审计：7 个宽度档均复现）。只有该序列至少 2 个
     有限点时才挂 visualMap；单点继续用 lineStyle/itemStyle 的兜底色。 */
  const hasSegment = (series: Array<number | null>) =>
    series.filter((v) => v != null && Number.isFinite(v)).length >= 2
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
      ...(hasSegment(lss) ? [{ show: false, seriesIndex: 0, dimension: 1, pieces: [
        { lte: 40, color: pal.success }, { gt: 40, lte: 70, color: pal.warn }, { gt: 70, color: pal.danger },
      ] }] : []),
      ...(hasSegment(ktl) ? [{ show: false, seriesIndex: 1, dimension: 1, pieces: [
        { lte: 40, color: pal.success }, { gt: 40, lte: 70, color: pal.warn }, { gt: 70, color: pal.danger },
      ] }] : []),
      ...(hasSegment(lf) ? [{ show: false, seriesIndex: 2, dimension: 1, pieces: [
        { lte: 40, color: pal.success }, { gt: 40, lt: 60, color: pal.warn }, { gte: 60, color: pal.danger },
      ] }] : []),
      ...(hasSegment(lsb) ? [{ show: false, seriesIndex: 3, dimension: 1, pieces: [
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
        lineStyle: { width: 2, color: pal.success },
        itemStyle: { color: pal.success },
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
        lineStyle: { width: 2, color: pal.warn },
        itemStyle: { color: pal.warn },
      },
      {
        name: learnerMetric('lf').label,
        type: 'line',
        data: lf,
        smooth: true,
        symbol: 'circle',
        symbolSize: 4,
        connectNulls: false,
        lineStyle: { width: 2, color: pal.danger },
        itemStyle: { color: pal.danger },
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
        lineStyle: { width: 2, color: pal.danger },
        itemStyle: { color: pal.danger },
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

const loadDisplayDay = computed(() => loadSeries.value[loadSeries.value.length - 1] ?? null)
/** 压力语义：LF 高 = 疲劳高；LSB = KTL-LF，负 = 状态不佳。
 *  2026-11-01 外部评审 P0：阈值原为 LF ≥ 6、LSB ≥ −3——那是**内部 0–10 口径**，
 *  而这条曲线读 learning_metrics（0–100，同一张卡的警戒线就画在 60）。于是 LF=12.3
 *  被标成「高风险」，图上离警戒线还远、上方卡片读数又判「低」——同屏三处三种判据。
 *  这里统一到 0–100 口径（LF 警戒 60、LSB 分档 ±30）。 */
function loadZoneOf(p: LoadPoint): 'fresh' | 'optimal' | 'risk' {
  if (p.lsb == null) return p.lf != null && p.lf >= 60 ? 'risk' : 'optimal'
  if (p.lsb >= 0) return 'fresh'
  if (p.lsb >= -30) return 'optimal'
  return 'risk'
}
const loadZoneCls = (z: 'fresh' | 'optimal' | 'risk') => (z === 'fresh' ? '--fresh' : z === 'optimal' ? '--optimal' : '--risk')

/* 2026-11-01 外部评审 P1：这里原先按档位直接下**指令式**结论（fresh→「状态良好」、
   optimal→「需要休息」、risk→「高风险」），于是 LSB = −7.2（落在 optimal 档）时图上写着
   「需要休息」，而同卡上方写着「疲劳：低（12.3，警戒 ≥ 60）」、底部写着「疲劳风险 低」
   「建议节奏 适中」——同一张卡里前后建议相反。根因是两条判据不同源：本档位只看 LSB
   （学习负荷 − 学习疲劳，绝对量），上方那两处走 ACWR 相对量（lf/ktl，基座未成熟时恒为
   low/moderate）。两套判据各自都对，错在把其中一套的档位写成对另一套的否定。
   现在胶囊只陈述 LSB 轴自己的事实，并把判据差异写进悬停说明。 */
const loadZoneChip = computed(() => {
  const z = loadDisplayDay.value ? loadZoneOf(loadDisplayDay.value) : 'fresh'
  /* 档位词里**不出现「疲劳」**：页头那颗胶囊与「趋势与建议」里的「疲劳风险」都按 ACWR 相对量
     判（实测「疲劳：低」），本胶囊只看 LSB 绝对量，两边同为一种说法时会被读成同屏矛盾——
     这正是评审上一轮报的那条。改成只陈述 LSB 轴自己的方向。 */
  const text = z === 'fresh' ? 'LSB 平衡' : z === 'optimal' ? 'LSB 略偏负' : 'LSB 明显偏负'
  return {
    text,
    cls: loadZoneCls(z),
    title: 'LSB 状态平衡 = 学习负荷 − 学习疲劳，本档位只看这一条轴：≥ 0 平衡、−30 ~ 0 疲劳略偏高、< −30 疲劳明显偏高。'
      + '\n数据源里「疲劳风险 / 建议节奏」两行按相对量（学习疲劳 ÷ 学习负荷）另判，两者判据不同，可以同时出现。'
  }
})

/* ---------- 预测校准（实证命中率） ---------- */
function calHitCls(rate: number | null | undefined): string {
  if (rate == null) return ''
  return rate >= 0.7 ? 'is-good' : rate >= 0.5 ? 'is-mid' : 'is-bad'
}
/** 命中数与分母的悬停说明：两张卡只有标签不同，文案共用一份（同文件复读会被 copy:check R6 拦） */
function calHitTitle(hits: number | null | undefined): string {
  return `命中 ${hits ?? 0} 条 / 已结课 ${predictionCalib.value?.stats.total ?? 0} 条`
}
/** 空桶返回 0 宽：此前兜底 4% 会在「n=0」行画出一截假条，读成「有样本且卡壳率很低」。 */
function calBarWidth(b: { n: number; hardRate: number | null }): string {
  if (!b.n || b.hardRate == null) return '0%'
  return `${Math.min(100, Math.max(0, Math.round(b.hardRate * 100)))}%`
}
/** 期望带：0–30% / 30–60% / 60–100%，用极浅灰块落在轨道上作为校准参照。 */
function calExpectedBandStyle(b: { min: number; max: number }): Record<string, string> {
  return {
    left: `${Math.round(b.min * 100)}%`,
    width: `${Math.round((b.max - b.min) * 100)}%`,
  }
}
/** 实测落点偏离期望带超过 5pp 才标琥珀；样本 < 3 一律中性，不拿 1 条样本判「异常」。 */
function calBucketFillCls(b: { n: number; hardRate: number | null; min: number; max: number }): string {
  if (!b.n || b.hardRate == null || b.n < 3) return 'is-neutral'
  return b.hardRate < b.min - 0.05 || b.hardRate > b.max + 0.05 ? 'is-warn' : 'is-neutral'
}
function calBucketTitle(b: { range: string; n: number; hardRate: number | null; min: number; max: number }): string {
  if (!b.n) return `预测风险 ${b.range}：无已结课样本，不计算实际卡壳率`
  const expected = `${Math.round(b.min * 100)}–${Math.round(b.max * 100)}%`
  const actual = b.hardRate == null ? '未计算' : `${Math.round(b.hardRate * 100)}%`
  return `预测风险 ${b.range}：${b.n} 条已结课样本，实际卡壳 ${actual}，期望卡壳区间 ${expected}`
}
function calOutcomeZh(outcome: string | null | undefined): string {
  if (!outcome) return '待回写'
  return { smooth: '顺畅', struggled: '挣扎', failed: '未完成' }[outcome] || outcome
}
function calOutcomeCls(outcome: string | null | undefined): string {
  if (!outcome) return 'is-pending'
  return outcome === 'smooth' ? 'is-smooth' : 'is-hard'
}
function calToneZh(tone: string | null | undefined): string {
  return { smooth: '平稳', struggle: '谨慎', fatigue: '疲惫' }[String(tone || '')] || '—'
}
function calDepthZh(depth: string | null | undefined): string {
  return { shallow: '浅', standard: '标准', deep: '深入' }[String(depth || '')] || '—'
}
/** 对账判定：高风险预测（≥50%）看「是否不顺畅」，低风险预测看「是否顺畅」。 */
function calVerdict(p: { stallRisk: number; outcome?: string | null }): { label: string; cls: string } {
  if (!p.outcome) return { label: '—', cls: 'is-pending' }
  const predictedHard = p.stallRisk >= 0.5
  const actualHard = p.outcome !== 'smooth'
  if (predictedHard === actualHard) return { label: '命中', cls: 'is-hit' }
  return predictedHard
    ? { label: '高估', cls: 'is-high' }
    : { label: '低估', cls: 'is-low' }
}
function calVerdictZh(p: { stallRisk: number; outcome?: string | null }): string {
  return calVerdict(p).label
}
function calVerdictCls(p: { stallRisk: number; outcome?: string | null }): string {
  return calVerdict(p).cls
}

/* ---------- 概览：学习状态汇总（右栏用户全局区） ----------
   与证据 tab 指标卡同源（dynamicState.metrics / 最新一条 learning_metrics）。
   2026-11-30 左分右总：本卡是跨路径的「总」，固定放右栏顶部；不随页级路径范围切换。
   读数改为 2×2 指标格：大数值 + 档位标签，撤掉单方向进度条——LSB 是差值，
   把 −62.5 画成一根正向长条只会读反。 */
const LSM_BAND_LABEL: Record<LearnerMetricKey, Record<'ok' | 'warn' | 'bad', string>> = {
  lss: { ok: '平稳', warn: '偏高', bad: '高压' },
  ktl: { ok: '顺畅', warn: '累积', bad: '过载' },
  lf: { ok: '轻', warn: '中等', bad: '疲劳' },
  lsb: { ok: '正向', warn: '轻度负向', bad: '负向' }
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
      hint: LEARNER_METRIC_BAND_HUNDRED[key].band
    }
  }
  return [row('lss'), row('ktl'), row('lf'), row('lsb')]
})

/* ---------- 总览：路径卡（原型 2165-2171） ---------- */
/* 路径状态徽章以 learning_paths.status 为准（active→学习中），不再只由任务完成率推导：
   路径已经上过课、但子任务还没有一条被标记完成时 pct=0，旧口径把它推成「未开始」，
   与同屏的路径状态、最近课堂互相打架（2026-11-02 P1-1）。
   路径清单没给出状态（取数失败/该路径不在名下清单）时才回落到完成率推导。
   文案与徽章走 opsShared 的唯一映射（路径域 active 是「学习中」，与会话域的「进行中」不同）。 */
const pathStatus = computed<{ text: string; tone: 'ok' | 'info' | 'bad' | 'muted' }>(() => {
  const p = pathInfo.value
  if (!p) return { text: '未开始', tone: 'muted' }
  const declared = pathOptions.value.find((o) => o.id === p.id)?.status || ''
  if (declared) {
    return {
      text: pathStatusText(declared),
      tone: pathStatusBadge(declared).replace('mk-badge--', '') as 'ok' | 'info' | 'bad' | 'muted'
    }
  }
  if (p.pct >= 100) return { text: '已完成', tone: 'ok' }
  if (p.pct > 0) return { text: '进行中', tone: 'info' }
  return { text: '未开始', tone: 'muted' }
})

/* ---------- 记忆与复习 pane（原型 2178-2183）：复用画像 tab 的 FSRS 单源 memoryTraces ----------
   状态/色调由 retrievability + dueAt 派生（原型 weak/due/stable/learning 四态）；
   「来源」列：后端无出处字段，用 extractionCount/lastSeenAt 近似标注（口径见 title）。 */
/* FSRS 到期三态：timeAgo 对未来时间返回「刚刚」，会把未到期复习项全部渲染成「到期：刚刚」——
   到期语义必须是 逾期/今天/N 天后；绝对时刻走 title。 */
/* 2026-12-05 统一日界（学习状态 → 记忆与调度 走查 P0-2）：
   此前 dueText 用「毫秒差 ≤ 0」判逾期，状态判定用「到期日 == 今天」判今日到期，
   两把尺子不同：本日 00:00 之后、当前时刻之前的到期点，文字读「今天到期」，
   状态却读「待复习」——同一行自相矛盾，还被拆成两个 pills 分档。
   现在两处共用 dayIndexFromToday：按本地日历日比较，今天（含今天已过的时刻）一律「今天到期」。 */
const MS_PER_DAY = 86400000
/** 本地日历日差值：0=今天，负数=过去，正数=未来。用本地 00:00 对齐，避免时分秒干扰分天。 */
function dayIndexFromToday(ts: number | null): number | null {
  if (ts == null || !Number.isFinite(ts)) return null
  const a = new Date(ts)
  const b = new Date()
  const startOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  return Math.round((startOf(a) - startOf(b)) / MS_PER_DAY)
}
function dueText(dueAt: string): string {
  const ts = new Date(dueAt).getTime()
  if (!Number.isFinite(ts)) return '—'
  // 未到今天的时刻（今天 00:00 之前）按天报，今天及以后按「今天到期 / N 天后」报
  const diffMs = ts - Date.now()
  if (diffMs <= 0) {
    const days = Math.floor(Math.abs(diffMs) / MS_PER_DAY)
    return days >= 1 ? `已逾期 ${days} 天` : '今天到期'
  }
  const days = Math.floor(diffMs / MS_PER_DAY)
  return days >= 1 ? `${days} 天后` : '今天到期'
}

/* ---------- 记忆与复习 pane（2026-10-11 深设计）----------
   两处口径修正：
   ① 状态判定保持后端语义（逾期=待复习 / 无痕迹=未初始化 / <50 薄弱 / <80 学习中 / ≥80 稳固），
      但「记忆强度」条的语气改按**数值档**上色（<40 红 / <80 琥珀 / ≥80 绿），不再跟着状态走——
      3% 且逾期原先是琥珀，读数本身该是红的；
   ② 排序显式化：待复习（逾期最久在前）→ 有痕迹未到期（按到期升序）→ 未初始化压尾。
      此前直接透传接口顺序，口径不可读。 */
/** FSRS 状态徽章语义（2026-11-11 走查 P1）：四种状态名此前裸放，读者要靠猜区分
    「稳固」与「未初始化」。徽章悬停给出判据；未初始化用中性灰（不是蓝色「进行中」语义）。 */
const MEM_STATE_HINT: Record<string, string> = {
  due: '已到复习期（含此前回忆过、还没算出记忆强度的点）',
  today: '今天到期但尚未逾期。与「稳固」不同，它需要在今天内完成复习',
  ok: '可提取率 ≥ 80%、掌握度 ≥ 40% 且未到复习期',
  learning: '可提取率 50-79%，仍在形成期',
  weak: '可提取率 < 50%，临近遗忘',
  shaky: '记忆强度够高但掌握度不足 40%：还记得住，但没真正掌握，不能算稳固',
  uninit: '尚无记忆记录（还没有回忆次数），不代表已掌握'
}

/** FSRS 普查表行（供客户端排序取数；其余字段与模板同源） */
interface MemoryRow {
  key: string
  label: string
  mastery: number | null
  masteryTone: 'ok' | 'warn' | 'bad' | undefined
  strength: number | null
  barTone: 'ok' | 'warn' | 'bad' | undefined
  strengthTitle: string
  tone: 'ok' | 'warn' | 'bad' | 'info' | 'muted'
  stateText: string
  stateKey: string
  stateTitle: string
  uninit: boolean
  overdue: boolean
  due: string
  dueAbs: string
  dueTs: number | null
  extract: string
  extractCount: number
  seenAbs: string
}
const memoryPaneRows = computed<MemoryRow[]>(() => {
  const rows = memoryTraces.value.map((t) => {
    const strength = t.retrievability != null ? Math.round(t.retrievability * 100) : null
    /* 掌握度：台账优先（与证据/图谱同源）；台账整体缺失的旧快照才回退 traces 的 FSRS 值 */
    const ledgerKey = graphLabelKey(t.label || t.conceptKey)
    const ledgerMastery = ledgerMasteryByLabel.value.get(ledgerKey)
    const mastery = conceptLedgerScoped.value.length
      ? (ledgerMastery != null ? Math.round(ledgerMastery * 100) : null)
      : (t.masteryScore != null ? Math.round(t.masteryScore * 100) : null)
    const masteryTone: 'ok' | 'warn' | 'bad' | undefined =
      mastery == null ? undefined : mastery < 40 ? 'bad' : mastery < 80 ? 'warn' : 'ok'
    const dueTs = t.dueAt ? new Date(t.dueAt).getTime() : null
    const dueDay = dayIndexFromToday(dueTs)
    const overdue = dueDay != null && dueDay < 0
    /* 「今天到期」= 到期日就是今天，**与当前时刻是否已过无关**（P0-2）：
       同一行不该因为差几个小时就被拆成「待复习 / 今日到期」两档。逾期从「昨天及更早」起算。 */
    const dueToday = dueDay === 0
    /* 无记忆记录（extractionCount=0 且没有 FSRS 稳定性/上次复习）→ 排版期状态没有意义（P0-2）：
       kt-estimate 源会先写一条 dueAt=now 的占位痕迹，把「还没学过」渲染成「今日到期 / 待复习」，
       甚至算出「N 天后」——那是模型预估值，不是这个学习者的复习安排。
       这类行的唯一诚实读数是「未初始化」，到期列也不该给出具体天数。 */
    const neverSeen = strength == null && t.extractionCount === 0
    let state: { text: string; tone: 'ok' | 'warn' | 'bad' | 'info' | 'muted' }
    /* 状态判定顺序（P0-2/P0-3）：
       ① 未初始化优先——没有回忆记录就没有排期，不能判「待复习 / 今日到期」；
       ② 掌握度下限——掌握度 < 40 的概念即便 FSRS 强度很高也不标「稳固」
          （实测掌握度 20% + 强度 93% 挂大绿标，读起来像已掌握）。 */
    if (neverSeen) state = { text: '未初始化', tone: 'muted' }
    else if (overdue) state = { text: '待复习', tone: 'warn' }
    else if (dueToday) state = { text: '今日到期', tone: 'warn' }
    else if (strength == null) state = { text: '未初始化', tone: 'muted' }
    else if (strength < 50) state = { text: '薄弱', tone: 'bad' }
    else if (strength < 80) state = { text: '学习中', tone: 'info' }
    else if (mastery != null && mastery < 40) state = { text: '把握不足', tone: 'warn' }
    else state = { text: '稳固', tone: 'ok' }
    const barTone: 'ok' | 'warn' | 'bad' | undefined =
      strength == null ? undefined : strength < 40 ? 'bad' : strength < 80 ? 'warn' : 'ok'
    /* 强度格 title 带出 FSRS 内部量（后端 stability/difficulty 一直有值但从未消费）。
       2026-11-11（困惑测试 #39）：参数原样直出（1.2931 天 / 9.95293113）且无单位与好坏档，
       运营读不懂。现在取 1-2 位小数并写清量纲与分档（与同页 50/80 分档同源）。 */
    const fsrsBits: string[] = []
    if (strength != null) fsrsBits.push(`可提取率 ${strength}%（现在能想起的概率）`)
    if (t.fsrsStability != null) fsrsBits.push(`稳定性 ${Number(t.fsrsStability).toFixed(1)} 天（记忆衰减到 90% 可提取所需天数）`)
    if (t.fsrsDifficulty != null) fsrsBits.push(`难度 ${Number(t.fsrsDifficulty).toFixed(1)}（1-10，越高越难记）`)
    const strengthTitle = fsrsBits.length
      ? `记忆强度：${fsrsBits.join(' · ')}。分档：≥80 稳固 / 50-79 学习中 / <50 薄弱`
      : '系统尚未算出该知识点的记忆强度'
    const extract = t.extractionCount > 0
      ? `${t.extractionCount} 次${t.lastSeenAt ? ` · 最近 ${timeAgo(t.lastSeenAt)}` : ''}`
      : t.lastSeenAt
        ? `最近 ${timeAgo(t.lastSeenAt)}`
        : '—'
    /* stateKey 必须与上面的判定顺序逐条同序，否则 pills 分档与行内徽章会再次各说一套。 */
    const stateKey = neverSeen
      ? 'uninit'
      : overdue ? 'due'
      : dueToday ? 'today'
      : strength == null ? 'uninit'
      : strength < 50 ? 'weak'
      : strength < 80 ? 'learning'
      : (mastery != null && mastery < 40) ? 'shaky'
      : 'ok'
    return {
      key: t.conceptKey,
      label: t.label || t.conceptKey,
      mastery,
      masteryTone,
      strength,
      barTone,
      strengthTitle,
      tone: state.tone,
      stateText: state.text,
      stateKey,
      stateTitle: MEM_STATE_HINT[stateKey] || '',
      /** 仅「未初始化」压暗（无任何痕迹）；待复习行可能同样没有强度读数，但恰恰最该被看见 */
      uninit: stateKey === 'uninit',
      overdue,
      /* 未初始化行不给到期读数（P0-2）：那条 dueAt 是 kt-estimate 写的占位排期，
         渲染成「4 天后」会让读者以为系统已经为它排好了复习。 */
      due: neverSeen ? '—' : (t.dueAt ? dueText(t.dueAt) : '—'),
      dueAbs: neverSeen ? '' : (t.dueAt ? absTime(t.dueAt) : ''),
      dueTs: neverSeen ? null : (t.dueAt ? new Date(t.dueAt).getTime() : null),
      extract,
      extractCount: t.extractionCount,
      seenAbs: t.lastSeenAt ? absTime(t.lastSeenAt) : ''
    }
  })
  // 2026-11-11：记忆表按页级路径收窄——用概念台账的 sourcePaths（不是 trace.pathId：
  // 那列记的是最后写入的路径，按它切会吞掉另一条路径也学过的概念）。
  // 旧快照没有 sourcePaths 时不筛，卡头继续写「跨全部路径」。
  const scope = scopePathId.value
  if (!scope || !ledgerHasSourcePaths.value) return rows
  return rows.filter((r) => scopedLabelSet.value.has(r.label.trim()))
})
/** 排序档位：待复习 0 / 有痕迹未到期 1 / 未初始化 2；同档按到期升序（无到期压尾） */
const memoryRank = (r: { stateKey: string }) => (r.stateKey === 'due' ? 0 : r.stateKey === 'uninit' ? 2 : 1)
const memorySortedRows = computed(() =>
  [...memoryPaneRows.value].sort((a, b) => {
    const d = memoryRank(a) - memoryRank(b)
    if (d) return d
    if (a.dueTs == null && b.dueTs == null) return a.label.localeCompare(b.label, 'zh-Hans-CN')
    if (a.dueTs == null) return 1
    if (b.dueTs == null) return -1
    return a.dueTs - b.dueTs
  })
)
/* 视角：分档计数从行派生；只有出现的档位才给 chips（+ 全部） */
const memView = ref<'all' | 'due' | 'today' | 'ok' | 'shaky' | 'weak' | 'learning' | 'uninit'>('all')
const MEM_STATE_ORDER: Array<{ key: Exclude<typeof memView.value, 'all'>; label: string; title: string }> = [
  { key: 'due', label: '待复习', title: MEM_STATE_HINT.due },
  { key: 'today', label: '今日到期', title: MEM_STATE_HINT.today },
  { key: 'ok', label: '稳固', title: MEM_STATE_HINT.ok },
  { key: 'shaky', label: '把握不足', title: MEM_STATE_HINT.shaky },
  { key: 'learning', label: '学习中', title: MEM_STATE_HINT.learning },
  { key: 'weak', label: '薄弱', title: MEM_STATE_HINT.weak },
  { key: 'uninit', label: '未初始化', title: MEM_STATE_HINT.uninit }
]
const memViews = computed(() => {
  const counts = new Map<string, number>()
  for (const r of memoryPaneRows.value) counts.set(r.stateKey, (counts.get(r.stateKey) || 0) + 1)
  return [
    { key: 'all' as const, label: '全部', count: memoryPaneRows.value.length, title: '全部有记忆痕迹的知识点' },
    ...MEM_STATE_ORDER.filter((s) => (counts.get(s.key) || 0) > 0).map((s) => ({ ...s, count: counts.get(s.key) as number }))
  ]
})
/* FSRS 普查表排序（2026-10-18 用户走查「这张表也缺排序」）：行集是该学习者的全量痕迹，
   客户端排序诚实且最便宜（useTableSort 适用范围：数据完整的列表）。
   默认不选键 = 保留原有口径序（待复习 → 未到期 → 未初始化）。
   状态档位与上方「视角」pills 同序（MEM_STATE_ORDER：待复习 → 稳固 → 学习中 → 薄弱 →
   未初始化）：同一屏上同一根轴只有一种顺序——pills 按强弱梯子读，列头排序却按需关注度
   排，用户点完列头会以为点错了。 */
const MEM_STATE_RANK: Record<string, number> = { due: 0, today: 1, ok: 2, shaky: 3, learning: 4, weak: 5, uninit: 6 }
const {
  toggle: toggleMemSort,
  sortState: memSortState,
  sortRows: sortMemRows
} = useTableSort<MemoryRow>({
  accessors: {
    concept: (r) => r.label,
    mastery: (r) => r.mastery,
    strength: (r) => r.strength,
    due: (r) => r.dueTs,
    extract: (r) => r.extractCount,
    state: (r) => MEM_STATE_RANK[r.stateKey] ?? 9
  },
  defaultDir: 'asc',
  // 回忆记录首击降序（被回忆最多的先看）；其余列首击升序（最该关注的在前）
  defaultDirOf: { extract: 'desc' }
})
const memoryRowsFiltered = computed(() => {
  const base = memView.value === 'all' ? memorySortedRows.value : memorySortedRows.value.filter((r) => r.stateKey === memView.value)
  return sortMemRows([...base])
})
/** 卡头不再报状态分档（2026-10-23 走查：同一组计数已由工具栏 pills 承担，卡头复读一遍）；
    只留作用域短标。2026-11-29 文案重设计：口径解释（仅统计该路径 / 旧快照按学员统计）
    移进 title 悬停，可见行与概念卡同一款「读数 + 作用域短标」。
    2026-11-01 外部评审 P1 的「可见文案要写明与路径范围无关」针对旧实现（表格确实全局）；
    现表格已按页级路径收窄（c5fb795e），短标 + title 不再自相矛盾。 */
const memMetaText = computed(() => {
  if (scopePathId.value && ledgerHasSourcePaths.value) {
    if (scopePathId.value === learnerCurrentPathId.value) return panelScopeNote('current-path').label
    const title = pathOptions.value.find((p) => p.id === scopePathId.value)?.title || ''
    return panelScopeNote('path', { pathTitle: title }).label
  }
  // 旧快照没有 sourcePaths：如实回到用户级口径，不假装已按路径筛过。
  return allPathsScope.value.label
})
const memMetaTitle = computed(() => {
  /* 2026-12-05 跨 Tab 口径（P0-4）：概览 / 图谱 / 本表读的是三份不同基数的账，
     常态就不相等（实测同一学习者：概念台账 19 / 图谱节点 24 / 记忆痕迹 20），
     但此前没有任何一处说明差异从哪来，读者只能当成「计数打架」。
     这里把三者的口径一次讲清（卡头可见行仍只放作用域短标，不塞长句）。 */
  const convention = '三处概念数常态不相等。概览只数已进入教学的概念清单，'
    + '图谱另含尚未开讲的知识组件，本表按记忆痕迹逐条列。同一概念在不同路径各有一条痕迹，所以本表可能多于清单。'
  if (scopePathId.value && ledgerHasSourcePaths.value) {
    return `${convention} 统计方式：仅统计该路径记忆。其他路径的记录切「路径范围」查看。`
  }
  return `${convention} 说明：旧快照没有路径来源，记忆按学习者统计，不随「路径范围」收窄。`
})

/**
 * 记忆表空态说明（2026-11-29 管理端走查）：表格按页级路径收窄后，空态仍说
 * 「该学习者还没有记忆记录」——实测该学员 2 条记录都在另一条路径上，结论直接说错。
 * 2026-12-05（P0-4）：本页签现在**自己带**路径范围选择器（SCOPE_TABS 已含 memory），
 * 空态直接指向本页右上角的控件，不再让读者绕到「证据」页签去切。
 */
const memoryEmptyDesc = computed(() => {
  const scoped = !!scopePathId.value && ledgerHasSourcePaths.value
  if (!scoped) return '该学习者还没有记忆记录，完成教学回合后自动生成。'
  const otherCount = Math.max(0, memoryTraces.value.length - memoryPaneRows.value.length)
  if (otherCount > 0) {
    return `当前路径暂无记忆记录。该学习者在其他路径还有 ${otherCount} 条记忆记录，切「路径范围」为「全部路径汇总」即可查看。`
  }
  return '当前路径还没有记忆记录，完成该路径的教学回合后自动生成。'
})

const trendText = computed(() => (d.value?.trend === 'up' ? '↗ 上升' : d.value?.trend === 'down' ? '↘ 下降' : '→ 稳定'))
const trendBadge = computed(() => (d.value?.trend === 'up' ? 'mk-badge--ok' : d.value?.trend === 'down' ? 'mk-badge--bad' : 'mk-badge--muted'))
const fatigueBadge = computed(() => (d.value?.fatigue === '高' ? 'mk-badge--bad' : d.value?.fatigue === '中' ? 'mk-badge--warn' : 'mk-badge--ok'))
/** 低置信不渲染成风险色：中性→琥珀「证据不足」提示（与 LearnerCenter 同阈值，见 evidence.ts） */
/* 快照徽章单源（走查 F1-4）：详情响应自带的 freshness 优先（authoritative），
   缺失时退回列表行——列表晚到（深链竞态）时本 computed 随 liveLearners 响应自动重算，
   不再卡死在加载瞬间渲染的「— · 从未」。 */
const snapshotFresh = computed(() => {
  const raw = rawDetail.value
  const model = (raw?.model ?? null) as Record<string, unknown> | null
  const fr = (raw?.freshness ?? model?.freshness ?? null) as { generatedAt?: unknown; confidence?: unknown } | null
  if (fr && (fr.generatedAt || fr.confidence != null)) {
    const conf = fr.confidence == null ? null : Number(fr.confidence)
    return {
      version: conf == null ? '置信未知' : `置信 ${(conf * 100).toFixed(0)}%${evidenceLowConfidence(conf) ? ' · 证据不足' : ''}`,
      generatedAt: fr.generatedAt ? timeAgo(String(fr.generatedAt)) : '从未'
    }
  }
  const id = subPage.value?.id || ''
  const base = id ? liveLearners.value.find((l) => l.userId === id) : undefined
  if (base) {
    return {
      version: base.confidence == null ? '置信未知' : `置信 ${(base.confidence * 100).toFixed(0)}%${evidenceLowConfidence(base.confidence) ? ' · 证据不足' : ''}`,
      generatedAt: timeAgo(base.generatedAt)
    }
  }
  return null
})
const snapshotLabel = computed(() => {
  const f = snapshotFresh.value
  return f ? `${f.version} · ${f.generatedAt}` : `${d.value?.snapshot.version ?? '—'} · ${d.value?.snapshot.generatedAt ?? '从未'}`
})

/** 快照生成时刻（原始 ISO，与 snapshotFresh 同源）：供四读数出处标注（loadCaliber）用 */
const snapshotGeneratedAtIso = computed<string | null>(() => {
  const raw = rawDetail.value
  const model = (raw?.model ?? null) as Record<string, unknown> | null
  const fr = (raw?.freshness ?? model?.freshness ?? null) as { generatedAt?: unknown } | null
  if (fr?.generatedAt) return String(fr.generatedAt)
  const id = subPage.value?.id || ''
  const base = id ? liveLearners.value.find((l) => l.userId === id) : undefined
  return base?.generatedAt ?? null
})

/** 四读数出处（全部路径汇总快照）：与「虚拟学习者档案」页的单次会话快照不同源，数值本就不相等 */
const loadCaliberNote = computed(() => loadCaliber('aggregate', snapshotGeneratedAtIso.value))
/** 悬停补绝对时刻（opsShared 的共享文案只带相对时间；本页统一在 title 里给出 YYYY-MM-DD HH:mm）。 */
const loadCaliberTitle = computed(() => {
  const abs = absTime(snapshotGeneratedAtIso.value)
  return abs ? `${loadCaliberNote.value.title}\n（取样绝对时刻：${abs}）` : loadCaliberNote.value.title
})

/** 虚拟账号互跳：同一实体两个 ID（users.id ↔ virtual_learner_profiles.id）。从 boot 已载入的
 *  全量虚拟档案里按 userId 反查；真人账号无档案 → 不出入口（此前两页互不相通，要知道对方存在
 *  得自己记住两条 URL）。 */
const linkedVirtualProfile = computed(() => {
  const uid = subPage.value?.id
  if (!uid) return null
  return liveVirtuals.value.find((v) => String(v.raw?.userId || '') === uid) || null
})
function openVirtualProfile() {
  const p = linkedVirtualProfile.value
  const uid = subPage.value?.id
  if (!p || !uid) return
  openSubPage('virtual', p.id, { from: { view: 'learner', id: uid, label: d.value?.name } })
}
const snapshotBadge = computed(() =>
  snapshotLabel.value.includes('证据不足') ? 'mk-badge--warn' : 'mk-badge--muted'
)
const snapshotHint = computed(() => {
  const abs = absTime(snapshotGeneratedAtIso.value)
  const base = snapshotLabel.value.includes('证据不足')
    ? '该档案置信度低于 50%，证据不足，建议重算'
    : '档案置信度'
  return abs ? `${base}\n生成于 ${abs}` : base
})

</script>

<style scoped>
.ld { gap: var(--wf-space-4); }
/* 校准明细（2026-10-21）：证据页里的一小块「预测 vs 实际 / 复习 rating / 难度调整」 */
/* 校准记录（2026-12-06 用户走查改表）：原先一行一坨纯文本 + 悬在 1200px 外的时间。
   现在标准表：类型筛选条 + 6 列（类型 / 预测·调整 / 实测·状态 / 偏差判定 / 依据 / 时间），
   行分割线与悬停底由 .mk-table 提供，数字列表头右对齐、tabular-nums。 */
.ld-calib { display: grid; gap: var(--wf-space-2); margin: 10px 0 14px; }
.ld-calib__bar { display: flex; align-items: center; justify-content: space-between; gap: var(--wf-space-3); flex-wrap: wrap; padding: 0 16px; }
.ld-calib__seg { justify-self: start; }
.ld-calib__head { font-size: var(--mk-fs-micro); font-weight: 700; color: var(--mk-faint); }
.ld-calib__scope {
  margin: 0; padding: 0 16px;
  font-size: var(--mk-fs-micro); color: var(--mk-muted);
}
/* 校准表列宽走百分比（2026-12-06 高分屏回看）：原先 132/128/96/92/auto/84 是钉死的 px，
   1280 下刚好，但 4K 画布（管理员宽 3540）里类型列仍是 172px——14–16px 的字放不下，
   概念名被截成省略号，而「依据」列独吞 2923px（84%），又回到单列死黑。
   按 17/12/9/9/45/8 分宽：1280 下与旧值几乎一致（176/124/93/93/466/83），
   2560/4K 随画布同比放大，六列一起长、不再出现某一列独占剩余宽度。 */
.ld-calib__table { width: 100%; table-layout: fixed; }
.ld-calib__col-type { width: 17%; }
.ld-calib__col-value { width: 12%; }
.ld-calib__col-status { width: 9%; }
.ld-calib__col-verdict { width: 9%; }
.ld-calib__col-time { width: 8%; }
.ld-calib__concept {
  display: block; max-width: 100%; margin-top: 2px;
  font-size: var(--mk-fs-micro); font-weight: 400; color: var(--mk-faint);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.ld-calib__value { white-space: nowrap; font-variant-numeric: tabular-nums; }
.ld-calib__value strong { font-weight: 600; color: var(--mk-ink); }
.ld-calib__src { margin-left: 6px; font-size: var(--mk-fs-micro); font-weight: 400; color: var(--mk-faint); }
.ld-calib__status { font-size: var(--mk-fs-micro); font-weight: 600; color: var(--mk-muted); white-space: nowrap; }
.ld-calib__status.is-ok { color: var(--mk-green); }
.ld-calib__status.is-bad { color: var(--mk-red); }
.ld-calib__status.is-muted { color: var(--mk-faint); font-weight: 400; }
/* 偏差判定：吻合走中性灰，低估/高估低饱和琥珀，严重档淡红——只提示，不刷实心块。 */
.ld-calib__verdict {
  display: inline-flex; align-items: center;
  font-size: var(--mk-fs-micro); font-weight: 600;
  color: var(--mk-muted);
  white-space: nowrap;
}
.ld-calib__verdict.is-ok { color: var(--mk-muted); }
.ld-calib__verdict.is-warn { color: var(--mk-amber); }
.ld-calib__verdict.is-bad { color: var(--mk-red); }
/* 依据摘要：默认一行省略，点一下原地展开全文（不再把三层括号塞进一列） */
.ld-calib__basis { min-width: 0; }
.ld-calib__basis-btn {
  display: block; width: 100%; padding: 0; border: 0; background: none;
  font: inherit; color: var(--mk-muted); text-align: left; cursor: pointer;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.ld-calib__basis-btn:hover { color: var(--mk-ink); }
.ld-calib__basis-btn.is-expanded { white-space: normal; overflow-wrap: anywhere; color: var(--mk-ink); cursor: zoom-out; }
.ld-calib__basis-btn:focus-visible { outline: 2px solid var(--mk-blue); outline-offset: 2px; border-radius: var(--mk-radius-xs); }
.ld-calib__time { font-size: var(--mk-fs-micro); color: var(--mk-faint); text-align: right; }
/* 事件列表小节标题（2026-10-31 外部评审 P2-6）：与校准明细同级的小标题，随列表滚动区外常驻 */
.ld-ev-listhead { padding: 0 16px 6px; }
.ld-ev-switch { padding: 10px 16px 4px; }
/* 证据时间线卡（2026-11-09 压缩）：分段切换置顶，列表容器限高内滚。
   2026-11-09 二次走查：原为硬性 440px——8 条事件刚过线就出滚动条，第 5 条被切一半，
   而卡框又被右栏拉高、下方留出半屏空白。改成「只有真的长（>80vh 或 >900px）才内滚」：
   8 条事件（≈800px）在 1080 视口内自然展开，30 条校准明细仍然内滚不铺满整屏；
   配合 .ld-ev-grid 的 align-items: start 取消无意义拉伸。 */
.ld-ev-scroll { max-height: min(80vh, 900px); overflow-y: auto; }
/* 整页骨架（审核 #25）：段间距与真实 hero/statstrip/页签内容一致，避免加载完跳一次 */
.ld-skel { display: grid; gap: var(--wf-space-4); }

/* 状态条已在 2026-10-05（批次五 CM2）收敛为共享 MkStatStrip 的 grid 变体：
   原本地 .statstrip 复刻（18px 数值档/两行换行）整块退役，样式归组件。 */

/* 页头身份区走 .mk-entity（shared.css） */

/* 2026-12-12 窄屏走查：tab 页里放的是宽表（记忆总表 872px）。单列 grid 的隐式轨道
   按 min-content 撑开，卡片跟着长到 873px、被 .mk-page 裁掉，而 .mk-table-scroll
   自身宽度也是 872——横向滚动条永远不出现，右侧列直接消失。轨道必须可收缩。 */
.ld-tabpage { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--wf-space-4); align-content: start; }
.ld-none { margin: 0; padding: 18px 16px; color: var(--mk-faint); font-size: var(--mk-fs-micro); }
.ld-none__hint { display: block; margin-top: 4px; font-size: var(--mk-fs-micro); opacity: 0.9; }
/* 最近会话行已统一为全局原语 MkRowList/MkRow（components/mk），本页不再私有行样式 */

/* 主区双栏（左 2fr 主内容 · 右 1fr 侧栏） */
.ld-grid {
  display: grid;
  grid-template-columns: minmax(0, 2fr) minmax(0, 1fr);
  gap: var(--wf-space-4);
  align-items: start;
}
.ld-col { display: grid; gap: var(--wf-space-4); align-content: start; }
/* 2026-12-02：右栏是「用户全局（总）」区，左栏再长也要跟着视线走——桌面双栏时吸顶。
   单栏堆叠（≤1100）不启用，否则右侧会钉在视口里压住左栏内容。 */
@media (min-width: 1101px) {
  .ld-col--sticky { position: sticky; top: 16px; align-self: start; }
}
/* 画像 tab 栅格（2026-10-11 走查再设计）：上排三张参数卡三列收成等高水平带，
   叙述洞察 .ld-pf-narr 通栏独占一行——长文本不再把同行参数卡拉出半屏空洞。
   不设 align-items:start——同行卡拉伸等高，矮卡不留洞 */
/* 画像首行重排（2026-12-05 首行空洞）：三张参数卡内容量差太远——
   认知与偏好 13 行 / 课程控制 14 行 / 行为基线 7 行。三列等高时最短那张卡内空 206px，
   改 align-items: start 消掉卡内空白，却换来第一行下方 192px 的阶梯缺角（更难看）。
   根因是行为基线那五项的数据源已退役（恒为 —，见 behaviorRows 注释），内容天然只有别人的一半。
   解法：布局改成两列，让两张体量相近的卡（13 / 14 行）并排，短的那张独占一行通栏并在卡内
   恢复双子栏（7 行铺成 4 行高）。
   断点：≤1100 落单列（见下方媒体块）。 */
.ld-pf-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--wf-space-4); }
/* 行为基线通栏 + 卡内双子栏。选择器带 .ld-pf-grid 前缀（0,3,0）才压得过下方
   通用的 `.ld-pf-grid .ld-pf-sub { grid-template-columns: 1fr }` 单栏规则。 */
.ld-pf-grid .ld-pf-behavior { grid-column: 1 / -1; }
.ld-pf-grid .ld-pf-behavior .ld-pf-sub { grid-template-columns: 1fr 1fr; gap: var(--wf-space-3) 0; }
.ld-pf-grid .ld-pf-behavior .ld-pf-sub > div + div { border-left: 1px solid var(--mk-line); padding-left: 18px; }
.ld-pf-narr { grid-column: 1 / -1; }
/* 合并卡内双子组（2026-10-11 走查：六散卡并三卡后的卡内左右分栏）。
   再设计（用户走查「认知特征」子标题）：子组标题升为分区头——细线衬底与卡头同语法，
   字色回前景（此前 0.72 透明度与字段标签混同层）；两子组间加竖分隔线；
   kv 在子组内去自带内边距（左缘与分区头对齐）并放开标签列宽（max-content），
   「平均会话时长（分）」这类带单位标签不再折行 */
.ld-pf-sub { display: grid; grid-template-columns: 1fr 1fr; gap: var(--wf-space-3) 0; align-content: start; padding: 12px 16px 14px; }
.ld-pf-sub > div + div { border-left: 1px solid var(--mk-line); padding-left: 18px; }
/* 1080~2K 三列档：参数卡约 535px 放不下卡内双子栏——纵向堆叠并撤销竖分隔线；
   ≥2000px 宽卡恢复双子栏（见 4K 媒体块） */
.ld-pf-grid .ld-pf-sub { grid-template-columns: 1fr; gap: var(--wf-space-3); }
.ld-pf-grid .ld-pf-sub > div + div { border-left: 0; padding-left: 0; }
.ld-pf-sub__h {
  margin: 0 0 9px;
  padding-bottom: 7px;
  border-bottom: 1px solid var(--mk-line);
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  letter-spacing: 0.06em;
  color: var(--mk-ink);
  opacity: 0.88;
}
/* 互动历史的小作用域：同一张卡里行为基线是用户级、历史已随路径收窄，不能只靠卡头一句话。 */
.ld-pf-sub__scope {
  margin-left: 6px;
  font-weight: 400;
  letter-spacing: 0;
  color: var(--mk-muted);
}
.ld-pf-sub .ld-kv { padding: 0; --kv-label: max-content; }

.ld-progress { padding: 16px; display: grid; gap: var(--wf-space-2); }
.ld-progress strong { font-size: var(--mk-fs-emphasis); }

/* 进度条统一走 .mk-minibar（shared.css）；本类只保留外边距。
   条子与百分比同一行：数字槽用等宽 + 固定最小宽度，两条路径切换时条子右端不抖。 */
.ld-progress__row { display: flex; flex-wrap: wrap; align-items: center; gap: 4px var(--wf-space-2); }
.ld-progress__bar { flex: 1 1 120px; margin: 4px 0; }
.ld-progress__pct { flex: none; min-width: 44px; text-align: right; font-size: var(--mk-fs-micro); color: var(--mk-muted); }
/* 100% 的口径注脚：不抢百分比，贴着数字排在条子右侧；窄屏自然换到下一行 */
.ld-progress__note { font-size: var(--mk-fs-micro); color: var(--mk-faint); white-space: nowrap; }
.ld-progress__task { margin: 0; font-size: var(--mk-fs-micro); color: var(--mk-muted); }

/* ---------- 概览「学习路径」卡片组（2026-11-11 P1） ----------
   一张卡一条路径：状态 + 里程碑 x/y + 任务 x/y + 完成百分比 + 最近活动。
   点击即切页级路径范围；2-3 列自动换行，窄屏回落单列。 */
.ld-pathcards {
  display: grid;
  gap: var(--wf-space-2);
  margin-top: 2px;
  padding: 12px 16px 16px;
  border-top: 1px solid var(--mk-line);
}
.ld-pathcards__head { display: flex; align-items: baseline; justify-content: space-between; gap: var(--wf-space-2); }
.ld-pathcards__actions { display: inline-flex; align-items: baseline; gap: var(--wf-space-2); }
.ld-pathcards__title {
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  letter-spacing: 0.06em;
  color: var(--mk-ink);
  opacity: 0.88;
}
.ld-pathcards__meta { font-size: var(--mk-fs-micro); color: var(--mk-muted); }
/* 4 列等宽：单卡不再被 auto-fit 挤到 6 列（220px 下限 × 26 条 → 单卡过窄、标题折行）。
   默认只渲染前 4 张（PATH_CARD_ROW_LIMIT），正好一行；更多路径由卡头「展开全部」控制。 */
.ld-pathcards__grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: var(--wf-space-3); }
/* 2026-12-09 材质收口：卡内路径卡原为灰底 + 圆角的子块（白卡里的第三层材质），
   改为白底 1px 细线框；hover 仍是唯一的即时底纹。 */
.ld-pathcard {
  display: grid;
  gap: var(--wf-space-1);
  min-width: 0;
  padding: 10px 12px;
  text-align: left;
  font: inherit;
  color: var(--mk-ink);
  background: transparent;
  border: 1px solid var(--mk-line);
  cursor: pointer;
}
.ld-pathcard:hover { background: var(--mk-hover-surface); }
.ld-pathcard:focus-visible { outline: 2px solid var(--mk-blue); outline-offset: 1px; }
/* 2026-11-30：实心蓝框/蓝底只属于「正在查看」的路径；「最近活跃」是浅灰轻标签，
   不再和页级选中态抢同一个视觉信号。 */
.ld-pathcard--selected { background: var(--mk-blue-bg); border-color: var(--mk-blue); }
.ld-pathcard:not(.ld-pathcard--selected) .mk-badge--ok {
  background: transparent;
  padding-inline: 0;
  font-weight: 400;
}
.ld-pathcard__recent {
  flex: none;
  padding: 1px 6px;
  font-size: var(--mk-fs-micro);
  line-height: 1.6;
  color: var(--mk-muted);
  background: var(--mk-surface-2);
  border: 1px solid var(--mk-line);
  border-radius: var(--mk-radius-pill);
}
.ld-pathcard__top { display: flex; align-items: flex-start; justify-content: space-between; gap: var(--wf-space-2); min-width: 0; }
.ld-pathcard__title {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  min-width: 0;
  overflow: hidden;
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.ld-pathcard__badges { display: flex; flex-wrap: wrap; align-items: center; gap: var(--wf-space-1); }
.ld-pathcard__on { font-size: var(--mk-fs-micro); font-weight: 700; color: var(--mk-blue-text); }
.ld-pathcard__stats { display: flex; flex-wrap: wrap; gap: var(--wf-space-1) var(--wf-space-3); font-size: var(--mk-fs-micro); color: var(--mk-muted); }
.ld-pathcard__stats b { color: var(--mk-ink); font-variant-numeric: tabular-nums; }
.ld-pathcard__activity { font-size: var(--mk-fs-micro); color: var(--mk-faint); }

/* 概念掌握卡的分段条：与结论行同 14px 左缘、同卡 `ld-concepts__more` 的底距节奏。 */
.ld-conceptbar {
  display: flex;
  gap: 2px;
  height: 8px;
  margin: 2px 14px 12px;
  overflow: hidden;
  border-radius: var(--mk-radius-pill);
  background: var(--mk-surface-2);
}
.ld-conceptbar__seg { min-width: 6px; }
.ld-conceptbar__seg.is-stable { background: var(--mk-green); }
.ld-conceptbar__seg.is-learning { background: var(--mk-amber); }
.ld-conceptbar__seg.is-fragile { background: var(--mk-red); }
.ld-conceptbar__seg.is-unknown { background: var(--wf-neutral-200); }

/* （.ld-concept / .ld-concept-list 徽章随「建议行动」卡的强调/避免列表一并移除，2026-11-09） */

/* 概念掌握卡的图谱入口：与结论行共用 14px 左缘；卡内最后一个元素由它补底边距 */
.ld-concepts__more { margin: 0 14px 12px; }


/* （.ld-trend* 柱图样式已随「7 天活跃趋势」假卡移除） */
/* 最近动态行（原型 .feedrow 词汇：行间 1px line 分隔 + mono 时间列） */
.ld-sessions { display: grid; }
/* 目标对话小节（2026-12-05 合卡）：与下方事件时间线之间一道细分隔，标题跟卡内小节同档。
   单独成小节而不是混进事件流——目标对话行要保留自己的状态徽章与点击入口。 */
.ld-goalsub { border-bottom: 1px solid var(--mk-line); }
.ld-goalsub__head { display: flex; align-items: baseline; justify-content: space-between; gap: var(--wf-space-3); padding: 10px 16px 2px; }
.ld-goalsub__title { font-size: var(--mk-fs-micro); font-weight: 700; letter-spacing: 0.06em; color: var(--mk-muted); }
.ld-goalsub__meta { font-size: var(--mk-fs-micro); color: var(--mk-faint); }
.ld-session {
  display: flex;
  align-items: center;
  gap: var(--wf-space-3);
  padding: 11px 16px;
  border-bottom: 1px solid var(--mk-line);
}
.ld-session:last-child { border-bottom: none; }
/* 可点行（课堂 / 目标对话并进时间线后）：按钮化要抹平 UA 默认皮肤，再给悬停底色 */
.ld-session--clickable {
  width: 100%;
  border: 0;
  border-bottom: 1px solid var(--mk-line);
  background: transparent;
  font: inherit;
  color: inherit;
  text-align: left;
  cursor: pointer;
}
.ld-session--clickable:hover { background: var(--mk-hover-surface); }
.ld-session--clickable:last-child { border-bottom: none; }
.ld-session__dot { width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0; }
/* 连续同事件折叠计数（2026-10-11 走查）：弱化小字缀在类型名后 */
.ld-session__x { margin-left: 6px; font-size: var(--mk-fs-micro); font-weight: 400; color: var(--mk-muted); }
.ld-session__dot.is-ok { background: var(--mk-green); }
.ld-session__dot.is-warn { background: var(--mk-amber); }
.ld-session__dot.is-bad { background: var(--mk-red); }
.ld-session__dot.is-muted { background: var(--mk-muted); }
.ld-session__main { flex: 1; display: grid; min-width: 0; }
.ld-session__main strong { font-size: var(--mk-fs-micro); font-weight: 600; }
.ld-session__main span { font-size: var(--mk-fs-micro); color: var(--mk-muted); }
.ld-session__time { font-size: var(--mk-fs-micro); color: var(--mk-faint); white-space: nowrap; }

/* 账号事实行（2026-12-05 六页签去重）：原概览右栏「账号信息」卡搬进页头 hero。
   卡里的六项都是账号级静态属性，不随页签/路径范围变；hero 的 #facts 槽承接一排内联 kv。 */
.ld-hero-fact { display: inline-flex; align-items: baseline; gap: var(--wf-space-1); min-width: 0; }
.ld-hero-fact dt { flex: none; color: var(--mk-faint); }
.ld-hero-fact dd { margin: 0; display: inline-flex; align-items: baseline; gap: var(--wf-space-1); min-width: 0; }
.ld-hero-fact dd > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--mk-muted); }
.ld-hero-fact__mono { font-family: var(--mk-mono); }
/* 值 + 复制按钮同一行：值自己省略，按钮不参与压缩（只有邮箱 / 用户 ID 有按钮） */
.ld-copy {
  flex: none;
  /* 桌面命中区：21px 复制文本补 2px 透明内衬到 25px，负外边距抵消，行高不变 */
  padding: 2px;
  margin-block: -2px;
  border: 0;
  background: none;
  color: var(--mk-blue-text);
  font: inherit;
  font-family: var(--font-sans);
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  cursor: pointer;
  border-radius: var(--mk-radius-sm);
}
.ld-copy:hover { text-decoration: underline; }
.ld-copy:focus-visible { outline: 2px solid var(--mk-blue); outline-offset: 2px; }

/* 概念 chip（会话/证据行内；原型 .chip 词汇：胶囊描边、surface 底、muted 字） */
.ld-chips { display: flex; gap: var(--wf-space-1); flex-wrap: wrap; margin-top: 2px; }
.ld-chip {
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  color: var(--mk-muted);
  background: var(--mk-surface);
  border: 1px solid var(--mk-line);
  border-radius: var(--mk-radius-sm);
  padding: 0 8px;
}

/* Tab 通用 */
/* 键值对排版（原型 dl.kv：96px 标签列网格、行间不画线、标签 12px muted、值 body 常规字重）；
   __row 以 display:contents 透传，保持模板结构而网格行为与原型 kv 一致 */
.ld-kv {
  --kv-label: 96px;
  display: grid;
  grid-template-columns: var(--kv-label) minmax(0, 1fr);
  gap: 8px var(--wf-space-3);
  align-items: baseline;
  padding: 14px 16px;
}
.ld-kv__row { display: contents; }
.ld-kv__row span { color: var(--mk-muted); font-size: var(--mk-fs-micro); }
.ld-kv__row strong { font-weight: 400; font-size: var(--mk-fs-body); white-space: pre-wrap; overflow-wrap: anywhere; }
/* 逐格来源标注（2026-11-02 P1-8 → 2026-11-09 改形）：默认值不再逐格挂「初始默认值」胶囊
   （同屏 11 枚把读数淹掉），改为这一格的读数用灰字，卡头统一一句「灰字 = 初始默认值」。
   悬停说明仍在读数格上（title），信息不丢、噪声减半。 */
.ld-kv__val--prior { color: var(--mk-muted); }

/* 「规则推导」标注（2026-11-09 口径）：这一格由已采集数据按固定规则推导，不是直接测量值。
   与「初始默认值」不是一回事——后者已按 develop 的巡检批次改为灰字，不再逐格挂胶囊。 */
.ld-kv__derived { margin-left: 4px; font-size: var(--mk-fs-micro); font-style: normal; color: var(--mk-muted); white-space: nowrap; }

/* 记忆强度 / 掌握度的率值格已收进全站原语 .mk-meter（2026-11-09 收敛）：
   同页「课内温故计划」的记忆强度此前是另一种画法，现两表同一渲染，本地不再自造 meter。 */
/* FSRS 表：未初始化行整行降噪（状态列徽章已说明原因）；逾期到期日琥珀色呼应「待复习」pill。
   2026-12-13 对比度复核：整行 opacity .55 把单元格文字压到 2.3:1，改为文字转 faint（5.07:1）。 */
.ld-memrow--uninit > td { color: var(--mk-faint); }
.ld-due--overdue { color: var(--mk-amber); font-weight: 600; }

/* ---------------- 记忆与调度总表：Quiet UI 收敛（2026-12-05 用户走查 P1） ----------------
   改前三宗噪声：
   ① 掌握度与记忆强度并排各画一条通栏宽色条（绿/蓝/琥珀共两排），整屏是彩虹；
   ② 「知识点」列吃掉剩余宽度，与右侧读数之间裂开一大段纯黑空白；
   ③ 状态列一列实心彩胶囊，色块面积压过读数本身。
   改后：知识点列留上限、读数右对齐等宽；掌握度只保一根 56px 单色微条当强弱锚点，
   记忆强度纯数字；状态退回圆点 + 文字。 */
.ld-memtable { table-layout: fixed; width: 100%; }
/* 概念列设一个实在的上限：table-layout:fixed 下 auto 会把剩余宽度全给这一列，
   1536 视口实测裂出 722px 而文字只有 117px——用户走查的「纯黑空洞」正是它。
   收窄到 300px（中文概念名 10-14 字，13px 下约 130-190px）后，
   多余宽度落在表格右侧，而不再夹在概念与读数之间；超长名省略，悬停 title 看全名。
   2026-12-09 宽屏复核：表格原先封顶 920px，而卡片有 1556px——右侧 636px 死白，
   与下方「课内温故计划」（1120px）右缘也对不齐，整页像都缩在左上角。
   现撤掉上限、铺满卡宽：列宽仍按契约（各列固定），余量按比例摊到各列。 */
.ld-memtable__col-concept { width: 300px; }
.ld-memtable__col-meter { width: 132px; }
.ld-memtable__col-num { width: 76px; }
.ld-memtable__col-due { width: 104px; }
.ld-memtable__col-extract { width: 148px; }
.ld-memtable__col-state { width: 112px; }
/* 知识点列不设 min-width（fixed 布局里它就是弹性列），但必须有上限，
   否则超长概念名会把读数列挤成省略号——上限由列宽契约给，再加一道省略。 */
.ld-memtable__concept { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ld-memtable__mastery, .ld-memtable__num { text-align: right; font-variant-numeric: tabular-nums; }
.ld-memtable__mastery > .ld-metric { width: 100%; }

/* 单色微条 + 右对齐数值（掌握度列；记忆强度列只用 __val 段） */
.ld-metric { display: inline-flex; align-items: center; justify-content: flex-end; gap: var(--wf-space-2); }
.ld-metric__bar {
  flex: 0 0 56px;
  width: 56px;
  height: 4px;
  border-radius: var(--mk-radius-pill);
  background: var(--mk-minibar-bg);
  overflow: hidden;
}
.ld-metric__bar > i {
  display: block;
  height: 100%;
  border-radius: var(--mk-radius-pill);
  /* 微条不再跟着状态上色：低掌握度用红、其余统一中性蓝（单色锚点，不做三色交通灯） */
  background: var(--mk-blue);
  transition: width 0.15s ease;
}
.ld-metric__bar > i[data-tone='bad'] { background: var(--mk-red); }
.ld-metric__val {
  font-style: normal;
  font-weight: 400;
  font-size: var(--mk-admin-fs-body);
  color: var(--mk-ink-soft);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.ld-metric__val--solo { display: inline-block; }
/* 低于警戒值才用克制红字点出；其余保持中性，避免一整列红绿黄的交通灯 */
.ld-metric__val--low { color: var(--mk-red); }

/* 状态：圆点 + 文字（中性灰 / 轻琥珀 / 暗灰），不再用实心彩胶囊 */
.ld-state {
  display: inline-flex;
  align-items: center;
  gap: var(--wf-space-1);
  font-size: var(--mk-admin-fs-body);
  color: var(--mk-ink-soft);
  white-space: nowrap;
}
.ld-state__dot {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--mk-faint);
}
.ld-state[data-tone='ok'] { color: var(--mk-muted); }
.ld-state[data-tone='ok'] .ld-state__dot { background: var(--mk-faint); }
.ld-state[data-tone='warn'] .ld-state__dot { background: var(--mk-amber); }
.ld-state[data-tone='bad'] .ld-state__dot { background: var(--mk-red); }
.ld-state[data-tone='bad'] { color: var(--mk-red); }
.ld-state[data-tone='muted'] { color: var(--mk-faint); }
.ld-state[data-tone='muted'] .ld-state__dot { background: transparent; border: 1px solid var(--mk-faint); }

/* 学习状态汇总（2026-11-30 左分右总）：2×2 指标格。
   原「label / track / val」三列条形已撤——LSB 是差值，负数画成正向条会读反；
   改为大数值 + 档位标签，四格同尺、同屏可扫读。
   2026-12-09 材质收口：四格原为灰底 + 圆角 + 四边框的子块（白卡里的第三层材质）。
   改为矩阵内部 1px 分隔线：gap 归零、只画 border-top / border-left，首行去上边、
   首列去左边，相邻单元不会叠成 2px；单元自身无底色、无圆角、无外框。 */
.ld-lsm { padding: 14px 16px; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0; }
.ld-lsm__cell {
  display: grid;
  gap: var(--wf-space-1);
  min-width: 0;
  padding: 10px 12px;
  border-top: 1px solid var(--mk-line);
  border-left: 1px solid var(--mk-line);
}
.ld-lsm__cell:nth-child(-n + 2) { border-top: 0; }
.ld-lsm__cell:nth-child(odd) { border-left: 0; }
.ld-lsm__cell-head { display: flex; align-items: center; justify-content: space-between; gap: var(--wf-space-1); min-width: 0; }
.ld-lsm__label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--mk-fs-micro); color: var(--mk-muted); }
.ld-lsm__band { flex: none; font-size: var(--mk-fs-micro); line-height: 1; color: var(--mk-faint); }
.ld-lsm__val { font-size: var(--mk-fs-display); line-height: 1.1; font-weight: 700; font-variant-numeric: tabular-nums; }
/* 正常态不上色，只有异常才提亮；LSB 的「负向」同样走红/琥珀，不靠条形方向 */
.ld-lsm__cell[data-tone='bad'] .ld-lsm__val,
.ld-lsm__cell[data-tone='bad'] .ld-lsm__band { color: var(--mk-red); }
.ld-lsm__cell[data-tone='warn'] .ld-lsm__band { color: var(--mk-amber); }
/* 缺观测空态（2026-11-11 困惑测试 #11）：横跨两列 */
.ld-lsm__empty { grid-column: 1 / -1; margin: 2px 0 0; font-size: var(--mk-fs-micro); line-height: 1.6; color: var(--mk-muted); }
/* 四线趋势（2026-12-05 从证据页底部迁入）：独立成卡后只是一层内衬 + 图例间距。
   卡头右组已由 .mk-card__head 的 flex 排布承接区间胶囊与区间状态标。 */
.ld-lsm__trend-body { display: grid; gap: var(--wf-space-2); padding: 4px 16px 14px; }
/* 卡头小问号：18px 圆圈，默认只是一颗灰点，点开后列出四行参考带。
   ⚠ 卡是 overflow:clip（粘性表头需要），弹层必须落在卡内：右贴齐、宽 360 时
   四行各单行、总高低卡高，1280 实测不裁。 */
.ld-lsm__help { position: relative; display: inline-flex; }
.ld-lsm__help-btn {
  cursor: pointer;
  list-style: none;
  position: relative;
  display: inline-grid;
  place-items: center;
  /* 桌面命中区：18px 圆圈补 3px 内衬到 24px，负外边距抵消布局；
     边框挪到 ::before，视觉圆圈仍是 18px */
  width: 18px;
  height: 18px;
  padding: 3px;
  margin: -3px;
  box-sizing: content-box;
  border: 0;
  color: var(--mk-faint);
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  line-height: 1;
}
.ld-lsm__help-btn::before {
  content: '';
  position: absolute;
  inset: 3px;
  border: 1px solid var(--mk-line);
  border-radius: 50%;
}
.ld-lsm__help-btn::-webkit-details-marker { display: none; }
.ld-lsm__help-btn:hover { color: var(--mk-blue-text); }
.ld-lsm__help-btn:hover::before { border-color: var(--mk-blue-text); }
.ld-lsm__help[open] .ld-lsm__help-btn { color: var(--mk-blue-text); }
.ld-lsm__help[open] .ld-lsm__help-btn::before { border-color: var(--mk-blue-text); }
.ld-lsm__help-pop {
  position: absolute;
  right: 0;
  top: calc(100% + 6px);
  z-index: var(--mk-z-menu);
  width: min(360px, calc(100vw - 48px));
  margin: 0;
  padding: 10px 12px;
  list-style: none;
  display: grid;
  gap: var(--wf-space-1);
  background: var(--mk-surface);
  border: 1px solid var(--mk-line);
  border-radius: var(--mk-radius-lg);
  box-shadow: var(--mk-shadow-pop);
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
  line-height: 1.5;
}
.ld-lsm__help-pop b { color: var(--mk-ink); font-weight: 700; }

/* 学习路径卡栅格样式已随「学习路径」页签撤销（审核 #22，2026-10-06）：
   里程碑分母 / 路径状态徽章并入概览「当前进度」卡，下钻入口沿用卡头「查看路径结构 →」。 */

/* 表格 pane（教学会话 / 记忆与复习）：行可点击 + 等宽列 */
.ld-pane-row { cursor: pointer; }
/* 课堂 ID 列已撤（2026-12-05 走查 P0）：142px 的等宽短 ID 把「课堂」列压到 257px、
   任务标题整列 `…`。ID 是纯排查用的机器串，改由抽屉副标题承载（可复制），
   列表只留这一行读得懂的内容。
   撤列腾出的宽度必须显式分给「课堂」——auto 布局把余量按内容摊，实测 1280 下 8 列
   刚好铺满、课堂列仍只有 248px。改 fixed + 逐列定宽（与平台「教学会话」页同一做法）：
   课堂吃掉全部余量，其余列按各自内容给够，不再互相挤压。 */
#ld-panel-sessions table { table-layout: fixed; min-width: 900px; }
#ld-panel-sessions thead th:nth-child(2) { width: 96px; }
#ld-panel-sessions thead th:nth-child(3) { width: 140px; }
#ld-panel-sessions thead th:nth-child(4) { width: 80px; }
#ld-panel-sessions thead th:nth-child(5) { width: 76px; }
/* 互动列 104 → 140：主行 `1 小时 42 分` 约 86px；副行 `13 回合 · 知识 3 点` 实测
   102px，加两侧内衬 32px 至少要 134px——132px 仍会把它截成「13 回合 · 知识…」。 */
#ld-panel-sessions thead th:nth-child(6) { width: 140px; }
#ld-panel-sessions thead th:nth-child(7) { width: 148px; }
/* 时间列 64 → 76（2026-12-05 走查）：`12 天前` 在 64px 里差一个字的宽度，
   Chromium 把「5 天」与「前」折成两行、整列被拉到两行高。这里靠加宽解决，
   不再对 td 覆写 nowrap——那张表是 fixed 布局，整表 nowrap 会把「课堂」主列的
   长标题硬切掉（见表级修饰类 .mk-table--nowrap 的适用前提）。 */
#ld-panel-sessions thead th:nth-child(8) { width: 76px; }
/* 主行宽度上限（--mk-cell-main-max 300/340px）是给自动布局的通用表设的保险丝；
   本表已改 fixed、课堂列拿到 295–904px，再套 300px 上限等于撤列白撤——
   标题仍断在 300px 处。列宽已经定死，这里放开上限跟着列宽走。 */
#ld-panel-sessions .mk-cell-main strong { max-width: 100%; }
/* 表头筛选工具栏（会话页签的视角/阶段、记忆页签的复习状态共用一套形态）：
   两组 chips 同排、以竖分隔线分域；默认档（有效 / 全部）把噪声挡在默认视野外。
   下内边距不可省：实测 0 间距时胶囊底边与表头上边线贴合（用户走查「和下面重叠了」），
   给 12px 与区块节奏一致 */
.ld-filtbar { display: flex; flex-wrap: wrap; align-items: center; gap: var(--wf-space-1) 14px; padding: 12px 16px; }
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
/* 表格不做全出血：末行底边此前贴死卡底（实测仅剩 1px 边框），补 12px 收尾（同卡头下节奏） */
#ld-panel-sessions .mk-table-scroll,
#ld-panel-memory .mk-table-scroll { padding-bottom: 12px; }
.ld-filtbar__grp { display: flex; flex-wrap: wrap; gap: var(--wf-space-1); }
.ld-filtbar__grp + .ld-filtbar__grp { padding-left: 14px; border-left: 1px solid var(--mk-line); }
/* 会话身份真按钮（审核 #20 键盘可达）：mk-cell-main strong 的截断对 inline-block 按钮不生效，
   故按钮自带 block + 省略号，hover 用链接蓝（同 mk-link 语义，但不吃全局下划线） */
.ld-topic-btn {
  display: block;
  max-width: 100%;
  padding: 0;
  border: 0;
  background: none;
  color: inherit;
  font: inherit;
  font-weight: 600;
  text-align: left;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
}
.ld-topic-btn:hover { color: var(--mk-blue-text); }
/* 互动列：时长主值 + 副行（回合 · 知识点）——档位与平台页同阈值（<60s 秒退弱化 / ≥1500s 长时琥珀） */
.ld-ia { display: grid; gap: 1px; min-width: 0; }
.ld-ia__dur { font-size: var(--mk-fs-micro); font-weight: 600; font-variant-numeric: tabular-nums; }
.ld-ia__dur--long { color: var(--mk-amber); }
/* 进度列：任务 x/y + minibar（口径与平台页共享 statusText.sessionProgress*） */
.ld-prog { display: inline-flex; align-items: center; gap: var(--wf-space-1); }
.ld-prog__num { font-size: var(--mk-fs-micro); white-space: nowrap; }
.ld-prog__bar { width: 56px; }
/* 产物列的建议徽章：截断必须落在**内层 span**（平台页 .ts-adv-badge__txt 同法）——
   加在徽章本体上时 overflow 会先吃掉圆角内边距，长标题还会把末字竖切（用户走查
   「pill 字体尾部被压缩」）；内层截断则只会出干净省略号，徽章 padding 始终完整。
   横向内边距抬到 10px（.mk-badge 默认 7）：CJK 字形墨迹左右各外扩 1px（侧边距），
   10 字标题会占满胶囊约 88% 宽度，实测末字墨迹离帽仅 6px → 观感「尾巴贴帽」。
   选择器带 #ld-panel-sessions 前缀以抬高优先级，压过页内通用徽章内边距规则 */
#ld-panel-sessions .ld-adv { margin-left: 4px; max-width: 168px; padding-inline: 10px; }
.ld-adv__txt { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* 完整总结退成纯文本（2026-12-05 教学会话列降噪）：一屏 15 行里 12 行同值，
   绿徽章连排就把常态画成了成就。字号/颜色取 .ld-sub 一档，只剩一个词在那里占位。 */
.ld-sess-out__ok { color: var(--mk-muted); font-size: var(--mk-fs-micro); white-space: nowrap; }
/* .ld-mono 已随「课堂 ID」列撤出删除（2026-12-05）：唯一使用者是那一列，等宽样式
   现在挂在抽屉副标题的 code 里（LearnerSessionPreviewDrawer 自带）。 */
.ld-sub { color: var(--mk-muted); font-size: var(--mk-fs-micro); }
.ld-strong { font-weight: 600; }

/* 操作记录 feed（原型 .feed/.feedrow 297-304：62px mono 时间列 + 动作/详情） */

/* 学习压力曲线卡头部当前读数行（2026-10-11 自页宽 KPI 横排合流）：四格 mini hit，
   语气色沿用 is-good/is-bad（与预测校准 hit 同词汇），口径进 title */
/* 读数行来源标注（2026-11-01 外部评审 P1 收尾）：本行是当前快照，下方带日期的是当日记录。
   2026-11-29 移到卡头与标题同排，不再占 4 列栅格中的一格。 */
.ld-load__hits {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: var(--wf-space-2);
  padding: 12px 14px 0;
}
.ld-load__hit { display: grid; gap: 2px; min-width: 0; }
.ld-load__hit span { font-size: var(--mk-fs-micro); color: var(--mk-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ld-load__hit strong { font-size: var(--mk-fs-emphasis); font-variant-numeric: tabular-nums; color: var(--mk-ink); }
.ld-load__hit span { display: inline-flex; align-items: center; }

.ld-insights { padding: 12px 16px; display: grid; gap: var(--wf-space-2); }
/* 路径作用域说明（2026-11-11）：该路径没有目标对话叙述时的可见说明。
   用行内提示条而不是空态卡：同一张卡里还有该路径的探索主题/挣扎概念。 */
.ld-narr-scope {
  margin: 12px 16px 0; padding: 8px 10px;
  border-left: 3px solid var(--mk-amber);
  background: var(--mk-surface-2);
  border-radius: var(--mk-radius-sm);
  font-size: var(--mk-fs-micro); color: var(--mk-muted); line-height: 1.6;
}
.ld-insights p { margin: 0; font-size: var(--mk-fs-micro); color: var(--mk-muted); line-height: 1.7; }
/* 通栏叙述卡：语义分区 + 多栏文本流（栏内行长维持可扫读宽度）；分区不跨栏断开；
   ≤1100px 回退单栏（见窄屏媒体块），≥2000px 升三栏（见 4K 媒体块） */
.ld-insights--cols { display: block; columns: 2; column-gap: var(--wf-space-8); padding-top: 14px; }
.ld-insights__sec { break-inside: avoid; display: grid; gap: var(--wf-space-2); margin-bottom: 14px; }
.ld-insights__sec:last-child { margin-bottom: 0; }
.ld-insights__h { margin: 0 0 2px; font-size: var(--mk-fs-micro); font-weight: 700; letter-spacing: 0.06em; color: var(--mk-ink); opacity: 0.88; }
/* 历史主题 / 挣扎概念逐条列（2026-12-05 折叠）：清单要能逐条扫，顿号连排成一段时
   条目边界全靠「、」，8 条会在通栏卡里糊成 177 字的一团。折起部分默认收起。 */
.ld-insights__list { margin: 0; padding-left: 18px; display: grid; gap: 3px; }
.ld-insights__list li { font-size: var(--mk-fs-micro); color: var(--mk-muted); line-height: 1.6; overflow-wrap: anywhere; }
.ld-insights__more > summary {
  margin-top: 4px;
  cursor: pointer;
  font-size: var(--mk-fs-micro);
  color: var(--mk-blue-text);
  list-style: none;
}
.ld-insights__more > summary::-webkit-details-marker { display: none; }
.ld-insights__more[open] > summary { margin-bottom: 4px; }
/* 开合两态文案：默认只露「展开其余 N 条」，展开后换成「收起」 */
.ld-insights__more .ld-more-open { display: none; }
.ld-insights__more[open] .ld-more-closed { display: none; }
.ld-insights__more[open] .ld-more-open { display: inline; }

/* 概念信号与背景（证据页签）：三档分段占比条 + 基础清单（清单式降噪，外部评审采纳项） */
.ld-sigbody { padding: 14px 16px 16px; display: grid; gap: var(--wf-space-4); }
/* 三组常驻（2026-10-11 用户走查：撤堆条与折叠）——组标题沿用分区头语法（细线衬底） */
.ld-sig-sec { display: grid; gap: var(--wf-space-2); }
/* 概念与证据轻表格（2026-12-03）：四列一行读完，取代顶部四色胶囊墙；
   默认 6 条、按风险排序，证据数可点下钻。 */
.ld-ce { display: grid; gap: var(--wf-space-2); }
.ld-ce__head { display: flex; align-items: baseline; justify-content: space-between; gap: var(--wf-space-3); }
.ld-ce__title { font-size: var(--mk-fs-micro); font-weight: 700; letter-spacing: 0.06em; color: var(--mk-ink); }
.ld-ce__note { font-size: var(--mk-fs-micro); color: var(--mk-muted); }
/* 表格与容器同宽（2026-12-05 走查）：此前锁 1120px 上限，宽屏下表头只铺到容器
   约 3/4、右侧空出一条空白带，与卡头右端的提示文字错位。现在概念列吃剩余宽度，
   三列读数定宽，任何视口都铺满且右缘与卡头对齐。
   2026-12-06：概念列原吃满剩余宽度，宽屏下概念名与状态列之间空出 60% 死黑；
   补一列「最近证据」（台账 lastSeenAt）并把列宽按内容重排：概念 26%（够最长概念名）→
   最近证据 15% → 状态 18% → 掌握度 16% → 证据 25%（右对齐，贴住表右缘），
   读数不再被甩到最右，空带也不会全堆在概念与状态之间。 */
.ld-ce__table { margin: 0; width: 100%; --mk-list-row-h: 40px; }
@media (min-width: 900px) {
  .ld-ce__table { table-layout: fixed; }
  .ld-ce__table th:nth-child(1) { width: 26%; }
  .ld-ce__table th:nth-child(2) { width: 15%; }
  .ld-ce__table th:nth-child(3) { width: 18%; }
  .ld-ce__table th:nth-child(4) { width: 16%; }
  .ld-ce__table th:nth-child(5) { width: 25%; }
}
.ld-ce__time { font-size: var(--mk-fs-micro); color: var(--mk-muted); white-space: nowrap; }
.ld-ce__ev { font-size: var(--mk-fs-micro); font-variant-numeric: tabular-nums; white-space: nowrap; }
.ld-ce__more { justify-self: start; font-size: var(--mk-fs-micro); }
/* 状态胶囊：只有「记忆薄弱」保留警示色，其余压成低饱和中性底（2026-12-03）。 */
.ld-cstatus {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border-radius: var(--mk-radius-pill);
  background: color-mix(in srgb, var(--mk-ink) 6%, transparent);
  color: var(--mk-muted);
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  line-height: 1.6;
  white-space: nowrap;
}
.ld-cstatus.is-mastered { background: color-mix(in srgb, var(--mk-green) 10%, transparent); }
.ld-cstatus.is-learning { background: color-mix(in srgb, var(--mk-blue) 8%, transparent); }
/* 2026-12-06 降噪：「记忆脆弱」原是一块实心琥珀底，与时间线里三颗高饱和实心标一起抢视线。
   现在与信号徽章同语言——圆点 + 文字，色只落在 6px 点上。 */
.ld-cstatus.is-fragile { background: none; color: var(--mk-amber); padding: 0; gap: 5px; }
.ld-cstatus.is-fragile::before { content: ''; width: 6px; height: 6px; border-radius: 50%; background: currentColor; flex: none; }
/* 单列诊断 Tab：一次只展开一组，默认前 5 条；展开后组内限高内滚。
   2026-12-09 降噪：这三组只在「概念信号与背景」卡内（概念表下方），原 .mk-seg 的
   灰底胶囊槽在白卡里叠出「灰页 → 白卡 → 灰子块」第三层。改下划线式页签：
   一条 1px 底线即本分区唯一分隔线（与卡头同一档发丝线），选中项 2px 下划线，
   不再有外框、圆角块或第二层灰底。 */
.ld-sig-block { display: grid; gap: var(--wf-space-2); }
.ld-sig-tabs {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 0 18px;
  border-bottom: 1px solid var(--mk-line);
}
.ld-sig-tab {
  border: 0;
  background: transparent;
  margin-bottom: -1px;
  padding: 6px 0 7px;
  border-bottom: 2px solid transparent;
  font: inherit;
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  color: var(--mk-muted);
  white-space: nowrap;
  cursor: pointer;
  transition: color 0.14s ease, border-color 0.14s ease;
}
.ld-sig-tab:hover { color: var(--mk-ink); }
.ld-sig-tab[aria-selected='true'] {
  color: var(--mk-blue-text);
  border-bottom-color: var(--mk-blue);
}
.ld-sig-tab:focus-visible { outline: 2px solid var(--mk-blue); outline-offset: 2px; }
.ld-sig-list { max-height: none; overflow: visible; padding-right: 6px; }
.ld-sig-list--expanded { max-height: 300px; overflow-y: auto; }
.ld-sig-list__more { justify-self: start; font-size: var(--mk-fs-micro); }
.ld-sig-empty--inline { margin: 0; }
.ld-sig-list::-webkit-scrollbar { width: 4px; }
.ld-sig-list::-webkit-scrollbar-track { background: transparent; }
.ld-sig-list::-webkit-scrollbar-thumb {
  background: color-mix(in srgb, var(--mk-muted) 45%, transparent);
  border-radius: var(--mk-radius-pill);
}
.ld-sig-list::-webkit-scrollbar-thumb:hover { background: var(--mk-muted); }
/* 脚注（2026-11-02 P1-6）：只在有标签落在卡头概念清单外时出现，点名它们去哪儿了。
   四档加总自检已不印给用户（实现侧的验证，不是读者要的信息） */
.ld-sig-sec__foot { margin: 6px 0 0; font-size: var(--mk-fs-micro); color: var(--mk-muted); }
.ld-sig-empty { margin: 4px 16px 16px; font-size: var(--mk-fs-micro); color: var(--mk-muted); }
/* 反复困惑行（2026-10-11 外部评审二轮）：概念加粗句首、说明降一档灰、频次改右侧轻徽标 */
.ld-fnd--rc .ld-fnd__item { display: flex; align-items: baseline; gap: var(--wf-space-2); }
.ld-fnd__item--warn::before { content: '↻'; color: var(--mk-amber); }
.ld-rc__main { flex: 1; min-width: 0; }
.ld-rc__label { font-weight: 600; color: var(--mk-ink); opacity: 0.9; margin-right: 8px; }
.ld-rc__count {
  flex: none;
  font-style: normal;
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  color: var(--mk-muted);
  background: var(--mk-surface-2);
  border-radius: var(--mk-radius-sm);
  padding: 1px 7px;
  font-variant-numeric: tabular-nums;
}
.ld-rc__pattern { color: var(--mk-faint); }
/* 长句清单双栏排布（multicol，窄屏回退单栏见媒体块）；行条化：长短句参差时裸文本像文字墙，
   微底行条给出扫读节拍 */
/* 基础清单（2026-10-11 外部评审二轮）：单列大栏 + 行分隔线（不再是双栏碎片/行条小卡）；
   悬挂缩进保留——✓/✕ 绝对定位，换行后文字对齐 27px 基线 */
.ld-fnd { margin: 0; padding: 0; list-style: none; }
.ld-fnd__item {
  position: relative;
  padding: 7px 4px 7px 27px;
  break-inside: avoid;
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
  line-height: 1.6;
  border-bottom: 1px solid var(--mk-line);
}
.ld-fnd__item:last-child { border-bottom: 0; }
.ld-fnd__item::before { position: absolute; left: 10px; top: 8px; font-weight: 700; }
.ld-fnd__item--ok::before { content: '✓'; color: var(--mk-green); }
.ld-fnd__item--bad::before { content: '✕'; color: var(--mk-red); }

/* 证据时间线：竖线时间轴 + 信号徽章 + 置信度条 + 来源 */
.ld-evidence { display: grid; }
.ld-ev {
  position: relative;
  display: flex;
  align-items: flex-start;
  gap: var(--wf-space-3);
  padding: 12px 16px 12px 22px;
  border-bottom: 1px solid var(--mk-line);
}
.ld-ev:last-child { border-bottom: none; }
/* P2 可点下钻（带 sessionId 的行 → 会话座舱）：悬停只换背景/光标，不做位移 */
.ld-ev--link { cursor: pointer; }
.ld-ev--link:hover { background: var(--mk-surface-2); }
.ld-ev--link:focus-visible { outline: 2px solid var(--mk-blue); outline-offset: -2px; }
/* 竖线时间轴：贯穿每行左侧；单条时不显示（避免断裂） */
.ld-ev__rail {
  position: absolute;
  left: 15px;
  top: 0;
  bottom: 0;
  width: 2px;
  background: var(--mk-line); /* 原渐隐渐变已退役（材质一律平面），改 1px 发丝线同源实色 */
}
.ld-ev:first-child .ld-ev__rail { top: 50%; }
.ld-ev:last-child .ld-ev__rail { bottom: 50%; }
.ld-ev:only-child .ld-ev__rail { display: none; }
.ld-evidence:has(.ld-ev:only-child) .ld-ev__rail { display: none; }
/* 信号圆点：压在竖线上 */
.ld-ev__dot {
  position: relative;
  z-index: 1;
  width: 10px;
  height: 10px;
  border-radius: 50%;
  flex-shrink: 0;
  margin-top: 4px;
  box-shadow: 0 0 0 3px var(--mk-surface);
}
.ld-ev__dot.is-ok { background: var(--mk-green); }
.ld-ev__dot.is-warn { background: var(--mk-amber); }
.ld-ev__dot.is-bad { background: var(--mk-red); }
.ld-ev__dot.is-muted { background: var(--mk-muted); }
.ld-ev__main { flex: 1; display: grid; gap: 3px; min-width: 0; }
.ld-ev__top { display: flex; align-items: center; gap: var(--wf-space-2); flex-wrap: wrap; }
.ld-ev__main strong { font-size: var(--mk-fs-micro); }
.ld-ev__detail { font-size: var(--mk-fs-micro); color: var(--mk-faint); }
/* 信号徽章（2026-12-06 降噪）：原先是高饱和实心块（记忆脆弱 / 证据不足 / 挣扎 各一大片
   亮橙亮红），与全站 Quiet UI 的低饱和软标口径不一致。现在统一成「圆点 + 文字」，
   色仍语义化，但不再抢标题；行内扫读时色只在 6px 点上出现。 */
.ld-ev__signal {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  padding: 0;
  border-radius: 0;
  background: none;
}
.ld-ev__signal::before {
  content: '';
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex: none;
  background: currentColor;
}
.ld-ev__signal.is-ok { color: var(--mk-green); }
.ld-ev__signal.is-warn { color: var(--mk-amber); }
.ld-ev__signal.is-bad { color: var(--mk-red); }
.ld-ev__signal.is-muted { color: var(--mk-muted); }
/* 证据不足徽章（2026-12-06 降噪：软标 → 圆点文字，不再铺实心琥珀底） */
.ld-ev__lack {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  color: var(--mk-amber);
  background: none;
  padding: 0;
}
.ld-ev__lack::before {
  content: '';
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
  flex: none;
}
/* 置信度迷你条（2026-12-06）：固定轨道 64px + 内填百分比；绿(≥80%) / 蓝(50-79%) / 琥珀(<50%)。
   此前条的宽度本身就是百分比，0% 只剩一小点、60% 半条，左缘对不齐也读不出满格。 */
/* 置信行：轨道定宽 64px 让各行左缘对齐；文字按内容宽度走（2026-12-06 高分屏回看：
   原先整块钉 150px，4K 档字号 16px 时「置信 100%」把内容撑到 151px 顶破容器）。 */
.ld-ev__conf {
  display: flex;
  align-items: center;
  gap: 7px;
  width: max-content;
  max-width: 100%;
  cursor: help;
}
.ld-ev__track {
  display: block;
  width: 64px;
  height: 5px;
  flex: none;
  border-radius: var(--mk-radius-pill);
  background: var(--mk-surface-2);
  overflow: hidden;
}
.ld-ev__confbar {
  display: block;
  height: 100%;
  border-radius: var(--mk-radius-pill);
  transition: width 0.2s var(--mk-ease-out);
}
.ld-ev__confbar.is-ok { background: var(--mk-green); }
.ld-ev__confbar.is-warn { background: var(--mk-amber); }
.ld-ev__confbar.is-info { background: var(--mk-blue); }
.ld-ev__conf em { font-style: normal; font-size: var(--mk-fs-micro); font-weight: 700; color: var(--mk-muted); font-variant-numeric: tabular-nums; white-space: nowrap; }
/* 来源行：会话/任务短 ID + 中文标签混排，走正文无衬线（等宽只给纯 id 串）。
   2026-12-06：原 faint + 0.85 透明度，暗色下几乎读不出是哪节课；提到 muted、去掉透明度。 */
.ld-ev__src {
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
}
/* 可见入口：整行是按钮，这枚文案不单独聚焦（避免交互控件嵌套），但给出明确动作 */
.ld-ev__go { margin-left: 8px; color: var(--mk-blue-text); font-weight: 600; white-space: nowrap; }
.ld-ev--link:hover .ld-ev__go,
.ld-ev--link:focus-visible .ld-ev__go { text-decoration: underline; }
.ld-ev__time { font-size: var(--mk-fs-micro); color: var(--mk-faint); white-space: nowrap; margin-top: 3px; }

/* ---------- 证据页布局（2026-12-01 总/分边界重排）----------
   上半屏只放当前路径切片：概念与证据表 → 预测校准 → 全宽证据时间线。
   学习压力与趋势建议是跨路径的「总」，移到页面最底部独立分组，不再夹在中间；
   切换路径时上半屏整块联动刷新，中段不会出现「毫无反应」的黑洞。 */
.ld-ev-calib { display: grid; gap: var(--wf-space-4); }
/* 时间线独占全宽（2026-12-03 撤右下角密度孤岛） */
.ld-ev-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--wf-space-4);
  align-items: stretch;
}
.ld-ev-calib + .ld-ev-grid { margin-top: 14px; }
/* 两栏等高已撤（2026-12-05 证据页 P0）：`ld-ev-main` 曾被钉在 clamp(420px, 54vh, 640px)，
   时间线内层再吃满剩余高度 = 页面 + 卡内两条滚动条，末行被裁。
   证据时间线现在整块自然展开、只留页面级滚动（见下方 .ld-ev-main .ld-ev-scroll）。 */
/* 证据时间线不再内滚（2026-12-05 走查 P0）：
   原先 `ld-ev-main` 在宽档被钉死 420–640px 高、内层 `.ld-ev-scroll` 再吃满剩余高度，
   于是同一个用户看到两套滚动条——外层页面滚（实测 2194/844），卡里还有一条 335px
   视口的细长内滚，把 25 条事件的末行切在半空。整页本来就是滚动宿主，卡不该再自锁高度：
   列表自然展开，只有一条页面滚动条。
   保留 `flex-direction: column` 让卡头/工具栏/列表纵向排布，但不再吸收高度。 */
.ld-ev-main { min-width: 0; display: flex; flex-direction: column; }
.ld-ev-main .ld-ev-scroll { flex: 0 0 auto; max-height: none; overflow: visible; }
.ld-ev-tools { display: flex; align-items: center; gap: var(--wf-space-2); flex-wrap: wrap; }
.ld-ev-filterempty { display: flex; align-items: center; gap: var(--wf-space-2); flex-wrap: wrap; }

/* 图谱画布高度（2026-10-11 走查：固定 560px 在 4K 下卡下方留大块空 → 视口锚定；
   zoom 档 ÷zoom 换算：壳内 100vh 会被 zoom 等比放大，且页头/hero/
   页签/卡头这些 chrome 同被放大，故常数随 zoom 抬升（4K 实测 420 档溢出 141px）；
   再统一留 ~29px 页底呼吸，与页侧边距同档。证据页两栏已不再锚定视口高（P2-5），
   仍吃这套换算的只剩本画布） */
/* 卡体 padding 由页面自管（mk-card 本体无 padding，mk-card__head 自带 12px 16px）：
   此前漏给 mk-ge 体补边距——统计行/底注/图例 1px 贴卡缘，与卡头 16px 缩进同卡错位
   （4K zoom 放大后尤其扎眼）。横向对齐卡头 16px；画布随体内缩，节点不再顶到卡框。
   下方三档高度常数含这笔 12+14 竖向 padding（466/546/616 = 贴边修正 440/520/590 +26） */
#ld-panel-graph .mk-ge { padding: 12px 16px 14px; }
#ld-panel-graph {
  /* 2026-11-29：大屏走 flex + height="100%"（与学习端同一套自适应链）；
     这个常数只给矮窗/窄屏兜底，避免 100% 在没有确定父高时塌成 0。 */
  --ld-graph-h: calc(100vh - 512px);
}
@media (max-width: 899px), (max-height: 639px) {
  #ld-panel-graph :deep(.mk-graph) { height: max(320px, var(--ld-graph-h)) !important; }
  #ld-panel-graph :deep(.mk-ge__skel-graph) { height: max(320px, var(--ld-graph-h)) !important; }
}
/* 2800/3600 两档 ÷zoom 覆写已删（2026-11-10）：一屏改由 flex 接管后，按固定高度走的分支
   只会落在「<900 宽或 <640 高」的矮窗上，而这两个断点必然同时满足 min-width:900 /
   min-height:640 —— 那两档永远不会生效，留着只会让人以为 4K 还靠常数。 */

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
  .ld.ld--fit #ld-panel-graph > .mk-card { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; }
  .ld.ld--fit #ld-panel-graph .mk-ge { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; }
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
.ld-ev-main { min-width: 0; display: flex; flex-direction: column; }
/* 列表容器统一走 .ld-ev-scroll 的 440px 限高内滚（2026-11-09 压缩）；
   卡内不再靠 flex 吸收剩余高度，避免 30 条校准明细铺满整屏 */
.ld-ev-main .ld-ev-details { min-height: 0; display: flex; flex-direction: column; }
.ld-ev-main .ld-evidence { min-height: 0; }
/* 滚动条不再局部覆盖（2026-10-11 用户走查：硬编码浅色 thumb 在暗色主题下成亮条）——
   回归 design-system.css 全站规范（8px、主题 token） */

/* ---------- 学习压力曲线（健康度/疲劳度 EWMA，风格对齐用户侧 V2LearningState） ---------- */
/* 分段控件（42/90 天）走 .mk-seg（shared.css） */
.ld-load__dot { width: 9px; height: 9px; border-radius: 50%; display: inline-block; margin-right: 5px; }
/* 与 KPI/折线同源：LSS 正常绿、KTL 常态琥珀、LF 高值红；
   LSB 是有符号差值，图例用绿/红对半表示「正绿负红」，不误导为单一健康色。 */
.ld-load__dot.is-lss { background: var(--mk-green); }
.ld-load__dot.is-ktl { background: var(--mk-amber); }
.ld-load__dot.is-lf { background: var(--mk-red); }
.ld-load__dot.is-lsb { background: linear-gradient(90deg, var(--mk-green) 50%, var(--mk-red) 50%); }
.ld-load__chip { margin-left: auto; font-size: var(--mk-fs-micro); font-weight: 800; padding: 2px 9px; border-radius: var(--mk-radius-sm); }
.ld-load__zones { display: flex; flex-wrap: wrap; gap: 8px var(--wf-space-3); font-size: var(--mk-fs-micro); color: var(--mk-faint); }

/* ---------- 预测校准（实证命中率 + 校准分布 + 最近预测） ---------- */
.ld-cal { padding: 12px 14px 14px; display: grid; gap: var(--wf-space-3); }
/* 3 张命中率卡等宽横排（2026-12-01）：原先 2 列，右下必然空一格 */
.ld-cal__hits { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--wf-space-3); }
.ld-cal__hit { display: grid; gap: 2px; padding: 10px 12px; border: 1px solid var(--mk-line); border-radius: var(--mk-radius-xl); background: var(--mk-surface); }
.ld-cal__hit span { font-size: var(--mk-fs-micro); font-weight: 700; color: var(--mk-muted); }
.ld-cal__hit strong { font-size: var(--mk-fs-20); font-variant-numeric: tabular-nums; }
.ld-cal__hit strong.is-good { color: var(--mk-green); }
.ld-cal__hit strong.is-mid { color: var(--mk-amber); }
.ld-cal__hit strong.is-bad { color: var(--mk-red); }
.ld-cal__hit em { font-style: normal; font-size: var(--mk-fs-micro); color: var(--mk-faint); cursor: help; }
.ld-cal-details > summary { cursor: pointer; }
/* 4:6 双栏：左侧校准表（含期望带），右侧单列对账表。窄屏再落单列。 */
.ld-cal__grid {
  display: grid;
  grid-template-columns: minmax(0, 2fr) minmax(0, 3fr);
  gap: 18px;
  padding-top: 10px;
  border-top: 1px dashed var(--mk-line);
}
.ld-cal__panel { min-width: 0; display: grid; align-content: start; gap: var(--wf-space-1); }
/* 两栏是两个独立小表（左：分桶校准，右：逐条预测对账），但表头处在同一基线上、
   中间只有 18px 空隙，读起来像一张 8 列的宽表——左栏的「样本」紧贴右栏的「任务」，
   右栏的「…深度」紧贴「实测」（2026-12-05 走查截图逐字读成「深度实测」）。
   给右栏加一道竖向分隔 + 左内衬，两段表格在视觉上断开。 */
.ld-cal__panel + .ld-cal__panel {
  border-left: 1px solid var(--mk-line);
  padding-left: 18px;
}
.ld-cal__table-head {
  display: grid;
  align-items: center;
  gap: var(--wf-space-2);
  padding-bottom: 4px;
  border-bottom: 1px solid var(--mk-line);
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  color: var(--mk-faint);
  white-space: nowrap;
}
/* 表头文案比数据格宽，列宽按表头定，否则 1440 下会两两压字（2026-12-04 走查截图）。
   「样本」56 → 72：单元格要放下「1 · 低样本」一行（12.5px/700 实测 58px），
   原来 56px 只能让「低样本」落到第二行，把整行撑到 41px。
   「预测 · 风险 / 基调 / 深度」实测 139.6px，150px 只剩 10px 余量、距「实测」8px，
   读成一串；给到 168px 留出可辨的列间空隙。 */
.ld-cal__table-head--left { grid-template-columns: 96px minmax(0, 1fr) 72px; }
.ld-cal__table-head--right { grid-template-columns: minmax(0, 1fr) 168px 62px 42px; }
.ld-cal__bucket {
  display: grid;
  grid-template-columns: 96px minmax(0, 1fr) 72px;
  align-items: center;
  gap: var(--wf-space-2);
  padding: 3px 0;
  font-size: var(--mk-fs-micro);
}
.ld-cal__bucket.is-low-sample { opacity: 0.55; }
.ld-cal__range { color: var(--mk-faint); font-variant-numeric: tabular-nums; }
.ld-cal__measure { display: flex; align-items: center; gap: var(--wf-space-2); min-width: 0; }
.ld-cal__track {
  position: relative;
  display: block;
  flex: 0 1 180px;
  width: 180px;
  max-width: 100%;
  height: 10px;
  overflow: hidden;
  border: 1px solid var(--mk-line);
  border-radius: var(--mk-radius-pill);
  background: var(--mk-surface-2);
}
/* 期望区间只做参照：浅中性带（color-mix 随主题走），要比轨道底色更明确一点，
   否则灰带压在灰轨道上等于没画（2026-12-04 亮/暗截图核对）。 */
.ld-cal__expected {
  position: absolute;
  top: 0;
  bottom: 0;
  background: color-mix(in srgb, var(--mk-muted) 28%, transparent);
  border-radius: var(--mk-radius-pill);
}
.ld-cal__fill { position: absolute; top: 0; bottom: 0; left: 0; z-index: 1; background: var(--mk-blue); border-radius: var(--mk-radius-pill); }
.ld-cal__fill.is-warn { background: var(--mk-amber); }
.ld-cal__val { flex: 0 0 38px; text-align: right; color: var(--mk-muted); font-variant-numeric: tabular-nums; }
.ld-cal__n { text-align: right; color: var(--mk-muted); font-variant-numeric: tabular-nums; white-space: nowrap; }
/* 「样本」单元格：数字与「低样本」并排一行（原 em 是 display: block，必然换行）。
   `1 · 低样本` 一行 58px，列宽 72px 放得下；不再把行高从 21px 撑到 41px。 */
.ld-cal__n em { font-style: normal; font-size: var(--mk-fs-micro); color: var(--mk-amber); }
.ld-cal__n em::before { content: ' · '; color: var(--mk-faint); }
.ld-cal__note { margin: 2px 0 0; font-size: var(--mk-fs-micro); line-height: 1.55; color: var(--mk-faint); }
.ld-cal__recent { display: grid; }
.ld-cal__row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 150px 62px 42px;
  align-items: center;
  gap: var(--wf-space-2);
  padding: 5px 0;
  font-size: var(--mk-fs-micro);
  border-bottom: 1px solid var(--mk-line);
}
.ld-cal__row:last-child { border-bottom: none; }
.ld-cal__task { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--mk-ink); cursor: help; }
.ld-cal__pred {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--mk-muted);
  font-variant-numeric: tabular-nums;
}
.ld-cal__pred b { color: var(--mk-ink); font-weight: 700; }
.ld-cal__pred span { color: var(--mk-faint); padding: 0 2px; }
.ld-cal__outcome { display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; color: var(--mk-muted); }
.ld-cal__dot { display: inline-block; width: 6px; height: 6px; border-radius: 50%; background: var(--mk-faint); }
.ld-cal__outcome.is-smooth .ld-cal__dot { background: var(--mk-green); }
.ld-cal__outcome.is-hard .ld-cal__dot { background: var(--mk-red); }
.ld-cal__outcome.is-pending .ld-cal__dot { background: var(--mk-faint); }
.ld-cal__verdict { text-align: right; font-weight: 700; white-space: nowrap; color: var(--mk-muted); }
.ld-cal__verdict.is-high,
.ld-cal__verdict.is-low { color: var(--mk-amber); }
.ld-cal__verdict.is-pending { color: var(--mk-faint); }
.ld-cal__empty { margin: 0; padding: 10px 0; font-size: var(--mk-fs-micro); color: var(--mk-faint); }

@media (max-width: 1400px) {
  .ld-pathcards__grid { grid-template-columns: repeat(3, minmax(0, 1fr)); }
}
@media (max-width: 1100px) {
  .ld-grid { grid-template-columns: 1fr; }
  .ld-pf-grid { grid-template-columns: 1fr; }
  .ld-pf-sub { grid-template-columns: 1fr; gap: var(--wf-space-3); }
  .ld-pf-sub > div + div { border-left: 0; padding-left: 0; }
  /* 窄屏回落单栏：行为基线卡的通栏 + 卡内双子栏也要一起撤（同特异性、后者生效） */
  .ld-pf-grid .ld-pf-behavior { grid-column: auto; }
  .ld-pf-grid .ld-pf-behavior .ld-pf-sub { grid-template-columns: 1fr; gap: var(--wf-space-3); }
  .ld-pf-grid .ld-pf-behavior .ld-pf-sub > div + div { border-left: 0; padding-left: 0; }
  .ld-insights--cols { columns: 1; }
  .ld-ev-grid { grid-template-columns: 1fr; }
  /* 窄屏同样不锁高度：证据时间线整块展开（2026-12-05 与宽档一致，撤 440px 内滚） */
  .ld-ev-main { height: auto; }
  .ld-ev-main .ld-ev-scroll { max-height: none; overflow: visible; }
  .ld-pathcards__grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  /* 4:6 双栏在窄屏落单列，避免右侧单列对账表被压成两三个字一行 */
  .ld-cal__grid { grid-template-columns: 1fr; gap: var(--wf-space-4); }
}
/* 手机宽度下两列 kv 仍会压邮箱，落单列 */
/* 窄屏落单列后左右两栏是上下关系，竖分隔线要跟着撤掉，否则会变成一道孤立竖线 */
@media (max-width: 1100px) {
  .ld-cal__panel + .ld-cal__panel { border-left: 0; padding-left: 0; }
}
@media (max-width: 560px) {
  .ld-pathcards__grid { grid-template-columns: 1fr; }
  .ld-cal__table-head--left,
  .ld-cal__bucket { grid-template-columns: 78px minmax(0, 1fr) 40px; gap: var(--wf-space-1); }
  /* 375 下「样本」列已落 40px、放不下「1 · 低样本」：允许它折回两行（窄屏是必要取舍） */
  .ld-cal__n em::before { content: ''; }
  .ld-cal__n em { display: block; }
  /* 375 下「预测风险区间」6 字宽于 78px 列：允许表头折行，别压到下一列 */
  .ld-cal__table-head { white-space: normal; }
  /* 375 下四列并排必然压字：对账行改成两行（任务独占一行，预测/实测/判定在第二行），
     不再保留宽屏的列头（列头在窄屏没有对齐价值，反而与数据错位）。 */
  .ld-cal__table-head--right { display: none; }
  .ld-cal__row {
    grid-template-columns: minmax(0, 1fr) auto auto;
    row-gap: 2px;
    column-gap: var(--wf-space-2);
    padding: 7px 0;
  }
  .ld-cal__task { grid-column: 1 / -1; white-space: normal; overflow: visible; }
  .ld-cal__pred { grid-column: 1; grid-row: 2; }
  .ld-cal__outcome { grid-column: 2; grid-row: 2; justify-self: end; }
  .ld-cal__verdict { grid-column: 3; grid-row: 2; }
  .ld-cal__hits { grid-template-columns: 1fr; }
}

/* ========== 大屏/4K 适配（全站 mk 体系档位：≥2000px 字号放大；zoom 档 ≥2800px→1.15、≥3600px→1.3） ========== */
@media (min-width: 2000px) {
  /* 4K 档：宽到三列也装得下双子栏，恢复三列（行为基线回首行第 3 格、
     卡内子组仍走 4K 的双子栏规则）；叙述升三栏 */
  .ld-pf-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .ld-pf-grid .ld-pf-behavior { grid-column: auto; }
  .ld-pf-grid .ld-pf-sub { grid-template-columns: 1fr 1fr; }
  .ld-pf-grid .ld-pf-sub > div + div { border-left: 1px solid var(--mk-line); padding-left: 18px; }
  .ld-insights--cols { columns: 3; }
  .ld-none { font-size: var(--mk-fs-body); }
  .mk-row__sub { font-size: var(--mk-fs-body); }
  .ld-progress strong { font-size: var(--mk-fs-emphasis); }
  .ld-progress__task { font-size: var(--mk-fs-body); }
  .ld-chip { font-size: var(--mk-fs-micro); }
  .ld-session__main strong { font-size: var(--mk-fs-body); }
  .ld-session__main span, .ld-session__time { font-size: var(--mk-fs-micro); }
  .ld-kv__row { font-size: var(--mk-fs-body); }
  .ld-insights p { font-size: var(--mk-fs-body); }
  .ld-ev__main strong { font-size: var(--mk-fs-body); }
  .ld-ev__main span { font-size: var(--mk-fs-micro); }
  .ld-ev__time { font-size: var(--mk-fs-micro); }
  .ld-ev__signal { font-size: var(--mk-fs-micro); }
  .ld-ev__conf em { font-size: var(--mk-fs-micro); }
  .ld-ev__src { font-size: var(--mk-fs-micro); }
  .ld-none { padding: 21px 19px; }
  .ld-none__hint { font-size: var(--mk-fs-micro); }
  .ld-progress { padding: 18px; gap: 9px; }
  .ld-session { padding: 13px 18px; gap: var(--wf-space-3); }
  .ld-session__dot { width: 9px; height: 9px; }
  .ld-kv { --kv-label: 112px; padding: 16px 18px; }
  .ld-insights { padding: 14px 18px; }
  .ld-ev { padding: 12px 18px; gap: var(--wf-space-3); }
  .ld-ev__dot { width: 9px; height: 9px; }
}
@media (min-width: 2800px) {
  /* zoom 1.15 档：字号沿用 2000 档的基础上再升一档，对齐 mk 体系 2800（17px 级） */
  .ld-none { font-size: var(--mk-fs-body); }
  .ld-progress strong { font-size: var(--mk-fs-emphasis); }
  .ld-progress__task { font-size: var(--mk-fs-body); }
  .ld-chip { font-size: var(--mk-fs-micro); }
  .ld-session__main strong { font-size: var(--mk-fs-body); }
  .ld-session__main span, .ld-session__time { font-size: var(--mk-fs-micro); }
  .ld-kv__row { font-size: var(--mk-fs-body); }
  .ld-insights p { font-size: var(--mk-fs-body); }
  .ld-ev__main strong { font-size: var(--mk-fs-body); }
  .ld-ev__main span { font-size: var(--mk-fs-micro); }
  .ld-ev__time { font-size: var(--mk-fs-micro); }
  .ld-ev__signal { font-size: var(--mk-fs-micro); }
  .ld-ev__conf em { font-size: var(--mk-fs-micro); }
  .ld-ev__src { font-size: var(--mk-fs-micro); }
  .ld-none { padding: 25px 22px; }
  .ld-none__hint { font-size: var(--mk-fs-micro); }
  .ld-progress { padding: 21px; gap: var(--wf-space-2); }
  .ld-session { padding: 15px 21px; gap: var(--wf-space-4); }
  .ld-session__dot { width: 11px; height: 11px; }
  .ld-kv { --kv-label: 128px; padding: 18px 21px; }
  .ld-insights { padding: 16px 21px; }
  .ld-ev { padding: 14px 21px; gap: var(--wf-space-4); }
  .ld-ev__dot { width: 11px; height: 11px; }
}
@media (min-width: 3600px) {
  /* zoom 1.3 档：4K 屏幕字号继续放大（≈2800 档的 1.17×，对齐 19-20px 级） */
  .ld-none { font-size: var(--mk-fs-emphasis); }
  .ld-progress strong { font-size: var(--mk-fs-display); }
  .ld-progress__task { font-size: var(--mk-fs-emphasis); }
  .ld-chip { font-size: var(--mk-fs-body); }
  .ld-session__main strong { font-size: var(--mk-fs-emphasis); }
  .ld-session__main span, .ld-session__time { font-size: var(--mk-fs-emphasis); }
  .ld-kv__row { font-size: var(--mk-fs-emphasis); }
  .ld-insights p { font-size: var(--mk-fs-emphasis); }
  .ld-ev__main strong { font-size: var(--mk-fs-emphasis); }
  .ld-ev__main span { font-size: var(--mk-fs-emphasis); }
  .ld-ev__time { font-size: var(--mk-fs-body); }
  .ld-ev__signal { font-size: var(--mk-fs-body); }
  .ld-ev__conf em { font-size: var(--mk-fs-body); }
  .ld-ev__src { font-size: var(--mk-fs-body); }
  .ld-none { padding: 29px 26px; }
  .ld-none__hint { font-size: var(--mk-fs-emphasis); }
  .ld-progress { padding: 25px; gap: var(--wf-space-3); }
  .ld-session { padding: 17px 25px; gap: 19px; }
  .ld-session__dot { width: 13px; height: 13px; }
  .ld-kv { --kv-label: 152px; padding: 21px 25px; }
  .ld-insights { padding: 19px 25px; }
  .ld-ev { padding: 16px 25px; gap: 19px; }
  .ld-ev__dot { width: 13px; height: 13px; }
}

/* ================= 暗色模式（D1 补完）：学习者详情 ================= */
html[data-theme='dark'] {
  /* 补漏：概念账本/校准行的下边线 */
  .ld-progress__bar,
  .ld-cal__bucket,
  .ld-ev__signal.is-muted { border-bottom-color: var(--wf-border-light); }
  /* 2026-12-06 修正：原有一条 `.ld-ev__confbar { background: var(--wf-bg-hover) }` 补漏，
     在暗色下把 is-ok/is-warn/is-info 三条色阶全部盖成行底色——置信条整条看不见，
     0% 与 100% 只剩读数文字。色阶本身已走 --mk-green/amber/blue 主题 token，无需覆写。 */
}
</style>
