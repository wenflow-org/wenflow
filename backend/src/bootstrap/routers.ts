/**
 * API 路由注册（架构审计 §5 行动 #3：index.ts 拆分）
 *
 * 职责：集中注册全部业务路由与挂载顺序。约定：
 * - 具体路由必须在通用路由之前注册（/api/admin 平台路由在 devtools/platform 之前）；
 * - admin 路由统一走五重中间件链（access-restrict + auth + role + audit + acp-context）；
 * - 用户投影授权由 authWithProjectionGrant 显式开放；账户与密钥类端点要求本人会话。
 */
import type express from 'express';
import authRoutes from '../routes/auth';
import learningRoutes from '../routes/learning';
import userRoutes from '../routes/users';
import stateTrackingRoutes from '../routes/state-tracking.routes';
import achievementsRoutes from '../routes/achievements';
import metricsRoutes from '../routes/metrics';
import goalConversationRoutes from '../routes/goal-conversation';
import materialsRoutes from '../routes/materials.routes';
import topicPacksPublicRoutes from '../routes/topic-packs.routes';
import agentsRoutes from '../routes/agents';
import adaptiveGuidanceRoutes from '../routes/adaptive-guidance.routes';
import adminAuthRoutes from '../routes/admin-auth';
import adminApiConfigRoutes from '../routes/admin/api-config';
import adminSkillsRoutes from '../routes/admin/skills';
import adminFieldRoutingsRoutes from '../routes/admin/field-routings';
import adminAgentPromptsRoutes from '../routes/admin/agent-prompts';
import adminRuntimeDefinitionsRoutes from '../routes/admin/runtime-definitions';
import promptLabRoutes from '../routes/prompt-lab';
import adminPromptOpsRoutes from '../routes/admin/prompt-ops';
import adminSkillModelConfigsRoutes from '../routes/admin/skill-model-configs';
import adminPlatformRoutes from '../routes/admin/platform';
import adminGoalConversationsRoutes from '../routes/admin/goal-conversations';
import adminUsersRoutes from '../routes/admin/users';
import adminSessionsRoutes from '../routes/admin/sessions';
import adminAuditLogsRoutes from '../routes/admin/audit-logs';
import adminLearnerModelsRoutes from '../routes/admin/profile-learner-models';
import adminMemoryTracesRoutes from '../routes/admin/memory-traces';
import adminMemoryReviewRoutes from '../routes/admin/memory-review';
import adminContentReviewRoutes from '../routes/admin/content-review';
import adminOpsObservabilityRoutes from '../routes/admin/ops-observability';
import adminAnnouncementsRoutes from '../routes/admin/announcements';
import announcementsRoutes from '../routes/announcements';
import adminVirtualLearnersRoutes from '../routes/admin/virtual-learners';
import adminPresetsRoutes from '../routes/admin/presets';
import adminSessionAuditsRoutes from '../routes/admin/session-audits';
import adminModelRegistryRoutes from '../routes/admin/model-registry';
import adminModelProvidersRoutes from '../routes/admin/model-providers';
import adminInfraModelsRoutes from '../routes/admin/infra-models';
import adminSessionConsoleRoutes from '../routes/admin/session-console';
import adminProjectionAccessGrantsRoutes from '../routes/admin/projection-access-grants';
import adminFeedbackRoutes from '../routes/admin/feedback';
import adminMcpRoutes from '../routes/admin/mcp';
import adminPluginsRoutes from '../routes/admin/plugins';
import adminHealthCenterRoutes from '../routes/admin/health-center';
import adminGlossaryRoutes from '../routes/admin/glossary';
import adminDevtoolsRoutes from '../routes/admin/devtools';
import adminAchievementsRoutes from '../routes/admin/achievements';
import adminLearningContentRoutes from '../routes/admin/learning-content';
import adminExportRoutes from '../routes/admin/export';
import adminTokenCostRoutes from '../routes/admin/token-cost';
import adminTopicPacksRoutes from '../routes/admin/topic-packs';
import adminNotificationsRoutes from '../routes/admin/notifications';
import notificationsRoutes from '../routes/notifications';
import aiTeachingRoutes from '../routes/ai-teaching.routes';
import feedbackRoutes from '../routes/feedback';
import configRoutes from '../routes/config';

// 用户自定义路由
import userAgentsRoutes from '../routes/user-agents';
import userSkillsRoutes from '../routes/user-skills';
import userApiConfigRoutes from '../routes/user-api-config';
import userAgentModelConfigsRoutes from '../routes/user-agent-model-configs';
import userMcpRoutes from '../routes/user-mcp';
import userDeveloperRoutes from '../routes/user-developer';
import { acpContextMiddleware } from '../middleware/acp-context.middleware';
import { adminAuthMiddleware, authMiddleware, authWithProjectionGrant } from '../middleware/auth.middleware';
import { adminMiddleware } from '../middleware/admin.middleware';
import { adminAccessRestrictMiddleware } from '../middleware/admin-access-restrict.middleware';
import { adminAuditMiddleware } from '../middleware/admin-audit.middleware';
import { rejectProjectionAccess } from '../middleware/projection-access.middleware';

export function registerRoutes(app: express.Express): void {
  // API 文档入口
  app.get('/api', (req, res) => {
    res.json({
      message: 'WenFlow API - Gateway',
      version: '2.0.0',
      architecture: 'Agent-Driven + Dynamic Navigation',
      authentication: 'JWT Bearer Token',
      endpoints: {
        health: '/health',
        liveness: '/livez',
        readiness: '/readyz',
        api: '/api',
        auth: '/api/auth',
        users: '/api/users',
        learning: '/api/learning',
        goalConversation: '/api/goal-conversation',
        state: '/api/state',
        achievements: '/api/achievements',
        metrics: '/api/metrics',
        agents: '/api/agents',
        feedback: '/api/feedback',
        userCustom: {
          agents: '/api/user/agents',
          skills: '/api/user/skills',
          apiConfig: '/api/user/api-config',
          mcp: '/api/user/mcp',
          developer: '/api/user/developer'
        }
      },
      agents: {
        'skill:path-planning': '学习路径规划',
        'teaching-agent': 'AI授课编排',
        'skill:profile-learner-model': '学习者画像与状态中心'
      },
      skills: [
        'path-task-design',
        'profile-adaptive-copy',
        'profile-lesson-enrich'
      ]
    });
  });

  // 路由注册
  const dashboardProjectionAuth = authWithProjectionGrant({
    dashboardReadPaths: [
      '/stats',
      '/paths',
      '/current',
      '/copy',
      '/me',
      '/me/learner-center',
      '/me/sessions',
      '/sessions/active',
      '/sessions/history',
      '/sessions/:sessionId/detail',
      '/tasks/:taskId/evaluation/latest'
    ]
  });

  const directUserSessionOnly = rejectProjectionAccess('投影视角不允许访问账户、密钥或开发者配置');

  // Platform 层路由 - 核心学习功能（平台内部调用）
  app.use('/api/learning', dashboardProjectionAuth, acpContextMiddleware('platform'), learningRoutes);
  app.use('/api/state', dashboardProjectionAuth, acpContextMiddleware('platform'), stateTrackingRoutes);
  app.use('/api/achievements', dashboardProjectionAuth, acpContextMiddleware('platform'), achievementsRoutes);
  app.use('/api/metrics', authMiddleware, acpContextMiddleware('platform'), metricsRoutes);
  // 用户端公告（登录即可见，无平台策略限制）
  app.use('/api/announcements', authMiddleware, announcementsRoutes);

  // 仅在显式授权的用户路由开放 access-grant；未配置路由默认由 authMiddleware 拒绝。
  const fullProjectionAuth = authWithProjectionGrant();
  app.use('/api/goal-conversation', fullProjectionAuth, acpContextMiddleware('user'), goalConversationRoutes);

  // 上传资料路由（用户侧调用；只支持文本型文档，扫描件/老格式在接口层拒收并告知）
  app.use('/api/materials', fullProjectionAuth, acpContextMiddleware('user'), materialsRoutes);

  // 开放专题包入口（用户侧只读：专题元信息 + 资料 chips；安全子集见 routes/topic-packs.routes.ts）
  app.use('/api/topic-packs', fullProjectionAuth, acpContextMiddleware('user'), topicPacksPublicRoutes);

  // 其他路由（保持原有认证）
  // 注意：具体路由必须在通用路由之前注册！
  app.use('/api/auth', authRoutes);
  // 公共配置路由（不需要认证，用于获取模型列表等）
  app.use('/api/config', configRoutes);
  // 管理员登录路由（应用本地访问限制中间件）
  app.use('/api/admin-auth', adminAccessRestrictMiddleware, adminAuthRoutes);
  const adminRouteMiddleware = [adminAccessRestrictMiddleware, adminAuthMiddleware, adminMiddleware, adminAuditMiddleware, acpContextMiddleware('admin')];
  app.use('/api/admin/api-config', ...adminRouteMiddleware, adminApiConfigRoutes);
  app.use('/api/admin/skills', ...adminRouteMiddleware, adminSkillsRoutes);
  app.use('/api/admin/field-routings', ...adminRouteMiddleware, adminFieldRoutingsRoutes);
  app.use('/api/admin/agent-prompts', ...adminRouteMiddleware, adminAgentPromptsRoutes);
  app.use('/api/admin/runtime-definitions', ...adminRouteMiddleware, adminRuntimeDefinitionsRoutes);
  app.use('/api/admin/prompt-ops', ...adminRouteMiddleware, adminPromptOpsRoutes);
  app.use('/api/admin/skill-model-configs', ...adminRouteMiddleware, adminSkillModelConfigsRoutes);
  app.use('/api/admin/users', ...adminRouteMiddleware, adminUsersRoutes);
  app.use('/api/admin/sessions', ...adminRouteMiddleware, adminSessionsRoutes);
  // 真实会话控制台同构端点：只读 GET，解析 teaching_sessions / goal_conversations（挂独立路径避免与 admin_sessions 冲突）
  app.use('/api/admin/session-console', ...adminRouteMiddleware, adminSessionConsoleRoutes);
  // 审计日志查询：仅 GET 只读端点，挂载时不经过 adminAuditMiddleware（审计查询本身不入审计，
  // 中间件对 GET 同样落库），其余鉴权中间件照常
  app.use('/api/admin/audit-logs', adminAccessRestrictMiddleware, adminAuthMiddleware, adminMiddleware, acpContextMiddleware('admin'), adminAuditLogsRoutes);
  app.use('/api/admin/announcements', ...adminRouteMiddleware, adminAnnouncementsRoutes);
  app.use('/api/admin/mcp', ...adminRouteMiddleware, adminMcpRoutes);
  app.use('/api/admin/plugins', ...adminRouteMiddleware, adminPluginsRoutes);
  app.use('/api/admin/profile-learner-models', ...adminRouteMiddleware, adminLearnerModelsRoutes);
  app.use('/api/admin/memory-traces', ...adminRouteMiddleware, adminMemoryTracesRoutes);
  app.use('/api/admin/memory-review', ...adminRouteMiddleware, adminMemoryReviewRoutes);
  // 内容抽检（#121）：与 CLI 同表同键，管理端只做读写
  app.use('/api/admin/content-review', ...adminRouteMiddleware, adminContentReviewRoutes);
  // 运营可观测（2026-10-21）：批量吞吐 rpm / 洞察可靠性读侧
  app.use('/api/admin/ops', ...adminRouteMiddleware, adminOpsObservabilityRoutes);
  app.use('/api/admin/goal-conversations', ...adminRouteMiddleware, adminGoalConversationsRoutes);
  app.use('/api/admin/virtual-learners', ...adminRouteMiddleware, adminVirtualLearnersRoutes);
  // 平台预置（virtual-learners/presets.yaml）总览 + 一键加载：独立路由域（virtual-learners 正在拆分）
  app.use('/api/admin/presets', ...adminRouteMiddleware, adminPresetsRoutes);
  app.use('/api/admin/session-audits', ...adminRouteMiddleware, adminSessionAuditsRoutes);
  app.use('/api/admin/model-registry', ...adminRouteMiddleware, adminModelRegistryRoutes);
  app.use('/api/admin/model-providers', ...adminRouteMiddleware, adminModelProvidersRoutes);
  // 基础设施模型（embedding / rerank）：平台必需配置，不随插件启停
  app.use('/api/admin/infra-models', ...adminRouteMiddleware, adminInfraModelsRoutes);
  app.use('/api/admin/projection-access-grants', ...adminRouteMiddleware, adminProjectionAccessGrantsRoutes);
  app.use('/api/admin/feedback', ...adminRouteMiddleware, adminFeedbackRoutes);
  app.use('/api/admin/health-center', ...adminRouteMiddleware, adminHealthCenterRoutes);
  app.use('/api/admin/glossary', ...adminRouteMiddleware, adminGlossaryRoutes);
  // 运维工具（时间推进模拟 / outbox 死信重放）：路由内部自带 /devtools 前缀，直接挂载到 /api/admin
  app.use('/api/admin', ...adminRouteMiddleware, adminDevtoolsRoutes);
  // 成就管理（成就定义 / 解锁记录 / 发放与撤回）：管理权限 + 审计中间件挂载
  app.use('/api/admin/achievements', ...adminRouteMiddleware, adminAchievementsRoutes);
  // 内容管理（学习路径治理）：管理权限 + 审计中间件挂载
  app.use('/api/admin/learning-content', ...adminRouteMiddleware, adminLearningContentRoutes);
  // 数据导出（CSV 下载）：管理权限 + 审计中间件挂载
  app.use('/api/admin/export', ...adminRouteMiddleware, adminExportRoutes);
  // 站内通知管理（全员/定向推送）：管理权限 + 审计中间件挂载
  app.use('/api/admin/notifications', ...adminRouteMiddleware, adminNotificationsRoutes);
  app.use('/api/admin/token-cost', ...adminRouteMiddleware, adminTokenCostRoutes);
  // 开放专题包（B 端「运营中心 → 专题与资料」）：CRUD + 三源资料同步 + 会话聚合
  app.use('/api/admin/topic-packs', ...adminRouteMiddleware, adminTopicPacksRoutes);
  app.use('/api/admin/prompt-lab', ...adminRouteMiddleware, promptLabRoutes);
  app.use('/api/admin', ...adminRouteMiddleware, adminPlatformRoutes);
  app.use('/api/users', dashboardProjectionAuth, acpContextMiddleware('user'), userRoutes);
  app.use('/api/agents', authMiddleware, acpContextMiddleware('user'), agentsRoutes);
  app.use('/api/adaptive-guidance', dashboardProjectionAuth, acpContextMiddleware('user'), adaptiveGuidanceRoutes);
  app.use('/api/ai-teaching', dashboardProjectionAuth, acpContextMiddleware('user'), aiTeachingRoutes);
  app.use('/api/notifications', fullProjectionAuth, acpContextMiddleware('user'), notificationsRoutes);
  app.use('/api/feedback', authMiddleware, directUserSessionOnly, acpContextMiddleware('user'), feedbackRoutes);

  // 用户自定义路由
  app.use('/api/user/agents', authMiddleware, directUserSessionOnly, acpContextMiddleware('user'), userAgentsRoutes);
  app.use('/api/user/skills', authMiddleware, directUserSessionOnly, acpContextMiddleware('user'), userSkillsRoutes);
  app.use('/api/user/api-config', authMiddleware, directUserSessionOnly, acpContextMiddleware('user'), userApiConfigRoutes);
  app.use('/api/user/agent-model-configs', authMiddleware, directUserSessionOnly, acpContextMiddleware('user'), userAgentModelConfigsRoutes);
  app.use('/api/user/mcp', authMiddleware, directUserSessionOnly, acpContextMiddleware('user'), userMcpRoutes);
  app.use('/api/user/developer', authMiddleware, directUserSessionOnly, acpContextMiddleware('user'), userDeveloperRoutes);
}
