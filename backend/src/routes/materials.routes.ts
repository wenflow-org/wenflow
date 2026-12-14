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

const router = express.Router();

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
      ? `文件太大，单个文件不超过 ${Math.round(MAX_UPLOAD_BYTES / 1024 / 1024)}MB`
      : code === 'UNSUPPORTED_FILE_TYPE'
        ? '仅支持文本型文件：PDF、Word、PPT、Excel、TXT、Markdown'
        : '文件上传失败，请重试';
    return res.status(400).json({ success: false, error: message });
  });
}

function requireUserId(req: Request, res: Response): string | null {
  const userId = req.user?.userId;
  if (!userId) {
    res.status(401).json({ success: false, error: '用户未认证' });
    return null;
  }
  return userId;
}

/** 上传一份资料并解析（只支持文本型；扫描件/老格式在 400 里带 reason）。 */
router.post('/', receiveSingleFile, async (req: Request, res: Response) => {
  const userId = requireUserId(req, res);
  if (!userId) return;

  const file = (req as Request & { file?: { originalname?: string; buffer?: Buffer } }).file;
  if (!file?.buffer) {
    return res.status(400).json({ success: false, error: '没有收到文件' });
  }

  try {
    const result = await saveUploadedMaterial({
      userId,
      originalName: decodeUploadName(file.originalname || ''),
      buffer: file.buffer,
    });
    if (!result.ok) {
      return res.status(400).json({
        success: false,
        error: result.message,
        data: { reason: result.reason },
      });
    }
    return res.json({ success: true, data: result.record });
  } catch (error) {
    logger.error('上传资料失败:', error);
    return res.status(500).json({ success: false, error: '资料处理失败，请稍后重试' });
  }
});

/**
 * 列出当前用户已上传（且解析成功）的资料。
 * `?usage=1` 时附带“被哪些路径采用/引用”的只读投影（需解析路径模板，默认不开启）。
 */
router.get('/', async (req: Request, res: Response) => {
  const userId = requireUserId(req, res);
  if (!userId) return;
  try {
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
    logger.error('列出资料失败:', error);
    return res.status(500).json({ success: false, error: '获取资料列表失败，请稍后重试' });
  }
});

/**
 * 语义召回（基础设施模型 embedding/rerank 的业务出口）：
 *   GET /:id/recall?q=…&topK=…&rerank=1   —— 在单份资料内召回最相关的原文块
 *   GET /recall?q=…&topK=…&rerank=1       —— 在当前用户最近若干资料里跨库召回
 * 未启用语义层（MATERIAL_SEMANTIC_DISABLED=1）时返回空列表 + enabled=false，不报错。
 */
router.get('/:id/recall', async (req: Request, res: Response) => {
  const userId = requireUserId(req, res);
  if (!userId) return;
  const query = String((req.query.q as string) || '').trim();
  if (!query) return res.status(400).json({ success: false, error: '缺少查询词 q' });
  const topK = Math.min(Math.max(Number(req.query.topK) || 6, 1), 20);
  const rerank = ['1', 'true', 'yes'].includes(String(req.query.rerank || '').toLowerCase());
  try {
    const hits = await recallMaterialChunks({
      userId,
      query,
      materialIds: [String(req.params.id || '')],
      topK,
      rerank,
    });
    return res.json({ success: true, data: { enabled: isMaterialSemanticEnabled(), hits } });
  } catch (error) {
    logger.error('资料语义召回失败:', error);
    return res.status(500).json({ success: false, error: '语义召回失败，请稍后重试' });
  }
});

/** 跨库语义召回（当前用户最近若干资料）。 */
router.get('/recall', async (req: Request, res: Response) => {
  const userId = requireUserId(req, res);
  if (!userId) return;
  const query = String((req.query.q as string) || '').trim();
  if (!query) return res.status(400).json({ success: false, error: '缺少查询词 q' });
  const topK = Math.min(Math.max(Number(req.query.topK) || 6, 1), 20);
  const rerank = ['1', 'true', 'yes'].includes(String(req.query.rerank || '').toLowerCase());
  try {
    const hits = await recallMaterialChunks({ userId, query, topK, rerank });
    return res.json({ success: true, data: { enabled: isMaterialSemanticEnabled(), hits } });
  } catch (error) {
    logger.error('资料语义召回失败:', error);
    return res.status(500).json({ success: false, error: '语义召回失败，请稍后重试' });
  }
});

/** 按章节取回资料原文窗口（前端引用定位；与课堂取回共用 extractSectionWindow 语义）。 */
router.get('/:id/section', (req: Request, res: Response) => {
  const userId = requireUserId(req, res);
  if (!userId) return;
  const title = String((req.query.title as string) || '').trim();
  const quote = String((req.query.quote as string) || '').trim();
  if (!title && !quote) {
    return res.status(400).json({ success: false, error: '缺少章节标题或引文定位参数' });
  }
  try {
    const found = readMaterial(userId, String(req.params.id || ''));
    if (!found) return res.status(404).json({ success: false, error: '资料不存在' });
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
    logger.error('按章节读取资料失败:', error);
    return res.status(500).json({ success: false, error: '读取资料失败，请稍后重试' });
  }
});

/** 读取单份资料正文（供前端预览与后续「资料→路径」消费）。 */
router.get('/:id', (req: Request, res: Response) => {
  const userId = requireUserId(req, res);
  if (!userId) return;
  try {
    const found = readMaterial(userId, String(req.params.id || ''));
    if (!found) return res.status(404).json({ success: false, error: '资料不存在' });
    return res.json({ success: true, data: { ...found.record, markdown: found.markdown } });
  } catch (error) {
    logger.error('读取资料失败:', error);
    return res.status(500).json({ success: false, error: '读取资料失败，请稍后重试' });
  }
});

/** 删除单份资料（只允许删自己的）。 */
router.delete('/:id', (req: Request, res: Response) => {
  const userId = requireUserId(req, res);
  if (!userId) return;
  try {
    const id = String(req.params.id || '');
    // deleteMaterial 内部已连同向量侧车一起清理（收口在 store 层，见其注释）
    const removed = deleteMaterial(userId, id);
    if (!removed) return res.status(404).json({ success: false, error: '资料不存在' });
    return res.json({ success: true, data: { id: req.params.id } });
  } catch (error) {
    logger.error('删除资料失败:', error);
    return res.status(500).json({ success: false, error: '删除资料失败，请稍后重试' });
  }
});

export default router;
