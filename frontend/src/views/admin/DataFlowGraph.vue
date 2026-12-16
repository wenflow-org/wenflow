<template>
  <div class="dfg" :style="semanticVars">
    <MkLoading v-if="loading" />
    <MkEmptyState v-else-if="error" tone="error" :title="error" action-text="重试" @action="load" />

    <!-- 本阶段单独失败（其余阶段成功，故整体 error 不置位）：不能画成空白画布 + 「0 字段 · 0 步」，
         那与「这阶段真没数据」无从分辨。给失败态与重试入口。 -->
    <MkEmptyState
      v-else-if="!flow && stageErrors[active]"
      tone="error"
      :title="stageErrors[active]"
      description="本阶段的字段路由接口没有返回数据，其余阶段已加载，可重试。"
      action-text="重试"
      @action="load"
    />

    <!-- 工作区：工具栏 + 流水线画布 -->
    <div v-else class="dfg-frame">
      <div class="dfg-toolbar">
        <div class="dfg-toolbar__status">
          <span class="dfg-stage-dot" :style="{ background: toneOf(flow?.stageId || '').hue }"></span>
          <!-- 阶段名走 id（2026-11-10 与总览列头同语言），中文全名留在下方入口/出口的悬停句里 -->
          <strong class="dfg-title">{{ stageZh(flow?.stageId || '') }}&nbsp;<span class="dfg-title__agent mono">{{ flow?.agentId }}</span></strong>
          <span
            class="dfg-meta"
            :title="`步 = 入口闸口（有分发时）+ 编排链节点：Skill / 代码服务 / 跨阶段引用。与页签上的「N 个」名册 Skill 数不同源，不能直接比较`"
          >{{ flow ? flow.fieldCount : '—' }} 字段 · {{ flow ? flow.steps.filter((s) => !s.sidecar).length : '—' }} 步</span>
          <!-- 搜索命中反馈（审核 #114）：无命中此前与空闲态完全一致（画布原样、无提示），
               用户分不清「没这个字段」还是「搜索没生效」；有输入即报命中数，0 命中给醒目提示。
               清除入口复用搜索框右侧 ✕（v-if="query"） -->
          <span v-if="query.trim()" class="dfg-meta dfg-hitnote" :class="{ 'dfg-hitnote--none': !queryHitCount }">
            {{ queryHitCount ? `${queryHitCount} 个字段命中` : '无匹配字段' }}
          </span>
          <!-- 业务流程一句（2026-12-09）：长链默认按「适配宽度」缩到 26%，画布上那排相位带
               在整屏视图里只剩一道细带；这句在工具栏（画布外、不参与缩放），任何缩放档都读得到
               「这个阶段是怎么跑的」。悬停给每个相位的次数口径与一句话解释。 -->
          <span v-if="phaseSummary" class="dfg-flowline" :title="phaseSummaryHint">{{ phaseSummary }}</span>
          <button
            v-if="query.trim() && queryHitCount"
            type="button"
            class="mk-btn mk-btn--sm dfg-trace-btn"
            title="按当前搜索命中的字段展开跨阶段影响范围条"
            @click="traceFromQuery"
          >追踪命中</button>
        </div>
        <div class="dfg-toolbar__controls">
          <div class="dfg-search">
            <input
              v-model="query"
              type="search"
              class="dfg-search__input"
              placeholder="搜索字段 / 数据族 / Skill"
              spellcheck="false"
              @input="onQueryInput"
            />
            <button v-if="query" type="button" class="dfg-search__clear" title="清除" @click="clearQuery">✕</button>
          </div>
          <!-- 2026-12-09（core v21 对齐）：本页看的是「字段在 Skill 间怎么流」，默认口径
               改为数据面全量（含 render=hidden 的后台字段），否则 clarification /
               cognitive_profile 这些真实产出会被 learner 可见性过滤掉，图就只剩派生字段。
               「只看学习者可见」是**收窄**开关：勾选后仅保留 render=visible。 -->
          <label v-if="sidecarCount > 0" class="dfg-switch" title="展开不占主链序号的异步/后台辅助 Skill">
            <input type="checkbox" v-model="showSidecars" />
            <span>旁路 ({{ sidecarCount }})</span>
          </label>
          <label class="dfg-switch" title="只看对学习者可见的字段（取消勾选显示完整数据面，含后台隐藏字段）">
            <input type="checkbox" v-model="onlyVisible" />
            <span>只看学习者可见</span>
          </label>
          <label class="dfg-switch" title="显示步间连线">
            <input type="checkbox" v-model="edgeFaded" />
            <span>连线</span>
          </label>
          <!-- 缩放读数（2026-10-13）：滚轮在画布上直接连续缩放（指针为锚点），拖动可平移。
               2026-12-09：长链（9 步）默认就按「适配宽度」落一个 <100% 的比例，
               所以这里补一枚显式的「适配」动作——否则用户手动放大后没有办法一键回到整屏视图。 -->
          <button
            v-if="!compactShell"
            type="button"
            class="mk-btn mk-btn--sm dfg-zoom__val"
            title="当前缩放比例，点击回到 100%"
            @click="resetDfgZoom"
          >{{ Math.round(dfgZoom * 100) }}%</button>
          <button
            v-if="!compactShell"
            type="button"
            class="mk-btn mk-btn--sm dfg-zoom__fit"
            title="缩放到刚好放下整条链路（长链默认就是这一档）"
            @click="fitDfgWidth"
          >适配宽度</button>
          <!-- 数据族筛选（2026-12-09 从画布左下角移入工具栏）：它和搜索、三枚开关是同一组
               「画布显示什么」的控件，孤零零漂在画布底角既占走面积又不在视线动线上。 -->
          <details
            v-if="flow && flow.families.length"
            class="dfg-legend dfg-legend--inline"
            :class="{ 'is-dimmed': !!focusKey && !familyFocus }"
          >
            <summary class="dfg-legend__summary" title="按数据族筛选/高亮">
              <span class="dfg-legend__summary-label">数据族</span>
              <b class="dfg-legend__summary-count">{{ flow.families.length }}</b>
              <span class="dfg-legend__chev" aria-hidden="true">⌄</span>
            </summary>
            <div class="dfg-legend__panel">
              <button
                v-for="f in flow.families.slice(0, 12)"
                :key="f.name"
                type="button"
                class="dfg-legend__item"
                :class="{ 'is-on': familyFocus === f.name }"
                @click="toggleFamily(f.name)"
                @mouseenter="hoverFamily = f.name"
                @mouseleave="hoverFamily = ''"
              >
                <i class="dfg-legend__dot"></i>{{ familyZh(f.name) }}<b>{{ f.count }}</b>
              </button>
            </div>
          </details>
        </div>
      </div>

      <!-- 图性质说明已撤（2026-12-05 收尾第 3 轮）：那条通栏只写「字段路由与流转」六个字，
           而上面刚点过「连线图」、下面就是图本身——它是一条没有增量的分隔带，
           还把画布整体往下推了一行。 -->

      <!-- 跨阶段血缘条（2026-12-02）：分组「踪」或搜索「追踪命中」后在画布上方展开，
           按 handoff 声明展示 产出 → 转交 → 归一化 → 消费 / 读取。 -->
      <section v-if="traceTarget" class="dfg-lineage" aria-label="跨阶段字段追踪">
        <header class="dfg-lineage__head">
          <strong>跨阶段追踪 · <span class="mono">{{ traceTarget.family }}</span></strong>
          <span class="dfg-meta">{{ traceTarget.fieldIds.length }} 个字段 · 按跨阶段交接声明推导</span>
          <button type="button" class="mk-btn mk-btn--sm" @click="traceTarget = null">收起</button>
        </header>
        <FieldLineageBar
          :stage-id="traceTarget.stageId"
          :field-ids="traceTarget.fieldIds"
          :family="traceTarget.family"
          :details="detailByStage"
          :defs="orchDefs"
          :stage-names="stageNames"
        />
      </section>


      <!-- 画布承载层（position: relative）：字段详情抽屉是页级浮层，
           挂在这层之上绝对定位，开关它不改变画布尺寸——否则 viewBox 与 SVG 实际盒高
           会短暂错配，连线被 preserveAspectRatio="none" 纵向拉伸。 -->
      <div class="dfg-body">

      <!-- 缩放视口 + 内容层（2026-10-13 用户：字段旅程也要支持缩放）：
           视口（.dfg-view）承担滚动与阅读栏宽度，内容层（.dfg-pipe）承担网格排版并吃 zoom ——
           两者必须分开：直接 zoom 滚动容器会让视口跟着内容一起放大，永远没有可平移的余量
           （实测 150% 时视口可视宽 = 内容可视宽 = 1590，右侧直接溢出卡片）。
           滚轮缩放 / 拖动平移挂在视口上（指针所在的元素）。 -->
      <div
        ref="viewRef"
        class="dfg-view"
        :class="{ 'is-panning': dfgPanning, 'is-compact': compactShell }"
        @wheel.prevent="onDfgWheelZoom"
        @pointerdown="onDfgPointerDown"
        @pointermove="onDfgPointerMove"
        @pointerup="onDfgPointerUp"
        @pointercancel="onDfgPointerUp"
        @click.capture="onDfgClickCapture"
      >
      <div
        ref="pipeRef"
        class="dfg-pipe"
        :class="{ 'is-dimmed': !!focusKey }"
        :style="dfgZoomStyle"
      >
        <!-- 连线层（Bus 总线：卡右缘 → 右侧走廊 → 目标卡右缘，不穿卡片内容）。
             尺寸走 viewBox + 100% 而不是 width/height 属性：属性值在 CSS zoom + 分数设备像素比
             （Windows 4K 缩放）下与实际生效盒宽可能对不上，连线整层会横向错位；
             viewBox 把「用户单位」明确钉在内容层 CSS px 上，多余的差异只会体现在容器尺寸里。 -->
        <svg
          class="dfg-edges"
          :viewBox="`0 0 ${Math.max(1, pipeW)} ${Math.max(1, pipeH)}`"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <g v-for="(e, i) in edgeGeoms" :key="i">
            <template v-if="e.d">
              <!-- 颜色走 style（不是 presentation attribute）：阶段色是 CSS 变量，
                   attribute 里的 var() 不生效，style 里才继承得到深色档。 -->
              <path
                :d="e.d"
                fill="none"
                :style="{ stroke: e.hue, opacity: e.op }"
                :stroke-width="e.highlight ? 2.4 : e.quiet ? 1.2 : 1.6"
                :class="{ 'is-hot': e.highlight, 'is-object': e.object }"
                stroke-linecap="round"
              />
              <circle :cx="e.x1" :cy="e.y1" r="3" :style="{ fill: e.hue, opacity: e.dotOp }" />
              <!-- 箭头三角单独标 class：它是实心填充图形，跟着虚线流动会一闪一闪。 -->
              <path :d="e.arrow" class="dfg-edges__tip" :style="{ fill: e.hue, opacity: e.dotOp }" />
            </template>
          </g>
        </svg>

        <!-- 三段并列（2026-10-13 用户：核心是让运营可视化看到「本阶段和上下游的配合」）：
             上游（入口交接）｜ 本阶段（闸口 + 步骤链）｜ 下游（出口移交）。
             连线按「同列 → 右侧走廊 Bus、跨列 → 水平贝塞尔」自适配（见 renderEdges），
             所以窄档折回单列栈时不用另写一套路由。 -->
        <div class="dfg-cols" :class="{ 'has-rows': usePhaseRows, 'is-sink-band': sinkBand }">
        <div v-if="entryVisible.length" class="dfg-col dfg-col--up">
        <div class="dfg-col__head"><span>上游输入</span></div>
        <!-- ===== ① 入口交接（跨阶段输入） ===== -->
        <section v-if="flow && entryVisible.length" data-card-key="__entry__" class="dfg-gate dfg-gate--entry" :class="{ 'is-flash': flashKey === '__entry__' }" :style="{ '--hz': toneOf(flow.entryFrom?.stageId || '').hue }" @mouseenter="hoverCard = '__entry__'" @mouseleave="hoverCard = ''">
          <header class="dfg-gate__head">
            <span class="dfg-gate__icon">⇣</span>
            <div class="dfg-gate__title">
              <!-- 卡题即「切到对端阶段」入口（2026-10-13 删掉顶部概览条后把跳转能力挪到这里：
                   顶部那条与这两张卡是同一条事实的复读，而跳转是唯一不能跟着丢的能力） -->
              <button
                type="button"
                class="dfg-gate__src"
                :title="`前往 ${flow.entryFrom?.stageName}（${flow.entryFrom?.stageId}-agent），看这些字段在那边是怎么产出的`"
                @click="switchStage(flow.entryFrom!.stageId)"
              >入口 · {{ stageZh(flow.entryFrom?.stageId || '') }}</button>
              <!-- 入口卡与出口卡同构：字段数由右侧「N 字段」徽章给出，对端 agent 由上面卡题
                   title 给出——此处不再复读一句「N 个字段经 X-agent 移交本阶段」
                   （2026-11-02 走查：出口卡那句已同批删除） -->
            </div>
            <span class="dfg-gate__count">{{ entryVisible.length }} 字段</span>
            <!-- 悬空入口（2026-12-10）：上游字段在本图没有可见落点。两种情况——
                 ① 消费它的 skill 在「旁路」里（勾选展开就能看到线）；
                 ② 本阶段 routings 没声明消费方（无交接装配器的阶段，见 #180）。
                 卡上直说，别让人以为画布坏了。 -->
            <span
              v-if="entryUnlinked"
              class="dfg-gate__dangling"
              title="上游移交字段在本图没有可见落点：消费它的 skill 可能在「旁路」里（勾选展开即可看到连线），或本阶段 routings 未声明消费方"
            >移交未落线</span>
            <button type="button" v-for="p in farPorts['__entry__'] || []" :key="p.dir + p.peer" class="dfg-step__port" @click="focusCard(p.peer)">{{ p.dir === 'out' ? '↳' : '来自' }} {{ p.peerLabel }}<b>{{ p.count }}</b></button>
          </header>
          <!-- 默认按数据族折叠（2026-12-02）：组行承担「读到哪一族、多少字段」，
               点开才出叶子；连线锚点取组行（见 renderEdges 的 group 回退） -->
          <FlowChipGroups
            :chips="entryVisible"
            role="entry"
            card-key="__entry__"
            :chip-title="chipTitle"
            :focus-id="focusId"
            :related-ids="relatedIds"
            :family-focus="familyFocus"
            :hover-family="hoverFamily"
            :hover-chip="hoverChip"
            :hover-card="hoverCard" :drift-field-ids="driftFieldSet"
            @open="openField"
            @hover-chip="hoverChip = $event"
            @hover-family="hoverFamily = $event"
            @trace="traceFamily($event)"
          />
        </section>
        </div><!-- /上游列 -->

        <!-- ===== 中间：Agent 内部步骤链 ===== -->
        <div v-if="flowSteps.length" class="dfg-col dfg-col--main">
        <div class="dfg-col__head">
          <span>本阶段编排</span>
          <span class="dfg-col__sub">主链 {{ mainStepCount }} 步<template v-if="sidecarCount"> · 旁路 {{ sidecarCount }}</template></span>
        </div>
        <!-- 业务相位分组成行（2026-12-09 用户：布局太长，用一些纵向空间）。
             9 张卡一字排开 ≈ 3068px，适配宽度只能压到 58%，一条横线读不出先后。
             按 step.phase 折行后（2026-12-10 起 build+open 并成「进入课堂」一行）：
             进入课堂 3 / 回合循环 4 / 收尾 2 —— 3 行，最宽一行 4 张 ≈ 1392px。
             行首那条相位头是整行宽的 grid 项，行与行之间靠它分段；列模板由 --lane-cols
             统一写入，卡片本身仍是 300px 一格。 -->
        <div
          class="dfg-steps"
          :class="{ 'is-standalone': isStandaloneStage, 'has-pill': narrowGateLane && !usePhaseRows, 'has-rows': usePhaseRows }"
          :style="{ '--lane-cols': String(laneCols) }"
        >
        <!-- 相位列（2026-12-10 转置）：每个相位一列、列内卡片纵向排。
             用 flex 列而不是 grid 行——grid 的行高是跨列共享的，教学回合那张高卡会把
             「进入课堂」列的第 2 行撑到 400px，入口胶囊下方空出一大块、装配卡被挤到视口外。 -->
        <div v-for="lane in displayLanes" :key="lane.key" class="dfg-lane-col" :class="{ 'is-sidecar-lane': lane.sidecar }">
          <div v-if="lane.head" class="dfg-lane" :class="[`is-${lane.phase}`]" :title="laneMeta(lane.phase).hint">
            <span class="dfg-lane__name">{{ laneMeta(lane.phase).label }}</span>
            <span class="dfg-lane__repeat">{{ laneMeta(lane.phase).repeat }}</span>
            <span v-if="lane.phase === 'loop'" class="dfg-lane__loop" title="这几步由每条学生消息驱动重跑，不是一次性">⟲</span>
            <span class="dfg-lane__rule"></span>
            <span class="dfg-lane__count">{{ lane.steps.length }} 步</span>
          </div>
          <div v-if="lane.sidecar" class="dfg-sidecar-sep"><span>按需拉取 / 异步（{{ lane.steps.length }}）</span></div>
          <template v-for="step in lane.steps" :key="step.agentId">
          <!-- 桥接闸口（入口整装 / 分发）—— 2026-12-09 用户走查后降级为**链上中间态胶囊**：
               它是确定性组装/分发层，不是 LLM 节点，却和两张核心 Skill 卡同宽同高，
               既抢视觉焦点，又把 5 卡并排的链路撑到横向溢出。
               收成 156px 的紧凑胶囊（只报步号 / 名称 / 分发 / 字段数），字段清单交右侧抽屉，
               卡片永不原地展开——闸口一旦展开就会把自己撑回一张大卡，等于没降级。 -->
          <section v-if="step.kind === 'bridge-entry' && step.outputChips.length" :data-card-key="step.agentId" class="dfg-pill" :class="{ 'is-flash': flashKey === step.agentId }" :style="{ '--hz': toneOf(flow!.stageId).hue }" @mouseenter="hoverCard = step.agentId" @mouseleave="hoverCard = ''">
            <button
              type="button"
              class="dfg-pill__btn"
              :data-gate-anchor="step.agentId"
              :title="`${step.agentId} · 分发 ${step.outputChips.length} 字段到下游 Skill（点击查看清单）`"
              @click="openGate(step)"
            >
              <span class="dfg-pill__top">
                <span class="dfg-pill__idx">{{ step.sidecar ? '旁路' : step.index }}</span>
                <strong class="dfg-pill__name">{{ stepTitle(step) }}</strong>
              </span>
              <span class="dfg-pill__meta">
                <span class="dfg-pill__badge">分发</span>
                <span class="dfg-pill__count">{{ step.outputChips.length }} 字段</span>
              </span>
            </button>
          </section>

          <!-- 紧凑中间态（2026-12-10）：连续声明了同一 collapseGroup 的步骤合成一张卡。
               组内三步都是确定性代码服务（投影证据 → 清缓存 → 重算快照），各占一张 300px 卡
               会把主链拉成 4 列、整图缩到 46%。合并后主链只剩两段，执行序与 summary 仍在
               卡内逐行列着（展开式，不弹抽屉）——并的是展示，不是语义。 -->
          <section v-else-if="step.kind === 'service-group'" :data-card-key="step.agentId" class="dfg-step dfg-step--bare dfg-step--group" :class="{ 'is-flash': flashKey === step.agentId }" @mouseenter="hoverCard = step.agentId" @mouseleave="hoverCard = ''">
            <header class="dfg-step__head">
              <span class="dfg-step__idx">{{ step.index }}</span>
              <strong class="dfg-step__name">{{ stepTitle(step) }}</strong>
              <span class="dfg-step__badge dfg-step__badge--svc" title="确定性代码服务：三步连续执行，没有字段路由">代码服务 ×{{ step.children?.length || 1 }}</span>
              <span class="dfg-step__spacer"></span>
            </header>
            <ol class="dfg-group-steps">
              <li v-for="c in step.children || []" :key="c.agentId" class="dfg-group-steps__item" :title="c.summary || c.agentId">
                <span class="dfg-group-steps__idx">{{ c.index }}</span>
                <span class="dfg-group-steps__name">{{ c.name }}</span>
                <span v-if="c.summary" class="dfg-group-steps__sum">{{ c.summary }}</span>
              </li>
            </ol>
          </section>

          <!-- 服务 / 跨阶段 / 无契约 Skill / aux 步骤（无字段契约，如实展示） -->
          <section v-else-if="step.kind === 'service' || step.kind === 'cross-agent' || step.kind === 'orphan' || step.kind === 'aux'" :data-card-key="step.agentId" class="dfg-step dfg-step--bare" :class="{ 'is-sidecar': step.sidecar, 'is-unresolved': step.unresolved, 'is-orphan': step.kind === 'orphan', 'is-aux': step.kind === 'aux', 'is-retired': isRetired(step), 'is-flash': flashKey === step.agentId }" @mouseenter="hoverCard = step.agentId" @mouseleave="hoverCard = ''">
            <header class="dfg-step__head">
              <span class="dfg-step__idx">{{ step.sidecar ? '旁路' : step.index }}</span>
              <strong class="dfg-step__name">{{ stepTitle(step) }}</strong>
              <!-- aux 卡（2026-12-09 用户定稿「按 1 走：改措辞，不补声明」）：
                   aux 按既有设计不进字段路由，0 输入 0 产出是如实的；原来打「0 产出」
                   会被读成「它什么都没做」。改挂「旁挂」徽章，产物去向放到下面一行说明。 -->
              <span
                v-if="step.kind === 'aux'"
                class="dfg-step__badge dfg-step__badge--aux"
                title="aux 型 skill：按既有设计不进字段路由（不是漏声明）"
              >旁挂</span>
              <span
                v-else-if="step.kind !== 'orphan'"
                class="dfg-step__badge"
                :class="step.kind === 'service' ? 'dfg-step__badge--svc' : 'dfg-step__badge--cross'"
                :title="step.kind === 'service' ? '代码入口：由编排层直接调用，可能内部再发起 LLM skill 调用（见卡内「内部 LLM」行）' : '该步骤归属其它阶段，这里只展示引用'"
              >{{ step.kind === 'service' ? '代码服务' : '跨阶段引用' }}</span>
              <span v-else class="dfg-step__badge dfg-step__badge--svc" title="该 Skill 已注册，但没有声明任何字段的产出与输入（产出直接进会话消息，不走字段路由）">无字段路由</span>
              <span v-if="step.unresolved" class="dfg-step__badge dfg-step__badge--warn" :title="UNRESOLVED_HINT">未解析</span>
              <span v-if="isRetired(step)" class="dfg-step__badge dfg-step__badge--svc" title="编排里仍保留这条声明，但自动入口已关闭">已停用</span>
              <span v-else-if="isLegacy(step)" class="dfg-step__badge dfg-step__badge--legacy" title="只在旧版 assisted 座舱接入；blackbox 主链不调用这一步">仅 assisted</span>
              <span class="dfg-step__spacer"></span>
              <!-- 阶段名是中文，等宽只留给 agentId 这类机器串 -->
              <button v-if="step.fromStage" type="button" class="dfg-step__stage" @click="switchStage(step.fromStage!)" title="跳到该阶段">→ {{ stageZh(step.fromStage) }}</button>
            </header>
            <div class="dfg-step__sub">
              <span v-if="step.kind === 'orphan' || step.kind === 'aux' || step.kind === 'service'" class="dfg-step__agent mono" :title="step.agentId">{{ step.agentId }}</span>
              <!-- 2026-11-10：代码服务卡回答「这个转接节点到底做了什么」，不再直出
                   input-framing 这类机器角色；没写 summary 的历史/新增服务仍退回角色名。 -->
              <span v-if="step.role && !step.summary" class="dfg-step__role">{{ step.role }}</span>
              <span v-if="step.condition" class="dfg-step__cond" :title="`定义原文：${step.condition}`">触发 {{ conditionText(step.condition) }}</span>
              <span v-if="step.loopOver" class="dfg-step__cond" :title="`循环对象原文：${step.loopOver}`">循环 {{ loopText(step.loopOver) }}</span>
              <button type="button" v-for="p in farPorts[step.agentId] || []" :key="p.dir + p.peer" class="dfg-step__port" @click="focusCard(p.peer)">{{ p.dir === 'out' ? '↳' : '来自' }} {{ p.peerLabel }}<b>{{ p.count }}</b></button>
            </div>
            <p v-if="step.summary" class="dfg-step__summary" :title="step.role">{{ step.summary }}</p>
            <!-- 运行时对象（2026-12-09）：代码服务的产物不进字段路由（routing 表里没有它的行），
                 所以卡上原本是 0 输入 0 产出 → 读成「这一步什么都没做」。产物其实在
                 编排定义的 variableGraph 里声明着（pendingCheckpoint / exitTicket / scenario …），
                 由 step.variableNode 指过来。虚线框 = 不是路由字段，别拿它跟芯片混读。 -->
            <div v-if="step.internalVars?.length" class="dfg-step__vars" :title="`代码直接消费的运行时对象，不进字段路由：${step.internalVars.join(' / ')}`">
              <span class="dfg-step__varslabel">产出</span>
              <span v-for="v in step.internalVars" :key="v" class="dfg-step__var">{{ v }}</span>
            </div>
            <!-- 对象交给了谁（2026-12-10 用户：看不出装配给了谁）：虚线对象边在缩小时几乎看不见，
                 卡上再写一行，任何缩放下都能读到。 -->
            <div v-if="step.feeds?.length" class="dfg-step__vars dfg-step__feeds" :title="`运行时对象直接传给：${step.feeds.map(cardLabelOf).join(' / ')}（不是字段路由，所以画虚线）`">
              <span class="dfg-step__varslabel">对象 →</span>
              <span v-for="t in step.feeds" :key="t" class="dfg-step__feed">{{ cardLabelOf(t) }}</span>
            </div>
            <!-- 内部 LLM（2026-12-10 用户：「代码服务」被读成纯代码，对外看很奇怪）。
                 这一步由代码入口直接调用，但内部会发起真实的模型调用——标出来，别让运营
                 以为这几张卡不花 token。 -->
            <div v-if="step.callsSkills?.length" class="dfg-step__vars dfg-step__llm" :title="`这一步内部会调用 LLM skill：${step.callsSkills.map(agentLabelOf).join(' / ')}（代码服务 ≠ 纯代码）`">
              <span class="dfg-step__varslabel">内部 LLM →</span>
              <span v-for="t in step.callsSkills" :key="t" class="dfg-step__llmname">{{ agentLabelOf(t) }}</span>
            </div>
            <!-- aux 产物去向（替换原来的「0 产出」读数）：说明它产出了什么、进了哪里。
                 第二行是输入来源（2026-12-10）：YAML 里 aux 的 inputs 声明了消费，
                 但没有路由行 → 图上没有入边；不写这一行会被读成「连输入都没有」。
                 两行各自受 40 字约束（见 aux-step-display.test.ts），完整句意给 title。 -->
            <p v-if="step.auxNote" class="dfg-step__summary dfg-step__auxnote" :title="step.auxNote">{{ step.auxNote }}</p>
            <p v-if="step.auxConsume" class="dfg-step__summary dfg-step__auxnote dfg-step__auxconsume" :title="step.auxConsume">{{ step.auxConsume }}</p>
          </section>

          <!-- Skill 步骤卡 -->
          <section v-else :data-card-key="step.agentId" class="dfg-step" :class="{ 'has-inputs': step.inputChips.length, 'is-sidecar': step.sidecar, 'is-empty': step.kind === 'bridge-entry' && !step.inputChips.length && !step.outputChips.length, 'is-retired': isRetired(step), 'is-legacy': isLegacy(step), 'is-flash': flashKey === step.agentId }" :style="{ '--hz': stepHue(step) }" @mouseenter="hoverCard = step.agentId" @mouseleave="hoverCard = ''">
            <header class="dfg-step__head">
              <span class="dfg-step__idx">{{ step.sidecar ? '旁路' : step.index }}</span>
              <!-- 卡题即「打开该 Skill 详情」：旅程里看到某步未解析/异常，入口必须和总览节点同一落点 -->
              <button
                v-if="step.agentId.startsWith('skill:')"
                type="button"
                class="dfg-step__name dfg-step__name--link"
                :title="step.agentId"
                @click="openSkill(step.agentId)"
              >{{ stepTitle(step) }}</button>
              <strong v-else class="dfg-step__name">{{ stepTitle(step) }}</strong>
              <span class="dfg-step__badge">Skill</span>
              <span
                v-if="!hasContract(step.agentId)"
                class="dfg-step__badge dfg-step__badge--legacy"
                title="handler-only：确定性代码聚合，prompts/core 里没有它的契约文件（不是漏登记）"
              >无契约</span>
              <span v-if="step.unresolved" class="dfg-step__badge dfg-step__badge--warn" :title="UNRESOLVED_HINT">未解析</span>
              <span v-if="isRetired(step)" class="dfg-step__badge dfg-step__badge--svc" title="编排里仍保留这条声明，但自动入口已关闭">已停用</span>
              <span class="dfg-step__spacer"></span>
              <span class="dfg-step__count">{{ step.outputChips.length }} 产出</span>
            </header>
            <div class="dfg-step__sub">
              <span class="dfg-step__agent mono" :title="step.agentId">{{ step.agentId }}</span>
              <span v-if="step.condition" class="dfg-step__cond" :title="`触发条件原文：${step.condition}`">触发 {{ conditionText(step.condition) }}</span>
              <span v-if="step.loopOver" class="dfg-step__cond" :title="`循环对象原文：${step.loopOver}`">循环 {{ loopText(step.loopOver) }}</span>
              <button type="button" v-for="p in farPorts[step.agentId] || []" :key="p.dir + p.peer" class="dfg-step__port" @click="focusCard(p.peer)">{{ p.dir === 'out' ? '↳' : '来自' }} {{ p.peerLabel }}<b>{{ p.count }}</b></button>
            </div>
            <div class="dfg-step__body">
              <!-- 流入 -->
              <div v-if="step.inputChips.length" class="dfg-step__rows">
                <div class="dfg-step__row">
                  <span class="dfg-step__rowlabel">流入</span>
                  <FlowChipGroups
                    :chips="step.inputChips"
                    role="in"
                    :card-key="step.agentId"
                    :chip-title="chipTitle"
                    :focus-id="focusId"
                    :related-ids="relatedIds"
                    :family-focus="familyFocus"
                    :hover-family="hoverFamily"
                    :hover-chip="hoverChip"
                    :hover-card="hoverCard" :drift-field-ids="driftFieldSet"
                    @open="openField"
                    @hover-chip="hoverChip = $event"
                    @hover-family="hoverFamily = $event"
                    @trace="traceFamily($event)"
                  />
                </div>
              </div>
              <!-- 产出 -->
              <div v-if="step.outputChips.length" class="dfg-step__rows">
                <div class="dfg-step__row">
                  <span class="dfg-step__rowlabel">产出</span>
                  <FlowChipGroups
                    :chips="step.outputChips"
                    role="out"
                    :card-key="step.agentId"
                    :chip-title="chipTitle"
                    :focus-id="focusId"
                    :related-ids="relatedIds"
                    :family-focus="familyFocus"
                    :hover-family="hoverFamily"
                    :hover-chip="hoverChip"
                    :hover-card="hoverCard" :drift-field-ids="driftFieldSet"
                    @open="openField"
                    @hover-chip="hoverChip = $event"
                    @hover-family="hoverFamily = $event"
                    @trace="traceFamily($event)"
                  />
                </div>
              </div>
            </div>
          </section>
          </template>
        </div>
        </div><!-- /.dfg-steps -->
        </div><!-- /本阶段列 -->

        <!-- ===== ② 出口移交（跨阶段输出） ===== -->
        <div v-if="flow && exitVisible.length" class="dfg-col dfg-col--down">
        <!-- 列头按语义分支（2026-12-09）：链尾阶段（画像 / 仿真）没有跨阶段 handoff，
             卡片标题已经是「写回学习者状态」，列头再写「下游交接」就是两句话互相打架。
             用户走查正是据此以为 reusableFoundations 被移交给了下游。 -->
        <div class="dfg-col__head"><span>{{ flow.exitKind === 'orchestrator' ? '编排层汇总' : flow.exitTo ? '下游交接' : '状态写回' }}</span></div>
        <section v-if="flow && exitVisible.length" data-card-key="__exit__" data-gate-anchor="__exit__" class="dfg-gate dfg-gate--exit" :class="{ 'is-flash': flashKey === '__exit__', 'is-sink': flow.exitKind === 'orchestrator' }" :style="{ '--hz': toneOf(flow.exitTo?.stageId || flow.stageId).hue }" @mouseenter="hoverCard = '__exit__'" @mouseleave="hoverCard = ''">
          <header class="dfg-gate__head">
            <span class="dfg-gate__icon">⇢</span>
            <div class="dfg-gate__title">
              <button
                v-if="flow.exitTo"
                type="button"
                class="dfg-gate__src"
                :title="`前往 ${flow.exitTo?.stageName}（${flow.exitTo?.stageId}-agent），看这些字段在那边是怎么被消费的`"
                @click="switchStage(flow.exitTo.stageId)"
              >出口 · {{ stageZh(flow.exitTo.stageId) }}</button>
              <strong v-else-if="flow.exitKind === 'orchestrator'" :title="`本阶段没有 ${flow.agentId} 的路由行：所有产出以 handoff 回传编排层（不是写回状态库，也不交给下一阶段）`">回传编排层</strong>
              <strong v-else title="本阶段是链尾：字段最终写回学习者状态库，不再移交给下一阶段">出口 · 写回学习者状态</strong>
            </div>
            <span class="dfg-gate__count">{{ exitVisible.length }} 字段</span>
            <button type="button" v-for="p in farPorts['__exit__'] || []" :key="p.dir + p.peer" class="dfg-step__port" @click="focusCard(p.peer)">来自 {{ p.peerLabel }}<b>{{ p.count }}</b></button>
          </header>
          <!-- 编排层汇总（2026-12-10）：这些字段不是「移交给下游」，也不是「写回状态库」，
               而是每张产出卡 handoff 回本阶段 agent 的原样回传。32 个字段全列出来会把出口卡
               拉到 20 行（实测整图高度翻倍、适配缩放 96%→56%）；字段在各自产出卡上已经列过，
               这里只报总数。 -->
          <p v-if="flow.exitKind === 'orchestrator'" class="dfg-gate__sink" :title="`${exitVisible.length} 个字段回传本阶段编排层，逐字段见各自产出卡`">
            {{ exitVisible.length }} 个字段回传编排层，逐字段见产出卡
          </p>
          <FlowChipGroups
            v-else
            :chips="exitVisible"
            role="exit"
            card-key="__exit__"
            :chip-title="chipTitle"
            :focus-id="focusId"
            :related-ids="relatedIds"
            :family-focus="familyFocus"
            :hover-family="hoverFamily"
            :hover-chip="hoverChip"
            :hover-card="hoverCard" :drift-field-ids="driftFieldSet"
            @open="openField"
            @hover-chip="hoverChip = $event"
            @hover-family="hoverFamily = $event"
            @trace="traceFamily($event)"
          />
        </section>
        </div><!-- /下游列 -->
        </div><!-- /三段并列 -->

        <!-- 空态：原型 .empty 词表（图标 + 结论 + 说明 + 行动入口），不再裸一句话 -->
        <MkEmptyState
          v-if="flow && !flow.steps.length && !entryVisible.length && !exitVisible.length"
          title="该阶段暂无字段路由数据"
          description="编排文件未声明字段路由。"
          action-text="刷新"
          compact
          @action="load"
        />
      </div>

      </div>

      </div><!-- /.dfg-body -->

      <!-- 字段定位条（2026-12-10 各司其职）：点芯片不再开字段抽屉——画布只负责「这是哪条路线」，
           高亮连线 + 打开跨阶段血缘条；字段的定义/清单回字段表，Skill 契约回 Skill 详情。
           放在缩放层之外：定位条是**动作入口**，不能跟着画布缩到 55%。 -->
      <div v-if="peek" class="dfg-peek" role="status">
        <span class="dfg-peek__dot" :style="{ background: peek.hue }"></span>
        <strong class="dfg-peek__name">{{ peekName }}</strong>
        <span class="dfg-peek__id mono">{{ peek.fieldId }}</span>
        <span class="dfg-peek__fam" :style="{ '--hz': peek.hue }">{{ familyZh(peek.family) }}</span>
        <span class="dfg-peek__spacer"></span>
        <button
          type="button"
          class="mk-btn mk-btn--sm"
          :title="peekInStage
            ? '切到字段表并定位到这一行（字段定义 / 约束 / 写入方都在那边）'
            : `这个字段由「${stageZh(peekOwnerStage)}」产出，本阶段表里没有它——切到产出方阶段的字段表定位`"
          @click="emitOpenInTable"
        >{{ peekInStage ? '在字段表查看' : `去「${stageZh(peekTableStage)}」字段表` }}</button>
        <button v-if="peekProducerIsSkill" type="button" class="mk-btn mk-btn--sm" title="打开产出方 Skill 的契约页（收发清单 / Prompt / 运行时）" @click="emitOpenSkill">打开产出方 Skill</button>
        <button type="button" class="dfg-peek__close" aria-label="收起定位条" @click="peek = null">✕</button>
      </div>

      <!-- 名册差集（2026-12-10 用户走查）：页签写「7 个」而画布只有 4 个，必须交代另外几个在哪。
           这些 skill 既没有 defStep、也没有字段路由行（后台/离线任务），本来就不在这张图的
           执行序里；**不画边、不并进主链**——那会凭空造出调用关系。放在缩放层之外，保持可读。 -->
      <div v-if="hiddenSkills.length" class="dfg-extra">
        <!-- 默认收成一行（2026-12-10 实测：展开态吃掉 104px，画布可视高度从 293 掉到 250，
             旁路行被挤到滚动区外）。它是对名册的交代，不该抢画布。 -->
        <button type="button" class="dfg-extra__toggle" :aria-expanded="extraOpen" @click="extraOpen = !extraOpen">
          <span class="dfg-extra__chev" aria-hidden="true">{{ extraOpen ? '▾' : '▸' }}</span>
          <span class="dfg-extra__label">不在本图执行序</span>
          <span class="dfg-extra__hint">名册里还有 {{ hiddenSkills.length }} 个：无编排步骤、不进字段路由（后台/离线任务），契约仍在 core</span>
        </button>
        <ul v-if="extraOpen" class="dfg-extra__list">
          <li v-for="s in hiddenSkills" :key="s.id" class="dfg-extra__item" :title="s.description || s.id">
            <span class="dfg-extra__head">
              <button type="button" class="dfg-extra__name dfg-extra__name--link" :title="`${s.id} · 打开 Skill 详情核对契约`" @click="openSkill(s.id)">{{ s.name || s.id.replace(/^skill:/, '') }}</button>
              <code class="dfg-extra__id">{{ s.id.replace(/^skill:/, '') }}</code>
              <span
                class="dfg-extra__tag"
                :class="{ 'is-none': !hasContract(s.id) }"
                :title="hasContract(s.id) ? 'prompts/core 里有它的契约文件；aux 型按设计不进字段路由，所以图上没有它' : 'handler-only：确定性代码实现，prompts/core 里没有它的契约文件'"
              >{{ hasContract(s.id) ? '有契约' : '无契约' }}</span>
            </span>
            <!-- 名册里的 description 就是「它什么时候被调、干什么」的唯一说明（编排文件里没有它）：
                 摆出来，这一块才读得成「离线/后台维护」而不是「几个不知名的 skill」。 -->
            <span v-if="s.description" class="dfg-extra__desc">{{ s.description }}</span>
          </li>
        </ul>
      </div>

    </div>

    <!-- 芯片去向图例（2026-11-11 困惑测试 #57）2026-11-29 降噪：整段收进 .dfg-legend 的 title。 -->

    <!-- 桥接闸口抽屉（2026-12-09）：胶囊点击后在这里看它整装并分发给下游的字段清单。
         胶囊不在画布上展开字段——一旦原地展开就会把自己撑回一张大卡，降级成中间态就白做了。 -->
    <Teleport to="body">
      <div v-if="gateDetail" class="mk-drawer">
        <div class="mk-drawer__mask" @click="gateDetail = null"></div>
        <aside class="mk-drawer__panel dfg-drawer" role="dialog" aria-label="分发详情">
          <header class="mk-drawer__head">
            <div class="mk-drawer__heading">
              <h3 class="mk-drawer__title">{{ gateDetail.name }}<span class="dfg-gate-detail__badge">分发</span></h3>
              <p class="mk-drawer__sub mono">{{ gateDetail.agentId }} · 整装后分发给下游 Skill，共 {{ gateDetail.chips.length }} 字段</p>
            </div>
            <button type="button" class="mk-drawer__close" aria-label="关闭" @click="gateDetail = null">✕</button>
          </header>
          <div class="mk-drawer__body dfg-drawer__body">
            <section class="dfg-section">
              <header class="mk-section__head"><h4>分发清单</h4></header>
              <p class="dfg-gate-detail__hint">这一层是确定性组装 / 分发，不产生新内容：下列字段来自上游交接，按目标 Skill 的需要整装后分送。</p>
              <!-- 清单模式：不接画布的聚光灯状态（打开字段抽屉后 focusId 还在，
                   会把清单里无关的字段全压到 0.3 透明度——抽屉里的清单不该被画布的聚焦态拖暗） -->
              <FlowChipGroups
                :chips="gateDetail.chips"
                role="gate"
                default-open
                flat
                :card-key="gateDetail.agentId"
                :chip-title="chipTitle"
                focus-id=""
                :related-ids="EMPTY_IDS"
                family-focus=""
                hover-family=""
                :hover-chip="hoverChip"
                :hover-card="hoverCard"
                :drift-field-ids="driftFieldSet"
                @open="openField"
                @hover-chip="hoverChip = $event"
                @hover-family="hoverFamily = $event"
                @trace="traceFamily($event)"
              />
            </section>
          </div>
        </aside>
      </div>
    </Teleport>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { adminFieldRoutingsApi, adminPromptOpsApi, adminRuntimeDefinitionsApi } from '@/api/adminApi'
import { useEscape } from './useEscape'
import { resolveVisualScale } from '@/utils/zoom'
import { ensureLiveTopologyRaw } from './live'
import {
  buildStageFlow, buildPhaseLanes, mergeLanesByGroup, missingStageSkills, familyHue, familyOf, type FlowChip, type FlowStep, type StageFlow, type DefStepLike,
  STAGE_ORDER, conditionText, loopText,
} from './dataFlow'
import {
  PORT_GAP, gutterLeft, gutterRight, isSameColumn, isSingleColumn,
  needsLaneRoute, pickRowGutter, singleColumnBusX, stackedDrop,
} from './edgeRoute'
import type { StageDetailLike } from './dataFlow'
import MkLoading from '@/components/mk/MkLoading.vue'
import MkEmptyState from '@/components/mk/MkEmptyState.vue'
import FlowChipGroups from './FlowChipGroups.vue'
import FieldLineageBar from './FieldLineageBar.vue'
import { AGENT_TONES, openSubPage } from './store'
import { familyZh, fieldTitle, laneGroupOf, laneMeta, stageZh } from './orchestratorCopy'

/* ================= props / emits（与 FieldFlowGraph 同接口，Orchestrator 无缝替换） ================= */
const props = defineProps<{ stage: string; focusFamily?: string; driftFields?: string[] }>()
/** 声明不一致字段（编排文件 ↔ DB 不一致）：画布芯片/分组挂琥珀「漂」标记 */
const driftFieldSet = computed(() => new Set(props.driftFields || []))
const emit = defineEmits<{
  changed: []
  stage: [string]
  /** stageId：该字段所在的字段表（本阶段没有就是产出方阶段）——上游桥接字段不在本阶段表内 */
  'open-in-table': [chip: FlowChip, stageId: string]
}>()

/* 文案单源（R6 复读单源化）：工具步骤卡与 Skill 步骤卡的「未解析」悬停释共用一份 */
/* 未解析 = 这一步的 agentId 在 Agent 名册里查不到 → 运行时无法路由。
   代码服务（kind=service）本来就不进名册（确定性实现，无 LLM 步骤），不算缺陷，
   故数据层对 service 步骤不置 unresolved（2026-11-10：否则「代码服务」卡上还挂
   「未解析」，读成服务坏了）。 */
const UNRESOLVED_HINT = '这一步引用的 Agent 不在 Agent 名册里，运行时无法路由（多半是改名或删除后编排没同步）'

/* ================= 状态 ================= */
const loading = ref(false)
const error = ref('')
const detailByStage = ref<Record<string, StageDetailLike | null>>({})
/** 逐阶段失败原因：五阶段并发拉取时只要有一个失败就记在这里（此前只留 firstErr，
    且只有「五个全失败」才置整体 error，单个阶段失败会画成空白画布）。 */
const stageErrors = ref<Record<string, string>>({})
const orchDefs = ref<Record<string, DefStepLike[]>>({})
/** 编排定义的 variableGraph（`{ 节点键: [运行时对象] }`）：代码服务/aux 的产物不进字段路由，
 *  只在这里声明。与 steps 同一次响应下发，单独存一份供 buildStageFlow 使用。 */
const orchVarGraph = ref<Record<string, Record<string, string[]>>>({})
const stageNames = ref<Record<string, string>>({})
/** Agent 名册：`skill:xxx` → 中文名（旁路/跨阶段 skill 没有 resolved，只能查这里） */
const agentNameMap = ref<Record<string, string>>({})
/** 没有契约文件的 skill（skill-catalog 的 hasPrompt=false，目前只有 profile-learner-model）：
    它是 handler-only 的确定性聚合，prompts/core 里本来就没有它的 yaml。
    不标出来的话，读者拿画布名单去 core 目录逐个数，会觉得「对不上」。 */
const promptlessSkills = ref<Set<string>>(new Set())
/** 按阶段分组的 Agent 名册：用来算「名册里有、图上没有」的 skill 差集 */
const stageRoster = ref<Record<string, Array<{ id: string; name?: string; description?: string }>>>({})
/** 名册差集条默认收起（展开会吃掉画布高度） */
const extraOpen = ref(false)
const onlyVisible = ref(false) // 默认显示完整数据面；勾选=只看 render=visible（learner 可见）
const showSidecars = ref(false)
const edgeFaded = ref(true) // 默认淡化连线（悬停/聚焦点亮）；关 = 不画步间连线（端口徽标仍可用）
const query = ref('')
const EMPTY_IDS: Set<string> = new Set()
/** 桥接闸口详情（点胶囊打开）：展示它整装后分发给下游的字段清单。
    胶囊本身不展开字段——那会把它撑回一张大卡，降级就白做了。 */
const gateDetail = ref<{ agentId: string; name: string; chips: FlowChip[] } | null>(null)
/** 跨阶段血缘条：分组「踪」/ 搜索「追踪命中」后展开；stageId = 当前画布阶段（用于找字段产出方） */
const traceTarget = ref<{ stageId: string; family: string; fieldIds: string[] } | null>(null)
/** 芯片点选后的定位条（2026-12-10 各司其职）：**必须在这里声明**——
   下面的 props.stage watcher 是 immediate，setup 阶段就会读它清场；放到后面会 TDZ 抛错，
   整个 load() 都不再执行，画布只剩一条空工具栏（实测踩过一次）。 */
const peek = ref<FlowChip | null>(null)

/** 旅程聚焦：悬停 / 搜索 / 数据族高亮（同字段链 + 同族字段不压暗）
    hoverCard = 悬停某张 Agent 卡：只点亮与它直接收发的连线与字段组 */
const hoverChip = ref('')
const hoverFamily = ref('')
const hoverCard = ref('')
const familyFocus = ref('')
const focusKey = computed(() => query.value.trim() || hoverChip.value || hoverFamily.value || hoverCard.value || familyFocus.value)
/* 总览边上的数据包点击后带进来的数据族：进入本页即聚焦该族（同一族跨卡高亮，见 familyFocus） */
watch(() => props.focusFamily, (f) => { if (f) familyFocus.value = f }, { immediate: true })

/* ================= 数据加载 ================= */
async function load() {
  loading.value = true
  error.value = ''
  try {
    /* 拓扑走 live 层共享获取（ensureLiveTopologyRaw）：与 boot 的 topology 域共用同一
       请求/缓存——此前本组件每次 load（切阶段/flowKey 重挂载都会触发）都独立拉一遍
       同一接口，重口径下成倍放大编排页加载时间。
       2026-09-28 去调用统计后拓扑响应已是纯定义；这里只为触发共享缓存（Orchestrator
       的阶段/成员清单同样消费它），本组件不再读返回体。 */
    const [stagesRes, defRes, agentsRes, , catalogRes] = await Promise.all([
      adminFieldRoutingsApi.getStages().catch(() => null),
      adminRuntimeDefinitionsApi.getOrchestratorDefinitions().catch(() => null),
      adminRuntimeDefinitionsApi.getAgentDefinitions().catch(() => null),
      ensureLiveTopologyRaw().catch(() => ({} as Record<string, unknown>)),
      /* 契约有无（2026-12-10 用户「学情与记忆的 skill 和 core 里的对不上」）：
         hasPrompt 是 skill-catalog 对 prompts/core 的唯一权威投影——
         noPromptFile 在 skills.yaml 里并不一致（path-material-brief 标了 true 但 core 里有文件）。 */
      adminPromptOpsApi.getSkillCatalog().catch(() => null),
    ])
    /* Agent 名册（2026-12-10）：两个用途——
       ① 旁路/跨阶段 skill 不在 defSteps 里，卡题会退回机器 id，名册是唯一的中文来源；
       ② 名册里登记了、但既没有 defStep 也没有字段路由的 skill（学情与记忆的三个 aux
          后台任务）此前被静默丢掉，页签写「7 个」而画布只有 4 个 —— 由名册算出差集。

       成员口径必须与页签同一个来源（live 拓扑的 parentAgentId），**不能**用 /agents 的
       category：manifest 里 teaching-replan-attribution 的 category 也是 'profile'，
       按 category 分组会把它算进学情与记忆，差集就变成 4 个、与页签的 7 对不上。 */
    const agentsBody = agentsRes?.data?.data ?? agentsRes?.data ?? []
    const agentItems = (Array.isArray(agentsBody) ? agentsBody : []) as Array<{
      id?: string; displayName?: string; description?: string
    }>
    const names: Record<string, string> = {}
    const descs: Record<string, string> = {}
    for (const a of agentItems) {
      if (!a.id) continue
      if (a.displayName) names[a.id] = a.displayName
      if (a.description) descs[a.id] = a.description
    }
    const roster: Record<string, Array<{ id: string; name?: string; description?: string }>> = {}
    const topoBody = await ensureLiveTopologyRaw().catch(() => ({} as Record<string, unknown>))
    const topoNodes = (topoBody.nodes as Array<Record<string, unknown>>) || []
    for (const n of topoNodes) {
      if (n.type !== 'skill' || !n.parentAgentId) continue
      const stage = String(n.parentAgentId).replace(/-agent$/, '')
      const id = String(n.id)
      ;(roster[stage] ||= []).push({
        id,
        name: names[id] || (n.label ? String(n.label) : undefined),
        description: descs[id],
      })
    }
    agentNameMap.value = names
    stageRoster.value = roster
    const catalogAgents = (catalogRes?.data?.data?.agents || []) as Array<{
      skills?: Array<{ skillId?: string; hasPrompt?: boolean }>
    }>
    const promptless = new Set<string>()
    for (const a of catalogAgents) {
      for (const sk of a.skills || []) {
        if (sk.skillId && sk.hasPrompt === false) promptless.add(sk.skillId.replace(/^skill:/, ''))
      }
    }
    promptlessSkills.value = promptless
    const stagesBody = stagesRes?.data?.data as { stages?: Array<{ id: string; displayName: string }> } | undefined
    if (stagesBody?.stages?.length) {
      stageNames.value = Object.fromEntries(stagesBody.stages.map((s) => [s.id, (s.displayName || '').replace(/阶段$/, '')]))
    }
    const orchBody = defRes?.data?.data ?? defRes?.data ?? []
    const orchItems = Array.isArray(orchBody) ? orchBody : orchBody.items || orchBody.orchestrators || []
    const defMap: Record<string, DefStepLike[]> = {}
    const varGraphMap: Record<string, Record<string, string[]>> = {}
    for (const o of orchItems as Array<Record<string, unknown>>) {
      const steps = (o.steps || []) as DefStepLike[]
      if (o.id) {
        defMap[String(o.id)] = steps
        const vg = o.variableGraph
        varGraphMap[String(o.id)] = (vg && typeof vg === 'object' ? vg : {}) as Record<string, string[]>
      }
    }
    orchDefs.value = defMap
    orchVarGraph.value = varGraphMap

    const results = await Promise.allSettled(
      STAGE_ORDER.map(async (s) => {
        const res = await adminFieldRoutingsApi.getStageDetail(s)
        return { stage: s, detail: (res.data?.data as StageDetailLike) || null }
      })
    )
    const next: Record<string, StageDetailLike | null> = {}
    const errs: Record<string, string> = {}
    let firstErr = ''
    results.forEach((r, i) => {
      const s = STAGE_ORDER[i]
      if (r.status === 'fulfilled') {
        next[s] = r.value.detail
      } else {
        next[s] = null
        const msg = (r.reason as any)?.response?.data?.error?.message || (r.reason as any)?.message || `阶段 ${s} 加载失败`
        errs[s] = msg
        if (!firstErr) firstErr = msg
      }
    })
    detailByStage.value = next
    stageErrors.value = errs
    if (!Object.values(next).some((d) => d)) error.value = firstErr || '字段流转加载失败'
  } catch (e: any) {
    error.value = e?.response?.data?.error?.message || e?.message || '字段流转加载失败'
  } finally {
    loading.value = false
  }
}
/* 注意：这个 immediate 回调在 setup 期间就执行，只能引用它之前已声明的 ref。
   画布状态由 StageFlowBoard 的 :key="stage-…" 重挂载清空，不在这里重置。 */
watch(() => props.stage, () => { peek.value = null; traceTarget.value = null; void load() }, { immediate: true })

/* ================= 组装（flow 重算由 computed 驱动，保存后 +1 触发刷新） ================= */
const flowKey = ref(0)
defineExpose({
  reload: load,
  bump: () => { flowKey.value++; void load() },
})

const flows = computed<Record<string, StageFlow>>(() => {
  void flowKey.value
  const names = stageNames.value
  const defByAgent = orchDefs.value
  const out: Record<string, StageFlow> = {}
  for (const sid of STAGE_ORDER) {
    const d = detailByStage.value[sid]
    if (!d) continue
    out[sid] = buildStageFlow(
      sid,
      d,
      detailByStage.value,
      defByAgent[`${sid}-agent`] || [],
      names,
      orchVarGraph.value[`${sid}-agent`] || {},
      agentNameMap.value,
    )
  }
  return out
})

const active = ref(props.stage)
const flow = computed<StageFlow | undefined>(() => flows.value[active.value] || flows.value[props.stage])
watch(() => props.stage, (s) => { if (s) active.value = s }, { immediate: true })

/** 名册里有、本图执行序里没有的 skill（学情与记忆的三个后台任务等）——图下方如实列出 */
const hiddenSkills = computed(() => {
  const f = flow.value
  if (!f) return []
  return missingStageSkills(stageRoster.value[f.stageId] || [], f)
})
/** 该 skill 在 prompts/core 里有没有契约文件。目录没取到时返回 true（宁可不标，也不误标）。 */
function hasContract(agentId: string): boolean {
  if (!promptlessSkills.value.size) return true
  return !promptlessSkills.value.has(agentId.replace(/^skill:/, ''))
}

/** 入口字段有没有**画得出来**的落点：目标卡被折叠进「旁路」时也不算落线 */
const entryUnlinked = computed(() => {
  const f = flow.value
  if (!f || !entryVisible.value.length) return false
  const visibleCards = new Set(flowSteps.value.map((s) => s.agentId))
  return !f.edges.some((e) => e.kind === 'entry' && (!e.toAgent || visibleCards.has(e.toAgent)))
})

/* 轻量壳（2026-12-05 收尾第 3 轮）：goal 阶段只有 1 步、整图两三个节点，
   内容一屏放得下，缩放按钮永远显示 100%、没有任何可做的动作。
   节点少时不再渲染缩放读数，并把画布内边距收紧——一块 400px 高的空画布套着
   500px 的壳，是「半调子降噪」最直接的观感来源。 */
const compactShell = computed(() => (flow.value?.steps.length || 0) <= 3)

function switchStage(id: string) {
  if (id === active.value) return
  active.value = id
  emit('stage', id)
  query.value = ''
  focusId.value = ''
  peek.value = null
  familyFocus.value = ''
  traceTarget.value = null
}

/** Skill 步骤卡头 → 该 Skill 详情二级页：与总览节点同一落点（skill: 前缀剥掉） */
function openSkill(agentId: string) {
  const id = agentId.replace(/^skill:/, '')
  if (id) openSubPage('skill', id)
}

/** 桥接闸口胶囊 → 抽屉：亮起它收发的连线（focusId 置空避免误把某字段当焦点），列出分发清单 */
function openGate(step: { agentId: string; name: string; outputChips: FlowChip[] }) {
  gateDetail.value = { agentId: step.agentId, name: stepTitle(step), chips: step.outputChips }
}

/* ================= 角色词表（后端 promptRoleMeta，多阶段同源） ================= */
const roleMeta = computed(() => {
  for (const s of STAGE_ORDER) {
    const meta = (detailByStage.value[s] as any)?.promptRoleMeta
    if (meta?.length) return meta
  }
  return []
})
function roleLabel(role: string) {
  const m = roleMeta.value.find((r: { id: string }) => r.id === role)
  return m?.label || role
}
/* 阶段身份色走 CSS 变量（2026-11-11 深色对比度）：原实现直接取 store.AGENT_TONES 的十六进制，
   深色档下 #4f46e5 / #0d9488 压在 #1c1e23 卡面上只有 ~2.4:1，连线与阶段点发灰。
   五个阶段各映射到一个已定义的 --mk-* token（见样式表 .dfg 块），深色档由 token 自身提亮；
   `--hz` 供 color-mix 混色消费，SVG 连线改用 style 绑定（presentation attribute 不认 var()）。 */
const STAGE_HUE_VAR: Record<string, string> = {
  goal: 'var(--dfg-hue-goal)',
  path: 'var(--dfg-hue-path)',
  teaching: 'var(--dfg-hue-teaching)',
  profile: 'var(--dfg-hue-profile)',
  simulation: 'var(--dfg-hue-simulation)',
}
function toneOf(id: string) {
  const v = STAGE_HUE_VAR[id]
  if (v) return { hue: v }
  return AGENT_TONES[`${id}-agent`] || { hue: 'var(--mk-muted)' }
}

/** 数据族语义色注入：值取自 dataFlow.ts 的 familyHue（唯一源 = FAMILY_COLORS），
 *  CSS 以 var(--fam-*) 消费，消除组件内二次硬编码字面量。 */
const semanticVars: Record<string, string> = {
  '--fam-path': familyHue('path'),                    // 数据起点 / 路径
  '--fam-classroom': familyHue('classroomContext'),   // 数据终点 / 内部信令
  '--fam-understanding': familyHue('understanding'),  // 上游交接
  '--fam-core': familyHue('core'),                    // 中性兜底
  '--fam-knowledge': familyHue('knowledge'),          // 累积 / 知识
}

/* ================= 可见性与折叠 ================= */
function visibleChips(chips: FlowChip[]) {
  /* 2026-12-09（core v21 对齐）：本图是「字段在 Skill 间怎么流」，默认口径 = 数据面全量
     （visible + hidden 都画），这样 clarification / cognitive_profile 等真实产出不会被
     learner 可见性过滤掉。勾「只看学习者可见」才按 render=visible 收窄。
     隐藏与否仍写在芯片 tip 里（render=hidden 标「内部」），图例靠「内部 / 派生」徽章区分。 */
  return onlyVisible.value ? chips.filter((c) => c.render !== 'hidden') : chips
}

/* 分组折叠状态在 FlowChipGroups 内部维护（每张卡独立）；父组件只负责可见字段过滤与连线锚点 */
const entryVisible = computed(() => visibleChips(flow.value?.entry || []))
/* 出口卡必须与入口/步骤卡走同一个过滤器（2026-12-09 修）：
   此前出口卡直接吃 `flow.exit`（未按 render 收窄），于是
   · 左侧「目标理解 14」到右侧变成「目标理解 19」——多出的 5 个是 hidden 字段；
   · 左侧 26 个产出里根本没有「澄清契约」，右侧却凭空出现「澄清契约 1 移交」。
   出口卡原本是「左边这些字段交给下游」，两侧口径必须一致。 */
const exitVisible = computed(() => visibleChips(flow.value?.exit || []))
/** 汇总出口折行（2026-12-10 用户「要线」）：只有「编排层汇总」这种非阶段出口才折成整行。
    阶段间的出口（如 03 交给学习者状态）仍留在右侧列——那里确实是一条下游链路。 */
const sinkBand = computed(() => flow.value?.exitKind === 'orchestrator' && exitVisible.value.length > 0)

/* ================= 步骤卡芯片（过滤后） ================= */

const sidecarCount = computed(() => (flow.value?.steps || []).filter((s) => s.sidecar).length)
const mainStepCount = computed(() => (flow.value?.steps || []).filter((s) => !s.sidecar).length)

function shouldDefaultShowSidecars(f: StageFlow | undefined): boolean {
  if (!f) return false
  const sidecars = f.steps.filter((s) => s.sidecar).length
  if (sidecars === 0) return false
  const fieldMainSteps = f.steps.filter((s) => !s.sidecar && (s.inputs.length > 0 || s.outputs.length > 0)).length
  return fieldMainSteps <= 1
}

/** 步骤 + 可见芯片副本（模板直接使用；filter 与折叠状态驱动轨道线重算） */
const flowSteps = computed(() => {
  const f = flow.value
  if (!f) return []
  const includeSidecars = showSidecars.value || !!query.value.trim()
  return f.steps
    .filter((s) => includeSidecars || !s.sidecar)
    .map((s) => {
      const inputChips = visibleChips(s.inputs)
      const outputChips = visibleChips(s.outputs)
      return {
        ...s,
        inputChips,
        outputChips,
        chips: [...inputChips, ...outputChips],
      }
    })
})
/** 主链首位是桥接胶囊 → 非相位布局下第 1 列收窄成 156px（旧规则，相位列布局不用） */
const narrowGateLane = computed(() => flowSteps.value.some((s) => !s.sidecar && s.kind === 'bridge-entry' && s.outputChips.length > 0))

/* 业务相位分组成行（2026-12-09 用户：布局太长，用一些纵向空间）。
   折叠规则（同相位合并、无相位并入下一行、全无相位则不分行）在 dataFlow.buildPhaseLanes
   里是纯函数、有单测；分组合行（装配+开场 → 进入课堂，2026-12-10）在
   dataFlow.mergeLanesByGroup 里同样是纯函数。这里只负责接到当前可见步骤上。 */
interface PhaseLane { phase: string; steps: typeof flowSteps.value }
const phaseLanes = computed<PhaseLane[]>(() =>
  mergeLanesByGroup(
    buildPhaseLanes(flowSteps.value.filter((s) => !s.sidecar)) as PhaseLane[],
    laneGroupOf,
  ),
)
/* 展示列（2026-12-10）：相位各一列 + 旁路一列（整行折到下面）。
   用 flex 列而不是 grid 行：grid 的行高跨列共享，一张高卡会把同索引的短卡撑出大片空白
   （实测教学回合把入口胶囊下方撑出 400px 空档、装配卡被挤到视口外）。
   没有相位的阶段（01/02/学情）退回「一行主链 + 一行旁路」的旧排布。 */
interface DisplayLane {
  key: string
  phase: string
  head: boolean
  sidecar?: boolean
  steps: typeof flowSteps.value
}
const displayLanes = computed<DisplayLane[]>(() => {
  const out: DisplayLane[] = []
  if (phaseLanes.value.length) {
    for (const lane of phaseLanes.value) out.push({ key: lane.phase, phase: lane.phase, head: true, steps: lane.steps })
  } else {
    out.push({ key: '__main__', phase: '', head: false, steps: flowSteps.value.filter((s) => !s.sidecar) })
  }
  const side = flowSteps.value.filter((s) => s.sidecar)
  if (side.length) out.push({ key: '__sidecar__', phase: '', head: false, sidecar: true, steps: side })
  return out
})
/** 布局列数：有相位时 = 相位列数；无相位 = 主链步数（旧 has-pill 规则仍读这个变量） */
const laneCols = computed(() => (phaseLanes.value.length ? phaseLanes.value.length : Math.max(1, mainStepCount.value)))

const isStandaloneStage = computed(() => !entryVisible.value.length && !exitVisible.value.length)

/** 是否走相位分行布局（否则原单行扁平，01/02 与改动前一致） */
const usePhaseRows = computed(() => phaseLanes.value.length > 0)
/** 业务流程一句话（工具栏常驻，不随画布缩放变小）：进入课堂 → 回合循环 ⟲ → 收尾 */
const phaseSummary = computed(() => {
  const phases = phaseLanes.value.map((l) => l.phase).filter(Boolean)
  if (!phases.length) return ''
  return phases.map((p) => (p === 'loop' ? `${laneMeta(p).label} ⟲` : laneMeta(p).label)).join(' → ')
})
const phaseSummaryHint = computed(() => {
  const phases = Array.from(new Set(phaseLanes.value.map((l) => l.phase).filter(Boolean)))
  if (!phases.length) return ''
  return phases.map((p) => `${laneMeta(p).label}（${laneMeta(p).repeat}）：${laneMeta(p).hint}`).join('\n')
})

/* 卡题去重（2026-12-09）：编排里的 name 常已带「Skill」后缀，再跟一枚 Skill 徽章，
   页面上就读成「路径规划 Skill [Skill]」。徽章才是类型，名字里那截后缀去掉。
   （2026-11-16 的 cardLabelOf 已按同一规则处理端口徽标，这里补齐卡片本体。） */
function stepTitle(step: { name: string }) {
  return step.name.replace(/\s*Skill\s*$/, '') || step.name
}

/* 旧版入口/已下线分支仍留在编排里（自动入口已关闭）。这类卡不再是当前主链的一部分，
   只降低存在感、挂一枚「已停用」，不用告警色——它不是故障。 */
function isRetired(step: { condition?: string }) {
  return /已关闭|不调用|已停用|已废弃/.test(step.condition || '')
}

/* 旧模式节点（2026-12-10 用户走查）：`legacy assisted mode only` 这类条件说明它只接在旧版
   assisted 座舱里，blackbox 主链不调用。它不是「已停用」（代码还在跑），但视觉权重不该和
   主链节点一样——降透明度 + 一枚「仅 assisted」灰标。 */
function isLegacy(step: { condition?: string }) {
  return /legacy/i.test(step.condition || '')
}


/* ================= 行程高亮 ================= */
const focusId = ref('')
function relatedOf(c: FlowChip | null): Set<string> {
  const set = new Set<string>()
  if (!c) return set
  set.add(c.id)
  // 同字段全部副本（入口/闸口/输入/产出/出口）
  for (const s of flowSteps.value) {
    for (const x of [...s.inputChips, ...s.outputChips]) if (x.fieldId === c.fieldId) set.add(x.id)
  }
  for (const x of entryVisible.value) if (x.fieldId === c.fieldId) set.add(x.id)
  for (const x of flow.value?.exit || []) if (x.fieldId === c.fieldId) set.add(x.id)
  return set
}
const relatedIds = computed(() => {
  /* 数据族 / 卡片级聚光灯下不按单字段收窄：高亮范围由 familyFocus / hoverFamily / hoverCard 表达 */
  if (familyFocus.value || hoverFamily.value || hoverCard.value) return new Set<string>()
  /* 悬停字段芯片 = 同一件事的「临时聚焦」（2026-12-09 修）：
     此前这里只认 focusId（点开详情/搜索命中），hoverChip 完全没进来，于是悬停一枚
     真正参与流转的字段时 relatedIds 为空 → 逐边判据 `linked` 永远假 → 一条边都不亮，
     只有卡片级悬停才有效果。用 hover 优先、focus 兜底：悬停是更临时的意图。 */
  const target = hoverChip.value || focusId.value
  if (!target) return new Set<string>()
  const c = flowSteps.value.flatMap((s) => [...s.inputChips, ...s.outputChips]).find((x) => x.id === target)
    || entryVisible.value.find((x) => x.id === target)
    || flow.value?.exit.find((x) => x.id === target)
    || null
  return relatedOf(c)
})
function chipMatchesQuery(c: FlowChip, q: string): boolean {
  return c.fieldId.toLowerCase().includes(q) ||
    c.family.toLowerCase().includes(q) ||
    /* 数据族**中文名**也参与匹配（2026-12-09 用户走查）：图例与分组行显示的是
       「标准化输入」，而 family 存的是 `normalizedInput`——按占位符提示「搜索数据族」
       照抄界面上的中文，会得到「无匹配字段」，读起来是搜索坏了而不是词不对。 */
    familyZh(c.family).toLowerCase().includes(q) ||
    c.agentId.toLowerCase().includes(q) ||
    c.description.toLowerCase().includes(q) ||
    (c.persistKey || '').toLowerCase().includes(q)
}
/** 搜索命中字段数（审核 #114：工具栏可见反馈，0 命中显「无匹配字段」；未搜索时为 0 且不渲染） */
const queryHitCount = computed(() => {
  const q = query.value.trim().toLowerCase()
  if (!q) return 0
  return flowSteps.value.flatMap((s) => [...s.inputChips, ...s.outputChips]).filter((c) => chipMatchesQuery(c, q)).length
})
function onQueryInput() {
  const q = query.value.trim().toLowerCase()
  if (!q) { focusId.value = ''; return }
  const all = flowSteps.value.flatMap((s) => [...s.inputChips, ...s.outputChips])
  const hit = all.find((c) => chipMatchesQuery(c, q))
  /* 命中字段所在分组由 FlowChipGroups 监听 focusId 自动展开，父组件不再维护展开集合 */
  focusId.value = hit ? hit.id : ''
}
function clearQuery() {
  query.value = ''
  focusId.value = ''
}
function toggleFamily(name: string) {
  familyFocus.value = familyFocus.value === name ? '' : name
  focusId.value = ''
}

/* ================= 跨阶段追踪（字段血缘） ================= */
/** 当前阶段可见的全部芯片（入口 / 步骤输入产出 / 出口）：按族或搜索命中收集字段 */
function currentChips(): FlowChip[] {
  return [
    ...entryVisible.value,
    ...flowSteps.value.flatMap((s) => [...s.inputChips, ...s.outputChips]),
    ...(flow.value?.exit || []),
  ]
}
/** 分组行「踪」：该数据族在当前阶段可见字段的跨阶段链路 */
function traceFamily(family: string) {
  const fieldIds = [...new Set(currentChips().filter((c) => c.family === family).map((c) => c.fieldId))]
  if (!fieldIds.length) return
  traceTarget.value = { stageId: active.value, family, fieldIds }
}
/** 搜索命中后追踪：查询可能命中字段/族/Skill/描述，取命中的字段集合（最多 12 个） */
function traceFromQuery() {
  const q = query.value.trim().toLowerCase()
  if (!q) return
  const hits = currentChips().filter((c) => chipMatchesQuery(c, q))
  if (!hits.length) return
  const fieldIds = [...new Set(hits.map((c) => c.fieldId))].slice(0, 12)
  const families = [...new Set(hits.map((c) => c.family))]
  traceTarget.value = {
    stageId: active.value,
    family: families.length === 1 ? families[0] : `${families.length} 个数据族`,
    fieldIds,
  }
}

/* ================= 轨道线（SVG：实测 DOM 位置，Bus 总线端口路由） ================= */
const viewRef = ref<HTMLElement | null>(null)   // 滚动视口（缩放/平移的宿主）
const pipeRef = ref<HTMLElement | null>(null)   // 内容层（网格排版 + zoom）
const pipeW = ref(0)
const pipeH = ref(0)
const edgeGeoms = ref<EdgeGeom[]>([])

/* ===== 画布缩放（2026-10-13 用户：字段旅程也要支持缩放）=====
   zoom 套在**内容层**（.dfg-pipe）而不是滚动视口上：zoom 参与布局，套在视口上会让视口可视宽
   跟着内容一起放大（实测 150% 时视口 1590 = 内容 1590），右侧溢出卡片且没有可平移余量。
   语义同总览画布（见 Orchestrator.vue）：**指定 px = 层自有宽，肉眼宽 = 自有宽 × zoom**，
   所以内容层的宽度必须由 JS 给「基准宽」的 px（width:auto / 100% 会被父级可视宽钉住，
   放大时卡片文字涨、卡片框不涨 → 文字溢框）。
   坐标换算（measure）：实测 rect 是**视口可视 px**，而 SVG 与列坐标都在层自有 px 里，
   所以整套量测除以 zoom；滚动量也在视口 px 里，同除。 */
const DFG_ZOOM_MIN = 0.25
const DFG_ZOOM_MAX = 3
const DFG_ZOOM_WHEEL_K = 0.0015
const dfgZoom = ref(1)
/** 内容层基准宽（= 100% 时视口内容宽）；只在量得到宽度时更新 */
const dfgBaseW = ref(0)
const dfgZoomStyle = computed(() => ({
  zoom: String(dfgZoom.value),
  width: dfgBaseW.value ? `${dfgBaseW.value}px` : undefined,
}))
function sampleDfgBaseW() {
  const view = viewRef.value
  if (!view || !view.clientWidth) return
  const cs = getComputedStyle(view)
  const pad = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0)
  dfgBaseW.value = Math.max(0, Math.round(view.clientWidth - pad))
}
/** 滚轮缩放：连续无档位，以指针为锚点（锚点用「视口滚动量 + 层自有坐标」换算，
    缩放前后让指针下的那一点停在原地） */
async function onDfgWheelZoom(e: WheelEvent) {
  const view = viewRef.value
  if (!view) return
  const raw = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY
  const before = dfgZoom.value
  dfgZoom.value = Math.min(DFG_ZOOM_MAX, Math.max(DFG_ZOOM_MIN, before * Math.exp(-raw * DFG_ZOOM_WHEEL_K)))
  const next = dfgZoom.value
  if (next === before) return
  /* 用户动过缩放 = 接管：此后不再自动 fit（否则窗口一 resize 就把用户的缩放拉回去） */
  dfgZoomUserSet = true
  /* clientX / getBoundingClientRect 是**视觉** px，scrollLeft 是**逻辑** px：
     `.ac` 在 2K/4K 有 zoom 1.15/1.3，不先除页面缩放就会把锚点算大 15%–30%。 */
  const pageZoom = resolveVisualScale(view) || 1
  const r0 = view.getBoundingClientRect()
  const px = ((e.clientX - r0.left) / pageZoom + view.scrollLeft) / before
  const py = ((e.clientY - r0.top) / pageZoom + view.scrollTop) / before
  await nextTick()
  const r1 = view.getBoundingClientRect()
  view.scrollLeft = px * next - (e.clientX - r1.left) / pageZoom
  view.scrollTop = py * next - (e.clientY - r1.top) / pageZoom
}

/* ===== 默认适配宽度（2026-12-09 用户：9 步长链不该一进来就横滚）=====
   03 课堂教学 9 步 / 仿真与评测 9 步，横排后内容宽 4000px+，视口只有 1300px 左右。
   默认 100% 意味着「打开就只看到前 3 张卡，剩下 6 张要横滚」，而这张图的用途本来就是
   「一眼看完整条链路」。所以在**首帧量到内容宽**后自动降到刚好放下，之后的滚轮缩放
   仍以用户为准（一旦手动缩放就不再自动适配，窗口 resize 也不夺回控制权）。

   下限 0.2：9 步链（11 张 300px 卡 + 走廊）在 1280 视口、左导航展开时，画布可用宽约
   987px，实测内容宽 4080px → 需要 24.2% 才能整行放下。0.3 的旧下限会把 03 课堂
   （正好 24.2%）卡在 30% 并留下约 190px 横向溢出——「默认看全貌」就名存实亡。
   再低就只剩色块没有信息量，所以停在 0.2。想看字就滚轮放大或点回 100%——两者都在工具栏上。
   宁可默认给全貌再让人放大，也不要默认只给前 3 张卡逼人横滚。 */
const DFG_FIT_MIN = 0.2
/** 用户是否手动改过缩放：改过就不再自动 fit（否则每帧都被拉回去，跟「不能用」没区别） */
let dfgZoomUserSet = false
/** 本次挂载 / 本阶段是否已做过默认适配（只在首次量到内容宽时做一次） */
let dfgFitDone = false

/** 内容层在「层自有 px」里的实际宽度。
    实测（2026-12-09）：`scrollWidth` 就是层自有 px——CSS `zoom` 从 1 拉到 1.57，
    它一直报 4116 不变，而 getBoundingClientRect().width 跟着涨到 6400。
    所以**不要**再除以 zoom（除以 zoom 会让 52% 时算出 0.17，一路撞到下限 0.3）。
    相比只读 `.dfg-cols` 的宽度，这里还多含了内容层左右各 24px 的内边距——
    漏掉那 48px，fit 出来的比例偏大，右侧会留下十几像素的横向滚动。 */
function dfgContentWidth(): number {
  return pipeRef.value?.scrollWidth || 0
}

/** 按当前内容宽算「刚好放进视口」的缩放；不需要缩（内容本来就窄）时返回 1。 */
function dfgFitZoom(): number {
  const view = viewRef.value
  if (!view || !view.clientWidth) return 1
  const content = dfgContentWidth()
  if (!content) return 1
  const cs = getComputedStyle(view)
  const pad = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0)
  const avail = view.clientWidth - pad
  if (avail <= 0) return 1
  /* content 已归一化成层自有 px，avail 是视觉 px——两者在 zoom=1 时同尺度，
     所以比值就是目标 zoom。页面整体缩放由 .ac 承担，这里不用再除。
     取 floor 不取 round：四舍五入会把 0.3292 抬成 0.333，画布反而溢出几个像素。 */
  const ratio = avail / content
  /* 只缩不放（2026-12-13 审计复核）：内容层在 4K 被汇总条撑到视口宽（2755），
     zoom 放大到 149% 会把内容层一起放大到 4108，右侧卡片与汇总条被裁掉——
     「适配宽度」只做缩小，宽屏余量留给画布居中。 */
  if (ratio >= 0.995) return 1
  return Math.max(DFG_FIT_MIN, Math.floor(ratio * 1000) / 1000)
}

/** 首次量到内容宽时自动适配一次；用户手动缩放过就永久让位。 */
function maybeFitWidth() {
  if (dfgFitDone || dfgZoomUserSet) return
  if (!viewRef.value?.clientWidth) return
  const content = dfgContentWidth()
  if (!content) return
  dfgFitDone = true
  const target = dfgFitZoom()
  if (Math.abs(target - dfgZoom.value) > 0.005) dfgZoom.value = target
}

/** 工具栏「适配宽度」：显式重算一次（用户主动点了，就重新接管）。 */
function fitDfgWidth() {
  dfgZoomUserSet = false
  dfgFitDone = true
  dfgZoom.value = dfgFitZoom()
}

/** 工具栏百分比按钮：回 100% 并解除「适配」意图（下次 resize 不再自动缩小）。 */
function resetDfgZoom() {
  dfgZoomUserSet = true
  dfgFitDone = true
  dfgZoom.value = 1
}

/* 抓取式拖动平移：放大后视口两轴都有滚动范围（overflow: auto 由视口给） */
const dfgPanning = ref(false)
let dfgPanStart: { x: number; y: number; left: number; top: number; id: number; moved: boolean; zoom: number } | null = null
/* 拖动后浏览器仍会补发一次 click（落点可能在某枚字段芯片上）→ 捕获阶段吞掉，避免误开字段抽屉 */
let dfgSuppressClick = false
function onDfgPointerDown(e: PointerEvent) {
  const view = viewRef.value
  if (!view || e.button !== 0 || e.pointerType === 'touch') return
  dfgPanStart = {
    x: e.clientX, y: e.clientY,
    left: view.scrollLeft, top: view.scrollTop,
    id: e.pointerId, moved: false,
    zoom: resolveVisualScale(view) || 1
  }
}
function onDfgPointerMove(e: PointerEvent) {
  const view = viewRef.value
  if (!view || !dfgPanStart || e.pointerId !== dfgPanStart.id) return
  const dx = (e.clientX - dfgPanStart.x) / dfgPanStart.zoom
  const dy = (e.clientY - dfgPanStart.y) / dfgPanStart.zoom
  if (!dfgPanStart.moved) {
    if (Math.abs(dx) + Math.abs(dy) < 4) return
    dfgPanStart.moved = true
    dfgPanning.value = true
    window.getSelection()?.removeAllRanges()
  }
  view.scrollLeft = dfgPanStart.left - dx
  view.scrollTop = dfgPanStart.top - dy
  e.preventDefault()
}
function onDfgPointerUp(e: PointerEvent) {
  if (!dfgPanStart || e.pointerId !== dfgPanStart.id) return
  const moved = dfgPanStart.moved
  dfgPanStart = null
  dfgPanning.value = false
  if (moved) {
    dfgSuppressClick = true
    window.setTimeout(() => { dfgSuppressClick = false }, 0)
  }
}
function onDfgClickCapture(e: MouseEvent) {
  if (!dfgSuppressClick) return
  dfgSuppressClick = false
  e.stopPropagation()
  e.preventDefault()
}
  /**
   * 边几何（Bus 总线路由：不穿卡片内容）
   * - 端口锚点位于「卡片外缘」：源=所在卡右缘、目标=所在卡左缘（芯片中线高度，钳制在卡内）
   * - 路径 = 源卡右缘 → 右侧走廊（垂直）→ 目标卡左缘，正交折线 + 圆角
   * - far（跨多卡长程，spanY > FAR_SPAN）不画线，由卡头端口徽标承接（点击滚动聚焦）
   */
  type EdgeMode = 'near' | 'far'

  interface EdgeGeom {
    d: string
    hue: string
    x1: number
    y1: number
    x2: number
    y2: number
    arrow: string            // 终点箭头（指向目标芯片，向左）
    op: number
    dotOp: number
    highlight: boolean
    dimmed: boolean
    /** 组级锚点（折叠分组）：默认走浅灰静默线，展开后才回到族色叶子线 */
    quiet: boolean
    mode: EdgeMode
    fieldId: string
    from: string
    to: string
    /** 运行时对象边（step.feeds）：虚线、静默色，表达「对象直接传参」而不是字段路由 */
    object?: boolean
  }
  const FAR_SPAN = 700
  const laneOf = (i: number) => i % 6
  /** 向下箭头：直落分支专用（三角尖落在目标卡顶边） */
  const downArrow = (x: number, y: number) => `M ${x - 4.2} ${y - 7} L ${x} ${y} L ${x + 4.2} ${y - 7} Z`
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))

const nodeRects = ref(new Map<string, DOMRect>())
// 卡片 key → 管道局部矩形（端口总线锚点用）
let cardRects = new Map<string, DOMRect>()
/** 折叠分组的组头矩形：key = `group|<cardKey>|<role>|<family>`，叶子未渲染时连线回退到组行 */
let groupRects = new Map<string, DOMRect>()

/* 采集卡片 / 组行的当前几何（相对 SVG 根）。
   2026-12-09 修「换分辨率/缩放后连线整体漂到卡片外面」：此前只有 measure() 写这份缓存，
   任何**不改变布局尺寸**的视觉变化（页面 zoom、窗口跨过 .ac 的断点、字体回流后的 centering）
   都不会触发 ResizeObserver，连线就会一直用旧坐标画。
   现在 renderEdges 每次渲染前都先采一次当前帧的 rect，坐标永远来自正在显示的那一帧。 */
function collectRects(): boolean {
  const root = pipeRef.value
  if (!root) return false
  const z = dfgZoom.value || 1
  const svgEl = root.querySelector<SVGSVGElement>('.dfg-edges')
  const sr = (svgEl || root).getBoundingClientRect()
  if (!sr.width) return false
  pipeW.value = sr.width / z
  pipeH.value = sr.height / z
  const map = new Map<string, DOMRect>()
  const cardMap = new Map<string, DOMRect>()
  const rect = (r: DOMRect) =>
    new DOMRect((r.left - sr.left) / z, (r.top - sr.top) / z, r.width / z, r.height / z)
  for (const el of root.querySelectorAll<HTMLElement>('[data-card-key]')) {
    const key = el.getAttribute('data-card-key') || ''
    cardMap.set(key, rect(el.getBoundingClientRect()))
  }
  for (const el of root.querySelectorAll<HTMLElement>('[data-chip-id][data-chip-role]')) {
    const id = `${el.getAttribute('data-chip-id')}|${el.getAttribute('data-chip-role')}`
    map.set(id, rect(el.getBoundingClientRect()))
  }
  for (const el of root.querySelectorAll<HTMLElement>('[data-gate-anchor]')) {
    const id = `gate|${el.getAttribute('data-gate-anchor')}`
    map.set(id, rect(el.getBoundingClientRect()))
  }
  const groupMap = new Map<string, DOMRect>()
  for (const el of root.querySelectorAll<HTMLElement>('[data-group-key]')) {
    groupMap.set(`group|${el.getAttribute('data-group-key') || ''}`, rect(el.getBoundingClientRect()))
  }
  nodeRects.value = map
  cardRects = cardMap
  groupRects = groupMap
  return true
}

function measure(attempt = 0) {
  const root = pipeRef.value
  const view = viewRef.value
  if (!root || !view) return
  const z = dfgZoom.value || 1
  /* 先等「布局吃进当前 zoom」再量：写 zoom/宽度之后，布局要等到下一次绘制才刷新
     （离屏渲染实测 ~60ms），其间量到的是中间态，连线与卡片当场错位。
     判据直接读计算样式里的 zoom（2026-12-09 改）：横向流水线后内容宽常常大于视口宽，
     原来「层宽回到基准宽」的判据永远不成立，每次都要白等满 8 次重试。
     读不到 zoom（老浏览器返回 normal）就当作已就绪，照画不误。 */
  const appliedZoom = parseFloat((getComputedStyle(root) as unknown as { zoom?: string }).zoom || '')
  if (Number.isFinite(appliedZoom) && Math.abs(appliedZoom - z) > 0.01 && attempt < 8) {
    window.setTimeout(() => measure(attempt + 1), 20)
    return
  }
  /* pipe 现在是**内容层**（滚动视口是外层 .dfg-view）：
     ① 层的自有尺寸 = 实测尺寸 ÷ zoom（SVG 与卡片都在层自有 px 里）；
     ② 卡片/芯片 rect 相对**内容层** rect 的差值本身就含滚动量（层随滚动一起移动），
        所以**不再加回 scrollLeft/Top**——原实现参照物是滚动容器自身（容器边界不随自身滚动
        移动），才需要加回滚动量。这里再加一次就是双计（实测 135% 时坐标整体偏大 1.107 倍）。 */
  /* 量测原点就是**连线层自己**：SVG 用 viewBox + 100% 铺满内容层内边距盒，
     用户单位 = 内容层 CSS px；坐标从绘制面量起，缩放 / 内边距 / 设备像素比怎么变都对得上
     （4K + Windows 缩放下曾整体偏出卡片）。 */
  renderEdges()
}

function rectOf(role: string, id: string) {
  return nodeRects.value.get(`${id}|${role}`)
}

const edgeSet = computed(() => {
  const f = flow.value
  if (!f) return []
  const visibleFields = new Set(visibleChips(f.entry).map((c) => c.fieldId))
  for (const s of flowSteps.value) {
    for (const c of [...s.inputChips, ...s.outputChips]) visibleFields.add(c.fieldId)
  }
  for (const c of visibleChips(f.exit)) visibleFields.add(c.fieldId)
  return f.edges.filter((e) => visibleFields.has(e.fieldId))
})

/* 折叠分组后叶子芯片不在 DOM 里，连线要用「芯片 → 所属卡片」映射回退到组头锚点。
   out/in 分开记：同一芯片既可能是 A 的产出、又是 B 的输入，卡片不同。 */
const chipOutCard = computed(() => {
  const m = new Map<string, string>()
  for (const s of flowSteps.value) for (const c of s.outputChips) if (!m.has(c.id)) m.set(c.id, s.agentId)
  return m
})
const chipInCard = computed(() => {
  const m = new Map<string, string>()
  for (const s of flowSteps.value) for (const c of s.inputChips) if (!m.has(c.id)) m.set(c.id, s.agentId)
  return m
})
const chipAgent = computed(() => {
  const m = new Map<string, string>()
  for (const s of flowSteps.value) for (const c of [...s.inputChips, ...s.outputChips]) m.set(c.id, c.agentId)
  for (const c of entryVisible.value) m.set(c.id, c.agentId)
  for (const c of flow.value?.exit || []) m.set(c.id, c.agentId)
  return m
})
/** 卡片级聚光灯：判断某条边的任一端是否落在悬停卡片里 */
const chipCardHit = computed(() => {
  const m = new Map<string, Set<string>>()
  const add = (id: string, card: string) => {
    const set = m.get(id) || new Set<string>()
    set.add(card)
    m.set(id, set)
  }
  for (const s of flowSteps.value) {
    for (const c of s.outputChips) add(c.id, s.agentId)
    for (const c of s.inputChips) add(c.id, s.agentId)
  }
  for (const c of entryVisible.value) add(c.id, '__entry__')
  for (const c of flow.value?.exit || []) add(c.id, '__exit__')
  return m
})

/** 长程端口徽标：跨多卡不画线 → 卡头显示「↳ N 下游 / N 上游」，点击滚动聚焦 */
const farPorts = ref<Record<string, Array<{ dir: 'out' | 'in'; count: number; peer: string; peerLabel: string }>>>({})
const flashKey = ref('')

/* 非本阶段步骤的 agent 名（steps.callsSkills 指向的通常是别的阶段的 skill，
   如 teaching 的装配卡内部调 profile-learning-predict）：先查本图步骤，再查 Agent 名册。 */
function agentLabelOf(id: string) {
  const s = flowSteps.value.find((x) => x.agentId === id)
  if (s) return s.name.replace(/\s*Skill$/, '')
  // 名册名常带「 Skill」后缀，卡上已经有徽标，这里去掉（与 stepTitle 同口径）
  return (agentNameMap.value[id] || id.replace(/^skill:/, '')).replace(/\s*Skill$/, '')
}

function cardLabelOf(key: string) {
  const f = flow.value
  if (!f) return key
  if (key === '__entry__') return f.entryFrom?.stageName ? `入口·${f.entryFrom.stageName}` : '上游'
  if (key === '__exit__') return f.exitKind === 'orchestrator' ? '编排层' : '出口'
  const s = flowSteps.value.find((x) => x.agentId === key)
  return s ? s.name.replace(/ Skill$/, '') : key
}

function renderEdges() {
  const f = flow.value
  if (!f) return
  /* 每次渲染先采一帧当前几何（2026-12-09）：渲染与量测同源，避免窗口缩放 / 页面 zoom
     后连线继续用旧坐标。 */
  if (!collectRects()) return
  /* 折叠分组后叶子芯片可能一个都没渲染（默认态只剩组头），nodeRects 为空；
     此时组级连线仍然成立，不能按「没有芯片」提前退出。
     viewBox 同源：svg 用 preserveAspectRatio="none" 铺满内容层，只要 viewBox 与盒尺寸不同步
     （抽屉开关、字体回流、窗口缩放都可能让高度先变、量测后到），整层连线就会被等比拉伸。
     collectRects 每次把 pipeW/pipeH 一起写成当前帧的盒尺寸，所以这一次采集既是锚点来源，
     也是 viewBox 校准——不必再采第二遍。 */
  if (!nodeRects.value.size && !groupRects.size) return
  // 走廊：所有卡同宽同右缘，busX 在卡片右缘与管道右缘之间（lane 分散防叠）
  const outs: EdgeGeom[] = []
  const farAgg = new Map<string, Map<string, { dir: 'out' | 'in'; count: number }>>()

  let lane = 0
  /** 连线去重：同一对卡片之间、同一数据族只画一根。
      展开字段后一条族里可能有 10+ 个字段字段级连线，全画会叠成一条粗带；
      连线表达的是「这一族从哪流到哪」，字段清单由卡片内展开承担。 */
  const seenPairs = new Set<string>()
  /* 编排层汇总出口（exitKind === 'orchestrator'）按**产出卡**去重，不按数据族：
     那张汇总卡自己不列数据族（只有一句「N 字段回传编排层」），按族分开画不携带信息，
     实测仿真页 31 条边里 25 条都指向它、长度 1700–2400px，全挤在列缝里成排竖线。
     改成每张产出卡一根线：25 → 7。落点仍由「卡片级锚点按对端相对高度摊开」负责。 */
  const sinkBySource = f.exitKind === 'orchestrator'
  for (const e of edgeSet.value) {
    const family = familyOf(e.fieldId)
    const srcRole: 'entry' | 'out' = e.kind === 'entry' ? 'entry' : 'out'
    let dstRole: 'in' | 'gate' | 'exit' = e.kind === 'exit' ? 'exit' : 'in'
    let srcCardKey = srcRole === 'entry'
      ? '__entry__'
      : (e.from === `${f.agentId}\0__gate__`
        ? f.agentId
        : (chipOutCard.value.get(e.from) || chipAgent.value.get(e.from) || ''))
    let dstCardKey = dstRole === 'exit'
      ? '__exit__'
      : (e.kind === 'internal' && e.toAgent
        ? e.toAgent
        : (chipInCard.value.get(e.to) || chipAgent.value.get(e.to) || ''))
    /* 入口边（2026-12-10）：上游字段若直接指定了本阶段某个 skill（无桥接装配器的阶段，
       如 #180 之后的 profile），目标就是那张卡的输入组，不再走闸口——闸口在这里根本不存在。 */
    if (e.kind === 'entry') {
      if (e.toAgent) { dstRole = 'in'; dstCardKey = e.toAgent }
      else { dstRole = 'gate'; dstCardKey = f.agentId }
    }
    /* 折叠成员卡不在 DOM 里（2026-12-10）：锚点改挂到胶囊卡上。
       成员有字段路由时芯片已并进胶囊，组级锚点仍然成立。 */
    const alias = f.collapseAlias
    if (alias) {
      srcCardKey = alias[srcCardKey] || srcCardKey
      dstCardKey = alias[dstCardKey] || dstCardKey
    }
    /* 闸口 → 下游 Skill（2026-12-09）：源端是胶囊本体，不是某个字段芯片。 */
    const fromGate = e.from === `${f.agentId}\0__gate__`

    /* 叶子芯片可能因分组折叠不在 DOM 里：回退到同卡、同角色、同数据族的组头。
       两条锚点统一返回 rect + 稳定 key（组级连线按 key 去重）。 */
    const anchorOf = (role: 'entry' | 'out' | 'in' | 'gate' | 'exit', chipId: string, cardKey: string) => {
      /* 闸口锚点的 key 方向是 `gate|<agentId>`（collectRects 写的就是这个格式），
         而这里通用拼法会变成 `<chipId>|gate`。两者永远对不上 → entry 边全部被丢掉
         （03 课堂教学 / 02 路径规划的「上游输入 → 本阶段」那条线整段消失，连带悬停
         入口卡时整块画布变暗却一条线都不亮）。闸口必须走专用分支。 */
      const chip = role === 'gate'
        ? nodeRects.value.get(`gate|${cardKey}`)
        : rectOf(role, chipId)
      if (chip) return { rect: chip, key: role === 'gate' ? `gate|${cardKey}` : `chip|${role}|${chipId}`, group: false }
      const group = groupRects.get(`group|${cardKey}|${role}|${family}`)
      if (group) return { rect: group, key: `group|${cardKey}|${role}|${family}`, group: true }
      /* 编排层汇总出口（2026-12-10）不列字段组，只有卡片本体——锚点退到卡：
         data-gate-anchor 由出口卡自己挂着，坐标就是卡片外框。 */
      const cardAnchor = nodeRects.value.get(`gate|${cardKey}`)
      return cardAnchor ? { rect: cardAnchor, key: `gate|${cardKey}`, group: true } : null
    }
    const src = anchorOf(srcRole, e.from, srcCardKey)
      /* 闸口 → 下游 Skill（2026-12-09）：胶囊里的字段不出芯片，锚点只能是闸口本体。
         srcRole 在这里是 'out'，而闸口锚点存在 `gate|<agentId>` 下，通用拼法必然落空。 */
      ?? (fromGate ? anchorOf('gate', e.from, f.agentId) : null)
    let dst = anchorOf(dstRole, e.to, dstCardKey)
    // 内部边：输入叶子/组都没命中时，回退到闸口卡（桥接分发字段在闸口里）
    if (!dst && e.kind === 'internal') {
      dstRole = 'gate'
      dstCardKey = chipAgent.value.get(e.to) || dstCardKey
      dst = anchorOf('gate', e.to, dstCardKey)
    }
    if (!src || !dst) continue
    const srcCard = cardRects.get(srcCardKey)
    const dstCard = cardRects.get(dstCardKey)
    if (!srcCard || !dstCard) continue
    const quiet = src.group || dst.group
    /* 汇总出口按产出卡去重（见上面的 sinkBySource）；其余仍按「卡片对 + 数据族」 */
    const pairKey = sinkBySource && dstRole === 'exit'
      ? `${srcCardKey}|__sink__`
      : `${srcCardKey}|${dstCardKey}|${family}`
    if (seenPairs.has(pairKey)) continue
    seenPairs.add(pairKey)
    const srcChip = src.rect
    const dstChip = dst.rect
    /* 走线判据全部在 edgeRoute.ts（纯函数 + 单测）：
       这套逻辑是 2026-12-09 为了「4K 连线穿卡」在浏览器里靠逐点采样子路径迭代出来的，
       留在组件里就只能靠肉眼回归。这里只负责喂几何、拿决定。 */
    const allCards = [...cardRects.values()]
    const singleColumn = isSingleColumn(allCards)
    /* 锚点与走线按「两卡是不是同一列」分派（2026-10-13 三段并列后新增）：
       - 同列（本阶段列内部的步骤间/闸口→步骤）：源右缘 → 列右走廊竖走 → 目标右缘（原 Bus 折线）
       - 跨列（上游→本阶段 / 本阶段→下游）：源右缘 → 目标左缘的水平三次贝塞尔（与总览画布同一语汇）。
         目的卡锚点在左缘，箭头随之朝右（指向卡内）。
       列归属直接从实测 rect 推（isSameColumn 内含「分行后不能只看 left」的修正与单列例外） */
    const sameCol = isSameColumn({ srcCard, dstCard, singleColumn })
    const dstIsRight = dstCard.left > srcCard.left + 2
    const dstAnchorLeft0 = !sameCol && dstIsRight
    let y1 = clamp(srcChip.top + srcChip.height / 2, srcCard.top + 4, srcCard.bottom - 4)
    /* 锚点只认**卡片外框**（2026-12-09 用户走查硬约束）：
       - 起点 X = 源卡 right + PORT_GAP，终点 X = 目标卡 left − PORT_GAP（跨列向右）
         或目标卡 right + PORT_GAP（同列 Bus）。
       - Y = 数据族行的垂直中线（上面的 y1/y2），不再用芯片/文字元素的内部坐标。
       原因：组行是整卡宽的一行，旧代码用 group.left − 3 当终点，箭头会落进卡片内边距、
       直接戳在数据族名字上；用 group.right + 3 当起点同理会被卡边框裁掉一半。
       全部换算成「相对 SVG 根的坐标」由 measure() 统一做（rect − svgRect），本函数只吃结果。 */
    const x1 = srcCard.right + PORT_GAP
    const x2 = dstAnchorLeft0 ? dstCard.left - PORT_GAP : dstCard.right + PORT_GAP
    let y2 = clamp(dstChip.top + dstChip.height / 2, dstCard.top + 4, dstCard.bottom - 4)
    /* 卡片级锚点的落点摊开（2026-12-10 用户：线还是没接好）。
       闸口胶囊（教学入口）只有「分发 N 字段」一行、没有字段芯片，所以从它进出的边
       共用同一个锚点矩形：入口三族字段全扎在胶囊左缘中心、分发四条又从同一点射出，
       画面上是一坨箭头 + 互相交叉的扇面。芯片级锚点（每族一行）本来就有各自的 y，不动；
       卡片级锚点按「对端在卡片上的相对高度」摊开——单调映射，不会把顺序打乱成交叉。 */
    const isCardAnchor = (r: { left: number; right: number }, c: { left: number; right: number }) =>
      Math.abs(r.left - c.left) < 1.5 && Math.abs(r.right - c.right) < 1.5
    const spreadOnCard = (card: { top: number; height: number }, frac: number) =>
      card.top + 10 + Math.max(0, Math.min(1, frac)) * Math.max(0, card.height - 20)
    if (dstCard.height > 1 && isCardAnchor(dstChip, dstCard)) {
      y2 = spreadOnCard(dstCard, (y1 - srcCard.top) / srcCard.height)
    }
    if (srcCard.height > 1 && isCardAnchor(srcChip, srcCard)) {
      y1 = spreadOnCard(srcCard, (dstChip.top + dstChip.height / 2 - dstCard.top) / dstCard.height)
    }
    /* 汇入编排层的落点：不再按数据族分配槽位——汇总卡不列族，按族分槽只会让同一张产出卡
       的几条线落在互不相干的位置。上面「卡片级锚点按对端相对高度摊开」已经把它们按
       产出卡的高度顺序排好（单调 ⇒ 不交叉）。 */
    const linked = relatedIds.value.has(e.from) && relatedIds.value.has(e.to)
    const cardHit = !!hoverCard.value && (
      (chipCardHit.value.get(e.from)?.has(hoverCard.value) ?? false)
      || (chipCardHit.value.get(e.to)?.has(hoverCard.value) ?? false)
    )
    const famHover = (hoverFamily.value && family === hoverFamily.value)
      || (familyFocus.value && family === familyFocus.value)
    const highlight = linked
      || cardHit
      || (!!hoverChip.value && hoverChip.value === e.from)
      || !!famHover
    /* dimmed 先按逐边判据算，最后再统一裁决（见本循环之后的 anyHighlight）：
       悬停一张**没有接入任何连线**的卡（03 课堂教学的入口卡、仿真的纯服务卡）时，
       逐边判据会把所有边都判成「不是这条」→ 整块画布压到 0.12，一条都不亮。
       读起来像「画布坏了」。没有可高亮对象时应该保持默认亮度，而不是全暗。 */
    const dimmed = (!!focusId.value || !!familyFocus.value || !!hoverChip.value || !!hoverFamily.value || !!hoverCard.value)
      && !linked && !cardHit && !famHover && hoverChip.value !== e.from
    const spanY = Math.abs(y2 - y1)
    /* far 只对同列成立：跨列边线是横向贝塞尔（永远贴着走廊横向走，不沿卡片栈竖排），
       不该被「纵向跨度大」降级成端口徽标——那是把「交给下游」这条主线藏起来。 */
    /* 回传编排层：汇总是整行铺在最后的（见 sinkBand），回传线走「列缝直落」，
       不参与 far 降级——那段 spanY 天然就大，降成徽标等于把线全藏了。 */
    const toSink = sinkBand.value && dstRole === 'exit'
    const mode: EdgeMode = !toSink && sameCol && spanY > FAR_SPAN ? 'far' : 'near'
    /* 默认 55% 透明度（2026-12-05 第四轮）：族色藏在半透明后面——
       一屏十几条线时能看出「这一束是同一族」，又不至于抢过卡片本身。
       悬停 / 聚焦那条链路时提到 100%，其余压到 12%：交互反馈才是「给满颜色」的时刻。
       组级（折叠态）连线也用族色，只是再淡一档——但 2026-12-11 浅色走查发现：
       quiet 色本身是发丝线色 + 0.45 透明度，白底上整段消失。现在 quiet 用 muted 墨色、
       默认 0.8：它讲的是结构（哪组字段去哪），默认就该读得见，不能靠悬停才出现。 */
    const baseOp = edgeFaded.value ? (quiet ? 0.8 : 0.55) : 0
    const op = highlight ? 1 : dimmed ? 0.12 : baseOp
    const dotOp = highlight ? 1 : dimmed ? 0.15 : edgeFaded.value ? (quiet ? 0.9 : 0.7) : 0.3
    if (mode === 'far') {
      // 不画线：登记端口徽标（双向：源卡「下游」，目标卡「上游」）
      if (!farAgg.has(srcCardKey)) farAgg.set(srcCardKey, new Map())
      if (!farAgg.has(dstCardKey)) farAgg.set(dstCardKey, new Map())
      const out = farAgg.get(srcCardKey)!.get(dstCardKey)
      farAgg.get(srcCardKey)!.set(dstCardKey, { dir: 'out', count: out?.count ?? 1 })
      const inn = farAgg.get(dstCardKey)!.get(srcCardKey)
      farAgg.get(dstCardKey)!.set(srcCardKey, { dir: 'in', count: inn?.count ?? 1 })
      continue
    }
    /* ===== 走线分派（2026-12-09 相位分行后重写） =====
       分行前所有步骤在同一行，任何竖线都落在两卡之间的空档里，所以「右缘 +40 竖走」够用。
       分行后同一列的卡上下叠起来，旧规则会直接穿卡——4K 实测：闸口→教学回合的紫线
       横穿开场卡，跨行横线横穿整排（用户报「4k 连线有问题」）。根因是列宽 300 而闸口
       胶囊只有 156，`x1 + 40` 仍落在它自己那一格里。

       现在分两种走法，竖线只走**列缝**、横线只走**行缝**，结构上不可能压到卡片：
       · 同一行且中间没有别的卡 → 水平贝塞尔（最好看的一档，保留）
       · 其余 → 正交绕行：源右缘 → 列缝竖走 → 行缝横走 → 目标侧列缝竖走 → 目标边缘 */
    const bandRects = [...cardRects.entries()]
      .filter(([k]) => k !== srcCardKey && k !== dstCardKey)
      .map(([, r]) => r)
    /* 同列紧邻 → 直落（2026-12-10）：车道上两张相邻卡只隔 14px，再从右缝绕一圈
       会画出 483px 的线贴着卡片跑，读起来像没接上。中间夹着卡时 stackedDrop 返回 null。
       只在相位列布局里成立：那条车道内「上下相邻」就是执行序的下一步；
       无相位布局的「主链行 + 旁路行」上下相邻是两条泳道，竖着连会被读成流转。 */
    const drop = sameCol && usePhaseRows.value ? stackedDrop({ srcCard, dstCard, others: bandRects }) : null
    const useLaneRoute = !drop && !toSink && needsLaneRoute({
      singleColumn, srcCard, dstCard, others: bandRects, y1, y2, x1,
      dstAnchorX: dstAnchorLeft0 ? dstCard.left - PORT_GAP : dstCard.right + PORT_GAP,
    })
    /** 向下箭头（直落分支专用）：三角尖落在目标卡顶边 */
    let d: string
    let dstAnchorLeft = dstAnchorLeft0
    let arrowOverride: string | null = null
    /* 起点/终点：直落分支两端都改成卡片底边中段，不再走「源右缘 → 目标左/右缘」那套锚点 */
    let xStartOut = x1
    let yStartOut = y1
    let xEndOut = x2
    if (toSink) {
      /* 汇总条落点（2026-12-10）：源右缘 → 本列右侧列缝 → 垂直落到条子顶边。
         各列在自己的缝里下行，互不交叉，也不再横穿被卡片塞满的「评测」列。
         末列没有下一列，缝在卡片右缘外 12px，只能向**外**错开：
         (lane-2.5)*6 在 -15px 时会把竖线推进卡片里（实测穿卡 483px）。 */
      const laneIdx = laneOf(lane++)
      const natural = gutterRight(allCards, srcCard)
      /* 末列的「缝」是卡片右缘外 12px（函数退化值），只能向**外**错开；
         中间的缝可以左右散。错开后仍要压在卡片外 8px 以上——
         上一版没夹住，(lane-2.5)*6 在 -15px 时把竖线推进卡片 3px，实测穿卡 480px。 */
      const isLastCol = Math.abs(natural - (srcCard.right + 12)) < 0.5
      const gx = isLastCol
        ? natural + laneIdx * 6
        : Math.max(natural + (laneIdx - 2.5) * 6, srcCard.right + 8)
      const yEnd = dstCard.top - PORT_GAP
      d = `M ${x1} ${y1} L ${gx} ${y1} L ${gx} ${yEnd}`
      arrowOverride = downArrow(gx, yEnd)
      xEndOut = gx
      y2 = yEnd
      dstAnchorLeft = false
    } else if (drop) {
      /* 多条边同落一对相邻卡时并列下移（12px 一档）：直落段只有 10px 高，
         靠横向错开区分，不靠颜色——颜色是数据族的，不是边的序号。 */
      const x = drop.x + (laneOf(lane++) - 2.5) * 12
      d = `M ${x} ${drop.y1} L ${x} ${drop.y2}`
      arrowOverride = downArrow(x, drop.y2)
      xStartOut = x
      yStartOut = drop.y1
      xEndOut = x
      y2 = drop.y2
      dstAnchorLeft = false
    } else if (useLaneRoute) {
      const toRight = dstCard.left > srcCard.left + 2
      const toLeft = dstCard.left < srcCard.left - 2
      const sameColumn = !toRight && !toLeft
      /* 列缝选择（2026-12-09 三处实测修正）：
         · 向右：源右侧缝 → 目标左侧缝；
         · 向左：源左侧缝 → 目标右侧缝；
         · **同一列（闸口 → 本行第一张卡就是这种）**：两侧必须取同一条缝，
           否则会「先向右出、再横穿回左列」，线把整张卡劈成两半
           （实测 4K 下闸口→教学回合的 4 条线全从这个bug出来）。
         同列时统一走右侧缝：闸口只有 156 宽、卡是 300 宽，右缝对两者都在卡外。 */
      /* 列缝按 lane 错开（2026-12-10）：五条边同去出口时共用同一条缝（x=1517），
         竖段完全重合 → 画面上是一根粗线，分不清谁接到谁。64px 的缝里 ±20 仍有余量。 */
      const laneShift = (laneOf(lane++) - 2.5) * 8
      const gxRight = gutterRight(allCards, srcCard)
      const gx1 = (toLeft ? gutterLeft(allCards, srcCard) : gxRight) + laneShift
      const gx2 = (sameColumn ? gxRight : toLeft ? gutterRight(allCards, dstCard) : gutterLeft(allCards, dstCard)) + laneShift
      /* 行缝：横穿用的水平空档。候选扫描版（见 edgeRoute.pickRowGutter）——
         不再需要判断「往上还是往下」，也不会把线停在某张卡的纵向区间里。 */
      const gy = pickRowGutter({
        srcCard, dstCard, others: bandRects,
        shift: laneShift,
        y1, y2,
        x1: gx1, x2: gx2,
      })
      /* 进入点只由「目标在源的哪一侧」决定：
         · 向右 → 目标左缘（箭头朝右指进卡内）
         · 向左 / 同列 → 目标右缘（箭头朝左指进卡内）
         同列不能从左缘进：竖向走的是右缝，从右缝横到左缘会横穿目标卡本身
         （实测 4K 下闸口→教学回合那 4 条线正是这么劈开的）。 */
      const xEnd = toRight ? dstCard.left - PORT_GAP : dstCard.right + PORT_GAP
      dstAnchorLeft = toRight
      d = [
        `M ${x1} ${y1}`,
        `L ${gx1} ${y1}`,
        `L ${gx1} ${gy}`,
        `L ${gx2} ${gy}`,
        `L ${gx2} ${y2}`,
        `L ${xEnd} ${y2}`,
      ].join(' ')
    } else if (!sameCol) {
      if (spanY > 260) {
        /* 纵向跨度大的跨列边改走正交折线：贝塞尔在 dy 远大于 dx 时几乎是一根竖线，
           会从卡片上下方斜切回来，看着像连错了行（2026-11-10 用户「这根线的位置就不对」）。
           折线统一在列间走廊竖走、再水平接到目标芯片，起止行一眼可对；
           走廊按 lane 分散，几十条边不会叠成一根。 */
        const laneX = (x1 + x2) / 2 + (laneOf(lane++) - 1.5) * 7
        const sx = dstAnchorLeft ? 1 : -1
        const r = Math.min(10, Math.abs(x2 - x1) / 2, spanY / 2)
        const dir = y2 > y1 ? 1 : -1
        d = [
          `M ${x1} ${y1}`,
          `L ${laneX - sx * r} ${y1}`,
          `Q ${laneX} ${y1} ${laneX} ${y1 + dir * r}`,
          `L ${laneX} ${y2 - dir * r}`,
          `Q ${laneX} ${y2} ${laneX + sx * r} ${y2}`,
          `L ${x2} ${y2}`,
        ].join(' ')
      } else {
        // 跨列短程：水平贝塞尔（控制点落在两端中点 → 曲线整体只在中点带内起伏，不插回卡片）
        const dx = Math.max(24, Math.round(Math.abs(x2 - x1) / 2))
        d = dstAnchorLeft
          ? `M ${x1} ${y1} C ${x1 + dx} ${y1} ${x2 - dx} ${y2} ${x2} ${y2}`
          : `M ${x1} ${y1} C ${x1 - dx} ${y1} ${x2 + dx} ${y2} ${x2} ${y2}`
      }
    } else {
      /* 同列走线：卡右缘 → 走廊竖走 → 目标卡右缘。
         单列堆叠（窄档）时卡片撑满整宽，「右缘 +40」会落在下一张卡内部
         （实测 700px 下 11 条线全部横穿卡片）；那时走廊必须放到**所有卡片右缘之外**，
         且多条边要往外散（往里散会立刻压回卡片），可用余量就是 pipe 右内边距。 */
      const busX = singleColumn
        ? singleColumnBusX(cardRects.values(), laneOf(lane++))
        : x1 + 40 - laneOf(lane++) * 9
      if (Math.abs(y2 - y1) < 1) {
        d = `M ${x1} ${y1} L ${x2} ${y2}` // 同高兜底
      } else {
        const r = Math.min(8, Math.abs(y2 - y1) / 2)
        const dir = y2 > y1 ? 1 : -1
        d = [
          `M ${x1} ${y1}`,
          `L ${busX} ${y1}`,
          `Q ${busX} ${y1} ${busX} ${y1 + dir * r}`,
          `L ${busX} ${y2 - dir * r}`,
          `Q ${busX} ${y2} ${x2} ${y2}`,
        ].join(' ')
      }
    }
    outs.push({
      d,
      /* 连线颜色一律走族色（2026-12-05 第四轮改正）：上一版这里写着
         `quiet && !highlight ? 'var(--dfg-edge-quiet)' : e.hue`，而 quiet 的判据是
         「源或目标是折叠分组」——默认视图里 15 个组全是折叠态，于是**全部**连线都被
         换成浅灰，族色一条也出不来，整块画布退化成黑白线框。
         现在灰色只留给「被淡化」这一种状态（op 压到 0.12 时它自然退后），
         线本身的色相始终是族色。 */
      hue: e.hue,
      x1: xStartOut, y1: yStartOut, x2: xEndOut, y2,
      arrow: arrowOverride ?? (dstAnchorLeft
        ? `M ${xEndOut - 7} ${y2 - 4.2} L ${xEndOut} ${y2} L ${xEndOut - 7} ${y2 + 4.2} Z`
        : `M ${xEndOut + 7} ${y2 - 4.2} L ${xEndOut} ${y2} L ${xEndOut + 7} ${y2 + 4.2} Z`),
      op,
      dotOp,
      highlight,
      dimmed,
      quiet,
      mode,
      fieldId: e.fieldId, from: e.from, to: e.to,
    })
  }
  /* ----- 运行时对象边（2026-12-10 用户走查：看不出「装配课堂上下文」把东西交给了谁）-----
     这类边不是字段路由：define 里 `feeds` 声明的是「这个对象被直接传参给哪几步」
     （TeachingContextBuilder → 开场 / 教学回合）。画虚线 + 静默色，与芯片边区分：
     否则读者会以为上下文是从教学入口沿字段路由流进回合的。 */
  const objectSeen = new Set<string>()
  for (const st of flowSteps.value) {
    if (!st.feeds?.length) continue
    const srcCard = cardRects.get(st.agentId)
    if (!srcCard) continue
    for (const target of st.feeds) {
      const dstCard = cardRects.get(target)
      if (!dstCard) continue
      if (objectSeen.has(`${st.agentId}|${target}`)) continue
      objectSeen.add(`${st.agentId}|${target}`)
      const sameColumnObj = Math.abs(srcCard.left - dstCard.left) < 2
      const oy1 = clamp(srcCard.top + 26, srcCard.top + 4, srcCard.bottom - 4)
      let oy2 = clamp(dstCard.top + 26, dstCard.top + 4, dstCard.bottom - 4)
      let od: string
      let ox1: number
      let ox2: number
      let oArrow: string
      const objOthers = [...cardRects.entries()]
        .filter(([k]) => k !== st.agentId && k !== target)
        .map(([, r]) => r)
      /* 同列紧邻（装配 → 开场在同一车道上，隔 14px）：同样直落，理由同字段边 */
      const objDrop = usePhaseRows.value ? stackedDrop({ srcCard, dstCard, others: objOthers }) : null
      if (objDrop) {
        od = `M ${objDrop.x} ${objDrop.y1} L ${objDrop.x} ${objDrop.y2}`
        ox1 = objDrop.x
        ox2 = objDrop.x
        oArrow = downArrow(objDrop.x, objDrop.y2)
        oy2 = objDrop.y2
      } else if (sameColumnObj) {
        /* 同列但中间隔着别的卡：走右侧列缝，竖着下去再从目标右缘进——
           不能走左缘，那边是入口列的走廊。 */
        ox1 = srcCard.right + PORT_GAP
        ox2 = dstCard.right + PORT_GAP
        const busX = Math.max(srcCard.right, dstCard.right) + 26
        const dir = oy2 > oy1 ? 1 : -1
        const rr = Math.min(10, Math.abs(oy2 - oy1) / 2)
        od = [
          `M ${ox1} ${oy1}`,
          `L ${busX - 8} ${oy1}`,
          `Q ${busX} ${oy1} ${busX} ${oy1 + dir * rr}`,
          `L ${busX} ${oy2 - dir * rr}`,
          `Q ${busX} ${oy2} ${busX - 8} ${oy2}`,
          `L ${ox2} ${oy2}`,
        ].join(' ')
        oArrow = `M ${ox2 - 7} ${oy2 - 4} L ${ox2} ${oy2} L ${ox2 - 7} ${oy2 + 4} Z`
      } else {
        /* 跨列（装配 → 教学回合）：水平贝塞尔，从源卡右缘指向目标卡左缘。
           控制点不能越过对端（2026-12-10 实测 740→792 时 dxo=28，控制点跑到 768 > 764，
           曲线先向右鼓出去再折回来，画面上是个 S 形小勾）。 */
        ox1 = srcCard.right + PORT_GAP
        ox2 = dstCard.left - PORT_GAP
        const dxo = Math.max(10, Math.min(28, Math.abs(ox2 - ox1) / 2 - 4))
        od = ox2 >= ox1
          ? `M ${ox1} ${oy1} C ${ox1 + dxo} ${oy1} ${ox2 - dxo} ${oy2} ${ox2} ${oy2}`
          : `M ${ox1} ${oy1} C ${ox1 - dxo} ${oy1} ${ox2 + dxo} ${oy2} ${ox2} ${oy2}`
        oArrow = `M ${ox2 - 7} ${oy2 - 4} L ${ox2} ${oy2} L ${ox2 - 7} ${oy2 + 4} Z`
      }
      outs.push({
        d: od, hue: 'var(--mk-muted)', x1: ox1, y1: oy1, x2: ox2, y2: oy2,
        arrow: oArrow,
        /* 2026-12-11 浅色走查：对象/分组边原来 0.45 透明度 + muted，虚线在白底上断成
           「看不见」；这类线讲的是「这组字段去了哪」，属于结构信息，默认要读得见。 */
        op: 0.8, dotOp: 0.9, highlight: false, dimmed: false, quiet: true,
        mode: 'near', fieldId: '', from: st.agentId, to: target, object: true,
      })
    }
  }

  /* 统一裁决「压暗」：只有本帧确实点亮了至少一条边，其余的才退到 12%。
     悬停一张不接任何线的卡（比如 03 的入口卡、仿真的纯服务卡、旁路卡）时
     anyHighlight 为假 → 全部保持默认亮度，不再出现「整块画布突然变暗、却什么都没高亮」。
     搜索/数据族聚焦这类**主动**筛选不在此列：那时没有任何边命中本身就是结论，
     应当整体退后，让人看到「这个字段在图上没有连线」。 */
  const anyHighlight = outs.some((o) => o.highlight)
  const passiveHoverOnly = !!hoverCard.value || !!hoverChip.value || !!hoverFamily.value
  if (passiveHoverOnly && !anyHighlight) {
    for (const o of outs) {
      o.dimmed = false
      o.op = edgeFaded.value ? (o.quiet ? 0.8 : 0.55) : 0
      o.dotOp = edgeFaded.value ? (o.quiet ? 0.9 : 0.7) : 0.3
    }
  }
  // far 徽标聚合（同 peer 多字段计一次）
  const farOut: Record<string, Array<{ dir: 'out' | 'in'; count: number; peer: string; peerLabel: string }>> = {}
  for (const [key, peers] of farAgg) {
    farOut[key] = []
    for (const [peer, info] of peers) {
      farOut[key].push({ dir: info.dir, count: info.count, peer, peerLabel: cardLabelOf(peer) })
    }
  }
  farPorts.value = farOut
  edgeGeoms.value = outs
}

function focusCard(key: string) {
  const root = pipeRef.value
  if (!root) return
  const el = root.querySelector<HTMLElement>(`[data-card-key="${CSS.escape(key)}"]`)
  if (!el) return
  el.scrollIntoView({ behavior: 'smooth', block: 'center' })
  flashKey.value = key
  window.setTimeout(() => { if (flashKey.value === key) flashKey.value = '' }, 1500)
}

let measureRaf = 0
let measureTimer = 0
/** 一次待执行的重测（rAF 与兜底定时器竞争触发，先到者执行、另一个作废） */
let measurePending = false
function scheduleMeasure() {
  if (measurePending) return
  measurePending = true
  cancelAnimationFrame(measureRaf)
  window.clearTimeout(measureTimer)
  const run = async () => {
    if (!measurePending) return
    measurePending = false
    window.clearTimeout(measureTimer)
    await nextTick()
    /* 基准宽在每次重测入口兜一次：面板首次可见时 onMounted 早于布局（clientWidth 仍为 0），
       只有 RO 那一拍可能也量不到；放这里任何触发重测的事件都能把基准宽补上 */
    sampleDfgBaseW()
    /* 默认适配宽度：首帧量到内容宽就把长链缩到刚好放下。
       改了 zoom 就不再往下走——watch(dfgZoom) 会自己排一次重测，
       这一次量到的是「改 zoom 之前」的布局，留着只会白算一帧。 */
    const beforeFit = dfgZoom.value
    maybeFitWidth()
    if (dfgZoom.value !== beforeFit) return
    measure()
  }
  measureRaf = requestAnimationFrame(run)
  // rAF 在后台标签页 / 嵌入式浏览器视口会被饿死（连线几何停更不恢复），
  // 兜底定时器保证重测终会执行；两者竞争，先到先跑
  measureTimer = window.setTimeout(run, 120)
}

let resizeObserver: ResizeObserver | null = null
/** 挂载后的兜底重测：外框高度 / 字体 / 宿主缩放都不一定能在第一帧就位，
    漏一次就会把连线留在旧坐标上（换分辨率/缩放时实测整层漂到卡片外）。 */
const settleTimers: number[] = []
function onVisibilityChange() {
  if (document.visibilityState === 'visible') scheduleMeasure()
}

/* 布局看门狗（2026-12-09）：RO 只在「盒子尺寸」变化时触发，而连线错位最常见的成因
   恰恰是**只位移**——宿主缩放、字体回填、工具栏换行都会把卡片整体挪走而不改尺寸。
   每 500ms 读一次「卡片组相对内容层」的位移（两者随滚动同步移动，读数稳定），
   变了才重测。一次 getBoundingClientRect / 半秒，成本可以忽略，换来换分辨率后不漂。 */
let guardTimer = 0
let guardSig = ''
function guardTick() {
  const pipe = pipeRef.value
  const cols = pipe?.querySelector<HTMLElement>('.dfg-cols')
  if (!pipe || !cols) return
  const p = pipe.getBoundingClientRect()
  const c = cols.getBoundingClientRect()
  const sig = [
    Math.round(c.left - p.left), Math.round(c.top - p.top),
    Math.round(c.width), Math.round(c.height),
  ].join(',')
  if (guardSig && sig !== guardSig) scheduleMeasure()
  guardSig = sig
}
onMounted(() => {
  sampleDfgBaseW()
  scheduleMeasure()
  resizeObserver = new ResizeObserver(() => {
    sampleDfgBaseW()
    scheduleMeasure()
  })
  // 观察**视口**（缩放/宽度来源）、**内容层**（卡片增高/展开/折行后连线基准跟着变）
  // 与**外框**（工具栏换行会让画布整体下移而自身尺寸不变，只盯视口会漏掉）
  const frame = viewRef.value?.closest('.dfg-frame') as HTMLElement | null
  if (viewRef.value) resizeObserver.observe(viewRef.value)
  if (pipeRef.value) resizeObserver.observe(pipeRef.value)
  if (frame) resizeObserver.observe(frame)
  window.addEventListener('resize', scheduleMeasure)
  window.visualViewport?.addEventListener('resize', scheduleMeasure)
  // 后台标签页里的尺寸变化：RO/定时器可能被节流或丢弃，回到前台补一次
  document.addEventListener('visibilitychange', onVisibilityChange)
  window.addEventListener('focus', scheduleMeasure)
  // 字体晚到会改行高与换行，进而改卡片位置（RO 只在尺寸变化时触发，位置变化可能漏）
  if (typeof document !== 'undefined' && document.fonts?.ready) {
    void document.fonts.ready.then(() => scheduleMeasure())
  }
  // 两次延迟兜底：首帧之后宿主页面的缩放/侧栏动画/数据回填都还可能改布局
  settleTimers.push(window.setTimeout(() => scheduleMeasure(), 350))
  settleTimers.push(window.setTimeout(() => scheduleMeasure(), 1100))
  guardTimer = window.setInterval(guardTick, 500)
})
onBeforeUnmount(() => {
  cancelAnimationFrame(measureRaf)
  window.clearTimeout(measureTimer)
  for (const t of settleTimers) window.clearTimeout(t)
  window.clearInterval(guardTimer)
  resizeObserver?.disconnect()
  window.removeEventListener('resize', scheduleMeasure)
  window.visualViewport?.removeEventListener('resize', scheduleMeasure)
  document.removeEventListener('visibilitychange', onVisibilityChange)
  window.removeEventListener('focus', scheduleMeasure)
})
watch(flowSteps, scheduleMeasure, { deep: true })
watch(edgeSet, scheduleMeasure)
watch(onlyVisible, scheduleMeasure)
watch(showSidecars, scheduleMeasure)
watch(focusId, scheduleMeasure)
watch(hoverFamily, () => { if (nodeRects.value.size || groupRects.size) renderEdges() })
watch(hoverCard, () => { if (nodeRects.value.size || groupRects.size) renderEdges() })
watch(() => flow.value?.stageId, () => {
  showSidecars.value = shouldDefaultShowSidecars(flow.value)
  /* 换阶段 = 换一条链：长度完全不同（1 步 vs 9 步），默认适配要重新算。
     用户在本阶段的缩放偏好不带过去。 */
  dfgFitDone = false
  dfgZoomUserSet = false
  dfgZoom.value = 1
  scheduleMeasure()
}, { immediate: true })
/* 缩放变化：内容层宽度与整套坐标基准都变（measure 里有 ÷zoom），必须重测；
   先 sampleDfgBaseW 是兜底——视口滚动条随缩放出现/消失会改 clientWidth */
watch(dfgZoom, () => {
  sampleDfgBaseW()
  scheduleMeasure()
})
// hover / 数据族聚焦只影响边的高亮态（无需重测 DOM），轻量重算几何
watch(hoverChip, () => { if (nodeRects.value.size || groupRects.size) renderEdges() })
watch(familyFocus, () => { if (nodeRects.value.size || groupRects.size) renderEdges() })
watch(edgeFaded, () => { if (nodeRects.value.size || groupRects.size) renderEdges() })

/* ================= 抽屉 ================= */
/** 字段芯片的悬停信息：**双层结构**（2026-10-14 用户：兼顾业务与技术查验）——
    第一行中文业务名（运营一眼知道这是什么），其后逐行键值（工程照着它核对 schema）：
    字段 / 类型 · 角色 / 说明 / 移交 / 抽取路径 / 落库键。
    没拿到的项整行不出现（比如该字段不在本阶段字段定义里时 description/valueType 为空，
    就只剩「字段:」一行），不写「未标注」这类假占位、也不留孤零零的分隔符。
    角色人话来自后端词表（roleLabel），本处不写第二份。 */
function chipTitle(c: FlowChip) {
  const lines: string[] = []
  if (c.description && c.description !== c.fieldId) lines.push(c.description)
  lines.push(`字段: ${c.fieldId}`)
  const typeBits = [c.valueType, roleLabel(c.role)].filter(Boolean)
  if (c.internal) typeBits.push('内部字段')
  if (c.accumulate) typeBits.push('累积')
  if (typeBits.length) lines.push(`类型: ${typeBits.join(' · ')}`)
  if (c.notes) lines.push(`说明: ${c.notes}`)
  if (c.handoffTargets.length) lines.push(`移交: ${c.handoffTargets.join(', ')}`)
  if (c.pathInRawOutput) lines.push(`抽取路径: ${c.pathInRawOutput}`)
  if (c.persistKey && c.persistKey !== c.fieldId) lines.push(`存储字段名: ${c.persistKey}`)
  if (driftFieldSet.value.has(c.fieldId)) lines.push('声明不一致: 编排文件 / 契约声明与数据库登记不一致，见健康中心')
  return lines.join('\n')
}

/** 点芯片（2026-12-10 各司其职）：画布只回答「这是哪条路线」——
    高亮该字段的连线 + 拉起跨阶段血缘条 + 给一条定位条；
    字段的定义与清单回字段表（页级字段抽屉），Skill 契约回 Skill 详情。 */
/* 点芯片 = 点亮这条路线 + 底部一行定位条（2026-12-10 各司其职）。
   这里**不再**打开跨阶段追踪条：那是族级血缘的入口（组头「踪」），一次点击同时弹两条
   横幅会把画布压掉三分之一，而点芯片想知道的只是「这个字段走哪条线、去哪儿看详情」。 */
function openField(c: FlowChip) {
  peek.value = c
  focusId.value = c.id
}
/** 定位条标题用中文短名（描述首句），机器码留作副标题：与字段表、抽屉同一口径 */
const peekName = computed(() => (peek.value ? fieldTitle(peek.value.description, peek.value.short) || peek.value.fieldId : ''))
/** 产出方阶段：桥接芯片的 agentId 就是 `<stage>-agent`；skill / 服务则从各阶段成员的 agents 反查 */
const peekOwnerStage = computed(() => {
  const c = peek.value
  if (!c) return ''
  const m = /^(.+)-agent$/.exec(c.agentId)
  if (m && (STAGE_ORDER as readonly string[]).includes(m[1])) return m[1]
  for (const sid of STAGE_ORDER) {
    if (detailByStage.value[sid]?.agents?.some((a) => a.agentId === c.agentId)) return sid
  }
  return flow.value?.stageId || ''
})
/** 该字段在**本阶段**的字段表里有没有一行：没有就不能装作能定位（实测桥接字段点了没反应） */
const peekInStage = computed(() => {
  const c = peek.value
  if (!c) return false
  return (detailByStage.value[props.stage]?.fields || []).some((f) => f.fieldId === c.fieldId)
})
/** 点定位条要去哪张表：本阶段有就用本阶段，否则去产出方阶段 */
const peekTableStage = computed(() => (peekInStage.value ? props.stage : peekOwnerStage.value || props.stage))
/** 产出方是阶段编排 Agent（`<stage>-agent`）时没有 Skill 契约页可开，按钮不出现 */
const peekProducerIsSkill = computed(() => !!peek.value?.agentId.startsWith('skill:'))
function emitOpenInTable() {
  if (peek.value) emit('open-in-table', peek.value, peekTableStage.value)
}
function emitOpenSkill() {
  if (peek.value) openSkill(peek.value.agentId)
}
useEscape(() => !!peek.value, () => { peek.value = null })
useEscape(() => !!gateDetail.value, () => { gateDetail.value = null })
/** 步骤卡主题色：skill 用其 phase 色，跨阶段引用用目标阶段色 */
function stepHue(step: FlowStep): string {
  if (step.fromStage) return toneOf(step.fromStage).hue
  return toneOf(active.value).hue
}
</script>

<style scoped>
/* 工作区卡：fill 布局下根与 frame 占满编排页工作区高度，画布内部滚动 */
.dfg {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-height: 0;
  width: 100%;
  /* 阶段身份色（2026-12-05 第四轮重做）：
     上一轮我把它读成「去彩虹化」= 全站去色，把五阶段、数据族、触发胶囊、连线
     全部压成同一支 muted，结果整块画布退化成黑白线框草稿。
     Quiet UI 的真意是**容器安静、颜色克制**，不是没有颜色。现在按 3+1 语义色板：
       主干流程 / 主 LLM   → 蓝（--mk-role-trunk）
       共享底座 / 硬闸 / 出口 → 青绿（--mk-role-base）
       旁路仿真 / 决策门   → 紫（--mk-role-bypass）
       触发 / 循环 / 截断   → 柔琥珀（--mk-role-trigger，极少量）
     五个阶段不再各给一支彩（那才是彩虹），而是按角色归入三色：三个阶段主干蓝，
     profile 青绿（它是底座），simulation 紫（它是旁路）。 */
  --dfg-hue-goal: var(--mk-role-trunk);
  --dfg-hue-path: var(--mk-role-trunk);
  --dfg-hue-teaching: var(--mk-role-trunk);
  --dfg-hue-profile: var(--mk-role-base);
  --dfg-hue-simulation: var(--mk-role-bypass);
  /* 折叠分组的静默底线：2026-12-11 浅色走查——原来直接用 --mk-line（发丝线色）
     再叠 0.45 透明度，白底上等于消失；分组连线和普通连线一样是「结构证据」，
     不能只在悬停时才看得见。改用 muted 墨色（暗色档自动翻成亮灰）。 */
  --dfg-edge-quiet: var(--mk-muted);
}
/* 数据族的族色恢复（2026-12-05 第四轮）：上一轮用 !important 把 --hz 压成 muted，
   连小圆点都涂灰了。现在族色回归——它是「这个字段属于哪一族」的唯一视觉线索，
   十几组平铺时全靠色点分块。芯片与分组背景仍是中性，只有：
     · 组头/芯片前缀的 6px 色点
     · 连线贝塞尔曲线的 35% 同源色（见下方 edge 渲染）
   这两处承担颜色，其余保持中性。 */
.dfg :deep(.dfg-group__dot) {
  background: var(--hz, var(--mk-faint)) !important;
}
/* 悬停 / 聚焦点亮当前链路：族色提到满饱和（唯一「给满」的时刻） */
.dfg :deep(.dfg-group.is-on .dfg-group__head),
.dfg :deep(.dfg-chip.is-focused) {
  --hz: var(--mk-blue) !important;
}
.dfg-frame {
  position: relative;
  border: 1px solid var(--mk-line);
  border-radius: 12px;
  background: var(--mk-graph-canvas);
  overflow: hidden;
  box-shadow: none;
  /* 画布铺满工作区（2026-12-09 用户）：与「总览」一致——点阵底吃掉剩余高度，
     不随卡片数收高。内容超高时由 .dfg-view 内部滚动，外框始终撑住页面。 */
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
/* 画布定位层：字段详情抽屉是页级浮层（fixed），不参与这层布局，
   所以打开抽屉时卡片位置零位移、画布尺寸零变化。 */
.dfg-body {
  position: relative;
  display: flex;
  flex: 1 1 auto;
  min-height: 0;
  min-width: 0;
}

.dfg-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
  /* 右侧留 18（2026-12-09 用户走查「数据族按钮差一点被裁切」）：
     实测最右控件右缘 = 工具栏内边距边（1245 = 1245），焦点环、下拉箭头和
     `.dfg-legend` 的浮层边框全都贴着裁切边，视觉上就是「被切了一半」。
     多让 4px 让最右控件不再与边框共线。 */
  padding: 8px 18px 8px 14px;
  background: var(--mk-graph-toolbar-b); /* 渐变退役（材质一律平面），取原纵向洗底的收束色 */
  border-bottom: 1px solid var(--mk-line);
}
.dfg-toolbar__status { display: flex; align-items: center; gap: 9px; flex-wrap: wrap; }
.dfg-stage-dot { width: 9px; height: 9px; border-radius: 50%; flex-shrink: 0; box-shadow: 0 0 0 3px color-mix(in srgb, var(--mk-muted) 12%, transparent); }
.dfg-title { font-size: var(--mk-fs-body); font-weight: 800; color: var(--mk-ink); }
/* 阶段名与 agent 名之间用不换行空格（2026-11-02 评审：普通空格会被 Vue 编译器压掉，
   实测 outerHTML 是「规划<span>path-agent</span>」，页面上读作「规划path-agent」）。
   &nbsp; 既留在文本里（读屏/复制得到空格），也不会被压缩；顺带避免两段在窄档分行 */
.dfg-title__agent { font-size: var(--mk-fs-micro); font-weight: 600; color: var(--mk-faint); }
.dfg-meta { font-size: var(--mk-fs-micro); font-weight: 600; color: var(--mk-faint); font-variant-numeric: tabular-nums; }
/* 搜索命中反馈（审核 #114）：0 命中用琥珀强调，与「命中 N」的中性读数区分 */
.dfg-hitnote { color: var(--mk-muted); }
.dfg-hitnote--none { color: var(--mk-amber); }

/* 工具栏控件统一高度（2026-12-10 用户「这小细节都没对齐」）：
   实测同一行里四种高度混排——搜索框 31.1 / 按钮 32 / 数据族胶囊 28 / 开关 19.8，
   其中胶囊的中心比其余控件高 2px，上下边缘各自错开 1–4px。文字本来就对齐（都在同一条
   基线上），是**盒子**没对齐。统一到 30px，开关也占满这一档，点按区域顺带变大。 */
.dfg-toolbar__controls {
  --dfg-ctl-h: 30px;
  display: flex; align-items: center; gap: 10px; flex-wrap: wrap;
}
.dfg-toolbar__controls > .mk-btn { height: var(--dfg-ctl-h); padding: 0 11px; }
.dfg-search { position: relative; display: inline-flex; align-items: center; }
.dfg-search__input {
  width: 200px;
  height: var(--dfg-ctl-h);
  padding: 0 26px 0 10px;
  border: 1px solid var(--mk-line); border-radius: var(--wf-radius-sm);
  font: inherit; font-size: var(--mk-fs-micro);
  background: var(--mk-graph-field);
  outline: none;
  transition: border-color 0.12s ease, box-shadow 0.12s ease;
}
.dfg-search__input:focus { outline: none; border-color: var(--mk-blue); box-shadow: var(--mk-focus-ring); }
.dfg-search__clear {
  position: absolute; right: 4px; top: 50%; transform: translateY(-50%);
  width: 24px; height: 24px; display: inline-flex; align-items: center; justify-content: center; /* 16→24：WCAG 2.5.8 */
  border: 0; border-radius: 50%; background: var(--mk-graph-clear-bg); color: var(--mk-muted);
  font-size: var(--mk-fs-micro); line-height: 1; cursor: pointer; padding: 0;
}
.dfg-search__clear:hover { background: var(--mk-graph-clear-bg-hover); color: var(--mk-ink); }
/* 开关与胶囊同样占满 30px：文字仍按 12px 居中，勾选框跟着行高走 */
.dfg-switch {
  display: inline-flex; align-items: center; gap: 6px; height: var(--dfg-ctl-h);
  font-size: var(--mk-fs-micro); color: var(--mk-muted); cursor: pointer;
}
/* 两个勾选框是同一控件，必须同色同尺寸：留 auto 会一蓝一灰（系统 accent），
   而且 16px 的方框比 12px 的文字大一圈，看着比旁边的按钮「重」。 */
.dfg-switch input[type='checkbox'] {
  width: 14px; height: 14px; margin: 0;
  accent-color: var(--mk-blue);
  cursor: pointer;
}

/* 跨阶段血缘条：画布上方一条横向带，不抢画布高度（内容可换行） */
.dfg-lineage {
  display: grid;
  gap: 8px;
  padding: 9px 14px 10px;
  background: var(--mk-graph-canvas-2);
  border-bottom: 1px solid var(--mk-line);
}
.dfg-lineage__head {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.dfg-lineage__head strong { font-size: var(--mk-fs-micro); color: var(--mk-ink); }
.dfg-lineage__head .mk-btn { margin-left: auto; }

/* 流水线画布（2026-10-13 拆成两层：视口 + 内容层，见模板注释）：
   视口 = 滚动 + 满宽 + 画布底；内容层 = 网格排版 + zoom（缩放）。 */
.dfg-view {
  flex: 1 1 auto;
  min-height: 0;
  /* 满宽（2026-10-13 用户问「为什么没做全窗口，左右还有空白」）：
     原 `max-width: 1060px + margin: 0 auto` 是 2026-09-03 重构时手挑的「阅读栏」宽
     （无注释、无别处依赖），但同一张卡里的工具条 / 图性质说明 / 底部图例都是满宽，
     画布独自内缩 262×2 反而与上下元素错位；字段芯片是流式网格，宽了就是每行多放几枚、
     少滚几屏。width: 100% 保留（margin:auto 会让交叉轴失去 stretch，宽度跟内容缩）。 */
  width: 100%;
  /* 三段并列的折档判据挂在本层（容器查询，见 .dfg-cols 上方注释） */
  container-type: inline-size;
  /* 画布底：亮色无底（none）、暗色纵向渐变；此前只有暗色档、亮色缺配对 */
  background-color: var(--mk-surface-2);
  background-image: radial-gradient(color-mix(in srgb, var(--mk-line) 80%, transparent) 1px, transparent 1px);
  background-size: 20px 20px;
  /* 滚动条槽位常驻：缩放让滚动条出现/消失，否则 clientWidth 会跳，基准宽（= clientWidth）
     跟着抖，画布宽度与量测基准都要重算一遍 */
  scrollbar-gutter: stable;
  overflow: auto; /* 放大后两轴都要能滚（原先 overflow-x: hidden，因为 100% 时内容不超栏宽） */
  cursor: grab;
  /* 内容横向居中、纵向贴顶（2026-12-02 分组折叠后画布变矮）：
     原先 margin:auto 会同时吃上下余量，29 字段收成 6 行后整块卡悬在画面正中、
     上下各空一大片，读成「白板中央漂着两张卡」。横向仍居中；纵向从工具条下沿开始，
     内容超高时 auto 边距照旧塌成 0，滚动从第一格开始。 */
  display: flex;
}
.dfg-view.is-panning, .dfg-view.is-panning * { cursor: grabbing; }
/* 少节点阶段（steps ≤ 3）：内容一屏放得下，去掉抓取光标与多余上下留白，
   让它读起来是「一张说明图」而不是「一块可操作的画布」。 */
.dfg-view.is-compact { cursor: default; }
.dfg-view.is-compact .dfg-pipe { padding-top: 10px; padding-bottom: 14px; }
.dfg-pipe {
  position: relative;
  padding: 22px 24px 26px;
  /* 三段并列的排布在 .dfg-cols；本层只管内边距 + 定位（SVG/量测都以本层为基准） */
  transition: opacity 0.15s ease;
  /* flex:none 必给：视口已是 flex，默认 flex-shrink:1 会为塞进视口而压缩内容层，
     放大（zoom>1）就压不出滚动条、缩没 */
  flex: none;
  /* 内容层不能被视口「拉伸到等高」：默认 align-items:stretch 会把 .dfg-pipe 的高度
     钉在视口高，而卡片/汇总条可以比视口高——连线层 SVG 是 inset:0 的绝对定位，
     于是跟着只有视口高，超出部分整段被裁掉（2026-12-13 实测仿真页汇总条在 1110px，
     SVG 只有 768px，所有回传线在页底断掉，看起来「没连上」）。贴顶后高度由内容决定。 */
  align-self: flex-start;
  /* 横向流水线：内容宽于视口时由 .dfg-view 横向滚动；width 由缩放脚本写基准宽 */
  min-width: max-content;
  margin: 0 auto;
}
/* 横向流水线（2026-12-09）：上游卡 300 ｜ 本阶段 N 张 300 ｜ 下游卡 300。
   列间距 110–140 是贝塞尔走廊；整组在视口内居中，宽于视口时由 .dfg-view 横滚。 */
/* 三段并列（2026-12-10 由 flex 改 grid）：汇总出口要能整行折到最下面，
   `grid-column: 1 / -1` 是唯一不靠 JS 量宽就能跨满三列的写法。
   flex + flex-basis:100% 在 `width: max-content` 的容器里会反过来把画布撑宽
   （实测 1900 → 2178，适配缩放 56% → 84%）。 */
.dfg-cols {
  display: grid;
  grid-template-columns: max-content max-content max-content;
  align-items: start;
  column-gap: clamp(110px, 8vw, 140px);
  row-gap: 14px;
  width: max-content;
  margin: 0 auto;
}
/* 汇总出口：整行 + 撑满，线从各列垂直到它顶边 */
.dfg-cols.is-sink-band > .dfg-col--down { grid-column: 1 / -1; width: auto; margin-top: 4px; }
.dfg-cols.is-sink-band > .dfg-col--down > .dfg-col__head { display: none; }
.dfg-cols.is-sink-band .dfg-gate--exit {
  width: 100%;
  margin: 0;
  display: flex;
  align-items: center;
  gap: 16px;
  flex-wrap: wrap;
}
.dfg-cols.is-sink-band .dfg-gate__head { flex: 0 1 auto; }
.dfg-cols.is-sink-band .dfg-gate__sink { margin: 0; flex: 1 1 320px; min-width: 0; }
.dfg-col { display: flex; flex-direction: column; gap: 14px; min-width: 0; }
.dfg-col__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 0 4px 2px;
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  letter-spacing: 0.04em;
  color: var(--mk-faint);
}
.dfg-col__sub { font-weight: 600; font-variant-numeric: tabular-nums; }
/* 业务流程一句（2026-12-09）：工具栏里的「装配 → 开场 → 回合循环 ⟲ → 收尾」。
   放在工具栏而不是画布列头，是因为列头在 .dfg-pipe 里、跟着 zoom 一起缩到 26%；
   这句要承担整屏视图下的可读性，必须待在缩放层外面。 */
.dfg-flowline {
  min-width: 0;
  max-width: 340px;
  padding: 1px 9px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--mk-blue) 9%, transparent);
  color: color-mix(in srgb, var(--mk-blue-text) 82%, var(--mk-muted));
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.dfg-col--up > .dfg-col__head,
.dfg-col--down > .dfg-col__head {
  margin-bottom: -4px;
  padding-left: 2px;
}
.dfg-steps {
  /* 2026-12-10：由 grid 改 flex 列容器。grid 的行高跨列共享，相位转置后一张高卡会把
     同索引的短卡撑出大片空白（实测入口胶囊下方空 400px、装配卡被挤出视口）。
     无相位阶段 = 一行主链 + 一行旁路；有相位阶段 = 每相位一列（见 .has-rows）。 */
  display: flex;
  flex-direction: column;
  gap: 14px;
  align-items: flex-start;
  min-width: 0;
}
/* 一条「车道」：无相位时是横排卡片行，相位布局下是纵排列 */
.dfg-lane-col {
  display: flex;
  flex-direction: row;
  gap: 64px;
  align-items: flex-start;
  min-width: 0;
}
/* 旁路车道的分隔块必须独占一行（2026-12-10）：它是个 126px 的 flex 项，
   留在行里会把后面三张旁路卡整体右推 190px（实测 434 → 624），
   于是「主链列」和「旁路列」左缘错位、列缝中点落进卡片内部，旁路→出口的线整段穿卡。 */
.dfg-lane-col.is-sidecar-lane { flex-wrap: wrap; }
.dfg-lane-col.is-sidecar-lane > .dfg-sidecar-sep { flex: 0 0 100%; }
/* 相位分行布局下卡片仍按内容高度、顶部对齐。
   2026-12-09 试过 stretch 等高 + 剩余高度均分给字段组：同行最短的「伴学补强」
   被拉到 439px 高，两组字段之间裂出 200px 空白，反而读成「这里缺内容」。
   卡片高度本来就该由它有多少字段决定——图里高度不齐是信息，不是缺陷。 */
/* 闸口胶囊窄轨道（2026-12-09）：胶囊自然宽 156px；轨道仍按 300px 排的话，
   右侧会空出 144px 假走廊，看起来像「这里本来有张卡、内容没加载出来」。

   ⚠ CSS Grid 的列宽对**所有行**同时生效：旁路行第一张卡会落进这条 156px 列被压扁
   （实测 path-kc-mapping 被压到 92px、字段名截成「学…」）。所以模板在旁路行首插了
   一个 `.dfg-sidecar-pad` 占位，把旁路卡推到第 2 列（300px）——它仍与主链第 2/3 列
   对齐，连线的「同列」判定不受影响。 */
.dfg-steps.has-pill { grid-template-columns: 156px repeat(calc(var(--lane-cols, 1) - 1), 300px); }
/* 相位分行布局下不再给胶囊开窄轨道（2026-12-09）：一整行只有 1–4 张卡，
   156px 的窄列会把它后面的卡全部左移、相位头也跟着错位。胶囊宽度自己收窄即可，
   它所在的那一格仍是 300px，右侧留出的空白正好当走廊。 */
/* 车道内「列宽即卡宽」（2026-12-10）：grid 时代卡宽由格子钉死，改成 flex 车道后
   卡按 shrink-to-fit 自己算宽——长文案卡（旧模式徽章 / 宽 skill id / 字段族芯片）
   实测撑到 493px，越过 300 的列宽压到隔壁相位列上（仿真页 3 处重叠）。
   这里把宽度重新钉回列宽；卡内超长内容仍由既有的 overflow:hidden + 省略号处理。 */
.dfg-lane-col > .dfg-step { width: 300px; }
/* 相位头跟着列宽走，否则分隔线只有 202px 宽、右侧空一截，像是列被截断 */
.dfg-lane-col > .dfg-lane { width: 100%; }
/* 相位列布局（2026-12-10）：车道横排、列内卡片纵排；旁路车道整行折到下面 */
.dfg-steps.has-rows { flex-direction: row; flex-wrap: wrap; gap: 14px 64px; }
.dfg-steps.has-rows > .dfg-lane-col { flex-direction: column; gap: 14px; width: 300px; }
.dfg-steps.has-rows > .dfg-lane-col.is-sidecar-lane {
  flex: 1 0 100%;
  flex-direction: row;
  flex-wrap: wrap;
  gap: 14px 64px;
}
.dfg-steps.has-rows > .dfg-lane-col.is-sidecar-lane .dfg-sidecar-sep { flex: 0 0 100%; }
.dfg-sidecar-pad { grid-column: 1; }
.dfg-steps.is-standalone { max-width: none; }
/* 业务相位分行（2026-12-09 用户：布局太长，用一些纵向空间）。
   行首那条相位头是**整行宽的 grid 项**（grid-column: 1 / -1），卡片按 DOM 序接着排，
   一行排满 laneCols 格后自动换行到下一相位头之后再起一行。
   这样卡片仍是 300px 一格、列距不变，只是整条链从「一条 4100px 的横带」
   折成「4 行、最宽 4 格」——同样的视口可以放大一倍多，相位也是靠行的位置读出来的。 */
.dfg-lane {
  /* 列头（2026-12-10 转置后）：一列一个头，宽度 = 列宽（flex 车道里自然撑满） */
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  margin: 10px 0 0;
  padding: 0 2px 5px;
  font-size: var(--mk-fs-micro);
  line-height: 1.5;
  color: var(--mk-faint);
  border-bottom: 1px solid color-mix(in srgb, var(--mk-line) 90%, transparent);
}
/* 第一行不留上边距：它紧贴列头「本阶段编排」 */
.dfg-lane:first-child { margin-top: 0; }
.dfg-lane__name { flex: none; font-size: var(--mk-fs-body); font-weight: 800; color: var(--mk-ink); white-space: nowrap; }
.dfg-lane__repeat { flex: none; color: var(--mk-faint); white-space: nowrap; }
.dfg-lane__loop { flex: none; color: var(--mk-blue-text); font-size: var(--mk-fs-body); font-weight: 900; }
.dfg-lane__rule { flex: 1; min-width: 12px; height: 1px; background: color-mix(in srgb, var(--mk-line) 80%, transparent); }
.dfg-lane__count { flex: none; font-variant-numeric: tabular-nums; }
/* 相位色只落在名字上：四段同属一条主链，不该读成四块同等重要的面板 */
.dfg-lane.is-enter .dfg-lane__name { color: var(--mk-muted); }
.dfg-lane.is-build .dfg-lane__name { color: var(--mk-muted); }
.dfg-lane.is-open .dfg-lane__name { color: color-mix(in srgb, var(--mk-blue-text) 70%, var(--mk-muted)); }
.dfg-lane.is-loop .dfg-lane__name { color: var(--mk-blue-text); }
.dfg-lane.is-loop { border-bottom-style: dashed; }
.dfg-lane.is-close .dfg-lane__name { color: color-mix(in srgb, var(--mk-muted) 80%, var(--mk-ink)); }
/* 仿真链（05）的四个相位：陪跑澄清 / 陪跑规划 / 陪跑教学 / 评测与沉淀。
   语气与主链区分开（虚线相位头），提醒「这条链是旁路验证，不是生产主链」。 */
.dfg-lane.is-claim .dfg-lane__name,
.dfg-lane.is-plan .dfg-lane__name,
.dfg-lane.is-teach .dfg-lane__name,
.dfg-lane.is-grade .dfg-lane__name { color: color-mix(in srgb, var(--mk-blue-text) 65%, var(--mk-muted)); }
.dfg-lane.is-grade { border-bottom-style: dashed; }
/* 相位行布局下的行距：卡片上下各 14，行与行之间靠相位头分开，不必再加大 */
.dfg-sidecar-sep {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 8px 0 0;
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  color: var(--mk-faint);
}
.dfg-sidecar-sep::after {
  content: '';
  flex: 1;
  height: 1px;
  background: var(--mk-line);
}
/* 上下游两列给固定档宽：它们只放一张交接卡，撑满或塌缩都会让中间链失去比例。 */
.dfg-col--up, .dfg-col--down { flex: 0 0 300px; width: 300px; }
/* 本阶段列不再套第二层带边框的「俄罗斯套娃」：列头与上下游同构，卡片直接排成一条链 */
.dfg-col--main { flex: 0 0 auto; }
.dfg-col--main > .dfg-col__head { justify-content: flex-start; gap: 10px; }
/* 相位分行后（2026-12-09）：本阶段变高了（4 行），左右两张交接卡原本钉在顶部。
   - 左侧「入口」不该居中：它喂的是第 1 行的闸口胶囊，居中会在左上角拉一根空竖线。
   - 右侧「状态写回」要收 4 行的产出，钉在顶部就得从最后一行拉回最上面，读起来像倒着流；
     让它落在垂直中段，四条上行线的长度才对称。
   先让两列拉满高度（父级默认 flex-start 会让它们塌成内容高），
   再给出口卡上下 auto 边距吸收余量。 */
.dfg-cols.has-rows { align-items: stretch; }
.dfg-cols.has-rows .dfg-col--down > .dfg-gate { margin-block: auto; }
/* 收窄档折回单列栈（= 改动前的形态）：列容器退场，卡片直接按 DOM 序排进单列，
   走廊回到右侧内边距 84。连线无需分档——renderEdges 按「是不是同一列」自适配。
   用**容器查询**而不是媒体查询：本布局的可用宽度取决于面板（侧栏展开/折叠差 220px），
   视口断点会在 1280 视口下把三列压成 231px 宽还不折（实测）。容器 = .dfg-view，
   容器尺寸取的是未缩放的视口宽，所以滚轮缩放不影响这条断点。 */
@container (max-width: 720px) {
  .dfg-pipe { padding-right: 24px; min-width: 0; }
  .dfg-cols { grid-template-columns: minmax(0, 1fr); width: 100%; row-gap: 14px; }
  .dfg-col { display: contents; }
  /* 窄档：车道改纵向叠（相位列 → 上下堆），卡片撑满宽度。
     2026-12-10 由 grid 改 flex 后不再需要 1fr 覆写——车道是独立 flex 容器，不会横向溢出。 */
  .dfg-steps, .dfg-steps.has-rows { flex-direction: column; gap: 14px; }
  .dfg-lane-col, .dfg-steps.has-rows > .dfg-lane-col { flex-direction: column; width: 100%; gap: 14px; }
  .dfg-step, .dfg-gate { width: 100%; }
  .dfg-gate-anchor { width: 100%; }
  /* 单列栈：相位头仍是整行宽（grid-column: 1 / -1 照旧成立），卡片各占一行，
     相位语义反而更清楚——不需要额外处理。 */
}
.dfg-pipe.is-dimmed { opacity: 1; }
/* 缩放读数（工具栏右端）：定宽 + 等宽数字，比例变化时按钮与左邻元素不跳 */
.dfg-zoom__val { min-width: 56px; font-variant-numeric: tabular-nums; }
/* 「适配宽度」比百分比按钮低一档视觉权重：它是辅助动作，不该和搜索/开关抢注意力 */
.dfg-zoom__fit { color: var(--mk-faint); font-weight: 600; }
.dfg-zoom__fit:hover { color: var(--mk-blue-text); }
.dfg-edges {
  position: absolute; inset: 0; width: 100%; height: 100%;
  /* 锚点已退到卡片外框再外加 6px；连线层沉到卡片下面，任何坐标误差都不会盖住文字 */
  pointer-events: none; z-index: 1;
  /* 同 .orch-odg-svg：别让 main.css 的全局 max-width:100% 把连线层按容器宽度等比缩放 */
  max-width: none;
}

/* 连线默认实线（2026-12-09）：十几条并排时虚线流动会退化成噪点，
   流动只留给选中/悬停的那条。 */
.dfg-edges path:not(.dfg-edges__tip) { stroke-dasharray: none; }
.dfg-edges path.is-hot { stroke-dasharray: 5 4; animation: dfg-flow 0.9s linear infinite; }
/* 运行时对象边（step.feeds）：虚线 + 静默色，与实线字段路由一眼分开 */
.dfg-edges path.is-object { stroke-dasharray: 4 5; }
@keyframes dfg-flow { to { stroke-dashoffset: -9; } }
/* 尊重系统偏好 */
@media (prefers-reduced-motion: reduce) {
  .dfg-edges path:not(.dfg-edges__tip),
  .dfg-edges path.is-hot { animation: none; stroke-dasharray: none; }
}

/* 长程端口徽标（跨多卡不画线，点击滚动聚焦） */
.dfg-step__port {
  flex-shrink: 0; display: inline-flex; align-items: center; gap: 4px;
  font-size: var(--mk-fs-micro); font-weight: 800; color: var(--mk-blue-text);
  background: var(--mk-graph-port-bg); border: 1px solid var(--mk-graph-port-line); border-radius: 999px;
  padding: 1px 7px; cursor: pointer; max-width: 160px;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  margin: 0; font-family: inherit; line-height: inherit; appearance: none;
  transition: background 0.12s ease, box-shadow 0.12s ease;
}
.dfg-step__port:hover { background: var(--mk-graph-port-bg-hover); box-shadow: 0 0 0 2px color-mix(in srgb, var(--mk-blue) 18%, transparent); }
.dfg-step__port b { font-variant-numeric: tabular-nums; }
html[data-theme='dark'] .dfg-step__port { background: var(--mk-graph-port-bg); border-color: var(--mk-graph-port-line); color: var(--mk-graph-port-ink); }
html[data-theme='dark'] .dfg-step__port:hover { background: var(--mk-graph-port-bg-hover); }

/* 滚动聚焦闪烁（点击端口徽标后目标卡闪两下） */
.dfg-step.is-flash, .dfg-gate.is-flash { animation: dfg-flash 0.7s ease 2; }
@keyframes dfg-flash {
  0%, 100% { box-shadow: 0 0 0 0 transparent; }
  45% { box-shadow: 0 0 0 4px color-mix(in srgb, var(--mk-blue) 45%, transparent); }
}

/* 进出闸口卡（对齐总览 .orch-node--base：炭灰底 + 顶边 2px 底座色） */
.dfg-gate {
  position: relative; z-index: 2;
  border: 1px solid var(--mk-line);
  border-top: 2px solid var(--mk-role-base);
  border-radius: var(--wf-radius-lg);
  background: var(--mk-surface);
  padding: 12px 14px 14px;
  transition: border-color 0.15s ease;
}
.dfg-gate:hover {
  border-color: var(--mk-blue);
  border-top-color: var(--mk-role-base);
}
.dfg-gate--exit { background: var(--mk-surface); }
.dfg-gate__head { display: flex; align-items: center; gap: 9px; }
.dfg-gate__icon {
  width: 22px; height: 22px; display: inline-flex; align-items: center; justify-content: center;
  border-radius: var(--wf-radius-sm); color: var(--mk-graph-on-accent); font-size: var(--mk-fs-micro); font-weight: 800; flex-shrink: 0;
  /* 2026-09-27 admin 走查：白字压 --hz 实心底最低仅 3.74:1（path 青 #0d9488）<4.5:1，
     底色混入 --mk-ink 加深为同色相深档（白字对青升到约 5.6:1、最差的琥珀约 5.0:1，白字本身不动） */
  background: color-mix(in srgb, var(--hz) 70%, var(--mk-ink));
}
.dfg-gate__title { display: grid; gap: 1px; min-width: 0; flex: 1; }
.dfg-gate__title strong { font-size: var(--mk-fs-body); font-weight: 800; color: var(--mk-ink); }
/* 卡题即「切到对端阶段」入口（2026-10-13 删掉顶部概览条后，把唯一不能丢的跳转能力挪到卡题上）：
   与相邻的 <strong> 同字号同粗细，只加 hover 提示，不抢标题位；justify-self:start 让下划线只压文字、
   不铺满整行（.dfg-gate__title 是 grid，默认 stretch 会把按钮拉到整列宽）。 */
.dfg-gate__src {
  justify-self: start;
  display: inline-flex; align-items: baseline; gap: 4px; min-width: 0;
  font: inherit; font-size: var(--mk-fs-body); font-weight: 800; color: var(--mk-ink);
  background: none; border: 0; padding: 0; cursor: pointer; text-align: left;
}
.dfg-gate__src:hover { color: var(--mk-blue-text); text-decoration: underline; text-underline-offset: 2px; }
/* 2026-12-09：卡题右侧的 ↗ 撤了（用户「执行日志还带个箭头干嘛」的同一类问题）——
   switchStage 是本页内切阶段，不是新标签页/站外，外链箭头在这里是空承诺。
   去哪一端由卡题的「入口/出口 · 阶段名」本文与 title 说明。 */
.dfg-gate__count {
  flex-shrink: 0; font-size: var(--mk-fs-micro); font-weight: 800; color: var(--mk-muted);
  background: var(--mk-graph-badge-bg); padding: 2px 9px; border-radius: var(--wf-radius-xs); font-variant-numeric: tabular-nums;
}
/* 悬空入口标记（2026-12-10）：如实说「移交未落线」，不用告警色——目标可能在旁路里，也可能本阶段没声明消费方 */
/* 编排层汇总出口（2026-12-10）：它只有「回传了多少字段」这一条信息，占 300px 会把
   5 列布局整体拉宽（实测 1280 视口下 74% → 56%）。收成胶囊宽度，和 02 的「分发」同款。 */
.dfg-step.is-legacy { opacity: 0.62; }
.dfg-step.is-legacy:hover { opacity: 0.92; }
.dfg-step__badge--legacy {
  background: transparent;
  color: var(--mk-faint);
  border: 1px dashed color-mix(in srgb, var(--mk-muted) 40%, transparent);
  font-weight: 600;
}
/* 汇总卡宽度（2026-12-10 用户「这么明显的 bug」）：168px 装不下「回传编排层」+「22 字段」，
   标题被挤成一行一个字（实测 100% 下竖排 5 行、卡高一半是标题）。216px 刚好一行放下。 */
.dfg-gate--exit.is-sink { width: 216px; }
.dfg-gate--exit.is-sink .dfg-gate__title strong { white-space: nowrap; }
.dfg-gate--exit.is-sink .dfg-gate__head { flex-wrap: wrap; row-gap: 4px; }
.dfg-gate__sink {
  margin: 8px 0 0; padding: 0 2px;
  font-size: var(--mk-fs-micro); line-height: 1.5; color: var(--mk-faint);
}
.dfg-gate__dangling {
  flex: none; font-size: var(--mk-fs-micro); color: var(--mk-faint);
  border: 1px dashed color-mix(in srgb, var(--mk-muted) 34%, transparent);
  padding: 1px 7px; border-radius: 999px; white-space: nowrap;
}
.dfg-gate .dfg-groups { margin-top: 9px; }

/* 名册差集条（2026-12-10）：画布下方、缩放层之外，解释「页签 N 个 ≠ 画布 M 个」。
   一行胶囊列表，不用面板：它不是画布的一部分，只是对名册的交代。 */
.dfg-extra {
  display: flex; flex-direction: column; gap: 6px;
  margin: 0 16px 12px; padding-top: 8px;
  border-top: 1px dashed color-mix(in srgb, var(--mk-line) 70%, transparent);
  font-size: var(--mk-fs-micro); color: var(--mk-faint);
}
.dfg-extra__toggle {
  display: flex; align-items: baseline; gap: 8px; align-self: flex-start;
  background: none; border: 0; padding: 0; cursor: pointer; text-align: left;
  font: inherit; color: var(--mk-faint);
}
.dfg-extra__toggle:hover .dfg-extra__label { color: var(--mk-ink); }
.dfg-extra__chev { color: var(--mk-muted); }
.dfg-extra__label { font-weight: 800; color: var(--mk-muted); }
.dfg-extra__hint { color: var(--mk-faint); }
.dfg-extra__list {
  display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: 6px; margin: 0; padding: 0; list-style: none; width: 100%;
}
.dfg-extra__item {
  display: flex; flex-direction: column; gap: 2px; min-width: 0;
  padding: 5px 9px; border-radius: var(--wf-radius-xs);
  border: 1px dashed color-mix(in srgb, var(--mk-muted) 28%, transparent);
  background: var(--mk-surface);
}
.dfg-extra__head { display: flex; align-items: baseline; gap: 6px; min-width: 0; }
.dfg-extra__name--link {
  border: 0; background: transparent; padding: 0; font: inherit; color: inherit;
  cursor: pointer; text-align: left;
}
.dfg-extra__name--link:hover { color: var(--mk-blue-text); text-decoration: underline; text-underline-offset: 2px; }
.dfg-extra__tag {
  flex: none; margin-left: auto; padding: 0 5px; border-radius: 999px;
  font-size: 10px; line-height: 15px; white-space: nowrap;
  color: var(--mk-muted); border: 1px solid color-mix(in srgb, var(--mk-muted) 30%, transparent);
}
.dfg-extra__tag.is-none {
  color: var(--mk-amber);
  border-color: color-mix(in srgb, var(--mk-amber) 45%, transparent);
  background: color-mix(in srgb, var(--mk-amber) 10%, transparent);
}
.dfg-extra__name { color: var(--mk-muted); font-weight: 700; white-space: nowrap; }
.dfg-extra__id { font-family: var(--mk-mono); font-size: var(--mk-fs-micro); color: var(--mk-faint); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dfg-extra__desc {
  color: var(--mk-faint); font-size: var(--mk-fs-micro); line-height: 1.45;
  overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical;
}

/* 步骤卡（对齐总览 .orch-node--trunk：炭灰底 + 顶边 2px 主干色） */
.dfg-step {
  position: relative; z-index: 2;
  border: 1px solid var(--mk-line);
  border-top: 2px solid var(--mk-role-trunk);
  border-radius: var(--wf-radius-lg);
  background: var(--mk-surface);
  overflow: hidden;
  transition: border-color 0.15s ease;
}
.dfg-step:hover {
  border-color: var(--mk-blue);
  border-top-color: var(--mk-role-trunk);
}
.dfg-step.is-sidecar {
  border: 1px dashed color-mix(in srgb, var(--mk-role-bypass) 55%, var(--mk-line));
  background: var(--mk-surface);
}
.dfg-step--gate {
  border-style: dashed;
  border-top: 2px dashed var(--mk-role-base);
  background: var(--mk-surface);
}
/* 桥接闸口胶囊（2026-12-09 用户走查降级）：确定性的组装/分发层，不是 LLM 节点。
   原先它和两张核心 Skill 卡同宽同高（300px 重型卡），既抢焦点又把 5 卡并排的链路撑到横向溢出。
   现在收成 156px 的窄胶囊：视觉语言对齐总览页走廊上的移交胶囊（.orch-edge-pill）——
   同一个「链路中段的一个动作」，不该在两张图里长成两副样子。
   胶囊只报「步号 / 名称 / 分发 / N 字段」，字段清单进抽屉（openGate）。 */
.dfg-pill {
  position: relative;
  z-index: 2;
  width: 156px;             /* .dfg-steps 的列宽是 300px：胶囊自己窄一圈，两侧留出走廊呼吸 */
  justify-self: start;
}
.dfg-pill__btn {
  display: flex;
  flex-direction: column;
  gap: 3px;
  width: 100%;
  padding: 7px 10px;
  border: 1px dashed color-mix(in srgb, var(--hz) 42%, var(--mk-line));
  border-radius: var(--wf-radius-xl);
  background: var(--mk-surface);
  color: var(--mk-ink);
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: border-color 0.15s ease, background 0.15s ease;
}
.dfg-pill__btn:hover {
  border-color: var(--mk-blue);
  background: var(--mk-blue-bg);
}
.dfg-pill__btn:focus-visible { outline: none; box-shadow: var(--mk-focus-ring); }
.dfg-pill__top { display: flex; align-items: center; gap: 6px; min-width: 0; }
.dfg-pill__idx {
  flex-shrink: 0;
  width: 18px; height: 18px;
  display: inline-flex; align-items: center; justify-content: center;
  border-radius: 50%;
  background: color-mix(in srgb, var(--hz) 16%, var(--mk-graph-node-bg));
  color: color-mix(in srgb, var(--hz) 75%, var(--mk-ink));
  font-size: 10px; font-weight: 800; line-height: 1;
}
.dfg-pill__name {
  min-width: 0;
  font-size: var(--mk-fs-micro);
  font-weight: 800;
  color: var(--mk-ink);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.dfg-pill__meta { display: flex; align-items: center; gap: 6px; padding-left: 24px; }
.dfg-pill__badge {
  font-size: var(--mk-fs-micro); font-weight: 700;
  color: color-mix(in srgb, var(--hz) 75%, var(--mk-ink));
}
.dfg-pill__count {
  font-size: var(--mk-fs-micro); font-weight: 600;
  color: var(--mk-faint);
  font-variant-numeric: tabular-nums;
}
html[data-theme='dark'] .dfg-pill__btn { background: var(--mk-graph-canvas); }
html[data-theme='dark'] .dfg-pill__btn:hover { background: var(--mk-blue-bg); }

/* 闸口抽屉 */
.dfg-gate-detail__badge {
  margin-left: 8px;
  padding: 1px 7px;
  border-radius: var(--wf-radius-xs);
  background: var(--mk-blue-bg);
  color: var(--mk-blue-text);
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  vertical-align: middle;
}
.dfg-gate-detail__hint {
  margin: 0 0 10px;
  font-size: var(--mk-fs-micro);
  line-height: 1.6;
  color: var(--mk-muted);
}

.dfg-step--bare {
  border: 1px dashed var(--mk-line);
  border-top: 2px solid var(--mk-muted);
  background: var(--mk-surface);
}
/* 紧凑中间态（2026-12-10）：把连续几步代码服务折成一张卡。
   组内按执行序列行（序号 + 名字 + 一句话职责），不画芯片——它们没有字段路由。 */
.dfg-group-steps {
  margin: 0;
  padding: 2px 12px 10px;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.dfg-group-steps__item {
  display: flex;
  align-items: baseline;
  gap: 6px;
  min-width: 0;
  font-size: var(--mk-fs-micro);
  line-height: 1.5;
}
.dfg-group-steps__idx {
  flex: none;
  width: 14px;
  color: var(--mk-faint);
  font-variant-numeric: tabular-nums;
}
.dfg-group-steps__name {
  flex: none;
  color: var(--mk-ink);
  font-weight: 700;
  white-space: nowrap;
}
.dfg-group-steps__sum {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--mk-faint);
}
/* 代码服务说明行：这类步骤没有字段契约，卡头只放得下名称与触发条件，
   「拿到什么 → 做了什么」另起一行说清（归一化/装配/投影都靠这句看懂）。 */
.dfg-step__summary {
  margin: 0;
  padding: 0 12px 8px;
  font-size: var(--mk-fs-micro);
  line-height: 1.55;
  color: var(--mk-muted);
}
.dfg-step--bare.is-unresolved { border-color: color-mix(in srgb, var(--mk-amber) 45%, var(--mk-line)); }
/* aux：按设计不进字段路由的旁挂 skill（teaching-opening / teaching-exit-ticket）。
   与 orphan 的区别：orphan 是「该登记的没登记」（可能有问题），aux 是「登记口径如此」（正常）。
   所以 aux 不借琥珀（那是异常色），走中性虚边 + 一枚「旁挂」徽章；产物去向写在卡内说明行。 */
.dfg-step--bare.is-aux {
  border-color: color-mix(in srgb, var(--mk-muted) 30%, var(--mk-line));
  border-top-color: color-mix(in srgb, var(--mk-muted) 55%, var(--mk-line));
  background: var(--mk-surface);
}
.dfg-step__badge--aux {
  background: var(--mk-graph-badge-bg);
  color: var(--mk-muted);
  border: 1px dashed color-mix(in srgb, var(--mk-muted) 38%, transparent);
}
.dfg-step__auxnote {
  color: var(--mk-faint);
  font-size: var(--mk-fs-micro);
  line-height: 1.5;
  padding-top: 2px;
  /* 一句话说完，不靠 -webkit-line-clamp 硬裁：
     实测该属性在本卡（display:flow-root 的 <p>）里不生效，文字会被切在行中间
     → 看起来像渲染 bug。文案本身已收到 20 字级（见 orchestratorCopy.AUX_PRODUCT_NOTE），
     这里只兜底「极窄档不撑破卡」：允许换行，不溢出即可。 */
  overflow-wrap: anywhere;
}
.dfg-step__auxnote::before {
  content: '↳ ';
  color: color-mix(in srgb, var(--mk-muted) 70%, transparent);}
/* 输入来源行（2026-12-10）：与产物行同字号，但箭头朝内、颜色更浅——
   它解释「为什么没有入边」，不是第二条产物。 */
.dfg-step__auxconsume {
  padding-top: 0;
}
.dfg-step__auxconsume::before {
  content: '↲ ';
}
/* 运行时对象行（2026-12-09）：代码服务的真实产物（pendingCheckpoint / exitTicket / scenario…）。
   虚线框 + 等宽字，与实线字段芯片很清楚地区分开——它不是路由字段，别让人去别处找它的去向。 */
.dfg-step__llmname {
  padding: 1px 6px;
  border-radius: 999px;
  border: 1px solid color-mix(in srgb, var(--mk-blue-text) 32%, transparent);
  background: color-mix(in srgb, var(--mk-blue) 8%, transparent);
  color: color-mix(in srgb, var(--mk-blue-text) 80%, var(--mk-muted));
}
.dfg-step__feed {
  padding: 1px 6px;
  border-radius: 999px;
  border: 1px dashed color-mix(in srgb, var(--mk-muted) 34%, transparent);
  color: var(--mk-muted);
}
.dfg-step__vars {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 6px;
  padding: 0 12px 9px;
  font-size: var(--mk-fs-micro);
}
.dfg-step__varslabel {
  flex-shrink: 0;
  color: var(--mk-faint);
  font-weight: 700;
}
.dfg-step__var {
  min-width: 0;
  padding: 0 5px;
  border: 1px dashed color-mix(in srgb, var(--mk-muted) 34%, transparent);
  border-radius: var(--wf-radius-xs);
  color: var(--mk-muted);
  font-family: var(--mk-mono);
  font-size: 10px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}
/* orphan：已注册但无字段契约的 Skill（调用统计是真实健康信号，需要标记）
   2026-12-05 收尾第 3 轮降饱和：原 40% 红边 + 12% 红底在有 7 步的阶段里是一整块暗红卡片，
   在同屏十几个中性卡中间显得像致命错误，而它实际是「这个 Skill 不走字段路由」的说明性事实。
   现在走中性底 + 低饱和描边，异常语义仍由「无字段路由」徽章承担。 */
.dfg-step--bare.is-orphan {
  border-color: color-mix(in srgb, var(--mk-amber) 35%, var(--mk-line));
  border-top-color: var(--mk-amber);
  background: var(--mk-surface);
}
.dfg-step--bare.is-orphan .dfg-step__badge--warn { background: color-mix(in srgb, var(--mk-amber) 12%, var(--mk-graph-node-top)); }
.dfg-step__head {
  display: flex; align-items: center; gap: 6px; flex-wrap: wrap;
  padding: 10px 12px 2px;
  background: transparent;
  border-bottom: 0;
}
.dfg-step--bare .dfg-step__head { border-bottom: 0; padding: 9px 12px 2px; }
/* 第二行：agentId / 触发 / 循环。运行注脚，不是告警；单行截断，全文留在 title */
.dfg-step__sub {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 8px;
  padding: 2px 12px 8px;
  min-width: 0;
  font-size: var(--mk-fs-micro);
  color: var(--mk-faint);
}
.dfg-step--bare .dfg-step__summary { padding: 0 12px 9px; line-height: 1.5; }
.dfg-step__idx {
  width: 21px; height: 21px; display: inline-flex; align-items: center; justify-content: center;
  /* 序号方对齐原型 .odg-col__no（软底 + 彩色字，非实心块）：--hz 软底 12% + 同色相深档字，
     与下方 .dfg-step__badge--gate 同一混色；原实心 --hz + 白字在浅色 --hz（青 #0d9488）仅 3.74:1 */
  border-radius: var(--wf-radius-sm);
  background: color-mix(in srgb, var(--hz) 12%, var(--mk-graph-node-bg));
  color: color-mix(in srgb, var(--hz) 75%, var(--mk-ink));
  font-size: var(--mk-fs-micro); font-weight: 800; flex-shrink: 0;
}
.dfg-step--gate .dfg-step__idx { border-radius: 50%; }
/* 「旁路」两字放不进 21px 方框，改成自适应小胶囊 */
.dfg-step.is-sidecar .dfg-step__idx { width: auto; min-width: 21px; padding: 0 5px; border-radius: 999px; white-space: nowrap; }
/* min-width:0 + overflow-wrap:anywhere（2026-12-09）：卡宽锁死 300px 后，
   `AITeachingCoordinator.submitCheckpoint` 这类没有断点的长机器名会把卡头撑出边框外。
   现在机器名在卡内折行，最多两行，超出仍走 title。 */
.dfg-step__name {
  min-width: 0;
  max-width: 100%;
  overflow-wrap: anywhere;
  font-size: var(--mk-fs-body); font-weight: 800; color: var(--mk-ink);
}
/* 卡题可点（进 Skill 详情）：蓝字 = 可交互，其余排版与相邻纯文本卡题一致 */
.dfg-step__name--link {
  padding: 0; border: 0; background: none; font-family: inherit; line-height: inherit;
  color: var(--mk-blue-text); cursor: pointer; text-align: left;
}
.dfg-step__name--link:hover { text-decoration: underline; }
.dfg-step__badge {
  padding: 1px 7px; border-radius: var(--wf-radius-xs); background: var(--mk-graph-badge-bg); color: var(--mk-muted);
  font-size: var(--mk-fs-micro); font-weight: 800;
}
.dfg-step__badge--gate { background: color-mix(in srgb, var(--hz) 14%, var(--mk-graph-node-bg)); color: color-mix(in srgb, var(--hz) 75%, var(--mk-ink)); }
.dfg-step__badge--svc { background: var(--mk-graph-tag-bg); color: var(--mk-muted); }
.dfg-step__badge--cross { background: var(--mk-graph-badge-cross-bg); color: var(--fam-classroom); }
.dfg-step__badge--warn { background: var(--mk-amber-bg); color: var(--mk-amber); }
/* 卡变窄后这里不能再当「被压缩的那个」（2026-10-13）：原先 flex:1 + min-width:0 会把
   skill id 直接截成「sk…」——而 skill id 正是运营要对号入座的东西。改 0 1 auto + max-width:100%：
   卡头本就 flex-wrap，放不下时整枚 id 折到下一行（下一行独占约整卡宽，不再截断）；
   只有 id 长过整卡时才落回省略号。spacer 仍把触发/循环条件推到行尾。 */
.dfg-step__agent { font-size: var(--mk-fs-micro); color: var(--mk-faint); flex: 0 1 auto; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dfg-step__spacer { flex: 1; }
/* 触发/循环（2026-12-09）：降为卡头下方一行灰字，单行截断 + title 全文 */
.dfg-step__cond {
  flex: 0 1 auto;
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--mk-faint);
  font-weight: 600;
}
.dfg-step__role { font-size: var(--mk-fs-micro); font-weight: 700; color: var(--mk-faint); }
.dfg-step__stage {
  flex-shrink: 0; font-size: var(--mk-fs-micro); font-weight: 700; color: var(--mk-blue-text);
  cursor: pointer; background: var(--mk-blue-bg); border-radius: 6px; padding: 1px 7px;
  border: 0; margin: 0; font-family: inherit; line-height: inherit; appearance: none;
}
.dfg-step__stage:hover { background: var(--mk-graph-stage-hover-bg); }
.dfg-step__count { flex-shrink: 0; font-size: var(--mk-fs-micro); font-weight: 700; color: var(--mk-faint); font-variant-numeric: tabular-nums; }
.dfg-step__body { padding: 6px 8px 10px; display: grid; gap: 9px; }
/* 0 产出的入口/路由步骤：不留空白的身体 */
.dfg-step__body:empty { display: none; }
/* 0 产出的入口/路由步骤：只收起高度与计数，保持网格节奏 */
.dfg-step.is-empty .dfg-step__count { display: none; }
.dfg-step.is-empty .dfg-step__sub { padding-bottom: 10px; }
/* 已停用的旧入口：整卡降一档存在感，但仍在图里 */
.dfg-step.is-retired { opacity: 0.62; }
.dfg-step.is-retired:hover { opacity: 1; }

.dfg-step__rows { display: grid; gap: 8px; }
/* 流入/产出改为列族列表上方的小标：原先独占左列会把列表整体右推、左下留死空 */
.dfg-step__row { display: grid; gap: 2px; min-width: 0; }
.dfg-step__rowlabel {
  font-size: 10px; font-weight: 700; color: var(--mk-faint); letter-spacing: 0.06em;
}


/* 字段分组（2026-12-02）：芯片与分组行的视觉随模板迁入 FlowChipGroups.vue
   （Vue scoped 不穿透子组件）；父组件只保留分组根与闸口锚点的布局。
   闸口锚点必须留在父级 DOM：entry 边仍以 gate|<agentId> 量测。 */
.dfg-gate-anchor { min-width: 0; width: 100%; }
.dfg-gate .dfg-groups { margin-top: 9px; }
.dfg-step__row > .dfg-groups { flex: 1; width: 100%; }

/* 数据族筛选（2026-12-06）：从「常驻一排族名+计数」收成单枚开关 + 浮层。
   画布底边不再被 7–12 段文字占满，族名只在需要筛选时展开。 */
.dfg-legend {
  position: relative;
  align-self: flex-start;
  margin-top: 10px;
}
/* 工具栏内版本（2026-12-09）：浮层向下、右对齐，跟旁边三枚开关同高 */
.dfg-legend--inline { margin-top: 0; align-self: center; }
/* 胶囊高度跟工具栏同一档（原本写死 28，比按钮矮 4px、中心高 2px） */
.dfg-legend--inline > .dfg-legend__summary { height: var(--dfg-ctl-h); }.dfg-legend--inline .dfg-legend__panel {
  left: auto;
  right: 0;
  top: calc(100% + 6px);
  bottom: auto;
  max-width: min(560px, 92vw);
}
.dfg-legend.is-dimmed { opacity: 0.6; }
.dfg-legend__summary {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 10px;
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-xl);
  background: var(--mk-surface);
  color: var(--mk-muted);
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  cursor: pointer;
  list-style: none;
}
.dfg-legend__summary::-webkit-details-marker { display: none; }
.dfg-legend[open] > .dfg-legend__summary {
  border-color: var(--mk-blue);
  color: var(--mk-ink);
}
.dfg-legend__summary:hover { background: var(--mk-blue-bg); }
.dfg-legend__summary-count { color: var(--mk-faint); font-variant-numeric: tabular-nums; }
.dfg-legend__chev { color: var(--mk-faint); transition: transform 0.15s ease; }
.dfg-legend[open] .dfg-legend__chev { transform: rotate(180deg); }
.dfg-legend__panel {
  position: absolute;
  left: 0;
  bottom: calc(100% + 8px);
  z-index: 20;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
  width: max-content;
  max-width: 560px;
  padding: 8px;
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-xl);
  background: var(--mk-surface);
  box-shadow: var(--wf-shadow-overlay);
}
.dfg-legend__item {
  display: inline-flex; align-items: center; gap: 5px;
  padding: 2px 8px; border-radius: var(--wf-radius-sm);
  border: 1px solid transparent; background: transparent;
  font: inherit; font-size: var(--mk-fs-micro); font-weight: 700; color: var(--mk-muted);
  cursor: pointer;
}
/* 图例圆点去色（2026-12-05 第二轮）：族色在画布上统一退成中性，
   图例若还挂着彩色圆点，读者会以为「颜色能对上芯片」——而芯片已经不带色了。 */
.dfg-legend__dot { width: 8px; height: 8px; border-radius: 50%; background: var(--mk-faint); }
.dfg-legend__item b { font-weight: 800; color: var(--mk-faint); font-variant-numeric: tabular-nums; }
.dfg-legend__item:hover { background: var(--mk-blue-bg); }
.dfg-legend__item.is-on { border-color: var(--mk-blue); background: var(--mk-blue-bg); color: var(--mk-blue-text); }

/* 空态走 MkEmptyState（原型 .empty 词表），此处无本地样式 */

/* ========== 抽屉（原型 openLearner 三段式：头部标题 + 正文 pills/事实/嵌套卡 + 常驻 foot） ========== */
/* 字段定位条：一行、贴画布底部，和名册差集条同宽 */
.dfg-peek {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 12px;
  border-top: 1px solid var(--mk-line);
  background: var(--mk-graph-toolbar-b);
  font-size: var(--mk-fs-micro);
  min-width: 0;
}
.dfg-peek__dot { width: 8px; height: 8px; border-radius: 50%; flex: none; }
.dfg-peek__name { color: var(--mk-ink); font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 40%; }
.dfg-peek__fam {
  flex: none; padding: 0 6px; border-radius: 999px; font-size: var(--mk-fs-micro);
  color: color-mix(in srgb, var(--hz) 78%, var(--mk-ink));
  background: color-mix(in srgb, var(--hz) 14%, transparent);
  border: 1px solid color-mix(in srgb, var(--hz) 32%, transparent);
  white-space: nowrap;
}
.dfg-peek__id { color: var(--mk-faint); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.dfg-peek__spacer { flex: 1 1 auto; }
.dfg-peek__close {
  flex: none; width: 22px; height: 22px; border: 0; border-radius: 50%;
  background: transparent; color: var(--mk-muted); cursor: pointer; font-size: var(--mk-fs-micro);
}
.dfg-peek__close:hover { background: var(--mk-graph-clear-bg-hover); color: var(--mk-ink); }
.dfg-drawer { background: var(--mk-graph-canvas); }
/* 内衬 / 纵向滚动 / min-width 由共享 mk-drawer__body 提供，这里只保留栅格排布 */
.dfg-drawer__body { display: grid; gap: 16px; align-content: start; }
/* 副标题里的字段 id：mono + 弱化。id 长度不受控（normalizedInput.confirmedProposal.firstDeliverable），
   允许在点/下划线处断行，别把后面的描述挤成一条窄带 */
.dfg-drawer__id { font-family: var(--mk-mono); color: var(--mk-muted); overflow-wrap: anywhere; }
/* 事实表两列（700 宽版下 6 行压成 4 行）：前四行成对，抽取路径/备注整行 */
.dfg-drawer .mk-facts--rows.dfg-facts { grid-template-columns: repeat(2, minmax(0, 1fr)); column-gap: 24px; }
.dfg-facts > div.dfg-fact--wide { grid-column: 1 / -1; }
/* 窄屏（面板满宽，内容宽可能只剩 375-560）：两列里每列再扣 96px 标签就放不下值，退回单列 */
@media (max-width: 560px) {
  .dfg-drawer .mk-facts--rows.dfg-facts { grid-template-columns: minmax(0, 1fr); }
}
/* 长 mono 值（agent / skill id、抽取路径、标题）在 700 宽内折行，正文不出横向滚动条 */
.dfg-drawer .mk-facts--rows > div > strong { overflow-wrap: anywhere; }
.dfg-drawer .mk-drawer__title { overflow-wrap: anywhere; }
.dfg-flow__chip { max-width: 100%; overflow-wrap: anywhere; }
/* 首段徽章行（原型 .ovl__body 首段 pills）：角色 / 可见性 / 锁定 / 内部信令 / 累积 */
.dfg-drawer__pills { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
/* 内部/累积沿用画布 chip 的色彩编码（内=紫、累=琥珀），形状走共享 mk-badge 胶囊 */
.dfg-badge--internal { background: var(--mk-graph-flag-purple-bg); color: var(--fam-classroom); }
.dfg-badge--accum { background: var(--mk-amber-bg); color: var(--fam-knowledge); }

/* 事实清单（原型 dl.kv：96px 标签列、不画线、标签不描字重，值可嵌徽标/色块） */
.dfg-dl__family { width: 10px; height: 10px; border-radius: var(--wf-radius-xs); display: inline-block; }

/* 区块（原型 section = 区块头 + 内容；原 .dfg-flow 虚线自绘框并入此文法） */
.dfg-section { display: grid; gap: 8px; }
.dfg-flow__list { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.dfg-flow__chip { padding: 2px 9px; border-radius: var(--wf-radius-sm); background: var(--mk-blue); color: var(--mk-graph-on-accent); font-size: var(--mk-fs-micro); font-weight: 700; }
.dfg-flow__chip--soft { background: var(--mk-graph-flow-soft-bg); color: var(--mk-accent-deep); }
.dfg-flow__chip--out { background: var(--mk-graph-flow-out); }
.dfg-flow__arrow { color: var(--mk-blue-text); font-weight: 800; }
.dfg-flow__hint { margin: 0; font-size: var(--mk-fs-micro); color: var(--mk-muted); line-height: 1.5; }

/* 代码定位折叠块（2026-12-05 走查 Request D）：改契约的人需要它，读字段的人不需要一进门
   就撞上文件路径。默认收起，标题自带一句「改契约时用」说明它是给谁用的。 */
/* 分区只用 1px 线（2026-12-09 抽屉审计）：原先是描边 + 圆角 + 淡灰层的一枚子块，
   落在抽屉白面上就是「白卡 → 灰子块」的第二层。 */
.dfg-locator {
  border-top: 1px solid var(--mk-line);
  border-bottom: 1px solid var(--mk-line);
}
.dfg-locator__sum {
  display: flex;
  align-items: baseline;
  gap: 8px;
  padding: 8px 12px;
  cursor: pointer;
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  color: var(--mk-muted);
  list-style: none;
}
.dfg-locator__sum::-webkit-details-marker { display: none; }
.dfg-locator__sum::before {
  content: '▸';
  flex: none;
  color: var(--mk-faint);
  transition: transform 0.15s ease;
}
.dfg-locator[open] > .dfg-locator__sum::before { transform: rotate(90deg); }
.dfg-locator__sum em { font-style: normal; font-weight: 400; color: var(--mk-faint); }
.dfg-locator__facts { padding: 0 12px 10px; }
.dfg-enum-list { display: flex; flex-wrap: wrap; gap: 5px; }
.dfg-enum-pill {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border-radius: var(--wf-radius-sm);
  border: 1px solid var(--mk-line);
  background: var(--mk-surface-2);
  font-size: var(--mk-fs-micro);
  color: var(--mk-ink);
}

/* 只读说明（原型 .note 语气：浅底、muted、微字号） */

/* ================= 暗色模式 ================= */
html[data-theme='dark'] {
  /* 数据族色来自 dataFlow.ts 的 FAMILY_COLORS（十六进制，逐族无法映射到 token）；
     深色档统一提亮，避免细线与芯片点在深底上失去对比。
     阶段色已在 .dfg 上走 --mk-* token，深色档由 token 自身覆写，这里不再重复。 */
  .dfg-edges { filter: brightness(1.35) saturate(1.05); }
  .dfg-legend__dot { opacity: 0.85; }
  .dfg-frame { background: var(--mk-graph-canvas); border-color: var(--mk-graph-line); }
  .dfg-toolbar { background: var(--mk-graph-toolbar-b); border-bottom-color: var(--mk-graph-line); }
  .dfg-search__input { background: var(--mk-graph-field); border-color: var(--mk-line); color: var(--mk-ink); }
  .dfg-search__input:focus { box-shadow: var(--mk-focus-ring); }
  .dfg-search__clear { background: var(--mk-line); color: var(--mk-muted); }
  .dfg-search__clear:hover { background: var(--mk-graph-clear-bg-hover); color: var(--mk-ink); }
  .dfg-gate { background: color-mix(in srgb, var(--hz) 7%, var(--mk-graph-gate)); border-color: color-mix(in srgb, var(--hz) 40%, var(--mk-line)); }
  .dfg-gate--exit { background: color-mix(in srgb, var(--hz) 8%, var(--mk-graph-journey-a)); }
  /* 暗色下白字压亮色 --hz 只有 1.9–2.7:1（2026-12-13 对比度复核）：
     改为「深底 + 角色色薄染 + 浅字」，与暗色卡面语言一致；亮色仍走上面的 70% 混墨深底 + 白字。 */
  .dfg-gate__icon { background: color-mix(in srgb, var(--hz) 30%, var(--mk-graph-gate)); color: var(--mk-graph-node-ink); }
  .dfg-gate__title strong { color: var(--mk-graph-node-ink); }
  .dfg-gate__src { color: var(--mk-graph-node-ink); }
  .dfg-gate__count { background: var(--mk-graph-badge-bg); color: var(--mk-muted); }
  .dfg-step { background: var(--mk-graph-canvas); border-color: color-mix(in srgb, var(--hz) 20%, var(--mk-line)); }
  .dfg-step--gate { background: var(--mk-graph-canvas); }
  .dfg-step--bare { background: var(--mk-graph-canvas-2); }
  .dfg-step--bare.is-unresolved { border-color: color-mix(in srgb, var(--mk-amber) 45%, var(--mk-line)); }
  .dfg-step--bare.is-orphan { border-color: color-mix(in srgb, var(--mk-amber) 32%, var(--mk-line)); background: var(--mk-graph-inset); }
  .dfg-step--bare.is-orphan .dfg-step__badge--warn { background: color-mix(in srgb, var(--mk-amber) 18%, var(--mk-surface)); }
  .dfg-step__head { background: transparent; }
  .dfg-step__name { color: var(--mk-graph-node-ink); }
  .dfg-step__badge { background: var(--mk-graph-badge-bg); color: var(--mk-muted); }
  .dfg-step__badge--gate { background: color-mix(in srgb, var(--hz) 22%, var(--mk-surface)); color: var(--mk-graph-blue-ink); }
  .dfg-step__badge--svc { background: var(--mk-graph-tag-bg); color: var(--mk-muted); }
  .dfg-step__badge--cross { background: var(--mk-graph-flag-purple-bg); color: var(--mk-graph-accent-purple-ink); }
  .dfg-step__badge--warn { background: var(--mk-amber-bg); color: var(--mk-graph-warn-ink); }
  /* 触发/循环（2026-12-09）：降为卡头下方的副文本，不再用琥珀底/琥珀字。
     亮黄色在这块画布里本该只属于「选中链路」，执行条件只是说明。 */
  .dfg-step__cond {
    background: transparent;
    border: 0;
    color: var(--mk-faint);
  }
  .dfg-step__stage { background: var(--mk-blue-bg); color: var(--mk-graph-blue-ink); }
  .dfg-step__stage:hover { background: var(--mk-graph-stage-hover-bg); color: var(--mk-graph-blue-ink-hover); }
  .dfg-legend { background: var(--mk-graph-canvas); }
  .dfg-legend__item:hover { background: var(--mk-graph-hover-bg); }
  .dfg-legend__item.is-on { background: color-mix(in srgb, var(--mk-blue) 18%, transparent); border-color: color-mix(in srgb, var(--mk-blue) 45%, transparent); color: var(--mk-graph-blue-ink); }
  /* 字段定位条：一行、贴画布底部，和名册差集条同宽 */
.dfg-peek {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 12px;
  border-top: 1px solid var(--mk-line);
  background: var(--mk-graph-toolbar-b);
  font-size: var(--mk-fs-micro);
  min-width: 0;
}
.dfg-peek__dot { width: 8px; height: 8px; border-radius: 50%; flex: none; }
.dfg-peek__name { color: var(--mk-ink); font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 40%; }
.dfg-peek__fam {
  flex: none; padding: 0 6px; border-radius: 999px; font-size: var(--mk-fs-micro);
  color: color-mix(in srgb, var(--hz) 78%, var(--mk-ink));
  background: color-mix(in srgb, var(--hz) 14%, transparent);
  border: 1px solid color-mix(in srgb, var(--hz) 32%, transparent);
  white-space: nowrap;
}
.dfg-peek__id { color: var(--mk-faint); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.dfg-peek__spacer { flex: 1 1 auto; }
.dfg-peek__close {
  flex: none; width: 22px; height: 22px; border: 0; border-radius: 50%;
  background: transparent; color: var(--mk-muted); cursor: pointer; font-size: var(--mk-fs-micro);
}
.dfg-peek__close:hover { background: var(--mk-graph-clear-bg-hover); color: var(--mk-ink); }
.dfg-drawer { background: var(--mk-graph-canvas); }
  .dfg-drawer__body { background: var(--mk-graph-canvas); }
  .dfg-flow__chip--soft { background: var(--mk-graph-flow-soft-bg); color: var(--mk-graph-flow-soft-ink); }
  .dfg-flow__chip--out { background: var(--mk-graph-flow-out); }
  .dfg-badge--internal { background: var(--mk-graph-flag-purple-bg); color: var(--mk-graph-flag-purple-ink); }
  .dfg-badge--accum { background: var(--mk-amber-bg); color: var(--mk-graph-warn-ink); }
  .dfg-drawer { color: var(--mk-ink); }
}

/* 响应式（此前本组件 0 个 @media，窄屏靠 .dfg-frame overflow:hidden 静默裁切）：
   收窄右侧连线走廊（≥44px 保证 bus 折线 busX=卡右缘+40 仍在画布内），
   并给步骤头 agent 设最小宽度，避免被 flex 压成 0（原 flex:1;min-width:0 在 @820 塌成 2px）。 */
@media (max-width: 1024px) {
  .dfg-pipe { padding: 14px 16px 24px; padding-right: 56px; }
}
@media (max-width: 860px) {
  .dfg-pipe { padding: 12px 14px 20px; padding-right: 48px; gap: 12px; }
  .dfg-gate__head { flex-wrap: wrap; }
  .dfg-step__agent { flex: 1 1 140px; min-width: 140px; }
  .dfg-step__cond { max-width: 100%; }
  .dfg-search__input { width: 160px; }
}
@media (max-width: 640px) {
  .dfg-pipe { padding: 10px 12px 16px; padding-right: 44px; }
  .dfg-toolbar { padding: 8px 10px; }
  .dfg-toolbar__controls { width: 100%; gap: 8px; }
  .dfg-search { flex: 1 1 100%; }
  .dfg-search__input { width: 100%; }
  .dfg-step__rowlabel { min-width: 28px; }
}
/* 窄屏跟 MkSelect 的触控档一起抬到 36（2026-12-10 大小不一致走查）：
   否则切到字段表时工具条整行高度会跳 6px，同一个位置上两次看到的控件不一样高。 */
@media (max-width: 900px) {
  .dfg-toolbar__controls { --dfg-ctl-h: 36px; }
}
/* 4K 档（2026-12-13 Batch 3）：图上还有四类 10px 微标注，正文抬到 20 后它们
   在 3840 画布上只剩一半大。统一并到 micro 档 17，不另造第四档；
   只抬字号，不动卡片宽度与连线几何。 */
@media (min-width: 3400px) {
  .dfg-extra__tag { font-size: 17px; line-height: 25px; }
  .dfg-pill__idx { width: 24px; height: 24px; font-size: 17px; }
  .dfg-step__var { font-size: 17px; }
  .dfg-step__rowlabel { font-size: 17px; }
}
</style>
