/**
 * 健康中心一键修复：按真实后端分支核对确认文案与 fixed 结果处理。
 * 后端事实（backend/src/services/platform/health-center.service.ts:973-1017）：
 * - w4-corehash / snapshots：修复前备份相关文件，备份目录写入 backupDir；
 * - field-routing / field-routing-contract：只重新对账数据库，不产生文件备份；
 * - fixed=false 表示已执行但复检仍异常，不得按成功提示。
 */
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createRouter, createMemoryHistory } from 'vue-router'
import { nextTick } from 'vue'
import type { HealthCenterItem, HealthCenterSummaryReport } from '@/api/adminApi'

const h = vi.hoisted(() => ({
  getSummary: vi.fn(),
  fix: vi.fn(),
  askConfirm: vi.fn(),
  toast: {
    success: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
}))

vi.mock('@/api/adminApi', () => ({
  adminHealthCenterApi: {
    get: vi.fn(),
    getSummary: h.getSummary,
    fix: h.fix,
  },
  adminDevtoolsApi: {
    getOutboxDead: vi.fn(async () => ({ data: { data: { deadCount: 0, items: [] } } })),
    requeueOutboxDead: vi.fn(async () => ({ data: { data: { requeued: 0 } } })),
  },
}))

vi.mock('../useConfirm', () => ({
  askConfirm: h.askConfirm,
  doneConfirm: vi.fn(),
  failConfirm: vi.fn(),
}))

vi.mock('@/utils/toast', () => ({ toast: h.toast }))

import HealthCenter from '../HealthCenter.vue'
import { dataSource } from '../store'

const FIXABLE_IDS = ['w4-corehash', 'field-routing-contract', 'field-routing', 'snapshots'] as const
const LABELS: Record<(typeof FIXABLE_IDS)[number], string> = {
  'w4-corehash': 'W4 漂移（core.yaml ↔ DB 哈希）',
  'field-routing-contract': '契约漂移（编排契约 vs DB）',
  'field-routing': '字段路由（字段/路由维度）',
  snapshots: 'agent-snapshots 漂移',
}

function fixableItem(
  id: (typeof FIXABLE_IDS)[number],
  overrides: Partial<HealthCenterItem> = {},
): HealthCenterItem {
  const base: HealthCenterItem['base'] = id === 'w4-corehash'
    ? 'file:core.yaml'
    : id === 'field-routing-contract'
      ? 'file:manifest'
      : 'file:orchestration'
  return {
    id,
    label: LABELS[id],
    base,
    semantics: 'baseline-drift',
    severity: 'error',
    status: 'drifted',
    count: 2,
    detail: ['差异明细'],
    cause: `原因 ${id}`,
    okNote: `正常 ${id}`,
    action: 'fixable',
    fixHint: '点此一键修复',
    source: 'test',
    ...overrides,
  }
}

function makeReport(items: HealthCenterItem[] = FIXABLE_IDS.map((id) => fixableItem(id))): HealthCenterSummaryReport {
  return {
    generatedAt: '2026-12-30T08:00:00.000Z',
    health: {
      summary: {
        total: items.length,
        baselineDrift: items.length,
        consistency: 0,
        overrideRecord: 0,
        fixable: items.length,
      },
      items,
      abnormal: items.length,
    },
    drift: { contract: 1, hash: 1, runtime: 0 },
    reconciliation: {
      total: 0,
      missingRegistration: 0,
      zombieRegistration: 0,
      missingActive: 0,
      zombieActive: 0,
      zombieSkillActive: 0,
      unwired: 0,
    },
    completion: {
      distribution: { draft: 0, 'handler-ready': 0, 'core-ready': 0, 'fields-synced': 0, live: 0 },
      live: 0,
    },
    global: { total: 0, aux: 0, mainline: 0, handlerOnly: 0, abnormalSkills: 0 },
  }
}

async function mountHealth() {
  dataSource.value = 'live'
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/admin/:page?', component: { template: '<div />' } }],
  })
  await router.push('/admin/health-center')
  await router.isReady()
  const wrapper = mount(HealthCenter, { global: { plugins: [router] } })
  await flushPromises()
  await nextTick()
  await flushPromises()
  return wrapper
}

async function clickFix(wrapper: Awaited<ReturnType<typeof mountHealth>>, id: string) {
  const row = wrapper.find(`#hc-check-${id}`)
  expect(row.exists(), `找不到检查行 ${id}`).toBe(true)
  const button = row.findAll('button').find((b) => b.text() === '修复')
  expect(button, `找不到 ${id} 的修复按钮`).toBeTruthy()
  await button!.trigger('click')
  await flushPromises()
  await nextTick()
  await flushPromises()
}

function fixPayload(
  id: (typeof FIXABLE_IDS)[number],
  overrides: Record<string, unknown> = {},
) {
  return {
    data: {
      success: true,
      data: {
        id,
        fixed: true,
        backupDir: null,
        gitCommitHint: 'DB 全量对账完成（4 个 stage，managedByCode=false 覆盖行跳过），无 git 跟踪文件改动',
        before: fixableItem(id),
        after: fixableItem(id, { severity: 'ok', status: 'clean', count: 0 }),
        auditId: 'audit-1',
        ...overrides,
      },
    },
  }
}

describe('健康中心一键修复', () => {
  beforeEach(() => {
    h.getSummary.mockReset()
    h.fix.mockReset()
    h.askConfirm.mockReset()
    for (const fn of Object.values(h.toast)) fn.mockReset()
    dataSource.value = 'live'
    h.getSummary.mockResolvedValue({ data: { success: true, data: makeReport() } })
    h.askConfirm.mockResolvedValue(true)
  })

  it.each([
    [
      'w4-corehash',
      '先备份 core 配置文件',
      'core.yaml 不改动',
    ],
    [
      'snapshots',
      '先备份 agent-snapshots.md',
      '未提交前下次部署可能回退',
    ],
    [
      'field-routing',
      '仅重新对账数据库（以编排文件为准）',
      '不产生文件备份、不改 git 跟踪文件',
    ],
    [
      'field-routing-contract',
      '仅重新对账数据库（按契约基准）',
      '不产生文件备份、不改 git 跟踪文件',
    ],
  ] as const)('修复确认按 %s 的真实分支说明备份与副作用', async (id, expectedLead, expectedTail) => {
    h.askConfirm.mockResolvedValueOnce(false)
    const wrapper = await mountHealth()
    await clickFix(wrapper, id)

    expect(h.askConfirm).toHaveBeenCalledTimes(1)
    const opts = h.askConfirm.mock.calls[0][0] as {
      title: string
      message: string
      confirmText: string
      danger: boolean
    }
    expect(opts.title).toBe(`修复「${LABELS[id]}」`)
    expect(opts.confirmText).toBe('执行修复')
    expect(opts.danger).toBe(true)
    expect(opts.message).toContain(expectedLead)
    expect(opts.message).toContain(expectedTail)
    if (id === 'field-routing' || id === 'field-routing-contract') {
      expect(opts.message).not.toContain('先备份')
      expect(opts.message).not.toContain('修复前')
    } else {
      expect(opts.message).not.toContain('仅重新对账数据库')
      expect(opts.message).toContain('先备份')
    }
    expect(h.fix).not.toHaveBeenCalled()
    expect(h.toast.success).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('fixed=false（有文件备份）时不报成功，保留已执行事实、复检原因、备份目录与审计', async () => {
    const backupDir = '/app/data/prompts/backups/health-fix/2026-12-30T08-00-00'
    h.fix.mockResolvedValueOnce(fixPayload('w4-corehash', {
      fixed: false,
      backupDir,
      gitCommitHint: 'core.yaml 未改动，无需 git 提交；DB 已从 core.yaml 重新同步（created=0 updated=0）',
      after: fixableItem('w4-corehash', { count: 2, cause: '核心文件与数据库仍有 2 处哈希不一致' }),
      auditId: 'audit-42',
    }))
    const wrapper = await mountHealth()
    await clickFix(wrapper, 'w4-corehash')

    expect(h.fix).toHaveBeenCalledWith('w4-corehash')
    expect(h.toast.success).not.toHaveBeenCalled()
    expect(h.toast.warning).toHaveBeenCalledTimes(1)
    const warning = h.toast.warning.mock.calls[0][0] as string
    expect(warning).toContain('修复已执行，复检仍异常')
    expect(warning).toContain('核心文件与数据库仍有 2 处哈希不一致')
    expect(warning).toContain('审计 #audit-42')
    expect(warning).toContain('备份已留存')
    expect(warning).not.toContain('修复成功')

    const log = wrapper.find('#hc-fixlog')
    expect(log.exists()).toBe(true)
    const logText = log.text()
    expect(logText).toContain('最近修复记录')
    expect(logText).toContain('仍需人工处理')
    expect(logText).not.toContain('复检通过')
    expect(logText).toContain('已执行：core.yaml 未改动，无需 git 提交；DB 已从 core.yaml 重新同步（created=0 updated=0）')
    expect(logText).toContain('复检仍异常：核心文件与数据库仍有 2 处哈希不一致')
    expect(logText).not.toContain('复检仍发现')
    expect(logText).toContain(backupDir)
    expect(logText).toContain('审计 #audit-42')
    expect(h.getSummary).toHaveBeenCalledTimes(2)
    expect(h.toast.error).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('fixed=false（仅对账数据库）时记录“仅对账数据库，无文件备份”，不谎称有备份', async () => {
    h.fix.mockResolvedValueOnce(fixPayload('field-routing', {
      fixed: false,
      backupDir: null,
      after: fixableItem('field-routing', { count: 1, cause: '仍有 1 条路由声明未同步（管理员覆盖行跳过）' }),
      auditId: 'audit-7',
    }))
    const wrapper = await mountHealth()
    await clickFix(wrapper, 'field-routing')

    expect(h.toast.success).not.toHaveBeenCalled()
    expect(h.toast.warning).toHaveBeenCalledTimes(1)
    const warning = h.toast.warning.mock.calls[0][0] as string
    expect(warning).toContain('复检仍异常')
    expect(warning).toContain('本次无文件备份')
    expect(warning).not.toContain('备份已留存')

    const logText = wrapper.find('#hc-fixlog').text()
    expect(logText).toContain('仍需人工处理')
    expect(logText).toContain('仅对账数据库，无文件备份')
    expect(logText).not.toContain('无需文件备份')
    expect(logText).toContain('审计 #audit-7')
    expect(logText).toContain('已执行：DB 全量对账完成')
    wrapper.unmount()
  })

  it('fixed=true（有文件备份）按后端原始提示报成功，记录复检通过与备份目录', async () => {
    const backupDir = '/app/data/prompts/backups/health-fix/2026-12-30T08-01-00'
    h.fix.mockResolvedValueOnce(fixPayload('w4-corehash', {
      fixed: true,
      backupDir,
      gitCommitHint: 'core.yaml 未改动，无需 git 提交；DB 已从 core.yaml 重新同步（created=0 updated=2）',
      auditId: 'audit-1',
    }))
    const wrapper = await mountHealth()
    await clickFix(wrapper, 'w4-corehash')

    expect(h.toast.success).toHaveBeenCalledWith(
      'core.yaml 未改动，无需 git 提交；DB 已从 core.yaml 重新同步（created=0 updated=2）',
    )
    expect(h.toast.warning).not.toHaveBeenCalled()
    const logText = wrapper.find('#hc-fixlog').text()
    expect(logText).toContain('复检通过')
    expect(logText).not.toContain('仍需人工处理')
    expect(logText).toContain(backupDir)
    expect(logText).toContain('审计 #audit-1')
    wrapper.unmount()
  })

  it('fixed=true（仅对账数据库）成功提示沿用 gitCommitHint，记录“仅对账数据库，无文件备份”', async () => {
    const hint = 'DB 全量对账完成（4 个 stage，managedByCode=false 覆盖行跳过），无 git 跟踪文件改动'
    h.fix.mockResolvedValueOnce(fixPayload('field-routing-contract', {
      fixed: true,
      backupDir: null,
      gitCommitHint: hint,
      auditId: 'audit-9',
    }))
    const wrapper = await mountHealth()
    await clickFix(wrapper, 'field-routing-contract')

    expect(h.toast.success).toHaveBeenCalledWith(hint)
    expect(h.toast.warning).not.toHaveBeenCalled()
    const logText = wrapper.find('#hc-fixlog').text()
    expect(logText).toContain('复检通过')
    expect(logText).toContain('仅对账数据库，无文件备份')
    expect(logText).not.toContain('无需文件备份')
    expect(logText).toContain('审计 #audit-9')
    wrapper.unmount()
  })
})
