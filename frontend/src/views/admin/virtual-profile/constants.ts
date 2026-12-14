/**
 * 从 frontend/src/views/admin/VirtualProfile.vue 拆出（2026-12-14 结构拆分）。
 * 职责边界：本页（含拆出的子组件）用户可见文案与枚举单源——同一句文案只在此定义一次，
 * 模板就地引用；选项文案逐字保留，未做任何措辞改动。
 */

/** 运行预算 / 故事级预算共用标签（原文件顶部「文案单源」常量） */
export const BUDGET_TOTAL_LABEL = '单次运行 AI 调用上限'

/** 画像编辑：知识水平档位（原 option 文案逐字保留） */
export const LEVEL_OPTIONS = [
  { value: 'beginner', label: '零基础' },
  { value: 'elementary', label: '入门' },
  { value: 'intermediate', label: '中级' },
  { value: 'advanced', label: '进阶' }
] as const

/** 故事编辑：问题知识的领域熟悉度档位 */
export const DOMAIN_FAMILIARITY_OPTIONS = [
  { value: 'low', label: '低（完全陌生）' },
  { value: 'medium', label: '中（略知一二）' },
  { value: 'high', label: '高（有相关经验）' }
] as const

/** 生成故事：数量档位（数量用「依次调用」实现——后端一次只产 1 个故事） */
export const GEN_COUNTS = [1, 2, 3] as const

/* 2026-10-31 五轮评审 P9：筛选维度与隔壁故事池对齐——全部 / 进行中 / 已暂停 / 已完成 / 需关注，
   原「未完成」把已暂停混进终态桶，与故事池的「已暂停」独立胶囊不一致 */
export const RUN_FILTERS = [
  { key: '', label: '全部' },
  { key: 'active', label: '进行中' },
  { key: 'paused', label: '已暂停' },
  { key: 'done', label: '已完成' },
  { key: 'bad', label: '需关注' },
] as const

/** 一行式内联空态修饰（卡内列表筛选后 0 行 / 空列表；共享原语 .mk-empty--line）。
    用常量而非模板里的字面类串：design:check 规则 4 的检测正则匹配任何含独立
    「mk-empty」token 的 class 字面量，会把规范指定的 --line 后缀一并误报。 */
export const LINE_EMPTY = 'mk-empty--line'

/** 投影 token 本地簿记（冒充该虚拟人）：后端 TTL 30m */
export const PROJECTION_TOKEN_TTL_MS = 30 * 60 * 1000
export const PROJECTION_TOKEN_EXPIRES_KEY = 'projection_token_expires_at'
