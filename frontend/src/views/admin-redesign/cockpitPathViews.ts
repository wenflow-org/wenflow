/**
 * Path 内容视图域（SessionCockpit.vue 拆分）：
 * 里程碑/任务树归一、标题/摘要/元信息、评审标签映射 —— 纯函数；
 * 生成状态机与就绪判定（hasPath / pathStartable / readiness 等）留在 SFC
 */
import { asRecord, firstText, normalized, numberValue } from './cockpitFormat'

/** 难度枚举中文化（照 2026-10-11 学习路径列表页先例）：unknown 是「无数据」不是档位名，别直出英文 */
const PATH_DIFFICULTY_ZH: Record<string, string> = { unknown: '未知', beginner: '入门', intermediate: '进阶', advanced: '高阶' }

export function collectPathMilestones(
  pathStatusPath: Record<string, unknown>,
  pathStatus: Record<string, unknown> | null,
  stageResultsPath: unknown
) {
  const milestones = pathStatusPath.milestones
    || pathStatusPath.stages
    || pathStatus?.milestones
    || pathStatus?.stages
    || asRecord(stageResultsPath).milestones
  return Array.isArray(milestones) ? milestones.map(asRecord) : []
}

export interface PathMilestoneTaskView {
  id: string
  title: string
  completed: boolean
  current: boolean
  /** 路径源数据里的任务状态（todo / in_progress / completed）。
      2026-12-12：课表要能回答「路径当前推进到哪节课」——打开一节较早课堂时，
      下一节正在进行的课不能因为「不是本会话的任务」被写成未开始。 */
  status?: string
}

export interface PathMilestoneView {
  stageNumber: number
  title: string
  description: string
  estimatedHours: number | null
  tasks: PathMilestoneTaskView[]
}

export function buildPathMilestonesView(
  milestones: Record<string, unknown>[],
  currentTaskId: string | null
): PathMilestoneView[] {
  return milestones.map((m, index) => {
    const rawTasks = m.subtasks || m.tasks
    const tasks = (Array.isArray(rawTasks) ? rawTasks : []).map(asRecord).map((t) => {
      const id = firstText(t.id)
      return {
        id,
        title: firstText(t.title, t.name) || '未命名任务',
        completed: normalized(t.status) === 'completed',
        current: !!id && id === currentTaskId,
        status: normalized(t.status)
      }
    })
    return {
      stageNumber: numberValue(m.stageNumber) ?? index + 1,
      title: firstText(m.title, m.name) || `里程碑 ${index + 1}`,
      description: firstText(m.description),
      estimatedHours: numberValue(m.estimatedHours),
      tasks
    }
  })
}

export function pathReviewDecisionLabelOf(decision: string) {
  return ({
    accept: '接受',
    modify: '需要修改',
    reject: '拒绝',
    pending: '待评审'
  }[decision] || decision)
}

export function pathReviewStatusLabelOf(status: string) {
  return ({
    pending: '评审完成，待人工处理',
    accepted: '已接受',
    replanning: '重规划中',
    replanned: '已生成新版路径，待再次评审',
    failed: '评审失败'
  }[status] || status)
}

export function buildPathDetailTitle(pathStatusPath: Record<string, unknown>, stageResultsPath: unknown) {
  return firstText(pathStatusPath.title, pathStatusPath.name)
    || firstText(asRecord(stageResultsPath).title, asRecord(stageResultsPath).name)
    || '学习路径'
}

export function buildPathDetailMeta(
  hasPathValue: boolean,
  pathStatusPath: Record<string, unknown>,
  stageResultsPath: unknown,
  milestonesCount: number
) {
  if (!hasPathValue) return ''
  const parts: string[] = []
  const srPath = asRecord(stageResultsPath)
  const difficulty = firstText(pathStatusPath.difficulty, srPath.difficulty)
  const hours = numberValue(pathStatusPath.estimatedHours) ?? numberValue(srPath.estimatedHours)
  const total = numberValue(pathStatusPath.totalMilestones)
    ?? numberValue(srPath.totalMilestones)
    ?? milestonesCount
  if (difficulty) parts.push(`难度 ${PATH_DIFFICULTY_ZH[difficulty.toLowerCase()] || difficulty}`)
  if (hours !== null) parts.push(`约 ${hours} 小时`)
  if (total) parts.push(`${total} 个里程碑`)
  return parts.join(' · ')
}
