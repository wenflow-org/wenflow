/**
 * 故事当次学习需求解析。
 *
 * 顶层模型：虚拟人（稳定人设）→ 多故事（产生学习需求）→ 经 Goal 对话传递 → 正式 Path。
 * Path 本身不读 story；只消费 Goal 的 description / handoff。
 * 因此故事需求必须在 Goal 入口（开场发言 = conversation.description）传对。
 */

export type StoryDemandSource =
  | 'story.visibleOpening'
  | 'story.goalSeed.surfaceGoal'
  | 'story.triggerEvent'
  | 'story.outline'
  | 'profile.learningGoal'
  | 'none';

export interface StoryDemandResolution {
  /** 进入正式 Goal 对话的首条用户诉求 / conversation.description */
  text: string;
  source: StoryDemandSource;
  storyId: string | null;
  surfaceGoal: string | null;
  realProblem: string | null;
}

function asText(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.trim();
}

interface StoryDemandRecord {
  storyId?: unknown;
  id?: unknown;
  visibleOpening?: unknown;
  triggerEvent?: unknown;
  storyTriggerEvent?: unknown;
  outline?: unknown;
  storyOutline?: unknown;
  goalSeed?: unknown;
  surfaceGoal?: unknown;
  realProblem?: unknown;
}

function asStoryRecord(value: unknown): StoryDemandRecord | null {
  return value && typeof value === 'object' ? value as StoryDemandRecord : null;
}

function pickGoalSeed(story: StoryDemandRecord | null): { surfaceGoal: string; realProblem: string } {
  const seed = asStoryRecord(story?.goalSeed);
  return {
    surfaceGoal: asText(seed?.surfaceGoal),
    realProblem: asText(seed?.realProblem),
  };
}

/**
 * 从会话绑定的故事上下文解析「当次」学习诉求。
 * 优先级：可见开场 → 故事表面目标 → 真实问题 → 触发事件/大纲 → 画像长期倾向（兜底）。
 */
export function resolveStorySessionDemand(params: {
  story?: unknown | null;
  profileLearningGoal?: string | null;
}): StoryDemandResolution {
  const story = asStoryRecord(params.story);
  const storyId = asText(story?.storyId || story?.id) || null;
  const { surfaceGoal, realProblem } = pickGoalSeed(story);

  // 注意：`goalSeed.realProblem` 是**设计者给的诊断结论**（隐藏层），不得作为开场诉求——
  // 否则等于让学习者在第一句话里就把"答案"说出来（泄题）。
  // 兜底链只允许"学习者自己说得出口"的内容；缺诉求时应落到画像长期倾向或直接报缺，由调用方拒绝推进。
  const candidates: Array<{ text: string; source: StoryDemandSource }> = [
    { text: asText(story?.visibleOpening), source: 'story.visibleOpening' },
    { text: surfaceGoal, source: 'story.goalSeed.surfaceGoal' },
    { text: asText(story?.triggerEvent || story?.storyTriggerEvent), source: 'story.triggerEvent' },
    { text: asText(story?.outline || story?.storyOutline), source: 'story.outline' },
    { text: asText(params.profileLearningGoal), source: 'profile.learningGoal' },
  ];

  const hit = candidates.find((item) => item.text);
  if (!hit) {
    return {
      text: '',
      source: 'none',
      storyId,
      surfaceGoal: surfaceGoal || null,
      realProblem: realProblem || null,
    };
  }

  return {
    text: hit.text,
    source: hit.source,
    storyId,
    surfaceGoal: surfaceGoal || null,
    realProblem: realProblem || null,
  };
}

/**
 * Path 只接受 Goal 对话已经落库的正式诉求。故事只负责 Goal 开场，
 * 不能作为 Path 旁路输入，否则会破坏“故事 → Goal → Path”的领域边界。
 */
export function resolvePathRawGoalFromSession(params: {
  goalConversationDescription?: string | null;
}): { rawGoal: string; source: string } {
  const fromGoal = asText(params.goalConversationDescription);
  if (fromGoal) {
    return { rawGoal: fromGoal, source: 'goal.conversation.description' };
  }

  return { rawGoal: '', source: 'none' };
}
