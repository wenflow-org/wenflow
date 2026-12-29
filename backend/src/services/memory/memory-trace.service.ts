/**
 * 记忆痕迹服务（记忆引擎 M2）
 *
 * 持久化层：memory_traces 表（userId × conceptKey 唯一）承载 ACT-R 幂律衰减模型。
 * - recordExtraction：提取/复习/课后评估写入痕迹（masteryScore、lastSeenAt；countExtraction 为 true 时 extractionCount+1）
 * - recordSessionOutcome：endSession 后按知识看板状态确定性回写内化强度（零 LLM）
 * - getDueTraces：惰性检查到期复习点（保留率阈值 / 计划间隔）
 * - getRetentionSnapshot：读取时计算保留率快照
 */
import prisma from '../../config/database';
import type { Prisma } from '@prisma/client';
import { logger } from '../../utils/logger';
import { findTestAccountUserIds } from '../../utils/test-account';
import { simulatedNowOr } from '../../core/clock';
import { conceptRegistryService } from '../learner/concept-registry.service';
import { kcAnchorKey } from '../learner/kc-anchor';
import {
  reviewIntervalDays,
  clamp01,
  DEFAULT_RETENTION_THRESHOLD,
} from './actr';
import {
  fsrsSchedule,
  fsrsIntervalDaysForStability,
  fsrsStateFromLegacy,
  fsrsEmptyState,
  fsrsRetrievability,
  fsrsGradeFromOutcome,
  type FsrsGradeCode,
  type FsrsMemoryState,
} from './fsrs';

/**
 * 概念身份解析（best-effort）与「未挂靠」语义 —— memory_traces 写入侧键控契约（kcid 域，2026-10-07）
 *
 * 身份链：模型自由措辞的 conceptKey → normalizeConceptKey → aliasNorm
 *   → concept_aliases @@unique([userId, aliasNorm]) 一次索引命中 → concepts.id（canonical conceptId）。
 * 零 LLM、零 LIKE 扫描：解析是 O(1) 唯一索引点查 + 进程内 LRU（concept-registry.service），
 * 不构成大表聚合查询（Admin 性能批次的 AVG 无索引教训在此路径不存在）。
 *
 * 落库契约（本文件所有写入路径共用；设计：doc/architecture/KC_CONCEPT_IDENTITY_AND_GRAPH_DESIGN.md §3.4）：
 * - **解析成功 → conceptId 必填**：未命中按设计新建身份（createIfMissing=true，write_time 源），
 *   所以"成功"覆盖命中与新建两种情形；create 直接落，update 只在成功时写入——这既是
 *   「未挂靠 → 锚定」的增量补全通道，也是 alias 归并后把旧锚重指到新 canonical 的唯一通道。
 * - **解析失败 → 明确落「未挂靠」**：失败模式唯一 = 注册表故障（抛错）。此时 create 落
 *   conceptId=null，update 不触碰既有值（绝不把已锚定的行写回 null）。**该列 null 即「未挂靠」
 *   的现有列表达**（schema 注释同口径），不新增迁移、不加新列；痕迹本身照常落库（键控退回
 *   conceptKey 名字键），注册表故障不得阻断记忆写入。
 * - **读侧配套契约**：一律「conceptId 优先，空则回落 conceptKey/label」——未挂靠键按名字键的
 *   旧行为逐字兼容（宁缺勿错，不误并）。
 *
 * 语义近义（"判断对齐关系" vs "识别对齐关系"）解析不到同一身份，不在写入侧处理——留给
 * ConceptConsolidatorService 的 LLM 建议 + outlet 域 apply 路径；写入侧只做机械归一同形。
 *
 * kcId 锚定（#94 写入侧稳定键，2026-10-19）：模型自由措辞是漂移的根因，而 kcId
 * （scenario.taskKcs[].kcId，模型在 knowledge.points / ktEstimate.conceptMastery 回填）
 * 在同一路径内是稳定的 KC 局部序号。解析顺序改为**先稳定键、后文本名**：
 *   ① kcId 锚定：`kc:<pathId>:<kcId>` 已在别名表里有归属 → 直接命中，措辞怎么变都不分叉；
 *   ② 未命中（该 kcId 首次出现，或整条链路没带 kcId）→ 回落到原文本名解析，**行为与引入前
 *      逐字一致**（未命中按设计新建身份）；首次解析成功后把稳定键登记为该身份的别名，
 *      此后同名异写收敛到同一身份。
 * 纪律：锚定与登记都是 best-effort（失败只告警、不阻断写入，更不改回落语义）；
 * 没有 kcId 时**一次额外的表访问都不发生**（旧行为零开销）。
 */
/** kcId 锚键实现已上移到 concept-registry（计划侧与痕迹侧共用同一命名空间）；此处保留导出以兼容既有引用。 */
export { kcAnchorKey };

export async function resolveConceptIdSafe(
  userId: string,
  conceptKey: string,
  pathId?: string | null,
  kcId?: string | null,
): Promise<string | null> {
  const anchorKey = kcAnchorKey(kcId, pathId);
  if (anchorKey) {
    try {
      const anchored = await conceptRegistryService.resolveConcept(userId, anchorKey, {
        createIfMissing: false,
        source: 'write_time',
      });
      if (anchored?.conceptId) return anchored.conceptId;
    } catch (error) {
      logger.warn('[memory-trace] kcId 锚定解析失败（回落文本名）', {
        userId,
        kcId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  try {
    const resolved = await conceptRegistryService.resolveConcept(userId, conceptKey, {
      source: 'write_time',
      originPathId: pathId ?? null,
    });
    const conceptId = resolved?.conceptId ?? null;
    // 首次相遇：把稳定键登记为该身份的别名（此后措辞漂移也命中同一身份）。
    // best-effort：登记失败只告警，本次写入与回落语义不受影响（下次再登记）。
    if (conceptId && anchorKey) {
      try {
        await conceptRegistryService.registerAlias({
          userId,
          conceptId,
          aliasRaw: anchorKey,
          source: 'write_time',
          confidence: 1,
        });
      } catch (error) {
        logger.warn('[memory-trace] kcId 锚键登记失败（不影响本次写入）', {
          userId,
          kcId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return conceptId;
  } catch (error) {
    logger.warn('[memory-trace] 概念身份解析失败（best-effort，conceptId 留空）', {
      userId,
      conceptKey: conceptKey.slice(0, 40),
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

/** FSRS 统一保留率（#8 legacy 退役）：trace 有 FSRS 状态用 FSRS，否则 fsrsStateFromLegacy 推导 */
export function fsrsRetentionOfTrace(
  trace: {
    fsrsStability: number | null;
    fsrsDifficulty: number | null;
    fsrsLapses: number | null;
    masteryScore: number;
    extractionCount: number;
    lastSeenAt: Date | null;
  },
  now: Date,
): number {
  if (!trace.lastSeenAt) return 1;
  const state: FsrsMemoryState = trace.fsrsStability !== null && trace.fsrsStability !== undefined
    ? {
        stability: trace.fsrsStability,
        difficulty: trace.fsrsDifficulty ?? 5,
        reps: trace.extractionCount,
        // 失误次数落库后（2026-09-17）从列里读：它是 `State.Relearning` 的唯一判据（fsrs.ts）
        lapses: trace.fsrsLapses ?? 0,
        lastReviewAt: trace.lastSeenAt,
      }
    : fsrsStateFromLegacy(trace.masteryScore, trace.extractionCount, trace.lastSeenAt);
  return fsrsRetrievability(state, now);
}

/** FSRS 间隔展示（#8 legacy 退役）：stability 天（有 FSRS 状态用 FSRS，否则 legacy 推导） */
function fsrsIntervalDaysOfTrace(
  trace: { fsrsStability: number | null; masteryScore: number; extractionCount: number; lastSeenAt: Date | null },
): number {
  if (trace.fsrsStability !== null && trace.fsrsStability !== undefined) {
    return Math.max(1, Math.round(trace.fsrsStability));
  }
  const state = fsrsStateFromLegacy(trace.masteryScore, trace.extractionCount, trace.lastSeenAt);
  return Math.max(1, Math.round(state.stability));
}

/**
 * 知识点键归一化（幂等）：conceptKey 直接取模型生成的知识点名字，模型换一种说法就多一条，
 * 导致同一概念被记成多条痕迹（实测「离开前翻页立好」被记成 5 条），复习清单因此爆炸。
 * 写入与查询都过这里，保证同一概念只占一条 trace。
 *
 * 实现已抽到 `./concept-key`（供 ConceptRegistryService 共用同口径，避免循环依赖）；
 * 此处 re-export 保持既有 import 路径不变。
 */
import { isPlaceholderConceptKey, normalizeConceptKey } from './concept-key';
import { appTimeZoneOffsetMs } from '../time/day-boundary';
export { normalizeConceptKey };

export type MemoryStability = 'unknown' | 'fragile' | 'developing' | 'stable';

const ALLOWED_STABILITY: MemoryStability[] = ['unknown', 'fragile', 'developing', 'stable'];

const DAY_MS = 24 * 60 * 60 * 1000;

/** 痕迹写入可用的数据库句柄：普通 Prisma 客户端或事务客户端（并发幂等批）。 */
type MemoryTraceDb = Prisma.TransactionClient | typeof prisma;

export interface MemoryTraceInput {
  userId: string;
  conceptKey: string;
  label?: string | null;
  masteryScore: number;
  stability?: MemoryStability;
  source?: string;
  /** 来源路径（首次出现的路径；已有值不覆盖——originPathTitle 的语义是"最早出现"） */
  pathId?: string | null;
  /**
   * 可选稳定身份键（#94 写入侧稳定键）：模型从 scenario.taskKcs 回填的 KC 局部序号。
   * 提供时优先按 kcId 锚定概念身份，未命中/缺失回落自由文本名（见 resolveConceptIdSafe）。
   */
  kcId?: string | null;
  /** 下次到期时间（物化 dueAt；缺省按 ACT-R 间隔规则计算） */
  dueAt?: Date | null;
  /** 复习间隔因子（用于计算 dueAt；默认沿用现有 intervalFactor 语义） */
  intervalFactor?: number;
  /** FSRS 复习成绩（Again/Hard/Good/Easy）；提供时走 FSRS-6 DSR 调度，否则走 legacy ACT-R */
  fsrsGrade?: FsrsGradeCode;
  /**
   * 是否把本次写入计入 extractionCount（默认 true）。
   * 教学回合内每轮都会回写同一会话的看板状态；若每轮都 +1，提取次数会变成「回合数」而非
   * 「被评估/复习过的次数」。按会话去重后的增量写传 false，只更新掌握度，不推进 lastSeenAt 与提取次数。
   */
  countExtraction?: boolean;
  /**
   * 已预先解析好的概念身份（事务内写入专用）：传 undefined 走正常解析（含 kcId 锚定），
   * 传 null = 解析失败（落「未挂靠」）。事务调用方在开启事务前解析，避免事务内再做
   * 注册表读写、与 SQLite 单写锁互相等待。
   */
  resolvedConceptId?: string | null;
}

export interface SessionKnowledgeOutcome {
  name: string;
  /** 可选稳定身份键（KC 身份）：看板项透传，写入侧据此锚定（缺失回落文本名） */
  kcId?: string | null;
  status: 'pending' | 'learning' | 'mastered' | 'review';
  progress: number;
}

/** knowledgeState 状态 → 内化强度（确定性映射，零 LLM；与 LearnerKnowledgeMemoryService 语义对齐） */
export function mapKnowledgeStatusToMastery(
  status: SessionKnowledgeOutcome['status'],
  progress: number,
  calibrationBias: 'overconfident' | 'accurate' | 'underconfident' = 'accurate',
): { masteryScore: number; stability: MemoryStability } {
  const p = Number.isFinite(progress) ? Math.max(0, Math.min(100, progress)) : 0;
  let score: number;
  let stability: MemoryStability;
  switch (status) {
    case 'mastered':
      score = p >= 100 ? 0.9 : 0.85;
      stability = 'stable';
      break;
    case 'review':
      // 复习点也带 progress：只给 0.5 会让“复习到 80%”和“刚打开题”同分。
      score = Math.min(0.7, 0.35 + 0.35 * (p / 100));
      stability = 'fragile';
      break;
    case 'learning':
      // 2026-11-11 P0：learning 不再固定 0.35。课堂 progress 85/90 的概念被写成
      // 0.35 后会被卡点判据（<0.55）全部算成 struggling，进而触发假“建议重排”。
      // 按 progress 单调插值，封顶 0.85；overconfident 再降 0.1 仍能让高进度跨过 0.65。
      score = Math.min(0.85, 0.3 + 0.55 * (p / 100));
      stability = 'developing';
      break;
    case 'pending':
      score = 0.2;
      stability = 'unknown';
      break;
    default:
      score = 0.3;
      stability = 'developing';
      break;
  }
  // 元认知校准闭环：overconfident → 降权（自报掌握度不可信），underconfident → 微升
  if (calibrationBias === 'overconfident') score = Math.max(0.1, score - 0.1);
  else if (calibrationBias === 'underconfident') score = Math.min(0.95, score + 0.05);
  // 浮点收尾：0.35 + 0.35×0.5 会出 0.5249999999999999，落库/断言都按 3 位小数收。
  score = Math.round(score * 1000) / 1000;
  return { masteryScore: score, stability };
}

class MemoryTraceService {
  /** 默认睡眠窗口（保守估计：23:00-07:00），dueAt 不落在该区间内 */
  private static readonly SLEEP_START_HOUR = 23;
  private static readonly SLEEP_END_HOUR = 7;
  /** 活跃窗口起始（上午 9 点），dueAt 过早时锚定到此 */
  private static readonly ACTIVE_START_HOUR = 9;

  /** 将 dueAt 锚定到活跃窗口：跳过睡眠区间（23-07），不足 1 天时保证至少跨 1 个睡眠周期。
   *  所有「几点」判定都走应用时区（services/time/day-boundary）：
   *  旧实现用 getHours/setHours（服务器机器时区），UTC 部署下会把中国用户的 dueAt
   *  排进他们自己的睡眠窗口，「推迟到 9 点」也变成服务器 9 点。 */
  private snapToActiveWindow(dueAt: Date, now: Date, isFirstExtraction: boolean): Date {
    const due = this.toAppWallClock(dueAt);
    const hour = due.getUTCHours();
    // 落在睡眠窗口 → 推到次日早晨
    if (hour >= MemoryTraceService.SLEEP_START_HOUR || hour < MemoryTraceService.SLEEP_END_HOUR) {
      due.setUTCHours(MemoryTraceService.ACTIVE_START_HOUR, 0, 0, 0);
      if (hour >= MemoryTraceService.SLEEP_START_HOUR) {
        due.setUTCDate(due.getUTCDate() + 1);
      }
    }
    const anchored = this.fromAppWallClock(due);
    // 首次提取：确保至少跨 1 个睡眠周期（Rasch & Born 2013, Gais 2006）
    if (isFirstExtraction) {
      const minDueWall = this.toAppWallClock(now);
      minDueWall.setUTCDate(minDueWall.getUTCDate() + 1);
      minDueWall.setUTCHours(MemoryTraceService.ACTIVE_START_HOUR, 0, 0, 0);
      const minDue = this.fromAppWallClock(minDueWall);
      if (anchored < minDue) return minDue;
    }
    return anchored;
  }

  /** 绝对时刻 → 应用时区的「墙钟」Date（用 UTC getter 读写墙钟字段，便于按日历运算）。 */
  private toAppWallClock(instant: Date): Date {
    return new Date(instant.getTime() + appTimeZoneOffsetMs(instant));
  }

  /** 应用时区墙钟 Date → 绝对时刻（偏移可能随 DST 变化，复算一次收敛）。 */
  private fromAppWallClock(wallClock: Date): Date {
    const approximate = new Date(wallClock.getTime() - appTimeZoneOffsetMs(wallClock));
    return new Date(wallClock.getTime() - appTimeZoneOffsetMs(approximate));
  }

  /** 计算下次到期时间：now + intervalDays（ACT-R Cepeda 15% × factor），加睡眠窗口锚定 */
  private computeDueAt(input: MemoryTraceInput, now: Date, isFirstExtraction = false): Date | null {
    if (input.dueAt) return input.dueAt;
    const factor = Number.isFinite(input.intervalFactor) && (input.intervalFactor as number) > 0
      ? (input.intervalFactor as number)
      : 1;
    const intervalDays = reviewIntervalDays(DEFAULT_RETENTION_TARGET_DAYS, factor);
    const rawDue = new Date(now.getTime() + intervalDays * 24 * 60 * 60 * 1000);
    return this.snapToActiveWindow(rawDue, now, isFirstExtraction);
  }

  /** 记录一次提取/评估：upsert 痕迹并累计提取次数；提供 fsrsGrade 时走 FSRS-6 DSR 调度 */
  async recordExtraction(input: MemoryTraceInput, db: MemoryTraceDb = prisma): Promise<void> {
    const conceptKey = normalizeConceptKey(input.conceptKey);
    if (!conceptKey) return;
    // #109：路径骨架 concept-N 不是概念身份——不 upsert 痕迹、不建概念。
    // 本守卫同时覆盖 recordSessionOutcome（它经由本方法落痕）；改挂/丢弃由调用方
    // （teaching-turn-engine ktEstimate 分流）负责，这里只做最后一道防线。
    if (isPlaceholderConceptKey(conceptKey)) {
      logger.warn('[memory-trace] 占位概念键被最后一道防线丢弃（不建痕/不建概念）', { site: 'upsertTrace', conceptKey });
      return;
    }
    const masteryScore = clamp01(input.masteryScore);
    const stability = ALLOWED_STABILITY.includes(input.stability as MemoryStability)
      ? (input.stability as MemoryStability)
      : 'developing';
    const now = simulatedNowOr();
    // 先读旧痕迹：既供 FSRS 调度使用，也用于判定"该概念是否已有 FSRS 排程"
    //（决定 update 能否覆盖 dueAt——见下方 preserveDueAt，18 号报告 N5）。
    const existing = await this.getTrace(input.userId, conceptKey, db);
    let dueAt = this.computeDueAt(input, now, false);  // legacy: 保守不判首次
    let fsrsStability: number | null = null;
    let fsrsDifficulty: number | null = null;
    let fsrsLapses: number | null = null;
    let fsrsReps: number | null = null;

    if (input.fsrsGrade !== undefined) {
      const isFirstExtraction = !existing || existing.extractionCount === 0;
      const prev: FsrsMemoryState | null = existing
        ? (existing.fsrsStability !== null && existing.fsrsStability !== undefined
          ? {
              stability: existing.fsrsStability,
              difficulty: existing.fsrsDifficulty ?? 5,
              // reps 用真列（历史行回退 extractionCount：口径不同但总比没有好，见迁移注释）
              reps: existing.fsrsReps ?? existing.extractionCount,
              lapses: existing.fsrsLapses ?? 0,
              lastReviewAt: existing.lastSeenAt,
            }
          : fsrsStateFromLegacy(existing.masteryScore, existing.extractionCount, existing.lastSeenAt))
        : fsrsEmptyState();
      const result = fsrsSchedule(prev, input.fsrsGrade, now);
      fsrsStability = result.state.stability;
      fsrsDifficulty = result.state.difficulty;
      fsrsLapses = result.state.lapses;
      fsrsReps = result.state.reps;
      const rawDue = new Date(now.getTime() + result.intervalDays * DAY_MS);
      dueAt = this.snapToActiveWindow(rawDue, now, isFirstExtraction);
    }

    // 已按 FSRS 排程过的概念，在"没有新评级"的普通课里保持其 dueAt 不变
    //（首次创建仍写 legacy dueAt，保证新概念有初始排程）。
    //
    // 2026-12-05 排期自相矛盾修复（学习状态 → 记忆与调度 走查）：
    // 只判断「有 fsrsStability」是不够的——无证据项虽然不推进 FSRS 状态，却**仍然**
    // 推进 lastSeenAt（update 分支无条件写 now），于是库里出现
    // `dueAt(10-15) < lastSeenAt(10-20)`，界面读成「最近 5 天前复习过」+「已逾期 5 天」
    // +「记忆强度 88%」三条互相打架。语义上「复习过」不可能同时「逾期于复习之前」，
    // 所以再加一条不变量：旧 dueAt 若已早于本次写入的 lastSeenAt，就是排期被这次回顾作废，
    // 不能再保留，改按**当前稳定性**重新排期（interval = I(R,S)）。
    // 注意不能退回 legacy 的 dueAt（≈1 天）：18 号报告 N5 明确禁止把 FSRS 长间隔压回 1 天。
    // FSRS 状态本身（stability/difficulty/reps）不被无证据项推动——这条不变。
    //
    // 判据还要锚在「本次是否真的推进 lastSeenAt」：countExtraction=false（会话内重复
    // outcome / 证据落库失败）时 update 不推进 lastSeenAt，旧 dueAt 即便已过期也是对的
    // （它就是还没到复习期），必须原样保留。只看 now 会把这种「尚未到期」误判成
    // 「排期作废」而白白重排一次。
    // 2026-12-28：此前 update 分支仍无条件写 lastSeenAt=now，导致该不变量被破坏；
    // 现与 staleSchedule 同一判据（advancesLastSeen）决定是否推进 lastSeenAt。
    const advancesLastSeen = input.countExtraction !== false;
    const existingDueAtMs = existing?.dueAt ? new Date(existing.dueAt).getTime() : null;
    const staleSchedule = input.fsrsGrade === undefined
      && advancesLastSeen
      && existingDueAtMs !== null
      && Number.isFinite(existingDueAtMs)
      && existingDueAtMs < now.getTime()
      && existing?.fsrsStability !== null && existing?.fsrsStability !== undefined;
    const preserveDueAt = input.fsrsGrade === undefined
      && existing !== null && existing !== undefined
      && existing.fsrsStability !== null && existing.fsrsStability !== undefined
      && !staleSchedule;
    if (staleSchedule) {
      // 本行有 FSRS 状态但排期已过期：按当前稳定性重排（interval = I(R,S)），
      // 锚点是这次回顾发生的时间，因此新 dueAt 必然晚于 lastSeenAt。
      const intervalDays = fsrsIntervalDaysForStability(existing!.fsrsStability as number);
      dueAt = new Date(now.getTime() + intervalDays * DAY_MS);
    }

    // 概念身份（canonical）——键控契约见 resolveConceptIdSafe：
    // kcId 提供时先按稳定键锚定（措辞漂移不分叉）；未命中/缺失回落文本名解析。
    // 解析成功 → conceptId 必填（create 落 / update 覆盖为最新解析，含增量补全与归并重锚）；
    // 解析失败 → create 落 null（=「未挂靠」，现有列表达）、update 不触碰既有值（不回退为 null）。
    // 事务内写入时调用方已预解析（resolvedConceptId）——避免事务里做注册表写入触发 SQLite 锁等待。
    const conceptId = input.resolvedConceptId !== undefined
      ? input.resolvedConceptId
      : await resolveConceptIdSafe(input.userId, conceptKey, input.pathId ?? null, input.kcId ?? null);
    const countExtraction = input.countExtraction !== false;

    await db.memory_traces.upsert({
      where: {
        userId_conceptKey: { userId: input.userId, conceptKey },
      },
      create: {
        id: `mt_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`,
        userId: input.userId,
        conceptKey,
        // 解析失败时为 null = 「未挂靠」（现有列表达；读侧「conceptId 优先，空则回落 conceptKey」）
        conceptId,
        label: input.label ?? null,
        masteryScore,
        stability,
        // 首次创建始终写 now，保证新行有合法的 lastSeenAt（即便 countExtraction=false）。
        lastSeenAt: now,
        extractionCount: countExtraction ? 1 : 0,
        source: input.source ?? 'derived',
        dueAt,
        fsrsStability,
        fsrsDifficulty,
        fsrsLapses,
        fsrsReps,
        // 来源路径只在**首次创建**时写；update 不碰（originPathTitle 的语义是"最早出现"）
        pathId: input.pathId ?? null,
      },
      update: {
        label: input.label ?? undefined,
        masteryScore,
        stability,
        // countExtraction=false 的既有行不推进 lastSeenAt（与 staleSchedule 判据一致）。
        ...(advancesLastSeen ? { lastSeenAt: now } : {}),
        ...(countExtraction ? { extractionCount: { increment: 1 } } : {}),
        source: input.source ?? undefined,
        // 补齐身份：已解析出 conceptId 才覆盖（解析失败时保留原值，不回退为 null）
        ...(conceptId !== null ? { conceptId } : {}),
        // 无显式评级时**不覆盖**已有 FSRS 排程的 dueAt（18 号报告 N5）：
        // 普通课（recordSessionOutcome 不传 fsrsGrade）只更新掌握度/内化强度，
        // 不应把 FSRS 的长间隔压回 ~1 天（旧实现每节课都写 dueAt=now+1d）。
        ...(preserveDueAt ? {} : { dueAt }),
        ...(fsrsStability !== null ? { fsrsStability } : {}),
        ...(fsrsDifficulty !== null ? { fsrsDifficulty } : {}),
        ...(fsrsLapses !== null ? { fsrsLapses } : {}),
        ...(fsrsReps !== null ? { fsrsReps } : {}),
      },
    });
  }

  /**
   * endSession 后按知识看板状态确定性回写内化强度。
   *
   * 概念键控：本方法只是 recordExtraction 的**确定性映射漏斗**（状态→掌握度/内化强度），
   * conceptKey 与 label 同取看板项名，身份解析/落库/「未挂靠」语义全部由 recordExtraction
   * 的键控契约统一保证（见 resolveConceptIdSafe）——此处不重复解析。
   *
   * FSRS 通电（2026-10-07，P1-10 根因）：看板项带证据时**同时**传 `fsrsGrade`，
   * 经现有 `fsrsSchedule` 写原生四元组（fsrsStability/Difficulty/Lapses/Reps + FSRS dueAt）。
   * 此前只写掌握度 → derived 源的 4909 条痕迹仅 4 条有原生 fsrsStability，
   * 预测侧被迫用 `fsrsStateFromLegacy` 代理（R4 §3-4）。
   *
   * 宁缺勿滥：证据门与映射表见 `fsrsGradeFromOutcome`（fsrs.ts）——无状态（非法/缺失）、
   * pending、review、以及无进度（progress≤0）的项一律不传 grade，行为与旧实现逐字一致
   * （recordExtraction 的「无 grade 路径」= preserveDueAt，单测钉死）。
   *
   * B2 第二步·证据补齐（收尾批 C6，2026-10-08）：直写路径此前完全无证据痕迹
   * （FORGETTING-CURVE day7-14「55 对真实作答 vs learner_evidence 仅 19 行」的直写侧残缺，
   * 测量面只见温故不见普通课）——逐项落 `session:outcome` 证据（confidence 0.6=看板派生
   * 非独立信号，与 model-reference 同档；sessionId 由调用方透传）。落库失败只告警不阻断
   * 痕迹回写。注意这不是完全事件链化（直写仍是单一写入者，无 outbox 事件）——那一步
   * 动 FSRS 时序，风险大，仍挂下版本。
   *
   * D3-03（P0）：复习课（mode=review）的 FSRS/提取计数由 `review:completed` 消费者单一写入；
   * 调用方传 `options.skipFsrs=true` 时本方法只更新掌握度与 `session:outcome` 证据
   * （不传 fsrsGrade、不写 FSRS 四元组、不累计 extractionCount），避免同一批点被双倍排程。
   */
  async recordSessionOutcome(
    userId: string,
    items: SessionKnowledgeOutcome[],
    source = 'derived',
    calibrationBias: 'overconfident' | 'accurate' | 'underconfident' = 'accurate',
    pathId: string | null = null,
    sessionId: string | null = null,
    // D3-03（P0，2026-12-29）：复习课（mode=review）结课时看板点已由 review:completed
    // 消费者单一写入 FSRS；这里传 skipFsrs=true 只更新掌握度/证据，不再二次推进 FSRS，
    // 也不 +extractionCount（否则同一批点被连续排程两次、提取次数多加 1）。
    options: { skipFsrs?: boolean; skipEvidence?: boolean } = {},
  ): Promise<number> {
    let count = 0;
    const at = simulatedNowOr();
    const outcomeEventId = `session-outcome:${userId}:${at.getTime()}:${Math.random().toString(36).slice(2, 8)}`;
    // 同一会话的逐回合回写：概念在本会话已有一条 outcome 证据后，后续回合只更新掌握度，
    // 不再 +1 extractionCount。否则提取次数等于教学回合数（实测单概念 116 次），
    // 与「被评估/复习过多少次」的列语义不符。
    let existingOutcomeKeys = new Set<string>();
    // D3-03 收尾：复习课证据由 review:completed 消费者以 review:result:* 单一写入，
    // 不再额外落 session:outcome 证据行（仍保留 recordExtraction 的掌握度更新）。
    if (sessionId && !options.skipEvidence) {
      const hasCandidate = items.some((item) => {
        if (!item?.name || !String(item.name).trim()) return false;
        const normKey = normalizeConceptKey(item.name);
        return !!normKey && !isPlaceholderConceptKey(normKey);
      });
      if (hasCandidate) {
        try {
          // D4-03（2026-12-29）：会话内去重键与 recordExtraction 的 trace 键统一用 normKey。
          // 预查按会话读取全部 session:outcome 证据后在内存归一化，兼容历史 raw-key 行
          // （如旧写入的 `session:outcome:闭包：作用域`）——否则名称标点漂移时旧证据匹配不到，
          // 会被当成首次 outcome：多建一条证据、extractionCount 再 +1 并二次推进 FSRS。
          const existingOutcomeRows = await prisma.learner_evidence.findMany({
            where: {
              sessionId,
              evidenceType: 'session:outcome',
            },
            select: { id: true, evidenceKey: true },
          });
          existingOutcomeKeys = new Set(
            existingOutcomeRows
              .map((row) => {
                const key = String(row.evidenceKey || '');
                return key.startsWith('session:outcome:')
                  ? normalizeConceptKey(key.slice('session:outcome:'.length))
                  : '';
              })
              .filter(Boolean),
          );
        } catch (error) {
          logger.warn('[memory-trace] session:outcome 既有证据预查失败（按首次写入处理）', {
            userId,
            sessionId,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }

    // 同一调用内同名概念去重（recordExtraction 靠 upsert 幂等；证据的唯一键是 (eventId, evidenceKey)）
    const seenInCall = new Set<string>();
    // 无会话的旧路径仍批量落证据（其 id 含时间戳+序，不参与并发幂等门）
    const legacyEvidenceRows: Array<{
      id: string; eventId: string; evidenceKey: string; userId: string;
      pathId: string | null; sessionId: string | null; evidenceType: string;
      payload: string; confidence: number; occurredAt: Date;
    }> = [];

    // 事务内写入时，概念身份提前解析（注册表读写放到事务外，避免与 SQLite 单写锁互等）。
    const resolvedConceptIds = new Map<string, string | null>();
    if (sessionId) {
      for (const item of items) {
        if (!item?.name || !String(item.name).trim()) continue;
        const normKey = normalizeConceptKey(item.name);
        if (!normKey || isPlaceholderConceptKey(normKey) || resolvedConceptIds.has(normKey)) continue;
        resolvedConceptIds.set(
          normKey,
          await resolveConceptIdSafe(
            userId,
            String(item.name).trim(),
            pathId,
            typeof item.kcId === 'string' && item.kcId.trim() ? item.kcId.trim() : null,
          ),
        );
      }
    }

    const applyItems = async (db: MemoryTraceDb) => {
      for (const item of items) {
        if (!item?.name || !String(item.name).trim()) continue;
        const normKey = normalizeConceptKey(item.name);
        // #109：占位键连证据行也不落（证据的 conceptKey 会被下游当作概念身份回源）。
        if (isPlaceholderConceptKey(normKey)) {
          logger.warn('[memory-trace] 占位概念键被丢弃（不落证据行）', { site: 'recordSessionOutcome', conceptKey: String(item.name).slice(0, 60) });
          continue;
        }
        const conceptKey = String(item.name).trim();
        // D4-03：证据键与确定性 id 统一用归一化键（与 recordExtraction 的 trace 键同口径）；
        // raw 名保留在 payload.conceptKey 以便展示/追溯，历史 raw-key 行由上方预查归一化兼容。
        const evidenceKey = `session:outcome:${normKey}`;
        const skipEvidence = options.skipEvidence === true;
        // 跳过证据（复习课）时同样视为「已有证据」：避免误走首次写入的 FSRS/提取计数。
        let alreadyCountedInSession = skipEvidence
          || (!!sessionId && existingOutcomeKeys.has(normKey))
          || seenInCall.has(normKey);
        let evidenceWriteFailed = false;
        seenInCall.add(normKey);
        const { masteryScore, stability } = mapKnowledgeStatusToMastery(item.status, item.progress, calibrationBias);
        // 证据门 + 会话内 FSRS 幂等：只有「本会话首次落证据」的那次写入推进 FSRS。
        // D3-03：skipFsrs（复习课）时显式不取评级 → 不传 fsrsGrade、不写 FSRS 四元组、不 +extractionCount。
        const provisionalGrade = options.skipFsrs ? null : fsrsGradeFromOutcome(item.status, item.progress);
        if (!skipEvidence) {
          if (sessionId) {
            // 并发幂等门（2026-12-02）：确定性证据 id 先插，插成功者才计数/推进 FSRS；
            // P2002 = 另一个并发收束已插过 → 本次只更新掌握度。此前「先查后写」在并发下
            // 双方都查不到证据，各自 +1 extractionCount 并各推进一次 FSRS。
            if (!alreadyCountedInSession) {
              try {
                await db.learner_evidence.create({
                  data: {
                    id: `lev_out_${sessionId}_${normKey}`,
                    eventId: outcomeEventId,
                    evidenceKey,
                    userId,
                    pathId: pathId ?? null,
                    sessionId,
                    evidenceType: 'session:outcome',
                    payload: JSON.stringify({
                      conceptKey,
                      status: item.status,
                      progress: item.progress,
                      masteryScore,
                      fsrsGrade: provisionalGrade,
                      calibrationBias,
                      source,
                      // #94：稳定键随证据留痕（可回溯"这条掌握度是按哪个 KC 锚定的"）
                      ...(typeof item.kcId === 'string' && item.kcId.trim() ? { kcId: item.kcId.trim() } : {}),
                    }),
                    confidence: 0.6,
                    occurredAt: at,
                  },
                });
              } catch (error) {
                if ((error as { code?: string })?.code === 'P2002') {
                  alreadyCountedInSession = true;
                } else {
                  // 普通写库失败时跳过 FSRS 推进与提取计数：否则事务提交后没有证据，
                  // 串行重试会再次进入分支并重复推进 FSRS。
                  evidenceWriteFailed = true;
                  logger.warn('[memory-trace] session:outcome 证据落库失败，跳过本次 FSRS 推进与提取计数', {
                    userId,
                    sessionId,
                    conceptKey,
                    error: error instanceof Error ? error.message : String(error),
                  });
                }
              }
            }
          } else if (!legacyEvidenceRows.some((row) => row.evidenceKey === evidenceKey)) {
            legacyEvidenceRows.push({
              id: `lev_out_${at.getTime()}_${normKey.slice(0, 32)}_${legacyEvidenceRows.length}`,
              eventId: outcomeEventId,
              evidenceKey,
              userId,
              pathId: pathId ?? null,
              sessionId: null,
              evidenceType: 'session:outcome',
              payload: JSON.stringify({
                conceptKey,
                status: item.status,
                progress: item.progress,
                masteryScore,
                fsrsGrade: provisionalGrade,
                calibrationBias,
                source,
                ...(typeof item.kcId === 'string' && item.kcId.trim() ? { kcId: item.kcId.trim() } : {}),
              }),
              confidence: 0.6,
              occurredAt: at,
            });
          }
        }
        const shouldAdvanceFsrs = !options.skipFsrs && !alreadyCountedInSession && !evidenceWriteFailed;
        const fsrsGrade = shouldAdvanceFsrs ? provisionalGrade : null;
        await this.recordExtraction({
          userId,
          conceptKey,
          label: String(item.name).trim(),
          masteryScore,
          stability,
          source,
          pathId,
          // 同会话重复回合或证据落库失败时，只更新掌握度，不再累计“提取次数”或重复推进 FSRS
          countExtraction: shouldAdvanceFsrs,
          // #94 写入侧稳定键：看板项带的 kcId 一路带到记录提取（缺失即不写键，回落文本名）
          ...(typeof item.kcId === 'string' && item.kcId.trim() ? { kcId: item.kcId.trim() } : {}),
          // 事务内已预解析身份，直接复用（避免事务里再写注册表）
          ...(sessionId && resolvedConceptIds.has(normKey)
            ? { resolvedConceptId: resolvedConceptIds.get(normKey)! }
            : {}),
          // 键存在性即语义：无证据或重复 outcome 时不写 fsrsGrade 键（保留既有 FSRS 排期）
          ...(fsrsGrade !== null ? { fsrsGrade } : {}),
        }, db);
        count += 1;
      }
    };

    if (sessionId) {
      // 证据落库 + 痕迹更新收进同一事务：先写证据拿到 SQLite 写锁，后到的事务会卡在
      // 唯一键上（或等前者提交后再读到新痕迹），并发收束不再各算一次。
      await prisma.$transaction(async (tx) => applyItems(tx), { maxWait: 5000, timeout: 15000 });
    } else {
      await applyItems(prisma);
    }

    if (legacyEvidenceRows.length > 0) {
      try {
        // 幂等键控（2026-10-13 真机实锤）：证据 id 是确定性构造（at+conceptKey+序），同一会话
        // 结果被重处理（restart-learning 复活后续跑/重放）时部分 id 已存在。此前**一条冲突会让
        // createMany 整批失败**（8 条证据静默全丢，只留一条 warn），新概念的证据被旧冲突连坐。
        // 先剔除已存在的 id 再插，保住「已存在=跳过、新证据=落库」的语义。
        const existing = await prisma.learner_evidence.findMany({
          where: { id: { in: legacyEvidenceRows.map((row) => row.id) } },
          select: { id: true },
        });
        const existingIds = new Set(existing.map((row) => row.id));
        const fresh = legacyEvidenceRows.filter((row) => !existingIds.has(row.id));
        if (fresh.length > 0) {
          await prisma.learner_evidence.createMany({ data: fresh });
        }
        if (fresh.length < legacyEvidenceRows.length) {
          logger.info('[memory-trace] session:outcome 证据去重（已存在跳过）', {
            userId,
            skipped: legacyEvidenceRows.length - fresh.length,
            inserted: fresh.length,
          });
        }
      } catch (error) {
        logger.warn('[memory-trace] session:outcome 证据落库失败（不阻断痕迹回写）', {
          userId,
          rows: legacyEvidenceRows.length,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return count;
  }

  /** 惰性检查：返回当前到期的复习痕迹（保留率升序，最紧急在前） */
  async getDueTraces(
    userId: string,
    options: {
      retentionTargetDays?: number;
      retentionThreshold?: number;
      now?: Date;
      limit?: number;
    } = {},
  ): Promise<Array<{
    conceptKey: string;
    label: string | null;
    masteryScore: number;
    stability: MemoryStability;
    lastSeenAt: Date | null;
    extractionCount: number;
    retention: number;
    intervalDays: number;
    reason: 'below-threshold' | 'interval-elapsed' | 'never-seen' | 'not-due';
    pathId: string | null;
  }>> {
    const now = options.now ?? simulatedNowOr();
    const retentionTargetDays = Number.isFinite(options.retentionTargetDays)
      ? (options.retentionTargetDays as number)
      : DEFAULT_RETENTION_TARGET_DAYS;
    const threshold = Number.isFinite(options.retentionThreshold)
      ? clamp01(options.retentionThreshold!)
      : DEFAULT_RETENTION_THRESHOLD;
    const limit = Number.isInteger(options.limit) && (options.limit as number) > 0 ? options.limit : 20;

    // 断链修复 P0-6：优先 SQL 直查 dueAt <= now（物化到期），解决全表扫；
    // 老数据（dueAt 为 null）在下方按 FSRS 保留率跌破阈值惰性判定，而非 SQL 物化到期。
    const [materialized, legacy] = await Promise.all([
      prisma.memory_traces.findMany({
        // KT 幽灵痕（source=kt-estimate、extractionCount=0）即使已 seed dueAt，
        // 也从未被真正提取过，不得进入复习队列（否则学习者会看到「没学过却该复习」）。
        where: { userId, dueAt: { lte: now }, extractionCount: { gt: 0 } },
        orderBy: { dueAt: 'asc' },
      }),
      prisma.memory_traces.findMany({
        // 同一道防线覆盖惰性判定分支：从未提取的 KT 幽灵痕不参与到期复习。
        where: { userId, dueAt: null, extractionCount: { gt: 0 } },
        orderBy: { lastSeenAt: 'desc' },
      }),
    ]);

    const due = [
      ...materialized.map((trace) => ({
        conceptKey: trace.conceptKey,
        label: trace.label,
        masteryScore: trace.masteryScore,
        stability: trace.stability as MemoryStability,
        lastSeenAt: trace.lastSeenAt,
        extractionCount: trace.extractionCount,
        retention: fsrsRetentionOfTrace(trace, now),
        intervalDays: fsrsIntervalDaysOfTrace(trace),
        reason: 'interval-elapsed' as const,
        pathId: trace.pathId ?? null,
      })),
      ...legacy
        .map((trace) => {
          const retention = fsrsRetentionOfTrace(trace, now);
          if (!trace.lastSeenAt) return null; // never-seen：从未提取不判到期
          if (retention >= threshold) return null; // 保留率未跌破阈值
          return {
            conceptKey: trace.conceptKey,
            label: trace.label,
            masteryScore: trace.masteryScore,
            stability: trace.stability as MemoryStability,
            lastSeenAt: trace.lastSeenAt,
            extractionCount: trace.extractionCount,
            retention,
            intervalDays: fsrsIntervalDaysOfTrace(trace),
            reason: 'below-threshold' as const,
            pathId: trace.pathId ?? null,
          };
        })
        .filter((item): item is NonNullable<typeof item> => item !== null),
    ]
      .sort((a, b) => a.retention - b.retention)
      .slice(0, limit);

    return due;
  }

  /** 保留率快照（读取时计算，不落库） */
  async getRetentionSnapshot(
    userId: string,
    now: Date = simulatedNowOr(),
  ): Promise<Array<{
    conceptKey: string;
    label: string | null;
    masteryScore: number;
    stability: MemoryStability;
    lastSeenAt: Date | null;
    extractionCount: number;
    retention: number;
  }>> {
    const traces = await prisma.memory_traces.findMany({
      where: { userId },
      orderBy: { lastSeenAt: 'desc' },
    });
    return traces.map((trace) => ({
      conceptKey: trace.conceptKey,
      label: trace.label,
      masteryScore: trace.masteryScore,
      stability: trace.stability as MemoryStability,
      lastSeenAt: trace.lastSeenAt,
      extractionCount: trace.extractionCount,
      retention: fsrsRetentionOfTrace(trace, now),
    }));
  }

  async getTrace(userId: string, conceptKey: string, db: MemoryTraceDb = prisma) {
    const key = normalizeConceptKey(conceptKey);
    if (!key) return null;
    return db.memory_traces.findUnique({
      where: { userId_conceptKey: { userId, conceptKey: key } },
    });
  }

  /**
   * θ−d 知识状态 EMA：将 teaching-turn 的 ktEstimate.conceptMastery 以 α=0.2 滑动平均
   * 累积进 memory_traces.ktMasteryEma（跨会话知识状态的确定性通道，替代每轮 LLM 独立估计）。
   * 只更新 ktMasteryEma，不触碰 extractionCount/lastSeenAt/FSRS 状态（不干扰复习调度）。
   *
   * 概念键控：同样走 resolveConceptIdSafe 的键控契约——解析成功 → update 补齐 conceptId /
   * create 直接落；解析失败 → 「未挂靠」（create 落 null、update 不触碰既有值）。
   * #94：item.kcId（模型回填的稳定键）优先锚定，未命中回落 conceptKey 文本名。
   */
  async applyKtEstimate(
    userId: string,
    items: Array<{ conceptKey: string; kcId?: string | null; mastery: number; evidence?: string | null }>,
    pathId: string | null = null,
  ): Promise<void> {
    if (!items || items.length === 0) return;
    const ALPHA = 0.2;
    const now = simulatedNowOr();
    for (const item of items) {
      const key = normalizeConceptKey(item.conceptKey);
      if (!key) continue;
      // #109：占位键既不建痕也不建概念（模型把路径骨架序号回填进 ktEstimate 的历史缺口）。
      if (isPlaceholderConceptKey(key)) {
        logger.warn('[memory-trace] 占位概念键被丢弃（ktEstimate 不建痕/不建概念）', { site: 'applyKtEstimate', conceptKey: key });
        continue;
      }
      const mastery = Number.isFinite(item.mastery) ? Math.max(0, Math.min(1, item.mastery)) : null;
      if (mastery === null) continue;
      // #133（2026-10-22）：模型自报证据窗随 EMA 落库（此前在 engine 已被丢弃，检查器
      // 只能拿二手转述核对）。与 ktMasteryEma 同口径=只留最新一次估计的证据，不累积历史。
      const evidence = typeof item.evidence === 'string' && item.evidence.trim()
        ? item.evidence.trim().slice(0, 200)
        : null;
      const conceptId = await resolveConceptIdSafe(userId, key, pathId, item.kcId ?? null);
      const existing = await this.getTrace(userId, key);
      if (existing) {
        const prev = existing.ktMasteryEma ?? existing.masteryScore;
        const ema = Number.isFinite(prev) ? ALPHA * mastery + (1 - ALPHA) * (prev as number) : mastery;
        // KT 幽灵痕（extractionCount=0 且从未排程）补一次初始 FSRS 状态：
        // 此前这类行 fsrsStability/dueAt 均为 null，既不在任何排程里、首次真实提取时
        // 也只能回退 fsrsStateFromLegacy 代理。只补空值——已排程的痕迹一律不动，
        // 不覆盖真实复习算出的间隔。
        const isUnscheduledGhost = (Number(existing.extractionCount) || 0) === 0
          && (existing.fsrsStability === null || existing.fsrsStability === undefined);
        const ghostSeed = isUnscheduledGhost ? this.seedKtInitialSchedule(mastery, now) : null;
        await prisma.memory_traces.updateMany({
          where: { userId, conceptKey: key },
          data: {
            ktMasteryEma: ema,
            ...(conceptId !== null ? { conceptId } : {}),
            ktEvidence: evidence,
            ...(ghostSeed ?? {}),
          },
        });
      } else {
        // 无痕迹也记录 EMA（独立于 ACT-R/FSRS 调度的知识状态通道）。
        // #59/#60 第 3 条：masteryScore 不再硬编码 0.3（会把「没学过」冒充成「学过一半」，
        // 并被 fragile 判定当成低分证据）——落 KT 估计值本身；extractionCount=0 仍如实标着
        // 「从未提取」，读侧据此把他当幽灵痕排除在掌握聚合外。
        // 2026-10-21：幽灵痕同样写入初始 FSRS 状态与 dueAt（估算即排程基线），
        // 但 extractionCount 保持 0——复习队列仍只收「真正提取过」的点。
        const initialSchedule = this.seedKtInitialSchedule(mastery, now);
        await prisma.memory_traces.create({
          data: {
            id: `mt_${now.getTime()}_${Math.random().toString(36).slice(2, 10)}`,
            userId,
            conceptKey: key,
            conceptId,
            masteryScore: mastery,
            stability: 'unknown',
            ktMasteryEma: mastery,
            ktEvidence: evidence,
            extractionCount: 0,
            source: 'kt-estimate',
            pathId,
            ...initialSchedule,
          },
        });
      }
    }
  }

  /**
   * 为 KT 估算痕迹生成初始 FSRS 排程（纯确定性，无 LLM）：
   * stability = mastery × 10 天（下限 1 天，fsrsStateFromLegacy 口径），difficulty 中性 5，
   * reps/lapses 从 0 起；dueAt 走与 recordExtraction 相同的活跃窗口锚定。
   */
  private seedKtInitialSchedule(mastery: number, now: Date): {
    fsrsStability: number; fsrsDifficulty: number; fsrsLapses: number; fsrsReps: number; dueAt: Date;
  } {
    const initial = fsrsStateFromLegacy(mastery, 0, now);
    const rawDue = new Date(now.getTime() + initial.stability * DAY_MS);
    return {
      fsrsStability: initial.stability,
      fsrsDifficulty: initial.difficulty,
      fsrsLapses: initial.lapses,
      fsrsReps: initial.reps,
      dueAt: this.snapToActiveWindow(rawDue, now, false),
    };
  }

  // 注：复习结果的 FSRS 写入自 2026-09-17 起是**单一写入者** = `ReviewCompletedConsumer`
  // （含误解干扰 ×0.85）。此前的 `bumpReviewInterval` 已删除：它与 `recordExtraction(fsrsGrade)`
  // 在同一条收束路径上把同一成绩应用两次，再叠加事件消费者 → 间隔被过度拉长、计数重复自增。
}

/** 管理端「记忆痕迹」列表查询参数（memory-traces 路由下沉） */
export interface AdminMemoryTraceListQuery {
  userId?: string;
  includeVirtual: boolean;
  /** 测试视角：只看虚拟学习者 + 测试/审计账号（优先于 includeVirtual 的排除逻辑） */
  testOnly?: boolean;
  limit: number;
}

/**
 * 管理端「记忆痕迹」列表：默认排除虚拟学习者。
 *
 * memory_traces.userId 是纯字符串列、无 user 关系，不能写 where: { user: {...} }（Prisma 直接抛错 → 500）。
 * 默认排除虚拟学习者：先取虚拟 id 集合，再用 userId.notIn；与指定 userId 用 AND 组合（避免键覆盖）。
 */
export async function listAdminMemoryTraces(query: AdminMemoryTraceListQuery) {
  /* 测试视角（2026-10-10 用户拍板「真实/测试」互斥视角）：testOnly=true 时只看
     虚拟学习者 + 测试/审计账号的痕迹（正向 in，判据同源 findTestAccountUserIds） */
  let testOnlyIds: string[] | null = null;
  if (query.testOnly) {
    testOnlyIds = await findTestAccountUserIds();
  }
  const virtualIds = query.includeVirtual
    ? []
    : (await prisma.users.findMany({
        where: { isVirtualLearner: true },
        select: { id: true },
      })).map((u) => u.id);

  return prisma.memory_traces.findMany({
    where: {
      AND: [
        ...(query.userId ? [{ userId: query.userId }] : []),
        ...(testOnlyIds
          ? [testOnlyIds.length ? { userId: { in: testOnlyIds } } : { userId: { in: ['__none__'] } }]
          : virtualIds.length
            ? [{ userId: { notIn: virtualIds } }]
            : []),
      ],
    },
    orderBy: { updatedAt: 'desc' },
    take: query.limit,
    select: {
      id: true,
      userId: true,
      conceptKey: true,
      label: true,
      masteryScore: true,
      stability: true,
      extractionCount: true,
      lastSeenAt: true,
      fsrsStability: true,
      fsrsDifficulty: true,
      fsrsLapses: true,
      fsrsReps: true,
      ktMasteryEma: true,
      dueAt: true,
      updatedAt: true,
    },
  });
}

/** 默认复习目标保留时间（天）：路径跨度的保守估计，调用方可按路径时长覆盖 */
export const DEFAULT_RETENTION_TARGET_DAYS = 7;

export const memoryTraceService = new MemoryTraceService();
