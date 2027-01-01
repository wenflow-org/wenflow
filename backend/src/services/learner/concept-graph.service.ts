/**
 * ConceptGraphService —— 概念图（L2）的物化与查询单一入口
 *
 * 设计：doc/architecture/KC_CONCEPT_IDENTITY_AND_GRAPH_DESIGN.md §4
 *
 * 背景（实测 2026-09-22）：`kcGraph.edges` 一直只躺在 `learning_paths.aiPromptTemplate` 的
 * JSON blob 里，**零读侧消费者**；`concept_edges` 表建了但 0 行。本模块把图从 blob 搬进表，
 * 并提供 1-hop 邻域 / 上游闭包查询，供 L3 调控接入（`neighboringConcepts` / `prerequisiteGaps`）消费。
 *
 * **边的方向语义（实测标定，不是猜的）**：`edges[{from, to, relation:'prerequisite'}]` 表示
 * **`from` 是 `to` 的前置**（要先掌握 from 才能学 to）。用 5 条真实路径的 66 条边与
 * `conceptKcs[].kcs[].prerequisiteKCs`（每 KC 显式列出的前置）交叉验证：66 条一致、0 条反向。
 * 故：**上游（前置）查询 = 取 `to = X` 的边的 `from`**。
 *
 * 粒度：`part_of` 边把 KC 挂到 coreConcept 上（由 `conceptKcs` 嵌套结构**代码推导**，不新增 LLM 调用）。
 * 实测 `prerequisite` 边很稀疏（96 条边 / 5 条路径有内容），`part_of` 才是主要结构。
 *
 * 纪律：物化是 best-effort——失败只 warn，不阻断路径生成；幂等靠复合唯一键。
 */
import prisma from '../../config/database';
import { isKtGhostTrace } from '../memory/kt-ghost';
import { pickLatestMasterySignal, resolveMasteryScore } from './concept-mastery';
import { conceptRegistryService } from './concept-registry.service';
import { kcAnchorKey } from './kc-anchor';

export const RELATION_PREREQUISITE = 'prerequisite';
export const RELATION_PART_OF = 'part_of';
export const SCOPE_PATH = 'path';
/**
 * 用户级边（#92）：pathId=null 的跨路径投影——同一对概念在不同路径里各自成立时，
 * 聚合为一条用户级边，让「跨路径概念图」不再各自孤岛。此前只写 SCOPE_PATH，
 * `scope='user'` 全库零行，多路径用户的知识图谱在概念间完全不连通。
 */
export const SCOPE_USER = 'user';
export const SOURCE_KC_MAPPER = 'path-kc-mapping';
export const SOURCE_DERIVED = 'path-planning-derived';
/**
 * 概念级前置投影边（KC 级 prerequisite → 其所属 coreConcept 之间的 prerequisite）。
 *
 * 为什么需要：`kcGraph.edges` 的两端是 **KC 级**节点，而任务当前概念经 `resolveTaskConcept`
 * 解析出来是 **concept 级**节点——同一路径内两套粒度。结果概念级节点上没有 prerequisite 边，
 * `upstreamClosure` 恒为空（2026-09-23 实测 25/25 任务命中 0）。本投影把 KC 级前置折叠到概念级，
 * 让"要学 X 先掌握什么"在**概念级**也能走通。来源单列，便于与 path-kc-mapping 原始边区分统计。
 */
export const SOURCE_PREREQUISITE_PROJECTION = 'prerequisite-projection';

export type ConceptLevel = 'concept' | 'kc';
export type EdgeDirection = 'in' | 'out' | 'both';

/** 概念的直达练习锚点（去练习按钮的落点：该概念所属里程碑下首个未完成任务） */
export interface PracticeAnchor {
  conceptId: string;
  pathId: string;
  taskId: string;
  taskTitle: string;
  milestoneTitle: string;
  taskStatus: string;
}

/** kcAnnotation 的最小视图（容忍 prompt 演进） */
export interface KcGraphLike {
  nodes?: Array<{ kcId?: unknown; name?: unknown; taxonomy?: unknown }>;
  edges?: Array<{ from?: unknown; to?: unknown; relation?: unknown }>;
}
export interface KcAnnotationLike {
  kcGraph?: KcGraphLike | null;
  conceptKcs?: Array<{
    conceptId?: unknown;
    kcs?: Array<{ kcId?: unknown; name?: unknown; taxonomy?: unknown; prerequisiteKCs?: unknown[] }>;
  }>;
  taskKcLinks?: Array<{ taskKey?: unknown; linkedKCs?: unknown[] }>;
  [key: string]: unknown;
}
export interface CognitiveCoreLike {
  coreConcepts?: Array<{ id?: unknown; name?: unknown }>;
  [key: string]: unknown;
}

export interface EdgeRow {
  fromConceptId: string;
  toConceptId: string;
  relation: string;
  /** 该边所属路径（scope='path' 时有值）——图视图据此给出"按路径筛选"的候选 */
  pathId?: string | null;
}

/** 可注入依赖（测试用；默认实现走 prisma + conceptRegistry） */
export interface ConceptGraphDeps {
  resolveConcept(userId: string, text: unknown, options?: { level?: ConceptLevel; originPathId?: string | null }): Promise<{ conceptId: string } | null>;
  upsertEdge(data: {
    id: string; userId: string; fromConceptId: string; toConceptId: string;
    relation: string; scope: string; pathId: string | null; source: string;
  }): Promise<void>;
  listEdges(where: { userId: string; relations: string[]; scope?: string; pathId?: string | null }): Promise<EdgeRow[]>;
  findConcepts(ids: string[]): Promise<Array<{ id: string; canonicalLabel: string; level: string }>>;
  /** 图视图：该用户的全部概念（含分类与首次出现路径，后者供按路径收敛节点） */
  listConcepts(userId: string): Promise<Array<{
    id: string; canonicalLabel: string; level: string; taxonomy: string | null; originPathId: string | null;
  }>>;
  /** 图视图：按 canonical 聚合的掌握度（来自 memory_traces） */
  listTraceMastery(userId: string): Promise<Array<{
    conceptId: string; masteryScore: number; stability: string; extractionCount: number; lastSeenAt: string | null;
  }>>;
  /** 图视图：路径标题（供"按路径筛选"下拉）；status 供过滤已归档（已下线）路径，缺省视为存在且未归档 */
  listPathTitles(pathIds: string[]): Promise<Array<{ id: string; title: string | null; status?: string | null }>>;
  /**
   * 图视图：概念 → 可直达练习锚点（收尾批 C11「去练习」直达）。
   * join 键 = milestones.conceptId（canonical 概念 id，跨表列）；每概念取首个**未完成**任务。
   * 可选依赖：缺省时节点不带 practice（旧测试 fake 与调用方零改动）。
   */
  listPracticeAnchors?(conceptIds: string[]): Promise<PracticeAnchor[]>;
  /**
   * KC 稳定键预登记（#94 计划侧写入）：把 `kc:<pathId>:<kcId>` 挂到该 KC 的 canonical 身份上。
   * 痕迹侧（memory-trace.resolveConceptIdSafe）按同一锚键解析；计划生成时先登记，
   * 首条痕迹无论用什么措辞都能命中，不再依赖「首条痕迹恰好用标准名」的偶然。
   * 可选依赖：缺省不登记（旧测试 fake 零改动）。
   */
  registerKcAnchor?(data: { userId: string; pathId: string; kcId: string; conceptId: string }): Promise<void>;
  /**
   * 清掉该路径**此前物化**的边（#173-2）：按 `(userId, pathId)` 删 `scope='path'` 行，返回删除行数。
   * 不删 `scope='user'`（pathId=null）的行——那是跨路径共享聚合，不归属任何单条路径。
   * 可选依赖：缺省时不清边（旧测试 fake 零改动）；生产 defaultDeps 已实现。
   */
  deletePathEdges?(userId: string, pathId: string): Promise<number>;
  /**
   * 清掉该路径此前预登记的 `kc:<pathId>:*` 别名，防止重跑/重排后旧 kcId 残留。
   */
  deletePathAliases?(userId: string, pathId: string): Promise<number>;
}

const defaultDeps: ConceptGraphDeps = {
  resolveConcept: (userId, text, options) =>
    conceptRegistryService.resolveConcept(userId, text, {
      source: 'write_time',
      level: options?.level ?? 'kc',
      originPathId: options?.originPathId ?? null,
    }),
  registerKcAnchor: async ({ userId, pathId, kcId, conceptId }) => {
    await conceptRegistryService.registerAlias({
      userId, conceptId,
      aliasRaw: kcAnchorKey(kcId, pathId),
      source: 'write_time',
      confidence: 1,
    });
  },
  upsertEdge: async (data) => {
    // 用户级边（#92）：Prisma 复合唯一键含可空列 pathId，where 里不接受 null
    // （Argument `pathId` must not be null），所以走 findFirst + create/update。
    // 库里另有部分唯一索引（migration concept_edges_user_scope_unique）防重复；
    // 并发下 create 撞索引按已存在处理。
    if (data.pathId === null) {
      const existing = await prisma.concept_edges.findFirst({
        where: {
          userId: data.userId, fromConceptId: data.fromConceptId, toConceptId: data.toConceptId,
          relation: data.relation, scope: data.scope, pathId: null,
        },
        select: { id: true },
      });
      if (existing) {
        await prisma.concept_edges.update({ where: { id: existing.id }, data: { source: data.source } });
        return;
      }
      try {
        await prisma.concept_edges.create({ data });
      } catch (error) {
        // P2002：并发写入同一用户级边——目标状态已达成，不需重试
        if (!/P2002/.test(String((error as { code?: string })?.code || error))) throw error;
      }
      return;
    }
    await prisma.concept_edges.upsert({
      where: {
        userId_fromConceptId_toConceptId_relation_scope_pathId: {
          userId: data.userId, fromConceptId: data.fromConceptId, toConceptId: data.toConceptId,
          relation: data.relation, scope: data.scope, pathId: data.pathId,
        },
      },
      create: data,
      update: { source: data.source },
    });
  },
  // #173-2：本路径此前的物化边按 (userId, pathId) 整批清掉，再按当前标注重建。
  // 只删 scope='path'：user 级行（pathId=null）是跨路径聚合，不归属单条路径。
  deletePathEdges: async (userId, pathId) => {
    const deleted = await prisma.concept_edges.deleteMany({
      where: { userId, pathId, scope: SCOPE_PATH },
    });
    return deleted.count;
  },
  deletePathAliases: async (userId, pathId) => {
    const deleteMany = (prisma as unknown as {
      concept_aliases?: { deleteMany?: (args: unknown) => Promise<{ count: number }> };
    })?.concept_aliases?.deleteMany;
    if (typeof deleteMany !== 'function') return 0;
    const deleted = await deleteMany({
      where: { userId, aliasNorm: { startsWith: `kc:${pathId}:` } },
    });
    return deleted.count;
  },
  listEdges: async (where) => prisma.concept_edges.findMany({
    where: {
      userId: where.userId,
      relation: { in: where.relations },
      ...(where.scope ? { scope: where.scope } : {}),
      ...(where.pathId !== undefined ? { pathId: where.pathId } : {}),
    },
    select: { fromConceptId: true, toConceptId: true, relation: true, pathId: true },
  }),
  findConcepts: async (ids) => prisma.concepts.findMany({
    where: { id: { in: ids } },
    select: { id: true, canonicalLabel: true, level: true },
  }),
  listConcepts: async (userId) => prisma.concepts.findMany({
    where: { userId },
    select: { id: true, canonicalLabel: true, level: true, taxonomy: true, originPathId: true },
    take: 2000,
  }),
  listTraceMastery: async (userId) => {
    const rows = await prisma.memory_traces.findMany({
      where: { userId, conceptId: { not: null } },
      select: { conceptId: true, masteryScore: true, stability: true, extractionCount: true, lastSeenAt: true, source: true },
    });
    /* 同一 canonical 可能有多行（不同自由文本键）。2026-11-09 画像链路核查：原先取
       `masteryScore` 最大值，与画像的「最近一条有业务时间的证据说了算」（#59/#60/#195）语义冲突——
       一个概念曾经掌握、后来退化成 fragile，取最大值会永远显示高分，于是画像页和图谱页长期对不上。
       改为共用 services/learner/concept-mastery.ts 的唯一口径：业务时间（lastSeenAt）最新的一条。 */
    const byConcept = new Map<string, typeof rows>();
    for (const row of rows) {
      // 2026-11-09 运营字段真值核查：与 LearnerKnowledgeMemoryService（#59/#60）和 review-plan
      // 同口径排除「KT 幽灵痕」——applyKtEstimate 直写、从未真正提取过的痕迹承载的是**模型自报
      // 的掌握概率**，不是学习证据。此前只有概念图谱这条读路径漏了这道门，导致节点上的百分比
      // 可能是模型编的数，而同一概念在画像/复习队列里已被排除。
      if (isKtGhostTrace(row)) continue;
      const conceptId = row.conceptId!;
      const group = byConcept.get(conceptId);
      if (group) group.push(row);
      else byConcept.set(conceptId, [row]);
    }
    return [...byConcept.entries()].map(([conceptId, group]) => {
      const signals = group.map((row) => ({ masteryScore: row.masteryScore, seenAt: row.lastSeenAt }));
      const chosen = pickLatestMasterySignal(signals) ?? signals[0];
      const chosenRow = group[signals.indexOf(chosen)] ?? group[0];
      return {
        conceptId,
        masteryScore: resolveMasteryScore(signals),
        stability: chosenRow.stability,
        extractionCount: chosenRow.extractionCount,
        lastSeenAt: chosenRow.lastSeenAt ? chosenRow.lastSeenAt.toISOString() : null,
      };
    });
  },
  listPathTitles: async (pathIds) => pathIds.length === 0 ? [] : prisma.learning_paths.findMany({
    where: { id: { in: pathIds } },
    select: { id: true, title: true, status: true },
  }),
  // 去练习直达（收尾批 C11）：里程碑表自带 canonical conceptId 列，直接 join 首个未完成任务
  listPracticeAnchors: async (conceptIds) => {
    if (conceptIds.length === 0) return [];
    const milestones = await prisma.milestones.findMany({
      where: { conceptId: { in: conceptIds } },
      select: {
        conceptId: true, learningPathId: true, title: true, stageNumber: true, order: true,
        subtasks: { select: { id: true, title: true, status: true, order: true } },
      },
    });
    const rows: PracticeAnchor[] = [];
    for (const ms of milestones) {
      if (!ms.conceptId) continue;
      const next = (ms.subtasks || [])
        .filter((task) => task.status !== 'completed')
        .sort((a, b) => a.order - b.order)[0];
      if (next) {
        rows.push({
          conceptId: ms.conceptId,
          pathId: ms.learningPathId,
          taskId: next.id,
          taskTitle: next.title,
          milestoneTitle: ms.title,
          taskStatus: next.status,
        });
      }
    }
    return rows;
  },
};

const newId = (): string => `ced_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

export interface MaterializeResult {
  prerequisite: number;
  partOf: number;
  /** 概念级前置投影边（KC 级 prerequisite 折叠到所属 coreConcept 后新增的边） */
  prerequisiteConcept: number;
  /** 用户级（跨路径）前置边（#92）：pathId=null，多路径图谱连通性来源 */
  prerequisiteUser: number;
  /** 因两端无法解析出 canonical 身份而跳过的边数 */
  skipped: number;
}

export class ConceptGraphService {
  constructor(private readonly deps: ConceptGraphDeps = defaultDeps) {}

  /**
   * 把一条路径的 `kcAnnotation` 物化进 `concept_edges`（幂等，best-effort）。
   * - `prerequisite`：来自 `kcGraph.edges`，两端经 kcId→name→canonical 解析（**KC 级**）
   * - `part_of`：来自 `conceptKcs` 嵌套（父 = coreConcept，子 = 各 KC），代码推导
   * - `prerequisite`（概念级投影）：把上一条的两端各自折叠到所属 coreConcept，跳过自环；
   *   原因见 `SOURCE_PREREQUISITE_PROJECTION` 注释
   *
   * **重建语义（#173-2）**：写之前先按 `(userId, pathId)` 清掉本路径此前的 `scope='path'` 边，
   * 故物化结果恒等于「当前标注的图」，而不是与历次物化**叠加**。此前只 upsert：
   * replace-path / 重跑 path-kc-mapping 之后，旧 KC 的边按同一 pathId 残留成幽灵边
   * （上游闭包 / 邻域 / 图视图读侧会把它们算进来）。范围只到 path 级行——`scope='user'`
   * （pathId=null）的跨路径聚合边不属于任何单条路径，不清。
   * 注：`aiPromptTemplate.kcAnnotation` 的落库仍在生成事务之外（stage-enrichment 的 SQLite 写锁取舍），
   * 本方法只负责表侧的清+建。
   */
  async materializePathGraph(params: {
    userId: string;
    pathId: string;
    kcAnnotation: KcAnnotationLike | null | undefined;
    cognitiveCore?: CognitiveCoreLike | null;
  }): Promise<MaterializeResult> {
    const { userId, pathId, kcAnnotation, cognitiveCore } = params;
    const result: MaterializeResult = { prerequisite: 0, partOf: 0, prerequisiteConcept: 0, prerequisiteUser: 0, skipped: 0 };
    if (!userId || !pathId || !kcAnnotation) return result;

    // 清旧边（#173-2）：失败按本模块的 best-effort 纪律交给调用方（generation / replan 链均只 warn），
    // 不在这里吞错——半清半写比整轮失败更难排查。
    if (this.deps.deletePathEdges) {
      await this.deps.deletePathEdges(userId, pathId);
    }
    if (this.deps.deletePathAliases) {
      await this.deps.deletePathAliases(userId, pathId);
    }

    const conceptKcs = Array.isArray(kcAnnotation.conceptKcs) ? kcAnnotation.conceptKcs! : [];

    // 活跃 KC 闭包（2026-12-02）：当 taskKcLinks 非空时，只物化被任务引用或其上游前置闭包内的 KC，
    // 防止未关联任务的孤岛 KC 混入图谱造成“图谱多出路径没有的节点”。
    const taskKcLinks = Array.isArray((kcAnnotation as { taskKcLinks?: unknown[] }).taskKcLinks)
      ? ((kcAnnotation as { taskKcLinks?: Array<{ linkedKCs?: unknown[] }> }).taskKcLinks ?? [])
      : [];
    const linkedSeeds = new Set<string>();
    for (const link of taskKcLinks) {
      for (const id of Array.isArray(link?.linkedKCs) ? link.linkedKCs : []) {
        const s = str(id);
        if (s) linkedSeeds.add(s);
      }
    }
    let activeKcIds: Set<string> | null = null;
    if (linkedSeeds.size > 0) {
      const prereqMap = new Map<string, string[]>();
      for (const item of conceptKcs) {
        for (const kc of Array.isArray(item?.kcs) ? item.kcs! : []) {
          const id = str(kc?.kcId);
          if (!id) continue;
          const prereqs = Array.isArray((kc as { prerequisiteKCs?: unknown[] }).prerequisiteKCs)
            ? (kc as { prerequisiteKCs?: unknown[] }).prerequisiteKCs!.map(str).filter(Boolean)
            : [];
          prereqMap.set(id, prereqs);
        }
      }
      for (const edge of Array.isArray(kcAnnotation.kcGraph?.edges) ? kcAnnotation.kcGraph!.edges! : []) {
        const from = str(edge?.from);
        const to = str(edge?.to);
        if (from && to) {
          const list = prereqMap.get(to) ?? [];
          if (!list.includes(from)) list.push(from);
          prereqMap.set(to, list);
        }
      }
      activeKcIds = new Set<string>();
      const queue = [...linkedSeeds];
      while (queue.length > 0) {
        const cur = queue.pop()!;
        if (activeKcIds.has(cur)) continue;
        activeKcIds.add(cur);
        for (const pre of prereqMap.get(cur) ?? []) {
          if (!activeKcIds.has(pre)) queue.push(pre);
        }
      }
    }

    const nodes = Array.isArray(kcAnnotation.kcGraph?.nodes) ? kcAnnotation.kcGraph!.nodes! : [];
    const nameByKcId = new Map<string, string>();
    for (const node of nodes) {
      const kcId = str(node?.kcId);
      const name = str(node?.name);
      if (kcId && name) nameByKcId.set(kcId, name);
    }
    // 兜底：nodes 缺失时从 conceptKcs 的 KC 明细建同样的映射
    for (const item of conceptKcs) {
      for (const kc of Array.isArray(item?.kcs) ? item.kcs! : []) {
        const kcId = str(kc?.kcId);
        const name = str(kc?.name);
        if (kcId && name && !nameByKcId.has(kcId)) nameByKcId.set(kcId, name);
      }
    }

    // ── coreConcept：id → 名称，以及 kcId → 所属 coreConcept 名（供概念级投影）──
    const coreConcepts = Array.isArray(cognitiveCore?.coreConcepts) ? cognitiveCore!.coreConcepts! : [];
    const coreNameById = new Map<string, string>();
    for (const concept of coreConcepts) {
      const id = str(concept?.id);
      const name = str(concept?.name);
      if (id && name) coreNameById.set(id, name);
    }
    const parentNameByKcId = new Map<string, string>();
    for (const item of conceptKcs) {
      const parentName = coreNameById.get(str(item?.conceptId));
      if (!parentName) continue;
      for (const kc of Array.isArray(item?.kcs) ? item.kcs! : []) {
        const kcId = str(kc?.kcId);
        if (kcId && !parentNameByKcId.has(kcId)) parentNameByKcId.set(kcId, parentName);
      }
    }

    /** 同名同 level 只解析一次（兜底映射会让多个 kcId 指向同一 name） */
    const idCache = new Map<string, string | null>();
    const resolveCached = async (name: string, level: ConceptLevel): Promise<string | null> => {
      const key = `${level}:${name}`;
      if (!idCache.has(key)) {
        const resolved = await this.deps.resolveConcept(userId, name, { level, originPathId: pathId });
        idCache.set(key, resolved?.conceptId ?? null);
      }
      return idCache.get(key) ?? null;
    };

    // ── prerequisite 边（KC 级；from = 前置，to = 后继）+ 收集概念级投影对 ──
    const edges = Array.isArray(kcAnnotation.kcGraph?.edges) ? kcAnnotation.kcGraph!.edges! : [];
    const projectionPairs: Array<[string, string]> = [];
    for (const edge of edges) {
      const fromKcId = str(edge?.from);
      const toKcId = str(edge?.to);
      const fromName = nameByKcId.get(fromKcId);
      const toName = nameByKcId.get(toKcId);
      if (!fromName || !toName || fromName === toName) { result.skipped += 1; continue; }
      const [from, to] = await Promise.all([
        resolveCached(fromName, 'kc'),
        resolveCached(toName, 'kc'),
      ]);
      if (!from || !to) { result.skipped += 1; continue; }
      await this.deps.upsertEdge({
        id: newId(), userId,
        fromConceptId: from, toConceptId: to,
        relation: RELATION_PREREQUISITE, scope: SCOPE_PATH, pathId, source: SOURCE_KC_MAPPER,
      });
      result.prerequisite += 1;
      // #92 用户级投影：同一条 KC 级前置同时落一条 pathId=null 的用户级边，
      // 跨路径查询（多路径用户图谱）才连得起来。幂等键含 scope，不会与路径级行冲突。
      await this.deps.upsertEdge({
        id: newId(), userId,
        fromConceptId: from, toConceptId: to,
        relation: RELATION_PREREQUISITE, scope: SCOPE_USER, pathId: null, source: SOURCE_KC_MAPPER,
      });
      result.prerequisiteUser += 1;

      // 折叠到概念级：KC 级前置 → 其所属 coreConcept 之间的前置
      const parentFromName = parentNameByKcId.get(fromKcId);
      const parentToName = parentNameByKcId.get(toKcId);
      if (!parentFromName || !parentToName || parentFromName === parentToName) continue;
      const [parentFrom, parentTo] = await Promise.all([
        resolveCached(parentFromName, 'concept'),
        resolveCached(parentToName, 'concept'),
      ]);
      if (parentFrom && parentTo && parentFrom !== parentTo) projectionPairs.push([parentFrom, parentTo]);
    }

    // ── 概念级 prerequisite 投影边 ──
    // 互为反向的一对只保留字典序较小的一条：概念级若同时出现 A→B 与 B→A，
    // 上游闭包会把 A 既算成 B 的前置、又算成 B 的后继，是无意义的结构。
    const pairSet = new Set(projectionPairs.map(([a, b]) => `${a}|${b}`));
    const writtenPairs = new Set<string>();
    for (const [a, b] of projectionPairs) {
      const key = `${a}|${b}`;
      if (writtenPairs.has(key)) continue;
      if (pairSet.has(`${b}|${a}`) && key > `${b}|${a}`) continue;
      writtenPairs.add(key);
      await this.deps.upsertEdge({
        id: newId(), userId,
        fromConceptId: a, toConceptId: b,
        relation: RELATION_PREREQUISITE, scope: SCOPE_PATH, pathId, source: SOURCE_PREREQUISITE_PROJECTION,
      });
      result.prerequisiteConcept += 1;
    }

    // ── part_of 边（KC → 其所属 coreConcept），由嵌套结构代码推导 ──
    for (const item of conceptKcs) {
      const parentName = coreNameById.get(str(item?.conceptId));
      if (!parentName) continue;
      const parent = await resolveCached(parentName, 'concept');
      if (!parent) { result.skipped += 1; continue; }
      for (const kc of Array.isArray(item?.kcs) ? item.kcs! : []) {
        const kcId = str(kc?.kcId);
        if (activeKcIds && kcId && !activeKcIds.has(kcId)) continue;
        const childName = str(kc?.name);
        if (!childName) continue;
        const child = await resolveCached(childName, 'kc');
        if (!child) { result.skipped += 1; continue; }
        // #94：计划侧先登记 kcId 稳定键，痕迹侧按同一锚键解析（best-effort，不影响边物化）
        if (kcId && this.deps.registerKcAnchor) {
          try {
            await this.deps.registerKcAnchor({ userId, pathId, kcId, conceptId: child });
          } catch {
            // 锚登记失败只影响“首次痕迹的措辞依赖”，不阻断图物化
          }
        }
        await this.deps.upsertEdge({
          id: newId(), userId,
          fromConceptId: child, toConceptId: parent,
          relation: RELATION_PART_OF, scope: SCOPE_PATH, pathId, source: SOURCE_DERIVED,
        });
        result.partOf += 1;
      }
    }

    return result;
  }

  /**
   * 1-hop 邻域。`direction`：`in` = 前置（取 `to = X` 的边的 `from`）、`out` = 后继、`both`。
   */
  async neighbors(
    userId: string,
    conceptId: string,
    options: { relations?: string[]; direction?: EdgeDirection; limit?: number; pathId?: string | null } = {},
  ): Promise<Array<{ conceptId: string; label: string | null; relation: string; direction: 'in' | 'out' }>> {
    const relations = options.relations ?? [RELATION_PREREQUISITE, RELATION_PART_OF];
    const direction = options.direction ?? 'both';
    const edges = await this.deps.listEdges({ userId, relations, pathId: options.pathId ?? undefined });
    const found: Array<{ conceptId: string; relation: string; direction: 'in' | 'out' }> = [];
    for (const edge of edges) {
      if (direction !== 'out' && edge.toConceptId === conceptId) {
        found.push({ conceptId: edge.fromConceptId, relation: edge.relation, direction: 'in' });
      }
      if (direction !== 'in' && edge.fromConceptId === conceptId) {
        found.push({ conceptId: edge.toConceptId, relation: edge.relation, direction: 'out' });
      }
    }
    const seen = new Set<string>();
    const unique = found.filter((item) => {
      if (item.conceptId === conceptId || seen.has(item.conceptId)) return false;
      seen.add(item.conceptId);
      return true;
    });
    // 前置优先：`limit` 截断必须落在**确定**的顺序上，否则同样的图会因 DB 行序不同
    // 返回不同邻居（改造前就是这个问题——返回的其实全是 part_of 子节点）。
    const relationPriority: Record<string, number> = { [RELATION_PREREQUISITE]: 0, [RELATION_PART_OF]: 1 };
    unique.sort((a, b) => (relationPriority[a.relation] ?? 9) - (relationPriority[b.relation] ?? 9));
    const limited = options.limit && options.limit > 0 ? unique.slice(0, options.limit) : unique;
    const concepts = await this.deps.findConcepts(limited.map((item) => item.conceptId));
    const labelById = new Map(concepts.map((c) => [c.id, c.canonicalLabel]));
    return limited.map((item) => ({ ...item, label: labelById.get(item.conceptId) ?? null }));
  }

  /**
   * 沿 `prerequisite` 向上游闭包（"要学 X，先得掌握什么"）。BFS，按 depth 去重取最小深度。
   * 返回值带 `label`（canonical 标签），便于调用方直接展示缺口名。
   */
  async upstreamClosure(
    userId: string,
    conceptId: string,
    options: { maxDepth?: number; pathId?: string | null } = {},
  ): Promise<Array<{ conceptId: string; depth: number; label: string | null }>> {
    const maxDepth = options.maxDepth ?? 2;
    if (maxDepth <= 0) return [];
    const edges = await this.deps.listEdges({
      userId, relations: [RELATION_PREREQUISITE], pathId: options.pathId ?? undefined,
    });
    const incoming = new Map<string, string[]>();
    for (const edge of edges) {
      if (!incoming.has(edge.toConceptId)) incoming.set(edge.toConceptId, []);
      incoming.get(edge.toConceptId)!.push(edge.fromConceptId);
    }
    const depthOf = new Map<string, number>();
    let frontier = [conceptId];
    for (let depth = 1; depth <= maxDepth && frontier.length > 0; depth += 1) {
      const next: string[] = [];
      for (const node of frontier) {
        for (const parent of incoming.get(node) ?? []) {
          if (parent === conceptId || depthOf.has(parent)) continue;
          depthOf.set(parent, depth);
          next.push(parent);
        }
      }
      frontier = next;
    }
    const ids = [...depthOf.keys()];
    if (ids.length === 0) return [];
    const concepts = await this.deps.findConcepts(ids);
    const labelById = new Map(concepts.map((c) => [c.id, c.canonicalLabel]));
    return ids.map((id) => ({ conceptId: id, depth: depthOf.get(id)!, label: labelById.get(id) ?? null }));
  }

  /** 单条路径的边（供只读校验/前端） */
  async listPathEdges(userId: string, pathId: string): Promise<EdgeRow[]> {
    return this.deps.listEdges({ userId, relations: [RELATION_PREREQUISITE, RELATION_PART_OF], pathId });
  }

  /**
   * 图视图（前端画布用）：节点 = 概念（带掌握度/稳定性），边 = 概念关系。
   * 只读聚合，不新增实体。
   *
   * `pathId` 传值时**节点与边都收敛到该路径**（用户侧只看自己当前路径）：
   * 节点 = 该路径边的两端 ∪ 首次出现于该路径的概念（`concepts.originPathId`）；
   * 不传 = 该用户的全局图（admin 诊断用）。
   */
  async buildGraphView(
    userId: string,
    options: { pathId?: string | null; maxNodes?: number } = {},
  ): Promise<ConceptGraphView> {
    const maxNodes = options.maxNodes ?? 200;
    // 边一次性取**全量**（不带 pathId）：既用于路径筛选（在代码里过滤，语义等价），
    // 也用于给出"按路径筛选"的完整候选——若按 pathId 过滤再取候选，下拉会只剩当前那一条。
    const [allConcepts, allEdges, masteryRows] = await Promise.all([
      this.deps.listConcepts(userId),
      this.deps.listEdges({ userId, relations: [RELATION_PREREQUISITE, RELATION_PART_OF] }),
      this.deps.listTraceMastery(userId),
    ]);
    /* 路径候选与归档过滤（2027-01-01 C 端体验审查 HOME-01/02）：
       - 下拉候选只列仍存在且**未归档**的路径（归档=已下线，学习端列表已不返回）；
       - 「全部路径」聚合图同样排除归档路径的边与仅属于归档路径的概念，
         否则下拉说 6 条路径、画布却混入 7 条归档路径的节点/关系与「建议先看」。
       - 未传 pathId 的内部调用（管理端诊断等）按 pathId 直读时保持原样，不在这里拦。 */
    const graphPathIds = new Set<string>();
    for (const edge of allEdges) if (edge.pathId) graphPathIds.add(edge.pathId);
    for (const concept of allConcepts) if (concept.originPathId) graphPathIds.add(concept.originPathId);
    const pathTitles = await this.deps.listPathTitles([...graphPathIds]);
    const titleById = new Map(pathTitles.map((item) => [item.id, item.title]));
    const archivedPathIds = new Set(pathTitles.filter((item) => item.status === 'archived').map((item) => item.id));
    const activePathIds = new Set([...graphPathIds].filter((id) => titleById.has(id) && !archivedPathIds.has(id)));
    /* 2027-01-01 HOME-01/02 数据核查：概念/用户级边里还残留大量指向**已删除**路径（learning_paths
       查无此 id，历史清理未删干净）的孤儿。它们在聚合图里同样不该出现：既不属任何在学路径，
       也选不进下拉（旧实现只是不在下拉列，却仍把节点/边画进画布）。路径级边以「路径仍存在且未归档」判定。 */
    const isVisiblePath = (id: string | null | undefined): boolean => !!id && titleById.has(id) && !archivedPathIds.has(id);
    const isOrphanPath = (id: string | null | undefined): boolean => !!id && !titleById.has(id);

    let filteredEdges: EdgeRow[];
    if (options.pathId) {
      filteredEdges = allEdges.filter((edge) => edge.pathId === options.pathId);
    } else {
      /* 用户级边（pathId=null）是跨路径投影：同一关系若只在归档/已删除路径下有路径级边，聚合视图里一并剔除；
         没有路径级边可对照的（历史 replan 清边后残留）无法归因，保守保留。 */
      const pathIdsByKey = new Map<string, Set<string>>();
      for (const edge of allEdges) {
        if (edge.pathId === null) continue;
        const key = `${edge.fromConceptId}|${edge.toConceptId}|${edge.relation}`;
        const list = pathIdsByKey.get(key) ?? new Set<string>();
        list.add(edge.pathId);
        pathIdsByKey.set(key, list);
      }
      filteredEdges = allEdges.filter((edge) => {
        if (edge.pathId !== null) return isVisiblePath(edge.pathId);
        const owners = pathIdsByKey.get(`${edge.fromConceptId}|${edge.toConceptId}|${edge.relation}`);
        if (!owners || owners.size === 0) return true;
        return [...owners].some((id) => isVisiblePath(id));
      });
    }
    // #92：用户级边（pathId=null）是跨路径投影，可能与路径级边同 (from,to,relation)。
    // 同一对概念只保留一条，优先路径级（带 pathId，可筛选、可挂「去练习」锚点）；
    // 只在没有路径级边时才用用户级边，避免图谱里出现重影边、边数虚高。
    const edgeByKey = new Map<string, (typeof filteredEdges)[number]>();
    for (const edge of filteredEdges) {
      const key = `${edge.fromConceptId}|${edge.toConceptId}|${edge.relation}`;
      const existing = edgeByKey.get(key);
      if (!existing || (existing.pathId === null && edge.pathId !== null)) edgeByKey.set(key, edge);
    }
    const edges = [...edgeByKey.values()];
    const edgeEndpointIds = new Set<string>();
    for (const edge of edges) {
      edgeEndpointIds.add(edge.fromConceptId);
      edgeEndpointIds.add(edge.toConceptId);
    }

    // 路径收敛：有 pathId 且存在有效边时，严格只保留当前路径有效边的端点（避免重跑残留节点）；
    // 仅当该路径完全无边时回退到 originPathId。
    // 聚合视图：仅属于归档路径、且没有被任何在学路径的边引用的概念一并剔除。
    let concepts = allConcepts;
    if (options.pathId) {
      const inPath = new Set<string>();
      for (const edge of edges) {
        inPath.add(edge.fromConceptId);
        inPath.add(edge.toConceptId);
      }
      concepts = inPath.size > 0
        ? allConcepts.filter((c) => inPath.has(c.id))
        : allConcepts.filter((c) => c.originPathId === options.pathId);
    } else if (archivedPathIds.size > 0 || pathTitles.length < graphPathIds.size) {
      // 归档/已删除路径只通过「边归属」与「概念首次出现路径」两种关系进入聚合图：
      // 被在学路径的边引用 → 保留；首次出现于归档或已删除路径、且没有被任何可见路径的边引用 → 隐藏。
      // 没有任何边可归因的孤立概念沿用旧行为（origin 缺失/路径可见时保留）。
      const allEdgeEndpointIds = new Set<string>();
      const nonArchivedEdgeEndpointIds = new Set<string>();
      for (const edge of allEdges) {
        allEdgeEndpointIds.add(edge.fromConceptId);
        allEdgeEndpointIds.add(edge.toConceptId);
        // 只认路径级边：user 级跨路径投影不能替归档路径「保送」概念回聚合图
        if (edge.pathId !== null && isVisiblePath(edge.pathId)) {
          nonArchivedEdgeEndpointIds.add(edge.fromConceptId);
          nonArchivedEdgeEndpointIds.add(edge.toConceptId);
        }
      }
      concepts = allConcepts.filter((c) => {
        if (edgeEndpointIds.has(c.id)) return true;
        if (isOrphanPath(c.originPathId) || (c.originPathId !== null && archivedPathIds.has(c.originPathId))) return false;
        if (allEdgeEndpointIds.has(c.id) && !nonArchivedEdgeEndpointIds.has(c.id)) return false;
        return true;
      });
    }

    const masteryByConcept = new Map(masteryRows.map((row) => [row.conceptId, row]));
    const usedIds = new Set<string>();
    for (const edge of edges) {
      usedIds.add(edge.fromConceptId);
      usedIds.add(edge.toConceptId);
    }
    // 有掌握度证据的概念必须保送：它们通常只有 2–3 个，但若按「未掌握优先」排序，
    // 会被 200 上限挤出图外——学习状态页的分布条就会显示「已掌握 0」，与复习清单打架。
    // 顺序：有掌握度证据 → 有边 → 掌握度低者优先（诊断用途），最后截断到 maxNodes。
    const ranked = concepts
      .slice()
      .sort((a, b) => {
        const aMastery = masteryByConcept.has(a.id) ? 0 : 1;
        const bMastery = masteryByConcept.has(b.id) ? 0 : 1;
        if (aMastery !== bMastery) return aMastery - bMastery;
        const aHas = usedIds.has(a.id) ? 0 : 1;
        const bHas = usedIds.has(b.id) ? 0 : 1;
        if (aHas !== bHas) return aHas - bHas;
        const am = masteryByConcept.get(a.id)?.masteryScore ?? 0;
        const bm = masteryByConcept.get(b.id)?.masteryScore ?? 0;
        return am - bm;
      })
      .slice(0, maxNodes);
    const nodeIds = new Set(ranked.map((c) => c.id));
    const keptEdges = edges.filter((edge) => nodeIds.has(edge.fromConceptId) && nodeIds.has(edge.toConceptId));

    /* 路径候选（2026-11-04 只留仍存在的；2027-01-01 HOME-02 再排除已归档/已下线）：
       边/概念可能残留指向已删除或归档路径的 pathId——选进筛选后要么 404 不可用，要么只读旧图，
       都不该出现在下拉里；聚合视图的成分过滤见方法前段。用**全量**边，不受 pathId 筛选影响，
       按某条路径筛选后候选仍完整（否则用户切过去就回不来）。 */
    const paths = [...activePathIds]
      .map((id) => ({ id, title: titleById.get(id) ?? null }))
      .sort((a, b) => String(a.title ?? a.id).localeCompare(String(b.title ?? b.id)));

    // 去练习直达（收尾批 C11）：节点带首个未完成任务锚点；同概念跨路径时优先其首次出现路径。
    // 2027-01-01：锚点只取当前可见路径集合（聚合=未归档路径；筛选=当前路径），
    // 否则「去练习」可能把人带进已下线路径的任务（开课会被拒）。
    const practiceByConcept = new Map<string, PracticeAnchor>();
    if (this.deps.listPracticeAnchors) {
      const visiblePathIds = options.pathId ? new Set([options.pathId]) : activePathIds;
      const anchors = (await this.deps.listPracticeAnchors(ranked.map((concept) => concept.id)))
        .filter((anchor) => visiblePathIds.has(anchor.pathId));
      const grouped = new Map<string, PracticeAnchor[]>();
      for (const anchor of anchors) {
        const list = grouped.get(anchor.conceptId) ?? [];
        list.push(anchor);
        grouped.set(anchor.conceptId, list);
      }
      for (const concept of ranked) {
        const candidates = grouped.get(concept.id) ?? [];
        const pick = candidates.find((row) => row.pathId === concept.originPathId) ?? candidates[0];
        if (pick) practiceByConcept.set(concept.id, pick);
      }
    }

    return {
      nodes: ranked.map((concept) => {
        const mastery = masteryByConcept.get(concept.id);
        const practice = practiceByConcept.get(concept.id) ?? null;
        return {
          id: concept.id,
          label: concept.canonicalLabel,
          level: concept.level,
          taxonomy: concept.taxonomy ?? null,
          masteryScore: mastery?.masteryScore ?? null,
          stability: mastery?.stability ?? null,
          extractionCount: mastery?.extractionCount ?? 0,
          lastSeenAt: mastery?.lastSeenAt ?? null,
          practice: practice
            ? {
                taskId: practice.taskId,
                pathId: practice.pathId,
                taskTitle: practice.taskTitle,
                milestoneTitle: practice.milestoneTitle,
                taskStatus: practice.taskStatus,
              }
            : null,
        };
      }),
      // 只保留两端都在节点集里的边（截断后不产生悬空边）
      edges: keptEdges,
      meta: {
        nodeCount: ranked.length,
        edgeCount: keptEdges.length,
        totalConcepts: concepts.length,
        totalEdges: edges.length,
        truncated: concepts.length > ranked.length,
        paths,
      },
    };
  }
}

export interface ConceptGraphView {
  nodes: Array<{
    id: string;
    label: string;
    level: string;
    taxonomy: string | null;
    masteryScore: number | null;
    stability: string | null;
    extractionCount: number;
    lastSeenAt: string | null;
    /** 去练习直达锚点（首个未完成任务；无未完成任务/里程碑未挂概念 = null） */
    practice: {
      taskId: string;
      pathId: string;
      taskTitle: string;
      milestoneTitle: string;
      taskStatus: string;
    } | null;
  }>;
  edges: Array<{ fromConceptId: string; toConceptId: string; relation: string }>;
  meta: {
    nodeCount: number;
    edgeCount: number;
    totalConcepts: number;
    totalEdges: number;
    truncated: boolean;
    /** 该学习者图里涉及到的路径（供前端"按路径筛选"下拉） */
    paths: Array<{ id: string; title: string | null }>;
  };
}

export const conceptGraphService = new ConceptGraphService();
export default conceptGraphService;
