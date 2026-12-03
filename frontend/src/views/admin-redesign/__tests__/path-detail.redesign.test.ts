/**
 * PathDetail 路径深链适配层（2026-10-12 拍板：路径不再有独立详情页）。
 *
 * 断言 = 解析行为与数据诚实性：
 *  - 有关联对话 → 就地换开座舱（?view=session-real&id=gc_x&stage=path），from 原样带走
 *  - 无关联对话（孤儿路径；2026-11-01 外部评审 P1/P2 重做）→ 信息卡直出路径基础信息
 *    （所属用户 / 状态 / 里程碑·任务数 / 短式可复制 ID）并给「去目标对话」回链；
 *    内容查看收编到学习者详情（原 M-2「就地渲染阶段任务」随之退役），面包屑回写路径名
 *  - 接口失败 → 错误态可重试
 */
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import PathDetail from '../PathDetail.vue'
import PathJourneyPanel from '../PathJourneyPanel.vue'
import { subPage, closeSubPage } from '../store'

const detailMock = vi.hoisted(() => vi.fn())

vi.mock('@/api/adminApi', () => ({
  adminLearningContentApi: {
    getPathDetail: detailMock
  }
}))

vi.mock('../live', async () => {
  const { ref } = await import('vue')
  return {
    timeAgo: (v?: string | null) => (v ? '3 天前' : '—'),
    errMsg: (e: unknown) => (e instanceof Error ? e.message : String(e)),
    shortId: (id: string, h: number, t: number) => (id ? `${id.slice(0, h)}…${id.slice(-t)}` : id),
    liveRefreshSeq: ref(0)
  }
})

async function settle() {
  await flushPromises()
  await nextTick()
  await flushPromises()
}

function mountShim() {
  // attachTo：孤儿内容体的治理动作（PathJourneyPanel）Teleport 到页头 [data-path-acts]，
  // 目标解析走 document 查询——组件必须真实挂进文档树
  return mount(PathDetail, { attachTo: document.body })
}

/** 孤儿路径详情行（conversationId=null；带阶段任务供 PathJourneyPanel 渲染断言） */
function orphanBody() {
  return {
    id: 'lp_1',
    title: '毛笔小楷入门',
    status: 'active',
    conversationId: null,
    milestones: [
      {
        id: 'ms_1',
        stageNumber: 1,
        title: '执笔与运笔',
        status: 'active',
        subtasks: [{ id: 't_1', title: '中锋线条练习', status: 'in_progress', taskType: 'practice', estimatedMinutes: 20 }]
      }
    ]
  }
}

beforeEach(() => {
  detailMock.mockReset()
  subPage.value = { view: 'path', id: 'lp_1' }
})

afterEach(() => {
  document.body.innerHTML = ''
  closeSubPage()
})

describe('PathDetail 路径深链适配层', () => {
  it('有关联对话 → 换开座舱并落 Path 页签；from 原样带走（返回键回到来源详情）', async () => {
    detailMock.mockResolvedValue({ data: { data: { id: 'lp_1', title: '数据分析入门', conversationId: 'gc_9' } } })
    subPage.value = {
      view: 'path',
      id: 'lp_1',
      from: { view: 'learner', id: 'u_1', label: '张三' }
    }
    const w = mountShim()
    await settle()
    expect(detailMock).toHaveBeenCalledWith('lp_1')
    expect(subPage.value).toEqual({
      view: 'session-real',
      id: 'gc_9',
      stage: 'path',
      from: { view: 'learner', id: 'u_1', label: '张三' }
    })
    w.unmount()
  })

  it('孤儿路径 → 信息卡直出基础信息 + 可复制 ID + 回链，不再落死空态（2026-11-01 评审 P1/P2）', async () => {
    detailMock.mockResolvedValue({ data: { data: orphanBody() } })
    const w = mountShim()
    await settle()
    const text = w.text()
    // 信息卡：标题 / 状态（active→学习中）/ 里程碑与任务计数 / 复制入口
    expect(text).toContain('毛笔小楷入门')
    expect(text).toContain('学习中')
    expect(text).toContain('1 个 · 1 条')
    expect(text).toContain('复制')
    // 说明句只留状态事实（2026-11-02 文案清理：纯指路的「路径内容仍可在学习者详情里查看」
    // 已撤——本卡下方已有「返回列表」「去目标对话」两个出口）
    expect(text).toContain('该路径没有关联的目标对话，无可跳转的学习会话座舱')
    expect(text).not.toContain('路径内容仍可在学习者详情里查看')
    expect(text).toContain('去目标对话')
    // 面包屑回写路径名（不再是裸 id）
    expect(subPage.value?.label).toBe('毛笔小楷入门')
    expect(subPage.value?.view).toBe('path')
    w.unmount()
  })

  it('孤儿路径：subject 与 title 同值 → 卡头不重复渲染（2026-11-04 次要标签冗余修复）', async () => {
    // 生成路径常把目标文本同写进 title/subject（如「对着《灵飞经》练中锋线条…」），
    // 若照旧无条件渲染 meta，卡头会同一句话出现两遍。
    detailMock.mockResolvedValue({
      data: { data: { ...orphanBody(), title: '毛笔小楷入门', subject: '毛笔小楷入门' } }
    })
    const w = mountShim()
    await settle()
    // 标题只在卡头出现一次（面包屑不回显在本组件文本里）
    const occurrences = w.text().split('毛笔小楷入门').length - 1
    expect(occurrences).toBe(1)
    expect(w.find('.mk-card__meta').exists()).toBe(false)
    w.unmount()
  })

  it('孤儿路径：subject 与 title 不同 → 卡头照常显示 subject 副标', async () => {
    detailMock.mockResolvedValue({
      data: { data: { ...orphanBody(), title: '毛笔小楷入门', subject: '钢笔楷书' } }
    })
    const w = mountShim()
    await settle()
    const meta = w.find('.mk-card__meta')
    expect(meta.exists()).toBe(true)
    expect(meta.text()).toBe('钢笔楷书')
    w.unmount()
  })

  it('接口失败 → 错误态给重试，不假开座舱', async () => {
    detailMock.mockRejectedValue(new Error('网络不可达'))
    const w = mountShim()
    await settle()
    expect(w.text()).toContain('路径打开失败')
    expect(w.text()).toContain('网络不可达')
    expect(subPage.value?.view).toBe('path')
    // 重试成功后正常换开
    detailMock.mockResolvedValue({ data: { data: { conversationId: 'gc_9' } } })
    const retry = w.findAll('button').find((b) => b.text() === '重试')
    await retry!.trigger('click')
    await settle()
    expect(subPage.value).toMatchObject({ view: 'session-real', id: 'gc_9', stage: 'path' })
    w.unmount()
  })
})

describe('PathJourneyPanel 中断与未解锁态（2026-11-30 口径对齐）', () => {
  it('任务有课堂会话但未完成（timeout）→ 任务行标「中断」，不再显示「未开始」', async () => {
    detailMock.mockResolvedValue({
      data: {
        data: {
          title: 'SQL 取数',
          status: 'active',
          milestones: [{
            id: 'ms_1', stageNumber: 1, title: '拆解模板', status: 'active',
            subtasks: [{ id: 'st_1', title: '拆开输出列', status: 'todo', taskType: 'deconstruct', estimatedMinutes: 20 }]
          }]
        }
      }
    })
    const w = mount(PathJourneyPanel, {
      props: { pathId: 'lp_1', taskSessions: { st_1: 'timeout' } },
      global: { stubs: { teleport: true } }
    })
    await settle()
    const badge = w.find('.pd-task .mk-badge')
    expect(badge.text()).toBe('中断')
    expect(badge.classes()).toContain('mk-badge--warn')
    expect(badge.attributes('title')).toContain('可在「学习」页签恢复')
    expect(w.find('.pd-task').classes()).toContain('pd-task--interrupted')
    w.unmount()
  })

  it('未解锁且暂无任务的阶段默认折叠，阶段头写「待解锁后生成」', async () => {
    detailMock.mockResolvedValue({
      data: {
        data: {
          title: 'SQL 取数',
          status: 'active',
          milestones: [
            {
              id: 'ms_1', stageNumber: 1, title: '拆解模板', status: 'active',
              subtasks: [{ id: 'st_1', title: '拆开输出列', status: 'in_progress', taskType: 'deconstruct', estimatedMinutes: 20 }]
            },
            { id: 'ms_2', stageNumber: 2, title: '独立组装', status: 'locked', description: '按指标搭 SELECT', subtasks: [] }
          ]
        }
      }
    })
    const w = mount(PathJourneyPanel, { props: { pathId: 'lp_1' }, global: { stubs: { teleport: true } } })
    await settle()
    expect(w.findAll('.pd-stage__body')).toHaveLength(1)
    expect(w.findAll('.pd-stage__meta').map((el) => el.text())).toEqual(['0 / 1 任务', '待解锁后生成'])
    expect(w.text()).toContain('待解锁后生成')
    expect(w.findAll('.pd-none')).toHaveLength(0)
    expect(w.text()).not.toContain('该阶段暂无任务')
    const lockedHead = w.findAll('.pd-stage__head')[1]
    expect(lockedHead.attributes('aria-expanded')).toBe('false')
    await lockedHead.trigger('click')
    await nextTick()
    expect(w.findAll('.pd-stage__body')).toHaveLength(2)
    // 展开后仍只在阶段头出现一次「待解锁后生成」，卡底不再重复
    expect((w.text().match(/待解锁后生成/g) || []).length).toBe(1)
    expect(w.text()).toContain('按指标搭 SELECT')
    w.unmount()
  })

  it('全部折叠：先收成阶段骨架，点阶段头可单独展开', async () => {
    detailMock.mockResolvedValue({
      data: {
        data: {
          title: '毛笔小楷入门',
          status: 'active',
          milestones: [
            {
              id: 'ms_1', stageNumber: 1, title: '执笔与运笔', status: 'active',
              subtasks: [{ id: 't_1', title: '中锋线条练习', status: 'completed', taskType: 'practice', estimatedMinutes: 20 }]
            },
            {
              id: 'ms_2', stageNumber: 2, title: '独立组装', status: 'active',
              subtasks: [{ id: 't_2', title: '结构训练', status: 'todo', taskType: 'practice', estimatedMinutes: 30 }]
            }
          ]
        }
      }
    })
    const w = mount(PathJourneyPanel, { props: { pathId: 'lp_1' }, global: { stubs: { teleport: true } } })
    await settle()
    expect(w.findAll('.pd-stage__body')).toHaveLength(2)
    // 每个阶段头都带箭头，可单独收起/展开
    const firstHead = w.findAll('.pd-stage__head')[0]
    expect(firstHead.attributes('aria-expanded')).toBe('true')
    expect(w.findAll('.pd-stage__chevron')[0].text()).toBe('▾')
    await firstHead.trigger('click')
    await nextTick()
    expect(w.findAll('.pd-stage__body')).toHaveLength(1)
    expect(firstHead.attributes('aria-expanded')).toBe('false')
    await firstHead.trigger('click')
    await nextTick()

    // 已完成任务不再挂右侧绿徽标；左侧是等宽子序号（1.1），完成态收去行尾静默文字
    expect(w.find('.pd-task--done .mk-badge').exists()).toBe(false)
    expect(w.find('.pd-task--done .pd-task__done').text()).toBe('已完成')
    expect(w.find('.pd-task--done .pd-task__no').text()).toBe('1.1')

    const toggleAll = () => w.findAll('button').find((btn) => ['全部折叠', '展开全部'].includes(btn.text()))
    const toggle = toggleAll()
    expect(toggle?.text()).toBe('全部折叠')
    await toggle!.trigger('click')
    await nextTick()
    expect(toggleAll()?.text()).toBe('展开全部')
    expect(w.findAll('.pd-stage__body')).toHaveLength(0)
    expect(w.findAll('.pd-stage__head')[0].attributes('aria-expanded')).toBe('false')

    // 折叠态下点阶段头只展开该阶段，其余保持收起
    await w.findAll('.pd-stage__head')[0].trigger('click')
    await nextTick()
    expect(w.findAll('.pd-stage__body')).toHaveLength(1)
    expect(w.findAll('.pd-stage__head')[0].attributes('aria-expanded')).toBe('true')
    w.unmount()
  })

  it('右栏资料/概览：资料名+格式+章节+课次引用，任务行带引用胶囊，点击可定位', async () => {
    detailMock.mockResolvedValue({
      data: {
        data: {
          title: '细胞呼吸三途径',
          status: 'completed',
          estimatedHours: 7.1,
          deadlineText: '期末前',
          aiPromptTemplate: JSON.stringify({
            sceneFraming: {
              normalizedInput: {
                resources: {
                  materials: [{
                    pack: {
                      materialId: 'm1',
                      title: '细胞呼吸讲义.pdf',
                      origin: 'upload',
                      sections: [
                        { id: 's-1', title: '第1章' },
                        { id: 's-2', title: '第2章' },
                        { id: 's-3', title: '第3章' }
                      ]
                    }
                  }]
                }
              }
            },
            materialRefs: {
              byTask: { t_1: [{ materialId: 'm1', sectionTitle: '第2章', quote: '有氧呼吸分三阶段' }] }
            }
          }),
          milestones: [{
            id: 'ms_1', stageNumber: 1, title: '定位场所与产物', status: 'completed',
            subtasks: [{ id: 't_1', title: '重排三阶段流程图', status: 'completed', taskType: 'practice', estimatedMinutes: 25 }]
          }]
        }
      }
    })
    const w = mount(PathJourneyPanel, { props: { pathId: 'lp_1' }, global: { stubs: { teleport: true } } })
    await settle()

    expect(w.text()).toContain('引用资料')
    expect(w.text()).toContain('细胞呼吸讲义')
    expect(w.text()).toContain('PDF')
    expect(w.text()).toContain('3 章 · 被 1 课引用')
    expect(w.text()).toContain('路径概览')
    expect(w.text()).toContain('约 7.1 小时')
    expect(w.text()).toContain('1 个里程碑 · 1 节课')
    expect(w.text()).toContain('期末前')
    expect(w.text()).not.toContain('难度')
    expect(w.text()).not.toContain('（无')
    // 路径已完成：卡头不再挂蓝色「已完成」徽标
    expect(w.find('.pjp-acts .mk-badge').exists()).toBe(false)

    const cite = w.find('.pd-task__cite')
    expect(cite.text()).toContain('细胞呼吸讲义 · 第2章')
    await cite.trigger('click')
    expect(w.emitted('open-material')?.[0]?.[0]).toEqual({ id: 'm1', name: '细胞呼吸讲义.pdf', sectionTitle: '第2章' })

    // 任务行点击 → 宿主切学习页签并定位该课
    await w.find('.pd-task').trigger('click')
    expect(w.emitted('select-task')?.[0]).toEqual(['t_1'])

    await w.find('.pjp-mat').trigger('click')
    expect(w.emitted('open-material')?.[1]?.[0]).toEqual({ id: 'm1', name: '细胞呼吸讲义.pdf', sectionTitle: null })
    w.unmount()
  })
})

describe('PathJourneyPanel 任务行（2026-11-11 全站打磨）', () => {
  it('任务名有 title 可查全值；缺预计时长时只留类型，不写「0 分钟」', async () => {
    detailMock.mockResolvedValue({
      data: {
        data: {
          title: '毛笔小楷入门',
          status: 'active',
          milestones: [{
            id: 'ms_1',
            stageNumber: 1,
            title: '执笔与运笔',
            status: 'active',
            subtasks: [
              { id: 't_1', title: '中锋线条练习', status: 'in_progress', taskType: 'practice', estimatedMinutes: 20 },
              { id: 't_2', title: '没有时长的任务', status: 'todo', taskType: 'reading', estimatedMinutes: 0 }
            ]
          }]
        }
      }
    })
    const w = mount(PathJourneyPanel, {
      props: { pathId: 'lp_1' },
      global: { stubs: { teleport: true } }
    })
    await settle()
    const titles = w.findAll('.pd-task__title')
    expect(titles[0].attributes('title')).toBe('中锋线条练习')
    expect(titles[1].attributes('title')).toBe('没有时长的任务')
    const subs = w.findAll('.pd-task__sub').map((s) => s.text())
    expect(subs[0]).toBe('练习 · 20 分钟')
    expect(subs[1]).toBe('阅读')
    expect(subs[1]).not.toContain('0 分钟')
    // 只有「进行中 / 中断」才挂状态徽标；todo 的「未开始」不再占一枚绿/灰胶囊
    expect(w.findAll('.pd-task .mk-badge').map((b) => b.text())).toEqual(['进行中'])
    expect(w.text()).toContain('未引用外部资料')
    w.unmount()
  })
})
