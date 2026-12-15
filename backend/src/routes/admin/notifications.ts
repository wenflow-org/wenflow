// 站内通知管理路由（admin 后台：全员/定向推送）
// 挂载: /api/admin/notifications
import express, { Request, Response } from 'express';
import { z } from 'zod';
import { validateBody } from '../../core/validation';
import { checkIsAdmin } from '../../services/admin/admin-access.service';
import { findUserIdOnly, listLearnerIds } from '../../services/users/user.repo';
import {
  listNotificationsForAdmin,
  countNotificationsWhere,
  countUnreadNotificationsWhere,
  findNotificationById,
  deleteNotification,
  createNotifications,
  markNotificationRead,
} from '../../services/notifications/notification.repo';
import { authMiddleware } from '../../middleware/auth.middleware';
import { setAuditAction, setAuditBefore, setAuditAfter } from '../../middleware/audit-context';
import { randomUUID as uuidv4 } from 'crypto';
import { logger } from '../../utils/logger';
import { normalizeNoticeTitle, noticeTitleError } from '../../utils/notice-title';
import type { NotificationItem } from '@wenflow/contracts';

const router = express.Router();

router.use(authMiddleware);

const ensureAdmin = checkIsAdmin;

/** 契约描述 JSON（ISO 字符串）；序列化前 Prisma 行仍是 Date，这里只放宽时间字段。 */
type NotificationItemWire = Omit<NotificationItem, 'readAt' | 'createdAt'> & {
  readAt: Date | string | null;
  createdAt: Date | string;
};

const NOTIFICATION_KINDS = ['system', 'announcement', 'achievement'] as const;

/* 发送通知：scope 必填且只接受 all/user；定向发送必须有 userId。
   body/link 与 handler 同口径（非空才截断，否则 null）；kind 非法时回落 system（既有行为，不 400）。 */
const notificationSendBodySchema = z.object({
  title: z.string(),
  scope: z.enum(['all', 'user']),
  userId: z.string().min(1).optional(),
  body: z.preprocess(
    (value) => (value ? String(value).slice(0, 2000) : null),
    z.string().nullable()
  ),
  kind: z.enum(NOTIFICATION_KINDS).catch('system'),
  link: z.preprocess(
    (value) => (value ? String(value).slice(0, 500) : null),
    z.string().nullable()
  ),
}).passthrough().superRefine((value, ctx) => {
  if (value.scope === 'user' && !value.userId) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['userId'], message: '定向发送需要 userId' });
  }
});

/** 通知列表（分页；userId 筛选；includeTest=1 含虚拟/测试） */
router.get('/', async (req: Request, res: Response) => {
  try {
    const allowed = await ensureAdmin(req.user?.userId);
    if (!allowed) return res.status(403).json({ success: false, error: { message: '需要管理员权限' } });

    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
    const skip = (page - 1) * limit;
    const userId = typeof req.query.userId === 'string' && req.query.userId.trim() ? String(req.query.userId).trim() : undefined;
    const kind = typeof req.query.kind === 'string' && req.query.kind.trim() ? String(req.query.kind).trim() : undefined;
    const unreadOnly = String(req.query.unreadOnly || '') === 'true';

    const where: any = {};
    if (userId) where.userId = userId;
    if (kind) where.kind = kind;
    if (unreadOnly) where.isRead = false;

    /* 服务端排序：白名单（createdAt / isRead）+ 方向；非法 400。
       并列时以「createdAt 倒序 + id」为稳定次级键。 */
    const NOTIF_SORT_FIELDS = ['createdAt', 'isRead'] as const;
    const sortRaw = typeof req.query.sort === 'string' && req.query.sort ? req.query.sort : 'createdAt';
    if (!(NOTIF_SORT_FIELDS as readonly string[]).includes(sortRaw)) {
      return res.status(400).json({ success: false, error: { message: `非法 sort 参数: ${sortRaw}（可选值: ${NOTIF_SORT_FIELDS.join('/')}）`, status: 400 } });
    }
    const orderRaw = typeof req.query.order === 'string' && req.query.order ? req.query.order : 'desc';
    if (orderRaw !== 'asc' && orderRaw !== 'desc') {
      return res.status(400).json({ success: false, error: { message: `非法 order 参数: ${orderRaw}（可选值: asc/desc）`, status: 400 } });
    }
    const order: 'asc' | 'desc' = orderRaw === 'asc' ? 'asc' : 'desc';
    const orderBy = sortRaw === 'isRead'
      ? [{ isRead: order }, { createdAt: 'desc' as const }, { id: 'desc' as const }]
      : [{ createdAt: order }, { id: 'desc' as const }];

    const [items, total, unreadTotal] = await Promise.all([
      listNotificationsForAdmin(where, orderBy, skip, limit),
      countNotificationsWhere(where),
      countUnreadNotificationsWhere(where),
    ]);

    res.json({
      success: true,
      data: {
        items: items.map((n) => ({
          id: n.id,
          userId: n.userId,
          title: n.title,
          body: n.body,
          kind: n.kind,
          link: n.link,
          isRead: n.isRead,
          readAt: n.readAt,
          createdAt: n.createdAt,
          user: n.users ? { id: n.users.id, name: n.users.name, email: n.users.email } : null,
        })) satisfies NotificationItemWire[],
        pagination: { total, page, limit },
        unreadTotal,
      },
    });
  } catch (error: any) {
    logger.error('[admin-notifications] 获取通知列表失败', { error });
    res.status(500).json({ success: false, error: { message: error.message || '获取通知列表失败', status: 500 } });
  }
});

/** 发送通知（scope=all 全员 | scope=user 定向 userId） */
router.post('/', validateBody(notificationSendBodySchema), async (req: Request, res: Response) => {
  try {
    const allowed = await ensureAdmin(req.user?.userId);
    if (!allowed) return res.status(403).json({ success: false, error: { message: '需要管理员权限' } });

    const { title, body, scope, userId, kind, link } = req.body || {};
    // 标题长度契约（50 字，与公告共用 utils/notice-title）：超限直接 400，不再静默 slice 到 200
    const titleIssue = noticeTitleError(title);
    if (titleIssue) {
      return res.status(400).json({ success: false, error: { message: titleIssue } });
    }
    if (scope !== 'all' && scope !== 'user') {
      return res.status(400).json({ success: false, error: { message: 'scope 必须是 all 或 user' } });
    }
    if (scope === 'user' && (!userId || typeof userId !== 'string')) {
      return res.status(400).json({ success: false, error: { message: '定向发送需要 userId' } });
    }

    const targetIds: string[] = [];
    if (scope === 'user') {
      const user = await findUserIdOnly(userId);
      if (!user) return res.status(404).json({ success: false, error: { message: '用户不存在' } });
      targetIds.push(user.id);
    } else {
      /* 全员 = 全体学员（真实账号里再摘掉管理员与测试/虚拟账号）。
         2026-11-01 外部评审（五轮 P2）：原口径把 admin 也算进去，教学向通知（如学习周报）
         发到管理员手上不成立；管理员要收就定向发。 */
      const users = await listLearnerIds();
      targetIds.push(...users.map((u) => u.id));
    }

    const createdAt = new Date();
    await createNotifications({
      data: targetIds.map((id) => ({
        id: uuidv4(),
        userId: id,
        title: normalizeNoticeTitle(title),
        body: body ? String(body).slice(0, 2000) : null,
        kind: ['system', 'announcement', 'achievement'].includes(kind) ? kind : 'system',
        link: link ? String(link).slice(0, 500) : null,
        createdBy: req.user?.userId || null,
        createdAt,
      })),
    });

    setAuditAction(res, 'notification.send', { targetType: 'notification' });
    setAuditBefore(res, null);
    setAuditAfter(res, { title, scope, targetCount: targetIds.length, userId: scope === 'user' ? userId : undefined });

    logger.info('[admin-notifications] 发送通知', { adminId: req.user?.userId, scope, targetCount: targetIds.length });
    res.json({ success: true, data: { sent: targetIds.length } });
  } catch (error: any) {
    logger.error('[admin-notifications] 发送通知失败', { error });
    res.status(500).json({ success: false, error: { message: error.message || '发送通知失败', status: 500 } });
  }
});

/**
 * 把一条通知标记为已读（2026-11-11 管理台困惑测试 #10）。
 * repo 里 markNotificationRead 早已存在，但此前只接在用户本人路由上——管理端翻遍页面
 * 也没有任何「已读」操作杆，未读行唯一可做的是删除。
 */
router.patch('/:id/read', async (req: Request, res: Response) => {
  try {
    const allowed = await ensureAdmin(req.user?.userId);
    if (!allowed) return res.status(403).json({ success: false, error: { message: '需要管理员权限' } });
    const item = await findNotificationById(req.params.id);
    if (!item) return res.status(404).json({ success: false, error: { message: '通知不存在' } });
    if (item.isRead) return res.json({ success: true, data: { id: item.id, isRead: true } });

    setAuditAction(res, 'notification.mark-read', { targetType: 'notification', targetId: item.id });
    setAuditBefore(res, { title: item.title, userId: item.userId, isRead: false });
    await markNotificationRead(item.id);
    setAuditAfter(res, { isRead: true });
    res.json({ success: true, data: { id: item.id, isRead: true } });
  } catch (error: any) {
    logger.error('[admin-notifications] 标记已读失败', { error });
    res.status(500).json({ success: false, error: { message: error.message || '标记已读失败', status: 500 } });
  }
});

/** 删除通知 */
router.delete('/:id', async (req: Request, res: Response) => {
  try {
    const allowed = await ensureAdmin(req.user?.userId);
    if (!allowed) return res.status(403).json({ success: false, error: { message: '需要管理员权限' } });

    const item = await findNotificationById(req.params.id);
    if (!item) return res.status(404).json({ success: false, error: { message: '通知不存在' } });

    setAuditAction(res, 'notification.delete', { targetType: 'notification', targetId: item.id });
    setAuditBefore(res, { title: item.title, userId: item.userId });
    setAuditAfter(res, null);

    await deleteNotification(req.params.id);
    res.json({ success: true });
  } catch (error: any) {
    logger.error('[admin-notifications] 删除通知失败', { error });
    res.status(500).json({ success: false, error: { message: error.message || '删除通知失败', status: 500 } });
  }
});

export default router;
