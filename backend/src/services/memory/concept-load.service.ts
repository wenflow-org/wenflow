/**
 * ConceptLoadService（单概念认知负担 · 档位缓存）
 *
 * 背景：`estimateConceptLoad` 原本用正则 + 系数猜"这条名字是不是技能簇/过程型"——
 * 但它判不准语义（`A、B` 可能是并列，也可能是修饰；"流程"字样不等于真要多步检索）。
 * 按 doc/architecture/LEARNER_STATE_AND_EVALUATION.md 的分工，把**档位判断**交给 LLM、**数值权重**仍由代码
 * 公式给（LLM 不自报分数），因此这里是「范式 A：LLM 出观测 + 代码算数值」的第二个落地。
 *
 * 两种来源并存，调用方无需关心：
 * - `source: 'llm'`：`profile-concept-load` 判定的 granularity / knowledgeType / difficultyBand
 * - 缺档位（LLM 不可用、超时、新概念还没判）→ 回落到 `estimateConceptLoad` 的正则版
 *
 * 缓存：按用户落 `learner_projections(scope=concept-load)`。**按用户而不是全局**是有意的——
 * 同一个名字对新手是技能簇、对熟手只是一个词，负担本来就依赖学习者；顺带避免每节课重复烧 token。
 */
import prisma from '../../config/database';
import { logger } from '../../utils/logger';
import { BackgroundTaskRejectedError, startBackgroundTask } from '../jobs/background-task-tracker.service';
import { executeSkillWithResult, auxSkillDefinitionMap } from '../../skills';
import { normalizeConceptKey } from './memory-trace.service';
import { now as clockNow } from '../../core/clock';
import {
  registerJudge,
  runJudge,
  type DecisionCallOptions,
  type DecisionRequest,
  type DecisionResponse,
  type JudgeDefinition,
  type JudgeResponseLike,
} from '../decision';
import { gateVerdict, recordGateTelemetry } from '../gates';

/** 单次 LLM 判定的概念数上限（控成本与输出长度） */
export const MAX_JUDGE_BATCH = 30;
/** 档位缓存有效期（天）：概念语义不常变，长 TTL；过期只是重新判一次 */
export const PROFILE_TTL_DAYS = 90;
/**
 * 关键路径上的判定超时（毫秒）。实测一次判定 20–40s，直接 await 会把开课拖到一分钟，
 * 因此关键路径超时即降级到规则版；真正的判定由课后 `warmInBackground` 预热（下节课命中缓存）。
 */
export const JUDGE_TIMEOUT_MS = 8000;
/** 课后预热的超时（毫秒）：off critical path，允许跑满，别把正要拿的结果掐掉 */
export const WARM_TIMEOUT_MS = 120_000;
export const CONCEPT_LOAD_PROJECTION_SCOPE = 'concept-load';
export const CONCEPT_LOAD_KEY_PREFIX = 'concept-load-profiles-v1';

export type ConceptGranularity = 'atomic' | 'cluster';
export type ConceptKnowledgeType = 'factual' | 'conceptual' | 'procedural' | 'metacognitive';
export type ConceptDifficultyBand = 'low' | 'medium' | 'high' | 'unknown';

export interface ConceptLoadProfile {
  /** 归一化后的概念键（与 memory_traces 的 conceptKey 归一化口径一致） */
  conceptKey: string;
  /** 原始展示名（LLM 看到的原文） */
  label: string;
  granularity: ConceptGranularity;
  knowledgeType: ConceptKnowledgeType;
  difficultyBand: ConceptDifficultyBand;
  rationale: string;
  source: 'llm';
  judgedAt: string;
}

export interface ConceptLoadCache {
  schemaVersion: 'concept-load-profiles-v1';
  generatedAt: string;
  profiles: Record<string, ConceptLoadProfile>;
}

/** 档位 → 负担因子（**只有惩罚、没有奖励**：不因模型乐观而扩张温故额度） */
export const GRANULARITY_FACTOR = 1.5;
export const PROCEDURAL_FACTOR = 1.5;
export const HARD_FACTOR = 1.3;

export interface SkillCallResult {
  success: boolean;
  output?: unknown;
  error?: { code?: string; message?: string } | null;
}

export interface LoadDeps {
  findTraceKeys: (userId: string) => Promise<string[]>;
  readCache: (projectionKey: string) => Promise<{ payload: string } | null>;
  writeCache: (args: Record<string, unknown>) => Promise<unknown>;
  callSkill: (input: Record<string, unknown>) => Promise<SkillCallResult>;
  /** 可选决策模型快路径（缺省走 judgeConceptLoadByDecisionModel；未配置/失败返回 null 回退 callSkill） */
  callDecision?: (batch: string[], now: Date, timeoutMs: number) => Promise<Record<string, ConceptLoadProfile> | null>;
}

const DECISION_CHUNK_SIZE = 8;

interface ConceptLoadJudgeInput {
  concepts: string[];
}

interface ConceptLoadJudgeEntry {
  conceptKey: string;
  granularity: string;
  knowledgeType: string;
  difficultyBand: string;
  confidences: number[];
}

const conceptLoadJudge: JudgeDefinition<ConceptLoadJudgeInput, ConceptLoadJudgeEntry[]> = {
  id: 'concept-load-decision',
  label: '概念负荷分类',
  stage: 'profile',
  description: '对新学概念的粒度、知识类型与难度带做批量分档。',
  policy: { timeoutMs: 8_000, failMode: 'open' },
  buildRequest(input: ConceptLoadJudgeInput): DecisionRequest {
    const chunk = input.concepts;
    const questions: DecisionRequest['questions'] = {};
    const conceptList = chunk.map((label, idx) => `${idx}. ${label}`).join('\n');
    for (let i = 0; i < chunk.length; i += 1) {
      const label = chunk[i];
      questions[`c${i}_granularity`] = {
        type: 'choice',
        question: `概念「${label}」属于单一原子概念还是复合技能簇？`,
        criteria: {
          atomic: '单一、不可再拆分的原子知识点或术语',
          cluster: '包含多步骤、多子技能或复合关系的技能簇',
        },
      };
      questions[`c${i}_knowledge`] = {
        type: 'choice',
        question: `概念「${label}」的布鲁姆知识类型最接近哪一类？`,
        criteria: {
          factual: '事实性知识：术语、符号、具体事实',
          conceptual: '概念性知识：原理、模型、分类、因果关系',
          procedural: '程序性知识：操作步骤、算法流程、方法技能',
          metacognitive: '元认知知识：学习策略、自我监控与反思',
        },
      };
      questions[`c${i}_difficulty`] = {
        type: 'choice',
        question: `对一般学习者而言，概念「${label}」的独立提取与应用难度档位是？`,
        criteria: {
          low: '低难度：直观易记，单步即可提取应用',
          medium: '中等难度：需要一定理解或结合简单情境应用',
          high: '高难度：抽象度高、易混淆或需多步推理迁移',
          unknown: '仅凭名称无法可靠判断难度',
        },
      };
    }
    return {
      state: `请对以下待评估学习概念逐一判定粒度(granularity)、知识类型(knowledgeType)与难度档位(difficultyBand)：\n${conceptList}`,
      questions,
    };
  },
  parse(response: JudgeResponseLike, input: ConceptLoadJudgeInput): ConceptLoadJudgeEntry[] {
    const entries: ConceptLoadJudgeEntry[] = [];
    input.concepts.forEach((label, i) => {
      const g = response?.answers?.[`c${i}_granularity`];
      const k = response?.answers?.[`c${i}_knowledge`];
      const d = response?.answers?.[`c${i}_difficulty`];
      if (!g?.choice || !k?.choice || !d?.choice) return;
      entries.push({
        conceptKey: label,
        granularity: g.choice,
        knowledgeType: k.choice,
        difficultyBand: d.choice,
        confidences: [g.confidence, k.confidence, d.confidence]
          .filter((v): v is number => typeof v === 'number' && Number.isFinite(v)),
      });
    });
    return entries;
  },
};

registerJudge(conceptLoadJudge);

/**
 * 可选决策模型快路径（统一判定层）：
 * 把 20–40s 的 chat LLM 枚举判定拆成每批 ≤8 个概念的 3×choice（granularity / knowledgeType / difficultyBand）。
 * 未启用、未配置或任何异常一律返回 null，由调用方无缝回退到 `profile-concept-load`（或规则版）。
 */
export async function judgeConceptLoadByDecisionModel(
  batch: string[],
  now: Date,
  options: {
    timeoutMs?: number;
    decideImpl?: (
      request: DecisionRequest,
      callOptions?: DecisionCallOptions,
    ) => Promise<Pick<DecisionResponse, 'answers' | 'model' | 'provider'>>;
  } = {},
): Promise<Record<string, ConceptLoadProfile> | null> {
  if (batch.length === 0) return null;

  const startedAt = Date.now();
  const collected: Array<{
    conceptKey: string;
    granularity: string;
    knowledgeType: string;
    difficultyBand: string;
    rationale: string;
  }> = [];
  const confidences: number[] = [];

  try {
    for (let offset = 0; offset < batch.length; offset += DECISION_CHUNK_SIZE) {
      const chunk = batch.slice(offset, offset + DECISION_CHUNK_SIZE);
      const outcome = await runJudge<ConceptLoadJudgeInput, ConceptLoadJudgeEntry[]>(
        'concept-load-decision',
        { concepts: chunk },
        { timeoutMs: options.timeoutMs, decideImpl: options.decideImpl }
      );
      if (!outcome.ok || !outcome.value) {
        if (outcome.reason === 'observe' || outcome.reason === 'off') return null;
        const fb = outcome.reason === 'timeout'
          ? 'timeout'
          : outcome.reason === 'disabled'
            ? 'disabled'
            : outcome.reason === 'not-configured'
              ? 'not-configured'
              : 'error';
        recordGateTelemetry({
          ...gateVerdict({
            gate: 'concept-load-decision',
            action: 'pass',
            confidence: 0,
            fallback: fb,
            reason: fb === 'disabled' || fb === 'not-configured'
              ? fb
              : (outcome.error instanceof Error ? outcome.error.message.slice(0, 120) : String(outcome.error ?? outcome.reason)),
          }),
          latencyMs: Date.now() - startedAt,
        });
        return null;
      }
      for (const entry of outcome.value) {
        collected.push({
          conceptKey: entry.conceptKey,
          granularity: entry.granularity,
          knowledgeType: entry.knowledgeType,
          difficultyBand: entry.difficultyBand,
          rationale: 'decision-model',
        });
        confidences.push(...entry.confidences);
      }
    }

    const requested = new Map(batch.map((label) => [normalizeConceptKey(label), label]));
    const profiles = normalizeJudgedProfiles({ concepts: collected }, requested, now);
    if (Object.keys(profiles).length === 0) {
      recordGateTelemetry({
        ...gateVerdict({ gate: 'concept-load-decision', action: 'pass', confidence: 0, fallback: 'error', reason: 'empty-parsed-profiles' }),
        latencyMs: Date.now() - startedAt,
      });
      return null;
    }

    const avgConf = confidences.length > 0
      ? confidences.reduce((sum, v) => sum + v, 0) / confidences.length
      : 0.75;
    recordGateTelemetry({
      ...gateVerdict({ gate: 'concept-load-decision', action: 'pass', confidence: avgConf, reason: 'decision-ok' }),
      latencyMs: Date.now() - startedAt,
      hitCount: Object.keys(profiles).length,
    });
    return profiles;
  } catch (error) {
    recordGateTelemetry({
      ...gateVerdict({
        gate: 'concept-load-decision',
        action: 'pass',
        confidence: 0,
        fallback: 'error',
        reason: error instanceof Error ? error.message.slice(0, 120) : String(error),
      }),
      latencyMs: Date.now() - startedAt,
    });
    return null;
  }
}

const defaultDeps: LoadDeps = {
  findTraceKeys: async (userId) => {
    const rows = await prisma.memory_traces.findMany({
      where: { userId, extractionCount: { gt: 0 } },
      orderBy: [{ lastSeenAt: 'desc' }],
      take: 200,
      select: { conceptKey: true },
    });
    return rows.map((row) => row.conceptKey).filter(Boolean);
  },
  readCache: (projectionKey) => prisma.learner_projections.findUnique({
    where: { projectionKey },
    select: { payload: true },
  }),
  writeCache: (args) => prisma.learner_projections.upsert(
    args as unknown as Parameters<typeof prisma.learner_projections.upsert>[0],
  ),
  callSkill: (input) => executeSkillWithResult(auxSkillDefinitionMap['profile-concept-load'], input),
  callDecision: (batch, now, timeoutMs) => judgeConceptLoadByDecisionModel(batch, now, { timeoutMs }),
};

export function conceptLoadCacheKey(userId: string): string {
  return `${CONCEPT_LOAD_KEY_PREFIX}:${userId}`;
}

/**
 * 带超时的 skill 调用：超时/失败都当作"没有档位"（调用方回落规则版），
 * 不让一个慢网关把开课卡住（护栏：失败降级到规则，不阻塞主流程）。
 */
async function callSkillWithTimeout(
  call: () => Promise<SkillCallResult>,
  timeoutMs: number,
): Promise<SkillCallResult> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      call(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`CONCEPT_LOAD_TIMEOUT:${timeoutMs}`)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** 档位 → 负担因子文字（供 UI/测试核对来源，`llm:` 前缀区分规则版） */
export function profileFactors(profile: ConceptLoadProfile | null | undefined): string[] {
  if (!profile) return [];
  const factors: string[] = [];
  if (profile.granularity === 'cluster') factors.push('llm:cluster');
  if (profile.knowledgeType === 'procedural') factors.push('llm:procedural');
  if (profile.difficultyBand === 'high') factors.push('llm:hard');
  return factors;
}

/**
 * 档位 → 负担权重（**代码出数值**）。
 * 有档位时以 LLM 判断为准（它判的是语义，正则的那些误判正是要被替掉的），
 * 无档位才回落到规则版；两者都只有惩罚项，不因模型乐观而放宽温故额度。
 */
export function mapProfileToLoad(input: {
  profile?: ConceptLoadProfile | null;
  ruleLoad: number;
  ruleFactors: string[];
}): { load: number; factors: string[]; source: 'llm' | 'rule' } {
  const profile = input.profile;
  if (!profile) return { load: input.ruleLoad, factors: input.ruleFactors, source: 'rule' };
  let load = 1;
  if (profile.granularity === 'cluster') load *= GRANULARITY_FACTOR;
  if (profile.knowledgeType === 'procedural') load *= PROCEDURAL_FACTOR;
  if (profile.difficultyBand === 'high') load *= HARD_FACTOR;
  return {
    load: Math.max(1, Math.round(load * 100) / 100),
    factors: profileFactors(profile),
    source: 'llm',
  };
}

/** 校验并整形 LLM 输出（越界键丢弃、枚举兜底） */
export function normalizeJudgedProfiles(
  raw: unknown,
  labels: Map<string, string>,
  now: Date,
): Record<string, ConceptLoadProfile> {
  const granularityEnum = new Set(['atomic', 'cluster']);
  const knowledgeTypeEnum = new Set(['factual', 'conceptual', 'procedural', 'metacognitive']);
  const difficultyEnum = new Set(['low', 'medium', 'high', 'unknown']);
  const profiles: Record<string, ConceptLoadProfile> = {};
  const source = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? raw as Record<string, unknown>
    : {};
  const concepts = Array.isArray(source.concepts) ? source.concepts : [];
  for (const item of concepts) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const entry = item as Record<string, unknown>;
    const key = normalizeConceptKey(String(entry.conceptKey || ''));
    if (!key || !labels.has(key) || profiles[key]) continue;
    const granularity = String(entry.granularity || '');
    const knowledgeType = String(entry.knowledgeType || '');
    const difficultyBand = String(entry.difficultyBand || '');
    profiles[key] = {
      conceptKey: key,
      label: labels.get(key) as string,
      granularity: (granularityEnum.has(granularity) ? granularity : 'atomic') as ConceptGranularity,
      knowledgeType: (knowledgeTypeEnum.has(knowledgeType) ? knowledgeType : 'conceptual') as ConceptKnowledgeType,
      difficultyBand: (difficultyEnum.has(difficultyBand) ? difficultyBand : 'unknown') as ConceptDifficultyBand,
      rationale: String(entry.rationale || '').slice(0, 80),
      source: 'llm',
      judgedAt: now.toISOString(),
    };
  }
  return profiles;
}

class ConceptLoadService {
  /** 预热在途（同一用户不重复开跑） */
  private readonly warming = new Map<string, Promise<void>>();

  constructor(private readonly deps: LoadDeps = defaultDeps) {}

  async getCache(userId: string): Promise<ConceptLoadCache | null> {
    const row = await this.deps.readCache(conceptLoadCacheKey(userId));
    if (!row?.payload) return null;
    try {
      const parsed = JSON.parse(row.payload) as ConceptLoadCache;
      return parsed?.profiles ? parsed : null;
    } catch {
      return null;
    }
  }

  /**
   * 取一批概念的负担档位（按 `normalizeConceptKey` 归一化键索引）。
   * - 只对**缺档位或过期**的键调 LLM；其余直接命中缓存；
   * - LLM 失败/超时 → 返回已有缓存，调用方回落到规则版（不阻塞开课）。
   */
  async resolveProfiles(
    userId: string,
    conceptKeys: string[],
    options: { now?: Date; deps?: LoadDeps; timeoutMs?: number } = {},
  ): Promise<{ profiles: Map<string, ConceptLoadProfile>; judged: number; source: 'cache' | 'llm' | 'degraded' }> {
    const deps = options.deps ?? this.deps;
    // 模拟钟单点（#68 P-43）：VL 模拟日下概念负担档位的 TTL 也必须按模拟时间
    const now = options.now ?? clockNow();
    const labels = new Map<string, string>();
    for (const raw of conceptKeys) {
      const key = normalizeConceptKey(raw);
      if (key && !labels.has(key)) labels.set(key, String(raw).trim() || key);
    }
    const profiles = new Map<string, ConceptLoadProfile>();
    if (labels.size === 0) return { profiles, judged: 0, source: 'cache' };

    const cache = await this.getCache(userId).catch(() => null);
    const ttlMs = PROFILE_TTL_DAYS * 86400_000;
    const missing: string[] = [];
    for (const [key, label] of labels) {
      const cached = cache?.profiles?.[key];
      const fresh = cached && now.getTime() - new Date(cached.judgedAt).getTime() < ttlMs;
      if (fresh) profiles.set(key, { ...cached, label });
      else missing.push(label);
    }
    if (missing.length === 0) return { profiles, judged: 0, source: 'cache' };

    let judged: Record<string, ConceptLoadProfile> = {};
    try {
      // 只问「缺档位」的那批；也只认这批的键（模型多报的键丢弃，避免缓存被塞进没问过的概念）
      const batch = missing.slice(0, MAX_JUDGE_BATCH);
      const requested = new Map(batch.map((label) => [normalizeConceptKey(label), label]));
      const timeoutMs = options.timeoutMs ?? JUDGE_TIMEOUT_MS;
      const decisionProfiles = deps.callDecision
        ? await deps.callDecision(batch, now, timeoutMs).catch(() => null)
        : null;
      if (decisionProfiles && Object.keys(decisionProfiles).length > 0) {
        judged = decisionProfiles;
      } else {
        const result = await callSkillWithTimeout(
          () => deps.callSkill({ concepts: batch.map((label) => ({ conceptKey: label })) }),
          timeoutMs,
        );
        if (!result?.success) throw new Error(String(result?.error?.message || 'profile-concept-load failed'));
        judged = normalizeJudgedProfiles(result.output, requested, now);
      }
    } catch (error) {
      logger.warn('[concept-load] 档位判定失败，回落规则版负担估计', {
        userId,
        missing: missing.length,
        error: error instanceof Error ? error.message : String(error),
      });
      return { profiles, judged: 0, source: profiles.size > 0 ? 'cache' : 'degraded' };
    }

    for (const [key, profile] of Object.entries(judged)) profiles.set(key, profile);

    const merged: ConceptLoadCache = {
      schemaVersion: 'concept-load-profiles-v1',
      generatedAt: now.toISOString(),
      profiles: { ...(cache?.profiles ?? {}), ...judged },
    };
    try {
      await deps.writeCache({
        where: { projectionKey: conceptLoadCacheKey(userId) },
        create: {
          id: `clp_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
          projectionKey: conceptLoadCacheKey(userId),
          userId,
          scope: CONCEPT_LOAD_PROJECTION_SCOPE,
          version: 1,
          payload: JSON.stringify(merged),
          generatedAt: now,
        },
        update: { version: { increment: 1 }, payload: JSON.stringify(merged), generatedAt: now },
      });
    } catch (error) {
      logger.warn('[concept-load] 档位缓存写入失败（不影响本次判定）', {
        userId,
        error: error instanceof Error ? error.message : String(error),
      });
    }

    logger.info('[concept-load] 档位判定完成', {
      userId,
      requested: labels.size,
      judged: Object.keys(judged).length,
      cached: profiles.size - Object.keys(judged).length,
    });
    return { profiles, judged: Object.keys(judged).length, source: 'llm' };
  }

  /** 关键路径专用：**只读缓存**，绝不调 LLM（实测单批判定 ~40s，不能出现在开课路径上） */
  async resolveCachedProfiles(userId: string, conceptKeys: string[]): Promise<Map<string, ConceptLoadProfile>> {
    try {
      const cache = await this.getCache(userId);
      if (!cache?.profiles) return new Map();
      const ttlMs = PROFILE_TTL_DAYS * 86400_000;
      const now = clockNow().getTime();
      const result = new Map<string, ConceptLoadProfile>();
      for (const raw of conceptKeys) {
        const key = normalizeConceptKey(raw);
        const cached = key ? cache.profiles[key] : undefined;
        if (!cached) continue;
        if (now - new Date(cached.judgedAt).getTime() >= ttlMs) continue;
        result.set(key, cached);
      }
      return result;
    } catch {
      return new Map();
    }
  }

  /** 便捷入口：判定并返回 Map（会调 LLM；仅预热/评估用，不要在关键路径上调用） */
  async resolveProfileMap(
    userId: string,
    conceptKeys: string[],
    options: { timeoutMs?: number } = {},
  ): Promise<Map<string, ConceptLoadProfile>> {
    try {
      const result = await this.resolveProfiles(userId, conceptKeys, options);
      return result.profiles;
    } catch {
      return new Map();
    }
  }

  /**
   * 课后预热：把该用户活跃概念的档位判好写进缓存，供**下节课**直接命中，
   * 从而把 LLM 判定挪出开课关键路径（实测单批 ~40s，不适合 inline await）。
   */
  warmInBackground(userId: string): void {
    if (this.warming.has(userId)) return;
    // 必须在 startBackgroundTask 回调内部启动异步流程，才能脱离调用方（如 HTTP /end）的
    // AsyncLocalStorage abortSignal；若先执行 async IIFE 再传 () => task，会直接继承请求级
    // abortSignal，导致响应一关闭就触发 CALLER_ABORTED。
    const task = startBackgroundTask(
      'concept-load.warm',
      async () => {
        const keys = await this.deps.findTraceKeys(userId);
        if (keys.length === 0) return;
        const result = await this.resolveProfiles(userId, keys, { timeoutMs: WARM_TIMEOUT_MS });
        logger.info('[concept-load] 课后预热完成', {
          userId,
          candidates: keys.length,
          judged: result.judged,
          source: result.source,
        });
      },
      { userId },
    )
      .catch((error: unknown) => {
        if (error instanceof BackgroundTaskRejectedError) {
          logger.info('[concept-load] 服务关闭中，跳过课后预热', { userId });
          return;
        }
        const message = error instanceof Error && error.message
          ? error.message
          : error && typeof error === 'object' && 'message' in error && typeof error.message === 'string'
            ? error.message
            : String(error);
        logger.warn('[concept-load] 课后预热失败（下节课回落规则版）', {
          userId,
          error: message || String(error),
        });
      })
      .finally(() => {
        if (this.warming.get(userId) === task) this.warming.delete(userId);
      });
    this.warming.set(userId, task);
  }
}

export const conceptLoadService = new ConceptLoadService();
export { ConceptLoadService };
export default conceptLoadService;
