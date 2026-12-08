/**
 * awaitingLearnerResponse 与「本轮已采纳回答」的互斥（2026-12-08 五案例 E2E 实证）。
 *
 * 病根（英语案例 teaching_user_8dc45f13…，第 13 轮）：
 *   老师正文：「对，这道答对了——你把最关键的那一步走对了……」
 *   模型 control.awaitingLearnerResponse：true
 *   pendingCheckpoint：null（已消费）
 * → 收束入口 FINALIZATION_OPEN_QUESTION 409，但此刻没有任何题可答，学员点「完成任务」
 *   只能被拒绝。真人只能关页面走 abandoned 豁免。
 *
 * 判据（两件客观事实的合取）：本轮确实采纳了作答 + 回复里没有新的开放请求。
 * 老师答对后接着问新问题时，第二条不成立，等待态照常保留——不能把正常追问一起抹掉。
 */
import { resolveAwaitingLearnerResponse } from '../teaching-closure';

describe('resolveAwaitingLearnerResponse', () => {
  it('模型没声明在等 → 一律 false（与是否采纳无关）', () => {
    expect(resolveAwaitingLearnerResponse({
      declaredAwaiting: false,
      acceptedAnswerThisTurn: true,
      reply: '你说说看，下一步该动哪里？',
    })).toBe(false);
  });

  it('采纳了作答 + 回复不问任何东西 → 清掉等待态（本次修复的病灶）', () => {
    expect(resolveAwaitingLearnerResponse({
      declaredAwaiting: true,
      acceptedAnswerThisTurn: true,
      reply: '对，这道答对了——你把最关键的那一步走对了：先看 written 前面有没有 be。'
        + '顺带记一句：written by the intern 整块是挂在 report 身上的后置修饰，主干是 The report was rejected。',
    })).toBe(false);
  });

  it('采纳了作答但接着问新问题 → 保留等待态（不能把正常追问一起抹掉）', () => {
    expect(resolveAwaitingLearnerResponse({
      declaredAwaiting: true,
      acceptedAnswerThisTurn: true,
      reply: '对，这道答对了。那换个条件：如果 C 与 D 之间也有摩擦，整体法的受力图上会多出哪一项？',
    })).toBe(true);
  });

  it('采纳了作答但要求学员交付（祈使句）→ 保留等待态', () => {
    expect(resolveAwaitingLearnerResponse({
      declaredAwaiting: true,
      acceptedAnswerThisTurn: true,
      reply: '对，这道答对了。把你刚才那句话写成一句结论发给我。',
    })).toBe(true);
  });

  it('没采纳作答（本轮不是作答回合）→ 保留模型声明', () => {
    expect(resolveAwaitingLearnerResponse({
      declaredAwaiting: true,
      acceptedAnswerThisTurn: false,
      reply: '这一段的机制我讲完了，你先记住这个顺序。',
    })).toBe(true);
  });

  it('作答被判错（未采纳）→ 保留等待态，等学员重答', () => {
    expect(resolveAwaitingLearnerResponse({
      declaredAwaiting: true,
      acceptedAnswerThisTurn: false,
      reply: '这块还没对上——你说的是结论，中间那一步没走。',
    })).toBe(true);
  });

  /**
   * 口语反问（「对不对？」）仍按「有问号 = 可能还在要东西」保留等待态。
   * 这是**故意**偏保守：口径与 detectTrailingQuestion 一致（含任意问号即计），
   * 多判只会退回旧行为；真要收口，收束入口还有 completionDeferrals 上限与
   * waiveOpenQuestion（学员明确确认）两条兜底，不会因此焊死。
   */
  it('末句带问号（哪怕是口语反问）→ 保留等待态', () => {
    expect(resolveAwaitingLearnerResponse({
      declaredAwaiting: true,
      acceptedAnswerThisTurn: true,
      reply: '对，这道答对了，这个顺序是对的，对不对？接下来你自己往下走就行。',
    })).toBe(true);
  });

  it('回复为空但已采纳作答 → 清掉等待态（无正文即无请求）', () => {
    expect(resolveAwaitingLearnerResponse({
      declaredAwaiting: true,
      acceptedAnswerThisTurn: true,
      reply: '',
    })).toBe(false);
  });
});