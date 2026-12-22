<template>
  <div v-if="data" class="mk-page ov-page">
    <!-- 页头（原型 pageTitle）：面包屑管「我在哪」，页头管「这页是什么 + 主操作」 -->
    <MkPageHead title="平台总览" :sub="headSub">
      <template #actions>
        <!-- 刷新状态独立于副文：副文只放事实段（运行全景/数据截至/最近活动），
             避免长句在页头副文盒内断词换行（视觉走查 2026-10-03）。
             本页 10s 轮询，手动「刷新」钮与之重复（对齐执行日志/健康中心先例：轮询页不放刷新钮）。
             正常态不显示任何刷新注记（2026-10-22 用户「这个提示不要」）；只有展示旧数据或
             熔断停止时才出现（后者本身变可点恢复钮，一键恢复不丢）。 -->
        <button
          v-if="autoRefreshStopped"
          type="button"
          class="ov-refresh-note ov-refresh-note--warn ov-refresh-note--action"
          :disabled="liveRefreshing"
          @click="refreshNow"
        >{{ liveRefreshing ? '恢复中…' : '自动刷新已停止 · 恢复刷新' }}</button>
        <span
          v-else-if="overviewStale"
          class="ov-refresh-note ov-refresh-note--warn"
          role="status"
        >展示上次成功数据</span>
      </template>
    </MkPageHead>

    <!-- 首次无 Key / 未选默认模型时的引导卡：仅在 apiConfig 已成功加载且主通道未就绪时出现，配好后自动退场。
         2026-12-09 文案降噪：卡标题原是一整句 E 型说明（「欢迎使用问流后台，完成模型接入后即可开启完整教学体验」），
         下面再压一段纯解释（「当前已允许无密钥浏览界面。按以下步骤接好对话模型，…」）。
         标题改为命令式短句、副句整段删除——三步列表本身就是操作路径，不需要先解说一遍。 -->
    <section v-if="showOnboarding" class="mk-card ov-onboard" aria-label="首次使用引导">
      <div class="mk-card__head">
        <div class="ov-onboard__head-id">
          <span class="mk-badge mk-badge--warn">首次初始化</span>
          <span class="mk-card__title">接入对话模型</span>
        </div>
        <button type="button" class="mk-link ov-onboard__dismiss" @click="dismissOnboarding">暂先收起</button>
      </div>
      <div class="ov-onboard__body">
        <div class="ov-onboard__steps">
          <div class="ov-onboard__step" :class="{ 'ov-onboard__step--done': onboardConnReady }">
            <div class="ov-onboard__step-top">
              <strong class="ov-onboard__step-title">1. 服务连接与密钥</strong>
              <span class="mk-badge" :class="onboardConnReady ? 'mk-badge--ok' : 'mk-badge--warn'">{{ onboardConnReady ? '已连接' : '待配置' }}</span>
            </div>
            <p class="ov-onboard__step-desc">填入兼容接口地址与 API 密钥，并测试连通性</p>
            <div class="ov-onboard__step-acts">
              <button
                type="button"
                class="mk-btn mk-btn--sm"
                :class="{ 'mk-btn--primary': !onboardConnReady }"
                @click="openModelSetup(true)"
              >{{ onboardConnReady ? '查看连接' : '去配置' }}</button>
            </div>
          </div>

          <div class="ov-onboard__step" :class="{ 'ov-onboard__step--done': onboardModelReady }">
            <div class="ov-onboard__step-top">
              <strong class="ov-onboard__step-title">2. 默认对话模型</strong>
              <span class="mk-badge" :class="onboardModelReady ? 'mk-badge--ok' : 'mk-badge--warn'">{{ onboardModelReady ? '已设定' : '待选择' }}</span>
            </div>
            <p class="ov-onboard__step-desc">{{ onboardModelReady ? `当前默认：${liveApiConfig?.defaultModel}` : '从上游模型列表引入模型，设为平台默认' }}</p>
            <div class="ov-onboard__step-acts">
              <button
                type="button"
                class="mk-btn mk-btn--sm"
                :class="{ 'mk-btn--primary': onboardConnReady && !onboardModelReady }"
                @click="openModelSetup(false)"
              >{{ onboardModelReady ? '管理模型' : '去选择' }}</button>
            </div>
          </div>

          <div class="ov-onboard__step">
            <div class="ov-onboard__step-top">
              <strong class="ov-onboard__step-title">3. 外部接入与检索</strong>
              <span class="mk-badge mk-badge--muted">按需启用</span>
            </div>
            <p class="ov-onboard__step-desc">向量、重排模型与联网搜索</p>
            <div class="ov-onboard__step-acts">
              <button type="button" class="mk-btn mk-btn--sm" @click="openSceneWith('system-settings', { tab: 'api' })">外部接入</button>
              <button type="button" class="mk-link" @click="openLearnerHome">打开学习端</button>
            </div>
          </div>
        </div>
      </div>
    </section>

    <!-- KPI：统一走共享 MkKpi（clickable 渲染真 <button>，Enter/Space/焦点环天然可用）+ .mk-kpi-grid。
         卡面副行 = 口径短语（live.ts kpis.hint：范围 / 分母 / 筛选），数值类（趋势、分解、对照、
         总用户数、活跃 Skill 数）一律随长释进 tooltip——2026-10-19 用户走查「hint 在报读数」，
         卡面不再同屏出现两个不同量纲的数（趋势口径 = 昨日同时刻窗口，后端 overview/stats 基线字段）。 -->
    <div class="mk-kpi-grid">
      <MkKpi
        v-for="k in kpiCards"
        :key="k.key || k.label"
        clickable
        :label="k.label"
        :value="k.value"
        :value-note="k.valueNote"
        :hint="kpiHint(k)"
        :title="kpiTitle(k)"
        :aria-label="kpiAria(k)"
        @click="jumpToKpi(k)"
      />
      <!-- 完课量（#105 读侧接入，2026-10-19；2026-11-04 口径对齐 #186）：收束事件统一观测的按轨拆分，
           点卡进教学会话页看逐条轨道/通道。主值走非虚拟口径（与上方四卡调用统计同源）；
           行内注「真实 / 未标记」之和即主值，虚拟学习者单列标注「不计入」。
           2026-10-21 用户「五个就一个有，也不要了，直接把这个做到上面」：五卡里只有本卡
           带副行，整排被抬高一档——分解移到数值行内（valueNote），副行只留给取数三态。
           失败态卡不可点（卡内放重试钮），读数失败不能靠点卡跳去别处兜底。 -->
      <!-- 灰色分解注记默认与数值同行（2026-12-03 用户「不要单独做一行」）；
           只有残桶 + 未标记等长分解才启用 note-wrap，避免窄卡溢出。 -->
      <MkKpi
        :note-wrap="closureKpi.note.length > 24"
        :clickable="closureState === 'ready'"
        :label="closureKpi.label"
        :value="closureKpi.value"
        :value-note="closureKpi.note"
        :hint="closureKpi.hint"
        :hint-tone="closureKpi.hintTone"
        :title="closureTitle"
        :aria-label="closureAria"
        @click="closureState === 'ready' ? jump('teaching-sessions') : undefined"
      >
        <button
          v-if="closureState === 'error'"
          type="button"
          class="mk-link ov-closure__retry"
          @click.stop="retryClosure"
        >重试</button>
      </MkKpi>
    </div>

    <!-- 2026-11-11 用户「功能重叠了，上方的就不要了，放到下面的待处理卡片里面吧」：
         原顶部系统状态条整块撤除——「N 项待处理」与待处理卡复读，近 7 天失败 / 仿真失败率
         又与卡片同属「要做的事」。这些事实改为待处理卡内的行（带动作），页面只保留一处告警面。 -->

    <!-- 教学闭环（原型 .loop 招牌块）：五环各一卡，读数全真实。
         口径：对话/路径/评估来自 overview/stats（随 10s 轮询）；
         教学回合=会话累计、记忆复习=到期待办（进页拉一次）。
         卡内不再画行尾箭头（2026-11-02 评审 R4）：卡间已有指向下一环的连线箭头，
         同一行同方向再挂一个蓝色「→」等于两套箭头说同一件事。可点线索保留在
         悬停边框与 cursor 上（同页 KPI 卡的可点语言）。 -->
    <div class="mk-card">
      <div class="mk-card__head">
        <span class="mk-card__title">教学闭环</span>
        <!-- 原型副文「目标对话 → … → 记忆复习」撤（2026-10-03 用户反馈文案重复）：
             五张阶段卡本身就是这条链，副文是逐字预告 -->
        <!-- 2026-11-11：曾按困惑测试 #4 补过一条常驻图例「五环各按自身统计计数，不是漏斗…」，
             用户当日裁决「这个解释型文案不要」——撤除，卡头只留标题。 -->
      </div>
      <div class="ov-card__body">
        <div class="loop">
          <template v-for="(s, i) in loopStages" :key="s.name">
            <span v-if="i" class="loop__arrow" aria-hidden="true"></span>
            <div
              class="loop__step"
              :class="`loop__step--${s.tone}`"
              role="button"
              tabindex="0"
              :title="s.title"
              @click="openStage(s)"
              @keydown.enter.self.prevent="openStage(s)"
              @keydown.space.self.prevent="openStage(s)"
            >
              <span class="loop__no">阶段 {{ i + 1 }}</span>
              <span class="loop__name">{{ s.name }}</span>
              <!-- 错误内联（2026-10-03 反馈「失败标记与责任阶段割裂」）：失败数贴在
                   责任阶段的指标行，amber 底色由此自证；点击即筛失败路径 -->
              <span class="loop__valrow">
                <span class="loop__val">{{ s.val }}</span>
                <button
                  v-if="s.ringFailed"
                  type="button"
                  class="mk-badge mk-badge--sm mk-badge--warn loop__fail"
                  @click.stop="retryLoopExtras"
                >重试</button>
                <button
                  v-if="s.failN"
                  type="button"
                  class="mk-badge mk-badge--sm mk-badge--bad loop__fail"
                  title="生成失败的路径数"
                  @click.stop="jumpToFailedPaths()"
                >失败 {{ s.failN }}</button>
              </span>
            </div>
          </template>
        </div>
      </div>
    </div>

    <!-- 动作队列带（原 Row B，2026-10-03 上移进首屏）：待处理事项是全页唯一
         要求操作的板块，不能落在折叠线下；Top 5 与虚拟学习者看板作参考位同行 -->
    <div class="row3">
      <div class="mk-card ov-card--rank">
        <div class="mk-card__head">
          <span class="mk-card__title">调用量 Top 5</span>
          <!-- 卡头 meta = 时间窗。R18 跨页口径统一：总览 Top5 / 表尾「Skill 目录全量」/
               Skill 目录 / Skill 详情 = 非虚拟账号（含测试/审计，不含虚拟学习者） × 本地 7 个
               自然日（今日 00:00 起往前 6 天） × 目录内 Skill；失败分类同走 classifyFailureKind。
               Top5 含 path-agent 等编排器（非 Skill 调用方），表尾只累加目录内 Skill。
               2026-11-11（困惑测试 #1）：过滤的是**发起账号**，不是 Skill 名——
               Skill 名里带 virtual-learner 的调用若由普通/演示账号发起，照常计入。 -->
          <span
            class="mk-card__meta"
            title="近 7 天 = 本地 7 个自然日（今日 00:00 起往前 6 天）；按发起账号统计：虚拟学习者账号与无归属账号发起的调用不计入。Skill 名里带 virtual-learner 的调用若由普通 / 演示账号发起，照常计入。Top 5 含 path-agent 等编排器；表尾「Skill 目录全量」只累加目录内 Skill，与 Skill 目录页同口径。"
          >{{ RECENT_WINDOW_LABEL }}</span>
        </div>
        <div class="ov-card__body">
          <div class="ranklist">
            <!-- 列头（评审 2026-10-10）：调用/失败/失败率拆成三个右对齐单行列，
                 用户不用再靠 meta 文案猜「4497 · 683」哪段是哪口径 -->
            <div v-if="data.topSkills.length" class="rankrow rankrow--head" aria-hidden="true">
              <span class="rankrow__idx"></span>
              <span class="rankrow__grow">调用方</span>
              <span class="rankrow__bar"></span>
              <span class="rankrow__val rankrow__calls rankrow__val--col">有效调用</span>
              <span class="rankrow__val rankrow__col-failed">失败</span>
              <span class="rankrow__val rankrow__col-rate">失败率</span>
            </div>
            <div
              v-for="(s, i) in data.topSkills"
              :key="s.agentId"
              class="rankrow"
              :class="{ 'rankrow--link': isSkillCaller(s.agentId) }"
              :role="isSkillCaller(s.agentId) ? 'button' : undefined"
              :tabindex="isSkillCaller(s.agentId) ? 0 : undefined"
              :title="isSkillCaller(s.agentId) ? undefined : '该调用方由编排流程记录，没有独立 Skill 详情'"
              @click="openCaller(s.agentId)"
              @keydown.enter.self.prevent="openCaller(s.agentId)"
              @keydown.space.self.prevent="openCaller(s.agentId)"
            >
              <span class="rankrow__idx">{{ i + 1 }}</span>
              <!-- 英文主行（2026-10-25 用户「以英文为主」）：与 Skills 列表 / 详情 hero 同口径，
                   canonical id 在前；中文 displayName 只在它确实是别名时括注（同 id 不重复） -->
              <!-- 2026-11-01 外部评审（五轮 P2）：1920 下长 id 带中文别名会被截成
                   「teaching-opening · 课…」，被吃掉的是 id 本身。id 是监控键，
                   优先保它完整：id 长到 22 字符以上就不再续别名（别名仍在悬停里）。 -->
              <span class="rankrow__grow" :title="skillNameTitle(s.agentId)">
                <span class="rankrow__name">{{ skillIdOf(s.agentId) }}<template v-if="skillAliasOf(s.agentId) && skillIdOf(s.agentId).length <= 22"> · {{ skillAliasOf(s.agentId) }}</template></span>
                <!-- R16 逐行对账：原始 = 有效 + 中止 + 上游（失败/失败率按有效调用） -->
                <span v-if="topSkillRecon(s)" class="rankrow__recon">{{ topSkillRecon(s) }}</span>
              </span>
              <!-- 占比条（mk-minibar 共享原语）：名次数字只给序，条给「梯队差距」一眼可读；
                   无金银铜——排序徽章是装饰不编码信息。
                   2026-12-03：失败率高的 Skill 仍是纯蓝条，会把「大部分调用失败」读成健康；
                   改为成功蓝 + 失败红堆叠，红段长度 = 该行失败次数占比。 -->
              <span class="mk-minibar rankrow__bar rankrow__bar--stack" aria-hidden="true">
                <i class="mk-minibar__fill" :style="{ width: topBarWidths(s).success }"></i>
                <i class="mk-minibar__fill rankrow__bar__fail" :style="{ width: topBarWidths(s).failed }"></i>
              </span>
              <!-- 调用/失败拆两列右对齐（评审 2026-10-10）：原先「4497 · 683」挤一格，
                   无列对齐也无表头，分不清哪段是失败数。零失败写 0（2026-11-11 困惑测试 #1）：
                   原先渲染「–」，与 Skill 详情同一事实的 0、全站「—=无数据」惯例都不一致，
                   淡色样式已经能弱化零值，不需要换字符。 -->
              <span class="rankrow__val mono rankrow__calls">{{ s.calls }}</span>
              <!-- 失败次数 / 失败率（2026-12-03）：两列各自单行右对齐，和左侧调用次数
                   同一扫读基线；零失败安静显示浅灰「0」与「—」，不再上下叠两行。 -->
              <span
                class="rankrow__val mono rankrow__failed"
                :class="{
                  'rankrow__failed--hot': skillFailRateNum(s) >= 20,
                  'rankrow__failed--zero': !s.failed,
                }"
              >{{ s.failed }}</span>
              <span
                class="rankrow__val rankrow__rate"
                :class="{
                  'rankrow__rate--hot': skillFailRateNum(s) >= 20,
                  'rankrow__rate--severe': skillFailRateNum(s) >= 50,
                  'rankrow__rate--zero': !s.failed,
                }"
              >{{ skillFailRate(s) }}</span>
            </div>
          </div>
          <!-- 0 行空态（2026-10-24 用户「最近事件设计有问题」同页同律）：不落在卡底，
               改为在卡内剩余高度居中，与同页另两张卡的 0 行态同一形态 -->
          <MkEmptyState v-if="!data.topSkills.length" class="ov-card__empty" :title="`${RECENT_WINDOW_LABEL}暂无调用`" />
          <p v-if="data.topSkills.length && topSkillsBasisNote" class="ov-topnote">{{ topSkillsBasisNote }}</p>
        </div>
      </div>

      <div class="mk-card ov-card--todo">
        <div class="mk-card__head">
          <span class="mk-card__title">待处理事项</span>
          <!-- 口径副文（#4）：动作来自 200 条日志采样窗口的 Top 失败，与状态条的「今日失败」不同源；
               只写在 title，不占可见行。卡头不挂条数徽章（2026-10-22 用户「右上角的 4 不要」）。
               2026-11-22 审计：原「近 7 天」以偏概全——卡内混有健康检查（无时间窗）、
               仿真状态（全量）、今日失败（今日窗）条目，不再标单一窗口（完整范围在各
               条目的悬停说明里，不在此处复述触发方式）。
               2026-11-29 正文降噪：「各事项统计范围不同」这句纯口径也删——它只说明「别横比」，
               读者真要范围时每条都有 title。 -->
        </div>
        <div class="ov-card__body">
          <div class="ranklist">
            <div
              v-for="t in todoItems"
              :key="t.key"
              class="rankrow rankrow--todo"
              :class="`rankrow--todo--${t.tone === 'bad' ? 'bad' : t.tone === 'warn' ? 'warn' : 'muted'}`"
            >
              <!-- 只留主句：口径副行（健康中心 · 全量检查清单 / 按最近 200 条调用统计）
                   2026-10-22 用户「不要这种」已删，完整口径仍在 title。
                   2026-12-02：行首圆点换成左侧 3px 红/琥珀边框，告警档位在整行高度上可见。 -->
              <div class="todo-main">
                <span class="todo-text" :title="t.title || t.text">{{ t.main }}</span>
              </div>
              <!-- 动作默认文字链态（评审 2026-10-10）：整排同款胶囊按钮是视觉噪声，
                   降为蓝字轻链、悬浮再起底色 -->
              <button type="button" class="todo-act" @click="t.action()">{{ t.actLabel }} →</button>
            </div>
          </div>
          <MkEmptyState v-if="!todoItems.length" class="ov-card__empty" title="没有待处理的事项" />
        </div>
      </div>

      <!-- 第三卡：虚拟学习者看板（2026-10-19 用户「这块区域 4K 下看着也很空，可以做三个看板，
           我倾向于做一个虚拟学习者的在这里」）。
           原型 row3 第三卡「学习状态分布」当年因后端无聚合数据不落；虚拟学习者现在有全量统计
           （列表接口的 sessionStats/并发配额 + 运行统计接口），且本页 boot 域已含 virtuals，
           不新增任何接口。读数只放「平台整体」视角的六格，逐人明细留在虚拟学习者页。
           三态与全站同律（虚拟学习者页同一套）：加载中「…」、失败「不可用」+ 重试，
           绝不把「没拉到」渲染成真实 0。 -->
      <div class="mk-card ov-card--vl">
        <div class="mk-card__head">
          <span class="mk-card__title">虚拟学习者</span>
          <span class="mk-card__head-right">
            <button type="button" class="mk-btn mk-btn--sm" @click="jump('virtual-learners')">进入 →</button>
          </span>
        </div>
        <div class="ov-card__body">
          <MkStatStrip class="ov-vl__strip" layout="grid" :items="vlTiles" aria-label="虚拟学习者读数" />
          <p v-if="vlBoardState === 'error'" class="ov-vl__state ov-vl__state--bad" role="alert">
            <span>虚拟学习者统计不可用</span>
            <button type="button" class="mk-link" @click="retryVlBoard">重试</button>
          </p>
          <MkLoading v-else-if="vlBoardState === 'loading'" inline text="统计加载中…" />
        </div>
      </div>
    </div>
    <!-- 趋势带（原 Row A，2026-10-03 下移）：图表/事件流是二阶信息，退居动作队列之后；
         构图叙事 = 出什么事(状态条) → 哪个阶段(闭环) → 要做什么(动作带) → 趋势如何 -->
    <div class="row2">
      <div class="mk-card ov-card--chart">
        <div class="mk-card__head">
          <span class="mk-card__title">{{ RECENT_WINDOW_LABEL }}课堂活跃学习者</span>
          <!-- 2026-11-11（困惑测试 #12）：与用户账号页「近 7 天活跃」同名不同量法，卡头补口径。
               2026-12-05 口径走查：本卡数据源已随总览 excludeTest 切到「真实账号」口径
               （backend activeUsers7d ← bizUserSet），副文不能再说「不含虚拟学习者」——
               那只描述了旧口径的一半。 -->
          <span class="mk-card__meta" title="单位：人。按当日发起教学会话的真实账号去重（仅登录不算，虚拟学习者与测试/审计账号均不计入）。用户账号页的「近 7 天活跃」按最后登录时间统计（含管理员 / 测试账号），两数统计方式不同">人 · 按发起教学会话</span>
          <span class="mk-card__head-right">
            <button type="button" class="mk-btn mk-btn--sm" @click="jump('people')">用户账号 →</button>
          </span>
        </div>
        <div class="ov-card__body">
          <!-- 图表上方的周活结论（2026-12-02）：补常用读数，也把画布左上空白托住。
               “去重”来自后端跨天 userId 并集；日均按逐日去重值求平均，单位是人次。 -->
          <div
            v-if="weekActiveSummary"
            class="ov-active-summary"
            :title="`7 日去重 = 跨天同一学习者只计一次。日均 = 逐日去重人数之和 ÷ 7（人次）。峰值 ${weekActiveSummary.peak} 人`"
          >
            <span v-if="weekActiveSummary.unique != null">7 日课堂活跃（去重）<b>{{ weekActiveSummary.unique }}</b> 人</span>
            <span v-else>7 日累计 <b>{{ weekActiveSummary.total }}</b> 人次</span>
            <span class="ov-active-summary__dot" aria-hidden="true">·</span>
            <span>日均 <b>{{ weekActiveSummary.avg }}</b> 人次</span>
          </div>
          <!-- P1#2：手写 .barchart 无「今日进行中」语义（清晨当日累计尚小 → 柱高塌陷读成活跃崩塌），
               换全站统一 OvBars：零值「·」+ 今日列高亮内建；今日列 title 补「截至现在」防误读。
               审核 #1（2026-10-06）：本卡补空态——四张列表/图表卡中唯一没有空态文案，
               growth7d 为空时整块留白会被读成渲染坏了。
               2026-10-26：7 天只有 1 天有值时改一行读数——321px 柱图只装一个点，其余六列是「·」。 -->
          <div v-if="sparseActiveDay" class="ov-active-line">
            <b class="ov-active-line__num">{{ sparseActiveDay.activeUsers }}</b>
            <span class="ov-active-line__meta">人 · {{ sparseActiveDay.date }}</span>
          </div>
          <OvBars
            v-else-if="barchartCols.length && !allZeroActive"
            :cols="barchartCols"
            :bar-width="28"
            :min-bars-height="120"
            :gridlines="3"
          />
          <MkEmptyState v-else class="ov-card__empty" :title="`${RECENT_WINDOW_LABEL}暂无活跃数据`" />
        </div>
      </div>
      <div class="mk-card ov-card--feed">
        <div class="mk-card__head">
          <span class="mk-card__title">最近事件</span>
          <span class="mk-card__meta">近 24h</span>
        </div>
        <div class="ov-card__body">
          <!-- 2026-11-22 审计 P2：动态域取数失败曾吞成空 feed 渲染「近 24h 暂无动态」假空态
               （待办卡可能同时报着失败数，同屏两种结论）。失败是错误事实，先给错误空态。 -->
          <MkEmptyState
            v-if="data.feedFailed && !feedRows.length"
            class="ov-card__empty"
            tone="error"
            title="动态读取失败"
            description="近 24 小时的动态没有读到，不代表没有事件发生。"
            action-text="重试"
            @action="retryOverview"
          />
          <!-- 2026-10-24 用户「最近事件设计有问题」：此前 feed 容器无条件渲染并 flex:1 撑满，
               0 行时那条「暂无动态」小字被顶到卡片最底部（卡头之下两百多像素空白）。
               现改为有事件才渲染 feed 容器，无事件走卡内居中空态（骨架：图标 + 为什么空 + 下一步）。 -->
          <div
            v-else-if="feedRows.length"
            ref="feedRef"
            class="feed feed--capped"
            :class="{ 'feed--capped--overflow': feedOverflow }"
          >
            <div
              v-for="(f, i) in feedRows"
              :key="`f${i}`"
              class="feedrow"
              :class="{ 'feedrow--bad': f.tone === 'bad', 'feedrow--link': f.tone === 'bad' || f.tone === 'warn' }"
              :title="feedTitle(f)"
              :role="(f.tone === 'bad' || f.tone === 'warn') ? 'button' : undefined"
              :tabindex="(f.tone === 'bad' || f.tone === 'warn') ? 0 : undefined"
              @click="feedJump(f)"
              @keydown.enter.self.prevent="feedJump(f)"
              @keydown.space.self.prevent="feedJump(f)"
            >
              <span class="feedrow__time">{{ f.time }}</span>
              <div class="feedrow__grow">
                <span class="t">{{ f.text }}</span>
                <span v-if="showFeedDesc(f)" class="d">{{ feedDescShown(f) }}</span>
              </div>
              <!-- 可点行明示出口（2026-12-12 走查）：同一列表里只有失败/降级行能点，
                   此前只有 cursor 与悬停底色区分，看内容的人分不清哪行点得动。 -->
              <span v-if="f.tone === 'bad' || f.tone === 'warn'" class="feedrow__act" aria-hidden="true">日志 →</span>
            </div>
          </div>
          <MkEmptyState
            v-else
            class="ov-card__empty"
            :title="data.feed.length ? '动态均来自测试 / 模拟账号' : '近 24h 暂无动态'"
            :description="data.feed.length ? '按真实视角已隐藏' : ''"
          />
        </div>
      </div>
    </div>


  </div>
  <MkLoading v-else-if="liveLoading" min text="正在加载真实数据…" />
  <!-- 加载失败是错误事实，不是中性空态（审核 #4，2026-10-06）：走原语 tone="error"
       （红系图标 + role=alert），与同页另三态（加载/空/有数据）纪律一致 -->
  <MkEmptyState
    v-else
    min
    tone="error"
    title="真实数据暂不可用，请刷新或稍后重试。"
    action-text="重试"
    @action="retryOverview"
  />
</template>

<script setup lang="ts">
import { computed, getCurrentInstance, onBeforeUnmount, onMounted, ref, watch, nextTick } from 'vue';
import { investigateTodayFailures, intent, dataSource, openSubPage } from './store';
import {
  liveOverviewFull, overviewHideTest, refreshLiveOverview, liveLoading, liveRefreshing,
  liveVirtualRunStats, liveVirtualStatsError, liveVirtualStatsLoaded, liveVirtualStatsLoading,
  liveVirtualSessionStats, liveAutopilotConcurrency, liveFailures,
  liveApiConfig,
  retryLiveVirtualStats, loadLiveData,
  skillDisplayName,
  isKnownSkillId,
  recentActivityText, type LiveOverviewFull
} from './live';
import OvBars from './OvBars.vue';
import { closureTrackText } from './statusText';
import { adminDashboardApi, adminHealthCenterApi, adminMemoryReviewApi, adminTeachingSessionsApi } from '@/api/adminApi';
import { sessionStorageSafe } from '@/utils/storage';
import MkPageHead from '@/components/mk/MkPageHead.vue';
import MkKpi from '@/components/mk/MkKpi.vue';
import MkStatStrip from '@/components/mk/MkStatStrip.vue';
import type { MkStatItem } from '@/components/mk/MkStatStrip.vue';
import MkEmptyState from '@/components/mk/MkEmptyState.vue';
import MkLoading from '@/components/mk/MkLoading.vue';
import { useSafePolling } from '@/composables/useSafePolling';
import { failureRateTone } from './rate-utils'
import { RECENT_WINDOW_LABEL } from '@/utils/recentWindow'
import { formatPct, formatUsd } from './costFormat'
import { appClockLabel, appTimeZoneLabel } from './appClock'
import { topSkillRecon, buildTopSkillsBasisNote, buildFailureTodo, usageFailureCounts } from './overviewRecon'

type Tone = 'ok' | 'warn' | 'bad' | 'muted';

// 简报数据即 live.ts 的总览全量类型（单一事实源）
type BriefData = LiveOverviewFull;

const data = computed<BriefData | null>(() => liveOverviewFull.value);

/* ===== 首次初始化欢迎引导（无 Key 启动后直达 /admin 引导配置）===== */
const ONBOARD_DISMISS_KEY = 'wenflow_admin_onboard_dismissed';
function readDismissedState(): boolean {
  try { return sessionStorageSafe.getItem(ONBOARD_DISMISS_KEY) === '1'; } catch { return false; }
}
const onboardDismissed = ref(readDismissedState());
const onboardConnReady = computed(() => Boolean(liveApiConfig.value?.apiUrl?.trim() && liveApiConfig.value?.apiKeyConfigured));
const onboardModelReady = computed(() => Boolean(liveApiConfig.value?.defaultModel?.trim()));
const showOnboarding = computed(() => {
  if (onboardDismissed.value) return false;
  if (liveFailures.value.apiConfig || !liveApiConfig.value) return false;
  return !onboardConnReady.value || !onboardModelReady.value;
});
function dismissOnboarding() {
  onboardDismissed.value = true;
  try { sessionStorageSafe.setItem(ONBOARD_DISMISS_KEY, '1'); } catch { /* ignore */ }
}
function openModelSetup(autoOpenModal: boolean) {
  openSceneWith('system-settings', autoOpenModal ? { tab: 'api', setup: '1' } : { tab: 'api' });
}
function openLearnerHome() {
  if (appRouter) void appRouter.push({ path: '/', query: {} });
  else window.location.assign('/');
}

/* ===== 教学闭环条（原型 .loop）=====
   五环规模：对话/路径/评估在 overview/stats 里（随轮询刷新）；
   教学回合（会话累计）与记忆复习（到期待办）进页拉一次——低频口径不进轮询。 */
const teachTotal = ref<number | null>(null);
const memDue = ref<number | null>(null);
/** 进页两环读数三态（走查 F1-3）：6-10s 的慢请求此前与「无数据」共用「—」，
 *  失败还静默吞掉。加载中/失败必须有可区分的呈现，失败给可重试的失败态。 */
type LoopExtraState = 'loading' | 'ready' | 'failed';
const teachState = ref<LoopExtraState>('loading');
const memState = ref<LoopExtraState>('loading');
/** P2 异常→动作闭环：五环各接深链（跳目标页 scene），点击行为与 title 同步披露 */
interface LoopStage { name: string; val: string; tone: 'done' | 'alert'; title?: string; scene: string; sceneQuery?: Record<string, string>; failN?: number; ringFailed?: boolean }
const loopStages = computed<LoopStage[]>(() => {
  const d = data.value;
  const evalOk = (d?.wrapup.evaluationModel ?? 0) + (d?.wrapup.evaluationAiFallback ?? 0);
  const evalFailed = d?.wrapup.evaluationFailed ?? 0;
  const pathsFailed = d?.loop.pathsFailed ?? 0;
  return [
    {
      name: '目标对话',
      /* 2026-11-01 外部评审：本环此前恒蓝框，而同样「N 进行中」的「路径规划」是绿框——
         蓝被读成「选中/当前」，五环里只有它一个蓝，语义自相矛盾。五环只保留两档：
         正常（done）/ 有失败（alert），进行中与否由读数本身说明。 */
      /* 2026-11-11（困惑测试 #4）：两环都是「N 进行中」但对象不同（对话 / 路径，
         一条对话可派生多条路径），下游 8 > 上游 3 属正常。读数里写出对象，不再只靠环名猜。 */
      val: `${d?.loop.conversationsActive ?? 0} 个对话进行中`, tone: 'done',
      /* title 撤（2026-11-02 文案清理）：卡名「目标对话」+ 读数「N 进行中」已把这句话说过一遍，
         tooltip 只是把同屏文字重新组合，不带任何屏上没有的信息。 */
      scene: 'goal-conversations',
    },
    {
      // P2：失败环不再恒 done——有失败路径时转 alert（着色条件与计数随 title 披露）
      name: '路径规划',
      val: `${d?.loop.pathsActive ?? 0} 条路径进行中`, tone: pathsFailed > 0 ? 'alert' : 'done',
      failN: pathsFailed > 0 ? pathsFailed : undefined,
      scene: 'learning-paths',
    },
    {
      name: '教学回合',
      val: teachState.value === 'loading'
        ? '加载中…'
        : teachState.value === 'failed'
          ? '读数获取失败'
          : `${(teachTotal.value ?? 0).toLocaleString()} 累计`,
      tone: teachState.value === 'failed' ? 'alert' : 'done',
      ringFailed: teachState.value === 'failed',
      title: teachState.value === 'failed'
        ? '教学会话累计数获取失败'
        : '教学会话累计数',
      scene: 'teaching-sessions',
    },
    {
      /* 口径（#3）：evalOk 是「最近 sampleSize 条 wrapup 日志」里的成功条数（结构上 ≤ sampleSize），
         与另外四环的全量口径不同源——数值必须带分母，否则与「320 待办 / 208 累计」并排会被读成漏斗塌陷。
         失败数并入同一读数（2026-10-26）：此前「0/1 次完成」旁边另挂「失败 1」徽章，同屏两处说同一件事；
         有失败时本卡直接落到教学会话的评估失败筛选。 */
      name: '课后评估',
      /* 读数改成显式点名维度（2026-12-05 口径走查）：summaryModel 与 evaluationModel
         是两个独立事实——「总结由模型生成」与「评估由模型生成」可以一成一败。原读数
         「最近 50 次总结 · 19 完成 · 31 失败」把两个评估数摆在「总结」这个词下面，
         读者会算成 19+31=50 的总结成败，而其中 31 其实是评估失败的课，它们的总结
         可能完整。现在把分母说成「课后总结样本」，并点名 19/31 都是评估维度。 */
      val: evalFailed > 0
        /* 2026-12-12 1280 走查：「里，」在窄卡里把首行挤成「最近 50」，次行从「次课后」
           开始，读起来像断句。改冒号省两字，1280 下自然断成「最近 50 次课后总结：」/
           「评估成功 39 · 失败 11」两行。 */
        ? `最近 ${d?.wrapup.sampleSize ?? 0} 次课后总结：评估成功 ${evalOk} · 失败 ${evalFailed}`
        : `最近 ${d?.wrapup.sampleSize ?? 0} 次课后总结：评估成功 ${evalOk}`,
      // 视觉修复 2026-10-24：评估失败数 > 0 时阶段卡必须与「路径规划」同档转 alert，
      // 不能继续绿框（同屏「失败 N」+ 绿色阶段卡会被读成互相矛盾）
      tone: evalFailed > 0 ? 'alert' : 'done',
      /* title 撤（2026-11-02 文案清理）：分母（最近 N 次总结）/ 完成 / 失败三个数都印在本卡读数行上，
         tooltip 把同一组数换个说法再讲一遍；口径的可见出口仍是读数行本身。 */
      scene: 'teaching-sessions',
      sceneQuery: evalFailed > 0 ? { wrap: 'eval-failed' } : undefined,
    },
    {
      name: '记忆复习',
      val: memState.value === 'loading'
        ? '加载中…'
        : memState.value === 'failed'
          ? '读数获取失败'
          : `${memDue.value ?? 0} 待办`,
      /* 2026-12-03：到期复习是待办量，不是异常；阶段卡只有「失败」才亮琥珀左条，
         否则正常积压也会被读成与课后评估失败同级。 */
      tone: memState.value === 'failed' ? 'alert' : 'done',
      ringFailed: memState.value === 'failed',
      /* 失败态不再附「点「重试」重新获取」（2026-11-02 文案清理）：同一状态下本卡指标行就渲染着
         「重试」钮（ringFailed），这句是对那个控件的复述；失败事实与到期口径保留。 */
      title: memState.value === 'failed'
        ? '到期待办数获取失败'
        : '到期未复习的记忆条数',
      scene: 'memory-review',
    },
  ];
});
/* P2 异常→动作闭环：路径失败 pill → 学习路径列表并落「失败」筛选（OpsContent 消费 intent.statusFilter） */
function jumpToFailedPaths() {
  intent.agentFilter = '';
  intent.traceId = '';
  intent.sessionId = '';
  intent.errorCategory = '';
  intent.timeRange = '';
  intent.tab = '';
  intent.statusFilter = 'failed';
  intent.scene = 'learning-paths';
}
/** 带目标页预筛的跳转：预筛进 URL（可刷新/可分享），与运营中心 goFailedPaths 同判例；
    无 router 上下文（单测/独立挂载）时退回 intent 通道。 */
const appRouter = getCurrentInstance()?.appContext.config.globalProperties.$router as
  | { push: (to: { path: string; query: Record<string, string> }) => unknown }
  | undefined;
function openSceneWith(scene: string, query: Record<string, string>) {
  if (!appRouter) { jump(scene); return }
  void appRouter.push({ path: `/admin/${scene}`, query });
}
/** 闭环阶段卡下钻：评估失败阶段带自己的筛选，其余按 scene 直达 */
function openStage(s: LoopStage) {
  if (s.sceneQuery) openSceneWith(s.scene, s.sceneQuery);
  else jump(s.scene);
}
async function loadLoopExtras() {
  teachState.value = 'loading';
  memState.value = 'loading';
  try {
    /* 与记忆与复习页同口径（2026-12-05）：跟随 overviewHideTest（默认 true = 排除测试账号）。 */
    const r = await adminMemoryReviewApi.overview({ limit: 1, excludeTest: overviewHideTest.value });
    memDue.value = Number(r.data?.data?.totals?.due ?? 0);
    memState.value = 'ready';
  } catch { memState.value = 'failed'; /* 不阻塞页面：环上呈现可重试的失败态 */ }
  try {
    /* 教学会话累计数必须与同卡其余四环同口径（2026-12-05 口径走查）：
       此前这里没传 excludeTest，后端缺省 true（真实口径 29），而对话 16 / 路径 51 /
       待复习 31 走 overview/stats 的非虚拟口径（60 条会话）——同一块卡片里两套账号口径，
       紧邻两环差一倍。 */
    const r = await adminTeachingSessionsApi.list({ limit: 1, excludeTest: overviewHideTest.value });
    teachTotal.value = Number(r.data?.data?.total ?? 0);
    teachState.value = 'ready';
  } catch { teachState.value = 'failed'; /* 同上 */ }
}
/** 失败环手动重试（走查 F1-3）：失败不再只能靠切口径或刷整页恢复 */
function retryLoopExtras() { void loadLoopExtras(); }

/* 页头副文：数据截至（应用时区）+ 最近真实调用（24h 脉搏）；失败时退避/熔断逻辑见下。 */
const headSub = computed(() => {
  const parts: string[] = [];
  if (lastUpdated.value) parts.push(`数据截至 ${lastUpdated.value} · ${appTimeZoneLabel(data.value?.timeZone)}`);
  const recency = recentActivityText(data.value?.pulse || []);
  if (recency) parts.push(recency);
  return parts.join(' · ');
});

/* 恢复刷新（熔断注记点击）：成功即打点真实数据时刻并重启轮询 */
function refreshNow() {
  void refreshOverviewTracked(true).then((ok) => {
    if (!ok) return;
    lastUpdated.value = nowHm();
    if (autoRefreshStopped.value) {
      autoRefreshStopped.value = false;
      // stop+start（useSafePolling.reset 在 isActive 时不重排定时器，需显式重启）
      stopAutoRefresh();
      startAutoRefresh();
    }
  });
}

/* ===== KPI（原型 .kpi）=====
   ▲▼趋势已恢复（2026-10-01）：基线改「昨日同时刻」等长窗口（后端 todayCallsBaseline/
   activeTodayBaseline），不再与昨日全日直接比——旧趋势 foot 因「今日进行中 vs 昨日全日」
   失真下线（凌晨 ▼-97% 实证），等的就是这个口径。口径注释（全量含虚拟/测试、总用户）
   退到悬停 tooltip（hint），foot 只留 超时/失败/新增 与基线说明。 */
interface KpiCard { key?: string; label: string; value: string; valueNote?: string; foot: string; hint: string; note?: string; trend?: { pct: string; up: boolean } }
/** 目标对话卡报的是「进行中 + 已完成 + 已取消」总量，与闭环阶段 1 的「N 进行中」同名不同量：
 *  卡名用「累计」标出口径即可——数值行不再补一个「总量」，那是把「累计」换个词再说一遍
 *  （2026-10-29 全站副文审计：卡面曾读作「累计目标对话 5 总量」）。 */
/* A1-2（2026-10-29 夜审）：KPI 数值落定前显「—」。live 里的总览快照跨页常驻（boot 旧值、
   后端冷启动 0），首帧直接渲染会先出 0/旧值、1-2s 后被本轮刷新跳成真实值。数值卡在本次
   挂载内完成首次成功刷新前不渲染数值（与完课量卡三态同一纪律），不显示假 0。 */
const kpisSettled = ref(false);
/* 今日预估成本（2026-12-02）：顶栏「累计目标对话」对日常巡检价值低（闭环首环已有同量），
   换成每天都会变化的钱——点卡直达成本分析。金额来自 overview/stats 的今日网关 token 行，
   按模型单价估算（不含 KV 缓存折扣，属保守高估）；有调用但全部未定价时显「—」，
   不拿 $0 冒充。 */
const todayCostKpi = computed<KpiCard>(() => {
  const u = data.value?.usage;
  const usd = u?.todayCostUsd;
  const missing = Number(u?.todayCostMissingCalls ?? 0);
  const priced = u?.todayCostPricingKnown !== false;
  let value = '—';
  if (kpisSettled.value) {
    if (typeof usd === 'number') value = `≈ $${formatUsd(usd)}`;
    else if (usd === null) value = '—';
  }
  const allUsd = u?.todayCostUsdAll;
  const hasVirtualDiff = typeof allUsd === 'number' && typeof usd === 'number' && allUsd - usd >= 0.0001;
  const foot = missing > 0
    ? `${missing} 次调用未配置单价`
    : hasVirtualDiff
      ? `含虚拟/测试 ≈ $${formatUsd(allUsd)}`
      : '';
  const hint = usd === null
    ? '今日有调用，但涉及的模型都没有配置单价，金额无法估算'
    : '今日 00:00 至今 · 真实用户 · 按模型单价估算';
  return {
    key: 'todayCost',
    label: '今日预估成本',
    value,
    foot,
    hint,
    note: priced || !foot ? '' : foot,
  };
});
const kpiCards = computed<KpiCard[]>(() => {
  const src = data.value?.kpis ?? [];
  const removedAt = src.findIndex((k) => k.key === 'goalConversations');
  const cards = src
    .filter((k) => k.key !== 'goalConversations')
    /* 2026-12-08 外部走查 P0-3：此前这里搬的是 `note`，而模板读的是 `k.valueNote`——
       两边字段名对不上，卡面数值行恒无注记，live.ts 那句「分母写进 foot（读数自证）」
       实际只进了 tooltip。成功率卡与下方闭环/待处理的失败数分母各不相同，卡面不给分母
       就永远对不上账。现在二者都接：valueNote 进数值行（同一条读数的分解，不是解释文案，
       不违反 2026-11-01「KPI 面板下方不许有解释说明文字」的裁决），foot 仍进 tooltip。 */
    .map((k): KpiCard => ({
      key: k.key,
      label: k.label,
      value: kpisSettled.value ? k.value : '—',
      /* R12：成功率注记以「/」开头，MkKpi 的 margin-left 只是视觉留白，DOM/复制文本仍是「57.1%/ 14 次」；仅本卡补前导空格（同「 人」），不动共享原语与其它卡。 */
      valueNote: k.key === 'todaySuccessRate' && k.valueNote && !k.valueNote.startsWith(' ') ? ` ${k.valueNote}` : k.valueNote,
      foot: k.foot,
      hint: k.hint,
      note: k.note,
      trend: k.trend,
    }));
  const at = removedAt < 0 ? cards.length : Math.min(removedAt, cards.length);
  cards.splice(at, 0, todayCostKpi.value);
  return cards;
});

/* ===== 完课量（#105 读侧接入，2026-10-19；2026-11-04 口径对齐 #186）=====
   数据源：learner_evidence 已投影的 task:completed 行（口径单点 closure-observability.ts）。
   主值 total 走**非虚拟口径**（与上方四卡调用统计同一套判据），byTrack/bySource 与主值
   同源同口径——行内注「真实 / 未标记」之和恒等于 total，数值行内自证；虚拟学习者单列
   virtualCount 并标注「不计入」，既不混进主值也不丢披露。
   历史无 track 行如实显示「未标记」，不回填、不猜；读数以已投影事件为准（消费滞后时偏小）。 */
type ClosureSummary = {
  total: number
  byTrack: Record<string, number>
  bySource: Record<string, number>
  virtualCount: number
  pathCompletions: number
}
const closureState = ref<'loading' | 'ready' | 'error'>('loading')
const closureSummary = ref<ClosureSummary | null>(null)
async function loadClosure() {
  try {
    const res = await adminDashboardApi.getClosureSummary()
    const body = (res.data?.data ?? res.data ?? {}) as Partial<ClosureSummary>
    closureSummary.value = {
      total: Number(body.total ?? 0),
      byTrack: (body.byTrack || {}) as Record<string, number>,
      bySource: (body.bySource || {}) as Record<string, number>,
      virtualCount: Number(body.virtualCount ?? 0),
      pathCompletions: Number(body.pathCompletions ?? 0),
    }
    closureState.value = 'ready'
  } catch {
    closureState.value = 'error' // 不伪造 0：次态由卡片 hint 如实呈报
  }
}
/** 通道/轨道文案单源在 statusText.ts（与教学会话页「轨道」列共用，两页不各译一份） */
/* 卡名带口径（2026-12-08 外部走查 V-1）：顶部五卡里前四张是「今日」，只有本卡是全时累计；
   不标窗口时「完课量 14」与「今日调用 0」并排会被读成同一个时间口径。 */
const CLOSURE_LABEL = '完课量（累计）'
const closureKpi = computed(() => {
  /* 口径写进卡名（2026-12-08 外部走查 V-1）：本卡是全时累计，同排其余四张是「今日」。
     此前卡名只写「完课量」，与「今日调用 0」并排会被读成「今天完课 X 节」，而它根本不
     随时间窗变化。沿用同页既有文法（虚拟学习者「完成率（全部会话）」）把窗口标进括号。 */
  if (closureState.value !== 'ready' || !closureSummary.value) {
    return {
      label: CLOSURE_LABEL,
      value: '—',
      note: '',
      /* 加载中不出卡面文案（读数位给「—」即可）；失败是事实，必须写在卡上并配重试。 */
      hint: closureState.value === 'error' ? '读数加载失败' : '',
      hintTone: (closureState.value === 'error' ? 'warn' : '') as '' | 'warn',
      title: '',
    }
  }
  const s = closureSummary.value
  const human = s.byTrack.human ?? 0
  const unmarked = (s.byTrack.legacy ?? 0) + (s.byTrack.unknown ?? 0)
  const unmarkedLabel = closureTrackText('legacy')
  /* 2026-11-11（困惑测试 #3）：byTrack 的标签是**写入时冻结**的轨道（task-completion.service.ts
     写入 payload），而主值 total 按**当前**账号 flag 过滤——账号从虚拟转为真实后，会留下
     track='virtual-learner' 但落在主值范围内的残桶。原实现把它静默丢弃，13 只能显示「真实 2」，
     剩下 11 在卡上无影无踪。这里如实列出残桶，保证各桶相加 = total。 */
  const residualVirtual = s.byTrack['virtual-learner'] ?? 0
  const virtual = s.virtualCount ?? 0
  // 行内注按**完成时的轨道**分解主值：真实 + 未标记 + 虚拟（账号已转真实）恒等于 total；
  // 当前虚拟学习者账号的记录单列并标注「不计入」。用户裁决（2026-11-11）：「没有虚拟轨，虚拟就虚拟」。
  const hintParts = [`真实 ${human}`]
  if (unmarked > 0) hintParts.push(`${unmarkedLabel} ${unmarked}`)
  if (residualVirtual > 0) hintParts.push(`${closureTrackText('virtual-learner')} ${residualVirtual}`)
  if (virtual > 0) hintParts.push(`虚拟账号 ${virtual}（不计入）`)
  /* 长释：只统计当前真实账号；行内各桶相加即总数；「虚拟」是账号当时为虚拟学习者、
     现已转为真实账号的记录。补一句单位衔接（2026-11-11 #3）：落地页教学会话的完结率按课次。 */
  const title = `只统计当前真实账号的完课记录。行内按完成时的轨道分组：「真实」与「未标记」之外，「虚拟」是账号当时为虚拟学习者、现已转为真实账号的记录，各桶相加即总数。当前虚拟学习者账号的记录单独列出、不计入总数。完课量按任务完成事件计，教学会话页的「完结率」按课次计，两者单位不同。整条路径完成 ${s.pathCompletions} 次，按路径计，不计入任务完课量。`
  return {
    label: CLOSURE_LABEL,
    value: `${s.total}`,
    /* 分解挂在数值行内，不再单独占一行（2026-10-21） */
    note: hintParts.join(' · '),
    hint: '',
    hintTone: '' as const,
    title,
  }
});

/** 完课量卡的可点去向只在 ready 态表达（2026-11-11）：失败态是只读卡 + 就地重试，
    不能带人去别处兜底；title / aria-label 也不写「点击」。 */
const closureTitle = computed(() =>
  closureState.value === 'ready'
    ? `${closureKpi.value.title} · 点击前往教学会话`
    : closureKpi.value.title
)
const closureAria = computed(() =>
  closureState.value === 'ready'
    ? `完课量 ${closureKpi.value.value}，点击前往教学会话`
    : undefined
)

/* ===== 近 7 天活跃学习者（OvBars 全站统一柱图语言，2026-10-02 P1#2）=====
   原手写 .barchart 无「今日进行中」语义：清晨当日累计尚小时柱高塌陷，读成「活跃崩塌」。
   OvBars 内建零值「·」与今日列高亮；今日列 label 改「今日」、title 补「截至现在（非全日）」。
   柱顶数值 = 活跃人数（主序列），新增人数保留在 title（口径与原手写版一致）。 */
const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const todayKey = computed(() => {
  // 后端按应用时区下发的今日；缺失（旧快照/测试桩）才回退浏览器本地日。
  if (data.value?.todayKey) return data.value.todayKey
  const n = new Date();
  const p = (x: number) => String(x).padStart(2, '0');
  return `${n.getFullYear()}-${p(n.getMonth() + 1)}-${p(n.getDate())}`;
});
/* 分母下限 5：全窗口只有 1 人时柱高不超过 1/5，避免「1 人顶天立地」误读成高峰 */
const activeMax = computed(() => Math.max(5, ...(data.value?.growth7d.map((g) => g.activeUsers) || [])));
/** 与 TokenCost.trendCols 同规则：零值不画残影柱（0%），微值保底 6% 可见 */
const barPct = (v: number, max: number) => (v > 0 ? `${Math.max(Math.round((v / max) * 100), 6)}%` : '0%');
const barchartCols = computed(() => (data.value?.growth7d || []).map((g) => {
  const d = new Date(`${g.date}T00:00:00`);
  const active = g.activeUsers || 0;
  const isToday = g.date === todayKey.value;
  const cap = Number.isNaN(d.getTime()) ? g.date.slice(5) : WEEKDAYS[d.getDay()];
  return {
    key: g.date,
    label: isToday ? '今日' : cap,
    today: isToday,
    num: String(active),
    title: `${g.date}：活跃 ${active} 人 · 新增 ${g.newUsers}${isToday ? ' · 今日数据截至现在（非全日）' : ''}`,
    bars: [{ pct: barPct(active, activeMax.value), tone: 'blue' as const }],
  };
}));
/** 稀疏窗口：7 天里只有 1 天有活跃值时不画柱图，改为一行读数（柱图在此只会留下六个「·」）。 */
const sparseActiveDay = computed(() => {
  const days = (data.value?.growth7d || []).filter((g) => (g.activeUsers || 0) > 0)
  return days.length === 1 ? days[0] : null
});
/** 整窗零活跃（2026-11-20 走查）：柱图会画出一排「·」+ 一大片空画布，读成渲染坏了；
    与「无 growth7d」同样走空态。 */
const allZeroActive = computed(
  () => barchartCols.value.length > 0 && barchartCols.value.every((c) => c.num === '0')
);
/** 周活结论：去重人数由后端跨天 userId 并集给出；日均 = 逐日去重人数均值（人次） */
const weekActiveSummary = computed(() => {
  const days = data.value?.growth7d || [];
  if (!days.length) return null;
  const total = days.reduce((sum, g) => sum + (g.activeUsers || 0), 0);
  const unique = data.value?.activeUsers7d;
  return {
    unique: typeof unique === 'number' && Number.isFinite(unique) ? unique : null,
    total,
    avg: (total / days.length).toFixed(1),
    peak: Math.max(0, ...days.map((g) => g.activeUsers || 0)),
  };
});

/* 系统健康摘要：拉巡检聚合的健康清单（/health-center/summary，60s 缓存），只取 warn/error 计数。
   P1#3 三态纪律：加载中 / 加载失败 / 空清单 / 有数据是四种不同事实，
   不得全部坍缩成「加载中」，更不能让「拉不到」冒充正常——失败态着弱琥珀并给重试出口。 */
const healthCheck = ref<{ total: number; warn: number; error: number } | null>(null);
const healthState = ref<'loading' | 'ready' | 'error' | 'empty'>('loading');

/** 今日失败数：读 live 层结构化下发的 `todayFailed`（2026-11-22 拆雷）——原实现用正则
    解析「今日成功率」KPI foot 的 `失败 N` 文案，改措辞待办行就无声归 0 且不报错。
    正则仅作旧快照/演示夹具（未带结构化字段）的兜底，主路径不再依赖文案。 */
const todayFailed = computed(() => {
  const structured = data.value?.todayFailed
  if (typeof structured === 'number') return structured
  const kpi = data.value?.kpis?.find((k) => k.key === 'todaySuccessRate')
    ?? data.value?.kpis?.find((k) => k.label === '今日成功率')
  const m = /失败\s*(\d+)/.exec(kpi?.foot || '')
  return m ? Number(m[1]) : 0
})

async function loadHealth() {
  try {
    // 2026-11-04 修复同屏数字不一致：总览结论条与健康中心 KPI 是同一条「健康检查」事实，
    // 必须读同一数据源。此前总览读列表端点 /health-center（14 项，无 runtime-degradation 等
    // 两项运行时观测）只数到 1 个 warn，点进健康中心却读概要端点 /health-center/summary
    // （16 项，abnormal=2）——同一事实两页各报一个数。改读概要端点与健康中心逐一对齐。
    const res = await adminHealthCenterApi.getSummary()
    const items = res.data?.data?.health?.items ?? []
    if (!items.length) {
      healthState.value = 'empty'
      return
    }
    healthCheck.value = {
      total: items.length,
      warn: items.filter((i) => i.severity === 'warn' || i.status === 'unavailable').length,
      error: items.filter((i) => i.severity === 'error').length,
    }
    healthState.value = 'ready'
  } catch {
    // 失败保留上次成功计数（不回置 null），状态转 error 如实呈现
    healthState.value = 'error'
  }
}
/* 仿真通道摘要：失败率用「系统失败率」；阈值 ≥50% 红、≥20% 或存在失败 黄、无会话灰。
   P1#3 同律：「未加载 / 加载失败」≠「空闲」——消费 live.ts P1#19 暴露的三态状态位，
   统计未落地前不渲染「仿真空闲」，失败态如实降级为需关注。 */
const runStats = liveVirtualRunStats
const simTone = computed<Tone>(() => {
  if (liveVirtualStatsError.value) return 'warn'
  if (!liveVirtualStatsLoaded.value) return 'muted'
  const r = runStats.value
  if (!r.totalSessions && !r.todayCalls) return 'muted'
  // 阈值跨页单源（2026-10-16 用户拍板「不要非零就红」）：与虚拟学习者页同口径
  return failureRateTone(r.systemFailureRate, r.failed)
})
const simHeadline = computed(() => {
  if (liveVirtualStatsError.value) return '统计加载失败'
  if (!liveVirtualStatsLoaded.value) return '统计加载中'
  const r = runStats.value
  if (!r.totalSessions && !r.todayCalls) return '仿真空闲'
  /* 2026-11-11（困惑测试 #2）：原「需要关注：系统失败率 50%」紧跟在「真实学习者近 7 天
     失败 57 次」下面，两行都是失败、对象和分母却完全不同，行内没有任何区分线索。
     统计对象写进行内文案——「系统」是谁一眼可见。 */
  if (r.systemFailureRate >= 20) return `需要关注：虚拟学习者系统失败率 ${r.systemFailureRate}%`
  /* failureRateTone 在「有失败但占比未到 20%」时也会给 warn；此时不能再说「运行平稳」，
     否则待处理事项会出现「健康检查 2 项需关注 · 运行平稳」这种自相矛盾的组合
     （2026-12-11 走查实见）。 */
  if (r.failed > 0) return `仿真系统失败 ${r.failed} 场`
  return '运行平稳'
})
const simTitle = computed(() => {
  const parts: string[] = ['虚拟学习者 / 仿真运行情况（仅统计虚拟学习者与测试账号）']
  /* 2026-11-11（困惑测试 #2）：术语表已收录「系统失败率」，这里把分母写在悬停里：
     虚拟学习者页的卡 title 是四项分解，总览只补这个比值本身。 */
  const r = runStats.value
  if (r.totalSessions) {
    parts.push(`系统失败率 = 系统失败会话 ${r.failed} ÷ 全部仿真会话 ${r.totalSessions}（人为终止不计入分子，也不是近 7 天）`)
  }
  if (liveVirtualStatsError.value) parts.push(`统计加载失败：${liveVirtualStatsError.value}`)
  else if (!liveVirtualStatsLoaded.value) parts.push('统计加载中…')
  return parts.join(' · ')
})

/* 全页唯一的告警面是「待处理事项」卡：原顶部状态条的取色/结论/动作逻辑随横幅一并退役
   （2026-11-11 用户「功能重叠了，上方的就不要了，放到下面的待处理卡片里面吧」）。 */
const { failed7d, aborted7d, upstreamFailed7d, rawFailed7d } = usageFailureCounts(data)
/* 执行日志同窗失败行数（全账号、含网关层）：与 failed7d 是两个范围，只用于悬停说明
   把「8 次」与侧栏「93」对上。旧快照没这个字段时为 undefined（说明里省略该句）。 */
const logFailed7d = computed(() => data.value?.usage?.logFailed7d)

/* ===================== row3 第三卡：虚拟学习者看板 =====================
   与状态条的「仿真 ·」读数同源（live.ts 的 virtuals 域与运行统计域），本页 boot 时就已拉取。
   三态判定刻意与虚拟学习者页同一套（VirtualLearners.vue 的 statsState）：列表域失败必须并入，
   因为 live.ts 只在列表 GET 成功后才去拉运行统计——列表失败时统计保持初值 0 而
   liveVirtualStatsError 仍为空，于是「没拉到」会被渲染成完成率 0% 的假绿。 */
const vlBoardState = computed<'loading' | 'error' | 'ready'>(() => {
  if (liveVirtualStatsError.value || liveFailures.value.virtuals) return 'error'
  if (liveVirtualStatsLoading.value || !liveVirtualStatsLoaded.value) return 'loading'
  return 'ready'
})
/** 三态取值：只有 ready 才渲染真实数字（加载中「…」、失败「—」，不伪造 0） */
function vlValue(ready: string): string {
  if (vlBoardState.value === 'loading') return '…'
  if (vlBoardState.value === 'error') return '—'
  return ready
}
/** 百分比取整（全站判例）：0<rate<1 显「<1%」，避免 3/685 被舍入成「0%」读成「一个也没完成」 */
function vlPct(rate: number | null | undefined): string {
  const v = rate ?? 0
  return v > 0 && v < 1 ? '<1%' : `${Math.round(v)}%`
}
const vlConcurrency = computed(() => {
  const c = liveAutopilotConcurrency.value
  return { used: Number(c?.used ?? 0), limit: Math.max(1, Number(c?.limit ?? 10)), queued: Number(c?.queued ?? 0) }
})
const vlTiles = computed<MkStatItem[]>(() => {
  const r = runStats.value
  const s = liveVirtualSessionStats.value
  const c = vlConcurrency.value
  /* 无分母不造假零（rate-utils 判例）：一条会话都没有时「完成率 0%」会被读成跑过但全失败 */
  const hasSessions = r.totalSessions > 0
  /* 着色只在 ready 生效：加载/失败态的值是「…/—」，再叠红黄会把占位符读成结论 */
  const ready = vlBoardState.value === 'ready'
  const failTone = failureRateTone(r.systemFailureRate, r.failed)
  return [
    {
      label: '学习者',
      value: vlValue(String(r.profileCount)),
      title: '含测试账号'
    },
    {
      label: '在跑运行',
      value: vlValue(String(s.running)),
      /* 2026-12-08 走查：这一格和右边「自动运行名额 0/10」并排时会被读成矛盾
         （1 个在跑、并发却是 0）。两者是不同计数：这里是**当前真的在跑的会话数**
         （含人工手动发起的），并发名额只约束**自动运行**拉起的那些。写进 title，
         可见位仍只放数字，不加解释型长文。 */
      title: '当前真正在跑的会话数，含人工手动发起的。「自动运行名额」只统计系统自动推进的运行，两个数不一样是正常的'
    },
    {
      label: '自动运行名额',
      value: vlValue(`${c.used}/${c.limit}`),
      tone: ready && c.used >= c.limit ? 'warn' : '',
      title: c.used >= c.limit
        ? `自动运行名额已满（${c.used}/${c.limit}），排队 ${c.queued ?? 0} 个。空位后自动启动，排队期间不占模型调用`
        : `自动运行名额已用 ${c.used} 个，上限 ${c.limit}，排队 ${c.queued ?? 0} 个。只统计系统自动推进的运行，不含人工手动发起`
    },
    {
      /* 与虚拟学习者页 KPI 同源（都读 staleCount）：此前这里叫「无响应运行」、
         那边叫「无响应候选」，同一个数在两个页面两个名字，对账时读成两件事。
         统一取「无响应会话」——后端计的就是超阈值无写入的会话，
         「候选」只是回收入口的动作限定，不是另一个口径。 */
      label: '无响应会话',
      value: vlValue(String(r.staleCount)),
      title: '超过回收阈值仍未写入的会话，管理员暂停的不计入',
      tone: ready && r.staleCount > 0 ? 'warn' : ''
    },
    {
      /* 六格里唯一没有口径的一格（2026-12-12 走查）：屏上只有「38%」，读不出
         是今日完成率、已结束会话完成率，还是含在跑会话的全量完成率。 */
      label: '完成率',
      value: vlValue(hasSessions ? vlPct(r.completionRate) : '—'),
      title: hasSessions
        ? `已完成 ${r.completed} 条 ÷ 全部 ${r.totalSessions} 条虚拟会话（全量，不限今日；仍在跑/排队的会话也计入分母）`
        : '全部虚拟会话中已完成的比例；当前没有会话，所以不显示 0%'
    },
    {
      label: '系统失败率',
      value: vlValue(hasSessions ? vlPct(r.systemFailureRate) : '—'),
      tone: ready && hasSessions && failTone !== 'muted' ? failTone : '',
      /* 只写「人为终止不计入」时，17% 的分母仍要靠猜（是全部会话还是已结束会话） */
      title: hasSessions
        ? `系统/上游失败 ${r.failed} 条 ÷ 全部 ${r.totalSessions} 条虚拟会话；人为终止（${r.abandoned} 条）不计入`
        : '系统/上游失败 ÷ 全部虚拟会话；人为终止不计入。当前没有会话，所以不显示 0%'
    }
  ]
})
/** 失败重试：live 层 retryLiveVirtualStats 只重拉统计域，列表域失败时统计仍会立刻回到失败态，
    所以必须一并重拉列表（loadLiveData 会重跑失败过的域，成功的域走 TTL 缓存不重复请求） */
function retryVlBoard() {
  if (vlBoardState.value !== 'error') return
  void retryLiveVirtualStats()
  void loadLiveData()
}

const hasWrapupStats = computed(() => {
  const w = data.value?.wrapup;
  if (!w) return false;
  return w.summaryModel > 0 || w.summaryFallback > 0 || w.evaluationModel > 0 || w.evaluationAiFallback > 0 || w.evaluationFailed > 0;
});

/* 总结质量条件行：只在出现降级/失败时露头。
   2026-10-19：「N 次兜底」改「N 次降级总结」——同一件事（总结走的是非模型兜底路径）
   在教学会话列表挂的徽章就叫「降级总结」，概览这里换个词等于同屏两个叫法。 */
const wrapupIssue = computed(() => {
  const w = data.value?.wrapup;
  if (!w || !hasWrapupStats.value) return null;
  /* 两句都要带维度名（2026-12-05 口径走查）：实测这一行渲染成
     「最近 50 次课后总结：31 次降级总结 · 31 次失败」，两个 31 碰巧相等却是两件事——
     前者是总结走了兜底来源，后者是评估没生成，同一节课可能同时命中。原写法「N 次失败」
     挂在「课后总结」后面，读者只能理解成「总结失败」。 */
  const parts: string[] = [];
  if (w.summaryFallback > 0) parts.push(`${w.summaryFallback} 次总结为备用生成`);
  if (w.evaluationFailed > 0) parts.push(`${w.evaluationFailed} 次评估未生成`);
  if (!parts.length) return null;
  /* 2026-12-18 B-01：窗口名与「课后总结」口径已在闭环阶段 4「课后评估」卡出现，
     待处理事项行不再复读「最近 N 次课后总结：」；窗口保留在 title 里供悬停/读屏取用。 */
  const detailText = parts.join(' · ');
  return {
    tone: w.evaluationFailed > 0 ? 'bad' : 'warn',
    text: detailText,
    title: `最近 ${w.sampleSize} 次课后总结：${detailText}`,
  };
});

// 重试按钮：force 跳过 liveLoading 守卫保证点击必重拉
async function retryOverview() {
  const ok = await refreshOverviewTracked(true)
  if (ok) lastUpdated.value = nowHm()
  if (closureState.value !== 'ready') void loadClosure()
}
/** 完课量卡失败态的就地重试：不再依赖整页重试（整页重试只在 data 为空时出现）。 */
function retryClosure() { void loadClosure() }

/* 动态筛选：默认隐藏虚拟学习者与测试/审计账号。
   2026-12-05 口径走查：此前这里注释写「后端 excludeTest 已按此过滤」，但 overview/stats
   当时根本没有 excludeTest 参数，这个 ref 只驱动下面的事件流 isTestAccount 过滤，
   KPI 卡完全没受影响。现在 getStats / 教学会话 / 记忆复习都按同一 ref 取数，
   注释与实现才对得上。 */
const hideTestAccounts = overviewHideTest
/* KPI 目标：按稳定 key 匹配——只按展示名或数组下标都会在改文案/调顺序时静默跳错页。
   「今日」卡同时带上时间窗，「今日成功率」再带失败筛：卡面读的是今日失败 N 次，
   落地页要同口径，不能在今日全部调用里让人自己翻（2026-10-24 层级审计）。 */
type KpiJump = { scene: string; tab?: string; statusFilter?: string; timeRange?: string; query?: Record<string, string> }
const KPI_TARGETS: Record<string, KpiJump> = {
  todayCalls: { scene: 'execution-logs', timeRange: 'today' },
  todaySuccessRate: { scene: 'execution-logs', statusFilter: 'err', timeRange: 'today' },
  activeUsers: { scene: 'people' },
  todayCost: { scene: 'token-cost' }
}
/** 旧夹具/旧缓存可能没有 key：按展示名兜底，仍不退回数组下标 */
const KPI_TARGET_BY_LABEL: Record<string, KpiJump> = {
  今日调用: KPI_TARGETS.todayCalls,
  今日成功率: KPI_TARGETS.todaySuccessRate,
  用户活跃: KPI_TARGETS.activeUsers,
  今日课堂活跃: KPI_TARGETS.activeUsers,
  今日预估成本: KPI_TARGETS.todayCost
}
function jumpToKpi(k: KpiCard) {
  const t = (k.key ? KPI_TARGETS[k.key] : undefined) ?? KPI_TARGET_BY_LABEL[k.label] ?? { scene: 'execution-logs' }
  if (t.query) { openSceneWith(t.scene, t.query); return }
  jump(t.scene, t.tab, { statusFilter: t.statusFilter, timeRange: t.timeRange })
}

/* KPI 卡面副行 = 口径短语（随数据来，live.ts kpis.hint）；数值类（趋势 / 分解 / 对照 / foot）
   全部下沉到本 tooltip 长释——副行说「这个数怎么算」，tooltip 说「这一窗具体是多少」。
   （2026-10-19 用户走查：「目标对话 ｜ 累计完成 14 个」「用户活跃 ｜ 今日新增 0…」这类
   hint 在报另一个读数，不是口径；目标页由卡片点击直达，见 kpiTargets。） */
/**
 * 卡面副行（口径短语）：成功率在「今日没有调用」时值为「—」，副行若继续讲成功率怎么算，
 * 会被读成「监控坏了」。这种零分母的情况必须在卡面上直说（2026-11-01 外部评审三轮 P0）。
 */
function kpiHint(k: KpiCard): string {
  const rate = k.key === 'todaySuccessRate' || k.label === '今日成功率'
  if (rate && (k.value === '—' || k.value === '-')) return '今日 00:00 至今还没有调用，成功率没有可算的样本'
  return k.hint
}

function kpiJumpOf(k: KpiCard): KpiJump {
  return (k.key ? KPI_TARGETS[k.key] : undefined) ?? KPI_TARGET_BY_LABEL[k.label] ?? { scene: 'execution-logs' }
}
/** 卡面点击去向（2026-11-11 可用性）：可点 KPI 的 title / 读屏名要说出「点了去哪」 */
function kpiDestination(k: KpiCard): string {
  const scene = kpiJumpOf(k).scene
  if (scene === 'execution-logs') return '点击前往执行日志'
  if (scene === 'people') return '点击前往用户账号'
  if (scene === 'token-cost') return '点击前往成本分析'
  return ''
}
function kpiAria(k: KpiCard): string {
  const dest = kpiDestination(k)
  return `${k.label} ${k.value}${dest ? `，${dest}` : ''}`
}

function kpiTitle(k: KpiCard): string {
  const trend = k.trend ? `较昨日同时刻 ${k.trend.pct}` : ''
  /* foot 里的 baseNote（「较昨日同时刻」/「昨日同时刻无对照」）在有趋势数字时与 trend 重复，
     只在无趋势（无对照）时才由 foot 单独承载这条说明 */
  const foot = k.trend ? k.foot.replace(/(?:^| · )较昨日同时刻$/, '') : k.foot
  /* 双语义（2026-10-24 层级审计）：本卡是「调用成功率」，健康中心是系统检查清单；
     两处都带健康字样，不点明会被当成同一指标。 */
  const scope = k.key === 'todaySuccessRate' || k.label === '今日成功率'
    ? '本卡按当日调用统计，与健康中心的系统检查清单不是同一指标'
    : ''
  return [k.hint, k.note, trend, foot, scope, kpiDestination(k)].filter(Boolean).join(' · ')
}
function jump(scene: string, tab?: string, filters?: { statusFilter?: string; timeRange?: string }) {
  if (!scene) return
  intent.agentFilter = ''
  intent.statusFilter = filters?.statusFilter || ''
  intent.traceId = ''
  // 审核 #2（2026-10-06）：补清会话深链字段——上一次 drill-in 留下的 sessionId 会让
  // 执行日志页 immediate watch 命中即切「会话模式」并提示「会话 … 未找到」；
  // traceFocus 同源（与 store.clearInvestigation 及 jumpToFailures/jumpToFailedPaths 对齐）
  intent.sessionId = ''
  intent.traceFocus = false
  intent.errorCategory = ''
  intent.timeRange = filters?.timeRange || ''
  intent.tab = tab || ''
  intent.scene = scene
}

/* R5：失败归因/异常流 → 执行日志（带错误类别 + 状态 + 近 7 天时间窗筛选） */
function jumpToFailures(category: string) {
  intent.errorCategory = category || ''
  intent.statusFilter = category === 'provider_timeout' ? 'warn' : 'err'
  intent.timeRange = 'week'
  intent.agentFilter = ''
  intent.traceId = ''
  intent.sessionId = ''
  intent.scene = 'execution-logs'
}

/* 最近事件（原型 feed：时间列 + 标题/描述两行；坏/警事件可点进日志） */
const isTestAccount = (text: string) => {
  const email = String(text || '').replace(/^新用户注册：/, '');
  if (email.startsWith('virtual_') || email.endsWith('@test.local')) return true;
  return /^(audit_probe_|e2e_|ui_check|motion_review|qa_audit_)/.test(email);
};
const testFilteredFeed = computed(() => {
  const feed = data.value?.feed || [];
  return hideTestAccounts.value ? feed.filter((f) => !isTestAccount(f.text)) : feed;
});
/** 事件流视图：相邻同类失败折叠（2026-10-03 反馈「同类日志刷爆列表」）——
    同一分钟批量中止的 N 个 Skill 合并为「执行失败 ×N（同因）」，desc 列出来源；
    点击仍按首条失败类别跳日志。非坏消息/非同构文案原样透传（feedDesc 口径不变） */
interface FeedView { time: string; text: string; desc: string; tone: BriefData['feed'][number]['tone']; errorCategory?: string; count: number }
/* Skill 标签三件套必须在 feedRows 之前定义：feedRows / feedDesc 的取值函数里会调 skillLabelOf，
   而 computed 的 getter 在组件 setup 期间就会被求值——定义在文件末尾会触发
   TDZ「Cannot access 'skillLabelOf' before initialization」，整页白屏
   （2026-10-26 走查在浏览器 console 里抓到）。
   agentId 形如 "skill:goal-conversation"（agent_call_logs 口径），而 Skill 详情二级页与四个
   只读端点（effective-prompt / skill-model-configs / field-routings / prompt-lab-core）都按
   注册表裸 id 取数——直接透传前缀会让子视图全线 404/400/500、指标恒 0（FN8）。 */
const skillIdOf = (agentId: string) => String(agentId || '').replace(/^(?:skill|agent):/, '')
/**
 * 调用量行点击（2026-12-04 高分屏逐按钮验收）：
 * 榜单同时含 Skill（skill:xxx）与无 Skill 注册的 Agent（path-agent 等）。后者此前
 * 一律跳 Skill 详情，页面落「未找到该 Skill」并连打 3 个 404；这类行只由编排流程
 * 记录、没有可打开的详情。
 *
 * 2026-12-12 走查：判「有没有详情」不能只看 `skill:` 前缀——teaching-turn 这类
 * 「既是 Agent 又是 Skill」的调用方在 agent_call_logs 里记成裸 id，但它确实在
 * Skill 目录里、详情页可达（实测 /admin/overview?view=skill&id=teaching-turn 正常）。
 * 原实现让榜单第 1 名（674 次调用，页面最大的可下钻对象）独独点不动，只有悬停
 * 才说明「没有独立 Skill 详情」，与下面四行形成假 affordance。
 * 现在：带前缀 或 目录里登记过 → 可点；两者都不满足（path-agent 等纯编排 Agent）
 * 才保持不可点，避免 404。 */
const isSkillCaller = (agentId: string) => String(agentId || '').startsWith('skill:') || isKnownSkillId(agentId)
function openCaller(agentId: string) {
  if (!isSkillCaller(agentId)) return
  openSubPage('skill', skillIdOf(agentId))
}
/** 中文别名（目录 displayName）：只在它确实是别名（≠ id）时返回，供英文主行后括注。
    2026-10-25 用户「以英文为主」：总览此前只印中文名，与 Skills 列表 / 详情 hero 的英文身份两套读法。 */
const skillAliasOf = (agentId: string): string => {
  const id = skillIdOf(agentId)
  const alias = skillDisplayName(agentId)
  return alias && alias !== id ? alias : ''
}
const skillNameTitle = (agentId: string): string => {
  const id = skillIdOf(agentId)
  const alias = skillAliasOf(agentId)
  return alias ? `${id} · ${alias}` : id
}
/** 事件/待办文本里的 Skill 标签：英文 id 为主，别名存在时以「id · 别名」括注（2026-10-25） */
const skillLabelOf = (agentId: string): string => skillNameTitle(agentId)

const feedRows = computed<FeedView[]>(() => {
  const out: FeedView[] = [];
  for (const f of testFilteredFeed.value) {
    const last = out[out.length - 1];
    // 「执行失败：来源（类别）」解析：捕获 1=来源、2=类别（feedRows 折叠与 desc 兜底共用此口径）
    const m = /^执行失败：(.+)（(.+)）$/.exec(f.text);
    /* 来源名走英文 id（2026-10-25 用户「以英文为主」）：与 Skills 列表 / 详情 hero 同一身份口径；
       中文别名只在确实是别名时括注在后面，运营仍能对上「这个 id 是干嘛的」。括注里的类别保持原样 */
    const text = m ? `执行失败：${skillLabelOf(f.agentId || m[1])}（${m[2]}）` : f.text;
    if (f.tone === 'bad' && m && last && last.tone === 'bad' && last.count > 0 && last.text.startsWith('执行失败：') && last.desc.startsWith('Skill · ')) {
      // 同构坏消息追加来源（desc 形如「Skill · a、b」）；首条 desc 的单名改组名
      last.count += 1;
      // 来源名：agentId 优先；缺源时 live.ts 在标题里写「未知节点」占位，该占位不进来源清单
      const rawName = f.agentId || (m[1] !== '未知节点' ? m[1] : '');
      const name = rawName ? skillLabelOf(rawName) : '';
      if (name && !last.desc.includes(name)) last.desc = `${last.desc}、${name}`;
      continue;
    }
    out.push({ time: f.time, text, desc: feedDesc(f), tone: f.tone, errorCategory: f.errorCategory, count: 1 });
  }
  return out.slice(0, 12);
});
function feedDesc(f: BriefData['feed'][number]): string {
  if (f.agentId) return `Skill · ${skillLabelOf(f.agentId)}`
  // 失败类别不再回填副行（2026-10-04 全站评审 P3）：标题括注「（调用方中止）」已把类别说了一次，
  // 副行「失败类别 · 调用方中止」属同屏双写——类别只在标题出现一次；副行回退可点提示
  return ''
}
/** 事件副行是否还有增量：标题（如「执行失败：路径规划（…）」）已经写出 Skill 名时，
 *  副行「Skill · 路径规划」是逐字复读，不渲染；折叠成多条来源时（「a、b」）仍保留。 */
function showFeedDesc(f: { text: string; desc: string }): boolean {
  if (!f.desc) return false
  const source = f.desc.replace(/^Skill · /, '').trim()
  return !source || !f.text.includes(source)
}
/** 折叠后的 Skill 清单可长达十余个：卡面只留前 2 个 + 「等 N 个 Skill」，
 *  完整清单仍在行 title（feedTitle 用原 desc）里可读。 */
function feedDescShown(f: { desc: string }): string {
  const prefix = 'Skill · '
  if (!f.desc.startsWith(prefix)) return f.desc
  const names = f.desc.slice(prefix.length).split('、').map((s) => s.trim()).filter(Boolean)
  if (names.length <= 2) return f.desc
  return `${prefix}${names.slice(0, 2).join('、')} 等 ${names.length} 个 Skill`
}
function feedJump(f: { tone: string; errorCategory?: string }) {
  if (f.tone !== 'bad' && f.tone !== 'warn') return
  jumpToFailures(f.errorCategory || '')
}
/** 悬浮看全文（评审 2026-10-10）：标题/副行截断后原文进 title；
 *  可点行保留「点击查看日志」提示，缀在原文之后 */
function feedTitle(f: { text: string; desc: string; tone: string }) {
  const full = f.desc ? `${f.text} ${f.desc}` : f.text
  return full
}

/* 底部渐隐只在「确有下文被裁」时挂（审核 #0，2026-10-06）：
   此前 mask-image 无条件写在 .feed--capped 上，≤4 条（元素高 <236px）时末条下缘
   照样被 22px 渐隐淡掉——把「下面还有」画在没有下文的地方。改为渲染后量 scrollHeight
   与 clientHeight 判定溢出，只在 overflow 类下挂 mask；窗口尺寸/条数变化时复测。 */
const feedRef = ref<HTMLElement | null>(null)
const feedOverflow = ref(false)
function measureFeedOverflow() {
  const el = feedRef.value
  feedOverflow.value = !!el && el.scrollHeight > el.clientHeight + 1
}
let feedRo: ResizeObserver | null = null
watch(feedRef, (el) => {
  feedRo?.disconnect()
  feedRo = null
  if (!el || typeof ResizeObserver === 'undefined') return
  feedRo = new ResizeObserver(() => measureFeedOverflow())
  feedRo.observe(el)
  measureFeedOverflow()
})
watch(feedRows, () => { void nextTick(measureFeedOverflow) })

/* 待处理事项（原型 Row B 第二卡）：与状态条同源，不另起口径。 */
const topMaxCalls = computed(() => Math.max(1, ...(data.value?.topSkills || []).map((s) => Number(s.calls) || 0)));
/** 失败率 = failed / calls；无调用不给率（—），不拿 0 冒充 */
function skillFailRateNum(s: { calls: number; failed: number }): number {
  const calls = Number(s.calls) || 0;
  if (calls <= 0) return 0;
  return ((Number(s.failed) || 0) / calls) * 100;
}
function skillFailRate(s: { calls: number; failed: number }): string {
  if (!Number(s.calls) || !Number(s.failed)) return '—';
  return formatPct(skillFailRateNum(s));
}
/** Top5 堆叠条：总长以榜首调用量为分母（下限 4% 保证末名可见），
    其中失败段占该行调用数的比例；剩余部分为成功蓝。 */
function topBarWidths(s: { calls: number; failed: number }) {
  const calls = Number(s.calls) || 0;
  const failed = Math.min(calls, Number(s.failed) || 0);
  const totalPct = calls > 0
    ? Math.max((calls / (topMaxCalls.value || 1)) * 100, 4)
    : 0;
  const failedPct = calls > 0 ? (failed / calls) * totalPct : 0;
  return { success: `${totalPct - failedPct}%`, failed: `${failedPct}%` };
}
const topSkillsBasisNote = computed(() => buildTopSkillsBasisNote(data.value?.usage));
/** Top5 行 agentId 形如 "skill:goal-conversation"（agent_call_logs 口径）；Skill 详情二级页
    与四个只读端点（effective-prompt / skill-model-configs / field-routings / prompt-lab-core）
    都按注册表裸 id 取数——直接透传前缀会让子视图全线 404/400/500、指标恒 0（FN8）。
    定义位置见文件上方「Skill 标签三件套」：必须早于 feedRows（TDZ）。 */

interface TodoItem { key: string; text: string; main: string; tone: Tone; actLabel: string; action: () => void; title?: string }
/** 全量近 7 天失败数（按 Skill，与 Top 5 卡同一份聚合）。
    待办清单本身来自 live.ts 的「最近 200 条调用」采样，采样数不能加「近 7 天」的标签：
    同一 Skill 在同屏 Top 5 里是 7 次、在待办里是 1 次（2026-11-02 评审 R1）。
    这里只认全量聚合里的读数；不在聚合里（Top 5 按调用量截断）的 Skill 不给数。 */
const failingTopSkillCount = computed(
  () => (data.value?.topSkills || []).filter((s) => Number(s.failed) > 0).length
);
const todoItems = computed<TodoItem[]>(() => {
  const items: TodoItem[] = [];

  /* 1) 失败排查（最高信号）：把「今日失败 / 近 7 天失败 / 多 Skill 失败」合成一条，
     红/琥珀由「今天是否仍在发生」决定，动作直达执行日志失败视图。 */
  if (failed7d.value > 0 || todayFailed.value > 0) {
    const item = buildFailureTodo({
      todayFailed: todayFailed.value, failed7d: failed7d.value, logFailed7d: logFailed7d.value,
      aborted7d: aborted7d.value, upstreamFailed7d: upstreamFailed7d.value, rawFailed7d: rawFailed7d.value,
      failingTopSkillCount: failingTopSkillCount.value,
      onToday: investigateTodayFailures, onJump: () => jumpToFailures(''),
    });
    if (item) items.push(item);
  }

  /* 2) 运行与健康：健康检查异常与仿真系统失败率同属「系统是否稳」，合成一条。
     两处都有时优先去健康中心（检查清单能定位到具体项）。 */
  let healthPart = '';
  let healthHasError = false;
  if (healthState.value === 'error') {
    healthPart = '健康检查读数不可用';
  } else if (healthState.value === 'ready' && healthCheck.value) {
    const hc = healthCheck.value;
    const bits: string[] = [];
    if (hc.error > 0) { bits.push(`${hc.error} 项异常`); healthHasError = true; }
    if (hc.warn > 0) bits.push(`${hc.warn} 项需关注`);
    if (bits.length) healthPart = `健康检查 ${bits.join('、')}`;
  }
  const simPart = !liveVirtualStatsError.value && (simTone.value === 'bad' || simTone.value === 'warn')
    ? (runStats.value.systemFailureRate >= 20
      ? `仿真系统失败率 ${runStats.value.systemFailureRate}%`
      : simHeadline.value)
    : '';
  if (healthPart || simPart) {
    const text = [healthPart, simPart].filter(Boolean).join(' · ');
    const tone: Tone = healthHasError || simTone.value === 'bad' ? 'bad' : 'warn';
    items.push({
      key: 'health-run',
      text,
      main: text,
      title: simPart
        ? `${simTitle.value}${healthPart ? ` · 健康检查：${healthPart}` : ''}`
        : `含「异常」与「需关注」两档，与健康中心「检查异常」同一统计方式，共 ${(healthCheck.value?.error ?? 0) + (healthCheck.value?.warn ?? 0)} 项`,
      tone,
      actLabel: healthPart ? '健康中心' : '虚拟学习者',
      action: () => jump(healthPart ? 'health-center' : 'virtual-learners'),
    });
  }

  /* 3) 课后总结质量：降级 / 评估失败，动作落到教学会话的降级筛选。 */
  const w = wrapupIssue.value;
  if (w) {
    items.push({
      key: 'wrapup',
      text: w.text,
      main: w.text,
      title: w.title,
      tone: w.tone as Tone,
      actLabel: '教学会话',
      action: () => openSceneWith('teaching-sessions', {
        wrap: w.tone === 'bad' ? 'eval-failed' : 'degraded',
      }),
    });
  }

  /* 高信噪比：最多 3 条（失败 / 运行健康 / 总结质量），不再把同一件事拆成五行。 */
  return items.slice(0, 3);
});

/* R6：10s 自动刷新（setTimeout 链 + 并发守卫 + 指数退避 10s→60s + 熔断停止）。
   P2「更新于」假新鲜修复：只有确认拉到新数据才更新时间戳（数据截至 = 真实数据时刻）。 */
const lastUpdated = ref('')
const overviewStale = ref(false)
/** 熔断标记：连续失败停止轮询后必须如实告知（headSub 不再宣称「自动刷新中」） */
const autoRefreshStopped = ref(false)
/* 「数据截至」用后端数据的生成时刻与应用时区，不能用浏览器墙钟与后端小时桶并排。 */
const nowHm = () => appClockLabel({ generatedAt: data.value?.generatedAt, timeZone: data.value?.timeZone })
async function refreshOverviewTracked(force = false): Promise<boolean> {
  const before = liveOverviewFull.value
  try {
    await refreshLiveOverview(force)
  } catch {
    /* live.ts 内部已吞错，理论不可达；兜底按未刷新处理 */
  }
  if (liveOverviewFull.value !== before) {
    overviewStale.value = false
    // 本轮真实拉到数据 → KPI 数值落定（A1-2：落定前显「—」，不渲 0/旧值）
    kpisSettled.value = true
    return true
  }
  if (liveRefreshing.value || liveLoading.value) return false
  overviewStale.value = true
  return false
}
const { start: startAutoRefresh, stop: stopAutoRefresh } = useSafePolling(
  async () => {
    const ok = await refreshOverviewTracked()
    if (ok) lastUpdated.value = nowHm()
  },
  {
    interval: 30000,
    maxBackoff: 60000,
    circuitBreakerThreshold: 5,
    skipWhenHidden: true,
    onError: (_e, n) => {
      console.warn(`[Overview] auto-refresh failed (${n}/5 consecutive)`)
    },
    onCircuitBroken: (n) => {
      autoRefreshStopped.value = true
      console.error(`[Overview] auto-refresh stopped after ${n} consecutive failures — backend may be down`)
    },
  }
)
onMounted(() => {
  void loadHealth()
  void loadLoopExtras()
  // #105 完课量拆分：低频进页口径（累计值，同闭环两环的「进页拉一次」节奏，不进 10s 轮询）
  void loadClosure()
  // 数据截至不预设挂载时刻：轮询首轮（immediate）成功拉到数据后由回调打点
  startAutoRefresh()
  /* 2026-12-03 走查 P2-10：boot 的后台域还没全部返回时，上一行的立即轮询会被 liveLoading
     守卫整次丢弃（live.ts refreshLiveOverview）。闭环 / Skill 用量吃 boot 快照照常出数，
     KPI 卡却要干等下一轮轮询（30s）。boot 加载一结束就补刷一次——落定口径不变，
     仍然只认本次挂载内完成的刷新，不拿 boot 旧值 / 冷启动 0 上卡。 */
  if (liveLoading.value) {
    const stopWaiting = watch(liveLoading, (loading) => {
      if (loading) return
      stopWaiting()
      void refreshOverviewTracked().then((ok) => { if (ok) lastUpdated.value = nowHm() })
    })
    onBeforeUnmount(stopWaiting)
  }
})
watch(dataSource, () => {
  lastUpdated.value = nowHm()
  startAutoRefresh()
})
onBeforeUnmount(() => { feedRo?.disconnect(); feedRo = null })
</script>

<style scoped>
/* =====================================================================
   总览页 = newui「UI-分支优化设计」renderOverview 的逐类复刻。
   类名与原型一一对应（card/kpi/feed/ranklist/loop）；柱图已收敛到全站统一
   OvBars 组件（2026-10-02 P1#2，手写 .barchart 退役）。
   色与圆角全走 --mk-* token（数值与原型 --brand/--r-* 同源）。
   全局原语已覆盖的：页头（MkPageHead=pagehead）、状态条（mk-status=statusbar）、
   按钮（mk-btn=btn）。原型 row3 第三卡「学习状态分布」至今不落（后端仍无学习状态聚合，
   用户拍板不做顶替卡）；2026-10-19 用户要求 row3 出三栏并「做一个虚拟学习者的在这里」，
   第三卡改为虚拟学习者看板（真读数，非顶替分布图）。
   ===================================================================== */

/* ---- 页头刷新注记（熔断态=可点恢复钮，旧数据=琥珀告警，正常=faint）---- */
.ov-refresh-note { flex: none; align-self: center; color: var(--mk-faint); font-size: var(--mk-fs-micro); }
.ov-refresh-note--warn { color: var(--mk-amber); font-weight: 600; }
/* 熔断恢复钮：复用注记形态（文字钮），下划线点出可点性 */
.ov-refresh-note--action {
  padding: 0;
  border: 0;
  background: none;
  font: inherit;
  font-size: var(--mk-fs-micro);
  cursor: pointer;
  text-decoration: underline;
  text-underline-offset: 2px;
}
.ov-refresh-note--action:disabled { cursor: default; opacity: 0.6; }

/* ---- 页根 grid 行轨按内容定尺（密度优化 2026-10-03）----
   .mk-page 的 auto 行轨在本页会把含两行内容的块压到 min-height（实测第二行溢出被裁）。
   归因：auto 行轨按「最小贡献」定尺，嵌套 flex 内容的 max-content 未参与。
   内容型行轨一律 max-content（同编排图步骤卡判例）。仅本页生效，不动共享 .mk-page。 */
.mk-page { grid-auto-rows: max-content; }

/* ---- KPI：壳走共享 .mk-kpi-grid + MkKpi（2026-10-06 审核 #1/#2）----
   原页内 .kpigrid/.card--kpi/.kpi* 自搓家族退役：暗色卡片描边误用 --mk-line（1.36:1）、
   可点 KPI 缺 :active、role=button 只绑 Enter。现由共享原语承担（MkKpi clickable=真 button）。 */

/* ---- 卡片体（共享 .mk-card 无 .mk-card__body 原语，衬距用本页局部类，SessionCockpit 同判例）----
   历史：16 → 18（评审 2026-10-10「整体过度紧凑」）。2026-12-03 为锁一屏收回 14，见下。 */
/* 2026-12-03：总览要锁进一屏。底部 48px 是长页滚动到底的呼吸位，本页内容已满高，
   留 20px 即可（与 fill 页同一 token）；卡片体同步 18 → 14，三行各收 12px。 */
.ov-page { padding-bottom: var(--mk-page-pad-b-fill); }
.ov-onboard__head-id { display: flex; align-items: center; gap: var(--wf-space-2); flex-wrap: wrap; }
.ov-onboard__dismiss { font-size: var(--mk-fs-micro); color: var(--mk-muted); }
.ov-onboard__body { padding: 14px; display: grid; gap: var(--wf-space-3); }
/* .ov-onboard__sub 已随引导卡副句删除（2026-12-09 文案降噪） */
.ov-onboard__steps {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--wf-space-3);
}
.ov-onboard__step {
  display: grid;
  gap: var(--wf-space-2);
  align-content: start;
  padding: 12px;
  border: 1px solid var(--mk-line);
}
.ov-onboard__step--done {
  border-color: color-mix(in srgb, var(--mk-green) 35%, var(--mk-line));
}
.ov-onboard__step-top { display: flex; align-items: center; justify-content: space-between; gap: var(--wf-space-2); }
.ov-onboard__step-title { font-size: var(--mk-fs-body); font-weight: 600; color: var(--mk-ink); }
.ov-onboard__step-desc { margin: 0; font-size: var(--mk-fs-micro); color: var(--mk-muted); line-height: 1.5; }
.ov-onboard__step-acts { display: flex; align-items: center; gap: var(--wf-space-2); margin-top: 2px; }
@media (max-width: 960px) {
  .ov-onboard__steps { grid-template-columns: minmax(0, 1fr); }
}
.ov-card__body { padding: 14px; }
/* 卡内 0 行空态（2026-10-24 用户「最近事件设计有问题」）：卡体转 flex 列，空态吃掉剩余高度并居中——
   此前「暂无动态」这类小字被 flex:1 的列表容器顶到卡底，卡头之下两百多像素空白。
   同页三张卡（调用量 Top 5 / 待处理事项 / 最近事件）同一形态，不再一处一样。 */
.ov-card--rank .ov-card__body,
.ov-card--todo .ov-card__body,
.ov-card--chart .ov-card__body,
.ov-card--feed .ov-card__body { display: flex; flex-direction: column; }
.ov-card__empty { flex: 1; place-content: center; }
/* 稀疏活跃窗口的一行读数（7 天只有 1 天有值时不画柱图）：数字与单位同行、垂直居中 */
/* 图表上方周活结论：数字深黑、标签浅灰；与柱图同一 tabular 数字基线 */
.ov-active-summary {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 4px var(--wf-space-2);
  padding: 0 0 8px;
  font-size: var(--mk-fs-micro);
  color: var(--mk-faint);
}
.ov-active-summary b {
  color: var(--mk-ink);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.ov-active-summary__dot { color: var(--mk-line); }
.ov-active-line {
  flex: 1;
  display: flex;
  align-items: baseline;
  justify-content: center;
  gap: var(--wf-space-2);
}
.ov-active-line__num {
  font-size: var(--mk-fs-metric);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  color: var(--mk-ink);
}
.ov-active-line__meta { font-size: var(--mk-fs-micro); color: var(--mk-muted); }
/* 完课量失败态的重试：挂在 MkKpi 默认 slot 内，与读数同位对齐 */
.ov-closure__retry { justify-self: start; font-size: var(--mk-fs-micro); }

/* ---- 胶囊（原型 .pill：卡头 tools 徽标）---- */.pill {
  display: inline-flex; align-items: center; gap: 5px;
  padding: 2px 9px; border-radius: var(--wf-radius-sm);
  font-size: var(--mk-fs-micro); font-weight: 600;
  border: 1px solid transparent; white-space: nowrap;
}

/* ---- 闭环条（原型 .loop）---- */
/* 10px 与 22px 箭头元件的线段/三角几何绑定：这里只改 gap 会让连接线两端脱开，
   要收敛需连同 .loop__arrow 一起重画，暂保留。 */
.loop { display: flex; align-items: stretch; gap: 10px; overflow-x: auto; padding: 2px 0; }
/* 流程指向增强（评审 2026-10-10「箭头微弱」）：文字箭头 → 线段 + 实心三角，
   线贯通两卡间隙、颜色提到 muted 级，指向性一眼可读 */
.loop__arrow { position: relative; width: 22px; flex: none; }
.loop__arrow::before {
  content: '';
  position: absolute; left: 3px; right: 8px; top: 50%;
  height: 2px; margin-top: -1px;
  background: color-mix(in srgb, var(--mk-muted) 60%, transparent);
}
.loop__arrow::after {
  content: '';
  position: absolute; right: 2px; top: 50%;
  transform: translateY(-50%);
  border-left: 7px solid color-mix(in srgb, var(--mk-muted) 60%, transparent);
  border-top: 4px solid transparent;
  border-bottom: 4px solid transparent;
}
.loop__step {
  position: relative;
  overflow: hidden;
  flex: 1 1 0; min-width: 138px; display: grid; gap: var(--wf-space-1);
  padding: 7px 12px; border: 1px solid var(--mk-line);
  /* 白底细线框定界；正常阶段不再用绿色左条，异常阶段才由 --alert 单独亮琥珀细条。 */
  /* P2：五环可点穿（携 intent 深链跳目标页），交互 affordance 与 .card--kpi 同语言 */
  cursor: pointer;
  transition: border-color 0.12s var(--wf-ease-out), background 0.12s var(--wf-ease-out);
}
/* 可点线索：悬停只换边框与底色（全站判例，不做位移）。
   阶段卡不挂行尾箭头：卡间连线已经表达「下一环」，卡内再画一个同向箭头是重复（2026-11-02 评审 R4） */
.loop__step:hover { border-color: color-mix(in srgb, var(--mk-blue) 50%, transparent); background: var(--mk-btn-hover-bg); }
.loop__step:active { transform: scale(0.98); }
.loop__step:focus-visible { outline: 2px solid var(--mk-blue); outline-offset: 2px; }
/* 异常左条：容器 overflow:hidden + 左侧 3px 伪元素，两端保持平直。 */
.loop__step--alert {
  border-color: var(--mk-line);
}
.loop__step--alert::before {
  content: '';
  position: absolute;
  top: 0;
  bottom: 0;
  left: 0;
  width: 3px;
  background: var(--mk-amber);
}
/* 阶段号是人话标签（「阶段 1」），不与等宽字体混排 */
.loop__no { font-size: var(--mk-fs-micro); color: var(--mk-muted); }
html[data-theme='dark'] .loop__step--alert .loop__no { color: var(--mk-amber); }
.loop__name { font-weight: 700; font-size: var(--mk-fs-emphasis); color: var(--mk-ink); }
.loop__val { font-variant-numeric: tabular-nums; font-weight: 700; color: var(--mk-ink); word-break: keep-all; }
/* 指标行 = 数值 + 失败徽章（错误内联，2026-10-03）：徽章可点，需手型与文字对齐。
   6px 是「读数 + 失败徽章」的粘连档：改 8 会把徽章从读数上拆开，改 4 又会让徽章贴字，
   与 4/8 阶梯的页级收敛分开处理。 */
.loop__valrow { display: flex; align-items: center; gap: 6px; min-width: 0; flex-wrap: wrap; }
.loop__fail { cursor: pointer; font-family: inherit; }
/* 触控热区（2026-12-03 多分辨率走查 P2-3）：失败 / 重试徽章是跳转入口，手机上只有 21px 高。
   徽章是带底色的胶囊，直接补内边距会把胶囊画高——改用一层透明覆盖层把命中盒撑到 37px，
   胶囊外观与行高都不动。 */
@media (hover: none), (pointer: coarse), (max-width: 1024px) {
  .loop__fail { position: relative; }
  .loop__fail::before {
    content: '';
    position: absolute;
    inset: calc(-1 * var(--mk-space-2)) 0;
  }
}
/* 对比度（#0）：暗色 --mk-red-bg 是 14% 半透明红，红字压在本页 .loop__step--alert 的
   半透明琥珀底上合成 3.49:1（<小字 AA 4.5）。徽章自铺不透明底板：暗色取 --mk-surface-2
   （不透明 #27282c，红字实测 ≈5.3:1），亮色档本已达标、不动。
   不用 color-mix：Chromium 把 color-mix 结果序列化为 color(srgb …)，渲染层审计
   （scripts/v4-ui-audit.mjs）的取色器只认 rgb()/rgba()，会跳过本元素底板、继续向上
   合成到琥珀底（误报 4.26:1）。不透明 token 的 computed 值即 rgb()，可被如实量到。 */
html[data-theme='dark'] .loop__fail { background: var(--mk-surface-2); }

/* ---- Row A：图（1.6fr）+ 事件（1fr）----
   等高（2026-10-03 用户指出左右卡底边错位 69px）：撤 align-items:start，
   两卡由 grid 拉齐到同一行高；差值给柱图消化（ov-card--chart 的卡体转 flex 列，
   OvBars 自带 flex:1 自适应长高），不再留中空。
   gap 16 → 18（评审 2026-10-10「过度紧凑」） */
/* 2026-12-02：底栏按决策优先级反转为「38% 活跃图 : 62% 最近事件」——
   事件流是排查入口，给更宽的可读区；图仍保留 7 天趋势。 */
.row2 { display: grid; grid-template-columns: minmax(0, 38fr) minmax(0, 62fr); gap: 18px; align-items: stretch; }
/* 图卡也转 flex 列（补齐 2026-10-03「差值给柱图消化」的缺失一环）：.mk-card 原语是块布局，
   grid 拉高卡壳后卡体不跟随——事件卡（feed 两行折行后自然更高）把整行撑高时，
   柱图下方漏出大片卡片底空白（2026-10-10 实拍）。卡体 flex:1 后 OvBars 自身 flex:1 才有母高可撑 */
.mk-card.ov-card--chart { display: flex; flex-direction: column; }
.ov-card--chart .ov-card__body { flex: 1; min-height: 0; display: flex; flex-direction: column; }

/* 最近事件卡（评审 2026-10-10「右侧大段留白」）：卡体转 flex 列，feed 撑满剩余高度
   （行高随柱图列拉齐），不再被 236px 定高吊在半空 */
.mk-card.ov-card--feed { display: flex; flex-direction: column; }
.ov-card--feed .ov-card__body { flex: 1; min-height: 0; display: flex; flex-direction: column; }

/* 最近事件（原型 .feed--capped：时间列 + 标题/描述，限高滚动）。
   底部 22px 渐隐（mask）提示「下面还有」：内滚区边界落在条目中间时会把最后可见条的
   副标题切半行，不加暗示会被读成「内容坏了」（裸评审 2026-10-03）。浅/深色均走 alpha 遮罩。
   审核 #0（2026-10-06）：mask 只在确有溢出（scrollHeight > clientHeight，见 feedOverflow）
   时挂——条目不足一屏时渐隐会画在没有下文的地方。
   评审 2026-10-10：max-height 236 撤——改 flex 撑满所在卡（与柱图等高），
   限高转由 min-height:0 + overflow 承担。 */
.feed--capped {
  flex: 1;
  min-height: 0;
  display: grid; gap: 2px; overflow-y: auto; overscroll-behavior: contain;
  align-content: start;
}
.feed--capped--overflow {
  -webkit-mask-image: linear-gradient(180deg, black calc(100% - 22px), transparent);
  mask-image: linear-gradient(180deg, black calc(100% - 22px), transparent);
}
.feedrow { display: flex; gap: var(--wf-space-2); padding: 11px 0; border-bottom: 1px solid var(--mk-line); }
.feedrow:last-child { border-bottom: 0; }
.feedrow--bad .t { color: var(--mk-red); }
.feedrow--link { cursor: pointer; border-radius: var(--wf-radius-sm); transition: background var(--wf-duration-fast) var(--wf-ease-out); }
.feedrow--link:hover { background: var(--mk-btn-hover-bg); }
.feedrow__time {
  /* 68px + nowrap：「17 小时前」在 62px 里会被硬折成两行（2026-12-03 走查）。 */
  width: 68px; flex: none; color: var(--mk-faint);
  font-size: var(--mk-fs-micro);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.feedrow__grow { min-width: 0; display: grid; gap: 2px; align-content: start; }
/* 可点行行尾出口（与「待处理事项」的轻链同一语言）：失败行点进去是执行日志 */
.feedrow__act {
  margin-left: auto; align-self: center; flex: none;
  color: var(--mk-blue-text); font-size: var(--mk-fs-micro); font-weight: 700;
  white-space: nowrap;
}
.feedrow__grow .t {
  font-size: var(--mk-fs-micro); font-weight: 600; color: var(--mk-ink);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
/* 副行两行截断（评审 2026-10-10「强行截断/省略号重叠」）：长 skill 名折两行而非硬切一行，
   原文始终在行 title 里悬浮可读 */
.feedrow__grow .d {
  color: var(--mk-muted); font-size: var(--mk-fs-micro);
  display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2;
  overflow: hidden;
  overflow-wrap: anywhere;
}

/* ---- Row B：三小卡（gap 同页级 18，评审 2026-10-10 呼吸感）----
   2026-12-02：不再三卡等分。虚拟学习者卡 6 项里有 4 项长期为 0，占 1/3 宽只会放大空读数；
   收窄到 ~22–25%，前两张动作卡各 ~38%。 */
.row3 {
  display: grid;
  grid-template-columns: minmax(0, 1.4fr) minmax(0, 1.4fr) minmax(240px, 0.8fr);
  gap: 18px;
}
/* Row B 第三卡（虚拟学习者看板，2026-10-19）：
   本卡内容天然比另两卡矮（它们各是 5 行清单），三卡等高下会漏出半张卡的空底——
   卡体转 flex 列，读数条 flex:1 吃满剩余高度（另两卡同款的「差值给内容消化」做法）。 */
.mk-card.ov-card--vl { display: flex; flex-direction: column; }
.ov-card--vl .ov-card__body { flex: 1; min-height: 0; display: flex; flex-direction: column; gap: var(--wf-space-3); }
/* 容器规则同样带 `.mk-card.ov-card--vl` 前缀：MkStatStrip 的 `.mk-stat-strip--grid`
   与本类同特异性（0,1,0），谁后注入谁生效；提权后列数/行高/零间隙不受组件文件顺序影响。 */
.mk-card.ov-card--vl .ov-vl__strip {
  flex: 1; min-height: 0;
  /* 2026-10-22 用户「布局重新设计」：六格 3×2 大字块在同排三卡里显得空，改为两列。
     2026-11-29 走查：键值行（标签左 / 数值右）在 509px 卡内把数值顶到格右，
     第一列数字与第二列标签只隔 18px，扫视容易串行——回到「上标签、下数字」的 2×3 网格，
     行列分隔沿用本卡自己的线，3 列媒体查询保留。 */
  grid-template-columns: repeat(2, minmax(0, 1fr));
  grid-auto-rows: minmax(44px, 1fr);
  gap: 0;
}
/* 六格读数按 1px 线分区：列间一条竖线、行间一条横线，首列/首行去线，不再铺灰底子块。
   前缀带上 `.mk-card.ov-card--vl .ov-vl__strip.mk-stat-strip--grid`，特异性高于
   MkStatStrip 自带的 `.mk-stat-strip--grid .mk-stat` 与它的
   `:first-child / :last-child` 变体——否则首格左内衬仍是 16px、末格右缘会多出一条竖线。 */
.mk-card.ov-card--vl .ov-vl__strip.mk-stat-strip--grid :deep(.mk-stat) {
  display: grid;
  gap: 2px;
  align-content: center;
  justify-items: start;
  padding: 6px 10px;
  border: 0;
  border-left: 1px solid var(--mk-line);
  border-top: 1px solid var(--mk-line);
}
/* 两列：奇数为首列，前两项为首行 */
.mk-card.ov-card--vl .ov-vl__strip.mk-stat-strip--grid :deep(.mk-stat:nth-child(odd)) { border-left: 0; }
.mk-card.ov-card--vl .ov-vl__strip.mk-stat-strip--grid :deep(.mk-stat:nth-child(-n+2)) { border-top: 0; }
.ov-vl__strip :deep(.mk-stat__label) { font-size: var(--mk-fs-micro); color: var(--mk-muted); }
.ov-vl__strip :deep(.mk-stat__value) { font-size: max(16px, var(--mk-fs-body)); white-space: nowrap; }
/* 4K：卡宽 ≈1100，两列会让标签与数值隔 500px；改三列两行，仍保持键值行形态 */
@media (min-width: 3300px) {
  .mk-card.ov-card--vl .ov-vl__strip { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  /* 三列：3n+1 为首列，前三项为首行 */
  .mk-card.ov-card--vl .ov-vl__strip.mk-stat-strip--grid :deep(.mk-stat:nth-child(odd)) { border-left: 1px solid var(--mk-line); }
  .mk-card.ov-card--vl .ov-vl__strip.mk-stat-strip--grid :deep(.mk-stat:nth-child(3n+1)) { border-left: 0; }
  .mk-card.ov-card--vl .ov-vl__strip.mk-stat-strip--grid :deep(.mk-stat:nth-child(-n+3)) { border-top: 0; }
}
/* 卡底一行状态：加载中/失败/当日读数三态同占位，不因状态不同让卡高抖动 */
.ov-vl__state {
  margin: 0; display: flex; gap: var(--wf-space-2); align-items: baseline;
  font-size: var(--mk-fs-micro); color: var(--mk-faint);
}
.ov-vl__state--bad { color: var(--mk-red); }
/* 轨道必须钳在容器宽（minmax(0,1fr)）：grid auto 列按 max-content 定尺，
   长 skill 名会把行撑出卡片右缘（1280 实测溢出 28px），行内 ellipsis 也永不生效 */
.ranklist { display: grid; gap: 2px; grid-template-columns: minmax(0, 1fr); }
/* 待处理事项：与左卡等高时把 4 行均分卡高，避免底部堆一块空白 */
.mk-card.ov-card--todo { display: flex; flex-direction: column; }
.ov-card--todo .ov-card__body { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.ov-card--todo .ranklist { flex: 1; display: flex; flex-direction: column; gap: 0; justify-content: space-evenly; }
/* 2026-12-02：待办从五行收敛到最多三行后，不再让每行均分卡高——
   三行各撑 150px 会把「同一件事」拉成一整屏，行距也失去清单感。
   2026-12-03：三行顶对齐会在卡底留下百余像素白洞；改为在卡体高度内均匀分布，
   行本身仍按内容高（约 38px），只把剩余空间摊到行间。 */
/* 2026-12-03：行高收到 38px。三列单行后内容更矮，min-height 保住清单节奏；
   5 行清单不再把整页顶出首屏。 */
.rankrow { display: flex; align-items: center; gap: var(--wf-space-2); min-height: 38px; padding: 4px 0; border-bottom: 1px solid var(--mk-line); box-sizing: border-box; }
.rankrow:last-child { border-bottom: 0; }
/* 列头行（评审 2026-10-10）：调用/失败拆列后补表头，列语义一眼可读。
   列头复用数据列的定宽类（calls/failed）保证像素级对齐，仅覆字色 */
.rankrow--head { min-height: 0; padding: 0 0 6px; border-bottom: 0; }
.rankrow--head .rankrow__grow { color: var(--mk-faint); }
.rankrow--head .rankrow__val--col { color: var(--mk-faint); font-weight: 600; }
.rankrow__idx { width: 20px; flex: none; color: var(--mk-faint); font-size: var(--mk-fs-micro); font-variant-numeric: tabular-nums; }
.rankrow__grow {
  /* 2026-12-02：名称列固定 200px（可缩到 96px）——所有行的进度条从同一条竖线起跑，
     才能横向比较梯队；名称与条之间只隔 10px，不再出现短名后面拖一大段空白。
     剩余宽度全部给进度条（最长 280px）。 */
  flex: 0 1 220px; min-width: 140px; font-size: var(--mk-fs-micro); color: var(--mk-muted);
  /* R21：Top5 名称/对账不再截断——允许在词边界/长标识符内换行，长 id 完整可读。 */
  overflow: visible; text-overflow: clip; white-space: normal;
  display: flex; flex-direction: column; justify-content: center; gap: 1px;
}
/* R16：名称下的一行对账（原始 = 有效 + 中止 + 上游）；不改三列读数与排序口径。 */
.rankrow__name { white-space: normal; overflow: visible; text-overflow: clip; overflow-wrap: anywhere; }
.rankrow__recon { color: var(--mk-faint); font-size: var(--mk-fs-micro); white-space: normal; overflow: visible; text-overflow: clip; overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }
/* Top 5 表尾口径行：与卡内读数同一档微字，安静但不进 hover。 */
.ov-topnote { margin: 8px 0 0; font-size: var(--mk-fs-micro); color: var(--mk-faint); line-height: 1.5; }
.rankrow--link { cursor: pointer; }
.rankrow--link:hover .rankrow__grow { color: var(--mk-blue-text); }
.rankrow__bar { flex: 1 1 72px; min-width: 56px; max-width: 280px; width: auto; }
/* 成功后失败堆叠：父级 .mk-minibar 已有圆角与 overflow:hidden，子段不再各自圆角；
   失败段用红，0 失败时宽度为 0，不留红边。 */
.rankrow__bar--stack { display: flex; height: 8px; }
.rankrow__bar--stack .mk-minibar__fill { border-radius: 0; }
.rankrow__bar__fail { background: var(--mk-red); }
/* 2026-12-03 宽屏走查：280 上限在 1920 刚好，4K 下卡宽 1258、右侧空出 500+。
   宽屏放开上限，让占比条填满可用列，行尾读数仍贴右。 */
@media (min-width: 2200px) {
  .rankrow__bar { max-width: none; }
}
.rankrow__val { flex: none; font-variant-numeric: tabular-nums; font-weight: 600; font-size: var(--mk-fs-micro); color: var(--mk-ink); }
/* 调用 / 失败次数 / 失败率三列（2026-12-03 用户「纯单行」）：全部右对齐定宽，
   与左中单行读数共用一条扫读基线。宽度按「调用次数 / 失败次数 / 失败率」表头定，
   表头复用数据列的类，改宽必须两处同改。 */
.rankrow__calls { width: 68px; text-align: right; }
.rankrow__failed {
  width: 56px;
  font-variant-numeric: tabular-nums;
  text-align: right;
  white-space: nowrap;
}
.rankrow__failed:not(.rankrow__failed--zero) { color: var(--mk-red); }
.rankrow__failed--zero { color: var(--mk-faint); font-weight: 400; }
.rankrow__failed--hot { color: var(--mk-red); font-weight: 800; }
.rankrow__rate {
  width: 56px;
  font-size: var(--mk-fs-micro);
  font-variant-numeric: tabular-nums;
  color: var(--mk-muted);
  text-align: right;
  white-space: nowrap;
}
.rankrow__rate--zero { color: var(--mk-faint); }
.rankrow__rate--hot { color: var(--mk-red); font-weight: 700; }
.rankrow__rate--severe {
  color: var(--mk-red);
  font-weight: 800;
}
/* 列头用独立类：不挂 .rankrow__failed 以免吃红字规则（表头保持中性 faint） */
.rankrow__col-failed { width: 56px; text-align: right; color: var(--mk-faint); font-weight: 600; }
.rankrow__col-rate { width: 56px; text-align: right; color: var(--mk-faint); font-weight: 600; }
/* 4K 列宽（2026-12-12 多分辨率走查）：字号随 ≥2000/≥2800 档抬到 14/16px，
   而三列仍写死 56–68px——「失败次数」四个字在 16px 下需要 64px，表头被折成
   「失败次 / 数」两行，行内数字与表头也错开。列宽随字号同步放宽。 */
@media (min-width: 2000px) {
  .rankrow__calls { width: 84px; }
  .rankrow__failed,
  .rankrow__col-failed { width: 72px; }
  .rankrow__rate,
  .rankrow__col-rate { width: 64px; }
  /* 2026-12-12 高分辨率走查：名称列固定 200px，2560 下「simulation-learn-turn · 虚拟…」
     仍被切在 Skill 名中间，而进度条已长到 500px+；宽屏放宽名称列（各行同宽，条形起点仍对齐）。 */
  .rankrow__grow { flex-basis: 340px; }
}
@media (min-width: 2800px) {
  .rankrow__calls { width: 96px; }
  .rankrow__failed,
  .rankrow__col-failed { width: 84px; }
  .rankrow__rate,
  .rankrow__col-rate { width: 74px; }
  .rankrow__grow { flex-basis: 400px; }
}
/* 待处理事项行：单行主句，动作钮右对齐（口径副行 2026-10-22 已删）。
   2026-12-02：行首圆点改为左侧 3px 告警边框——整行高度上都能看到档位，
   不再是一颗 7px 的点（扫读时容易漏）。 */
.rankrow--todo {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 0 var(--wf-space-3);
  border-left: 3px solid transparent;
  padding-left: 10px;
}
.rankrow--todo--bad { border-left-color: var(--mk-red); }
.rankrow--todo--warn { border-left-color: var(--mk-amber); }
.rankrow--todo--muted { border-left-color: var(--mk-line); }
.todo-main { display: flex; align-items: center; gap: var(--wf-space-2); min-width: 0; }
.todo-text {
  min-width: 0;
  font-size: var(--mk-fs-micro); color: var(--mk-muted);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
/* 待办动作文字链（评审 2026-10-10）：默认轻链，悬浮再起操作底色——
   替代整排同款「去排查 →」胶囊的视觉噪声 */
.todo-act {
  border: 0; background: none; padding: 4px 8px;
  border-radius: var(--wf-radius-sm);
  font: inherit; font-size: var(--mk-fs-micro); font-weight: 700;
  color: var(--mk-blue-text); cursor: pointer; white-space: nowrap;
}
.todo-act:hover { background: var(--mk-blue-bg); }

/* 空态/说明行（原型 .note） */
.note {
  margin: 0; padding: 10px 12px;
  border-radius: var(--wf-radius-md);
  background: var(--mk-surface-2); color: var(--mk-muted);
  font-size: var(--mk-fs-micro);
}

/* 响应式（原型：≤768 图高 132 / feed 限高同步收窄）
   ≤1100 单列后 feed 失去柱图列定高，重新给它上限防长事件流无限拉高 */
@media (max-width: 1100px) {
  .row2 { grid-template-columns: 1fr; }
  /* row3 同样收单列：两列时卡片内宽仅 ~360，扣掉 264px 定宽列后 Skill 名只剩几十像素 */
  .row3 { grid-template-columns: minmax(0, 1fr); }
  .feed--capped { max-height: 300px; }
}
/* 1101–1599（含 1280 笔记本）：三列会让 Top 5 的名称列被压到 20px 以下
   （序号 20 + 进度条 64 + 调用 76 + 失败 64 + 间距 40 = 264px 定宽），
   降为两列，把名称列拉回可读宽度；第三张虚拟学习者参考卡自然落到第二行。
   1600 起三列可容纳 ~120px 名称列，恢复原布局。 */
@media (min-width: 1101px) and (max-width: 1599px) {
  .row3 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  /* 2026-12-12 走查：两列档下第三张卡（虚拟学习者）独自落在第二行左列，
     右半屏留一块约 300px 高的空区（1440 实测 665×236 全空）。参考卡不是待办队列，
     占满整行更像一条读数带；六格读数同档改三列两行，避免宽卡里标签与数值隔半屏。 */
  .row3 > .mk-card.ov-card--vl { grid-column: 1 / -1; }
  /* 整行宽度下六格排成一行读数带（不是 3×2 的稀疏表）：卡高从 ~200 收到 ~130，
     标签与数值仍在同一格里按「上标签、下数字」读。 */
  .mk-card.ov-card--vl .ov-vl__strip { grid-template-columns: repeat(6, minmax(0, 1fr)); }
  .mk-card.ov-card--vl .ov-vl__strip.mk-stat-strip--grid :deep(.mk-stat) { border-top: 0; }
  .mk-card.ov-card--vl .ov-vl__strip.mk-stat-strip--grid :deep(.mk-stat:nth-child(odd)) { border-left: 1px solid var(--mk-line); }
  .mk-card.ov-card--vl .ov-vl__strip.mk-stat-strip--grid :deep(.mk-stat:first-child) { border-left: 0; }
}
/* ≤700 手机：2026-12-18 390 走查——名称列原只剩 ~112px，5 行调用方全被省略。
   数据行改两行网格：第一行「名次 + 调用方」用满可用宽（可换行、不再省略），第二行三个读数右对齐。 */
@media (max-width: 700px) {
  .rankrow:not(.rankrow--todo) { display: grid; grid-template-columns: 20px minmax(0, 1fr) 68px 56px 56px; column-gap: var(--wf-space-2); row-gap: 2px; }
  .rankrow:not(.rankrow--todo) .rankrow__bar { display: none; }
  .rankrow:not(.rankrow--todo) .rankrow__grow { grid-column: 2 / -1; grid-row: 1; min-width: 0; white-space: normal; overflow: visible; text-overflow: clip; overflow-wrap: anywhere; }
  .rankrow:not(.rankrow--todo) .rankrow__name { white-space: normal; overflow: visible; text-overflow: clip; overflow-wrap: anywhere; }
  .rankrow:not(.rankrow--todo) .rankrow__recon { white-space: normal; overflow: visible; text-overflow: clip; }
  .rankrow:not(.rankrow--todo) .rankrow__calls { grid-column: 3; grid-row: 2; }
  .rankrow:not(.rankrow--todo) .rankrow__failed, .rankrow:not(.rankrow--todo) .rankrow__col-failed { grid-column: 4; grid-row: 2; }
  .rankrow:not(.rankrow--todo) .rankrow__rate, .rankrow:not(.rankrow--todo) .rankrow__col-rate { grid-column: 5; grid-row: 2; }
  /* 教学闭环改竖向（2026-12-03 多分辨率走查 P3-5）：三张阶段卡 min-width 138px + 两个 22px
     箭头在 390 宽下共 ~510px，横向被裁掉「阶段 2」，而横滚没有提示（卡内不是表格，没有
     渐变遮罩）。竖向后三阶段全部可见，指向箭头转 90° 继续表达「下一环」。 */
  .loop { flex-direction: column; overflow-x: visible; }
  /* 2026-12-18 B 端验收 F3：竖向时 flex-basis:0 变高度基准，阶段卡被压成 16px；改回内容高度。 */
  .loop__step { flex: 0 0 auto; }
  .loop__arrow { width: 22px; height: 22px; align-self: center; transform: rotate(90deg); }
}
</style>
