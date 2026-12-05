/**
 * 字段流转总览：真实拓扑（2026-12-02 用户「套了画布壳的静态清单」走查）。
 *
 * 锁定四件事：
 * 1. 主干 goal → path → teaching；profile 是共享状态层，simulation 是外围驱动层；
 * 2. 五列均分目录墙（阶段头 + Skill 节点平铺）不再回潮；
 * 3. 边上的数据包按上游数据族聚合，点击进入该阶段字段旅程并聚焦该族；
 * 4. 悬停只点亮直接收发对象，其余降到 20%。
 */
import { describe, expect, it } from 'vitest'
import OrchestratorSource from '../Orchestrator.vue?raw'
import DataFlowGraphSource from '../DataFlowGraph.vue?raw'
import FlowChipGroupsSource from '../FlowChipGroups.vue?raw'
import StageFlowBoardSource from '../StageFlowBoard.vue?raw'

describe('字段流转总览拓扑', () => {
  it('主干三阶段 + 学情与记忆底座 + 仿真与评测旁路', () => {
    /* 2026-12-05 第八轮：横向流程图推倒重来（用户走查「套了画布壳的静态清单」）。
       旧结构把 7 块并排塞一行，宽屏下仿真被挤成竖条、底座撑成右半全空巨框；
       现在是「左区纵向主干 + 右区常驻检查器」，节点仍是同一批真实阶段，只是排法变了。
       语义随之改名：profile → 学情与记忆底座（它是所有阶段的共享输入，不是第四个阶段），
       simulation → 仿真与评测（它是旁路驱动，不在主链上）。 */
    expect(OrchestratorSource).toContain("const trunkStageIds = ['goal', 'path', 'teaching']")
    expect(OrchestratorSource).toContain('orch-node--trunk')
    expect(OrchestratorSource).toContain('orch-node--base')
    expect(OrchestratorSource).toContain('学情与记忆底座')
    expect(OrchestratorSource).toContain('orch-node--sim')
    expect(OrchestratorSource).toContain('仿真与评测')
  })

  it('不再把五阶段画成等距列目录（知识墙）', () => {
    expect(OrchestratorSource).not.toContain('orch-odg-colhead')
    expect(OrchestratorSource).not.toContain('orch-odg-node')
    expect(OrchestratorSource).not.toContain('v-for="(s, i) in stages"')
  })

  it('工作台两栏（架构 + 常驻检查器），左区三列栅格不再按内容缩', () => {
    /* 2026-12-05 第八轮：整页从「一张居中画布」改成「左架构 / 右检查器」两栏工作台。
       原断言锁的是 .orch-topo 的宽度上限与居中——那个容器整个没了。
       现在两条约束等价：① 工作台两栏等高吃满剩余高度（消灭下半屏死黑）；
       ② 左区三列 = 主干 / 齿轮列(88px) / 协同块，行由栅格显式声明，
       所以「仿真与 01 同高」「底座跨 02~03」是栅格保证的，不是 padding 凑的。 */
    expect(OrchestratorSource).toMatch(/\.orch-workbench\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1\.8fr\)\s*minmax\(360px,\s*1fr\)/)
    expect(OrchestratorSource).toMatch(/\.orch-arch__grid\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)\s*88px\s*minmax\(0,\s*320px\)/)
    // 行轨显式声明六行：entry / 01 / 通道 / 02 / 通道 / 03
    expect(OrchestratorSource).toMatch(/\.orch-arch__grid\s*\{[^}]*grid-template-rows:\s*auto auto auto auto auto auto/)
    // 起点横跨三列
    expect(OrchestratorSource).toContain('grid-column: 1 / -1')
  })

  it('编排文件入口明确只读（查看 + 复制路径，不在本页编辑）', () => {
    /* 2026-12-05 收尾第 3 轮：入口又从工作台工具栏上移到页头 actions——
       它跟「怎么看数据」无关，是页面级的只读入口；原始资料只在阶段页有意义。
       断言跟着入口走：类名 + 只读文案 + 「不在本页编辑」。 */
    expect(OrchestratorSource).toContain('class="mk-btn mk-btn--sm orch-openfile"')
    expect(OrchestratorSource).toContain('查看编排文件')
    expect(OrchestratorSource).toContain('弹窗内可复制路径')
    expect(OrchestratorSource).not.toContain('编辑文件')
  })

  it('移交通道：跨阶段移交按数据族聚合，计数与检查器同源', () => {
    /* 2026-12-05 第八轮：旧「边上的数据包」（orch-packet / edgePackets / handoffByFamily）
       随横向画布一起退役，换成两条移交通道行。这里锁的是**口径单点**：
       行上的族计数、检查器里的移交总数、按族清单三处都走 handoffFamilies()，
       不可能再出现 39 / 29 并存（用户在走查里抓到的那处打架）。
       注意与卡片上「本阶段产出」的区别：那是全部产出，这里是真正跨阶段移交的部分，
       所以行文案必须带「移交」二字限定。 */
    expect(OrchestratorSource).toContain('function handoffFamilies')
    expect(OrchestratorSource).toContain('function handoffTotal')
    expect(OrchestratorSource).toContain('class="orch-channel"')
    expect(OrchestratorSource).toContain('移交 · ')
    // 卡片上的产出数与通道上的移交数必须用词分开，否则读成同一组数自相矛盾
    expect(OrchestratorSource).toContain('本阶段全部产出')
    expect(OrchestratorSource).toContain('真正跨阶段移交')
  })

  it('点击数据包进入上游阶段字段旅程并聚焦该数据族', () => {
    expect(OrchestratorSource).toContain('function openPacket')
    expect(OrchestratorSource).toContain('pane.value = \'journey\'')
    expect(OrchestratorSource).toContain(':focus-family="pendingFocusFamily"')
    expect(DataFlowGraphSource).toContain('focusFamily')
  })

  it('悬停聚光灯：直接收发对象满亮，其余压到 0.3', () => {
    /* 2026-12-05 第八轮：聚光灯从「SVG 连线透明度」改成「DOM 节点/通道透明度」。
       旧断言锁 .orch-topo.is-focus .orch-link:not(.is-hot)（那条 SVG 线没了）。
       新结构下挂在工作台上：.orch-workbench.is-focus 时非 is-hot 的节点与通道降透明，
       节点/通道是 DOM 元素，所以用 opacity 而不是 stroke-opacity。
       0.2 → 0.3：新归档里卡片有底色与描边，0.2 会把未选中卡压成近乎不可见。 */
    expect(OrchestratorSource).toContain('TOPO_HOT')
    expect(OrchestratorSource).toContain('is-focus')
    expect(OrchestratorSource).toMatch(
      /\.orch-workbench\.is-focus \.orch-node:not\(\.is-hot\),[\s\S]*?opacity:\s*0\.3/
    )
    // 悬停键仍是同一套（node 与 edge:from-to），与检查器选中态共用命名
    expect(OrchestratorSource).toContain("'edge:goal-path'")
    expect(OrchestratorSource).toContain("'edge:path-teaching'")
  })

  it('单阶段视图的连线图仍可缩放/平移（拓扑放不下时横向滚动）', () => {
    /* 2026-12-05 第八轮：总览拓扑改成栅格布局后不再需要缩放（orch-odg-scroll /
       odgCanvasStyle 随横向画布退役）。缩放能力下沉到单阶段视图的「连线图」——
       那里才可能画不下：StageFlowBoard 的两个视图之一渲染 DataFlowGraph。 */
    expect(StageFlowBoardSource).toContain('DataFlowGraph')
    expect(DataFlowGraphSource).toMatch(/\.dfg-edges\s*\{[^}]*max-width:\s*none/)
    // 总览侧不再有旧画布滚动容器
    expect(OrchestratorSource).not.toContain('orch-odg-scroll')
  })

  it('治理页签撤除：漂移并回健康中心，本页只留「异常才亮」的页头哨兵', () => {
    expect(OrchestratorSource).not.toContain('orch-tab-governance')
    expect(OrchestratorSource).not.toContain('DriftAuditPanel')
    expect(OrchestratorSource).not.toContain('最近变更')
    // 2026-12-05 页头统一：份数/条数读数从动作区挪到页头副文（事实归 sub，
    // 动作区只放能点的东西）；异常态仍是琥珀胶囊 → 健康中心对应检查项
    expect(OrchestratorSource).toContain(':sub="defsNote"')
    expect(OrchestratorSource).not.toContain('orch-head-meta')
    expect(OrchestratorSource).toContain('orch-drift-pill')
    expect(OrchestratorSource).toContain('loadDrift')
    expect(OrchestratorSource).toContain("path: '/admin/health-center'")
    expect(OrchestratorSource).toContain("check: hasContract ? 'field-routing-contract' : 'field-routing'")
  })

  it('漂移字段在画布上直接标出（芯片/分组琥珀「漂」）', () => {
    /* 2026-12-05 走查 Request D：单阶段视图外面套了一层 StageFlowBoard（默认分组表 +
       可切换连线图），driftFieldIds 由它继续透传给画布。断言改看整条透传链。 */
    expect(OrchestratorSource).toContain(':drift-field-ids="new Set(driftFieldIds)"')
    expect(StageFlowBoardSource).toContain(':drift-fields="[...driftFieldIds]"')
    expect(DataFlowGraphSource).toContain('driftFieldSet')
    expect(DataFlowGraphSource).toContain('声明不一致')
    expect(FlowChipGroupsSource).toContain('dfg-chip__flag--drift')
    expect(FlowChipGroupsSource).toContain('groupHasDrift')
    expect(FlowChipGroupsSource).toContain("'has-drift': groupHasDrift(g)")
  })
})