/**
 * 会话监控页 · 头部降噪与阶段条重构护栏（2026-11-09 逐图走查：图 1/2/4/5/6）。
 *
 * 走查结论：1920×1080 下「面包屑 + 标题栏 + 教学建议 + 阶段推进卡」吃掉约 42% 视高，
 * 下方对话/课程与右侧「会话日志」被挤到下半屏。这一批做减法，逐条锁住：
 *  1) 阶段推进：去外层卡与整个卡头，四枚瓦片压成一行 40px 分段步骤条；
 *  2) 页头去重：返回钮（与面包屑同目标）、「查看学习者」按钮（与学习者徽章同一件事）、
 *     阶段胶囊（与 stepper 高亮瓦片重复）、默认档「正课」标签、总结卡里第三次出现的课程标题；
 *  3) 教学建议条：可收起，且默认单行省略；
 *  4) 正文：四列摘要拉开列间距；真实模式学习者气泡改右侧对齐（原「左缩进 12%」像二级回复）。
 */
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const CP = readFileSync(resolve(here, '../SessionCockpit.vue'), 'utf8')

describe('阶段推进 · 从「大卡套大卡」压成单行步骤条', () => {
  it('外层 mk-card 与整个卡头撤除（标题 / 阶段已推进 N/4 / 下游直达按钮）', () => {
    expect(CP).not.toContain('mk-card cp-stepcard')
    expect(CP).not.toContain('cp-stepcard__spacer')
    expect(CP).not.toContain('cp-stepjumps')
    expect(CP).not.toContain('stageJumpTargets')
  })

  it('保留为分段 tablist，完成口径搬到本条 title（语义不丢）', () => {
    expect(CP).toMatch(/class="cp-stepper"[\s\S]{0,200}role="tablist"/)
    expect(CP).toContain('阶段完成＝全部课程学完（课堂已收尾或已出总结）')
  })

  it('瓦片两层：阶段名 + 进度徽标 / 第二行读数；蓝色选中态与进度分离', () => {
    expect(CP).toMatch(/\.cp-stp \{[\s\S]{0,400}?min-height: 52px/)
    expect(CP).toMatch(/\.cp-stp__dot \{[\s\S]{0,300}?width: 18px; height: 18px/)
    expect(CP).toMatch(/\.cp-stp__name \{[\s\S]{0,200}?text-overflow: ellipsis/)
    expect(CP).toContain('cp-stp__body')
    expect(CP).toContain('cp-stp__state')
    // 非选中进度瓦片不再使用蓝底蓝框；蓝框只由 --current（activeTab）承担
    expect(CP).not.toMatch(/\.cp-stp--active \{ background: var\(--mk-blue-bg\)/)
    expect(CP).toMatch(/\.cp-stp--current \{ background: var\(--mk-blue-bg\)/)
  })
})

describe('宽屏布局', () => {
  it('真实会话撤掉右栏后，宽屏媒体查询不再把主区压回 80%', () => {
    expect(CP).toContain('.cp-body:not(.cp-body--solo)')
    expect(CP).toContain('grid-template-columns: 320px minmax(0, 1fr)')
  })
})

describe('页头去重', () => {
  it('真实模式动作区不再有第二颗返回钮（面包屑已承担）', () => {
    const real = CP.slice(CP.indexOf('<template v-if="isRealMode">'), CP.indexOf('<!-- 动作区只放真实能力'))
    expect(real).not.toContain('goBack')
    expect(real).not.toContain('backTip')
    expect(real).toContain('执行日志')
  })

  it('学习者徽章不重复：副文已写学习者，pills 行不再挂同名灰胶囊', () => {
    expect(CP).not.toContain('cp-hero__learner--link')
    expect(CP).not.toContain('openLearnerDetail')
    expect(CP).not.toContain('>查看学习者<')
  })

  it('阶段胶囊撤（当前阶段归 stepper 高亮瓦片）；默认档「正课」不挂标签', () => {
    expect(CP).not.toContain('stageLabel(displayStage)')
    expect(CP).not.toContain('const displayStage = computed')
    expect(CP).toContain("classroomMode !== 'tutor'")
  })

  it('总结卡不再复读学习目标（顶部读数条整体退役，2026-11-30）', () => {
    expect(CP).not.toContain('cp-wrapup-stats')
    expect(CP).not.toMatch(/v-if="pathDetailTitle && pathDetailTitle !== heroTitle"/)
  })
})

describe('教学建议条 · 可收起', () => {
  it('有收起/展开钮，收起态只剩标题行并收紧行高', () => {
    expect(CP).toContain('cp-advisory__toggle')
    expect(CP).toContain('advisoryCollapsed')
    expect(CP).toMatch(/\.cp-advisory--collapsed \{ padding: 5px 12px;/)
    expect(CP).toMatch(/\.cp-advisory--collapsed \.cp-advisory__text \{ display: none;/)
  })

  it('正文默认单行省略，完整文案始终在 title；收起态按建议身份重置', () => {
    expect(CP).toMatch(/\.cp-advisory__text \{[\s\S]{0,200}?text-overflow: ellipsis/)
    expect(CP).toContain(':title="advisoryFullText"')
    expect(CP).toMatch(/watch\(advisoryKey, \(\) => \{ advisoryCollapsed\.value = false \}\)/)
  })
})

describe('正文排版两处瑕疵', () => {
  it('目标页宽屏两栏，对话不再锁在 760px 窄列', () => {
    expect(CP).toMatch(/\.cp-goal-grid\s*\{[\s\S]{0,200}?grid-template-columns:\s*minmax\(0,\s*1\.5fr\)\s+minmax\(360px,\s*1fr\)/)
    expect(CP).not.toContain('max-width: 760px')
  })

  it('真实课堂与目标对话统一左对齐时间线，学习者不再右对齐', () => {
    expect(CP).toContain('cp-learn-chat--review')
    expect(CP).toMatch(/\.cp-learn-chat--review \.cp-transcript__message\.is-learner\.is-real-learner \{[\s\S]{0,300}?margin-left: 0;/)
    expect(CP).toMatch(/\.cp-learn-chat--review \.cp-transcript__message\.is-learner\.is-real-learner \{[\s\S]{0,300}?max-width: 100%;/)
    expect(CP).not.toContain('margin-left: 12%')
  })
})
