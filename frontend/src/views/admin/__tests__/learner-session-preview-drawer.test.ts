/**
 * 课堂只读预览抽屉（2026-11-11 学习者详情评审 P1）：
 * - 打开时才请求 /admin/session-console/:id（复用课堂座舱的只读端点）
 * - 只读展示单课总结 + 对话记录，头部的「展开全屏监控」只发事件，由页面决定进入原课堂页
 * - Esc / 遮罩点击 / 关闭按钮都只发 close，不自行导航
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { nextTick } from 'vue'

const getRealSessionConsole = vi.hoisted(() => vi.fn())

vi.mock('@/api/adminApi', () => ({
  adminVirtualLearnersApi: { getRealSessionConsole },
}))

import LearnerSessionPreviewDrawer from '../LearnerSessionPreviewDrawer.vue'

const payload = {
  kind: 'teaching',
  sessionId: 's1',
  teaching: {
    topic: '递归入门',
    status: 'completed',
    startTime: '2026-11-10T10:00:00Z',
    messages: [
      { role: 'user', content: '我不懂递归', time: '2026-11-10T10:01:00Z' },
      { role: 'assistant', content: '先看基线条件', time: null },
    ],
    wrapup: {
      status: 'complete',
      summary: {
        topicSummary: '递归的基线条件与递推',
        knowledgeSummary: '掌握基线条件',
        learningEvaluation: '理解到位',
        practiceAdvice: '',
      },
    },
  },
}

async function mountOpen() {
  const w = mount(LearnerSessionPreviewDrawer, {
    props: { open: false, sessionId: 's1' },
    attachTo: document.body,
  })
  await w.setProps({ open: true })
  await flushPromises()
  await nextTick()
  return w
}

describe('LearnerSessionPreviewDrawer', () => {
  beforeEach(() => {
    getRealSessionConsole.mockReset().mockResolvedValue({ data: { data: payload } })
    document.body.innerHTML = ''
  })

  it('关闭态不渲染、不请求；打开后按会话 id 取数并渲染总结与对话', async () => {
    const w = mount(LearnerSessionPreviewDrawer, { props: { open: false, sessionId: 's1' } })
    expect(w.find('.mk-drawer').exists()).toBe(false)
    expect(getRealSessionConsole).not.toHaveBeenCalled()

    await w.setProps({ open: true })
    await flushPromises()
    expect(getRealSessionConsole).toHaveBeenCalledWith('s1')
    expect(w.find('.mk-drawer').exists()).toBe(true)
    const panel = w.find('.ld-sess-drawer')
    expect(panel.attributes('role')).toBe('dialog')
    expect(panel.attributes('aria-modal')).toBe('true')
    expect(w.text()).toContain('递归入门')
    expect(w.text()).toContain('递归的基线条件与递推')
    expect(w.text()).toContain('掌握基线条件')
    expect(w.text()).toContain('我不懂递归')
    expect(w.text()).toContain('先看基线条件')
    expect(w.text()).toContain('学习者')
    expect(w.text()).toContain('老师')
    // 2026-11-11：时间统一 YYYY-MM-DD HH:mm（不再用 cockpitFormat.formatTime 的 2026/11/10 …）
    expect(w.find('.ld-sess-msg__time').text()).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)
    expect(w.find('.mk-drawer__sub').text()).toMatch(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}/)
    w.unmount()
  })

  it('「展开全屏监控」只发 expand，关闭按钮只发 close', async () => {
    const w = await mountOpen()
    const expand = w.findAll('.ld-sess-drawer__actions button').find((b) => b.text() === '展开全屏监控')!
    await expand.trigger('click')
    expect(w.emitted('expand')).toHaveLength(1)

    await w.find('.mk-drawer__close').trigger('click')
    expect(w.emitted('close')).toHaveLength(1)
    w.unmount()
  })

  it('Esc 与遮罩点击都发 close', async () => {
    const w = await mountOpen()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await nextTick()
    expect(w.emitted('close')).toHaveLength(1)

    const mask = w.find('.mk-drawer__mask')
    await mask.trigger('mousedown')
    await mask.trigger('mouseup')
    expect(w.emitted('close')).toHaveLength(2)
    w.unmount()
  })

  it('接口失败时给错误态与重试入口，不把失败说成空记录', async () => {
    getRealSessionConsole.mockRejectedValueOnce(new Error('boom'))
    const w = await mountOpen()
    expect(w.text()).toContain('课堂记录读取失败')
    expect(w.text()).toContain('boom')
    expect(w.find('.mk-empty').exists()).toBe(true)
    w.unmount()
  })

  /* 2026-12-05 抽屉走查：超时课堂的 wrapup 由后端 `timeout-fallback` 兜底，
     summary 四段全是固定占位句（「本次会话未正常结束…」「暂未确认掌握的知识点。」
     「未生成学习评价。」「重新开始本节…」）。这些句子进抽屉后各占一个带标题的段落，
     把真正有内容的知识点进度和对话挤到半屏之下。 */
  it('降级总结只出一行说明 + 真实知识点进度，占位句不再逐段列出', async () => {
    getRealSessionConsole.mockResolvedValueOnce({
      data: {
        data: {
          kind: 'teaching',
          sessionId: 's1',
          teaching: {
            topic: '差序格局',
            status: 'timeout',
            startTime: '2026-11-30T02:31:10Z',
            messages: [{ role: 'assistant', content: '先把原文摆出来', time: null }],
            wrapup: {
              status: 'summary-only',
              sources: { evaluation: 'failed', summary: 'timeout-fallback' },
              summary: {
                topicSummary: '本次会话未正常结束，为你保留了基础学习记录。',
                knowledgeSummary: '暂未确认掌握的知识点。',
                learningEvaluation: '未生成学习评价。',
                practiceAdvice: '重新开始本节，完成一次完整的学习后这里会给出完整建议。',
                knowledgeItems: [
                  { name: '提取原文界定句', status: 'learning', progress: 75 },
                  { name: '评估差序格局的适用边界', status: 'learning', progress: 60 },
                ],
              },
            },
          },
        },
      },
    })
    const w = await mountOpen()
    // 一行灰条说清为什么没有总结
    expect(w.find('.ld-sess-stalled').exists()).toBe(true)
    expect(w.text()).toContain('课堂超时中断')
    // 真实的进度照旧在
    expect(w.findAll('.ld-sess-kp')).toHaveLength(2)
    expect(w.text()).toContain('提取原文界定句')
    expect(w.text()).toContain('75%')
    // 占位句一个都不进抽屉
    expect(w.text()).not.toContain('为你保留了基础学习记录')
    expect(w.text()).not.toContain('暂未确认掌握的知识点')
    expect(w.text()).not.toContain('未生成学习评价')
    expect(w.text()).not.toContain('重新开始本节')
    expect(w.findAll('.ld-sess-sum')).toHaveLength(0)
    w.unmount()
  })

  it('对话记录用同一套 markdown 渲染，不再裸露星号/标题语法', async () => {
    getRealSessionConsole.mockResolvedValueOnce({
      data: {
        data: {
          ...payload,
          teaching: {
            ...payload.teaching,
            messages: [{ role: 'assistant', content: '## 递归要点\n\n先想 **基线条件**，再看递推。', time: null }],
          },
        },
      },
    })
    const w = await mountOpen()
    const body = w.find('.ld-sess-msg__text')
    expect(body.find('h2').text()).toBe('递归要点')
    expect(body.find('strong').text()).toBe('基线条件')
    expect(body.text()).not.toContain('**')
    expect(body.text()).not.toContain('##')
    w.unmount()
  })

  it('actionPlan 与练习建议同一句时只出现一次；独有的后续行动单列', async () => {
    const shared = '每天练 5 分钟'
    getRealSessionConsole.mockResolvedValueOnce({
      data: {
        data: {
          ...payload,
          teaching: {
            ...payload.teaching,
            wrapup: {
              status: 'complete',
              summary: {
                topicSummary: '递归的基线条件与递推',
                knowledgeSummary: '掌握基线条件',
                learningEvaluation: '理解到位',
                practiceAdvice: shared,
                keyTakeaways: ['记住基线条件'],
                actionPlan: [shared, '写三行递归并手推一遍'],
              },
            },
          },
        },
      },
    })
    const w = await mountOpen()
    expect(w.text().split(shared)).toHaveLength(2) // 出现一次
    expect(w.text()).toContain('后续行动')
    expect(w.text()).toContain('写三行递归并手推一遍')
    // 重复的 actionPlan 不再作为额外的要点/后续行动重复渲染
    expect(w.findAll('.ld-sess-takeaways li').map((li) => li.text())).toEqual(['记住基线条件', '写三行递归并手推一遍'])
    w.unmount()
  })
})
