/**
 * 对比度 P1 守卫（2026-12-13 全站对比度与组件一致性专项）。
 *
 * 这一批的共同病根是「用整块 opacity 表达弱化」：背景/装饰一起变淡的同时，
 * 正文也被稀释到 AA 以下。规则固定为：
 *   1. 内容型文字不靠容器 opacity 降级，改用实色档（muted / faint）；
 *   2. 控件状态不靠「白字压亮色」，暗色下改为深底薄染 + 浅字；
 *   3. tooltip 在两种主题下都是深色气泡，不拿会翻转的 --mk-ink 当底。
 * 只做源码级守卫，避免以后又被 opacity 悄悄改回去。
 */
import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { readCssBundle } from '../../../test-utils/cssBundle'
import { readDataFlowGraphSource } from '../../../test-utils/dataFlowGraphSource'

const root = process.cwd()
const read = (p: string) => {
  if (p.endsWith('.css')) return readCssBundle(resolve(root, p))
  const file = resolve(root, p)
  const base = readFileSync(file, 'utf8')
  if (!p.endsWith('.vue')) return base
  const css = file.replace(/\.vue$/, '.css')
  return existsSync(css) ? `${base}\n${readFileSync(css, 'utf8')}` : base
}

describe('内容型弱化不再用容器 opacity', () => {
  it('执行日志刷新：保留角标与 aria-busy，整表不降透明', () => {
    const exec = read('src/views/admin/ExecLogs.vue')
    expect(exec).toContain(':aria-busy="listRefreshing"')
    expect(exec).not.toContain('exec-table-refreshing')
  })

  it('路径未解锁任务行：标题 muted、副行 faint', () => {
    const journey = read('src/views/admin/PathJourneyPanel.vue')
    expect(journey).not.toMatch(/\.pd-task--locked\s*\{[^}]*opacity/)
    expect(journey).toMatch(/\.pd-task--locked \.pd-task__sub \{[^}]*var\(--mk-faint\)/)
  })

  it('记忆未初始化行：单元格转 faint，不再整行 55%', () => {
    const learner = read('src/views/admin/LearnerDetail.vue')
    const rule = learner.match(/\.ld-memrow--uninit > td \{[^}]*\}/)?.[0] ?? ''
    expect(rule).toContain('color: var(--mk-faint)')
    expect(rule).not.toContain('opacity')
  })

  it('课次树禁用/不可选：课名保留 faint，不再 42–45%', () => {
    const tree = read('src/views/admin/CockpitLessonTree.vue')
    expect(tree).not.toMatch(/\.cp-learn-tree__lesson:disabled\s*\{[^}]*opacity/)
    expect(tree).not.toMatch(/\.is-unavailable\s*\{[^}]*opacity/)
    expect(tree).toMatch(/\.cp-learn-tree__lesson:disabled \{[^}]*var\(--mk-faint\)/)
  })
})

describe('暗色与控件的固定配色', () => {
  it('连线图暗色闸口图标：深底薄染 + 浅字，不再白字压亮色', () => {
    const dfg = readDataFlowGraphSource()
    // 暗色覆写用 30% 角色色薄染深底并配浅字；亮色仍是 70% 混墨深底 + 白字。
    expect(dfg).toContain('background: color-mix(in srgb, var(--hz) 30%, var(--mk-graph-gate)); color: var(--mk-graph-node-ink)')
    expect(dfg).not.toContain('.dfg-gate__icon { background: var(--hz); }')
  })

  it('筛选 0 计数项：透明不低于 70%，键盘 active 更高', () => {
    const filter = read('src/components/mk/AdminFilterSelect.vue')
    const zero = filter.match(/\.afs__opt--zero \{[^}]*\}/)?.[0] ?? ''
    const active = filter.match(/\.afs__opt--zero\.is-active \{[^}]*\}/)?.[0] ?? ''
    const pct = (rule: string) => Number(`0.${rule.match(/opacity: 0\.(\d+)/)?.[1] ?? 0}`)
    expect(pct(zero)).toBeGreaterThanOrEqual(0.7)
    expect(pct(active)).toBeGreaterThan(pct(zero))
  })

  it('状态条 tooltip：固定深底 + 浅字，不随主题翻转', () => {
    const primitives = read('src/styles/mk-primitives.css')
    const tip = primitives.match(/\.mk-status__dot::after \{[\s\S]*?\n\}/)?.[0] ?? ''
    expect(tip).toContain('background: var(--mk-toast-bg')
    expect(tip).toContain('color: var(--mk-toast-fg')
    expect(tip).not.toContain('background: var(--mk-ink')
  })
})

describe('P2 对比度收口', () => {
  it('运行态徽标亮色三档加深到 AA', () => {
    const badge = read('src/views/admin/RunStateBadge.vue')
    expect(badge).toContain('.rs-badge--ok { background: rgba(42, 199, 105, 0.14); color: #0f7a45')
    expect(badge).toContain('.rs-badge--bad { background: rgba(251, 78, 78, 0.12); color: #b42318')
    expect(badge).toContain('.rs-badge--muted { background: rgba(100, 116, 139, 0.12); color: #4b5563')
  })

  it('选中页签计数与画像筛选计数不再叠加透明度', () => {
    const primitives = read('src/styles/mk-primitives.css')
    const count = primitives.match(/\.tab\[aria-selected='true'\] \.tab__count \{[^}]*\}/)?.[0] ?? ''
    expect(count).not.toContain('opacity')
    const profile = read('src/views/admin/VirtualProfile.vue')
    expect(profile).not.toMatch(/\.vp-filter-count \{[^}]*opacity/)
  })

  it('排序箭头静止态 ≥80% 不透明', () => {
    const primitives = read('src/styles/mk-primitives.css')
    const caret = primitives.match(/\.mk-th__caret \{[\s\S]*?\n\}/)?.[0] ?? ''
    const pct = (rule: string) => Number(`0.${rule.match(/opacity: 0\.(\d+)/)?.[1] ?? 0}`)
    expect(pct(caret)).toBeGreaterThanOrEqual(0.8)
    expect(read('src/views/admin/TokenCost.vue')).toContain('opacity: 0.85')
  })

  it('开关轨道/旋钮边界有 3:1 描边，开态不再单独用绿边', () => {
    const sw = read('src/components/mk/MkSwitch.vue')
    expect(sw).toContain('--mk-switch-track-line: color-mix(in srgb, var(--mk-ink) 50%, var(--mk-line))')
    expect(sw).toContain('border: 1px solid var(--mk-switch-track-line)')
    expect(sw).toContain('border: 1px solid color-mix(in srgb, var(--mk-ink) 55%, transparent)')
    expect(sw).not.toContain('border-color: color-mix(in srgb, var(--mk-green) 58%')
  })

  it('暗色文字链接走 blue-text，不再用 --mk-blue', () => {
    for (const f of ['StageFlowBoard.vue', 'StageFieldTable.vue']) {
      const src = read(`src/views/admin/${f}`)
      expect(src).not.toMatch(/[^-]color: var\(--mk-blue\);/)
    }
    expect(readDataFlowGraphSource()).not.toMatch(/[^-]color: var\(--mk-blue\);/)
  })

  it('学习页：坐标轴、角色词、轨迹绿都过 AA', () => {
    expect(read('src/components/mk/chartPalette.ts')).toContain("neutral: '#5b6577'")
    const cockpit = read('src/views/admin/SessionCockpit.vue')
    expect(cockpit).toContain('.cp-msg__head > span { color: var(--mk-muted); }')
    expect(cockpit).not.toContain('color: #0a8551')
  })

  it('柱图历史柱 75%、头像不再用浅色语义字', () => {
    expect(read('src/views/admin/OvBars.vue')).toContain('var(--mk-blue) 75%, var(--mk-surface-3)')
    const avatar = read('src/components/mk/MkCellAvatar.vue')
    expect(avatar).toContain('color: var(--mk-role-bypass-ink)')
    expect(avatar).not.toContain('var(--mk-purple); }')
  })

  it('图表参考线按主题取色，分数不再引用未定义 token', () => {
    const learner = read('src/views/admin/LearnerDetail.vue')
    expect(learner).toContain("isDark.value ? 'rgba(230,237,247,0.45)' : 'rgba(23,32,51,0.55)'")
    expect(learner).toContain("isDark.value ? '#f87171' : '#b91c1c'")
    expect(read('src/views/admin/SessionAudit.vue')).not.toContain('var(--mk-fs-title)')
  })
})
