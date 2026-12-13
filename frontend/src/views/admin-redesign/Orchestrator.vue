<template>
  <div class="mk-page mk-page--fill">
    <!-- 页头（newui/admin pagehead）：页名与侧栏条目一致（2026-10-26 走查：侧栏已改
         「字段流转」——看的是字段在 Skill 间怎么流，不是一张拓扑图；页头却还叫「编排图」）。
         2026-10-04 状态条退役，读数迁页首 KPI 带；2026-10-12 按用户走查再收一层：
         三张纯读数卡撤（阶段/Skill 进总览卡头 meta），无警时页头直接接页签（详见下方告警条注释） -->
    <!-- 2026-11-12 用户走查：页名下方不允许出现解释文案。2026-11-11 加的那行自述已删，
         页面信息只由页签与卡头承担（阶段分工在总览、逐字段契约在阶段内「字段路由」）。 -->
    <!-- 页头（2026-12-05 统一）：份数/条数这类事实读数归 sub，动作区只留能点的东西。
         此前「编排 N 份 · 定义 M 条」是一枚 12px 灰字挂在动作区里，与总览把「数据截至」
         放 sub、健康中心把「更新于」放 sub 是同一条判例的反面；且它和漂移胶囊互斥，
         有漂移时读数直接消失——事实不该随告警状态蒸发。 -->
    <MkPageHead title="字段流转" :sub="defsNote" :hint="defsNoteTitle">
      <!-- 正常态安静：真检测到文件 ↔ 线上漂移时才亮琥珀胶囊，一跳进健康中心对应检查项。 -->
      <template #actions>
        <button
          v-if="driftCount > 0"
          type="button"
          class="orch-drift-pill"
          :title="`编排文件 / 契约声明与数据库登记有 ${driftCount} 项不一致，可到健康中心查看具体差异`"
          @click="goHealthDrift"
        >{{ driftCount }} 项声明不一致 · 去健康中心</button>
        <!-- 查看编排文件（2026-12-05 收尾第 3 轮）：原挂在数据工具栏右端，与「字段表 | 连线图」
             和统计读数挤在同一行；它跟「怎么看数据」无关，是页面级的只读入口，
             数学上属于页头动作区。原始资料只在阶段页有意义，总览不给。 -->
        <button
          v-if="pane !== 'overview'"
          type="button"
          class="mk-btn mk-btn--sm orch-openfile"
          title="只读查看本阶段编排文件。弹窗内可复制路径。修改请走仓库 / AI 工作流"
          @click="openOrchestrationFile"
        >查看编排文件</button>
      </template>
    </MkPageHead>
    <!-- 页头刷新已撤（2026-10-16 用户走查「这个刷新是不是重了，有一个固定的刷新了」）：
         本页原先另有一颗页头「刷新」，实测与顶栏固定刷新各打一半数据——页头打运行时定义/
         阶段清单/对账，顶栏打拓扑/目录/其余全域，用户按任一颗都会以为整页刷了。
         现全站统一由顶栏那一颗（loadLiveData(true)）驱动：本页自有域 watch(liveRefreshSeq)
         重跑（见下方 watch），不再有第二颗语义重叠的刷新钮。 -->

    <!-- 页级告警已撤（2026-10-12 用户拍板「这个应该放到健康中心」）：拓扑完整性的页级信号
         （未解析步骤 / W4 哈希漂移）统一归健康中心检查项（orchestration-steps / w4-corehash，
         本页删去告警条后不再有 KPI 或告警条；健康中心那两项可深链回本页「字段旅程」）。
         行级证据（交接明细表的「未解析 N / 哈希漂移 N」徽章）2026-10-13 随该表整体删除——
         该表与「字段旅程」页签同源重复，且两处字段数互相打架（7 vs 25）；治理信号现只在健康中心。
         原告警条的实现历史：2026-10-04 状态条退役 → 页首 KPI 带（阶段/Skill/交接 + 两枚红卡）
         → 2026-10-12 三张纯读数卡撤、红卡改行式告警条 → 同日告警整体迁健康中心。 -->

    <!-- 一级页签（2026-10-13 用户拍板；2026-12-02 移除「治理」）：总览 + 五个阶段。
         阶段此前是与页签并排的**第二条**控制条（「阶段选择」胶囊行），一屏两套导航重复；
         现合成一条：阶段升为一级页签，点开即该阶段的「字段旅程」内容，
         「字段路由」降为该阶段内的二级页签（见下方 orch-stage-view）。
         声明漂移 / 变更审计不在本页：前者并回健康中心检查项，后者归审计日志。
         键盘契约（审核 #97）：role=tablist/tab 兑现 roving tabindex + 左右方向键循环切换。 -->
    <div v-if="stages.length || !topoFailure" class="orch-top-bar">
      <div class="tabs orch-top-tabs" role="tablist" aria-label="字段流转视图" @keydown="onTopTabKeydown">
        <button
          id="orch-tab-overview"
          type="button" role="tab" class="tab"
          :aria-selected="pane === 'overview'"
          aria-controls="orch-pane-overview"
          :tabindex="pane === 'overview' ? 0 : -1"
          @click="goOverview"
        >总览</button>
        <button
          v-for="s in stages"
          :key="s.id"
          :id="`orch-tab-${s.id}`"
          type="button" role="tab" class="tab"
          :aria-selected="pane !== 'overview' && active === s.id"
          aria-controls="orch-stage-view"
          :tabindex="pane !== 'overview' && active === s.id ? 0 : -1"
          :title="stageTabTitle(s)"
          @click="selectStageTab(s.id)"
        >{{ stageTabLabel(s) }}<span class="tab__count" :title="`本阶段挂载 ${s.skills.length} 个编排 Skill（名册数，与字段路由的条数不同源）`">{{ s.skills.length }} 个</span></button>
      </div>
    </div>

    <!-- ===== 总览：业务闭环图（2026-12-05 第三次重构）=====
         原先是「缩放的字段流转画布」：五张卡以 goal-agent / path-agent 这类代码模块名做主标题，
         连线挂 understanding / confirmedProposal / subtasks 这类字段名，没有入口、没有闭环、
         旁路孤立。第一次看的人得把每个英文名和字段名在脑子里翻译一遍，才知道这是个
         自适应教学系统。
         现在按业务闭环重画：一行定位 → 学习者入口 → 主干三步（中文职责在前）
         → 横跨底座（学情与记忆，双向闭环）→ 右侧旁路（仿真评测，虚线指回主干）。
         点任一卡进入该阶段的字段旅程；点数据包进入该阶段并聚焦该字段族。 -->
    <div v-if="stages.length" v-show="pane === 'overview'" id="orch-pane-overview" role="tabpanel" aria-labelledby="orch-tab-overview" class="orch-pane orch-overview">
      <!-- 2026-12-05 第六轮：恢复内容高度（不再填充卡）。
           试过三种「吃掉剩余视高」的方案，全部更差：
             ① 页面垂直居中 → 卡片被推到 330px，页签与卡片间裂 186px；
             ② 行间 space-between → 三行各裂 160px，成三块孤岛；
             ③ 走廊行 1fr → 走廊变成 375px 空带，底座悬在底部。
          这张图的信息量就是 ~395px。硬拉只会把结构打散。
           承认「图比视口小」是正常的——上下留白是页面呼吸，不是缺陷。 -->
      <section class="mk-card orch-odg-page">
        <div class="mk-card__head">
          <!-- 卡题 2026-10-05 改名：原「字段数据旅程」与「字段旅程」页签撞车（两处都自称旅程）——
               本卡是五阶段全貌，归属「总览」；单阶段旅程图归「字段旅程」页签 -->
          <h3 class="mk-card__title">管线总览</h3>
          <div class="mk-card__head-right">
            <div class="orch-legend" aria-label="连线图例">
              <span class="orch-legend__item" title="主干移交：阶段之间的主链交付"><i class="orch-legend__line orch-legend__line--trunk" aria-hidden="true"></i>主干</span>
              <span class="orch-legend__item" title="学情闭环：底座向主干反向校准"><i class="orch-legend__line orch-legend__line--base" aria-hidden="true"></i>闭环</span>
              <span class="orch-legend__item" title="仿真注入：虚拟学习者旁路驱动"><i class="orch-legend__line orch-legend__line--bypass" aria-hidden="true"></i>旁路</span>
            </div>
            <span v-if="stages.length" class="mk-card__meta" :title="skillKpiTitle">{{ stages.length }} 阶段 · {{ totalSkills }} 个编排节点</span>
          </div>
        </div>
        <div class="orch-overview-body">
          <div class="orch-canvas">
            <div
              ref="diagramRef"
              class="orch-diagram"
              :class="{ 'is-focus': !!topoHover }"
              @mouseleave="topoHover = ''"
            >
              <!-- 动态测量 SVG 有向连线层 -->
              <svg
                class="orch-svg"
                :viewBox="`0 0 ${Math.max(1, diagramSize.w)} ${Math.max(1, diagramSize.h)}`"
                aria-hidden="true"
              >
                <defs>
                  <marker id="orch-arrow-trunk" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7.5" markerHeight="7.5" orient="auto">
                    <path d="M 0 1 L 10 5 L 0 9 z" style="fill: var(--mk-role-trunk)" />
                  </marker>
                  <marker id="orch-arrow-hot" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7.5" markerHeight="7.5" orient="auto">
                    <path d="M 0 1 L 10 5 L 0 9 z" style="fill: var(--mk-blue)" />
                  </marker>
                  <marker id="orch-arrow-base" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7.5" markerHeight="7.5" orient="auto">
                    <path d="M 0 1 L 10 5 L 0 9 z" style="fill: var(--mk-role-base)" />
                  </marker>
                  <marker id="orch-arrow-bypass" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7.5" markerHeight="7.5" orient="auto">
                    <path d="M 0 1 L 10 5 L 0 9 z" style="fill: var(--mk-role-bypass)" />
                  </marker>
                  <marker id="orch-arrow-start" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7.5" markerHeight="7.5" orient="auto">
                    <path d="M 0 1 L 10 5 L 0 9 z" style="fill: var(--mk-muted)" />
                  </marker>
                </defs>
                <g v-for="e in flowEdges" :key="e.id">
                  <path
                    :d="e.d"
                    fill="none"
                    class="orch-edge"
                    :class="[`orch-edge--${e.kind}`, { 'is-hot': edgeHot(e), 'is-dim': !!topoHover && !edgeHot(e) }]"
                    :marker-end="`url(#${edgeHot(e) ? 'orch-arrow-hot' : `orch-arrow-${e.kind}`})`"
                  />
                  <circle
                    v-if="e.sx != null && e.sy != null"
                    :cx="e.sx"
                    :cy="e.sy"
                    r="3"
                    class="orch-edge-dot"
                    :class="[`orch-edge-dot--${e.kind}`, { 'is-hot': edgeHot(e), 'is-dim': !!topoHover && !edgeHot(e) }]"
                  />
                </g>
              </svg>

              <!-- 纵向/反馈连线微标签 -->
              <span
                v-for="e in labeledEdges"
                :key="`lbl-${e.id}`"
                class="orch-edge-tag"
                :class="[`orch-edge-tag--${e.kind}`, { 'is-dim': !!topoHover && !edgeHot(e) }]"
                :style="{ left: `${e.lx}px`, top: `${e.ly}px` }"
              >{{ e.label }}</span>

              <!-- 第一区：核心学习主干（01 目标澄清 -> 02 路径规划 -> 03 课堂教学） -->
              <section class="orch-zone orch-zone--core" aria-label="核心学习主干">
                <span class="orch-zone__label">核心学习主干</span>
                <div class="orch-tier orch-tier--trunk">
                  <div
                    data-flow-node="start"
                    class="orch-node orch-node--start"
                    :class="{ 'is-hot': topoHot('start') }"
                    @mouseenter="topoHover = 'start'"
                  >
                    <strong class="orch-node__title">学习者</strong>
                    <span class="orch-node__id">发起学习需求</span>
                    <span class="orch-port orch-port--right" aria-hidden="true"></span>
                  </div>

                  <div class="orch-corridor orch-corridor--start" aria-hidden="true"></div>

                  <template v-for="(id, idx) in trunkStageIds" :key="id">
                    <div
                      :data-flow-node="id"
                      class="orch-node orch-node--trunk"
                      :class="{ 'is-hot': topoHot(id) }"
                      @mouseenter="topoHover = id"
                      @click="inspectStage(id)"
                      @dblclick="openStageOverview(id)"
                    >
                      <span class="orch-port orch-port--left" aria-hidden="true"></span>
                      <span v-if="idx < trunkStageIds.length - 1" class="orch-port orch-port--right" aria-hidden="true"></span>
                      <div class="orch-node__head">
                        <span class="orch-node__idx">{{ String(idx + 1).padStart(2, '0') }}</span>
                        <strong class="orch-node__title">{{ TRUNK_COPY[id].title }}</strong>
                        <span class="orch-node__pulse" :class="{ 'is-warn': pulseOf(id).failed > 0 }" :title="pulseTitle(id)">
                          <i v-if="pulseOf(id).failed > 0" class="orch-node__dot" aria-hidden="true"></i>
                          近 {{ stagePulseDays }} 天 {{ pulseOf(id).calls }} 次
                        </span>
                      </div>
                      <span class="orch-node__id mono">{{ id }}-agent</span>
                      <p class="orch-node__duty">{{ TRUNK_COPY[id].duty }}</p>
                      <div class="orch-node__parts">
                        <span v-for="p in stageParts(id)" :key="p" class="orch-node__part mono" :title="stagePartFull(id, p)">{{ p }}</span>
                      </div>
                      <div class="orch-node__foot">
                        <span>{{ agentMetaOf(id) }}</span>
                        <button type="button" class="mk-btn mk-btn--sm orch-node__enter" @click.stop="openStageOverview(id)">进入阶段 →</button>
                      </div>
                    </div>

                    <!-- 主干连线上的可点击移交胶囊 -->
                    <div v-if="idx < trunkStageIds.length - 1" class="orch-corridor">
                      <button
                        type="button"
                        class="orch-edge-pill"
                        :class="{ 'is-hot': topoHot(channelKey(id, idx)) }"
                        :title="handoffFamiliesTitle(id, trunkStageIds[idx + 1])"
                        @mouseenter="topoHover = channelKey(id, idx)"
                        @click="inspectPacket(id, trunkStageIds[idx + 1])"
                      >
                        <strong class="orch-edge-pill__title">{{ EDGE_COPY[`${id}-${trunkStageIds[idx + 1]}`] }}</strong>
                        <span class="orch-edge-pill__meta">
                          <span>移交 {{ handoffTotal(id, trunkStageIds[idx + 1]) }} 字段</span>
                          <span class="orch-edge-pill__dots" aria-hidden="true">
                            <i
                              v-for="f in handoffFamilies(id, trunkStageIds[idx + 1]).slice(0, 4)"
                              :key="f.family"
                              class="orch-edge-pill__dot"
                              :style="{ background: f.hue }"
                            ></i>
                          </span>
                        </span>
                      </button>
                    </div>
                  </template>
                </div>
              </section>

              <!-- 第二区：并列支撑底座（学情与记忆底座 + 仿真与评测） -->
              <div class="orch-tier orch-tier--support">
                <div
                  data-flow-node="profile"
                  class="orch-node orch-node--base"
                  :class="{ 'is-hot': topoHot('profile') }"
                  @mouseenter="topoHover = 'profile'"
                  @click="inspectStage('profile')"
                  @dblclick="openStageOverview('profile')"
                >
                  <div class="orch-node__head">
                    <span class="mk-badge mk-badge--muted">共享底座</span>
                    <strong class="orch-node__title">学情与记忆底座</strong>
                    <span class="orch-node__id mono">profile-agent</span>
                    <span class="orch-node__pulse" :class="{ 'is-warn': pulseOf('profile').failed > 0 }" :title="pulseTitle('profile')">
                      <i v-if="pulseOf('profile').failed > 0" class="orch-node__dot" aria-hidden="true"></i>
                      近 {{ stagePulseDays }} 天 {{ pulseOf('profile').calls }} 次
                    </span>
                  </div>
                  <p class="orch-node__duty">沉淀学情，反哺路径与课堂</p>
                  <div class="orch-node__parts">
                    <span v-for="p in stageParts('profile')" :key="p" class="orch-node__part mono" :title="stagePartFull('profile', p)">{{ p }}</span>
                  </div>
                  <div class="orch-node__foot">
                    <span>{{ agentMetaOf('profile') }}</span>
                    <button type="button" class="mk-btn mk-btn--sm orch-node__enter" @click.stop="openStageOverview('profile')">进入阶段 →</button>
                  </div>
                </div>

                <div
                  data-flow-node="simulation"
                  class="orch-node orch-node--bypass"
                  :class="{ 'is-hot': topoHot('simulation') }"
                  @mouseenter="topoHover = 'simulation'"
                  @click="inspectStage('simulation')"
                  @dblclick="openStageOverview('simulation')"
                >
                  <div class="orch-node__head">
                    <span class="mk-badge mk-badge--muted">外围旁路</span>
                    <strong class="orch-node__title">仿真与评测</strong>
                    <span class="orch-node__id mono">simulation-agent</span>
                    <span class="orch-node__pulse" :class="{ 'is-warn': pulseOf('simulation').failed > 0 }" :title="pulseTitle('simulation')">
                      <i v-if="pulseOf('simulation').failed > 0" class="orch-node__dot" aria-hidden="true"></i>
                      近 {{ stagePulseDays }} 天 {{ pulseOf('simulation').calls }} 次
                    </span>
                  </div>
                  <p class="orch-node__duty">注入仿真并产出评审</p>
                  <div class="orch-node__parts">
                    <span v-for="p in stageParts('simulation')" :key="p" class="orch-node__part mono" :title="stagePartFull('simulation', p)">{{ p }}</span>
                  </div>
                  <div class="orch-node__foot">
                    <span>{{ agentMetaOf('simulation') }}</span>
                    <button type="button" class="mk-btn mk-btn--sm orch-node__enter" @click.stop="openStageOverview('simulation')">进入阶段 →</button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>
    </div>

    <!-- 阶段工作区：占满剩余视高（fill 布局，底部不再有空白）。
         旅程图 = 卡内画布滚动（工具条/旅程条吸顶）；路由 = 面板内滚；页面本身不滚。

         2026-10-13 页签保活（修「切页签重复请求」）：原先四页签是 v-else-if 互斥，
         每次切回都重新挂载 → 旅程 7 个请求 / 路由 2 个各发一遍（实测）。
         现改「首访挂载 + v-show 切换」：visited 里的页签挂载后常驻，切回零请求；
         未访问过的页签仍不挂载（不在首屏白拉数据）。阶段切换仍按原契约重取
         （DataFlowGraph 的 :key 与 FieldRoutingTable 的 watch(stage)）。 -->
    <div v-if="pane !== 'overview'" id="orch-stage-view" role="tabpanel" :aria-labelledby="`orch-tab-${active}`" class="orch-stage-view">
    <div
      v-if="current && visitedPanes.has('journey')"
      id="orch-pane-journey"
      role="tabpanel"
      aria-label="字段流转"
      class="orch-pane orch-pane--journey"
    >
      <StageFlowBoard
        :stage="active"
        :chips="stageFlowById[active]?.routings || []"
        :drift-field-ids="new Set(driftFieldIds)"
        :prompt-role-meta="promptRoleMeta"
        :focus-family="pendingFocusFamily"
        :focus-skill="focusSkill"
        :lineage-entries="lineageEntries"
        :reload-tick="flowKey"
        :global-index="globalFieldIndex"
        @changed="onRoutingChanged"
        @stage="onStageChange"
        @open-field="(c) => inspectField(c.fieldId)"
        @open-global-field="onOpenGlobalField"
      />

    </div>
    </div><!-- /orch-stage-view -->

    <!-- 编排文件弹窗宿主（2026-12-05 收尾）：原「字段路由」页签撤掉后，弹窗仍由
         FieldRoutingTable 持有（读文件 / 复制路径 / 高亮的实现都在那边）。
         这里以 orchestration-only 挂一个实例：不渲染表格、不拉路由数据，只提供
         `openOrchestration()` 供页签行那颗按钮调用。 -->
    <FieldRoutingTable
      ref="routingRef"
      orchestration-only
      :stage="active"
      @changed="onRoutingChanged"
      @inspect="inspectField"
    />

    <!-- 检视抽屉挂在页级：它既要服务总览（阶段/数据包），也要服务字段路由表（行点击），
         留在总览容器里会被 v-show 一起藏掉（2026-12-03 实测抽屉 0×0）。 -->
      <OrchestratorInspectorDrawer
        class="orch-inspector-drawer"
        :mode="inspectorMode"
        :stage="inspectedStage"
        :stage-flow="inspectedStageFlow"
        :stage-pulse="inspectedStage ? pulseOf(inspectedStage.id) : null"
        :stage-pulse-days="stagePulseDays"
        :packet="inspectedPacket"
        :blast-radius="inspectedBlastRadius"
        :gate-overview="gateOverview"
        :lineage-entries="lineageEntries"
        :active-routing="inspectedRouting"
        :active-chip="inspectedChip"
        :prompt-role-meta="promptRoleMeta"
        :stage-writable="inspectedStageWritable"
        @close="closeInspector"
        @open-journey="onDrawerOpenJourney"
        @open-routing="onDrawerOpenRouting"
        @open-file="onDrawerOpenFile"
        @select-field="inspectField"
        @copy-locator="copyFieldLocator"
        @routing-saved="onRoutingSaved"
      />

    <!-- 无阶段数据兜底：id/aria-label 随当前 pane 动态给出，保证各页签的
         aria-controls 在此状态下仍指向真实面板（与上面各页签互斥：stages 为空才渲染）。
         2026-10-13 两级页签改造后「字段旅程」不再有自己的 tab 元素，故这里由 aria-labelledby
         改为 aria-label（不再是「指向某枚页签」，而是面板自报其名） -->
    <div v-if="!stages.length" :id="`orch-pane-${pane}`" role="tabpanel" :aria-label="paneLabel" class="orch-pane orch-pane--center">
      <!-- 首屏骨架：此前是居中小 spinner，4K 下整页空白只挂一行字 -->
      <template v-if="pageLoading">
        <MockSkeletonTable :cols="6" :rows="8" />
        <MkLoading text="编排数据加载中…" />
      </template>
      <!-- 接口失败 ≠ 没有数据：此前拓扑/阶段拉取失败也落「暂无编排阶段数据」，
           管理员无从判断是该重试还是后端本就为空 -->
      <MkEmptyState
        v-else-if="topoFailure"
        tone="error"
        title="编排阶段数据加载失败"
        :description="topoFailure"
        action-text="重试"
        @action="retryStages"
      />
      <MkEmptyState
        v-else
        title="暂无编排阶段数据"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { dataSource } from './store'
import { liveTopoNodes, liveSkillCatalog, liveSkillProfiles, liveLoading, liveFailures, reloadLiveTopology, liveRefreshSeq } from './live'
import { adminRuntimeDefinitionsApi, adminFieldRoutingsApi } from '@/api/adminApi'
import FieldRoutingTable from './FieldRoutingTable.vue'
import StageFlowBoard from './StageFlowBoard.vue'
import OrchestratorInspectorDrawer, { type FieldLineageEntry, type GateTelemetryOverview, type EditableRouting } from './OrchestratorInspectorDrawer.vue'
import { buildFieldBlastRadius, buildGlobalFieldIndex } from './orchestratorSearch'
import MkEmptyState from '@/components/mk/MkEmptyState.vue'
import MkPageHead from '@/components/mk/MkPageHead.vue'
import MkLoading from '@/components/mk/MkLoading.vue'
import MockSkeletonTable from './SkeletonTable.vue'
import { STAGE_LABELS, buildStageFlow, driftFieldIdsOf, groupChips, type DefStepLike, type StageFlow } from './dataFlow'
import type { StageDetailLike } from './dataFlow'
import { onTabRowKeydown } from '@/utils/rovingTablist'
import { toast } from '@/utils/toast'

/** 页面面板：总览（五阶段全貌，缺省）+ 阶段内两枚子视图（字段旅程 / 字段路由）。
     2026-12-02 用户走查：全局「治理」页签撤除——声明漂移并回健康中心检查项
     （field-routing / field-routing-contract），变更记录归审计日志；本页只展示
     Agent 拓扑与字段血缘，正常态不占一个白板页签。
     沙盘契约 2026-10-05 下线（内容被 总览列脚 + 字段旅程 + 字段路由 三处覆盖，
     自我定位即「深链次要入口」）；旧深链 ?tab=sandbox 落总览。
     2026-10-13 两级页签改造（用户拍板）：阶段升为一级页签、点开即该阶段的「字段旅程」；
     2026-10-26 字段旅程补回自己的页签：此前只能靠「再点一次当前阶段页签」回程，
     进了路由后页签行两枚都不是选中态，使用者会以为卡住。 */
type OrchSubPane = 'journey'
type OrchPane = 'overview' | OrchSubPane
/** 阶段内子视图只剩「字段流转」一枚：2026-12-05 两轮收尾把「字段路由」页签并进来了
 *  （同一批字段的两张表），随后又撤掉了那条只剩一项的二级页签栏——它白占一层高，
 *  「字段表 | 连线图」与「查看编排文件」都并进工作台自己的工具栏。
 *  保留数组只给空态面板的 aria-label 用（orch-pane-${pane} 要有可读名）。 */
const SUB_PANES: Array<{ id: OrchSubPane; label: string }> = [
  { id: 'journey', label: '字段流转' },
]
const pane = ref<OrchPane>('overview')
/** 当前 pane 的可读名（无阶段数据兜底面板的 aria-label 用） */
const paneLabel = computed(() => {
  if (pane.value === 'overview') return '总览'
  return SUB_PANES.find((p) => p.id === pane.value)?.label ?? ''
})
/* 页签键盘契约（审核 #97）：roving tabindex（仅选中项可 Tab 进入）+ 左右方向键循环切换并移动焦点，
   兑现 role=tablist/role=tab 的 ARIA tabs 语义。实现已抽到 @/utils/rovingTablist，
   一级（总览+阶段）与其它页面的页签行共用同一份。阶段内子视图已无页签行（只剩工作台工具栏）。 */
function onTopTabKeydown(e: KeyboardEvent) {
  onTabRowKeydown(e, (i) => {
    if (i === 0) goOverview()
    else {
      const s = stages.value[i - 1]
      if (s) selectStageTab(s.id)
    }
  })
}
function goOverview() {
  pane.value = 'overview'
}
/** 阶段默认视图（2026-12-03）：单步直出的阶段直接落字段路由表（1 次点击到字段详情）；
    只有 path / teaching 内部有多步流转，进入时默认看字段旅程连线。 */
function defaultSubPane(_id: string): OrchSubPane {
  /* 2026-12-05 用户走查 Request D：原先 path / teaching 才落「旅程」（那时它是画布，
     单步阶段画出来只有一张卡，不如直接看路由表）。现在首视图是字段表——每个阶段
     都有一份能逐行读的字段清单，与步数多少无关，故统一落「字段流转」。
     想看路由矩阵再点第二枚页签。 */
  return 'journey'
}
/** 阶段页签：切过去并落在该阶段默认视图。 */
function selectStageTab(id: string) {
  if (inspectorMode.value !== 'field') closeInspector()
  active.value = id
  pane.value = defaultSubPane(id)
  flowKey.value++
}

/** 已访问过的页签（2026-10-13 保活）：首访才挂载，之后 v-show 常驻——切回不重取数据。
    未访问的页签不挂载，避免首屏把三个面板的数据一起白拉。 */
const visitedPanes = ref<Set<OrchPane>>(new Set<OrchPane>(['overview']))
watch(pane, (p) => {
  if (visitedPanes.value.has(p)) return
  visitedPanes.value = new Set<OrchPane>([...visitedPanes.value, p])
}, { immediate: true })

/** 字段流转图数据版本：行级编辑/字段路由变更后 +1 触发重挂载刷新 */
const flowKey = ref(0)
function onRoutingChanged() {
  flowKey.value++
}
/** 编排文件弹窗宿主：入口在阶段页签行，弹窗由 FieldRoutingTable 的 orchestration-only
    实例持有（读文件与复制动作都在那边）。不再需要「先访问 routing 页签」这一步——
    那个页签已撤除。 */
const routingRef = ref<{ openOrchestration: () => void } | null>(null)
function openOrchestrationFile() {
  void nextTick(() => routingRef.value?.openOrchestration())
}
/** 图内锚点跳转切阶段：同步 active（tab 高亮跟随） */
function onStageChange(s: string) {
  active.value = s
}
/** 跨阶段命中（数据工具栏搜索框里点「别的阶段也用到」）：落到那个阶段，
    再打开该字段的检视抽屉。先切阶段再开抽屉——抽屉读的是 inspectedFieldId，
    与当前阶段无关，但读者关掉抽屉后应该停在他刚点进去的那个阶段。 */
function onOpenGlobalField(payload: { stageId: string; fieldId: string }) {
  if (payload.stageId && payload.stageId !== active.value) {
    active.value = payload.stageId
    pane.value = 'journey'
  }
  inspectField(payload.fieldId)
}

const route = useRoute()
const router = useRouter()

/** 从 Skill 详情「在字段流转中查看全部 N 项 →」带进来的 ?routingSkill=<id>：
    落到该阶段的字段路由视图，并让表格自动搜这个 Skill（2026-12-05 走查）。
    不用 ?skill=——那是既有的「旧 Skill 深链」参数，AdminConsole 会把它翻译回详情页。 */
const focusSkill = computed(() => (typeof route.query.routingSkill === 'string' ? route.query.routingSkill.trim() : ''))

/** ?stage=&tab= 直达（Skill 设计页字段路由 tab → 编排图页跳转闭环；旧 /admin/topology 重定向落位阶段视图）。
    审核 #118：无法识别的 ?tab= 值此前静默回落总览且不回写 URL——URL 声称的面板 ≠ 渲染的面板
    （如 ?tab=flow 实际渲染总览），量测/分享链接都会对不上；现与 ?stage= 的校正同纪律：
    未知 tab 不留脏参数，清掉 tab 并按真实面板回写 URL。 */
function applyStageQuery() {
  const qStage = typeof route.query.stage === 'string' && route.query.stage.trim() ? route.query.stage.trim() : ''
  const qTab = typeof route.query.tab === 'string' ? route.query.tab.trim() : ''
  if (qStage) active.value = qStage
  /* ?tab= 语义（2026-12-05 收尾后只剩 journey）：overview（缺省）/ journey。
     历史深链全部落到「字段流转」这一张表——`routing` / `field-routings` 原本是
     独立页签，现已并入（搜索 / 角色筛选搬进该表工具栏）；`topology` = 旧旅程名；
     `sandbox` 沙盘契约 2026-10-05 下线；`governance` / `drift` 2026-12-02 撤除。
     全部落 journey 并清掉脏参数，URL 声称的面板与渲染的面板始终一致。 */
  const legacyJourneyTabs = ['routing', 'journey', 'topology', 'field-routings']
  const knownTab = qTab === '' || legacyJourneyTabs.includes(qTab)
  if (legacyJourneyTabs.includes(qTab)) pane.value = 'journey'
  // 只带 ?skill=（Skill 详情跳来查该 Skill 的字段）：落字段流转，表上方搜索框会预填
  else if (focusSkill.value) pane.value = 'journey'
  // 只带 ?stage= 的深链：落该阶段的默认视图
  else if (qStage) pane.value = defaultSubPane(active.value)
  else pane.value = 'overview'
  if (!knownTab) {
    const q: Record<string, string> = { ...(route.query as Record<string, string>) }
    delete q.tab
    q.stage = active.value
    void router.replace({ query: q })
  }
}



const defsLoaded = ref(false)
/** 定义清单取数失败：页头 quiet 读数不再把 0 当真实条数（2026-11-22 审计） */
const defsFailed = ref(false)
const orchCount = ref(0)
const skillDefCount = ref(0)
const orchDefs = ref<Array<Record<string, any>>>([])

/* ================= 声明漂移哨兵（正常安静，异常亮胶囊） =================
   2026-12-02 用户走查：「治理」页签撤除后，漂移报告并回健康中心
   （field-routing / field-routing-contract 检查项）。本页只保留一条哨兵：
   正常态不占版面；检测到文件 ↔ 线上不一致时，页头亮琥珀胶囊并一跳进健康中心。
   画布上按 drift 条目的 fieldId 标出具体字段，避免只给一个总数。 */
interface DriftItem { kind?: string; key?: string; field?: string }
const driftReport = ref<{ items: DriftItem[]; driftCount?: number; totalDriftCount?: number }>({
  items: [],
  totalDriftCount: 0,
})
const driftFailed = ref(false)

async function loadDrift() {
  try {
    const res = await adminFieldRoutingsApi.getDrift()
    driftReport.value = res.data?.data || { items: [], totalDriftCount: 0 }
    driftFailed.value = false
  } catch {
    driftFailed.value = true
    driftReport.value = { items: [], totalDriftCount: 0 }
  }
}

const driftCount = computed(() => driftReport.value.totalDriftCount ?? driftReport.value.items.length)
/** 页头副文：编排文件份数 · 运行时定义条数（读不到显「—」，不冒充 0） */
const defsNote = computed(() => {
  if (topoFailure.value && !stages.value.length) return '编排数据未加载'
  if (!defsLoaded.value && !defsFailed.value) return ''
  if (!orchCount.value && !skillDefCount.value && !defsFailed.value) return ''
  return `编排 ${orchCount.value} 份 · 定义 ${defsFailed.value ? '—' : skillDefCount.value} 条`
})
const defsNoteTitle = computed(() =>
  defsFailed.value
    ? '运行时定义读取失败，读数不可用'
    : '编排文件份数 · 运行时定义条数（与总览的编排节点数不同源）'
)
/** drift 条目 → 画布字段 id（field: stage/fieldId；routing: agentId\0fieldId） */
const driftFieldIds = computed(() => driftFieldIdsOf(driftReport.value.items))
function goHealthDrift() {
  const hasContract = driftReport.value.items.some((d) => d.kind === 'contract')
  void router.push({
    path: '/admin/health-center',
    query: { tab: 'health', check: hasContract ? 'field-routing-contract' : 'field-routing' },
  })
}

async function loadDefinitions() {
  try {
    const [orchRes, agentRes] = await Promise.all([
      adminRuntimeDefinitionsApi.getOrchestratorDefinitions(),
      adminRuntimeDefinitionsApi.getAgentDefinitions()
    ])
    const orchBody = orchRes.data?.data ?? orchRes.data ?? []
    const agentBody = agentRes.data?.data ?? agentRes.data ?? []
    const orchItems = Array.isArray(orchBody) ? orchBody : orchBody.items || orchBody.orchestrators || []
    // 后端 getAgentDefinitions 返回的是 skill 条目（含 agent 归属），计数口径为 Skill 定义数
    const skillItems = Array.isArray(agentBody) ? agentBody : agentBody.items || agentBody.agents || []
    orchCount.value = orchItems.length
    skillDefCount.value = skillItems.length
    orchDefs.value = orchItems
    defsFailed.value = false
    defsLoaded.value = true
  } catch (e) {
    /* 2026-11-22 审计 P2：原来只有 try/finally——接口失败未捕获 rejection，计数保持 0，
       卡头把「编排定义 0 · Skill 定义 0」当真实读数展示（失败渲染成 0）。置失败位后
       卡头改显「定义加载失败」，不再冒充读数。 */
    defsFailed.value = true
  }
}

onMounted(() => {
  void loadDefinitions()
  void loadDrift()
  void loadStages()
  void loadGateTelemetry()
  void loadStagePulse()
  void loadLineage()
  if (typeof ResizeObserver !== 'undefined') {
    diagramResizeObs = new ResizeObserver(() => {
      computeFlowEdges()
    })
    if (diagramRef.value) diagramResizeObs.observe(diagramRef.value)
  }
  void nextTick(computeFlowEdges)
})

onBeforeUnmount(() => {
  diagramResizeObs?.disconnect()
  diagramResizeObs = null
})
// 阶段清单与运行时定义按真实源拉取（初始 onMounted 时后端可能尚未就绪，切换后重试）
watch(dataSource, () => {
  void loadStages()
  void loadGateTelemetry()
  void loadStagePulse()
  void loadLineage()
  if (!defsLoaded.value) void loadDefinitions()
  if (!driftReport.value.items.length) void loadDrift()
})

/* 顶栏固定「刷新」驱动本页自有域（2026-10-16）：这三个域不在 boot 域内，原先靠本页
   页头的第二颗刷新钮重拉；现在页头钮已撤，改为 watch 顶栏刷新广播（liveRefreshSeq 在
   loadLiveData(true) 里自增）。拓扑/目录本就是 boot 域，顶栏那次已一并刷新。 */
watch(liveRefreshSeq, () => {
  void Promise.all([loadDefinitions(), loadStages(), loadDrift(), loadGateTelemetry(), loadStagePulse(), loadLineage()])
})

interface SkillNode { id: string; name: string; produces: string[] }
interface DefStep { step: number; role?: string; condition?: string; loopOver?: string; agentId?: string; resolved?: { displayName?: string; kind?: string; nodeKind?: string; unresolved?: boolean } }
interface Stage {
  id: string
  name: string
  agentId: string
  skills: SkillNode[]
  defSteps?: DefStep[]
}

const active = ref('goal')
/* 阶段/子面板变化回写 ?stage=&tab=(对齐全站"切换可寻址"约定;此前只读深链,
   刷新丢失所在阶段与子面板)。overview 为缺省档,不占 URL。 */
watch([active, pane], ([s, p]) => {
  const curStage = typeof route.query.stage === 'string' ? route.query.stage : ''
  const curTab = typeof route.query.tab === 'string' ? route.query.tab : ''
  // 总览是缺省档：stage 与 tab 都不占 URL。此前只清 tab、保留 stage，
  // 回写触发的 route watcher 又把 ?stage= 当成「只带阶段深链」拉回阶段视图，
  // 导致点「总览」高亮到了、面板却不动（2026-12-04 走查）。
  if (p === 'overview') {
    if (!curStage && !curTab) return
    const q: Record<string, string> = { ...(route.query as Record<string, string>) }
    delete q.stage
    delete q.tab
    // 总览没有「按 Skill 收窄」这回事，跳进来的 skill 提示一并清掉
    delete q.routingSkill
    void router.replace({ query: q })
    return
  }
  if (s === curStage && curTab === p) return
  const q: Record<string, string> = { ...(route.query as Record<string, string>), stage: s, tab: p }
  // 只带进字段流转视图：切到别处后这个预填提示已经没有落点了（否则再点回来会突然被塞一个关键词）
  if (p !== 'journey') delete q.routingSkill
  void router.replace({ query: q })
})
applyStageQuery()
watch(() => route.query, applyStageQuery)
const defById = computed(() => new Map(orchDefs.value.map((d) => [d.id, d])))// 阶段清单统一后端源：GET /admin/field-routings/stages（派生自编排文件），
// 全量消费、不过滤后端结果
const stageList = ref<Array<{ id: string; displayName: string }>>([])

async function loadStages() {
  try {
    const res = await adminFieldRoutingsApi.getStages()
    const stages = res.data?.data?.stages || []
    if (stages.length) {
      stageList.value = stages
      if (!stages.some((s: { id: string }) => s.id === active.value)) {
        active.value = stages[0].id
      }
    }
  // eslint-disable-next-line local/no-silent-empty-catch -- 端点不可用时由拓扑 Agent 节点派生，仍为真实数据
  } catch {
    // 端点不可用：stageList 置空（由拓扑 Agent 节点派生，仍为真实数据）
    stageList.value = []
  } finally {
    // 阶段清单就位后再拉主干三阶段的字段路由（边上的数据包依赖 exit 分组）
    void loadStageFlows()
  }
}

const stages = computed<Stage[]>(() => {
  // 拓扑未就绪（为空/拉取失败）时返回空数组，渲染空态
  if (!liveTopoNodes.value.length) return []

  // 阶段清单以 GET stages（编排文件派生）为准，无白名单过滤；
  // 该端点失败时退化为拓扑 Agent 节点派生（仍为真实数据）。
  // stage → 顶层 Agent 的约定映射 <stage>-agent 与后端 STAGE_AGENT_MAP 同源
  // （每个编排文件 contracts 中 manifest kind=agent 者均为 <stage>-agent）；
  // 拓扑中查不到 Agent 的阶段仍展示（真实字段路由 tab 可用），成员列表为空。
  const list = stageList.value.length
    ? stageList.value
    : liveTopoNodes.value
        .filter((n) => n.type === 'agent')
        .map((n) => ({ id: n.id.replace(/-agent$/, ''), displayName: n.label }))
  return list.map((s) => {
    const agentId = `${s.id}-agent`
    const members = liveTopoNodes.value.filter(
      (n) => n.type === 'skill' && n.parentAgentId === agentId
    )
    // 真实变量流：来自 prompt-ops skill-catalog 的 input/output 字段
    const catalogAgent = liveSkillCatalog.value.find((a) => a.agentId === agentId)
    const catalogById = new Map((catalogAgent?.skills || []).map((c) => [c.skillId, c]))
    const skills = members.map((node) => {
      const id = node.id.replace(/^skill:/, '')
      const catalog = catalogById.get(id)
      return {
        id,
        name: node.label.replace(/ Skill$/, ''),
        produces: catalog?.outputFields || []
      }
    })
    // 定义级步骤（编排定义实时编译，含 role/condition/loopOver/resolved）
    const def = defById.value.get(agentId)
    return {
      id: s.id,
      name: s.displayName,
      agentId,
      skills,
      defSteps: def?.steps || []
    }
  })
})

/* ===== 总览拓扑：边上的数据包 =====
   数据包 = 上游阶段 exit 字段按数据族分组（与单阶段画布同一 groupChips 口径）。
   只拉主干三阶段（goal/path/teaching）；profile 是共享状态层、simulation 是外围驱动层，
   不在这条主干上，不需要逐字段契约。接口失败时退化为只有箭头、不造包。 */
const stageFlowById = ref<Record<string, StageFlow>>({})
const stageDetailsById = ref<Record<string, (StageDetailLike & { writable?: boolean }) | null>>({})
const lineageEntries = ref<FieldLineageEntry[]>([])
/** promptRole 人话表（后端 yaml-vocabulary 单源，随 getStageDetail 下发一次）：
 *  分组字段表的「字段角色」列消费它，前端不再各写一份。 */
const promptRoleMeta = ref<Array<{ id: string; label: string; hint: string }>>([])
async function loadLineage() {
  try {
    const res = await adminFieldRoutingsApi.getLineage()
    const entries = res.data?.data?.entries
    lineageEntries.value = Array.isArray(entries) ? (entries as FieldLineageEntry[]) : []
  // eslint-disable-next-line local/no-silent-empty-catch -- lineage 是增强信息，失败由空关系图表达，不影响主链
  } catch {
    lineageEntries.value = []
  }
}
async function loadStageFlows() {
  const ids = ['goal', 'path', 'teaching', 'profile', 'simulation']
  const details: Record<string, (StageDetailLike & { writable?: boolean }) | null> = {}
  await Promise.allSettled(ids.map(async (id) => {
    const res = await adminFieldRoutingsApi.getStageDetail(id)
    details[id] = (res.data?.data as (StageDetailLike & { writable?: boolean })) || null
  }))
  stageDetailsById.value = details
  const names = Object.fromEntries(stages.value.map((s) => [s.id, s.name]))
  const out: Record<string, StageFlow> = {}
  let meta: Array<{ id: string; label: string; hint: string }> = []
  for (const id of ids) {
    const detail = details[id]
    if (!detail) continue
    // 任取一份非空 meta：五个阶段下发的是同一份词表
    if (!meta.length && detail.promptRoleMeta?.length) {
      meta = detail.promptRoleMeta
    }
    const def = defById.value.get(`${id}-agent`) as { steps?: unknown[]; variableGraph?: Record<string, string[]> } | undefined
    out[id] = buildStageFlow(
      id,
      detail,
      details,
      (def?.steps || []) as DefStepLike[],
      names,
      def?.variableGraph || {},
    )
  }
  promptRoleMeta.value = meta
  stageFlowById.value = out
}

const gateOverview = ref<GateTelemetryOverview | null>(null)
async function loadGateTelemetry() {
  try {
    const res = await adminFieldRoutingsApi.getGateTelemetry()
    gateOverview.value = (res.data?.data as GateTelemetryOverview) || null
  } catch {
    gateOverview.value = null
  }
}
function gateSummaryOf(stageId: string) {
  return gateOverview.value?.byStage?.[stageId] || null
}
/* ===== 阶段运行脉搏（近 7 天真实调用量） =====
   数据源是 agent_call_logs 的时间窗口聚合，**不是** gateOverview.byStage.calls：
   后者来自 services/gates/telemetry.ts 的进程内 Map，重启清零、且没有时间窗口。
   把它当「近 7 天」展示，服务一重启数字就归零，读者会以为阶段停摆。 */
interface StagePulse { calls: number; failed: number; lastAt: string | null }
const stagePulse = ref<Record<string, StagePulse>>({})
const stagePulseDays = ref(7)
async function loadStagePulse() {
  try {
    const res = await adminFieldRoutingsApi.getStagePulse(stagePulseDays.value)
    const data = res.data?.data as { days?: number; stages?: Record<string, StagePulse> } | undefined
    stagePulse.value = data?.stages || {}
    if (data?.days) stagePulseDays.value = data.days
  // eslint-disable-next-line local/no-silent-empty-catch -- 脉搏是增强信息，取不到就不显示，不影响整页
  } catch {
    // 脉搏是增强信息：取不到就不显示，不让它影响整页
    stagePulse.value = {}
  }
}
/** 阶段卡的运行读数：正常一行灰字，有失败时带一枚柔琥珀点（悬停给明细）。 */
function pulseOf(stageId: string): StagePulse {
  return stagePulse.value[stageId] || { calls: 0, failed: 0, lastAt: null }
}
function pulseTitle(stageId: string): string {
  const p = pulseOf(stageId)
  if (!p.calls) return `近 ${stagePulseDays.value} 天没有调用记录`
  const rate = Math.round((p.failed / p.calls) * 100)
  const lines = [`近 ${stagePulseDays.value} 天 ${p.calls} 次调用`]
  if (p.failed) lines.push(`其中失败 ${p.failed} 次（${rate}%）`)
  if (p.lastAt) {
    const d = new Date(p.lastAt)
    lines.push(`最近一次：${d.toLocaleString('zh-CN', { hour12: false })}`)
  }
  return lines.join('\n')
}

/* ===== 全局字段索引 + 右侧检视抽屉 =====
   2026-12-05 收尾第 3 轮：页头那颗「全局搜字段影响范围」已并入数据工具栏的单一搜索框
   （StageFlowBoard 的 keyword 既筛本阶段、也给出跨阶段命中）。这里只保留索引本身，
   搜索与命中渲染都在那个框里，不再有两套输入状态。 */
const globalFieldIndex = computed(() => buildGlobalFieldIndex(stageFlowById.value, new Set(driftFieldIds.value)))

const inspectorMode = ref<'stage' | 'packet' | 'field' | null>(null)
const inspectedStageId = ref('')
const inspectedPacket = ref<{ fromId: string; toId: string; family: string } | null>(null)
const inspectedFieldId = ref('')

const inspectedStage = computed(() => {
  if (inspectorMode.value !== 'stage') return null
  return stageOf(inspectedStageId.value) || null
})
const inspectedStageFlow = computed(() => {
  if (inspectorMode.value === 'stage') return stageFlowById.value[inspectedStageId.value] || null
  if (inspectorMode.value === 'packet' && inspectedPacket.value) {
    return stageFlowById.value[inspectedPacket.value.fromId] || null
  }
  return null
})
const inspectedBlastRadius = computed(() => {
  if (inspectorMode.value !== 'field' || !inspectedFieldId.value) return null
  return buildFieldBlastRadius(globalFieldIndex.value, inspectedFieldId.value)
})
const inspectedStageWritable = computed(() => Boolean(stageDetailsById.value[active.value]?.writable))
const inspectedChip = computed(() => {
  if (inspectorMode.value !== 'field' || !inspectedFieldId.value) return null
  const chips = stageFlowById.value[active.value]?.routings || []
  return chips.find((c) => c.fieldId === inspectedFieldId.value) || null
})
const inspectedRouting = computed<EditableRouting | null>(() => {
  if (inspectorMode.value !== 'field' || !inspectedFieldId.value) return null
  const detail = stageDetailsById.value[active.value]
  if (!detail?.routings?.length) return null
  const matching = detail.routings.filter((r) => r.fieldId === inspectedFieldId.value)
  if (!matching.length) return null
  const picked = matching.find((r) => r.agentId.startsWith('skill:')) || matching[0]
  const fieldDef = detail.fields?.find((f) => f.fieldId === inspectedFieldId.value) as
    | { systemLocked?: boolean; structureLocked?: boolean }
    | undefined
  const rAny = picked as unknown as {
    agentId: string
    fieldId: string
    render?: 'visible' | 'hidden'
    handoff?: string[]
    internal?: boolean
    accumulate?: boolean
    visibilityPreset?: string | null
    notes?: string | null
    systemLocked?: boolean
    structureLocked?: boolean
    locks?: { systemLocked?: boolean; structureLocked?: boolean }
  }
  const locked = Boolean(
    rAny.locks?.systemLocked ||
    rAny.locks?.structureLocked ||
    rAny.systemLocked ||
    rAny.structureLocked ||
    fieldDef?.systemLocked ||
    fieldDef?.structureLocked
  )
  return {
    agentId: rAny.agentId,
    fieldId: rAny.fieldId,
    render: rAny.render === 'hidden' ? 'hidden' : 'visible',
    handoff: Array.isArray(rAny.handoff) ? [...rAny.handoff] : [],
    internal: Boolean(rAny.internal),
    accumulate: Boolean(rAny.accumulate),
    visibilityPreset: rAny.visibilityPreset ?? null,
    notes: rAny.notes ?? null,
    locked,
  }
})

function inspectStage(id: string) {
  inspectorMode.value = 'stage'
  inspectedStageId.value = id
  inspectedPacket.value = null
  inspectedFieldId.value = ''
}
function inspectPacket(fromId: string, toId: string, family?: string) {
  const fams = handoffFamilies(fromId, toId)
  inspectorMode.value = 'packet'
  inspectedPacket.value = { fromId, toId, family: family || fams[0]?.family || '' }
  inspectedStageId.value = ''
  inspectedFieldId.value = ''
}
function inspectField(fieldId: string) {
  inspectorMode.value = 'field'
  inspectedFieldId.value = fieldId
  inspectedStageId.value = ''
  inspectedPacket.value = null
}
function closeInspector() {
  inspectorMode.value = null
}
async function onRoutingSaved() {
  await loadStageFlows()
  flowKey.value++
  toast.success('路由配置已保存并同步编排文件')
}
/** 字段定位（复制给 AI）：文件 + 字段声明 + 当前血缘契约，与字段旅程抽屉同一份口径。
    2026-12-03：字段路由行直达抽屉后，不必再先进画布、展开分组才能拿到这段定位。 */
function copyFieldLocator() {
  const br = inspectedBlastRadius.value
  if (!br) return
  const stageId = br.stages[0]?.stageId || active.value
  const chip = inspectedChip.value
  const text = [
    `# 文件：prompts/orchestration/${stageId}.yaml`,
    `# 字段声明：fields[fieldId=${br.fieldId}]`,
    chip ? `# 路由声明：routings[${chip.agentId} → ${br.fieldId}]` : '',
    `# 字段说明：${br.description || '—'}`,
    `# 数据族：${br.family} · 类型：${br.valueType || '未声明'}`,
    chip ? `# 抽取路径：${chip.pathInRawOutput || '（未单独声明）'}` : '',
    chip ? `# 落库键：${chip.persistKey || '未声明'}` : '',
    chip ? `# 可见层：${chip.render === 'hidden' ? '后台隐藏' : '学习者可见'}${chip.internal ? ' · 内部字段' : ''}${chip.accumulate ? ' · 跨轮累积' : ''}` : '',
    `# 写入方：${br.writers.map((w) => `${w.stageId}/${w.stepName}`).join('、') || '（无显式写入方）'}`,
    `# 跨阶段移交：${br.handoffs.map((h) => `${h.fromStage} → ${h.toStage}`).join(', ') || '（仅阶段内）'}`,
    `# 消费方：${br.readers.map((r) => `${r.stageId}/${r.stepName}`).join('、') || '（无显式消费方）'}`,
  ].join('\n')
  const fallback = () => {
    try {
      const ta = document.createElement('textarea')
      ta.value = text
      ta.setAttribute('readonly', '')
      ta.style.position = 'fixed'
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
  void (async () => {
    let ok = false
    try {
      await navigator.clipboard.writeText(text)
      ok = true
    } catch {
      ok = false
    }
    if (!ok) ok = fallback()
    if (ok) toast.success('已复制字段定位（含文件、字段与影响范围）')
    else toast.error('复制失败，请手动选择字段名')
  })()
}
function onDrawerOpenJourney(stageId: string, focusFamily?: string) {
  closeInspector()
  if (focusFamily) openPacket(stageId, focusFamily)
  else openStageOverview(stageId)
}
function onDrawerOpenRouting(stageId: string) {
  closeInspector()
  active.value = stageId
  // 2026-12-05 收尾：「字段路由」页签并入「字段流转」，抽屉里的这个入口落到同一张表
  pane.value = 'journey'
}
function onDrawerOpenFile(stageId: string) {
  active.value = stageId
  openOrchestrationFile()
}

/** 主干三阶段（拓扑固定序；stages 缺失某阶段时不硬造） */
const trunkStageIds = ['goal', 'path', 'teaching'] as const
function stageOf(id: string) {
  return stages.value.find((s) => s.id === id)
}

/* ===== 总览的业务文案（2026-12-05）=====
   图是给「想知道这个系统怎么运转」的人看的，不是给读代码的人看的。
   所以：中文职责当主标题，一句话说清这一步干什么，`-agent` 退成标题右侧的等宽旁注。
   这些文案是产品口径（每个阶段在业务上交付什么），不随编排文件变；
   数量类读数仍走实时数据（见 agentMetaOf）。 */
const TRUNK_COPY: Record<string, { title: string; duty: string }> = {
  goal: { title: '目标澄清', duty: '澄清学习范围与交付目标' },
  path: { title: '路径规划', duty: '拆解阶段里程碑与课次' },
  teaching: { title: '课堂教学', duty: '授课、板书推演与课后总结' },
}
/** 连线上的业务交付物：箭头先说的是「传过去是什么东西」，字段族留给下方的数据包 */
const EDGE_COPY: Record<string, string> = {
  'goal-path': '确认的学习方案',
  'path-teaching': '阶段与单课任务',
}
/**
 * 卡片底栏那一行中性灰元数据。
 * 原先这里是三个蓝/绿/紫描边小圆圈（LLM N / 硬闸 N / 决策 N）——三种彩色描边把本来就不大的
 * 版面切得很碎，而且颜色还各自代表一层机制，读者要先记住图例才看得懂。现在收成一行灰字：
 * 信息一个不少，颜色一个不要。
 */
function agentMetaOf(stageId: string): string {
  const skills = stageOf(stageId)?.skills.length || 0
  const gate = gateSummaryOf(stageId)
  const parts = [`${skills} Skill`]
  if (gate?.codeGates) parts.push(`${gate.codeGates} 硬闸`)
  if (gate?.decisionGates) parts.push(`${gate.decisionGates} 决策门`)
  return parts.join(' · ')
}

/* 阶段核心零件（2026-12-05 第五轮）：把本阶段挂载的 Skill 名直接摊在卡里，
   最多 3 个，其余折成 `+N`。名字来自名册（stageOf().skills），不硬编码——
   编排里增删 Skill 后卡片自动跟着变。

   剥前缀的规则不是「一律剥掉阶段名」：`goal-conversation` 剥成 `conversation`
   就读不出它是什么了（而 `path-task-design` 剥成 `task-design` 反而更清楚）。
   判据是**剩余部分本身是否还是个复合词**（还含 `-`）：是复合词说明阶段前缀只是
   冗余限定语，可以剥；是单词说明阶段前缀就是它名字的一部分，必须保留。
   卡片宽度只有 ~290px，超长 id 靠 ellipsis 收，全名始终在 title 里。 */
/** 阶段前缀剥离：只在剩余部分仍是复合词时剥 */
function shortSkillName(stageId: string, skillId: string): string {
  const bare = skillId.replace(/^skill:/, '')
  const prefix = `${stageId}-`
  if (!bare.startsWith(prefix)) return bare
  const rest = bare.slice(prefix.length)
  return rest.includes('-') ? rest : bare
}
function stageParts(stageId: string): string[] {
  const skills = stageOf(stageId)?.skills || []
  return skills.map((s) => shortSkillName(stageId, s.id))
}
/** 零件全名（title 用）：卡片里显示的是剥过前缀的短名，悬停给原始 id */
function stagePartFull(stageId: string, shown: string): string {
  const skills = stageOf(stageId)?.skills || []
  const hit = skills.find((s) => shortSkillName(stageId, s.id) === shown)
  return hit?.id || shown
}

/** 悬停/点击某枚数据包 → 切到上游阶段的字段旅程并聚焦该数据族 */
const pendingFocusFamily = ref('')
function openPacket(fromId: string, family: string) {
  pendingFocusFamily.value = family
  active.value = fromId
  pane.value = 'journey'
}

/* 拓扑悬停聚光灯：只点亮直接收发对象，其余降透明（不靠静态图把几十条线同时画清） */
const topoHover = ref('')
const TOPO_HOT: Record<string, string[]> = {
  start: ['start', 'goal'],
  goal: ['goal', 'start', 'edge:goal-path', 'path', 'profile'],
  path: ['path', 'edge:goal-path', 'edge:path-teaching', 'goal', 'teaching', 'profile'],
  teaching: ['teaching', 'edge:path-teaching', 'path', 'profile', 'simulation'],
  profile: ['profile', 'goal', 'path', 'teaching'],
  simulation: ['simulation', 'teaching'],
  'edge:goal-path': ['edge:goal-path', 'goal', 'path'],
  'edge:path-teaching': ['edge:path-teaching', 'path', 'teaching'],
}
function topoHot(key: string) {
  const hot = TOPO_HOT[topoHover.value]
  return !hot || hot.includes(key)
}

interface FlowEdge {
  id: string
  key: string
  nodes: string[]
  d: string
  kind: 'start' | 'trunk' | 'base' | 'bypass'
  sx?: number
  sy?: number
  label?: string
  lx?: number
  ly?: number
}

const diagramRef = ref<HTMLElement | null>(null)
const diagramSize = ref({ w: 1020, h: 520 })
const flowEdges = ref<FlowEdge[]>([])
const labeledEdges = computed(() => flowEdges.value.filter((e) => e.label && e.lx != null && e.ly != null))
let diagramResizeObs: ResizeObserver | null = null

function edgeHot(e: FlowEdge): boolean {
  if (!topoHover.value) return false
  return e.key === topoHover.value || e.nodes.includes(topoHover.value)
}

function computeFlowEdges() {
  const root = diagramRef.value
  if (!root || pane.value !== 'overview') return
  const rr = root.getBoundingClientRect()
  if (!rr.width || !rr.height) return
  diagramSize.value = { w: Math.round(rr.width), h: Math.round(rr.height) }

  const boxOf = (name: string) => {
    const el = root.querySelector<HTMLElement>(`[data-flow-node="${name}"]`)
    if (!el) return null
    const r = el.getBoundingClientRect()
    return {
      left: r.left - rr.left,
      right: r.right - rr.left,
      top: r.top - rr.top,
      bottom: r.bottom - rr.top,
      w: r.width,
      h: r.height,
      cx: r.left - rr.left + r.width / 2,
      cy: r.top - rr.top + r.height / 2,
    }
  }

  const start = boxOf('start')
  const goal = boxOf('goal')
  const path = boxOf('path')
  const teaching = boxOf('teaching')
  const sim = boxOf('simulation')
  const profile = boxOf('profile')

  const clampX = (x: number, min: number, max: number) => Math.max(min, Math.min(max, x))
  const orthoPath = (x1: number, y1: number, x2: number, y2: number, midY: number) => {
    if (Math.abs(x2 - x1) <= 10) return `M ${x1} ${y1} L ${x2} ${y2}`
    const dirY = y2 >= y1 ? 1 : -1
    const dirX = x2 >= x1 ? 1 : -1
    const r = Math.min(8, Math.abs(x2 - x1) / 2, Math.abs(midY - y1) / 2, Math.abs(y2 - midY) / 2)
    return [
      `M ${x1} ${y1}`,
      `L ${x1} ${midY - dirY * r}`,
      `Q ${x1} ${midY} ${x1 + dirX * r} ${midY}`,
      `L ${x2 - dirX * r} ${midY}`,
      `Q ${x2} ${midY} ${x2} ${midY + dirY * r}`,
      `L ${x2} ${y2}`,
    ].join(' ')
  }

  const zoneEl = root.querySelector<HTMLElement>('.orch-zone--core')
  const zoneBottom = zoneEl ? zoneEl.getBoundingClientRect().bottom - rr.top : (goal?.bottom ?? 0)

  const edges: FlowEdge[] = []
  if (start && goal) {
    edges.push({
      id: 'start-goal',
      key: 'start-goal',
      nodes: ['start', 'goal'],
      kind: 'start',
      d: `M ${start.right} ${start.cy} L ${goal.left - 6} ${goal.cy}`,
    })
  }
  if (goal && path) {
    edges.push({
      id: 'goal-path',
      key: 'edge:goal-path',
      nodes: ['goal', 'path'],
      kind: 'trunk',
      d: `M ${goal.right} ${goal.cy} L ${path.left - 6} ${path.cy}`,
    })
  }
  if (path && teaching) {
    edges.push({
      id: 'path-teaching',
      key: 'edge:path-teaching',
      nodes: ['path', 'teaching'],
      kind: 'trunk',
      d: `M ${path.right} ${path.cy} L ${teaching.left - 6} ${teaching.cy}`,
    })
  }
  if (profile) {
    const laneMidY = (zoneBottom + profile.top) / 2
    if (goal) {
      const x1 = clampX(goal.cx, profile.left + 32, profile.right - 32)
      const y1 = goal.bottom
      const y2 = profile.top - 6
      edges.push({
        id: 'goal-profile',
        key: 'goal-profile',
        nodes: ['goal', 'profile'],
        kind: 'base',
        sx: x1,
        sy: y1,
        d: orthoPath(x1, y1, x1, y2, laneMidY),
        label: '沉淀画像',
        lx: x1,
        ly: laneMidY,
      })
    }
    if (path) {
      const x2 = clampX(path.cx, profile.left + 32, profile.right - 32)
      const y1 = profile.top
      const y2 = path.bottom + 6
      edges.push({
        id: 'profile-path',
        key: 'profile-path',
        nodes: ['profile', 'path'],
        kind: 'base',
        sx: x2,
        sy: y1,
        d: orthoPath(x2, y1, x2, y2, laneMidY),
        label: '反哺调优',
        lx: x2,
        ly: laneMidY,
      })
    }
    if (teaching) {
      const x1 = teaching.cx - 32
      const y1 = teaching.bottom
      const x2 = Math.max(path ? path.cx + 120 : profile.right - 36, profile.right - 36)
      const y2 = profile.top - 6
      const upperY = zoneBottom + 26
      edges.push({
        id: 'teaching-profile',
        key: 'teaching-profile',
        nodes: ['teaching', 'profile'],
        kind: 'base',
        sx: x1,
        sy: y1,
        d: orthoPath(x1, y1, x2, y2, upperY),
        label: '沉淀 / 反哺',
        lx: (x1 + x2) / 2,
        ly: upperY,
      })
    }
  }
  if (sim && teaching) {
    const x1 = sim.cx
    const y1 = sim.top
    const x2 = teaching.cx + 32
    const y2 = teaching.bottom + 6
    const lowerY = sim.top - 26
    edges.push({
      id: 'sim-teaching',
      key: 'sim-teaching',
      nodes: ['simulation', 'teaching'],
      kind: 'bypass',
      sx: x1,
      sy: y1,
      d: orthoPath(x1, y1, x2, y2, lowerY),
      label: '虚拟注入 · 评测',
      lx: (x1 + x2) / 2,
      ly: lowerY,
    })
  }
  flowEdges.value = edges
}

watch(
  [pane, stages, stageFlowById],
  () => {
    void nextTick(() => {
      if (diagramResizeObs && diagramRef.value) {
        diagramResizeObs.disconnect()
        diagramResizeObs.observe(diagramRef.value)
      }
      computeFlowEdges()
    })
  },
  { flush: 'post' }
)

/** 总览拓扑节点点击：进入该阶段的字段旅程（比列目录更直接；Skill 详情仍从旅程卡头进入） */
function openStageOverview(id: string) {
  if (inspectorMode.value !== 'field') closeInspector()
  pendingFocusFamily.value = ''
  active.value = id
  pane.value = 'journey'
}

const totalSkills = computed(() => stages.value.reduce((sum, stage) => sum + stage.skills.length, 0))
const skillKpiTitle = computed(() =>
  `本页挂载的编排 Skill 数（各阶段合计，当前 ${stages.value.length} 个阶段）。`
  + `通用工具 Skill / 插件能力不在编排管线内，不计入本数——全平台 Skill 目录共 ${liveSkillProfiles.value.length} 个，见「Skill 目录」。`
)
const current = computed<Stage | undefined>(() => stages.value.find((s) => s.id === active.value) || stages.value[0])
const pageLoading = computed(() => liveLoading.value && !stages.value.length)
const topoFailure = computed(() => liveFailures.value.topology || '')

async function retryStages() {
  await Promise.all([
    loadStages(),
    reloadLiveTopology()
      .then(() => { delete liveFailures.value.topology })
      .catch(() => undefined)
  ])
}

const FAMILY_ZH: Record<string, string> = {
  understanding: '目标理解',
  confirmedProposal: '确认方案',
  structuredData: '结构化档案',
  milestones: '学习里程碑',
  path: '路径主干',
  subtasks: '微课任务',
  knowledge: '知识点状态',
  analysis: '课堂诊断',
  pedagogy: '教学策略',
  control: '课堂控制',
  summary: '课后总结',
  evaluation: '学习评测',
  profile: '学情画像',
  learner: '学习者模型',
  adaptive: '自适应引导',
  persona: '学习者画像',
  scenario: '评测场景',
}
function familyZh(name: string): string {
  return FAMILY_ZH[name] || name
}

const STAGE_TAB_COPY: Record<string, string> = {
  goal: '01 目标澄清',
  path: '02 路径规划',
  teaching: '03 课堂教学',
  profile: '学情与记忆',
  simulation: '仿真与评测',
}
const stageTabLabel = (s: Stage) => STAGE_TAB_COPY[s.id] || STAGE_LABELS[s.id] || s.name || s.id

function stageTabTitle(s: Stage): string {
  return [s.name, `Agent: ${s.agentId}`, `Skill: ${s.skills.length} 个`].join('\n')
}

function channelKey(fromId: string, idx: number): string {
  return `edge:${fromId}-${trunkStageIds[idx + 1]}`
}
function handoffFamilies(fromId: string, toId: string): Array<{ family: string; hue: string; count: number }> {
  const flow = stageFlowById.value[fromId]
  if (!flow || flow.exitTo?.stageId !== toId) return []
  return groupChips(flow.exit).map((g) => ({ family: g.family, hue: g.hue, count: g.count }))
}
function handoffTotal(fromId: string, toId: string): number {
  return handoffFamilies(fromId, toId).reduce((sum, f) => sum + f.count, 0)
}
function handoffFamiliesTitle(fromId: string, toId: string): string {
  const fams = handoffFamilies(fromId, toId)
  if (!fams.length) return '跨阶段移交字段清单'
  return fams.map((f) => `${familyZh(f.family)}：${f.count} 个字段`).join('\n')
}
</script><style scoped>
/* 页头哨兵（2026-12-02）：正常态无声，漂移时亮琥珀胶囊。
   份数/条数这类事实读数 2026-12-05 已移到页头副文（页名下方只放事实口径，不放解释文案）。 */
.orch-openfile { margin-left: 10px; }
.orch-drift-pill {
  display: inline-flex;
  align-items: center;
  gap: var(--wf-space-1);
  padding: 3px 9px;
  border: 1px solid color-mix(in srgb, var(--mk-amber) 45%, var(--mk-line));
  border-radius: var(--mk-radius-pill);
  background: var(--mk-amber-bg);
  color: var(--mk-amber);
  font: inherit;
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  cursor: pointer;
}
.orch-drift-pill:hover { border-color: var(--mk-amber); }

/* 一级页签（原型 .tabs 下划线页签）：样式 2026-10-05 CM1 收敛到全局
   .tabs/.tab（mk-primitives.css），本页只留容器间距修饰。 */
.orch-top-bar { display: flex; align-items: center; justify-content: space-between; gap: var(--wf-space-3); flex-wrap: wrap; }
.orch-top-tabs { margin-bottom: 2px; flex: 1 1 auto; min-width: 0; }
/* 页头行的全局搜索已撤（2026-12-05 收尾第 3 轮）：页头、页签行、数据工具栏各有一个
   搜索框，读者得先分辨「这个框搜什么、那个框搜什么」。现在只留数据工具栏那一个
   （本阶段筛选 + 跨阶段命中同框），对应样式在 StageFlowBoard。 */
.orch-overview-body { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; }
/* 页级检视抽屉（2026-12-03）：字段路由行 / 全局检索也能打开它，因此不再作为总览卡内的
   第三列，而是右侧浮层。
   2026-12-09 抽屉审计：这里的定位（position/top/right/bottom/z-index）整块删掉——
   子组件现在自带 `.orch-drawer-wrap`（fixed inset:0 + 遮罩），父级再写一份同优先级的
   `top:52px` 就是两处抢同一条声明，谁赢取决于样式注入顺序。定位只留一处。 */
/* 二级页签（阶段内：字段旅程 / 字段路由）：与一级同语言、弱一档（字号更小 + 不占满行宽）。
   右端挂「编排文件」入口（字段路由的唯一声明源）。 */
/* 阶段内子视图的二级页签栏已撤除（2026-12-05 第二轮走查）：那条栏只剩「字段流转」一项，
   与下方的「字段表 | 连线图」叠成三层导航。「字段表 | 连线图」与「查看编排文件」现在
   并在 StageFlowBoard 自己的一条工具栏里，.orch-subtabs* 那组样式随之删除。 */
/* 页签计数等宽：切阶段时页签宽度不跳（本页唯一会变的读数就是它） */
.orch-top-tabs .tab__count { font-variant-numeric: tabular-nums; }
/* 阶段视图容器：一级页签的 aria-controls 指向它，内部再分二级页签 + 内容。
   与 .orch-pane 同构（flex 列 + 弹性填满），保证套一层后各面板几何不变。 */
.orch-stage-view { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; gap: var(--wf-space-3); }
/* ===== 阶段工作区（fill 布局：占满剩余视高，底部不再留空白；面板各自内滚，页面不滚） ===== */
.orch-pane { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; }
.orch-pane--center { justify-content: center; }
/* 总览单卡（2026-10-13）：画布独占一屏。阶段交接明细（含折叠区与治理徽章）当日整体删除
   （与「字段旅程」页签同源重复且字段数打架），.orch-odg-handoff* / .orch-handoff__* 样式随之退役。 */
/* 2026-12-05：总览页自己滚。撤掉画布后卡片按内容高度走，窄视口下会高出页面容器；
   原先靠画布内滚消化，现在必须由面板承担，否则最后一行的说明被裁掉半截。 */
.orch-overview {
  gap: var(--wf-space-3);
  overflow-y: auto;
  overscroll-behavior: contain;
}
/* 卡片按内容高度走（第六轮定论）：这张图信息量 ~395px，任何「填满视口」的
   做法都会在结构内部造出缝隙（实测三次：居中裂 186px、space-between 裂 160px、
   1fr 走廊变 375px 空带），比底部留白更难读。
   第七轮补充：`justify-content: center` 也撤了——它只是把底部的 351px 搬到页签
   与卡片之间（实测裂出 160px 空白），读者感受是「页面顶部没对齐」，比底部留白更糟。
   现在卡片紧贴页签下方，余量全部留在页尾。 */
.orch-odg-page { display: flex; flex-direction: column; flex: 1 1 auto; min-height: 0; }
/* 顶部对齐：卡片紧贴页签，不做垂直居中 */
.orch-overview { justify-content: flex-start; }
/* 画布缩放读数（卡头右组，2026-10-13 用户「可放大」，同日改滚轮连续缩放后只剩这一枚）：
   显示当前比例、点击回 100%。定宽 + 等宽数字 = 比例变化时按钮不跳、附近元素不动 */
/* 阶段选择：2026-10-13 胶囊行并入一级页签（用户拍板），.orch-stage-pills 随之退役 */

/* 折叠层（字段路由）：阶段工作区的查阅层，默认收起 */
/* 折叠头走 .mk-section__summary（shared.css） */

/* 沙盘（深链次要入口）顶部条 */

/* 告警条样式（.orch-alert）随页级告警迁健康中心一并删除（2026-10-12） */

/* ================= 暗色模式（D1 补完）：编排图 ================= */
html[data-theme='dark'] {

  /* 阶段选择 chips：mk-pill 暗色基调由全局原语承接，无页面私有限定 */

  /* 折叠层（字段路由） */
  /* 折叠头基调由 .mk-section__summary--muted / :hover 提供（原 #afb1b6 即 --mk-muted 暗色值） */

  /* 沙盘顶部条返回按钮 */
}
</style>
<style>
/* ===== 总览：交互式流程图 / 逻辑图画布 ===== */
.orch-legend {
  display: inline-flex;
  align-items: center;
  gap: var(--wf-space-3);
  margin-right: 12px;
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
}
.orch-legend__item {
  display: inline-flex;
  align-items: center;
  gap: var(--wf-space-1);
}
.orch-legend__line {
  width: 18px;
  height: 0;
  border-top: 2px solid var(--mk-role-trunk);
}
.orch-legend__line--trunk { border-top-color: var(--mk-role-trunk); }
.orch-legend__line--base { border-top: 2px dashed var(--mk-role-base); }
.orch-legend__line--bypass { border-top: 2px dashed var(--mk-role-bypass); }

.orch-canvas {
  position: relative;
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  overflow: auto;
  padding: 28px 32px;
  /* 画布底（2026-12-09 框套框审计）：原先整块铺 --mk-surface-2 灰底 + 点阵，而它已经在
     一张白 .mk-card 里——「白卡 → 大面积灰块」正是材质铁律第 2 条禁掉的形态，且灰底上
     还要再放白节点卡，叠成四层。现在点阵直接印在卡面上（无底色）：节点卡是唯一一层
     浮起物，"画布"只作为点阵所在的空间，不再是一块灰板。 */
  background-image: radial-gradient(color-mix(in srgb, var(--mk-line) 90%, transparent) 1px, transparent 1px);
  background-size: 20px 20px;
}

.orch-diagram {
  position: relative;
  width: 100%;
  max-width: 1380px;
  min-width: 1080px;
  margin: auto;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 96px;
}

.orch-zone {
  position: relative;
  z-index: 2;
  width: 100%;
  padding: 20px 20px 18px;
  /* 分区框（2026-12-09 框套框审计）：画布不再是灰板，这一层也不再需要半透明白底——
     它与节点卡同为白底时两层的边界靠虚线框表达即可，否则又变成「白框里套白卡」。 */
  border-radius: var(--mk-radius-lg);
  /* 分区虚框同样铺在白底上：26% 主干蓝 + 发丝线色只剩一条淡到断开的轮廓。
     2026-12-11 浅色走查抬到 40%，仍弱于节点卡描边，保「分区」而非「容器」的层级。 */
  border: 1px dashed color-mix(in srgb, var(--mk-role-trunk) 40%, var(--mk-line));
}

.orch-zone__label {
  position: absolute;
  top: -10px;
  left: 16px;
  padding: 1px 10px;
  border-radius: var(--mk-radius-pill);
  border: 1px solid color-mix(in srgb, var(--mk-role-trunk) 35%, var(--mk-line));
  background: var(--mk-surface);
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  color: var(--mk-role-trunk-ink, var(--mk-muted));
}

.orch-svg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
  z-index: 1;
}
.orch-edge {
  stroke-width: 1.75;
  stroke-linecap: round;
  transition: stroke 0.15s ease, opacity 0.15s ease, stroke-width 0.15s ease;
}
.orch-edge--start { stroke: var(--mk-muted); }
.orch-edge--trunk { stroke: var(--mk-role-trunk); stroke-width: 2; }
.orch-edge--base { stroke: var(--mk-role-base); stroke-dasharray: 5 4; }
.orch-edge--bypass { stroke: var(--mk-role-bypass); stroke-dasharray: 4 4; }
.orch-edge.is-hot {
  stroke: var(--mk-blue);
  stroke-width: 2.5;
  opacity: 1;
}
.orch-edge.is-dim { opacity: 0.18; }
.orch-edge-dot { transition: fill 0.15s ease, opacity 0.15s ease; }
.orch-edge-dot--start { fill: var(--mk-muted); }
.orch-edge-dot--trunk { fill: var(--mk-role-trunk); }
.orch-edge-dot--base { fill: var(--mk-role-base); }
.orch-edge-dot--bypass { fill: var(--mk-role-bypass); }
.orch-edge-dot.is-hot { fill: var(--mk-blue); opacity: 1; }
.orch-edge-dot.is-dim { opacity: 0.18; }

.orch-edge-tag {
  position: absolute;
  transform: translate(-50%, -50%);
  z-index: 3;
  pointer-events: none;
  padding: 2px 8px;
  border-radius: var(--mk-radius-pill);
  border: 1px solid var(--mk-line);
  background: var(--mk-surface);
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
  white-space: nowrap;
  transition: opacity 0.15s ease;
}
.orch-edge-tag--base {
  border-color: color-mix(in srgb, var(--mk-role-base) 45%, var(--mk-line));
  color: var(--mk-role-base-ink, var(--mk-muted));
}
.orch-edge-tag--bypass {
  border-color: color-mix(in srgb, var(--mk-role-bypass) 45%, var(--mk-line));
}
.orch-edge-tag.is-dim { opacity: 0.2; }

.orch-tier--trunk {
  position: relative;
  z-index: 2;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
}

.orch-tier--support {
  position: relative;
  z-index: 2;
  width: 100%;
  display: grid;
  grid-template-columns: minmax(0, 1.45fr) minmax(0, 1fr);
  gap: var(--wf-space-6);
}

.orch-corridor {
  position: relative;
  z-index: 3;
  flex: 1 1 180px;
  min-width: 164px;
  max-width: 224px;
  display: flex;
  align-items: center;
  justify-content: center;
}
.orch-corridor--start {
  flex: 0 0 54px;
  min-width: 54px;
  max-width: 54px;
}

.orch-node {
  position: relative;
  z-index: 2;
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
  padding: 12px 14px;
  text-align: left;
  color: var(--mk-ink);
  cursor: pointer;
  /* 画布是白底、节点卡也是白底，发丝线色 #e6ebf4 在白底上对比只有 1.16:1——
     2026-12-11 浅色走查实测：三张主干卡和两张底座卡的侧边、圆角几乎看不见，
     卡片像浮在空白上的文字。这里只在本画布把描边混入 muted 墨色（约 1.9:1），
     不改进全局 --mk-line，避免影响其他白卡压灰底的页面。 */
  border: 1px solid color-mix(in srgb, var(--mk-muted) 34%, var(--mk-line));
  border-radius: var(--mk-radius-lg);
  background: var(--mk-surface);
  transition: border-color 0.15s ease, opacity 0.15s ease;
}
.orch-node:hover { border-color: var(--mk-blue); }

.orch-node--start {
  width: 112px;
  flex: 0 0 112px;
  align-items: center;
  justify-content: center;
  padding: 10px 14px;
  border-radius: var(--mk-radius-pill);
  text-align: center;
  cursor: default;
}
.orch-node--trunk {
  flex: 1 1 280px;
  min-width: 248px;
  max-width: 320px;
  border-top: 2px solid var(--mk-role-trunk);
}
.orch-node--bypass {
  border-style: dashed;
  border-color: color-mix(in srgb, var(--mk-role-bypass) 55%, var(--mk-line));
}
.orch-node--base {
  border-top: 2px solid var(--mk-role-base);
}

.orch-port {
  position: absolute;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  border: 1.5px solid var(--mk-muted);
  background: var(--mk-surface);
  pointer-events: none;
}
.orch-port--left { left: -4px; top: 50%; transform: translateY(-50%); }
.orch-port--right { right: -4px; top: 50%; transform: translateY(-50%); }

.orch-node__head { display: flex; align-items: center; gap: 7px; flex-wrap: nowrap; min-width: 0; }
.orch-node__idx {
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  color: var(--mk-role-trunk-ink, var(--mk-muted));
  font-variant-numeric: tabular-nums;
  flex: none;
}
.orch-node__title { font-size: var(--mk-fs-body); font-weight: 600; color: var(--mk-ink); white-space: nowrap; flex: none; }
.orch-node__id { font-size: var(--mk-fs-micro); color: var(--mk-faint); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.orch-node__pulse {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: var(--wf-space-1);
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  flex: none;
}
.orch-node__pulse.is-warn { color: var(--mk-role-trigger-ink); }
.orch-node__dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--mk-role-trigger);
  animation: orch-pulse-blink 2.4s ease-in-out infinite;
}
.orch-node__duty { margin: 0; font-size: var(--mk-fs-micro); line-height: 1.45; color: var(--mk-muted); }
.orch-node__parts { display: flex; flex-wrap: wrap; gap: 4px var(--wf-space-2); }
.orch-node__part {
  padding: 1px 6px;
  border-radius: var(--mk-radius-sm);
  border: 1px solid var(--mk-line);
  background: var(--mk-surface-2);
  font-size: var(--mk-fs-micro);
  color: var(--mk-ink);
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.orch-node__foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wf-space-2);
  flex-wrap: nowrap;
  margin-top: auto;
  padding-top: 7px;
  border-top: 1px solid var(--mk-line);
  font-size: var(--mk-fs-micro);
  color: var(--mk-faint);
}
/* 2026-12-12 高分辨率/全档位走查：计数串「9 Skill · 3 硬闸 · 4 决策门」在 2560/3840
   节点里仍被省略号切成「9 Skill · 3 硬闸 · 4 …」——最后一项恰好是决策门数量。
   节点宽由布局定死，改为允许这段计数按「·」折行（按钮留在右侧不拆）。 */
.orch-node__foot > span {
  min-width: 0;
  white-space: normal;
  line-height: 1.45;
  /* 只在「·」分隔处折行：overflow-wrap:anywhere 会把「决策门」拆成「决/策门」 */
  word-break: keep-all;
  overflow-wrap: normal;
}
.orch-node__enter {
  flex: none;
  white-space: nowrap;
  margin-left: auto;
}

.orch-edge-pill {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 3px;
  padding: 6px 10px;
  border: 1px solid var(--mk-role-trunk-line, var(--mk-line));
  border-radius: var(--mk-radius-md);
  background: var(--mk-surface);
  color: var(--mk-ink);
  font: inherit;
  cursor: pointer;
  transition: border-color 0.15s ease, opacity 0.15s ease;
}
.orch-edge-pill:hover,
.orch-edge-pill.is-hot {
  border-color: var(--mk-blue);
}
.orch-edge-pill:focus-visible { outline: none; box-shadow: var(--mk-focus-ring); }
.orch-edge-pill__title {
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  color: var(--mk-ink);
  white-space: nowrap;
}
.orch-edge-pill__meta {
  display: inline-flex;
  align-items: center;
  gap: var(--wf-space-1);
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.orch-edge-pill__dots {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}
.orch-edge-pill__dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
}

@keyframes orch-pulse-blink {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.35; }
}

.orch-diagram.is-focus .orch-node:not(.is-hot),
.orch-diagram.is-focus .orch-edge-pill:not(.is-hot) {
  opacity: 0.35;
}

/* 常规桌面（≤1500px，含侧栏展开的 1280 笔记本）：画布按容器收窄。
   原 1080px 下限 + 248px 主干卡 + 164px 走廊在 1280 视口会把 03 卡和仿真卡切出右缘；
   这里把节点/走廊/内边距统一降一档，让五块在一屏内完整可读。 */
@media (max-width: 1500px) {
  .orch-canvas { padding: 20px 24px; }
  .orch-zone { padding: 16px 16px 14px; }
  .orch-diagram { min-width: 0; gap: 36px; }
  .orch-node { padding: 10px 12px; }
  .orch-node--start { width: 96px; flex-basis: 96px; padding: 8px 10px; }
  .orch-node--trunk { flex: 1 1 220px; min-width: 200px; max-width: 280px; }
  .orch-corridor { flex: 1 1 120px; min-width: 96px; max-width: 150px; }
  .orch-corridor--start { flex: 0 0 44px; min-width: 44px; max-width: 44px; }
  .orch-tier--support { gap: 18px; grid-template-columns: minmax(0, 1.3fr) minmax(0, 1fr); }
  /* 卡片变窄后底栏的「N Skill · N 硬闸 · N 决策门」会顶到按钮被截成省略号；
     折行比截断好读，按钮仍靠右。 */
  .orch-node__foot { flex-wrap: wrap; row-gap: var(--wf-space-1); }
  .orch-node__foot > span { white-space: normal; overflow: visible; }
  .orch-node__enter { margin-left: auto; }
}

@media (prefers-reduced-motion: reduce) {
  .orch-node__dot { animation: none; }
}
</style>