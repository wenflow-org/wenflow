/**
 * Field Routings 路由层共享序列化/投影/文件定位助手
 * （P2 #8 路由减薄：从 admin/field-routings.ts 拆出）。
 * 不注册路由；不感知 HTTP。
 */
import * as fs from 'fs';
import * as path from 'path';
import {
  listFieldDefinitionsByStage,
  listAgentContractsByStage,
  listRoutingsByAgentsAndFields,
} from '../../services/field-routing/admin-field-routings.repo';
import { ORCHESTRATION_DIR, type OrchestrationStage } from '../../services/field-routing/orchestration-file';
import { loadCoreFile } from '../../services/prompt-lab/core-file-loader';
import type { CoreFieldsSyncSkillReport } from '../../services/prompt-manifest/check-core-fields-sync';

export type FieldDefinitionRow = Awaited<ReturnType<typeof listFieldDefinitionsByStage>>[number];
export type RoutingRow = Awaited<ReturnType<typeof listRoutingsByAgentsAndFields>>[number];
export type ContractRow = Awaited<ReturnType<typeof listAgentContractsByStage>>[number];
export type LockState = { systemLocked?: boolean | null; structureLocked?: boolean | null };

export function locksOf(field: { systemLocked?: boolean; structureLocked?: boolean }) {
  const systemLocked = Boolean(field?.systemLocked);
  const structureLocked = systemLocked || Boolean(field?.structureLocked);
  return {
    systemLocked,
    structureLocked,
    level: systemLocked ? 'system-locked' : structureLocked ? 'structure-locked' : 'fully-editable',
  } as const;
}

export function projectSkillSync(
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

export function parseJson<T = unknown>(value: string | null | undefined): T | null {
  if (!value) return null;
  try {
    return JSON.parse(value) as T;
  } catch {
    return null;
  }
}

export function lockSummary(field: LockState | null | undefined, routing: LockState | null | undefined) {
  const systemLocked = Boolean(field?.systemLocked) || Boolean(routing?.systemLocked);
  const structureLocked = systemLocked || Boolean(field?.structureLocked) || Boolean(routing?.structureLocked);
  let level: 'system-locked' | 'structure-locked' | 'fully-editable' = 'fully-editable';
  if (systemLocked) level = 'system-locked';
  else if (structureLocked) level = 'structure-locked';
  return { systemLocked, structureLocked, level };
}

export function serializeField(row: FieldDefinitionRow) {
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

export function serializeRouting(row: RoutingRow) {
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

export function serializeContract(row: ContractRow) {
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

/** 解析 URL 中的 stage 并定位编排文件；非法/不存在返回 null（防路径穿越） */
export function resolveOrchestrationFile(stage: string): string | null {
  if (!stage || !/^[\w.-]+$/.test(stage)) return null;
  const yamlPath = path.join(ORCHESTRATION_DIR, `${stage}.yaml`);
  if (fs.existsSync(yamlPath)) return yamlPath;
  const ymlPath = path.join(ORCHESTRATION_DIR, `${stage}.yml`);
  if (fs.existsSync(ymlPath)) return ymlPath;
  return null;
}

/** 文件系统只读 / 权限不足：Docker 未挂载可写卷时最常见的写失败原因 */
export function isReadOnlyFsError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === 'EROFS' || code === 'EACCES' || code === 'EPERM';
}

/** 编排文件写前守卫：可写返回 null，否则返回可直接展示给运营的中文原因。
 *  2026-11-29：官方 Docker 只持久化 /app/data，prompts/orchestration 常是只读镜像层；
 *  此前保存只在 500 里抛 EACCES，前端只能看到英文系统错误。 */
export async function orchestrationWriteBlockReason(filePath: string, stage: string): Promise<string | null> {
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
