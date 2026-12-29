/**
 * 虚拟学习者级联删除服务（P0-2/R3）
 *
 * 删除虚拟学习者时级联终止并清理其全部虚拟数据，打通此前
 * VIRTUAL_PROFILE_HAS_SESSIONS → VIRTUAL_SESSION_HAS_TEACHING_RECORDS 的双重 409 死锁。
 *
 * 设计决策（VLAB_DATA_SURVEY R3 方案 a：虚拟数据可再生成，级联删除）：
 * - 仅限 isVirtualLearner 用户；真实用户数据一律不触碰（409 保护）。
 *   2026-10-29 卡库不是账号：无账号的纯档案模板卡（userId=null）不触发该保护——
 *   只删档案 + 卡归属键（card-<profileId>）资料目录，不删 users 行。
 * - 显式删除无 users 外键的孤儿表（learner_evidence / learner_projections / memory_traces /
 *   agent_call_logs / prompt_call_logs / llm_execution_attempts / goal_scheduling_ledger /
 *   domain_event_outbox / virtual_quick_learn_runs / prediction_records /
 *   misconception_ledger），避免残留孤儿行。
 * - 有 FK 的表（teaching_sessions / learning_paths / goal_conversations / achievements 等）
 *   同样显式删除，以便在清理清单（admin_audit_logs）中留下可核对的删除量。
 * - 每个级联操作写一条 action=virtual-cascade-delete 的审计记录（before=清理范围，after=删除清单）。
 */

import prisma from '../../../config/database';
import telemetryPrisma, { isTelemetryDatabaseSplit } from '../../../config/telemetry-database';
import type { PrismaClient } from '@prisma/client';
import { logger } from '../../../utils/logger';
import { runWithTransaction } from '../../../utils/with-transaction';
import { purgeOwnerMaterials } from '../../../services/materials/material-store';
import { cardOwnerKey } from './card-owner-key';

export interface CascadeDeleteManifest {
  profileId: string;
  /** 账号 id：纯档案模板卡（2026-10-29 卡库不是账号）为 null */
  userId: string | null;
  /** 是否真的删掉了一个 users 行（无账号 / 非虚拟账号保护时为 false） */
  accountDeleted: boolean;
  /** 清理掉的随卡/账号资料文件数（正文 + 记录 + 向量侧车） */
  materialsDeleted: number;
  virtualSessions: string[];
  teachingSessions: number;
  learningPaths: number;
  goalConversations: number;
  learningGoals: number;
  learningMetrics: number;
  achievements: number;
  contentFeedback: number;
  projectionAccessGrants: number;
  learnerEvidence: number;
  learnerProjections: number;
  memoryTraces: number;
  predictionRecords: number;
  misconceptionLedger: number;
  learningPmcCheckpoints: number;
  concepts: number;
  conceptAliases: number;
  conceptEdges: number;
  userSessions: number;
  loginAttempts: number;
  quickLearnRuns: number;
  goalSchedulingLedger: number;
  domainEventOutbox: number;
  agentCallLogs: number;
  promptCallLogs: number;
  llmExecutionAttempts: number;
}

/** 业务错误：路由层按 statusCode/code 映射 HTTP 响应 */
export class VirtualCleanupError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(message: string, code: string, statusCode: number) {
    super(message);
    this.name = 'VirtualCleanupError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

interface Operator {
  adminId?: string | null;
  adminName?: string | null;
}

type CleanupDatabase = Pick<
  PrismaClient,
  | 'virtual_learner_profiles'
  | 'virtual_sessions'
  | 'teaching_sessions'
  | 'learning_paths'
  | 'goal_conversations'
  | 'learning_goals'
  | 'learning_metrics'
  | 'achievements'
  | 'content_feedback'
  | 'projection_access_grants'
  | 'learner_evidence'
  | 'learner_projections'
  | 'memory_traces'
  | 'prediction_records'
  | 'misconception_ledger'
  | 'learning_pmc_checkpoints'
  | 'concepts'
  | 'concept_aliases'
  | 'concept_edges'
  | 'user_sessions'
  | 'login_attempts'
  | 'goal_scheduling_ledger'
  | 'domain_event_outbox'
  | 'agent_call_logs'
  | 'prompt_call_logs'
  | 'llm_execution_attempts'
  | 'users'
  | 'admin_audit_logs'
  | '$transaction'
>;

export class VirtualCleanupService {
  private readonly database: CleanupDatabase;

  constructor(options: { database?: CleanupDatabase } = {}) {
    this.database = options.database ?? prisma;
  }

  /**
   * 删除虚拟学习者（profile + user；纯档案卡只有 profile）并级联清理其全部虚拟数据。
   * 返回清理清单（各表删除量 + 会话 id 列表），写审计记录。
   */
  async cascadeDeleteProfile(
    profileId: string,
    operator: Operator = {}
  ): Promise<CascadeDeleteManifest> {
    const profile = await this.database.virtual_learner_profiles.findUnique({
      where: { id: profileId },
      include: { users: { select: { id: true, isVirtualLearner: true, name: true, email: true } } }
    });
    if (!profile) {
      throw new VirtualCleanupError('虚拟用户不存在', 'VIRTUAL_PROFILE_NOT_FOUND', 404);
    }

    const userId = profile.userId;
    const user = profile.users;
    // 硬约束：级联删除仅限 isVirtualLearner，真实用户不可删。
    // 2026-10-29：无账号的纯档案模板卡（userId=null）不触发该保护——它本来就没有账号可删。
    if (userId && user && !user.isVirtualLearner) {
      logger.warn('[virtual-cleanup] 拒绝删除非虚拟学习者', {
        profileId,
        userId,
        isVirtualLearner: user?.isVirtualLearner ?? null,
        operatorId: operator.adminId ?? null
      });
      throw new VirtualCleanupError(
        '该账号不是虚拟学习者，禁止级联删除',
        'VIRTUAL_PROFILE_REAL_USER_PROTECTED',
        409
      );
    }

    const before = {
      profileId,
      userId,
      hasAccount: Boolean(user),
      userName: user?.name ?? null,
      userEmail: user?.email ?? null
    };

    const manifest = await runWithTransaction(this.database, async tx => {
      const sessions = await tx.virtual_sessions.findMany({
        where: { virtualProfileId: profileId },
        select: { id: true }
      });

      const result: CascadeDeleteManifest = {
        profileId,
        userId,
        accountDeleted: false,
        materialsDeleted: 0,
        virtualSessions: sessions.map(s => s.id),
        teachingSessions: 0,
        learningPaths: 0,
        goalConversations: 0,
        learningGoals: 0,
        learningMetrics: 0,
        achievements: 0,
        contentFeedback: 0,
        projectionAccessGrants: 0,
        learnerEvidence: 0,
        learnerProjections: 0,
        memoryTraces: 0,
        predictionRecords: 0,
        misconceptionLedger: 0,
        learningPmcCheckpoints: 0,
        concepts: 0,
        conceptAliases: 0,
        conceptEdges: 0,
        userSessions: 0,
        loginAttempts: 0,
        quickLearnRuns: 0,
        goalSchedulingLedger: 0,
        domainEventOutbox: 0,
        agentCallLogs: 0,
        promptCallLogs: 0,
        llmExecutionAttempts: 0
      };

      // 以下按 userId 清理的步骤只对「有账号」的档案执行：
      // 纯档案模板卡（userId=null）没有账号，也不会有关联的学习数据；跳过避免 where userId:null 误伤。
      if (userId) {
        // 1) 无 users 外键的孤儿表：按 userId 显式清理
        result.learnerEvidence = (await tx.learner_evidence.deleteMany({ where: { userId } })).count;
        result.learnerProjections = (await tx.learner_projections.deleteMany({ where: { userId } })).count;
        result.memoryTraces = (await tx.memory_traces.deleteMany({ where: { userId } })).count;
        result.predictionRecords = (await tx.prediction_records.deleteMany({ where: { userId } })).count;
        result.misconceptionLedger = (await tx.misconception_ledger.deleteMany({ where: { userId } })).count;
        // 以下同样是没有 users 外键的用户级数据：漏掉会随账号物理删除成为永久孤儿。
        result.learningPmcCheckpoints = (await tx.learning_pmc_checkpoints.deleteMany({ where: { userId } })).count;
        result.conceptEdges = (await tx.concept_edges.deleteMany({ where: { userId } })).count;
        result.conceptAliases = (await tx.concept_aliases.deleteMany({ where: { userId } })).count;
        result.concepts = (await tx.concepts.deleteMany({ where: { userId } })).count;
        result.userSessions = (await tx.user_sessions.deleteMany({ where: { userId } })).count;
        result.loginAttempts = (await tx.login_attempts.deleteMany({ where: { userId } })).count;
        result.goalSchedulingLedger = (await tx.goal_scheduling_ledger.deleteMany({ where: { userId } })).count;
        result.domainEventOutbox = (await tx.domain_event_outbox.deleteMany({ where: { userId } })).count;
        if (!isTelemetryDatabaseSplit()) {
          result.agentCallLogs = (await tx.agent_call_logs.deleteMany({ where: { userId } })).count;
          result.promptCallLogs = (await tx.prompt_call_logs.deleteMany({ where: { userId } })).count;
          result.llmExecutionAttempts = (await tx.llm_execution_attempts.deleteMany({ where: { userId } })).count;
        }
      }

      // 2) 虚拟会话（按 profileId；实验租约/命令经 FK 级联一并清除）——有账号/无账号都要清
      await tx.virtual_sessions.deleteMany({ where: { virtualProfileId: profileId } });

      if (userId) {
        // 3) 教学会话（虚拟数据无业务保留价值，方案 a 级联删除；finalization 操作经 FK 级联）
        result.teachingSessions = (await tx.teaching_sessions.deleteMany({ where: { userId } })).count;

        // 4) 学习路径（milestones → subtasks / generation runs → stage items 经 FK 级联）
        result.learningPaths = (await tx.learning_paths.deleteMany({ where: { userId } })).count;

        // 5) 其余有 users FK 的学习数据
        result.goalConversations = (await tx.goal_conversations.deleteMany({ where: { userId } })).count;
        result.learningGoals = (await tx.learning_goals.deleteMany({ where: { userId } })).count;
        result.learningMetrics = (await tx.learning_metrics.deleteMany({ where: { userId } })).count;
        result.achievements = (await tx.achievements.deleteMany({ where: { userId } })).count;
        result.contentFeedback = (await tx.content_feedback.deleteMany({ where: { userId } })).count;
        result.projectionAccessGrants = (await tx.projection_access_grants.deleteMany({ where: { userId } })).count;
      }

      // 6) 画像必删；用户本体只在确实有虚拟账号时删（纯档案卡无 users 行）
      await tx.virtual_learner_profiles.delete({ where: { id: profileId } });
      if (userId && user?.isVirtualLearner) {
        await tx.users.delete({ where: { id: userId } });
        result.accountDeleted = true;
      }

      return result;
    });

    // 6.5) 独立遥测库清理（事务外，分库部署下 main DB 事务不会触及 telemetry.db）
    if (userId && isTelemetryDatabaseSplit()) {
      try {
        manifest.agentCallLogs = (await telemetryPrisma.agent_call_logs.deleteMany({ where: { userId } })).count;
        manifest.promptCallLogs = (await telemetryPrisma.prompt_call_logs.deleteMany({ where: { userId } })).count;
        manifest.llmExecutionAttempts = (await telemetryPrisma.llm_execution_attempts.deleteMany({ where: { userId } })).count;
      } catch (err) {
        logger.warn('[virtual-cleanup] 独立遥测库清理失败（主库已删，不阻断）', {
          profileId,
          userId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    // 7) 资料目录（文件系统，事务外）：有账号清理账号目录；纯档案卡清理卡归属键目录
    try {
      manifest.materialsDeleted = purgeOwnerMaterials(userId ?? cardOwnerKey(profileId));
    } catch (error) {
      // 资料目录清理失败不阻断档案删除（与审计写入同约定：仅告警）
      logger.warn('[virtual-cleanup] 资料目录清理失败', {
        profileId,
        ownerKey: userId ?? cardOwnerKey(profileId),
        error: error instanceof Error ? error.message : String(error)
      });
    }

    await this.writeAudit(operator, profileId, before, manifest);
    logger.info('[virtual-cleanup] 虚拟学习者级联删除完成', {
      ...manifest,
      operatorId: operator.adminId ?? null
    });
    return manifest;
  }

  /** 显式写入级联删除审计（before=清理范围，after=清理清单） */
  private async writeAudit(
    operator: Operator,
    targetId: string,
    before: Record<string, unknown>,
    manifest: CascadeDeleteManifest
  ): Promise<void> {
    const after = {
      deletedSessions: manifest.virtualSessions,
      deletedTeachingSessions: manifest.teachingSessions,
      deletedLearningPaths: manifest.learningPaths,
      deletedEvidence: manifest.learnerEvidence,
      deletedProjections: manifest.learnerProjections,
      deletedMemoryTraces: manifest.memoryTraces,
      deletedPredictionRecords: manifest.predictionRecords,
      deletedMisconceptions: manifest.misconceptionLedger,
      deletedLearningPmcCheckpoints: manifest.learningPmcCheckpoints,
      deletedConcepts: manifest.concepts,
      deletedConceptAliases: manifest.conceptAliases,
      deletedConceptEdges: manifest.conceptEdges,
      deletedUserSessions: manifest.userSessions,
      deletedLoginAttempts: manifest.loginAttempts,
      deletedLogs: manifest.agentCallLogs + manifest.promptCallLogs,
      deletedLlmAttempts: manifest.llmExecutionAttempts,
      deletedMaterials: manifest.materialsDeleted,
      accountDeleted: manifest.accountDeleted
    };
    try {
      await this.database.admin_audit_logs.create({
        data: {
          adminId: operator.adminId ?? null,
          adminName: operator.adminName ?? null,
          action: 'virtual-cascade-delete',
          targetType: 'virtual-learner',
          targetId,
          beforeJson: JSON.stringify(before),
          afterJson: JSON.stringify(after),
          method: 'DELETE',
          path: `/admin/virtual-learners/${targetId}`,
          statusCode: 200,
          success: true,
          durationMs: 0
        }
      });
    } catch (error) {
      // 审计写入失败不阻断删除（与 admin-audit.middleware 同约定：仅告警）
      logger.warn('[virtual-cleanup] 级联删除审计写入失败', {
        error: error instanceof Error ? error.message : String(error),
        profileId: targetId
      });
    }
  }
}

export const virtualCleanupService = new VirtualCleanupService();
