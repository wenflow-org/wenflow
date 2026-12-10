// @vitest-environment node
/**
 * 编排定义里的「触发 / 循环」是英文机器标识，页内无处可查，靠展示层字典翻译。
 * 2026-12-09 用户走查 03/01 连线图时发现「循环 conversation-rounds」原样漏英文——
 * 当时的 LOOP_TEXT 只收录了 teaching-turns 一个值。这里把**全量枚举**锁死：
 * backend/src/coordinators/*.definition.ts 里出现过的每个 loopOver 都要有中文，
 * 否则这条用例失败，逼着改动方同步补词条（而不是又让运营看到英文原值）。
 */
import { describe, expect, it } from 'vitest'
import { conditionText, loopText } from '../dataFlow'
import { cleanFieldDescription, fieldTitle, splitFieldStructure } from '../orchestratorCopy'

/** 与 backend/src/coordinators/*.definition.ts 的 loopOver 声明逐一对应（5 处 5 值） */
const KNOWN_LOOPS = [
  'conversation-rounds', // goal.definition.ts
  'goal-rounds',         // simulation.definition.ts step 1–2
  'teaching-turns',      // ai-teaching.definition.ts / simulation step 5–6
  'messages',            // ai-teaching.definition.ts
  'milestones',          // path.definition.ts
]

/** 与 backend/src/coordinators/*.definition.ts 的 condition 声明逐一对应（16 条） */
const KNOWN_CONDITIONS = [
  'after a lesson/task completes in any chain',
  'after learner evidence is projected',
  'after profile cache is invalidated (skipped for teaching task:completed / goal:understanding:updated)',
  'after wrapup and learner projection refresh',
  'external: /api/admin/session-audits（裁判独立面，blackbox-api sessions only）',
  'legacy assisted mode only',
  'on session start',
  'until goal confirmed',
  'when a pending checkpoint is returned',
  'when completion is ready and the end-of-lesson exit ticket has not passed',
  'when control.shouldTriggerPeer = true',
  'when goal stage converges',
  'when learner profile related events arrive',
  'when lesson ends (enqueued asynchronously; the fast path does not await the LLM)',
  'when session ends',
  'when teaching phase starts',
]

describe('编排定义的展示层翻译词表', () => {
  it('每个 loopOver 原值都有中文（漏一个就会在图上露出英文标识）', () => {
    const missing = KNOWN_LOOPS.filter((raw) => loopText(raw) === raw)
    expect(missing).toEqual([])
  })

  it('每个 condition 原值都有中文', () => {
    const missing = KNOWN_CONDITIONS.filter((raw) => conditionText(raw) === raw)
    expect(missing).toEqual([])
  })

  it('循环对象译名保持「按…」句式，且不与原文混淆', () => {
    for (const raw of KNOWN_LOOPS) {
      const zh = loopText(raw)
      expect(zh).not.toBe(raw)
      expect(zh.startsWith('按')).toBe(true)
    }
  })

  it('未收录的原值原样返回（不编造、不吞掉）', () => {
    expect(loopText('brand-new-loop')).toBe('brand-new-loop')
    expect(conditionText('brand-new-condition')).toBe('brand-new-condition')
  })

  it('空值不产出占位串', () => {
    expect(loopText('')).toBe('')
    expect(loopText(null)).toBe('')
    expect(loopText(undefined)).toBe('')
    expect(conditionText(null)).toBe('')
  })
})

/* 2026-12-10 用户「抽屉页内容优化一下」：抽屉标题曾是机器码（control.checkpoint），
   副标题是整句契约原文——带 markdown 强调、英文结构括号、JSON 形状。 */
describe('字段描述的展示化：短名 / 结构清单 / markdown', () => {
  it('短名取第一句（在括号、花括号、逗号、冒号处截断）', () => {
    expect(fieldTitle('检查点（question/type/options/hint/correctOptionIds/expectedKeywords），间隔满足时可选输出'))
      .toBe('检查点')
    expect(fieldTitle('补充资料采集请求 {topic, query?}（每 session 至多一次）')).toBe('补充资料采集请求')
    expect(fieldTitle('课内温故逐点上报[{conceptKey|itemIndex, recall}]；记忆引擎据此更新')).toBe('课内温故逐点上报')
    expect(fieldTitle('是否触发伴学回合')).toBe('是否触发伴学回合')
  })

  it('短名先剥 markdown 强调，超长才截断；空描述回退到 fallback', () => {
    expect(fieldTitle('**代码确定性合成**的观测信号，非 LLM 产出')).toBe('代码确定性合成的观测信号')
    expect(fieldTitle('', 'profile-tone')).toBe('profile-tone')
    expect(fieldTitle('一二三四五六七八九十一二三四五六七八九十一二三四五')).toHaveLength(25)
  })

  it('纯英文字段名括号抽成结构清单，正文里不再残留', () => {
    const s = splitFieldStructure('检查点（question/type/options/hint），间隔满足时可选输出')
    expect(s.fields).toEqual(['question', 'type', 'options', 'hint'])
    expect(s.text).toBe('检查点，间隔满足时可选输出')
  })

  it('含中文说明的括号是注记，不拆成结构清单', () => {
    const s = splitFieldStructure('检查点（间隔满足时才产生）')
    expect(s.fields).toEqual([])
    expect(s.text).toBe('检查点（间隔满足时才产生）')
  })

  it('cleanFieldDescription 顺手剥掉 markdown 星号', () => {
    expect(cleanFieldDescription('**代码确定性合成**的观测信号')).toBe('代码确定性合成的观测信号')
  })
})
