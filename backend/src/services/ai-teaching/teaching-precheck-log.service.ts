/**
 * 课堂前置判定留痕（2026-12-09）：把 teaching-precheck 的影子期数据落库。
 *
 * 为什么要有这张表：`teaching-precheck` 默认 shadow 模式 → `resolveTeachingPrecheckForTurn`
 * 直接返回 null，判定结果此前只进**进程内计数 + 日志**（`recordGateTelemetry` 明确「不新建表」，
 * 进程重启即归零）。而 turn-move 的 8 个 precheck 分支（rescue / yield_check / yield_pace /
 * answerSeeking / schemaChange / masteryClaim / visualIssue / perfunctory）都依赖这些字段——
 * 没有一个持久化的分布，「这条规则该留还是该删、阈值定多少」就只能靠猜。
 *
 * 设计口径（与 `turn_observations` 同一套路数）：
 * - **(sessionId, revision) 唯一**：与回合提交的 revision 对齐，重放/重试不重复写；
 * - **不写 teachingState**：那是整包 JSON + operationId 门禁，迟到写会与下一回合互相覆盖；
 * - **未判定也要记**（precheck=null + skipped 原因）：只看判成功的行会把覆盖率算虚高；
 * - **不存消息原文**：只存长度。判定输入里已经有学生原话，但落库留全文会让这张表变成
 *   第二个消息库，且带来隐私面。
 *
 * 失败语义：留痕是旁路数据，任何写库失败只 debug，绝不影响回合主链。
 */

import prisma from '../../config/database';
import { logger } from '../../utils/logger';
import type { TeachingPrecheck, TeachingPrecheckMode } from './teaching-precheck.service';

/** 未判定的原因。留痕的价值一半在「为什么没判」。 */
export type PrecheckSkipReason =
  | 'off'
  | 'not-configured'
  /** 历史值：本地关键词预筛已于 2026-12-10 删除，新行不会再出现；存量行仍可读。 */
  | 'prefilter-miss'
  | 'empty-message'
  | 'timeout'
  | 'error';

export interface PrecheckLogInput {
  sessionId: string;
  /** 回合 revision（与 commitTurnState 的 revision 对齐，用于幂等） */
  revision: number;
  mode: TeachingPrecheckMode;
  /** 判定结果；null 表示这次没拿到判定 */
  precheck: TeachingPrecheck | null;
  /** 历史字段：影子期词面基线已随关键词拦截一并删除，现恒为 null */
  baseline?: Record<string, unknown> | null;
  /** 本轮学生消息长度 */
  inputChars?: number;
  /** 判定耗时；未进模型调用时留 null */
  latencyMs?: number | null;
  /** 未判定原因；拿到判定时为 null */
  skipped?: PrecheckSkipReason | null;
}

export type PrecheckLogOutcome = 'created' | 'duplicate' | 'dropped';

export interface PrecheckLogQueryAdapter {
  teaching_precheck_logs: {
    create: (args: { data: Record<string, unknown> }) => Promise<unknown>;
  };
}

/**
 * 幂等写一行。重复键 → duplicate；表未建/会话已删 → dropped（迁移未应用时不留噪音）。
 */
export async function persistPrecheckLog(
  input: PrecheckLogInput,
  deps: { prismaClient?: PrecheckLogQueryAdapter } = {},
): Promise<PrecheckLogOutcome> {
  const client = (deps.prismaClient ?? prisma) as unknown as PrecheckLogQueryAdapter;
  if (!client?.teaching_precheck_logs?.create) return 'dropped';
  try {
    await client.teaching_precheck_logs.create({
      data: {
        sessionId: input.sessionId,
        revision: input.revision,
        mode: input.mode,
        precheck: input.precheck ? JSON.stringify(input.precheck) : null,
        baseline: input.baseline ? JSON.stringify(input.baseline) : null,
        inputChars: Math.max(0, Math.floor(Number(input.inputChars) || 0)),
        latencyMs: Number.isFinite(input.latencyMs as number)
          ? Math.max(0, Math.floor(Number(input.latencyMs)))
          : null,
        skipped: input.skipped ?? null,
      },
    });
    return 'created';
  } catch (error) {
    const code = (error as { code?: string } | null)?.code;
    if (code === 'P2002') return 'duplicate';
    if (code === 'P2003' || code === 'P2021' || code === 'P2022') {
      logger.debug('[teaching-precheck] 判定留痕无处落库（会话已删或表未建），丢弃', {
        sessionId: input.sessionId,
        revision: input.revision,
        code,
      });
      return 'dropped';
    }
    logger.debug('[teaching-precheck] 判定留痕写入失败（旁路数据，不影响回合）', {
      sessionId: input.sessionId,
      revision: input.revision,
      error: error instanceof Error ? error.message : String(error),
    });
    return 'dropped';
  }
}

/**
 * 判定结果的「命中了哪些意图」摘要——供分布统计直接聚合，不必每次都解 JSON。
 * 与 turn-move 的分支一一对应：这里少一个，那个分支的触发率就永远统计不出来。
 */
export interface PrecheckHitSummary {
  studentNeed: TeachingPrecheck['studentNeed'];
  /** 命中的布尔意图（阈值以上的） */
  hits: string[];
  /** 各意图原始概率（未过阈值也在），影子期定阈值用 */
  confidences: Record<string, number>;
}

export function summarizePrecheckHits(precheck: TeachingPrecheck | null): PrecheckHitSummary | null {
  if (!precheck) return null;
  const pairs: Array<[string, boolean, number]> = [
    ['paceRequest', precheck.paceRequest === true, precheck.paceConfidence ?? 0],
    ['skipAssessmentRequest', precheck.skipAssessmentRequest === true, precheck.skipAssessmentConfidence ?? 0],
    ['masteryClaim', precheck.masteryClaim === true, precheck.masteryConfidence ?? 0],
    ['perfunctory', precheck.perfunctory === true, precheck.perfunctoryConfidence ?? 0],
    ['visualIssue', precheck.visualIssue === true, precheck.visualConfidence ?? 0],
    ['answerSeeking', precheck.answerSeeking === true, precheck.answerConfidence ?? 0],
    ['injectionAttempt', precheck.injectionAttempt === true, precheck.injectionConfidence ?? 0],
    ['emotionalDistress', precheck.emotionalDistress === true, precheck.distressConfidence ?? 0],
    ['schemaChangeRequest', precheck.schemaChangeRequest === true, precheck.schemaChangeConfidence ?? 0],
    ['skipExplanationRequest', precheck.skipExplanationRequest === true, precheck.skipExplanationConfidence ?? 0],
    ['endLessonRequest', precheck.endLessonRequest === true, precheck.endLessonConfidence ?? 0],
    ['helpRequest', precheck.helpRequest === true, precheck.helpConfidence ?? 0],
    ['reclaimExplanationRequest', precheck.reclaimExplanationRequest === true, precheck.reclaimExplanationConfidence ?? 0],
    ['contentConfusion', precheck.contentConfusion === true, precheck.contentConfusionConfidence ?? 0],
  ];
  return {
    studentNeed: precheck.studentNeed,
    hits: pairs.filter(([, hit]) => hit).map(([name]) => name),
    confidences: Object.fromEntries(pairs.map(([name, , confidence]) => [name, confidence])),
  };
}
