/**
 * 课堂只读预览抽屉「后续行动」去重（2026-12-21 用户走查）。
 * 真实同型数据：本机虚拟学习者陈宇的已完成正课（title 用二维箭头…）——后端
 * normalizeSummaryConstants 把 actionPlan 确定性合成为编号多行 practiceAdvice，
 * 抽屉旧实现做整串 trim 精确比较，命不中 → 3 条练习建议在「后续行动」里又出现一遍。
 */
import { describe, expect, it } from 'vitest'
import { canonicalAdviceItem, splitPracticeAdvice, uniqueExtraActions } from '../learnerWrapupActions'

const REAL_PRACTICE_ADVICE = [
  '1. 下节课开场先判这个现场：(1,0)、(0,1)、(1,1)、(2,1) 里把 (1,1) 换成 (2,2)，秩会变吗？',
  '2. 拿一组三个三维向量，先画箭头猜独立方向个数，再用初等行变换算秩，对照两边是否一致。',
  '3. 把「β 能被 α₁、α₂ 凑出」写成 β=k₁α₁+k₂α₂，自己给一组数并解出具体系数。',
].join('\n')

const REAL_ACTION_PLAN = [
  '待验证：你回头想想，这套「数方向」的画面，跟你之前算矩阵、解方程组时的哪一步能对上？',
  '下节课开场先判这个现场：(1,0)、(0,1)、(1,1)、(2,1) 里把 (1,1) 换成 (2,2)，秩会变吗？',
  '拿一组三个三维向量，先画箭头猜独立方向个数，再用初等行变换算秩，对照两边是否一致。',
  '把「β 能被 α₁、α₂ 凑出」写成 β=k₁α₁+k₂α₂，自己给一组数并解出具体系数。',
]

describe('uniqueExtraActions · 练习建议 ↔ 后续行动 去重', () => {
  it('真实同型 wrapup：编号多行 practiceAdvice 从 actionPlan 合成 → 只留独有的「待验证」一条', () => {
    const out = uniqueExtraActions({
      practiceAdvice: REAL_PRACTICE_ADVICE,
      keyTakeaways: [
        '秩数的是独立方向的个数，不是箭头的个数：D 组四支箭头秩仍是 2。',
        '判断线性相关不必先背定义，看能不能用其余几支按系数拼出它就行。',
        '系数是几就沿原方向拉长几倍，为负掉头，为零等于没参与。',
      ],
      actionPlan: REAL_ACTION_PLAN,
    })
    expect(out).toEqual([REAL_ACTION_PLAN[0]])
    expect(out[0]).toContain('待验证')
  })

  it('编号样式差异（1. / 1、 / （2） / ② / - ）与行首粗体都能按条目命中', () => {
    const advice = [
      '1. 先把错题按概念归类。',
      '2、给每类写一句错因。',
      '（3）隔天重做一遍。',
      '④ 最后口述解题步骤。',
      '- 把结论讲给同学听。',
      '**6.** 留一道变式题明天做。',
    ].join('\n')
    const plan = [
      '先把错题按概念归类。',
      '给每类写一句错因。',
      '隔天重做一遍。',
      '最后口述解题步骤。',
      '把结论讲给同学听。',
      '留一道变式题明天做。',
      '明天课前把错题本带来。',
    ]
    expect(splitPracticeAdvice(advice)).toEqual([
      '先把错题按概念归类。', '给每类写一句错因。', '隔天重做一遍。',
      '最后口述解题步骤。', '把结论讲给同学听。', '留一道变式题明天做。',
    ])
    expect(uniqueExtraActions({ practiceAdvice: advice, actionPlan: plan })).toEqual(['明天课前把错题本带来。'])
  })

  it('标点 / 全半角 / 空白 / 多行 / 模板前缀差异仍判为同一条', () => {
    const plan = [
      '每天练  5 分钟，把 3 道题做完',
      '复习「基线条件」',
      '把今天学到的内容写成一句话总结。',
    ]
    const advice = [
      '练习建议：1. 每天练 5 分钟, 把 3 道题做完；',
      '2. 复习“基线条件”。',
      '3. 把今天学到的内容写成一句话总结',
    ].join('\n')
    expect(uniqueExtraActions({ practiceAdvice: advice, actionPlan: plan })).toEqual([])
  })

  it('keyTakeaways 已展示过的 actionPlan 条目也不再进「后续行动」', () => {
    const out = uniqueExtraActions({
      practiceAdvice: '',
      keyTakeaways: ['记住基线条件。'],
      actionPlan: ['记住基线条件', '写三行递归并手推一遍'],
    })
    expect(out).toEqual(['写三行递归并手推一遍'])
  })

  it('actionPlan 自身的重复条目（含编号差异）只保留首次出现；独有条目保持原顺序与原文', () => {
    const out = uniqueExtraActions({
      practiceAdvice: '',
      keyTakeaways: [],
      actionPlan: ['1. 明天复述一遍。', '明天复述一遍', '重做第 3 题。', '重做第 3 题'],
    })
    expect(out).toEqual(['1. 明天复述一遍。', '重做第 3 题。'])
  })

  it('极短且不同的建议不被误吞（包含匹配有 6 字门槛）', () => {
    const out = uniqueExtraActions({ practiceAdvice: '多练习。', keyTakeaways: [], actionPlan: ['多练。', '多练习。'] })
    expect(out).toEqual(['多练。'])
  })

  it('canonical：空串、纯编号、纯标点都得空串，不会参与匹配', () => {
    expect(canonicalAdviceItem('')).toBe('')
    expect(canonicalAdviceItem('3. ')).toBe('')
    expect(canonicalAdviceItem('——')).toBe('')
    expect(splitPracticeAdvice('1. \n\n2.  ')).toEqual([])
  })
})
