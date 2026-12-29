/**
 * 开放专题包管理路由（B 端「运营中心 → 平台方向」）。
 *
 * 挂载: /api/admin/topic-packs（5 段管理员中间件链，见 bootstrap/routers.ts）
 *
 * 分层：本文件不 import 数据库客户端（`scripts/check-route-db-boundary.mjs` 棘轮），
 * 取数与业务一律走 `services/topic-pack/*`。
 *
 * 入参与错误走 develop 的两条仓库级棘轮：读 body 的 handler 前置 `validateBody`；
 * 业务错误一律 `next(error)` 交给全局错误处理输出统一信封，路由内不手写 4xx/5xx。
 */
import express, { NextFunction, Request, Response } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { validateBody } from '../../core/validation';
import { AppError, BadRequestError, ForbiddenError, NotFoundError } from '../../core/app-error';
import { checkIsAdmin } from '../../services/admin/admin-access.service';
import { authMiddleware } from '../../middleware/auth.middleware';
import { setAuditAction, setAuditAfter, setAuditBefore } from '../../middleware/audit-context';
import { logger } from '../../utils/logger';
import { MAX_UPLOAD_BYTES } from '../../services/materials/document-parser';
import { withMaterialParseSlot } from '../../services/materials/parse-gate';
import {
  createTopicPack,
  deleteTopicPack,
  getTopicPackDetail,
  getTopicPackStatsForAdmin,
  listPackMaterialViews,
  listTopicPacksForAdmin,
  setTopicPackAccessCode,
  updateTopicPack,
} from '../../services/topic-pack/topic-pack.service';
import {
  detachPackMaterial,
  isLocalDirSourceEnabled,
  purgeTopicPackMaterials,
  reorderPackMaterials,
  resolveAllowedLocalRoots,
  syncFromLocalDir,
  syncFromMcp,
  syncFromUpload,
} from '../../services/topic-pack/topic-pack-sync.service';
import { aggregatePackSessions } from '../../services/topic-pack/topic-pack.repo';
import {
  getValidationRun,
  listValidationRuns,
  startTopicPackValidation,
} from '../../services/topic-pack/topic-pack-validation.service';
import { exportTopicPack, importTopicPack } from '../../services/topic-pack/topic-pack-transfer.service';
import { triggerTopicPackReindex } from '../../services/topic-pack/topic-pack-atlas.service';
import { TOPIC_PACK_IMPORT_BODY_LIMIT } from '../../services/topic-pack/topic-pack.contract';
import { createAuditLog } from '../../services/platform/audit-log.service';

const router = express.Router();

router.use(authMiddleware);

const ensureAdmin = checkIsAdmin;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 10 },
});

/** multer 超限/字段错误 → 可读中文文案；未识别返回 null。 */
export function topicPackUploadErrorMessage(error: unknown): string | null {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === 'LIMIT_FILE_SIZE') {
    return `文件太大，单个文件不超过 ${Math.round(MAX_UPLOAD_BYTES / 1024 / 1024)}MB`;
  }
  if (code === 'LIMIT_FILE_COUNT') return '一次最多上传 10 个文件，请分批上传';
  if (code === 'LIMIT_UNEXPECTED_FILE') return '文件字段名应为 files，且一次最多上传 10 个文件';
  return null;
}

/**
 * 接收专题资料上传（最多 10 个文件）。multer 抛出的超限错误默认会落进全局
 * 500（MulterError 没有 status）；与 materials.routes 的 receiveSingleFile 同口径
 * 在这里映射成 400 + 可操作文案，运营才知道是「太大」还是「一次太多」。
 */
function receiveTopicPackFiles(req: Request, res: Response, next: NextFunction) {
  upload.array('files', 10)(req, res, (error: unknown) => {
    if (!error) return next();
    const message = topicPackUploadErrorMessage(error) || '文件上传失败，请重试';
    return next(new BadRequestError(message));
  });
}

/**
 * 请求体形状闸门：只拦「不是 JSON 对象」，未知字段原样透传（不裁剪）。
 * 字段级规则（标识格式、字数上限、状态流转、口令位数、导入包结构）由 service 统一校验
 * 并给出中文文案——service 按 unknown 做鸭子类型兜底，路由层写死类型反而会拦掉原本能过的请求。
 */
const jsonObjectSchema = z.object({}).passthrough();

/** 专题包导入的整包 JSON 可超过全局 2mb：仅在 admin 鉴权链之后按 50MB 解析（见 topic-pack.contract）。 */
const topicPackImportJsonParser = express.json({ limit: TOPIC_PACK_IMPORT_BODY_LIMIT });

const TOPIC_PACK_EXPORT_AUDIT_IP_MAX_CHARS = 100;
const TOPIC_PACK_EXPORT_AUDIT_UA_MAX_CHARS = 300;

/**
 * 导出审计：GET 导出不经过 admin-audit 的写操作审计（中间件只审计 POST/PUT/PATCH/DELETE），
 * 而专题包导出会带出全部资料正文。这里显式记一条 meta 审计（与 admin/export.ts 的导出审计同口径），
 * 只落包标识/份数/字符数，绝不落正文。失败仅告警，不影响导出。
 */
function writeTopicPackExportAudit(
  req: Request,
  packId: string,
  bundle: Awaited<ReturnType<typeof exportTopicPack>>,
  startedAt: number
): void {
  const markdownChars = bundle.materials.reduce((sum, material) => sum + material.markdown.length, 0);
  createAuditLog({
    adminId: req.user?.userId ?? null,
    adminName: req.user?.email ?? null,
    action: 'topic-pack-export',
    targetType: 'topic_pack',
    targetId: packId,
    method: req.method,
    path: req.originalUrl,
    statusCode: 200,
    success: true,
    requestJson: JSON.stringify({
      packId,
      slug: bundle.pack.slug,
      materials: bundle.materials.length,
      skipped: bundle.skipped.length,
      markdownChars,
    }),
    ip: (req.ip || 'unknown').toString().slice(0, TOPIC_PACK_EXPORT_AUDIT_IP_MAX_CHARS),
    userAgent: typeof req.headers['user-agent'] === 'string'
      ? req.headers['user-agent'].slice(0, TOPIC_PACK_EXPORT_AUDIT_UA_MAX_CHARS)
      : null,
    durationMs: Date.now() - startedAt,
  }).catch((error: unknown) => {
    logger.warn('[topic-pack] 导出审计写入失败（不影响导出响应）', {
      packId,
      error: error instanceof Error ? error.message : String(error),
    });
  });
}

/**
 * 统一错误出口：带数字 `status` 的业务错误原样交给全局错误处理，按该状态码返回；
 * 其余记日志后包成 500（兜底文案是对外可读的操作名，生产态也原样返回）。
 * 不依赖 `instanceof`——路由测试会 mock service 模块，跨模块类实例判定不可靠；
 * 状态码本身就是契约。
 */
function sendError(next: NextFunction, error: unknown, fallback: string) {
  const status = (error as { status?: unknown })?.status;
  if (typeof status === 'number' && status >= 400 && status < 600) {
    next(error);
    return;
  }
  logger.error(`${fallback}:`, error);
  next(new AppError(fallback, { status: 500, expose: true }));
}

/** 非管理员一律 403（由所在 handler 的 catch 转交全局错误信封），后续不再执行。 */
async function requireAdmin(req: Request): Promise<void> {
  if (!(await ensureAdmin(req.user?.userId))) throw new ForbiddenError('需要管理员权限');
}

/** 读数条：包数 / 启用数 / 有入口数 / 资料总数。 */
router.get('/stats', async (req: Request, res: Response, next: NextFunction) => {
  try {
    await requireAdmin(req);
    res.json({ success: true, data: await getTopicPackStatsForAdmin() });
  } catch (error) {
    sendError(next, error, '方向读数失败');
  }
});

/** 列表（服务端分页 + 状态筛选 + 关键词）。 */
router.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    await requireAdmin(req);
    const data = await listTopicPacksForAdmin({
      page: req.query.page,
      limit: req.query.limit,
      status: req.query.status,
      keyword: req.query.keyword,
      slug: req.query.slug,
    });
    res.json({ success: true, data });
  } catch (error) {
    sendError(next, error, '方向列表加载失败');
  }
});

/**
 * 资料源可用性（页面据此决定「本地目录」区块是否可点）：
 * 白名单未配置时，本地目录源 fail-closed 禁用。
 */
router.get('/source-capabilities', async (req: Request, res: Response, next: NextFunction) => {
  try {
    await requireAdmin(req);
    res.json({
      success: true,
      data: {
        upload: true,
        localDir: isLocalDirSourceEnabled(),
        localDirRoots: resolveAllowedLocalRoots(),
        mcp: true,
      },
    });
  } catch (error) {
    sendError(next, error, '资料源能力查询失败');
  }
});

/** 审计用「变更前快照」：读取失败（不存在/异常）不影响主操作。 */
async function readBeforeSnapshot(id: string) {
  try {
    const detail = await getTopicPackDetail(id);
    return detail ?? null;
  } catch {
    return null;
  }
}

router.get('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    await requireAdmin(req);
    res.json({ success: true, data: await getTopicPackDetail(req.params.id) });
  } catch (error) {
    sendError(next, error, '方向详情加载失败');
  }
});

router.post('/', validateBody(jsonObjectSchema), async (req: Request, res: Response, next: NextFunction) => {
  try {
    await requireAdmin(req);
    const created = await createTopicPack(req.body, req.user?.userId || null);
    setAuditAction(res, 'topic-pack-create', { targetType: 'topic_pack', targetId: created.id });
    setAuditAfter(res, created);
    res.status(201).json({ success: true, data: created });
  } catch (error) {
    sendError(next, error, '创建方向失败');
  }
});

router.put('/:id', validateBody(jsonObjectSchema), async (req: Request, res: Response, next: NextFunction) => {
  try {
    await requireAdmin(req);
    const before = await readBeforeSnapshot(req.params.id);
    const updated = await updateTopicPack(req.params.id, req.body);
    setAuditAction(res, 'topic-pack-update', { targetType: 'topic_pack', targetId: updated.id });
    if (before) setAuditBefore(res, before);
    setAuditAfter(res, updated);
    res.json({ success: true, data: updated });
  } catch (error) {
    sendError(next, error, '更新方向失败');
  }
});

router.delete('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    await requireAdmin(req);
    const before = await readBeforeSnapshot(req.params.id);
    const removed = await deleteTopicPack(req.params.id);
    // DB 行由外键级联删除；文件目录与索引同批清理（失败不影响删除结果，只记日志）。
    const purged = await purgeTopicPackMaterials(req.params.id).catch((error) => {
      logger.warn('[topic-pack] 资料目录清理失败（不影响删除）', {
        id: req.params.id,
        error: error instanceof Error ? error.message : String(error),
      });
      return 0;
    });
    setAuditAction(res, 'topic-pack-delete', { targetType: 'topic_pack', targetId: removed.id });
    if (before) setAuditBefore(res, before);
    res.json({ success: true, data: { id: removed.id, purgedFiles: purged } });
  } catch (error) {
    sendError(next, error, '删除方向失败');
  }
});

/** 访问口令：空串 = 清除。口令只存哈希，永不回读。 */
router.put('/:id/access-code', validateBody(jsonObjectSchema), async (req: Request, res: Response, next: NextFunction) => {
  try {
    await requireAdmin(req);
    const result = await setTopicPackAccessCode(req.params.id, req.body.code);
    setAuditAction(res, 'topic-pack-access-code', { targetType: 'topic_pack', targetId: req.params.id });
    setAuditAfter(res, result);
    res.json({ success: true, data: result });
  } catch (error) {
    sendError(next, error, '设置访问口令失败');
  }
});

/** 资料面板（三种来源并列展示）。 */
router.get('/:id/materials', async (req: Request, res: Response, next: NextFunction) => {
  try {
    await requireAdmin(req);
    const detail = await getTopicPackDetail(req.params.id);
    res.json({
      success: true,
      data: { items: await listPackMaterialViews(detail.id) },
    });
  } catch (error) {
    sendError(next, error, '资料列表加载失败');
  }
});

/** 上传同步：后台直接拖入文件。 */
router.post('/:id/materials/upload', receiveTopicPackFiles, async (req: Request, res: Response, next: NextFunction) => {
  try {
    await requireAdmin(req);
    const files = (req.files as Array<{ originalname?: string; buffer?: Buffer }> | undefined) || [];
    if (files.length === 0) throw new BadRequestError('没有收到文件');
    // 与用户上传、导入、目录/MCP 同步共用同一解析并发闸门：超限 429，不把多请求的解析内存叠加打满。
    const result = await withMaterialParseSlot(() =>
      syncFromUpload(
        req.params.id,
        files.map((file) => ({
          originalName: decodeUploadName(file.originalname || ''),
          buffer: file.buffer as Buffer,
        }))
      )
    );
    setAuditAction(res, 'topic-pack-sync-upload', { targetType: 'topic_pack', targetId: req.params.id });
    setAuditAfter(res, { added: result.added.length, updated: result.updated.length, failed: result.failed.length });
    res.json({ success: true, data: result });
  } catch (error) {
    sendError(next, error, '上传资料失败');
  }
});

/** 本地目录挂载 / 一键重扫。 */
router.post('/:id/materials/sync-local', validateBody(jsonObjectSchema), async (req: Request, res: Response, next: NextFunction) => {
  try {
    await requireAdmin(req);
    const result = await withMaterialParseSlot(() => syncFromLocalDir(req.params.id, req.body.path));
    setAuditAction(res, 'topic-pack-sync-local', { targetType: 'topic_pack', targetId: req.params.id });
    setAuditAfter(res, { added: result.added.length, updated: result.updated.length, removed: result.removed.length });
    res.json({ success: true, data: result });
  } catch (error) {
    sendError(next, error, '本地目录同步失败');
  }
});

/** MCP 知识库同步（快照）。 */
router.post('/:id/materials/sync-mcp', validateBody(jsonObjectSchema), async (req: Request, res: Response, next: NextFunction) => {
  try {
    await requireAdmin(req);
    const result = await withMaterialParseSlot(() =>
      syncFromMcp(req.params.id, {
        toolId: req.body.toolId,
        params: req.body.params && typeof req.body.params === 'object' ? req.body.params : {},
        titlePrefix: typeof req.body.titlePrefix === 'string' ? req.body.titlePrefix : undefined,
      })
    );
    setAuditAction(res, 'topic-pack-sync-mcp', { targetType: 'topic_pack', targetId: req.params.id });
    setAuditAfter(res, {
      added: result.added.length,
      updated: result.updated.length,
      removed: result.removed.length,
      failed: result.failed.length,
    });
    res.json({ success: true, data: result });
  } catch (error) {
    sendError(next, error, 'MCP 同步失败');
  }
});

/** 摘除单份资料（索引 + 磁盘）。 */
router.delete('/:id/materials/:materialId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    await requireAdmin(req);
    await detachPackMaterial(req.params.id, req.params.materialId);
    setAuditAction(res, 'topic-pack-material-detach', {
      targetType: 'topic_pack',
      targetId: req.params.id,
    });
    setAuditAfter(res, { materialId: req.params.materialId });
    res.json({ success: true, data: { materialId: req.params.materialId } });
  } catch (error) {
    sendError(next, error, '摘除资料失败');
  }
});

/** 重排资料顺序（影响注入时的优先次序）。 */
router.put('/:id/materials/order', validateBody(jsonObjectSchema), async (req: Request, res: Response, next: NextFunction) => {
  try {
    await requireAdmin(req);
    const ids = Array.isArray(req.body.materialIds) ? req.body.materialIds.map(String) : [];
    await reorderPackMaterials(req.params.id, ids);
    setAuditAction(res, 'topic-pack-material-order', { targetType: 'topic_pack', targetId: req.params.id });
    res.json({ success: true, data: { ordered: ids.length } });
  } catch (error) {
    sendError(next, error, '重排资料失败');
  }
});

/** 手动触发重建专题全景地图与离线索引（Brief + 向量侧车，低并发后台队列）。 */
router.post('/:id/reindex', async (req: Request, res: Response, next: NextFunction) => {
  try {
    await requireAdmin(req);
    const summary = await triggerTopicPackReindex(req.params.id);
    setAuditAction(res, 'topic-pack-reindex', { targetType: 'topic_pack', targetId: req.params.id });
    setAuditAfter(res, { status: summary.status, totalDocs: summary.totalDocs });
    res.json({ success: true, data: summary });
  } catch (error) {
    sendError(next, error, '重建专题索引失败');
  }
});

/** 专题下的会话聚合（会话数 / 有路径数）。 */
router.get('/:id/sessions', async (req: Request, res: Response, next: NextFunction) => {
  try {
    await requireAdmin(req);
    const detail = await getTopicPackDetail(req.params.id);
    const stats = await aggregatePackSessions(detail.id);
    res.json({ success: true, data: stats });
  } catch (error) {
    sendError(next, error, '方向会话统计失败');
  }
});

/**
 * 验课：挑两个不同 goalType 的虚拟学习者，绑本专题跑 Goal→Path，收集路径结构、
 * 资料引用覆盖、边界 canary 命中与单会话成本。
 *
 * 异步：立即返回 runId，前端按 GET /:id/validate/:runId 轮询。Goal→Path 单画像实测
 * 分钟级，同步等待必然超时。
 */
router.post('/:id/validate', validateBody(jsonObjectSchema), async (req: Request, res: Response, next: NextFunction) => {
  try {
    await requireAdmin(req);
    const profileIds = Array.isArray(req.body.profileIds) ? req.body.profileIds.map(String) : undefined;
    const count = Number(req.body.count);
    const started = await startTopicPackValidation(req.params.id, req.user?.userId || null, {
      ...(profileIds?.length ? { profileIds } : {}),
      ...(Number.isFinite(count) ? { count } : {}),
    });
    setAuditAction(res, 'topic-pack-validate', { targetType: 'topic_pack', targetId: req.params.id });
    setAuditAfter(res, { runId: started.runId, profileIds: started.personae.map((p) => p.profileId) });
    res.json({ success: true, data: started });
  } catch (error) {
    sendError(next, error, '启动验课失败');
  }
});

/** 验课运行状态 / 结果（轮询）。 */
router.get('/:id/validate/:runId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    await requireAdmin(req);
    const run = await getValidationRun(req.params.runId);
    if (run.packId !== req.params.id) throw new NotFoundError('验课记录不属于该方向');
    res.json({ success: true, data: run });
  } catch (error) {
    sendError(next, error, '读取验课结果失败');
  }
});

/** 历史验课运行（抽屉直接展示最新一次）。 */
router.get('/:id/validations', async (req: Request, res: Response, next: NextFunction) => {
  try {
    await requireAdmin(req);
    const limit = Number(req.query.limit) || 10;
    res.json({ success: true, data: await listValidationRuns(req.params.id, limit) });
  } catch (error) {
    sendError(next, error, '读取验课历史失败');
  }
});

/** 导出：声明 + 资料正文 + 校验和（共建 / 迁移用）。GET 不进写操作审计 → handler 内显式写导出审计。 */
router.get('/:id/export', async (req: Request, res: Response, next: NextFunction) => {
  const startedAt = Date.now();
  try {
    await requireAdmin(req);
    const bundle = await exportTopicPack(req.params.id);
    writeTopicPackExportAudit(req, req.params.id, bundle, startedAt);
    res.json({ success: true, data: bundle });
  } catch (error) {
    sendError(next, error, '导出方向失败');
  }
});

/** 导入：总是建新包（draft，不自动开放），slug 冲突自动加后缀。 */
router.post('/import', topicPackImportJsonParser, validateBody(jsonObjectSchema), async (req: Request, res: Response, next: NextFunction) => {
  try {
    await requireAdmin(req);
    const result = await withMaterialParseSlot(() => importTopicPack(req.body, req.user?.userId || null));
    setAuditAction(res, 'topic-pack-import', { targetType: 'topic_pack', targetId: result.packId });
    setAuditAfter(res, {
      slug: result.slug,
      added: result.added.length,
      failed: result.failed.length,
      failedCount: result.failedCount,
      failedTruncated: result.failedTruncated,
      checksumMismatch: result.checksumMismatch,
    });
    res.json({ success: true, data: result });
  } catch (error) {
    sendError(next, error, '导入方向失败');
  }
});

/**
 * multer（busboy 默认 latin1）会把 UTF-8 文件名按 latin1 解码，
 * 中文名会变乱码；此处按需还原（与 routes/materials.routes.ts 同口径）。
 */
function decodeUploadName(raw: string): string {
  const name = String(raw || '');
  if (!name) return '';
  if (!/[\u0080-\u00ff]/.test(name)) return name;
  const restored = Buffer.from(name, 'latin1').toString('utf8');
  return restored.includes('\uFFFD') ? name : restored;
}

export default router;
