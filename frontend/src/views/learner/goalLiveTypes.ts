/** 目标规划会话的本地视图类型（从 useGoalLive.ts 拆出，原模块保留再导出以兼容调用方）。 */

export interface LiveMessage {
  role: 'user' | 'ai';
  content: string;
  time: string;
  failed?: boolean;
  id?: string;
  /** P2-14：随消息持久化的快捷补充选项（刷新/恢复后仍可点选） */
  quickReplies?: Array<{ text: string; icon?: string }>;
}

export interface LiveField {
  key: string;
  label: string;
  value: string;
  /** done=用户已确认；default=系统默认/推断（需校准）；todo=还没聊到 */
  status: 'done' | 'default' | 'todo';
  fresh?: boolean;
}
