/**
 * C7 答案暴露日志页（AnswerExposureLogs）回归。
 * 锁：管理端只读 API 调用与过滤参数（userId/pathId/sessionId/limit）、URL 同步、
 * 成功表格（全部关键字段 + 不展示 payload）、loading、空态、错误态（含保留旧行的横幅重试）、limit 校验。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'

const { listMock } = vi.hoisted(() => ({ listMock: vi.fn() }))

vi.mock('@/api/adminApi', () => ({
  adminAnswerExposureLogsApi: { list: listMock },
}))

import AnswerExposureLogs from '../AnswerExposureLogs.vue'

/* 2026-12-22 起答案暴露日志并入执行日志页（?tab=answer-exposure），筛选写回同一个场景路径 */
const PATH = '/admin/execution-logs'

const ROW_A = {
  id: 'aex_a', eventId: 'aex:sess-a:7', userId: 'user-a', pathId: 'path-a', taskId: 'task-a',
  sessionId: 'sess-a', messageId: 7, mode: 'shadow', decisionSource: 'semantic-llm',
  cap: 'none', lexicalCap: 'told', semanticCap: 'cued', semanticOk: true, exposureUnavailable: false,
  occurredAt: '2026-12-20T01:02:03.000Z', payload: { schemaVersion: 'answer-exposure-log/v1', messageSha256: 'deadbeef' },
}
const ROW_B = {
  id: 'aex_b', eventId: 'aex:sess-b:8', userId: 'user-b', pathId: null, taskId: null,
  sessionId: 'sess-b', messageId: 8, mode: 'on', decisionSource: 'unavailable',
  cap: 'none', lexicalCap: 'told', semanticCap: null, semanticOk: false, exposureUnavailable: true,
  occurredAt: '2026-12-20T02:03:04.000Z', payload: null,
}

function okResponse(items: unknown[] = [ROW_A], count = items.length) {
  return { data: { success: true, data: { items, count } } }
}

function makeRouter(): Router {
  return createRouter({
    history: createMemoryHistory(),
    routes: [{ path: PATH, name: 'AnswerExposureLogs', component: AnswerExposureLogs }],
  })
}

const wrappers: VueWrapper[] = []

async function mountPage(query: Record<string, string> = {}) {
  const router = makeRouter()
  await router.push({ path: PATH, query })
  await router.isReady()
  const w = mount(AnswerExposureLogs, { attachTo: document.body, global: { plugins: [router] } })
  wrappers.push(w)
  await flushPromises()
  return { w, router }
}

function inputValue(w: VueWrapper, selector: string): string {
  return (w.find(selector).element as HTMLInputElement).value
}

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

/** 与页面 fmtTime 同口径的本地时间（测试不依赖固定时区）。 */
function localTime(iso: string): string {
  const d = new Date(iso)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

afterEach(() => {
  wrappers.splice(0).forEach((w) => w.unmount())
  document.body.innerHTML = ''
})

beforeEach(() => {
  vi.clearAllMocks()
  listMock.mockResolvedValue(okResponse())
  document.body.innerHTML = ''
})

describe('答案暴露日志页 · 成功渲染', () => {
  it('首次加载只带默认 limit=50；表格渲染全部关键字段，不展示 payload', async () => {
    listMock.mockResolvedValue(okResponse([ROW_A, ROW_B], 2))
    const { w } = await mountPage()

    expect(listMock).toHaveBeenCalledTimes(1)
    expect(listMock).toHaveBeenCalledWith({ limit: 50 })
    expect(w.find('.ael-count').text()).toBe('共 2 条')
    expect(w.find('.ael-empty').exists()).toBe(false)

    const rows = w.findAll('tbody tr.ael-row')
    expect(rows).toHaveLength(2)
    const a = rows[0]
    expect(a.find('.ael-c-time').text()).toBe(localTime(ROW_A.occurredAt))
    expect(a.find('.ael-c-time').attributes('title')).toBe(ROW_A.occurredAt)
    expect(a.find('.ael-c-user').text()).toContain('user-a')
    expect(a.find('.ael-c-path').text()).toContain('path-a')
    expect(a.find('.ael-c-session').text()).toContain('sess-a')
    expect(a.find('.ael-c-message').text()).toBe('7')
    /* OPS-08（2027-01-01）：枚举/布尔中文化上屏，原始码保留在单元格 title 供排查 */
    expect(a.find('.ael-c-mode').text()).toBe('影子（仅记录）')
    expect(a.find('.ael-c-mode span').attributes('title')).toBe('mode=shadow')
    expect(a.find('.ael-c-source').text()).toBe('语义裁判')
    expect(a.find('.ael-c-source span').attributes('title')).toBe('decisionSource=semantic-llm')
    expect(a.find('.ael-c-cap').text()).toBe('未触发')
    expect(a.find('.ael-c-cap span').attributes('title')).toBe('cap=none')
    expect(a.find('.ael-c-lexical').text()).toBe('告知')
    expect(a.find('.ael-c-lexical span').attributes('title')).toBe('lexicalCap=told')
    expect(a.find('.ael-c-semantic').text()).toBe('提示')
    expect(a.find('.ael-c-semantic span').attributes('title')).toBe('semanticCap=cued')
    expect(a.find('.ael-c-semantic-ok').text()).toBe('是')
    expect(a.find('.ael-c-semantic-ok span').attributes('title')).toContain('semanticOk=true')
    expect(a.find('.ael-c-unavailable').text()).toBe('否')
    expect(a.find('.ael-c-unavailable span').attributes('title')).toContain('exposureUnavailable=false')

    const b = rows[1]
    expect(b.find('.ael-c-path').text()).toBe('—')
    expect(b.find('.ael-c-mode').text()).toBe('开启')
    expect(b.find('.ael-c-source').text()).toBe('不可用')
    expect(b.find('.ael-c-lexical').text()).toBe('告知')
    expect(b.find('.ael-c-semantic').text()).toBe('—')
    expect(b.find('.ael-c-semantic-ok').text()).toBe('否')
    expect(b.find('.ael-c-unavailable').text()).toBe('是')
    expect(b.find('.ael-c-unavailable span').attributes('title')).toContain('fail-open')

    // payload（hash/诊断/引文）不在此页展示
    const text = w.text()
    expect(text).not.toContain('answer-exposure-log/v1')
    expect(text).not.toContain('deadbeef')
    expect(text).not.toContain('messageSha256')
  })

  it('loading：请求未返回时显示骨架、刷新禁用、计数为加载中；返回后出表', async () => {
    let resolveLoad!: (value: unknown) => void
    listMock.mockReturnValueOnce(new Promise((resolve) => { resolveLoad = resolve }))
    const router = makeRouter()
    await router.push(PATH)
    await router.isReady()
    const w = mount(AnswerExposureLogs, { attachTo: document.body, global: { plugins: [router] } })
    wrappers.push(w)
    await flushPromises()

    expect(w.find('.ael-skeleton').exists()).toBe(true)
    expect(w.find('.ael-refresh').attributes('disabled')).toBeDefined()
    expect(w.find('.ael-refresh').text()).toBe('刷新中…')
    expect(w.find('.ael-count').text()).toBe('加载中…')

    resolveLoad(okResponse([ROW_A]))
    await flushPromises()
    expect(w.find('.ael-skeleton').exists()).toBe(false)
    expect(w.findAll('.ael-row')).toHaveLength(1)
    expect(w.find('.ael-refresh').attributes('disabled')).toBeUndefined()
    expect(w.find('.ael-count').text()).toBe('共 1 条')
  })
})

describe('答案暴露日志页 · 过滤参数与 URL', () => {
  it('URL 预填筛选并 trim 后请求：userId/pathId/sessionId/limit', async () => {
    listMock.mockResolvedValue(okResponse([ROW_A]))
    const { w } = await mountPage({ userId: ' user-a ', pathId: ' path-a ', sessionId: ' sess-a ', limit: '20' })

    expect(listMock).toHaveBeenCalledTimes(1)
    expect(listMock).toHaveBeenCalledWith({ userId: 'user-a', pathId: 'path-a', sessionId: 'sess-a', limit: 20 })
    expect(inputValue(w, '.ael-user-input')).toBe('user-a')
    expect(inputValue(w, '.ael-path-input')).toBe('path-a')
    expect(inputValue(w, '.ael-session-input')).toBe('sess-a')
    expect(inputValue(w, '.ael-limit-input')).toBe('20')
    expect(w.find('.ael-clear').exists()).toBe(true)
  })

  it('提交表单：筛选写进 URL 并重新请求；清空筛选回默认值', async () => {
    const { w, router } = await mountPage()
    expect(listMock).toHaveBeenCalledWith({ limit: 50 })

    await w.find('.ael-user-input').setValue(' user-a ')
    await w.find('.ael-path-input').setValue('path-a')
    await w.find('.ael-session-input').setValue('sess-a')
    await w.find('.ael-limit-input').setValue('20')
    await w.find('.ael-filters').trigger('submit')
    await flushPromises()

    expect(router.currentRoute.value.path).toBe(PATH)
    expect(router.currentRoute.value.query).toEqual({ userId: 'user-a', pathId: 'path-a', sessionId: 'sess-a', limit: '20' })
    expect(listMock).toHaveBeenLastCalledWith({ userId: 'user-a', pathId: 'path-a', sessionId: 'sess-a', limit: 20 })
    expect(w.find('.ael-clear').exists()).toBe(true)

    await w.find('.ael-clear').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query).toEqual({})
    expect(listMock).toHaveBeenLastCalledWith({ limit: 50 })
    expect(inputValue(w, '.ael-user-input')).toBe('')
    expect(inputValue(w, '.ael-path-input')).toBe('')
    expect(inputValue(w, '.ael-session-input')).toBe('')
    expect(inputValue(w, '.ael-limit-input')).toBe('50')
    expect(w.find('.ael-clear').exists()).toBe(false)
  })

  it('limit 非 1–200 整数：阻止提交、不改 URL、不请求；修正后可提交', async () => {
    const { w, router } = await mountPage()

    await w.find('.ael-limit-input').setValue('201')
    expect(w.find('.ael-limit-err').exists()).toBe(true)
    expect(w.find('.ael-limit-err').text()).toContain('1–200')
    await w.find('.ael-filters').trigger('submit')
    await flushPromises()
    expect(listMock).toHaveBeenCalledTimes(1)
    expect(router.currentRoute.value.query).toEqual({})

    await w.find('.ael-limit-input').setValue('abc')
    await w.find('.ael-filters').trigger('submit')
    await flushPromises()
    expect(listMock).toHaveBeenCalledTimes(1)

    await w.find('.ael-limit-input').setValue('200')
    expect(w.find('.ael-limit-err').exists()).toBe(false)
    await w.find('.ael-filters').trigger('submit')
    await flushPromises()
    expect(router.currentRoute.value.query).toEqual({ limit: '200' })
    expect(listMock).toHaveBeenLastCalledWith({ limit: 200 })
  })

  it('URL 变化（前进/后退/手改地址）触发重查并回填输入框', async () => {
    const { w, router } = await mountPage()

    await router.push({ path: PATH, query: { sessionId: 'sess-b', limit: '100' } })
    await flushPromises()
    expect(listMock).toHaveBeenLastCalledWith({ sessionId: 'sess-b', limit: 100 })
    expect(inputValue(w, '.ael-session-input')).toBe('sess-b')
    expect(inputValue(w, '.ael-limit-input')).toBe('100')
  })
})

describe('答案暴露日志页 · 空态 / 错误态 / 刷新', () => {
  it('空态：无日志显示空态且不重复挂刷新按钮，不渲染空表格；点卡头刷新重新请求', async () => {
    listMock.mockResolvedValue(okResponse([], 0))
    const { w } = await mountPage()

    expect(w.find('.ael-empty').exists()).toBe(true)
    expect(w.find('.ael-empty').text()).toContain('暂无答案暴露日志')
    expect(w.find('.ael-count').text()).toBe('共 0 条')
    expect(w.find('table.ael-table').exists()).toBe(false)
    // 卡头已有 .ael-refresh，空态内不再放重复的刷新按钮
    expect(w.find('.ael-empty .mk-empty__action').exists()).toBe(false)

    listMock.mockClear()
    await w.find('.ael-refresh').trigger('click')
    await flushPromises()
    expect(listMock).toHaveBeenCalledWith({ limit: 50 })
  })

  it('带筛选的空态说明当前筛选，主操作是清空筛选', async () => {
    listMock.mockResolvedValue(okResponse([], 0))
    const { w, router } = await mountPage({ pathId: 'path-none', limit: '20' })

    expect(w.find('.ael-empty').text()).toContain('当前筛选下没有答案暴露日志')
    expect(w.find('.ael-empty').text()).toContain('路径 path-none')
    expect(w.find('.ael-empty .mk-empty__action').text()).toBe('清空筛选')

    await w.find('.ael-empty .mk-empty__action').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query).toEqual({})
    expect(listMock).toHaveBeenLastCalledWith({ limit: 50 })
  })

  it('初始加载失败：错误态（role=alert）展示服务端消息并可重试成功', async () => {
    listMock.mockRejectedValueOnce({ message: '读取答案暴露日志失败（DB）', status: 500 })
    const { w } = await mountPage()

    expect(w.find('.ael-error-state').exists()).toBe(true)
    expect(w.find('.ael-error-state').text()).toContain('答案暴露日志加载失败')
    expect(w.find('.ael-error-state').text()).toContain('读取答案暴露日志失败（DB）')
    expect(w.find('.ael-row').exists()).toBe(false)
    expect(w.find('.ael-count').text()).toBe('')

    listMock.mockResolvedValueOnce(okResponse([ROW_A]))
    await w.find('.ael-error-state .mk-empty__action').trigger('click')
    await flushPromises()
    expect(listMock).toHaveBeenCalledTimes(2)
    expect(w.findAll('.ael-row')).toHaveLength(1)
    expect(w.find('.ael-error-state').exists()).toBe(false)
  })

  it('200 + success:false 信封按错误处理，不显示成空表', async () => {
    listMock.mockResolvedValue({ data: { success: false, error: { message: '无权查看答案暴露日志' } } })
    const { w } = await mountPage()
    expect(w.find('.ael-error-state').exists()).toBe(true)
    expect(w.find('.ael-error-state').text()).toContain('无权查看答案暴露日志')
    expect(w.find('.ael-empty').exists()).toBe(false)
  })

  it('刷新失败：保留旧行 + 行内错误横幅（role=alert），横幅重试成功恢复', async () => {
    listMock.mockResolvedValueOnce(okResponse([ROW_A]))
    const { w } = await mountPage()
    expect(w.findAll('.ael-row')).toHaveLength(1)

    listMock.mockRejectedValueOnce({ message: '刷新失败：服务暂时不可用', status: 503 })
    await w.find('.ael-refresh').trigger('click')
    await flushPromises()
    const banner = w.find('.ael-error-banner')
    expect(banner.exists()).toBe(true)
    expect(banner.attributes('role')).toBe('alert')
    expect(banner.text()).toContain('刷新失败：服务暂时不可用')
    expect(w.findAll('.ael-row')).toHaveLength(1)
    expect(w.find('.ael-error-state').exists()).toBe(false)

    listMock.mockResolvedValueOnce(okResponse([ROW_A, ROW_B], 2))
    await banner.find('.mk-alert__btn').trigger('click')
    await flushPromises()
    expect(w.find('.ael-error-banner').exists()).toBe(false)
    expect(w.findAll('.ael-row')).toHaveLength(2)
    expect(w.find('.ael-count').text()).toBe('共 2 条')
  })

  it('刷新：沿用当前 URL 筛选参数重新请求', async () => {
    const { w } = await mountPage({ userId: 'user-a', limit: '20' })
    expect(listMock).toHaveBeenLastCalledWith({ userId: 'user-a', limit: 20 })
    listMock.mockClear()
    listMock.mockResolvedValueOnce(okResponse([ROW_A, ROW_B], 2))
    await w.find('.ael-refresh').trigger('click')
    await flushPromises()
    expect(listMock).toHaveBeenCalledWith({ userId: 'user-a', limit: 20 })
    expect(w.findAll('.ael-row')).toHaveLength(2)
  })
})
