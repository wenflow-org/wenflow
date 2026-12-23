/**
 * Prompt Lab · A/B 实验变体子路由（2026-10-24 架构优化批 1：routes/prompt-lab.ts 拆分迁出）。
 *
 * 语义：ACTIVE 行集合 = 唯一基线（variant=NULL）+ 若干实验臂（variant 非空）。
 * 分流在运行时按 selectionKey 稳定分桶（agentConfigService.pickActivePromptRow）；
 * 归因走 prompt_call_logs.systemPromptVariant + systemPromptVersion（每次调用都落）。
 * 内容仍受 File-as-Truth 约束：变体只能克隆既有版本行；晋级会把该内容写回文件（同 rollback 协议）。
 * 由 prompt-lab 主路由 `router.use(...)` 挂载（同前缀 /api/admin/prompt-lab）。
 */
import { Router } from 'express';
import { z } from 'zod';
import fs from 'fs/promises';
import path from 'path';
import { randomUUID as uuidv4 } from 'crypto';
import { validateBody } from '../core/validation';
import { AppError, BadRequestError, ConflictError, isAppError, NotFoundError } from '../core/app-error';
import { logger } from '../utils/logger';
import { withSystemTransaction } from '../utils/with-transaction';
import { getAPIGateway } from '../gateway/api-gateway';
import { agentConfigService } from '../services/agents/agent-config.service';
import { compileCoreFile } from '../services/prompt-lab/core-compiler';
import { resolveCoreSnapshot } from '../services/prompt-lab/core-version-snapshot';
import { writeTextPreservingEol } from '../utils/write-text-preserving-eol';
import { assertValidSkillId } from '../services/prompt-lab/manifest';
import {
  BACKUPS_DIR,
  VARIANT_KEY_RE,
  serializePublish,
  findActivePromptBriefFull,
  nextPromptVersionNumber,
} from '../services/prompt-lab/publish-flow';
import {
  findPromptVersionRow,
  findActivePromptBrief,
  listActivePromptRows,
  findPromptRowById,
  createPromptVariantRow,
  updatePromptVariantWeight,
  archivePromptRow,
  promoteVariantToBaselineTx,
  variantCallMetricSince,
  variantCallMetricsAligned,
} from '../services/prompt-lab/prompt-lab-versions.repo';
import { rangeToSince, type SkillStatsRange } from '../services/skill-registry/skill-runtime-contract.service';
import { setAuditAction, setAuditBefore, setAuditAfter } from '../middleware/audit-context';
import { CORE_FILES_DIR, writeCoreVersionToCoreFile } from '../services/prompt-lab/core-file-loader';

const router = Router();

/**
 * POST /variants/:skillId 请求体：variant/weight 为业务必填（后续仍有既有 400 文案校验），
 * sourceVersion 缺省/null = 当前基线；未知字段透传。
 */
const createVariantBodySchema = z.object({
  variant: z.preprocess((value) => String(value || '').trim(), z.string()),
  weight: z.coerce.number().optional(),
  sourceVersion: z.coerce.number().nullable().optional(),
}).passthrough();

/** PATCH /variants/:id 请求体：weight 为业务必填（范围由既有校验兜底）。 */
const updateVariantWeightBodySchema = z.object({
  weight: z.coerce.number().optional(),
}).passthrough();

/** GET /api/prompt-lab/variants/:skillId —— 基线 + 变体臂 + 当前版本生效后指标 */
router.get('/variants/:skillId', async (req, res, next) => {
  try {
    const skillId = assertValidSkillId(req.params.skillId);
    const agentId = `skill:${skillId}`;
    const rows = await listActivePromptRows(agentId);
    /* 同 KPI 口径（2026-12-21 用户拍板方案 A）：版本卡可切到与上方 KPI 同时间窗、同剔除规则的
       Prompt 调用归因；默认仍是「该版本生效后」原口径。range 缺省 7d，与 KPI 默认一致。 */
    const rawRange = String(req.query.range || '7d');
    const alignedRange: SkillStatsRange = rawRange === '24h' || rawRange === '7d' || rawRange === '30d' || rawRange === 'all'
      ? rawRange : '7d';
    const alignedSince = rangeToSince(alignedRange);
    /* 2026-12-01：指标窗口 = 该版本发布（生效）之后，与运行概览的「近 7 天」口径分开。
       缺 publishedAt 的旧行回落到近 7 天，避免把「不知道何时发布」读成全量。 */
    const fallbackSince = Date.now() - 7 * 24 * 3600 * 1000;
    const [metricsEntries, aligned] = await Promise.all([
      Promise.all(
        rows.map(async (r) => {
          const publishedAt = r.publishedAt ? new Date(r.publishedAt).getTime() : NaN;
          const since = Number.isFinite(publishedAt) ? publishedAt : fallbackSince;
          const metric = await variantCallMetricSince(agentId, skillId, Number(r.version), since);
          return [String(r.version), metric] as const;
        }),
      ),
      variantCallMetricsAligned(agentId, skillId, alignedSince ? alignedSince.getTime() : null, rows.map((r) => Number(r.version))),
    ]);
    const metrics = Object.fromEntries(metricsEntries);
    const brief = (r: (typeof rows)[number]) => ({
      id: r.id,
      version: r.version,
      name: r.name,
      variant: r.variant,
      trafficWeight: r.trafficWeight,
      coreHash: r.coreHash,
      coreVersion: r.coreVersion,
      createdBy: r.createdBy,
      publishedAt: r.publishedAt,
      metrics: metrics[String(r.version)] ?? { calls: 0, successRate: null, avgDurationMs: null },
      /** 同 KPI 窗口 + 同剔除规则的 Prompt 调用的版本归因；aligned 整体失败时为 null，不冒充 0。 */
      alignedMetrics: aligned ? (aligned.byVersion[String(r.version)] ?? { calls: 0, successRate: null, avgDurationMs: null }) : null,
    });
    res.json({
      success: true,
      skillId,
      agentId,
      baseline: rows.filter((r) => !r.variant).map(brief)[0] ?? null,
      variants: rows.filter((r) => !!r.variant).sort((a, b) => String(a.variant).localeCompare(String(b.variant))).map(brief),
      bucketHashNote: '分桶键 = sha1(agentId + "\\n" + selectionKey) 前 8 hex % 100；selectionKey 优先 userId',
      metricsRange: alignedRange,
      aligned: aligned ? {
        range: alignedRange,
        since: alignedSince ? alignedSince.toISOString() : null,
        total: aligned.total,
        unattributed: aligned.unattributed,
        otherVersions: aligned.otherVersions,
      } : null,
    });
  } catch (error) {
    next(new AppError('读取变体失败', { status: 500, details: (error as Error).message, expose: true }));
  }
});

/**
 * POST /api/prompt-lab/variants/:skillId
 * body: { variant, weight, sourceVersion? } —— 克隆源版本（默认当前基线）为实验臂。
 * 内容零改写：只复制既有行；新内容必须先经协议发布链成为某个版本。
 */
router.post('/variants/:skillId', validateBody(createVariantBodySchema), async (req, res, next) => {
  try {
    const skillId = assertValidSkillId(req.params.skillId);
    const agentId = `skill:${skillId}`;
    const variant = String(req.body?.variant || '').trim();
    const weight = Number(req.body?.weight);
    const sourceVersion = req.body?.sourceVersion == null ? null : Number(req.body.sourceVersion);
    if (!VARIANT_KEY_RE.test(variant)) {
      throw new BadRequestError('variant 需为 1-8 位字母/数字/_-（如 B、B2）');
    }
    if (!Number.isInteger(weight) || weight < 1 || weight > 99) {
      throw new BadRequestError('weight 需为 1-99 的整数（百分比）');
    }

    await serializePublish(agentId, async () => {
      const active = await listActivePromptRows(agentId);
      if (!active.some((r) => !r.variant)) {
        throw new ConflictError('该 skill 没有 ACTIVE 基线版本，先发布一次再建变体');
      }
      if (active.some((r) => r.variant === variant)) {
        throw new ConflictError(`变体 ${variant} 已存在（同 agent 变体键唯一）`);
      }
      if (active.filter((r) => !!r.variant).length >= 4) {
        throw new ConflictError('实验臂上限 4 个（避免分流碎片化）');
      }
      const source = sourceVersion == null
        ? await findActivePromptBriefFull(agentId)
        : await findPromptVersionRow(agentId, sourceVersion);
      if (!source) {
        throw new NotFoundError(`源版本不存在: ${sourceVersion == null ? '当前基线' : `v${sourceVersion}`}`);
      }
      const maxVersion = await nextPromptVersionNumber(agentId);
      const created = await createPromptVariantRow({
        id: uuidv4(),
        agentId,
        version: maxVersion,
        name: `${skillId} v${maxVersion} [变体${variant}]`,
        description: source.description ?? null,
        systemPrompt: source.systemPrompt,
        temperature: source.temperature ?? null,
        maxTokens: source.maxTokens ?? null,
        metadata: source.metadata ?? null,
        coreHash: source.coreHash ?? null,
        coreVersion: source.coreVersion ?? null,
        variant,
        trafficWeight: weight,
        createdBy: 'prompt-lab-variant',
      });
      try {
        agentConfigService.clearCachedPrompt(agentId);
        agentConfigService.clearCachedPrompt(skillId);
      } catch { /* 缓存清理失败不阻断 */ }
      setAuditAction(res, 'prompt-lab-variant-create', { targetType: 'skill', targetId: skillId });
      setAuditAfter(res, { variant, weight, fromVersion: source.version, newVersion: created.version, promptId: created.id });
      return res.json({ success: true, skillId, variant, weight, fromVersion: source.version, promptId: created.id, version: created.version });
    });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    next(new AppError('创建变体失败', { status: 500, details: (error as Error).message, expose: true }));
  }
});

/** PATCH /api/prompt-lab/variants/:id —— 调权重 */
router.patch('/variants/:id', validateBody(updateVariantWeightBodySchema), async (req, res, next) => {
  try {
    const id = String(req.params.id);
    const weight = Number(req.body?.weight);
    if (!Number.isInteger(weight) || weight < 1 || weight > 99) {
      throw new BadRequestError('weight 需为 1-99 的整数（百分比）');
    }
    const row = await findPromptRowById(id);
    if (!row || !row.variant) throw new NotFoundError('变体不存在');
    if (row.status !== 'ACTIVE') throw new ConflictError('变体已停止，不能再调权重');
    await updatePromptVariantWeight(id, weight);
    try {
      agentConfigService.clearCachedPrompt(row.agentId);
    } catch { /* ignore */ }
    setAuditAction(res, 'prompt-lab-variant-weight', { targetType: 'skill', targetId: row.agentId });
    res.json({ success: true, id, variant: row.variant, weight });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    next(new AppError('调整权重失败', { status: 500, details: (error as Error).message, expose: true }));
  }
});

/** POST /api/prompt-lab/variants/:id/stop —— 停止实验臂（ARCHIVED，历史留档） */
router.post('/variants/:id/stop', async (req, res, next) => {
  try {
    const id = String(req.params.id);
    const row = await findPromptRowById(id);
    if (!row || !row.variant) throw new NotFoundError('变体不存在');
    if (row.status !== 'ACTIVE') throw new ConflictError('变体已停止');
    await archivePromptRow(id);
    try {
      agentConfigService.clearCachedPrompt(row.agentId);
    } catch { /* ignore */ }
    setAuditAction(res, 'prompt-lab-variant-stop', { targetType: 'skill', targetId: row.agentId });
    setAuditBefore(res, { variant: row.variant, version: row.version, weight: row.trafficWeight });
    res.json({ success: true, id, variant: row.variant, stopped: true });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    next(new AppError('停止变体失败', { status: 500, details: (error as Error).message, expose: true }));
  }
});

/**
 * POST /api/prompt-lab/variants/:id/promote —— 晋级为基线（内容写回文件，同回滚协议）。
 * 晋级 = 把该变体内容变成唯一基线：文件 SSOT 写回 → 变体转基线 → 旧基线归档；其余实验臂继续服役。
 */
router.post('/variants/:id/promote', async (req, res, next) => {
  try {
    const id = String(req.params.id);
    const row = await findPromptRowById(id);
    if (!row || !row.variant) throw new NotFoundError('变体不存在');
    if (row.status !== 'ACTIVE') throw new ConflictError('变体已停止，不能晋级');
    const skillId = assertValidSkillId(row.agentId.replace(/^skill:/, ''));
    const agentId = row.agentId;

    // 与回滚同协议：内容必须可由 coreSnapshot 确定性重建（禁止 DB 单边内容成为文件 SSOT）
    const snapshot = resolveCoreSnapshot(row.metadata, skillId);
    if (!snapshot.core || !snapshot.raw) {
      throw new AppError('变体缺少可验证的 core 快照，拒绝晋级', {
        status: 409,
        code: 'VARIANT_CORE_SNAPSHOT_REQUIRED',
      });
    }
    // 上面的守卫已确认 raw 非空；收窄在下方回调里会失效，先落到局部常量
    const snapshotRaw = snapshot.raw;
    const compiled = compileCoreFile(snapshot.core, { coreVersion: row.coreVersion ?? 1 });
    if (row.coreHash && row.coreHash !== compiled.coreHash) {
      throw new AppError('变体 coreHash 与 coreSnapshot 不一致，拒绝晋级', {
        status: 409,
        code: 'VARIANT_CORE_HASH_MISMATCH',
      });
    }
    if (row.systemPrompt.trim() !== compiled.body.trim()) {
      throw new AppError('变体内容不可由 coreSnapshot 确定性重建，拒绝晋级', {
        status: 409,
        code: 'VARIANT_PROMPT_MISMATCH',
      });
    }

    await serializePublish(agentId, async () => {
      const activeBefore = await findActivePromptBrief(agentId);
      setAuditAction(res, 'prompt-lab-variant-promote', { targetType: 'skill', targetId: skillId });
      setAuditBefore(res, activeBefore ?? null);

      // 1) SSOT 回写（2026-12-01 起不再写 skill.md 产物）：恢复 core.yaml 快照 + 对齐版本号
      const corePath = path.join(CORE_FILES_DIR, `${skillId}.yaml`);
      let coreBackupPath: string | null = null;
      try {
        const backupsDir = path.join(BACKUPS_DIR, skillId);
        await fs.mkdir(backupsDir, { recursive: true });
        const ts = new Date().toISOString().replace(/[:.]/g, '-');
        coreBackupPath = path.join(backupsDir, `core-${ts}.yaml`);
        await fs.copyFile(corePath, coreBackupPath);
      } catch { /* 备份失败不阻塞（DB 翻转失败时无法回补文件，仅记告警） */ }
      await writeTextPreservingEol(corePath, snapshotRaw);
      if (typeof row.coreVersion === 'number') {
        writeCoreVersionToCoreFile(skillId, row.coreVersion);
      }

      // 2) ACTIVE 翻转：变体转基线 → 旧基线归档
      // 与回滚同协议：DB 失败时把 core.yaml 恢复成晋级前内容，避免重启 sync 把半晋级当真源。
      try {
        await withSystemTransaction(async (tx) => {
          await promoteVariantToBaselineTx(tx, id);
          await tx.agent_prompts.updateMany({
            where: { agentId, status: 'ACTIVE', variant: null, id: { not: id } },
            data: { status: 'ARCHIVED', updatedAt: new Date() },
          });
        });
      } catch (error) {
        if (coreBackupPath) {
          try {
            await fs.copyFile(coreBackupPath, corePath);
          } catch (restoreError) {
            logger.error('[prompt-lab] 晋级 DB 翻转失败，且 core.yaml 恢复失败——文件与 DB 已分叉', {
              skillId,
              coreBackupPath,
              error: (restoreError as Error).message,
            });
          }
        } else {
          logger.error('[prompt-lab] 晋级 DB 翻转失败，且没有可用的 core.yaml 备份——文件与 DB 已分叉', { skillId });
        }
        throw error;
      }

      // 3) 缓存清理
      try {
        agentConfigService.clearCachedPrompt(agentId);
        agentConfigService.clearCachedPrompt(skillId);
        getAPIGateway().invalidateCache(undefined, undefined, skillId);
        getAPIGateway().invalidateCache(undefined, agentId);
      } catch (cacheErr: unknown) {
        const cacheErrorMessage = cacheErr instanceof Error
          ? cacheErr.message
          : cacheErr && typeof cacheErr === 'object' && typeof (cacheErr as { message?: unknown }).message === 'string'
            ? (cacheErr as { message: string }).message
            : String(cacheErr);
        logger.warn('Failed to invalidate prompt/gateway cache:', { error: cacheErrorMessage });
      }

      setAuditAfter(res, { id, version: row.version, variantPromoted: row.variant, status: 'ACTIVE' });
      return res.json({ success: true, skillId, promoted: true, variant: row.variant, version: row.version });
    });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    console.error('Variant promote error:', error);
    next(new AppError('晋级变体失败', { status: 500, details: (error as Error).message, expose: true }));
  }
});

export default router;
