<template>
  <div class="learn v2-page" :class="{ 'learn--quiz': !!checkpoint }" :style="vvh ? { '--vvh': `${vvh}px` } : undefined">
    <LearningHeader
      :task-title="taskTitle"
      :path-name="pathName"
      :estimated-minutes="taskEstimatedMinutes"
      :stage-progress="stageProgress"
      :hypothetical-active="hypotheticalActive"
      :initing="initing"
      :has-side-rail="initing || hasSideRail"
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
      :init-slow="initSlow"
      :init-retrying="initRetrying"
      :init-wait-seconds="initWaitSeconds"
      @retry="retryBoot()"
      @back="goBack"
    />

    <LearningBootError
      v-else-if="initError"
      :friendly-error="friendlyError"
      :is-locked="isLocked"
      @retry="boot()"
      @back="goBack"
    />

    <div v-else class="learn__body" :class="{ 'learn__body--with-board': hasSideRail, 'learn__body--with-peer': peerOpen }">
      <!-- 中：导师对话。知识点浮窗相对页头定位，绝对定位不占用对话区高度。 -->
      <LearningTutorStage
        :action-busy="actionBusy" :all-kp-mastered="allKpMastered" v-model:answer-text="answerText"
        :board-focus-segment="boardFocusSegment" v-model:board-open="boardOpen"
        :board-zoom-width="boardZoomWidth" :can-edit-message="canEditMessage" :checkpoint="checkpoint"
        :checkpoint-attention="checkpointAttention" :checkpoint-detail="checkpointDetail"
        :checkpoint-feedback="checkpointFeedback" :checkpoint-feedback-html="checkpointFeedbackHtml"
        :checkpoint-heading="checkpointHeading" :checkpoint-passed="checkpointPassed"
        :checkpoint-pending="checkpointPending" :checkpoint-streaming="checkpointStreaming"
        :checkpoint-submitting="checkpointSubmitting" :checkpoint-takes-composer="checkpointTakesComposer"
        :checkpoint-unavailable="checkpointUnavailable" :closure-facts="closureFacts"
        :closure-proposal="closureProposal" :closure-visible="closureVisible" :completed="completed"
        :confirm-check="confirmCheck" :confusion-deltas="confusionDeltas" :contract-core-kcs="contractCoreKcs"
        :contract-covered-count="contractCoveredCount" :contract-parking-lot="contractParkingLot"
        :cp-option-mark="cpOptionMark" :current-board="currentBoard"
        :current-segment-title="currentSegmentTitle" :display-mastered-count="displayMasteredCount"
        :editing-msg-id="editingMsgId" v-model:editing-text="editingText"
        :evaluation-redirect-left="evaluationRedirectLeft" :evaluation-url="evaluationUrl"
        :exit-ticket="exitTicket" :extension-mode="extensionMode" :finalizing="finalizing"
        :finish-action="finishAction" :finish-blocked-text="finishBlockedText"
        :finish-blocked-title="finishBlockedTitle" :finish-heading="finishHeading" :finish-stats="finishStats"
        :format-message="formatMessage" :gap-kc-count="gapKcCount" :gap-kc-set="gapKcSet"
        v-model:gaps-open="gapsOpen" :graph-edges="graphEdges" :graph-error="graphError"
        :graph-loading="graphLoading" :graph-meta="graphMeta" :graph-nodes="graphNodes"
        :highlighted-msg-id="highlightedMsgId" :hovered-msg-id="hoveredMsgId" :html-for="htmlFor"
        :independent-progress-label="independentProgressLabel" :inline-figures="inlineFigures"
        v-model:input="input" :intro-layout="introLayout" :is-dialogue-phase="isDialoguePhase"
        :is-img-broken="isImgBroken" :is-long-opening-material="isLongOpeningMaterial"
        :is-review-mode="isReviewMode" :is-short-opening-material="isShortOpeningMaterial"
        :knowledge-points="knowledgePoints" :kp-graph-theme="kpGraphTheme" :kp-highlight-ids="kpHighlightIds"
        :kp-left="kpLeft" v-model:kp-open="kpOpen" v-model:kp-selected="kpSelected" v-model:kp-view="kpView"
        :last-ai-index="lastAiIndex" :lesson-anchor="lessonAnchor" :lesson-contract="lessonContract"
        :lesson-phase="lessonPhase" :lesson-report="lessonReport" :evidence-truth-table="evidenceTruthTable" v-model:mistakes-open="mistakesOpen"
        :msgs="msgs" :near-bottom="nearBottom" :on-kp-view-keydown="onKpViewKeydown"
        :opening-material="openingMaterial" v-model:opening-material-expanded="openingMaterialExpanded"
        :opening-question="openingQuestion" :opening-scene="openingScene" :opening-scene-done="openingSceneDone"
        :option-letter="optionLetter" :path-id="pathId" :peer-open="peerOpen" :peer-unread="peerUnread" :pending-images="pendingImages"
        :phase-mode-badge="phaseModeBadge" :phase-steps="phaseSteps" :post-quiz-replies="postQuizReplies"
        :quick-replies="quickReplies" :rail-shows-material="railShowsMaterial"
        :register-checkpoint-el="registerCheckpointEl" :register-composer-el="registerComposerEl"
        :register-image-input-el="registerImageInputEl" :register-kp-btn="registerKpBtn"
        :register-kp-panel="registerKpPanel" :resume-where="resumeWhere" v-model:resumed-notice="resumedNotice"
        v-model:scene-collapsed="sceneCollapsed" :scene-default-title="sceneDefaultTitle"
        :scene-lead="sceneLead" :scene-mastery-warn="sceneMasteryWarn" :scene-primary-text="scenePrimaryText"
        :scene-summary="sceneSummary" :scene-tag="sceneTag" :scene-unresolved="sceneUnresolved"
        :selected-options="selectedOptions" :session-mistakes="sessionMistakes" :settle-block="settleBlock"
        :settle-steps="settleSteps"
        :should-ask-self-assess="shouldAskSelfAssess" :show-finish-blocked="showFinishBlocked"
        :show-ready-banner="showReadyBanner" :streaming-bubble-index="streamingBubbleIndex"
        :supplement-published-label="supplementPublishedLabel" :switch-kp-to-graph="switchKpToGraph"
        :toggle-kp="toggleKp" :typing="typing" :weighted-progress-pct="weightedProgressPct"
        :wrapup-text="wrapupText" :register-scroll-el="registerScrollEl" @start="startFromScene"
        @restart="restart" @update-near-bottom="updateNearBottom" @scroll-to-phase="scrollToPhase"
        @gaps-send="onGapsSend" @resume-from-banner="resumeFromBanner" @start-edit="startEdit"
        @save-edit="saveEdit" @cancel-edit="cancelEdit" @open-visual-zoom="openVisualZoom"
        @mark-img-broken="markImgBroken" @bubble-enter="onBubbleEnter" @bubble-leave="onBubbleLeave"
        @code-copy="onCodeCopy" @open-supplement="openSupplement" @copy-message="copyMessage"
        @regenerate-message="regenerateMessage" @send-message-feedback="sendMessageFeedback"
        @retry-last="retryLast" @send-direct="sendDirect" @jump-to-bottom="jumpToBottom"
        @accept-closure="acceptClosure" @decline-closure="declineClosure" @skip-checkpoint="skipCheckpoint"
        @toggle-option="toggleOption" @submit-checkpoint-from-ui="submitCheckpointFromUi"
        @dismiss-checkpoint="dismissCheckpoint" @open-peer-by-user="openPeerByUser"
        @jump-to-settle-gate="jumpToSettleGate" @settle-anyway="settleAnyway" @end-session="endSession"
        @dismiss-settle-gate="dismissSettleGate" @complete-and-settle="completeAndSettle"
        @go-answer-finish-gate="goAnswerFinishGate" @continue-practice="continuePractice" @send="send" @stop-generation="stopGeneration"
        @pick-images="pickImages" @pick-image-files="onPickImageFiles" @composer-paste="onComposerPaste"
        @remove-pending-image="removePendingImage" @go-evaluation="goEvaluation"
        @start-extension="startExtension" @back="goBack" @cancel-redirect="cancelEvaluationRedirect"
        @refresh-evidence="refreshEvidenceTruthTable"
        :reply-label="replyLabel" :resume-banner-label="resumeBannerLabel" :supplement-searching="supplementSearching" :turn-stage-hint="turnStageHint"
      />
      <LearningBoardRail
        :has-side-rail="hasSideRail"
        :board-wide="viewportWidth >= 1200"
        :current-board="currentBoard"
        :opening-material="openingMaterial"
        :material-rail-expanded="materialRailExpanded"
        :is-long-opening-material="isLongOpeningMaterial"
        :checkpoint="checkpoint"
        :board-quiz-expanded="boardQuizExpanded"
        :board-focus-segment="boardFocusSegment"
        @update:material-rail-expanded="materialRailExpanded = $event"
        @update:board-quiz-expanded="boardQuizExpanded = $event"
        @open-board="boardOpen = true"
      />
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
    </div>

    <footer v-if="!initing && !initError" class="learn__foot">
      <AiContentNote />
    </footer>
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
 * 八个模块的分工：
 *  - `learningPageRuntime`：全页**唯一**的可变状态容器（ref / 跨模块 `let` / 跨模块出口 `links`）；
 *  - `useLearningPageFrame`：页头、面板切换、滚动与视图框架；
 *  - `useLearningPageStage`：阶段条、契约缺口、检查点抬头、开场构图等读投影 + 检查点流；
 *  - `useLearningPageResume`：续课分流与断线续讲（`resumeDispatch` / `dispatchResume`）；
 *  - `useLearningPageSession`：发送/恢复链路、开课 `boot`；
 *  - `useLearningPageTurn`：回合应用、消息操作、停止生成；
 *  - `useLearningPageSettlement`：结算 / 结束 / 重开 / 导航；
 *  - `useLearningPageLifecycle`：页面级事件、切标签页 pause/resume、卸载清理。
 *
 * 模块之间没有 import 边（只有 `import type`），装配顺序由这里决定；早期模块要用晚期模块的
 * 能力时经运行时容器的 `links` 调用，因此不会形成环。
 *
 * 模板：`.tutor` 主体（开场卡 → 阶段条 → 消息流 → 续课条 → 小测卡 → 结算门禁 → 完成浮层 →
 * 输入区）在 `LearningTutorStage.vue`，本文件保留页头、三态切换、左栏板书轨、伴学浮窗与弹层；
 * 阶段组件只收扁平 props、以 emit 回抛，唯一被本文件脚本使用的模板 ref（`scrollEl`）经
 * `registerScrollEl` 回调交回，DOM 与交互时序与拆分前一致。
 *
 * 本文件只做四件事：建路由/环境、按依赖顺序装配、把模板要用的名字摊平、挂载主体舞台。
 */
import { useRoute, useRouter } from 'vue-router';
import { useOnline } from '@/composables/useOnline';
import { localStorageSafe } from '@/utils/storage';
import AiContentNote from '@/components/AiContentNote.vue';
import LearningHeader from './learning/LearningHeader.vue';
import LearningTutorStage from './LearningTutorStage.vue';
import LearningBootLoading from './learning/LearningBootLoading.vue';
import LearningBootError from './learning/LearningBootError.vue';
import LearningBoardRail from './learning/LearningBoardRail.vue';
import LearningPeerDock from './learning/LearningPeerDock.vue';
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
  taskTitle, pathName, taskEstimatedMinutes, stageProgress, pathId, session, initing, initError, initRetrying, initStuck, initSlow, initWaitSeconds,
  typing, actionBusy, finalizing, input, visualZoom, msgs, quickReplies, postQuizReplies,
  openingQuestion, openingScene, openingSceneDone, sceneCollapsed, knowledgePoints,
  lessonContract, lessonReport, lessonPhase, hypotheticalActive, exitTicket, completed, settleBlock,
  closureProposal, finishAction, wrapupText, finishStats, evaluationUrl, resumedNotice, confirmCheck,
  checkpointAttention, extensionMode, webSupplementAllowed, isReviewMode,
} = rt;

/* ---------- 模板绑定：阶段 / 契约 / 检查点 ---------- */
const {
  formatMessage, scrollEl, introLayout, updateNearBottom, nearBottom, jumpToBottom, scrollToPhase,
  vvh, viewportWidth, highlightedMsgId, htmlFor, onCodeCopy, confusionDeltas,
  kpOpen, kpLeft, kpView, toggleKp, gapsOpen, mistakesOpen, graphNodes, graphEdges, graphMeta,
  graphLoading, graphError, kpSelected, kpGraphTheme, kpHighlightIds, onKpViewKeydown,
  switchKpToGraph, gapKcSet,
  boardOpen, boardQuizExpanded, boardFocusSegment, boardZoomWidth, currentBoard, openingMaterial,
  openingMaterialExpanded, materialRailExpanded, isShortOpeningMaterial, isLongOpeningMaterial,
  hasSideRail, railShowsMaterial, inlineFigures,
  supplementPreview, supplementModal, closeSupplement, openSupplement,
  isLocked, friendlyError, liveState,
  currentSegmentTitle, phaseSteps, phaseModeBadge, isDialoguePhase, gapKcCount, displayMasteredCount,
  allKpMastered, canCompleteLesson, showReadyBanner, showFinishBlocked, finishBlockedTitle,
  finishBlockedText, lessonReadyToFinish, contractCoreKcs, contractCoveredCount,
  independentProgressLabel, contractParkingLot, lessonAnchor,
  evidenceTruthTable, refreshEvidenceTruthTable,
  closureVisible, closureFacts, acceptClosure, declineClosure,
  checkpoint, selectedOptions, answerText, checkpointFeedback, checkpointPassed, checkpointPending,
  checkpointSubmitting, checkpointStreaming, checkpointUnavailable, checkpointFeedbackHtml,
  checkpointHeading, checkpointDetail, checkpointTakesComposer, optionLetter, cpOptionMark,
  sessionMistakes, toggleOption, dismissCheckpoint, skipCheckpoint, registerCheckpointEl,
  shouldAskSelfAssess, jumpToSettleGate, dismissSettleGate, goAnswerFinishGate, finishHeading,
  replyLabel, openVisualZoom, registerComposerEl, registerKpBtn, registerKpPanel, weightedProgressPct,
} = stage;

/* 滚动容器模板 ref：元素在 LearningTutorStage 里，经回调写回 frame 的 layout ref（时序同 ref 绑定） */
const registerScrollEl = (el: unknown) => { scrollEl.value = el instanceof HTMLElement ? el : null; };


/* ---------- 模板绑定：会话链路 ---------- */
const { boot, retryBoot, toggleWebSupplement, send, sendDirect, retryLast, streamingBubbleIndex, supplementSearching, turnStageHint,
  registerPeerScrollEl, registerImageInputEl,
  supplementPublishedLabel, pendingImages, isImgBroken, markImgBroken, removePendingImage,
  pickImages, onPickImageFiles, onComposerPaste, settleSteps,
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
  completeAndSettle, settleAnyway, continuePractice, goToFeedback, endSession, pauseAndLeave, restart, finishHint,
  goBack, goEvaluation,
} = settlement;
</script>
