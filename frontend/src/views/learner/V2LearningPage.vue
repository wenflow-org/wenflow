<template>
  <div class="learn v2-page" :class="{ 'learn--quiz': !!checkpoint }" :style="vvh ? { '--vvh': `${vvh}px` } : undefined">
    <LearningHeader
      :task-title="taskTitle"
      :path-name="pathName"
      :stage-progress="stageProgress"
      :hypothetical-active="hypotheticalActive"
      :initing="initing"
      :can-complete-lesson="canCompleteLesson"
      :show-ready-banner="showReadyBanner"
      :closure-visible="closureVisible"
      :finalizing="finalizing"
      :finish-hint="finishHint"
      :init-error="initError"
      :is-locked="isLocked"
      :live-state="liveState"
      :session="session"
      :completed="completed"
      :extension-mode="extensionMode"
      :web-supplement-allowed="webSupplementAllowed"
      :has-side-rail="hasSideRail"
      @back="goBack"
      @complete="completeAndSettle()"
      @pause="pauseAndLeave"
      @end="endSession"
      @feedback="goToFeedback"
      @restart="restart"
      @toggle-web-supplement="toggleWebSupplement"
    />

    <!-- 初始化中 / 初始化失败 / 正文：三态直接切换，**刻意不套 Vue Transition**。
         原因：Transition 的进入/离开动画靠 requestAnimationFrame 推进，rAF 被节流或不触发时
         （嵌入 webview、长时间后台标签、无合成器的渲染环境）离开动画永不收尾，而 mode="out-in"
         要求旧分支走完才挂新分支 —— 结果是正文永不挂载，页面永久停在「正在准备本节内容…」。
         改用 CSS 关键帧做淡入（见 .learn__stage/.learn__body 的 animation）：CSS 动画即使不执行，
         元素也停在默认的可见状态，不会把关键内容藏起来。 -->
    <LearningBootLoading
      v-if="initing"
      :init-stuck="initStuck"
      :init-retrying="initRetrying"
      @retry="boot()"
      @back="goBack"
    />

    <LearningBootError
      v-else-if="initError"
      :friendly-error="friendlyError"
      :is-locked="isLocked"
      @retry="boot()"
      @back="goBack"
    />

    <div v-else class="learn__body" :class="{ 'learn__body--with-board': hasSideRail }">
      <!-- 中：导师对话。知识点浮窗相对页头定位，绝对定位不占用对话区高度。 -->
      <section class="tutor" :class="{ 'tutor--phase': !!(lessonPhase || currentBoard) }">
        <div v-if="!online" class="tutor__offline" role="alert">
          <span class="tutor__offline-text">当前网络已断开</span>
        </div>
        <!-- 课堂契约卡（2026-11-19）只留管理端/结算逻辑。
             2026-11-25 学生端撤除：支线额度、已验证券、独立答对数都是内部状态机遥测，
             对来学哲学的人是考核压力，不是课堂内容。 -->

        <LearningOpeningScene
          :opening-scene="openingScene"
          :opening-scene-done="openingSceneDone"
          :scene-collapsed="sceneCollapsed"
          :resume-where="resumeWhere"
          :scene-primary-text="scenePrimaryText"
          :scene-tag="sceneTag"
          :scene-default-title="sceneDefaultTitle"
          :scene-unresolved="sceneUnresolved"
          :lesson-anchor="lessonAnchor"
          :scene-lead="sceneLead"
          :scene-summary="sceneSummary"
          :scene-mastery-warn="sceneMasteryWarn"
          :typing="typing"
          :action-busy="actionBusy"
          @start="startFromScene"
          @restart="restart"
          @update:scene-collapsed="sceneCollapsed = $event"
        />

        <div ref="scrollEl" class="tutor__scroll" :class="{ 'tutor__scroll--intro': introLayout, 'tutor__scroll--phase': !!(lessonPhase || currentBoard) }" @scroll="updateNearBottom">
          <LearningLessonBar
            :lesson-phase="lessonPhase"
            :current-board="currentBoard"
            :session-mistakes="sessionMistakes"
            :knowledge-points="knowledgePoints"
            :phase-steps="phaseSteps"
            :current-segment-title="currentSegmentTitle"
            :phase-mode-badge="phaseModeBadge"
            :completed="completed"
            :is-dialogue-phase="isDialoguePhase"
            :gaps-open="gapsOpen"
            :mistakes-open="mistakesOpen"
            :kp-open="kpOpen"
            :display-mastered-count="displayMasteredCount"
            :gap-kc-count="gapKcCount"
            :toggle-kp="toggleKp"
            :kp-left="kpLeft"
            :kp-view="kpView"
            :lesson-anchor="lessonAnchor"
            :weighted-progress-pct="weightedProgressPct"
            :graph-error="graphError"
            :graph-loading="graphLoading"
            :graph-nodes="graphNodes"
            :graph-edges="graphEdges"
            :kp-graph-theme="kpGraphTheme"
            :kp-highlight-ids="kpHighlightIds"
            :kp-selected="kpSelected"
            :graph-meta="graphMeta"
            :path-id="pathId"
            :kp-cls="kpCls"
            :is-mastered="isMastered"
            :kp-status-text="kpStatusText"
            :gap-kc-set="gapKcSet"
            :on-kp-view-keydown="onKpViewKeydown"
            :switch-kp-to-graph="switchKpToGraph"
            :typing="typing"
            :finalizing="finalizing"
            :checkpoint-pending="checkpointPending"
            :register-kp-btn="registerKpBtn"
            :register-kp-panel="registerKpPanel"
            @scroll-to-phase="scrollToPhase"
            @update:gaps-open="gapsOpen = $event"
            @update:mistakes-open="mistakesOpen = $event"
            @update:kp-open="kpOpen = $event"
            @update:kp-view="kpView = $event"
            @update:kp-selected="kpSelected = $event"
            @open-board="boardOpen = true"
            @gaps-send="onGapsSend"
          />

          <!-- 恢复进度提示：2026-12-12 头部收口——不再占页头下第三块卡片，
               改为正文顶部一条细提示，随内容滚走。按钮文案跟会话末尾状态走。 -->
          <div v-if="resumedNotice" class="tutor__resume">
            <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M13 2 4.5 13.5H11L9.5 22 19 9.5h-6.5L13 2z"/></svg>
            <span class="tutor__resume-text" title="已恢复上次学习进度">已恢复进度</span>
            <button type="button" class="tutor__resume-go" :disabled="typing || actionBusy" @click="resumeFromBanner">
              <span v-if="typing" class="spinner spinner--sm"></span>
              {{ resumeBannerLabel }}
            </button>
            <button type="button" class="tutor__resume-restart" @click="restart">重新开始</button>
            <button type="button" class="tutor__resume-close" aria-label="关闭提示" @click="resumedNotice = false">
              <svg viewBox="0 0 24 24" width="10" height="10"><path fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" d="M6 6l12 12M18 6L6 18"/></svg>
            </button>
          </div>
          <LearningBoardModal
            :board-open="boardOpen"
            :current-board="currentBoard"
            :board-focus-segment="boardFocusSegment"
            :board-zoom-width="boardZoomWidth"
            @close="boardOpen = false"
          />
          <LearningMessageList
            v-model:editing-text="editingText"
            v-model:opening-material-expanded="openingMaterialExpanded"
            :msgs="msgs"
            :editing-msg-id="editingMsgId"
            :highlighted-msg-id="highlightedMsgId"
            :hovered-msg-id="hoveredMsgId"
            :opening-material="openingMaterial"
            :rail-shows-material="railShowsMaterial"
            :is-short-opening-material="isShortOpeningMaterial"
            :is-long-opening-material="isLongOpeningMaterial"
            :current-segment-title="currentSegmentTitle"
            :typing="typing"
            :checkpoint-streaming="checkpointStreaming"
            :streaming-bubble-index="streamingBubbleIndex"
            :last-ai-index="lastAiIndex"
            :finalizing="finalizing"
            :confusion-deltas="confusionDeltas"
            :can-edit-message="canEditMessage"
            :is-img-broken="isImgBroken"
            :html-for="htmlFor"
            :inline-figures="inlineFigures"
            :supplement-published-label="supplementPublishedLabel"
            @start-edit="startEdit"
            @save-edit="saveEdit"
            @cancel-edit="cancelEdit"
            @open-visual-zoom="openVisualZoom"
            @mark-img-broken="markImgBroken"
            @bubble-enter="onBubbleEnter"
            @bubble-leave="onBubbleLeave"
            @code-copy="onCodeCopy"
            @open-board="boardOpen = true"
            @open-supplement="openSupplement"
            @copy-message="copyMessage"
            @regenerate="regenerateMessage"
            @feedback="sendMessageFeedback"
            @retry-last="retryLast"
          />

          <div v-if="typing && streamingBubbleIndex === -1" class="msg msg--ai">
            <div class="msg__bubble msg__bubble--typing"><i></i><i></i><i></i></div>
          </div>

          <!-- 本回合未完成提示（2026-11-01 课堂走查）：正文上屏后用户反复翻页找板书，
               而板书等图只随 final 一次下发、流式中途无法区分「会有板书」与「没有板书」，
               因此不承诺板书，只说必然为真的「仍在生成」。讲解文本已开始上屏（流式气泡已建）
               但 final 未到时显示，final 到达（typing 复位）、失败与停止即消失。
               同轮补充材料复调（2026-11-23）：编排层 progress 事件到达时，状态行换成
               「正在查阅外部资料：xxx」——turnstate 单行复用，不并排堆两条。 -->
          <div v-if="typing && streamingBubbleIndex >= 0" class="msg__turnstate" role="status">
            <span class="msg__chip msg__chip--turnstate"><i aria-hidden="true"></i>{{ supplementSearching === '你发来的链接' ? '正在读取你发来的链接…' : (supplementSearching ? `正在查阅外部资料：${supplementSearching}…` : '本回合仍在生成…') }}</span>
          </div>

          <!-- 小测讲解进行中（2026-11-02）：讲解归对话区，所以这条状态行也放对话区底部——
               原先它挂在小测卡的操作行里，读起来像"讲解会留在这个面板"（用户走查原话）。 -->
          <div v-if="checkpointStreaming && !typing" class="msg__turnstate" role="status">
            <span class="msg__chip msg__chip--turnstate"><i aria-hidden="true"></i>导师正在讲解…</span>
          </div>

          <!-- 开场行动线（2026-11-26）：问题与快选紧贴开场气泡，不再沉到输入框上方。
               predict 模式下快选就是问题的候选立场，点一下直接进入讨论；发第一条消息后自动收起。 -->
          <div v-if="(quickReplies.length || openingQuestion) && !typing && !checkpoint" class="opening-line">
            <p v-if="openingQuestion" class="opening-line__question">{{ openingQuestion }}</p>
            <div v-if="quickReplies.length" class="opening-line__row">
              <button
                v-for="q in quickReplies"
                :key="q"
                type="button"
                class="reply"
                :title="q"
                @click="sendDirect(q)"
              >
                <span class="reply__text">{{ replyLabel(q) }}</span>
              </button>
            </div>
          </div>
        </div>

        <!-- 回到底部浮标：用户上翻看旧内容期间显示，点击回到最新消息 -->
        <button
          v-if="!nearBottom && msgs.length > 3 && !checkpoint"
          type="button"
          class="tutor__jump-bottom"
          aria-label="回到底部"
          @click="jumpToBottom"
        >↓ 回到底部</button>

        <!-- 小测答完后的下一步（2026-10-31 用户走查）：小测收起、讲解入流后页面没有任何
             续接提示，用户不知道该继续听讲、再练一道还是完课。给两个最常用的续接动作；
             知识点全掌握时叠加完课提示（完成本节按钮在头部）。 -->
        <div v-if="!typing && !checkpoint && !completed && postQuizReplies.length" class="replies">
          <div class="replies__row">
            <button
              v-for="q in postQuizReplies"
              :key="q"
              type="button"
              class="reply"
              @click="sendDirect(q)"
            >
              <span class="reply__text">{{ q }}</span>
            </button>
          </div>
        </div>

        <!-- 知识点确认（动态行动台）：AI 讲完一个点、给出 confirmCheck 时出现 -->
        <div v-if="shouldAskSelfAssess && confirmCheck" class="kp-actions kp-actions--dynamic">
          <div class="kp-actions__head">
            <span class="kp-actions__kicker">{{ confirmCheck.prompt || '这个点感觉怎么样？' }}</span>
          </div>
          <div class="kp-actions__row kp-actions__row--stack">
            <button
              v-for="(a, ai) in confirmCheck.actions"
              :key="ai"
              type="button"
              class="kp-act"
              :class="`kp-act--${ai === 0 ? 'ok' : 'retry'}`"
              @click="sendDirect(a.message)"
            >
              <span class="kp-act__mark" aria-hidden="true">{{ ai === 0 ? '✓' : '↻' }}</span>
              <span class="kp-act__text">{{ a.label }}</span>
              <span class="kp-act__go" aria-hidden="true">→</span>
            </button>
          </div>
        </div>

        <!-- 收束确认卡（2026-12-10）：模型给出完成信号后不再自动结算，先让学员判断
             「这节覆盖的东西符不符合我的需要」——接受才结算，拒绝就继续练。 -->
        <Transition name="cp">
          <ClosureCard
            v-if="closureVisible && closureProposal"
            :proposal="closureProposal"
            :facts="closureFacts"
            :finalizing="finalizing"
            @accept="acceptClosure"
            @decline="declineClosure"
          />
        </Transition>

        <!-- 检查点 -->
        <Transition name="cp">
          <LearningCheckpointCard
            v-if="checkpoint && !completed"
            v-model:answer-text="answerText"
            :checkpoint="checkpoint!"
            :checkpoint-pending="checkpointPending"
            :checkpoint-submitting="checkpointSubmitting"
            :checkpoint-streaming="checkpointStreaming"
            :checkpoint-attention="checkpointAttention"
            :checkpoint-passed="checkpointPassed"
            :checkpoint-unavailable="checkpointUnavailable"
            :checkpoint-feedback="checkpointFeedback"
            :checkpoint-feedback-html="checkpointFeedbackHtml"
            :checkpoint-heading="checkpointHeading"
            :checkpoint-detail="checkpointDetail"
            :selected-options="selectedOptions"
            :peer-open="peerOpen"
            :format-message="formatMessage"
            :option-letter="optionLetter"
            :cp-option-mark="cpOptionMark"
            :register-checkpoint-el="registerCheckpointEl"
            @skip="skipCheckpoint"
            @toggle-option="toggleOption"
            @submit="submitCheckpointFromUi"
            @dismiss="dismissCheckpoint"
            @open-peer="openPeerByUser"
          />
        </Transition>

        <!-- 结算门禁：toast 几秒就消失，而「先回答/先作答才能结束课堂」是阻塞信息且用户
             需要照着做——改成常驻页内提示，条件解除（发出回复 / 检查点收起）时自动消失 -->
        <Transition name="gate-pop">
          <div v-if="settleBlock" class="gate" role="alert">
            <span class="gate__icon" aria-hidden="true">!</span>
            <div class="gate__body">
              <strong>{{ settleBlock.title }}</strong>
              <p>{{ settleBlock.message }}</p>
              <p v-if="settleBlock.guide" class="gate__guide">{{ settleBlock.guide }}</p>
              <!-- 点名还差哪几个（2026-12-12）：清单只说「1 个重点/1 个知识点」，
                   学员不知道要补哪一处；阶段状态里已持久化缺口名单，这里直接列出来。 -->
              <p
                v-if="settleBlock.code === 'LESSON_CONTRACT_NOT_MET' && lessonPhase?.gapKcs?.length"
                class="gate__gaps"
              >待自测：{{ lessonPhase.gapKcs.join('、') }}</p>
            </div>
            <div class="gate__actions">
              <button type="button" class="gate__go" @click="jumpToSettleGate">{{ settleBlock.actionLabel }}</button>
              <!-- 活力兜底（2026-11-03 真人走查）：这位老师每轮都以提问收尾，「末问未答」不是学员的
                   动作能满足的状态——连答 4 轮才等到一次不问的回应，期间结算一直被拒。
                   给一颗明确的确认按钮：点了照样结算，那一问会被写进总结的「待验证」清单。
                   只在末问这一类门禁上出现（未答小测/末次检查答错仍硬拦，那些学员自己能解决）。 -->
              <button
                v-if="settleBlock.code === 'FINALIZATION_OPEN_QUESTION'"
                type="button"
                class="gate__still"
                @click="settleAnyway"
              >仍然完成结算</button>
              <!-- 持久出口（2026-11-21）：所有收束门禁都给同一颗「结束学习（不计入完成）」。
                   服务端 end_only 以 allowOpenQuestion 豁免全部收束判据，任何门禁下都可用——
                   不再让「结束学习」只存在于某一类 409 的说明文字里。 -->
              <button
                type="button"
                class="gate__end"
                :disabled="finalizing || actionBusy"
                @click="endSession"
              >{{ END_WITHOUT_FINISH_LABEL }}</button>
              <button type="button" class="gate__close" aria-label="关闭提示" @click="dismissSettleGate">✕</button>
            </div>
          </div>
        </Transition>

        <!-- 结束提示：完成条件已满足时，不让「可以收课了」只藏在页头一颗小按钮里。
             门禁/结算浮层出现时让位，避免同一屏三条指令抢焦点。 -->
        <Transition name="gate-pop">
          <ReadyBanner
            v-if="showReadyBanner"
            :blocked="false"
            :title="allKpMastered ? '本节知识点已全部掌握' : '本节目标已达成'"
            text=""
            action-label="完成本节"
            @action="completeAndSettle()"
          />
        </Transition>

        <!-- 知识点已学完但契约未过：说明还差课末终检，而不是摆一颗点了必被 409 拒绝的「完成本节」 -->
        <Transition name="gate-pop">
          <ReadyBanner
            v-if="showFinishBlocked"
            :blocked="true"
            :title="finishBlockedTitle"
            :text="finishBlockedText"
            action-label="继续练习"
            @action="goAnswerFinishGate"
          />
        </Transition>

        <LearningSettleOverlay
          :finalizing="finalizing"
          :settle-steps="settleSteps"
          :settle-elapsed-text="settleElapsedText"
          :settle-slow-hint="settleSlowHint"
        />

        <LearningComposer
          v-model:input="input"
          :checkpoint-takes-composer="checkpointTakesComposer"
          :pending-images="pendingImages"
          :completed="completed"
          :finalizing="finalizing"
          :typing="typing"
          :checkpoint-pending="checkpointPending"
          :checkpoint="checkpoint"
          :exit-ticket="exitTicket"
          :register-image-input-el="registerImageInputEl"
          :register-composer-el="registerComposerEl"
          @send="send"
          @stop="stopGeneration"
          @pick-images="pickImages"
          @pick-image-files="onPickImageFiles"
          @paste="onComposerPaste"
          @remove-pending-image="removePendingImage"
        />

        <LearningFinishOverlay
          :completed="completed"
          :finish-heading="finishHeading"
          :finish-action="finishAction"
          :wrapup-text="wrapupText"
          :finish-stats="finishStats"
          :lesson-contract="lessonContract"
          :contract-core-kcs="contractCoreKcs"
          :contract-covered-count="contractCoveredCount"
          :lesson-report="lessonReport"
          :independent-progress-label="independentProgressLabel"
          :contract-parking-lot="contractParkingLot"
          :is-dialogue-phase="isDialoguePhase"
          :lesson-phase="lessonPhase"
          :evaluation-url="evaluationUrl"
          :is-review-mode="isReviewMode"
          :extension-mode="extensionMode"
          :evaluation-redirect-left="evaluationRedirectLeft"
          @go-evaluation="goEvaluation"
          @start-extension="startExtension"
          @back="goBack"
          @cancel-redirect="cancelEvaluationRedirect"
        />
      </section>
      <LearningBoardRail
        :has-side-rail="hasSideRail"
        :current-board="currentBoard"
        :opening-material="openingMaterial"
        :material-rail-expanded="materialRailExpanded"
        :is-long-opening-material="isLongOpeningMaterial"
        :board-phase-hint="boardPhaseHint"
        :checkpoint="checkpoint"
        :board-quiz-expanded="boardQuizExpanded"
        :board-focus-segment="boardFocusSegment"
        @update:material-rail-expanded="materialRailExpanded = $event"
        @update:board-quiz-expanded="boardQuizExpanded = $event"
        @open-board="boardOpen = true"
      />
    </div>

    <LearningPeerDock
      v-model:peer-input="peerInput"
      :peer-open="peerOpen"
      :peer-items="peerItems"
      :peer-sending="peerSending"
      :peer-headline="peerHeadline"
      :peer-unread="peerUnread"
      :session-active="!!session"
      :completed="completed"
      :checkpoint-active="!!checkpoint"
      :settle-active="!!settleBlock"
      :ready-active="lessonReadyToFinish || showFinishBlocked"
      :format-message="formatMessage"
      :register-scroll-el="registerPeerScrollEl"
      @minimize="minimizePeer"
      @open="openPeerByUser"
      @send="sendPeer"
      @send-direct="sendPeerDirect"
    />
    <!-- 教师补充材料弹层（批次 E） -->
    <SupplementPreviewModal
      v-if="supplementPreview.open"
      ref="supplementModal"
      :preview="supplementPreview"
      @close="closeSupplement"
    />
    <!-- 教学配图放大层：窄屏下配图会被列宽压小，点击看原图（与结构图/位置线图的放大口径一致） -->
    <VisualZoomModal
      v-if="visualZoom"
      :zoom="visualZoom"
      @close="visualZoom = null"
    />
  </div>
</template>

<script setup lang="ts">
/**
 * 课堂页装配层（2026-12-15 脚本拆分后，原 2,839 行 SFC 的逻辑按域外迁）。
 *
 * 六个模块的分工：
 *  - `learningPageRuntime`：全页**唯一**的可变状态容器（ref / 跨模块 `let` / 跨模块出口 `links`）；
 *  - `useLearningPageStage`：阶段条、契约缺口、检查点抬头、开场构图等读投影 + 检查点流；
 *  - `useLearningPageSession`：续课分流、发送/恢复链路、开课 `boot`；
 *  - `useLearningPageTurn`：回合应用、消息操作、停止生成；
 *  - `useLearningPageSettlement`：结算 / 结束 / 重开 / 导航；
 *  - `useLearningPageLifecycle`：页面级事件、切标签页 pause/resume、卸载清理。
 *
 * 模块之间没有 import 边（只有 `import type`），装配顺序由这里决定；早期模块要用晚期模块的
 * 能力时经运行时容器的 `links` 调用，因此不会形成环。
 *
 * 本文件只做三件事：建路由/环境、按依赖顺序装配、把模板要用的名字摊平。
 */
import { useRoute, useRouter } from 'vue-router';
import { useOnline } from '@/composables/useOnline';
import { localStorageSafe } from '@/utils/storage';
import { END_WITHOUT_FINISH_LABEL } from './closureGate';
import { isMastered, kpCls, kpStatusText } from './learningKp';
import LearningHeader from './learning/LearningHeader.vue';
import LearningBootLoading from './learning/LearningBootLoading.vue';
import LearningBootError from './learning/LearningBootError.vue';
import LearningFinishOverlay from './learning/LearningFinishOverlay.vue';
import LearningSettleOverlay from './learning/LearningSettleOverlay.vue';
import LearningBoardModal from './learning/LearningBoardModal.vue';
import LearningBoardRail from './learning/LearningBoardRail.vue';
import LearningPeerDock from './learning/LearningPeerDock.vue';
import LearningCheckpointCard from './learning/LearningCheckpointCard.vue';
import LearningComposer from './learning/LearningComposer.vue';
import LearningOpeningScene from './learning/LearningOpeningScene.vue';
import LearningLessonBar from './learning/LearningLessonBar.vue';
import LearningMessageList from './learning/LearningMessageList.vue';
import ClosureCard from './learning/ClosureCard.vue';
import ReadyBanner from './learning/ReadyBanner.vue';
import SupplementPreviewModal from './learning/SupplementPreviewModal.vue';
import VisualZoomModal from './learning/VisualZoomModal.vue';
import { WEB_SUPPLEMENT_KEY, createLearningPageRuntime } from './learningPageRuntime';
import { useLearningPageFrame } from './useLearningPageFrame';
import { useLearningPageStage } from './useLearningPageStage';
import { useLearningPageSession } from './useLearningPageSession';
import { useLearningPageResume } from './useLearningPageResume';
import { useLearningPageTurn } from './useLearningPageTurn';
import { useLearningPageSettlement } from './useLearningPageSettlement';
import { useLearningPageLifecycle } from './useLearningPageLifecycle';
import './learning/V2LearningPage.css';

const route = useRoute();
const router = useRouter();
const { online } = useOnline();

/* ---------- 装配：状态容器 → 各域（顺序即依赖方向） ---------- */
const rt = createLearningPageRuntime({
  route,
  router,
  online,
  // 闭卷模式偏好（2026-11-23）：默认开，只有用户显式关过才读成 false
  webSupplementAllowed: localStorageSafe.getItem(WEB_SUPPLEMENT_KEY) !== '0',
  extensionMode: route.query.mode === 'extension',
});
const frame = useLearningPageFrame(rt);
const stage = useLearningPageStage(rt, frame);
const page = useLearningPageSession(rt, stage);
const resume = useLearningPageResume(rt, stage, page);
const turn = useLearningPageTurn(rt, stage, page);
const settlement = useLearningPageSettlement(rt, stage, page);
useLearningPageLifecycle(rt, stage, page, settlement, turn);

/* ---------- 模板绑定：运行时状态 ---------- */
const {
  taskTitle, pathName, stageProgress, pathId, session, initing, initError, initRetrying, initStuck,
  typing, actionBusy, finalizing, input, visualZoom, msgs, quickReplies, postQuizReplies,
  openingQuestion, openingScene, openingSceneDone, sceneCollapsed, knowledgePoints,
  lessonContract, lessonReport, lessonPhase, hypotheticalActive, exitTicket, completed, settleBlock,
  closureProposal, finishAction, wrapupText, finishStats, evaluationUrl, resumedNotice, confirmCheck,
  checkpointAttention, extensionMode, webSupplementAllowed, isReviewMode,
} = rt;

/* ---------- 模板绑定：阶段 / 契约 / 检查点 ---------- */
const {
  formatMessage, scrollEl, introLayout, updateNearBottom, nearBottom, jumpToBottom, scrollToPhase,
  vvh, highlightedMsgId, htmlFor, onCodeCopy, confusionDeltas,
  kpOpen, kpLeft, kpView, toggleKp, gapsOpen, mistakesOpen, graphNodes, graphEdges, graphMeta,
  graphLoading, graphError, kpSelected, kpGraphTheme, kpHighlightIds, onKpViewKeydown,
  switchKpToGraph, gapKcSet,
  boardOpen, boardQuizExpanded, boardFocusSegment, boardZoomWidth, currentBoard, openingMaterial,
  openingMaterialExpanded, materialRailExpanded, isShortOpeningMaterial, isLongOpeningMaterial,
  hasSideRail, railShowsMaterial, inlineFigures, boardPhaseHint,
  supplementPreview, supplementModal, closeSupplement, openSupplement,
  isLocked, friendlyError, liveState,
  currentSegmentTitle, phaseSteps, phaseModeBadge, isDialoguePhase, gapKcCount, displayMasteredCount,
  allKpMastered, canCompleteLesson, showReadyBanner, showFinishBlocked, finishBlockedTitle,
  finishBlockedText, lessonReadyToFinish, contractCoreKcs, contractCoveredCount,
  independentProgressLabel, contractParkingLot, lessonAnchor,
  closureVisible, closureFacts, acceptClosure, declineClosure,
  checkpoint, selectedOptions, answerText, checkpointFeedback, checkpointPassed, checkpointPending,
  checkpointSubmitting, checkpointStreaming, checkpointUnavailable, checkpointFeedbackHtml,
  checkpointHeading, checkpointDetail, checkpointTakesComposer, optionLetter, cpOptionMark,
  sessionMistakes, toggleOption, dismissCheckpoint, skipCheckpoint, registerCheckpointEl,
  shouldAskSelfAssess, jumpToSettleGate, dismissSettleGate, goAnswerFinishGate, finishHeading,
  replyLabel, openVisualZoom, registerComposerEl, registerKpBtn, registerKpPanel, weightedProgressPct,
} = stage;

/* ---------- 模板绑定：会话链路 ---------- */
const { boot, toggleWebSupplement, send, sendDirect, retryLast, streamingBubbleIndex, supplementSearching,
  registerPeerScrollEl, registerImageInputEl,
  supplementPublishedLabel, pendingImages, isImgBroken, markImgBroken, removePendingImage,
  pickImages, onPickImageFiles, onComposerPaste, settleSteps, settleElapsedText, settleSlowHint,
  evaluationRedirectLeft, cancelEvaluationRedirect, startExtension, onGapsSend, submitCheckpointFromUi,
  peerOpen, peerUnread, peerItems, peerInput, peerSending, peerHeadline, openPeerByUser, minimizePeer,
  sendPeer, sendPeerDirect,
} = page;

const {
  startFromScene, resumeFromBanner, resumeWhere, resumeBannerLabel,
  sceneTag, scenePrimaryText, sceneDefaultTitle, sceneSummary, sceneLead, sceneUnresolved,
  sceneMasteryWarn,
} = resume;

/* ---------- 模板绑定：回合与结算 ---------- */
const {
  lastAiIndex, stopGeneration, hoveredMsgId, onBubbleEnter, onBubbleLeave, copyMessage, sendMessageFeedback,
  editingMsgId, editingText, canEditMessage, startEdit, cancelEdit, saveEdit, regenerateMessage,
} = turn;
const {
  completeAndSettle, settleAnyway, goToFeedback, endSession, pauseAndLeave, restart, finishHint,
  goBack, goEvaluation,
} = settlement;
</script>
