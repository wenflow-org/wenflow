/**
 * 全链路复盘工作台壳体（2026-12-01 用户拍板）：
 *  - 四个页签共用「顶栏/步条固定 + 内容区吃满剩余视口」的弹性壳；
 *  - 教学页 ≥1440 三栏：左课表 260 + 中对话 + 右 300 常驻栏（本课状态 / 阶段进度）；
 *  - 总结页正文左对齐，控制态键值紧凑左排，不再被 space-between 甩开；
 *  - 路径阶段可一键全部折叠，先看骨架再点开。
 * 断言以源码契约为准；交互行为在 sessionCockpit.real / path-detail 的 DOM 测试覆盖。
 */
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const read = (rel: string) => readFileSync(resolve(here, rel), 'utf8')
const COCKPIT = read('../SessionCockpit.vue')
const PATH_PANEL = read('../PathJourneyPanel.vue')
const cockpitTemplate = COCKPIT.slice(0, COCKPIT.indexOf('<script setup'))

describe('复盘页视口壳', () => {
  it('根节点走 mk-page--fill，页头与步条不参与压缩', () => {
    expect(cockpitTemplate).toContain('<div class="mk-page mk-page--fill cp">')
    expect(COCKPIT).toMatch(/\.cp\.mk-page--fill > \.cp-stepper \{ flex: 0 0 auto; \}/)
    expect(COCKPIT).toMatch(/\.cp\.mk-page--fill \.cp-body \{[\s\S]{0,160}?flex: 1 1 auto;[\s\S]{0,80}?min-height: 0;/)
  })

  it('主区卡片吃满高度，滚动只发生在各 Tab 正文内', () => {
    expect(COCKPIT).toMatch(/\.cp\.mk-page--fill \.cp-main > \.mk-card \{[\s\S]{0,160}?flex: 1 1 auto;[\s\S]{0,120}?overflow: hidden;/)
    expect(COCKPIT).toMatch(/\.cp\.mk-page--fill \.cp-main > \.mk-card > \.pjp \{ overflow-y: auto; \}/)
    expect(COCKPIT).toMatch(/\.cp\.mk-page--fill \.cp-wrapup-pane \{[\s\S]{0,120}?height: 100%;[\s\S]{0,60}?overflow-y: auto;/)
  })

  it('窄屏退回整页滚动，不留下 0 高内滚窗口', () => {
    expect(COCKPIT).toMatch(/@media \(max-width: 900px\) \{[\s\S]{0,900}?\.cp\.mk-page--fill \{ height: auto; overflow: visible; \}/)
  })
})

describe('教学页三栏工作台', () => {
  it('≥1440 左课表 260 / 中对话 / 右 300 常驻栏', () => {
    expect(COCKPIT).toMatch(/\.cp\.mk-page--fill \.cp-learn-grid \{ grid-template-columns: 260px minmax\(0, 1fr\); \}/)
    expect(COCKPIT).toMatch(/\.cp-learn-work--rail \{ grid-template-columns: minmax\(0, 1fr\) 300px; \}/)
    expect(cockpitTemplate).toContain('class="cp-learn-work"')
    expect(cockpitTemplate).toContain('class="cp-learn-rail"')
  })

  it('右栏合并掌握数、阶段收成操作栏，并给本课总结入口', () => {
    expect(cockpitTemplate).toContain('本课知识状态')
    expect(cockpitTemplate).toContain('已掌握 {{ knowledgeMasteredCount }}/{{ knowledgeRows.length }}')
    expect(cockpitTemplate).not.toContain('所属阶段进度')
    expect(cockpitTemplate).toContain('阶段 {{ viewedStage.stageNumber }} · {{ viewedStage.done }}/{{ viewedStage.total }} 课')
    expect(cockpitTemplate).toMatch(/@click="openViewedLessonWrapup"/)
    expect(cockpitTemplate).toContain('查看本课总结 →')
    expect(cockpitTemplate).not.toContain('最近一次课堂')
    expect(COCKPIT).toContain('function openViewedLessonWrapup()')
  })

  it('窄屏右栏回落到对话下方，不并排挤压', () => {
    expect(COCKPIT).toMatch(/@media \(max-width: 1439px\) \{[\s\S]{0,220}?\.cp-learn-work--rail \{[\s\S]{0,120}?grid-template-columns: minmax\(0, 1fr\);/)
    expect(COCKPIT).toMatch(/@media \(max-width: 1439px\) \{[\s\S]{0,600}?\.cp\.mk-page--fill \.cp-learn-rail \{[\s\S]{0,120}?border-left: 0;/)
  })
})

describe('总结页排版收口', () => {
  it('本课总结正文左对齐（不再 margin-inline:auto 造成宽屏缩进）', () => {
    expect(COCKPIT).toMatch(/\.cp-lesson-wrapup__grid \{ margin-inline: 0; \}/)
  })

  it('控制态键值紧凑左排，不被 flex:1 甩开', () => {
    expect(COCKPIT).toMatch(/\.cp-state__control \{ gap: 10px 28px; \}/)
    expect(COCKPIT).toMatch(/\.cp-state__kv \{ flex: 0 0 auto; min-width: 0; \}/)
  })
})

describe('B 端材质与去重复（2026-12-01 第二轮）', () => {
  it('对话流白底 + 2px 左色条，不再整行铺蓝/绿底', () => {
    expect(COCKPIT).toContain('.cp-transcript__message.is-teacher { border-left: 2px solid var(--mk-blue); background: var(--mk-surface); }')
    expect(COCKPIT).toContain('.cp-transcript__message.is-learner { border-left: 2px solid var(--mk-teal); background: var(--mk-surface); }')
  })

  it('本课总结撤浅绿通栏底；亮点/改进只留胶囊标签', () => {
    expect(COCKPIT).toMatch(/\.cp-lesson-wrapup__head \{[\s\S]{0,300}?background: transparent;/)
    expect(COCKPIT).toMatch(/\.cp-lesson-wrapup__eval-block \{[\s\S]{0,300}?background: transparent;/)
  })

  it('步骤条完成态不挂绿胶囊；卡头与 hero 不再复读课名/全路径统计', () => {
    expect(cockpitTemplate).toContain("v-if=\"stepStatusLabel(st) !== '已完成'\"")
    expect(cockpitTemplate).not.toContain('learnProgressText')
    expect(cockpitTemplate).not.toContain('wrapupHeadMeta')
    expect(COCKPIT).not.toContain('当前课：${topic}')
  })

  it('总结正文顶部补课名；两栏有极淡竖线，进度条限宽', () => {
    expect(cockpitTemplate).toContain('class="cp-wrapup-lesson"')
    expect(COCKPIT).toMatch(/\.cp-lesson-wrapup__grid \{[\s\S]{0,300}?align-items: stretch;/)
    expect(COCKPIT).toContain('.cp-lesson-wrapup__kp .mk-minibar { width: 100%; max-width: 220px; }')
  })
})

describe('路径头信息收敛（2026-12-01）', () => {
  it('路径卡头不再复读难度/体量/里程碑/截止，截止原文落到目标页', () => {
    expect(cockpitTemplate).not.toContain('pathHeadMeta')
    expect(cockpitTemplate).not.toContain('pathDeadlineTitle')
    expect(cockpitTemplate).toContain('截止 目标对话原文')
    expect(COCKPIT).not.toContain('buildPathDetailMeta')
  })
})

describe('路径阶段全部折叠', () => {
  it('面板提供「全部折叠 / 展开全部」开关', () => {
    expect(PATH_PANEL).toContain('class="pd-toolbar"')
    expect(PATH_PANEL).toContain('@click="toggleAllStages"')
    expect(PATH_PANEL).toMatch(/\{\{ allCollapsed \? '展开全部' : '全部折叠' \}\}/)
  })

  it('折叠后阶段头可单独再展开（aria-expanded 同步）', () => {
    expect(PATH_PANEL).toContain('const allCollapsed = ref(false)')
    expect(PATH_PANEL).toMatch(/const stageCollapsed = \(m: PathMilestone\) => allCollapsed\.value/)
    expect(PATH_PANEL).toMatch(/:aria-expanded="allCollapsed \|\| m\.status === 'locked' \? !stageCollapsed\(m\) : undefined"/)
  })
})
