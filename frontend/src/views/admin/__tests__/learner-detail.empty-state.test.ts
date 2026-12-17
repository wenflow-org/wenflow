/**
 * 学习状态详情页空态一致性（2026-12-17，用户：「空态大小不一样，字体大小也不一样，
 * 图谱/教学会话/记忆与调度里的图标大小都不一样」）：
 * - 整页空态统一 MkEmptyState 默认形态：66px 盘 + 24px 图标 + 13px 标题/说明；
 * - 图谱改走 MkEmptyState（不再用 V2ResultState 的大字号），教学会话不再塞 22px 自定义图标；
 * - 卡内一行空态统一 .mk-empty--line（13px / 14px 16px）。
 */
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import LearnerGraphTab from '../learner-detail/LearnerGraphTab.vue'
import LearnerSessionsTab from '../learner-detail/LearnerSessionsTab.vue'
import LearnerMemoryTab from '../learner-detail/LearnerMemoryTab.vue'
import LearnerEvidenceTab from '../learner-detail/LearnerEvidenceTab.vue'
import type { PredictionCalibration } from '@/views/admin/live'

const EMPTY_CALIB: PredictionCalibration = {
  stats: { total: 0, stallHits: 0, toneHits: 0, stallHitRate: null, toneHitRate: null, calibration: [] },
  recent: []
}

const scopeNote = { label: '跨全部路径', title: '' }

function mountGraph(overrides: Record<string, unknown> = {}) {
  return mount(LearnerGraphTab, {
    props: {
      graphMeta: null,
      graphCountTitle: '',
      scopeNote,
      graphEnteredCount: 0,
      graphOnlyCount: 0,
      graphViewNodes: [],
      graphEdges: [],
      scopePathId: '',
      graphTheme: 'light',
      graphLoading: false,
      graphError: '',
      conceptFacts: {},
      ...overrides
    }
  })
}

function mountSessions(overrides: Record<string, unknown> = {}) {
  return mount(LearnerSessionsTab, {
    props: {
      ldSessLoading: false,
      ldSessError: false,
      ldSessionRows: [],
      ldSessionMetaTitle: '',
      scopeNote,
      ldSessViews: [],
      ldSessView: 'all',
      ldStageChips: [],
      ldStageFilter: 'all',
      ldSessViewRows: [],
      ldSessionRowsFiltered: [],
      ldSessEmptyTitle: '暂无课堂',
      ldSessEmptyDesc: '该学习者还没有教学会话，完成目标对话并开始上课后会出现在这里。',
      ...overrides
    }
  })
}

function mountMemory(overrides: Record<string, unknown> = {}) {
  return mount(LearnerMemoryTab, {
    props: {
      memoryPaneRows: [],
      memoryRowsFiltered: [],
      memMetaText: '',
      memMetaTitle: '',
      memViews: [],
      memView: 'all',
      memSortState: () => 'none',
      memoryEmptyDesc: '该学习者还没有记忆记录，完成教学回合后自动生成。',
      userId: 'u1',
      ...overrides
    }
  })
}

function mountEvidence(overrides: Record<string, unknown> = {}) {
  return mount(LearnerEvidenceTab, {
    props: {
      evidence: [],
      evidenceFailed: false,
      calibrationDetails: [],
      predictionCalib: EMPTY_CALIB,
      insightReliability: null,
      timelineView: 'events',
      calibTypeFilter: 'all',
      expandedCalibKeys: new Set<string>(),
      evidenceConcept: '',
      signalTierRows: [],
      signalTierFoot: '',
      foundations: { reusable: [], blocked: [] },
      recurringConfusions: [],
      conceptStats: [],
      conceptEvidenceRows: [],
      sigHeadMeta: null,
      conceptScopeMeta: '',
      conceptScopeTitle: '',
      ldSessionRows: [],
      ...overrides
    }
  })
}

/** 三个整页空态共用一套：66px 盘 + 24px Inbox + 13px 标题/说明。 */
function expectFullEmpty(w: ReturnType<typeof mount>, title: string, desc: string) {
  const empty = w.find('.mk-empty')
  expect(empty.exists(), '缺少 MkEmptyState').toBe(true)
  expect(empty.classes()).not.toContain('mk-empty--compact')
  expect(empty.find('.mk-empty__icon').exists()).toBe(true)
  expect(empty.find('.mk-empty__icon svg').attributes('width')).toBe('24')
  expect(empty.find('strong').text()).toBe(title)
  expect(empty.find('strong').element.style.fontSize).toBe('')
  expect(empty.find('span:not(.mk-empty__icon)').text()).toBe(desc)
}

describe('学习状态详情页空态一致性', () => {
  it('图谱空态：使用 MkEmptyState，不再用 V2ResultState 的大字号空态', () => {
    const w = mountGraph()
    expect(w.find('.v2result').exists()).toBe(false)
    expect(w.find('.mk-empty').exists()).toBe(true)
    expect(w.find('.mk-empty strong').text()).toBe('图谱还是空的')
    expect(w.find('.mk-empty__icon svg').attributes('width')).toBe('24')
    w.unmount()
  })

  it('教学会话空态：默认 24px 图标 + 说明，与记忆页签同一骨架', () => {
    const w = mountSessions()
    expectFullEmpty(w, '暂无课堂', '该学习者还没有教学会话，完成目标对话并开始上课后会出现在这里。')
    w.unmount()
  })

  it('记忆与调度空态：与教学会话同一图标、同一标题/说明字号', () => {
    const w = mountMemory()
    expectFullEmpty(w, '暂无记忆数据', '该学习者还没有记忆记录，完成教学回合后自动生成。')
    w.unmount()
  })

  it('图谱/教学会话/记忆三分页的空态结构尺寸一致（盘 66 / 图标 24 / 同一 class）', () => {
    const graph = mountGraph()
    const sessions = mountSessions()
    const memory = mountMemory()
    for (const w of [graph, sessions, memory]) {
      const empty = w.find('.mk-empty')
      expect(empty.find('.mk-empty__icon').exists()).toBe(true)
      expect(empty.find('.mk-empty__icon svg').attributes('width')).toBe('24')
      expect(empty.classes()).toEqual(['mk-empty'])
    }
    graph.unmount()
    sessions.unmount()
    memory.unmount()
  })

  it('图谱错误态：走 MkEmptyState error，不再用 V2ResultState 的用户侧错误页', () => {
    const w = mountGraph({ graphError: '网络失败' })
    const err = w.find('.mk-empty--error')
    expect(err.exists()).toBe(true)
    expect(err.attributes('role')).toBe('alert')
    expect(err.text()).toContain('图谱加载失败')
    expect(w.find('.v2result').exists()).toBe(false)
    w.unmount()
  })

  it('证据页签：预测校准读取失败走 MkEmptyState error（role=alert + 重试），不再用 .ld-none', () => {
    const w = mountEvidence({ predictionCalib: { ...EMPTY_CALIB, loadError: '网络失败' } })
    const err = w.find('.mk-empty--error')
    expect(err.exists()).toBe(true)
    expect(err.attributes('role')).toBe('alert')
    expect(err.text()).toContain('预测校准数据读取失败')
    expect(err.find('button').text()).toBe('重试')
    expect(w.find('.ld-none').exists()).toBe(false)
    w.unmount()
  })

  it('证据页签的空态统一走 .mk-empty--line，不再散落 .ld-none / .ld-cal__empty', () => {
    const w = mountEvidence()
    const lineEmpties = w.findAll('.mk-empty--line').map((n) => n.text())
    expect(lineEmpties).toContain('尚未产生预测记录')
    expect(lineEmpties).toContain('暂无证据记录')
    expect(w.find('.ld-cal__empty').exists()).toBe(false)
    expect(w.find('.ld-none').exists()).toBe(false)
    w.unmount()
  })
})
