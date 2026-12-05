// 数据导出路由（admin 后台：CSV 导出）
// 挂载: /api/admin/export
// 功能：用户 / 执行日志 / 教学会话 / 反馈 / 目标对话 / 审计日志 导出为 CSV
import express, { Request, Response } from 'express';
import { checkIsAdmin } from '../../services/admin-access.service';
import {
  listExportUsers,
  listExportAgentLogs,
  listExportTeachingSessions,
  listExportFeedback,
  listExportGoalConversations,
  listExportAuditLogs,
} from '../../services/admin/export.repo';
import { authMiddleware } from '../../middleware/auth.middleware';
import { createAuditLog } from '../../services/audit-log.service';
import { logger } from '../../utils/logger';
import { buildRealUserWhere } from '../../utils/test-account';

const router = express.Router();

router.use(authMiddleware);

const ensureAdmin = checkIsAdmin;

/** CSV 转义：双引号包裹含逗号/引号/换行的字段；并中和公式注入（=,+,-,@/Tab 开头的单元格在 Excel 中会被当公式执行） */
function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let s = String(value);
  const looksNumeric = /^[+-]?\d+(\.\d+)?%?$/.test(s);
  if (!looksNumeric && /^[=+\-@\t\r]/.test(s)) {
    s = `'${s}`;
  }
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function toCsv(headers: string[], rows: unknown[][]): string {
  const head = headers.map(csvCell).join(',');
  const body = rows.map((row) => row.map(csvCell).join(','));
  return [head, ...body].join('\r\n');
}

function sendCsv(res: Response, filename: string, csv: string): void {
  // BOM 让 Excel 正确识别 UTF-8 中文
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`);
  res.send('\uFEFF' + csv);
}

const MAX_ROWS = 20000;

const EXPORT_AUDIT_IP_MAX_CHARS = 100;
const EXPORT_AUDIT_USER_AGENT_MAX_CHARS = 300;

/**
 * 导出审计（P2 安全缺口修复）：导出端点是 GET，admin-audit 中间件只审计写操作，
 * 全量用户 PII 导出此前无任何审计痕迹。这里在成功响应前显式写一条审计，
 * 参考中间件对 requeue-dead 等写操作的落库口径（同表同字段、fire-and-forget、失败仅告警）。
 * 只记录表名/筛选/行数等元信息，绝不落导出内容本身。
 * 注：/export/audit-logs 不调用本函数 —— 审计表自身导出沿用 audit-logs 查询路由
 * 「审计操作不入审计」的既有豁免口径（见 bootstrap/routers.ts），避免自激循环。
 */
function writeExportAudit(
  req: Request,
  table: string,
  targetType: string,
  filters: Record<string, unknown>,
  rowCount: number,
  startedAt: number
): void {
  createAuditLog({
    adminId: req.user?.userId ?? null,
    adminName: req.user?.email ?? null,
    action: 'export-data',
    targetType,
    targetId: null,
    method: req.method,
    path: req.originalUrl,
    statusCode: 200,
    success: true,
    requestJson: JSON.stringify({ table, filters, rows: rowCount }),
    ip: (req.ip || 'unknown').toString().slice(0, EXPORT_AUDIT_IP_MAX_CHARS),
    userAgent: typeof req.headers['user-agent'] === 'string'
      ? req.headers['user-agent'].slice(0, EXPORT_AUDIT_USER_AGENT_MAX_CHARS)
      : null,
    durationMs: Date.now() - startedAt
  }).catch((error: unknown) => {
    logger.warn('[admin-export] 导出审计写入失败', {
      error: error instanceof Error ? error.message : String(error),
      table
    });
  });
}

router.get('/users', async (req: Request, res: Response) => {
  const startedAt = Date.now();
  try {
    const allowed = await ensureAdmin(req.user?.userId);
    if (!allowed) return res.status(403).json({ success: false, error: { message: '需要管理员权限' } });

    const includeTest = String(req.query.includeTest || '') === 'true';
    /* 审核 #157：脚注承诺「排除虚拟学习者与测试账号」，但原实现只排 isVirtualLearner——
       e2e_/shotsnap/@test.local 等测试账号照进 CSV。
       2026-12-05 口径走查：本条注释当时写着「改用 buildRealUserWhere()」，但代码实际仍是
       buildNonVirtualUserWhere——注释承诺的排除从未生效，CSV 里混着 66 个测试账号。
       现在按注释落地：与统计口径同源（buildRealUserWhere），deletedAt 叠加在外层。 */
    const where: any = includeTest
      ? { deletedAt: null }
      : await buildRealUserWhere({ deletedAt: null });

    const users = await listExportUsers(where, MAX_ROWS);

    // 含姓名/邮箱等 PII 的全量用户导出：成功响应前落一条审计（含 PII 导出必须有痕迹）
    writeExportAudit(req, 'users', 'user', { includeTest }, users.length, startedAt);

    const csv = toCsv(
      ['ID', '姓名', '邮箱', '角色', '管理员', '虚拟学习者', 'XP', '等级', '注册时间', '最近登录'],
      users.map((u) => [u.id, u.name, u.email, u.role, u.isAdmin ? '是' : '否', u.isVirtualLearner ? '是' : '否', u.xp, u.currentLevel, u.createdAt.toISOString(), u.lastLoginAt?.toISOString() || ''])
    );
    sendCsv(res, `users-${Date.now()}.csv`, csv);
  } catch (error: any) {
    logger.error('[admin-export] 导出用户失败', { error });
    res.status(500).json({ success: false, error: { message: error.message || '导出失败', status: 500 } });
  }
});

router.get('/agent-logs', async (req: Request, res: Response) => {
  const startedAt = Date.now();
  try {
    const allowed = await ensureAdmin(req.user?.userId);
    if (!allowed) return res.status(403).json({ success: false, error: { message: '需要管理员权限' } });

    const limit = Math.min(MAX_ROWS, Math.max(1, Number(req.query.limit) || 1000));
    const logs = await listExportAgentLogs(limit);
    writeExportAudit(req, 'agent-logs', 'agent-log', { limit }, logs.length, startedAt);

    const csv = toCsv(
      ['ID', 'Agent', '用户', '入口', 'Trace', '成功', '耗时ms', '错误码', '错误类', '错误', '模型', '输入Token', '输出Token', '时间'],
      logs.map((l) => [l.id, l.agentId, l.userId, l.sourceEntry, l.traceId || '', l.success ? '是' : '否', l.durationMs, l.errorCode || '', l.errorCategory || '', l.error || '', l.model || '', l.promptTokens ?? '', l.completionTokens ?? '', l.calledAt.toISOString()])
    );
    sendCsv(res, `agent-logs-${Date.now()}.csv`, csv);
  } catch (error: any) {
    logger.error('[admin-export] 导出执行日志失败', { error });
    res.status(500).json({ success: false, error: { message: error.message || '导出失败', status: 500 } });
  }
});

router.get('/teaching-sessions', async (req: Request, res: Response) => {
  const startedAt = Date.now();
  try {
    const allowed = await ensureAdmin(req.user?.userId);
    if (!allowed) return res.status(403).json({ success: false, error: { message: '需要管理员权限' } });

    const sessions = await listExportTeachingSessions(MAX_ROWS);
    writeExportAudit(req, 'teaching-sessions', 'teaching-session', {}, sessions.length, startedAt);

    const csv = toCsv(
      ['ID', '用户', '任务', '学科', '主题', '任务类型', '模式', '状态', '时长s', '开始', '结束'],
      sessions.map((s) => [s.id, s.userId, s.taskId, s.subject, s.topic, s.taskType, s.mode, s.status, s.duration ?? '', s.startTime.toISOString(), s.endTime?.toISOString() || ''])
    );
    sendCsv(res, `teaching-sessions-${Date.now()}.csv`, csv);
  } catch (error: any) {
    logger.error('[admin-export] 导出教学会话失败', { error });
    res.status(500).json({ success: false, error: { message: error.message || '导出失败', status: 500 } });
  }
});

router.get('/feedback', async (req: Request, res: Response) => {
  const startedAt = Date.now();
  try {
    const allowed = await ensureAdmin(req.user?.userId);
    if (!allowed) return res.status(403).json({ success: false, error: { message: '需要管理员权限' } });

    const items = await listExportFeedback(MAX_ROWS);
    writeExportAudit(req, 'feedback', 'feedback', {}, items.length, startedAt);

    const csv = toCsv(
      ['ID', '用户', '会话', 'Agent', '评分', '难度', '评论', '状态', '时间'],
      items.map((f) => [f.id, f.userId, f.sessionId, f.agentId, f.rating, f.difficulty ?? '', f.comment || '', f.status, f.createdAt.toISOString()])
    );
    sendCsv(res, `feedback-${Date.now()}.csv`, csv);
  } catch (error: any) {
    logger.error('[admin-export] 导出反馈失败', { error });
    res.status(500).json({ success: false, error: { message: error.message || '导出失败', status: 500 } });
  }
});

router.get('/goal-conversations', async (req: Request, res: Response) => {
  const startedAt = Date.now();
  try {
    const allowed = await ensureAdmin(req.user?.userId);
    if (!allowed) return res.status(403).json({ success: false, error: { message: '需要管理员权限' } });

    const items = await listExportGoalConversations(MAX_ROWS);
    writeExportAudit(req, 'goal-conversations', 'goal-conversation', {}, items.length, startedAt);

    const csv = toCsv(
      ['ID', '用户', '状态', '阶段', '描述', '创建', '更新'],
      items.map((g) => [g.id, g.userId, g.status, g.stage, g.description || '', g.createdAt.toISOString(), g.updatedAt.toISOString()])
    );
    sendCsv(res, `goal-conversations-${Date.now()}.csv`, csv);
  } catch (error: any) {
    logger.error('[admin-export] 导出目标对话失败', { error });
    res.status(500).json({ success: false, error: { message: error.message || '导出失败', status: 500 } });
  }
});

router.get('/audit-logs', async (req: Request, res: Response) => {
  try {
    const allowed = await ensureAdmin(req.user?.userId);
    if (!allowed) return res.status(403).json({ success: false, error: { message: '需要管理员权限' } });

    const limit = Math.min(MAX_ROWS, Math.max(1, Number(req.query.limit) || 2000));
    const logs = await listExportAuditLogs(limit);

    const csv = toCsv(
      ['ID', '管理员', '动作', '目标类型', '目标ID', '方法', '路径', '状态码', '成功', 'IP', '耗时ms', '时间'],
      logs.map((l) => [l.id, l.adminName || '', l.action, l.targetType || '', l.targetId || '', l.method, l.path, l.statusCode, l.success ? '是' : '否', l.ip || '', l.durationMs ?? '', l.createdAt.toISOString()])
    );
    sendCsv(res, `audit-logs-${Date.now()}.csv`, csv);
  } catch (error: any) {
    logger.error('[admin-export] 导出审计日志失败', { error });
    res.status(500).json({ success: false, error: { message: error.message || '导出失败', status: 500 } });
  }
});

export default router;
