import {
  appendClosureFollowUp,
  buildClosureAudit,
  COMPLETION_GATE_RELEASE_KEY,
  evaluateSessionClosable,
  isDanglingQuestionFragment,
  isQuestionOrRequestText,
  lastTeacherUtterance,
} from '../teaching-closure'
import { stripTrailingAskForCompletion } from '../teaching-turn-preparation'

/**
 * #51 P-25：endSession 前机械门禁。放弃/异常终态豁免；检查点到顶后允许带错收束。
 */
describe('evaluateSessionClosable', () => {
  const base = {
    messages: [{ role: 'assistant', content: '我们开始吧。' }, { role: 'user', content: '好' }],
    teachingState: {} as Record<string, unknown>,
  }

  it('问答闭合 → 可收束', () => {
    expect(evaluateSessionClosable(base)).toEqual({ closable: true })
  })

  it('未作答检查点 → 拒绝并给 409 语义 code', () => {
    const decision = evaluateSessionClosable({
      ...base,
      teachingState: { pendingCheckpoint: { id: 'cp-1', question: '先算什么？' } },
    })
    expect(decision.closable).toBe(false)
    expect(decision.code).toBe('FINALIZATION_PENDING_CHECKPOINT')
  })

  it('末条 assistant 抛了问题且模型声明在等作答 → 拒绝', () => {
    const decision = evaluateSessionClosable({
      messages: [
        { role: 'user', content: '我做完了' },
        { role: 'assistant', content: '那这一步为什么要先乘？' },
      ],
      teachingState: { awaitingLearnerResponse: true },
    })
    expect(decision.closable).toBe(false)
    expect(decision.code).toBe('FINALIZATION_OPEN_QUESTION')
  })

  it('正文有问号但模型未声明等待（反问/随堂设问）→ 不在 409 硬门里拦', () => {
    const decision = evaluateSessionClosable({
      messages: [
        { role: 'user', content: '我做完了' },
        { role: 'assistant', content: '那这一步为什么要先乘？' },
      ],
      teachingState: {},
    })
    expect(decision).toEqual({ closable: true })
  })

  it('closureLoopBreakReleased（收尾循环打断，2026-11-13 u07）→ 末问未答也放行，与延迟预算 backstop 同源', () => {
    const decision = evaluateSessionClosable({
      messages: [
        { role: 'user', content: '我做完了' },
        { role: 'assistant', content: '那这一步为什么要先乘？' },
      ],
      teachingState: { closureLoopBreakReleased: true, awaitingLearnerResponse: true },
    })
    expect(decision).toEqual({ closable: true })
  })

  it('无 closureLoopBreakReleased 时末问仍拦（打断标志不放行无关课）', () => {
    const decision = evaluateSessionClosable({
      messages: [
        { role: 'user', content: '我做完了' },
        { role: 'assistant', content: '那这一步为什么要先乘？' },
      ],
      teachingState: { awaitingLearnerResponse: true },
    })
    expect(decision.closable).toBe(false)
    expect(decision.code).toBe('FINALIZATION_OPEN_QUESTION')
  })

  it('allowOpenQuestion（复习课有界收束）→ 末问未答也放行', () => {
    const decision = evaluateSessionClosable({
      messages: [
        { role: 'user', content: '我做完了' },
        { role: 'assistant', content: '那这一步为什么要先乘？' },
      ],
      teachingState: { awaitingLearnerResponse: true },
      allowOpenQuestion: true,
    })
    expect(decision.closable).toBe(true)
  })

  /**
   * 2026-11-03 真人走查：这位老师每轮都以提问收尾，学员连答 4 轮才等到一次不问的回应——
   * 「末问未答」在这类授课形态下**无法被学员的动作满足**，而模块自己的活力兜底
   * （"防止老师每回合都带问号把课拖到永不收敛"）只加在模型侧。学员明确确认后放行末问。
   */
  it('waiveOpenQuestion（学员明确确认）→ 末问未答放行', () => {
    const decision = evaluateSessionClosable({
      messages: [
        { role: 'user', content: '我做完了' },
        { role: 'assistant', content: '那这一步为什么要先乘？' },
      ],
      teachingState: { awaitingLearnerResponse: true },
      waiveOpenQuestion: true,
    })
    expect(decision.closable).toBe(true)
  })

  it('waiveOpenQuestion 只放行末问：未答检查点仍硬拦（那是学员自己能解决的状态）', () => {
    const decision = evaluateSessionClosable({
      ...base,
      teachingState: { pendingCheckpoint: { id: 'cp-1', question: '先算什么？' } },
      waiveOpenQuestion: true,
    })
    expect(decision.closable).toBe(false)
    expect(decision.code).toBe('FINALIZATION_PENDING_CHECKPOINT')
  })

  it('waiveOpenQuestion 不放行末次检查答错（还有重答机会时仍拦）', () => {
    const decision = evaluateSessionClosable({
      ...base,
      teachingState: {
        checkpointHistory: [{ passed: false, attempts: 1 }],
      },
      waiveOpenQuestion: true,
    })
    expect(decision.closable).toBe(false)
    expect(decision.code).toBe('FINALIZATION_LAST_CHECKPOINT_FAILED')
  })

  it('放行不影响留痕：模型声明仍在等作答时，未答末问一定写进 openQuestion', () => {
    // 诚实记录是放行的前提：409 门禁可被学员确认/backstop 放行，但审计照样记 openQuestion，
    // 再由 appendClosureFollowUp 确定性写进总结的 openQuestion 字段（2026-12-23 起不再冒充 actionPlan 首条）。
    const messages = [
      { role: 'user', content: '我做完了' },
      { role: 'assistant', content: '那这一步为什么要先乘？' },
    ]
    const audit = buildClosureAudit({
      messages,
      teachingState: { awaitingLearnerResponse: true },
      endReason: 'manual-end',
    })
    expect(audit.openQuestion).toBe(true)
    expect(audit.question).toContain('为什么要先乘')
    const summary = appendClosureFollowUp({ actionPlan: ['继续练下一组'] }, audit) as { actionPlan: string[]; openQuestion?: string }
    expect(summary.openQuestion).toContain('为什么要先乘')
    expect(summary.openQuestion).not.toContain('待验证')
    expect(summary.actionPlan).toEqual(['继续练下一组'])
  })

  it('allowOpenQuestion（复习课有界收束）→ 未答检查点也放行（未答点按无观测跳过）', () => {
    const decision = evaluateSessionClosable({
      messages: [{ role: 'assistant', content: '选一个吧' }],
      teachingState: { pendingCheckpoint: { id: 'cp-1' } },
      allowOpenQuestion: true,
    })
    expect(decision.closable).toBe(true)
  })

  it('问题之后已有学生回答 → 放行', () => {
    const decision = evaluateSessionClosable({
      messages: [
        { role: 'assistant', content: '那这一步为什么要先乘？' },
        { role: 'user', content: '因为有括号要先算括号里的' },
      ],
      teachingState: {},
    })
    expect(decision.closable).toBe(true)
  })

  it('末次检查点答错且还有重答次数 → 拒绝；到顶（2 次）→ 放行（记复习清单后收课是合法形态）', () => {
    expect(evaluateSessionClosable({
      ...base,
      teachingState: { checkpointHistory: [{ passed: false, attempts: 1 }] },
    }).code).toBe('FINALIZATION_LAST_CHECKPOINT_FAILED')

    expect(evaluateSessionClosable({
      ...base,
      teachingState: { checkpointHistory: [{ passed: false, attempts: 2 }] },
    }).closable).toBe(true)
  })

  it('allowOpenQuestion（end_only 主动退出）→ 最后一道题答错也不拦（退出通道不被答题挡住）', () => {
    expect(evaluateSessionClosable({
      ...base,
      teachingState: { checkpointHistory: [{ passed: false, attempts: 1 }] },
      allowOpenQuestion: true,
    }).closable).toBe(true)
  })

  /* 2026-12-07 真人测试 P0：课堂已关（end_only）后再点「完成任务」。
     此时待答检查点/末次答错都无法再被满足——重进 /learn/:taskId 是新建一节课，不是恢复，
     继续拦 409 会把「完成任务」变成死路。结论：已闭合的课放行，契约门另行把守。 */
  it('sessionAlreadyClosed → 待答检查点不再拦（题已不可答，避免完成任务死路）', () => {
    expect(evaluateSessionClosable({
      ...base,
      teachingState: { pendingCheckpoint: { id: 'cp-1', question: '先算什么？' } },
      sessionAlreadyClosed: true,
    }).closable).toBe(true)
  })

  it('sessionAlreadyClosed → 末次检查答错不再拦；未置该标志时仍拦（口径不放松）', () => {
    expect(evaluateSessionClosable({
      ...base,
      teachingState: { checkpointHistory: [{ passed: false, attempts: 1 }] },
      sessionAlreadyClosed: true,
    }).closable).toBe(true)
    expect(evaluateSessionClosable({
      ...base,
      teachingState: { checkpointHistory: [{ passed: false, attempts: 1 }] },
    }).code).toBe('FINALIZATION_LAST_CHECKPOINT_FAILED')
  })

  /* 2026-12-07 真人测试：没有答案键的简答题（judgedBy='model-reference'）判分只是模型自评
     掌握度——老师已认可学生答对、卡片也已消费，它却把收束拦成「最后一道检查题还没答对」。
     口径：这类弱裁决不构成「答错未改」，不拦收束。 */
  it('model-reference 的简答未通过不拦收束（无答案键 = 弱裁决，不是客观答错）', () => {
    expect(evaluateSessionClosable({
      ...base,
      teachingState: { checkpointHistory: [{ passed: false, attempts: 1, judgedBy: 'model-reference' }] },
    }).closable).toBe(true)
  })

  it('code / model-rubric 的未通过仍照常拦（客观裁决口径不变）', () => {
    for (const judgedBy of ['code', 'model-rubric']) {
      expect(evaluateSessionClosable({
        ...base,
        teachingState: { checkpointHistory: [{ passed: false, attempts: 1, judgedBy }] },
      }).code).toBe('FINALIZATION_LAST_CHECKPOINT_FAILED')
    }
  })

  /* 2026-12-16：引擎按同题到顶 / 全会话到顶 / 循环打断把完成信号放行（completionGateRelease /
     旧键 closureLoopBreakReleased）时，pendingCheckpoint 与末问门都已同源认账；唯独末次检查
     答错但还有重答机会这一条仍硬拦 → 引擎放完成、用户点结算又 409。这里补同源口径。 */
  it('末次检查失败且还有重答机会 + 引擎释放（三种 release / 旧键）→ 放行；无释放仍 409', () => {
    for (const release of ['same-question-cap', 'absolute-cap', 'forced-loop-break'] as const) {
      expect(evaluateSessionClosable({
        ...base,
        teachingState: {
          checkpointHistory: [{ passed: false, attempts: 1 }],
          [COMPLETION_GATE_RELEASE_KEY]: release,
        },
      })).toEqual({ closable: true })
    }
    expect(evaluateSessionClosable({
      ...base,
      teachingState: { checkpointHistory: [{ passed: false, attempts: 1 }], closureLoopBreakReleased: true },
    })).toEqual({ closable: true })
    for (const noRelease of [undefined, 'not-a-release']) {
      const decision = evaluateSessionClosable({
        ...base,
        teachingState: {
          checkpointHistory: [{ passed: false, attempts: 1 }],
          ...(noRelease ? { [COMPLETION_GATE_RELEASE_KEY]: noRelease } : {}),
        },
      })
      expect(decision.closable).toBe(false)
      expect(decision.code).toBe('FINALIZATION_LAST_CHECKPOINT_FAILED')
    }
  })

  it('末次检查失败不靠派生 backstop 放行：预算耗尽宽限但无 engine release 仍 409（与未答检查点同口径）', () => {
    const decision = evaluateSessionClosable({
      ...base,
      teachingState: {
        checkpointHistory: [{ passed: false, attempts: 1 }],
        completionDeferrals: 6,
        completionCapGraceUsed: true,
        awaitingLearnerResponse: true,
      },
    })
    expect(decision.closable).toBe(false)
    expect(decision.code).toBe('FINALIZATION_LAST_CHECKPOINT_FAILED')
  })

  it('engineReleased 不改变 allowOpenQuestion / waiveOpenQuestion 的对象边界：释放可放行，未释放时 allow/waive 仍各自按原口径', () => {
    const lastFailed = [{ passed: false, attempts: 1 }]
    expect(evaluateSessionClosable({ ...base, teachingState: { checkpointHistory: lastFailed }, allowOpenQuestion: true }).closable).toBe(true)
    expect(evaluateSessionClosable({ ...base, teachingState: { checkpointHistory: lastFailed }, waiveOpenQuestion: true }).code).toBe('FINALIZATION_LAST_CHECKPOINT_FAILED')
    expect(evaluateSessionClosable({
      ...base,
      teachingState: { checkpointHistory: lastFailed, [COMPLETION_GATE_RELEASE_KEY]: 'same-question-cap' },
      waiveOpenQuestion: true,
    }).closable).toBe(true)
  })

  it('放弃/异常终态一律放行（未答完不等于缺陷）', () => {
    for (const endReason of ['learner-abandoned', 'timeout', 'error']) {
      expect(evaluateSessionClosable({
        ...base,
        endReason,
        teachingState: { pendingCheckpoint: { id: 'cp-1' } },
      }).closable).toBe(true)
    }
  })
})

// 2026-10-24 离线评审基线（85% 课堂未答收口）：end_only 可以放开收束，但必须留下
// 「待验证」事实，不能把会话结束读成任务完成。
describe('buildClosureAudit / appendClosureFollowUp', () => {
  const openMessages = [
    { role: 'user', content: '我做完了' },
    { role: 'assistant', content: '算得不错。那这一步为什么要先乘？' },
  ]

  it('末问未答 → openQuestion=true，记录原因码与原问题', () => {
    const audit = buildClosureAudit({
      messages: openMessages,
      teachingState: { awaitingLearnerResponse: true, completionDeferrals: 2 },
    })
    expect(audit.openQuestion).toBe(true)
    expect(audit.code).toBe('FINALIZATION_OPEN_QUESTION')
    expect(audit.question).toContain('为什么要先乘')
    expect(audit.deferredTimes).toBe(2)
  })

  it('模型声明不在等作答 → openQuestion=false（不按正文问号猜）', () => {
    const audit = buildClosureAudit({
      messages: [
        { role: 'assistant', content: '那这一步为什么要先乘？' },
        { role: 'user', content: '因为有括号' },
      ],
      teachingState: { awaitingLearnerResponse: false },
    })
    expect(audit.openQuestion).toBe(false)
    expect(audit.question).toBeNull()
  })

  it('未答检查点 → 原因码为 FINALIZATION_PENDING_CHECKPOINT', () => {
    const audit = buildClosureAudit({
      messages: [{ role: 'assistant', content: '开始吧' }],
      teachingState: { pendingCheckpoint: { id: 'cp-1' } },
    })
    expect(audit.openQuestion).toBe(true)
    expect(audit.code).toBe('FINALIZATION_PENDING_CHECKPOINT')
  })

  it('异常终态不算未答收口缺陷', () => {
    const audit = buildClosureAudit({
      messages: openMessages,
      teachingState: {},
      endReason: 'learner-abandoned',
    })
    expect(audit.openQuestion).toBe(false)
  })

  it('appendClosureFollowUp 写进 openQuestion（不进 actionPlan）且可重复调用不重复', () => {
    const audit = buildClosureAudit({ messages: openMessages, teachingState: { awaitingLearnerResponse: true } })
    const summary = { actionPlan: ['继续练习', '待验证：旧项'], topicSummary: 'x' }
    const once = appendClosureFollowUp(summary, audit) as { actionPlan: string[]; openQuestion?: string }
    const twice = appendClosureFollowUp(once, audit) as { actionPlan: string[]; openQuestion?: string }
    expect(once.openQuestion).toContain('为什么要先乘')
    // 旧数据里的「待验证：」条目被清掉，actionPlan 只剩真正可执行的一条
    expect(once.actionPlan).toEqual(['继续练习'])
    expect(twice.actionPlan).toEqual(once.actionPlan)
    expect(twice.openQuestion).toBe(once.openQuestion)
  })

  it('无问号但模型声明在等交付 → 仍判未闭合', () => {
    const submit = buildClosureAudit({
      messages: [
        { role: 'user', content: '标签都填好了' },
        { role: 'assistant', content: '核对完成。请更新后的 8 行标签发给我做最后确认。' },
      ],
      teachingState: { awaitingLearnerResponse: true },
    })
    expect(submit.openQuestion).toBe(true)
    expect(submit.code).toBe('FINALIZATION_OPEN_QUESTION')
    expect(submit.question).toContain('发给我')

    const answer = buildClosureAudit({
      messages: [
        { role: 'user', content: '上午4周，下午2周，晚上3周' },
        { role: 'assistant', content: '数据很清晰。现在请回答下面的快速题，确认我们对忙闲倾向的判断：' },
      ],
      teachingState: { awaitingLearnerResponse: true },
    })
    expect(answer.openQuestion).toBe(true)
    expect(answer.question).toContain('请回答')
  })

  it('课后建议/下一节预告且模型声明不在等 → 不算未闭合', () => {
    const audit = buildClosureAudit({
      messages: [
        { role: 'user', content: '好，我记下了' },
        { role: 'assistant', content: '课内诊断闭环已完成，可以收尾了。课后建议：把这套排查逻辑整理成简短记录，下次遇到类似情况直接对照检查。' },
      ],
      teachingState: { awaitingLearnerResponse: false },
    })
    expect(audit.openQuestion).toBe(false)
    expect(audit.question).toBeNull()
  })

  // LLM-CLASS-03（2026-12-19）：老师常以连续问句收尾；旧实现只取最后一句，把
  // 「或者还有哪块想接着问？」这种缺前句语境的续问拍成「下一步建议」首条。
  it('结尾连续问句 → 待验证合并完整问句，不再截出续问碎句', () => {
    const closing = '对，你这一步把 TypeScript 的判断口径说透了。\n\n'
      + '这节课你从四段声明一路走到这里，最让你觉得「原来是这样」的是哪一处？或者还有哪块想接着问？'
    const audit = buildClosureAudit({
      messages: [{ role: 'user', content: '能过。' }, { role: 'assistant', content: closing }],
      teachingState: { awaitingLearnerResponse: true },
    })
    expect(audit.question).toBe('这节课你从四段声明一路走到这里，最让你觉得「原来是这样」的是哪一处？或者还有哪块想接着问？')
    const summary = { actionPlan: ['下节课开场先判这个现场。'], topicSummary: 'x' }
    const once = appendClosureFollowUp(summary, audit) as { actionPlan: string[]; openQuestion?: string }
    expect(once.openQuestion).toBe('这节课你从四段声明一路走到这里，最让你觉得「原来是这样」的是哪一处？或者还有哪块想接着问？')
    expect(once.openQuestion).not.toContain('待验证')
    expect(once.openQuestion).not.toBe('或者还有哪块想接着问？')
    // 原本正常的建议原样保留在 actionPlan 首位
    expect(once.actionPlan[0]).toBe('下节课开场先判这个现场。')
  })

  it('只有孤立续问碎句（无前句可补）→ audit.question=null，待验证落通用说明而非碎句', () => {
    const audit = buildClosureAudit({
      messages: [{ role: 'user', content: '嗯' }, { role: 'assistant', content: '或者还有哪块想接着问？' }],
      teachingState: { awaitingLearnerResponse: true },
    })
    expect(audit.openQuestion).toBe(true)
    expect(audit.question).toBeNull()
    const once = appendClosureFollowUp({ actionPlan: ['继续练习'], topicSummary: 'x' }, audit) as { actionPlan: string[]; openQuestion?: string }
    expect(once.openQuestion).toBe('最后提出的问题尚未得到学员回答')
    expect(once.actionPlan).toEqual(['继续练习'])
    expect((once.openQuestion || '')).not.toContain('或者还有哪块想接着问')
  })

  it('旧调用方直接传入碎句 audit 也兜底：不把碎句当末问', () => {
    const once = appendClosureFollowUp(
      { actionPlan: ['继续练习'], topicSummary: 'x' },
      { openQuestion: true, code: 'FINALIZATION_OPEN_QUESTION', question: '或者还有哪块想接着问？', deferredTimes: 0 },
    ) as { actionPlan: string[]; openQuestion?: string }
    expect(once.openQuestion).toBe('最后提出的问题尚未得到学员回答')
    expect(once.actionPlan).toEqual(['继续练习'])
  })

  it('独立单问句 / 请学员提交的要求仍原样保留（不误伤）', () => {
    const single = buildClosureAudit({
      messages: [{ role: 'user', content: '做完了' }, { role: 'assistant', content: '算得不错。那这一步为什么要先乘？' }],
      teachingState: { awaitingLearnerResponse: true },
    })
    expect(single.question).toBe('那这一步为什么要先乘？')
    const excerpt = appendClosureFollowUp({ actionPlan: ['继续练习'] }, single) as { actionPlan: string[]; openQuestion?: string }
    expect(excerpt.openQuestion).toBe('那这一步为什么要先乘？')
    expect(excerpt.actionPlan).toEqual(['继续练习'])
  })
})

/**
 * #164：回合门禁（引擎：本回合要不要宣布完成）与收束入口（complete_task 能不能结算）
 * 必须同源。旧实现的僵局：末句「今天就到这里，有问题随时告诉我」不含问号 → 引擎判完成、
 * 前端展示完成入口 → 用户点「完成任务」→ 收束入口按同一判据 409，
 * 而产品内没有第二个出口，任务结算被卡死。
 *
 * 2026-12-10：两侧都只认结构化状态（pendingCheckpoint / control.awaitingLearnerResponse），
 * 不再扫正文问号或「告诉我/发给我」类措辞。
 */
describe('#164 收束入口与回合门禁同源', () => {
  const courtesy = '今天就到这里，有问题随时告诉我。'

  it('客套收尾（有问题随时告诉我）→ 可结算（修复前 409 FINALIZATION_OPEN_QUESTION）', () => {
    const decision = evaluateSessionClosable({
      messages: [{ role: 'assistant', content: courtesy }],
      teachingState: {},
    })
    expect(decision).toEqual({ closable: true })
  })

  it('真·开放请求：模型声明 awaitingLearnerResponse → 仍 409', () => {
    const decision = evaluateSessionClosable({
      messages: [{ role: 'assistant', content: '今天就到这里，请把整理好的三条线索发给我。' }],
      teachingState: { awaitingLearnerResponse: true },
    })
    expect(decision.closable).toBe(false)
    expect(decision.code).toBe('FINALIZATION_OPEN_QUESTION')
  })

  it('正文含请求措辞但模型未声明等待 → 不在 409 硬门里拦（措辞不判语义）', () => {
    const decision = evaluateSessionClosable({
      messages: [{ role: 'assistant', content: '今天就到这里，请把整理好的三条线索发给我。' }],
      teachingState: {},
    })
    expect(decision).toEqual({ closable: true })
  })

  it('客套与真请求同段相邻 → 以结构化声明为准', () => {
    const decision = evaluateSessionClosable({
      messages: [{
        role: 'assistant',
        content: '今天先收在这儿。有问题随时告诉我。请把整理好的三条线索发给我。',
      }],
      teachingState: { awaitingLearnerResponse: true },
    })
    expect(decision.code).toBe('FINALIZATION_OPEN_QUESTION')
  })

  it('引擎延迟预算耗尽后（deferrals=cap 且宽限已用）→ 收束入口同样放行', () => {
    const decision = evaluateSessionClosable({
      messages: [{ role: 'assistant', content: '最后核对一处：先乘哪一个？' }],
      teachingState: { completionDeferrals: 6, completionCapGraceUsed: true, awaitingLearnerResponse: true },
    })
    expect(decision).toEqual({ closable: true })
  })

  it('预算耗尽不放行客观待答：未答检查点仍 409', () => {
    const decision = evaluateSessionClosable({
      messages: [{ role: 'assistant', content: '最后核对一处：先乘哪一个？' }],
      teachingState: {
        completionDeferrals: 6,
        completionCapGraceUsed: true,
        pendingCheckpoint: { id: 'cp-1', question: '先乘哪一个？' },
      },
    })
    expect(decision.closable).toBe(false)
    expect(decision.code).toBe('FINALIZATION_PENDING_CHECKPOINT')
  })

  it('预算未耗尽（宽限未用）→ 末问照旧拦，不提前放行', () => {
    const decision = evaluateSessionClosable({
      messages: [{ role: 'assistant', content: '最后核对一处：先乘哪一个？' }],
      teachingState: { completionDeferrals: 5, completionCapGraceUsed: false, awaitingLearnerResponse: true },
    })
    expect(decision.code).toBe('FINALIZATION_OPEN_QUESTION')
  })
})

// R19（2026-12-22）：老师以「……你会怎么回他？说说你的依据。」收尾时，旧 lastTeacherUtterance 只取
// 最后一句（无问号）→ 把「说说你的依据。」写进 actionPlan；现在必须并回前一句题面。
describe('R19 末问抽取：无问号短追问依赖前句，不得截成无上下文残句', () => {
  const fullClosing = '你这一步把总耗时拆成分段相加，抓得很稳。\n\n'
    + '顺着这个，假如朋友看到 Initial connection 加 SSL 有 80 多毫秒，你会怎么回他？说说你的依据。';

  it('「……？说说你的依据。」→ 并回问句，返回完整题面；不写成孤立的「说说你的依据。」', () => {
    const question = lastTeacherUtterance([
      { role: 'user', content: '我先把各段相加。' },
      { role: 'assistant', content: fullClosing },
    ]);
    expect(question).toBe('顺着这个，假如朋友看到 Initial connection 加 SSL 有 80 多毫秒，你会怎么回他？说说你的依据。');
    expect(isDanglingQuestionFragment('说说你的依据。')).toBe(true);
    expect(isQuestionOrRequestText('说说你的依据。')).toBe(true);
    const audit = buildClosureAudit({
      messages: [{ role: 'user', content: '我先把各段相加。' }, { role: 'assistant', content: fullClosing }],
      teachingState: { awaitingLearnerResponse: true },
    });
    expect(audit.question).toBe(question);
    const summary = appendClosureFollowUp({ actionPlan: ['下节课先练 Timing 分段。'], topicSummary: 'x' }, audit) as { actionPlan: string[]; openQuestion?: string };
    // 2026-12-23：末问进 openQuestion（独立字段），不再冒充 actionPlan 首条
    expect(summary.openQuestion).toBe(question);
    expect(summary.openQuestion).not.toBe('说说你的依据。');
    expect(summary.actionPlan).toEqual(['下节课先练 Timing 分段。']);
  });

  it('孤立短追问 / 纯陈述结尾 → 不冒充完整末问（返回 null，由通用说明兜底）', () => {
    expect(lastTeacherUtterance([{ role: 'assistant', content: '说说你的依据。' }])).toBeNull();
    expect(lastTeacherUtterance([{ role: 'assistant', content: '你先说这一句就行。' }])).toBeNull();
    expect(lastTeacherUtterance([{ role: 'assistant', content: '你刚才自己写出了系数，说明这个「凑出来」的画面你已经抓住了。' }])).toBeNull();
  });

  it('仍保留完整问句 / 请学员提交的要求（不误伤）', () => {
    expect(lastTeacherUtterance([{ role: 'assistant', content: '算得不错。那这一步为什么要先乘？' }]))
      .toBe('那这一步为什么要先乘？');
    expect(lastTeacherUtterance([{ role: 'assistant', content: '核对完成。请更新后的 8 行标签发给我做最后确认。' }]))
      .toContain('发给我');
    expect(lastTeacherUtterance([{ role: 'assistant', content: '数据很清晰。现在请回答下面的快速题，确认我们对忙闲倾向的判断：' }]))
      .toContain('请回答');
  });
});

describe('R19 完成轮剪除末尾追问：收束卡与未答新问互斥', () => {
  it('整段只有追问 → 整段去掉；反馈 + 问句同段 → 只去掉问句，保留反馈', () => {
    expect(stripTrailingAskForCompletion('你这一步抓得很稳。\n\n你会怎么回他？说说你的依据。'))
      .toBe('你这一步抓得很稳。');
    expect(stripTrailingAskForCompletion('你这一步抓得很稳。那如果分母换成 x-2，第一步会写什么条件？'))
      .toBe('你这一步抓得很稳。');
    expect(stripTrailingAskForCompletion('你会怎么回他？说说你的依据。')).toBe('');
  });

  it('非追问收尾（收束说明/下一步建议）原样保留', () => {
    expect(stripTrailingAskForCompletion('这一节先收在这里，你可以点完成并结算，或者再练一会儿。'))
      .toBe('这一节先收在这里，你可以点完成并结算，或者再练一会儿。');
  });
});
