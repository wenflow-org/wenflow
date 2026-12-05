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
  it('主干三 Agent + profile 共享状态层 + simulation 外围驱动层', () => {
    expect(OrchestratorSource).toContain('orch-topo__trunk')
    expect(OrchestratorSource).toContain("const trunkStageIds = ['goal', 'path', 'teaching']")
    expect(OrchestratorSource).toContain('orch-agent--profile')
    expect(OrchestratorSource).toContain('共享状态层')
    expect(OrchestratorSource).toContain('orch-agent--sim')
    expect(OrchestratorSource).toContain('外围驱动层')
    expect(OrchestratorSource).toContain('orch-shared-rail')
  })

  it('不再把五阶段画成等距列目录（知识墙）', () => {
    expect(OrchestratorSource).not.toContain('orch-odg-colhead')
    expect(OrchestratorSource).not.toContain('orch-odg-node')
    expect(OrchestratorSource).not.toContain('v-for="(s, i) in stages"')
  })

  it('画布居中撑开，simulation 收进右侧独立虚线栏（2026-12-02 用户走查）', () => {
    // 拓扑不再按内容宽缩在左上角：宽度吃满 + 宽屏上限居中（4K 不再只占 45%）
    expect(OrchestratorSource).toMatch(/\.orch-topo\s*\{[^}]*width:\s*100%/)
    expect(OrchestratorSource).toMatch(/\.orch-topo\s*\{[^}]*max-width:\s*clamp\(1480px,\s*78%,\s*2400px\)/)
    expect(OrchestratorSource).toMatch(/\.orch-topo\s*\{[^}]*margin:\s*0 auto/)
    // simulation 独占右栏、纵向贯穿主干与共享层，不再吊在右下角
    expect(OrchestratorSource).toContain('grid-template-columns: minmax(0, 1fr) 300px')
    expect(OrchestratorSource).toContain('grid-column: 2; grid-row: 1 / span 2')
  })

  it('编排文件入口明确只读（查看 + 复制路径，不在本页编辑）', () => {
    /* 2026-12-05 第二轮：入口从那条只剩一项的二级页签栏搬到工作台工具栏，
       文案与 title 跟着走（StageFlowBoard）。 */
    expect(OrchestratorSource).toContain('show-open-file')
    expect(StageFlowBoardSource).toContain('查看编排文件')
    expect(StageFlowBoardSource).toContain('弹窗内可复制路径')
    expect(OrchestratorSource).not.toContain('编辑文件')
  })

  it('边上的数据包：上游数据族计数 + 实际移交数', () => {
    expect(OrchestratorSource).toContain('function edgePackets')
    expect(OrchestratorSource).toContain('handoffByFamily')
    expect(OrchestratorSource).toContain('class="orch-packet"')
    expect(OrchestratorSource).toContain('共产出')
  })

  it('点击数据包进入上游阶段字段旅程并聚焦该数据族', () => {
    expect(OrchestratorSource).toContain('function openPacket')
    expect(OrchestratorSource).toContain('pane.value = \'journey\'')
    expect(OrchestratorSource).toContain(':focus-family="pendingFocusFamily"')
    expect(DataFlowGraphSource).toContain('focusFamily')
  })

  it('悬停聚光灯：直接收发对象满亮，其余 20%', () => {
    expect(OrchestratorSource).toContain('TOPO_HOT')
    expect(OrchestratorSource).toContain('.orch-topo.is-focus .orch-link:not(.is-hot)')
    expect(OrchestratorSource).toContain('opacity: 0.2;')
  })

  it('缩放/平移画布仍保留（拓扑放不下时横向滚动）', () => {
    expect(OrchestratorSource).toContain('orch-odg-scroll')
    expect(OrchestratorSource).toContain('odgCanvasStyle')
    expect(DataFlowGraphSource).toMatch(/\.dfg-edges\s*\{[^}]*max-width:\s*none/)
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