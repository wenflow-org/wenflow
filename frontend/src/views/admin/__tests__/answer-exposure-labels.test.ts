/**
 * OPS-08 回归（2027-01-01 B 端审查）：答案暴露日志枚举/布尔中文化 + 原始码保留 + 口径说明。
 */
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'

const { listMock } = vi.hoisted(() => ({ listMock: vi.fn() }))
vi.mock('@/api/adminApi', () => ({ adminAnswerExposureLogsApi: { list: listMock } }))

import AnswerExposureLogs from '../AnswerExposureLogs.vue'
import {
  exposureBoolLabel,
  exposureCapLabel,
  exposureModeLabel,
  exposureRawTitle,
  exposureSourceLabel,
} from '../answerExposureLabels'

const PATH = '/admin/execution-logs'
const ROW = {
  id: 'aex_a', eventId: 'aex:sess-a:7', userId: 'user-a', pathId: 'path-a', taskId: 'task-a',
  sessionId: 'sess-a', messageId: 7, mode: 'off', decisionSource: 'lexical-guard',
  cap: 'none', lexicalCap: 'none', semanticCap: null, semanticOk: null, exposureUnavailable: false,
  occurredAt: '2026-12-20T01:02:03.000Z', payload: null,
}

const wrappers: VueWrapper[] = []
afterEach(() => { wrappers.splice(0).forEach((w) => w.unmount()); document.body.innerHTML = '' })
beforeEach(() => { vi.clearAllMocks(); document.body.innerHTML = '' })

async function mountPage(items: unknown[] = [ROW]) {
  listMock.mockResolvedValue({ data: { success: true, data: { items, count: items.length } } })
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: PATH, component: AnswerExposureLogs }] })
  await router.push(PATH)
  await router.isReady()
  const w = mount(AnswerExposureLogs, { attachTo: document.body, global: { plugins: [router] } })
  wrappers.push(w)
  await flushPromises()
  return w
}

describe('OPS-08 答案暴露日志中文化', () => {
  it('映射纯函数：off/shadow/on、lexical-guard/semantic-llm/unavailable、none/cued/told、布尔、未知回落', () => {
    expect(exposureModeLabel('off')).toBe('关闭')
    expect(exposureModeLabel('shadow')).toBe('影子（仅记录）')
    expect(exposureModeLabel('on')).toBe('开启')
    expect(exposureSourceLabel('lexical-guard')).toBe('词法护栏')
    expect(exposureSourceLabel('semantic-llm')).toBe('语义裁判')
    expect(exposureSourceLabel('unavailable')).toBe('不可用')
    expect(exposureCapLabel('none')).toBe('未触发')
    expect(exposureCapLabel('cued')).toBe('提示')
    expect(exposureCapLabel('told')).toBe('告知')
    expect(exposureBoolLabel(true)).toBe('是')
    expect(exposureBoolLabel(false)).toBe('否')
    expect(exposureBoolLabel(null)).toBe('—')
    expect(exposureBoolLabel(undefined)).toBe('—')
    // 未知枚举不吞：回落原码
    expect(exposureModeLabel('new-mode')).toBe('new-mode')
    expect(exposureSourceLabel('new-src')).toBe('new-src')
    expect(exposureCapLabel('new-cap')).toBe('new-cap')
    expect(exposureRawTitle('mode', 'off')).toBe('mode=off')
    expect(exposureRawTitle('semanticCap', null)).toBe('semanticCap（空）')
  })

  it('6 行同款 off/lexical-guard 不再直出英文：上屏中文、title 留原码；口径说明可展开', async () => {
    const w = await mountPage()
    const row = w.find('tbody tr.ael-row')
    expect(row.find('.ael-c-mode').text()).toBe('关闭')
    expect(row.find('.ael-c-mode span').attributes('title')).toBe('mode=off')
    expect(row.find('.ael-c-source').text()).toBe('词法护栏')
    expect(row.find('.ael-c-source span').attributes('title')).toBe('decisionSource=lexical-guard')
    expect(row.find('.ael-c-cap').text()).toBe('未触发')
    expect(row.find('.ael-c-lexical').text()).toBe('未触发')
    expect(row.find('.ael-c-unavailable').text()).toBe('否')
    // 表头口径：暴露不可用列名改为「语义裁判不可用」，不再双重否定
    expect(w.find('thead').text()).toContain('语义裁判不可用')
    expect(w.find('thead').text()).not.toContain('暴露不可用')
    // 口径说明：默认折叠（details 不带 open），正文只留「何时记录 + 看列头悬停」；
    // 详细取值口径已挂在各列表头 title（不再在正文铺 6 条）。
    const notes = w.find('details.ael-notes')
    expect(notes.exists()).toBe(true)
    expect(notes.attributes('open')).toBeUndefined()
    expect(notes.find('summary').text()).toContain('口径说明')
    const body = notes.find('.ael-notes__body').text()
    expect(body).toContain('何时记录')
    expect(body).toContain('元数据')
    expect(body).toContain('列头悬停')
    const heads = w.findAll('thead th').map((th) => th.attributes('title') ?? '').join(' | ')
    expect(heads).toContain('影子')
    expect(heads).toContain('fail-open')
    expect(heads).toContain('未拦截')
    expect(heads).toContain('词法护栏')
  })
})
