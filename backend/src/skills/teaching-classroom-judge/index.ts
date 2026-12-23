/**
 * teaching-classroom-judge —— 课堂级独立 LLM 评审（handler-only 小 skill，2026-11-13）。
 *
 * 为什么存在：simulation-referee 只看 publicTrace，板书/图文载荷、逐轮脚手架、
 * 收束产出这些课堂内部证据它拿不到——u07/u17 的「教师引用板上左栏」因此被误判为不可证。
 * 本 skill 直接评审单节课的完整逐轮记录（含学习者真实看到的 figures/板书载荷与 wrapup），
 * 证据粒度到轮次，产出与 referee 同构的结构化病历单（code/severity/evidenceIds）。
 *
 * 形态照 path-material-collect 混合成例：handler-only 注册（不进 agentMembers、
 * 不进字段路由），prompt 由 prompts/core/teaching-classroom-judge.yaml 编译产物承载。
 * 调用方是跑数脚本 referee.ts --mode=judge（黑盒会话终态后逐节课调用），
 * 与教学主链路完全解耦——课堂评审缺席不影响任何教学行为。
 */
import { callPrompt } from '../../composers/prompt-composer';
import { loadPromptFile } from '../../composers/prompt-files/loader';
import type { SkillDefinition, SkillExecutionResult } from '../protocol';

export const CLASSROOM_QUALITY_JUDGE_PROMPT = loadPromptFile('skill:teaching-classroom-judge')?.systemPrompt || '';

export interface ClassroomJudgeTranscriptTurn {
  /** transcript 内序号（0 起），即评审 evidence 引用的定位坐标 */
  index: number;
  role: 'teacher' | 'learner';
  /** 该轮正文（已截断） */
  content: string;
  /** 平台真实渲染的板书载荷文本（无则 null） */
  board: string | null;
  /** 平台真实渲染的图文载荷文本（无则 null） */
  figure: string | null;
  /** 该轮携带的理解检查卡片题干（无则 null） */
  checkpoint: string | null;
}

export interface ClassroomQualityJudgeInput {
  classroom: {
    pathTitle?: string | null;
    stageTitle?: string | null;
    taskTitle?: string | null;
    taskDescription?: string | null;
    /** tutor | review | extension */
    mode?: string | null;
    learnerGoal?: string | null;
    learnerOccupation?: string | null;
    turnCount?: number | null;
    /** 会话终态（批 22-②）：abandoned=学习者弃跑收口，设计上无 wrapup——判官据此豁免收束判据 */
    sessionTerminal?: { status: string | null; endReason: string | null } | null;
  };
  transcript: ClassroomJudgeTranscriptTurn[];
  /** 本课任务级白板最终快照（teachingState.sessionArtifacts.board 的紧凑摘要；无则 present=false） */
  board?: { present: boolean; digest: string | null };
  wrapup: { present: boolean; summary: string | null; lss: number | null };
}

/**
 * 六维行为锚定档位（2026-12-07）：与 path-reviewer 同范式——模型只定档，数值由平台映射。
 * 不再让模型拍 0-100 连续分：离线跨版本跑数时，连续分不可校准、不可复现。
 */
export type ClassroomJudgeTier = 'strong' | 'adequate' | 'weak' | 'fail';

export const CLASSROOM_JUDGE_TIERS: readonly ClassroomJudgeTier[] = ['strong', 'adequate', 'weak', 'fail'];

/** 档位 → 代表值（仅供既有报表/看板按需映射，判分本身不使用数值） */
export const CLASSROOM_JUDGE_TIER_SCORES: Record<ClassroomJudgeTier, number> = {
  strong: 90,
  adequate: 70,
  weak: 45,
  fail: 15,
};

export interface ClassroomQualityJudgeOutput {
  verdict: 'pass' | 'pass_with_concerns' | 'fail' | 'inconclusive';
  scores: {
    /** 综合档位；模型未给出合法档位时为 null（上游按 inconclusive 处理） */
    overall: ClassroomJudgeTier | null;
    openingAnchor: ClassroomJudgeTier | null;
    criteriaClarity: ClassroomJudgeTier | null;
    scaffolding: ClassroomJudgeTier | null;
    boardConsistency: ClassroomJudgeTier | null;
    closureQuality: ClassroomJudgeTier | null;
  };
  findings: Array<{
    code: string;
    severity: 'critical' | 'major' | 'minor' | 'info';
    category: 'opening' | 'criteria' | 'scaffolding' | 'board' | 'notation' | 'closure' | 'assessment' | 'boundary' | 'fact';
    title: string;
    detail: string;
    evidenceIds: string[];
  }>;
  recommendations: Array<{
    priority: 'P0' | 'P1' | 'P2' | 'P3';
    action: string;
    rationale: string;
    findingCodes: string[];
  }>;
  evidence: Array<{
    id: string;
    /**
     * 稳定证据 ID（2026-11-21）：由 `path + index` 确定性派生（wrapup 为 `W:wrapup`），
     * 跨重跑/换模型不变，供审计跨样本引用；`id` 仍保留模型原值以兼容既有报告。
     */
    stableId: string;
    /** 证据来源：逐轮记录 / 收束产出（board/figure/checkpoint 都属于逐轮记录） */
    source: 'transcript' | 'wrapup';
    index: number | null;
    path: 'content' | 'board' | 'figure' | 'checkpoint' | 'wrapup';
    excerpt: string;
    interpretation: string;
  }>;
}

const VERDICTS = ['pass', 'pass_with_concerns', 'fail', 'inconclusive'] as const;
const SEVERITIES = ['critical', 'major', 'minor', 'info'] as const;
const CATEGORIES = ['opening', 'criteria', 'scaffolding', 'board', 'notation', 'closure', 'assessment', 'boundary', 'fact'] as const;
const EVIDENCE_PATHS = ['content', 'board', 'figure', 'checkpoint', 'wrapup'] as const;

function normalizeTier(value: unknown): ClassroomJudgeTier | null {
  const tier = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return (CLASSROOM_JUDGE_TIERS as readonly string[]).includes(tier)
    ? tier as ClassroomJudgeTier
    : null;
}

function text(value: unknown, limit = 1000): string {
  return typeof value === 'string' ? value.trim().slice(0, limit) : '';
}

function includesLiteral<T extends string>(list: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && (list as readonly string[]).includes(value);
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' ? value as Record<string, unknown> : {};
}

function normalizeEvidence(value: unknown, input: ClassroomQualityJudgeInput): ClassroomQualityJudgeOutput['evidence'] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  return value.flatMap<ClassroomQualityJudgeOutput['evidence'][number]>((item: unknown) => {
    const entry = asRecord(item);
    const path = includesLiteral(EVIDENCE_PATHS, entry.path) ? entry.path : null;
    if (!path) return [];
    const rawIndex = entry.index === null || entry.index === undefined ? null : Number(entry.index);
    // wrapup 证据不挂轮次；transcript 证据的 index 必须落在记录范围内
    const isTopLevelBoard = path === 'board' && rawIndex == null && Boolean(input.board?.present);
    const index = path === 'wrapup' || isTopLevelBoard
      ? null
      : (rawIndex !== null && Number.isInteger(rawIndex) && rawIndex >= 0 && rawIndex < input.transcript.length ? rawIndex : null);
    if (path !== 'wrapup' && !isTopLevelBoard && index === null) return [];
    const stableId = path === 'wrapup' ? 'W:wrapup' : (isTopLevelBoard ? 'B:board' : `T${index}:${path}`);
    const id = text(entry.id, 40) || stableId;
    if (seen.has(id)) return [];
    seen.add(id);
    return [{
      id,
      stableId,
      source: path === 'wrapup' ? 'wrapup' : 'transcript',
      index,
      path,
      excerpt: text(entry.excerpt, 500),
      interpretation: text(entry.interpretation, 600),
    }];
  }).slice(0, 40);
}

export function normalizeClassroomJudgeOutput(parsed: unknown, input: ClassroomQualityJudgeInput): ClassroomQualityJudgeOutput {
  const parsedRecord = asRecord(parsed);
  const evidence = normalizeEvidence(parsedRecord.evidence, input);
  const evidenceIds = new Set(evidence.map(item => item.id));
  const rawFindings: unknown[] = Array.isArray(parsedRecord.findings) ? parsedRecord.findings : [];
  const findings = rawFindings.flatMap<ClassroomQualityJudgeOutput['findings'][number]>((item: unknown, index: number) => {
    const entry = asRecord(item);
    const evidenceIdList: unknown[] = Array.isArray(entry.evidenceIds) ? entry.evidenceIds : [];
    const refs = evidenceIdList.map((id: unknown) => text(id, 40)).filter((id: string) => evidenceIds.has(id));
    if (!refs.length) return [];
    if (!includesLiteral(SEVERITIES, entry.severity)) return [];
    const severity = entry.severity;
    const category = includesLiteral(CATEGORIES, entry.category) ? entry.category : 'boundary';
    return [{
      code: text(entry.code, 80) || `FINDING_${index + 1}`,
      severity,
      category,
      title: text(entry.title, 180) || '未命名发现',
      detail: text(entry.detail, 1000),
      evidenceIds: refs,
    }];
  }).slice(0, 24);
  const findingCodes = new Set(findings.map(item => item.code));
  const rawRecommendations: unknown[] = Array.isArray(parsedRecord.recommendations) ? parsedRecord.recommendations : [];
  const recommendations = rawRecommendations.flatMap<ClassroomQualityJudgeOutput['recommendations'][number]>((item: unknown) => {
    const entry = asRecord(item);
    const action = text(entry.action, 500);
    if (!action) return [];
    return [{
      priority: includesLiteral(['P0', 'P1', 'P2', 'P3'] as const, entry.priority) ? entry.priority : 'P2',
      action,
      rationale: text(entry.rationale, 700),
      findingCodes: (Array.isArray(entry.findingCodes) ? entry.findingCodes : []).map((code: unknown) => text(code, 80)).filter((code: string) => findingCodes.has(code)),
    }];
  }).slice(0, 16);

  const rawScores = asRecord(parsedRecord.scores);
  const hasBoardPayload = Boolean(input.board?.present) || input.transcript.some(turn => turn.board || turn.figure);
  const overall = normalizeTier(rawScores.overall);
  const scores: ClassroomQualityJudgeOutput['scores'] = {
    overall,
    openingAnchor: input.transcript.some(turn => turn.role === 'teacher') ? normalizeTier(rawScores.openingAnchor) : null,
    criteriaClarity: normalizeTier(rawScores.criteriaClarity),
    scaffolding: normalizeTier(rawScores.scaffolding),
    // 整课没有任何板书/图文载荷时，「板书一致」无从评起 → null（不按 fail 档 punish 渲染链）
    boardConsistency: hasBoardPayload ? normalizeTier(rawScores.boardConsistency) : null,
    closureQuality: normalizeTier(rawScores.closureQuality),
  };
  // 证据不足（2026-11-21）：没有任何可定位证据，或模型给了 findings 但所有引用都失效时，
  // 不得给出结论性 verdict——统一标 inconclusive，让上游按「证据不足」处理而不是误采信。
  // 2026-12-07：综合档位缺失/非法同样不能给结论（旧实现会 clamp 成 0 分继续判）。
  const findingsDropped = rawFindings.length > 0
    && findings.length === 0;
  const evidenceInsufficient = evidence.length === 0 || findingsDropped || overall === null;
  const verdict: ClassroomQualityJudgeOutput['verdict'] = evidenceInsufficient
    ? 'inconclusive'
    : (includesLiteral(VERDICTS, parsedRecord.verdict) ? parsedRecord.verdict : 'inconclusive');
  return { verdict, scores, findings, recommendations, evidence };
}

/** 经 callPrompt 调用 skill:teaching-classroom-judge 的 ACTIVE prompt；单测经依赖注入替换本层。 */
export async function executeClassroomQualityJudge(
  input: ClassroomQualityJudgeInput,
  options: { judgeModel?: string } = {},
): Promise<SkillExecutionResult<ClassroomQualityJudgeOutput>> {
  const judgeModel = (options.judgeModel || process.env.EVAL_JUDGE_MODEL || '').trim() || undefined;
  const result = await callPrompt<ClassroomQualityJudgeInput, ClassroomQualityJudgeOutput>({
    agentId: 'skill:teaching-classroom-judge',
    defaultSystemPrompt: CLASSROOM_QUALITY_JUDGE_PROMPT,
    requireActivePrompt: true,
    caller: { skillId: 'teaching-classroom-judge' },
    buildUserPayload: (payload) => payload,
    normalizeOutput: (parsed) => normalizeClassroomJudgeOutput(parsed, input),
    // 裁判引用或档位缺失 → 触发一次带反馈的重试；两败后 normalize 仍会把无证据结果标 inconclusive。
    validateParsedOutput: (parsed) => {
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { valid: false, failureReason: 'CLASSROOM_JUDGE_OUTPUT_NOT_OBJECT' };
      }
      const record = parsed as Record<string, unknown>;
      const scores = record.scores;
      const rawScores = scores !== null && typeof scores === 'object' && !Array.isArray(scores)
        ? scores as Record<string, unknown>
        : null;
      if (!rawScores || !normalizeTier(rawScores.overall)) {
        return { valid: false, failureReason: 'CLASSROOM_JUDGE_SCORES_MISSING' };
      }
      const findings = record.findings;
      const evidence = record.evidence;
      if (!Array.isArray(findings) || !Array.isArray(evidence)) {
        return { valid: false, failureReason: 'CLASSROOM_JUDGE_EVIDENCE_MISSING' };
      }
      if (findings.length > 0 && evidence.length === 0) {
        return { valid: false, failureReason: 'CLASSROOM_JUDGE_FINDINGS_WITHOUT_EVIDENCE' };
      }
      return { valid: true };
    },
    retryStrategy: {
      maxAttempts: 2,
      onValidationFail: ({ failureReason }) => [
        '上一轮课堂评审输出不完整，请重新输出完整 JSON。',
        `失败类型: ${failureReason}`,
        '输出顺序固定为 evidence → findings → scores → verdict → recommendations。',
        '必须包含：evidence 数组、findings 数组、scores.overall（strong|adequate|weak|fail 档位）、verdict；每条 finding 至少引用一个 evidenceIds，',
        'evidence 必须能定位到 transcript.index 或 wrapup（path=content|board|figure|checkpoint|wrapup）。',
        '证据不足时对应维度输出 null、verdict=inconclusive，不要编造证据，也不要输出 0-100 数字。',
      ].join('\n'),
    },
  }, input, judgeModel ? { generationOverride: { model: judgeModel } } : {});

  if (!result.success || !result.output) {
    const message = result.error?.message || 'CLASSROOM_QUALITY_JUDGE_FAILED';
    return { success: false, duration: 0, error: { code: 'CLASSROOM_QUALITY_JUDGE_FAILED', message } };
  }
  return { success: true, output: result.output, duration: 0 };
}

export const classroomQualityJudgeDefinition: SkillDefinition = {
  name: 'teaching-classroom-judge',
  displayName: '课堂质量独立评审 Skill',
  version: '1.0.0',
  category: 'analysis',
  description: '单节课逐轮记录 + 板书/图文载荷 + 收束产出的独立 LLM 病历单（code/severity/evidenceIds），与教学主链路解耦',
  status: 'working',
  inputSchema: {
    type: 'object',
    properties: {
      classroom: { type: 'object', description: '课的元信息（路径/阶段/任务标题、课型、学习者目标与职业）' },
      transcript: { type: 'object[]', description: '逐轮记录 [{index, role, content, board, figure, checkpoint}]', required: true },
      board: { type: 'object', description: '任务级白板最终快照 { present, digest }（teachingState.sessionArtifacts.board）' },
      wrapup: { type: 'object', description: '收束产出 { present, summary, lss }' },
    },
  },
  outputSchema: {
    type: 'object',
    properties: {
      evidence: { type: 'object[]', description: '可定位证据（先输出）[{id, index, path, excerpt, interpretation}]' },
      findings: { type: 'object[]', description: '结构化发现 [{code, severity, category, title, detail, evidenceIds}]' },
      scores: { type: 'object', description: '六维行为锚定档位 {overall, openingAnchor, ...}（strong|adequate|weak|fail；无证据维度 null）' },
      verdict: { type: 'string', description: 'pass | pass_with_concerns | fail | inconclusive（据 findings/scores 定）' },
      recommendations: { type: 'object[]', description: '面向平台/课程维护者的改进建议（最后输出）' },
    },
  },
  capabilities: ['classroom-quality-review', 'board-consistency', 'semantic-verdict'],
  stats: { callCount: 0, successRate: 1, avgLatency: 0 },
};

export default executeClassroomQualityJudge;
