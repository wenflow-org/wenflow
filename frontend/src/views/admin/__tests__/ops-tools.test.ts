/**
 * 运维工具（D-02 / B-07 + B-08）组件与 API 契约测试：
 * 1. 后台任务队列：状态计数、行内容/错误、筛选（status/jobType）、失败降级不伪装为空；
 * 2. 重排 failed/cancelled 与取消 pending：确认门、成功后刷新、409/404 业务门禁原样展示；
 * 3. 结算失败重试：输入/深链 ?sessionId= 预填、成功结果（动作/结束语义/operationId）、
 *    404 会话不存在与 409 契约门（LESSON_CONTRACT_NOT_SET 等）原文与错误码展示且可修正重试；
 * 4. API 模块：endpoint、encodeURIComponent 与参数传递；
 * 5. 座舱入口源码守卫：仅 finalization_failed 露出「结算重试」，跳系统设置 tools 页签并带 sessionId；
 * 6. 2026-12-17：从观测排查侧栏收起（系统设置 tools 页签内嵌）；解释说明占位段落已去掉。
 */
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { createRouter, createMemoryHistory } from 'vue-router'
import { nextTick } from 'vue'
import OpsTools from '../OpsTools.vue'
import SessionCockpitSource from '../SessionCockpit.vue?raw'
import {
  adminBackgroundJobsApi as realJobsApi,
  adminSessionRecoveryApi as realRecoveryApi,
  type AdminBackgroundJobCounts,
  type AdminBackgroundJobRow,
  type AdminBackgroundJobStatus,
} from '@/api/admin/ops'

const h = vi.hoisted(() => ({
  list: vi.fn(),
  requeue: vi.fn(),
  cancel: vi.fn(),
  retryFinalization: vi.fn(),
  askConfirm: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  copyText: vi.fn(async () => true),
  axiosGet: vi.fn(),
  axiosPost: vi.fn(),
}))

vi.mock('@/api/adminApi', () => ({
  adminBackgroundJobsApi: {
    list: h.list,
    requeue: h.requeue,
    cancel: h.cancel,
  },
  adminSessionRecoveryApi: {
    retryFinalization: h.retryFinalization,
  },
}))

vi.mock('@/api/admin/client', () => ({
  adminAxios: {
    get: h.axiosGet,
    post: h.axiosPost,
  },
}))

vi.mock('../useConfirm', () => ({ askConfirm: h.askConfirm }))
vi.mock('@/utils/clipboard', () => ({ copyText: h.copyText }))

vi.mock('@/utils/toast', () => ({
  toast: {
    success: h.toastSuccess,
    error: h.toastError,
    info: vi.fn(),
    warning: vi.fn(),
  },
}))

vi.mock('../live', async () => {
  const { ref } = await import('vue')
  return {
    liveRefreshSeq: ref(0),
    shortId: (s: string, head = 8, tail = 6) => {
      const value = String(s || '')
      return value.length > head + tail + 3 ? value.slice(0, head) + '…' + value.slice(-tail) : value
    },
    timeAgo: (iso?: string | null) => (iso ? '刚刚' : '—'),
  }
})

const NOW = '2026-12-16T08:00:00.000Z'

const COUNTS: AdminBackgroundJobCounts = { pending: 2, running: 1, completed: 4, failed: 2, cancelled: 1 }

function makeRow(overrides: Partial<AdminBackgroundJobRow> & { id: string; status: AdminBackgroundJobStatus }): AdminBackgroundJobRow {
  return {
    jobType: 'path.stage-design',
    dedupeKey: null,
    attempts: 0,
    maxAttempts: 5,
    nextRunAt: NOW,
    startedAt: null,
    finishedAt: null,
    lockedUntil: null,
    heartbeatAt: null,
    lastError: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  }
}

const FAILED_ID = 'job-failed-0001-abcdef'
const PENDING_ID = 'job-pending-0002-abcdef'
const RUNNING_ID = 'job-running-0003-abcdef'
const CANCELLED_ID = 'job-cancelled-0004-abcdef'

function makeRows(): AdminBackgroundJobRow[] {
  return [
    makeRow({
      id: FAILED_ID, jobType: 'path.stage-design', status: 'failed',
      attempts: 5, maxAttempts: 5, lastError: '上游超时：provider timeout',
    }),
    makeRow({ id: PENDING_ID, jobType: 'learner.followup', status: 'pending', attempts: 0 }),
    makeRow({ id: RUNNING_ID, jobType: 'blackbox.run', status: 'running', attempts: 1 }),
    makeRow({ id: CANCELLED_ID, jobType: 'achievement.award', status: 'cancelled', attempts: 0 }),
  ]
}

function listResponse(overrides: Record<string, unknown> = {}) {
  return { data: { success: true, data: { items: makeRows(), counts: { ...COUNTS }, limit: 50, ...overrides } } }
}

function apiError(status: number, message: string, code: string) {
  return {
    response: { status, data: { success: false, error: { code, message, status } } },
    status,
    message,
  }
}

async function settle() {
  await flushPromises()
  await nextTick()
  await flushPromises()
}

async function mountTools(path = '/admin/system-settings?tab=tools', attach = false, props: Record<string, unknown> = {}) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/admin/:page?', component: { template: '<div />' } }],
  })
  await router.push(path)
  await router.isReady()
  const wrapper = mount(OpsTools, {
    global: { plugins: [router] },
    ...(attach ? { attachTo: document.body } : {}),
    props,
  })
  await settle()
  return { wrapper, router }
}

function rowOf(wrapper: VueWrapper, id: string) {
  const row = wrapper.findAll('.ot-table tbody tr').find((tr) => tr.attributes('data-job-id') === id)
  expect(row, `缺少任务行 ${id}`).toBeTruthy()
  return row!
}

function countButton(wrapper: VueWrapper, label: string) {
  const btn = wrapper.findAll('.ot-count').find((b) => b.text().startsWith(label))
  expect(btn, `缺少状态计数筛选「${label}」`).toBeTruthy()
  return btn!
}

beforeEach(() => {
  h.list.mockReset()
  h.requeue.mockReset()
  h.cancel.mockReset()
  h.retryFinalization.mockReset()
  h.askConfirm.mockReset()
  h.toastSuccess.mockReset()
  h.toastError.mockReset()
  h.copyText.mockReset()
  h.copyText.mockResolvedValue(true)
  h.axiosGet.mockReset()
  h.axiosPost.mockReset()
  h.list.mockResolvedValue(listResponse())
  h.askConfirm.mockResolvedValue(true)
})

describe('运维工具 · 内嵌形态与文案收敛（2026-12-17）', () => {
  it('embedded：不渲染自己的 MkPageHead，根节点带 ot-body 供系统设置宿主滚动；独立形态仍有页头', async () => {
    const embedded = await mountTools('/admin/system-settings?tab=tools', false, { embedded: true })
    expect(embedded.wrapper.find('.mk-pagehead').exists()).toBe(false)
    expect(embedded.wrapper.find('.ot-body').exists()).toBe(true)
    embedded.wrapper.unmount()
    const standalone = await mountTools()
    expect(standalone.wrapper.find('.mk-pagehead__title').text()).toBe('运维工具')
    standalone.wrapper.unmount()
  })

  it('不再铺解释说明占位段落：两张卡直接从卡头进入操作区', async () => {
    const { wrapper } = await mountTools()
    expect(wrapper.find('.ot-note').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('失败与已取消的任务可重新排队')
    expect(wrapper.text()).not.toContain('仅支持存在失败结算步骤的课堂会话')
    expect(wrapper.find('.ot-filters').exists()).toBe(true)
    expect(wrapper.find('.ot-retryform').exists()).toBe(true)
    wrapper.unmount()
  })
})

describe('运维工具 · 后台任务队列（B-07）', () => {
  it('挂载即拉取：状态计数、行内容/最后错误与按状态的可用操作', async () => {
    const { wrapper } = await mountTools()

    expect(h.list).toHaveBeenCalledTimes(1)
    expect(h.list).toHaveBeenCalledWith({ status: undefined, jobType: undefined, limit: 50 })

    // 状态计数：全部 = 五档之和（2+1+4+2+1=10）；失败 > 0 时卡头给出失败徽标与告警计数
    expect(countButton(wrapper, '全部').text()).toContain('10')
    expect(countButton(wrapper, '待执行').text()).toContain('2')
    expect(countButton(wrapper, '执行中').text()).toContain('1')
    expect(countButton(wrapper, '已完成').text()).toContain('4')
    expect(countButton(wrapper, '失败').text()).toContain('2')
    expect(countButton(wrapper, '已取消').text()).toContain('1')
    expect(countButton(wrapper, '失败').classes()).toContain('ot-count--alert')
    expect(countButton(wrapper, '全部').attributes('aria-pressed')).toBe('true')
    expect(wrapper.find('#ot-jobs .ot-card__head .mk-badge--bad').text()).toContain('2')

    // 行：任务类型 + 截断 ID、状态徽标、重试次数、最后错误
    const rows = wrapper.findAll('.ot-table tbody tr')
    expect(rows).toHaveLength(4)
    const failed = rowOf(wrapper, FAILED_ID)
    expect(failed.text()).toContain('path.stage-design')
    expect(failed.find('.ot-job__id').attributes('title')).toBe(FAILED_ID)
    expect(failed.find('.mk-badge--bad').text()).toBe('失败')
    expect(failed.text()).toContain('5/5')
    expect(failed.find('.ot-job-error').text()).toBe('上游超时：provider timeout')
    expect(failed.find('.ot-job-error').attributes('title')).toBe('上游超时：provider timeout')

    // 任务 ID 可一键复制（SYS-06）：复制钮在任务格里，行内处置按钮仍只在 .mk-actions 内
    expect(failed.find('.ot-job__copy').text()).toBe('复制 ID')
    expect(failed.find('.ot-job__copy').attributes('title')).toContain(FAILED_ID)
    // 可用操作：failed/cancelled → 重新排队；pending → 取消任务；running/completed 无动作
    expect(failed.findAll('.mk-actions button').map((b) => b.text())).toEqual(['重新排队'])
    expect(rowOf(wrapper, CANCELLED_ID).findAll('.mk-actions button').map((b) => b.text())).toEqual(['重新排队'])
    expect(rowOf(wrapper, PENDING_ID).findAll('.mk-actions button').map((b) => b.text())).toEqual(['取消任务'])
    expect(rowOf(wrapper, RUNNING_ID).findAll('.mk-actions button')).toHaveLength(0)
    expect(rowOf(wrapper, RUNNING_ID).text()).toContain('执行中')
    // 无最后错误的行给占位而非空白
    expect(rowOf(wrapper, PENDING_ID).find('.mk-na').exists()).toBe(true)
    wrapper.unmount()
  })

  it('任务 ID 复制：把完整 ID 写入剪贴板并给出回执；复制失败不静默', async () => {
    const { wrapper } = await mountTools()
    const copyBtn = rowOf(wrapper, FAILED_ID).find('.ot-job__copy')
    await copyBtn.trigger('click')
    await settle()
    expect(h.copyText).toHaveBeenCalledWith(FAILED_ID)
    expect(h.toastSuccess).toHaveBeenCalledWith(expect.stringContaining(FAILED_ID))
    expect(copyBtn.text()).toBe('已复制')

    h.copyText.mockResolvedValueOnce(false)
    await copyBtn.trigger('click')
    await settle()
    expect(h.toastError).toHaveBeenCalledWith(expect.stringContaining('复制失败'))
    wrapper.unmount()
  })

  it('状态筛选：点击计数按 status 重查并保留计数；任务类型按 jobType 查询；清除筛选恢复全部', async () => {
    const { wrapper } = await mountTools()
    const failedOnly = [makeRow({ id: FAILED_ID, status: 'failed', attempts: 5, maxAttempts: 5, lastError: 'boom' })]

    h.list.mockResolvedValueOnce(listResponse({ items: failedOnly }))
    await countButton(wrapper, '失败').trigger('click')
    await settle()

    expect(h.list).toHaveBeenLastCalledWith({ status: 'failed', jobType: undefined, limit: 50 })
    expect(wrapper.findAll('.ot-table tbody tr')).toHaveLength(1)
    expect(countButton(wrapper, '失败').attributes('aria-pressed')).toBe('true')
    expect(countButton(wrapper, '全部').attributes('aria-pressed')).toBe('false')
    // 计数是全队列口径：筛选后仍展示五档计数（不随筛选归零）
    expect(countButton(wrapper, '全部').text()).toContain('10')
    expect(wrapper.find('.ot-list-more').text()).toContain('当前筛选：状态「失败」')

    // 任务类型输入 → 提交表单（Enter 或按钮同路径）
    h.list.mockResolvedValueOnce(listResponse({ items: failedOnly }))
    await wrapper.find('#ot-jobtype').setValue('  path.stage-design  ')
    await wrapper.find('.ot-typeform').trigger('submit')
    await settle()
    expect(h.list).toHaveBeenLastCalledWith({ status: 'failed', jobType: 'path.stage-design', limit: 50 })
    expect((wrapper.find('#ot-jobtype').element as HTMLInputElement).value).toBe('path.stage-design')
    expect(wrapper.find('.ot-list-more').text()).toContain('类型「path.stage-design」')

    // 清除筛选：状态与任务类型一起清空并重查
    h.list.mockResolvedValueOnce(listResponse())
    const clear = wrapper.findAll('.ot-typeform button').find((b) => b.text() === '清除筛选')
    expect(clear).toBeTruthy()
    await clear!.trigger('click')
    await settle()
    expect(h.list).toHaveBeenLastCalledWith({ status: undefined, jobType: undefined, limit: 50 })
    expect((wrapper.find('#ot-jobtype').element as HTMLInputElement).value).toBe('')
    expect(countButton(wrapper, '全部').attributes('aria-pressed')).toBe('true')
    expect(wrapper.findAll('.ot-table tbody tr')).toHaveLength(4)
    wrapper.unmount()
  })

  it('空队列走标准空态（图标 + 标题 + 说明 + 刷新出口）；顶栏刷新（liveRefreshSeq）重拉当前筛选', async () => {
    h.list.mockResolvedValueOnce(listResponse({ items: [], counts: { pending: 0, running: 0, completed: 0, failed: 0, cancelled: 0 } }))
    const { wrapper } = await mountTools()
    const empty = wrapper.find('.mk-empty')
    expect(empty.exists()).toBe(true)
    expect(empty.classes()).not.toContain('mk-empty--compact')
    expect(empty.find('.mk-empty__icon').exists()).toBe(true)
    expect(empty.text()).toContain('暂无后台任务')
    expect(empty.text()).toContain('队列里目前没有后台任务记录。')
    expect(empty.find('.mk-empty__action').text()).toBe('刷新队列')
    expect(wrapper.find('.ot-table').exists()).toBe(false)
    // 无失败时卡头不挂失败徽标
    expect(wrapper.find('#ot-jobs .ot-card__head .mk-badge--bad').exists()).toBe(false)

    const { liveRefreshSeq } = await import('../live')
    h.list.mockResolvedValueOnce(listResponse())
    liveRefreshSeq.value += 1
    await settle()
    expect(h.list).toHaveBeenCalledTimes(2)
    expect(wrapper.findAll('.ot-table tbody tr')).toHaveLength(4)
    wrapper.unmount()
  })

  it('筛选为空：空态标题说明筛选，出口「清除筛选」清空条件并重拉', async () => {
    const { wrapper } = await mountTools()
    h.list.mockResolvedValueOnce(listResponse({ items: [], counts: { pending: 0, running: 0, completed: 0, failed: 0, cancelled: 0 } }))
    await countButton(wrapper, '失败').trigger('click')
    await settle()
    const empty = wrapper.find('.mk-empty')
    expect(empty.text()).toContain('当前筛选没有后台任务')
    expect(empty.find('.mk-empty__action').text()).toBe('清除筛选')
    h.list.mockResolvedValueOnce(listResponse())
    await empty.find('.mk-empty__action').trigger('click')
    await settle()
    expect(wrapper.findAll('.ot-table tbody tr')).toHaveLength(4)
    expect(countButton(wrapper, '全部').attributes('aria-pressed')).toBe('true')
    wrapper.unmount()
  })

  it('读取失败不伪装成「没有任务」：展示错误与重试，重试成功后恢复列表', async () => {
    h.list.mockRejectedValueOnce(apiError(503, '数据库暂时不可用', 'SERVICE_UNAVAILABLE'))
    const { wrapper } = await mountTools()

    const alert = wrapper.find('.ot-jobs-error')
    expect(alert.exists()).toBe(true)
    expect(alert.attributes('role')).toBe('alert')
    expect(alert.text()).toContain('后台任务加载失败')
    expect(alert.text()).toContain('数据库暂时不可用')
    expect(alert.text()).toContain('HTTP 503')
    expect(wrapper.find('.mk-empty').exists()).toBe(false)
    expect(wrapper.find('.ot-table').exists()).toBe(false)

    h.list.mockResolvedValueOnce(listResponse())
    await alert.find('.mk-alert__btn').trigger('click')
    await settle()
    expect(wrapper.find('.ot-jobs-error').exists()).toBe(false)
    expect(wrapper.findAll('.ot-table tbody tr')).toHaveLength(4)
    wrapper.unmount()
  })

  it('切换筛选后读取失败：清掉旧筛选行，不把上一次结果当本次结果', async () => {
    const { wrapper } = await mountTools()
    expect(wrapper.findAll('.ot-table tbody tr')).toHaveLength(4)

    h.list.mockRejectedValueOnce(apiError(500, '查询超时', 'INTERNAL_ERROR'))
    await countButton(wrapper, '失败').trigger('click')
    await settle()
    expect(wrapper.find('.ot-jobs-error').exists()).toBe(true)
    expect(wrapper.find('.ot-table').exists()).toBe(false)
    expect(wrapper.find('.mk-empty').exists()).toBe(false)
    expect(countButton(wrapper, '失败').attributes('aria-pressed')).toBe('true')
    wrapper.unmount()
  })
})

describe('运维工具 · 后台任务动作（重排 / 取消）', () => {
  it('重排 failed：确认后调用 requeue，提示成功并重拉队列', async () => {
    const { wrapper } = await mountTools()
    const failed = makeRows()[0]
    h.requeue.mockResolvedValue({
      data: { success: true, data: { id: FAILED_ID, status: 'pending', job: { ...failed, status: 'pending', attempts: 0, lastError: null } } },
    })
    h.list.mockResolvedValue(listResponse())

    await rowOf(wrapper, FAILED_ID).findAll('.mk-actions button')[0].trigger('click')
    await settle()
    expect(h.askConfirm).toHaveBeenCalledWith(expect.objectContaining({
      title: '重新排队后台任务',
      confirmText: '重新排队',
      danger: false,
    }))
    expect(h.requeue).toHaveBeenCalledWith(FAILED_ID)
    expect(h.toastSuccess).toHaveBeenCalledWith(expect.stringContaining('已重新排队'))
    expect(h.toastSuccess).toHaveBeenCalledWith(expect.stringContaining('path.stage-design'))
    expect(h.list).toHaveBeenCalledTimes(2)
    expect(wrapper.find('.ot-action-error').exists()).toBe(false)
    wrapper.unmount()
  })

  it('取消确认被拒：不调用 cancel；确认后取消 pending 并提示成功、重拉队列', async () => {
    const { wrapper } = await mountTools()
    h.askConfirm.mockResolvedValueOnce(false)
    await rowOf(wrapper, PENDING_ID).findAll('.mk-actions button')[0].trigger('click')
    await settle()
    expect(h.askConfirm).toHaveBeenCalledWith(expect.objectContaining({
      title: '取消待执行的后台任务',
      confirmText: '取消任务',
      danger: true,
    }))
    expect(h.cancel).not.toHaveBeenCalled()
    expect(h.list).toHaveBeenCalledTimes(1)

    h.askConfirm.mockResolvedValueOnce(true)
    h.cancel.mockResolvedValueOnce({ data: { success: true, data: { id: PENDING_ID, status: 'cancelled' } } })
    h.list.mockResolvedValue(listResponse())
    await rowOf(wrapper, PENDING_ID).findAll('.mk-actions button')[0].trigger('click')
    await settle()
    expect(h.cancel).toHaveBeenCalledWith(PENDING_ID)
    expect(h.toastSuccess).toHaveBeenCalledWith(expect.stringContaining('已取消'))
    expect(h.list).toHaveBeenCalledTimes(2)
    expect(wrapper.find('.ot-action-error').exists()).toBe(false)
    wrapper.unmount()
  })

  it('重排被 409 门禁拒绝：原样展示状态码/错误码/后端原文，列表保留且可再次操作', async () => {
    const { wrapper } = await mountTools()
    const message = '当前状态（completed）不能重新排队；仅 failed / cancelled 任务可重排'
    h.requeue.mockRejectedValueOnce(apiError(409, message, 'CONFLICT'))

    await rowOf(wrapper, FAILED_ID).findAll('.mk-actions button')[0].trigger('click')
    await settle()
    const alert = wrapper.find('.ot-action-error')
    expect(alert.exists()).toBe(true)
    expect(alert.attributes('role')).toBe('alert')
    expect(alert.text()).toContain('当前状态不能重新排队（409）')
    expect(alert.text()).toContain(message)
    expect(alert.text()).toContain('HTTP 409')
    expect(alert.text()).toContain('CONFLICT')
    // 列表未被错误清空，按钮恢复可用
    expect(wrapper.findAll('.ot-table tbody tr')).toHaveLength(4)
    expect(rowOf(wrapper, FAILED_ID).findAll('.mk-actions button')[0].attributes('disabled')).toBeUndefined()
    // 关闭错误条
    await alert.find('.mk-alert__btn').trigger('click')
    await nextTick()
    expect(wrapper.find('.ot-action-error').exists()).toBe(false)
    wrapper.unmount()
  })

  it('取消失败（running/已变化）：409 展示原因；任务不存在 404 同样展示', async () => {
    const { wrapper } = await mountTools()
    h.cancel.mockRejectedValueOnce(apiError(409, '当前状态（running）不能取消；仅 pending 任务可取消，running 任务需等待租约过期回收', 'CONFLICT'))
    await rowOf(wrapper, PENDING_ID).findAll('.mk-actions button')[0].trigger('click')
    await settle()
    expect(wrapper.find('.ot-action-error').text()).toContain('当前状态不能取消（409）')
    expect(wrapper.find('.ot-action-error').text()).toContain('当前状态（running）不能取消')

    h.cancel.mockRejectedValueOnce(apiError(404, '后台任务不存在', 'NOT_FOUND'))
    await rowOf(wrapper, PENDING_ID).findAll('.mk-actions button')[0].trigger('click')
    await settle()
    expect(wrapper.find('.ot-action-error').text()).toContain('后台任务不存在（404）')
    expect(wrapper.find('.ot-action-error').text()).toContain('HTTP 404')
    wrapper.unmount()
  })
})

describe('运维工具 · 结算失败重试（B-08）', () => {
  it('输入会话 ID 触发重试：成功展示动作、结束语义、受理状态与 operationId', async () => {
    const { wrapper } = await mountTools()
    const submit = wrapper.find('.ot-retryform button[type="submit"]')
    expect(submit.attributes('disabled')).toBeDefined()
    // 空输入提交不发请求
    await wrapper.find('.ot-retryform').trigger('submit')
    await flushPromises()
    expect(h.retryFinalization).not.toHaveBeenCalled()

    h.retryFinalization.mockResolvedValueOnce({
      data: {
        success: true,
        data: {
          action: 'complete_task',
          endReason: 'task-completed',
          operationId: 'admin-finalize-retry:sess_123:9:complete_task',
          result: { status: 'completed', operationId: 'admin-finalize-retry:sess_123:9:complete_task' },
        },
      },
    })
    await wrapper.find('#ot-session-id').setValue('  sess_123  ')
    await wrapper.find('.ot-retryform').trigger('submit')
    await settle()

    expect(h.retryFinalization).toHaveBeenCalledWith('sess_123')
    const result = wrapper.find('.ot-retry-result')
    expect(result.exists()).toBe(true)
    expect(result.attributes('role')).toBe('status')
    expect(result.text()).toContain('已提交结算重试')
    expect(result.text()).toContain('complete_task')
    expect(result.text()).toContain('完成任务结算')
    expect(result.text()).toContain('task-completed')
    expect(result.text()).toContain('已完成')
    expect(result.text()).toContain('admin-finalize-retry:sess_123:9:complete_task')
    expect(wrapper.find('.ot-retry-error').exists()).toBe(false)
    expect(h.toastSuccess).toHaveBeenCalledWith(expect.stringContaining('已提交结算重试'))
    wrapper.unmount()
  })

  it('202 处理中：受理状态如实写「处理中」；弃课语义原样展示（learner-abandoned）', async () => {
    const { wrapper } = await mountTools()
    h.retryFinalization.mockResolvedValueOnce({
      data: {
        success: true,
        data: {
          action: 'end_only',
          endReason: 'learner-abandoned',
          operationId: 'admin-finalize-retry:sess_abandon:3:end_only',
          result: { status: 'processing', pollAfterMs: 1500 },
        },
      },
    })
    await wrapper.find('#ot-session-id').setValue('sess_abandon')
    await wrapper.find('.ot-retryform').trigger('submit')
    await settle()
    const result = wrapper.find('.ot-retry-result')
    expect(result.text()).toContain('end_only')
    expect(result.text()).toContain('收束课堂')
    expect(result.text()).toContain('learner-abandoned')
    expect(result.text()).toContain('处理中（稍后刷新查看）')
    expect(result.text()).toContain('admin-finalize-retry:sess_abandon:3:end_only')
    wrapper.unmount()
  })

  it('404 会话不存在：展示 404/错误码/原文；修正输入后可重试成功', async () => {
    const { wrapper } = await mountTools()
    h.retryFinalization.mockRejectedValueOnce(apiError(404, '课堂会话不存在', 'NOT_FOUND'))
    await wrapper.find('#ot-session-id').setValue('missing_session')
    await wrapper.find('.ot-retryform').trigger('submit')
    await settle()

    expect(h.retryFinalization).toHaveBeenLastCalledWith('missing_session')
    const alert = wrapper.find('.ot-retry-error')
    expect(alert.exists()).toBe(true)
    expect(alert.attributes('role')).toBe('alert')
    expect(alert.text()).toContain('会话不存在（404）')
    expect(alert.text()).toContain('课堂会话不存在')
    expect(alert.text()).toContain('HTTP 404')
    expect(alert.text()).toContain('NOT_FOUND')
    expect(wrapper.find('.ot-retry-result').exists()).toBe(false)
    // 输入保留，供修正
    expect((wrapper.find('#ot-session-id').element as HTMLInputElement).value).toBe('missing_session')

    h.retryFinalization.mockResolvedValueOnce({
      data: {
        success: true,
        data: {
          action: 'complete_task', endReason: 'task-completed',
          operationId: 'admin-finalize-retry:sess_ok:1:complete_task', result: { status: 'completed' },
        },
      },
    })
    await wrapper.find('#ot-session-id').setValue('sess_ok')
    await wrapper.find('.ot-retryform').trigger('submit')
    await settle()
    expect(wrapper.find('.ot-retry-error').exists()).toBe(false)
    expect(wrapper.find('.ot-retry-result').exists()).toBe(true)
    expect(wrapper.find('.ot-retry-result').text()).toContain('admin-finalize-retry:sess_ok:1:complete_task')
    wrapper.unmount()
  })

  it('409 业务门禁（无失败步骤 / 契约门 LESSON_CONTRACT_NOT_MET）：展示 409、错误码与后端原文', async () => {
    const { wrapper } = await mountTools()

    // 409-1：没有可恢复的失败步骤（正常已结算会话）
    h.retryFinalization.mockRejectedValueOnce(apiError(
      409,
      '当前会话没有可恢复的结算失败（仅支持 sessionClosure / taskCompletion / reviewCompletion 为 failed 的会话）',
      'CONFLICT',
    ))
    await wrapper.find('#ot-session-id').setValue('sess_done')
    await wrapper.find('.ot-retryform').trigger('submit')
    await settle()
    let alert = wrapper.find('.ot-retry-error')
    expect(alert.text()).toContain('当前不能重试结算（409）')
    expect(alert.text()).toContain('当前会话没有可恢复的结算失败')
    expect(alert.text()).toContain('HTTP 409 · CONFLICT')
    expect(wrapper.find('.ot-retry-result').exists()).toBe(false)

    // 409-2：契约门拒绝 —— 原样透出 code 与原文
    h.retryFinalization.mockRejectedValueOnce(apiError(409, '本课还有目标没完成：缺少证据', 'LESSON_CONTRACT_NOT_MET'))
    await wrapper.find('#ot-session-id').setValue('sess_gate')
    await wrapper.find('.ot-retryform').trigger('submit')
    await settle()
    alert = wrapper.find('.ot-retry-error')
    expect(alert.text()).toContain('当前不能重试结算（409）')
    expect(alert.text()).toContain('本课还有目标没完成：缺少证据')
    expect(alert.text()).toContain('HTTP 409 · LESSON_CONTRACT_NOT_MET')
    expect(wrapper.find('.ot-retry-result').exists()).toBe(false)
    wrapper.unmount()
  })

  it('服务端 5xx 不泄露底层异常：仅展示带错误码的通用失败说明', async () => {
    const { wrapper } = await mountTools()
    h.retryFinalization.mockRejectedValueOnce(apiError(500, '重试结算失败（FINALIZATION_TERMINAL_INCONSISTENCY）', 'FINALIZATION_TERMINAL_INCONSISTENCY'))
    await wrapper.find('#ot-session-id').setValue('sess_500')
    await wrapper.find('.ot-retryform').trigger('submit')
    await settle()
    const alert = wrapper.find('.ot-retry-error')
    expect(alert.text()).toContain('重试结算失败（HTTP 500）')
    expect(alert.text()).toContain('HTTP 500 · FINALIZATION_TERMINAL_INCONSISTENCY')
    expect(alert.text()).not.toContain('prisma')
    wrapper.unmount()
  })

  it('?sessionId= 深链预填并聚焦输入框，但不自动提交重试；query 变化同步预填', async () => {
    const { wrapper, router } = await mountTools('/admin/system-settings?tab=tools&sessionId=sess_from_cockpit', true)
    try {
      const input = wrapper.find('#ot-session-id')
      expect((input.element as HTMLInputElement).value).toBe('sess_from_cockpit')
      expect(document.activeElement).toBe(input.element)
      expect(h.retryFinalization).not.toHaveBeenCalled()
      // 深链只预填不触发写操作
      expect(wrapper.find('.ot-retry-result').exists()).toBe(false)
      expect(wrapper.find('.ot-retry-error').exists()).toBe(false)

      await router.push('/admin/system-settings?tab=tools&sessionId=sess_next')
      await settle()
      expect((wrapper.find('#ot-session-id').element as HTMLInputElement).value).toBe('sess_next')
      expect(h.retryFinalization).not.toHaveBeenCalled()
    } finally {
      wrapper.unmount()
    }
  })
})

describe('adminBackgroundJobsApi / adminSessionRecoveryApi 契约', () => {
  it('list / requeue / cancel：路径、URL 编码、参数与 POST', async () => {
    h.axiosGet.mockResolvedValueOnce({ data: { success: true, data: { items: [], counts: COUNTS, limit: 50 } } })
    await realJobsApi.list({ status: 'failed', jobType: 'path.stage-design', limit: 50 })
    expect(h.axiosGet).toHaveBeenCalledWith('/admin/background-jobs', {
      params: { status: 'failed', jobType: 'path.stage-design', limit: 50 },
    })

    h.axiosPost.mockResolvedValueOnce({ data: { success: true, data: {} } })
    await realJobsApi.requeue('job/1 x')
    expect(h.axiosPost).toHaveBeenCalledWith('/admin/background-jobs/job%2F1%20x/requeue')

    h.axiosPost.mockResolvedValueOnce({ data: { success: true, data: {} } })
    await realJobsApi.cancel('job/2 x')
    expect(h.axiosPost).toHaveBeenCalledWith('/admin/background-jobs/job%2F2%20x/cancel')
  })

  it('retryFinalization：路径编码并 POST 至 session-recovery 前缀', async () => {
    h.axiosPost.mockResolvedValueOnce({
      data: { success: true, data: { action: 'end_only', endReason: 'manual-end', operationId: 'op', result: { status: 'completed' } } },
    })
    await realRecoveryApi.retryFinalization('sess/1 x')
    expect(h.axiosPost).toHaveBeenCalledWith('/admin/session-recovery/sess%2F1%20x/retry-finalization')
  })
})

describe('座舱结算重试入口（源码守卫）', () => {
  it('仅 finalization_failed 会话露出「结算重试」，点击跳运维工具并预填 sessionId', () => {
    expect(SessionCockpitSource).toContain('v-if="retryableFinalization"')
    expect(SessionCockpitSource).toContain('@click="goFinalizationRetry"')
    expect(SessionCockpitSource).toContain(">结算重试</button>")
    expect(SessionCockpitSource).toContain("const retryableFinalization = computed(() => String(session.value?.status || '') === 'finalization_failed')")
    expect(SessionCockpitSource).toContain("path: '/admin/system-settings'")
    expect(SessionCockpitSource).toContain("query: { tab: 'tools', ...(id ? { sessionId: id } : {}) }")
    // 入口不自动写：只导航预填，重试仍由运维工具面板明确提交
    expect(SessionCockpitSource).not.toContain('adminSessionRecoveryApi')
  })
})
