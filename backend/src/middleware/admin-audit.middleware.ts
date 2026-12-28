import { Request, Response, NextFunction } from 'express';
import prisma from '../config/database';
import { logger } from '../utils/logger';
import { redactLogValue } from '../utils/secret-redaction';
import { getAuditContext } from './audit-context';
import { isTopicPackImportRequest } from '../services/topic-pack/topic-pack.contract';

// query 脱敏：key 为 token/key/secret 系列的值一律打 ***
const SENSITIVE_QUERY_PARAM_KEYS = new Set(['token', 'key', 'secret', 'apikey', 'api_key', 'api-key', 'accesstoken', 'access_token']);

// 请求体/前后快照最大长度（超出截断，避免单行无限膨胀）
const SNAPSHOT_MAX_CHARS = 4096;
const USER_AGENT_MAX_CHARS = 300;
const IP_MAX_CHARS = 100;
/** 超过该字节数的请求体只记结构化摘要，不做深拷贝 + 全量 JSON.stringify（防大包审计 OOM）。 */
const LARGE_BODY_SNAPSHOT_THRESHOLD_BYTES = 256 * 1024;
/** 导入包摘要最多列出的 checksum 数量（其余仅记 count，避免摘要本身膨胀）。 */
const TOPIC_PACK_IMPORT_SUMMARY_MAX_CHECKSUMS = 200;

/**
 * 设计定稿：只审计写操作。GET/HEAD/OPTIONS 只读请求不落库
 * （列表加载噪音），登录审计独立承接登录事件。
 */
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * 高频执行类黑名单（仅对写方法生效）：路由命中则仅失败（success=false）时落库，避免成功噪音。
 * - virtual-learners 的 step/auto/advance-path/blackbox 系列（逐帧/逐轮推进，均为 POST）
 */
const HIGH_FREQUENCY_PATH_PATTERNS: RegExp[] = [
  /\/virtual-learners\/.*\/(step|auto|advance-path)(\/|$)/,
  /\/virtual-learners\/.*\/blackbox/,
  /* 跑批心跳每 30s 一次，成功落审计会淹没真实写操作；失败仍记录。 */
  /\/ops\/batch-heartbeat(\/|$)/,
];

/**
 * 幂等去重（P2-16）：同管理员 + 同方法/路径/请求体在窗口内重复（前端双击/重试/并发提交）
 * 只落一条，避免审计里出现「同一毫秒多条完全相同」的假操作次数。单实例内存窗口即可覆盖。
 */
const AUDIT_DEDUP_TTL_MS = 3000;
const AUDIT_DEDUP_MAX_ENTRIES = 500;
const recentAuditKeys = new Map<string, number>();
function isDuplicateAudit(key: string): boolean {
  const now = Date.now();
  const last = recentAuditKeys.get(key);
  if (last !== undefined && now - last < AUDIT_DEDUP_TTL_MS) return true;
  if (recentAuditKeys.size >= AUDIT_DEDUP_MAX_ENTRIES) {
    for (const [k, t] of recentAuditKeys) {
      if (now - t >= AUDIT_DEDUP_TTL_MS) recentAuditKeys.delete(k);
    }
    if (recentAuditKeys.size >= AUDIT_DEDUP_MAX_ENTRIES) recentAuditKeys.clear();
  }
  recentAuditKeys.set(key, now);
  return false;
}

/** 仅供测试：清空去重窗口（模块级缓存跨用例保留，避免误判重复） */
export function resetAuditDedupWindow(): void {
  recentAuditKeys.clear();
}

interface ActionRule {
  method: string;
  pattern: RegExp;
  action: string;
  targetType?: string;
}

// method+path → 语义动作映射表（未知路径回退为 `${method} ${path}` 原文）
const ACTION_RULES: ActionRule[] = [
  // 开放专题包（2026-12-07）：声明增删改 + 三源资料同步 + 口令与排序。
  // 同步动作按来源分开命名，审计里能直接看出「这批资料是从哪接进来的」。
  { method: 'POST', pattern: /^\/api\/admin\/topic-packs\/import$/, action: 'topic-pack-import', targetType: 'topic_pack' },
  { method: 'POST', pattern: /^\/api\/admin\/topic-packs\/[^/]+\/validate$/, action: 'topic-pack-validate', targetType: 'topic_pack' },
  { method: 'POST', pattern: /^\/api\/admin\/topic-packs$/, action: 'topic-pack-create', targetType: 'topic_pack' },
  { method: 'PUT', pattern: /^\/api\/admin\/topic-packs\/[^/]+\/access-code$/, action: 'topic-pack-access-code', targetType: 'topic_pack' },
  { method: 'PUT', pattern: /^\/api\/admin\/topic-packs\/[^/]+\/materials\/order$/, action: 'topic-pack-material-order', targetType: 'topic_pack' },
  { method: 'POST', pattern: /^\/api\/admin\/topic-packs\/[^/]+\/materials\/upload$/, action: 'topic-pack-sync-upload', targetType: 'topic_pack' },
  { method: 'POST', pattern: /^\/api\/admin\/topic-packs\/[^/]+\/materials\/sync-local$/, action: 'topic-pack-sync-local', targetType: 'topic_pack' },
  { method: 'POST', pattern: /^\/api\/admin\/topic-packs\/[^/]+\/materials\/sync-mcp$/, action: 'topic-pack-sync-mcp', targetType: 'topic_pack' },
  { method: 'DELETE', pattern: /^\/api\/admin\/topic-packs\/[^/]+\/materials\/[^/]+$/, action: 'topic-pack-material-detach', targetType: 'topic_pack' },
  { method: 'PUT', pattern: /^\/api\/admin\/topic-packs\/[^/]+$/, action: 'topic-pack-update', targetType: 'topic_pack' },
  { method: 'DELETE', pattern: /^\/api\/admin\/topic-packs\/[^/]+$/, action: 'topic-pack-delete', targetType: 'topic_pack' },
  { method: 'POST', pattern: /^\/api\/admin\/users$/, action: 'user-create', targetType: 'user' },
  { method: 'PATCH', pattern: /^\/api\/admin\/users\/[^/]+\/role$/, action: 'user-role-change', targetType: 'user' },
  { method: 'PATCH', pattern: /^\/api\/admin\/users\/[^/]+$/, action: 'user-update', targetType: 'user' },
  { method: 'DELETE', pattern: /^\/api\/admin\/users\/[^/]+$/, action: 'user-delete', targetType: 'user' },
  { method: 'POST', pattern: /^\/api\/admin\/users\/batch-delete$/, action: 'user-batch-delete', targetType: 'user' },
  { method: 'POST', pattern: /^\/api\/admin\/announcements$/, action: 'announcement-create', targetType: 'announcement' },
  { method: 'PUT', pattern: /^\/api\/admin\/announcements\/[^/]+\/publish$/, action: 'announcement-publish', targetType: 'announcement' },
  { method: 'PUT', pattern: /^\/api\/admin\/announcements\/[^/]+\/archive$/, action: 'announcement-archive', targetType: 'announcement' },
  { method: 'PUT', pattern: /^\/api\/admin\/announcements\/[^/]+$/, action: 'announcement-update', targetType: 'announcement' },
  { method: 'DELETE', pattern: /^\/api\/admin\/announcements\/[^/]+$/, action: 'announcement-delete', targetType: 'announcement' },
  // 虚拟学习者域（A5 审计语义化）：创建/画像/删除/故事/会话/批量终止/回收
  { method: 'POST', pattern: /^\/api\/admin\/virtual-learners$/, action: 'virtual-create', targetType: 'virtual-learner' },
  { method: 'PUT', pattern: /^\/api\/admin\/virtual-learners\/[^/]+$/, action: 'virtual-update', targetType: 'virtual-learner' },
  { method: 'DELETE', pattern: /^\/api\/admin\/virtual-learners\/[^/]+$/, action: 'virtual-delete', targetType: 'virtual-learner' },
  { method: 'POST', pattern: /^\/api\/admin\/virtual-learners\/batch-delete$/, action: 'virtual-batch-delete', targetType: 'virtual-learner' },
  // 2026-10-25「不播种、都派生」后，卡派生成为建实例的主入口：给它一个语义动作名，
  // 否则审计动作列只能显示原始 HTTP 串（批量新建端点已退役）。
  { method: 'POST', pattern: /^\/api\/admin\/virtual-learners\/cards\/clone$/, action: 'virtual-card-clone', targetType: 'virtual-learner' },
  { method: 'POST', pattern: /^\/api\/admin\/virtual-learners\/[^/]+\/draft-stories$/, action: 'virtual-story-generate', targetType: 'virtual-learner' },
  // 2026-12-01：卡入库后的后台故事生成（202 秒回 + 轮询）与草稿生成是同一个语义动作
  { method: 'POST', pattern: /^\/api\/admin\/virtual-learners\/[^/]+\/generate-story$/, action: 'virtual-story-generate', targetType: 'virtual-learner' },
  { method: 'PUT', pattern: /^\/api\/admin\/virtual-learners\/[^/]+\/stories\/[^/]+$/, action: 'virtual-story-update', targetType: 'virtual-learner' },
  { method: 'DELETE', pattern: /^\/api\/admin\/virtual-learners\/[^/]+\/stories\/[^/]+$/, action: 'virtual-story-delete', targetType: 'virtual-learner' },
  { method: 'POST', pattern: /^\/api\/admin\/virtual-learners\/[^/]+\/start-session$/, action: 'virtual-session-start', targetType: 'virtual-session' },
  { method: 'POST', pattern: /^\/api\/admin\/virtual-learners\/[^/]+\/start-blackbox-session$/, action: 'virtual-session-start', targetType: 'virtual-session' },
  { method: 'DELETE', pattern: /^\/api\/admin\/virtual-learners\/sessions\/[^/]+$/, action: 'virtual-session-delete', targetType: 'virtual-session' },
  { method: 'POST', pattern: /^\/api\/admin\/virtual-learners\/sessions\/reclaim-stale$/, action: 'virtual-session-stale-reclaim', targetType: 'virtual-session' },
  { method: 'POST', pattern: /^\/api\/admin\/virtual-learners\/sessions\/terminate$/, action: 'virtual-session-batch-terminate', targetType: 'virtual-session' },
  // P2-16：配置/观测类高频接口语义化（此前动作列直接显示原始 HTTP 串）
  { method: 'PUT', pattern: /^\/api\/admin\/settings\/reliability$/, action: 'reliability-update' },
  { method: 'POST', pattern: /^\/api\/admin\/virtual-learners\/generate-persona$/, action: 'virtual-persona-generate', targetType: 'virtual-learner' },
  { method: 'POST', pattern: /^\/api\/admin\/virtual-learners\/sessions\/[^/]+\/teaching-step$/, action: 'virtual-session-step', targetType: 'virtual-session' },
  { method: 'POST', pattern: /^\/api\/admin\/virtual-learners\/sessions\/[^/]+\/restart-learning$/, action: 'virtual-session-restart', targetType: 'virtual-session' },
  { method: 'POST', pattern: /^\/api\/admin\/virtual-learners\/sessions\/[^/]+\/autopilot\/start$/, action: 'virtual-session-autopilot-start', targetType: 'virtual-session' },
  // 子资源已统一到 canonical 前缀（admin-path-rewrite 在审计前改写 req.url），
  // 这里必须匹配改写后的路径，否则动作列退化为原始 HTTP 串。
  { method: 'POST', pattern: /^\/api\/admin\/prompts\/ops\/run-eval$/, action: 'prompt-eval-run' },
  { method: 'POST', pattern: /^\/api\/admin\/prompts\/lab\/compile-core$/, action: 'prompt-compile-core' },
  { method: 'POST', pattern: /^\/api\/admin\/prompts\/lab\/publish-core$/, action: 'prompt-publish-core' },
  { method: 'POST', pattern: /^\/api\/admin\/prompt-workbench\/compile-core$/, action: 'prompt-compile-core' },
  { method: 'POST', pattern: /^\/api\/admin\/achievements\/grant$/, action: 'achievement-grant', targetType: 'user' },
  // 低频但会在审计里出现的虚拟学习者/配置类接口：补齐语义名，避免动作列显示原始 HTTP 串
  { method: 'POST', pattern: /^\/api\/admin\/virtual-learners\/[^/]+\/draft-profile$/, action: 'virtual-draft-profile', targetType: 'virtual-learner' },
  { method: 'POST', pattern: /^\/api\/admin\/virtual-learners\/[^/]+\/projection-token$/, action: 'virtual-projection-token', targetType: 'virtual-learner' },
  { method: 'POST', pattern: /^\/api\/admin\/virtual-learners\/sessions\/[^/]+\/start-learning$/, action: 'virtual-session-start-learning', targetType: 'virtual-session' },
  { method: 'POST', pattern: /^\/api\/admin\/virtual-learners\/sessions\/[^/]+\/stop-learning$/, action: 'virtual-session-stop-learning', targetType: 'virtual-session' },
  { method: 'POST', pattern: /^\/api\/admin\/virtual-learners\/sessions\/[^/]+\/autopilot\/stop$/, action: 'virtual-session-autopilot-stop', targetType: 'virtual-session' },
  { method: 'POST', pattern: /^\/api\/admin\/virtual-learners\/sessions\/[^/]+\/auto-learning$/, action: 'virtual-session-auto-learning', targetType: 'virtual-session' },
  { method: 'POST', pattern: /^\/api\/admin\/virtual-learners\/sessions\/[^/]+\/run-full$/, action: 'virtual-session-run-full', targetType: 'virtual-session' },
  { method: 'POST', pattern: /^\/api\/admin\/virtual-learners\/sessions\/[^/]+\/blackbox-action$/, action: 'virtual-session-blackbox-action', targetType: 'virtual-session' },
  { method: 'POST', pattern: /^\/api\/admin\/projection-access-grants\/[^/]+\/projection-token$/, action: 'projection-access-token' },
  // 模型供应商注册表编辑（2026-10-18 BYOK 编辑器）：动作名要能看出改了哪一层
  { method: 'POST', pattern: /^\/api\/admin\/models\/providers$/, action: 'model-provider-create', targetType: 'model-provider' },
  { method: 'PATCH', pattern: /^\/api\/admin\/models\/providers\/[^/]+$/, action: 'model-provider-update', targetType: 'model-provider' },
  { method: 'DELETE', pattern: /^\/api\/admin\/models\/providers\/[^/]+$/, action: 'model-provider-delete', targetType: 'model-provider' },
  { method: 'DELETE', pattern: /^\/api\/admin\/models\/providers\/[^/]+\/secret$/, action: 'model-provider-key-clear', targetType: 'model-provider' },
  { method: 'POST', pattern: /^\/api\/admin\/models\/providers\/[^/]+\/models$/, action: 'model-provider-model-add', targetType: 'model-provider' },
  { method: 'PATCH', pattern: /^\/api\/admin\/models\/providers\/[^/]+\/models\/[^/]+$/, action: 'model-provider-model-update', targetType: 'model-provider' },
  { method: 'DELETE', pattern: /^\/api\/admin\/models\/providers\/[^/]+\/models\/[^/]+$/, action: 'model-provider-model-delete', targetType: 'model-provider' },
];

/** 去掉末尾斜杠后匹配映射表（路由注册在挂载点下时 baseUrl+path 即为完整路径） */
function inferAction(req: Request, effectivePath: string): ActionRule | undefined {
  const path = effectivePath.replace(/\/+$/, '');
  for (const rule of ACTION_RULES) {
    if (rule.method === req.method && rule.pattern.test(path)) {
      return rule;
    }
  }
  return undefined;
}

/** 规则表里没登记、但路由显式写了 setAuditAction 的路径：至少把「目标类型」按资源域补齐，
 *  不再让审计页的目标类型列落成「—」。本地 64 条里 9 条为空，集中在 Skill 试跑 / 模型测试 /
 *  会话恢复 / 卡库加载。动作名仍由显式 setAuditAction 给出，这里只兜底类型。 */
function inferTargetTypeFromPath(effectivePath: string): string | undefined {
  const path = effectivePath.replace(/\/+$/, '');
  if (/^\/api\/admin\/prompts\/skills\/[^/]+(?:\/.*)?$/.test(path)) return 'skill';
  if (/^\/api\/admin\/models\/providers(?:\/.*)?$/.test(path)) return 'model-provider';
  if (/^\/api\/admin\/models\/api-config(?:\/.*)?$/.test(path)) return 'api-config';
  if (/^\/api\/admin\/virtual-learners\/sessions(?:\/.*)?$/.test(path)) return 'virtual-session';
  if (/^\/api\/admin\/virtual-learners(?:\/.*)?$/.test(path)) return 'virtual-learner';
  return undefined;
}

/** query 脱敏：key 为 token/key/secret 系列的值打 ***；无敏感参数时原样返回 */
function redactQueryString(originalUrl: string): string {
  const queryIndex = originalUrl.indexOf('?');
  if (queryIndex === -1) return originalUrl;
  const pathname = originalUrl.slice(0, queryIndex);
  const searchParams = new URLSearchParams(originalUrl.slice(queryIndex + 1));
  let changed = false;
  for (const key of [...searchParams.keys()]) {
    if (SENSITIVE_QUERY_PARAM_KEYS.has(key.toLowerCase())) {
      searchParams.set(key, '***');
      changed = true;
    }
  }
  if (!changed) return originalUrl;
  const query = searchParams.toString();
  return query ? `${pathname}?${query}` : pathname;
}

/**
 * 路由级敏感 body 字段：字段名本身不在 isSecretFieldName 的凭据词表里（例如专题入口口令的字段叫 `code`），
 * 但值是明文凭据，必须在写入审计 requestJson 前显式抹掉。只按「方法 + 具体路径」命中，避免误伤通用 `code` 字段。
 */
const SENSITIVE_BODY_FIELDS_BY_PATH: Array<{ method: string; pattern: RegExp; fields: string[] }> = [
  { method: 'PUT', pattern: /^\/api\/admin\/topic-packs\/[^/]+\/access-code$/, fields: ['code'] },
];

/** 返回用于审计快照的 body 副本；命中敏感字段的路径把对应字段置为 [REDACTED]，其余原样。 */
function redactSensitiveAuditBody(req: Request, effectivePath: string): unknown {
  const path = effectivePath.replace(/\/+$/, '');
  const rule = SENSITIVE_BODY_FIELDS_BY_PATH.find((item) => item.method === req.method && item.pattern.test(path));
  if (!rule || !req.body || typeof req.body !== 'object' || Array.isArray(req.body)) return req.body;
  const clone: Record<string, unknown> = { ...(req.body as Record<string, unknown>) };
  for (const field of rule.fields) {
    if (field in clone) clone[field] = '[REDACTED]';
  }
  return clone;
}

/** req.body 脱敏摘要（复用 redactLogValue，≤4KB）；空对象/不可序列化返回 undefined */
function buildRequestBodySnapshot(body: unknown): string | undefined {
  if (body === undefined || body === null) return undefined;
  if (typeof body === 'object' && !Array.isArray(body) && Object.keys(body as object).length === 0) {
    return undefined;
  }
  try {
    const json = JSON.stringify(redactLogValue(body));
    if (!json) return undefined;
    return json.length <= SNAPSHOT_MAX_CHARS ? json : json.slice(0, SNAPSHOT_MAX_CHARS);
  } catch {
    return undefined;
  }
}

/** content-length 解析：非法/缺失返回 null（仅用于审计摘要，不影响请求处理）。 */
function contentLengthOf(req: Request): number | null {
  const raw = req.headers?.['content-length'];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value === undefined || value === null || value === '') return null;
  const bytes = Number(value);
  return Number.isFinite(bytes) && bytes >= 0 ? bytes : null;
}

/** 小对象摘要序列化（无敏感值，不经过 redactLogValue 的深拷贝）。 */
function serializeAuditSummary(summary: Record<string, unknown>): string | undefined {
  try {
    const json = JSON.stringify(summary);
    return json.length <= SNAPSHOT_MAX_CHARS ? json : json.slice(0, SNAPSHOT_MAX_CHARS);
  } catch {
    return undefined;
  }
}

/**
 * 专题包导入审计摘要：只保留声明级元信息与资料校验和，绝不序列化 markdown 正文。
 * 50MB 级合法导入包在 finish 时若走通用快照，会先深拷贝整包再 JSON.stringify，
 * 单请求内存放大到数百 MB；这里用 O(n) 字节计数替代。
 */
function buildTopicPackImportAuditSummary(body: unknown): Record<string, unknown> | undefined {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return undefined;
  const bundle = body as Record<string, unknown>;
  const pack = bundle.pack && typeof bundle.pack === 'object' && !Array.isArray(bundle.pack)
    ? bundle.pack as Record<string, unknown>
    : {};
  const materials = Array.isArray(bundle.materials) ? bundle.materials : [];
  let totalBytes = 0;
  const checksums: string[] = [];
  for (const item of materials) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const material = item as Record<string, unknown>;
    if (typeof material.markdown === 'string') totalBytes += Buffer.byteLength(material.markdown, 'utf8');
    if (typeof material.checksum === 'string') checksums.push(material.checksum.slice(0, 96));
  }
  return {
    summary: 'topic-pack-import',
    format: typeof bundle.format === 'string' ? bundle.format.slice(0, 32) : null,
    version: typeof bundle.version === 'number' ? bundle.version : null,
    title: typeof pack.title === 'string' ? pack.title.slice(0, 200) : null,
    slug: typeof pack.slug === 'string' ? pack.slug.slice(0, 128) : null,
    materialCount: materials.length,
    totalBytes,
    checksums: checksums.slice(0, TOPIC_PACK_IMPORT_SUMMARY_MAX_CHECKSUMS),
    checksumCount: checksums.length,
    truncated: true,
  };
}

/** 通用大请求体摘要：只记字节数与前 50 个顶层键，不读值、不深拷贝。 */
function buildLargeBodyAuditSummary(req: Request): Record<string, unknown> {
  const keys = req.body && typeof req.body === 'object' && !Array.isArray(req.body)
    ? Object.keys(req.body as Record<string, unknown>).slice(0, 50)
    : [];
  return {
    summary: 'large-request-body',
    truncated: true,
    bytes: contentLengthOf(req),
    keys,
  };
}

/**
 * targetId 回退解析：路由历史上约定 `:id`，但部分路由使用语义化参数名
 * （如 projection-access-grants 的 `:grantId`、sessions 的 `:sessionId`），
 * 只读 `req.params.id` 会导致审计行有 action/adminId 却查不到操作对象。
 * 通用回退：优先 `req.params.id`（既有行为兼容），缺失时取 params 中
 * 第一个非空字符串值（Express 按路由定义顺序填充 params，首个即主资源标识），
 * 避免逐路由硬编码维护清单。
 */
function resolveAuditTargetId(req: Request): string | null {
  const params = req.params as Record<string, unknown> | undefined;
  if (!params || typeof params !== 'object') return null;
  const id = params.id;
  if (typeof id === 'string' && id) return id;
  for (const value of Object.values(params)) {
    if (typeof value === 'string' && value) return value;
  }
  return null;
}

function serializeSnapshot(value: unknown): string | undefined {
  try {
    const json = JSON.stringify(redactLogValue(value));
    if (!json) return undefined;
    return json.length <= SNAPSHOT_MAX_CHARS ? json : json.slice(0, SNAPSHOT_MAX_CHARS);
  } catch {
    return undefined;
  }
}

/**
 * 操作审计中间件：挂在 admin 路由链上（adminMiddleware 之后，req.user 已解析）。
 * 只审计 POST/PUT/PATCH/DELETE 写操作（GET/HEAD/OPTIONS 直接放行不落库）。
 * 响应 finish 时以 fire-and-forget 方式写入 admin_audit_logs，任何失败仅告警、不阻塞主流程。
 */
export const adminAuditMiddleware = (req: Request, res: Response, next: NextFunction) => {
  // 入口过滤：非写方法直接放行，不注册 finish 监听（GET 列表加载等只读噪音不入审计）
  if (!WRITE_METHODS.has(req.method)) {
    next();
    return;
  }

  const startedAt = Date.now();

  res.on('finish', () => {
    try {
      const effectivePath = `${req.baseUrl}${req.path}`;
      const success = res.statusCode >= 200 && res.statusCode < 400;

      // 高频执行类黑名单：成功不落库，失败才记录
      const isHighFrequency = HIGH_FREQUENCY_PATH_PATTERNS.some(pattern => pattern.test(effectivePath));
      if (isHighFrequency && success) return;

      const context = getAuditContext(res);
      const inferred = inferAction(req, effectivePath);
      const targetId = context.targetId || resolveAuditTargetId(req);
      const rawTrace = typeof res.getHeader === 'function' ? res.getHeader('X-Trace-Id') : undefined;
      const traceId = (Array.isArray(rawTrace) ? rawTrace[0] : rawTrace) != null
        ? String(Array.isArray(rawTrace) ? rawTrace[0] : rawTrace).slice(0, 128)
        : null;

      // 去重键沿用脱敏前的通用快照（仅在内存中比较，不落库）：否则两次改口令被同样抹成
      // [REDACTED] 后会在 3s 幂等窗口里被误判成重复、丢掉第二条审计。未命中路由级脱敏的请求
      // 复用同一份快照，避免重复 JSON 序列化。
      // 专题包导入（整包可达 50MB）与其它大请求体只记结构化摘要：不深拷贝、不序列化正文，
      // 避免 finish 阶段把单请求内存放大数百 MB；普通请求仍走完整脱敏快照。
      const isTopicPackImport = isTopicPackImportRequest(req.method, effectivePath);
      const contentLength = contentLengthOf(req);
      const isLargeBody = contentLength !== null && contentLength > LARGE_BODY_SNAPSHOT_THRESHOLD_BYTES;
      let requestJson: string | undefined;
      let dedupBodySnapshot: string | undefined;
      if (isTopicPackImport) {
        const summary = buildTopicPackImportAuditSummary(req.body);
        requestJson = summary ? serializeAuditSummary(summary) : undefined;
        dedupBodySnapshot = requestJson;
      } else if (isLargeBody) {
        requestJson = serializeAuditSummary(buildLargeBodyAuditSummary(req));
        dedupBodySnapshot = requestJson;
      } else {
        const auditRequestBody = redactSensitiveAuditBody(req, effectivePath);
        requestJson = buildRequestBodySnapshot(auditRequestBody);
        dedupBodySnapshot = auditRequestBody === req.body ? requestJson : buildRequestBodySnapshot(req.body);
      }
      const record = {
        adminId: req.user?.userId ?? null,
        adminName: req.user?.email ?? null,
        action: context.action || inferred?.action || `${req.method} ${effectivePath}`,
      targetType: context.targetType || inferred?.targetType || inferTargetTypeFromPath(effectivePath) || null,
        targetId,
        beforeJson: context.before !== undefined ? serializeSnapshot(context.before) : null,
        afterJson: context.after !== undefined ? serializeSnapshot(context.after) : null,
        requestJson,
        method: req.method,
        path: redactQueryString(req.originalUrl),
        statusCode: res.statusCode,
        success,
        ip: (req.ip || 'unknown').toString().slice(0, IP_MAX_CHARS),
        userAgent: typeof req.headers['user-agent'] === 'string'
          ? req.headers['user-agent'].slice(0, USER_AGENT_MAX_CHARS)
          : null,
        traceId,
        durationMs: Date.now() - startedAt
      };

      const dedupKey = `${record.adminId ?? ''}|${record.method}|${record.path}|${dedupBodySnapshot ?? ''}`;
      if (isDuplicateAudit(dedupKey)) {
        logger.warn('[admin-audit] 丢弃窗口内重复写操作（幂等去重）', {
          method: record.method,
          path: record.path
        });
        return;
      }

      prisma.admin_audit_logs.create({ data: record }).catch((error) => {
        logger.warn('[admin-audit] 操作审计写入失败', {
          error: error instanceof Error ? error.message : String(error),
          method: record.method,
          path: record.path
        });
      });
    } catch (error) {
      // 审计逻辑自身异常绝不波及主流程
      logger.warn('[admin-audit] 操作审计收集失败', {
        error: error instanceof Error ? error.message : String(error),
        method: req.method,
        path: req.originalUrl
      });
    }
  });

  next();
};
