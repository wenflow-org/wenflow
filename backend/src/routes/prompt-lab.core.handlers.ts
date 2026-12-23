/**
 * Prompt Lab 核心文件/清单只读与保存类 handler（P2 #8 路由减薄：从 prompt-lab.ts 拆出）。
 * 本模块只承载 handler 实现；路由注册与 validateBody 挂载仍在 prompt-lab.ts。
 */
import type { NextFunction, Request, Response } from 'express';
import fs from 'fs/promises';
import path from 'path';
import { AppError, BadRequestError, isAppError, NotFoundError } from '../core/app-error';
import {
  compileCoreFile,
  checkFiveBlockStructure,
  checkFieldFreeze,
  buildV4CompileSpecText,
} from '../services/prompt-lab/core-compiler';
import { loadCoreFile, scanCoreFiles, computeCoreHash, parseCoreFile, CORE_FILES_DIR } from '../services/prompt-lab/core-file-loader';
import { normalizeCoreFormInput, serializeCoreFile, extractHeaderComment, coreFileSemanticallyEqual } from '../services/prompt-lab/core-yaml-writer';
import { writeTextPreservingEol } from '../utils/write-text-preserving-eol';
import { getFieldLineageWithDeclarations, classifyCoreEdit } from '../services/prompt-lab/field-lineage';
import { decideSemanticGate } from '../services/prompt-lab/semantic-freeze-judge';
import { resolveCoreSnapshot } from '../services/prompt-lab/core-version-snapshot';
import { checkInputHandoffs } from '../services/prompt-lab/input-handoff-check';
import {
  findActivePromptMetadata,
  listCoreVersionHistory,
  listActivePromptRows,
} from '../services/prompt-lab/prompt-lab-versions.repo';
import { loadManifest, writeManifest } from '../services/prompt-lab/manifest';
import { BACKUPS_DIR, nextCoreVersion, runSemanticGate } from '../services/prompt-lab/publish-flow';
import { requireValidSkillId } from './prompt-lab.helpers';

export async function getManifest(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const skillId = requireValidSkillId(req.params.skillId);
    const { exists, manifest } = await loadManifest(skillId, '');
    res.json({ success: true, exists, data: manifest });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    next(new AppError('读取 manifest 失败', { status: 500, details: (error as Error).message, expose: true }));
  }
}

export async function putManifest(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const skillId = requireValidSkillId(req.params.skillId);
    const incoming = req.body?.manifest ?? req.body ?? {};

    const { manifest: currentManifest } = await loadManifest(skillId, '');
    const nextManifest = {
      ...currentManifest,
      ...incoming,
      publish: {
        ...currentManifest.publish,
        ...(incoming.publish || {})
      },
      // runtimeDefaults 已废弃（P0-1）：不再合并/写入；参数唯一写源 = core.yaml params
      runtimeContract: {
        ...currentManifest.runtimeContract,
        ...(incoming.runtimeContract || {}),
        businessState: {
          ...currentManifest.runtimeContract.businessState,
          ...(incoming.runtimeContract?.businessState || {})
        },
        contextUpdate: {
          ...currentManifest.runtimeContract.contextUpdate,
          ...(incoming.runtimeContract?.contextUpdate || {})
        }
      },
      promptContract: {
        ...currentManifest.promptContract,
        ...(incoming.promptContract || {}),
        input: {
          ...currentManifest.promptContract.input,
          ...(incoming.promptContract?.input || {})
        },
        output: {
          ...currentManifest.promptContract.output,
          ...(incoming.promptContract?.output || {})
        },
        context: {
          ...currentManifest.promptContract.context,
          ...(incoming.promptContract?.context || {})
        }
      },
      ownership: {
        ...currentManifest.ownership,
        ...(incoming.ownership || {})
      },
      acceptableAgentIds: incoming.acceptableAgentIds ?? currentManifest.acceptableAgentIds,
      tags: incoming.tags ?? currentManifest.tags,
      notes: incoming.notes ?? currentManifest.notes
    };

    const savedManifest = await writeManifest(skillId, nextManifest, '');
    res.json({ success: true, data: savedManifest });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    next(new AppError('保存 manifest 失败', { status: 500, details: (error as Error).message, expose: true }));
  }
}

export async function getCompileSpec(_req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    res.json({ success: true, data: buildV4CompileSpecText() });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    next(new AppError('读取失败', { status: 500, details: (error as Error).message, expose: true }));
  }
}

/**
 * POST /api/prompt-lab/compile-core
 * v4：核心文件（prompts/core/<skillId>.yaml）确定性编译预览（dry run，不写文件/DB）
 * 守门：结构合法 + 字段冻结 + 含义冻结（semanticJudge:false 可跳过第三查）
 */
export async function compileCore(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const skillId = requireValidSkillId(req.body?.skillId);
    const loaded = loadCoreFile(skillId);
    if (!loaded) {
      throw new NotFoundError(`核心文件不存在: prompts/core/${skillId}.yaml`);
    }
    if (!loaded.core) {
      throw new AppError('核心文件 schema 不合法', {
        status: 400,
        details: { diagnostics: loaded.diagnostics },
      });
    }

    const coreVersion = await nextCoreVersion(`skill:${skillId}`);
    const compiled = compileCoreFile(loaded.core, { coreVersion });
    const gates: Record<string, unknown> = {
      structure: checkFiveBlockStructure(compiled.prompt),
      fieldFreeze: checkFieldFreeze(loaded.core, compiled.prompt),
      // inputs 声明 ↔ handoff 对账（advisory，不影响 gatePassed）
      inputHandoff: await checkInputHandoffs(loaded.core)
    };
    const semantic = await runSemanticGate(skillId, compiled.prompt, req.body?.semanticJudge === false);
    if (semantic) {
      gates.semantic = semantic;
      gates.semanticDecision = decideSemanticGate(semantic, { confirmUncertain: req.body?.confirmUncertain === true });
    }

    res.json({
      success: true,
      skillId,
      compiler: 'core-deterministic-v4',
      prompt: compiled.prompt,
      coreHash: compiled.coreHash,
      coreVersion: compiled.coreVersion,
      gates,
      gatePassed:
        (gates.structure as unknown[]).length === 0 &&
        (gates.fieldFreeze as unknown[]).length === 0 &&
        (!semantic || decideSemanticGate(semantic, { confirmUncertain: req.body?.confirmUncertain === true }) === 'pass')
    });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    console.error('Core compile error:', error);
    next(new AppError('编译失败', { status: 500, details: (error as Error).message, expose: true }));
  }
}

/**
 * GET /api/prompt-lab/core-list
 * v4 工作台：核心文件清单（含与现行 prompt 的哈希对账状态）
 */
export async function listCoreFiles(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const scan = scanCoreFiles();
    const items = await Promise.all(scan.files.map(async (core) => {
      const coreHash = computeCoreHash(core);
      // 2026-12-01：发布状态改读 DB 基线行（产物层已删除）；variant 行不参与基线对账
      const activeRows = await listActivePromptRows(`skill:${core.skillId}`);
      const publishedHash = activeRows.find((row) => row.variant === null)?.coreHash ?? null;
      return {
        skillId: core.skillId,
        fields: core.fields.length,
        channels: core.channels,
        stateAdvance: core.stateAdvance,
        deltaOutput: core.deltaOutput,
        outputMedia: core.outputMedia,
        coreHash,
        publishedHash,
        status: publishedHash === null ? 'no-prompt' : (publishedHash === coreHash ? 'synced' : 'pending-compile'),
      };
    }));
    res.json({ success: true, items, diagnostics: scan.diagnostics });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    next(new AppError('读取核心文件清单失败', { status: 500, details: (error as Error).message, expose: true }));
  }
}

/**
 * GET /api/prompt-lab/core/:skillId
 * v4 工作台：读取核心文件原文与解析结果
 */
export async function getCore(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const skillId = requireValidSkillId(req.params.skillId);
    const filePath = path.join(CORE_FILES_DIR, `${skillId}.yaml`);
    let raw: string;
    try {
      raw = await fs.readFile(filePath, 'utf-8');
    } catch {
      throw new NotFoundError(`核心文件不存在: prompts/core/${skillId}.yaml`);
    }
    const loaded = loadCoreFile(skillId);
    let compiledBody: string | null = null;
    if (loaded?.core) {
      try {
        compiledBody = compileCoreFile(loaded.core).body;
      } catch {
        compiledBody = null;
      }
    }
    res.json({
      success: true,
      skillId,
      raw,
      core: loaded?.core ?? null,
      compiledBody,
      diagnostics: loaded?.diagnostics ?? [],
      coreHash: loaded?.core ? computeCoreHash(loaded.core) : null,
    });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    next(new AppError('读取核心文件失败', { status: 500, details: (error as Error).message, expose: true }));
  }
}

/**
 * PUT /api/prompt-lab/core/:skillId
 * v4 工作台：保存核心文件（schema 校验 + 编辑分级 + 备份）
 * 两种模式：
 * - 默认（raw）：{ content } 直接提交 YAML 文本
 * - 表单（form）：{ mode: 'form', core } 提交结构化 JSON，服务端确定性序列化为 YAML，
 *   与 raw 模式共用同一条 parseCoreFile 校验/分级/备份路径
 */
export async function saveCore(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const skillId = requireValidSkillId(req.params.skillId);
    const { content, mode, core: formCore } = req.body || {};
    const filePath = path.join(CORE_FILES_DIR, `${skillId}.yaml`);

    let yamlText: string;
    if (mode === 'form') {
      const normalized = normalizeCoreFormInput(formCore, skillId);
      if (!normalized.ok) {
        throw new AppError('表单数据无法矫正为核心文件形状', {
          status: 400,
          details: { diagnostics: normalized.diagnostics },
        });
      }
      // 保留原文件头部注释块（M1 基准血缘等人工信息）
      const existingRaw = await fs.readFile(filePath, 'utf-8').catch(() => '');
      const existingCore = existingRaw ? parseCoreFile(filePath, existingRaw).core : null;
      // #9：表单「无编辑保存」守卫——载荷与磁盘现有 core 语义等价时直接沿用原文本，
      // 避免确定性序列化器把原文键序 / 引号 / 块标量风格整体改写（无编辑也产生纯格式 diff）。
      yamlText = existingCore && coreFileSemanticallyEqual(existingCore, normalized.core)
        ? existingRaw
        : serializeCoreFile(normalized.core, extractHeaderComment(existingRaw));
    } else {
      if (typeof content !== 'string' || !content.trim()) {
        throw new BadRequestError('缺少 content（核心文件 YAML 文本）');
      }
      yamlText = content;
    }

    const parsed = parseCoreFile(filePath, yamlText);
    if (!parsed.core) {
      throw new AppError('核心文件 schema 不合法', {
        status: 400,
        details: { diagnostics: parsed.diagnostics },
      });
    }

    const agentId = `skill:${skillId}`;
    const active = await findActivePromptMetadata(agentId);
    let classification: ReturnType<typeof classifyCoreEdit> = {
      level: 'safe',
      messages: ['首次创建核心文件'],
    };
    if (active) {
      const activeSnapshot = resolveCoreSnapshot(active.metadata, skillId);
      if (!activeSnapshot.core) {
        throw new AppError(activeSnapshot.error ?? '核心文件快照不可用', {
          status: 409,
          code: 'ACTIVE_CORE_SNAPSHOT_REQUIRED',
        });
      }
      classification = classifyCoreEdit(activeSnapshot.core, parsed.core);
    }

    // 先对账再写盘：inputs 声明 ↔ handoff 路由表（advisory；基于待保存内容而非旧文件）
    const inputWarnings = await checkInputHandoffs(parsed.core);

    // 备份后写入
    try {
      const backupsDir = path.join(BACKUPS_DIR, skillId, 'core');
      await fs.mkdir(backupsDir, { recursive: true });
      const ts = new Date().toISOString().replace(/[:.]/g, '-');
      await fs.copyFile(filePath, path.join(backupsDir, `${ts}.yaml`));
    } catch {
      // 首次创建无备份可不做
    }
    await writeTextPreservingEol(filePath, yamlText);

    res.json({
      success: true,
      skillId,
      coreHash: computeCoreHash(parsed.core),
      classification,
      // inputs 声明 ↔ handoff 对账（advisory 告警，写盘前计算）
      inputWarnings,
      status: 'pending-compile',
    });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    next(new AppError('保存核心文件失败', { status: 500, details: (error as Error).message, expose: true }));
  }
}

/**
 * GET /api/prompt-lab/core/:skillId/versions
 * v4 工作台：发布版本历史
 */
export async function listCoreVersions(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const skillId = requireValidSkillId(req.params.skillId);
    const rows = await listCoreVersionHistory(`skill:${skillId}`);
    const versions = rows.map((row) => ({
      ...row,
      // 旧版本没有 coreSnapshot 时只可审计，不能安全回滚到 core SSOT。
      rollbackable: Boolean(resolveCoreSnapshot(row.metadata, skillId).core),
      metadata: undefined,
    }));
    res.json({ success: true, skillId, versions });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    next(new AppError('读取版本历史失败', { status: 500, details: (error as Error).message, expose: true }));
  }
}

/**
 * GET /api/prompt-lab/core/:skillId/lineage
 * v4 工作台：字段血缘（静态注册表 ∪ 全仓 core inputs 声明推导）
 */
export async function getCoreLineage(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const skillId = requireValidSkillId(req.params.skillId);
    res.json({ success: true, skillId, lineage: getFieldLineageWithDeclarations(skillId) });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    next(new AppError('读取字段血缘失败', { status: 500, details: (error as Error).message, expose: true }));
  }
}

/**
 * GET /api/prompt-lab/examples
 * 获取示例配置列表
 */
export async function listExamples(_req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    // 内置示例（历史 compiler-skill/examples 目录引用已随 v4 退役移除）
    const builtInExamples = [
      {
        id: 'simple-qa',
        name: '简单问答助手',
        archetype: 'conversational',
        description: '最简单的问答 Skill'
      },
      {
        id: 'content-generator',
        name: '内容生成器',
        archetype: 'generator',
        description: '生成结构化内容'
      },
      {
        id: 'goal-conversation',
        name: '目标对话',
        archetype: 'conversational',
        description: '学习目标澄清助手'
      }
    ];

    res.json({
      success: true,
      examples: builtInExamples
    });

  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    console.error('Get examples error:', error);
    next(new AppError('获取示例失败', { status: 500, details: (error as Error).message, expose: true }));
  }
}
