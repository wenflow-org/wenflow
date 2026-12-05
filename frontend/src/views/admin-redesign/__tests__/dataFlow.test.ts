/**
 * 数据流水线模型单测：用运行时抓取的真实字段路由矩阵驱动，
 * 验证「入口 / 出口 / 步骤 / 内部边」推导与编排文件语义一致（File-as-Truth 投影）。
 */
import { describe, expect, it } from 'vitest'
import { buildFieldLineage, buildStageFlow, driftFieldIdsOf, familyOf, familyHue, groupChips } from '../dataFlow'
import { fixtureDetails } from './fixture-details'
// ?raw 读源码：缩放接线断言（视口/内容层分工、量测坐标基准）对源文本做白盒校验
import DataFlowGraphSource from '../DataFlowGraph.vue?raw'
import FlowChipGroupsSource from '../FlowChipGroups.vue?raw'
import FieldLineageBarSource from '../FieldLineageBar.vue?raw'

const detailsById = fixtureDetails as Record<string, unknown>
const stageNames = { goal: 'Goal 阶段', path: 'Path 阶段', teaching: '教学阶段' }

const flowOf = (s: string) =>
  buildStageFlow(
    s,
    (detailsById as any)[s],
    detailsById as any,
    s === 'path'
      ? [
          { step: 1, agentId: 'PathCoordinator.buildFramedNormalizedInput', role: 'input-framing', summary: '输入定帧：把 goal 的理解结果整理成 path-planning 的输入，不调模型', condition: 'when goal handoff received', resolved: { displayName: 'PathCoordinator.buildFramedNormalizedInput', kind: 'service' } },
          { step: 2, agentId: 'skill:path-planning', role: 'cognitive-core-and-milestones', resolved: { displayName: '路径规划 Skill', kind: 'skill' } },
          { step: 3, agentId: 'skill:path-task-design', role: 'stage-task-expansion', loopOver: 'milestones', resolved: { displayName: '阶段设计 Skill', kind: 'skill' } },
        ]
      : [],
    stageNames,
  )

describe('familyOf / familyHue', () => {
  it('取 fieldId 首段为数据族，无点号整体为族', () => {
    expect(familyOf('cognitiveCore.cognitiveDomain')).toBe('cognitiveCore')
    expect(familyOf('personaSeed')).toBe('personaSeed')
  })
  it('同一数据族颜色稳定', () => {
    expect(familyHue('cognitiveCore')).toBe(familyHue('cognitiveCore'))
    expect(familyHue('milestones')).toBe(familyHue('milestones'))
  })
})

describe('groupChips（画布默认分组）', () => {
  it('按数据族聚合、计数守恒、按字段数降序', () => {
    const f = flowOf('path')
    const chips = [...f.entry, ...f.steps.flatMap((s) => [...s.inputs, ...s.outputs]), ...f.exit]
    const groups = groupChips(chips)
    expect(groups.reduce((n, g) => n + g.count, 0)).toBe(chips.length)
    expect(groups.map((g) => g.family)).toEqual([...new Set(groups.map((g) => g.family))])
    expect(groups.length).toBeLessThanOrEqual(chips.length)
    for (let i = 1; i < groups.length; i++) expect(groups[i - 1].count).toBeGreaterThanOrEqual(groups[i].count)
  })
  it('组内标记：有移交 / 累积 / 内部字段都要透出到组头', () => {
    const goalGroups = groupChips(flowOf('goal').exit)
    expect(goalGroups.some((g) => g.hasHandoff)).toBe(true)
    const teaching = flowOf('teaching')
    const teachingGroups = groupChips([
      ...teaching.entry,
      ...teaching.steps.flatMap((s) => [...s.inputs, ...s.outputs]),
      ...teaching.exit,
    ])
    expect(teachingGroups.some((g) => g.hasAccumulate || g.hasInternal)).toBe(true)
  })
  it('画布不再平铺叶子字段：默认走分组组件，芯片内重复路由文字已移除', () => {
    expect(DataFlowGraphSource).toContain('<FlowChipGroups')
    expect(DataFlowGraphSource).not.toContain('dfg-chip__to')
    expect(FlowChipGroupsSource).toContain('groupChips(props.chips)')
    expect(FlowChipGroupsSource).toContain('data-group-key')
  })
})

describe('goal 阶段（链首：无入口，出口 24 字段 → path）', () => {
  const f = flowOf('goal')
  it('fieldCount 与真实定义一致（31）', () => {
    expect(f.fieldCount).toBe(31)
  })
  it('无上游入口；出口字段全部交接给 path', () => {
    expect(f.entry).toHaveLength(0)
    expect(f.exit.length).toBeGreaterThan(0)
    expect(f.exit.every((c) => c.handoffTargets.includes('path'))).toBe(true)
  })
  it('步骤含 goal-conversation（编排定义步骤）', () => {
    const skill = f.steps.find((s) => s.agentId === 'skill:goal-conversation')
    expect(skill).toBeTruthy()
  })
})

describe('path 阶段（入口 24 字段；闸口分发 normalizedInput；内部边 path-planning→path-task-design）', () => {
  const f = flowOf('path')
  it('入口 = goal 阶段交接字段（无过滤）', () => {
    expect(f.entry.length).toBeGreaterThan(0)
    expect(f.entryFrom?.stageId).toBe('goal')
  })
  it('桥接闸口步骤包含分发字段（normalizedInput.* → skills），不含跨阶段出口字段', () => {
    const gate = f.steps.find((s) => s.kind === 'bridge-entry')
    expect(gate).toBeTruthy()
    expect(gate!.outputs.some((c) => c.family === 'normalizedInput')).toBe(true)
    // 闸口分发字段的去向标签 = 内部 skill
    const dist = gate!.outputs.find((c) => c.family === 'normalizedInput')!
    expect(dist.toTags.some((t) => t.kind === 'skill')).toBe(true)
    // 跨阶段字段（milestones.goal → teaching）不属于闸口分发，进出口卡
    expect(gate!.outputs.some((c) => c.fieldId === 'milestones.goal')).toBe(false)
    expect(f.exit.some((c) => c.fieldId === 'milestones.goal')).toBe(true)
  })
  it('步骤顺序 = defSteps：闸口 → path-planning → path-task-design', () => {
    const order = f.steps.map((s) => s.agentId)
    expect(order.indexOf('path-agent')).toBeGreaterThanOrEqual(0)
    expect(order.indexOf('skill:path-planning')).toBeGreaterThan(order.indexOf('path-agent'))
    expect(order.indexOf('skill:path-task-design')).toBeGreaterThan(order.indexOf('skill:path-planning'))
  })
  it('path-planning 产出 cognitiveCore.* 且其 handoff 指向 path-task-design → 内部边', () => {
    const pp = f.steps.find((s) => s.agentId === 'skill:path-planning')!
    expect(pp.outputs.some((c) => c.fieldId === 'cognitiveCore.cognitiveDomain')).toBe(true)
    const internal = f.edges.filter((e) => e.kind === 'internal')
    expect(internal.length).toBeGreaterThan(0)
    // 每条内部边都带目标卡：同一字段流向多个 Skill 时各自保留一条（组级连线据此连到多张卡）
    expect(internal.every((e) => !!e.toAgent)).toBe(true)
    expect(internal.some((e) => e.id.includes('@'))).toBe(true)
  })
  it('path-task-design 的输入包含 path-planning 移交字段（里程碑/认知核心）', () => {
    const sd = f.steps.find((s) => s.agentId === 'skill:path-task-design')!
    expect(sd.inputs.some((c) => c.fieldId === 'milestones.goal')).toBe(true)
    expect(sd.inputs.some((c) => c.fieldId === 'cognitiveCore.cognitiveDomain')).toBe(true)
  })
  it('出口 = 桥接 agent 交接 teaching 的字段（milestones/path/subtasks）', () => {
    expect(f.exitTo?.stageId).toBe('teaching')
    const ids = f.exit.map((c) => c.fieldId)
    expect(ids).toContain('milestones.goal')
    expect(ids).toContain('path.name')
    expect(ids).toContain('subtasks.acceptanceCriteria')
  })
  it('服务步骤如实标注（代码服务，无字段契约）', () => {
    const svc = f.steps.find((s) => s.agentId === 'PathCoordinator.buildFramedNormalizedInput')
    expect(svc).toBeTruthy()
    expect(svc!.kind).toBe('service')
    expect(svc!.outputs).toHaveLength(0)
  })
  /* 2026-11-10 用户「这个筛选转接节点怎么体现归一化」：卡头只放得下 input-framing 这类
     机器角色，说不清这一步做了什么。后端定义里的 summary 原样透传到步骤，由卡片渲染成人话。 */
  it('代码服务的 summary 透传到步骤，卡上不再直出机器角色', () => {
    const svc = f.steps.find((s) => s.agentId === 'PathCoordinator.buildFramedNormalizedInput')!
    expect(svc.summary).toContain('输入定帧')
    // 卡片：有 summary 时角色名退到 title，不再占卡头一行
    expect(DataFlowGraphSource).toContain('v-if="step.summary" class="dfg-step__summary"')
    expect(DataFlowGraphSource).toContain('v-if="step.role && !step.summary"')
  })
  /* 2026-11-10 用户「箭头几乎不可见，而且位置对不上」：
     静态连线原为 0.22 透明度 / 1.2px，浅色底上几乎断成虚影；跨列箭头锚在卡片左边界，
     离字段还有 20–30px 内边距，看着像没连上。两处都钉住，别再退回去。
     2026-12-05 第四轮：默认透明度定为 35%（族色藏在半透明后，一束同族仍能看出来），
     悬停那条链路才提到 100%。下限不变——不许再降到 0.22 那种「虚影」。 */
  it('跨列箭头落在目标字段左缘；静态连线足够可见', () => {
    expect(DataFlowGraphSource).toContain('const x2 = dstAnchorLeft ? dstChip.left - 3 : dstCard.right')
    expect(DataFlowGraphSource).toContain('edgeFaded.value ? (quiet ? 0.28 : 0.35) : 0')
    expect(DataFlowGraphSource).toContain('e.highlight ? 2.4 : e.quiet ? 1.2 : 1.6')
    // 悬停/聚焦那条链路必须给满（否则「35% 默认」会连高亮一起压暗）
    expect(DataFlowGraphSource).toContain('const op = highlight ? 1 : dimmed ? 0.12 : baseOp')
  })
  /* 2026-11-10 用户「4k显示器缩放，这根线的位置就不对」：
     ① 量测原点改为连线层自身矩形（内边距/缩放/设备像素比下内容层边框盒不再等同绘制面）；
     ② 内容层也进 ResizeObserver（卡片增高、字体晚加载都会移动字段，只盯视口会停在旧位置）；
     ③ 纵向跨度大的跨列边走正交折线，不再用近乎竖直的贝塞尔从卡片上下方斜插回来。 */
  it('连线坐标以绘制面为原点、跟随内容层变化；长跨列边走折线', () => {
    expect(DataFlowGraphSource).toContain("root.querySelector<SVGSVGElement>('.dfg-edges')")
    expect(DataFlowGraphSource).toContain('if (pipeRef.value) resizeObserver.observe(pipeRef.value)')
    expect(DataFlowGraphSource).toContain('spanY > 260')
  })
  /* 2026-11-10 用户「未解析是怎么回事」：代码服务（确定性实现、无 LLM 步骤）本就不进
     Agent 名册，后端 resolveStepAgent 会置 unresolved——但那是设计如此，不是故障。
     健康中心「步骤解析」检查项也排除 service；旅程卡上挂「未解析」会被读成服务坏了。 */
  it('代码服务步骤不挂「未解析」；真查不到的 Agent 才标注', () => {
    const withFlags = buildStageFlow(
      'path',
      (detailsById as any).path,
      detailsById as any,
      [
        { step: 1, agentId: 'PathCoordinator.buildFramedNormalizedInput', resolved: { displayName: 'input-framing', kind: 'service', unresolved: true } },
        { step: 2, agentId: 'skill:path-planning', resolved: { displayName: '路径规划', kind: 'skill', unresolved: true } },
      ],
      stageNames,
    )
    expect(withFlags.steps.find((x) => x.kind === 'service')!.unresolved).toBe(false)
    expect(withFlags.steps.find((x) => x.agentId === 'skill:path-planning')!.unresolved).toBe(true)
  })
  it('orphan 步骤：已注册 agent 但无字段契约（0 routing 行 + 不在 defSteps）→ kind=orphan', () => {
    if (f.steps.some((s) => s.agentId === 'skill:path-kc-mapping')) {
      const o = f.steps.find((s) => s.agentId === 'skill:path-kc-mapping')!
      expect(o.kind).toBe('orphan')
      expect(o.outputs).toHaveLength(0)
      expect(o.inputs).toHaveLength(0)
    } else {
      // fixture 无 orphan 时：确认 model 类型可表达且普通 skill 不受影响
      const pp = f.steps.find((s) => s.agentId === 'skill:path-planning')!
      expect(pp.kind).toBe('skill')
      expect(pp.outputs.length).toBeGreaterThan(0)
    }
  })
})

describe('teaching 阶段（入口 path 交接；teaching-turn 输入来自闸口分发；内部边 teaching-turn→teaching-peer-reinforcement）', () => {
  const f = flowOf('teaching')
  it('入口来自 path 阶段', () => {
    expect(f.entryFrom?.stageId).toBe('path')
    expect(f.entry.length).toBeGreaterThan(0)
  })
  it('teaching-turn 输入含闸口分发的 classroomContext（内部）', () => {
    const tt = f.steps.find((s) => s.agentId === 'skill:teaching-turn')!
    expect(tt.inputs.some((c) => c.fieldId === 'classroomContext')).toBe(true)
    // 闸口同样不混入 analysis.*（这些字段走 teaching-agent → profile 出口）
    const gate = f.steps.find((s) => s.kind === 'bridge-entry')!
    expect(gate.outputs.some((c) => c.fieldId === 'analysis.confusionPoints')).toBe(false)
  })
  it('control.shouldTriggerPeer → teaching-peer-reinforcement 内部边', () => {
    const pr = f.steps.find((s) => s.agentId === 'skill:teaching-peer-reinforcement')
    expect(pr).toBeTruthy()
    expect(
      f.edges.some((e) => e.kind === 'internal' && e.fieldId === 'control.shouldTriggerPeer'),
    ).toBe(true)
  })
})

describe('数据族', () => {
  it('数据族清单按字段数降序', () => {
    const fams = flowOf('path').families
    expect(fams.length).toBeGreaterThan(0)
    for (let i = 1; i < fams.length; i++) {
      expect(fams[i - 1].count).toBeGreaterThanOrEqual(fams[i].count)
    }
  })
})

/** 类型导出冒烟：StageFlow 可由模型产出 */
it('类型导出', () => {
  const f: import('../dataFlow').StageFlow = flowOf('path')
  expect(f.stageId).toBe('path')
})

describe('字段旅程画布缩放接线（2026-10-13 用户：这里也要支持缩放）', () => {
  it('视口与内容层分开：zoom 在内容层、滚动在视口；宽度由 JS 给基准宽 px', () => {
    // 两者必须分开：直接 zoom 滚动容器会让视口跟着内容一起放大，永远没有可平移的余量
    expect(DataFlowGraphSource).toContain('ref="viewRef"')
    expect(DataFlowGraphSource).toContain('class="dfg-view"')
    expect(DataFlowGraphSource).toContain(':style="dfgZoomStyle"')
    expect(DataFlowGraphSource).toContain('zoom: String(dfgZoom.value)')
    expect(DataFlowGraphSource).toContain('width: dfgBaseW.value ?')
    // 视口宽必须显式给满 + 滚动条槽位常驻：margin:0 auto 会让交叉轴失去 stretch，
    // 宽度跟内容缩；滚动条出现/消失会让「基准宽 = clientWidth」抖
    expect(DataFlowGraphSource).toContain('scrollbar-gutter: stable')
    expect(DataFlowGraphSource).toContain('width: 100%;')
  })

  it('内容横向居中、纵向贴顶：视口 flex + 内容层 margin:0 auto', () => {
    // 分组折叠后画布变矮，margin:auto 会把整块内容悬在视口正中、上下各留一大片空白；
    // 横向仍居中，纵向从工具条下沿开始（2026-12-02）
    expect(DataFlowGraphSource).toContain('display: flex;')
    expect(DataFlowGraphSource).toContain('margin: 0 auto;')
    // flex 子项默认 flex-shrink:1 会为塞进视口而压缩内容层 → 放大压不出滚动条，必须 flex:none
    expect(DataFlowGraphSource).toContain('flex: none;')
  })

  it('滚轮直缩 + 拖动平移；量测基准与 SVG 同在层自有坐标（÷zoom，且不再加滚动量）', () => {
    expect(DataFlowGraphSource).toContain('@wheel.prevent="onDfgWheelZoom"')
    expect(DataFlowGraphSource).not.toContain('DFG_ZOOM_STEP')
    expect(DataFlowGraphSource).toContain('@pointerdown="onDfgPointerDown"')
    expect(DataFlowGraphSource).toContain('@click.capture="onDfgClickCapture"')
    expect(DataFlowGraphSource).toContain('DFG_ZOOM_WHEEL_K')
    /* 层自有坐标：尺寸与 rect 差值都 ÷zoom（层随滚动移动，差值已含滚动量，再加一次就是双计）。
       2026-11-10：起见原点就是**连线层自身**的矩形（viewBox + 100% 铺满内边距盒），
       内容层边框盒在缩放 / 内边距 / 设备像素比下不等于绘制面（4K + Windows 缩放会整体错位）。 */
    expect(DataFlowGraphSource).toContain('pipeW.value = sr.width / z')
    expect(DataFlowGraphSource).toContain('(r.left - sr.left) / z')
    expect(DataFlowGraphSource).not.toContain('view.scrollLeft / z')
    // 布局未落地前量到的是中间态：等到层自有宽 === 基准宽再画
    // 2026-11-25：基准宽是逻辑 px，rect 还含页面 zoom（.ac 1.15/1.3），判据要把两层一起除掉
    expect(DataFlowGraphSource).toContain('Math.abs(rr.width / (z * pageZoom) - dfgBaseW.value) > 1')
  })

  it('滚轮锚点与拖动位移把视觉 px 折回逻辑 px（页面 zoom 不再让拖动过冲）', () => {
    expect(DataFlowGraphSource).toContain('(e.clientX - r0.left) / pageZoom')
    expect(DataFlowGraphSource).toContain('(e.clientX - r1.left) / pageZoom')
    expect(DataFlowGraphSource).toContain('/ dfgPanStart.zoom')
  })

  it('对端跳转收在入口/出口卡题上：卡题即「切到对端阶段」，与卡本身同色调', () => {
    // 2026-10-13 删掉顶部「配合头」概览条——它与这两张卡是同一条事实的复读；
    // 唯一不能丢的能力=切到对端，收进卡题（.dfg-gate__src 按钮）。
    expect(DataFlowGraphSource).toContain('class="dfg-gate__src"')
    expect(DataFlowGraphSource).toContain('@click="switchStage(flow.entryFrom!.stageId)"')
    expect(DataFlowGraphSource).toContain('@click="switchStage(flow.exitTo.stageId)"')
    // 对端是谁：title 里带 stageName + `<stageId>-agent`
    expect(DataFlowGraphSource).toContain('${flow.entryFrom?.stageId}-agent')
    expect(DataFlowGraphSource).toContain('${flow.exitTo?.stageId}-agent')
    // 同色调配对：卡身 --hz = 对端阶段色（与对面那张卡同源）；链尾出口沿用本阶段色
    expect(DataFlowGraphSource).toContain("'--hz': toneOf(flow.entryFrom?.stageId || '').hue")
    expect(DataFlowGraphSource).toContain("'--hz': toneOf(flow.exitTo?.stageId || flow.stageId).hue")
    // 顶部概览条整套（模板 + 样式 + 暗色档 border 覆盖）彻底退役
    expect(DataFlowGraphSource).not.toContain('dfg-journey')
  })

  it('三段并列（上游 | 本阶段 | 下游）：列容器 + 连线按列自适配 + 容器查询折档', () => {
    // 三列：上下游两列按内容定宽、本阶段列吃剩余；窄档折回单列栈（列容器 display: contents）
    expect(DataFlowGraphSource).toContain('class="dfg-cols"')
    expect(DataFlowGraphSource).toContain('class="dfg-col dfg-col--up"')
    expect(DataFlowGraphSource).toContain('class="dfg-col dfg-col--main"')
    expect(DataFlowGraphSource).toContain('class="dfg-col dfg-col--down"')
    // 折档判据 = 容器宽度，不是视口宽度（面板宽随侧栏展开/折叠差 220px）
    expect(DataFlowGraphSource).toContain('container-type: inline-size')
    expect(DataFlowGraphSource).toContain('@container (max-width: 1100px)')
    expect(DataFlowGraphSource).not.toContain('@media (max-width: 1180px)')
    // 连线分派：同列 → 右走廊 Bus；跨列 → 源右缘到目标左缘的水平贝塞尔（箭头朝卡内）
    expect(DataFlowGraphSource).toContain('const sameCol = Math.abs(srcCard.left - dstCard.left) < 2')
    expect(DataFlowGraphSource).toContain('const dstAnchorLeft = !sameCol && dstIsRight')
    // far 只对同列成立：跨列边线不该被「纵向跨度大」降级成端口徽标
    expect(DataFlowGraphSource).toContain('const mode: EdgeMode = sameCol && spanY > FAR_SPAN ? \'far\' : \'near\'')
    // 本阶段列封顶 + 整组居中（2026-10-13 用户：步骤卡「不那么宽，高一些」）——
    // 无上限的 flex-grow 会把单卡拉成 1064px 扁条，芯片只铺 3 行
    expect(DataFlowGraphSource).toContain('.dfg-col--main { flex: 1 1 520px; max-width: 720px; }')
    expect(DataFlowGraphSource).toContain('justify-content: center;')
  })

  it('字段芯片 tooltip 双层结构（2026-10-14 用户：业务名 + 技术查验）', () => {
    // 第一层：中文业务名（与 fieldId 相同时不重复占行）
    expect(DataFlowGraphSource).toContain('if (c.description && c.description !== c.fieldId) lines.push(c.description)')
    // 第二层：字段 / 类型 · 角色（角色人话走后端词表 roleLabel，前端不写第二份）
    expect(DataFlowGraphSource).toContain('字段: ${c.fieldId}')
    expect(DataFlowGraphSource).toContain('类型: ${typeBits.join')
    expect(DataFlowGraphSource).toContain('roleLabel(c.role)')
    // 拿不到的项整行不出，不写假占位（此前会留下「未标注类型 · 」这种残行）
    expect(DataFlowGraphSource).not.toContain('未标注类型')
    expect(DataFlowGraphSource).toContain('if (typeBits.length)')
  })
})

describe('字段详情抽屉（2026-10-18 用户：抽屉贴边且超高内容不可滚）', () => {
  it('正文容器同时挂共享类与私有类：内衬与纵向滚动来自 mk-drawer__body', () => {
    // 此前只挂私有 dfg-drawer__body：正文没有 padding（贴到面板边缘、卡片圆角被裁），
    // 也没有 overflow-y:auto（超高内容被面板 overflow:hidden 裁掉且滚不到）。
    expect(DataFlowGraphSource).toContain('class="mk-drawer__body dfg-drawer__body"')
  })

  it('面板使用宽版：700px 下两列事实表与标签左置表单才放得开', () => {
    // 560px 窄版里 6 行事实表 + 5 行竖排表单显得松散；宽度阶梯由共享原语统一给出。
    expect(DataFlowGraphSource).toContain('mk-drawer__panel--wide')
  })

  it('事实表不再出现 <dd：值行统一为 div > span + strong 结构', () => {
    // dd 直接放在 div 里是非法结构，也不命中 mk-facts--rows > div > strong 的字号/颜色规则，
    // 会与同表其它行的色号不一致。
    expect(DataFlowGraphSource).not.toContain('<dd')
  })
})

describe('画布内的跳转是原生按钮（2026-10-21 交互走查）', () => {
  it('长程端口徽标与阶段跳转不做「带 @click 的 span」：键盘 Enter/Space 与焦点环要原生可用', () => {
    // 反例（改前）：<span class="dfg-step__port" @click=...> / <span class="dfg-step__stage" @click=...>
    // 没有 role/tabindex，键盘完全打不开；改成 button 后 UA 自带激活与 :focus-visible。
    expect(DataFlowGraphSource).not.toMatch(/<span[^>]*class="dfg-step__port"[^>]*@click/)
    expect(DataFlowGraphSource).not.toMatch(/<span[^>]*class="dfg-step__stage"[^>]*@click/)
    // 5 处端口（入口 / 出口 / 三个步骤区各一）
    expect((DataFlowGraphSource.match(/<button type="button" v-for="p in farPorts\[/g) || []).length).toBe(5)
    // 开标签换成 button 后必须同步收口（改漏了浏览器只会白屏「页面加载失败」）
    const portLines = DataFlowGraphSource.split('\n').filter((l) => l.includes('class="dfg-step__port"'))
    expect(portLines.length).toBe(5)
    expect(portLines.filter((l) => l.trimEnd().endsWith('</span>'))).toEqual([])
    expect(DataFlowGraphSource).toMatch(/<button[^>]*class="dfg-step__stage"[^>]*@click="switchStage/)
  })
})

describe('buildFieldLineage 跨阶段字段血缘（2026-12-02）', () => {
  const defs = {
    'path-agent': [
      {
        step: 1,
        agentId: 'PathCoordinator.buildFramedNormalizedInput',
        role: 'input-framing',
        summary: '输入定帧：把 goal 的理解结果整理成 path-planning 的输入，不调模型',
      },
    ],
  }

  it('goal understanding → goal-agent 转交 → path-agent 归一化 → path-planning 消费', () => {
    const nodes = buildFieldLineage(
      'goal',
      ['understanding.surface_goal'],
      detailsById as any,
      defs as any,
      stageNames,
    )
    expect(nodes.map((n) => `${n.stageId}:${n.agentId}:${n.role}`)).toEqual([
      'goal:skill:goal-conversation:produce',
      'goal:goal-agent:transit',
      'path:path-agent:normalize',
      'path:skill:path-planning:consume',
    ])
    const norm = nodes.find((n) => n.role === 'normalize')!
    // 归一化节点用桥接层真实产物代表（normalizedInput.*），不是把原字段硬改个名字
    expect(norm.fields).toContain('normalizedInput.learnerProfile.backgroundExperience')
    expect(norm.note).toContain('PathCoordinator')
  })

  it('path milestones → path-agent 转交 → teaching-agent 归一化 → teaching-turn 消费', () => {
    const nodes = buildFieldLineage(
      'path',
      ['milestones.title'],
      detailsById as any,
      defs as any,
      stageNames,
    )
    expect(nodes.map((n) => `${n.stageId}:${n.agentId}:${n.role}`)).toEqual([
      'path:skill:path-planning:produce',
      'path:path-agent:transit',
      'teaching:teaching-agent:normalize',
      'teaching:skill:teaching-turn:consume',
    ])
    expect(nodes[nodes.length - 1].fields).toContain('classroomContext')
  })

  it('字段不存在时如实空链，不脑补节点', () => {
    expect(buildFieldLineage('goal', ['not.existed'], detailsById as any, {}, stageNames)).toEqual([])
  })
})

describe('跨阶段追踪接线（2026-12-02）', () => {
  it('字段抽屉与画布上方都挂同一条血缘条', () => {
    expect(DataFlowGraphSource).toContain("import FieldLineageBar from './FieldLineageBar.vue'")
    // 抽屉内：字段级
    expect(DataFlowGraphSource).toContain('<h4>跨阶段追踪</h4>')
    // 画布上方：分组「踪」/ 搜索「追踪命中」共用同一面板
    expect(DataFlowGraphSource).toContain('class="dfg-lineage"')
    expect(DataFlowGraphSource).toContain('跨阶段追踪 ·')
    expect(DataFlowGraphSource).toContain('traceFamily($event)')
    expect(DataFlowGraphSource).toContain('function traceFromQuery')
  })

  it('分组行有独立「踪」入口，不触发展开', () => {
    expect(FlowChipGroupsSource).toContain('class="dfg-group__trace"')
    expect(FlowChipGroupsSource).toContain('@click.stop="$emit(\'trace\', g.family)"')
    expect(FlowChipGroupsSource).toContain('trace: [family: string]')
  })

  it('血缘条只渲染推导出的跳，角色词表固定', () => {
    expect(FieldLineageBarSource).toContain('buildFieldLineage')
    expect(FieldLineageBarSource).toContain("produce: '产出'")
    expect(FieldLineageBarSource).toContain("transit: '转交'")
    expect(FieldLineageBarSource).toContain("normalize: '归一化'")
    expect(FieldLineageBarSource).toContain("consume: '消费'")
  })
})

describe('driftFieldIdsOf 声明漂移 → 画布字段', () => {
  it('field 条取 stage/ 后的字段名；routing 条取 NUL 后的字段名；contract 不产字段', () => {
    expect(driftFieldIdsOf([
      { kind: 'field', key: 'path/milestones.title' },
      { kind: 'routing', key: `skill:teaching-turn\u0000analysis.confusionPoints` },
      { kind: 'contract', key: 'goal-agent' },
      { kind: 'field', key: 'core.confidence' },
    ])).toEqual(['milestones.title', 'analysis.confusionPoints', 'core.confidence'])
  })

  it('空 / 缺 key 不产生空字符串', () => {
    expect(driftFieldIdsOf([{}, { kind: 'field', key: '' }, { kind: 'routing', key: 'no-sep' }])).toEqual([])
  })
})
