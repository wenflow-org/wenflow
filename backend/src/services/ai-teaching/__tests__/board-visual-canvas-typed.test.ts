/**
 * D1 生成端：visual-canvas prompt 的 typed knowledgeCanvas 契约 + service 解析/校验/fail-open。
 *
 * 覆盖：
 *  - prompt 的 visual-canvas 段确实要求 typed knowledgeCanvas，且示例能被 core validator 接受（与字段契约同源）；
 *  - 输入带 knowledgeRefs → payload 注入（清洗/去重）；typed axis / 结构关系（genus-differentia、case-grid）输出被 service 接住：
 *    html/visualSummary/interactive 由 core 确定性派生，模型自写值被忽略；
 *  - 坏 typed / kcRefs 未原样引用输入 → fail-open 回退 legacy html，不阻断；无 legacy → 重试一次 → 仍失败才 failed；
 *  - 无 knowledgeRefs → payload 不带字段，legacy 行为逐字节不变。
 */
const mockCallPrompt = jest.fn();

jest.mock('../../../composers/prompt-composer', () => ({
  callPrompt: (...args: unknown[]) => mockCallPrompt(...args),
}));
jest.mock('../../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import { loadPromptFile } from '../../../composers/prompt-files/loader';
import { logger } from '../../../utils/logger';
import {
  deriveBoardFacts,
  normalizeKnowledgeRefs,
  validateKnowledgeCanvas,
  type KnowledgeCanvasKcRef,
  type KnowledgeCanvasV1,
} from '../../../core/knowledge-canvas';
import {
  designVisualCanvasBoard,
  knowledgeCanvasRefsTrusted,
  type VisualCanvasBoardRequest,
} from '../teaching-board-design.service';

const REF: KnowledgeCanvasKcRef = { kcId: 'kc-1a', truthCardVersion: 'truthCard/v1@2026-12-17.1' };
const REF2: KnowledgeCanvasKcRef = { kcId: 'kc-2b', truthCardVersion: 'truthCard/v1@2026-12-18.1' };

function makeRequest(over: Partial<VisualCanvasBoardRequest> = {}): VisualCanvasBoardRequest {
  return {
    task: { title: '同一件事，两套归因', description: '同一件事为什么会有两套归因？', taskType: 'diagnose', material: '材料', verifiedFacts: null },
    scenario: { subject: '心理学', topic: '归因', learnerLevel: 'beginner' },
    studentSays: '我觉得是这次排班表没提前确认。',
    teacherReply: '我们把它放到几条轴上看看。',
    lessonAnchor: { mainQuestion: '同一件事为什么会有两套归因？', criteria: ['能区分内在/外在'] },
    turnIndex: 2,
    knowledgeRefs: [REF],
    ...over,
  };
}

function mustValidate(raw: Record<string, unknown>): KnowledgeCanvasV1 {
  const checked = validateKnowledgeCanvas(raw);
  if (checked.ok === false) throw new Error(`fixture invalid: ${JSON.stringify(checked.errors)}`);
  return checked.canvas;
}

const axisCanvas = (): Record<string, unknown> => ({
  schema: 'knowledge-canvas/v1',
  title: '同一件事，两套归因',
  kcRefs: [REF],
  skeleton: { kind: 'axis-points', id: 'sk-attribution', frozen: false },
  nodes: [
    { id: 'ax-in', label: '内在', role: 'axis-end' },
    { id: 'ax-ex', label: '外在', role: 'axis-end' },
    { id: 'p1', label: '这次没提前确认', role: 'case', status: 'hypothesis' },
  ],
  edges: [],
  layers: { skeleton: true, boundary: false, misconception: false, evidence: false, tension: false },
  evidenceAnchors: [],
  misconceptions: [],
  patchSeq: 0,
  axisPoints: {
    axes: [{ id: 'axis-in-ex', leftNodeId: 'ax-in', rightNodeId: 'ax-ex' }],
    points: [{ nodeId: 'p1', axisId: 'axis-in-ex', side: 'right' }],
  },
});

const genusCanvas = (): Record<string, unknown> => ({
  schema: 'knowledge-canvas/v1',
  title: '两种学习动机',
  kcRefs: [REF],
  skeleton: { kind: 'genus-differentia', id: 'sk-motivation', frozen: false },
  nodes: [
    { id: 'g', label: '学习动机', role: 'genus', status: 'hypothesis' },
    { id: 'd1', label: '获得认可', role: 'differentia', status: 'hypothesis' },
    { id: 'd2', label: '避免失败', role: 'differentia', status: 'hypothesis' },
  ],
  edges: [
    { from: 'd1', to: 'g', relation: 'is_a' },
    { from: 'd2', to: 'g', relation: 'is_a' },
    { from: 'd1', to: 'd2', relation: 'contrasts_with' },
  ],
  layers: { skeleton: true, boundary: false, misconception: false, evidence: false, tension: false },
  evidenceAnchors: [],
  misconceptions: [],
  patchSeq: 0,
});

const caseGridCanvas = (): Record<string, unknown> => ({
  schema: 'knowledge-canvas/v1',
  title: '努力一定能成功吗',
  kcRefs: [REF2],
  skeleton: { kind: 'case-grid', id: 'sk-cases', frozen: false },
  nodes: [
    { id: 'c1', label: '一次考试失利', role: 'case', status: 'hypothesis' },
    { id: 'm1', label: '努力一定成功', role: 'misconception', status: 'refuted' },
  ],
  edges: [{ from: 'm1', to: 'c1', relation: 'refutes' }],
  layers: { skeleton: true, boundary: false, misconception: true, evidence: false, tension: false },
  evidenceAnchors: [],
  misconceptions: [{ id: 'mis-1', status: 'suspected', evidenceIds: [] }],
  patchSeq: 0,
});

function typedOutput(canvas: Record<string, unknown>, specExtra: Record<string, unknown> = {}, action = 'replace') {
  return {
    action,
    figure: {
      kind: 'visual-canvas',
      spec: { title: String(canvas.title ?? ''), knowledgeCanvas: canvas, ...specExtra },
    },
  };
}

const LEGACY_HTML = '<div><svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="2"/></svg></div>';

function legacyOutput(over: Record<string, unknown> = {}) {
  return {
    action: 'replace',
    figure: {
      kind: 'visual-canvas',
      spec: {
        title: '旧板标题',
        visualSummary: '旧摘要：左右两栏对照',
        interactive: true,
        html: LEGACY_HTML,
        ...over,
      },
    },
  };
}

beforeEach(() => {
  mockCallPrompt.mockReset();
  (logger.warn as jest.Mock).mockClear();
});

describe('D1 prompt 契约：visual-canvas 模式要求 typed knowledgeCanvas', () => {
  it('visual-canvas 段含 knowledgeCanvas/knowledgeRefs 契约，且 typed 示例能被 core validator 原样接受', () => {
    const raw = loadPromptFile('skill:teaching-board-design')?.systemPrompt ?? '';
    const block = raw.match(/<!--\s*mode:visual-canvas\s*-->([\s\S]*?)<!--\s*\/mode:visual-canvas\s*-->/)?.[1] ?? '';
    expect(block).toContain('knowledgeCanvas');
    expect(block).toContain('knowledge-canvas/v1');
    expect(block).toContain('knowledgeRefs');
    for (const field of ['kcRefs', 'skeleton', 'nodes', 'edges', 'layers', 'evidenceAnchors', 'misconceptions', 'patchSeq', 'axisPoints']) {
      expect(block).toContain(field);
    }
    for (const kind of ['axis-points', 'genus-differentia', 'case-grid', 'tension-axis']) expect(block).toContain(kind);
    for (const relation of ['is_a', 'differentia', 'contrasts_with', 'invalid_when', 'supports', 'refutes']) expect(block).toContain(relation);
    expect(block).toContain('hypothesis');
    expect(block).toContain('html');

    const jsonBlocks = [...block.matchAll(/```json\s*\n([\s\S]*?)```/g)].map((m) => JSON.parse(m[1]) as Record<string, unknown>);
    const typedExample = jsonBlocks.find((item) => (item as { figure?: { spec?: { knowledgeCanvas?: unknown } } }).figure?.spec?.knowledgeCanvas);
    expect(typedExample).toBeTruthy();
    const exampleCanvas = (typedExample as { figure: { spec: { knowledgeCanvas: Record<string, unknown> } } }).figure.spec.knowledgeCanvas;
    const checked = validateKnowledgeCanvas(exampleCanvas);
    if (checked.ok === false) throw new Error(`prompt typed example rejected: ${JSON.stringify(checked.errors)}`);
    expect(checked.canvas.schema).toBe('knowledge-canvas/v1');
    // 示例里只能是 core 已定义的字段（不得编造 summary/facts/axes 这类新字段）。
    const allowed = new Set([...Object.keys(checked.canvas), 'appliedPatchIds', 'knowledgeCanvas']);
    for (const key of Object.keys(exampleCanvas)) expect(allowed.has(key)).toBe(true);
    expect(checked.canvas.axisPoints?.axes).toHaveLength(1);
  });

  it('service 通过 prepareSystemPrompt 从 ACTIVE/A-B 模板提取 visual-canvas 段（含 typed 契约），不再硬覆写绕过 DB 变体', async () => {
    mockCallPrompt.mockResolvedValueOnce({ success: true, output: typedOutput(axisCanvas()) });
    await designVisualCanvasBoard(makeRequest(), { sessionId: 'sess-1' });
    const spec = mockCallPrompt.mock.calls[0][0] as {
      defaultSystemPrompt?: string;
      prepareSystemPrompt?: (p: string) => string;
    };
    const options = mockCallPrompt.mock.calls[0][2] as { systemPromptOverride?: string };
    expect(options.systemPromptOverride).toBeUndefined();
    expect(typeof spec.prepareSystemPrompt).toBe('function');
    const prepared = spec.prepareSystemPrompt!(spec.defaultSystemPrompt || '');
    expect(prepared).toContain('knowledgeCanvas');
    expect(prepared).toContain('knowledge-canvas/v1');
    expect(prepared).not.toContain('mode:visual-canvas');
  });
});

describe('D1 生成：knowledgeRefs → payload 注入', () => {
  it('带 knowledgeRefs 时 payload 注入（trim/去重/丢弃缺字段）；无 refs 时 payload 不含该字段', async () => {
    mockCallPrompt.mockResolvedValueOnce({ success: true, output: typedOutput(axisCanvas()) });
    await designVisualCanvasBoard(makeRequest({
      knowledgeRefs: [
        { kcId: '  kc-1a  ', truthCardVersion: '  truthCard/v1@2026-12-17.1 ' },
        { kcId: 'kc-1a', truthCardVersion: 'truthCard/v1@2026-12-17.1' },
        { kcId: 'kc-missing-version', truthCardVersion: '' },
        { kcId: '', truthCardVersion: 'v1' },
      ] as KnowledgeCanvasKcRef[],
    }), { sessionId: 'sess-1' });
    const payload = mockCallPrompt.mock.calls[0][1] as Record<string, unknown>;
    expect(payload.knowledgeRefs).toEqual([REF]);

    mockCallPrompt.mockReset();
    process.env.BOARD_LEGACY_HTML_ENABLED = '1';
    try {
      mockCallPrompt.mockResolvedValueOnce({ success: true, output: legacyOutput() });
      await designVisualCanvasBoard(makeRequest({ knowledgeRefs: undefined }), { sessionId: 'sess-1' });
      const payloadNoRefs = mockCallPrompt.mock.calls[0][1] as Record<string, unknown>;
      expect('knowledgeRefs' in payloadNoRefs).toBe(false);
    } finally {
      delete process.env.BOARD_LEGACY_HTML_ENABLED;
    }
  });

  it('normalizeKnowledgeRefs：非数组/脏条目安全归零，不补默认版本', () => {
    expect(normalizeKnowledgeRefs(undefined)).toEqual([]);
    expect(normalizeKnowledgeRefs('kc-1a')).toEqual([]);
    expect(normalizeKnowledgeRefs([null, 1, 'x', { kcId: 'kc-1a' }, { truthCardVersion: 'v' }])).toEqual([]);
    expect(normalizeKnowledgeRefs([REF, { ...REF }, REF2])).toEqual([REF, REF2]);
  });
});

describe('D1 生成：typed -> 确定性 svg/facts（正常路径）', () => {
  it('普通 axis 图：typed knowledgeCanvas 被接住，html/visualSummary/interactive 按 facts 派生并忽略模型自写', async () => {
    const modelHtml = '<div>模型自写 html：可拖动圆点</div>';
    mockCallPrompt.mockResolvedValueOnce({
      success: true,
      output: typedOutput(axisCanvas(), { visualSummary: '模型幻觉：可拖动圆点、连线、右侧卡片', interactive: true, html: modelHtml }),
    });
    const res = await designVisualCanvasBoard(makeRequest(), { userId: 'u1', sessionId: 'sess-1', taskId: 'task-1' });
    if (res.outcome !== 'figure') throw new Error(`expected figure, got ${JSON.stringify(res)}`);
    const canvas = mustValidate(axisCanvas());
    const facts = deriveBoardFacts(canvas);
    expect(res.action).toBe('replace');
    expect(res.figure.kind).toBe('visual-canvas');
    expect(res.figure.spec.knowledgeCanvas).toEqual(canvas);
    expect(res.figure.spec.visualSummary).toBe(facts.summary);
    expect(res.figure.spec.visualSummary).not.toContain('模型幻觉');
    expect(res.figure.spec.interactive).toBe(false);
    expect(res.figure.spec.title).toBe('同一件事，两套归因');
    expect(res.figure.spec.mode).toBe('replace');
    const html = String(res.figure.spec.html ?? '');
    expect(html).toContain('data-schema="knowledge-canvas/v1"');
    expect(html).toContain('data-node-id="p1"');
    expect(html).toContain('data-side="right"');
    expect(html).toContain('内在');
    expect(html).not.toContain('模型自写');
    expect(res.summary).toBe(facts.summary);
    expect(mockCallPrompt).toHaveBeenCalledTimes(1);
    const [config, payload] = mockCallPrompt.mock.calls[0] as [Record<string, unknown>, Record<string, unknown>];
    expect(config.agentId).toBe('skill:teaching-board-design');
    expect(payload.knowledgeRefs).toEqual([REF]);
  });

  it('结构关系（genus-differentia）：节点/关系/层进入 facts 与确定性 svg，不触发几何重试', async () => {
    mockCallPrompt.mockResolvedValueOnce({ success: true, output: typedOutput(genusCanvas(), {}, 'grow') });
    const res = await designVisualCanvasBoard(makeRequest(), { sessionId: 'sess-2' });
    if (res.outcome !== 'figure') throw new Error(`expected figure, got ${JSON.stringify(res)}`);
    const canvas = mustValidate(genusCanvas());
    const facts = deriveBoardFacts(canvas);
    expect(res.action).toBe('grow');
    expect(res.figure.spec.mode).toBe('grow');
    expect(res.figure.spec.knowledgeCanvas).toEqual(canvas);
    expect(facts.skeleton.kind).toBe('genus-differentia');
    expect(facts.nodes.map((n) => n.label)).toEqual(['学习动机', '获得认可', '避免失败']);
    expect(facts.edges).toHaveLength(3);
    const html = String(res.figure.spec.html ?? '');
    expect(html).toContain('学习动机');
    expect(html).toContain('is_a');
    expect(html).toContain('contrasts_with');
    expect(mockCallPrompt).toHaveBeenCalledTimes(1);
  });

  it('case-grid：误解层/边/层进入 facts，模型 html 被忽略', async () => {
    mockCallPrompt.mockResolvedValueOnce({ success: true, output: typedOutput(caseGridCanvas(), { html: '<div>模型 html</div>' }) });
    const res = await designVisualCanvasBoard(makeRequest({ knowledgeRefs: [REF2] }), { sessionId: 'sess-3' });
    if (res.outcome !== 'figure') throw new Error(`expected figure, got ${JSON.stringify(res)}`);
    const facts = deriveBoardFacts(mustValidate(caseGridCanvas()));
    expect(facts.skeleton.kind).toBe('case-grid');
    expect(facts.misconceptions).toHaveLength(1);
    expect(facts.layers.misconception).toBe(true);
    const html = String(res.figure.spec.html ?? '');
    expect(html).toContain('努力一定成功');
    // 2026-12-24：带标签的误解节点上学员面；无标签的孤儿误解记账项（mis-1）只留在 facts，不进板书文本
    expect(html).not.toContain('误解 mis-1');
    expect(html).not.toContain('mis-1');
    expect(html).not.toContain('模型 html');
    expect(mockCallPrompt).toHaveBeenCalledTimes(1);
  });
});

describe('D1 生成：坏 typed / 未授权 kcRefs → fail-open 回退 legacy', () => {
  it('typed schema 错误但同轮有 legacy html → 回落 legacy（不阻断、不产生 facts）', async () => {
    mockCallPrompt.mockResolvedValueOnce({
      success: true,
      output: legacyOutput({ knowledgeCanvas: { ...axisCanvas(), schema: 'knowledge-canvas/v0' } }),
    });
    const res = await designVisualCanvasBoard(makeRequest(), { sessionId: 'sess-4' });
    if (res.outcome !== 'figure') throw new Error(`expected legacy figure, got ${JSON.stringify(res)}`);
    expect(res.figure.spec.knowledgeCanvas).toBeUndefined();
    expect(res.figure.spec.visualSummary).toBe('旧摘要：左右两栏对照');
    expect(res.figure.spec.html).toBe(LEGACY_HTML);
    expect(res.figure.spec.interactive).toBe(false);
    expect(res.figure.spec.title).toBe('旧板标题');
    expect(mockCallPrompt).toHaveBeenCalledTimes(1);
  });

  it('typed 语义无效（confirmed 节点无 truthCardRef）→ 回落 legacy html', async () => {
    const badNodes = [
      { id: 'ax-in', label: '内在', role: 'axis-end', status: 'confirmed' },
      { id: 'ax-ex', label: '外在', role: 'axis-end' },
    ];
    const badTyped = { ...axisCanvas(), nodes: badNodes, axisPoints: { axes: [{ id: 'axis-in-ex', leftNodeId: 'ax-in', rightNodeId: 'ax-ex' }], points: [] } };
    mockCallPrompt.mockResolvedValueOnce({ success: true, output: legacyOutput({ knowledgeCanvas: badTyped }) });
    const res = await designVisualCanvasBoard(makeRequest(), { sessionId: 'sess-5' });
    if (res.outcome !== 'figure') throw new Error(`expected legacy figure, got ${JSON.stringify(res)}`);
    expect(res.figure.spec.knowledgeCanvas).toBeUndefined();
    expect(res.figure.spec.html).toBe(LEGACY_HTML);
  });

  it('模型自造/改写 kcRefs → typed 被丢弃，开启 BOARD_LEGACY_HTML_ENABLED=1 时回退 legacy（并 warn，不把伪造依据带上板）', async () => {
    process.env.BOARD_LEGACY_HTML_ENABLED = '1';
    try {
      const fabricated = { ...axisCanvas(), kcRefs: [{ kcId: 'kc-fake', truthCardVersion: 'truthCard/v1@2099-01-01.9' }] };
      mockCallPrompt.mockResolvedValueOnce({ success: true, output: legacyOutput({ knowledgeCanvas: fabricated }) });
      const res = await designVisualCanvasBoard(makeRequest(), { sessionId: 'sess-6' });
      if (res.outcome !== 'figure') throw new Error(`expected legacy figure, got ${JSON.stringify(res)}`);
      expect(res.figure.spec.knowledgeCanvas).toBeUndefined();
      expect(res.figure.spec.html).toBe(LEGACY_HTML);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('未原样引用输入 knowledgeRefs'),
        expect.objectContaining({ providedRefCount: 1 }),
      );
    } finally {
      delete process.env.BOARD_LEGACY_HTML_ENABLED;
    }
  });

  it('输入没有 knowledgeRefs 却输出 typed（自造 kcRefs）→ 开启 BOARD_LEGACY_HTML_ENABLED=1 时 typed 被丢弃，回退 legacy html', async () => {
    process.env.BOARD_LEGACY_HTML_ENABLED = '1';
    try {
      mockCallPrompt.mockResolvedValueOnce({ success: true, output: legacyOutput({ knowledgeCanvas: axisCanvas() }) });
      const res = await designVisualCanvasBoard(makeRequest({ knowledgeRefs: undefined }), { sessionId: 'sess-7' });
      if (res.outcome !== 'figure') throw new Error(`expected legacy figure, got ${JSON.stringify(res)}`);
      expect(res.figure.spec.knowledgeCanvas).toBeUndefined();
      expect(res.figure.spec.html).toBe(LEGACY_HTML);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('未原样引用输入 knowledgeRefs'),
        expect.objectContaining({ providedRefCount: 0 }),
      );
    } finally {
      delete process.env.BOARD_LEGACY_HTML_ENABLED;
    }
  });

  it('坏 typed 且没有 legacy html → 带纠偏重试一次；第二次成功即返回 typed figure', async () => {
    mockCallPrompt
      .mockResolvedValueOnce({ success: true, output: { action: 'replace', figure: { kind: 'visual-canvas', spec: { title: '坏 typed', knowledgeCanvas: { ...axisCanvas(), schema: 'bad' } } } } })
      .mockResolvedValueOnce({ success: true, output: typedOutput(axisCanvas()) });
    const res = await designVisualCanvasBoard(makeRequest(), { sessionId: 'sess-8' });
    if (res.outcome !== 'figure') throw new Error(`expected retry to succeed, got ${JSON.stringify(res)}`);
    expect(mockCallPrompt).toHaveBeenCalledTimes(2);
    const retryConfig = mockCallPrompt.mock.calls[1][0] as { buildUserPayload?: (p: Record<string, unknown>) => Record<string, unknown> };
    const basePayload = mockCallPrompt.mock.calls[1][1] as Record<string, unknown>;
    const retryPayload = retryConfig.buildUserPayload ? retryConfig.buildUserPayload(basePayload) : basePayload;
    expect(String(retryPayload.retryCorrection ?? '')).toContain('knowledgeCanvas');
    expect(retryPayload.retryCorrection).toContain('knowledgeRefs');
    expect(retryPayload.knowledgeRefs).toEqual([REF]);
    // 首次请求不带 retryCorrection。
    const firstBase = mockCallPrompt.mock.calls[0][1] as Record<string, unknown>;
    expect(firstBase.retryCorrection).toBeUndefined();
    expect(res.figure.spec.knowledgeCanvas).toEqual(mustValidate(axisCanvas()));
  });

  it('两次都没有可用输出 → fail-open failed（不抛异常）', async () => {
    const bad = { action: 'replace', figure: { kind: 'visual-canvas', spec: { title: '坏 typed', knowledgeCanvas: { ...axisCanvas(), schema: 'bad' } } } };
    mockCallPrompt.mockResolvedValue({ success: true, output: bad });
    const res = await designVisualCanvasBoard(makeRequest(), { sessionId: 'sess-9' });
    expect(res.outcome).toBe('failed');
    expect(mockCallPrompt).toHaveBeenCalledTimes(2);
  });
});

describe('D1 生成：legacy / keep / provenance helper', () => {
  it('无 knowledgeRefs + legacy html → 开启 BOARD_LEGACY_HTML_ENABLED=1 时 legacy 路径与旧行为一致（模型 summary / 真实控件判定）', async () => {
    process.env.BOARD_LEGACY_HTML_ENABLED = '1';
    try {
      mockCallPrompt.mockResolvedValueOnce({ success: true, output: legacyOutput() });
      const res = await designVisualCanvasBoard(makeRequest({ knowledgeRefs: undefined }), { sessionId: 'sess-10' });
      if (res.outcome !== 'figure') throw new Error(`expected legacy figure, got ${JSON.stringify(res)}`);
      expect(res.figure.spec.knowledgeCanvas).toBeUndefined();
      expect(res.figure.spec.visualSummary).toBe('旧摘要：左右两栏对照');
      expect(res.figure.spec.html).toBe(LEGACY_HTML);
      expect(res.figure.spec.interactive).toBe(false);
      expect(mockCallPrompt).toHaveBeenCalledTimes(1);
    } finally {
      delete process.env.BOARD_LEGACY_HTML_ENABLED;
    }
  });

  it('action: keep → 不重试、不产出 figure', async () => {
    mockCallPrompt.mockResolvedValueOnce({ success: true, output: { action: 'keep', reason: '纯追问，保持原图' } });
    const res = await designVisualCanvasBoard(makeRequest(), { sessionId: 'sess-11' });
    expect(res).toEqual({ outcome: 'keep', reason: '纯追问，保持原图' });
    expect(mockCallPrompt).toHaveBeenCalledTimes(1);
  });

  it('knowledgeCanvasRefsTrusted 真值表：只认输入 refs 的原样子集', () => {
    expect(knowledgeCanvasRefsTrusted(axisCanvas(), [REF])).toBe(true);
    expect(knowledgeCanvasRefsTrusted(axisCanvas(), [])).toBe(false);
    expect(knowledgeCanvasRefsTrusted(axisCanvas(), [REF2])).toBe(false);
    expect(knowledgeCanvasRefsTrusted({ ...axisCanvas(), kcRefs: [{ ...REF, truthCardVersion: 'truthCard/v1@2026-12-17.2' }] }, [REF])).toBe(false);
    expect(knowledgeCanvasRefsTrusted({ ...axisCanvas(), kcRefs: [REF, { kcId: 'kc-fake', truthCardVersion: 'v' }] }, [REF])).toBe(false);
    expect(knowledgeCanvasRefsTrusted({ ...axisCanvas(), kcRefs: [] }, [REF])).toBe(false);
    expect(knowledgeCanvasRefsTrusted(null, [REF])).toBe(false);
    expect(knowledgeCanvasRefsTrusted({ ...axisCanvas(), kcRefs: [REF2] }, [REF, REF2])).toBe(true);
  });
});
