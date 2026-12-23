/**
 * 真实数据接入层：把 mock admin 接到后端真实 API
 * 覆盖：执行日志、Skill 注册表、总览统计、用户、学习者模型、虚拟学习者、
 *       API 配置、动态、Prompt Lab、拓扑
 * 原则：每个域独立容错——单个端点失败只影响对应页面，不拖垮整个 live 模式
 *
 * 2026-12-14（Phase 3.1.2）：已按业务域拆分到 ./live/*.ts，本文件只保留 barrel。
 * 拆分映射：
 *   core.ts          全局加载/失败状态、timeAgo/errMsg/errRaw/shortId、跨域 TTL 与页面缓存
 *   traces.ts        执行日志 → TraceSpan、瀑布分页、日志筛选/详情
 *   overview.ts      总览全量读数、头部结论、执行日志页/侧栏共享读数
 *   skills.ts        Skill 注册表与失败来源透传
 *   learners.ts      用户 / 学习者模型 / 记忆痕迹 / 证据与预测校准
 *   virtuals.ts      虚拟学习者（列表、统计三态、创建/删除/详情）
 *   apiConfig.ts     API 配置
 *   orchestration.ts 协议视图 / 规则总览 / Skill 目录 / 拓扑
 *   platform.ts      注册开关 / 公告 / 运营待办 / 健康 / 侧栏角标
 *   loader.ts        渐进式 boot 加载与 demo 回退
 */
export * from './live/index';
