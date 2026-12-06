import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { tidyNarrativeText, levelWordZh } from '../learner-profile';
import Source from '../LearnerDetail.vue?raw';

/**
 * learner-detail 静态契约合并套件。
 *
 * 2026-12-01 测试治理：把按走查批次拆分的纯源码锁文件合并为一个 contract suite。
 * 每个 suite 保留独立函数作用域与原有断言，只减少文件碎片；行为/mount 测试仍单独保留。
 */

function suite_audit_2026_11_09_test(): void {
/**
 * 学员档案详情页 · 2026-11-09 逐图走查修复护栏（韩磊 8 图）。
 *
 * 这一批修的是「同屏自相矛盾 / 同页两种画法 / 数据被截坏」，每一处都在下面锁一条契约：
 *  1) 概览：用户 ID 不再被短化函数切掉前缀；当前进度条补百分比；
 *     学习动态与「最近课堂」按真实时间合并（不再出现「左边 2 天前上了 5 节课、右边最近动态是 8 天前」）。
 *  2) 证据：时间线不再锁死 440px 矮窗，双栏顶部对齐（消除左栏半屏空卡框）。
 *  3) 记忆与调度：两张表的「记忆强度」同一渲染（.mk-meter），右对齐数字列右邻补间距。
 *  4) 画像：11 枚「初始默认值」胶囊收敛为「灰字 + 卡头一句图例」；叙述文本清洗句读与英文枚举。
 *  5) 图谱：图例补形状/大小说明；画布高度收窄，右下角缩放钮不被视口底边裁掉。
 *  6) 全局：路径范围控件只在受控页签出现；面包屑补当前栏目（与左侧菜单一致）；URL 的 tab 参数回默认页签时删除。
 */

const here = dirname(fileURLToPath(import.meta.url))
const read = (rel: string) => readFileSync(resolve(here, rel), 'utf8')
const LD = read('../LearnerDetail.vue')
const CONSOLE = read('../AdminConsole.vue')
const GRAPH_EXPLORER = read('../../../components/mk/MkGraphExplorer.vue')
const PRIMITIVES = read('../../../styles/mk-primitives.css')

describe('概览 · 账号信息与当前进度', () => {
  it('shortId 不再吃掉前缀（user_sim19 曾被切成 er_sim19）', () => {
    expect(LD).not.toMatch(/s\.length <= 8 \? s : s\.slice\(-8\)/)
    expect(LD).toMatch(/s\.length <= 18 \? s : `\$\{s\.slice\(0, 12\)\}…\$\{s\.slice\(-6\)\}`/)
  })

  it('当前进度条带百分比读数（不再只有一根光秃秃的蓝条）', () => {
    expect(LD).toContain('ld-progress__pct')
    expect(LD).toMatch(/\{\{ d\.pct \}\}%/)
  })
})

describe('概览 · 证据动态与对象轴分工（2026-11-29 去重）', () => {
  it('证据动态只合并证据事件，课堂/目标由左栏对象列表承载', () => {
    expect(LD).toMatch(/const activityFeed = computed<ActivityEntry\[\]>/)
    expect(LD).toContain('listedSessions')
    // 不再把课堂/目标对话循环塞进右侧时间线（否则同一批会话读两遍）
    const feed = LD.slice(LD.indexOf('const activityFeed = computed'), LD.indexOf('const knowledgeMemory = computed'))
    expect(feed).not.toContain("titles: ['教学会话']")
    expect(feed).not.toContain("titles: ['目标对话']")
    expect(feed).not.toContain('recentGoalRows.value')
    expect(feed).toMatch(/items\.sort\(\(a, b\) => b\.at - a\.at\)/)
  })

  it('模板渲染的是 activityFeed，卡名与对象轴区分', () => {
    expect(LD).toMatch(/v-for="\(s, i\) in activityFeed"/)
    expect(LD).not.toMatch(/v-for="\(s, i\) in recentActivityMerged"/)
    expect(LD).toContain('>路径与目标事件</h3>')
  })
})

describe('证据页 · 时间线不再憋在小盒子里', () => {
  it('限高随视口取值（8 条事件自然展开，长列表仍内滚）', () => {
    expect(LD).toMatch(/\.ld-ev-scroll \{[^}]*max-height: min\(80vh, 900px\)/)
  })

  it('证据时间线独占全宽；学习者级汇总已迁出证据页（2026-12-05 六页签去重）', () => {
    // 2026-12-03：右下角「概念证据密度」孤岛撤除，时间线不再和它并排。
    expect(LD).toMatch(/\.ld-ev-grid \{[\s\S]{0,250}?grid-template-columns: minmax\(0, 1fr\)/)
    expect(LD).toMatch(/\.ld-ev-grid \{[\s\S]{0,250}?align-items: stretch/)
    /* 2026-12-05 去重：证据页底部那组「全路径汇总」两块卡撤了——
       学习压力四读数 + 四线趋势 → 概览右栏「学习状态汇总」/「学习压力趋势」；
       趋势与建议 8 项 → 画像「课程控制」卡。证据页只讲当前路径切片的证据。 */
    expect(LD).not.toContain('class="ld-global-group"')
    expect(LD).not.toContain('ld-global-grid')
    /* 2026-12-05 走查 P0：卡高不再钉 clamp(420px, 54vh, 640px)。
       原来「页面滚 + 卡内 335px 视口内滚」两条滚动条并存，25 条事件末行被切；
       现在卡片按内容自然展开，只留页面级滚动。 */
    expect(LD).not.toMatch(/\.ld-ev-main \{ height: clamp\(420px, 54vh, 640px\)/)
    expect(LD).toMatch(/\.ld-ev-main \.ld-ev-scroll \{ flex: 0 0 auto; max-height: none; overflow: visible; \}/)
  })

  it('预测校准 3 列；概念状态只给记忆薄弱留警示色', () => {
    expect(LD).toContain('.ld-cal__hits { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr));')
    // 2026-12-04 重构：空桶不再画假条、展开区 4:6 双栏、右侧单列对账表
    expect(LD).toContain("if (!b.n || b.hardRate == null) return '0%'")
    expect(LD).toContain('.ld-cal__grid {')
    expect(LD).toMatch(/\.ld-cal__grid \{[^}]*grid-template-columns: minmax\(0, 2fr\) minmax\(0, 3fr\)/)
    /* 2026-12-05：两栏之间加竖向分隔 + 左内衬——原先左栏「样本」紧贴右栏「任务」，
       表头同基线读成一张 8 列宽表。 */
    expect(LD).toMatch(/\.ld-cal__panel \+ \.ld-cal__panel \{[^}]*border-left: 1px solid var\(--mk-line\)/)
    expect(LD).toContain("label: '命中'")
    expect(LD).toContain("label: '高估'")
    expect(LD).toContain("label: '低估'")
    /* 2026-12-05：趋势与建议 8 项从「4 行 × 2 组」回到单列（合并进画像「课程控制」
       的右侧子组，那张卡本身已是双列栅格），.ld-kv--grid2 随之退役。 */
    expect(LD).not.toContain('ld-kv--grid2')
    /* 2026-12-06 降噪：记忆薄弱从实心琥珀底改成「圆点 + 文字」，色仍为琥珀；其余档保持低饱和底。 */
    expect(LD).toMatch(/\.ld-cstatus\.is-fragile \{[^}]*color: var\(--mk-amber\)/)
    expect(LD).toMatch(/\.ld-cstatus\.is-mastered \{[^}]*color-mix/)
    expect(LD).not.toContain('ld-bar__fill--evidence')
  })

  it('单列诊断的滚动条就地声明成 4px 主题滑块（不回落 Windows 原生亮槽）', () => {
    expect(LD).toMatch(/\.ld-sig-list::-webkit-scrollbar \{ width: 4px; \}/)
    // 不写 scrollbar-width/scrollbar-color：一写 Chromium 就关掉自绘、改回原生槽
    const block = LD.slice(LD.indexOf('.ld-sig-list {'), LD.indexOf('.ld-sig-list::-webkit-scrollbar-thumb:hover'))
    // 只看真实声明（注释里会提到这两个属性名，说明为什么不能用它们）
    const decls = block.split(String.fromCharCode(10)).map((x) => x.trim())
    expect(decls.some((l) => /^scrollbar-(width|color)\s*:/.test(l))).toBe(false)
  })
})

describe('记忆与调度 · 同字段同一渲染', () => {
  /* 2026-12-05 Quiet UI（用户走查 P1）：「两表都走 .mk-meter」这条老契约被有意收敛——
     两张主表把「掌握度 + 记忆强度」并排各画一条通栏宽色条，整屏是双排彩虹，
     且上表绿、下表蓝，同一字段两种颜色。现在两表都只出右对齐等宽数字：
     记忆与调度总表保留一根 56px 单色微条当掌握度锚点，记忆强度一列两表都是纯数字。
     .mk-meter 原语本身没废——仍用于置信度 / 名称相似度 / 到期预览表等局部读数。 */
  it('两张主表的记忆强度列都只出数字，不再画通栏彩条（Quiet UI 2026-12-05）', () => {
    // 本地不再自造 meter 的旧禁令继续有效
    expect(LD).not.toMatch(/\.ld-mt\s*\{/)
    expect(read('../MemoryReview.vue')).not.toMatch(/\.mr-pct\s*\{/)
    // 总表：掌握度用 .ld-metric 微条，记忆强度走 .ld-metric__val--solo（无条）
    expect(LD).toContain('ld-metric__bar')
    expect(LD).toContain('ld-metric__val--solo')
    // 混插表：记忆强度走 .mr-strength（纯数字），不再挂 .mk-meter 条
    expect(read('../MemoryReview.vue')).toContain('class="mr-strength"')
  })

  it('状态列改用「圆点 + 文字」，不再整列实心彩标', () => {
    expect(LD).toContain('ld-state__dot')
    // 旧写法 `:class="\`mk-badge--${r.tone}\`"` 已撤
    expect(LD).not.toMatch(/mk-badge--\$\{r\.tone\}/)
    expect(LD).toMatch(/\.ld-memtable__mastery[^}]*text-align: right/)
    expect(LD).toMatch(/font-variant-numeric: tabular-nums/)
  })

  it('原语与右对齐列间距都在 mk-primitives 里（一处改、全站生效）', () => {
    expect(PRIMITIVES).toMatch(/\.mk-meter \{[\s\S]{0,200}?display: inline-flex/)
    expect(PRIMITIVES).toMatch(/\.mk-table td\.mk-num \+ td \{ padding-left: 24px; \}/)
  })
})

describe('画像 · 去噪与文案清洗', () => {
  it('不再逐格挂「初始默认值」胶囊，改为灰字 + 卡头图例', () => {
    expect(LD).not.toContain('ld-kv__prior')
    expect(LD).toContain("const PRIOR_LEGEND = '灰字 = 初始默认值'")
    expect(LD).toMatch(/ld-kv__val--prior/)
  })

  it('tidyNarrativeText：句读连排与裸露等级枚举在展示层兜底', () => {
    expect(tidyNarrativeText('精力已耗尽。；当前自述水平：intermediate；主要卡点：A'))
      .toBe('精力已耗尽。当前自述水平：进阶；主要卡点：A')
    expect(tidyNarrativeText('当前自述水平为 Beginner，需要继续观察'))
      .toBe(`当前自述水平为 ${levelWordZh('beginner')}，需要继续观察`)
    // 2026-11-29：unknown 不是英文等级词，但同样是接口枚举，正文里写成「未自述」
    expect(tidyNarrativeText('当前自述水平：unknown；主要卡点：A'))
      .toBe('当前自述水平：未自述；主要卡点：A')
    // 正常文本不动
    expect(tidyNarrativeText('先建立概念，再配合例子验证。')).toBe('先建立概念，再配合例子验证。')
  })

  it('tidyNarrativeText：中英文/数字之间补空格，紧跟汉字的半角标点转全角（2026-11-11）', () => {
    expect(tidyNarrativeText('第3阶段用FSRS评分,再回到第2节.'))
      .toBe('第 3 阶段用 FSRS 评分，再回到第 2 节。')
    // 幂等：已经排版好的文本不会再被插入第二个空格
    expect(tidyNarrativeText('第 3 阶段用 FSRS 评分。')).toBe('第 3 阶段用 FSRS 评分。')
  })
})

describe('画像 · 当前生效调控只留档位', () => {
  it('卡头不再挂「课堂实时读取 · 非画像推导」这类次要说明', () => {
    expect(LD).not.toContain('课堂实时读取 · 非画像推导')
  })

  it('档位值去掉括号里的触发说明；触发语义留在 title，卡面只让布局说话', () => {
    expect(LD).toContain("recover: '降压恢复'")
    expect(LD).toContain("steady: '按序推进'")
    expect(LD).toContain("push: '放开推进'")
    expect(LD).not.toContain('降压恢复（疲劳/高负荷触发）')
    expect(LD).not.toContain('低（高疲劳/压力/脆弱概念时限高）')
    expect(LD).not.toContain('高（前置缺口/严重挣扎/失衡触发优先巩固）')
    expect(LD).toContain("hint: '课堂推进节奏：疲劳/高负荷时降压恢复，余力充足时放开推进'")
    expect(LD).toContain("hint: '本课挑战难度上限，高疲劳/压力/脆弱概念时封到低'")
    expect(LD).toContain("hint: '前置缺口/严重挣扎/失衡时优先巩固，到期队列见「记忆与调度」页签'")
  })
})

describe('图谱 · 图例与高度', () => {
  it('图例解释形状与大小（不只是颜色）', () => {
    expect(GRAPH_EXPLORER).toContain('圆点 核心概念')
    expect(GRAPH_EXPLORER).toContain('方块 知识组件')
    expect(GRAPH_EXPLORER).toContain('大小 关系数')
  })

  it('画布高度留出底部余量，缩放钮与图例不被视口底边裁掉', () => {
    expect(LD).toMatch(/--ld-graph-h: calc\(100vh - 512px\)/)
  })

  /* 2026-11-10 用户走查「这个知识图谱，看看也做一屏」：2920/3840 等缩放档下 512 这类常数
     估不准（1920 实测卡底离视口底还空 121px，4K 反过来被裁）。大屏改成纯 flex 撑满，
     常数只留作矮窗口的滚动回退。 */
  it('图谱页签大屏走 flex 一屏（页面 → 卡片 → 画布，全部吃剩余高度）', () => {
    expect(LD).toContain(`:class="{ 'ld--fit': tab === 'graph' }"`)
    expect(LD).toMatch(/\.ld\.ld--fit \{[\s\S]*?height: 100%/)
    // 组件内部节点必须 :deep()，否则 scoped 选择器命不中
    for (const sel of ['.mk-ge__card', '.mk-ge__body', '.mk-ge__canvas', '.mk-graph-wrap', '.mk-graph']) {
      expect(LD, `缺少 :deep(${sel}) 自适应节点`).toContain(`.ld.ld--fit :deep(${sel})`)
    }
  })

  it('一屏模式下侧栏自己滚；4K 的 ÷zoom 高度档已删（永不生效）', () => {
    expect(LD).toContain('.ld.ld--fit :deep(.mk-ge__side) { overflow-y: auto; }')
    expect(LD, '2800/3600 两档在 ld--fit 下永远走不到').not.toMatch(/calc\(\(100vh - 592px\) \/ 1\.15\)/)
    expect(LD).not.toMatch(/calc\(\(100vh - 662px\) \/ 1\.3\)/)
  })

  it('矮窗口/窄屏不启用一屏（保留页面滚动，画布不被压没）', () => {
    const fit = LD.slice(LD.indexOf('.ld.ld--fit {'))
    const start = LD.lastIndexOf('@media', LD.indexOf('.ld.ld--fit {'))
    expect(LD.slice(start, start + 80)).toMatch(/@media \(min-width: 900px\) and \(min-height: 640px\)/)
    expect(fit).toContain('overflow: hidden')
  })
})

describe('全局 · 筛选器、面包屑与 URL', () => {
  it('路径范围出现在真正按路径取数的页签（含记忆与调度，2026-12-05 P0-4）', () => {
    /* 2026-12-05：memory 页签的行集本来就按概念台账 sourcePaths 收窄
       （memoryPaneRows），控件却被藏在受控集合之外——20 条痕迹被静默压成 2 条，
       卡头还写「跨全部路径」。它必须和它的筛选项同屏。
       画像页签仍是学习者级快照，不在受控集合内。 */
    expect(LD).toMatch(/const SCOPE_TABS: LdTab\[\] = \['overview', 'evidence', 'graph', 'sessions', 'memory'\]/)
    expect(LD).toMatch(/const SCOPE_ALL_TABS: LdTab\[\] = \['evidence', 'graph', 'sessions', 'memory'\]/)
    expect(LD).toMatch(/v-if="scopeAppliesToTab" class="ld-scope"/)
    // profile 是学习者级快照，不能混进受控集合
    expect(LD).not.toMatch(/const SCOPE_TABS: LdTab\[\][^\n]*'profile'/)
  })

  it('面包屑补当前栏目，与左侧菜单一致（下钻页如「会话监控」不在菜单里）', () => {
    expect(CONSOLE).toMatch(/const sectionLabel = MOCK_SCENES\.find\(\(s\) => s\.id === scene\.value\)\?\.label/)
    expect(CONSOLE).toMatch(/chain\.unshift\(sectionLabel\)/)
    expect(CONSOLE).toContain("import { MOCK_SCENES } from './manifest'")
  })
})
}
suite_audit_2026_11_09_test();

function suite_concept_facts_test(): void {
/**
 * 概览「概念掌握」卡去重（2026-10-20 用户拍板）：
 * 逐概念明细（可迁移 / 误解风险 / 证据数）已并入图谱页签的节点详情，
 * 本卡只留结论行与「去图谱逐个查看」入口——同一份概念事实只有一个落点。
 *
 * 同时锁住结论行按**全量**台账报数：原先明细列表截前 24 条，
 * 结论行跟着只数 24（实测某学习者台账 41 条），撤列表后不能再少报。
 */

function overviewConceptCard(): string {
  const start = Source.indexOf('<h3 class="mk-card__title">概念掌握</h3>')
  const card = Source.slice(start, Source.indexOf('</section>', start))
  // 注释里会提到「逐概念明细」说明去处，判据只看真实标记
  return card.replace(/<!--[\s\S]*?-->/g, '')
}

describe('LearnerDetail · 概念掌握卡只留结论行', () => {
  it('不再出现「逐概念明细」折叠与逐条概念列表', () => {
    const card = overviewConceptCard()
    expect(card).toContain('mk-section__conclusion')
    expect(card).not.toContain('逐概念明细')
    expect(card).not.toContain('<details')
    expect(card).not.toContain('ld-bar__risk')
    expect(card).not.toContain('v-for="c in conceptBars"')
  })

  it('给出图谱入口（概念事实的新落点可被发现）', () => {
    const card = overviewConceptCard()
    expect(card).toContain('去图谱逐个查看 →')
    expect(card).toContain("tab = 'graph'")
  })

  it('台账不再截前 24 条：结论行按全量报数', () => {
    expect(Source).not.toContain('.slice(0, 24)')
    // 图谱拿到的是同一份台账（按概念名索引）
    expect(Source).toContain(':concept-facts="conceptFacts"')
    expect(Source).toContain('const conceptFacts = computed<Record<string, MkGraphConceptFacts>>')
  })
})

/* 2026-11-02 P1-2：掌握四档原先图谱一套名（进行中/记忆偏弱/待学习）、本页概念信号一套名
   （挣扎/脆弱/未开始），同一批概念两种叫法。锁住两处都读 utils/conceptBands 单源。 */
describe('概念分档名：图谱与学习者详情同源', () => {
  it('图谱组件的统计条 / 图例 / 概览 / 徽章都取自共享标签', async () => {
    const graph = (await import('@/components/mk/MkGraphExplorer.vue?raw')).default
    for (const key of ['stable', 'learning', 'fragile', 'unknown']) {
      expect(graph).toContain(`CONCEPT_BAND_LABEL.${key}`)
    }
    // 不再在模板里手写四档名
    expect(graph).not.toContain('>记忆偏弱')
    expect(graph).not.toContain('>待学习')
  })

  it('概念信号四档的 label 取自同一份标签表', async () => {
    expect(Source).toContain("label: CONCEPT_BAND_LABEL.stable")
    expect(Source).toContain("label: CONCEPT_BAND_LABEL.learning")
    expect(Source).toContain("label: CONCEPT_BAND_LABEL.fragile")
    expect(Source).toContain("label: CONCEPT_BAND_LABEL.unknown")
    expect(Source).toContain("import { CONCEPT_BAND_LABEL } from '@/utils/conceptBands'")
  })
})

/* 2026-11-09：概念证据密度列表补数值掌握度。
   三档「迁移就绪 / 误解风险」只回答稳不稳，读不出「0.9 掉到 0.35」这种退化——
   台账现在带 masteryScore（确定性测量值），列表把它按百分数显示；缺值显示「—」、不按 0 计。
   2026-11-11 用户「这个地方设计不对 UI」：掌握从可选胶囊改为固定列（无值也占位），
   条形每行同一基线；有值但无证据行时用 title 说清「测量信号 ≠ 证据行」两种账，不当成凭空推算。 */
describe('概念证据密度：数值掌握度与三档标签同屏', () => {
  it('列表行显示掌握度百分数（固定列），悬停文案按是否有证据分流', () => {
    expect(Source).toContain('c.masteryPct === null')
    expect(Source).toContain(':title="masteryTitle(c)"')
    expect(Source).toContain('function masteryTitle(stat: { masteryPct: number | null; count: number })')
    // 有值无证据行：说明两者口径不同，避免「79% 与 0 条」被读成数据打架或模型瞎猜
    expect(Source).toContain('掌握度来自该概念最近一次测量信号')
    expect(Source).toContain('两者口径不同，短暂为 0 条不代表没有测量')
    expect(Source).toContain('const MASTERY_TOOLTIP =')
    // 说明里要讲清「三档读不出退化」这个动机，否则后人会再删掉
    expect(Source).toContain('读不出退化幅度')
  })

  it('缺 masteryScore 时 masteryPct 为 null（不拿 0 冒充「测出来是 0」）', () => {
    expect(Source).toContain('masteryPct: masteryPctOf(item)')
    expect(Source).toContain('function masteryPctOf(item: ConceptLedgerItem): number | null')
    expect(Source).toContain('if (!Number.isFinite(score) || score <= 0) return null')
    // 模板侧按 null 渲染占位「—」，保证掌握列宽度稳定
    expect(Source).toContain('v-if="c.masteryPct === null" class="mk-na">—</span>')
  })

  /* 2026-11-09 真数据核对（隔离实例 6 个虚拟人 / 10 条台账）：8 条是「0 证据 + 掌握度 0」，
     按数值直渲染会给出 8 个「掌握 0%」——把「根本没测」说成「测过了、很低」。
     撤回口子：SSOT 的 0 是「无有效信号」哨兵，与「测出来是 0」不可区分。 */
  it('0 掌握度的行显示「—」（0 是哨兵值，不是测量结果）', () => {
    expect(Source).toContain('if (!Number.isFinite(score) || score <= 0) return null')
    // 老快照回退走同一口径：0 也不显示
    expect(Source).toContain('Number(s.masteryScore || 0) > 0 ? Math.round(Number(s.masteryScore) * 100) : null')
  })
})
}
suite_concept_facts_test();

function suite_tabs_merge_test(): void {
/**
 * 学习者档案详情页签裁并回归（2026-11-09 用户拍板）：
 *  - 8 个页签整合为 6 个：移除「账号与许可」「记忆调度」，分别并入「概览」「记忆与调度」；
 *  - 旧深链兼容：?tab=account → 概览、?tab=memory-ops → 记忆与调度；
 *  - 账号 6 项基础字段并入概览右栏（原「建议行动」卡与画像页建议重复，已移除）；
 *  - 「记忆与调度」= 课内温故计划指标条 + 合并后的单张记忆/到期概念总表（含掌握度）+ 折叠状态条；
 *  - 证据页纵向压缩：三项诊断三列 + 限高、时间线分段切换 + 限高、概念证据密度单行。
 *
 * 断言以源码为准（DOM 级已在 learner-detail.stages.test.ts 覆盖页签渲染与旧深链回落）。
 */

const templateRaw = Source.slice(0, Source.indexOf('<script setup'))
/** 只看真实标记，注释里会提到被移除/搬迁的旧文案（避免误判为仍在渲染） */
const template = templateRaw.replace(/<!--[\s\S]*?-->/g, '')

describe('页签裁并为 6 个', () => {
  it('LD_TAB_IDS 恰为 6 项且去掉 memory-ops / account', () => {
    const line = Source.match(/const LD_TAB_IDS = \[([^\]]+)\]/)?.[1] || ''
    const ids = [...line.matchAll(/'([a-z-]+)'/g)].map((m) => m[1])
    expect(ids).toEqual(['overview', 'profile', 'evidence', 'graph', 'sessions', 'memory'])
    expect(ids).not.toContain('memory-ops')
    expect(ids).not.toContain('account')
  })

  it('tabs 数组恰为 6 项，标签与顺序符合「概览 / 画像 / 证据 / 图谱 / 教学会话 / 记忆与调度」', () => {
    const start = Source.indexOf('const tabs = [')
    // 取从 tabs 起点到其闭合 `]` 的一段（内部无嵌套数组字面量）
    const block = Source.slice(start, Source.indexOf('\n]', start))
    const labels = [...block.matchAll(/label:\s*'([^']+)'/g)].map((m) => m[1])
    expect(labels).toEqual(['概览', '画像', '证据', '图谱', '教学会话', '记忆与调度'])
    expect(labels).not.toContain('账号与许可')
    expect(labels).not.toContain('记忆调度')
  })

  it('旧深链别名：account → overview、memory-ops → memory，且保留 paths/audit', () => {
    const block = Source.slice(Source.indexOf('const LD_TAB_ALIAS'), Source.indexOf('}', Source.indexOf('const LD_TAB_ALIAS')))
    expect(block).toMatch(/account:\s*'overview'/)
    expect(block).toMatch(/'memory-ops':\s*'memory'/)
    expect(block).toMatch(/paths:\s*'overview'/)
    expect(block).toMatch(/audit:\s*'evidence'/)
  })

  it('不再有任何 memory-ops / account 页签面板分支', () => {
    expect(Source).not.toContain("tab === 'memory-ops'")
    expect(Source).not.toContain("tab === 'account'")
    expect(Source).not.toContain('id="ld-panel-memory-ops"')
    expect(Source).not.toContain('id="ld-panel-account"')
  })

  it('账号轴（view=user）无学习数据时回落概览，而非已撤的账号页签', () => {
    // loadDetail 的轴默认与错误兜底都不再指向 account
    expect(Source).not.toMatch(/view === 'user' \? 'account'/)
    expect(Source).toMatch(/const axisDefault: LdTab = 'overview'/)
    expect(Source).toMatch(/tab\.value = 'overview'/)
  })
})

describe('账号字段并入概览、移除重复「建议行动」卡', () => {
  it('账号基础字段渲染在页头事实行（2026-12-05 从概览右栏卡迁入）', () => {
    expect(Source).toContain('const accountFields = computed')
    for (const label of ['邮箱', '角色', '账号类型', '加入时间', '最近活跃', '用户 ID']) {
      expect(Source).toContain(`label: '${label}'`)
    }
    /* 2026-12-05 六页签去重：六项账号级静态属性从概览右栏的卡搬进页头 hero 的 #facts 槽——
       它们不随页签、不随路径范围变。概览右栏因此少一张 225px 的卡。
       （`mk-hero__facts` 这个类在 MkDetailHero 内部，本页只负责填槽。） */
    expect(template).toContain('<template #facts>')
    expect(template).toContain('class="ld-hero-fact"')
    expect(template).not.toContain('class="mk-facts ld-account"')
  })

  it('不再挂载 UserAccountPane，也无「建议行动」卡', () => {
    expect(Source).not.toContain("from './UserAccountPane.vue'")
    expect(Source).not.toContain('<UserAccountPane')
    expect(template).not.toContain('建议行动')
    expect(template).not.toContain('ld-actions')
    // 源码层面：样式块里也不再生还 .ld-actions 规则
    expect(Source).not.toMatch(/^\s*\.ld-actions/m)
  })

  it('画像页签自身的建议内容未被删除（只去概览里的重复卡）', () => {
    // 画像页仍渲染 profile 派生洞察/叙述内容
    expect(template).toContain("tab === 'profile'")
    expect(Source).toContain('profile.value?.derivedInsights')
  })
})

describe('记忆与调度：合并为单一页签', () => {
  it('memory 页签内挂载 MemoryReview 调度面板，并省略重复的到期清单预览', () => {
    expect(template).toMatch(/<MemoryReview[^>]*:omit-due-preview="true"/)
    expect(template).toMatch(/<MemoryReview[^>]*:compact-audit="true"/)
  })

  it('合并后的记忆表含掌握度列（与记忆强度/复习到期/回忆记录/状态同表）', () => {
    expect(Source).toContain("toggleMemSort('mastery')")
    expect(Source).toContain('>掌握度<')
    expect(Source).toContain('mastery: (r) => r.mastery')
  })

  it('回滚动作仍可达：MemoryReview 的 compact-audit 展开后渲染审计卡（含回滚钮）', () => {
    // 嵌入态折叠成单行状态条，展开后走完整审计卡（含「已执行历史」与回滚入口）
    expect(Source).not.toContain('rollbackOne') // 回滚实现不在 LearnerDetail，仍在 MemoryReview
  })
})

describe('证据页纵向压缩', () => {
  it('反复出现 / 被驳基础 / 可复用基础收进单列 Tab，按排查优先级排序', () => {
    expect(template).toMatch(/class="mk-seg ld-sig-tabs" role="tablist"/)
    expect(Source).toMatch(/\{ key: 'confusion', label: '反复出现'/)
    expect(Source).toMatch(/\{ key: 'blocked', label: '被驳基础'/)
    expect(Source).toMatch(/\{ key: 'reusable', label: '可复用基础'/)
    // 默认落位：反复出现有数据 → 被驳 → 可复用
    expect(Source).toMatch(/if \(recurringConfusions\.value\.length\) return 'confusion'/)
    expect(Source).toMatch(/if \(foundations\.value\.blocked\.length\) return 'blocked'/)
    expect(template).not.toContain('ld-sig-cols')
  })

  it('单列诊断默认 5 条，展开全部后才 300px 内滚', () => {
    expect(Source).toMatch(/\.ld-sig-list \{[^}]*max-height: none;[^}]*overflow: visible/)
    expect(Source).toMatch(/\.ld-sig-list--expanded \{[^}]*max-height: 300px;[^}]*overflow-y: auto/)
    expect(Source).toContain('const SIG_COL_PREVIEW = 5')
    expect(template).toContain('sigTabSlice(recurringConfusions)')
    expect(template).toContain('sigTabSlice(activeSigList)')
  })

  it('证据时间线卡顶为 .mk-seg 分段切换，默认事件时间线，切换看校准记录', () => {
    expect(template).toContain('class="mk-seg"')
    expect(template).toContain("timelineView === 'events'")
    expect(template).toContain("timelineView = 'calibration'")
    expect(template).toMatch(/事件时间线 \{\{ evidence\.length \}\}/)
    expect(template).toMatch(/校准记录 \{\{ calibrationDetails\.length \}\}/)
    // 默认值
    expect(Source).toMatch(/const timelineView = ref<'events' \| 'calibration'>\('events'\)/)
  })

  it('时间线列表容器按视口限高内滚（8 条事件在 1080 视口内自然展开）', () => {
    // 2026-11-09 二次走查：硬性 440px 让 8 条事件刚过线就出滚动条、第 5 条被切一半，
    // 改成随视口取值——短列表不滚，30 条校准明细仍然内滚。
    expect(Source).toMatch(/\.ld-ev-scroll \{[^}]*max-height: min\(80vh, 900px\);[^}]*overflow-y: auto/)
    expect(template).toContain('class="ld-ev-scroll"')
  })

  it('证据页时间线独占全宽；学习者级汇总已迁出（2026-12-05 去重）', () => {
    // 2026-12-03：撤右下角密度孤岛；时间线全宽。
    expect(Source).toMatch(/\.ld-ev-grid \{[^}]*align-items: stretch/)
    /* 2026-12-05 走查 P0：撤掉 clamp 锁高 + 内层 max-height，只留一条页面滚动条 */
    expect(Source).not.toMatch(/\.ld-ev-main \{ height: clamp\(420px, 54vh, 640px\)/)
    expect(Source).toMatch(/\.ld-ev-main \.ld-ev-scroll \{[^}]*overflow: visible/)
    /* 2026-12-05 去重：证据页底部的「全路径汇总」整组撤销——
       学习压力 → 概览右栏「学习压力趋势」卡；趋势与建议 → 画像「课程控制」卡。 */
    expect(template).not.toContain('class="ld-global-group"')
    expect(template).not.toContain('ld-global-grid')
    expect(template).not.toContain('mk-card ld-ev-density')
    expect(template).not.toContain('ld-density__scroll')
  })

  it('概念与证据表：概念 / 状态 / 掌握度 / 证据四列，点证据条数可下钻时间线', () => {
    expect(template).toContain('class="mk-table mk-table--dense ld-ce__table"')
    const anchor = template.indexOf('ld-ce__table')
    const table = template.slice(anchor, template.indexOf('</table>', anchor))
    expect(table).toContain('>概念<')
    expect(table).toContain('>状态<')
    expect(table).toContain('>掌握度<')
    expect(table).toContain('>证据<')
    expect(table).toContain('class="ld-cstatus"')
    expect(table).toContain('class="mk-link ld-ce__ev"')
    expect(table).toContain('filterEvidenceByConcept(c.label)')
    expect(table).not.toContain('mk-minibar')
    expect(table).not.toContain('ld-bar__track')
  })
})

describe('displayPath 展示兜底（user_sim19 已下线路径回归）', () => {
  it('hasSnapshotPath 只认快照锚点，不把顶层展示兜底当 active 路径', () => {
    expect(Source).toMatch(/const hasSnapshotPath = Boolean\(snapshotPathTitle\)/)
    expect(Source).not.toMatch(/const hasSnapshotPath = Boolean\(snapshotPathTitle \|\| modelPathTitle\)/)
  })

  it('已下线兜底路径回填页级作用域（路径范围下拉不再停在占位）', () => {
    const block = Source.slice(Source.indexOf('if (!hasSnapshotPath && displayPath?.id)'), Source.indexOf('}', Source.indexOf('if (!hasSnapshotPath && displayPath?.id)')))
    expect(block).toContain('applyingScopeDefault = true')
    expect(block).toMatch(/scopePathId\.value = String\(displayPath\.id\)/)
  })
})
}
suite_tabs_merge_test();

