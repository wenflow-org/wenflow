/**
 * 目标规划页共享的展示常量。
 *
 * 2026-12-14 从 V2GoalConversation.vue 抽出：入口子组件与会话主模板都需要同一份文案，
 * 单源放在这里避免拆文件后各写一份、改一处漏一处。
 */

/** 输入上限：后端 GOAL_INPUT_MAX_CHARS 是 4096，前端再收紧只会把「贴一段背景」截断，对齐后端 */
export const INPUT_MAX = 4096;

/** 双视图（初始态/会话态）各自渲染一份的错误条与输入提示，文案收成单源避免改一处漏一处 */
export const ATTACH_HINT = '添加资料：从资料库勾选、上传或拖入输入框';

export const SEND_SHORTCUT_HINT = 'Enter 发送 · Shift+Enter 换行';

/** 生成中发送键变成停止方块：补一句 hover 说明，纯图标按钮不靠自己猜 */
export const STOP_WAIT_HINT = '停止等待回复';

export const CLOSE_ESC_HINT = '关闭（Esc）';
