import { findRepeatedQuestionAfterAnswer } from '../question-loop-guard';

/**
 * 已答不推进守卫（修复批 19-①，F_LOOP u17 批 R critical 可复算杠杆）：
 * 学员实质性作答后教师原样重复同一问句 → 判「已答不推进」，引擎带修复指令重调一次。
 * 病历单：学员答对「失效策略是主因」后，教师对「最先该动的是哪个机制？」原样重复，
 * 学员开始自我怀疑。
 */
describe('findRepeatedQuestionAfterAnswer（已答不推进判定）', () => {
  it('病历单形态命中：学员实质作答后同一问句原样重复', () => {
    expect(findRepeatedQuestionAfterAnswer({
      priorTeacherReply: '三个刷新路径摆在这了。你觉得最先该动的是哪个机制？',
      learnerReply: '我觉得最先该动的是失效策略，因为 TTL 到了它自己就换了内容。',
      currentReply: '再想想——你觉得最先该动的是哪个机制？',
    })?.repeated).toContain('最先该动的是哪个机制');
  });

  it('豁免：短确认/反问不算「已答」→ 不判', () => {
    expect(findRepeatedQuestionAfterAnswer({
      priorTeacherReply: '你觉得最先该动的是哪个机制？',
      learnerReply: '嗯',
      currentReply: '你觉得最先该动的是哪个机制？',
    })).toBeNull();
    expect(findRepeatedQuestionAfterAnswer({
      priorTeacherReply: '你觉得哪个机制最先动？',
      learnerReply: '是失效策略吗？我不太确定。',
      currentReply: '你觉得哪个机制最先动？',
    })).toBeNull();
  });

  it('豁免：本轮没有重复问句（教师接住作答推进）→ 不判', () => {
    expect(findRepeatedQuestionAfterAnswer({
      priorTeacherReply: '你觉得最先该动的是哪个机制？',
      learnerReply: '最先该动的是失效策略，TTL 到了它自己就换内容。',
      currentReply: '对，失效策略先动——那 TTL 是谁设的，改动它会影响什么？',
    })).toBeNull();
  });

  it('开头两句之内再问一遍仍判（一句简短引导语不算反馈）', () => {
    expect(findRepeatedQuestionAfterAnswer({
      priorTeacherReply: '三个刷新路径摆在这了。你觉得最先该动的是哪个机制？',
      learnerReply: '我觉得最先该动的是失效策略，因为 TTL 到了它自己就换了内容。',
      currentReply: '我们再来一遍。你觉得最先该动的是哪个机制？',
    })?.repeated).toContain('最先该动的是哪个机制');
  });

  it('真实误报样本（全语料回放）：接住作答后再出同型新题', () => {
    const prior = '来一道新的，用这个判据自己走一遍：某细胞的有氧呼吸过程中检测到了 CO₂ 释放，但检测不到水生成。它至少进行到了哪个阶段、在哪个场所？';
    // 11-26 00:01:44：换了检测对象的新题，重复的只是题型通用问法
    expect(findRepeatedQuestionAfterAnswer({
      priorTeacherReply: prior,
      learnerReply: '检测到 CO2 说明第二阶段发生了；检测不到水说明第三阶段没发生。所以至少进行到了第二阶段，场所是线粒体基质。',
      currentReply: '对，这道答对了——CO₂ 释放把第二阶段钉在线粒体基质，水没出现说明第三阶段还没走到。你这次没用「检测到就说明」的直觉，而是按产物出现在哪几个阶段、取其中最后一步来判，这就是能带走的判据。\n\n再验一次，换个对象：某细胞的有氧呼吸过程中检测到了 [H]，但检测不到 CO₂ 释放。它至少进行到了哪个阶段、在哪个场所？',
    })).toBeNull();
    // 11-26 00:02:30：先判了学生的错答，再出一道换条件的题——修复重调反而把答过的旧题又问了一遍
    expect(findRepeatedQuestionAfterAnswer({
      priorTeacherReply: prior,
      learnerReply: '我的答案：A. 只进行到第一阶段，在细胞质基质',
      currentReply: '这块还没对上——你选的是「只到第一阶段」，但题干给的是 [H] 生成。\n\n关键在板上「[H] 的角色」那一行：它标的是两个阶段，不是一个。\n\n用这个判据再走一遍：某细胞的有氧呼吸过程中检测到了 CO₂ 释放，但检测不到 [H] 生成。它至少进行到了哪个阶段、在哪个场所？',
    })).toBeNull();
    // 11-26 14:00:43：学生重发了一句「开始吧」，讲解两段后才重新抛出同一个猜测题
    expect(findRepeatedQuestionAfterAnswer({
      priorTeacherReply: '那先猜一个：CO2 是在细胞质基质里放出来的，还是在线粒体基质里放出来的？猜错没关系，凭直觉说就行。',
      learnerReply: '开始吧，课件我扫过一遍，三个阶段的产物老是记混。',
      currentReply: '行，产物记混太常见了——三个阶段的产物长得像，光靠背容易串。\n\n先认认板上的三个部件：第一阶段 糖酵解、第二阶段 丙酮酸分解、第三阶段 [H]与氧结合。这三行就是本课要一格一格填的骨架，先只记名字和位置。\n\n那先猜一个：CO2 是在细胞质基质里放出来的，还是在线粒体基质里放出来的？猜错没关系，凭直觉说就行。',
    })).toBeNull();
  });

  it('空输入 → 不判', () => {
    expect(findRepeatedQuestionAfterAnswer({ priorTeacherReply: '', learnerReply: '', currentReply: '' })).toBeNull();
    expect(findRepeatedQuestionAfterAnswer({ priorTeacherReply: null, learnerReply: '答案', currentReply: '问句？' })).toBeNull();
  });
});
