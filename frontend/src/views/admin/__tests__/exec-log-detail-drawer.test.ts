import { describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import ExecLogDetailDrawer from '../ExecLogDetailDrawer.vue'
import type { TraceSpan } from '../store'
import type { LogDetail, PromptMetaRow } from '../live'

vi.mock('@/api/adminApi', () => ({
  adminAgentsApi: { getLogs: vi.fn(async () => ({ data: { data: { logs: [] } } })) }
}))

const log: TraceSpan = {
  id: 's1',
  traceId: 'tr:2026_2ade7a',
  kind: 'call',
  agent: 'path-planning',
  stage: 'path-planning',
  title: '路径生成超时',
  startMs: 0,
  durationMs: 1200,
  status: 'err',
  detail: 'provider timeout',
  execLayer: 'skill',
  model: 'deepseek-v4.1-flash',
  sessionId: 'se:2026_2ade7a',
  errorCode: 'provider_timeout',
  errorCategory: 'provider_timeout',
  promptTokens: 620,
  completionTokens: 80
}

const slim = JSON.stringify({
  __slim: true,
  bytes: 10752,
  sha256: 'd2f3a8ed',
  head: '第一行\n第二行 "引号"'
})

const detail: LogDetail = {
  input: slim,
  output: '{"ok":true}',
  attempts: [
    {
      promptAttemptNo: 1,
      transportAttemptNo: 1,
      maxAttempts: 2,
      provider: 'deepseek',
      routeSource: 'primary',
      model: 'deepseek-v4.1-flash',
      endpointHost: 'api.example.com',
      success: false,
      willRetry: true,
      backoffMs: 800,
      statusCode: 504,
      errorCategory: 'provider_timeout',
      errorCode: 'provider_timeout',
      errorMessage: 'upstream timeout',
      durationMs: 1200,
      timeoutMs: 30000,
      promptTokens: 620,
      completionTokens: null,
      finishReason: '',
      ttftMs: null,
      promptCacheHitTokens: null,
      promptCacheMissTokens: null
    }
  ],
  attemptCount: 2,
  maxAttempts: 2
}

const prompt: PromptMetaRow = {
  agentId: 'skill:path-planning',
  traceId: log.traceId,
  version: 3,
  drift: true,
  tokens: '输入 620 / 输出 80',
  errorCode: '',
  errorMessage: '',
  userPayload: slim,
  rawModelOutput: '模型原文\n第二行',
  extractedJson: '',
  normalizedOutput: ''
}

describe('执行日志详情抽屉', () => {
  it('三个页签各管一件事，默认落在输入与输出', async () => {
    const w = mount(ExecLogDetailDrawer, { props: { log, detail, prompt } })
    const tabs = w.findAll('.mk-subtab').map((b) => b.text())
    expect(tabs[0]).toBe('输入与输出')
    expect(tabs[1]).toBe('Prompt / 消息')
    expect(tabs[2]).toContain('调用时间线')
    expect(w.findAll('.payload-block')).toHaveLength(2)
    w.unmount()
  })

  it('Trace ID / 会话 ID 可点：分别发 open-trace 与 filter-session，不再只能复制', async () => {
    const w = mount(ExecLogDetailDrawer, { props: { log, detail, prompt } })
    const ids = w.findAll('.exec-drawer__idlink')
    expect(ids).toHaveLength(2)
    await ids[0].trigger('click')
    await ids[1].trigger('click')
    expect(w.emitted('open-trace')).toHaveLength(1)
    expect(w.emitted('filter-session')?.[0]).toEqual([log.sessionId])
    w.unmount()
  })

  it('__slim 解包：顶栏给原长，正文是 head 的真换行文本，切原始 JSON 可回看包装', async () => {
    const w = mount(ExecLogDetailDrawer, { props: { log, detail, prompt } })
    const first = w.findAll('.payload-block')[0]
    expect(first.find('.payload-block__meta').text()).toContain('已截断')
    expect(first.find('.payload-block__meta').text()).toContain('10.5 KB')
    expect(first.find('.payload-block__body').text()).toContain('第一行\n第二行 "引号"')

    await first.findAll('.payload-block__toggle button').find((b) => b.text() === '原始 JSON')!.trigger('click')
    const raw = first.find('.payload-block__body').text()
    expect(raw).toContain('"__slim":true')
    expect(raw).toContain('\\n')
    w.unmount()
  })

  it('Prompt / 消息页签渲染请求消息与模型原文', async () => {
    const w = mount(ExecLogDetailDrawer, { props: { log, detail, prompt } })
    await w.findAll('.mk-subtab').find((b) => b.text().includes('Prompt'))!.trigger('click')
    const labels = w.findAll('.payload-block__label').map((n) => n.text())
    expect(labels).toEqual(['请求消息', '模型原文'])
    expect(w.find('.exec-drawer__drift').text()).toBe('运行时不一致')
    w.unmount()
  })

  it('调用时间线页签展示逐次尝试与重试', async () => {
    const w = mount(ExecLogDetailDrawer, { props: { log, detail, prompt } })
    await w.findAll('.mk-subtab').find((b) => b.text().includes('调用时间线'))!.trigger('click')
    expect(w.find('.exec-attempt').exists()).toBe(true)
    expect(w.find('.exec-attempt__no').text()).toContain('第 1 次调用')
    expect(w.find('.exec-attempt__retry').text()).toContain('800ms')
    expect(w.find('.exec-attempt__err').text()).toContain('upstream timeout')
    w.unmount()
  })

  it('关闭按钮只发 close，不在组件内擅自改宿主状态', async () => {
    const w = mount(ExecLogDetailDrawer, { props: { log, detail, prompt } })
    await w.find('button[aria-label="关闭执行详情"]').trigger('click')
    expect(w.emitted('close')).toHaveLength(1)
    w.unmount()
  })

  it('对齐审计抽屉模板：状态徽标 + 事实条 + 无底栏', () => {
    const w = mount(ExecLogDetailDrawer, { props: { log, detail, prompt } })
    expect(w.find('.admin-drawer').exists()).toBe(true)
    const badge = w.find('.admin-status-badge')
    expect(badge.text()).toContain('失败')
    expect(badge.find('.admin-status-badge__dot').exists()).toBe(true)
    const facts = w.findAll('.exec-drawer__facts dt').map((n) => n.text())
    expect(facts.slice(0, 5)).toEqual(['模型', '错误码', 'Trace ID', '关联会话', '耗时'])
    /* 底栏整条撤掉（2026-12-09 抽屉审计）：原先「调用时间线」（页签行里已有同一动作）
       与「复制追踪标识」（Trace ID 旁的图标已有）在底栏各重复一次；收完之后只剩「关闭」，
       而页头 ✕ 做的是同一件事，于是这条底栏本身就是空的。 */
    expect(w.find('.admin-drawer__foot').exists()).toBe(false)
    w.unmount()
  })

  it('initialTab=timeline：打开即落在调用时间线并聚合链路', async () => {
    const w = mount(ExecLogDetailDrawer, {
      props: { log, detail, prompt, initialTab: 'timeline', openSeq: 1 },
    })
    await flushPromises()
    expect(w.find('#exec-detail-panel-timeline').exists()).toBe(true)
    expect(w.find('.trace-chain').exists()).toBe(true)
    w.unmount()
  })

  it('打开时聚焦抽屉面板（关闭后回焦由宿主列表负责）', () => {
    const trigger = document.createElement('button')
    document.body.appendChild(trigger)
    trigger.focus()
    expect(document.activeElement).toBe(trigger)

    const w = mount(ExecLogDetailDrawer, {
      attachTo: document.body,
      props: { log, detail, prompt },
    })
    expect(document.activeElement).toBe(w.find('.admin-drawer__panel').element)

    w.unmount()
    trigger.remove()
  })
})
