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
          <!-- 2026-11-11（困惑测试 #56）：原标签「隐藏字段」与行为相反——未勾选时仍保留
               带移交/累积的隐藏字段，勾选只会「增加」芯片，四个阶段画布逐像素一样。改为
               「显示内部字段」并让未勾选时严格按 render=hidden 收窄（勾选才显示）。 -->
          <label v-if="sidecarCount > 0" class="dfg-switch" title="展开不占主链序号的异步/后台辅助 Skill">
            <input type="checkbox" v-model="showSidecars" />
            <span>旁路 ({{ sidecarCount }})</span>
          </label>
          <label class="dfg-switch" title="显示渲染层隐藏的内部字段（带移交/累积的字段仍会出现在产出卡里）">
            <input type="checkbox" v-model="showHidden" />
            <span>显示内部字段</span>
          </label>
          <label class="dfg-switch" title="显示步间连线">
            <input type="checkbox" v-model="edgeFaded" />
            <span>连线</span>
          </label>
          <!-- 缩放读数（2026-10-13）：滚轮在画布上直接连续缩放（指针为锚点），拖动可平移；
               这里只显示当前比例，点它回 100%。
               2026-12-05 收尾第 3 轮：节点 ≤3 个时整块内容本来就一屏放得下，缩放只剩
               「一个永远显示 100% 的按钮」，占着工具栏右端却没有任何可做的动作。 -->
          <button
            v-if="!compactShell"
            type="button"
            class="mk-btn mk-btn--sm dfg-zoom__val"
            title="当前缩放比例"
            @click="dfgZoom = 1"
          >{{ Math.round(dfgZoom * 100) }}%</button>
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
                :class="{ 'is-hot': e.highlight }"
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
        <div class="dfg-cols">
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
              >入口 · 来自 {{ stageZh(flow.entryFrom?.stageId || '') }}<span class="dfg-gate__jump">↗</span></button>
              <!-- 入口卡与出口卡同构：字段数由右侧「N 字段」徽章给出，对端 agent 由上面卡题
                   title 给出——此处不再复读一句「N 个字段经 X-agent 移交本阶段」
                   （2026-11-02 走查：出口卡那句已同批删除） -->
            </div>
            <span class="dfg-gate__count">{{ entryVisible.length }} 字段</span>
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
        <div class="dfg-steps" :class="{ 'is-grid': useStepGrid, 'is-standalone': isStandaloneStage }">
        <template v-for="step in flowSteps" :key="step.agentId">
          <div v-if="step.sidecar && step.agentId === firstSidecarId" class="dfg-sidecar-sep">
            <span>异步 / 旁路辅助（{{ sidecarCount }}）</span>
          </div>
          <!-- 桥接闸口（入口整装 / 分发） -->
          <section v-if="step.kind === 'bridge-entry' && step.outputChips.length" :data-card-key="step.agentId" class="dfg-step dfg-step--gate" :class="{ 'is-wide': isWideStep(step), 'is-sidecar': step.sidecar, 'is-flash': flashKey === step.agentId }" :style="{ '--hz': toneOf(flow!.stageId).hue }" @mouseenter="hoverCard = step.agentId" @mouseleave="hoverCard = ''">
            <header class="dfg-step__head">
              <!-- 闸口也占一个步号（2026-11-02 评审）：桥接分发在 defSteps 里就是第 1 步，
                   原先这里画的是 ⇡ 图标，页面上可见编号从 2 起，与页头「N 步」对不上。
                   闸口的圆形序号框（.dfg-step--gate .dfg-step__idx）已足够区分它与 Skill 步骤卡 -->
              <span class="dfg-step__idx">{{ step.sidecar ? '旁路' : step.index }}</span>
              <strong class="dfg-step__name">{{ step.name }}</strong>
              <span class="dfg-step__badge dfg-step__badge--gate">分发上游字段</span>
              <span class="dfg-step__agent mono">{{ step.agentId }}</span>
              <span class="dfg-step__spacer"></span>
              <span class="dfg-step__count">{{ step.outputChips.length }} 字段</span>
              <button type="button" v-for="p in farPorts[step.agentId] || []" :key="p.dir + p.peer" class="dfg-step__port" @click="focusCard(p.peer)">{{ p.dir === 'out' ? '↳' : '来自' }} {{ p.peerLabel }}<b>{{ p.count }}</b></button>
            </header>
            <div class="dfg-step__body">
              <div class="dfg-gate-anchor" :data-gate-anchor="step.agentId">
                <FlowChipGroups
                  :chips="step.outputChips"
                  role="gate"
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
          </section>

          <!-- 服务 / 跨阶段 / 无契约 Skill 步骤（无字段契约，如实展示） -->
          <section v-else-if="step.kind === 'service' || step.kind === 'cross-agent' || step.kind === 'orphan'" :data-card-key="step.agentId" class="dfg-step dfg-step--bare" :class="{ 'is-wide': isWideStep(step), 'is-sidecar': step.sidecar, 'is-unresolved': step.unresolved, 'is-orphan': step.kind === 'orphan', 'is-flash': flashKey === step.agentId }" @mouseenter="hoverCard = step.agentId" @mouseleave="hoverCard = ''">
            <header class="dfg-step__head">
              <span class="dfg-step__idx">{{ step.sidecar ? '旁路' : step.index }}</span>
              <strong class="dfg-step__name">{{ step.name }}</strong>
              <span
                v-if="step.kind !== 'orphan'"
                class="dfg-step__badge"
                :class="step.kind === 'service' ? 'dfg-step__badge--svc' : 'dfg-step__badge--cross'"
              >{{ step.kind === 'service' ? '代码服务' : '跨阶段引用' }}</span>
              <span v-else class="dfg-step__badge dfg-step__badge--warn" title="该 Skill 已注册，但没有声明任何字段的产出与输入（产出直接进会话消息，不走字段路由）">无字段路由</span>
              <span v-if="step.unresolved" class="dfg-step__badge dfg-step__badge--warn" :title="UNRESOLVED_HINT">未解析</span>
              <!-- 阶段名是中文，等宽只留给 agentId 这类机器串 -->
              <button v-if="step.fromStage" type="button" class="dfg-step__stage" @click="switchStage(step.fromStage!)" title="跳到该阶段">→ {{ step.fromStage }}</button>
              <!-- 2026-11-10：代码服务卡回答「这个转接节点到底做了什么」，不再直出
                   input-framing 这类机器角色；没写 summary 的历史/新增服务仍退回角色名。 -->
              <span v-if="step.role && !step.summary" class="dfg-step__role">{{ step.role }}</span>
              <template v-if="step.kind === 'orphan'">
                <span class="dfg-step__agent mono">{{ step.agentId }}</span>
              </template>
              <span class="dfg-step__spacer"></span>
              <span v-if="step.condition" class="dfg-step__cond" :title="`定义原文：${step.condition}`">触发：{{ conditionText(step.condition) }}</span>
              <span v-if="step.loopOver" class="dfg-step__cond">循环：{{ loopText(step.loopOver) }}</span>
              <button type="button" v-for="p in farPorts[step.agentId] || []" :key="p.dir + p.peer" class="dfg-step__port" @click="focusCard(p.peer)">{{ p.dir === 'out' ? '↳' : '来自' }} {{ p.peerLabel }}<b>{{ p.count }}</b></button>
            </header>
            <p v-if="step.summary" class="dfg-step__summary" :title="step.role">{{ step.summary }}</p>
          </section>

          <!-- Skill 步骤卡 -->
          <section v-else :data-card-key="step.agentId" class="dfg-step" :class="{ 'is-wide': isWideStep(step), 'has-inputs': step.inputChips.length, 'is-sidecar': step.sidecar, 'is-flash': flashKey === step.agentId }" :style="{ '--hz': stepHue(step) }" @mouseenter="hoverCard = step.agentId" @mouseleave="hoverCard = ''">
            <header class="dfg-step__head">
              <span class="dfg-step__idx">{{ step.sidecar ? '旁路' : step.index }}</span>
              <!-- 卡题即「打开该 Skill 详情」：旅程里看到某步未解析/异常，入口必须和总览节点同一落点 -->
              <button
                v-if="step.agentId.startsWith('skill:')"
                type="button"
                class="dfg-step__name dfg-step__name--link"
                :title="step.agentId"
                @click="openSkill(step.agentId)"
              >{{ step.name }}</button>
              <strong v-else class="dfg-step__name">{{ step.name }}</strong>
              <span class="dfg-step__badge">Skill</span>
              <span v-if="step.sidecar" class="dfg-step__badge dfg-step__badge--svc" title="该 Skill 不在 agent defSteps 内，属于服务侧/异步旁路，不占主步骤序号">异步/后台</span>
              <span v-if="step.unresolved" class="dfg-step__badge dfg-step__badge--warn" :title="UNRESOLVED_HINT">未解析</span>
              <span class="dfg-step__agent mono">{{ step.agentId }}</span>
              <span class="dfg-step__spacer"></span>
              <span v-if="step.condition" class="dfg-step__cond" :title="`触发条件原文：${step.condition}`">触发：{{ conditionText(step.condition) }}</span>
              <span v-if="step.loopOver" class="dfg-step__cond" :title="`循环对象原文：${step.loopOver}`">循环：{{ loopText(step.loopOver) }}</span>
              <span class="dfg-step__count">{{ step.outputChips.length }} 产出</span>
              <button type="button" v-for="p in farPorts[step.agentId] || []" :key="p.dir + p.peer" class="dfg-step__port" @click="focusCard(p.peer)">{{ p.dir === 'out' ? '↳' : '来自' }} {{ p.peerLabel }}<b>{{ p.count }}</b></button>
            </header>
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
        </div><!-- /.dfg-steps -->
        </div><!-- /本阶段列 -->

        <!-- ===== ② 出口移交（跨阶段输出） ===== -->
        <div v-if="flow && flow.exit.length" class="dfg-col dfg-col--down">
        <div class="dfg-col__head"><span>下游交接</span></div>
        <section v-if="flow && flow.exit.length" data-card-key="__exit__" class="dfg-gate dfg-gate--exit" :class="{ 'is-flash': flashKey === '__exit__' }" :style="{ '--hz': toneOf(flow.exitTo?.stageId || flow.stageId).hue }" @mouseenter="hoverCard = '__exit__'" @mouseleave="hoverCard = ''">
          <header class="dfg-gate__head">
            <span class="dfg-gate__icon">⇢</span>
            <div class="dfg-gate__title">
              <button
                v-if="flow.exitTo"
                type="button"
                class="dfg-gate__src"
                :title="`前往 ${flow.exitTo?.stageName}（${flow.exitTo?.stageId}-agent），看这些字段在那边是怎么被消费的`"
                @click="switchStage(flow.exitTo.stageId)"
              >出口 · 移交 {{ stageZh(flow.exitTo.stageId) }}<span class="dfg-gate__jump">↗</span></button>
              <strong v-else title="本阶段是链尾：字段最终写回学习者状态库，不再移交给下一阶段">出口 · 写回学习者状态</strong>
            </div>
            <span class="dfg-gate__count">{{ flow.exit.length }} 字段</span>
            <button type="button" v-for="p in farPorts['__exit__'] || []" :key="p.dir + p.peer" class="dfg-step__port" @click="focusCard(p.peer)">来自 {{ p.peerLabel }}<b>{{ p.count }}</b></button>
          </header>
          <FlowChipGroups
            :chips="flow.exit"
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
          v-if="flow && !flow.steps.length && !flow.entry.length && !flow.exit.length"
          title="该阶段暂无字段路由数据"
          description="编排文件未声明字段路由。"
          action-text="刷新"
          compact
          @action="load"
        />
      </div>
      </div>
    </div>

    <!-- 数据族筛选：默认只露一枚「数据族 N」开关，避免一排 7–12 个名字常驻抢视线。
         点开的浮层保留原筛选能力（点击族名切换高亮），图例文字不再铺满画布底边。 -->
    <details
      v-if="flow && flow.families.length"
      class="dfg-legend"
      :class="{ 'is-dimmed': !!focusKey && !familyFocus }"
    >
      <summary class="dfg-legend__summary" title="按数据族筛选/高亮，芯片右端「→ 目标」= 移交去向">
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
    <!-- 芯片去向图例（2026-11-11 困惑测试 #57）2026-11-29 降噪：整段收进 .dfg-legend 的 title。 -->

    <!-- 字段详情抽屉（只读检视 + 复制字段定位，修改交给 AI / 仓库文件） -->
    <Teleport to="body">
      <div v-if="selected" class="mk-drawer">
        <!-- 遮罩关闭走 useMaskClose（按下-松开守卫）：防在抽屉内选中文本/拖动画布到遮罩松手误关 -->
        <div ref="maskRef" class="mk-drawer__mask" @click="selected = null"></div>
        <!-- 模态语义（审核 #95）：useOverlay 统一提供锁滚 + aria-modal + 聚焦面板 + Tab 陷阱 + 关闭回焦
             （与 FieldRoutingTable 编排文件弹窗同款接法） -->
        <aside ref="drawerPanelRef" class="mk-drawer__panel mk-drawer__panel--wide dfg-drawer" role="dialog" aria-label="字段详情" :style="semanticVars">
          <header class="mk-drawer__head">
            <div class="mk-drawer__heading">
              <h3 class="mk-drawer__title mono">{{ selected.fieldId }}</h3>
              <p class="mk-drawer__sub">{{ cleanFieldDescription(selected.description) || '—' }}</p>
            </div>
            <button type="button" class="mk-drawer__close" aria-label="关闭" @click="selected = null">✕</button>
          </header>

          <div class="mk-drawer__body dfg-drawer__body">
            <!-- 首段徽章行（原型 .ovl__body 首段 pills）：角色 / 可见性 / 锁定 / 内部信令 / 累积，均为字段既有属性 -->
            <div class="dfg-drawer__pills">
              <!-- 2026-12-05 走查 Request D：徽章只留中文，枚举名退进 title。
                   此前徽章写成「必填（hard-required）」，括号里的机器码比中文还长，
                   读者第一眼撞上的是代码而不是含义。 -->
              <!-- role 可能为空（历史字段没声明 promptRole）：空徽章会在首段留下一颗空胶囊 -->
              <span
                v-if="selected.role"
                class="mk-badge"
                :class="`mk-badge--role-${selected.role}`"
                :title="`promptRole：${selected.role}`"
              >{{ roleLabel(selected.role) }}</span>
              <!-- 可见性徽章说中文（2026-11-02 评审）：同一屏下方「可见性」控件写的是「可见 / 隐藏」，
                   这里却直出 render 枚举（visible / hidden），一个状态两种语言 -->
              <span class="mk-badge" :class="`mk-badge--render-${selected.render}`" :title="`render：${selected.render}`">{{ renderLabel(selected.render) }}</span>
              <span class="mk-badge" :class="`mk-badge--lock-${selected.lockLevel}`">{{ lockLabel(selected.lockLevel) }}</span>
              <span v-if="selected.internal" class="mk-badge dfg-badge--internal">内部字段</span>
              <span v-if="selected.accumulate" class="mk-badge dfg-badge--accum">累积进学习者状态</span>
              <span v-if="driftFieldSet.has(selected.fieldId)" class="mk-badge mk-badge--warn" title="编排文件 / 契约声明与数据库登记不一致，见健康中心 field-routing / field-routing-contract">声明不一致</span>
            </div>

            <!-- 业务链路置顶（2026-12-05 走查 Request D）：先回答「这字段是什么、谁产出、流向哪」，
                 代码定位（编排文件 / 存储字段名 / 抽取路径）折叠收底。
                 旧版把「编排文件」放在事实清单第一行——读者点开字段详情，第一眼读到的是
                 admin-goal.orchestration.yaml 这种文件路径，而他要找的是字段的业务含义。 -->
            <section class="dfg-section">
              <header class="mk-section__head"><h4>跨阶段追踪</h4></header>
              <FieldLineageBar
                :stage-id="active"
                :field-ids="[selected.fieldId]"
                :family="selected.family"
                :details="detailByStage"
                :defs="orchDefs"
                :stage-names="stageNames"
              />
            </section>

            <!-- 数据旅程：裸分组改走区块文法（原型 section = 区块头 + 内容，不再自绘虚线框） -->
            <section class="dfg-section">
              <header class="mk-section__head"><h4>数据旅程</h4></header>
              <div class="dfg-flow__list">
                <span class="dfg-flow__chip">{{ journeyOf('producer') }}</span>
                <span class="dfg-flow__arrow">→</span>
                <template v-if="journeyOf('consumers').length">
                  <span v-for="c in journeyOf('consumers')" :key="c" class="dfg-flow__chip dfg-flow__chip--soft mono">{{ c }}</span>
                  <span class="dfg-flow__arrow">→</span>
                  <span class="dfg-flow__chip dfg-flow__chip--out">{{ journeyOf('handoff') }}</span>
                </template>
                <span v-else class="dfg-flow__chip dfg-flow__chip--out">{{ journeyOf('handoff') }}</span>
              </div>
              <p class="dfg-flow__hint">{{ journeyHint() }}</p>
            </section>

            <!-- 业务事实（不含代码定位）：产出方 / 数据族 / 类型 / 备注 -->
            <section class="dfg-section">
              <header class="mk-section__head"><h4>字段属性</h4></header>
              <div class="mk-facts mk-facts--rows dfg-facts">
                <div>
                  <span>产出方</span>
                  <strong class="mono">{{ selected.agentId }}</strong>
                </div>
                <div>
                  <span>数据族</span>
                  <strong :title="selected.family">
                    <span class="dfg-dl__family" :style="{ background: selected.hue }"></span>{{ familyZh(selected.family) }}
                  </strong>
                </div>
                <div>
                  <span>类型</span>
                  <strong class="mono">{{ selected.valueType || '—' }}</strong>
                </div>
                <div class="dfg-fact--wide">
                  <span>必填与角色</span>
                  <strong>{{ selected.role ? roleLabel(selected.role) : '未声明' }}<template v-if="roleHint(selected.role)"> · {{ roleHint(selected.role) }}</template></strong>
                </div>
                <div class="dfg-fact--wide">
                  <span>流转约束</span>
                  <strong>{{ renderLabel(selected.render) }} · {{ selected.accumulate ? '跨轮累积' : '单轮生效' }} · {{ lockLabel(selected.lockLevel) }}<template v-if="selected.internal"> · 内部字段</template></strong>
                </div>
                <div v-if="selectedConstraints.enumValues.length" class="dfg-fact--wide">
                  <span>枚举取值</span>
                  <div class="dfg-enum-list">
                    <span v-for="v in selectedConstraints.enumValues" :key="v" class="dfg-enum-pill mono">{{ v }}</span>
                  </div>
                </div>
                <div v-if="selectedConstraints.notes.length" class="dfg-fact--wide">
                  <span>契约与格式</span>
                  <strong>{{ selectedConstraints.notes.join('；') }}</strong>
                </div>
                <div v-if="selected.notes" class="dfg-fact--wide">
                  <span>备注</span>
                  <strong>{{ selected.notes }}</strong>
                </div>
              </div>
            </section>

            <!-- 代码定位折叠收底（2026-12-05 走查 Request D）：改契约的人需要它，
                 只是来读字段的人不需要一进来就撞上文件路径。默认收起，标题写明它是给谁用的。 -->
            <details class="dfg-locator">
              <summary class="dfg-locator__sum">
                代码定位
                <em>编排文件 · 存储字段名 · 抽取路径（改契约时用）</em>
              </summary>
              <div class="mk-facts mk-facts--rows dfg-facts dfg-locator__facts">
                <div class="dfg-fact--wide">
                  <span>编排文件</span>
                  <strong class="mono">{{ locatorFile() }}</strong>
                </div>
                <!-- 存储字段名整行（2026-11-02 评审）：50 字上下的标识（normalizedInput.confirmedProposal
                     .firstDeliverable）在 203px 的值列里被硬断成三行、断在词中间，看着像三个名字；
                     整行后值列约 526px，常见标识一行放得下 -->
                <div class="dfg-fact--wide">
                  <span>存储字段名</span>
                  <strong class="mono">{{ selected.persistKey || selected.fieldId }}</strong>
                </div>
                <div v-if="selected.pathInRawOutput" class="dfg-fact--wide">
                  <span>抽取路径</span>
                  <strong class="mono">{{ selected.pathInRawOutput }}</strong>
                </div>
              </div>
            </details>

            <!-- 2026-12-01 去编辑化：抽屉只做只读检视；契约变更交给 AI / 仓库文件。 -->
            <p class="dfg-note">只读检视。需要改契约时，复制「字段定位」（页脚按钮）交给 AI 修改编排文件。</p>
          </div>

          <!-- 底部动作：复制定位（给 AI）+ 关闭 -->
          <footer class="mk-drawer__foot">
            <button type="button" class="mk-btn mk-btn--primary" @click="copyLocator">复制字段定位（供 AI 修改）</button>
            <button type="button" class="mk-btn" @click="selected = null">关闭</button>
          </footer>
        </aside>
      </div>
    </Teleport>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { adminFieldRoutingsApi, adminRuntimeDefinitionsApi } from '@/api/adminApi'
import { useEscape } from './useEscape'
import { useOverlay, useMaskClose } from './useOverlay'
import { toast } from '@/utils/toast'
import { resolveVisualScale } from '@/utils/zoom'
import { ensureLiveTopologyRaw } from './live'
import {
  buildStageFlow, familyHue, familyOf, type FlowChip, type FlowStep, type StageFlow, type DefStepLike,
  STAGE_ORDER, STAGE_LABELS, conditionText, loopText,
} from './dataFlow'
import type { StageDetailLike } from './fieldFlowLayout'
import MkLoading from '@/components/mk/MkLoading.vue'
import MkEmptyState from '@/components/mk/MkEmptyState.vue'
import FlowChipGroups from './FlowChipGroups.vue'
import FieldLineageBar from './FieldLineageBar.vue'
import { AGENT_TONES, openSubPage } from './store'
import { cleanFieldDescription, extractFieldConstraints, familyZh, stageZh } from './orchestratorCopy'

/* ================= props / emits（与 FieldFlowGraph 同接口，Orchestrator 无缝替换） ================= */
const props = defineProps<{ stage: string; focusFamily?: string; driftFields?: string[] }>()
/** 声明不一致字段（编排文件 ↔ DB 不一致）：画布芯片/分组挂琥珀「漂」标记 */
const driftFieldSet = computed(() => new Set(props.driftFields || []))
const emit = defineEmits<{ changed: []; stage: [string] }>()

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
const stageNames = ref<Record<string, string>>({})
const showHidden = ref(false)
const showSidecars = ref(false)
const edgeFaded = ref(true) // 默认淡化连线（悬停/聚焦点亮）；关 = 不画步间连线（端口徽标仍可用）
const query = ref('')
const selected = ref<FlowChip | null>(null)
/** 跨阶段血缘条：分组「踪」/ 搜索「追踪命中」后展开；stageId = 当前画布阶段（用于找字段产出方） */
const traceTarget = ref<{ stageId: string; family: string; fieldIds: string[] } | null>(null)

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
    const [stagesRes, defRes] = await Promise.all([
      adminFieldRoutingsApi.getStages().catch(() => null),
      adminRuntimeDefinitionsApi.getOrchestratorDefinitions().catch(() => null),
      ensureLiveTopologyRaw().catch(() => ({} as Record<string, unknown>)),
    ])
    const stagesBody = stagesRes?.data?.data as { stages?: Array<{ id: string; displayName: string }> } | undefined
    if (stagesBody?.stages?.length) {
      stageNames.value = Object.fromEntries(stagesBody.stages.map((s) => [s.id, (s.displayName || '').replace(/阶段$/, '')]))
    }
    const orchBody = defRes?.data?.data ?? defRes?.data ?? []
    const orchItems = Array.isArray(orchBody) ? orchBody : orchBody.items || orchBody.orchestrators || []
    const defMap: Record<string, DefStepLike[]> = {}
    for (const o of orchItems as Array<Record<string, unknown>>) {
      const steps = (o.steps || []) as DefStepLike[]
      if (o.id) defMap[String(o.id)] = steps
    }
    orchDefs.value = defMap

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
watch(() => props.stage, () => { selected.value = null; traceTarget.value = null; void load() }, { immediate: true })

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
    out[sid] = buildStageFlow(sid, d, detailByStage.value, defByAgent[`${sid}-agent`] || [], names)
  }
  return out
})

const active = ref(props.stage)
const flow = computed<StageFlow | undefined>(() => flows.value[active.value] || flows.value[props.stage])
watch(() => props.stage, (s) => { if (s) active.value = s }, { immediate: true })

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
  selected.value = null
  traceTarget.value = null
}

/** Skill 步骤卡头 → 该 Skill 详情二级页：与总览节点同一落点（skill: 前缀剥掉） */
function openSkill(agentId: string) {
  const id = agentId.replace(/^skill:/, '')
  if (id) openSubPage('skill', id)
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
function lockLabel(level?: string) {
  if (level === 'system-locked') return '平台锁定'
  if (level === 'structure-locked') return '平台锁定'
  return '可编辑'
}
/** render 枚举 → 中文：与抽屉「可见性」控件、字段路由表的同一枚徽章同一个词；
 *  未知取值原样回显，避免被误标成「可见」 */
function renderLabel(render: string) {
  if (render === 'hidden') return '隐藏'
  if (render === 'visible') return '可见'
  return render
}
function stageNameOf(id: string) {
  return stageNames.value[id] || STAGE_LABELS[id] || id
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
  /* 2026-11-11（困惑测试 #56）：原实现保留「有移交或累积」的隐藏字段，勾选框只会增加芯片，
     对现网数据近乎零差异。现按 render 严格收窄：未勾选 = 不显示隐藏字段，勾选 = 全显示。
     字段旅程的完整性由分组行与展开后的叶子芯片表达，不靠把内部字段强行铺满。 */
  return showHidden.value ? chips : chips.filter((c) => c.render !== 'hidden')
}

/* 分组折叠状态在 FlowChipGroups 内部维护（每张卡独立）；父组件只负责可见字段过滤与连线锚点 */
const entryVisible = computed(() => visibleChips(flow.value?.entry || []))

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
const firstSidecarId = computed(() => flowSteps.value.find((s) => s.sidecar)?.agentId || '')
const isStandaloneStage = computed(() => !entryVisible.value.length && !(flow.value?.exit.length))
const useStepGrid = computed(() => isStandaloneStage.value || flowSteps.value.length >= 5 || sidecarCount.value >= 2)
function isWideStep(step: { sidecar?: boolean; kind: string }): boolean {
  if (isStandaloneStage.value || step.sidecar) return false
  return step.kind !== 'service' && step.kind !== 'orphan' && step.kind !== 'cross-agent'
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
  const c = flowSteps.value.flatMap((s) => [...s.inputChips, ...s.outputChips]).find((x) => x.id === focusId.value)
    || entryVisible.value.find((x) => x.id === focusId.value)
    || flow.value?.exit.find((x) => x.id === focusId.value)
    || null
  return relatedOf(c)
})
function chipMatchesQuery(c: FlowChip, q: string): boolean {
  return c.fieldId.toLowerCase().includes(q) ||
    c.family.toLowerCase().includes(q) ||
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
  }
  const FAR_SPAN = 700
  const laneOf = (i: number) => i % 4
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))

const nodeRects = ref(new Map<string, DOMRect>())
// 槽位 → 所属卡片 key；卡片 key → 管道局部矩形（端口总线锚点用）
let slotCard = new Map<string, string>()
let cardRects = new Map<string, DOMRect>()
/** 折叠分组的组头矩形：key = `group|<cardKey>|<role>|<family>`，叶子未渲染时连线回退到组行 */
let groupRects = new Map<string, DOMRect>()

function measure(attempt = 0) {
  const root = pipeRef.value
  const view = viewRef.value
  if (!root || !view) return
  const z = dfgZoom.value || 1
  /* 页面 zoom（.ac 的 1.15/1.3）也会进 rect；基准宽 dfgBaseW 是逻辑 px。
     判据里必须把两层缩放一起除掉，否则缩放页上永远「没吃进 zoom」，每次量测白等 160ms。 */
  const pageZoom = resolveVisualScale(view) || 1
  const rr = root.getBoundingClientRect()
  /* 先等「布局吃进当前 zoom」再量：写 zoom/宽度之后，布局要等到下一次绘制才刷新
     （离屏渲染实测 ~60ms），其间量到的是中间态，连线与卡片当场错位。
     判据 = 层自有宽（rect ÷ zoom）回到基准宽（两者在同一趟布局里生效）；
     最多等 ~160ms 就照画，绝不死等。 */
  if (dfgBaseW.value && Math.abs(rr.width / (z * pageZoom) - dfgBaseW.value) > 1 && attempt < 8) {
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
  const svgEl = root.querySelector<SVGSVGElement>('.dfg-edges')
  const sr = svgEl ? svgEl.getBoundingClientRect() : rr
  pipeW.value = sr.width / z
  pipeH.value = sr.height / z
  const map = new Map<string, DOMRect>()
  const slotMap = new Map<string, string>()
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
    const card = el.closest<HTMLElement>('[data-card-key]')
    if (card) slotMap.set(id, card.getAttribute('data-card-key') || '')
  }
  for (const el of root.querySelectorAll<HTMLElement>('[data-gate-anchor]')) {
    const id = `gate|${el.getAttribute('data-gate-anchor')}`
    map.set(id, rect(el.getBoundingClientRect()))
    const card = el.closest<HTMLElement>('[data-card-key]')
    if (card) slotMap.set(id, card.getAttribute('data-card-key') || '')
  }
  const groupMap = new Map<string, DOMRect>()
  for (const el of root.querySelectorAll<HTMLElement>('[data-group-key]')) {
    groupMap.set(`group|${el.getAttribute('data-group-key') || ''}`, rect(el.getBoundingClientRect()))
  }
  nodeRects.value = map
  slotCard = slotMap
  cardRects = cardMap
  groupRects = groupMap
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
  for (const c of flow.value?.exit || []) visibleFields.add(c.fieldId)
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

function cardLabelOf(key: string) {
  const f = flow.value
  if (!f) return key
  if (key === '__entry__') return f.entryFrom?.stageName ? `入口·${f.entryFrom.stageName}` : '上游'
  if (key === '__exit__') return '出口'
  const s = flowSteps.value.find((x) => x.agentId === key)
  return s ? s.name.replace(/ Skill$/, '') : key
}

function renderEdges() {
  const f = flow.value
  /* 折叠分组后叶子芯片可能一个都没渲染（默认态只剩组头），nodeRects 为空；
     此时组级连线仍然成立，不能按「没有芯片」提前退出。 */
  if (!f || (!nodeRects.value.size && !groupRects.size)) return
  // 走廊：所有卡同宽同右缘，busX 在卡片右缘与管道右缘之间（lane 分散防叠）
  const outs: EdgeGeom[] = []
  const farAgg = new Map<string, Map<string, 'out' | 'in'>>()
  /* 卡片 → 每行最右芯片的右缘（行 = 芯片纵向中心，±4px 容差）。
     宽卡里同一行并排两三枚芯片，源锚点取行内最右那枚才能贴着字段又不横穿邻居。 */
  const rowsByCard = new Map<string, Array<{ cy: number; right: number }>>()
  for (const [key, r] of nodeRects.value) {
    const card = slotCard.get(key)
    if (!card) continue
    const row = rowsByCard.get(card) || []
    row.push({ cy: r.top + r.height / 2, right: r.right })
    rowsByCard.set(card, row)
  }
  const rowRightOf = (card: string, cy: number) => {
    let best = 0
    for (const r of rowsByCard.get(card) || []) if (Math.abs(r.cy - cy) <= 4 && r.right > best) best = r.right
    return best || null
  }
  let lane = 0
  /** 组级连线去重：折叠后同族多个字段共享一对组锚点，只画一根 */
  const seenGroupPairs = new Set<string>()
  for (const e of edgeSet.value) {
    const family = familyOf(e.fieldId)
    const srcRole: 'entry' | 'out' = e.kind === 'entry' ? 'entry' : 'out'
    let dstRole: 'in' | 'gate' | 'exit' = e.kind === 'exit' ? 'exit' : 'in'
    const srcCardKey = srcRole === 'entry'
      ? '__entry__'
      : (chipOutCard.value.get(e.from) || chipAgent.value.get(e.from) || '')
    let dstCardKey = dstRole === 'exit'
      ? '__exit__'
      : (e.kind === 'internal' && e.toAgent
        ? e.toAgent
        : (chipInCard.value.get(e.to) || chipAgent.value.get(e.to) || ''))
    if (e.kind === 'entry') { dstRole = 'gate'; dstCardKey = f.agentId }

    /* 叶子芯片可能因分组折叠不在 DOM 里：回退到同卡、同角色、同数据族的组头。
       两条锚点统一返回 rect + 稳定 key（组级连线按 key 去重）。 */
    const anchorOf = (role: 'entry' | 'out' | 'in' | 'gate' | 'exit', chipId: string, cardKey: string) => {
      const chip = rectOf(role, chipId)
      if (chip) return { rect: chip, key: `chip|${role}|${chipId}`, group: false }
      const group = groupRects.get(`group|${cardKey}|${role}|${family}`)
      return group ? { rect: group, key: `group|${cardKey}|${role}|${family}`, group: true } : null
    }
    const src = anchorOf(srcRole, e.from, srcCardKey)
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
    if (quiet) {
      const pair = `${src.key}→${dst.key}`
      if (seenGroupPairs.has(pair)) continue
      seenGroupPairs.add(pair)
    }
    const srcChip = src.rect
    const dstChip = dst.rect
    /* 锚点与走线按「两卡是不是同一列」分派（2026-10-13 三段并列后新增）：
       - 同列（本阶段列内部的步骤间/闸口→步骤）：源右缘 → 列右走廊竖走 → 目标右缘（原 Bus 折线）
       - 跨列（上游→本阶段 / 本阶段→下游）：源右缘 → 目标左缘的水平三次贝塞尔（与总览画布同一语汇）。
         目的卡锚点在左缘，箭头随之朝右（指向卡内）。
       列归属直接从实测 rect 推：同列卡片 left 相同；无需新加 data 属性，窄档折回单列时自动全部走同列分支。 */
    const sameCol = Math.abs(srcCard.left - dstCard.left) < 2
    const dstIsRight = dstCard.left > srcCard.left + 2
    const dstAnchorLeft = !sameCol && dstIsRight
    const y1 = clamp(srcChip.top + srcChip.height / 2, srcCard.top + 4, srcCard.bottom - 4)
    /* 源的锚点也贴回字段：同一行里排在最右的那枚芯片的右缘 +3。
       整卡取卡片右缘时，宽卡（同一行并排两三枚芯片）的点会落在离字段很远的空白里，
       同样读成「没连上」。只取行内最右芯片，横线才不会从同排其它芯片身上穿过去；
       同列仍走右侧走廊，锚点保持卡片右缘（busX 依赖它，挪进来会插进卡内）。
       组级锚点本身已是一行，不再按行内芯片取右缘。 */
    const rowRight = sameCol || src.group ? null : rowRightOf(srcCardKey, srcChip.top + srcChip.height / 2)
    /* 跨列的组级线从组行右缘出发（而不是卡片右缘），线才像从「数据包」长出来；
       同列仍走右侧走廊，锚点保持卡片右缘。 */
    const x1 = !sameCol && src.group
      ? Math.min(srcCard.right, srcChip.right + 3)
      : rowRight ? Math.min(srcCard.right, rowRight + 3) : srcCard.right
    /* 跨列箭头落在目标芯片的左缘，而不是卡片边界：卡片内边距 20–30px，锚在边界上箭头
       就悬在留白里，看着像没连到字段（2026-11-10 用户「位置对不上」）。
       同列走右侧走廊，本来就贴着卡片右缘进出，仍以卡片右缘为锚——改到芯片会在卡内横穿
       同排的其它芯片（窄档折回单列时整卡都是芯片）。 */
    const x2 = dstAnchorLeft ? dstChip.left - 3 : dstCard.right
    const y2 = clamp(dstChip.top + dstChip.height / 2, dstCard.top + 4, dstCard.bottom - 4)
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
    const dimmed = (!!focusId.value || !!familyFocus.value || !!hoverChip.value || !!hoverFamily.value || !!hoverCard.value)
      && !linked && !cardHit && !famHover && hoverChip.value !== e.from
    const spanY = Math.abs(y2 - y1)
    /* far 只对同列成立：跨列边线是横向贝塞尔（永远贴着走廊横向走，不沿卡片栈竖排），
       不该被「纵向跨度大」降级成端口徽标——那是把「交给下游」这条主线藏起来。 */
    const mode: EdgeMode = sameCol && spanY > FAR_SPAN ? 'far' : 'near'
    /* 默认 35% 透明度（2026-12-05 第四轮）：族色藏在半透明后面——
       一屏十几条线时能看出「这一束是同一族」，又不至于抢过卡片本身。
       悬停 / 聚焦那条链路时提到 100%，其余压到 12%：交互反馈才是「给满颜色」的时刻。
       组级（折叠态）连线也用族色，只是再淡一档（0.28）：它代表一束字段而非单条，
       灰化会让整块画布重新变回黑白线框——那正是这一轮要修掉的问题。 */
    const baseOp = edgeFaded.value ? (quiet ? 0.28 : 0.35) : 0
    const op = highlight ? 1 : dimmed ? 0.12 : baseOp
    const dotOp = highlight ? 1 : dimmed ? 0.15 : edgeFaded.value ? (quiet ? 0.6 : 0.55) : 0.3
    if (mode === 'far') {
      // 不画线：登记端口徽标（双向：源卡「下游」，目标卡「上游」）
      if (!farAgg.has(srcCardKey)) farAgg.set(srcCardKey, new Map())
      farAgg.get(srcCardKey)!.set(dstCardKey, 'out')
      if (!farAgg.has(dstCardKey)) farAgg.set(dstCardKey, new Map())
      farAgg.get(dstCardKey)!.set(srcCardKey, 'in')
      continue
    }
    let d: string
    if (!sameCol) {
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
      // Bus 正交折线：卡右缘 → 走廊竖走 → 目标卡右缘，Q 圆角
      const busX = x1 + 40 - laneOf(lane++) * 9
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
      x1, y1, x2, y2,
      arrow: dstAnchorLeft
        ? `M ${x2 - 7} ${y2 - 4.2} L ${x2} ${y2} L ${x2 - 7} ${y2 + 4.2} Z`
        : `M ${x2 + 7} ${y2 - 4.2} L ${x2} ${y2} L ${x2 + 7} ${y2 + 4.2} Z`,
      op,
      dotOp,
      highlight,
      dimmed,
      quiet,
      mode,
      fieldId: e.fieldId, from: e.from, to: e.to,
    })
  }
  // far 徽标聚合（同 peer 多字段计一次）
  const farOut: Record<string, Array<{ dir: 'out' | 'in'; count: number; peer: string; peerLabel: string }>> = {}
  for (const [key, peers] of farAgg) {
    farOut[key] = []
    for (const [peer, dir] of peers) {
      farOut[key].push({ dir, count: 1, peer, peerLabel: cardLabelOf(peer) })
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
    measure()
  }
  measureRaf = requestAnimationFrame(run)
  // rAF 在后台标签页 / 嵌入式浏览器视口会被饿死（连线几何停更不恢复），
  // 兜底定时器保证重测终会执行；两者竞争，先到先跑
  measureTimer = window.setTimeout(run, 120)
}

let resizeObserver: ResizeObserver | null = null
onMounted(() => {
  sampleDfgBaseW()
  scheduleMeasure()
  resizeObserver = new ResizeObserver(() => {
    sampleDfgBaseW()
    scheduleMeasure()
  })
  // 观察**视口**（缩放/宽度来源）与**内容层**（卡片增高/展开/折行后连线基准也得跟着变；
  // 只盯视口时，字体晚加载、设备像素比不同带来的布局位移不会触发重测，连线就停在旧位置）
  if (viewRef.value) resizeObserver.observe(viewRef.value)
  if (pipeRef.value) resizeObserver.observe(pipeRef.value)
  window.addEventListener('resize', scheduleMeasure)
})
onBeforeUnmount(() => {
  cancelAnimationFrame(measureRaf)
  window.clearTimeout(measureTimer)
  resizeObserver?.disconnect()
  window.removeEventListener('resize', scheduleMeasure)
})
watch(flowSteps, scheduleMeasure, { deep: true })
watch(edgeSet, scheduleMeasure)
watch(showHidden, scheduleMeasure)
watch(showSidecars, scheduleMeasure)
watch(focusId, scheduleMeasure)
watch(hoverFamily, () => { if (nodeRects.value.size || groupRects.size) renderEdges() })
watch(hoverCard, () => { if (nodeRects.value.size || groupRects.size) renderEdges() })
watch(() => flow.value?.stageId, () => {
  showSidecars.value = shouldDefaultShowSidecars(flow.value)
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

function openField(c: FlowChip) {
  selected.value = c
  focusId.value = c.id
}
const selectedConstraints = computed(() => extractFieldConstraints(selected.value?.description))
function roleHint(role: string): string {
  if (!role) return ''
  const meta = detailByStage.value[active.value]?.promptRoleMeta
  return meta?.find((m) => m.id === role)?.hint || ''
}
useEscape(() => !!selected.value, () => { selected.value = null })
/* 遮罩关闭守卫（useMaskClose：按下与松开都落在遮罩上才关）：防在抽屉内选中/拖动文本、
   或从画布拖选字段到遮罩松手时误关（同 GoalConversations/OpsContent 接法） */
const maskRef = ref<HTMLElement | null>(null)
useMaskClose(maskRef, () => { selected.value = null })
/* 模态覆盖层语义（审核 #95）：此前抽屉只有 role=dialog，焦点不进抽屉、Tab 可一路走到
   底层 130+ 芯片、背景可滚、无 aria-modal、关闭不回焦。useOverlay 一次收口
   （锁滚 + aria-modal + 聚焦面板 + Tab 陷阱 + 关闭回焦），与 FieldRoutingTable 弹窗同款。 */
const drawerPanelRef = ref<HTMLElement | null>(null)
const drawerOpen = computed(() => !!selected.value)
useOverlay(drawerOpen, drawerPanelRef)

/** 旅程摘要：谁产出 / 谁消费 / 交给谁 */
function producersOf(c: FlowChip): string[] {
  if (c.agentId) return [c.agentId.replace(/^skill:/, '')]
  return []
}
function journeyOf(part: 'producer' | 'consumers' | 'handoff'): string[] | string {
  const c = selected.value
  if (!c) return part === 'consumers' ? [] : ''
  if (part === 'producer') {
    const stage = stageOfChip(c.agentId)
    return stage ? `${producersOf(c)[0]}（${stageNameOf(stage)}）` : producersOf(c)[0]
  }
  if (part === 'consumers') {
    const out: string[] = []
    for (const s of flowSteps.value) {
      if (s.inputChips.some((x) => x.fieldId === c.fieldId)) out.push(s.name.replace(/ Skill$/, ''))
    }
    return out
  }
  if (c.handoffTargets.length) {
    /* 阶段去向写中文（2026-11-02 评审）：与「字段路由」的移交行同一套标识——
       阶段原值 teaching 混在 skill:xxx / agent 之间，读不出这是「交给教学阶段」 */
    return c.handoffTargets
      .map((t) => (STAGE_ORDER.includes(t as (typeof STAGE_ORDER)[number]) ? `${stageNameOf(t)}阶段` : t))
      .join(' / ')
  }
  return c.accumulate ? '学习者状态（累积）' : '对话终点（不转交）'
}
function journeyHint() {
  const c = selected.value
  if (!c) return ''
  const consumers = (journeyOf('consumers') as string[]).filter(Boolean)
  if (consumers.length) return `同名字段在图中以轨道线相连：产出后流转到 ${consumers.join('、')} 继续使用。`
  if (flow.value?.exit.some((x) => x.fieldId === c.fieldId)) return `该字段已汇总到汇入出口，整体移交下一阶段。`
  if (c.accumulate) return '该字段不向下游移交，累积进学习者状态（画像/上下文）。'
  return '该字段为阶段内信息，不参与跨阶段流转。'
}
function stageOfChip(agentId: string): string | null {
  for (const sid of STAGE_ORDER) {
    const d = detailByStage.value[sid]
    if (d?.agents.some((a) => a.agentId === agentId)) return sid
  }
  return null
}

/** 字段定位（复制给 AI）：编排文件路径 + 字段在 YAML 里的位置 + 当前契约。 */
function locatorFile(): string {
  const c = selected.value
  if (!c) return ''
  const stage = stageOfChip(c.agentId) || active.value
  return `prompts/orchestration/${stage}.yaml`
}
function locatorText(): string {
  const c = selected.value
  if (!c) return ''
  const stage = stageOfChip(c.agentId) || active.value
  const persistKey = c.persistKey || c.fieldId
  return [
    `# 文件：prompts/orchestration/${stage}.yaml`,
    `# 字段声明：fields[fieldId=${c.fieldId}]`,
    `# 路由行：routings[agentId=${c.agentId}, fieldId=${c.fieldId}]`,
    `# 产出方：${c.agentId}`,
    `# 可见性：${c.render}`,
    `# 移交：${c.handoffTargets.length ? c.handoffTargets.join(', ') : '（空）'}`,
    `# 内部：${c.internal}`,
    `# 累积：${c.accumulate}`,
    `# 存储：${persistKey}`,
    c.pathInRawOutput ? `# 抽取路径：${c.pathInRawOutput}` : '',
    c.notes ? `# 备注：${c.notes}` : ''
  ].filter(Boolean).join('\n')
}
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
async function copyLocator() {
  const text = locatorText()
  if (!text) return
  let ok = false
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      ok = true
    }
  } catch {
    ok = false
  }
  if (!ok) ok = legacyCopy(text)
  if (ok) toast.success('已复制字段定位（含文件、字段与契约）')
  else toast.error('复制失败，请手动复制字段路径')
}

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
  /* 折叠分组的静默底线：浅灰轨道色（走 --mk-line，暗色档自动提亮） */
  --dfg-edge-quiet: var(--mk-line);
}
/* 数据族的族色恢复（2026-12-05 第四轮）：上一轮用 !important 把 --hz 压成 muted，
   连小圆点都涂灰了。现在族色回归——它是「这个字段属于哪一族」的唯一视觉线索，
   十几组平铺时全靠色点分块。芯片与分组背景仍是中性，只有：
     · 组头/芯片前缀的 6px 色点
     · 连线贝塞尔曲线的 35% 同源色（见下方 edge 渲染）
   这两处承担颜色，其余保持中性。 */
.dfg :deep(.dfg-group__dot),
.dfg :deep(.dfg-chip__dot) {
  background: var(--hz, var(--mk-faint)) !important;
}
/* 悬停 / 聚焦点亮当前链路：族色提到满饱和（唯一「给满」的时刻） */
.dfg :deep(.dfg-group.is-on .dfg-group__head),
.dfg :deep(.dfg-chip.is-focused) {
  --hz: var(--mk-blue) !important;
}
.dfg-frame {
  border: 1px solid var(--mk-line);
  border-radius: 12px;
  background: var(--mk-graph-canvas);
  overflow: hidden;
  box-shadow: none;
  /* 画布工作台吃满面板：宽屏下空白页比内容高度更浪费，点阵底铺满整屏才像「工作台」。 */
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
/* frame 内吸顶元素：工具条 / 跨阶段血缘条，不参与高度压缩 */
.dfg-toolbar,
.dfg-lineage { flex: none; }
.dfg-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
  padding: 8px 14px;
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

.dfg-toolbar__controls { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.dfg-search { position: relative; display: inline-flex; align-items: center; }
.dfg-search__input {
  width: 200px;
  padding: 5px 26px 5px 10px;
  border: 1px solid var(--mk-line); border-radius: var(--mk-radius-sm);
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
.dfg-switch { display: inline-flex; align-items: center; gap: 5px; font-size: var(--mk-fs-micro); color: var(--mk-muted); cursor: pointer; }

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
  padding: 26px 28px 32px;
  /* 三段并列的排布在 .dfg-cols；本层只管内边距 + 定位（SVG/量测都以本层为基准） */
  transition: opacity 0.15s ease;
  /* flex:none 必给：视口已是 flex，默认 flex-shrink:1 会为塞进视口而压缩内容层，
     放大（zoom>1）就压不出滚动条、缩没 */
  flex: none;
  margin: 0 auto;
}
/* 三段并列：上游 | 本阶段 | 下游（2026-10-13 用户：核心是让运营可视化看到配合关系）。
   列间距 96 = 连线走廊（同列 Bus 与跨列贝塞尔都走这里，busX 最远到卡右缘 +40）。
   整组居中：宽视口下三列未必铺满，居中后左右留白对称（内容仍可压缩，不会顶出滚动条）。 */
.dfg-cols { display: flex; align-items: flex-start; justify-content: stretch; gap: clamp(28px, 4vw, 96px); width: 100%; }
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
.dfg-col--up > .dfg-col__head,
.dfg-col--down > .dfg-col__head {
  margin-bottom: -4px;
  padding-left: 2px;
}
.dfg-steps {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
}
.dfg-steps.is-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px 14px;
  align-items: start;
}
.dfg-steps.is-grid > .dfg-step.is-wide,
.dfg-steps.is-grid > .dfg-sidecar-sep {
  grid-column: 1 / -1;
}
.dfg-steps.is-standalone {
  max-width: 1120px;
  width: 100%;
  margin: 0 auto;
}
.dfg-sidecar-sep {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 6px;
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  color: var(--mk-faint);
}
.dfg-sidecar-sep::before,
.dfg-sidecar-sep::after {
  content: '';
  flex: 1;
  height: 1px;
  background: var(--mk-line);
}
/* 三段并列吃满画布：宽屏下不再把内容缩在 720px 阅读栏里居中，左右两列各给一档宽度，
   本阶段列吃剩余空间。内容多于视口时仍由 .dfg-view 滚动。 */
.dfg-col--up, .dfg-col--down { flex: 0 1 clamp(260px, 22vw, 400px); }
.dfg-col--main { flex: 1 1 auto; max-width: none; }
/* 总览风格主区框（对齐 Orchestrator .orch-zone--core）：浮顶药丸标题 + 细描边 */
.dfg-col--main {
  position: relative;
  padding: 22px 18px 18px;
  border-radius: 16px;
  border: 1px solid color-mix(in srgb, var(--mk-role-trunk) 26%, var(--mk-line));
  background: color-mix(in srgb, var(--mk-surface) 38%, transparent);
}
.dfg-col--main > .dfg-col__head {
  position: absolute;
  top: -11px;
  left: 16px;
  padding: 1px 10px;
  border-radius: 999px;
  border: 1px solid color-mix(in srgb, var(--mk-role-trunk) 35%, var(--mk-line));
  background: var(--mk-surface);
  color: var(--mk-muted);
  gap: 8px;
}
/* 收窄档折回单列栈（= 改动前的形态）：列容器退场，卡片直接按 DOM 序排进单列，
   走廊回到右侧内边距 84。连线无需分档——renderEdges 按「是不是同一列」自适配。
   用**容器查询**而不是媒体查询：本布局的可用宽度取决于面板（侧栏展开/折叠差 220px），
   视口断点会在 1280 视口下把三列压成 231px 宽还不折（实测）。容器 = .dfg-view，
   容器尺寸取的是未缩放的视口宽，所以滚轮缩放不影响这条断点。 */
@container (max-width: 1100px) {
  .dfg-pipe { padding-right: 84px; }
  .dfg-cols { flex-direction: column; gap: 14px; align-items: stretch; }
  .dfg-col { display: contents; }
  .dfg-col--main > .dfg-col__head { position: static; align-self: flex-start; margin-bottom: -4px; }
  .dfg-steps.is-grid { grid-template-columns: 1fr; }
  /* 折成单列后不再保留 720px 阅读栏：卡片吃满画布，右侧不再挂一整块空白 */
  .dfg-step, .dfg-gate { width: 100%; }
  .dfg-gate-anchor { width: 100%; }
}
.dfg-pipe.is-dimmed { opacity: 1; }
/* 缩放读数（工具栏右端）：定宽 + 等宽数字，比例变化时按钮与左邻元素不跳 */
.dfg-zoom__val { min-width: 56px; font-variant-numeric: tabular-nums; }
.dfg-edges {
  position: absolute; inset: 0; width: 100%; height: 100%;
  pointer-events: none; z-index: 3;
  /* 同 .orch-odg-svg：别让 main.css 的全局 max-width:100% 把连线层按容器宽度等比缩放 */
  max-width: none;
}

/* 常驻缓动流光（2026-12-05 第五轮）：此前只有悬停那条链路会流动，静止时整块画布
   看着像一张死图。现在所有连线都挂一层极慢的虚线流动（3.2s 匀速），
   悬停时换成更密更快的节奏——读者不用读字也能看出「数据在往右走」。
   默认透明度只有 0.28–0.35（族色藏在半透明后），所以这点流动不会吵。 */
.dfg-edges path:not(.dfg-edges__tip) {
  stroke-dasharray: 3 6;
  animation: dfg-drift 3.2s linear infinite;
}
@keyframes dfg-drift { to { stroke-dashoffset: -18; } }
.dfg-edges path.is-hot { stroke-dasharray: 5 4; animation: dfg-flow 0.9s linear infinite; }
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
  border-radius: var(--mk-radius-lg);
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
  border-radius: var(--mk-radius-sm); color: var(--mk-graph-on-accent); font-size: var(--mk-fs-micro); font-weight: 800; flex-shrink: 0;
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
.dfg-gate__jump { color: var(--mk-faint); }
.dfg-gate__src:hover .dfg-gate__jump { color: var(--mk-blue-text); }
.dfg-gate__count {
  flex-shrink: 0; font-size: var(--mk-fs-micro); font-weight: 800; color: var(--mk-muted);
  background: var(--mk-graph-badge-bg); padding: 2px 9px; border-radius: var(--mk-radius-xs); font-variant-numeric: tabular-nums;
}
.dfg-gate .dfg-groups { margin-top: 9px; }

/* 步骤卡（对齐总览 .orch-node--trunk：炭灰底 + 顶边 2px 主干色） */
.dfg-step {
  position: relative; z-index: 2;
  border: 1px solid var(--mk-line);
  border-top: 2px solid var(--mk-role-trunk);
  border-radius: var(--mk-radius-lg);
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
.dfg-step--bare {
  border: 1px dashed var(--mk-line);
  border-top: 2px solid var(--mk-muted);
  background: var(--mk-surface);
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
  display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
  padding: 11px 14px 9px;
  background: var(--mk-surface);
  border-bottom: 1px solid var(--mk-line);
}
.dfg-step--bare .dfg-step__head { border-bottom: 0; padding: 9px 12px 6px; }
.dfg-step--bare .dfg-step__summary { padding: 0 12px 9px; line-height: 1.5; }
.dfg-step__idx {
  width: 21px; height: 21px; display: inline-flex; align-items: center; justify-content: center;
  /* 序号方对齐原型 .odg-col__no（软底 + 彩色字，非实心块）：--hz 软底 12% + 同色相深档字，
     与下方 .dfg-step__badge--gate 同一混色；原实心 --hz + 白字在浅色 --hz（青 #0d9488）仅 3.74:1 */
  border-radius: var(--mk-radius-sm);
  background: color-mix(in srgb, var(--hz) 12%, var(--mk-graph-node-bg));
  color: color-mix(in srgb, var(--hz) 75%, var(--mk-ink));
  font-size: var(--mk-fs-micro); font-weight: 800; flex-shrink: 0;
}
.dfg-step--gate .dfg-step__idx { border-radius: 50%; }
.dfg-step__name { font-size: var(--mk-fs-body); font-weight: 800; color: var(--mk-ink); }
/* 卡题可点（进 Skill 详情）：蓝字 = 可交互，其余排版与相邻纯文本卡题一致 */
.dfg-step__name--link {
  padding: 0; border: 0; background: none; font-family: inherit; line-height: inherit;
  color: var(--mk-blue-text); cursor: pointer; text-align: left;
}
.dfg-step__name--link:hover { text-decoration: underline; }
.dfg-step__badge {
  padding: 1px 7px; border-radius: var(--mk-radius-xs); background: var(--mk-graph-badge-bg); color: var(--mk-muted);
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
/* 触发/循环条件不再截断（2026-11-02 评审）：原 max-width:220px + 省略号把「触发：when goal
   handoff received」（实测 235px）裁成「…rec…」，全文只在 title 里，截图与走查都读不到。
   改整行折行：卡头本就 flex-wrap，条件独占一行时不会把 Skill id 挤到省略号。
   2026-12-05 第二轮：亮琥珀底 + 琥珀字是整块画布里最扎眼的一族，改成中性灰
   ——它是「这一步什么时候跑」的说明，不是告警。 */
/* 触发/循环条件不再截断（2026-11-02 评审）：原 max-width:220px + 省略号把「触发：when goal
   handoff received」（实测 235px）裁成「…rec…」，全文只在 title 里，截图与走查都读不到。
   改整行折行：卡头本就 flex-wrap，条件独占一行时不会把 Skill id 挤到省略号。
   2026-12-05 第四轮：上一轮把它压成中性灰，丢掉了「这是执行条件」的语义。
   现在回到柔琥珀——但不是原先那个亮底亮字：10% 透明底 + 22% 透明边 + 琥珀字，
   跟上下文的中性卡面对得上，也不会跳出来抢注意力。这是全页唯一的琥珀用途。 */
.dfg-step__cond {
  flex-shrink: 0; font-size: var(--mk-fs-micro); font-weight: 600;
  color: var(--mk-muted);
  background: var(--mk-surface-2);
  border: 1px solid var(--mk-line);
  border-radius: var(--mk-radius-sm);
  padding: 0 7px;
  max-width: 100%; overflow-wrap: anywhere;
}
.dfg-step__role { font-size: var(--mk-fs-micro); font-weight: 700; color: var(--mk-faint); }
.dfg-step__stage {
  flex-shrink: 0; font-size: var(--mk-fs-micro); font-weight: 700; color: var(--mk-blue-text);
  cursor: pointer; background: var(--mk-blue-bg); border-radius: 6px; padding: 1px 7px;
  border: 0; margin: 0; font-family: inherit; line-height: inherit; appearance: none;
}
.dfg-step__stage:hover { background: var(--mk-graph-stage-hover-bg); }
.dfg-step__count { flex-shrink: 0; font-size: var(--mk-fs-micro); font-weight: 700; color: var(--mk-faint); font-variant-numeric: tabular-nums; }
.dfg-step__body { padding: 11px 14px 13px; display: grid; gap: 9px; }

.dfg-step__rows { display: grid; gap: 7px; }
.dfg-step__row { display: flex; align-items: flex-start; gap: 8px; min-width: 0; }
.dfg-step__rowlabel {
  flex-shrink: 0; margin-top: 3px; min-width: 36px; text-align: center;
  padding: 2px 6px;
  border-radius: var(--mk-radius-xs);
  background: var(--mk-graph-badge-bg);
  font-size: var(--mk-fs-micro); font-weight: 800; color: var(--mk-faint); letter-spacing: 0.04em;
}

/* 字段分组（2026-12-02）：芯片与分组行的视觉随模板迁入 FlowChipGroups.vue
   （Vue scoped 不穿透子组件）；父组件只保留分组根与闸口锚点的布局。
   闸口锚点必须留在父级 DOM：entry 边仍以 gate|<agentId> 量测。 */
.dfg-gate-anchor { min-width: 0; width: 100%; }
.dfg-gate .dfg-groups { margin-top: 9px; }
.dfg-step__row > .dfg-groups { flex: 1; }

/* 数据族筛选（2026-12-06）：从「常驻一排族名+计数」收成单枚开关 + 浮层。
   画布底边不再被 7–12 段文字占满，族名只在需要筛选时展开。 */
.dfg-legend {
  position: relative;
  align-self: flex-start;
  margin-top: 10px;
}
.dfg-legend.is-dimmed { opacity: 0.6; }
.dfg-legend__summary {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 10px;
  border: 1px solid var(--mk-line);
  border-radius: var(--mk-radius-xl);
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
  border-radius: var(--mk-radius-xl);
  background: var(--mk-surface);
  box-shadow: var(--mk-shadow-pop);
}
.dfg-legend__item {
  display: inline-flex; align-items: center; gap: 5px;
  padding: 2px 8px; border-radius: var(--mk-radius-sm);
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
.dfg-drawer { background: var(--mk-graph-canvas); }
/* 内衬 / 纵向滚动 / min-width 由共享 mk-drawer__body 提供，这里只保留栅格排布 */
.dfg-drawer__body { display: grid; gap: 16px; align-content: start; }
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
.dfg-dl__family { width: 10px; height: 10px; border-radius: var(--mk-radius-xs); display: inline-block; }

/* 区块（原型 section = 区块头 + 内容；原 .dfg-flow 虚线自绘框并入此文法） */
.dfg-section { display: grid; gap: 8px; }
.dfg-flow__list { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.dfg-flow__chip { padding: 2px 9px; border-radius: var(--mk-radius-sm); background: var(--mk-blue); color: var(--mk-graph-on-accent); font-size: var(--mk-fs-micro); font-weight: 700; }
.dfg-flow__chip--soft { background: var(--mk-graph-flow-soft-bg); color: var(--mk-accent-deep); }
.dfg-flow__chip--out { background: var(--mk-graph-flow-out); }
.dfg-flow__arrow { color: var(--mk-blue-text); font-weight: 800; }
.dfg-flow__hint { margin: 0; font-size: var(--mk-fs-micro); color: var(--mk-muted); line-height: 1.5; }

/* 代码定位折叠块（2026-12-05 走查 Request D）：改契约的人需要它，读字段的人不需要一进门
   就撞上文件路径。默认收起，标题自带一句「改契约时用」说明它是给谁用的。 */
.dfg-locator {
  border: 1px solid var(--mk-line);
  border-radius: var(--mk-radius-md);
  background: color-mix(in srgb, var(--mk-line) 22%, transparent);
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
  border-radius: var(--mk-radius-sm);
  border: 1px solid var(--mk-line);
  background: var(--mk-surface-2);
  font-size: var(--mk-fs-micro);
  color: var(--mk-ink);
}

/* 只读说明（原型 .note 语气：浅底、muted、微字号） */
.dfg-note { margin: 0; padding: 10px 12px; border-radius: var(--mk-radius-xl); background: var(--mk-surface-3); color: var(--mk-muted); font-size: var(--mk-fs-micro); line-height: 1.6; }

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
  /* 暗色下 --mk-ink 翻转为浅色，上面的加深混色会反向；回退实心 --hz 维持走查前表现（本次走查范围为浅色卡面） */
  .dfg-gate__icon { background: var(--hz); }
  .dfg-gate__title strong { color: var(--mk-graph-node-ink); }
  .dfg-gate__src { color: var(--mk-graph-node-ink); }
  .dfg-gate__count { background: var(--mk-graph-badge-bg); color: var(--mk-muted); }
  .dfg-step { background: var(--mk-graph-canvas); border-color: color-mix(in srgb, var(--hz) 20%, var(--mk-line)); }
  .dfg-step--gate { background: var(--mk-graph-canvas); }
  .dfg-step--bare { background: var(--mk-graph-canvas-2); }
  .dfg-step--bare.is-unresolved { border-color: color-mix(in srgb, var(--mk-amber) 45%, var(--mk-line)); }
  .dfg-step--bare.is-orphan { border-color: color-mix(in srgb, var(--mk-amber) 32%, var(--mk-line)); background: var(--mk-graph-inset); }
  .dfg-step--bare.is-orphan .dfg-step__badge--warn { background: color-mix(in srgb, var(--mk-amber) 18%, var(--mk-surface)); }
  .dfg-step__head { background: var(--mk-graph-canvas); border-bottom-color: color-mix(in srgb, var(--hz) 12%, var(--mk-graph-line)); }
  .dfg-step__name { color: var(--mk-graph-node-ink); }
  .dfg-step__badge { background: var(--mk-graph-badge-bg); color: var(--mk-muted); }
  .dfg-step__badge--gate { background: color-mix(in srgb, var(--hz) 22%, var(--mk-surface)); color: var(--mk-graph-blue-ink); }
  .dfg-step__badge--svc { background: var(--mk-graph-tag-bg); color: var(--mk-muted); }
  .dfg-step__badge--cross { background: var(--mk-graph-flag-purple-bg); color: var(--mk-graph-accent-purple-ink); }
  .dfg-step__badge--warn { background: var(--mk-amber-bg); color: var(--mk-graph-warn-ink); }
  /* 触发/循环：暗色档跟着浅色档走柔琥珀（10–12% 透明底 + 24% 透明边）。
     上一轮这里被改成中性灰，条件胶囊与普通徽章长得一样，读者分不出「什么时候跑」。 */
  .dfg-step__cond {
    background: var(--mk-role-trigger-bg);
    border-color: var(--mk-role-trigger-line);
    color: var(--mk-role-trigger-ink);
  }
  .dfg-step__stage { background: var(--mk-blue-bg); color: var(--mk-graph-blue-ink); }
  .dfg-step__stage:hover { background: var(--mk-graph-stage-hover-bg); color: var(--mk-graph-blue-ink-hover); }
  .dfg-legend { background: var(--mk-graph-canvas); }
  .dfg-legend__item:hover { background: var(--mk-graph-hover-bg); }
  .dfg-legend__item.is-on { background: color-mix(in srgb, var(--mk-blue) 18%, transparent); border-color: color-mix(in srgb, var(--mk-blue) 45%, transparent); color: var(--mk-graph-blue-ink); }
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
</style>
