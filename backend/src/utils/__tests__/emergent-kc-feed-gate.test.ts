/**
 * emergent-kc-feed-gate（handler-only LLM 语义 gate，shadow）测试（2026-12-20）
 *
 * 覆盖：真实 prompt 加载；callPrompt spec/payload/第三参 context；spec 校验钩子；合法决策；
 * 非法 candidateId/重复/枚举/keep 上限/duplicateOf/anchorNodeId 丢弃并计数；非对象决策；
 * 失败/解析坏 ok:false；eval 注入；NODE_ENV=test 默认不调 LLM；skip；空候选短路；只返回 decisions 不入 feed。
 */
const mockCallPrompt = jest.fn();

jest.mock('../../composers/prompt-composer', () => ({
  callPrompt: (...args: unknown[]) => mockCallPrompt(...args),
}));

import * as fs from 'node:fs';
import * as path from 'node:path';
import yaml from 'js-yaml';
import { loadPromptFile } from '../../composers/prompt-files/loader';
import { runWithContext } from '../../core/request-context';
import {
  evaluateEmergentFeedGate,
  EMERGENT_FEED_GATE_TIMEOUT_ERROR,
  DEFAULT_EMERGENT_FEED_GATE_DEADLINE_MS,
  resolveEmergentFeedGateDeadlineMs,
  EMERGENT_FEED_GATE_NOVELTIES,
  EMERGENT_FEED_GATE_RELEVANCES,
  type EmergentFeedGateCandidate,
  type EmergentFeedGateCallResult,
  type EmergentFeedGateEvaluator,
  type EmergentFeedGateInput,
} from '../emergent-kc-feed-gate';

const REPO_ROOT = path.resolve(__dirname, '../../../..');
const ORIGINAL_NODE_ENV = process.env.NODE_ENV;

function candidate(id: string, label: string, over: Partial<EmergentFeedGateCandidate> = {}): EmergentFeedGateCandidate {
  return {
    candidateId: id,
    label,
    claim: `${label}的完整断言`,
    anchorKc: null,
    relation: 'new_claim',
    novelty: 'novel',
    relevance: 'next_stage',
    confidence: 0.8,
    rationale: '来自课堂的新理解',
    quote: `学习者原话：${label}`,
    sessionId: 'sess-1',
    taskId: 'task-1',
    ...over,
  };
}

function baseInput(over: Partial<EmergentFeedGateInput> = {}): EmergentFeedGateInput {
  return {
    target: {
      kind: 'stage',
      pathId: 'path-1',
      stageNumber: 2,
      title: '用控制体动量分析机翼受力',
      goal: '能用控制体动量守恒解释升力与反作用力',
      coreKcs: ['机翼升力的因果顺序', '控制体动量分析'],
      stillLearning: ['控制体动量分析'],
      // 可选 telemetry 透传（不进模型 payload）
      userId: 'user-7',
      sessionId: 'sess-9',
      taskId: 'task-3',
    },
    candidates: [
      candidate('cand-1', '迎角先改变流场的因果顺序'),
      candidate('cand-2', '控制体动量分析'),
      candidate('cand-3', '为什么上表面路程长就一定更快？', { relation: 'open_question', relevance: 'next_lesson' }),
    ],
    anchorNodes: [
      { id: 'node-wing', label: '机翼升力' },
      { id: 'node-control', label: '控制体动量' },
    ],
    maxKeep: 2,
    ...over,
  };
}

function decision(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    candidateId: 'cand-1',
    keep: true,
    relevance: 'next_stage',
    novelty: 'novel',
    duplicateOf: null,
    anchorNodeId: 'node-wing',
    rationale: '直接服务目标且为新增理解',
    confidence: 0.82,
    ...over,
  };
}

function mockSuccess(decisions: unknown[]): void {
  mockCallPrompt.mockResolvedValue({
    success: true,
    output: { decisions },
    debug: { model: 'gate-model', promptCallId: 'pcl_gate_1' },
  });
}

function evaluatorReturning(decisions: unknown[]): EmergentFeedGateEvaluator {
  return jest.fn().mockResolvedValue({
    success: true,
    output: { decisions },
    debug: { model: 'gate-model' },
  });
}

function lastSpec(): Record<string, unknown> {
  return mockCallPrompt.mock.calls[0][0] as Record<string, unknown>;
}

function lastPayload(): Record<string, unknown> {
  return mockCallPrompt.mock.calls[0][1] as Record<string, unknown>;
}

afterEach(() => {
  process.env.NODE_ENV = ORIGINAL_NODE_ENV;
  mockCallPrompt.mockReset();
});

describe('emergent-kc-feed-gate prompt（真实 core 文件加载）', () => {
  it('loadPromptFile 可加载编译后的 prompt，且包含 gate 关键规则', () => {
    const loaded = loadPromptFile('skill:emergent-kc-feed-gate');
    expect(loaded).not.toBeNull();
    expect(loaded?.agentId).toBe('skill:emergent-kc-feed-gate');
    const prompt = loaded?.systemPrompt ?? '';
    for (const needle of [
      'target', 'candidates', 'anchorNodes', 'maxKeep', 'duplicateOf', 'anchorNodeId',
      'keep', 'relevance', 'novelty', 'decisions', '不改写', 'next_stage', 'already_covered',
    ]) {
      expect(prompt).toContain(needle);
    }
  });

  it('core yaml / manifest / skills.yaml 登记一致（handler-only extractor）', () => {
    const corePath = path.join(REPO_ROOT, 'prompts/core/emergent-kc-feed-gate.yaml');
    const manifestPath = path.join(REPO_ROOT, 'prompts/manifests/emergent-kc-feed-gate.yaml');
    const core = yaml.load(fs.readFileSync(corePath, 'utf8')) as {
      skillId: string; rules: string[]; fields: Array<{ name: string; type: string }>;
      inputs: Array<{ name: string; ref: string }>;
    };
    const manifest = yaml.load(fs.readFileSync(manifestPath, 'utf8')) as {
      skillId: string; agentId: string; archetype: string; promptContract: { artifactKind: string };
    };
    const book = yaml.load(fs.readFileSync(path.join(REPO_ROOT, 'prompts/skills.yaml'), 'utf8')) as {
      skills: Array<Record<string, unknown>>;
    };
    const entry = book.skills.find((skill) => skill.skillId === 'emergent-kc-feed-gate');
    expect(core.skillId).toBe('emergent-kc-feed-gate');
    expect(manifest).toMatchObject({
      skillId: 'emergent-kc-feed-gate', agentId: 'skill:emergent-kc-feed-gate',
      archetype: 'extractor', promptContract: { artifactKind: 'extraction' },
    });
    expect(core.fields).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'decisions', type: 'object[]' })]));
    expect(core.inputs.map((input) => input.name)).toEqual(['target', 'candidates', 'anchorNodes', 'maxKeep']);
    expect(entry).toMatchObject({
      skillId: 'emergent-kc-feed-gate', kind: 'handler-only',
      handlerRef: 'backend/src/utils/emergent-kc-feed-gate.ts',
      registrationPoint: 'none', noPromptFile: false,
      coreFile: 'prompts/core/emergent-kc-feed-gate.yaml',
    });
    expect(entry?.dataSource).toEqual({ db: [], sandbox: [] });
    const rules = core.rules.join('\n');
    for (const needle of ['duplicateOf', 'anchorNodeId', 'maxKeep', 'keep=true', '不改写', 'decisions']) {
      expect(rules).toContain(needle);
    }
  });
});

describe('默认 evaluator：callPrompt spec / payload / context（NODE_ENV=production）', () => {
  beforeEach(() => {
    process.env.NODE_ENV = 'production';
  });

  it('以 handler-only 直调 callPrompt(spec, payload, context)，返回合法决策、model 与 promptCallId', async () => {
    mockSuccess([decision()]);
    const input = baseInput();
    const result = await evaluateEmergentFeedGate(input);

    expect(mockCallPrompt).toHaveBeenCalledTimes(1);
    const spec = lastSpec();
    const payload = lastPayload();
    const context = mockCallPrompt.mock.calls[0][2] as Record<string, unknown>;
    expect(spec.agentId).toBe('skill:emergent-kc-feed-gate');
    expect(spec.defaultSystemPrompt).toBe(loadPromptFile('skill:emergent-kc-feed-gate')?.systemPrompt || '');
    expect(spec.requireActivePrompt).toBe(false);
    expect(spec.caller).toEqual({ skillId: 'emergent-kc-feed-gate' });
    expect(typeof spec.buildUserPayload).toBe('function');
    expect(typeof spec.validateParsedOutput).toBe('function');
    expect(typeof spec.normalizeOutput).toBe('function');
    expect(spec.retryStrategy).toMatchObject({ maxAttempts: 2 });

    expect(payload).toEqual({
      target: {
        kind: 'stage', pathId: 'path-1', stageNumber: 2,
        title: '用控制体动量分析机翼受力', goal: '能用控制体动量守恒解释升力与反作用力',
        coreKcs: ['机翼升力的因果顺序', '控制体动量分析'], stillLearning: ['控制体动量分析'],
      },
      candidates: input.candidates.map((item) => ({
        candidateId: item.candidateId, label: item.label, claim: item.claim, anchorKc: null,
        relation: item.relation, novelty: item.novelty, relevance: item.relevance, confidence: item.confidence,
        rationale: item.rationale, quote: item.quote, sessionId: 'sess-1', taskId: 'task-1',
      })),
      anchorNodes: input.anchorNodes,
      maxKeep: 2,
    });
    expect(context).toEqual({ sessionId: 'sess-9', userId: 'user-7', pathId: 'path-1', taskId: 'task-3' });

    expect(result).toEqual({
      ok: true,
      decisions: [{
        candidateId: 'cand-1',
        keep: true,
        relevance: 'next_stage',
        novelty: 'novel',
        duplicateOf: null,
        anchorNodeId: 'node-wing',
        rationale: '直接服务目标且为新增理解',
        confidence: 0.82,
      }],
      droppedDecisionCount: 0,
      model: 'gate-model',
      promptCallId: 'pcl_gate_1',
    });
  });

  it('第三参 context：无 target session 时回退到候选池同源 sessionId/taskId 与 target.pathId；候选跨 session 则不传 sessionId', async () => {
    mockSuccess([decision()]);
    const input = baseInput({
      target: {
        kind: 'lesson', pathId: 'path-9', stageNumber: null, title: '下一课标题', goal: null,
        coreKcs: ['机翼升力的因果顺序'], stillLearning: [],
      },
      candidates: [candidate('cand-1', '迎角先改变流场的因果顺序')],
    });
    await evaluateEmergentFeedGate(input);
    expect(mockCallPrompt.mock.calls[0][2]).toEqual({ sessionId: 'sess-1', pathId: 'path-9', taskId: 'task-1' });

    mockSuccess([decision()]);
    const multiSession = baseInput({
      target: { kind: 'stage', pathId: 'path-9', stageNumber: 1, title: 't', goal: 'g', coreKcs: [], stillLearning: [] },
      candidates: [
        candidate('cand-1', 'x', { sessionId: 'sess-a', taskId: 'task-a' }),
        candidate('cand-2', 'y', { sessionId: 'sess-b', taskId: 'task-b' }),
      ],
    });
    await evaluateEmergentFeedGate(multiSession);
    expect(mockCallPrompt.mock.calls[1][2]).toEqual({ pathId: 'path-9' });
  });

  it('当前请求已有 sessionId 时，gate 归属当前会话，不被候选池的上一课 session 劫持（2026-12-21 trace 混课回归）', async () => {
    mockSuccess([decision()]);
    const input = baseInput({
      target: { kind: 'stage', pathId: 'path-1', stageNumber: 2, title: 't', goal: null, coreKcs: [], stillLearning: [] },
      candidates: [candidate('cand-1', '迎角先改变流场的因果顺序')],
    });
    await runWithContext({ sessionId: 'sess-current' }, () => evaluateEmergentFeedGate(input));
    const context = mockCallPrompt.mock.calls[0][2] as Record<string, unknown>;
    expect(context.sessionId).toBe('sess-current');
    expect(context.sessionId).not.toBe('sess-1');
    expect(context).toEqual({ sessionId: 'sess-current', pathId: 'path-1', taskId: 'task-1' });
  });

  it('缺省 maxKeep=5；spec 的 validate/coerce/normalize/retry 钩子可独立工作', async () => {
    mockSuccess([decision()]);
    const input = baseInput();
    delete input.maxKeep;
    await evaluateEmergentFeedGate(input);
    const payload = lastPayload();
    expect(payload.maxKeep).toBe(5);
    const spec = lastSpec();
    const validate = spec.validateParsedOutput as (parsed: unknown) => { valid: boolean; failureReason?: string };
    expect(validate({ decisions: [] }).valid).toBe(true);
    expect(validate({ decisions: [{ candidateId: 'cand-1' }] }).valid).toBe(true);
    expect(validate({}).valid).toBe(false);
    expect(validate({ decisions: 'oops' }).valid).toBe(false);
    expect(validate(null).valid).toBe(false);
    const coerce = spec.coerceParsedForContract as (parsed: unknown) => unknown;
    expect(coerce({ decisions: [null, 'oops', 3, { candidateId: 'cand-1' }] })).toEqual({
      decisions: [{}, {}, {}, { candidateId: 'cand-1' }],
    });
    expect(coerce({ decisions: 'oops' })).toEqual({ decisions: 'oops' });
    const normalize = spec.normalizeOutput as (parsed: unknown) => { decisions: unknown[] };
    expect(normalize({ decisions: [1, 2], extra: 'ignored' })).toEqual({ decisions: [1, 2] });
    expect(normalize({})).toEqual({ decisions: [] });
    const retry = spec.retryStrategy as { maxAttempts: number; onValidationFail: (p: { failureReason: string }) => string };
    expect(retry.onValidationFail({ failureReason: 'decisions missing' })).toContain('decisions missing');
    const build = spec.buildUserPayload as (p: Record<string, unknown>) => unknown;
    expect(build(payload)).toBe(payload);
  });

  it('callPrompt 返回 success:false → ok:false 且带 error.message', async () => {
    mockCallPrompt.mockResolvedValue({ success: false, error: { code: 'LLM_FAILED', message: 'gate timeout' }, debug: {} });
    const result = await evaluateEmergentFeedGate(baseInput());
    expect(result).toEqual({ ok: false, decisions: [], droppedDecisionCount: 0, error: 'gate timeout' });
  });
});

describe('决策校验（注入 evaluator；代码只校验完整性）', () => {
  beforeEach(() => {
    process.env.NODE_ENV = 'test';
  });

  it('合法决策：keep true/false、枚举、anchor、duplicateOf、confidence clamp 与 rationale 归一；只返回 decisions 不含候选原文', async () => {
    const evaluator = evaluatorReturning([
      decision({ candidateId: ' cand-1 ', keep: true, anchorNodeId: 'node-wing', confidence: 1.8 }),
      decision({
        candidateId: 'cand-2', keep: false, relevance: 'low', novelty: 'already_covered',
        duplicateOf: 'cand-1', anchorNodeId: null, rationale: '  与 cand-1 重复  ', confidence: -0.2,
      }),
      decision({
        candidateId: 'cand-3', keep: true, relevance: 'next_lesson', novelty: 'partial',
        duplicateOf: null, anchorNodeId: null, rationale: '', confidence: '0.44',
      }),
    ]);
    const result = await evaluateEmergentFeedGate(baseInput(), { evaluator });
    expect(result.ok).toBe(true);
    expect(result.droppedDecisionCount).toBe(0);
    expect(result.model).toBe('gate-model');
    expect(result.promptCallId).toBeUndefined();
    expect(result.decisions).toEqual([
      {
        candidateId: 'cand-1', keep: true, relevance: 'next_stage', novelty: 'novel',
        duplicateOf: null, anchorNodeId: 'node-wing', rationale: '直接服务目标且为新增理解', confidence: 1,
      },
      {
        candidateId: 'cand-2', keep: false, relevance: 'low', novelty: 'already_covered',
        duplicateOf: 'cand-1', anchorNodeId: null, rationale: '与 cand-1 重复', confidence: 0,
      },
      {
        candidateId: 'cand-3', keep: true, relevance: 'next_lesson', novelty: 'partial',
        duplicateOf: null, anchorNodeId: null, rationale: null, confidence: 0.44,
      },
    ]);
    expect(EMERGENT_FEED_GATE_RELEVANCES).toContain(result.decisions[0].relevance);
    expect(EMERGENT_FEED_GATE_NOVELTIES).toContain(result.decisions[0].novelty);
    // 服务只返回 decisions（不入主 feed）；decision 不含候选 label/claim/quote 原文。
    expect(Object.keys(result).sort()).toEqual(['decisions', 'droppedDecisionCount', 'model', 'ok']);
    for (const item of result.decisions) {
      expect(Object.keys(item).sort()).toEqual([
        'anchorNodeId', 'candidateId', 'confidence', 'duplicateOf', 'keep', 'novelty', 'rationale', 'relevance',
      ]);
    }
    expect(JSON.stringify(result)).not.toContain('迎角先改变流场的因果顺序');
  });

  it('非法 candidateId（含用 label 冒充）整条丢弃并计数；其他合法决策保留', async () => {
    const evaluator = evaluatorReturning([
      decision({ candidateId: 'cand-404' }),
      decision({ candidateId: '迎角先改变流场的因果顺序' }),
      decision({ candidateId: '' }),
      decision({ candidateId: 'cand-1' }),
    ]);
    const result = await evaluateEmergentFeedGate(baseInput(), { evaluator });
    expect(result.ok).toBe(true);
    expect(result.decisions.map((item) => item.candidateId)).toEqual(['cand-1']);
    expect(result.droppedDecisionCount).toBe(3);
  });

  it('同一 candidateId 重复决策：首个合法决策生效，后续重复丢弃并计数', async () => {
    const evaluator = evaluatorReturning([
      decision({ candidateId: 'cand-1', keep: true }),
      decision({ candidateId: 'cand-1', keep: false }),
    ]);
    const result = await evaluateEmergentFeedGate(baseInput(), { evaluator });
    expect(result.decisions).toHaveLength(1);
    expect(result.decisions[0]).toMatchObject({ candidateId: 'cand-1', keep: true });
    expect(result.droppedDecisionCount).toBe(1);
  });

  it('枚举/keep 非法：缺 relevance/novelty、非法枚举、keep 非布尔 → 丢弃并计数', async () => {
    const evaluator = evaluatorReturning([
      decision({ candidateId: 'cand-1' }),
      decision({ candidateId: 'cand-2', relevance: 'urgent' }),
      decision({ candidateId: 'cand-3', novelty: 'new' }),
      { candidateId: 'cand-2', keep: 'true', relevance: 'low', novelty: 'partial', duplicateOf: null, anchorNodeId: null },
      { candidateId: 'cand-3', keep: false, novelty: 'partial', duplicateOf: null, anchorNodeId: null },
      { candidateId: 'cand-2', keep: false, relevance: 'low', duplicateOf: null, anchorNodeId: null },
      { candidateId: 'cand-3', keep: false, relevance: 'low', novelty: 'partial', duplicateOf: null }, // anchorNodeId 缺省视为 null
    ]);
    const result = await evaluateEmergentFeedGate(baseInput(), { evaluator });
    expect(result.ok).toBe(true);
    expect(result.decisions.map((item) => item.candidateId)).toEqual(['cand-1', 'cand-3']);
    expect(result.droppedDecisionCount).toBe(5);
    expect(result.decisions[1]).toMatchObject({ candidateId: 'cand-3', keep: false, anchorNodeId: null });
    // 大小写必须与枚举原文一致（不折叠）
    const upper = evaluatorReturning([decision({ relevance: 'NEXT_STAGE' })]);
    const upperResult = await evaluateEmergentFeedGate(baseInput(), { evaluator: upper });
    expect(upperResult).not.toHaveProperty('candidates');
    expect(upperResult.decisions).toEqual([]);
    expect(upperResult.droppedDecisionCount).toBe(1);
  });

  it('duplicateOf：合法引用其他候选通过；引用自身/不存在候选/用 label 引用 → 整条丢弃', async () => {
    const evaluator = evaluatorReturning([
      decision({ candidateId: 'cand-1', duplicateOf: 'cand-2' }),
      decision({ candidateId: 'cand-2', keep: false, duplicateOf: 'cand-2' }),
      decision({ candidateId: 'cand-3', keep: false, duplicateOf: 'cand-404' }),
    ]);
    const result = await evaluateEmergentFeedGate(baseInput(), { evaluator });
    expect(result.decisions).toEqual([
      expect.objectContaining({ candidateId: 'cand-1', duplicateOf: 'cand-2' }),
    ]);
    expect(result.droppedDecisionCount).toBe(2);
    const byLabel = evaluatorReturning([
      decision({ candidateId: 'cand-1', duplicateOf: '控制体动量分析' }),
    ]);
    const labelResult = await evaluateEmergentFeedGate(baseInput(), { evaluator: byLabel });
    expect(labelResult.decisions).toEqual([]);
    expect(labelResult.droppedDecisionCount).toBe(1);
  });

  it('anchorNodeId：仅 anchorNodes.id 或 null；node label / 不存在的 id 整条丢弃', async () => {
    const evaluator = evaluatorReturning([
      decision({ candidateId: 'cand-1', anchorNodeId: 'node-control' }),
      decision({ candidateId: 'cand-2', keep: false, anchorNodeId: '机翼升力' }),
      decision({ candidateId: 'cand-3', keep: false, anchorNodeId: 'node-404' }),
    ]);
    const result = await evaluateEmergentFeedGate(baseInput(), { evaluator });
    expect(result.decisions).toEqual([
      expect.objectContaining({ candidateId: 'cand-1', anchorNodeId: 'node-control' }),
    ]);
    expect(result.droppedDecisionCount).toBe(2);
    const nullAnchor = evaluatorReturning([decision({ candidateId: 'cand-1', anchorNodeId: null })]);
    const nullResult = await evaluateEmergentFeedGate(baseInput({ anchorNodes: [] }), { evaluator: nullAnchor });
    expect(nullResult.decisions).toHaveLength(1);
    expect(nullResult.decisions[0].anchorNodeId).toBeNull();
  });

  it('keep 上限：超出的 keep=true 决策丢弃并计数；keep=false 决策不占额度；maxKeep=0 时不保留任何 keep', async () => {
    const four = [
      candidate('cand-1', '候选一'), candidate('cand-2', '候选二'),
      candidate('cand-3', '候选三'), candidate('cand-4', '候选四'),
    ];
    const evaluator = evaluatorReturning([
      decision({ candidateId: 'cand-1', keep: true }),
      decision({ candidateId: 'cand-2', keep: true }),
      decision({ candidateId: 'cand-3', keep: true }),
      decision({ candidateId: 'cand-4', keep: false, relevance: 'low' }),
    ]);
    const result = await evaluateEmergentFeedGate(baseInput({ candidates: four, maxKeep: 2 }), { evaluator });
    expect(result.ok).toBe(true);
    expect(result.decisions.map((item) => item.candidateId)).toEqual(['cand-1', 'cand-2', 'cand-4']);
    expect(result.decisions.filter((item) => item.keep)).toHaveLength(2);
    expect(result.droppedDecisionCount).toBe(1);

    const zeroEvaluator = evaluatorReturning([
      decision({ candidateId: 'cand-1', keep: true }),
      decision({ candidateId: 'cand-2', keep: false, relevance: 'low' }),
    ]);
    const zero = await evaluateEmergentFeedGate(baseInput({ maxKeep: 0 }), { evaluator: zeroEvaluator });
    expect(zero.decisions.map((item) => item.candidateId)).toEqual(['cand-2']);
    expect(zero.decisions.filter((item) => item.keep)).toHaveLength(0);
    expect(zero.droppedDecisionCount).toBe(1);
  });

  it('decisions 数组中非对象项逐条丢弃并计数，其余合法决策保留', async () => {
    const evaluator = evaluatorReturning([
      null, 'oops', 5, [], decision({ candidateId: 'cand-1' }),
    ]);
    const result = await evaluateEmergentFeedGate(baseInput(), { evaluator });
    expect(result.ok).toBe(true);
    expect(result.decisions.map((item) => item.candidateId)).toEqual(['cand-1']);
    expect(result.droppedDecisionCount).toBe(4);
  });
});

describe('失败 / 解析坏 / 注入与跳过 / 空候选', () => {
  beforeEach(() => {
    process.env.NODE_ENV = 'test';
  });

  it('NODE_ENV=test 且未注入 evaluator：不调 callPrompt，返回 ok:false + skipped:true（调用方回退现有字段运输）', async () => {
    const result = await evaluateEmergentFeedGate(baseInput());
    expect(mockCallPrompt).not.toHaveBeenCalled();
    expect(result).toEqual({
      ok: false, decisions: [], droppedDecisionCount: 0,
      error: 'EMERGENT_FEED_GATE_DISABLED_IN_TEST', skipped: true,
    });
  });

  it('options.skip=true：即使注入 evaluator 也不调用模型，返回 ok:false + skipped:true', async () => {
    const evaluator = evaluatorReturning([decision()]);
    const result = await evaluateEmergentFeedGate(baseInput(), { evaluator, skip: true });
    expect(evaluator).not.toHaveBeenCalled();
    expect(result).toEqual({
      ok: false, decisions: [], droppedDecisionCount: 0,
      error: 'EMERGENT_FEED_GATE_SKIPPED', skipped: true,
    });
  });

  it('evaluator 抛错 / success:false → ok:false + error，不抛', async () => {
    const throwing: EmergentFeedGateEvaluator = jest.fn().mockRejectedValue(new Error('gateway down'));
    expect(await evaluateEmergentFeedGate(baseInput(), { evaluator: throwing })).toEqual({
      ok: false, decisions: [], droppedDecisionCount: 0, error: 'gateway down',
    });
    const failed: EmergentFeedGateEvaluator = jest.fn().mockResolvedValue({
      success: false, error: { code: 'LLM_FAILED', message: 'gate timeout' },
    });
    expect(await evaluateEmergentFeedGate(baseInput(), { evaluator: failed })).toEqual({
      ok: false, decisions: [], droppedDecisionCount: 0, error: 'gate timeout',
    });
  });

  it('输出解析坏（null / 缺 decisions / decisions 非数组）→ ok:false；decisions:[] 是合法空判决', async () => {
    for (const output of [null, {}, { decisions: 'oops' }, { decisions: null }]) {
      const evaluator: EmergentFeedGateEvaluator = jest.fn().mockResolvedValue({ success: true, output });
      const result = await evaluateEmergentFeedGate(baseInput(), { evaluator });
      expect(result.ok).toBe(false);
      expect(result.decisions).toEqual([]);
      expect(result.droppedDecisionCount).toBe(0);
      expect(result.error).toBeTruthy();
    }
    const empty: EmergentFeedGateEvaluator = jest.fn().mockResolvedValue({ success: true, output: { decisions: [] } });
    const emptyResult = await evaluateEmergentFeedGate(baseInput(), { evaluator: empty });
    expect(emptyResult).toEqual({ ok: true, decisions: [], droppedDecisionCount: 0 });
  });

  it('候选池为空：无需语义判断，直接 ok:true + 空 decisions，不调 callPrompt/evaluator', async () => {
    const evaluator = evaluatorReturning([decision()]);
    const result = await evaluateEmergentFeedGate(baseInput({ candidates: [], anchorNodes: [] }), { evaluator });
    expect(result).toEqual({ ok: true, decisions: [], droppedDecisionCount: 0 });
    expect(evaluator).not.toHaveBeenCalled();
    expect(mockCallPrompt).not.toHaveBeenCalled();
  });
});

describe('A2 deadline：超时 fail-open / 迟到的结果不改变本次返回 / 可配置可关闭', () => {
  const ORIGINAL_DEADLINE_ENV = process.env.KC_EMERGENT_FEED_GATE_DEADLINE_MS;
  beforeEach(() => {
    process.env.NODE_ENV = 'test';
  });
  afterEach(() => {
    jest.useRealTimers();
    if (ORIGINAL_DEADLINE_ENV === undefined) delete process.env.KC_EMERGENT_FEED_GATE_DEADLINE_MS;
    else process.env.KC_EMERGENT_FEED_GATE_DEADLINE_MS = ORIGINAL_DEADLINE_ENV;
  });

  it('resolver：默认 25000；env 数字/字符串；<=0 关闭；空/非法回默认', () => {
    expect(resolveEmergentFeedGateDeadlineMs(undefined)).toBe(DEFAULT_EMERGENT_FEED_GATE_DEADLINE_MS);
    expect(DEFAULT_EMERGENT_FEED_GATE_DEADLINE_MS).toBe(25_000);
    expect(resolveEmergentFeedGateDeadlineMs('')).toBe(25_000);
    expect(resolveEmergentFeedGateDeadlineMs('   ')).toBe(25_000);
    expect(resolveEmergentFeedGateDeadlineMs('not-a-number')).toBe(25_000);
    expect(resolveEmergentFeedGateDeadlineMs('15000')).toBe(15_000);
    expect(resolveEmergentFeedGateDeadlineMs('25000.9')).toBe(25_000);
    expect(resolveEmergentFeedGateDeadlineMs('0')).toBe(0);
    expect(resolveEmergentFeedGateDeadlineMs('-5')).toBe(0);
    expect(resolveEmergentFeedGateDeadlineMs(20)).toBe(20);
    expect(resolveEmergentFeedGateDeadlineMs(Number.NaN)).toBe(25_000);
    // env 读取：未设置 → 默认；设置 0 → 关闭。
    delete process.env.KC_EMERGENT_FEED_GATE_DEADLINE_MS;
    expect(resolveEmergentFeedGateDeadlineMs()).toBe(25_000);
    process.env.KC_EMERGENT_FEED_GATE_DEADLINE_MS = '0';
    expect(resolveEmergentFeedGateDeadlineMs()).toBe(0);
    process.env.KC_EMERGENT_FEED_GATE_DEADLINE_MS = '30000';
    expect(resolveEmergentFeedGateDeadlineMs()).toBe(30_000);
  });

  it('env deadline 到点：返回 ok:false + timedOut + EMERGENT_FEED_GATE_TIMEOUT（含生效 deadlineMs）；evaluator 仍被调用一次', async () => {
    jest.useFakeTimers();
    process.env.KC_EMERGENT_FEED_GATE_DEADLINE_MS = '30';
    const never: EmergentFeedGateEvaluator = jest.fn(() => new Promise(() => {}));
    const pending = evaluateEmergentFeedGate(baseInput(), { evaluator: never });
    await jest.advanceTimersByTimeAsync(29);
    let settled = false;
    void pending.then(() => { settled = true; });
    await Promise.resolve();
    expect(settled).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    const result = await pending;
    expect(never).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      ok: false, decisions: [], droppedDecisionCount: 0,
      error: EMERGENT_FEED_GATE_TIMEOUT_ERROR, timedOut: true, deadlineMs: 30,
    });
  });

  it('显式 options.deadlineMs 覆盖 env；期限内完成不带 timedOut 标记', async () => {
    jest.useFakeTimers();
    process.env.KC_EMERGENT_FEED_GATE_DEADLINE_MS = '60000';
    const slowEnough: EmergentFeedGateEvaluator = jest.fn(() => new Promise((resolve) => {
      setTimeout(() => resolve({ success: true, output: { decisions: [decision()] }, debug: { model: 'm' } }), 50);
    }));
    const pending = evaluateEmergentFeedGate(baseInput(), { evaluator: slowEnough, deadlineMs: 100 });
    await jest.advanceTimersByTimeAsync(50);
    const result = await pending;
    expect(result.ok).toBe(true);
    expect(result.decisions).toHaveLength(1);
    expect(result).not.toHaveProperty('timedOut');
    expect(result).not.toHaveProperty('deadlineMs');
  });

  it('超时后迟到的合法输出不改变本次结果（仍 timedOut），也不抛未处理异常', async () => {
    jest.useFakeTimers();
    let resolveLate: ((value: EmergentFeedGateCallResult) => void) | undefined;
    const late: EmergentFeedGateEvaluator = jest.fn(() => new Promise<EmergentFeedGateCallResult>((resolve) => { resolveLate = resolve; }));
    const pending = evaluateEmergentFeedGate(baseInput(), { evaluator: late, deadlineMs: 20 });
    await jest.advanceTimersByTimeAsync(20);
    const timedOut = await pending;
    expect(timedOut.timedOut).toBe(true);
    resolveLate?.({ success: true, output: { decisions: [decision()] }, debug: { model: 'late-model' } });
    await Promise.resolve();
    await Promise.resolve();
    expect(timedOut.ok).toBe(false);
    expect(timedOut.decisions).toEqual([]);
    expect(timedOut.timedOut).toBe(true);
  });

  it('deadlineMs=0 关闭期限：慢调用仍成功（不因默认 25s 被截断）', async () => {
    jest.useFakeTimers();
    const delayed: EmergentFeedGateEvaluator = jest.fn(() => new Promise((resolve) => {
      setTimeout(() => resolve({ success: true, output: { decisions: [decision()] }, debug: {} }), 100);
    }));
    const pending = evaluateEmergentFeedGate(baseInput(), { evaluator: delayed, deadlineMs: 0 });
    await jest.advanceTimersByTimeAsync(100);
    const result = await pending;
    expect(result.ok).toBe(true);
    expect(result).not.toHaveProperty('timedOut');
  });

  it('真实 callPrompt 路径同样受 deadline 约束：未在期限内返回 → timedOut（不再等模型）', async () => {
    jest.useFakeTimers();
    process.env.NODE_ENV = 'production';
    mockCallPrompt.mockImplementation(() => new Promise(() => {}));
    const pending = evaluateEmergentFeedGate(baseInput(), { deadlineMs: 25 });
    await jest.advanceTimersByTimeAsync(25);
    const result = await pending;
    expect(mockCallPrompt).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ ok: false, timedOut: true, error: EMERGENT_FEED_GATE_TIMEOUT_ERROR, deadlineMs: 25 });
  });
});
