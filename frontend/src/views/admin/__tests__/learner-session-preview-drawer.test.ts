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

  /* 2026-12-21 用户走查（wf_test_20261219 同型数据）：后端 normalizeSummaryConstants 用
     actionPlan 合成 practiceAdvice（`1. …\n2. …`），旧实现拿整段与单条 trim 精确比较，
     永远不相等 → 3 条练习建议原样又在「后续行动」里出现一遍。以下夹具取自本机同型虚拟
     学习者陈宇的已完成正课（真实实测数据）。 */
  it('真实同型 wrapup：编号多行练习建议不再重复进「后续行动」，只留独有的待验证条', async () => {
    const practiceAdvice = [
      '1. 下节课开场先判这个现场：(1,0)、(0,1)、(1,1)、(2,1) 里把 (1,1) 换成 (2,2)，秩会变吗？',
      '2. 拿一组三个三维向量，先画箭头猜独立方向个数，再用初等行变换算秩，对照两边是否一致。',
      '3. 把「β 能被 α₁、α₂ 凑出」写成 β=k₁α₁+k₂α₂，自己给一组数并解出具体系数。',
    ].join('\n')
    const actionPlan = [
      '待验证：你回头想想，这套「数方向」的画面，跟你之前算矩阵、解方程组时的哪一步能对上？',
      '下节课开场先判这个现场：(1,0)、(0,1)、(1,1)、(2,1) 里把 (1,1) 换成 (2,2)，秩会变吗？',
      '拿一组三个三维向量，先画箭头猜独立方向个数，再用初等行变换算秩，对照两边是否一致。',
      '把「β 能被 α₁、α₂ 凑出」写成 β=k₁α₁+k₂α₂，自己给一组数并解出具体系数。',
    ]
    getRealSessionConsole.mockResolvedValueOnce({
      data: {
        data: {
          ...payload,
          teaching: {
            ...payload.teaching,
            wrapup: {
              status: 'complete',
              summary: {
                topicSummary: '秩是独立方向个数',
                knowledgeSummary: '已掌握：秩是独立方向个数',
                learningEvaluation: '理解到位',
                practiceAdvice,
                keyTakeaways: ['秩数的是独立方向的个数，不是箭头的个数。', '看能不能按系数拼出它就行。'],
                actionPlan,
              },
            },
          },
        },
      },
    })
    const w = await mountOpen()
    const blocks = w.findAll('.ld-sess-sum')
    const adviceBlock = blocks.find((b) => b.find('.ld-sess-sum__label').text() === '练习建议')!
    const followBlock = blocks.find((b) => b.find('.ld-sess-sum__label').text() === '后续行动')!
    expect(adviceBlock.find('.ld-sess-sum__text').text()).toContain('1. 下节课开场先判这个现场')
    // 后续行动只剩 actionPlan 里未在其它块出现过的「待验证」问句
    const followItems = followBlock.findAll('li').map((li) => li.text())
    expect(followItems).toHaveLength(1)
    expect(followItems[0]).toContain('待验证：你回头想想')
    // 三条练习建议各自只在「练习建议」出现一次（全抽屉不重复）
    for (const line of ['下节课开场先判这个现场', '拿一组三个三维向量', '把「β 能被 α₁、α₂ 凑出」']) {
      expect(w.text().split(line).length - 1, line).toBe(1)
    }
    w.unmount()
  })

  it('延伸课只有 1 条老师开场消息：抽屉写「1 条 · 学习者 0 次发言」，与列表 0 次发言同口径', async () => {
    getRealSessionConsole.mockResolvedValueOnce({
      data: {
        data: {
          kind: 'teaching',
          sessionId: 's-ext',
          teaching: {
            topic: '用二维箭头画面判断一组向量里有几个独立方向',
            status: 'timeout',
            messages: [{ role: 'assistant', content: '先看这组箭头，凭画面直觉判断。', time: null }],
            wrapup: null,
          },
        },
      },
    })
    const w = await mountOpen()
    const meta = w.find('.ld-sess-msgs__count')
    expect(meta.text()).toBe('1 条 · 学习者 0 次发言')
    expect(meta.attributes('title')).toContain('共 1 条消息（老师 1 条 · 学习者 0 条）')
    expect(w.find('.ld-sess-msg').text()).toContain('先看这组箭头')
    w.unmount()
  })

  it('普通课堂：抽屉同时给出消息总数与学习者发言数（2 条 = 老师 1 + 学习者 1）', async () => {
    getRealSessionConsole.mockResolvedValueOnce({
      data: {
        data: {
          ...payload,
          teaching: {
            ...payload.teaching,
            messages: [
              { role: 'user', content: '我不懂递归', time: '2026-11-10T10:01:00Z' },
              { role: 'assistant', content: '先看基线条件', time: null },
            ],
          },
        },
      },
    })
    const w = await mountOpen()
    const meta = w.find('.ld-sess-msgs__count')
    expect(meta.text()).toBe('2 条 · 学习者 1 次发言')
    expect(meta.attributes('title')).toContain('共 2 条消息（老师 1 条 · 学习者 1 条）')
    w.unmount()
  })
})
