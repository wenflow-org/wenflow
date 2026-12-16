/**
 * Prompt Lab API Routes（HTTP 壳）
 * 提供蓝图编译、Compiler Skill 等功能。
 *
 * 2026-10-24 架构优化批 1 拆分：业务实现迁至 src/services/prompt-lab/——
 * - manifest.ts            prompts/manifests 读写与 sanitize
 * - publish-flow.ts        发布互斥/版本号段/含义冻结入口/备份目录
 * - skill-field-{shared,add,edit,delete}.ts   字段原子编辑引擎（加/改/删）
 * - ../routes/prompt-lab-variants.ts          A/B 变体子路由（本文件末尾挂载）
 *
 * 2026-12-16 P2 #8 路由减薄：handler 实现迁至同目录模块，本文件只保留路由注册与校验挂载：
 * - prompt-lab.schemas.ts          请求体 Zod schema
 * - prompt-lab.helpers.ts          错误收口/参数校验
 * - prompt-lab.core.handlers.ts    manifest/编译预览/核心文件读写/版本/血缘/示例
 * - prompt-lab.publish.handlers.ts 发布与回滚
 * - prompt-lab.field.handlers.ts   字段原子增/改/删
 */

import { Router } from 'express';
import { validateBody } from '../core/validation';
import { rejectPromptLabFileMutation } from '../middleware/prompt-file-truth.middleware';
import promptLabVariantsRouter from './prompt-lab-variants';
import {
  promptLabManifestBodySchema,
  promptLabCompileCoreBodySchema,
  promptLabPublishCoreBodySchema,
  promptLabCoreSaveBodySchema,
  promptLabFieldAddBodySchema,
  promptLabFieldEditBodySchema,
  promptLabRollbackBodySchema,
} from './prompt-lab.schemas';
import {
  getManifest,
  putManifest,
  getCompileSpec,
  compileCore,
  listCoreFiles,
  getCore,
  saveCore,
  listCoreVersions,
  getCoreLineage,
  listExamples,
} from './prompt-lab.core.handlers';
import { publishCore, rollbackCore } from './prompt-lab.publish.handlers';
import { addField, editField, deleteField } from './prompt-lab.field.handlers';

const router = Router();
router.use(rejectPromptLabFileMutation);

/**
 * GET /api/prompt-lab/manifest/:skillId
 * 获取 Prompt Lab manifest
 */
router.get('/manifest/:skillId', getManifest);

/**
 * PUT /api/prompt-lab/manifest/:skillId
 * 保存 Prompt Lab manifest
 */
router.put('/manifest/:skillId', validateBody(promptLabManifestBodySchema), putManifest);

/**
 * GET /api/prompt-lab/compile-spec
 * 获取编译约定文档（v4 五块约定，由平台常量生成）
 */
router.get('/compile-spec', getCompileSpec);

/**
 * POST /api/prompt-lab/compile-core
 * v4：核心文件（prompts/core/<skillId>.yaml）确定性编译预览（dry run，不写文件/DB）
 */
router.post('/compile-core', validateBody(promptLabCompileCoreBodySchema), compileCore);

/**
 * POST /api/prompt-lab/publish-core
 * v4：核心文件 → 确定性编译 → 守门检查 → 发布
 */
router.post('/publish-core', validateBody(promptLabPublishCoreBodySchema), publishCore);

/**
 * GET /api/prompt-lab/core-list
 * v4 工作台：核心文件清单（含与现行 prompt 的哈希对账状态）
 */
router.get('/core-list', listCoreFiles);

/**
 * GET /api/prompt-lab/core/:skillId
 * v4 工作台：读取核心文件原文与解析结果
 */
router.get('/core/:skillId', getCore);

/**
 * PUT /api/prompt-lab/core/:skillId
 * v4 工作台：保存核心文件（raw / form 双模式）
 */
router.put('/core/:skillId', validateBody(promptLabCoreSaveBodySchema), saveCore);

/**
 * POST /api/admin/prompt-lab/core/:skillId/field
 * 原子加字段（M1）
 */
router.post('/core/:skillId/field', validateBody(promptLabFieldAddBodySchema), addField);

/**
 * PATCH /api/admin/prompt-lab/core/:skillId/field/:name
 * 原子改字段
 */
router.patch('/core/:skillId/field/:name', validateBody(promptLabFieldEditBodySchema), editField);

/**
 * DELETE /api/admin/prompt-lab/core/:skillId/field/:name
 * 原子删字段
 */
router.delete('/core/:skillId/field/:name', deleteField);

/**
 * GET /api/prompt-lab/core/:skillId/versions
 * v4 工作台：发布版本历史
 */
router.get('/core/:skillId/versions', listCoreVersions);

/**
 * POST /api/prompt-lab/core/:skillId/rollback
 * v4 工作台：回滚到历史版本
 */
router.post('/core/:skillId/rollback', validateBody(promptLabRollbackBodySchema), rollbackCore);

/**
 * GET /api/prompt-lab/core/:skillId/lineage
 * v4 工作台：字段血缘
 */
router.get('/core/:skillId/lineage', getCoreLineage);

// A/B 实验变体簇（/variants/...）：见 prompt-lab-variants.ts
router.use(promptLabVariantsRouter);

/**
 * GET /api/prompt-lab/examples
 * 获取示例配置列表
 */
router.get('/examples', listExamples);

export default router;
