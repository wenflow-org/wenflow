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
