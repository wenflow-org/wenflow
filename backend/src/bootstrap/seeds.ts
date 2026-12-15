/**
 * 数据库 seed / 引导装配（架构审计 §5 行动 #3：index.ts 拆分）
 *
 * 职责：核心 Prompt 同步（File-as-Truth）、阶段字段路由 seed、初始管理员、
 * skill model config seed-if-empty。
 * 全部幂等；除注明外失败即阻断启动（由 index 的 assertActive 串联节奏）。
 *
 * 2026-12-04 用户拍板「不再预制，以加载 / 导入为主」：
 * - 内置卡库不再随启动播种，改为卡库页显式「加载卡库」
 *   （`modules/virtual-lab/services/card-library-load.service.ts`）；
 * - 平台预置 VL 实例不再有任何同步入口（种子数据与账号已清库）。
 */
import systemPrisma from '../config/system-database';
import { logger } from '../utils/logger';
import { ensureCoreAgentPrompts } from '../services/prompt-manifest/seed-core-agent-prompts';
import { initializeAdmin } from '../services/auth/init-admin.service';
import { bootstrapFieldRoutings, reconcileStaleFieldDefinitions } from '../services/field-routing/field-routing-bootstrap.service';
import { seedSkillModelConfigsIfEmpty } from '../services/skill-registry/seed-skill-model-configs';

/** 启动仍应继续时返回；进入 draining 时抛错终止后续步骤 */
export type AssertActive = () => void;

export async function runPromptFileSeed(assertActive: AssertActive): Promise<void> {
  const promptBootstrap = await ensureCoreAgentPrompts(systemPrisma, 'sync');
  assertActive();
  logger.info('核心 Prompt 文件同步完成（File-as-Truth）', {
    mode: promptBootstrap.mode,
    performed: promptBootstrap.performed,
    reason: promptBootstrap.reason,
    createdCount: promptBootstrap.created?.length || 0,
    updatedCount: promptBootstrap.updated?.length || 0,
    skippedCount: promptBootstrap.skipped?.length || 0,
    missingBeforeCount: promptBootstrap.missingBefore?.length || 0,
    created: promptBootstrap.created,
    updated: promptBootstrap.updated || [],
  });
}

export async function runFieldRoutingSeed(assertActive: AssertActive): Promise<void> {
  const fieldRoutingBootstrap = await bootstrapFieldRoutings({ database: systemPrisma });
  assertActive();
  logger.info('阶段字段路由 seed 完成（V3 §3）', fieldRoutingBootstrap);
  // 字段换阶段/删除后的旧 (stage, fieldId) 行对账清理（#125）；admin 覆盖行不动
  const reconciled = await reconcileStaleFieldDefinitions(systemPrisma);
  assertActive();
  if (reconciled.deleted > 0) {
    logger.warn('字段定义对账：清理编排声明外的残留行', reconciled);
  }
}

export async function runAdminSeed(assertActive: AssertActive): Promise<void> {
  // 初始化管理员账户
  const adminBootstrap = await initializeAdmin();
  assertActive();
  if (adminBootstrap.status === 'created') {
    logger.info('✅ 初始管理员创建成功', {
      adminId: adminBootstrap.adminId,
      name: adminBootstrap.name,
      email: adminBootstrap.email
    });
  } else if (adminBootstrap.status === 'existing') {
    logger.info('✅ 管理员账户已存在，跳过创建', { adminId: adminBootstrap.adminId });
  } else {
    logger.warn('未创建初始管理员：未配置 INIT_ADMIN_PASSWORD');
  }
}

/**
 * Seed-if-empty：新库自动写入 flash/pro 分工 + thinking=disabled（代码 truth；已有行跳过，admin 可改）
 */
export async function runSkillModelConfigSeed(): Promise<void> {
  await seedSkillModelConfigsIfEmpty(systemPrisma).catch((err) => {
    logger.warn('[startup] skill model config seed 失败（不阻断启动）', {
      error: err instanceof Error ? err.message : String(err),
    });
  });
}
