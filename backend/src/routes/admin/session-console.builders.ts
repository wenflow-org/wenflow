export {
  TERMINAL_TEACHING_STATUSES,
  parseJsonSafe,
  type ConsoleMessage,
  normalizeRole,
  teachingMessages,
  goalMessages,
  goalStageReady,
  goalConfidence,
} from './session-console.builders.shared';

export {
  goalUnderstandingView,
  goalLearnerProfileView,
  goalProposalView,
  knowledgePointStates,
  evaluationView,
  controlStateView,
  shadowEvaluationView,
  wrapupView,
  checkpointHistoryView,
  extensionRuntimeView,
  lessonPhaseView,
} from './session-console.views.builders';

export {
  buildMilestonesView,
  resolvePathView,
  buildEvaluationSummary,
  type TimelineEntry,
  buildTimeline,
  referencedMaterialKeys,
  materialSummaries,
  learnerBlock,
} from './session-console.timeline.builders';
