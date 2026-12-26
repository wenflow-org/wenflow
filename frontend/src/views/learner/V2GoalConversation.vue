<template>
  <div class="goal v2-page" :class="{ 'goal--entry': !loggedIn || !live.started }" :style="vvh ? { '--vvh': `${vvh}px` } : undefined">
    <!-- 应用导航（共享组件，带真实 AI 标识） -->
    <V2Nav />

    <!-- 未登录 -->
    <main v-if="!loggedIn" class="entry">
      <div class="login-gate">
        <img :src="isDark ? '/favicon-dark.png' : '/favicon.png'" alt="问流" class="login-gate__logo" />
        <h1>登录后体验真实对话</h1>
        <p>说说你想学会什么。</p>
        <a class="btn-primary btn-primary--lg" :href="loginRedirectHref">去登录</a>
      </div>
    </main>

    <!-- 初始态 -->
    <!-- R13-C：恢复已有会话（深链/刷新/「继续规划」/最近会话）期间先给稳定骨架，
         不先渲染空白入口页（含禁用的停止方块与指向自身的「上次规划」横幅），等快照回来再进会话态。 -->
    <main v-else-if="hydrating" class="goal-hydrating" role="status" aria-live="polite" aria-busy="true">
      <div class="goal-hydrating__inner" aria-hidden="true">
        <aside class="goal-hydrating__aside">
          <span class="goal-hydrating__bar goal-hydrating__bar--short"></span>
          <span class="goal-hydrating__bar goal-hydrating__bar--long"></span>
          <span class="goal-hydrating__bar goal-hydrating__bar--mid"></span>
          <span class="goal-hydrating__bar goal-hydrating__bar--long"></span>
          <span class="goal-hydrating__bar goal-hydrating__bar--mid"></span>
          <span class="goal-hydrating__bar goal-hydrating__bar--short"></span>
        </aside>
        <section class="goal-hydrating__chat">
          <span class="goal-hydrating__bar goal-hydrating__bar--short"></span>
          <span class="goal-hydrating__bubble goal-hydrating__bubble--user"></span>
          <span class="goal-hydrating__bubble goal-hydrating__bubble--ai"></span>
          <span class="goal-hydrating__bar goal-hydrating__bar--mid"></span>
        </section>
      </div>
      <p class="goal-hydrating__label"><span class="goal-hydrating__spinner" aria-hidden="true"></span>正在恢复上次的规划…</p>
    </main>
    <!-- R14：带会话 id 的加载阶段（含 hydrating 漏判）绝不渲染入口空态/快捷词；
         只有本条 resume 明确失败（failed=resume）才回落到入口重试。 -->
    <GoalEntryState
      v-else-if="!live.started && (!routeHasConversationId || live.failed === 'resume')"
      v-model:input="input"
      v-model:attached-materials="attachedMaterials"
      v-model:material-count="materialCount"
      :live="live"
      :stopped-wait-text="stoppedWaitText"
      :stopped-retry-label="stoppedRetryLabel"
      :entry-placeholder="entryPlaceholder"
      :display-scenes="displayScenes"
      :is-narrow="isNarrow"
      :do-send="doSend"
      :do-retry="doRetry"
      :do-resume="doResume"
      :apply-seed="applySeed"
      :shuffle-scenes="shuffleScenes"
      :visible-recent-goals="visibleRecentGoals"
      :resume-title="resumeTitle"
      :is-generating-recent="isGeneratingRecent"
      :recent-time="recentTime"
      :open-recent-goal="openRecentGoal"
      :remove-recent-goal="removeRecentGoal"
    />

    <!-- 会话态：方案确认弹窗为 fixed 居中浮层，不改变底层工作台宽度，避免打开预览时背景左右跳动 -->
    <main v-else class="work">
      <!-- 左：信息清单（移动端默认折叠为顶栏，点击展开；桌面端恒展开） -->
      <GoalInfoPanel
        :live="live"
        :panel-expanded="panelExpanded"
        :panel-open="panelOpen"
        :toggle-panel="togglePanel"
        :stage-label="stageLabel"
        :done-fields="doneFields"
        :default-fields="defaultFields"
        :todo-fields="todoFields"
        :todo-head-label="todoHeadLabel"
        :do-reset="doReset"
      />

      <!-- 右：聊天区 -->
      <section class="chat">
        <div class="chat__head">
          <ol class="stage-nav">
            <!-- 第 1 步与左栏 7 项清单的对应关系：澄清期在此直接给出「已收集 N/7」，
                 否则步骤条只说「澄清问题」、面板只说「继续澄清中」，读不出两者是同一步
                 （2026-10-08 用户侧走查）。窄屏该行与右上「目标」按钮共处一行、余量紧张，
                 ≤1100 隐藏（见文件末样式块），移动端计数由面板角标承担。 -->
            <!-- 极简面包屑（2026-11-05 屏效比）：胶囊叠胶囊退役——步标 i 由 stageMark
                 给出（已完成=✓ / 进行中=呼吸蓝点 / 未开始=序号），步骤间 CSS「›」连接 -->
            <!-- 随行「已收集 N/7」已撤（2026-11-06 走查）：PC 左栏画像卡常驻同一读数，
                 同屏两处计数是重复；移动端计数由面板角标承担（2026-10-08 判例随之退役） -->
            <li class="stage-nav__item" :class="stageCls(1)"><i>{{ stageMark(1) }}</i>澄清问题</li>
            <li class="stage-nav__item" :class="stageCls(2)"><i>{{ stageMark(2) }}</i>确认方案</li>
            <li class="stage-nav__item" :class="stageCls(3)"><i>{{ stageMark(3) }}</i>生成路径</li>
          </ol>
          <!-- 方案被 Esc/关闭后提供重开入口，消除「关掉就找不回」的死路
              （2026-10-31 起与输入区上方的协商入口条同一处理器） -->
          <button
            v-if="proposalDismissed && live.proposal && live.stage === 'proposing'"
            type="button"
            class="chat__show-proposal"
            @click="openProposalReview"
          >查看方案</button>
          <button type="button" class="chat__clear" @click="doReset">开始规划</button>
        </div>

        <!-- 会话态内 start 失败：错误条 + 重试（初始态 errorbar 在此视图不渲染）；
             主动停止走「已停止」分支，不误报「连接失败」 -->
        <!-- 刷新恢复的 generating 等待态不是失败：由下方 typing 块显示「回复仍在生成中，自动同步中…」，
             这里只在明确失败/超时后才出错误条（否则会误报「首轮对话失败」） -->
        <div v-if="live.failed === 'start' && !live.stopped && live.pendingStatus !== 'generating'" class="errorbar chat__errorbar">
          {{ live.startFailureMessage }}<button type="button" class="errorbar__retry" @click="doRetry">重试</button>
        </div>
        <div v-else-if="live.stopped" class="errorbar chat__errorbar" role="status">
          {{ stoppedWaitText }}<button type="button" class="errorbar__retry" :disabled="live.sending" @click="doRetry">{{ stoppedRetryLabel }}</button>
        </div>

        <!-- 不在整条消息流上挂 aria-live：流式重渲/每条新消息都会被读屏连播（含原始 JSON delta），
             收窄到下方等待条的 aria-live（P3） -->
        <div ref="scrollEl" class="chat__scroll" :class="{ 'chat__scroll--dim': showProposal }" @scroll.passive="onScrollPin">
          <template v-for="km in keyedMessages" :key="km.key">
            <div v-if="km.msg.role === 'user'" class="msg msg--user" :class="{ 'msg--editing': editingMsgId === km.key }">
              <!-- 编辑态：textarea 替换气泡 -->
              <div v-if="editingMsgId === km.key" class="msg__edit">
                <textarea
                  v-model="editingText"
                  class="msg__edit-input"
                  aria-label="编辑这条消息"
                  rows="2"
                  :maxlength="INPUT_MAX"
                  @keydown.enter.exact.prevent="saveEdit(km.msg)"
                  @keydown.esc="cancelEdit"
                ></textarea>
                <div class="msg__edit-actions">
                  <!-- role=button 的 span 必须同时响应 Enter 与 Space（WAI-ARIA 按钮语义） -->
                  <span class="msg__edit-save" role="button" tabindex="0" @click="saveEdit(km.msg)" @keydown.enter="saveEdit(km.msg)" @keydown.space.prevent="saveEdit(km.msg)">保存</span>
                  <span class="msg__edit-cancel" role="button" tabindex="0" @click="cancelEdit" @keydown.enter="cancelEdit" @keydown.space.prevent="cancelEdit">取消</span>
                </div>
              </div>
              <template v-else>
                <div class="msg__bubble">{{ km.msg.content }}</div>
              </template>
              <!-- 屏效比改造（2026-11-05）：「你 · 时间」戳撤除——功能性连续对话里单条时间无读者，
                   meta 行只在确有可操作项时渲染（只剩编辑铅笔；编辑入口归 meta 行的既有语义不变） -->
              <div v-if="canEditMessage(km.msg)" class="msg__meta">
                <button
                  type="button"
                  class="msg__edit-btn"
                  title="编辑这条消息"
                  aria-label="编辑这条消息"
                  @click="startEdit(km.msg, km.key)"
                ><svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path fill="currentColor" d="M3 17.25V21h3.75L17.8 9.94l-3.75-3.75L3 17.25zM20.71 7.04a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"/></svg></button>
              </div>
            </div>
            <div v-else class="msg msg--ai">
              <div class="msg__content">
                <div class="msg__bubble msg__bubble--html" v-html="messageHtml(km.msg)"></div>
                <!-- 消息反馈栏（👍👎🔄📋）在目标规划页整体退役（2026-11-06 走查）：
                     澄清期 AI 的职责是连续追问 3~4 轮，问句不需要「复制/重新生成」；
                     每轮挂一排图标在手机上白吃 ~36px，PC hover 还顶出方块底。
                     该组件仍服务课堂学习/知识问答页（V2LearningPage）。
                     失败恢复只留内联「重试」（start/confirm/supplement/reply 四种失败都能重放）。 -->
                <!-- 屏效比改造（2026-11-05）：「问流 · 时间」戳撤除；meta 行只在失败时渲染（只剩内联重试） -->
                <div v-if="km.msg.failed" class="msg__meta">
                  <button type="button" class="msg__retry" @click="doRetry">重试</button>
                </div>
              </div>
              <!-- GOAL-01（2026-12-19）：终态下确认入口与结果面板都已收起，最后一条 AI 回复里的
                   「点旁边『查看并确认』」已失效；补一句状态注，避免用户回头找不存在的按钮。 -->
              <p v-if="terminalLocked && km.key === lastAiMessageKey" class="msg__terminal-note" role="note">
                这是确认前的历史回复；确认入口已收起，路径已创建，可查看我的路径继续学习。
              </p>
            </div>
          </template>

          <!-- typing：等待首个 delta 期间（2026-12-05 统一紧凑态）：
               此前这里挂的是完整 AI 气泡壳（白底+描边+阴影），气泡内只有三个点，
               首轮看就是「一整条空框」；第 4 轮起又因内容宽度不同读成悬浮三点。
               现在整态走 .msg--typing：不计气泡壳、宽度随内容，所有轮次同一副面孔。 -->
          <div v-if="(live.sending || live.pendingStatus === 'generating') && !live.streamingText" class="msg msg--ai msg--typing">
            <div class="msg__content">
              <div class="msg__typing" role="status">
                <span class="msg__typing-dots" aria-hidden="true"><i></i><i></i><i></i></span>
                <span class="msg__typing-text">{{ chatWaitText }}</span>
              </div>
            </div>
          </div>

          <!-- 流式渐进渲染：SSE delta 实时累积（goal skill 为 JSON 输出，展示原始模型文本；
               final 到达后由官方消息替换，避免双泡；方案浮层打开时不重复展示，浮层内已有流式进度） -->
          <div v-if="live.sending && live.streamingText && !showProposal" class="msg msg--ai">
            <div class="msg__content">
              <div class="msg__bubble msg__bubble--html msg__bubble--streaming" v-html="formatMessage(live.streamingText)"></div>
              <div class="msg__meta">{{ chatWaitText }}</div>
            </div>
          </div>

          <!-- 方案协商入口固定在输入框上方（2026-11-18 用户复选）：
               它属于「确认动作」而不是聊天内容，放在贴底坞里与输入区同一视觉组，
               不随消息流滚走；方案正文仍由上方 AI 回复承担。 -->

          <!-- 快捷补充选项（skill 每轮返回）：对齐原型 .wf-replies —— 去白面板与面板头，
               改整行 .wf-reply 按钮组（蓝描边 + 蓝 5% 底 + 前置 6px 蓝点，选中变 ✓）。
               勾选语义不变：点选打勾进输入框，再点取消 -->
          <div v-if="!live.sending && repliesActive && live.quickReplies.length && live.stageIndex < 3" class="replies">
            <!-- 可见标签已移除（2026-11-03 用户反馈「直接不要这个提示」）：快选用法说明只保留给读屏器 -->
            <span class="visually-hidden">快捷补充：点选填入输入框，可多选</span>
            <button
              v-for="q in availableReplies"
              :key="q.text"
              type="button"
              class="reply"
              :class="{ 'reply--on': pickedReplySet.has(q.text.trim()) }"
              @click="pickReply(q.text)"
              @keydown.enter.prevent="keyboardReply(q.text)"
              @keydown.space.prevent="keyboardReply(q.text)"
            >{{ q.text }}</button>
          </div>
        </div>
        <!-- 回到底部（2026-11-11 长对话走查）：上翻阅读历史后，新消息在下方到达时没有明确出口——
             一直滑回底部既费力也容易错过。仅当用户离开底部时浮出，点击恢复贴底跟随。 -->
        <button
          v-if="!atBottom"
          type="button"
          class="chat__jump"
          aria-label="回到底部"
          title="回到底部"
          @click="jumpToLatest"
        >
          <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M12 5v14M6 13l6 6 6-6"/></svg>
          回到底部
        </button>
        <!-- 贴底坞（2026-11-06 走查·严格 flex 三段）：待确认条 / 输入区 / 元数据行
             全部收进同一个 flex 子项，滚动区在坞上方自然结束。此前三者是 .chat 的并列
             flex 子项，且靠 ::before 渐变「假装」分隔——渐变在暗色下读成一条黑带、
             在亮色下读成灰蓝带，还盖掉了气泡下缘的描边（本次核心 Bug）。
             坞本身透明无边框无分割线：层次由留白与卡片边界表达。
             2026-11-20：路径生成进度统一收进右上角通知中心（AI 任务），坞里不再放生成 pill。 -->
        <div class="chat__dock">
        <!-- GOAL-01（2026-12-19）：重进已完成会话（或关闭完成面板）后，确认入口与结果面板都已收起，
             坞里原先没有去路径的入口——旧 AI 气泡却还让你点「查看并确认」。终态且路径已创建时
             给一条常驻「查看我的路径」入口（版式沿用 .proposal-invite 的坞内条）。 -->
        <div v-if="terminalLocked && live.learningPath && !showProposal" class="path-ready">
          <span class="path-ready__doc" aria-hidden="true"><svg viewBox="0 0 24 24" width="15" height="15"><path fill="currentColor" d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z"/></svg></span>
          <div class="path-ready__text">
            <strong class="path-ready__title">学习路径已创建</strong>
            <span class="path-ready__sub">本会话已结束，可继续学习已生成的路径</span>
          </div>
          <button type="button" class="btn-primary path-ready__btn" @click="goPaths">查看我的路径</button>
        </div>
        <!-- 方案协商入口（2026-11-18 用户复选：保持在输入框上方）：
             确认动作与输入区同组，不随消息流滚走；方案正文与调整快选仍在上方对话里。
             入口只负责打开方案卡，确认动作发生在卡内。 -->
        <div v-if="loggedIn && live.started && !live.sending && live.pendingStatus !== 'generating' && live.stage === 'proposing' && live.proposal && !showProposal" class="proposal-invite">
          <span class="proposal-invite__doc" aria-hidden="true"><svg viewBox="0 0 24 24" width="15" height="15"><path fill="currentColor" d="M6 2h9l5 5v13a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zm8 1.5V8h4.5L14 3.5zM8 12h8v1.5H8V12zm0 4h8v1.5H8V16z"/></svg></span>
          <div class="proposal-invite__text">
            <strong class="proposal-invite__title">学习方案 · 待确认</strong>
            <span v-if="entryCopy.hint" class="proposal-invite__sub">{{ entryCopy.hint }}</span>
            <span v-else-if="live.proposal?.stages?.length" class="proposal-invite__sub">已整理 {{ live.proposal.stages.length }} 个方向</span>
          </div>
          <button type="button" class="btn-primary proposal-invite__btn" @click="openProposalReview">{{ entryCopy.button }}</button>
        </div>
        <!-- 输入区：对话卡内的底条（2026-10-06 归位）——回形针资料入口内置输入框，
             已传资料 chips 浮在输入框上方；输入框本身是拖放目标。
             它是 .chat 的最后一个 flex 子项（flex:0 0 auto），宽度天然等于对话列：
             与上方气泡同宽同左右缘，不再需要复刻 .work 栅格的 .composer__inner 壳。
             v-if 与 main.work 同条件：初始态/未登录态各有自己的 .composer--entry
             （两者共用 uploadRef，同时挂载会撞 ref；且会出双输入条） -->
        <div
          v-if="loggedIn && live.started"
          class="composer"
          :class="{ 'composer--locked': showProposal }"
          @dragenter.prevent="onBoxDragEnter"
          @dragover.prevent="onBoxDragOver"
          @dragleave.prevent="onBoxDragLeave"
          @drop.prevent="onBoxDrop"
        >
          <MaterialUploadArea ref="uploadRef" v-model="attachedMaterials" @change="materialCount = $event" />
          <!-- label 只报字段名（与入口「你想解决什么」同模式）；状态化指引是 placeholder 的职责
               （chatPlaceholder 已按 弹窗/停止/失败/proposing 各分支给话），label 写死指令会
               在收口/锁定态和 placeholder 打架（2026-11-22 全量走查） -->
          <label class="visually-hidden" for="goal-chat-input">你的回复</label>
          <div class="composer__box" :class="{ 'composer__box--dropping': boxDropping }">
            <button
              type="button"
              class="composer__attach"
              :disabled="terminalLocked"
              aria-label="添加资料"
              :title="ATTACH_HINT"
              @click="uploadRef?.openPicker()"
            >
              <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path fill="currentColor" d="M16.5 6v11.5a4 4 0 0 1-8 0V6a2.5 2.5 0 0 1 5 0v10.5a1 1 0 0 1-2 0V6H10v10.5a2.5 2.5 0 0 0 5 0V6a4 4 0 0 0-8 0v11.5a5.5 5.5 0 0 0 11 0V6z"/></svg>
              <span v-if="materialCount" class="composer__attach-count">{{ materialCount }}</span>
            </button>
            <textarea
              id="goal-chat-input"
              ref="chatInputEl"
              v-model="input"
              class="composer__textarea"
              aria-label="你的回复"
              :class="{ 'composer__textarea--terminal': terminalLocked }"
              rows="1"
              :maxlength="INPUT_MAX"
              :placeholder="chatPlaceholder"
              :disabled="startFailed || showProposal || !!live.stopped || terminalLocked"
              @keydown.enter.exact.prevent="doSend"
            ></textarea>
            <span v-if="boxDropping" class="composer__drop-hint">松开上传到资料</span>
            <!-- 发送/停止 同位置切换：生成中变停止（主流聊天交互，位置固定不占额外空间）；
                 方案浮层打开期间两者一并锁定（P21）：遮罩物理挡住它们，此前保持可点外观、
                 点了没反应——禁用 + 哑火（.composer--locked）让「不能发」可见可预期 -->
            <button
              v-if="!live.sending"
              type="button"
              class="composer__send"
              :class="{ 'composer__send--off': startFailed || live.pendingStatus === 'generating' || showProposal || !!live.stopped || terminalLocked || !input.trim() }"
              :disabled="startFailed || live.pendingStatus === 'generating' || showProposal || !!live.stopped || terminalLocked || !input.trim()"
              aria-label="发送"
              @click="doSend"
            >
              <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M3 20v-6l8-2-8-2V4l19 8z"/></svg>
            </button>
            <button
              v-else
              type="button"
              class="composer__send composer__send--stop"
              aria-label="停止等待"
              :title="STOP_WAIT_HINT"
              :disabled="showProposal"
              @click="live.stop()"
            >
              <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor"/></svg>
            </button>
          </div>
        </div>
        <!-- 输入框正下方的合并元数据行（2026-11-06 走查）：AI 声明 + 快捷键同一行居中浅灰小字；
             字数计数 3500 起在此浮现（2026-11-05 判例沿用）。全断面唯一的 AI 声明出口
             （对话流顶部免责行已随「移动端黑洞」走查退役） -->
        <div v-if="loggedIn && live.started" class="chat__under-hint">
          <AiContentNote />
          <span class="chat__under-hint-sep">·</span>
          <span class="chat__under-hint-shortcut">{{ SEND_SHORTCUT_HINT }}</span>
          <span v-if="input.length >= 3500" class="composer__count">{{ input.length }} / {{ INPUT_MAX }}</span>
        </div>
        </div><!-- /.chat__dock -->
      </section>
    </main>

    <!-- 入口态页脚（2026-12-05 走查）：其余六个主 Tab 都带 V2Footer，只有这一页没有，
         切页时少一条地标。只在入口态（未开始对话）出——会话态是满视口工作台，
         塞页脚会把消息区顶出折叠线（2026-09-27 用户反馈的原问题）；恢复骨架期间也不出。
         注意：它不能插在 GoalEntryState 与 main.work 之间——否则 main.work 的 v-else
         会接到这条 v-if 上，hydrating 时会同时渲染骨架和会话态。 -->
    <V2Footer v-if="!loggedIn || (!live.started && !hydrating)" />

    <!-- 方案确认浮层：dialog 语义 + 打开时移焦/关闭归还（onProposalKey/watch showProposal） -->
    <GoalProposalOverlay
      v-model:phase="phase"
      v-model:proposal-dismissed="proposalDismissed"
      v-model:proposal-review-requested="proposalReviewRequested"
      :show-proposal="showProposal"
      :live="live"
      :review-visible="reviewVisible"
      :review-proposal="reviewProposal"
      :read-only-review="readOnlyReview"
      :confirming="confirming"
      :confirm-error="confirmError"
      :confirm-error-text="confirmErrorText"
      :material-count="materialCount"
      :proposal-snapshot="proposalSnapshot"
      :gen-wait-text="genWaitText"
      :done-gen-note="doneGenNote"
      :on-overlay-backdrop="onOverlayBackdrop"
      :dismiss-proposal-x="dismissProposalX"
      :do-confirm="doConfirm"
      :supplement-via-chat="supplementViaChat"
      :open-read-only-review="openReadOnlyReview"
      :continue-supplemental-goal="continueSupplementalGoal"
      :go-paths="goPaths"
      :auto-enter-countdown="autoEnterCountdown"
      :cancel-auto-enter="cancelAutoEnter"
    />

    <!-- AI 生成提示已并入输入框下方那行（2026-11-07 用户走查 图2）：初始态原先在这里
         沉底（margin-top:auto），1440p 下与输入框相隔数百像素；现在与「Enter 发送」同行。
         页脚只在入口态出（见上方 main.entry 末尾的 V2Footer）：对话工作台本身仍满视口、
         零文档滚动（2026-09-27 用户反馈「窗口为什么还滚动了，页脚还得往下滑」）——
         入口态没有 chat 锁高，是一张读完就走的落地页，其余六个主 Tab 都有页脚，
         这一页独缺会在切页时少一条地标（2026-12-05 走查）。 -->
  </div>
</template>

<script setup lang="ts">
import { useIsDark } from '@/composables/useIsDark';
import V2Nav from './V2Nav.vue';
import V2Footer from './V2Footer.vue';
import AiContentNote from '@/components/AiContentNote.vue';
import MaterialUploadArea from '@/components/learning/MaterialUploadArea.vue';
import GoalEntryState from './goal-conversation/GoalEntryState.vue';
import GoalInfoPanel from './goal-conversation/GoalInfoPanel.vue';
import GoalProposalOverlay from './goal-conversation/GoalProposalOverlay.vue';
import { useGoalConversation } from '@/composables/learning/goal-conversation/useGoalConversation';
import { ATTACH_HINT, INPUT_MAX, SEND_SHORTCUT_HINT, STOP_WAIT_HINT } from './goal-conversation/goalConversationConstants';

const isDark = useIsDark();
const {
  live, loggedIn, loginRedirectHref, vvh, isNarrow, panelExpanded, panelOpen, togglePanel,
  input, chatInputEl, uploadRef, materialCount, attachedMaterials, boxDropping,
  onBoxDragEnter, onBoxDragOver, onBoxDragLeave, onBoxDrop,
  startFailed, stoppedWaitText, stoppedRetryLabel, entryPlaceholder,
  terminalLocked, chatPlaceholder,
  phase, confirming, proposalSnapshot, readOnlyReview, reviewVisible, reviewProposal,
  confirmError, confirmErrorText, proposalDismissed, proposalReviewRequested, showProposal,
  chatWaitText, genWaitText, doConfirm, dismissProposalX, openReadOnlyReview,
  onOverlayBackdrop, openProposalReview, goPaths, supplementViaChat, continueSupplementalGoal,
  doneFields, defaultFields, todoFields, todoHeadLabel,
  stageLabel, stageMark, stageCls,
  scrollEl, atBottom, jumpToLatest, onScrollPin,
  keyedMessages, repliesActive, editingMsgId, editingText, canEditMessage,
  lastAiMessageKey,
  startEdit, cancelEdit, saveEdit, formatMessage, messageHtml,
  doneGenNote, autoEnterCountdown, cancelAutoEnter, isGeneratingRecent, displayScenes, shuffleScenes,
  visibleRecentGoals, resumeTitle, openRecentGoal, removeRecentGoal, recentTime,
  availableReplies, pickedReplySet, pickReply, keyboardReply,
  doSend, applySeed, hydrating, routeHasConversationId, doRetry, doResume, doReset, entryCopy
} = useGoalConversation();
</script>

<style src="./goal-conversation/goal-conversation.css"></style>
