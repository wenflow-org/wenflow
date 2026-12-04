/**
 * 「从这继续」的恢复分流（2026-12-05 课堂走查 P0）。
 *
 * 实录：老师已经回完「评价词 + 追问」，学生退出再进来点「从这继续」，系统又起了一轮
 * LLM 回合，于是第二条教师气泡凭空长出来，和前一条复读同一个例子，甚至前一条说
 * 「正好点到要害」、后一条改口「只说到一半」。
 *
 * 根因不是提示词，是入口被写死成「一点就续讲」：不管上次停在会话的哪一步，都发一次
 * resume-continue。恢复必须按**会话末尾的真实状态**分流，四种状态四种行为：
 *
 * | 会话末尾                     | 行为                                   | 调 LLM |
 * |------------------------------|----------------------------------------|--------|
 * | 完整的教师消息               | 收起提示、滚到底、聚焦输入框           | 否     |
 * | 未获回复的学习者消息         | 续跑这一轮的教师回复                   | 是     |
 * | 半截/中断的教师消息          | 原地覆盖重生成这一条，不叠第二条气泡   | 是     |
 * | 已进入总结/已完成/放弃终态   | 落回终态视图，不弹续学条               | 否     |
 *
 * 判定只看消息的结构（role / failed / incomplete）与终态标志，不做任何文案匹配：
 * 回复长短、有没有问号、结尾有没有标点都不参与——那些都是猜。
 */

export type ResumeActionKind = 'idle' | 'retry' | 'continue' | 'overwrite' | 'terminal';

export interface ResumeAction {
  kind: ResumeActionKind;
  /** overwrite：被覆盖的那条半截教师气泡在原列表里的下标 */
  index?: number;
}

interface ResumeMsgLike {
  role: 'ai' | 'user';
  text?: string;
  /** 失败占位气泡：不是老师说过的话，不参与「末尾是什么」的判定 */
  failed?: boolean;
  /** 点过「停止」或流式中断留下的半截教师回复 */
  incomplete?: boolean;
}

export function classifyResume(params: {
  messages: ReadonlyArray<ResumeMsgLike>;
  /** 已结算/总结浮层已出 */
  completed: boolean;
  /** 结算在途（自动关课 + wrapup，可达数十秒） */
  finalizing: boolean;
}): ResumeAction {
  // 终态优先：结算中/已结算时续讲只会打出面板背后的幽灵回合
  if (params.completed || params.finalizing) return { kind: 'terminal' };

  const messages = params.messages;
  let idx = messages.length - 1;
  // 末尾如果是失败占位气泡，说明「这一轮没送达」。它前面是学习者消息 →
  // 该重发那条，而不是让老师凭空接话（续讲会对着服务端根本没收到的问题作答）。
  const failedTail = idx >= 0 && messages[idx].failed === true;
  while (idx >= 0 && messages[idx].failed) idx -= 1;
  if (idx < 0) return { kind: 'idle' };

  const last = messages[idx];
  if (last.role === 'user') return { kind: failedTail ? 'retry' : 'continue' };
  if (last.incomplete) return { kind: 'overwrite', index: idx };
  // 末尾是一条完整的教师消息 ⇒ 轮到学生了。任何请求都是替学生发言。
  return { kind: 'idle' };
}
