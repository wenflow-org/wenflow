<template>
  <div class="mk-page mk-page--fill cp" :class="{ 'cp--stage-flow': activeTab === 'learning' || activeTab === 'wrapup' }">
    <!-- 首载失败只留错误态（role=alert）：不露 hero 的加载徽标/截断 ID、页签与骨架 -->
    <section v-if="sessionLoadFailed && !session" class="mk-card cp-load-error">
      <MkEmptyState
        tone="error" title="会话数据加载失败" description="暂时无法获取这节会话的数据，请重试。"
        action-text="重试" action-busy-text="重试中…" :action-busy="retrying" @action="retrySessionLoad"
      />
    </section>
    <template v-else>
    <!-- 头部面板（2026-12-17 面板归一）：hero + 运行时横幅 + 控制台收进同一张 mk-card，
         与左侧主卡、右侧状态卡同一套壳；控制台从独立描边条变为卡内工具行。 -->
    <section class="mk-card cp-headpanel">
    <!-- ===== hero（原型 renderSessionDetail）：会话身份 + 状态/阶段 pills + 真实能力动作 =====
         主标题传会话主题（2026-10-04 全站评审 P2-7：截断裸会话 ID 做 24px/700 主标题不可读，
         人类可读主题此前缩在 12.5px 副行）；无主题回退 shortId。会话 ID 降为 pills 行 meta。 -->
    <MkDetailHero class="cp-hero" :avatar="heroAvatar" :title="heroTitle" :sub="heroSub" :tone="isRealMode ? 'default' : 'learner'">
      <template #pills>
        <!-- 状态 pill：生命周期合成态（与原顶栏徽章同源，原型 statusPill 位） -->
        <span class="mk-badge" :class="`mk-badge--${heroStatusTone}`" :title="statusTitle">{{ heroStatusText }}</span>
        <!-- 路径进度 pill（2026-10-31 外部评审 P1-1）：主标题是路径名后，「已完成」只指本节课堂，
             首屏须并列路径真实进度（子任务口径，与 Path 阶段步点同源），不再让 1/13 读成学完 -->
        <span
          v-if="heroUsesPathTitle && pathProgressText && !pathProgressRepeatedInStepper"
          class="mk-badge mk-badge--muted"
          :title="`路径进度按课次（子任务）统计，与「阶段推进」学习格同源：${pathProgressText}`"
        >路径 {{ pathProgressText }}</span>
        <!-- 运行上下文（2026-12-10 用户「这不重复吗」）：原先单独一条 cp-topbar 承载
             模式 / 自动运行 / 模拟日 / AI 预算，与壳层面包屑、hero 标题和状态条同屏重复。
             现在折成 pills：页面只保留壳层一条头，唯一读数不丢，身份类重复项（仿真操控台
             标题、截断 ID、返回钮）撤掉——返回由壳层面包屑/返回箭头承担。 -->
        <span v-if="!isRealMode" class="mk-badge mk-badge--muted" :title="`仿真操控台 · 会话 ${sessionId}`">{{ modeText }}</span>
        <span
          v-if="!isRealMode && autopilotRunning"
          class="mk-badge mk-badge--info"
          :title="`自动运行进行中：已推进 ${Number(autopilot.steps || 0)} 步（暂停入口在下方控制台）`"
        >自动运行 · {{ Number(autopilot.steps || 0) }} 步</span>
        <span
          v-if="!isRealMode && simClock"
          class="mk-badge mk-badge--muted cp-simday"
          :title="simClock.enabled
            ? `日期模拟：起点 ${simClock.baseDate}。已推进 ${simClock.dayIndex}/${simClock.maxSimulatedDays} 天。课表 ${simClock.courseWeekdays.join('/')} · 每天 ${simClock.lessonsPerDay} 节${simClock.autoAdvance ? ' · 自动推进已开' : ''}`
            : '日期模拟未开启'"
        >
          模拟 {{ simClock.enabled ? `第 ${simClock.dayIndex} 天` : '未开启' }}
        </span>
        <span
          v-if="!isRealMode"
          class="mk-badge cp-budget-badge"
          :class="budgetBadgeCls"
          :title="budgetUsage.unlimited
            ? `本会话累计 AI 调用 ${budgetUsage.used}（含重试）。当前未设置成本上限（不限）`
            : `本会话累计 AI 调用 ${budgetUsage.used}/${budgetUsage.limit}（含重试）`"
        >AI 调用 {{ budgetUsage.used }}/{{ budgetUsage.unlimited ? '不限' : budgetUsage.limit }}</span>
        <!-- 阶段 pill：归一后的当前阶段（原型 pill--info 位）。
             当前阶段是「路径」且上一枚已经在写「路径 任务 x/y」时不再重复一枚只写「路径」的
             蓝底徽章——同一行两个「路径」，后一个没有值（2026-11-02 评审 R60）。 -->
        <!-- 阶段 pill 撤（2026-11-09 头部降噪）：当前阶段由下方 stepper 的高亮瓦片承担，
             同屏再挂一枚只写阶段名的蓝胶囊是复读（原 R60 判例只治了「路径」重复的一种情形）。
             阶段完成口径仍写在 stepper 那一条的 title 里。 -->
        <!-- 课堂类型 pill（2026-10-21 加，2026-12-05 撤）：正课/复习课/延伸课是**单节课**的属性，
             却挂在页面主标题行（整条路径的 hero 上）。用户走查原话「顶部全局头卡把当前单课属性
             `复习课` 泄露到了整条路径标题下方」——层级错配：读者会以为整条路径都是复习课。
             类型信息已在「学习」页签的课表与本节标题里（读者真正关心它的时候在那一层）。
             课堂类型 pill 撤（2026-10-21）：正课/复习课/延伸课。正课是默认档，默认档不挂标签——
             绝大多数会话都是正课，一枚「正课」徽章不传递信息；只有复习课 / 延伸课要被看见。 -->
        <!-- 只读模式声明（原顶栏 .mk-status__meta 迁入，2026-10-11 走查）：真实会话控制台只读。
             2026-11-30 降噪：后台复盘页默认就是只读态，「只读监控」不再到处贴；这里只保留
             「真实课堂 / 真实目标对话」用于和虚拟会话区分。 -->
        <span v-if="isRealMode" class="mk-badge mk-badge--muted" :title="statusTitle">{{ modeText }}</span>
        <!-- 学习者身份：hero 副文已写「学习者 X」，不再重复一枚灰胶囊；从列表/画像进来的
             面包屑仍保留返回入口。 -->
        <!-- 会话 ID meta：主标题已让位给会话主题；2026-10-23 走查把截断裸 ID 也从 pills 行撤下
             （「…4d2-7ac8d952403d」紧贴学习者徽章，读成身份的一部分）。完整 ID 在 URL、
             会话数据包与复制 JSON 里，排障取用不受影响。 -->
      </template>
      <template #actions>
        <!-- 真实会话（只读，无生命周期控制）只留确定性出口。刷新收归顶栏一颗
             （2026-10-19 用户走查「刷新重复了吧」）：hero 这颗与顶栏那颗同屏并列、动作又各刷一半
             ——顶栏刷全站 live 域，本页会话载荷走独立 console 接口不在其中，读者点了以为重复。
             现由本页 watch(liveRefreshSeq) 接住顶栏刷新（同 Orchestrator 判例），hero 不再出刷新钮。 -->
        <!-- 课堂记录 / 原始数据：所有模式的统一排障入口（原右栏常驻） -->
        <template v-if="!isRealMode">
          <button
            type="button"
            class="mk-btn"
            title="逐轮课堂事件、白板快照、路径与证据事件"
            @click="openLogsDrawer('logs')"
          >课堂记录</button>
          <button type="button" class="mk-btn" title="这条会话的完整数据 JSON" @click="rawOpen = true">原始数据</button>
        </template>
        <template v-if="isRealMode">
          <!-- 会话日志改为默认收起的右侧抽屉（2026-11-30）：原 340px 常驻右栏在「学习」
               页签把课表与课堂正文挤成三栏，展开日志原文时 JSON 只剩细条。入口与
               「执行日志 / 原始数据」并排，读者要排障时再打开。 -->
          <!-- 2026-12-08 走查：三个钮视觉平级但行为不同——前两个在本页开抽屉，
               「执行日志」直接换页（openSession 改场景）。两个问题各自修：
               ① 「会话日志」实际装的是逐轮课堂事件 + 白板快照，叫「日志」会让人先找调用/错误日志
                  → 改名「课堂记录」并保留"日志"作为副说法，title 写明内容；
               ② 「执行日志」会离开本页 → 曾加 ↗ 与 title 以区别于原页动作。
               2026-12-09 用户「执行日志还带个箭头干嘛」：↗ 在这个位置是错的语义——
               它约定俗成表示「新标签页 / 站外」，而这里是同一窗口内的场景切换，
               点下去并不会开新页签，箭头等于给了个空承诺。箭头撤掉，
               「会离开本页」由 title 说明（悬停才需要知道的细节，不占版面）。 -->
          <button
            type="button"
            class="mk-btn"
            title="逐轮课堂事件、白板快照、路径与证据事件。模型调用与错误见「执行日志」"
            @click="openLogsDrawer('logs')"
          >课堂记录</button>
          <button type="button" class="mk-btn" title="这条会话的完整数据 JSON" @click="rawOpen = true">原始数据</button>
          <button
            type="button"
            class="mk-btn"
            title="跳到执行日志，按这条会话筛选"
            @click="goExecLogs"
          >执行日志</button>
          <!-- 结算失败人工重试入口（B-08，2026-12-16）：仅在明确 finalization_failed 的会话上出现，
               打开运维工具并预填会话 ID（不自动提交，由运营在面板里确认重试）。其他失败步骤
               （如 completed 后 taskCompletion=failed）不在座舱载荷里，走运维工具手动输入会话 ID。
               正常会话不出现，保持原有只读出口列表。 -->
          <button
            v-if="retryableFinalization"
            type="button"
            class="mk-btn"
            title="这条会话的结算停在失败态：打开运维工具并预填会话 ID，按失败步骤重试结算"
            @click="goFinalizationRetry"
          >结算重试</button>
          <!-- 返回钮撤（2026-11-09 头部降噪）：壳层面包屑左侧那颗「‹」与它同目标同语义，
               右上角再来一枚大按钮是同一动作的第二处摆法；返回目标与 tip 由面包屑承载。 -->
        </template>
        <!-- 动作区只放真实能力（原型「导出日志」假钮不搬）：会话生命周期控制（vlab-controls 统一模型）
             从统一控制台迁入 hero 动作位；危险动作（停止/删除）用 danger 形态（原型「中断会话」位） -->
        <!-- 评审报告入口（2026-11-22 审计 P3）：黑盒终态会话的排查动线此前在座舱断一跳——
             报告只能从画像页运行行进；与「执行日志」并排补直达，可评判据与后端一致
             （blackbox-api + 终态 completed/abandoned/failed）。 -->
        <button
          v-if="!isRealMode && isBlackbox && isTerminal"
          type="button"
          class="mk-btn"
          title="裁判终局评审 + 角色保真审计"
          @click="goSessionAudit"
        >评审报告</button>
        <!-- 黑盒终态唯一的进程动作（2026-12-10）：重跑会新建会话，属于会话生命周期，
             与删除同区；不再单占一条全宽控制台（那条在终态只剩一颗按钮 + 一句说明）。 -->
        <button
          v-if="!isRealMode && isBlackbox && isTerminal"
          type="button"
          class="mk-btn"
          :disabled="busy"
          :title="blackboxRerunTitle"
          @click="act('rerun')"
        >按原输入重跑</button>
        <!-- 危险动作与只读出口分区（2026-12-10）：此前「删除」与「评审报告」同排同尺寸，
             中间没有任何缓冲，误点代价却被差着一整个量级。 -->
        <button
          v-for="c in lifeControlsNormal"
          :key="c.key"
          type="button"
          class="mk-btn"
          :disabled="busy"
          :title="c.hint"
          @click="runCockpitAction(c)"
        >{{ c.label }}</button>
        <span v-if="lifeControlsDanger.length" class="cp-hero__danger-sep" aria-hidden="true"></span>
        <button
          v-for="c in lifeControlsDanger"
          :key="c.key"
          type="button"
          class="mk-btn mk-btn--danger"
          :disabled="busy"
          :title="c.hint"
          @click="runCockpitAction(c)"
        >{{ c.label }}</button>
      </template>
    </MkDetailHero>

    <!-- 教学建议（2026-12-05 归位，撤掉原全局黄条）：
         这条建议本质是**某节课上完、做完评估后**的产物（存 teaching_sessions.advisory，
         每课次一条，同路径可有多条），此前却被抬成横跨四阶段、切哪个页签都杵着的
         全局黄条 —— 出处彻底断链：读者看不出是哪节课产出的，也没法对应多节课
         先后给过不同建议的历史场景。
         现在它归位到触发它的那一节课：
         · 04 总结 里按当前课次展示完整卡片（出处 / 正文 / 处理状态）
         · 03 学习 顶栏只留一行轻提示
         · 课表树与路径层各有一个可定位的指针（见下方 .cp-steptabs__aside 与商店区）
         这里保留的是**非建议类**的运行时横幅（延伸课观测 / 卡住归因 / 超时读数），
         它们确实是会话级的，不属于任何一节课。 -->

    <!-- 延伸学进行中（assisted 轨）：回合进度实时可见，结束后由下方「延伸学观测」接棒 -->
    <div v-if="extensionRuntime" class="cp-advisory" role="note">
      <span class="mk-badge mk-badge--info">延伸中</span>
      <span class="cp-advisory__text">已进行 {{ extensionRuntime.turns }}/{{ extensionRuntime.maxTurns }} 回合 · 正课已达标，本任务暂不结算</span>
    </div>

    <!-- 延伸学观测（#124）：延伸段轮数/负荷/学到的概念；一期只观测，不产生路径调整建议 -->
    <div v-if="extensionObservability" class="cp-advisory" role="note">
      <span class="mk-badge mk-badge--info">延伸学观测</span>
      <span class="cp-advisory__text">
        {{ extensionObservability.turnCount }} 轮<template v-if="extensionObservability.sessionLss != null"> · LSS {{ scoreText(extensionObservability.sessionLss) }}</template><template v-if="extensionObservability.sessionLf != null"> · LF {{ scoreText(extensionObservability.sessionLf) }}</template><template v-if="extensionObservability.learnedConcepts.length"> · 已掌握 {{ extensionObservability.learnedConcepts.slice(0, 4).join('、') }}{{ extensionObservability.learnedConcepts.length > 4 ? ' 等' : '' }}</template>
      </span>
    </div>

    <!-- 卡死归因（append-only）：最近一次非收敛判定的原因与回合，证据不再只活在日志里 -->
    <div v-if="stuckAttribution" class="cp-advisory" role="note" :title="stuckAttribution.at ? `记录时间：${stuckAttribution.at}` : undefined">
      <span class="mk-badge mk-badge--warn">无响应归因</span>
      <span class="cp-advisory__text">共 {{ stuckAttribution.count }} 次<template v-if="stuckAttribution.turn"> · 第 {{ stuckAttribution.turn }} 回合</template><template v-if="stuckAttribution.reason"> · {{ stuckAttribution.reason }}</template></span>
    </div>

    <!-- ===== 课时健康读数已撤（2026-11-30）：这副标题条读的是单课总结，切到「总结」页签时
         才随 teachingDetail 加载出现，导致页头高度忽增、步骤条上下跳动；读数在总结页已有中文化
         的「学习压力 / 知识获得」，这里不再重复复读 LSS/KTL。 ===== -->

    <!-- F27 超时读数条（2026-10-15）：失败徽章与 0/N 读数说不清「本课发生过什么」，首屏一条 note 带出
         本任务回合 + 已完成节数 + 重试语义；复用 cp-advisory 条样式（amber 底），无新 CSS -->
    <div v-if="timeoutReadout" class="cp-advisory" role="note">
      <span class="mk-badge mk-badge--warn">授课超时</span>
      <span class="cp-advisory__text">{{ timeoutReadout }}</span>
    </div>

    <!-- ===== 统一控制台：该阶段操作（原阶段 tab 导航已收敛进「阶段推进」stepper，操作能力原样保留） =====
         v-if="!isRealMode"（2026-10-11 走查）：条内每个分支都以 !isRealMode 为前提
         （① 自动运行 / ② 阶段操作 / ③′ 黑盒入口），真实会话下恒无内容 → 此前只剩一条
         18px 空带带 1px 下边框，像一条无来由的分隔线；无内容就不渲染。 -->
    <div v-if="!isRealMode && !(isBlackbox && isTerminal)" class="cp-console">
      <div class="cp-console__actions">
        <!-- ① 执行推进（跨阶段：自动运行（全流程后台）/ 停止自动运行；黑盒与真实会话不提供） -->
        <template v-if="!isRealMode && !isBlackbox">
          <template v-if="autopilotQueued">
            <button type="button" class="mk-btn" :disabled="busy" title="自动运行运行名额已满，正在排队等待" @click="act('autopilotStop')">取消排队（第 {{ autopilot.queuePosition || 1 }} 位）</button>
          </template>
          <template v-else-if="!autopilotRunning">
            <button v-if="!autopilotStopping" type="button" class="mk-btn mk-btn--primary" :disabled="autopilotStartDisabled" :title="autopilotStartTitle" @click="act('autopilotStart')">{{ assistedAutopilotLabel }}</button>
            <button v-else type="button" class="mk-btn" disabled title="已请求暂停：等当前回合返回后停住，进度与对话保留" @click="act('autopilotStart')">正在暂停（等待当前回合返回）…</button>
          </template>
          <button v-else type="button" class="mk-btn" :disabled="busy" title="当前回合结束后暂停，进度与对话保留；点「继续运行」从断点续跑" @click="act('autopilotStop')">暂停</button>
          <span class="cp-console__sep"></span>
        </template>

        <!-- ② 阶段操作（随当前页签切换） -->
        <template v-if="!isRealMode && !isBlackbox && activeTab === 'goal'">
          <button type="button" class="mk-btn" :disabled="goalStepDisabled" :title="goalStepTitle" @click="act('step')">推进一步</button>
          <button type="button" class="mk-btn" :disabled="goalAutoDisabled" :title="goalAutoTitle" @click="act('auto')">自动推进目标</button>
          <button type="button" class="mk-btn" :disabled="advancePathDisabled" :title="advancePathTitle" @click="act('advancePath')">生成路径</button>
          <button v-if="goalConverged" type="button" class="mk-btn" @click="selectStageTab('path')">前往路径 →</button>
        </template>
        <template v-if="!isRealMode && !isBlackbox && activeTab === 'path'">
          <button type="button" class="mk-btn" :disabled="advancePathDisabled" :title="advancePathTitle" @click="act('advancePath')">生成路径</button>
          <!-- 教学已启动后本页不再挂「待启动」引导态（2026-10-31 四轮评审 R2）：
               课堂已在「学习」页签推进（甚至已完成第 1 课），主位让给「进入课堂」；
               启动教学只在真正未开始时出现 -->
          <button v-if="hasLearningProgress" type="button" class="mk-btn mk-btn--primary" title="教学已在「学习」页签进行中" @click="selectStageTab('learning')">进入课堂 →</button>
          <button v-else type="button" class="mk-btn mk-btn--primary" :disabled="startLearningDisabled" :title="startLearningTitle" @click="act('startLearning')">启动教学</button>
          <button type="button" class="mk-btn" :disabled="resetPathDisabled" :title="resetPathTitle" @click="act('resetPath')">重建路径</button>
        </template>
        <template v-if="!isRealMode && !isBlackbox && activeTab === 'learning'">
          <button v-if="!hasLearningProgress" type="button" class="mk-btn mk-btn--primary" :disabled="startLearningDisabled" :title="startLearningTitle" @click="act('startLearning')">启动教学</button>
          <template v-else>
            <button type="button" class="mk-btn" :disabled="learnStepDisabled" :title="learnStepTitle" @click="act('step')">推进一步</button>
            <button type="button" class="mk-btn mk-btn--primary" :disabled="learnAutoDisabled" :title="learnAutoTitle" @click="act('auto')">自动推进本课</button>
            <label class="cp-turn-cap-label" title="本屏临时值，只作用于接下来这一次推进">
              每课回合上限
              <input v-model.number="learnAutoTurnCap" type="number" min="1" max="100" class="cp-turn-cap" title="本屏临时值，超出 1–100 时按 1 或 100 处理" aria-label="每课回合上限" @change="learnAutoTurnCap = clampLearnAutoTurnCap()" />
            </label>
            <!-- 进行中重开本课（失败后的「重试」由生命周期区统一承载，不重复；失败终态也不再给） -->
            <button v-if="!isInterruptedTerminal" type="button" class="mk-btn" :disabled="resetLearningDisabled" :title="resetLearningTitle" @click="act('resetLearn')">重开本课</button>
          </template>
        </template>
        <template v-if="!isRealMode && !isBlackbox && activeTab === 'wrapup'">
          <button v-if="!hasWrapup" type="button" class="mk-btn" :disabled="wrapupDisabled" :title="wrapupTitle" @click="act('wrapup')">生成终局总结</button>
        </template>

        <!-- ③ 会话生命周期已迁至 hero 动作区（原型 hero 右侧动作位），此处不再重复 -->
        <!-- ③′ 黑盒进程控制（2026-12-04 座舱盲盒修复）：
             「黑盒」禁的是人工替学习者写回复/跳步，不禁止对实验进程做 启动/暂停/继续。
             此前这里只有 终止 + 重跑，黑盒会话建出来后没有任何「开始跑」的入口——
             会话停在 created、日志空白、主区全黑，运营只能干等（吴之遥 2026-12-04 实证）。
             暂停/继续复用自动运行的协作式语义：暂停=当前回合结束即停，继续=从断点续跑。 -->
        <!-- 黑盒生命周期控制（2026-12-18 统一）：单一状态机 blackboxRunPhase 决定唯一主操作——
             尚未运行=开始运行；运行中=暂停；正在暂停=只读等待（不再给「继续/开始」）；
             已暂停=继续运行；排队中=取消排队。重跑只属于终态，已并入 hero，不在控制台占禁用位。 -->
        <template v-if="!isRealMode && isBlackbox">
          <template v-if="!isTerminal">
            <template v-if="blackboxRunPhase === 'queued'">
              <button type="button" class="mk-btn" :disabled="busy" title="运行名额已满，正在排队等待" @click="act('autopilotStop')">取消排队（第 {{ autopilot.queuePosition || 1 }} 位）</button>
            </template>
            <template v-else-if="blackboxRunPhase === 'stopping'">
              <button type="button" class="mk-btn" disabled title="已请求暂停：等当前回合返回后停住，进度与对话保留">正在暂停（等待当前回合返回）…</button>
            </template>
            <template v-else-if="blackboxRunPhase === 'running'">
              <button type="button" class="mk-btn mk-btn--primary" :disabled="busy" title="当前回合结束后暂停，可随时继续" @click="act('autopilotStop')">暂停</button>
            </template>
            <template v-else-if="blackboxRunPhase === 'paused' || blackboxRunPhase === 'idle'">
              <button type="button" class="mk-btn mk-btn--primary" :disabled="!blackboxCanStart" :title="blackboxStartTitle" @click="act('autopilotStart')">{{ blackboxStartLabel }}</button>
            </template>
            <span class="cp-console__sep"></span>
            <!-- 终止只在未终态出现：终态还给「终止」会让已经停下的实验看起来还能再停一次 -->
            <button type="button" class="mk-btn mk-btn--danger" :disabled="busy" title="终止当前黑盒实验：公开轨迹与评估保留，不可撤销" @click="act('abandon')">终止实验</button>
          </template>
        </template>
        <!-- 黑盒模式声明与当前相位提示同源（2026-12-18）：不再写死「可暂停 / 继续 / 终止」 -->
        <span v-if="isBlackbox && !isTerminal" class="cp-console__note">{{ blackboxControlNote }}</span>
      </div>
    </div>

    </section>

    <!-- ===== 阶段推进（2026-11-09 紧凑化重构）：本质是控制下方内容区的四步分段 Tab，
         此前被画成「大卡片套大卡片」——外层 mk-card 边框 + 卡头（标题 / 「阶段已推进 N/4」/
         下游直达按钮），里面的四枚瓦片又是双行高卡片，光这一块就吃掉约 140px 高度，
         把下方的对话与右侧「会话日志」全挤到下半屏。
         现在：去外层卡与整个卡头，四枚瓦片压成一行分段步骤条（状态点 + 阶段名 + 核心读数同行），
         高度约 40px。完成态口径（课堂收尾/出总结）从卡头 meta 移到本条 title，语义不丢。
         下游直达（查看课堂会话）撤——Learn 阶段里每节课本来就有「查看课堂对话」入口，
         同屏两处做同一件事只会让人犹豫点哪个。 ===== -->
    <!-- ===== 阶段切换：一体式单行 Tab 栏（2026-12-05 重构）=====
         演进：四张大卡片（≈140px）→ 四枚压扁瓦片（仍带整圈蓝框 + 状态胶囊）→ 现在这一版。
         本次三个收口点（用户原话「占地太厚 / 和全站 Tab 串台 / 状态与数字过度重复」）：
         1. 高度：44px 单行，紧贴工作区顶部，比上一版再省 ~90px 纯阅读区。
         2. 语言：回到底部 2px 主题蓝下划线 + 600 白字，与运营中心 / Skill 详情 / 系统设置同一套页签语言；
            整圈蓝框与独立「已完成 / 待进入」胶囊全部撤掉。
         3. 状态：只用前缀极轻符号 —— ✓ 已完成（中性灰）、● 进行中（主题蓝）、○ 未进入（极暗灰）。
         4. 读数：每阶段只报一个不重影的核心数字（见 cockpitStages.ts#stageProgress），
            不再四个格子都写 d/t 分数。
         右侧原地承接当前阶段的局部操作；`学习总结` 卡头那句「学习者资料在目标页」一并撤掉
         —— 资料已收进右侧折叠项，不再需要跨页指路。 ===== -->
    <div
      class="cp-steptabs"
      role="tablist"
      aria-label="阶段推进"
      title="阶段完成＝全部课程学完"
      @keydown="onStepKeydown"
    >
      <button
        v-for="st in stageFlow"
        :id="`cp-tab-${st}`"
        :key="st"
        type="button"
        role="tab"
        class="cp-steptab"
        :class="[`cp-steptab--${stepState(st)}`, { 'cp-steptab--current': activeTab === st }]"
        :aria-selected="activeTab === st"
        :aria-controls="`cp-tabpanel-${st}`"
        :tabindex="activeTab === st ? 0 : -1"
        :title="stepTileTitle(st)"
        @click="selectStageTab(st)"
      >
        <!-- 生命周期标记：只表达「走到哪一步」，不再是一枚彩色胶囊。
             2026-12-14：改用 Lucide Check + CSS 圆点（进行中实心 / 未进入空心），
             不再依赖系统字体里的 ✓/●/○ 字符。 -->
        <span class="cp-steptab__mark" :class="`is-${stepState(st)}`" aria-hidden="true">
          <Check v-if="stepState(st) === 'done'" :size="12" :stroke-width="2.5" />
          <i v-else class="cp-steptab__mark-dot"></i>
        </span>
        <span class="cp-steptab__name">{{ stageLabel(st) }}</span>
        <span v-if="stepMetaParts(st).status || stepMetaParts(st).metric" class="cp-steptab__num">
          <span
            v-if="stepMetaParts(st).status"
            class="cp-steptab__flag"
            :class="{ 'cp-steptab__flag--interrupt': stepMetaParts(st).status === '中断' || stepMetaParts(st).status === '生成失败' }"
          >{{ stepMetaParts(st).status }}</span>
          <span v-if="stepMetaParts(st).metric" class="cp-steptab__metric">{{ stepMetaParts(st).metric }}</span>
        </span>
      </button>

      <!-- 右侧就地操作：内容跟着当前阶段变，不再另起一层工具条。
           路径的「全部折叠」由 PathJourneyPanel 经 data-stage-tools 挂到这里（2026-12-06），
           与目标页的「仅看学习者」同一条右缘；不再挂在路径卡头顶、悬在右栏上方。 -->
      <div class="cp-steptabs__aside">
        <label v-if="activeTab === 'goal' && goalConversationMessages.length" class="cp-steptabs__check">
          <input
            type="checkbox"
            :checked="learnerOnly"
            @change="learnerOnly = ($event.target as HTMLInputElement).checked"
          />
          <span>仅看学习者</span>
        </label>
        <span class="cp-steptabs__tools" data-stage-tools></span>
      </div>
    </div>

    <!-- ===== 主体：左侧内容 + 右侧控制台 ===== -->
    <div class="cp-body" :class="{ 'cp-body--solo': !showSidebar }">
      <!-- 主内容区 -->
      <main class="cp-main">

        <!-- 2026-12-18 用户走查：黑盒运行态卡移到右栏（SessionSidebar #blackbox），主区恢复阶段正文。 -->

        <!-- 学习路径（Path 页签 = 路径内容本体，2026-10-12 拍板）：独立路径详情页已退役，
             路径内容（阶段折叠/任务行/资料引用/治理动作）长在座舱这一页（PathJourneyPanel）。
             2026-12-05：卡头标题「关联学习路径」撤掉（Tab 栏已写「路径」），
             只留右缘的治理动作条，做成贴合内容顶部的细行而不是整块卡头。 -->
        <section v-if="activeTab === 'path'" role="tabpanel" :id="`cp-tabpanel-path`" :aria-labelledby="`cp-tab-path`" class="mk-card">
          <div v-if="hasPath && pathId" class="cp-stage-meta cp-stage-meta--tools">
            <!-- 右组只留面板治理动作（⋯）。路径难度/体量/截止已收敛到「目标」页：
                 难度 unknown 对运营没有信息量，体量与截止在目标确认方案里已有同源读数。
                 「全部折叠」2026-12-06 已移进上方 Tab 栏右缘（与「仅看学习者」同一列）。 -->
            <span class="cp-path-head-right">
              <span v-if="hasPath && pathId" class="cp-path-acts" data-path-acts></span>
            </span>
          </div>
          <div v-if="!session" class="cp-cardbody">
            <MkSkeleton variant="rows" :count="2" :h="40" :radius="8" />
          </div>
          <template v-else>
            <!-- 路径层指针（2026-12-05）：整条路径上只要有未定论的建议，就在路径页顶给一行
                 带出处的定位链接。它不铺正文、不带底色，只回答「有没有、在哪节课」——
                 读者点一下就到那节课的总结，不必逐课翻。
                 只指最新一条：多节课各给过建议时，读者要的是「最近那次」；历次都在课表树的标记里。 -->
            <div v-if="latestAdvisoryLesson && currentAdvisoryMeta" class="cp-stage-meta cp-adv-ptr">
              <button type="button" class="cp-adv-ptr__btn" @click="jumpToAdvisoryLesson(latestAdvisoryLesson)">
                第 {{ lessonNumber(latestAdvisoryLesson.taskId) }} 课后有路径调整建议
                <span class="cp-adv-ptr__status">（{{ ADVISORY_STATUS_TEXT[latestAdvisoryLesson.advisoryStatus] || '待确认' }}）</span>
                · 定位查看 →
              </button>
            </div>
            <PathJourneyPanel
              v-if="hasPath && pathId"
              :path-id="pathId"
              :readonly="isRealMode"
              :task-sessions="taskSessionStates"
              @changed="loadPathStatus"
              @select-task="openPathLesson"
              @open-material="openPathMaterial"
            />
            <CockpitEmpty v-else-if="pathStatusFailed" tone="error" title="路径状态获取失败" description="路径状态没有读回来，请重试一次。" action-text="重试" @action="loadPathStatus" />
            <CockpitEmpty v-else-if="pathGenerationInProgress" title="路径正在生成" description="路径课程仍在生成，稍后会自动刷新，不需要手动操作。" />
            <CockpitEmpty v-else title="尚未生成学习路径" :description="pathEmptyHint" />
          </template>
        </section>

        <!-- Goal 对话（2026-12-05：卡头标题撤掉；2026-12-18：连「N 条对话 · 已确认」口径行也撤掉——
             对话本身、目标页签轮数与右栏确认态已经说清，不再在左栏顶贴一行占位复读。） -->
        <section v-if="activeTab === 'goal'" role="tabpanel" :id="`cp-tabpanel-goal`" :aria-labelledby="`cp-tab-goal`" class="mk-card">
          <!-- 目标页宽屏两栏（2026-11-30 用户走查 4K 留白）：左 60% 完整对话，右 40% 结构化
               目标确认方案。对话不再把整卡内容锁在 760px 左缘；右侧面板桌面端 sticky，复盘时
               「左看过程 → 右核结论」不必上下翻。窄屏 <1024px 自动回落上下单栏。 -->
          <!-- 右栏只要有内容（目标方案 或 学习者资料）就保留 320px 一列；
               两者都没有时才收成单栏，避免留一条空黑边。 -->
          <div class="cp-goal-grid" :class="{ 'cp-goal-grid--solo': !goalUnderstanding && !goalProposal && !goalUnderstood && !realMaterials.length }">
            <div class="cp-goal-convo">
              <!-- 目标对话自然生长（2026-10-31 四轮评审 R10）：固定高度滚动容器把第 9 条消息
                   削掉大半、12 条只露出 8 条——对话是本卡主体，去掉内部滚动让整卡随页面走，
                   全页走查/截图不再丢消息；课堂转录（cp-transcripts 原用法）保持定高滚动 -->
              <div class="cp-transcripts cp-transcripts--free" :class="{ 'cp-transcripts--review': isRealMode }">
                <!-- 未加载先骨架，不把「尚未加载」当「确实为空」（2026-10-06 审核 #47） -->
                <MkSkeleton v-if="!session" variant="rows" :count="3" :h="36" :radius="8" />
                <template v-else>
                  <template v-for="(message, index) in goalConversationMessages" :key="`goal-${index}`">
                    <article
                      v-if="!learnerOnly || message.role !== 'assistant'"
                      class="cp-transcript__message cp-goal-msg"
                      :class="message.role === 'assistant' ? 'is-teacher' : 'is-learner'"
                    >
                      <div class="cp-msg__body">
                        <!-- 左上角紧凑元数据（轮次 · 角色 · 时间），时间不再被正文甩到最右端。 -->
                        <header class="cp-msg__head cp-goal-msg__meta">
                          <span>第 {{ index + 1 }} 轮</span>
                          <i aria-hidden="true">·</i>
                          <span>{{ message.role === 'assistant' ? '目标助手' : isRealMode ? '学习者' : '虚拟学习者' }}</span>
                          <template v-if="message.at"><i aria-hidden="true">·</i><time
                            class="cp-msg__time"
                            :datetime="message.at"
                            :title="msgStamp(message.at)"
                          >{{ msgClock(message.at) }}</time></template>
                        </header>
                        <!-- 模型输出是 markdown（代码围栏/行内代码/粗体）：按产品同一套 markdown-it + DOMPurify 渲染 -->
                        <div class="cp-transcript__content" v-html="renderAiMessageHtml(message.content)"></div>
                      </div>
                    </article>
                    <p
                      v-if="index === goalProposalAnchorIndex"
                      class="cp-goal-event"
                      role="note"
                    >── 向学习者展示了目标确认面板 · 同步至方案预览 ──</p>
                    <p
                      v-if="index === goalConfirmAnchorIndex"
                      class="cp-goal-event cp-goal-event--confirmed"
                      role="note"
                    >── 学习者已确认方案，进入路径生成 ──</p>
                  </template>
                  <MkEmptyState
                    v-if="!goalConversationMessages.length"
                    title="尚未产生目标对话"
                    description="自动运行开始后，学习者与目标助手的对话会出现在这里。"
                  />
                </template>
              </div>
            </div>

            <!-- 右侧：C 端已了解的情况 + 目标确认方案 + 学习者资料（2026-12-17）。
                 2026-12-05：资料从「对话下方整块横向大卡」搬进右栏折叠项。三块**各自独立**——
                 资料不依赖目标方案是否存在（此前挂在 aside 里，没生成方案时资料整块凭空消失）。 -->
            <div v-if="goalProposal || goalUnderstanding || goalUnderstood || realMaterials.length" class="cp-goal-side">
              <GoalUnderstoodPanel v-if="goalUnderstood" :summary="goalUnderstood" />
              <aside v-if="goalProposal || goalUnderstanding" class="cp-goal-panel" aria-label="目标确认方案">
                <div class="cp-goal-panel__head">
                  <span class="cp-goal-panel__title">目标确认方案</span>
                  <span class="mk-badge" :class="goalConfirmed ? 'mk-badge--ok' : 'mk-badge--warn'">{{ goalPanelStateText }}</span>
                </div>
                <GoalProposalPanel
                  v-if="goalProposal"
                  :proposal="goalProposal"
                  readonly
                  embedded
                  :show-head="false"
                  :eyebrow="goalPanelStateText"
                  :title="'目标确认方案'"
                />
                <p v-else class="cp-goal-panel__empty">尚未生成目标确认方案。</p>
                <!-- C 端面板不含路径截止原文；管理台保留这一行补充（结构化截止日仍来自 path）。 -->
                <p v-if="pathDeadline.text" class="cp-goal-panel__deadline">截止 {{ pathDeadline.text }}</p>
              </aside>

              <!-- 学习者资料：默认折叠，需要核对时才展开。未绑定任何资料时整块不渲染。 -->
              <details v-if="realMaterials.length" class="cp-goal-mats" :class="{ 'cp-goal-mats--solo': !goalProposal && !goalUnderstanding && !goalUnderstood }">
                <summary class="cp-goal-mats__summary">
                  <span class="cp-goal-mats__title">学习者资料</span>
                  <span class="cp-goal-mats__count">{{ materialMetaText }}</span>
                </summary>
                <div class="cp-goal-mats__body">
                  <article v-for="m in realMaterials" :key="m.id" class="cp-mat">
                    <header class="cp-mat__head">
                      <span class="mk-badge mk-badge--sm mk-badge--muted">{{ m.originLabel }}</span>
                      <strong class="cp-mat__name" :title="m.name">{{ m.name }}</strong>
                      <span class="cp-mat__meta mono">{{ m.sizeText }}</span>
                      <button type="button" class="mk-link" title="读取存档全文" @click="openMaterialView(m)">查看全文</button>
                    </header>
                    <p v-if="m.subject" class="cp-mat__subject">{{ m.subject }}</p>
                    <p v-if="m.overview" class="cp-mat__overview">{{ m.overview }}</p>
                    <p v-else-if="!m.hasBrief" class="cp-mat__none" title="在目标对话或路径首次用到该资料时自动生成。">尚未生成资料理解摘要</p>
                    <div v-if="m.concepts.length" class="cp-mat__chips">
                      <span v-for="c in m.concepts" :key="c" class="mk-badge mk-badge--sm mk-badge--muted">{{ c }}</span>
                    </div>
                    <!-- 来源与时间：联网资料必须能点回原文（「这段话哪来的」是复盘时的第一反应）。 -->
                    <footer v-if="m.sourceUrl" class="cp-mat__foot">
                      <a
                        class="cp-mat__src" :href="m.sourceUrl"
                        target="_blank" rel="noopener noreferrer" :title="m.sourceUrl"
                      >来源 {{ m.sourceHost }}</a>
                    </footer>
                  </article>
                </div>
              </details>
            </div>
          </div>
        </section>

        <!-- 回合记录（仅虚拟会话，Goal 页）：Goal + 课堂按序合并的旅程表。真实会话的阶段面板
             已各自承载转录，同屏再列一张同样的表就是重复（2026-10-11「goal 阶段对话记录会和记录
             会不会重复了」）。2026-10-12 四页拆分：会话级卡片归位到所属阶段页，不再全页签复读。 -->
        <section v-if="!isRealMode && activeTab === 'goal' && turnRowsShown.length" class="mk-card">
          <div class="mk-card__head">
            <h3 class="mk-card__title">课堂回合</h3>
            <!-- 2026-11-30：不再在抬头写「N 条课堂对话」——表格行数已经给出同一读数。
                 2026-11-03 已撤除「目标段由对话卡全文呈现」的布局自述。 -->
          </div>
          <!-- 会话未加载（首载/切换会话）先给骨架：不得把「尚未加载」渲染成「暂无对话记录」（2026-10-06 审核 #47） -->
          <div v-if="!session" class="cp-cardbody"><MkSkeleton variant="rows" :count="4" :h="12" :radius="4" /></div>
          <!-- 列序对齐原型（# / 类型 / 内容 / …）：Token/耗时/解答分接口没有；时间列仅在有真实
               时间时渲染（消息体无时间戳时不摆一列「—」，2026-10-31 三轮评审） -->
          <div v-else-if="turnRowsShown.length" class="mk-table-scroll">
            <table class="mk-table cp-turns">
              <thead>
                <tr>
                  <th scope="col" class="cp-turns__num">#</th>
                  <th scope="col">类型</th>
                  <th scope="col" class="cp-turns__wrap">内容</th>
                  <th v-if="turnRowsHaveTime" scope="col">时间</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="(row, i) in turnRowsShown" :key="row.key">
                  <td class="mono cp-turns__num">{{ i + 1 }}</td>
                  <td><span class="mk-badge" :class="row.tone">{{ row.type }}</span></td>
                  <td class="cp-turns__wrap">{{ row.content }}</td>
                  <td v-if="turnRowsHaveTime" class="mono cp-turns__time">{{ row.time }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p v-else class="cp-none cp-turns-empty">本节课堂暂无已记录的对话回合。</p>
        </section>

        <!-- 学习者资料（2026-12-05 移到目标确认方案右栏的折叠项，见上方 aside）：
             它此前是对话下方的一整块横向大卡，把阅读主线下推近一屏。资料是背景信息，
             不该和对话抢主轴——现在默认收起，需要核对时才展开。 -->

        <!-- Learn 课堂（2026-12-05：卡头标题「教学课堂」撤掉，Tab 栏已写「学习」） -->
        <section v-if="activeTab === 'learning'" role="tabpanel" :id="`cp-tabpanel-learning`" :aria-labelledby="`cp-tab-learning`" class="mk-card">
          <!-- 未进入（○ 阶段还没走到）：不给灰掉不可点的课表树 + 右侧死黑空栏。
               那两样并排只会读成「这里有课但你打不开」，而实际是「还没开课」。
               2026-12-05 用户走查：一块居中轻空态说清事实即可。 -->
          <CockpitEmpty
            v-if="stepState('learning') === 'idle'"
            title="学习者尚未开始首节课"
            description="开课后，这里会显示课堂实录与作答回放。"
          />
          <!-- 无课程且无课堂数据时整卡收敛为单一空态（2026-10-31 三轮评审 P1：原左右两栏各渲染
               各的空态文字，左右错位并列读作两句话打架）。真实会话可能只有课堂转录/检查点而没有
               建课树（里程碑未建课）——此时不能藏掉课堂数据，对话独占整行展示。 -->
          <CockpitEmpty
            v-else-if="!lessonTree.length && !learnTimeline.length"
            title="尚未生成课程"
            :description="isRealMode ? '该真实会话暂无关联课程，生成学习路径并启动教学后会显示在这里。' : isBlackbox && isTerminal ? '本次黑盒运行已结束，未生成课程。' : isBlackbox ? '运行进入学习阶段后，课程目录与课堂实录会显示在这里。' : '生成学习路径并启动教学后，课程目录与课堂实录会显示在这里。'"
          />
          <!-- 双栏：左侧课程树 + 右侧对话；无树有数据时对话独占整行 -->
          <div v-else class="cp-learn-grid" :class="{ 'cp-learn-grid--notree': !lessonTree.length }">
            <!-- 左侧：里程碑 → 课程树（与总结页共用同一组件，2026-12-03） -->
            <CockpitLessonTree
              v-if="lessonTree.length"
              :groups="lessonTree"
              :active-task-id="viewedLesson?.taskId"
              label="选择课程"
              variant="learn"
              :number-of="lessonNumber"
              :is-disabled="learnLessonDisabled"
              :title-of="lessonActionTitle"
              @select="onLessonSelect"
            />
            <!-- 右侧工作区：左目录 + 对话。本课状态/阶段进度收成标题下的横向摘要条，
                 不再单开第 3 栏（2026-12-03：与总结页共用 240px + 1fr 双栏骨架）。 -->
            <div class="cp-learn-work">
            <div class="cp-learn-chat" :class="{ 'cp-learn-chat--review': isRealMode }">
              <div v-if="viewedLesson" class="cp-lesson-head">
                <div class="cp-lesson-head__main">
                  <span v-if="viewedLesson.state !== 'done'" class="cp-lesson-head__state" :data-state="viewedLesson.state">{{ lessonStateLabel(viewedLesson.state) }}</span>
                  <strong>第 {{ lessonNumber(viewedLesson.taskId) }} 课 · {{ viewedLesson.title }}</strong>
                  <span v-if="viewedLesson.state === 'done'" class="visually-hidden">已完成</span>
                </div>
                <!-- 里程碑名独占一行（2026-10-31 外部评审）：原与标题同行 baseline 排列，
                     长里程碑名被挤成两行短字；作副标题独立成行读感正常 -->
                <span v-if="viewedLesson.milestone" class="cp-lesson-head__ms">{{ viewedLesson.milestone }}</span>
                <span v-if="learnTimeline.length" class="cp-lesson-head__count">完整对话 · {{ learnTimeline.length }} 条</span>
                <!-- 本课有路径建议时给一行轻提示（2026-12-05 归位）：
                     课堂回放是读得最久的页面，不给指针的话运营不会想到去切总结页；
                     但不能占独立横幅高度，所以并进标题区做一行弱字 + 链接。
                     建议本体只在那节课的 04 总结 里，这里不做第二份正文。 -->
                <button
                  v-if="viewedLesson.hasAdvisory"
                  type="button"
                  class="cp-lesson-head__adv"
                  :title="ADVISORY_STATUS_TEXT[viewedLesson.advisoryStatus] || '待确认'"
                  @click="jumpToAdvisoryLesson(viewedLesson)"
                >本课后有 1 条路径调整建议 · <span class="cp-lesson-head__adv-link">看总结 →</span></button>
              </div>
              <!-- 本课状态横条（2026-12-03）：知识点 + 阶段进度 + 总结入口压成标题下一行，
                   把原第 3 栏的 300px 还给对话与白板。 -->
              <div v-if="viewedLesson || knowledgeRows.length" class="cp-lesson-bar" aria-label="本课状态与阶段进度">
                <span class="cp-lesson-bar__label">本课知识状态</span>
                <!-- 2026-12-08 走查：`已掌握 0/2` 紧挨着 79% / 90% 会被读成「数字错了」。
                     这两个是不同维度：「已掌握」数的是平台 status=mastered，"%" 是 progress 读数。
                     阈值与图例同源在 graphSemantics（0.8 已掌握 / 0.45 记忆偏弱），但**本条的
                     已掌握仍只认 status**——不改成按百分比判，否则又会出现第三种读法。
                     口径写在 title 里（可见位只加一句短注，不铺解释型长文）。 -->
                <span
                  v-if="knowledgeRows.length"
                  class="cp-lesson-bar__count"
                  title="「已掌握」按平台状态计数（status=mastered），与同一行的百分比（progress 读数）是两个维度：进度到 90% 但状态仍是「学习中」时不计入已掌握。"
                >已掌握 {{ knowledgeMasteredCount }}/{{ knowledgeRows.length }}</span>
                <span
                  v-if="knowledgeRows.length && knowledgeMasteredCount < knowledgeRows.length"
                  class="cp-lesson-bar__note cp-lesson-bar__note--hint"
                >按状态计，非按进度</span>
                <div v-if="knowledgeRows.length" class="cp-know-list">
                  <span v-for="k in knowledgeRows" :key="k.name" class="cp-know-pill" :title="k.name">
                    <span class="cp-know-pill__name">{{ k.name }}</span>
                    <span class="cp-know-state" :data-tone="k.statusTone">{{ k.statusLabel || k.value }}</span>
                    <b v-if="k.statusLabel" class="cp-know-pill__val mono">{{ k.deltaText || k.value }}</b>
                  </span>
                </div>
                <span v-else class="cp-lesson-bar__note">本课暂无知识状态记录</span>
                <span class="cp-lesson-bar__spacer" aria-hidden="true"></span>
                <span v-if="viewedStage" class="cp-lesson-bar__stage" :title="viewedStage.title">阶段 {{ viewedStage.stageNumber }} · {{ viewedStage.done }}/{{ viewedStage.total }} 课</span>
                <!-- 与总结步点 / 总结课表同一判据（lessonHasSummary）：不能一边全局数到 2 篇、
                     一边在课头写「本课尚未生成总结」（2026-12-21 R10 路径详情）。 -->
                <button v-if="viewedLesson && viewedLessonHasSummary" type="button" class="mk-link cp-lesson-bar__link" @click="openViewedLessonWrapup">查看本课总结 →</button>
                <span v-else-if="viewedLesson" class="cp-lesson-bar__note">本课尚未生成总结</span>
              </div>
              <!-- 加载态用骨架，禁止纯文字（T2 硬约束；2026-10-06 审核 #47） -->
              <MkSkeleton v-if="teachingDetailLoading" variant="rows" :count="3" :h="12" :radius="4" />
              <!-- 单课总结不在此渲染（2026-10-12 二次拍板「总结就单独总结」）：总结只住总结页签，
                   本列只放课堂对话；要总结去总结页点对应课。 -->
              <template v-if="learnTimeline.length">
                <template v-for="entry in learnTimeline" :key="entry.key">
                  <div v-if="learnStageByKey.get(entry.key)" class="cp-stage">
                    <span class="cp-stage__dot" aria-hidden="true"></span>
                    <span class="cp-stage__label">{{ learnStageByKey.get(entry.key) }}</span>
                  </div>
                  <article v-if="entry.message" class="cp-transcript__message" :class="entry.message.role === 'assistant' ? 'is-teacher' : (isRealMode ? 'is-learner is-real-learner' : 'is-learner')">
                    <!-- 真实课堂复盘不再用「师 / 学」单字头像 + 文字角色复读（2026-11-30），
                         角色只由标题行的「教师 / 学习者」表达；虚拟会话保留头像作为运行态标识。 -->
                    <span v-if="!isRealMode" class="cp-msg__avatar" aria-hidden="true">{{ entry.message.role === 'assistant' ? '师' : isRealMode ? '学' : '虚' }}</span>
                    <div class="cp-msg__body">
                      <header class="cp-msg__head">
                        <span>{{ entry.message.role === 'assistant' ? '教师' : isRealMode ? '学习者' : '虚拟学习者' }}</span>
                        <time
                          v-if="entry.at"
                          class="cp-msg__time"
                          :datetime="new Date(entry.at).toISOString()"
                          :title="msgStamp(entry.at)"
                        >{{ msgClock(entry.at) }}</time>
                      </header>
                      <div v-if="entry.message.content" class="cp-transcript__content" v-html="renderAiMessageHtml(entry.message.content)"></div>
                      <!-- 课堂视觉产物：与学习者侧同一套确定性渲染（mermaid + 多图型 SVG），
                           运营在座舱里能直接看到老师当时摆的图，而不是只看到「见图」二字。 -->
                      <div v-if="entry.message.figures?.length" class="cp-board-update">
                        <span class="cp-board-update__label">白板更新</span>
                        <span
                          v-if="entry.message.figures.some((f) => f.supersededBy)"
                          class="cp-board-update__label"
                        >已被后续版替代（审计快照）</span>
                      </div>
                      <TeachingDiagram
                        v-for="(diagram, di) in entry.message.diagrams"
                        :key="`${entry.key}-d${di}`"
                        :code="String(diagram.code || '')"
                        :caption="diagram.caption || null"
                      />
                      <TeachingFigure
                        v-for="(figure, fi) in entry.message.figures"
                        :key="`${entry.key}-f${fi}`"
                        :figure="figure"
                      />
                    </div>
                  </article>
                  <!-- 检查点：题目/作答/判分。题目走结构化通道、不进聊天逐字稿，所以按时间插回
                       它发生的那一回合（2026-10-19 用户走查「不符合课堂阅读顺序」）；
                       2026-10-22 归并保留：同 checkpointId 只渲染最新裁决并标尝试次数。 -->
                  <div v-else-if="entry.checkpoint" class="cp-checkpoint cp-checkpoint--inline">
                    <!-- 2026-11-11 用户「题目呢」：先出题头（检查点/题型/判分），再出题干与选项。
                         此前只看得到题干与「我的答案：A」，A/B/C/D 各写了什么无处可查。 -->
                    <div class="cp-checkpoint__meta">
                      <!-- 判分标（2026-12-05 Quiet UI）：通过是**常态**，不该举一枚亮绿实心块；
                           只有「未通过」是真异常，保留警示色。三档现在都是软标，绿底撤掉。 -->
                      <span class="mk-badge" :class="entry.checkpoint.passed === true ? 'mk-badge--muted' : entry.checkpoint.passed === false ? 'mk-badge--warn' : 'mk-badge--muted'">{{ entry.checkpoint.passed === true ? '通过' : entry.checkpoint.passed === false ? '未通过' : '未判分' }}</span>
                      <span v-if="entry.checkpoint.attempts != null && entry.checkpoint.attempts > 1" class="cp-checkpoint__tag">尝试 {{ entry.checkpoint.attempts }} 次</span>
                      <span class="cp-checkpoint__kind">检查点</span>
                      <span class="cp-checkpoint__tag">{{ checkpointTypeLabel(entry.checkpoint.type) }}</span>
                      <span v-if="entry.checkpoint.judgedBy" class="cp-checkpoint__tag">判分 {{ checkpointJudgedByLabel(entry.checkpoint.judgedBy) }}</span>
                      <span v-if="entry.checkpoint.understanding != null" class="cp-checkpoint__tag" title="AI 对本次作答的理解度估计">理解度 {{ Math.round(entry.checkpoint.understanding * 100) }}%</span>
                      <span v-if="entry.checkpoint.conceptName" class="cp-checkpoint__concept">{{ entry.checkpoint.conceptName }}</span>
                      <time
                        v-if="entry.checkpoint.submittedAt"
                        class="cp-checkpoint__time"
                        :datetime="String(entry.checkpoint.submittedAt)"
                        :title="msgStamp(entry.checkpoint.submittedAt)"
                      >{{ msgClock(entry.checkpoint.submittedAt) }}</time>
                      <span
                        v-if="!entry.checkpoint.options?.length && entry.checkpoint.selectedOptionIds?.length"
                        class="cp-checkpoint__tag"
                      >学习者选择 {{ entry.checkpoint.selectedOptionIds.join('、') }}</span>
                    </div>
                    <p class="cp-checkpoint__q">{{ entry.checkpoint.question || entry.checkpoint.title || '（无题干）' }}</p>
                    <ul v-if="entry.checkpoint.options?.length" class="cp-checkpoint__opts" aria-label="选项">
                      <li
                        v-for="(opt, oi) in entry.checkpoint.options"
                        :key="opt.id || oi"
                        class="cp-checkpoint__opt"
                        :class="{ 'cp-checkpoint__opt--picked': isPickedOption(entry.checkpoint, opt.id) }"
                      >
                        <span class="cp-checkpoint__opt-id">{{ opt.id || String.fromCharCode(65 + oi) }}.</span>
                        <span class="cp-checkpoint__opt-text">{{ opt.text || '（选项文本缺失）' }}</span>
                        <span v-if="isPickedOption(entry.checkpoint, opt.id)" class="cp-checkpoint__opt-mark">学习者选择</span>
                      </li>
                    </ul>
                    <!-- 简答作答合并进卡片（2026-11-30）：原「我的答案」气泡在题干卡上方单独出现，
                         读起来像先作答后出题；现在由 mergeLearnTimeline 收进本卡，按题干→答案→判分顺序读。
                         有选项时答案由选中项高亮表达，不重复贴整句。 -->
                    <p
                      v-if="entry.checkpoint.answerText && (!entry.checkpoint.options?.length || !entry.checkpoint.selectedOptionIds?.length)"
                      class="cp-checkpoint__answer"
                    ><span class="cp-checkpoint__answer-label">我的答案</span>{{ checkpointAnswerText(entry.checkpoint.answerText) }}</p>
                  </div>
                </template>
              </template>
              <p v-else-if="teachingDetailFailed && !learnTimeline.length" class="cp-degrade">教学记录获取失败 <button type="button" class="mk-link" @click="loadTeachingDetail(selectedTeachingSessionId)">重试</button></p>
              <p v-else-if="!viewedLesson" class="cp-none">尚未选择课程。</p>
              <p v-else-if="!learnTimeline.length" class="cp-none">{{ learnEmptyHint }}</p>

            </div>
            </div>
          </div>
        </section>

        <!-- 总结（2026-12-05：卡头整块撤掉——标题「学习总结」与 Tab 栏的「总结」重复，
             那句「学习者资料在目标页」也一并删：资料已收进目标页右侧折叠项，
             不再需要跨页指路；指向一个「本来就在同屏」的东西只会让读者多跳一次）。 -->
        <SessionWrapupPane
          v-if="activeTab === 'wrapup'"
          :step-state="stepState"
          :lesson-tree="lessonTree"
          :selected-wrapup-lesson="selectedWrapupLesson"
          :lesson-number="lessonNumber"
          :wrapup-lesson-disabled="wrapupLessonDisabled"
          :wrapup-lesson-title="wrapupLessonTitle"
          :on-wrapup-select="onWrapupSelect"
          :wrapup-source-line="wrapupSourceLine"
          :current-advisory-meta="currentAdvisoryMeta"
          :wrapup-metric-cards="wrapupMetricCards"
          :wrapup-control-items="wrapupControlItems"
          :wrapup-distress-text="wrapupDistressText"
          :wrapup-lesson-rows="wrapupLessonRows"
          :summary-lesson-wrapup="summaryLessonWrapup"
          :teaching-detail-loading="teachingDetailLoading"
          :wrapup-source-badge="wrapupSourceBadge"
          :lesson-evaluation-parts="lessonEvaluationParts"
          :knowledge-status-text="KNOWLEDGE_STATUS_TEXT"
          :knowledge-state-tone="knowledgeStateTone"
          :knowledge-bar-tone="knowledgeBarTone"
          :teaching-detail-failed="teachingDetailFailed"
          :wrapup-empty-hint="wrapupEmptyHint"
          :session="session"
        />

        <!-- 终局评估面板已随裁判独立面移除（2026-09-27）：报告仍在会话数据里，独立评审面为 /api/admin/session-audits -->

        <!-- 会话级卡片已按「四页拆分」归位到所属阶段页（2026-10-12 用户拍板「拆成四个页面，独立的」）：
             回合记录（虚拟）与学习者资料 → Goal 页；知识状态更新 → Learn 页。
             原共享 .cp-detail-grid（四页签底下复读同一坨 1371px 卡片）随之退役。 -->

        <!-- 会话数据包横条已撤（2026-11-30）：每个页签底部都浮一条「会话数据包 / 查看原始数据」
             打断收尾，且与右上角新增的「原始数据」出口重复。整包 JSON 仍在页头弹层，
             复制完整 JSON 留在弹层底部。 -->
      </main>

      <!-- ===== 右列：阶段卡（按当前阶段） =====
           会话日志与诊断轨迹已迁到默认收起的右侧抽屉（2026-11-30），
           真实会话不再渲染常驻右栏，课表 / 课堂正文 / JSON 预览拿回整宽。 -->
      <SessionSidebar
        v-if="showSidebar"
        v-model:friction-budget="frictionBudget"
        v-model:sim-model="simModel"
        v-model:experiment-arm="experimentArm"
        v-model:extension-probe="extensionProbe"
        v-model:advisory-response="advisoryResponse"
        :active-tab="activeTab"
        :is-real-mode="isRealMode"
        :is-blackbox="isBlackbox"
        :has-path="hasPath"
        :path-generation-failed="pathGenerationFailed"
        :path-generation-in-progress="pathGenerationInProgress"
        :goal-converged="goalConverged"
        :path-milestones-view="pathMilestonesView"
        :path-review-status="pathReviewStatus"
        :path-review-decision="pathReviewDecision"
        :path-review-decision-label="pathReviewDecisionLabel"
        :path-review-status-label="pathReviewStatusLabel"
        :path-review-time="pathReviewTime"
        :path-review-reaction="pathReviewReaction"
        :path-review-concern="pathReviewConcern"
        :path-review-changes="pathReviewChanges"
        :path-review-replan="pathReviewReplan"
        :review-path-disabled="reviewPathDisabled"
        :review-path-title="reviewPathTitle"
        :accept-path-visible="acceptPathVisible"
        :accept-path-disabled="acceptPathDisabled"
        :accept-path-title="acceptPathTitle"
        :replan-path-visible="replanPathVisible"
        :replan-path-disabled="replanPathDisabled"
        :replan-path-title="replanPathTitle"
        :autopilot-health="autopilotHealth"
        :session-status-label="sessionStatusLabel"
        :autopilot-result-text="autopilotResultText"
        :autopilot-running="autopilotRunning"
        :autopilot-status="autopilot.status"
        :autopilot-driver="autopilotDriver"
        :stage-done="stageDone"
        :stage-active="stageActive"
        :stage-mini-status="stageMiniStatus"
        :stage-label="stageLabel"
        :is-terminal="isTerminal"
        :show-path-readiness="showPathReadiness"
        :path-readiness-tone="pathReadinessTone"
        :path-readiness-text="pathReadinessText"
        :available-models="liveApiConfig?.availableModels || []"
        :friction-saving="frictionSaving"
        :sim-model-saving="simModelSaving"
        :sim-flags-saving="simFlagsSaving"
        v-model:run-open="sidebarOpen.run"
        :has-wrapup="hasWrapup"
        :lesson-tree="lessonTree"
        :act="act"
        :save-friction="saveFriction"
        :save-model="saveModel"
        :save-sim-flags="saveSimFlags"
      >
        <template #blackbox>
          <SessionBlackboxPane
            v-if="isBlackbox"
            :is-blackbox="isBlackbox"
            :blackbox-run-tone="blackboxRunTone"
            :is-terminal="isTerminal"
            :blackbox-run-stage-text="blackboxRunStageText"
            :blackbox-run-phase="blackboxRunPhase"
            :blackbox-failure-text="blackboxFailureText"
            :blackbox-step-text="blackboxStepText"
            :blackbox-elapsed-text="blackboxElapsedText"
            :blackbox-heartbeat-text="blackboxHeartbeatText"
            :blackbox-ended-text="blackboxEndedText"
            :blackbox-outcome-text="blackboxOutcomeText"
            :goal-round-text="goalRoundText"
            :blackbox-trace-count="blackboxTraceCount"
            :blackbox-stalled="blackboxStalled"
            :blackbox-idle-hint="blackboxIdleHint"
            :open-logs-drawer="openLogsDrawer"
            :go-exec-logs="goExecLogs"
          />
        </template>
      </SessionSidebar>
    </div>

    <!-- 会话日志 / 诊断轨迹抽屉（2026-11-30）：原 340px 常驻右栏在「学习」页签把
         课表 + 课堂正文 + 日志挤成三栏；改为默认收起的右侧抽屉，展开宽度足够读日志原文 JSON。 -->
    <SessionLogsDrawer
      v-model:logs-drawer-tab="logsDrawerTab"
      v-model:log-phase-filter="logPhaseFilter"
      :logs-drawer-open="logsDrawerOpen"
      :is-real-mode="isRealMode"
      :is-terminal="isTerminal"
      :session="session"
      :has-trace-flows="hasTraceFlows"
      :logs-failed="logsFailed"
      :log-phases="logPhases"
      :filtered-logs="filteredLogs"
      :log-follows-bottom="logFollowsBottom"
      v-model:log-box="logBox"
      :unified-timeline="unifiedTimeline"
      :referee-trace="refereeTrace"
      :referee-trace-views="refereeTraceViews"
      :referee-trace-count="refereeTraceCount"
      :private-state-trace="privateStateTrace"
      :private-state-trace-count="privateStateTraceCount"
      :close-logs-drawer="closeLogsDrawer"
      :load-logs="loadLogs"
      :on-log-scroll="onLogScroll"
      :scroll-to-bottom="scrollToBottom"
      :on-drawer-tab-keydown="onDrawerTabKeydown"
      :select-stage-tab="selectStageTab"
    />

    <!-- 资料全文弹层（2026-10-12 走查「只能看到简介吗」）：控制台列表载荷刻意不含正文
         （单份可达 10 万字），全文点开才取。外壳走共享 .mk-modal 原语，开合四件套
         （Esc/遮罩/焦点陷阱/滚动锁）同 PathJourneyPanel 任务弹层。 -->
    <SessionMaterialModal
      :material-view="materialView"
      :close-material-view="closeMaterialView"
      :retry-material-view="retryMaterialView"
    />

    <!-- 原始会话数据弹层（2026-10-18）：排查用整包载荷，开合四件套同资料全文弹层 -->
    <SessionRawModal
      :raw-open="rawOpen"
      :raw-json-full="rawJsonFull"
      :raw-json-length="rawJsonLength"
      :close-raw="closeRaw"
      :copy-raw-json="copyRawJson"
    />
    </template>
  </div>
</template>


<script setup lang="ts">
import { computed, getCurrentInstance, ref } from 'vue'
import { Check } from 'lucide-vue-next'
import { stageLabel } from './cockpitFormat'
import { lessonStateLabel } from './cockpitLessons'
import { stageFlow } from './cockpitStages'
import { renderAiMessageHtmlCached as renderAiMessageHtml } from '@/utils/sanitize'
import MkDetailHero from '@/components/mk/MkDetailHero.vue'
import MkSkeleton from '@/components/mk/MkSkeleton.vue'
import MkEmptyState from '@/components/mk/MkEmptyState.vue'
import TeachingDiagram from '@/components/TeachingDiagram.vue'
import TeachingFigure from '@/components/TeachingFigure.vue'
import GoalProposalPanel from '@/components/goal/GoalProposalPanel.vue'
import GoalUnderstoodPanel from './session-cockpit/GoalUnderstoodPanel.vue'
import PathJourneyPanel from './PathJourneyPanel.vue'
import CockpitLessonTree from './CockpitLessonTree.vue'
import CockpitEmpty from './session-cockpit/CockpitEmpty.vue'
import SessionBlackboxPane from './session-cockpit/SessionBlackboxPane.vue'
import SessionWrapupPane from './session-cockpit/SessionWrapupPane.vue'
import SessionSidebar from './session-cockpit/SessionSidebar.vue'
import SessionLogsDrawer from './session-cockpit/SessionLogsDrawer.vue'
import SessionMaterialModal from './session-cockpit/SessionMaterialModal.vue'
import SessionRawModal from './session-cockpit/SessionRawModal.vue'
import { useSessionWorkspace } from '@/composables/session/useSessionWorkspace'
import { useSessionTimeline } from '@/composables/session/useSessionTimeline'
import { useSessionDerivations } from '@/composables/session/useSessionDerivations'
import { useSessionComposer } from '@/composables/session/useSessionComposer'

/* ===== 会话驾驶舱外壳：单一实例状态由四个组合式承载（工作区 / 时间线 / 呈现派生 / 编排），
   子组件只消费 props（见 session-cockpit/）。DOM 层级、class/testid 与事件契约与原实现一致。 ===== */
const ws = useSessionWorkspace()
const tl = useSessionTimeline(ws)
const d = useSessionDerivations(ws, tl)
const cmp = useSessionComposer(ws)

const {
   activeTab, advisoryResponse, assistedAutopilotLabel, autopilot, autopilotDriver, autopilotHealth,
   autopilotQueued, autopilotResultText, autopilotRunning, autopilotStartDisabled, autopilotStartTitle,
   autopilotStopping, blackboxCanStart, blackboxControlNote, blackboxElapsedText, blackboxEndedText, blackboxFailureText,
   blackboxHeartbeatText, blackboxIdleHint, blackboxOutcomeText, blackboxRerunTitle, blackboxRunPhase, blackboxRunStageText,
   blackboxRunTone, blackboxStalled, blackboxStartLabel, blackboxStartTitle, blackboxStepText,
   blackboxTraceCount, budgetBadgeCls, budgetUsage, busy, closeLogsDrawer, closeMaterialView,
   closeRaw, copyRawJson, experimentArm, extensionProbe, filteredLogs, frictionBudget,
   frictionSaving, goExecLogs, goSessionAudit, goalConverged, goalConversationMessages, goalRoundText,
   hasLearningProgress, hasPath, hasTraceFlows, hasWrapup, isBlackbox, isInterruptedTerminal, isRealMode,
   isTerminal, learnAutoTurnCap, learnEmptyHint, learnLessonDisabled, lessonActionTitle,
   lessonNumber, lessonTree, lifeControlsDanger, lifeControlsNormal, liveApiConfig, loadLogs, loadPathStatus,
   loadTeachingDetail, logBox, logFollowsBottom, logPhaseFilter, logPhases, logsDrawerOpen,
   logsDrawerTab, logsFailed, materialView, modeText, onDrawerTabKeydown, onLessonSelect,
   onLogScroll, onStepKeydown, onWrapupSelect, openLogsDrawer, openMaterialView, openPathLesson,
   openPathMaterial, openViewedLessonWrapup, pathDeadline, pathEmptyHint, pathGenerationFailed,
   pathGenerationInProgress, pathId, pathMilestonesView, pathProgressText, pathReadinessText,
   pathReadinessTone, pathReviewChanges, pathReviewConcern, pathReviewDecision, pathReviewDecisionLabel,
   pathReviewReaction, pathReviewReplan, pathReviewStatus, pathReviewStatusLabel, pathReviewTime,
   pathStatusFailed, privateStateTrace, privateStateTraceCount, rawJsonFull, rawJsonLength, rawOpen,
   refereeTrace, refereeTraceCount, refereeTraceViews, refresh, retryMaterialView, runCockpitAction,
   scoreText, scrollToBottom, selectStageTab, selectedTeachingSessionId, selectedWrapupLesson, session,
   sessionId, sessionLoadFailed, sessionStatusLabel, showPathReadiness, showSidebar, sidebarOpen,
   simClock, simFlagsSaving, simModel, simModelSaving, saveSimFlags, stageActive, stageDone, stageMiniStatus,
    taskSessionStates, teachingDetailFailed, teachingDetailLoading, timeoutReadout, unifiedTimeline, viewedLesson, viewedLessonHasSummary, wrapupEmptyHint, wrapupLessonDisabled,
   wrapupLessonRows, wrapupLessonTitle, wrapupSourceBadge, wrapupSourceLine,
} = ws

/* 结算失败人工重试入口（B-08）：只在 finalization_failed 明确可恢复时露出；
   用实例上的 $router 而非 setup 期 useRouter()，保证无 router 的只读测试挂载不产生注入告警。 */
const componentInstance = getCurrentInstance()
const retryableFinalization = computed(() => String(session.value?.status || '') === 'finalization_failed')

function goFinalizationRetry() {
  const id = String(sessionId.value || '').trim()
  // 2026-12-17：运维工具收进系统设置 tools 页签；旧 /admin/ops-tools 仍有路由改投，这里走新地址
  const target = { path: '/admin/system-settings', query: { tab: 'tools', ...(id ? { sessionId: id } : {}) } }
  const router = (componentInstance?.appContext.config.globalProperties as {
    $router?: { push: (to: typeof target) => Promise<unknown> }
  } | undefined)?.$router
  if (router) void router.push(target)
  else window.location.assign(target.path + (id ? '?sessionId=' + encodeURIComponent(id) : ''))
}

const {
   checkpointAnswerText, checkpointJudgedByLabel, checkpointTypeLabel, goalConfirmAnchorIndex, goalConfirmed,
   goalPanelStateText, goalProposal, goalProposalAnchorIndex, goalUnderstanding, goalUnderstood, isPickedOption,
   learnStageByKey, learnTimeline, learnerOnly, msgClock, msgStamp, turnRowsHaveTime, turnRowsShown,
} = tl

const {
   ADVISORY_STATUS_TEXT, KNOWLEDGE_STATUS_TEXT, currentAdvisoryMeta, extensionObservability, extensionRuntime,
   heroAvatar, heroStatusText, heroStatusTone, heroSub, heroTitle, heroUsesPathTitle, jumpToAdvisoryLesson,
   knowledgeBarTone, knowledgeMasteredCount, knowledgeRows, knowledgeStateTone, latestAdvisoryLesson,
   lessonEvaluationParts, materialMetaText, pathProgressRepeatedInStepper, realMaterials, statusTitle,
   stepMetaParts, stepState, stepTileTitle, stuckAttribution, summaryLessonWrapup, viewedStage,
   wrapupControlItems, wrapupDistressText, wrapupMetricCards,
} = d

const {
   acceptPathDisabled, acceptPathTitle, acceptPathVisible, act, advancePathDisabled, advancePathTitle,
   clampLearnAutoTurnCap, goalAutoDisabled, goalAutoTitle, goalStepDisabled, goalStepTitle, learnAutoDisabled,
   learnAutoTitle, learnStepDisabled, learnStepTitle, replanPathDisabled, replanPathTitle, replanPathVisible,
   resetLearningDisabled, resetLearningTitle, resetPathDisabled, resetPathTitle, reviewPathDisabled,
   saveFriction, saveModel,
   reviewPathTitle, startLearningDisabled, startLearningTitle, wrapupDisabled, wrapupTitle,
} = cmp

const retrying = ref(false)
async function retrySessionLoad() {
  retrying.value = true
  try { await refresh() } finally { retrying.value = false }
}
</script>

<style scoped>
/* ===== Top bar ===== */
/* 页面级：会话对话区的高度口径（单一来源，三处消费——Goal 转录 / 课堂课程树 / 课堂对话列）。
   口径与来历见下方「Learn 双栏」注释。 */
.cp {
  gap: 0;
  --cp-class-h: clamp(560px, calc(100dvh - 140px), 1100px);
}
.cp-load-error { flex: 1 1 auto; display: flex; align-items: center; justify-content: center; min-height: 60vh; }
/* 2026-12-05 走查：本页保留 .mk-page--fill 的「顶栏 / 步条固定」，但内容高度不再被视口钉死。
   宿主 .mshell__content 给页面根设了 flex:1 + overflow-y:auto，配合本页原先的
   height:100% / overflow:hidden，「学习 / 总结」的长内容只能在内部固定框里滚（双滚动条）：
   鼠标停在正文上滚到底不会带动页面，教学课堂最后一屏被视口底边硬切。
   这里把滚动权收回到页面根自己（overflow-y:auto），高度按内容走：
   内容长时由这条主滚动条承担，短时由主从外框的 min-height 兜住视口底线。 */
.cp.mk-page--fill {
  height: auto;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
}
/* 危险动作前的分区线：只做视觉缓冲，不给红色块加粗——删除仍是按钮尺寸，不能变成主按钮 */
.cp-hero__danger-sep {
  width: 1px;
  height: 18px;
  flex: none;
  background: var(--mk-line);
}

/* ===== 统一控制台（阶段 tab + 该阶段操作，置顶汇聚） ===== */
/* 教学建议条（原型 .note--warn 词表：琥珀软底 + amber 字，micro 级）；位于 hero 之下、控制台之上 */
.cp-advisory {
  display: flex; align-items: baseline; gap: var(--wf-space-2);
  margin: 12px 0 0; padding: 10px 12px;
  border-radius: var(--wf-radius-md);
  background: var(--mk-amber-bg); color: var(--mk-amber);
  font-size: var(--mk-fs-micro); line-height: 1.65;
}
/* 建议正文的收起/展开那套壳已随 2026-12-05 归位退役（黄条本身就是被撤掉的东西）。
   剩下的 .cp-advisory 只服务运行时横幅（延伸课观测 / 卡住归因 / 超时读数），其中文本不做省略。 */
.cp-advisory__text { min-width: 0; flex: 1 1 auto; }
/* 课时健康读数条（P1#7）：发丝线分隔、label faint、读数 mono 等宽 */
.cp-advisory .mk-badge { flex: none; }

.cp-headpanel {
  flex: 0 0 auto;
  margin: 0 0 2px;
  padding: 16px 20px;
}
/* 有控制台时卡片底部由控制台自带的 8px 内衬收口（工具行全宽、上发丝线） */
.cp-headpanel:has(> .cp-console) { padding-bottom: 0; }
.cp-headpanel > .cp-hero { margin: 0; }
/* 控制台原先是独立圆角描边条（与 hero、左卡、右卡三层壳）；2026-12-17 归一后
   并入头部面板，成为同卡内的全宽工具行：只留上发丝线，不再自带外框。 */
.cp-console {
  display: flex;
  align-items: center;
  gap: var(--wf-space-3);
  flex-wrap: wrap;
  margin: 12px -20px 0;
  padding: 8px 20px;
  border-top: 1px solid var(--mk-line);
  background: transparent;
  box-shadow: none;
}
.cp-console__actions { display: flex; align-items: center; gap: var(--wf-space-2); flex-wrap: wrap; }
.cp-console__sep { width: 1px; height: 18px; background: var(--mk-line); flex-shrink: 0; }

.cp-console__note { font-size: var(--mk-fs-micro); color: var(--mk-faint); }

/* ===== 原型 renderSessionDetail 骨架：hero / 教学闭环 .loop / 阶段推进 .stepper / 双栏 ===== */
/* hero 不自加上边距（2026-12-06 全站走查）：页面 gap 为 0，页名与其余详情页同一 y。
   2026-12-10：本页第二条头（cp-topbar）撤掉后，这里不再需要为它留气。 */
.cp-hero { margin: 0 2px; }
/* 会话 ID meta（pills 行内 mono 小字，2026-10-04 P2-7）：主标题已让位给会话主题，
   ID 不再以 24px/700 出现；meta 弱化为 muted 微字号，全量 ID 走 title */
.cp-hero__id { font-size: var(--mk-fs-micro); font-weight: 400; color: var(--mk-muted); }
/* 学习者徽章兼入口（2026-11-09 合并）：徽章外形不变，可点后补悬停/焦点反馈 */
/* 卡体（mk-card 头下内容衬距；mk 原语无 .mk-card__body，用本页局部类） */
.cp-cardbody { padding: 14px 16px 16px; }
/* 路径卡头右组：meta 与面板治理动作同排；面板 Teleport 进来的 ⋯ 就落在这里 */
.cp-path-head-right { display: inline-flex; align-items: center; gap: var(--wf-space-2); }
.cp-path-acts { display: inline-flex; align-items: center; }

/* .cp-loop 一族 2026-10-19 随「教学闭环定位」卡下线（用户走查「这不重复吗」→ 拍板删卡）：
   它前四环读的是本卡下方 stepper 的同一对 stageDone/stageActive，只换了套更长的阶段名
   （目标对话/路径规划/教学回合/课后评估 ↔ stageLabel 的目标/路径/学习/总结），第五环
   「记忆复习」会话里没有对应阶段、恒「未进入」，即整卡不含 stepper 之外的任何会话状态。
   五环闭环该在的地方是有真实读数与下钻的平台总览、以及带每阶段累计会话数的画像详情。 */

/* 阶段推进 · 紧凑分段步骤条（2026-11-09 头部降噪重构）：外层卡与卡头全部撤除，
   四枚瓦片压成一行（状态点 + 阶段名 + 一个核心读数同行），整条高约 40px——
   此前「大卡套四张小卡」占 ~140px，把下方对话与右侧会话日志挤到下半屏。
   步点即阶段页签（role=tablist/tab 不变，键盘导航与 aria 关系原样保留）。 */
/* ===== 阶段切换：一体式单行 Tab 栏（2026-12-05）=====
   与全站页签（运营中心 / Skill 详情 / 系统设置）同一套语言：底部 2px 主题蓝下划线 +
   当前项纯白 600 字重；未选中项只留中性文字。整圈蓝框、独立状态胶囊、格间箭头全部撤掉。
   高度不再写死（2026-12-06 全站走查）：原先 min-height 44 / 字级 body，在 1080p 比
   同位置的其他页签条（.mk-subtabs / .tabs，≈39.5）高出 4px，到 4K 反而更矮
   （body 18px 的字撑不开写死的 44，而 .mk-subtabs 跟着字号长到 46）。
   现改为与 .mk-subtab 同一配方：9px 上下衬 + micro 字级，高度随字号同比抬，
   四个详情页的页签条在同一 y、同一高。 */
.cp-steptabs {
  display: flex; align-items: stretch; gap: var(--wf-space-1);
  margin-top: 10px; padding: 0 2px;
  border-bottom: 1px solid var(--mk-line);
}
/* 2026-12-12 窄屏走查：四枚阶段页签在 390 宽下合计约 416px，默认 overflow:visible 被卡片裁掉，
   第 4 枚「总结」完全点不到。窄屏改为横向滚动（隐藏滚动条），桌面宽度不产生滚动。 */
@media (max-width: 768px) {
  .cp-steptabs { overflow-x: auto; scrollbar-width: none; }
  .cp-steptabs::-webkit-scrollbar { display: none; }
}
.cp-steptab {
  position: relative; flex: 0 0 auto;
  display: inline-flex; align-items: center; gap: var(--wf-space-1);
  padding: 9px 12px;
  border: 0; background: transparent;
  /* 2026-12-12 走查（用户「这几个字体很细不好分辨」）：原先 500 字重 + 灰字，
     12.5px 中文在 Windows 上只剩发丝笔画，四个阶段名彼此也难区分。
     与全站页签（.mk-subtab 600）对齐加粗；层级改由颜色和下划线承担。 */
  font: inherit; font-size: var(--mk-fs-micro); font-weight: 600;
  color: var(--mk-muted); cursor: pointer;
  white-space: nowrap;
  transition: color var(--wf-duration-fast) var(--wf-ease-out);
}
.cp-steptab:disabled { cursor: default; }
.cp-steptab:focus-visible { outline: 2px solid var(--mk-blue); outline-offset: -2px; border-radius: var(--wf-radius-sm); }
.cp-steptab:not(:disabled):hover, .cp-steptab--idle:not(:disabled):hover .cp-steptab__name { color: var(--mk-ink); } .cp-steptab--idle:not(:disabled):hover .cp-steptab__mark { color: var(--mk-muted); }
/* 当前查看阶段：纯白 600 + 底部 2px 主题蓝。只有这一种蓝，不另有蓝框/蓝底。 */
.cp-steptab--current, .cp-steptab--idle.cp-steptab--current .cp-steptab__name { color: var(--mk-ink); font-weight: 600; }
.cp-steptab--current::after {
  content: ''; position: absolute; left: 12px; right: 12px; bottom: -1px;
  height: 2px; background: var(--mk-blue);
}
/* 生命周期标记：Check 已完成（中性灰）/ 实心点 进行中（主题蓝）/ 空心点 未进入（极暗灰）。
   2026-12-14 改图形：原 ✓/●/○ 是 Unicode 字符，字形随系统字体变化；现在三种标记都由
   同一套 12px 盒承载，Check 走 Lucide，圆点由 CSS 画。 */
.cp-steptab__mark {
  flex: none;
  width: 12px;
  height: 12px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--mk-faint);
}
.cp-steptab__mark-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
}
.cp-steptab__mark.is-idle .cp-steptab__mark-dot {
  background: transparent;
  box-shadow: inset 0 0 0 1px currentColor;
}
.cp-steptab--done .cp-steptab__mark { color: var(--mk-muted); }
.cp-steptab--active .cp-steptab__mark { color: var(--mk-blue); }
/* 未进入：标记退到几乎看不见，阶段名也压低一档，一眼能和「已走过」区分开 */
.cp-steptab--idle .cp-steptab__mark { color: var(--mk-line); } .cp-steptab--idle.cp-steptab--current .cp-steptab__mark { color: var(--mk-blue); }
.cp-steptab--idle .cp-steptab__name { color: var(--mk-faint); }
.cp-steptab__name { flex: none; }
/* 读数：等宽数字、比阶段名再淡一档，且不换行 —— 它是「推进到哪」的附注，不是标题。
   2026-12-11 浅色走查：整段一度都是 faint（#5f6f8c）+ 等宽，12px 中文细笔画在白底上
   几乎看不见，「已暂停」这种最该被看见的状态反而最先消失。现在两段分开：
   异常前缀走语义色 + 600 + 正文字体，数字才保持弱化。
   2026-12-12：读数里含中文单位（2 轮 / 6 阶段 / 0/2 课），等宽族只覆盖数字，
   单位回退到中文衬线——同一小串里两种字形、两种粗细，看着更碎。改回 UI 字体，
   靠 tabular-nums 保持数字对齐；颜色从 muted 提到 ink-soft，600 字重与阶段名同档。 */
.cp-steptab__num {
  flex: none; font-size: var(--mk-fs-micro);
  color: var(--mk-ink-soft); font-variant-numeric: tabular-nums;
  display: inline-flex; align-items: baseline; gap: 3px;
}
.cp-steptab__flag { font-weight: 600; color: var(--mk-amber); }
.cp-steptab__flag--interrupt { color: var(--mk-red); }
.cp-steptab__metric { font-family: inherit; font-weight: 600; color: var(--mk-ink-soft); font-variant-numeric: tabular-nums; }
.cp-steptab__flag + .cp-steptab__metric::before { content: '·'; margin-right: 3px; color: var(--mk-faint); }
.cp-steptab--idle .cp-steptab__metric { color: var(--mk-faint); }
.cp-steptab--current .cp-steptab__metric { color: var(--mk-ink); }
/* 右侧就地操作：贴右缘，与 Tab 同一条基线 */
.cp-steptabs__aside {
  margin-left: auto; flex: none;
  display: flex; align-items: center; gap: var(--wf-space-2);
  padding-right: 4px;
}
.cp-steptabs__check {
  display: inline-flex; align-items: center; gap: var(--wf-space-1);
  font-size: var(--mk-fs-micro); color: var(--mk-muted);
  cursor: pointer; user-select: none;
}
.cp-steptabs__check input { accent-color: var(--mk-blue); }
/* 路径「全部折叠」的落点（2026-12-06）：与「仅看学习者」同一右缘、同一条基线；
   非路径页为空时不占位（Teleport 目标在，内容由 PathJourneyPanel 决定）。 */
.cp-steptabs__tools { display: inline-flex; align-items: center; }
.cp-steptabs__tools:empty { display: none; }

/* 阶段正文的轻量口径行（2026-12-05）：替代原来的整块 mk-card__head。
   它只报「这一阶段有几条东西」和右缘治理动作，不再复读阶段名。 */
.cp-stage-meta {
  display: flex; align-items: center; gap: var(--wf-space-2);
  padding: 12px 16px 0;
  font-size: var(--mk-fs-micro); color: var(--mk-faint);
}
.cp-stage-meta--tools { justify-content: flex-end; padding-top: 6px; padding-bottom: 0; }
/* 路径层建议指针（2026-12-05）：一行弱字 + 可点，无底色无边框。
   它存在的唯一理由是「刚进页面也能察觉有建议」，所以必须轻到不构成第二条横幅。 */
.cp-adv-ptr { padding-top: 8px; padding-bottom: 0; }
.cp-adv-ptr__btn {
  padding: 0;
  border: 0;
  background: transparent;
  font: inherit;
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
  cursor: pointer;
  text-align: left;
}
.cp-adv-ptr__btn:hover { color: var(--mk-ink); }
.cp-adv-ptr__status { color: var(--mk-amber); }
/* 右栏容器（2026-12-05）：目标确认方案与学习者资料两块各自独立堆叠。
   此前资料挂在方案 aside 内部，没生成方案时资料会跟着一起消失——那是错耦合。 */
.cp-goal-side {
  display: grid; gap: var(--wf-space-3); align-content: start; min-width: 0;
  border-left: 1px solid var(--mk-line);
}
/* 资料折叠项在「没有目标方案」时独占本栏：这时的顶部边线没有意义，去掉 */
.cp-goal-mats--solo { margin-top: 0; border-top: 0; padding-top: 0; }

/* 学习者资料折叠项（右栏，2026-12-05）：默认收起，summary 只报份数。 */
.cp-goal-mats { margin-top: 0; border-top: 1px solid var(--mk-line); padding: 10px 16px 0; }
.cp-goal-mats__summary {
  display: flex; align-items: center; gap: var(--wf-space-2);
  cursor: pointer; list-style: none;
  font-size: var(--mk-fs-micro); color: var(--mk-muted);
  user-select: none;
}
.cp-goal-mats__summary::-webkit-details-marker { display: none; }
/* 用一个小三角表达「可展开」，避免只靠浏览器默认 marker（各端样式不一） */
.cp-goal-mats__summary::before {
  content: '▸'; flex: none; font-size: var(--mk-fs-micro); color: var(--mk-faint);
  transition: transform var(--wf-duration-fast) var(--wf-ease-out);
}
.cp-goal-mats[open] .cp-goal-mats__summary::before { transform: rotate(90deg); }
.cp-goal-mats__summary:hover { color: var(--mk-ink); }
.cp-goal-mats__title { font-weight: 600; }
.cp-goal-mats__count {
  font-family: var(--mk-mono); font-variant-numeric: tabular-nums;
  color: var(--mk-faint);
}
.cp-goal-mats__body { display: grid; gap: var(--wf-space-2); margin-top: 10px; }

/* 会话级卡片已归位各阶段页（2026-10-12 四页拆分），原 .cp-detail-grid 双栏栅格退役 */
.cp-turns td { vertical-align: top; }
.cp-turns__num { width: 48px; white-space: nowrap; }
.cp-turns__wrap { white-space: pre-wrap; min-width: 220px; word-break: break-word; }
.cp-turns__time { white-space: nowrap; color: var(--mk-faint); }
.cp-turns-empty { padding: 14px 16px; }

/* ===== 学习者资料（上传 / 联网采集）：一行一资料，理解摘要为主体 ===== */
.cp-mat { display: grid; gap: var(--wf-space-1); padding: 12px 0; border-bottom: 1px solid var(--mk-line); }
.cp-mat:first-child { padding-top: 0; }
.cp-mat:last-child { padding-bottom: 0; border-bottom: 0; }
.cp-mat__head { display: flex; align-items: center; gap: var(--wf-space-2); min-width: 0; }
.cp-mat__name { flex: 1 1 auto; min-width: 0; font-size: var(--mk-fs-body); font-weight: 700; color: var(--mk-ink); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cp-mat__meta { flex: none; font-size: var(--mk-fs-micro); color: var(--mk-muted); }
.cp-mat__subject { margin: 0; font-size: var(--mk-fs-micro); font-weight: 600; color: var(--mk-ink); line-height: 1.6; overflow-wrap: anywhere; }
/* 摘要正文（2026-12-12 走查）：此前两行封顶（`-webkit-line-clamp: 2` + overflow hidden），
   200 字的理解摘要只露出前 60 字左右、没有展开入口，运营只能靠「查看全文」翻原文件。
   资料区本身就是折叠项（默认收起），展开就是来读摘要的——这里改为完整展示。
   面板 max-height 为 none、overflow-y 为 auto，多份资料时随页面滚动，不再截断。 */
.cp-mat__overview {
  margin: 0; font-size: var(--mk-fs-micro); color: var(--mk-muted); line-height: 1.7; overflow-wrap: anywhere;
}
.cp-mat__none { margin: 0; font-size: var(--mk-fs-micro); color: var(--mk-faint); }
.cp-mat__chips { display: flex; flex-wrap: wrap; gap: 4px var(--wf-space-2); }
.cp-mat__foot { display: flex; align-items: center; flex-wrap: wrap; gap: 4px var(--wf-space-2); font-size: var(--mk-fs-micro); color: var(--mk-faint); }
.cp-mat__fact { overflow-wrap: anywhere; }
.cp-mat__src { color: var(--mk-blue-text); text-decoration: none; }
.cp-mat__src:hover { text-decoration: underline; }
.cp-mat__time { margin-left: auto; flex: none; }


/* ===== Body: main + sidebar ===== */
/* 2026-12-06 宽屏复查（用户「容器很宽、文字走到一半就折行、右半边空一片」）：
   右栏不再在高分屏上写死 340，改为 minmax(360, 420) —— 既给右栏够用的宽度
   （卡片标题不再被砍断），也不让左栏无限拉宽。1280 档保持 340（不缩左栏）。 */
.cp-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 340px;
  gap: var(--wf-space-4);
  align-items: start;
  margin-top: 14px;
}
/* 真实会话：日志/诊断进抽屉后右栏没有内容，主区拿回整宽（课表 + 课堂 + JSON 不再三栏挤压）。 */
.cp-body--solo { grid-template-columns: minmax(0, 1fr); }
.cp-main {
  display: grid;
  gap: var(--wf-space-4);
  align-content: start;
  align-self: start;
  min-width: 0;
}


/* ----- Run in sidebar：.cp-run* 内芯样式已随审核 #73 抽取迁至
   session-cockpit/RunStatusPanel.vue（Learn 卡与折叠面板两宿主共用），此处不再保留副本。 */




/* ===== Shared components =====
   按钮统一走 mk 原语（2026-12-17 面板 / 控件归一）：控制台、hero、右栏同一套高度、
   圆角与字重；本页原先另有一套 .cp-btn，与 hero 的 .mk-btn 并排时一大一小。 */
/* 危险动作按钮统一走 mk-btn--danger；原 .cp-danger-btn 已删 */
.cp-turn-cap {
  width: 56px; height: calc(var(--mk-ctrl-h) + 2px); box-sizing: border-box; padding: 0 6px;
  border-radius: var(--wf-radius-md); border: 1px solid var(--mk-line);
  background: var(--mk-surface); color: var(--mk-ink); font: inherit; font-size: var(--mk-fs-micro);
}
.cp-turn-cap-label { display: inline-flex; align-items: center; gap: 5px; font-size: var(--mk-fs-micro); color: var(--mk-faint); font-weight: 600; }
.cp-none { margin: 0; font-size: var(--mk-fs-micro); color: var(--mk-faint); }
/* 原 .cp-empty-state 私有空态（44px 圆盘 + 三行）已收敛共享 MkEmptyState compact
   （2026-10-06 审核 #70）：空态语言全站唯一，T2 硬约束「空态用 MkEmptyState」落位 */



/* Degrade */
.cp-degrade {
  margin: 0; display: flex; align-items: center; gap: var(--wf-space-2); font-size: var(--mk-fs-micro);
  font-weight: 600; color: var(--mk-red); padding: 7px 10px; border-radius: var(--wf-radius-sm); background: var(--mk-red-bg);
}
.cp-degrade .mk-link { font-size: var(--mk-fs-micro); }

/* 目标页两栏（2026-11-30 宽屏留白）：左对话 1.5fr / 右方案 1fr（最小 360px）。
   对话单行过长不好读，靠 1.5fr 收在舒适区；右侧 sticky，复盘时结论始终在侧。 */
/* 全局组（目标 / 路径）共用同一副骨架：1fr 主内容 + 右栏（2026-12-06 复核），
   与 PathJourneyPanel 的 .pjp-body 同宽同线，切 Tab 时右侧竖线不移动。
   1280 档 320px；≥1440 起放宽到 minmax(360, 420)，高分屏右栏不再被压成窄条。 */
.cp-goal-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 320px;
  gap: 0;
  padding: 0;
  align-items: stretch;
}
@media (min-width: 1440px) {
  .cp-goal-grid:not(.cp-goal-grid--solo) { grid-template-columns: minmax(0, 1fr) minmax(360px, 420px); }
}
.cp-goal-grid--solo { grid-template-columns: minmax(0, 1fr); }
/* 左主卡正文与右栏卡身同一水平内衬（16px）；空态时把 MkEmptyState 垂直居中 */
.cp-goal-convo { min-width: 0; display: flex; flex-direction: column; padding: 16px 16px 20px; }
.cp-goal-convo > .cp-transcripts { flex: 1 1 auto; align-content: start; }
.cp-goal-convo > .cp-transcripts:has(> .mk-empty) { align-content: center; }
/* 2026-12-06 用户走查（高分屏）：对话正文原先硬锁 720px，左栏 1100px+ 时右半边整片死黑、
   轮次分隔线也只画到一半。现在正文吃满左栏；仅在 ≥2560 的超宽屏给一个 1200px 上限，
   避免一行拉到 1400+（超长行同样读不下去），其余档位一律 w-full。 */
.cp-goal-convo .cp-transcripts--free { padding: 0; max-width: none; }
@media (min-width: 2560px) {
  /* 2026-12-12 高分辨率走查：2560 下左栏 2035px、正文封顶 1200px 后整块贴左，
     右侧留下 800px 死白（截图里像少画了一栏）。封顶保留（超长行读不下去），
     但让正文在左栏内居中，两侧留白对称。 */
  .cp-goal-convo .cp-transcripts--free { max-width: 1200px; margin-inline: auto; }
}
/* 右栏（2026-12-09 框套框审计）：原先整栏铺 --mk-surface-2 灰底 + 左侧 1px 线，
   是「白卡内大面积灰底铺块」（材质铁律第 2 条）。改为白底 + 左线分区——
   与「路径」页右栏同一处理，两栏的边界靠线而不是靠色块。
   2026-12-12 走查：分隔线从方案栏挪到整个右栏（.cp-goal-side），此前线只画到方案栏底部，
   下面的「学习者资料」露在线外、文字也没跟方案栏对齐（内容左缘贴住分栏线）。 */
.cp-goal-panel {
  display: grid;
  align-content: start;
  gap: var(--wf-space-4);
  min-width: 0;
  padding: 14px 16px 16px;
  border: 0;
  border-radius: 0;
  position: static;
  max-height: none;
  overflow: visible;
}
/* 目标对话可扫读（2026-12-05）：正文锁 720px / 1.65 行高；时间回到说话人身边；
   学习者左侧蓝竖条，目标助手去掉暗框改柔和灰字 + 细分隔线。 */
.cp-goal-head-right { display: inline-flex; align-items: center; gap: var(--wf-space-2); margin-left: auto; }
.cp-goal-filter {
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-pill);
  background: transparent;
  color: var(--mk-muted);
  font: inherit;
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  padding: 4px 10px;
  cursor: pointer;
}
.cp-goal-filter:hover { color: var(--mk-ink); border-color: var(--mk-line); }
.cp-goal-filter.is-on { color: var(--mk-blue-text); border-color: color-mix(in srgb, var(--mk-blue) 35%, var(--mk-line)); background: var(--mk-blue-bg); }
.cp-goal-msg__meta { display: flex; justify-content: flex-start; align-items: baseline; gap: var(--wf-space-1); flex-wrap: wrap; }
.cp-goal-msg__meta span { font-weight: 700; color: var(--mk-faint); }
.cp-goal-msg__meta span:first-child { font-variant-numeric: tabular-nums; color: var(--mk-muted); }
.cp-goal-msg__meta i { font-style: normal; color: var(--mk-line); }
.cp-goal-msg__meta .cp-msg__time { font-weight: 400; color: var(--mk-muted); }
.cp-goal-event { margin: 2px 0; text-align: center; font-size: var(--mk-fs-micro); color: var(--mk-faint); line-height: 1.8; }
.cp-goal-event--confirmed { color: var(--mk-blue-text); }
.cp-goal-panel__empty { margin: 0; font-size: var(--mk-fs-micro); color: var(--mk-muted); }
.cp-goal-panel__deadline { margin: 0; font-size: var(--mk-fs-micro); color: var(--mk-muted); }
.cp-goal-panel__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wf-space-2);
  flex-wrap: wrap;
}
.cp-goal-panel__title {
  font-size: var(--mk-admin-fs-body);
  font-weight: 600;
  color: var(--mk-ink);
}
.cp-goal-panel__stats {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--wf-space-2);
}
/* 时间指标与「路径概览」同语法：无框键值行，不再给单次时长套一层内框 */
.cp-goal-panel__stat {
  display: grid;
  gap: 2px;
  min-width: 0;
  padding: 0;
  border: 0;
  background: none;
}
.cp-goal-panel__stat span {
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  color: var(--mk-faint);
}
.cp-goal-panel__stat strong {
  min-width: 0;
  font-size: var(--mk-fs-body);
  color: var(--mk-ink);
  line-height: 1.4;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.cp-goal-panel__meta {
  display: flex;
  flex-wrap: wrap;
  gap: var(--wf-space-1) var(--wf-space-3);
  margin: 0;
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
  line-height: 1.6;
}
.cp-goal-panel__block {
  display: grid;
  gap: var(--wf-space-1);
  padding-top: 12px;
  border-top: 1px solid var(--mk-line);
}
.cp-goal-panel__label {
  font-size: var(--mk-fs-micro);
  font-weight: 800;
  color: var(--mk-faint);
  letter-spacing: 0.04em;
}
.cp-goal-panel__text {
  margin: 0;
  font-size: var(--mk-fs-micro);
  line-height: 1.6;
  color: var(--mk-ink);
  overflow-wrap: anywhere;
}
@media (max-width: 1023px) {
  .cp-goal-grid { grid-template-columns: minmax(0, 1fr); gap: 0; }
  .cp-goal-convo { padding: 14px; }
  /* 单栏堆叠：右栏不再是「侧栏」，分隔竖线（现挂在 .cp-goal-side 上）要收掉 */
  .cp-goal-side { border-left: 0; }
  .cp-goal-panel {
    position: static; max-height: none; overflow: visible; order: 2;
    border-top: 1px solid var(--mk-line);
  }
}

/* Transcripts */
/* 内滚动上限（2026-10-12 走查）：Goal 转录与课堂对话都随内容长到两千 px 把整页拉长、
   控制台侧栏滚出视口——收进视口内自滚。上限走页面级 --cp-class-h（原为
   max(420px, calc(100dvh - 510px))，2026-10-19 用户「课堂区域高度高一些」时与课堂两列一起
   换口径，别再退回写死值）。
   嵌套滚动隔离（#72）：滚到底不把滚动链传给外层侧栏/页面 */
.cp-transcripts {
  display: grid; gap: var(--wf-space-3); padding: 12px 16px 16px;
  overflow-y: auto;
  max-height: var(--cp-class-h);
  overscroll-behavior: contain;
}
/* 目标对话变体（2026-10-31 四轮评审 R10）：解除定高，对话全文随页面自然生长 */
.cp-transcripts--free { max-height: none; overflow: visible; }
/* 真实会话复盘（2026-11-30）：对话流统一左对齐；宽度交给目标页左栏 1.5fr 控，
   不再写死 760px——否则 2K/4K 下卡片拉通全宽，内容仍缩在左缘一条窄列。 */
.cp-transcripts--review .cp-transcript__message,
.cp-transcripts--review .cp-transcript__message.is-learner.is-real-learner {
  max-width: 100%; margin-left: 0; flex-direction: row;
}
.cp-transcripts--review .cp-transcript__message.is-learner.is-real-learner {
  background: var(--mk-surface);
  border-left: 2px solid var(--mk-teal);
}
.cp-transcripts--review .cp-transcript__message.is-learner.is-real-learner .cp-msg__head {
  flex-direction: row;
}
.cp-transcript {
  display: grid; gap: var(--wf-space-2); padding: 10px 12px; border: 1px solid var(--mk-line); border-radius: var(--wf-radius-xl);
}
.cp-transcript summary { cursor: pointer; font-size: var(--mk-fs-micro); font-weight: 800; color: var(--mk-muted); }
.cp-transcript__message {
  display: flex; align-items: flex-start; gap: var(--wf-space-2);
  padding: 8px 10px; border-left: 3px solid var(--mk-line); border-radius: var(--wf-radius-sm); background: var(--mk-surface-2);
}
.cp-transcript__message.is-teacher { border-left: 2px solid var(--mk-blue); background: var(--mk-surface); }
.cp-transcript__message.is-learner { border-left: 2px solid var(--mk-teal); background: var(--mk-surface); }
.cp-goal-msg { padding: 12px 4px 12px 14px; border: 0; border-left: 2px solid transparent; border-radius: 0; background: transparent; gap: 0; }
.cp-goal-msg.is-learner { border-left-color: var(--mk-blue); background: transparent; border-radius: 0; }
.cp-goal-msg.is-teacher { border-left: 0; border-bottom: 1px solid var(--mk-line); padding-left: 4px; background: transparent; border-radius: 0; }
.cp-goal-msg .cp-transcript__content { font-size: var(--mk-fs-body); line-height: 1.65; }
.cp-goal-msg.is-learner .cp-transcript__content { color: var(--mk-ink); }
.cp-goal-msg.is-teacher .cp-transcript__content { color: var(--mk-ink-soft, var(--mk-muted)); }

/* 头像 + 气泡正文：头像固定在说话人一侧，正文列独立成网格，长文/表格不再顶破整行 */
.cp-transcript__message .cp-msg__avatar {
  flex: 0 0 auto; width: 26px; height: 26px; margin-top: 15px; border-radius: var(--wf-radius-md);
  display: grid; place-items: center; font-size: var(--mk-fs-micro); font-weight: 800; line-height: 1;
  color: var(--mk-blue-text); background: var(--mk-blue-bg-strong); border: 1px solid var(--mk-line);
}
.cp-transcript__message.is-learner .cp-msg__avatar {
  color: var(--mk-teal); background: rgba(45, 212, 191, 0.16);
}
.cp-msg__body { display: grid; gap: 3px; flex: 1; min-width: 0; }
/* 课堂阶段锚点：与总结页同口径，只在开场/白板/检查点/收束出现 */
.cp-stage { display: flex; align-items: center; gap: 7px; margin: 6px 0 0 3px; }
.cp-stage__dot {
  width: 6px; height: 6px; flex: 0 0 auto; border-radius: 50%;
  background: var(--mk-blue); box-shadow: 0 0 0 3px var(--mk-blue-bg);
}
.cp-stage__label { font-size: var(--mk-fs-micro); font-weight: 800; letter-spacing: 0.04em; color: var(--mk-blue-text); }
/* 白板更新提示：图本身由 TeachingFigure 渲染，这里只标出“这一轮摆板了” */
.cp-board-update { display: flex; align-items: baseline; gap: var(--wf-space-1); margin-top: 2px; }
.cp-transcript__message .cp-board-update__label { font-size: var(--mk-fs-micro); font-weight: 800; color: var(--mk-teal); }
.cp-transcript__message .cp-board-update__hint { font-size: var(--mk-fs-micro); font-weight: 400; color: var(--mk-muted); }
/* 2026-11-09 微调（图4 学习阶段课堂对话流）：真实模式（session-real）学习者消息卡向右缩进
   12% + 深蓝底，与左侧教师卡拉开区分度。仅给真实模式的「学习者」卡加 is-real-learner 修饰类，
   虚拟控制台（同用 .cp-transcript__message.is-learner）不受影响；教师卡保持原样。
   深蓝底走既有令牌 --mk-blue-bg-strong（原语层「深」档胶囊底），无硬编码色值。 */
.cp-transcript__message.is-learner.is-real-learner {
  /* 2026-11-09 走查：原为「左缩进 12% + 宽 88%」——既不是右对齐也不是同列左对齐，
     左边缘凭空空出一条死区，读起来像评论区的二级回复而不是双人对话。
     改成标准双人对话：学习者一侧靠右、限宽 78%，教师侧左侧满宽；标签与正文一并右对齐。 */
  margin-left: auto;
  width: auto;
  max-width: 78%;
  flex-direction: row-reverse;
  background: var(--mk-blue-bg-strong);
  border-left-color: var(--mk-blue);
}
/* 气泡头：角色 + 发生时刻各占一端。学习者卡片反过来（角色靠右、时刻靠左），
   与正文右对齐的说话人方向一致。 */
.cp-msg__head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--wf-space-2);
}
.cp-transcript__message.is-learner.is-real-learner .cp-msg__head { flex-direction: row-reverse; }
/* 目标页元数据不走课堂气泡的「角色左 / 时间右」两端分布：轮次 · 角色 · 时间整体贴左。 */
.cp-goal-msg .cp-goal-msg__meta { justify-content: flex-start; flex-direction: row; gap: var(--wf-space-1); }
/* 真实课堂复盘与目标对话同一套左对齐时间线：学习者不再右对齐/反排，
   角色差异只留在左边框色条（教师蓝 / 学习者青）。 */
.cp-learn-chat--review .cp-transcript__message.is-learner.is-real-learner {
  margin-left: 0;
  max-width: 100%;
  flex-direction: row;
  background: var(--mk-surface);
  border-left-color: var(--mk-teal);
}
.cp-learn-chat--review .cp-transcript__message.is-learner.is-real-learner .cp-msg__head { flex-direction: row; }
.cp-msg__time,
.cp-checkpoint__time {
  font-size: var(--mk-fs-micro);
  font-weight: 400;
  color: var(--mk-muted);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.cp-transcript__message span { font-size: var(--mk-fs-micro); font-weight: 800; color: var(--mk-faint); }
/* 2026-12-13 对比度复核：真实学习者蓝气泡内，角色词 faint on #dbeafe 只有 4.16:1；
   只把标题行那枚角色词抬到 muted（4.82:1），正文里的 markdown span 不动。 */
.cp-transcript__message.is-learner.is-real-learner .cp-msg__head > span { color: var(--mk-muted); }
/* 消息正文按 markdown 渲染（2026-10-22 用户「md没渲染」）：产品同一套 markdown-it + DOMPurify，
   这里只补紧凑排版（控制台字号小、气泡内高度有限），不引入产品端的 16px github 版式。 */
.cp-transcript__content { font-size: var(--mk-fs-micro); line-height: 1.6; color: inherit; word-break: break-word; min-width: 0; }
.cp-transcript__content :deep(p) { margin: 0 0 6px; }
.cp-transcript__content :deep(p:last-child) { margin-bottom: 0; }
.cp-transcript__content :deep(pre) {
  margin: 6px 0; padding: 8px 10px; overflow-x: auto;
  background: var(--mk-surface); border: 1px solid var(--mk-line); border-radius: var(--wf-radius-sm);
}
.cp-transcript__content :deep(pre code) { font-family: var(--mk-mono); font-size: var(--mk-fs-micro); white-space: pre; }
.cp-transcript__content :deep(code) { font-family: var(--mk-mono); font-size: 0.95em; }
.cp-transcript__content :deep(:not(pre) > code) {
  padding: 1px 4px; border-radius: var(--wf-radius-xs);
  background: color-mix(in srgb, var(--mk-ink) 8%, transparent);
}
.cp-transcript__content :deep(strong) { font-weight: 700; }
.cp-transcript__content :deep(ul), .cp-transcript__content :deep(ol) { margin: 4px 0; padding-left: 18px; }
.cp-transcript__content :deep(a) { color: var(--mk-blue-text); text-decoration: underline; }

/* 检查点（题目不走聊天逐字稿，单独渲染；2026-10-13 走查 lesson 13） */
.cp-checkpoints {
  display: grid; gap: var(--wf-space-2); margin-top: 10px; padding: 10px 12px;
  border: 1px solid var(--mk-line); border-radius: var(--wf-radius-sm); background: var(--mk-surface-2);
}
.cp-checkpoints__head { display: flex; align-items: baseline; gap: var(--wf-space-2); }
.cp-checkpoints__title { font-size: var(--mk-fs-micro); font-weight: 800; color: var(--mk-ink); }
.cp-checkpoints__meta { font-size: var(--mk-fs-micro); color: var(--mk-faint); }
.cp-checkpoint { display: grid; gap: 5px; padding-top: 8px; border-top: 1px solid var(--mk-line); }
.cp-checkpoint:first-of-type { padding-top: 0; border-top: none; }
.cp-checkpoint__q { margin: 0; font-size: var(--mk-fs-micro); font-weight: 600; line-height: 1.65; color: var(--mk-ink); word-break: break-word; }
.cp-checkpoint__meta { display: flex; align-items: center; gap: var(--wf-space-2); flex-wrap: wrap; }
.cp-checkpoint__tag { font-size: var(--mk-fs-micro); color: var(--mk-muted); }
.cp-checkpoint__concept { font-size: var(--mk-fs-micro); color: var(--mk-accent-deep); }
/* 检查点选项（2026-11-11）：只读回放，不参与作答；学员选中的一项淡蓝底 + 行尾「学员选择」 */
.cp-checkpoint__opts { margin: 0; padding: 0; list-style: none; display: grid; gap: var(--wf-space-1); }
.cp-checkpoint__opt {
  display: flex; align-items: baseline; gap: var(--wf-space-1);
  padding: 4px 8px; border-radius: var(--wf-radius-xs);
  background: var(--mk-surface);
  font-size: var(--mk-fs-micro); line-height: 1.55; color: var(--mk-muted);
}
.cp-checkpoint__opt--picked { background: color-mix(in srgb, var(--mk-violet-fill) 11%, var(--mk-surface)); color: var(--mk-ink); }
.cp-checkpoint__opt-id { flex: none; font-weight: 800; color: var(--mk-muted); }
.cp-checkpoint__opt--picked .cp-checkpoint__opt-id { color: var(--mk-violet-fill); }
.cp-checkpoint__opt-text { min-width: 0; word-break: break-word; }
/* 「学习者选择」标记（2026-12-05 Quiet UI）：原是紫色粗体，在选项行尾当小旗子抢视线。
   它是「这一项被选了」的事实标注，不是要点——改中性字 + 常规字重。 */
.cp-checkpoint__opt-mark { flex: none; margin-left: auto; font-weight: 400; color: var(--mk-muted); }
/* 合并卡片里的作答（2026-11-30）：与题干同卡展示，不再单独占一条学习者气泡 */
.cp-checkpoint__answer {
  margin: 0; padding: 5px 8px; border-radius: var(--wf-radius-xs);
  background: rgba(45, 212, 191, 0.08);
  font-size: var(--mk-fs-micro); line-height: 1.6; color: var(--mk-ink); word-break: break-word;
}
.cp-checkpoint__answer-label {
  display: inline-block; margin-right: 6px; font-weight: 800; color: var(--mk-teal);
}
/* 内联变体（2026-10-19 走查「检查点在下方不符合课堂阅读顺序」）：不再整块挂转录末尾，
   按发生时间插回课堂列。
   2026-11-30 配色区分：检查点是「考核事件」不是第三人发言——此前与教师卡同为浅底 + 左侧色条，
   在同一列里几乎分不出。改为紫罗兰整框（浅紫底 + 1px 紫边 + 4px 左强调）：
   教师=蓝、学习者=青、检查点=紫，三色各有身份；选项与「检查点」标记同步用紫色。 */
/* 检查点内联卡（2026-12-05 Quiet UI 降噪）：
   此前是紫色底 + 4px 紫色左边框 + 内阴影三重强调，在课堂转录里砸出一整块高饱和色。
   用户走查原话「突然冒出整块高饱和紫色底框」。检查点是阅读流里的一个节点，
   不是告警——现在退回全站统一的 1px 中性细框 + 透明底，靠卡片边界本身分组。
   紫色只留在「检查点」这枚小标签上（见 .cp-checkpoint__kind），当身份色不当底色。 */
.cp-checkpoint--inline {
  gap: var(--wf-space-2); padding: 10px 12px;
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-md);
  background: transparent;
}
.cp-checkpoint--inline:first-of-type { padding-top: 10px; }
/* 「检查点」标签：低饱和软标（中性面 + 中性字），不再是紫底实心块。
   系统里没有「浅紫文字」这一档令牌，硬造一个会和主题色系打架——这里干脆让标签走中性，
   检查点的身份由「检查点」三个字本身承担，不需要靠颜色。 */
.cp-checkpoint__kind {
  padding: 1px 7px; border-radius: var(--wf-radius-pill);
  background: var(--mk-surface-2);
  font-size: var(--mk-fs-micro); font-weight: 600; color: var(--mk-muted);
}



/* ===== Learn 双栏：课程树 + 对话 =====
   课堂区高度（2026-10-19 用户「重新设计，课堂区域高度高一些」）：原两根 max-height 都是
   max(420px, calc(100dvh - 510px))——510 是照「从页面顶部往下还剩多少」估的，可课堂区在页面
   最下方，用户是滚到它才开始用：900/1000 高的视口里 100dvh-510 只有 390/490，被 420 下限吃掉，
   两列恒 420（实测 1440×900：grid 420 / 卡 472），而滚到那儿实际还有约 760 可用，下面空一大片。
   改按「滚到课堂区后还剩多少视口」这把尺子（对照：右侧 .cp-sidebar sticky top 84 +
   max-height calc(100vh - 100px) 是同一把）：下限 560 保证矮屏上仍是一块可用工作区，
   上限 1100 防 4K/超高的屏把整页撑成一张卡。两列同高（只给一处口径，避免再各写一半）——
   口径变量定义在页根 .cp，这里只消费。 */
.cp-learn-grid {
  display: grid;
  /* 分课组（学习 / 总结）共用同一副骨架：240px 固定左目录 + 1fr 主区（2026-12-03 收口） */
  grid-template-columns: 240px minmax(0, 1fr);
  gap: 0;
  align-items: start;
  /* 2026-12-05：与总结页同一兜底口径（只写 vh——百分比在 auto 高度父级下解析成 auto，
     等于没兜住）。内容短（降级 / 单课）时外框撑住视口底线，切课次不再上下来回跳。 */
  min-height: calc(100vh - 280px);
}
/* 无建课树但有课堂转录/检查点（真实会话）：左栏空缺，对话独占整行，不挤进 240px 窄列 */
.cp-learn-grid--notree { grid-template-columns: minmax(0, 1fr); }
.cp-learn-chat {
  padding: 12px 16px 16px;
  /* 不再自带滚动与滚动隔离（2026-12-05 走查）：原先 max-height:68vh + overflow-y:auto
     + overscroll-behavior:contain 把长对话关进一个固定框里搞双滚动条——页面与对话区
     两条滚动条互相打架，鼠标停在对话上滚到底后不会把滚动交给页面（教学课堂最后一屏被视口
     底边硬切）。改为对话自然撑开、由页面主容器统一滚动，与「目标 / 路径」两页同一手感。 */
  display: grid;
  /* 行轨显式 max-content：auto 轨按最小贡献定尺，课时总结卡（overflow:hidden 项的自动
     最小尺寸为 0）整行被压到 2px——「查看总结」后只见对话不见总结（2026-10-12 真机实测：
     默认 2px ↔ max-content 679px；判例同编排图 578aaff1 一族） */
  grid-auto-rows: max-content;
  /* 对话轮次是分开的块，按 8px 基线取 12px（2026-12-10 6/10 收敛） */
  gap: var(--wf-space-3);
  align-content: start;
}
@media (max-width: 900px) {
  .cp-learn-grid { grid-template-columns: 1fr; }
  .cp-wrapup-layout { grid-template-columns: 1fr; }
  /* 阶段瓦片窄屏折行：4 枚并排会压字，改两行两列；chevron 是横向流水线语义，折行后撤掉 */
  .cp-stepper { flex-wrap: wrap; }
  .cp-stepper__arrow { display: none; }
  .cp-stp { flex: 1 1 calc(50% - 4px); }
}

/* Lesson head
   2026-12-09 框套框审计：本块与下面的状态横条原先各是一只「描边 + 圆角 + 灰底」盒，
   上下叠在「学习」页签那张 .mk-card 里——白卡里两层灰子块。现在两者都只靠 1px 线
   分段：标题区用下边线收尾，状态条自带上下细线，不再各自画框。 */
.cp-lesson-head {
  display: grid; gap: 2px;
  padding: 0 0 10px; border-bottom: 1px solid var(--mk-line);
  margin-bottom: 10px;
}
/* 本课状态横条（2026-12-03）：原第 3 栏压成标题下一行；状态胶囊与总结页「知识点掌握」
   同一套软胶囊（等宽读数 + data-tone 色阶），不再一处圆点一处进度条。 */
.cp-lesson-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--wf-space-1) var(--wf-space-2);
  padding: 0 0 10px;
  border-bottom: 1px solid var(--mk-line);
  margin-bottom: 10px;
}
.cp-lesson-bar__label {
  flex: none;
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  color: var(--mk-muted);
  white-space: nowrap;
}
.cp-lesson-bar__count {
  flex: none;
  font-size: var(--mk-fs-micro);
  color: var(--mk-faint);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.cp-lesson-bar__spacer { flex: 1 1 0; min-width: 0; }
.cp-lesson-bar__stage,
.cp-lesson-bar__note {
  flex: none;
  font-size: var(--mk-fs-micro);
  color: var(--mk-faint);
  white-space: nowrap;
}
.cp-lesson-bar__stage { font-variant-numeric: tabular-nums; }
/* 口径短注（2026-12-08）：「已掌握 0/2」紧挨 90% 时补一句「按状态计」，不与失败态混色 */
.cp-lesson-bar__note--hint { color: var(--mk-muted); }
.cp-lesson-bar__link { flex: none; font-size: var(--mk-fs-micro); }
.cp-know-list { display: flex; flex-wrap: wrap; gap: var(--wf-space-1); min-width: 0; }
.cp-know-pill {
  display: inline-flex;
  align-items: center;
  gap: var(--wf-space-1);
  min-width: 0;
  max-width: 360px;
  padding: 2px 8px;
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-pill);
  background: var(--mk-surface);
  font-size: var(--mk-fs-micro);
  color: var(--mk-ink);
}
.cp-know-pill__name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cp-know-pill__val { flex: none; color: var(--mk-faint); font-weight: 400; }
/* 与 .cp-lesson-wrapup__kp-status 同一套软胶囊（绿/蓝/琥珀浅底 + 同色字） */
/* 知识点状态标（2026-12-05 Quiet UI）：原样是绿/蓝/橙三色实心胶囊，
   一行 6 个知识点就刷出 6 块彩标。这几档是**常态分类**（已掌握 / 学习中 / 待复习），
   不是异常——退回中性面 + 中性字，语义由文字承担。
   只有 warn 档（真正的薄弱/待复习）保留琥珀字色，且不铺底色。 */
.cp-know-state {
  flex: none;
  padding: 0 7px;
  border-radius: var(--wf-radius-xs);
  font-size: var(--mk-fs-micro);
  font-weight: 400;
  line-height: 18px;
  white-space: nowrap;
  background: var(--mk-surface-2);
  color: var(--mk-muted);
}
.cp-know-state[data-tone='warn'] { color: var(--mk-amber); }

.cp-lesson-head__main { display: flex; align-items: baseline; gap: var(--wf-space-2); flex-wrap: wrap; min-width: 0; }
.cp-lesson-head__main strong { font-size: var(--mk-fs-body); }
/* 里程碑副标题独立一行（2026-10-31 外部评审）：不再与标题抢同一行 */
.cp-lesson-head__ms { display: block; margin-top: 2px; font-size: var(--mk-fs-micro); color: var(--mk-faint); }
.cp-lesson-head__count {
  justify-self: start; margin-top: 4px; padding: 1px 7px; border-radius: var(--wf-radius-pill);
  border: 1px solid var(--mk-line); background: var(--mk-surface);
  font-size: var(--mk-fs-micro); font-weight: 700; color: var(--mk-muted);
}
.cp-lesson-head__state { padding: 2px 9px; border-radius: var(--wf-radius-xs); font-size: var(--mk-fs-micro); font-weight: 800; background: var(--mk-surface-2); color: var(--mk-muted); }
.cp-lesson-head__state[data-state='done'] { background: var(--mk-green-bg); color: var(--mk-green); }
/* 本课有建议的轻提示（2026-12-05）：一行弱字 + 可点链接，不占横幅高度。
   放在标题区（justify-self: start 与其他 meta 行同列），跟着课头一起滚走。 */
.cp-lesson-head__adv {
  justify-self: start;
  margin-top: 2px;
  padding: 0;
  border: 0;
  background: transparent;
  font: inherit;
  font-size: var(--mk-fs-micro);
  color: var(--mk-faint);
  cursor: pointer;
  text-align: left;
}
.cp-lesson-head__adv:hover { color: var(--mk-muted); }
.cp-lesson-head__adv-link { color: var(--mk-blue-text); }
.cp-lesson-head__state[data-state='active'] { background: var(--mk-blue-bg); color: var(--mk-blue-text); }
.cp-lesson-head__state[data-state='failed'] { background: var(--mk-red-bg); color: var(--mk-red); }







/* ===== Responsive ===== */
@media (max-width: 1100px) {
  /* 单列时两行都是隐式行：不写 max-content 会被 .cp-body 的确定高度均分成两半，
     主区一超长就把侧栏顶到主区内部（2026-12-10 终态路径页实测：主区 337–640，
     侧栏从 578 开始，路径卡被盖住）。 */
  .cp-body { grid-template-columns: 1fr; grid-auto-rows: max-content; align-content: start; }
  .cp-sidebar { position: static; max-height: none; }
  /* fill 模式的 sticky 规则在文件后面、特异性更高，会压过上一行；窄屏同样退回文档流 */
  .cp.mk-page--fill .cp-sidebar { position: static; max-height: none; }
}
@media (min-width: 2000px) {
  /* 2026-12-06：右栏随高分屏放宽（原 380 固定）；上界 420 收住，不把正文左栏压窄 */
  .cp-body:not(.cp-body--solo) { grid-template-columns: minmax(0, 1fr) minmax(360px, 420px); }

  .cp-stp__name { font-size: var(--mk-fs-body); }
  .cp-stp__meta { font-size: var(--mk-fs-micro); }
  .cp-none { font-size: var(--mk-fs-body); }
  .cp-sidebar__toggle { font-size: var(--mk-fs-body); }


  .cp-timeline__kind { font-size: var(--mk-fs-micro); }
  .cp-timeline__stage { font-size: var(--mk-fs-micro); }
  .cp-timeline__title { font-size: var(--mk-fs-micro); }
  .cp-timeline__detail { font-size: var(--mk-fs-micro); }
  .cp-log { font-size: var(--mk-fs-micro); }
  .cp-log__time { font-size: var(--mk-fs-micro); }
  .cp-log__phase { font-size: var(--mk-fs-micro); }
  .cp-log__dur { font-size: var(--mk-fs-micro); }
  .cp-transcript summary { font-size: var(--mk-fs-micro); }
  .cp-transcript__message span { font-size: var(--mk-fs-micro); }
  .cp-transcript__content { font-size: var(--mk-fs-micro); }
  .cp-review__badge { font-size: var(--mk-fs-micro); }
  .cp-review__meta { font-size: var(--mk-fs-micro); }
  .cp-review__reaction { font-size: var(--mk-fs-micro); }
  .cp-review__concern { font-size: var(--mk-fs-micro); }
  .cp-review__changes { font-size: var(--mk-fs-micro); }
  .cp-review__replan { font-size: var(--mk-fs-micro); }
  .cp-wrapup-card__label { font-size: var(--mk-fs-micro); }
  .cp-wrapup-card__text { font-size: var(--mk-fs-body); }
  .cp-wrapup-section__label { font-size: var(--mk-fs-micro); }
  .cp-wrapup-section__text { font-size: var(--mk-fs-body); }
  .cp-wrapup__json { font-size: var(--mk-fs-micro); }
  .cp-rawview__pre { font-size: var(--mk-fs-micro); }
  .cp-trace-panel > summary { font-size: var(--mk-fs-micro); }
  .cp-trace-panel > summary code { font-size: var(--mk-fs-micro); }
  .cp-trace-list__head { font-size: var(--mk-fs-micro); }
  .cp-trace-list__id { font-size: var(--mk-fs-micro); }
  .cp-trace-list__stage { font-size: var(--mk-fs-micro); }
  .cp-trace-list__emotion, .cp-trace-list__transition { font-size: var(--mk-fs-micro); }
  .cp-trace-list__degraded { font-size: var(--mk-fs-micro); }
  .cp-trace-list__focus, .cp-trace-list__reason { font-size: var(--mk-fs-micro); }
  .cp-trace-list__signal { font-size: var(--mk-fs-micro); }
  .cp-trace-list__metrics > span { font-size: var(--mk-fs-micro); }
  .cp-trace-list__metrics code { font-size: var(--mk-fs-micro); }
  .cp-trace-list__flags > span { font-size: var(--mk-fs-micro); }
  .cp-trace-list__blockers { font-size: var(--mk-fs-micro); }
  .cp-trace-list__body { font-size: var(--mk-fs-micro); }
}
@media (min-width: 2800px) {
  .cp-body:not(.cp-body--solo) { grid-template-columns: minmax(0, 1fr) 440px; }

  .cp-stp__name { font-size: var(--mk-fs-body); }
  .cp-stp__meta { font-size: var(--mk-fs-micro); }
  .cp-none { font-size: var(--mk-fs-body); }
  .cp-sidebar__toggle { font-size: var(--mk-fs-body); }


  .cp-timeline__kind { font-size: var(--mk-fs-micro); }
  .cp-timeline__stage { font-size: var(--mk-fs-micro); }
  .cp-timeline__title { font-size: var(--mk-fs-micro); }
  .cp-timeline__detail { font-size: var(--mk-fs-micro); }
  .cp-log { font-size: var(--mk-fs-micro); }
  .cp-log__time { font-size: var(--mk-fs-micro); }
  .cp-log__phase { font-size: var(--mk-fs-micro); }
  .cp-log__dur { font-size: var(--mk-fs-micro); }
  .cp-transcript summary { font-size: var(--mk-fs-micro); }
  .cp-transcript__message span { font-size: var(--mk-fs-micro); }
  .cp-transcript__content { font-size: var(--mk-fs-micro); }
  .cp-review__badge { font-size: var(--mk-fs-micro); }
  .cp-review__meta { font-size: var(--mk-fs-micro); }
  .cp-review__reaction { font-size: var(--mk-fs-micro); }
  .cp-review__concern { font-size: var(--mk-fs-micro); }
  .cp-review__changes { font-size: var(--mk-fs-micro); }
  .cp-review__replan { font-size: var(--mk-fs-micro); }
  .cp-wrapup-card__label { font-size: var(--mk-fs-micro); }
  .cp-wrapup-card__text { font-size: var(--mk-fs-body); }
  .cp-wrapup-section__label { font-size: var(--mk-fs-micro); }
  .cp-wrapup-section__text { font-size: var(--mk-fs-body); }
  .cp-wrapup__json { font-size: var(--mk-fs-micro); }
  .cp-rawview__pre { font-size: var(--mk-fs-micro); }
  .cp-trace-panel > summary { font-size: var(--mk-fs-micro); }
  .cp-trace-panel > summary code { font-size: var(--mk-fs-micro); }
  .cp-trace-list__head { font-size: var(--mk-fs-micro); }
  .cp-trace-list__id { font-size: var(--mk-fs-micro); }
  .cp-trace-list__stage { font-size: var(--mk-fs-micro); }
  .cp-trace-list__emotion, .cp-trace-list__transition { font-size: var(--mk-fs-micro); }
  .cp-trace-list__degraded { font-size: var(--mk-fs-micro); }
  .cp-trace-list__focus, .cp-trace-list__reason { font-size: var(--mk-fs-micro); }
  .cp-trace-list__signal { font-size: var(--mk-fs-micro); }
  .cp-trace-list__metrics > span { font-size: var(--mk-fs-micro); }
  .cp-trace-list__metrics code { font-size: var(--mk-fs-micro); }
  .cp-trace-list__flags > span { font-size: var(--mk-fs-micro); }
  .cp-trace-list__blockers { font-size: var(--mk-fs-micro); }
  .cp-trace-list__body { font-size: var(--mk-fs-micro); }
}

/* ================= 暗色模式（D1 补完）：会话座舱 ================= */
html[data-theme='dark'] {
  /* hover 补漏：rgba(0,0,0,0.02) 叠在暗色底上不可见，用与阶段步点同档的实色 */
  .cp-sidebar__toggle:hover { background: #252627; }
  /* 2026-11-30：非选中瓦片不再铺蓝底——蓝色边框/底色只给 activeTab（.cp-stp--current）。
     业务进度由格内徽标与右上角「已完成」文字表达（2026-12-03 撤实心步点）。 */
  .cp-stp--active:not(.cp-stp--current) { background: var(--mk-surface); }
  .cp-transcript__message { background: #19191a; border-left-color: #313235; }
  .cp-transcript__message.is-teacher { background: color-mix(in srgb, var(--wf-color-primary) 12%, transparent); border-left-color: var(--mk-blue); }
  .cp-transcript__message.is-learner { background: rgba(45, 212, 191, 0.1); border-left-color: var(--mk-teal); }
  /* 2026-11-09 微调：暗色下真实模式学习者卡也要盖过上面 .is-learner 的青色，落到深蓝底（令牌 --mk-blue-bg-strong 暗色档） */
  .cp-transcript__message.is-learner.is-real-learner { background: var(--mk-blue-bg-strong); border-left-color: var(--mk-blue); }
  /* 目标页例外：学习者是细蓝条 + 亮字，助手是柔和灰字 + 细线，两者都不铺整块底色。 */
  .cp-goal-msg.is-learner { background: transparent; border-left-color: var(--mk-blue); }
  .cp-goal-msg.is-teacher { background: transparent; }
  .cp-review { background: #19191a; }
  .cp-review__badge, .cp-lesson-head__state { background: var(--mk-close-bg); }
  .cp-lesson-head__state[data-state='active'] { background: color-mix(in srgb, var(--wf-color-primary) 18%, transparent); color: var(--mk-accent-deep); }





  .cp-log__phase { background: color-mix(in srgb, var(--wf-color-primary) 16%, transparent); color: var(--wf-color-primary-light); }
  /* 补漏：wrapup 分数/卡片/小节/trace 面板/时间线标签 */
  .cp-lesson-wrapup__score { background: #232325; color: var(--mk-muted); }
  .cp-lesson-wrapup__score--primary { background: color-mix(in srgb, var(--wf-color-primary) 16%, transparent); color: var(--mk-ghost-fg); }
  .cp-wrapup-card,
  .cp-wrapup-section,
  .cp-trace-panel { background: #19191a; border-color: var(--wf-border-light); }
  .cp-trace-list__body { background: #202122; }
  .cp-timeline__kind[data-kind='referee'] { background: color-mix(in srgb, var(--wf-color-danger) 14%, transparent); color: var(--wf-color-danger); }
  .cp-timeline__kind[data-kind='private'] { background: color-mix(in srgb, var(--mk-purple) 16%, transparent); color: var(--wf-color-accent-light); }
  .cp-timeline__kind[data-kind='log'] { background: rgba(129, 140, 248, 0.14); color: #a5b4fc; }
  .cp-timeline__kind[data-kind='goal'] { background: color-mix(in srgb, var(--mk-purple) 16%, transparent); color: var(--wf-color-accent-light); }
  .cp-timeline__kind[data-kind='path'] { background: rgba(251, 191, 36, 0.14); color: #fcd34d; }
  .cp-timeline__kind[data-kind='teaching'] { background: rgba(74, 222, 128, 0.14); color: var(--mk-btn-ok-fg); }
  .cp-timeline__kind[data-kind='evidence'] { background: color-mix(in srgb, var(--mk-teal) 14%, transparent); color: var(--mk-teal); }
  .cp-timeline__stage[data-stage='goal'] { background: color-mix(in srgb, var(--mk-purple) 16%, transparent); color: var(--wf-color-accent-light); }
  .cp-timeline__stage[data-stage='path'] { background: rgba(251, 191, 36, 0.14); color: #fcd34d; }

  .cp-lesson-head { background: #19191a; }
  .cp-wrapup-card__icon { background: #252627; }
  /* 补漏 2：课时总结渐变底/stats/骨架屏/eval/trace 徽章/预算条文字 */
  .cp-trace-list > li { background: #19191a; }
  .cp-timeline__kind { background: var(--mk-close-bg); }
  .cp-timeline__stage { background: color-mix(in srgb, var(--wf-color-primary) 16%, transparent); color: var(--mk-ghost-fg); }
  .cp-timeline__stage[data-stage='learning'],
  .cp-timeline__stage[data-stage='teaching'] { background: rgba(74, 222, 128, 0.14); color: var(--mk-btn-ok-fg); }
  .cp-trace-list__stage { background: color-mix(in srgb, var(--wf-color-primary) 16%, transparent); color: var(--mk-ghost-fg); }
  .cp-trace-list__stage[data-stage='learning'] { background: rgba(74, 222, 128, 0.14); color: var(--mk-btn-ok-fg); }
  .cp-trace-list__emotion,
  .cp-trace-list__transition { background: var(--mk-close-bg); color: var(--mk-ghost-fg); }
  .cp-trace-list__metrics > span,
  .cp-trace-list__kv > span { background: #232325; }
  .cp-trace-list__flags > span { background: var(--mk-close-bg); }
  .cp-trace-list__flags > span.active { background: color-mix(in srgb, var(--wf-color-primary) 16%, transparent); color: var(--mk-ghost-fg); border-color: color-mix(in srgb, var(--wf-color-primary) 45%, transparent); }
}

/* ===== 全链路复盘工作台：顶栏/步条固定，Tab 内容区占满剩余视口 =====
   四页签共用同一外壳。2026-12-05 走查修正：这里原先写着「页面自身不滚，滚动只发生在各 Tab
   的正文区内」，实际结果是「学习 / 总结」两页把长对话关进固定高度的框里搞双滚动条——
   页面一条、正文一条，鼠标停进正文后滚到底不再把滚动交给页面（课堂最后一屏被视口底边硬切）。
   改为：目标 / 路径维持原样（这两页本来就跑得顺），学习 / 总结改走整页单层滚动。 */
.cp.mk-page--fill { gap: 0; padding-bottom: 16px; }
.cp.mk-page--fill > .cp-headpanel,
.cp.mk-page--fill > .cp-steptabs { flex: 0 0 auto; }
.cp.mk-page--fill .cp-body {
  flex: 1 1 auto;
  min-height: 0;
  margin-top: 14px;
  align-items: stretch;
}
.cp.mk-page--fill .cp-main {
  display: flex;
  flex-direction: column;
  gap: var(--wf-space-4);
  min-height: 0;
  /* 2026-12-12 走查：主区沿用基线的 align-self:start，在「全链路复盘」壳里不参与栅格拉伸——
     右栏方案把卡片撑到 621 后就不再长，视口 990 时卡片下方留 127px 页面灰底，
     看起来像页面没加载完。fill 模式主区跟随 .cp-body 高，卡片一直到视口底边。 */
  align-self: stretch;
}
.cp.mk-page--fill .cp-main > .mk-card {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.cp.mk-page--fill .cp-main > .mk-card > .mk-card__head { flex: 0 0 auto; }
.cp.mk-page--fill .cp-main > .mk-card > .pjp,
.cp.mk-page--fill .cp-main > .mk-card > .cp-goal-grid { flex: 1 1 auto; min-height: 0; }
/* 路径页滚动发生在 PathJourneyPanel 的左/右两栏内部；卡片与 .pjp 本身不再滚动 */
.cp.mk-page--fill .cp-main > .mk-card > .pjp { overflow: hidden; }

/* 2026-12-18 用户反馈「无法滚动」：fill 壳把 .cp 锁在视口高，.cp-body/.cp-main/.mk-card 的 flex:1 + min-height:0
   把学习/总结两页也撑成与视口同高；长对话/长总结又被 .mk-card 的 overflow:clip 裁掉，于是 .cp 的
   scrollHeight === clientHeight，一条滚动条都没有。只在这两个内容自然增高的阶段取消拉伸，让卡片
   按内容长高、由 .cp 根这一条滚动条滚动（目标/路径仍保留原来的各自内滚）。 */
.cp.mk-page--fill.cp--stage-flow .cp-body { flex: 0 0 auto; }
.cp.mk-page--fill.cp--stage-flow .cp-main { flex: 0 0 auto; align-self: start; min-height: 0; }
.cp.mk-page--fill.cp--stage-flow .cp-main > .mk-card { flex: 0 0 auto; min-height: 0; }

/* 目标：左对话与右栏各自内滚，卡片本身不滚。
   2026-12-12 走查：右栏此前只有方案栏自己 overflow-y:auto，资料折叠项在方案栏外，
   一展开就把整张卡片撑高、把页面拉长；改为整个右栏是唯一滚动容器（方案 + 资料一起滚），
   资料再长也停在卡片框内，不会掉到视口外。 */
.cp.mk-page--fill .cp-goal-grid { overflow: hidden; }
.cp.mk-page--fill .cp-goal-convo { min-height: 0; overflow-y: auto; }
.cp.mk-page--fill .cp-goal-side { min-height: 0; overflow-y: auto; }
.cp.mk-page--fill .cp-goal-panel { position: static; max-height: none; overflow: visible; }

/* 右栏控制台：2026-12-05 起页面按内容增高（不再锁视口），侧栏回到自己的 sticky 口径——
   此前为「页内固定壳」写的 static + height:100% + 内滚会让它在长页面上被拉满整屏。 */
.cp.mk-page--fill .cp-sidebar { position: sticky; top: 84px; }

/* 教学：240px 左目录 + 对话（2026-12-03 与总结页同一副双栏骨架；第 3 栏已撤）
   2026-12-05 走查：本组原先给「学习 / 总结」两页各锁一条内滚动（grid/card overflow:hidden
   + 右栏 height:100% + overflow-y:auto），页面与正文区两条滚动条并存——鼠标停在对话上
   滚到底不会把滚动交给页面，课堂最后一屏被视口底边硬切。改为两页都走整页单层滚动：
   外壳不再 locked，右栏不再内滚，左目录 sticky 吸顶。 */
.cp.mk-page--fill .cp-learn-grid { grid-template-columns: 240px minmax(0, 1fr); }
.cp-learn-work { display: grid; grid-template-columns: minmax(0, 1fr); }
/* 左目录吸顶（学习页）：往下翻 28 轮长对话时课次表始终停在手边 */
.cp.mk-page--fill .cp-learn-grid > .cp-learn-tree {
  position: sticky;
  top: 16px;
  max-height: calc(100vh - 96px);
  overflow-y: auto;
}

/* 总结：同样交给整页滚动，外壳不再锁高，短内容由 min-height 兜住 */
.cp.mk-page--fill .cp-wrapup-layout { align-items: start; }
.cp.mk-page--fill .cp-wrapup-tree {
  position: sticky;
  top: 16px;
  max-height: calc(100vh - 96px);
  overflow-y: auto;
}
.cp.mk-page--fill .cp-wrapup-pane { display: grid; align-content: start; }
/* 本课总结正文左对齐：原 margin-inline:auto 在宽屏把正文整体右推（顶栏徽标贴左、正文缩进 180px） */
.cp-lesson-wrapup__grid { margin-inline: 0; }
/* 控制态键值左对齐紧凑排布：flex:1 曾把 5 个短词甩开上千像素 */
.cp-state__control { gap: var(--wf-space-2) 28px; }
.cp-state__kv { flex: 0 0 auto; min-width: 0; }

@media (max-width: 900px) {
  /* 窄屏：整页滚动（与 2026-12-05 的桌面口径一致），只保留「双栏落成单栏」这一条。
     原有的「退回整页滚动 / 抬起内滚」那组规则是为桌面内滚模型写的，桌面已改单层滚动，
     再留着会把课树的 sticky 与 max-height 一起压掉。 */
  .cp.mk-page--fill .cp-learn-grid { grid-template-columns: 1fr; }
  .cp.mk-page--fill .cp-main > .mk-card > .cp-wrapup-layout { grid-template-columns: minmax(0, 1fr); }
  /* 单栏时左目录不再吸顶（它已经在正文上方，吸住会盖住对话） */
  .cp.mk-page--fill .cp-learn-grid > .cp-learn-tree,
  .cp.mk-page--fill .cp-wrapup-tree { position: static; max-height: none; }
}

@media (max-width: 640px) {
  /* 手机上单行横排会把概念名压成 3 行：概念名独占首行，状态/条/百分比右排第二行 */
  .cp-lesson-wrapup__kp { flex-wrap: wrap; row-gap: var(--wf-space-1); }
  .cp-lesson-wrapup__kp-name { flex: 1 1 100%; }
  .cp-lesson-wrapup__kp-status { margin-left: auto; }
  .cp-lesson-wrapup__kp-bar { flex: 0 0 96px; width: 96px; }
  /* 头部面板窄屏收内衬，控制台的反向内衬跟着改，保持全宽工具行不被裁 */
  .cp-headpanel { padding: 14px 16px; }
  .cp-headpanel:has(> .cp-console) { padding-bottom: 0; }
  .cp-console { margin-left: -16px; margin-right: -16px; padding-left: 16px; padding-right: 16px; }
}
</style>
