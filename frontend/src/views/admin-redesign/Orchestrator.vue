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
        <!-- 查看编排文件（2026-12-05 收尾第 3 轮）：原挂在数据工具栏右端，与「分组表 | 连线图」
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
            <span v-if="stages.length" class="mk-card__meta" :title="skillKpiTitle">{{ stages.length }} 阶段 · {{ totalSkills }} 个编排节点</span>
          </div>
        </div>
        <div class="orch-overview-body">
          <!-- 2026-12-05 重构：原先是「自由缩放画布 + 五张按代码模块命名的卡片」。
               第一眼看到的是五个英文 Agent 互相传 JSON 字段，看不出这是一个
               「澄清想学什么 → 拆路径 → 一对一上课 → 沉淀学情并反向调路」的自适应教学系统。
               现在改成：一行系统定位 + 主干三步（中文职责在前、英文标识退为旁注）
               + 横跨底座（学情与记忆）+ 右侧旁路（仿真评测），连线标业务交付物。 -->

          <!-- ===== 双栏工作台（2026-12-05 第八轮：推倒横向 7 列流程图） =====
               横向排布的三条硬伤，逐条对应这里的结构改动：
               ① 宽屏下硬塞 7 块，最右的仿真被挤成竖条、底座撑成右半全空的巨框；
                  → 主干改成自上而下 3 步（左列），协同块收进左区右列（约 34%），
                    两者共用同一段行高，不再有谁被挤扁。
               ② 连线被迫穿字（横向连线只能从卡片正中间穿过）；
                  → 所有连线只活在独立行距 / 列间隙里：主干卡之间夹一条
                    「移交通道行」，底座与旁路用列间隙里的短水平箭头连接。
                    文字与线条物理隔离，几何上画不歪。
               ③ 底部详情条与卡片口径打架、且底边留大片死黑；
                  → 详情改为右区常驻检查器（36% 宽、整高），与左区严格同高，
                    读数与卡片脉搏同源（同一个 pulseOf / 同一个 handoff 口径）。 -->
          <div
            class="orch-workbench"
            :class="{ 'is-focus': !!topoHover }"
            @mouseleave="topoHover = ''"
          >
            <!-- ---------- 左区：系统运转架构（64%） ---------- -->
            <div class="orch-arch">
              <p class="orch-arch__lede">主干负责「澄清 → 规划 → 教学」，共享底座沉淀学情并反向校准路径与课堂</p>

              <!-- 显式行栅格（2026-12-05 第八轮第二稿）：
                   上一稿用「主干列 flex + 协同列 flex」，两列各自往下堆，
                   结果仿真卡高 163 而 01 卡只有 111——同一行的两块高度对不上，
                   横向版「被挤扁 / 拉长」的老毛病换了个方向又回来。
                   现在把行定义提到外层：01 / 通道 / 02 / 通道 / 03 与右侧的
                   仿真、底座共用同一组 grid-row，高度由 max(左, 右) 决定，
                   对齐是栅格保证的，不是靠 padding 凑。 -->
              <div class="orch-arch__grid">
                <div class="orch-entry">
                  <span class="orch-entry__who">学习者</span>
                  <span class="orch-entry__what">带着模糊需求进来</span>
                </div>

                <div class="orch-row orch-row--r1">
                  <button
                    type="button"
                    class="orch-node orch-node--trunk"
                    :class="{ 'is-hot': topoHot('goal'), 'is-active': isStageSelected('goal') }"
                    @mouseenter="topoHover = trunkStageIds[0]"
                    @click="selectStage(trunkStageIds[0])"
                  >
                    <span class="orch-node__head">
                      <span class="orch-node__idx">01</span>
                      <strong class="orch-node__title">{{ TRUNK_COPY[trunkStageIds[0]].title }}</strong>
                      <span class="orch-node__id mono">{{ trunkStageIds[0] }}-agent</span>
                      <span class="orch-node__pulse" :class="{ 'is-warn': pulseOf(trunkStageIds[0]).failed > 0 }" :title="pulseTitle(trunkStageIds[0])">
                        <i v-if="pulseOf(trunkStageIds[0]).failed > 0" class="orch-node__dot" aria-hidden="true"></i>
                        近 {{ stagePulseDays }} 天 {{ pulseOf(trunkStageIds[0]).calls }} 次
                      </span>
                    </span>
                    <span class="orch-node__duty">{{ TRUNK_COPY[trunkStageIds[0]].duty }}</span>
                    <span class="orch-node__parts">
                      <span v-for="p in stageParts(trunkStageIds[0])" :key="p" class="orch-node__part mono" :title="stagePartFull(trunkStageIds[0], p)">{{ p }}</span>
                      <span v-if="stageMoreOf(trunkStageIds[0]) > 0" class="orch-node__part orch-node__part--more">+{{ stageMoreOf(trunkStageIds[0]) }}</span>
                    </span>
                  </button>
                  <!-- 右侧同行的协同块：仿真与评测。与 01 卡同高由栅格给。 -->
                  <div class="orch-row__side">
                    <button
                      type="button"
                      class="orch-node orch-node--sim"
                      :class="{ 'is-hot': topoHot('simulation'), 'is-active': isStageSelected('simulation') }"
                      title="simulation-agent：以外侧虚拟学习者跑通主干并产出评审"
                      @mouseenter="topoHover = 'simulation'"
                      @click="selectStage('simulation')"
                    >
                      <span class="orch-node__head">
                        <strong class="orch-node__title">仿真与评测</strong>
                        <span class="orch-node__id mono">simulation</span>
                      </span>
                      <span class="orch-node__duty">模拟虚拟用户跑通主干并评审</span>
                      <!-- 仿真有 9 个 Skill，全铺会把卡片撑到 163px，比 01 高出半张卡。
                           这里只报总数 + 前三个做例子：想看全的走右区检查器（选中即列全）。 -->
                      <span class="orch-node__parts">
                        <span v-for="p in stageParts('simulation').slice(0, 3)" :key="p" class="orch-node__part mono">{{ p }}</span>
                        <span class="orch-node__part orch-node__part--more">+{{ stageMoreOf('simulation') }}</span>
                      </span>
                    </button>
                  </div>
                  <!-- 列间隙里的注入箭头：单独一格，不与卡片文字同层 -->
                  <span class="orch-gear orch-gear--sim" aria-hidden="true">
                    <svg viewBox="0 0 40 8" preserveAspectRatio="none">
                      <line x1="40" y1="4" x2="7" y2="4" />
                      <path d="M13 1 L5 4 L13 7 Z" />
                    </svg>
                    <span class="orch-gear__label">虚拟驱动 · 评测</span>
                  </span>
                </div>

                <div class="orch-row orch-row--c1">
                  <button
                    type="button"
                    class="orch-channel"
                    :class="{ 'is-hot': topoHot(channelKey(trunkStageIds[0], 0)), 'is-active': isChannelSelected(trunkStageIds[0]) }"
                    @mouseenter="topoHover = channelKey(trunkStageIds[0], 0)"
                    @click="selectChannel(trunkStageIds[0], trunkStageIds[1])"
                  >
                    <span class="orch-channel__rail" aria-hidden="true">
                      <svg class="orch-channel__svg" viewBox="0 0 12 44" preserveAspectRatio="none">
                        <path d="M6 0 L6 32" fill="none" />
                        <path d="M2 30 L6 42 L10 30 Z" class="orch-channel__tip" />
                      </svg>
                    </span>
                    <span class="orch-channel__body">
                      <span class="orch-channel__label">移交 · {{ EDGE_COPY[`${trunkStageIds[0]}-${trunkStageIds[1]}`] }}</span>
                      <span class="orch-channel__meta mono">{{ channelSummary(trunkStageIds[0], trunkStageIds[1]) }}</span>
                    </span>
                  </button>
                </div>

                <div class="orch-row orch-row--r2">
                  <button
                    type="button"
                    class="orch-node orch-node--trunk"
                    :class="{ 'is-hot': topoHot('path'), 'is-active': isStageSelected('path') }"
                    @mouseenter="topoHover = trunkStageIds[1]"
                    @click="selectStage(trunkStageIds[1])"
                  >
                    <span class="orch-node__head">
                      <span class="orch-node__idx">02</span>
                      <strong class="orch-node__title">{{ TRUNK_COPY[trunkStageIds[1]].title }}</strong>
                      <span class="orch-node__id mono">{{ trunkStageIds[1] }}-agent</span>
                      <span class="orch-node__pulse" :class="{ 'is-warn': pulseOf(trunkStageIds[1]).failed > 0 }" :title="pulseTitle(trunkStageIds[1])">
                        <i v-if="pulseOf(trunkStageIds[1]).failed > 0" class="orch-node__dot" aria-hidden="true"></i>
                        近 {{ stagePulseDays }} 天 {{ pulseOf(trunkStageIds[1]).calls }} 次
                      </span>
                    </span>
                    <span class="orch-node__duty">{{ TRUNK_COPY[trunkStageIds[1]].duty }}</span>
                    <span class="orch-node__parts">
                      <span v-for="p in stageParts(trunkStageIds[1])" :key="p" class="orch-node__part mono" :title="stagePartFull(trunkStageIds[1], p)">{{ p }}</span>
                      <span v-if="stageMoreOf(trunkStageIds[1]) > 0" class="orch-node__part orch-node__part--more">+{{ stageMoreOf(trunkStageIds[1]) }}</span>
                    </span>
                  </button>
                  <span class="orch-gear orch-gear--base orch-gear--rev" aria-hidden="true">
                    <svg viewBox="0 0 40 8" preserveAspectRatio="none">
                      <line x1="40" y1="4" x2="7" y2="4" />
                      <path d="M13 1 L5 4 L13 7 Z" />
                    </svg>
                    <span class="orch-gear__label">反哺调路</span>
                  </span>
                </div>

                <div class="orch-row orch-row--c2">
                  <button
                    type="button"
                    class="orch-channel"
                    :class="{ 'is-hot': topoHot(channelKey(trunkStageIds[1], 1)), 'is-active': isChannelSelected(trunkStageIds[1]) }"
                    @mouseenter="topoHover = channelKey(trunkStageIds[1], 1)"
                    @click="selectChannel(trunkStageIds[1], trunkStageIds[2])"
                  >
                    <span class="orch-channel__rail" aria-hidden="true">
                      <svg class="orch-channel__svg" viewBox="0 0 12 44" preserveAspectRatio="none">
                        <path d="M6 0 L6 32" fill="none" />
                        <path d="M2 30 L6 42 L10 30 Z" class="orch-channel__tip" />
                      </svg>
                    </span>
                    <span class="orch-channel__body">
                      <span class="orch-channel__label">移交 · {{ EDGE_COPY[`${trunkStageIds[1]}-${trunkStageIds[2]}`] }}</span>
                      <span class="orch-channel__meta mono">{{ channelSummary(trunkStageIds[1], trunkStageIds[2]) }}</span>
                    </span>
                  </button>
                </div>

                <div class="orch-row orch-row--r3">
                  <button
                    type="button"
                    class="orch-node orch-node--trunk"
                    :class="{ 'is-hot': topoHot('teaching'), 'is-active': isStageSelected('teaching') }"
                    @mouseenter="topoHover = trunkStageIds[2]"
                    @click="selectStage(trunkStageIds[2])"
                  >
                    <span class="orch-node__head">
                      <span class="orch-node__idx">03</span>
                      <strong class="orch-node__title">{{ TRUNK_COPY[trunkStageIds[2]].title }}</strong>
                      <span class="orch-node__id mono">{{ trunkStageIds[2] }}-agent</span>
                      <span class="orch-node__pulse" :class="{ 'is-warn': pulseOf(trunkStageIds[2]).failed > 0 }" :title="pulseTitle(trunkStageIds[2])">
                        <i v-if="pulseOf(trunkStageIds[2]).failed > 0" class="orch-node__dot" aria-hidden="true"></i>
                        近 {{ stagePulseDays }} 天 {{ pulseOf(trunkStageIds[2]).calls }} 次
                      </span>
                    </span>
                    <span class="orch-node__duty">{{ TRUNK_COPY[trunkStageIds[2]].duty }}</span>
                    <span class="orch-node__parts">
                      <span v-for="p in stageParts(trunkStageIds[2])" :key="p" class="orch-node__part mono" :title="stagePartFull(trunkStageIds[2], p)">{{ p }}</span>
                      <span v-if="stageMoreOf(trunkStageIds[2]) > 0" class="orch-node__part orch-node__part--more">+{{ stageMoreOf(trunkStageIds[2]) }}</span>
                    </span>
                  </button>
                  <span class="orch-gear orch-gear--base orch-gear--both" aria-hidden="true">
                    <svg viewBox="0 0 40 8" preserveAspectRatio="none">
                      <line x1="40" y1="4" x2="7" y2="4" />
                      <path d="M13 1 L5 4 L13 7 Z" />
                    </svg>
                    <span class="orch-gear__label">表现 / 预测</span>
                  </span>
                </div>

                <!-- 共享底座：跨 02~03 两行（grid-row: 3 / span 3，含中间通道行） -->
                <button
                  type="button"
                  class="orch-node orch-node--base orch-row--base"
                  :class="{ 'is-hot': topoHot('profile'), 'is-active': isStageSelected('profile') }"
                  title="profile-agent：贯穿全程的共享画像与负荷状态中枢"
                  @mouseenter="topoHover = 'profile'"
                  @click="selectStage('profile')"
                >
                  <span class="orch-node__head">
                    <strong class="orch-node__title">学情与记忆底座</strong>
                    <span class="orch-node__id mono">profile</span>
                  </span>
                  <span class="orch-node__duty">沉淀掌握度、错因与复习排期，反向校准路径与课堂</span>
                  <span class="orch-node__parts orch-node__parts--col">
                    <span v-for="p in stageParts('profile')" :key="p" class="orch-node__part mono" :title="stagePartFull('profile', p)">{{ p }}</span>
                    <span v-if="stageMoreOf('profile') > 0" class="orch-node__part orch-node__part--more">+{{ stageMoreOf('profile') }}</span>
                  </span>
                  <span class="orch-node__foot">
                    {{ agentMetaOf('profile') }}
                    <span class="orch-node__pulse" :class="{ 'is-warn': pulseOf('profile').failed > 0 }" :title="pulseTitle('profile')">
                      <i v-if="pulseOf('profile').failed > 0" class="orch-node__dot" aria-hidden="true"></i>
                      近 {{ stagePulseDays }} 天 {{ pulseOf('profile').calls }} 次
                    </span>
                  </span>
                </button>
              </div>
            </div>

            <!-- ---------- 右区：常驻联动检查器（36%） ---------- -->
            <aside class="orch-inspect" aria-label="阶段与通道检查器">
              <!-- 选中阶段 -->
              <template v-if="inspectorKind === 'stage' && summaryStage">
                <header class="orch-inspect__head">
                  <span class="orch-inspect__eyebrow">{{ stageIndexLabel(summaryStageId) }}</span>
                  <div class="orch-inspect__titlerow">
                    <h3 class="orch-inspect__title">{{ summaryStage.name }}</h3>
                    <span class="orch-inspect__id mono">{{ summaryStage.agentId }}</span>
                  </div>
                  <p class="orch-inspect__duty">{{ stageDutyOf(summaryStageId) }}</p>
                </header>

                <div class="orch-inspect__kpis">
                  <div class="orch-inspect__kpi">
                    <span class="orch-inspect__kpi-label">近 7 天调用</span>
                    <b class="orch-inspect__kpi-value">{{ pulseOf(summaryStageId).calls }}</b>
                  </div>
                  <div class="orch-inspect__kpi">
                    <span class="orch-inspect__kpi-label">成功率</span>
                    <b class="orch-inspect__kpi-value">{{ stageSuccessRate(summaryStageId) }}</b>
                  </div>
                  <div class="orch-inspect__kpi" :class="{ 'is-warn': pulseOf(summaryStageId).failed > 0 }">
                    <span class="orch-inspect__kpi-label">降级 / 异常</span>
                    <b class="orch-inspect__kpi-value">{{ pulseOf(summaryStageId).failed }}</b>
                  </div>
                </div>

                <section class="orch-inspect__sec">
                  <h4 class="orch-inspect__sec-title">本阶段三层机制</h4>
                  <ul class="orch-inspect__mechanisms">
                    <li v-for="m in stageMechanisms(summaryStageId)" :key="m.key" class="orch-inspect__mech" :class="`is-${m.layer}`">
                      <i class="orch-inspect__mech-dot" aria-hidden="true"></i>
                      <span class="orch-inspect__mech-layer">{{ m.layerLabel }}</span>
                      <span class="orch-inspect__mech-name mono">{{ m.name }}</span>
                    </li>
                  </ul>
                </section>

                <section class="orch-inspect__sec">
                  <h4 class="orch-inspect__sec-title">输入与对外移交</h4>
                  <p class="orch-inspect__line"><span class="orch-inspect__k">输入</span>{{ summaryEntryText() }}</p>
                  <p class="orch-inspect__line"><span class="orch-inspect__k">移交</span>{{ summaryExitText() }}</p>
                  <ul v-if="summaryExitFamilies.length" class="orch-inspect__families">
                    <li v-for="f in summaryExitFamilies" :key="f.name">
                      <i class="orch-inspect__dot" :style="{ background: f.hue }" aria-hidden="true"></i>
                      <span class="mono">{{ f.name }}</span>
                      <b>{{ f.count }}</b>
                    </li>
                  </ul>
                  <!-- 口径说明（2026-12-05 第八轮）：卡片上那行族计数是「本阶段全部产出」，
                       本栏是「真正跨阶段移交的」。两者天生不等（goal 的 32 个产出里
                       大部分只交给自己的基座）。不写这句，读者会以为两个数在打架。 -->
                  <p class="orch-inspect__caliber">{{ stageCaliberNote(summaryStageId) }}</p>
                </section>

                <div class="orch-inspect__actions">
                  <button type="button" class="mk-btn mk-btn--sm" @click="openStageOverview(summaryStageId)">
                    进入完整阶段 →
                  </button>
                  <button type="button" class="orch-inspect__link" @click="inspectStage(summaryStageId)">
                    字段流转表 →
                  </button>
                </div>
              </template>

              <!-- 选中移交通道 -->
              <template v-else-if="inspectorKind === 'channel' && inspectedChannel">
                <header class="orch-inspect__head">
                  <span class="orch-inspect__eyebrow">移交通道</span>
                  <div class="orch-inspect__titlerow">
                    <h3 class="orch-inspect__title">{{ inspectedChannel.fromName }} → {{ inspectedChannel.toName }}</h3>
                  </div>
                  <p class="orch-inspect__duty">{{ EDGE_COPY[`${inspectedChannel.fromId}-${inspectedChannel.toId}`] }}</p>
                </header>

                <div class="orch-inspect__kpis orch-inspect__kpis--one">
                  <div class="orch-inspect__kpi">
                    <span class="orch-inspect__kpi-label">移交字段总数</span>
                    <b class="orch-inspect__kpi-value">{{ inspectedChannel.total }}</b>
                  </div>
                </div>

                <section class="orch-inspect__sec">
                  <h4 class="orch-inspect__sec-title">按数据族分组</h4>
                  <ul class="orch-inspect__families">
                    <li v-for="f in inspectedChannel.families" :key="f.family">
                      <i class="orch-inspect__dot" :style="{ background: f.hue }" aria-hidden="true"></i>
                      <span class="mono">{{ f.family }}</span>
                      <b>{{ f.count }}</b>
                    </li>
                  </ul>
                </section>

                <div class="orch-inspect__actions">
                  <button type="button" class="mk-btn mk-btn--sm" @click="inspectStage(inspectedChannel.fromId)">
                    查看 {{ inspectedChannel.fromName }} 字段表 →
                  </button>
                </div>
              </template>
            </aside>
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

    <!-- 流转工作台（2026-12-05 用户走查 Request D + 第二轮收尾）：
         原先三层机制卡下方还挂着一整条只剩「字段流转」一项的二级页签栏，
         再往下才是「分组表 | 连线图」切换——三层导航叠着，白吃两层垂直高度。
         现撤掉那条孤立页签栏：「分组表 | 连线图」与「查看编排文件」并进工作台
         自己的一条工具栏（见 StageFlowBoard）。 -->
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
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { dataSource } from './store'
import { liveTopoNodes, liveSkillCatalog, liveSkillProfiles, liveLoading, liveFailures, reloadLiveTopology, liveRefreshSeq } from './live'
import { adminRuntimeDefinitionsApi, adminFieldRoutingsApi } from '@/api/adminApi'
import FieldRoutingTable from './FieldRoutingTable.vue'
import StageFlowBoard from './StageFlowBoard.vue'
import StageMechanismCards from './StageMechanismCards.vue'
import OrchestratorInspectorDrawer, { type GateTelemetryOverview } from './OrchestratorInspectorDrawer.vue'
import { buildFieldBlastRadius, buildGlobalFieldIndex } from './orchestratorSearch'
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
type OrchSubPane = 'journey'
type OrchPane = 'overview' | OrchSubPane
/** 阶段内子视图只剩「字段流转」一枚：2026-12-05 两轮收尾把「字段路由」页签并进来了
 *  （同一批字段的两张表），随后又撤掉了那条只剩一项的二级页签栏——它白占一层高，
 *  「分组表 | 连线图」与「查看编排文件」都并进工作台自己的工具栏。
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
})
// 阶段清单与运行时定义按真实源拉取（初始 onMounted 时后端可能尚未就绪，切换后重试）
watch(dataSource, () => {
  void loadStages()
  void loadGateTelemetry()
  void loadStagePulse()
  if (!defsLoaded.value) void loadDefinitions()
  if (!driftReport.value.items.length) void loadDrift()
})

/* 顶栏固定「刷新」驱动本页自有域（2026-10-16）：这三个域不在 boot 域内，原先靠本页
   页头的第二颗刷新钮重拉；现在页头钮已撤，改为 watch 顶栏刷新广播（liveRefreshSeq 在
   loadLiveData(true) 里自增）。拓扑/目录本就是 boot 域，顶栏那次已一并刷新。 */
watch(liveRefreshSeq, () => {
  void Promise.all([loadDefinitions(), loadStages(), loadDrift(), loadGateTelemetry(), loadStagePulse()])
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

function inspectStage(id: string) {
  inspectorMode.value = 'stage'
  inspectedStageId.value = id
  inspectedPacket.value = null
  inspectedFieldId.value = ''
}
function inspectField(fieldId: string) {
  inspectorMode.value = 'field'
  inspectedFieldId.value = fieldId
  inspectedStageId.value = ''
  inspectedPacket.value = null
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
  goal: { title: '目标澄清', duty: '把模糊想法聊透，敲定学习范围与交付目标' },
  path: { title: '路径规划', duty: '按目标与当前水平，拆解阶段里程碑与课次' },
  teaching: { title: '课堂教学', duty: '一对一互动授课、板书推演与课后总结' },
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
const STAGE_PARTS_LIMIT = 3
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
  return skills.slice(0, STAGE_PARTS_LIMIT).map((s) => shortSkillName(stageId, s.id))
}
function stageMoreOf(stageId: string): number {
  const total = stageOf(stageId)?.skills.length || 0
  return Math.max(0, total - STAGE_PARTS_LIMIT)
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

/* ===== 总览下半区：选中阶段的精简摘要（2026-12-05 第七轮） =====
   起因是空间利用：这张图的信息量约 395px，在 1000px 视口里卡片下方空出 335px。
   试过四种「把图拉高填满」的做法（居中 / space-between / 走廊 1fr / 卡片填满），
   全部更差——它们都在结构内部造缝隙（分别裂 160px / 160px / 375px / 图被拉散）。
   正确的解法不是拉伸这张图，而是给它下面接一块**真正有信息量**的东西：
   用户早前也提过「点卡片时在下半区联动出该阶段的精简摘要，而不必切走整个 Tab」。

   与右侧检视抽屉的分工（不重复）：
   - 抽屉 = 逐字段明细、三层机制清单、跳旅程/跳文件的操作入口（「查」）；
   - 这里 = 这个阶段在整条管线里**承接什么、交付什么、跑得怎么样**（「读」）。
     三段结构固定，任何阶段切过来都是同一副骨架，读者不必重新学一遍版式。 */
/* 默认选中第一个阶段：这块区域的作用就是填掉卡片下方的余量，
   默认收起等于把被质疑的那个空白又还回去（用户走查原话「空间利用，布局好吗」）。
   数据未就绪时为空，`summaryStage` 返回 null，整块不渲染。 */
const summaryStageId = ref('goal')
watch(stages, (list) => {
  if (!list.length) return
  if (list.some((s) => s.id === summaryStageId.value)) return
  summaryStageId.value = list[0].id
}, { immediate: true })
const summaryStage = computed(() => (summaryStageId.value ? stageOf(summaryStageId.value) || null : null))
const summaryFlow = computed(() => (summaryStageId.value ? stageFlowById.value[summaryStageId.value] || null : null))
const summaryExitFamilies = computed(() =>
  summaryFlow.value ? groupChips(summaryFlow.value.exit).map((g) => ({ name: g.family, hue: g.hue, count: g.count })) : [],
)
/** 摘要只认主干/底座/旁路五个真实阶段，未知 id 一律不渲染（summaryStage 兜底为 null） */
/** 承接口径：入口字段数 + 来自哪一阶段。
    判据分三层，因为「没有上游」在不同角色下是不同的事：
    - 主干首阶段 = 真的起点，输入是学习者的原始需求；
    - 共享底座 / 外围旁路 = 不在主干直线上，它没有「上游阶段」是常态，
      说成「管线起点」会把底座读成第 0 步、把仿真读成另一端，都是错的；
    - 其余 = 正常承接上游。 */
function summaryEntryText(): string {
  const flow = summaryFlow.value
  const id = summaryStageId.value
  if (!flow) return '—'
  if (flow.entryFrom) return `${flow.entryFrom.stageName} 移交 ${flow.entry.length} 个字段`
  if (id === 'profile') return '贯穿全程：不接某一阶段，读主干任一阶段的运行时状态'
  if (id === 'simulation') return '由评测任务直接唤起：以虚拟学习者身份进入主干'
  return '管线起点：由学习者的原始需求直接进入'
}
/** 交付口径：出口字段数 + 交给哪一阶段。
    同样按角色分：底座是「回写多处」而不是「交给下游」，旁路是「产出评审」而不是「末端」。 */
function summaryExitText(): string {
  const flow = summaryFlow.value
  const id = summaryStageId.value
  if (!flow) return '—'
  if (flow.exitTo) return `向 ${flow.exitTo.stageName} 移交 ${flow.exit.length} 个字段`
  if (id === 'profile') return '回写路径规划与课堂教学：掌握度、错因、复习排期'
  if (id === 'simulation') return '产出质量评审与失败用例，供人工复核编排'
  return '管线末端：产出不再跨阶段移交'
}

/* 2026-12-05：总览不再是自由缩放/平移画布（固定五个核心模块，本就不需要画布壳）；
   这里只留「点节点进该阶段旅程」这一个出口。 */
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

/* ================= 右区常驻检查器（2026-12-05 第八轮） =================
   推倒横向流程图后，详情不再是页面底部的扁平条，而是右区整高的常驻面板。
   两种选中态共用同一块位置：
   - stage   ：点任一节点卡（01/02/03/底座/旁路）
   - channel ：点两条移交通道行

   口径纪律（用户在走查里抓到的两处打架，这里是唯一真源）：
   1. 所有「近 N 天调用 / 成功率 / 降级异常」都走同一个 `pulseOf()`，
      卡片右上角那枚脉搏与检查器三格读数取自同一对象，不可能再出现 40 / 80 并存。
   2. 所有「移交 N 个字段」都走同一个 `handoffFamilies()`，通道行上的计数、
      检查器里的总数、按族清单三处同源，不可能再出现 39 / 29 并存。
      与卡片上 `understanding 32` 的区别是口径不同：那是**本阶段全部产出**，
      这里是**真正跨阶段移交**的部分，检查器里用「产出 / 移交」两个词分开写。 */
const inspectorKind = ref<'stage' | 'channel'>('stage')
const inspectedChannel = ref<{ fromId: string; toId: string; fromName: string; toName: string; total: number; families: Array<{ family: string; hue: string; count: number }> } | null>(null)

function isStageSelected(id: string): boolean {
  return inspectorKind.value === 'stage' && summaryStageId.value === id
}
function isChannelSelected(fromId: string): boolean {
  return inspectorKind.value === 'channel' && inspectedChannel.value?.fromId === fromId
}
function selectStage(id: string) {
  inspectorKind.value = 'stage'
  summaryStageId.value = id
  inspectedChannel.value = null
}
/** 通道的悬停键与旧拓扑保持同一命名（edge:from-to），TOPO_HOT 表不用改 */
function channelKey(fromId: string, idx: number): string {
  return `edge:${fromId}-${trunkStageIds[idx + 1]}`
}

/** 跨阶段移交字段：**唯一口径**。按数据族聚合，count 是真正交给下游的字段数。
    与 stageFlow.families 的区别：后者含「只交给自己阶段基座」的字段，口径更大。 */
function handoffFamilies(fromId: string, toId: string): Array<{ family: string; hue: string; count: number }> {
  const flow = stageFlowById.value[fromId]
  if (!flow || flow.exitTo?.stageId !== toId) return []
  return groupChips(flow.exit).map((g) => ({ family: g.family, hue: g.hue, count: g.count }))
}
function handoffTotal(fromId: string, toId: string): number {
  return handoffFamilies(fromId, toId).reduce((sum, f) => sum + f.count, 0)
}
/** 通道行上的副标：**只写真正跨阶段移交的族**。
    与卡片上那行 `milestones 5 · path 4`（= 本阶段全部产出）是两个口径，
    所以这里必须写出「移交」二字限定，否则读者会把两个数当成同一件事打架。
    首稿只写族名与数字，实测与卡片并排时读起来像同一份数据自相矛盾。 */
function channelSummary(fromId: string, toId: string): string {
  const fams = handoffFamilies(fromId, toId)
  if (!fams.length) return '无跨阶段移交'
  return `移交 ${fams.slice(0, 3).map((f) => `${f.family} ${f.count}`).join(' · ')}`
}
function selectChannel(fromId: string, toId: string) {
  const flow = stageFlowById.value[fromId]
  inspectorKind.value = 'channel'
  inspectedChannel.value = {
    fromId,
    toId,
    fromName: flow?.stageName || STAGE_LABELS[fromId] || fromId,
    toName: stageFlowById.value[toId]?.stageName || STAGE_LABELS[toId] || toId,
    total: handoffTotal(fromId, toId),
    families: handoffFamilies(fromId, toId),
  }
}

/** 检查器页眉：主干三步给「01 / 02 / 03」，底座与旁路给角色名 */
function stageIndexLabel(stageId: string): string {
  const idx = trunkStageIds.indexOf(stageId as (typeof trunkStageIds)[number])
  if (idx >= 0) return `${String(idx + 1).padStart(2, '0')} · 主干`
  if (stageId === 'profile') return '共享底座'
  if (stageId === 'simulation') return '外围旁路'
  return ''
}
/** 检查器职责句：主干三步走 TRUNK_COPY，底座/旁路各一句（与卡片上的 duty 同文案） */
function stageDutyOf(stageId: string): string {
  if (TRUNK_COPY[stageId]) return TRUNK_COPY[stageId].duty
  if (stageId === 'profile') return '持续沉淀掌握度、错因与复习排期，反向校准后续教学'
  if (stageId === 'simulation') return '模拟真实学习者跑通主干全流程，并产出质量评审'
  return ''
}
/** 成功率：分母是同一份 pulseOf().calls，没有调用时给「—」而不是 0% */
function stageSuccessRate(stageId: string): string {
  const p = pulseOf(stageId)
  if (!p.calls) return '—'
  return `${Math.round(((p.calls - p.failed) / p.calls) * 100)}%`
}
/** 口径说明：把「卡片上的族计数」与「本栏的移交数」是两件事写清楚。
    这是用户在走查里抓到的那处「32+6+1 vs 23+5+1」——不是算错，
    是同一份数据被两处引用却都没说自己是哪个口径。 */
function stageCaliberNote(stageId: string): string {
  const flow = stageFlowById.value[stageId]
  if (!flow) return ''
  const produced = flow.families.reduce((sum, f) => sum + f.count, 0)
  const handed = flow.exitTo ? flow.exit.length : 0
  if (!flow.exitTo) return `本阶段共产出 ${produced} 个字段，都不跨阶段移交——它们写回本阶段基座或学习者状态。`
  if (produced === handed) return `本阶段产出 ${produced} 个字段，全部移交下游，与卡片上的数字一致。`
  return `本阶段共产出 ${produced} 个字段，其中 ${handed} 个跨阶段移交下游，其余留给本阶段基座消费。`
}
/** 三层机制清单：主 LLM（本阶段 skill）/ 硬闸 / 决策门。
    名字与层级都来自 stageFlow 与 gateOverview，不硬编码。 */
function stageMechanisms(stageId: string): Array<{ key: string; layer: 'llm' | 'code' | 'decision'; layerLabel: string; name: string }> {
  const out: Array<{ key: string; layer: 'llm' | 'code' | 'decision'; layerLabel: string; name: string }> = []
  const skills = stageOf(stageId)?.skills || []
  for (const s of skills.slice(0, 4)) {
    out.push({ key: `llm-${s.id}`, layer: 'llm', layerLabel: '主 LLM', name: shortSkillName(stageId, s.id) })
  }
  const gate = gateSummaryOf(stageId)
  if (gate?.codeGates) {
    out.push({ key: 'code', layer: 'code', layerLabel: '代码硬闸', name: `${gate.codeGates} 道` })
  }
  if (gate?.decisionGates) {
    out.push({ key: 'decision', layer: 'decision', layerLabel: '决策门', name: `${gate.decisionGates} 道` })
  }
  return out
}
</script><style scoped>
/* 页头哨兵（2026-12-02）：正常态无声，漂移时亮琥珀胶囊。
   份数/条数这类事实读数 2026-12-05 已移到页头副文（页名下方只放事实口径，不放解释文案）。 */
.orch-openfile { margin-left: 10px; }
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
/* 页头行的全局搜索已撤（2026-12-05 收尾第 3 轮）：页头、页签行、数据工具栏各有一个
   搜索框，读者得先分辨「这个框搜什么、那个框搜什么」。现在只留数据工具栏那一个
   （本阶段筛选 + 跨阶段命中同框），对应样式在 StageFlowBoard。 */
.orch-overview-body { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; }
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
/* 二级页签（阶段内：字段旅程 / 字段路由）：与一级同语言、弱一档（字号更小 + 不占满行宽）。
   右端挂「编排文件」入口（字段路由的唯一声明源）。 */
/* 阶段内子视图的二级页签栏已撤除（2026-12-05 第二轮走查）：那条栏只剩「字段流转」一项，
   与下方的「分组表 | 连线图」叠成三层导航。「分组表 | 连线图」与「查看编排文件」现在
   并在 StageFlowBoard 自己的一条工具栏里，.orch-subtabs* 那组样式随之删除。 */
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
/* 2026-12-05：总览页自己滚。撤掉画布后卡片按内容高度走，窄视口下会高出页面容器；
   原先靠画布内滚消化，现在必须由面板承担，否则最后一行的说明被裁掉半截。 */
.orch-overview {
  gap: 12px;
  overflow-y: auto;
  overscroll-behavior: contain;
}
/* 卡片按内容高度走（第六轮定论）：这张图信息量 ~395px，任何「填满视口」的
   做法都会在结构内部造出缝隙（实测三次：居中裂 186px、space-between 裂 160px、
   1fr 走廊变 375px 空带），比底部留白更难读。
   第七轮补充：`justify-content: center` 也撤了——它只是把底部的 351px 搬到页签
   与卡片之间（实测裂出 160px 空白），读者感受是「页面顶部没对齐」，比底部留白更糟。
   现在卡片紧贴页签下方，余量全部留在页尾。 */
.orch-odg-page { display: flex; flex-direction: column; }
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
/* ===== 总览：双栏工作台（2026-12-05 第八轮重写）=====
   推倒横向 7 列流程图，改成「左 64% 纵向运转架构 + 右 36% 常驻检查器」。
   三个结构性决定，对应横向版的三个硬伤：

   ① 主干自上而下。横向排布在宽屏下必然把最右块挤成竖条——7 块并列时每块
      只有约 1/7 宽度。纵向后主干卡拿到左区 66% 的整宽，零件名能完整铺开。
   ② 连线只走独立行距 / 列间隙。横向连线只能从卡片正中穿过，必然压字；
      这里主干卡之间夹一条 .orch-channel 独立行，箭头画在行内；
      协同块与主干之间的箭头画在两列之间的 .orch-base-arrows / .orch-sim-hint，
      文字在箭头下方另起一行。线条与文字物理隔离，写 CSS 画不歪。
   ③ 右区整高。横向版底部的扁平详情条既留死黑又与卡片口径打架；
      这里它是 36% 宽、与左区同高的常驻面板，读数与卡片同源（见脚本注释）。 */

.orch-workbench {
  /* 两栏等高：左区吃剩余宽度，右区给 360–420 的舒适区间。
     用户指定的比例是 1.8fr : 1fr（≈64% : 36%），右区下限 360 保证三格 KPI 排得开。 */
  display: grid;
  grid-template-columns: minmax(0, 1.8fr) minmax(360px, 1fr);
  gap: 20px;
  align-items: stretch;
  /* 撑满卡片剩余高度：这是消灭「下半屏死黑」的关键——
     左右两栏都拉满，右区内容不足时由 .orch-inspect 自己分配留白，
     而不是让整块工作台按内容缩成一条。 */
  flex: 1 1 auto;
  min-height: 0;
}

/* ---------- 左区：系统运转架构 ---------- */
.orch-arch { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.orch-arch__lede {
  margin: 0;
  font-size: var(--mk-fs-micro);
  line-height: 1.6;
  color: var(--mk-muted);
}
.orch-arch__grid {
  /* 三列：主干卡 / 中间齿轮列（箭头独占）/ 协同块。
     齿轮列 88px：首稿 64px 实测线只有 30px 长、箭头几乎看不见——
     它承担「这条箭头指向哪」的唯一线索，太窄就退化成装饰。
     行：entry / 01 / 通道 / 02 / 通道 / 03 —— 行由外层显式声明，
     所以「仿真与 01 同高」「底座跨 02~03」都是栅格保证的，不是 padding 凑的。 */
  display: grid;
  grid-template-columns: minmax(0, 1fr) 88px minmax(0, 320px);
  grid-template-rows: auto auto auto auto auto auto;
  column-gap: 0;
  row-gap: 0;
  align-items: stretch;
  flex: 1 1 auto;
  min-height: 0;
}
/* 起点横跨三列 */
.orch-entry {
  grid-column: 1 / -1;
  grid-row: 1;
  display: flex; align-items: baseline; gap: 8px;
  padding: 0 0 10px;
}
.orch-entry__who { font-size: var(--mk-fs-micro); font-weight: 600; color: var(--mk-ink); }
.orch-entry__what { font-size: var(--mk-fs-micro); color: var(--mk-faint); }

/* 行容器：左卡 + 中间齿轮 + （首行）右侧协同块。
   行高由 max(左, 右) 决定，但**卡片本身不拉伸**：
   首稿让卡片 stretch 到与协同块同高，结果 01 卡里只有两行内容却被拉到 163px，
   下半截空着——「对齐」变成了「框内留白」。
   现在卡片 align-self: start 按内容走，行高仍由最高的那块决定，
   齿轮列 stretch 拿满整行高度（箭头才有完整跨度）。 */
.orch-row {
  display: grid;
  grid-column: 1 / -1;
  grid-template-columns: subgrid;
  align-items: stretch;
}
.orch-row > .orch-node { align-self: start; }
/* 协同块同样按内容高度，只对齐到行首——「与 01 同高」的目标是
   **顶边对齐**（读起来是同一条水平线），不是「底部也齐」。
   强行等高会把内容少的那张撑出空底，那正是横向版被批评的「巨型空框」。 */
.orch-row > .orch-row__side > .orch-node { align-self: start; }
.orch-row > .orch-channel { align-self: stretch; }
.orch-row--r1 { grid-row: 2; }
.orch-row--c1 { grid-row: 3; }
.orch-row--r2 { grid-row: 4; }
.orch-row--c2 { grid-row: 5; }
.orch-row--r3 { grid-row: 6; }
/* 行内：左卡占第 1 列，齿轮占第 2 列，协同块占第 3 列 */
.orch-row > .orch-node,
.orch-row > .orch-channel { grid-column: 1; }
.orch-row > .orch-gear { grid-column: 2; }
.orch-row > .orch-row__side { grid-column: 3; }
/* 卡片右缘给齿轮列留出 12px：视觉上「卡片 — 间隙 — 箭头 — 间隙 — 协同块」，
   而不是卡片直接顶着箭头 */
.orch-row > .orch-node { margin-right: 12px; }
.orch-row > .orch-channel { margin-right: 12px; }
/* 底座跨 02 行到 03 行（含中间通道行），占第 3 列 */
.orch-row--base {
  grid-column: 3;
  grid-row: 4 / span 3;
  align-self: stretch;
}
/* 行间距：卡片之间留出呼吸，通道行本身就是间距的承载体 */
.orch-row--r1 > .orch-node { margin-bottom: 0; }
.orch-row--r3 > .orch-node { margin-bottom: 0; }
/* 通道行缩进到主干卡内容左缘之下，读作「两卡之间的连接」 */
.orch-row--c1 > .orch-channel,
.orch-row--c2 > .orch-channel { margin: 2px 0; }

/* ---------- 节点卡（主干 / 底座 / 旁路共用骨架） ---------- */
.orch-node {
  display: flex; flex-direction: column; gap: 6px;
  width: 100%;
  padding: 14px 16px;
  text-align: left;
  font: inherit; color: var(--mk-ink); cursor: pointer;
  border: 1px solid var(--mk-line);
  /* 顶部 2px 语义色条：Quiet UI 的「有颜色」在这里，不是把卡涂成蓝底 */
  border-top: 2px solid var(--mk-role-line, transparent);
  border-radius: var(--mk-radius-lg);
  background: var(--mk-surface);
  transition: border-color 0.15s ease, opacity 0.15s ease;
}
.orch-node--trunk { --mk-role-line: var(--mk-role-trunk); }
.orch-node--base { --mk-role-line: var(--mk-role-base); }
.orch-node--sim { --mk-role-line: var(--mk-role-bypass); }
/* 悬停/选中：只改三个中性边，不碰顶部语义色条
   （写 border-color 四边简写会把顶条刷成主题蓝，实测过） */
.orch-node:hover,
.orch-node.is-active {
  border-left-color: var(--mk-blue);
  border-right-color: var(--mk-blue);
  border-bottom-color: var(--mk-blue);
}
.orch-node__head { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; }
.orch-node__idx {
  font-size: var(--mk-fs-micro); font-weight: 600;
  color: var(--mk-role-trunk-ink, var(--mk-muted));
  font-variant-numeric: tabular-nums;
}
.orch-node__title { font-size: var(--mk-fs-body, 14px); font-weight: 600; }
.orch-node__id { font-size: var(--mk-fs-micro); color: var(--mk-faint); }
/* 脉搏挂右侧：卡片右上角，与检查器三格读数同源（同一个 pulseOf） */
.orch-node__pulse {
  margin-left: auto;
  display: inline-flex; align-items: center; gap: 4px;
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.orch-node__pulse.is-warn { color: var(--mk-role-trigger-ink); }
.orch-node__dot {
  width: 5px; height: 5px; border-radius: 50%;
  background: var(--mk-role-trigger);
  animation: orch-pulse-blink 2.4s ease-in-out infinite;
}
.orch-node__duty { font-size: var(--mk-fs-micro); line-height: 1.6; color: var(--mk-muted); }
/* 零件名：铺开排列，长 id 靠 ellipsis 收，全名始终在 title 里 */
.orch-node__parts { display: flex; flex-wrap: wrap; gap: 4px 10px; }
.orch-node__parts--col { flex-direction: column; gap: 3px; }
.orch-node__part {
  font-size: var(--mk-fs-micro);
  color: var(--mk-ink);
  max-width: 100%;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.orch-node__part--more { color: var(--mk-faint); }
.orch-node__foot {
  display: flex; align-items: center; gap: 10px; flex-wrap: wrap;
  font-size: var(--mk-fs-micro);
  color: var(--mk-faint);
}

/* ---------- 移交通道行（连线与文字物理隔离的关键） ---------- */
.orch-channel {
  position: relative;
  display: flex; align-items: center; gap: 12px;
  width: 100%;
  padding: 8px 16px 8px 14px;
  text-align: left;
  font: inherit; cursor: pointer;
  background: none;
  border: 1px dashed transparent;
  border-radius: var(--mk-radius-md, 8px);
  transition: background-color 0.15s ease, border-color 0.15s ease;
}
.orch-channel:hover,
.orch-channel.is-active {
  background: color-mix(in srgb, var(--mk-role-trunk) 5%, transparent);
  border-color: var(--mk-role-trunk-line);
}
/* 箭头轨道：**占据一条独占的 flex 列**（不是绝对定位）。
   上一稿用 position:absolute + left:6px，主体 padding-left:22px——
   实测两者只差 16px，在暗底上读起来就是「竖线压在文字开头」。
   现在 rail 是 flex 子项，宽度 14px，文字在它右侧 12px 外另行开始：
   线与字分属不同的盒，重叠在几何上不可能发生。 */
.orch-channel__rail {
  flex: 0 0 14px;
  align-self: stretch;
  position: relative;
  display: flex; align-items: stretch;
}
.orch-channel__svg {
  width: 14px;
  height: 100%;
  overflow: visible;
  pointer-events: none;
}
.orch-channel__svg path:not(.orch-channel__tip) {
  stroke: var(--mk-role-trunk);
  stroke-width: 1.4;
  opacity: 0.45;
  stroke-dasharray: 4 4;
  animation: orch-flow-down 2.8s linear infinite;
}
.orch-channel__tip { fill: var(--mk-role-trunk); opacity: 0.5; }
.orch-channel.is-hot .orch-channel__svg path:not(.orch-channel__tip),
.orch-channel.is-active .orch-channel__svg path:not(.orch-channel__tip) {
  opacity: 0.95;
  animation-duration: 1.5s;
}
.orch-channel.is-hot .orch-channel__tip,
.orch-channel.is-active .orch-channel__tip { opacity: 0.95; }
.orch-channel__body { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.orch-channel__label { font-size: var(--mk-fs-micro); font-weight: 600; color: var(--mk-ink); }
.orch-channel__meta {
  display: block;
  font-size: var(--mk-fs-micro);
  color: var(--mk-faint);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}

/* ---------- 齿轮列：所有连接箭头的唯一住所 ---------- */
/* 为什么单独开一列（2026-12-05 第八轮第二稿）：
   上一稿把箭头画在卡片内部（`position: absolute; left: 6px`），
   实测它与正文起点只差 16px，视觉上就是「线压在字上」。
   现在箭头占第 2 列（64px 宽），左侧是卡片、右侧是协同块，
   线与任何文字都不在同一格内——这是结构保证，不是间距微调。
   箭头水平指向左（协同块 → 主干），文字压在箭头下方。 */
.orch-gear {
  position: relative;
  display: flex; flex-direction: column; align-items: center; justify-content: center;
  gap: 5px;
  padding: 0 10px;
  min-width: 0;
}
/* 线拉满齿轮列的可用宽度（左右各留 10px 内衬），箭头三角压在左端指向主干 */
.orch-gear svg { width: 100%; height: 10px; overflow: visible; }
.orch-gear svg line {
  stroke: var(--mk-role-base); stroke-width: 1.4; opacity: 0.5;
  stroke-dasharray: 5 4;
  animation: orch-flow-left 3s linear infinite;
}
.orch-gear svg path { fill: var(--mk-role-base); opacity: 0.6; }
.orch-gear__label {
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
  white-space: nowrap;
  text-align: center;
  line-height: 1.3;
}
/* 旁路注入：紫，虚线更碎（与底座的青绿区分开） */
.orch-gear--sim svg line {
  stroke: var(--mk-role-bypass);
  stroke-width: 1.3;
  stroke-dasharray: 3 2.5;
  animation-duration: 3.4s;
}
.orch-gear--sim svg path { fill: var(--mk-role-bypass); opacity: 0.7; }
/* 反向（往右）：底座写回课堂 */
.orch-gear--rev svg line { animation-name: orch-flow-right; }
/* 双向：两条相反的线 */
.orch-gear--both svg line { animation-name: orch-flow-right; }
.orch-gear--both::before {
  content: '';
  position: absolute;
  top: calc(50% - 8px);
  left: 6px; right: 6px;
  height: 1px;
  background: repeating-linear-gradient(
    to left,
    var(--mk-role-base) 0 5px, transparent 5px 9px
  );
  opacity: 0.5;
  animation: orch-gear-drift 3s linear infinite;
}
@keyframes orch-gear-drift { to { background-position-x: -9px; } }

/* ---------- 右区：常驻检查器 ---------- */
.orch-inspect {
  /* 整高：与左区同高。内容不足时把余量均匀分给各段之间的**间距**，
     而不是全部堆在底部——那是「没加载完」的观感，也是横向版底部扁平条的毛病。
     space-between 只在内容确有富余时生效，内容超长时各段自然贴合。 */
  display: flex; flex-direction: column;
  justify-content: space-between;
  gap: 16px;
  min-width: 0;
  padding: 16px;
  border: 1px solid var(--mk-line);
  border-radius: var(--mk-radius-lg);
  background: var(--mk-surface);
  overflow-y: auto;
  overscroll-behavior: contain;
}
/* 各段的间距靠 gap 撑，段内元素保持紧凑 */
.orch-inspect > * { flex: none; }
.orch-inspect__head { display: flex; flex-direction: column; gap: 6px; align-items: flex-start; }
.orch-inspect__eyebrow {
  font-size: var(--mk-fs-micro);
  color: var(--mk-faint);
  letter-spacing: 0.04em;
}
.orch-inspect__titlerow { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; }
.orch-inspect__title { margin: 0; font-size: var(--mk-fs-emphasis); font-weight: 600; }
.orch-inspect__id { font-size: var(--mk-fs-micro); color: var(--mk-faint); }
.orch-inspect__duty { margin: 0; font-size: var(--mk-fs-micro); line-height: 1.6; color: var(--mk-muted); }

/* 三格 KPI：紧凑并排，等宽 */
.orch-inspect__kpis {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 1px;
  background: var(--mk-line);
  border: 1px solid var(--mk-line);
  border-radius: var(--mk-radius-md, 8px);
  overflow: hidden;
}
.orch-inspect__kpis--one { grid-template-columns: minmax(0, 1fr); }
.orch-inspect__kpi {
  display: flex; flex-direction: column; gap: 4px;
  padding: 10px 12px;
  background: var(--mk-surface);
}
.orch-inspect__kpi-label { font-size: var(--mk-fs-micro); color: var(--mk-faint); }
.orch-inspect__kpi-value {
  font-size: var(--mk-fs-emphasis);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.orch-inspect__kpi.is-warn .orch-inspect__kpi-value { color: var(--mk-role-trigger-ink); }

.orch-inspect__sec { display: flex; flex-direction: column; gap: 8px; }
.orch-inspect__sec-title {
  margin: 0;
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  color: var(--mk-muted);
}
.orch-inspect__mechanisms { display: flex; flex-direction: column; gap: 6px; margin: 0; padding: 0; list-style: none; }
.orch-inspect__mech { display: flex; align-items: center; gap: 8px; font-size: var(--mk-fs-micro); }
/* 语义色点：三类机制一眼分开，但不做底不做框 */
.orch-inspect__mech-dot { width: 6px; height: 6px; border-radius: 50%; flex: none; }
.orch-inspect__mech.is-llm .orch-inspect__mech-dot { background: var(--mk-role-trunk); }
.orch-inspect__mech.is-code .orch-inspect__mech-dot { background: var(--mk-role-base); }
.orch-inspect__mech.is-decision .orch-inspect__mech-dot { background: var(--mk-role-bypass); }
.orch-inspect__mech-layer { color: var(--mk-faint); min-width: 52px; }
.orch-inspect__mech-name { color: var(--mk-ink); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.orch-inspect__line { display: flex; gap: 8px; margin: 0; font-size: var(--mk-fs-micro); line-height: 1.6; }
.orch-inspect__k { color: var(--mk-faint); min-width: 32px; flex: none; }
.orch-inspect__families { display: flex; flex-direction: column; gap: 4px; margin: 0; padding: 0; list-style: none; }
.orch-inspect__families li { display: flex; align-items: center; gap: 8px; font-size: var(--mk-fs-micro); color: var(--mk-muted); }
.orch-inspect__families b { margin-left: auto; color: var(--mk-ink); font-variant-numeric: tabular-nums; }
.orch-inspect__dot { width: 6px; height: 6px; border-radius: 50%; flex: none; }
/* 口径说明：比正文再淡一档、带一条左侧细线，读作「附注」而不是又一段读数 */
.orch-inspect__caliber {
  margin: 4px 0 0;
  padding-left: 8px;
  border-left: 2px solid var(--mk-line);
  font-size: var(--mk-fs-micro);
  line-height: 1.6;
  color: var(--mk-faint);
}

.orch-inspect__actions { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.orch-inspect__link {
  padding: 6px 0;
  font: inherit;
  font-size: var(--mk-fs-micro);
  color: var(--mk-blue-text);
  background: none; border: 0;
  cursor: pointer;
}
.orch-inspect__link:hover { text-decoration: underline; }

/* ---------- 动效 ---------- */
@keyframes orch-flow-down { to { stroke-dashoffset: -16; } }
@keyframes orch-flow-left { to { stroke-dashoffset: 16; } }
@keyframes orch-flow-right { to { stroke-dashoffset: -16; } }
@keyframes orch-pulse-blink {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.35; }
}

/* ---------- 聚光灯：悬停只点亮直连对象，其余降到 30% ---------- */
.orch-workbench.is-focus .orch-node:not(.is-hot),
.orch-workbench.is-focus .orch-channel:not(.is-hot) { opacity: 0.3; }

/* ---------- 窄档：右区收到下方，主干不再挤 ---------- */
@media (max-width: 1240px) {
  .orch-workbench { grid-template-columns: minmax(0, 1fr); }
  .orch-arch__grid { grid-template-columns: minmax(0, 1fr); row-gap: 16px; }
  .orch-inspect { max-height: none; }
}

@media (prefers-reduced-motion: reduce) {
  .orch-channel__svg path,
  .orch-sim-hint__svg line,
  .orch-base-arrow svg line,
  .orch-node__dot { animation: none; }
}
</style>