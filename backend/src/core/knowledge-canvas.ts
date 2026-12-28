/**
 * knowledge-canvas/v1：白板 P3 的最小 typed spec 与确定性 facts 派生。
 *
 * 本文件是纯核心层：不读写 DB、不调 LLM、不写 learner_evidence、不参与 met 计分。
 * 目的：让白板从「模型自报 visualSummary / interactive」转为可校验的结构化 spec；
 * 后续再接入持久化、确定性渲染和证据驱动 patch。
 */

export const KNOWLEDGE_CANVAS_SCHEMA = 'knowledge-canvas/v1' as const;
export const KNOWLEDGE_CANVAS_FACTS_VERSION = 'boardFacts/v1' as const;

export const KNOWLEDGE_CANVAS_SKELETON_KINDS = [
  'axis-points',
  'genus-differentia',
  'case-grid',
  'tension-axis',
] as const;
export type KnowledgeCanvasSkeletonKind = (typeof KNOWLEDGE_CANVAS_SKELETON_KINDS)[number];

export const KNOWLEDGE_CANVAS_NODE_ROLES = [
  'axis-end',
  'genus',
  'differentia',
  'case',
  'misconception',
] as const;
export type KnowledgeCanvasNodeRole = (typeof KNOWLEDGE_CANVAS_NODE_ROLES)[number];

export const KNOWLEDGE_CANVAS_NODE_STATUSES = ['confirmed', 'hypothesis', 'refuted'] as const;
export type KnowledgeCanvasNodeStatus = (typeof KNOWLEDGE_CANVAS_NODE_STATUSES)[number];

export const KNOWLEDGE_CANVAS_RELATIONS = [
  'is_a',
  'differentia',
  'contrasts_with',
  'invalid_when',
  'supports',
  'refutes',
] as const;
export type KnowledgeCanvasRelation = (typeof KNOWLEDGE_CANVAS_RELATIONS)[number];

// 'quote' 是中性角色：引擎从已计算证据（lessonEvidence.dialogue）派生锚点时没有语义角色可填，
// 不拿 'support' 等语义值兜底（红线：不得用默认语义字段替模型下结论），只标「这是学习者原话」。
export const KNOWLEDGE_CANVAS_ANCHOR_ROLES = ['support', 'boundary', 'counterexample', 'question', 'quote'] as const;
export type KnowledgeCanvasAnchorRole = (typeof KNOWLEDGE_CANVAS_ANCHOR_ROLES)[number];
export const KNOWLEDGE_CANVAS_ANCHOR_STATUSES = ['view-only'] as const;
export type KnowledgeCanvasAnchorStatus = (typeof KNOWLEDGE_CANVAS_ANCHOR_STATUSES)[number];
export const KNOWLEDGE_CANVAS_MISCONCEPTION_STATUSES = ['suspected', 'confirmed', 'refuted'] as const;
export type KnowledgeCanvasMisconceptionStatus = (typeof KNOWLEDGE_CANVAS_MISCONCEPTION_STATUSES)[number];

export const KNOWLEDGE_CANVAS_AXIS_SIDES = ['left', 'right'] as const;
export type KnowledgeCanvasAxisSide = (typeof KNOWLEDGE_CANVAS_AXIS_SIDES)[number];

/**
 * axis-points 骨架的点侧横向位置（0..1，相对轴线）：左端侧 12%、右端侧 88%。
 * 位置由**代码**按模型给出的语义 side 确定性派生——模型只声明「这一点落在哪一侧」，
 * 不直接写坐标；这样「点侧」与端点/chips 不可能因模型手写坐标而反向。
 */
export const AXIS_POINT_SIDE_X = { left: 0.12, right: 0.88 } as const;
/** 点侧断言允许的带宽（左 10–15%，右 85–90%）。 */
export const AXIS_POINT_SIDE_BAND = { left: [0.10, 0.15], right: [0.85, 0.90] } as const;

export interface KnowledgeCanvasKcRef {
  kcId: string;
  truthCardVersion: string;
}

export interface KnowledgeCanvasSkeleton {
  kind: KnowledgeCanvasSkeletonKind;
  id: string;
  frozen: boolean;
}

export interface KnowledgeCanvasNode {
  id: string;
  label: string;
  role: KnowledgeCanvasNodeRole;
  status: KnowledgeCanvasNodeStatus;
  truthCardRef?: string;
}

export interface KnowledgeCanvasEdge {
  from: string;
  to: string;
  relation: KnowledgeCanvasRelation;
  truthCardRef?: string;
}

export interface KnowledgeCanvasLayers {
  skeleton: boolean;
  boundary: boolean;
  misconception: boolean;
  evidence: boolean;
  tension: boolean;
}

export interface KnowledgeCanvasEvidenceAnchor {
  anchorId: string;
  role: KnowledgeCanvasAnchorRole;
  status: KnowledgeCanvasAnchorStatus;
  evidenceId?: string;
  messageId?: string;
  quoteSha?: string;
  turn?: number;
  kcId?: string;
  /** 展示文本（view-only；不产生证据、不计分）。消息锚定（有 messageId + quoteSha）时是学习者原话，确定性渲染按引文显示；
      仅 evidenceId 锚定的 lesson-evidence 摘要是第三人称语义摘要，只供教师侧诊断，学员渲染不把它当引文。 */
  quote?: string;
  /** 该锚点指向的节点 id（可选；仅供确定性渲染把原话标在对应点旁）。 */
  nodeId?: string;
  /** 对应知识点名称（展示用：说明这条证据支持/对应什么）。 */
  kcName?: string;
}

export interface KnowledgeCanvasMisconception {
  id: string;
  truthCardRef?: string;
  status: KnowledgeCanvasMisconceptionStatus;
  evidenceIds: string[];
}

export interface KnowledgeCanvasAxis {
  id: string;
  /** 左端 axis-end 节点 id（语义由模型给，代码只校验引用存在与角色）。 */
  leftNodeId: string;
  /** 右端 axis-end 节点 id。 */
  rightNodeId: string;
}

export interface KnowledgeCanvasAxisPoint {
  /** 落在轴上的节点 id（同一点可在多条轴上各落一次，如三轴归因）。 */
  nodeId: string;
  axisId: string;
  /** 模型给出的语义侧；代码据此确定性算坐标，并用断言校验点侧与 chips 一致。 */
  side: KnowledgeCanvasAxisSide;
}

export interface KnowledgeCanvasAxisPoints {
  axes: KnowledgeCanvasAxis[];
  points: KnowledgeCanvasAxisPoint[];
}

export interface KnowledgeCanvasV1 {
  schema: typeof KNOWLEDGE_CANVAS_SCHEMA;
  title: string;
  kcRefs: KnowledgeCanvasKcRef[];
  skeleton: KnowledgeCanvasSkeleton;
  nodes: KnowledgeCanvasNode[];
  edges: KnowledgeCanvasEdge[];
  layers: KnowledgeCanvasLayers;
  evidenceAnchors: KnowledgeCanvasEvidenceAnchor[];
  misconceptions: KnowledgeCanvasMisconception[];
  patchSeq: number;
  /** axis-points 骨架的轴与点侧（可选：缺省时只展示节点/关系，不发明点侧）。 */
  axisPoints?: KnowledgeCanvasAxisPoints;
  /** 已应用的 patchId 集（幂等账本；由 patch 管线写入，validate 原样保留）。 */
  appliedPatchIds?: string[];
}

export interface KnowledgeCanvasIssue {
  path: string;
  code: string;
  message: string;
}

export type KnowledgeCanvasValidationResult =
  | { ok: true; canvas: KnowledgeCanvasV1 }
  | { ok: false; errors: KnowledgeCanvasIssue[] };

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const isOneOf = <T extends string>(v: unknown, values: readonly T[]): v is T => typeof v === 'string' && (values as readonly string[]).includes(v);

export function validateKnowledgeCanvas(input: unknown): KnowledgeCanvasValidationResult {
  const errors: KnowledgeCanvasIssue[] = [];
  const err = (path: string, code: string, message: string) => { errors.push({ path, code, message }); };
  if (!isRec(input)) {
    return { ok: false, errors: [{ path: '$', code: 'not-object', message: 'knowledge-canvas 必须是 JSON 对象' }] };
  }
  if (input.schema !== KNOWLEDGE_CANVAS_SCHEMA) {
    err('schema', 'schema', `schema 必须是 ${KNOWLEDGE_CANVAS_SCHEMA}`);
  }
  const title = text(input.title);
  if (!title) err('title', 'title', 'title 不能为空');

  const kcRefs: KnowledgeCanvasKcRef[] = [];
  if (!Array.isArray(input.kcRefs) || input.kcRefs.length === 0) {
    err('kcRefs', 'kcRefs', 'kcRefs 至少要有 1 个 KC 引用');
  } else {
    input.kcRefs.forEach((raw, i) => {
      const path = `kcRefs[${i}]`;
      if (!isRec(raw)) { err(path, 'kcRef', '必须是对象'); return; }
      const kcId = text(raw.kcId);
      const truthCardVersion = text(raw.truthCardVersion);
      if (!kcId) err(`${path}.kcId`, 'kcId', 'kcId 不能为空');
      if (!truthCardVersion) err(`${path}.truthCardVersion`, 'truthCardVersion', 'truthCardVersion 不能为空');
      if (kcId && truthCardVersion) kcRefs.push({ kcId, truthCardVersion });
    });
  }

  let skeleton: KnowledgeCanvasSkeleton | null = null;
  if (!isRec(input.skeleton)) {
    err('skeleton', 'skeleton', 'skeleton 必填');
  } else {
    const kind = input.skeleton.kind;
    const id = text(input.skeleton.id);
    if (!isOneOf(kind, KNOWLEDGE_CANVAS_SKELETON_KINDS)) err('skeleton.kind', 'skeleton-kind', `skeleton.kind 不在允许集合：${KNOWLEDGE_CANVAS_SKELETON_KINDS.join('|')}`);
    if (!id) err('skeleton.id', 'skeleton-id', 'skeleton.id 不能为空');
    if (typeof input.skeleton.frozen !== 'boolean') err('skeleton.frozen', 'skeleton-frozen', 'skeleton.frozen 必须是 boolean');
    if (isOneOf(kind, KNOWLEDGE_CANVAS_SKELETON_KINDS) && id && typeof input.skeleton.frozen === 'boolean') {
      skeleton = { kind, id, frozen: input.skeleton.frozen };
    }
  }

  const nodes: KnowledgeCanvasNode[] = [];
  const nodeIds = new Set<string>();
  const nodeRoles = new Map<string, KnowledgeCanvasNodeRole>();
  if (!Array.isArray(input.nodes) || input.nodes.length === 0) {
    err('nodes', 'nodes', 'nodes 至少要有 1 个节点');
  } else {
    input.nodes.forEach((raw, i) => {
      const path = `nodes[${i}]`;
      if (!isRec(raw)) { err(path, 'node', '必须是对象'); return; }
      const id = text(raw.id);
      const label = text(raw.label);
      const role = raw.role;
      const status = raw.status === undefined ? 'hypothesis' : raw.status;
      if (!id) err(`${path}.id`, 'node-id', 'id 不能为空');
      else if (nodeIds.has(id)) err(`${path}.id`, 'node-id-duplicate', `节点 id 重复：${id}`);
      if (!label) err(`${path}.label`, 'node-label', 'label 不能为空');
      if (!isOneOf(role, KNOWLEDGE_CANVAS_NODE_ROLES)) err(`${path}.role`, 'node-role', `role 不在允许集合：${KNOWLEDGE_CANVAS_NODE_ROLES.join('|')}`);
      if (!isOneOf(status, KNOWLEDGE_CANVAS_NODE_STATUSES)) err(`${path}.status`, 'node-status', `status 不在允许集合：${KNOWLEDGE_CANVAS_NODE_STATUSES.join('|')}`);
      const truthCardRef = text(raw.truthCardRef) || undefined;
      if (status === 'confirmed' && !truthCardRef) err(`${path}.truthCardRef`, 'confirmed-without-ref', 'confirmed 节点必须有 truthCardRef；无来源只能标 hypothesis 或 refuted');
      if (id && label && isOneOf(role, KNOWLEDGE_CANVAS_NODE_ROLES) && isOneOf(status, KNOWLEDGE_CANVAS_NODE_STATUSES)) {
        if (!nodeIds.has(id)) nodeIds.add(id);
        if (!nodeRoles.has(id)) nodeRoles.set(id, role);
        nodes.push({ id, label, role, status, ...(truthCardRef ? { truthCardRef } : {}) });
      }
    });
  }

  const edges: KnowledgeCanvasEdge[] = [];
  if (!Array.isArray(input.edges)) {
    err('edges', 'edges', 'edges 必须是数组（可为空）');
  } else {
    input.edges.forEach((raw, i) => {
      const path = `edges[${i}]`;
      if (!isRec(raw)) { err(path, 'edge', '必须是对象'); return; }
      const from = text(raw.from);
      const to = text(raw.to);
      const relation = raw.relation;
      if (!from || !nodeIds.has(from)) err(`${path}.from`, 'edge-from', `from 必须引用已有节点：${from || '(空)'}`);
      if (!to || !nodeIds.has(to)) err(`${path}.to`, 'edge-to', `to 必须引用已有节点：${to || '(空)'}`);
      if (!isOneOf(relation, KNOWLEDGE_CANVAS_RELATIONS)) err(`${path}.relation`, 'edge-relation', `relation 不在允许集合：${KNOWLEDGE_CANVAS_RELATIONS.join('|')}`);
      const truthCardRef = text(raw.truthCardRef) || undefined;
      if (from && to && isOneOf(relation, KNOWLEDGE_CANVAS_RELATIONS)) {
        edges.push({ from, to, relation, ...(truthCardRef ? { truthCardRef } : {}) });
      }
    });
  }

  // axis-points：模型只声明「哪条轴、哪一侧」，坐标由 deriveAxisPointLayout 确定性派生。
  let axisPoints: KnowledgeCanvasAxisPoints | undefined;
  if (input.axisPoints !== undefined) {
    if (skeleton && skeleton.kind !== 'axis-points') {
      err('axisPoints', 'axis-points-skeleton', 'axisPoints 只允许用于 axis-points 骨架');
    } else if (!isRec(input.axisPoints)) {
      err('axisPoints', 'axis-points', 'axisPoints 必须是对象');
    } else {
      const rawAxes = input.axisPoints.axes;
      const rawPoints = input.axisPoints.points;
      const axes: KnowledgeCanvasAxis[] = [];
      const axisIds = new Set<string>();
      if (!Array.isArray(rawAxes) || rawAxes.length === 0) {
        err('axisPoints.axes', 'axis-axes', 'axes 至少要有 1 条轴');
      } else {
        rawAxes.forEach((rawAxis, i) => {
          const path = `axisPoints.axes[${i}]`;
          if (!isRec(rawAxis)) { err(path, 'axis', '必须是对象'); return; }
          const id = text(rawAxis.id);
          const leftNodeId = text(rawAxis.leftNodeId);
          const rightNodeId = text(rawAxis.rightNodeId);
          if (!id) err(`${path}.id`, 'axis-id', 'id 不能为空');
          else if (axisIds.has(id)) err(`${path}.id`, 'axis-id-duplicate', `轴 id 重复：${id}`);
          if (!leftNodeId || !nodeIds.has(leftNodeId)) err(`${path}.leftNodeId`, 'axis-left-node', `leftNodeId 必须引用已有节点：${leftNodeId || '(空)'}`);
          else if (nodeRoles.get(leftNodeId) !== 'axis-end') err(`${path}.leftNodeId`, 'axis-left-role', 'leftNodeId 必须是 axis-end 节点');
          if (!rightNodeId || !nodeIds.has(rightNodeId)) err(`${path}.rightNodeId`, 'axis-right-node', `rightNodeId 必须引用已有节点：${rightNodeId || '(空)'}`);
          else if (nodeRoles.get(rightNodeId) !== 'axis-end') err(`${path}.rightNodeId`, 'axis-right-role', 'rightNodeId 必须是 axis-end 节点');
          if (leftNodeId && rightNodeId && leftNodeId === rightNodeId) err(path, 'axis-endpoint-same', '一条轴的两端不能是同一个节点');
          if (id && leftNodeId && rightNodeId && !axisIds.has(id)) {
            axisIds.add(id);
            axes.push({ id, leftNodeId, rightNodeId });
          }
        });
      }
      const points: KnowledgeCanvasAxisPoint[] = [];
      const pointKeys = new Set<string>();
      if (rawPoints !== undefined && !Array.isArray(rawPoints)) {
        err('axisPoints.points', 'axis-points-array', 'points 必须是数组');
      } else if (Array.isArray(rawPoints)) {
        rawPoints.forEach((rawPoint, i) => {
          const path = `axisPoints.points[${i}]`;
          if (!isRec(rawPoint)) { err(path, 'axis-point', '必须是对象'); return; }
          const nodeId = text(rawPoint.nodeId);
          const axisId = text(rawPoint.axisId);
          const side = rawPoint.side;
          if (!nodeId || !nodeIds.has(nodeId)) err(`${path}.nodeId`, 'axis-point-node', `nodeId 必须引用已有节点：${nodeId || '(空)'}`);
          if (!axisId || !axisIds.has(axisId)) err(`${path}.axisId`, 'axis-point-axis', `axisId 必须引用已有轴：${axisId || '(空)'}`);
          if (!isOneOf(side, KNOWLEDGE_CANVAS_AXIS_SIDES)) err(`${path}.side`, 'axis-point-side', `side 只能是 ${KNOWLEDGE_CANVAS_AXIS_SIDES.join('|')}`);
          if (nodeId && nodeRoles.get(nodeId) === 'axis-end') err(`${path}.nodeId`, 'axis-point-endpoint', 'axis-end 端点是轴的定义，不能再作为轴上的点（点侧由端点给出）');
          const key = `${nodeId}::${axisId}`;
          if (nodeId && axisId && isOneOf(side, KNOWLEDGE_CANVAS_AXIS_SIDES)) {
            if (pointKeys.has(key)) err(path, 'axis-point-duplicate', `同一点在同一条轴上重复落点：${nodeId}@${axisId}`);
            else {
              pointKeys.add(key);
              points.push({ nodeId, axisId, side });
            }
          }
        });
      }
      if (axes.length > 0) axisPoints = { axes, points };
    }
  }

  const layers: KnowledgeCanvasLayers = { skeleton: false, boundary: false, misconception: false, evidence: false, tension: false };
  if (!isRec(input.layers)) {
    err('layers', 'layers', 'layers 必填');
  } else {
    for (const key of Object.keys(layers) as Array<keyof KnowledgeCanvasLayers>) {
      if (input.layers[key] !== undefined && typeof input.layers[key] !== 'boolean') err(`layers.${key}`, 'layer-boolean', `${key} 必须是 boolean`);
      if (input.layers[key] === true) layers[key] = true;
    }
  }

  const evidenceAnchors: KnowledgeCanvasEvidenceAnchor[] = [];
  const anchorIds = new Set<string>();
  if (!Array.isArray(input.evidenceAnchors)) {
    err('evidenceAnchors', 'evidenceAnchors', 'evidenceAnchors 必须是数组（可为空）');
  } else {
    input.evidenceAnchors.forEach((raw, i) => {
      const path = `evidenceAnchors[${i}]`;
      if (!isRec(raw)) { err(path, 'anchor', '必须是对象'); return; }
      const anchorId = text(raw.anchorId);
      const role = raw.role;
      const status = raw.status;
      const evidenceId = text(raw.evidenceId) || undefined;
      const messageIdRaw = raw.messageId;
      const messageId = typeof messageIdRaw === 'string' || typeof messageIdRaw === 'number' ? String(messageIdRaw).trim() : '';
      const quoteSha = text(raw.quoteSha) || undefined;
      if (!anchorId) err(`${path}.anchorId`, 'anchor-id', 'anchorId 不能为空');
      else if (anchorIds.has(anchorId)) err(`${path}.anchorId`, 'anchor-id-duplicate', `anchorId 重复：${anchorId}`);
      if (!isOneOf(role, KNOWLEDGE_CANVAS_ANCHOR_ROLES)) err(`${path}.role`, 'anchor-role', `role 不在允许集合：${KNOWLEDGE_CANVAS_ANCHOR_ROLES.join('|')}`);
      if (status !== 'view-only') err(`${path}.status`, 'anchor-status', 'status 只能是 view-only');
      if (!evidenceId && !(messageId && quoteSha)) err(path, 'anchor-identity', '必须给 evidenceId，或同时给 messageId + quoteSha；无身份锚点不生成证据');
      if (raw.turn !== undefined && (typeof raw.turn !== 'number' || !Number.isFinite(raw.turn))) err(`${path}.turn`, 'anchor-turn', 'turn 必须是数字');
      if (anchorId && isOneOf(role, KNOWLEDGE_CANVAS_ANCHOR_ROLES) && status === 'view-only' && (evidenceId || (messageId && quoteSha))) {
        if (!anchorIds.has(anchorId)) anchorIds.add(anchorId);
        evidenceAnchors.push({
          anchorId,
          role,
          status,
          ...(evidenceId ? { evidenceId } : {}),
          ...(messageId ? { messageId } : {}),
          ...(quoteSha ? { quoteSha } : {}),
          ...(typeof raw.turn === 'number' ? { turn: raw.turn } : {}),
          ...(text(raw.kcId) ? { kcId: text(raw.kcId) } : {}),
          ...(text(raw.kcName) ? { kcName: text(raw.kcName) } : {}),
          ...(text(raw.quote) ? { quote: text(raw.quote).slice(0, 300) } : {}),
          ...(text(raw.nodeId) ? { nodeId: text(raw.nodeId) } : {}),
        });
      }
    });
  }

  const misconceptions: KnowledgeCanvasMisconception[] = [];
  if (input.misconceptions !== undefined && !Array.isArray(input.misconceptions)) {
    err('misconceptions', 'misconceptions', 'misconceptions 必须是数组');
  } else if (Array.isArray(input.misconceptions)) {
    input.misconceptions.forEach((raw, i) => {
      const path = `misconceptions[${i}]`;
      if (!isRec(raw)) { err(path, 'misconception', '必须是对象'); return; }
      const id = text(raw.id);
      const status = raw.status;
      const truthCardRef = text(raw.truthCardRef) || undefined;
      const evidenceIds = Array.isArray(raw.evidenceIds) ? raw.evidenceIds.map(text).filter(Boolean) : [];
      if (!id) err(`${path}.id`, 'misconception-id', 'id 不能为空');
      if (!isOneOf(status, KNOWLEDGE_CANVAS_MISCONCEPTION_STATUSES)) err(`${path}.status`, 'misconception-status', `status 不在允许集合：${KNOWLEDGE_CANVAS_MISCONCEPTION_STATUSES.join('|')}`);
      if (status === 'confirmed' && !truthCardRef) err(`${path}.truthCardRef`, 'confirmed-without-ref', 'confirmed 误解必须有 truthCardRef');
      if (id && isOneOf(status, KNOWLEDGE_CANVAS_MISCONCEPTION_STATUSES)) {
        misconceptions.push({ id, status, evidenceIds, ...(truthCardRef ? { truthCardRef } : {}) });
      }
    });
  }

  const patchSeq = input.patchSeq;
  if (typeof patchSeq !== 'number' || !Number.isInteger(patchSeq) || patchSeq < 0) {
    err('patchSeq', 'patchSeq', 'patchSeq 必须是 >=0 的整数');
  }

  const appliedPatchIds: string[] = [];
  if (input.appliedPatchIds !== undefined && !Array.isArray(input.appliedPatchIds)) {
    err('appliedPatchIds', 'applied-patch-ids', 'appliedPatchIds 必须是字符串数组');
  } else if (Array.isArray(input.appliedPatchIds)) {
    input.appliedPatchIds.forEach((rawId, i) => {
      const id = text(rawId);
      if (!id) err(`appliedPatchIds[${i}]`, 'applied-patch-id', 'patchId 不能为空');
      else if (!appliedPatchIds.includes(id)) appliedPatchIds.push(id);
    });
  }

  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    canvas: {
      schema: KNOWLEDGE_CANVAS_SCHEMA,
      title,
      kcRefs,
      skeleton: skeleton as KnowledgeCanvasSkeleton,
      nodes,
      edges,
      layers,
      evidenceAnchors,
      misconceptions,
      patchSeq: patchSeq as number,
      ...(axisPoints ? { axisPoints } : {}),
      ...(appliedPatchIds.length ? { appliedPatchIds } : {}),
    },
  };
}

export function isKnowledgeCanvas(input: unknown): input is KnowledgeCanvasV1 {
  return validateKnowledgeCanvas(input).ok;
}

/**
 * 规范化「可引用的 truthCard 标识」列表（供 visual-canvas prompt payload 与 typed kcRefs 出处校验共用）。
 * 只收 { kcId, truthCardVersion } 均为非空字符串的条目：trim、按 (kcId, truthCardVersion) 去重保序。
 * 不补默认值、不猜测版本——缺任一即丢弃（「不编造」：没有可信标识就不给模型/不认模型的 kcRefs）。
 */
export function normalizeKnowledgeRefs(input: unknown): KnowledgeCanvasKcRef[] {
  const out: KnowledgeCanvasKcRef[] = [];
  const seen = new Set<string>();
  for (const raw of Array.isArray(input) ? input : []) {
    if (!isRec(raw)) continue;
    const kcId = text(raw.kcId);
    const truthCardVersion = text(raw.truthCardVersion);
    if (!kcId || !truthCardVersion) continue;
    const key = `${kcId}::${truthCardVersion}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ kcId, truthCardVersion });
  }
  return out;
}

export interface KnowledgeCanvasAxisPointPlacement {
  axisId: string;
  side: KnowledgeCanvasAxisSide;
  /** 0..1 相对轴线：left=0.12，right=0.88，由 side 确定性派生（不让模型手写坐标）。 */
  x: number;
  endpointNodeId: string;
  endpointLabel: string;
}

export interface KnowledgeCanvasAxisPointGroup {
  nodeId: string;
  label: string;
  role: KnowledgeCanvasNodeRole;
  status: KnowledgeCanvasNodeStatus;
  placements: KnowledgeCanvasAxisPointPlacement[];
  /** 点侧 chips：每个 placement 的端点标签（同序）；由 facts 派生，不另写。 */
  chips: string[];
}

export interface KnowledgeCanvasAxisLayout {
  axes: Array<{
    id: string;
    left: { nodeId: string; label: string };
    right: { nodeId: string; label: string };
    points: Array<{ nodeId: string; label: string; side: KnowledgeCanvasAxisSide; x: number; chip: string }>;
  }>;
  points: KnowledgeCanvasAxisPointGroup[];
}

export interface KnowledgeCanvasAxisPointIssue {
  code: string;
  nodeId?: string;
  axisId?: string;
  message: string;
}

/**
 * 纯函数：从已校验的 axisPoints 声明派生确定性布局。
 * 模型只给 side（语义判断）；x 由 AXIS_POINT_SIDE_X 算出——点侧不可能与端点/chips 反向。
 */
export function deriveAxisPointLayout(canvas: KnowledgeCanvasV1): KnowledgeCanvasAxisLayout | null {
  const axisPoints = canvas.axisPoints;
  if (!axisPoints || axisPoints.axes.length === 0) return null;
  const nodeById = new Map(canvas.nodes.map((n) => [n.id, n]));
  const axes: KnowledgeCanvasAxisLayout['axes'] = axisPoints.axes.map((axis) => {
    const left = nodeById.get(axis.leftNodeId);
    const right = nodeById.get(axis.rightNodeId);
    return {
      id: axis.id,
      left: { nodeId: axis.leftNodeId, label: left?.label ?? axis.leftNodeId },
      right: { nodeId: axis.rightNodeId, label: right?.label ?? axis.rightNodeId },
      points: [],
    };
  });
  const axisById = new Map(axes.map((a) => [a.id, a]));
  const groups = new Map<string, KnowledgeCanvasAxisPointGroup>();
  for (const point of axisPoints.points) {
    const axis = axisById.get(point.axisId);
    const node = nodeById.get(point.nodeId);
    if (!axis || !node) continue;
    const x = AXIS_POINT_SIDE_X[point.side];
    const endpoint = point.side === 'left' ? axis.left : axis.right;
    axis.points.push({ nodeId: node.id, label: node.label, side: point.side, x, chip: endpoint.label });
    let group = groups.get(node.id);
    if (!group) {
      group = { nodeId: node.id, label: node.label, role: node.role, status: node.status, placements: [], chips: [] };
      groups.set(node.id, group);
    }
    group.placements.push({ axisId: axis.id, side: point.side, x, endpointNodeId: endpoint.nodeId, endpointLabel: endpoint.label });
    group.chips.push(endpoint.label);
  }
  // 点分组按 nodes 顺序稳定排列（同 spec 同结果）
  const order = new Map(canvas.nodes.map((n, i) => [n.id, i]));
  const points = [...groups.values()].sort((a, b) => (order.get(a.nodeId) ?? 0) - (order.get(b.nodeId) ?? 0));
  return { axes, points };
}

/**
 * 点侧断言（点侧与 chips 一致）：
 * 逐点校验「x 落在声明侧的 10–15% / 85–90% 带内、在轴的对应半侧、chip 等于该侧端点标签」。
 * 输入可以是 canvas（重新派生）或 layout（便于对篡改后的布局做失败用例）。
 */
export function assertAxisPointSides(input: KnowledgeCanvasV1 | KnowledgeCanvasAxisLayout): {
  ok: boolean;
  checked: number;
  issues: KnowledgeCanvasAxisPointIssue[];
} {
  const layout = 'skeleton' in input ? deriveAxisPointLayout(input) : input;
  const issues: KnowledgeCanvasAxisPointIssue[] = [];
  if (!layout) return { ok: true, checked: 0, issues };
  let checked = 0;
  for (const axis of layout.axes) {
    for (const p of axis.points) {
      checked += 1;
      const band = AXIS_POINT_SIDE_BAND[p.side];
      const onSide = p.side === 'left' ? p.x < 0.5 : p.x > 0.5;
      if (!Number.isFinite(p.x) || p.x < band[0] || p.x > band[1] || !onSide) {
        issues.push({ code: 'point-side-band', nodeId: p.nodeId, axisId: axis.id, message: `点「${p.label}」声明在 ${p.side} 侧，但位置 x=${p.x} 不在 ${band[0]}–${band[1]} 带内` });
      }
      const endpoint = p.side === 'left' ? axis.left : axis.right;
      if (p.chip !== endpoint.label) {
        issues.push({ code: 'chip-endpoint-mismatch', nodeId: p.nodeId, axisId: axis.id, message: `点「${p.label}」的 chip「${p.chip}」不等于 ${p.side} 端点「${endpoint.label}」` });
      }
      if (endpoint.nodeId === p.nodeId) {
        issues.push({ code: 'point-is-endpoint', nodeId: p.nodeId, axisId: axis.id, message: `点「${p.label}」不能同时是该轴的端点` });
      }
    }
  }
  for (const group of layout.points) {
    if (group.chips.length !== group.placements.length) {
      issues.push({ code: 'chip-count-mismatch', nodeId: group.nodeId, message: `点「${group.label}」的 chips 数 ${group.chips.length} ≠ 落点数 ${group.placements.length}` });
    }
    group.placements.forEach((pl, i) => {
      const expectedSide: KnowledgeCanvasAxisSide = pl.x < 0.5 ? 'left' : 'right';
      if (expectedSide !== pl.side) {
        issues.push({ code: 'point-side-band', nodeId: group.nodeId, axisId: pl.axisId, message: `点「${group.label}」x=${pl.x} 实际落在 ${expectedSide} 侧，与声明 ${pl.side} 侧相反` });
      }
      if (group.chips[i] !== pl.endpointLabel) {
        issues.push({ code: 'chip-endpoint-mismatch', nodeId: group.nodeId, axisId: pl.axisId, message: `点「${group.label}」chip「${group.chips[i]}」与 ${pl.side} 端点「${pl.endpointLabel}」不一致` });
      }
    });
  }
  return { ok: issues.length === 0, checked, issues };
}

export interface KnowledgeCanvasBoardFacts {
  factsVersion: typeof KNOWLEDGE_CANVAS_FACTS_VERSION;
  schema: typeof KNOWLEDGE_CANVAS_SCHEMA;
  title: string;
  skeleton: KnowledgeCanvasSkeleton;
  nodes: KnowledgeCanvasNode[];
  edges: KnowledgeCanvasEdge[];
  layers: KnowledgeCanvasLayers;
  evidenceAnchors: KnowledgeCanvasEvidenceAnchor[];
  misconceptions: KnowledgeCanvasMisconception[];
  patchSeq: number;
  /** axis-points 的确定性布局（端点/点分组/chips/x）；无 axisPoints 时为 null。 */
  axisPoints: KnowledgeCanvasAxisLayout | null;
  /** typed spec 本身不提供自由 HTML 控件；交互只能由真实控件验证后另开，不由模型自报。 */
  interactive: false;
  summary: string;
}

/**
 * 纯函数：只从 typed spec 派生教师/学生共用的事实。
 * 相同 spec 永远得到相同 facts/summary；不读模型另写的 visualSummary。
 */
export function deriveBoardFacts(canvas: KnowledgeCanvasV1): KnowledgeCanvasBoardFacts {
  const checked = validateKnowledgeCanvas(canvas);
  if (checked.ok === false) {
    throw new Error(`knowledge-canvas 无效，无法派生 board facts：${checked.errors.map((e) => `${e.path}:${e.code}`).join(', ')}`);
  }
  const c = checked.canvas;
  const byId = new Map(c.nodes.map((n) => [n.id, n]));
  const layerKeys = (Object.keys(c.layers) as Array<keyof KnowledgeCanvasLayers>).filter((k) => c.layers[k]);
  const nodeText = c.nodes.slice(0, 6).map((n) => `${n.label}（${n.role}/${n.status}）`).join('、')
    + (c.nodes.length > 6 ? ` 等 ${c.nodes.length} 个` : '');
  const edgeText = c.edges.slice(0, 6).map((e) => `${byId.get(e.from)?.label ?? e.from} ${e.relation} ${byId.get(e.to)?.label ?? e.to}`).join('；')
    + (c.edges.length > 6 ? ` 等 ${c.edges.length} 条` : '');
  const axisLayout = deriveAxisPointLayout(c);
  const axisText = axisLayout
    ? `轴：${axisLayout.axes.map((a) => `${a.left.label}↔${a.right.label}`).join('、')}；点：${axisLayout.points.slice(0, 6).map((p) => `${p.label}[${p.chips.join('/')}]`).join('、') || '无'}${axisLayout.points.length > 6 ? ` 等 ${axisLayout.points.length} 个` : ''}；`
    : '';
  const summary = `${c.title}：骨架 ${c.skeleton.kind}${c.skeleton.frozen ? '（已冻结）' : ''}；节点：${nodeText || '无'}；关系：${edgeText || '无'}；层：${layerKeys.join('、') || '无'}；证据锚点 ${c.evidenceAnchors.length} 个；${axisText}patchSeq ${c.patchSeq}。`;
  return {
    factsVersion: KNOWLEDGE_CANVAS_FACTS_VERSION,
    schema: c.schema,
    title: c.title,
    skeleton: { ...c.skeleton },
    nodes: c.nodes.map((n) => ({ ...n })),
    edges: c.edges.map((e) => ({ ...e })),
    layers: { ...c.layers },
    evidenceAnchors: c.evidenceAnchors.map((a) => ({ ...a })),
    misconceptions: c.misconceptions.map((m) => ({ ...m, evidenceIds: [...m.evidenceIds] })),
    patchSeq: c.patchSeq,
    axisPoints: axisLayout,
    interactive: false,
    summary,
  };
}

function kcClipText(value: unknown, max: number): string {
  const chars = Array.from(String(value ?? '').trim());
  if (chars.length <= max) return chars.join('');
  return `${chars.slice(0, Math.max(1, max - 1)).join('')}…`;
}

function kcXml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const KC_MISCONCEPTION_STATUS_CN: Record<KnowledgeCanvasMisconceptionStatus, string> = {
  suspected: '待验',
  confirmed: '已确认',
  refuted: '已反驳',
};

/**
 * 纯函数：从 typed spec 确定性渲染安全 SVG（无脚本、无外链、无输入控件）。
 * - axis-points：每条轴一行，端点标签在轴上方两侧，点按 side 映射到左 12% / 右 88%，
 *   点旁 chip = 该侧端点标签（与 assertAxisPointSides 同源）；
 * - 其它骨架：学员可读的 HTML 卡片列表（要点/误解/关系/证据，不伪造几何关系）。
 * 标题由宿主卡片头部显示，不重复写进 SVG。输出可直接作为 visual-canvas html。
 */
/**
 * 纯函数：从 typed spec 确定性渲染学员可读的安全 HTML（无脚本、无外链、无输入控件）。
 * - axis-points：每条轴一张 HTML 轴行（端点 + 左右落点；点侧 x 由 deriveAxisPointLayout 派生，
 *   仍与 assertAxisPointSides 同源，不伪造几何）；
 * - 其它骨架：要点/误解/关系/证据卡片列表。
 * 2026-12-21：axis-points 也从 760px SVG 改为 HTML 轴行——440px 左栏里旧 SVG 字约 6px、
 * 点标签与端点重叠，且会露出 层/patchSeq 等内部枚举。函数名沿用历史。
 */
export function renderKnowledgeCanvasSvg(input: KnowledgeCanvasV1, options?: { kcNameById?: Record<string, string> }): string {
  const checked = validateKnowledgeCanvas(input);
  if (checked.ok === false) {
    throw new Error(`knowledge-canvas 无效，无法渲染：${checked.errors.map((e) => `${e.path}:${e.code}`).join(', ')}`);
  }
  const baseCanvas = checked.canvas;
  const canvasWithNames = options?.kcNameById
    ? { ...baseCanvas, evidenceAnchors: baseCanvas.evidenceAnchors.map((a) => (!a.kcName && a.kcId && options.kcNameById?.[a.kcId] ? { ...a, kcName: options.kcNameById[a.kcId] } : a)) }
    : baseCanvas;
  return renderKnowledgeCanvasListHtml(canvasWithNames, deriveAxisPointLayout(canvasWithNames));
}

/**
 * 读侧刷新（纯函数、不改库）：消息里的 typed 知识画布快照（spec.knowledgeCanvas）按**当前**确定性渲染器重算 html。
 * 2026-12-24 走查：旧会话消息 payload 里的 html 是旧版渲染器落下的（会露「误解 m-1」「· T6」、第三人称摘要当引文）；
 * 学员出口（/detail、课堂回看、消息投影）按当前渲染器重算一次，存量板书立刻按新规则展示，数据与 facts 不动。
 * 非 typed / 校验不过 → 原样返回（不做任何文本改写或猜测）。
 */
export function refreshKnowledgeCanvasSpecHtml(spec: Record<string, unknown>): Record<string, unknown> {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return spec;
  const checked = validateKnowledgeCanvas(spec.knowledgeCanvas);
  if (checked.ok === false) return spec;
  return { ...spec, html: renderKnowledgeCanvasSvg(checked.canvas) };
}

export type KnowledgeCanvasBoardReferenceKind =
  | 'rows'
  | 'axis-index'
  | 'axis-count'
  | 'endpoint'
  | 'drag'
  | 'edge'
  | 'side'
  | 'point';

export interface KnowledgeCanvasBoardReferenceFinding {
  kind: KnowledgeCanvasBoardReferenceKind;
  text: string;
  valid: boolean;
  detail: string;
}

export interface KnowledgeCanvasBoardReferenceEvaluation {
  revision: number | null;
  factsVersion: string;
  findings: KnowledgeCanvasBoardReferenceFinding[];
  mismatches: KnowledgeCanvasBoardReferenceFinding[];
  /** 回复是否泛称板书/白板/图上等（不算具体结构断言）。 */
  boardMentioned: boolean;
  /** 是否有任何指板（泛称或具体结构）。 */
  referencedBoard: boolean;
  /** 准确指板计数 = 泛称 1 + valid findings 数（mismatch 不抵减，但 accurate 要求 0 mismatch）。 */
  accurateReferences: number;
  /** 至少 1 次指板且 0 个与 facts 冲突（「每 revision 至少 1 次准确指板」的判据）。 */
  accurate: boolean;
}

const KC_CN_DIGITS: Record<string, number> = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
function kcParseIndex(raw: string): number | null {
  const s = raw.trim();
  if (/^\d+$/.test(s)) return Number(s);
  if (s in KC_CN_DIGITS) return KC_CN_DIGITS[s];
  if (s === '十') return 10;
  const m = s.match(/^([一二三四五六七八九])?十([一二三四五六七八九])?$/);
  if (m) return (m[1] ? KC_CN_DIGITS[m[1]] : 1) * 10 + (m[2] ? KC_CN_DIGITS[m[2]] : 0);
  return null;
}

const KC_BOARD_MENTION_RE = /板书|看板|白板|板上|黑板上|图上|图中|如图|这张图|这张板|画布/g;

/**
 * 教师指板 guard：只做「回复里的结构指代是否与 facts 对得上」的引用完整性校验，
 * 不判断学科语义、不生成内容。facts 是 typed spec 的确定性派生；缺失的元素（不存在的行/轴号/
 * 端点/连线/右侧/拖动交互）被列为 mismatch，由调用方触发一次改写并在最后一次 fail-open。
 */
export function evaluateBoardReferences(args: {
  reply: string;
  facts: KnowledgeCanvasBoardFacts;
  revision?: number | null;
}): KnowledgeCanvasBoardReferenceEvaluation {
  const reply = String(args.reply ?? '');
  const facts = args.facts;
  const layout = facts.axisPoints ?? null;
  const axes = layout?.axes ?? [];
  const findings: KnowledgeCanvasBoardReferenceFinding[] = [];
  const seen = new Set<string>();
  const push = (kind: KnowledgeCanvasBoardReferenceKind, text: string, valid: boolean, detail: string) => {
    const key = `${kind}@${text}`;
    if (seen.has(key)) return;
    seen.add(key);
    findings.push({ kind, text, valid, detail });
  };
  for (const m of reply.matchAll(/([一二两三四五六七八九十\d]+)\s*条\s*轴/g)) {
    // 「第 N 条轴」是轴号（下面 axis-index 处理），不是轴数：看匹配前是否紧跟「第」
    if (/第\s*$/.test(reply.slice(Math.max(0, (m.index ?? 0) - 4), m.index ?? 0))) continue;
    const n = kcParseIndex(m[1]);
    const ok = n !== null && axes.length > 0 && n === axes.length;
    push('axis-count', m[0], ok, ok ? `与板上轴数 ${axes.length} 一致` : `板上没有 ${m[1]} 条轴（facts 轴数 ${axes.length}）`);
  }
  for (const m of reply.matchAll(/第\s*([一二两三四五六七八九十\d]+)\s*条?\s*轴/g)) {
    const n = kcParseIndex(m[1]);
    const ok = n !== null && n >= 1 && n <= axes.length;
    push('axis-index', m[0], ok, ok ? `第 ${n} 条轴存在` : `facts 只有 ${axes.length} 条轴，没有第 ${m[1]} 条轴`);
  }
  for (const m of reply.matchAll(/第\s*([一二两三四五六七八九十\d]+)\s*(?:行|排)/g)) {
    push('rows', m[0], false, 'typed knowledge-canvas 没有行/排结构（facts 无行）；请改指轴/端点/节点/锚点');
  }
  // 注意：严禁写 `两?端`——可选前缀会匹配任意中文单字「端」（前端/后端/客户端/服务端/极端/终端），
  // 2026-12-27 实测单字误杀触发多轮 +30s 整轮重调；只认明确的端点/两端/轴端/左右端表达。
  for (const m of reply.matchAll(/端点|轴的两端|轴端|左端|右端|两端/g)) {
    const ok = axes.length > 0;
    push('endpoint', m[0], ok, ok ? 'facts 有轴端点' : 'facts 没有轴/端点，不能指称端点');
  }
  for (const m of reply.matchAll(/拖动|拖拽|滑块|滑动条|拖一拖|拖到|拖动条/g)) {
    const before = reply.slice(Math.max(0, (m.index ?? 0) - 6), m.index ?? 0);
    if (/(?:不需要|无需|不必|不能|不可|无法|不要|不用|没有|并非|不是|不会|没法|别|无|不)\s*$/.test(before)) continue;
    const ok = Boolean(facts.interactive);
    push('drag', m[0], ok, ok ? 'facts 确认板面有真实交互控件' : 'facts.interactive=false：板面没有拖动/滑块控件，不得描述拖动交互');
  }
  for (const m of reply.matchAll(/连线|连起来|连向|连到|相连|这条边|这条线|箭头/g)) {
    const ok = facts.edges.length > 0;
    push('edge', m[0], ok, ok ? `facts 有 ${facts.edges.length} 条关系/连线` : 'facts 没有边/关系，不能指称连线');
  }
  for (const m of reply.matchAll(/右侧|右边|右栏|右端|右半|最右|左侧|左边|左栏|左端|左半|最左/g)) {
    const before = reply.slice(Math.max(0, (m.index ?? 0) - 8), m.index ?? 0);
    // 2026-12-28 E2E 回归：概率/数学讲解里的「竖线左边/右边」「等号左边」「| 右边」是公式符号方位，不是板书指代。
    if (/(?:竖线|等号|不等号|加号|减号|乘号|除号|冒号|逗号|斜杠|括号|箭头|符号|公式|方程|式子|表达式|小数点|分数线|[|=:：/→←<>≤≥])\s*(?:的)?\s*$/.test(before)) continue;
    const ok = axes.length > 0;
    push('side', m[0], ok, ok ? 'facts 有轴左右端点，左右侧可指' : 'facts 没有轴/左右端，不能指称左右侧');
  }
  for (const m of reply.matchAll(/圆点|小圆点|点位|落点/g)) {
    const ok = (layout?.points.length ?? 0) > 0;
    push('point', m[0], ok, ok ? `facts 有 ${layout?.points.length ?? 0} 个轴上的点` : 'facts 没有轴上的点，不能指称圆点/落点');
  }
  const boardMentioned = KC_BOARD_MENTION_RE.test(reply);
  const mismatches = findings.filter((f) => !f.valid);
  const accurateReferences = findings.filter((f) => f.valid).length + (boardMentioned ? 1 : 0);
  return {
    revision: args.revision ?? null,
    factsVersion: facts.factsVersion,
    findings,
    mismatches,
    boardMentioned,
    referencedBoard: boardMentioned || findings.length > 0,
    accurateReferences,
    accurate: accurateReferences > 0 && mismatches.length === 0,
  };
}

export interface KnowledgeCanvasBoardReferenceTelemetryEvent {
  revision: number;
  accurate: boolean;
  mismatches: number;
  accurateReferences: number;
  referencedBoard: boolean;
}

export interface KnowledgeCanvasBoardReferenceRevisionSummary {
  revision: number;
  turns: number;
  referencedTurns: number;
  accurateTurns: number;
  mismatchTurns: number;
  totalMismatches: number;
  /** 该 revision 是否至少 1 次准确指板（每 revision ≥1 次）。 */
  covered: boolean;
}

/** 纯函数：把逐回合遥测事件按 revision 聚合，用于检查「每 revision 至少 1 次准确指板」。 */
export function summarizeBoardReferenceTelemetry(
  events: readonly KnowledgeCanvasBoardReferenceTelemetryEvent[],
): KnowledgeCanvasBoardReferenceRevisionSummary[] {
  const byRevision = new Map<number, KnowledgeCanvasBoardReferenceRevisionSummary>();
  for (const event of events) {
    if (!Number.isFinite(event.revision)) continue;
    let row = byRevision.get(event.revision);
    if (!row) {
      row = { revision: event.revision, turns: 0, referencedTurns: 0, accurateTurns: 0, mismatchTurns: 0, totalMismatches: 0, covered: false };
      byRevision.set(event.revision, row);
    }
    row.turns += 1;
    if (event.referencedBoard) row.referencedTurns += 1;
    if (event.accurate) row.accurateTurns += 1;
    if (event.mismatches > 0) row.mismatchTurns += 1;
    row.totalMismatches += Math.max(0, Math.floor(event.mismatches));
  }
  return [...byRevision.values()]
    .map((row) => ({ ...row, covered: row.accurateTurns > 0 }))
    .sort((a, b) => a.revision - b.revision);
}


// ─────────────────────────────────────────────────────────────────────────────
// 非 axis 骨架的学员可读版（2026-12-21）
// 真机：case-grid 等非 axis 骨架原先被渲染为 760px 宽的纯文字 SVG，压进 440px
// 板栏后 13px 字只剩约 6–7px；并露出 case/hypothesis、misconception/refuted、
// patchSeq、层：skeleton 等内部枚举，学习者会以为“材料/板坏了”。这里改为
// 响应式 HTML 卡片：角色/状态转中文、要点与误解分组、关系与证据单列。
// 不绘制节点几何关系（仍不伪造几何），只呈现 typed spec 的确定性事实。
// ─────────────────────────────────────────────────────────────────────────────

const KC_LIST_STATUS_CN: Record<string, string> = { confirmed: '已确认', hypothesis: '假设', refuted: '已反驳' };
const KC_LIST_RELATION_CN: Record<string, string> = {
  is_a: '属于', differentia: '种差', contrasts_with: '对比', invalid_when: '失效条件', supports: '支持', refutes: '反驳',
};

function kcListStatusLabel(role: string, status: string): string {
  if (role === 'misconception') {
    if (status === 'hypothesis') return '待验证';
    return KC_MISCONCEPTION_STATUS_CN[status as KnowledgeCanvasMisconceptionStatus] ?? status;
  }
  return KC_LIST_STATUS_CN[status] ?? status;
}

function kcListBadgeClass(status: string): string {
  if (status === 'confirmed') return ' wf-kc__badge--ok';
  if (status === 'refuted' || status === 'hypothesis') return ' wf-kc__badge--warm';
  return '';
}

function renderKnowledgeCanvasListHtml(c: KnowledgeCanvasV1, axisLayout?: KnowledgeCanvasAxisLayout | null): string {
  const style = [
    '.wf-kc{display:flex;flex-direction:column;gap:14px;color:var(--wf-ink);font-size:13px;line-height:1.55}',
    '.wf-kc__sec{display:flex;flex-direction:column;gap:7px}',
    '.wf-kc__sec-title{margin:0;font-size:11.5px;font-weight:700;letter-spacing:.03em;color:var(--wf-muted)}',
    '.wf-kc__nodes{display:flex;flex-direction:column;gap:7px}',
    '.wf-kc__node{display:flex;align-items:flex-start;gap:8px;padding:9px 11px;border:1px solid var(--wf-border);border-radius:10px;background:var(--wf-surface)}',
    '.wf-kc__node--mis{border-color:var(--wf-warm);background:var(--wf-warm-soft)}',
    '.wf-kc__body{flex:1 1 auto;min-width:0}',
    '.wf-kc__label{display:block;font-size:13.5px;font-weight:600;overflow-wrap:anywhere}',
    '.wf-kc__badge{flex:none;padding:1px 7px;border-radius:999px;font-size:11px;font-weight:700;line-height:1.6;white-space:nowrap;background:var(--wf-accent-soft);color:var(--wf-accent)}',
    '.wf-kc__badge--warm{background:var(--wf-warm-soft);color:var(--wf-warm)}',
    '.wf-kc__badge--ok{background:var(--wf-accent-soft);color:var(--wf-accent)}',
    '.wf-kc__meta{margin:2px 0 0;font-size:11.5px;color:var(--wf-muted);overflow-wrap:anywhere}',
    '.wf-kc__edge{padding:2px 0;font-size:12.5px;overflow-wrap:anywhere}',
    '.wf-kc__rel{color:var(--wf-accent);font-weight:700}',
    '.wf-kc__evidence{padding:8px 10px;border-left:2px solid var(--wf-border);border-radius:0 8px 8px 0;background:var(--wf-surface);font-size:12.5px;overflow-wrap:anywhere}',
    '.wf-kc__evidence-claim{margin:0;font-size:11.5px;font-weight:600;line-height:1.5;color:var(--wf-accent);overflow-wrap:anywhere}',
    '.wf-kc__evidence-quote{margin:3px 0 0;font-size:12.5px;line-height:1.55;overflow-wrap:anywhere}',
    '.wf-kc__sec--axes{gap:10px}',
    '.wf-kc__axis{display:flex;flex-direction:column;gap:8px;padding:10px 11px;border:1px solid var(--wf-border);border-radius:10px;background:var(--wf-surface)}',
    '.wf-kc__axis-title{margin:0;font-size:11.5px;font-weight:700;letter-spacing:.03em;color:var(--wf-muted)}',
    '.wf-kc__axis-row{display:flex;align-items:flex-start;gap:8px}',
    '.wf-kc__axis-side{display:flex;flex-direction:column;gap:6px;flex:1 1 0;min-width:0}',
    '.wf-kc__axis-side--right{text-align:right;align-items:flex-end}',
    '.wf-kc__axis-end{font-size:13px;font-weight:700;overflow-wrap:anywhere}',
    '.wf-kc__axis-points{display:flex;flex-direction:column;gap:5px;align-items:flex-start}',
    '.wf-kc__axis-side--right .wf-kc__axis-points{align-items:flex-end}',
    '.wf-kc__axis-point{display:inline-flex;align-items:flex-start;gap:5px;font-size:12px;line-height:1.5;color:var(--wf-ink);text-align:left;overflow-wrap:anywhere;background:var(--wf-accent-soft);border-radius:8px;padding:4px 8px}',
    '.wf-kc__axis-side--right .wf-kc__axis-point{text-align:right}',
    '.wf-kc__axis-dot{flex:none;width:7px;height:7px;margin-top:5px;border-radius:50%;background:var(--wf-accent)}',
    '.wf-kc__axis-track{display:flex;align-items:center;justify-content:space-between;position:relative;flex:0 0 46px;height:20px}',
    '.wf-kc__axis-track::before{content:"";position:absolute;left:0;right:0;top:50%;border-top:2px solid var(--wf-border)}',
    '.wf-kc__axis-track i{position:relative;width:7px;height:7px;border-radius:50%;background:var(--wf-muted)}',
  ].join('');
  const parts: string[] = [];
  const labelOf = new Map(c.nodes.map((n) => [n.id, n.label]));
  const axisReady = c.skeleton.kind === 'axis-points' && !!axisLayout && axisLayout.axes.length > 0;
  const caseNodes = axisReady ? [] : c.nodes.filter((n) => n.role !== 'misconception');
  const misNodes = c.nodes.filter((n) => n.role === 'misconception');
  /* 2026-12-24 真课走查（阶段 3-2）：学员板书的「误解」区出现「误解 m-1」——那是 `misconceptions[].id`（内部记账 id），
     没有任何学员可读标签；同一条误解又已有带标签的 misconception 节点（「把自陈当动因」）。
     结构规则：学员面只渲染带 label 的节点；没有节点承载的误解记账项不进板书（facts / 教师侧诊断仍保留）。
     同理，节点上的 truthCardRef（如 kc-1a.c3）是内部事实卡 id，不在学员面显示；状态徽章已给出「已反驳/待验证」。 */
  const nodeCard = (n: KnowledgeCanvasNode): string => [
    '<div class="wf-kc__node' + (n.role === 'misconception' ? ' wf-kc__node--mis' : '') + '" data-node-id="' + kcXml(n.id) + '" data-role="' + kcXml(n.role) + '" data-status="' + kcXml(n.status) + '">',
    '<div class="wf-kc__body"><span class="wf-kc__label">' + kcXml(n.label) + '</span></div>',
    '<span class="wf-kc__badge' + kcListBadgeClass(n.status) + '">' + kcXml(kcListStatusLabel(n.role, n.status)) + '</span>',
    '</div>',
  ].join('');
  if (axisReady && axisLayout) {
    const pointSpan = (p: { nodeId: string; label: string; side: string; x: number; chip: string }): string =>
      '<span class="wf-kc__axis-point" data-node-id="' + kcXml(p.nodeId) + '" data-side="' + p.side + '" data-x="' + p.x + '" data-chip="' + kcXml(p.chip) + '"><span class="wf-kc__axis-dot" aria-hidden="true"></span>' + kcXml(p.label) + '</span>';
    const axisHtml = axisLayout.axes.map((axis, idx) => [
      '<section class="wf-kc__axis" data-axis-id="' + kcXml(axis.id) + '">',
      '<p class="wf-kc__axis-title">轴 ' + (idx + 1) + '</p>',
      '<div class="wf-kc__axis-row">',
      '<div class="wf-kc__axis-side"><span class="wf-kc__axis-end">' + kcXml(axis.left.label) + '</span><div class="wf-kc__axis-points">' + axis.points.filter((p) => p.side === 'left').map(pointSpan).join('') + '</div></div>',
      '<div class="wf-kc__axis-track" aria-hidden="true"><i></i><i></i></div>',
      '<div class="wf-kc__axis-side wf-kc__axis-side--right"><span class="wf-kc__axis-end">' + kcXml(axis.right.label) + '</span><div class="wf-kc__axis-points">' + axis.points.filter((p) => p.side === 'right').map(pointSpan).join('') + '</div></div>',
      '</div>',
      '</section>',
    ].join('')).join('');
    parts.push('<section class="wf-kc__sec wf-kc__sec--axes"><p class="wf-kc__sec-title">定位轴</p>' + axisHtml + '</section>');
  }
  if (caseNodes.length) {
    parts.push('<section class="wf-kc__sec"><p class="wf-kc__sec-title">要点</p><div class="wf-kc__nodes">' + caseNodes.map(nodeCard).join('') + '</div></section>');
  }
  if (misNodes.length) {
    parts.push('<section class="wf-kc__sec"><p class="wf-kc__sec-title">误解</p><div class="wf-kc__nodes">' + misNodes.map(nodeCard).join('') + '</div></section>');
  }
  if (c.edges.length) {
    const edgeHtml = c.edges.map((edge) => {
      const from = labelOf.get(edge.from) ?? edge.from;
      const to = labelOf.get(edge.to) ?? edge.to;
      const rel = KC_LIST_RELATION_CN[edge.relation] ?? edge.relation;
      return '<div class="wf-kc__edge" data-relation="' + kcXml(edge.relation) + '" data-from="' + kcXml(edge.from) + '" data-to="' + kcXml(edge.to) + '"><span>' + kcXml(from) + '</span> <span class="wf-kc__rel">—' + kcXml(rel) + '→</span> <span>' + kcXml(to) + '</span></div>';
    }).join('');
    parts.push('<section class="wf-kc__sec"><p class="wf-kc__sec-title">关系</p>' + edgeHtml + '</section>');
  }
  if (c.evidenceAnchors.length) {
    /* 2026-12-24 真课走查（阶段 3-2）：证据区每条后面挂着「· T6」回合号，并把 LLM 的第三人称证据摘要
       （「学生给出三条…」）加引号当学员原话展示；没有引文时还会回退显示内部 anchorId。
       结构规则：回合号是内部字段，不上学员面；只有消息锚定的原话（messageId + quoteSha 齐备，来自真实学员消息）
       才按引文呈现。lesson-evidence 锚点的 quote 是语义摘要，数据保留给教师侧诊断，不在学员板书当引文；
       无引文时不输出 quote 段。这不是对输出文本做关键词过滤，而是按锚点来源决定能不能当「原话」。 */
    const evHtml = c.evidenceAnchors.map((anchor, i) => {
      const claim = anchor.kcName ? '对应知识点「' + anchor.kcName + '」' : '未绑定知识点';
      const verbatim = anchor.messageId && anchor.quoteSha && anchor.quote ? kcClipText(anchor.quote, 80) : '';
      return '<div class="wf-kc__evidence" data-anchor-id="' + kcXml(anchor.anchorId) + '" data-kc-id="' + kcXml(anchor.kcId || '') + '"><p class="wf-kc__evidence-claim">证据 ' + (i + 1) + ' · ' + kcXml(claim) + '</p>' + (verbatim ? '<p class="wf-kc__evidence-quote">「' + kcXml(verbatim) + '」</p>' : '') + '</div>';
    }).join('');
    parts.push('<section class="wf-kc__sec"><p class="wf-kc__sec-title">证据</p>' + evHtml + '</section>');
  }
  if (!parts.length) parts.push('<p class="wf-kc__meta">本板暂无结构化要点。</p>');
  return [
    '<div class="wf-kc" data-schema="' + KNOWLEDGE_CANVAS_SCHEMA + '" data-patch-seq="' + c.patchSeq + '" role="group" aria-label="' + kcXml('知识画布：' + c.title) + '">',
    '<style>' + style + '</style>',
    ...parts,
    '</div>',
  ].join('');
}
