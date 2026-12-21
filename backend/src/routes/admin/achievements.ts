// 成就管理路由（admin 后台：成就定义 / 解锁记录 / 手动发放与撤回）
// 挂载: /api/admin/achievements
import express, { Request, Response } from 'express';
import { z } from 'zod';
import { validateBody } from '../../core/validation';
import { checkIsAdmin } from '../../services/admin/admin-access.service';
import { findUserIdOnly } from '../../services/users/user.repo';
import {
  groupAchievementUnlockCounts,
  listAchievementRecordsForAdmin,
  countAchievementRecords,
  findUserGrantTarget,
  findUserAchievementOfType,
  findAchievementRecord,
} from '../../services/achievements/admin-achievements.repo';
import { authMiddleware } from '../../middleware/auth.middleware';
import { setAuditAction, setAuditBefore, setAuditAfter } from '../../middleware/audit-context';
import { logger } from '../../utils/logger';
import { buildNonVirtualUserWhere } from '../../utils/test-account';
import { ACHIEVEMENTS } from '../../services/achievements/achievement-system';
import {
  achievementRecordId,
  achievementTitleAliases,
  canonicalAchievementType,
  canonicalAchievementTitle,
  countUnlocksByDefinition,
  renderableAchievementIconUrl,
} from '../../services/achievements/achievement-compat';
import achievementService from '../../services/achievements/achievement.service';
import { withTransaction } from '../../utils/with-transaction';
import {
  AppError,
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  isAppError,
} from '../../core/app-error';
import type { AchievementDef, AchievementRecord } from '@wenflow/contracts';

/** 契约描述 JSON（ISO 字符串）；序列化前 Prisma 行仍是 Date，type 也可能为 null，这里只放宽这些字段。 */
type AchievementRecordWire = Omit<AchievementRecord, 'type' | 'earnedAt' | 'createdAt'> & {
  type: string | null;
  earnedAt: Date | string | null;
  createdAt: Date | string;
};
/** 静态定义里 icon 在类型上是可选（运行时都有），契约按前端消费声明为必填。 */
type AchievementDefWire = Omit<AchievementDef, 'icon'> & { icon?: string };
type AchievementWhereInput = Parameters<typeof listAchievementRecordsForAdmin>[0];

const router = express.Router();

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

router.use(authMiddleware);

const ensureAdmin = checkIsAdmin;

/* 手动发放 / 撤回 / 重跑：handler 只消费这两个 id 字段，未知字段忽略即可。 */
const achievementGrantBodySchema = z.object({
  userId: z.string().min(1),
  achievementId: z.string().min(1),
});

const achievementRevokeBodySchema = z.object({
  recordId: z.string().min(1),
});

const achievementRecheckBodySchema = z.object({
  userId: z.string().min(1),
});

/** 成就定义列表（成就系统的静态定义 + 每个定义已被解锁的用户数） */
router.get('/definitions', async (req: Request, res: Response, next) => {
  try {
    const allowed = await ensureAdmin(req.user?.userId);
    if (!allowed) throw new ForbiddenError('需要管理员权限');

    // 口径与下方解锁记录表一致（都排除虚拟学习者）：定义卡「已解锁 N 人」若把虚拟
    // 学习者算进去，切换页签就会看到两个数，谁也说不清哪个是真的。
    const unlockCounts = await groupAchievementUnlockCounts({ users: await buildNonVirtualUserWhere() });
    // 2026-12-16 去游戏化改名兼容：旧 title 记录（知识小成等）归到当前定义 id 计数。
    const countMap = countUnlocksByDefinition(unlockCounts);

    res.json({
      success: true,
      data: ACHIEVEMENTS.map((a) => ({
        id: a.id,
        type: a.type,
        name: a.name,
        description: a.description,
        icon: a.icon,
        xpReward: a.xpReward,
        requirement: a.requirement,
        unlockCount: countMap.get(a.id) || 0,
      })) satisfies AchievementDefWire[],
    });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    logger.error('[admin-achievements] 获取成就定义失败', { error });
    next(new AppError(errorMessage(error, '获取成就定义失败'), { status: 500, expose: true }));
  }
});

/** 解锁记录列表（分页；userId 可选筛选；includeTest=1 时含虚拟/测试账号） */
router.get('/records', async (req: Request, res: Response, next) => {
  try {
    const allowed = await ensureAdmin(req.user?.userId);
    if (!allowed) throw new ForbiddenError('需要管理员权限');

    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
    const skip = (page - 1) * limit;
    const userId = typeof req.query.userId === 'string' && req.query.userId.trim() ? String(req.query.userId).trim() : undefined;
    // q：姓名/邮箱模糊搜索（对齐前端占位符「按姓名/邮箱」）。原先只支持 userId 精确匹配，
    // 占位符承诺的搜索永远查不到结果。
    const q = typeof req.query.q === 'string' && req.query.q.trim() ? String(req.query.q).trim() : undefined;
    const includeTest = String(req.query.includeTest || '') === 'true';

    const where: AchievementWhereInput = {};
    if (userId) {
      // 兼容分支：前端仅在输入形如用户 id 时传 userId，仍走精确匹配
      where.userId = userId;
    } else if (q) {
      // users 为 to-one 关系（achievements.userId → users.id），过滤形态为 users: { OR: [...] }；
      // contains 条件由 Prisma 参数化执行，无字符串拼接 SQL。
      where.users = { OR: [{ name: { contains: q } }, { email: { contains: q } }] };
    }
    if (!includeTest) {
      // 默认 = 全部非虚拟账号（2026-10-21 拍板：测试账号只是行内备注，不再剔除）
      const accountWhere = await buildNonVirtualUserWhere();
      where.users = (where.users ? { AND: [where.users, accountWhere] } : accountWhere) as unknown as AchievementWhereInput['users'];
    }

    /* 服务端排序：白名单（earnedAt / xpReward）+ 方向；非法 400。
       并列时以「earnedAt 倒序 + id」为稳定次级键。 */
    const ACH_SORT_FIELDS = ['earnedAt', 'xpReward'] as const;
    const sortRaw = typeof req.query.sort === 'string' && req.query.sort ? req.query.sort : 'earnedAt';
    if (!(ACH_SORT_FIELDS as readonly string[]).includes(sortRaw)) {
      throw new BadRequestError(`非法 sort 参数: ${sortRaw}（可选值: ${ACH_SORT_FIELDS.join('/')}）`);
    }
    const orderRaw = typeof req.query.order === 'string' && req.query.order ? req.query.order : 'desc';
    if (orderRaw !== 'asc' && orderRaw !== 'desc') {
      throw new BadRequestError(`非法 order 参数: ${orderRaw}（可选值: asc/desc）`);
    }
    const order: 'asc' | 'desc' = orderRaw === 'asc' ? 'asc' : 'desc';
    const orderBy = sortRaw === 'xpReward'
      ? [{ xpReward: order }, { earnedAt: 'desc' as const }, { id: 'desc' as const }]
      : [{ earnedAt: order }, { id: 'desc' as const }];

    const [records, total] = await Promise.all([
      listAchievementRecordsForAdmin(where, orderBy, skip, limit),
      countAchievementRecords(where),
    ]);

    res.json({
      success: true,
      data: {
        records: records.map((r) => ({
          id: r.id,
          userId: r.userId,
          // 旧分类同样归一（历史 mastery 的『速成高手』→ efficiency），图标/类型徽标才与当前定义一致。
          type: canonicalAchievementType(r.type, r.title),
          // 2026-12-16 去游戏化改名兼容：旧记录 title 仍是旧名，列表按当前规范名展示。
          title: canonicalAchievementTitle(r.type, r.title),
          description: r.description,
          iconUrl: renderableAchievementIconUrl(r.iconUrl),
          xpReward: r.xpReward,
          completed: r.completed,
          earnedAt: r.earnedAt || r.unlockedAt,
          createdAt: r.createdAt,
          user: r.users
            ? { id: r.users.id, name: r.users.name, email: r.users.email, isVirtualLearner: r.users.isVirtualLearner }
            : null,
        })) satisfies AchievementRecordWire[],
        pagination: { total, page, limit },
      },
    });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    logger.error('[admin-achievements] 获取解锁记录失败', { error });
    next(new AppError(errorMessage(error, '获取解锁记录失败'), { status: 500, expose: true }));
  }
});

/** 手动发放成就（给指定用户补发：解锁 + XP） */
router.post('/grant', validateBody(achievementGrantBodySchema), async (req: Request, res: Response, next) => {
  try {
    const allowed = await ensureAdmin(req.user?.userId);
    if (!allowed) throw new ForbiddenError('需要管理员权限');

    const { userId, achievementId } = req.body || {};
    if (!userId || typeof userId !== 'string') {
      throw new BadRequestError('userId 必填');
    }
    const def = ACHIEVEMENTS.find((a) => a.id === achievementId);
    if (!def) {
      throw new BadRequestError(`成就定义不存在: ${achievementId}`);
    }

    const user = await findUserGrantTarget(userId);
    if (!user) throw new NotFoundError('用户不存在');

    // 去重兼容：优先稳定记录 id（ach_{userId}_{achievementId}），再按 type + [当前名, 旧名] 兜底。
    const existing =
      (await findAchievementRecord(achievementRecordId(userId, def.id))) ??
      (await findUserAchievementOfType(userId, def.type, def.name, achievementTitleAliases(def)));
    if (existing) {
      throw new ConflictError(`该用户已解锁「${def.name}」`);
    }

    const unlockedAt = new Date();
    const record = await withTransaction(async (tx) => {
      const created = await tx.achievements.create({
        data: {
          id: achievementRecordId(userId, def.id),
          userId,
          type: def.type,
          title: def.name,
          description: def.description,
          iconUrl: def.icon,
          completed: true,
          xpReward: def.xpReward,
          unlockedAt,
          earnedAt: unlockedAt,
        },
      });
      await achievementService.addXp(userId, def.xpReward, tx);
      return created;
    }, { label: 'admin.achievements.grant' });

    setAuditAction(res, 'achievement.grant', { targetType: 'user', targetId: userId });
    setAuditBefore(res, null);
    setAuditAfter(res, { userId, achievementId: def.id, title: def.name, xpReward: def.xpReward, recordId: record.id });

    logger.info('[admin-achievements] 管理员手动发放成就', { adminId: req.user?.userId, userId, achievementId: def.id });
    res.json({ success: true, data: { id: record.id, title: def.name, xpReward: def.xpReward } });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    logger.error('[admin-achievements] 发放成就失败', { error });
    next(new AppError(errorMessage(error, '发放成就失败'), { status: 500, expose: true }));
  }
});

/** 撤回成就（撤销解锁记录并扣回 XP；不扣为负） */
router.post('/revoke', validateBody(achievementRevokeBodySchema), async (req: Request, res: Response, next) => {
  try {
    const allowed = await ensureAdmin(req.user?.userId);
    if (!allowed) throw new ForbiddenError('需要管理员权限');

    const { recordId } = req.body || {};
    if (!recordId || typeof recordId !== 'string') {
      throw new BadRequestError('recordId 必填');
    }

    const record = await findAchievementRecord(recordId);
    if (!record) throw new NotFoundError('解锁记录不存在');

    await withTransaction(async (tx) => {
      await tx.achievements.delete({ where: { id: recordId } });
      await tx.users.update({
        where: { id: record.userId },
        data: { xp: { decrement: Math.max(0, record.xpReward || 0) } },
      });
    }, { label: 'admin-achievements.revoke' });

    setAuditAction(res, 'achievement.revoke', { targetType: 'user', targetId: record.userId });
    setAuditBefore(res, { userId: record.userId, title: record.title, xpReward: record.xpReward });
    setAuditAfter(res, null);

    logger.info('[admin-achievements] 管理员撤回成就', { adminId: req.user?.userId, recordId, userId: record.userId });
    res.json({ success: true });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    logger.error('[admin-achievements] 撤回成就失败', { error });
    next(new AppError(errorMessage(error, '撤回成就失败'), { status: 500, expose: true }));
  }
});

/** 为指定用户立即重跑成就检查（补漏解锁） */
router.post('/recheck', validateBody(achievementRecheckBodySchema), async (req: Request, res: Response, next) => {
  try {
    const allowed = await ensureAdmin(req.user?.userId);
    if (!allowed) throw new ForbiddenError('需要管理员权限');

    const { userId } = req.body || {};
    if (!userId || typeof userId !== 'string') {
      throw new BadRequestError('userId 必填');
    }
    const user = await findUserIdOnly(userId);
    if (!user) throw new NotFoundError('用户不存在');

    const unlocked = await achievementService.checkAndUnlockAchievements(userId);

    setAuditAction(res, 'achievement.recheck', { targetType: 'user', targetId: userId });
    setAuditAfter(res, { userId, unlocked: unlocked.map((a) => a.id) });

    res.json({ success: true, data: { unlocked: unlocked.map((a) => ({ id: a.id, name: a.name, xpReward: a.xpReward })) } });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    logger.error('[admin-achievements] 重跑成就检查失败', { error });
    next(new AppError(errorMessage(error, '重跑成就检查失败'), { status: 500, expose: true }));
  }
});

export default router;
