/**
 * 会话评审（裁判）独立面 — 2026-09-27 拍板
 *
 * 裁判（referee 终局评审 + actor-auditor 角色保真审计）从虚拟学习者路由迁出，独立成自己的
 * 挂载面：管理台 VL 页面不再暴露任何评审入口/徽章，仿真核（assisted/blackbox/autopilot/
 * batch）不调用本模块；能否以何种形态合回（独立模型路由？评审真实会话？）
 * 以后再议。评估对象仍是 VL 会话的公开轨迹，报告仍落在 virtual_sessions 的 blackbox JSON
 * （refereeReports / actorAuditReports），数据模型不动——合回时无需迁移。
 *
 * 与原 POST /api/admin/virtual-learners/sessions/:id/blackbox-evaluations 等价（同一 runner
 * 方法、同一租约），仅路径与归属面不同。
 */

import { Router, Request, Response } from 'express';
import { logger } from '../../utils/logger';
import blackboxVirtualLearnerRunner from '../../virtual-lab/blackbox-runner';
import { sendVirtualSessionError } from './virtual-session-http';
import { requireUser } from '../../middleware/require-user';
import { findRecentAuditableSessions } from '../../services/virtual-lab/virtual-session.repo';

const router = Router();

// POST /api/admin/session-audits/sessions/:sessionId/evaluations
// 双评估：platform=referee 终局评审（verdict 平台重算派生）+ actor=角色保真审计（含摩擦校准反馈）。
// 报告按 inputFingerprint 幂等复用，最多保留最近 10 份。
router.post('/sessions/:sessionId/evaluations', async (req: Request, res: Response) => {
  try {
    const result = await blackboxVirtualLearnerRunner.runLeasedExclusive(
      req.params.sessionId,
      async () => ({
        platform: await blackboxVirtualLearnerRunner.referee(req.params.sessionId, requireUser(req).userId),
        actor: await blackboxVirtualLearnerRunner.actorAudit(req.params.sessionId, requireUser(req).userId)
      })
    );
    res.json({ success: true, data: result });
  } catch (error) {
    logger.error('生成黑盒双评估报告失败:', error);
    sendVirtualSessionError(res, error, '生成黑盒双评估报告失败', 502);
  }
});

// GET /api/admin/session-audits/sessions/:sessionId/reports
// 只读已落库的最新双报告（2026-12-11）：列表里标「已有报告」的会话点开直接进报告，
// 不再为了读一份已经存在的报告走 POST 的幂等检查。
router.get('/sessions/:sessionId/reports', async (req: Request, res: Response) => {
  try {
    const data = await blackboxVirtualLearnerRunner.getStoredReports(req.params.sessionId)
    res.json({ success: true, data })
  } catch (error) {
    logger.error('读取会话评审报告失败:', error)
    sendVirtualSessionError(res, error, '读取会话评审报告失败', 502)
  }
})

/**
 * GET /api/admin/session-audits/sessions?limit=20
 *
 * 「最近可评审的会话」列表（2026-12-10）：此前本页只能粘贴会话 ID——没有 ID 的人打开
 * 就没有任何入口。可评审 = 已终止（completed/abandoned/failed）且 stageResults.experiment.mode
 * 为 blackbox-api（裁判硬性要求；assisted 运行调评估必 502）。
 *
 * 报告存在性从 stageResults.blackbox.refereeReports / actorAuditReports 读出，用于列表上
 * 标「已有报告 / 未生成」——已有报告点开走 GET /sessions/:id/reports 直接读，
 * 未生成才走 POST 的幂等生成（不重复计费）。
 */
router.get('/sessions', async (req: Request, res: Response) => {
  try {
    const raw = Number(req.query.limit)
    const limit = Math.min(50, Math.max(1, Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 20))
    // contains 只是粗筛（文本里出现该词即命中），解析后再按 experiment.mode 精确过滤，
    // 所以先多取一倍，凑不够 limit 也够用。
    const rows = await findRecentAuditableSessions(limit * 2)

    const sessions: Array<Record<string, unknown>> = []
    for (const row of rows) {
      let state: Record<string, unknown> | null = null
      try {
        state = JSON.parse(row.stageResults || '{}') as Record<string, unknown>
      } catch {
        continue
      }
      const experiment = (state?.experiment || {}) as { mode?: string }
      if (experiment.mode !== 'blackbox-api') continue
      const blackbox = (state?.blackbox || {}) as Record<string, unknown>
      let profileName = '未命名学习者'
      try {
        const profile = JSON.parse(row.virtual_learner_profiles?.profile || '{}')
        /* 卡库画像把名字放在 personaSeed 里（与 VirtualProfile 的解析口径一致：
           personaSeed.nickname → nameHint → 顶层 name），不在顶层。 */
        const seed = (profile.personaSeed || {}) as Record<string, unknown>
        profileName = String(seed.nickname || seed.nameHint || profile.nickname || profile.name || profileName)
      } catch {
        /* 画像 JSON 坏掉不影响列表：用兜底名 */
      }
      sessions.push({
        id: row.id,
        profileId: row.virtualProfileId,
        profileName,
        status: row.status,
        createdAt: row.createdAt,
        completedAt: row.completedAt,
        hasReferee: Array.isArray(blackbox.refereeReports) && blackbox.refereeReports.length > 0,
        hasActor: Array.isArray(blackbox.actorAuditReports) && blackbox.actorAuditReports.length > 0
      })
      if (sessions.length >= limit) break
    }

    res.json({ success: true, data: { sessions } })
  } catch (error) {
    logger.error('读取最近可评审会话失败:', error)
    res.status(500).json({ success: false, error: { message: '读取最近可评审会话失败' } })
  }
});

export default router;
