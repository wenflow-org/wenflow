// 用户管理路由
import express from 'express';
import bcrypt from 'bcryptjs';
import { checkIsAdmin } from '../../services/admin-access.service';
import {
  findUsersForAdminList,
  countUsersWhere,
  findUserDetailForAdmin,
  findUserByEmail,
  createUser,
  updateUser,
  findUserEditableFields,
  countActiveAdmins,
  findVirtualLearnerUserIds,
  findActiveAdminIdsInBatch,
  findBatchDeleteTargets,
  softDeleteUsersBatch,
  findUserForRoleAudit,
  findUserDeleteTarget,
  findUserRestoreTarget,
} from '../../services/users/user.repo';
import { revokeAdminSessions } from '../../services/admin-session.service';
import { revokeAllUserSessions } from '../../services/auth/user-session.service';
import { authMiddleware } from '../../middleware/auth.middleware';
import { setAuditAction, setAuditBefore, setAuditAfter } from '../../middleware/audit-context';
import { clearLoginLockout } from '../../middleware/login-rate-limit.middleware';
import { randomUUID as uuidv4 } from 'crypto';
import { logger } from '../../utils/logger';
import { buildNonVirtualUserWhere, isTestAccountUser } from '../../utils/test-account';
import { z } from 'zod';
import { validateBody } from '../../core/validation';

const router = express.Router();

// 需要管理员权限
router.use(authMiddleware);

const SALT_ROUNDS = 10;

// 创建用户：email/password/name 必填；role 白名单、currentLevel 默认 beginner、xp 数字转换。
// isAdmin 保持宽松（handler 里按 `=== true || === 'true'` 严格判定），避免把旧客户端传的
// 字符串/数字直接判成 400。
const createUserBodySchema = z.object({
  email: z.string().min(1, 'email、password、name 为必填项'),
  password: z.string().min(1, 'email、password、name 为必填项'),
  name: z.string().min(1, 'email、password、name 为必填项'),
  role: z.enum(['user', 'admin'], { errorMap: () => ({ message: 'role 仅支持 user / admin' }) }).default('user'),
  currentLevel: z.string().default('beginner'),
  xp: z.coerce.number().default(0),
  isAdmin: z.union([z.boolean(), z.string(), z.number()]).optional(),
}).passthrough();

// 更新用户：全部字段可选（PATCH 语义），数值仍按原 handler 的 Number(xp) || 0 口径转换。
const updateUserBodySchema = z.object({
  name: z.string().optional(),
  email: z.string().optional(),
  isAdmin: z.union([z.boolean(), z.string(), z.number()]).optional(),
  currentLevel: z.string().optional(),
  xp: z.coerce.number().optional(),
  password: z.string().optional(),
}).passthrough().default({});

// 批量删除：1-100 个用户 ID 字符串。
const batchDeleteUsersBodySchema = z.object({
  ids: z
    .array(z.string())
    .min(1, 'ids 必须是 1-100 个用户 ID 字符串的数组')
    .max(100, 'ids 必须是 1-100 个用户 ID 字符串的数组'),
}).passthrough();

// 兼容旧接口：角色只能是 admin / user。
const updateUserRoleBodySchema = z.object({
  role: z.enum(['admin', 'user'], { errorMap: () => ({ message: 'role 仅支持 admin 或 user' }) }),
}).passthrough();

function validatePasswordRule(password: string): string | null {
  if (password.length < 8) return '密码至少 8 位';
  if (!/[a-zA-Z]/.test(password)) return '密码必须包含字母';
  if (!/[0-9]/.test(password)) return '密码必须包含数字';
  return null;
}

const ensureAdmin = checkIsAdmin;

const requireAdmin = async (operatorId?: string) => {
  if (!operatorId || !(await ensureAdmin(operatorId))) {
    return {
      ok: false,
      response: {
        success: false,
        error: { message: '需要管理员权限' }
      }
    };
  }

  return { ok: true };
};

// 获取用户列表
router.get('/', async (req, res, next) => {
  try {
    const { search, role, status } = req.query;
    // 数值参数安全解析（2026-10-08 端到端验证：?limit=abc / ?page=abc 曾直接 500）：
    // 此前 Number(limit) 原样进 Prisma，'abc' → NaN → prisma.users.findMany 抛错，
    // 500 响应还把 Prisma 调用细节回给了客户端。判例同 memory-traces / memory-review / session-console。
    // 上限 1000 对齐前端全量加载契约（live.ts LIVE_LIST_FULL_LIMIT）：前端传 1000 做全量
    // 拉取 + 客户端分页/搜索，此前钳在 200 时请求 1000 静默只回 200 行——页头「共 N 人」
    // 变成「已载行数」，第 201 名之后的用户在列表/搜索里不可达（2026-10-10 走查实锤：
    // 真实集合 269 人显示「共 200 人」）。管理端路由 + 仍有界（1000），外行防御不变。
    const rawLimit = Number(req.query.limit);
    const limitNum = Number.isFinite(rawLimit) ? Math.min(Math.max(Math.round(rawLimit), 1), 1000) : 20;
    const rawPage = Number(req.query.page);
    const pageNum = Number.isFinite(rawPage) ? Math.max(Math.round(rawPage), 1) : 1;
    const skip = (pageNum - 1) * limitNum;

    // Phase 2：status=deleted 反转为「仅已删账号」（恢复入口/已删列表）；其余维持默认隐藏
    const where: any = status === 'deleted' ? { deletedAt: { not: null } } : { deletedAt: null };

    // 账号列表 = 全部非虚拟账号（2026-10-21 用户拍板「没有测试，测试只是备注」）：
    // 虚拟学习者是无凭据的仿真身份，归虚拟学习者域，不进本页；
    // 测试/审计账号照常列出，行内以「测试」备注标识，不再有「真实 / 测试」视角开关。
    // 已删除视图不叠加口径（回收站需展示全量账号以恢复）。
    if (status !== 'deleted') {
      Object.assign(where, await buildNonVirtualUserWhere());
    }

    // 搜索条件（与测试视角的 OR 块用 AND 组合——直接写 where.OR 会互覆，测试+搜索变全量搜索）
    if (search) {
      const searchOr: any = [{ name: { contains: search } }, { email: { contains: search } }];
      if (where.OR) {
        where.AND = [{ OR: where.OR }, { OR: searchOr }];
        delete where.OR;
      } else {
        where.OR = searchOr;
      }
    }

    // 角色筛选
    if (role === 'admin') {
      where.isAdmin = true;
    } else if (role === 'user') {
      where.isAdmin = false;
    }

    const [users, total] = await Promise.all([
      findUsersForAdminList(where, skip, limitNum),
      countUsersWhere(where)
    ]);

    res.json({
      success: true,
      data: {
        users: users.map((u) => ({
          ...u,
          /** 数据隔离标记（includeTest=true 时供前端灰标：虚拟学习者 / 测试账号） */
          isVirtualLearner: u.isVirtualLearner,
          isTestAccount: isTestAccountUser(u),
        })),
        pagination: {
          total,
          page: pageNum,
          limit: limitNum
        }
      }
    });
  } catch (error: any) {
    next(error);
  }
});

// 获取用户详情
router.get('/:id', async (req, res, next) => {
  try {
    const userId = req.params.id;

    // 默认隐藏已软删用户（详情 404 语义）；includeDeleted=1 时放行（已删列表的详情/恢复入口）
    const includeDeleted = (req.query as { includeDeleted?: string } | undefined)?.includeDeleted === '1';

    const user = await findUserDetailForAdmin(userId, includeDeleted);

    if (!user) {
      return res.status(404).json({
        success: false,
        error: { message: '用户不存在' }
      });
    }

    res.json({
      success: true,
      data: user
    });
  } catch (error: any) {
    next(error);
  }
});

// 创建用户
router.post('/', validateBody(createUserBodySchema), async (req, res, next) => {
  try {
    const operatorId = req.user?.userId;
    const permission = await requireAdmin(operatorId);
    if (!permission.ok) {
      return res.status(403).json(permission.response);
    }

    const {
      email,
      password,
      name,
      role = 'user',
      currentLevel = 'beginner',
      xp = 0,
      isAdmin
    } = req.body;

    if (!email || !password || !name) {
      return res.status(400).json({
        success: false,
        error: { message: 'email、password、name 为必填项' }
      });
    }

    const passwordError = validatePasswordRule(String(password));
    if (passwordError) {
      return res.status(400).json({
        success: false,
        error: { message: passwordError }
      });
    }

    // isAdmin 严格布尔解析：仅接受 true（兼容字符串 'true'），
    // 避免 Boolean('false') 之类的字符串陷阱把用户误判为管理员
    const adminFlag = isAdmin === true || isAdmin === 'true';

    const allowedRoles = ['user', 'admin'];
    if (typeof role !== 'string' || !allowedRoles.includes(role)) {
      return res.status(400).json({
        success: false,
        error: { message: `role 仅支持 ${allowedRoles.join(' / ')}` }
      });
    }

    // isAdmin 与 role 强绑定：管理员时强制 'admin'；
    // 非管理员时不允许 role 为 'admin'（忽略并降级为 'user'）
    const finalRole = adminFlag ? 'admin' : (role === 'admin' ? 'user' : role);

    const existing = await findUserByEmail(email);
    if (existing) {
      return res.status(409).json({
        success: false,
        error: { message: '邮箱已存在' }
      });
    }

    const hashedPassword = await bcrypt.hash(String(password), SALT_ROUNDS);

    const user = await createUser({
      data: {
        id: uuidv4(),
        email: String(email),
        name: String(name),
        password: hashedPassword,
        role: finalRole,
        currentLevel: String(currentLevel),
        xp: Number(xp) || 0,
        isAdmin: adminFlag,
        updatedAt: new Date()
      },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        currentLevel: true,
        xp: true,
        isAdmin: true,
        createdAt: true
      }
    });

    res.status(201).json({
      success: true,
      data: user
    });
  } catch (error: any) {
    next(error);
  }
});

// 更新用户
router.patch('/:id', validateBody(updateUserBodySchema), async (req, res, next) => {
  try {
    const operatorId = req.user?.userId;
    const permission = await requireAdmin(operatorId);
    if (!permission.ok) {
      return res.status(403).json(permission.response);
    }

    const userId = req.params.id;
    const { name, email, isAdmin, currentLevel, xp, password } = req.body;

    const existing = await findUserEditableFields(userId);

    if (!existing) {
      return res.status(404).json({
        success: false,
        error: { message: '用户不存在' }
      });
    }

    if (typeof isAdmin === 'boolean' && userId === operatorId && isAdmin === false) {
      return res.status(400).json({
        success: false,
        error: { message: '不能取消当前登录管理员的管理员权限' }
      });
    }

    // 最后管理员保护：把管理员降为普通用户前，确认降级后仍留有管理员
    // （2026-10-14 用户拍板把下限从 2 放宽到 1——只挡真正最后一个。旧实现判 remaining <= 1，
    //   实际是「必须留 2 名」，与文案「最后的管理员」自相矛盾：2 名管理员时谁都降不了）
    if (typeof isAdmin === 'boolean' && isAdmin === false && existing.isAdmin) {
      const remainingAdmins = await countActiveAdmins() - 1;
      if (remainingAdmins < 1) {
        return res.status(409).json({
          success: false,
          error: {
            code: 'LAST_ADMIN_PROTECTED',
            message: '系统至少需要保留 1 名管理员，无法降级最后的管理员'
          }
        });
      }
    }

    if (email && email !== existing.email) {
      const duplicated = await findUserByEmail(String(email));
      if (duplicated) {
        return res.status(409).json({
          success: false,
          error: { message: '邮箱已存在' }
        });
      }
    }

    const data: any = {
      ...(name !== undefined && { name: String(name) }),
      ...(email !== undefined && { email: String(email) }),
      ...(typeof isAdmin === 'boolean' && { isAdmin, role: isAdmin ? 'admin' : 'user' }),
      ...(currentLevel !== undefined && { currentLevel: String(currentLevel) }),
      ...(xp !== undefined && { xp: Number(xp) || 0 }),
      updatedAt: new Date()
    };

    if (password) {
      const passwordError = validatePasswordRule(String(password));
      if (passwordError) {
        return res.status(400).json({
          success: false,
          error: { message: passwordError }
        });
      }
      data.password = await bcrypt.hash(String(password), SALT_ROUNDS);
      // 管理员重置密码：递增 tokenVersion，该用户所有旧 JWT 立即失效
      data.tokenVersion = { increment: 1 };
    }

    const updated = await updateUser({
      where: { id: userId },
      data,
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        isAdmin: true,
        currentLevel: true,
        xp: true,
        createdAt: true,
        updatedAt: true
      }
    });

    // 安全审计 M5：只有实际改密才联动吊销会话。tokenVersion 只拦截用户侧 JWT，
    // admin 认证链不消费该字段——不吊销的话被改密管理员的旧 token（记住登录 7 天）仍然有效。
    // 仅改 name/xp/email 等资料字段不得踢下线（此前吊销在 if (password) 块外，属误伤）。
    if (password) {
      try {
        await revokeAdminSessions({ adminId: userId, revokedAt: null });
      } catch (revokeError) {
        // 吊销失败不阻塞改密结果，但必须留痕（旧 admin 会话将继续有效直至过期）
        logger.error('[admin-users] 改密后吊销管理员会话失败:', revokeError);
      }
      // 同步吊销该用户的用户侧会话（安全审计 M2；tokenVersion 仍是主吊销手段）
      await revokeAllUserSessions(userId);
    }

    res.json({
      success: true,
      data: updated
    });
  } catch (error: any) {
    next(error);
  }
});

// 解除登录锁定（2026-12-01）：登录限速按 username+IP / username 累计，超限后只能等窗口过期。
// 这里给运营一个带审计的一键出口：清内存桶 + 删除该账号失败审计 + 写 ADMIN_UNLOCK 成功标记。
router.post('/:id/unlock-login', async (req, res, next) => {
  try {
    const operatorId = req.user?.userId;
    const permission = await requireAdmin(operatorId);
    if (!permission.ok) {
      return res.status(403).json(permission.response);
    }

    const userId = req.params.id;
    const user = await findUserDetailForAdmin(userId, true);
    if (!user) {
      return res.status(404).json({ success: false, error: { message: '用户不存在' } });
    }

    setAuditAction(res, 'user-unlock-login', { targetType: 'user', targetId: userId });
    setAuditBefore(res, { id: user.id, name: user.name, email: user.email });
    // 登录名可能是 name 或 email，两套 key 都清，避免“解了但还是登不上”。
    await clearLoginLockout(user.name);
    if (user.email && user.email !== user.name) {
      await clearLoginLockout(user.email);
    }
    setAuditAfter(res, { unlocked: true });

    res.json({
      success: true,
      data: { id: user.id, name: user.name, email: user.email }
    });
  } catch (error: any) {
    next(error);
  }
});

// 批量删除用户
router.post('/batch-delete', validateBody(batchDeleteUsersBodySchema), async (req, res, next) => {
  try {
    const operatorId = req.user?.userId;
    const permission = await requireAdmin(operatorId);
    if (!permission.ok) {
      return res.status(403).json(permission.response);
    }

    const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
    if (!(Array.isArray(ids) && ids.length > 0 && ids.length <= 100 && ids.every((item: any) => typeof item === 'string'))) {
      return res.status(400).json({
        success: false,
        error: { message: 'ids 必须是 1-100 个用户 ID 字符串的数组' }
      });
    }

    if (operatorId && ids.includes(operatorId)) {
      return res.status(400).json({
        success: false,
        error: { message: '批量删除中不能包含当前登录管理员账号' }
      });
    }

    // 虚拟学习者保护：虚拟用户由虚拟学习者管理模块维护，不允许在此直接删除
    const virtualProfiles = await findVirtualLearnerUserIds(ids);
    if (virtualProfiles.length > 0) {
      return res.status(409).json({
        success: false,
        error: {
          code: 'VIRTUAL_LEARNER_PROTECTED',
          message: `以下用户是虚拟学习者底层账号，请在「虚拟学习者管理」中处理：${virtualProfiles.map((p) => p.userId).join(', ')}`
        }
      });
    }

    // 最后管理员保护：删除管理员前统计删除后的剩余管理员数量（软删管理员不计入）
    // 2026-10-14 下限 2→1（同降级处）：批里含管理员时，只有把管理员清空才拦
    const adminsInBatch = await findActiveAdminIdsInBatch(ids);
    if (adminsInBatch.length > 0) {
      const remainingAdmins = await countActiveAdmins() - adminsInBatch.length;
      if (remainingAdmins < 1) {
        return res.status(409).json({
          success: false,
          error: {
            code: 'LAST_ADMIN_PROTECTED',
            message: '系统至少需要保留 1 名管理员，批量删除中不能包含最后的管理员'
          }
        });
      }
    }

    // 操作审计：批量删除前快照目标账号
    const targets = await findBatchDeleteTargets(ids);
    setAuditAction(res, 'user-batch-delete', { targetType: 'user' });
    setAuditBefore(res, targets);

    // 软删除：仅标记未删除的账号（deletedAt: null 兜底幂等），历史数据保留
    const deletedAt = new Date();
    const result = await softDeleteUsersBatch(ids, deletedAt, operatorId);

    logger.info('用户已批量软删除', { count: result.count, deletedBy: operatorId });

    res.json({
      success: true,
      data: {
        deletedCount: result.count
      }
    });
  } catch (error: any) {
    next(error);
  }
});

// 兼容旧接口：更新用户角色
router.patch('/:id/role', validateBody(updateUserRoleBodySchema), async (req, res, next) => {
  try {
    const operatorId = req.user?.userId;
    const permission = await requireAdmin(operatorId);
    if (!permission.ok) {
      return res.status(403).json(permission.response);
    }

    const userId = req.params.id;
    const { role } = req.body;

    if (!['admin', 'user'].includes(role)) {
      return res.status(400).json({
        success: false,
        error: { message: 'role 仅支持 admin 或 user' }
      });
    }

    if (userId === operatorId && role !== 'admin') {
      return res.status(400).json({
        success: false,
        error: { message: '不能取消当前登录管理员的管理员权限' }
      });
    }

    // 操作审计：角色变更前快照旧实体
    const existing = await findUserForRoleAudit(userId);
    setAuditAction(res, 'user-role-change', { targetType: 'user', targetId: userId });
    setAuditBefore(res, existing);

    const updated = await updateUser({
      where: { id: userId },
      data: {
        role,
        isAdmin: role === 'admin',
        updatedAt: new Date()
      },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        isAdmin: true,
        currentLevel: true,
        xp: true,
        updatedAt: true
      }
    });

    res.json({
      success: true,
      data: updated
    });
  } catch (error: any) {
    next(error);
  }
});

// 删除用户
router.delete('/:id', async (req, res, next) => {
  try {
    const operatorId = req.user?.userId;
    const permission = await requireAdmin(operatorId);
    if (!permission.ok) {
      return res.status(403).json(permission.response);
    }

    const userId = req.params.id;
    if (userId === operatorId) {
      return res.status(400).json({
        success: false,
        error: { message: '不能删除当前登录管理员账号' }
      });
    }

    const target = await findUserDeleteTarget(userId);

    if (!target) {
      return res.status(404).json({
        success: false,
        error: { message: '用户不存在' }
      });
    }

    // 已软删账号重复删除：409 幂等语义，与 404 区分
    if (target.deletedAt) {
      return res.status(409).json({
        success: false,
        error: {
          code: 'ALREADY_DELETED',
          message: '用户已被删除'
        }
      });
    }

    // 最后管理员保护：删除管理员前统计删除后的剩余管理员数量（软删管理员不计入）
    // 2026-10-14 下限 2→1（同降级处）：只挡真正最后一个管理员
    if (target.isAdmin) {
      const remainingAdmins = await countActiveAdmins() - 1;
      if (remainingAdmins < 1) {
        return res.status(409).json({
          success: false,
          error: {
            code: 'LAST_ADMIN_PROTECTED',
            message: '系统至少需要保留 1 名管理员，无法删除最后的管理员'
          }
        });
      }
    }

    // 操作审计：删除前快照旧实体（软删幂等分支已在上面提前返回）
    setAuditAction(res, 'user-delete', { targetType: 'user', targetId: userId });
    setAuditBefore(res, target);

    // 软删除：仅标记，历史数据（学习路径/会话/成就等）全部保留
    const deletedAt = new Date();
    await updateUser({
      where: { id: userId },
      data: { deletedAt, deletedBy: operatorId, updatedAt: deletedAt }
    });

    logger.info('用户已软删除', { userId, deletedBy: operatorId });

    res.json({
      success: true,
      message: '删除成功'
    });
  } catch (error: any) {
    next(error);
  }
});

// 恢复已软删用户（Phase 2）
router.post('/:id/restore', async (req, res, next) => {
  try {
    const operatorId = req.user?.userId;
    const permission = await requireAdmin(operatorId);
    if (!permission.ok) {
      return res.status(403).json(permission.response);
    }

    const userId = req.params.id;

    const target = await findUserRestoreTarget(userId);

    if (!target) {
      return res.status(404).json({
        success: false,
        error: { message: '用户不存在' }
      });
    }

    // 未软删账号重复恢复：409 幂等语义（与 DELETE 的 ALREADY_DELETED 对称）
    if (!target.deletedAt) {
      return res.status(409).json({
        success: false,
        error: {
          code: 'NOT_DELETED',
          message: '用户未被删除'
        }
      });
    }

    // 身份保留策略（Phase 1 决策）：软删不释放 email/name，恢复无需查重
    const restored = await updateUser({
      where: { id: userId },
      data: { deletedAt: null, deletedBy: null, updatedAt: new Date() },
      select: {
        id: true,
        email: true,
        name: true,
        isAdmin: true,
        deletedAt: true
      }
    });

    logger.info('用户已恢复', { userId, restoredBy: operatorId });

    res.json({
      success: true,
      data: restored
    });
  } catch (error: any) {
    next(error);
  }
});

export default router;
