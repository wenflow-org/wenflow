/* eslint-disable @typescript-eslint/no-explicit-any -- 边界解析 LLM/JSON 动态载荷，形状由上游契约与运行时校验兜底 */
/**
 * teaching-classroom-judge —— 课堂级独立 LLM 评审（handler-only 小 skill，2026-11-13）。
 *
 * 为什么存在：simulation-referee 只看 publicTrace，板书/图文载荷、逐轮脚手架、
 * 收束产出这些课堂内部证据它拿不到——u07/u17 的「教师引用板上左栏」因此被误判为不可证。
 * 本 skill 直接评审单节课的完整逐轮记录（含学习者真实看到的 figures/板书载荷与 wrapup），
 * 证据粒度到轮次，产出与 referee 同构的结构化病历单（code/severity/evidenceIds）。
 *
 * 形态照 goal-confirm-adjudicator 混合成例：handler-only 注册（不进 agentMembers、
 * 不进字段路由），prompt 由 prompts/core/teaching-classroom-judge.yaml 编译产物承载。
 * 调用方是跑数脚本 judge-minibatch-classrooms.ts（黑盒会话终态后逐节课调用），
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

export interface ClassroomQualityJudgeOutput {
  verdict: 'pass' | 'pass_with_concerns' | 'fail' | 'inconclusive';
  scores: {
    overall: number;
    openingAnchor: number | null;
    criteriaClarity: number | null;
    scaffolding: number | null;
    boardConsistency: number | null;
    closureQuality: number | null;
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

function clampScore(value: unknown): number {
  const score = Number(value);
  if (!Number.isFinite(score)) return 0;
  return Math.round(Math.max(0, Math.min(100, score)));
}

function clampNullableScore(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const score = Number(value);
  if (!Number.isFinite(score)) return null;
  return Math.round(Math.max(0, Math.min(100, score)));
}

function text(value: unknown, limit = 1000): string {
  return typeof value === 'string' ? value.trim().slice(0, limit) : '';
}

function normalizeEvidence(value: unknown, input: ClassroomQualityJudgeInput): ClassroomQualityJudgeOutput['evidence'] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  return value.flatMap<ClassroomQualityJudgeOutput['evidence'][number]>((item: any) => {
    const path = EVIDENCE_PATHS.includes(item?.path) ? item.path as ClassroomQualityJudgeOutput['evidence'][number]['path'] : null;
    if (!path) return [];
    const rawIndex = item?.index === null || item?.index === undefined ? null : Number(item.index);
    // wrapup 证据不挂轮次；transcript 证据的 index 必须落在记录范围内
    const isTopLevelBoard = path === 'board' && rawIndex == null && Boolean(input.board?.present);
    const index = path === 'wrapup' || isTopLevelBoard
      ? null
      : (Number.isInteger(rawIndex) && rawIndex! >= 0 && rawIndex! < input.transcript.length ? rawIndex : null);
    if (path !== 'wrapup' && !isTopLevelBoard && index === null) return [];
    const stableId = path === 'wrapup' ? 'W:wrapup' : (isTopLevelBoard ? 'B:board' : `T${index}:${path}`);
    const id = text(item?.id, 40) || stableId;
    if (seen.has(id)) return [];
    seen.add(id);
    return [{
      id,
      stableId,
      source: path === 'wrapup' ? 'wrapup' : 'transcript',
      index,
      path,
      excerpt: text(item?.excerpt, 500),
      interpretation: text(item?.interpretation, 600),
    }];
  }).slice(0, 40);
}

export function normalizeClassroomJudgeOutput(parsed: any, input: ClassroomQualityJudgeInput): ClassroomQualityJudgeOutput {
  const evidence = normalizeEvidence(parsed?.evidence, input);
  const evidenceIds = new Set(evidence.map(item => item.id));
  const findings = (Array.isArray(parsed?.findings) ? parsed.findings : []).flatMap((item: any, index: number) => {
    const refs = (Array.isArray(item?.evidenceIds) ? item.evidenceIds : []).map((id: unknown) => text(id, 40)).filter(id => evidenceIds.has(id));
    if (!refs.length) return [];
    if (!SEVERITIES.includes(item?.severity)) return [];
    const category = CATEGORIES.includes(item?.category) ? item.category : 'boundary';
    return [{
      code: text(item?.code, 80) || `FINDING_${index + 1}`,
      severity: item.severity,
      category,
      title: text(item?.title, 180) || '未命名发现',
      detail: text(item?.detail, 1000),
      evidenceIds: refs,
    }];
  }).slice(0, 24) as ClassroomQualityJudgeOutput['findings'];
  const findingCodes = new Set(findings.map(item => item.code));
  const recommendations = (Array.isArray(parsed?.recommendations) ? parsed.recommendations : []).flatMap((item: any) => {
    const action = text(item?.action, 500);
    if (!action) return [];
    return [{
      priority: ['P0', 'P1', 'P2', 'P3'].includes(item?.priority) ? item.priority : 'P2',
      action,
      rationale: text(item?.rationale, 700),
      findingCodes: (Array.isArray(item?.findingCodes) ? item.findingCodes : []).map((code: unknown) => text(code, 80)).filter(code => findingCodes.has(code)),
    }];
  }).slice(0, 16) as ClassroomQualityJudgeOutput['recommendations'];

  const rawScores = parsed?.scores && typeof parsed.scores === 'object' ? parsed.scores : {};
  const hasBoardPayload = Boolean(input.board?.present) || input.transcript.some(turn => turn.board || turn.figure);
  const scores: ClassroomQualityJudgeOutput['scores'] = {
    overall: clampScore(rawScores.overall),
    openingAnchor: input.transcript.some(turn => turn.role === 'teacher') ? clampNullableScore(rawScores.openingAnchor) : null,
    criteriaClarity: clampNullableScore(rawScores.criteriaClarity),
    scaffolding: clampNullableScore(rawScores.scaffolding),
    // 整课没有任何板书/图文载荷时，「板书一致」无从评起 → null（不按 0 分 punish 渲染链）
    boardConsistency: hasBoardPayload ? clampNullableScore(rawScores.boardConsistency) : null,
    closureQuality: clampNullableScore(rawScores.closureQuality),
  };
  // 证据不足（2026-11-21）：没有任何可定位证据，或模型给了 findings 但所有引用都失效时，
  // 不得给出结论性 verdict——统一标 inconclusive，让上游按「证据不足」处理而不是误采信。
  const findingsDropped = Array.isArray(parsed?.findings)
    && parsed.findings.length > 0
    && findings.length === 0;
  const evidenceInsufficient = evidence.length === 0 || findingsDropped;
  const verdict: ClassroomQualityJudgeOutput['verdict'] = evidenceInsufficient
    ? 'inconclusive'
    : (VERDICTS.includes(parsed?.verdict) ? parsed.verdict : 'inconclusive');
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
    // 裁判引用或分数缺失 → 触发一次带反馈的重试；两败后 normalize 仍会把无证据结果标 inconclusive。
    validateParsedOutput: (parsed) => {
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { valid: false, failureReason: 'CLASSROOM_JUDGE_OUTPUT_NOT_OBJECT' };
      }
      const scores = (parsed as any).scores;
      if (!scores || typeof scores !== 'object' || Array.isArray(scores)
        || !Number.isFinite(Number(scores.overall))) {
        return { valid: false, failureReason: 'CLASSROOM_JUDGE_SCORES_MISSING' };
      }
      const findings = (parsed as any).findings;
      const evidence = (parsed as any).evidence;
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
        '必须包含：scores.overall（0-100 数字）、findings 数组、evidence 数组；每条 finding 至少引用一个 evidenceIds，',
        'evidence 必须能定位到 transcript.index 或 wrapup（path=content|board|figure|checkpoint|wrapup）。',
        '证据不足时降低对应分数并输出 verdict=inconclusive，不要编造证据。',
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
      verdict: { type: 'string', description: 'pass | pass_with_concerns | fail | inconclusive' },
      scores: { type: 'object', description: 'overall 与五个维度分（无证据维度为 null）' },
      findings: { type: 'object[]', description: '结构化发现 [{code, severity, category, title, detail, evidenceIds}]' },
      recommendations: { type: 'object[]', description: '面向平台/课程维护者的改进建议' },
      evidence: { type: 'object[]', description: '可定位证据 [{id, index, path, excerpt, interpretation}]' },
    },
  },
  capabilities: ['classroom-quality-review', 'board-consistency', 'semantic-verdict'],
  stats: { callCount: 0, successRate: 1, avgLatency: 0 },
};

export default executeClassroomQualityJudge;
