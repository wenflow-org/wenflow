<template>
  <div class="mk-page mk-page--fill cp">
    <!-- ===== hero（原型 renderSessionDetail）：会话身份 + 状态/阶段 pills + 真实能力动作 =====
         主标题传会话主题（2026-10-04 全站评审 P2-7：截断裸会话 ID 做 24px/700 主标题不可读，
         人类可读主题此前缩在 12.5px 副行）；无主题回退 shortId。会话 ID 降为 pills 行 meta。 -->
    <MkDetailHero class="cp-hero" :avatar="heroAvatar" :title="heroTitle" :sub="heroSub">
      <template #pills>
        <!-- 状态 pill：生命周期合成态（与原顶栏徽章同源，原型 statusPill 位） -->
        <span class="mk-badge" :class="`mk-badge--${heroStatusTone}`" :title="statusTitle">{{ heroStatusText }}</span>
        <!-- 路径进度 pill（2026-10-31 外部评审 P1-1）：主标题是路径名后，「已完成」只指本节课堂，
             首屏须并列路径真实进度（子任务口径，与 Path 阶段步点同源），不再让 1/13 读成学完 -->
        <span
          v-if="heroUsesPathTitle && pathProgressText && !pathProgressRepeatedInStepper"
          class="mk-badge mk-badge--muted"
          :title="`路径进度按子任务统计（与「阶段推进」步点同源）：${pathProgressText}`"
        >路径 {{ pathProgressText }}</span>
        <!-- 运行上下文（2026-12-10 用户「这不重复吗」）：原先单独一条 cp-topbar 承载
             模式 / 自动驾驶 / 模拟日 / AI 预算，与壳层面包屑、hero 标题和状态条同屏重复。
             现在折成 pills：页面只保留壳层一条头，唯一读数不丢，身份类重复项（仿真操控台
             标题、截断 ID、返回钮）撤掉——返回由壳层面包屑/返回箭头承担。 -->
        <span v-if="!isRealMode" class="mk-badge mk-badge--muted" :title="`仿真操控台 · 会话 ${sessionId}`">{{ modeText }}</span>
        <span
          v-if="!isRealMode && autopilotRunning"
          class="mk-badge mk-badge--info"
          :title="`自动驾驶进行中：已推进 ${Number(autopilot.steps || 0)} 步（暂停入口在下方控制台）`"
        >自动驾驶 · {{ Number(autopilot.steps || 0) }} 步</span>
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
         （① 自动驾驶 / ② 阶段操作 / ③′ 黑盒入口），真实会话下恒无内容 → 此前只剩一条
         18px 空带带 1px 下边框，像一条无来由的分隔线；无内容就不渲染。 -->
    <div v-if="!isRealMode && !(isBlackbox && isTerminal)" class="cp-console">
      <div class="cp-console__actions">
        <!-- ① 执行推进（跨阶段：自动驾驶（全流程后台）/ 停止自动驾驶；黑盒与真实会话不提供） -->
        <template v-if="!isRealMode && !isBlackbox">
          <template v-if="autopilotQueued">
            <button type="button" class="cp-btn" :disabled="busy" title="自动驾驶运行名额已满，正在排队等待" @click="act('autopilotStop')">取消排队（第 {{ autopilot.queuePosition || 1 }} 位）</button>
          </template>
          <template v-else-if="!autopilotRunning">
            <button v-if="!autopilotStopping" type="button" class="cp-btn cp-btn--primary" :disabled="autopilotStartDisabled" :title="autopilotStartTitle" @click="act('autopilotStart')">{{ assistedAutopilotLabel }}</button>
            <button v-else type="button" class="cp-btn" disabled title="已请求暂停：等当前回合返回后停住，进度与对话保留" @click="act('autopilotStart')">正在暂停（等待当前轮返回）…</button>
          </template>
          <button v-else type="button" class="cp-btn" :disabled="busy" title="当前回合结束后暂停，进度与对话保留；点「继续运行」从断点续跑" @click="act('autopilotStop')">暂停</button>
          <span class="cp-console__sep"></span>
        </template>

        <!-- ② 阶段操作（随当前页签切换） -->
        <template v-if="!isRealMode && !isBlackbox && activeTab === 'goal'">
          <button type="button" class="cp-btn" :disabled="goalStepDisabled" :title="goalStepTitle" @click="act('step')">推进一步</button>
          <button type="button" class="cp-btn" :disabled="goalAutoDisabled" :title="goalAutoTitle" @click="act('auto')">自动推进目标</button>
          <button type="button" class="cp-btn" :disabled="advancePathDisabled" :title="advancePathTitle" @click="act('advancePath')">生成路径</button>
          <button v-if="goalConverged" type="button" class="cp-btn" @click="selectStageTab('path')">前往路径 →</button>
        </template>
        <template v-if="!isRealMode && !isBlackbox && activeTab === 'path'">
          <button type="button" class="cp-btn" :disabled="advancePathDisabled" :title="advancePathTitle" @click="act('advancePath')">生成路径</button>
          <!-- 教学已启动后本页不再挂「待启动」引导态（2026-10-31 四轮评审 R2）：
               课堂已在「学习」页签推进（甚至已完成第 1 课），主位让给「进入课堂」；
               启动教学只在真正未开始时出现 -->
          <button v-if="hasLearningProgress" type="button" class="cp-btn cp-btn--primary" title="教学已在「学习」页签进行中" @click="selectStageTab('learning')">进入课堂 →</button>
          <button v-else type="button" class="cp-btn cp-btn--primary" :disabled="startLearningDisabled" :title="startLearningTitle" @click="act('startLearning')">启动教学</button>
          <button type="button" class="cp-btn" :disabled="resetPathDisabled" :title="resetPathTitle" @click="act('resetPath')">重建路径</button>
        </template>
        <template v-if="!isRealMode && !isBlackbox && activeTab === 'learning'">
          <button v-if="!hasLearningProgress" type="button" class="cp-btn cp-btn--primary" :disabled="startLearningDisabled" :title="startLearningTitle" @click="act('startLearning')">启动教学</button>
          <template v-else>
            <button type="button" class="cp-btn" :disabled="learnStepDisabled" :title="learnStepTitle" @click="act('step')">推进一步</button>
            <button type="button" class="cp-btn cp-btn--primary" :disabled="learnAutoDisabled" :title="learnAutoTitle" @click="act('auto')">自动推进本课</button>
            <label class="cp-turn-cap-label" title="本屏临时值，只作用于接下来这一次推进">
              每课回合上限
              <input v-model.number="learnAutoTurnCap" type="number" min="1" max="100" class="cp-turn-cap" title="本屏临时值，超出 1–100 时按 1 或 100 处理" aria-label="每课回合上限" @change="learnAutoTurnCap = clampLearnAutoTurnCap()" />
            </label>
            <!-- 进行中重开本课（失败后的「重试」由生命周期区统一承载，不重复；失败终态也不再给） -->
            <button v-if="!isInterruptedTerminal" type="button" class="cp-btn" :disabled="resetLearningDisabled" :title="resetLearningTitle" @click="act('resetLearn')">重开本课</button>
          </template>
        </template>
        <template v-if="!isRealMode && !isBlackbox && activeTab === 'wrapup'">
          <button v-if="!hasWrapup" type="button" class="cp-btn" :disabled="wrapupDisabled" :title="wrapupTitle" @click="act('wrapup')">生成终局总结</button>
        </template>

        <!-- ③ 会话生命周期已迁至 hero 动作区（原型 hero 右侧动作位），此处不再重复 -->
        <!-- ③′ 黑盒进程控制（2026-12-04 座舱盲盒修复）：
             「黑盒」禁的是人工替学习者写回复/跳步，不禁止对实验进程做 启动/暂停/继续。
             此前这里只有 终止 + 重跑，黑盒会话建出来后没有任何「开始跑」的入口——
             会话停在 created、日志空白、主区全黑，运营只能干等（吴之遥 2026-12-04 实证）。
             暂停/继续复用自动驾驶的协作式语义：暂停=当前回合结束即停，继续=从断点续跑。 -->
        <template v-if="!isRealMode && isBlackbox">
          <template v-if="!isTerminal">
            <template v-if="autopilotQueued">
              <button type="button" class="cp-btn" :disabled="busy" title="运行名额已满，正在排队等待" @click="act('autopilotStop')">取消排队（第 {{ autopilot.queuePosition || 1 }} 位）</button>
            </template>
            <template v-else-if="autopilotStopping">
              <button type="button" class="cp-btn" disabled title="当前回合结束后停住，数据完整">正在暂停（等待当前轮返回）…</button>
            </template>
            <template v-else-if="autopilotRunning">
              <button type="button" class="cp-btn cp-btn--primary" :disabled="busy" title="当前回合结束后暂停，可随时继续" @click="act('autopilotStop')">暂停</button>
            </template>
            <template v-else>
              <button type="button" class="cp-btn cp-btn--primary" :disabled="busy" :title="blackboxStartTitle" @click="act('autopilotStart')">{{ blackboxStartLabel }}</button>
            </template>
            <!-- 重跑只对终态开放：进行中那颗常态禁用，title 说明「实验结束后才能重跑」，
                 避免运营以为能在一轮跑到一半时再开一轮 -->
            <button v-if="!autopilotRunning && !autopilotQueued" type="button" class="cp-btn" :disabled="busy || !isTerminal" :title="blackboxRerunTitle" @click="act('rerun')">按原输入重跑</button>
            <span class="cp-console__sep"></span>
            <!-- 终止只在未终态出现：终态还给「终止」会让已经停下的实验看起来还能再停一次 -->
            <button type="button" class="cp-btn cp-btn--danger" :disabled="busy" title="终止当前黑盒实验：公开轨迹与评估保留，不可撤销" @click="act('abandon')">终止实验</button>
          </template>
        </template>
        <!-- 黑盒模式声明（2026-10-04 全站评审 P3#13）：真实会话的「只读监控」声明已并入
             顶栏模式 chip（modeText 单源），此处不再对真实会话重复一遍。
             2026-12-04：措辞限定在「对话内容」，避免被读成「连进程都不能控制」。 -->
        <span v-if="isBlackbox" class="cp-console__note">
          黑盒模式：不代写回复，可暂停 / 继续 / 终止
        </span>
      </div>
    </div>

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
        :disabled="isBlackbox && !isTerminal"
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
            :class="{ 'cp-steptab__flag--interrupt': stepMetaParts(st).status === '中断' }"
          >{{ stepMetaParts(st).status }}</span>
          <span v-if="stepMetaParts(st).metric" class="cp-steptab__metric">{{ stepMetaParts(st).metric }}</span>
        </span>
      </button>

      <!-- 右侧就地操作：内容跟着当前阶段变，不再另起一层工具条。
           路径的「全部折叠」由 PathJourneyPanel 经 data-stage-tools 挂到这里（2026-12-06），
           与目标页的「仅看学习者」同一条右缘；不再挂在路径卡头顶、悬在右栏上方。 -->
      <div class="cp-steptabs__aside">
        <label v-if="activeTab === 'goal' && goalConversationMessages.length && (!isBlackbox || isTerminal)" class="cp-steptabs__check">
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
        <!-- 首次加载失败兜底（对齐页内 cp-degrade 模式）：否则失败仅 toast，主区永远停在骨架/「加载中…」 -->
        <section v-if="sessionLoadFailed && !session" class="mk-card">
          <p class="cp-degrade">会话数据加载失败 <button type="button" class="mk-link" @click="refresh">重试</button></p>
        </section>

        <!-- 黑盒运行态（2026-12-04 座舱盲盒修复）：黑盒会话不渲染四条阶段正文，
             此前主区整片空白，看不出后台到底在不在跑。这里给一块「一秒知生死」的状态卡：
             当前步骤 + 已运行时长 + 最近心跳 + 失败/中断原因，超时无推进再降级为告警。 -->
        <section
          v-if="isBlackbox"
          role="tabpanel"
          :id="`cp-tabpanel-blackbox`"
          class="mk-card cp-bbstate"
          :class="`cp-bbstate--${blackboxRunTone}`"
        >
          <div class="mk-card__head">
            <h3 class="mk-card__title">黑盒运行</h3>
            <span v-if="!isTerminal" class="mk-card__meta">{{ blackboxRunStageText }}</span>
          </div>
          <div class="cp-bbstate__body">
            <p v-if="blackboxFailureText" class="cp-bbstate__alert" role="alert">
              <span class="mk-badge mk-badge--bad">已中断</span>
              <span class="cp-bbstate__alert-text">{{ blackboxFailureText }}</span>
            </p>
            <div v-if="!isTerminal" class="cp-bbstate__row">
              <span class="cp-bbstate__label">当前步骤</span>
              <span class="cp-bbstate__value">{{ blackboxStepText }}</span>
            </div>
            <div class="cp-bbstate__row">
              <span class="cp-bbstate__label">已运行</span>
              <span class="cp-bbstate__value mono">{{ blackboxElapsedText }}</span>
            </div>
            <div class="cp-bbstate__row">
              <span class="cp-bbstate__label">{{ isTerminal ? '结束于' : '心跳' }}</span>
              <span class="cp-bbstate__value">{{ isTerminal ? blackboxEndedText : blackboxHeartbeatText }}</span>
            </div>
            <!-- 终态摘要（2026-12-10 终态分叉）：结束后只剩「跑出了什么」这个问题，
                 心跳/当前步骤都是运行中的语言。这里给一句阶段结论 + 两条内容计数。 -->
            <div v-if="isTerminal" class="cp-bbstate__summary">
              <p class="cp-bbstate__outcome">{{ blackboxOutcomeText }}</p>
              <p class="cp-bbstate__facts">
                <span>{{ goalRoundText || '目标对话暂无记录' }}</span>
                <!-- 计数读的是 blackbox.publicTrace，不是抽屉里的日志条数（两者实测 1 vs 2）：
                     标签必须写「公开轨迹」，否则与「课堂记录 2 条」当场打架。 -->
                <span>公开轨迹 {{ blackboxTraceCount }} 条</span>
              </p>
            </div>
            <p v-if="blackboxStalled" class="cp-bbstate__stalled" role="status">
              长时间无响应，可能队列阻塞或上游模型超时。
              <button type="button" class="mk-link" @click="goExecLogs">查看执行日志 →</button>
            </p>
            <p v-else-if="blackboxIdleHint" class="cp-bbstate__idle">{{ blackboxIdleHint }}</p>
            <div class="cp-bbstate__actions">
              <button
                v-if="blackboxCanStart"
                type="button"
                class="mk-btn mk-btn--primary"
                :disabled="busy"
                title="后台自动推进：目标 → 路径 → 课堂全部跑完"
                @click="act('autopilotStart')"
              >开始运行</button>
              <button
                type="button"
                class="mk-btn"
                title="本页抽屉：逐轮课堂事件 + 白板快照 + 路径/证据事件"
                @click="openLogsDrawer('logs')"
              >课堂记录</button>
              <button
                type="button"
                class="mk-btn"
                title="离开本页：跳到执行日志页并按这条会话筛选（模型调用、错误、耗时）"
                @click="goExecLogs"
              >执行日志</button>
            </div>
          </div>
        </section>

        <!-- 学习路径（Path 页签 = 路径内容本体，2026-10-12 拍板）：独立路径详情页已退役，
             路径内容（阶段折叠/任务行/资料引用/治理动作）长在座舱这一页（PathJourneyPanel）。
             2026-12-05：卡头标题「关联学习路径」撤掉（Tab 栏已写「路径」），
             只留右缘的治理动作条，做成贴合内容顶部的细行而不是整块卡头。 -->
        <section v-if="(!isBlackbox || isTerminal) && activeTab === 'path'" role="tabpanel" :id="`cp-tabpanel-path`" :aria-labelledby="`cp-tab-path`" class="mk-card">
          <div class="cp-stage-meta cp-stage-meta--tools">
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
            <div v-else class="cp-cardbody">
              <p v-if="pathStatusFailed" class="cp-degrade">路径状态获取失败 <button type="button" class="mk-link" @click="loadPathStatus">重试</button></p>
              <p v-else-if="pathGenerationInProgress" class="cp-none">路径课程仍在生成，稍后自动刷新。</p>
              <p v-else class="cp-none">{{ pathEmptyHint }}</p>
            </div>
          </template>
        </section>

        <!-- Goal 对话（2026-12-05：卡头标题撤掉——上方 Tab 栏已经写着「目标」，
             这里再复读一遍「目标对话」纯属套壳。只留一条紧贴内容的轻量口径行，
             「仅看学习者」已上移到 Tab 栏右端，不再在同一屏出现第二个同义开关。） -->
        <section v-if="(!isBlackbox || isTerminal) && activeTab === 'goal'" role="tabpanel" :id="`cp-tabpanel-goal`" :aria-labelledby="`cp-tab-goal`" class="mk-card">
          <div v-if="session" class="cp-stage-meta">
            <span>{{ goalConversationMessages.length ? `${goalConversationMessages.length} 条对话` : '暂无记录' }}</span>
            <template v-if="goalConverged"> · 已确认</template>
          </div>
          <!-- 目标页宽屏两栏（2026-11-30 用户走查 4K 留白）：左 60% 完整对话，右 40% 结构化
               目标确认方案。对话不再把整卡内容锁在 760px 左缘；右侧面板桌面端 sticky，复盘时
               「左看过程 → 右核结论」不必上下翻。窄屏 <1024px 自动回落上下单栏。 -->
          <!-- 右栏只要有内容（目标方案 或 学习者资料）就保留 320px 一列；
               两者都没有时才收成单栏，避免留一条空黑边。 -->
          <div class="cp-goal-grid" :class="{ 'cp-goal-grid--solo': !goalUnderstanding && !goalProposal && !realMaterials.length }">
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
                    compact
                    title="尚未产生目标对话"
                    
                  />
                </template>
              </div>
            </div>

            <!-- 右侧：目标确认方案 + 学习者资料。
                 2026-12-05：资料从「对话下方整块横向大卡」搬进右栏折叠项。两块**各自独立**——
                 资料不依赖目标方案是否存在（此前挂在 aside 里，没生成方案时资料整块凭空消失）。 -->
            <div v-if="goalProposal || goalUnderstanding || realMaterials.length" class="cp-goal-side">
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
              <details v-if="realMaterials.length" class="cp-goal-mats" :class="{ 'cp-goal-mats--solo': !goalProposal && !goalUnderstanding }">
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
        <section v-if="(!isBlackbox || isTerminal) && activeTab === 'learning'" role="tabpanel" :id="`cp-tabpanel-learning`" :aria-labelledby="`cp-tab-learning`" class="mk-card">
          <!-- 未进入（○ 阶段还没走到）：不给灰掉不可点的课表树 + 右侧死黑空栏。
               那两样并排只会读成「这里有课但你打不开」，而实际是「还没开课」。
               2026-12-05 用户走查：一块居中轻空态说清事实即可。 -->
          <div v-if="stepState('learning') === 'idle'" class="cp-stage-empty">
            <p class="cp-stage-empty__title">学习者尚未开始首节课</p>
            <p class="cp-stage-empty__desc">开课后显示课堂实录与作答回放</p>
          </div>
          <!-- 无课程且无课堂数据时整卡收敛为单一空态（2026-10-31 三轮评审 P1：原左右两栏各渲染
               各的空态文字，左右错位并列读作两句话打架）。真实会话可能只有课堂转录/检查点而没有
               建课树（里程碑未建课）——此时不能藏掉课堂数据，对话独占整行展示。 -->
          <div v-else-if="!lessonTree.length && !learnTimeline.length" class="cp-learn-empty">
            <p class="cp-none">尚未生成课程，请先生成学习路径并启动教学。</p>
          </div>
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
                <button v-if="viewedLesson?.hasSummary" type="button" class="mk-link cp-lesson-bar__link" @click="openViewedLessonWrapup">查看本课总结 →</button>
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
        <section v-if="(!isBlackbox || isTerminal) && activeTab === 'wrapup'" role="tabpanel" :id="`cp-tabpanel-wrapup`" :aria-labelledby="`cp-tab-wrapup`" class="mk-card">
          <!-- 未进入：同 Learn 页，不给灰课表树 + 死黑空栏 -->
          <div v-if="stepState('wrapup') === 'idle'" class="cp-stage-empty">
            <p class="cp-stage-empty__title">还没有课后总结</p>
            <p class="cp-stage-empty__desc">课堂收尾后生成评估与总结</p>
          </div>
          <template v-else>

          <!-- 2026-11-30 用户「顶部横排课表撑不住多课」：复用「学习」页签的左课表 / 右正文双栏。
               左侧列全路径课程（有总结的可点、没有的置灰），右侧只展示选中课的评估与总结。 -->
          <div class="cp-wrapup-layout" :class="{ 'cp-wrapup-layout--notree': !lessonTree.length }">
            <CockpitLessonTree
              v-if="lessonTree.length"
              class="cp-wrapup-tree"
              :groups="lessonTree"
              :active-task-id="selectedWrapupLesson?.taskId"
              label="选择课程总结"
              variant="wrapup"
              :number-of="lessonNumber"
              :is-disabled="wrapupLessonDisabled"
              :title-of="wrapupLessonTitle"
              @select="onWrapupSelect"
            />

            <div class="cp-wrapup-pane">
            <div v-if="selectedWrapupLesson" class="cp-wrapup-lesson">
              第 {{ lessonNumber(selectedWrapupLesson.taskId) }} 课 · {{ selectedWrapupLesson.title }}
              <span v-if="wrapupSourceLine" class="cp-wrapup-lesson__src">{{ wrapupSourceLine }}</span>
            </div>

            <!-- 路径调整建议（2026-12-05 归位）：建议本就是这节课的课后评估产物，
                 主阵地就该在这里。此前它被抬成横跨四阶段的全局黄条，出处断链。
                 三要素齐全：出处（第 X 课后 · 时间）+ 正文 + 处理状态。
                 配色按 Quiet UI：1px 中性细框，只有状态词用色，不刷黄底。 -->
            <section v-if="currentAdvisoryMeta" class="cp-advcard" aria-label="路径调整建议">
              <header class="cp-advcard__head">
                <span class="cp-advcard__origin">{{ currentAdvisoryMeta.origin }}</span>
                <span
                  class="cp-advcard__status"
                  :class="`cp-advcard__status--${currentAdvisoryMeta.statusKey}`"
                >{{ currentAdvisoryMeta.statusText }}</span>
              </header>
              <p v-if="currentAdvisoryMeta.title" class="cp-advcard__title">{{ currentAdvisoryMeta.title }}</p>
              <p v-if="currentAdvisoryMeta.text" class="cp-advcard__body">{{ currentAdvisoryMeta.text }}</p>
              <footer v-if="currentAdvisoryMeta.learnerNote" class="cp-advcard__foot">
                {{ currentAdvisoryMeta.learnerNote }}
              </footer>
            </section>

          <!-- 2026-11-30：顶部浅蓝读数条退役——全局课数已在步点右上角，本节轮次/理解率
               在下方卡片头；这里只保留「评估与控制态」这一块高信号信息。 -->

          <!-- 评估与控制态（2026-11-24）：四格核心指标 + 单行控制键值。
               本节评估与影子统计合并到同一张卡，避免同一组数字写两遍。 -->
          <div v-if="wrapupMetricCards.length || wrapupControlItems.length" class="cp-state">
            <div class="cp-state__head">
              <span class="cp-state__title">评估与控制态</span>
            </div>
            <div v-if="wrapupMetricCards.length" class="cp-state__metrics">
              <div v-for="card in wrapupMetricCards" :key="card.key" class="cp-metric">
                <div class="cp-metric__head">
                  <span class="cp-metric__label">{{ card.label }}</span>
                  <span v-if="card.tier" class="cp-metric__tier">{{ card.tier }}</span>
                </div>
                <strong class="cp-metric__value">{{ card.value }}</strong>
                <span v-if="card.note" class="cp-metric__note">{{ card.note }}</span>
              </div>
            </div>
            <div v-if="wrapupControlItems.length" class="cp-state__control">
              <span v-for="item in wrapupControlItems" :key="item.label" class="cp-state__kv">
                <span class="cp-state__k">{{ item.label }}</span>
                <b class="cp-state__v">{{ item.value }}</b>
              </span>
              <span v-if="wrapupDistressText" class="cp-state__flag" title="弃课锁最长生效 72 小时">{{ wrapupDistressText }}</span>
            </div>
          </div>

          <!-- 选中课的总结正文：课程切换条已在上方，这里不再重复列课，也不再另起一套「单课总结」。 -->
          <div v-if="wrapupLessonRows.length || summaryLessonWrapup" class="cp-wrapup-detail">
            <MkSkeleton v-if="teachingDetailLoading && !summaryLessonWrapup" variant="rows" :count="3" :h="12" :radius="4" />
                            <div v-else-if="summaryLessonWrapup" class="cp-lesson-wrapup" :class="{ 'is-degraded': summaryLessonWrapup.degraded }">
                  <div class="cp-lesson-wrapup__head">
                    <span class="cp-lesson-wrapup__badge" :class="{ 'is-degraded': summaryLessonWrapup.degraded }">
                      {{ summaryLessonWrapup.degraded ? '降级总结 · 本课未完整结束' : '本课总结' }}
                    </span>
                    <span class="cp-lesson-wrapup__scores">
                      <span v-if="summaryLessonWrapup.duration" class="cp-lesson-wrapup__score">{{ summaryLessonWrapup.duration }} 分钟</span>
                      <span v-if="summaryLessonWrapup.turnCount" class="cp-lesson-wrapup__score">{{ summaryLessonWrapup.turnCount }} 轮对话</span>
                      <span v-if="summaryLessonWrapup.avgUnderstanding !== null" class="cp-lesson-wrapup__score">理解 {{ Math.round(summaryLessonWrapup.avgUnderstanding * 100) }}%</span>
                      <span v-if="summaryLessonWrapup.avgEngagement !== null" class="cp-lesson-wrapup__score">参与 {{ Math.round(summaryLessonWrapup.avgEngagement * 100) }}%</span>
                      <!-- 正常态不挂标签：只有规则回退等非默认来源才在卡片右上角提示。 -->
                      <span v-if="wrapupSourceBadge" class="mk-badge mk-badge--sm mk-badge--muted">{{ wrapupSourceBadge }}</span>
                    </span>
                  </div>
                  <div class="cp-lesson-wrapup__body">
                    <p
                      v-if="summaryLessonWrapup.degraded"
                      class="cp-lesson-wrapup__notice"
                      title="超时或提前中断会使总结降级：仅保留基础学习记录，完整练习建议与课堂评价不生成。"
                    >
                      本节总结为降级版（未完整结束）
                    </p>
                    <!-- 桌面双栏（2026-12-01）：左栏只读长文本；右栏放知识点掌握度与练习建议，
                         两栏高度/密度持平，右缘不再留死白。 -->
                    <div class="cp-lesson-wrapup__grid">
                      <div class="cp-lesson-wrapup__col">
                        <!-- 主题摘要 / 学习评估（2026-10-12 走查）：门槛读这两个字段、卡身却从未渲染——
                             真实课堂的 wrapup 恰好只有这几项，此前卡显示「✓ 本课总结」但正文空空 -->
                        <div v-if="summaryLessonWrapup.topicSummary" class="cp-lesson-wrapup__section">
                          <span class="cp-lesson-wrapup__section-title">主题摘要</span>
                          <p class="cp-lesson-wrapup__text">{{ summaryLessonWrapup.topicSummary }}</p>
                        </div>
                        <!-- 学习评估拆成「亮点 / 改进」两条独立行：原文是一句 `亮点：…改进：…`，
                             混写后既分不出表扬还是纠偏，换行也横跨整个面板。 -->
                        <div v-if="lessonEvaluationParts.good || lessonEvaluationParts.improve || lessonEvaluationParts.unlabeled" class="cp-lesson-wrapup__section">
                          <span class="cp-lesson-wrapup__section-title">学习评估</span>
                          <p v-if="lessonEvaluationParts.unlabeled" class="cp-lesson-wrapup__text">{{ lessonEvaluationParts.unlabeled }}</p>
                          <div v-if="lessonEvaluationParts.good" class="cp-lesson-wrapup__eval-block cp-lesson-wrapup__eval-block--good">
                            <span class="cp-lesson-wrapup__eval-label cp-lesson-wrapup__eval-label--good">亮点</span>
                            <p class="cp-lesson-wrapup__text">{{ lessonEvaluationParts.good }}</p>
                          </div>
                          <div v-if="lessonEvaluationParts.improve" class="cp-lesson-wrapup__eval-block cp-lesson-wrapup__eval-block--warn">
                            <span class="cp-lesson-wrapup__eval-label cp-lesson-wrapup__eval-label--warn">改进</span>
                            <p class="cp-lesson-wrapup__text">{{ lessonEvaluationParts.improve }}</p>
                          </div>
                        </div>

                        <!-- 关键收获 -->
                        <div v-if="summaryLessonWrapup.keyTakeaways.length" class="cp-lesson-wrapup__section">
                          <span class="cp-lesson-wrapup__section-title">关键收获</span>
                          <ul class="cp-lesson-wrapup__takeaways">
                            <li v-for="(t, i) in summaryLessonWrapup.keyTakeaways" :key="i">{{ t }}</li>
                          </ul>
                        </div>
                      </div>

                      <aside class="cp-lesson-wrapup__col cp-lesson-wrapup__col--side">
                        <!-- 知识点掌握：概念名居左，状态 / 120px 进度条 / 百分比贴右缘单行排，
                             条不再整行铺开后在右栏留下大片死白 -->
                        <div v-if="summaryLessonWrapup.knowledgeItems.length" class="cp-lesson-wrapup__section">
                          <span class="cp-lesson-wrapup__section-title">知识点掌握</span>
                          <div v-for="k in summaryLessonWrapup.knowledgeItems" :key="k.name" class="cp-lesson-wrapup__kp" :class="{ 'is-unverified': k.evidenceUnverified }">
                            <span class="cp-lesson-wrapup__kp-name">{{ k.name }}</span>
                            <!-- #134：wrapup skill 未找到回链证据时打的标记，首次有读取方（此前全库零消费） -->
                            <span v-if="k.evidenceUnverified" class="cp-lesson-wrapup__kp-unverified" title="完成时未找到该点的课内回链证据，掌握结论未经核实">证据未核实</span>
                            <span class="cp-lesson-wrapup__kp-status cp-know-state" :data-tone="knowledgeStateTone(k.status)">{{ KNOWLEDGE_STATUS_TEXT[k.status] || k.status }}</span>
                            <span class="mk-minibar cp-lesson-wrapup__kp-bar"><i class="mk-minibar__fill" :data-tone="knowledgeBarTone(k.status)" :style="{ width: Math.min(100, Math.max(0, k.progress || 0)) + '%' }"></i></span>
                            <!-- 口径（2026-12-08 外部走查 P1-3）：本格左侧状态与右侧百分比是两维，
                                 与上图「已掌握 d/t」同一判例。读作「学习中 90%」时容易被当成掌握度 90%，
                                 补一条 title 说明它只是进度读数。 -->
                            <span
                              class="cp-lesson-wrapup__kp-val mono"
                              :title="`进度 ${Math.round(k.progress || 0)}%（progress 读数，不是掌握度）；当前状态「${KNOWLEDGE_STATUS_TEXT[k.status] || k.status}」按平台 status 判定`"
                            >{{ Math.round(k.progress || 0) }}%</span>
                          </div>
                        </div>

                        <!-- 练习建议：从长文本左栏挪到知识点下方，让右栏密度与左栏持平 -->
                        <div v-if="summaryLessonWrapup.practiceAdvice" class="cp-lesson-wrapup__section">
                          <span class="cp-lesson-wrapup__section-title">练习建议</span>
                          <p class="cp-lesson-wrapup__text">{{ summaryLessonWrapup.practiceAdvice }}</p>
                        </div>

                        <!-- 困惑点 -->
                        <div v-if="summaryLessonWrapup.confusionPoints.length" class="cp-lesson-wrapup__section">
                          <span class="cp-lesson-wrapup__section-title">困惑点</span>
                          <ul class="cp-lesson-wrapup__takeaways">
                            <li v-for="(c, i) in summaryLessonWrapup.confusionPoints" :key="i">{{ c }}</li>
                          </ul>
                        </div>
                      </aside>
                    </div>

                    <!-- 情绪 & 认知 -->
                    <div v-if="summaryLessonWrapup.dominantCognitiveLevel" class="cp-lesson-wrapup__meta-row">
                      <span v-if="summaryLessonWrapup.dominantCognitiveLevel">认知: {{ summaryLessonWrapup.dominantCognitiveLevel }} → {{ summaryLessonWrapup.lastCognitiveLevel }}</span>
                      <!-- 情绪计数：原为四个表情前缀（对应正面/中性/受挫/困惑四档），2026-10-14 与自动驾驶
                           状态行同批撤除——同行「认知」「疲劳风险」都是纯文字，表情只重复了后面的数字
                           含义；改词表后读者不必先认表情再对号。 -->
                      <span>情绪: 正面 {{ summaryLessonWrapup.positiveEmotions }} · 中性 {{ summaryLessonWrapup.neutralEmotions }} · 受挫 {{ summaryLessonWrapup.frustratedEmotions }} · 困惑 {{ summaryLessonWrapup.confusedEmotions }}</span>
                      <span v-if="summaryLessonWrapup.fatigueRisk">疲劳风险: {{ summaryLessonWrapup.fatigueRisk }}</span>
                    </div>
                  </div>
                </div>
            <p v-else-if="teachingDetailFailed" class="cp-none">该课总结获取失败，请稍后重试。</p>
            <p v-else class="cp-none">该课暂无可显示的总结。</p>
          </div>

          <!-- 会话未加载先骨架；空态仅在确实加载完（session 存在）后给（2026-10-06 审核 #47） -->
          <div v-if="!session" class="cp-cardbody"><MkSkeleton variant="rows" :count="3" :h="12" :radius="4" /></div>
          <p v-else-if="!summaryLessonWrapup && !wrapupLessonRows.length" class="cp-none" style="padding: 24px 16px;">{{ wrapupEmptyHint }}</p>
            </div>
          </div>
          </template>
        </section>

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
      <aside v-if="showSidebar" class="cp-sidebar">
        <!-- Goal 阶段卡：预生成 Path（左对话 / 右提案 两列语义） -->
        <section v-if="!isRealMode && !isBlackbox && activeTab === 'goal'" class="mk-card">
          <div class="mk-card__head">
            <h4 class="mk-card__title">预生成路径 <span class="cp-aside-dot" :class="hasPath ? 'is-ok' : pathGenerationFailed ? 'is-bad' : goalConverged ? 'is-warn' : 'is-muted'"></span></h4>
            <span class="mk-card__meta">{{ hasPath ? `已生成 ${pathMilestonesView.length} 个里程碑` : goalConverged ? '目标已确认，待生成' : '未生成' }}</span>
          </div>
          <div class="cp-aside-body">
            <template v-if="hasPath">
              <div class="cp-aside-state cp-aside-state--ok">
                <strong>路径方案已生成</strong>
              </div>
            </template>
            <template v-else-if="pathGenerationInProgress">
              <div class="cp-aside-state cp-aside-state--busy">
                <span class="cp-aside-state__spin" aria-hidden="true"></span>
                <strong>正在生成路径方案…</strong>
                <p>稍后自动刷新</p>
              </div>
            </template>
            <template v-else>
              <div class="cp-aside-state" :class="goalConverged ? 'cp-aside-state--warn' : 'cp-aside-state--empty'">
                <span class="cp-aside-state__icon" aria-hidden="true">
                  <CircleDot v-if="goalConverged" :size="20" :stroke-width="1.8" />
                  <Circle v-else :size="20" :stroke-width="1.8" />
                </span>
                <strong>{{ goalConverged ? '路径尚未生成' : '目标尚未确认' }}</strong>
                <p>{{ goalConverged ? '' : '点「推进一步」或「自动推进目标」' }}</p>
              </div>
            </template>
          </div>
        </section>

        <!-- Path 阶段卡：Path 评审（左方案 / 右评审 两列语义） -->
        <section v-if="!isRealMode && !isBlackbox && activeTab === 'path'" class="mk-card">
          <div class="mk-card__head">
            <h4 class="mk-card__title">路径评审 <span class="cp-aside-dot" :class="pathReviewStatus ? 'is-ok' : 'is-muted'"></span></h4>
          </div>
          <div class="cp-aside-body">
            <!-- 已接受后动作行整行撤下（2026-10-31 五轮评审 P6）：此前「评审/接受」按钮与
                 已接受徽章同屏复读 4 遍；决策未落定时才渲染操作 -->
            <div v-if="pathReviewDecision !== 'accept'" class="cp-review-panel__actions">
              <button type="button" class="cp-btn cp-btn--sm" :disabled="reviewPathDisabled" :title="reviewPathTitle" @click="act('reviewPath')">评审</button>
              <button v-if="acceptPathVisible" type="button" class="cp-btn cp-btn--primary cp-btn--sm" :disabled="acceptPathDisabled" :title="acceptPathTitle" @click="act('acceptPath')">接受</button>
              <button v-if="replanPathVisible" type="button" class="cp-btn cp-btn--primary cp-btn--sm" :disabled="replanPathDisabled" :title="replanPathTitle" @click="act('replanPath')">按意见重规划</button>
            </div>
            <div v-if="pathReviewStatus" class="cp-review">
              <div class="cp-review__badges">
                <span class="cp-review__badge" :data-decision="pathReviewDecision">{{ pathReviewDecisionLabel }}</span>
                <span class="cp-review__meta">{{ pathReviewStatusLabel }}<template v-if="pathReviewTime"> · {{ pathReviewTime }}</template></span>
              </div>
              <p v-if="pathReviewReaction" class="cp-review__reaction">{{ pathReviewReaction }}</p>
              <p v-if="pathReviewConcern" class="cp-review__concern">最大顾虑：{{ pathReviewConcern }}</p>
              <ul v-if="pathReviewChanges.length" class="cp-review__changes"><li v-for="(c, i) in pathReviewChanges" :key="i">{{ c }}</li></ul>
              <p v-if="pathReviewReplan" class="cp-review__replan">{{ pathReviewReplan }}</p>
            </div>
            <p v-else class="cp-none">尚未评审。</p>
          </div>
        </section>

        <!-- Learn 阶段卡：运行状态（左课堂 / 右监控 两列语义） -->
        <section v-if="!isRealMode && !isBlackbox && activeTab === 'learning'" class="mk-card">
          <div class="mk-card__head">
            <h4 class="mk-card__title">运行状态 <span class="cp-aside-dot" :class="`is-${autopilotHealth}`"></span></h4>
            <span class="mk-card__meta">{{ sessionStatusLabel }}</span>
          </div>
          <div class="cp-aside-body">
            <!-- 内芯抽共享（审核 #73）：与侧栏折叠运维面板同一份 RunStatusPanel -->
            <RunStatusPanel
              v-model:friction-budget="frictionBudget"
              v-model:sim-model="simModel"
              :autopilot-result-text="autopilotResultText"
              :autopilot-running="autopilotRunning"
              :autopilot-status="autopilot.status"
              :driver="autopilotDriver"
              :stage-done="stageDone"
              :stage-active="stageActive"
              :stage-mini-status="stageMiniStatus"
              :stage-label="stageLabel"
              :is-blackbox="isBlackbox"
              :show-path-readiness="showPathReadiness"
              :path-readiness-tone="pathReadinessTone"
              :path-readiness-text="pathReadinessText"
              :available-models="liveApiConfig?.availableModels || []"
              :friction-saving="frictionSaving"
              :sim-model-saving="simModelSaving"
              v-model:experiment-arm="experimentArm"
              v-model:extension-probe="extensionProbe"
              v-model:advisory-response="advisoryResponse"
              :flags-saving="simFlagsSaving"
              @save-friction="saveFriction"
              @save-model="saveModel"
              @save-flags="saveSimFlags"
            />
          </div>
        </section>

        <!-- 总结阶段卡：总结状态（CP3：原「总结统计」正文复读左卡「N/M 课已完成 · 终局总结已生成」，
             改为行动/状态指向——计数与生成状态由左「学习总结」卡单源承载） -->
        <section v-if="!isRealMode && !isBlackbox && activeTab === 'wrapup'" class="mk-card">
          <div class="mk-card__head">
            <h4 class="mk-card__title">总结状态 <span class="cp-aside-dot" :class="hasWrapup ? 'is-ok' : 'is-muted'"></span></h4>
          </div>
          <div class="cp-aside-body">
            <div class="cp-aside-state" :class="hasWrapup ? 'cp-aside-state--ok' : 'cp-aside-state--empty'">
              <span class="cp-aside-state__icon" aria-hidden="true">
                <Check v-if="hasWrapup" :size="20" :stroke-width="2.2" />
                <Circle v-else :size="20" :stroke-width="1.8" />
              </span>
              <strong>{{ hasWrapup ? '总结已就绪' : '尚未生成总结' }}</strong>
              <p v-if="hasWrapup">{{ WRAPUP_READY_NOTE }}</p>
              <p v-else-if="lessonTree.length">{{ WRAPUP_FINAL_NOTE }}</p>
              <p v-else>{{ WRAPUP_NOT_STARTED_NOTE }}</p>
            </div>
          </div>
        </section>

        <!-- 运行状态（非 Learn tab 时保留为折叠运维面板） -->
        <div v-if="!isRealMode && activeTab !== 'learning'" class="cp-sidebar__section">
          <button type="button" class="cp-sidebar__toggle" :class="{ 'is-open': sidebarOpen.run }" @click="sidebarOpen.run = !sidebarOpen.run">
            <span class="cp-sidebar__toggle-icon">{{ sidebarOpen.run ? '▾' : '▸' }}</span>
            <span>运行状态</span>
            <span v-if="!isTerminal" class="cp-sidebar__toggle-hint">{{ sessionStatusLabel }}</span>
          </button>
          <div v-if="sidebarOpen.run" class="cp-sidebar__body">
            <!-- 同一份内芯（审核 #73 去重）；阶段行恒渲染——本宿主外层已排除 real 模式，
                 原第二处 stages 上的 v-if="!isRealMode" 是恒真冗余，随抽取删除 -->
            <RunStatusPanel
              v-model:friction-budget="frictionBudget"
              v-model:sim-model="simModel"
              :autopilot-result-text="autopilotResultText"
              :autopilot-running="autopilotRunning"
              :autopilot-status="autopilot.status"
              :driver="autopilotDriver"
              :stage-done="stageDone"
              :stage-active="stageActive"
              :stage-mini-status="stageMiniStatus"
              :stage-label="stageLabel"
              :is-blackbox="isBlackbox"
              :show-path-readiness="showPathReadiness"
              :path-readiness-tone="pathReadinessTone"
              :path-readiness-text="pathReadinessText"
              :available-models="liveApiConfig?.availableModels || []"
              :friction-saving="frictionSaving"
              :sim-model-saving="simModelSaving"
              v-model:experiment-arm="experimentArm"
              v-model:extension-probe="extensionProbe"
              v-model:advisory-response="advisoryResponse"
              :flags-saving="simFlagsSaving"
              @save-friction="saveFriction"
              @save-model="saveModel"
              @save-flags="saveSimFlags"
            />
          </div>
        </div>

      </aside>
    </div>

    <!-- 会话日志 / 诊断轨迹抽屉（2026-11-30）：原 340px 常驻右栏在「学习」页签把
         课表 + 课堂正文 + 日志挤成三栏；改为默认收起的右侧抽屉，展开宽度足够读日志原文 JSON。 -->
    <Teleport to="body">
      <div v-if="logsDrawerOpen" class="mk-drawer cp-logdrawer">
        <div ref="logsMaskRef" class="mk-drawer__mask" aria-hidden="true"></div>
        <div
          ref="logsPanelRef"
          class="mk-drawer__panel mk-drawer__panel--md cp-logdrawer__panel"
          role="dialog"
          aria-modal="true"
          aria-label="排障记录"
          tabindex="-1"
        >
          <header class="mk-drawer__head">
            <div class="mk-drawer__heading">
              <!-- 标题用上位词（2026-12-09 抽屉审计）：原先 h2 直接复读当前页签名
                   （「课堂记录」/「诊断轨迹」），而页签行就在它下面 8px，同屏两行同样的字。
                   抽屉装的是这两类排障材料，标题说这件事，具体看哪一类交给页签。 -->
              <h2 class="mk-drawer__title">排障记录</h2>
              <span class="mk-drawer__sub">
                {{ logsDrawerTab === 'logs'
                  ? `${isRealMode ? '最近' : isTerminal ? '已结束 · 最近' : '每 5 秒刷新 · 最近'} ${LOG_WINDOW} 条`
                  : `${refereeTraceCount + privateStateTraceCount} 条` }}
              </span>
            </div>
            <button type="button" class="mk-drawer__close" aria-label="关闭" @click="closeLogsDrawer">✕</button>
          </header>
          <div v-if="hasTraceFlows" class="cp-logdrawer__tabs" role="tablist" aria-label="排障视图" @keydown="onDrawerTabKeydown">
            <button
              type="button"
              role="tab"
              class="cp-logdrawer__tab"
              :class="{ 'is-active': logsDrawerTab === 'logs' }"
              :aria-selected="logsDrawerTab === 'logs'"
              :tabindex="logsDrawerTab === 'logs' ? 0 : -1"
              @click="logsDrawerTab = 'logs'"
            >课堂记录</button>
            <button
              type="button"
              role="tab"
              class="cp-logdrawer__tab"
              :class="{ 'is-active': logsDrawerTab === 'trace' }"
              :aria-selected="logsDrawerTab === 'trace'"
              :tabindex="logsDrawerTab === 'trace' ? 0 : -1"
              @click="logsDrawerTab = 'trace'"
            >诊断轨迹</button>
          </div>
          <div class="mk-drawer__body cp-logdrawer__body" :class="{ 'cp-logdrawer__body--logs': logsDrawerTab === 'logs' }">
            <template v-if="logsDrawerTab === 'logs'">
              <div v-if="session && logPhases.length > 1" class="cp-logs__filter">
                <!-- 常驻「全部」项：没有它时三个类型 chip 在未筛选态长得一模一样，
                     读者既看不出当前是「全部」还是「没选中」也找不到清空入口（2026-11-02 评审 R61） -->
                <button type="button" class="cp-logs__filter-chip" :class="{ 'is-active': !logPhaseFilter }" @click="logPhaseFilter = ''">全部</button>
                <button v-for="p in logPhases" :key="p" type="button" class="cp-logs__filter-chip" :class="{ 'is-active': logPhaseFilter === p }" @click="logPhaseFilter = logPhaseFilter === p ? '' : p">{{ p }}</button>
              </div>
              <!-- 跟随钮移出滚动容器（2026-10-06 审核 #52）：上翻日志暂停跟随后按钮仍可见 -->
              <div class="cp-logs-wrap">
                <div v-if="!logFollowsBottom" class="cp-logs-bar">
                  <button type="button" class="cp-logs__follow" title="恢复跟随最新日志" aria-label="恢复跟随最新日志" @click="scrollToBottom">⏸ 已暂停跟随 · 恢复 ⏵</button>
                </div>
                <div class="cp-logs" ref="logBox" aria-label="实时日志" @scroll="onLogScroll">
                  <template v-if="!session">
                    <MkSkeleton v-for="n in 4" :key="n" :h="11" :radius="4" />
                  </template>
                  <template v-else>
                    <div v-for="(l, i) in filteredLogs" :key="i" class="cp-log" :class="{ 'cp-log--error': l.view.isError }">
                      <time class="cp-log__time" :datetime="l.at || undefined">{{ l.time }}</time>
                      <span v-if="l.view.phase" class="cp-log__phase" :class="{ 'cp-log__phase--error': l.view.isError }" :data-phase="l.view.phase">{{ l.view.phase }}</span>
                      <button
                        v-if="l.jumpTab"
                        type="button"
                        class="cp-log__jump"
                        :title="`打开「${l.jumpTab === 'goal' ? '目标对话' : '课堂'}」页签查看全文`"
                        @click="closeLogsDrawer(); selectStageTab(l.jumpTab)"
                      >{{ l.view.text }}</button>
                      <span v-else class="cp-log__text" :title="l.view.text">{{ l.view.text }}</span>
                      <span v-if="l.view.durationText" class="cp-log__dur">{{ l.view.durationText }}</span>
                      <details v-if="l.view.rawJson" class="cp-log__raw"><summary>原文</summary><pre>{{ l.view.rawJson }}</pre></details>
                    </div>
                    <p v-if="logsFailed" class="cp-degrade">日志获取失败 <button type="button" class="mk-link" @click="loadLogs">重试</button></p>
                    <p v-else-if="!filteredLogs.length" class="cp-none">{{ logPhaseFilter ? '当前筛选无匹配日志' : '暂无日志' }}</p>
                  </template>
                </div>
              </div>
            </template>
            <template v-else>
              <!-- 统一时间线 -->
              <details v-if="!isRealMode && unifiedTimeline.length" class="cp-trace-panel" open>
                <summary>时间线 · {{ unifiedTimeline.length }} 条</summary>
                <ol class="cp-trace-list">
                  <li v-for="(t, idx) in unifiedTimeline" :key="`tl-${idx}`">
                    <div class="cp-trace-list__head"><span class="cp-trace-list__seq">#{{ idx + 1 }}</span><time>{{ formatTime(t.time) }}</time><span class="cp-timeline__kind" :data-kind="t.kind">{{ t.kindLabel }}</span><span v-if="t.stage" class="cp-timeline__stage" :data-stage="String(t.stage).toLowerCase()">{{ stageLabel(t.stage) }}</span><strong class="cp-timeline__title">{{ t.title }}</strong></div>
                    <p v-if="t.detail" class="cp-timeline__detail">{{ t.detail }}</p>
                  </li>
                </ol>
              </details>
              <!-- 裁判旁路诊断 -->
              <details v-if="refereeTrace.length" class="cp-trace-panel">
                <summary>{{ REFEREE_TRACE_LABEL }} {{ refereeTraceCount }} 条</summary>
                <ol class="cp-trace-list">
                  <li v-for="(tv, idx) in refereeTraceViews" :key="(tv.item.traceId || '') + idx">
                    <div class="cp-trace-list__head"><span class="cp-trace-list__seq">#{{ idx + 1 }}</span><time>{{ formatTime(tv.item.timestamp) }}</time><code v-if="tv.item.traceId" class="cp-trace-list__id">{{ tv.item.traceId }}</code></div>
                    <div v-if="tv.rows.length" class="cp-trace-list__kv"><span v-for="row in tv.rows" :key="row.label"><code>{{ row.label }}</code><strong>{{ row.value }}</strong></span></div>
                    <details v-if="tv.rawJson" class="cp-trace-list__raw"><summary>原文 JSON</summary><pre class="cp-trace-list__body">{{ tv.rawJson }}</pre></details>
                  </li>
                </ol>
              </details>
              <!-- 角色私有状态 -->
              <details v-if="privateStateTrace.length" class="cp-trace-panel">
                <summary>{{ PRIVATE_STATE_TRACE_LABEL }} {{ privateStateTraceCount }} 条</summary>
                <ol class="cp-trace-list">
                  <li v-for="(item, idx) in privateStateTrace" :key="(item.sequence ?? idx)">
                    <div class="cp-trace-list__head"><span class="cp-trace-list__seq">#{{ item.sequence ?? (idx + 1) }}</span><span class="cp-trace-list__stage" :data-stage="item.stage">{{ stageLabel(item.stage) }}</span><code v-if="item.taskId">任务 {{ item.taskId.slice(0, 8) }}</code><time v-if="item.generatedAt">{{ formatTime(item.generatedAt) }}</time><span v-if="item.emotion" class="cp-trace-list__emotion">{{ item.emotion }}</span><span v-if="item.degraded" class="cp-trace-list__degraded">降级</span><span v-if="item.transition" class="cp-trace-list__transition">{{ item.transition }}</span></div>
                    <div v-if="item.phaseFocus" class="cp-trace-list__focus">聚焦：{{ item.phaseFocus }}</div>
                    <div v-if="item.visibleSignal" class="cp-trace-list__signal">{{ item.visibleSignal }}</div>
                    <div v-if="item.stateChangeReason" class="cp-trace-list__reason">状态变化：{{ item.stateChangeReason }}</div>
                    <div v-if="item.metrics && Object.keys(item.metrics).length" class="cp-trace-list__metrics"><span v-for="(v, k) in item.metrics" :key="k"><code>{{ k }}</code><strong>{{ v }}</strong></span></div>
                    <div v-if="item.flags && Object.keys(item.flags).length" class="cp-trace-list__flags"><span v-for="(v, k) in item.flags" :key="k" :class="{ active: !!v }">{{ k }}</span></div>
                    <div v-if="item.blockers?.length" class="cp-trace-list__blockers"><span>阻塞：</span><span v-for="(b, bIdx) in item.blockers" :key="bIdx" class="cp-trace-list__blocker">{{ b }}</span></div>
                  </li>
                </ol>
              </details>
            </template>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- 资料全文弹层（2026-10-12 走查「只能看到简介吗」）：控制台列表载荷刻意不含正文
         （单份可达 10 万字），全文点开才取。外壳走共享 .mk-modal 原语，开合四件套
         （Esc/遮罩/焦点陷阱/滚动锁）同 PathJourneyPanel 任务弹层。 -->
    <Teleport to="body">
      <div v-if="materialView" ref="materialMaskRef" class="mk-modal" :class="{ 'cp-matview-mask--drawer': materialView.drawer }">
        <div ref="materialPanelRef" class="mk-modal__panel cp-matview" :class="{ 'cp-matview--drawer': materialView.drawer }" role="dialog" aria-modal="true" aria-label="资料全文">
          <div class="mk-modal__head">
            <div class="cp-matview__head">
              <h2 class="mk-modal__title" :title="materialView.name">{{ materialView.name }}</h2>
              <span v-if="materialView.sectionTitle" class="cp-matview__meta">命中章节：{{ materialView.sectionTitle }}</span>
              <span v-if="materialView.sizeText" class="cp-matview__meta mono">{{ materialView.sizeText }}</span>
            </div>
            <button type="button" class="mk-modal__close" aria-label="关闭" @click="closeMaterialView">✕</button>
          </div>
          <div class="mk-modal__body">
            <p v-if="materialView.loading" class="cp-none">正在读取全文…</p>
            <p v-else-if="materialView.error" class="cp-degrade">
              {{ materialView.error }}
              <button type="button" class="mk-link" @click="retryMaterialView">重试</button>
            </p>
            <template v-else>
              <pre class="cp-matview__text">{{ materialView.markdown }}</pre>
              <p v-if="materialView.truncated" class="cp-matview__trunc">{{ MATERIAL_TRUNC_NOTE }}</p>
            </template>
          </div>
          <!-- 页脚关闭撤掉（2026-12-09 抽屉审计）：页头 ✕ 已经在，底栏再来一枚是
               同一动作的第二处摆法（本例页脚只有这一枚，等于一条空条）。 -->
        </div>
      </div>
    </Teleport>

    <!-- 原始会话数据弹层（2026-10-18）：排查用整包载荷，开合四件套同资料全文弹层 -->
    <Teleport to="body">
      <div v-if="rawOpen" ref="rawMaskRef" class="mk-modal">
        <div ref="rawPanelRef" class="mk-modal__panel mk-modal__panel--wide cp-rawview" role="dialog" aria-modal="true" aria-label="原始会话数据">
          <div class="mk-modal__head">
            <div class="cp-rawview__head">
              <h2 class="mk-modal__title">原始会话数据</h2>
              <span class="cp-rawview__meta mono">{{ rawJsonLength.toLocaleString('zh-CN') }} 字符</span>
            </div>
            <button type="button" class="mk-modal__close" aria-label="关闭" @click="closeRaw">✕</button>
          </div>
          <div class="mk-modal__body">
            <pre class="cp-rawview__pre">{{ rawJsonFull }}</pre>
          </div>
          <div class="mk-modal__foot">
            <!-- 关闭只在页头 ✕（2026-12-09 抽屉审计）：底栏只留这层唯一的主操作。 -->
            <button type="button" class="mk-btn mk-btn--primary" @click="copyRawJson">复制完整 JSON</button>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { Check, Circle, CircleDot } from 'lucide-vue-next'
import { useRoute, useRouter } from 'vue-router'
import { subPage, closeSubPage, openSession, openSubPage, setSubPageLabel, setSubPageFrom, asSubPageStage, intent } from './store'
import { errMsg, liveApiConfig, liveRefreshSeq } from './live'
import { askConfirm } from './useConfirm'
import { useMaskClose, useOverlay } from './useOverlay'
import { useEscape } from './useEscape'
import {
  VS_CONTROL_DEFS,
  deriveVsLifecycleState,
  vlabControlsFor,
  type VsControlDef,
  type VsControlKey,
  type VsLifecycleState
} from './vlab-controls'
import { adminVirtualLearnersApi } from '@/api/adminApi'
import { toast } from '@/utils/toast'
import { renderAiMessageHtml } from '@/utils/sanitize'
import MkDetailHero from '@/components/mk/MkDetailHero.vue'
import MkSkeleton from '@/components/mk/MkSkeleton.vue'
import MkEmptyState from '@/components/mk/MkEmptyState.vue'
// 课堂转录里的视觉产物：与学习者侧同一套确定性渲染组件（同一份 spec → 同一张图）
import TeachingDiagram from '@/components/TeachingDiagram.vue'
import TeachingFigure from '@/components/TeachingFigure.vue'
import { statusText, sessionStatusBadgeCls } from './statusText'
import { personaDisplayName } from './cardDisplay'
import { AUTOPILOT_STALE_MS } from './cockpitAutopilot'
// 路径域状态文案/徽章的唯一映射在 opsShared（active 在路径域是「学习中」，与会话域的「进行中」不同）
import { PATH_STATUS_TEXT, PATH_STATUS_BADGE } from './opsShared'
import { parseLogEntry, virtualLogPhaseZh } from './sessionLog'
// 评分助手（evalScore）原供终局评估面板使用；面板已随裁判独立面移除（2026-09-27），本组件不再引用
import { useSafePolling } from '@/composables/useSafePolling'
import {
  asRecord, normalized, firstText, boolValue, numberValue,
  conversationMessages, transcriptMessages, mergeLearnTimeline, formatTime, formatLogTime, stageLabel, pathDeadlineView,
  type CheckpointRecord, type LearnTimelineEntry
} from './cockpitFormat'
import GoalProposalPanel from '@/components/goal/GoalProposalPanel.vue'
import { normalizeGoalProposal } from '@/components/goal/goalProposal'
import { useCockpitTraces, timelineKindLabel } from './cockpitTraces'
import { useCockpitLogs, LOG_WINDOW } from './useCockpitLogs'
import { buildLessonWrapup, useCockpitWrapup } from './cockpitWrapup'
import {
  collectPathMilestones, buildPathMilestonesView,
  buildPathDetailTitle,
  pathReviewDecisionLabelOf, pathReviewStatusLabelOf
} from './cockpitPathViews'
import {
  buildLearnLessons, buildLessonTree, lessonStateLabel, lessonNumberOf,
  countDoneLessons, type LearnLesson, type TeachHistoryItem
} from './cockpitLessons'
import { useCockpitStages, stageFlow, type StageKey } from './cockpitStages'
import RunStatusPanel from './session-cockpit/RunStatusPanel.vue'
import PathJourneyPanel from './PathJourneyPanel.vue'
import CockpitLessonTree from './CockpitLessonTree.vue'
import { useCockpitAutopilot, autopilotDriverLine } from './cockpitAutopilot'

/* ---------- 文案单源（R6 同文件复读治理）：同一句用户可见文案只在此定义一次，模板/脚本就地引用 ---------- */
const WRAPUP_READY_NOTE = ''
const WRAPUP_FINAL_NOTE = '全部课程完成后，可在控制台生成终局总结（学习目标、评估、知识掌握）。'
const WRAPUP_NOT_STARTED_NOTE = '尚未开始学习。'
const REFEREE_TRACE_LABEL = '裁判诊断 ·'
const PRIVATE_STATE_TRACE_LABEL = '角色内部状态 ·'
const MATERIAL_TRUNC_NOTE = '全文超长，仅展示前 20 万字。完整正文仍在服务端存档。'
const CLASSROOM_EMPTY_TEXT = '该课堂暂未记录可展示消息。'
const PATH_NOT_READY_TITLE = '路径尚未准备好启动教学'
const BLACKBOX_CONTROL_BLOCK = '黑盒模式不提供手动操作'
/** 终态下「推进」类动作的禁用原因（单步 / 自动两处共用，同文件复读由 R6 治理） */
const TERMINAL_STEP_BLOCK = '课堂已结束，不能继续推进'
const FRICTION_LABEL: Record<string, string> = { none: '无', low: '低', normal: '正常', high: '高', stress_test: '压力测试' }

const sessionId = computed(() => subPage.value?.id || '')
const shortId = computed(() => (sessionId.value.length > 20 ? `…${sessionId.value.slice(-16)}` : sessionId.value))

/* 双模式：session=虚拟会话控制台（原行为 100% 保留）；session-real=真实教学/目标会话只读控制台 */
const isRealMode = computed(() => subPage.value?.view === 'session-real')
/** 会话所属画像 id（从会话 API 的 virtual_learner_profiles 取；无 from 时用于回二级画像） */
const sessionProfileId = computed(() => {
  const p = (session.value?.virtual_learner_profiles || {}) as Record<string, unknown>
  return String(p.id || '')
})
const route = useRoute()
const router = useRouter()
/** 返回：有来源 → 回来源页；否则回该会话所属画像（二级）；都没有 → 回一级 */
function goBack() {
  const from = subPage.value?.from
  if (from) {
    closeSubPage()
    return
  }
  const pid = sessionProfileId.value
  if (pid) {
    // from 记座舱自身（view/id/label）：画像页的返回键才能回到本座舱，否则断环掉回一级列表
    const cur = subPage.value
    openSubPage('virtual', pid, cur ? { from: { view: cur.view, id: cur.id, label: cur.label } } : undefined)
    return
  }
  closeSubPage()
}
const realKind = ref<'teaching' | 'goal'>('teaching')
/* 真实模式时间线（后端合成）与虚拟模式日志原文（统一时间线三流合并用） */
const timelineEntries = ref<Array<{ time: string; kind: string; title: string; detail: string; raw?: string }>>([])
const rawLogs = ref<Record<string, unknown>[]>([])

const session = ref<Record<string, unknown> | null>(null)
/** 首次加载失败标记：refresh 失败原本只 toast，session 恒 null 时页面会永远「加载中…」 */
const sessionLoadFailed = ref(false)
const {
  logsFailed, logBox, logFollowsBottom, logPhaseFilter,
  logPhases, filteredLogs, onLogScroll, scrollToBottom, appendLogs, resetLogs
} = useCockpitLogs()

const pathStatus = ref<Record<string, unknown> | null>(null)
const pathStatusFailed = ref(false)
const teachingDetail = ref<Record<string, unknown> | null>(null)
/* 真实单课载荷缓存（键 = 课堂会话 id；随本座舱实例存亡）：课程树来回切换不重复打接口 */
const realLessonCache = new Map<string, Record<string, unknown>>()
const teachingDetailFailed = ref(false)
const teachingDetailLoading = ref(false)
/** 当前查看课时的 wrapup 总结数据 */
const lessonWrapup = computed(() => buildLessonWrapup(teachingDetail.value))

/** 单课 wrapup 的 LSS/KTL 读数：后端可能是 0–10 或 0–100，页面统一按 0–100 整数展示。 */
function scoreText(v: number | null): string {
  if (v == null) return '—'
  const n = Number(v)
  return String(Math.round(Math.abs(n) <= 10 ? n * 10 : n))
}

/** P1#7 课时健康读数：真实模式且有总结时上提首屏（理解/参与/LSS/KTL/困惑点）。
    口径=当前查看课时单课读数（前端唯一可得），会话级聚合需后端，title 如实说明。 */
const selectedTeachingSessionId = ref('')

const busy = ref(false)

const stageResults = computed(() => (session.value?.stageResults || {}) as Record<string, unknown>)
const runtime = computed(() => (session.value?.runtime || {}) as Record<string, unknown>)
const stageStatus = computed(() => (runtime.value.stageStatus || {}) as Record<string, Record<string, unknown>>)
const {
  refereeTrace, refereeTraceCount,
  privateStateTrace, privateStateTraceCount, parseBlackbox, refereeTraceViews,
  hasTraceFlows, unifiedTimeline, resetTraces
} = useCockpitTraces(stageResults, isRealMode, rawLogs)

/* ---- 预算消耗（三级页顶栏预警条）：runtimeStats.aiCalls / 后端解析的成本上限 ---- */
const budgetUsage = computed(() => {
  const rs = (stageResults.value.runtimeStats || {}) as Record<string, unknown>
  const used = Number(rs.aiCalls) || 0
  // 唯一事实来源：后端下发的 budget（故事级 > 画像级 > 不限）。前端不再自行猜测默认值。
  const serverBudget = (session.value?.budget || {}) as Record<string, unknown>
  const costCeiling = serverBudget.costCeiling
  if (serverBudget.unlimited === true || costCeiling === null || costCeiling === undefined) {
    return { used, limit: null, unlimited: true }
  }
  const limit = Number(costCeiling)
  if (!Number.isFinite(limit) || limit <= 0) {
    return { used, limit: null, unlimited: true }
  }
  return { used, limit: Math.max(1, limit), unlimited: false }
})
const budgetPct = computed(() => {
  if (budgetUsage.value.unlimited || !budgetUsage.value.limit) return 0
  return Math.min(100, Math.round((budgetUsage.value.used / budgetUsage.value.limit) * 100))
})
const budgetTone = computed(() => {
  if (budgetUsage.value.unlimited) return 'ok'
  const pct = budgetPct.value
  if (pct >= 90) return 'full'
  if (pct >= 70) return 'warn'
  return 'ok'
})
const budgetBadgeCls = computed(() => (budgetTone.value === 'full'
  ? 'mk-badge--bad'
  : budgetTone.value === 'warn' ? 'mk-badge--warn' : 'mk-badge--muted'))

const isBlackbox = computed(() => !!(stageResults.value.blackbox || stageResults.value.experiment))
const blackboxTraceCount = computed(() => {
  const bb = (stageResults.value.blackbox || {}) as Record<string, unknown>
  const trace = bb.publicTrace
  return Array.isArray(trace) ? trace.length : 0
})
/** 模式声明单源（2026-10-04 全站评审 P3#13）：真实会话 chip 吸收控制台「只读监控」条的语义，
    同屏只此一处；黑盒/辅助口径不变（黑盒控制台内另有专项声明条） */
const modeText = computed(() => (isRealMode.value
  ? (realKind.value === 'goal' ? '真实目标对话' : '真实课堂')
  : isBlackbox.value ? '黑盒模式' : '辅助模式'))
/** 终态全集（#135）：与教学会话列表页同口径——timeout/finalization_failed/discarded/superseded
 *  也是终态，不能再按「进行中」轮询/给操作按钮。 */
const TERMINAL_STATUSES = ['completed', 'failed', 'abandoned', 'timeout', 'finalization_failed', 'discarded', 'superseded']
/** 中断类终态：阶段条当前阶段不能算完成（#135）；completed 不在此列 */
const INTERRUPTED_TERMINAL_STATUSES = ['failed', 'abandoned', 'timeout', 'finalization_failed', 'discarded', 'superseded']
const isTerminal = computed(() => {
  const st = normalized(session.value?.status || runtime.value.status)
  return TERMINAL_STATUSES.includes(st)
})
const terminalStatus = computed(() => normalized(session.value?.status || runtime.value.status))
const isFailedTerminal = computed(() => ['failed', 'abandoned'].includes(terminalStatus.value))
const isInterruptedTerminal = computed(() => INTERRUPTED_TERMINAL_STATUSES.includes(terminalStatus.value))
/* ===== 黑盒运行态读数（2026-12-04 座舱盲盒修复） =====
   黑盒会话在主区没有阶段正文，此前整片空白；这组读数把「后台到底在不在跑」变成可读事实：
   当前步骤、已运行时长、最近心跳、失败原因。全部来自已有字段（autopilot 状态 + 会话行 +
   logs 条数），不新增后端契约。 */
/** 现在（轮询节拍驱动）：timer 由宿主每 5 秒推进，供计时器与心跳相对时间复用 */
const cockpitNow = ref(Date.now())
let cockpitClock: ReturnType<typeof setInterval> | null = null
onMounted(() => {
  cockpitClock = setInterval(() => { cockpitNow.value = Date.now() }, 5000)
})
onBeforeUnmount(() => {
  if (cockpitClock) clearInterval(cockpitClock)
  cockpitClock = null
})

const bbState = computed(() => {
  const bb = (stageResults.value.blackbox || {}) as Record<string, unknown>
  const control = (bb.control || {}) as Record<string, unknown>
  return {
    stage: normalized(control.platformStage || session.value?.currentStage) || 'goal',
    terminalReason: normalized(control.terminalReason),
    publicTrace: Array.isArray(bb.publicTrace) ? bb.publicTrace : [],
  }
})

/** 是否可「开始运行」：未终态且自动驾驶不在跑/不排队 */
const blackboxCanStart = computed(() =>
  !!session.value && !isTerminal.value && !autopilotRunning.value && !autopilotQueued.value && !busy.value
)
const blackboxStartLabel = computed(() => {
  if (autopilot.value.status === 'stopped') return '继续运行'
  if (blackboxTraceCount.value > 0) return '继续运行'
  return '开始运行'
})
const blackboxStartTitle = computed(() => (blackboxStartLabel.value === '继续运行'
  ? '从当前断点继续推进（已完成的目标 / 路径 / 课程不会重跑）'
  : '后台自动推进：目标 → 路径 → 课堂，直到全部课程完成'))

/** 失败/中断原因：优先 autopilot.lastError，其次黑盒终止原因，最后会话级 error */
const blackboxFailureText = computed(() => {
  if (!isInterruptedTerminal.value) return ''
  const ap = firstText(autopilot.value.lastError)
  const bb = bbState.value
  if (ap) return ap
  if (bb.terminalReason === 'abandoned') return '实验被人工终止（公开轨迹与评估保留）'
  if (bb.terminalReason) return `实验以 ${bb.terminalReason} 结束`
  return '实验未跑完就结束了，原因未记录（可查看执行日志）'
})

/** 当前步骤：排队 / 运行中阶段 / 已停止 / 终态 */
const blackboxStepText = computed(() => {
  if (!session.value) return '会话加载中…'
  if (autopilotQueued.value) return `排队中（第 ${autopilot.value.queuePosition || 1} 位），出现空位自动开始`
  if (autopilotStopping.value) return '正在暂停：等当前回合返回后停住'
  if (autopilotRunning.value) {
    const stage = stageLabel((bbState.value.stage || 'goal') as never)
    const steps = Number(autopilot.value.steps || 0)
    return `${stage}阶段 · 已推进 ${steps} 步`
  }
  if (isTerminal.value) return blackboxFailureText.value ? '已中断' : '已完成'
  if (autopilot.value.status === 'stopped') return '已暂停（可继续运行）'
  if (blackboxTraceCount.value > 0) return '已暂停（可继续运行）'
  return '尚未运行：点「开始运行」启动后台推进'
})

/** 已运行时长：startedAt →（运行中取当前时间 / 结束取 completedAt） */
const blackboxElapsedText = computed(() => {
  const started = parseClock(autopilot.value.startedAt)
  if (started == null) return '—'
  const ended = parseClock(autopilot.value.completedAt)
  const end = autopilotRunning.value || autopilotQueued.value ? cockpitNow.value : (ended ?? cockpitNow.value)
  return durationText(end - started)
})

/** 心跳：autopilot.heartbeatAt 与会话 updatedAt 取较新者（长步骤只在回合边界刷心跳） */
const blackboxHeartbeatText = computed(() => {
  const beat = Math.max(parseClock(autopilot.value.heartbeatAt) ?? 0, parseClock(String(session.value?.updatedAt || '')) ?? 0)
  if (!beat) return '还没有心跳记录'
  const age = Math.max(0, cockpitNow.value - beat)
  return `${durationText(age)}前`
})

/** 终态「结束于」：心跳在结束后没有意义，改用完成时间（缺失时回退会话更新时间） */
const blackboxEndedText = computed(() => {
  const raw = firstText(
    autopilot.value.completedAt,
    session.value?.completedAt,
    session.value?.updatedAt
  )
  return raw ? formatTime(raw) : '时间未记录'
})

/** 终态结论：已完成哪些阶段、哪些没进入。失败原因由卡内告警条单独承载，不在这里复读。 */
const blackboxOutcomeText = computed(() => {
  if (!isTerminal.value || blackboxFailureText.value) return ''
  const done = stageFlow.filter((st) => stageDone(st)).map((st) => stageLabel(st))
  const rest = stageFlow.filter((st) => !stageDone(st)).map((st) => stageLabel(st))
  /* 用「停在」而不是「已完成」：stageDone 在终态按生命周期推进判定（走到 goal 即算 done），
     并不等于目标真的确认了；这条会话正是 goal 未确认、在目标阶段结束。 */
  if (done.length && rest.length) return `停在${done[done.length - 1]}阶段；${rest.join('、')}未进入。`
  if (done.length === stageFlow.length) return '四个阶段都已完成。'
  return '实验已结束，没有阶段产出。'
})

/** 超时判定：运行中且最近活动超过与后端同值的僵尸阈值 */
const blackboxStalled = computed(() =>
  autopilotRunning.value && blackboxAgeMs.value > AUTOPILOT_STALE_MS
)
const blackboxAgeMs = computed(() => {
  const beat = Math.max(parseClock(autopilot.value.heartbeatAt) ?? 0, parseClock(String(session.value?.updatedAt || '')) ?? 0)
  return beat ? Math.max(0, cockpitNow.value - beat) : 0
})

const blackboxIdleHint = computed(() => {
  if (autopilotRunning.value || autopilotQueued.value) return ''
  if (isTerminal.value) return ''
  if (blackboxTraceCount.value > 0) return '已暂停：点「继续运行」从断点续跑，已完成部分不会重跑。'
  return '会话已创建但还没有开始推进：点「开始运行」让后台从目标阶段开跑。'
})

const blackboxRunTone = computed(() => {
  if (isInterruptedTerminal.value) return 'bad'
  if (blackboxStalled.value) return 'warn'
  if (autopilotRunning.value) return 'ok'
  return 'idle'
})

const blackboxRunStageText = computed(() => {
  if (autopilotRunning.value) return '运行中'
  if (autopilotQueued.value) return '排队中'
  if (autopilotStopping.value) return '正在暂停'
  if (isInterruptedTerminal.value) return '已中断'
  if (isTerminal.value) return '已完成'
  if (blackboxTraceCount.value > 0 || autopilot.value.status === 'stopped') return '已暂停'
  return '启动中'
})

function parseClock(value: unknown): number | null {
  if (!value || typeof value !== 'string') return null
  const t = new Date(value).getTime()
  return Number.isFinite(t) ? t : null
}
function durationText(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s} 秒`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m} 分 ${s % 60} 秒`
  const h = Math.floor(m / 60)
  return `${h} 小时 ${m % 60} 分`
}

const blackboxRerunTitle = computed(() => isTerminal.value
  ? '按原输入重跑本实验：生成一个新会话，运行配置保持不变'
  : '实验结束后（完成、失败或已终止）才能按原输入重跑')
/* 手动停止（emergencyStop）后后端写 status=failed + stageResults.teaching.manualStop */
const manualStopped = computed(() =>
  learningResult.value.manualStop === true
  || stageStatus.value.learning?.manualStop === true
)
/* F27：授课超时标记在 stageResults.learning.taskRuntime（teaching-session-ops 把 teaching 态
   整包搬进 learning 分支再落 failed；teaching 分支仍是 active 态，不能读那边） */
const teachingTimedOut = computed(() =>
  normalized(asRecord(asRecord(stageResults.value.learning).taskRuntime).status) === 'timeout')
/* 暂停标志（2026-11-29 修正）：历史 pause API 写 stageResults.teaching.paused=true，
   真实会话控制台则把暂停落在 runtime.status / stageStatus.learning.status = 'paused'。
   此前只认前两处布尔字段，列表状态「已暂停」进详情后仍读成「进行中」。
   paused:true 与 status:'paused' 两种写法都收，避免不同入口载荷不一致。 */
const isPaused = computed(() =>
  learningResult.value.paused === true
  || stageStatus.value.learning?.paused === true
  || normalized(stageStatus.value.learning?.status) === 'paused'
  || normalized(runtime.value.status) === 'paused'
  || normalized(asRecord(stageResults.value.learning).status) === 'paused'
)

const statusTitle = computed(() => {
  if (!session.value) return '加载中…'
  // pill 改报路径状态时（H1 是路径名），悬停说明也必须说同一个对象，不能仍写「课堂已完成」
  if (heroUsesPathStatus.value) return `路径${PATH_STATUS_TEXT[pathLifecycleStatus.value] || statusText(pathLifecycleStatus.value)}`
  // 徽章改报课堂终态时（P1-3），悬停同样按课堂状态说，不能仍拿目标对话的终态冒充
  const state = heroUsesLessonStatus.value ? lessonLifecycleStatus.value : terminalStatus.value
  return state === 'created'
    ? '课堂未开始'
    : ['failed', 'abandoned'].includes(state)
      ? manualStopped.value ? '已手动停止' : teachingTimedOut.value ? '课堂失败 · 授课超时' : '课堂失败'
      : INTERRUPTED_TERMINAL_STATUSES.includes(state)
        ? '课堂中断'
        : TERMINAL_STATUSES.includes(state)
          ? '课堂已完成'
          : isPaused.value || (!isTerminal.value && autopilot.value.status === 'stopped')
            ? '已暂停 · 自动推进已停止（可继续或终止）'
            : '课堂进行中'
})

/* 双轴状态（与一/二级页同源）：生命周期合成态 + 阶段条输入。
   派生本体在 vlab-controls（单一实现，画像页与这里共用同一套优先级）；本计算只把字段喂进去。 */
const runLifecycleState = computed(() =>
  deriveVsLifecycleState({
    status: normalized(session.value?.status),
    teachingPaused: isPaused.value,
    manualStopped: manualStopped.value,
    autopilotStatus: autopilot.value.status
  })
)
/* 阶段条输入（runStageForBar/runStageTaskProgress 已随 RunStageBar 移除；阶段展示收敛进「阶段推进」stepper） */

/**
 * 状态点健康档（R2，与 RunStateBadge 同源：runHealthTone → runStateTone）。
 * 页头：会话未加载 → muted（「暂无数据」），不猜成「需关注」。
 */

/**
 * 「运行状态」卡状态点：自动驾驶终态优先，无自动驾驶状态时回到会话生命周期。
 * 失败 / 未完成（疑似卡死）/ 收尾失败 必须落到 bad —— 与同一张卡里
 * .cp-run__autopilot-result--bad 的判定保持一致，不再显示灰点。
 */
const {
  autopilot, autopilotRunning, autopilotStopping, autopilotQueued,
  autopilotStartDisabled, autopilotStartTitle, autopilotResultText, autopilotHealth
} = useCockpitAutopilot(
  stageResults, session, busy, isTerminal, isPaused, runLifecycleState,
  // 惰性读取：hasPath 在本文件后半段才定义（computed 求值发生在渲染时，不会踩 TDZ）
  computed(() => hasPath.value)
)

/** 辅助模式启动/恢复按钮（2026-12-10 启停走查）：暂停后同一颗按钮写「继续运行」。
    此前写死「自动驾驶」，读者得自己把「刚停过一次」和「可以续跑」拼起来；
    黑盒档已有同义标签，两档在这里对齐。 */
const assistedAutopilotLabel = computed(() =>
  !isTerminal.value && autopilot.value.status === 'stopped' ? '继续运行' : '自动驾驶'
)

/** 驱动器行（2026-10-19 运营走查）：排队位置与心跳年龄——「在跑」与「在跑但不动」的唯一区分证据。
    心跳年龄要读秒，所以随轮询节拍走一个时钟：refresh 成功时打点；终态不再轮询即不再打点，
    而此时驱动器行本身也不再渲染。 */
const clockTick = ref(Date.now())
const autopilotDriver = computed(() => autopilotDriverLine(
  {
    ...autopilot.value,
    // 长步骤（一整节课十几分钟）心跳只在步骤边界刷新；会话行 updatedAt 随每次教学写入前进，
    // 用它作为「还在动」的补充证据，避免把正常上课显示成「可能卡住」。
    lastActivityAt: typeof session.value?.updatedAt === 'string' ? session.value.updatedAt : null
  },
  clockTick.value
))

/* 阶段分页：阶段条即 tab，默认跟随 currentStage；控制面板与日志常驻 */
const activeTab = ref<StageKey>('goal')

/* ===== 会话所属学习者（2026-10-18 用户走查「三处都没有跳学习者详情的按钮」） =====
   真实会话载荷的 learner 块由后端从会话行 users 关系投影（缺用户为 null，不拿会话 id 冒充）。
   页头因此能回答「这是谁的会话」，并给出唯一入口「查看学习者」；返回时靠 subPage.from
   回到本座舱的同一页签（from 带 stage，2026-10-18 起）。 */
const learner = computed(() => {
  const l = (session.value as { learner?: { id?: unknown; name?: unknown; email?: unknown } } | null)?.learner
  const id = String(l?.id || '')
  if (!id) return null
  return { id, name: String(l?.name || ''), email: String(l?.email || '') }
})

/* 刷新/深链兜底（2026-11-11）：URL 没带 from（或旧的分享链接根本没有 from）时，
   用真实课堂载荷里的 learner 块反查来源，补回「用户账号 / cs」这一层。
   只补真实课堂（kind=teaching）：虚拟会话沿用 profile/画像返回链，目标对话的返回
   目标是列表，都不在这里改；载荷没有 learner（如全局教学会话列表里没有归属用户的
   旧数据）就保持无来源，返回键回退「教学会话」列表，绝不硬编人名。
   这里直接在 refresh 成功后补，不用 watch：避免组件卸载后残留 watcher 把旧实体写进下一实例。 */
function reconstructFromLearner(kind: string, sessionId: string) {
  if (kind !== 'teaching') return
  const sp = subPage.value
  if (!sp || sp.id !== sessionId) return
  const l = (session.value as { learner?: { id?: unknown; name?: unknown } } | null)?.learner
  const id = String(l?.id || '')
  if (!id) return
  /* 已有不同来源（如从画像/学习状态进来）不动；同来源只补缺字段。 */
  if (sp.from && (sp.from.view !== 'user' || sp.from.id !== id)) return
  setSubPageFrom({
    view: 'user',
    id,
    label: String(l?.name || '') || `…${id.slice(-8)}`,
    /* 返回落回「教学会话」页签（学习者详情里点进来的原上下文） */
    tab: 'sessions'
  })
}

/** 执行日志（按 sessionId 归组）：真实会话在列表里只有只读座舱，异常排查面放在座舱里 */
function goExecLogs() {
  if (!sessionId.value) return
  /* 按会话查时时间档取「全部」：会话可能跨月（这条路径 10-01 创建），而执行日志页
     默认「近 7 天」——深链过去必然一页空，看着像日志丢了。会话 ID 已把范围收窄，
     不需要再叠时间窗；同时也清掉上一次排查遗留的 today/近 7 天。 */
  intent.timeRange = 'all'
  openSession(sessionId.value)
}

/** 会话评审报告（2026-11-22 审计）：黑盒终态会话直达双评估报告页，自动生成。
 *  2026-12-10：把操控台的来源画像带成 fromProfile——否则从「画像 → 座舱 → 评审报告」
 *  进来后报告页没有「返回画像」入口；报告深链本身由 AdminConsole 按场景级目标处理，
 *  不再被 subPage.from 的「返回来源页」逻辑带回画像。 */
function goSessionAudit() {
  if (!sessionId.value) return
  const from = subPage.value?.from
  const fromProfile = from?.view === 'virtual' ? from.id : ''
  void router.push({
    path: '/admin/session-audit',
    query: fromProfile
      ? { session: sessionId.value, fromProfile }
      : { session: sessionId.value }
  })
}

/**
 * 建议处理状态词表（2026-12-05）。
 *
 * 四档来自后端 `advisoryStatusOf`：它合看学习者侧 `learnerResponse.action` 与路径表
 * `replanReason`（真重排是否发生），因为「学习者点了确认」和「路径真的改了」是两件事。
 * `adopt_pending` 不能简化成「已采纳」——那会让运营以为路径已经调整过。
 */
const ADVISORY_STATUS_TEXT: Record<LearnLesson['advisoryStatus'], string> = {
  pending: '待确认',
  adopted: '已采纳并调整路径',
  adopt_pending: '已确认，待重排',
  dismissed: '学习者保持原计划',
}

/**
 * 真实会话的教学建议（advisory）—— **按课次**解析（2026-12-05 归位）。
 *
 * 数据形态（实测）：`teaching_sessions.advisory` 每节课一行，同一路径可有多条
 * （样例路径 3 条：13:04 / 13:17 / 13:28）。所以建议天然属于「某一节课的课后评估产物」，
 * 此前被抬成横跨四阶段的全局黄条，出处彻底断链。
 *
 * 解析口径：
 * - 优先读当前查看课的详情（teachingDetail.advisory）—— 左侧切到第几课就是第几课的建议
 * - 首屏未预载详情时退回会话级 teaching.advisory（即最新那节课的建议）
 * 既有数据是结构化对象（ui.title / ui.body），旧注释假设的扁平 title/text 从未在生产出现，
 * 两种形态都吃。
 */
function parseAdvisory(raw: unknown): {
  priority: string
  title: string
  text: string
  status: LearnLesson['advisoryStatus']
  learnerLabel: string
  learnerAt: string
} | null {
  let a: Record<string, unknown> = {}
  if (typeof raw === 'string') { try { a = asRecord(JSON.parse(raw)) } catch { a = {} } } else a = asRecord(raw) /* eslint-disable-line local/no-silent-empty-catch -- JSON 解析兜底，不是取数失败 */
  const ui = asRecord(a.ui)
  const priority = String(a.priority || '')
  const title = String(a.title || ui.title || '')
  const text = String(a.text || ui.body || '')
  /* shouldSuggest=false 的建议（判据给了但系统认为不必打扰）不展示成「建议」——
     它会渲染成一条「建议你别调整」，读者只会困惑。判据本身仍留在原文里。 */
  if (a.shouldSuggest === false) return null
  if (!priority || priority === 'none') return null
  if (!title && !text) return null
  const lr = asRecord(a.learnerResponse)
  const action = String(lr.action || '')
  const learnerLabelMap: Record<string, string> = {
    keep: '学习者选择保持原计划', later: '学习者稍后再看', preview: '学习者预览过调整', adopt: '学习者确认调整',
  }
  return {
    priority, title, text,
    /* 状态与课表树同一套口径（后端 advisoryStatusOf 已算过，这里只兜底单课详情场景）：
       adopt 是否有路径重排留痕由后端判定，前端拿到的是最终档位。 */
    status: 'pending',
    learnerLabel: learnerLabelMap[action] || '',
    learnerAt: String(lr.at || ''),
  }
}
/** 当前查看课的建议（左侧切课即跟随）。 */
const currentLessonAdvisory = computed(() => {
  const detail = parseAdvisory(teachingDetail.value?.advisory)
  if (detail) return detail
  return parseAdvisory(asRecord(session.value?.teaching).advisory
    ?? (session.value as Record<string, unknown> | null)?.advisory)
})
/** 当前查看课在课表里的记录（供出处行取「第 X 课」与状态）。 */
const currentLessonRow = computed(() => {
  const id = selectedTeachingSessionId.value || firstText(bindings.value.teachingSessionId)
  if (id) {
    const bySession = learnLessons.value.find((l) => l.teachingSessionId === id)
    if (bySession) return bySession
  }
  const taskId = firstText(bindings.value.currentTaskId)
  return taskId ? learnLessons.value.find((l) => l.taskId === taskId) || null : null
})
/** 当前课次建议的「出处 + 处理状态」——卡片与轻提示共用。 */
const currentAdvisoryMeta = computed(() => {
  const a = currentLessonAdvisory.value
  if (!a) return null
  const row = currentLessonRow.value
  const n = row ? lessonNumber(row.taskId) : null
  const at = row?.advisoryAt ? msgStamp(row.advisoryAt) : ''
  /* 状态优先取后端算好的档位（advisoryStatusOf 合看了 learnerResponse 与路径 replanReason），
     拿不到时退回学习者侧动作的文字。 */
  const statusKey = row?.advisoryStatus || 'pending'
  const statusText = ADVISORY_STATUS_TEXT[statusKey] || ADVISORY_STATUS_TEXT.pending
  return {
    ...a,
    lessonNo: n,
    /** 出处行：`第 5 课后评估建议 · 11-27 22:15`（时间缺失时不写破折号） */
    origin: [n ? `第 ${n} 课后评估建议` : '课后评估建议', at].filter(Boolean).join(' · '),
    statusKey,
    statusText,
    /** 学习者侧动作作为补充（与运营视角状态并存，二者不是一回事） */
    learnerNote: a.learnerLabel && a.learnerLabel !== statusText ? a.learnerLabel : '',
  }
})
/** 路径上所有带建议的课次（路径层锚点取最新一条）。 */
const advisoryLessons = computed(() =>
  learnLessons.value.filter((l) => l.hasAdvisory && l.teachingSessionId)
)
/** 最新一条带建议的课次：路径层锚点只指它，不再逐条铺开。 */
const latestAdvisoryLesson = computed(() => {
  const list = advisoryLessons.value
  if (!list.length) return null
  return list.reduce((a, b) => (String(b.advisoryAt || '') > String(a.advisoryAt || '') ? b : a))
})
/** 点路径层锚点 / 课表树标记：切到 04 总结 并选中那节课。 */
function jumpToAdvisoryLesson(lesson: LearnLesson): void {
  if (lesson.teachingSessionId) selectedTeachingSessionId.value = lesson.teachingSessionId
  void selectStageTab('wrapup')
  void loadTeachingDetail(lesson.teachingSessionId || undefined, { silent: true })
}

/* 课堂类型（正课 / 复习课 / 延伸课）的三个显示派生已随 2026-12-05 头部降噪退役：
   类型是**单节课**的属性，挂在页面主标题行（整条路径的 hero）上属层级错配——
   读者会以为整条路径都是复习课。类型信息在「学习」页签的课表与本节标题里给，
   那是读者真正关心它的地方。sessionModeText/BadgeCls/Title 本身仍在 statusText.ts，
   教学会话列表与学习者详情仍在用，这里只是不再在座舱 hero 上消费它们。 */

/* 建议处置的旧派生（learnerAdvisoryResponse）已并入 currentAdvisoryMeta：
   学习者侧动作现在与运营视角状态同屏展示（二者不是一回事，见 ADVISORY_STATUS_TEXT 注释）。 */

/** 延伸学观测（#124）：只观测不进重排——延伸段学到的内容与负荷在此如实呈现 */

/** 延伸学观测（#124）：只观测不进重排——延伸段学到的内容与负荷在此如实呈现 */
const extensionObservability = computed(() => {
  const candidates = [teachingDetail.value?.wrapup, asRecord(session.value?.teaching).wrapup]
  for (const raw of candidates) {
    if (!raw) continue
    let obj: Record<string, unknown> = {}
    if (typeof raw === 'string') { try { obj = asRecord(JSON.parse(raw)) } catch { obj = {} } } else obj = asRecord(raw) /* eslint-disable-line local/no-silent-empty-catch -- JSON 解析兜底，不是取数失败 */
    const obs = asRecord(obj.extensionObservability)
    if (!obs.kind) continue
    return {
      turnCount: Number(obs.turnCount || 0),
      sessionLss: typeof obs.sessionLss === 'number' ? obs.sessionLss : null,
      sessionLf: typeof obs.sessionLf === 'number' ? obs.sessionLf : null,
      learnedConcepts: Array.isArray(obs.learnedConcepts) ? obs.learnedConcepts.map(String) : [],
    }
  }
  return null
})

/** 延伸进行中（assisted 轨）：extensionRuntime 只活在编排态，收束后才有 extensionObservability */
const extensionRuntime = computed(() => {
  const r = asRecord(asRecord(stageResults.value.teaching).extensionRuntime)
  if (r.active !== true) return null
  return { turns: Number(r.turns || 0), maxTurns: Number(r.maxTurns || 0) }
})

/** 卡死归因（append-only）：最近一次非收敛判定的证据，供运营回看而不是只留日志 */
const STUCK_REASON_ZH: Record<string, string> = {
  'non-convergence': '多轮判定未通过',
}
function stuckReasonText(raw: string): string {
  const r = String(raw || '')
  return STUCK_REASON_ZH[r] || r
}
const stuckAttribution = computed(() => {
  const list = stageResults.value.stuckAttributions
  if (!Array.isArray(list) || list.length === 0) return null
  const last = asRecord(list[list.length - 1])
  return {
    count: list.length,
    at: String(last.at || ''),
    reason: stuckReasonText(String(last.reason || last.attribution || last.verdict || '')),
    /* 归因记录字段是 turns（回合数）；早期视图误读 turn，真实数据会恒显 0。 */
    turn: Number(last.turns ?? last.turn ?? 0),
  }
})
const sidebarOpen = reactive({ run: true, review: false })
/* 排障抽屉（2026-11-30）：日志与诊断轨迹不再常驻右栏，默认收起。 */
const logsDrawerOpen = ref(false)
const logsDrawerTab = ref<'logs' | 'trace'>('logs')
const logsMaskRef = ref<HTMLElement | null>(null)
const logsPanelRef = ref<HTMLElement | null>(null)
function openLogsDrawer(tab: 'logs' | 'trace' = 'logs'): void {
  logsDrawerTab.value = tab === 'trace' && hasTraceFlows.value ? 'trace' : 'logs'
  logsDrawerOpen.value = true
}
function closeLogsDrawer(): void {
  logsDrawerOpen.value = false
}
/** 抽屉两个视图的 roving tabindex：左右方向键切换并移动焦点。 */
function onDrawerTabKeydown(e: KeyboardEvent): void {
  if (!hasTraceFlows.value) return
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
  e.preventDefault()
  logsDrawerTab.value = logsDrawerTab.value === 'logs' ? 'trace' : 'logs'
  void nextTick(() => {
    const host = e.currentTarget as HTMLElement | null
    const target = host?.querySelector<HTMLButtonElement>(`[role="tab"][aria-selected="true"]`)
    target?.focus()
  })
}
useOverlay(computed(() => logsDrawerOpen.value), logsPanelRef)
useMaskClose(logsMaskRef, closeLogsDrawer)
useEscape(() => logsDrawerOpen.value, closeLogsDrawer)
/** 右栏只剩虚拟/黑盒的阶段卡；真实会话的日志与诊断已进抽屉，不再保留 340px 空栏。 */
const showSidebar = computed(() => !isRealMode.value)

/** 阶段落点写进 URL（?stage=goal|path|learning|wrapup）。
 *  为什么不在 selectStageTab 里只改 activeTab：AdminConsole 只在 view/id/from 变化时 push，
 *  单改 stage 不会触发 URL 同步；刷新/分享「直接看总结」就会丢落点。这里直接 replace 当前历史项，
 *  与学习者详情的页签路由化（?tab=）同一口径；浏览器后退仍回上一页，前进/刷新保留当前阶段。 */
function syncStageQuery(st: StageKey) {
  const cur = typeof route?.query?.stage === 'string' ? route.query.stage : ''
  if (cur === st) return
  if (router?.replace) {
    void router.replace({ query: { ...(route?.query || {}), stage: st } })
  }
}
function selectStageTab(st: StageKey) {
  /* 黑盒运行中锁页签：阶段正文不渲染，切了只会看到同一张盲盒卡；
     终态放开，读者要复盘目标对话 / 路径 / 课程时不再被锁死（2026-12-10）。 */
  if (isBlackbox.value && !isTerminal.value) return
  activeTab.value = st
  /* 同步内存落点：从座舱进学习者详情再返回时（subPage.from.stage）仍落同一阶段 */
  if (subPage.value && subPage.value.stage !== st) {
    subPage.value = { ...subPage.value, stage: st }
  }
  syncStageQuery(st)
}

/** 路径任务行 → 学习页签：有课堂会话就选中该课（当前/历史走同一套），再切页签。 */
function openPathLesson(taskId: string) {
  const lesson = learnLessons.value.find((l) => l.taskId === taskId)
  const teachingId = lesson?.teachingSessionId || ''
  if (teachingId) {
    if (teachingId === firstText(bindings.value.teachingSessionId)) showCurrentTeaching()
    else showArchivedTeaching(teachingId)
  }
  selectStageTab('learning')
}

/* URL 阶段 ↔ 页签（刷新/深链/前进后退）：stage 合法就落该阶段；显式传了非法值（?stage=xxx）
   回落到目标阶段，不让一个拼错的分享链接停在任意页。阶段缺席时保留初始化/自动跟随结果。 */
watch(
  () => (typeof route?.query?.stage === 'string' ? route.query.stage : undefined),
  (raw) => {
    if (isBlackbox.value) return
    const st = asSubPageStage(raw)
    if (st) {
      if (activeTab.value !== st) activeTab.value = st
      return
    }
    if (raw) activeTab.value = 'goal'
  }
)

/** stepper 键盘契约（2026-10-06 审核 #74）：role=tablist/tab 需 ←/→（+Home/End）切换
    与 roving tabindex（未选中项 tabindex=-1 已由模板承担），键盘用户不必 Tab 走过四页签。
    焦点随后移到新选中页签（tab 元素本身）。 */
function onStepKeydown(e: KeyboardEvent) {
  if (isBlackbox.value) return
  const idx = stageFlow.indexOf(activeTab.value)
  if (idx < 0) return
  let next = -1
  if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = (idx + 1) % stageFlow.length
  else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = (idx - 1 + stageFlow.length) % stageFlow.length
  else if (e.key === 'Home') next = 0
  else if (e.key === 'End') next = stageFlow.length - 1
  if (next < 0) return
  e.preventDefault()
  const target = stageFlow[next]
  selectStageTab(target)
  void nextTick(() => document.getElementById(`cp-tab-${target}`)?.focus())
}

const bindings = computed(() => {
  const fromRuntime = (runtime.value.bindings || {}) as Record<string, unknown>
  const fromSession = (session.value?.bindings || {}) as Record<string, unknown>
  return {
    goalConversationId:
      fromRuntime.goalConversationId ||
      fromSession.goalConversationId ||
      session.value?.goalConversationId ||
      stageStatus.value.goal?.conversationId ||
      null,
    learningPathId:
      fromRuntime.learningPathId ||
      fromSession.learningPathId ||
      session.value?.learningPathId ||
      null,
    teachingSessionId:
      fromRuntime.teachingSessionId ||
      fromSession.teachingSessionId ||
      stageStatus.value.learning?.teachingSessionId ||
      null,
    currentTaskId:
      fromRuntime.currentTaskId ||
      fromSession.currentTaskId ||
      session.value?.currentTaskId ||
      stageStatus.value.learning?.currentTaskId ||
      null
  }
})

const goalResult = computed(() => asRecord(stageResults.value.goal))
const pathReview = computed(() => asRecord(stageResults.value.path_review || stageResults.value.pathReview))
/* 后端 stageResults 只写 teaching 键；learningResult 统一读 teaching 分支 */
const learningResult = computed(() => asRecord(stageResults.value.teaching))
const conversations = computed(() => asRecord(session.value?.conversations))
const goalConversationMessages = computed(() => conversationMessages(asRecord(conversations.value.goal).messages))
/* 目标理解摘要（2026-10-28 数据审计）：session-console 的 goal.understanding 新增视图——
   R8 时间模型 / R5 材料需求 / 成功标准与约束此前只在「查看原始数据」的整包 JSON 里。
   后端已做空裁剪（全空返回 null），这里再兜一次空对象。 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 后端 understanding 视图形状内在动态，模板按可选字段逐个判空（对齐 ANY_FROZEN 同类载荷先例）
const goalUnderstanding = computed<Record<string, any> | null>(() => {
  const u = asRecord(asRecord(session.value?.goal).understanding)
  return Object.keys(u).length ? u : null
})
/* 目标确认面板（2026-12-05）：后端 goal.proposal 透出 C 端同一份 collectedData.confirmedProposal，
   归一化走 @/components/goal/goalProposal 单源；管理台不再手写一套扁平字段。 */
const goalProposalPayload = computed(() => asRecord(asRecord(session.value?.goal).proposal))
const goalProposal = computed(() => normalizeGoalProposal(goalProposalPayload.value.proposal, goalUnderstanding.value))
const goalConfirmation = computed(() => asRecord(goalProposalPayload.value.confirmation))
const goalConfirmed = computed(() => goalConverged.value || !!firstText(goalConfirmation.value.at))
/** 确认轮次 = 用户确认消息在原对话中的 1-based 序号（无确认消息时退回最后一条用户消息）。 */
const goalConfirmRound = computed<number | null>(() => {
  const messages = goalConversationMessages.value
  if (!messages.length) return null
  const preview = firstText(goalConfirmation.value.replyPreview)
  let idx = -1
  if (preview) {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i].role !== 'assistant' && messages[i].content.includes(preview.slice(0, 12))) { idx = i; break }
    }
  }
  if (idx < 0) {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i].role !== 'assistant') { idx = i; break }
    }
  }
  return idx >= 0 ? idx + 1 : null
})
/** 面板首次/最后一次出现在对话中的位置：确认消息前最近的一条助手消息（未确认则最后一条）。 */
const goalProposalAnchorIndex = computed(() => {
  if (!goalProposal.value) return -1
  const messages = goalConversationMessages.value
  const confirmIdx = goalConfirmRound.value ? goalConfirmRound.value - 1 : messages.length
  for (let i = Math.min(confirmIdx - 1, messages.length - 1); i >= 0; i -= 1) {
    if (messages[i].role === 'assistant') return i
  }
  return -1
})
const goalConfirmAnchorIndex = computed(() => (goalConfirmed.value && goalConfirmation.value.at ? (goalConfirmRound.value ? goalConfirmRound.value - 1 : -1) : -1))
const goalPanelStateText = computed(() => {
  if (!goalConfirmed.value) return '预览中 · 待确认'
  return goalConfirmRound.value ? `已确认 · 第 ${goalConfirmRound.value} 轮确认` : '已确认'
})
const learnerOnly = ref(false)
const fallbackLearnConversationMessages = computed(() => transcriptMessages(asRecord(conversations.value.learning).messages))
const teachingSessionHistory = computed(() => {
  const history = learningResult.value.teachingSessionHistory
  if (!Array.isArray(history)) return [] as TeachHistoryItem[]
  const seen = new Set<string>()
  return history.map(asRecord).map((item) => ({
    id: firstText(item.teachingSessionId),
    taskId: firstText(item.taskId),
    taskTitle: firstText(item.taskTitle),
    // 终态随行（completed/discarded/...）：同课多会话时 buildLearnLessons 挑有总结的那条
    status: normalized(item.status),
    // 是否真有 wrapup 以库为准（2026-12-12）：completed 也可能是 0 消息的空会话
    hasWrapup: typeof item.hasWrapup === 'boolean' ? item.hasWrapup : undefined,
    // 总结出处行：该课次什么时候上的
    startTime: firstText(item.startTime),
    /* 建议归位（2026-12-05）：后端 teachingSessionHistoryOf 已按课次下发
       hasAdvisory / advisoryAt / advisoryStatus（建议本体按 sessionId 存，从不覆盖），
       这里原样透传给课表树做逐课标记。 */
    hasAdvisory: item.hasAdvisory === true,
    advisoryAt: firstText(item.advisoryAt),
    advisoryStatus: (['pending', 'adopted', 'adopt_pending', 'dismissed'] as const)
      .includes(item.advisoryStatus as never)
      ? (item.advisoryStatus as TeachHistoryItem['advisoryStatus'])
      : undefined,
  })).filter((item) => item.id && !seen.has(item.id) && !!seen.add(item.id))
})
const teachingDetailMessages = computed(() => transcriptMessages(teachingDetail.value?.messages))
const learnConversationMessages = computed(() =>
  teachingDetailMessages.value.length ? teachingDetailMessages.value : fallbackLearnConversationMessages.value
)
/** 检查点记录（题目/判分/理解度）。检查点是结构化通道，题目不进聊天逐字稿——
 *  真实模式经 /admin/session-console 的 teaching.checkpoints，虚拟模式在 state.checkpointHistory。
 *  字段定义单源在 cockpitFormat（时间轴合并也要读它）；attempts 由归并层附上。 */
type CockpitCheckpoint = CheckpointRecord & { attempts?: number }
const lessonCheckpoints = computed<CockpitCheckpoint[]>(() => {
  // 真实模式：session（/admin/session-console）随首帧加载、始终可用 → 优先；
  // 虚拟模式：teaching-detail 的 state.checkpointHistory 兜底。
  const fromSession = asRecord(asRecord(session.value).teaching).checkpoints
  if (Array.isArray(fromSession)) return fromSession as CockpitCheckpoint[]
  const direct = teachingDetail.value?.checkpoints
  if (Array.isArray(direct)) return direct as CockpitCheckpoint[]
  const hist = asRecord(teachingDetail.value?.state).checkpointHistory
  return Array.isArray(hist) ? (hist as CockpitCheckpoint[]) : []
})
/** 检查点按 checkpointId 归并（2026-10-22 用户「检查点又在下面了」）：
 *  答错重答会在 checkpointHistory 追加同 id 的新行（后端据此算重答次数），
 *  逐行渲染会让同一道题看起来出现了两次。保留最新一次裁决 + 尝试次数。 */
const checkpointGroups = computed<Array<{ cp: CockpitCheckpoint; attempts: number }>>(() => {
  const map = new Map<string, { cp: CockpitCheckpoint; attempts: number }>()
  for (const cp of lessonCheckpoints.value) {
    const key = cp.checkpointId || `${cp.title || ''}|${cp.question || ''}|${cp.type || ''}`
    const hit = map.get(key)
    if (hit) {
      hit.cp = cp
      hit.attempts += 1
    } else {
      map.set(key, { cp, attempts: 1 })
    }
  }
  return [...map.values()]
})
/** 课堂时间轴：消息与检查点按发生时间交错（2026-10-19 用户走查「这检查点怎么在下方，
 *  不符合课堂阅读顺序」）。检查点先按 checkpointId 归并（2026-10-22：答错重答同 id 追加
 *  新行，逐行渲染同题重复；保留最新裁决 + 尝试次数），再按 submittedAt 插回发生的那一回合；
 *  合并规则与「同回合检查点在前」的判据见 cockpitFormat.ts#mergeLearnTimeline。 */
const learnTimeline = computed<Array<Omit<LearnTimelineEntry, 'checkpoint'> & { checkpoint?: CockpitCheckpoint }>>(() =>
  mergeLearnTimeline(learnConversationMessages.value, checkpointGroups.value.map((g) => ({ ...g.cp, attempts: g.attempts })))
)
/** 课堂回看的阶段锚点（2026-11-24）：和总结页同一套「开场 / 白板出现 / 检查点 / 收束」，
    只在真实节点出现一次；座舱里长转录不再是一串无节奏的气泡。 */
const learnStageByKey = computed(() => {
  const map = new Map<string, string>()
  const list = learnTimeline.value
  if (!list.length) return map
  map.set(list[0].key, '开场')
  const firstVisual = list.findIndex((entry) => !!entry.message
    && ((entry.message.figures?.length || 0) > 0 || (entry.message.diagrams?.length || 0) > 0))
  if (firstVisual > 0) map.set(list[firstVisual].key, '白板出现')
  const firstCheckpoint = list.findIndex((entry) => !!entry.checkpoint)
  if (firstCheckpoint > 0) map.set(list[firstCheckpoint].key, '检查点')
  const last = list.length - 1
  if (last > 0 && list[last].message) map.set(list[last].key, '完成')
  return map
})
const CHECKPOINT_TYPE_LABEL: Record<string, string> = {
  short_answer: '简答', single_choice: '单选', multiple_choice: '多选', choice: '选择', true_false: '判断'
}
const CHECKPOINT_JUDGE_LABEL: Record<string, string> = {
  code: '代码判定', 'model-rubric': '模型评分', 'model-reference': '模型参考'
}
function checkpointJudgedByLabel(t: string | null | undefined) {
  return (t && CHECKPOINT_JUDGE_LABEL[t]) || t || ''
}
/** 合并卡片里的作答原文：去掉提交接口写入的「我的答案：」前缀，避免与卡内标签重复。 */
function checkpointAnswerText(text: string | null | undefined) {
  return String(text || '').replace(/^我的答案\s*[:：]\s*/, '').trim()
}
function checkpointTypeLabel(t: string | null | undefined) {
  return (t && CHECKPOINT_TYPE_LABEL[t]) || t || '检查点'
}
/** 学员选中的选项（多选也可能是多个）：选项行据此高亮，复核时不必再回读「我的答案」 */
function isPickedOption(cp: CockpitCheckpoint, optionId: string | null | undefined): boolean {
  if (!optionId || !Array.isArray(cp.selectedOptionIds)) return false
  return cp.selectedOptionIds.map(String).includes(String(optionId))
}
const displayedTeachingSessionId = computed(() => firstText(
  teachingDetail.value?.id,
  selectedTeachingSessionId.value,
  bindings.value.teachingSessionId
))
/* Path : Learn = 1 : N。课程列表以 Path 任务树为数据源，
   每节课的课堂 id 从 teachingSessionHistory / 当前绑定推导，点击切换 transcript。 */
const learnLessons = computed<LearnLesson[]>(() => buildLearnLessons(pathMilestonesView.value, teachingSessionHistory.value, {
  currentTaskId: firstText(bindings.value.currentTaskId, learningResult.value.currentTaskId),
  currentTeachingId: firstText(bindings.value.teachingSessionId),
  runtimeStatus: normalized(learningTaskRuntime.value.status)
}))
const lessonTree = computed(() => buildLessonTree(pathMilestonesView.value, learnLessons.value))
function lessonNumber(taskId: string) {
  return lessonNumberOf(learnLessons.value, taskId)
}

const activeLesson = computed(() =>
  learnLessons.value.find((l) => l.state === 'active' || l.state === 'failed') || null
)
const viewedLesson = computed(() => {
  const displayedId = displayedTeachingSessionId.value
  return learnLessons.value.find((l) => l.teachingSessionId && l.teachingSessionId === displayedId)
    || activeLesson.value
    || null
})
function openLesson(lesson: LearnLesson) {
  if (!lesson.teachingSessionId) return
  const currentTeachingId = firstText(bindings.value.teachingSessionId)
  if (lesson.teachingSessionId === currentTeachingId) {
    showCurrentTeaching()
  } else {
    showArchivedTeaching(lesson.teachingSessionId)
  }
}

/* 课程按钮点击：已有课堂 → 查看对话；未开始（pending）→ 手动选择从该课开始学习。
   用途：当前课卡住（如回合预算耗尽）时，可跳过直接学习后续课程，不再被 disabled 锁死。 */
/** 真实会话行是只读的：可看（已完成的课能翻对话），但「从该课开始学习」是虚拟会话专属能力
    （后端 /virtual-learners/sessions/:id/start-learning 只认 virtual_sessions）—— 实测点未开始的课
    确认后必然「启动失败：模拟会话不存在」。按仓库既有先例（学习总结页对真实会话即渲染只读行、
    不给假入口）收口，不提供这个动作。 */
function isLessonReadonly(l: LearnLesson): boolean {
  return isRealMode.value && !l.teachingSessionId
}
function lessonActionTitle(l: LearnLesson): string {
  if (l.teachingSessionId) return '查看课堂对话'
  if (l.state === 'done') return isRealMode.value ? '该课时未关联可查看的课堂会话' : '已完成'
  if (isRealMode.value) return '真实会话不可从后台启动学习。仅在虚拟学习者会话下可从该课开始'
  return '尚未开始（跳过当前卡住的课）'
}
async function onLessonClick(l: LearnLesson) {
  if (l.teachingSessionId) {
    openLesson(l)
    return
  }
  if (isRealMode.value) return
  const id = sessionId.value
  if (!id || busy.value) return
  const ok = await askConfirm({
    title: '从该课开始学习',
    message: `将从「第 ${lessonNumber(l.taskId)} 课 · ${l.title}」开始学习（跳过当前卡住的课）。\n已完成课程进度保留，未开始课程不会受影响。`,
    confirmText: '开始学习',
    danger: false
  })
  if (!ok) return
  busy.value = true
  try {
    await adminVirtualLearnersApi.startVirtualLearning(id, { taskId: l.taskId })
    toast.success(`已从「第 ${lessonNumber(l.taskId)} 课」开始学习`)
    if (!pollingActive.value && !isTerminal.value) startPolling()
    void refresh()
  } catch (e) {
    toast.error(`启动失败：${errMsg(e)}`)
  } finally { busy.value = false }
}

/* Learn 空态只反映 Learn 自身状态，不写跨阶段操作引导（解耦：引导在各页操作区与按钮 tooltip） */
const learnEmptyHint = computed(() => {
  if (isRealMode.value) {
    if (!hasPath.value) return '该真实会话尚未开始学习（无关联教学记录）。'
    if (!bindings.value.teachingSessionId) return '该真实会话尚无课堂记录。'
    return CLASSROOM_EMPTY_TEXT
  }
  if (teachingDetailFailed.value) return '教学记录获取失败，请重试。'
  if (teachingSessionHistory.value.length) return CLASSROOM_EMPTY_TEXT
  if (!hasPath.value) return '尚未启动教学。'
  if (learningBlockedReason.value) return `尚未启动教学：${learningBlockedReason.value}`
  return '尚未启动教学。'
})
const pathStatusPath = computed(() => asRecord(pathStatus.value?.path))
const pathGenerationStatus = computed(() => {
  const value = pathStatusPath.value.generationStatus ?? pathStatus.value?.generationStatus
  return asRecord(value)
})
const pathId = computed(() => firstText(
  bindings.value.learningPathId,
  pathStatus.value?.learningPathId,
  pathStatusPath.value.id,
  stageStatus.value.path?.learningPathId
))
const pathStateValues = computed(() => [
  normalized(pathStatus.value?.status),
  normalized(pathStatusPath.value.status),
  normalized(pathStatusPath.value.generationStatus),
  normalized(pathStatus.value?.generationStatus),
  normalized(pathGenerationStatus.value.status),
  normalized(pathGenerationStatus.value.core),
  normalized(pathGenerationStatus.value.stageDesign),
  normalized(pathGenerationStatus.value.phase)
].filter(Boolean))
const pathGenerationInProgress = computed(() =>
  pathStateValues.value.some((state) => ['generating', 'pending', 'queued', 'processing', 'in_progress', 'running'].includes(state))
)
const pathGenerationFailed = computed(() =>
  pathStateValues.value.some((state) => ['failed', 'error', 'cancelled'].includes(state))
)
const hasPath = computed(() =>
  !!(pathId.value || stageStatus.value.path?.generated)
)
const pathGeneratedOrReady = computed(() =>
  hasPath.value
  && !pathGenerationInProgress.value
  && !pathGenerationFailed.value
  && !['not_started', 'not_found'].includes(normalized(pathStatus.value?.status))
)
const pathStartable = computed(() => {
  const value = boolValue(pathStatusPath.value.canStartLearning)
    ?? boolValue(pathStatus.value?.canStartLearning)
  return value === true
})
const learningBlockedReason = computed(() => firstText(
  pathStatusPath.value.learningBlockedReason,
  pathStatus.value?.learningBlockedReason
))
const pathMilestones = computed(() => collectPathMilestones(pathStatusPath.value, pathStatus.value, stageResults.value.path))

/* Path 内容展示：标题/元信息/里程碑/任务（读 path-status 的完整结构；真实模式读 stageResults.path）。
   2026-10-12 拍板：路径不再有独立详情页，Path 页签即路径内容本体（PathJourneyPanel 自取
   getPathDetail 全量行）；路径难度/体量/里程碑数不再在页签头复读，截止原文收敛到「目标」页。 */
const pathDetailTitle = computed(() => buildPathDetailTitle(pathStatusPath.value, stageResults.value.path))
/* 路径截止日（2026-10-28 数据审计）：session-console 的 path 视图带出 deadline/deadlineText。
   2026-12-01 起不再挂在路径页签头，只在「目标」页作为时间维度的补充（结构化截止日优先）。 */
/* 路径截止日（2026-10-28 数据审计）：session-console 的 path 视图带出 deadline/deadlineText。
   2026-12-01 起不再挂在路径页签头，只在「目标」页作为时间维度的补充（结构化截止日优先）。
   2026-12-05 右栏改复用 C 端确认面板后，面板本身不含截止原文，这里保留一行轻量补充。 */
const pathDeadline = computed(() => pathDeadlineView(asRecord(session.value?.path).deadline, asRecord(session.value?.path).deadlineText))
const pathMilestonesView = computed(() => buildPathMilestonesView(pathMilestones.value, firstText(bindings.value.currentTaskId)))
/* 路径自身生命周期状态（active/completed/…）：真实控制台由 session-console 的 resolvePathView
   带在 stageResults.path（顶层 path 同源），虚拟控制台走 path-status 接口。
   H1 换成路径名后 hero 状态 pill 要用它，不能再拿目标对话/课堂会话的 status 顶替
   （2026-11-02 P0-3：目标对话已完成、它生成的路径仍在学，同一枚绿「已完成」被读成路径学完了）。 */
const pathLifecycleStatus = computed(() => normalized(firstText(
  pathStatusPath.value.status,
  pathStatus.value?.status,
  asRecord(stageResults.value.path).status,
  asRecord(session.value?.path).status
)))
/* 面包屑名（2026-10-12）：路径统一在座舱打开后，控制台的 subPage 不再有详情页替它回写
   可读名，深链/列表进来面包屑会露裸会话 id。本处只在 pathStatus/stageResults 带真标题时
   回写（『学习路径』是 buildPathDetailTitle 的无数据兜底，泛型名与场景名撞车，不写——
   真标题由 PathJourneyPanel 的详情接口补写）。「目标对话 / 真实课堂」是 refresh 的
   旧版泛型兜底，真标题到了要能覆盖它（2026-10-31 外部评审：泛型名抢占后路径详情名
   永远写不进面包屑）。只在本座舱仍是当前二级页时写。 */
watch(pathDetailTitle, (title) => {
  const sp = subPage.value
  if (!title || title === '学习路径' || !sp || sp.id !== sessionId.value) return
  if (sp.label && sp.label !== '目标对话' && sp.label !== '真实课堂') return
  setSubPageLabel(title)
}, { immediate: true })

/* Path 评审展示：stageResults.path_review */
const pathReviewStatus = computed(() => normalized(pathReview.value.status))
const pathReviewDecision = computed(() => normalized(pathReview.value.decision) || 'pending')
const pathReviewDecisionLabel = computed(() => pathReviewDecisionLabelOf(pathReviewDecision.value))
const pathReviewStatusLabel = computed(() => pathReviewStatusLabelOf(pathReviewStatus.value))
const pathReviewReaction = computed(() => firstText(pathReview.value.reaction))
const pathReviewConcern = computed(() => firstText(pathReview.value.biggestConcern))
const pathReviewChanges = computed(() => {
  const list = pathReview.value.visibleRequestedChanges
  return Array.isArray(list) ? list.map((item) => String(item || '').trim()).filter(Boolean) : []
})
const pathReviewTime = computed(() => {
  const raw = firstText(pathReview.value.reviewedAt)
  return raw ? formatTime(raw) : ''
})
/* 对话气泡头的时间（2026-11-11 用户「对话里看不到时间，只有内容」）：
   - `msgStamp`：完整 `YYYY-MM-DD HH:mm`，挂 title / datetime，供排障对日志；
   - `msgClock`：气泡上只显示 `MM-DD HH:mm`，跨天课堂也不会读成「11:33 之后又 10:02」
     （截掉年份而不是只留时分；同一天的课堂紧凑，跨天的课堂仍可辨）。
   入参兼容字符串（goal/learning 消息的原始时间）与毫秒数（mergeLearnTimeline 的 entry.at）。 */
function msgStamp(at?: string | number | null): string {
  if (at == null || at === '') return ''
  const iso = typeof at === 'number' ? new Date(at).toISOString() : String(at)
  return formatTime(iso)
}
function msgClock(at?: string | number | null): string {
  const full = msgStamp(at)
  return full ? full.slice(5) : ''
}
const pathReviewReplan = computed(() => {
  const replan = asRecord(pathReview.value.replan)
  if (!Object.keys(replan).length) return ''
  if (pathReviewStatus.value === 'replanning') return '正在根据评审意见重新规划路径…'
  if (pathReviewStatus.value === 'replanned') return '已根据评审意见生成新版路径，请再次评审。'
  return ''
})
/* Path 空态同样只反映状态，不写跨阶段操作引导；真实模式明示数据边界 */
const pathEmptyHint = computed(() => {
  if (isRealMode.value) return '该真实会话尚未生成路径（无关联学习路径）。'
  /* 终态黑盒：运行已经在目标阶段结束，再说「目标未确认」会和阶段条 ✓ / 右栏
     「目标澄清已结束」打架——只陈述事实：这次没有生成路径。 */
  if (isBlackbox.value && isTerminal.value) return '本次黑盒运行在目标阶段结束，未生成路径。'
  return goalConverged.value ? '尚无路径。' : '尚无路径：目标未确认。'
})

/** 后端原始阶段（teaching/goal/path/summary）：生命周期控件按它收窄能力，
 *  不能用下面归一后的 currentStage（那里 teaching→learning） */

const currentStage = computed(() => {
  const raw = String(runtime.value.currentStage || session.value?.currentStage || 'goal').toLowerCase()
  // 后端枚举是 teaching，前端统一用 learning；兼容旧日志里的 learn/teach 别名
  if (raw === 'teaching' || raw === 'learn' || raw === 'teach') return 'learning'
  if (raw === 'summary') return 'wrapup'
  return raw
})

const goalConverged = computed(() => {
  const goalStage = normalized(goalResult.value.finalStage || goalResult.value.stage || stageStatus.value.goal?.stage)
  return stageStatus.value.goal?.ready === true
    || ['ready', 'completed'].includes(goalStage)
    || effectiveStageIndex.value >= 1
    || hasPath.value
})

const pathReviewAccepted = computed(() => {
  const reviewStatus = normalized(pathReview.value.status)
  const runtimeReview = asRecord(stageStatus.value.path?.review)
  const decision = normalized(pathReview.value.decision || runtimeReview.decision)
  const reviewedPathId = firstText(pathReview.value.reviewedPathId)
  return reviewStatus === 'accepted'
    && decision === 'accept'
    && !!pathId.value
    && reviewedPathId === pathId.value
})

const learningConversation = computed(() => {
  const history = learningResult.value.conversationHistory
  return Array.isArray(history) ? history : []
})
const learningTaskRuntime = computed(() => asRecord(learningResult.value.taskRuntime))
/** 任务 → 最近一次课堂会话状态（2026-11-30）：Path 页签的任务行要与 Learn 页同一口径。
    只用于把「有课堂会话但任务仍未完成」的课标成中断，不改写任务自身 completed 状态。 */
const taskSessionStates = computed<Record<string, string>>(() => {
  const map: Record<string, string> = {}
  for (const item of teachingSessionHistory.value) {
    if (item.taskId && item.status) map[item.taskId] = item.status
  }
  const currentTaskId = firstText(bindings.value.currentTaskId, learningResult.value.currentTaskId)
  const currentStatus = normalized(learningTaskRuntime.value.status)
  if (currentTaskId && currentStatus) map[currentTaskId] = currentStatus
  return map
})
/* 已完成课数：真实控制台载荷顶层无 completedTasks，计数由 path.completedTasks 提供
   （session-console.ts resolvePathView 返回）；虚拟会话回落 path-status / stageResults.path。
   D5：原先只读 session.completedTasks → 真实会话结构性恒 0（与同卡 done 课时行自相矛盾）。 */
const completedTaskCount = computed(() => {
  const direct = numberValue(session.value?.completedTasks)
  if (direct !== null) return direct
  const payloadPath = asRecord(session.value?.path)
  const fromPayload = numberValue(payloadPath.completedTasks)
  if (fromPayload !== null) return fromPayload
  const fromStatus = numberValue(pathStatusPath.value.completedTasks)
  if (fromStatus !== null) return fromStatus
  const fromStage = numberValue(asRecord(stageResults.value.path).completedTasks)
  return fromStage ?? 0
})
const hasCompletedTask = computed(() =>
  completedTaskCount.value > 0 || normalized(learningTaskRuntime.value.status) === 'completed'
)
/* F27 超时读数（2026-10-15）：授课超时把整条会话终局化为 failed，但徽章与 completedTasks
   都说不清「本课发生过什么」——0/14 会被读成「什么都没学」。三个读数全是现成字段、不新增后端：
   节数 = 行上 completedTasks/totalTasks（超时不改写它们，与路径实际已完成子任务逐条一致）；
   本任务回合 = stageResults.learning.taskRuntime.turns（teaching.taskRuntime 会被逐课推进
   removeStageResults:['teaching'] 重置，单用它约 1/7 读出假 0）。 */
const timeoutReadout = computed(() => {
  if (!teachingTimedOut.value) return null
  const parts = ['本课未完整结束']
  const turns = numberValue(asRecord(asRecord(stageResults.value.learning).taskRuntime).turns)
  if (turns !== null && turns > 0) parts.push(`本任务已上 ${turns} 回合`)
  const total = numberValue(session.value?.totalTasks)
  parts.push(total !== null ? `已完成 ${completedTaskCount.value} / ${total} 节` : `已完成 ${completedTaskCount.value} 节`)
  parts.push('已完成课程与路径进度保留；「重试」将重开本课，本课课堂记录不迁移')
  return parts.join(' · ')
})
/* 课数读数单源（F2-1）：stepper「课程 x/y」/ Learn 卡头 / 学习总结卡头与卡内课时行
   一律取 learnLessons（Path 任务树 × 教学历史）里的同一份 done 判定，
   不再让 summary 顶层 completedTasks 与它并排成为第二个口径。
   summary 的 completedTasks 保留在 hasCompletedTask/hasRunnablePathTask 里做存在性判据。 */
const doneLessonCount = computed(() => countDoneLessons(learnLessons.value))
/** 全部课程学完才允许把「学习 / 总结」两格打绿：课堂收尾或提前出总结都不等于路径学完。 */
const allLessonsDone = computed(() => {
  const total = learnLessons.value.length
  return total > 0 && doneLessonCount.value >= total
})
const lessonContentPending = computed(() => learnLessons.value.length > 0 && !allLessonsDone.value)
const hasRunnablePathTask = computed(() => pathMilestones.value.some((milestone) => {
  const tasks = milestone.subtasks || milestone.tasks
  return Array.isArray(tasks) && tasks.some((task) => normalized(asRecord(task).status) !== 'completed')
}) || (!!bindings.value.currentTaskId && !hasCompletedTask.value))
const hasLearningProgress = computed(() =>
  !!bindings.value.teachingSessionId
  || !!bindings.value.currentTaskId
  || learningConversation.value.length > 0
  || Object.keys(learningTaskRuntime.value).length > 0
  || learningResult.value.currentMilestone !== undefined
  || learningResult.value.currentTaskId !== undefined
  || hasCompletedTask.value
)
const hasLearnHistoryOrProgress = computed(() => hasLearningProgress.value)
const learningActive = computed(() =>
  !isTerminal.value
  && currentStage.value === 'learning'
  && stageStatus.value.learning?.manualStop !== true
  && learningResult.value.manualStop !== true
)
const terminalPathCompleted = computed(() => {
  const completedMilestones = numberValue(pathStatusPath.value.completedMilestones)
  const totalMilestones = numberValue(pathStatusPath.value.totalMilestones)
  const allMilestonesCompleted = completedMilestones !== null
    && totalMilestones !== null
    && totalMilestones > 0
    && completedMilestones >= totalMilestones
  return !isFailedTerminal.value
    && isTerminal.value
    && (allMilestonesCompleted || currentStage.value === 'learning' || hasLearnHistoryOrProgress.value)
})
const wrapupTaskSettled = computed(() => {
  // 与后端 generateWrapupForSession 闸门一致：任务结算或整路径完成才可生成总结
  if (terminalStatus.value === 'completed' || terminalPathCompleted.value) return true
  const runtimeStatus = String(
    (learningResult.value.taskRuntime as Record<string, unknown> | undefined)?.status || ''
  )
  return runtimeStatus === 'completed' || runtimeStatus === 'task_completion_pending'
})
const wrapupAvailable = computed(() =>
  !hasWrapup.value && (hasLearningProgress.value || terminalPathCompleted.value) && wrapupTaskSettled.value
)

const assistedControlBlockReason = computed(() => {
  if (!session.value) return '会话仍在加载'
  if (busy.value) return '操作执行中'
  if (isBlackbox.value) return BLACKBOX_CONTROL_BLOCK
  if (isFailedTerminal.value) return '会话已失败或终止，请保留现场记录'
  if (isTerminal.value) return '会话已完成'
  return ''
})
const stepDisabled = computed(() => !session.value || busy.value || isTerminal.value)
const stepTitle = computed(() => {
  if (!session.value) return '会话仍在加载'
  if (busy.value) return '操作执行中'
  if (isTerminal.value) return TERMINAL_STEP_BLOCK
  return isBlackbox.value ? '执行一条黑盒实验轨迹' : '推进一步：当前阶段前进一轮（目标阶段对话一轮，教学阶段课堂对话一轮），结果即时可见'
})
const autoDisabled = computed(() => !session.value || busy.value || isTerminal.value || isBlackbox.value)
const autoTitle = computed(() => {
  if (!session.value) return '会话仍在加载'
  if (busy.value) return '操作执行中'
  if (isBlackbox.value) return '黑盒模式仅支持单步推进'
  if (isTerminal.value) return TERMINAL_STEP_BLOCK
  return '自动推进当前阶段，直到完成或到达回合上限（目标阶段推进完自动转入路径，教学阶段跑完当前课）'
})

/* 分页内的阶段操作：除通用禁用外，还要求后端 currentStage 匹配，防止在错误阶段误推 */
function stageMismatchTitle(stage: StageKey, action: string) {
  return currentStage.value !== stage
    ? `当前阶段是「${stageLabel(currentStage.value)}」，请先进入对应分页再${action}`
    : ''
}
const goalStepDisabled = computed(() => stepDisabled.value || currentStage.value !== 'goal')
const goalStepTitle = computed(() => stageMismatchTitle('goal', '推进目标') || stepTitle.value)
const goalAutoDisabled = computed(() => autoDisabled.value || currentStage.value !== 'goal')
const goalAutoTitle = computed(() => stageMismatchTitle('goal', '自动推进目标') || autoTitle.value)
const learnStepDisabled = computed(() => stepDisabled.value || currentStage.value !== 'learning')
const learnStepTitle = computed(() => stageMismatchTitle('learning', '推进教学') || stepTitle.value)
const learnAutoDisabled = computed(() => autoDisabled.value || currentStage.value !== 'learning')
const learnAutoTitle = computed(() => stageMismatchTitle('learning', '自动推进对话直至本课完成') || autoTitle.value)
const advancePathDisabled = computed(() =>
  !!assistedControlBlockReason.value || !goalConverged.value || hasPath.value
)
const advancePathTitle = computed(() => {
  if (assistedControlBlockReason.value) return assistedControlBlockReason.value
  if (!goalConverged.value) return '目标对话尚未确认，不能生成路径'
  if (hasPath.value) return '已有路径，不能重复生成'
  return '根据已确认的目标生成路径'
})
const reviewPathDisabled = computed(() =>
  !!assistedControlBlockReason.value || !pathGeneratedOrReady.value || pathReviewAccepted.value || reviewAwaitingDecision.value
)
const reviewPathTitle = computed(() => {
  if (assistedControlBlockReason.value) return assistedControlBlockReason.value
  if (pathReviewAccepted.value) return '当前路径已通过评审'
  if (reviewAwaitingDecision.value) return '已有评审结论待处理：接受或按意见重规划'
  if (pathGenerationFailed.value) return '路径生成失败，请重新生成路径'
  if (pathGenerationInProgress.value) return '路径正在生成或补全课程'
  if (!pathGeneratedOrReady.value) return '请先生成并等待路径就绪'
  return '以虚拟学习者视角评审当前路径'
})

/* 评审后的两个人工动作：接受（仅 decision=accept）或按意见重规划（decision=modify/reject） */
const reviewMatchesCurrentPath = computed(() =>
  !!pathId.value && firstText(pathReview.value.reviewedPathId) === pathId.value
)
const reviewAwaitingDecision = computed(() => pathReviewStatus.value === 'pending' && reviewMatchesCurrentPath.value)
/* 评审是独立质量旁路，不得成为 Learn 闸门：
   decision=accept → 确认接受；decision=modify/reject → 仍提供「强制接受当前 Path」逃生口，
   避免评审把下一步学习堵死（也可点「按意见重规划」继续修正）。 */
const acceptPathVisible = computed(() => reviewAwaitingDecision.value)
const acceptPathDisabled = computed(() => !!assistedControlBlockReason.value)
const acceptPathTitle = computed(() => {
  if (assistedControlBlockReason.value) return assistedControlBlockReason.value
  return pathReviewDecision.value === 'accept'
    ? '确认接受评审结论。之后仍需手动启动教学'
    : '强制接受当前路径（评审不通过也可启动教学）。之后仍需手动启动教学'
})
const replanPathVisible = computed(() =>
  reviewAwaitingDecision.value && ['modify', 'reject'].includes(pathReviewDecision.value)
)
const replanPathDisabled = computed(() => !!assistedControlBlockReason.value)
const replanPathTitle = computed(() =>
  assistedControlBlockReason.value || '根据评审意见重新生成路径方案，完成后需再次评审'
)
const startLearningDisabled = computed(() =>
  !!assistedControlBlockReason.value || !pathStartable.value || learningActive.value
)
const startLearningTitle = computed(() => {
  if (assistedControlBlockReason.value) return assistedControlBlockReason.value
  if (learningActive.value) return '教学已在进行中'
  if (!pathStartable.value) return learningBlockedReason.value || PATH_NOT_READY_TITLE
  return '启动教学：从第一个可运行课程开始（评审不是前置条件，可直接启动）'
})
const wrapupDisabled = computed(() => {
  if (!session.value || busy.value || isBlackbox.value || isFailedTerminal.value) return true
  return !wrapupAvailable.value
})
const wrapupTitle = computed(() => {
  if (!session.value) return '会话仍在加载'
  if (busy.value) return '操作执行中'
  if (isBlackbox.value) return BLACKBOX_CONTROL_BLOCK
  if (isFailedTerminal.value) return '会话已失败或终止，不能生成学习总结'
  if (hasWrapup.value) return '学习总结已生成'
  if (!wrapupAvailable.value && !wrapupTaskSettled.value && learningActive.value) return '课堂总结在当前课程完成后才会生成'
  if (!wrapupAvailable.value) return '请先启动教学并产生消息或学习进度'
  return '根据当前教学记录生成总结'
})
const resetPathDisabled = computed(() =>
  !!assistedControlBlockReason.value || !hasPath.value || hasLearnHistoryOrProgress.value
)
const resetPathTitle = computed(() => {
  if (hasLearnHistoryOrProgress.value) return '已有教学历史或进度，为保留历史不能重建路径'
  if (assistedControlBlockReason.value) return assistedControlBlockReason.value
  if (!hasPath.value) return '尚无路径可重建'
  return '删除当前路径并重新生成'
})
const resetLearningBlockReason = computed(() => {
  if (!session.value) return '会话仍在加载'
  if (busy.value) return '操作执行中'
  if (isBlackbox.value) return BLACKBOX_CONTROL_BLOCK
  if (isTerminal.value && !isFailedTerminal.value) return '会话已结束，不能重启教学'
  return ''
})
const canRestartFromFailedLearn = computed(() => isFailedTerminal.value && hasRunnablePathTask.value)
const resetLearningDisabled = computed(() =>
  !!resetLearningBlockReason.value
  || !(pathStartable.value || canRestartFromFailedLearn.value)
  || !hasRunnablePathTask.value
)
const resetLearningTitle = computed(() => {
  if (resetLearningBlockReason.value) return resetLearningBlockReason.value
  if (!pathStartable.value && !canRestartFromFailedLearn.value) return learningBlockedReason.value || PATH_NOT_READY_TITLE
  if (!hasRunnablePathTask.value) return '路径中没有可重启的学习任务'
  return isFailedTerminal.value ? '从当前可运行任务恢复失败的教学' : '从可运行的任务重新启动教学，无需等待评审'
})
const showPathReadiness = computed(() =>
  !isBlackbox.value && !isRealMode.value && (pathStatusFailed.value || goalConverged.value || hasPath.value || ['path', 'learning', 'wrapup'].includes(currentStage.value))
)
const pathReadinessTone = computed(() => {
  if (pathStatusFailed.value) return 'bad'
  if (pathGenerationFailed.value) return 'bad'
  if (pathGenerationInProgress.value) return 'warn'
  if (pathStartable.value) return 'ok'
  return 'muted'
})
const pathReadinessText = computed(() => {
  if (pathStatusFailed.value) return '路径状态获取失败，请重试。'
  if (!hasPath.value) return goalConverged.value ? '目标已确认，等待生成路径。' : '等待目标对话确认后生成路径。'
  if (pathGenerationFailed.value) return learningBlockedReason.value || '路径生成失败，请重新生成。'
  if (pathGenerationInProgress.value) return learningBlockedReason.value || '路径正在生成或补全课程，请稍候。'
  /* 2026-10-31 四轮评审 R2：教学已启动就不再说「可启动或重启教学」（与主位「进入课堂」一致） */
  if (hasLearningProgress.value) return '教学已启动，课堂在「学习」页签推进中。'
  if (pathStartable.value) return pathReviewAccepted.value
    ? '路径已就绪，可启动教学。'
    : '路径已就绪，可直接启动教学，无需等待评审。'
  return learningBlockedReason.value || '路径已生成，正在确认教学启动条件。'
})

/* 总结页按课查看：课程切换条在顶部，选中课决定评估/总结的数据源。
   当前课直接用 stageResults.wrapup；归档课用已加载的 teachingDetail.wrapup。 */
const currentWrapupObject = computed(() => {
  const learning = asRecord(stageResults.value.teaching)
  return asRecord(learning.wrapup || stageStatus.value.learning?.wrapup)
})
/** 该课是否有可查看的总结：课历史终态给出 hasSummary；当前已完成课即便历史未回填，
    只要本会话已有 wrapup，也允许点开（不能因为映射滞后把刚生成的总结藏掉）。 */
function lessonHasSummary(l: LearnLesson) {
  if (l.hasSummary) return true
  const currentTeachingId = firstText(bindings.value.teachingSessionId)
  return !!l.teachingSessionId
    && l.teachingSessionId === currentTeachingId
    && Object.keys(currentWrapupObject.value).length > 0
}
const wrapupLessonRows = computed(() => learnLessons.value.filter(lessonHasSummary))
/** 共用课次目录（CockpitLessonTree）的业务口径：两页只差「可点条件 + title」。 */
function learnLessonDisabled(l: LearnLesson) {
  return busy.value || isLessonReadonly(l)
}
function onLessonSelect(taskId: string) {
  const lesson = learnLessons.value.find((l) => l.taskId === taskId)
  if (lesson) onLessonClick(lesson)
}
function wrapupLessonDisabled(l: LearnLesson) {
  return !lessonHasSummary(l)
}
function wrapupLessonTitle(l: LearnLesson) {
  return lessonHasSummary(l) ? '查看该课总结' : '该课尚未生成总结'
}
function onWrapupSelect(taskId: string) {
  const lesson = learnLessons.value.find((l) => l.taskId === taskId)
  if (lesson) selectWrapupLesson(lesson)
}
const selectedWrapupTaskId = ref<string | null>(null)
/** 用户是否亲手切过课：没切过时，默认选中跟随「本次查看的课堂」所对应的那节课；
    一旦手动切换就尊重用户选择，数据刷新不再改选。 */
const wrapupSelectionTouched = ref(false)
const selectedWrapupLesson = computed(() => {
  const rows = wrapupLessonRows.value
  if (!rows.length) return null
  return rows.find((l) => l.taskId === selectedWrapupTaskId.value) || rows[rows.length - 1]
})
/** 总结所在的课堂会话：优先 summarySessionId（真正落了 wrapup 的那节），
    没有时才退回转录映射。当前课堂可能是后来重开、立即收尾的空会话。 */
function lessonSummarySessionId(l: LearnLesson) {
  return l.summarySessionId || l.teachingSessionId
}
const selectedWrapupObject = computed(() => {
  const lesson = selectedWrapupLesson.value
  if (!lesson) return currentWrapupObject.value
  const summaryId = lessonSummarySessionId(lesson)
  const currentTeachingId = firstText(bindings.value.teachingSessionId)
  if (summaryId && summaryId === currentTeachingId) return currentWrapupObject.value
  if (displayedTeachingSessionId.value === summaryId) return asRecord(teachingDetail.value?.wrapup)
  return {}
})
/** 总结不是本次查看的那节课产出的：在正文上方标出来源课堂，
    免得「在 A 课堂页面里读到 B 课堂的总结」被当成同一次课。 */
const wrapupSourceLine = computed(() => {
  const lesson = selectedWrapupLesson.value
  if (!lesson) return ''
  const summaryId = lessonSummarySessionId(lesson)
  const currentTeachingId = firstText(bindings.value.teachingSessionId)
  if (!summaryId || summaryId === currentTeachingId) return ''
  const at = lesson.summaryAt ? formatTime(lesson.summaryAt) : ''
  return at ? `总结来自 ${at} 的课堂` : '总结来自该课此前的课堂'
})
/* 课堂真实终态（2026-11-02 P1-3）：目标对话入口的 runtime.status 是 goal_conversations.status，
   同一节课在教学会话入口读的是 teaching_sessions.status——同一节课两个入口两个答案
   （教学入口「超时」、目标入口「已完成」）。课堂终态由 session-console 单独下发：
   runtime.stageStatus.learning.status / stageResults.teaching.taskRuntime.status（真实控制台），
   stageResults.learning.status（其它生产者）。hero 的「课堂…」徽章改读它，与路径名作 H1 时的
   路径状态互不抢占：路径优先（P0-3），没有路径状态时才轮到课堂。
   步骤条的「中断」也必须读课堂终态：目标对话入口页面 status 可能仍是 completed。 */
const lessonLifecycleStatus = computed(() => normalized(firstText(
  asRecord(stageResults.value.learning).status,
  asRecord(stageStatus.value.learning).status,
  asRecord(learningResult.value.taskRuntime).status,
  asRecord(session.value?.teaching).status
)))
const lessonInterrupted = computed(() => INTERRUPTED_TERMINAL_STATUSES.includes(lessonLifecycleStatus.value))

const {
  hasWrapup, wrapupObject, wrapupSourceBadge, wrapupEmptyHint
} = useCockpitWrapup(stageResults, stageStatus, isRealMode, selectedWrapupObject)

const {
  effectiveStageIndex, stageDone, stageActive,
  stageProgress, stageProgressParts, stageMiniStatus, goalRoundText, pathProgressText, wrapupLessonStat
} = useCockpitStages({
  currentStage, bindings, stageStatus, stageResults,
  isTerminal, isFailedTerminal, isInterruptedTerminal, hasWrapup, lessonInterrupted, isPaused,
  goalConversationMessages, pathStatusPath, pathMilestonesView, learnLessons
})

/** 总结步点的内容轴：0 份=未进入、1..N-1=进行中、N/N=已完成。
    2026-11-30 用户走查：格内已写「已出总结 3/7 课」，右上角却还挂「待进入」。 */
const wrapupProgressState = computed<'none' | 'partial' | 'done'>(() => {
  const { done, total } = wrapupLessonStat.value
  if (!total) return 'none'
  if (done >= total) return 'done'
  return done > 0 ? 'partial' : 'none'
})

/* ===== 原型 renderSessionDetail 骨架数据：hero / 教学闭环 / 阶段推进 / 回合记录 / 知识状态更新 =====
   原则是真数据灌块：后端没有的字段（learner 名、Token、耗时、解答分、阶段回合数）宁缺勿造。 */

/* hero 副文（原型「学习者 · skill · 开始于时间」对齐真实字段，缺源的段不渲染）：
   学习者名 = 虚拟会话 profile.userName；skill = 真实会话 teaching.subject；开始于 = startTime / createdAt；
   主标题被路径名占用后（2026-10-31 外部评审 P1-1），最近一节课的主题下放副文，单课身份不丢。
   2026-10-31 二轮评审 P2：路径会话里 teaching.subject 就是路径名，与主标题同串——删掉这半句
   （面包屑 + h1 已写两遍，副文不再重复），保留「当前课：…」与开始时间。 */
const heroSub = computed(() => {
  const segments: string[] = []
  /* 2026-12-04：合成卡的账号名是「想搞懂科学哲学主线」这类诉求句，直接印会把故事名
     填进学习者位置（用户走查的「学习者 系统梳理科学哲学主线」）。与卡墙同源派生人名。 */
  const learnerName = personaDisplayName(firstText(
    String(asRecord(session.value?.profile).userName || ''),
    learner.value?.name || ''
  ))
  if (learnerName) segments.push(`学习者 ${learnerName}`)
  const subject = firstText(String(asRecord(session.value?.teaching).subject || ''))
  if (subject && !(heroUsesPathTitle.value && subject === pathDetailTitle.value)) segments.push(subject)
  const startedRaw = chainStartedAt.value
  const started = startedRaw ? formatTime(startedRaw) : ''
  if (started) segments.push(`开始于 ${started}`)
  return segments.join(' · ')
})

/** 全链路起点（2026-11-30 口径修正）：页头「开始于」此前读 teaching.startTime，
    于是目标对话 00:47 开始、路径 00:50 生成，页头却写 01:05（第 1 节课开课时间）。
    按目标消息 → 路径创建 → 课堂开课 → 会话创建取最早时刻，缺哪段跳哪段。 */
const chainStartedAt = computed(() => {
  const candidates = [
    ...goalConversationMessages.value.map((m) => m.at || ''),
    ...timelineEntries.value.filter((t) => t.kind === 'goal').map((t) => t.time),
    firstText(String(pathStatusPath.value.createdAt || '')),
    firstText(String(asRecord(session.value?.teaching).startTime || '')),
    firstText(String(session.value?.createdAt || '')),
  ]
  let earliest = 0
  for (const raw of candidates) {
    if (!raw) continue
    const ms = new Date(raw).getTime()
    if (Number.isFinite(ms) && (!earliest || ms < earliest)) earliest = ms
  }
  return earliest ? new Date(earliest).toISOString() : ''
})

/* hero 主标题：路径会话 = 学习路径名（2026-10-31 外部评审 P1-1「张冠李戴」：路径详情/目标阶段页
   的 h1 挂着最近一节单课的课名，真正的路径名缩在 12px 灰色副行——主位还给路径名，单课主题下放副文）；
   非路径会话仍用会话主题（2026-10-04 全站评审 P2-7：人类可读主题升 24px/700 主位）；都缺回退 shortId */
/* 2026-11-09 头部降噪：hero 那枚「当前阶段」徽章连同它的两条支撑逻辑一起撤了
   （displayStage 的归一 + hasPathEvidenceCockpit 的判据）。当前阶段现在只由 stepper 的
   高亮瓦片表达；「状态机推到 teaching 但路径本体没生成」这种情形由瓦片自己的
   stepState/stepMeta 呈现（未生成就是「待进入」），不需要第二条口径。 */
const heroUsesPathTitle = computed(() => {
  if (!hasPath.value || !pathGeneratedOrReady.value) return false
  const pathTitle = pathDetailTitle.value
  return !!pathTitle && pathTitle !== '学习路径'
})
const heroTitle = computed(() => {
  if (heroUsesPathTitle.value) return pathDetailTitle.value
  const topic = firstText(String(asRecord(session.value?.teaching).topic || ''))
  if (topic) return topic
  /* 2026-10-31 三轮评审 P1：路径未生成的目标阶段，原回退 shortId 把截断 UUID
     （...84e-41ce636c170a）顶成 H1 大标题。回退链改：故事名 → 学习者名，UUID 仅最后兜底 */
  const storyTitle = firstText(String(asRecord(session.value?.storyContext).title || ''))
  if (storyTitle) return storyTitle
  /* 2026-11-11 走查：真实目标对话载荷把学习者放在 `learner.name`（后端从 users 关系投影），
     不读 profile.userName，导致有学习者名仍回退成 `…42461936_1jslt7n`。两处都认，
     H1 永远是「谁的目标对话」，不再把截断 ID 当标题。 */
  const learnerName = firstText(
    String(asRecord(session.value?.profile).userName || ''),
    learner.value?.name || ''
  )
  if (learnerName) return `${learnerName}的目标对话`
  return shortId.value
})

/** hero 头像字母（2026-11-01 外部评审 P2）：原先是写死的 `avatar="S"`——换学员、换路径
 *  都还是 S，被读成 Session/Stage 的硬编码残留。改为取学习者名首字，无名时取真路径名/
 *  story 名首字；`buildPathDetailTitle` 的泛型兜底「学习路径」不是身份（谁都会变成「学」），
 *  与 S 是同一类问题，故显式排除。本页是课堂域，都没有才兜底「课」。 */
const heroAvatar = computed(() => {
  const learnerName = firstText(
    String(asRecord(session.value?.profile).userName || ''),
    learner.value?.name || ''
  )
  if (learnerName) return learnerName.slice(0, 1)
  const pathTitle = firstText(pathDetailTitle.value || '')
  if (pathTitle && pathTitle !== '学习路径') return pathTitle.slice(0, 1)
  const storyTitle = firstText(String(asRecord(session.value?.storyContext).title || ''))
  if (storyTitle && storyTitle !== '学习路径') return storyTitle.slice(0, 1)
  return '课'
})

/* 面包屑同源穿帮（2026-10-31 三轮评审 P1；四轮评审 R3 自愈化）：H1 已回退到故事名，
   面包屑仍可能挂着 openSubPage 带入的裸会话 id。监听 [heroTitle, subPage] 元组——
   不管是载荷晚到、还是 stage 深链让宿主重建 subPage（覆盖掉已写的 label），
   只要当前标签还是裸 id 就用 hero 真名补写；已有可读名（泛型/路径/真名）不抢。 */
watch([heroTitle, subPage], ([title, sp]) => {
  if (!title || title === shortId.value || !sp || sp.id !== sessionId.value) return
  if (sp.label && sp.label !== sp.id) return
  setSubPageLabel(title)
}, { immediate: true })

/* 课堂面包屑（2026-11-11）：从学习者详情进入的课堂，第三段用课堂主题（teaching.topic），
   不再回写路径名——原行为让顶栏读成「用户账号 / 路径名」，看不出是哪节课。
   只在有学习者来源（subPage.from）的真实课堂里生效；路径列表 / 目标对话等入口
   保持原有的路径名回写（那些入口的上级不是学习者，路径名才是正确对象）。
   可覆盖的既有标签：空 / 裸 id / 泛型兜底 / 路径名（路径回写可能早于或晚于载荷）。

   2026-12-05 修复（走查：左栏选中第 3 课，面包屑还停在入口时的第 5 课）：
   原先恒取 `session.value.teaching.topic`——那是**最新那节课**的主题，不跟随左侧切课。
   运营在课表里点来点去，顶上却一直是进来时那一节，容易看串。
   现在优先取当前查看课的主题（teachingDetail.topic），拿不到才退回会话级最新课。 */
const classroomCrumbTitle = computed(() => {
  if (!isRealMode.value || realKind.value !== 'teaching') return ''
  if (!subPage.value?.from) return ''
  const viewed = firstText(String(asRecord(teachingDetail.value).topic || ''))
  if (viewed) return viewed
  return firstText(String(asRecord(session.value?.teaching).topic || ''))
})
/* 可覆盖判据（2026-12-05 补：切课要能改写）。
   原白名单只认「空 / 裸 id / 几枚泛型名 / 路径名」，于是**第一次**写入课堂主题之后就锁死了：
   运营在左侧切到第 3 课，面包屑仍停在第 5 课（那个主题不在白名单里，被判「不许覆盖」）。
   现在只保留一条排除：**路径名不被课堂主题顶掉**（从路径列表进来时，面包屑该是路径名）。
   其余名字一律允许跟着当前查看的课改写。 */
watch([classroomCrumbTitle, subPage], ([title, sp]) => {
  if (!title || !sp || sp.id !== sessionId.value || sp.label === title) return
  const pathTitle = firstText(pathDetailTitle.value || '')
  /* 路径名不被课堂主题顶掉：从路径列表进来时面包屑该是路径名。
     除此之外的名字（空 / 裸 id / 泛型占位 / 上一个课堂主题）都允许跟着当前课改写。 */
  if (!!pathTitle && sp.label === pathTitle) return
  setSubPageLabel(title)
}, { immediate: true })

/* 状态 pill：生命周期合成态（与原顶栏徽章同源）→ mk-badge 档位。
   真实会话载荷没有顶层 status（只有 runtime.status），为不再误报「已创建」，先取顶层 status，缺源回退 runtime。
   暂停优先（2026-10-06 审核 #48）：pause API / 自动驾驶停止后原始 status 仍是 running，
   若被顶层 status 抢先生效，hero pill 与卡 meta 会显示「进行中」，与顶栏琥珀「需关注」矛盾。 */
const heroLifecycleState = computed(() => {
  if (!session.value) return ''
  if (isPaused.value) return 'paused'
  /* 2026-12-10 启停走查：辅助模式没有 teaching.paused，暂停落在 autopilot.status=stopped。
     此前这里让顶层 status=running 抢先生效，hero 写「进行中」、右栏写「已停止自动驾驶」，
     同一屏两种状态。终态优先，未终态且驱动已停才判暂停。 */
  if (!isTerminal.value && autopilot.value.status === 'stopped') return 'paused'
  /* 启动窗口（2026-12-10 启停走查）：start 只写 autopilot=running，会话 status 要等首轮
     写回才变 running；在此之前 hero 若照读 created，顶栏「自动驾驶 · 0 步」旁就挂着「已创建」。 */
  if (!isTerminal.value && autopilotRunning.value && normalized(session.value?.status) === 'created') return 'running'
  return normalized(session.value?.status) || terminalStatus.value || runLifecycleState.value
})
/* 状态 pill 的主语必须与 H1 同一个对象（2026-11-02 P0-3）：真实控制台里 H1 已换成路径名
   （heroUsesPathTitle），徽章却仍报目标对话/课堂会话的 status——目标对话完成后会话 status=completed，
   而它生成的路径仍在学，同一枚绿「已完成」被读成路径学完了。路径状态未知时回落会话生命周期；
   虚拟控制台保留运行态徽章（页面的可操作对象是整个虚拟运行，不由本规则改写）。 */
const heroUsesPathStatus = computed(() =>
  isRealMode.value && heroUsesPathTitle.value && !!pathLifecycleStatus.value
)
const heroUsesLessonStatus = computed(() =>
  isRealMode.value && !heroUsesPathStatus.value && !!lessonLifecycleStatus.value
)
const heroStatusText = computed(() => {
  if (!session.value) return '加载中'
  /* 黑盒：hero pill 与标题/右栏/阶段格同词（2026-12-04），否则「启动中」与「已创建」并排出现 */
  if (isBlackbox.value) return blackboxStatusWord.value
  if (heroUsesPathStatus.value) return PATH_STATUS_TEXT[pathLifecycleStatus.value] || statusText(pathLifecycleStatus.value)
  if (heroUsesLessonStatus.value) return statusText(lessonLifecycleStatus.value) || lessonLifecycleStatus.value
  return statusText(heroLifecycleState.value) || statusText(runLifecycleState.value) || '—'
})
const heroStatusTone = computed(() => {
  if (!session.value) return 'muted'
  if (isBlackbox.value) {
    // 2026-12-05：跑着是常态，同样不用绿实心块；只有中断才上红
    if (autopilotRunning.value) return 'muted'
    if (autopilotQueued.value || autopilotStopping.value) return 'warn'
    if (isInterruptedTerminal.value) return 'bad'
    if (terminalStatus.value === 'completed') return 'muted'
    if (isPaused.value) return 'warn'
    return 'muted'
  }
  // 路径域徽章映射给的是完整类名（mk-badge--ok），本页 pill 只拼后缀 → 去掉前缀
  if (heroUsesPathStatus.value) {
    return (PATH_STATUS_BADGE[pathLifecycleStatus.value] || 'mk-badge--muted').replace('mk-badge--', '')
  }
  // 课堂档位走教学会话状态单源：timeout / finalization_failed 是 bad（旧 switch 会把它们落到蓝「info」）
  if (heroUsesLessonStatus.value) {
    return sessionStatusBadgeCls(lessonLifecycleStatus.value).replace('mk-badge--', '')
  }
  /* 2026-12-05 Quiet UI：状态标只区分「正常 / 有问题」。
     completed 是**常态**，不该举一枚亮绿实心块——一个复盘页 90% 的会话都是 completed，
     那枚绿标不传递任何信息，只把视线从内容上拉走。改中性。
     只有 failed 保留红色警示（真异常）；paused / created 保留琥珀（需要人插手）。
     abandoned 本就中性；进行中（default）也不该是蓝实心块，同样中性。 */
  switch (heroLifecycleState.value) {
    case 'completed': return 'muted'
    case 'failed': return 'bad'
    case 'abandoned': return 'muted'
    case 'paused':
    case 'created': return 'warn'
    default: return 'muted'
  }
})

/* 阶段推进 stepper 三态（done/active/idle 由真实阶段状态机推导）与 meta 文案 */
/** 当前所处阶段（未终态时一律算「进行中」，即便 stageDone 已成立） */
function isCurrentStage(st: StageKey): boolean {
  return !isTerminal.value && stageFlow.indexOf(st) === effectiveStageIndex.value
}
/* 「已推进」≠「已学完」：当前阶段原先只要 stageDone 成立就照打对勾，于是一整排四个绿色
   对勾与同排的「任务 1/13」「已开始 2/13 课」读成同一件事（2026-11-02 评审 R41/R59）。
   当前阶段永远用序号 + 描边表示，对勾只留给真的走过的阶段。 */
function stepState(st: StageKey): 'done' | 'active' | 'idle' {
  if (isCurrentStage(st)) return 'active'
  /* 总结格按「已出总结课次」推进：出了一部分就是进行中；全部出完才是已完成。 */
  if (st === 'wrapup' && wrapupProgressState.value === 'partial') return 'active'
  if (st === 'wrapup' && wrapupProgressState.value === 'done') return 'done'
  /* 2026-11-30 口径收紧：只有全部课程学完，学习 / 总结两格才打绿勾。
     课堂收尾、已出总结、0/N 课都只是阶段指针走完，内容轴没学完就保持进行态；
     已终态但未学完全部课程时由 stepStatusLabel 写成「中断」。 */
  const contentIncomplete = (st === 'learning' || st === 'wrapup') && lessonContentPending.value
  if (contentIncomplete && (stageDone(st) || stageActive(st))) return 'active'
  if (stageDone(st)) return 'done'
  if (stageActive(st)) return 'active'
  return 'idle'
}
/* 阶段 Tab 的前缀标记（2026-12-05 一体式步进 Tab；2026-12-14 改图形）：
   已完成 = Lucide Check、进行中 = 实心圆点、未进入 = 空心圆点。
   三种标记都读 stepState（与颜色同一判据），所以图形与下划线不会互相矛盾。 */
/** 当前业务进度的文字徽标（2026-11-30）：与「正在查看的 Tab」分离，
    蓝色边框/底色只表达 activeTab，进度状态只在格内这枚小徽标里说。 */
function stepStatusLabel(st: StageKey): string {
  /* 黑盒：阶段格与标题同词（2026-12-04）。黑盒不渲染阶段正文，四格只是流程刻度，
     写「进行中/中断」会与标题的「启动中/已中断」打架。 */
  if (isBlackbox.value) {
    if (stageDone(st)) return '已完成'
    if (stageActive(st) || isCurrentStage(st)) return blackboxStatusWord.value
    return '待进入'
  }
  if (isCurrentStage(st) && isPaused.value) return '已暂停'
  /* 目标对话入口的页面会话可能已是 completed，但课堂/路径仍在学：总结出了一部分就是进行中。
     只有课堂确实中断（timeout/失败等）时才让下面的「中断」分支接管。 */
  if (st === 'wrapup' && wrapupProgressState.value === 'partial' && !isPaused.value && (!isTerminal.value || !lessonInterrupted.value)) return '进行中'
  if (st === 'wrapup' && wrapupProgressState.value === 'done') return '已完成'
  const contentIncomplete = (st === 'learning' || st === 'wrapup') && lessonContentPending.value
  if (stageDone(st)) {
    if (contentIncomplete) return lessonInterrupted.value ? '中断' : isPaused.value ? '已暂停' : '进行中'
    return '已完成'
  }
  if (stageActive(st)) return isTerminal.value ? '中断' : isPaused.value ? '已暂停' : '进行中'
  return '待进入'
}
/* stepStatusTone 随一体式 Tab 重构退役（2026-12-05）：状态不再用彩色胶囊表达，
   改由 stepMark 的 ✓/●/○ 承担；颜色只需区分「已走过 / 正在走 / 没走」三档，
   那三档写死在 .cp-steptab--{done,active,idle} 的 CSS 里，不需要运行时算 tone。 */
/** Tab 上的读数（每阶段一个不重影的数字，口径见 cockpitStages.ts#stageProgress）。 */
function stepMeta(st: StageKey) {
  return stageProgress(st) || ''
}
/** 读数分两段渲染（2026-12-11）：异常前缀单独给语义色，数字保持弱化。 */
function stepMetaParts(st: StageKey) {
  return stageProgressParts(st)
}
/** 阶段瓦片的悬停说明（2026-11-11）：1280 宽下阶段名/读数可能被省略号截断，
 *  瓦片本身必须能悬停读全；黑盒下同时说明为何不可切换。 */
function stepTileTitle(st: StageKey) {
  const status = stepStatusLabel(st)
  const metric = stepMeta(st)
  const body = `${stageLabel(st)} · ${status}${metric ? ` · ${metric}` : ''}`
  if (isBlackbox.value && !isTerminal.value) return `黑盒模式下阶段不可手动切换（${body}）`
  return `查看「${stageLabel(st)}」阶段 · ${body}。阶段完成＝全部课程学完（课堂已收尾或已出总结）`
}
/* 2026-11-04：页头「路径 任务 x/y」徽章与「阶段推进」Path 瓦片副标同源同串，
   同屏出现两次（评审「同屏重复」）。Path 瓦片已常驻该串时页头不再复述一遍。 */
const pathProgressRepeatedInStepper = computed(() =>
  !!pathProgressText.value && stepMeta('path') === pathProgressText.value
)
/* 回合记录行：Goal → 课堂按序合并的真实消息（conversationMessages 只留 role/content，这里连带时间一起取） */
interface TurnRow { key: string; index: number; type: string; tone: string; content: string; time: string }
const turnRows = computed<TurnRow[]>(() => {
  const rows: TurnRow[] = []
  const read = (value: unknown): Array<Record<string, unknown>> =>
    Array.isArray(value)
      ? value.map(asRecord).filter((m) => firstText(m.content, m.text, m.message))
      : []
  const push = (list: Array<Record<string, unknown>>, phase: 'goal' | 'learn') => {
    list.forEach((m, i) => {
      const role = ['assistant', 'teacher', 'ai'].includes(normalized(m.role)) ? 'assistant' : 'user'
      const time = firstText(m.time, m.timestamp, m.createdAt)
      rows.push({
        key: `${phase}-${i}`,
        index: rows.length + 1,
        type: role === 'assistant' ? (phase === 'goal' ? '目标助手' : '教师') : (isRealMode.value ? '学习者' : '虚拟学习者'),
        tone: role === 'assistant' ? 'mk-badge--info' : 'mk-badge--muted',
        content: firstText(m.content, m.text, m.message),
        time: time ? formatTime(time) : '—'
      })
    })
  }
  // 通道选择（2026-10-11 走查）：真实会话页只放**本会话**的转录 —— kind=teaching 是课堂会话，
  // 它的 Goal 段是后端按 learningPathId 反查到的「该学习者最近一次目标对话」（另一个对象，
  // 同页 Goal 页签已在展示），拼进来会让课堂页上半屏讲这节课、下半屏复述几天前的目标对话。
  // 虚拟会话一个会话就是完整旅程（Goal→Path→Learn→Wrapup），保持 Goal + 课堂按序合并。
  if (!isRealMode.value || realKind.value === 'goal') push(read(asRecord(conversations.value.goal).messages), 'goal')
  if (!isRealMode.value || realKind.value === 'teaching') push(read(asRecord(conversations.value.learning).messages), 'learn')
  return rows
})

/* Goal 页签去重（2026-10-31 三轮评审 P1）：Goal 页签上方「目标对话」气泡卡已全文渲染
   目标段消息，回合记录表再逐字复读一遍且时间列全是「—」，页面高度膨胀一倍。
   此页签下本表只补课堂段（没有课堂行就整卡不渲染）；其余页签维持合并旅程表。
   （原 turnMeta/turnMetaTitle 卡头口径随本轮改版并入下方 meta 行，已删除） */
const turnRowsShown = computed(() =>
  activeTab.value === 'goal' ? turnRows.value.filter((r) => r.key.startsWith('learn-')) : turnRows.value
)
const turnRowsHaveTime = computed(() => turnRowsShown.value.some((r) => r.time !== '—'))

/* 知识状态更新（真实掌握度）：真实会话 = teaching.knowledgeState（后端 knowledgePointStates）；
   虚拟会话 = 当前课课时总结 knowledgeItems。无数据整卡不渲染，不硬造 ±Δ（后端无增量字段） */
const realTeachingBlock = computed(() => asRecord(isRealMode.value ? session.value?.teaching : null))

/* 评估与控制态（2026-11-24 运营可见性）：后端 wrapupView 已透出 evaluation/controlState/
   shadowDeterministic，但本页此前只渲染 summary 文本。运营排查「这节课判了什么档、池化后
   落了什么值、下一节为什么被压到 recover」时，必须能在同一页看到这条链路，而不是只看负荷行。 */
const TIER_ZH: Record<string, string> = { low: '低', mid: '中', high: '高' }
const PACING_ZH: Record<string, string> = { recover: '降压恢复', steady: '按序推进', push: '放开推进' }
const LEVEL_ZH: Record<string, string> = { low: '低', medium: '中', high: '高' }
/* 会话评估/长期状态/影子统计在后端存在 0–10 与 0–100 两套刻度；
   页面上统一成 0–100 整数，避免 25 / 18 与 0.8 同屏被读成算错。 */
const metric100 = (v: unknown): number | null => {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null
  return Math.round(Math.abs(v) <= 10 ? v * 10 : v)
}
const signedMetric100 = (v: unknown): number | null => {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null
  return Math.round(Math.abs(v) <= 10 ? v * 10 : v)
}
const SESSION_METRICS = [
  ['sessionLss', '学习压力'],
  ['sessionKtl', '知识获得'],
  ['sessionLf', '学习疲劳'],
] as const
interface WrapupMetricCard {
  key: string
  label: string
  value: string
  tier: string
  note: string
}
/* 四格核心指标（2026-11-30）：把「本节评估」和「数字对比」合并成一张卡。
   主值放大加粗，档位紧跟标签；统计值与偏差降成浅灰副行——同一组数字只说一遍。 */
const wrapupMetricCards = computed<WrapupMetricCard[]>(() => {
  const w = wrapupObject.value
  const ev = asRecord(w.evaluation)
  const tiers = asRecord(ev.tiers)
  const st = asRecord(w.stateUpdate)
  const det = asRecord(asRecord(w.shadowDeterministic).deterministic)
  const delta = asRecord(asRecord(w.shadowDeterministic).delta)
  const cards: WrapupMetricCard[] = []
  const absDelta = (key: string): number | null => {
    const raw = delta[key]
    if (typeof raw !== 'number' || !Number.isFinite(raw)) return null
    return Math.round(Math.abs(raw) <= 10 ? Math.abs(raw) * 10 : Math.abs(raw))
  }
  for (const [key, label] of SESSION_METRICS) {
    const shadowKey = key.replace(/^session/, '').toLowerCase()
    const evalValue = metric100(ev[key])
    // 旧会话没有 evaluation 时回落 stateUpdate，保证「落库值」仍可见。
    const value = evalValue ?? metric100(st[shadowKey])
    if (value === null) continue
    const stat = metric100(det[shadowKey])
    const deviation = absDelta(shadowKey)
    const tier = evalValue !== null ? TIER_ZH[String(tiers[key] || '')] || '' : ''
    cards.push({
      key,
      label,
      value: String(value),
      tier,
      note: [
        stat !== null ? `统计 ${stat}` : '',
        deviation !== null ? `偏差 ${deviation}` : '',
      ].filter(Boolean).join(' · '),
    })
  }
  // 第四格：状态平衡 + 置信度 / 硬事件。没有这三个字段时第四格不硬造。
  const lsb = signedMetric100(st.lsb)
  const conf = typeof ev.confidence === 'number' && Number.isFinite(ev.confidence)
    ? Math.round(ev.confidence * 100)
    : null
  const hard = asRecord(det.hardSignals)
  const independent = typeof hard.independentPasses === 'number'
    && typeof hard.checkpointSamples === 'number'
    && hard.checkpointSamples > 0
    ? `${hard.independentPasses}/${hard.checkpointSamples}`
    : ''
  if (lsb !== null || conf !== null) {
    cards.push({
      key: 'lsb',
      label: '状态平衡',
      value: lsb !== null ? String(lsb) : '—',
      tier: '',
      note: [
        conf !== null ? `置信度 ${conf}%` : '',
        independent ? `独立作答 ${independent}` : '',
      ].filter(Boolean).join(' · '),
    })
  }
  return cards
})
/* 控制态压成单行横向键值：5 项均匀排开，不再用解释句占第二行。 */
const wrapupControlItems = computed<Array<{ label: string; value: string }>>(() => {
  const cs = asRecord(wrapupObject.value.controlState)
  if (!Object.keys(cs).length) return []
  return [
    cs.paceMode ? { label: '节奏', value: PACING_ZH[String(cs.paceMode)] || String(cs.paceMode) } : null,
    cs.challengeLevelCap ? { label: '难度', value: `≤${LEVEL_ZH[String(cs.challengeLevelCap)] || String(cs.challengeLevelCap)}` } : null,
    cs.conceptLoad ? { label: '概念', value: LEVEL_ZH[String(cs.conceptLoad)] || String(cs.conceptLoad) } : null,
    cs.checkpointNeed ? { label: '考测', value: LEVEL_ZH[String(cs.checkpointNeed)] || String(cs.checkpointNeed) } : null,
    cs.reviewPriority ? { label: '巩固', value: LEVEL_ZH[String(cs.reviewPriority)] || String(cs.reviewPriority) } : null,
  ].filter((item): item is { label: string; value: string } => item !== null)
})
/* 弃课锁是异常态，保留为一枚琥珀提示；正常态不显示。 */
const wrapupDistressText = computed(() => {
  const cs = asRecord(wrapupObject.value.controlState)
  const flags = asRecord(cs.controlFlags)
  if (flags.distressRecover !== true) return ''
  const at = firstText(flags.distressRecoverAt)
  return at ? `弃课锁生效 · ${formatTime(at)} 触发` : '弃课锁生效'
})
/** 选中课的总结正文：与评估/控制态同源，不再另读当前课堂详情。 */
const summaryLessonWrapup = computed(() => {
  const wrapup = wrapupObject.value
  return Object.keys(wrapup).length ? buildLessonWrapup({ wrapup }) : null
})
/* 「学习评估」原文是一句 `亮点：… 改进：…`；拆成两条独立行。
   结构化 strengths/improvements 只作字段缺失时的兜底——正常数据里两者是同一份
   评价的两种表示，同时渲染就是本节底部那块重复的「评估」。 */
const lessonEvaluationParts = computed(() => {
  const w = summaryLessonWrapup.value
  if (!w) return { good: '', improve: '', unlabeled: '' }
  const raw = String(w.learningEvaluation || '').trim()
  let good = ''
  let improve = ''
  let unlabeled = ''
  if (raw) {
    const goodMatch = raw.match(/(?:亮点|优势|优点)[：:]\s*([\s\S]*?)(?=(?:改进|不足|待改进|建议)[：:]|$)/)
    const improveMatch = raw.match(/(?:改进|不足|待改进)[：:]\s*([\s\S]*)$/)
    good = goodMatch?.[1]?.trim() || ''
    improve = improveMatch?.[1]?.trim() || ''
    if (!good && !improve) unlabeled = raw
  }
  const joinEvalItems = (items: string[]) =>
    items
      .map((s) => String(s || '').trim().replace(/[。；;]+$/, ''))
      .filter(Boolean)
      .join('；')
  if (!good && w.strengths.length) good = joinEvalItems(w.strengths)
  if (!improve && w.improvements.length) improve = joinEvalItems(w.improvements)
  // 结构化亮点/改进已能分段时，不再额外渲染未分段的原文，避免同一评价出现两遍。
  if (good || improve) unlabeled = ''
  return { good, improve, unlabeled }
})
const KNOWLEDGE_STATUS_TEXT: Record<string, string> = { mastered: '已掌握', learning: '学习中', review: '待复习', pending: '未开始' }
const knowledgeRows = computed<Array<{ name: string; value: string; statusLabel: string; statusTone: string; deltaText: string }>>(() => {
  /* 2026-11-30：优先读当前查看课的详情快照（teachingDetail.knowledgeState），
     让左侧课表切到哪节，底部知识状态就跟着哪节；详情未加载时回落到会话级当前课快照。 */
  const detailKnowledge = teachingDetail.value?.knowledgeState
  const raw = isRealMode.value
    ? (Array.isArray(detailKnowledge) && detailKnowledge.length ? detailKnowledge : realTeachingBlock.value.knowledgeState)
    : lessonWrapup.value?.knowledgeItems
  if (!Array.isArray(raw)) return []
  return raw.map(asRecord).map((item) => {
    const name = firstText(item.name)
    if (!name) return null
    // progress 缺失（null/undefined）不得经 Number(null)=0 误读为 0%，回退到状态词
    const progress = typeof item.progress === 'number' && Number.isFinite(item.progress) ? item.progress : null
    // 后端若带本课前后快照（previousProgress/beforeProgress），右栏直接给「72% → 95%」；
    // 当前投影尚无此字段时保持空串，只显示当前值，不臆造变化量。
    const beforeRaw = item.previousProgress ?? item.beforeProgress
    const before = typeof beforeRaw === 'number' && Number.isFinite(beforeRaw) ? beforeRaw : null
    const status = normalized(item.status)
    const statusLabel = KNOWLEDGE_STATUS_TEXT[status] || ''
    // 2026-10-11 走查：进度与状态是两维。原先「有 progress 就只显示百分比」，于是 100% + status=learning
    // 的知识点在页面上读成「已掌握」（本条会话 6 条全 100%，其中 2 条平台仍标学习中）。两维都要给。
    const value = progress !== null ? `${Math.round(progress)}%` : (statusLabel || '—')
    return {
      name,
      value,
      statusLabel: progress !== null ? statusLabel : '',
      statusTone: status === 'mastered' ? 'ok' : status === 'learning' ? 'info' : status === 'review' ? 'warn' : 'muted',
      deltaText: progress !== null && before !== null ? `${Math.round(before)}% → ${Math.round(progress)}%` : ''
    }
  }).filter((row): row is { name: string; value: string; statusLabel: string; statusTone: string; deltaText: string } => !!row)
})
/** 右栏阶段摘要：当前课所在里程碑（阶段号 / 已完成课数 / 总课数）。 */
const viewedStage = computed(() => {
  const lesson = viewedLesson.value
  if (!lesson) return null
  const group = lessonTree.value.find((g) => g.milestone === lesson.milestone)
  if (!group) return null
  const msIndex = pathMilestonesView.value.findIndex((m) => m.title === lesson.milestone)
  const stageNumber = msIndex >= 0 ? pathMilestonesView.value[msIndex].stageNumber : 1
  const total = group.lessons.length
  const done = group.doneCount
  return {
    stageNumber,
    title: group.milestone,
    done,
    total,
    pct: total ? Math.round((done / total) * 100) : 0,
  }
})
const knowledgeMasteredCount = computed(() => knowledgeRows.value.filter((row) => row.statusLabel === '已掌握').length)
/** 单课知识点的进度条色调：只有 mastered 给绿，学习中/待复习不再整条满格绿灯。 */
function knowledgeBarTone(status: string) {
  if (status === 'mastered') return 'ok'
  if (status === 'review') return 'warn'
  return 'info'
}
/** 知识点状态色阶（与学习页本课状态胶囊共用同一套 data-tone 软胶囊）。 */
function knowledgeStateTone(status: string) {
  if (status === 'mastered') return 'ok'
  if (status === 'review') return 'warn'
  if (status === 'learning') return 'info'
  return 'muted'
}
/* ===== 学习者资料（上传附件 + 联网采集入库，2026-10-11 走查）=====
   数据只在真实目标对话控制台载荷里（后端 materialSummaries 投影：列表级字段 + brief 理解摘要，正文不进载荷）。
   brief = Document Summary Index 的每资料摘要节点（docType/subject/audience/overview/coreConcepts/naturalDivisions/toc），
   goal 对话与 path 生成复用同一份 —— 这里呈现的就是那份「结果」。 */
interface RealMaterial {
  id: string
  name: string
  origin: 'upload' | 'web'
  originLabel: string
  sizeText: string
  subject: string
  overview: string
  concepts: string[]
  divisions: string[]
  docType: string
  tocCount: number
  hasBrief: boolean
  sourceUrl: string
  sourceHost: string
  timeText: string
  timeTitle: string
}
const realMaterials = computed<RealMaterial[]>(() => {
  if (!isRealMode.value) return []
  const raw = (session.value as Record<string, unknown> | null)?.materials
  if (!Array.isArray(raw)) return []
  return raw
    .map(asRecord)
    .map((m) => {
      const brief = asRecord(m.brief)
      const origin = normalized(m.origin) === 'web' ? ('web' as const) : ('upload' as const)
      const sourceUrl = firstText(m.sourceUrl)
      let sourceHost = ''
      if (sourceUrl) {
        try { sourceHost = new URL(sourceUrl).host } catch { sourceHost = sourceUrl.slice(0, 32) }
      }
      const chars = Number(m.charCount) || 0
      const stamp = origin === 'web' ? firstText(m.fetchedAt, m.createdAt) : firstText(m.createdAt)
      const concepts = Array.isArray(brief.coreConcepts) ? brief.coreConcepts.map((c) => String(c)).filter(Boolean).slice(0, 6) : []
      const divisions = Array.isArray(brief.naturalDivisions) ? brief.naturalDivisions.map((c) => String(c)).filter(Boolean).slice(0, 1) : []
      return {
        id: firstText(m.id) || firstText(m.name),
        name: firstText(m.name) || '未命名资料',
        origin,
        originLabel: origin === 'web' ? '联网采集' : '学习者上传',
        sizeText: `${chars.toLocaleString('zh-CN')} 字`,
        subject: firstText(brief.subject),
        overview: firstText(brief.overview),
        concepts,
        divisions,
        docType: firstText(brief.docType),
        tocCount: Number(brief.tocCount) || 0,
        hasBrief: !!Object.keys(brief).length,
        sourceUrl,
        sourceHost,
        timeText: stamp ? formatTime(stamp) : '—',
        timeTitle: origin === 'web' ? '联网采集入库时间' : '上传时间'
      }
    })
    .filter((m) => !!m.name)
})
/**
 * 折叠项 summary 右侧的计数（2026-12-05 随资料搬进右栏）。
 * 只报「几份」；有资料没生成理解摘要时补一句，免得展开后才发现是空壳。
 */
const materialMetaText = computed(() => {
  const list = realMaterials.value
  if (!list.length) return ''
  const withBrief = list.filter((m) => m.hasBrief).length
  return withBrief === list.length ? `${list.length} 份` : `${list.length} 份 · ${withBrief} 份有摘要`
})

/* ===== 资料全文弹层（2026-10-12 走查「只能看到简介吗」）：控制台列表载荷刻意不含正文
   （单份可达 10 万字），全文点开才取。last-wins 守卫：点开另一份后旧响应不回填。 ===== */
const materialView = ref<{
  id: string
  name: string
  sizeText: string
  sectionTitle: string
  drawer: boolean
  loading: boolean
  error: string
  markdown: string
  truncated: boolean
} | null>(null)
const materialMaskRef = ref<HTMLElement | null>(null)
const materialPanelRef = ref<HTMLElement | null>(null)
function closeMaterialView() {
  materialView.value = null
}
async function openMaterialView(
  m: { id: string; name: string; sizeText?: string },
  opts: { drawer?: boolean; sectionTitle?: string | null } = {}
) {
  const sid = sessionId.value
  if (!sid) return
  materialView.value = {
    id: m.id,
    name: m.name,
    sizeText: m.sizeText || '',
    sectionTitle: opts.sectionTitle || '',
    drawer: opts.drawer === true,
    loading: true,
    error: '',
    markdown: '',
    truncated: false
  }
  try {
    const res = await adminVirtualLearnersApi.getRealSessionMaterial(sid, m.id)
    if (materialView.value?.id !== m.id) return
    const payload = asRecord((res.data as Record<string, unknown>)?.data)
    materialView.value.markdown = typeof payload.markdown === 'string' ? payload.markdown : ''
    materialView.value.truncated = payload.truncated === true
    materialView.value.loading = false
  } catch {
    if (materialView.value?.id !== m.id) return
    materialView.value.loading = false
    materialView.value.error = '资料全文读取失败'
  }
}
function retryMaterialView() {
  const view = materialView.value
  if (!view) return
  void openMaterialView(
    { id: view.id, name: view.name, sizeText: view.sizeText },
    { drawer: view.drawer, sectionTitle: view.sectionTitle }
  )
}
/** 路径页资料/引用 → 右侧抽屉预览；资料 id 交给既有全文接口，不再单独维护一份取数。 */
function openPathMaterial(payload: { id: string; name: string; sectionTitle?: string | null }) {
  if (!payload.id) return
  void openMaterialView(
    { id: payload.id, name: payload.name, sizeText: '' },
    { drawer: true, sectionTitle: payload.sectionTitle || '' }
  )
}
/* 开合行为四件套：Esc/遮罩/焦点陷阱/滚动锁（同 PathJourneyPanel 任务弹层） */
useOverlay(computed(() => !!materialView.value), materialPanelRef)
useMaskClose(materialMaskRef, closeMaterialView)
useEscape(() => !!materialView.value, closeMaterialView)

/** 总结页的「打开这节课」：打开的是总结所属的那条课堂，而不是当前转录。
    两者在「完成后再重开一次」的数据里会分叉（前者有 wrapup，后者可能是空会话）。 */
function openWrapupLesson(lesson: LearnLesson) {
  const targetId = lessonSummarySessionId(lesson)
  if (!targetId) return
  const currentTeachingId = firstText(bindings.value.teachingSessionId)
  if (targetId === currentTeachingId) {
    showCurrentTeaching()
  } else {
    showArchivedTeaching(targetId)
  }
}
/** 总结页课程切换：选中哪节就取哪节的评估与总结（不复用 Learn 的手风琴）。 */
function selectWrapupLesson(lesson: LearnLesson) {
  wrapupSelectionTouched.value = true
  selectedWrapupTaskId.value = lesson.taskId
  openWrapupLesson(lesson)
}
/** 右栏「查看本课总结」：把当前课带到总结页签，并预选为该课。 */
function openViewedLessonWrapup() {
  const lesson = viewedLesson.value
  if (!lesson || !lesson.hasSummary) return
  selectWrapupLesson(lesson)
  selectStageTab('wrapup')
}
/* 首次进入总结页 / 课程列表到位：默认选本次查看的课堂对应的那节课；该课没有总结
   （例如正在上、或历史未回填）时，退回最新一节有总结的课。之前一律取列表末条——
   从「教学会话」某一行点「查看课后总结」会跳到路径最后一节课，看着像串课。 */
watch(
  [activeTab, wrapupLessonRows, () => firstText(bindings.value.currentTaskId)],
  ([tab, rows]) => {
    if (tab !== 'wrapup' || !rows.length) return
    const currentTaskId = firstText(bindings.value.currentTaskId)
    const selected = wrapupSelectionTouched.value
      ? rows.find((l) => l.taskId === selectedWrapupTaskId.value)
      : rows.find((l) => l.taskId === currentTaskId)
    if (selected) {
      selectedWrapupTaskId.value = selected.taskId
      // 刷新会清空 teachingDetail；重新进入总结页时要把选中归档课的总结再取回来。
      if (displayedTeachingSessionId.value !== lessonSummarySessionId(selected)) {
        openWrapupLesson(selected)
      }
      return
    }
    const target = rows[rows.length - 1]
    selectedWrapupTaskId.value = target.taskId
    openWrapupLesson(target)
  },
  { immediate: true }
)

/** 会话状态简短标签（顶栏点 / hero pill / 卡 meta 同源；2026-10-06 审核 #48：
 *  暂停时三处都必须读到「已暂停」，不得只让顶栏点转琥珀而文字仍写「进行中」） */
/** 黑盒状态词单源（2026-12-04）：标题 / 01 目标格 / 右栏状态卡共用同一串，避免
    「已创建 + 进行中」「已放弃 + 中断」同屏两套词。口径：启动中 → 运行中 → 已暂停 → 已中断/已完成。 */
const blackboxStatusWord = computed(() => {
  if (autopilotRunning.value) return '运行中'
  if (autopilotQueued.value) return '启动中 · 排队中'
  if (autopilotStopping.value) return '正在暂停'
  if (isInterruptedTerminal.value) return '已中断'
  if (terminalStatus.value === 'completed') return '已完成'
  if (isPaused.value) return '已暂停'
  if (blackboxTraceCount.value > 0 || autopilot.value.status === 'stopped') return '已暂停'
  return '启动中'
})

const sessionStatusLabel = computed(() => {
  if (isRealMode.value) return '只读'
  if (isBlackbox.value) return blackboxStatusWord.value
  /* 与 hero 徽章、右栏状态卡同源（2026-12-10 启停走查）：暂停/终止后不再回读原始 status；
     否则「已暂停」的运行状态卡旁边还写「进行中」。 */
  if (runLifecycleState.value === 'paused') return '已暂停'
  if (autopilotRunning.value) return '自动驾驶'
  // 状态词一律走全局字典（单源）：running → 进行中，不再在页内另写一套同义词
  return statusText(String(session.value?.status ?? ''))
})
/* 数据加载 */
/** 日期模拟时钟（只读）：虚拟会话顶部显示"第 N 天"推进进度 */
const simClock = ref<{
  enabled: boolean
  baseDate: string
  dayIndex: number
  maxSimulatedDays: number
  autoAdvance: boolean
  courseWeekdays: number[]
  lessonsPerDay: number
} | null>(null)

async function loadSimClock(id: string) {
  try {
    const res = await adminVirtualLearnersApi.getVirtualSessionSimulationClock(id)
    if (sessionId.value !== id) return
    simClock.value = res.data?.data ?? res.data ?? null
  } catch {
    if (sessionId.value === id) simClock.value = null
  }
}

async function refresh() {
  const id = sessionId.value
  if (!id) return
  try {
    if (isRealMode.value) {
      const res = await adminVirtualLearnersApi.getRealSessionConsole(id)
      if (sessionId.value !== id) return
      session.value = res.data?.data ?? res.data ?? {}
      sessionLoadFailed.value = false
      clockTick.value = Date.now()
      const kind = String((session.value as Record<string, unknown>)?.kind || '')
      realKind.value = kind === 'goal' ? 'goal' : 'teaching'
      /* 刷新/深链：用载荷 learner 反查来源（有显式 from 时不动） */
      reconstructFromLearner(kind, id)
      /* 面包屑对象名（2026-10-24）：深链进来此前只有裸会话 id，看不出是课堂还是目标对话。
         2026-10-31 外部评审复检：这个泛型名抢在 pathDetailTitle / PathJourneyPanel 之前占位后，
         真标题（路径详情名）被 `!sp.label` 挡住再也写不进来，学习路径页深链座舱的面包屑
         停留在「学习路径 / 目标对话」。改为：泛型名只在真标题写入后仍缺位时兜底——
         立即写入会压制后续回写（两个回写点都只认「空名或泛型名」），故真标题写入点
         （pathDetailTitle watch / writeBreadcrumbLabel）同步放行这两个泛型名。 */
      if (!subPage.value?.label) setSubPageLabel(kind === 'goal' ? '目标对话' : '真实课堂')
      timelineEntries.value = Array.isArray((session.value as Record<string, unknown>)?.timeline)
        ? (session.value as { timeline: Array<{ time: string; kind: string; title: string; detail: string }> }).timeline
        : []
      pathStatus.value = null
      teachingDetail.value = null
      await loadLogs()
      return
    }
    const res = await adminVirtualLearnersApi.getVirtualSession(id)
    if (sessionId.value !== id) return
    session.value = res.data?.data ?? res.data ?? {}
    sessionLoadFailed.value = false
    clockTick.value = Date.now()
    const sr = (session.value?.stageResults || {}) as Record<string, unknown>
    const simCfg = (sr.simulationConfig || {}) as Record<string, unknown>
    const fb = String(simCfg.frictionBudget || '')
    if (['none', 'low', 'normal', 'high', 'stress_test'].includes(fb)) {
      frictionBudget.value = fb as typeof frictionBudget.value
    }
    // 实验/采样开关（2026-10-21）：与驱动脚本写的是同一组 simulationConfig 字段
    const arm = String(simCfg.experimentArm || '').toUpperCase()
    experimentArm.value = arm === 'A' || arm === 'B' ? arm : ''
    extensionProbe.value = simCfg.extensionProbe === true
    const adv = String(simCfg.advisoryResponse || '')
    advisoryResponse.value = ['keep', 'later', 'preview'].includes(adv) ? adv as typeof advisoryResponse.value : ''
    // 每课回合上限初始值：画像运行偏好（会话创建时写入 simulationConfig），驾驶舱可临时调
    const turnCap = Number(simCfg.turnCapPerLesson)
    if (Number.isFinite(turnCap) && turnCap >= 1 && turnCap <= 100) {
      learnAutoTurnCap.value = Math.round(turnCap)
    }
    const m = String(simCfg.model || '')
    simModel.value = m
    parseBlackbox()
    await Promise.all([
      loadLogs(),
      loadSimClock(id),
      isBlackbox.value ? Promise.resolve() : loadPathStatus(),
      isBlackbox.value ? Promise.resolve() : loadTeachingDetail()
    ])
  } catch (e) {
    if (sessionId.value !== id) return
    // 首载失败由主区整块错误态接管；已有旧数据时只 toast，避免同一次失败两套呈现
    if (!session.value) sessionLoadFailed.value = true
    else toast.error(`加载失败：${errMsg(e)}`)
  }
}

/** 证据类型词表（后端 learner_evidence.evidenceType 原文 → 中文；2026-10-06 审核 #51）。
 *  未命中映射的回落原文（不猜词），原枚举始终可在该行「原文」JSON 里查。 */
const EVIDENCE_TITLE_ZH: Record<string, string> = {
  'checkpoint:result': '检查点结果',
  'lesson:completed': '课时完成',
  'task:completed': '任务完成',
  'goal:understanding:updated': '目标理解更新',
  'review:completed': '复习完成',
  'review:warmup': '课内温故',
  'concept:merge:applied': '概念归并已执行',
  'learner:confusion:detected': '检测到困惑',
  /* 路径家族（2026-10-18）：此前缺这四条，日志主视觉位直接露 path:created 这种事件码。
     措辞按日志行（事件句）调，与后端人读 detail 配对读作「学习路径已创建 · 路径「X」」 */
  'path:created': '学习路径已创建',
  'path:generated': '路径生成完成',
  'path:adjusted': '路径已调整',
  'path:completed': '路径已完成',
  /* 其余生产真值（2026-10-18 按 learner_evidence 实际 evidenceType 计数补全）：
     不补这六条，日志主视觉位会继续露 session:outcome / checkpoint:attempt 这种事件码 */
  'session:outcome': '学习结果',
  'checkpoint:attempt': '检查点作答',
  'task:difficulty:adjustment': '难度调整',
  'session-knowledge-distilled': '知识点提炼',
  'dialogue-concepts-extracted': '对话概念抽取',
  'anchor:result': '锚点结果',
  'churn:risk': '流失风险'
}

async function loadLogs() {
  const id = sessionId.value
  if (!id) return
  try {
    if (isRealMode.value) {
      /* 2026-10-22 用户「日志和左侧会不会重复」：目标对话/课堂的逐条消息在左侧页签有全文，
         日志逐条再截断复读一遍没有增量信息。这里把「聊天消息」折叠成每阶段一条读数行，
         点按跳到对应页签；路径/证据与课堂里程碑类事件（总结已生成、课堂开始等）仍逐条列。
         判据用标题前缀而不是 kind：teaching 里既有聊天行也有「会话总结已生成」这种事件。 */
      const isChatMessage = (t: { kind?: string; title?: string }) =>
        (t.kind === 'goal' || t.kind === 'teaching') && /^(学习者|教师|目标助手|平台目标|Goal)/.test(String(t.title || ''))
      const chatTabOf = (kind?: string): 'goal' | 'learning' => (kind === 'goal' ? 'goal' : 'learning')
      const collapsed = new Set<'goal' | 'learning'>()
      // 稳定 id：下标 id 在时间线窗口滑动后错位（appendLogs 按 id 去重，旧 id 抢占新内容 → 丢行/串行），
      // 改用 时间+类型+标题/详情前缀 组合，内容不变则 id 稳定
      const items: Array<Record<string, unknown>> = []
      for (const t of timelineEntries.value) {
        if (isChatMessage(t)) {
          const tab = chatTabOf(t.kind)
          if (collapsed.has(tab)) continue
          collapsed.add(tab)
          /* 不给条数：日志数的是时间线里的消息片段，左侧页签数的是会话消息（且课堂只显示选中课），
             两个数字同屏会互相打架——这里只留「去哪看全文」。 */
          items.push({
            id: `chat-group|${tab}|${t.time || ''}`,
            createdAt: t.time || '',
            timestamp: t.time || '',
            phase: t.kind,
            /* 「查看全文」与同行右侧的「原文」是两件事（跳页签 / 展开 JSON），
               两个词在紧邻位置各说一半，读起来像同一个入口的两种叫法。
               跳转项写明跳的是什么全文（2026-11-02 评审 R65）。 */
            message: '在页签查看对话全文',
            jumpTab: tab
          })
          continue
        }
        /* 证据条目标题是后端 evidenceType 原文（如 checkpoint:result）：先过中文词表再展示，
           原枚举留在「原文」JSON 里（R5：主视觉位不直出内部标识；2026-10-06 审核 #51）。
           detail（后端正文摘要）此前只塞进 details.text 而 summaryText 优先吃顶层 message，
           合成行只剩标题——这里显式拼回正文，日志行才可读。 */
        const title = EVIDENCE_TITLE_ZH[String(t.title || '')] || String(t.title || '')
        const detail = String(t.detail || '').trim()
        /* 证据事件整包 payload（2026-10-18）：主行只读人读 detail，payload 放进「原文」，
           排查时展开仍能看到真实字段；无 payload 就不挂空的 details */
        let payload: unknown = null
        if (typeof t.raw === 'string' && t.raw) {
          try { payload = JSON.parse(t.raw) } catch { payload = t.raw }
        }
        items.push({
          id: `${t.time || ''}|${t.kind || ''}|${String(t.title || '').slice(0, 60)}|${String(t.detail || '').slice(0, 40)}`,
          createdAt: t.time || '',
          timestamp: t.time || '',
          phase: t.kind,
          message: detail ? `${title} · ${detail}` : title,
          details: detail || payload ? { ...(detail ? { text: detail } : {}), ...(payload ? { payload } : {}) } : undefined
        })
      }
      /* 真实模式的日志由 timeline 整体推导，不是增量流：先清空再落位，
         否则折叠行的条数变化（11 → 12 条）会和新 id 一起被追加成两行。 */
      resetLogs()
      appendLogs(items.slice(-LOG_WINDOW).map((l: Record<string, unknown>) => {
        const view = parseLogEntry(l)
        // 虚拟会话日志字段是 timestamp（非 createdAt）；兼容两者
        const stamp = String(l.timestamp || l.createdAt || '')
        return {
          id: String(l.id ?? ''),
          at: stamp,
          time: formatLogTime(stamp),
          text: view.text || view.phase,
          // 折叠行没有可排查的载荷：别挂一个只有合成字段的「原文」
          view: { ...view, phase: timelineKindLabel(String(l.phase)), ...(l.jumpTab ? { rawJson: '' } : {}) },
          jumpTab: l.jumpTab as 'goal' | 'learning' | undefined
        }
      }))
      logsFailed.value = false
      return
    }
    const res = await adminVirtualLearnersApi.getVirtualSessionLogs(id)
    if (sessionId.value !== id) return
    const body = res.data?.data ?? res.data ?? []
    let items = Array.isArray(body) ? body : body.logs || body.items || []
    // 回退：会话对象自带的 logs 字段
    if (!items.length && Array.isArray(session.value?.logs)) {
      items = session.value.logs as Record<string, unknown>[]
    }
    rawLogs.value = items
    appendLogs(items.slice(-LOG_WINDOW).map((l: Record<string, unknown>) => {
      const view = parseLogEntry(l)
      /* 阶段徽章中文化（2026-10-18）：虚拟日志 phase 是后端枚举（virtual-reply / goal-response…），
         此前主视觉位直接露英文；筛选项同源取自这里，所以筛选也一并变中文 */
      const phase = virtualLogPhaseZh(view.phase)
      const stamp = String(l.timestamp || l.createdAt || '')
      return {
        id: String(l.id ?? l.messageId ?? ''),
        at: stamp,
        time: formatLogTime(stamp),
        text: view.text || phase,
        view: { ...view, phase }
      }
    }))
    logsFailed.value = false
  } catch {
    // 失败保留旧日志，标记降级并给出重试入口（不把「无日志」误读为空）
    if (sessionId.value !== id) return
    logsFailed.value = true
  }
}

async function loadPathStatus() {
  const id = sessionId.value
  if (!id || isBlackbox.value || isRealMode.value) {
    pathStatus.value = null
    return
  }
  try {
    const res = await adminVirtualLearnersApi.getVirtualSessionPathStatus(id)
    if (sessionId.value !== id) return
    pathStatus.value = asRecord(res.data?.data ?? res.data)
    pathStatusFailed.value = false
  } catch {
    // 失败保留旧快照，标记降级（避免把「获取失败」误读成「Goal 未收敛 / 尚无 Path」）
    if (sessionId.value !== id) return
    pathStatusFailed.value = true
  }
}

async function loadTeachingDetail(teachingSessionId = selectedTeachingSessionId.value, options: { silent?: boolean } = {}) {
  const id = sessionId.value
  if (!id || isBlackbox.value) {
    teachingDetail.value = null
    return
  }

  const currentTeachingSessionId = firstText(bindings.value.teachingSessionId)
  const target = teachingSessionId || currentTeachingSessionId
  if (!target) {
    teachingDetail.value = null
    return
  }

  // 轮询走静默刷新：不闪「正在读取」占位，避免页面高度变化导致滚动跳动。
  if (!options.silent) teachingDetailLoading.value = true
  try {
    if (isRealMode.value) {
      /* 真实单课数据走会话控制台端点（教学控制台本体就是它，天然按课堂会话服务），
         归一成 teachingDetail 形状（id / messages / wrapup）供同一套消费方渲染。
         旧判例「teaching-detail 端点仅服务虚拟会话，真实单课总结结构性不可达」（FN4）
         自真实控制台端点上线后已过时——真实课堂的就地切换与单课总结由此解锁（2026-10-12 走查）。
         缓存只喂归档课：当前课的转录还在长（轮询每拍静默刷新），缓存会把它冻住。 */
      const isCurrentLesson = target === firstText(bindings.value.teachingSessionId)
      const cached = isCurrentLesson ? undefined : realLessonCache.get(target)
      if (cached) {
        teachingDetail.value = cached
        teachingDetailFailed.value = false
        return
      }
      const res = await adminVirtualLearnersApi.getRealSessionConsole(target)
      if (sessionId.value !== id) return
      const payload = asRecord(res.data?.data ?? res.data)
      const teaching = asRecord(payload.teaching)
      const normalized: Record<string, unknown> = {
        id: firstText(payload.sessionId, teaching.teachingSessionId, target),
        messages: teaching.messages ?? asRecord(payload.conversations).learning,
        wrapup: teaching.wrapup ?? null,
        // 课堂类型（2026-10-21）：复习/延伸课与正课在座舱里此前只差上下文，类型必须显式可见
        mode: teaching.mode ?? null,
        advisory: teaching.advisory ?? payload.advisory ?? null,
        // 单课知识状态（2026-11-30）：左侧课表切到历史课时，底部「知识状态更新」必须跟着这节课，
        // 不能永远读当前进行中的第 N 课。会话控制台的 teaching.knowledgeState 已按单课投影。
        knowledgeState: Array.isArray(teaching.knowledgeState) ? teaching.knowledgeState : [],
        // 来源点名要写「哪一节课」：历史课用本课的 topic/status，不能借用当前课堂。
        topic: teaching.topic ?? null,
        status: teaching.status ?? null,
        checkpoints: Array.isArray(teaching.checkpoints) ? teaching.checkpoints : []
      }
      if (!isCurrentLesson) realLessonCache.set(target, normalized)
      teachingDetail.value = normalized
    } else {
      const res = await adminVirtualLearnersApi.getVirtualSessionTeachingDetail(id, teachingSessionId || undefined)
      if (sessionId.value !== id) return
      teachingDetail.value = asRecord(res.data?.data ?? res.data)
    }
    teachingDetailFailed.value = false
  } catch {
    // 失败保留旧记录，标记降级（避免把「获取失败」误读成「该课堂暂未记录」）
    if (sessionId.value !== id) return
    teachingDetailFailed.value = true
  } finally {
    if (!options.silent && sessionId.value === id) teachingDetailLoading.value = false
  }
}

function showCurrentTeaching() {
  selectedTeachingSessionId.value = ''
  void loadTeachingDetail()
}

function showArchivedTeaching(teachingSessionId: string) {
  selectedTeachingSessionId.value = teachingSessionId
  void loadTeachingDetail(teachingSessionId)
}

const frictionBudget = ref<'none' | 'low' | 'normal' | 'high' | 'stress_test'>('normal')
const frictionSaving = ref(false)
// 会话级模型覆盖（#12）：空 = 用 api-config 默认路由；可选值来自 liveApiConfig.availableModels
const simModel = ref('')
const simModelSaving = ref(false)
/* 实验/采样开关（2026-10-21）：与 frictionBudget/model 同属 simulationConfig，合并成一次保存 */
const experimentArm = ref<'' | 'A' | 'B'>('')
const extensionProbe = ref(false)
const advisoryResponse = ref<'' | 'keep' | 'later' | 'preview'>('')
const simFlagsSaving = ref(false)
// 自动学习回合上限（前端可配，默认 40，不同课收束节奏不同；画像预算可设默认值）
const learnAutoTurnCap = ref(40)

function clampLearnAutoTurnCap(): number {
  const n = Math.round(Number(learnAutoTurnCap.value))
  if (!Number.isFinite(n)) return 40
  return Math.min(100, Math.max(1, n))
}

async function saveFriction() {
  if (!sessionId.value || isBlackbox.value || busy.value || frictionSaving.value) return
  frictionSaving.value = true
  const previous = frictionBudget.value
  try {
    await adminVirtualLearnersApi.updateSessionSimulationConfig(sessionId.value, {
      frictionBudget: frictionBudget.value
    })
    toast.success(`对抗度已更新：${FRICTION_LABEL[frictionBudget.value] || frictionBudget.value}`)
  } catch (e) {
    frictionBudget.value = previous
    toast.error(`更新失败：${errMsg(e)}`)
  } finally {
    frictionSaving.value = false
  }
}

async function saveModel() {
  if (!sessionId.value || isBlackbox.value || busy.value || simModelSaving.value) return
  simModelSaving.value = true
  const previous = simModel.value
  try {
    await adminVirtualLearnersApi.updateSessionSimulationConfig(sessionId.value, {
      model: simModel.value || null
    })
    toast.success(simModel.value ? `模型已更新：${simModel.value}` : '已恢复默认模型')
  } catch (e) {
    simModel.value = previous
    toast.error(`更新失败：${errMsg(e)}`)
  } finally {
    simModelSaving.value = false
  }
}

/* 实验/采样开关一次保存（2026-10-21）：臂标签只做对照、探针每会话一次、处置只留痕，都不改默认行为 */
async function saveSimFlags() {
  if (!sessionId.value || isBlackbox.value || busy.value || simFlagsSaving.value) return
  simFlagsSaving.value = true
  const previous = {
    arm: experimentArm.value,
    probe: extensionProbe.value,
    advisory: advisoryResponse.value,
  }
  try {
    await adminVirtualLearnersApi.updateSessionSimulationConfig(sessionId.value, {
      experimentArm: experimentArm.value || null,
      extensionProbe: extensionProbe.value,
      advisoryResponse: advisoryResponse.value || null,
    })
    toast.success(`实验设置已保存：臂 ${experimentArm.value || '默认'} · 延伸探针 ${extensionProbe.value ? '开' : '关'} · 建议处置 ${advisoryResponse.value || '不记录'}`)
  } catch (e) {
    experimentArm.value = previous.arm
    extensionProbe.value = previous.probe
    advisoryResponse.value = previous.advisory
    toast.error(`更新失败：${errMsg(e)}`)
  } finally {
    simFlagsSaving.value = false
  }
}

/* 会话状态控制：暂停/恢复/停止/重启（独立于 act()，走专用 API） */
async function pauseSession() {
  if (busy.value || !sessionId.value) return
  busy.value = true
  try {
    await adminVirtualLearnersApi.pauseVirtualSession(sessionId.value)
    toast.success('已请求暂停：当前回合结束后生效')
    void refresh()
  } catch (e) {
    toast.error(`暂停失败：${errMsg(e)}`)
  } finally { busy.value = false }
}
async function resumeSession() {
  if (busy.value || !sessionId.value) return
  busy.value = true
  try {
    await adminVirtualLearnersApi.resumeVirtualSession(sessionId.value)
    toast.success('已恢复自动学习')
    void refresh()
  } catch (e) {
    toast.error(`恢复失败：${errMsg(e)}`)
  } finally { busy.value = false }
}
async function terminateSession() {
  if (busy.value || !sessionId.value) return
  /* 会话级终止（2026-12-10 启停走查）：此前调 stop-learning，那是「教学阶段紧急停止」，
     在 goal/path 阶段只写 manualStop、会话仍是 running；顶栏于是同时出现
     「重试/终止/删除」与「自动驾驶」。改用批量终止同一端点（dryRun=false 落地），
     标记 abandoned 并撤销租约，与确认文案「终止后不可恢复」一致。 */
  busy.value = true
  try {
    await adminVirtualLearnersApi.terminateVirtualSessions({
      sessionIds: [sessionId.value],
      dryRun: false
    })
    toast.success('已终止会话')
    void refresh()
  } catch (e) {
    toast.error(`终止失败：${errMsg(e)}`)
  } finally { busy.value = false }
}
async function restartLearning() {
  if (busy.value) return
  // 语义与文案由统一模型提供（vlab-controls retry：保留进度续传），此处只执行动作
  busy.value = true
  try {
    await adminVirtualLearnersApi.restartVirtualLearning(sessionId.value)
    toast.success('已重启学习阶段')
    // 失败会话的轮询定时器此前已自毁，sessionId 未变、watch 不触发，必须显式拉起
    if (!pollingActive.value && !isTerminal.value) startPolling()
    void refresh()
  } catch (e) {
    toast.error(`重启失败：${errMsg(e)}`)
  } finally { busy.value = false }
}

/* ===== 生命周期控制（统一模型 vlab-controls）：顶栏操作按钮由状态机派生 =====
   2026-10-19 运营走查：本计算原先自己写了一份（只看 status + isPaused），比下面
   runLifecycleState 少两个分支——紧急停止的会话顶栏仍给「暂停」，自动驾驶已停的会话顶栏
   仍给「停止自动驾驶」，与同屏状态徽章/运行状态卡打架。改为消费同一派生（vlab-controls 单源）。
   未加载时不给动作（原行为）：不猜状态。 */
const lifeStateCockpit = computed<VsLifecycleState>(() => {
  if (!session.value) return 'idle'
  return runLifecycleState.value
})
const lifeHandlersCockpit: Partial<Record<VsControlKey, () => void>> = {
  pause: pauseSession,
  resume: resumeSession,
  stop: terminateSession,
  retry: restartLearning,
  delete: () => { void removeSession() }
}
const lifeControlsCockpit = computed(() =>
  vlabControlsFor(lifeStateCockpit.value, {
    stage: typeof session.value?.currentStage === 'string' ? session.value.currentStage : undefined
  }).filter((c) => lifeHandlersCockpit[c.key])
    /* 2026-12-04：黑盒会话的「终止」收口到操作栏（与暂停/继续同排），hero 不再重复给一颗
       红钮——此前同一屏两颗「终止」，且实验早已终态时两颗都还亮着。 */
    .filter((c) => !(isBlackbox.value && (c.key === 'stop' || c.key === 'pause' || c.key === 'resume')))
    /* 2026-10-31 五轮评审 P7：自动驾驶停机（会话未冻结）时，hero「继续」与操作栏主钮
       「自动驾驶」是同一件事的两个入口——只留操作栏那个；teaching 冻结暂停不受影响 */
    .filter((c) => !(c.key === 'resume' && (autopilot.value.status || '') === 'stopped' && !isPaused.value))
)
/** hero 动作分区：危险动作（删除/终止）单独成组，和只读出口之间加一条分隔线 */
const lifeControlsNormal = computed(() => lifeControlsCockpit.value.filter((c) => c.tone !== 'danger'))
const lifeControlsDanger = computed(() => lifeControlsCockpit.value.filter((c) => c.tone === 'danger'))

/** 统一操作入口：需确认的操作（stop/retry）先过模型文案确认，再执行 */
function runCockpitAction(c: VsControlDef) {
  const fn = lifeHandlersCockpit[c.key]
  if (!fn) return
  if (c.confirm) {
    void askConfirm({ title: c.confirm.title, message: c.confirm.message, confirmText: c.confirm.confirmText }).then((ok) => {
      if (ok) fn()
    })
    return
  }
  fn()
}

/* 控制动作：按阶段路由（learning 走 learning-step / auto-learning） */
async function act(kind: string) {
  if (busy.value) return
  busy.value = true
  try {
    /* 终止黑盒实验：不可撤销，先二次确认（确认框弹出期间按钮保持禁用） */
    if (kind === 'abandon') {
      const ok = await askConfirm({
        title: '终止黑盒实验',
        message: '确认终止当前黑盒实验？\n实验将被标记为已终止，公开轨迹与评估保留，该操作不可撤销。',
        confirmText: '终止实验'
      })
      if (!ok) return
    }
    /* 按原输入重跑：会新建一个会话并重新消耗 AI 调用（2026-10-19 运营走查：全页唯一
       「重复创建 + 烧调用」却没有确认的破坏性动作，其余同类动作都有确认） */
    if (kind === 'rerun') {
      const ok = await askConfirm({
        title: '按原输入重跑',
        message: '将用原输入新建一个会话并重跑一遍，会消耗新的 AI 调用。\n当前会话与它的记录保留，不会被覆盖。',
        confirmText: '重跑'
      })
      if (!ok) return
    }
    /* 重开学习/结束学习：确认文案统一来自 vlab-controls（retry/stop），防语义漂移 */
    if (kind === 'resetLearn' || kind === 'stop') {
      const c = VS_CONTROL_DEFS[kind === 'resetLearn' ? 'retry' : 'stop']
      if (!c.confirm) return
      const ok = await askConfirm({ title: c.confirm.title, message: c.confirm.message, confirmText: c.confirm.confirmText })
      if (!ok) return
    }
    /* 重建路径/按评审意见重规划：都会替换现有 Path 方案（覆盖型操作），必须确认 */
    if (kind === 'resetPath') {
      const ok = await askConfirm({
        title: '重建学习路径',
        message: '将删除当前路径方案并重新生成（目标上下文保留）。\n已有教学历史或进度时会拒绝执行。',
        confirmText: '重建路径',
        danger: false
      })
      if (!ok) return
    }
    if (kind === 'replanPath') {
      const ok = await askConfirm({
        title: '按评审意见重规划',
        message: '将按当前评审意见重新规划路径方案，替换现有方案（目标上下文保留）。',
        confirmText: '重新规划',
        danger: false
      })
      if (!ok) return
    }
    /* D9（2026-10-22 拍板 A）：自动驾驶会一直跑到路径完成或触发成本护栏，
       单会话可能持续消耗大量 AI 调用；启动前先把终点、回合上限与预算口径说清。 */
    if (kind === 'autopilotStart') {
      const ok = await askConfirm({
        title: '启动自动驾驶',
        message: `将以「路径全部完成」为终点持续运行，不会逐课停下等你确认。\n每课回合上限 ${clampLearnAutoTurnCap()}。会话配置了成本护栏时达到上限会自动停止，未配置则可能持续产生较多 AI 调用。\n运行期间可随时停止，学习进度与对话保留。`,
        confirmText: '启动自动驾驶',
        danger: false
      })
      if (!ok) return
    }
    const id = sessionId.value
    const stage = currentStage.value
    switch (kind) {
      case 'step':
        // 黑盒模式无 step 入口（仅 abandon/referee/rerun），此分支只服务辅助模式
        if (stage === 'learning') {
          await adminVirtualLearnersApi.virtualSessionLearningStep(id)
        } else {
          await adminVirtualLearnersApi.virtualSessionStep(id)
        }
        break
      case 'auto':
        if (stage === 'learning') {
          await adminVirtualLearnersApi.virtualSessionAutoLearning(id, { maxMilestones: 1, maxTurns: clampLearnAutoTurnCap() })
        } else {
          await adminVirtualLearnersApi.virtualSessionAuto(id, { maxRounds: 10 })
        }
        break
      case 'autopilotStart': {
        const resp = await adminVirtualLearnersApi.autopilotStart(id, { maxTurns: clampLearnAutoTurnCap() })
        // 从暂停/未运行拉起后，若轮询此前因终态或停止而停了，这里要重新拉起（座舱心跳靠它）
        if (!pollingActive.value) startPolling()
        const payload = (resp as { data?: { data?: { queued?: boolean; position?: number } } })?.data?.data
        if (payload?.queued) {
          toast.info(`运行名额已满，已排队（第 ${payload.position ?? 1} 位），有空位会自动启动`)
        } else if (isBlackbox.value) {
          toast.success('已开始运行：后台按 目标 → 路径 → 课堂 推进，可随时暂停或终止')
        } else {
          toast.info('全自动模式已启动：将以最终目标（路径全部完成）为终点持续运行，每课推进轮数按「每课回合上限」设置')
        }
        break
      }
      case 'autopilotStop':
        await adminVirtualLearnersApi.autopilotStop(id)
        toast.info(isBlackbox.value ? '已请求暂停：当前回合一结束就停住，可随时继续' : '已请求停止全自动')
        break
      case 'advancePath':
        await adminVirtualLearnersApi.virtualSessionAdvancePath(id)
        break
      case 'reviewPath':
        await adminVirtualLearnersApi.reviewVirtualSessionPath(id)
        break
      case 'acceptPath':
        await adminVirtualLearnersApi.acceptVirtualSessionPath(id, {
          force: pathReviewDecision.value !== 'accept',
        })
        break
      case 'replanPath':
        await adminVirtualLearnersApi.replanVirtualSessionPath(id)
        break
      case 'startLearning':
        await adminVirtualLearnersApi.startVirtualLearning(id)
        break
      case 'wrapup':
        await adminVirtualLearnersApi.virtualSessionWrapup(id)
        break
      case 'stop':
        await adminVirtualLearnersApi.stopVirtualLearning(id)
        break
      case 'resetPath':
        await adminVirtualLearnersApi.restartVirtualSessionPath(id)
        break
      case 'resetLearn':
        await adminVirtualLearnersApi.restartVirtualLearning(id)
        break
      case 'abandon':
        /* 2026-12-12 走查：自动驾驶单步 2–5 分钟，终止请求会排在当前步之后；
           途中轨迹继续前移，旧契约按 expectedTraceCount 直接 409，运营点了「终止实验」
           却什么都没发生。先请求暂停，让主循环在当前步结束时收口，再发终止。 */
        if (autopilotRunning.value || autopilotQueued.value) {
          try {
            await adminVirtualLearnersApi.autopilotStop(id)
          } catch {
            /* 暂停失败不阻塞终止：后端对 abandon 已放行轨迹前移 */
          }
        }
        await adminVirtualLearnersApi.executeBlackboxVirtualAction(
          id,
          { type: 'abandon', reason: 'operator_abandon' },
          blackboxTraceCount.value
        )
        break
      // 评审动作已随裁判独立面移除（2026-09-27）：/api/admin/session-audits
      case 'rerun': {
        const res = await adminVirtualLearnersApi.rerunBlackboxVirtualSession(id)
        const d = res.data?.data ?? res.data ?? {}
        const newId = String(d.id || d.sessionId || '')
        if (!newId) {
          toast.info('已按原输入重跑，但未返回新会话 ID。已刷新当前会话')
          await refresh()
          return
        }
        toast.info('已按原输入重跑，正在打开新会话')
        openSubPage('session', newId, subPage.value?.from ? { from: subPage.value.from } : undefined)
        return
      }
    }
    // autopilotStart/Stop 分支已弹过专属 toast（排队/启动/停止语义），
    // 再统一弹「指令已执行」会一次点击两条（rerun 走 early return 不经过这里）
    if (kind !== 'autopilotStart' && kind !== 'autopilotStop') toast.success('指令已执行')
    await refresh()
    // 操作闭环：成功后跳到结果所在分页；推进类操作跟随新的当前阶段
    if (!isBlackbox.value) {
      const tabAfterAction: Record<string, StageKey> = {
        advancePath: 'path',
        reviewPath: 'path',
        acceptPath: 'path',
        replanPath: 'path',
        resetPath: 'path',
        startLearning: 'learning',
        resetLearn: 'learning',
        stop: 'learning',
        wrapup: 'wrapup'
      }
      const target = tabAfterAction[kind]
      if (target) {
        selectStageTab(target)
      } else if (['step', 'auto'].includes(kind)) {
        const next = currentStage.value
        if ((stageFlow as readonly string[]).includes(next)) selectStageTab(next as StageKey)
      }
    }
  } catch (e) {
    const message = `执行失败：${errMsg(e)}`
    await refresh()
    toast.error(message)
  } finally {
    busy.value = false
  }
}

async function removeSession() {
  if (isRealMode.value) return
  // 确认由统一模型执行（vlab-controls delete.confirm；删除仅终态可触发），此处只执行动作
  try {
    await adminVirtualLearnersApi.deleteVirtualSession(sessionId.value)
    goBack()
  } catch (e) {
    toast.error(`删除失败：${errMsg(e)}`)
  }
}

/* 会话、日志与 Path 就绪状态共用同一轮询（非终态 5s；终态即停止，act 期间跳过；
   setTimeout 链 + 并发守卫 + 指数退避，后端不可用时不会堆积请求） */
const { start: startPolling, stop: stopPolling, isActive: pollingActive } = useSafePolling(
  async () => {
    if (isTerminal.value) {
      stopPolling()
      return
    }
    const id = sessionId.value
    if (!id) return
    await loadLogs()
    if (isRealMode.value) {
      try {
        const res = await adminVirtualLearnersApi.getRealSessionConsole(id)
        if (sessionId.value !== id) return
        session.value = res.data?.data ?? res.data ?? {}
        timelineEntries.value = Array.isArray((session.value as Record<string, unknown>)?.timeline)
          ? (session.value as { timeline: Array<{ time: string; kind: string; title: string; detail: string }> }).timeline
          : []
      } catch { /* 静默忽略 */ }
      return
    }
    try {
      const res = await adminVirtualLearnersApi.getVirtualSession(id)
      if (sessionId.value !== id) return
      session.value = res.data?.data ?? res.data ?? {}
      parseBlackbox()
      if (isBlackbox.value) {
        pathStatus.value = null
        teachingDetail.value = null
      } else {
        void loadPathStatus()
        void loadTeachingDetail(selectedTeachingSessionId.value, { silent: true })
      }
    } catch { /* 静默忽略 */ }
  },
  {
    interval: 5000,
    maxBackoff: 30000,
    circuitBreakerThreshold: 8,
    skipWhenHidden: true,
    // 首拍不立即执行:三个 startPolling 调用点(watch/resumeLearning/restartLearning)
    // 前后都已有 refresh() 立即拉数据,轮询立即再拍 = 首帧秒内双打 ~9 请求
    immediate: false,
  }
)

/* 顶栏「刷新真实数据」的广播接住点：loadLiveData(true) 只重拉 live 域，本页会话载荷取自
   独立的 console / virtual-session 接口，不在其中；不接这一手，撤掉 hero 刷新钮后终端会话
   （轮询已停）就没有任何重新读取的入口了。Orchestrator 的页头刷新钮同样由这条广播接住。 */
watch(liveRefreshSeq, () => { void refresh() })

watch(
  sessionId,
  async (id) => {
    if (!id) return
    stopPolling()
    session.value = null
    sessionLoadFailed.value = false
    resetLogs()
    pathStatus.value = null
    pathStatusFailed.value = false
    teachingDetail.value = null
    teachingDetailFailed.value = false
    selectedTeachingSessionId.value = ''
    resetTraces()
    frictionBudget.value = 'normal'
    timelineEntries.value = []
    rawLogs.value = []
    await refresh()
    if (sessionId.value !== id) return
    // 页签默认落点：① 显式 stage 提示优先（2026-10-12 拍板：从学习路径列表进来 = 落 Path 页签，
    //   深链 ?stage=path 同样生效）；② 目标对话控制台落 goal——本页对象是那条 Goal 对话（2026-10-11
    //   走查）；③ 其余跟随 currentStage。后端 currentStage 报的是**学习路径流水线**位置（session-console.ts
    //   buildGoalConsole），课堂会话页面对象就是那一课，课结束落总结合理。
    //   显式传了非法 stage（?stage=xxx）时回落 goal，而不是悄悄改用 currentStage。
    const rawHint = typeof route?.query?.stage === 'string' ? route.query.stage : subPage.value?.stage
    const hint = asSubPageStage(rawHint)
    const fallback = isRealMode.value && realKind.value === 'goal' ? 'goal' : currentStage.value
    const stage = hint || (rawHint ? 'goal' : fallback)
    activeTab.value = (stageFlow as readonly string[]).includes(stage) ? stage as StageKey : 'goal'
    startPolling()
  },
  { immediate: true }
)

/* ===== 会话数据包（2026-10-18 用户走查：原「原始会话数据」整包 JSON 直排偏源码开发） =====
   主列只回答「这包数据里有什么」：类型 + 消息数 + 路径规模 + 时间线/日志条数。整包 JSON 收进弹层。
   rawJsonFull 仍是惰性计算（session 每 5s 轮询全量更新，常驻 stringify 会每拍序列化一次大载荷），
   仅弹层打开时序列化；复制按需现取。 */
const rawOpen = ref(false)
const rawMaskRef = ref<HTMLElement | null>(null)
const rawPanelRef = ref<HTMLElement | null>(null)
function closeRaw() { rawOpen.value = false }
useOverlay(computed(() => rawOpen.value), rawPanelRef)
useMaskClose(rawMaskRef, () => closeRaw())
useEscape(() => rawOpen.value, () => closeRaw())

const rawJsonFull = computed(() => (rawOpen.value ? JSON.stringify(session.value, null, 2) : '') || '')
const rawJsonLength = computed(() => rawJsonFull.value.length)

async function copyRawJson() {
  try {
    await navigator.clipboard.writeText(JSON.stringify(session.value, null, 2))
    toast.success('完整会话数据已复制')
  } catch {
    // 非安全上下文或浏览器未授予剪贴板权限：不假装成功
    toast.error('复制失败，浏览器未授予剪贴板权限')
  }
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
  border-radius: var(--mk-radius-md);
  background: var(--mk-amber-bg); color: var(--mk-amber);
  font-size: var(--mk-fs-micro); line-height: 1.65;
}
/* 建议正文的收起/展开那套壳已随 2026-12-05 归位退役（黄条本身就是被撤掉的东西）。
   剩下的 .cp-advisory 只服务运行时横幅（延伸课观测 / 卡住归因 / 超时读数），其中文本不做省略。 */
.cp-advisory__text { min-width: 0; flex: 1 1 auto; }
/* 课时健康读数条（P1#7）：发丝线分隔、label faint、读数 mono 等宽 */
.cp-advisory .mk-badge { flex: none; }

.cp-console {
  display: flex;
  align-items: center;
  gap: var(--wf-space-3);
  flex-wrap: wrap;
  padding: 8px 12px;
  border: 1px solid var(--mk-line);
  border-radius: var(--mk-radius-xl);
  background: var(--mk-surface);
  box-shadow: none;
  margin-top: 12px;
}
.cp-console__actions { display: flex; align-items: center; gap: var(--wf-space-2); flex-wrap: wrap; }
.cp-console__sep { width: 1px; height: 18px; background: var(--mk-line); flex-shrink: 0; }

.cp-console__note { font-size: var(--mk-fs-micro); color: var(--mk-faint); }
/* 黑盒运行态卡（2026-12-04）：左栏不再是一片黑，四行读数回答「在不在跑 / 跑到哪 / 卡没卡」 */
.cp-bbstate { border-left: 3px solid var(--mk-line); }
.cp-bbstate--ok { border-left-color: var(--mk-green, #2f9e63); }
.cp-bbstate--warn { border-left-color: var(--mk-amber, #b87612); }
.cp-bbstate--bad { border-left-color: var(--mk-red, #cf3b3b); }
.cp-bbstate__body { display: grid; gap: var(--wf-space-2); padding: 14px 16px 16px; }
.cp-bbstate__alert {
  display: flex;
  align-items: flex-start;
  gap: var(--wf-space-2);
  margin: 0;
  padding: 10px 12px;
  border-radius: var(--mk-radius-sm);
  background: var(--mk-red-bg, rgba(207, 59, 59, .08));
  font-size: var(--mk-fs-micro);
  line-height: 1.55;
  color: var(--mk-ink);
}
.cp-bbstate__alert-text { min-width: 0; overflow-wrap: anywhere; }
.cp-bbstate__row { display: grid; grid-template-columns: 76px minmax(0, 1fr); gap: var(--wf-space-2); font-size: var(--mk-fs-micro); line-height: 1.6; }
.cp-bbstate__label { color: var(--mk-faint); }
.cp-bbstate__value { color: var(--mk-ink); }
.cp-bbstate__stalled { margin: 0; font-size: var(--mk-fs-micro); line-height: 1.6; color: var(--mk-amber, #b87612); }
.cp-bbstate__idle { margin: 0; font-size: var(--mk-fs-micro); line-height: 1.6; color: var(--mk-muted); }
/* 终态摘要：一行阶段结论 + 两条内容计数，替代运行中的「当前步骤/心跳」 */
.cp-bbstate__summary {
  display: grid;
  gap: var(--wf-space-1);
  padding-top: var(--wf-space-3);
  border-top: 1px solid var(--mk-line);
}
.cp-bbstate__outcome { margin: 0; font-size: var(--mk-fs-micro); line-height: 1.6; color: var(--mk-ink); }
.cp-bbstate__facts {
  margin: 0;
  display: flex;
  flex-wrap: wrap;
  gap: var(--wf-space-3);
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
}
.cp-bbstate__actions { display: flex; flex-wrap: wrap; gap: var(--wf-space-2); margin-top: 2px; }

/* ===== 原型 renderSessionDetail 骨架：hero / 教学闭环 .loop / 阶段推进 .stepper / 双栏 ===== */
/* hero 不自加上边距（2026-12-06 全站走查）：页面 gap 为 0，页名与其余详情页同一 y。
   2026-12-10：本页第二条头（cp-topbar）撤掉后，这里不再需要为它留气。 */
.cp-hero { margin: 0 2px; }
/* 会话 ID meta（pills 行内 mono 小字，2026-10-04 P2-7）：主标题已让位给会话主题，
   ID 不再以 24px/700 出现；meta 弱化为 muted 微字号，全量 ID 走 title */
.cp-hero__id { font-size: var(--mk-fs-micro); font-weight: 400; color: var(--mk-muted); }
/* 学习者徽章兼入口（2026-11-09 合并）：徽章外形不变，可点后补悬停/焦点反馈 */
/* 卡体（mk-card 头下内容衬距；mk 原语无 .mk-card__body，用本页局部类） */
.cp-cardbody { padding: 12px 14px 16px; }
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
  transition: color var(--mk-dur-fast) var(--mk-ease-out);
}
.cp-steptab:disabled { cursor: default; }
.cp-steptab:focus-visible { outline: 2px solid var(--mk-blue); outline-offset: -2px; border-radius: var(--mk-radius-sm); }
.cp-steptab:not(:disabled):hover { color: var(--mk-ink); }
/* 当前查看阶段：纯白 600 + 底部 2px 主题蓝。只有这一种蓝，不另有蓝框/蓝底。 */
.cp-steptab--current { color: var(--mk-ink); font-weight: 600; }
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
.cp-steptab--idle .cp-steptab__mark { color: var(--mk-line); }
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
  padding: 10px 16px 0;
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
/* 未进入阶段的居中轻空态：不给灰课表树，也不给死黑空栏 */
.cp-stage-empty {
  display: grid; gap: var(--wf-space-2); place-items: center; text-align: center;
  padding: 56px 24px;
}
.cp-stage-empty__title { margin: 0; font-size: var(--mk-fs-body); font-weight: 600; color: var(--mk-muted); }
.cp-stage-empty__desc { margin: 0; font-size: var(--mk-fs-micro); color: var(--mk-faint); }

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
  transition: transform var(--mk-dur-fast) var(--mk-ease-out);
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

/* ===== 资料全文弹层：宽面板读长文（共享 .mk-modal 外壳，只调宽度变量与正文排版） ===== */
.cp-matview { --mk-modal-w: min(880px, 94vw); }
/* 路径页资料预览走右侧抽屉：不打断阶段树/引用列表的上下文。
   宽度取抽屉阶梯的 md 档（2026-12-09 抽屉审计），不再在本处写 620 字面量。 */
.cp-matview-mask--drawer { place-items: stretch end; padding: 0; }
.cp-matview--drawer {
  width: var(--mk-drawer-w-md, 640px);
  max-width: 100vw;
  height: 100vh;
  height: 100dvh;
  max-height: none;
  border-radius: 0;
  animation: mk-drawer-in var(--mk-dur) var(--mk-ease-out);
}
.cp-matview__head { display: flex; align-items: baseline; gap: var(--wf-space-2); min-width: 0; }
.cp-matview__head .mk-modal__title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cp-matview__meta { flex: none; font-size: var(--mk-fs-micro); color: var(--mk-muted); }
.cp-matview__text {
  margin: 0; font-size: var(--mk-fs-micro); line-height: 1.8; color: var(--mk-ink);
  font-family: var(--mk-mono); white-space: pre-wrap; overflow-wrap: anywhere;
}
.cp-matview__trunc { margin: 10px 0 0; font-size: var(--mk-fs-micro); color: var(--mk-faint); }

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

/* ===== 右列阶段卡（goal→预生成 Path / path→评审 / learning→运行 / wrapup→统计） ===== */
.cp-aside-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--mk-faint); flex-shrink: 0; }
.cp-aside-dot.is-ok { background: var(--mk-green); }
.cp-aside-dot.is-warn { background: var(--mk-amber); }
.cp-aside-dot.is-bad { background: var(--mk-red); }
.cp-aside-dot.is-muted { background: var(--mk-faint); }
.cp-aside-body { padding: 12px 14px; }

/* 阶段卡内的状态块（空态/就绪/进行中） */
.cp-aside-state {
  display: grid;
  gap: 7px;
  justify-items: start;
}
.cp-aside-state__icon {
  display: inline-flex;
  color: var(--mk-faint);
}
.cp-aside-state strong { font-size: var(--mk-fs-body); font-weight: 800; }
.cp-aside-state p { margin: 0; font-size: var(--mk-fs-micro); line-height: 1.6; color: var(--mk-muted); }
.cp-aside-state--ok strong { color: var(--mk-green); }
.cp-aside-state--ok .cp-aside-state__icon { color: var(--mk-green); }
.cp-aside-state--warn strong { color: var(--mk-amber); }
.cp-aside-state--warn .cp-aside-state__icon { color: var(--mk-amber); }
.cp-aside-state--empty strong { color: var(--mk-ink); }
.cp-aside-state--busy strong { color: var(--mk-blue-text); }
.cp-aside-state__spin {
  width: 14px;
  height: 14px;
  border: 2px solid var(--mk-line);
  border-top-color: var(--mk-blue);
  border-radius: 50%;
  animation: cp-spin 0.8s linear infinite;
}
@keyframes cp-spin { to { transform: rotate(360deg); } }

/* ===== Sidebar ===== */
.cp-sidebar {
  display: grid;
  gap: var(--wf-space-2);
  align-content: start;
  position: sticky;
  top: 84px;
  /* sticky 侧栏在 .ac 的 zoom 子树里：100vh 会被放大，4K 下高于视口 */
  max-height: calc((100vh - 100px) / var(--admin-zoom, 1));
  overflow-y: auto;
}
.cp-sidebar__section {
  border: 1px solid var(--mk-line);
  border-radius: var(--mk-radius-xl);
  background: var(--mk-surface);
  overflow: hidden;
}
.cp-sidebar__toggle {
  display: flex;
  align-items: center;
  gap: var(--wf-space-1);
  width: 100%;
  padding: 10px 14px;
  border: none;
  background: transparent;
  font: inherit;
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  color: var(--mk-ink);
  cursor: pointer;
  transition: background 0.1s ease;
  text-align: left;
}
.cp-sidebar__toggle:hover { background: rgba(0,0,0,0.02); }
.cp-sidebar__toggle.is-open { border-bottom: 1px solid var(--mk-line); }
.cp-sidebar__toggle-icon { font-size: var(--mk-fs-micro); color: var(--mk-faint); width: 14px; flex-shrink: 0; }
.cp-sidebar__toggle-hint { font-size: var(--mk-fs-micro); color: var(--mk-faint); font-weight: 400; margin-left: auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 140px; }
.cp-sidebar__body { padding: 10px 14px 14px; display: grid; gap: var(--wf-space-2); }

/* ----- Run in sidebar：.cp-run* 内芯样式已随审核 #73 抽取迁至
   session-cockpit/RunStatusPanel.vue（Learn 卡与折叠面板两宿主共用），此处不再保留副本。 */



/* ----- 排障抽屉（2026-11-30）：右侧滑出，默认收起 ----- */
/* 骨架走共享 .mk-drawer（2026-12-09 抽屉审计）：原先借 .mk-modal 的类名当抽屉用
   （遮罩 z=300、内容靠 flex 贴右），语义错位——Esc/焦点/锁滚要靠调用方另接一遍，
   宽度也只能自己写 min(640px,100vw)。换成抽屉原语后开合四件套有统一入口，宽度取
   --mk-drawer-w-md 档，4K 抬升自动跟上。本块只留「页签行」这一处私有布局。 */
.cp-logdrawer__panel {
  /* 面板是三段：页头 / 页签 / 正文。原语默认 `auto 1fr` 两行栅格，第三条会被
     塞进同一行；而页签在无轨迹时整行不渲染，写死 `auto auto 1fr` 又会让正文落进
     第二行、第三行空着。用 flex 让正文自己吃掉剩余高度，与页签有无无关。 */
  display: flex;
  flex-direction: column;
}
.cp-logdrawer__tabs {
  flex: none;
  display: flex;
  gap: var(--wf-space-1);
  padding: 10px 20px 0;
  border-bottom: 1px solid var(--mk-line);
}
.cp-logdrawer__tab {
  border: 0;
  background: transparent;
  padding: 7px 10px;
  font: inherit;
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  color: var(--mk-muted);
  cursor: pointer;
  border-bottom: 2px solid transparent;
}
.cp-logdrawer__tab:hover { color: var(--mk-ink); }
.cp-logdrawer__tab.is-active { color: var(--mk-blue-text); border-bottom-color: var(--mk-blue); }
/* 正文一边一行不用原语的内边距：日志/轨迹是逐行表，左右 20px 与原栏一致即可 */
.cp-logdrawer__body { flex: 1 1 auto; min-height: 0; padding: 12px 20px 20px; }
.cp-logdrawer__body--logs { display: flex; flex-direction: column; overflow: hidden; }
.cp-logdrawer__body--logs .cp-logs-wrap { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.cp-logdrawer__body--logs .cp-logs { flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain; align-content: start; }
.cp-logdrawer__body--logs .cp-logs__filter { flex: none; }
/* 抽屉里日志行放宽：正文与原文 JSON 不再被 300px 窄栏挤成细条。 */
.cp-logdrawer .cp-log { gap: var(--wf-space-2); }
/* 原文 JSON 展开后不再自己限高（2026-12-09 抽屉审计）：原先 max-height:42vh + 内滚，
   而 .cp-logs 已是滚动容器、.cp-logdrawer__body 又是一层——三层套娃，滚轮到底滚哪个
   全靠运气。纵向交给 .cp-logs 单一滚动；限高只留在不需要它的窄栏档（下面那条）。 */
.cp-logdrawer .cp-log__raw pre { max-height: none; }

/* ----- Logs in sidebar ----- */
/* 跟随钮的定位容器（滚动容器之外）：按钮 absolute 常驻右上，上翻日志也始终可见（#52） */
.cp-logs-wrap { position: relative; }
.cp-logs {
  /* 定高滚动窗口的上下边缘永远在硬切文字（2026-10-31 五轮评审 P4：上沿无头残文、
     下沿半行）——解除定高让日志自然生长（同目标对话 R10 判例）；
     「最近 60 条」窗口口径与跟随逻辑保持不变（无内滚后恒为跟随态） */
  display: grid;
  gap: var(--wf-space-1);
  padding: 2px 0 8px;
}
.cp-logs-bar { display: flex; justify-content: flex-end; padding-bottom: 4px; }
.cp-logs__follow {
  border: none;
  font: inherit;
  font-size: var(--mk-fs-micro); font-weight: 700; color: var(--mk-amber); cursor: pointer;
  padding: 2px 9px; border-radius: var(--mk-radius-xs); background: rgba(217, 119, 6, 0.08);
}
.cp-logs__follow:hover { background: rgba(217, 119, 6, 0.15); }
.cp-logs__filter { display: flex; gap: var(--wf-space-1); flex-wrap: wrap; padding-bottom: 6px; border-bottom: 1px solid var(--mk-line); margin-bottom: 4px; }
.cp-logs__filter-chip {
  padding: 2px 8px; border-radius: var(--mk-radius-sm); border: 1px solid var(--mk-line);
  background: var(--mk-surface); font: inherit; font-size: var(--mk-fs-micro); font-weight: 600;
  color: var(--mk-muted); cursor: pointer; transition: all 0.12s ease;
}
.cp-logs__filter-chip:hover { border-color: var(--mk-blue); color: var(--mk-blue-text); }
/* 选中态（原型 .chip[aria-pressed="true"] 词汇：brand-bg 底 + brand 字，非实心填充） */
.cp-logs__filter-chip.is-active { background: var(--mk-blue-bg); border-color: var(--mk-blue); color: var(--mk-blue-text); }

/* ----- Review in sidebar ----- */
.cp-review-panel__actions { display: flex; flex-wrap: wrap; gap: 5px; }

/* ===== Shared components ===== */
.cp-btn {
  padding: 7px 14px;
  border-radius: var(--mk-radius-sm);
  border: 1px solid var(--mk-line);
  background: var(--mk-surface);
  color: var(--mk-ink);
  font: inherit;
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  cursor: pointer;
  transition: all 0.12s ease;
}
.cp-btn--sm { padding: 5px 10px; font-size: var(--mk-fs-micro); border-radius: var(--mk-radius-sm); }
.cp-btn:hover:not(:disabled) { border-color: rgba(47, 106, 224, 0.4); color: var(--mk-blue-text); }
.cp-btn:disabled { opacity: 0.45; cursor: not-allowed; }
/* 禁用主钮灰化（2026-10-31 四轮评审 R2）：半透明蓝仍读作「可点的主操作」，
   与 mk-btn 的禁用语义对齐——教学已在进行中时「启动教学」不再像引导态 */
.cp-btn--primary:disabled { background: var(--mk-surface-3); border-color: var(--mk-line); color: var(--mk-faint); opacity: 1; }
.cp-btn--primary { background: var(--mk-blue); border-color: var(--mk-blue); color: var(--mk-on-fill); }
.cp-btn--primary:hover:not(:disabled) { color: var(--mk-on-fill); opacity: 0.9; }
/* 危险动作按钮改用 mk 原语 .mk-btn--danger（hero 动作区）；原 .cp-danger-btn 已删 */
.cp-turn-cap {
  width: 56px; padding: 5px 6px; border-radius: var(--mk-radius-sm); border: 1px solid var(--mk-line);
  background: var(--mk-surface); color: var(--mk-ink); font: inherit; font-size: var(--mk-fs-micro);
}
.cp-turn-cap-label { display: inline-flex; align-items: center; gap: 5px; font-size: var(--mk-fs-micro); color: var(--mk-faint); font-weight: 600; }
.cp-none { margin: 0; font-size: var(--mk-fs-micro); color: var(--mk-faint); }
/* 原 .cp-empty-state 私有空态（44px 圆盘 + 三行）已收敛共享 MkEmptyState compact
   （2026-10-06 审核 #70）：空态语言全站唯一，T2 硬约束「空态用 MkEmptyState」落位 */

/* Log line */
.cp-log { display: flex; align-items: baseline; gap: var(--wf-space-1); font-size: var(--mk-fs-micro); flex-wrap: wrap; }
/* 条目分割（2026-10-31 四轮评审 R6）：自动跟随滚到中部时，上一条的尾巴（39.9s / ▸ 原文）
   紧贴下一条的头部（18:31:20 学习者回复），人眼会把耗时读成时间戳——给一条分隔线 */
.cp-log + .cp-log { border-top: 1px solid var(--mk-line); padding-top: 6px; }
.cp-log--error { padding: 4px 8px; border-radius: var(--mk-radius-sm); background: var(--mk-red-bg); }
.cp-log__time { color: var(--mk-faint); font-family: var(--mk-mono); font-size: var(--mk-fs-micro); white-space: nowrap; padding-top: 1px; font-variant-numeric: tabular-nums; }
.cp-log__phase {
  padding: 0 5px; border-radius: var(--mk-radius-pill); font-size: var(--mk-fs-micro); font-weight: 700;
  background: var(--mk-blue-bg); color: var(--mk-accent-deep); white-space: nowrap;
}
/* 阶段标签色语义（2026-11-11）：目标对话=信息蓝，路径=推进绿，课堂=中性墨（正在上课不报警），
   证据=审计琥珀。此前四类全是同一种蓝底，扫一眼无法按类型过滤视线；错误仍由行级红底单源承担。 */
.cp-log__phase[data-phase^='路径'] { background: var(--mk-green-bg); color: var(--mk-green); }
.cp-log__phase[data-phase^='课堂'] { background: var(--mk-surface-2); color: var(--mk-ink); }
.cp-log__phase[data-phase='证据'] { background: var(--mk-amber-bg); color: var(--mk-amber); }
.cp-log__phase--error { background: var(--mk-red-fill, var(--mk-red)); color: var(--mk-on-fill); }
/* 长回复窄栏折叠（2026-10-31 三轮评审 P2）：会话日志栏只有 ~320px，数百字的回复
   全文平铺会把整屏占满——行内截到 3 行省略，全文走同条目的 ▸ 原文（parseLogEntry
   恒把整条 entry JSON 挂进 rawJson，展开即可读全文），不新增点击通道 */
.cp-log__text {
  color: var(--mk-muted); word-break: break-all; min-width: 0; flex: 1 1 auto;
  display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden;
}
.cp-log--error .cp-log__text { color: var(--mk-red); font-weight: 600; }
/* 折叠行：同一行文字位置的可点读数（跳左侧页签），与正文同字号，下划线表明可点 */
.cp-log__jump {
  min-width: 0; flex: 1 1 auto; padding: 0; border: 0; background: none;
  font: inherit; color: var(--mk-accent-deep); text-align: left; cursor: pointer;
  text-decoration: underline; text-underline-offset: 2px;
}
.cp-log__jump:hover { color: var(--mk-blue-text); }
.cp-log__jump:focus-visible { outline: 2px solid var(--mk-blue); outline-offset: 2px; border-radius: var(--mk-radius-xs); }
.cp-log__dur { color: var(--mk-faint); font-family: var(--mk-mono); font-size: var(--mk-fs-micro); white-space: nowrap; font-variant-numeric: tabular-nums; }
.cp-log__raw { font-size: var(--mk-fs-micro); flex-basis: 100%; }
.cp-log__raw summary { cursor: pointer; color: var(--mk-faint); font-weight: 600; user-select: none; list-style: none; }
/* 系统三角退役：与全站 details 同用自绘 ▸（2026-10-27 收口） */
.cp-log__raw summary::-webkit-details-marker { display: none; }
.cp-log__raw summary::before { content: '▸'; display: inline-block; margin-right: 5px; transition: transform 0.12s ease; }
.cp-log__raw[open] summary::before { transform: rotate(90deg); }
.cp-log__raw pre {
  margin: 4px 0 0; padding: 6px 8px; border-radius: var(--mk-radius-sm); background: var(--mk-code-bg);
  color: var(--mk-code-fg); font: var(--mk-fs-micro)/1.5 var(--mk-mono); white-space: pre-wrap;
  word-break: break-all; max-height: 120px; overflow: auto;
}
/* 骨架形状走 MkSkeleton（shimmer/暗色/reduced-motion 均由 .mk-skeleton 统一提供） */

/* Degrade */
.cp-degrade {
  margin: 0; display: flex; align-items: center; gap: var(--wf-space-2); font-size: var(--mk-fs-micro);
  font-weight: 600; color: var(--mk-red); padding: 7px 10px; border-radius: var(--mk-radius-sm); background: var(--mk-red-bg);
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
.cp-goal-convo { min-width: 0; padding: 16px 20px 20px; }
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
  border-radius: var(--mk-radius-pill);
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
  font-size: var(--mk-fs-micro);
  font-weight: 800;
  color: var(--mk-ink);
  letter-spacing: 0.02em;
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
  display: grid; gap: var(--wf-space-2); padding: 10px 12px; border: 1px solid var(--mk-line); border-radius: var(--mk-radius-xl);
}
.cp-transcript summary { cursor: pointer; font-size: var(--mk-fs-micro); font-weight: 800; color: var(--mk-muted); }
.cp-transcript__message {
  display: flex; align-items: flex-start; gap: var(--wf-space-2);
  padding: 8px 10px; border-left: 3px solid var(--mk-line); border-radius: var(--mk-radius-sm); background: var(--mk-surface-2);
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
  flex: 0 0 auto; width: 26px; height: 26px; margin-top: 15px; border-radius: var(--mk-radius-md);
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
  background: var(--mk-surface); border: 1px solid var(--mk-line); border-radius: var(--mk-radius-sm);
}
.cp-transcript__content :deep(pre code) { font-family: var(--mk-mono); font-size: var(--mk-fs-micro); white-space: pre; }
.cp-transcript__content :deep(code) { font-family: var(--mk-mono); font-size: 0.95em; }
.cp-transcript__content :deep(:not(pre) > code) {
  padding: 1px 4px; border-radius: var(--mk-radius-xs);
  background: color-mix(in srgb, var(--mk-ink) 8%, transparent);
}
.cp-transcript__content :deep(strong) { font-weight: 700; }
.cp-transcript__content :deep(ul), .cp-transcript__content :deep(ol) { margin: 4px 0; padding-left: 18px; }
.cp-transcript__content :deep(a) { color: var(--mk-blue-text); text-decoration: underline; }

/* 检查点（题目不走聊天逐字稿，单独渲染；2026-10-13 走查 lesson 13） */
.cp-checkpoints {
  display: grid; gap: var(--wf-space-2); margin-top: 10px; padding: 10px 12px;
  border: 1px solid var(--mk-line); border-radius: var(--mk-radius-sm); background: var(--mk-surface-2);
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
  padding: 4px 8px; border-radius: var(--mk-radius-xs);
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
  margin: 0; padding: 5px 8px; border-radius: var(--mk-radius-xs);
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
  border-radius: var(--mk-radius-md);
  background: transparent;
}
.cp-checkpoint--inline:first-of-type { padding-top: 10px; }
/* 「检查点」标签：低饱和软标（中性面 + 中性字），不再是紫底实心块。
   系统里没有「浅紫文字」这一档令牌，硬造一个会和主题色系打架——这里干脆让标签走中性，
   检查点的身份由「检查点」三个字本身承担，不需要靠颜色。 */
.cp-checkpoint__kind {
  padding: 1px 7px; border-radius: var(--mk-radius-pill);
  background: var(--mk-surface-2);
  font-size: var(--mk-fs-micro); font-weight: 600; color: var(--mk-muted);
}

/* Review（2026-12-09 框套框审计）：原先正文整体铺 --mk-surface-2 灰底，
   是「白卡内大面积灰底铺块」。改为无底色、只留上下细线分段。 */
.cp-review { display: grid; gap: var(--wf-space-2); padding: 8px 0; border-top: 1px solid var(--mk-line); }
.cp-review__badges { display: flex; align-items: baseline; gap: var(--wf-space-2); flex-wrap: wrap; }
.cp-review__badge { padding: 2px 9px; border-radius: var(--mk-radius-xs); font-size: var(--mk-fs-micro); font-weight: 800; background: var(--mk-surface-2); color: var(--mk-muted); }
.cp-review__badge[data-decision='accept'] { background: var(--mk-green-bg); color: var(--mk-green); }
.cp-review__badge[data-decision='modify'] { background: var(--mk-amber-bg); color: var(--mk-amber); }
.cp-review__badge[data-decision='reject'] { background: var(--mk-red-bg); color: var(--mk-red); }
.cp-review__meta { font-size: var(--mk-fs-micro); color: var(--mk-faint); }
.cp-review__reaction { margin: 0; font-size: var(--mk-fs-micro); line-height: 1.6; white-space: pre-wrap; }
.cp-review__concern { margin: 0; font-size: var(--mk-fs-micro); color: var(--mk-amber-fill); }
.cp-review__changes { margin: 0; padding-left: 18px; display: grid; gap: 3px; font-size: var(--mk-fs-micro); color: var(--mk-muted); }
.cp-review__replan { margin: 0; font-size: var(--mk-fs-micro); color: var(--mk-blue-text); }

/* ===== Learn 双栏：课程树 + 对话 =====
   课堂区高度（2026-10-19 用户「重新设计，课堂区域高度高一些」）：原两根 max-height 都是
   max(420px, calc(100dvh - 510px))——510 是照「从页面顶部往下还剩多少」估的，可课堂区在页面
   最下方，用户是滚到它才开始用：900/1000 高的视口里 100dvh-510 只有 390/490，被 420 下限吃掉，
   两列恒 420（实测 1440×900：grid 420 / 卡 472），而滚到那儿实际还有约 760 可用，下面空一大片。
   改按「滚到课堂区后还剩多少视口」这把尺子（对照：右侧 .cp-sidebar sticky top 84 +
   max-height calc(100vh - 100px) 是同一把）：下限 560 保证矮屏上仍是一块可用工作区，
   上限 1100 防 4K/超高的屏把整页撑成一张卡。两列同高（只给一处口径，避免再各写一半）——
   口径变量定义在页根 .cp，这里只消费。 */
/* 无课程时的整卡单一空态：替代原左右两栏各自为政的空态文字（2026-10-31 三轮评审） */
.cp-learn-empty {
  display: grid;
  place-items: center;
  min-height: 160px;
  padding: 24px 16px;
}
.cp-learn-empty .cp-none { margin: 0; }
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
  border-radius: var(--mk-radius-pill);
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
  border-radius: var(--mk-radius-xs);
  font-size: var(--mk-fs-micro);
  font-weight: 400;
  line-height: 18px;
  white-space: nowrap;
  background: var(--mk-surface-2);
  color: var(--mk-muted);
}
.cp-know-state[data-tone='warn'] { color: var(--mk-amber); }

/* ===== 课时总结 =====
   2026-12-09 框套框审计：原先整块是一张完整卡片（描边 + 圆角 + 白底 + overflow:hidden），
   嵌在「总结」页签那张 .mk-card 里——卡中卡。现在它只是卡内的一段：顶部 1px 线起头，
   段内的头/体/读数用既有细线分区，边界交给宿主卡。 */
.cp-lesson-wrapup {
  border-top: 1px solid var(--mk-line);
  padding-top: 10px;
  margin-bottom: 10px;
}
.cp-lesson-wrapup__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wf-space-2);
  flex-wrap: wrap;
  padding: 0 0 8px;
  background: transparent;
  border-bottom: 1px solid var(--mk-line);
}
.cp-lesson-wrapup__badge {
  font-size: var(--mk-fs-body);
  font-weight: 800;
  color: var(--mk-ink);
}
.cp-lesson-wrapup__badge.is-degraded { color: var(--mk-amber); }
.cp-lesson-wrapup.is-degraded .cp-lesson-wrapup__head {
  background: transparent;
  border-bottom-color: var(--mk-line);
}
.cp-lesson-wrapup__notice {
  margin: 0;
  padding: 8px 10px;
  border-radius: var(--mk-radius-sm);
  font-size: var(--mk-fs-micro);
  line-height: 1.6;
  color: var(--mk-amber);
  background: var(--mk-amber-bg);
}
.cp-lesson-wrapup__scores {
  display: flex;
  gap: var(--wf-space-2);
  flex-wrap: wrap;
}
.cp-lesson-wrapup__score {
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  color: var(--mk-muted);
  background: var(--mk-surface);
  padding: 2px 8px;
  border-radius: var(--mk-radius-xs);
  border: 1px solid var(--mk-line);
}
.cp-lesson-wrapup__score--primary {
  color: var(--mk-blue-text);
  border-color: rgba(47, 106, 224, 0.3);
  background: var(--mk-blue-bg);
}
.cp-lesson-wrapup__body {
  padding: 14px;
  display: grid;
  gap: var(--wf-space-4);
}
/* 桌面双栏：左读长文本（1.35fr），右放知识点 + 练习建议（至少 380px）。
   两栏都吃满卡宽，不再用 max-width 锁阅读区而在右缘留白。 */
.cp-lesson-wrapup__grid {
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) minmax(380px, 1fr);
  gap: var(--wf-space-8);
  align-items: stretch;
}
.cp-lesson-wrapup__col { display: grid; gap: var(--wf-space-4); min-width: 0; }
.cp-lesson-wrapup__col--side {
  padding-left: 24px;
  border-left: 1px solid var(--mk-line);
}
.cp-lesson-wrapup__section {
  display: grid;
  gap: var(--wf-space-1);
}
@media (max-width: 1180px) {
  .cp-lesson-wrapup__grid { grid-template-columns: minmax(0, 1fr); gap: var(--wf-space-4); }
  .cp-lesson-wrapup__col--side { padding-left: 0; border-left: 0; padding-top: 14px; border-top: 1px solid var(--mk-line); }
}
.cp-lesson-wrapup__section-title {
  font-size: var(--mk-fs-micro);
  font-weight: 800;
  color: var(--mk-faint);
  letter-spacing: 0.04em;
  }
.cp-lesson-wrapup__text {
  margin: 0;
  font-size: var(--mk-fs-micro);
  color: var(--mk-ink);
  line-height: 1.7;
  white-space: pre-wrap;
}
.cp-lesson-wrapup__takeaways {
  margin: 0;
  padding-left: 18px;
  display: grid;
  gap: 3px;
}
.cp-lesson-wrapup__takeaways li {
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
  line-height: 1.5;
}

/* 知识点：概念名居左，状态 / 120px 条 / 百分比贴右缘排成单行。
   旧版条整行铺在名字下方，右栏宽 492px 时条只占 220px，右侧空出近三分之一屏。 */
.cp-lesson-wrapup__kp {
  display: flex;
  align-items: center;
  gap: var(--wf-space-2);
  min-width: 0;
  padding: 9px 0;
}
.cp-lesson-wrapup__kp + .cp-lesson-wrapup__kp { border-top: 1px solid var(--mk-line); }
/* 带「证据未核实」的行比常规行多一枚 79px 徽标：宽屏（右栏 ≥446px）仍单行；
   1536 等窄桌面若继续挤一行会把概念名压成 4 行，改概念名独占首行、徽标与读数排第二行。 */
@media (max-width: 1700px) {
  .cp-lesson-wrapup__kp.is-unverified { flex-wrap: wrap; row-gap: var(--wf-space-1); }
  .cp-lesson-wrapup__kp.is-unverified > .cp-lesson-wrapup__kp-name { flex: 1 1 100%; }
}
.cp-lesson-wrapup__kp-name {
  flex: 1 1 auto;
  min-width: 0;
  font-size: var(--mk-fs-micro);
  color: var(--mk-ink);
  font-weight: 600;
  line-height: 1.5;
}
.cp-lesson-wrapup__kp-val {
  flex: none;
  min-width: 36px;
  text-align: right;
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
  font-variant-numeric: tabular-nums;
}
.cp-lesson-wrapup__kp-bar { flex: 0 0 120px; width: 120px; }
.cp-lesson-wrapup__kp-status {
  flex: none;
  white-space: nowrap;
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  padding: 1px 8px;
  border-radius: var(--mk-radius-xs);
}
/* 颜色由 .cp-know-state[data-tone] 统一给出（与学习页本课状态胶囊同一套软胶囊） */
.cp-lesson-wrapup__kp-unverified {
  flex: none;
  white-space: nowrap;
  font-size: var(--mk-fs-micro);
  padding: 1px 8px;
  border-radius: var(--mk-radius-xs);
  background: var(--mk-surface-2);
  color: var(--mk-faint);
}
/* 进度条本体已走 .mk-minibar（尺寸/轨道/填充/暗色都在原语里），此处不再重写 */

/* 学习评估：亮点 / 改进两条独立行，用极淡底色 + 左缘色条区分。 */
.cp-lesson-wrapup__eval-block {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: var(--wf-space-2);
  align-items: start;
  padding: 2px 0;
  background: transparent;
}
.cp-lesson-wrapup__eval-block--good,
.cp-lesson-wrapup__eval-block--warn { background: transparent; }
/* 学习评估：亮点 / 改进两条独立行。
   2026-12-05 Quiet UI：原「亮绿底亮点 + 亮黄底改进」是两块实心彩标，在总结页刷成一片荧光。
   评估是正文不是告警——现在两条都用 1px 中性细框 + 中性字，靠「亮点 / 改进」这两个词
   本身区分语义，不再靠颜色。 */
.cp-lesson-wrapup__eval-label {
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  padding: 1px 8px;
  border: 1px solid var(--mk-line);
  border-radius: var(--mk-radius-sm);
  text-align: center;
  height: fit-content;
  white-space: nowrap;
  color: var(--mk-muted);
  background: transparent;
}
/* 改进项保留一点点琥珀：它是唯一「可以更好」的提示，但只染字不铺底 */
.cp-lesson-wrapup__eval-label--good { border-color: var(--mk-line); }
.cp-lesson-wrapup__eval-label--warn { border-color: var(--mk-line); color: var(--mk-amber); }

/* 底部元信息 */
.cp-lesson-wrapup__meta-row {
  display: flex;
  gap: var(--wf-space-3);
  flex-wrap: wrap;
  font-size: var(--mk-fs-micro);
  color: var(--mk-faint);
  padding-top: 4px;
  border-top: 1px solid var(--mk-line);
}
.cp-lesson-head__main { display: flex; align-items: baseline; gap: var(--wf-space-2); flex-wrap: wrap; min-width: 0; }
.cp-lesson-head__main strong { font-size: var(--mk-fs-body); }
/* 里程碑副标题独立一行（2026-10-31 外部评审）：不再与标题抢同一行 */
.cp-lesson-head__ms { display: block; margin-top: 2px; font-size: var(--mk-fs-micro); color: var(--mk-faint); }
.cp-lesson-head__count {
  justify-self: start; margin-top: 4px; padding: 1px 7px; border-radius: var(--mk-radius-pill);
  border: 1px solid var(--mk-line); background: var(--mk-surface);
  font-size: var(--mk-fs-micro); font-weight: 700; color: var(--mk-muted);
}
.cp-lesson-head__state { padding: 2px 9px; border-radius: var(--mk-radius-xs); font-size: var(--mk-fs-micro); font-weight: 800; background: var(--mk-surface-2); color: var(--mk-muted); }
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






/* ===== 总结页：左课表 / 右正文（2026-11-30 与「学习」页签同一双栏手感） =====
   左侧列全路径课程，已有总结的可点、未生成的置灰；右侧只展示选中课的评估与总结。
   不再用顶部横排标签：3 节课标题就开始截断，7 节课只能折行或横向溢出。
   2026-12-05：与「学习」页签统一为整页单层滚动 + 左目录吸顶。
   此前外框 height:auto 且无兜底，切到只有几行字的降级总结时整卡缩到半屏、下面空出大片底灰，
   每切一节课外框都在上下跳。min-height 兜住视口底线，内容长时自然延展。 */
.cp-wrapup-layout {
  display: grid;
  grid-template-columns: 240px minmax(0, 1fr);
  gap: 0;
  align-items: start;
  /* 只写 vh：`min(800px, 100%)` 里的 100% 相对父级（高度 auto → 解析成 auto）等于没兜住，
     实测极短总结仍会塌到 340px。280px ≈ 顶栏 + hero + 步条，与四页签共用的外壳同一条口径。 */
  min-height: calc(100vh - 280px);
}
.cp-wrapup-layout--notree { grid-template-columns: minmax(0, 1fr); }
/* 课次栏（CockpitLessonTree）的选中/完成语法与学习页共用，本页不再覆写。
   左目录吸顶：往下翻长总结时课次表常驻可见，不再随正文滚飞。 */
.cp-wrapup-tree {
  background: transparent;
  position: sticky;
  top: 16px;
  max-height: calc(100vh - 96px);
  overflow-y: auto;
}
/* 右正文不再自带滚动与滚动隔离（2026-12-05）：滚轮交给页面主容器，
   鼠标停在哪一栏都能顺畅滚完整页——此前 contain 会把滚轮吞在栏内。 */
.cp-wrapup-pane {
  min-width: 0;
  display: grid;
  align-content: start;
}
.cp-wrapup-detail { padding: 12px 20px 16px; }
/* 右侧正文顶部补一行课名：左侧课表选中项之外，总结正文自身也说明「看的是哪一课」 */
.cp-wrapup-lesson {
  padding: 12px 20px 0;
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  color: var(--mk-muted);
}
/* 总结出处（2026-12-12）：总结未必由当前查看的课堂产出——同一节课常有重开后的空会话。
   来源课堂时间单独一行弱化显示；课名本身可能很长，挤在同一行会在窄屏折成孤字。 */
.cp-wrapup-lesson__src {
  display: block;
  margin-top: 2px;
  font-weight: 400;
  color: var(--mk-faint);
}
.cp-wrapup-detail .cp-lesson-wrapup { margin-bottom: 0; }

/* 路径调整建议卡（2026-12-05 归位）：1px 中性细框，只有状态词带色。
   它是这节课的产物，长在这节课的总结里——不再横跨四阶段当全局黄条。 */
.cp-advcard {
  margin: 10px 20px 0;
  padding: 10px 12px;
  border: 1px solid var(--mk-line);
  border-radius: var(--mk-radius-md);
  background: transparent;
  display: grid;
  gap: var(--wf-space-2);
}
.cp-advcard__head {
  display: flex; align-items: baseline; gap: var(--wf-space-2); flex-wrap: wrap;
}
/* 出处是本卡的身份：比正文略重，但不抢标题 */
.cp-advcard__origin {
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  color: var(--mk-muted);
  font-variant-numeric: tabular-nums;
}
/* 处理状态：唯一带色的元素。待确认用琥珀，已采纳用中性（已办完不用催），
   已确认待重排保留琥珀（还差一步），保持原计划用灰（是结论不是待办）。 */
.cp-advcard__status {
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  color: var(--mk-faint);
  padding: 0 6px;
  border-radius: var(--mk-radius-xs);
  background: var(--mk-surface-2);
}
.cp-advcard__status--pending,
.cp-advcard__status--adopt_pending { color: var(--mk-amber); }
.cp-advcard__title {
  margin: 0;
  font-size: var(--mk-fs-body);
  font-weight: 600;
  color: var(--mk-ink);
}
.cp-advcard__body {
  margin: 0;
  font-size: var(--mk-fs-micro);
  line-height: 1.7;
  color: var(--mk-muted);
}
/* 学习者侧动作作为补充事实（与运营视角状态不是一回事，二者并存） */
.cp-advcard__foot {
  font-size: var(--mk-fs-micro);
  color: var(--mk-faint);
}
/* 评估与控制态（2026-11-30）：四格核心指标 + 单行控制键值。
   主值放大加粗做视觉锚点；统计/偏差降为浅灰副行，不再把三个数写成一条长句。 */
.cp-state {
  display: grid;
  gap: var(--wf-space-3);
  padding: 16px 20px;
  border-bottom: 1px solid var(--mk-line);
}
.cp-state__head { display: flex; align-items: baseline; justify-content: space-between; gap: var(--wf-space-2); flex-wrap: wrap; }
.cp-state__title { font-size: var(--mk-fs-micro); font-weight: 800; color: var(--mk-faint); letter-spacing: 0.04em; }
/* 四格指标收成一条白底读数带：外框 1px，内部仅用 3 条竖线均分。
   单格不再各自套灰底小卡（2026-12-03 材质收口：白卡内不铺大面积灰块）。 */
.cp-state__metrics {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 0;
  border: 1px solid var(--mk-line);
  border-radius: var(--mk-radius-xl);
  background: var(--mk-surface);
  overflow: hidden;
}
.cp-metric {
  display: grid;
  gap: var(--wf-space-1);
  min-width: 0;
  padding: 12px 16px;
  border: 0;
  border-left: 1px solid var(--mk-line);
  border-radius: 0;
  background: transparent;
}
.cp-metric:first-child { border-left: 0; }
.cp-metric__head { display: flex; align-items: center; gap: var(--wf-space-2); min-width: 0; }
.cp-metric__label { font-size: var(--mk-fs-micro); font-weight: 700; color: var(--mk-muted); }
.cp-metric__tier {
  flex: none;
  padding: 0 7px;
  border-radius: var(--mk-radius-xs);
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  color: var(--mk-blue-text);
  background: var(--mk-blue-bg);
}
.cp-metric__value {
  font-size: var(--mk-fs-metric);
  line-height: 1;
  font-weight: 800;
  color: var(--mk-ink);
  font-variant-numeric: tabular-nums;
}
.cp-metric__note {
  min-height: 1.5em;
  font-size: var(--mk-fs-micro);
  color: var(--mk-faint);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
/* 控制键值：白底文本行，项间用 1px 竖线分隔；不再整条铺灰底。 */
.cp-state__control {
  display: flex;
  align-items: center;
  gap: 0;
  flex-wrap: wrap;
  padding: 9px 0;
  border: 0;
  border-top: 1px solid var(--mk-line);
  border-bottom: 1px solid var(--mk-line);
  border-radius: 0;
  background: transparent;
}
.cp-state__kv { display: inline-flex; align-items: baseline; gap: var(--wf-space-1); flex: 1 1 0; min-width: 96px; padding: 0 16px; }
.cp-state__kv:first-child { padding-left: 0; }
.cp-state__kv + .cp-state__kv { border-left: 1px solid var(--mk-line); }
.cp-state__k { font-size: var(--mk-fs-micro); color: var(--mk-faint); }
.cp-state__v { font-size: var(--mk-fs-micro); font-weight: 700; color: var(--mk-ink); }
.cp-state__flag {
  flex: none;
  margin-left: auto;
  padding: 1px 8px;
  border-radius: var(--mk-radius-xs);
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  color: var(--mk-amber);
  background: var(--mk-amber-bg);
}
@media (max-width: 900px) {
  .cp-state__metrics { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .cp-metric:nth-child(3) { border-left: 0; }
  .cp-metric:nth-child(n + 3) { border-top: 1px solid var(--mk-line); }
}

.cp-wrapup-cards {
  display: grid;
  gap: var(--wf-space-3);
  padding: 16px 20px;
}
.cp-wrapup-card {
  display: flex;
  gap: var(--wf-space-3);
  padding: 14px 16px;
  border: 1px solid var(--mk-line);
  border-radius: var(--mk-radius-xl);
  background: var(--mk-surface-2);
  transition: border-color 0.12s ease;
}
.cp-wrapup-card:hover { border-color: rgba(47, 106, 224, 0.25); }
.cp-wrapup-card__icon {
  /* 图标从 emoji 字（font-size 20px）改为 lucide 线性图标：色块尺寸不变，
     字色改蓝档（--mk-blue 压 --mk-blue-bg 实测 4.4:1，非文本图形需 3:1） */
  color: var(--mk-blue-text);
  width: 36px;
  height: 36px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--mk-radius-sm);
  background: var(--mk-blue-bg);
  flex-shrink: 0;
}
.cp-wrapup-card__body { display: grid; gap: var(--wf-space-1); min-width: 0; }
.cp-wrapup-card__label { font-size: var(--mk-fs-micro); font-weight: 800; color: var(--mk-faint); letter-spacing: 0.04em; }
.cp-wrapup-card__text { margin: 0; font-size: var(--mk-fs-micro); color: var(--mk-ink); line-height: 1.7; white-space: pre-wrap; word-break: break-word; }

.cp-wrapup-sections {
  display: grid;
  gap: var(--wf-space-3);
  padding: 0 20px 16px;
}
.cp-wrapup-section {
  display: grid;
  gap: var(--wf-space-1);
  padding: 12px 14px;
  border: 1px solid var(--mk-line);
  border-radius: var(--mk-radius-xl);
  background: var(--mk-table-head-bg);
}
.cp-wrapup-section__label { font-size: var(--mk-fs-micro); font-weight: 800; color: var(--mk-faint); letter-spacing: 0.04em; }
.cp-wrapup-section__text { margin: 0; font-size: var(--mk-fs-micro); line-height: 1.7; white-space: pre-wrap; color: var(--mk-ink); }
.cp-wrapup__json { margin: 0; font-size: var(--mk-fs-micro); line-height: 1.6; white-space: pre-wrap; word-break: break-word; font-family: var(--mk-mono); color: var(--mk-muted); max-height: 240px; overflow: auto; }

.cp-wrapup-footer {
  display: flex;
  align-items: center;
  gap: var(--wf-space-2);
  padding: 10px 20px 16px;
  border-top: 1px solid var(--mk-line);
  margin: 0 20px;
}
.cp-wrapup-footer .mk-badge { margin: 0; }

/* Raw data */
/* 原始数据弹层（2026-11-30）：入口从每页签底部的数据包横条收进页头，弹层放宽加高——
   15,000+ 字符的整包 JSON 在旧 900px / 33 行窗口里只能看几行。 */
.cp-rawview.mk-modal__panel { width: min(1120px, 96vw); max-width: none; }
.cp-rawview .mk-modal__body { min-height: 0; display: flex; }
.cp-rawview__head { display: flex; align-items: baseline; gap: var(--wf-space-2); min-width: 0; }
.cp-rawview__meta { color: var(--mk-faint); font-size: var(--mk-fs-micro); }
.cp-rawview__pre {
  margin: 0; padding: 12px; border-radius: var(--mk-radius-sm); background: var(--mk-code-bg); color: var(--mk-code-fg);
  /* 不折行（pre）：pre-wrap + break-all 会把超长字符串从第 0 列接着排，JSON 的缩进层级
     因此整段失真——排查时最需要的正是层级。超长行走横向滚动。
     上限取行高（10.5×1.6=16.8px）的整数倍，避免最后一行被下缘横向切成半截字；
     scrollbar-width: auto 让「下面还有」有可见的滚动条，而不是像内容到此为止。 */
  font: 11px/1.65 var(--mk-mono);
  flex: 1;
  max-height: 62vh;
  overflow: auto;
  white-space: pre;
  scrollbar-width: auto;
  overscroll-behavior: contain;
}

/* 终局评估样式已随裁判独立面移除（2026-09-27） */

/* ===== Trace panels ===== */
.cp-trace-panel {
  border: 1px solid var(--mk-line); border-radius: var(--mk-radius-sm); background: var(--mk-surface-2);
}
.cp-trace-panel > summary {
  list-style: none; cursor: pointer; padding: 8px 12px; display: flex; align-items: center;
  justify-content: space-between; gap: var(--wf-space-2); font-size: var(--mk-fs-micro); font-weight: 700; color: var(--mk-ink); user-select: none;
}
.cp-trace-panel > summary::-webkit-details-marker { display: none; }
.cp-trace-panel > summary::before { content: '▸'; font-size: var(--mk-fs-micro); color: var(--mk-faint); margin-right: 4px; }
.cp-trace-panel[open] > summary::before { content: '▾'; }
.cp-trace-panel > summary code { font-size: var(--mk-fs-micro); color: var(--mk-faint); }
.cp-trace-list { list-style: none; margin: 0; padding: 0 12px 12px; max-height: 360px; overflow-y: auto; overscroll-behavior: contain; display: grid; gap: var(--wf-space-2); }
.cp-trace-list > li { padding: 7px 10px; border: 1px solid var(--mk-line); border-radius: var(--mk-radius-sm); background: var(--mk-surface); display: grid; gap: var(--wf-space-1); }
.cp-trace-list__head { display: flex; flex-wrap: wrap; align-items: center; gap: var(--wf-space-1); font-size: var(--mk-fs-micro); }
.cp-trace-list__seq { font-variant-numeric: tabular-nums; color: var(--mk-faint); font-weight: 700; }
.cp-trace-list__head time { color: var(--mk-faint); font-variant-numeric: tabular-nums; }
.cp-trace-list__id { font-size: var(--mk-fs-micro); color: var(--mk-faint); }
.cp-trace-list__stage { padding: 1px 6px; border-radius: var(--mk-radius-sm); font-size: var(--mk-fs-micro); font-weight: 700; background: var(--mk-blue-bg); color: var(--mk-accent-deep); }
.cp-trace-list__stage[data-stage='learning'] { background: var(--mk-green-bg); color: var(--mk-green); }
.cp-trace-list__emotion, .cp-trace-list__transition { padding: 1px 7px; border-radius: var(--mk-radius-sm); font-size: var(--mk-fs-micro); background: var(--mk-surface-2); color: var(--mk-muted); }
.cp-trace-list__degraded { padding: 1px 7px; border-radius: var(--mk-radius-sm); font-size: var(--mk-fs-micro); background: var(--mk-red-bg); color: var(--mk-red); }
.cp-trace-list__focus, .cp-trace-list__reason { font-size: var(--mk-fs-micro); color: var(--mk-muted); }
/* 2026-12-13 字体复核：信号原文是中文短句，italic 在中文里只能靠合成倾斜，
   笔画会发虚；弱化交给 faint 颜色，不再用假斜体。 */
.cp-trace-list__signal { font-size: var(--mk-fs-micro); color: var(--mk-faint); }
.cp-trace-list__metrics { display: flex; flex-wrap: wrap; gap: var(--wf-space-1); }
.cp-trace-list__metrics > span { display: inline-flex; align-items: baseline; gap: 3px; padding: 1px 7px; background: var(--mk-surface-2); border-radius: var(--mk-radius-sm); font-size: var(--mk-fs-micro); }
.cp-trace-list__metrics code { font-size: var(--mk-fs-micro); color: var(--mk-faint); }
.cp-trace-list__metrics strong { font-variant-numeric: tabular-nums; color: var(--mk-ink); }
.cp-trace-list__kv { display: flex; flex-wrap: wrap; gap: var(--wf-space-1); }
.cp-trace-list__kv > span { display: inline-flex; align-items: baseline; gap: var(--wf-space-1); padding: 1px 8px; border-radius: var(--mk-radius-sm); background: var(--mk-surface-2); font-size: var(--mk-fs-micro); max-width: 100%; }
.cp-trace-list__kv code { flex: 0 0 auto; color: var(--mk-faint); }
.cp-trace-list__kv strong { color: var(--mk-ink); font-weight: 600; word-break: break-all; }
.cp-trace-list__raw { font-size: var(--mk-fs-micro); }
.cp-trace-list__raw summary { cursor: pointer; color: var(--mk-faint); font-weight: 600; user-select: none; }
.cp-trace-list__raw .cp-trace-list__body { margin-top: 4px; }
.cp-trace-list__flags { display: flex; flex-wrap: wrap; gap: var(--wf-space-1); }
.cp-trace-list__flags > span { padding: 1px 7px; border-radius: var(--mk-radius-sm); font-size: var(--mk-fs-micro); background: var(--mk-surface-2); color: var(--mk-faint); border: 1px solid transparent; }
.cp-trace-list__flags > span.active { background: var(--mk-blue-bg); color: #0958d9; border-color: #91caff; }
.cp-trace-list__blockers { display: flex; flex-wrap: wrap; align-items: center; gap: var(--wf-space-1); font-size: var(--mk-fs-micro); color: var(--mk-muted); }
.cp-trace-list__blocker { padding: 1px 7px; background: var(--mk-amber-bg); color: var(--mk-amber); border-radius: var(--mk-radius-sm); }
.cp-trace-list__body { margin: 4px 0 0; padding: 6px 8px; background: var(--mk-surface-2); border-radius: var(--mk-radius-xs); font-size: var(--mk-fs-micro); line-height: 1.5; color: var(--mk-muted); white-space: pre-wrap; word-break: break-word; max-height: 160px; overflow-y: auto; }
/* 抽屉内的诊断轨迹（2026-12-09 抽屉审计）：外层 .cp-logdrawer__body 已经是滚动容器，
   每条轨迹再限高 160px + 内滚就是第二层套娃。抽屉里取消内滚，限高只留给右栏窄档。 */
.cp-logdrawer .cp-trace-list__body { max-height: none; overflow-y: visible; }

/* Timeline */
.cp-timeline__kind {
  padding: 1px 6px; border-radius: var(--mk-radius-sm); font-size: var(--mk-fs-micro); font-weight: 700; background: var(--mk-surface-2); color: var(--mk-muted); white-space: nowrap;
}
.cp-timeline__kind[data-kind='referee'] { background: var(--mk-red-bg); color: var(--mk-red-strong); }
.cp-timeline__kind[data-kind='private'] { background: #f5f3ff; color: #6d28d9; }
.cp-timeline__kind[data-kind='log'] { background: var(--mk-blue-bg); color: var(--mk-accent-deep); }
.cp-timeline__kind[data-kind='goal'] { background: #faf5ff; color: #7c3aed; }
.cp-timeline__kind[data-kind='path'] { background: var(--mk-amber-bg); color: #c2410c; }
.cp-timeline__kind[data-kind='teaching'] { background: var(--mk-green-bg); color: var(--mk-green); }
.cp-timeline__kind[data-kind='evidence'] { background: #ecfeff; color: #0e7490; }
.cp-timeline__stage { padding: 1px 6px; border-radius: var(--mk-radius-sm); font-size: var(--mk-fs-micro); font-weight: 700; background: var(--mk-blue-bg); color: var(--mk-accent-deep); white-space: nowrap; }
.cp-timeline__stage[data-stage='learning'], .cp-timeline__stage[data-stage='teaching'] { background: var(--mk-green-bg); color: var(--mk-green); }
.cp-timeline__stage[data-stage='goal'] { background: #faf5ff; color: #7c3aed; }
.cp-timeline__stage[data-stage='path'] { background: var(--mk-amber-bg); color: #c2410c; }
.cp-timeline__title { color: var(--mk-ink); font-weight: 600; word-break: break-word; }
.cp-timeline__detail { margin: 0; font-size: var(--mk-fs-micro); color: var(--mk-muted); line-height: 1.6; word-break: break-word; }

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
  .cp-btn { font-size: var(--mk-fs-body); padding: 9px 16px; }
  .cp-btn--sm { font-size: var(--mk-fs-micro); padding: 6px 12px; }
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
  .cp-btn { font-size: var(--mk-fs-body); padding: 11px 20px; }
  .cp-btn--sm { font-size: var(--mk-fs-micro); padding: 7px 14px; }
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
.cp.mk-page--fill > .cp-hero,
.cp.mk-page--fill > .cp-advisory,
.cp.mk-page--fill > .cp-console,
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
}
</style>
