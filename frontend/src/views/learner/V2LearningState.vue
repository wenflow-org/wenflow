<template>
  <div class="state v2-page">
    <V2Nav />

    <main class="state__main">
      <!-- 页头：2026-11-30 走查撤掉右上角三合一 KPI 胶囊——
           连续天数/近 7 天分钟在学习台「近 7 天节奏」已有，已掌握知识点就在本页掌握分布；
           重复展示只会让页头头重脚轻。页头只留页名，页面聚焦趋势 + 建议 + 复习与掌握。 -->
      <header class="state__head">
        <div>
          <h1>学习状态</h1>
        </div>
      </header>

      <div class="state__grid">
        <!-- 全空态整卡（2026-11-06 走查）：趋势 / AI 建议 / 复习 / 掌握此前四张卡各说一遍
             「完成第一次学习后…」，PC 双栏还因 advisory order:-1 提前产生两处空洞；
             真新用户（无趋势数据且三 KPI 全 0）收成一张卡说完状态 + 唯一出口 -->
        <section v-if="stateLoading || stateReloading" class="state__hero chart__loading" role="status">
          <p>{{ stateReloading ? '正在重新读取你的学习记录…' : '正在读取你的学习记录…' }}</p>
          <SkeletonLoader variant="lines" :count="2" />
        </section>
        <section v-else-if="stateAllFailed" class="state__hero">
          <V2ResultState tone="error" title="学习状态加载失败" description="网络或服务暂时不可用，请稍后再试。" action-text="重新加载" :busy="stateReloading" @action="reloadAll" />
        </section>
        <section v-else-if="stateEmpty" class="state__hero">
          <!-- R13：空态主 CTA 与 /knowledge-map 的空态入口保持同一落点——直达 /goal-conversation，
               不再中转同样为空的 /learning-paths（用户还得在那里再点一次「规划第一个目标」）。 -->
          <V2ResultState
            tone="empty"
            title="还没有学习状态"
            description="完成一次学习后，这里会记录节奏与掌握情况。"
            action-text="开始规划"
            @action="router.push('/goal-conversation')"
          />
        </section>
        <template v-else>
        <div class="state__col">
          <LearningStateErrorBlock v-if="sessionsLoaded && !sessionsOk" class="card state__inline-error" title="学习时长与连续天数暂时无法读取" @retry="loadSessions" />
          <!-- 趋势图（PC 满宽：图表吃满容器，下方再切 60/40 双栏） -->
          <section class="card band state__trend">
            <div class="band__head">
              <div class="band__title">
                <strong>学习负荷 · 学习疲劳 · 整体状态</strong>
                <!-- 指标说明从页底独立大卡收进标题旁 ⓘ（2026-11-05 屏效比）：静态帮助文档看一次就够，
                     常驻页底吃 ~260px；点开才展开（details 原生键盘可达，读屏可展开） -->
                <details ref="helpDetailsEl" class="band__help">
                  <summary class="band__help-btn" aria-label="指标说明" title="指标说明">ⓘ</summary>
                  <ul class="legend">
                    <li><b class="dot dot--blue"></b>学习负荷：长期学习压力的累积，越高说明负荷越重，变化平缓</li>
                    <li><b class="dot dot--purple"></b>学习疲劳：近期学习压力的累积，变化较快</li>
                    <!-- 积累期档位补进图例（state/iphone/1）：负荷基座未成熟（mature=false，冷启动
                         爬升期）时整体状态刻意显示「积累中」（见 toneOf 的 mature 分支，与
                         /state/warnings、建议引擎同判据），只写三档阈值会让 -14.42「积累中」的
                         用户按图例读成「需要休息」档——补一行积累期的说明 -->
                    <!-- 内部算法式（「整体状态＝学习负荷 − 疲劳」/ 疲劳÷负荷阈值）不再直出（2026-11-06 审计 §7.1；
                         2026-12-16 设计契约·人话化：公式与 0.85/1.15 阈值只留代码与注释，用户只看到三档人话与建议） -->
                    <li><b class="dot dot--green"></b>整体状态：综合近期疲劳与长期负荷，分为精力充沛、最优训练区、需要减量三档，并给出当天安排建议</li>
                    <!-- 色点只是「颜色→哪条线」的索引（2026-12-09）：下面两条讲的是读数口径，
                         与折线颜色无关，原先也挂着蓝点，等于说「这两条是学习负荷线」。
                         去掉色点（.legend--plain 只缩进对齐），口径本身原样保留。 -->
                    <li class="legend__plain">四项为最近一次状态读数</li>
                    <li class="legend__plain">数据积累期显示「积累中」，暂不定档</li>
                    <!-- 两种尺度（2026-11-22 UI 走查，2026-11-23 补单位；2026-11-29 走查修正）：
                         2026-12-16 设计契约·人话化：不再向用户解释 −100~+100 / 0–100 量纲，只提示看各自趋势、不做横向比较。 -->
                    <li class="legend__plain">各指标刻度不同，看各自的变化趋势即可，不必横向比较</li>
                    <li v-if="rangeClamped" class="legend__plain legend__range-note">近 {{ effectiveRange }} 天窗口里只有 {{ observedDayCount }} 天有记录<template v-if="stateDayCount < observedDayCount">（其中 {{ stateDayCount }} 天有状态读数）</template>，横轴已按实际范围收紧。</li>
                    <li v-if="stateDayCount > 0 && !(ktlLineD.includes('L') || lfLineD.includes('L') || lsbLineD.includes('L'))" class="legend__plain legend__sparse-note">状态折线需要相邻 2 天都有读数；当前有 {{ stateDayCount }} 天有状态读数，图中只显示读数点。</li>
                  </ul>
                </details>
                <!-- 「近 N 天」实画跨度小字已删（2026-11-06 走查）：右侧就是 [近7天|近30天] 切换器，
                     标题旁再写一份「近 3 天」（单日数据时的实画跨度）与切换器互相矛盾。
                     实画天数仍保留在读屏口径 trendAriaLabel 里，没丢口径只是不双写 -->
              </div>
              <!-- 窗口选择器只在真的有图可切时出现（2026-11-06 审计 §5 + 空态口径）：
                   空态/加载中/加载失败时图区是一块说明，切换器切的是不存在的曲线（死开关）；
                   数据不足 42 天时两档是同一条图，90 天档也不出现（2026-09-27 外部走查） -->
              <div v-if="showRangeSeg && hasAnyLoad" class="band__extra">
                <!-- role+aria-pressed（2026-09-27 a11y）：纯视觉的选中底色读屏听不出，与图谱页层级分段同口径 -->
                <div class="seg" role="group" aria-label="趋势时间窗口">
                  <button type="button" class="seg__item" :class="{ 'seg__item--on': effectiveRange === RECENT_WINDOW_DAYS }" :aria-pressed="effectiveRange === RECENT_WINDOW_DAYS" @click="setRange(RECENT_WINDOW_DAYS)">{{ RECENT_WINDOW_LABEL }}</button>
                  <button type="button" class="seg__item" :class="{ 'seg__item--on': effectiveRange === 30 }" :aria-pressed="effectiveRange === 30" @click="setRange(30)">近 30 天</button>
                  <button v-if="historyDays > 42" type="button" class="seg__item" :class="{ 'seg__item--on': effectiveRange === 90 }" :aria-pressed="effectiveRange === 90" @click="setRange(90)">近 90 天</button>
                </div>
              </div>
            </div>

            <div class="band__body">
            <!-- 空态（无任何学习状态数据）：不渲染「当前状态四项」与图例——它们是为一张还没画出来的图
                 准备的注脚，先摆出来只会让人以为下面有图（2026-10-15 走查）。空态只留一块说明。
                 当前状态四项（原体检卡 vitals：整体状态主指标 + 学习压力/学习负荷/疲劳程度）：
                 原型该屏只认三张 KPI 卡（连续天数/近 7 天分钟/已掌握知识点），这四项不删、
                 降级为趋势卡内的状态 meta 行——图里画的就是这四个指标，放这里口径自洽 -->
            <!-- 当前状态四项（2026-11-05 屏效比「指标即图例」）：原「主指标 + 行内条」加下方
                 独立图例行，同一组指标名在一张卡里出现两遍；现改为 2×2 网格，图例圆点直接
                 标在指标名前——独立图例行随之删除，只留它独有的虚线阈值说明 -->
            <!-- 双行小卡（2026-11-05 用户定稿）：上行=圆点+指标名，下行=数值+标签。
                 此前四项单行 flex-wrap，长标签掉第二行、短标签不换行，左右两列一高一低；
                 数值统一深色——圆点与标签承担颜色，数字不再跟折线颜色打架 -->
            <div v-if="hasAnyLoad" class="vitals vitals--meta">
              <div v-if="vitalsLoading" class="vitals__loading">
                <SkeletonLoader variant="lines" :count="1" />
              </div>
              <template v-else>
                <span v-for="m in metricCards" :key="m.key" class="vitals__item" :title="m.tip">
                  <span class="vitals__head">
                    <i class="ff-dot" :class="dotClsOf(m.key)" aria-hidden="true"></i>
                    <small>{{ m.label }}</small>
                  </span>
                  <span class="vitals__foot">
                    <b>{{ m.value }}<i v-if="m.unit"> {{ m.unit }}</i></b>
                    <span class="metric__note" :class="`metric__note--${m.tone}`">{{ m.note }}</span>
                  </span>
                </span>
              </template>
            </div>

            <p
              v-if="hasAnyLoad && statusVerdict"
              class="vitals__verdict"
              :class="`vitals__verdict--${statusVerdict.tone}`"
              role="status"
            >{{ statusVerdict.text }}</p>

            <div v-if="trendLoading" class="chart__loading"><SkeletonLoader variant="lines" :count="3" /></div>
            <LearningStateErrorBlock v-else-if="trendError" title="学习趋势暂时无法读取" @retry="loadTrends" />
            <LearningStateTrendEmpty v-else-if="!hasAnyLoad" :has-learning-record="hasLearningRecord" />
            <template v-else>
              <!-- 触屏补 touchstart/touchmove（2026-09-27 a11y）：历史值此前只认 mousemove，
                   手机上永远看不到。不 preventDefault，手势仍归页面滚动。
                   键盘补 tabindex + 方向键（EG22）：读屏/键盘用户此前无法切换日期，
                   aria-live 播报区永不触发；方向键移动 hoverDay，Home/End 跳到首/末。 -->
              <div
                ref="chartRootRef"
                class="ff-chart"
                role="img"
                :aria-label="trendAriaLabel"
                tabindex="0"
                @mousemove="onChartHover" @touchstart="onChartHover" @touchmove="onChartHover" @mouseleave="hoverDay = null"
                @keydown.left.prevent="moveHover(-1)"
                @keydown.right.prevent="moveHover(1)"
                @keydown.home.prevent="moveHoverTo(0)"
                @keydown.end.prevent="moveHoverTo(points.length - 1)"
                @blur="hoverDay = null"
              >
                <!-- y 轴刻度（原型 wf-trend__yaxis）：贴左留白的绝对定位标签，与 5 条网格线同位 -->
                <div class="ff-yaxis" aria-hidden="true">
                  <span v-for="t in yTicks" :key="t.top" :style="{ top: t.top + '%' }">{{ t.text }}</span>
                </div>
                <!-- 图内只保留曲线/柱与本轮 hover 游标；阈值与读数说明都在 ⓘ 和浮层里 -->
                <svg :viewBox="`0 0 ${chartW} ${chartH}`" preserveAspectRatio="none" aria-hidden="true">
                  <!-- 横向网格线（2026-09-27 外部评审：原来没有任何坐标参照，曲线悬空感） -->
                  <g class="ff-grid">
                    <line
                      v-for="t in yTicks" :key="`grid-${t.v}`"
                      :x1="plotX0" :x2="plotX1"
                      :y1="(chartH * t.top) / 100" :y2="(chartH * t.top) / 100"
                      vector-effect="non-scaling-stroke"
                    />
                    <!-- 0 基线（2026-11-05 用户定稿）：正负分界画实线，比网格线重一档 -->
                    <line
                      v-if="zeroY !== null"
                      class="ff-zero"
                      :x1="plotX0" :x2="plotX1" :y1="zeroY" :y2="zeroY"
                      vector-effect="non-scaling-stroke"
                    />
                  </g>
                  <!-- 2026-11-29：图内固定阈值线（20/40）撤除——分档已改相对量，
                     固定分数线会把低负荷学习者的健康状态画进「需要休息」区。 -->
                  <rect
                    v-for="p in points" :key="p.date"
                    class="ff-bar"
                    :x="p.bx" :y="p.by" :width="barW" :height="p.bh" rx="1.5"
                  />
                  <!-- 单日/单点数据画不出折线，但至少要把点画出来；否则图例三种状态、图内只有柱子 -->
                  <template v-for="p in points" :key="`pt-${p.date}`">
                    <circle v-if="p.ky !== null" class="ff-pt ff-pt--fitness" :cx="p.x" :cy="p.ky" r="3" />
                    <circle v-if="p.ly !== null" class="ff-pt ff-pt--fatigue" :cx="p.x" :cy="p.ly" r="3" />
                    <circle v-if="p.sy !== null" class="ff-pt ff-pt--lsb" :cx="p.x" :cy="p.sy" r="3" />
                  </template>
                  <path v-if="lsbLineD" :d="lsbLineD" class="ff-line ff-line--lsb" />
                  <path v-if="ktlLineD" :d="ktlLineD" class="ff-line ff-line--fitness" />
                  <path v-if="lfLineD" :d="lfLineD" class="ff-line ff-line--fatigue" />
                  <template v-if="hoverDay">
                    <line class="ff-cursor" :x1="hoverDay.x" :x2="hoverDay.x" y1="0" :y2="chartH" />
                    <circle v-if="hoverDay.ky !== null" class="ff-pt ff-pt--fitness" :cx="hoverDay.x" :cy="hoverDay.ky" r="4" />
                    <circle v-if="hoverDay.ly !== null" class="ff-pt ff-pt--fatigue" :cx="hoverDay.x" :cy="hoverDay.ly" r="4" />
                    <circle v-if="hoverDay.sy !== null" class="ff-pt ff-pt--lsb" :cx="hoverDay.x" :cy="hoverDay.sy" r="4" />
                  </template>
                </svg>
                <!-- X 轴日期：两根时长柱与曲线点各自对应哪一天，桌面/移动都不再只有一个悬停值 -->
                <div class="ff-xaxis" aria-hidden="true">
                  <!-- 刻度按 xTickEvery 抽稀（2026-11-06 审计 §5：30 天档 = 每 5 天一个，
                       全档 ≤7 个日期），末位日期强制保留，别让「最新是哪天」丢掉 -->
                  <template v-for="(p, i) in points" :key="`x-${p.date}`">
                    <span
                      v-if="i % xTickEvery === 0 || i === points.length - 1"
                      :style="{ left: `${(p.x / chartW) * 100}%` }"
                    >{{ p.date.slice(5).replace('-', '/') }}</span>
                  </template>
                </div>
                <!-- 悬停读数（2026-11-29）：原先常驻图下的一整行说明已删——只在 hover/触摸/
                     方向键切日时浮出，主画面回到「曲线 + 柱」本身。 -->
                <div v-if="hoverDay" ref="tipRef" class="ff-tip" :style="tipStyle" aria-hidden="true">
                  <b>{{ hoverDay.label }}</b>
                  <span v-if="hoverDay.date <= todayKey">时长 {{ !sessionsOk ? '未读取' : `${hoverDay.minutes} 分钟` }}</span>
                  <span v-if="hoverDay.ktl !== null || hoverDay.lf !== null || hoverDay.lsb !== null" class="ff-tip__metrics">
                    负荷 {{ fmtMetric(hoverDay.ktl) }} · 疲劳 {{ fmtMetric(hoverDay.lf) }}
                    <template v-if="hoverDay.lsb !== null"> · {{ hoverDay.zone?.label || '暂不定档' }}</template>
                  </span>
                  <span v-else>该日暂无状态记录</span>
                </div>
              </div>
              <!-- 500 条上限的口径说明（2026-09-27）：凑满上限说明大概率被截断，
                   早段日子没有背景柱不是故障，先说清楚 -->
              <p v-if="sessionsTruncated" class="ff-trunc">时长柱只统计最近 {{ SESSIONS_LIMIT }} 次学习记录。</p>
              <!-- 2026-12-02 走查：背景柱只在 hover 浮层/读屏口径里说明，图上没有任何常驻
                   图例，第一次看会把那根亮蓝柱误读成第四条指标线。补一句常驻说明。 -->
              <p v-if="hasDurationBars" class="ff-barhint">柱＝当日学习时长</p>
              <!-- 读屏出口：SVG 本体 aria-hidden，切日时 polite 播报（视觉读数走 .ff-tip） -->
              <p class="visually-hidden" aria-live="polite">{{ srDayText }}</p>
            </template>
            </div><!-- /band__body -->
          </section>

          <!-- AI 调控建议（原型 wf-advisory，788-793 / 1971-1982）：
               4px 琥珀左边条 + 琥珀星标 head + 正文（guide 结论 / 建议列表 / 预警列表全保留）
               + 主次双按钮 + 成功回执行。skill 生成块走 profile-adaptive-copy，静态规则兜底。
               真新用户全空态由顶部 state__hero 整卡承接，本卡的空态只兜「有数据但暂无建议」 -->
          <section class="card advisory state__adv">
            <div class="advisory__head">
              <svg class="advisory__star" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l1.7 4.6L18 9l-4.3 1.4L12 15l-1.7-4.6L6 9l4.3-1.4z"/></svg>
              <strong>调控建议</strong>
              <!-- 2026-11-25：卡头「待确认」角标撤掉——下方「待我处理 1」已经是同一状态的
                   唯一标签，两处都在说「这几条要你确认」。状态只留一处，卡片本身展示内容。 -->
            </div>
            <!-- 加载失败常显（收起也不许吞掉错误，P1 口径）：guidance 失败可见提示、可原地重试，
                 不再冒充"没有数据" -->
            <LearningStateErrorBlock v-if="guidanceLoadFailed" title="AI 建议暂时无法读取" :busy="guidanceLoading" @retry="retryAdvisory">
              <template v-if="warningsLoadFailed">预警数据也未能读取。</template>
            </LearningStateErrorBlock>
            <div v-if="!guidanceLoadFailed" class="advisory__body">
            <!-- 数据量与 KPI 同口径：三张 KPI 全 0（hasKpiData=false）时不渲染 skill
                 生成的建议——否则会出现「KPI 全 0」与「你已投入大量时间/有些疲劳」同屏自相矛盾
                 （2026-10-15 走查 #41；2026-10-20 起用 KPI 口径取代会被后向填充的 hasAnyLoad）。
                 无数据回落中性空态。 -->
            <template v-if="guidanceCopy && hasKpiData">
              <!-- 2026-11-06 审计 §3「彻底移除属学习台的破冰引导上半部分」：
                   headline / subtitle / warningCopy 就是学习台首屏消费的那三个字段
                   （V2Dashboard 的 greet__headline 与 AI 提示条），搬到本页会渲染出
                   「先把断点找出来」「这条路径刚起步，还没到需要提醒疲劳的程度」这类
                   破冰话术，并与下方 /state/warnings 的「学习疲劳预警」红框同屏对打。
                   本卡从此只呈现可执行内容：待确认调整、建议深链、课堂依据、真实预警。 -->
              <div v-if="!hasAdvisoryAction" class="guide guide--compact">
                <p class="guide__evidence">当前无需调整，有需要时会在这里提醒。</p>
              </div>
              <!-- 有真预警时预警必须在场，建议行整段退场（2026-11-05 判据保留） -->
              <template v-else-if="!warningRows.length">
                <!-- 只剩「建议」行：诊断行整段取自 warningCopy/headline（= 首页破冰话术），已删；
                     建议也只在有真实动作时才出——nextStep 同样属首页引导句，不再回落复读 -->
                <!-- 有待处理调整时不再在卡头复读「查看当前路径」类建议：
                     同一件事的具体实例（路径名 / 判断 / 依据 / 按钮）紧随其下，
                     两条都在反而出现两组「保持原计划」（2026-12-13 高数据账号走查）。 -->
                <div v-if="advicePlan && !pendingAdjust.length" class="guide">
                  <p class="guide__plan">
                    <span>{{ advicePlan }}</span>
                  </p>
                </div>
                <!-- 依据行保留：它是新信息（课堂证据），不在「重复说三遍」之列。
                     2026-11-25 走查：有待确认卡时，卡内 .ctl-card__evidence 展示的是同一条
                     课堂证据，紧随其后的卡又写一遍「依据：…」；此时以上方摘要不再复读，
                     证据由卡片承担（两张卡相距不足 100px）。 -->
                <p v-if="evidenceHint && !pendingAdjust.length" class="guide__evidence">依据：{{ evidenceHint }}</p>
                <!-- 诊断自报无证据时建议降级为参考口径（state/iphone/6）：明说建议不再是
                     调整依据，动作按钮已随 hasAdvisoryAction 撤下 -->
                <p v-if="reviewLacksEvidence" class="guide__evidence guide__evidence--warn">暂无足够课堂证据，建议仅供参考。</p>
              </template>
            </template>

            <!-- 状态评审（AI 诊断书）已移至「学习调控」区第三层「诊断依据」（2026-09-27）：
                 它是建议的依据层而非建议本身，放在建议卡内部让人看不懂两者关系 -->

            <!-- 静态规则兜底块 -->
            <!-- 2026-12-20 P1：KPI 加载中（sessions/mastery 未回填）先骨架，不把未回填当失败闪「部分学习数据暂时无法读取」 -->
            <template v-else-if="kpiLoading"><div class="chart__loading" role="status"><SkeletonLoader variant="lines" :count="2" /></div></template>
            <template v-else>
              <div v-if="!guidanceLoadFailed && (!hasKpiData || !suggestionCards.length)" class="chart__empty">
                {{ !sessionsOk || !masteryOk ? '部分学习数据暂时无法读取，建议稍后再看。' : (hasKpiData ? '当前没有特别建议，保持节奏就好。' : '完成第一次学习后，这里会出现 AI 建议。') }}
              </div>
              <div v-else class="suggest__list">
                <article v-for="(s, i) in suggestionCards" :key="i" class="sug" :class="`sug--${s.level}`">
                  <span class="sug__icon" :style="{ background: s.bg, color: s.ink }" v-html="s.icon"></span>
                  <div class="sug__body">
                    <strong>{{ s.title }}</strong>
                    <p>{{ s.message }}</p>
                    <p v-if="s.action" class="sug__action">{{ s.action }}</p>
                  </div>
                  <router-link v-if="s.to" :to="s.to" class="sug__cta">{{ s.cta }}</router-link>
                </article>
              </div>
            </template>

            </div><!-- /advisory__body：预警常显，与正文同层 -->

            <!-- 预警（数据告警，两种模式都展示；空态/0 KPI 由 hasKpiData 拦下） -->
            <LearningStateErrorBlock v-if="warningsLoadFailed && !guidanceLoadFailed" title="预警数据暂时无法读取" :busy="warningsLoading" @retry="loadWarnings" />
            <!-- 2026-11-06 审计 §3：预警的在场不与 guidance 文案冲突——guidance 取不到时
                 预警仍由下方静态兜底块（suggestionCards 含 warnings）呈现，这里再挂一次
                 就是同屏两遍同一条预警；故仍按 guidanceCopy 在场渲染（每条预警只出一处）。 -->
            <div v-if="hasKpiData && warningRows.length && !warningsLoadFailed && (guidanceCopy || guidanceLoadFailed)" class="suggest__list suggest__list--warnings">
              <article v-for="(w, i) in warningRows" :key="i" class="sug" :class="`sug--${w.level}`">
                <span class="sug__icon" :style="{ background: w.bg, color: w.ink }" v-html="w.icon"></span>
                <div class="sug__body">
                  <strong>{{ w.title }}</strong>
                  <p>{{ w.message }}</p>
                </div>
              </article>
            </div>

            <!-- 单条待确认时动作只在下方卡片里出现一次（2026-12-13）：此前卡头另有一组
                 「查看并确认调整 / 保持原计划」，与卡片里的「查看影响范围 / 保持原计划」
                 是同一动作的两套文案，同一屏出现两组确认入口。 -->
            <p v-if="hasKpiData && hasAdvisoryAction && pendingAdjust.length > 1" class="advisory__multi">
              有 {{ pendingAdjust.length }} 条待确认调整，请逐条查看。
            </p>
            <div v-else-if="hasKpiData && hasAdvisoryAction && !pendingAdjust.length && guideActions[0] && !(warnings.some((w) => w.type === 'fatigue') && suggestionCards.some((c) => c.cta && c.to === '/learning-paths'))" class="advisory__actions">
              <router-link class="adv-btn adv-btn--primary" :to="warnings.some((w) => w.type === 'fatigue') ? '/learning-paths' : guideActions[0].resolved">{{ warnings.some((w) => w.type === 'fatigue') ? '去调整学习安排' : guideActions[0].action }}</router-link>
            </div>
            <!-- 回执行（原型 wf-advisory__done）：采用 / 保持成功后就地播报，不靠 toast 一次性带过 -->
            <p v-if="advisoryDone" class="advisory__done" role="status">{{ advisoryDone }}</p>

            <!-- 次级区块：学习调控（原型外整块 → 降级进建议卡，功能与按钮原样保留，不删）：
                 待你确认 / 已自动处理 / 已执行的调整。原「AI 决策记录」是纯日志；
                 现在待确认卡带 pathId + advisory 摘要，本页成为完课卡之外的第二确认入口。 -->
            <div v-if="hasKpiData && !guidanceLoadFailed" class="advisory__sub">
              <!-- 区块头「学习调控」已撤（2026-11-05 用户定稿）：各小节标签自带语义与计数，
                   头部那行只是又一层包装 -->
              <!-- P3-41（设计评审）：子块改纯语义「待我处理」，计数跟在标签后。
                   2026-11-05 屏效比：无待确认时整块隐藏（原空态指引句占 ~70px 常驻）——
                   有待处理事项时它自然出现，空态不再占坑 -->
              <section v-if="pendingAdjust.length" class="ctl">
                <p class="ctl__label">待我处理<b>{{ pendingAdjust.length }}</b></p>
                <article v-for="card in pendingAdjust" :key="card.id" class="ctl-card">
                  <header class="ctl-card__head">
                    <span class="dec__tag dec__tag--blue">{{ card.pathTitle || '当前路径' }}</span>
                    <span v-if="card.mergedCount && card.mergedCount > 1" class="ctl-card__merged">近 {{ card.mergedCount }} 次课反复提示</span>
                    <time v-if="decisionTime(card.at)">{{ decisionTime(card.at) }}</time>
                  </header>
                  <p class="ctl-card__body">{{ card.body || card.judgment }}</p>
                  <p class="ctl-card__evidence">依据：{{ card.captured }}</p>
                  <p v-if="cardAdjustBlockReason(card)" class="ctl-card__blocked" role="note">{{ cardAdjustBlockReason(card) }}，暂不可确认调整。</p>
                  <div v-if="!adjustPreview || adjustPreview.cardId !== card.id" class="ctl-card__actions">
                    <button
                      type="button"
                      class="ctl-btn ctl-btn--primary"
                      :disabled="replanBusy || previewBusy || !card.pathId || !!cardAdjustBlockReason(card)"
                      :title="cardAdjustBlockReason(card) || '只生成调整建议，确认前不会改动路径'"
                      @click="previewAdjust(card)"
                    >{{ previewLoadingId === card.id ? '正在生成…' : '查看调整方案' }}</button>
                    <button type="button" class="ctl-btn" :disabled="!card.pathId" title="打开路径详情，查看完整阶段与任务安排" @click="jumpToAdjust(card)">打开路径</button>
                    <button type="button" class="ctl-btn ctl-btn--ghost" :disabled="replanBusy" title="不再提示这条调整，路径保持原样" @click="keepSuggestion(card)">保持原计划</button>
                  </div>
                  <!-- 调整方案预览（2026-12-13 用户「有预览吗 / 按钮干什么」）：
                       先用后端 previewOnly 只诊断不执行，给出「建议怎么调 / 为什么 / 影响哪里」，
                       用户确认后才真正提交 replan。此前「查看影响范围」只有一行范围 + 确认，
                       没有说明调整内容，也看不到依据之外的建议。 -->
                  <div
                    v-else
                    :id="`state-adjust-${card.id}`"
                    class="ctl-card__preview"
                    role="region"
                    :aria-label="`${card.pathTitle || '当前路径'}的调整方案预览`"
                    tabindex="-1"
                  >
                    <div class="ctl-card__preview-head">
                      <span class="dec__tag dec__tag--blue">调整方案</span>
                      <strong>{{ previewRecommendationText }}</strong>
                    </div>
                    <p v-if="adjustPreview.rationale" class="ctl-card__preview-text">{{ adjustPreview.rationale }}</p>
                    <p class="ctl-card__preview-scope">影响范围：{{ adjustPreview.scopeLabel }}</p>
                    <p v-if="adjustPreview.recommendation !== 'keep'" class="ctl-card__preview-note">
                      确认后由 AI 重新安排这部分课程；已完成内容保留，确认前不会改动。
                    </p>
                    <div class="ctl-card__actions">
                      <button
                        v-if="adjustPreview.recommendation !== 'keep'"
                        type="button"
                        class="ctl-btn ctl-btn--primary"
                        :disabled="replanBusy || !!cardAdjustBlockReason(card)"
                        @click="confirmAdjust(card)"
                      >{{ replanBusy ? '正在调整…' : '采纳并调整' }}</button>
                      <button type="button" class="ctl-btn ctl-btn--ghost" :disabled="replanBusy" @click="adjustPreview = null">
                        {{ adjustPreview.recommendation === 'keep' ? '关闭' : '暂不调整' }}
                      </button>
                    </div>
                    <p v-if="adjustError" class="ctl-card__blocked" role="alert">{{ adjustError }}</p>
                  </div>
                  <p v-if="previewError && (!adjustPreview || adjustPreview.cardId !== card.id)" class="ctl-card__blocked" role="alert">{{ previewError }}</p>
                </article>
              </section>

              <!-- 近期自动调控流水（2026-11-05 用户定稿）：「系统已自动处理」与「已执行的调整」
                   合并为一条时间倒序流水，标签改 4px 小方签，不再各占一节双计数 -->
              <section v-if="ctlLogRows.length" class="ctl">
                <p class="ctl__label">近期自动调控记录<b>{{ ctlLogRows.length }}</b></p>
                <ul class="ctl__rows">
                  <li v-for="card in visibleLogRows" :key="card.id">
                    <span class="dec__tag" :class="ctlLogTag(card).cls">{{ ctlLogTag(card).label }}</span>
                    <span class="ctl__row-text">{{ card.captured }}。{{ card.action }}</span>
                    <time v-if="decisionTime(card.at)" class="ctl__row-time">{{ decisionTime(card.at) }}</time>
                  </li>
                </ul>
                <button
                  v-if="ctlLogRows.length > LOG_VISIBLE"
                  type="button"
                  class="ctl__more"
                  :aria-expanded="logExpanded"
                  @click="logExpanded = !logExpanded"
                >{{ logExpanded ? '收起' : `展开全部 ${ctlLogRows.length} 条` }}</button>
              </section>

              <!-- 诊断依据（原「状态评审」）：AI 的诊断书——为什么这么调，默认收起 -->
              <section v-if="reviewNarrative || reviewInsights.length" class="review ctl__review">
                <!-- h3 包 button（2026-09-27 a11y）：button 的内容模型只允许 phrasing，标题进按钮非法；
                     反过来包既保住标题语义又保住整行可点（APG disclosure 惯用式） -->
                <h3 class="review__title">
                  <button type="button" class="review__toggle" :aria-expanded="reviewOpen" @click="reviewOpen = !reviewOpen">
                    诊断依据
                    <span class="review__src">{{ reviewSource === 'model' ? 'AI 诊断' : '规则' }}<template v-if="reviewReliabilityText"> · {{ reviewReliabilityText }}</template></span>
                    <span class="band__chev" :class="{ 'band__chev--open': reviewOpen }" aria-hidden="true">▾</span>
                  </button>
                </h3>
                <div v-show="reviewOpen" class="review__body">
                  <p v-if="reviewNarrative" class="review__narrative">{{ reviewNarrativeDisplay }}</p>
                  <ul v-if="reviewInsights.length" class="review__list">
                    <li v-for="(it, i) in reviewInsights" :key="i" class="review__item">
                      <strong>{{ it.claim }}</strong>
                      <span v-if="it.action" class="review__action">{{ it.action }}</span>
                    </li>
                  </ul>
                </div>
              </section>
            </div><!-- /advisory__sub -->
          </section><!-- /AI 调控建议 -->

          <!-- 复习台账 / 掌握分布已移入右侧 .side 栏（2026-11-05 PC 双栏）：
               PC 上右栏是一个独立堆叠容器，不再用显式 grid-row 摆放——
               显式行会被跨行的左栏卡均分行高，右栏卡之间撑出大段空白（用户截图实证）。
               移动端 DOM 顺序不变：趋势 → 建议 → 复习 → 分布 → 偏好 -->
        </div>

        <!-- 原侧栏（原型该屏是单列流，无 300px 侧栏）：并入主列，卡片内容与顺序原样保留 -->
        <aside class="side">
          <section class="card band rlist state__review">
            <div class="band__head">
              <div class="band__title">
                <strong>复习清单</strong>
                <!-- 2026-11-04：无到期时区块头不再报「暂无到期」——下方 chart__empty 首句既述状态，
                     区块头只留状态读数，空态作唯一状态出口（同屏重复走查） -->
                <span v-if="reviewMeta" class="band__meta">{{ reviewMeta }} · 下次上课时自然融入复习</span>
                <!-- 空态直接落在卡头右侧（2026-11-06 走查）：「暂无待复习知识点」原本是 body 里
                     独立的一行，加上卡头与内衬整卡 ~100px；现在标题左、状态右，一张卡 ~52px -->
                <span
                  v-else-if="!reviewLoading && !reviewLoadFailed && !reviewRows.length"
                  class="band__meta"
                >暂无待复习知识点</span>
              </div>
            </div>
            <!-- 有内容/在加载/失败才开 body：纯空态不再垫一层内衬 -->
            <div v-if="reviewLoading || reviewLoadFailed || reviewRows.length" class="band__body">
              <div v-if="reviewLoading" class="chart__loading"><SkeletonLoader variant="lines" :count="3" /></div>
              <LearningStateErrorBlock v-else-if="reviewLoadFailed" title="复习清单暂时无法读取" @retry="loadReviews" />
              <ul v-else class="rlist__rows">
                <li v-for="r in reviewRows" :key="r.key" class="rlist__row">
                  <span class="rlist__name">{{ r.name }}</span>
                  <span class="wf-bar"><i :style="{ width: r.pct + '%' }"></i></span>
                  <span class="rlist__pct">{{ r.pct }}%</span>
                </li>
              </ul>
              <button
                v-if="sortedReviewRows.length > REVIEW_VISIBLE"
                type="button"
                class="ctl__more"
                :aria-expanded="reviewExpanded"
                @click="reviewExpanded = !reviewExpanded"
              >{{ reviewExpanded ? '收起' : `展开全部 ${sortedReviewRows.length} 条` }}</button>
            </div>
          </section>

          <!-- 掌握分布（原型 1993-2000 wf-reviewlist）：数据 = 既有 /learning/concept-graph 节点按
               stability 分档（stable=已掌握 / developing·fragile=进行中 / 未测=待学习），
               与首页「已掌握知识点」同一数据源 -->
          <section class="card band rlist state__mastery">
            <div class="band__head">
              <div class="band__title">
                <strong>掌握分布</strong>
                <span class="band__meta">{{ masteryMeta }}</span>
              </div>
              <router-link
                v-if="masteryLoaded && masteryOk && masteryBuckets.total"
                to="/knowledge-map"
                class="band__link"
              >查看图谱 ›</router-link>
            </div>
            <div class="band__body">
              <div v-if="!masteryLoaded" class="chart__loading"><SkeletonLoader variant="lines" :count="3" /></div>
              <LearningStateErrorBlock v-else-if="!masteryOk" title="掌握分布暂时无法读取" @retry="loadMastery" />
              <div v-else-if="!masteryBuckets.total" class="chart__empty">
                <strong>还没有知识点数据</strong>
                <!-- 空态精简（2026-11-06 审计 §7.3）：三档名称下方图例已列全，这里不再复述 -->
                <p>开始学习后，这里会按掌握程度分档。</p>
              </div>
              <!-- 三色分段条（2026-11-05 屏效比）：原三行各画一根进度条占 ~90px，
                   合成一根按占比分段的横条 + 一行数字图例——一眼看出分布，不再逐行读。
                   2026-12-05 走查修复：只有「已掌握 / 进行中」才是进度，渲染前景段；
                   「待学习」只由空轨道表达——此前它按 100% 宽度画出 --muted 实心段，
                   0/4 时整根条被填满，读起来像「全部学完了」。 -->
              <template v-else>
                <div class="mbar" role="img" :aria-label="masteryBarLabel">
                  <i
                    v-for="row in masteryBarSegments"
                    :key="row.key"
                    class="mbar__seg"
                    :class="`mbar__seg--${row.key}`"
                    :style="{ width: row.pct + '%', minWidth: row.count > 0 ? '6px' : '0' }"
                  ></i>
                </div>
                <ul class="mbar__legend">
                  <li v-for="row in masteryBuckets.rows" :key="row.key">
                    <i class="mbar__dot" :class="`mbar__dot--${row.key}`" aria-hidden="true"></i>
                    {{ row.name }} <b>{{ row.count }}</b>
                  </li>
                </ul>
              </template>
            </div>
          </section>
          <!-- P1 修复：learnerCenter 失败提示 -->
          <section v-if="learnerCenterLoadFailed" class="card sidecard">
            <LearningStateErrorBlock title="学习记录暂时无法读取" :busy="learnerCenterLoading" @retry="loadLearnerCenter" />
          </section>
          <!-- 学习偏好默认折叠（2026-11-05 屏效比）：相对固定的用户画像每次展开 6 行很占地方——
               默认一行摘要（值的前两项 + 「等 N 项」），点开看全部（details 原生可达） -->
          <details v-if="preferenceItems.length && hasAnyLoad" class="card band sidecard pref-fold">
            <summary class="band__head pref-fold__head">
              <div class="band__title">
                <span class="kicker">学习偏好</span>
                <span class="band__meta">{{ preferenceSummary }}</span>
              </div>
              <span class="band__chev" aria-hidden="true">▾</span>
            </summary>
            <div class="band__body">
              <ul class="pref">
                <li v-for="(p, i) in preferenceItems" :key="i"><strong>{{ p.label }}</strong><span>{{ p.value }}</span></li>
              </ul>
            </div>
          </details>
        </aside>
        </template>
      </div>
    </main>

    <!-- AI 生成提示 + 页脚：一起沉底 -->
    <div class="state__foot">
      <div v-if="!stateEmpty" class="state__ai-note">
        <AiContentNote />
      </div>
      <V2Footer />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import V2Nav from './V2Nav.vue';
import AiContentNote from '@/components/AiContentNote.vue';
import V2Footer from './V2Footer.vue';
import SkeletonLoader from '@/components/ui/SkeletonLoader.vue';
import V2ResultState from '@/components/ui/V2ResultState.vue';
import LearningStateErrorBlock from './LearningStateErrorBlock.vue';
import LearningStateTrendEmpty from './LearningStateTrendEmpty.vue';
import { useLearningStateAuxLoads } from './useLearningStateAuxLoads';
import { RECENT_WINDOW_DAYS, RECENT_WINDOW_LABEL, recentDays } from '@/utils/recentWindow';
import {
  METRIC_TIPS,
  dotClsOf,
  fmtMetric,
  metricOptions,
  stateBandOf,
  toneOf,
  zoneOfDay,
  type TrendPoint,
} from './learning-state/learningStateMetrics';
import { LEARNING_SESSION_LIMIT } from './sessionWindow';
import { useLearningStateData } from './learning-state/useLearningStateData';
import { useLearningStateAdvisory } from './learning-state/useLearningStateAdvisory';

const SESSIONS_LIMIT = LEARNING_SESSION_LIMIT;

/* 趋势窗口（2026-11-05 用户定稿）：近 7 天 / 近 30 天 / 近 90 天三档。 */
const VALID_RANGES = [RECENT_WINDOW_DAYS, 30, 90] as const;
type RangeDays = typeof VALID_RANGES[number];
function parseRangeQuery(raw: unknown): RangeDays | null {
  const v = Number(Array.isArray(raw) ? raw[0] : raw);
  return (VALID_RANGES as readonly number[]).includes(v) ? (v as RangeDays) : null;
}
const route = useRoute();
const router = useRouter();
const rangeChoice = ref<RangeDays | null>(parseRangeQuery(route?.query?.days));
const reviewOpen = ref(false);

/* 辅助数据源（当前状态/预警/学习记录）连同失败标记抽进 composable：本地文件超 500 行只许降。 */
const {
  current, warnings, learnerCenter, currentLoadFailed, warningsLoadFailed,
  learnerCenterLoadFailed, warningsLoading, learnerCenterLoading, stateReloading,
  loadCurrentState, loadWarnings, loadLearnerCenter
} = useLearningStateAuxLoads();

const {
  dailyLoad, stateTrends, trendLoading, trendError, loadTrends,
  sessionsTruncated, sessionsLoaded, sessionsOk, loadSessions, kpiStreak,
  masteryNodes, masteryLoaded, masteryOk, loadMastery, masteryBuckets,
  kpiMastered, masteryBarSegments, masteryBarLabel, kpiLoading, masteryMeta,
  reviewDue, reviewLoading, reviewLoadFailed, loadReviews,
  REVIEW_VISIBLE, reviewExpanded, sortedReviewRows, reviewRows, reviewMeta,
} = useLearningStateData({
  effectiveRange: computed<7 | 30 | 90>(() => effectiveRange.value),
});

const {
  guidanceLoadFailed, guidanceLoading, guidanceCopy, loadGuidance, retryAdvisory,
  reviewSource, reviewNarrative, reviewNarrativeDisplay,
  reviewInsights, reviewReliabilityText, reviewLacksEvidence,
  decisionTime, pendingAdjust,
  loadPathsContext, cardAdjustBlockReason,
  ctlLogRows, LOG_VISIBLE, logExpanded, visibleLogRows, ctlLogTag, evidenceHint,
  adjustPreview, previewBusy, previewLoadingId, previewError, replanBusy, adjustError,
  previewRecommendationText,
  previewAdjust, confirmAdjust, jumpToAdjust, advisoryDone, keepSuggestion,
  advicePlan, guideActions, hasAdvisoryAction, warningRows, suggestionCards,
} = useLearningStateAdvisory({
  router,
  current,
  warnings,
  loadWarnings,
});

const metricCards = computed(() =>
  metricOptions.map((m) => {
    if (currentLoadFailed.value) {
      return { ...m, value: '—', unit: '分', tone: 'red', color: 'var(--red-ink)', note: '读取失败', tip: METRIC_TIPS[m.key] };
    }
    const v = current.value?.[m.key];
    const t = toneOf(m.key, v, current.value?.mature, current.value?.ktl, current.value?.lf);
    const risk = current.value?.verdict?.fatigueRisk;
    const relativeTone = m.key === 'lf' && risk === 'high'
      ? { tone: 'red', color: 'var(--red-ink)', note: '过高' }
      : m.key === 'lf' && risk === 'medium' && t.tone === 'green'
        ? { tone: 'amber', color: 'var(--amber-ink)', note: '偏高' } : t;
    return { ...m, value: fmtMetric(v), unit: '分', ...relativeTone, tip: METRIC_TIPS[m.key] };
  })
);

const statusVerdict = computed<{ tone: string; text: string } | null>(() => {
  if (currentLoadFailed.value) return { tone: 'red', text: '状态读取失败，稍后重试或刷新页面。' };
  const c = current.value;
  if (!c) return null;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const ktl = num(c.ktl);
  const lf = num(c.lf);
  if (lf !== null && lf > 85) {
    return { tone: 'red', text: '疲劳已到「过高」档：今天优先休息，或只做轻量复习，等疲劳降下来再加量。' };
  }
  if (lf !== null && lf > 60) {
    return { tone: 'amber', text: '疲劳开始累积：今天可以按计划学习，但建议减少新内容、多做巩固。' };
  }
  const band = stateBandOf(ktl, lf, c.mature);
  return { tone: band.tone, text: band.verdict };
});

const vitalsLoading = computed(() => current.value === null && !currentLoadFailed.value);

const earliestDataOffset = computed(() => {
  let earliest = 0;
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const offsetOf = (date: string) =>
    Math.round((startOfToday.getTime() - new Date(date + 'T00:00:00').getTime()) / 86400000);
  for (const d of dailyLoad.value) {
    if (d.minutes > 0) earliest = Math.max(earliest, offsetOf(d.date));
  }
  for (const t of stateTrends.value) {
    if (t.ktl !== null || t.lf !== null || t.lsb !== null) {
      earliest = Math.max(earliest, offsetOf(t.date));
    }
  }
  return earliest;
});

const observedDayCount = computed(() => {
  const days = new Set<string>();
  for (const d of dailyLoad.value) if (d.minutes > 0) days.add(d.date);
  for (const t of stateTrends.value) {
    if (t.ktl !== null || t.lf !== null || t.lsb !== null) days.add(t.date);
  }
  return days.size;
});

const stateDayCount = computed(() => stateTrends.value.filter((t) => t.ktl !== null || t.lf !== null || t.lsb !== null).length);

const historyDays = computed(() => {
  const dates = stateTrends.value
    .filter((t) => t.ktl !== null || t.lf !== null || t.lsb !== null)
    .map((t) => t.date)
    .filter(Boolean)
    .sort();
  if (dates.length < 2) return dates.length;
  const first = new Date(dates[0]).getTime();
  const last = new Date(dates[dates.length - 1]).getTime();
  if (Number.isNaN(first) || Number.isNaN(last)) return dates.length;
  return Math.round((last - first) / 86400000) + 1;
});
const effectiveRange = computed<7 | 30 | 90>(() => rangeChoice.value ?? (historyDays.value <= 21 ? 7 : 30));
const showRangeSeg = computed(() => true);

const windowStartOffset = computed(() => {
  const buffer = rangeChoice.value === null ? 2 : 0;
  const base = Math.min(effectiveRange.value - 1, earliestDataOffset.value + buffer);
  return Math.max(base, RECENT_WINDOW_DAYS - 1);
});

const rangeClamped = computed(
  () => rangeChoice.value !== null
    && rangeChoice.value > 7
    && windowStartOffset.value < rangeChoice.value - 1
);

const series = computed<Array<Omit<TrendPoint, 'x' | 'ky' | 'ly' | 'sy' | 'bx' | 'by' | 'bh'>>>(() => {
  const loadMap = new Map(dailyLoad.value.map((d) => [d.date, d.minutes]));
  const trendMap = new Map(stateTrends.value.map((t) => [t.date, t]));
  const days: Array<Omit<TrendPoint, 'x' | 'ky' | 'ly' | 'sy' | 'bx' | 'by' | 'bh'>> = [];
  for (const day of recentDays(effectiveRange.value)) {
    if (day.offset > windowStartOffset.value) continue;
    const t = trendMap.get(day.date) ?? null;
    const lsb = t?.lsb ?? null;
    days.push({
      date: day.date,
      label: day.label,
      ktl: t?.ktl ?? null,
      lf: t?.lf ?? null,
      lsb,
      mature: t?.mature,
      minutes: loadMap.get(day.date) ?? 0,
      zone: zoneOfDay(t?.ktl ?? null, t?.lf ?? null, lsb, t?.mature)
    });
  }
  // 未观测日保持空值，单个观测用图上的实点表达。
  return days;
});

const kpiRecentMinutes = computed<number | null>(() => {
  if (!sessionsOk.value) return null;
  const windowDates = new Set(recentDays(RECENT_WINDOW_DAYS).map((d) => d.date));
  let sum = 0;
  for (const d of dailyLoad.value) {
    if (windowDates.has(d.date)) sum += d.minutes;
  }
  return sum;
});

const hasAnyLoad = computed(() => stateTrends.value.some((t) => t.lsb !== null));
const hasKpiData = computed(
  () => sessionsOk.value && masteryOk.value
    && ((kpiStreak.value ?? 0) > 0 || (kpiRecentMinutes.value ?? 0) > 0 || (kpiMastered.value ?? 0) > 0)
);
const hasLearningRecord = computed(
  () => hasKpiData.value || dailyLoad.value.some((d) => d.minutes > 0) || reviewDue.value.length > 0
);
const hasStateRecords = computed(() =>
  hasAnyLoad.value || dailyLoad.value.length > 0 || masteryNodes.value.length > 0 || reviewDue.value.length > 0
);
const stateReadFailed = computed(() =>
  trendError.value || (sessionsLoaded.value && !sessionsOk.value)
  || (masteryLoaded.value && !masteryOk.value) || reviewLoadFailed.value
);
const stateReading = computed(() => trendLoading.value || kpiLoading.value || reviewLoading.value);
const stateLoading = computed(() => !hasStateRecords.value && !stateReadFailed.value && stateReading.value);
const stateEmpty = computed(() => !hasStateRecords.value && !stateReadFailed.value && !stateReading.value);
const stateAllFailed = computed(() => sessionsLoaded.value && !sessionsOk.value
  && masteryLoaded.value && !masteryOk.value && !trendLoading.value && trendError.value
  && !reviewLoading.value && reviewLoadFailed.value);

const chartW = 760;
const chartH = 240;
const Y_PAD = 10;
const plotH = chartH - Y_PAD * 2;
const chartPad = 8;
const RIGHT_INSET = 36;
const AXIS_W = 46;
const POINT_INSET = 12;
const plotX0 = AXIS_W;
const plotX1 = chartW - chartPad - RIGHT_INSET;

const activeSeries = computed(() => {
  const days = series.value;
  if (rangeChoice.value !== null) return days;
  const first = days.findIndex((d) => d.ktl !== null || d.lf !== null || d.lsb !== null || d.minutes > 0);
  if (first > 0) return days.slice(first);
  return days;
});

const valueDomain = computed<{ lo: number; hi: number; step: number }>(() => {
  let lo = Infinity;
  let hi = -Infinity;
  for (const d of activeSeries.value) {
    for (const v of [d.ktl, d.lf, d.lsb]) {
      if (v === null) continue;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
  }
  if (!Number.isFinite(lo)) return { lo: 0, hi: 10, step: 5 };
  const pad = Math.max(4, (hi - lo) * 0.12);
  const rawLo = lo >= 0 ? 0 : Math.min(lo - pad, 0);
  const rawHi = Math.max(hi + pad, 10);
  const step = [5, 10, 20, 40, 50, 100].find((s) => (rawHi - rawLo) / s <= 5) ?? 100;
  return {
    lo: Math.floor(rawLo / step) * step,
    hi: Math.ceil(rawHi / step) * step,
    step
  };
});

const zeroY = computed<number | null>(() => {
  const { lo, hi } = valueDomain.value;
  if (lo > 0 || hi < 0) return null;
  const span = hi - lo || 1;
  return chartH - Y_PAD - ((0 - lo) / span) * plotH;
});

const maxMinutes = computed(() => Math.max(10, ...activeSeries.value.map((d) => d.minutes)));
const hasDurationBars = computed(() => activeSeries.value.some((d) => d.minutes > 0));

const barW = computed(() => {
  const n = activeSeries.value.length || 1;
  return Math.max(2, Math.min(10, ((plotX1 - plotX0) / n) * 0.55));
});

const points = computed<TrendPoint[]>(() => {
  const n = activeSeries.value.length;
  const usableW = plotX1 - plotX0 - POINT_INSET * 2;
  const step = n > 1 ? usableW / (n - 1) : 0;
  const { lo, hi } = valueDomain.value;
  const span = hi - lo || 1;
  const yOf = (v: number) => chartH - Y_PAD - ((v - lo) / span) * plotH;
  const barCap = plotH * 0.28;
  return activeSeries.value.map((d, i) => {
    const x = n === 1 ? plotX0 + POINT_INSET + usableW / 2 : plotX0 + POINT_INSET + step * i;
    const bh = Math.min(barCap, (d.minutes / maxMinutes.value) * barCap);
    const y0 = zeroY.value ?? chartH - Y_PAD;
    return {
      ...d,
      x,
      ky: d.ktl !== null ? yOf(d.ktl) : null,
      ly: d.lf !== null ? yOf(d.lf) : null,
      sy: d.lsb !== null ? yOf(d.lsb) : null,
      bx: x - barW.value / 2,
      by: y0 - bh,
      bh
    };
  });
});

const xTickEvery = computed(() => {
  const n = activeSeries.value.length;
  return [1, 2, 3, 4, 5, 7, 10, 15, 30].find((s) => n / s <= 7) ?? 30;
});

const yTicks = computed(() => {
  const { lo, hi, step } = valueDomain.value;
  const span = hi - lo || 1;
  const count = Math.max(1, Math.round(span / step));
  return Array.from({ length: count + 1 }, (_, i) => {
    const v = hi - step * i;
    return { v, top: ((Y_PAD + ((hi - v) / span) * plotH) / chartH) * 100, text: String(v) };
  });
});

const trendAriaLabel = computed(
  () =>
    `近 ${activeSeries.value.length} 天的学习负荷、学习疲劳与整体状态曲线，柱为当日学习时长。整体状态综合近期疲劳与长期负荷，分为精力充沛、最优训练区、需要减量三档。`
);

function linePath(key: 'ktl' | 'lf' | 'lsb') {
  const pts = points.value;
  if (!pts.length) return '';
  const parts: string[] = [];
  let pen: string | null = null;
  for (const p of pts) {
    const y = key === 'ktl' ? p.ky : key === 'lf' ? p.ly : p.sy;
    if (y === null) { pen = null; continue; }
    if (pen === null) {
      parts.push(`M${p.x.toFixed(1)},${y.toFixed(1)}`);
      pen = 'L';
    } else {
      parts.push(`L${p.x.toFixed(1)},${y.toFixed(1)}`);
    }
  }
  return parts.join(' ');
}

const ktlLineD = computed(() => linePath('ktl'));
const lfLineD = computed(() => linePath('lf'));
const lsbLineD = computed(() => linePath('lsb'));

const todayKey = computed(() => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
});

const latestDay = computed<TrendPoint | null>(() => {
  const hit = points.value.find((p) => p.date === todayKey.value);
  if (hit) return hit;
  const past = points.value.filter((p) => p.date <= todayKey.value);
  return (past.length ? past[past.length - 1] : points.value[points.value.length - 1]) ?? null;
});
const hoverDay = ref<TrendPoint | null>(null);
const displayDay = computed<TrendPoint | null>(() => hoverDay.value ?? latestDay.value);
const chartRootRef = ref<HTMLElement | null>(null);
const tipRef = ref<HTMLElement | null>(null);
const tipLeftPx = ref<number | null>(null);
const tipStyle = computed(() => (tipLeftPx.value === null ? {} : { left: '0px', transform: `translateX(${tipLeftPx.value}px)` }));
function placeTip() {
  const d = hoverDay.value;
  const chart = chartRootRef.value;
  const tip = tipRef.value;
  if (!d || !chart || !tip) { tipLeftPx.value = null; return; }
  tip.style.left = '0px'; tip.style.transform = 'none';
  const cw = chart.clientWidth, w = tip.offsetWidth;
  const rawLeft = (d.x / chartW) * cw - w / 2;
  const x = Math.round(Math.max(8, Math.min(cw - w - 8, rawLeft)));
  tip.style.transform = `translateX(${x}px)`; tipLeftPx.value = x;
}
watch(hoverDay, () => nextTick(placeTip));

const srDayText = computed(() => {
  const d = displayDay.value;
  if (!d) return '';
  const parts = [d.label];
  if (d.date <= todayKey.value) parts.push(!sessionsOk.value ? '时长未读取' : `时长 ${d.minutes} 分钟`);
  if (d.ktl !== null || d.lf !== null || d.lsb !== null) {
    parts.push(`负荷 ${fmtMetric(d.ktl)}`, `疲劳 ${fmtMetric(d.lf)}`);
    if (d.lsb !== null) parts.push(d.zone?.label || '暂不定档');
  } else {
    parts.push('该日暂无状态记录');
  }
  return parts.join('，');
});

function onChartHover(e: MouseEvent | TouchEvent) {
  const el = e.currentTarget as HTMLElement;
  const rect = el.getBoundingClientRect();
  const x = 'touches' in e ? e.touches[0]?.clientX : e.clientX;
  if (x === undefined) return;
  const relX = ((x - rect.left) / rect.width) * chartW;
  let best: TrendPoint | null = null;
  let bestDist = Infinity;
  for (const p of points.value) {
    const dist = Math.abs(p.x - relX);
    if (dist < bestDist) {
      bestDist = dist;
      best = p;
    }
  }
  hoverDay.value = best;
}

function moveHoverTo(index: number) {
  const list = points.value;
  if (!list.length) return;
  const i = Math.min(list.length - 1, Math.max(0, index));
  hoverDay.value = list[i];
}
function moveHover(dir: -1 | 1) {
  const list = points.value;
  if (!list.length) return;
  const cur = hoverDay.value ?? displayDay.value;
  const idx = cur ? list.findIndex((p) => p.date === cur.date) : -1;
  const base = idx >= 0 ? idx : list.length - 1;
  moveHoverTo(base + dir);
}

const helpDetailsEl = ref<HTMLDetailsElement | null>(null);
function setRange(r: 7 | 30 | 90) {
  if (helpDetailsEl.value) helpDetailsEl.value.open = false;
  rangeChoice.value = r;
  if (router) {
    const query = { ...(route?.query || {}), days: String(r) };
    void router.replace({ query });
  }
  void loadTrends();
}
watch(
  () => route?.query?.days,
  (raw) => {
    const r = parseRangeQuery(raw);
    if (!r || r === rangeChoice.value) return;
    rangeChoice.value = r;
    void loadTrends();
  }
);

const preferenceItems = computed(() => {
  const items: Array<{ label: string; value: string }> = [];
  const narrative = learnerCenter.value?.profile?.narrativeInsights;
  if (narrative?.contentReceptionPattern) items.push({ label: '适合的方式', value: narrative.contentReceptionPattern });
  if (narrative?.practicePreferenceNote) items.push({ label: '练习偏好', value: narrative.practicePreferenceNote });
  if (narrative?.supportStyleNote) items.push({ label: '支持方式', value: narrative.supportStyleNote });
  return items;
});
const preferenceSummary = computed(() => {
  const items = preferenceItems.value;
  if (!items.length) return '';
  const head = items.slice(0, 2).map((p) => p.value).join(' · ');
  return items.length > 2 ? `${head} 等 ${items.length} 项` : head;
});

async function reloadAll() {
  if (stateReloading.value) return;
  stateReloading.value = true;
  try {
    await Promise.allSettled([
      loadTrends(), loadSessions(), loadReviews(), loadMastery(),
      loadGuidance(), loadWarnings(), loadLearnerCenter(), loadCurrentState()
    ]);
  } finally {
    stateReloading.value = false;
  }
}

function onHelpKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape' && helpDetailsEl.value?.open) helpDetailsEl.value.open = false;
}
function onHelpOutsideClick(e: MouseEvent) {
  const el = helpDetailsEl.value;
  if (el?.open && e.target instanceof Node && !el.contains(e.target)) el.open = false;
}

onMounted(() => {
  window.addEventListener('resize', placeTip);
  window.addEventListener('keydown', onHelpKeydown);
  document.addEventListener('click', onHelpOutsideClick);
  void loadPathsContext();
  void loadTrends();
  void loadSessions();
  void loadReviews();
  void loadMastery();
  void loadCurrentState();
  void loadWarnings();
  void loadLearnerCenter();
  void loadGuidance();
});
onBeforeUnmount(() => {
  window.removeEventListener('resize', placeTip);
  window.removeEventListener('keydown', onHelpKeydown);
  document.removeEventListener('click', onHelpOutsideClick);
});
</script>

<style scoped>
/* wrapper 沉底：AI 提示与页脚一起贴近底部 */
.state__foot { margin-top: auto; }
.state__ai-note {
  display: flex; justify-content: center;
  padding: 10px 28px 4px;
}
/* 走查 2026-10-08 #8：原来这行 12px 灰字又叠了 opacity .75，
   --faint(#5f6f8c) 被抬成有效色 rgb(133,145,168)，对页面底 #f7f8fa 仅 2.98:1
   （暗色同算法 3.93:1），低于 AA 正文 4.5:1；同页其他 12px 灰字（如「系统建议」）都没叠透明度、5.07:1。
   去掉透明度后回到 --faint 本色，与本页其余 12px 灰字同档，字号维持 12px 下限。 */
.state__ai-note :deep(.ai-note) { font-size: calc(12px * var(--mk-fs-scale)); }
/* 原型 924：非学习台屏幕统一 880px 居中。原 1080px + `1fr + 300px` 侧栏栅格已撤——
   原型该屏是单列流，侧栏卡并入主列（见模板 .side 注释） */
.state__main {
  max-width: 880px; margin: 0 auto;
  padding: 24px 28px 48px;
  /* 显式单列轨道：隐式 auto 轨按 min-content 解算，窄屏内容一宽就把容器撑破（#118 同因） */
  display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--wf-space-4);
}
/* 页头：PC 补齐 H1，右侧动作与内容列同宽 */
.state__head {
  display: flex; align-items: flex-end; justify-content: space-between; gap: var(--wf-space-3);
  padding-bottom: 2px;
}
.state__head h1 { margin: 0; font-size: calc(22px * var(--mk-fs-scale)); font-weight: 800; color: var(--ink); }
.state__head p { margin: 3px 0 0; font-size: calc(13px * var(--mk-fs-scale)); color: var(--muted); }
.kicker { font-size: calc(12px * var(--mk-fs-scale)); font-weight: 800; letter-spacing: .06em; color: var(--blue-deep); }

/* 原页头三合一 KPI 胶囊（连续天数 / 近 7 天分钟 / 已掌握知识点）已删除：
   2026-11-30 走查确认三个数字都在别处有唯一出处，页头不再重复。 */

.card {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--wf-radius-overlay);
  /* 1.2 一致性：卡片 0 阴影（原 --shadow-sm 已撤）。 */
  box-shadow: none;
}
/* 2026-09-27 死 CSS 清理：.card-head / .muted 模板已无对应元素（卡头统一走 band__head） */
/* 按钮基座单源：v2.css 的 .v2-page .btn-primary / .btn-ghost（32px 高 / 0 14px 内衬 /
   --wf-radius-md / 13px 字）。本页原有一份 10~11px 竖内衬 + 16px 圆角的旧副本
   （2026-11-06 UI 排查 §1），与全局同优先级 (0,2,0) 而后加载——实机上一直是这份旧值在赢。
   删除后由全局统一定档，本页只留自己的变体（如 .proposal__foot 的定宽比例）。 */

/* ---------- 状态四项 meta（原体检卡 vitals 的去向） ----------
   原型该屏只认三张 KPI 卡（连续天数 / 近 7 天分钟 / 已掌握知识点），原 1.25fr+3×1fr 的体检卡撤掉：
   整体状态 / 学习压力 / 学习负荷 / 疲劳程度不删，降级成趋势卡内的单行状态条（卡内 meta）——
   图里画的就是这四个指标，放这张卡里口径自洽；分档胶囊与失败态沿用原 .metric__note 语言。 */
/* ---------- 状态四项（原体检卡 vitals，2026-11-05 改 2×2 网格 + 图例圆点内联） ----------
   四项同权排 2×2：整体状态 / 学习压力 在第一行，学习负荷 / 疲劳程度 在第二行；
   圆点即折线图图例（.ff-dot 色与曲线同源），下方不再另起一行重复指标名。 */
.vitals--meta {
  display: grid; grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--wf-space-2);
  padding: 0 0 12px; margin-bottom: 12px;
  border-bottom: 1px dashed var(--line);
}
.vitals__loading { grid-column: 1 / -1; }
/* 双行小卡（2026-11-05 用户定稿）：上行圆点+指标名、下行数值+标签，
   两个固定行高让 2×2 永远严丝合缝；底色用 canvas（暗色主题自动换深底） */
.vitals--meta .vitals__item {
  display: grid; gap: 7px; align-content: start; min-width: 0;
  padding: 10px 12px;
  border-radius: var(--wf-radius-lg);
  background: var(--canvas);
}
.vitals--meta .vitals__head { display: flex; align-items: center; gap: 6px; min-width: 0; }
.vitals--meta .vitals__foot { display: flex; align-items: baseline; gap: var(--wf-space-2); min-width: 0; }
/* 未画线的学习压力给中性点（不与三条曲线的颜色混同） */
.ff-dot--plain { background: var(--faint); }
.vitals--meta small { font-size: var(--mk-fs-12); color: var(--faint); font-weight: 700; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* 数值统一正文色（2026-11-05 用户定稿；2026-11-06 审计 §2 复核）：颜色只留给圆点与标签，
   数字不再各走一套折线色——否则绿点配蓝数字、紫点配绿数字，看图时大脑对不上。
   暗色档补纯白（--wf-neutral-950 在暗色档 = #FFFFFF）：--ink 是 #efeff0 的柔白，
   与本页「关键数值纯白」的定稿差一档。 */
.vitals--meta b { font-size: calc(16px * var(--mk-fs-scale)); font-weight: 800; font-variant-numeric: tabular-nums; color: var(--ink); white-space: nowrap; }
[data-theme='dark'] .vitals--meta b { color: var(--wf-neutral-950); }
.vitals--meta b i { font-size: var(--mk-fs-12); font-style: normal; font-weight: 600; color: var(--faint); }
/* 分档标签 = 紧凑小方签（2026-11-05 全局去肥胖化；2026-11-06 审计 §1）：
   固定 20px 行高（12px 字 + 2px 上下内衬）、4px 圆角、半透明底、无描边。
   单行不折 + 可收缩省略（2026-11-06 复核）：窄屏 2 列时每格内宽只剩 ~130px，
   数值占去大半，长标签一旦折行就有 36px 高、与同行数值基线错位（四张卡不再严丝合缝）。
   nowrap 保 20px 单行，min-width:0 + ellipsis 让它在极窄时让位给数值（数值 min-content
   不可收缩，先保住数字）；配套已把最长档位文案压到 4 字（见 toneOf 的「严重疲劳」）。 */
.metric__note {
  width: fit-content; max-width: 100%; min-width: 0;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  font-size: var(--mk-fs-12); font-weight: 800;
  line-height: 16px; padding: 2px 6px; border-radius: var(--wf-radius-xs);
}
/* PC 1 行 4 列（2026-11-05 用户定稿；2026-11-06 审计 §2 对齐 >= 1024 桌面档）：
   2×2 是窄屏的排法，PC 每格 500px 宽、字挤在最左、右边空 80% 灰底。
   趋势卡满宽后 4 格一字排开正好填满横向。768~1023 是平板档，仍走 2×2。 */
@media (min-width: 1024px) {
  .vitals--meta { grid-template-columns: repeat(auto-fit, minmax(min(100%, 210px), 1fr)); }
}
/* 320 档（2026-11-25 走查）：卡内宽只剩 ~106px，「77.41 分」与「精力充沛」并排时
   单位被拆到下一行（77.4 / 分），标签则被省略成「精力…」——两项都在丢信息。
   这一档四张卡统一改成 label / 数值 / 档位三行：数值 + 单位不断开，4 字档位签放得下、
   不再省略，四格的内部节奏也保持一致（不再只有第一格换行）。 */
@media (max-width: 360px) {
  .vitals--meta .vitals__foot {
    flex-direction: column;
    align-items: flex-start;
    gap: var(--wf-space-1);
  }
}
/* 胶囊底色用「前景 ink × 表面」混色：暗色主题自动降饱和（外部评审：原 rgba 撞色在暗底上刺眼） */
.metric__note--green { color: var(--green-ink); background: color-mix(in srgb, var(--green-ink) 13%, var(--surface)); }
.metric__note--blue { color: var(--blue-deep); background: color-mix(in srgb, var(--blue-deep) 13%, var(--surface)); }
.metric__note--purple { color: var(--purple-ink); background: color-mix(in srgb, var(--accent) 13%, var(--surface)); }
.metric__note--amber { color: var(--amber-ink); background: color-mix(in srgb, var(--amber-ink) 14%, var(--surface)); }
.metric__note--red { color: var(--red-ink); background: color-mix(in srgb, var(--red-ink) 13%, var(--surface)); }

/* 指标结论行（2026-11-11）：四格分档之后的「所以今天怎么办」，一条底色轻、字重中等的行。
   不用大卡：它与下方 AI 建议是承接关系，不是第二个主行动。 */
.vitals__verdict {  display: flex; align-items: baseline; flex-wrap: wrap; gap: 6px;
  margin: -2px 0 12px;
  padding: 8px 12px;
  border-radius: var(--wf-radius-lg);
  font-size: calc(12.5px * var(--mk-fs-scale)); line-height: 1.6;
  background: color-mix(in srgb, var(--muted) 8%, var(--surface));
  color: var(--muted);
}
.vitals__verdict b { flex: 0 0 auto; font-weight: 800; color: var(--ink); }
.vitals__verdict--green { background: color-mix(in srgb, var(--green-ink) 9%, var(--surface)); color: var(--green-ink); }
.vitals__verdict--blue { background: color-mix(in srgb, var(--blue-deep) 9%, var(--surface)); color: var(--blue-deep); }
.vitals__verdict--amber { background: color-mix(in srgb, var(--amber-ink) 11%, var(--surface)); color: var(--amber-ink); }
.vitals__verdict--red { background: color-mix(in srgb, var(--red-ink) 10%, var(--surface)); color: var(--red-ink); }

/* ---------- 单列流（原型 924 + wf-screen）：主列 880px 居中，原 1fr + 300px 侧栏栅格撤掉 ---------- */
.state__grid { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--wf-space-4); align-items: start; }
/* #118：隐式 auto 轨按 min-content 解算（390 宽实测 387.9px，容器仅 354px），
   卡片被撑到 388px 导致整页横向溢出；显式 minmax(0,1fr) 让子项可收缩 */
.state__col { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--wf-space-4); }
/* 全空态容器（2026-11-06 走查）：视觉形态统一交给 V2ResultState（66px 图标盘那套），
   本层只做栅格占位——移动端单列自然满宽；有数据时本节点不渲染，原布局不受影响 */
/* PC 双栏看板（2026-11-05 用户定稿「拒绝 1100px 拉面条」）：
   1101 以上左 60% 调控中心 / 右 40% 复习 + 掌握分布 + 学习偏好，趋势图满宽横贯顶部。
   .state__col 用 display:contents 拆掉移动端的单列包裹层，让四块卡片直接进栅格——
   DOM 顺序一字不改，移动端（≤1100）仍是原来的单列流。 */
@media (min-width: 1024px) {
  .state__grid {
    grid-template-columns: minmax(0, 3fr) minmax(0, 2fr);
    gap: 18px;
    align-items: start;
  }
  .state__col { display: contents; }
  .state__trend { grid-column: 1 / -1; }
  /* 会话读取失败条在双栏下占整行：此前 auto-place 只占左栏，右半屏空出一大块（2026-12-19 错误态走查）。 */
  .state__inline-error { grid-column: 1 / -1; }
  /* 全空态整卡横贯双栏（不占格子，避免 auto-placement 把 side 顶下去留两处空洞） */
  .state__hero { grid-column: 1 / -1; }
  /* 用 state__adv 这个放置专用类别名，不写第二处 `.advisory {`：
     grid-track 回归测试按「选择器后紧跟 {」扫源码取第一条规则，
     多出来的 `.advisory {` 块会把它读到、误判轨道声明丢失 */
  .state__adv { grid-column: 1; }
  /* 右栏整列交给 .side 自己堆叠（display:grid），不用显式行——
     显式行会被左栏卡的高度均分，右栏卡之间撑出大段空白（用户截图实证）。
     2026-11-29 二次走查：行高改回按内容——1fr 均分把「复习清单」空态也拉成
     171px（卡头 49px + 122px 空白），空卡比内容更抢眼；现在空态只占卡头高度，
     右栏底部即使留一点页底色，也比一张空壳卡轻。 */
  .side { grid-column: 2; grid-auto-rows: min-content; align-content: start; align-self: stretch; }
}

/* ---------- 趋势图 ----------
   2026-09-27 死 CSS 清理：.chart / .suggest 卡级容器模板已无（现役卡是 band），删除 */
/* 42/90 天窗口切换 → 原型 wf-filter 胶囊语言（841-846）：白底 + 1px line 描边，
   选中态去描边 + 蓝 12% 底，不再用灰底轨道 + 内嵌投影（那是分段控件的老语法） */
/* 窗口切换器（2026-11-06 走查）：36px 大胶囊在移动端换行独占一行。收成 26px 紧凑分段
   控件（用户给档：26 高 / 12px 字号），与卡片标题同一行右侧，省一整行高度。
   2026-12-16 设计契约：分段器项走控件档 8px（不再 6px）。
   （标题行 band__head 是 flex-wrap，同一行放得下就不再折行。） */
.seg { display: inline-flex; gap: var(--wf-space-1); }
.seg__item {
  min-height: 36px; padding: 2px 10px;
  display: inline-flex; align-items: center;
  border: 1px solid var(--line); background: var(--surface);
  border-radius: var(--wf-radius-md);
  font: inherit; font-size: calc(12px * var(--mk-fs-scale)); font-weight: 600; color: var(--muted); cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease, border-color 0.15s ease;
}
.seg__item:hover { color: var(--blue-deep); border-color: color-mix(in srgb, var(--blue) 35%, transparent); }
.seg__item--on {
  border-color: transparent;
  background: color-mix(in srgb, var(--blue) 12%, transparent);
  color: var(--blue-deep);
}

/* ---------- AI 建议 ---------- */
/* 单列 grid 一律显式轨道（#122，同 .state__col/.state__main 的 #118 判例）：隐式 auto 轨
   按子项 min-content 解算，一个不可收缩的长药丸就能把整页撑出 21px 横向滚动。 */
.suggest__list { display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; }
.sug {
  display: grid; grid-template-columns: 38px 1fr auto;
  align-items: center; gap: var(--wf-space-3);
  padding: 12px 14px;
  border: 1px solid var(--line);
  border-radius: var(--wf-radius-lg); /* 圆角阶梯：面板 */
  transition: transform 0.15s ease, box-shadow 0.15s ease;
}
.sug__icon { width: 38px; height: 38px; border-radius: var(--wf-radius-lg); display: grid; place-items: center; }
.sug__body strong { font-size: calc(13.5px * var(--mk-fs-scale)); }
.sug__body p { margin: 3px 0 0; font-size: calc(12.5px * var(--mk-fs-scale)); color: var(--muted); line-height: 1.6; }
/* 建议动作单独一行（不再塞进括号）：状态一行、动作一行，布局自己说明先后 */
.sug__body .sug__action { margin-top: 2px; color: var(--ink); font-weight: 600; }
.sug__cta {
  /* 走查 2026-10-08 #79：这枚「继续」此前只有 7px 上下内边距，桌面实测约 45×30，
     比同页「查看学习历史」（107×44）小一截，是触控热区不达标的可点元素。
     抬到 36px 触控底线，宽度随文案（inline-flex 居中），不改变它在卡内的次级观感。
     2026-11-06 审计 §1：圆角从全圆胶囊改为 8px 控件档（同心圆角法则）；
     36px 高度是既有 a11y 回归用例锁住的下沿（.sug__cta ≥36），按「测试锁住的旧口径」保留。 */
  display: inline-flex; align-items: center; justify-content: center;
  min-height: 36px;
  font-size: var(--mk-fs-12); font-weight: 800; color: var(--blue-deep);
  border: 1px solid color-mix(in srgb, var(--blue) 40%, transparent);
  background: color-mix(in srgb, var(--blue) 6%, transparent);
  padding: 7px 13px; border-radius: var(--wf-radius-md);
  cursor: pointer; white-space: nowrap;
  transition: background var(--wf-duration-fast, 120ms) ease;
}
.sug__cta:hover { background: color-mix(in srgb, var(--blue) 12%, transparent); }
/* 2026-09-27 死 CSS 清理：.sug--done / .sug__done 的「已完成」形态模板已无（level 只剩 info/warning/critical） */

/* ---------- AI 调控建议卡（原型 wf-advisory，788-793 / 1971-1982） ----------
   4px 琥珀左边条 + 琥珀星标 head + 正文 + 主次双按钮 + 成功回执行 + 次级区块（学习调控）。
   pad 走 16（同 .card band 的内边距节奏），左边条由 border-left 提供，故右侧/下方补 16。 */
.advisory {
  display: grid; grid-template-columns: minmax(0, 1fr); gap: 11px;
  padding: 14px 16px 16px;
  /* 4px 琥珀左边条已撤（2026-11-05 用户定稿）：诊断/建议/调控日志全卡共染一色后，
     「需要确认的」和「系统已办完的」分不出轻重；状态由下方「待我处理 N」承担 */
}
.advisory__head {
  display: flex; align-items: center; gap: 7px;
  font-size: calc(12.5px * var(--mk-fs-scale)); font-weight: 800; color: var(--ink);
}
.advisory__head strong { font-size: calc(14px * var(--mk-fs-scale)); }
.advisory__star { width: 15px; height: 15px; flex: 0 0 auto; color: var(--amber); }
/* 卡头右侧的来源标注（AI 生成 / 系统建议）：跟 head 同色会抢星标语义，压回 meta 灰 */
.advisory__head .band__meta { margin-left: auto; font-weight: 600; color: var(--faint); }
.advisory__body { display: grid; grid-template-columns: minmax(0, 1fr); gap: 11px; }
.advisory__actions { display: flex; gap: 9px; flex-wrap: wrap; }
.advisory__multi { margin: 0; font-size: calc(12.5px * var(--mk-fs-scale)); color: var(--muted); }
.advisory__done { margin: 0; font-size: calc(12.5px * var(--mk-fs-scale)); font-weight: 700; color: var(--green-ink); }
/* 次级区块（学习调控）：与正文之间用分隔线分层，卡内再分一层，避免与建议正文糊在一起 */
.advisory__sub {
  display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--wf-space-3);
  margin-top: 2px; padding-top: 14px;
  border-top: 1px solid var(--line);
}
/* 区块头「学习调控」已撤（2026-11-05）：.advisory__subhead 样式随之删除 */

/* 主次双按钮（原型 wf-btn 279-286；2026-11-06 审计 §1 同心圆角 + 高度收敛）：
   卡内按钮 32px / 8px 圆角（外层卡 16px，内层控件走 --wf-radius-md），禁用 44px 全圆胶囊；
   字号走 micro 档（12~13px）。窄屏由文末 640 档抬回 44 触控带。 */
.adv-btn {
  display: inline-flex; align-items: center; justify-content: center;
  min-height: 32px; padding: 0 14px;
  border: 1px solid transparent; border-radius: var(--wf-radius-md);
  font: inherit; font-size: var(--mk-fs-micro); font-weight: 700;
  cursor: pointer; white-space: nowrap;
  transition: transform 0.16s ease, background 0.16s ease, border-color 0.16s ease;
}
.adv-btn:disabled { cursor: default; opacity: 0.7; }
.adv-btn--primary {
  /* 实色 --blue（原蓝渐变退役）；30% 蓝色发光投影一并删除 */
  background: var(--blue);
  /* on-primary token（非硬编码 hex）：亮色下白字压深蓝，暗色下反向取深字压亮蓝 --mk-blue #5b8def */
  color: var(--text-on-primary);
}
.adv-btn--primary:not(:disabled):hover { background: var(--wf-color-primary-dark); }
.adv-btn--primary:not(:disabled):active { transform: scale(0.98); }
.adv-btn--ghost { background: var(--surface); border-color: var(--line); color: var(--muted); }
.adv-btn--ghost:not(:disabled):hover {
  border-color: color-mix(in srgb, var(--blue) 35%, transparent); color: var(--blue-deep);
}

/* ---------- 两行清单卡（原型 wf-reviewlist，794-799）：名称 + 84px 进度条 + 右对齐数值 ---------- */
.rlist__rows { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--wf-space-3); }
.rlist__row { display: grid; grid-template-columns: 1fr 84px 40px; align-items: center; gap: 10px; font-size: calc(13px * var(--mk-fs-scale)); }
.rlist__name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
.rlist__pct {
  text-align: right; color: var(--faint); font-size: calc(12px * var(--mk-fs-scale)); font-variant-numeric: tabular-nums;
}
/* 进度条原语（原型 wf-bar 267-268）：6px 轨（--bar-track）+ 蓝→青渐变填充 */
.wf-bar { height: 6px; border-radius: var(--wf-radius-pill); background: var(--bar-track, color-mix(in srgb, var(--line) 60%, transparent)); overflow: hidden; }
.wf-bar > i { display: block; height: 100%; border-radius: var(--wf-radius-pill); background: linear-gradient(90deg, var(--blue), var(--cyan)); transition: width var(--wf-duration-slow, 0.4s) var(--wf-ease-out, ease); }
/* 逐行进度条样式（.rlist__row 系列）现由复习清单独用；掌握分布已改三色分段条（.mbar）。
   2026-12-05 走查修复：待学习不再渲染前景段，剩余量由 .mbar 的空轨道承担——
   此前 .mbar__seg--pending 用 --muted 实色铺满 100%，0/4 时整条读成「全部学完」。
   类名保留（图例圆点 .mbar__dot--pending 仍用它），但不再参与分段条绘制。 */

/* ---------- 原侧栏（原型该屏单列流，无 300px 侧栏）：并入主列后不再吸顶——
   单列里 sticky 只会在滚动时把两张说明卡悬在内容上，压住下方的复习/掌握卡 ---------- */
.side { display: grid; gap: var(--wf-space-3); }
.sidecard { padding: 16px 18px; display: grid; gap: 10px; }
.pref, .legend { list-style: none; margin: 0; padding: 0; display: grid; gap: 10px; }
.pref li { display: grid; gap: 2px; }
.pref strong { font-size: calc(13px * var(--mk-fs-scale)); }
.pref span { font-size: calc(12.5px * var(--mk-fs-scale)); color: color-mix(in srgb, var(--ink) 72%, var(--muted)); }
.legend li { display: flex; align-items: baseline; gap: var(--wf-space-2); font-size: calc(12.5px * var(--mk-fs-scale)); color: color-mix(in srgb, var(--ink) 72%, var(--muted)); line-height: 1.65; }
/* 无色点的口径行（2026-12-09）：缩进对齐到色点行正文，不借用「蓝 = 学习负荷」的索引语义 */
.legend__plain { padding-left: 17px; }
.dot { width: 9px; height: 9px; border-radius: 50%; display: inline-block; flex: 0 0 auto; }
.dot--green { background: var(--wf-color-success); }
.dot--blue { background: var(--blue); }
.dot--purple { background: var(--accent); }

@media (max-width: 1100px) {
  .state__main { padding: 16px 14px 32px; }
  /* 42/90 天分段控件是触屏主入口之一：药丸高度抬到触控口径（容器本身已 36px 基线） */
  .seg__item { padding: 2px 8px; }
}


/* 2026-09-27 死 CSS 清理：.metric__note--red 与上一块重复、.chart__controls 模板已无 */
.chart__loading { display: grid; justify-items: center; padding: 40px 0; }
.chart__retry {
  margin-top: 10px;
  min-height: 36px;
  font: inherit; font-size: var(--mk-fs-12); font-weight: 800; color: var(--blue-deep);
  border: 1px solid color-mix(in srgb, var(--blue) 40%, transparent);
  background: color-mix(in srgb, var(--blue) 6%, transparent);
  padding: 7px 14px; border-radius: var(--wf-radius-md); cursor: pointer;
  transition: background var(--wf-duration-fast, 120ms) ease;
}
.chart__retry:hover { background: color-mix(in srgb, var(--blue) 12%, transparent); }
.chart__empty {
  padding: 30px 0; text-align: center; color: var(--faint); font-size: calc(13px * var(--mk-fs-scale));
  border: 1px dashed var(--line); border-radius: var(--wf-radius-xl); background: var(--canvas);
}
.sug--critical { border-color: color-mix(in srgb, var(--red) 35%, transparent); }
.sug--warning { border-color: color-mix(in srgb, var(--amber) 35%, transparent); }
.state__main { width: 100%; }


/* skill 引导块
   2026-11-06 审计 §3：诊断行（.guide__diag）与无动作时的标题（.guide__title）随
   「首页破冰引导」一起删除——它们的文案来自 headline/subtitle/warningCopy。现役只有
   建议行（真实动作深链）+ 依据行 + 紧凑提示行，.guide 容器保留（单列显式轨道，#122）。 */
.guide { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--wf-space-2); }
.guide__plan {
  margin: 0;
  font-size: calc(13px * var(--mk-fs-scale)); line-height: 1.65; color: var(--muted);
}
/* 建议行是全卡最重要的句子：颜色抬一档、字重抬一档 */
.guide__plan { color: var(--ink); }
.guide__plan span { font-weight: 600; }
/* 建议与调控互相引用（2026-09-27）：依据行把 AI 建议挂回到调控区的证据条目 */
.guide__evidence { margin: 0; font-size: var(--mk-fs-12); color: var(--faint); line-height: 1.6; }
/* 无证据降级提示（state/iphone/6）：琥珀色与「预警」语言同族，区别于普通依据行 */
.guide__evidence--warn { color: var(--amber-ink); }
.suggest__list--warnings { border-top: 1px dashed var(--line); padding-top: 12px; }

/* ---------- AI 决策记录 ---------- */
/* 诊断依据（原「状态评审」，2026-09-27 移入调控区）：与 ctl 各段同一分隔语言 */
.ctl__review { margin-top: 16px; padding: 14px 0 0; border: 0; border-top: 1px solid var(--line); }
.review__toggle {
  width: 100%; min-height: 36px;
  /* font: inherit：h3 包 button 后，标题字号/字重由 h3 提供（button 默认不吃继承字体） */
  font: inherit;
  display: flex; align-items: center; gap: var(--wf-space-2);
  padding: 0; border: 0; background: none; cursor: pointer; text-align: left;
}
.review__toggle .band__chev { margin-left: auto; }
.review__body { margin-top: 10px; }
.review__title { margin: 0; font-size: calc(15px * var(--mk-fs-scale)); }
.review__src { font-size: calc(12px * var(--mk-fs-scale)); color: var(--faint); }
.review__narrative { margin: 8px 0 0; font-size: calc(13px * var(--mk-fs-scale)); line-height: 1.6; }
.review__list { margin: 10px 0 0; padding-left: 16px; display: grid; gap: var(--wf-space-2); }
.review__item strong { display: block; font-size: calc(13px * var(--mk-fs-scale)); }
.review__action { display: block; margin-top: 2px; font-size: calc(12px * var(--mk-fs-scale)); color: var(--faint); }
/* ---------- 学习调控（2026-09-27）：待确认 / 已自动处理 / 已执行的调整 ---------- */
.ctl { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--wf-space-2); }
.ctl + .ctl { margin-top: 16px; padding-top: 14px; border-top: 1px solid var(--line); }
.ctl__label { margin: 0; font-size: calc(12px * var(--mk-fs-scale)); font-weight: 800; color: var(--faint); letter-spacing: 0.04em; }
.ctl__label b { margin-left: 6px; color: var(--blue); }
/* .ctl__empty 已删（2026-11-05）：空态段落在「无待确认整块隐藏」那一刀移除后，
   这条样式靠模板注释里的类名残留存活；本轮注释重写后规则 7 正确判死，随之删除 */
.ctl-card {
  display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--wf-space-2);
  padding: 13px 15px;
  border: 1px solid color-mix(in srgb, var(--blue) 28%, var(--line));
  border-radius: var(--wf-radius-lg); /* 圆角阶梯：次级面板 */
  background: color-mix(in srgb, var(--blue) 4%, var(--surface));
}
.ctl-card__head { display: flex; align-items: center; gap: var(--wf-space-2); }
/* 路径名药丸（390 实测 249px nowrap）是整页横向溢出的 min-content 源头：
   药丸必须可收缩并省略，卡头行才允许比内容窄（配合各层 minmax(0,1fr) 轨道，#122）。 */
.ctl-card__head .dec__tag { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.ctl-card__head time { margin-left: auto; font-size: calc(12px * var(--mk-fs-scale)); color: var(--faint); white-space: nowrap; }
.ctl-card__merged { font-size: calc(12px * var(--mk-fs-scale)); color: var(--amber-ink); }
.ctl-card__body { margin: 0; font-size: calc(13px * var(--mk-fs-scale)); line-height: 1.65; color: var(--ink); }
.ctl-card__evidence { margin: 0; font-size: calc(12px * var(--mk-fs-scale)); color: var(--muted); line-height: 1.6; }
/* 调整策略禁用该卡确认入口的原因行 */
.ctl-card__blocked { margin: 0; font-size: calc(12px * var(--mk-fs-scale)); color: var(--amber-ink, #b45309); line-height: 1.6; }
.ctl-card__actions { display: flex; align-items: center; gap: var(--wf-space-2); flex-wrap: wrap; }
.ctl-card__preview {
  display: grid; gap: var(--wf-space-2);
  padding: 11px 12px;
  border: 1px solid color-mix(in srgb, var(--blue) 24%, var(--line));
  border-radius: var(--wf-radius-lg);
  background: color-mix(in srgb, var(--blue) 5%, transparent);
}
.ctl-card__preview-head { display: flex; align-items: center; gap: var(--wf-space-2); flex-wrap: wrap; }
.ctl-card__preview-head strong { font-size: calc(12.5px * var(--mk-fs-scale)); color: var(--ink); }
.ctl-card__preview-text { margin: 0; font-size: calc(12.5px * var(--mk-fs-scale)); line-height: 1.65; color: var(--ink); }
.ctl-card__preview-scope { margin: 0; font-size: calc(12px * var(--mk-fs-scale)); color: var(--muted); }
.ctl-card__preview-note { margin: 0; font-size: calc(12px * var(--mk-fs-scale)); line-height: 1.6; color: var(--faint); }
.ctl-btn {
  /* 2026-11-06 审计 §1：卡内按钮 32px 高 / 8px 圆角（外层 .ctl-card 12px，同心圆角法则），
     不再用全圆胶囊；字号走 micro 档。窄屏由下方 640 档抬回 44 触控带。 */
  min-height: 32px; padding: 0 12px;
  border: 1px solid var(--line); border-radius: var(--wf-radius-md);
  background: var(--surface); color: var(--muted);
  font-size: var(--mk-fs-micro); font-weight: 700; cursor: pointer;
  transition: border-color 0.15s ease, color 0.15s ease, background 0.15s ease, transform 0.15s ease;
}
.ctl-btn:hover { color: var(--ink); border-color: color-mix(in srgb, var(--ink) 30%, transparent); }
.ctl-btn--primary {
  border-color: transparent;
  /* 实色 --blue（原蓝渐变退役），hover 改为加深底色而非 brightness 滤镜 */
  background: var(--blue);
  color: var(--text-on-primary); font-weight: 800;
}
.ctl-btn--primary:not(:disabled):hover { color: var(--text-on-primary); background: var(--wf-color-primary-dark); border-color: transparent; }
.ctl-btn--primary:not(:disabled):active { transform: scale(0.98); }
.ctl-btn--primary:disabled { filter: saturate(0.4); cursor: default; }
.ctl-btn--ghost { border-color: transparent; background: transparent; }
.ctl__rows { margin: 0; padding: 0; list-style: none; display: grid; gap: var(--wf-space-2); }
.ctl__rows li { display: flex; align-items: baseline; gap: 10px; }
.ctl__row-text { flex: 1; min-width: 0; font-size: calc(12.5px * var(--mk-fs-scale)); color: color-mix(in srgb, var(--ink) 72%, var(--muted)); line-height: 1.6; }
.ctl__row-time { font-size: calc(12px * var(--mk-fs-scale)); color: var(--faint); white-space: nowrap; }
/* 记录超长时的展开出口：次级文字按钮，不抢 CTA 的视觉层级 */
.ctl__more {
  margin-top: 8px;
  padding: 0;
  border: 0;
  background: none;
  font: inherit;
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 700;
  color: var(--blue-deep);
  cursor: pointer;
}
.ctl__more:hover { text-decoration: underline; }
.ctl__more:focus-visible { outline: 2px solid var(--blue); outline-offset: 2px; border-radius: var(--wf-radius-xs); }
/* 状态小方签（2026-11-06 审计 §1）：12px 字 + 16px 行高 + 2px 上下内衬 = 20px 高，
   4px 圆角、半透明底、无描边（6px 内衬只影响左右，不撑高） */
.dec__tag { font-size: var(--mk-fs-12); font-weight: 800; line-height: 16px; padding: 2px 6px; border-radius: var(--wf-radius-xs); white-space: nowrap; }
.dec__tag--blue { color: var(--blue-ink); background: color-mix(in srgb, var(--blue-deep) 12%, var(--surface)); }
.dec__tag--purple { color: var(--purple-ink); background: color-mix(in srgb, var(--purple-ink) 12%, var(--surface)); }
.dec__tag--cyan { color: var(--wf-color-secondary-dark); background: color-mix(in srgb, var(--cyan) 12%, var(--surface)); }
.dec__tag--amber { color: var(--amber-ink); background: color-mix(in srgb, var(--amber-ink) 13%, var(--surface)); }
.dec__tag--green { color: var(--green-ink); background: color-mix(in srgb, var(--green-ink) 12%, var(--surface)); }
@media (max-width: 640px) {
  /* 确认调整 / 采用建议是本页关键动作，触屏抬到 44 触控带（mobile:spec lt44 口径）——
     桌面档的 32px 只服务指针；手指上不缩小热区 */
  .ctl-card__actions .ctl-btn,
  .ctl-card__preview .ctl-btn { min-height: 44px; flex: 1; }
  .adv-btn { min-height: 44px; flex: 1; }
  .ctl__rows li { flex-wrap: wrap; }
  /* 卡头（2026-11-25 走查）：路径名药丸 + 「近 N 次课反复提示」+ 时间三者同排，
     390 下药丸被截成「每周 Excel 报表合并…」——专有名词不该省略。允许换行后：
     第一行药丸 + 时间（贴右），「近 N 次」自然落到第二行，药丸在 390/320 都能读全。 */
  .ctl-card__head { flex-wrap: wrap; row-gap: var(--wf-space-1); }
  .ctl-card__head time { order: 2; }
  .ctl-card__merged { order: 3; }
}

/* 320 档（2026-11-25 走查）：复习清单条目名只剩 ~115px，「读入Excel为DataFrame」
   被截成「读入Excel为Data…」，手机上也没有悬停看全称的退路。改成两行：
   名称独占一行（可折行），进度条与百分比在下一行。 */
@media (max-width: 360px) {
  .rlist__row {
    grid-template-columns: minmax(0, 1fr) 40px;
    grid-template-areas: "name name" "bar pct";
    row-gap: 6px;
  }
  .rlist__name {
    grid-area: name;
    white-space: normal;
    overflow: visible;
    text-overflow: clip;
    line-height: 1.45;
  }
  .rlist__row .wf-bar { grid-area: bar; }
  .rlist__pct { grid-area: pct; }
  /* 卡头在 320 会折成两行：第一行路径名，第二行「近 N 次提示 + 时间」。
     调换后两行的读法才是「是什么 → 提示了什么 → 什么时候」。 */
  .ctl-card__head .ctl-card__merged { order: 2; }
  .ctl-card__head time { order: 3; margin-left: auto; }
}


.chart__empty strong { font-size: calc(14px * var(--mk-fs-scale)); color: var(--muted); display: block; margin-bottom: 6px; }
.chart__empty p { margin: 0; font-size: calc(12.5px * var(--mk-fs-scale)); color: var(--faint); }
/* 引导文案加载失败时的原地重试按钮（2026-11-06 审计 §1：卡内按钮改 8px 控件圆角，
   不再用 16px 大圆角；高度维持 36+ 的触控带，见 .chart__retry 同类取舍） */
.guide-retry {
  margin-left: 8px; padding: 9px 12px; border-radius: var(--wf-radius-md);
  border: 1px solid var(--line); background: var(--surface);
  font-size: var(--mk-fs-micro); font-weight: 700; color: var(--blue-deep); cursor: pointer;
  transition: background var(--wf-duration-fast, 120ms) ease, border-color var(--wf-duration-fast, 120ms) ease;
}
.guide-retry:not(:disabled):hover {
  border-color: color-mix(in srgb, var(--blue) 35%, transparent);
  background: color-mix(in srgb, var(--blue) 6%, var(--surface));
}
.guide-retry:disabled { opacity: .6; cursor: default; }


/* ---------- intervals.icu 风格负荷图 ---------- */
/* 标题旁 ⓘ + 弹层（2026-11-05：原页底「指标说明」独立卡迁入） */
.band__help { position: relative; display: inline-flex; }
.band__help-btn {
  cursor: pointer; list-style: none;
  display: inline-grid; place-items: center;
  width: 22px; height: 22px; border-radius: 50%;
  color: var(--faint); font-size: calc(14px * var(--mk-fs-scale)); line-height: 1;
  transition: background var(--wf-duration-fast, 120ms) ease, color var(--wf-duration-fast, 120ms) ease;
}
.band__help-btn::-webkit-details-marker { display: none; }
.band__help-btn:hover { color: var(--blue-deep); background: color-mix(in srgb, var(--blue) 10%, transparent); }
.band__help[open] .band__help-btn { color: var(--blue-deep); }
/* 触控热区（2026-12-03 多分辨率走查 P2-3）：ⓘ 只有 22×22，低于 36 的触控地板。触控档把圆钮
   扩到 36×36（仍是正圆、字形居中），上下各让 8px 负外边距回去，标题行高基本不动。 */
@media (hover: none), (pointer: coarse), (max-width: 1024px) {
  .band__help-btn { width: 36px; height: 36px; margin-block: calc(-1 * var(--mk-space-2)); }
}
.band__help .legend {
  position: absolute; left: 0; top: calc(100% + 6px); z-index: 30;
  width: min(340px, calc(100vw - 64px));
  padding: 12px 14px;
  background: var(--surface); border: 1px solid var(--line);
  border-radius: var(--wf-radius-lg); box-shadow: var(--wf-shadow-modal);
}
@media (prefers-reduced-motion: no-preference) {
  .band__help[open] .legend { animation: state-pop-in 0.14s var(--wf-ease-out, ease) both; }
}
@keyframes state-pop-in {
  from { opacity: 0; transform: translateY(-4px); }
  to { opacity: 1; transform: none; }
}
/* 2026-11-24 走查：窄屏 ⓘ 跟在标题后（x≈224），326px 弹层向右溢出到 550px，
   右半截被页宽裁掉。窄屏把 ⓘ 推到标题行最右、弹层右对齐，整块落回卡内。 */
@media (max-width: 640px) {
  .band__help { margin-left: auto; }
  .band__help .legend { left: auto; right: 0; }
}
/* 掌握分布三色分段条 */
.mbar {
  display: flex; height: 8px; border-radius: var(--wf-radius-pill); overflow: hidden;
  background: color-mix(in srgb, var(--line) 55%, transparent);
}
.mbar__seg { display: block; height: 100%; transition: width var(--wf-duration-slow, 0.4s) var(--wf-ease-out, ease); }
.mbar__seg--mastered { background: var(--wf-color-success); }
.mbar__seg--learning { background: var(--blue); }
/* 待学习不再画前景段（2026-12-05 走查）：0/4 时曾把整条轨道填成实心灰，
   读起来像 100%。剩余量交给 .mbar 的空轨道表达；图例圆点仍用这个类。 */
.mbar__legend {
  list-style: none; margin: 10px 0 0; padding: 0;
  display: flex; flex-wrap: wrap; gap: 6px 16px;
  font-size: calc(12px * var(--mk-fs-scale)); color: var(--muted);
}
.mbar__legend b { color: var(--ink); font-variant-numeric: tabular-nums; }
.mbar__dot { width: 9px; height: 9px; border-radius: 50%; display: inline-block; margin-right: 5px; }
.mbar__dot--mastered { background: var(--wf-color-success); }
.mbar__dot--learning { background: var(--blue); }
.mbar__dot--pending { background: var(--muted); }
/* 学习偏好折叠头（details 的 summary 复用 .band__head 语言） */
.pref-fold__head { cursor: pointer; list-style: none; }
.pref-fold__head::-webkit-details-marker { display: none; }
/* 折叠卡防溢出（2026-11-05 用户截图）：摘要一行 nowrap 的自然宽（~468px）顺着
   flex/grid 两层 min-width:auto 一路顶破栅格轨道——402 实测卡 567、head 565，右缘越界 165px。
   details（grid 容器）与 summary（grid 项）都要补 min-width:0 轨道才收得住；
   摘要文本交给 .band__meta 已有的 ellipsis 收尾 */
.pref-fold,
.pref-fold__head { min-width: 0; }
/* 窄屏 .band__head 的 flex-wrap:wrap 把 ▾ 挤到第二行左缘（读作一颗游离的箭头，
   2026-11-05 用户截图）。注意 scoped 编译会给每条规则追加 [data-v] 属性选择器：
   `.band__head[data-v]` 与 `.pref-fold__head[data-v]` 同为 (0,2,0)，后者写在前面就输。
   所以这里用「后代 + 双类」抬到 (0,3,0)，稳赢 regardless of 顺序。
   另外 flex-wrap 按「假设主尺寸」折行，标题自然宽永远超一行——不止要收回
   flex-basis，还得禁掉本卡头部的折行，让收缩/ellipsis 接手 */
.pref-fold .band__head { flex-wrap: nowrap; }
.pref-fold .band__title { flex: 1 1 auto; min-width: 0; }
/* 展开后摘要行与下方全量列表重复（同一句话还是截断的），展开态收起摘要只留标题 */
.pref-fold[open] .band__meta { display: none; }
.pref-fold[open] .band__chev { transform: rotate(180deg); }
.pref-fold .band__chev { transition: transform 0.16s ease; }
/* 无调整时的紧凑引导行 */
.guide--compact { display: grid; gap: var(--wf-space-1); }
.guide--compact .guide__evidence { margin: 0; }
.ff-dot { width: 10px; height: 10px; border-radius: 50%; display: inline-block; margin-right: 5px; }
.ff-dot--fitness { background: var(--blue); }
.ff-dot--fatigue { background: var(--accent); }
.ff-dot--lsb { background: var(--wf-color-success); }

/* ff-chart 承载 y 轴刻度的绝对定位层（原型 wf-trend__chart 757-762）→ 必须是定位上下文。
   min-height（2026-10-08 走查）：SVG 是 viewBox 760×240 + preserveAspectRatio="none" 拉满宽度，
   高度 = 宽度 × 0.316 —— 390 档图区只有 104px，五条网格线 + 三条曲线 + 两条阈值线全挤在里面，
   曲线之间的差距被压到几乎看不出来。给一个高度下限后窄屏把纵向量出来（宽高比仍随宽度走，
   768/1440 档自然高 223/250px，都不触及这条下限）。刻度与阈值线都按百分比定位，跟着一起对齐。 */
.ff-chart { position: relative; width: 100%; /* 上下留白：首尾刻度是 translateY(-50%) 居中在 0%/100%，
   会向外探出半个字高（实测 6px）。2026-11-29：上边距 10 → 18——图例改成两行说明后，
   顶刻度与图例只隔 4px，视觉上糊在一起（用户实拍）。 */ margin: 18px 0 10px; padding-bottom: 0; }
/* X 轴日期回到正常文档流：绝对定位贴底会与 Y 轴最低刻度（-35）共享左下角而撞字 */
.ff-xaxis {
  position: relative; height: 16px; margin-top: 8px;
  pointer-events: none;
}
.ff-xaxis span {
  position: absolute; top: 0; transform: translateX(-50%);
  font-size: var(--mk-fs-micro); line-height: 1; color: var(--faint);
  font-variant-numeric: tabular-nums; white-space: nowrap;
}
.ff-chart svg { display: block; width: 100%; height: auto; min-height: 190px; }
/* 键盘聚焦（EG22）：图本身不承担视觉容器，聚焦用圆角描边提示可操作 */
.ff-chart:focus-visible { outline: 2px solid var(--blue); outline-offset: 4px; border-radius: var(--wf-radius-md); }
/* y 轴刻度（原型 wf-trend__yaxis）：贴左侧 AXIS_W 留白（46/760 ≈ 6.05%），
   与 5 条网格线同位、右对齐，正好落在 grid 的 x1=plotX0 之外的空白里 */
/* bottom 必须扣掉 X 轴占位（16px 高 + 8px 上边距）：否则最低刻度 -35 会落到
   X 轴日期文字同一底边，和 10/26 的「10」叠在一起。 */
.ff-yaxis { position: absolute; left: 0; top: 0; bottom: 24px; width: 6.05%; pointer-events: none; }
/* nowrap 必须写（2026-10-08 用户侧走查）：6.05% 在 1440 档约 45px，够放「-85」；窄屏图表只有
   329px，该列仅 20px（减 right: 6px 后 14px），三字刻度会被折成竖排数字堆（390 实测刻度框
   14×24~36px），整列读不出来。nowrap 后刻度向左伸进卡片左内边距（band__body 16px）里，
   不再折行；这是刻度列宽不动、只让它借左侧留白的最省改法。 */
.ff-yaxis span {
  position: absolute; right: 6px; transform: translateY(-50%);
  font-size: calc(12px * var(--mk-fs-scale)); line-height: 1; color: var(--faint); font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
/* 背景柱 500 条上限的口径说明（见模板 ff-trunc） */
.ff-trunc { margin: 8px 0 0; font-size: calc(12px * var(--mk-fs-scale)); color: var(--faint); }
/* 背景柱常驻图例（2026-12-02）：柱只在 hover 浮层讲过，图上没有常驻说明 */
.ff-barhint { margin: 6px 0 0; font-size: calc(12px * var(--mk-fs-scale)); line-height: 1.5; color: var(--faint); }
/* 时长柱可见度（state/iphone/3）：14% 透明在 402px 视口（柱宽 ≈4.3px）下目检不可见，
   图例声称的「柱为当日学习时长」通道形同虚设——提到 40%，与 100% 描边的曲线仍分层 */
.ff-bar { fill: color-mix(in srgb, var(--muted) 26%, transparent); }
/* 网格刻度线：压得比曲线更淡，把「刻度」和「数据」的层级拉开（走查 2026-10-08 #78） */
.ff-grid line { stroke: var(--line); stroke-width: 1; opacity: 0.45; }
/* 0 基线（2026-11-05 用户定稿）：正负分界的实线，比网格线深一档 */
.ff-zero { stroke: color-mix(in srgb, var(--ink) 38%, transparent); stroke-width: 1.25; }
.ff-line { fill: none; stroke-width: 2; stroke-linejoin: round; stroke-linecap: round; vector-effect: non-scaling-stroke; }
.ff-line--fitness { stroke: var(--blue); }
.ff-line--fatigue { stroke: var(--accent); }
.ff-line--lsb { stroke: var(--wf-color-success); }
.ff-cursor { stroke: color-mix(in srgb, var(--ink) 20%, transparent); stroke-width: 1; stroke-dasharray: 3 3; vector-effect: non-scaling-stroke; }
.ff-pt { stroke: #fff; stroke-width: 1.5; /* 负荷图数据点白描边：钉在语义色点上，双主题恒白（无对应令牌，登记保留） */ }
.ff-pt--fitness { fill: var(--blue); }
.ff-pt--fatigue { fill: var(--accent); }
.ff-pt--lsb { fill: var(--wf-color-success); }

/* 悬停读数浮层（2026-11-29）：跟随 hover 日期浮在图表顶部，离开即消失 */
.ff-tip {
  position: absolute;
  top: 4px; left: 50%;
  transform: translateX(-50%);
  z-index: 3;
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 2px 10px;
  max-width: min(340px, 88%); /* C-STATES-03：placeTip 按实测宽夹边，先 left:0 量宽再 translateX 定位 */
  padding: 6px 10px;
  border: 1px solid var(--line);
  border-radius: var(--wf-radius-md);
  background: var(--surface);
  box-shadow: var(--wf-shadow-raised);
  font-size: calc(12px * var(--mk-fs-scale));
  line-height: 1.5;
  color: var(--muted);
  pointer-events: none;
}
.ff-tip b { color: var(--ink); white-space: nowrap; }
.ff-tip > span { white-space: nowrap; }
.ff-tip__metrics { color: var(--ink); font-weight: 600; }


/* ===== 移动端密度（2026-09-24）=====
   判据：统计数字 16px（2026-09-24 用户指着统计卡数字说「数字也很大」后全站统一）、
   卡片内边距 12–16px、空态/加载留白 ≤32px。批19 起 KPI 卡墙改为体检卡（vitals），
   主数值桌面 34px、移动 24px 仍受密度口径约束。放在文件末尾：同权重下后出现者胜。
   页头三合一 KPI 胶囊已于 2026-11-30 删除，原手机档换行规则随之退场。 */
@media (max-width: 1100px) {
  /* 体检卡随原卡结构退役：.vitals__value / .vitals{padding} 两条移动规则已无对应元素（死 CSS 清理），
     现役的 .vitals--meta 是趋势卡内的单行状态条，不做卡级内边距 */
  /* 移动端单列堆叠，同宽卡片必须共用一条内容轨道：sidecard 原来横向 14 而
     band 都是 16，内容左缘落在 29/31 两条线上（2026-09-26 对齐走查）。
     只动横向，竖向 12 是它自己的紧凑节奏。（原 .chart / .suggest 死选择器已清） */
  .sidecard { padding: 12px 16px; }
  .chart__loading { padding: 28px 0; }
  .chart__empty { padding: 24px 0; }
  /* 分段控件（42/90 天）与 AI 建议的 CTA 实测 34px，抬到 36（mobile:spec lt36 门禁）。
     .seg 容器自带 3px 内边距会跟着长高，视觉上仍是同一个药丸。 */
  .seg__item {
    min-height: 32px;
  }
  .sug__cta {
    min-height: 36px;
    display: inline-flex;
    align-items: center;
  }
}

/* ---------- 卡片头（2026-09-27）：本页折叠按钮退役，卡头变静态标题；
   仅「诊断依据」保留 chevron 开合 ---------- */
.band { padding: 0; }
.band__head { display: flex; align-items: center; }
.band__title {
  flex: 1; min-width: 0;
  display: flex; align-items: baseline; gap: 10px;
  padding: 14px 16px;
  text-align: left;
}
.band__title strong, .band__title .kicker { font-size: calc(14px * var(--mk-fs-scale)); }
/* 标题/角标折行读作「本节知识 / 点」「学习偏 / 好」那种断词，比截断更难看，直接禁掉 */
.band__title strong, .band__title .kicker { white-space: nowrap; }
.band__meta { font-size: calc(12px * var(--mk-fs-scale)); color: var(--faint); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.band__chev { flex: 0 0 auto; color: var(--faint); transition: transform 0.2s ease; }
.band__chev--open { transform: rotate(180deg); }
.band__extra { padding-right: 12px; }
.band__link {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  min-height: 36px;
  padding: 0 16px 0 8px;
  font-size: calc(12.5px * var(--mk-fs-scale));
  font-weight: 600;
  color: var(--muted);
  text-decoration: none;
  white-space: nowrap;
  transition: color 0.15s ease;
}
.band__link:hover { color: var(--blue-deep); }
.state__mastery .band__head { flex-wrap: nowrap; }
.state__mastery .band__title { flex: 1 1 auto; }
.band__body { padding: 0 16px 16px; }
.band.sidecard .band__title { padding: 12px 16px; }
.band.sidecard .band__body { padding: 0 16px 14px; }

/* 卡头在 390 下会被挤爆（2026-09-26 用户侧对齐走查实测）：标题+副标独占一行、
   42/90 天分段控件落到第二行贴右缘（同权重下后出现者胜，必须放在本条块之后）。 */
@media (max-width: 1100px) {
  .band__head { flex-wrap: wrap; row-gap: 2px; }
  .band__title { flex: 1 1 100%; }
  /* 标题折行读作「本节知识 / 点」那种断词，比截断更难看，直接禁掉 */
  .band__title strong { white-space: nowrap; }
  .band__extra { margin-left: auto; }
}
@media (min-width: 3400px) { .review__toggle { min-height: var(--mk-ctrl-h); } } /* HIGHRES-C-07：3400/3840 按钮跟 46 令牌 */
</style>
