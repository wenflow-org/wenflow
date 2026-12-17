import {
  KNOWLEDGE_CANVAS_SCHEMA,
  deriveBoardFacts,
  isKnowledgeCanvas,
  validateKnowledgeCanvas,
  type KnowledgeCanvasV1,
} from '../knowledge-canvas';

const baseCanvas = (): Record<string, unknown> => ({
  schema: KNOWLEDGE_CANVAS_SCHEMA,
  title: '同一件事，两套归因',
  kcRefs: [{ kcId: 'kc-1a', truthCardVersion: 'truthCard/v1@2026-12-17.1' }],
  skeleton: { kind: 'axis-points', id: 'sk-attribution', frozen: true },
  nodes: [
    { id: 'n1', label: '内在', role: 'axis-end', truthCardRef: 'kc-1a.c1' },
    { id: 'n2', label: '外在', role: 'axis-end' },
    { id: 'n3', label: '脑子太笨，连这点事都搞不定', role: 'case', status: 'confirmed', truthCardRef: 'kc-1a.c1' },
    { id: 'n4', label: '懒=习得性无助', role: 'misconception', status: 'refuted', truthCardRef: 'kc-1a.c3' },
  ],
  edges: [
    { from: 'n3', to: 'n1', relation: 'is_a', truthCardRef: 'kc-1a.c1' },
    { from: 'n1', to: 'n2', relation: 'contrasts_with' },
  ],
  layers: { skeleton: true, boundary: false, misconception: true, evidence: false, tension: false },
  evidenceAnchors: [
    { anchorId: 'ea1', role: 'support', status: 'view-only', messageId: 6534, quoteSha: 'a'.repeat(40), turn: 2, kcId: 'kc-1a' },
  ],
  misconceptions: [{ id: 'm1', truthCardRef: 'kc-1a.c3', status: 'suspected', evidenceIds: [] }],
  patchSeq: 2,
});

function errorCodes(input: unknown): string[] {
  const result = validateKnowledgeCanvas(input);
  if (result.ok === false) return result.errors.map((e) => e.code);
  return [];
}

describe('knowledge-canvas/v1 validator', () => {
  it('accepts the minimal typed spec and normalizes missing optional fields', () => {
    const result = validateKnowledgeCanvas(baseCanvas());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.canvas.schema).toBe('knowledge-canvas/v1');
    expect(result.canvas.nodes.find((n) => n.id === 'n2')).toMatchObject({ status: 'hypothesis' });
    expect(result.canvas.misconceptions[0]).toMatchObject({ evidenceIds: [] });
    expect(isKnowledgeCanvas(result.canvas)).toBe(true);
    expect(isKnowledgeCanvas({ ...baseCanvas(), schema: 'other' })).toBe(false);
  });

  it('rejects wrong schema, missing title and empty kcRefs', () => {
    const wrongSchema = { ...baseCanvas(), schema: 'knowledge-canvas/v0' };
    expect(errorCodes(wrongSchema)).toContain('schema');
    const noTitle = { ...baseCanvas(), title: '   ' };
    expect(errorCodes(noTitle)).toContain('title');
    const noKc = { ...baseCanvas(), kcRefs: [] };
    expect(errorCodes(noKc)).toContain('kcRefs');
    const noVersion = { ...baseCanvas(), kcRefs: [{ kcId: 'kc-1a' }] };
    expect(errorCodes(noVersion)).toContain('truthCardVersion');
  });

  it('rejects unknown skeleton kind and missing frozen flag', () => {
    expect(errorCodes({ ...baseCanvas(), skeleton: { kind: 'mind-map', id: 'sk', frozen: true } })).toContain('skeleton-kind');
    expect(errorCodes({ ...baseCanvas(), skeleton: { kind: 'case-grid', id: 'sk' } })).toContain('skeleton-frozen');
  });

  it('rejects duplicate node ids and unknown roles', () => {
    const nodes = (baseCanvas().nodes as Array<Record<string, unknown>>).concat([{ id: 'n1', label: '重复', role: 'axis-end' }]);
    expect(errorCodes({ ...baseCanvas(), nodes })).toContain('node-id-duplicate');
    const badRole = [{ id: 'n1', label: 'A', role: 'free-text' }];
    expect(errorCodes({ ...baseCanvas(), nodes: badRole })).toContain('node-role');
  });

  it('requires both edge endpoints to reference existing nodes and a known relation', () => {
    const edges = [{ from: 'n3', to: 'missing-node', relation: 'is_a' }];
    expect(errorCodes({ ...baseCanvas(), edges })).toContain('edge-to');
    const badRelation = [{ from: 'n1', to: 'n2', relation: 'causes' }];
    expect(errorCodes({ ...baseCanvas(), edges: badRelation })).toContain('edge-relation');
  });

  it('forbids confirmed nodes without truthCardRef while allowing hypothesis/refuted', () => {
    const nodes = [{ id: 'n1', label: 'A', role: 'case', status: 'confirmed' }];
    expect(errorCodes({ ...baseCanvas(), nodes })).toContain('confirmed-without-ref');
    const hypothesis = [{ id: 'n1', label: 'A', role: 'case', status: 'hypothesis' }];
    expect(errorCodes({ ...baseCanvas(), nodes: hypothesis, edges: [] })).toEqual([]);
    const refuted = [{ id: 'n1', label: 'A', role: 'misconception', status: 'refuted' }];
    expect(errorCodes({ ...baseCanvas(), nodes: refuted, edges: [] })).toEqual([]);
  });

  it('requires a valid evidence anchor identity and only view-only status', () => {
    const noIdentity = [{ anchorId: 'ea1', role: 'support', status: 'view-only' }];
    expect(errorCodes({ ...baseCanvas(), evidenceAnchors: noIdentity })).toContain('anchor-identity');
    const onlyMessage = [{ anchorId: 'ea1', role: 'support', status: 'view-only', messageId: 7 }];
    expect(errorCodes({ ...baseCanvas(), evidenceAnchors: onlyMessage })).toContain('anchor-identity');
    const mutating = [{ anchorId: 'ea1', role: 'support', status: 'scored', evidenceId: 'lev_1' }];
    expect(errorCodes({ ...baseCanvas(), evidenceAnchors: mutating })).toContain('anchor-status');
    const evidenceOnly = [{ anchorId: 'ea1', role: 'boundary', status: 'view-only', evidenceId: 'lev_1' }];
    expect(errorCodes({ ...baseCanvas(), evidenceAnchors: evidenceOnly })).toEqual([]);
  });

  it('validates layers and patchSeq', () => {
    expect(errorCodes({ ...baseCanvas(), layers: { skeleton: true, boundary: 'yes' } })).toContain('layer-boolean');
    expect(errorCodes({ ...baseCanvas(), patchSeq: -1 })).toContain('patchSeq');
    expect(errorCodes({ ...baseCanvas(), patchSeq: 1.5 })).toContain('patchSeq');
    expect(errorCodes({ ...baseCanvas(), layers: { skeleton: true } })).toEqual([]);
  });

  it('forbids a confirmed misconception without a truthCardRef', () => {
    const misconceptions = [{ id: 'm1', status: 'confirmed', evidenceIds: [] }];
    expect(errorCodes({ ...baseCanvas(), misconceptions })).toContain('confirmed-without-ref');
    const suspected = [{ id: 'm1', status: 'suspected', evidenceIds: [] }];
    expect(errorCodes({ ...baseCanvas(), misconceptions: suspected })).toEqual([]);
  });

  it('rejects non-object input instead of throwing', () => {
    expect(errorCodes(null)).toEqual(['not-object']);
    expect(errorCodes('knowledge-canvas/v1')).toEqual(['not-object']);
  });
});

describe('deriveBoardFacts', () => {
  it('is deterministic and derives summary from the structured spec only', () => {
    const valid = validateKnowledgeCanvas(baseCanvas());
    if (!valid.ok) throw new Error('fixture must be valid');
    const withModelText = { ...baseCanvas(), visualSummary: '模型自己写的：可拖动圆点、连线、右侧卡片' };
    const validWithModelText = validateKnowledgeCanvas(withModelText);
    if (!validWithModelText.ok) throw new Error('fixture with unknown field should stay valid');
    const facts = deriveBoardFacts(valid.canvas);
    const factsAgain = deriveBoardFacts(valid.canvas);
    expect(factsAgain).toEqual(facts);
    expect(facts).toMatchObject({ factsVersion: 'boardFacts/v1', schema: 'knowledge-canvas/v1', interactive: false, patchSeq: 2 });
    expect(facts.skeleton).toEqual({ kind: 'axis-points', id: 'sk-attribution', frozen: true });
    expect(facts.nodes.map((n) => n.label)).toContain('内在');
    expect(facts.edges).toHaveLength(2);
    expect(facts.layers).toMatchObject({ skeleton: true, misconception: true, boundary: false });
    expect(facts.evidenceAnchors).toHaveLength(1);
    expect(facts.summary).toContain('同一件事，两套归因');
    expect(facts.summary).toContain('骨架 axis-points（已冻结）');
    expect(facts.summary).toContain('证据锚点 1 个');
    expect(facts.summary).not.toContain('模型自己写的');
    expect(deriveBoardFacts(validWithModelText.canvas).summary).toBe(facts.summary);
  });

  it('does not mark typed canvases interactive', () => {
    const valid = validateKnowledgeCanvas(baseCanvas());
    if (!valid.ok) throw new Error('fixture must be valid');
    const facts = deriveBoardFacts(valid.canvas);
    expect(facts.interactive).toBe(false);
  });

  it('throws when asked to derive from an invalid spec', () => {
    expect(() => deriveBoardFacts({ ...baseCanvas(), schema: 'bad' } as unknown as KnowledgeCanvasV1)).toThrow(/knowledge-canvas/);
  });
});
