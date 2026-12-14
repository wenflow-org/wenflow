/** 会话工作区共享文案常量（避免子域与主组合式互相 import 造成循环依赖）。 */
export const CLASSROOM_EMPTY_TEXT = '该课堂暂未记录可展示消息。'
export const PATH_NOT_READY_TITLE = '路径尚未准备好启动教学'
export const BLACKBOX_CONTROL_BLOCK = '黑盒模式不提供手动操作'
/** 终态下「推进」类动作的禁用原因（单步 / 自动两处共用，同文件复读由 R6 治理） */
export const TERMINAL_STEP_BLOCK = '课堂已结束，不能继续推进'
export const FRICTION_LABEL: Record<string, string> = { none: '无', low: '低', normal: '正常', high: '高', stress_test: '压力测试' }
