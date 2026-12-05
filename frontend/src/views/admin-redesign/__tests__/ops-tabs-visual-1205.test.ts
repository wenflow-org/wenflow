/**
 * 运营中心三块走查（2026-12-05 用户验收）：站内通知 / 新建公告 / 手动发放成就。
 *
 * 一、站内通知
 *   1. 列表不再套内滚盒——1280×720 实测滚动区仅 409px、14 条只露 11 条且第 12 条被分页栏
 *      拦腰截 19px；滚动条按站规压到 4px，读起来就是「列表被切了还没有滚动提示」。
 *      改为按内容增高、由宿主整页滚动。
 *   2. 类型列降噪：原先 announcement / deadline 挂 --warn 琥珀实心，一屏 14 行连排橙胶囊。
 *      类型是分类不是严重度（严重度由「状态」列的蓝点表达），统一走中性软标。
 *   3. 工具栏读数合并：原「已读率」在左组、「共 N 条 · 未读 M」在右组，三个同源读数被拆两头。
 *   4. 操作菜单「标记已读」与「删除」之间补分隔线，防误点不可逆动作。
 *
 * 二、新建公告
 *   5. 级别 / 受众同行双列（各 3 个选项原先各占一整行）；弹窗随之加宽，否则受众三颗会折行。
 *   6. 字数计数从输入框下方整行挪到标签右端。
 *   7. 「清空」不是第三个快捷档：不再与「7 天后 / 30 天后」同为亮蓝 .mk-link。
 *
 * 三、成就
 *   8. 主按钮「确认发放（+10 XP）」→「确认发放 · +10 XP」：全角括号在等宽按钮里左右留白不匀。
 *   9. 弹窗成就描述与表格同走 formatRecordDescription（「完成第一个任务」→「完成 1 个任务」）。
 */
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const read = (p: string) => readFileSync(resolve(here, p), 'utf8')

const notifications = read('../Notifications.vue')
const announcements = read('../Announcements.vue')
const achievements = read('../OpsAchievements.vue')
const primitives = read('../../../styles/mk-primitives.css')

describe('站内通知：整页滚动（不再内滚裁切）', () => {
  it('嵌入子页按内容增高，滚动交给宿主 .oh-host', () => {
    expect(notifications).toContain('.nt-embedded { flex: 0 0 auto; height: auto; overflow: visible; }')
    // 覆盖全局 `.mk-card--fill > .mk-table-scroll` 的 fill 契约（flex:1 + overflow-y:auto）
    expect(notifications).toMatch(/\.nt-embedded \.mk-card--fill > \.mk-table-scroll \{[^}]*overflow: visible/)
    // 内滚取消后底部渐隐失去意义，必须一并撤掉（否则卡片底缘糊一条灰边）
    expect(notifications).toMatch(/\.nt-embedded \.mk-card--fill > \.mk-table-scroll \{[^}]*mask-image: none/)
  })

  it('列表区仍留底部呼吸位，末行不贴住分页条', () => {
    expect(notifications).toContain('padding-bottom: var(--mk-space-4)')
  })
})

describe('站内通知：类型列降噪为中性软标', () => {
  it('类型徽章不再按 kind 挂 warn / ok / info', () => {
    // 旧的按类型上色实现必须消失
    expect(notifications).not.toContain("k === 'announcement' || k === 'deadline' ? 'mk-badge--warn'")
    expect(notifications).toMatch(/const kindBadge = \(_k: string\) => 'mk-badge--muted'/)
  })
})

describe('站内通知：工具栏读数合并到搜索框前一处', () => {
  it('总量 / 未读 / 已读率同处渲染', () => {
    expect(notifications).toContain('class="nt-stats"')
    expect(notifications).toContain('已读率 {{ readRate }}%')
    // 原先拆在左组筛选行尾的独立读数撤除
    expect(notifications).not.toContain('nt-rate-meta')
  })
})

describe('站内通知：操作菜单破坏性动作前有分隔', () => {
  it('标记已读与删除之间有 mk-menu__sep', () => {
    const menu = notifications.slice(notifications.indexOf('标记已读'), notifications.indexOf('>删除<'))
    expect(menu).toContain('mk-menu__sep')
  })
})

describe('非激活排序列用双向指示器', () => {
  it('未排序的可排列叠加反向三角，激活后才收成单向箭头', () => {
    expect(primitives).toMatch(
      /\.mk-table th\.mk-th--sortable:not\(\[aria-sort='ascending'\]\):not\(\[aria-sort='descending'\]\) \.mk-th__caret::after/
    )
  })
})

describe('新建公告：表单收紧', () => {
  it('级别 / 受众同行双列，窄屏回落单列', () => {
    expect(announcements).toContain('class="an-pair"')
    expect(announcements).toMatch(/\.an-pair \{ display: grid; grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/)
    expect(announcements).toMatch(/@media \(max-width: 560px\) \{\s*\.an-pair \{ grid-template-columns: minmax\(0, 1fr\)/)
  })

  it('弹窗加宽，否则受众三颗在双列里折行反而更高', () => {
    expect(announcements).toContain('mk-modal__panel an-modal')
    expect(announcements).toMatch(/\.an-modal \{ --mk-modal-w: 560px; \}/)
  })

  it('字数计数挪到标签行右端（两端对齐）', () => {
    expect(announcements).toContain('an-label-split')
    expect(announcements).toContain('class="an-count"')
    // 计数不再作为输入框下方的独占 hint 行
    expect(announcements).not.toContain('<span class="mk-field__hint">{{ form.title.length }}')
    expect(announcements).not.toContain('<span class="mk-field__hint">{{ form.body.length }}')
  })

  it('「清空」改为中性弱化，不再复用亮蓝 .mk-link', () => {
    expect(announcements).toContain('class="an-exp-clear"')
    expect(announcements).toMatch(/\.an-exp-clear \{[^}]*color: var\(--mk-faint\)/)
    expect(announcements).toMatch(/\.an-exp-clear \{[^}]*background: none/)
  })
})

describe('手动发放成就', () => {
  it('主按钮用中点分隔，不再用全角括号', () => {
    expect(achievements).toContain('确认发放 · +${grantTarget?.xpReward ?? 0} XP')
    expect(achievements).not.toContain('确认发放（+${grantTarget?.xpReward ?? 0} XP）')
  })

  it('弹窗成就描述与列表同走 formatRecordDescription', () => {
    expect(achievements).toContain('{{ formatRecordDescription(grantTarget?.description) }}')
  })

  it('奖励 XP / 已解锁两列收窄到内容量级（右对齐 + tabular-nums 由 .mk-num 承担）', () => {
    expect(achievements).toMatch(/\.ach-c-def-xp \{ width: 7%; \}/)
    expect(achievements).toMatch(/\.ach-c-def-unlocked \{ width: 10%; \}/)
  })
})
