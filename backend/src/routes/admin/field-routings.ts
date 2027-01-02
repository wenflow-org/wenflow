/**
 * Admin Field Routings API Routes（HTTP 壳）
 *
 * 2026-12-16 P2 #8 路由减薄：handler 实现迁至同目录模块，本文件只保留路由注册与校验挂载：
 * - field-routings.schemas.ts        请求体 Zod schema
 * - field-routings.helpers.ts        序列化/投影/编排文件定位与可写守卫
 * - field-routings.read.handlers.ts  查询/投影类 handler
 * - field-routings.write.handlers.ts 行级编辑与编排文件写入类 handler
 */
import { Router } from 'express';
import { validateBody } from '../../core/validation';
import {
  fieldRoutingPatchBodySchema,
  orchestrationSaveBodySchema,
  orchestrationPruneBodySchema,
} from './field-routings.schemas';
import {
  getLineage,
  getRoleMeta,
  listStages,
  getStage,
  getSkillBatch,
  getSkill,
  getOrchestration,
  getDrift,
  getChanges,
  getGateTelemetry,
  getJudgeTelemetry,
  getStagePulse,
} from './field-routings.read.handlers';
import {
  patchRouting,
  putOrchestration,
  syncOrchestration,
  pruneOrchestration,
} from './field-routings.write.handlers';

const router = Router();

// ============================================================
// GET /api/admin/field-routings/lineage
// 返回全量字段血缘（prompts/field-lineage.yaml ∪ 全仓 core inputs 声明推导）
// ============================================================
router.get('/lineage', getLineage);

// ============================================================
// GET /api/admin/field-routings/role-meta
// promptRole 词表（与 /stages/:stage 顶层 promptRoleMeta 同源）。
// ============================================================
router.get('/role-meta', getRoleMeta);

// ============================================================
// GET /api/admin/field-routings/stages
// 返回支持的 stage 清单 + 元信息（派生自 prompts/orchestration/*.yaml）
// ============================================================
router.get('/stages', listStages);

// ============================================================
// GET /api/admin/field-routings/stages/:stage
// 返回某阶段的「字段路由中心」全量数据
// ============================================================
router.get('/stages/:stage', getStage);

// ============================================================
// GET /api/admin/field-routings/skill-batch?stage=X
// 阶段级批量 skill 字段路由 + core 状态投影（须注册在 /skill/:skillId 之前）
// ============================================================
router.get('/skill-batch', getSkillBatch);

// ============================================================
// GET /api/admin/field-routings/skill/:skillId
// skill 维度字段路由读取（M1 统一编辑）
// ============================================================
router.get('/skill/:skillId', getSkill);

// ============================================================
// PATCH /api/admin/field-routings/routings/:agentId/:fieldId
// 行级 PATCH：只允许编辑路由行属性，改动回写编排文件 + 同步 DB + 审计
// ============================================================
router.patch('/routings/:agentId/:fieldId', validateBody(fieldRoutingPatchBodySchema), patchRouting);

// ============================================================
// GET /api/admin/field-routings/orchestration/:stage
// 返回编排文件原文与解析摘要
// ============================================================
router.get('/orchestration/:stage', getOrchestration);

// ============================================================
// PUT /api/admin/field-routings/orchestration/:stage
// 保存完整编排文件 YAML：内存校验 → 备份 → 写盘 → ensure 同步 → 清缓存
// ============================================================
router.put('/orchestration/:stage', validateBody(orchestrationSaveBodySchema), putOrchestration);

// ============================================================
// POST /api/admin/field-routings/orchestration/:stage/sync
// 全量对账（文件为准，立即生效）
// ============================================================
router.post('/orchestration/:stage/sync', syncOrchestration);

// ============================================================
// POST /api/admin/field-routings/orchestration/:stage/prune
// 清理孤儿行：默认 dry-run，dryRun=false 才执行删除
// ============================================================
router.post('/orchestration/:stage/prune', validateBody(orchestrationPruneBodySchema), pruneOrchestration);

// ============================================================
// GET /api/admin/field-routings/drift?kind=&stage=
// seed vs DB 漂移报告（managedByCode=true 行参与 diff；admin 改过的行跳过）
// ============================================================
router.get('/drift', getDrift);

// GET /api/admin/field-routings/changes?stage=&fieldId=&limit=
// 审计日志
// ============================================================
router.get('/changes', getChanges);

// ============================================================
// GET /api/admin/field-routings/gate-telemetry
// 代码硬闸 + 可选决策门控目录与运行态遥测快照
// ============================================================
router.get('/gate-telemetry', getGateTelemetry);

// ============================================================
// GET /api/admin/field-routings/judge-telemetry?days=7
// 近 N 天基础设施决策模型调用量 / 成功率 / 延迟聚合
// ============================================================
router.get('/judge-telemetry', getJudgeTelemetry);

// ============================================================
// GET /api/admin/field-routings/stage-pulse?days=7
// 近 N 天每个阶段的真实调用量 / 失败数
// ============================================================
router.get('/stage-pulse', getStagePulse);

export default router;
