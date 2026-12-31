<template>
  <section class="tutor" :class="{ 'tutor--phase': !!(lessonPhase || currentBoard) }">
    <!-- 课堂契约卡（2026-11-19）只留管理端/结算逻辑。
         2026-11-25 学生端撤除：支线额度、已验证券、独立答对数都是内部状态机遥测，
         对来学哲学的人是考核压力，不是课堂内容。 -->

    <div :ref="registerScrollEl" class="tutor__scroll" :class="{ 'tutor__scroll--intro': introLayout, 'tutor__scroll--phase': !!(lessonPhase || currentBoard) }" @scroll="emit('updateNearBottom')">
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
        @scroll-to-phase="emit('scrollToPhase', $event)"
        @update:gaps-open="emit('update:gapsOpen', $event)"
        @update:mistakes-open="emit('update:mistakesOpen', $event)"
        @update:kp-open="emit('update:kpOpen', $event)"
        @update:kp-view="emit('update:kpView', $event)"
        @update:kp-selected="emit('update:kpSelected', $event)"
        @open-board="emit('update:boardOpen', true)"
        @gaps-send="emit('gapsSend', $event)"
      />

      <!-- 2026-12-18 用户走查：开场景 / 续课条放在滚动区、要点条之后——要点条始终置顶，
           不再被 relearn / recap / 续课提示把上方区域撑开；场景随正文一起滚动。 -->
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
        @start="emit('start')"
        @restart="emit('restart')"
        @update:scene-collapsed="emit('update:sceneCollapsed', $event)"
      />

      <!-- 恢复进度提示：2026-12-12 头部收口——不再占页头下第三块卡片，
           改为正文顶部一条细提示，随内容滚走。按钮文案跟会话末尾状态走。 -->
      <div v-if="resumedNotice" class="tutor__resume">
        <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M13 2 4.5 13.5H11L9.5 22 19 9.5h-6.5L13 2z"/></svg>
        <span class="tutor__resume-text" title="已恢复上次学习进度">已恢复进度</span>
        <button type="button" class="tutor__resume-go" :disabled="typing || actionBusy" @click="emit('resumeFromBanner')">
          <span v-if="typing" class="spinner spinner--sm"></span>
          {{ resumeBannerLabel }}
        </button>
        <button type="button" class="tutor__resume-restart" @click="emit('restart')">重新开始</button>
        <button type="button" class="tutor__resume-close" aria-label="关闭提示" @click="emit('update:resumedNotice', false)">
          <svg viewBox="0 0 24 24" width="10" height="10"><path fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" d="M6 6l12 12M18 6L6 18"/></svg>
        </button>
      </div>
      <LearningBoardModal
        :board-open="boardOpen"
        :current-board="currentBoard"
        :board-focus-segment="boardFocusSegment"
        :board-zoom-width="boardZoomWidth"
        @close="emit('update:boardOpen', false)"
      />
      <LearningMessageList
        :editing-text="editingText" @update:editing-text="emit('update:editingText', $event)"
        :opening-material-expanded="openingMaterialExpanded" @update:opening-material-expanded="emit('update:openingMaterialExpanded', $event)"
        :msgs="msgs"
        :editing-msg-id="editingMsgId"
        :highlighted-msg-id="highlightedMsgId"
        :hovered-msg-id="hoveredMsgId"
        :opening-material="openingMaterial"
        :rail-shows-material="railShowsMaterial"
        :is-short-opening-material="isShortOpeningMaterial"
        :is-long-opening-material="isLongOpeningMaterial"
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
        @start-edit="emit('startEdit', $event)"
        @save-edit="emit('saveEdit', $event)"
        @cancel-edit="emit('cancelEdit')"
        @open-visual-zoom="emit('openVisualZoom', $event)"
        @mark-img-broken="forwardMarkImgBroken"
        @bubble-enter="emit('bubbleEnter', $event)"
        @bubble-leave="emit('bubbleLeave')"
        @code-copy="emit('codeCopy', $event)"
        @open-supplement="emit('openSupplement', $event)"
        @copy-message="emit('copyMessage', $event)"
        @regenerate="emit('regenerateMessage', $event)"
        @feedback="forwardSendMessageFeedback"
        @retry-last="emit('retryLast')"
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
        <span class="msg__chip msg__chip--turnstate"><i aria-hidden="true"></i>{{ supplementSearching === '你发来的链接' ? '正在读取你发来的链接…' : (supplementSearching ? `正在查阅外部资料：${supplementSearching}…` : (turnStageHint || '本回合仍在生成…')) }}</span>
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
            @click="emit('sendDirect', q)"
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
      @click="emit('jumpToBottom')"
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
          @click="emit('sendDirect', q)"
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
          @click="emit('sendDirect', a.message)"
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
        @accept="emit('acceptClosure')"
        @decline="emit('declineClosure')"
      />
    </Transition>

    <!-- 检查点 -->
    <Transition name="cp">
      <LearningCheckpointCard
        v-if="checkpoint && !completed"
        :answer-text="answerText" @update:answer-text="emit('update:answerText', $event)"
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
        @skip="emit('skipCheckpoint')"
        @toggle-option="emit('toggleOption', $event)"
        @submit="emit('submitCheckpointFromUi')"
        @dismiss="emit('dismissCheckpoint')"
        @open-peer="emit('openPeerByUser')"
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
          <button type="button" class="gate__go" @click="emit('jumpToSettleGate')">{{ settleBlock.actionLabel }}</button>
          <!-- 活力兜底（2026-11-03 真人走查）：这位老师每轮都以提问收尾，「末问未答」不是学员的
               动作能满足的状态——连答 4 轮才等到一次不问的回应，期间结算一直被拒。
               给一颗明确的确认按钮：点了照样结算，那一问会被写进总结的「待验证」清单。
               只在末问这一类门禁上出现（未答小测/末次检查答错仍硬拦，那些学员自己能解决）。 -->
          <button
            v-if="settleBlock.code === 'FINALIZATION_OPEN_QUESTION'"
            type="button"
            class="gate__still"
            @click="emit('settleAnyway')"
          >仍然完成结算</button>
          <!-- 持久出口（2026-11-21）：所有收束门禁都给同一颗「结束学习（不计入完成）」。
               服务端 end_only 以 allowOpenQuestion 豁免全部收束判据，任何门禁下都可用——
               不再让「结束学习」只存在于某一类 409 的说明文字里。 -->
          <button
            type="button"
            class="gate__end"
            :disabled="finalizing || actionBusy"
            @click="emit('endSession')"
          >{{ END_WITHOUT_FINISH_LABEL }}</button>
          <button type="button" class="gate__close" aria-label="关闭提示" @click="emit('dismissSettleGate')"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" style="display:block"><path d="M18 6 6 18M6 6l12 12" /></svg></button>
        </div>
      </div>
    </Transition>

    <!-- 结束提示：完成条件已满足时，不让「可以收课了」只藏在页头一颗小按钮里。
         门禁/结算浮层出现时让位，避免同一屏三条指令抢焦点。 -->
    <Transition name="gate-pop">
      <ReadyBanner
        v-if="showReadyBanner"
        :blocked="lessonReport?.met === false"
        :title="lessonReport?.met === false ? '本节已到收束，仍可完成并结算' : (allKpMastered ? '本节知识点已全部掌握' : '本节目标已达成')"
        :text="lessonReport?.met === false ? finishBlockedText : ''"
        action-label="完成本节"
        @action="lessonReport?.met === false ? emit('settleAnyway') : emit('completeAndSettle')"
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
        :secondary-label="END_WITHOUT_FINISH_LABEL"
        :secondary-disabled="finalizing || actionBusy"
        @action="emit('continuePractice')"
        @secondary="emit('endSession')"
      />
    </Transition>

    <LearningSettleOverlay
      :finalizing="finalizing"
      :settle-steps="settleSteps"
    />

    <LearningComposer
      :input="input" @update:input="emit('update:input', $event)"
      :checkpoint-takes-composer="checkpointTakesComposer"
      :pending-images="pendingImages"
      :completed="completed"
      :finalizing="finalizing"
      :typing="typing"
      :checkpoint-pending="checkpointPending"
      :checkpoint="checkpoint"
      :exit-ticket="exitTicket"
      :peer-unread="peerUnread" :peer-open="peerOpen"
      :register-image-input-el="registerImageInputEl"
      :register-composer-el="registerComposerEl"
      @send="emit('send')"
      @stop="emit('stopGeneration')"
      @pick-images="emit('pickImages')"
      @pick-image-files="emit('pickImageFiles', $event)"
      @paste="emit('composerPaste', $event)"
      @remove-pending-image="emit('removePendingImage', $event)"
      @open-peer="emit('openPeerByUser')"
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
      :truth-table="evidenceTruthTable"
      :mastered-count="displayMasteredCount" :total-count="knowledgePoints.length" :independent-progress-label="independentProgressLabel"
      :contract-parking-lot="contractParkingLot"
      :is-dialogue-phase="isDialoguePhase"
      :lesson-phase="lessonPhase"
      :evaluation-url="evaluationUrl"
      :is-review-mode="isReviewMode"
      :extension-mode="extensionMode"
      :evaluation-redirect-left="evaluationRedirectLeft"
      @go-evaluation="emit('goEvaluation')"
      @start-extension="emit('startExtension')"
      @back="emit('back')"
      @cancel-redirect="emit('cancelRedirect')"
      @refresh-evidence="emit('refreshEvidence')"
    />
  </section>
</template>

<script setup lang="ts">
/**
 * 课堂主体舞台（`V2LearningPage.vue` 模板第二刀，2026-12-15）。
 *
 * 原 `V2LearningPage.vue` 里 `.tutor` 那一整段（386 行：开场卡 → 阶段条 → 消息流 → 续课条 →
 * 小测卡 → 结算门禁 → 完成浮层 → 输入区）整块搬到这里，DOM 结构、class、顺序与属性一字未改。
 *
 * 边界：
 *  - 状态与全部动作仍归父页面（runtime 容器 + 6 个域组合式），本组件只负责「摆」；
 *  - 只接收扁平 props（类型直接取自各域组合式的返回值，模板里传的是已解包的值），
 *    所有交互以 emit 回抛，父页面处理的仍是原来的那几个函数；
 *  - 唯一被父级脚本直接使用的模板 ref 是滚动容器 `scrollEl`：这里用 `:ref="registerScrollEl"`
 *    把元素交回父级 layout（与 registerCheckpointEl / registerComposerEl 同一约定），
 *    时序与原先 `ref="scrollEl"` 完全一致。
 */
import ClosureCard from './learning/ClosureCard.vue';
import LearningBoardModal from './learning/LearningBoardModal.vue';
import LearningCheckpointCard from './learning/LearningCheckpointCard.vue';
import LearningComposer from './learning/LearningComposer.vue';
import LearningFinishOverlay from './learning/LearningFinishOverlay.vue';
import LearningLessonBar from './learning/LearningLessonBar.vue';
import LearningMessageList from './learning/LearningMessageList.vue';
import LearningOpeningScene from './learning/LearningOpeningScene.vue';
import LearningSettleOverlay from './learning/LearningSettleOverlay.vue';
import ReadyBanner from './learning/ReadyBanner.vue';
import { END_WITHOUT_FINISH_LABEL } from './closureGate';
import { isMastered, kpCls, kpStatusText } from './learningKp';
import type { UnwrapRef } from 'vue';
import type { ChatMsg } from './learningChat';
import type { LearningPageRuntime } from './learningPageRuntime';
import type { LearningPageStage } from './useLearningPageStage';
import type { LearningPageSession } from './useLearningPageSession';
import type { LearningPageResume } from './useLearningPageResume';
import type { LearningPageTurn } from './useLearningPageTurn';
import type { LearningPageSettlement } from './useLearningPageSettlement';
/** 各域组合式返回值的解包映射：模板里 props 收到的就是解包后的值 */
type PageValues = { [K in keyof LearningPageRuntime]: UnwrapRef<LearningPageRuntime[K]> }
  & { [K in keyof LearningPageStage]: UnwrapRef<LearningPageStage[K]> }
  & { [K in keyof LearningPageSession]: UnwrapRef<LearningPageSession[K]> }
  & { [K in keyof LearningPageResume]: UnwrapRef<LearningPageResume[K]> }
  & { [K in keyof LearningPageTurn]: UnwrapRef<LearningPageTurn[K]> }
  & { [K in keyof LearningPageSettlement]: UnwrapRef<LearningPageSettlement[K]> };
defineProps<{
  actionBusy: PageValues['actionBusy']; allKpMastered: PageValues['allKpMastered'];
  answerText: PageValues['answerText']; boardFocusSegment: PageValues['boardFocusSegment'];
  boardOpen: PageValues['boardOpen']; boardZoomWidth: PageValues['boardZoomWidth'];
  canEditMessage: PageValues['canEditMessage']; checkpoint: PageValues['checkpoint'];
  checkpointAttention: PageValues['checkpointAttention'];
  checkpointDetail: PageValues['checkpointDetail'];
  checkpointFeedback: PageValues['checkpointFeedback'];
  checkpointFeedbackHtml: PageValues['checkpointFeedbackHtml'];
  checkpointHeading: PageValues['checkpointHeading'];
  checkpointPassed: PageValues['checkpointPassed'];
  checkpointPending: PageValues['checkpointPending'];
  checkpointStreaming: PageValues['checkpointStreaming'];
  checkpointSubmitting: PageValues['checkpointSubmitting'];
  checkpointTakesComposer: PageValues['checkpointTakesComposer'];
  checkpointUnavailable: PageValues['checkpointUnavailable'];
  closureFacts: PageValues['closureFacts']; closureProposal: PageValues['closureProposal'];
  closureVisible: PageValues['closureVisible']; completed: PageValues['completed'];
  confirmCheck: PageValues['confirmCheck']; confusionDeltas: PageValues['confusionDeltas'];
  contractCoreKcs: PageValues['contractCoreKcs'];
  contractCoveredCount: PageValues['contractCoveredCount'];
  contractParkingLot: PageValues['contractParkingLot']; cpOptionMark: PageValues['cpOptionMark'];
  currentBoard: PageValues['currentBoard']; currentSegmentTitle: PageValues['currentSegmentTitle'];
  displayMasteredCount: PageValues['displayMasteredCount'];
  editingMsgId: PageValues['editingMsgId']; editingText: PageValues['editingText'];
  evaluationRedirectLeft: PageValues['evaluationRedirectLeft'];
  evaluationUrl: PageValues['evaluationUrl']; exitTicket: PageValues['exitTicket'];
  extensionMode: PageValues['extensionMode']; finalizing: PageValues['finalizing'];
  finishAction: PageValues['finishAction']; finishBlockedText: PageValues['finishBlockedText'];
  finishBlockedTitle: PageValues['finishBlockedTitle']; finishHeading: PageValues['finishHeading'];
  finishStats: PageValues['finishStats']; formatMessage: PageValues['formatMessage'];
  gapKcCount: PageValues['gapKcCount']; gapKcSet: PageValues['gapKcSet'];
  gapsOpen: PageValues['gapsOpen']; graphEdges: PageValues['graphEdges'];
  graphError: PageValues['graphError']; graphLoading: PageValues['graphLoading'];
  graphMeta: PageValues['graphMeta']; graphNodes: PageValues['graphNodes'];
  highlightedMsgId: PageValues['highlightedMsgId']; hoveredMsgId: PageValues['hoveredMsgId'];
  htmlFor: PageValues['htmlFor']; independentProgressLabel: PageValues['independentProgressLabel'];
  inlineFigures: PageValues['inlineFigures']; input: PageValues['input'];
  introLayout: PageValues['introLayout']; isDialoguePhase: PageValues['isDialoguePhase'];
  isImgBroken: PageValues['isImgBroken'];
  isLongOpeningMaterial: PageValues['isLongOpeningMaterial'];
  isReviewMode: PageValues['isReviewMode'];
  isShortOpeningMaterial: PageValues['isShortOpeningMaterial'];
  knowledgePoints: PageValues['knowledgePoints']; kpGraphTheme: PageValues['kpGraphTheme'];
  kpHighlightIds: PageValues['kpHighlightIds']; kpLeft: PageValues['kpLeft'];
  kpOpen: PageValues['kpOpen']; kpSelected: PageValues['kpSelected']; kpView: PageValues['kpView'];
  lastAiIndex: PageValues['lastAiIndex']; lessonAnchor: PageValues['lessonAnchor'];
  lessonContract: PageValues['lessonContract']; lessonPhase: PageValues['lessonPhase'];
  lessonReport: PageValues['lessonReport']; mistakesOpen: PageValues['mistakesOpen'];
  evidenceTruthTable: PageValues['evidenceTruthTable'];
  msgs: PageValues['msgs']; nearBottom: PageValues['nearBottom'];
  onKpViewKeydown: PageValues['onKpViewKeydown'];
  openingMaterial: PageValues['openingMaterial'];
  openingMaterialExpanded: PageValues['openingMaterialExpanded'];
  openingQuestion: PageValues['openingQuestion']; openingScene: PageValues['openingScene'];
  openingSceneDone: PageValues['openingSceneDone']; optionLetter: PageValues['optionLetter'];
  pathId: PageValues['pathId']; peerOpen: PageValues['peerOpen']; peerUnread: PageValues['peerUnread'];
  pendingImages: PageValues['pendingImages']; phaseModeBadge: PageValues['phaseModeBadge'];
  phaseSteps: PageValues['phaseSteps']; postQuizReplies: PageValues['postQuizReplies'];
  quickReplies: PageValues['quickReplies']; railShowsMaterial: PageValues['railShowsMaterial'];
  registerCheckpointEl: PageValues['registerCheckpointEl'];
  registerComposerEl: PageValues['registerComposerEl'];
  registerImageInputEl: PageValues['registerImageInputEl'];
  registerKpBtn: PageValues['registerKpBtn']; registerKpPanel: PageValues['registerKpPanel'];
  resumeWhere: PageValues['resumeWhere']; resumedNotice: PageValues['resumedNotice'];
  sceneCollapsed: PageValues['sceneCollapsed']; sceneDefaultTitle: PageValues['sceneDefaultTitle'];
  sceneLead: PageValues['sceneLead']; sceneMasteryWarn: PageValues['sceneMasteryWarn'];
  scenePrimaryText: PageValues['scenePrimaryText']; sceneSummary: PageValues['sceneSummary'];
  sceneTag: PageValues['sceneTag']; sceneUnresolved: PageValues['sceneUnresolved'];
  selectedOptions: PageValues['selectedOptions']; sessionMistakes: PageValues['sessionMistakes'];
  settleBlock: PageValues['settleBlock']; settleSteps: PageValues['settleSteps'];
  shouldAskSelfAssess: PageValues['shouldAskSelfAssess'];
  showFinishBlocked: PageValues['showFinishBlocked'];
  showReadyBanner: PageValues['showReadyBanner'];
  streamingBubbleIndex: PageValues['streamingBubbleIndex'];
  supplementPublishedLabel: PageValues['supplementPublishedLabel'];
  switchKpToGraph: PageValues['switchKpToGraph']; toggleKp: PageValues['toggleKp'];
  typing: PageValues['typing']; weightedProgressPct: PageValues['weightedProgressPct'];
  wrapupText: PageValues['wrapupText'];
  /** 把滚动容器元素交回父级 layout（模板 ref 下沉的桥） */
  replyLabel: PageValues['replyLabel'];
  resumeBannerLabel: PageValues['resumeBannerLabel'];
  supplementSearching: PageValues['supplementSearching'];
  turnStageHint: PageValues['turnStageHint'];
  registerScrollEl: (el: unknown) => void;
}>();
const emit = defineEmits<{
  start: [];
  restart: [];
  'update:sceneCollapsed': [value: PageValues['sceneCollapsed']];
  updateNearBottom: [];
  scrollToPhase: [phase: Parameters<LearningPageStage['scrollToPhase']>[0]];
  'update:gapsOpen': [value: PageValues['gapsOpen']];
  'update:mistakesOpen': [value: PageValues['mistakesOpen']];
  'update:kpOpen': [value: PageValues['kpOpen']];
  'update:kpView': [value: PageValues['kpView']];
  'update:kpSelected': [value: PageValues['kpSelected']];
  'update:boardOpen': [value: PageValues['boardOpen']];
  gapsSend: [text: Parameters<LearningPageSession['onGapsSend']>[0]];
  resumeFromBanner: [];
  'update:resumedNotice': [value: PageValues['resumedNotice']];
  'update:editingText': [value: PageValues['editingText']];
  'update:openingMaterialExpanded': [value: PageValues['openingMaterialExpanded']];
  startEdit: [m: Parameters<LearningPageTurn['startEdit']>[0]];
  saveEdit: [m: Parameters<LearningPageTurn['saveEdit']>[0]];
  cancelEdit: [];
  openVisualZoom: [img: Parameters<LearningPageStage['openVisualZoom']>[0]];
  markImgBroken: [id: string | undefined, index: number];
  bubbleEnter: [id: Parameters<LearningPageTurn['onBubbleEnter']>[0]];
  bubbleLeave: [];
  codeCopy: [event: Parameters<LearningPageStage['onCodeCopy']>[0]];
  openSupplement: [supplement: Parameters<LearningPageStage['openSupplement']>[0]];
  copyMessage: [text: Parameters<LearningPageTurn['copyMessage']>[0]];
  regenerateMessage: [m: Parameters<LearningPageTurn['regenerateMessage']>[0]];
  sendMessageFeedback: [m: ChatMsg, up: boolean];
  retryLast: [];
  sendDirect: [text: Parameters<LearningPageSession['sendDirect']>[0]];
  jumpToBottom: [];
  acceptClosure: [];
  declineClosure: [];
  'update:answerText': [value: PageValues['answerText']];
  skipCheckpoint: [];
  toggleOption: [id: Parameters<LearningPageStage['toggleOption']>[0]];
  submitCheckpointFromUi: [];
  dismissCheckpoint: [];
  openPeerByUser: [];
  jumpToSettleGate: [];
  settleAnyway: [];
  endSession: [];
  dismissSettleGate: [];
  completeAndSettle: [];
  goAnswerFinishGate: [];
  continuePractice: [];
  'update:input': [value: PageValues['input']];
  send: [];
  stopGeneration: [];
  pickImages: [];
  pickImageFiles: [event: Parameters<LearningPageSession['onPickImageFiles']>[0]];
  composerPaste: [event: Parameters<LearningPageSession['onComposerPaste']>[0]];
  removePendingImage: [id: Parameters<LearningPageSession['removePendingImage']>[0]];
  goEvaluation: [];
  startExtension: [];
  back: [];
  cancelRedirect: [];
  refreshEvidence: [];
}>();
/* 多参事件（mark-img-broken / feedback）在模板内联 `$event` 只能拿到首参，
   这里显式转发全部参数，保证父级 handler 收到的参数与拆前逐一相同。 */
function forwardMarkImgBroken(id: string | undefined, index: number) {
  emit('markImgBroken', id, index);
}
function forwardSendMessageFeedback(m: ChatMsg, up: boolean) {
  emit('sendMessageFeedback', m, up);
}
</script>
