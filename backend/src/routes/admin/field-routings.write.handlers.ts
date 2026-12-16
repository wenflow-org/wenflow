/**
 * Field Routings 编排文件/路由行写入类 handler（P2 #8 路由减薄：从 admin/field-routings.ts 拆出）。
 * 本模块只承载 handler 实现；路由注册与 validateBody 挂载仍在 admin/field-routings.ts。
 */
import type { NextFunction, Request, Response } from 'express';
import * as fs from 'fs';
import * as path from 'path';
import { AppError, BadRequestError, NotFoundError, isAppError } from '../../core/app-error';
import { logger } from '../../utils/logger';
import { readFileEol, withEol, writeTextPreservingEol } from '../../utils/write-text-preserving-eol';
import { clearRoutingCache } from '../../services/field-dispatcher';
import { clearSupplementRenderCache } from '../../services/prompt-composer';
import {
  findRoutingRow,
  findFieldDefLocks,
  updateRoutingRow,
  ensureStageRoutingsForStage,
  syncStageRoutingsForStage,
  pruneStageRoutingsForStage,
} from '../../services/field-routing/admin-field-routings.repo';
import {
  loadOrchestrationFiles,
  ORCHESTRATION_DIR,
  validateOrchestrationContent,
  applyRoutingEditsToOrchestrationText,
  type OrchestrationStage,
  type RenderValue,
} from '../../services/field-routing/orchestration-file';
import { getCanonicalAgentId, getAgentManifest } from '../../services/agents/agent-manifest.service';
import { writeNodeConfigChangeToSystemDb, summarizeTextDigest } from '../../services/platform/node-config-change-audit';
import {
  parseJson,
  serializeRouting,
  resolveOrchestrationFile,
  isReadOnlyFsError,
  orchestrationWriteBlockReason,
} from './field-routings.helpers';

// ============================================================
// 编排文件编辑侧（单源化批次 C）
// 编排文件 prompts/orchestration/<stage>.yaml 是字段路由唯一声明源。
// 行级 PATCH /routings/:agentId/:fieldId 与 POST /fields 曾退役（批次 D）；
// 2026-08 编排结构页重构后恢复行级 PATCH（编辑形态回归「编排文件 + 行级并存」）：
//   - 行级 PATCH 只允许编辑路由行属性（render/handoff/internal/accumulate/visibilityPreset/notes），
//     不碰字段定义（字段定义仍走编排文件）；
//   - 落库前将改动回写编排文件对应 routing 条目（File-as-Truth 保持唯一声明源），
//     文件写失败则整体拒绝（DB 与文件不产生分叉）；
//   - 系统锁（systemLocked/structureLocked）路由行禁止行级修改；
//   - 写 node_config_changes 审计（changeType='routing-patch'）。
// ============================================================
export async function patchRouting(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    // 与 dispatcher/查询侧统一：入参先归一到 canonical（skill: 前缀），避免别名 id 找不到 DB 行
    const agentId = getCanonicalAgentId(String(req.params.agentId || '').trim());
    const fieldId = String(req.params.fieldId || '').trim();
    if (!agentId || !fieldId) {
      throw new BadRequestError('agentId / fieldId 必填');
    }

    // 允许编辑的列白名单（与编排文件 routing 条目键一致）
    const EDITABLE_KEYS = ['render', 'handoff', 'internal', 'accumulate', 'visibilityPreset', 'notes'] as const;

    const body = (req.body || {}) as Record<string, unknown>;
    const edits: Record<string, unknown> = {};
    for (const key of EDITABLE_KEYS) {
      if (body[key] !== undefined) edits[key] = body[key];
    }
    if (!Object.keys(edits).length) {
      throw new BadRequestError('无可编辑字段（render/handoff/internal/accumulate/visibilityPreset/notes）');
    }
    for (const key of Object.keys(edits)) {
      if (key === 'handoff') {
        const raw = edits.handoff;
        const arr = Array.isArray(raw) ? raw.map(String) : typeof raw === 'string' && raw.trim() ? raw.split(/[,\s]+/).filter(Boolean) : [];
        const stageNames = new Set(loadOrchestrationFiles().map((s) => s.stage));
        for (const target of arr) {
          const canonical = getCanonicalAgentId(target);
          if (canonical === target && stageNames.has(target)) continue;
          if (getAgentManifest(canonical)) continue;
          throw new AppError(`handoff 目标 "${target}" 不在 manifest（也不是阶段名）`, { status: 422 });
        }
        edits.handoff = arr;
      } else if (key === 'render') {
        const v = String(edits.render);
        if (v !== 'visible' && v !== 'hidden') {
          throw new AppError('render 仅允许 visible / hidden', { status: 422 });
        }
        edits.render = v;
      } else if (key === 'internal' || key === 'accumulate') {
        edits[key] = Boolean(edits[key]);
      } else if (key === 'visibilityPreset') {
        edits[key] = edits[key] ? String(edits[key]) : null;
      } else if (key === 'notes') {
        edits[key] = edits[key] ? String(edits[key]) : null;
      }
    }

    // 定位所属编排文件（路由行按 (agentId, fieldId) 全局唯一）
    const owned = loadOrchestrationFiles().find((s) =>
      s.routings.some((r) => r.agentId === agentId && r.fieldId === fieldId),
    );
    if (!owned) {
      throw new NotFoundError(`编排文件无该路由行：${agentId}/${fieldId}`);
    }
    const stage = owned.stage;
    const filePath = resolveOrchestrationFile(stage);
    if (!filePath) {
      throw new NotFoundError(`编排文件不存在：${stage}`);
    }
    const writeBlocked = await orchestrationWriteBlockReason(filePath, stage);
    if (writeBlocked) {
      throw new AppError(writeBlocked, { status: 503, code: 'ORCHESTRATION_READ_ONLY', expose: true });
    }

    // 读当前 DB 行（锁判定 + 审计 before）
    const dbRow = await findRoutingRow(agentId, fieldId);
    if (!dbRow) {
      throw new NotFoundError(`DB 路由行不存在：${agentId}/${fieldId}（请先同步编排文件）`);
    }
    if (dbRow.systemLocked || dbRow.structureLocked) {
      throw new AppError('该路由行为系统锁/结构锁，不可行级修改（需改编排文件）', { status: 423 });
    }
    // 字段定义级锁：字段 systemLocked → 该字段的所有路由行均锁定
    const fieldDef = await findFieldDefLocks(stage, fieldId);
    if (fieldDef && (fieldDef.systemLocked || fieldDef.structureLocked)) {
      throw new AppError('该字段为系统锁/结构锁（字段定义级），不可行级修改（需改编排文件）', { status: 423 });
    }

    // 行级修改 → 写回编排文件对应 routing 条目（File-as-Truth 单源化保持）
    const yaml = await fs.promises.readFile(filePath, 'utf-8');
    // 纯文本级改写（保留注释/键序/EOL/文末换行；空值删键而非写 null）集中在 orchestration-file，
    // 便于单测；条目缺失抛错。
    let nextText: string;
    try {
      nextText = applyRoutingEditsToOrchestrationText(yaml, agentId, fieldId, {
        render: edits.render as RenderValue | undefined,
        handoff: edits.handoff as string[] | undefined,
        internal: edits.internal as boolean | undefined,
        accumulate: edits.accumulate as boolean | undefined,
        visibilityPreset: edits.visibilityPreset as string | null | undefined,
        notes: edits.notes as string | null | undefined,
      });
    } catch (error) {
      throw new AppError(
        `编排文件 ${stage}.yaml 未找到 ${agentId}/${fieldId} 路由条目（文件与声明不一致，请先同步）：${error instanceof Error ? error.message : String(error)}`,
        { status: 422 },
      );
    }
    // 写盘前整体校验（防止行级编辑破坏文件）
    try {
      validateOrchestrationContent(nextText);
    } catch (error) {
      throw new AppError(
        `行级编辑后的编排文件校验失败（已拒绝写盘）：${error instanceof Error ? error.message : String(error)}`,
        { status: 422 },
      );
    }

    // 语义未变（全量 payload 发回原值）时不写盘：避免只改 mtime / 触发无意义备份（#10）
    if (nextText !== yaml) {
      await fs.promises.writeFile(filePath, nextText, 'utf-8');
    }

    // DB 同步（仅更新业务列；managedByCode=false 的 admin 覆盖行也允许（行级编辑即 admin 覆盖））
    const nextData: Record<string, unknown> = {
      render: edits.render !== undefined ? edits.render : dbRow.render,
      handoff: edits.handoff !== undefined
        ? ((edits.handoff as string[]).length ? JSON.stringify(edits.handoff) : null)
        : dbRow.handoff,
      internalFlag: edits.internal !== undefined ? edits.internal : dbRow.internalFlag,
      accumulate: edits.accumulate !== undefined ? edits.accumulate : dbRow.accumulate,
      visibilityPreset: edits.visibilityPreset !== undefined ? edits.visibilityPreset : dbRow.visibilityPreset,
      notes: edits.notes !== undefined ? edits.notes : dbRow.notes,
      updatedAt: new Date(),
    };
    // 覆盖 DB 中与本次编辑相关的脏值（notes 等）：
    // 同步时将文件声明值回写 DB，保证「文件为准」在行级编辑后依然成立
    const fileSync = async () => {
      const refreshed = loadOrchestrationFiles().find((s) => s.stage === stage);
      if (!refreshed) return;
      const fileRouting = refreshed.routings.find((r) => r.agentId === agentId && r.fieldId === fieldId);
      if (!fileRouting) return;
      await updateRoutingRow(agentId, fieldId, {
        render: fileRouting.render,
        handoff: fileRouting.handoff.length ? JSON.stringify(fileRouting.handoff) : null,
        internalFlag: fileRouting.internal,
        accumulate: fileRouting.accumulate,
        visibilityPreset: fileRouting.visibilityPreset ?? null,
        notes: fileRouting.notes ?? null,
        updatedAt: new Date(),
      });
    };
    await fileSync();

    // 审计（before = 编辑前 routing 行；after = 编辑后行）
    try {
      const actorId = (req as Request & { user?: { userId?: string } }).user?.userId || 'admin';
      const afterHandoff = edits.handoff !== undefined ? edits.handoff : (parseJson<string[]>(dbRow.handoff) || []);
      await writeNodeConfigChangeToSystemDb({
        changeType: 'routing-patch',
        targetTable: 'agent_field_routings',
        targetId: `${agentId}/${fieldId}`,
        agentId,
        fieldId,
        before: {
          render: dbRow.render,
          handoff: parseJson<string[]>(dbRow.handoff) || [],
          internal: dbRow.internalFlag,
          accumulate: dbRow.accumulate,
          visibilityPreset: dbRow.visibilityPreset,
          notes: dbRow.notes,
        },
        after: {
          render: nextData.render,
          handoff: afterHandoff,
          internal: nextData.internalFlag,
          accumulate: nextData.accumulate,
          visibilityPreset: nextData.visibilityPreset,
          notes: nextData.notes,
        },
        actorId,
        reason: `行级编辑 ${agentId}/${fieldId}（${stage}）——已回写编排文件 ${stage}.yaml`,
      });
    } catch (auditError) {
      logger.warn('[field-routings] routing-patch audit write failed（不阻断保存）', { agentId, fieldId, error: auditError instanceof Error ? auditError.message : String(auditError) });
    }

    clearRoutingCache();
    clearSupplementRenderCache();

    const afterRow = await findRoutingRow(agentId, fieldId);
    res.json({
      success: true,
      data: {
        stage,
        routing: afterRow ? serializeRouting(afterRow) : null,
        fileUpdated: true,
        syncHint: '已同步编排文件与 DB（行级编辑即 admin 覆盖，后续全量同步将保留该行）',
      },
    });
  } catch (error) {
    next(error);
  }
}

// ============================================================
// PUT /api/admin/field-routings/orchestration/:stage
// 保存完整编排文件 YAML：内存校验 → 备份 → 写盘 → ensure 同步（只建不更新）→ 清缓存
// ============================================================
export async function putOrchestration(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const stage = String(req.params.stage || '').trim();
    const filePath = resolveOrchestrationFile(stage);
    if (!filePath) {
      throw new NotFoundError(`编排文件不存在：${stage}`);
    }

    const content = typeof (req.body || {}).content === 'string' ? (req.body as { content: string }).content : '';
    if (!content.trim()) {
      throw new BadRequestError('content（完整编排文件 YAML 文本）必填');
    }

    const writeBlocked = await orchestrationWriteBlockReason(filePath, stage);
    if (writeBlocked) {
      throw new AppError(writeBlocked, { status: 503, code: 'ORCHESTRATION_READ_ONLY', expose: true });
    }

    let validated: OrchestrationStage;
    try {
      validated = validateOrchestrationContent(content);
    } catch (error) {
      throw new BadRequestError(`编排文件校验失败：${error instanceof Error ? error.message : String(error)}`);
    }
    if (validated.stage !== stage) {
      throw new BadRequestError(`编排文件内 stage 声明（${validated.stage}）与 URL（${stage}）不一致`);
    }

    // 备份当前生产文件（失败静默，不阻断保存）
    try {
      const backupsDir = path.join(path.dirname(ORCHESTRATION_DIR), 'backups', 'orchestration', stage);
      await fs.promises.mkdir(backupsDir, { recursive: true });
      const ts = new Date().toISOString().replace(/[:.]/g, '-');
      await fs.promises.copyFile(filePath, path.join(backupsDir, `${ts}.yaml`));
    } catch (error) {
      logger.warn('[field-routings] orchestration backup failed', { stage, error: error instanceof Error ? error.message : String(error) });
    }

    // 写盘前快照（P2 审计 before 摘要的数据源）
    let beforeText = '';
    try {
      beforeText = await fs.promises.readFile(filePath, 'utf-8');
    } catch (error) {
      logger.warn('[field-routings] orchestration before-snapshot read failed', { stage, error: error instanceof Error ? error.message : String(error) });
    }

    // 写盘（文件为准）：沿用原文件 EOL——textarea 会把 CRLF 归一为 LF，
    // 直接 writeFile 会造成「内容相同但整文件行尾变化」的伪改动（#10）
    const targetEol = await readFileEol(filePath);
    const persistedText = withEol(content, targetEol);
    try {
      await writeTextPreservingEol(filePath, content);
    } catch (error) {
      const message = isReadOnlyFsError(error)
        ? `编排文件写入失败：${stage}.yaml 所在目录只读（${(error as NodeJS.ErrnoException).code}）。请为 prompts/orchestration 配置可写卷，或在宿主机修改后重启。`
        : `编排文件写入失败：${error instanceof Error ? error.message : String(error)}`;
      throw new AppError(message, { status: 503, code: 'ORCHESTRATION_READ_ONLY', expose: true });
    }

    // P2 审计补强：编排保存写 node_config_changes（changeType='orchestration-save'，
    // before/after = 保存前/后文件摘要：行数 + 字符数 + sha1 短哈希）——失败不阻断保存
    try {
      const actorId = (req as Request & { user?: { userId?: string } }).user?.userId || 'admin';
      await writeNodeConfigChangeToSystemDb({
        changeType: 'orchestration-save',
        targetTable: 'orchestration',
        targetId: stage,
        before: summarizeTextDigest(beforeText),
        after: summarizeTextDigest(persistedText),
        actorId,
        reason: '编排文件 PUT 保存（admin 管理端编排弹窗）',
      });
    } catch (auditError) {
      logger.warn('[field-routings] orchestration-save audit write failed（不阻断保存）', { stage, error: auditError instanceof Error ? auditError.message : String(auditError) });
    }

    // 立即 ensure（只建不更新：新字段/新路由进 DB；已有行属性修改待同步）——失败不阻断写盘结果
    let synced = true;
    let syncHint = '';
    try {
      await ensureStageRoutingsForStage(validated);
    } catch (error) {
      synced = false;
      syncHint = `DB 同步失败：${error instanceof Error ? error.message : String(error)}（新建行未入库，请复查漂移明细）`;
    }
    if (synced) {
      syncHint = '新建字段/路由已生效；已有行属性修改需执行同步后生效（或重启后由启动对账覆盖）';
    }

    clearRoutingCache();
    clearSupplementRenderCache();

    res.json({
      success: true,
      data: {
        stage,
        fieldCount: validated.fields.length,
        routingCount: validated.routings.length,
        contractCount: validated.contracts.length,
        synced,
        syncHint,
      },
    });
  } catch (error) {
    next(error);
  }
}

// ============================================================
// POST /api/admin/field-routings/orchestration/:stage/sync
// 全量对账（文件为准，立即生效）：三表 upsert(update: 全部业务列)
// admin 覆盖行（managedByCode=false）跳过更新并记入 skipped 清单
// 实现：syncStageFieldRoutingsFromFile（field-routing-bootstrap.service，
// 与 CLI 脚本 / health-center 一键修复共用同一实现）
// ============================================================
export async function syncOrchestration(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const stage = String(req.params.stage || '').trim();
    const found = loadOrchestrationFiles().find((s) => s.stage === stage);
    if (!found) {
      throw new NotFoundError(`编排文件不存在：${stage}`);
    }

    const report = await syncStageRoutingsForStage(found);

    clearRoutingCache();
    clearSupplementRenderCache();

    res.json({
      success: true,
      data: {
        stage: report.stage,
        contractsUpdated: report.contractsUpdated,
        fieldsUpdated: report.fieldsUpdated,
        routingsUpdated: report.routingsUpdated,
        createdCount: report.createdCount,
        skippedAdminRows: report.skippedAdminRows,
      },
    });
  } catch (error) {
    next(error);
  }
}

// ============================================================
// POST /api/admin/field-routings/orchestration/:stage/prune
// 清理孤儿行（变更路径审计 C 缺口补全）：编排文件为唯一声明源，
// 删除声明中已不存在的 DB 行（managedByCode=true；managedByCode=false 覆盖行只报告不删）。
// body: { dryRun?: boolean } —— 默认 true（只报告不删）；dryRun=false 才执行删除，
// 删除前逐行写 node_config_changes 审计（changeType='orchestration-prune'，before=被删行全量）。
// ============================================================
export async function pruneOrchestration(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const stage = String(req.params.stage || '').trim();
    const found = loadOrchestrationFiles().find((s) => s.stage === stage);
    if (!found) {
      throw new NotFoundError(`编排文件不存在：${stage}`);
    }

    const dryRun = (req.body || {}).dryRun !== false;
    const actorId = (req as Request & { user?: { userId?: string } }).user?.userId || 'admin';

    const report = await pruneStageRoutingsForStage(found, { dryRun, actorId });

    clearRoutingCache();
    clearSupplementRenderCache();

    res.json({
      success: true,
      data: {
        stage: report.stage,
        dryRun: report.dryRun,
        candidates: report.candidates,
        protectedRows: report.protectedRows,
        deletedCount: report.deletedCount,
        auditIds: report.auditIds,
      },
    });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    const message = error instanceof Error && error.message ? error.message : 'orchestration prune failed';
    next(new AppError(message, { status: 500, expose: true }));
  }
}
