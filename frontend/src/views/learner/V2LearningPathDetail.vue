<template>
  <div class="detail v2-page">
    <V2Nav />
    <main class="detail__main">
      <div class="crumbs"><router-link to="/learning-paths" class="crumbs__back">‹ 路径列表</router-link></div>
      <div v-if="loading" class="detail__loading">
        <span class="spinner"></span><p>正在加载路径详情…</p>
      </div>
      <div v-else-if="loadError" class="errorbar">
        路径详情加载失败。<button type="button" class="errorbar__retry" @click="load()">重试</button>
      </div>
      <template v-else-if="path">
        <PathGenerationBar
          :path-offline="pathOffline"
          :lifecycle="lifecycle"
          :lifecycle-failed="lifecycleFailed"
          :retry-copy="retryCopy"
          :can-learn="canLearn"
          :retrying="retrying"
          :gen-progress="genProgress"
          :kc-degraded="kcDegraded"
          :kc-retrying="kcRetrying"
          @retry="doRetry"
          @retry-kc="retryKcMapping"
        />
        <PathHero
          :path-title="pathTitle"
          :hero-description="heroDescription"
          :badge-text="badgeText"
          :badge-cls="badgeCls"
          :topology-label="topologyLabel"
          :topology-hint="topologyHint"
          :lifecycle-preparing="lifecyclePreparing"
          :lifecycle-failed="lifecycleFailed"
          :lesson-count="lessonCount"
          :stage-count="stages.length"
          :current-stage-no="currentStageNo"
          :design-active="designActive"
          :can-learn="canLearn"
          :final-deliverable="finalDeliverable"
          :all-done="allDone"
          :total-tasks="totalTasks"
          :display-percent="displayPercent"
          :current-task="currentTask"
          :rolling-back="rollingBack"
          :rollback-available="rollbackAvailable"
          :has-side-info="hasSideInfo"
          :deadline-text="path.deadlineText || ''"
          @start-learning="goLearn"
          @adjust="openAdjustFromPage"
          @open-side="openSideModal"
          @rollback="confirmRollback"
        />
        <PathStageStrip v-if="stages.length > 3" :stages="stageStripItems" @select="jumpToStage" />
        <div class="detail__grid">
          <PathStagesSection
            :stages="stages"
            :open-stages="openStages"
            :current-task="currentTask"
            :can-learn="canLearn"
            :structural-edit-mode="structuralEditMode"
            :editing-task-id="editingTaskId"
            v-model:insert-title="insertTitle"
            v-model:stage-insert-title="stageInsertTitle"
            :structural-edit-busy="structuralEditBusy"
            :expanded-task-goal-ids="expandedTaskGoalIds"
            :can-edit-task="canEditTask"
            :can-edit-stage="canEditStage"
            :stage-has-running-task="stageHasRunningTask"
            :visible-refs="visibleRefs"
            :hidden-refs="hiddenRefs"
            :ref-label="refLabel"
            :ref-clickable="refClickable"
            :ref-title="refTitle"
            @toggle-stage="toggleStage"
            @toggle-task-goal="toggleTaskGoal"
            @start-learning="goLearn"
            @view-feedback="viewFeedback"
            @open-material-ref="openMaterialRef"
            @exit-structural-edit="exitStructuralEdit"
            @toggle-task-editor="toggleTaskEditor"
            @insert-task-after="insertTaskAfter"
            @insert-task-at-stage-end="insertTaskAtStageEnd"
            @delete-task="deleteTask"
          />
          <PathSideModal
            :side-open="sideOpen"
            :side-zoom="sideZoom"
            :path-materials="pathMaterials"
            :material-chapters="materialChapters"
            v-model:open-material="openMaterial"
            :material-preview="materialPreview"
            :scene-summary="sceneSummary"
            :scene-summary-title="sceneSummaryTitle"
            :scene-rows="sceneRows"
            v-model:intent-open="intentOpen"
            v-model:bg-expanded="bgExpanded"
            :intent-preview="intentPreview"
            :scene-problem-background="sceneProblemBackground"
            :lineage-has-adjustment="lineageHasAdjustment"
            :latest-replan-snapshot="latestReplanSnapshot"
            v-model:lineage-open="lineageOpen"
            :lineage-rows="lineageRows"
            :lineage-preview="lineagePreview"
            :lineage-source-path-id="lineageSourcePathId"
            :lineage-created-at="lineageCreatedAt"
            @close="closeSideModal"
            @open-material-reader="openMaterialReader"
            @close-material-preview="closeMaterialPreview"
          />
        </div>
      </template>
    </main>

    <!-- 调整路径弹窗：Teleport 到 body，避免过渡层的层叠上下文把 z-index 困住。 -->
    <PathAdjustDialog
      v-model:adjust-mode="adjustMode"
      :adjust-dialog-open="adjustDialogOpen"
      :has-learning-progress="hasLearningProgress"
      :adjust-entry-allowed="adjustEntryAllowed"
      :adjust-entry-block-reason="adjustEntryBlockReason"
      :is-recommended-entry="isRecommendedEntry"
      :blocking-sessions="blockingSessions"
      :clearing-sessions="clearingSessions"
      :retrying-after-clear="retryingAfterClear"
      :session-status-label="sessionStatusLabel"
      :reshape-scope-usable="reshapeScopeUsable"
      :reshape-single-scope="reshapeSingleScope"
      :first-open-stage-no="firstOpenStageNo"
      v-model:adjust-scope="adjustScope"
      v-model:adjust-from-stage="adjustFromStage"
      :rest-scope-equals-rebuild="restScopeEqualsRebuild"
      :reshape-from-options="reshapeFromOptions"
      :reshape-from-stage-options="reshapeFromStageOptions"
      v-model:adjust-text="adjustText"
      :adjust-placeholder="adjustPlaceholder"
      :adjust-confirm-text="adjustConfirmText"
      :adjusting="adjusting"
      :ai-advice="aiAdvice"
      :ai-advice-signal="aiAdviceSignal"
      :ai-recommendation-text="aiRecommendationText"
      :ai-action-text="aiActionText"
      :ai-priority-text="aiPriorityText"
      :ai-scope-text="aiScopeText"
      :ai-reason-labels="aiReasonLabels"
      :ai-struggling-concepts="aiStrugglingConcepts"
      :rollback-available="rollbackAvailable"
      :rolling-back="rollingBack"
      @close="adjustDialogOpen = false"
      @select-mode="selectAdjustMode"
      @enter-structural-edit="enterStructuralEdit"
      @submit="submitAdjust"
      @confirm-ai="confirmAiAdvice"
      @dismiss-ai="dismissAiAdvice"
      @rollback="confirmRollback"
      @clear-session="clearSessionAndRetry"
      @clear-all-sessions="clearAllSessionsAndRetry"
      @dismiss-blocking="dismissBlockingSessions"
    />

    <!-- 全文阅读弹窗：正文经 markdown 渲染，打开即滚到用户点的那一章。 -->
    <PathMaterialReader :reader="reader" @close="closeMaterialReader" />

    <div class="detail__foot">
      <div class="detail__ai-note"><AiContentNote /></div>
      <V2Footer />
    </div>
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, watch } from 'vue';
import V2Nav from './V2Nav.vue';
import V2Footer from './V2Footer.vue';
import AiContentNote from '@/components/AiContentNote.vue';
import PathStageStrip from '@/components/learning/PathStageStrip.vue';
import PathGenerationBar from './path-detail/PathGenerationBar.vue';
import PathHero from './path-detail/PathHero.vue';
import PathStagesSection from './path-detail/PathStagesSection.vue';
import PathSideModal from './path-detail/PathSideModal.vue';
import PathAdjustDialog from './path-detail/PathAdjustDialog.vue';
import PathMaterialReader from './path-detail/PathMaterialReader.vue';
import { usePathDetailData } from './path-detail/usePathDetailData';
import { usePathStagesView } from './path-detail/usePathStagesView';
import { usePathAdjust } from './path-detail/usePathAdjust';
import { usePathStructuralEdit } from './path-detail/usePathStructuralEdit';
import { usePathSideInfo } from './path-detail/usePathSideInfo';
import { usePathNavigation } from './path-detail/usePathNavigation';
import { stageHasRunningTask } from './path-detail/pathDetailView';
import './path-detail/path-detail.css';

const data = usePathDetailData();
const {
  path,
  lifecycle,
  genProgress,
  loading,
  loadError,
  retrying,
  openStages,
  pathTitle,
  kcDegraded,
  kcRetrying,
  retryKcMapping,
  stages,
  lifecycleFailed,
  designActive,
  lifecyclePreparing,
  pathOffline,
  canLearn,
  rollbackAvailable,
  rollingBack,
  latestReplanSnapshot,
  refreshRollbackAvailability,
  confirmRollback,
  lineageOpen,
  lineageHasAdjustment,
  lineageCreatedAt,
  lineageRows,
  lineagePreview,
  lineageSourcePathId,
  retryCopy,
  doRetry,
  adjustQueryRequested,
  load,
  schedulePoll,
} = data;

const view = usePathStagesView(
  path,
  lifecycle,
  stages,
  canLearn,
  lifecycleFailed,
  pathOffline,
  openStages,
);
const {
  heroDescription,
  finalDeliverable,
  topologyLabel,
  topologyHint,
  totalTasks,
  displayPercent,
  allDone,
  currentTask,
  currentStageNo,
  toggleStage,
  expandedTaskGoalIds,
  toggleTaskGoal,
  lessonCount,
  hasLearningProgress,
  stageStripItems,
  jumpToStage,
  badgeText,
  badgeCls,
} = view;

const side = usePathSideInfo({ path, lineageHasAdjustment });
const {
  pathMaterials,
  materialChapters,
  refLabel,
  refClickable,
  refTitle,
  materialPreview,
  visibleRefs,
  hiddenRefs,
  openMaterial,
  reader,
  openMaterialRef,
  closeMaterialReader,
  openMaterialReader,
  sceneSummary,
  sceneSummaryTitle,
  sceneRows,
  bgExpanded,
  intentOpen,
  sideOpen,
  sideZoom,
  hasSideInfo,
  openSideModal,
  closeSideModal,
  sceneProblemBackground,
  intentPreview,
} = side;

function closeMaterialPreview() {
  materialPreview.value = { ...materialPreview.value, open: false };
}

const adjust = usePathAdjust({
  pathId: data.pathId,
  path,
  stages,
  hasLearningProgress,
  load,
  schedulePoll,
  refreshRollbackAvailability,
});
const {
  adjustEntryAllowed,
  adjustEntryBlockReason,
  isRecommendedEntry,
  adjustDialogOpen,
  adjustText,
  adjusting,
  adjustMode,
  adjustScope,
  adjustFromStage,
  blockingSessions,
  clearingSessions,
  retryingAfterClear,
  reshapeFromOptions,
  reshapeFromStageOptions,
  firstOpenStageNo,
  restScopeEqualsRebuild,
  reshapeScopeUsable,
  reshapeSingleScope,
  adjustPlaceholder,
  adjustConfirmText,
  selectAdjustMode,
  openAdjustDialog,
  openAdjustForQuery,
  submitAdjust,
  clearSessionAndRetry,
  clearAllSessionsAndRetry,
  dismissBlockingSessions,
  sessionStatusLabel,
  aiAdvice,
  aiAdviceSignal,
  aiRecommendationText,
  aiActionText,
  aiPriorityText,
  aiScopeText,
  aiReasonLabels,
  aiStrugglingConcepts,
  confirmAiAdvice,
  dismissAiAdvice,
} = adjust;

const structural = usePathStructuralEdit({
  path,
  pathId: data.pathId,
  stages,
  openStages,
  load,
  closeAdjustDialog: () => {
    adjustDialogOpen.value = false;
    adjustMode.value = null;
  },
});
const {
  structuralEditMode,
  editingTaskId,
  insertTitle,
  structuralEditBusy,
  stageInsertTitle,
  enterStructuralEdit,
  exitStructuralEdit,
  canEditTask,
  canEditStage,
  insertTaskAtStageEnd,
  toggleTaskEditor,
  insertTaskAfter,
  deleteTask,
} = structural;

function openAdjustFromPage() {
  if (structuralEditMode.value) exitStructuralEdit();
  openAdjustDialog();
}

watch(adjustQueryRequested, (requested) => {
  if (!requested) return;
  adjustQueryRequested.value = false;
  if (structuralEditMode.value) exitStructuralEdit();
  openAdjustForQuery();
});

const { goLearn, viewFeedback } = usePathNavigation(data.pathId, path);

/** 4K 档位切换/窗口拉伸时，弹层的补偿缩放要跟着页面走（弹层开着才需要） */
function onWindowResize() {
  if (sideOpen.value) side.syncSideZoom();
}

onMounted(() => {
  void load();
  window.addEventListener('resize', onWindowResize);
});
onBeforeUnmount(() => window.removeEventListener('resize', onWindowResize));
</script>
