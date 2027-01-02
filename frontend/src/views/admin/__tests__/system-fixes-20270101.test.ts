/**
 * 系统区域修复回归（fix3-system，2027-01-01）：SYS-03 / SYS-04 / SYS-05 / SYS-06 的入口与样式守卫。
 * - SYS-03：用户详情页头「编辑用户」复用账号列表 UserFormDialog，保存后刷新列表并通知父级重载；
 * - SYS-04：390 下用户列表操作列吸右、横滑提示与列隐藏策略（不再把编辑/删除甩出首屏）；
 * - SYS-05：390 下会话表邮箱/UA 单行省略、操作列吸右、横滑提示；
 * - SYS-06：运维任务行单行紧凑 + 完整 ID 复制（复制逻辑在 JobTaskCell，行为测试见 ops-tools.test.ts）。
 */
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import LearnerUserEditButton from '../learner-detail/LearnerUserEditButton.vue'
import LearnerSummaryHeader from '../learner-detail/LearnerSummaryHeader.vue'

const h = vi.hoisted(() => ({
  refreshLiveUsers: vi.fn(async () => {}),
  refreshLiveLearners: vi.fn(async () => {}),
}))

vi.mock('../live', () => ({
  refreshLiveUsers: h.refreshLiveUsers,
  refreshLiveLearners: h.refreshLiveLearners,
}))

const UserFormDialogStub = {
  name: 'UserFormDialog',
  props: ['open', 'user'],
  emits: ['update:open', 'saved'],
  template: '<div class="ufd-stub" :data-open="String(open)" :data-user="JSON.stringify(user)" />',
}

function readSrc(rel: string): string {
  return readFileSync(resolve(__dirname, '..', rel), 'utf8')
}

beforeEach(() => {
  h.refreshLiveUsers.mockClear()
  h.refreshLiveLearners.mockClear()
})

describe('SYS-03 用户详情页头「编辑用户」', () => {
  it('按钮打开同一份 UserFormDialog，并传入账号 id / 姓名 / 邮箱 / 角色', async () => {
    const w = mount(LearnerUserEditButton, {
      props: { userId: 'u1', name: '张三', email: 'zhangsan@example.com', admin: true },
      global: { stubs: { UserFormDialog: UserFormDialogStub } },
    })
    expect(w.find('.lue-btn').text()).toBe('编辑用户')
    expect(w.find('.ufd-stub').attributes('data-open')).toBe('false')
    await w.find('.lue-btn').trigger('click')
    const dlg = w.find('.ufd-stub')
    expect(dlg.attributes('data-open')).toBe('true')
    expect(JSON.parse(dlg.attributes('data-user')!)).toEqual({
      id: 'u1', name: '张三', email: 'zhangsan@example.com', admin: true,
    })
    w.unmount()
  })

  it('保存成功后刷新账号 / 学习者列表并向上抛出 saved（父级据此 soft 重载详情）', async () => {
    const w = mount(LearnerUserEditButton, {
      props: { userId: 'u1', name: '张三', email: 'zhangsan@example.com', admin: false },
      global: { stubs: { UserFormDialog: UserFormDialogStub } },
    })
    await w.find('.lue-btn').trigger('click')
    w.findComponent(UserFormDialogStub).vm.$emit('saved', {
      mode: 'edit', id: 'u1', name: '李四', email: 'lisi@example.com', admin: true,
    })
    await flushPromises()
    expect(h.refreshLiveUsers).toHaveBeenCalledTimes(1)
    expect(h.refreshLiveLearners).toHaveBeenCalledTimes(1)
    expect(w.emitted('saved')).toHaveLength(1)
    w.unmount()
  })

  it('没有账号 ID 时不渲染入口（虚拟档案等非账号场景）', () => {
    const w = mount(LearnerUserEditButton, {
      props: { userId: '', name: 'x', email: '', admin: false },
      global: { stubs: { UserFormDialog: UserFormDialogStub } },
    })
    expect(w.find('.lue-btn').exists()).toBe(false)
    w.unmount()
  })

  it('LearnerSummaryHeader 在页头动作位渲染按钮并转发 user-saved；账号角色/邮箱从账号事实行派生', async () => {
    const w = mount(LearnerSummaryHeader, {
      props: {
        d: { name: 'admin', email: 'admin@wenflow.local' } as never,
        userId: 'admin_1',
        sparseAccount: true,
        trendText: '稳定',
        trendBadge: '',
        fatigueBadge: '',
        snapshotLabel: '置信 0%',
        snapshotBadge: '',
        snapshotHint: '',
        accountFields: [
          { label: '邮箱', value: 'admin@wenflow.local', copy: 'admin@wenflow.local' },
          { label: '角色', value: '管理员' },
          { label: '用户 ID', value: 'admin_…', title: 'admin_1', copy: 'admin_1' },
        ],
        copyBtnText: () => '复制',
        linkedVirtualProfile: null,
        recomputing: false,
      },
      global: {
        stubs: {
          MkDetailHero: {
            template: '<div class="hero-stub"><slot name="actions" /><slot name="facts" /></div>',
          },
          UserFormDialog: UserFormDialogStub,
        },
      },
    })
    const btn = w.findAll('button').find((b) => b.text() === '编辑用户')
    expect(btn, '页头应出现「编辑用户」').toBeTruthy()
    await btn!.trigger('click')
    const dlg = w.find('.ufd-stub')
    expect(JSON.parse(dlg.attributes('data-user')!)).toEqual({
      id: 'admin_1', name: 'admin', email: 'admin@wenflow.local', admin: true,
    })
    w.findComponent(UserFormDialogStub).vm.$emit('saved', {
      mode: 'edit', id: 'admin_1', name: 'admin2', email: 'admin2@wenflow.local', admin: false,
    })
    await flushPromises()
    expect(w.emitted('user-saved')).toHaveLength(1)
    w.unmount()
  })

  it('源码守卫：LearnerDetail 绑定 uid 与 user-saved，父级 soft 重载；冻结行数不涨', () => {
    const ld = readSrc('LearnerDetail.vue')
    expect(ld).toContain(':user-id="subPage?.id || \'\'"')
    expect(ld).toContain('@user-saved="onUserSaved"')
    expect(ld).toContain('function onUserSaved() { retrySoftReload() }')
    expect(ld.split(/\r?\n/).length).toBeLessThanOrEqual(1224)
    const header = readSrc('learner-detail/LearnerSummaryHeader.vue')
    expect(header).toContain('<LearnerUserEditButton')
    expect(header).toContain('@saved="emit(\'user-saved\', $event)"')
  })
})

describe('SYS-04 390 用户列表：操作列吸右 + 横滑提示', () => {
  const css = readSrc('users-mobile.css')
  const vue = readSrc('Users.vue')

  it('窄屏隐藏勾选 / 注册时间 / 最后登录 / 角色（角色并入用户行），邮箱 / 路径保留可横滑查看', () => {
    expect(vue).toContain("const MOBILE_HIDDEN_COLS = new Set(['check', 'created', 'lastlogin', 'role'])")
    expect(vue).not.toContain("const MOBILE_HIDDEN_COLS = new Set(['check', 'role', 'email'")
  })

  it('2027-01-01 UX 复核：用户列铺到吸右操作列左缘，首屏不留半截的下一列表头/徽章', () => {
    expect(css).toContain('.ul-tablewrap .ul-table .u-c-user { width: calc(100vw - 146px); min-width: 160px; }')
  })

  it('操作列 sticky 右侧、编辑/删除首屏可见；桌面 ≥721px 提示隐藏', () => {
    expect(css).toMatch(/@media \(max-width: 720px\)/)
    expect(css).toMatch(/tbody td:last-child \{[^}]*position: sticky;[^}]*right: 0;/)
    expect(css).toContain('.ul-tablewrap .ul-table th.mk-c-act')
    expect(css).toContain('@media (min-width: 721px)')
    expect(css).toMatch(/\.ul-swipe-hint \{ display: none; \}/)
    expect(vue).toContain('左右滑动查看全部列')
    expect(vue).toContain("import './users-mobile.css'")
    expect(vue.split(/\r?\n/).length).toBeLessThanOrEqual(1107)
  })
})

describe('SYS-05 390 会话表：邮箱/UA 单行省略 + 操作列吸右 + 横滑提示', () => {
  const css = readSrc('session-security-mobile.css')
  const vue = readSrc('SessionSecurity.vue')

  it('邮箱 / 设备 UA 在窄屏改为 nowrap + ellipsis（完整值仍在 title）', () => {
    expect(css).toMatch(/\.ss-account,\s*\.ss-card \.ss-table \.ss-tr \.ss-browser/)
    expect(css).toMatch(/white-space: nowrap;\s*overflow: hidden;\s*text-overflow: ellipsis;/)
    expect(css).toMatch(/@media \(max-width: 720px\)/)
  })

  it('2027-01-01 UX 复核：窄屏账号收 80 + 设备 178、邮箱副行收起，设备列整列落在吸右操作列之前', () => {
    expect(css).toContain('.ss-card .ss-table .ss-col--account { width: 80px; }')
    expect(css).toContain('.ss-card .ss-table .ss-col--device { width: 178px; }')
    expect(css).toContain('.ss-card .ss-table .ss-tr .ss-account + .mk-cell-sub { display: none; }')
    expect(css).toContain('.ss-card .ss-table.ss-table { min-width: 760px; }')
  })

  it('操作列 sticky 右侧，表头保持 sticky top；横滑提示仅窄屏显示', () => {
    expect(css).toMatch(/thead th:last-child \{[^}]*position: sticky;[^}]*top: 0;[^}]*right: 0;/)
    expect(css).toMatch(/tbody \.ss-tr td:last-child \{[^}]*position: sticky;[^}]*right: 0;/)
    expect(vue).toContain('ss-swipe-hint')
    expect(vue).toContain('左右滑动查看全部列')
    expect(vue).toContain("import './session-security-mobile.css'")
    expect(vue.split(/\r?\n/).length).toBeLessThanOrEqual(765)
  })
})

describe('SYS-06 运维任务行：单行紧凑 + ID 复制', () => {
  const cell = readSrc('ops-tools/JobTaskCell.vue')
  const vue = readSrc('OpsTools.vue')

  it('任务格把类型 + 短 ID + 复制按钮排成单行，行高目标 44px', () => {
    expect(vue).toContain("import JobTaskCell from './ops-tools/JobTaskCell.vue'")
    expect(vue).toContain('<JobTaskCell :row="row" />')
    expect(vue).toMatch(/\.ot-table tbody td \{ height: 44px; padding-block: 8px; \}/)
    expect(vue.split(/\r?\n/).length).toBeLessThanOrEqual(670)
  })

  it('复制按钮复用 copyText 并给出 toast；完整 ID 在 title / aria-label，短 ID 仅展示', () => {
    expect(cell).toContain("import { copyText } from '@/utils/clipboard'")
    expect(cell).toContain('copyText(String(props.row.id')
    expect(cell).toContain("toast.success('已复制任务 ID：' + props.row.id)")
    expect(cell).toContain('复制失败，请手动选择任务 ID 复制')
    expect(cell).toContain('class="ot-job__copy mk-link"')
    expect(cell).toContain('复制完整任务 ID')
    expect(cell).toContain('{{ shortId(row.id) }}')
  })
})
