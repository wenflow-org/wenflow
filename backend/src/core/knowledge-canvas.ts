/**
 * knowledge-canvas/v1：白板 P3 的最小 typed spec 与确定性 facts 派生（board.md §1）。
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

export const KNOWLEDGE_CANVAS_ANCHOR_ROLES = ['support', 'boundary', 'counterexample', 'question'] as const;
export type KnowledgeCanvasAnchorRole = (typeof KNOWLEDGE_CANVAS_ANCHOR_ROLES)[number];
export const KNOWLEDGE_CANVAS_ANCHOR_STATUSES = ['view-only'] as const;
export type KnowledgeCanvasAnchorStatus = (typeof KNOWLEDGE_CANVAS_ANCHOR_STATUSES)[number];
export const KNOWLEDGE_CANVAS_MISCONCEPTION_STATUSES = ['suspected', 'confirmed', 'refuted'] as const;
export type KnowledgeCanvasMisconceptionStatus = (typeof KNOWLEDGE_CANVAS_MISCONCEPTION_STATUSES)[number];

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
}

export interface KnowledgeCanvasMisconception {
  id: string;
  truthCardRef?: string;
  status: KnowledgeCanvasMisconceptionStatus;
  evidenceIds: string[];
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
    },
  };
}

export function isKnowledgeCanvas(input: unknown): input is KnowledgeCanvasV1 {
  return validateKnowledgeCanvas(input).ok;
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
  const summary = `${c.title}：骨架 ${c.skeleton.kind}${c.skeleton.frozen ? '（已冻结）' : ''}；节点：${nodeText || '无'}；关系：${edgeText || '无'}；层：${layerKeys.join('、') || '无'}；证据锚点 ${c.evidenceAnchors.length} 个；patchSeq ${c.patchSeq}。`;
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
    interactive: false,
    summary,
  };
}
