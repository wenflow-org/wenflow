/**
 * 涌现候选 overlay 服务单测（task-12）
 *
 * 覆盖：查询条件 / pathId 过滤、candidateId 去重取最新、旧 payload 默认值、anchor 解析、
 * feedEligible、limit（默认 30 / 扫描 80）、坏 payload 跳过、契约字段集合与顺序。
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
  EMERGENT_CANDIDATE_ANCHOR_MIN_COVERAGE,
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

  it('旧确定性 payload 缺语义字段/claim/kind/createdAt 时回落默认值', async () => {
    const legacy = makePayload({
      candidateId: 'kcc_old',
      label: '循环不变量',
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
      label: '循环不变量',
      claim: '循环不变量',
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
      feedEligible: true,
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
        makePayload({ candidateId: 'kcc_2', label: '循环不变量', relation: 'extension', novelty: 'novel' }),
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

  it('anchor 集成：anchorKc 精确匹配优先；否则 candidate.label 相似匹配；未命中保留 anchorKc 原文', async () => {
    mockFindMany.mockResolvedValue([
      makeRow(makePayload({ candidateId: 'kcc_exact', label: '二进制小数怎么表示', anchorKc: '  循环 结构 ' })),
      makeRow(makePayload({ candidateId: 'kcc_fuzzy', label: '二进制小数怎么表示', anchorKc: '未出现在图中的锚点' })),
      makeRow(makePayload({ candidateId: 'kcc_none', label: '完全无关的主题', anchorKc: '未出现在图中的锚点' })),
      makeRow(makePayload({ candidateId: 'kcc_null', label: '完全无关的主题' })),
    ]);
    const items = await listEmergentCandidateGraph('u1', { anchorNodes: ANCHORS });
    expect(items[0]).toMatchObject({ anchorKc: '循环 结构', anchorNodeId: 'cpt_loop', anchorNodeLabel: '循环结构' });
    expect(items[1]).toMatchObject({ anchorKc: '未出现在图中的锚点', anchorNodeId: 'cpt_binary', anchorNodeLabel: '二进制小数表示' });
    expect(items[2]).toMatchObject({ anchorKc: '未出现在图中的锚点', anchorNodeId: null, anchorNodeLabel: '未出现在图中的锚点' });
    expect(items[3]).toMatchObject({ anchorKc: null, anchorNodeId: null, anchorNodeLabel: null });
  });

  it('feedEligible：novelty=already_covered 或 relation=restatement 任一命中为 false，其余为 true', async () => {
    const cases = [
      { candidateId: 'kcc_a', novelty: 'novel', relation: 'extension', expected: true },
      { candidateId: 'kcc_b', novelty: 'already_covered', relation: 'extension', expected: false },
      { candidateId: 'kcc_c', novelty: 'novel', relation: 'restatement', expected: false },
      { candidateId: 'kcc_d', novelty: 'already_covered', relation: 'restatement', expected: false },
      { candidateId: 'kcc_e', novelty: 'partial', relation: 'boundary', expected: true },
    ];
    mockFindMany.mockResolvedValue(cases.map((item) => makeRow(makePayload({
      candidateId: item.candidateId,
      novelty: item.novelty,
      relation: item.relation,
    }))));
    const items = await listEmergentCandidateGraph('u1');
    expect(items.map((item) => [item.candidateId, item.novelty, item.relation, item.feedEligible]))
      .toEqual(cases.map((item) => [item.candidateId, item.novelty, item.relation, item.expected]));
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

describe('resolveEmergentCandidateAnchor（纯函数）', () => {
  it('anchorKc 归一（lower + 去空白）精确匹配 label，且优先于 candidate.label 的相似匹配', () => {
    const nodes: EmergentCandidateAnchorNode[] = [
      { id: 'n_binary', label: 'Floating Point Precision' },
      { id: 'n_loop', label: '循环结构' },
    ];
    expect(resolveEmergentCandidateAnchor(
      { label: '二进制小数怎么表示', anchorKc: '  FLOATINGpoint  precision ' },
      nodes,
    )).toEqual({ anchorNodeId: 'n_binary', anchorNodeLabel: 'Floating Point Precision' });
  });

  it('candidate.label 精确同名 > 包含 > 部分 bigram 覆盖，并取覆盖率最高者', () => {
    const nodes: EmergentCandidateAnchorNode[] = [
      { id: 'n_short', label: '浮点数精度' },
      { id: 'n_long', label: '浮点数精度丢失' },
      { id: 'n_loop', label: '循环结构' },
    ];
    expect(resolveEmergentCandidateAnchor({ label: '浮点数精度丢失' }, nodes))
      .toEqual({ anchorNodeId: 'n_long', anchorNodeLabel: '浮点数精度丢失' });
    expect(resolveEmergentCandidateAnchor({ label: '循环结构的嵌套' }, nodes))
      .toEqual({ anchorNodeId: 'n_loop', anchorNodeLabel: '循环结构' });
    // 与两个节点都只有部分 bigram 覆盖：n_long=4/8=0.5 > n_short=3/8=0.375
    expect(resolveEmergentCandidateAnchor({ label: '浮点数的精度会丢失' }, nodes))
      .toEqual({ anchorNodeId: 'n_long', anchorNodeLabel: '浮点数精度丢失' });
  });

  it('bigram 覆盖率阈值 0.34：>= 阈值命中、< 阈值不命中', () => {
    const nodes: EmergentCandidateAnchorNode[] = [{ id: 'n_abx', label: 'ABX' }];
    expect(EMERGENT_CANDIDATE_ANCHOR_MIN_COVERAGE).toBe(0.34);
    // ABC：命中 1/2 = 0.5 -> 命中
    expect(resolveEmergentCandidateAnchor({ label: 'ABC' }, nodes))
      .toEqual({ anchorNodeId: 'n_abx', anchorNodeLabel: 'ABX' });
    // ABCD：命中 1/3 ≈ 0.333 < 0.34 -> 不命中
    expect(resolveEmergentCandidateAnchor({ label: 'ABCD' }, nodes))
      .toEqual({ anchorNodeId: null, anchorNodeLabel: null });
  });

  it('未命中时 anchorNodeId=null，anchorNodeLabel 回落原始 anchorKc；无 anchorKc 则 null', () => {
    const nodes: EmergentCandidateAnchorNode[] = [{ id: 'n_loop', label: '循环结构' }];
    expect(resolveEmergentCandidateAnchor({ label: '完全无关主题', anchorKc: '  未在图中  ' }, nodes))
      .toEqual({ anchorNodeId: null, anchorNodeLabel: '未在图中' });
    expect(resolveEmergentCandidateAnchor({ label: '完全无关主题' }, nodes))
      .toEqual({ anchorNodeId: null, anchorNodeLabel: null });
    expect(resolveEmergentCandidateAnchor({ label: '循环结构', anchorKc: '未知锚点' }, []))
      .toEqual({ anchorNodeId: null, anchorNodeLabel: '未知锚点' });
  });
});
