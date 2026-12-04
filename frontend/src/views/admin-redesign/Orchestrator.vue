<template>
  <div class="mk-page mk-page--fill">
    <!-- 页头（newui/admin pagehead）：页名与侧栏条目一致（2026-10-26 走查：侧栏已改
         「字段流转」——看的是字段在 Skill 间怎么流，不是一张拓扑图；页头却还叫「编排图」）。
         2026-10-04 状态条退役，读数迁页首 KPI 带；2026-10-12 按用户走查再收一层：
         三张纯读数卡撤（阶段/Skill 进总览卡头 meta），无警时页头直接接页签（详见下方告警条注释） -->
    <!-- 2026-11-12 用户走查：页名下方不允许出现解释文案。2026-11-11 加的那行自述已删，
         页面信息只由页签与卡头承担（阶段分工在总览、逐字段契约在阶段内「字段路由」）。 -->
    <MkPageHead title="字段流转">
      <!-- 正常态安静：只在页头留一句极淡的口径；真检测到文件 ↔ 线上漂移时，
           换成琥珀胶囊，一跳进健康中心对应检查项。 -->
      <template #actions>
        <button
          v-if="driftCount > 0"
          type="button"
          class="orch-drift-pill"
          :title="`编排文件 / 契约声明与数据库登记有 ${driftCount} 项不一致，可到健康中心查看具体差异`"
          @click="goHealthDrift"
        >{{ driftCount }} 项声明不一致 · 去健康中心</button>
        <span
          v-else-if="!driftFailed && (orchCount || skillDefCount)"
          class="orch-head-meta"
          :title="defsFailed ? '运行时定义读取失败，读数不可用' : '编排文件份数 · 运行时定义条数（与总览的编排节点数不同源）'"
        >编排 {{ orchCount }} 份 · 定义 {{ defsFailed ? '—' : skillDefCount }} 条</span>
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
    <div class="orch-top-bar">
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
        >{{ stageTabLabel(s) }}<span class="tab__count" :title="`本阶段挂载 ${s.skills.length} 个编排 Skill（名册数，与字段旅程的步数不同源）`">{{ s.skills.length }} 个</span></button>
      </div>
      <div class="orch-global-search">
        <input
          v-model="globalFieldQuery"
          type="search"
          class="orch-global-search__input"
          placeholder="全局搜字段影响范围（如 taskMaterial / masteryClaim）"
          spellcheck="false"
        />
        <div v-if="globalFieldQuery.trim()" class="orch-global-search__menu">
          <button
            v-for="hit in globalSearchHits"
            :key="`${hit.stageId}:${hit.fieldId}`"
            type="button"
            class="orch-global-search__item"
            @click="inspectField(hit.fieldId)"
          >
            <span class="mono">{{ hit.fieldId }}</span>
            <span class="orch-global-search__meta">
              {{ hit.stageId }} · {{ hit.orphanKind === 'connected' ? '已接通' : hit.orphanKind === 'write-only' ? '只写未读' : '只读' }}
            </span>
          </button>
          <div v-if="!globalSearchHits.length" class="orch-global-search__empty">
            未找到匹配字段（共索引 {{ globalFieldIndex.length }} 条）
          </div>
        </div>
      </div>
    </div>

    <!-- ===== 总览：全旅程 odg 画布（newui/admin odg-canvas 形态）=====
         五阶段并列列（阶段头 + Skill 节点 + 入/出参 chip + 产出字段），
         列间 SVG 三次贝塞尔连线（仅箭头：字段明细由列脚 outs 行 +
         「字段旅程」页签两处承载，边标签曾以 6 行字段名画在 120px 间隙里压住
         相邻列节点文字——实测四条边全相交，2026-10-04 撤），layoutOrch 在
         渲染/窗口 resize 时重算；点 Skill 节点进入该技能详情二级页（原型 open-skill）。 -->
    <div v-if="stages.length" v-show="pane === 'overview'" id="orch-pane-overview" role="tabpanel" aria-labelledby="orch-tab-overview" class="orch-pane orch-overview">
      <section class="mk-card mk-card--fill orch-odg-page">
      <div class="mk-card__head">
        <!-- 卡题 2026-10-05 改名：原「字段数据旅程」与「字段旅程」页签撞车（两处都自称旅程）——
             本卡是五阶段全貌，归属「总览」；单阶段旅程图归「字段旅程」页签 -->
        <h3 class="mk-card__title">管线总览</h3>
        <!-- 2026-10-12：原页首「阶段 / Skill」两张读数卡收进卡头右组（列表卡头统一语法：
             计数 meta 归 head-right）——单行不占画布高度。阶段数画布五列可见这里点明（窄屏
             画布横向滚动时兜底）；Skill 总数是本页唯一非显然读数，title 保留 F8-4 三源口径 -->
        <div class="mk-card__head-right">
          <span class="orch-layer-legend">
            <i class="orch-legend-chip orch-legend-chip--llm">主 LLM</i>
            <i class="orch-legend-chip orch-legend-chip--code">代码硬闸</i>
            <i class="orch-legend-chip orch-legend-chip--decision">可选决策门</i>
          </span>
          <span v-if="stages.length" class="mk-card__meta" :title="skillKpiTitle">{{ stages.length }} 阶段 · {{ totalSkills }} 个编排节点</span>
          <!-- 溢出提示（2026-11-02 评审：139% 下五列被两侧裁掉却「无处可看」）：一度写成卡头
               一行「画布比可视区宽，可拖动画布平移」。2026-11-02 二次走查撤掉——它是在教
               读者怎么操作画布，而拖动手势本身就是布局的可供性。同一句改挂到画布容器的
               title 上（见 .orch-odg-scroll 绑定的 :title），悬停仍能读到，不占版面。 -->
          <!-- 画布缩放（2026-10-13 用户：居中 / 可拖动 / 可放大）：**滚轮直接缩放**，连续无档位
               （触控板双指捏合走同一条，浏览器把它合成 ctrlKey 的 wheel）；指针处为锚点。
               放大后按钮文案带出「适应宽度」动作（2026-11-02 评审）：原先只有一枚百分比读数，
               被裁掉的两侧没有可见的收束入口 -->
          <!-- 2026-11-11（困惑测试 #52）：默认档原先只有裸「100%」，紧挨读数 meta 被读成覆盖率/健康度。
               带出「缩放」二字并补 title；放大态文案（点击复位）沿用 2026-11-02 评审。 -->
          <button
            type="button"
            class="mk-btn mk-btn--sm orch-odg-zoom__val"
            :title="odgZoom === 1 ? '当前缩放比例 100%，点击复位' : '点击复位到 100%'"
            @click="odgZoom = 1"
          >
            {{ odgZoom === 1 ? '缩放 100%' : `适应宽度 · ${Math.round(odgZoom * 100)}%` }}
          </button>
        </div>
      </div>
      <div class="orch-overview-body">
      <div
        ref="odgScrollEl"
        class="orch-odg-scroll"
        :class="{ 'is-panning': odgPanning }"
        :title="odgOverflowX ? '画布比可视区宽，可拖动画布平移' : undefined"
        @pointerdown="onOdgPointerDown"
        @pointermove="onOdgPointerMove"
        @pointerup="onOdgPointerUp"
        @pointercancel="onOdgPointerUp"
        @click.capture="onOdgClickCapture"
        @wheel.prevent="onOdgWheelZoom"
      >
        <div ref="odgCanvasEl" class="orch-odg-canvas orch-topo-canvas" :style="odgCanvasStyle">
          <!-- 真实拓扑（2026-12-02）：主干 goal → path → teaching；profile 是横跨主干的
               共享状态层（不是第 4 步）；simulation 是外围仿真驱动层（不是第 5 步）。
               边上的数据包 = 上游 exit 字段按数据族分组，点击进入该阶段字段旅程并聚焦该族。
               悬停任一 Agent / 数据包只点亮直接收发对象，其余降到 20%。 -->
          <div class="orch-topo" :class="{ 'is-focus': !!topoHover }" @mouseleave="topoHover = ''">
            <div class="orch-topo__trunk">
              <template v-for="(id, idx) in trunkStageIds" :key="id">
                <button
                  type="button"
                  class="orch-agent"
                  :class="{ 'is-hot': topoHot(id) }"
                  :title="`检视 ${id} 三层节点与字段`"
                  @mouseenter="topoHover = id"
                  @click="inspectStage(id)"
                >
                  <span class="orch-agent__role">主干 {{ idx + 1 }}</span>
                  <strong class="orch-agent__id mono">{{ id }}-agent</strong>
                  <span class="orch-agent__name">{{ stageOf(id)?.name || STAGE_LABELS[id] }}</span>
                  <span class="orch-agent__meta">{{ stageOf(id)?.skills.length || 0 }} 个 Skill</span>
                  <span class="orch-agent__layers">
                    <i class="orch-layer-pill orch-layer-pill--llm">LLM {{ stageOf(id)?.skills.length || 0 }}</i>
                    <i v-if="gateSummaryOf(id)?.codeGates" class="orch-layer-pill orch-layer-pill--code">硬闸 {{ gateSummaryOf(id)?.codeGates }}</i>
                    <i
                      v-if="gateSummaryOf(id)?.decisionGates"
                      class="orch-layer-pill orch-layer-pill--decision"
                      :class="{ 'is-active': gateOverview?.decisionEnabled && gateOverview?.decisionConfigured }"
                    >决策 {{ gateSummaryOf(id)?.decisionGates }}</i>
                  </span>
                  <span class="orch-agent__hint">检视详情 →</span>
                </button>
                <div
                  v-if="idx < trunkStageIds.length - 1"
                  class="orch-link"
                  :class="{ 'is-hot': topoHot(`edge:${id}-${trunkStageIds[idx + 1]}`) }"
                  @mouseenter="topoHover = `edge:${id}-${trunkStageIds[idx + 1]}`"
                >
                  <span class="orch-link__line" aria-hidden="true"></span>
                  <div class="orch-link__packets">
                    <button
                      v-for="p in edgePackets(id, trunkStageIds[idx + 1])"
                      :key="p.family"
                      type="button"
                      class="orch-packet"
                      :style="{ '--hz': p.hue }"
                      :title="`${p.family} · ${id} 共产出 ${p.count} 个字段，其中 ${p.handoff} 个移交给 ${trunkStageIds[idx + 1]}。可检视字段明细`"
                      @click.stop="inspectPacket(id, trunkStageIds[idx + 1], p.family)"
                      @mouseenter.stop="topoHover = `edge:${id}-${trunkStageIds[idx + 1]}`"
                    >
                      <i class="orch-packet__dot" :style="{ background: p.hue }"></i>
                      <span class="orch-packet__name mono">{{ p.family }}</span>
                      <b class="orch-packet__count">{{ p.count }}</b>
                    </button>
                  </div>
                </div>
              </template>
            </div>

            <div
              class="orch-topo__shared"
              :class="{ 'is-hot': topoHot('shared') }"
              @mouseenter="topoHover = 'shared'"
            >
              <span class="orch-shared-rail" aria-hidden="true"></span>
              <span class="orch-shared-conn orch-shared-conn--path" aria-hidden="true"></span>
              <span class="orch-shared-conn orch-shared-conn--teaching" aria-hidden="true"></span>
              <button
                type="button"
                class="orch-agent orch-agent--profile"
                :class="{ 'is-hot': topoHot('profile') }"
                title="profile-agent：贯穿全程的共享画像 / 负荷状态中枢，不是主干第 4 步"
                @mouseenter.stop="topoHover = 'profile'"
                @click="inspectStage('profile')"
              >
                <span class="orch-agent__role">共享状态层</span>
                <strong class="orch-agent__id mono">profile-agent</strong>
                <span class="orch-agent__name">贯穿 path / teaching</span>
                <span class="orch-agent__meta">读写共享画像 · 负荷 · {{ profileStage?.skills.length || 0 }} 个 Skill</span>
                <span class="orch-agent__layers">
                  <i class="orch-layer-pill orch-layer-pill--llm">LLM {{ profileStage?.skills.length || 0 }}</i>
                  <i v-if="gateSummaryOf('profile')?.codeGates" class="orch-layer-pill orch-layer-pill--code">硬闸 {{ gateSummaryOf('profile')?.codeGates }}</i>
                  <i
                    v-if="gateSummaryOf('profile')?.decisionGates"
                    class="orch-layer-pill orch-layer-pill--decision"
                    :class="{ 'is-active': gateOverview?.decisionEnabled && gateOverview?.decisionConfigured }"
                  >决策 {{ gateSummaryOf('profile')?.decisionGates }}</i>
                </span>
                <span class="orch-agent__hint">不是主干第 4 步</span>
              </button>
            </div>

            <div class="orch-topo__sim" :class="{ 'is-hot': topoHot('simulation') }">
              <button
                type="button"
                class="orch-agent orch-agent--sim"
                :class="{ 'is-hot': topoHot('simulation') }"
                title="simulation-agent：在外侧调用与评测主干的仿真驱动层，不是主干第 5 步"
                @mouseenter.stop="topoHover = 'simulation'"
                @click="inspectStage('simulation')"
              >
                <span class="orch-agent__role">外围驱动层</span>
                <strong class="orch-agent__id mono">simulation-agent</strong>
                <span class="orch-agent__name">调用 / 评测主干</span>
                <span class="orch-agent__meta">{{ simulationStage?.skills.length || 0 }} 个 Skill</span>
                <span class="orch-agent__hint">独立于业务链路</span>
              </button>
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
    <!-- 三层机制提到阶段页顶部（2026-12-05 用户走查 Request D）：它原只活在右侧检视抽屉里，
         点开才看得到、收起就忘，而它恰是理解「本阶段字段由谁产出、谁在把关」的第一性问题。
         三张结构化卡片平铺，一处讲完，抽屉里不再复读。 -->
    <StageMechanismCards :stage="current || null" :gate-overview="gateOverview" />

    <!-- 二级页签（阶段内）：字段流转 / 字段路由 两枚并列。
         2026-12-05 改名：「字段旅程」→「字段流转」——旧名与卡头「字段路由与流转」、
         页头「字段流转」三处都自称旅程，读者分不清哪个是总览哪个是明细。
         声明漂移不在这两枚页签里：并回健康中心检查项（field-routing / field-routing-contract）。
         右端「查看编排文件」是字段路由的唯一声明源入口：只读查看 + 复制路径，
         修改仍走仓库 / AI 工作流。 -->
    <div class="orch-subtabs-row">
      <div class="tabs orch-subtabs" role="tablist" aria-label="阶段视图" @keydown="onSubTabKeydown">
        <button
          v-for="sp in SUB_PANES"
          :key="sp.id"
          :id="`orch-tab-${sp.id}`"
          type="button" role="tab" class="tab"
          :aria-selected="pane === sp.id"
          :aria-controls="`orch-pane-${sp.id}`"
          :tabindex="pane === sp.id ? 0 : -1"
          @click="pane = sp.id"
        >{{ sp.label }}</button>
      </div>
      <button
        v-if="current"
        type="button"
        class="mk-btn mk-btn--sm orch-subtabs__action"
        title="只读查看本阶段编排文件。弹窗内可复制路径。修改请走仓库 / AI 工作流"
        @click="openOrchestrationFile"
      >查看编排文件</button>
    </div>
    <!-- 流转工作台（2026-12-05 用户走查 Request D）：默认分组表，连线图作为可切换视图。
         表格是给第一次打开这页的人看的——他们在查「某个字段谁产出、交给谁」，
         需要可读的清单；连线图给要看整体串联形状的人。 -->
    <div
      v-if="current && visitedPanes.has('journey')"
      v-show="pane === 'journey'"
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
        :reload-tick="flowKey"
        @changed="onRoutingChanged"
        @stage="onStageChange"
        @open-field="(c) => inspectField(c.fieldId)"
      />
    </div>
    <section v-if="current && visitedPanes.has('routing')" v-show="pane === 'routing'" id="orch-pane-routing" role="tabpanel" aria-labelledby="orch-tab-routing" class="mk-card mk-card--fill orch-pane orch-routing">
      <div class="mk-card__head">
        <h3 class="mk-card__title">字段路由</h3>
      </div>
      <FieldRoutingTable ref="routingRef" :stage="active" :focus-skill="focusSkill" @changed="onRoutingChanged" @inspect="inspectField" />
    </section>
    </div><!-- /orch-stage-view -->

    <!-- 检视抽屉挂在页级：它既要服务总览（阶段/数据包），也要服务字段路由表（行点击），
         留在总览容器里会被 v-show 一起藏掉（2026-12-03 实测抽屉 0×0）。 -->
      <OrchestratorInspectorDrawer
        class="orch-inspector-drawer"
        :mode="inspectorMode"
        :stage="inspectedStage"
        :stage-flow="inspectedStageFlow"
        :packet="inspectedPacket"
        :blast-radius="inspectedBlastRadius"
        :gate-overview="gateOverview"
        @close="closeInspector"
        @open-journey="onDrawerOpenJourney"
        @open-routing="onDrawerOpenRouting"
        @open-file="onDrawerOpenFile"
        @select-field="inspectField"
        @copy-locator="copyFieldLocator"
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
import { computed, nextTick, onActivated, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { dataSource } from './store'
import { liveTopoNodes, liveSkillCatalog, liveSkillProfiles, liveLoading, liveFailures, reloadLiveTopology, liveRefreshSeq } from './live'
import { adminRuntimeDefinitionsApi, adminFieldRoutingsApi } from '@/api/adminApi'
import FieldRoutingTable from './FieldRoutingTable.vue'
import StageFlowBoard from './StageFlowBoard.vue'
import StageMechanismCards from './StageMechanismCards.vue'
import OrchestratorInspectorDrawer, { type GateTelemetryOverview } from './OrchestratorInspectorDrawer.vue'
import { buildFieldBlastRadius, buildGlobalFieldIndex, searchGlobalFields } from './orchestratorSearch'
import { resolveVisualScale } from '@/utils/zoom'
import MkEmptyState from '@/components/mk/MkEmptyState.vue'
import MkPageHead from '@/components/mk/MkPageHead.vue'
import MkLoading from '@/components/mk/MkLoading.vue'
import MockSkeletonTable from './SkeletonTable.vue'
import { STAGE_LABELS, buildStageFlow, driftFieldIdsOf, groupChips, type DefStepLike, type StageFlow } from './dataFlow'
import type { StageDetailLike } from './fieldFlowLayout'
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
type OrchSubPane = 'journey' | 'routing'
type OrchPane = 'overview' | OrchSubPane
const SUB_PANES: Array<{ id: OrchSubPane; label: string }> = [
  // 2026-12-05 用户走查 Request D：首视图改为「字段流转」——它现在是分组表（默认）
  // 与连线图（可切换）两种形态，一行一个字段、能读、能查。
  // 原「字段旅程」名与页头「字段流转」、卡头「字段路由与流转」三处都自称旅程，已统一。
  { id: 'journey', label: '字段流转' },
  { id: 'routing', label: '字段路由' },
]
const pane = ref<OrchPane>('overview')
/** 当前 pane 的可读名（无阶段数据兜底面板的 aria-label 用） */
const paneLabel = computed(() => {
  if (pane.value === 'overview') return '总览'
  return SUB_PANES.find((p) => p.id === pane.value)?.label ?? ''
})
/* 页签键盘契约（审核 #97）：roving tabindex（仅选中项可 Tab 进入）+ 左右方向键循环切换并移动焦点，
   兑现 role=tablist/role=tab 的 ARIA tabs 语义。实现已抽到 @/utils/rovingTablist，
   一级（总览+阶段）、二级（阶段内子视图）与其它页面的页签行共用同一份。 */
function onTopTabKeydown(e: KeyboardEvent) {
  onTabRowKeydown(e, (i) => {
    if (i === 0) goOverview()
    else {
      const s = stages.value[i - 1]
      if (s) selectStageTab(s.id)
    }
  })
}
function onSubTabKeydown(e: KeyboardEvent) {
  onTabRowKeydown(e, (i) => {
    const sp = SUB_PANES[i]
    if (sp) pane.value = sp.id
  })
}
function goOverview() {
  pane.value = 'overview'
}
/** 阶段默认视图（2026-12-03）：单步直出的阶段直接落字段路由表（1 次点击到字段详情）；
    只有 path / teaching 内部有多步流转，进入时默认看字段旅程连线。 */
function defaultSubPane(_id: string): OrchSubPane {
  /* 2026-12-05 用户走查 Request D：原先 path / teaching 才落「旅程」（那时它是画布，
     单步阶段画出来只有一张卡，不如直接看路由表）。现在首视图是分组表——每个阶段
     都有一份能逐行读的字段清单，与步数多少无关，故统一落「字段流转」。
     想看路由矩阵再点第二枚页签。 */
  return 'journey'
}
/** 阶段页签：切过去并落在该阶段默认视图。 */
function selectStageTab(id: string) {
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
/** 字段路由面板的编排文件弹窗宿主：入口在阶段页签行，弹窗仍由面板持有（数据与保存动作都在那边） */
const routingRef = ref<{ openOrchestration: () => void } | null>(null)
function openOrchestrationFile() {
  if (!visitedPanes.value.has('routing')) {
    visitedPanes.value = new Set<OrchPane>([...visitedPanes.value, 'routing'])
  }
  void nextTick(() => routingRef.value?.openOrchestration())
}
/** 图内锚点跳转切阶段：同步 active（tab 高亮跟随） */
function onStageChange(s: string) {
  active.value = s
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
  // ?tab= 语义:overview(缺省)/journey/routing;legacy:topology→旅程,
  // field-routings→字段路由（历史深链仍可用）,
  // sandbox→总览（2026-10-05 沙盘契约下线,内容已被 总览/字段旅程/字段路由 覆盖）。
  // 2026-12-02 治理页签撤除：旧 ?tab=governance / drift 深链落总览并清掉脏参数。
  const knownTab = qTab === '' || qTab === 'routing' || qTab === 'journey' || qTab === 'topology' || qTab === 'field-routings'
  if (qTab === 'routing' || qTab === 'field-routings') pane.value = 'routing'
  else if (qTab === 'journey' || qTab === 'topology') pane.value = 'journey'
  // 只带 ?skill=（Skill 详情跳来查该 Skill 的字段）：一律落字段路由，那是能按 Skill 收窄的视图
  else if (focusSkill.value) pane.value = 'routing'
  // 只带 ?stage= 的深链：落该阶段的默认视图（单步阶段 = 字段路由，多步 = 旅程）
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
})
// 阶段清单与运行时定义按真实源拉取（初始 onMounted 时后端可能尚未就绪，切换后重试）
watch(dataSource, () => {
  void loadStages()
  void loadGateTelemetry()
  if (!defsLoaded.value) void loadDefinitions()
  if (!driftReport.value.items.length) void loadDrift()
})

/* 顶栏固定「刷新」驱动本页自有域（2026-10-16）：这三个域不在 boot 域内，原先靠本页
   页头的第二颗刷新钮重拉；现在页头钮已撤，改为 watch 顶栏刷新广播（liveRefreshSeq 在
   loadLiveData(true) 里自增）。拓扑/目录本就是 boot 域，顶栏那次已一并刷新。 */
watch(liveRefreshSeq, () => {
  void Promise.all([loadDefinitions(), loadStages(), loadDrift(), loadGateTelemetry()])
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
  // 只带进字段路由视图：切到别处后这个预填提示已经没有落点了（否则再点回路由会突然被塞一个关键词）
  if (p !== 'routing') delete q.routingSkill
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
/** promptRole 人话表（后端 yaml-vocabulary 单源，随 getStageDetail 下发一次）：
 *  分组字段表的「必填性」列消费它，前端不再各写一份。 */
const promptRoleMeta = ref<Array<{ id: string; label: string; hint: string }>>([])
async function loadStageFlows() {
  const ids = ['goal', 'path', 'teaching', 'profile', 'simulation']
  const details: Record<string, StageDetailLike | null> = {}
  await Promise.allSettled(ids.map(async (id) => {
    const res = await adminFieldRoutingsApi.getStageDetail(id)
    details[id] = (res.data?.data as StageDetailLike) || null
  }))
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
    const def = defById.value.get(`${id}-agent`) as { steps?: unknown[] } | undefined
    out[id] = buildStageFlow(id, detail, details, (def?.steps || []) as DefStepLike[], names)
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

/* ===== 全局字段检索 + 右侧检视抽屉 ===== */
const globalFieldQuery = ref('')
const globalFieldIndex = computed(() => buildGlobalFieldIndex(stageFlowById.value, new Set(driftFieldIds.value)))
const globalSearchHits = computed(() => searchGlobalFields(globalFieldIndex.value, globalFieldQuery.value))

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

function inspectStage(id: string) {
  inspectorMode.value = 'stage'
  inspectedStageId.value = id
  inspectedPacket.value = null
  inspectedFieldId.value = ''
}
function inspectPacket(fromId: string, toId: string, family: string) {
  inspectorMode.value = 'packet'
  inspectedPacket.value = { fromId, toId, family }
  inspectedStageId.value = ''
  inspectedFieldId.value = ''
}
function inspectField(fieldId: string) {
  inspectorMode.value = 'field'
  inspectedFieldId.value = fieldId
  inspectedStageId.value = ''
  inspectedPacket.value = null
  globalFieldQuery.value = ''
  /* 2026-12-03：字段路由表行点击不再跳回总览——抽屉叠在当前阶段视图上，
     关掉抽屉仍停在同一阶段的字段表，查下一条不丢上下文。 */
}
function closeInspector() {
  inspectorMode.value = null
}
/** 字段定位（复制给 AI）：文件 + 字段声明 + 当前血缘契约，与字段旅程抽屉同一份口径。
    2026-12-03：字段路由行直达抽屉后，不必再先进画布、展开分组才能拿到这段定位。 */
function copyFieldLocator() {
  const br = inspectedBlastRadius.value
  if (!br) return
  const stageId = br.stages[0]?.stageId || active.value
  const text = [
    `# 文件：prompts/orchestration/${stageId}.yaml`,
    `# 字段声明：fields[fieldId=${br.fieldId}]`,
    `# 字段说明：${br.description || '—'}`,
    `# 数据族：${br.family} · 类型：${br.valueType || '未声明'}`,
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
  pane.value = 'routing'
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
const profileStage = computed(() => stageOf('profile'))
const simulationStage = computed(() => stageOf('simulation'))

/** 边上的数据包：上游阶段产出的数据族（计数与单阶段图例同源）；
    只保留确有字段移交给下游的族。count = 该族产出字段数，handoff = 实际移交数。 */
interface TopoPacket { family: string; hue: string; count: number; handoff: number }
function edgePackets(fromId: string, toId: string): TopoPacket[] {
  const flow = stageFlowById.value[fromId]
  if (!flow || flow.exitTo?.stageId !== toId) return []
  const handoffByFamily = new Map(groupChips(flow.exit).map((g) => [g.family, g.count]))
  return flow.families
    .filter((f) => (handoffByFamily.get(f.name) || 0) > 0)
    .slice(0, 4)
    .map((f) => ({ family: f.name, hue: f.hue, count: f.count, handoff: handoffByFamily.get(f.name) || 0 }))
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
  goal: ['goal', 'edge:goal-path', 'path'],
  path: ['path', 'edge:goal-path', 'edge:path-teaching', 'goal', 'teaching', 'shared'],
  teaching: ['teaching', 'edge:path-teaching', 'path', 'shared'],
  profile: ['profile', 'shared', 'path', 'teaching'],
  simulation: ['simulation', 'teaching'],
  'edge:goal-path': ['edge:goal-path', 'goal', 'path'],
  'edge:path-teaching': ['edge:path-teaching', 'path', 'teaching'],
  shared: ['shared', 'profile', 'path', 'teaching'],
}
function topoHot(key: string) {
  const hot = TOPO_HOT[topoHover.value]
  return !hot || hot.includes(key)
}

/** 总览拓扑节点点击：进入该阶段的字段旅程（比列目录更直接；Skill 详情仍从旅程卡头进入） */
function openStageOverview(id: string) {
  pendingFocusFamily.value = ''
  active.value = id
  pane.value = 'journey'
}

/* ===== 总览 odg 画布（2026-10-13 缩放 / 平移沿用） =====
   拓扑节点与数据包是 DOM 绘制，不再需要按列量测 SVG 连线；保留缩放/平移与溢出提示。 */
const odgCanvasEl = ref<HTMLElement | null>(null)
const odgSvgEl = ref<SVGSVGElement | null>(null)

/** 历史连线测量入口：拓扑改为 DOM 绘制后不再注入 SVG，保留空实现供缩放/宽度调度复用。 */
function layoutOrch() {
  void odgSvgEl.value
}

/* ===== 总览画布缩放（2026-10-13 用户：居中 / 可拖动 / 可放大）=====
   用 zoom 而不是 transform: scale —— zoom 参与布局，放大后滚动区出现**真实**滚动范围
   （transform 只是视觉放大，滚不到被"放大到框外"的部分）；且实测列的自有坐标
   （offsetLeft/offsetWidth）不随 zoom 变，连线与列不会错位，无需随缩放重算 SVG。
   宽度必须由 JS 给 px（见 odgCanvasStyle 注释）。 */
/* 缩放范围只做安全夹逼，**不设档位**：滚轮连续缩放（用户拍板「不要固定比例」）。
   下限 0.25 保证五列仍肉眼看得出结构，上限 3 之后画布已远超一屏、再放大只增滚动量。 */
const ODG_ZOOM_MIN = 0.25
const ODG_ZOOM_MAX = 3
/** 滚轮 → 缩放比：指数曲线（每格 deltaY=100 ≈ ×1.16），手感与地图/画布类工具一致 */
const ODG_ZOOM_WHEEL_K = 0.0015
const odgZoom = ref(1)
/** 画布基准宽 = 滚动区内容宽（clientWidth − 左右 padding），zoom=1 时的可视宽 */
const odgBaseW = ref(0)
/** 画布是否比可视区宽（放大后 / 窄档 100% 都会命中）：驱动卡头的溢出提示与「适应宽度」入口。
    放大后画布两轴都有真实滚动范围（zoom 参与布局），但滚动条是叠加式的、截图与静止画面里看不见，
    所以「两侧还有内容」这件事必须由量出来的溢出量说出口，不能指望滚动条自己表达。 */
const odgOverflowX = ref(false)
function sampleOdgOverflow() {
  const el = odgScrollEl.value
  if (!el) return
  odgOverflowX.value = el.scrollWidth - el.clientWidth > 1
}
/* 宽度为什么必须显式给 px：zoom 的百分比语义会把 `width: 100%` 钉死在容器宽
   （实测 50%~200% 下画布可视宽恒为容器宽，缩小时根本看不出变小）。撤掉画布级
   min-width 后语义变得干净：**指定 px = 画布自有宽，肉眼宽 = 自有宽 × zoom**——
   于是给「基准宽」的定值即可，任何缩放比例的列自有坐标都等于 100% 那套（连线因此不用重算）。 */
const odgCanvasStyle = computed(() => ({
  zoom: String(odgZoom.value),
  /* 2026-12-03 宽屏走查：100% 时不再写死量到的基准宽——首帧/后台标签页量到的
     1695px 会被缓存到下次 resize，4K 下画布只占半屏、窄屏又超出可视区。
     100% 直接用容器宽（CSS width:100%），只有真正缩放后才用 px 基准宽。 */
  width: odgZoom.value === 1 ? '100%' : odgBaseW.value ? `${odgBaseW.value}px` : '100%',
}))
/** 缩放比例安全夹逼（滚轮连续缩放，只夹上下限、不吸附档位） */
function setOdgZoom(z: number) {
  /* 2026-12-03 走查：组件被 KeepAlive 缓存、窗口在其它页时改过尺寸，
     odgBaseW 可能还是旧视口的宽（实测 1600 下残留 3600 的 3247px，
     一滚轮就把画布放大到 4066px）。起缩前先按当前容器重测。 */
  sampleOdgBaseW()
  odgZoom.value = Math.min(ODG_ZOOM_MAX, Math.max(ODG_ZOOM_MIN, z))
}
/** 基准宽从容器算（自动扣掉 scoped 样式里的左右内边距，不留魔法数），
    只在量得到宽度时更新——隐藏态（v-show → display:none）clientWidth 为 0，不能把它写成 0 */
function sampleOdgBaseW() {
  const el = odgScrollEl.value
  if (!el || !el.clientWidth) return
  const cs = getComputedStyle(el)
  const pad = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0)
  odgBaseW.value = Math.max(0, Math.round(el.clientWidth - pad))
}
/** 滚轮缩放（触控板双指捏合同样派发 wheel，Chrome 会带上 ctrlKey）：以指针为锚点——
    缩放前后让指针下的那一点停在原地，否则放大后视野会一路漂向左上角。
    连续缩放：比例按 deltaY 指数变化，不吸附任何档位。 */
async function onOdgWheelZoom(e: WheelEvent) {
  const el = odgScrollEl.value
  const canvas = odgCanvasEl.value
  if (!el || !canvas) return
  /* deltaMode 归一：0=像素（多数鼠标/触控板），1=行（Firefox 鼠标），2=页 */
  const raw = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY
  const before = odgZoom.value
  setOdgZoom(before * Math.exp(-raw * ODG_ZOOM_WHEEL_K))
  const next = odgZoom.value
  if (next === before) return
  const r0 = canvas.getBoundingClientRect()
  const ax = (e.clientX - r0.left) / r0.width
  const ay = (e.clientY - r0.top) / r0.height
  odgZoom.value = next
  await nextTick()
  const r1 = canvas.getBoundingClientRect()
  /* rect 差值是视觉 px，scrollLeft 是逻辑 px；`.ac` 的 1.15/1.3 必须除掉。 */
  const pageZoom = resolveVisualScale(el) || 1
  el.scrollLeft += ax * (r1.width - r0.width) / pageZoom
  el.scrollTop += ay * (r1.height - r0.height) / pageZoom
}

/* ===== 总览画布抓取式拖动平移（2026-10-13）=====
   五列在窄档（<1600：5×196 + 4×48 = 1172）超出卡宽，原先只能拨横滚条才见第 4-5 列。
   补「按住拖动」平移：空白与节点上都能起手，位移 ≤ 4px 仍按点击处理（节点点击进 Skill
   详情不受影响）；触摸指针交还原生滚动，不抢手势。 */
const odgScrollEl = ref<HTMLElement | null>(null)
const odgPanning = ref(false)
let odgPanStart: { x: number; y: number; left: number; top: number; id: number; moved: boolean; zoom: number } | null = null
/* 拖动后浏览器仍会补发一次 click（落点可能在节点上）→ 捕获阶段吞掉，避免误进详情 */
let odgSuppressClick = false

function onOdgPointerDown(e: PointerEvent) {
  const el = odgScrollEl.value
  if (!el || e.button !== 0 || e.pointerType === 'touch') return
  odgPanStart = {
    x: e.clientX, y: e.clientY,
    left: el.scrollLeft, top: el.scrollTop,
    id: e.pointerId, moved: false,
    zoom: resolveVisualScale(el) || 1
  }
}

function onOdgPointerMove(e: PointerEvent) {
  const el = odgScrollEl.value
  if (!el || !odgPanStart || e.pointerId !== odgPanStart.id) return
  const dx = (e.clientX - odgPanStart.x) / odgPanStart.zoom
  const dy = (e.clientY - odgPanStart.y) / odgPanStart.zoom
  if (!odgPanStart.moved) {
    if (Math.abs(dx) + Math.abs(dy) < 4) return
    odgPanStart.moved = true
    odgPanning.value = true
    /* 指针捕获失败不致命（合成事件/指针已释放时浏览器会抛 NotFoundError）——平移本身照走 */
    try { el.setPointerCapture(e.pointerId) } catch { /* noop */ }
    /* 起手那一下 mousedown 已触发文本选择：进平移态时清掉，避免拖动拖出满屏蓝 */
    window.getSelection()?.removeAllRanges()
  }
  el.scrollLeft = odgPanStart.left - dx
  el.scrollTop = odgPanStart.top - dy
  e.preventDefault()
}

function onOdgPointerUp(e: PointerEvent) {
  if (!odgPanStart || e.pointerId !== odgPanStart.id) return
  const moved = odgPanStart.moved
  const el = odgScrollEl.value
  if (el?.hasPointerCapture?.(e.pointerId)) {
    try { el.releasePointerCapture(e.pointerId) } catch { /* noop */ }
  }
  odgPanStart = null
  odgPanning.value = false
  if (moved) {
    odgSuppressClick = true
    setTimeout(() => { odgSuppressClick = false }, 0)
  }
}

function onOdgClickCapture(e: MouseEvent) {
  if (!odgSuppressClick) return
  odgSuppressClick = false
  e.stopPropagation()
  e.preventDefault()
}

/* 连线重算：原先经 requestAnimationFrame 延迟，实测遮挡/后台窗口下 rAF 会被节流甚至停摆，
   于是容器宽度变了连线仍停在旧坐标（走查：resize 后箭头错位）→ 改直接重算：一次布局只读
   五列的 offsetLeft/offsetWidth 再写一次 SVG innerHTML，开销可忽略。
   统一出口 scheduleOdgLayout：0ms 宏任务去抖 + **等到布局吃进新宽度再量**。
   为什么不能量一次就算：写 `canvas.style.width` 之后，布局（以及列的最终位置）要等到下一次
   绘制才刷新——离屏/内置渲染下实测 ~60ms，其间读 offsetWidth 拿到的是旧几何，连线就滞后一档
   （症状：末条边差 2–6px，且此后没有事件再触发重算，看着像"永久错位"）。判据用
   「画布自有宽 === 基准宽」（两者在同一趟布局里生效，是"新宽度已落地"的可靠信号），
   最多等 ~160ms 就照常画，绝不死等。 */
let odgLayoutTimer: ReturnType<typeof setTimeout> | null = null
function layoutOrchWhenSettled(attempt = 0) {
  const canvas = odgCanvasEl.value
  const want = odgBaseW.value
  const settled = !canvas || !want || Math.abs(canvas.offsetWidth - want) < 1
  if (settled || attempt >= 8) {
    layoutOrch()
    /* 溢出量与连线同源同节奏：缩放/列宽落地后一起量（滚动条出现与否会改 clientWidth） */
    sampleOdgOverflow()
    return
  }
  odgLayoutTimer = setTimeout(() => {
    odgLayoutTimer = null
    layoutOrchWhenSettled(attempt + 1)
  }, 20)
}
function scheduleOdgLayout() {
  if (odgLayoutTimer) clearTimeout(odgLayoutTimer)
  odgLayoutTimer = setTimeout(() => {
    odgLayoutTimer = null
    layoutOrchWhenSettled()
  }, 0)
}
function onOdgResize() {
  scheduleOdgLayout()
}
/* 画布列宽随容器变化（侧栏折叠、页签 v-show 切换、4K 舒展档）→ 连线必须跟着重算。
   原先只监听 window resize：容器变宽而窗口没变时会留下错位连线。按 clientWidth 去重防抖。 */
let odgRo: ResizeObserver | null = null
let odgLastW = 0
function onOdgBoxResize() {
  const w = odgScrollEl.value?.clientWidth ?? 0
  if (!w || w === odgLastW) return
  odgLastW = w
  /* 基准宽也要跟着容器变（缩放后画布宽是「基准 × zoom」算出来的，基准陈旧会让
     放大态不再跟随窗口）。放大的滚动条出现会改 clientWidth → 同样经这里归一。 */
  sampleOdgBaseW()
  onOdgResize()
}
onMounted(() => {
  window.addEventListener('resize', onOdgResize)
  if (typeof ResizeObserver !== 'undefined' && odgScrollEl.value) {
    odgRo = new ResizeObserver(onOdgBoxResize)
    odgRo.observe(odgScrollEl.value)
  }
})
/* KeepAlive 场景：切走再回来时容器宽可能已变（窗口在别的页被缩放），
   onMounted 不会重跑，RO 也不一定补发 0→可见的回调；激活时主动重测一次。 */
onActivated(() => {
  sampleOdgBaseW()
  scheduleOdgLayout()
})
onBeforeUnmount(() => {
  window.removeEventListener('resize', onOdgResize)
  odgRo?.disconnect()
  odgRo = null
  if (odgLayoutTimer) clearTimeout(odgLayoutTimer)
})
watch([pane, stages, flowKey], async () => {
  if (pane.value !== 'overview') return
  await nextTick()
  /* 首访（含 v-show 切回）量一次基准宽：RO 的初次回调早于数据到位时容器可能还没宽，
     此处兜住「画布仍按 100% 渲染、基准宽一直为 0」的情况 */
  sampleOdgBaseW()
  scheduleOdgLayout()
})
/* 缩放/基准宽变化后重画连线：按上面的宽度语义，列的自有坐标与缩放无关，理论上不必重算——
   两个「但是」让它必要：①基准宽会在滚动条出现/消失时变（垂直滚动条吃掉 clientWidth），
   画布宽随之变、列位置跟着变；②「列布局不随缩放变」来自实测语义而非契约，一旦将来列宽规则
   改动（例如列也吃容器宽），连线就会静默错位。重算一次只读五列几何，代价可忽略。 */
watch([odgZoom, odgBaseW], () => {
  scheduleOdgLayout()
})

const totalSkills = computed(() => stages.value.reduce((sum, stage) => sum + stage.skills.length, 0))
/** Skill KPI tooltip（F8-4 走查）：本页三处 Skill 总数各有域，本卡须自报口径——
    本卡 = 编排拓扑内挂载的 Skill 节点数（Σ 各阶段）；页头 quiet 读数「运行时定义」= 注册
    定义条目数（GET /admin/runtime-definitions）；侧栏「Skill 目录」徽章 = Skill
    目录档案数（不含插件）。三数不必相等，问「平台共多少 Skill」先确认口径。
    2026-10-31 四轮评审：本页 21 与目录 29 并排出现时要能自解释——补上「目录侧是哪个数」。 */
const skillKpiTitle = computed(() =>
  `本页挂载的编排 Skill 数（各阶段合计，当前 ${stages.value.length} 个阶段）。`
  + `通用工具 Skill / 插件能力不在编排管线内，不计入本数——全平台 Skill 目录共 ${liveSkillProfiles.value.length} 个，见「Skill 目录」。`
)
/* 页级「未解析」读数（原告警条用）已随告警迁健康中心（检查项 orchestration-steps）删除；
   行级读数曾挂在「阶段交接明细」表的徽章上（unresolvedOf/哈希漂移），该表 2026-10-13 整体删除。 */
// 空拓扑时 current 为 undefined，模板由 v-if="current" 保护
const current = computed<Stage | undefined>(() => stages.value.find((s) => s.id === active.value) || stages.value[0])
// 首屏加载中（live boot 未完成且尚无阶段数据）：用于抑制「0 阶段 / 暂无数据」的假空态
const pageLoading = computed(() => liveLoading.value && !stages.value.length)
// 2026-10-04 状态条退役：随条删除的 statusTone（概览绿点基调）无其余消费方；
// 告警语义（未解析/哈希漂移）2026-10-12 整体迁健康中心，本页条件告警条与随后的
// 交接明细行级徽章均已撤（后者 2026-10-13），本页不再持有任何治理读数。

/* ================= 失败态：接口失败 ≠ 没有数据 =================
   阶段清单依赖 live boot 的 topology 域（liveFailures.topology）。
   该域失败时 liveTopoNodes 为空 → stages 为空，此前与「后端本就没数据」
   同落「暂无编排阶段数据」，把接口失败伪装成空态；这里区分并给重试。 */
const topoFailure = computed(() => liveFailures.value.topology || '')

async function retryStages() {
  await Promise.all([
    loadStages(),
    reloadLiveTopology()
      .then(() => { delete liveFailures.value.topology })
      // 仍失败：保留 liveFailures.topology，错误态继续给原因 + 可再次重试
      .catch(() => undefined)
  ])
}

/** 阶段页签名与画布列头同名（2026-10-26 评审）：此前页签是英文 Goal/Path/…、列头是中文
 *  「目标 Agent / 路径 Agent…」，读一屏要在脑子里做一次英中对照。阶段 id 仍是英文
 *  （与 `<stage>-agent` 同源），只在展示层换成中文。
 *  2026-11-02 评审：页签此前另挂一份手写译名（目标 / 路径 / 学习者），与列头和旅程页头
 *  （澄清 / 规划 / 画像，均取后端显示名）对不上——同一阶段在一屏里有两个叫法。
 *  名以列头那份为准（后端显示名去「阶段」），拿不到显示名才回退 dataFlow 的阶段译名。 */
/** 页签同样用阶段 id（2026-11-10 用户「阶段换成英文名，和 agent 一样」）；
    中文全名仍在 title（stageTabTitle）里，悬停可读。 */
const stageTabLabel = (s: Stage) => s.id || STAGE_LABELS[s.id] || ''

function stageTabTitle(s: Stage): string {
  return [s.name, `Agent: ${s.agentId}`, `Skill: ${s.skills.length} 个`].join('\n')
}

</script><style scoped>
/* 页头哨兵（2026-12-02）：正常态只留一句极淡口径；漂移时换成琥珀胶囊。
   不在页名下方加解释文案（2026-11-12 走查约定），读数与告警都走页头 actions 区。 */
.orch-head-meta {
  font-size: var(--mk-fs-micro);
  color: var(--mk-faint);
  font-variant-numeric: tabular-nums;
}
.orch-drift-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 9px;
  border: 1px solid color-mix(in srgb, var(--mk-amber) 45%, var(--mk-line));
  border-radius: 999px;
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
.orch-top-bar { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.orch-top-tabs { margin-bottom: 2px; flex: 1 1 auto; min-width: 0; }
.orch-global-search { position: relative; flex: 0 1 320px; min-width: 220px; }
.orch-global-search__input {
  width: 100%; height: 30px; padding: 0 10px; box-sizing: border-box;
  border: 1px solid var(--mk-line); border-radius: var(--mk-radius-md);
  background: var(--mk-surface); color: var(--mk-ink); font: inherit; font-size: var(--mk-fs-micro);
}
.orch-global-search__menu {
  position: absolute; top: 34px; right: 0; left: 0; z-index: 30;
  max-height: 320px; overflow-y: auto;
  border: 1px solid var(--mk-line); border-radius: var(--mk-radius-md);
  background: var(--mk-surface); box-shadow: var(--mk-shadow-pop);
  display: grid;
}
.orch-global-search__item {
  display: flex; align-items: center; justify-content: space-between; gap: 8px;
  padding: 7px 10px; border: 0; border-bottom: 1px solid var(--mk-line);
  background: transparent; color: var(--mk-ink); font: inherit; font-size: var(--mk-fs-micro);
  text-align: left; cursor: pointer;
}
.orch-global-search__item:hover { background: color-mix(in srgb, var(--mk-blue) 8%, transparent); }
.orch-global-search__meta { color: var(--mk-faint); white-space: nowrap; }
.orch-global-search__empty { padding: 10px; font-size: var(--mk-fs-micro); color: var(--mk-faint); }
.orch-overview-body { flex: 1 1 auto; min-height: 0; display: flex; }
/* 页级检视抽屉（2026-12-03）：字段路由行 / 全局检索也能打开它，因此不再作为总览卡内的
   第三列，而是右侧浮层；高度铺满视口，样式由子组件提供（宽 360 + 左边线）。 */
.orch-inspector-drawer {
  position: fixed;
  top: 0;
  right: 0;
  bottom: 0;
  z-index: var(--mk-z-drawer, 240);
  box-shadow: var(--mk-shadow-drawer);
}
.orch-layer-legend { display: inline-flex; align-items: center; gap: 6px; margin-right: 4px; }
.orch-legend-chip,
.orch-layer-pill {
  display: inline-flex; align-items: center; padding: 1px 6px;
  font-style: normal; font-size: var(--mk-fs-micro); border-radius: 999px;
  border: 1px solid var(--mk-line); color: var(--mk-muted);
}
.orch-legend-chip--llm,
.orch-layer-pill--llm { border-color: var(--mk-blue); color: var(--mk-blue-text); }
.orch-legend-chip--code,
.orch-layer-pill--code { border-color: var(--mk-teal); color: var(--mk-teal); }
.orch-legend-chip--decision,
.orch-layer-pill--decision { border-style: dashed; border-color: var(--mk-purple); color: var(--mk-purple); }
.orch-layer-pill--decision.is-active { background: color-mix(in srgb, var(--mk-violet-fill) 10%, transparent); font-weight: 600; }
.orch-agent__layers { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 3px; }
/* 二级页签（阶段内：字段旅程 / 字段路由）：与一级同语言、弱一档（字号更小 + 不占满行宽）。
   右端挂「编排文件」入口（字段路由的唯一声明源）。 */
.orch-subtabs-row { display: flex; align-items: center; gap: 12px; margin-bottom: 2px; }
.orch-subtabs { flex: 1 1 auto; min-width: 0; }
.orch-subtabs .tab { font-weight: 600; }
.orch-subtabs__action { flex: none; }
/* 页签计数等宽：切阶段时页签宽度不跳（本页唯一会变的读数就是它） */
.orch-top-tabs .tab__count { font-variant-numeric: tabular-nums; }
/* 阶段视图容器：一级页签的 aria-controls 指向它，内部再分二级页签 + 内容。
   与 .orch-pane 同构（flex 列 + 弹性填满），保证套一层后各面板几何不变。 */
.orch-stage-view { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; gap: 12px; }
/* ===== 阶段工作区（fill 布局：占满剩余视高，底部不再留空白；面板各自内滚，页面不滚） ===== */
.orch-pane { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; }
.orch-pane--center { justify-content: center; }
/* 总览单卡（2026-10-13）：画布独占一屏。阶段交接明细（含折叠区与治理徽章）当日整体删除
   （与「字段旅程」页签同源重复且字段数打架），.orch-odg-handoff* / .orch-handoff__* 样式随之退役。 */
.orch-overview { gap: 12px; }
/* 画布缩放读数（卡头右组，2026-10-13 用户「可放大」，同日改滚轮连续缩放后只剩这一枚）：
   显示当前比例、点击回 100%。定宽 + 等宽数字 = 比例变化时按钮不跳、附近元素不动 */
.orch-odg-zoom__val { min-width: 56px; font-variant-numeric: tabular-nums; }
/* 字段路由：卡头 + 工具条吸顶，仅表格区内滚（.frt__scroll 自带 .mk-table-scroll 横向滚动） */
.orch-routing .frt { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; overflow-y: auto; }
.orch-routing .frt__scroll { flex: 1 1 auto; min-height: 0; overflow-y: auto; }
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
/* ===== 总览 odg 画布（newui/admin odg-canvas）：连线和字段标签由 layoutOrch 以
   innerHTML 注入，不带 scoped 属性，因此样式放在非 scoped 块并统一 .orch-odg 前缀命名空间 ===== */
/* 2026-10-13 起总览只有这一张卡：画布滚动区接管卡片剩余高度（否则卡底留白）；
   同日拖动平移：空白处起手即抓手，平移中保持抓手并盖过节点指针态。
   同日居中（用户）：滚动区做单 flex 项容器，画布用 margin:auto 两轴居中——
   内容小于可视区时上下留白均分；放大溢出后 auto 边距归 0（起始对齐），
   不会像 justify-content:center 那样把左/上边界裁到滚动区之外够不着。
   内边距四边同值：居中态上下留白本就均分，原先「上 8 下 16」的旧内边距
   （顶左对齐时期的手工补白）会把居中结果再压偏 4px。 */
.orch-odg-scroll {
  flex: 1 1 auto; min-height: 0; overflow: auto; padding: 12px; cursor: grab;
  display: flex; align-items: flex-start;
}
.orch-odg-scroll.is-panning,
.orch-odg-scroll.is-panning .orch-agent { cursor: grabbing; }
.orch-odg-canvas {
  position: relative; display: flex; align-items: center; gap: 100px;
  /* 2026-10-13 宽屏舒展：原「width: max-content + margin-inline: auto」在 4K 上五列只占
     ~1560（卡宽实测 3440 视觉 px），两侧各空约 700px。改为撑满滚动区，富余宽度由
     .orch-odg-col 的 flex-grow 摊给各列，节点与字段行随之变宽、更好读。
     2026-10-13 缩放：宽由 odgCanvasStyle 给「可视宽 × min(zoom,1)」的 px（zoom 的长度语义
     见那边注释），此处只留 100% 兜底（首帧尚未量到基准宽时用）；flex:none 保证放大后不自缩，
     把溢出交给滚动区。
     画布级 min-width 同日撤：窄档的有效最小内容宽本就由 .orch-odg-col 的地板给出
     （5×196 + 4×48 = 1172 / 5×232 + 4×100 = 1560），而画布级 min-width 会和 zoom 的宽度
     打架——实测 1584 与 1586 两档来回跳 2px，SVG 连线坐标因此滞后一档（末条边差 2px）。
     画布无底色无边线，盒子比列窄不产生任何视觉差，列溢出后滚动区照常给出滚动范围。 */
  flex: none; margin: auto;
  width: 100%;
}
/* ===== 拓扑节点 / 连线 / 数据包（2026-12-02 重排）=====
   主干三 Agent 横排；数据包挂在连线上；profile 以共享状态层横在主干下方；
   simulation 收进右侧独立虚线栏（不再吊在右下角，避开中部大片空白）。
   悬停任一对象只点亮直接收发对象，其余降 20%。 */
.orch-topo {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 300px;
  grid-template-rows: auto auto;
  column-gap: 36px;
  width: 100%;
  /* 2026-12-03 视觉走查：原 max-width 1480 在 4K 下只占内容区约 45%，
     两侧各留近 900px 空白；改为随内容区舒展，同时给超宽屏封顶 2400，
     避免主干连线被拉成一整屏的空跑道。 */
  max-width: clamp(1480px, 78%, 2400px);
  box-sizing: border-box;
  margin: 0 auto;
  padding: 4px 8px 20px;
}
.orch-topo__trunk { grid-column: 1; grid-row: 1; display: flex; align-items: center; gap: 0; min-width: 0; }
.orch-agent {
  flex: 1 1 236px; min-width: 200px; max-width: 300px;
  display: grid; gap: 2px; padding: 12px 14px; text-align: left;
  border: 1px solid var(--mk-line);
  border-radius: var(--mk-radius-lg);
  background: var(--mk-surface);
  font: inherit; color: var(--mk-ink); cursor: pointer;
  transition: opacity 0.15s ease, border-color 0.15s ease, box-shadow 0.15s ease;
}
.orch-agent:hover { border-color: var(--mk-blue); }
.orch-agent.is-hot { border-color: var(--mk-blue); box-shadow: none; }
.orch-agent__role { font-size: var(--mk-fs-micro); color: var(--mk-faint); }
.orch-agent__id { font-size: var(--mk-fs-body); font-weight: 700; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.orch-agent__name { font-size: var(--mk-fs-micro); color: var(--mk-muted); }
.orch-agent__meta { font-size: var(--mk-fs-micro); color: var(--mk-faint); font-variant-numeric: tabular-nums; }
.orch-agent__hint { margin-top: 2px; font-size: var(--mk-fs-micro); color: var(--mk-blue-text); }
.orch-link {
  position: relative; flex: 1 1 180px; min-width: 150px;
  display: flex; flex-direction: column;
  align-items: center; justify-content: center; gap: 8px;
  padding: 6px;
}
.orch-link__line {
  position: relative; width: 100%; height: 0;
  border-top: 2px solid var(--mk-line);
}
.orch-link__line::after {
  content: ''; position: absolute; right: -2px; top: -5px;
  border-left: 7px solid var(--mk-line);
  border-top: 4px solid transparent; border-bottom: 4px solid transparent;
}
.orch-link__packets { position: relative; z-index: 1; display: grid; gap: 5px; justify-items: center; }
.orch-packet {
  display: inline-flex; align-items: center; gap: 5px; height: 24px; max-width: 100%;
  padding: 0 8px; box-sizing: border-box;
  border: 1px solid color-mix(in srgb, var(--hz) 30%, var(--mk-line));
  border-left: 3px solid var(--hz);
  border-radius: var(--mk-radius-sm);
  background: color-mix(in srgb, var(--hz) 6%, var(--mk-surface));
  font: inherit; cursor: pointer; white-space: nowrap;
}
.orch-packet:hover { border-color: var(--hz); }
.orch-packet__dot { width: 6px; height: 6px; border-radius: 50%; flex: none; }
.orch-packet__name { font-size: var(--mk-fs-micro); font-weight: 600; color: var(--mk-ink); overflow: hidden; text-overflow: ellipsis; }
.orch-packet__count { font-size: var(--mk-fs-micro); color: var(--mk-muted); font-variant-numeric: tabular-nums; }
/* 共享状态层：profile 居中挂在主干 path 下方，虚线横梁连到 teaching 中心。
   主干 Agent 宽度随画布伸缩（200–300px），teaching 中心离右缘 ≈ 半张卡宽，
   用 clamp 跟随，避免写死百分比后虚线落进卡片内部。 */
.orch-topo__shared { grid-column: 1; grid-row: 2; position: relative; height: 148px; margin-top: 20px; transition: opacity 0.15s ease; }
.orch-shared-rail {
  position: absolute; top: 0; left: 50%; right: clamp(100px, 10.5%, 150px);
  border-top: 2px dashed var(--mk-line);
}
.orch-shared-rail::before,
.orch-shared-rail::after {
  position: absolute; top: -9px; font-size: var(--mk-fs-micro); color: var(--mk-faint);
}
.orch-shared-rail::before { content: '◀'; left: -12px; }
.orch-shared-rail::after { content: '▶'; right: -12px; }
.orch-shared-conn {
  position: absolute; top: -20px; height: 20px;
  border-left: 2px dashed var(--mk-line);
}
.orch-shared-conn::before,
.orch-shared-conn::after {
  position: absolute; left: -5px; font-size: var(--mk-fs-micro); line-height: 1; color: var(--mk-faint);
}
.orch-shared-conn::before { content: '▲'; top: -9px; }
.orch-shared-conn::after { content: '▼'; bottom: -9px; }
.orch-shared-conn--path { left: 50%; }
.orch-shared-conn--teaching { left: auto; right: clamp(100px, 10.5%, 150px); }
.orch-agent--profile {
  position: absolute; left: 50%; top: 36px; transform: translateX(-50%);
  width: 300px; flex: none; border-style: dashed;
}
.orch-agent--profile::before {
  content: ''; position: absolute; left: 50%; top: -36px; height: 36px;
  border-left: 2px dashed var(--mk-line);
}
/* 外围仿真驱动层：右侧独立虚线栏，纵向贯穿主干与共享层；
   卡内「外围驱动层 / 调用评测主干」自述定位。 */
.orch-topo__sim {
  grid-column: 2; grid-row: 1 / span 2;
  position: relative;
  display: flex; align-items: center; justify-content: center;
  padding-left: 36px;
  border-left: 2px dashed var(--mk-line);
  transition: opacity 0.15s ease;
}
.orch-topo__sim::before {
  content: '外围 · 独立链路';
  position: absolute; top: 2px; left: 36px;
  font-size: var(--mk-fs-micro); color: var(--mk-faint); letter-spacing: 0.02em;
}
.orch-agent--sim { width: 100%; max-width: 300px; flex: none; border-style: dashed; }
/* 窄档（画布可视宽不足 1500）把仿真层收回主干下方右对齐，避免右侧栏挤扁主干 Agent */
@media (max-width: 1500px) {
  .orch-topo { grid-template-columns: minmax(0, 1fr); }
  .orch-topo__sim {
    grid-column: 1; grid-row: 3;
    border-left: 0; padding-left: 0; padding-top: 10px;
    justify-content: flex-end;
  }
  .orch-topo__sim::before { display: none; }
}
/* 聚光灯：无关对象退到 20%，被悬停对象及其直连边保持满亮 */
.orch-topo.is-focus .orch-agent:not(.is-hot),
.orch-topo.is-focus .orch-link:not(.is-hot),
.orch-topo.is-focus .orch-topo__shared:not(.is-hot),
.orch-topo.is-focus .orch-topo__sim:not(.is-hot) { opacity: 0.2; }
</style>

