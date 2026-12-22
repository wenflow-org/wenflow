<template>
  <!-- ===== 加载完成：原型 renderSkillDetail 的完整版式 =====
       hero（头像「S」+ 技能名 + 归属 Agent · 类别副文 + 健康/类别/模型/版本 pills + 动作）
       → 页签栏 → 各页签内容卡（原型卡片/表格/代码块词汇）。
       Prompt 编辑是弹层（原型 openPromptModal：modal modal--wide），不是页签。 -->
  <div v-if="view" class="mk-page skd">
    <!-- 身份以**英文 canonical id** 为主（用户拍板 2026-10-14：中文名只是别名，且代码注册表与声明源
         实测 17/34 不同名，拿中文当身份会认错技能——如当时显示的「学习路径规划」并不是声明源里的名字）；
         中文名降为副行别名，只出现一次。 -->
    <MkDetailHero avatar="S" :title="view.id" :sub="heroSub" :desc="heroDesc">
      <template #pills>
        <!-- 健康徽标：带窗口词（「N 次失败」不带窗口会被读成全量，评审「窗口冒充全量」）。
             2026-11-11（困惑测试 #76）：只在真有失败时可点（落到执行日志的失败筛选）；
             健康/空闲降级为静态徽章——原先恒为 button，点后零反馈。 -->
        <button v-if="stat.errors > 0" type="button" class="mk-badge skd-badge-btn" :class="healthBadge.cls" :title="`${healthBadge.title}。点击按失败筛选打开执行日志`" @click="openFailureLogs">{{ healthBadge.text }}</button>
        <span v-else class="mk-badge" :class="healthBadge.cls" :title="healthBadge.title">{{ healthBadge.text }}</span>
        <!-- 类别人话（Skills.vue:194 同字段判例）：裸枚举 teaching → 「教学」，title 保留原值备查 -->
        <span class="mk-badge mk-badge--muted" :title="`类别：${view.category}（来源：${view.categorySource}）`">{{ categoryText(view.category) }}</span>
        <!-- 2026-10-24 用户「还是重复部分」：生效模型只在运行时「生效值」里出现一次（带来源），
             hero 不再重复一枚模型徽标——同一页同一事实两处读数。 -->
        <span v-if="promptVersionText" class="mk-badge mk-badge--info" :title="promptVersionTitle">线上生效 {{ promptVersionText }}</span>
      </template>
      <!-- 2026-10-23：详情各域跟随顶栏刷新广播（liveRefreshSeq → load(true)），hero 不再出刷新钮 -->
    </MkDetailHero>

    <!-- 页签栏 + 页签内容（2026-12-09 用户「框框有点多」）。
         原先整块装在一张 .mk-card 里：外层一张卡、每段再各一张卡、表格与协议条目
         还各带一层圆角边框——三层套娃，正是 mk-primitives 里写明的禁用形态
         （「白卡内禁止大面积灰底铺块」「不再出现灰页 → 白卡 → 灰子块」）。
         现在页签栏直接落页面底（与 LearnerDetail / VirtualProfile 同构），
         各段本身就是顶层卡，不再有「卡中卡」。
         visited + v-show 惰性挂载（原设计页 #128 判例）：首次激活才挂载、之后保状态。 -->
    <MkSubTabs :tabs="TABS" v-model="tab" />
    <div class="skd-pane">
        <!-- ========== 协议（查看 / 编辑两态：契约 · 流程 · 生效 Prompt ↔ 核心文件编辑） ========== -->
        <div v-if="designTabShown('protocol')" v-show="tab === 'protocol'" class="skd-bloc">
          <!-- 2026-11-06 整合：这里原本平铺着 5 张只读卡（输入契约 / 输出契约 / 回合状态机 /
               终止条件 / System Prompt），与下方编辑器渲染同一份数据的两层。只读呈现已下沉进
               ProtocolTab 的查看态，宿主只负责喂它已经取到的数据（生效 Prompt、运行时契约）。 -->
          <ProtocolTab
            :skill-id="skillId"
            :reload-tick="coreReloadTick"
            :system-prompt="systemPromptText"
            :prompt-state="promptStateText"
            :prompt-error="promptError"
            :runtime-contract="overviewItem?.runtimeContract ?? null"
            :routing-note="routingZeroNote"
            @reload="load(true)"
            @open-prompt="openPromptModal"
          />
        </div>

        <!-- ========== 试跑（原型 trial：样例输入 + 执行链路 + 输出 + 对比；唯一的输入/运行入口在 TrialTab） ========== -->
        <div v-if="designTabShown('trial')" v-show="tab === 'trial'" class="skd-bloc">
          <!-- 设计页「试跑」内容（表达试跑编辑器 + 当前生效 Prompt 参照 + 最近调用） -->
          <TrialTab
            :skill-id="skillId"
            :refresh-tick="refreshTick"
            :seed="trialSeed"
            @dirty="(d) => onTabDirty('trial', d)"
          />
        </div>

        <!-- ========== 版本与信息（原「版本」+「工程」合并；2026-11-08 用户「6 个页签合为 4 个」） ========== -->
        <div v-if="designTabShown('info')" v-show="tab === 'info'" class="skd-bloc">
          <!-- 设计页「版本」内容（在线变体 A/B + 核心文件版本回滚 + Prompt 版本 diff） -->
          <VersionsTab
            :skill-id="skillId"
            :refresh-tick="refreshTick"
            @core-rolled-back="onCoreRolledBack"
            @dirty="(d) => onTabDirty('versions', d)"
          />
        </div>

        <!-- ========== 运行时（原型 runtime：指标卡 + 模型与路由 + 保存配置；SkillDrawer 的配置/探测/最近调用迁入此页签） ========== -->
        <div v-if="designTabShown('runtime')" v-show="tab === 'runtime'" class="skd-bloc">
          <!-- 原型 renderSkillDetail 2349-2350：4 张独立 metricCard（KPI label/value/foot）。
               审核 #146：原页内私有 .skd-metric（与 MkKpi 同解剖，值档/4K 档各成一套）收编共享
               MkKpi + .mk-kpi-grid，档位由原语自带。
               2026-10-16 KPI 审计补完：四张卡此前完全没有窗口词（同页「N 次失败」徽标却带窗口），
               数字会被读成全量。窗口词挂读数带头一次，不在四张卡上各说一遍（同一口径不复读四行）。 -->
          <div class="skd-metric-band">
            <div class="mk-section__head">
              <h4 class="mk-section__title">运行指标</h4>
              <!-- R18 口径与总览 Top 5 / Skill 目录全量同源：非虚拟 × 本地 7 自然日 × 目录内 Skill，失败分类同走 classifyFailureKind。 -->
              <span class="mk-card__meta" title="运行指标统一口径（与总览 Top 5 / Skill 目录同源）：非虚拟账号（含测试/审计，不含虚拟学习者）· 近 7 天 = 本地 7 个自然日（今日 00:00 起往前 6 天）；成功率等剔除上游/基础设施失败与调用方中止">{{ statsRangeLabel }} · 非虚拟账号（不含虚拟学习者） · 统计口径：{{ RATE_BASIS_NOTE }}</span>
            </div>
            <section class="mk-kpi-grid" aria-label="运行指标">
              <MkKpi label="调用次数" :value="stat.calls" />
              <MkKpi
                label="失败"
                :value="stat.calls ? stat.errors : '—'"
                :tone="stat.calls > 0 && stat.errors > 0 ? 'bad' : ''"
                :hint="failKpiHint"
              />
              <MkKpi label="成功率" :value="successRate" :tone="rateTone" :title="`${statsRangeLabel}窗口 · 非虚拟账号（含测试/审计，不含虚拟学习者）；${RATE_BASIS_NOTE}。${RATE_THRESHOLD_NOTE}`" />
              <MkKpi label="平均耗时" :value="stat.calls ? fmtMs(stat.avgMs) : '—'" />
            </section>
            <!-- 2026-12-21 用户「caller_abort 口径分裂：7/2 失败 vs 5/0 失败」：
                 不改成败率口径（A 方案：剔除 caller_abort），但在 KPI 下把被剔除的条数写成可见对账行——
                 「原始 7 = 有效 5 + 调用方中止 2」，与下方「最近调用」原始记录逐条对得上。 -->
            <p v-if="excludedReconcileNote" class="mk-card__note skd-reconcile-note">{{ excludedReconcileNote }}</p>
          </div>
          <!-- 「统计来源：Skill 执行日志」说明行 2026-10-25 撤除（用户「文案去掉」）：
               这行只是把指标从哪张日志表聚合出来的实现细节报给运营，KPI 卡头已有窗口词；
               来源字段仍在「工程」页签的工程信息里可查（排查口径时才需要）。 -->
          <!-- 运行时限制 / 模型配置 / 模型测试三张卡 2026-10-19 从本页删除：
               它们与下方 RuntimeTab（设计区块）渲染的是同一套配置的第二份可编辑副本
               （同一份 skill_model_configs、两个独立表单各自保存），页面上同题两遍，
               而且各改各的互不可见。改由 RuntimeTab 单点承载（用户「要重新优化设计，
               参考模型接入的设计」）；本页只留只读读数：运行指标 + 最近调用。
               运行时限制那点信息（请求超时）在 RuntimeTab 的「生效值」胶囊与超时字段里已有。 -->
          <!-- 设计页「运行时」内容（模型与路由 + 完整运行时配置 + 模型测试） -->
          <RuntimeTab
            :skill-id="skillId"
            :refresh-tick="refreshTick"
            @dirty="(d) => onTabDirty('runtime', d)"
          />
          <!-- 最近调用（SkillDrawer「概览」迁入：点行跳执行日志 Trace） -->
          <section class="mk-card">
            <div class="mk-card__head">
              <h3 class="mk-card__title">最近调用</h3>
              <div class="mk-card__head-right">
                <!-- 条数（S 状态型，2026-12-09 收口）：只说「这里有几条」。
                     原先这里还挂一句「按时间倒序采样，不是窗口内全量——失败总数看「失败」这一格读数」，
                     是解释取数机制 + 指着同屏另一个元素说话，属解释/注释型，正文已删；
                     那句唯一有用的信息（失败以 KPI 为准）收进「失败」格的 title。 -->
                <span class="mk-card__meta" title="原始记录：不做成功率剔除，含上游失败与调用方中止；与上方运行指标 KPI 不是同一统计口径">{{ recent.length ? `最近 ${recent.length} 条` : '近 7 天记录' }} · 原始记录（含失败/取消）{{ recentCallerAbortCount ? ` · 其中 ${recentCallerAbortCount} 条调用方中止已取消（不计入上方失败）` : '' }}</span>
                <!-- 排查最常用的一跳（2026-11-11 第二轮）：列表只到单条 Trace，看「全部调用 / 为什么失败」
                     需要按该 Skill 过滤的执行日志。复用 ExecLogs 的 URL 契约（?agent=&range=，AdminConsole
                     由 intent 落 URL），不改后端；单条「看 Trace」仍保留在行上。 -->
                <button
                  type="button"
                  class="mk-link skd-loglink"
                  :title="`在执行日志里查看 ${skillId} 近 7 天的全部调用（失败行可再点进 Trace）`"
                  @click="openSkillLogs"
                >查执行日志</button>
              </div>
            </div>
            <div class="skd-pad skd-rows">
              <!-- 列头：无表头的 8 列在宽屏上读不出「用户端 / 会话 / —」各是什么 -->
              <div v-if="recent.length" class="skd-call skd-call--head" :class="{ 'skd-call--nosession': !recentHasSession }" aria-hidden="true">
                <span></span>
                <span class="skd-call__title">调用结果</span>
                <span class="skd-call__src">来源</span>
                <span v-if="recentHasSession" class="skd-call__session">会话</span>
                <span class="skd-call__model">模型</span>
                <span class="skd-call__tokens">Token</span>
                <span class="skd-call__time">时间</span>
                <span class="skd-call__ms">耗时</span>
                <span class="skd-call__act">操作</span>
              </div>
              <div
                v-for="s in recent"
                :key="s.id"
                class="skd-call"
                :class="{ 'skd-call--nosession': !recentHasSession }"
                role="button"
                tabindex="0"
                :title="recentRowTitle(s)"
                @click="openRecent(s)"
                @keydown.enter.prevent="openRecent(s)"
                @keydown.space.prevent="openRecent(s)"
              >
                <span class="skd-dot" :class="[`is-${s.status}`, { 'is-cancelled': isCallerAbortSpan(s) }]" role="img" :aria-label="recentDotLabel(s)" :title="recentDotLabel(s)"></span>
                <span class="skd-call__title">{{ recentRowText(s) }}</span>
                <!-- 2026-12-02 用户：来源 / 会话 / 模型 / token 拆成独立列横向摊开。
                     原先四项塞在标题下方、右侧时间与耗时贴边，2000px 宽屏中间留出大片空白；
                     现在同一条紧凑表格行，扫读时各列对得齐。 -->
                <span class="skd-call__src" :title="`触发入口：${s.sourceEntry || '未记录'}`">{{ sourceEntryLabel(s.sourceEntry) || '—' }}</span>
                <span v-if="recentHasSession" class="skd-call__session mono" :title="s.sessionId || '未记录关联会话'">{{ s.sessionId ? `会话 ${shortId(s.sessionId)}` : '—' }}</span>
                <span class="skd-call__model mono" :title="s.model || '未记录模型'">{{ s.model || '—' }}</span>
                <span class="skd-call__tokens mono" :title="`Prompt ${s.promptTokens ?? '—'} / Completion ${s.completionTokens ?? '—'}`">{{ tokenText(s) }}</span>
                <!-- 发生时间（2026-10-24 用户「最近调用可以加上调用时间」）：同日只给时:分，
                     跨天带月-日；完整时刻在 title -->
                <span v-if="s.ts" class="mono skd-call__time" :title="absDateTime(s.ts)">{{ callTimeLabel(s.ts) }}</span>
                <span v-else class="skd-call__time mk-na">—</span>
                <span class="mono skd-call__ms">{{ fmtMs(s.durationMs) }}</span>
                <span class="skd-call__act">
                  <button
                    type="button"
                    class="mk-link"
                    title="把这次真实调用的入参带进「在线试跑」，复现超时 / 失败"
                    @click.stop="trialFromRecent(s)"
                  >载入试跑</button>
                </span>
              </div>
              <MkLoading v-if="!recent.length && recentServer === null && !recentServerError" inline text="最近调用加载中…" />
              <div v-if="!recent.length && recentServerError" class="mk-empty--line" role="alert">
                最近调用查询失败，可能不是「没有调用」。
                <button type="button" class="mk-btn mk-btn--ghost" @click="loadRecentServer">重试</button>
              </div>
              <p v-else-if="!recent.length && recentServer !== null" class="mk-empty--line">近 7 天暂无该 Skill 的调用记录。</p>
            </div>
          </section>
        </div>

        <!-- ========== 工程（基础信息 · 依赖与发布 · 运行时契约 · 协议视图 · 规则总览）
             2026-11-08 并入「版本与信息」页签：底层代码路径 / DB 种子 ID / 哈希折进可折叠的
             开发者元数据，默认不摊在明面上（用户「把 TypeScript 代码文件路径和行号全摆在明面上」）。 ========== -->
        <div v-if="designTabShown('info')" v-show="tab === 'info'" class="skd-bloc">
          <!-- 2026-11-06 整合：这里原本还有一张「工程信息」kv 卡，与 EngineeringTab 的「基础信息」
               是同一批事实的第二套呈现（且一套是 .mk-facts、一套是手搓表）。合成一套，只留页签内那份。 -->
          <EngineeringTab v-if="overviewItem" :skill-id="skillId" :overview="overviewItem" />
          <!-- P0（2026-11-11）：overview 拉取失败 / 该 Skill 不在 agent-overview 里时，
               此前这一整块静默消失（读者以为页面就长这样）。给一句可读的缺失说明；
               版本表与 Prompt 段仍可用，不受影响。 -->
          <div v-else-if="!loading" class="skd-pad">
            <p class="mk-empty--line">未取到该 Skill 的登记元数据。</p>
          </div>
        </div>

        <!-- ========== 字段路由（只读流向视图）
             2026-12-01 用户「系统内只读检视、契约变更交给 AI」：撤掉页签内的「契约编辑」视图
             （11 列编辑表 / 图例 / 加字段 / 字段流转页跳转），只保留这张逐字段流向表。
             2026-12-05 用户「同屏三张同样的表、46 行还带彩标墙」：
             0 行时整张卡不出（只在契约卡角落说一句），有行时默认 8 行 + 跳专页。 ========== -->
        <div v-if="designTabShown('protocol')" v-show="tab === 'protocol'" class="skd-bloc">
          <section v-if="routingRows.length || routingsLoading || routingsFailed" class="mk-card">
            <div class="mk-card__head">
              <h3 class="mk-card__title">字段流向</h3>
              <div class="mk-card__head-right">
                <!-- 全表同一取值收成一句，替代逐行「隐藏」徽章（2026-11-11 去噪） -->
                <span
                  v-if="renderAllHidden && routingRowsFiltered.length"
                  class="mk-card__meta"
                  title="本表所有字段的渲染位都是隐藏，故省略「渲染」列（不是列丢了）：仅内部流转，不对外展示"
                >渲染全部隐藏（列已省略）</span>
                <span class="mk-card__meta">{{ routingRowsStateText }}</span>
                <button
                  v-if="routingRows.length"
                  type="button"
                  class="mk-link"
                  :title="`打开「字段流转」页按本 Skill 过滤，看它在整条链路上的前后去向`"
                  @click="openFieldFlowForSkill"
                >在「字段流转」中查看全部 {{ routingRows.length }} 项 →</button>
              </div>
            </div>
            <!-- 角色筛选（2026-11-08 用户「把 [全部 48][必填 4][方案产出 5]… 做成表格顶部的点击筛选」）：
                 48 行一次平铺读不完，先按产出角色收窄。
                 2026-11-12：改用全站筛选语汇 .mk-pill / .mk-pill__count——这是「筛选」不是
                 视图切换（mk-seg 的语义），原先一条深色分段条压在表头上方，权重比表还重。 -->
            <div v-if="routingRows.length" class="skd-segrow">
              <span class="skd-seglabel">字段角色</span>
              <div class="mk-pills skd-rolefilter" role="group" aria-label="按字段角色筛选">
                <button
                  type="button"
                  class="mk-pill"
                  :class="{ 'mk-pill--active': routingRoleFilter === '' }"
                  :aria-pressed="routingRoleFilter === ''"
                  @click="selectRoutingRole('')"
                >全部<span class="mk-pill__count">{{ routingRows.length }}</span></button>
                <button
                  v-for="c in routingRoleChips"
                  :key="c.id"
                  type="button"
                  class="mk-pill"
                  :class="{ 'mk-pill--active': routingRoleFilter === c.id }"
                  :aria-pressed="routingRoleFilter === c.id"
                  @click="selectRoutingRole(c.id)"
                >{{ c.label }}<span class="mk-pill__count">{{ c.count }}</span></button>
              </div>
            </div>
            <div class="skd-tablewrap">
              <table v-if="routingRowsFiltered.length" class="mk-table mk-table--nowrap">
                <thead>
                  <tr>
                    <th scope="col">字段</th><th scope="col">角色</th><th class="skd-th-wrap" scope="col">说明</th>
                    <!-- 2026-11-11（去噪）：全表同一取值时不再逐行复读——流向全空（—）则整列省略；
                         渲染全为「隐藏」时列省略、由卡头一行「渲染全部隐藏」说一次；内部/累积全空同理。 -->
                    <th v-if="hasHandoffCol" scope="col">流向</th>
                    <th v-if="!renderAllHidden" scope="col">渲染</th>
                    <th v-if="hasAttrCol" title="字段的两种属性：内部（不进用户可见回复）/ 累积（进学习者状态）" scope="col">内部 / 累积</th>
                    <th v-if="hasMaskedCol" scope="col">脱敏</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="r in routingRowsVisible" :key="`${r.agentId}:${r.fieldId}`">
                    <td class="mono">{{ r.fieldId }}</td>
                    <!-- 2026-12-05：角色/可见/属性退成中性软标——这批行是扫读表，
                         红/蓝/紫/绿四色实心胶囊把整页拉回「彩标墙」，颜色不再承担区分职责
                         （角色名已经在字面上说清）。 -->
                    <td><span v-if="r.roleLabel" class="mk-badge mk-badge--muted">{{ r.roleLabel }}</span><span v-else class="mk-na">—</span></td>
                    <td class="skd-td-wrap">
                      <template v-if="r.desc">{{ r.desc }}</template>
                      <span v-else class="mk-na">—</span>
                    </td>
                    <td v-if="hasHandoffCol" class="mono">{{ r.handoffText }}</td>
                    <td v-if="!renderAllHidden"><span class="mk-badge mk-badge--muted">{{ r.render === 'visible' ? '可见' : '隐藏' }}</span></td>
                    <td v-if="hasAttrCol">
                      <span v-if="r.internal" class="mk-badge mk-badge--muted">内部</span>
                      <!-- 2026-11-02 评审：同一个属性在契约编辑页写「累积」、这里写「累计」，
                           一个词两种写法。统一成「累积」（字段路由图例 / 编排图 / 加字段向导同词） -->
                      <span v-if="r.accumulate" class="mk-badge mk-badge--muted">累积</span>
                      <span v-if="!r.internal && !r.accumulate" class="mk-na">—</span>
                    </td>
                    <td v-if="hasMaskedCol">
                      <span class="mk-badge mk-badge--muted">{{ r.masked ? '已脱敏' : '明文' }}</span>
                    </td>
                  </tr>
                </tbody>
              </table>
              <div class="skd-pad" v-else>
                <MkLoading v-if="routingsLoading" inline text="字段路由加载中…" />
                <p v-else-if="routingsNotApplicable" class="mk-empty--line">该 Skill 不适用字段路由。</p>
                <div v-else-if="routingsFailed" class="mk-alert mk-alert--row" role="alert">
                  <span class="mk-alert__msg">字段路由加载失败。</span>
                  <button type="button" class="mk-alert__btn" @click="load(true)">重试</button>
                </div>
                <p v-else class="mk-empty--line">{{ routingEmptyText }}</p>
              </div>
            </div>
            <!-- 默认只铺 8 行：goal-conversation 这类 46 行的表一屏放不下，
                 把后面的内容顶出视野；要读全量时展开，或跳专页按 Skill 过滤看。 -->
            <div v-if="routingRowsFiltered.length > ROUTING_PREVIEW_N" class="skd-pad">
              <button type="button" class="mk-btn mk-btn--sm" @click="routingExpanded = !routingExpanded">
                {{ routingExpanded ? '收起' : `展开其余 ${routingRowsFiltered.length - ROUTING_PREVIEW_N} 行` }}
              </button>
            </div>
          </section>
        </div>
      </div>

    <!-- ===== Prompt 弹层（只读查看；修改走仓库 / AI 工作流） ===== -->
    <Teleport to="body">
      <div v-if="pmOpen" ref="pmMaskRef" class="mk-modal">
        <div ref="pmPanelRef" class="mk-modal__panel mk-modal__panel--wide skd-pm" role="dialog" aria-modal="true" aria-label="查看 Prompt（只读）">
          <div class="mk-modal__head">
            <h2 class="mk-modal__title">查看 Prompt · {{ view?.name }}</h2>
            <button type="button" class="mk-modal__close" aria-label="关闭" @click="closePromptModal"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" style="display:block"><path d="M18 6 6 18M6 6l12 12" /></svg></button>
          </div>
          <div class="mk-modal__body skd-pm__body">
            
            <label class="skd-field">
              <span>system</span>
              <textarea ref="pmTextRef" :value="pmText" class="mk-input mono skd-ta" rows="12" spellcheck="false" readonly></textarea>
            </label>
          </div>
          <div class="mk-modal__foot">
            <button type="button" class="mk-btn" @click="copyPromptDraft">复制内容</button>
            <button type="button" class="mk-btn mk-btn--primary" @click="closePromptModal">关闭</button>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- 最近调用 → 执行详情抽屉（不离开本页，保留 Skill 上下文） -->
    <!-- 2026-12-09 抽屉审计：删掉 @trace="openDrawerTrace" —— ExecLogDetailDrawer 的
         emits 只有 close / retry，从不发 trace，这个监听与它背后的函数都是死的。
         抽屉底栏已收敛成单枚关闭，跨页排查走卡头「查看执行日志」那条既有出口。 -->
    <ExecLogDetailDrawer
      v-if="recentDrawer"
      :log="recentDrawer"
      :detail="recentDetail[recentDrawer.id] ?? null"
      :loading="recentDetailLoading === recentDrawer.id"
      :failed="!!recentDetailFailed[recentDrawer.id]"
      @close="recentDrawer = null"
      @retry="retryRecentDetail"
    />
  </div>

  <!-- ===== 未找到：ID 未注册或 live/meta 均不可得 ===== -->
  <div v-else-if="notFound" class="mk-page skd">
    <MkEmptyState
      title="未找到该 Skill"
      :description="`「${skillId}」不在已登记的 Skill 列表里：ID 可能有误，或该 Skill 已下线并从目录移除。`"
      action-text="返回列表"
      @action="closeSubPage"
    >
      <!-- 图标走 #icon 插槽（2026-11-02 评审：原 ◌ 字形在这个尺寸下几乎看不见，像图标没渲染）。
           线性图标是全站既有语汇，此处只是避开那个过小的字符字形。 -->
      <template #icon><FileQuestionMark :size="24" :stroke-width="1.5" aria-hidden="true" /></template>
    </MkEmptyState>
  </div>

  <!-- ===== 首次加载：骨架屏（形状走 MkSkeleton 版式） ===== -->
  <div v-else class="mk-page skd">
    <div class="skd-skel" aria-hidden="true">
      <MkSkeleton variant="identity" :avatar="52" />
      <MkSkeleton variant="cards" :count="1" :h="120" :cols="1" :radius="12" />
    </div>
  </div>
</template>

<script setup lang="ts">
/**
 * 技能详情二级页（newui 原型 renderSkillDetail 的落点，2026-10-01 新建）。
 *
 * 原型口径：hero（S 头像 + 技能名 + 归属副文 + 状态/版本/路由 pills + 动作）
 * → 单张卡内 6 个 subtab（运行时 / 协议 / 试跑 / 版本 / 工程 / 字段路由；2026-10 可读性批把运行时置首：
 *   健康+证据先于配置；页签写/读 ?tab=，深链/刷新可寻址）
 * → Prompt 编辑是弹层（openPromptModal：modal modal--wide），不是页签。
 * 数据口径：全部来自现有接口的真实字段——live 注册表档案 + workbench meta +
 * effective-prompt + skill_model_configs + model-probe + 字段路由 + Prompt 版本 + core YAML；
 * 原型有而后端没有数据源的展示项一律空态并注明来源缺失（回合状态机 / 终止条件 / 执行链路 /
 * 试跑对比 / 依赖 chips / 四段发布流 / 脱敏列 / 版本日期作者），绝不硬造：
 *  - 回合状态机 / 终止条件 / 依赖 chips：防御式读 core YAML（stateMachine/states/termination/limits/inputs），
 *    当前 CoreFile schema 无这些字段 → 空态；
 *  - 执行链路 / 试跑对比：testSkill 仅回 output/success/duration → 执行链路空态、试跑对比整卡省略；
 *  - 四段发布流：后端无阶段状态接口 → 空态；
 * 功能口径：SkillDrawer 的四页签能力全部迁入对应页签（概览→运行时指标+最近调用、
 * Prompt→协议页签 System Prompt 卡、模型配置/模型测试→运行时页签）。
 * 2026-10-15：独立「Skill 设计页」退役，其可编辑六页签内容**平铺进本页**——
 * 每个页签 = 上方只读概览（本页原有区块）+ 下方设计区块（skill-design/*-tab 子组件），
 * 重复暂留（用户拍板「先平铺」）；脏态守卫（协议编辑器 / 运行时 / 试跑 / 版本）见文件尾。
 * /admin/skills/:agentId 与 /admin/skill-workbench/:agentId 深链已重定向到本页。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { onBeforeRouteLeave, useRoute, useRouter, type LocationQueryRaw } from 'vue-router'
import { subPage, closeSubPage, setSubPageLabel, skillStatOf, recentSpansOf, investigateAgent, intent, type TraceSpan } from './store'
import { detailPathOf } from './admin-shell/detailPaths'
import { liveSkillProfiles, liveExtraProfiles, liveSkillStatsRange, liveRefreshSeq, mapLogsToSpans, fetchLogDetail, errMsg, SKILL_STATS_RANGE_LABELS, type RawLog, type LogDetail } from './live'
/* P2-15（设计评审）：版本状态走共享字典（与设计页 versions-tab 同域同词：ARCHIVED→已归档），
   删本页本地 versionStatusText（只映射 ACTIVE/DRAFT，ARCHIVED 直出英文） */
import { categoryText } from './statusText'
import { formatTime } from './cockpitFormat'
import { successRateText, successRateTone, RATE_THRESHOLD_NOTE, RATE_BASIS_NOTE } from './rate-utils'
import {
  adminSkillsApi,
  adminSkillWorkbenchApi,
  adminFieldRoutingsApi,
  adminPromptOpsApi,
  adminAgentsApi
} from '@/api/adminApi'
import MkDetailHero from '@/components/mk/MkDetailHero.vue'
import MkSubTabs from '@/components/mk/MkSubTabs.vue'
import MkEmptyState from '@/components/mk/MkEmptyState.vue'
import MkSkeleton from '@/components/mk/MkSkeleton.vue'
import { FileQuestionMark } from 'lucide-vue-next'
import MkLoading from '@/components/mk/MkLoading.vue'
import MkKpi from '@/components/mk/MkKpi.vue'
import { useOverlay, useMaskClose } from './useOverlay'
import { useEscape } from './useEscape'
import { askConfirm } from './useConfirm'
import { toast } from '@/utils/toast'
/* 设计页能力平铺（2026-10-15 用户拍板：独立设计页退役，内容就地铺进本页）——
   6 个 tab 正文是自包含子组件（各自 scoped 样式），直接挂到本页各页签只读区块下方。
   各子组件的脏态经 @dirty 上报，离开守卫见文件尾（原 SkillDesignPage 的守卫整套迁入）。 */
import { coreEditorState, callTimeLabel, failureText } from './skill-design/sdp-shared'
import ProtocolTab from './skill-design/protocol-tab.vue'
import TrialTab from './skill-design/trial-tab.vue'
import VersionsTab from './skill-design/versions-tab.vue'
import RuntimeTab from './skill-design/runtime-tab.vue'
import EngineeringTab from './skill-design/engineering-tab.vue'
import ExecLogDetailDrawer from './ExecLogDetailDrawer.vue'


/* ===== 4 页签（2026-11-08 用户「6 个重叠晦涩的页签合并为 4 个」）=====
   原 6 档里两对在自己抄自己：
     · 协议 vs 字段路由 —— 协议页右栏那堵「输出契约 48 字段」的纯英文变量墙，
       与字段路由页的中英对照表是同一批字段；
     · 版本 vs 工程 —— 工程页把 TypeScript 代码路径与行号、DB 种子 ID 摆在明面。
   合并后：
     运行概览   = 原「运行时」（指标 + 模型与路由 + 最近调用）
     指令与字段 = 原「协议」+「字段路由」（查看/编辑契约、流程、Prompt ↔ 逐字段流向表）
     在线试跑   = 原「试跑」
     版本与信息 = 原「版本」+「工程」（底层代码路径/哈希折进可折叠的开发者元数据）
   旧深链键（protocol/versions/engineering/routing/fields）由 normalizeSkdTab 别名兼容，不失效。 */
const TABS: Array<{ key: string; label: string }> = [
  { key: 'runtime', label: '运行概览' },
  { key: 'protocol', label: '指令与字段' },
  { key: 'trial', label: '在线试跑' },
  { key: 'info', label: '版本与信息' }
]
const DEFAULT_TAB = 'runtime'
const tab = ref(DEFAULT_TAB)
/* 字段流向表的角色筛选（2026-11-08 用户「把 [全部 48] [必填 4] [方案产出 5]… 做成表格顶部的
   点击筛选按钮，默认只看核心的必填与公开回复，不用一次看 48 行」）：'' = 全部 */
const routingRoleFilter = ref('')

/* ?skdTab= 写/读（tab 路由化，判例 LearnerDetail P0-2 / Orchestrator ?stage=&tab=）：
   深链/刷新/前进后退保持所在页签——此前页签不写 URL，刷新即回协议页。
   #133：键必须与宿主列表页 Skills 的 ?tab= 分开（列表已无页签，但 ?tab=run|model-routing
   等兼容键仍在）——本页在 /admin/skills?view=skill&id=… 上，与列表共用一个 ?tab= 会互相覆盖
   （详情内切页签 → 列表键被写成 versions → Esc 关闭后列表被静默重置）。 */
const tabRoute = useRoute()
const TAB_KEYS = new Set(TABS.map((t) => t.key))
/** #149 + 2026-11-08 合并：旧深链一律归一读取，以免已分享链接失效。
    fields / routing → 指令与字段；versions / engineering → 版本与信息 */
const TAB_ALIASES: Record<string, string> = {
  fields: 'protocol',
  routing: 'protocol',
  versions: 'info',
  engineering: 'info',
}
function normalizeSkdTab(t: unknown): string {
  if (typeof t !== 'string') return DEFAULT_TAB
  const key = TAB_ALIASES[t] || t
  return TAB_KEYS.has(key) ? key : DEFAULT_TAB
}
/* 2026-10-24 修键冲突：编排图用 ?tab=routing 表示「字段路由」子视图，本页也曾有同键页签。
   现在只兼容宿主列表/旧链的历史键，且显式排除 routing（它归编排图）。
   2026-11-08 修自伤：合并页签后本页多一个键 info（versions / engineering 都归一到它），
   它必须也在认领集合里，否则「从旧链进入 → 点『版本与信息』」会写回 ?tab=info、重读时不认领，
   页面自己弹回默认页「运行概览」。集合口径 =「所有会被写回 ?tab= 的键」，即全部合法页签键。 */
const LEGACY_TAB_KEYS = new Set(['runtime', 'protocol', 'trial', 'versions', 'engineering', 'fields', 'info'])
/** 读：优先本页自己的 skdTab；旧深链（?tab=versions 等）仍兼容，但不读 routing */
function readTabFromQuery(): string {
  const q = tabRoute?.query
  const own = q?.skdTab
  if (typeof own === 'string') return normalizeSkdTab(own)
  const legacy = q?.tab
  if (typeof legacy === 'string' && LEGACY_TAB_KEYS.has(legacy)) return normalizeSkdTab(legacy)
  return DEFAULT_TAB
}
/** 写回键（#133）：URL 上已有「本页页签键」的 ?tab= 时属旧深链，继续写回同一键（向后兼容）；
    否则一律写本页独立键 skdTab，绝不动宿主列表的 ?tab=（run / model-routing 兼容键） */
function useLegacyTabKey(): boolean {
  const t = tabRoute?.query?.tab
  // 旧别名（fields）同样视为本页键；routing 归编排图，不认领（见上）
  return typeof t === 'string' && LEGACY_TAB_KEYS.has(t)
}
// URL → tab（深链/刷新/前进后退；route 可能缺位——二级页可被无路由宿主挂载，防御式读取）
watch(
  [() => tabRoute?.query?.skdTab, () => tabRoute?.query?.tab],
  () => {
    const v = readTabFromQuery()
    if (v !== tab.value) tab.value = v
  },
  { immediate: true }
)
// tab → URL（replace 不污染历史栈；缺省档不占 URL，与 Orchestrator overview 缺省不写同约定）
watch(tab, (t) => {
  if (!router) return
  // 无匹配路由的宿主（测试/嵌入场景）不做 URL 回写，避免 vue-router「No match」噪声
  if (!router.currentRoute.value.matched.length) return
  const key = useLegacyTabKey() ? 'tab' : 'skdTab'
  const cur = typeof tabRoute?.query?.[key] === 'string' ? (tabRoute.query[key] as string) : ''
  if (t === DEFAULT_TAB) {
    if (cur) void router.replace({ query: { ...tabRoute.query, [key]: undefined } }).catch(() => {})
  } else if (cur !== t) {
    void router.replace({ query: { ...tabRoute.query, [key]: t } }).catch(() => {})
  }
})

/** hero 失败徽标（异常 / 有失败）→ 执行日志的该 Skill 失败筛选。
 *  2026-11-11（困惑测试 #76）：详情默认落点就是运行时页签，原先点击零反馈；
 *  2026-11-11 第二轮：从其它页签点它曾先切到运行概览、要再点一次才进日志（两跳），
 *  与「这是排查入口」的语义不符。现任何页签都直接落执行日志（?agent= + status=err），
 *  与总览事故卡同一判例；运行概览仍由页签直接进入。 */
function openFailureLogs() {
  if (!skillId.value) return
  investigateAgent(skillId.value)
}

/* ===== 设计页能力平铺：每个页签下半部挂设计页子组件 =====
   #128 判例（原 SkillDesignPage）：已激活过的页签才挂载、之后 v-show 保状态——
   否则切页签会反复卸载重建子组件（编辑器草稿/表单态丢失），且各子组件 immediate watch
   会在首屏齐发请求。visited 随页签激活单调增长。 */
const visited = reactive(new Set<string>([DEFAULT_TAB]))
watch(tab, (t) => visited.add(t))
/** 子组件重拉信号：发布 / 回滚后自增，各 tab 子组件 watch 它重拉（与编辑器内容无关） */
const refreshTick = ref(0)
const coreReloadTick = ref(0)
/** 试跑页签上报的「近 8 条失败」计数（原设计页状态条用；本页暂无状态条，保留接收以免子组件报错） */
/** 工程页签所需的完整 overview 条目（agent-overview 命中项；file/db/drift/runtimeContract 齐给）。
    形状与 skill-design/engineering-tab.vue 的 Overview 契约一致（该子组件按此取数）。 */
interface OverviewItem {
  kind: string
  agentId: string
  displayName?: string
  health?: string
  file?: { path?: string; hash?: string } | null
  db?: { id?: string; version?: number | string; hash?: string; useCount?: number; model?: string; publishedAt?: string } | null
  drift: 'in-sync' | 'file-vs-db-mismatch' | null
  runtimeContract?: Record<string, unknown> | null
  runtimeContractSource?: 'manifest' | 'default' | null
}
const overviewItem = ref<OverviewItem | null>(null)

/** 某一页签的设计能力是否已激活（决定是否挂载其子组件） */
const designTabShown = (key: string) => visited.has(key)

/* ===== 脏态多源登记（原 SkillDesignPage 整套迁入）=====
   coreEditorState 只管协议编辑器；运行时/试跑/版本等页签的未保存改动经 @dirty 上报。
   守卫按「任一处脏」拦截：进入别的 skill / 关闭本页 / 真正换 route record 时确认。 */
const tabDirty = reactive<Record<string, { dirty: boolean; label: string }>>({})
function onTabDirty(key: string, payload: { dirty: boolean; label: string }) {
  tabDirty[key] = payload
}
/** 当前所有未保存改动的来源（人话标签），空数组 = 无脏 */
function dirtyParts(): string[] {
  const parts: string[] = []
  if (coreEditorState.dirty) parts.push('协议编辑器')
  for (const v of Object.values(tabDirty)) if (v.dirty) parts.push(v.label)
  return parts
}
const anyDirty = () => dirtyParts().length > 0
const dirtySummary = () => dirtyParts().join('、')

/** 核心文件回滚后：重拉（回滚本身已改库） */
function onCoreRolledBack() {
  refreshTick.value++
  coreReloadTick.value++
}

/* 脏态离开保护（2026-10-15 设计页迁入本页后沿用同一套机制）：
   「关闭本页」是同路由的 query 变化（closeSubPage 去掉 ?view/?id）+ 宿主 <component :key>
   立即卸载本页——异步确认根本来不及拦，脏改动会被静默丢弃。
   故用 flush:'sync' 的 watch：subPage 一变即**同步复原**（Vue 本轮渲染仍见到复原值，
   组件不卸载），再弹确认：
     - 取消：保持复原（留在页内），AdminConsole 的 subPage→URL watch 合并中间态，URL 无抖动；
     - 确认：置放行标记并真正关闭 / 切到目标 skill。
   真正的跨记录导航（登出、跳公开页）仍由下方 onBeforeRouteLeave 兜底；刷新/关窗由 beforeunload 兜底。 */
let allowLeave = false
/** 本详情所在场景：取消离开守卫时用它把地址栏拉回本页（详情也可能从其它场景下钻，不能硬编码 skills）。
    2026-11-09 走查：取消后曾出现「地址栏平台总览 + 正文还是 Skill 详情 + 侧栏高亮平台总览」的
    半移动态（刷新即丢失详情）。组件单测可能不带 router，这里按需读取并回退 skills。 */
function skillDetailPath(id: string): string {
  const meta = (tabRoute as unknown as { meta?: { sceneId?: string } } | undefined)?.meta
  return detailPathOf(String(meta?.sceneId || 'skills'), 'skill', id)
}
/** 未保存改动的离开确认：两条离开通道（子页关闭/切 Skill，与跨页面离开）共用同一份文案。
    2026-11-09：原先两处各写一份逐字相同的文案，同一句话在一个文件里存了两份；
    文案只留这一处，标题按是否有落点区分（切 Skill / 离开详情）。
    返回类型跟 askConfirm 一致（真值即放行），调用方按真值判断。 */
function askDirtyLeave(target: unknown) {
  return askConfirm({
    title: target ? '切换 Skill' : '离开 Skill 详情',
    message: `当前 Skill 有未保存的修改（${dirtySummary()}），离开后将丢失。`,
    confirmText: '离开并放弃修改',
    danger: false
  })
}
watch(
  subPage,
  (sp, prev) => {
    if (allowLeave || !prev || prev.view !== 'skill') return
    const leaving = !sp || sp.view !== 'skill' || sp.id !== prev.id
    if (!leaving || !anyDirty()) return
    const target = sp // 想去哪：null=关闭；否则=新落点（切 skill 或跳别的二级页）
    /* 取消时要把地址栏还原成的那份 query：此刻 route 还没被宿主的 push 改掉（push 是排队执行、
       subPage 是同步复原），所以这里读到的就是离开前的形态（含所在页签 ?skdTab=）。 */
    const keepQuery: LocationQueryRaw = { ...((tabRoute as unknown as { query?: LocationQueryRaw } | undefined)?.query || {}) }
    delete keepQuery.view
    delete keepQuery.id
    delete keepQuery.skill
    subPage.value = prev // 同步复原，阻止卸载
    void (async () => {
      const ok = await askDirtyLeave(target)
      if (!ok) {
        /* 取消 = 留在本页：子页复原了，但宿主已经把 scene/URL 切到目标场景（侧栏点别的栏目时），
           只复原 subPage 会留下「地址栏与侧栏在目标页、正文还在本详情」的半移动态，刷新即丢详情。
           把 URL 显式拉回本场景 + 本详情的 query：宿主的 URL → scene 通道随后会把侧栏高亮也带回来
           （scene 与 route 一致时那条 watch 不清 subPage，见 AdminConsole 的同场景分支）。 */
        void router.replace({ path: skillDetailPath(prev.id), query: keepQuery })
        return
      }
      allowLeave = true
      if (target) subPage.value = target
      else closeSubPage()
    })()
  },
  { flush: 'sync' }
)

/* 跨记录路由离开（侧栏切场景 / 登出 / 跳公开页等真正换 route record）兜底确认；
   确认放行时置 allowLeave，避免 AdminConsole 清页后再触发上面的 subPage 守卫双确认。 */
onBeforeRouteLeave(async () => {
  if (!anyDirty()) return true
  const ok = await askDirtyLeave(null)
  if (ok) allowLeave = true
  return ok === true
})

function onPageBeforeUnload(e: BeforeUnloadEvent) {
  if (anyDirty()) {
    e.preventDefault()
    e.returnValue = ''
  }
}
onMounted(() => {
  window.addEventListener('beforeunload', onPageBeforeUnload)
})
/* 顶栏刷新：与旧 hero 刷新钮同一入口（各域强制重拉） */
watch(liveRefreshSeq, () => { void load(true) })
onBeforeUnmount(() => {
  window.removeEventListener('beforeunload', onPageBeforeUnload)
  /* #F3（原设计页判例）：coreEditorState 是模块级单例——卸载时显式复位，避免下次进入
     带出上一次的脏标记产生幽灵确认。tabDirty 随组件实例销毁，无需处理。 */
  coreEditorState.dirty = false
})

const router = useRouter()
const skillId = computed(() => (subPage.value?.view === 'skill' ? subPage.value.id || '' : ''))

/* ===== 身份：live 注册表档案优先，workbench meta 兜底（外挂能力 / 深链时注册表可能未就绪） ===== */
/** 类别权威源（#138）：live 技能列表接口（与 Skills 列表同源）优先——同一技能在两个接口返回
    不同枚举（live category='generation' / workbench meta category='teaching'），此前静默合成
    导致同页不同加载时刻显示两种类别。现显式披露来源，避免无解释的跳变。 */
interface SkillIdentity { id: string; name: string; category: string; categorySource: string; agentId: string; agentName: string; description: string }
/** workbench meta 松散契约（后端字段可选并持续新增；按已知键读取，不硬造展示） */
interface WorkbenchMeta {
  parentAgent?: { id?: string; name?: string }
  skill?: { id?: string; name?: string; category?: string; description?: string }
  modelConfig?: { model?: string; tier?: string; llmRequest?: { model?: string; source?: string } }
  /** stats.source 枚举 = 后端 UnifiedSkillStats.source（skill-runtime-contract.service.ts:27）；
      'none' 由 skills.ts:975 在无统计行时落为字面量（truthy，非「未返回」） */
  stats?: { source?: 'prompt_call_logs' | 'agent_call_logs' | 'none' | string; range?: string }
}
const meta = ref<WorkbenchMeta | null>(null)
const liveProfile = computed(() => {
  const id = skillId.value
  if (!id) return null
  return (
    liveSkillProfiles.value.find((p) => p.id === id) ||
    liveExtraProfiles.value.find((p) => p.id === id) ||
    null
  )
})
const view = computed<SkillIdentity | null>(() => {
  const lp = liveProfile.value
  if (lp) {
    return {
      id: lp.id,
      name: lp.name,
      category: lp.category,
      // #138：类别权威源 = live 技能列表（与 Skills 列表同源），显式披露
      categorySource: '技能列表 /admin/skills',
      agentId: lp.agentId || '',
      agentName: lp.agentName || String(meta.value?.parentAgent?.name || ''),
      // 功能简介只来自 workbench-meta（live 档案不带 description）：meta 未回来时为空，不编造
      description: String(meta.value?.skill?.description || '')
    }
  }
  const m = meta.value
  if (m) {
    return {
      id: skillId.value,
      name: m.skill?.name || skillId.value,
      category: m.skill?.category || '—',
      categorySource: 'workbench-meta（备用：已上线档案未就绪）',
      agentId: m.parentAgent?.id || '',
      agentName: m.parentAgent?.name || m.parentAgent?.id || '',
      description: String(m.skill?.description || '')
    }
  }
  return null
})
const notFound = ref(false)
const loading = ref(false)

const heroSub = computed(() => {
  const v = view.value
  if (!v) return ''
  const who = v.agentName || v.agentId || '—'
  // 类别走人话（Skills.vue 同字段判例）：裸枚举 teaching → 「教学」
  // 中文名是**别名**（标题已是英文 canonical id），故排在副行首位、不再进标题与面包屑
  // 别名与 id 相同时（目录未登记中文名）不重复占位（2026-10-25 英文为主）
  const alias = v.name && v.name !== v.id ? v.name : ''
  return [alias, who, categoryText(v.category)].filter(Boolean).join(' · ')
})
/** 功能简介（2026-10-25 用户「这个功能简介，可以做到详情页里面」）：列表副行只留身份，
    这句「这个 Skill 做什么」搬进详情 hero。空则不渲染（不占一行空白）。 */
const heroDesc = computed(() => String(view.value?.description || '').trim())

/* ===== hero pills ===== */
const stat = computed(() =>
  skillId.value ? skillStatOf(skillId.value) : { calls: 0, errors: 0, avgMs: 0, lastAt: '从未' }
)
/** 统计窗口词（liveSkillStatsRange 与 Skill 列表「统计窗口」同源）：「N 次失败」不带窗口会被读成全量 */
const statsRangeLabel = computed(() => SKILL_STATS_RANGE_LABELS[liveSkillStatsRange.value] || '近 7 天')
/** 被成功率口径剔除的条数（与 calls 同源同窗；后端 UnifiedSkillStats 原样透传） */
const statsExcludedCallerAbort = computed(() => stat.value.excludedCallerAbort || 0)
const statsExcludedUpstream = computed(() => stat.value.excludedUpstream || 0)
/** KPI 对账行（2026-12-21 用户「caller_abort 口径分裂：7/2 失败 vs 5/0 失败」）：
    不改成功率语义（A 方案继续剔除 caller_abort），只把被剔除的条数写出来——
    原始 7 = 有效 5 + 调用方中止 2，与下方「最近调用」原始记录逐条对得上。 */
const excludedReconcileNote = computed(() => {
  const ca = statsExcludedCallerAbort.value
  const up = statsExcludedUpstream.value
  if (!ca && !up) return ''
  const parts = [`原始 ${stat.value.calls + ca + up} 条 = 有效 ${stat.value.calls} 条`]
  if (ca) parts.push(`调用方中止 ${ca} 条`)
  if (up) parts.push(`上游/基础设施失败 ${up} 条`)
  const excludedLabel = [ca ? '调用方中止' : '', up ? '上游/基础设施失败' : ''].filter(Boolean).join('、')
  const cancelHint = ca ? '（下方「最近调用」原始记录里标为「已取消 · 调用方中止」）' : ''
  return `${parts.join(' + ')}；${excludedLabel}不计入失败与成功率${cancelHint}`
})
/** 头部健康徽章三分态（2026-11-11 困惑测试 #68）：改用 rate-utils 共享阈值
 *  （<90% 异常 / <97% 有失败 / 其余健康），与 Skills 列表、运行时成功率 KPI 同一判据。
 *  此前 `errors>0` 即红，出现「成功率 96.1% 却挂红色异常」的同屏矛盾
 *  （2026-10-16 用户已拍板「不要非零就红」）。次数与窗口放 title；徽标可点 → 运行时页签。 */
const healthBadge = computed<{ cls: string; text: string; title: string }>(() => {
  if (stat.value.calls === 0) {
    return { cls: 'mk-badge--muted', text: '空闲', title: `${statsRangeLabel.value}窗口内无调用（从未调用不等于健康）` }
  }
  const rate = successRateText(stat.value.calls, stat.value.errors) ?? '—'
  const tone = successRateTone(stat.value.calls, stat.value.errors)
const detail = `${statsRangeLabel.value}窗口 ${stat.value.calls} 次调用 · ${stat.value.errors} 次失败 · 成功率 ${rate}。${RATE_BASIS_NOTE}。${RATE_THRESHOLD_NOTE}`
  if (tone === 'bad') return { cls: 'mk-badge--bad', text: '异常', title: detail }
  if (tone === 'warn') return { cls: 'mk-badge--warn', text: '有失败', title: detail }
  return { cls: 'mk-badge--ok', text: '健康', title: detail }
})

/* ===== 生效 Prompt（协议页签 System Prompt 卡 + hero 版本 pill + 弹层预填） ===== */
interface EffectivePrompt {
  /** db-active = 线上生效的 DB 版本；code-fallback / generated-default = 无 DB 版本 */
  source?: string
  prompt?: { version?: number | string; name?: string; systemPrompt?: string }
}
const prompt = ref<EffectivePrompt | null>(null)
const promptFailed = ref(false)
/** 生效 Prompt 失败原因（P0 错误态：失败不能落成「暂无生效 Prompt」的空态） */
const promptError = ref('')
/** 请求是否已返回（区分「加载中」与「成功但无生效版本」——此前空数据永久停留「加载中…」） */
const promptLoaded = ref(false)
/**
 * hero 的版本读数（2026-10-24 用户「什么是版本，单一源头」）：
 * 「版本」= 线上生效的 Prompt 版本号，与 Skill 列表「Prompt 版本」列同一条规则
 * （ACTIVE 基线最高版本）。Prompt 名字（v4-default-skill.x）不再拼进徽标——
 * 名字里本来就带着版本号，两句并排会把「v4 · v4-…」读成两个版本。
 */
const promptVersionText = computed(() => {
  const p = prompt.value?.prompt
  if (!p || p.version == null) return ''
  return `v${String(p.version)}`
})
const promptVersionTitle = computed(() => {
  const name = prompt.value?.prompt?.name
  return name
    ? `线上生效 Prompt：${name} · 可在「版本」页签回滚`
    : '线上生效 Prompt 版本 · 可在「版本」页签回滚'
})
const promptStateText = computed(() => {
  if (promptFailed.value) return '加载失败'
  if (!promptLoaded.value) return '生效版本加载中…'
  if (promptVersionText.value) return `生效版本 ${promptVersionText.value}`
  /* 无 DB 版本不是「坏」：代码内置兜底与按定义生成都是合法状态，分开说清 */
  if (prompt.value?.source === 'code-fallback') return '代码内置 Prompt（无 DB 版本）'
  if (prompt.value?.source === 'generated-default') return '按定义生成（无 DB 版本）'
  return '暂无生效版本'
})
const systemPromptText = computed(() => String(prompt.value?.prompt?.systemPrompt || ''))
/* 截断与来源文案随只读卡下沉进协议页签的查看态（2026-11-06），宿主只传全文。 */

/* ===== 生效模型（运行时「生效值」单点展示；hero 不再重复徽标） ===== */

/* ===== 统计口径（运行时页签说明行）：指标数值来自 liveSkillStatsMap（随 Skill 列表「统计窗口」切换），
   此前照抄 meta.stats.range 造成「口径写全量、数字是 7 天窗口」的失真 → 说明对齐真实窗口 ===== */
/* ===== 指标（运行时页签 KPI 卡；0 与未知分开；阈值/精度走 rate-utils 单点） ===== */
/** 成功率 tone → MkKpi 的 tone prop（'muted' 无数据档已由 MkKpi 支持 → 直通） */
const rateTone = computed<'ok' | 'warn' | 'bad' | 'muted' | ''>(() => successRateTone(stat.value.calls, stat.value.errors))
const successRate = computed(() => successRateText(stat.value.calls, stat.value.errors) ?? '—')

const fmtMs = (ms: number | null | undefined) => (ms == null || ms === undefined ? '—' : ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`)

/* ===== 字段路由（协议页签输入/输出契约 + 字段路由页签表格） ===== */
interface FieldRow { fieldId: string; promptRole?: string; valueType?: string; description?: string; masked?: boolean; persistKey?: string }
interface RoutingRow { agentId: string; fieldId: string; render: string; handoff: string[]; internal: boolean; accumulate: boolean; notes?: string }
interface RoleMeta { id: string; label: string; hint?: string }
interface RoutingsData {
  stage?: string
  agentId?: string; notApplicable?: boolean // LLM-TRIAL-02：无阶段归属 → 200 下发「不适用」
  routings: RoutingRow[]
  fields: FieldRow[]
  promptRoleMeta?: RoleMeta[]
}
const routings = ref<RoutingsData | null>(null)
const routingsLoading = ref(false)
const routingsFailed = ref(false)
/** EG15：kind=aux 辅助类技能后端返回 422「无编排阶段归属」——这是「不适用」而非「加载失败」，
    分开标记以免把不适用呈现成坏了+重试。 */
const routingsNotApplicable = ref(false)

/** promptRole 人话：后端 yaml-vocabulary 单源下发（promptRoleMeta），前端不再各写一份 */
const roleLabel = (roleId?: string) => {
  if (!roleId) return '—'
  const m = (routings.value?.promptRoleMeta || []).find((x) => x.id === roleId)
  return m?.label || roleId
}
const roleCls = (roleId?: string) => (roleId ? `mk-badge--role-${roleId}` : 'mk-badge--muted')

/** 字段路由表格行（routings 产出行 ∪ fields 段详情） */
const routingRows = computed(() => {
    const fieldMap = new Map((routings.value?.fields || []).map((f) => [f.fieldId, f]))
    /* 2026-12-01 用户走查：goal 阶段 46 行的「流向」全是 goal-agent（产出 Skill 的本阶段
       聚合 agent），整列复读同一个名字，读不出这个字段到底去了哪。
       本列只回答「消费者 / 落点」：
        - 真正的跨阶段 / 跨 Skill 消费者 → 列出去向；
        - 否则给字段自己的存储目标（persistKey 与字段名不同时）；
        - 再否则按可见性收成「直接交付 / 仅内部」。
       本阶段聚合 agent 不单列（它就是本 Skill 的宿主，不构成额外信息）。 */
    const stageAgent = routings.value?.stage ? `${routings.value.stage}-agent` : ''
    const handoffLabel = (target: string) => {
      if (target.startsWith('skill:')) return `Skill ${target.slice(6)}`
      if (target.endsWith('-agent')) return `${target.slice(0, -6)} 阶段`
      return target
    }
    return (routings.value?.routings || []).map((r) => {
      const f = fieldMap.get(r.fieldId)
      const targets = [...new Set((r.handoff || []).map(String).filter(Boolean))]
        .filter((t) => t !== r.agentId && t !== stageAgent)
      const persistKey = String(f?.persistKey || '')
      let handoffText: string
      if (targets.length) handoffText = targets.map(handoffLabel).join(' → ')
      else if (persistKey && persistKey !== r.fieldId) handoffText = `存储 → ${persistKey}`
      else if (r.internal) handoffText = '仅内部'
      else if (r.render === 'hidden') handoffText = '仅内部'
      else handoffText = '直接交付'
    return {
      agentId: r.agentId,
      fieldId: r.fieldId,
      /** 角色 id（筛选用；label 只用于显示） */
      roleId: String(f?.promptRole || ''),
      roleLabel: roleLabel(f?.promptRole),
      roleCls: roleCls(f?.promptRole),
      desc: r.notes || f?.description || '',
      handoffText,
      render: r.render === 'hidden' ? 'hidden' : 'visible',
      internal: !!r.internal,
      accumulate: !!r.accumulate,
      // 原型「脱敏」列语义（index.html 2374-2377）：后端 field-routings 无 masked 布尔 → 列不渲染
      masked: typeof f?.masked === 'boolean' ? f.masked : undefined
    }
  })
})
/** 角色筛选项（2026-11-08）：按后端下发的 promptRoleMeta 顺序给出「角色 → 命中数」，
    只列真的出现在本表里的角色；表头「全部 N」始终第一枚。 */
const routingRoleChips = computed(() => {
  const rows = routingRows.value
  if (!rows.length) return [] as Array<{ id: string; label: string; count: number }>
  const order = (routings.value?.promptRoleMeta || []).map((m) => m.id)
  const seen = new Map<string, { id: string; label: string; count: number }>()
  for (const r of rows) {
    const id = r.roleId || ''
    if (!id) continue
    const hit = seen.get(id)
    if (hit) hit.count += 1
    else seen.set(id, { id, label: r.roleLabel, count: 1 })
  }
  return [...seen.values()].sort((a, b) => {
    const ai = order.indexOf(a.id)
    const bi = order.indexOf(b.id)
    return (ai < 0 ? 999 : ai) - (bi < 0 ? 999 : bi)
  })
})
/** 应用角色筛选后的行 */
const routingRowsFiltered = computed(() =>
  routingRoleFilter.value ? routingRows.value.filter((r) => r.roleId === routingRoleFilter.value) : routingRows.value
)
/** 默认只铺 8 行（goal-conversation 46 行一屏放不下，把后面内容顶出视野）：
    展开或跳「字段流转」专页看全量。切换角色筛选时回到收拢态——
    筛选后的行数通常已少于 8，留着「展开其余 N 行」会指向不存在的行。 */
const ROUTING_PREVIEW_N = 8
const routingExpanded = ref(false)
function selectRoutingRole(roleId: string) {
  routingRoleFilter.value = roleId
  routingExpanded.value = false
}
const routingRowsVisible = computed(() =>
  routingExpanded.value ? routingRowsFiltered.value : routingRowsFiltered.value.slice(0, ROUTING_PREVIEW_N)
)
/** 原型字段路由 5 列（字段/来源/目标/转换规则/脱敏）vs 本表 6 列（来源+目标并在「流向」、脱敏变属性 badges）：
   仅当后端真的下发了 masked 布尔才补出「脱敏」列，否则保持现状并省略（无数据不硬造）。 */
const hasMaskedCol = computed(() => routingRows.value.some((r) => typeof r.masked === 'boolean'))
/* 2026-11-11（去噪，2026-11-11 走查 profile-lesson-enrich 实测）：
   该 Skill 的 6 个产出字段「流向」全是 —、「渲染」全是隐藏、「内部/累积」全空——
   三列各重复 6 遍同一个空值/同一个状态，读者要在噪声里找「说明」。
   与 hasMaskedCol 同一判例：整列没有信息量就省略，而不是逐行画徽章。
   - 流向：只要有一行真的写了去向才出列；
   - 渲染：全为 hidden 时不出列，卡头用一句「渲染全部隐藏」说一次；
   - 内部/累积：没有一行带属性时不出列。 */
/* 列结构按整表判定（不随角色筛选变化），避免切换筛选时列忽隐忽现、表头跳动。 */
const hasHandoffCol = computed(() => routingRows.value.some((r) => r.handoffText && r.handoffText !== '—'))
const renderAllHidden = computed(() => routingRows.value.length > 0 && routingRows.value.every((r) => r.render === 'hidden'))
const hasAttrCol = computed(() => routingRows.value.some((r) => r.internal || r.accumulate))
/** 兼容旧后端 422「无编排阶段归属」= 不适用（EG15）；新后端 200+notApplicable 走正常分支。 */
function isRoutingsNotApplicable(e: unknown): boolean {
  const err = e as { response?: { status?: number; data?: { error?: { message?: string } | string } } } | undefined
  if (err?.response?.status !== 422) return false
  const body = err.response.data?.error
  const message = typeof body === 'string' ? body : String(body?.message || '')
  return message.includes('无编排阶段归属')
}
const routingRowsStateText = computed(() => {
  if (routingsLoading.value) return '加载中…'
  if (routingsNotApplicable.value) return '不适用'
  if (routingsFailed.value) return '加载失败'
  return `${routingRows.value.length} 行`
})
/** 0 行不是加载失败：该 Skill 已归属阶段、但编排文件没有为它声明产出行时，
    多半是服务层直接调用（如 profile-learning-predict 由 TeachingContextBuilder 调用），
    不再用「暂无产出行」让读者怀疑数据没加载出来。 */
const routingEmptyText = computed(() => {
  const stage = routings.value?.stage
  if (stage) {
    return `该 Skill 登记在 ${stage} 阶段，但编排文件没有为它声明产出行——通常表示它由服务层直接调用，不在主干协调步骤里。`
  }
  return '该 Skill 未登记编排产出行：可能由服务层直接调用，或尚未接入编排。'
})
/** 0 行时整张「字段流向」卡不出（2026-12-05 用户「留一张空卡片解释它不在主干流转，占一整块版面」）：
    这句归因收进契约卡角落，读一次就够。 */
const routingHasRows = computed(() => routingRows.value.length > 0)
const routingZeroNote = computed(() => (routingsLoading.value || routingsFailed.value || routingHasRows.value) ? ''
  : routingsNotApplicable.value ? '该 Skill 无编排阶段归属（handler-only / 外挂辅助类），字段路由不适用。' : routingEmptyText.value
)
/** 跳「字段流转」页并自动按本 Skill 过滤（2026-12-05 用户「右上角放查看全部 N 项 → 跳去专页」）。
    带 stage 落该阶段、tab=routing 落到字段路由视图、routingSkill 让专页搜框预填本 Skill id。

    只 push，不自己关二级页（2026-12-05 实测）：
    - closeSubPage() 会触发宿主 subPage→URL 回写，用 replace({query}) 落在**当时**的
      /admin/skills 上，把这次 push 盖掉 —— 结果是停在 Skill 目录；
    - 本文件的 subPage 守卫（flush:'sync'）也会在关闭瞬间把 subPage 复原成 prev 来阻止卸载。
    路由真正换页后，AdminConsole 侧「route 驱动」的分支会自行清掉 subPage，
    详情随卸载一起消失——这条通道本来就存在（侧栏切场景走的就是它）。 */
function openFieldFlowForSkill() {
  const stage = String(routings.value?.stage || '')
  const query: Record<string, string> = {}
  if (stage) {
    query.stage = stage
    query.tab = 'routing'
  }
  /* 取值带 skill: 前缀：字段路由行按 agentId 分组，编排里写作 `skill:<id>`——
     只传裸 id 会命中 0 行（2026-12-05 实测「命中 0 / 75 行」）。
     参数名避开 ?skill=：那是仓里既有的「旧 Skill 深链」参数，AdminConsole 会把它翻译成
     ?view=skill&id= 二级页，复用会让跳转绕回详情页。 */
  query.routingSkill = `skill:${skillId.value}`
  allowLeave = true
  void router.push({ path: '/admin/orchestrator', query })
}

/* ===== 工程 overview 条目（版本与信息页签的 EngineeringTab 需要 file/db/drift/runtimeContract） ===== */

/* ===== 总加载（各域独立容错：单域失败不拖垮整页，页签内给出局部错误态） ===== */
let loadSeq = 0
async function load(force = false) {
  const id = skillId.value
  if (!id) return
  if (loading.value && !force) return
  const seq = ++loadSeq
  loading.value = true
  notFound.value = false

  const guard = (ok: boolean) => seq === loadSeq && skillId.value === id && ok

  const jobs = [
    // workbench meta：归属 / 类别 / 生效模型 / 统计口径
    (async () => {
      try {
        const res = await adminSkillWorkbenchApi.getMeta(id)
        if (!guard(true)) return
        meta.value = (res.data?.data ?? res.data ?? null) as WorkbenchMeta | null
      } catch {
        if (guard(true)) meta.value = null
      }
    })(),
    // 生效 Prompt（协议页签 + hero 版本 pill）
    (async () => {
      promptFailed.value = false
      promptError.value = ''
      promptLoaded.value = false
      try {
        const res = await adminSkillsApi.getEffectiveSkillPrompt(id)
        if (!guard(true)) return
        prompt.value = (res.data?.data ?? res.data ?? null) as EffectivePrompt | null
        promptLoaded.value = true
      } catch (e) {
        if (guard(true)) {
          prompt.value = null
          promptFailed.value = true
          promptError.value = errMsg(e)
          promptLoaded.value = true
        }
      }
    })(),
    // 字段路由（协议契约 + 字段路由页签）
    (async () => {
      routingsLoading.value = true
      routingsFailed.value = false
      routingsNotApplicable.value = false
      try {
        const res = await adminFieldRoutingsApi.getSkillRoutings(id)
        if (!guard(true)) return
        routings.value = (res.data?.data ?? res.data ?? null) as RoutingsData | null
        routingsNotApplicable.value = !!routings.value?.notApplicable // LLM-TRIAL-02：200 notApplicable 是正常态
      } catch (e) {
        if (!guard(true)) return
        routings.value = null
        routingsNotApplicable.value = isRoutingsNotApplicable(e)
        routingsFailed.value = !routingsNotApplicable.value
      } finally {
        if (guard(true)) routingsLoading.value = false
      }
    })(),
    // core 文件路径（工程页签）+ 完整 overview 条目（工程页签子组件 EngineeringTab 需要 file/db/drift/runtimeContract）
    (async () => {
      overviewItem.value = null
      try {
        const res = await adminPromptOpsApi.getAgentOverview()
        if (!guard(true)) return
        const items = (res.data?.data?.items || []) as OverviewItem[]
        const found = items.find((x) => x.agentId === `skill:${id}` || x.agentId === id) || null
        overviewItem.value = found
      } catch {
        if (guard(true)) { overviewItem.value = null }
      }
    })(),
  ]
  await Promise.all(jobs)
  if (seq !== loadSeq || skillId.value !== id) return
  loading.value = false
  // 身份双源（live 档案 / meta）都拿不到才算未找到：live boot 未完成时 meta 兜底
  if (!view.value) {
    notFound.value = true
    /* 面包屑用的是 subPage.label，未找到时没人写它 → 原样露出调用方传的机器 id
       （2026-11-02 评审：面包屑里出现 _no_such_skill_ 这种原始 ID）。这里补一句人话，
       id 本身仍留在空态正文里，排障不受影响。 */
    setSubPageLabel('未找到的 Skill')
  }
  // 面包屑与标题同源（英文 canonical id）：中文别名只在 hero 副行出现一次，
  // 否则「面包屑中文 / 标题英文」又成一件事两种说法
  else setSubPageLabel(view.value.id)
}

/* ===== 换技能（含深链 / 关闭）的复位 watch 统一放在文件尾：
   immediate 回调在 setup 期同步执行，必须排在全部状态声明之后（const 无提升）。 ===== */

/* ===== 最近调用 → 执行日志 */
/** 最近调用卡头 → 执行日志（按该 Skill 过滤的全部调用）。
 *  复用 investigateAgent 的 intent 落位（AdminConsole 转成 /admin/execution-logs?agent=&range=week），
 *  只清掉它默认带的 status=err——这个入口看「全部调用」；失败筛选入口仍是 hero 健康徽标。
 *  注：ExecLogs 的筛选键是 ?agent=，不是 ?skill=（后者已被 AdminConsole 占用为 Skill 详情深链）。 */
function openSkillLogs() {
  if (!skillId.value) return
  investigateAgent(skillId.value)
  intent.statusFilter = ''
}

/* ===== 最近调用（运行时页签；SkillDrawer 概览迁入） ===== */
/* 服务端自拉（2026-10-31 三轮评审 O04）：recentSpansOf 只读全局采样（执行日志页拉过的
   近 7 天 200 条），从健康中心/深链直进详情时采样里可能没有该 Skill——KPI 显示 11 次
   调用、列表却空，排障链路断在第一跳。现按 skillId 直查日志服务端（近 7 天 5 条），
   与 KPI 同窗口；查询失败或为空再回落采样。agentId 兼容带/不带 skill: 前缀两种落库形态。 */
const recentServer = ref<TraceSpan[] | null>(null)
/** 查询失败标记（外部评审 P2.2）：失败不再与「暂无记录」同文案（报错归空） */
const recentServerError = ref(false)
async function loadRecentServer() {
  const id = skillId.value
  if (!id) { recentServer.value = null; recentServerError.value = false; return }
  recentServer.value = null
  recentServerError.value = false
  const itemsOf = (res: { data?: unknown }) => {
    const body = (res as { data?: { data?: unknown } })?.data?.data ?? (res as { data?: unknown })?.data ?? {}
    const b = body as { items?: RawLog[]; logs?: RawLog[] }
    return Array.isArray(b) ? b : b.items || b.logs || []
  }
  try {
    let res = await adminAgentsApi.getLogs({ agentId: id, timeRange: 'week', limit: 5, page: 1 })
    let items: RawLog[] = itemsOf(res)
    if (!items.length) {
      res = await adminAgentsApi.getLogs({ agentId: `skill:${id}`, timeRange: 'week', limit: 5, page: 1 })
      items = itemsOf(res)
    }
    /* 网关行补齐（2026-12-05 走查「会话 / 模型 / Token 三列整排是 —」）：
       模型名与 prompt/completion tokens 只落在网关行，而网关行的 agentId 恒为
       'api-gateway'——按 Skill 查日志时它们根本不在返回集里，前端无从配对，
       于是一行有模型配置、表里却全是「—」。这里按 providerId（=skill:<id>）把同一窗口的
       网关行一并取回，交给 mapLogsToSpans 按 traceId + 时间窗配对；配不上也不影响主列表
       （网关行作为独立行照常展示）。 */
    const gwItems = await adminAgentsApi
      .getLogs({ providerId: `skill:${id}`, executionLayer: 'api-gateway', timeRange: 'week', limit: 10, page: 1 })
      .then(itemsOf)
      .catch(() => [] as RawLog[])
    if (id !== skillId.value) return
    // 按 id 去重：同一行可能同时出现在两次查询里（agentId 查询若已带出网关行）
    const seen = new Set(items.map((x) => String(x.id)))
    recentServer.value = mapLogsToSpans([...items, ...gwItems.filter((g) => !seen.has(String(g.id)))])
  } catch {
    if (id === skillId.value) {
      recentServer.value = null
      recentServerError.value = true
    }
  }
}
watch(skillId, loadRecentServer, { immediate: true })
const recent = computed(() => {
  const local = skillId.value ? recentSpansOf(skillId.value) : []
  const server = recentServer.value ?? []
  return server.length ? server : local
})
/** 会话列是否有值（2026-12-05 走查）：整列全空就隐藏这一列，别空占版面。
    实测同一 Skill 会混着两类行：经 skill executor 进来的带会话，平台/仿真直连网关的
    （context.sessionId 为空）没有——所以按「本批里有没有任何一条带会话」决定显示，
    而不是按 Skill 一刀切。 */
/** 「失败」KPI 的 title 里那条条数口径（2026-12-09）：必须和卡头读同一个数——
    此前这里硬编码「最新 5 条」，而列表因合并网关行可达 15 条，同屏卡头写 10、悬停写 5。 */
const recentCountHint = computed(() =>
  recent.value.length ? `下方列表只列最近 ${recent.value.length} 条，不是窗口内全量` : '下方列表暂无记录'
)
const recentHasSession = computed(() => recent.value.some((s) => !!s.sessionId))
const statusDotLabel = (s: string) => (s === 'ok' ? '成功' : s === 'err' ? '失败' : '超时')
/** 调用方中止（caller_abort）不是 Skill 失败：最近调用里按「已取消」显示、不标红点，
    与上方 KPI 的成功率剔除口径（A 方案）一致，避免「列表 2 条红行 vs KPI 0 失败」的错觉。 */
function isCallerAbortSpan(s: TraceSpan): boolean {
  return s.errorCategory === 'caller_abort' || String(s.errorCode || '').includes('CALLER_ABORTED')
}
const recentCallerAbortCount = computed(() => recent.value.filter(isCallerAbortSpan).length)
function recentDotLabel(s: TraceSpan): string {
  if (isCallerAbortSpan(s) && s.status !== 'ok') return '已取消'
  return statusDotLabel(s.status)
}
/** 「失败」KPI 悬停：把剔除的 caller_abort / 上游失败条数写清（可见对账行在 KPI 下方） */
const failKpiHint = computed(() => {
  const ca = statsExcludedCallerAbort.value
  const up = statsExcludedUpstream.value
  const excluded = ca || up
    ? `（已剔除 ${[ca ? `${ca} 次调用方中止` : '', up ? `${up} 次上游/基础设施失败` : ''].filter(Boolean).join('、')}，不计入失败）`
    : ''
  return `${statsRangeLabel.value}窗口内失败 ${stat.value.errors} 次${excluded}。${recentCountHint.value}；下方最近几次成功不代表窗口内没有失败`
})
/** 来源入口人话（platform / system-canary / simulation / admin / user） */
function sourceEntryLabel(source?: string): string {
  if (source === 'user') return '用户端'
  if (source === 'admin') return '管理端'
  if (source === 'platform') return '平台调度'
  if (source === 'simulation') return '虚拟学习者'
  if (source === 'system-canary') return '连通性测试'
  return ''
}
function shortId(id?: string): string {
  const v = String(id || '')
  if (!v) return ''
  return v.length <= 16 ? v : `${v.slice(0, 8)}…${v.slice(-5)}`
}
/** 最近调用 token 列：两端都缺时给「—」，不把未知写成 0。
    千分位（2026-12-05 走查）：`↑16773 ↓1630` 四位数连读要数位，改 `↑16,773`。 */
function tokenText(s: TraceSpan): string {
  if (s.promptTokens == null && s.completionTokens == null) return '—'
  const fmt = (n: number) => n.toLocaleString('en-US')
  return `↑${fmt(s.promptTokens ?? 0)} ↓${fmt(s.completionTokens ?? 0)}`
}

/* ===== 最近调用执行详情抽屉（行点击留在本页看内容；完整 Trace 仍可跳执行日志） ===== */
const recentDrawer = ref<TraceSpan | null>(null)
const recentDetail = ref<Record<string, LogDetail>>({})
const recentDetailLoading = ref('')
const recentDetailFailed = ref<Record<string, boolean>>({})
const RECENT_DETAIL_CACHE_MAX = 30

function setRecentDetail(id: string, d: LogDetail) {
  const next = { ...recentDetail.value, [id]: d }
  const keys = Object.keys(next)
  if (keys.length > RECENT_DETAIL_CACHE_MAX) {
    for (const k of keys.slice(0, keys.length - RECENT_DETAIL_CACHE_MAX)) delete next[k]
  }
  recentDetail.value = next
}
async function loadRecentDetail(span: TraceSpan) {
  if (!span || recentDetail.value[span.id]) return
  recentDetailLoading.value = span.id
  try {
    const d = await fetchLogDetail(span.id)
    setRecentDetail(span.id, d)
    const f = { ...recentDetailFailed.value }
    delete f[span.id]
    recentDetailFailed.value = f
  } catch {
    recentDetailFailed.value = { ...recentDetailFailed.value, [span.id]: true }
  } finally {
    if (recentDetailLoading.value === span.id) recentDetailLoading.value = ''
  }
}
/** 「载入试跑」：取该调用的完整入参，切到试跑页并预填（2026-12-03 调参闭环） */
const trialSeed = ref<{ input: string; token: number } | null>(null)
async function trialFromRecent(span: TraceSpan) {
  try {
    const detail = recentDetail.value[span.id] || (await fetchLogDetail(span.id))
    if (!recentDetail.value[span.id]) setRecentDetail(span.id, detail)
    const raw = detail?.input
    if (!raw) {
      toast.info('这次调用没有记录入参，无法载入试跑')
      return
    }
    let text = raw
    try {
      text = JSON.stringify(JSON.parse(raw), null, 2)
    } catch {
      /* 落库日志会按深度裁剪（'[max-depth]'）或按 4KB 截断，这类入参不是完整 JSON。
         此前原样带入试跑，点「开始试跑」只会报 "Unterminated string in JSON"。
         现在不写入 seed，保留试跑页的输入骨架并明确告知不可还原。 */
      toast.info('这次调用的入参已被日志裁剪，无法完整还原；已保留当前输入骨架，请补全后试跑')
      tab.value = 'trial'
      return
    }
    trialSeed.value = { input: text, token: Date.now() }
    tab.value = 'trial'
  } catch {
    toast.error('载入试跑失败：无法读取这次调用的入参')
  }
}
function openRecent(span: TraceSpan) {
  recentDrawer.value = span
  void loadRecentDetail(span)
}
function retryRecentDetail() {
  const span = recentDrawer.value
  if (!span) return
  recentDetailFailed.value = { ...recentDetailFailed.value, [span.id]: false }
  void loadRecentDetail(span)
}
useEscape(() => !!recentDrawer.value, () => { recentDrawer.value = null })
/** F7-4：失败行的行标题此前直出 span.title（live.ts:193 把引擎异常原文 slice(0,40) 塞进标题），
    列表里读到的是一串截断代码异常，既不可读也不指向动作。现失败行标题 = 人话文案
    （failureText 单源，category → 错误码字典 → 「执行失败」），
    原始异常原文与 traceId 一并进 title（详情/tooltip），点行仍跳执行日志 Trace。 */
function recentRowText(s: TraceSpan): string {
  if (s.status === 'ok') return s.title || '执行完成'
  if (s.status === 'warn') return '执行超时'
  /* caller_abort 是「调用方已取消」而非 Skill 失败：不能读成「执行失败 · 调用方中止」，
     否则与上方已剔除 caller_abort 的失败 KPI 同屏打架（7/2 vs 5/0）。 */
  if (isCallerAbortSpan(s)) return '已取消 · 调用方中止'
  return failureText(s.errorCategory, s.errorCode)
}
function recentRowTitle(s: TraceSpan): string {
  const parts = [`traceId：${s.traceId}`]
  if (s.status !== 'ok') {
    const raw = s.errorMessage || s.detail || ''
    if (raw) parts.push(raw)
    if (s.errorCode) parts.push(`错误码：${s.errorCode}`)
    if (isCallerAbortSpan(s)) parts.push('调用方中止（caller_abort）：调用方在结果返回前取消，不计入上方失败与成功率')
  }
  return parts.join('\n')
}
/** 最近调用的发生时间：可见文案沿用 callTimeLabel（同日 HH:mm / 跨日 MM-DD HH:mm），
    完整时刻在 title——统一 YYYY-MM-DD HH:mm（全站口径）。
    sdp-shared 的 callTimeFull 走 toLocaleString('zh-CN')，会渲染成 2026/11/11 18:32:59，
    与本轮统一口径不符；本页用自己的绝对时间格式化，不引那条共享实现。 */
function absDateTime(ts: number): string {
  if (!ts || Number.isNaN(ts)) return ''
  // 时间格式化单源 = cockpitFormat.formatTime（YYYY-MM-DD HH:mm，本地时区）
  return formatTime(new Date(ts).toISOString())
}

/* 模型配置 / 模型测试的状态与动作 2026-10-19 迁出本页：
   宿主原本自己维护一份 rtForm/probeForm 并渲染同名的两张卡，与设计区块 RuntimeTab 构成
   同一份 skill_model_configs 的两个独立编辑器（各存各的、互不可见）。现由 RuntimeTab 单点承载，
   本页只留只读读数（运行指标 / 最近调用）。 */
/* ===== 换技能（含深链 / 关闭）：全量复位 + 重拉（判例 PathDetail 的 pathId watch）。
   声明位置约束：immediate 回调在 setup 期同步执行，本 watch 必须排在全部状态声明之后
   （resetTrial 是函数声明可提升，trial 的 const 状态不行）。 */
watch(
  skillId,
  (id) => {
    loadSeq += 1
    meta.value = null
    prompt.value = null
    promptFailed.value = false
    promptLoaded.value = false
    routings.value = null
    routingsLoading.value = false
    routingsFailed.value = false
    routingsNotApplicable.value = false
    overviewItem.value = null
    notFound.value = false
    // 深链保持：URL 明确带合法 ?tab= 时尊重它，否则回落运行时（健康+证据先于配置）
    tab.value = readTabFromQuery()
    visited.add(tab.value)
    if (id) void load()
  },
  { immediate: true }
)

/* ===== Prompt 弹层（只读查看；外壳走共享 .mk-modal 原语，wide 档）。
   2026-12-01 去编辑化：不再提供草稿 / 保存 / 前往核心文件编辑，只保留全文与复制。 ===== */
const pmOpen = ref(false)
const pmText = ref('')
const pmMaskRef = ref<HTMLElement | null>(null)
const pmPanelRef = ref<HTMLElement | null>(null)
const pmTextRef = ref<HTMLTextAreaElement | null>(null)

async function openPromptModal() {
  pmText.value = systemPromptText.value
  pmOpen.value = true
  /* 文本框打开时停在正文中段（写入长文本后浏览器把插入点留在了末尾，
     顺带把滚动位带到后半截），读者看不到提示词开头。挂载后把插入点与滚动位复位到首行。 */
  await nextTick()
  const ta = pmTextRef.value
  if (ta) {
    ta.setSelectionRange(0, 0)
    ta.scrollTop = 0
  }
}
function closePromptModal() {
  pmOpen.value = false
}
async function copyPromptDraft() {
  if (!pmText.value) return
  try {
    await navigator.clipboard.writeText(pmText.value)
    toast.success('已复制 Prompt 内容')
  } catch {
    toast.error('复制失败：剪贴板不可用')
  }
}
/* 弹层开合行为四件套：Esc（栈顶优先）/ 遮罩 / 焦点陷阱 / 滚动锁（判例 PathDetail 任务弹层） */
useOverlay(computed(() => pmOpen.value), pmPanelRef)
useMaskClose(pmMaskRef, closePromptModal)
useEscape(() => pmOpen.value, closePromptModal)
/* 页面级 Esc：弹层未开时 Esc 关详情页（关闭 = 清 ?view=&id= 回列表，判例二级页范式）。
   #136：焦点在输入框/文本域/下拉等编辑态时不关页——此前在试跑输入里按 Esc 会直接关掉整个详情页、
   未保存输入静默丢失（表单未保存改动的同类风险同源：模型配置表单/试跑输入均无离开守卫）。 */
useEscape(
  () => !pmOpen.value && !recentDrawer.value,
  () => {
    const ae = document.activeElement as HTMLElement | null
    const tag = ae?.tagName
    if (ae && (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || ae.isContentEditable)) return
    if (subPage.value?.view === 'skill') closeSubPage()
  }
)
</script>

<style scoped>
.skd { gap: var(--wf-space-4); }
/* 骨架版式（形状）走 MkSkeleton；本类只管外层堆叠 */
.skd-skel { display: grid; gap: var(--wf-space-4); padding-top: 8px; }

/* ===== 页签栏与页签内容（2026-12-09 去嵌套） =====
   原先这一块整张 .mk-card 包住页签与所有段落，段内再各套一张卡。
   现在页签栏直接落页面底（MkSubTabs 自带底边线，与 LearnerDetail 同款），
   内容区去掉卡的内衬与上边线——页面 padding 已经在做同一件事，
   再给 16px 内衬就是同一段留白叠加两次。 */
.skd-pane { display: grid; gap: var(--wf-space-3); }
/* 2026-10-15 设计页平铺：每个页签一个 .skd-bloc（只读概览 + 设计页可编辑区块纵向堆叠）。
   块内用同款纵向 gap，块与块之间由 .skd-pane 的 gap 统一。 */
.skd-bloc { display: grid; gap: var(--wf-space-4); align-content: start; }
/* hero 健康徽标可点（button 复用 .mk-badge 皮）：只重置按钮默认 chrome，视觉与相邻 badge 同语言 */
.skd-badge-btn { border: 0; cursor: pointer; font: inherit; }
/* 运行指标读数带（2026-10-16）：窗口词挂带头部一次，与四张卡的间距收紧到 8px，
   读起来是「一张带子」而不是「孤立标题 + 一排卡」。 */
.skd-metric-band { display: grid; gap: var(--wf-space-2); }
/* R18：390 下右侧长口径 meta 会把「运行指标」挤成竖排；标题 nowrap 不收缩，meta 整体换行。 */
.skd-metric-band .mk-section__head { flex-wrap: wrap; align-items: baseline; row-gap: 2px; }
.skd-metric-band .mk-section__head > .mk-section__title { flex: 0 0 auto; white-space: nowrap; }
.skd-metric-band .mk-section__head > .mk-card__meta { flex: 1 1 auto; min-width: 0; }
/* 同一指标 label+value 各占一行、不折行不挤断：1440 四格 / 390 两列 / 4K 均适用（值本身已有 tabular-nums）。 */
.skd-metric-band .mk-kpi-grid :deep(.mk-kpi__label),
.skd-metric-band .mk-kpi-grid :deep(.mk-kpi__num) { white-space: nowrap; }
/* KPI 下方的可见对账行（原始 = 有效 + 剔除；2026-12-21 caller_abort 口径对账） */
.skd-reconcile-note { margin: 0; font-size: var(--mk-fs-micro); color: var(--mk-muted); line-height: 1.5; }
/* 运行指标降噪（2026-12-14 用户「看能不能降噪一下」）：四个读数原先是四张各自描边、
   各自圆角的白卡，暗色下同一行出现四条竖边 + 四个圆角，读数本身反被框线切碎。
   宽屏改成一条读数带：外框只画一圈，格与格之间一条发丝竖线；窄屏仍回落到
   共享的两列卡片（换行后竖线语义失效）。 */
@media (min-width: 900px) {
  .skd-metric-band .mk-kpi-grid {
    gap: 0;
    border: 1px solid var(--mk-line);
    border-radius: var(--wf-radius-xl);
    background: var(--mk-surface);
    overflow: hidden;
  }
  .skd-metric-band .mk-kpi-grid :deep(.mk-kpi) {
    border: 0;
    border-radius: 0;
    background: transparent;
  }
  .skd-metric-band .mk-kpi-grid :deep(.mk-kpi + .mk-kpi) {
    box-shadow: inset 1px 0 0 var(--mk-line);
  }
}
.skd-bloc > * { min-width: 0; }
/* #134：grid 子项默认 min-width:auto 会被内容撑开，窄屏（1366/1280）下字段路由表被容器裁掉、
   .skd-tablewrap 的 overflow-x:auto 拿不到滚动条（右侧「属性/脱敏」列不可达）。
   与 mk-primitives 的 `.mk-page > * { min-width: 0 }` 同款修法，让子项可收缩、横滚真正接管。 */
.skd-pane > * { min-width: 0; }
.skd-pad { padding: 12px 16px; display: grid; gap: var(--wf-space-2); align-content: start; }

/* ===== 工程：依赖 chips（原型 .chips，index.html 2368） ===== */

/* ===== 试跑 ===== */
.skd-ta { width: 100%; }

/* ===== 版本 / 字段路由表格（原型 .tbl 包壳） ===== */
.skd-tablewrap { overflow-x: auto; }
.skd-tablewrap .mk-table .skd-td-wrap { white-space: normal; min-width: 160px; color: var(--mk-muted); font-size: var(--mk-fs-micro); }
.skd-tablewrap .mk-table th.skd-th-wrap { white-space: normal; }

/* 字段路由页签内视图切换（2026-10-31 外部评审）：与协议页 sdp-pw__viewswitch 同语汇 */
/* 角色筛选条（2026-11-08；2026-11-12 改全站筛选胶囊）：贴在字段流向表上方，窄屏可换行。
   2026-12-09 修贴边（用户「字段角色那里，是不是排版有问题」）：这一行的横向内衬此前谁都没给——
   .skd-rolefilter 上的 `margin: 0 16px 12px` 被下面那条 `margin: 0` 清零，而 .skd-segrow
   自己是裸 flex，结果「字段角色」贴着卡片左边框（截图实测比卡头标题与表头各左移 16px），
   同时纵向只剩 6px 上衬 / 2px 下衬，像被挤在卡头与表头之间。现在内衬与呼吸都交给行本身：
   横向跟 .mk-table 同源（令牌 + 同档 1599 收窄），纵向对齐卡头 12px 与表头 10px。 */
.skd-rolefilter { max-width: 100%; }
/* 分段控件的可见对象名（2026-11-11 困惑测试 #79） */
.skd-segrow {
  display: flex;
  align-items: center;
  gap: var(--wf-space-2);
  flex-wrap: wrap;
  padding: 12px var(--mk-list-cell-x) 10px;
}
/* 与 .mk-table 的 ≤1599 档同步收内衬，否则窄屏下这一行又比表头多缩 4px */
@media (max-width: 1599px) {
  .skd-segrow { padding-inline: 12px; }
}
.skd-seglabel { font-size: var(--mk-fs-micro); font-weight: 600; color: var(--mk-muted); white-space: nowrap; }

/* ===== 运行时：指标卡（原型 metricCard 四张独立卡）走共享 MkKpi + .mk-kpi-grid（审核 #146），
   本文件的 .skd-metric* 私有实现已删（含值档与 4K 档覆写，原语自带全档位） ===== */

/* ===== 试跑表单字段（标签 + 控件） ===== */
.skd-field { display: grid; gap: var(--wf-space-1); min-width: 0; }
.skd-field > span { font-size: var(--mk-fs-micro); color: var(--mk-faint); font-weight: 600; }
.skd-field > span em { font-style: normal; font-weight: 400; color: var(--mk-faint); margin-left: 5px; }

/* ===== 运行时：最近调用行（2026-12-02 改成紧凑表格行：状态点 + 标题 + 来源 + 会话 + 模型 + token + 时间 + 耗时） ===== */
.skd-call {
  display: grid;
  /* 列宽（2026-12-05 + 2026-12-13 审计）：结果列不再吃 1.2fr 空带，余量按 0.5/0.5/0.6/0.8/0.6
     分给五条文本列，时间/耗时/操作固定宽；会话列整列无值（recentHasSession=false）时用
     --nosession 收回那一段。R18：结果列 nowrap 截成「已取消 · 调用方…」→ 改可换行完整显示。 */
  grid-template-columns:
    8px minmax(0, 0.5fr) minmax(64px, 0.5fr) minmax(96px, 0.6fr)
    minmax(104px, 0.8fr) minmax(112px, 0.6fr) 62px 56px 72px;
  gap: var(--wf-space-2) 14px;
  align-items: center;
  padding: 8px 4px;
  border: 0;
  border-bottom: 1px solid var(--mk-line);
  background: transparent;
  font: inherit;
  font-size: var(--mk-fs-micro);
  text-align: left;
  cursor: pointer;
  transition: background 0.12s ease;
}
/* 会话列隐藏档（整批都没有 sessionId 时）：少一列，把会话那段宽让给结果列 */
.skd-call--nosession {
  grid-template-columns:
    8px minmax(0, 0.5fr) minmax(64px, 0.5fr)
    minmax(104px, 0.8fr) minmax(112px, 0.6fr) 62px 56px 72px;
}
.skd-call:last-child { border-bottom: 0; }
.skd-call:hover { background: var(--mk-surface-2); }
/* 列头行：只做对齐说明，不可点、不参与 hover */
.skd-call--head {
  padding-top: 0; padding-bottom: 4px;
  border-bottom: 1px solid var(--mk-line);
  cursor: default;
  color: var(--mk-faint);
  font-size: var(--mk-fs-micro);
  font-weight: 600;
}
.skd-call--head:hover { background: transparent; }
.skd-call--head .skd-call__title { color: var(--mk-faint); font-weight: 600; }
.skd-dot { width: 7px; height: 7px; border-radius: 50%; }
.skd-dot.is-ok { background: var(--mk-green); }
.skd-dot.is-warn { background: var(--mk-amber); }
.skd-dot.is-err { background: var(--mk-red); }
/* 调用方中止 = 已取消（非 Skill 失败）：中性灰点，不标红 */
.skd-dot.is-cancelled { background: var(--mk-faint); }
.skd-call__title { font-weight: 600; color: var(--mk-ink); white-space: normal; overflow-wrap: anywhere; line-height: 1.35; min-width: 0; }
.skd-call__src { color: var(--mk-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.skd-call__session,
.skd-call__model,
.skd-call__tokens { color: var(--mk-faint); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.skd-call__time { color: var(--mk-faint); font-size: var(--mk-fs-micro); font-variant-numeric: tabular-nums; white-space: nowrap; }
.skd-call__ms { color: var(--mk-muted); font-size: var(--mk-fs-micro); font-variant-numeric: tabular-nums; text-align: right; }
.skd-call__act { text-align: right; white-space: nowrap; }
.skd-call__act .mk-link { font-size: var(--mk-fs-micro); }
/* 窄屏：≤768 改换行卡，结果标题完整显示（R18 截断）；列头只服务宽屏栅格。 */
@media (max-width: 1180px) {
  .skd-call__session, .skd-call__tokens { display: none; }
}
@media (max-width: 768px) {
  .skd-call { display: flex; flex-wrap: wrap; gap: 4px 10px; }
  .skd-call--head { display: none; }
  .skd-call__title { flex: 1 1 140px; }
  .skd-call__src, .skd-call__model, .skd-call__time, .skd-call__ms, .skd-call__act { flex: none; }
  .skd-call__time { margin-left: auto; }
}

/* ===== 说明行 / 卡内空态：复用共享原语（.mk-card__note / .mk-empty--line），
   不再私持 .skd-none / .skd-note（#147）===== */
/* P3-23（设计评审）：试跑页签未跑态收敛——「尚未试跑」只在样例输入卡脚注说一次，
   执行链路 / 样例输出两卡未跑时显统一占位灰块（不再各自成句复读）。
   注：本类是「96px 虚线占位块」复刻件（与 .mk-empty--line 的一行式空态不同事实），
   若产品确认保留，需在 ADMIN_VISUAL_LAYER_SPEC §6 词汇表登记。 */


/* ===== Prompt 弹层（宽版；面板宽走 .mk-modal__panel--wide 原语） ===== */
.skd-pm__body { display: grid; gap: var(--wf-space-4); }

/* ===== 大屏/4K 适配（全站 mk 体系档位） ===== */
@media (min-width: 2000px) {
  .skd-call { font-size: var(--mk-fs-body); }
}
@media (min-width: 2800px) {
  .skd-call { font-size: var(--mk-fs-body); }
}
@media (min-width: 3600px) {
  .skd-call { font-size: var(--mk-fs-emphasis); }
  .skd-call__ms { font-size: var(--mk-fs-body); }
}
</style>
