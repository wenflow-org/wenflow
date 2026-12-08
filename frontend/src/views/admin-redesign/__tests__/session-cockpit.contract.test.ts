import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * session-cockpit 静态契约合并套件。
 *
 * 2026-12-01 测试治理：把按走查批次拆分的纯源码锁文件合并为一个 contract suite。
 * 每个 suite 保留独立函数作用域与原有断言，只减少文件碎片；行为/mount 测试仍单独保留。
 */

function suite_audit_2026_11_09_test(): void {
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
    expect(CP).toMatch(/class="cp-steptabs"[\s\S]{0,200}role="tablist"/)
    expect(CP).toContain('阶段完成＝全部课程学完（课堂已收尾或已出总结）')
  })

  /* 2026-12-05 一体式单行步骤 Tab：与全站页签同一套语言。
     改观前是四枚 52px 双行瓦片（整圈蓝框 + 右上角状态胶囊），本次收到单行，
     状态改由前缀符号 ✓/●/○ 表达，选中态只靠底部 2px 主题蓝下划线。
     2026-12-06 全站走查：高度不再写死 44/43——原先 1080p 比 .mk-subtabs 高 4px，
     4K 反而更矮（写死的 44 挡着 body 18px 的字级）。改与 .mk-subtab 同配方：
     9px 上下衬 + micro 字级，高度随字号同比抬。断言跟着实现改，不放宽。 */
  it('单行 Tab：全站页签配方（9px 上下衬 + micro 字级）、底部下划线选中态、✓/●/○ 前缀符号、无状态胶囊', () => {
    expect(CP).not.toMatch(/\.cp-steptabs \{[^}]*min-height/)
    expect(CP).not.toMatch(/\.cp-steptab \{[^}]*min-height/)
    expect(CP).toMatch(/\.cp-steptab \{[^}]*padding: 9px 12px/)
    expect(CP).toMatch(/\.cp-steptab \{[^}]*font-size: var\(--mk-fs-micro\)/)
    // 选中态 = 底部 2px 蓝线，不再整圈蓝框
    expect(CP).toMatch(/\.cp-steptab--current::after \{[\s\S]{0,200}?height: 2px; background: var\(--mk-blue\)/)
    expect(CP).not.toMatch(/\.cp-steptab--current \{[^}]*border: 1\.5px solid var\(--mk-blue\)/)
    // 符号字族/字号走 micro 档（<12px 已被门禁禁止）
    expect(CP).toMatch(/\.cp-steptab__mark \{[\s\S]{0,200}?font-size: var\(--mk-fs-micro\)/)
    // 状态胶囊整个退役
    expect(CP).not.toContain('cp-steptab__state')
    expect(CP).not.toContain('cp-steptab__done')
    expect(CP).toMatch(/\.cp-steptab__num \{[\s\S]{0,300}?font-variant-numeric: tabular-nums/)
  })
})

describe('宽屏布局', () => {
  it('真实会话撤掉右栏后，宽屏媒体查询不再把主区压回 80%', () => {
    expect(CP).toContain('.cp-body:not(.cp-body--solo)')
    expect(CP).toContain('grid-template-columns: 240px minmax(0, 1fr)')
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

  it('阶段胶囊与课堂类型 pill 都撤（阶段归步进 Tab；单课类型不上路径 hero）', () => {
    expect(CP).not.toContain('stageLabel(displayStage)')
    expect(CP).not.toContain('const displayStage = computed')
    /* 2026-12-05：课堂类型 pill（正课/复习课/延伸课）从 hero 撤除——
       单节课的属性挂在整条路径的标题行会读成「整条路径都是复习课」。
       类型信息在「学习」页签的课表与本节标题里给。 */
    expect(CP).not.toContain("classroomMode !== 'tutor'")
    expect(CP).not.toContain('classroomModeText')
  })

  it('总结卡不再复读学习目标（顶部读数条整体退役，2026-11-30）', () => {
    expect(CP).not.toContain('cp-wrapup-stats')
    expect(CP).not.toMatch(/v-if="pathDetailTitle && pathDetailTitle !== heroTitle"/)
  })
})

/* 2026-12-05 归位：全局「教学建议」黄条整块撤除。
   理由：建议本身是**某节课的课后评估产物**（存 teaching_sessions.advisory，每课次一条），
   被抬成横跨四阶段的常驻横幅后出处断链——读者看不出是哪节课产出的，
   也没法对应多节课先后给过不同建议的历史场景。
   现在归位到触发它的课次：04 总结 里出完整卡片，03 学习 顶栏只留一行轻提示，
   课表树与路径层各有一个可定位的指针。 */
describe('教学建议 · 归位到课次（2026-12-05）', () => {
  it('四阶段上方的全局黄条已撤，且不再有收起/展开那套壳', () => {
    expect(CP).not.toContain('cp-advisory__toggle')
    expect(CP).not.toContain('advisoryCollapsed')
    expect(CP).not.toContain('advisoryFullText')
    // 非建议类的运行时横幅（延伸课观测 / 卡住归因 / 超时）确实属于会话级，保留
    expect(CP).toContain('extensionObservability')
  })

  it('04 总结 内的建议卡三要素齐全：出处 + 正文 + 处理状态', () => {
    expect(CP).toContain('cp-advcard__origin')
    expect(CP).toContain('cp-advcard__body')
    expect(CP).toContain('cp-advcard__status')
    // 出处行由课次序号 + 触发时刻拼成，不是匿名「教学建议」
    expect(CP).toContain('课后评估建议')
    expect(CP).toContain('ADVISORY_STATUS_TEXT')
  })

  it('03 学习 顶栏与路径层各有一个只做定位的轻指针，正文只在总结卡里', () => {
    expect(CP).toContain('cp-lesson-head__adv')
    expect(CP).toContain('cp-adv-ptr')
    // 两处都靠 jumpToAdvisoryLesson 切到该课总结，不复制建议正文
    expect(CP).toContain('jumpToAdvisoryLesson')
    expect(CP).toMatch(/function jumpToAdvisoryLesson[\s\S]{0,300}?selectStageTab\('wrapup'\)/)
  })
})

describe('正文排版两处瑕疵', () => {
  it('目标页宽屏两栏，对话不再锁在 760px 窄列', () => {
    expect(CP).toMatch(/\.cp-goal-grid\s*\{[\s\S]{0,200}?grid-template-columns:\s*minmax\(0,\s*1fr\)\s+320px/)
    expect(CP).not.toContain('max-width: 760px')
  })

  it('真实课堂与目标对话统一左对齐时间线，学习者不再右对齐', () => {
    expect(CP).toContain('cp-learn-chat--review')
    expect(CP).toMatch(/\.cp-learn-chat--review \.cp-transcript__message\.is-learner\.is-real-learner \{[\s\S]{0,300}?margin-left: 0;/)
    expect(CP).toMatch(/\.cp-learn-chat--review \.cp-transcript__message\.is-learner\.is-real-learner \{[\s\S]{0,300}?max-width: 100%;/)
    expect(CP).not.toContain('margin-left: 12%')
  })
})
}
suite_audit_2026_11_09_test();

function suite_viewport_shell_test(): void {
/**
 * 全链路复盘工作台壳体（2026-12-01 用户拍板）：
 *  - 四个页签共用「顶栏/步条固定 + 内容区吃满剩余视口」的弹性壳；
 *  - 教学页 240px 左目录 + 对话双栏（2026-12-03 撤掉第 3 栏，本课状态收成标题下横条）；
 *  - 总结页正文左对齐，控制态键值紧凑左排，不再被 space-between 甩开；
 *  - 路径阶段可一键全部折叠，先看骨架再点开。
 * 断言以源码契约为准；交互行为在 sessionCockpit.real / path-detail 的 DOM 测试覆盖。
 */

const here = dirname(fileURLToPath(import.meta.url))
const read = (rel: string) => readFileSync(resolve(here, rel), 'utf8')
const COCKPIT = read('../SessionCockpit.vue')
const PATH_PANEL = read('../PathJourneyPanel.vue')
const cockpitTemplate = COCKPIT.slice(0, COCKPIT.indexOf('<script setup'))

describe('复盘页视口壳', () => {
  it('根节点走 mk-page--fill，页头与步条不参与压缩', () => {
    expect(cockpitTemplate).toContain('<div class="mk-page mk-page--fill cp">')
    expect(COCKPIT).toMatch(/\.cp\.mk-page--fill > \.cp-steptabs \{ flex: 0 0 auto; \}/)
    expect(COCKPIT).toMatch(/\.cp\.mk-page--fill \.cp-body \{[\s\S]{0,160}?flex: 1 1 auto;[\s\S]{0,80}?min-height: 0;/)
  })

  it('主区卡片吃满高度，滚动只发生在各 Tab 正文内', () => {
    /* 2026-12-05 改口径：这条原先锁的是「页面自身不滚、滚动只在各 Tab 正文内」——
       那套模型在「学习 / 总结」两页变成了双滚动条（页面一条 + 正文一条），
       鼠标停进正文后滚到底不再把滚动链交给页面，课堂最后一屏被视口底边硬切。
       现在：卡片与主区不再 overflow:hidden（内容要能撑开），滚动权收回页面根；
       只有路径页（.pjp）仍按左右两栏内滚。 */
    expect(COCKPIT).toMatch(/\.cp\.mk-page--fill \.cp-main > \.mk-card \{[\s\S]{0,120}?flex: 1 1 auto;/)
    expect(COCKPIT).not.toMatch(/\.cp\.mk-page--fill \.cp-main > \.mk-card \{[^}]*overflow: hidden/)
    expect(COCKPIT).toMatch(/\.cp\.mk-page--fill \.cp-main > \.mk-card > \.pjp \{ overflow: hidden; \}/)
    // 总结页右栏不再 height:100% + overflow-y:auto（那是被拆掉的第二根滚动条）
    expect(COCKPIT).not.toMatch(/\.cp\.mk-page--fill \.cp-wrapup-pane \{[^}]*overflow-y: auto/)
  })

  it('窄屏：双栏落单栏，且不再压掉课树的吸顶', () => {
    /* 2026-12-05：桌面已改单层整页滚动，原先那组「窄屏退回整页滚动 / 抬起内滚」规则
       已无对象，留着反而会把课树的 sticky 与 max-height 一起压掉。 */
    expect(COCKPIT).toMatch(/@media \(max-width: 900px\) \{[\s\S]{0,400}?\.cp\.mk-page--fill \.cp-learn-grid \{ grid-template-columns: 1fr; \}/)
    // 总结页 320px 课表也要落单列，否则手机正文只剩 25px
    expect(COCKPIT).toContain('.cp.mk-page--fill .cp-main > .mk-card > .cp-wrapup-layout { grid-template-columns: minmax(0, 1fr); }')
    expect(COCKPIT).toMatch(/@media \(max-width: 640px\) \{[\s\S]{0,240}?\.cp-lesson-wrapup__kp-bar \{ flex: 0 0 96px; width: 96px; \}/)
  })
})

describe('分课组双栏工作台', () => {
  it('学习 / 总结共用 240px 左目录 + 1fr 主区，学习页不再有第 3 栏', () => {
    expect(COCKPIT).toMatch(/\.cp\.mk-page--fill \.cp-learn-grid \{ grid-template-columns: 240px minmax\(0, 1fr\); \}/)
    expect(COCKPIT).toMatch(/\.cp-wrapup-layout \{[\s\S]{0,120}?grid-template-columns: 240px minmax\(0, 1fr\);/)
    expect(cockpitTemplate).toContain('<CockpitLessonTree')
    expect(cockpitTemplate).not.toContain('cp-learn-rail')
  })

  it('本课状态压缩成标题下的横向摘要条，保留掌握数/阶段/总结入口', () => {
    expect(cockpitTemplate).toContain('class="cp-lesson-bar"')
    expect(cockpitTemplate).toContain('本课知识状态')
    expect(cockpitTemplate).toContain('已掌握 {{ knowledgeMasteredCount }}/{{ knowledgeRows.length }}')
    expect(cockpitTemplate).not.toContain('所属阶段进度')
    expect(cockpitTemplate).toContain('阶段 {{ viewedStage.stageNumber }} · {{ viewedStage.done }}/{{ viewedStage.total }} 课')
    expect(cockpitTemplate).toMatch(/@click="openViewedLessonWrapup"/)
    expect(cockpitTemplate).toContain('查看本课总结 →')
    expect(cockpitTemplate).not.toContain('最近一次课堂')
    expect(COCKPIT).toContain('function openViewedLessonWrapup()')
  })

  it('「已掌握」口径写明按状态计，不让人读成百分比算错（2026-12-08）', () => {
    /* 走查实测：「已掌握 0/2」紧挨 79% / 90% 会被读成数字错了。两者是不同维度——
       「已掌握」只认 status=mastered，百分比是 progress 读数。口径必须挂在可见位或 title，
       且**不得**改成按百分比判（那会引出第三种读法）。 */
    expect(cockpitTemplate).toContain('按状态计，非按进度')
    expect(cockpitTemplate).toContain('「已掌握」按平台状态计数（status=mastered）')
    // 已掌握计数仍只认 statusLabel，不许改成按 progress 阈值
    expect(COCKPIT).toContain("knowledgeRows.value.filter((row) => row.statusLabel === '已掌握')")
  })

  it('窄屏双栏落单列，不并排挤压', () => {
    expect(COCKPIT).toMatch(/@media \(max-width: 900px\) \{[\s\S]{0,400}?\.cp\.mk-page--fill \.cp-learn-grid \{ grid-template-columns: 1fr; \}/)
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
    // 教学复盘的学习者卡曾被 --review 覆盖回浅青底，同样回到白底
    expect(COCKPIT).toMatch(/\.cp-learn-chat--review \.cp-transcript__message\.is-learner\.is-real-learner \{[\s\S]{0,220}?background: var\(--mk-surface\);/)
  })

  it('本课总结撤浅绿通栏底；亮点/改进只留胶囊标签', () => {
    expect(COCKPIT).toMatch(/\.cp-lesson-wrapup__head \{[\s\S]{0,300}?background: transparent;/)
    expect(COCKPIT).toMatch(/\.cp-lesson-wrapup__eval-block \{[\s\S]{0,300}?background: transparent;/)
  })

  /* 2026-12-05：步骤条不再有「已完成」胶囊（整块状态胶囊体系退役），
     完成态改由 ✓ 符号承担 —— 所以这里验的是「没有胶囊」而不是「有胶囊但不绿」。 */
  it('步骤条无状态胶囊（完成态由 ✓ 符号）；卡头与 hero 不复读课名/全路径统计', () => {
    expect(cockpitTemplate).not.toContain("v-if=\"stepStatusLabel(st) === '已完成'\"")
    expect(cockpitTemplate).not.toContain('class="cp-steptab__done"')
    expect(cockpitTemplate).not.toContain('class="cp-steptab__state"')
    // 符号由 stepMark 计算，不再在模板里内联三元
    expect(cockpitTemplate).toContain('stepMark(st)')
    expect(cockpitTemplate).not.toContain('learnProgressText')
    expect(cockpitTemplate).not.toContain('wrapupHeadMeta')
    expect(COCKPIT).not.toContain('当前课：${topic}')
  })

  it('总结正文顶部补课名；两栏有极淡竖线，知识点收成单行 120px 条', () => {
    expect(cockpitTemplate).toContain('class="cp-wrapup-lesson"')
    expect(COCKPIT).toMatch(/\.cp-lesson-wrapup__grid \{[\s\S]{0,300}?align-items: stretch;/)
    expect(COCKPIT).toMatch(/\.cp-lesson-wrapup__grid \{[\s\S]{0,160}?grid-template-columns: minmax\(0, 1\.35fr\) minmax\(380px, 1fr\);/)
    expect(COCKPIT).toContain('.cp-lesson-wrapup__kp-bar { flex: 0 0 120px; width: 120px; }')
    // 卡片回到白底：撤掉整卡浅蓝/浅绿通栏，只留 1px 分隔线
    expect(COCKPIT).toMatch(/\.cp-lesson-wrapup \{[\s\S]{0,120}?background: var\(--mk-surface\);/)
    expect(COCKPIT).toMatch(/\.cp-lesson-wrapup__badge \{[\s\S]{0,120}?color: var\(--mk-ink\);/)
  })
})

describe('路径头信息收敛（2026-12-01）', () => {
  it('路径卡头不再复读难度/体量/里程碑/截止，截止原文落到目标页', () => {
    expect(cockpitTemplate).not.toContain('pathHeadMeta')
    expect(cockpitTemplate).not.toContain('pathDeadlineTitle')
    expect(cockpitTemplate).toContain('截止 {{ pathDeadline.text }}')
    expect(cockpitTemplate).not.toContain('无精确日期')
    expect(COCKPIT).not.toContain('buildPathDetailMeta')
  })
})

describe('路径阶段折叠与宽屏双栏（2026-12-01）', () => {
  /* 2026-12-01「全部折叠」收进顶栏；2026-12-06 再移到阶段 Tab 栏右缘（与「仅看学习者」同一列）：
     此前它挂在路径卡头顶，高分屏上飘在右栏正上方，与 Tab 栏那颗开关分处两行。 */
  it('「全部折叠」挂在阶段 Tab 栏右缘，不再占用路径卡头', () => {
    expect(cockpitTemplate).toContain('data-stage-tools')
    expect(cockpitTemplate).not.toContain('data-path-tools')
    expect(PATH_PANEL).toContain('to="[data-stage-tools]"')
    expect(PATH_PANEL).toContain('@click="toggleAllStages"')
    expect(PATH_PANEL).toMatch(/\{\{ allCollapsed \? '展开全部' : '全部折叠' \}\}/)
    expect(PATH_PANEL).not.toContain('class="pd-toolbar"')
  })

  it('每个阶段头都可单独收起，箭头与 aria-expanded 同步', () => {
    expect(PATH_PANEL).toContain('const allCollapsed = ref(false)')
    expect(PATH_PANEL).toContain('const collapsedStages = ref<Set<string>>(new Set())')
    expect(PATH_PANEL).toContain(':aria-expanded="!stageCollapsed(m)"')
    expect(PATH_PANEL).toContain('{{ stageCollapsed(m) ? \'▸\' : \'▾\' }}')
  })

  it('卡片内左阶段树 / 右资料栏，两栏各自滚动；<1024 右栏折到正文下方（与目标页同一断点）', () => {
    expect(PATH_PANEL).toContain('class="pjp-body"')
    expect(PATH_PANEL).toContain('class="pjp-main"')
    expect(PATH_PANEL).toContain('class="pjp-side"')
    expect(PATH_PANEL).toMatch(/\.pjp-body \{ flex: 1 1 auto; min-height: 0; display: grid; grid-template-columns: minmax\(0, 1fr\) 320px; \}/)
    expect(PATH_PANEL).toMatch(/\.pjp-main \{[^}]*overflow-y: auto;/)
    expect(PATH_PANEL).toMatch(/\.pjp-side \{[^}]*overflow-y: auto;/)
    expect(PATH_PANEL).toContain('@media (max-width: 1023px)')
    /* 2026-12-06 宽屏复查：里程碑说明不再锁 64em（高分屏上刚过卡片 55% 就折行），
       右栏 ≥1440 放宽到 minmax(360, 420)，与目标页同宽同线。 */
    expect(PATH_PANEL).not.toContain('max-width: 64em')
    expect(PATH_PANEL).toContain('.pjp-body { grid-template-columns: minmax(0, 1fr) minmax(360px, 420px); }')
    expect(COCKPIT).toMatch(/\.cp\.mk-page--fill \.cp-main > \.mk-card > \.pjp \{ overflow: hidden; \}/)
  })

  it('任务行与资料引用接回宿主：切学习页签 / 打开资料抽屉', () => {
    expect(cockpitTemplate).toContain('@select-task="openPathLesson"')
    expect(cockpitTemplate).toContain('@open-material="openPathMaterial"')
    expect(COCKPIT).toContain('function openPathLesson')
    expect(COCKPIT).toContain('function openPathMaterial')
  })
})
}
suite_viewport_shell_test();

