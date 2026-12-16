/**
 * Prompt Lab 发布与回滚 handler（P2 #8 路由减薄：从 prompt-lab.ts 拆出）。
 * 本模块只承载 handler 实现；路由注册与 validateBody 挂载仍在 prompt-lab.ts。
 */
import type { NextFunction, Request, Response } from 'express';
import fs from 'fs/promises';
import path from 'path';
import { randomUUID as uuidv4 } from 'crypto';
import { AppError, BadRequestError, ConflictError, isAppError, NotFoundError } from '../core/app-error';
import { logger } from '../utils/logger';
import { withSystemTransaction } from '../utils/with-transaction';
import { getAPIGateway } from '../gateway/api-gateway';
import { agentConfigService } from '../services/agents/agent-config.service';
import {
  compileCoreFile,
  checkFiveBlockStructure,
  checkFieldFreeze,
} from '../services/prompt-lab/core-compiler';
import { loadCoreFile, CORE_FILES_DIR, writeCoreVersionToCoreFile } from '../services/prompt-lab/core-file-loader';
import { writeTextPreservingEol } from '../utils/write-text-preserving-eol';
import { classifyCoreEdit } from '../services/prompt-lab/field-lineage';
import { decideSemanticGate } from '../services/prompt-lab/semantic-freeze-judge';
import { buildV4CorePromptMetadata } from '../services/prompt-lab/core-prompt-metadata';
import { normalizeDeveloperApproval, resolveCoreSnapshot } from '../services/prompt-lab/core-version-snapshot';
import { checkInputHandoffs } from '../services/prompt-lab/input-handoff-check';
import { setAuditAction, setAuditBefore, setAuditAfter } from '../middleware/audit-context';
import {
  findActivePromptMetadata,
  findPromptVersionRow,
  findActivePromptBrief,
  flipActivePromptToVersionTx,
  listActivePromptRows,
} from '../services/prompt-lab/prompt-lab-versions.repo';
import {
  BACKUPS_DIR,
  VARIANT_KEY_RE,
  nextCoreVersion,
  serializePublish,
  runSemanticGate,
} from '../services/prompt-lab/publish-flow';
import { errorMessageForLog, requireValidSkillId } from './prompt-lab.helpers';

/**
 * POST /api/prompt-lab/publish-core
 * v4：核心文件 → 确定性编译 → 守门检查 → 发布
 * 顺序（H1 原子性）：① 全部校验（含 manifest/哈希预检）→ ② core.yaml 回写 coreVersion（SSOT 先落）→ ③ 同一事务内 DB create + 旧 ACTIVE 归档
 * 说明：v4 产物为确定性渲染，不经 compilePrompt LLM 改写；不回写 skill_model_configs（路由配置不动）
 * 2026-12-01：产物层删除后不再写 md；② 失败即整体阻断，避免 DB 版本号领先 SSOT。
 */
export async function publishCore(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const skillId = requireValidSkillId(req.body?.skillId);
    const agentId = `skill:${skillId}`;
    // H2：同 skill 的发布按 agentId 串行化（进程内互斥），
    // 防止并发发布算出相同 coreVersion/version 撞 @@unique([agentId, version]) 返回 500。
    await serializePublish(agentId, async () => {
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
      const core = loaded.core;

      // 【A/B 2026-10-01】asVariant：把本次 core.yaml 的**新内容**直接发布为实验臂
      //（不替换基线、不写 skill.md——基线与文件保持 SSOT 一致；晋级经 /variants/:id/promote 写回）。
      const asVariantRaw = req.body?.asVariant;
      const asVariant = asVariantRaw && typeof asVariantRaw === 'object'
        ? { variant: String(asVariantRaw.variant || '').trim(), weight: Number(asVariantRaw.weight) }
        : null;
      if (asVariant) {
        if (!VARIANT_KEY_RE.test(asVariant.variant)) {
          throw new BadRequestError('asVariant.variant 需为 1-8 位字母/数字/_-');
        }
        if (!Number.isInteger(asVariant.weight) || asVariant.weight < 1 || asVariant.weight > 99) {
          throw new BadRequestError('asVariant.weight 需为 1-99 的整数（百分比）');
        }
      }

      const coreVersion = await nextCoreVersion(agentId);
      const compiled = compileCoreFile(core, { coreVersion });
      const gates: Record<string, unknown> = {
        structure: checkFiveBlockStructure(compiled.prompt),
        fieldFreeze: checkFieldFreeze(core, compiled.prompt),
        // inputs 声明 ↔ handoff 对账（advisory，不参与阻断）
        inputHandoff: await checkInputHandoffs(core)
      };
      const structuralIssues = [
        ...(gates.structure as Array<unknown>),
        ...(gates.fieldFreeze as Array<unknown>)
      ];
      if (structuralIssues.length > 0) {
        throw new AppError('守门检查未通过，已阻断发布', {
          status: 422,
          details: { gates, issues: structuralIssues },
        });
      }

      // 字段结构变更以 ACTIVE 版本的 coreSnapshot 为基准，而不是磁盘当前 core。
      // 这样 staging 后的重复保存也不能把 blocked/restricted 变成安全修改。
      const activeForClassification = await findActivePromptMetadata(agentId);
      let classification: ReturnType<typeof classifyCoreEdit> = {
        level: 'safe',
        messages: ['首次发布核心文件'],
      };
      if (activeForClassification) {
        const activeSnapshot = resolveCoreSnapshot(activeForClassification.metadata, skillId);
        if (!activeSnapshot.core) {
          throw new AppError(activeSnapshot.error ?? '核心文件快照不可用', {
            status: 409,
            code: 'ACTIVE_CORE_SNAPSHOT_REQUIRED',
          });
        }
        classification = classifyCoreEdit(activeSnapshot.core, core);
      }
      const developerApproval = normalizeDeveloperApproval(req.body?.developerApproval);
      if (classification.level !== 'safe' && !developerApproval) {
        throw new AppError(
          classification.level === 'blocked'
            ? '字段删除或类型变更必须先同步消费者，并提供开发确认引用后才能发布'
            : '新增字段必须经开发确认消费者接入后才能发布',
          {
            status: 422,
            code: 'STRUCTURAL_CHANGE_REQUIRES_DEVELOPER_APPROVAL',
            details: { classification },
          },
        );
      }

      // 发布不可绕过含义冻结；结构审批未完成时不消耗 LLM judge 调用。
      const semantic = await runSemanticGate(skillId, compiled.prompt, false);
      let semanticDecision: string | null = null;
      if (semantic) {
        gates.semantic = semantic;
        semanticDecision = decideSemanticGate(semantic, { confirmUncertain: req.body?.confirmUncertain === true });
        gates.semanticDecision = semanticDecision;
        if (semanticDecision === 'block-divergent') {
          throw new AppError('含义冻结未通过：编译产物与核心文件语义不等价，已阻断发布', {
            status: 422,
            details: { gates, issues: semantic.findings },
          });
        }
        if (semanticDecision === 'needs-confirm') {
          throw new AppError(
            '含义冻结判定不确定，需人工确认（确认无误后以 confirmUncertain: true 重新发布）',
            {
              status: 409,
              code: 'SEMANTIC_UNCERTAIN',
              details: { gates, judgement: semantic },
            },
          );
        }
      }

      // H1 ① 全部校验前置：manifest/核心文件哈希预检在写文件、写库之前完成，
      // 失败直接阻断，杜绝"文件已写盘、DB 未写"造成的文件与 DB ACTIVE 永久分叉。
      let metadata: string;
      let metadataWarning: string | null = null;
      try {
        metadata = buildV4CorePromptMetadata({
          skillId,
          coreHash: compiled.coreHash,
          coreVersion: compiled.coreVersion,
          deltaOutput: core.deltaOutput && core.outputMedia === 'json',
          ...(developerApproval ? { developerApprovalReference: developerApproval.reference } : {}),
        });
      } catch (error) {
        throw new AppError(
          '发布前校验未通过（manifest 或核心文件哈希校验失败），未写入任何数据',
          {
            status: 422,
            code: 'PUBLISH_PREFLIGHT_FAILED',
            details: (error as Error).message,
          }
        );
      }
      // manifest 缺失不再抛错（降级为警告）：metadata 携带 manifest-missing 标记
      const metadataInfo = JSON.parse(metadata) as { promptLab?: { runtimeContractSource?: string } };
      if (metadataInfo.promptLab?.runtimeContractSource === 'manifest-missing') {
        metadataWarning = `v4 skill 缺少契约 manifest（prompts/manifests/${skillId}.yaml），metadata 未携带 runtime/prompt 契约`;
        logger.warn(metadataWarning);
      }

      // H1 ② 同一事务内完成 DB create + 旧 ACTIVE 归档：
      // 任一失败整体回滚，DB 内永远只有一个 ACTIVE 版本。
      if (asVariant) {
        const activeRows = await listActivePromptRows(agentId);
        if (activeRows.some((r) => r.variant === asVariant.variant)) {
          throw new ConflictError(`变体 ${asVariant.variant} 已存在（同 agent 变体键唯一）`);
        }
        if (activeRows.filter((r) => r.variant).length >= 4) {
          throw new ConflictError('实验臂上限 4 个（避免分流碎片化）');
        }
      }

      // 2026-12-01：SSOT 回写（core.yaml 的 coreVersion）放在 DB 提交之前。
      // 若反过来（DB 已 ACTIVE、yaml 回写失败），DB 的核心版本号会领先 SSOT，
      // 重启 sync 会因 metadata 版本差再生成一个 system-sync 版本；这里先写文件，
      // 失败则整体阻断、数据库一个字节都不写，保持「文件 = 真源」。
      if (!asVariant && !writeCoreVersionToCoreFile(skillId, compiled.coreVersion)) {
        throw new AppError('coreVersion 回写 core.yaml 失败，已阻断发布（未写入数据库）', {
          status: 500,
          code: 'CORE_YAML_WRITE_FAILED',
          expose: true,
        });
      }

      const { promptId, newVersion } = await withSystemTransaction(async (tx) => {
        const latest = await tx.agent_prompts.findFirst({
          where: { agentId },
          orderBy: { version: 'desc' },
          select: { version: true }
        });
        const nextVersion = (latest?.version ?? 0) + 1;
        const nextPromptId = uuidv4();
        if (asVariant) {
          await tx.agent_prompts.create({
            data: {
              id: nextPromptId,
              agentId,
              name: `${skillId} v${nextVersion} [变体${asVariant.variant}]`,
              systemPrompt: compiled.body,
              status: 'ACTIVE',
              version: nextVersion,
              temperature: core.params.temperature,
              maxTokens: core.params.maxTokens,
              model: null,
              description: core.identity.split('\n')[0].slice(0, 100),
              coreHash: compiled.coreHash,
              coreVersion: compiled.coreVersion,
              metadata,
              publishedAt: new Date(),
              createdBy: 'prompt-lab-core-variant',
              variant: asVariant.variant,
              trafficWeight: asVariant.weight
            }
          });
          return { promptId: nextPromptId, newVersion: nextVersion };
        }
        await tx.agent_prompts.create({
          data: {
            id: nextPromptId,
            agentId,
            name: `${skillId} v${nextVersion}`,
            systemPrompt: compiled.body,
            status: 'ACTIVE',
            version: nextVersion,
            temperature: core.params.temperature,
            maxTokens: core.params.maxTokens,
            model: null,
            description: core.identity.split('\n')[0].slice(0, 100),
            coreHash: compiled.coreHash,
            coreVersion: compiled.coreVersion,
            metadata,
            publishedAt: new Date(),
            createdBy: 'prompt-lab-core'
          }
        });
        // 旧**基线** → ARCHIVED（A/B 变体行不受发布影响，继续作为实验臂服役）
        await tx.agent_prompts.updateMany({
          where: { agentId, status: 'ACTIVE', variant: null, id: { not: nextPromptId } },
          data: { status: 'ARCHIVED' }
        });
        return { promptId: nextPromptId, newVersion: nextVersion };
      });

      // 2026-12-01（第二步）：编译产物层已删除，发布只回写 SSOT —— core.yaml 的 coreVersion。
      // 变体发布不动 SSOT（晋级时才写回）。回写在 DB 事务之前完成（见上）。

      try {
        agentConfigService.clearCachedPrompt(agentId);
        agentConfigService.clearCachedPrompt(skillId);
        getAPIGateway().invalidateCache(undefined, undefined, skillId);
        getAPIGateway().invalidateCache(undefined, agentId);
      } catch (cacheErr) {
        logger.warn('Failed to invalidate prompt/gateway cache:', { error: errorMessageForLog(cacheErr) });
      }

      // 操作审计：发布成功快照版本信息（不含 systemPrompt 全文）
      setAuditAction(res, 'prompt-lab-publish-core', { targetType: 'skill', targetId: skillId });
      setAuditAfter(res, {
        agentId,
        promptId,
        version: newVersion,
        coreHash: compiled.coreHash,
        coreVersion: compiled.coreVersion,
      });

      res.json({
        success: true,
        version: newVersion,
        agentId,
        promptId,
        coreHash: compiled.coreHash,
        coreVersion: compiled.coreVersion,
        gates,
        classification,
        ...(developerApproval ? { developerApproval } : {}),
        ...(metadataWarning ? { metadataWarning } : {}),
      });
    });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    console.error('Core publish error:', error);
    next(new AppError('发布失败', { status: 500, details: (error as Error).message, expose: true }));
  }
}

/**
 * POST /api/prompt-lab/core/:skillId/rollback
 * v4 工作台：回滚到历史版本（文件回写 + ACTIVE 翻转 + 缓存清理）
 */
export async function rollbackCore(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const skillId = requireValidSkillId(req.params.skillId);
    const version = Number(req.body?.version);
    if (!Number.isInteger(version) || version < 1) {
      throw new BadRequestError('缺少有效 version');
    }
    const agentId = `skill:${skillId}`;
    const target = await findPromptVersionRow(agentId, version);
    if (!target) {
      throw new NotFoundError(`版本不存在: ${agentId} v${version}`);
    }

    const snapshot = resolveCoreSnapshot(target.metadata, skillId);
    if (!snapshot.core || !snapshot.raw) {
      throw new AppError(snapshot.error ?? '历史版本快照不可用', {
        status: 409,
        code: 'HISTORICAL_CORE_SNAPSHOT_REQUIRED',
      });
    }
    // 上面的守卫已确认 raw 非空；收窄在下方回调里会失效，先落到局部常量
    const snapshotRaw = snapshot.raw;
    const compiled = compileCoreFile(snapshot.core, { coreVersion: target.coreVersion ?? 1 });
    if (target.coreHash && target.coreHash !== compiled.coreHash) {
      throw new AppError('历史版本 coreHash 与 coreSnapshot 不一致，拒绝回滚', {
        status: 409,
        code: 'HISTORICAL_CORE_HASH_MISMATCH',
      });
    }
    if (target.systemPrompt.trim() !== compiled.body.trim()) {
      throw new AppError('历史版本 Prompt 不可由 coreSnapshot 确定性重建，拒绝回滚', {
        status: 409,
        code: 'HISTORICAL_PROMPT_MISMATCH',
      });
    }

    await serializePublish(agentId, async () => {
      // 操作审计：回滚前快照当前 ACTIVE 版本（旧版本），回滚后快照目标版本（新版本）
      const activeBefore = await findActivePromptBrief(agentId);
      setAuditAction(res, 'prompt-lab-rollback', { targetType: 'skill', targetId: skillId });
      setAuditBefore(res, activeBefore ?? null);

      // 1) SSOT 回写：恢复 core.yaml（快照原文），并把版本号对齐到目标版本；产物层已删除，不再重建 skill.md。
      const corePath = path.join(CORE_FILES_DIR, `${skillId}.yaml`);
      let coreBackupPath: string | null = null;
      try {
        const backupsDir = path.join(BACKUPS_DIR, skillId);
        await fs.mkdir(backupsDir, { recursive: true });
        const ts = new Date().toISOString().replace(/[:.]/g, '-');
        coreBackupPath = path.join(backupsDir, `core-${ts}.yaml`);
        await fs.copyFile(corePath, coreBackupPath);
      } catch { /* 备份失败不阻塞（DB 翻转失败时无法回补文件，仅记告警） */ }
      // #11：回滚沿用既有文件 EOL，避免写回 LF 造成「git diff 空、git status M」的行尾噪音
      await writeTextPreservingEol(corePath, snapshotRaw);
      if (typeof target.coreVersion === 'number') {
        writeCoreVersionToCoreFile(skillId, target.coreVersion);
      }

      // 2) ACTIVE 翻转（同事务：归档旧基线 + 激活目标，避免留下「无 ACTIVE」半状态）
      // 文件已先写回；若 DB 翻转失败，必须把文件恢复成回滚前内容，否则重启 sync
      // 会把这次「半回滚」当成新真源悄悄生效（文件与 DB 分叉）。
      try {
        await withSystemTransaction(async (tx) => {
          await flipActivePromptToVersionTx(tx, agentId, target.id);
        });
      } catch (error) {
        if (coreBackupPath) {
          try {
            await fs.copyFile(coreBackupPath, corePath);
          } catch (restoreError) {
            logger.error('[prompt-lab] 回滚 DB 翻转失败，且 core.yaml 恢复失败——文件与 DB 已分叉', {
              skillId,
              coreBackupPath,
              error: (restoreError as Error).message,
            });
          }
        } else {
          logger.error('[prompt-lab] 回滚 DB 翻转失败，且没有可用的 core.yaml 备份——文件与 DB 已分叉', { skillId });
        }
        throw error;
      }

      // 3) 缓存清理
      try {
        agentConfigService.clearCachedPrompt(agentId);
        agentConfigService.clearCachedPrompt(skillId);
        getAPIGateway().invalidateCache(undefined, undefined, skillId);
        getAPIGateway().invalidateCache(undefined, agentId);
      } catch (cacheErr) {
        logger.warn('Failed to invalidate prompt/gateway cache:', { error: errorMessageForLog(cacheErr) });
      }

      setAuditAfter(res, {
        id: target.id,
        version: target.version,
        status: 'ACTIVE',
        coreHash: target.coreHash,
        coreVersion: target.coreVersion,
      });

      res.json({ success: true, skillId, agentId, version, rolledBack: true });
    });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    console.error('Rollback error:', error);
    next(new AppError('回滚失败', { status: 500, details: (error as Error).message, expose: true }));
  }
}
