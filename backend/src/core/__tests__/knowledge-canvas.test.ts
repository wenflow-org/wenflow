import {
  KNOWLEDGE_CANVAS_SCHEMA,
  AXIS_POINT_SIDE_X,
  assertAxisPointSides,
  deriveAxisPointLayout,
  deriveBoardFacts,
  evaluateBoardReferences,
  renderKnowledgeCanvasSvg,
  summarizeBoardReferenceTelemetry,
  isKnowledgeCanvas,
  validateKnowledgeCanvas,
  type KnowledgeCanvasV1,
} from '../knowledge-canvas';
import {
  applyBoardPatch,
  applyBoardPatchEvents,
  boardSkeletonHash,
  buildBoardEvidenceEventsFromLesson,
  computeBoardPatchId,
  resolveBoardAction,
  summarizeBoardPatchUsage,
  type BoardPatchEvent,
  type BoardPatchUsage,
} from '../../services/ai-teaching/board-controller';
import {
  applyTypedCanvasPatchToBoard,
  boardPromptInputForTeacher,
  describeBoardForTeacher,
  describeBoardSchemaForTicket,
  knowledgeCanvasFromBoard,
  openBoard,
  studentVisibleBoard,
} from '../../services/ai-teaching/board-state';
import { applyTurnVisualsPipeline } from '../../services/ai-teaching/teaching-turn-engine.visuals';
import {
  auditVisualCanvasGeometry,
  normalizeVisualCanvasSpec,
  validateVisualCanvasHtml,
} from '../../skills/teaching-turn/visual-canvas-guard';
import {
  evaluateTeachingTurnBoardReferences,
  normalizeTeachingFigureForProbe,
  teachingTurnPromptSpec,
} from '../../skills/teaching-turn';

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

// ─────────────────────────────────────────────────────────────────────────────
// D4 / D13 类：axis-points typed 布局、点侧断言与确定性渲染（多 case）
// ─────────────────────────────────────────────────────────────────────────────

const axisCanvas = (): Record<string, unknown> => ({
  schema: KNOWLEDGE_CANVAS_SCHEMA,
  title: '同一件事的两套归因',
  kcRefs: [{ kcId: 'kc-1a', truthCardVersion: 'truthCard/v1@2026-12-17.1' }],
  skeleton: { kind: 'axis-points', id: 'sk-attribution-3', frozen: true },
  nodes: [
    { id: 'ax-in', label: '内在', role: 'axis-end' },
    { id: 'ax-ex', label: '外在', role: 'axis-end' },
    { id: 'ax-st', label: '稳定', role: 'axis-end' },
    { id: 'ax-un', label: '不稳定', role: 'axis-end' },
    { id: 'ax-ge', label: '普遍', role: 'axis-end' },
    { id: 'ax-sp', label: '具体', role: 'axis-end' },
    { id: 'p1', label: '脑子太笨，连这点事都搞不定', role: 'case', status: 'hypothesis' },
    { id: 'p2', label: '这次排班表没提前确认', role: 'case', status: 'hypothesis' },
  ],
  edges: [],
  layers: { skeleton: true, boundary: false, misconception: false, evidence: true, tension: false },
  evidenceAnchors: [
    { anchorId: 'ea1', role: 'support', status: 'view-only', messageId: 6534, quoteSha: 'a'.repeat(40), turn: 2, kcId: 'kc-1a', quote: '脑子太笨，连这点事都搞不定', nodeId: 'p1' },
    { anchorId: 'ea2', role: 'support', status: 'view-only', messageId: 6536, quoteSha: 'b'.repeat(40), turn: 4, kcId: 'kc-1a', quote: '这次排班表没提前确认', nodeId: 'p2' },
  ],
  misconceptions: [],
  patchSeq: 2,
  axisPoints: {
    axes: [
      { id: 'axis-in-ex', leftNodeId: 'ax-in', rightNodeId: 'ax-ex' },
      { id: 'axis-st-un', leftNodeId: 'ax-st', rightNodeId: 'ax-un' },
      { id: 'axis-ge-sp', leftNodeId: 'ax-ge', rightNodeId: 'ax-sp' },
    ],
    points: [
      { nodeId: 'p1', axisId: 'axis-in-ex', side: 'left' },
      { nodeId: 'p1', axisId: 'axis-st-un', side: 'left' },
      { nodeId: 'p1', axisId: 'axis-ge-sp', side: 'left' },
      { nodeId: 'p2', axisId: 'axis-in-ex', side: 'right' },
      { nodeId: 'p2', axisId: 'axis-st-un', side: 'right' },
      { nodeId: 'p2', axisId: 'axis-ge-sp', side: 'right' },
    ],
  },
});

const twoAxisCanvas = (): Record<string, unknown> => ({
  schema: KNOWLEDGE_CANVAS_SCHEMA,
  title: '两种标准的取舍',
  kcRefs: [{ kcId: 'kc-2b', truthCardVersion: 'truthCard/v1@2026-12-18.1' }],
  skeleton: { kind: 'axis-points', id: 'sk-tradeoff', frozen: false },
  nodes: [
    { id: 'ax-a-left', label: '左端A', role: 'axis-end' },
    { id: 'ax-a-right', label: '右端A', role: 'axis-end' },
    { id: 'ax-b-left', label: '左端B', role: 'axis-end' },
    { id: 'ax-b-right', label: '右端B', role: 'axis-end' },
    { id: 'q1', label: '情形一', role: 'case', status: 'hypothesis' },
    { id: 'q2', label: '情形二', role: 'case', status: 'hypothesis' },
  ],
  edges: [],
  layers: { skeleton: true, boundary: false, misconception: false, evidence: false, tension: false },
  evidenceAnchors: [],
  misconceptions: [],
  patchSeq: 0,
  axisPoints: {
    axes: [
      { id: 'axis-x', leftNodeId: 'ax-a-left', rightNodeId: 'ax-a-right' },
      { id: 'axis-y', leftNodeId: 'ax-b-left', rightNodeId: 'ax-b-right' },
    ],
    points: [
      { nodeId: 'q1', axisId: 'axis-x', side: 'left' },
      { nodeId: 'q2', axisId: 'axis-x', side: 'right' },
      { nodeId: 'q2', axisId: 'axis-y', side: 'right' },
    ],
  },
});

function validated(input: unknown): KnowledgeCanvasV1 {
  const res = validateKnowledgeCanvas(input);
  if (res.ok === false) throw new Error('fixture invalid: ' + JSON.stringify(res.errors));
  return res.canvas;
}

describe('axis-points：布局 / 点侧断言 / 渲染（三轴与两轴多 case）', () => {
  it('三轴：左点 x=0.12、右点 x=0.88；chips 等于对应端点标签；点侧断言通过', () => {
    const canvas = validated(axisCanvas());
    const layout = deriveAxisPointLayout(canvas)!;
    expect(layout.axes).toHaveLength(3);
    const p1 = layout.points.find((p) => p.nodeId === 'p1')!;
    const p2 = layout.points.find((p) => p.nodeId === 'p2')!;
    expect(p1.placements.map((pl) => pl.x)).toEqual([0.12, 0.12, 0.12]);
    expect(p2.placements.map((pl) => pl.x)).toEqual([0.88, 0.88, 0.88]);
    expect(p1.chips).toEqual(['内在', '稳定', '普遍']);
    expect(p2.chips).toEqual(['外在', '不稳定', '具体']);
    expect(layout.axes[0].points.map((p) => p.side)).toEqual(['left', 'right']);
    expect(assertAxisPointSides(canvas)).toEqual({ ok: true, checked: 6, issues: [] });
    expect(AXIS_POINT_SIDE_X.left).toBeGreaterThanOrEqual(0.10);
    expect(AXIS_POINT_SIDE_X.left).toBeLessThanOrEqual(0.15);
    expect(AXIS_POINT_SIDE_X.right).toBeGreaterThanOrEqual(0.85);
    expect(AXIS_POINT_SIDE_X.right).toBeLessThanOrEqual(0.90);
  });

  it('两轴多 case：同轴左右各一点 + 另轴只落一侧，断言同样通过', () => {
    const canvas = validated(twoAxisCanvas());
    const layout = deriveAxisPointLayout(canvas)!;
    expect(layout.axes.map((a) => a.id)).toEqual(['axis-x', 'axis-y']);
    expect(layout.points.find((p) => p.nodeId === 'q1')!.chips).toEqual(['左端A']);
    expect(layout.points.find((p) => p.nodeId === 'q2')!.chips).toEqual(['右端A', '右端B']);
    expect(assertAxisPointSides(canvas).ok).toBe(true);
  });

  it('点侧断言能抓出坐标反向与 chip 不一致（防止点侧与标签方向相反）', () => {
    const layout = deriveAxisPointLayout(validated(axisCanvas()))!;
    const tampered = {
      ...layout,
      axes: layout.axes.map((a, i) => i === 0
        ? { ...a, points: a.points.map((p) => (p.nodeId === 'p1' ? { ...p, x: 0.9 } : p)) }
        : a),
    };
    const bad = assertAxisPointSides(tampered);
    expect(bad.ok).toBe(false);
    expect(bad.issues.some((i) => i.code === 'point-side-band')).toBe(true);

    const chipBad = {
      ...layout,
      axes: layout.axes.map((a, i) => i === 1
        ? { ...a, points: a.points.map((p) => (p.nodeId === 'p1' ? { ...p, chip: '外在' } : p)) }
        : a),
    };
    expect(assertAxisPointSides(chipBad).issues.some((i) => i.code === 'chip-endpoint-mismatch')).toBe(true);
  });

  it('渲染：点坐标按 side 落在 12% / 88%，含 chips、消息锚定原话（不露内部回合号）；确定性且通过安全与几何审计', () => {
    const canvas = validated(axisCanvas());
    const html = renderKnowledgeCanvasSvg(canvas);
    expect(renderKnowledgeCanvasSvg(canvas)).toBe(html);
    expect(validateVisualCanvasHtml(html).ok).toBe(true);
    expect(auditVisualCanvasGeometry(html)).toEqual([]);
    expect([...html.matchAll(/data-node-id="p1" data-side="left" data-x="([^"]+)"/g)].map((m) => m[1])).toEqual(['0.12', '0.12', '0.12']);
    expect([...html.matchAll(/data-node-id="p2" data-side="right" data-x="([^"]+)"/g)].map((m) => m[1])).toEqual(['0.88', '0.88', '0.88']);
    expect(html).toContain('内在');
    expect(html).toContain('外在');
    expect(html).toContain('脑子太笨，连这点事都搞不定');
    expect(html).toContain('这次排班表没提前确认');
    // 2026-12-24：回合号是内部排序字段，学员可见文本不再带「· T{n}」
    expect(html).not.toMatch(/· T\d+/);
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<input');
    expect(html).not.toContain('拖动');
  });

  it('渲染：axis-points 也输出可读 HTML 轴行（端点/落点/中文，不露 层/patchSeq，无 SVG 重叠）', () => {
    const html = renderKnowledgeCanvasSvg(validated(axisCanvas()));
    expect(html).toContain('wf-kc__axis');
    expect(html).toContain('定位轴');
    expect(html).toContain('内在');
    expect(html).toContain('外在');
    expect(html).toContain('脑子太笨，连这点事都搞不定');
    expect(html).toContain('data-node-id="p1" data-side="left" data-x="0.12"');
    expect(html).toContain('data-node-id="p2" data-side="right" data-x="0.88"');
    expect(html).not.toContain('<svg');
    expect(html).not.toContain('层：skeleton');
    expect(html).not.toContain('patchSeq');
    expect(validateVisualCanvasHtml(html).ok).toBe(true);
    expect(auditVisualCanvasGeometry(html)).toEqual([]);
  });
  it('渲染：非 axis 骨架走确定性结构列表（不伪造几何）；XML 特殊字符被转义', () => {
    const generic = validated({
      ...baseCanvas(),
      skeleton: { kind: 'genus-differentia', id: 'sk-genus', frozen: true },
      nodes: [
        { id: 'n1', label: '社会活动<script>alert(1)</script>', role: 'genus', status: 'hypothesis' },
        { id: 'n2', label: '有目的地培养人', role: 'differentia', status: 'hypothesis' },
      ],
      edges: [{ from: 'n2', to: 'n1', relation: 'is_a' }],
    });
    const html = renderKnowledgeCanvasSvg(generic);
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('有目的地培养人');
    expect(html).toContain('is_a');
    expect(validateVisualCanvasHtml(html).ok).toBe(true);
    expect(auditVisualCanvasGeometry(html)).toEqual([]);
  });

  it('渲染：case-grid 等非 axis 骨架输出可读 HTML 卡片（中文状态/关系，不露内部枚举）', () => {
    const canvas = validated({
      ...baseCanvas(),
      skeleton: { kind: 'case-grid', id: 'sk-case', frozen: true },
      nodes: [
        { id: 'case-a', label: '片段A·递接循环', role: 'case', status: 'hypothesis' },
        { id: 'case-b', label: '片段B·轮2断线', role: 'case', status: 'hypothesis' },
        { id: 'mis-topic', label: '冷场=话题没意思', role: 'misconception', status: 'refuted' },
      ],
      edges: [
        { from: 'case-a', to: 'case-b', relation: 'contrasts_with' },
        { from: 'case-b', to: 'mis-topic', relation: 'refutes' },
      ],
      misconceptions: [{ id: 'mis-topic', status: 'refuted', evidenceIds: [] }],
    });
    const html = renderKnowledgeCanvasSvg(canvas);
    expect(html).toContain('wf-kc__node');
    expect(html).toContain('片段A·递接循环');
    expect(html).toContain('假设');
    expect(html).toContain('已反驳');
    expect(html).toContain('对比');
    expect(html).toContain('反驳');
    expect(html).not.toContain('case/hypothesis');
    expect(html).not.toContain('misconception/refuted');
    expect(html).not.toContain('patchSeq');
    expect(html).not.toContain('层：skeleton');
    expect(html).not.toContain('<svg');
    expect(validateVisualCanvasHtml(html).ok).toBe(true);
    expect(auditVisualCanvasGeometry(html)).toEqual([]);
  });

  it('studentVisibleBoard：旧会话存的旧 HTML 读取时按新卡片渲染重算，不改库；kcNameById 给旧证据补对应知识点', () => {
    const normalized = normalizeTeachingFigureForProbe({ kind: 'visual-canvas', spec: { knowledgeCanvas: validated({ ...baseCanvas(), skeleton: { kind: 'case-grid', id: 'sk-old', frozen: true }, nodes: [{ id: 'c1', label: '要点一', role: 'case', status: 'hypothesis' }], edges: [], misconceptions: [], evidenceAnchors: [{ anchorId: 'ea-old', role: 'quote', status: 'view-only', evidenceId: 'dialogue:kc-1a:1:0', kcId: 'kc-1a', quote: '旧证据原话', turn: 1 }] }) } });
    const board = openBoard('task-1', normalized.figure!, { conceal: 'none' });
    board.figure!.maskedSpec = { ...board.figure!.maskedSpec, html: '<div class="old"><svg viewBox="0 0 760 320"><text>旧版小字</text></svg></div>' };
    const visible = studentVisibleBoard(board);
    expect(visible?.spec.html).toContain('wf-kc__node');
    expect(visible?.spec.html).toContain('要点一');
    expect(visible?.spec.html).not.toContain('旧版小字');
    expect(visible?.spec.html).toContain('未绑定知识点');
    const named = studentVisibleBoard(board, { kcNameById: { 'kc-1a': '归因' } });
    expect(named?.spec.html).toContain('对应知识点「归因」');
  });
  it('非法 canvas 渲染抛出，不产出半成品', () => {
    expect(() => renderKnowledgeCanvasSvg({ ...baseCanvas(), schema: 'bad' } as unknown as KnowledgeCanvasV1)).toThrow(/knowledge-canvas/);
  });
});

describe('axis-points 与 patch 字段校验（引用完整性，不做语义判断）', () => {
  it('合法 axisPoints + quote/nodeId + appliedPatchIds 通过并保留', () => {
    const canvas = validated({ ...axisCanvas(), appliedPatchIds: ['pid-1', 'pid-1', 'pid-2'] });
    expect(canvas.axisPoints?.axes).toHaveLength(3);
    expect(canvas.axisPoints?.points).toHaveLength(6);
    expect(canvas.evidenceAnchors[0]).toMatchObject({ quote: '脑子太笨，连这点事都搞不定', nodeId: 'p1' });
    expect(canvas.appliedPatchIds).toEqual(['pid-1', 'pid-2']);
  });

  it('轴端点必须引用存在的 axis-end 节点、不能同点、轴 id 唯一', () => {
    const badNode = { ...axisCanvas(), axisPoints: { ...(axisCanvas().axisPoints as Record<string, unknown>), axes: [{ id: 'a1', leftNodeId: 'p1', rightNodeId: 'ax-ex' }], points: [] } };
    expect(errorCodes(badNode)).toContain('axis-left-role');
    const missing = { ...axisCanvas(), axisPoints: { axes: [{ id: 'a1', leftNodeId: 'nope', rightNodeId: 'ax-ex' }], points: [] } };
    expect(errorCodes(missing)).toContain('axis-left-node');
    const same = { ...axisCanvas(), axisPoints: { axes: [{ id: 'a1', leftNodeId: 'ax-in', rightNodeId: 'ax-in' }], points: [] } };
    expect(errorCodes(same)).toContain('axis-endpoint-same');
    const dupAxis = { ...axisCanvas(), axisPoints: { axes: [{ id: 'a1', leftNodeId: 'ax-in', rightNodeId: 'ax-ex' }, { id: 'a1', leftNodeId: 'ax-st', rightNodeId: 'ax-un' }], points: [] } };
    expect(errorCodes(dupAxis)).toContain('axis-id-duplicate');
    const noAxes = { ...axisCanvas(), axisPoints: { axes: [], points: [] } };
    expect(errorCodes(noAxes)).toContain('axis-axes');
  });

  it('点必须引用已有节点与已有轴、side 合法、不能是端点、同点同轴不得重复', () => {
    const mk = (points: unknown[]) => ({ ...axisCanvas(), axisPoints: { ...(axisCanvas().axisPoints as Record<string, unknown>), points } });
    expect(errorCodes(mk([{ nodeId: 'nope', axisId: 'axis-in-ex', side: 'left' }]))).toContain('axis-point-node');
    expect(errorCodes(mk([{ nodeId: 'p1', axisId: 'axis-nope', side: 'left' }]))).toContain('axis-point-axis');
    expect(errorCodes(mk([{ nodeId: 'p1', axisId: 'axis-in-ex', side: 'middle' }]))).toContain('axis-point-side');
    expect(errorCodes(mk([{ nodeId: 'ax-in', axisId: 'axis-in-ex', side: 'left' }]))).toContain('axis-point-endpoint');
    expect(errorCodes(mk([{ nodeId: 'p1', axisId: 'axis-in-ex', side: 'left' }, { nodeId: 'p1', axisId: 'axis-in-ex', side: 'right' }]))).toContain('axis-point-duplicate');
  });

  it('非 axis-points 骨架带 axisPoints 报错；appliedPatchIds 非数组/空串报错', () => {
    expect(errorCodes({ ...axisCanvas(), skeleton: { kind: 'case-grid', id: 'sk', frozen: true } })).toContain('axis-points-skeleton');
    expect(errorCodes({ ...axisCanvas(), appliedPatchIds: 'pid' })).toContain('applied-patch-ids');
    expect(errorCodes({ ...axisCanvas(), appliedPatchIds: [''] })).toContain('applied-patch-id');
  });
});

describe('deriveBoardFacts（axis-points）', () => {
  it('summary 由轴/点/chips 派生；facts.axisPoints 与 deriveAxisPointLayout 一致；不读 visualSummary', () => {
    const canvas = validated({ ...axisCanvas(), visualSummary: '模型幻觉：可拖动圆点、连线、右侧卡片' });
    const facts = deriveBoardFacts(canvas);
    expect(facts.axisPoints).toEqual(deriveAxisPointLayout(canvas));
    expect(facts.summary).toContain('轴：内在↔外在、稳定↔不稳定、普遍↔具体');
    expect(facts.summary).toContain('脑子太笨，连这点事都搞不定[内在/稳定/普遍]');
    expect(facts.summary).toContain('这次排班表没提前确认[外在/不稳定/具体]');
    expect(facts.summary).not.toContain('模型幻觉');
    expect(facts.interactive).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// D1：typed knowledge-canvas → visual-canvas 归一化 → board-state facts → 教师描述（生产读路径）
// ─────────────────────────────────────────────────────────────────────────────

describe('D1：facts 派生的 board-state 与 describeBoardForTeacher（typed 生产读路径）', () => {
  it('normalizeVisualCanvasSpec：合法 knowledgeCanvas → summary/html/interactive 全部由 facts 派生，忽略模型自写', () => {
    const res = normalizeVisualCanvasSpec({
      title: '模型乱写的标题',
      visualSummary: '模型幻觉：可拖动圆点、连线、右侧卡片',
      interactive: true,
      html: '<div><svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="1"/></svg></div>',
      knowledgeCanvas: axisCanvas(),
    });
    expect(res.spec).not.toBeNull();
    if (!res.spec) return;
    const facts = deriveBoardFacts(validated(axisCanvas()));
    expect(res.spec.visualSummary).toBe(facts.summary);
    expect(res.spec.visualSummary).not.toContain('模型幻觉');
    expect(res.spec.interactive).toBe(false);
    expect(res.spec.knowledgeCanvas).toEqual(validated(axisCanvas()));
    expect(res.spec.html).toContain('脑子太笨');
    expect(res.spec.title).toBe('同一件事的两套归因');
    expect(res.spec.html).not.toContain('模型幻觉');
  });

  it('typed 无效 → fail-open 回退 legacy html；连 legacy html 也没有才拒绝（不崩）', () => {
    const legacy = normalizeVisualCanvasSpec({
      title: '旧板',
      visualSummary: '旧摘要',
      html: '<div><svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="2"/></svg></div>',
      knowledgeCanvas: { schema: 'knowledge-canvas/v0' },
    });
    expect(legacy.spec?.visualSummary).toBe('旧摘要');
    expect(legacy.spec?.knowledgeCanvas).toBeUndefined();
    const noFallback = normalizeVisualCanvasSpec({ knowledgeCanvas: { schema: 'bad' } });
    expect(noFallback.spec).toBeNull();
  });

  it('生产读路径：normalizeTeachingFigureForProbe → openBoard → facts / boardContext / boardPromptInput / ticket 同源', () => {
    const normalized = normalizeTeachingFigureForProbe({
      kind: 'visual-canvas',
      spec: { knowledgeCanvas: axisCanvas(), visualSummary: '模型幻觉' },
    });
    expect(normalized.figure?.kind).toBe('visual-canvas');
    const board = openBoard('task-1', normalized.figure!, { conceal: 'none' });
    const facts = deriveBoardFacts(validated(axisCanvas()));
    expect(board.figure?.facts).toEqual(facts);

    const text = describeBoardForTeacher(board);
    expect(text).toContain('板面事实');
    expect(text).toContain(facts.title);
    expect(text).toContain('骨架：axis-points');
    expect(text).toContain('第 1 条轴');
    expect(text).toContain('「内在」（左端）↔「外在」（右端）');
    expect(text).toContain('脑子太笨，连这点事都搞不定');
    expect(text).toContain('（T2）');
    expect(text).not.toContain('模型幻觉');
    expect(text).not.toContain('可拖动');
    expect(text).not.toContain('交互说明');

    const promptInput = boardPromptInputForTeacher(board);
    expect(promptInput.boardPresent).toBe(true);
    expect(promptInput.boardFacts).toEqual(facts);
    expect(promptInput.boardRevision).toBe(board.revision);
    expect(promptInput.boardContext).toContain('板面事实');

    const ticket = describeBoardSchemaForTicket({ kind: 'visual-canvas', spec: normalized.figure!.spec });
    expect(ticket).toContain('知识画布');
    expect(ticket).toContain('内在');
    expect(ticket).toContain('第1条：内在↔外在');

    const visible = studentVisibleBoard(board);
    expect(visible?.facts).toEqual(facts);
  });

  it('旧会话只有 spec.knowledgeCanvas、没存 facts 时，教师描述从 spec 现派生同源 facts', () => {
    const normalized = normalizeTeachingFigureForProbe({ kind: 'visual-canvas', spec: { knowledgeCanvas: axisCanvas() } });
    const board = openBoard('task-1', normalized.figure!, { conceal: 'none' });
    const legacyBoard = { ...board, figure: { ...board.figure! } };
    delete (legacyBoard.figure as { facts?: unknown }).facts;
    const text = describeBoardForTeacher(legacyBoard);
    expect(text).toContain('板面事实');
    expect(text).toContain('第 3 条轴');
  });

  it('legacy visual-canvas 行为不变：仍读模型 visualSummary，且不注入 boardFacts', () => {
    const board = openBoard('task-1', {
      kind: 'visual-canvas',
      spec: { title: '旧板', visualSummary: '模型自写的旧摘要', html: '<div><svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="2"/></svg></div>' },
    }, { conceal: 'none' });
    expect(describeBoardForTeacher(board)).toContain('模型自写的旧摘要');
    expect(boardPromptInputForTeacher(board).boardFacts).toBeUndefined();
  });

  it('openBoard 直接收 kind=knowledge-canvas 也能派生 facts；无效 typed spec 不产生 facts（fail-open）', () => {
    const board = openBoard('task-2', { kind: 'knowledge-canvas', spec: axisCanvas() }, { conceal: 'none' });
    expect(board.figure?.facts?.title).toBe('同一件事的两套归因');
    const bad = openBoard('task-3', { kind: 'visual-canvas', spec: { title: '坏 typed', visualSummary: 'legacy 摘要', knowledgeCanvas: { schema: 'bad' } } }, { conceal: 'none' });
    expect(bad.figure?.facts).toBeUndefined();
    expect(describeBoardForTeacher(bad)).toContain('legacy 摘要');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// D2：证据驱动 board patch 管线（resolveBoardAction / patchSeq / 幂等 / 频控）
// ─────────────────────────────────────────────────────────────────────────────

const patchUsage = (over: Partial<BoardPatchUsage> = {}): BoardPatchUsage => ({
  patchesThisLesson: 0,
  patchesThisTurn: 0,
  lastPatchTurn: null,
  ...over,
});

const evidenceEvent = (over: Partial<Extract<BoardPatchEvent, { kind: 'evidence' }>> = {}): BoardPatchEvent => ({
  kind: 'evidence',
  eventId: 'ev-1',
  evidenceId: 'lev_1',
  messageId: 7001,
  quoteSha: 'c'.repeat(40),
  turn: 3,
  kcId: 'kc-1a',
  quote: '学习者原话一',
  ...over,
});

describe('D2：resolveBoardAction（create / replace / patch / keep，无关键词/语义规则）', () => {
  it('换任务 → replace；无旧板 → create 或 keep', () => {
    expect(resolveBoardAction({ sessionId: 's', prevCanvas: null, events: [], taskChanged: true, turnIndex: 1, usage: patchUsage() }))
      .toEqual({ type: 'replace', reason: 'task-changed' });
    expect(resolveBoardAction({ sessionId: 's', prevCanvas: null, events: [evidenceEvent()], taskChanged: false, turnIndex: 1, usage: patchUsage() }).type).toBe('create');
    expect(resolveBoardAction({ sessionId: 's', prevCanvas: null, events: [], taskChanged: false, turnIndex: 1, usage: patchUsage() }))
      .toEqual({ type: 'keep', reason: 'no-board' });
    expect(resolveBoardAction({ sessionId: 's', prevCanvas: null, events: [], taskChanged: false, turnIndex: 1, usage: patchUsage(), wantsBoard: true }).type).toBe('create');
    expect(resolveBoardAction({ sessionId: 's', prevCanvas: validated(axisCanvas()), events: [], taskChanged: true, turnIndex: 2, usage: patchUsage() }))
      .toEqual({ type: 'replace', reason: 'task-changed' });
  });

  it('新 evidence 事件 → patch；无事件/纯追问 → keep no-new-events', () => {
    const base = validated(axisCanvas());
    const ev = evidenceEvent({ eventId: 'ev-new', evidenceId: 'lev_new' });
    const action = resolveBoardAction({ sessionId: 'sess-1', prevCanvas: base, events: [ev], taskChanged: false, turnIndex: 3, usage: patchUsage() });
    expect(action.type).toBe('patch');
    if (action.type !== 'patch') return;
    expect(action.event).toBe(ev);
    expect(action.patchId).toBe(computeBoardPatchId({ sessionId: 'sess-1', event: ev, baseCanvas: base }));
    expect(resolveBoardAction({ sessionId: 'sess-1', prevCanvas: base, events: [], taskChanged: false, turnIndex: 3, usage: patchUsage() }))
      .toEqual({ type: 'keep', reason: 'no-new-events' });
  });

  it('频控：每回合 ≤1、每课 ≤6（连续 6 次后第 7 次被拒）', () => {
    const base = validated(axisCanvas());
    const ev = evidenceEvent({ eventId: 'ev-q', evidenceId: 'lev_q' });
    expect(resolveBoardAction({ sessionId: 's', prevCanvas: base, events: [ev], taskChanged: false, turnIndex: 4, usage: patchUsage({ patchesThisTurn: 1 }) }))
      .toEqual({ type: 'keep', reason: 'turn-patch-quota' });
    expect(resolveBoardAction({ sessionId: 's', prevCanvas: base, events: [ev], taskChanged: false, turnIndex: 4, usage: patchUsage({ patchesThisLesson: 6 }) }))
      .toEqual({ type: 'keep', reason: 'lesson-patch-quota' });

    let canvas = base;
    let usage = patchUsage();
    for (let i = 1; i <= 6; i += 1) {
      const event = evidenceEvent({ eventId: `ev-loop-${i}`, evidenceId: `lev_loop_${i}` });
      const action = resolveBoardAction({ sessionId: 's', prevCanvas: canvas, events: [event], taskChanged: false, turnIndex: i + 1, usage });
      expect(action.type).toBe('patch');
      if (action.type !== 'patch') return;
      const applied = applyBoardPatch(canvas, action.event, { sessionId: 's' });
      expect(applied.outcome).toBe('applied');
      canvas = applied.canvas;
      usage = { patchesThisLesson: i, patchesThisTurn: 0, lastPatchTurn: i + 1, lastPatchKind: 'evidence' };
    }
    const seventh = evidenceEvent({ eventId: 'ev-loop-7', evidenceId: 'lev_loop_7' });
    expect(resolveBoardAction({ sessionId: 's', prevCanvas: canvas, events: [seventh], taskChanged: false, turnIndex: 9, usage }))
      .toEqual({ type: 'keep', reason: 'lesson-patch-quota' });
  });

  it('非 evidence patch 需隔 1 回合；evidence 可立即', () => {
    const base = validated(axisCanvas());
    const mis: BoardPatchEvent = { kind: 'misconception', eventId: 'ev-m1', misconceptionId: 'm-1', status: 'suspected', evidenceIds: ['lev_1'] };
    expect(resolveBoardAction({ sessionId: 's', prevCanvas: base, events: [mis], taskChanged: false, turnIndex: 4, usage: patchUsage({ lastPatchTurn: 3, patchesThisLesson: 1 }) }))
      .toEqual({ type: 'keep', reason: 'turn-gap' });
    expect(resolveBoardAction({ sessionId: 's', prevCanvas: base, events: [mis], taskChanged: false, turnIndex: 5, usage: patchUsage({ lastPatchTurn: 3, patchesThisLesson: 1 }) }).type).toBe('patch');
    const ev = evidenceEvent({ eventId: 'ev-now', evidenceId: 'lev_now' });
    expect(resolveBoardAction({ sessionId: 's', prevCanvas: base, events: [ev], taskChanged: false, turnIndex: 4, usage: patchUsage({ lastPatchTurn: 3, patchesThisLesson: 1 }) }).type).toBe('patch');
  });

  it('不适用事件被跳过：缺身份 / 重复锚点 → keep event-not-applicable', () => {
    const base = validated(axisCanvas());
    expect(resolveBoardAction({ sessionId: 's', prevCanvas: base, events: [{ kind: 'evidence', eventId: 'ev-no-id', messageId: 1 }], taskChanged: false, turnIndex: 2, usage: patchUsage() }))
      .toEqual({ type: 'keep', reason: 'event-not-applicable' });
    const applied = applyBoardPatch(base, evidenceEvent({ eventId: 'ev-a', evidenceId: 'lev_dup' }), { sessionId: 's' });
    expect(applied.outcome).toBe('applied');
    expect(resolveBoardAction({ sessionId: 's', prevCanvas: applied.canvas, events: [evidenceEvent({ eventId: 'ev-b', evidenceId: 'lev_dup' })], taskChanged: false, turnIndex: 3, usage: patchUsage() }))
      .toEqual({ type: 'keep', reason: 'event-not-applicable' });
  });
});

describe('D2：applyBoardPatch（fill fields / patchSeq / 幂等 / 只增不改）', () => {
  it('evidence patch：加锚点 + 点亮 evidence 层 + patchSeq+1；同 event 重放 already-applied；resolve 不再 patch', () => {
    const base = validated(axisCanvas());
    const ev = evidenceEvent({ eventId: 'ev-e1', evidenceId: 'lev_1' });
    const first = applyBoardPatch(base, ev, { sessionId: 'sess-1' });
    expect(first.outcome).toBe('applied');
    expect(first.canvas.patchSeq).toBe(base.patchSeq + 1);
    expect(first.canvas.evidenceAnchors.some((a) => a.evidenceId === 'lev_1')).toBe(true);
    expect(first.canvas.layers.evidence).toBe(true);
    expect(first.canvas.skeleton.frozen).toBe(true);
    expect(first.record).toMatchObject({ eventId: 'ev-e1', kind: 'evidence', targetId: 'anchor:lev_1', basePatchSeq: base.patchSeq, patchSeq: base.patchSeq + 1 });
    expect(first.record!.changedAnchorIds).toHaveLength(1);
    expect(first.canvas.appliedPatchIds).toContain(first.record!.patchId);

    const again = applyBoardPatch(first.canvas, ev, { sessionId: 'sess-1' });
    expect(again.outcome).toBe('already-applied');
    expect(again.canvas).toBe(first.canvas);
    expect(again.record).toBeNull();

    expect(resolveBoardAction({ sessionId: 'sess-1', prevCanvas: first.canvas, events: [ev], taskChanged: false, turnIndex: 4, usage: patchUsage() }))
      .toEqual({ type: 'keep', reason: 'no-new-events' });
  });

  it('misconception 状态迁移：suspected→confirmed 需 truthCardRef；layer 切换；case 只增不改', () => {
    const base = validated(axisCanvas());
    const sus = applyBoardPatch(base, { kind: 'misconception', eventId: 'ev-m1', misconceptionId: 'm-1', status: 'suspected', evidenceIds: ['lev_1'] }, { sessionId: 's' });
    expect(sus.outcome).toBe('applied');
    expect(sus.canvas.misconceptions).toEqual([{ id: 'm-1', status: 'suspected', evidenceIds: ['lev_1'] }]);
    const bad = applyBoardPatch(sus.canvas, { kind: 'misconception', eventId: 'ev-m2', misconceptionId: 'm-1', status: 'confirmed' }, { sessionId: 's' });
    expect(bad.outcome).toBe('not-applicable');
    const conf = applyBoardPatch(sus.canvas, { kind: 'misconception', eventId: 'ev-m3', misconceptionId: 'm-1', status: 'confirmed', truthCardRef: 'kc-1a.c3', evidenceIds: ['lev_2'] }, { sessionId: 's' });
    expect(conf.outcome).toBe('applied');
    expect(conf.canvas.misconceptions[0]).toEqual({ id: 'm-1', status: 'confirmed', truthCardRef: 'kc-1a.c3', evidenceIds: ['lev_1', 'lev_2'] });
    expect(conf.canvas.layers.misconception).toBe(true);

    const layer = applyBoardPatch(base, { kind: 'layer', eventId: 'ev-l1', layer: 'boundary', value: true }, { sessionId: 's' });
    expect(layer.canvas.layers.boundary).toBe(true);
    expect(layer.record?.changedNodeIds).toEqual([]);

    const add = applyBoardPatch(base, { kind: 'case', eventId: 'ev-c1', node: { id: 'n-new', label: '新例子', role: 'case', status: 'hypothesis' } }, { sessionId: 's' });
    expect(add.outcome).toBe('applied');
    expect(add.canvas.nodes.some((n) => n.id === 'n-new')).toBe(true);
    expect(add.record?.changedNodeIds).toEqual(['n-new']);
    const dup = applyBoardPatch(add.canvas, { kind: 'case', eventId: 'ev-c2', node: { id: 'n-new', label: '改旧节点', role: 'case', status: 'hypothesis' } }, { sessionId: 's' });
    expect(dup.outcome).toBe('not-applicable');
    expect(dup.canvas).toBe(add.canvas);
  });

  it('锚点去重：同 evidenceId 的不同 eventId 不再落；messageId+quoteSha 可作身份；缺身份不适用', () => {
    const base = validated(axisCanvas());
    const first = applyBoardPatch(base, evidenceEvent({ eventId: 'ev-a', evidenceId: 'lev_dup' }), { sessionId: 's' });
    expect(first.outcome).toBe('applied');
    expect(applyBoardPatch(first.canvas, evidenceEvent({ eventId: 'ev-b', evidenceId: 'lev_dup' }), { sessionId: 's' }).outcome).toBe('not-applicable');
    expect(applyBoardPatch(base, { kind: 'evidence', eventId: 'ev-none', messageId: 9001 }, { sessionId: 's' }).outcome).toBe('not-applicable');
    const byMsg = applyBoardPatch(base, { kind: 'evidence', eventId: 'ev-msg', messageId: 9002, quoteSha: 'd'.repeat(40), turn: 5, quote: '原话' }, { sessionId: 's' });
    expect(byMsg.outcome).toBe('applied');
    expect(byMsg.canvas.evidenceAnchors.some((a) => a.messageId === '9002' && a.quoteSha === 'd'.repeat(40))).toBe(true);
    expect(applyBoardPatch(byMsg.canvas, { kind: 'evidence', eventId: 'ev-msg-2', messageId: 9002, quoteSha: 'd'.repeat(40), turn: 5 }, { sessionId: 's' }).outcome).toBe('not-applicable');
  });

  it('非法 patch 结果不改板：schema 校验失败 → invalid-result，返回原 canvas', () => {
    const base = validated(axisCanvas());
    const bad = applyBoardPatch(base, { kind: 'case', eventId: 'ev-bad', node: { id: 'n-bad', label: '坏节点', role: 'bogus' as never, status: 'hypothesis' } }, { sessionId: 's' });
    expect(bad.outcome).toBe('invalid-result');
    expect(bad.canvas).toBe(base);
    expect(bad.record).toBeNull();
  });

  it('patchId 确定：同 session+eventId+target+骨架 同值；换 eventId/骨架 变值', () => {
    const base = validated(axisCanvas());
    const ev = evidenceEvent({ eventId: 'ev-pid', evidenceId: 'lev_pid' });
    const id1 = computeBoardPatchId({ sessionId: 's', event: ev, baseCanvas: base });
    expect(computeBoardPatchId({ sessionId: 's', event: ev, baseCanvas: base })).toBe(id1);
    expect(computeBoardPatchId({ sessionId: 's', event: evidenceEvent({ eventId: 'ev-pid2', evidenceId: 'lev_pid' }), baseCanvas: base })).not.toBe(id1);
    expect(computeBoardPatchId({ sessionId: 's2', event: ev, baseCanvas: base })).not.toBe(id1);
    const otherSkeleton = validated({ ...axisCanvas(), skeleton: { kind: 'axis-points', id: 'sk-other', frozen: true } });
    expect(boardSkeletonHash(otherSkeleton)).not.toBe(boardSkeletonHash(base));
    expect(boardSkeletonHash(base)).toBe(boardSkeletonHash(validated(axisCanvas())));
  });

  it('applyBoardPatchEvents 回放：同批事件第二次回放 no-op（幂等）', () => {
    const base = validated(axisCanvas());
    const events = [evidenceEvent({ eventId: 'ev-r1', evidenceId: 'lev_r1' }), evidenceEvent({ eventId: 'ev-r2', evidenceId: 'lev_r2' })];
    const once = applyBoardPatchEvents(base, events, { sessionId: 's' });
    expect(once.records).toHaveLength(2);
    expect(once.canvas.patchSeq).toBe(base.patchSeq + 2);
    const twice = applyBoardPatchEvents(once.canvas, events, { sessionId: 's' });
    expect(twice.records).toHaveLength(0);
    expect(twice.canvas.patchSeq).toBe(once.canvas.patchSeq);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// D3：教师指板 guard（facts 引用完整性）与每 revision 遥测
// ─────────────────────────────────────────────────────────────────────────────

describe('D3：evaluateBoardReferences（facts 版指板校验，不判语义）', () => {
  const axisFacts = (): ReturnType<typeof deriveBoardFacts> => deriveBoardFacts(validated(axisCanvas()));

  it('准确指板：第 N 条轴 / 端点 / 右侧 → 0 mismatch，accurate=true，带 revision', () => {
    const facts = axisFacts();
    const ev = evaluateBoardReferences({ reply: '看第 1 条轴的左端：「内在」这一侧。第 3 条轴右端是「具体」。', facts, revision: 2 });
    expect(ev.mismatches).toEqual([]);
    expect(ev.accurate).toBe(true);
    expect(ev.revision).toBe(2);
    expect(ev.findings.filter((f) => f.kind === 'axis-index').map((f) => f.valid)).toEqual([true, true]);
    expect(ev.findings.some((f) => f.kind === 'endpoint' && f.valid)).toBe(true);
    expect(ev.findings.some((f) => f.kind === 'side' && f.valid)).toBe(true);
  });

  it('错指：第 4 条轴 / 错的轴数 / 拖动滑块 / 无 edges 却说连线 / 第 3 行 → mismatch', () => {
    const facts = axisFacts();
    const drag = evaluateBoardReferences({ reply: '拖动底部滑块，观察两个圆点的变化。', facts, revision: 2 });
    expect(drag.mismatches.map((m) => m.kind)).toContain('drag');
    expect(drag.accurate).toBe(false);
    const no4 = evaluateBoardReferences({ reply: '看第 4 条轴。', facts, revision: 2 });
    expect(no4.mismatches.map((m) => m.kind)).toContain('axis-index');
    const count = evaluateBoardReferences({ reply: '这两条轴说明了什么？', facts, revision: 2 });
    expect(count.mismatches.map((m) => m.kind)).toContain('axis-count');
    const row = evaluateBoardReferences({ reply: '看第 3 行。', facts, revision: 2 });
    expect(row.mismatches.map((m) => m.kind)).toContain('rows');
    const edge = evaluateBoardReferences({ reply: '把这两个点连起来看。', facts, revision: 2 });
    expect(edge.mismatches.map((m) => m.kind)).toContain('edge');
    // 三轴有右端 → 「右侧」合法（与上面无轴骨架的右侧区分）
    expect(evaluateBoardReferences({ reply: '看右侧的两个点。', facts, revision: 2 }).mismatches).toEqual([]);
  });

  it('否定式不误报；无轴骨架的右侧/第 N 条轴/端点/连线判错指', () => {
    const neg = evaluateBoardReferences({ reply: '这里不需要拖动，直接看第 2 条轴。', facts: axisFacts(), revision: 2 });
    expect(neg.findings.some((f) => f.kind === 'drag')).toBe(false);
    expect(neg.mismatches).toEqual([]);
    expect(neg.accurate).toBe(true);

    const genusFacts = deriveBoardFacts(validated({
      ...baseCanvas(),
      skeleton: { kind: 'genus-differentia', id: 'sk-g', frozen: true },
      edges: [],
    }));
    const r = evaluateBoardReferences({ reply: '看右侧，第 1 条轴的两端，再连线。', facts: genusFacts, revision: 1 });
    const kinds = r.mismatches.map((m) => m.kind);
    expect(kinds).toContain('side');
    expect(kinds).toContain('axis-index');
    expect(kinds).toContain('endpoint');
    expect(kinds).toContain('edge');
    expect(r.accurate).toBe(false);

    // 2026-12-27 回归：无轴板面上正常中文里的「前端/客户端/服务端/极端/终端」绝不能被 `两?端` 单字误杀为 endpoint
    const normalProse = evaluateBoardReferences({
      reply: '我们先看前端和服务端之间的缓存策略，在极端高并发场景下客户端也会命中强缓存。',
      facts: genusFacts,
      revision: 1,
    });
    expect(normalProse.mismatches).toEqual([]);

    // 2026-12-28 E2E 回归：公式/符号方位（竖线左边/右边、等号左边）不得误杀为 side 指板错误
    const formulaProse = evaluateBoardReferences({
      reply: '在 P(A|B) 里，竖线左边放待求事件，竖线右边放已知条件；等号左边的分子也要对齐。',
      facts: genusFacts,
      revision: 1,
    });
    expect(formulaProse.mismatches).toEqual([]);
  });

  it('有 edges 的板上说「连线」合法；有 points 时「圆点」合法', () => {
    const facts = deriveBoardFacts(validated({
      ...axisCanvas(),
      edges: [{ from: 'p1', to: 'p2', relation: 'contrasts_with' }],
    }));
    const ev = evaluateBoardReferences({ reply: '把两个圆点连线对比一下。', facts, revision: 3 });
    expect(ev.mismatches).toEqual([]);
    expect(ev.findings.some((f) => f.kind === 'edge' && f.valid)).toBe(true);
    expect(ev.findings.some((f) => f.kind === 'point' && f.valid)).toBe(true);
  });

  it('泛称看板计 1 次准确指板；无任何指板不计；泛称 + mismatch 仍不准确', () => {
    const facts = axisFacts();
    const mention = evaluateBoardReferences({ reply: '看板上这两条归因。', facts, revision: 2 });
    expect(mention.boardMentioned).toBe(true);
    expect(mention.accurateReferences).toBe(1);
    expect(mention.accurate).toBe(true);
    // R-01 回归：KC_BOARD_MENTION_RE 不得带 /g 导致连续调用 .test() lastIndex 污染
    const mention2 = evaluateBoardReferences({ reply: '板书这两条归因。', facts, revision: 2 });
    expect(mention2.boardMentioned).toBe(true);
    expect(mention2.accurate).toBe(true);
    const none = evaluateBoardReferences({ reply: '你先说说自己的例子。', facts, revision: 2 });
    expect(none.referencedBoard).toBe(false);
    expect(none.accurate).toBe(false);
    const mixed = evaluateBoardReferences({ reply: '看板上第 9 条轴。', facts, revision: 2 });
    expect(mixed.boardMentioned).toBe(true);
    expect(mixed.accurate).toBe(false);
  });

  it('telemetry 按 revision 聚合：covered = 该 revision ≥1 次准确指板', () => {
    const summary = summarizeBoardReferenceTelemetry([
      { revision: 1, accurate: false, mismatches: 0, accurateReferences: 0, referencedBoard: false },
      { revision: 1, accurate: true, mismatches: 0, accurateReferences: 2, referencedBoard: true },
      { revision: 2, accurate: false, mismatches: 1, accurateReferences: 1, referencedBoard: true },
      { revision: 2, accurate: true, mismatches: 0, accurateReferences: 1, referencedBoard: true },
      { revision: 3, accurate: false, mismatches: 1, accurateReferences: 0, referencedBoard: true },
    ]);
    expect(summary).toEqual([
      { revision: 1, turns: 2, referencedTurns: 1, accurateTurns: 1, mismatchTurns: 0, totalMismatches: 0, covered: true },
      { revision: 2, turns: 2, referencedTurns: 2, accurateTurns: 1, mismatchTurns: 1, totalMismatches: 1, covered: true },
      { revision: 3, turns: 1, referencedTurns: 1, accurateTurns: 0, mismatchTurns: 1, totalMismatches: 1, covered: false },
    ]);
  });

  it('teaching-turn 接线：boardFacts 注入 → 错指软失败（重写一次），准确指板通过；无 facts/无板返回 null', () => {
    const facts = axisFacts();
    type TurnInput = Parameters<typeof evaluateTeachingTurnBoardReferences>[1];
    const input = { boardPresent: true, boardFacts: facts, boardRevision: 2 } as unknown as TurnInput;
    const badParsed = { reply: '拖动底部滑块，看第 4 条轴。', analysis: {}, knowledge: { points: [] }, control: {} };
    const badEval = evaluateTeachingTurnBoardReferences(badParsed, input);
    expect(badEval?.mismatches.length).toBeGreaterThan(0);
    expect(badEval?.revision).toBe(2);
    const softBad = teachingTurnPromptSpec.softValidateParsedOutput!(badParsed, input);
    // 2026-12-28：指板正则退为 flagged-only 观测，不触发整轮重试
    expect(softBad).toEqual({ valid: true });
    const goodParsed = { reply: '看第 1 条轴左端的「内在」。', analysis: {}, knowledge: { points: [] }, control: {} };
    expect(teachingTurnPromptSpec.softValidateParsedOutput!(goodParsed, input)).toEqual({ valid: true });
    expect(evaluateTeachingTurnBoardReferences(goodParsed, { ...(input as object), boardPresent: false } as TurnInput)).toBeNull();
    expect(evaluateTeachingTurnBoardReferences(goodParsed, { ...(input as object), boardFacts: undefined } as unknown as TurnInput)).toBeNull();
  });

  it('boardPromptInputForTeacher 产出的 boardFacts 直接可用于 guard（与教师描述同源）', () => {
    const normalized = normalizeTeachingFigureForProbe({ kind: 'visual-canvas', spec: { knowledgeCanvas: axisCanvas() } });
    const board = openBoard('task-1', normalized.figure!, { conceal: 'none' });
    const promptInput = boardPromptInputForTeacher(board);
    type TurnInput = Parameters<typeof evaluateTeachingTurnBoardReferences>[1];
    const input = { boardPresent: promptInput.boardPresent, boardFacts: promptInput.boardFacts, boardRevision: promptInput.boardRevision } as unknown as TurnInput;
    const parsed = { reply: '看第 1 条轴的左端。', analysis: {}, knowledge: { points: [] }, control: {} };
    expect(teachingTurnPromptSpec.softValidateParsedOutput!(parsed, input)).toEqual({ valid: true });
    const bad = { reply: '看第 5 条轴。', analysis: {}, knowledge: { points: [] }, control: {} };
    expect(evaluateTeachingTurnBoardReferences(bad, input)?.mismatches.length).toBeGreaterThan(0);
    expect(teachingTurnPromptSpec.softValidateParsedOutput!(bad, input)).toEqual({ valid: true });
  });
});

describe('D2：patch 历史汇总（每回合/每课频控）与 D03/D05 结构渲染', () => {
  it('summarizeBoardPatchUsage 从带 turnIndex 的 patch 历史算出 usage；resolve 直接消费', () => {
    const base = validated(axisCanvas());
    const ev1 = evidenceEvent({ eventId: 'ev-h1', evidenceId: 'lev_h1' });
    const ev2 = evidenceEvent({ eventId: 'ev-h2', evidenceId: 'lev_h2' });
    const first = applyBoardPatch(base, ev1, { sessionId: 's', turnIndex: 2 });
    const second = applyBoardPatch(first.canvas, ev2, { sessionId: 's', turnIndex: 4 });
    expect(first.record?.turnIndex).toBe(2);
    expect(second.record?.turnIndex).toBe(4);
    const history = [first.record!, second.record!];
    const sameTurn = summarizeBoardPatchUsage(history, 4);
    expect(sameTurn).toEqual({ patchesThisLesson: 2, patchesThisTurn: 1, lastPatchTurn: 4, lastPatchKind: 'evidence' });
    expect(summarizeBoardPatchUsage(history, 5)).toEqual({ patchesThisLesson: 2, patchesThisTurn: 0, lastPatchTurn: 4, lastPatchKind: 'evidence' });
    // 第 5 回合：非 evidence 事件被 turn-gap 挡（lastPatchTurn=4）
    const mis: BoardPatchEvent = { kind: 'misconception', eventId: 'ev-h3', misconceptionId: 'm-h', status: 'suspected' };
    expect(resolveBoardAction({ sessionId: 's', prevCanvas: second.canvas, events: [mis], taskChanged: false, turnIndex: 5, usage: summarizeBoardPatchUsage(history, 5) }))
      .toEqual({ type: 'keep', reason: 'turn-gap' });
  });

  it('D03/D05：带标签的误解节点 + 消息锚定原话可见；无标签的孤儿误解、内部 id、回合号、事实卡引用不上学员面', () => {
    const canvas = validated({
      ...baseCanvas(),
      skeleton: { kind: 'case-grid', id: 'sk-mis', frozen: true },
      layers: { skeleton: true, boundary: false, misconception: true, evidence: true, tension: false },
      evidenceAnchors: [
        { anchorId: 'ea-1', role: 'boundary', status: 'view-only', messageId: 8101, quoteSha: 'e'.repeat(40), turn: 5, kcId: 'kc-1a', kcName: '归因', quote: '有影响不等于有目的' },
      ],
      misconceptions: [
        { id: 'm-1', truthCardRef: 'kc-1a.c3', status: 'refuted', evidenceIds: ['lev_1'] },
      ],
    });
    const html = renderKnowledgeCanvasSvg(canvas);
    // 孤儿误解（misconceptions[].id 无对应节点 label）不渲染，学员面不再出现「误解 m-1」
    expect(html).not.toContain('误解 m-1');
    expect(html).not.toContain('data-misconception-id');
    // 带标签的误解节点仍在：标题 + 状态
    expect(html).toContain('懒=习得性无助');
    expect(html).toContain('已反驳');
    // 内部事实卡 id / 回合号不上学员面
    expect(html).not.toContain('kc-1a.c3');
    expect(html).not.toMatch(/· T\d+/);
    // 消息锚定（messageId + quoteSha）的真实原话仍按引文呈现
    expect(html).toContain('有影响不等于有目的');
    expect(html).toContain('对应知识点「归因」');
    expect(html).toContain('wf-kc__evidence-claim');
    expect(validateVisualCanvasHtml(html).ok).toBe(true);
    expect(auditVisualCanvasGeometry(html)).toEqual([]);
  });

  it('2026-12-24：lesson-evidence 锚点（有 evidenceId、无 messageId）的语义摘要是第三人称诊断，不在学员板书当引文；仍显示对应知识点', () => {
    const canvas = validated({
      ...baseCanvas(),
      evidenceAnchors: [
        { anchorId: 'ea:lesson-evidence:dialogue:kc-1a:6:0', role: 'quote', status: 'view-only', evidenceId: 'dialogue:kc-1a:6:0', turn: 6, kcId: 'kc-1a', kcName: '归因', quote: '学生给出三条同时成立的失效条件' },
      ],
    });
    const html = renderKnowledgeCanvasSvg(canvas);
    const visibleText = html.replace(/<style>[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ');
    expect(html).toContain('对应知识点「归因」');
    expect(html).toContain('wf-kc__evidence-claim');
    expect(html).not.toContain('class="wf-kc__evidence-quote"');
    expect(visibleText).not.toContain('学生给出三条同时成立的失效条件');
    expect(visibleText).not.toContain('ea:lesson-evidence');
    expect(visibleText).not.toMatch(/· T\d+/);
    expect(visibleText).not.toContain('误解 m1');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// D2 引擎接线：lesson evidence → patch events → resolveBoardAction → typed board（不调 LLM）
// ─────────────────────────────────────────────────────────────────────────────

const lessonEvaluationFixture = () => ({
  lessonEvidence: [
    { evidenceId: 'dialogue:kc-1a:2:0', kind: 'dialogue', source: 'dialogue-semantic', correct: true, independent: true, turn: 2, kcId: 'kc-1a', kcName: '归因' },
    { evidenceId: 'checkpoint:c-1', kind: 'checkpoint', source: 'code', correct: true, independent: true, turn: 2, kcId: 'kc-1a', kcName: '归因' },
    { evidenceId: 'dialogue:kc-1b:3:1', kind: 'dialogue', source: 'dialogue-semantic', correct: false, independent: false, turn: 3, kcId: 'kc-1b', kcName: '归因' },
    { evidenceId: 'dialogue:kc-1c:4:2', kind: 'dialogue', source: 'dialogue-semantic', correct: true, independent: true, turn: 4, kcId: 'kc-1c', kcName: '归因' },
  ],
  dialogueEvidence: [
    { kcId: 'kc-1a', kcName: '归因', evidence: '我觉得是这次排班表没提前确认', turn: 2 },
    { kcId: 'kc-1b', kcName: '归因', evidence: '不通过的一条', turn: 3 },
    { kcId: 'kc-1c', kcName: '归因', evidence: '脑子太笨，连这点事都搞不定', turn: 4 },
  ],
});

describe('D2 引擎接线：buildBoardEvidenceEventsFromLesson / typed board patch / applyTurnVisualsPipeline', () => {
  it('buildBoardEvidenceEventsFromLesson：只取 correct 的 dialogue 行；原话按 evidenceId 下标回填；role=quote（中性，不冒充 support）', () => {
    const events = buildBoardEvidenceEventsFromLesson(lessonEvaluationFixture());
    expect(events.map((e) => (e as { evidenceId?: string }).evidenceId)).toEqual(['dialogue:kc-1a:2:0', 'dialogue:kc-1c:4:2']);
    expect(events[0]).toMatchObject({
      kind: 'evidence',
      eventId: 'lesson-evidence:dialogue:kc-1a:2:0',
      evidenceId: 'dialogue:kc-1a:2:0',
      turn: 2,
      kcId: 'kc-1a',
      quote: '我觉得是这次排班表没提前确认',
      role: 'quote',
      kcName: '归因',
    });
    expect(events[1]).toMatchObject({ evidenceId: 'dialogue:kc-1c:4:2', turn: 4, quote: '脑子太笨，连这点事都搞不定', role: 'quote' });
    expect(events.some((e) => (e as { evidenceId?: string }).evidenceId === 'checkpoint:c-1')).toBe(false);
    expect(events.some((e) => (e as { evidenceId?: string }).evidenceId === 'dialogue:kc-1b:3:1')).toBe(false);
    expect(buildBoardEvidenceEventsFromLesson({})).toEqual([]);
    expect(buildBoardEvidenceEventsFromLesson({ lessonEvidence: 'bad', dialogueEvidence: null })).toEqual([]);
  });

  it('knowledgeCanvasFromBoard / applyTypedCanvasPatchToBoard：重渲染 html、facts 更新、revision+1、patchHistory 追加', () => {
    const normalized = normalizeTeachingFigureForProbe({ kind: 'visual-canvas', spec: { knowledgeCanvas: axisCanvas() } });
    const board = openBoard('task-1', normalized.figure!, { conceal: 'none' });
    const prevCanvas = knowledgeCanvasFromBoard(board)!;
    expect(prevCanvas.title).toBe('同一件事的两套归因');
    expect(knowledgeCanvasFromBoard(openBoard('t2', { kind: 'visual-canvas', spec: { title: '旧板', html: '<div></div>', visualSummary: '旧' } }))).toBeNull();
    const events = buildBoardEvidenceEventsFromLesson(lessonEvaluationFixture());
    const action = resolveBoardAction({ sessionId: 'sess-1', prevCanvas, events, taskChanged: false, turnIndex: 2, usage: summarizeBoardPatchUsage(board.figure?.patchHistory ?? [], 2) });
    expect(action.type).toBe('patch');
    if (action.type !== 'patch') return;
    const applied = applyBoardPatch(prevCanvas, action.event, { sessionId: 'sess-1', turnIndex: 2 });
    expect(applied.outcome).toBe('applied');
    const patched = applyTypedCanvasPatchToBoard(board, applied.canvas, applied.record);
    expect(patched).not.toBeNull();
    expect(patched!.revision).toBe(board.revision + 1);
    expect(patched!.figure!.facts!.patchSeq).toBe(board.figure!.facts!.patchSeq + 1);
    const anchor = patched!.figure!.facts!.evidenceAnchors.find((a) => a.evidenceId === 'dialogue:kc-1a:2:0');
    expect(anchor).toMatchObject({ role: 'quote', quote: '我觉得是这次排班表没提前确认', turn: 2 });
    // 语义摘要留在教师侧 facts；学员板书的证据区只显示对应知识点，不把摘要当引文（2026-12-24）
    expect(patched!.figure!.maskedSpec.html).toContain('对应知识点「归因」');
    expect(patched!.figure!.maskedSpec.html).not.toContain('我觉得是这次排班表没提前确认');
    expect(patched!.figure!.patchHistory).toHaveLength(1);
    expect(patched!.figure!.patchHistory![0]).toMatchObject({ eventId: 'lesson-evidence:dialogue:kc-1a:2:0', turnIndex: 2, kind: 'evidence' });
    expect(describeBoardForTeacher(patched)).toContain('我觉得是这次排班表没提前确认');
    expect(applyTypedCanvasPatchToBoard(board, { ...prevCanvas, schema: 'bad' } as unknown as KnowledgeCanvasV1, null)).toBeNull();
  });

  it('多回合回放：每回合最多 1 个新锚点；同 evaluation 重放幂等；6 次后第 7 个被每课配额挡住', () => {
    const normalized = normalizeTeachingFigureForProbe({ kind: 'visual-canvas', spec: { knowledgeCanvas: axisCanvas() } });
    let board = openBoard('task-1', normalized.figure!, { conceal: 'none' });
    const rows = Array.from({ length: 6 }, (_, i) => ({
      evidenceId: `dialogue:kc-1a:${i + 2}:${i}`,
      kind: 'dialogue',
      correct: true,
      turn: i + 2,
      kcId: 'kc-1a',
    }));
    const dialogueEvidence = rows.map((r, i) => ({ kcId: 'kc-1a', kcName: '归因', evidence: `原话${i + 1}`, turn: r.turn }));
    const evaluation = { lessonEvidence: rows, dialogueEvidence };
    const events = buildBoardEvidenceEventsFromLesson(evaluation);
    expect(events).toHaveLength(6);
    const revisions: number[] = [];
    for (let turn = 2; turn <= 7; turn += 1) {
      const canvas = knowledgeCanvasFromBoard(board)!;
      const usage = summarizeBoardPatchUsage(board.figure?.patchHistory ?? [], turn);
      const action = resolveBoardAction({ sessionId: 'sess-1', prevCanvas: canvas, events, taskChanged: false, turnIndex: turn, usage });
      expect(action.type).toBe('patch');
      if (action.type !== 'patch') return;
      const applied = applyBoardPatch(canvas, action.event, { sessionId: 'sess-1', turnIndex: turn });
      expect(applied.outcome).toBe('applied');
      board = applyTypedCanvasPatchToBoard(board, applied.canvas, applied.record)!;
      revisions.push(board.revision);
    }
    expect(revisions).toEqual([2, 3, 4, 5, 6, 7]);
    expect(board.figure?.facts?.patchSeq).toBe(8);
    expect(board.figure?.facts?.evidenceAnchors.filter((a) => a.evidenceId?.startsWith('dialogue:')).length).toBe(6);
    const usageAfter = summarizeBoardPatchUsage(board.figure?.patchHistory ?? [], 8);
    expect(resolveBoardAction({ sessionId: 'sess-1', prevCanvas: knowledgeCanvasFromBoard(board)!, events, taskChanged: false, turnIndex: 8, usage: usageAfter }))
      .toEqual({ type: 'keep', reason: 'no-new-events' });
    const events7 = buildBoardEvidenceEventsFromLesson({
      lessonEvidence: [...rows, { evidenceId: 'dialogue:kc-1a:9:6', kind: 'dialogue', correct: true, turn: 9, kcId: 'kc-1a' }],
      dialogueEvidence: [...dialogueEvidence, { kcId: 'kc-1a', kcName: '归因', evidence: '原话7', turn: 9 }],
    });
    expect(resolveBoardAction({ sessionId: 'sess-1', prevCanvas: knowledgeCanvasFromBoard(board)!, events: events7, taskChanged: false, turnIndex: 9, usage: usageAfter }))
      .toEqual({ type: 'keep', reason: 'lesson-patch-quota' });
  });

  it('applyTurnVisualsPipeline：typed 板按 evaluation 证据 patch（不调 LLM）；同 evaluation 再跑 keep、revision 不变', async () => {
    process.env.BOARD_VISUAL_CANVAS = '1';
    const normalized = normalizeTeachingFigureForProbe({ kind: 'visual-canvas', spec: { knowledgeCanvas: axisCanvas() } });
    const board = openBoard('task-1', normalized.figure!, { conceal: 'none' });
    const evaluation = lessonEvaluationFixture();
    const makeCtx = (b: typeof board) => ({
      sessionId: 'sess-1',
      session: { id: 'sess-1', userId: 'u1', taskId: 'task-1', subject: '心理学', topic: '归因', messages: [] },
      message: '我觉得是这次排班表没提前确认',
      options: {},
      context: {},
      updatedMessages: [
        { role: 'assistant', content: '上一轮老师的话：我们先看第 1 条轴。', timestamp: new Date(Date.now() - 60000).toISOString() },
        { role: 'user', content: '我觉得是这次排班表没提前确认', timestamp: new Date(Date.now() - 30000).toISOString() },
      ],
      previousTeachingState: {},
      sessionArtifacts: { board: b },
      lessonContract: {},
      teachingOutput: { reply: '我们继续看第 1 条轴。', analysis: {}, knowledge: { points: [] }, control: {}, pedagogy: { strategies: [] } },
      effectiveTeachingOutput: { reply: '我们继续看第 1 条轴。', analysis: {}, knowledge: { points: [] }, control: {}, pedagogy: { strategies: [] } },
      assistantMessage: { role: 'assistant', content: '我们继续看第 1 条轴。', timestamp: new Date().toISOString() },
      boardDesignFailures: 0,
      boardDesignAttempts: 0,
      phaseView: null,
      completionReady: false,
      isResumeContinue: false,
      opportunityForTurn: undefined,
      deferWholeStructureFigure: null,
      visualOpportunity: undefined,
      nextStageDecision: {},
      turnInput: {},
      deliveredSupplement: null,
      narratedReply: null,
      isFirstTurnOfTask: false,
      boardViewForTurn: (source: unknown) => source,
      board: b,
      boardForTurn: b,
      evaluation,
      teachingTurns: 1,
    });
    const ctx1 = makeCtx(board) as unknown as Parameters<typeof applyTurnVisualsPipeline>[0];
    await applyTurnVisualsPipeline(ctx1);
    const nextBoard = ctx1.board as typeof board;
    expect(nextBoard.revision).toBe(board.revision + 1);
    expect(nextBoard.figure?.facts?.patchSeq).toBe(board.figure!.facts!.patchSeq + 1);
    expect(nextBoard.figure?.facts?.evidenceAnchors.some((a) => a.evidenceId === 'dialogue:kc-1a:2:0' && a.role === 'quote')).toBe(true);
    expect(nextBoard.figure?.maskedSpec.html).toContain('对应知识点「归因」');
    expect(nextBoard.figure?.maskedSpec.html).not.toContain('我觉得是这次排班表没提前确认');
    expect(nextBoard.figure?.patchHistory).toHaveLength(1);
    expect((ctx1.assistantMessage as { figures?: Array<{ boardRevision?: number }> }).figures?.[0]?.boardRevision).toBe(nextBoard.revision);

    const ctx2 = makeCtx(nextBoard) as unknown as Parameters<typeof applyTurnVisualsPipeline>[0];
    await applyTurnVisualsPipeline(ctx2);
    const board2 = ctx2.board as typeof board;
    expect(board2.revision).toBe(nextBoard.revision);
    expect(board2.figure?.patchHistory).toHaveLength(1);
  });
});
