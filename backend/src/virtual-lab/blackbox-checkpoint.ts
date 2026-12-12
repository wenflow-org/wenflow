/**
 * 黑盒实验：理解检查点的作答动作构造（纯函数，便于单测）。
 *
 * 背景（18 号复核报告 P1-3）：黑盒链路此前**结构上无法消费检查点**——
 * 模拟器输入里没有"当前有待答检查点"，`autoStep` 从不产出 `submit_answer`，
 * 适配器又把 `submit_answer` 发到普通聊天接口。结果：一旦平台出题，既不会提交、
 * 也不会再出新题，`checkpointHistory` 恒为 0。
 */
import type { LearnerAction, LearnerObservation } from './contracts'

export type VisibleCheckpoint = NonNullable<LearnerObservation['visibleCheckpoint']>
export type CheckpointAnswerDraft = { selectedOptionIds?: string[]; answerText?: string } | null | undefined

/** 选项答案的展示文本（与平台内部格式一致，仅用于轨迹/日志可读性） */
function formatChoiceAnswer(checkpoint: VisibleCheckpoint, optionIds: string[]): string {
  const options = checkpoint.options || []
  return optionIds
    .map((id) => {
      const option = options.find((item) => item.id === id)
      return option ? `${option.id}. ${option.text}` : id
    })
    .join('；')
}

/**
 * 草案如何落到提交动作（唯一口径：buildCheckpointAction 与 harness 计数共用，防两处漂移）。
 *
 * `fallback-*` 两类是 **harness 兜底，不是模拟器的判断**：无草稿且不允许跳过时选中第一个选项，
 * 会系统性制造答错样本；若这些课堂进入 F1-b 统计，会抬高 wrongAnswerPassed 的基线。
 * 故必须可计数（→ stageResults 顶层 checkpointAnswerStats → 条件清单 checkpointFallbackRate，
 * 外部评审风险 #5「测量污染」）。
 */
export type CheckpointDraftResolution =
  | 'picked'
  | 'text'
  | 'skip'
  | 'fallback-first-option'
  | 'fallback-no-draft'

export function resolveCheckpointDraft(
  checkpoint: VisibleCheckpoint,
  draft: CheckpointAnswerDraft,
): CheckpointDraftResolution {
  const optionIds = new Set((checkpoint.options || []).map((option) => option.id))
  const picked = Array.isArray(draft?.selectedOptionIds)
    ? draft!.selectedOptionIds.filter((id) => optionIds.has(id))
    : []
  if (picked.length > 0) return 'picked'
  const text = typeof draft?.answerText === 'string' ? draft.answerText.trim() : ''
  /* 选择题只能交选项 id：模拟器偶尔把选择题当简答，只给 answerText；
     直接提交文本会被平台判「提交的选项无效」（2026-12-10 黑盒实跑 autopilot-49 实锤）。
     选择题的文本草案一律视为「没作答」，继续走 skip / 首选项兜底。 */
  const isChoice = checkpoint.type === 'single_choice' || checkpoint.type === 'multi_choice'
  if (!isChoice && text) return 'text'
  if (checkpoint.allowSkip === true) return 'skip'
  if (checkpoint.options?.[0]) return 'fallback-first-option'
  return 'fallback-no-draft'
}

/** 是否 harness 兜底作答（非模拟器判断） */
export function isCheckpointFallback(resolution: CheckpointDraftResolution): boolean {
  return resolution === 'fallback-first-option' || resolution === 'fallback-no-draft'
}

/**
 * 由「待答检查点 + 模拟器作答草案」构造提交动作。
 *
 * 兜底顺序（宁可答错也不让链路卡死）：
 *  1. 草案给出**合法选项 id** → `submit_answer`（单选只取一个；非法 id 丢弃）；
 *  2. 草案给出文本（简答）→ `submit_answer`（作为 answerText 提交）；
 *  3. 都没有且 `allowSkip` → `submit_answer{skip}`（走**检查点提交接口**的 skip；
 *     注意不是任务级 `skip` 动作，后者在黑盒里是明确不支持的）；
 *  4. 都没有且不允许跳过 → 选中第一个选项（实验环境可接受，且正好覆盖"答错→可重答"路径；
 *     **每次发生都会计入 checkpointAnswerStats.fallbacks**，读 F1-b 时必须连同兜底率一起解释）。
 */
export function buildCheckpointAction(checkpoint: VisibleCheckpoint, draft: CheckpointAnswerDraft): LearnerAction {
  const resolution = resolveCheckpointDraft(checkpoint, draft)
  if (resolution === 'picked') {
    const optionIds = new Set((checkpoint.options || []).map((option) => option.id))
    const picked = Array.isArray(draft?.selectedOptionIds)
      ? draft!.selectedOptionIds.filter((id) => optionIds.has(id))
      : []
    const selected = checkpoint.type === 'single_choice' ? picked.slice(0, 1) : picked
    return {
      type: 'submit_answer',
      answer: formatChoiceAnswer(checkpoint, selected),
      checkpointId: checkpoint.id,
      selectedOptionIds: selected,
    }
  }
  if (resolution === 'text') {
    // resolveCheckpointDraft 只有在 answerText 是非空字符串时才返回 'text'，所以这里取值必然存在
    return { type: 'submit_answer', answer: draft!.answerText!.trim(), checkpointId: checkpoint.id }
  }
  if (resolution === 'skip') {
    return { type: 'submit_answer', answer: '（跳过这个检查点）', checkpointId: checkpoint.id, skip: true }
  }
  const first = resolution === 'fallback-first-option' ? checkpoint.options?.[0] : undefined
  if (first) {
    return {
      type: 'submit_answer',
      answer: formatChoiceAnswer(checkpoint, [first.id]),
      checkpointId: checkpoint.id,
      selectedOptionIds: [first.id],
    }
  }
  return { type: 'submit_answer', answer: '我暂时没有把握，先按自己的理解作答。', checkpointId: checkpoint.id }
}

/**
 * harness 级检查点作答计数。落在 stageResults 顶层 `checkpointAnswerStats`，
 * **刻意不放进学习者私有状态**：私有状态会整体回灌给模拟器（previousLearnerState），且任务完成时被重置。
 */
export interface CheckpointAnswerStats {
  /** 检查点提交动作总数（含 skip） */
  submits: number
  /** 其中 harness 兜底的次数 */
  fallbacks: number
  /** 兜底细分：选中第一个选项 */
  firstOption: number
  /** 兜底细分：无选项可兜底，提交占位文本 */
  noDraft: number
}

function readCount(previous: unknown, key: keyof CheckpointAnswerStats): number {
  if (!previous || typeof previous !== 'object') return 0
  const value = Number((previous as Record<string, unknown>)[key])
  return Number.isInteger(value) && value >= 0 ? value : 0
}

/** 在既有计数上累加一次作答（纯函数；非法/缺失的旧值按 0 计） */
export function accumulateCheckpointAnswerStats(
  previous: unknown,
  resolution: CheckpointDraftResolution,
): CheckpointAnswerStats {
  const stats: CheckpointAnswerStats = {
    submits: readCount(previous, 'submits'),
    fallbacks: readCount(previous, 'fallbacks'),
    firstOption: readCount(previous, 'firstOption'),
    noDraft: readCount(previous, 'noDraft'),
  }
  stats.submits += 1
  if (resolution === 'fallback-first-option') {
    stats.fallbacks += 1
    stats.firstOption += 1
  } else if (resolution === 'fallback-no-draft') {
    stats.fallbacks += 1
    stats.noDraft += 1
  }
  return stats
}

/** 兜底作答率 = fallbacks / submits；没有提交或没有计数 → null（「没统计」不是 0） */
export function checkpointFallbackRate(stats: unknown): number | null {
  if (!stats || typeof stats !== 'object') return null
  const submits = Number((stats as Record<string, unknown>).submits)
  const fallbacks = Number((stats as Record<string, unknown>).fallbacks)
  if (!Number.isInteger(submits) || submits <= 0 || !Number.isInteger(fallbacks) || fallbacks < 0) return null
  return fallbacks / submits
}
