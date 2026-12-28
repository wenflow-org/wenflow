<template>
  <div class="mk-page mk-page--fill cp" :class="{ 'cp--stage-flow': activeTab === 'learning' || activeTab === 'wrapup' }">

    <section v-if="sessionLoadFailed && !session" class="mk-card cp-load-error">
      <MkEmptyState
        tone="error" title="会话数据加载失败" description="暂时无法获取这节会话的数据，请重试。"
        action-text="重试" action-busy-text="重试中…" :action-busy="retrying" @action="retrySessionLoad"
      />
    </section>
    <template v-else>

    <section class="mk-card cp-headpanel">

    <MkDetailHero class="cp-hero" :avatar="heroAvatar" :title="heroTitle" :sub="heroSub" :tone="isRealMode ? 'default' : 'learner'">
      <template #pills>

        <span class="mk-badge" :class="`mk-badge--${heroStatusTone}`" :title="statusTitle">{{ heroStatusText }}</span>

        <span
          v-if="heroUsesPathTitle && pathProgressText && !pathProgressRepeatedInStepper"
          class="mk-badge mk-badge--muted"
          :title="`路径进度按课次（子任务）统计，与「阶段推进」学习格同源：${pathProgressText}`"
        >路径 {{ pathProgressText }}</span>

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

<span v-if="isRealMode" class="mk-badge mk-badge--muted" :title="statusTitle">{{ modeText }}</span>

      </template>
      <template #actions>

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

          <button
            v-if="retryableFinalization"
            type="button"
            class="mk-btn"
            title="这条会话的结算停在失败态：打开运维工具并预填会话 ID，按失败步骤重试结算"
            @click="goFinalizationRetry"
          >结算重试</button>

        </template>

        <button
          v-if="!isRealMode && isBlackbox && isTerminal"
          type="button"
          class="mk-btn"
          title="裁判终局评审 + 角色保真审计"
          @click="goSessionAudit"
        >评审报告</button>

        <button
          v-if="!isRealMode && isBlackbox && isTerminal"
          type="button"
          class="mk-btn"
          :disabled="busy"
          :title="blackboxRerunTitle"
          @click="act('rerun')"
        >按原输入重跑</button>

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

    <div v-if="extensionRuntime" class="cp-advisory" role="note">
      <span class="mk-badge mk-badge--info">延伸中</span>
      <span class="cp-advisory__text">已进行 {{ extensionRuntime.turns }}/{{ extensionRuntime.maxTurns }} 回合 · 正课已达标，本任务暂不结算</span>
    </div>

    <div v-if="extensionObservability" class="cp-advisory" role="note">
      <span class="mk-badge mk-badge--info">延伸学观测</span>
      <span class="cp-advisory__text">
        {{ extensionObservability.turnCount }} 轮<template v-if="extensionObservability.sessionLss != null"> · LSS {{ scoreText(extensionObservability.sessionLss) }}</template><template v-if="extensionObservability.sessionLf != null"> · LF {{ scoreText(extensionObservability.sessionLf) }}</template><template v-if="extensionObservability.learnedConcepts.length"> · 已掌握 {{ extensionObservability.learnedConcepts.slice(0, 4).join('、') }}{{ extensionObservability.learnedConcepts.length > 4 ? ' 等' : '' }}</template>
      </span>
    </div>

    <div v-if="stuckAttribution" class="cp-advisory" role="note" :title="stuckAttribution.at ? `记录时间：${stuckAttribution.at}` : undefined">
      <span class="mk-badge mk-badge--warn">无响应归因</span>
      <span class="cp-advisory__text">共 {{ stuckAttribution.count }} 次<template v-if="stuckAttribution.turn"> · 第 {{ stuckAttribution.turn }} 回合</template><template v-if="stuckAttribution.reason"> · {{ stuckAttribution.reason }}</template></span>
    </div>

<div v-if="timeoutReadout" class="cp-advisory" role="note">
      <span class="mk-badge mk-badge--warn">授课超时</span>
      <span class="cp-advisory__text">{{ timeoutReadout }}</span>
    </div>

<div v-if="!isRealMode && !(isBlackbox && isTerminal)" class="cp-console">
      <div class="cp-console__actions">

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

        <template v-if="!isRealMode && !isBlackbox && activeTab === 'goal'">
          <button type="button" class="mk-btn" :disabled="goalStepDisabled" :title="goalStepTitle" @click="act('step')">推进一步</button>
          <button type="button" class="mk-btn" :disabled="goalAutoDisabled" :title="goalAutoTitle" @click="act('auto')">自动推进目标</button>
          <button type="button" class="mk-btn" :disabled="advancePathDisabled" :title="advancePathTitle" @click="act('advancePath')">生成路径</button>
          <button v-if="goalConverged" type="button" class="mk-btn" @click="selectStageTab('path')">前往路径 →</button>
        </template>
        <template v-if="!isRealMode && !isBlackbox && activeTab === 'path'">
          <button type="button" class="mk-btn" :disabled="advancePathDisabled" :title="advancePathTitle" @click="act('advancePath')">生成路径</button>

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

            <button v-if="!isInterruptedTerminal" type="button" class="mk-btn" :disabled="resetLearningDisabled" :title="resetLearningTitle" @click="act('resetLearn')">重开本课</button>
          </template>
        </template>
        <template v-if="!isRealMode && !isBlackbox && activeTab === 'wrapup'">
          <button v-if="!hasWrapup" type="button" class="mk-btn" :disabled="wrapupDisabled" :title="wrapupTitle" @click="act('wrapup')">生成终局总结</button>
        </template>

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

            <button type="button" class="mk-btn mk-btn--danger" :disabled="busy" title="终止当前黑盒实验：公开轨迹与评估保留，不可撤销" @click="act('abandon')">终止实验</button>
          </template>
        </template>

        <span v-if="isBlackbox && !isTerminal" class="cp-console__note">{{ blackboxControlNote }}</span>
      </div>
    </div>

    </section>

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

    <div class="cp-body" :class="{ 'cp-body--solo': !showSidebar }">

      <main class="cp-main">

<section v-if="activeTab === 'path'" role="tabpanel" :id="`cp-tabpanel-path`" :aria-labelledby="`cp-tab-path`" class="mk-card">
          <div v-if="hasPath && pathId" class="cp-stage-meta cp-stage-meta--tools">

            <span class="cp-path-head-right">
              <span v-if="hasPath && pathId" class="cp-path-acts" data-path-acts></span>
            </span>
          </div>
          <div v-if="!session" class="cp-cardbody">
            <MkSkeleton variant="rows" :count="2" :h="40" :radius="8" />
          </div>
          <template v-else>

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

<section v-if="activeTab === 'goal'" role="tabpanel" :id="`cp-tabpanel-goal`" :aria-labelledby="`cp-tab-goal`" class="mk-card">

          <div class="cp-goal-grid" :class="{ 'cp-goal-grid--solo': !goalUnderstanding && !goalProposal && !goalUnderstood && !realMaterials.length }">
            <div class="cp-goal-convo">

              <div class="cp-transcripts cp-transcripts--free" :class="{ 'cp-transcripts--review': isRealMode }">

                <MkSkeleton v-if="!session" variant="rows" :count="3" :h="36" :radius="8" />
                <template v-else>
                  <template v-for="(message, index) in goalConversationMessages" :key="`goal-${index}`">
                    <article
                      v-if="!learnerOnly || message.role !== 'assistant'"
                      class="cp-transcript__message cp-goal-msg"
                      :class="message.role === 'assistant' ? 'is-teacher' : 'is-learner'"
                    >
                      <div class="cp-msg__body">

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

                <p v-if="pathDeadline.text" class="cp-goal-panel__deadline">截止 {{ pathDeadline.text }}</p>
              </aside>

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

<SessionTurnsTable
          v-if="!isRealMode && activeTab === 'goal' && turnRowsShown.length"
          :has-session="Boolean(session)"
          :rows="turnRowsShown"
          :has-time="turnRowsHaveTime"
        />

<section v-if="activeTab === 'learning'" role="tabpanel" :id="`cp-tabpanel-learning`" :aria-labelledby="`cp-tab-learning`" class="mk-card">

          <CockpitEmpty
            v-if="stepState('learning') === 'idle'"
            title="学习者尚未开始首节课"
            description="开课后，这里会显示课堂实录与作答回放。"
          />

          <CockpitEmpty
            v-else-if="!lessonTree.length && !learnTimeline.length"
            title="尚未生成课程"
            :description="isRealMode ? '该真实会话暂无关联课程，生成学习路径并启动教学后会显示在这里。' : isBlackbox && isTerminal ? '本次黑盒运行已结束，未生成课程。' : isBlackbox ? '运行进入学习阶段后，课程目录与课堂实录会显示在这里。' : '生成学习路径并启动教学后，课程目录与课堂实录会显示在这里。'"
          />

          <div v-else class="cp-learn-grid" :class="{ 'cp-learn-grid--notree': !lessonTree.length }">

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

            <div class="cp-learn-work">
            <div class="cp-learn-chat" :class="{ 'cp-learn-chat--review': isRealMode }">
              <div v-if="viewedLesson" class="cp-lesson-head">
                <div class="cp-lesson-head__main">
                  <span v-if="viewedLesson.state !== 'done'" class="cp-lesson-head__state" :data-state="viewedLesson.state">{{ lessonStateLabel(viewedLesson.state) }}</span>
                  <strong>第 {{ lessonNumber(viewedLesson.taskId) }} 课 · {{ viewedLesson.title }}</strong>
                  <span v-if="viewedLesson.state === 'done'" class="visually-hidden">已完成</span>
                </div>

                <span v-if="viewedLesson.milestone" class="cp-lesson-head__ms">{{ viewedLesson.milestone }}</span>
                <span v-if="learnTimeline.length" class="cp-lesson-head__count">完整对话 · {{ learnTimeline.length }} 条</span>

                <button
                  v-if="viewedLesson.hasAdvisory"
                  type="button"
                  class="cp-lesson-head__adv"
                  :title="ADVISORY_STATUS_TEXT[viewedLesson.advisoryStatus] || '待确认'"
                  @click="jumpToAdvisoryLesson(viewedLesson)"
                >本课后有 1 条路径调整建议 · <span class="cp-lesson-head__adv-link">看总结 →</span></button>
              </div>

              <div v-if="viewedLesson || knowledgeRows.length" class="cp-lesson-bar" aria-label="本课状态与阶段进度">
                <span class="cp-lesson-bar__label">本课知识状态</span>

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

                <button v-if="viewedLesson && viewedLessonHasSummary" type="button" class="mk-link cp-lesson-bar__link" @click="openViewedLessonWrapup">查看本课总结 →</button>
                <span v-else-if="viewedLesson" class="cp-lesson-bar__note">本课尚未生成总结</span>
              </div>

              <MkSkeleton v-if="teachingDetailLoading" variant="rows" :count="3" :h="12" :radius="4" />

              <template v-if="learnTimeline.length">
                <template v-for="entry in learnTimeline" :key="entry.key">
                  <div v-if="learnStageByKey.get(entry.key)" class="cp-stage">
                    <span class="cp-stage__dot" aria-hidden="true"></span>
                    <span class="cp-stage__label">{{ learnStageByKey.get(entry.key) }}</span>
                  </div>
                  <article v-if="entry.message" class="cp-transcript__message" :class="entry.message.role === 'assistant' ? 'is-teacher' : (isRealMode ? 'is-learner is-real-learner' : 'is-learner')">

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

                  <div v-else-if="entry.checkpoint" class="cp-checkpoint cp-checkpoint--inline">

                    <div class="cp-checkpoint__meta">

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

</main>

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

<SessionMaterialModal
      :material-view="materialView"
      :close-material-view="closeMaterialView"
      :retry-material-view="retryMaterialView"
    />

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
import SessionTurnsTable from './session-cockpit/SessionTurnsTable.vue'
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

.cp {
  gap: 0;
  --cp-class-h: clamp(560px, calc(100dvh - 140px), 1100px);
}
.cp-load-error { flex: 1 1 auto; display: flex; align-items: center; justify-content: center; min-height: 60vh; }

.cp.mk-page--fill {
  height: auto;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
}

.cp-hero__danger-sep {
  width: 1px;
  height: 18px;
  flex: none;
  background: var(--mk-line);
}

/* ===== 统一控制台（阶段 tab + 该阶段操作，置顶汇聚） ===== */

.cp-advisory {
  display: flex; align-items: baseline; gap: var(--wf-space-2);
  margin: 12px 0 0; padding: 10px 12px;
  border-radius: var(--wf-radius-md);
  background: var(--mk-amber-bg); color: var(--mk-amber);
  font-size: var(--mk-fs-micro); line-height: 1.65;
}

.cp-advisory__text { min-width: 0; flex: 1 1 auto; }

.cp-advisory .mk-badge { flex: none; }

.cp-headpanel {
  flex: 0 0 auto;
  margin: 0 0 2px;
  padding: 16px 20px;
}

.cp-headpanel:has(> .cp-console) { padding-bottom: 0; }
.cp-headpanel > .cp-hero { margin: 0; }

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

.cp-hero { margin: 0 2px; }

.cp-hero__id { font-size: var(--mk-fs-micro); font-weight: 400; color: var(--mk-muted); }

.cp-cardbody { padding: 14px 16px 16px; }

.cp-path-head-right { display: inline-flex; align-items: center; gap: var(--wf-space-2); }
.cp-path-acts { display: inline-flex; align-items: center; }

.cp-steptabs {
  display: flex; align-items: stretch; gap: var(--wf-space-1);
  margin-top: 10px; padding: 0 2px;
  border-bottom: 1px solid var(--mk-line);
}

@media (max-width: 768px) {
  .cp-steptabs { overflow-x: auto; scrollbar-width: none; }
  .cp-steptabs::-webkit-scrollbar { display: none; }
}
.cp-steptab {
  position: relative; flex: 0 0 auto;
  display: inline-flex; align-items: center; gap: var(--wf-space-1);
  padding: 9px 12px;
  border: 0; background: transparent;

  font: inherit; font-size: var(--mk-fs-micro); font-weight: 600;
  color: var(--mk-muted); cursor: pointer;
  white-space: nowrap;
  transition: color var(--wf-duration-fast) var(--wf-ease-out);
}
.cp-steptab:disabled { cursor: default; }
.cp-steptab:focus-visible { outline: 2px solid var(--mk-blue); outline-offset: -2px; border-radius: var(--wf-radius-sm); }
.cp-steptab:not(:disabled):hover, .cp-steptab--idle:not(:disabled):hover .cp-steptab__name { color: var(--mk-ink); } .cp-steptab--idle:not(:disabled):hover .cp-steptab__mark { color: var(--mk-muted); }

.cp-steptab--current, .cp-steptab--idle.cp-steptab--current .cp-steptab__name { color: var(--mk-ink); font-weight: 600; }
.cp-steptab--current::after {
  content: ''; position: absolute; left: 12px; right: 12px; bottom: -1px;
  height: 2px; background: var(--mk-blue);
}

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

.cp-steptab--idle .cp-steptab__mark { color: var(--mk-line); } .cp-steptab--idle.cp-steptab--current .cp-steptab__mark { color: var(--mk-blue); }
.cp-steptab--idle .cp-steptab__name { color: var(--mk-faint); }
.cp-steptab__name { flex: none; }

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

.cp-steptabs__tools { display: inline-flex; align-items: center; }
.cp-steptabs__tools:empty { display: none; }

.cp-stage-meta {
  display: flex; align-items: center; gap: var(--wf-space-2);
  padding: 12px 16px 0;
  font-size: var(--mk-fs-micro); color: var(--mk-faint);
}
.cp-stage-meta--tools { justify-content: flex-end; padding-top: 6px; padding-bottom: 0; }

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

.cp-goal-side {
  display: grid; gap: var(--wf-space-3); align-content: start; min-width: 0;
  border-left: 1px solid var(--mk-line);
}

.cp-goal-mats--solo { margin-top: 0; border-top: 0; padding-top: 0; }

.cp-goal-mats { margin-top: 0; border-top: 1px solid var(--mk-line); padding: 10px 16px 0; }
.cp-goal-mats__summary {
  display: flex; align-items: center; gap: var(--wf-space-2);
  cursor: pointer; list-style: none;
  font-size: var(--mk-fs-micro); color: var(--mk-muted);
  user-select: none;
}
.cp-goal-mats__summary::-webkit-details-marker { display: none; }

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

.cp-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 340px;
  gap: var(--wf-space-4);
  align-items: start;
  margin-top: 14px;
}

.cp-body--solo { grid-template-columns: minmax(0, 1fr); }
.cp-main {
  display: grid;
  gap: var(--wf-space-4);
  align-content: start;
  align-self: start;
  min-width: 0;
}

.cp-turn-cap {
  width: 56px; height: calc(var(--mk-ctrl-h) + 2px); box-sizing: border-box; padding: 0 6px;
  border-radius: var(--wf-radius-md); border: 1px solid var(--mk-line);
  background: var(--mk-surface); color: var(--mk-ink); font: inherit; font-size: var(--mk-fs-micro);
}
.cp-turn-cap-label { display: inline-flex; align-items: center; gap: 5px; font-size: var(--mk-fs-micro); color: var(--mk-faint); font-weight: 600; }
.cp-none { margin: 0; font-size: var(--mk-fs-micro); color: var(--mk-faint); }

.cp-degrade {
  margin: 0; display: flex; align-items: center; gap: var(--wf-space-2); font-size: var(--mk-fs-micro);
  font-weight: 600; color: var(--mk-red); padding: 7px 10px; border-radius: var(--wf-radius-sm); background: var(--mk-red-bg);
}
.cp-degrade .mk-link { font-size: var(--mk-fs-micro); }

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

.cp-goal-convo { min-width: 0; display: flex; flex-direction: column; padding: 16px 16px 20px; }
.cp-goal-convo > .cp-transcripts { flex: 1 1 auto; align-content: start; }
.cp-goal-convo > .cp-transcripts:has(> .mk-empty) { align-content: center; }

.cp-goal-convo .cp-transcripts--free { padding: 0; max-width: none; }
@media (min-width: 2560px) {

  .cp-goal-convo .cp-transcripts--free { max-width: 1200px; margin-inline: auto; }
}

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

  .cp-goal-side { border-left: 0; }
  .cp-goal-panel {
    position: static; max-height: none; overflow: visible; order: 2;
    border-top: 1px solid var(--mk-line);
  }
}

.cp-transcripts {
  display: grid; gap: var(--wf-space-3); padding: 12px 16px 16px;
  overflow-y: auto;
  max-height: var(--cp-class-h);
  overscroll-behavior: contain;
}

.cp-transcripts--free { max-height: none; overflow: visible; }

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

.cp-transcript__message .cp-msg__avatar {
  flex: 0 0 auto; width: 26px; height: 26px; margin-top: 15px; border-radius: var(--wf-radius-md);
  display: grid; place-items: center; font-size: var(--mk-fs-micro); font-weight: 800; line-height: 1;
  color: var(--mk-blue-text); background: var(--mk-blue-bg-strong); border: 1px solid var(--mk-line);
}
.cp-transcript__message.is-learner .cp-msg__avatar {
  color: var(--mk-teal); background: rgba(45, 212, 191, 0.16);
}
.cp-msg__body { display: grid; gap: 3px; flex: 1; min-width: 0; }

.cp-stage { display: flex; align-items: center; gap: 7px; margin: 6px 0 0 3px; }
.cp-stage__dot {
  width: 6px; height: 6px; flex: 0 0 auto; border-radius: 50%;
  background: var(--mk-blue); box-shadow: 0 0 0 3px var(--mk-blue-bg);
}
.cp-stage__label { font-size: var(--mk-fs-micro); font-weight: 800; letter-spacing: 0.04em; color: var(--mk-blue-text); }

.cp-board-update { display: flex; align-items: baseline; gap: var(--wf-space-1); margin-top: 2px; }
.cp-transcript__message .cp-board-update__label { font-size: var(--mk-fs-micro); font-weight: 800; color: var(--mk-teal); }
.cp-transcript__message .cp-board-update__hint { font-size: var(--mk-fs-micro); font-weight: 400; color: var(--mk-muted); }

.cp-transcript__message.is-learner.is-real-learner {

  margin-left: auto;
  width: auto;
  max-width: 78%;
  flex-direction: row-reverse;
  background: var(--mk-blue-bg-strong);
  border-left-color: var(--mk-blue);
}

.cp-msg__head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--wf-space-2);
}
.cp-transcript__message.is-learner.is-real-learner .cp-msg__head { flex-direction: row-reverse; }

.cp-goal-msg .cp-goal-msg__meta { justify-content: flex-start; flex-direction: row; gap: var(--wf-space-1); }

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

.cp-transcript__message.is-learner.is-real-learner .cp-msg__head > span { color: var(--mk-muted); }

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

.cp-checkpoint__opt-mark { flex: none; margin-left: auto; font-weight: 400; color: var(--mk-muted); }

.cp-checkpoint__answer {
  margin: 0; padding: 5px 8px; border-radius: var(--wf-radius-xs);
  background: rgba(45, 212, 191, 0.08);
  font-size: var(--mk-fs-micro); line-height: 1.6; color: var(--mk-ink); word-break: break-word;
}
.cp-checkpoint__answer-label {
  display: inline-block; margin-right: 6px; font-weight: 800; color: var(--mk-teal);
}

.cp-checkpoint--inline {
  gap: var(--wf-space-2); padding: 10px 12px;
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-md);
  background: transparent;
}
.cp-checkpoint--inline:first-of-type { padding-top: 10px; }

.cp-checkpoint__kind {
  padding: 1px 7px; border-radius: var(--wf-radius-pill);
  background: var(--mk-surface-2);
  font-size: var(--mk-fs-micro); font-weight: 600; color: var(--mk-muted);
}

.cp-learn-grid {
  display: grid;

  grid-template-columns: 240px minmax(0, 1fr);
  gap: 0;
  align-items: start;

  min-height: calc(100vh - 280px);
}

.cp-learn-grid--notree { grid-template-columns: minmax(0, 1fr); }
.cp-learn-chat {
  padding: 12px 16px 16px;

  display: grid;

  grid-auto-rows: max-content;

  gap: var(--wf-space-3);
  align-content: start;
}
@media (max-width: 900px) {
  .cp-learn-grid { grid-template-columns: 1fr; }
  .cp-wrapup-layout { grid-template-columns: 1fr; }

  .cp-stepper { flex-wrap: wrap; }
  .cp-stepper__arrow { display: none; }
  .cp-stp { flex: 1 1 calc(50% - 4px); }
}

.cp-lesson-head {
  display: grid; gap: 2px;
  padding: 0 0 10px; border-bottom: 1px solid var(--mk-line);
  margin-bottom: 10px;
}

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

.cp-lesson-head__ms { display: block; margin-top: 2px; font-size: var(--mk-fs-micro); color: var(--mk-faint); }
.cp-lesson-head__count {
  justify-self: start; margin-top: 4px; padding: 1px 7px; border-radius: var(--wf-radius-pill);
  border: 1px solid var(--mk-line); background: var(--mk-surface);
  font-size: var(--mk-fs-micro); font-weight: 700; color: var(--mk-muted);
}
.cp-lesson-head__state { padding: 2px 9px; border-radius: var(--wf-radius-xs); font-size: var(--mk-fs-micro); font-weight: 800; background: var(--mk-surface-2); color: var(--mk-muted); }
.cp-lesson-head__state[data-state='done'] { background: var(--mk-green-bg); color: var(--mk-green); }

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

  .cp-body { grid-template-columns: 1fr; grid-auto-rows: max-content; align-content: start; }
  .cp-sidebar { position: static; max-height: none; }

  .cp.mk-page--fill .cp-sidebar { position: static; max-height: none; }
}
@media (min-width: 2000px) {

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

  .cp-sidebar__toggle:hover { background: #252627; }

  .cp-stp--active:not(.cp-stp--current) { background: var(--mk-surface); }
  .cp-transcript__message { background: #19191a; border-left-color: #313235; }
  .cp-transcript__message.is-teacher { background: color-mix(in srgb, var(--wf-color-primary) 12%, transparent); border-left-color: var(--mk-blue); }
  .cp-transcript__message.is-learner { background: rgba(45, 212, 191, 0.1); border-left-color: var(--mk-teal); }

  .cp-transcript__message.is-learner.is-real-learner { background: var(--mk-blue-bg-strong); border-left-color: var(--mk-blue); }

  .cp-goal-msg.is-learner { background: transparent; border-left-color: var(--mk-blue); }
  .cp-goal-msg.is-teacher { background: transparent; }
  .cp-review { background: #19191a; }
  .cp-review__badge, .cp-lesson-head__state { background: var(--mk-close-bg); }
  .cp-lesson-head__state[data-state='active'] { background: color-mix(in srgb, var(--wf-color-primary) 18%, transparent); color: var(--mk-accent-deep); }

.cp-log__phase { background: color-mix(in srgb, var(--wf-color-primary) 16%, transparent); color: var(--wf-color-primary-light); }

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

.cp.mk-page--fill .cp-main > .mk-card > .pjp { overflow: hidden; }

.cp.mk-page--fill.cp--stage-flow .cp-body { flex: 0 0 auto; }
.cp.mk-page--fill.cp--stage-flow .cp-main { flex: 0 0 auto; align-self: start; min-height: 0; }
.cp.mk-page--fill.cp--stage-flow .cp-main > .mk-card { flex: 0 0 auto; min-height: 0; }

.cp.mk-page--fill .cp-goal-grid { overflow: hidden; }
.cp.mk-page--fill .cp-goal-convo { min-height: 0; overflow-y: auto; }
.cp.mk-page--fill .cp-goal-side { min-height: 0; overflow-y: auto; }
.cp.mk-page--fill .cp-goal-panel { position: static; max-height: none; overflow: visible; }

.cp.mk-page--fill .cp-sidebar { position: sticky; top: 84px; }

.cp.mk-page--fill .cp-learn-grid { grid-template-columns: 240px minmax(0, 1fr); }
.cp-learn-work { display: grid; grid-template-columns: minmax(0, 1fr); }

.cp.mk-page--fill .cp-learn-grid > .cp-learn-tree {
  position: sticky;
  top: 16px;
  max-height: calc(100vh - 96px);
  overflow-y: auto;
}

.cp.mk-page--fill .cp-wrapup-layout { align-items: start; }
.cp.mk-page--fill .cp-wrapup-tree {
  position: sticky;
  top: 16px;
  max-height: calc(100vh - 96px);
  overflow-y: auto;
}
.cp.mk-page--fill .cp-wrapup-pane { display: grid; align-content: start; }

.cp-lesson-wrapup__grid { margin-inline: 0; }

.cp-state__control { gap: var(--wf-space-2) 28px; }
.cp-state__kv { flex: 0 0 auto; min-width: 0; }

@media (max-width: 900px) {

  .cp.mk-page--fill .cp-learn-grid { grid-template-columns: 1fr; }
  .cp.mk-page--fill .cp-main > .mk-card > .cp-wrapup-layout { grid-template-columns: minmax(0, 1fr); }

  .cp.mk-page--fill .cp-learn-grid > .cp-learn-tree,
  .cp.mk-page--fill .cp-wrapup-tree { position: static; max-height: none; }
}

@media (max-width: 640px) {

  .cp-lesson-wrapup__kp { flex-wrap: wrap; row-gap: var(--wf-space-1); }
  .cp-lesson-wrapup__kp-name { flex: 1 1 100%; }
  .cp-lesson-wrapup__kp-status { margin-left: auto; }
  .cp-lesson-wrapup__kp-bar { flex: 0 0 96px; width: 96px; }

  .cp-headpanel { padding: 14px 16px; }
  .cp-headpanel:has(> .cp-console) { padding-bottom: 0; }
  .cp-console { margin-left: -16px; margin-right: -16px; padding-left: 16px; padding-right: 16px; }
}
</style>
