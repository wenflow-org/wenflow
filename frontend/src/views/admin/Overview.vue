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
          <span class="mk-card__title">Skill 调用量 Top 5</span>
          <!-- 卡头 meta = 时间窗。只统计 Skill 调用方：path-agent 等编排器不是 Skill，不进榜；
               非虚拟账号 × 本地 7 个自然日 × 目录内 Skill，失败分类同走 classifyFailureKind。
               2026-11-11：过滤的是发起账号，不是 Skill 名——Skill 名里带 virtual-learner
               的调用若由普通/演示账号发起，照常计入。 -->
          <span
            class="mk-card__meta"
            title="近 7 天 = 本地 7 个自然日（今日 00:00 起往前 6 天）；按发起账号统计：虚拟学习者账号与无归属账号发起的调用不计入。仅统计 Skill 调用方（path-agent 等编排器不计入），与 Skill 目录/详情同口径。"
          >{{ RECENT_WINDOW_LABEL }}</span>
        </div>
        <div class="ov-card__body">
          <div class="ranklist">
            <!-- 列头（评审 2026-10-10）：调用/失败/失败率拆成三个右对齐单行列，
                 用户不用再靠 meta 文案猜「4497 · 683」哪段是哪口径 -->
            <div v-if="data.topSkills.length" class="rankrow rankrow--head" aria-hidden="true">
              <span class="rankrow__idx"></span>
              <span class="rankrow__grow">Skill</span>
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
              <button type="button" class="mk-btn mk-btn--sm todo-act" @click="t.action()">{{ t.actLabel }} →</button>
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
          <span class="mk-card__title">{{ RECENT_WINDOW_LABEL }}活跃</span>
          <span class="mk-card__meta" title="单位：人。按当日发起教学会话的真实账号去重（仅登录不算，虚拟学习者与测试/审计账号均不计入）。用户账号页的「近 7 天活跃」按最后登录时间统计（含管理员 / 测试账号），两数统计方式不同"></span>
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
            <span v-if="weekActiveSummary.unique != null">去重 <b>{{ weekActiveSummary.unique }}</b> 人</span>
            <span v-else>累计 <b>{{ weekActiveSummary.total }}</b> 人次</span>
            <span class="ov-active-summary__dot" aria-hidden="true">·</span>
            <span>日均 <b>{{ weekActiveSummary.avg }}</b></span>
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
import { computed, getCurrentInstance, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { intent, dataSource, openSubPage } from './store';
import {
  liveOverviewFull, overviewHideTest, refreshLiveOverview, liveLoading, liveRefreshing,
  liveFailures, liveApiConfig, recentActivityText,
} from './live';
import OvBars from './OvBars.vue';
import { sessionStorageSafe } from '@/utils/storage';
import MkPageHead from '@/components/mk/MkPageHead.vue';
import MkKpi from '@/components/mk/MkKpi.vue';
import MkStatStrip from '@/components/mk/MkStatStrip.vue';
import MkEmptyState from '@/components/mk/MkEmptyState.vue';
import MkLoading from '@/components/mk/MkLoading.vue';
import { useSafePolling } from '@/composables/useSafePolling';
import { RECENT_WINDOW_LABEL } from '@/utils/recentWindow';
import { appClockLabel } from './appClock';
import {
  KPI_TARGETS,
  KPI_TARGET_BY_LABEL,
  feedDescShown,
  feedTitle,
  isSkillCaller,
  kpiAria,
  kpiHint,
  kpiTitle,
  showFeedDesc,
  skillAliasOf,
  skillFailRate,
  skillFailRateNum,
  skillIdOf,
  skillNameTitle,
  type BriefData,
  type KpiCard,
  type LoopStage,
} from './overview/overviewFormatters';
import { useOverviewKpisAndCharts } from './overview/useOverviewKpisAndCharts';
import { useOverviewLoopAndTodos } from './overview/useOverviewLoopAndTodos';
import { useOverviewFeed } from './overview/useOverviewFeed';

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

/* ===== 导航与深链 ===== */
const appRouter = getCurrentInstance()?.appContext.config.globalProperties.$router as
  | { push: (to: { path: string; query: Record<string, string> }) => unknown }
  | undefined;

function openSceneWith(scene: string, query: Record<string, string>) {
  if (!appRouter) { jump(scene); return; }
  void appRouter.push({ path: `/admin/${scene}`, query });
}

function jump(scene: string, tab?: string, filters?: { statusFilter?: string; timeRange?: string }) {
  if (!scene) return;
  intent.agentFilter = '';
  intent.statusFilter = filters?.statusFilter || '';
  intent.traceId = '';
  intent.sessionId = '';
  intent.traceFocus = false;
  intent.errorCategory = '';
  intent.timeRange = filters?.timeRange || '';
  intent.tab = tab || '';
  intent.scene = scene;
}

function openStage(s: LoopStage) {
  if (s.sceneQuery) openSceneWith(s.scene, s.sceneQuery);
  else jump(s.scene);
}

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

function jumpToKpi(k: KpiCard) {
  const t = (k.key ? KPI_TARGETS[k.key] : undefined) ?? KPI_TARGET_BY_LABEL[k.label] ?? { scene: 'execution-logs' };
  if (t.query) { openSceneWith(t.scene, t.query); return; }
  jump(t.scene, t.tab, { statusFilter: t.statusFilter, timeRange: t.timeRange });
}

function jumpToFailures(category: string) {
  intent.errorCategory = category || '';
  intent.statusFilter = category === 'provider_timeout' ? 'warn' : 'err';
  intent.timeRange = 'week';
  intent.agentFilter = '';
  intent.traceId = '';
  intent.sessionId = '';
  intent.scene = 'execution-logs';
}

function openCaller(agentId: string) {
  if (!isSkillCaller(agentId)) return;
  openSubPage('skill', skillIdOf(agentId));
}

function feedJump(f: { tone: string; errorCategory?: string }) {
  if (f.tone !== 'bad' && f.tone !== 'warn') return;
  jumpToFailures(f.errorCategory || '');
}

/* ===== 组合式状态模块 ===== */
const {
  kpisSettled,
  kpiCards,
  closureState,
  loadClosure,
  retryClosure,
  closureKpi,
  closureTitle,
  closureAria,
  barchartCols,
  sparseActiveDay,
  allZeroActive,
  weekActiveSummary,
  topBarWidths,
} = useOverviewKpisAndCharts({ data });

const {
  loopStages,
  loadLoopExtras,
  retryLoopExtras,
  loadHealth,
  vlBoardState,
  vlTiles,
  retryVlBoard,
  todoItems,
} = useOverviewLoopAndTodos({ data, openSceneWith, jump, jumpToFailures });

const { feedRows, feedRef, feedOverflow } = useOverviewFeed({
  data,
  hideTestAccounts: overviewHideTest,
});

/* ===== 页头刷新与轮询生命周期 ===== */
const lastUpdated = ref('');
const overviewStale = ref(false);
const autoRefreshStopped = ref(false);

const headSub = computed(() => {
  const parts: string[] = [];
  if (lastUpdated.value) parts.push(`更新于 ${lastUpdated.value}`);
  const recency = recentActivityText(data.value?.pulse || []);
  if (recency) parts.push(recency);
  return parts.join(' · ');
});

const nowHm = () => appClockLabel({ generatedAt: data.value?.generatedAt, timeZone: data.value?.timeZone });

async function refreshOverviewTracked(force = false): Promise<boolean> {
  const before = liveOverviewFull.value;
  try {
    await refreshLiveOverview(force);
  } catch {
    /* live.ts 内部已吞错，理论不可达；兜底按未刷新处理 */
  }
  if (liveOverviewFull.value !== before) {
    overviewStale.value = false;
    kpisSettled.value = true;
    return true;
  }
  if (liveRefreshing.value || liveLoading.value) return false;
  overviewStale.value = true;
  return false;
}

function refreshNow() {
  void refreshOverviewTracked(true).then((ok) => {
    if (!ok) return;
    lastUpdated.value = nowHm();
    if (autoRefreshStopped.value) {
      autoRefreshStopped.value = false;
      stopAutoRefresh();
      startAutoRefresh();
    }
  });
}

async function retryOverview() {
  const ok = await refreshOverviewTracked(true);
  if (ok) lastUpdated.value = nowHm();
  if (closureState.value !== 'ready') void loadClosure();
}

const { start: startAutoRefresh, stop: stopAutoRefresh } = useSafePolling(
  async () => {
    const ok = await refreshOverviewTracked();
    if (ok) lastUpdated.value = nowHm();
  },
  {
    interval: 30000,
    maxBackoff: 60000,
    circuitBreakerThreshold: 5,
    skipWhenHidden: true,
    onError: (_e, n) => {
      console.warn(`[Overview] auto-refresh failed (${n}/5 consecutive)`);
    },
    onCircuitBroken: (n) => {
      autoRefreshStopped.value = true;
      console.error(`[Overview] auto-refresh stopped after ${n} consecutive failures — backend may be down`);
    },
  },
);

onMounted(() => {
  void loadHealth();
  void loadLoopExtras();
  void loadClosure();
  startAutoRefresh();
  if (liveLoading.value) {
    const stopWaiting = watch(liveLoading, (loading) => {
      if (loading) return;
      stopWaiting();
      void refreshOverviewTracked().then((ok) => { if (ok) lastUpdated.value = nowHm(); });
    });
    onBeforeUnmount(stopWaiting);
  }
});

watch(dataSource, () => {
  lastUpdated.value = nowHm();
  startAutoRefresh();
});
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
/* 待办动作按钮（与同页「进入 →」「用户账号 →」统一走 mk-btn mk-btn--sm） */
.todo-act {
  white-space: nowrap;
}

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
