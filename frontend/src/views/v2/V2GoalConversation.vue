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
        <a class="btn-primary btn-primary--lg" href="/login?redirect=/goal-conversation">去登录</a>
      </div>
    </main>

    <!-- 初始态 -->
    <main v-else-if="!live.started" class="entry">
      <div class="entry__hero">
        <div class="entry__hero-text">
          <h1>从一件真实的小事开始</h1>
          <p>说出最近想解决的一件事，越具体越好。</p>
        </div>
      </div>

      <!-- 开放专题包入口条（?topic=<slug>）：只说清「本轮在学什么、边界在哪、带了几份资料」，
           不改变页面结构。专题不可用（未开放/口令错）时退化为一条说明，普通对话仍可开始。 -->
      <div v-if="topicSlug" class="topic-entry" :class="{ 'topic-entry--warn': topicEntryError }">
        <template v-if="topicEntry">
          <div class="topic-entry__head">
            <span class="topic-entry__badge">专题</span>
            <strong class="topic-entry__title">{{ topicEntry.title }}</strong>
            <span v-if="topicEntry.audience" class="topic-entry__audience">面向 {{ topicEntry.audience }}</span>
          </div>
          <p v-if="topicBoundaryLine" class="topic-entry__line">{{ topicBoundaryLine }}</p>
          <p class="topic-entry__meta">已挂 {{ topicEntry.materialCount }} 份资料 · 资料按专题边界确定范围</p>
        </template>
        <template v-else-if="topicLoading">
          <p class="topic-entry__meta">正在加载专题…</p>
        </template>
        <template v-else-if="topicEntryError === 'code'">
          <div class="topic-entry__head">
            <span class="topic-entry__badge">专题</span>
            <strong class="topic-entry__title">这个专题需要访问口令</strong>
          </div>
          <div class="topic-entry__code">
            <label class="visually-hidden" for="topic-access-code">访问口令</label>
            <input
              id="topic-access-code"
              v-model="topicCode"
              type="text"
              inputmode="text"
              autocomplete="off"
              placeholder="输入访问口令"
              @keydown.enter.exact.prevent="submitTopicCode"
            />
            <button type="button" :disabled="!topicCode.trim()" @click="submitTopicCode">进入</button>
          </div>
        </template>
        <template v-else>
          <div class="topic-entry__head">
            <span class="topic-entry__badge">专题</span>
            <strong class="topic-entry__title">这个专题暂未开放</strong>
          </div>
          <p class="topic-entry__meta">链接可能已失效或入口已关闭。你可以照常开始自己的目标。</p>
        </template>
      </div>

      <!-- stopped 与 failed 并行：主动停止不是「连接失败」，用独立文案（useGoalLive.stopped） -->
      <div v-if="live.failed === 'start' && !live.stopped" class="errorbar">
        {{ live.startFailureMessage }}<button type="button" class="errorbar__retry" @click="doRetry">重试</button>
      </div>
      <div v-else-if="live.stopped" class="errorbar" role="status">
        {{ stoppedWaitText }}<button type="button" class="errorbar__retry" :disabled="live.sending" @click="doRetry">{{ stoppedRetryLabel }}</button>
      </div>

      <!-- 入口态的独立生成胶囊已删（2026-11-06 走查 图4）：它悬在「最近会话」与
           「试试这些方向」中间，既不说清是哪条会话在生成，也和上方列表抢同一块留白。
           状态改由「最近会话」对应行的时间位承接（见 .recent__gen）。
           跨刷新常驻的跟踪本身不变（genTrack/轮询/setGoalGenTracking 照旧）。 -->

      <!-- 顺序重排（2026-11-07 用户走查）：原序「标题 → 示例方向 → 输入框」里，
           「试试这些方向」横在引导语与输入框之间——用户顺着标题往下找输入框，半路先撞上
           一排示例，视线被引走去读例子、再折回输入框。输入框是这一页唯一的主操作，
           必须紧贴标题（现代 AI 首页范式：居中标题 → 大输入卡 → 底部轻量胶囊）。
           示例方向随之下移成一行 32px 浅胶囊，与 110px 的输入大卡拉开 ~3:1 体量差。 -->
      <!-- 资料附件层：回形针内置输入框，已传资料以 chips 浮在输入框上方；输入框本身是拖放目标 -->
      <div
        class="composer composer--entry"
        @dragenter.prevent="onBoxDragEnter"
        @dragover.prevent="onBoxDragOver"
        @dragleave.prevent="onBoxDragLeave"
        @drop.prevent="onBoxDrop"
      >
        <MaterialUploadArea ref="uploadRef" v-model="attachedMaterials" @change="materialCount = $event" />
        <label class="visually-hidden" for="goal-entry-input">你想解决什么</label>
        <div class="composer__box" :class="{ 'composer__box--dropping': boxDropping }">
          <button
            type="button"
            class="composer__attach"
            aria-label="添加资料"
            :title="ATTACH_HINT"
            @click="uploadRef?.openPicker()"
          >
            <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path fill="currentColor" d="M16.5 6v11.5a4 4 0 0 1-8 0V6a2.5 2.5 0 0 1 5 0v10.5a1 1 0 0 1-2 0V6H10v10.5a2.5 2.5 0 0 0 5 0V6a4 4 0 0 0-8 0v11.5a5.5 5.5 0 0 0 11 0V6z"/></svg>
            <span class="composer__attach-label">资料</span>
            <span v-if="materialCount" class="composer__attach-count">{{ materialCount }}</span>
          </button>
          <textarea
            id="goal-entry-input"
            ref="entryInputEl"
            v-model="input"
            class="composer__textarea"
            rows="1"
            :maxlength="INPUT_MAX"
            :placeholder="entryPlaceholder"
            @keydown.enter.exact.prevent="doSend"
          ></textarea>
          <span v-if="boxDropping" class="composer__drop-hint">松开上传到资料</span>
          <button
            v-if="!live.sending"
            type="button"
            class="composer__send"
            :class="{ 'composer__send--off': !input.trim() }"
            :disabled="!input.trim()"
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
            @click="live.stop()"
          >
            <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor"/></svg>
          </button>
        </div>
        <div v-if="!isNarrow" class="composer__hint">
          <span class="composer__hint-shortcut">{{ SEND_SHORTCUT_HINT }}</span>
          <!-- AI 声明并入输入框下方这一行（2026-11-07 用户走查 图2）：此前初始态另有一份
               沉在 .goal__foot（margin-top:auto 贴视口最底），1440p 高屏上离输入框几百像素，
               两句同义小字被拉成上下两团。这里与快捷键同行居中，全页只剩这一处声明。 -->
          <span class="composer__hint-sep" aria-hidden="true">·</span>
          <AiContentNote />
        </div>
      </div>

      <!-- 灵感胶囊：标签 + 3 条方向 + 换一批，同一行居中轻量排布（样式见 .entry__cards） -->
      <div class="entry__cards">
        <span class="entry__cards-title">试试这些</span>
        <button v-for="c in displayScenes" :key="c.title" type="button" class="scene-card" :disabled="live.sending" :title="c.desc" :style="{ '--sc-bg': c.bg }" @click="startWith(c.seed)">
          <span class="scene-card__icon" aria-hidden="true" v-html="c.icon"></span>
          <span class="scene-card__body"><strong>{{ c.title }}</strong></span>
        </button>
        <button type="button" class="cards-nav__btn" title="换一批" aria-label="换一批" :disabled="live.sending" @click="shuffleScenes">
          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M17.65 6.35A7.96 7.96 0 0 0 12 4a8 8 0 1 0 7.73 10h-2.08A6 6 0 1 1 12 6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z"/></svg>
          <span class="cards-nav__label">换一批</span>
        </button>
      </div>

      <button v-if="live.hasSession()" type="button" class="resume" @click="doResume">
        <span class="resume__dot" aria-hidden="true"></span>
        <span class="resume__tag">{{ live.failed === 'resume' ? '恢复失败' : '上次规划' }}</span>
        <span class="resume__title">{{ resumeTitle() }}</span>
        <span class="resume__go">继续规划 ›</span>
      </button>

      <!-- 最近会话（D14）：此前目标规划没有任何产品内回访入口——入口页无历史列表，
           其它页面只挂裸 /goal-conversation，深链 /goal-conversation/:id 可达但无处可点。
           本地记录最近几次会话的 id + 首句摘要，给出可点的深链回访入口。
           恢复卡正在显示的那条要从这里剔除：两块入口指向同一会话会让用户以为有两个规划。
           2026-11-07 用户走查：位置由输入框上方降为灵感胶囊下方的弱化单行条目——
           回访是次级动作，不该插在「标题 → 输入框」这条主动线中间。 -->
      <div v-if="visibleRecentGoals().length" class="recent">
        <span class="recent__title">最近会话</span>
        <ul class="recent__list">
          <li v-for="r in visibleRecentGoals()" :key="r.id" class="recent__row">
            <a
              :href="`/goal-conversation/${r.id}`"
              class="recent__item"
              @click.prevent="openRecentGoal(r.id)"
            >
              <span class="recent__preview">{{ r.preview }}</span>
              <!-- 正在生成的那条：把时间位换成蓝色状态字（2026-11-06 走查 图4）——
                   状态挂在「是哪条会话在生成」上，比一颗脱离上下文的孤立胶囊有信息量 -->
              <span v-if="isGeneratingRecent(r)" class="recent__gen">
                <i class="recent__gen-dot" aria-hidden="true"></i>生成路径中…
              </span>
              <span v-else class="recent__time">{{ recentTime(r.at) }}</span>
              <span class="recent__go" aria-hidden="true">›</span>
            </a>
            <!-- 手动移除入口（2026-11-17 用户反馈「没有清理删除之类的操作吗」）：
                 本地列表此前只能靠新会话挤掉旧的、或打开失效会话时自动移除。
                 只移除这条回访入口，不删除云端会话；hover/键盘聚焦时浮现，
                 原位替换行尾的 ›。 -->
            <button
              type="button"
              class="recent__remove"
              :aria-label="`从最近会话移除：${r.preview}`"
              title="从最近会话移除"
              @click.prevent="removeRecentGoal(r)"
            >✕</button>
          </li>
        </ul>
      </div>
    </main>

    <!-- 入口态页脚（2026-12-05 走查）：其余六个主 Tab 都带 V2Footer，只有这一页没有，
         切页时少一条地标。只在入口态（未开始对话）出——会话态是满视口工作台，
         塞页脚会把消息区顶出折叠线（2026-09-27 用户反馈的原问题）。 -->
    <V2Footer v-if="!loggedIn || !live.started" />

    <!-- 会话态：方案确认弹窗为 fixed 居中浮层，不改变底层工作台宽度，避免打开预览时背景左右跳动 -->
    <main v-else class="work">
      <!-- 左：信息清单（移动端默认折叠为顶栏，点击展开；桌面端恒展开） -->
      <aside class="panel" :class="{ 'panel--collapsed': !panelExpanded }">
        <button type="button" class="panel__head" :aria-expanded="panelExpanded" @click="togglePanel">
          <!-- 「学情」+可折叠「画像」（2026-11-05 用户裁定）：这 7 项是给规划用的背景信息
               （想解决的问题 / 动机 / 经验 / 卡点 / 周期 / 时间 / 成功标准），不是 7 个学习目标；
               旧文案「目标 6/7」会让用户读成「我有 7 个目标」。
               2026-11-06 审计 §4：窄屏那行只留「画像」二字（桌面仍是「学情画像」）——
               右上角读作「画像 6/7」，与审计要求的措辞一致；字数不变，不挤占
               与阶段导航共享的那一行。 -->
          <strong><span class="panel__head-lead">已了解</span><span class="panel__head-ext">的情况</span></strong>
          <span
            class="panel__count"
            :title="live.defaultCount ? '平台先按默认填了几项，尚未经你确认。可直接在对话里改' : undefined"
          ><span class="panel__count-k">{{ live.filledCount }}</span><span class="panel__count-total">/{{ live.totalFields }}</span></span>
          <span class="panel__caret" aria-hidden="true">{{ panelExpanded ? '▾' : '▸' }}</span>
        </button>
        <!-- 面板背后的遮罩（2026-11-05 用户裁定）：窄屏面板是悬浮层，直接浮在聊天字上，
             右边还露出半截气泡的边角；压暗一层让面板成为唯一焦点，点遮罩即收起 -->
        <div v-if="panelOpen" class="panel__mask" aria-hidden="true" @click="togglePanel"></div>
        <div class="panel__body">
          <!-- 内容整体包进 .panel__scroll（2026-11-05）：窄屏面板内部滚动时半颗「开始新规划」
               被滚动视口硬切在底边。滚动发生在内层，底缘渐隐 mask 才能只作用于内容、
               不把面板自己的描边/圆角/投影一起淡掉（sticky 伪元素钉不进 padding 区，已试无效） -->
          <div class="panel__scroll">
          <!-- 进度条把「已确认」与「系统默认」都算作已填：2/7 + 3 默认只显示 28% 会让用户
               在方案已成形时以为还差一大半。默认段用中性灰，不抢已确认的蓝。 -->
          <!-- 灰段图例（2026-12-09）：卡头计数只写「已确认/总数」，而这条把「系统默认」也
               算进去，5/7 的宽度配 2/7 的文字是同屏两个读数打架——原先靠卡头那半句
               「N 项由导师安排」解释，正文删掉后图例改挂在条上（口径进 title，不占版面）。 -->
          <div
            class="panel__bar"
            role="progressbar"
            :title="live.defaultCount ? `蓝色 ${live.filledCount} 项已确认，灰色 ${live.defaultCount} 项由导师先按默认填` : `${live.filledCount} 项已确认`"
            :aria-valuenow="live.filledCount + live.defaultCount"
            :aria-valuemin="0"
            :aria-valuemax="live.totalFields"
          >
            <i class="panel__bar-done" :style="{ width: (live.filledCount / live.totalFields) * 100 + '%' }"></i>
            <i class="panel__bar-default" :style="{ width: (live.defaultCount / live.totalFields) * 100 + '%' }"></i>
          </div>
          <div class="panel__confidence">{{ stageLabel }}</div>

          <!-- 按状态分组（2026-11-06 走查「斑马纹」）：已收集的排上面、各成独立圆角浅灰块；
               待补充的收拢到底部，2 列紧凑小标签（不再每项占两行高） -->
          <ul class="checklist">
            <li
              v-for="f in doneFields"
              :key="f.key"
              class="field field--done"
              :class="{ 'field--fresh': f.fresh }"
            >
              <!-- 原型 .wf-field__mark：done = 绿 18% 浅底 + 绿字勾 -->
              <span class="field__mark">
                <svg viewBox="0 0 24 24" width="11" height="11"><path fill="currentColor" d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z"/></svg>
              </span>
              <div class="field__body">
                <div class="field__label">{{ f.label }}</div>
                <div v-if="f.value" class="field__value" :title="f.value">{{ f.value }}</div>
              </div>
            </li>
          </ul>
          <!-- 系统默认/推断项（2026-11-17）：不再打成绿勾混进「已收集」，单独成组，
               让用户一眼看出「哪些是平台按默认在规划、还没校准」。
               2026-11-18 视觉降噪：去掉黄色圆标与黄底，改中性虚线卡；
               同日用户反馈不要每张卡重复「默认 · 待校准」标签——组状态只由
               虚线卡与面板头的「N 默认」承担。 -->
          <div v-if="defaultFields.length" class="todo">
            <div class="todo__head">由导师为你安排（{{ defaultFields.length }}）</div>
            <ul class="checklist checklist--default">
              <li
                v-for="f in defaultFields"
                :key="f.key"
                class="field field--default"
              >
                <span class="field__mark field__mark--default" aria-hidden="true">·</span>
                <div class="field__body">
                  <div class="field__label">{{ f.label }}</div>
                  <div v-if="f.value" class="field__value" :title="f.value">{{ f.value }}</div>
                </div>
              </li>
            </ul>
          </div>
          <div v-if="todoFields.length && live.entryState !== 'exploratory'" class="todo">
            <div class="todo__head">{{ todoHeadLabel }}（{{ todoFields.length }}）</div>
            <ul class="todo__tags">
              <li v-for="f in todoFields" :key="f.key" class="todo__tag"><span class="todo__o">○</span>{{ f.label }}</li>
            </ul>
          </div>
          </div>
          <!-- 移动端开始新规划入口（2026-11-05 UX 审计）：唯一入口 .chat__clear 在 ≤1100px
               被 display:none 后移动端无任何替代入口。窄屏头部一行已被阶段导航+学情画像
               药丸占满，这里收进悬浮面板底部（点「学情 6/7」两步可达）；
               桌面端仍走头部按钮，不重复。
               2026-11-05 二次调整：从滚动层里挪出来钉在面板底部——之前它在滚动层末尾，
               静止时整颗溶进底缘渐隐带里，用户以为按钮没了（本次反馈）；钉死后永远可见，
               滚动层里只剩清单本身，配合渐隐带也不会再出现半颗按钮 -->
          <button type="button" class="panel__clear" @click="doReset">开始新规划</button>
        </div>
      </aside>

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
          <button type="button" class="chat__clear" @click="doReset">开始新规划</button>
        </div>

        <!-- 会话态内 start 失败：错误条 + 重试（初始态 errorbar 在此视图不渲染）；
             主动停止走「已停止」分支，不误报「连接失败」 -->
        <div v-if="live.failed === 'start' && !live.stopped" class="errorbar chat__errorbar">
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
            </div>
          </template>

          <!-- typing：等待首个 delta 期间（2026-12-05 统一紧凑态）：
               此前这里挂的是完整 AI 气泡壳（白底+描边+阴影），气泡内只有三个点，
               首轮看就是「一整条空框」；第 4 轮起又因内容宽度不同读成悬浮三点。
               现在整态走 .msg--typing：不计气泡壳、宽度随内容，所有轮次同一副面孔。 -->
          <div v-if="live.sending && !live.streamingText" class="msg msg--ai msg--typing">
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
        <!-- 方案协商入口（2026-11-18 用户复选：保持在输入框上方）：
             确认动作与输入区同组，不随消息流滚走；方案正文与调整快选仍在上方对话里。
             入口只负责打开方案卡，确认动作发生在卡内。 -->
        <div v-if="loggedIn && live.started && !live.sending && live.stage === 'proposing' && live.proposal && !showProposal" class="proposal-invite">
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
              :class="{ 'composer__send--off': startFailed || showProposal || !!live.stopped || terminalLocked || !input.trim() }"
              :disabled="startFailed || showProposal || !!live.stopped || terminalLocked || !input.trim()"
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


    <!-- 方案确认浮层：dialog 语义 + 打开时移焦/关闭归还（onProposalKey/watch showProposal） -->
    <div
      v-if="showProposal"
      ref="overlayRef"
      class="overlay"
      role="dialog"
      aria-modal="true"
      aria-label="方案确认"
      tabindex="-1"
      @click.self="onOverlayBackdrop"
    >
      <!-- 预览：对齐原型 dialog 三段 —— head（eyebrow + 标题 + 关闭 ×）/
           body（rows + 大纲 + 提示）/ 贴底 foot（ghost「再补充」+ primary「确认」）。
           readOnlyReview：generating/done 期的只读回看（方案已消费，foot 只给「返回」） -->
      <!-- 2026-12-05：确认面板抽成 GoalProposalPanel（C 端 / 管理台共用），
           结构、字段映射与后台右栏同源，避免两端各维护一套。 -->
      <GoalProposalPanel
        v-if="reviewVisible && reviewProposal"
        class="proposal--confirm"
        :proposal="reviewProposal"
        :readonly-review="readOnlyReview"
        :confirming="confirming"
        :error="confirmError ? '确认失败' : ''"
        :material-count="materialCount"
        @close="dismissProposalX"
        @confirm="doConfirm"
        @supplement="supplementViaChat"
        @retry="doConfirm"
      />

      <!-- 生成中 -->
      <div v-else-if="phase === 'generating'" class="proposal proposal--center">
        <span class="spinner"></span>
        <h2 class="proposal__title">正在生成你的路径…</h2>
        <!-- 等待态只讲两件事：还要多久、完成后去哪看。「可以离开」由下方的
             proposal__note 单独承担，同一屏不再说两遍（2026-10-29 全站副文审计） -->
        <p class="proposal__generating-note">{{ genWaitText }}</p>
        <div class="skeleton"><i style="width: 82%"></i><i style="width: 64%"></i><i style="width: 74%"></i></div>
        <div class="proposal__note">可以离开本页，完成后会出现在路径列表。</div>
        <!-- 回看方案（2026-11-05 UX 审计）：确认后提案浮层即被生成面板取代，原两个重开入口
             都以 stage=proposing 为门槛——生成期再无入口可复查刚确认过的方案。这里给只读回看。 -->
        <button v-if="proposalSnapshot" type="button" class="proposal__stop" @click="openReadOnlyReview">回看已确认的方案</button>
        <button type="button" class="proposal__stop" @click="live.stop()">
          <svg viewBox="0 0 24 24" width="12" height="12"><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor"/></svg>
          停止等待
        </button>
      </div>

      <!-- 生成结束（两态）：正常 = 路径已创建；分诊硬阻断 = 不生成路径，给阻断说明与补充重判退路
           （2026-11-05 UX 审计 P0：此前硬阻断信封也弹「路径已创建 · 生成中」假成功）
           合并取舍：采用 develop 的「同一张 done 卡片内分两态」结构（本分支此前是在卡片外另开
           一个 v-else-if 面板，两处并行会同时渲染出两张卡）。本分支的 #213 资产不丢——
           服务端落库的拒绝原文仍在阻断态里展示，见下方 hardBlocked 分支。 -->
      <div v-else-if="phase === 'done'" class="proposal proposal--center">
        <button
          type="button"
          class="proposal__x proposal__x--corner"
          aria-label="关闭"
          :title="CLOSE_ESC_HINT"
          @click="proposalDismissed = true"
        >×</button>
        <!-- 阻断态判据：优先服务端结构化 hardBlocked；老信封没有该字段时，
             回落到本分支 #213 的拒绝原文（completionNote 非空即硬阻断），两条都成立才判定态。 -->
        <template v-if="live.hardBlocked || live.completionNote">
          <!-- 阻断态：中性图标 + 事实标题，动作只有「留在本页」（补充说明在对话输入框发送，服务端会重判） -->
          <span class="done-ring done-ring--blocked" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="26" height="26"><path fill="currentColor" d="M12 2 1 21h22L12 2zm1 14h-2v2h2v-2zm0-8h-2v5h2V8z"/></svg>
          </span>
          <h2 class="proposal__title">这一目标暂不会生成学习路径</h2>
          <!-- 有服务端落库的拒绝原文就直接展示（用户要知道「为什么」）；没有才回落到通用说明。 -->
          <p class="proposal__generating-note">{{ live.completionNote || '情况有变化，可在对话里补充说明。' }}</p>
          <div class="proposal__actions proposal__actions--center">
            <button type="button" class="btn-primary btn-primary--lg" @click="proposalDismissed = true; proposalReviewRequested = false">回到对话</button>
          </div>
        </template>
        <!-- 无路径终局（answer-only / no_path）：既不是硬阻断，也绝不是「路径已创建」。
             服务端已显式落 terminalKind；这里给「继续补充目标」的出口，输入框保持可用，
             下一次发送会把会话重新打开（后端 continueConversation 的 reopen 分支）。 -->
        <template v-else-if="live.reopenableTerminal">
          <span class="done-ring" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="26" height="26"><path fill="currentColor" d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm1 15h-2v-2h2v2zm0-4h-2V7h2v6z"/></svg>
          </span>
          <h2 class="proposal__title">本次对话已结束</h2>
          <p class="proposal__generating-note">这次没有生成学习路径。想补充目标、换个方向或继续追问，直接在对话里发送即可。</p>
          <div class="proposal__actions proposal__actions--center">
            <button type="button" class="btn-primary btn-primary--lg" @click="continueSupplementalGoal">继续补充目标</button>
          </div>
        </template>
        <template v-else>
        <span class="done-ring">
          <svg viewBox="0 0 24 24" width="26" height="26"><path fill="currentColor" d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z"/></svg>
        </span>
        <!-- 2026-10-10 走查 W7：此处原写「路径已生成」，与「我的路径」页紧接的
             「主结构生成中，一般 1-2 分钟内完成…」并置矛盾（实为主结构已创建、生成刚启动）。
             改为与事实一致的「已创建 + 正在生成」两段式。 -->
        <h2 class="proposal__title">路径已创建</h2>
        <!-- 只保留「还在生成」这一条会改变预期的事实；去哪看进度由正下方的
             「查看我的路径」按钮表达，不再在句子指一次路（2026-10-29 全站副文审计）。
             P22 缺陷3：句子跟随 generation-status 真实状态——生成完成后不再说
             「还在生成中」，换成完成/失败的事实（见 doneGenNote）。 -->
        <p class="proposal__generating-note">{{ doneGenNote }}</p>
        <!-- 完成态动作行（2026-11-06 走查 图1）：只留两颗等高并排钮——留在本页(35%) +
             查看我的路径(65%)，同为 40px 高 / 8px 圆角。此前主钮走 --lg 档（≈52px）、
             次钮是 32px 基座，并排却一高一矮；宽比表达主次，不再靠高度差。
             「回看已确认的方案」整颗删除：用户 1 秒前刚在预览弹窗点过「确认，生成我的路径」，
             不需要在同一个动作后立刻回看一遍刚确认过的东西。 -->
        <div class="proposal__final">
          <button type="button" class="btn-ghost" @click="proposalDismissed = true; proposalReviewRequested = false">留在本页</button>
          <button type="button" class="btn-primary" @click="goPaths">查看我的路径</button>
        </div>
        <!-- 返回方案：只在方案还在（stage=proposing）时给，退到预览卡；无路可回时不给。
             降为底部次级动作（原来挤在动作行里会打破 35/65 两栏版式） -->
        <button v-if="live.stage === 'proposing' && live.proposal" type="button" class="proposal__stop" @click="phase = 'preview'; proposalReviewRequested = false">返回方案</button>
        </template>
      </div>
    </div>

    <!-- AI 生成提示已并入输入框下方那行（2026-11-07 用户走查 图2）：初始态原先在这里
         沉底（margin-top:auto），1440p 下与输入框相隔数百像素；现在与「Enter 发送」同行。
         页脚只在入口态出（见上方 main.entry 末尾的 V2Footer）：对话工作台本身仍满视口、
         零文档滚动（2026-09-27 用户反馈「窗口为什么还滚动了，页脚还得往下滑」）——
         入口态没有 chat 锁高，是一张读完就走的落地页，其余六个主 Tab 都有页脚，
         这一页独缺会在切页时少一条地标（2026-12-05 走查）。 -->
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useIsDark } from '@/composables/useIsDark';

const isDark = useIsDark();
import { useRoute, useRouter } from 'vue-router';
import { useGoalLive, type LiveMessage } from './useGoalLive';
import { forgetRecentGoalForUser, loadRecentGoalsForUser, rememberRecentGoalForUser, withoutResumedEntry, type RecentGoalEntry } from '@/utils/recentGoals';
import V2Nav from './V2Nav.vue';
import V2Footer from './V2Footer.vue';
import GoalProposalPanel from '@/components/goal/GoalProposalPanel.vue';
import AiContentNote from '@/components/AiContentNote.vue';
import MaterialUploadArea from '@/components/learning/MaterialUploadArea.vue';
import type { UploadedMaterial } from '@/api/materials';
// 专题入口条（?topic=<slug>）：只取公开安全子集，不拉后台详情。
// 登录判据已随上游改走 userStore.hasSession（2026-12-12 登录态跨标签页同步）。
import { getPublicTopicPack } from '@/api/topicPacks';
import { useUserStore } from '@/stores/user';
import { currentUserId, dropLegacyRecentGoalsStorage, getGoalConversationCid, clearGoalGenTracking, getGoalGenTracking, setGoalGenTracking } from '@/utils/sessionCleanup';
import { cachedMessageHtml, plainMessageHtml } from '@/utils/messageMarkdown';
import { toast } from '@/utils/toast';
import { resolveVisualScale } from '@/utils/zoom';
import { askConfirm } from '@/views/admin-redesign/useConfirm';
import { proposalEntryCopy } from './goalStageCopy';
import { learningAPI, type GenerationLifecycleDTO } from '@/api/learning';
import { isGenerationSettled } from './learningPathProgress';

const route = useRoute();
const router = useRouter();
const live = useGoalLive();
const userStore = useUserStore();
/* 2026-12-10「有登录没登录」走查：此前是一枚 setup 时求值的 const（读 localStorage 标记）。
   另一个标签页完成登录后，本页不会重新求值：正文继续让你登录，顶栏却已按 cookie
   显示通知。改读 store 的响应式 hasSession，由 App.vue 的 storage 监听跨标签页同步。 */
const loggedIn = computed(() => userStore.hasSession);
const recentGoalsUserId = computed(() => userStore.user?.id || currentUserId());
let recentGoalsLoadGeneration = 0;

/* 移动端信息清单折叠：桌面（>900px）恒展开，窄屏默认折叠，点击顶栏展开/收起 */
const narrowMq = typeof window !== 'undefined' ? window.matchMedia('(max-width: 1100px)') : null;
/* iOS 键盘 / 双指缩放只改 visualViewport，不改 layout viewport；锁高页要按可见高度收缩，
   否则输入框与底部动作被键盘盖住。--vvh 是视觉 px，CSS 里再除 --vp-zoom 折回逻辑 px。 */
const vvh = ref(0);
function syncVvh() {
  vvh.value = Math.round(window.visualViewport?.height ?? window.innerHeight);
}
const isNarrow = ref(narrowMq?.matches ?? false);
const panelOpen = ref(false);
const panelExpanded = computed(() => !isNarrow.value || panelOpen.value);
/** 输入上限：后端 GOAL_INPUT_MAX_CHARS 是 4096，前端再收紧只会把「贴一段背景」截断，对齐后端 */
const INPUT_MAX = 4096;
/* 短字段双列（2026-11-05 用户裁定）：期望周期 / 可用时间通常只有「30 天」「25 分钟」几个字，
   各占一整行把面板撑到要滚动；这两项改半宽小卡并排，面板一屏更装得下 */
/* 双视图（初始态/会话态）各自渲染一份的错误条与输入提示，文案收成单源避免改一处漏一处 */
const ATTACH_HINT = '添加资料：从资料库勾选、上传或拖入输入框';
const SEND_SHORTCUT_HINT = 'Enter 发送 · Shift+Enter 换行';
/** 生成中发送键变成停止方块：补一句 hover 说明，纯图标按钮不靠自己猜 */
const STOP_WAIT_HINT = '停止等待回复';
const CLOSE_ESC_HINT = '关闭（Esc）';
/* 首轮 start 失败且尚无任何 AI 回复：底部输入框不能继续「假装能问」，否则用户会再次失败 */
const startFailed = computed(() => live.failed === 'start' && !live.stopped);
/* 停止等待 ≠ 取消任务：SSE/非流式都只中止本页请求，服务端生成可能仍在继续。
   有会话时「查看最新进展」走快照回读（useGoalLive.retry），无会话（首轮未创建）只能重新开始。 */
const stoppedWaitText = computed(() =>
  live.hasSession()
    ? '已停止等待，稍后可回来查看结果。'
    : '已停止等待，本轮未创建会话'
);
const stoppedRetryLabel = computed(() => (live.hasSession() ? '查看最新进展' : '重新开始'));
/* 移动端输入框 placeholder 缩短（长文案换行后被裁，占两行以上无法完整显示） */
const entryPlaceholder = computed(() => isNarrow.value ? '先说说你想解决什么…' : '先说说你最近想解决什么，或现在卡在哪里…');
/** 已生成路径 = 对话终局（后端 /reply 只回终局快照，不再产生回合）；输入区锁定。 */
const terminalLocked = computed(() => (live.stage === 'completed' || live.isCompleted) && !!live.learningPath);
const chatPlaceholder = computed(() => {
  // 浮层打开期间输入区随遮罩锁定（P21 走查）：占位符改为交代「为什么发不了、出路在哪」。
  // 三个分支各说各的事实：Esc 只在审阅/完成态能关浮层，generating 态只能等或停止；
  // 不写「上方/下面」这类方位指路（文案门禁 R2）
  if (showProposal.value) {
    if (phase.value === 'generating') return '正在生成路径，进度见弹窗';
    if (phase.value === 'done') {
      // 合并取舍：develop 的硬阻断分支 + 本分支「done 但确实没有路径」的兜底。
      // 只取 develop 会把「非硬阻断的异常无路径态」说成「路径已创建」（假成功正是它的反面）。
      if (live.hardBlocked) return '这一目标不会生成路径，可回对话补充说明';
      if (live.reopenableTerminal) return '本次没有生成学习路径，可直接补充目标或继续追问';
      return live.learningPath
        ? '路径已创建，先在弹窗里选择下一步'
        : '本次没有生成学习路径，原因见弹窗';
    }
    return '先处理方案确认弹窗，Esc 可回到对话';
  }
  // 不写「上方」：输入框与重试按钮同屏，点哪儿由位置自明（文案门禁 R2）
  if (live.stage === 'completed' || live.isCompleted) {
    // 2026-12-12 操作流走查：已生成路径的会话在后端是终局——/reply 直接回快照，
    // 用户发出的追问不会落库也没有回复。输入框此前却写着「可继续追问」，
    // 实际发出去石沉大海。这里锁住并指路；无路径的 answer-only 终局仍可重开，保持可输入。
    if (!live.learningPath) return '本次对话已结束，可补充目标继续';
    /* 移动端输入框只有一行高（36px），长句会折行后被裁掉一半——手机上看不到「开始新规划」。
       窄屏只说最短的下一步；完整说法留给宽屏。 */
    return isNarrow.value
      ? '路径已创建；去「学习路径」继续'
      : '路径已创建，本会话已结束；去「学习路径」继续，或点「开始新规划」';
  }
  if (startFailed.value) return '首轮对话失败，请先重试';
  if (live.stopped) return '已停止等待，可先查看进展或重新开始';
  // 方案已成形（2026-11-18）：输入框的职责从「回答澄清问题」变成「说调整 or 去确认」，
  // 占位符必须跟着阶段走，否则用户还在按「回答问题」理解这个框，不知道可以直接确认。
  if (live.stage === 'proposing' && live.proposal) {
    return isNarrow.value
      ? '想调整哪块直接说。'
      : '想调整方向可直接输入。';
  }
  return isNarrow.value ? '回答问题，或补充基础、时间…' : '回答导师的问题，或补充你的基础、时间和限制…';
});
function togglePanel() {
  if (!isNarrow.value) return;
  panelOpen.value = !panelOpen.value;
}
function onNarrowChange(e: MediaQueryListEvent) {
  isNarrow.value = e.matches;
}

/* ---------- 键盘快捷键 ---------- */
/* Escape 已在 onProposalKey 中处理方案浮层关闭；
   此处预留扩展位：后续 live 支持 cancel() 时可加 Escape 中止生成 */

/** 稳定 key 渲染消息列表（失败气泡移除/追加时避免 DOM 复用错乱） */
const keyedMessages = computed(() =>
  live.messages.map((m, i) => ({ key: m.id ?? `i_${i}`, msg: m }))
);
/** 快捷补充挂载门控（2026-11-05 屏效比「旧选项销毁」）：只在最新一条消息是 AI 时挂载——
    用户一旦回复（点胶囊或手动打字），上一轮胶囊立刻消失；AI 新回合到位时换装本轮新选项 */
const repliesActive = computed(
  () => live.messages.length > 0 && live.messages[live.messages.length - 1]?.role === 'ai'
);
const entryCopy = computed(() => proposalEntryCopy());
/* 快选行不再显示可见标签（2026-11-03 用户反馈「直接不要这个提示」）：
   「也可以直接选（点选填入输入框，可多选）」及按阶段变体、只教一次的逻辑一并移除，
   用法说明只保留给读屏器。 */

onMounted(() => {
  window.addEventListener('keydown', onProposalKey);
  window.addEventListener('resize', onViewportResize);
  window.addEventListener('resize', syncOverlayTop);
  // iOS 键盘不改布局视口高度、只改 visualViewport，需单独监听（Android 的
  // viewport meta 带 interactive-widget=resizes-content，走上面的 resize）
  window.visualViewport?.addEventListener('resize', onViewportResize);
  narrowMq?.addEventListener('change', onNarrowChange);
  syncVvh();
  window.visualViewport?.addEventListener('scroll', onViewportResize);
  // 每次进入页面随机展示一批场景
  shuffleScenes();
  const cid = typeof route.params.conversationId === 'string' ? route.params.conversationId : '';
  // 开放专题包入口：?topic=<slug>（可带 ?code=）。深链恢复（有 cid）优先，入口横幅只在初始态出现；
  // 专题加载失败不阻断——横幅提示原因，普通对话照常可开始。
  const entryCode = typeof route.query.code === 'string' ? route.query.code : undefined;
  // P2-10：首页预设方向带入（?seed=…）→ 作为首条消息直接开始澄清，不丢失用户点击的意图
  const seeded = typeof route.query.seed === 'string' ? route.query.seed.trim() : '';
  if (topicSlug.value && !cid) {
    resetToEntry();
    // 专题入口 + 预设方向同时出现时，不自动发送：先让专题解析完（保证 topicPackId 随 start 提交），
    // 方向填入输入框由用户确认发送。
    if (seeded) input.value = seeded;
    void loadTopicEntry(topicSlug.value, entryCode);
  } else if (seeded) {
    resetToEntry();
    // 不在此处手动清 query：会话开始后 conversationId watcher 会用 params 覆盖 URL（自然去掉 seed），
    // 手动 replace 会与 route.params 的 reset watcher 竞争，导致刚推入的消息被清回初始态。
    void startWith(seeded);
    return;
  }
  if (cid && cid !== live.conversationId) {
    resumeFromRoute(cid);
  } else if (cid) {
    // 组件复用且 URL 仍指向当前旧会话：同样是「打开旧会话」，不自动弹完成面板
    autoOpenDone.value = false;
  } else if (!cid && live.started) {
    // SPA 内从旧会话切回无参路由（点底部「目标规划」tab、路径页「新目标」、知识图谱
    // 「开始学习」都会走到这里）：清掉模块级残留的上一轮对话回到初始态；
    // localStorage 保留，仍可「继续上次的规划」恢复。这也是移动端会话态唯一的
    // 「开始另一个目标」出口——页面内不再单设「新目标」按钮（见 .composer__hint 注释）。
    resetToEntry();
  }
  // 草稿回填：刷新后长草稿不丢，并聚焦到输入框（EG14）
  if (restoreDraft()) {
    void nextTick(() => (chatInputEl.value ?? entryInputEl.value)?.focus());
  }
  // 生成跟踪恢复（P22 缺陷2）：本地记着 pathId 且仍在生成 → 重显 pill 并续轮询。
  // 放 onMounted（而非 immediate watcher）：genTrack 声明在下方，避免引用未初始化绑定。
  void restoreGenTracking();
});

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onProposalKey);
  window.removeEventListener('resize', onViewportResize);
  window.removeEventListener('resize', syncOverlayTop);
  window.visualViewport?.removeEventListener('resize', onViewportResize);
  window.visualViewport?.removeEventListener('scroll', onViewportResize);
  narrowMq?.removeEventListener('change', onNarrowChange);
  // 离页中止在途 SSE：旧实现只停轮询、不 abort 生成，切到学习台后请求仍跑到
  // 90s 停滞 / 10min 总闸，服务端把这轮生成跑完（计费+占槽位），结果写进已卸载实例。
  live.stop();
  // 离页/刷新前把在途草稿落盘（防抖窗口内未落的那一版）
  window.clearTimeout(draftTimer);
  saveDraft();
  // 生成状态轮询只属于本页存活期：离页即停，不留后台常驻请求（P22 缺陷4 修法要求）
  stopGenPolling();
});

/** 清回初始态（内存 + 组件局部状态；live.resetView 保留 localStorage 恢复入口） */
function resetToEntry() {
  live.resetView();
  phase.value = 'preview';
  /* 新开一条规划：确认后应该弹「路径已创建」结果面板。 */
  autoOpenDone.value = true;
  proposalDismissed.value = false;
  proposalReviewRequested.value = false;
  proposalSnapshot.value = null;
  readOnlyReview.value = false;
  confirmError.value = false;
  input.value = '';
  // 挂载列表归零（资料跟路径生成走）：新目标干净起步，旧资料不会静默跟到下一次生成
  attachedMaterials.value = [];
}

/** 路由 cid 恢复入口：失败且本地无会话可回退时明示——否则坏 cid 链接打开
    只见全新初始页，用户以为内容丢了（P2）；本地有会话时初始页已有
    「恢复失败，点这里重试」按钮承接，不重复弹 */
function resumeFromRoute(cid: string) {
  /* 从最近会话/深链打开旧会话：即使它已经是「路径已创建」终态，也不该再弹一次成功面板
     ——那是上一次生成的回执，不是这次操作的结果。只有本页内新确认/新完成才自动弹。 */
  autoOpenDone.value = false;
  void live.resumeById(cid).then((ok) => {
    if (!ok) {
      autoOpenDone.value = true;
      if (!live.hasSession()) toast.error('原会话未能恢复，请从最近会话重试或开始新规划');
    }
  });
}

// 会话 ID 变化时同步视图状态（分享链接 / 恢复旧会话）
watch(
  () => route.params.conversationId,
  (cid) => {
    const next = typeof cid === 'string' ? cid : '';
    if (next && next !== live.conversationId) {
      resumeFromRoute(next);
      // 切到某会话的深链时回填该会话草稿（EG14）
      if (restoreDraft()) void nextTick(() => chatInputEl.value?.focus());
    } else if (!next && live.started) {
      // 导航到无参路由（如「规划新目标」）时组件被复用、onMounted 不重跑：
      // 这里清掉模块级残留的上一轮对话回到初始态；localStorage 保留，仍可恢复
      resetToEntry();
    }
  }
);

/* 会话开始后同步 URL（可刷新恢复、可分享） */
watch(
  () => live.conversationId,
  (cid) => {
    if (cid) rememberGoal(cid);
    const cur = typeof route.params.conversationId === 'string' ? route.params.conversationId : '';
    if (cid && cid !== cur) {
      router.replace({ name: 'V2GoalConversation', params: { conversationId: cid } });
    }
  }
);

/* 专题入口（?topic=）在 SPA 内互跳时同样要重解析：分享链接/公告入口可能从站内点进来。
   会话已经开始则不改归属——已落库的 topicPackId 由服务端持有，不因 URL 变化漂移。 */
watch(
  () => route.query.topic,
  (slug) => {
    if (typeof slug !== 'string' || !slug.trim()) {
      if (topicEntry.value || topicEntryError.value) {
        topicEntry.value = null;
        topicEntryError.value = '';
        live.setTopicPack(null);
      }
      return;
    }
    if (live.started) return;
    void loadTopicEntry(slug.trim(), typeof route.query.code === 'string' ? route.query.code : undefined);
  }
);

function goPaths() {
  router.push(`/learning-paths?from=goal&conversationId=${live.conversationId}`);
}

const input = ref('');
/* 两个输入框（初始态/会话态互斥渲染）的 DOM 引用：autogrow 用 */
const entryInputEl = ref<HTMLTextAreaElement | null>(null);
const chatInputEl = ref<HTMLTextAreaElement | null>(null);
/** 自增高（移植自增高输入框 autogrow）：rows=1 固定单行时 max-height:120px 是死样式，
    多行输入被裁。内容变化后按 scrollHeight 重设高度，上限 120 */
function autogrow(el: HTMLTextAreaElement | null) {
  if (!el) return;
  el.style.height = 'auto';
  el.style.height = Math.min(el.scrollHeight, 120) + 'px';
}
// 走 watch 而非 @input：点选快选/发送后清空是程序改值，不触发 input 事件
watch(input, () => {
  void nextTick(() => { autogrow(chatInputEl.value); autogrow(entryInputEl.value); });
});

/* 草稿持久化（EG14）：长草稿刷新即丢。按会话键写 localStorage，防抖保存、发送后清除、
   刷新回填并聚焦。无会话时用 'entry' 键承接初始态草稿。 */
const DRAFT_PREFIX = 'wf_goal_draft:';
function draftKey(): string {
  const cid = live.conversationId
    || (typeof route.params.conversationId === 'string' ? route.params.conversationId : '')
    || 'entry';
  return DRAFT_PREFIX + cid;
}
function saveDraft() {
  try {
    if (input.value.trim()) localStorage.setItem(draftKey(), input.value);
    else localStorage.removeItem(draftKey());
  } catch { /* 隐私模式忽略 */ }
}
function clearDraft() {
  try { localStorage.removeItem(draftKey()); } catch { /* 忽略 */ }
}
/** 回填草稿；命中时返回 true（决定是否聚焦） */
function restoreDraft(): boolean {
  try {
    const v = localStorage.getItem(draftKey());
    if (!v) return false;
    input.value = v;
    return true;
  } catch { return false; }
}
let draftTimer = 0;
watch(input, () => {
  window.clearTimeout(draftTimer);
  draftTimer = window.setTimeout(saveDraft, 400);
});

/* 最近会话：本地留存当前账号最近 5 次会话的 id 与首句摘要；旧共享键不迁移。 */
const recentGoals = ref<RecentGoalEntry[]>([]);
function rememberGoal(id: string) {
  const ownerId = recentGoalsUserId.value;
  if (!id || !ownerId) return;
  const first = live.messages.find((m) => m.role === 'user' && m.content)?.content?.replace(/\s+/g, ' ').trim() || '';
  const preview = (first || '未命名规划').slice(0, 40);
  recentGoals.value = rememberRecentGoalForUser(ownerId, { id, preview, at: Date.now() });
}
function forgetRecentGoal(userId: string, id: string) {
  const next = forgetRecentGoalForUser(userId, id);
  if (recentGoalsUserId.value === userId) recentGoals.value = next;
}
/** 行尾手动移除（2026-11-17）：只删本地回访入口，不动云端会话；下次进来不再出现。 */
function removeRecentGoal(entry: RecentGoalEntry) {
  const ownerId = recentGoalsUserId.value;
  if (!ownerId || !entry?.id) return;
  forgetRecentGoal(ownerId, entry.id);
}
/** 最近列表剔除恢复卡指向的那条（同一条会话不出现两个入口）。与 live.hasSession() 一样
    在渲染时现取本地会话 id：它随会话开始/重置变化，不挂在响应式源上，函数调用才是最新值。 */
function visibleRecentGoals(): RecentGoalEntry[] {
  return withoutResumedEntry(recentGoals.value, getGoalConversationCid());
}

function resumeTitle(): string {
  if (live.failed === 'resume') return '上次恢复失败，点击重试';
  const cid = getGoalConversationCid();
  const match = cid ? recentGoals.value.find((r) => r.id === cid) : undefined;
  return match?.preview || '继续上次未完成的规划';
}

watch(recentGoalsUserId, (nextId, previousId) => {
  recentGoalsLoadGeneration += 1;
  dropLegacyRecentGoalsStorage();
  recentGoals.value = loadRecentGoalsForUser(nextId);
  if (previousId && previousId !== nextId) {
    if (live.started) resetToEntry();
    if (typeof route.params.conversationId === 'string') {
      void router.replace({ name: 'V2GoalConversation' });
    }
    // 切号：上一账号的生成跟踪作废，改读新账号的持久键（键按 userId 作用域）
    stopGenPolling();
    genTrack.value = null;
    void restoreGenTracking();
  }
}, { immediate: true });

async function openRecentGoal(id: string) {
  const ownerId = recentGoalsUserId.value;
  if (!ownerId) return;
  const generationAtStart = recentGoalsLoadGeneration;
  const ok = await live.resumeById(id);
  if (recentGoalsUserId.value !== ownerId || generationAtStart !== recentGoalsLoadGeneration) return;
  if (!ok) {
    if (live.resumeErrorStatus === 404) {
      forgetRecentGoal(ownerId, id);
      toast.info('这条会话已不可用，已从最近会话中移除');
    }
    return;
  }
  await router.push({ name: 'V2GoalConversation', params: { conversationId: id } });
}

function recentTime(at: number): string {
  const d = new Date(at);
  const now = new Date();
  const dayDiff = Math.floor((new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
    - new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) / 86400000);
  if (dayDiff <= 0) return '今天';
  if (dayDiff === 1) return '昨天';
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}
/** 当前展示轮的快捷补充入口（快选为勾选语义：全部常驻，点选打勾，再点取消） */
const currentQuickReplies = ref<Array<{ text: string; icon?: string }>>([]);

/* ---------- 资料挂载层（资料跟路径生成走）：挂载列表随对话走，随请求带给后端 ---------- */
const uploadRef = ref<{ openPicker: () => void; addFiles: (files: File[]) => void } | null>(null);
const materialCount = ref(0);
/** 本次目标显式挂载的资料：MaterialUploadArea 双向维护；变化时整包同步进 useGoalLive，
 *  随 start/reply/confirm 请求以 materialIds 带给后端（空列表 = 本次不注入资料）。 */
const attachedMaterials = ref<UploadedMaterial[]>([]);
watch(attachedMaterials, (list) => {
  live.setAttachedMaterials(list.map((material) => material.id));
});
/* ---------- 开放专题包入口（?topic=<slug>）：一条横幅 + 复用现有会话，不另开页面 ----------
   专题资料挂在 B 端专题目录下，不占用户资料库配额，因此不进 MaterialUploadArea 的 chips
   （上传区仍是「用户自有资料、最多 3 份」的口径）。这里只显示专题名/边界/资料数，
   topicPackId 随 start 提交，包内资料由服务端自动挂载（上限 12 份）。 */
interface TopicEntryInfo {
  id: string;
  slug: string;
  title: string;
  summary: string | null;
  audience: string | null;
  scopeInclude: string[];
  scopeExclude: string[];
  materialCount: number;
}
const topicEntry = ref<TopicEntryInfo | null>(null);
/** 专题加载失败原因：'missing'（不存在/未开放）| 'code'（需要口令或口令错误）| '' */
const topicEntryError = ref<'' | 'missing' | 'code'>('');
const topicCode = ref('');
const topicLoading = ref(false);
const topicSlug = computed(() => (typeof route.query.topic === 'string' ? route.query.topic.trim() : ''));
/** 边界一句话：优先排除项（用户最想知道「不学什么」），没有则取覆盖范围前两项 */
const topicBoundaryLine = computed(() => {
  const t = topicEntry.value;
  if (!t) return '';
  if (t.scopeExclude.length) return `不含：${t.scopeExclude.slice(0, 3).join('、')}`;
  if (t.scopeInclude.length) return `覆盖：${t.scopeInclude.slice(0, 3).join('、')}`;
  return t.summary || '';
});
async function loadTopicEntry(slug: string, accessCode?: string) {
  if (!slug) {
    topicEntry.value = null;
    topicEntryError.value = '';
    live.setTopicPack(null);
    return;
  }
  topicLoading.value = true;
  topicEntryError.value = '';
  try {
    const pack = await getPublicTopicPack(slug, accessCode);
    topicEntry.value = pack;
    live.setTopicPack(pack.id);
  } catch (err) {
    const status = (err as { status?: unknown })?.status;
    topicEntry.value = null;
    topicEntryError.value = status === 403 ? 'code' : 'missing';
    // 专题不可用时不带 topicPackId 开始：普通对话仍可进行，不因入口失效把用户堵死
    live.setTopicPack(null);
  } finally {
    topicLoading.value = false;
  }
}
/** 口令提交：口令进 URL query 后重试（刷新/转发仍可复现） */
function submitTopicCode() {
  const code = topicCode.value.trim();
  if (!code || !topicSlug.value) return;
  void router.replace({ name: 'V2GoalConversation', query: { ...route.query, code } });
  void loadTopicEntry(topicSlug.value, code);
}
const boxDropping = ref(false);
let boxDragDepth = 0;
function onBoxDragEnter() { boxDragDepth++; boxDropping.value = true; }
function onBoxDragOver(e: DragEvent) { e.preventDefault(); }
function onBoxDragLeave() {
  boxDragDepth = Math.max(0, boxDragDepth - 1);
  if (!boxDragDepth) boxDropping.value = false;
}
function onBoxDrop(e: DragEvent) {
  boxDragDepth = 0;
  boxDropping.value = false;
  const files = Array.from(e.dataTransfer?.files || []);
  if (files.length) uploadRef.value?.addFiles(files);
}
/** 从 input 中把某行追加/取消；为保持展示层薄，纯组件内实现 */
function toggleReply(text: string) {
  const t = text.trim();
  const cur = input.value.split('\n').map((s) => s.trim()).filter(Boolean);
  if (cur.includes(t)) {
    input.value = cur.filter((x) => x !== t).join('\n');
  } else {
    cur.push(t);
    input.value = cur.join('\n');
  }
}
/** 快捷 chip 的激活路径（走查 2026-11-01 P24）：chips 是多选勾选语义——点击 = 填入、
    再点 = 取消。原生 button 的 Enter/Space 等价一次点击：点选后焦点仍留在 chip 上，
    用户按 Enter 想发送，实际触发的是「取消」——刚填入的选项被反选、输入框静默清空、
    无任何请求。两条修法（多选勾选语义保持不变）：
    1) 任何激活（点击/键盘）后把焦点交还输入框——下一次 Enter 落在 textarea 上就是发送；
    2) 键盘 Enter/Space 只做「填入」半边：已勾选的 chip 再按只还焦点、不反选，
       杜绝键盘路径上的静默丢字（取消仍可点 chip，或聚焦后直接编辑输入框文本）。 */
function focusComposerInput() {
  void nextTick(() => (chatInputEl.value ?? entryInputEl.value)?.focus());
}
function pickReply(text: string) {
  toggleReply(text);
  focusComposerInput();
}
function keyboardReply(text: string) {
  if (pickedReplySet.value.has(text.trim())) {
    focusComposerInput();
    return;
  }
  pickReply(text);
}
/** 面板选项 = 当前轮全部快选，常驻展示（不随选中隐藏，保证再点可取消） */
const availableReplies = computed(() => currentQuickReplies.value);
/** 已选中的快选文本集合（驱动勾选态样式） */
const pickedReplySet = computed(() => new Set(input.value.split('\n').map((s) => s.trim()).filter(Boolean)));
const scrollEl = ref<HTMLElement | null>(null);
const phase = ref<'preview' | 'generating' | 'done'>('preview');
/* 本页内新完成的路径才自动弹「路径已创建」；从最近会话/深链打开旧的已完成会话时，
   默认收起结果面板，先让用户看到对话与方案（2026-12-11 走查：每次重进都弹一次成功框）。 */
const autoOpenDone = ref(true);
/** 确认提交中（2026-12-05）：弹窗不卸载，主按钮原位变加载态。 */
const confirming = ref(false);
/* 只读回看（2026-11-05 UX 审计）：确认进入生成期后，方案卡的两个重开入口都以
   stage=proposing 为门槛，用户再无入口复查自己刚确认过的方案。方案数据在确认响应
   落地后随信封清空（completed ext 不带 confirmedProposal），这里在页面留存最后一份
   快照供只读回看；foot 只给「返回」，不给确认/补充动作（方案已消费）。 */
const proposalSnapshot = ref<NonNullable<ReturnType<typeof useGoalLive>['proposal']> | null>(null);
watch(() => live.proposal, (p) => { if (p) proposalSnapshot.value = p; }, { immediate: true });
const readOnlyReview = ref(false);
const reviewReturnPhase = ref<'generating' | 'done'>('done');
/** 预览卡的展示条件：正常确认流（phase=preview + 实时方案）或只读回看（快照）。
    回看期间 phase 保持 generating/done 不变——生成计时与 phase 对齐 watch 都不被打断。
    confirming 期间必须继续挂载：确认回包会清空 live.proposal，此时用快照渲染，
    否则浮层会空一帧（2026-12-05 闪窗修复）。 */
const reviewVisible = computed(() =>
  readOnlyReview.value
    ? !!proposalSnapshot.value
    : phase.value === 'preview' && (!!live.proposal || confirming.value)
);
/** 预览卡渲染的方案数据：回看用快照，正常流用实时方案；提交中方案被消费时回落快照 */
const reviewProposal = computed(() =>
  (readOnlyReview.value || (confirming.value && !live.proposal))
    ? proposalSnapshot.value
    : live.proposal
);
function openReadOnlyReview() {
  if (!proposalSnapshot.value) return;
  reviewReturnPhase.value = phase.value === 'generating' ? 'generating' : 'done';
  readOnlyReview.value = true;
  confirmError.value = false;
  proposalDismissed.value = false;
  proposalReviewRequested.value = false;
}
function closeReadOnlyReview() {
  readOnlyReview.value = false;
}
/** 预览卡 ×：回看态返回原相位；正常确认流关闭浮层（可从「查看方案」重开） */
function dismissProposalX() {
  if (confirming.value) return;
  if (readOnlyReview.value) { closeReadOnlyReview(); return; }
  proposalDismissed.value = true;
  proposalReviewRequested.value = false;
}
/* P2-12：等待态加阶段文案（比三点动画更能留住人）。每秒 tick，按已等待秒数切换文案。 */
const waitTick = ref(0);
let waitTimer: ReturnType<typeof setInterval> | undefined;
function stopWaitTimer() { if (waitTimer) { clearInterval(waitTimer); waitTimer = undefined; } }
function startWaitTimer() { stopWaitTimer(); waitTick.value = 0; waitTimer = setInterval(() => { waitTick.value += 1; }, 1000); }
const waiting = computed(() => live.sending || phase.value === 'generating');
watch(waiting, (on) => { if (on) startWaitTimer(); else stopWaitTimer(); });
onBeforeUnmount(stopWaitTimer);
const CHAT_WAIT_STAGES: Array<[number, string]> = [
  [4, '正在整理你的想法…'],
  [12, '正在梳理关键信息…'],
  [30, '正在组织回复…'],
  [Infinity, '仍在生成，请稍候…'],
];
const GEN_WAIT_STAGES: Array<[number, string]> = [
  [15, '正在生成方案…'],
  [45, '仍在生成，请稍候…'],
  [Infinity, '比预期更久，可先停止等待，稍后回来查看结果。'],
];
function stageText(stages: Array<[number, string]>) {
  for (const [until, text] of stages) if (waitTick.value < until) return text;
  return stages[stages.length - 1][1];
}
const chatWaitText = computed(() => stageText(CHAT_WAIT_STAGES));
const genWaitText = computed(() => stageText(GEN_WAIT_STAGES));
/* 等待态只说「仍在生成」，不虚构内部阶段（拆解/排布/收尾前端无从得知，秒数推测会编造进度）；
   也不报秒数（2026-11-06 用户裁定）。超时档改说「可停止等待、稍后查看」，
   与停止语义（只中止本页等待，不取消后台任务）一致。 */
/* 用户消息内联编辑（仅最后一条用户消息可编辑） */
const editingMsgId = ref<string | null>(null);
const editingText = ref('');
const confirmError = ref(false);
/** 确认提交中（2026-12-05）：弹窗不卸载，主按钮原位变加载态。
   此前 doConfirm 先切 phase='generating'、回包后再落回 'preview'——而 confirmed 回包
   已清空 live.proposal，preview 分支无内容可渲染，浮层整块消失，等 learningPath 落地
   才被 watcher 重新拉起，这是「闪一下窗口」的根因。 */
async function doConfirm() {
  if (live.sending || confirming.value) return;
  confirmError.value = false;
  // 生成/完成面板取代审阅卡（浮层从审阅态切到进度态，不被 dismissed 拦住）
  autoOpenDone.value = true;
  proposalDismissed.value = false;
  phase.value = 'preview';
  confirming.value = true;
  try {
    await live.confirm();
    // 成功后不再回 preview：路径已创建（骨架可能仍在生成），统一进 done 面板。
    // 回包到 learningPath 落地之间只有这一种状态，浮层全程不卸载。
    phase.value = 'done';
    proposalReviewRequested.value = false;
  } catch {
    confirmError.value = true;
    proposalReviewRequested.value = true;
  } finally {
    confirming.value = false;
  }
}
/* ---------- 消息操作 ----------
   悬浮追踪、复制正文、点赞点踩上报、重新生成四个处理器随反馈栏组件一并退役
   （2026-11-06 走查：目标规划页不再挂 👍👎🔄📋）。
   失败恢复仍由气泡内联「重试」（doRetry）承担；用户消息编辑走 saveEdit（重发整轮）。 */

/* ---------- 用户消息内联编辑（仅最后一条用户消息可编辑） ---------- */
function canEditMessage(msg: LiveMessage): boolean {
  if (live.sending || editingMsgId.value) return false;
  if (live.isCompleted || live.stage === 'completed' || !!live.stopped) return false;
  const lastUserIdx = live.messages.map((x) => x.role).lastIndexOf('user');
  return lastUserIdx >= 0 && live.messages[lastUserIdx] === msg;
}

function startEdit(msg: LiveMessage, key: string) {
  editingMsgId.value = key;
  editingText.value = msg.content;
}

function cancelEdit() {
  editingMsgId.value = null;
  editingText.value = '';
}

/** 保存编辑：替换文本 → 裁掉其后所有消息 → 重新发送 */
async function saveEdit(msg: LiveMessage) {
  const t = editingText.value.trim();
  if (!t || t === msg.content) { cancelEdit(); return; }
  const idx = live.messages.indexOf(msg);
  if (idx < 0) { cancelEdit(); return; }
  live.messages.splice(idx, live.messages.length - idx, { ...msg, content: t });
  editingMsgId.value = null;
  editingText.value = '';
  try {
    await live.send(t, true);
  } catch { /* handled by live.failed */ }
}

const formatMessage = (text: string) => plainMessageHtml(text);
/* 长回复分段（2026-11-18 用户走查）：模型常把一整轮说成 6–8 行不断句的一段，
   在 13.5px 气泡里读成一堵墙。这里只对「没有空行/列表/代码块的单段长文本」做
   展示层切分：按句末标点每 2 句一段，最多保留原句序；短回复、已有结构的内容不动。
   只影响渲染，不改消息原文（复制/编辑拿到的仍是原话）。 */
const PARAGRAPH_MIN_CHARS = 90;
function withReadableParagraphs(text: string): string {
  const raw = (text || '').trim();
  if (raw.length < PARAGRAPH_MIN_CHARS) return text;
  if (/\n\s*\n/.test(raw)) return text;
  if (raw.includes('```') || /^\s*(?:[-*+]\s|\d+\.\s|#{1,6}\s|>)/m.test(raw)) return text;
  const sentences = raw.match(/[^。！？!?]+[。！？!?]+|[^。！？!?]+$/g);
  if (!sentences || sentences.length < 3) return text;
  const paragraphs: string[] = [];
  for (let i = 0; i < sentences.length; i += 2) {
    paragraphs.push(sentences.slice(i, i + 2).join('').trim());
  }
  return paragraphs.filter(Boolean).join('\n\n');
}
/* 历史消息 HTML 走 WeakMap 缓存（键=消息对象，对象稳定不重建）：响应式重渲不再每条
   重跑 markdown-it+DOMPurify（P2）。cachedMessageHtml 按 {text} 盒取缓存，这里给每条
   消息配一个稳定内容盒；流式文本是字符串字面量，保持 plainMessageHtml 直渲染 */
const htmlBoxCache = new WeakMap<object, { raw: string; text: string }>();
function messageHtml(m: LiveMessage): string {
  let box = htmlBoxCache.get(m);
  if (!box) {
    box = { raw: m.content, text: withReadableParagraphs(m.content) };
    htmlBoxCache.set(m, box);
  } else if (box.raw !== m.content) {
    box.raw = m.content;
    box.text = withReadableParagraphs(m.content);
  }
  return cachedMessageHtml(box);
}

/* 学情画像按状态分组（2026-11-17）：已确认 / 系统默认待校准 / 还没聊到，三态不再混算 */
const doneFields = computed(() => live.fields.filter((f) => f.status === 'done'));
const defaultFields = computed(() => live.fields.filter((f) => f.status === 'default'));
const todoFields = computed(() => live.fields.filter((f) => f.status === 'todo'));
/* 终态下这些字段不会再补进已生成的路径，继续叫「待补充」会让用户以为还要回来填。
   方案已成/已可生成时它们也不是阻塞项，改叫「可选补充」，与「可生成路径」不打架。 */
const todoHeadLabel = computed(() => {
  if (live.stage === 'completed' || live.isCompleted) return '当时未收集'
  if (live.stageIndex >= 2) return '可选补充'
  return '待补充'
});
const stageLabel = computed(() => {
  /* generating 与 stageIndex 无关：stageIndex 只在 stage 落库时翻转（proposing→ready），
     而「确认，生成我的路径」按下时 stageIndex 仍是 3 —— 此时面板顶还写「可生成路径」，
     与屏幕上正在转的生成浮层互相矛盾，读起来像还停在「等你点确认」。 */
  if (phase.value === 'generating') return '生成中…';
  /* 终态优先：stageIndex 在 completed 时也返回 3，旧口径会让已创建路径的会话
     永远挂着「可生成路径」，像还在等用户点确认（2026-12-11 走查）。 */
  if (live.stage === 'completed' || live.isCompleted) {
    return live.learningPath ? '路径已创建' : '本次未生成路径';
  }
  if (live.stageIndex === 3) return '可生成路径';
  if (live.stageIndex === 2) return '方案确认中';
  /* 澄清期状态字由三态清单推导（2026-11-17）：
     只把「还没聊到」算作还差；系统默认/推断项单独提示待校准，不再算成已收集。 */
  if (live.missingCount > 0 && live.defaultCount > 0) return `还差 ${live.missingCount} 项 · ${live.defaultCount} 项默认`;
  if (live.missingCount > 0) return `还差 ${live.missingCount} 项关键信息`;
  if (live.defaultCount > 0) return `${live.defaultCount} 项默认待校准`;
  return '关键信息已收齐';
});

/* ---------- 真实生成进度跟踪（走查 2026-11-02 P22） ----------
   确认约 1.5s 后端就落路径记录、会话 isCompleted，但阶段/课时生成还在后端跑（实测约 7 分钟）。
   会话 phase 只能证明「任务受理」，不能证明「生成完成」——pill 与完成弹层注一律以
   generation-status（复用 /learning-paths 的接口与 5s 节奏）为准。 */
const genTrack = ref<{ pathId: string; lc: GenerationLifecycleDTO | null } | null>(null);
/** 发起这次生成的会话 id（2026-11-06 走查 图4）：入口页据此把状态挂回「最近会话」那一行。
    会话内在场时取 live.conversationId；跨刷新恢复时取持久键里存下的 cid。 */
const genConversationId = ref('');
let genPollTimer = 0;
let genPollFails = 0;
/** 轮询间隔与列表页 schedulePolling 同节奏 */
const GEN_POLL_MS = 5000;
function stopGenPolling() {
  if (genPollTimer) { window.clearTimeout(genPollTimer); genPollTimer = 0; }
}
function scheduleGenPolling() {
  stopGenPolling();
  if (!genTrack.value) return;
  genPollTimer = window.setTimeout(() => { void pollGenStatus(); }, GEN_POLL_MS);
}
async function pollGenStatus() {
  const track = genTrack.value;
  if (!track) return;
  try {
    const lc = await learningAPI.getPathGenerationStatus(track.pathId);
    // 跟踪目标已被替换（重新确认出了新路径）：过期响应丢弃
    if (genTrack.value?.pathId !== track.pathId) return;
    genPollFails = 0;
    genTrack.value = { pathId: track.pathId, lc };
    if (isGenerationSettled(lc)) {
      // 终态已确认：清持久键（下次挂载不再回查），pill 保留终态直至离页
      clearGoalGenTracking(recentGoalsUserId.value);
      stopGenPolling();
      return;
    }
    scheduleGenPolling();
  } catch {
    if (genTrack.value?.pathId !== track.pathId) return;
    // 单次失败静默续轮询；连续多次失败停表（状态接口不可用时不空转，与列表页断路口径一致）
    genPollFails += 1;
    if (genPollFails < 6) scheduleGenPolling();
  }
}
/** 会话内拿到 pathId（确认信封 / 恢复信封）即开始跟踪并持久化（跨刷新恢复用） */
function trackPathGeneration(pathId: string) {
  const cid = live.conversationId || getGoalConversationCid() || '';
  if (cid) genConversationId.value = cid;
  if (genTrack.value?.pathId === pathId) return;
  stopGenPolling();
  genPollFails = 0;
  genTrack.value = { pathId, lc: null };
  setGoalGenTracking(recentGoalsUserId.value, pathId, cid);
  // 立即问一次状态，别让「确认生成进度」的空窗撑到第一个 5s 节拍
  void pollGenStatus();
}
/** 挂载/切号恢复（P22 缺陷2）：本地记着 pathId 且其仍在生成 → 重显 pill 并续轮询。
    终态则清键；状态接口暂不可得则本次不显示（下次挂载再试），不凭空造进行态。 */
let genRestoreSeq = 0;
async function restoreGenTracking() {
  const seq = ++genRestoreSeq;
  const saved = getGoalGenTracking(recentGoalsUserId.value);
  if (!saved?.pathId || genTrack.value?.pathId === saved.pathId) return;
  try {
    const lc = await learningAPI.getPathGenerationStatus(saved.pathId);
    if (seq !== genRestoreSeq || genTrack.value?.pathId === saved.pathId) return;
    if (isGenerationSettled(lc)) {
      clearGoalGenTracking(recentGoalsUserId.value);
      return;
    }
    genPollFails = 0;
    genTrack.value = { pathId: saved.pathId, lc };
    // 恢复会话归属：优先持久键里记的 cid，老数据没有该字段时回落到本地 cid
    genConversationId.value = saved.conversationId || getGoalConversationCid() || '';
    scheduleGenPolling();
  } catch {
    /* 状态不可得：不显示、不轮询，等下次挂载 */
  }
}
watch(
  () => live.learningPath?.id,
  (pathId) => {
    if (pathId) trackPathGeneration(pathId);
  },
  { immediate: true }
);

/** 该「最近会话」是否就是当前正在生成路径的那条（2026-11-06 走查 图4）。
    只在真进行态（tone=run）挂状态字：终态/失败态在列表行里没有动作可给，
    挂在行上会让「点进去能干嘛」说不清——那两种态由路径列表承接。 */
function isGeneratingRecent(r: RecentGoalEntry): boolean {
  const cid = genConversationId.value || getGoalConversationCid() || '';
  if (!cid || r.id !== cid) return false;
  if (phase.value === 'generating') return true;
  const lc = genTrack.value?.lc;
  // 跟踪已建立但 status 尚未应答的短暂窗口也算生成中（不提前给平静终态）。
  return !!genTrack.value && (!lc || !isGenerationSettled(lc));
}


/** 完成弹层的副文（P22 缺陷3）：跟随真实状态——生成完成后不再说「还在生成中」。
    跟踪未建立（旧信封无 learningPath 等）回退原句，不做无凭据的宣称。
    分诊硬阻断终局不走本句：阻断卡有自己的说明（见模板 hardBlocked 分支）。 */
const doneGenNote = computed(() => {
  if (live.hardBlocked || live.reopenableTerminal) return '';
  const lc = genTrack.value?.lc;
  /* 2026-11-24 走查：恢复旧会话时 genTrack 刚建立、状态尚未应答，原句直接断言「还在生成中」，
     对早已生成完的路径是假状态。未拿到状态只报「正在确认」，等轮询落地再说事实。 */
  if (!lc) return '路径已创建，正在确认生成进度…';
  if (lc.status === 'failed' || lc.status === 'stale') return '生成没有完成，可在学习路径里重试。';
  if (lc.phase === 'ready') return '生成完成。';
  return '阶段与课时仍在生成';
});

/** Escape 关闭方案浮层（状态保留，对话可继续）。
    【2026-10-31 一锤定音修复】proposing 阶段不再自动弹浮层：方案先在对话流里完整落地
    （AI 本来就以「你看要不要调整？」收尾，后端非确认回复会再出新方案——多轮协商本就存在），
    浮层只在用户点「查看方案并确认」显式进入时出现；generating/done 两个阶段仍自动出现
    （那是生成进度与结果面板，不是方案本身）。 */
const proposalDismissed = ref(false);
/** 用户显式请求查看方案卡（对话流内的确认入口按钮） */
const proposalReviewRequested = ref(false);

/** 浮层挂载判据（2026-12-05 闪窗修复）：confirming 期间必须保持挂载——
   此前确认时先清 proposalReviewRequested，浮层整块卸载，等 done 才重挂，
   中间那一帧就是「闪过去的窗口」。现在三种态（preview/generating/done）全程同一壳。 */
const showProposal = computed(
  () => !proposalDismissed.value
    && (confirming.value || proposalReviewRequested.value || phase.value === 'generating' || phase.value === 'done')
);
/** 「学习方案 · 待确认」条可见（判据与模板 v-if 同源）。
 *  2026-11-18 用户复选：确认条保持在输入框上方（贴底坞内），不随消息流滚动。
 *  它出现/消失会改变滚动视口高度；用户本就在贴底时重新贴底，避免最后一行被挤出视野。 */
const proposalInviteVisible = computed(
  () => loggedIn.value && live.started && !live.sending
    && live.stage === 'proposing'
    && !!live.proposal && !showProposal.value
);
/* 焦点管理（P2）：浮层打开把焦点移入对话框（读屏按 dialog 播报、Esc 立即可用），
   关闭时归还原焦点，键盘用户不至于被「丢」在页面里 */
const overlayRef = ref<HTMLElement | null>(null);
let preOverlayFocus: HTMLElement | null = null;
/** 方案浮层让位吸顶公告横幅（2026-11-05 UX 审计，沿用 V2NotifCenter.syncPanelTop 同款量法）：
    横幅底边 + 顶栏高写入 --gc-overlay-top；无横幅清掉、CSS 回落 0。 */
function syncOverlayTop() {
  const banner = document.querySelector('.anb');
  const navH = Math.round(document.querySelector('.v2nav-bar')?.getBoundingClientRect().height ?? 0);
  /* 横幅在 .v2-page 之外（视觉 px），浮层在 .v2-page 之内（top 会被 zoom 再放大）：
     先把「横幅底边 + 顶栏视觉高」折回浮层所在坐标系的逻辑 px，再写变量。 */
  const page = document.querySelector('.v2-page') as HTMLElement | null;
  const pageZoom = (page && resolveVisualScale(page)) || 1;
  const top = banner ? Math.round((banner.getBoundingClientRect().bottom + (navH || 64)) / pageZoom) : 0;
  if (top > 0) document.documentElement.style.setProperty('--gc-overlay-top', `${top}px`);
  else document.documentElement.style.removeProperty('--gc-overlay-top');
}
watch(showProposal, (open) => {
  if (open) {
    // 打开时机量测最准：横幅可能随公告轮换/dismiss 出现或消失
    syncOverlayTop();
    preOverlayFocus = document.activeElement as HTMLElement | null;
    void nextTick(() => overlayRef.value?.focus());
  } else {
    preOverlayFocus?.focus();
    preOverlayFocus = null;
  }
});
/** 键鼠交互：Escape 关闭方案浮层 */
function onProposalKey(e: KeyboardEvent) {
  if (e.key === 'Escape' && showProposal.value && !live.sending && !confirming.value) {
    proposalDismissed.value = true;
    proposalReviewRequested.value = false;
  }
}
/** 点遮罩关闭：仅 done 态（preview 需用户显式选「确认 / 再补充（回聊天）」，generating 需等/停止） */
function onOverlayBackdrop() {
  if (phase.value === 'done') {
    proposalDismissed.value = true;
    proposalReviewRequested.value = false;
  }
}
/** 对话流内的显式确认入口：打开方案卡审阅（替代旧的 stage 翻转即弹 modal） */
function openProposalReview() {
  proposalDismissed.value = false;
  proposalReviewRequested.value = true;
  // 从只读回看/生成态切回正常确认流：清残留的回看状态，foot 恢复确认动作
  readOnlyReview.value = false;
}

/** 面包屑步标（2026-11-05 极简进度条）：已完成=✓（文字压暗不抢焦点）、
    进行中=空串（CSS 渲染呼吸蓝点）、未开始=序号（暗灰不催促） */
/** 终态（completed）在 stageIndex 里仍算第 3 步，于是「已生成路径」的会话
   第 3 步一直显示进行中的呼吸点，与侧栏「路径已创建」互相打架（2026-12-12 复查）。
   有路径 = 三步全部走完；确认后被拒（硬阻断）= 第 3 步打叉，不再伪装进行中。 */
const flowDone = computed(() => live.stage === 'completed' && !!live.learningPath);
const flowRejected = computed(() => live.stage === 'completed' && !live.learningPath);
function stageMark(i: number) {
  if (flowDone.value) return '✓';
  if (flowRejected.value && i === 3) return '×';
  if (live.stageIndex > i) return '✓';
  if (live.stageIndex === i) return '';
  return String(i);
}

/** 阶段标题拆两档（2026-11-05 用户裁定「全篇粗体显笨重」）：
    「拆题：把题目场景翻译成…」里冒号前是短标签（重）、冒号后是描述（常规）。
    没有冒号时整句按描述走，不再整句加粗。 */
function stageCls(i: number) {
  if (flowDone.value) return { 'stage-nav__item--done': true };
  if (flowRejected.value && i === 3) return { 'stage-nav__item--failed': true };
  return {
    'stage-nav__item--current': live.stageIndex === i,
    'stage-nav__item--done': live.stageIndex > i
  };
}

async function scrollToBottom() {
  await nextTick();
  if (scrollEl.value) scrollEl.value.scrollTop = scrollEl.value.scrollHeight;
  pinToBottom = true;
  atBottom.value = true;
}

watch(() => live.messages.length, scrollToBottom);
watch(() => live.sending, scrollToBottom);
// 是否跟随贴底：由滚动位置持续记账。手机键盘弹起时视口瞬间收缩，收缩后再量「离底多远」
// 永远为真（键盘高度本身就超过阈值），所以必须用收缩前的状态判断，否则上翻阅读会被强行拽到底。
let pinToBottom = true;
/** 是否停在底部（驱动「回到底部」浮标）：与 pinToBottom 同源，但需要响应式才能在模板里显隐 */
const atBottom = ref(true);
function onScrollPin() {
  const el = scrollEl.value;
  if (!el) return;
  pinToBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
  atBottom.value = pinToBottom;
}
/** 长对话里上翻阅读后，给一颗明确的回到底部入口（与学习页同口径） */
function jumpToLatest() {
  pinToBottom = true;
  void scrollToBottom();
}
/** 视口尺寸变化（键盘弹起/收起、横竖屏切换）后重新贴底，避免最新消息被挤到可视区外 */
function onViewportResize() {
  syncVvh();
  if (!pinToBottom) return;
  // resize 到达时新尺寸可能尚未重排，补一次延时兜底（重复设 scrollTop 无副作用）
  requestAnimationFrame(() => { void scrollToBottom(); });
  window.setTimeout(() => { void scrollToBottom(); }, 150);
}
// 流式渐进渲染：delta 累积时持续贴底（仅近底时跟随，避免打断上翻阅读）
watch(() => live.streamingText, () => {
  if (!live.sending || !scrollEl.value) return;
  const el = scrollEl.value;
  const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
  if (nearBottom) void scrollToBottom();
});
/* 底部「学习方案 · 待确认」条出现/消失时，滚动视口高度随之变化：若用户本就在贴底阅读，
   重新贴底让最新一条 AI 消息的末尾保持在可视区内（2026-11-06 审计 §4 遮挡修复）。 */
watch(proposalInviteVisible, () => {
  if (pinToBottom) void scrollToBottom();
});

// 快捷补充：新快选到达时刷新（数组换新视为新一轮）
watch(
  () => live.quickReplies,
  (replies) => {
    currentQuickReplies.value = [...replies];
  },
  { deep: true, immediate: true }
);

async function doSend(e?: unknown) {
  if (terminalLocked.value) return;
  // IME 组合期守卫：中文拼音选词按回车（isComposing/keyCode 229）不应触发发送；
  // 点击调用无事件载荷，自然跳过守卫
  const ke = e as KeyboardEvent | undefined;
  if (ke && (ke.isComposing || ke.keyCode === 229)) return;
  if (startFailed.value) return;
  const t = input.value.trim();
  if (!t || live.sending) return;
  input.value = '';
  clearDraft();
  /* 本页内继续对话并走到完成 → 应弹结果面板；若只是打开旧会话，autoOpenDone 已置 false。 */
  autoOpenDone.value = true;
  /* 历史回合的快捷胶囊随用户回复立即退场（2026-11-06 审计 §4）：本轮快选的使命是「点选填入」，
     用户既然已经发出回复，上一轮选项就与用户自己的话重复、只占空间。这里同步清空面板数据，
     不等下一轮 AI 回合的快选到达——避免同一份选项在后端回同样的值时被 deep watch 漏掉而不刷新。 */
  currentQuickReplies.value = [];
  try {
    await live.send(t);
  } catch {
    /* 失败态由 live.failed 呈现 */
  }
}

// 相位对齐（2026-09-27 绕圈修复的前端半边）：文本确认走普通 reply 通道、不经 doConfirm，
// 恢复/重试/URL 直进也可能「打开时已是 completed」——phase 停在 preview 会出现
// 「后端已完成、页面静默」（completed 信封按设计不落 AI 气泡，收尾语由 done 面板承载）。
// 统一在会话终态出现时对齐到 done 面板。
watch(
  () => [live.stage, live.isCompleted, live.learningPath?.id] as const,
  () => {
    if (!live.started && !live.conversationId) return;
    if (live.isCompleted || live.stage === 'completed' || live.stage === 'ready' || live.learningPath) {
      const wasDone = phase.value === 'done';
      phase.value = 'done';
      // 用户先关闭方案弹窗、随后用自然语言确认（「就按这个来」）时，proposalDismissed 仍为 true；
      // 首次进入终态时清掉该标记，让 done 面板立即弹出，避免页面静默卡死。
      // 但「打开旧会话时它已经是终态」不是本次完成，不弹成功面板（autoOpenDone=false）。
      if (!wasDone) {
        proposalDismissed.value = !autoOpenDone.value;
        proposalReviewRequested.value = false;
      }
      return;
    }
    // 无路径终局被重新打开（用户「继续补充目标」后服务端把会话置回 proposing/understanding）：
    // 收尾面板必须退出，否则新一轮的澄清/提案会被旧的 done 面板盖住。
    if (phase.value === 'done') phase.value = 'preview';
  },
  { immediate: true }
);

async function startWith(seed: string) {
  if (live.sending) return;
  try {
    await live.send(seed);
  } catch {
    /* ignore */
  }
}

/** 「继续微调方向」→ 退回聊天界面（2026-11-05 用户裁定）：方案本就活在对话流里，
    补充 = 发一条普通消息让 AI 更新方案；关浮层并聚焦聊天输入框，之后可从「查看方案」重开确认 */
function supplementViaChat() {
  proposalDismissed.value = true;
  proposalReviewRequested.value = false;
  void nextTick(() => chatInputEl.value?.focus());
}

/** 无路径终局（answer-only / no_path）：「继续补充目标」关掉结果面板并聚焦输入框。
    会话不被锁死——下一次发送由后端重新打开同一会话继续处理。 */
function continueSupplementalGoal() {
  proposalDismissed.value = true;
  proposalReviewRequested.value = false;
  void nextTick(() => chatInputEl.value?.focus());
}

async function doRetry() {
  try {
    await live.retry();
  } catch {
    /* ignore */
  }
}

async function doResume() {
  await live.resume();
}

async function doReset() {
  const ok = await askConfirm({
    title: '开始新规划',
    message: '将结束当前规划并回到目标输入页，已保存的会话仍可再打开。',
    confirmText: '开始新规划',
  });
  if (!ok) return;
  live.reset();
  resetToEntry();
  // 清掉 URL 中残留的 conversationId，避免刷新后 resumeById 恢复旧会话
  if (typeof route.params.conversationId === 'string') {
    router.replace({ name: 'V2GoalConversation' });
  }
}

const SCENE_BATCH_SIZE = 3;
/**
 * 场景池：默认展示前 3 个，其余通过「换一批」随机抽取。
 *
 * 选例口径（长学习 · 认知升级 · 纯文本零物理交互）：
 *  - 长学习：需要多阶段、系统化推进的长期能力建设，剔除一次性应急/单节考点；
 *  - 提升认知：聚焦底层思维模型、分析框架、系统认知与思想脉络；
 *  - 零物理交互：不涉及线下口头表达/紧张、亲子沟通、音频通勤收听或外部软件操作，
 *    全部可通过纯文本对话、阅读、推理、建模与写作训练闭环。
 *  - 结构分布：前 9 条为系统长学习样本，后 3 条（西方哲学 / 行为经济学 / 王阳明心学）为开放探索进入态样本。
 */
const scenePool = [
  {
    title: '读懂公司财报与基本面',
    desc: '利润、现金流与商业模式，建立独立分析框架',
    seed: '我想系统学会看懂上市公司财报，不只是背几个财务指标，而是能从利润表、资产负债表和现金流量表的勾稽关系里，判断一家公司的商业模式和真实盈利质量',
    bg: 'color-mix(in srgb, var(--blue) 12%, transparent)', ink: 'var(--blue-deep)',
    icon: '<svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M4 20V4h2v14h14v2H4zm4-3V9h2v8H8zm4 0V5h2v12h-2zm4 0v-6h2v6h-2z"/></svg>'
  },
  {
    title: '用博弈论看清策略与激励',
    desc: '激励相容、承诺与信息不对称，升级决策视角',
    seed: '我平时看商业竞争和制度设计总停留在表面现象，想系统学习博弈论和机制设计的核心框架，学会从参与方激励、信息结构和均衡演化的角度分析复杂决策问题',
    bg: 'color-mix(in srgb, var(--amber) 14%, transparent)', ink: 'var(--amber-ink)',
    icon: '<svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M12 2 3 6.5v2h18v-2L12 2zm-7 9v7H3v2h18v-2h-2v-7h-2v7h-4v-7h-2v7H7v-7H5z"/></svg>'
  },
  {
    title: '非技术背景建立架构思维',
    desc: '分层、并发、一致性与权衡，真正读懂技术方案',
    seed: '我不是程序员，但工作里经常要评估技术方案。不想学写代码，想系统建立分布式与软件架构的底层认知，真正理解缓存、异步、一致性和扩展性背后的取舍逻辑',
    bg: 'color-mix(in srgb, var(--cyan) 14%, transparent)', ink: 'var(--wf-color-secondary-dark)',
    icon: '<svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M14.6 16.6 19.2 12l-4.6-4.6 1.4-1.4L22 12l-5.9 5.9-1.5-1.3zm-5.2 0L7.8 18l-5.8-6 5.8-6 1.6 1.4L4.8 12l4.6 4.6z"/></svg>'
  },
  {
    title: '建立概率与贝叶斯思维',
    desc: '基率、先验更新与因果推断，识破直觉偏差',
    seed: '我发现自己看数据报告和新闻结论时很容易被幸存者偏差和相关性误导，想系统学习概率思维、贝叶斯更新和因果推断的基础框架，训练自己在不确定性下做严谨判断',
    bg: 'color-mix(in srgb, var(--green) 12%, transparent)', ink: 'var(--green-ink)',
    icon: '<svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M12 3c4.4 0 8 1.3 8 3s-3.6 3-8 3-8-1.3-8-3 3.6-3 8-3zm8 6.5V12c0 1.7-3.6 3-8 3s-8-1.3-8-3V9.5c1.6 1.2 4.6 2 8 2s6.4-.8 8-2zm0 5V17c0 1.7-3.6 3-8 3s-8-1.3-8-3v-2.5c1.6 1.2 4.6 2 8 2s6.4-.8 8-2z"/></svg>'
  },
  {
    title: '拆解学术论文的论证骨架',
    desc: '研究问题、方法边界与逻辑链，读透英文文献',
    seed: '我需要长期阅读英文学术文献，单词都认识，但很难快速看穿作者的问题定义、论证链条和结论边界，想系统建立拆解与批判性阅读论文的方法框架',
    bg: 'color-mix(in srgb, var(--accent) 13%, transparent)', ink: 'var(--purple-ink)',
    icon: '<svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M18 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2zm0 18H6V4h2v8l2.5-1.5L13 12V4h5v16z"/></svg>'
  },
  {
    title: '看懂宏观经济与货币周期',
    desc: '利率、通胀、信用扩张与周期传导逻辑',
    seed: '每次看财经新闻里的降息、通胀、汇率波动都像看碎片信息，想系统学习宏观经济学与货币银行学的核心逻辑，建立一套能把政策变化和经济周期串起来的分析框架',
    bg: 'color-mix(in srgb, var(--red) 12%, transparent)', ink: 'var(--red-ink)',
    icon: '<svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M3 4h18v11H3V4zm2 2v7h14V6H5zm5 11h4v2h-4v-2z"/></svg>'
  },
  {
    title: '系统训练逻辑与论证分析',
    desc: '前提识别、隐含假设与谬误拆解，写清复杂观点',
    seed: '读长文章或写分析报告时，我经常感觉某个观点不对劲却说不出逻辑漏洞在哪。想系统学习形式逻辑与批判性论证分析，提升拆解复杂文本和严密表达观点的能力',
    bg: 'color-mix(in srgb, var(--amber) 14%, transparent)', ink: 'var(--amber-ink)',
    icon: '<svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M6 2h9l5 5v15a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zm8 1.5V8h4.5L14 3.5zM7 12h10v2H7v-2zm0 4h10v2H7v-2z"/></svg>'
  },
  {
    title: '从原理理解大语言模型',
    desc: '注意力机制、对齐与能力边界，超越工具用法',
    seed: '我日常高频使用 AI，但对它为什么会涌现、为什么会产生幻觉一直停留在科普层面。不想只学提示词技巧，想从原理上系统理解大语言模型的训练、推理机制与能力边界',
    bg: 'color-mix(in srgb, var(--cyan) 14%, transparent)', ink: 'var(--wf-color-secondary-dark)',
    icon: '<svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M12 2a7 7 0 0 0-7 7c0 2.5 1.3 4.7 3.3 5.9L9 20h6l.7-5.1C17.7 13.7 19 11.5 19 9a7 7 0 0 0-7-7zm-1 15v-3.5l-2-2 1.4-1.4 1.6 1.6 1.6-1.6 1.4 1.4-2 2V17h-2z"/></svg>'
  },
  {
    title: '读懂历史演进与制度因果',
    desc: '财政、官僚与社会结构，摆脱碎片背诵',
    seed: '我看历史书总是记住一堆零散事件和年份，串不成规律。想以中国历代制度演变为线索系统学习，理解财政、权力结构与社会变迁之间的深层因果关系',
    bg: 'color-mix(in srgb, var(--accent) 13%, transparent)', ink: 'var(--purple-ink)',
    icon: '<svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M13 3a9 9 0 1 0 9 9h-2a7 7 0 1 1-7-7V3zm-1 4v6l5 3 1-1.7-4-2.3V7h-2z"/></svg>'
  },
  {
    title: '西方哲学思想史从哪读起',
    desc: '认识论、伦理学与存在主义，理清思想脉络',
    seed: '我想系统了解西方哲学的主要脉络，看看不同时代的哲学家是怎么追问世界、知识与价值的，暂时没想好从哪一派切入，想先建立一张整体地图',
    bg: 'color-mix(in srgb, var(--blue) 12%, transparent)', ink: 'var(--blue-deep)',
    icon: '<svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M12 3a9 9 0 1 0 4.6 16.7L21 21l-1.3-4.4A9 9 0 0 0 12 3zm0 2a7 7 0 0 1 5.7 10.9l.7 2.4-2.4-.7A7 7 0 1 1 12 5zm-1 3h2v5h-2V8zm0 6h2v2h-2v-2z"/></svg>'
  },
  {
    title: '认识行为经济学与认知偏差',
    desc: '双系统、前景理论与启发式，看清思维盲区',
    seed: '对行为经济学很感兴趣，想了解人类在做判断和决策时为什么会系统性地偏离理性，没有特定考试或工作用途，就是想拓宽看自己和看世界的认知视角',
    bg: 'color-mix(in srgb, var(--green) 12%, transparent)', ink: 'var(--green-ink)',
    icon: '<svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M20 12 12 4H4v8l8 8 8-8zM7 8a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3z"/></svg>'
  },
  {
    title: '系统研读王阳明心学',
    desc: '心即理、知行合一、致良知，读懂原典选段',
    seed: '我想系统研读王阳明心学，不为了考试。想弄明白心即理、知行合一、致良知在思想史里的来龙去脉，最终能自己读懂并分析《传习录》里的核心选段',
    bg: 'color-mix(in srgb, var(--amber) 14%, transparent)', ink: 'var(--amber-ink)',
    icon: '<svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M12 21s-7-4.5-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 11c0 5.5-7 10-7 10z"/></svg>'
  }
];

/** 场景展示：默认展示前 3 个，点「换一批」从全部场景中随机抽 3 个不重复 */
const shuffledScenes = ref<typeof scenePool | null>(null);
const displayScenes = computed(() => shuffledScenes.value ?? scenePool.slice(0, SCENE_BATCH_SIZE));

function shuffleScenes() {
  shuffledScenes.value = [...scenePool].sort(() => Math.random() - 0.5).slice(0, SCENE_BATCH_SIZE);
}
</script>

<style scoped>
/* ---------- 初始态 / 登录门 ---------- */
.entry {
  flex: 1; width: 100%;
  max-width: 1080px; margin: 0 auto;
  /* 初始态是完整叙事块：视觉重心略高于正中，消除底部大片空白。
     2026-12-05：底部 10vh → 5vh，入口态新增了页脚（V2Footer），10vh 会把页脚顶到
     首屏之外，反而又是「页脚得往下滑」。 */
  padding: 32px 28px 5vh;
  display: flex; flex-direction: column; gap: 18px;
  /* safe center：内容比视口高时降级为顶对齐，再由文档统一滚动；居中布局的经典陷阱是
     overflow 后顶部被裁掉且滚不回去（2026-09-27 用户反馈「到了 goal 阶段，输入框都在
     屏幕外了」）。2026-12-05：.entry 自己不再 overflow:auto——入口态下面多了一条页脚，
     内层滚动会把页脚关在滚动区之外，变成「永远滚不出来」。滚动权交给文档。 */
  justify-content: safe center;
  min-height: 0;
  overflow: visible;
}
/* 深色模式入口态顶光：打破大留白居中页的纯平暗色死寂感，保持极克制（8% 柔蓝径向微光） */
:global([data-theme='dark']) .goal--entry {
  background:
    radial-gradient(ellipse 68% 42% at 50% 18%, color-mix(in srgb, var(--blue) 8%, transparent), transparent 72%),
    var(--canvas);
}
/* 输入大卡紧贴标题（2026-11-07 用户走查）：.entry 的 18px 列间距 + hero 的下外边距 10px
   = 副标题与输入框之间 28px，把「引导语 → 主操作」连成一段；灵感胶囊另由下方
   .entry__cards 的 margin-top 承担 20px。 */
.entry .composer--entry {
  max-width: 640px; width: 100%; margin: 0 auto;
}

.login-gate {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--mk-radius-xl); /* 圆角阶梯：卡片 */
  padding: 48px 32px;
  display: grid; gap: 14px; justify-items: center; text-align: center;
}
.login-gate h1 { margin: 0; font-size: calc(20px * var(--mk-fs-scale)); }
.login-gate p { margin: 0; font-size: calc(14px * var(--mk-fs-scale)); color: var(--muted); max-width: 52em; line-height: 1.7; }

.resume {
  width: 100%; max-width: 640px; margin: 4px auto 0;
  display: flex; align-items: center; gap: 10px;
  padding: 11px 16px;
  background: var(--surface);
  border: 1px solid color-mix(in srgb, var(--blue) 26%, var(--line));
  border-radius: var(--mk-radius-lg);
  font: inherit; text-align: left; cursor: pointer;
  min-width: 0;
  transition: background var(--mk-dur-fast) var(--mk-ease-out), border-color var(--mk-dur-fast) var(--mk-ease-out), transform var(--mk-dur-fast) var(--mk-ease-out);
}
.resume:hover {
  border-color: color-mix(in srgb, var(--blue) 48%, transparent);
  background: color-mix(in srgb, var(--blue) 4%, var(--surface));
}
.resume:active:not(:disabled) { transform: scale(0.98); }
.resume__dot {
  width: 8px; height: 8px; border-radius: 50%;
  background: var(--blue);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--blue) 16%, transparent);
  flex: 0 0 auto;
}
@media (prefers-reduced-motion: no-preference) {
  .resume__dot { animation: recent-gen-pulse 1.6s ease-in-out infinite; }
}
.resume__tag {
  flex: none;
  display: inline-flex; align-items: center; height: 22px; padding: 0 7px;
  border-radius: var(--mk-radius-sm);
  background: color-mix(in srgb, var(--blue) 10%, transparent);
  color: var(--blue-deep);
  font-size: calc(12px * var(--mk-fs-scale)); font-weight: 700; white-space: nowrap;
}
.resume__title {
  flex: 1 1 auto; min-width: 0;
  font-size: calc(13.5px * var(--mk-fs-scale)); font-weight: 600; color: var(--ink);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.resume__go { flex: none; font-size: calc(13px * var(--mk-fs-scale)); font-weight: 700; color: var(--blue-deep); white-space: nowrap; }

/* 最近会话列表（D14）：入口页回访入口；与 hero 同栏限宽，条目 ≥44px 触控带。
   2026-11-07 用户走查：整块降到灵感胶囊下方并「弱化」——去掉卡片描边与白底（那是
   主内容件的材质），只留单行文字 + 行尾时间，回访是次级动作，不与输入大卡争材质。 */
.recent { width: 100%; max-width: 640px; margin: 2px auto 0; }
/* 2026-12-05 走查：小标题原来居中、下面三行条目却通栏左对齐，切页时视线要横跳一次。
   标题跟着条目走左对齐；整块再补一条极浅上分隔线，把它和上面的灵感胶囊分家——
   不套卡片（材质会让它跟输入大卡抢层级，见上条注释）。 */
.recent__title { display: block; margin-bottom: 6px; padding-top: 10px; border-top: 1px solid color-mix(in srgb, var(--line) 60%, transparent); font-size: calc(12px * var(--mk-fs-scale)); font-weight: 800; letter-spacing: 0.04em; color: var(--faint); text-align: left; }
/* minmax(0, 1fr) 不能省成隐式 auto 轨（2026-10-07 实测 390 视口）：
   grid 的 auto 轨按**内容最小宽**撑开，而 .recent__preview 是 nowrap —— 标题整句的
   min-content 有 525px，轨道于是被撑到 525px，比 358px 的容器宽出 167px：
   行尾的「昨天/10月5日」与「›」被推到 x≈529（视口 390，完全在屏外不可点），
   标题也在行右缘被切掉半字。li 上没写 min-width:0，行内那套
   `flex:1 + min-width:0 + ellipsis` 因此全程没生效（它只作用于行内，管不住轨宽）。
   显式声明 minmax(0,1fr) 后轨道跟随容器，行内省略号才真正起作用。 */
.recent__list { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: minmax(0, 1fr); gap: 6px; }
.recent__item {
  display: flex; align-items: center; gap: 10px;
  min-height: 44px; padding: 9px 10px;
  /* 弱化（2026-11-07 用户走查）：无描边、无底色，只有 hover 时一层极浅的灰——
     它与输入大卡/胶囊不在一个材质层级上（见 .recent 注释） */
  border: 0; border-radius: var(--mk-radius-lg);
  background: transparent; color: var(--ink); text-decoration: none;
  transition: background 0.15s ease;
}
.recent__item:hover { background: color-mix(in srgb, var(--ink) 4%, transparent); }
.recent__preview { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: calc(13px * var(--mk-fs-scale)); font-weight: 600; color: var(--muted); transition: color var(--mk-dur-fast) var(--mk-ease-out); }
.recent__item:hover .recent__preview { color: var(--ink); }
.recent__time { flex: none; font-size: calc(12px * var(--mk-fs-scale)); color: var(--faint); }
/* 生成中行（2026-11-06 走查 图4）：时间位换成蓝色状态字 + 脉点，与生成中状态同一语言。
   宽度与时间字同档（12px），不把省略号压缩到挤字。 */
.recent__gen {
  flex: none; display: inline-flex; align-items: center; gap: 5px;
  font-size: calc(12px * var(--mk-fs-scale)); font-weight: 700; color: var(--blue-deep);
}
.recent__gen-dot {
  width: 7px; height: 7px; border-radius: 50%;
  background: var(--blue);
  animation: recent-gen-pulse 1.4s ease-in-out infinite;
}
@keyframes recent-gen-pulse { 0%, 100% { opacity: .35; } 50% { opacity: 1; } }
.recent__go { flex: none; color: var(--faint); font-weight: 700; transition: opacity 0.15s ease; }
/* 行尾移除（2026-11-17）：hover / 键盘聚焦时浮现，原位替换 ›。
   隐藏态必须 pointer-events:none —— 否则透明按钮仍会截走行右缘的点击（误触删除）。 */
.recent__row { position: relative; }
.recent__remove {
  position: absolute; right: 6px; top: 50%; transform: translateY(-50%);
  width: 24px; height: 24px; padding: 0; border: 0; border-radius: 50%;
  display: grid; place-items: center;
  background: transparent; color: var(--faint); font-size: calc(12px * var(--mk-fs-scale)); line-height: 1;
  cursor: pointer; opacity: 0; pointer-events: none;
  transition: opacity 0.15s ease, background 0.15s ease, color 0.15s ease;
}
.recent__row:hover .recent__remove, .recent__remove:focus-visible { opacity: 1; pointer-events: auto; }
.recent__row:hover .recent__go,
.recent__row:focus-within .recent__go { opacity: 0; }
.recent__remove:hover { background: color-mix(in srgb, var(--ink) 8%, transparent); color: var(--ink); }
@media (hover: none) {
  .recent__item { padding-right: 40px; }
  .recent__go { opacity: 0; }
  .recent__remove { opacity: 1; pointer-events: auto; width: 36px; height: 36px; }
}

/* 居中 hero（2026-11-07 用户走查）：整页是一段「居中标题 → 大输入卡 → 底部轻量胶囊」的
   单列叙事；标题左对齐时整块浮在屏幕中央会头重脚轻（用户原话「缩在左上角而且字号偏小」）。
   改为整列居中——标题/副标题/恢复卡同轴。恢复卡（有历史会话时才出现）随之落到副标题下方，
   不再横在标题右侧。
   列宽同「hero 文字 / 输入大卡 / 灵感胶囊（含资料 chips 层）」共用 640 一条列，
   不再 hero 通栏左对齐、卡片居中的混搭（比例失调的根源）。 */
.entry__hero {
  max-width: 640px; width: 100%; margin: 0 auto 10px;
  display: flex; flex-direction: column; align-items: center;
  gap: var(--wf-space-4); text-align: center;
}
.entry__hero-text { display: grid; gap: 10px; justify-items: center; }
/* 主标题抬到 24px（2026-11-07 用户走查要求 26~28px）：24 是全站桌面比例档的上限
   （check-mobile-spec 桌面档 max ≤ 24，「使用者侧不允许出现展示字」），故取 24 而不再越档；
   该页登记值随之从 20 抬到 24（见 check-mobile-spec DESKTOP 的 goal 条目）。 */
.entry__hero h1 { margin: 0; font-size: clamp(20px, 2.4vw, 24px); font-weight: 800; letter-spacing: -0.012em; }
/* 副标题与同列的卡片/输入框共用 640 这条列宽（.entry__cards / .entry .composer--entry 同值）。
   原 52ch ≈412px @13.5px，比卡片窄 228px：整句被挤成两行，第二行只剩「段安排。」4 字，
   还把「第一阶段安排」拆到两行（2026-10-08 用户侧走查实测）。 */
.entry__hero p { margin: 0; font-size: calc(14px * var(--mk-fs-scale)); color: var(--muted); max-width: 640px; line-height: 1.7; }

/* 专题入口条：同列宽、轻描边，只承载「学什么 + 边界 + 资料数」，不抢主标题与输入卡 */
.topic-entry {
  max-width: 640px; width: 100%; margin: 0 auto 12px;
  display: grid; gap: 6px;
  padding: 12px 14px;
  border-radius: var(--mk-radius-xl);
  border: 1px solid color-mix(in srgb, var(--blue) 26%, var(--line));
  background: color-mix(in srgb, var(--blue) 6%, var(--surface));
  text-align: left;
}
.topic-entry--warn {
  border-color: color-mix(in srgb, var(--amber) 38%, var(--line));
  background: color-mix(in srgb, var(--amber) 8%, var(--surface));
}
.topic-entry__head { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.topic-entry__badge {
  flex: none;
  padding: 1px 7px;
  border-radius: var(--mk-radius-sm);
  background: color-mix(in srgb, var(--blue) 12%, transparent);
  color: var(--blue-deep);
  font-size: calc(11px * var(--mk-fs-scale)); font-weight: 700; letter-spacing: 0.04em;
}
.topic-entry--warn .topic-entry__badge {
  background: color-mix(in srgb, var(--amber) 16%, transparent);
  color: var(--amber);
}
.topic-entry__title { font-size: calc(14px * var(--mk-fs-scale)); color: var(--ink); font-weight: 700; }
.topic-entry__audience { font-size: calc(12px * var(--mk-fs-scale)); color: var(--muted); }
.topic-entry__line { margin: 0; font-size: calc(13px * var(--mk-fs-scale)); color: var(--ink); line-height: 1.6; }
.topic-entry__meta { margin: 0; font-size: calc(12px * var(--mk-fs-scale)); color: var(--faint); }
.topic-entry__code { display: flex; gap: 8px; align-items: center; }
.topic-entry__code input {
  flex: 1 1 auto; min-width: 0;
  height: 34px; padding: 0 10px;
  border: 1px solid var(--line); border-radius: var(--mk-radius-md);
  background: var(--surface); color: var(--ink);
  font-size: calc(13px * var(--mk-fs-scale));
}
.topic-entry__code input:focus { outline: 2px solid color-mix(in srgb, var(--blue) 45%, transparent); outline-offset: 1px; }
.topic-entry__code button {
  flex: none; height: 34px; padding: 0 14px;
  border: 1px solid color-mix(in srgb, var(--blue) 40%, var(--line));
  border-radius: var(--mk-radius-md);
  background: color-mix(in srgb, var(--blue) 10%, transparent);
  color: var(--blue-deep);
  font-size: calc(13px * var(--mk-fs-scale)); font-weight: 700;
  cursor: pointer;
}
.topic-entry__code button:disabled { opacity: 0.5; cursor: default; }

.errorbar {
  display: flex; align-items: center; gap: var(--wf-space-2);
  padding: 10px 14px;
  border-radius: var(--mk-radius-xl);
  background: color-mix(in srgb, var(--red) 8%, transparent);
  border: 1px solid color-mix(in srgb, var(--red) 30%, transparent);
  color: var(--red-ink);
  font-size: calc(13px * var(--mk-fs-scale)); font-weight: 600;
}
.entry > .errorbar { max-width: 640px; width: 100%; margin: 0 auto; }
.errorbar__retry {
  padding: 2px 6px;
  border-radius: var(--mk-radius-xs);
  text-decoration: underline;
  cursor: pointer;
  font-weight: 800;
  transition: background var(--mk-dur-fast) var(--mk-ease-out);
}
.errorbar__retry:hover:not(:disabled) { background: color-mix(in srgb, var(--red) 12%, transparent); }
.chat__errorbar { margin: 8px 4px 0; }

/* 灵感胶囊（2026-11-07 用户走查）：示例方向从「同宽、同底色、同圆角的卡片」降为一行
   轻量胶囊——原样式与正上方输入框长得几乎一样（白底 + 细灰框 + 左图标 + 右动作），
   一列叠下来分不出主次。现在：输入大卡 110px 高 + 纯 --surface + 悬浮影占据 C 位，
   胶囊 32px 高、透明底、只有一圈细描边，体量差约 3:1。标签与「换一批」同在行内居中。 */
.entry__cards {
  display: flex; flex-wrap: wrap; align-items: center; justify-content: center;
  gap: var(--wf-space-2);
  max-width: 640px; width: 100%; margin: 2px auto 0;
}
.entry__cards-title { font-size: calc(12px * var(--mk-fs-scale)); font-weight: 700; color: var(--faint); }
.cards-nav__btn {
  display: inline-flex; align-items: center; justify-content: center;
  width: 36px; height: 36px; padding: 0; /* 30→36：lt36 门禁口径（任何可点元素 ≥36px） */
  border: 0; border-radius: var(--mk-radius-md);
  background: transparent; color: var(--faint);
  font: inherit; cursor: pointer;
  transition: color .15s ease, background .15s ease, transform var(--mk-dur-fast) var(--mk-ease-out);
}
.cards-nav__btn:hover:not(:disabled) {
  color: var(--muted); background: color-mix(in srgb, var(--ink) 5%, transparent);
}
.cards-nav__btn:active:not(:disabled) { transform: scale(0.98); }
.cards-nav__btn:disabled { opacity: .4; cursor: default; }
/* 桌面只留图标；手机档补文字（下方 ≤1100 覆盖），与「资料」同一口径 */
.cards-nav__label { display: none; white-space: nowrap; }
.scene-card {
  display: inline-flex; align-items: center; gap: 6px;
  /* 36 而不是 32：check-mobile-spec 的 lt36 预算恒为 0（「任何可点元素都不许低于 36px」），
     量的是元素盒子而不是视觉高度，32px 的胶囊会当场把该页打红。36 仍在「紧凑芯片 36-40」
     这一档里，与行尾「换一批」的 36 同高。 */
  height: 36px; padding: 0 12px;
  background: transparent;
  border: 1px solid var(--line);
  border-radius: var(--mk-radius-pill); /* 胶囊档 */
  /* 2026-12-05 走查：芯片文字与图标统一用 --muted，不再逐条继承场景色（c.ink）。
     此前同一行里抽到 amber 的那颗是暖黄、另两颗是冷色，看着像「一颗被选中了」；
     场景色只在 hover 时通过 --sc-bg 露一次，静止态三颗同材质。 */
  color: var(--muted);
  font: inherit; font-size: calc(13px * var(--mk-fs-scale)); cursor: pointer;
  transition: background 0.16s ease, border-color 0.16s ease, color 0.16s ease, transform var(--mk-dur-fast) var(--mk-ease-out);
}
/* hover：底色用回该场景自己的浅色调（--sc-bg 由模板按 c.bg 注入，静止态保持透明、
   不抢输入框的底色） */
.scene-card:hover:not(:disabled) {
  border-color: color-mix(in srgb, var(--blue) 45%, transparent);
  background: var(--sc-bg);
  color: var(--ink);
}
.scene-card:active:not(:disabled) { transform: scale(0.98); }
.scene-card:disabled { opacity: .55; cursor: default; }
.scene-card__icon { display: grid; place-items: center; flex: 0 0 auto; }
/* 图标是池子里 width/height=18 的 <svg>：字号收窄必须落在 svg 上，否则 18px 会撑高胶囊 */
.scene-card__icon svg { width: 15px; height: 15px; }
.scene-card__body { min-width: 0; }
.scene-card__body strong { font-size: calc(13px * var(--mk-fs-scale)); font-weight: 600; line-height: 1; white-space: nowrap; }

/* ---------- 输入区 ---------- */
.composer { display: grid; gap: 7px; transition: opacity var(--mk-dur) var(--mk-ease-out); }
/* 底部渐隐遮罩整套退役（2026-11-06 走查）：26px「透明→--canvas」渐变铺在固定区上方，
   深色下是「黑带」、浅色下是灰蓝脏带，还盖住贴底气泡的末行与下边框（用户三图实证）。
   改为严格 Flex 三段：滚动区在 .chat__dock 上方自然结束（不重叠、无遮罩、无分割线，
   仅 10px 空白），最新一条消息恒停在 dock 之上 —— 不遮挡是布局保证，不靠渐变粉饰。 */
.composer__box {
  position: relative;
  display: flex; align-items: flex-end; gap: 10px;
  /* .composer 是单列 grid，盒是 grid item，min-width:auto 时它的最小贡献=min-content，
     会把那一列撑到 ≈295px 的硬下限（≤355 视口下顶出列宽，320 实测右缘越过视口 1.3px）。
     归零后轨道跟随容器，内部 textarea 的 min-width:0 才真正起作用。 */
  min-width: 0;
  background: var(--surface);
  border: 1px solid var(--line);
  /* 16 → 12（2026-11-05 去肥胖化）：现代 AI 工具（Claude/Cursor）的输入框是 12px
     圆角矩形而非全圆胶囊；与上方方案卡同档圆角，底部两块不再「圆角打架」 */
  border-radius: var(--mk-radius-lg);
  /* 四边等距：原为 8px 8px 8px 16px（左 16 是给回形针单独留的），桌面档实测左右不对称
     ——回形针一侧比发送键一侧多缩进 8px，整条控件视觉重心偏左（2026-10-08 用户侧视觉检查）。
     移动档早就是四边 6px，这里对齐同一取法。 */
  padding: 8px;
  min-height: 54px;
  box-shadow: var(--wf-shadow-raised); /* 悬浮档 */
  transition: border-color var(--mk-dur-fast) var(--mk-ease-out), box-shadow var(--mk-dur-fast) var(--mk-ease-out), background var(--mk-dur-fast) var(--mk-ease-out);
}
/* 聚焦：柔和提示 —— 细蓝边 + 全站唯一一圈（原型 .wf-composer__box:focus-within，
   取代原「有内容才高亮」：空输入框聚焦时同样是当前操作焦点） */
.composer__box:focus-within {
  border-color: color-mix(in srgb, var(--blue) 55%, transparent);
  box-shadow: var(--mk-focus-ring);
}
/* 资料附件：输入框左下回形针入口（主流附件模式），角标显示已传份数。
   与首行文字中线对齐：按钮 44 高是盒内最高子项，flex-start 顶到内容上缘后其中心 22
   恰好等于首行中心（textarea 居中于同一内容区 → 0.75 + 上内边距 10 + 半行高 11.25 = 22）。
   原先靠 margin-top: 4.5px 硬顶，那是按「按钮 32 高」算的陈旧偏移；按钮早已 44，
   这 4.5px 反而把回形针压低 2px，还把输入盒从 57 撑到 61。autogrow 只改高度，首行位置恒定。 */
.composer__attach {
  position: relative;
  align-self: flex-start;
  flex: 0 0 auto;
  display: inline-flex; align-items: center; justify-content: center;
  width: 44px; height: 44px;
  border: 0; border-radius: var(--mk-radius-md); /* 圆角阶梯：控件 */
  background: transparent;
  color: var(--faint);
  cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease;
}
.composer__attach:hover { background: color-mix(in srgb, var(--ink) 6%, transparent); color: var(--ink); }
/* 纯图标入口在窄屏补一枚文字签（2026-12-11 C 端移动走查）：回形针单独一个图标
   既不像上传、也没有可读标签；入口态空间足够，直接写「资料」。会话态底条仍只留图标。 */
.composer__attach-label { display: none; font-size: calc(12px * var(--mk-fs-scale)); font-weight: 600; }
.composer__attach-count {
  position: absolute; top: -1px; right: -3px;
  min-width: 14px; height: 14px; padding: 0 3px;
  border-radius: var(--mk-radius-pill);
  background: var(--blue); color: var(--text-on-primary);
  font-size: calc(12px * var(--mk-fs-scale)); font-weight: 800; line-height: 14px;
  pointer-events: none;
}
/* 拖文件到输入框：整盒高亮 + 居中提示 */
.composer__box--dropping {
  border-color: var(--blue);
  border-style: dashed;
  background: color-mix(in srgb, var(--blue) 6%, var(--surface));
}
.composer__drop-hint {
  position: absolute; inset: 0;
  display: flex; align-items: center; justify-content: center; gap: 6px;
  font-size: calc(12px * var(--mk-fs-scale)); font-weight: 700; color: var(--blue-deep);
  background: color-mix(in srgb, var(--blue) 8%, var(--surface));
  border-radius: var(--mk-radius-lg);
  pointer-events: none;
  z-index: 2;
}
.composer__textarea {
  flex: 1;
  /* 无 cols 属性 → 浏览器按 cols=20 给 textarea 一个内在最小宽（16px 字号下 ≈160px），
     flex 项默认 min-width:auto 不许收缩到它以下，整个输入盒因此有 ≈295px 的硬下限：
     ≤355 视口下输入盒会顶出 composer 的列宽（320 实测右缘 321.3 > composer 右缘 310，
     并越过 320 视口 1.3px）。这一条允许它缩到列宽内。 */
  min-width: 0;
  border: 0; outline: none; resize: none;
  font: inherit; font-size: calc(15px * var(--mk-fs-scale)); line-height: 1.5;
  color: var(--ink);
  background: transparent;
  padding: 10px 0;
  max-height: 120px;
  align-self: center;
}
/* 键盘焦点环：本 textarea 自己不再画。
   病根（2026-11-07 用户走查 图1）：mk-primitives.css 的 `:root :focus-visible`
   （特异度 0,2,0）给全站焦点元素画 `outline: 2px solid rgba(47,106,224,.85)`，
   比本文件的 `.composer__textarea { outline: none }`（0,1,0）高一级——而文本框
   在鼠标点击时也命中 :focus-visible，于是圆角输入大卡里套出一个直角蓝色方框。
   这里写成 :focus-visible 变体（编译后 0,3,0）稳定压过它。焦点可见性没有丢：
   外层的 .composer__box:focus-within 会亮起规范里「全站唯一一圈」的 --mk-focus-ring，
   环跟随大卡自身的 12/16px 圆角。会话态底条同款受益。 */
.composer__textarea:focus-visible { outline: none; }
/* 44→42：原型 .wf-composer__send 42px 方键（移动端媒体查询仍保留 44 的触控档） */
.composer__send {
  width: 42px; height: 42px; border-radius: var(--mk-radius-xl);
  display: grid; place-items: center;
  /* 实色 --blue（蓝渐变 + 30% 发光一并退役）；按压反馈 scale(.98) */
  background: var(--blue);
  color: var(--text-on-primary); cursor: pointer;
  flex: 0 0 auto;
  border: 0;
  transition: background 0.15s ease, transform 0.15s ease;
}
.composer__send:hover:not(:disabled):not(.composer__send--stop) { background: var(--blue-deep); }
.composer__send:active:not(:disabled) { transform: scale(0.98); }
.composer__send--off { background: color-mix(in srgb, var(--line) 60%, transparent); color: var(--faint); cursor: default; }
/* 生成中：同一按钮切换为停止态。
   2026-12-05 C 端走查：原先用 --wf-color-danger-dark（#d95054）实色红圆，
   在整片克制深灰里非常刺眼；改为中性暗灰底 + 白色小方块，hover 只提一档亮度。
   停止语义靠图标（方块 vs 箭头）与 title 表达，不再靠红。 */
.composer__send--stop {
  background: color-mix(in srgb, var(--ink) 26%, var(--surface));
  color: var(--text-on-primary);
}
.composer__send--stop:hover {
  background: color-mix(in srgb, var(--ink) 36%, var(--surface));
}
.composer__send--stop:active:not(:disabled) { transform: scale(0.98); }
.composer__hint {
  /* 居中（2026-11-07 用户走查 图2：与「Enter 发送 · Shift+Enter 换行」合并为同一行居中浅灰小字）；
     与会话态 .chat__under-hint 的居中口径一致，两个态之间切换不再一左一右。 */
  display: flex; align-items: center; justify-content: center;
  gap: var(--wf-space-2);
  font-size: calc(12px * var(--mk-fs-scale)); color: var(--faint);
  flex-wrap: wrap;
}
.composer__hint-sep { opacity: .6; }
.composer__hint :deep(.ai-note) { font-size: calc(12px * var(--mk-fs-scale)); opacity: .85; }
/* 「聊到的内容会自动整理成这份清单。」tip 已删（2026-11-05 用户裁定）：
   面板里 7 项清单本身就是整理结果，这句机制说明是重复信息 */
/* 开始新规划：桌面档隐藏（头部 .chat__clear 承担），≤1100 由面板底部的本按钮承担 */
.panel__clear { display: none; }
.composer__count { font-size: calc(12px * var(--mk-fs-scale)); color: var(--faint); font-variant-numeric: tabular-nums; white-space: nowrap; }

/* 入口态输入大卡（2026-11-07 用户走查）：这一页的 C 位，把它从 54px 扁条升级为百来像素的
   「多行输入面板」——上半幅整幅留给输入（textarea 占满一行），下半行左侧回形针、右侧发送键。
   移动端同款（用户要求两档一致）。
   模板里三者是「回形针 → textarea → 发送」一行布局（会话态底条仍是那一档，不能动），
   这里用 flex order 把 textarea 提到最前：它一旦 basis 100% 就独占首行，剩下两个动作自然
   落到第二行，再靠 space-between 贴到卡片左右下角。纯 CSS 完成，模板不分叉。
   两点位置讲究：
   ① 选择器带 `.entry` 前缀而不是塞进 ≥1101 媒体查询——≤1100 档有 `.composer__box{padding:6px}`
      这类会话态专用的窄屏覆写，同特异性、后出现，会把这里的 14/16 内衬顶掉；
      (0,3,0) 前缀在任何顺序下都赢。
   ② 整块必须排在基础 `.composer__box` / `.composer__textarea` 规则**之后**：两条源文本里都
      含 `.composer__box {` 子串，靠 indexOf 取规则的源码锁（composer-box / composer-footer
      两个测试）会先命中我这里，把它们测的基础规则挤掉。 */
.entry .composer--entry .composer__box {
  flex-wrap: wrap; justify-content: space-between; align-content: space-between;
  min-height: 110px; padding: 14px 16px; border-radius: var(--mk-radius-xl);
}
.entry .composer--entry .composer__textarea { order: 0; flex: 1 0 100%; align-self: stretch; min-height: 52px; padding: 0; }
.entry .composer--entry .composer__attach { order: 1; }
.entry .composer--entry .composer__send { order: 2; }
/* 「新目标」不属于 composer 元数据条：移动端由底部「目标规划」导航回到无参路由，
   route.params watcher 负责 resetToEntry，并保留「继续上次的规划」恢复入口。 */

/* ---------- 工作台布局 ---------- */
.work {
  position: relative;
  flex: 1;
  min-height: 0;
  width: 100%;
  /* 会话态整体 1180px 居中（2026-12-05）：原 880 在宽屏两侧各空 ~400px，
     左栏被压到 284 后文字处处截断；放宽后左栏 292、右侧阅读幅约 700–780。 */
  max-width: 1180px;
  margin: 0 auto;
  padding: 12px 20px 16px;
  display: grid;
  grid-template-columns: 292px minmax(0, 1fr);  /* 左栏 292：280–300 档内，值可两行折行 */
  grid-template-rows: minmax(0, 1fr);
  gap: var(--wf-space-4);
  align-content: stretch;
  align-items: stretch;
  box-sizing: border-box;
}

/* 会话常态与方案弹层态保持同宽，弹窗打开时不触发底层网格重排 */

/* ---------- 左：信息清单（移动端默认折叠为头部横条，点击展开；桌面恒展开） ----------
   原型 .wf-goalinfo 自身是白面 + 发丝线 + radius-modal + shadow-sm 的卡片；
   卡壳（包住阶段导航/线程的那层白底）已按原型去掉，此卡保留 */
.panel {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--mk-radius-modal);
  box-shadow: var(--shadow-sm);
  padding: 14px 16px;
  display: flex; flex-direction: column; gap: var(--wf-space-3);
  min-height: 0;
  overflow: auto;
}
.panel__head {
  display: flex; align-items: center; justify-content: space-between; gap: var(--wf-space-2);
  border: 0; background: transparent; padding: 0; margin: 0;
  font: inherit; color: inherit; text-align: left;
  cursor: default;
}
.panel__head strong { font-size: calc(14px * var(--mk-fs-scale)); }
.panel__count { font-size: calc(12px * var(--mk-fs-scale)); font-weight: 800; color: var(--blue-deep); font-variant-numeric: tabular-nums; }
.panel__count-total { color: var(--faint); font-weight: 600; }
/* 折叠指示箭头：仅移动端显示 */
.panel__caret { display: none; font-size: calc(12px * var(--mk-fs-scale)); color: var(--faint); flex-shrink: 0; }
.panel__body { display: flex; flex-direction: column; min-height: 0; }
/* 面板内容滚动层（2026-11-05）：面板壳（描边/圆角/投影）与内容滚动分离——
   底缘渐隐 mask 只作用于内容层，不会把壳一起淡掉。桌面不滚动，mask 不生效 */
.panel__scroll { display: flex; flex-direction: column; gap: var(--wf-space-3); min-height: 0; }
.panel__bar {
  display: flex;
  /* 面板内容溢出时 flex 子项默认会被压扁：进度条必须锁死 6px，否则整条高度塌成 0 */
  flex: 0 0 6px;
  height: 6px; border-radius: var(--mk-radius-pill);
  background: color-mix(in srgb, var(--line) 55%, transparent);
  overflow: hidden;
}
.panel__bar i { display: block; height: 100%; transition: width var(--wf-duration-slow) var(--mk-ease-out); }
/* 已确认段：品牌蓝；默认段：中性灰——两者合起来才是「已填」，但视觉权重明确分层 */
.panel__bar-done { background: linear-gradient(90deg, var(--blue), var(--cyan)); }
.panel__bar-default { background: color-mix(in srgb, var(--ink) 16%, transparent); }
.panel__confidence { font-size: calc(12px * var(--mk-fs-scale)); color: var(--faint); }

/* 目标信息字段：独立圆角浅灰块（2026-11-06 走查「斑马纹」改造）——
   已收集项各成 8px 圆角小卡（墨 4% 浅底），块间距 8px，不再直角色块上下连排；
   待补充项收拢到底部 todo__tags 两列小标签。发丝线平铺行判例（2026-11-05）随之退役 */
.checklist { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--wf-space-2); }
.field {
  position: relative;
  display: grid; grid-template-columns: 16px 1fr; gap: 9px;
  padding: 10px 12px;
  border-radius: var(--mk-radius-md);
  background: color-mix(in srgb, var(--ink) 4%, var(--surface));
}
.field__mark {
  width: 16px; height: 16px; border-radius: 50%;
  margin-top: 2px;
  display: grid; place-items: center;
  background: color-mix(in srgb, var(--ink) 8%, transparent);
  color: transparent;
}
.field__mark svg { width: 10px; height: 10px; }
.field--done .field__mark { background: color-mix(in srgb, var(--green) 18%, transparent); color: var(--green-ink); }
/* 系统默认/推断项：中性虚线卡，不再用黄底黄标抢过已确认项（2026-11-18 视觉降噪）；
   不参与「已确认」计数。用户明确不要每张卡重复「默认 · 待校准」标签，
   组状态由虚线卡与面板头的「N 默认」承担，卡片内只留字段名与值。 */
.checklist--default .field {
  grid-template-columns: 16px 1fr;
  padding: 8px 11px;
  background: color-mix(in srgb, var(--ink) 3%, var(--surface));
  border: 1px dashed color-mix(in srgb, var(--line) 82%, var(--ink) 18%);
}
/* 默认项的圆标与已确认项同构（2026-12-05）：此前默认组没有 mark 列，
   整卡「无框无点」，读起来像两张不同组件拼在一起 */
.field__mark--default {
  background: transparent;
  border: 1px dashed color-mix(in srgb, var(--ink) 26%, transparent);
  color: var(--faint);
  font-size: calc(10px * var(--mk-fs-scale));
}
.field__label { display: flex; align-items: center; gap: 6px; font-size: calc(12px * var(--mk-fs-scale)); font-weight: 500; color: var(--faint); }
/* 正文常规字重（2026-11-05 用户裁定）：大段描述全用 600/700 会糊成一团、显得笨重；
   只留短标签/短数值的重音，正文回到 400 + 柔和浅色 + 1.5 行高。
   2026-11-18：画像卡压到「标签 1 行 + 值 1 行」共 2 行（完整值进 title）；
   2026-12-05：改为 2 行折行——左栏 292 宽下 1 行只剩约 11 字，
   「我想和别人聊天的时候更有…」看不出 AI 有没有理解偏；完整值仍在 title。 */
.field__value {
  margin-top: 3px;
  font-size: calc(13px * var(--mk-fs-scale)); font-weight: 400; line-height: 1.5;
  color: color-mix(in srgb, var(--ink) 84%, transparent);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
/* 待补充组：标题 + 两列紧凑小标签（○ 维度名），不再每项占两行高 */
.todo__head { font-size: calc(12px * var(--mk-fs-scale)); font-weight: 600; color: var(--faint); margin-bottom: 8px; }
.todo__tags { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--wf-space-2); }
.todo__tag {
  display: flex; align-items: center; gap: 6px;
  padding: 8px 10px;
  border: 1px solid var(--line);
  border-radius: var(--mk-radius-md);
  font-size: calc(12px * var(--mk-fs-scale)); color: var(--faint);
}
.todo__o { flex: none; font-size: calc(12px * var(--mk-fs-scale)); line-height: 1; opacity: .8; }
/* 「刚收录」行内高亮（2026-11-06 审计 §1）：唯一的新增标记就靠这一条行级脉冲——
   左侧绿勾 + 行底色/文字短促变蓝，已经说清「这一项刚被收录」；
   原先标签旁的 6px 蓝点与其同义重复，已移除（.field__fresh 规则随之退役） */
.field--fresh { background: color-mix(in srgb, var(--blue) 6%, transparent); }
/* 刚收录闪显：值写入时一次蓝色高亮脉冲（reduced-motion 下被全局规则压掉） */
@media (prefers-reduced-motion: no-preference) {
  .field--fresh { animation: field-flash 1.4s ease-out 1; }
  .field--fresh .field__value { animation: field-value-flash 1.4s ease-out 1; }
}
@keyframes field-flash {
  0% { box-shadow: inset 0 0 0 999px color-mix(in srgb, var(--blue) 14%, transparent); }
  100% { box-shadow: inset 0 0 0 999px color-mix(in srgb, var(--blue) 6%, transparent); }
}
@keyframes field-value-flash {
  0%, 30% { color: var(--blue-deep); }
  100% { color: var(--ink); }
}
</style>

<style scoped>
/* ---------- 右：聊天区 ----------
   画布直铺判例（原型 .wf-goal--chat 去卡壳）在 PC 档退役（2026-11-06 走查「灰底上贴
   上下两块直角白膏药」）：头部白条 + 输入区白补丁 + 中间漏灰底，三截右缘还不齐。
   方案 A——PC ≥1101 整体包回与左栏同族的白卡（等高顶底对齐由 .work 的 stretch 保证）；
   ≤1100 维持画布直铺（移动端 composer 脱壳/贴 Canvas 判例不动） */
.chat {
  position: relative;
  display: flex; flex-direction: column;
  /* overflow hidden：锁高之后内容若比视口高，只允许在 chat 内部滚，不许把文档撑出滚动条 */
  overflow: hidden;
  min-height: 0;
  height: 100%;
}
/* 桌面（>1100px）：与移动端同一套锁高方案——.goal 锁 100dvh、main.work flex:1、
   .chat height:100%。此前用 max-height 上限法，chat 比工作区矮 ~74px，
   对话区域底部悬空不贴底（手动流程问题测试 2026-09-26）。锁高后消息区内部滚动，
   头部/输入框恒在屏内，chat 底沿与视口底部对齐。 */
@media (min-width: 1101px) {
  /* overflow:hidden：锁高之后内容若比视口高，只允许在 entry/chat 内部滚，
     不许把文档撑出滚动条。
     2026-12-05：入口态（.goal--entry）解除锁高——它下面多了一条页脚，锁 100dvh +
     overflow:hidden 会把页脚整条裁掉，且 entry 自己 overflow:auto 会变成「页脚永远
     滚不出来」的第二层滚动。入口态本就是落地页，交给文档滚动即可。 */
  .goal:not(.goal--entry) { height: calc((var(--vvh, 100dvh) - var(--wf-anb-h, 0px)) / var(--vp-zoom, 1)); min-height: 0; flex: 0 0 auto; overflow: hidden; }
  /* 方案 A（2026-11-06 走查）：右侧整体包进一张白卡——头部/输入区的两块白底从此
     同属一张卡，中间聊天流不再漏画布灰；与左栏画像卡同圆角/描边/投影同族等高 */
  .chat {
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: var(--mk-radius-modal);
    box-shadow: var(--shadow-sm);
  }
  /* AI 声明已在输入框正下方（.chat__under-hint），全断面对话流顶部不再重复 */
  /* 输入框正下方的合并元数据行：AI 声明 + 快捷键（+ ≥3500 字数计数）居中一行浅灰小字 */
  .chat__under-hint {
    display: flex; align-items: center; justify-content: center; gap: 6px;
    flex: 0 0 auto;
    padding: 0 16px 10px;
    font-size: calc(12px * var(--mk-fs-scale)); color: var(--faint);
  }
  .chat__under-hint-sep { opacity: .6; }
}
/* 原型 .wf-chathead：直接坐在画布上，无分隔线、无底色（分区靠留白）。
   内边距 10/16 保留：移动端 .panel 的零占位锚点带高 47px，正是按这条头部带对齐的 */
.chat__head {
  display: flex; align-items: center; justify-content: space-between; gap: var(--wf-space-3);
  /* 上下 10→6（2026-11-05 屏效比）：步条带 60→52；移动端「目标信息」药丸锚点带
     （.panel 的 padding）与本值保持同一条上下 padding，两条带中线才重合（pill-align 门禁） */
  padding: 6px 16px;
  /* 实色底 + 抬层（2026-11-05 穿模修复）：聊天流滚动时气泡文字从本条下缘的
     半透明缝里透上来（截图实证第一行字穿进步骤条下方）；surface 实色不透明 +
     z-index 高于滚动区，滚过的内容在条下干净裁断 */
  background: var(--surface);
  position: relative;
  z-index: 6;
}
.stage-nav { list-style: none; margin: 0; padding: 0; display: flex; gap: 6px; }
/* 「查看方案」是步条带里的次级动作（2026-11-06 审计 §1 去肥胖化）：
   原全圆胶囊 + 4/12 内衬在 25px 高度上读作一颗胖药丸；改 8px 控件圆角 + 30px 定高。
   高度与同一行的 .stage-nav__item 严格相等（桌面都 30、窄屏都 36，见 ≤1100 块）：
   此前写成 36 而基础档导航只有 ~24，按钮一出现就把 .chat__head 撑高约 12px、
   对话区跟着上下跳——等高的两件东西才不会改变头部带的高度（2026-11-06 复核）。 */
.chat__show-proposal {
  margin-left: auto;
  display: inline-flex; align-items: center;
  min-height: 30px; padding: 0 12px;
  border: 1px solid color-mix(in srgb, var(--blue) 30%, transparent);
  background: color-mix(in srgb, var(--blue) 8%, var(--surface)); color: var(--blue-deep);
  border-radius: var(--mk-radius-md);
  font-size: calc(12px * var(--mk-fs-scale)); font-weight: 700; cursor: pointer;
  transition: background var(--mk-dur-fast) var(--mk-ease-out), border-color var(--mk-dur-fast) var(--mk-ease-out), transform var(--mk-dur-fast) var(--mk-ease-out);
}
.chat__show-proposal:hover { background: color-mix(in srgb, var(--blue) 18%, var(--surface)); }
.chat__show-proposal:active:not(:disabled) { transform: scale(0.98); }
/* 极简面包屑（2026-11-05 屏效比）：胶囊叠胶囊退役——已完成=青绿 ✓ + 文字压暗（翻篇不抢焦点）、
   进行中=亮白粗体 + 前置呼吸蓝点 + 正下方 2px 指示条、未开始=暗灰序号，步骤间「›」极细连接 */
.stage-nav__item {
  display: inline-flex; align-items: center; gap: 5px;
  position: relative;
  /* min-height 基线（2026-11-06 复核）：与 .chat__show-proposal 同档 30，
     两者任一出现/消失都不改变 .chat__head 的高度；窄屏档统一抬到 36（触控下沿） */
  min-height: 30px;
  font-size: calc(12px * var(--mk-fs-scale)); font-weight: 600; color: var(--faint);
  padding: 5px 2px;
}
.stage-nav__item + .stage-nav__item::before {
  content: '›';
  margin-right: 7px;
  color: var(--faint);
  opacity: .7;
  font-weight: 400;
}
.stage-nav__item i {
  width: auto; height: auto; border-radius: 0; background: none;
  font-size: calc(12px * var(--mk-fs-scale)); font-weight: 700; font-style: normal;
  display: inline; place-items: initial;
}
.stage-nav__item--done { color: var(--muted); }
.stage-nav__item--done i { color: var(--green-ink); }
/* 确认后被拒（硬阻断）：第 3 步打叉，停止呼吸——终局不是「还在生成」 */
.stage-nav__item--failed { color: var(--muted); }
.stage-nav__item--failed i { color: var(--red-ink); }
.stage-nav__item--current { color: var(--ink); font-weight: 800; }
.stage-nav__item--current i {
  width: 8px; height: 8px; border-radius: 50%;
  background: var(--blue);
  animation: stage-dot-breathe 1.6s ease-in-out infinite;
}
/* 底部 2px 蓝下划线已撤（2026-11-05 用户裁定）：它与步条带的灰分割线平行且悬空 5px，
   读作「两条线打架」，而左侧还会探到「›」分隔符下方。当前步态由三样东西已经说清——
   ✓/●/序号 步标 + 白色 800 粗体 + 呼吸蓝点，再画一根线纯属重复。 */
@keyframes stage-dot-breathe {
  0%, 100% { opacity: 1; }
  50% { opacity: .35; }
}
/* 深色模式：当前步呼吸点提亮（--blue #2f6ae0 在黑底上读作深藏青，叠呼吸 0.35 档几乎
   隐形）；用暗色 hover 提亮档 #6a9cf3（token），与用户点名的 #60A5FA 同档 */
html[data-theme='dark'] .stage-nav__item--current i { background: var(--mk-blue-hover); }
.chat__clear {
  font-size: calc(12px * var(--mk-fs-scale)); font-weight: 600; color: var(--faint); cursor: pointer;
  padding: 4px 8px; border-radius: var(--mk-radius-sm);
  transition: color var(--mk-dur-fast) var(--mk-ease-out), background var(--mk-dur-fast) var(--mk-ease-out);
}
.chat__clear:hover { color: var(--red-ink); background: color-mix(in srgb, var(--red) 8%, transparent); }

.chat__scroll {
  flex: 1;
  overflow-y: auto;
  /* 左右与 .chat__head 的 16px 对齐；底衬 16 —— 渐隐遮罩退役后不再需要为它让位 */
  padding: 16px 16px 16px;
  display: flex; flex-direction: column; gap: 18px;
  /* 2026-11-18 走查：flex column 默认 align-items:stretch，会让每条 .msg 都被拉到
     92%/78% 上限——短回复也变成整幅宽卡片，typing 三点也成一整条横杠。
     改成 flex-start 后由内容决定气泡宽度；用户消息仍靠 .msg--user 的 align-self:flex-end。 */
  align-items: flex-start;
  transition: opacity var(--mk-dur) var(--mk-ease-out), filter var(--mk-dur) var(--mk-ease-out);
  /* 原生滚动条隐藏（2026-11-05 屏效比）：桌面 Windows 的经典粗滚动条在移动视口仿真里
     出戏且挤占右缘；触屏滚动手势/滚轮不受影响，内容可达性不变 */
  scrollbar-width: none;
}
.chat__scroll::-webkit-scrollbar { display: none; }
/* 回到底部浮标（2026-11-11）：钉在输入坞上方居中，不参与 flex 高度分配，不遮最新气泡。
   深浅色都走 surface + line 描边；触控高度 36/44 两档。 */
.chat__jump {
  position: absolute;
  left: 50%;
  bottom: 118px;
  z-index: 6;
  transform: translateX(-50%);
  display: inline-flex; align-items: center; gap: 5px;
  min-height: 36px; padding: 0 13px;
  border: 1px solid var(--line);
  border-radius: var(--mk-radius-pill);
  background: var(--surface);
  box-shadow: var(--shadow-sm);
  color: var(--muted);
  font: inherit; font-size: calc(12px * var(--mk-fs-scale)); font-weight: 700;
  cursor: pointer;
  animation: v2-jump-in var(--mk-dur-fast) var(--mk-ease-out);
  transition: color .15s ease, border-color .15s ease, background .15s ease;
}
.chat__jump:hover { color: var(--blue-deep); border-color: color-mix(in srgb, var(--blue) 40%, transparent); }
/* AI 生成声明（2026-11-05 屏效比改造自输入区元数据条迁来）：对话流顶部居中一行，
   随内容滚动；消息少时由移动端「贴底」规则带着一起贴在最新消息上方 */
/* 消息从上方开始、向下生长：桌面**刻意不做贴底**。
   2026-10-05 曾把窄屏那条贴底规则提到基础档（当时理由是「短会话消息与下方快捷块之间空一截」），
   结果桌面整段对话吊在底部：1440×1250 实测首条消息距对话区顶部 141px，看起来像对话从下往上长。
   2026-10-06 用户否掉（「消息不应该是从上面往下面走吗」），回退为窄屏专属（见 ≤1100 档）。 */

.chat__scroll--dim { filter: blur(2px); opacity: .45; pointer-events: none; }
/* pill / 待确认条的「底部让位底衬」判例退役（2026-11-06 走查）：两者都是 .chat 的
   普通 flex 子项（现收进 .chat__dock），滚动区本就在它们上方结束，不需要再用 padding
   假装留白——需要的是不重叠的布局，不是补偿性的底衬。 */
.chat__dock {
  flex: 0 0 auto;
  display: flex; flex-direction: column; gap: 14px;
  background: transparent;
}

.msg { display: flex; flex-direction: column; gap: 5px; max-width: 78%; } /* 82→78：随两栏同步收窄后的读感档（2026-09-27 三改） */
/* 三改：聊天列本身已收窄，气泡 74% 配合 work 1000px 总宽即可 */
/* 消息入场：新气泡浮出 */
@media (prefers-reduced-motion: no-preference) {
  .msg { animation: msg-in 0.28s cubic-bezier(0.16, 1, 0.3, 1) both; }
}
@keyframes msg-in {
  from { opacity: 0; transform: translateY(10px); }
  to { opacity: 1; transform: translateY(0); }
}
.msg--user { align-self: flex-end; align-items: flex-end; position: relative; }
.msg--user .msg__bubble {
  /* 原型 .wf-msg--me p：右上 4px 圆角 + 实色蓝底（蓝渐变与 24% 蓝色投影已退役） */
  background: var(--blue);
  color: var(--text-on-primary);
  border-radius: var(--mk-radius-xl) var(--mk-radius-xl) var(--mk-radius-xs) var(--mk-radius-xl);
  white-space: pre-wrap;
}
/* 用户消息编辑按钮（hover 显示；触屏常显） */
/* 编辑入口收进 meta 行：你 · 时间（左）… 铅笔（右），hover 消息显现；
   原绝对定位悬浮在气泡外侧空白处，位置语义不明且会盖到别的内容 */
.msg--user .msg__meta { display: inline-flex; align-items: center; gap: 7px; }
.msg--user .msg__edit-btn {
  position: relative;
  /* 热区（2026-11-05 UX 审计）：桌面档原 20×20 低于本仓 36px 口径（审计在 iPhone UA
     量到 20×20 即此档）；抬 36 后负 margin 抵消占位，meta 行高度不变。触屏档 40 不变。 */
  width: 36px; height: 36px;
  margin: -8px;
  display: inline-grid; place-items: center;
  padding: 0;
  border: 0;
  border-radius: var(--mk-radius-sm);
  background: none;
  color: var(--faint);
  cursor: pointer;
  opacity: 0;
  transition: opacity 0.15s ease, color 0.15s ease;
}
.msg--user:hover .msg__edit-btn,
.msg--user .msg__edit-btn:focus-visible { opacity: 1; }
.msg--user .msg__edit-btn:hover { color: var(--blue-deep); }
@media (hover: none) {
  .msg--user .msg__edit-btn {
    opacity: 1;
    /* EG20：触屏触控地板 40（与 AI 操作条同口径），图标居中——本体达标后不再依赖 ::before 扩热区 */
    width: 40px;
    height: 40px;
    margin: -10px;
  }
}
/* 编辑态 */
.msg--editing { align-self: flex-end; align-items: flex-end; }
.msg__edit {
  display: grid; gap: 6px;
  min-width: min(320px, 70vw);
}
.msg__edit-input {
  width: 100%;
  border: 1px solid color-mix(in srgb, var(--blue) 40%, transparent);
  border-radius: var(--mk-radius-xl);
  padding: 9px 12px;
  font: inherit; font-size: calc(13.5px * var(--mk-fs-scale)); line-height: 1.6;
  color: var(--ink);
  background: var(--surface);
  resize: vertical;
  outline: none;
  transition: border-color var(--mk-dur-fast) var(--mk-ease-out), box-shadow var(--mk-dur-fast) var(--mk-ease-out);
}
.msg__edit-input:focus,
.msg__edit-input:focus-visible {
  border-color: var(--blue);
  box-shadow: var(--mk-focus-ring);
}
.msg__edit-actions { display: flex; gap: var(--wf-space-2); justify-content: flex-end; }
.msg__edit-save, .msg__edit-cancel {
  display: inline-flex; align-items: center;
  min-height: 30px; padding: 0 12px;
  font-size: calc(12px * var(--mk-fs-scale)); font-weight: 700;
  /* 8px 控件圆角（2026-11-06 审计 §1）：编辑动作是紧凑内嵌按钮，不是全圆胶囊 */
  border-radius: var(--mk-radius-md);
  cursor: pointer;
  transition: background var(--mk-dur-fast) var(--mk-ease-out), color var(--mk-dur-fast) var(--mk-ease-out), border-color var(--mk-dur-fast) var(--mk-ease-out), transform var(--mk-dur-fast) var(--mk-ease-out);
}
.msg__edit-save {
  color: var(--text-on-primary);
  /* 实色主按钮（原蓝渐变退役）；按压 scale(.98) 补回交互反馈 */
  background: var(--blue);
}
.msg__edit-save:hover { background: var(--blue-deep); }
.msg__edit-save:not(:disabled):active { transform: scale(0.98); }
.msg__edit-cancel {
  color: var(--muted);
  border: 1px solid var(--line);
  background: var(--surface);
}
.msg__edit-cancel:hover { background: color-mix(in srgb, var(--ink) 5%, var(--surface)); color: var(--ink); }
.msg__edit-cancel:active { transform: scale(0.98); }
.msg__bubble {
  /* 原型 .wf-msg p：11/13 内边距、13.5px 行高、16px 圆角基线；
     2026-11-05 屏效比微调：12/14 + 行高 1.55——卡片更紧凑、易读性不降档
     2026-11-18：行高回到 1.68（用户走查 1.6–1.75 档），长回复不再压成字墙 */
  padding: 12px 14px;
  font-size: calc(13.5px * var(--mk-fs-scale)); line-height: 1.68;
  border-radius: var(--mk-radius-xl); /* 圆角阶梯：卡片/弹层 */
  background: var(--surface); color: var(--ink);
}
/* AI 气泡（原型 .wf-msg--ai p）：白面 + 发丝线 + 左上 5px + shadow-sm，
   替换原 #f2f6fc 灰蓝无边气泡 */
.msg--ai .msg__bubble {
  background: var(--surface);
  border: 1px solid var(--line);
  border-top-left-radius: 4px; /* 圆角阶梯：内芯尾角 */
  box-shadow: var(--shadow-sm);
}
/* W 头像已全断面退役（2026-11-06 走查）：气泡与快选、输入框共用同一条左缘 */
.msg--ai { max-width: 92%; }
.msg--ai .msg__content { display: grid; gap: 5px; min-width: 0; }
.msg--ai .msg__bubble b, .msg--ai .msg__bubble strong { color: var(--blue-deep); }
.msg__bubble--html :deep(p) { margin: 0 0 10px; line-height: inherit; }
.msg__bubble--html :deep(p:last-child) { margin-bottom: 0; }
.msg__bubble--html :deep(ul), .msg__bubble--html :deep(ol) { margin: 4px 0; padding-left: 18px; }
.msg__bubble--html :deep(li) { margin: 2px 0; }
.msg__bubble--html :deep(code) {
  background: color-mix(in srgb, var(--blue) 10%, transparent);
  color: var(--blue-deep);
  padding: 1px 6px; border-radius: var(--mk-radius-sm);
  font-size: calc(12.5px * var(--mk-fs-scale));
}
/* 流式渐进渲染气泡：末尾光标提示仍在生成 */
.msg__bubble--streaming::after {
  content: '';
  display: inline-block;
  width: 2px; height: 1em;
  margin-left: 3px;
  vertical-align: -0.15em;
  background: var(--blue-deep);
  animation: goal-stream-caret 0.9s steps(2, start) infinite;
}
@keyframes goal-stream-caret {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.2; }
}
/* MessageActions（👍👎🔄📋）已在本页退役（2026-11-06 走查）：
   定位容器 / hover 占位网格 / 双列操作条三组规则随之删除——AI 气泡回归单列 grid，
   meta 行只剩失败时的内联「重试」。 */

/* 紧凑等待态（2026-12-05）：三点 + 一句状态，统一所有轮次。
   不套 .msg__bubble——那张白底卡正是「首轮横跨整栏的空黑框」的来源。 */
.msg--typing { width: auto; }
.msg__typing {
  display: inline-flex; align-items: center; gap: var(--wf-space-2);
  padding: 6px 2px;
  color: var(--faint);
  font-size: calc(12px * var(--mk-fs-scale)); line-height: 1.5;
}
.msg__typing-dots { display: inline-flex; gap: var(--wf-space-1); align-items: center; }
.msg__typing-dots i {
  width: 6px; height: 6px; border-radius: 50%;
  background: var(--faint);
  animation: typing 1.2s ease-in-out infinite;
}
.msg__typing-dots i:nth-child(2) { animation-delay: .15s; }
.msg__typing-dots i:nth-child(3) { animation-delay: .3s; }
@keyframes typing { 0%, 60%, 100% { opacity: .3; transform: translateY(0); } 30% { opacity: 1; transform: translateY(-3px); } }

.msg__meta { font-size: calc(12px * var(--mk-fs-scale)); color: var(--faint); }
.msg__retry {
  /* 时间戳撤除后重试就是 meta 行首个子项，不再吃 8px 左偏移（2026-11-05 屏效比） */
  color: var(--red-ink); font-weight: 800;
  text-decoration: underline; cursor: pointer;
}

/* ---------- 快捷补充（skill 每轮返回）：原型 .wf-replies / .wf-reply ----------
   胶囊按钮组：1px 蓝 28% 描边 + 蓝 5% 底 + blue-deep 文字；选中加 ✓（前置蓝点已撤） */
.replies {
  display: flex; flex-wrap: wrap; gap: var(--wf-space-2);
  /* 快选行仍是整行容器；只有消息气泡改为内容宽（见 .chat__scroll 的 align-items） */
  align-self: stretch;
}
/* 2026-11-02 用户反馈「快选太宽」：整行大按钮改成自动宽度的胶囊，
   多个选项并排换行，不再一条占满一整行。（历史轮次 .msg__reply 已随「旧选项销毁」退役） */
/* 紧凑方签（2026-11-06 走查）：8px 小圆角 + 30px 定高，全圆胖胶囊退役；
   深浅色都走 token 混色（柔和半透明蓝底 + 细边框），不再依赖暗色投影 */
.reply {
  display: inline-flex; align-items: center;
  width: auto; max-width: 100%;
  min-height: 30px; padding: 5px 12px;
  border-radius: var(--mk-radius-md);
  text-align: left;
  /* 2026-12-05：底/边各降一档，别和坞内主按钮「查看并确认」抢焦点 */
  border: 1px solid color-mix(in srgb, var(--blue) 18%, transparent);
  background: color-mix(in srgb, var(--blue) 6%, transparent);
  color: var(--blue-deep);
  font: inherit; font-size: calc(12.5px * var(--mk-fs-scale)); font-weight: 600; line-height: 1.45;
  cursor: pointer;
  transition: background 0.14s ease, border-color 0.14s ease, transform 0.14s ease;
}
.reply:active:not(:disabled) { transform: scale(0.98); }
/* 前置 6px 蓝点已撤（2026-11-06 走查）：胶囊本体就是可点项，再挂一颗点只是噪声；
   选中态的 ✓ 仍走 ::before（见 .reply--on）。左缘对齐：.replies 的 margin-left 40
   = AI 头像 30 + 列间距 10，与上方 AI 气泡左缘同一条竖线 */
.reply:hover {
  background: color-mix(in srgb, var(--blue) 16%, transparent);
  border-color: color-mix(in srgb, var(--blue) 40%, transparent);
}
.reply:disabled { cursor: default; opacity: .55; }
/* 选中：边蓝 72% / 底蓝 15% / 内描边 1px 蓝 34%，前缀圆点变 ✓ */
.reply--on {
  border-color: color-mix(in srgb, var(--blue) 72%, transparent);
  background: color-mix(in srgb, var(--blue) 15%, var(--surface));
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--blue) 34%, transparent);
}
.reply--on::before {
  content: "✓";
  color: var(--blue); font-size: calc(12.5px * var(--mk-fs-scale)); font-weight: 800; line-height: 1.45;
}
/* 历史轮次快捷补充（.msg__replies/.msg__reply）已随「旧选项销毁」改造退役（2026-11-05）：
   活快选由下方 .replies 常驻面板承担，样式同语言见 .reply */
@media (prefers-reduced-motion: no-preference) {
  .replies { animation: replies-in 0.28s cubic-bezier(0.16, 1, 0.3, 1) both; }
}
@keyframes replies-in {
  from { opacity: 0; transform: translateY(8px); }
  to { opacity: 1; transform: none; }
}

/* ---------- 方案协商入口条（2026-10-31 一锤定音修复） ----------
   proposing 不再自动盖 modal 后，这里是「确认动作」在对话流里的常驻入口：
   左提示（回复可继续调整）+ 右按钮（打开方案卡审阅）。宽度同对话列，贴输入区上方。 */
.proposal-invite {
  flex: 0 0 auto;
  /* 与输入框同宽：父级 .chat__dock 在 1440 档比 760 输入列宽，
     原先只留左右 16px 会让这条待确认条比输入框宽出约 100px（2026-12-11 用户指认）。
     现在按输入框同一组上限居中，≤760 时仍吃满对话列。 */
  width: 100%;
  max-width: 760px;
  margin: 0 auto;
  padding: 6px 10px 6px 12px;
  display: flex;
  align-items: center;
  gap: 10px;
  border: 1px solid color-mix(in srgb, var(--blue) 34%, transparent);
  border-radius: var(--mk-radius-lg);
  background: color-mix(in srgb, var(--blue) 8%, var(--surface));
}
@media (min-width: 1800px) { .proposal-invite { max-width: 900px; } }
@media (min-width: 2200px) { .proposal-invite { max-width: 960px; } }
@media (min-width: 2800px) { .proposal-invite { max-width: 1040px; } }
@media (prefers-reduced-motion: no-preference) {
  .proposal-invite { animation: invite-in var(--mk-dur) var(--mk-ease-out) both; }
}
@keyframes invite-in {
  from { opacity: 0; transform: translateY(6px); }
  to { opacity: 1; transform: none; }
}
/* 对话流内联版已退役（2026-11-18 用户复选：确认面板回到输入框上方）。
   保留基础 .proposal-invite 作为坞内条目：左右 16px 与输入区对齐。 */
/* 方案预览微卡片（2026-11-05 用户裁定方案 A）：左 65% 方案摘要两行（文档图标 + 主标/副标），
   右侧「查看并确认」——总高 ≈54px，比旧 hint 单行条更薄且信息量更高 */
.proposal-invite__doc {
  flex: none;
  display: grid; place-items: center;
  width: 32px; height: 32px;
  /* 同心圆角：外卡 12 内芯 8（2026-11-05 去肥胖化） */
  border-radius: var(--mk-radius-md);
  background: color-mix(in srgb, var(--blue) 14%, transparent);
  color: var(--blue-deep);
}
.proposal-invite__text { flex: 1; min-width: 0; display: grid; gap: 1px; }
.proposal-invite__title {
  font-size: calc(14px * var(--mk-fs-scale)); line-height: 1.35; font-weight: 800; color: var(--ink);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.proposal-invite__sub {
  font-size: calc(12px * var(--mk-fs-scale)); line-height: 1.35; color: var(--mk-muted);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
/* 内嵌按钮（2026-11-05 去肥胖化）：外卡 12px 圆角里塞全圆胶囊产生圆角冲突——
   改 8px 同心圆角；高度保 36（mobile:spec lt36:0 硬门槛，不再压到 32），
   从描边/圆角/内边距去体重而不是压矮触控目标。
   .v2-page 前缀：压过 v2.css 的 `.v2-page .btn-primary`（0,2,0）对 border-radius 的设定 */
.v2-page .proposal-invite__btn {
  flex: 0 0 auto;
  min-height: 36px; height: 36px; padding: 0 12px;
  border-radius: var(--mk-radius-md);
  font-size: calc(12px * var(--mk-fs-scale));
}

/* ---------- 输入区：对话卡内的底条（2026-10-06 归位） ----------
   它是 .chat（对话卡）的最后一个 flex 子项：宽度 = 对话列，与上方气泡同列同左右缘。
   历史教训：2026-10-02 曾把输入区拆成「页级通栏底条 + 复刻 .work 栅格的 .composer__inner」，
   靠 284px 空列把内容凑到对话列下面——一旦 .work 在宽屏放宽（≥1680 的 1180 档）或 zoom
   档生效，两套宽度立刻错开：1080P 实测气泡 821px、输入框 583px，输入区与对话割裂。
   宽度只有一处来源（= 对话列）才不会漂。 */
/* 底部 Footer 透明无边框（2026-11-06 走查暗色）：96% 混色在暗色卡里读作「更黑一度的
   直角条」并盖住卡底圆角；输入区直接浮在卡底上，与聊天区零色差 */
.chat__dock > .composer {
  flex: 0 0 auto;
  /* 左右 16 = .chat__scroll 的左右内边距：输入框左右缘与上方气泡严格同一条竖线 */
  padding: 12px 16px;
  /* 自带 safe-area：无底部导航的设备上输入条不压 home 指示条
     （移动端媒体查询里会改掉，因为那档有底部 tab 栏接管该区域） */
  padding-bottom: calc(12px + env(safe-area-inset-bottom, 0px));
}
/* 方案浮层打开期间（P21 走查）：遮罩本就物理挡住输入区，此前它却保持高亮可点的样子——
   点发送无请求、焦点落 overlay，看起来像坏了。与消息流（.chat__scroll--dim）同款哑火档，
   控件再配真实 disabled（读屏也不给假象）；不追加 blur：草稿隔着遮罩仍要能认出来 */
/* 输入框正下方的合并元数据行（2026-11-06 走查）：AI 声明 + 快捷键（+ 字数计数）居中
   一行浅灰小字；基础档隐藏（移动端位置被底部导航接管，声明走对话流顶部），PC 档显示 */
/* PC 档显示规则在文件前段第一个 ≥1101 媒体块（与右侧白卡同块，见 .goal 处） */
.chat__under-hint { display: none; }
.composer--locked { opacity: .45; pointer-events: none; }
/* ---------- 方案确认浮层 ---------- */
/* 页面级模态（原型 .wf-modal / .wf-dialog）：fixed 铺满视口，
   遮罩盖住页级 composer 与导航（原先 absolute 只盖住 .chat 一块） */
.overlay {
  position: fixed; inset: 0;
  /* 让位吸顶公告横幅（2026-11-05 UX 审计，同 V2NotifCenter 的 --nc-panel-top 先例）：
     .anb sticky z-index:200 > 本浮层 z-index:60，横幅展示期会盖住浮层头部与关闭键
     （移动端横幅实测高 107px）。top 由 syncOverlayTop 按横幅实测底边写入；无横幅回落 0。 */
  top: var(--gc-overlay-top, 0);
  display: grid; place-items: center;
  padding: 24px;
  /* 遮罩跟随主题：原先写死浅色 rgba(244,247,252,.55)，深色下是一层白纱（2026-09-24 反馈） */
  background: color-mix(in srgb, var(--canvas) 62%, transparent);
  /* 批次 D（2026-10-02）：backdrop-filter: blur(1px) 已删。
     1px 模糊在任何设备上都读不出来，只是白白多一次全屏合成；
     遮罩靠 62% 的 canvas 混色表达「压暗隔断」，足够。 */
  z-index: 60;
  animation: v2-fade-in var(--mk-dur-fast) var(--mk-ease-out);
}
/* dialog 三段：head（可关） / body（滚动） / foot（贴底不随内容滚） */
.proposal__head {
  flex: none;
  display: flex; align-items: flex-start; justify-content: space-between; gap: var(--wf-space-3);
  padding: 24px 28px 0;
}
.proposal__head-text { display: grid; gap: 6px; min-width: 0; }
/* 关闭 ×（原型 .wf-dialog__x）：36px 而非原型 32px —— 本仓触屏门禁「任何可点元素 ≥36px」 */
.proposal__x {
  flex: none; width: 36px; height: 36px;
  border: 0; border-radius: var(--mk-radius-md); /* 圆角阶梯：控件 */
  background: color-mix(in srgb, var(--ink) 8%, var(--surface));
  color: var(--muted);
  font: inherit; font-size: calc(17px * var(--mk-fs-scale)); line-height: 1;
  cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease, transform var(--mk-dur-fast) var(--mk-ease-out);
}
.proposal__x:hover { color: var(--ink); background: color-mix(in srgb, var(--ink) 12%, var(--surface)); }
.proposal__x:active:not(:disabled) { transform: scale(0.98); }
/* done/generating 态无 head 段：× 钉在卡片右上角，给触屏一个显式关闭出口（此前仅 Esc） */
.proposal__x--corner { position: absolute; top: 12px; right: 12px; }
.proposal__body {
  flex: 1 1 auto; min-height: 0;
  overflow-y: auto;
  padding: 18px 28px 4px;
  display: grid; gap: var(--wf-space-4); align-content: start;
}
.proposal__foot {
  flex: none;
  position: sticky; bottom: 0; z-index: 1;
  display: flex; align-items: center; justify-content: flex-end; gap: 10px;
  padding: 14px 28px 20px;
  background: var(--surface);
  border-top: 1px solid var(--line);
}
/* 底部双钮收形（2026-11-05 用户裁定）：15px 字 + 13px 竖内衬 + 16px 圆角在 40px 高度上
   读作两颗胖胶囊。改成 40px 定高 + 8px 同心圆角 + 左 1 : 右 2（次按钮「继续微调方向」是
   退路、主按钮「确认，生成我的路径」是终局，宽度比例应写进版式而不是靠字数自然形成）。
   加 .v2-page 前缀：与 v2.css 的 `.v2-page .btn-primary`（0,2,0）同权重时只靠加载顺序，
   那是上一版「页面副本赢全局」的同一类坑——这里提到 (0,3,0)，谁后加载都不影响结果。 */
.v2-page .proposal__foot .btn-ghost,
.v2-page .proposal__foot .btn-primary {
  flex: 1 1 0; min-height: 40px; padding: 0 12px;
  justify-content: center;
  border-radius: var(--mk-radius-md);
  font-size: calc(14px * var(--mk-fs-scale));
}
/* 主按钮吃左 1 : 右 2（终局动作比退路宽），次按钮只按内容宽 */
.v2-page .proposal__foot .btn-primary { flex: 2 1 0; }
/* 确认面板已抽到 GoalProposalPanel（自带外卡）；生成中 / 终局状态仍在本页，
   这里补回原 `.proposal` 的外卡材质，避免只剩内容没有卡片。 */
.proposal--center {
  position: relative;
  display: grid;
  justify-items: center;
  text-align: center;
  gap: var(--wf-space-3);
  width: min(620px, 100%);
  max-height: 100%;
  padding: 34px 28px;
  overflow-y: auto;
  background: var(--surface);
  border: 1px solid color-mix(in srgb, var(--blue) 22%, transparent);
  border-radius: var(--mk-radius-xl);
  box-shadow: var(--mk-shadow-pop);
  animation: v2-modal-in var(--mk-dur) var(--mk-ease-out);
}
/* 卡片内嵌按钮（2026-11-06 审计 §1 同心圆角）：外卡 16/12 圆角里不再塞全圆胶囊，
   改 8px 控件圆角；高度保 34（审计档 30~34 的上限）——它落在 .proposal--center
   卡片里、窄屏生成态也可见，不去碰 36 触控档（本钮不出现在移动端门禁量测的入口态） */
.proposal__stop {
  display: inline-flex; align-items: center; gap: 6px;
  min-height: 34px; padding: 0 14px;
  font: inherit; font-size: calc(12px * var(--mk-fs-scale)); font-weight: 700;
  color: var(--blue-deep);
  background: color-mix(in srgb, var(--blue) 8%, transparent);
  border: 1px solid color-mix(in srgb, var(--blue) 30%, transparent);
  border-radius: var(--mk-radius-md);
  cursor: pointer;
  transition: background 0.15s ease, transform var(--mk-dur-fast) var(--mk-ease-out);
}
.proposal__stop:hover { background: color-mix(in srgb, var(--blue) 14%, transparent); }
.proposal__stop:active:not(:disabled) { transform: scale(0.98); }
.proposal__eyebrow { display: block; font-size: calc(12px * var(--mk-fs-scale)); font-weight: 800; letter-spacing: .07em; color: var(--blue-deep); }
.proposal__title { margin: 0; font-size: calc(18px * var(--mk-fs-scale)); letter-spacing: -0.01em; }
.proposal__generating-note { margin: 0; font-size: calc(13px * var(--mk-fs-scale)); color: var(--muted); line-height: 1.7; max-width: 44em; }
.proposal__rows { display: grid; gap: 10px; width: 100%; }
.proposal__row {
  display: grid; gap: var(--wf-space-1);
  padding: 12px 14px;
  border-radius: var(--mk-radius-lg);
  /* 原型 .wf-proposal__row：软底无边（去掉原硬编码 #e8eefb 边框） */
  background: color-mix(in srgb, var(--surface) 92%, var(--ink));
  text-align: left;
}
.proposal__row span { font-size: calc(12px * var(--mk-fs-scale)); color: var(--faint); }
.proposal__row p { margin: 0; font-size: calc(13.5px * var(--mk-fs-scale)); line-height: 1.6; color: var(--ink); }
.proposal__stages { display: grid; gap: 10px; width: 100%; text-align: left; }
.proposal__stages-label { font-size: calc(12px * var(--mk-fs-scale)); font-weight: 800; color: var(--muted); }
/* 路径大纲：原型 .wf-pstages —— 纵向列表行（24px 序号 + 标题），非四列网格 */
.proposal__stages ol {
  list-style: none; margin: 0; padding: 0;
  display: grid; gap: var(--wf-space-2);
}
.pstep {
  display: grid; grid-template-columns: 24px 1fr; gap: 10px; align-items: start;
  padding: 11px 13px;
  border: 1px solid var(--line);
  border-radius: var(--mk-radius-lg); /* 圆角阶梯：面板 */
  background: var(--surface);
}
.pstep i {
  width: 24px; height: 24px; border-radius: var(--mk-radius-md);
  background: color-mix(in srgb, var(--blue) 10%, transparent);
  color: var(--blue-deep);
  font-size: calc(12px * var(--mk-fs-scale)); font-weight: 800; font-style: normal;
  display: grid; place-items: center;
}
/* 阶段行两档字重（2026-11-05 用户裁定）：整句 700 的长描述读起来糊且笨重，
   改成「短标签重 + 描述常规」——strong 是冒号前的标签，其余是描述 */
.pstep > div { font-size: calc(13.5px * var(--mk-fs-scale)); line-height: 1.5; color: color-mix(in srgb, var(--ink) 84%, transparent); }
.pstep strong { font-weight: 700; color: var(--ink); }
.proposal__actions { display: flex; align-items: center; gap: var(--wf-space-3); flex-wrap: wrap; }
.proposal__actions--center { justify-content: center; }
/* 完成态动作行：主按钮吃剩余宽（flex-basis auto），次按钮按内容宽——原等分
   （flex:1 1 0）把「查看我的路径」压到 99px 折成「查看我的路/径」两行（双机实测），
   主 CTA 折词是可避免副作用。nowrap 保证 6 字标签永不折行；空间不足时 flex-wrap
   让次按钮落到第二行，不裁字。 */
.v2-page .proposal__actions--center .btn-primary {
  flex: 1 1 auto; justify-content: center;
  min-width: fit-content;
  white-space: nowrap;
}
.v2-page .proposal__actions--center .btn-ghost { flex: 0 0 auto; justify-content: center; }
/* 完成态动作行（2026-11-06 走查 图1）：35/65 两栏、等高 40 + 8px 同心圆角。
   主次只由宽度表达——此前主钮吃 --lg 档（13/26 内衬 + 15px 字 ≈52px）、次钮 32px 基座，
   两颗并排一高一矮，读作「排版错位」而不是「主次」。 */
.proposal__final {
  display: grid; grid-template-columns: 35fr 65fr; gap: 10px;
  width: 100%;
}
.v2-page .proposal__final .btn-primary,
.v2-page .proposal__final .btn-ghost {
  width: 100%; height: 40px; min-height: 40px; padding: 0 12px;
  display: inline-flex; align-items: center; justify-content: center;
  border-radius: var(--mk-radius-md);
  font-size: calc(13px * var(--mk-fs-scale)); font-weight: 700;
  white-space: nowrap;
}
/* 主/次按钮基座不再在本页复制（2026-11-06 UI 排查 §1）：v2.css 的
   .v2-page .btn-primary / .btn-ghost 已是单源（32px / 0 14px / --mk-radius-md / 13px）。
   本页只留「大幅 CTA」这一档——--lg 不吃紧凑档，全局给它 height:auto + 16px 圆角，
   竖内衬与字号由这里给；加 .v2-page 前缀是为了稳定压过全局同名规则，而不是靠加载顺序。 */
.v2-page .btn-primary--lg { padding: 13px 26px; font-size: calc(15px * var(--mk-fs-scale)); }
/* 原型 .wf-proposal__note：竖排四号字说明，不是「两端对齐的一行」 */
.proposal__note {
  display: grid; gap: var(--wf-space-1);
  font-size: calc(12px * var(--mk-fs-scale)); line-height: 1.6; color: var(--faint);
}
.proposal__note :deep(.ai-note) {
  font-size: calc(12px * var(--mk-fs-scale)); line-height: 1.5;
}
/* 浮层内补充表单已退役（2026-11-05 用户裁定：补充改道聊天界面） */

/* 生成中 */
.spinner {
  width: 44px; height: 44px; border-radius: 50%;
  border: 4px solid color-mix(in srgb, var(--blue) 15%, transparent);
  border-top-color: var(--blue);
  animation: spin 0.9s linear infinite;
}
@keyframes spin { to { transform: rotate(360deg); } }
.skeleton { display: grid; gap: var(--wf-space-2); width: 100%; }
.skeleton i {
  height: 12px; border-radius: var(--mk-radius-sm);
  /* 骨架 shimmer：规范的豁免渐变（加载动效）；底色走令牌派生 */
  background: linear-gradient(90deg, var(--mk-surface-2) 25%, var(--surface) 50%, var(--mk-surface-2) 75%);
  background-size: 200% 100%;
  animation: shimmer 1.4s ease infinite;
}
@keyframes shimmer { 0% { background-position: 200% 0; } 100% { background-position: -200% 0; } }

/* 成功 */
.done-ring {
  width: 52px; height: 52px; border-radius: 50%;
  background: var(--wf-color-success-bg);
  color: var(--green);
  display: grid; place-items: center;
  box-shadow: 0 0 0 8px color-mix(in srgb, var(--wf-color-success) 7%, transparent);
}
@media (prefers-reduced-motion: no-preference) {
  .done-ring { animation: done-ring-in var(--mk-dur) var(--mk-ease-out) both; }
}
@keyframes done-ring-in {
  from { opacity: 0; transform: scale(0.92); }
  to { opacity: 1; transform: scale(1); }
}
/* 硬阻断终局：非失败也非成功，中性琥珀提示（令牌派生，随主题翻转） */
.done-ring--blocked {
  background: color-mix(in srgb, var(--amber) 12%, transparent);
  color: var(--amber);
  box-shadow: 0 0 0 8px color-mix(in srgb, var(--amber) 6%, transparent);
}

/* ---------- 响应式 ---------- */
@media (max-width: 1100px) {
  /* 移动端保留顶部导航：与其余页面一致的 logo+铃铛+头像（CTA 已在 V2Nav ≤900 隐藏），
     底部 tabs 同时保留。本页 .goal 锁 100dvh，头部 56px 入流后由 main flex:1 自动让位。 */
  /* 锁定视口高度：会话态整页不滚动，chat 内部滚动、composer 吸底在底部导航之上。
     flex-grow:0 显式置零（.v2-page 全局 flex:1 会把 height:100dvh 拉伸到内容高度）。
     v2.css 全局 .v2-page { padding-bottom:72px } 为底部导航让位，此处保留。
     入口态同桌面档一并不锁：那一页有页脚，锁高会把页脚裁掉。 */
  .goal:not(.goal--entry) { height: calc((var(--vvh, 100dvh) - var(--wf-anb-h, 0px)) / var(--vp-zoom, 1)); min-height: 0; flex: 0 0 auto; overflow: hidden; }
  .work {
    grid-template-columns: 1fr;
    /* 信息面板在移动端改绝对定位（零占位锚点），chat 独占整行撑满 */
    grid-template-rows: minmax(0, 1fr);
    /* 上内边距 8→4（2026-11-05 屏效比）：导航栏与步骤条带之间不再多留一道缝 */
    padding: 4px 10px;
    gap: var(--wf-space-2);
    overflow: hidden;
    min-height: 0;
  }
  /* 目标信息：不再占一整行（原 43px 横条 + 8px gap），触发按钮挪到 chat 头部行的右上角
     （该行移动端只剩阶段导航，右侧是空的）。aside 绝对定位成「零占位锚点」：
     盒子与 .chat__head 同一水平带（等高即中线重合，高度随 .panel__head 的 min-height 走，
     不写死），悬浮层从它的下沿展开。
     空白区 pointer-events:none，否则会盖住下面阶段导航的点击。
     展开态原先是流内限高 45dvh，380px 面板把 chat 压到 311px、消息区只剩 160px。 */
  .panel {
    position: absolute;
    /* 与 chat 同框：top/left/right 就是 .work 的内边距（4/10/10）。
       头部带高度**不能写死**：.chat__head = 上下 padding 6 + .stage-nav__item
       min-height 40 = 52px。此前写死 47（早于「阶段导航抬到 40px 触控下限」那次改动），
       两条带各自 align-items:center → 药丸中心实测 96.2、阶段导航中心 102.7，
       药丸比它该在的那一行高 6.5px，看起来是「浮」在阶段导航上方的孤立小卡。
       改成与 .chat__head 同一条上下 padding（6），两条带的中线自动重合。 */
    top: 4px; left: 10px; right: 10px;
    height: auto;
    display: flex; flex-direction: row; align-items: center; justify-content: flex-end;
    /* 与 .chat__head 同一条上下 padding（6）。配合下方 .panel__head 的 min-height 40
       （= .stage-nav__item 的 min-height），两条带的高度都是 6+40+6=52，
       align-items:center 后药丸中心与阶段导航中心严格重合。 */
    padding: 6px 0;
    border: 0;
    background: none;
    /* 桌面档给 .panel 上了 shadow-sm（对齐原型 .wf-goalinfo）：移动端这里是零占位锚点带，
       不能带投影，否则透明带上浮出一块方影 */
    box-shadow: none;
    max-height: none;
    overflow: visible;
    z-index: 25;
    pointer-events: none;
  }
  /* 小按钮：触发入口就是这一颗药丸，空带不挡事件（下方阶段导航要能点） */
  .panel__head {
    position: relative;
    pointer-events: auto;
    display: inline-flex; align-items: center; gap: 5px;
    margin-right: 16px;
    padding: 7px 10px;
    /* EG20（2026-10-05 复测）：触屏下该药丸实测 81×34，低于 36px 触控下限 → 抬到 38。
       2026-10-07：再抬到 40，与 .stage-nav__item 的 min-height 严格同高 —— 两条头部带
       （.chat__head / .panel 锚点带）同 padding + 同子高，药丸中线才与阶段导航重合。
       2026-11-05 去肥胖化：触控下限 36 是硬门槛（mobile:spec lt36:0），高度不能再压，
       改从「体重」下手——全圆胶囊 → 8px 小圆角、描边撤销只留 6% 底色，视觉不再比文字壮。 */
    min-height: 36px;
    border: 0;
    border-radius: var(--mk-radius-md);
    background: color-mix(in srgb, var(--surface) 88%, transparent);
    color: var(--muted);
    font-size: calc(12px * var(--mk-fs-scale));
    transition: background var(--mk-dur-fast) var(--mk-ease-out), color var(--mk-dur-fast) var(--mk-ease-out), transform var(--mk-dur-fast) var(--mk-ease-out);
  }
  .panel__head:active { transform: scale(0.98); }
  .panel__head strong { font-size: calc(12px * var(--mk-fs-scale)); }
  /* 展开箭头是 9px 的字形「▸」，12px 字号下渲染成一个几乎认不出的小点
     （2026-10-07 放大核对：它和「息」字之间还隔着 5px，读起来像个孤立标点）。
     抬到 13px，让「目标 ▸」读成一个整体（2026-11-05 窄屏标签已收「目标信息」→「目标」）。 */
  .panel__caret { display: inline; font-size: calc(13px * var(--mk-fs-scale)); }
  /* 计数角标：绝对定位不吃宽度（右上角那一条带要和阶段导航挤在同一行），
     「已收集」三字省掉只留「3 / 7」。
     2026-10-07 收形：原来是实心蓝底白字（--blue + --text-on-primary），在 40px 白药丸的
     右上角读作一块「压上去的蓝色补丁」——它和药丸描边互相切角，比药丸本身还抢眼，
     而它承载的只是一个次要计数。改成柔和的蓝底蓝字，并加一圈 surface 描边（用
     box-shadow 而非 border，不占布局尺寸），让角标与药丸之间有一道干净的呼吸缝。 */
  /* 计数分子与分母必须同时可见：只留「/7」会让「已了解」读成一句没有主语的残句
     （2026-12-11 C 端移动走查）。药丸已在右上角独立成行，放得下 3/7。 */
  /* 「已了解 3/7 ▸」（2026-11-05 极简进度条 / 2026-12-05 C 端文案）：
     窄屏只留「已了解」三字（桌面是「已了解的情况」）；
     三字与阶段导航共享一行，仍留得下计数。 */
  .panel__head-ext { display: none; }
  .panel__count {
    position: static;
    min-width: 0; padding: 0;
    background: none; box-shadow: none;
    border-radius: 0;
    color: var(--muted);
    font-size: calc(12px * var(--mk-fs-scale)); font-weight: 700; line-height: 16px;
    text-align: left;
  }
  .panel--collapsed .panel__body { display: none; }
  .panel:not(.panel--collapsed) .panel__body {
    position: absolute;
    top: calc(100% + 6px);
    left: 16px; right: 16px;
    z-index: 26;
    /* 高度上限：60% → 70% 视口（2026-11-05 用户裁定「一屏装下」），下沿改成
       「留出 composer + 底部导航 ≈ 240px」的硬约束——短屏（320×568）靠这一项兜住，
       长屏则真的能把 7 项清单一次排完。内容仍超高时由内层 .panel__scroll 滚动 */
    max-height: min(calc(70dvh / var(--vp-zoom, 1)), calc((100dvh - 240px) / var(--vp-zoom, 1)));
    /* 壳层只裁不滚（overflow hidden）：滚动在内层 .panel__scroll，底缘渐隐才有作用对象 */
    overflow: hidden;
    display: flex; flex-direction: column;
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: var(--mk-radius-modal);
    box-shadow: var(--mk-shadow-modal); /* 模态档 */
  }
  .panel:not(.panel--collapsed) .panel__scroll {
    /* 底衬 28（2026-11-05）：滚到底时最后一行完整停在渐隐带上方 */
    padding: 12px 12px 28px;
    flex: 1 1 auto;
    overflow-y: auto;
    overscroll-behavior: contain;
    scrollbar-width: none;
    /* 底缘渐隐（2026-11-05 用户指出「下边没有了」）：内容被滚动视口硬切在底边读作破版。
       mask 只罩内容层（.panel__scroll），壳的描边/圆角/投影不动；
       与 MkGraphExplorer 轨条两端渐隐同一写法 */
    mask-image: linear-gradient(to bottom, black calc(100% - 26px), transparent 100%);
    -webkit-mask-image: linear-gradient(to bottom, black calc(100% - 26px), transparent 100%);
  }
  .panel:not(.panel--collapsed) .panel__scroll::-webkit-scrollbar { display: none; }
  /* 开始新规划钉在面板底部（滚动层之外，2026-11-05 二次反馈）：之前它在滚动层末尾，
     静止时整颗溶进底缘渐隐带里，用户以为按钮没了。钉死后永远完整可见，
     滚动层里只剩清单，配合渐隐带也不会再出现半颗按钮 */
  .panel__clear {
    display: block;
    flex: none;
    width: 100%;
    min-height: 36px;
    padding: 6px 12px 10px;
    border: 0;
    background: none;
    color: var(--muted);
    font: inherit;
    font-size: calc(13px * var(--mk-fs-scale));
    font-weight: 600;
    cursor: pointer;
    text-align: center;
  }
  .panel__clear:hover { color: var(--red-ink); }
  /* 面板遮罩（2026-11-05 用户裁定 / 2026-11-06 审计 §4）：浮层直接盖在聊天字上、右缘还露
     半截气泡，压暗一层后面板才是唯一焦点；z-index 取 21（> 步条带 6 / 消息流，< 面板 26），
     点击即收起（悬浮层点外部关闭是默认心智，不需要再找 ▾）。
     pointer-events:auto 不能省：.panel 锚点带整体是 pointer-events:none（否则空带会挡住
     下方阶段导航），子元素不单独声明就收不到点击——此前的「点遮罩收起」实际是哑的。
     底色走 --wf-overlay（tokens.css 定义的模态压暗档，亮 rgba(15,23,42,.45) / 暗
     rgba(3,7,14,.62)），与 .mk-drawer__mask / .sheet-mask / 同页 .overlay 同一族：
     原先取 --ink 混色，而 --ink 在暗色档是近白（--wf-text-primary #efeff0），
     深色下把整个视口刷成 58% 白纱，与「压暗一层」的注释正好相反（2026-11-06 复核）。 */
  .panel__mask {
    position: fixed; inset: 0; z-index: 21;
    pointer-events: auto;
    background: var(--wf-overlay);
  }
  @media (prefers-reduced-motion: no-preference) {
    .panel__mask { animation: panel-mask-in 0.16s ease-out both; }
    .panel:not(.panel--collapsed) .panel__body { animation: panel-drop-in var(--mk-dur) var(--mk-ease-out) both; }
  }
  @keyframes panel-mask-in { from { opacity: 0; } to { opacity: 1; } }
  @keyframes panel-drop-in {
    from { opacity: 0; transform: translateY(-6px); }
    to { opacity: 1; transform: none; }
  }
  /* 面板紧凑化（.field 已是圆角浅灰块）：块内边距 10→7、gap 9→8、值 13→12.5；
     待补充已收拢为底部两列小标签（todo__tags），行内并排判例随之退役 */
  .field { padding: 7px 10px; grid-template-columns: 16px 1fr; gap: var(--wf-space-2); }
  .field__value { margin-top: 2px; font-size: calc(12.5px * var(--mk-fs-scale)); }
  .todo__tags { gap: 6px; }
  .todo__tag { padding: 6px 8px; }
  .panel__bar { height: 5px; }
  /* 移动端信息清单默认折叠：头部横条可点，收起时隐藏进度条/清单/提示 */
  .panel__head { cursor: pointer; }
  .panel__caret { display: inline; }
  .panel--collapsed .panel__body { display: none; }
  /* chat 撑满第二行：内部滚动、composer 吸底 */
  .chat { min-height: 0; height: 100%; }
  /* overscroll-behavior:contain 隔断滚动链——列表滚到边缘时不再触发整页橡皮筋
     （本页 height:100dvh 不随文档滚动，iOS 上链式滚动会把底部导航一起拽动）。
     padding 16/20→10/16、消息间距 18→16（2026-11-05 屏效比）：对话区首屏多装半轮问答 */
  .chat__scroll { min-height: 0; overscroll-behavior: contain; padding: 16px 16px 16px; gap: var(--wf-space-4); }
  /* 移动档输入坞更矮（under-hint 隐藏、控件 36），浮标随之上移；触控抬到 44 */
  .chat__jump { bottom: 84px; min-height: 44px; }
  /* AI 头像左列撤除（2026-11-05 屏效比）：30px 圆 + 10px gap 把整段回复推开 40px 宽，
     同样字数多折 2~3 行；品牌已由顶栏承载，气泡不再需要逐条自报家门 */
  .msg--ai { max-width: 100%; }
  /* AI 回复占满对话列宽（2026-11-05 屏效比第 2 刀）：内容自然宽会在右侧留出空白带，
     flex:1 让卡片与步条带/输入框同缘（≈屏宽 92%），长文再省 1~2 行 */
  .msg--ai .msg__content { flex: 1; }
  /* 横滑判例退役（2026-11-06 走查）：第 3 项截断成「说不…」等于废掉一个选项，
     鼠标也没法左右滚；快选回归自适应折行（基础档 flex-wrap: wrap），配合
     「单条 ≤8 字」的文案口径，三个短签一行排得下 */
  /* 贴底判例退役（2026-11-06 走查）：消息少时首项吃 auto 空间，步骤条与首条消息之间
     撑出 ~100px 空洞（暗色下是「大黑洞」）；消息流回归从顶部生长（桌面同款） */
  .msg { max-width: 96%; }
  /* 编辑按钮触屏即 40×40 本体（EG20 复验收口，见 (hover: none) 块），不再用 ::before 扩热区 */
  /* 旧「hint 行 dock 缝」整套退役（2026-11-06）：主输入区的元数据行已并入 PC 档
     .chat__under-hint；触屏无快捷键提示，≥3500 的字数计数在手机上属极端边缘，
     不再为其保留绝对定位缝。脱壳判例保留：胶囊直接浮在画布上 */
  /* 脱壳（2026-11-05 屏效比第 4 刀）：基础档的 border-top + 96% surface 背景在移动端
     是输入框外多套的一层矩形（暗色下色差尤其明显）——撤掉，胶囊直接浮在画布上；
     上下内边距收到 4/8（基础档的 safe-area padding-bottom 被本简写整体覆盖，
     移动端底部有 tab 栏接管该区域，不留双份空缝） */
  .chat__dock > .composer {
    padding: 4px 16px 8px;
    border-top: 0;
    background: transparent;
  }
  /* iOS Safari 聚焦 <16px 的输入框会触发视口自动放大，打完字还要 pinch 收回——
     textarea 必须留 16px；想让空态看着轻一点只能压 placeholder（占位符字号不影响聚焦判定）。
     盒内继续收紧：外内边距左 12→8、gap 10→8、textarea 上下 10→8、发送键 40→36，盒高 62→54。
     左右内边距都收到 6：回形针/发送键的图标视觉内缩 ≈14.5 / 16.5px，两侧基本对称且贴边。
     回形针不再写 margin-top：按钮与内容区等高时 flex-start 的中心本就落在首行中线上。 */
  .composer__box { padding: 6px; gap: var(--wf-space-2); }
  .composer__textarea { font-size: calc(16px * var(--mk-fs-scale)); padding: 8px 0; }
  .composer__textarea::placeholder { font-size: calc(15px * var(--mk-fs-scale)); }
  .composer__attach svg { width: 14px; height: 14px; }
  .composer__send { width: 44px; height: 44px; }
  .composer__send:not(.composer__send--stop) svg { width: 15px; height: 15px; }
  /* 入口态纯图标入口补文字与 44 触控高：回形针和「换一批」不再靠猜。 */
  .entry .composer--entry .composer__attach {
    width: auto;
    min-width: 44px;
    padding: 0 9px;
    gap: 4px;
  }
  .entry .composer--entry .composer__attach-label { display: inline; }
  /* 灵感胶囊 36 → 44（HIG 触控下限）；「换一批」同时显示文字。 */
  .scene-card { height: 44px; padding: 0 14px; }
  .cards-nav__btn {
    width: auto;
    min-width: 44px;
    height: 44px;
    padding: 0 10px;
    gap: 5px;
    font-size: calc(12px * var(--mk-fs-scale));
  }
  .cards-nav__label { display: inline; }
  /* 会话态底条比入口态更紧凑：入口态是首屏 hero 输入，保留 44 触控档（它也是 mobile:spec
     的量测态，改动会动到门禁口径）；会话态是常驻底条，控件收到 36 后输入盒由 61 收到 ≈49，
     盒子贴着单行文字，不再被回形针撑出一圈死白，红色停止键也不再是整条最重的一块。 */
  .chat__dock > .composer .composer__box { min-height: 48px; }
  .chat__dock > .composer .composer__attach { width: 36px; height: 36px; }
  .chat__dock > .composer .composer__send { width: 36px; height: 36px; }
  /* 会话底条保持 36 的视觉盒（输入盒才收得住），热区外扩到 44：
     回形针/发送是常驻高频入口，不能因为是图标就低于触控下限。 */
  .chat__dock > .composer .composer__attach,
  .chat__dock > .composer .composer__send { position: relative; }
  .chat__dock > .composer .composer__attach::before,
  .chat__dock > .composer .composer__send::before {
    content: '';
    position: absolute;
    inset: -4px;
  }
  .chat__dock > .composer .composer__textarea { padding: 6px 0; }
  /* 图标随按钮同档放大到 16：14px 图标落在 36 的键里会显得更小、与发送键不同权重 */
  .chat__dock > .composer .composer__attach svg,
  .chat__dock > .composer .composer__send:not(.composer__send--stop) svg { width: 16px; height: 16px; }
  /* 方案确认卡（三段 head/body/foot，body 内部滚动、foot 已贴底固定）：
     窄屏收紧三段内边距（24/28 在 320 下只剩 250px 内容宽）。
     旧的 `.proposal { padding }` + `.proposal__actions { position:sticky }` 补丁已废——
     内边距归各段自己持有，「确认，生成我的路径」由 foot 常驻贴底，不再会沉到可视区外。 */
  .overlay { padding: 12px; }
  .proposal__head { padding: 18px 16px 0; }
  .proposal__body { padding: 14px 16px 0; }
  .proposal__foot { padding: 12px 16px 16px; }
  .entry__hero { align-items: stretch; flex-direction: column; }
  .resume { width: 100%; justify-content: flex-start; }
  /* 整行铺满后「继续 ›」原本紧跟两行正文、悬在正文中线高度上，读起来像个孤立标签；
     推到行尾后成为标准的「列表行 + 行尾动作」。 */
  .resume__go { margin-left: auto; }
  /* 灵感胶囊在窄屏自然换行（.entry__cards 是 flex + wrap）。手机档把「试试这些」标签
     顶到自己一行：与胶囊同处一行时它会占掉首个位置，3 枚胶囊被挤成「1+2」，
     行尾的「换一批」还会单独掉到第三行。
     2026-12-11 C 端移动走查：换一批补文字后更宽，第三颗胶囊和它同排时会被推离中轴
     （与前两颗不在一条竖线）。手机档改成单列网格，标签、三颗胶囊、换一批各自居中。 */
  @media (max-width: 640px) {
    .entry__cards {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      justify-items: center;
      row-gap: 8px;
    }
    .entry__cards-title { flex-basis: 100%; text-align: center; }
    .cards-nav__btn { justify-self: center; }
  }
  /* 初始态窄屏：基线 justify-content:center 会留下上下两块对称死白——旧结构
     （标题左对齐 + 单行输入）内容本来就矮，靠 space-evenly 才把两块留白摊开。
     2026-11-07 重排后内容变成「居中标题 → 大输入卡 → 胶囊」的紧凑单列，space-evenly
     反而把输入框与胶囊顶到视口两端（用户走查 图2：中间断开 ~180px 大白洞）。
     回到 center：整块居中、内部间距就是各处声明的固定值（标题→输入 28、输入→胶囊 20）。 */
  .entry { padding: 28px 16px; justify-content: center; }
  /* 阶段导航在窄屏收紧，给右上角的目标信息按钮腾位置（390 下两者刚好共处一行，
     合计 ~325px ≤ 头部带内容宽 336px） */
  .stage-nav { gap: 2px; }
  /* 40→36（2026-11-05 去肥胖化）：36 是 mobile:spec 的硬触控下沿，顶栏得以收 4px；
     与 .panel__head 同高（pill-align 门禁等式）；左右 padding 去掉（无胶囊底） */
  .stage-nav__item { padding: 4px 2px; font-size: calc(12px * var(--mk-fs-scale)); gap: var(--wf-space-1); min-height: 36px; }
  /* 窄屏「查看方案」与阶段导航同抬到 36（触控下沿 + 头部带等高，2026-11-06 复核）：
     基础档两者都是 30，这里必须同步改，否则按钮一出现仍会把这一条顶高 6px */
  .chat__show-proposal { min-height: 36px; }
  /* ≤360：非当前阶段只留序号（那三个字的宽度换 4 字标签+计数角标的位置） */
  @media (max-width: 360px) {
    .stage-nav__item:not(.stage-nav__item--current) { font-size: 0; gap: 0; padding: 4px 3px; }
    .stage-nav__item i { font-size: calc(12px * var(--mk-fs-scale)); }
    /* AI 声明（226px）已占满对齐后的列宽（390 实测 hint 内容 283.5px），
       ≤335 时「计数 + 声明」放不进输入框那条列宽，会向左溢出压到 composer 内边距上。
       字号不能再降（mobile:spec 的 fonts 门禁），故此处让位的是计数——
       textarea 有 maxlength 强约束，超限本身不可能发生，计数只是提示。 */
    .composer__count { display: none; }
    /* 320 档输入框只剩 ~143px：终态占位「路径已创建；去「学习路径」继续」14 字折成两行，
       而锁定态输入框只有一行高（36px），第二行被裁掉。锁定态放到两行（2×24 行高 + 上下 6 内边距），
       文案完整可见。 */
    .composer__textarea--terminal { min-height: 60px; }
  }
  .chat__clear { display: none; }
  /* 开始新规划移动端入口的样式在上方 .panel:not(--collapsed) 区块（钉在面板底部，
     2026-11-05 从滚动层挪出）；此处不再重复声明 */

  /* ===== 移动端密度（2026-09-24，2026-09-30 随原型对齐更新）=====
     判据：页面主容器左右 14px、卡片内边距 12–16、hero/h1 22px、区块标题 15–17px。
     实测 390 下：.chat__scroll 左右各 14px（同页 .work 已收到 8/10px）、登录门 48×32 +
     h1 26px；hero h1 与方案标题随桌面档（clamp 下限 22 / 18px），不再单独压字号。
     这几块只在对应状态下出现（登录门＝未登录、会话面板＝会话中），
     登录态巡检量不到，按基线推导。
     刻意不动的：.stage-nav__item(11.5px) 与 .panel__caret(9px)——前者与右上角目标信息
     按钮共享一行、注释里记着 390 下只有 11px 余量，后者是纯装饰字形。
     （2026-09-27 死 CSS 清理：.nav 及 .nav__ 系列、.live-badge、.proposal__skip、
     .peerdock 暗色档均已移除——模板早已不渲染这些类。.replies 当时被误列入：
     2026-09-30 快捷补充面板改名 .replies 后重新启用，移动端 margin-left 归零规则仍在。） */
  /* 底衬 14 → 40（2026-11-05）：本条整条覆盖上面的 padding，底部必须显式带上渐变让位值 */
  .chat__scroll { padding: 14px 14px 16px; }
  .login-gate { padding: 28px 20px; border-radius: var(--mk-radius-modal); }
  .login-gate h1 { font-size: calc(18px * var(--mk-fs-scale)); }
}
</style>

<style scoped>
/* logo 头像 */
</style>

<style scoped>
.login-gate__logo {
  width: 56px;
  height: 56px;
  object-fit: contain;
  border-radius: var(--mk-radius-modal);
  box-shadow: var(--mk-shadow-pop); /* 弹层档 */
}
</style>

<style scoped>
/* 暗色模式适配（scoped 确保优先级与组件样式一致） */
/* AI 气泡：暗色档用 --bubble-ai-bg（半透明深底）。只限 .msg--ai ——
   用户气泡已是 var(--blue)→var(--blue-deep) 渐变（令牌暗色自适配），
   整类覆写会把蓝渐变压回灰底（2026-09-30 对齐原型时改为白/蓝双态气泡）。 */
[data-theme='dark'] .msg--ai .msg__bubble {
  background: var(--bubble-ai-bg);
  color: var(--ink);
}
[data-theme='dark'] .msg--ai .msg__bubble b,
[data-theme='dark'] .msg--ai .msg__bubble strong {
  color: var(--blue-deep);
}
/* .proposal__row / .pstep 暗色档（2026-09-30）：底色已改令牌派生
   （surface 92%+ink、var(--surface)），--mk-surface/--mk-ink 暗色自动翻转，
   原「白 3% 覆写」与逐主题字面量已冗余，随死 CSS 一并移除。 */
/* 暗色适配（scoped 确保优先级与组件样式一致）
   底色/描边/阴影已全部令牌化（--surface/--line/--bubble-ai-bg/--mk-shadow-* 与
   color-mix(--ink/--amber/--blue) 派生），随 [data-theme='dark'] 自动翻转——
   原逐条暗色字面量覆写（rgba 纯黑/纯白影、琥珀底、shimmer 白纱）整块退役。 */

/* 初始态内容列的中间档（2026-11-09 全站巡检 准则1 + DPI 缩放专项）
   问题：.entry__hero / .entry__cards / .entry .composer--entry 三处都钉 640，而 .entry 容器
   在 1024–1679 是 1080；实测 1280 下容器 1080、内容仅 640（两侧各空 220），1366/1536 同样
   空 220/360，属「单列拉面条 + 中间空洞」。v2.css 的 960 拓宽只在 ≥1680 生效，中间整段是空档。
   修法：紧接本块给出连续档 clamp(640px, 62vw, 960px)——1280 → 794、1366 → 847、1536 → 952、
   1680 起由 v2.css 的 960 接管（上下档衔接，不出现跳变）。对话态 .work 的双栏口径不受影响。 */
@media (min-width: 1024px) and (max-width: 1679.98px) {
  .entry__hero,
  .entry__cards,
  .entry > .resume,
  .entry > .errorbar,
  .entry .composer--entry,
  .entry .recent,
  .entry__hero p { max-width: clamp(640px, 62vw, 960px); }
  .entry .composer--entry .composer__box,
  .entry .composer--entry .composer__hint { max-width: none; }
}

/* 桌面阅读宽度：>1100 对话内容限 ~760px 居中（同课堂页批10） */
@media (min-width: 1101px) {
  .chat__scroll > * { max-width: 760px; width: 100%; margin-left: auto; margin-right: auto; }
  .composer__box { max-width: 760px; width: 100%; margin-left: auto; margin-right: auto; }
  /* 提示行跟输入框同一列：输入框收在 760 而 hint 仍通栏时，hint 右侧内容（计数/AI 声明）
     会比输入框右缘多出 (列宽−760)/2 —— 1920 实测 26px，看起来像多伸出来一截。
     width:100% + 同款左右 auto 让两端都与输入框对齐（与课堂页 .composer__hint 同法）。 */
  .composer__hint { max-width: 760px; width: 100%; margin-left: auto; margin-right: auto; }
  /* 完成态浮层只有「查看我的路径」一个下一步：动作行撑满卡片宽、主按钮独占余宽。
     原先动作行按内容宽（247px）居中在 620px 卡片里，主钮 142、次钮 93，左右各空 ~187px，
     下一步在视觉上没有重心（2026-10-08 用户侧走查 1440 实测）。桌面专属——窄屏浮层本就窄。 */
  .proposal__actions--center { width: 100%; }
  .v2-page .proposal__actions--center .btn-primary { flex: 1; justify-content: center; }
}

/* 4K zoom 档（≥2000，zoom 1.15/1.3）动作行收回对话框比例：flex:1 撑满 620 卡
   再叠 zoom，主钮渲染出 650px+ 的色块（2026-10-09 用户反馈「按钮太大了」）。
   行宽封顶 460 设计 px（随 zoom 等比、与卡片保持同倍率），主钮在行内仍 flex:1 保重心。 */
@media (min-width: 2000px) {
  .proposal__actions--center { max-width: 460px; margin-inline: auto; }
}

@media (max-width: 1100px) {
  /* 窄屏阶段导航一行放不下「澄清问题 + 已收集 5/7」（390 实测该行只有 ~11px 余量，
     与右上「目标信息」按钮共享）。移动端计数已由面板角标承担，这里隐藏随行计数。 */
}

/* 沉浸式顶栏（2026-11-05 屏效比第 5 刀·大胆档）：goal tab ≤768 撤品牌栏——
   dock 已高亮「目标规划」表达位置，步骤条带吸顶承担阶段语境，顶部再省 65px；
   铃铛/头像菜单（含主题切换）在「学习台」tab 与设置页仍可达，本页为纯沉浸对话。
   平板竖屏 769-1100 保留导航（该档是移动布局但已接近桌面导航尺寸）。 */
@media (max-width: 768px) {
  /* 只在真正进入会话后撤品牌栏：入口态没有步骤条带，撤掉顶栏会让空态顶部
     只剩一块无标识的空白（2026-12-11 C 端移动走查）。 */
  .goal:not(.goal--entry) :deep(.v2nav-bar) { display: none; }
  /* 步条带成为吸顶：不透明画布底 + 发丝线下缘，气泡从下方穿过时边界不生硬 */
  .chat__head {
    background: var(--canvas);
    border-bottom: 1px solid var(--line);
  }
}

/* PC 入口态（2026-12-11 用户走查）：textarea 独占首行、回形针/发送落到底部，
   三者不在一条中线上——占位文字在上沿、图标在下沿，读作一张空壳大卡。
   桌面空间足够，改回单行：附件在左、文字居中、发送在右，盒子高度收到 ~68。
   移动档继续保留下半行动作区（拇指可达），不受这条影响。 */
@media (min-width: 1101px) {
  .entry .composer--entry .composer__box {
    flex-wrap: nowrap;
    align-items: center;
    justify-content: flex-start;
    min-height: 68px;
    padding: 10px 14px;
  }
  .entry .composer--entry .composer__textarea {
    order: 1;
    flex: 1 1 auto;
    min-height: 44px;
    /* 单行档必须把行盒垂直居中：textarea 的文字默认贴顶，height 44 + line-height 24 时
       占位符比左右 44px 图标高约 10px（2026-12-13 用户实拍「基本的输入框都没对齐」）。
       上下各 9px 内衬 + 24px 行盒 < 44px，既居中又不会因 0.4px 溢出冒出滚动条。 */
    padding: 9px 0;
    align-self: center;
  }
  .entry .composer--entry .composer__attach { order: 0; align-self: center; }
  .entry .composer--entry .composer__send { order: 2; align-self: center; }
}

/* PC 方案确认（2026-12-11 用户走查）：确认面板 620px 居中在视口，
   而输入框 760px 居中在右侧聊天列，左右各差 154px。把确认面板对齐到聊天列，
   并同宽到 760——「下方确认」与输入框现在共用同一条左右边界。 */
@media (min-width: 1101px) {
  .overlay .proposal.proposal--confirm {
    /* 预览卡只跟输入框同宽，仍在视口居中；不要再按左栏宽度右移。
       1101–1799 760 / 1800+ 900 / 2200+ 960 / 2800+ 1040，与 .composer__box 同档。
       2026-12-11 复查：上一版加了 left:154px 对齐聊天列，结果在 1920/4K 下整张预览
       明显偏右；用户要的是「同宽」，不是「贴到输入框左缘」。 */
    --gc-proposal-w: 760px;
    width: min(var(--gc-proposal-w), calc(100vw - 48px));
  }
}
@media (min-width: 1800px) {
  .overlay .proposal.proposal--confirm { --gc-proposal-w: 900px; }
}
@media (min-width: 2200px) {
  .overlay .proposal.proposal--confirm { --gc-proposal-w: 960px; }
}
@media (min-width: 2800px) {
  .overlay .proposal.proposal--confirm { --gc-proposal-w: 1040px; }
}

/* 内部滚动层统一隐去原生滚动槽（2026-11-05 去肥胖化补 / 2026-11-06 审计 §6）：
   目标面板浮层 / 方案预览浮层 / 生成进度文本 / 入口叙事块都自带 overflow，Windows Chromium
   会在内容右缘画一条 15px 经典滚动槽（灰杠 + 上下箭头）——它把行内文字挤窄一截，还会和
   面板自己的渐隐遮罩叠成「双边框」，读起来像内容没对齐。与 .chat__scroll 同一口径
   （审计允许「隐藏或极简化」，这里取更干净的隐藏：内容外缘不被滚动槽再切一刀，
   滚轮 / 触控 / 键盘滚动、焦点滚入视野均不变）。 */
.panel,
.panel__body,
.proposal__body,
.proposal--center,
.entry { scrollbar-width: none; }
.panel::-webkit-scrollbar,
.panel__body::-webkit-scrollbar,
.proposal__body::-webkit-scrollbar,
.proposal--center::-webkit-scrollbar,
.entry::-webkit-scrollbar { width: 0; height: 0; }
</style>
