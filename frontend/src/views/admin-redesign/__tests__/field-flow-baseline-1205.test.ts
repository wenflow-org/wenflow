/**
 * 字段流转页「基础栅格」收口（2026-12-05 第四批走查）。
 *
 * 用户原话：「不是缺视觉润色，而是后台页面最底层的栅格对齐、信息层级和表格行高全散了」。
 *
 * 实测把四条病根逐条量过（1920×1000，goal 阶段）：
 *  · 左右基准线当时其实是齐的（页签行只是右缘短一截），真正的宽度问题在 .smc/.ft__scroll
 *    各自挂了 max-width: 2000px + margin:auto —— 超宽屏才会岔出第二条基准线；
 *  · 46 行表格里 29 行高 89px、17 行 49px，89px 那批的「产出方」是四行中英文复读；
 *  · 「流向」同时给 `交给 规划 阶段` 和 `汇入出口`，中间站冒充终点；
 *  · 连线图的「触发/循环」在暗色下仍是亮琥珀胶囊（浅色上一轮已改中性，暗色漏了）。
 *
 * 这批测试只钉「结构上不能再退回散架」，不复述具体像素——像素在不同视口会变。
 */
import { describe, expect, it } from 'vitest'
import OrchestratorSource from '../Orchestrator.vue?raw'
import StageFlowBoardSource from '../StageFlowBoard.vue?raw'
import StageFieldTableSource from '../StageFieldTable.vue?raw'
import StageMechanismCardsSource from '../StageMechanismCards.vue?raw'
import DataFlowGraphSource from '../DataFlowGraph.vue?raw'
import FlowChipGroupsSource from '../FlowChipGroups.vue?raw'

/** 剥注释：本仓注释会复述旧值（「原先挂 max-width:2000px」），不剥会误命中 */
const bare = (s: string) => s.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '')

const orch = bare(OrchestratorSource)
const board = bare(StageFlowBoardSource)
const table = bare(StageFieldTableSource)
const smc = bare(StageMechanismCardsSource)
const graph = bare(DataFlowGraphSource)
const chips = bare(FlowChipGroupsSource)

describe('栅格基准线 · 宽度只有一个来源', () => {
  it('组件不再各自限宽居中（否则超宽屏出现第二条右缘基准线）', () => {
    expect(table, '.ft__scroll 又自钉了 max-width').not.toMatch(/\.ft__scroll\s*\{[^}]*max-width/)
    expect(smc, '.smc 又自钉了 max-width').not.toMatch(/\.smc\s*\{[^}]*max-width/)
    expect(table, '又用 margin:auto 把表格单独居中了').not.toMatch(/\.ft__scroll\s*\{[^}]*margin:\s*0 auto/)
    expect(smc, '又用 margin:auto 把机制卡单独居中了').not.toMatch(/\.smc\s*\{[^}]*margin:\s*0 auto/)
  })

  it('机制卡在窄容器里也不顶穿（min-width: 0 是 grid 定的前提）', () => {
    expect(smc).toMatch(/\.smc\s*\{[^}]*min-width:\s*0/)
  })
})

describe('头部层级 · 一个搜索框', () => {
  it('页签行里不再有第二个搜索框', () => {
    expect(orch, '页头/页签行又出现了全局搜索框').not.toContain('orch-global-search')
    // 输入状态只留一份：索引还在（跨阶段命中用它），但搜索输入框只剩工具栏那一个
    expect(orch, '又冒出了第二个搜索输入状态').not.toContain('globalFieldQuery')
  })

  it('机制卡条目超过 3 条时折叠，卡头计数仍写全', () => {
    /* teaching 阶段有 5 个决策门：三张卡平铺后整块 302px 高，1000px 视口里吃掉三分之一。
       折叠后 227px，表头前提 32px。计数（「5 项」）始终是全量，不跟着折叠。 */
    expect(smc).toContain('VISIBLE_LIMIT = 3')
    expect(smc).toContain('visibleItems(layer)')
    expect(smc).toContain('还有 ${hiddenCount(layer)} 项')
    // 计数行仍是 layer.count（全量），没被切成 visibleItems 的长度
    expect(smc).toContain('{{ layer.count }} 项')
    // 切阶段要收起：上一个阶段的展开态不该被新阶段继承
    expect(smc).toMatch(/watch\(\(\) => props\.stage\?\.id/)
  })

  it('唯一搜索框同时承担本阶段筛选与跨阶段命中', () => {
    expect(board).toContain('sfb__search')
    expect(board).toContain('crossHits')
    expect(board).toContain('其它阶段也用到这些字段')
    // 跨阶段点击要把阶段带过去，否则只是换了个表格看同一批字段
    expect(board).toContain("emit('open-global-field'")
    expect(orch).toContain('onOpenGlobalField')
  })

  it('「查看编排文件」归页头 actions，不在数据工具栏里挤行', () => {
    expect(orch).toContain('orch-openfile')
    expect(orch).toContain('openOrchestrationFile')
    expect(board, '数据工具栏又挂回了编排文件入口').not.toContain('show-open-file')
    expect(board, '数据工具栏又挂回了编排文件按钮').not.toContain('查看编排文件')
  })

  it('统计读数靠右贴边，不再独占一行居中漂浮', () => {
    expect(board).toMatch(/\.sfb__count\s*\{[^}]*margin-left:\s*auto/)
    expect(board, '读数又回到 space-between 的中间位置了').not.toMatch(/\.sfb__bar\s*\{[^}]*justify-content:\s*space-between/)
  })
})

describe('分组表 · 行高与单元格复读', () => {
  it('产出方只渲染单行文本，不再逐条堆叠人话名 + 机器 id', () => {
    expect(table, '旧的逐条堆叠渲染又回来了').not.toContain('ft__producer-item')
    expect(table).toContain('ft__producer-name')
    // 只取真正写入的那个来源（skill 优先），转交关系交给「流向」列
    expect(table).toContain('function primaryProducer')
    expect(table).toContain("p.agentId.startsWith('skill:')")
  })

  it('被折叠的转交方退进 title，信息没丢', () => {
    expect(table).toContain('function producerTitle')
    expect(table).toContain('同一字段另有')
  })

  it('流向有跨阶段目标时只留最终去向，中间站（汇入出口）不冒充终点', () => {
    expect(table).toContain("row.flows.filter((f) => f.kind !== 'bridge')")
    // 条件必须挂在「有 stage 目标」上：链尾阶段 bridge 就是终点，不能被一起删掉
    expect(table).toMatch(/if \(row\.flows\.some\(\(f\) => f\.kind === 'stage'\)\)/)
  })

  it('单元格垂直居中：右半边单行格子不再在底部留一大片空白', () => {
    expect(table).toMatch(/\.ft__row td\s*\{[^}]*vertical-align:\s*middle/)
  })

  it('阶段内 Skill 的去向加前缀，不再把 agentId 裸串当中文标签', () => {
    // teaching 阶段实测出现过 `teaching-turn` / `profile-learning-predict` 这种纯机器码标签
    expect(table).toContain('阶段内 → ')
    expect(table).toMatch(/t\.kind === 'skill'\s*\?\s*`阶段内 → \$\{t\.label\}`/)
  })

  it('流向标签宽度受列约束：长标签折行、不压进标记列', () => {
    /* 实测 `阶段内 → teaching-peer-reinforcement` 253px，流向列 247px，溢出 16px
       直接盖在「标记」列上。nowrap 的单行文本溢出不会撑开父级也不会被裁，
       纯靠 nowrap 维持形状 = 长值必然越界。 */
    const to = table.slice(table.indexOf('.ft__to {'))
    expect(to).toMatch(/max-width:\s*100%/)
    expect(to).toMatch(/overflow-wrap:\s*anywhere/)
    expect(to, '又回到 nowrap 了：长标签会压进右邻列').not.toContain('white-space: nowrap')
  })

  it('只剩 bridge 的字段改说「本阶段基座」，不再说「汇入出口」', () => {
    /* 交给 <stage>-agent 的字段并没有离开本阶段，标成「汇入出口」是实话里的反话。
       实测 goal 阶段有 8 行属于这种（understanding.block_type_evidence 等）。 */
    expect(table).toContain("f.label = '本阶段基座'")
    // 且这个改写只在「没有跨阶段目标」的分支里——有 stage 目标时 bridge 应被删掉
    // （注释已被 bare() 剥掉，所以只能拿代码本身当锚点）
    const fn = table.slice(table.indexOf('row.flows.filter'))
    expect(fn).toMatch(/\}\s*else\s*\{[\s\S]{0,300}本阶段基座/)
  })

  it('产出方列让出宽度给字段主列（单行后不需要 18%）', () => {
    expect(table).toMatch(/\.ft__c-field\s*\{\s*width:\s*31%/)
    expect(table).toMatch(/\.ft__c-producer\s*\{\s*width:\s*15%/)
    // 列宽合计仍须严格 = 100，否则最后一列会被压成 0 宽
    const widths = [...table.matchAll(/\.ft__c-\w+\s*\{\s*width:\s*([\d.]+)%/g)].map((m) => Number(m[1]))
    expect(widths).toHaveLength(7)
    expect(widths.reduce((a, b) => a + b, 0)).toBe(100)
  })
})

describe('连线图 · 语义色层', () => {
  it('「触发/循环」走柔琥珀软标（10% 底 + 22% 边），不是中性灰也不是亮黄', () => {
    /* 2026-12-05 第四轮改判：上一轮我把它压成中性灰，条件胶囊与普通徽章长得一样，
       读者分不出「什么时候跑」。但也不能回到原来的亮琥珀实心胶囊。
       现在是 10–12% 透明底 + 22–24% 透明边 + 琥珀字：有语义、不刺眼。 */
    expect(graph).toMatch(/\.dfg-step__cond\s*\{[^}]*background:\s*var\(--mk-role-trigger-bg\)/)
    expect(graph).toMatch(/\.dfg-step__cond\s*\{[^}]*border:\s*1px solid var\(--mk-role-trigger-line\)/)
    // 暗色档跟着走同一支，不再一条中性一条琥珀
    const dark = graph.slice(graph.indexOf("html[data-theme='dark']"))
    expect(dark).toMatch(/\.dfg-step__cond\s*\{[^}]*var\(--mk-role-trigger-bg\)/)
    expect(dark, '暗色 cond 又回到实心琥珀底了').not.toMatch(/\.dfg-step__cond\s*\{\s*background:\s*var\(--mk-amber-bg\)/)
  })

  it('组级「累积」是柔琥珀机制标注，漂移才是更饱和的琥珀告警', () => {
    expect(chips).toMatch(/\.dfg-group__flag--accum\s*\{[^}]*var\(--mk-role-trigger-bg\)/)
    expect(chips).toMatch(/\.dfg-group__flag--drift\s*\{[^}]*color:\s*var\(--mk-amber\)/)
  })

  it('数据族色点恢复（族色是「这字段属于哪一族」的唯一视觉线索）', () => {
    /* 上一轮把 --hz 用 !important 压成 muted，连 6px 小圆点都涂灰了。
       现在族色回归，且只用在色点与连线两处。 */
    expect(graph, '族色又被压成中性了').not.toMatch(/\.dfg\s+:deep\(\.dfg-group\),\s*\n?\.dfg :deep\(\.dfg-chip\),[\s\S]{0,120}--hz:\s*var\(--mk-muted\)/)
    expect(graph).toContain('background: var(--hz, var(--mk-faint)) !important')
  })

  it('连线默认 35% 透明族色，悬停那条链路才给满 100%', () => {
    expect(graph).toContain('edgeFaded.value ? (quiet ? 0.28 : 0.35) : 0')
    expect(graph).toContain('const op = highlight ? 1 : dimmed ? 0.12 : baseOp')
    /* 2026-12-05 第四轮改正：上一版写的是
         `hue: quiet && !highlight ? 'var(--dfg-edge-quiet)' : e.hue`
       而 quiet = 源或目标是折叠分组 —— 默认视图 15 个组全折叠，于是**全部**连线
       都被换成浅灰，族色一条都出不来。现在线色恒为族色，退后只靠 opacity。 */
    expect(graph, '组级连线又被灰化了').not.toContain("quiet && !highlight ? 'var(--dfg-edge-quiet)'")
  })

  it('五阶段按角色归入三色，不是各给一支彩虹', () => {
    // 三个主干阶段同色（蓝），底座青绿，旁路紫
    expect(graph).toMatch(/--dfg-hue-goal:\s*var\(--mk-role-trunk\)/)
    expect(graph).toMatch(/--dfg-hue-path:\s*var\(--mk-role-trunk\)/)
    expect(graph).toMatch(/--dfg-hue-teaching:\s*var\(--mk-role-trunk\)/)
    expect(graph).toMatch(/--dfg-hue-profile:\s*var\(--mk-role-base\)/)
    expect(graph).toMatch(/--dfg-hue-simulation:\s*var\(--mk-role-bypass\)/)
  })

  it('出口闸口固定青绿（「硬规则 / 出口移交」这一类角色）', () => {
    expect(graph).toMatch(/\.dfg-gate--exit\s*\{[^}]*var\(--mk-role-base\)/)
    expect(graph).toMatch(/\.dfg-gate\s*\{[^}]*border:\s*1px dashed var\(--mk-role-base-line\)/)
  })

  it('孤立卡的低饱和描边：整块暗红卡不再冒充致命错误', () => {
    expect(graph, 'orphan 又用满饱和红边').not.toMatch(/\.dfg-step--bare\.is-orphan\s*\{\s*border-color:\s*color-mix\(in srgb, var\(--mk-red\)/)
    expect(graph).toMatch(/\.dfg-step--bare\.is-orphan\s*\{[^}]*color-mix\(in srgb, var\(--mk-amber\)/)
  })

  it('节点少的阶段不再挂一个永远 100% 的缩放按钮', () => {
    expect(graph).toContain('compactShell')
    expect(graph).toContain('v-if="!compactShell"')
    // 判据挂在步数上，不是阶段名硬编码
    expect(graph).toMatch(/compactShell = computed\(\(\) => \(flow\.value\?\.steps\.length \|\| 0\) <= 3\)/)
  })

  it('没有信息增量的通栏说明带已撤', () => {
    expect(graph, '「字段路由与流转」通栏又回来了').not.toContain('dfg-caption')
  })
})

describe('口径统一', () => {
  it('「条字段路由」与连线图的「N 字段」说明不同源，避免读者互相订正', () => {
    expect(board).toContain('「条字段路由」与连线图里的「N 字段」也不同源')
  })
})
