import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { validateBody } from '../../core/validation';
import { AppError, BadRequestError, NotFoundError, isAppError } from '../../core/app-error';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { logger } from '../../utils/logger';
import { readFileEol, withEol, writeTextPreservingEol } from '../../utils/write-text-preserving-eol';
import { clearRoutingCache } from '../../services/field-dispatcher';
import { clearSupplementRenderCache } from '../../services/prompt-composer';
import {
  listFieldDefinitionsByStage,
  listAgentContractsByStage,
  listAgentIdsByStage,
  listFieldIdsByStage,
  listRoutingsByAgentsAndFields,
  findRoutingRow,
  findFieldDefLocks,
  updateRoutingRow,
  listNodeConfigChanges,
  ensureStageRoutingsForStage,
  syncStageRoutingsForStage,
  pruneStageRoutingsForStage,
  detectFieldRoutingDriftNow,
} from '../../services/field-routing/admin-field-routings.repo';
import {
  loadOrchestrationFiles,
  ORCHESTRATION_DIR,
  PROMPT_ROLES,
  RENDER_VALUES,
  validateOrchestrationContent,
  parseOrchestrationFile,
  applyRoutingEditsToOrchestrationText,
  type OrchestrationStage,
  type RenderValue,
} from '../../services/field-routing/orchestration-file';
import { PROMPT_ROLE_META } from '../../services/prompt-lab/yaml-vocabulary';
import { getGateTelemetryOverview } from '../../services/gates';
import { loadStagePulse } from '../../services/ai-teaching/stage-pulse';
import { getCanonicalAgentId, getAgentManifest } from '../../services/agents/agent-manifest.service';
import { writeNodeConfigChangeToSystemDb, summarizeTextDigest } from '../../services/platform/node-config-change-audit';
import { loadSkillsBookRaw } from '../../services/skill-registry/skills-file';
import { analyzeCoreFieldsSync, type CoreFieldsSyncSkillReport } from '../../services/prompt-manifest/check-core-fields-sync';
import { loadCoreFile } from '../../services/prompt-lab/core-file-loader';
import { getAllFieldLineage } from '../../services/prompt-lab/field-lineage';

const router = Router();

/* 行级 PATCH：只声明可编辑键；值的归一化与语义校验（render/handoff 等）仍由 handler 负责。 */
const fieldRoutingPatchBodySchema = z.object({
  render: z.unknown().optional(),
  handoff: z.unknown().optional(),
  internal: z.unknown().optional(),
  accumulate: z.unknown().optional(),
  visibilityPreset: z.unknown().optional(),
  notes: z.unknown().optional(),
}).passthrough().prefault({});

/* 编排文件整文件保存：content 必须是字符串（空白串仍由 handler 报「必填」）。 */
const orchestrationSaveBodySchema = z.object({
  content: z.string(),
}).passthrough();

/* 孤儿行清理：只有显式 dryRun=false 才真正删除，其余（含缺省/字符串）一律演练。 */
const orchestrationPruneBodySchema = z.object({
  dryRun: z.preprocess((value) => value !== false, z.boolean()),
}).passthrough().prefault({});

// ============================================================
// skill 维度投影共享实现（GET /skill/:skillId 单 skill 端点与
// GET /skill-batch 批量端点共用，保证批量条目与单 skill 响应逐字段一致）
// ============================================================
function locksOf(field: { systemLocked?: boolean; structureLocked?: boolean }) {
  const systemLocked = Boolean(field?.systemLocked);
  const structureLocked = systemLocked || Boolean(field?.structureLocked);
  return {
    systemLocked,
    structureLocked,
    level: systemLocked ? 'system-locked' : structureLocked ? 'structure-locked' : 'fully-editable',
  } as const;
}

function projectSkillSync(
  skillId: string,
  stageName: string,
  stage: OrchestrationStage,
  core: ReturnType<typeof loadCoreFile>,
  sync: CoreFieldsSyncSkillReport | null,
) {
  const agentId = `skill:${skillId}`;
  const routings = stage.routings.filter((routing) => routing.agentId === agentId);
  const routedFieldIds = new Set(routings.map((routing) => routing.fieldId));
  const fields = stage.fields.filter((field) => routedFieldIds.has(field.fieldId));
  return {
    skillId,
    stage: stageName,
    agentId,
    routings,
    fields: fields.map((field) => ({ ...field, locks: locksOf(field) })),
    core: {
      exists: Boolean(core?.core),
      fields: core?.core?.fields ?? [],
      diagnostics: core?.diagnostics ?? [],
      sync,
    },
  };
}

type FieldDefinitionRow = Awaited<ReturnType<typeof listFieldDefinitionsByStage>>[number];
type RoutingRow = Awaited<ReturnType<typeof listRoutingsByAgentsAndFields>>[number];
type ContractRow = Awaited<ReturnType<typeof listAgentContractsByStage>>[number];
type LockState = { systemLocked?: boolean | null; structureLocked?: boolean | null };

function parseJson<T = unknown>(value: string | null | undefined): T | null {
  if (!value) return null;
  try {
    return JSON.parse(value) as T;
  } catch {
    return null;
  }
}

function lockSummary(field: LockState | null | undefined, routing: LockState | null | undefined) {
  const systemLocked = Boolean(field?.systemLocked) || Boolean(routing?.systemLocked);
  const structureLocked = systemLocked || Boolean(field?.structureLocked) || Boolean(routing?.structureLocked);
  let level: 'system-locked' | 'structure-locked' | 'fully-editable' = 'fully-editable';
  if (systemLocked) level = 'system-locked';
  else if (structureLocked) level = 'structure-locked';
  return { systemLocked, structureLocked, level };
}

function serializeField(row: FieldDefinitionRow) {
  return {
    id: row.id,
    fieldId: row.fieldId,
    stage: row.stage,
    promptRole: row.promptRole,
    valueType: row.valueType,
    snakeName: row.snakeName,
    camelName: row.camelName,
    pathInRawOutput: row.pathInRawOutput,
    persistKey: row.persistKey,
    description: row.description,
    enumValues: parseJson(row.enumValues),
    schemaVersion: row.schemaVersion,
    source: row.source,
    managedByCode: row.managedByCode,
    systemLocked: row.systemLocked,
    structureLocked: row.structureLocked,
    bindings: parseJson(row.bindings),
    metadata: parseJson(row.metadata),
    /* 数据族（2026-12-10）：编排文件 fields[].family → field_definitions.metadata.family。
       画布按它聚合；缺省时前端退回 fieldId 首段（扁平键各成一族）。 */
    family: (parseJson(row.metadata) as { family?: string } | null)?.family || null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function serializeRouting(row: RoutingRow) {
  return {
    id: row.id,
    agentId: row.agentId,
    fieldId: row.fieldId,
    render: row.render,
    handoff: parseJson<string[]>(row.handoff) || [],
    internal: row.internalFlag,
    accumulate: row.accumulate,
    visibilityPreset: row.visibilityPreset,
    ordering: row.ordering,
    notes: row.notes,
    source: row.source,
    managedByCode: row.managedByCode,
    systemLocked: row.systemLocked,
    structureLocked: row.structureLocked,
    updatedAt: row.updatedAt,
  };
}

function serializeContract(row: ContractRow) {
  return {
    id: row.id,
    agentId: row.agentId,
    stage: row.stage,
    displayName: row.displayName,
    description: row.description,
    schemaVersion: row.schemaVersion,
    source: row.source,
    managedByCode: row.managedByCode,
    metadata: parseJson(row.metadata),
    updatedAt: row.updatedAt,
  };
}

// ============================================================
// GET /api/admin/field-routings/lineage
// 返回全量字段血缘（prompts/field-lineage.yaml ∪ 全仓 core inputs 声明推导）
// ============================================================
router.get('/lineage', (_req: Request, res: Response, next: NextFunction) => {
  try {
    return res.json({ success: true, data: { entries: getAllFieldLineage() } });
  } catch (error) {
    logger.error('获取字段血缘注册表失败', { error });
    next(new AppError('获取字段血缘失败', { status: 500, expose: true }));
  }
});

// ============================================================
// GET /api/admin/field-routings/role-meta
// promptRole 词表（与 /stages/:stage 顶层 promptRoleMeta 同源）。
// 编排文件弹窗只当宿主、不拉阶段数据，但要给「值域速查」列字段角色，
// 单独下发一次，免得为了两行词表去跑三张表的阶段查询。
// ============================================================
router.get('/role-meta', (_req: Request, res: Response) => {
  return res.json({ success: true, data: { promptRoleMeta: PROMPT_ROLE_META } });
});

// ============================================================
// GET /api/admin/field-routings/stages
// 返回支持的 stage 清单 + 元信息（派生自 prompts/orchestration/*.yaml）
// ============================================================
router.get('/stages', async (_req: Request, res: Response) => {
  res.json({
    success: true,
    data: {
      stages: loadOrchestrationFiles().map((stage) => ({
        id: stage.stage,
        displayName: stage.displayName || stage.stage,
        description: stage.description || '',
        status: 'active',
      })),
      promptRoles: PROMPT_ROLES,
      renderValues: RENDER_VALUES,
    },
  });
});

// ============================================================
// GET /api/admin/field-routings/stages/:stage
// 返回某阶段的「字段路由中心」全量数据：
//   - fields: 该阶段所有字段定义
//   - agents: 该阶段所有 Agent 契约
//   - routings: 字段 × Agent 的路由矩阵
// ============================================================
router.get('/stages/:stage', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const stage = String(req.params.stage || '').trim();
    if (!stage) {
      throw new BadRequestError('stage 参数缺失');
    }

    const [fields, contracts] = await Promise.all([
      listFieldDefinitionsByStage(stage),
      listAgentContractsByStage(stage),
    ]);

    const agentIds = contracts.map((c) => c.agentId);
    const fieldIds = fields.map((f) => f.fieldId);

    const routings = agentIds.length && fieldIds.length
      ? await listRoutingsByAgentsAndFields(agentIds, fieldIds)
      : [];

    const fieldsOut = fields.map(serializeField);
    const contractsOut = contracts.map(serializeContract);
    const routingsOut = routings.map(serializeRouting);

    // 计算每条 routing 的锁状态（合并 field + routing 自身标记）
    const fieldMap = new Map(fields.map((f) => [f.fieldId, f]));
    const routingsWithLocks = routingsOut.map((r) => {
      const f = fieldMap.get(r.fieldId);
      return { ...r, locks: lockSummary(f, r) };
    });

    // 计算每个字段的锁概览（取最严格的）
    const fieldsWithLocks = fieldsOut.map((f) => ({
      ...f,
      locks: lockSummary(f, null),
    }));

    const orchestrationFile = resolveOrchestrationFile(stage);
    const writable = orchestrationFile
      ? (await orchestrationWriteBlockReason(orchestrationFile, stage)) === null
      : false;

    res.json({
      success: true,
      data: {
        stage,
        writable,
        fields: fieldsWithLocks,
        agents: contractsOut,
        routings: routingsWithLocks,
        // promptRole 人话单源：后端 yaml-vocabulary 派生下发，前端图例/徽章只消费（不再各写一份）
        promptRoleMeta: PROMPT_ROLE_META,
      },
    });
  } catch (error) {
    next(error);
  }
});

// ============================================================
// GET /api/admin/field-routings/skill-batch?stage=X
// 阶段级批量 skill 字段路由 + core 状态投影（消灭 FieldRoutingTable 的 N+1，
// ADMIN_PERFORMANCE_AUDIT P4）：一次加载 skills.yaml + 编排文件（各解析一次，
// 经 yaml-file-cache 按 mtime 缓存，跨请求亦复用），对该 stage 下全部 skill
// 循环投影。每条数据结构与 GET /skill/:skillId 单 skill 响应一致
// （不含 promptRoleMeta——该元信息在顶层下发一次，promptRoleMeta 不随 skill 变化）。
// 注意：必须注册在 /skill/:skillId 之前（否则 /skill-batch 会被 skillId='batch'
// 的单 skill 路由吞掉）。
// ============================================================
router.get('/skill-batch', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const stage = String(req.query.stage || '').trim();
    if (!stage) {
      throw new BadRequestError('stage 参数缺失');
    }

    const filePath = resolveOrchestrationFile(stage);
    if (!filePath) {
      throw new NotFoundError(`编排文件不存在：${stage}`);
    }

    let stageParsed: OrchestrationStage;
    try {
      stageParsed = parseOrchestrationFile(filePath);
    } catch (error) {
      throw new AppError(
        `编排文件解析失败（文件本身损坏，需先修复）：${error instanceof Error ? error.message : String(error)}`,
        { status: 422 },
      );
    }

    const book = loadSkillsBookRaw();
    const entries = book.skills.filter((entry) => entry.stage === stage);

    // 全 stage 一次分析：core 加载按 skillId 复用（每 skill 只读盘一次）
    const coreBySkill = new Map<string, ReturnType<typeof loadCoreFile>>();
    const loadCore = (skillId: string): ReturnType<typeof loadCoreFile> => {
      if (!coreBySkill.has(skillId)) coreBySkill.set(skillId, loadCoreFile(skillId));
      return coreBySkill.get(skillId) ?? null;
    };
    const reports = analyzeCoreFieldsSync([stageParsed], entries, loadCore);
    const reportBySkill = new Map(reports.map((report) => [report.skillId, report]));

    res.json({
      success: true,
      data: {
        stage,
        promptRoleMeta: PROMPT_ROLE_META,
        skills: entries.map((entry) =>
          projectSkillSync(entry.skillId, stage, stageParsed, loadCore(entry.skillId), reportBySkill.get(entry.skillId) ?? null),
        ),
      },
    });
  } catch (error) {
    next(error);
  }
});

// ============================================================
// GET /api/admin/field-routings/skill/:skillId
// skill 维度字段路由读取（M1 统一编辑，供「字段路由 tab」消费）：
//   - 该 skill 的产出路由（编排文件 agentId=skill:<id> 的 routings）
//   - 对应 fields 定义（fieldId 从 routings 反查）
//   - core.yaml 对应字段状态投影（analyzeCoreFieldsSync 单 skill：缺项/孤儿/类型不一致）
// 数据源 = 编排文件 + core.yaml（File-as-Truth，与 GET /stages/:stage 的 DB 视图互补）
// ============================================================
router.get('/skill/:skillId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const skillId = String(req.params.skillId || '').trim();
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/i.test(skillId)) {
      throw new BadRequestError(`非法 skillId：${skillId}`);
    }

    const book = loadSkillsBookRaw();
    const entry = book.skills.find((item) => item.skillId === skillId);
    if (!entry) {
      throw new NotFoundError(`skills.yaml 无该 skill 登记：${skillId}`);
    }
    if (!entry.stage) {
      throw new AppError(`skill ${skillId} 无编排阶段归属（kind=${entry.kind}）`, { status: 422 });
    }
    const stageName = entry.stage;
    const filePath = resolveOrchestrationFile(stageName);
    if (!filePath) {
      throw new NotFoundError(`编排文件不存在：${stageName}`);
    }

    let stage: OrchestrationStage;
    try {
      stage = parseOrchestrationFile(filePath);
    } catch (error) {
      throw new AppError(
        `编排文件解析失败（文件本身损坏，需先修复）：${error instanceof Error ? error.message : String(error)}`,
        { status: 422 },
      );
    }

    // core 状态投影（analyzeCoreFieldsSync 单 skill；mainline 才产报告）
    const core = loadCoreFile(skillId);
    const syncReports = analyzeCoreFieldsSync([stage], [entry], () => core);
    const sync = syncReports.find((report) => report.skillId === skillId) ?? null;

    res.json({
      success: true,
      data: {
        ...projectSkillSync(skillId, stageName, stage, core, sync),
        promptRoleMeta: PROMPT_ROLE_META,
      },
    });
  } catch (error) {
    next(error);
  }
});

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
router.patch('/routings/:agentId/:fieldId', validateBody(fieldRoutingPatchBodySchema), async (req: Request, res: Response, next: NextFunction) => {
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
});

/** 解析 URL 中的 stage 并定位编排文件；非法/不存在返回 null（防路径穿越） */
function resolveOrchestrationFile(stage: string): string | null {
  if (!stage || !/^[\w.-]+$/.test(stage)) return null;
  const yamlPath = path.join(ORCHESTRATION_DIR, `${stage}.yaml`);
  if (fs.existsSync(yamlPath)) return yamlPath;
  const ymlPath = path.join(ORCHESTRATION_DIR, `${stage}.yml`);
  if (fs.existsSync(ymlPath)) return ymlPath;
  return null;
}

/** 文件系统只读 / 权限不足：Docker 未挂载可写卷时最常见的写失败原因 */
function isReadOnlyFsError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === 'EROFS' || code === 'EACCES' || code === 'EPERM';
}

/** 编排文件写前守卫：可写返回 null，否则返回可直接展示给运营的中文原因。
 *  2026-11-29：官方 Docker 只持久化 /app/data，prompts/orchestration 常是只读镜像层；
 *  此前保存只在 500 里抛 EACCES，前端只能看到英文系统错误。 */
async function orchestrationWriteBlockReason(filePath: string, stage: string): Promise<string | null> {
  try {
    await fs.promises.access(filePath, fs.constants.W_OK);
    return null;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code || 'UNKNOWN';
    if (isReadOnlyFsError(error)) {
      return `编排文件目录当前只读（${code}），无法写入 ${stage}.yaml。常见于 Docker 未把 prompts/orchestration 挂载为可写卷——官方镜像默认只持久化 /app/data。请在宿主机修改文件后重新挂载/重启，或为该目录配置可写卷。`;
    }
    return `编排文件当前不可写：${filePath}（${code}）。请检查文件权限，或为 prompts/orchestration 配置可写卷后重试。`;
  }
}

// ============================================================
// GET /api/admin/field-routings/orchestration/:stage
// 返回编排文件原文与解析摘要
// ============================================================
router.get('/orchestration/:stage', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const stage = String(req.params.stage || '').trim();
    const filePath = resolveOrchestrationFile(stage);
    if (!filePath) {
      throw new NotFoundError(`编排文件不存在：${stage}`);
    }

    let content: string;
    try {
      content = fs.readFileSync(filePath, 'utf-8');
    } catch (error) {
      throw new AppError(
        `编排文件读取失败：${filePath}（${error instanceof Error ? error.message : String(error)}）`,
        { status: 500, expose: true },
      );
    }

    let parsed: OrchestrationStage;
    try {
      parsed = validateOrchestrationContent(content);
    } catch (error) {
      throw new AppError(
        `编排文件解析失败（文件本身损坏，需先修复）：${error instanceof Error ? error.message : String(error)}`,
        { status: 500, expose: true },
      );
    }

    const writable = (await orchestrationWriteBlockReason(filePath, stage)) === null;
    res.json({
      success: true,
      data: {
        stage,
        fileName: path.basename(filePath),
        content,
        writable,
        parsed: {
          contractCount: parsed.contracts.length,
          fieldCount: parsed.fields.length,
          routingCount: parsed.routings.length,
        },
      },
    });
  } catch (error) {
    next(error);
  }
});

// ============================================================
// PUT /api/admin/field-routings/orchestration/:stage
// 保存完整编排文件 YAML：内存校验 → 备份 → 写盘 → ensure 同步（只建不更新）→ 清缓存
// ============================================================
router.put('/orchestration/:stage', validateBody(orchestrationSaveBodySchema), async (req: Request, res: Response, next: NextFunction) => {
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
});

// ============================================================
// POST /api/admin/field-routings/orchestration/:stage/sync
// 全量对账（文件为准，立即生效）：三表 upsert(update: 全部业务列)
// admin 覆盖行（managedByCode=false）跳过更新并记入 skipped 清单
// 实现：syncStageFieldRoutingsFromFile（field-routing-bootstrap.service，
// 与 CLI 脚本 / health-center 一键修复共用同一实现）
// ============================================================
router.post('/orchestration/:stage/sync', async (req: Request, res: Response, next: NextFunction) => {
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
});

// ============================================================
// POST /api/admin/field-routings/orchestration/:stage/prune
// 清理孤儿行（变更路径审计 C 缺口补全）：编排文件为唯一声明源，
// 删除声明中已不存在的 DB 行（managedByCode=true；managedByCode=false 覆盖行只报告不删）。
// body: { dryRun?: boolean } —— 默认 true（只报告不删）；dryRun=false 才执行删除，
// 删除前逐行写 node_config_changes 审计（changeType='orchestration-prune'，before=被删行全量）。
// ============================================================
router.post('/orchestration/:stage/prune', validateBody(orchestrationPruneBodySchema), async (req: Request, res: Response, next: NextFunction) => {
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
});

// ============================================================
// GET /api/admin/field-routings/drift?kind=&stage=
// seed vs DB 漂移报告（managedByCode=true 行参与 diff；admin 改过的行跳过）
// ============================================================
router.get('/drift', async (req: Request, res: Response) => {
  const kind = typeof req.query.kind === 'string' && req.query.kind.trim() ? req.query.kind.trim() : undefined;
  const stage = typeof req.query.stage === 'string' && req.query.stage.trim() ? req.query.stage.trim() : undefined;

  const report = await detectFieldRoutingDriftNow();

  let items = report.items;
  if (kind) {
    items = items.filter((item) => item.kind === kind);
  }

  // stage 过滤：drift 条目 key 是 agentId（contract）或 fieldId（field），
  // routing 条目 key 是 `${agentId}\0${fieldId}`。
  // 先按 stage 查 agent_contracts / field_definitions 得到该阶段的 agentIds / fieldIds，
  // 再按 agentId 或 fieldId 命中过滤（原来的 key.includes(':stage:') 永远匹配不到）。
  if (stage) {
    const [contracts, fields] = await Promise.all([
      listAgentIdsByStage(stage),
      listFieldIdsByStage(stage),
    ]);
    const agentIds = new Set(contracts.map((c) => c.agentId));
    const fieldIds = new Set(fields.map((f) => f.fieldId));
    items = items.filter((item) => {
      if (item.kind === 'contract') return agentIds.has(item.key);
      if (item.kind === 'field') return fieldIds.has(item.key);
      if (item.kind === 'routing') {
        const sep = item.key.indexOf('\0');
        const agentId = sep >= 0 ? item.key.slice(0, sep) : item.key;
        const fieldId = sep >= 0 ? item.key.slice(sep + 1) : '';
        return agentIds.has(agentId) || fieldIds.has(fieldId);
      }
      return false;
    });
  }

  res.json({
    success: true,
    data: {
      driftCount: items.length,
      totalDriftCount: report.driftCount,
      items,
    },
  });
});

// GET /api/admin/field-routings/changes?stage=&fieldId=&limit=
// 审计日志
// ============================================================
router.get('/changes', async (req: Request, res: Response) => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
  const stage = typeof req.query.stage === 'string' && req.query.stage.trim() ? req.query.stage.trim() : undefined;
  const fieldId = typeof req.query.fieldId === 'string' && req.query.fieldId.trim() ? req.query.fieldId.trim() : undefined;
  const agentId = typeof req.query.agentId === 'string' && req.query.agentId.trim() ? req.query.agentId.trim() : undefined;

  let stageWhere: Parameters<typeof listNodeConfigChanges>[0] = {};
  if (stage) {
    const [contracts, fields] = await Promise.all([
      listAgentIdsByStage(stage),
      listFieldIdsByStage(stage),
    ]);
    const agentIds = contracts.map((c) => c.agentId);
    const fieldIds = fields.map((f) => f.fieldId);
    if (agentIds.length === 0 && fieldIds.length === 0) {
      return res.json({ success: true, data: [] });
    }
    stageWhere = {
      OR: [
        ...(agentIds.length ? [{ agentId: { in: agentIds } }] : []),
        ...(fieldIds.length ? [{ fieldId: { in: fieldIds } }] : []),
        // P2：stage 级审计（orchestration-save / orchestration-prune 等 targetTable='orchestration' 的行
        // 不带 agentId/fieldId，按 targetId=stage 命中，避免被行级过滤漏掉）
        { targetTable: 'orchestration', targetId: stage },
      ],
    };
  }

  const rows = await listNodeConfigChanges({
    ...stageWhere,
    ...(fieldId ? { fieldId } : {}),
    ...(agentId ? { agentId } : {}),
  }, limit);

  res.json({
    success: true,
    data: rows.map((row) => ({
      id: row.id,
      changeType: row.changeType,
      targetTable: row.targetTable,
      targetId: row.targetId,
      agentId: row.agentId,
      fieldId: row.fieldId,
      before: parseJson(row.before),
      after: parseJson(row.after),
      actorId: row.actorId,
      actorRole: row.actorRole,
      reason: row.reason,
      createdAt: row.createdAt,
    })),
  });
});

// ============================================================
// GET /api/admin/field-routings/gate-telemetry
// 代码硬闸 + 可选决策门控目录与运行态遥测快照
// ============================================================
router.get('/gate-telemetry', (_req: Request, res: Response) => {
  res.json({
    success: true,
    data: getGateTelemetryOverview(),
  });
});

// ============================================================
// GET /api/admin/field-routings/stage-pulse?days=7
// 近 N 天每个阶段的真实调用量 / 失败数（编排总览的「活态脉搏」）
//
// 与 gate-telemetry 的 byStage.calls 不是同一件事：后者是**进程内计数**，
// 重启清零、且没有时间窗口，把它当「近 7 天」展示会在重启后突然归零，
// 读者会以为阶段停摆。这里读 agent_call_logs（真实落库记录），
// 按各阶段编排文件声明的 agentId 归属聚合。
// ============================================================
router.get('/stage-pulse', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const rawDays = Number(req.query?.days)
    // 只允许 1–90：更大的窗口没有运营意义，还会把整表扫出来
    const days = Number.isFinite(rawDays) && rawDays > 0 ? Math.min(90, Math.floor(rawDays)) : 7
    /* 阶段 → agentId 由编排文件给出（唯一事实来源）：contracts 声明了该阶段的
       基座 agent（`<stage>-agent`）与全部 Skill。硬编码一份名册会在编排变更后静默失准。 */
    const stageAgentIds: Record<string, string[]> = {}
    for (const stage of loadOrchestrationFiles()) {
      stageAgentIds[stage.stage] = stage.contracts.map((c) => c.agentId).filter(Boolean)
    }
    const pulse = await loadStagePulse(stageAgentIds, days)
    res.json({ success: true, data: { days, stages: pulse } })
  } catch (err) {
    logger.error('[field-routings] stage-pulse 聚合失败', err as Error)
    next(new AppError('阶段运行脉搏读取失败', { status: 500, expose: true }))
  }
});

export default router;
