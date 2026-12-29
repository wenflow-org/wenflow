/**
 * 上传资料路由：文本型文档的上传 / 列表 / 预览 / 删除。
 *
 * 设计：路由只做「入参清洗 + 状态码映射」，解析与落盘在
 * `services/materials/*`（遵守 routes 层不直连 DB/IO 的分层约定）。
 * 鉴权在 `bootstrap/routers.ts` 挂载处统一施加（与 goal-conversation 同档）。
 */
import express, { NextFunction, Request, Response } from 'express';
import multer from 'multer';
import { logger } from '../utils/logger';
import { MAX_UPLOAD_BYTES, classifyDocumentExtension, getDocumentExt } from '../services/materials/document-parser';
import {
  deleteMaterial,
  getMaterialLibraryStats,
  listMaterials,
  readMaterial,
  saveUploadedMaterial,
} from '../services/materials/material-upload.service';
import { extractSectionWindow } from '../services/materials/material-sections';
import { getMaterialUsageMap } from '../services/materials/material-usage.service';
import { isMaterialSemanticEnabled, recallMaterialChunks } from '../services/materials/material-semantic.service';
import { releaseMaterialParseSlot, tryAcquireMaterialParseSlot } from '../services/materials/parse-gate';
import { resolveTopicPackMaterialForLearner } from '../services/topic-pack/topic-pack.service';
import {
  AppError,
  BadRequestError,
  NotFoundError,
  UnauthorizedError,
  isAppError,
} from '../core/app-error';

const router = express.Router();

/** 兼容既有导出：解析并发上限的唯一来源是共享解析闸门（用户上传与专题包同一上限）。 */
export { MAX_CONCURRENT_MATERIAL_PARSES } from '../services/materials/parse-gate';

/**
 * S-6：资料解析并发上限统一由 `services/materials/parse-gate` 提供，用户上传与专题包
 * 上传/导入/本地目录/MCP 同步共用同一份闸门（单进程内，单实例部署下即全局上限）。
 * officeparser 是进程内 CPU/内存密集解析；超过上限直接 429 提示稍后重试，不在进程内排队堆内存。
 */

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 },
  // 在落入内存前按扩展名挡掉明确不支持的类型；legacy（.doc/.ppt/.xls）放行给解析器，
  // 由它返回“另存为 docx/pptx/xlsx”的针对性文案。
  fileFilter: (_req, file, callback) => {
    const ext = getDocumentExt(decodeUploadName(file.originalname || ''));
    if (classifyDocumentExtension(ext) === 'unsupported') {
      callback(Object.assign(new Error('UNSUPPORTED_FILE_TYPE'), { code: 'UNSUPPORTED_FILE_TYPE' }));
      return;
    }
    callback(null, true);
  },
});

/**
 * multer（busboy 默认 latin1）会把 UTF-8 文件名按 latin1 解码，
 * 中文名会变乱码；此处按需还原（还原后出现替换符则保留原值）。
 */
function decodeUploadName(raw: string): string {
  const name = String(raw || '');
  if (!name) return '';
  if (!/[\u0080-\u00ff]/.test(name)) return name;
  const restored = Buffer.from(name, 'latin1').toString('utf8');
  return restored.includes('\uFFFD') ? name : restored;
}

/** 单文件接收中间件：把 multer 的错误（含超限）映射成统一 400。 */
function receiveSingleFile(req: Request, res: Response, next: NextFunction) {
  upload.single('file')(req, res, (error: unknown) => {
    if (!error) return next();
    const code = (error as { code?: string })?.code;
    const message = code === 'LIMIT_FILE_SIZE'
      ? `文件太大，单个文件不超过 ${Math.round(MAX_UPLOAD_BYTES / 1024 / 1024)} MB`
      : code === 'UNSUPPORTED_FILE_TYPE'
        ? '仅支持文本型文件：PDF、Word(.docx)、PPT(.pptx)、Excel(.xlsx)、TXT、Markdown、CSV、RTF、EPUB'
        : '文件上传失败，请重试';
    return next(new BadRequestError(message));
  });
}

function requireUserId(req: Request): string {
  const userId = req.user?.userId;
  if (!userId) {
    throw new UnauthorizedError('用户未认证');
  }
  return userId;
}

/** 上传一份资料并解析（只支持文本型；扫描件/老格式在 400 里带 reason）。 */
router.post('/', receiveSingleFile, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = requireUserId(req);
    const file = (req as Request & { file?: { originalname?: string; buffer?: Buffer } }).file;
    if (!file?.buffer) {
      throw new BadRequestError('没有收到文件');
    }
    // 与专题包上传/导入/同步共用同一解析闸门：任一入口占满后，用户上传同样直接 429。
    if (!tryAcquireMaterialParseSlot()) {
      throw new AppError('资料解析任务较多，请稍后重试', { status: 429, code: 'MATERIAL_PARSE_BUSY', expose: true });
    }
    let result;
    try {
      result = await saveUploadedMaterial({
        userId,
        originalName: decodeUploadName(file.originalname || ''),
        buffer: file.buffer,
      });
    } finally {
      releaseMaterialParseSlot();
    }
    if (!result.ok) {
      throw new BadRequestError(result.message, { reason: result.reason });
    }
    return res.json({ success: true, data: result.record });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    logger.error('上传资料失败:', error);
    return next(new AppError('资料处理失败，请稍后重试', { status: 500, expose: true }));
  }
});

/**
 * 列出当前用户已上传（且解析成功）的资料。
 * `?usage=1` 时附带“被哪些路径采用/引用”的只读投影（需解析路径模板，默认不开启）。
 */
router.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = requireUserId(req);
    const items = listMaterials(userId);
    const withUsage = ['1', 'true', 'yes'].includes(String(req.query.usage || '').toLowerCase());
    const usageMap = withUsage ? await getMaterialUsageMap(userId) : null;
    return res.json({
      success: true,
      data: {
        items: usageMap
          ? items.map((item) => ({ ...item, usage: usageMap.get(item.id) || null }))
          : items,
        library: getMaterialLibraryStats(userId),
      },
    });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    logger.error('列出资料失败:', error);
    return next(new AppError('获取资料列表失败，请稍后重试', { status: 500, expose: true }));
  }
});

/**
 * 语义召回（基础设施模型 embedding/rerank 的业务出口）：
 *   GET /:id/recall?q=…&topK=…&rerank=1   —— 在单份资料内召回最相关的原文块
 *   GET /recall?q=…&topK=…&rerank=1       —— 在当前用户最近若干资料里跨库召回
 * 未启用语义层（MATERIAL_SEMANTIC_DISABLED=1）时返回空列表 + enabled=false，不报错。
 */
router.get('/:id/recall', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = requireUserId(req);
    const query = String((req.query.q as string) || '').trim();
    if (!query) throw new BadRequestError('缺少查询词 q');
    const topK = Math.min(Math.max(Number(req.query.topK) || 6, 1), 20);
    const rerank = ['1', 'true', 'yes'].includes(String(req.query.rerank || '').toLowerCase());
    const hits = await recallMaterialChunks({
      userId,
      query,
      materialIds: [String(req.params.id || '')],
      topK,
      rerank,
    });
    return res.json({ success: true, data: { enabled: isMaterialSemanticEnabled(), hits } });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    logger.error('资料语义召回失败:', error);
    return next(new AppError('语义召回失败，请稍后重试', { status: 500, expose: true }));
  }
});

/** 跨库语义召回（当前用户最近若干资料）。 */
router.get('/recall', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = requireUserId(req);
    const query = String((req.query.q as string) || '').trim();
    if (!query) throw new BadRequestError('缺少查询词 q');
    const topK = Math.min(Math.max(Number(req.query.topK) || 6, 1), 20);
    const rerank = ['1', 'true', 'yes'].includes(String(req.query.rerank || '').toLowerCase());
    const hits = await recallMaterialChunks({ userId, query, topK, rerank });
    return res.json({ success: true, data: { enabled: isMaterialSemanticEnabled(), hits } });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    logger.error('资料语义召回失败:', error);
    return next(new AppError('语义召回失败，请稍后重试', { status: 500, expose: true }));
  }
});

/** 按章节取回资料原文窗口（前端引用定位；与课堂取回共用 extractSectionWindow 语义）。 */
router.get('/:id/section', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = requireUserId(req);
    const id = String(req.params.id || '');
    const title = String((req.query.title as string) || '').trim();
    const quote = String((req.query.quote as string) || '').trim();
    if (!title && !quote) {
      throw new BadRequestError('缺少章节标题或引文定位参数');
    }
    let found = readMaterial(userId, id);
    if (!found) {
      const topicMatch = await resolveTopicPackMaterialForLearner(userId, id);
      if (topicMatch) found = readMaterial(topicMatch.ownerKey, id);
    }
    if (!found) throw new NotFoundError('资料不存在');
    const window = extractSectionWindow(found.markdown, { sectionTitle: title, quote });
    return res.json({
      success: true,
      data: {
        sectionTitle: title || null,
        quote: quote || null,
        anchored: window.anchor,
        excerpt: window.excerpt,
      },
    });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    logger.error('按章节读取资料失败:', error);
    return next(new AppError('读取资料失败，请稍后重试', { status: 500, expose: true }));
  }
});

/** 读取单份资料正文（供前端预览与后续「资料→路径」消费）。 */
router.get('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = requireUserId(req);
    const id = String(req.params.id || '');
    let found = readMaterial(userId, id);
    if (!found) {
      const topicMatch = await resolveTopicPackMaterialForLearner(userId, id);
      if (topicMatch) found = readMaterial(topicMatch.ownerKey, id);
    }
    if (!found) throw new NotFoundError('资料不存在');
    return res.json({ success: true, data: { ...found.record, markdown: found.markdown } });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    logger.error('读取资料失败:', error);
    return next(new AppError('读取资料失败，请稍后重试', { status: 500, expose: true }));
  }
});

/** 删除单份资料（只允许删自己的）。 */
router.delete('/:id', (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = requireUserId(req);
    const id = String(req.params.id || '');
    // deleteMaterial 内部已连同向量侧车一起清理（收口在 store 层，见其注释）
    const removed = deleteMaterial(userId, id);
    if (!removed) throw new NotFoundError('资料不存在');
    return res.json({ success: true, data: { id: req.params.id } });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    logger.error('删除资料失败:', error);
    return next(new AppError('删除资料失败，请稍后重试', { status: 500, expose: true }));
  }
});

export default router;
