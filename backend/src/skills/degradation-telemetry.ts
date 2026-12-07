/**
 * 降级遥测（Wave1 · Track A 共享接口）
 *
 * 背景：项目里大量 `catch { return null/[]/{} }` 的"静默失败"——下游把缺失当"存在但未知"
 * 继续推理，产出看起来自信、实际失真的结论（虚拟链路尤其明显：画像/到期线索读不到时
 * 记忆快照静默变空，被当成"这个人没有记忆"）。
 *
 * 约定：**允许降级，不允许未打标的降级**。任何"读取失败→保底值"的位置都必须过这里，
 * 产出结构化遥测（供日志、health-center、DNR 统计消费）。
 *
 * 持久化（2026-10-08 止血挖掘模式②）：事件落 dev.db `degradation_events`（惰性建表、
 * fire-and-forget、失败静默退化为日志+进程内计数）——进程内 Map 只作即热快照，
 * 历史回看走 DB（audit-degradation-rate.ts --db）。
 *
 * 注意：本文件由 Track A 维护；Track B 只读引用，不要在本文件里加 Track B 的领域逻辑。
 */
import { logger } from '../utils/logger';
import prisma from '../config/database';

export type DegradationFaultCategory =
  | 'NETWORK_TIMEOUT'
  /**
   * 模型输出的**结构**不合契约（缺字段/类型不对/JSON 解析失败等），属于模型侧格式问题。
   *
   * 2026-12-05 拆分：此前这个类别被当成万能筐，装了 480 条业务判定（掌握度降档、板书指代
   * 落空、建议剥离、看板跳过刷新…）。后果是「哪条规则在改数据」在台账上查不出来——所有
   * 改动同名。现在业务判定一律用下面各自的类别；本类别只留真正的结构违约。
   */
  | 'SCHEMA_VIOLATION'
  | 'RATE_LIMITED'
  | 'UPSTREAM_EMPTY'
  | 'DB_READ_FAILED'
  /** 写入失败（与读失败分开记：丢的是已经发生的学习证据，不是一次查询） */
  | 'DB_WRITE_FAILED'
  | 'PARSE_FAILED'
  | 'MODEL_ARITHMETIC_MISMATCH'
  /** 回复/板面元素指认在当轮板面上找不到（看板指代落空、无板却指板、位置越界） */
  | 'MODEL_BOARD_REFERENCE_MISMATCH'
  /** 正文出了一道选择题却没有随文给选项/材料，或检查点缺选项（不可作答的题） */
  | 'MODEL_QUESTION_UNFURNISHED'
  /** 学员已实质作答，教师却原样重复同一问句（不推进的原地打转） */
  | 'MODEL_QUESTION_REPEATED'
  /** 收束把知识点标成 mastered，但课内负证据（判错/跳过/误解命中）与它相悖 */
  | 'WRAPUP_MASTERY_CONTRADICTED'
  /** 收束把知识点标成 mastered，但课内没有任何独立正面证据（复述/零证据/单例通过） */
  | 'WRAPUP_MASTERY_UNSUPPORTED'
  /** 收束的建议/行动计划里带问题指控，但整节课零负证据（无据可挂的假批评） */
  | 'WRAPUP_ADVICE_UNFOUNDED'
  /** 收束引用了输入未提供的记忆保持率数值（无数据支撑的量化断言） */
  | 'WRAPUP_RETENTION_UNSUPPORTED'
  /** 看板变体刷新只由「新数字」触发，而教师回复仍指旧板面内容（跳过刷新以免画面与话术打架） */
  | 'BOARD_REFRESH_STALE_OVERLAP'
  /** 锚点候选被跳过（时间戳域不匹配等）——留痕用，非模型错误 */
  | 'ANCHOR_CANDIDATE_SKIPPED'
  /** 检查点被抑制：连续回忆型 / 与上一题重复 / 简答带选项需降级 */
  | 'CHECKPOINT_SUPPRESSED'
  /** 模型输出被确定性规则改写（板书行列称谓按标签改回、补裁决首句等）——留痕用，非模型错误 */
  | 'MODEL_OUTPUT_REWRITTEN'
  /** 模型把答案键（expectedKeywords 要点）写进了学生可见文本（题干/选项/hint/reply）——照抄即可骗过判分 */
  | 'MODEL_ANSWER_LEAK'
  /** 简答答案键要点本身不具判分力（组内所有写法都过短，任何作答都能命中）——留着就是假判分 */
  | 'MODEL_ANSWER_KEY_WEAK'
  /** 新检查点在展示前缺少可用答案键（选择题无 correctOptionIds / id 不在 options 内）——丢弃该题，避免不可判分的题上屏 */
  | 'MODEL_ANSWER_KEY_MISSING'
  /** 检查点题面要求判断「下面哪句/哪项」却没有给出选项/材料（2026-12-04 深测 P0-2）——丢弃该题，避免不可作答的卡上屏 */
  | 'MODEL_CHECKPOINT_MISSING_OPTIONS'
  /** 代码判错且未共享答案键的回合，回复却指认了「正确答案」（自相矛盾/提前泄题，2026-12-04 深测 P0-1） */
  | 'MODEL_CONTRADICTED_ANSWER_CLAIM'
  /** 代码裁决判错的作答回合，老师回复仍出现肯定语（话术与判分脱钩，拍板 #5 切口1） */
  | 'MODEL_AFFIRMATION_MISMATCH'
  /** 失败检查点概念的**后续回合**（非提交轮）仍出现肯定语（#84 实证；提交轮口径见 MODEL_AFFIRMATION_MISMATCH） */
  | 'MODEL_AFFIRMATION_AFTER_FAILED_CHECKPOINT'
  /** 代码裁决判对、老师回复却否定作答（2026-10-28 f3 实拍：答案键 A / 学生选 A / 仍说「这道不对」） */
  | 'MODEL_NEGATION_ON_PASSED_CHECKPOINT'
  /** 内容去重删课留痕（2026-11-08）：跨阶段近似标题任务被删时不再只进 logger，全量落台账可查询 */
  | 'CONTENT_DEDUP_DROPPED'
  /**
   * Path 语义守卫的线上观测留痕（2026-12-07）：伪课/文书生产/动作族重复/题面叙事等中文词表判定
   * **不再触发重试**，只落账供离线评审与样本回流（同类语义判定交给 eval-task-design-fields 的 SOFT Judge）。
   */
  | 'PATH_SEMANTIC_GUARD_OBSERVED'
  | 'UNKNOWN';

export type DegradationSeverity = 'P1_CRITICAL' | 'P2_DEGRADED' | 'P3_NOTICE';

export interface DegradationTelemetry {
  /** 发生模块，如 'virtual-lab/learner-memory' */
  source: string;
  faultCategory: DegradationFaultCategory;
  severity: DegradationSeverity;
  /** 受损的数据维度/字段 */
  impactedDimensions: string[];
  /** 实际保底动作，如 'return-empty-snapshot' */
  mitigationApplied: string;
  rootCauseMessage?: string | null;
  at: string; // ISO
}

/** 进程内即热计数（按 source 聚合）；持久化与历史回看见下方落库段。 */
const counters = new Map<string, number>();

/** 记录一次降级：结构化日志 + 进程内计数 + **落库**（可回看、可跨进程聚合），返回补全 `at` 的遥测对象。 */
export function recordDegradation(fault: Omit<DegradationTelemetry, 'at'>): DegradationTelemetry {
  const record: DegradationTelemetry = {
    ...fault,
    rootCauseMessage: typeof fault.rootCauseMessage === 'string' ? fault.rootCauseMessage.slice(0, 500) : fault.rootCauseMessage ?? null,
    at: new Date().toISOString(),
  };
  counters.set(record.source, (counters.get(record.source) ?? 0) + 1);
  logger.warn('[degradation] 降级已记录', {
    source: record.source,
    faultCategory: record.faultCategory,
    severity: record.severity,
    impactedDimensions: record.impactedDimensions,
    mitigationApplied: record.mitigationApplied,
    rootCauseMessage: record.rootCauseMessage,
  });
  if (!isTestRuntime()) persistDegradationEvent(record);
  return record;
}

/**
 * 测试运行时不落库（2026-10-23 走查实证）：
 * 套件会用 mock 抛 `db down` / `boom` 触发降级分支，但 `recordDegradation` 写的是
 * **真实 dev.db**（jest 未隔离 DATABASE_URL）——跑完全量测试后健康中心会出现
 * 「运行时降级事件」幽灵异常，新部署运营者会被误导。内存计数与结构化日志照常保留，
 * 供测试断言；只有持久化被跳过。与 material-quality-gate 的 JEST_WORKER_ID 双保险同口径。
 */
function isTestRuntime(): boolean {
  return process.env.NODE_ENV === 'test' || Boolean(process.env.JEST_WORKER_ID);
}

// ── 落库（2026-10-08 止血挖掘模式②：观测易失 → 持久化）─────────────────────────
// 进程内 Map 重启清零、多实例不可见（模块头注释自认「无指标基建的最小可观测手段」）。
// 落库纪律：遥测**绝不**因自身的存储失败而影响业务调用方——建表与写入全部
// fire-and-forget + 吞错（写不进去时行为退化为原状：日志+进程内计数）。
let tableReady: Promise<void> | null = null;

function ensureDegradationTable(): Promise<void> {
  if (!tableReady) {
    tableReady = (async () => {
      await prisma.$executeRaw`CREATE TABLE IF NOT EXISTS degradation_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        source TEXT NOT NULL,
        faultCategory TEXT NOT NULL,
        severity TEXT NOT NULL,
        impactedDimensions TEXT,
        mitigationApplied TEXT,
        rootCauseMessage TEXT,
        at TEXT NOT NULL,
        createdAt INTEGER NOT NULL
      )`;
      await prisma.$executeRaw`CREATE INDEX IF NOT EXISTS idx_degradation_events_source_at ON degradation_events(source, createdAt)`;
      await prisma.$executeRaw`CREATE INDEX IF NOT EXISTS idx_degradation_events_category ON degradation_events(faultCategory)`;
    })().catch((error) => {
      // 建表失败：放弃本次落库并复位，下次事件重试
      tableReady = null;
      throw error;
    });
  }
  return tableReady;
}

function persistDegradationEvent(record: DegradationTelemetry): void {
  void ensureDegradationTable()
    .then(() => prisma.$executeRaw`INSERT INTO degradation_events
      (source, faultCategory, severity, impactedDimensions, mitigationApplied, rootCauseMessage, at, createdAt)
      VALUES (${record.source}, ${record.faultCategory}, ${record.severity},
              ${JSON.stringify(record.impactedDimensions ?? [])}, ${record.mitigationApplied},
              ${record.rootCauseMessage}, ${record.at}, ${Date.now()})`)
    .catch(() => {
      /* 遥测落库失败静默：进程内计数与结构化日志仍在（退化即原状） */
    });
}

/** 供 health-center / DNR 脚本读取的进程内计数快照（按 source 聚合）。 */
export function snapshotDegradationCounters(): Record<string, number> {
  return Object.fromEntries(counters);
}

/** 历史降级事件回看（DB 口径；表空/查询失败返回 null，由调用方回退日志口径）。 */
export async function readDegradationEvents(sinceMs: number): Promise<Array<{
  source: string;
  faultCategory: string;
  severity: string;
  mitigationApplied: string;
  rootCauseMessage: string | null;
  at: string;
}> | null> {
  try {
    await ensureDegradationTable();
    const rows = await prisma.$queryRaw<Array<{
      source: string; faultCategory: string; severity: string;
      mitigationApplied: string; rootCauseMessage: string | null; at: string;
    }>>`SELECT source, faultCategory, severity, mitigationApplied, rootCauseMessage, at
        FROM degradation_events WHERE createdAt >= ${sinceMs} ORDER BY createdAt DESC LIMIT 5000`;
    return rows;
  } catch {
    return null;
  }
}

/** 仅测试用：清空计数。 */
export function resetDegradationCounters(): void {
  counters.clear();
}

/** 便捷构造：把 error 归一成可读消息。 */
export function degradationCause(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
