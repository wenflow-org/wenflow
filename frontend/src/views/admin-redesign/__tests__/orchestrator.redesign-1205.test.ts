/**
 * 引擎编排页重做（2026-12-05 用户走查 Request D）。
 *
 * 原病根五条，逐条钉在这里，防止回潮：
 * 1. 视觉原语脱离 Quiet UI（缩放画板 + 彩虹色块）→ 默认视图必须是分组表，不是自由画布；
 * 2. 人话与代码主次倒挂 → 列头与单元格先给业务名，机器标识退为次行小字；
 * 3. 用自由画布装高密度文本 → 表格才是默认档，连线图改为可切换；
 * 4. 满屏单字暗号 + 抽屉信息复读 → 单字标记翻成完整词；三层机制上提到页顶、抽屉不再复读；
 * 5. 同一概念三套数字 → 页面上写明各有各的统计方式。
 */
import { describe, expect, it } from 'vitest'
import OrchestratorSource from '../Orchestrator.vue?raw'
import StageFlowBoardSource from '../StageFlowBoard.vue?raw'
import StageFieldTableSource from '../StageFieldTable.vue?raw'
import StageMechanismCardsSource from '../StageMechanismCards.vue?raw'
import InspectorDrawerSource from '../OrchestratorInspectorDrawer.vue?raw'
import DataFlowGraphSource from '../DataFlowGraph.vue?raw'

describe('编排页重做 · 默认视图是分组表', () => {
  it('阶段页接入 StageFlowBoard，默认表格、连线图可切换', () => {
    expect(OrchestratorSource).toContain('<StageFlowBoard')
    expect(StageFlowBoardSource).toContain("type View = 'table' | 'graph'")
    expect(StageFlowBoardSource).toContain("return raw === 'graph' ? 'graph' : 'table'")
    // 偏好落 localStorage：选过连线图就记住
    expect(StageFlowBoardSource).toContain("const PREF_KEY = 'wf.orch.flowView'")
    expect(StageFlowBoardSource).toContain('<StageFieldTable')
  })

  it('视图切换有角色语义与键盘契约（roving tabindex + 方向键）', () => {
    expect(StageFlowBoardSource).toContain('role="tablist"')
    expect(StageFlowBoardSource).toContain(':tabindex="view === v.id ? 0 : -1"')
    expect(StageFlowBoardSource).toContain('@keydown="onViewKeydown"')
    expect(StageFlowBoardSource).toContain("e.key === 'ArrowRight'")
  })

  it('连线图不再是唯一形态：只在 graph 分支渲染', () => {
    expect(StageFlowBoardSource).toMatch(/<DataFlowGraph[\s\S]*?v-else/)
  })
})

describe('编排页重做 · 人话在前、代码在后', () => {
  it('字段表列头是中文业务名，机器标识不进列头', () => {
    /* 2026-12-05 收尾：删掉「数据族」列——表格已按族分组，组头写一次就够，
       逐行复读组名白白吃掉横向空间。 */
    for (const head of ['字段', '产出方', '必填性', '类型', '流向', '标记']) {
      expect(StageFieldTableSource).toContain(`>${head}</th>`)
    }
    expect(StageFieldTableSource).not.toContain('>数据族</th>')
    expect(StageFieldTableSource).not.toContain('>fieldId</th>')
    expect(StageFieldTableSource).not.toContain('>agentId</th>')
  })

  it('机器标识退为次行小字（.ft__id），不与人话名同级', () => {
    // 主名是按钮（表格视图里也要能打开字段详情），类名带 ft__name 前缀
    expect(StageFieldTableSource).toContain('class="ft__name ft__name--link"')
    expect(StageFieldTableSource).toContain('class="ft__id mono"')
    // 次行 id 的字号与色阶必须弱于主名
    expect(StageFieldTableSource).toMatch(/\.ft__id\s*\{[^}]*font-size:\s*var\(--mk-fs-micro\)/)
    expect(StageFieldTableSource).toMatch(/\.ft__id\s*\{[^}]*color:\s*var\(--mk-faint\)/)
  })

  it('必填性走后端词表单源，不在前端另写一份映射', () => {
    expect(StageFieldTableSource).toContain('props.promptRoleMeta.find')
    expect(StageFieldTableSource).not.toContain("hard-required:")
    expect(StageFieldTableSource).not.toContain("'必填'")
  })
})

describe('编排页重做 · 单字暗号翻成完整词', () => {
  it('数据族组头的标记写完整词，不再出单字', () => {
    expect(StageFieldTableSource).toContain("'有跨阶段移交'")
    expect(StageFieldTableSource).toContain("'含累积字段'")
    expect(StageFieldTableSource).toContain("'含内部字段'")
    expect(StageFieldTableSource).toContain("'有声明不一致'")
  })

  it('标记列用人话徽章，不再出「累 / 内 / 漂」单字', () => {
    expect(StageFieldTableSource).toContain('累积进学习者状态')
    expect(StageFieldTableSource).toContain('平台锁定')
    expect(StageFieldTableSource).toContain('声明不一致')
    expect(StageFieldTableSource).not.toContain('>累</span>')
    expect(StageFieldTableSource).not.toContain('>漂</span>')
  })
})

describe('编排页重做 · 三层机制上提到页顶，抽屉不复读', () => {
  it('阶段页顶部渲染三层机制卡', () => {
    expect(OrchestratorSource).toContain('<StageMechanismCards')
    expect(StageMechanismCardsSource).toContain("label: '主 LLM'")
    expect(StageMechanismCardsSource).toContain("label: '代码硬闸'")
    expect(StageMechanismCardsSource).toContain("label: '可选决策门'")
  })

  it('抽屉不再列三层协同清单（避免同一份清单在页顶与抽屉各出现一次）', () => {
    // 断言真实标题元素与容器类，不看注释（注释里提到旧名是为了交代去向）
    expect(InspectorDrawerSource).not.toContain('orch-drawer__sec-title">三层协同清单<')
    expect(InspectorDrawerSource).not.toContain('class="orch-layer-group"')
    expect(InspectorDrawerSource).not.toContain('orch-layer-group__head')
    // 抽屉只留页顶放不下的部分：决策门运行读数
    expect(InspectorDrawerSource).toContain('决策门运行读数')
  })
})

describe('编排页重做 · 字段详情抽屉业务链路置顶、代码定位收底', () => {
  it('跨阶段追踪与数据旅程在字段属性之前', () => {
    const trace = DataFlowGraphSource.indexOf('<h4>跨阶段追踪</h4>')
    const attrs = DataFlowGraphSource.indexOf('<h4>字段属性</h4>')
    // 代码定位是 <details> 折叠块的 summary，不是注释里那句说明
    const locator = DataFlowGraphSource.indexOf('<details class="dfg-locator">')
    expect(trace).toBeGreaterThan(-1)
    expect(attrs).toBeGreaterThan(trace)
    expect(locator).toBeGreaterThan(attrs)
  })

  it('代码定位是折叠块，默认收起，标题写明给谁用', () => {
    expect(DataFlowGraphSource).toContain('<details class="dfg-locator">')
    expect(DataFlowGraphSource).not.toContain('<details class="dfg-locator" open')
    expect(DataFlowGraphSource).toContain('改契约时用')
  })

  it('徽章只出中文，枚举名退进 title', () => {
    expect(DataFlowGraphSource).toContain(':title="`promptRole：${selected.role}`"')
    expect(DataFlowGraphSource).toContain(':title="`render：${selected.render}`"')
    // 不再写成「必填（hard-required）」这种中文后面跟一串机器码
    expect(DataFlowGraphSource).not.toContain('（{{ selected.role }}）')
  })
})

describe('编排页重做 · 三套数字各有各的统计方式', () => {
  it('流程工作台写明本页签的计数方式与另外两套不同源', () => {
    expect(StageFlowBoardSource).toContain('条字段路由行')
    expect(StageFlowBoardSource).toContain('名册 Skill 数不同源')
    expect(StageFlowBoardSource).toContain('第三套数')
  })

  it('三层机制卡头的提示也点明三处数字不可相加', () => {
    expect(StageMechanismCardsSource).toContain('三处数字不可直接相加')
  })
})

describe('编排页重做 · 页签命名统一', () => {
  it('「字段旅程」改名「字段流转」，且「字段路由」重复页签已并入', () => {
    expect(OrchestratorSource).toContain("{ id: 'journey', label: '字段流转' }")
    expect(OrchestratorSource).not.toContain("{ id: 'journey', label: '字段旅程' }")
    // 2026-12-05 收尾：两张表看同一批字段，合并成一张 + 可切换连线图
    expect(OrchestratorSource).not.toContain("{ id: 'routing', label: '字段路由' }")
    // 旧深链仍落字段流转（不留死链）
    expect(OrchestratorSource).toContain("const legacyJourneyTabs = ['routing', 'journey', 'topology', 'field-routings']")
  })

  it('每个阶段默认落字段流转（表格对任意步数都可读）', () => {
    expect(OrchestratorSource).toContain('function defaultSubPane(_id: string): OrchSubPane')
    expect(OrchestratorSource).not.toContain("id === 'path' || id === 'teaching' ? 'journey' : 'routing'")
  })
})

describe('编排页重做 · 分辨率档位', () => {
  it('宽幅不再由组件各自限宽（2026-12-05 第三轮改口径）', () => {
    /* 原先是「4K 下两块内容区有宽度上限」：.ft__scroll 与 .smc 各挂一份
       max-width: 2000px + margin: 0 auto。1205 实测发现这两份收窄点相同，但
       各自居中会在超宽屏制造出第二套右缘基准线，与页头/页签行错开。
       现在宽度完全交给页面容器：组件内不得再出现自钉的 max-width。 */
    expect(StageFieldTableSource, '表格又开始自钉宽度了').not.toMatch(/\.ft__scroll\s*\{[^}]*max-width/)
    expect(StageMechanismCardsSource, '机制卡又开始自钉宽度了').not.toMatch(/\.smc\s*\{[^}]*max-width/)
  })

  it('表格用 table-layout: fixed，colgroup 百分比才真正生效', () => {
    // 不设 fixed 时「标记」列声明 16% 却渲染成 325px，列宽全由内容决定
    expect(StageFieldTableSource).toContain('table-layout: fixed')
  })
})
