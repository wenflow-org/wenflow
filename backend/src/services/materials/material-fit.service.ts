/**
 * 资料绝对适配门（2026-12-01）。
 *
 * 为什么需要它：`selectMaterialsRanked` 只做重排、不做淘汰；`material-rerank` 在
 * 单候选时直接 `insufficient` 放行。于是「用户库里只有一份健康饮食资料，却要学 Python」
 * 会无条件把这份资料注入路径。这里用决策模型的绝对概率补上「一份也要判」的缺口。
 *
 * 边界：
 * - 只用于**自动选材**；显式挂载（materialIds）不经过本门。
 * - Rerank 只做相对排序，不用它的原始分数当绝对阈值；绝对判断只认决策模型的 noul。
 * - 离线/后台路径：调用发生在路径生成里，不在课堂同步链路上；结果按
 *   (query, contentHash) 缓存，重复生成不重复打模型。
 * - 未配置/测试环境默认关闭；已配置但打分失败时默认 fail-closed（宁可不挂），
 *   可用 MATERIAL_FIT_GATE_FAIL_OPEN=1 回退为放行。
 */
import crypto from 'crypto';
import { logger } from '../../utils/logger';
import { decide, isDecisionConfigured, isDecisionEnabled } from '../decision';
import type { DecisionAnswer, DecisionCallOptions, DecisionRequest } from '../decision/types';
import { gateVerdict, recordGateTelemetry } from '../gates';
import type { MaterialRecord } from './material-store';
import { materialSelectionText } from './material-selection.service';

export type MaterialFitGateReason =
  | 'applied'
  | 'disabled'
  | 'not-configured'
  | 'empty'
  | 'empty-query'
  | 'error';

export interface MaterialFitGateOptions {
  /** 学习目标 / 路径查询文本。 */
  query: string;
  /** 待判定的资料（通常 ≤ MAX_UPLOAD_MATERIAL_PACKS）。 */
  records: MaterialRecord[];
  /** 绝对阈值覆写；缺省 MATERIAL_FIT_GATE_MIN_SCORE（0.45）。 */
  threshold?: number;
  /** 单次决策请求超时；缺省 MATERIAL_FIT_GATE_TIMEOUT_MS（4s）。 */
  timeoutMs?: number;
  /** 测试注入；缺省 services/decision.decide。 */
  decideImpl?: MaterialFitDecideFn;
}

export type MaterialFitDecideFn = (
  request: DecisionRequest,
  options?: Pick<DecisionCallOptions, 'timeoutMs' | 'signal'>,
) => Promise<{ answers: Record<string, DecisionAnswer>; model?: string }>;

export interface MaterialFitGateResult {
  kept: MaterialRecord[];
  dropped: MaterialRecord[];
  applied: boolean;
  reason: MaterialFitGateReason;
  /** materialId → goal_fit 概率。 */
  scores: Record<string, number>;
  threshold: number;
}

const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_MAX_ENTRIES = 500;
const MAX_RECORDS_PER_CALL = 8;

interface ScoreEntry {
  goalFit: number;
  subjectMatch: number | null;
  expiresAt: number;
}

const scoreCache = new Map<string, ScoreEntry>();

function sha1(text: string): string {
  return crypto.createHash('sha1').update(text).digest('hex');
}

function cacheKey(query: string, record: MaterialRecord): string {
  return `${sha1(String(query || ''))}:${record.contentHash || record.id}`;
}

function readThreshold(): number {
  const raw = Number(process.env.MATERIAL_FIT_GATE_MIN_SCORE);
  return Number.isFinite(raw) && raw >= 0 && raw <= 1 ? raw : 0.45;
}

function readTimeoutMs(): number {
  const raw = Number(process.env.MATERIAL_FIT_GATE_TIMEOUT_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : 4_000;
}

function isDisabled(): boolean {
  return process.env.MATERIAL_FIT_GATE_DISABLED === '1';
}

function isFailOpen(): boolean {
  return process.env.MATERIAL_FIT_GATE_FAIL_OPEN === '1';
}

export function isMaterialFitGateEnabled(): boolean {
  // 单测默认不触网：与 material-quality-gate 同口径的双保险。
  const inTestRuntime = process.env.NODE_ENV === 'test' || Boolean(process.env.JEST_WORKER_ID);
  if (inTestRuntime && process.env.MATERIAL_FIT_GATE_FORCE !== '1') return false;
  return !isDisabled() && isDecisionEnabled() && isDecisionConfigured();
}

function readCached(query: string, record: MaterialRecord): ScoreEntry | null {
  const key = cacheKey(query, record);
  const hit = scoreCache.get(key);
  if (!hit) return null;
  if (hit.expiresAt < Date.now()) {
    scoreCache.delete(key);
    return null;
  }
  return hit;
}

function writeCached(query: string, record: MaterialRecord, entry: Omit<ScoreEntry, 'expiresAt'>): void {
  if (scoreCache.size >= CACHE_MAX_ENTRIES) {
    const oldest = scoreCache.keys().next().value;
    if (oldest) scoreCache.delete(oldest);
  }
  scoreCache.set(cacheKey(query, record), { ...entry, expiresAt: Date.now() + CACHE_TTL_MS });
}

function truncate(text: string, max: number): string {
  const value = String(text || '');
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

function probability(answer: DecisionAnswer | undefined): number | null {
  return typeof answer?.noul === 'number' && Number.isFinite(answer.noul) ? answer.noul : null;
}

async function scoreRecord(
  query: string,
  record: MaterialRecord,
  decideImpl: MaterialFitDecideFn,
  timeoutMs: number,
): Promise<{ goalFit: number; subjectMatch: number | null; model?: string }> {
  const response = await decideImpl({
    state: [
      `学习目标：${truncate(query, 500)}`,
      `资料标题：${record.name}`,
      `资料摘要：${truncate(materialSelectionText(record), 900)}`,
    ].join('\n'),
    questions: {
      goal_fit: {
        type: 'noul',
        instructions:
          '这份资料是否直接服务于这个学习目标？同一学科/考试/技术栈、能支撑目标中的具体内容才给高概率；'
          + '只有泛化词（如学习、方法、管理）重叠、或讲的是相邻但不同主题，给低概率。',
      },
      subject_match: {
        type: 'noul',
        instructions:
          '这份资料的学科/领域是否与学习目标一致？跨学科、面向教师/研究者而非学习者的分析文章给低概率。',
      },
    },
  }, { timeoutMs });

  const goalFit = probability(response.answers?.goal_fit);
  if (goalFit === null) throw new Error('决策模型未返回 goal_fit');
  const subjectMatch = probability(response.answers?.subject_match);
  // 绝对门看「目标相关」与「学科一致」的短板：任何一项低都不该注入。
  const effective = subjectMatch === null ? goalFit : Math.min(goalFit, subjectMatch);
  return { goalFit: effective, subjectMatch, model: response.model };
}

export async function applyMaterialFitGate(
  options: MaterialFitGateOptions,
): Promise<MaterialFitGateResult> {
  const records = options.records || [];
  const threshold = options.threshold ?? readThreshold();
  const empty = (reason: MaterialFitGateReason): MaterialFitGateResult => ({
    kept: records, dropped: [], applied: false, reason, scores: {}, threshold,
  });

  if (records.length === 0) return empty('empty');
  if (!String(options.query || '').trim()) return empty('empty-query');
  if (isDisabled()) return empty('disabled');
  if (!options.decideImpl && !isMaterialFitGateEnabled()) return empty('not-configured');

  const decideImpl: MaterialFitDecideFn = options.decideImpl
    ?? ((request, callOptions) => decide(request, callOptions) as Promise<{ answers: Record<string, DecisionAnswer>; model?: string }>);
  const timeoutMs = options.timeoutMs ?? readTimeoutMs();
  const scores: Record<string, number> = {};
  const failed: string[] = [];
  const targets = records.slice(0, MAX_RECORDS_PER_CALL);

  await Promise.all(targets.map(async (record) => {
    const cached = readCached(options.query, record);
    if (cached) {
      scores[record.id] = cached.goalFit;
      return;
    }
    try {
      const result = await scoreRecord(options.query, record, decideImpl, timeoutMs);
      scores[record.id] = result.goalFit;
      writeCached(options.query, record, result);
    } catch (error) {
      failed.push(record.id);
      logger.warn('[material-fit] 单份资料适配判定失败', {
        material: record.name,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }));

  // 已配置但一份都没判出来：默认宁可不挂；显式 env 可回退放行。
  if (Object.keys(scores).length === 0 && failed.length > 0) {
    const kept = isFailOpen() ? records : [];
    const dropped = isFailOpen() ? [] : records;
    recordGateTelemetry(gateVerdict({
      gate: 'material-fit',
      action: isFailOpen() ? 'pass' : 'drop',
      confidence: 0,
      reason: 'material-fit-error',
      fallback: 'error',
      evidence: { total: records.length, failed: failed.length },
    }), { log: 'always' });
    return { kept, dropped, applied: false, reason: 'error', scores, threshold };
  }

  const kept: MaterialRecord[] = [];
  const dropped: MaterialRecord[] = [];
  for (const record of records) {
    const score = scores[record.id];
    // 单份失败不因缺分直接判死（避免一次抖动清空资料）；它保持原顺序，留日志。
    if (typeof score !== 'number') {
      kept.push(record);
      continue;
    }
    if (score >= threshold) kept.push(record);
    else dropped.push(record);
  }

  recordGateTelemetry(gateVerdict({
    gate: 'material-fit',
    action: dropped.length > 0 ? 'drop' : 'pass',
    confidence: 1,
    reason: 'material-fit-applied',
    evidence: {
      total: records.length,
      kept: kept.length,
      dropped: dropped.length,
      threshold,
    },
  }), { log: 'anomaly' });

  return { kept, dropped, applied: true, reason: 'applied', scores, threshold };
}

/** 测试用：清空进程内分数缓存。 */
export function __clearMaterialFitCacheForTests(): void {
  scoreCache.clear();
}
