/**
 * 会话工作区 · 载荷投影域（从 useSessionWorkspace 拆出）：
 * stageResults / conversations / teaching-history 的记录级投影与消息归并。
 * 只读投影，不持有可变状态；课堂课表与总结选择在上层 lessons 域组装。
 */
import { computed, type ComputedRef, type Ref } from 'vue'
import {
  asRecord, firstText, normalized,
  conversationMessages, transcriptMessages
} from '@/views/admin/cockpitFormat'
import type { TeachHistoryItem } from '@/views/admin/cockpitLessons'

export function useWorkspaceModel(deps: {
  session: Ref<Record<string, unknown> | null>
  stageResults: ComputedRef<Record<string, unknown>>
  teachingDetail: Ref<Record<string, unknown> | null>
}) {
  const { session, stageResults, teachingDetail } = deps

  const goalResult = computed(() => asRecord(stageResults.value.goal))
  const pathReview = computed(() => asRecord(stageResults.value.path_review || stageResults.value.pathReview))
  /* 后端 stageResults 只写 teaching 键；learningResult 统一读 teaching 分支 */
  const learningResult = computed(() => asRecord(stageResults.value.teaching))
  const conversations = computed(() => asRecord(session.value?.conversations))
  const goalConversationMessages = computed(() => conversationMessages(asRecord(conversations.value.goal).messages))
  const fallbackLearnConversationMessages = computed(() => transcriptMessages(asRecord(conversations.value.learning).messages))
  const teachingSessionHistory = computed(() => {
    const history = learningResult.value.teachingSessionHistory
    if (!Array.isArray(history)) return [] as TeachHistoryItem[]
    const seen = new Set<string>()
    return history.map(asRecord).map((item) => ({
      id: firstText(item.teachingSessionId),
      taskId: firstText(item.taskId),
      taskTitle: firstText(item.taskTitle),
      // 终态随行（completed/discarded/...）：同课多会话时 buildLearnLessons 挑有总结的那条
      status: normalized(item.status),
      // 是否真有 wrapup 以库为准（2026-12-12）：completed 也可能是 0 消息的空会话
      hasWrapup: typeof item.hasWrapup === 'boolean' ? item.hasWrapup : undefined,
      // 总结出处行：该课次什么时候上的
      startTime: firstText(item.startTime),
      /* 建议归位（2026-12-05）：后端 teachingSessionHistoryOf 已按课次下发
         hasAdvisory / advisoryAt / advisoryStatus（建议本体按 sessionId 存，从不覆盖），
         这里原样透传给课表树做逐课标记。 */
      hasAdvisory: item.hasAdvisory === true,
      advisoryAt: firstText(item.advisoryAt),
      advisoryStatus: (['pending', 'adopted', 'adopt_pending', 'dismissed'] as const)
        .includes(item.advisoryStatus as never)
        ? (item.advisoryStatus as TeachHistoryItem['advisoryStatus'])
        : undefined,
    })).filter((item) => item.id && !seen.has(item.id) && !!seen.add(item.id))
  })
  const teachingDetailMessages = computed(() => transcriptMessages(teachingDetail.value?.messages))
  const learnConversationMessages = computed(() =>
    teachingDetailMessages.value.length ? teachingDetailMessages.value : fallbackLearnConversationMessages.value
  )

  return {
    goalResult, pathReview, learningResult, conversations, goalConversationMessages,
    fallbackLearnConversationMessages, teachingSessionHistory, teachingDetailMessages,
    learnConversationMessages
  }
}

export type WorkspaceModel = ReturnType<typeof useWorkspaceModel>
