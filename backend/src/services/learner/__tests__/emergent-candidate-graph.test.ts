/**
 * 涌现候选 overlay 服务单测（task-12 / task-14 去代码语义化）
 *
 * 覆盖：查询条件 / pathId 过滤、candidateId 去重取最新、旧 payload 默认值、
 * anchor 只认 LLM anchorKc 精确映射（不做 label 相似匹配）、feedEligible 只读 LLM 分诊字段、
 * limit（默认 30 / 扫描 80）、坏 payload 跳过、契约字段集合与顺序。
 */
const mockFindMany = jest.fn();

jest.mock('../../../config/database', () => ({
  __esModule: true,
  default: { learner_evidence: { findMany: mockFindMany } },
}));

import {
  EMERGENT_KC_CANDIDATE_EVIDENCE_KEY,
  EMERGENT_KC_CANDIDATE_SCHEMA,
} from '../../../utils/emergent-kc-candidate-feed';
import {
  EMERGENT_CANDIDATE_GRAPH_DEFAULT_LIMIT,
  EMERGENT_CANDIDATE_GRAPH_SCAN_LIMIT,
  listEmergentCandidateGraph,
  resolveEmergentCandidateAnchor,
  type EmergentCandidateAnchorNode,
} from '../emergent-candidate-graph.service';
import {
  EMERGENT_KC_FEED_GATE_RUN_EVIDENCE_KEY,
  EMERGENT_KC_FEED_GATE_RUN_SCHEMA,
} from '../../../utils/emergent-kc-feed-gate-feed';

/** 前端契约字段（顺序固定；多一个少一个都算破坏契约）。 */
const ITEM_KEYS = [
  'candidateId', 'label', 'claim', 'kind', 'relation', 'novelty', 'relevance',
  'confidence', 'rationale', 'anchorKc', 'anchorNodeId', 'anchorNodeLabel',
  'quote', 'quoteSource', 'messageId', 'sessionId', 'taskId', 'pathId',
  'createdAt', 'feedEligible',
];

const ANCHORS: EmergentCandidateAnchorNode[] = [
  { id: 'cpt_float', label: '浮点数精度', level: 'concept' },
  { id: 'cpt_binary', label: '二进制小数表示', level: 'kc' },
  { id: 'cpt_loop', label: '循环结构', level: 'concept' },
  { id: 'cpt_loop_cond', label: '循环结构中的条件判断', level: 'kc' },
];

const DEFAULT_PROVENANCE = {
  sessionId: 'sess_1',
  messageId: 12,
  quote: '我原来不知道浮点数会精度丢失',
  quoteSource: 'learner_message',
  quoteSha: 'sha_1',
};

function makePayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const { provenance: provenanceOverride, ...rest } = overrides;
  return {
    schema: EMERGENT_KC_CANDIDATE_SCHEMA,
    candidateId: 'kcc_1',
    label: '浮点数精度丢失',
    claim: '浮点数精度丢失',
    kind: 'new_knowledge_point',
    source: 'learner_summary',
    sourceFlags: ['semantic:novel'],
    actor: 'learner',
    provenance: provenanceOverride !== undefined ? provenanceOverride : { ...DEFAULT_PROVENANCE },
    status: 'candidate',
    reviewStatus: 'unreviewed',
    createdAt: '2026-12-20T10:00:00.000Z',
    ...rest,
  };
}

function makeRow(payloadValue: unknown, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    payload: typeof payloadValue === 'string' ? payloadValue : JSON.stringify(payloadValue),
    occurredAt: new Date('2026-12-20T10:00:00.000Z'),
    taskId: 'task_1',
    pathId: 'path_1',
    sessionId: 'sess_1',
    ...overrides,
  };
}

beforeEach(() => {
  mockFindMany.mockReset();
  mockFindMany.mockResolvedValue([]);
});

describe('listEmergentCandidateGraph · 查询与过滤', () => {
  it('按 userId + evidenceType 查最近 80 行，未传 pathId 不加 pathId 过滤', async () => {
    await listEmergentCandidateGraph('u1');
    expect(mockFindMany).toHaveBeenCalledTimes(1);
    const args = mockFindMany.mock.calls[0][0] as {
      where: Record<string, unknown>;
      orderBy: unknown;
      take: number;
      select: Record<string, unknown>;
    };
    expect(args.where).toEqual({ userId: 'u1', evidenceType: EMERGENT_KC_CANDIDATE_EVIDENCE_KEY });
    expect(args.where).not.toHaveProperty('pathId');
    expect(args.orderBy).toEqual({ occurredAt: 'desc' });
    expect(args.take).toBe(EMERGENT_CANDIDATE_GRAPH_SCAN_LIMIT);
    expect(args.take).toBe(80);
    expect(args.select).toEqual({ payload: true, occurredAt: true, taskId: true, pathId: true, sessionId: true });
  });

  it('传 pathId 时进入 where（trim 后）；null / 空白串视为不过滤', async () => {
    await listEmergentCandidateGraph('u1', { pathId: '  path_1  ' });
    let args = mockFindMany.mock.calls[0][0] as { where: Record<string, unknown> };
    expect(args.where).toEqual({
      userId: 'u1',
      evidenceType: EMERGENT_KC_CANDIDATE_EVIDENCE_KEY,
      pathId: 'path_1',
    });

    mockFindMany.mockClear();
    await listEmergentCandidateGraph('u1', { pathId: null });
    args = mockFindMany.mock.calls[0][0] as { where: Record<string, unknown> };
    expect(args.where).not.toHaveProperty('pathId');

    mockFindMany.mockClear();
    await listEmergentCandidateGraph('u1', { pathId: '   ' });
    args = mockFindMany.mock.calls[0][0] as { where: Record<string, unknown> };
    expect(args.where).not.toHaveProperty('pathId');
  });
});

describe('listEmergentCandidateGraph · 字段映射与契约', () => {
  it('完整 payload 映射为固定 20 字段契约，保留语义字段并 trim 文本', async () => {
    mockFindMany.mockResolvedValue([
      makeRow(makePayload({
        claim: '  浮点数无法精确表示所有十进制小数  ',
        relation: 'extension',
        novelty: 'partial',
        relevance: 'next_lesson',
        anchorKc: '  浮点数 精度  ',
        confidence: 0.82,
        rationale: '  与课堂例子一致  ',
      })),
    ]);
    const items = await listEmergentCandidateGraph('u1', { anchorNodes: ANCHORS });
    expect(items).toHaveLength(1);
    const item = items[0];
    expect(Object.keys(item)).toEqual(ITEM_KEYS);
    expect(item).toEqual({
      candidateId: 'kcc_1',
      label: '浮点数精度丢失',
      claim: '浮点数无法精确表示所有十进制小数',
      kind: 'new_knowledge_point',
      relation: 'extension',
      novelty: 'partial',
      relevance: 'next_lesson',
      confidence: 0.82,
      rationale: '与课堂例子一致',
      anchorKc: '浮点数 精度',
      anchorNodeId: 'cpt_float',
      anchorNodeLabel: '浮点数精度',
      quote: '我原来不知道浮点数会精度丢失',
      quoteSource: 'learner_message',
      messageId: 12,
      sessionId: 'sess_1',
      taskId: 'task_1',
      pathId: 'path_1',
      createdAt: '2026-12-20T10:00:00.000Z',
      feedEligible: true,
    });
  });

  it('旧确定性 payload 缺语义字段/claim/kind/createdAt 时回落默认值，且 label 与节点同名也不自动 anchor、feedEligible=false', async () => {
    const legacy = makePayload({
      candidateId: 'kcc_old',
      label: '循环结构', // 与 ANCHORS 中 cpt_loop 完全同名：旧 payload 没有 anchorKc，仍不得锚定
      provenance: { sessionId: 'sess_old' },
    });
    delete legacy.claim;
    delete legacy.kind;
    delete legacy.createdAt;
    mockFindMany.mockResolvedValue([
      makeRow(legacy, {
        occurredAt: new Date('2026-12-18T01:02:03.000Z'),
        taskId: null,
        pathId: 'path_old',
        sessionId: 'row_sess_old',
      }),
    ]);
    const items = await listEmergentCandidateGraph('u1', { anchorNodes: ANCHORS });
    expect(items).toHaveLength(1);
    expect(items[0]).toEqual({
      candidateId: 'kcc_old',
      label: '循环结构',
      claim: '循环结构',
      kind: 'new_knowledge_point',
      relation: 'unreviewed',
      novelty: 'unreviewed',
      relevance: 'unknown',
      confidence: null,
      rationale: null,
      anchorKc: null,
      anchorNodeId: null,
      anchorNodeLabel: null,
      quote: '',
      quoteSource: 'none',
      messageId: null,
      sessionId: 'sess_old',
      taskId: null,
      pathId: 'path_old',
      createdAt: '2026-12-18T01:02:03.000Z',
      feedEligible: false,
    });
  });

  it('旧 payload 缺 candidateId 时按 sessionId + 归一 label 合成稳定 id，并仍能去重', async () => {
    const legacyA = makePayload({ label: '循环不变量', provenance: { sessionId: 'sess_old' } });
    delete legacyA.candidateId;
    const legacyB = makePayload({ label: ' 循环 不变量 ', provenance: { sessionId: 'sess_old' } });
    delete legacyB.candidateId;
    mockFindMany.mockResolvedValue([
      makeRow(legacyA),
      makeRow(legacyB),
    ]);
    const items = await listEmergentCandidateGraph('u1');
    expect(items).toHaveLength(1);
    expect(items[0].candidateId).toMatch(/^kcc_legacy_[0-9a-f]{20}$/);
    expect(items[0].label).toBe('循环不变量');
  });

  it('candidateId 去重保留最新一条（列表首条），标签与语义字段均取最新', async () => {
    mockFindMany.mockResolvedValue([
      makeRow(
        makePayload({ label: '浮点数精度丢失（新理解）', relation: 'restatement', novelty: 'already_covered' }),
        { occurredAt: new Date('2026-12-20T12:00:00.000Z') },
      ),
      makeRow(
        makePayload({ candidateId: 'kcc_2', label: '循环不变量', relation: 'extension', novelty: 'novel', relevance: 'next_lesson' }),
        { occurredAt: new Date('2026-12-20T11:00:00.000Z') },
      ),
      makeRow(
        makePayload({ label: '浮点数精度丢失（旧）', relation: 'extension', novelty: 'novel' }),
        { occurredAt: new Date('2026-12-20T10:00:00.000Z') },
      ),
    ]);
    const items = await listEmergentCandidateGraph('u1', { anchorNodes: ANCHORS });
    expect(items.map((item) => item.candidateId)).toEqual(['kcc_1', 'kcc_2']);
    expect(items[0].label).toBe('浮点数精度丢失（新理解）');
    expect(items[0].relation).toBe('restatement');
    expect(items[0].novelty).toBe('already_covered');
    expect(items[0].feedEligible).toBe(false);
    expect(items[1].label).toBe('循环不变量');
    expect(items[1].feedEligible).toBe(true);
  });

  it('anchor 集成：只认 LLM anchorKc 精确匹配；label 同名/包含/相似都不锚定；anchored 仅 1 条', async () => {
    mockFindMany.mockResolvedValue([
      makeRow(makePayload({ candidateId: 'kcc_exact', label: '二进制小数怎么表示', anchorKc: '  循环 结构 ' })),
      makeRow(makePayload({ candidateId: 'kcc_no_anchor_same_label', label: '二进制小数表示' })),
      makeRow(makePayload({ candidateId: 'kcc_anchor_unmatched', label: '循环结构', anchorKc: '未出现在图中的锚点' })),
      makeRow(makePayload({ candidateId: 'kcc_similar_only', label: '二进制小数怎么表示' })),
    ]);
    const items = await listEmergentCandidateGraph('u1', { anchorNodes: ANCHORS });
    expect(items[0]).toMatchObject({ anchorKc: '循环 结构', anchorNodeId: 'cpt_loop', anchorNodeLabel: '循环结构' });
    // 无 anchorKc：即使 label 与节点完全同名，也不锚定
    expect(items[1]).toMatchObject({ anchorKc: null, anchorNodeId: null, anchorNodeLabel: null });
    // anchorKc 对不上：即使 label 与节点完全同名，也不兜底；未命中时 anchorNodeLabel=null（不伪装成已锚定节点），
    // 但模型提出的 anchorKc 原文仍保留在 anchorKc 字段，供前端在未挂接组内弱化提示
    expect(items[2]).toMatchObject({ anchorKc: '未出现在图中的锚点', anchorNodeId: null, anchorNodeLabel: null });
    // 仅 label 相似：不锚定
    expect(items[3]).toMatchObject({ anchorKc: null, anchorNodeId: null, anchorNodeLabel: null });
    // anchored 数量变化：4 条候选里只有 anchorKc 精确命中的 kcc_exact 被锚定
    expect(items.filter((item) => item.anchorNodeId !== null).map((item) => item.candidateId)).toEqual(['kcc_exact']);
    expect(items.filter((item) => item.anchorNodeLabel !== null).map((item) => item.candidateId)).toEqual(['kcc_exact']);
    // anchorKc 原文运输不丢：命中与未命中的候选都保留 LLM 提出的锚点名
    expect(items.filter((item) => item.anchorKc !== null).map((item) => item.candidateId))
      .toEqual(['kcc_exact', 'kcc_anchor_unmatched']);
  });

  it('feedEligible 只读 LLM 字段：novel|partial 且 relation 非 restatement/misconception/unreviewed、relevance 非 low/unknown；untriaged/unreviewed 均 false', async () => {
    const cases: Array<{
      candidateId: string;
      novelty?: string;
      relation?: string;
      relevance?: string;
      expected: boolean;
    }> = [
      { candidateId: 'kcc_ok_novel', novelty: 'novel', relation: 'extension', relevance: 'next_lesson', expected: true },
      { candidateId: 'kcc_ok_partial', novelty: 'partial', relation: 'new_claim', relevance: 'next_stage', expected: true },
      { candidateId: 'kcc_ok_boundary', novelty: 'novel', relation: 'boundary', relevance: 'next_stage', expected: true },
      { candidateId: 'kcc_ok_open_question', novelty: 'novel', relation: 'open_question', relevance: 'next_lesson', expected: true },
      // novelty：只有 novel / partial 有资格（already_covered / untriaged / unreviewed / 缺省 = false）
      { candidateId: 'kcc_nov_already', novelty: 'already_covered', relation: 'extension', relevance: 'next_lesson', expected: false },
      { candidateId: 'kcc_nov_unreviewed', novelty: 'unreviewed', relation: 'extension', relevance: 'next_lesson', expected: false },
      { candidateId: 'kcc_nov_untriaged', novelty: 'untriaged', relation: 'extension', relevance: 'next_lesson', expected: false },
      { candidateId: 'kcc_nov_missing', relation: 'extension', relevance: 'next_lesson', expected: false },
      // relation：restatement / misconception / 未分诊均 false
      { candidateId: 'kcc_rel_restatement', novelty: 'novel', relation: 'restatement', relevance: 'next_lesson', expected: false },
      { candidateId: 'kcc_rel_misconception', novelty: 'novel', relation: 'misconception', relevance: 'next_lesson', expected: false },
      { candidateId: 'kcc_rel_unreviewed', novelty: 'novel', relation: 'unreviewed', relevance: 'next_lesson', expected: false },
      { candidateId: 'kcc_rel_untriaged', novelty: 'novel', relation: 'untriaged', relevance: 'next_lesson', expected: false },
      { candidateId: 'kcc_rel_missing', novelty: 'novel', relevance: 'next_lesson', expected: false },
      // relevance：low / unknown / 未分诊均 false
      { candidateId: 'kcc_relev_low', novelty: 'novel', relation: 'extension', relevance: 'low', expected: false },
      { candidateId: 'kcc_relev_unknown', novelty: 'novel', relation: 'extension', relevance: 'unknown', expected: false },
      { candidateId: 'kcc_relev_unreviewed', novelty: 'novel', relation: 'extension', relevance: 'unreviewed', expected: false },
      { candidateId: 'kcc_relev_untriaged', novelty: 'novel', relation: 'extension', relevance: 'untriaged', expected: false },
      { candidateId: 'kcc_relev_missing', novelty: 'novel', relation: 'extension', expected: false },
    ];
    mockFindMany.mockResolvedValue(cases.map((item) => {
      const overrides: Record<string, unknown> = { candidateId: item.candidateId };
      if (item.novelty !== undefined) overrides.novelty = item.novelty;
      if (item.relation !== undefined) overrides.relation = item.relation;
      if (item.relevance !== undefined) overrides.relevance = item.relevance;
      return makeRow(makePayload(overrides));
    }));
    const items = await listEmergentCandidateGraph('u1');
    expect(items.map((item) => [item.candidateId, item.feedEligible]))
      .toEqual(cases.map((item) => [item.candidateId, item.expected]));
    // 缺省字段仍按旧契约默认：novelty/relation='unreviewed'、relevance='unknown'，且 feedEligible=false
    expect(items.find((item) => item.candidateId === 'kcc_nov_missing'))
      .toMatchObject({ novelty: 'unreviewed', relation: 'extension', relevance: 'next_lesson', feedEligible: false });
    expect(items.find((item) => item.candidateId === 'kcc_rel_missing'))
      .toMatchObject({ relation: 'unreviewed', relevance: 'next_lesson', feedEligible: false });
    expect(items.find((item) => item.candidateId === 'kcc_relev_missing'))
      .toMatchObject({ relation: 'extension', relevance: 'unknown', feedEligible: false });
  });

  it('坏 payload / 不合法 schema / 缺 label / 缺 provenance 的行跳过，不影响其它候选', async () => {
    const noProvenance = makePayload({ candidateId: 'kcc_noprov' });
    delete noProvenance.provenance;
    const blankLabel = makePayload({ candidateId: 'kcc_blank', label: '   ' });
    const wrongSchema = makePayload({ candidateId: 'kcc_schema', schema: 'kc:emergent-candidate/v0' });
    const missingLabel = makePayload({ candidateId: 'kcc_missing_label' });
    delete missingLabel.label;
    mockFindMany.mockResolvedValue([
      makeRow('{not-json'),
      makeRow(makePayload({ candidateId: 'kcc_ok', label: '有效候选' })),
      makeRow(noProvenance),
      makeRow(blankLabel),
      makeRow(wrongSchema),
      makeRow(missingLabel),
      makeRow('[]'),
    ]);
    const items = await listEmergentCandidateGraph('u1');
    expect(items.map((item) => item.candidateId)).toEqual(['kcc_ok']);
  });
});

describe('listEmergentCandidateGraph · limit', () => {
  it('limit 默认 30；显式 limit 截断；limit<=0 返回 [] 且不查库', async () => {
    const payloads = Array.from({ length: 35 }, (_, index) => makePayload({
      candidateId: `kcc_${index + 1}`,
      label: `候选知识点${index + 1}`,
    }));
    mockFindMany.mockResolvedValue(payloads.map((item) => makeRow(item)));

    const defaults = await listEmergentCandidateGraph('u1');
    expect(EMERGENT_CANDIDATE_GRAPH_DEFAULT_LIMIT).toBe(30);
    expect(defaults).toHaveLength(30);
    expect(defaults[0].candidateId).toBe('kcc_1');
    expect(defaults[29].candidateId).toBe('kcc_30');

    const limited = await listEmergentCandidateGraph('u1', { limit: 2 });
    expect(limited.map((item) => item.candidateId)).toEqual(['kcc_1', 'kcc_2']);

    mockFindMany.mockClear();
    expect(await listEmergentCandidateGraph('u1', { limit: 0 })).toEqual([]);
    expect(mockFindMany).not.toHaveBeenCalled();
  });

  it('limit 在去重之后生效：重复行不占名额', async () => {
    mockFindMany.mockResolvedValue([
      makeRow(makePayload({ candidateId: 'kcc_dup', label: '重复候选' })),
      makeRow(makePayload({ candidateId: 'kcc_dup', label: '重复候选旧' })),
      makeRow(makePayload({ candidateId: 'kcc_x', label: '候选 X' })),
      makeRow(makePayload({ candidateId: 'kcc_y', label: '候选 Y' })),
    ]);
    const items = await listEmergentCandidateGraph('u1', { limit: 2 });
    expect(items.map((item) => item.candidateId)).toEqual(['kcc_dup', 'kcc_x']);
  });
});

describe('resolveEmergentCandidateAnchor（纯函数：只做 LLM anchorKc 归一精确映射）', () => {
  it('anchorKc 归一（lower + 去空白）后与 view.nodes.label 精确匹配', () => {
    const nodes: EmergentCandidateAnchorNode[] = [
      { id: 'n_binary', label: 'Floating Point Precision' },
      { id: 'n_loop', label: '循环结构' },
    ];
    expect(resolveEmergentCandidateAnchor(
      { label: '二进制小数怎么表示', anchorKc: '  FLOATINGpoint  precision ' },
      nodes,
    )).toEqual({ anchorNodeId: 'n_binary', anchorNodeLabel: 'Floating Point Precision' });
    expect(resolveEmergentCandidateAnchor({ anchorKc: '循环 结构' }, nodes))
      .toEqual({ anchorNodeId: 'n_loop', anchorNodeLabel: '循环结构' });
  });

  it('没有 anchorKc 时，candidate.label 同名/包含/相似都不自动锚定（已删除 label bigram/包含匹配）', () => {
    const nodes: EmergentCandidateAnchorNode[] = [
      { id: 'n_short', label: '浮点数精度' },
      { id: 'n_long', label: '浮点数精度丢失' },
      { id: 'n_loop', label: '循环结构' },
    ];
    // 与节点完全同名
    expect(resolveEmergentCandidateAnchor({ label: '浮点数精度丢失' }, nodes))
      .toEqual({ anchorNodeId: null, anchorNodeLabel: null });
    // 包含节点名
    expect(resolveEmergentCandidateAnchor({ label: '循环结构的嵌套' }, nodes))
      .toEqual({ anchorNodeId: null, anchorNodeLabel: null });
    // 高 bigram 覆盖率（旧实现会锚定）：现在也不猜
    expect(resolveEmergentCandidateAnchor({ label: '浮点数的精度会丢失' }, nodes))
      .toEqual({ anchorNodeId: null, anchorNodeLabel: null });
    // 旧阈值边界样例同样不再命中
    expect(resolveEmergentCandidateAnchor({ label: 'ABC' }, [{ id: 'n_abx', label: 'ABX' }]))
      .toEqual({ anchorNodeId: null, anchorNodeLabel: null });
  });

  it('anchorKc 精确匹配不上时只返回 anchorNodeId=null、anchorNodeLabel=null（不回落原文、不按 label 兜底）', () => {
    const nodes: EmergentCandidateAnchorNode[] = [{ id: 'n_loop', label: '循环结构' }];
    expect(resolveEmergentCandidateAnchor({ label: '循环结构', anchorKc: '  未在图中  ' }, nodes))
      .toEqual({ anchorNodeId: null, anchorNodeLabel: null });
    expect(resolveEmergentCandidateAnchor({ label: '循环结构', anchorKc: '未在图中' }, []))
      .toEqual({ anchorNodeId: null, anchorNodeLabel: null });
    // 仅部分重合的 anchorKc 不算命中，也不回退到 label 相似
    expect(resolveEmergentCandidateAnchor({ label: '循环结构', anchorKc: '循环' }, nodes))
      .toEqual({ anchorNodeId: null, anchorNodeLabel: null });
  });

  it('无 anchorKc（null / 缺失 / 空白）时 anchorNodeId=null、anchorNodeLabel=null', () => {
    const nodes: EmergentCandidateAnchorNode[] = [{ id: 'n_loop', label: '循环结构' }];
    expect(resolveEmergentCandidateAnchor({ label: '循环结构' }, nodes))
      .toEqual({ anchorNodeId: null, anchorNodeLabel: null });
    expect(resolveEmergentCandidateAnchor({ label: '循环结构', anchorKc: null }, nodes))
      .toEqual({ anchorNodeId: null, anchorNodeLabel: null });
    expect(resolveEmergentCandidateAnchor({ anchorKc: '   ' }, nodes))
      .toEqual({ anchorNodeId: null, anchorNodeLabel: null });
  });
});
describe('listEmergentCandidateGraph · A8 gate 决策读投影（additive；不回写候选、不改原字段语义）', () => {
  const gateDecision = (candidateId: string, over: Record<string, unknown> = {}) => ({
    candidateId, keep: true, relevance: 'next_stage', novelty: 'novel', duplicateOf: null, anchorNodeId: null,
    rationale: '理由', confidence: 0.8, ...over,
  });
  const gateRunRow = (decisions: Array<Record<string, unknown>>, over: Record<string, unknown> = {}) => ({
    payload: JSON.stringify({
      schema: EMERGENT_KC_FEED_GATE_RUN_SCHEMA,
      gateRunId: 'gate-run-1', mode: 'on', targetKind: 'stage', pathId: 'path_1', stageNumber: 2,
      ok: true, applied: true, error: null, model: 'gate-model', promptCallId: 'pcl_gate',
      candidatePoolCount: 2, anchorNodeCount: 3, fieldFeedCandidateIds: [], gateKeptCandidateIds: [],
      appliedCandidateIds: [], droppedDecisionCount: 0, decisions,
      occurredAt: '2026-12-20T20:00:00.000Z',
      deadlineMs: 25000, durationMs: 1200, timedOut: false, cacheHit: false, cacheAgeMs: null,
      cacheKey: null, cacheSourceGateRunId: null,
      ...over,
    }),
    occurredAt: new Date('2026-12-20T20:00:00.000Z'),
    pathId: 'path_1',
  });
  const routeFindMany = (candidateRows: unknown[], gateRows: unknown[]) => {
    mockFindMany.mockImplementation(async (args: { where?: { evidenceType?: string } }) => (
      args.where?.evidenceType === EMERGENT_KC_FEED_GATE_RUN_EVIDENCE_KEY ? gateRows : candidateRows
    ));
  };
  const gateQueryOf = () => {
    const call = mockFindMany.mock.calls.find((entry) => (entry[0] as { where?: { evidenceType?: string } }).where?.evidenceType === EMERGENT_KC_FEED_GATE_RUN_EVIDENCE_KEY);
    return call?.[0] as { where: Record<string, unknown> } | undefined;
  };

  it('gate anchorNodeId 优先（仍须在 anchorNodes 中），按 id 映射当前图 label；keep/duplicateOf/审计字段附加输出；不隐藏候选、不改 feedEligible', async () => {
    const candidateRows = [
      makeRow(makePayload({ candidateId: 'kcc_a', anchorKc: '浮点数精度', relation: 'extension', novelty: 'novel', relevance: 'next_stage' })),
      makeRow(makePayload({ candidateId: 'kcc_b', label: '循环不变量候选', anchorKc: null, relation: 'boundary', novelty: 'partial', relevance: 'next_stage' })),
    ];
    routeFindMany(candidateRows, [gateRunRow([
      gateDecision('kcc_a', { keep: true, duplicateOf: null, anchorNodeId: 'cpt_binary' }),
      gateDecision('kcc_b', { keep: false, duplicateOf: 'kcc_a', anchorNodeId: 'cpt_loop' }),
    ])]);
    const items = await listEmergentCandidateGraph('u1', { pathId: 'path_1', anchorNodes: ANCHORS });
    expect(items).toHaveLength(2); // keep=false / duplicateOf 不在 graph 过滤候选（additive 只暴露决策）
    const a = items.find((item) => item.candidateId === 'kcc_a')!;
    expect(a.anchorNodeId).toBe('cpt_binary');
    expect(a.anchorNodeLabel).toBe('二进制小数表示');
    expect(a.anchorSource).toBe('gate');
    expect(a.anchorKc).toBe('浮点数精度');
    expect(a.feedEligible).toBe(true);
    expect(a.gate).toMatchObject({
      schema: 'kc:emergent-feed-gate-projection/v1', gateRunId: 'gate-run-1', mode: 'on', applied: true,
      targetKind: 'stage', stageNumber: 2, pathId: 'path_1', keep: true, duplicateOf: null, anchorNodeId: 'cpt_binary',
      relevance: 'next_stage', novelty: 'novel', decidedAt: '2026-12-20T20:00:00.000Z',
    });
    const b = items.find((item) => item.candidateId === 'kcc_b')!;
    expect(b.anchorNodeId).toBe('cpt_loop');
    expect(b.anchorNodeLabel).toBe('循环结构');
    expect(b.anchorSource).toBe('gate');
    expect(b.gate).toMatchObject({ keep: false, duplicateOf: 'kcc_a', anchorNodeId: 'cpt_loop' });
    // 原字段语义不变：feedEligible 仍只读 payload 分诊字段（不因 duplicateOf/keep 改写）
    expect(b.feedEligible).toBe(true);
    // 原 20 字段仍在且未被 gate 改写 label/claim/quote
    expect(items[0].label).toBe('浮点数精度丢失');
    expect(items[0].claim).toBe('浮点数精度丢失');
    expect(items[0].quote).toBe('我原来不知道浮点数会精度丢失');
    // gate 投影查询：只读 run 账本、按 pathId 收敛（没有任何新写入）
    const gateQuery = gateQueryOf();
    expect(gateQuery?.where).toMatchObject({ userId: 'u1', pathId: 'path_1', evidenceType: EMERGENT_KC_FEED_GATE_RUN_EVIDENCE_KEY });
    expect(mockFindMany).toHaveBeenCalledTimes(2);
  });

  it('gate anchorNodeId 不在当前 anchorNodes → 回落 anchorKc 精确映射（anchorSource=anchorKc）或 null；shadow 决策也投影但标 applied=false', async () => {
    const candidateRows = [
      makeRow(makePayload({ candidateId: 'kcc_a', anchorKc: '浮点数精度' })),
      makeRow(makePayload({ candidateId: 'kcc_b', label: '未挂接候选', anchorKc: null })),
    ];
    routeFindMany(candidateRows, [gateRunRow([
      gateDecision('kcc_a', { anchorNodeId: 'cpt_not_in_view' }),
      gateDecision('kcc_b', { anchorNodeId: 'cpt_also_missing' }),
    ], { mode: 'shadow', applied: false })]);
    const items = await listEmergentCandidateGraph('u1', { anchorNodes: ANCHORS });
    const a = items.find((item) => item.candidateId === 'kcc_a')!;
    expect(a.anchorNodeId).toBe('cpt_float');
    expect(a.anchorSource).toBe('anchorKc');
    expect(a.gate?.anchorNodeId).toBe('cpt_not_in_view'); // 原决策保留审计
    expect(a.gate?.mode).toBe('shadow');
    expect(a.gate?.applied).toBe(false);
    const b = items.find((item) => item.candidateId === 'kcc_b')!;
    expect(b.anchorNodeId).toBeNull();
    expect(b.anchorNodeLabel).toBeNull();
    expect(b.anchorSource).toBeNull();
    expect(b.gate?.anchorNodeId).toBe('cpt_also_missing');
  });

  it('gate 投影读取失败 best-effort：回落 anchorKc、不丢候选、不出现 gate/anchorSource 字段（旧 20 字段形状）', async () => {
    const candidateRows = [makeRow(makePayload({ candidateId: 'kcc_a', anchorKc: '浮点数精度' }))];
    mockFindMany.mockImplementation(async (args: { where?: { evidenceType?: string } }) => {
      if (args.where?.evidenceType === EMERGENT_KC_FEED_GATE_RUN_EVIDENCE_KEY) throw new Error('gate db down');
      return candidateRows;
    });
    const items = await listEmergentCandidateGraph('u1', { anchorNodes: ANCHORS });
    expect(items).toHaveLength(1);
    expect(items[0].anchorNodeId).toBe('cpt_float');
    expect(items[0]).not.toHaveProperty('gate');
    expect(items[0]).not.toHaveProperty('anchorSource');
    expect(Object.keys(items[0])).toEqual(ITEM_KEYS);
  });

  it('失败/超时 gate run（ok=false）不参与投影；无 gate 行时保持旧形状', async () => {
    const candidateRows = [makeRow(makePayload({ candidateId: 'kcc_a', anchorKc: '浮点数精度' }))];
    routeFindMany(candidateRows, [gateRunRow([gateDecision('kcc_a', { anchorNodeId: 'cpt_binary' })], { ok: false, applied: false, timedOut: true, error: 'EMERGENT_FEED_GATE_TIMEOUT', decisions: [] })]);
    const failedOnly = await listEmergentCandidateGraph('u1', { anchorNodes: ANCHORS });
    expect(failedOnly[0].anchorNodeId).toBe('cpt_float');
    expect(failedOnly[0]).not.toHaveProperty('gate');
    routeFindMany(candidateRows, []);
    const none = await listEmergentCandidateGraph('u1', { anchorNodes: ANCHORS });
    expect(Object.keys(none[0])).toEqual(ITEM_KEYS);
  });
});
describe('A12 graph：NFKC 身份归一只用于 legacy id / anchorKc 精确映射（不按 label 相似、不改展示）', () => {
  it('旧 payload 缺 candidateId：全角/半角 label 归一为同一 legacy id 并去重；展示 label 保留首条原文', async () => {
    const full = makePayload({ label: 'ＡＢＣ 候选', provenance: { sessionId: 'sess_old' } });
    delete full.candidateId;
    const half = makePayload({ label: 'abc候选', provenance: { sessionId: 'sess_old' } });
    delete half.candidateId;
    mockFindMany.mockResolvedValue([
      makeRow(full, { occurredAt: new Date('2026-12-20T10:00:00.000Z') }),
      makeRow(half, { occurredAt: new Date('2026-12-20T09:00:00.000Z') }),
    ]);
    const items = await listEmergentCandidateGraph('u1');
    expect(items).toHaveLength(1);
    expect(items[0].candidateId).toMatch(/^kcc_legacy_[0-9a-f]{20}$/);
    expect(items[0].label).toBe('ＡＢＣ 候选');
  });

  it('anchorKc 精确映射同口径 NFKC（全角/空白差异可归一命中）；仍不做 label 相似匹配', () => {
    const nodes: EmergentCandidateAnchorNode[] = [
      { id: 'n_def', label: 'ABC 定义' },
      { id: 'n_other', label: 'ABC 定义与推论' },
    ];
    expect(resolveEmergentCandidateAnchor({ anchorKc: 'ＡＢＣ定义' }, nodes))
      .toEqual({ anchorNodeId: 'n_def', anchorNodeLabel: 'ABC 定义' });
    // 仅包含/相似不命中；候选 label 同名也不兜底
    expect(resolveEmergentCandidateAnchor({ label: 'ABC 定义', anchorKc: 'ABC 定义与推论' }, nodes))
      .toEqual({ anchorNodeId: 'n_other', anchorNodeLabel: 'ABC 定义与推论' });
    expect(resolveEmergentCandidateAnchor({ label: 'ABC 定义' }, nodes))
      .toEqual({ anchorNodeId: null, anchorNodeLabel: null });
    expect(resolveEmergentCandidateAnchor({ anchorKc: 'ABC定义与' }, nodes))
      .toEqual({ anchorNodeId: null, anchorNodeLabel: null });
  });

  it('R19 anchorKc 归一：引号/书名号/序号/全角空白/端点标点可命中；kcId 可映射节点 id；撞名歧义不猜', () => {
    const nodes: EmergentCandidateAnchorNode[] = [
      { id: 'n_float', label: '浮点数精度' },
      { id: 'n_chain', label: '因果链条' },
      { id: 'kc-2', label: '控制体动量分析' },
      { id: 'n_first', label: '第一性原理' },
    ];
    expect(resolveEmergentCandidateAnchor({ anchorKc: '「浮点数精度」' }, nodes))
      .toEqual({ anchorNodeId: 'n_float', anchorNodeLabel: '浮点数精度' });
    expect(resolveEmergentCandidateAnchor({ anchorKc: '《因果链条》' }, nodes))
      .toEqual({ anchorNodeId: 'n_chain', anchorNodeLabel: '因果链条' });
    expect(resolveEmergentCandidateAnchor({ anchorKc: '1. 浮点数精度' }, nodes))
      .toEqual({ anchorNodeId: 'n_float', anchorNodeLabel: '浮点数精度' });
    expect(resolveEmergentCandidateAnchor({ anchorKc: '浮点数　精度。' }, nodes))
      .toEqual({ anchorNodeId: 'n_float', anchorNodeLabel: '浮点数精度' });
    expect(resolveEmergentCandidateAnchor({ anchorKc: 'kc-2' }, nodes))
      .toEqual({ anchorNodeId: 'kc-2', anchorNodeLabel: '控制体动量分析' });
    // 序号归一不得误伤以「第一」开头的正常概念名
    expect(resolveEmergentCandidateAnchor({ anchorKc: '第一性原理' }, nodes))
      .toEqual({ anchorNodeId: 'n_first', anchorNodeLabel: '第一性原理' });
    // 歧义保护：两个不同节点归一后同名 → 不猜（宁可未锚定，不可锚错）
    const ambiguous: EmergentCandidateAnchorNode[] = [
      { id: 'n_a', label: '浮点数精度' },
      { id: 'n_b', label: '《浮点数精度》' },
    ];
    expect(resolveEmergentCandidateAnchor({ anchorKc: '「浮点数精度」' }, ambiguous))
      .toEqual({ anchorNodeId: null, anchorNodeLabel: null });
    // 仍不做包含/相似匹配
    expect(resolveEmergentCandidateAnchor({ anchorKc: '浮点数' }, nodes))
      .toEqual({ anchorNodeId: null, anchorNodeLabel: null });
  });

  it('2026-12-24：尾部括号别名/补充说明与端点分隔符归一——概念（别名）/概念(说明) 精确命中同一节点；双别名节点歧义仍返回 null', () => {
    const single: EmergentCandidateAnchorNode[] = [{ id: 'n_precision', label: '浮点数精度（双精度误差）' }];
    expect(resolveEmergentCandidateAnchor({ anchorKc: '浮点数精度' }, single))
      .toEqual({ anchorNodeId: 'n_precision', anchorNodeLabel: '浮点数精度（双精度误差）' });
    expect(resolveEmergentCandidateAnchor({ anchorKc: '「浮点数精度」(别名)。' }, single))
      .toEqual({ anchorNodeId: 'n_precision', anchorNodeLabel: '浮点数精度（双精度误差）' });
    expect(resolveEmergentCandidateAnchor({ anchorKc: '浮点数精度 / ' }, single))
      .toEqual({ anchorNodeId: 'n_precision', anchorNodeLabel: '浮点数精度（双精度误差）' });
    // 同名但括号补充不同的两个节点 → 归一撞键，歧义保护不猜
    const ambiguous: EmergentCandidateAnchorNode[] = [
      { id: 'n_single', label: '浮点数精度（单精度）' },
      { id: 'n_double', label: '浮点数精度（双精度）' },
    ];
    expect(resolveEmergentCandidateAnchor({ anchorKc: '浮点数精度' }, ambiguous))
      .toEqual({ anchorNodeId: null, anchorNodeLabel: null });
    // 仍不做包含匹配：不同概念不得误命中
    expect(resolveEmergentCandidateAnchor({ anchorKc: '浮点数' }, single))
      .toEqual({ anchorNodeId: null, anchorNodeLabel: null });
  });
});
