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
    expect(OrchestratorSource).toContain("const trunkStageIds = ['goal', 'path', 'teaching']")
    expect(OrchestratorSource).toContain('orch-node--start')
    expect(OrchestratorSource).toContain('orch-node--trunk')
    expect(OrchestratorSource).toContain('orch-node--base')
    expect(OrchestratorSource).toContain('学情与记忆底座')
    expect(OrchestratorSource).toContain('orch-node--bypass')
    expect(OrchestratorSource).toContain('仿真与评测')
  })

  it('不再把五阶段画成等距列目录（知识墙）', () => {
    expect(OrchestratorSource).not.toContain('orch-odg-colhead')
    expect(OrchestratorSource).not.toContain('orch-odg-node')
    expect(OrchestratorSource).not.toContain('v-for="(s, i) in stages"')
  })

  it('流程图画布与动态 SVG 有向连线（主干移交胶囊 + 闭环曲线）', () => {
    expect(OrchestratorSource).toContain('class="orch-canvas"')
    expect(OrchestratorSource).toContain('class="orch-svg"')
    expect(OrchestratorSource).toContain('computeFlowEdges')
    expect(OrchestratorSource).toContain('class="orch-edge-pill"')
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

  it('移交数据包：跨阶段移交按数据族聚合，计数同源', () => {
    expect(OrchestratorSource).toContain('function handoffFamilies')
    expect(OrchestratorSource).toContain('function handoffTotal')
    expect(OrchestratorSource).toContain('class="orch-edge-pill"')
    expect(OrchestratorSource).toContain('移交 {{ handoffTotal')
  })

  it('点击数据包进入上游阶段字段旅程并聚焦该数据族', () => {
    expect(OrchestratorSource).toContain('function openPacket')
    expect(OrchestratorSource).toContain('pane.value = \'journey\'')
    expect(OrchestratorSource).toContain(':focus-family="pendingFocusFamily"')
    expect(DataFlowGraphSource).toContain('focusFamily')
  })

  it('悬停聚光灯：直接收发对象满亮，其余降到 0.35', () => {
    expect(OrchestratorSource).toContain('TOPO_HOT')
    expect(OrchestratorSource).toContain('is-focus')
    expect(OrchestratorSource).toMatch(
      /\.orch-diagram\.is-focus \.orch-node:not\(\.is-hot\),[\s\S]*?opacity:\s*0\.35/
    )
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