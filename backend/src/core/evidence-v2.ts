/**
 * Evidence v2 隔离实验开关（A/B）。
 *
 * 目标不是把 v2 做成全局默认：默认 0% / 无名单 = 全部旧行为，
 * 可由环境变量精确指定 path/user/百分比，隔离试点。后续修改只在
 * v2 分支生效，baseline 可复现。
 *
 * 注意：这里只做“实验分组”，不做 LLM 语义内容裁决；分组不读模型输出。
 */
import { createHash } from 'node:crypto';

export type EvidenceV2Cohort = 'control' | 'v2';

export interface EvidenceV2Assignment {
  enabled: boolean;
  cohort: EvidenceV2Cohort;
  /** 0-99；仅在按百分比分桶时给出 */
  bucket: number | null;
  reason: 'disabled-env' | 'path-list' | 'user-list' | 'bucket' | 'off';
}

function truthy(value: string | undefined): boolean {
  return /^(1|true|on|yes)$/i.test(String(value || '').trim());
}

function listOf(name: string): Set<string> {
  return new Set(
    String(process.env[name] || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  );
}

function bucketOf(key: string, salt: string): number {
  const digest = createHash('sha256').update(salt + '|' + key).digest('hex').slice(0, 8);
  return parseInt(digest, 16) % 100;
}

/**
 * 解析某次学习所属实验组。
 * - EVIDENCE_V2_DISABLED=1 永远关闭（kill switch，优先于一切）
 * - EVIDENCE_V2_PATH_IDS 精确命中 → v2
 * - EVIDENCE_V2_USER_IDS 精确命中 → v2
 * - EVIDENCE_V2_PERCENT=0..100：按 userId:pathId 稳定分桶；0=关闭，100=全部
 * - 默认（未配置）→ control；不读取任何模型产出，不影响 baseline。
 */
export function resolveEvidenceV2Assignment(input: {
  userId?: string | null;
  pathId?: string | null;
}): EvidenceV2Assignment {
  if (truthy(process.env.EVIDENCE_V2_DISABLED)) {
    return { enabled: false, cohort: 'control', bucket: null, reason: 'disabled-env' };
  }
  const pathId = String(input.pathId || '').trim();
  const userId = String(input.userId || '').trim();
  if (pathId && listOf('EVIDENCE_V2_PATH_IDS').has(pathId)) {
    return { enabled: true, cohort: 'v2', bucket: null, reason: 'path-list' };
  }
  if (userId && listOf('EVIDENCE_V2_USER_IDS').has(userId)) {
    return { enabled: true, cohort: 'v2', bucket: null, reason: 'user-list' };
  }
  const rawPercent = Number(process.env.EVIDENCE_V2_PERCENT);
  const percent = Number.isFinite(rawPercent) ? Math.max(0, Math.min(100, rawPercent)) : 0;
  if (percent <= 0) {
    return { enabled: false, cohort: 'control', bucket: null, reason: 'off' };
  }
  const activityKey = userId + ':' + pathId;
  const bucket = bucketOf(activityKey, String(process.env.EVIDENCE_V2_SALT || 'wenflow-evidence-v2'));
  return {
    enabled: bucket < percent,
    cohort: bucket < percent ? 'v2' : 'control',
    bucket,
    reason: 'bucket',
  };
}

/** 轻量布尔入口；教学/评审热路径只需要这个。 */
export function isEvidenceV2Enabled(input: { userId?: string | null; pathId?: string | null }): boolean {
  return resolveEvidenceV2Assignment(input).enabled;
}

/** 供 A/B 报告：当前开关是否配置成可产生 v2 组（不用于业务分支）。 */
export function evidenceV2ExperimentConfigured(): boolean {
  if (truthy(process.env.EVIDENCE_V2_DISABLED)) return false;
  if (listOf('EVIDENCE_V2_PATH_IDS').size > 0 || listOf('EVIDENCE_V2_USER_IDS').size > 0) return true;
  const p = Number(process.env.EVIDENCE_V2_PERCENT);
  return Number.isFinite(p) && p > 0;
}
