import {
  CognitiveProfile,
  BehavioralBaseline,
  LearningState,
  LearningPreferences,
  EmotionalProfile,
  InteractionHistory,
  LearnerNarrativeInsights,
  LearnerCurriculumControls,
} from './types';

export function observedFieldKeys(obj: unknown, truthyOnly = false): string[] {
  if (!obj || typeof obj !== 'object') return [];
  const record = obj as Record<string, unknown>;
  return Object.keys(record).filter((key) => {
    const value = record[key];
    return truthyOnly ? !!value : value !== undefined && value !== null && value !== '';
  });
}

/**
 * 互动历史里主题/概念列表的服务端上限（前端再截 8 条展示）。
 */
export const MAX_HISTORY_LABELS = 8;
/** 「已掌握概念」判定阈值（memory_traces.masteryScore 0-1；实测 >=0.8 与 stability=stable 数量相当）。 */
export const MASTERED_SCORE_THRESHOLD = 0.8;

export type LooseJson = Record<string, unknown>;

/** 目标对话 understanding 载荷中本聚合器实际读取的字段。 */
export interface GoalUnderstandingPayload {
  cognitive_profile?: {
    metacognition_level?: string;
    thinking_style?: string;
    confusion_pattern?: string;
    prior_knowledge_structure?: string;
    self_assessment_accuracy?: string;
  };
  learning_style?: { preferred_format?: string; theory_vs_practice?: string };
  emotional_profile?: { motivation_trigger?: string; urgency_level?: string; confidence_level?: string };
  available_resources?: { time_budget?: string; time_horizon?: string };
  background?: { current_level?: string; available_time?: string };
  current_baseline?: { level?: string };
  real_problem?: string;
  surface_goal?: string;
  motivation?: string;
  background_experience?: string | string[];
  pain_points?: string[];
  learning_signal?: unknown;
}

/** JSON 字符串安全解析（凭证/脏数据不抛）。 */
export function safeParseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as T) : fallback;
  } catch {
    return fallback;
  }
}

/** 旧列 messages 的数组长度（非数组/解析失败按 0，口径同会话列表侧表回退）。 */
export function legacyMessageCount(raw: string | null | undefined): number {
  if (!raw) return 0;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.length : 0;
  } catch {
    return 0;
  }
}

export const DEFAULT_COGNITIVE: CognitiveProfile = {
  metacognitionLevel: 'medium',
  thinkingStyle: 'mixed',
  confusionPattern: 'none',
  priorKnowledgeStructure: 'blank',
  selfAssessmentAccuracy: 'accurate'
};

export const DEFAULT_BEHAVIORAL: BehavioralBaseline = {
  avgResponseTime: 10,
  avgMessageLength: 50,
  avgInteractionInterval: 5,
  engagementLevel: 0.5,
  consistencyScore: 0.5
};

export const DEFAULT_LEARNING_STATE: LearningState = {
  ktl: 0,
  lf: 0,
  lss: 0,
  lsb: 0,
  masteryByTopic: {},
  recentProgress: 'stable',
  streak: 0
};

export const DEFAULT_PREFERENCES: LearningPreferences = {
  preferredStyle: 'mixed',
  theoryVsPractice: 'balanced',
  sessionLength: 'medium',
  preferredDifficulty: 'medium',
  prefersHints: true
};

export const DEFAULT_EMOTIONAL: EmotionalProfile = {
  motivationTrigger: 'interest',
  urgencyLevel: 'medium',
  confidenceLevel: 'moderate',
  frustrationTolerance: 0.5,
  rewardSensitivity: 'medium'
};

export const DEFAULT_HISTORY: InteractionHistory = {
  totalSessions: 0,
  totalMessages: 0,
  avgSessionDuration: 0,
  topicsExplored: [],
  conceptsStruggled: [],
  conceptsMastered: []
};

export const DEFAULT_NARRATIVE_INSIGHTS: LearnerNarrativeInsights = {
  goalNarrative: '',
  backgroundContextNote: '',
  motivationNarrative: '',
  timeConstraintNote: '',
  selfAssessmentNote: '',
  contentReceptionPattern: '',
  practicePreferenceNote: '',
  frictionPatternNote: '',
  effectiveTeachingPattern: '',
  supportStyleNote: '',
  taskGranularityNote: ''
};

export const DEFAULT_CURRICULUM_CONTROLS: LearnerCurriculumControls = {
  progressionStrategyNote: '默认采用平衡推进：先建立理解，再用小任务验证，再逐步扩展。'
};

