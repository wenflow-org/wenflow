import { computed, ref, type Ref } from 'vue'
import type { TopicPackValidationRun } from '@wenflow/contracts'
import { adminTopicPacksApi } from '@/api/adminApi'
import { toast } from '@/utils/toast'
import { errorMessage, unwrapData, type PackDetail } from './topicPackHelpers'

export const VALIDATION_POLL_MAX_FAILURES = 5

export interface UseTopicPackValidationOptions {
  detail: Ref<PackDetail | null>
  isValidationTabActive: () => boolean
}

export function useTopicPackValidation(options: UseTopicPackValidationOptions) {
  const { detail, isValidationTabActive } = options

  const validationRun = ref<TopicPackValidationRun | null>(null)
  const validationStarting = ref(false)
  /** 连续取验课状态失败到上限后停止轮询：页面必须显示「已停止」并可手动重试，不能永远停在「跑批中」。 */
  const validationPollStopped = ref(false)
  let validationFailures = 0
  /** 轮询代数：停表时自增，使在途旧回调失效（切分区/卸载/换方向后不再续订定时器）。 */
  let validationPollSeq = 0
  let validationTimer: ReturnType<typeof setTimeout> | null = null

  /** 「验课」页签的角标：一眼看出这个方向验没验过、验得怎么样，不用点进去。 */
  const validationTabCount = computed(() => {
    const run = validationRun.value
    if (!run) return '未验'
    if (run.status === 'running') return validationPollStopped.value ? '刷新停止' : '跑批中'
    if (run.status === 'failed') return '失败'
    const s = run.summary
    return s ? `${s.pathReady}/${s.personaCount}` : '—'
  })

  function stopValidationPolling() {
    validationPollSeq += 1
    if (validationTimer) {
      clearTimeout(validationTimer)
      validationTimer = null
    }
  }

  /** 重置失败计数与停止态：启动新验课、回填最近一轮、切回验课分区、手动重试时调用。 */
  function resetValidationPollState() {
    validationFailures = 0
    validationPollStopped.value = false
  }

  /** 连续失败停表后的「重试刷新」：只重新拉取状态，不重跑验课。 */
  function retryValidationPolling() {
    const run = validationRun.value
    if (!detail.value || !run || run.status !== 'running' || !run.id) return
    resetValidationPollState()
    void pollValidation(run.id)
  }

  async function pollValidation(runId: string) {
    stopValidationPolling()
    if (!detail.value) return
    const packId = detail.value.id
    const seq = validationPollSeq
    validationTimer = setTimeout(async () => {
      try {
        const run = unwrapData<TopicPackValidationRun>(await adminTopicPacksApi.validationRun(packId, runId))
        // 取到的不是运行记录就当这一轮没取到，交给下面的重试，而不是当成「跑完了」
        if (!run || typeof run.status !== 'string') throw new Error('验课状态返回异常')
        if (seq !== validationPollSeq) return
        if (!detail.value || detail.value.id !== packId) return
        validationRun.value = run
        resetValidationPollState()
        if (run.status === 'running') {
          void pollValidation(runId)
        } else {
          if (run.status === 'completed') toast.success('验课完成')
          else toast.error('验课失败')
        }
      } catch {
        // 单次轮询失败不弹错（网络抖动常见），下一轮继续；到上限后必须亮出停止态与重试钮
        if (seq !== validationPollSeq) return
        if (!detail.value || detail.value.id !== packId) return
        validationFailures += 1
        if (validationFailures >= VALIDATION_POLL_MAX_FAILURES) {
          validationPollStopped.value = true
          return
        }
        void pollValidation(runId)
      }
    }, 4000)
  }

  /** 工作台打开时回填最近一次验课结果（有跑批在途则继续轮询）。 */
  async function loadLatestValidation(id: string = detail.value?.id || '') {
    if (!id) return
    try {
      const res = await adminTopicPacksApi.validations(id, 1)
      // 慢响应属于上一个方向：丢弃，别把旧验课结果盖到当前方向上
      if (detail.value?.id !== id) return
      const list = res?.data?.data || res?.data || []
      const latest = Array.isArray(list) ? (list[0] as TopicPackValidationRun | undefined) : undefined
      validationRun.value = latest || null
      resetValidationPollState()
      // 只有停在验课分区时才起表；在资料池/范围分区时由 activeTab watch 等切回来再续。
      if (latest?.status === 'running' && latest.id && isValidationTabActive()) {
        void pollValidation(latest.id)
      }
    } catch {
      if (detail.value?.id !== id) return
      validationRun.value = null
      resetValidationPollState()
    }
  }

  async function startValidation() {
    if (!detail.value || validationStarting.value) return
    validationStarting.value = true
    try {
      const res = await adminTopicPacksApi.startValidation(detail.value.id, { count: 2 })
      const runId = String(unwrapData<{ runId?: unknown }>(res)?.runId || '')
      if (!runId) {
        toast.error('验课启动失败：未返回运行 id')
        return
      }
      validationRun.value = {
        id: runId,
        packId: detail.value.id,
        status: 'running',
        finishedAt: null,
        results: [],
        summary: null,
      }
      toast.success('已启动验课，跑完会自动刷新')
      resetValidationPollState()
      void pollValidation(runId)
    } catch (error) {
      toast.error(errorMessage(error, '验课启动失败'))
      // 已有一轮在跑（409）：把那一轮回填出来接着轮询
      if ((error as { status?: unknown })?.status === 409) await loadLatestValidation()
    } finally {
      validationStarting.value = false
    }
  }

  return {
    validationRun,
    validationStarting,
    validationPollStopped,
    validationTabCount,
    stopValidationPolling,
    resetValidationPollState,
    retryValidationPolling,
    pollValidation,
    loadLatestValidation,
    startValidation,
  }
}
