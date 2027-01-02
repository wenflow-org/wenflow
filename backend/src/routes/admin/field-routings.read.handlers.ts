/**
 * Field Routings 只读/投影查询类 handler（P2 #8 路由减薄：从 admin/field-routings.ts 拆出）。
 * 本模块只承载 handler 实现；路由注册与 validateBody 挂载仍在 admin/field-routings.ts。
 */
import type { NextFunction, Request, Response } from 'express';
import * as fs from 'fs';
import * as path from 'path';
import { AppError, BadRequestError, NotFoundError } from '../../core/app-error';
import { logger } from '../../utils/logger';
import {
  listFieldDefinitionsByStage,
  listAgentContractsByStage,
  listRoutingsByAgentsAndFields,
  listAgentIdsByStage,
  listFieldIdsByStage,
  listNodeConfigChanges,
  detectFieldRoutingDriftNow,
} from '../../services/field-routing/admin-field-routings.repo';
import {
  loadOrchestrationFiles,
  PROMPT_ROLES,
  RENDER_VALUES,
  validateOrchestrationContent,
  parseOrchestrationFile,
  type OrchestrationStage,
} from '../../services/field-routing/orchestration-file';
import { PROMPT_ROLE_META } from '../../services/prompt-lab/yaml-vocabulary';
import { getGateTelemetryOverview } from '../../services/gates';
import { summarizeJudgeCallLogs } from '../../services/decision/judge-call-log.service';
import { buildStagePulseAgentIds, loadStagePulse } from '../../services/ai-teaching/stage-pulse';
import { loadSkillsBookRaw } from '../../services/skill-registry/skills-file';
import { analyzeCoreFieldsSync } from '../../services/prompt-manifest/check-core-fields-sync';
import { loadCoreFile } from '../../services/prompt-lab/core-file-loader';
import { getAllFieldLineage } from '../../services/prompt-lab/field-lineage';
import {
  projectSkillSync,
  serializeField,
  serializeContract,
  serializeRouting,
  lockSummary,
  parseJson,
  resolveOrchestrationFile,
  orchestrationWriteBlockReason,
} from './field-routings.helpers';

// ============================================================
// GET /api/admin/field-routings/lineage
// 返回全量字段血缘（prompts/field-lineage.yaml ∪ 全仓 core inputs 声明推导）
// ============================================================
export function getLineage(_req: Request, res: Response, next: NextFunction): void {
  try {
    res.json({ success: true, data: { entries: getAllFieldLineage() } });
  } catch (error) {
    logger.error('获取字段血缘注册表失败', { error });
    next(new AppError('获取字段血缘失败', { status: 500, expose: true }));
  }
}

// ============================================================
// GET /api/admin/field-routings/role-meta
// promptRole 词表（与 /stages/:stage 顶层 promptRoleMeta 同源）。
// 编排文件弹窗只当宿主、不拉阶段数据，但要给「值域速查」列字段角色，
// 单独下发一次，免得为了两行词表去跑三张表的阶段查询。
// ============================================================
export function getRoleMeta(_req: Request, res: Response): void {
  res.json({ success: true, data: { promptRoleMeta: PROMPT_ROLE_META } });
}

// ============================================================
// GET /api/admin/field-routings/stages
// 返回支持的 stage 清单 + 元信息（派生自 prompts/orchestration/*.yaml）
// ============================================================
export async function listStages(_req: Request, res: Response): Promise<void> {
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
}

// ============================================================
// GET /api/admin/field-routings/stages/:stage
// 返回某阶段的「字段路由中心」全量数据：
//   - fields: 该阶段所有字段定义
//   - agents: 该阶段所有 Agent 契约
//   - routings: 字段 × Agent 的路由矩阵
// ============================================================
export async function getStage(req: Request, res: Response, next: NextFunction): Promise<void> {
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
}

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
export async function getSkillBatch(req: Request, res: Response, next: NextFunction): Promise<void> {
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
}

// ============================================================
// GET /api/admin/field-routings/skill/:skillId
// skill 维度字段路由读取（M1 统一编辑，供「字段路由 tab」消费）：
//   - 该 skill 的产出路由（编排文件 agentId=skill:<id> 的 routings）
//   - 对应 fields 定义（fieldId 从 routings 反查）
//   - core.yaml 对应字段状态投影（analyzeCoreFieldsSync 单 skill：缺项/孤儿/类型不一致）
// 数据源 = 编排文件 + core.yaml（File-as-Truth，与 GET /stages/:stage 的 DB 视图互补）
// ============================================================
export async function getSkill(req: Request, res: Response, next: NextFunction): Promise<void> {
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
    // LLM-TRIAL-02（2026-12-19）：handler-only / 无编排归属的辅助类 Skill 只是「字段路由不适用」，
    // 不是客户端或服务错误。返回 200 + notApplicable，页面正常呈现「不适用」且不再产生 422 控制台噪音。
    if (!entry.stage) {
      res.json({
        success: true,
        data: {
          skillId,
          agentId: `skill:${skillId}`,
          kind: entry.kind,
          notApplicable: true,
          reason: `skill ${skillId} 无编排阶段归属（kind=${entry.kind}）`,
          routings: [],
          fields: [],
        },
      });
      return;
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
}

// ============================================================
// GET /api/admin/field-routings/orchestration/:stage
// 返回编排文件原文与解析摘要
// ============================================================
export async function getOrchestration(req: Request, res: Response, next: NextFunction): Promise<void> {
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
}

// ============================================================
// GET /api/admin/field-routings/drift?kind=&stage=
// seed vs DB 漂移报告（managedByCode=true 行参与 diff；admin 改过的行跳过）
// ============================================================
export async function getDrift(req: Request, res: Response): Promise<void> {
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
}

// GET /api/admin/field-routings/changes?stage=&fieldId=&limit=
// 审计日志
// ============================================================
export async function getChanges(req: Request, res: Response): Promise<void> {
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
      res.json({ success: true, data: [] });
      return;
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
}

// ============================================================
// GET /api/admin/field-routings/gate-telemetry
// 代码硬闸 + 可选决策门控目录与运行态遥测快照
// ============================================================
export function getGateTelemetry(_req: Request, res: Response): void {
  res.json({
    success: true,
    data: getGateTelemetryOverview(),
  });
}

// ============================================================
// GET /api/admin/field-routings/stage-pulse?days=7
// 近 N 天每个阶段的真实调用量 / 失败数（编排总览的「活态脉搏」）
//
// 与 gate-telemetry 的 byStage.calls 不是同一件事：后者是**进程内计数**，
// 重启清零、且没有时间窗口，把它当「近 7 天」展示会在重启后突然归零，
// 读者会以为阶段停摆。这里读 agent_call_logs（真实落库记录），
// 口径与总览 Top5 / Skill 目录同源：非虚拟账号 × 本地 7 个自然日桶 × 业务层；
// 阶段名册取 agent-manifest（与拓扑同一份 agentMembers），不再用字段路由 contracts
// （contracts 会漏掉已挂载但未声明路由的 Skill，实测 teaching 少算 87 次）。
// ============================================================
export async function getStagePulse(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const rawDays = Number(req.query?.days)
    // 只允许 1–90：更大的窗口没有运营意义，还会把整表扫出来
    const days = Number.isFinite(rawDays) && rawDays > 0 ? Math.min(90, Math.floor(rawDays)) : 7
    /* 阶段 → agentId 统一取 agent-manifest 的 agentMembers（与 /admin/agents/topology、
       /admin/prompts/ops/skill-catalog 同源）：contracts 是字段路由声明，不等于真实挂载名册。 */
    const stageAgentIds = buildStagePulseAgentIds()
    const pulse = await loadStagePulse(stageAgentIds, days)
    res.json({ success: true, data: { days, stages: pulse } })
  } catch (err) {
    logger.error('[field-routings] stage-pulse 聚合失败', err as Error)
    next(new AppError('阶段运行脉搏读取失败', { status: 500, expose: true }))
  }
}

// ============================================================
// GET /api/admin/field-routings/judge-telemetry?days=7
// 近 N 天基础设施决策模型（judge_call_logs）调用量 / 成功率 / 延迟聚合
// ============================================================
export async function getJudgeTelemetry(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const rawDays = Number(req.query?.days);
    const days = Number.isFinite(rawDays) && rawDays > 0 ? Math.min(90, Math.floor(rawDays)) : 7;
    const data = await summarizeJudgeCallLogs(days);
    res.json({ success: true, data });
  } catch (err) {
    logger.error('[field-routings] judge-telemetry 聚合失败', err as Error);
    next(new AppError('决策模型观测数据读取失败', { status: 500, expose: true }));
  }
}
