/**
 * Admin 控制台：场景清单（侧栏单一数据源）
 *
 * 2026-10-27 用户「账号与接入组不要了，组内页面移到运营」：导航收成 5 组 + 置顶
 * （运营 → 学习 → 仿真 → Skill → 观测与排查）；撤掉第 6 组，模型与接入 /
 * 用户账号并入「运营」组（组内追加在运营中心之后）；访问与注册同日再并入运营中心宿主 tab。
 * 组内条目按运营日循环排列：总览看待办 → 运营中心处置 → 回到业务域核对。
 * 场景 id 与 URL 一律未改（改名只动 label/group），旧深链与书签继续可达。
 *
 * 后续时间线（只列改变分组/页签归属的裁决）：
 * - 2026-11-01：模型与接入 + 原运营中心系统运维页签合并为「系统设置」；Prompt 评估独立页下线。
 * - 2026-11-09：运营中心「运营待办」空壳页签下线，反馈成为默认落点，四张读数卡兼作页签入口。
 * - 2026-11-11：系统设置「运维工具」页签下线，事件投递处置并入健康中心。
 * - 2026-12-17：运维工具从「观测排查」侧栏收起，暂放回「系统设置」页签（?tab=tools）；
 *   旧 /admin/ops-tools 改投系统设置，人工处置入口不再单列。
 * - 2026-12-21：新增「答案暴露日志」只读页（C7；GET /api/admin/ops/answer-exposure-logs，
 *   支持 userId/pathId/sessionId/limit 过滤；只读元数据/hash/诊断，不含学习者原文）。
 *
 * 当前分组归属（2026-12-03 频率重排）：
 * - 置顶：平台总览 / 运营中心（待办入口，与总览并列）
 * - 学习业务：目标对话 / 学习路径 / 教学会话 / 学习状态 / 复习积压（跨用户待复习榜）
 * - 仿真评测：学习者卡库（输入）/ 虚拟学习者（运行态）/ 会话评审报告（产出）
 * - 引擎编排：字段流转 / Skill 目录
 * - 观测排查：健康中心 / 执行日志 / 答案暴露日志 / 成本分析
 * - 系统与安全：用户账号 / 审计日志 / 系统设置（外部接入、联网搜索、运维工具在页签内）
 *
 * 已下线场景（URL 由 router 改投，不占侧栏）：feedback / ops-achievements / messages /
 * session-security / access-control / ops-center / batch-experiments / prompt-eval /
 * addons（2026-12-06 页签下线，联网搜索并入模型与外部接入）/ skill-workbench（隐藏二级页）。
 */

import type { Component } from 'vue'
import {
  Activity, BookOpen, CircleDollarSign, ClipboardCheck, Eye, FlaskConical, HeartPulse, History, IdCard,
  LayoutDashboard, Megaphone, MessagesSquare, Route, ScrollText, Settings,
  ShieldCheck, Sparkles, Target, Users, Workflow,
} from 'lucide-vue-next'

export interface AdminSceneDef {
  id: string
  label: string
  group: string
  /** 窄屏（≤860px）折叠为 64px 图标栏时显示的单字图标 */
  glyph: string
  /** 线性图标（侧栏条目 17px + 文字；折叠轨同用） */
  icon: Component
  /** 可选静态徽章；live 模式由 Shell 用真实计数覆盖 */
  badge?: string
  /** 置顶独立入口：渲染在分组上方（平台总览 = 驾驶舱入口） */
  pinned?: boolean
  /** 隐藏场景：不进侧栏/分组，仅供顶栏帮助按钮跳转与页头标题回显（如运营术语表） */
  hidden?: boolean
  /** 检索词：顶栏页面搜索除 label/组名外也匹配这里（搜「密钥」「日志」可直达） */
  keywords?: string[]
}

export const ADMIN_SCENES: AdminSceneDef[] = [
  { id: 'overview', label: '平台总览', group: '总览', glyph: '览', icon: LayoutDashboard, pinned: true, keywords: ['驾驶舱', '待办', '健康'] },
  // 隐藏场景：壳层帮助按钮（CircleHelp）跳 /admin/glossary，不占侧栏席位
  { id: 'glossary', label: '运营术语表', group: '帮助', glyph: '术', icon: BookOpen, hidden: true, keywords: ['术语', '名词'] },
  // 运营中心 = 待办入口，不是业务域：与平台总览并列置顶，避免「运营组 → 运营中心」同名串台
  // 2026-12-16：运营中心新增「平台方向」页签（开放专题包）。检索词同步登记，否则顶栏搜索
  // 「平台方向 / 专题包」没有任何页面命中——页签存在但只能靠点进运营中心才看得到。
  { id: 'ops-hub', label: '运营中心', group: '总览', glyph: '营', icon: Megaphone, pinned: true, keywords: ['待办', '反馈', '成就', '公告', '站内通知', '平台方向', '专题包'] },
  // 学习业务：按学习流程排列；账号管理归「系统与安全」，不混进学习流程
  { id: 'goal-conversations', label: '目标对话', group: '学习业务', glyph: '话', icon: Target, keywords: ['目标', '对话', '澄清'] },
  { id: 'learning-paths', label: '学习路径', group: '学习业务', glyph: '径', icon: Route, keywords: ['路径', '生成', '失败'] },
  { id: 'teaching-sessions', label: '教学会话', group: '学习业务', glyph: '教', icon: MessagesSquare, keywords: ['课堂', '会话', '评估', 'audit', '审计', '裁判', '评审'] },
  { id: 'learner-state', label: '学习状态', group: '学习业务', glyph: '态', icon: Activity, keywords: ['学习者', '干预', '疲劳', '风险', '画像', 'profile', '证据', '预测'] },
  // 复习积压：按用户汇总的跨用户待复习榜；单用户明细在学习者详情「记忆与复习」页签
  { id: 'memory-review', label: '复习积压', group: '学习业务', glyph: '忆', icon: History, keywords: ['复习', '积压', '到期', '记忆'] },
  // 仿真评测：输入（卡库）→ 运行（虚拟学习者）→ 产出（评审报告）
  { id: 'virtual-learner-cards', label: '学习者卡库', group: '仿真评测', glyph: '卡', icon: IdCard, keywords: ['卡库', '角色卡', '身份池', 'persona', '金标'] },
  { id: 'virtual-learners', label: '虚拟学习者', group: '仿真评测', glyph: '拟', icon: FlaskConical, keywords: ['仿真', '实例', '故事', 'simulation', '黑盒', '辅助模拟', '裁判', '评审', 'referee', 'judge'] },
  { id: 'session-audit', label: '会话评审报告', group: '仿真评测', glyph: '评', icon: ClipboardCheck, keywords: ['裁判', '评审', '角色保真', '审计', '报告', 'referee', 'audit'] },
  // 引擎编排：字段流转（管线/字段路由）+ Skill 目录；插件已并入系统设置页签
  { id: 'orchestrator', label: '字段流转', group: '引擎编排', glyph: '流', icon: Workflow, keywords: ['编排', '管线', '字段路由', '旅程'] },
  { id: 'skills', label: 'Skill 目录', group: '引擎编排', glyph: '能', icon: Sparkles, keywords: ['技能', '目录', '模型路由', 'skill', '成功率', '试跑'] },
  // 观测排查：健康中心先给结论，再下钻日志与成本
  { id: 'health-center', label: '健康中心', group: '观测排查', glyph: '康', icon: HeartPulse, keywords: ['健康', '检查', '一致性', '漂移'] },
  { id: 'execution-logs', label: '执行日志', group: '观测排查', glyph: '志', icon: ScrollText, keywords: ['日志', '失败', '链路', '调用'] },
  // C7 答案暴露日志（只读）：按 userId/pathId/sessionId 过滤回答暴露判定元数据（不含学习者原文）
  { id: 'answer-exposure-logs', label: '答案暴露日志', group: '观测排查', glyph: '曝', icon: Eye, keywords: ['答案暴露', '暴露日志', 'answer exposure', 'exposure', '语义裁判', '泄题', '词面重合'] },
  { id: 'token-cost', label: '成本分析', group: '观测排查', glyph: '费', icon: CircleDollarSign, keywords: ['成本', 'Token', '用量', '单价'] },
  // 系统与安全：账号 → 审计 → 设置（设置内含外部接入、联网搜索与运维工具）
  { id: 'people', label: '用户账号', group: '系统与安全', glyph: '人', icon: Users, keywords: ['用户', '账号', '角色', '密码', '注册', '访问'] },
  { id: 'audit-logs', label: '审计日志', group: '系统与安全', glyph: '审', icon: ShieldCheck, keywords: ['审计', '登录', '操作记录'] },
  // 2026-12-17：运维工具从侧栏收起，暂放「系统设置」页签 tools；检索词随页一起挂到本场景，
  // 顶栏搜索命中后由 Shell 的 SEARCH_TAB_TARGETS 带 ?tab=tools 直达（旧 /admin/ops-tools 路由改投）。
  { id: 'system-settings', label: '系统设置', group: '系统与安全', glyph: '设', icon: Settings, keywords: ['密钥', '上游', '单价', '模型', '导出', '会话安全', '外部接入', '联网搜索', '运维工具', '后台任务', '任务队列', '队列', '重排', '重新排队', '取消任务', '结算', '重试', 'finalization', 'retry'] }
]
