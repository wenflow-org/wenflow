import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import Source from '../VirtualProfile.vue?raw';

/**
 * virtual-profile 静态契约合并套件。
 *
 * 2026-12-01 测试治理：把按走查批次拆分的纯源码锁文件合并为一个 contract suite。
 * 每个 suite 保留独立函数作用域与原有断言，只减少文件碎片；行为/mount 测试仍单独保留。
 */

function suite_audit_entry_test(): void {
/**
 * 画像页「评审报告」入口的黑盒模式门（2026-11-22 审计 P2）：
 * 裁判后端硬性要求 experiment.mode === 'blackbox-api'（blackbox-runner.referee），
 * 而启动弹窗默认 assisted——终态运行行若不判模式，大多数运行挂着点了必 502 的按钮。
 * 画像页挂载需整套 live 域 mock（重），按仓内判例做源码级契约断言：
 *  ① runs 映射从 stageResults.experiment.mode 提取 mode（缺省 assisted）；
 *  ② 入口判据 = 终态 && mode==='blackbox-api'；
 *  ③ 跳转带 fromProfile（评审报告页据此给「返回画像」）。
 */

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, '..', 'VirtualProfile.vue'), 'utf8');

describe('VirtualProfile 评审报告入口模式门', () => {
  it('runs 映射提取 experiment.mode（缺省 assisted），stageResults 只解析一次', () => {
    expect(src).toContain("mode: srView.experiment?.mode ? String(srView.experiment.mode) : 'assisted'");
    // paused/durationMs/mode 共用同一份 sr：不再各自 JSON.parse
    const parses = src.match(/JSON\.parse\(s\.stageResults/g) || [];
    expect(parses.length, 'runs 映射内 stageResults 只解析一次').toBe(1);
  });

  it('入口判据含黑盒模式门（不渲染 assisted 运行的评审报告按钮）', () => {
    expect(src).toContain("AUDITABLE_RUN_STATES.includes(runDisplayState(r)) && r.mode === 'blackbox-api'");
  });

  it('跳转带 fromProfile=当前画像 id（报告页返回入口的数据源）', () => {
    expect(src).toContain('fromProfile: pid');
  });
});
}
suite_audit_entry_test();

function suite_budget_tab_test(): void {
/**
 * 运行预算独立成「预算」页签（2026-10-21 用户「运行预算不放在画像里面，单独开一个 tab」）。
 *
 * 配置回答的是「下次跑用什么默认值」，与画像（这个人是谁）不是一件事；混在画像页里
 * 要和画像字段/能力维度/学习状态读数一起往下滚才能找到。用 ?raw 白盒断言（同
 * virtual-profile.timeline-card-copy 判例）：这里锁的是页签集合与模板条件。
 */

function budgetBlock(): string {
  const start = Source.indexOf("activeTab === 'budget'")
  return Source.slice(start, Source.indexOf('</section>', start))
}

describe('VirtualProfile · 运行预算页签', () => {
  it('页签集合里有「运行预算」，且排在画像之后', () => {
    expect(Source).toContain("| 'budget'")
    const tabsBlock = Source.slice(Source.indexOf('const tabs = computed'), Source.indexOf('const hasToolbar'))
    expect(tabsBlock).toContain("label: '运行预算'")
    expect(tabsBlock.indexOf("label: '画像'")).toBeLessThan(tabsBlock.indexOf("label: '运行预算'"))
  })

  it('运行预算卡挂在新页签上，不再挂在画像页签', () => {
    const block = budgetBlock()
    expect(block).toContain('运行预算')
    expect(block).toContain('保存预算')
    // 画像页签下不应再有预算卡
    const profileSections = Source.split('activeTab === \'profile\'').slice(1)
    for (const chunk of profileSections) {
      expect(chunk.slice(0, 400)).not.toContain('保存预算')
    }
  })

  it('没有可跑的会话时不出这个页签（虚拟学习者已下线）', () => {
    expect(Source).toContain("isLive.value ? [{ key: 'budget' as const, label: '运行预算'")
  })
})
}
suite_budget_tab_test();

function suite_learner_metrics_test(): void {
/**
 * 虚拟学习者画像「学习状态读数」卡的数据接线（2026-10-20 跑数时发现）。
 *
 * 画像详情接口不返回 LSS/KTL/LF/LSB（只有会话的模拟器 learnerState，字段完全不同），
 * 卡里此前恒为空态，即便课程已经跑完。现改为按绑定账号取学习者模型的
 * dynamicState.lessonMetrics（单次会话快照），取样时刻取 freshness.generatedAt。
 */

describe('VirtualProfile · 学习状态读数接线', () => {
  it('读数取自绑定账号学习者模型的单次会话快照，而不是画像详情里的 sessions[].learnerState', () => {
    expect(Source).toContain('adminLearnerModelsApi.getDetail(boundUserId, { includeTest: true })')
    expect(Source).toContain('ds.lessonMetrics || ds.metrics')
    expect(Source).toContain('learnerMetricsAt.value')
  })

  it('取样时刻进口径标签（单次会话 · 取样 …）', () => {
    expect(Source).toContain("loadCaliber('session-snapshot', learnerMetricsAt.value)")
  })

  it('取不到读数时只留空态，不阻断画像主体加载', () => {
    expect(Source).toContain('读数取不到就保持空态')
  })
})
}
suite_learner_metrics_test();

function suite_status_single_test(): void {
  const ProfileSource = Source;
/**
 * 画像页「当前状态」只显示一处（2026-10-19 运营走查「同屏三处」）：
 * 状态此前在 hero 徽章、概览状态条、画像设定 kv 各渲染一遍（同一个 lifeLabel 三写）。
 * 保留 hero 徽章——它在页签之上，任何页签都在屏；另两处撤除。
 * 2026-11-12 对齐 LearnerDetail 后，页级状态条整体撤除，本文件同时锁住它不回来。
 *
 * 用 ?raw 白盒断言（先例 distband-collapse / dataFlow）：本页挂载依赖大量接口 mock，
 * 而这里要锁的是「不要在模板里再长出第二处状态读数」，源文本判据更稳。
 */

describe('VirtualProfile · 当前状态单点', () => {
  it('模板里只有 hero 徽章一处状态标签（lifeLabel 插值唯一）', () => {
    expect(ProfileSource.split('{{ lifeLabel }}').length - 1).toBe(1)
    expect(ProfileSource).toContain('class="vp-life"')
  })

  it('状态条与画像设定 kv 不再复读状态', () => {
    // 2026-11-12：页级状态条已随「对齐 LearnerDetail」整体撤除，连承载它的 statItems 也不在
    expect(ProfileSource).not.toContain('const statItems = computed')
    expect(ProfileSource).not.toContain('MkStatStrip')
    // 画像设定 kv 里的那一行也已撤（连 kv 容器一起）
    expect(ProfileSource).not.toContain('<dl class="vp-kv">')
    expect(ProfileSource).not.toContain('lifeLabel</dd>')
  })

  it('派生走 vlab-controls 单源（视图里不再留一份聚合判定）', () => {
    expect(ProfileSource).toContain('deriveVsLifecycleStateFromRuns')
    // 原内联聚合里的那行（先找暂停中的活跃会话）已迁走；running/created 的另外两处
    // （activeSessionId / isRunActive）是「挑活跃会话」与「筛片」的判据，不是状态派生，保留。
    expect(ProfileSource).not.toContain('pausedRun')
  })
})
}
suite_status_single_test();

function suite_tab_design_test(): void {
/**
 * 虚拟学习者详情页七个页签的设计收口（2026-11-12 用户「各个 tab 重新看看」）。
 *
 * 锁四件在浏览器走查里实际踩到的事：
 *  1. 页签名回答「里面是什么」（运行记录 / 模拟日程 / 运行预算），不是单字缩写；
 *  2. 故事行只留一个状态：有 latestRun 时运行态徽章是唯一出口，不能再并排一个同名「已完成」；
 *  3. 主测场景为空时区分「没跑过」与「跑过但没关联场景」，不能在有 4 次运行时写「还没有运行」；
 *  4. 故事池与运行记录是同一筛选控件，选项顺序必须一致。
 *
 * 用 ?raw 白盒断言（同 virtual-profile.timeline-card-copy）：本页挂载依赖大量接口 mock，
 * 这里锁的是模板条件与页签集合。
 */

describe('VirtualProfile · 页签设计', () => {
  it('页头与用户侧学习详情同源：MkDetailHero + 虚拟学习者紫色 tone', () => {
    expect(Source).toContain('<MkDetailHero')
    expect(Source).toContain('tone="learner"')
    expect(Source).not.toContain('class="mk-entity mk-entity--flat"')
  })

  it('概览按用户侧「主内容 2fr + 侧栏 1fr」排版，页级读数条不再出现', () => {
    expect(Source).toContain('class="vp-overview"')
    expect(Source).toContain('class="vp-overview__main"')
    expect(Source).toContain('class="vp-overview__side"')
    expect(Source).not.toContain('MkStatStrip')
  })

  it('七个页签用完整名字，且运行预算排在最后', () => {
    const tabsBlock = Source.slice(Source.indexOf('const tabs = computed'), Source.indexOf('const hasToolbar'))
    expect(tabsBlock).toContain("label: '运行记录'")
    expect(tabsBlock).toContain("label: '模拟日程'")
    expect(tabsBlock).toContain("label: '运行预算'")
    expect(tabsBlock).not.toContain("label: '运行',")
    expect(tabsBlock).not.toContain("label: '日程',")
  })

  it('故事行有运行时不重复渲染模板生命周期徽章', () => {
    const start = Source.indexOf('v-for="(s, i) in displayStories"')
    const block = Source.slice(start, Source.indexOf('vp-story__outline', start))
    // 只在没有 latestRun 且模板状态有词时渲染（未知状态不再印「草稿」）。
    // 判据是 latestRun 而不是 sessionId：旧数据终态运行可能没写会话指针，
    // 只看 sessionId 会让同一行出现两个绿色「✓ 已完成」（2026-12-05 走查）。
    expect(block).toContain('v-if="!s.latestRun && storyStatusMeta(s).text"')
    expect(block).toContain('storyStatusMeta(s)')
  })

  it('主测场景空态区分「没跑过」与「跑过但未关联场景」', () => {
    expect(Source).toContain('const topSceneEmpty = computed')
    expect(Source).toContain("allRuns.value.length ? '运行还没有关联故事场景'")
    expect(Source).toContain('{{ topScene || topSceneEmpty }}')
  })

  it('故事池与运行记录筛选条顺序一致（已完成在需关注之前）', () => {
    const storyFilters = Source.slice(Source.indexOf('const storyFilterOptions'), Source.indexOf('const displayStories'))
    expect(storyFilters.indexOf("label: '已完成'")).toBeLessThan(storyFilters.indexOf("label: '需关注'"))
    const runFilters = Source.slice(Source.indexOf('const RUN_FILTERS'), Source.indexOf('] as const', Source.indexOf('const RUN_FILTERS')))
    expect(runFilters.indexOf("label: '已完成'")).toBeLessThan(runFilters.indexOf("label: '需关注'"))
  })
})
}
suite_tab_design_test();

function suite_timeline_card_copy_test(): void {
/**
 * 画像页「学习日程」卡文案（2026-10-20 用户走查「优化文案」）。
 *
 * 锁三点：没有会话时不报「0 个会话」也不解释口径（只给下一步）；有会话时说明只说
 * 一句「按自然日汇总…」，不再复述「只读 / 日期模拟默认关闭」这类规则；人称统一为
 * 「虚拟学习者」，不用「该虚拟人」。
 *
 * 用 ?raw 白盒断言（先例 virtual-profile.status-single / dataFlow）：本页挂载依赖大量
 * 接口 mock，而这里锁的是模板里的条件与字面量。
 */

function timelineBlock(): string {
  const start = Source.indexOf("activeTab === 'timeline'")
  return Source.slice(start, Source.indexOf('</section>', start))
}

describe('VirtualProfile · 模拟日程卡文案', () => {
  it('卡名是「模拟日程」，与页签同名，不再把「日期模拟」写进标题', () => {
    const block = timelineBlock()
    expect(block).toContain('模拟日程')
    expect(block).not.toContain('日程 · 日期模拟')
  })

  it('没有会话时只留空态：不报 0 个会话、不解释口径', () => {
    const block = timelineBlock()
    expect(block).toContain('v-if="!timelineSessionOptions.length"')
    expect(block).toContain('还没有运行记录')
    expect(block).not.toContain('该虚拟人')
    // 徽章与说明都挂在「有会话」分支上
    expect(block).toContain('<span v-if="timelineSessionOptions.length" class="mk-badge')
    expect(block).not.toContain('暂无可查看的会话')
  })

  it('选运行收进卡头右组：紧凑下拉，不再整行 label + 全宽 select', () => {
    const block = timelineBlock()
    expect(block).toContain('mk-card__head-right')
    expect(block).toContain('vp-timeline__select')
    // 整行的字段壳退役：label「运行」+ 全宽下拉会把一次选择撑成一行
    expect(block).not.toContain('vp-timeline__picker')
    expect(block).not.toContain('<span class="mk-field__label">运行</span>')
    // 只有一次运行时不出下拉（单选项的下拉没有意义），改为一句 meta
    expect(block).toContain('timelineSessionOptions.length > 1')
  })

  it('日程卡正文不再常驻读法，口径交给控件 title', () => {
    const block = timelineBlock()
    expect(block).not.toContain('按自然日汇总')
    expect(block).not.toContain('日期模拟默认关闭')
    expect(block).not.toContain('（只读）')
  })
})
}
suite_timeline_card_copy_test();

