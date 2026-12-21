/** 反馈域枚举 → 中文展示与时间格式（列表页 / 详情弹窗共用，R10 从 Feedback.vue 拆出） */
const STATUS_LABEL: Record<string, string> = { new: '待处理', triaged: '已分流', resolved: '已解决', dismissed: '已忽略' }

export const statusLabel = (s: string) => STATUS_LABEL[s] || s || '—'
export const statusBadge = (s: string) =>
  s === 'resolved' ? 'mk-badge--ok' : s === 'new' ? 'mk-badge--warn' : s === 'triaged' ? 'mk-badge--info' : 'mk-badge--muted'

/* ---------- 反馈域枚举 → 中文展示 ----------
   与 statusText.ts 同策略：未收录的值原样返回（不丢排障信息），原文一律进 title。
   节点 / 策略 / 难度适配 / UI 类型 / 原因标签此前把这些 snake_case 与内部 id 直接印在
   中文界面上。表是反馈域私有枚举；若其它页面也要读，再并入 statusText.ts。 */
const NODE_TEXT: Record<string, string> = {
  // agentId；名字对齐后端 agent-manifest（teaching-agent 的注册名是「教学 Agent」）
  'teaching-agent': '教学 Agent',
  'ai-teaching-agent': '教学 Agent',
  'ai-teaching': '教学 Agent',
  'goal-conversation': '目标对话',
  'goal-conversation-agent': '目标对话',
  'path-planning': '路径规划',
  'profile-learner-model-agent': '学习记录'
}
/* 教学策略枚举单源 = 后端 pedagogy.config / teaching-strategy-selector 的 8 类；
   末两条是早期与演示数据里的策略名，出现时也要读得懂 */
const STRATEGY_TEXT: Record<string, string> = {
  explain: '讲解',
  demonstrate: '示范',
  scaffold: '引导',
  drill: '练习',
  diagnose: '诊断',
  feedback: '反馈',
  motivate: '激励',
  reflect: '反思',
  socratic: '启发提问',
  direct: '直接讲解'
}
const DIFFICULTY_FIT_TEXT: Record<string, string> = {
  too_easy: '偏简单',
  appropriate: '合适',
  // 旧数据里写作 fit（与 Learning 侧的 difficulty-change 映射并存），与 appropriate 同义
  fit: '合适',
  too_hard: '偏难'
}
/* uiType = 采集这条反馈的界面；后端写入值带 v1 版本后缀 */
const UI_TYPE_TEXT: Record<string, string> = {
  'session-report-v1': '课后报告',
  'message-thumbs-v1': '消息点赞',
  lesson: '课堂',
  summary: '总结',
  review: '复习'
}
/* 原因标签：单源 = 学习者端 SessionFeedbackPanel 的 reasonOptions（大写枚举）；后端该字段
   是自由字符串数组，历史与演示数据里另有小写自由值，一并收录 */
const REASON_TEXT: Record<string, string> = {
  inaccurate_content: '内容不准确',
  unclear_explanation: '解释不清',
  pace_mismatch: '节奏不合适',
  difficulty_mismatch: '难度不合适',
  checkpoint_issue: '理解检查有问题',
  other: '其他',
  content_unclear: '内容不清',
  pace_too_fast: '节奏太快',
  too_fast: '节奏太快',
  need_examples: '需要示例'
}

function dictText(dict: Record<string, string>, raw: string | null | undefined): string {
  const v = String(raw || '')
  return dict[v.toLowerCase()] || v
}
export const agentText = (v: string) => dictText(NODE_TEXT, v)
export const strategyText = (v: string) => dictText(STRATEGY_TEXT, v)
export const difficultyFitText = (v: string) => dictText(DIFFICULTY_FIT_TEXT, v)
export const uiTypeText = (v: string) => dictText(UI_TYPE_TEXT, v)
export const reasonText = (v: string) => dictText(REASON_TEXT, v)

/** 绝对时间（反馈列表/弹窗只有相对时间，无法回溯核对；审核 #169）：YYYY-MM-DD HH:mm */
export function fmtDateTime(iso: string): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '—'
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}
