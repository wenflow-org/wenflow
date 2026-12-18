<template>
  <div v-if="detailError" class="mk-page vp">
    <MkEmptyState
      tone="error"
      title="画像加载失败"
      description="暂时无法获取该虚拟学习者的画像与故事池。"
      action-text="重试"
      @action="loadDetail(subPage?.id)"
    />
  </div>
  <!-- 首次加载（列表缓存还没给出 d）：与 LearnerDetail 同源骨架，不再白屏 -->
  <div v-else-if="!d" class="mk-page vp">
    <div class="vp-skel" aria-hidden="true">
      <MkSkeleton variant="identity" :avatar="52" />
      <MkSkeleton variant="cards" :count="2" :h="220" :cols="2" :radius="12" />
      <MkSkeleton variant="cards" :count="4" :h="96" :cols="4" :radius="10" />
    </div>
  </div>
  <div v-else-if="d" class="mk-page vp">
    <!-- 页头与用户侧详情（LearnerDetail）同一套 MkDetailHero：52px 头像、24px 页名、
         身份副文一行、状态/属性 pills、右侧页面级动作。虚拟学习者头像走 tone=learner 紫
         （与列表 MkCellAvatar tone=virtual 同语义）。返回入口只在壳层顶栏，页内不再重复。 -->
    <MkDetailHero
      :avatar="d.name.slice(0, 1)"
      :title="d.name"
      :sub="d.archetype || '虚拟学习者'"
      tone="learner"
    >
      <template #pills>
        <!-- 生命周期状态（无活动会话/运行中…）：身份信息，与名字同层 -->
        <span v-if="isLive" class="vp-life" :class="`vp-life--${lifeTone}`" :title="lifeHint">
          <span class="vp-life__dot" aria-hidden="true"></span>{{ lifeLabel }}
        </span>
        <span v-if="levelLabel" class="vp-top__level">{{ levelLabel }}</span>
        <span v-if="goalText" class="vp-top__goal" :title="'长期倾向：影响模拟行为与学习需求'">{{ goalText }}</span>
        <!-- 质量徽章已随裁判独立面移除（2026-09-27）：VL 页面不再展示裁判/保真分 -->
      </template>
      <template #actions>
        <!-- 页面级动作归页头右缘（2026-12-06 走查）：跨页与账号级动作统一收在这里，
             Tab 行右端的 ⋯ 菜单撤除（它装着与 Tab 同名的「画像与偏好 / 记忆与复习」，
             还把高频的座舱入口藏成角标）。现在头卡固定三段：
             [发起实验]（全页唯一主蓝，任何 Tab 下都能就近发车） → [进入座舱]（有活跃会话时）
             → [⋯]（学习详情 / 查看来源卡 / 编辑画像 等次级跳转）。
             2026-10-31 R4 的「有活跃会话时主位换座舱」保留语义：座舱始终在次位可点，
             但发起实验不再被挤走——宽屏下鼠标不必再回到最右上角。 -->
        <template v-if="isLive">
          <button
            type="button"
            class="mk-btn mk-btn--primary"
            :disabled="!stories.length"
            :title="stories.length
              ? '发起一次新的实验：选一个故事开始运行，并打开运行详情（不影响已有会话）'
              : '先生成故事才能发起实验：到「故事池」生成或导入故事'"
            @click="openLaunch()"
          >发起实验</button>
          <button
            v-if="activeSessionId"
            type="button"
            class="mk-btn"
            title="打开当前运行详情"
            @click="goCockpit()"
          >查看运行</button>
          <div class="mk-menu vp-hero__more">
            <button
              type="button"
              class="mk-menu__btn"
              aria-label="更多操作"
              aria-haspopup="menu"
              :aria-expanded="openMenu === 'hero'"
              @click.stop="toggleMenu('hero')"
            >⋯</button>
            <div v-if="openMenu === 'hero'" class="mk-menu__pop" :style="popStyle" @click.stop>
              <button
                v-if="d.userId"
                type="button"
                class="mk-menu__item"
                title="同一账号的学习视图"
                @click="closeMenu(); goRealLearner()"
              >学习详情</button>
              <button
                type="button"
                class="mk-menu__item"
                :title="d.sourceCard ? `来源卡：${d.sourceCard.name}` : '本档案自己就是一张身份卡'"
                @click="closeMenu(); goSourceCard()"
              >{{ d.sourceCard ? '查看来源卡' : '查看身份卡' }}</button>
              <button
                type="button"
                class="mk-menu__item"
                title="编辑名称、长期倾向、知识水平与个性特质"
                @click="closeMenu(); editOpen = true"
              >编辑画像</button>
              <!-- 会话生命周期动作（原 Tab 行 ⋯ 里的 暂停/继续/终止 等）：仍归这个账号级菜单 -->
              <template v-if="heroMenuControls.length">
                <div class="mk-menu__sep" aria-hidden="true"></div>
                <button
                  v-for="c in heroMenuControls"
                  :key="c.key"
                  type="button"
                  class="mk-menu__item"
                  :class="{ 'mk-menu__item--danger': c.tone === 'danger' }"
                  :disabled="sessionBusy"
                  :title="c.hint"
                  @click="runLifeAction(c); closeMenu()"
                >{{ c.label }}</button>
              </template>
            </div>
          </div>
        </template>
      </template>
    </MkDetailHero>

    <!-- 页级读数条撤除（2026-11-12，对齐 LearnerDetail 2026-10-11 的同一判例）：
         运行次数与「运行记录」页签角标同值，记忆点与「记忆池」卡头同源；通过率 / 覆盖场景
         已下沉到概览「最近运行」卡脚注，按上下文读，不再在 hero 与页签之间占一条常驻带。 -->

    <!-- 详情接口失败但有列表兜底：区块级降级走共享 .mk-alert--row（自带 role=alert），
         此前是页私有 .vp-fallback + 硬编码 rgba 边框（审核 2026-10-06 低 [97]） -->
    <div v-if="fallbackNotice" class="mk-alert mk-alert--row" role="alert">
      <span class="mk-alert__msg">详情加载失败，正在展示列表缓存数据</span>
      <div class="mk-alert__act">
        <button type="button" class="mk-alert__btn" @click="loadDetail(subPage?.id)">重试</button>
      </div>
    </div>


    <!-- 二级页签（原型 subtabs 下划线式，同 LearnerDetail/UserDetail）：数量即 tab 角标。
         2026-12-06：原右端 ⋯ 菜单撤除——它装着与 Tab 同名的「画像与偏好 / 记忆与复习」，
         还把高频的「进入座舱」藏成角标；跨页动作已统一收进头卡右侧 [⋯]。 -->
    <div class="vp-tabsrow">
      <MkSubTabs v-model="activeTab" :tabs="tabs" />
    </div>

    <!-- 统一操作台：按钮不再散落（头部/卡头/卡片三处），按两类固定槽位集中
         左「视图筛选」当前 tab 的过滤器 | 右「主动作」每个 tab 一个高频动作
         （2026-10-24 用户「筛选在左，操作生成在右」：筛选先定范围、动作再执行，符合阅读顺序）；
         账号级低频操作在 tabs 行右端 ⋯。整行仅在有内容时渲染，无内容的 tab 不占位 -->
    <div v-if="isLive && hasToolbar" class="vp-toolbar">
      <!-- 视图筛选：当前 tab 的过滤器（故事池生命周期 / 运行流水状态） -->
      <div v-if="activeTab === 'stories' && stories.length" class="vp-filters">
        <button
          v-for="opt in storyFilterOptions"
          :key="opt.key"
          type="button"
          class="mk-pill"
          :class="{ 'mk-pill--active': storyFilter === opt.key }"
          @click="storyFilter = opt.key"
        >
          {{ opt.label }} <span class="vp-filter-count">{{ opt.count }}</span>
        </button>
      </div>
      <div v-else-if="activeTab === 'runs'" class="vp-filters">
        <button
          v-for="opt in runFilterOptions"
          :key="opt.key"
          type="button"
          class="mk-pill"
          :class="{ 'mk-pill--active': runsFilter === opt.key }"
          @click="runsFilter = opt.key"
        >
          {{ opt.label }} <span class="vp-filter-count">{{ opt.count }}</span>
        </button>
      </div>

      <span class="vp-toolbar__spacer" aria-hidden="true"></span>

      <template v-if="activeTab === 'stories'">
          <button
            type="button"
            class="mk-status__action"
            :class="{ 'mk-status__action--primary': !stories.length }"
            :disabled="genBusy"
            title="AI 生成故事，生成后进入故事池"
            @click="openGenerate"
          >
          {{ genBusy ? `生成中 ${genProgress.done}/${genProgress.total}…` : '生成故事' }}
        </button>
      </template>
    </div>

    <div class="vp-body">
        <!-- ===== 概览 pane（原型 renderVLearnerDetail overview，index.html 2459-2472）=====
             4 张 metricCard + 「教学闭环定位」五环 + 「画像设定」kv + 「学习状态读数」lsm -->
        <template v-if="activeTab === 'overview'">
          <!-- 与 LearnerDetail 概览同构：左 2fr 放「进行到哪 / 读数」，右 1fr 放「下一步 / 最近动态」。
               原先三张卡等宽自动铺（auto-fit 280px）在 1280 下挤成三列，主次不分。 -->
          <div class="vp-overview">
            <div class="vp-overview__main">
              <section class="mk-card">
                <div class="mk-card__head">
                  <h3 class="mk-card__title">教学闭环定位</h3>
                </div>
                <div class="vp-cardbody">
                  <div class="loop" role="list" aria-label="教学闭环定位">
                    <template v-for="(s, i) in loopStages" :key="s.name">
                      <span v-if="i" class="loop__arrow" aria-hidden="true">→</span>
                      <div class="loop__step" :class="`loop__step--${s.tone}`" role="listitem" :title="s.title">
                        <span class="loop__no">阶段 {{ i + 1 }}</span>
                        <span class="loop__name">{{ s.name }}</span>
                        <span class="loop__meta">{{ s.meta }}</span>
                        <span class="loop__val">{{ s.val }}</span>
                      </div>
                    </template>
                  </div>
                </div>
              </section>

              <section class="mk-card">
                <div class="mk-card__head">
                  <h3 class="mk-card__title">学习状态读数</h3>
                  <span v-if="lsmRows.length" class="mk-card__meta" :title="loadCaliberNote.title">{{ loadCaliberNote.label }}</span>
                </div>
                <div class="vp-cardbody">
                  <div v-if="lsmRows.length" class="lsm lsm--grid">
                    <div v-for="row in lsmRows" :key="row.label" class="lsm__cell">
                      <span class="lsm__label">{{ row.label }}</span>
                      <span class="lsm__value">{{ row.value }}</span>
                      <span class="mk-badge" :class="row.refCls" :title="row.refTitle">{{ row.ref }}</span>
                      <span class="lsm__track"><i :data-tone="row.tone" :style="{ width: row.pct + '%' }"></i></span>
                    </div>
                  </div>
                  <!-- 空态统一（2026-12-05 走查 P1）：本页原先四种空态长出四张脸——
                       运行记录「图居中字贴左」、模拟日程缩成一条贴左裸字、记忆与调度居中图标带大按钮、
                       能力维度居中无图标双行灰字。根因是部分挂 LINE_EMPTY（左对齐一行式）
                       而部分走默认居中形态。这里统一走默认居中形态（不带 LINE_EMPTY），
                       图标/标题/说明/留白一套，--line 只保留给「表格/列表筛选后 0 行」的真内联场景。 -->
                  <MkEmptyState
                    v-else
                    title="暂无学习状态读数"
                    description="完成一次实验运行后，这里会出现该学习者的能力维度读数。"
                  />
                </div>
              </section>
            </div>

            <div class="vp-overview__side">
              <!-- 未运行态只留一张引导卡（2026-12-06 走查）：此前「下一步」放一颗
                   「发起一次实验」按钮，紧挨着的「最近运行」空态又写一遍「用『发起实验』
                   开一次模拟即可」——同一句引导拆成两张卡复读，右栏一半是空的。
                   现在：无运行记录 → 下一步 + 就近「发起实验」；有运行记录 → 只显示最近运行。 -->
              <section v-if="!allRuns.length" class="mk-card vp-next">
                <div class="mk-card__head">
                  <h3 class="mk-card__title">下一步</h3>
                </div>
                <div class="vp-cardbody vp-next__body">
                  <p class="vp-next__hint">{{ nextStep.hint }}</p>
                  <!-- 按钮权重（2026-12-05 走查 P2）：页头已经常驻全页唯一主蓝「发起实验」，
                       概览里再挂一颗同亮的按钮会互相抢焦点；这里保持次级细框，但动作就近可达。 -->
                  <button type="button" class="mk-btn mk-btn--sm" @click="nextStep.action">{{ nextStep.label }}</button>
                </div>
              </section>

              <!-- 最近一次运行：概览层回答「上次跑到哪」，读数与运行页签同源同文案。
                   页级读数条撤除后，通过率 / 覆盖场景作为脚注留在这里（有上下文可读）。
                   2026-12-06：这张卡只在确有运行时出现——空态已并入上方引导卡。 -->
              <section v-else class="mk-card">
                <div class="mk-card__head">
                  <h3 class="mk-card__title">最近运行</h3>
                  <span
                    v-if="latestRun"
                    class="mk-card__meta"
                    :title="latestRun.createdAt ? `最近一次运行创建于 ${formatTime(latestRun.createdAt)}` : undefined"
                  >{{ latestRun.time }}</span>
                </div>
                <div class="vp-cardbody">
                  <div v-if="latestRun" class="vp-lastrun">
                    <div class="vp-lastrun__row">
                      <span class="vp-lastrun__story" :title="latestRun.storyTitle || '未关联故事'">{{ latestRun.storyTitle || '未关联故事' }}</span>
                      <RunStateBadge :status="runDisplayState(latestRun)" :label="vlabRunLabel(runDisplayState(latestRun))" :hint="formatRunResult(runDisplayState(latestRun))" :pulse="false" />
                    </div>
                    <span
                      v-if="runReadings(latestRun)"
                      class="vp-lastrun__meta mono"
                      :title="runReadingsTitle(latestRun)"
                    >{{ runReadings(latestRun) }}</span>
                    <span v-if="latestRun.currentTask" class="vp-lastrun__task" :title="latestRun.currentTask">{{ latestRun.currentTask }}</span>
                    <!-- #45：徽章/菜单承诺「可进入座舱查看」后，概览层也要有真实入口 -->
                    <button
                      v-if="latestRun.sessionId"
                      type="button"
                      class="mk-link vp-lastrun__cockpit"
                      title="打开这次运行的详情"
                      @click="openSessionCockpit(String(latestRun.sessionId))"
                    >查看运行</button>
                    <p v-if="runSummary" class="vp-lastrun__summary" :title="runSummaryTitle">{{ runSummary }}</p>
                  </div>
                </div>
              </section>
            </div>
          </div>
        </template>

        <VirtualProfilePersonaPane v-if="activeTab === 'profile'" :vp="personaPane" />

        <!-- 学习状态读数不再在画像页签重复一份（2026-10-24）：概览页签已渲染同一张卡
             （同 lsmRows / 同口径 meta），两处同屏只差一格滚动，属于原型照搬留下的复读。 -->

        <VirtualProfileBudgetPane v-if="activeTab === 'budget' && isLive" :vp="budgetVm" />

        <!-- 记忆池：这个虚拟学习者"记住了什么"——4 列表（知识点/记忆强度/复习到期/来源）+ 记忆保持曲线 + 最近完成事项 -->
        <section v-if="activeTab === 'memory'" class="mk-card">
          <div class="mk-card__head">
            <!-- 2026-12-09 文案降噪：标题原为「记忆与调度 · N 个概念 / 共 M 条」——
                 两个不同量纲的数挤在同一行，且 M 条的口径由下方折行注记解释。
                 标题只留概念数（它是本卡列的对象），痕迹总数在图例/口径里说明。 -->
            <h3 class="mk-card__title">记忆与调度 · {{ memoryPoolRows.length }} 个概念</h3>
            <div class="mk-card__head-right">
              <!-- 账号级记忆与复习（2026-10-24）：本页只列本档案的记忆痕迹，跨路径明细在账号详情。
                   2026-10-31 四轮评审 R8：刷新挪到行尾——插在中间会把「账号级记忆与复习 →」
                   这组词组劈成两半 -->
              <button
                v-if="d.userId"
                type="button"
                class="mk-link"
                title="打开该账号的学习详情 · 记忆与复习：含跨路径概念与到期明细。两处统计方式不同，数字可能不一致"
                @click="goMemoryReview()"
              >账号级记忆与复习 →</button>
              <button
                type="button"
                class="mk-btn mk-btn--sm"
                :disabled="memoryLoading"
                title="重新读取记忆与调度数据"
                @click="loadMemory(true)"
              ><MkLoading v-if="memoryLoading" inline /><template v-else>刷新</template></button>
            </div>
          </div>

          <MkLoading v-if="isLive && memoryLoading && !memoryData" text="正在读取记忆…" />

          <MkEmptyState
            v-else-if="isLive && memoryLoadFailed"
            tone="error"
            title="记忆与调度加载失败"
            description="暂时无法读取该虚拟学习者的记忆数据。"
            action-text="重试"
            compact
            @action="loadMemory(true)"
          />

          <MkEmptyState
            v-else-if="isLive && memoryEmpty"
            title="还没有学到概念"
            description="完成课程后沉淀到这里"
            action-text="去故事池"
            action-tone="quiet"
            compact
            @action="activeTab = 'stories'"
          />

          <template v-else>
            <!-- 表 4 列（原型 VL_MEMORYPOOL 表，index.html 2434-2437）：知识点 / 记忆强度 meter+mono% / 复习到期 / 提取次数。
                 记忆强度＝概念当前保留率（100%）；「保留 N%」文本已按原型换为 meter；数据字段不变（concepts/retention）。
                 第 4 列表头「来源（提取次数）」与列内容一致（后端无来源字段，见 mapMemoryPool 注释）；
                 四个 th 补 scope="col"（审核 2026-10-06 低 [95]） -->
            <div v-if="memoryPoolRows.length" class="mk-table-scroll">
              <table class="mk-table vp-tbl">
                <thead>
                  <tr>
                    <th scope="col">知识点</th>
                    <th scope="col">记忆强度</th>
                    <th scope="col">复习到期</th>
                    <th scope="col">来源（提取次数）</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="row in memoryPoolRows" :key="row.name">
                    <td class="vp-td--strong" :title="row.name">{{ row.name }}</td>
                    <td>
                      <span v-if="row.strength == null" class="mk-na">—</span>
                      <div v-else class="vp-meterrow">
                        <span class="mk-minibar"><i class="mk-minibar__fill" :data-tone="row.tone" :style="{ width: row.strength + '%' }"></i></span>
                        <span class="vp-meterrow__val mono">{{ row.strength }}%</span>
                      </div>
                    </td>
                    <td>{{ row.due }}</td>
                    <td class="vp-td--sub">{{ row.source }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <MkEmptyState
              v-else
              title="还没有学到概念"
              compact
            />

            <!-- 口径披露（#76）：表内只渲染有记忆痕迹的概念（后端按保留率排序截断到 8 条）。
                 2026-12-09：卡头已不再报「共 N 条」（两个量纲挤一行），由本条承担截断披露。 -->
            <p v-if="memoryPoolRows.length && memoryCount > memoryPoolRows.length" class="vp-memory__pool-note">
              仅展示有记忆痕迹的最近 {{ memoryPoolRows.length }} 个概念（共 {{ memoryCount }} 条痕迹），账号级明细见「记忆与复习」
            </p>

            <!-- 记忆保持曲线（Q2/Q8）：到期 / 已掌握概念的保留率随天数衰减 -->
            <div v-if="memoryCurveConcepts.length" class="vp-memory__group">
              <div class="vp-memory__group-head">
                <!-- 坐标轴含义收进卡题 title（2026-11-02 文案清理）：轴刻度只有「第 N 天 / %」，
                     横轴单位与纵轴口径别处没有出口，随卡题悬停给；屏上不再单起一行图例 -->
                <h4 class="vp-memory__group-title" title="横轴为距上次复习天数 · 纵轴为预计还记得的比例">记忆保持曲线</h4>
              </div>
              <div class="vp-memory__curve-legend">
                <span
                  v-for="(item, i) in memoryChartLegend"
                  :key="`mc-${i}-${item.name}`"
                  class="vp-memory__curve-legend-item"
                >
                  <i class="vp-memory__curve-dot" :style="{ background: item.color }" aria-hidden="true"></i>
                  <span class="vp-memory__curve-name" :title="item.name">{{ item.name }}</span>
                  <span class="vp-memory__curve-now" :class="{ 'is-due': item.due }">
                    现在 {{ item.currentPercent }}%<template v-if="item.elapsedDays > 0"> · 已过 {{ item.elapsedDays }} 天</template>
                  </span>
                </span>
              </div>
              <MkChart :option="memoryChartOption" height="240px" />
            </div>

            <!-- 易混淆 / 卡点：已并入上方 4 列表的「记忆强度」列（低强度即卡点），不再单列标签组 -->

            <!-- 最近完成事项（成果物） -->
            <div v-if="memoryCompleted.length" class="vp-memory__group">
              <div class="vp-memory__group-head">
                <h4 class="vp-memory__group-title">最近完成的事</h4>
              </div>
              <div class="vp-memory__completed">
                <div v-for="(c, ci) in memoryCompleted" :key="c.taskId || `mc-${ci}`" class="vp-memory__completed-item">
                  <span class="vp-memory__completed-dot" aria-hidden="true">✓</span>
                  <div class="vp-memory__completed-body">
                    <strong>{{ c.title }}</strong>
                    <span v-if="c.deliverable" class="vp-memory__deliverable">成果：{{ c.deliverable }}</span>
                    <span v-if="c.memoryDelta" class="vp-memory__delta" :title="`自评校准：${c.selfCalibration || '—'}`">
                      记忆：{{ c.memoryDelta }}
                    </span>
                    <span v-if="c.completedAt" class="mk-card__meta">{{ formatMemoryTime(c.completedAt) }}</span>
                  </div>
                </div>
              </div>
            </div>
          </template>
        </section>

        <VirtualProfileStoriesPane v-if="activeTab === 'stories'" :vp="storiesVm" :menu="profileMenu" />

        <VirtualProfileTimelinePane v-if="activeTab === 'timeline'" :vp="timelinePane" />

        <VirtualProfileRunsPane v-if="activeTab === 'runs'" :vp="sessionsVm" />
    </div>

    <!-- 编辑画像 -->
    <VirtualProfileEditProfileModal :vp="personaVm" />

    <!-- 编辑故事（P2-2 前端化：PUT /:id/stories/:storyIndex） -->
    <VirtualProfileEditStoryModal :vp="storiesVm" />

    <!-- 生成故事（2026-10-24 用户「生成故事做的太简单」）：样本 / 方向 / 数量收进一个面板 -->
    <VirtualProfileGenerateModal :vp="storiesVm" :d="d" />

    <!-- 场景诊断（#73）：从故事行内折叠区迁出。列表每行都挂一块「高级诊断 + 原始 JSON」，
         一条故事占三四行高，读起来像调试面板；诊断属于低频深看，收进弹窗。 -->
    <VirtualProfileDiagModal :vp="storiesVm" />

    <!-- 页面级「运行」：复用列表的启动弹窗（选故事 → 建会话并立刻开跑），
         解决「从学习详情反跳进画像后找不到下一步」；启动后回刷本页读数 -->
    <VirtualLearnerLaunch ref="launchRef" @started="onLaunched" />
  </div>

  <div v-else class="mk-page">
    <MkLoading text="正在拉取真实画像…" />
  </div>
</template>

<script lang="ts">
/**
 * 记忆保持曲线（Q2 记忆看板）纯函数：ECharts option 构造器与配色取色。
 * 2026-12-14 结构拆分：实现迁至 ./virtual-profile/memoryCurve.ts；
 * 此处按原导出名 re-export，维持单测的导入路径（virtual-profile.memory-curve.test.ts）不变。
 */
export {
  MEMORY_CURVE_COLORS,
  buildMemoryRetentionChartOption,
  memoryCurveColor
} from './virtual-profile/memoryCurve'
export type { MemoryCurveConcept } from './virtual-profile/memoryCurve'
</script>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { subPage, isLive } from './store'
import { liveRefreshSeq } from './live'
import { formatTime } from './cockpitFormat'
import { useRowMenu } from './useRowMenu'
import MkSubTabs from '@/components/mk/MkSubTabs.vue'
import MkDetailHero from '@/components/mk/MkDetailHero.vue'
import MkEmptyState from '@/components/mk/MkEmptyState.vue'
import MkLoading from '@/components/mk/MkLoading.vue'
import MkSkeleton from '@/components/mk/MkSkeleton.vue'
import MkChart from '@/components/mk/MkChart.vue'
import RunStateBadge from './RunStateBadge.vue'
import VirtualLearnerLaunch from './VirtualLearnerLaunch.vue'
import VirtualProfilePersonaPane from './virtual-profile/VirtualProfilePersonaPane.vue'
import VirtualProfileBudgetPane from './virtual-profile/VirtualProfileBudgetPane.vue'
import VirtualProfileStoriesPane from './virtual-profile/VirtualProfileStoriesPane.vue'
import VirtualProfileTimelinePane, { type TimelinePaneController } from './virtual-profile/VirtualProfileTimelinePane.vue'
import VirtualProfileRunsPane from './virtual-profile/VirtualProfileRunsPane.vue'
import VirtualProfileEditProfileModal from './virtual-profile/VirtualProfileEditProfileModal.vue'
import VirtualProfileEditStoryModal from './virtual-profile/VirtualProfileEditStoryModal.vue'
import VirtualProfileGenerateModal from './virtual-profile/VirtualProfileGenerateModal.vue'
import VirtualProfileDiagModal from './virtual-profile/VirtualProfileDiagModal.vue'
import {
  formatMemoryTime,
  formatRunResult,
  runReadings,
  runReadingsTitle,
  vlabRunLabel
} from './virtual-profile/format'
import type { ProfileTab } from './virtual-profile/types'
import type { PersonaPaneController } from './virtual-profile/VirtualProfilePersonaPane.vue'
import { useVirtualProfileDetail } from '@/composables/admin/useVirtualProfileDetail'
import { useVirtualProfileNav } from '@/composables/admin/useVirtualProfileNav'
import { useVirtualProfileSessions } from '@/composables/admin/useVirtualProfileSessions'
import { useVirtualProfileStories } from '@/composables/admin/useVirtualProfileStories'
import { useVirtualProfileOverview } from '@/composables/admin/useVirtualProfileOverview'
import { useVirtualProfileMemory } from '@/composables/admin/useVirtualProfileMemory'
import { useVirtualProfileBudget } from '@/composables/admin/useVirtualProfileBudget'
import { useVirtualProfilePersona } from '@/composables/admin/useVirtualProfilePersona'

/*
 * ===== 结构（2026-12-14 拆分）=====
 * 本 SFC 只保留：页面壳（错误/骨架/主体三态）、页头 MkDetailHero、二级页签与统一操作台、
 * 概览 pane、记忆与调度 pane，以及各区块的组合式函数装配（单一实例状态都在这里创建一次）。
 * 故事池 / 运行记录 / 模拟日程 / 画像 / 运行预算 pane 与四个弹窗在 ./virtual-profile/ 子组件；
 * 数据与交互逻辑在 src/composables/admin/useVirtualProfile*.ts。
 * 概览与记忆 pane 仍留在本文件：virtual-profile.overview / hierarchy 单测以 shallowMount 挂载本 SFC
 * 并直接断言这两块的 DOM（子组件会被整体桩掉），属源码契约锁死区域，未迁移。
 */

/** 当前页签（单实例）：页签行、工具台与各 pane 的显隐都由它决定 */
const activeTab = ref<ProfileTab>('overview')

const detail = useVirtualProfileDetail()
const {
  liveDetail,
  d,
  stories,
  detailError,
  fallbackNotice,
  levelLabel,
  goalText,
  heroSourceLabel,
  heroStoryText,
  loadDetail,
  retryStories,
  onTimelineChanged
} = detail

const nav = useVirtualProfileNav({ d })
const { goRealLearner, goMemoryReview, goSourceCard, openProjection } = nav

const sessionsVm = useVirtualProfileSessions({ d, loadDetail })
const {
  allRuns,
  activeSessionId,
  runDisplayState,
  lifeLabel,
  lifeTone,
  lifeHint,
  heroMenuControls,
  sessionBusy,
  runLifeAction,
  goCockpit,
  openSessionCockpit,
  runsFilter,
  runFilterOptions,
  timelineSessionId,
  timelineSessionOptions,
  timelineSelectOptions
} = sessionsVm

/* ---- 页面级「运行」：复用列表的启动弹窗（选故事 → 建会话并立刻开跑） ----
   launchRef 必须在模板里的 VirtualLearnerLaunch 上；openLaunch 是页头主按钮与「下一步」的落点。 */
const launchRef = ref<InstanceType<typeof VirtualLearnerLaunch> | null>(null)
/** 页面级「发起实验」：复用列表的启动抽屉（选择故事 / 模式 / 对抗度） */
function openLaunch() {
  const cur = subPage.value
  if (!cur || !d.value) return
  if (!stories.value.length) {
    // 按钮本身已禁用；保留兜底：没有故事时把用户送到能生成故事的地方
    activeTab.value = 'stories'
    return
  }
  launchRef.value?.open({ id: cur.id, name: d.value.name, storyCount: stories.value.length })
}
/** 抽屉入口（故事行「运行此故事」复用）：带 storyId 时预选该故事 */
function openLaunchDrawer(payload: { id: string; name: string; storyCount: number }, storyId?: string) {
  launchRef.value?.open(payload, storyId)
}
/** 发起成功：cockpit 档直接进座舱（发车即开车）；background 档留在本页回刷读数。 */
function onLaunched(session: Record<string, unknown>, action: 'cockpit' | 'background' = 'background') {
  void loadDetail(subPage.value?.id, true)
  const sessionId = String(session.id || session.sessionId || '')
  if (action === 'cockpit' && sessionId) openSessionCockpit(sessionId)
}

const storiesVm = useVirtualProfileStories({
  d,
  stories,
  storiesLoadFailed: detail.storiesLoadFailed,
  selectedStoryId: detail.selectedStoryId,
  pausedSessionIds: sessionsVm.pausedSessionIds,
  loadDetail,
  retryStories,
  openProjection,
  openSessionCockpit,
  openLaunchDrawer
})
const { storyFilter, storyFilterOptions, genBusy, genProgress, openGenerate } = storiesVm

const memory = useVirtualProfileMemory()
const {
  memoryData,
  memoryLoading,
  memoryLoadFailed,
  memoryEmpty,
  memoryPoolRows,
  memoryCount,
  memoryCompleted,
  memoryCurveConcepts,
  memoryChartLegend,
  memoryChartOption,
  loadMemory
} = memory

const {
  topScene,
  topSceneEmpty,
  latestRun,
  nextStep,
  runSummary,
  runSummaryTitle,
  loopStages,
  lsmRows,
  loadCaliberNote,
  abilityDimensions
} = useVirtualProfileOverview({
  d,
  allRuns,
  stories,
  memoryData,
  activeSessionId,
  goCockpit,
  openLaunch,
  activeTab,
  learnerMetrics: detail.learnerMetrics,
  learnerMetricsAt: detail.learnerMetricsAt
})

const budgetVm = useVirtualProfileBudget({ liveDetail, loadDetail })
const personaVm = useVirtualProfilePersona({ liveDetail, loadDetail })
const { editOpen } = personaVm

/* ---- 运行预算 / 编辑画像表单的脏检与回填都在各自组合式函数内（watch 在这里挂载） ---- */

/* ===== 页签与工具台（页级派生）===== */
const tabs = computed(() => {
  const list: Array<{ key: ProfileTab; label: string; count?: number; title?: string }> = [
    { key: 'overview', label: '概览', title: '最近运行、教学闭环与下一步' },
    // 画像紧随概览（2026-12-01 对齐真用户侧「概览 / 画像 / …」）：回答「这个人是谁」，是读故事前的第一层
    { key: 'profile', label: '画像', title: '人物背景、长期倾向与画像字段' },
    // 角标取故事总数，不跟随筛选变化；筛选命中数在故事池的筛选 pills 里单独给
    { key: 'stories', label: '故事池', count: stories.value.length, title: '故事决定这一轮模拟的学习需求；每个故事可单独设置预算' },
    { key: 'runs', label: '运行记录', count: (d.value?.runs || []).length, title: '每次运行的阶段、结果与查看入口' },
    { key: 'timeline', label: '模拟日程', title: '按模拟日历推进并查看每日负荷' },
    // 与真用户侧「记忆与调度」同名同序（2026-12-01 走查）；角标与卡头同口径（#76）
    { key: 'memory', label: '记忆与调度', count: memoryPoolRows.value.length, title: '这个虚拟学习者记住了什么' },
    /* 运行预算（2026-10-21 用户「不放在画像里面，单独开一个 tab」）：配置是"下次跑用什么默认值"，
       与画像（这个人是谁）不是一件事。已下线虚拟学习者没有可跑的会话，不显示该页签。 */
    ...(isLive.value ? [{ key: 'budget' as const, label: '默认预算', title: '单个故事未单独设置时的默认重试、回合与对抗度' }] : [])
  ]
  return list
})
/** 操作台是否有内容：主动作（stories 生成故事 / memory 刷新）或视图筛选（stories 状态 / runs 流水）
    存在的 tab 才渲染整行；日程/画像等无操作 tab 不出现空行（账号级 ⋯ 在 tabs 行右端常驻） */
/* 2026-10-31 三轮评审 P2：memory 不再进工具台——该页签没有筛选器，整行只剩右侧一个
   刷新，读作「空筛选容器」；刷新移入记忆池卡头（mk-card__head-right）。 */
const hasToolbar = computed(() =>
  activeTab.value === 'stories'
  || (activeTab.value === 'runs' && allRuns.value.length > 0)
)

/* ---- 头部「更多操作」⋯ 菜单（复用行内菜单模型：点击外部/Esc/方向键关闭，fixed 定位防裁切） ----
   故事池行内菜单与页头共用同一份 openMenu（单实例），同时只会有一个菜单打开。 */
const { openMenu, toggleMenu, closeMenu, popStyle } = useRowMenu()
const profileMenu = { openMenu, toggleMenu, closeMenu, popStyle }

/* ---- 子组件控制器：把同一份 ref/函数按区块打包（显式 props，不用 provide/inject） ---- */
const personaPane: PersonaPaneController = {
  d,
  heroSourceLabel,
  heroStoryText,
  topScene,
  topSceneEmpty,
  goalText,
  abilityDimensions
}
const timelinePane: TimelinePaneController = {
  timelineSessionId,
  timelineSessionOptions,
  timelineSelectOptions,
  openLaunch,
  onTimelineChanged
}

/* ===== 页级加载编排（子组合式函数各自只看自己的接口，跨块顺序写在这里） ===== */
// 换虚拟人：详情与记忆池一起重拉；记忆池先清，避免新详情页短暂渲染上一个人的记忆数据
watch(
  () => subPage.value?.id,
  async (id) => {
    if (id) {
      memoryData.value = null
      memoryLoadFailed.value = false
      await loadDetail(id)
      void loadMemory(false)
    }
  },
  { immediate: true }
)

/* 顶栏刷新（liveRefreshSeq）：详情与记忆池都重拉，与换人时的加载组合保持一致。
   quiet=true 不撤 liveDetail，避免手动刷新把整页打成骨架。 */
watch(liveRefreshSeq, () => {
  const id = subPage.value?.id
  if (!id) return
  void loadDetail(id, true)
  void loadMemory(true)
})
</script>

<style scoped>
/* 只覆写区块堆叠节拍；内边距跟随 .mk-page 的 --mk-page-pad-*（基础 20/20/48、
   紧凑 16/16/32、≥2000px 26/32/56）——此前写死 18/22/28 与 1100px 档 16px，
   逐档偏离 token，左右与顶栏 20px 竖线差 2px（审核 2026-10-06 低 [93]） */
.vp {
  gap: var(--wf-space-4);
}
/* 首次加载骨架（列表缓存尚未给出 d）：与 LearnerDetail 的 .ld-skel 同构 */
.vp-skel { display: grid; gap: var(--wf-space-4); }
/* 页头身份区走共享 MkDetailHero（与 LearnerDetail 同源）：52px 圆形头像，tone=learner
   紫色与列表 MkCellAvatar tone=virtual 同一语义色（2026-11-12 由页私有 .mk-entity 切换）。 */
.vp-top__level { font-size: var(--mk-fs-micro); color: var(--mk-faint); font-weight: 700; }
/* 页头主操作走 MkDetailHero 的 #actions（.mk-hero__actions） */
/* 生命周期状态徽章（vlab-controls 唯一语义：进行中/已暂停/已失败/已终止/已完成…）
   语气对齐原型 statusPill（.pill--ok/--warn/--bad/--mute）：tone 底 + currentColor 圆点 */
.vp-life {
  display: inline-flex;
  align-items: center;
  gap: var(--wf-space-1);
  padding: 2px 9px;
  border-radius: var(--wf-radius-sm);
  border: 1px solid transparent;
  background: var(--mk-surface-3);
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  color: var(--mk-muted);
  white-space: nowrap;
}
.vp-life__dot { width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
.vp-life--ok { background: var(--mk-green-bg); color: var(--mk-green); }
.vp-life--warn { background: var(--mk-amber-bg); color: var(--mk-amber); }
.vp-life--bad { background: var(--mk-red-bg); color: var(--mk-red); }
.vp-life--muted { background: var(--mk-surface-3); color: var(--mk-muted); }

/* 故事池空态（与全站空数据态同一语言） */
/* 身份区：长期倾向（随名字走，不再挤统计条） */
.vp-top__goal {
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  color: var(--mk-muted);
  background: var(--mk-surface-2);
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-sm);
  padding: 2px 10px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 420px;
}
/* 工作流指引 */

/* tabs 行右端常驻账号级 ⋯ 操作（页签本体是共享 MkSubTabs 下划线式）。
   与 LearnerDetail 的 .ld-tabbar 同构：页签吃掉剩余宽度，右组不换行挤压页签。 */
.vp-tabsrow { display: flex; flex-wrap: wrap; align-items: center; gap: 8px var(--wf-space-3); }
.vp-tabsrow :deep(.mk-subtabs) { flex: 1 1 auto; min-width: 0; }
/* 2026-12-06：右端 ⋯ 已撤（跨页动作归头卡），__actions/__ops 两条选择器随之删除 */
/* 内联空态已改用共享 .mk-empty--line（审核 2026-10-06 低 [97]）：原 .vp-none 私有基类删除 */

.vp-body { display: grid; gap: var(--wf-space-4); }

/* ===== 概览 pane（原型 renderVLearnerDetail index.html:2403-2482）=====
   版式对齐 LearnerDetail：左 2fr 主内容（闭环 + 读数），右 1fr 侧栏（下一步 + 最近运行）。
   页级读数条已撤（2026-11-12），loop（1708-1722）+ lsm（1723-1737）全部走 --mk-* token。 */

.vp-cardbody { padding: 4px 16px 16px; }
.vp-overview {
  display: grid;
  grid-template-columns: minmax(0, 2fr) minmax(0, 1fr);
  gap: var(--wf-space-4);
  align-items: start;
}
.vp-overview__main,
.vp-overview__side { display: grid; gap: var(--wf-space-4); align-content: start; min-width: 0; }
/* 概览「下一步」：一句话 + 一颗动作，替掉原先只复读画像类型的空卡 */
.vp-next__body { display: grid; gap: var(--wf-space-2); justify-items: start; }
.vp-next__hint { margin: 0; color: var(--mk-muted); font-size: var(--mk-fs-body); line-height: 1.55; }

/* 教学闭环条（复刻 Overview.vue 的 .loop）：宽屏 5 环可收缩；≤700 竖向整卡（同 Overview B-F3）。 */
.loop { display: flex; align-items: stretch; gap: 6px; overflow-x: auto; padding: 4px 0; min-width: 0; }
.loop__arrow { display: grid; place-items: center; flex: none; color: var(--mk-faint); font-size: var(--mk-fs-emphasis); }
.loop__step { flex: 1 1 0; min-width: 0; display: grid; gap: var(--wf-space-1); padding: 10px 11px; border: 1px solid var(--mk-line); border-radius: var(--wf-radius-xl); background: var(--mk-surface); }
.loop__step--active { border-color: var(--mk-blue); background: var(--mk-blue-bg); }
.loop__step--done { border-color: color-mix(in srgb, var(--mk-green) 34%, var(--mk-line)); }
.loop__step--alert { border-color: color-mix(in srgb, var(--mk-amber) 42%, var(--mk-line)); background: var(--mk-amber-bg); }
/* 零运行：待办环用虚线，与「已完成」的绿边区分开 */
.loop__step--idle { border-style: dashed; }
.loop__no { font-size: var(--mk-fs-micro); color: var(--mk-faint); }
.loop__name { font-weight: 700; font-size: var(--mk-fs-emphasis); color: var(--mk-ink); }
.loop__meta { font-size: var(--mk-fs-micro); color: var(--mk-muted); line-height: 1.45; overflow-wrap: anywhere; text-wrap: balance; }
.loop__val { font-variant-numeric: tabular-nums; font-weight: 700; color: var(--mk-ink); }
/* 2026-12-18 B-MOBILE-02：390 下 5 环挤成 42px 竖条 → 与 Overview 同口径竖向整卡，箭头转 90° 指向下一环。 */
@media (max-width: 700px) {
  .loop { flex-direction: column; overflow-x: visible; }
  .loop__step { flex: 0 0 auto; }
  .loop__arrow { width: 22px; height: 22px; align-self: center; transform: rotate(90deg); }
}

/* 概览「最近运行」：故事 + 终态徽章一行，读数第二行（文案与运行页签同源） */
.vp-lastrun { display: grid; gap: var(--wf-space-2); min-width: 0; }
.vp-lastrun__row { display: flex; align-items: center; gap: var(--wf-space-2); min-width: 0; }
.vp-lastrun__story {
  min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis;
  font-weight: 600; color: var(--mk-ink);
}
.vp-lastrun__row > .rs-badge { flex: none; }
.vp-lastrun__meta,
.vp-lastrun__task {
  overflow: hidden; white-space: nowrap; text-overflow: ellipsis;
  font-size: var(--mk-fs-micro);
}
.vp-lastrun__meta { color: var(--mk-muted); }
.vp-lastrun__task { color: var(--mk-faint); }
/* #45：座舱入口用 mk-link 的观感，但左对齐成第三行（不跟随右浮动） */
.vp-lastrun__cockpit { justify-self: start; font-size: var(--mk-fs-micro); }
/* 通过率 / 覆盖场景：页级读数条撤除后的落点，以细线与运行详情分档 */
.vp-lastrun__summary {
  margin: 4px 0 0;
  padding-top: 8px;
  border-top: 1px dashed var(--mk-line);
  color: var(--mk-faint);
  font-size: var(--mk-fs-micro);
  font-variant-numeric: tabular-nums;
}

/* 学习状态读数：4 列紧凑指标格（2026-12-01 走查）。
   原先每条一行超宽轨，4 条横条在宽屏拉成 4 条长线；收成与「学习总结」同档的 4 格，
   数值、参考带与细轨同格读完。 */
.lsm { display: grid; gap: var(--wf-space-2); }
.lsm--grid { grid-template-columns: repeat(4, minmax(0, 1fr)); }
.lsm__cell {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: baseline;
  gap: var(--wf-space-1) var(--wf-space-2);
  padding: 9px 10px;
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-lg);
  background: var(--mk-surface);
  min-width: 0;
}
.lsm__label { font-size: var(--mk-fs-micro); color: var(--mk-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.lsm__value { grid-row: 2; font-size: var(--mk-fs-emphasis); font-weight: 700; font-variant-numeric: tabular-nums; color: var(--mk-ink); }
.lsm__cell .mk-badge { grid-row: 1; justify-self: end; font-size: var(--mk-fs-micro); }
.lsm__track {
  grid-column: 1 / -1;
  display: block; height: 4px; border-radius: var(--wf-radius-pill);
  background: var(--mk-minibar-bg); overflow: hidden;
}
.lsm__track i { display: block; height: 100%; border-radius: var(--wf-radius-pill); background: var(--mk-blue); }
.lsm__track i[data-tone='ok'] { background: var(--mk-green); }
.lsm__track i[data-tone='warn'] { background: var(--mk-amber); }
.lsm__track i[data-tone='bad'] { background: var(--mk-red); }
@media (max-width: 1100px) {
  .lsm--grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}

/* 记忆池 4 列表（原型 VL_MEMORYPOOL 表 index.html:2434-2437）：强度＝mk-minibar，来源列次要文字色 */
.vp-tbl { width: 100%; table-layout: fixed; }
.vp-tbl th:nth-child(1) { width: 38%; }
.vp-tbl th:nth-child(2) { width: 28%; }
.vp-tbl th:nth-child(3) { width: 16%; }
.vp-tbl th:nth-child(4) { width: 18%; }
.vp-tbl td, .vp-tbl th { vertical-align: middle; }
.vp-td--strong { font-weight: 700; color: var(--mk-ink); }
.vp-td--sub { font-size: var(--mk-fs-micro); color: var(--mk-muted); }
.vp-meterrow { display: inline-flex; align-items: center; gap: var(--wf-space-2); min-width: 132px; }
.vp-meterrow .mk-minibar { width: 96px; flex: none; }
.vp-meterrow__val { font-size: var(--mk-fs-micro); color: var(--mk-muted); font-variant-numeric: tabular-nums; }

/* 头卡 ⋯：与同排 mk-btn 同高同框（默认 mk-menu__btn 是 28×28 的透明角标，
   放在页头动作区里比旁边的按钮矮一头）。 */
.vp-hero__more .mk-menu__btn {
  width: var(--mk-ctrl-h);
  height: var(--mk-ctrl-h);
  border-color: var(--mk-line);
  border-radius: var(--wf-radius-sm);
  color: var(--mk-muted);
}

/* 窄屏两栏堆叠（与 LearnerDetail 1100px 断点同档）：主内容在前，侧栏在后 */
@media (max-width: 1100px) {
  .vp-overview { grid-template-columns: 1fr; }
}
/* .mk-card__foot 基础规则与暗色已提升为全局（见 shared.css）；此处仅保留本页的宽屏内边距档位 */

/* ===== 统一操作台（tabs 下一行；主动作 | 视图筛选 两段固定槽位；账号级 ⋯ 在 tabs 行右端） ===== */
.vp-toolbar {
  display: flex;
  align-items: center;
  gap: var(--wf-space-2);
  flex-wrap: wrap;
  padding: 8px 14px;
  background: var(--mk-surface);
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-xl);
}
.vp-toolbar__spacer { flex: 1 1 auto; min-width: 0; }
/* 故事池状态过滤 chips（操作台「视图筛选」槽；对齐一级页 vl-filters） */
.vp-filters { display: flex; align-items: center; gap: var(--wf-space-1); flex-wrap: wrap; }
/* 计数继承胶囊文字色即可：原 opacity .75 在激活蓝底上只有 2.96:1，取消透明。 */
.vp-filter-count { font-weight: 700; margin-left: 2px; }

/* ===== 记忆池 ===== */
.vp-memory__group {
  padding: 4px 18px 18px;
}
.vp-memory__group-head {
  display: flex;
  align-items: baseline;
  gap: var(--wf-space-2);
  margin-bottom: 10px;
}
.vp-memory__group-title {
  margin: 0;
  font-size: var(--mk-fs-body);
  font-weight: 700;
  color: var(--mk-ink);
}
.vp-memory__curve-legend {
  display: flex;
  flex-wrap: wrap;
  gap: var(--wf-space-2) var(--wf-space-4);
  margin-bottom: 10px;
}
.vp-memory__curve-legend-item {
  display: inline-flex;
  align-items: center;
  gap: var(--wf-space-1);
  font-size: var(--mk-fs-micro);
  min-width: 0;
}
.vp-memory__curve-dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  flex-shrink: 0;
}
.vp-memory__curve-name {
  font-weight: 700;
  color: var(--mk-ink);
  max-width: 180px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.vp-memory__curve-now {
  color: var(--mk-faint);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.vp-memory__curve-now.is-due { color: var(--mk-amber); font-weight: 700; }
/* 记忆池口径披露（#76）：表内行数 ≠ 卡头四桶合计时说明差别 */
.vp-memory__pool-note {
  margin: 8px 0 0;
  padding: 0 18px;
  font-size: var(--mk-fs-micro);
  color: var(--mk-faint);
  line-height: 1.6;
}
.vp-memory__completed {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--wf-space-2);
}
@media (max-width: 1100px) {
  .vp-memory__completed { grid-template-columns: 1fr; }
}
.vp-memory__completed-item {
  display: flex;
  align-items: flex-start;
  gap: var(--wf-space-2);
  padding: 10px 12px;
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-xl);
  background: var(--mk-surface);
}
.vp-memory__completed-dot {
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: var(--mk-green-bg);
  color: var(--mk-green);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: var(--mk-fs-micro);
  font-weight: 800;
  flex-shrink: 0;
  margin-top: 2px;
}
.vp-memory__completed-body {
  display: grid;
  gap: 3px;
  min-width: 0;
}
.vp-memory__completed-body strong { font-size: var(--mk-fs-body); color: var(--mk-ink); }
.vp-memory__deliverable {
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
}
.vp-memory__delta {
  font-size: var(--mk-fs-micro);
  color: var(--mk-faint);
}

/* ========== 大屏/4K 适配（全站 mk 体系档位：≥2000px 字号放大；zoom 档 ≥2800px→1.15、≥3600px→1.3） ========== */
@media (min-width: 2000px) {
  .vp-top__level { font-size: var(--mk-fs-micro); }
}
@media (min-width: 2800px) {
  .vp-top__level { font-size: var(--mk-fs-micro); }
}
@media (min-width: 3600px) {
  .vp-top__level { font-size: var(--mk-fs-emphasis); }
}

/* ================= 暗色模式（D1 补完）：虚拟画像页 ================= */
html[data-theme='dark'] {
  /* （原 .vp-top/.vp-tab/.vp-tab.is-active 死选择器已删：模板用的是 vp-tabsrow/vp-tabs/vp-tab__count，
     这三条从未命中任何元素）
     （chip/标签/徽章/kv/记忆统计/完成项等已 token 化：--mk-surface/-line/-green-bg 等随主题自适应，
     原逐一覆写已随之删除。）
     2026-12-06：原这里把 is-selected 又铺回蓝底蓝框——深色主题下「复选框没勾、整条发蓝」
     就是从这里来的；选中态现只由左侧 2px 蓝轨表达，无需暗色覆写。 */
}
</style>
