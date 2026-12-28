/**
 * 资料包 → **提示词友好投影**（单一实现，供 path / stage / teaching 三处复用）。
 *
 * 为什么需要投影：pack 里 tldr/sections/keyPoints 是全量（单份可能上万字），
 * 直接塞进提示词会挤爆上下文。这里只保留**可核对**的最小集合：
 * 资料名 + 来源 + 章节（id/title）+ 带逐字引文的要点。
 *
 * 三处消费方（同源，避免各自实现一份导致口径漂移）：
 *   - `skills/path-planning`（路径骨架长在资料上）
 *   - `services/learning/generation/stage-enrichment`（任务长在资料章节上）
 *   - `services/ai-teaching/TeachingContextBuilder`（课堂上引用资料原文）
 */

export interface PromptMaterialLimits {
  /** 最多带几份资料。 */
  maxMaterials: number;
  /** 每份最多几个章节。 */
  maxSections: number;
  /** 每份最多几条要点。 */
  maxKeyPoints: number;
  /** tldr 截断长度。 */
  maxTldrChars: number;
}

/** 路径层（骨架）：资料是主线，给得最全（2026-09-24 对齐包上限——「全面学习」场景 path 必须看到完整目录）。 */
export const PATH_MATERIAL_LIMITS: PromptMaterialLimits = {
  maxMaterials: 3,
  maxSections: 24,
  maxKeyPoints: 12,
  maxTldrChars: 600,
};

/** 任务层（path-task-design）：任务要落到章节/条目上。 */
export const STAGE_MATERIAL_LIMITS: PromptMaterialLimits = {
  maxMaterials: 3,
  maxSections: 8,
  maxKeyPoints: 6,
  maxTldrChars: 400,
};

/**
 * 阶段位置窗口（2026-10-17）：任务层只带 8 个章节，此前**永远取前 8 个**——24 章节的包里
 * 后 2/3 对 path-task-design 完全不可见，路径引用因而恒落在原文前部（20 goal A/B 实证：
 * 后半引用 9%，且 s-9 之后从未出现）。
 *
 * 修法：按阶段在路径中的位次，把章节/要点切成**连续窗口**（首阶段取头、末阶段取尾），
 * 让整条路径的引用有机会覆盖全文，同时单阶段载荷不变。
 */
export interface MaterialProjectionWindow {
  /** 当前阶段序号（1-based）。 */
  stageNumber: number;
  /** 全路径阶段总数。 */
  stageCount: number;
}

/**
 * 计算 `[start, end)` 切片：`take` 为单阶段最多可见条数。
 * 阶段数 ≤1、条数不足窗口、或序号越界时退化为从头取（与改造前一致）。
 */
export function resolveMaterialWindowRange(
  total: number,
  take: number,
  stageNumber?: number | null,
  stageCount?: number | null
): [number, number] {
  const safeTotal = Math.max(0, Math.floor(Number(total) || 0));
  const size = Math.max(0, Math.min(safeTotal, Math.floor(Number(take) || 0)));
  if (size <= 0 || size >= safeTotal) return [0, safeTotal];
  const count = Math.max(1, Math.floor(Number(stageCount) || 1));
  if (count <= 1) return [0, size];
  const index = Math.min(count, Math.max(1, Math.floor(Number(stageNumber) || 1)));
  const maxStart = safeTotal - size;
  const start = Math.round(((index - 1) * maxStart) / (count - 1));
  return [start, start + size];
}

/**
 * 覆盖约束的语义重排（#119 优化项 3，2026-10-19）。
 *
 * 放开位置窗口的**成员约束**（候选不再限于连续 8 节），但保留位置窗口的**覆盖分布**：
 * 以位置窗口在各三分位（按 `index/(total-1)` 与 1/3、2/3 分界，与语义对齐探针同口径）
 * 上的条数为配额，并保证每个非空三分位 ≥1 节；配额内按语义名次取最优（rerank 填槽）。
 * 目的（issue #119 验收）：引用语义分位向窗口内上限靠拢，同时「后半覆盖」不低于窗口方案；
 * 明确不做「纯语义 top-k 替代位置窗口」。
 */
function tertileOfIndex(index: number, total: number): 0 | 1 | 2 {
  if (total <= 1) return 0;
  const position = index / (total - 1);
  if (position < 1 / 3) return 0;
  if (position < 2 / 3) return 1;
  return 2;
}

/**
 * 三分位配额：**严格等于位置窗口在各三分位上的条数**（2026-10-19 修订：首版加过
 * 「每个非空三分位 ≥1」的地板，实测反而把末阶段尾部配额从 8 削到 6、给早期阶段塞了
 * 用不上的尾部，后半覆盖 -2.8pp/-7.7pp；展示分布与窗口逐位一致才是「不低于窗口方案」的保证）。
 * 条数不足 take 时取条数上限。
 */
export function resolveTertileQuota(total: number, take: number, anchor: [number, number]): [number, number, number] {
  const safeTotal = Math.max(0, Math.floor(Number(total) || 0));
  const size = Math.max(0, Math.min(safeTotal, Math.floor(Number(take) || 0)));
  const quota: [number, number, number] = [0, 0, 0];
  if (size <= 0) return quota;
  const start = Math.max(0, Math.min(safeTotal, Math.floor(Number(anchor?.[0]) || 0)));
  const end = Math.max(start, Math.min(safeTotal, Math.floor(Number(anchor?.[1]) || 0)));
  for (let index = start; index < end; index += 1) quota[tertileOfIndex(index, safeTotal)] += 1;
  // 兜底：锚区间比 take 宽（调用方传了非窗口锚）时从配额最大者削减，保证总量 = take。
  let sum = quota[0] + quota[1] + quota[2];
  while (sum > size) {
    let pick: 0 | 1 | 2 = 0;
    for (const tertile of [1, 2] as const) {
      if (quota[tertile] >= quota[pick]) pick = tertile;
    }
    quota[pick] -= 1;
    sum -= 1;
  }
  return quota;
}

/**
 * 按「三分位配额 + 语义名次」选节：每个三分位先取配额条语义最优的，
 * 不足时按全局名次兜底补足；输出按语义名次升序（与优化项 2 同口径——模型偏爱先出现的资料），
 * 未命中名次的章节保持原位次排在后面。
 */
export function selectSectionsWithCoverageQuota<T extends { id: string | null }>(
  sections: T[],
  take: number,
  anchor: [number, number],
  rankById?: ReadonlyMap<string, number> | null
): T[] {
  const total = sections.length;
  const size = Math.max(0, Math.min(total, Math.floor(Number(take) || 0)));
  if (size <= 0) return [];
  if (size >= total) return [...sections];
  const quota = resolveTertileQuota(total, size, anchor);
  const ranked = sections.map((section, index) => {
    const rank = section.id && rankById ? rankById.get(section.id) : undefined;
    return { section, index, rank: typeof rank === 'number' ? rank : Number.POSITIVE_INFINITY };
  });
  const picked: typeof ranked = [];
  const used = new Set<number>();
  for (const tertile of [0, 1, 2] as const) {
    if (!quota[tertile]) continue;
    const pool = ranked
      .filter((entry) => !used.has(entry.index) && tertileOfIndex(entry.index, total) === tertile)
      .sort((left, right) => (left.rank - right.rank) || (left.index - right.index));
    for (const entry of pool.slice(0, quota[tertile])) {
      picked.push(entry);
      used.add(entry.index);
    }
  }
  if (picked.length < size) {
    const rest = ranked
      .filter((entry) => !used.has(entry.index))
      .sort((left, right) => (left.rank - right.rank) || (left.index - right.index));
    for (const entry of rest.slice(0, size - picked.length)) {
      picked.push(entry);
      used.add(entry.index);
    }
  }
  return picked
    .sort((left, right) => (left.rank - right.rank) || (left.index - right.index))
    .map((entry) => entry.section);
}

/** 课堂层（teaching-turn）：够引用原文即可，越小越好（每轮都进上下文）。 */
export const TEACHING_MATERIAL_LIMITS: PromptMaterialLimits = {
  maxMaterials: 2,
  maxSections: 6,
  maxKeyPoints: 4,
  maxTldrChars: 300,
};

/**
 * 开放专题包档位（2026-12-07）：专题包可挂 12 份资料，三处投影同步放宽份数、
 * **同时收紧单份载荷**，把总字符预算压在可接受区间（path ≈ 18k / stage ≈ 12k / teaching ≈ 10k）。
 *
 * 为什么必须同时放宽份数：若只在 path 放 12 而 stage/teaching 仍 3，
 * 后 9 份资料永远不会被任务与课堂引用，验收门 G2（引用覆盖 ≥60%）必然失败。
 * 为什么收紧单份：12 × 原 path 档（24 节 + 12 要点）≈ 45k 字符，会挤占路径提示词预算。
 *
 * 无专题包的请求**不走**这三档，仍用上面的 3 份档位——存量行为零变化。
 *
 * 注意：经 stage-materials-resolver 组装专题阶段资料时，其 TOPIC_STAGE_TOTAL_CAP=10 会先把融合结果截到 10 份，
 * 再交给本投影；因此该路径的实际阶段上限是 10，本文件的 12 份档位只有不经该 resolver 的调用方才可能用满。
 */
export const TOPIC_PATH_MATERIAL_LIMITS: PromptMaterialLimits = {
  maxMaterials: 12,
  maxSections: 10,
  maxKeyPoints: 5,
  maxTldrChars: 300,
};

export const TOPIC_STAGE_MATERIAL_LIMITS: PromptMaterialLimits = {
  maxMaterials: 12,
  maxSections: 5,
  maxKeyPoints: 3,
  maxTldrChars: 200,
};

export const TOPIC_TEACHING_MATERIAL_LIMITS: PromptMaterialLimits = {
  maxMaterials: 12,
  maxSections: 4,
  maxKeyPoints: 3,
  maxTldrChars: 200,
};

export type MaterialScope = 'default' | 'topic';

/** 按有无专题包选档：无专题恒等于既有常量（逐字段相等，存量零变化）。 */
export function limitsForMaterialScope(
  layer: 'path' | 'stage' | 'teaching',
  scope: MaterialScope = 'default'
): PromptMaterialLimits {
  if (scope !== 'topic') {
    return layer === 'path'
      ? PATH_MATERIAL_LIMITS
      : layer === 'stage'
        ? STAGE_MATERIAL_LIMITS
        : TEACHING_MATERIAL_LIMITS;
  }
  return layer === 'path'
    ? TOPIC_PATH_MATERIAL_LIMITS
    : layer === 'stage'
      ? TOPIC_STAGE_MATERIAL_LIMITS
      : TOPIC_TEACHING_MATERIAL_LIMITS;
}

/** 资料包的份数上限（打包与挂载净化共用）：专题包 12 份，其余 3 份。 */
export const MAX_TOPIC_PACK_MATERIALS = 12;

/** 专题包在文件系统资料库中的归属键（与 topic-pack.contract.topicOwnerKey 同公式，零跨域依赖）。 */
export function topicMaterialOwnerKey(packId: string): string {
  const safe = String(packId || '').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 56);
  return `topic-${safe || 'unknown'}`;
}

/** 从 normalizedInput / 路径模板中提取专题包 ID（无专题包返回 null）。 */
export function extractTopicPackId(container: unknown): string | null {
  if (!container || typeof container !== 'object') return null;
  const record = container as {
    topicPackId?: unknown;
    topicScope?: { id?: unknown } | null;
    resources?: { topicPackId?: unknown };
    normalizedInput?: {
      topicPackId?: unknown;
      topicScope?: { id?: unknown } | null;
      resources?: { topicPackId?: unknown };
    };
    sceneFraming?: {
      normalizedInput?: {
        topicPackId?: unknown;
        topicScope?: { id?: unknown } | null;
        resources?: { topicPackId?: unknown };
      };
    };
  };
  const candidates = [
    record.topicPackId,
    record.resources?.topicPackId,
    record.topicScope?.id,
    record.normalizedInput?.topicPackId,
    record.normalizedInput?.resources?.topicPackId,
    record.normalizedInput?.topicScope?.id,
    record.sceneFraming?.normalizedInput?.topicPackId,
    record.sceneFraming?.normalizedInput?.resources?.topicPackId,
    record.sceneFraming?.normalizedInput?.topicScope?.id,
  ];
  for (const value of candidates) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
}

/** 判断 normalizedInput / 路径模板是否由专题包生成（挂载点写入的标记）。 */
export function hasTopicPackScope(container: unknown): boolean {
  return extractTopicPackId(container) !== null;
}

/**
 * 从路径模板 / 容器中提取中途挂载的 C 端额外资料 ID（2026-12-27 渐进式 Path × C 端资料融合）。
 * 存放在 aiPromptTemplate.extraMaterials.materialIds（无 DB 迁移风险），供后续渐进阶段设计、重排与课堂读取。
 */
export function extractPathExtraMaterialIds(container: unknown): string[] {
  if (!container || typeof container !== 'object') return [];
  const record = container as {
    extraMaterials?: { materialIds?: unknown } | null;
    extraMaterialIds?: unknown;
  };
  const raw = Array.isArray(record.extraMaterials?.materialIds)
    ? record.extraMaterials?.materialIds
    : Array.isArray(record.extraMaterialIds)
      ? record.extraMaterialIds
      : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const id = typeof item === 'string' ? item.trim() : '';
    if (id && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

export type PromptMaterialRole = 'topic_pack' | 'learner_extra' | 'web_reference';

export interface PromptMaterialSection {
  id: string | null;
  title: string | null;
}

export interface PromptMaterialKeyPoint {
  text: string | null;
  cite: string | null;
}

export interface PromptMaterial {
  title: string | null;
  sourceUrl: string | null;
  /** 本地附件 id（联网资料为 null）；学习者侧据此取回原文 */
  materialId: string | null;
  publisher: string | null;
  sourceTier: string | null;
  /**
   * 来源权威分级（2026-11-23）：upload=用户上传/挂载（权威锚定）；web=联网采集（参考补充）。
   * 下游任务设计据此区分「任务必须长在资料上」与「只是可引用的参考」。
   * 可选：旧快照/测试夹具没有该字段时由 sourceUrl 推断（attachment:// = upload）。
   */
  origin?: 'upload' | 'web' | null;
  /**
   * 融合角色（2026-12-27）：topic_pack=方向包权威规范、learner_extra=学习者个人场景/额外资料、
   * web_reference=联网参考。仅在资料包显式携带时输出，旧夹具与冷启动载荷零变化。
   */
  materialRole?: PromptMaterialRole | null;
  tldr: string | null;
  sections: PromptMaterialSection[];
  keyPoints: PromptMaterialKeyPoint[];
  /**
   * 页面发布时间（ISO，可空；2026-11-23 切口④）：联网资料由 Provider 提供，上传附件恒 null。
   * 供模型判时效（「这条资料是不是新版」）、来源展示「发布于 X」；与 fetchedAt（抓取时间）分立。
   */
  publishedAt?: string | null;
  /**
   * 资料理解摘要（path-material-brief；仅上传附件且已生成时存在，2026-09-24）。
   * path-planning 据此获得「这份资料是什么/怎么切分学习」的分段意图；
   * 联网资料不携带（其 pack 本身即采集时 LLM 抽取的摘要）。
   */
  brief?: {
    docType: string | null;
    subject: string | null;
    audience: string | null;
    overview: string | null;
    toc: Array<{ title: string; gist: string }>;
    coreConcepts: string[];
    naturalDivisions: string[];
  } | null;
  /**
   * 采集完整性（2026-11-23 带宽审计）：仅**非 ok** 时出现——path-planning 据此在
   * summary/阶段说明里交代缺口，不得把「4 个主题只覆盖 2 个」当成完整覆盖。
   * pending/not_found 的 pack 为 null，不会进投影；实际上只有 partial 会走到这里。
   */
  completeness?: { status: 'partial' | 'not_found'; missing: string[] } | null;
}

function normalizeString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/** 来源权威分级：显式 origin 优先；旧包按 sourceUrl 推断（attachment:// = 上传）。 */
function resolveMaterialAuthority(pack: Record<string, unknown>): 'upload' | 'web' | null {
  const explicit = normalizeString(pack.origin);
  if (explicit === 'upload' || explicit === 'web') return explicit;
  const url = normalizeString(pack.sourceUrl);
  if (!url) return null;
  return url.startsWith('attachment://') ? 'upload' : 'web';
}

function resolveMaterialRole(pack: Record<string, unknown>): PromptMaterialRole | null {
  const explicit = normalizeString(pack.materialRole);
  if (explicit === 'topic_pack' || explicit === 'learner_extra' || explicit === 'web_reference') {
    return explicit;
  }
  return null;
}

/**
 * 资料包完整性投影（仅 partial/not_found 有意义）：coverage.missing 取采集链判定的
 * 「目标需要但正文没覆盖」的主题，最多 8 条防载荷膨胀。ok/缺字段 → null。
 */
function resolveCompleteness(item: unknown): PromptMaterial['completeness'] {
  const record = (item || {}) as { status?: unknown; coverage?: { missing?: unknown } };
  const status = normalizeString(record.status);
  if (!status || status === 'ok' || status === 'pending') return null;
  const rawMissing = record.coverage?.missing;
  const missing = Array.isArray(rawMissing)
    ? rawMissing
        .map((entry) => normalizeString(entry))
        .filter((entry): entry is string => !!entry)
        .slice(0, 8)
    : [];
  return { status: status === 'partial' ? 'partial' : 'not_found', missing };
}

/**
 * 投影资料包；无可用资料时返回 `null`（调用方据此**不出现该键**，冷启动行为不变）。
 *
 * `preferredSectionOrder`（#119 优化项 2）：章节 id → 名次。默认只在**已切好的窗口内**重排顺序，
 * 成员与数量不变（不做跨窗口检索、不做 top-k 截断）；未命中名次的章节保持原位排在后面。
 *
 * `coverageQuota`（#119 优化项 3，2026-10-19）：为 true 且有名次映射时，改走
 * 「三分位配额 + 语义 rerank 填槽」——候选放开到全文（不再限于窗口切片），
 * 但配额沿窗口的覆盖分布（保证每个非空三分位 ≥1 节），后半覆盖不回落。
 * 名次映射缺失（embedding fail-open 等）时自动退回窗口切片路径。
 */
function materialOrderKey(pack: Record<string, unknown>, packIndex: number): string {
  return normalizeString(pack.materialId) || `idx:${packIndex}`;
}

function buildPackSectionRankMap(
  rawSections: unknown[],
  materialKey: string,
  preferredSectionOrder?: ReadonlyMap<string, number> | null
): Map<string, number> | null {
  if (!preferredSectionOrder || preferredSectionOrder.size === 0) return null;
  const scoped = new Map<string, number>();
  for (const rawSection of rawSections) {
    const id = normalizeString((rawSection as Record<string, unknown> | null | undefined)?.id);
    if (!id) continue;
    const compositeRank = preferredSectionOrder.get(`${materialKey}::${id}`);
    const rank = typeof compositeRank === 'number' ? compositeRank : preferredSectionOrder.get(id);
    if (typeof rank === 'number') scoped.set(id, rank);
  }
  return scoped.size > 0 ? scoped : null;
}

export function buildPromptFriendlyMaterials(
  raw: unknown,
  limits: PromptMaterialLimits = PATH_MATERIAL_LIMITS,
  window?: MaterialProjectionWindow | null,
  preferredSectionOrder?: ReadonlyMap<string, number> | null,
  coverageQuota?: boolean
): PromptMaterial[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const out: PromptMaterial[] = [];
  const sliced = raw.slice(0, limits.maxMaterials);
  for (let packIndex = 0; packIndex < sliced.length; packIndex += 1) {
    const item = sliced[packIndex];
    const pack = (item as { pack?: Record<string, unknown> })?.pack;
    if (!pack || typeof pack !== 'object') continue;
    const rawSections = Array.isArray(pack.sections) ? pack.sections : [];
    const packSectionOrder = buildPackSectionRankMap(rawSections, materialOrderKey(pack, packIndex), preferredSectionOrder);
    // 2026-12-27 自适应投影模式：
    // - 'semantic'（方向包多文档动态召回 / C 端个人场景资料）：关闭按 stageNumber/stageCount 强切尾部的三分位窗口，
    //   改在全篇按语义名次选 Top-N（无语义排序时取前部定义），避免 Stage 3 新召回的 SOP 被切掉开头核心规则。
    // - 'window' / 缺省（单本长教材/线性资料）：沿用既有位置窗口与三分位覆盖配额，保证从头学到尾。
    const projectionMode = (item as { projectionMode?: unknown })?.projectionMode === 'semantic'
      ? 'semantic'
      : 'window';
    const [sectionStart, sectionEnd] = projectionMode === 'semantic'
      ? [0, Math.min(rawSections.length, limits.maxSections)]
      : resolveMaterialWindowRange(
          rawSections.length,
          limits.maxSections,
          window?.stageNumber,
          window?.stageCount
        );
    const mapSection = (section: Record<string, unknown>): PromptMaterialSection => ({
      id: normalizeString(section?.id),
      title: normalizeString(section?.title),
    });
    let sections: PromptMaterialSection[];
    if (projectionMode === 'semantic') {
      const pool = rawSections
        .map((section) => mapSection(section as Record<string, unknown>))
        .filter((section) => !!section.title);
      if (packSectionOrder && packSectionOrder.size && pool.length > 1) {
        const rankedPool = pool.map((section, index) => {
          const rank = section.id ? packSectionOrder.get(section.id) : undefined;
          return { section, index, rank: typeof rank === 'number' ? rank : Number.POSITIVE_INFINITY };
        });
        rankedPool.sort((left, right) => (left.rank - right.rank) || (left.index - right.index));
        sections = rankedPool.slice(0, limits.maxSections).map((entry) => entry.section);
      } else {
        sections = pool.slice(0, limits.maxSections);
      }
    } else if (coverageQuota && packSectionOrder && packSectionOrder.size) {
      // 覆盖约束的语义重排（#119-3）：候选为全文（仅按 id 空间取配额锚），按名次选节。
      const pool = rawSections
        .map((section) => mapSection(section as Record<string, unknown>))
        .filter((section) => !!section.title);
      sections = selectSectionsWithCoverageQuota(pool, limits.maxSections, [sectionStart, sectionEnd], packSectionOrder);
    } else {
      sections = rawSections
        .slice(sectionStart, sectionEnd)
        .map((section: Record<string, unknown>) => mapSection(section))
        .filter((section) => !!section.title);
      // 窗口内语义重排（#119-2）：稳定排序，未命中名次的章节（未知 id）保持原位排后。
      if (packSectionOrder && packSectionOrder.size && sections.length > 1) {
        const rankOf = (section: { id: string | null }): number => {
          const rank = section.id ? packSectionOrder.get(section.id) : undefined;
          return typeof rank === 'number' ? rank : Number.POSITIVE_INFINITY;
        };
        sections.sort((left, right) => rankOf(left) - rankOf(right));
      }
    }
    const rawKeyPoints = Array.isArray(pack.keyPoints) ? pack.keyPoints : [];
    const [pointStart, pointEnd] = projectionMode === 'semantic'
      ? [0, Math.min(rawKeyPoints.length, limits.maxKeyPoints)]
      : resolveMaterialWindowRange(
          rawKeyPoints.length,
          limits.maxKeyPoints,
          window?.stageNumber,
          window?.stageCount
        );
    const keyPoints = rawKeyPoints
      .slice(pointStart, pointEnd)
      .map((point: Record<string, unknown>) => ({
        text: normalizeString(point?.text),
        cite: normalizeString(point?.cite),
      }))
      .filter((point) => !!point.text);
    if (!sections.length && !keyPoints.length) continue;
    const completeness = resolveCompleteness(item);
    const materialRole = resolveMaterialRole(pack);
    out.push({
      title: normalizeString(pack.title),
      sourceUrl: normalizeString(pack.sourceUrl),
      materialId: normalizeString(pack.materialId),
      publisher: normalizeString(pack.publisher),
      sourceTier: normalizeString(pack.sourceTier),
      origin: resolveMaterialAuthority(pack),
      ...(materialRole ? { materialRole } : {}),
      tldr: normalizeString(pack.tldr)?.slice(0, limits.maxTldrChars) || null,
      sections,
      keyPoints,
      // 发布时间透传（切口④）：Provider 没给时保持 null，与抓取时间分立
      publishedAt: normalizeString((pack as { publishedAt?: unknown }).publishedAt),
      // 资料理解摘要（仅上传附件携带；透传即可——规模已由生成侧钳制，无需再截）
      brief: (item as { brief?: PromptMaterial['brief'] }).brief ?? null,
      // 非 ok 才出现（缺口诚实）：ok 资料不带该键，冷启动/完整资料载荷零变化
      ...(completeness ? { completeness } : {}),
    });
  }
  return out.length ? out : null;
}

/** 从容器里解析资料包数组（与 extractPromptMaterials 同一套容器形态）。 */
export function resolvePromptMaterialPacks(container: unknown): unknown[] {
  if (!container || typeof container !== 'object') return [];
  const record = container as {
    resources?: { materials?: unknown };
    normalizedInput?: { resources?: { materials?: unknown }; materials?: unknown };
  };
  const materials = record.resources?.materials
    ?? record.normalizedInput?.resources?.materials
    ?? record.normalizedInput?.materials
    ?? null;
  return Array.isArray(materials) ? materials : [];
}

/**
 * 收集资料包里全部章节的 `{id,title,summary}`（语义排序用；不含窗口裁剪）。
 * 与投影侧同一个 normalize 口径，避免 id 对不上导致排序整段失效。
 */
export function collectMaterialSectionRefs(container: unknown): Array<{ id: string; key: string; title: string; summary: string }> {
  const refs: Array<{ id: string; key: string; title: string; summary: string }> = [];
  const packs = resolvePromptMaterialPacks(container);
  for (let packIndex = 0; packIndex < packs.length; packIndex += 1) {
    const pack = (packs[packIndex] as { pack?: Record<string, unknown> })?.pack;
    const sections = pack && Array.isArray(pack.sections) ? pack.sections : [];
    const mKey = pack ? materialOrderKey(pack, packIndex) : `idx:${packIndex}`;
    for (const section of sections as Array<Record<string, unknown>>) {
      const id = normalizeString(section?.id);
      const title = normalizeString(section?.title);
      if (!id || !title) continue;
      refs.push({ id, key: `${mKey}::${id}`, title, summary: normalizeString(section?.summary) || '' });
    }
  }
  return refs;
}

/**
 * 从任意「携带 normalizedInput 的容器」里取资料并投影。
 * 容器形态：`{ normalizedInput }` / `{ resources: { materials } }` / 直接的 normalizedInput。
 */
export function extractPromptMaterials(
  container: unknown,
  limits: PromptMaterialLimits = PATH_MATERIAL_LIMITS,
  window?: MaterialProjectionWindow | null,
  preferredSectionOrder?: ReadonlyMap<string, number> | null,
  coverageQuota?: boolean
): PromptMaterial[] | null {
  // 专题包自动升档（2026-12-07）：调用方仍传既有三档常量，这里按容器是否专题生成替换。
  // 只有「恰好传入三大基础常量」才替换——传自定义 limits 的调用方保持原样（显式优先）。
  const effectiveLimits = limits === PATH_MATERIAL_LIMITS
    ? limitsForMaterialScope('path', hasTopicPackScope(container) ? 'topic' : 'default')
    : limits === STAGE_MATERIAL_LIMITS
      ? limitsForMaterialScope('stage', hasTopicPackScope(container) ? 'topic' : 'default')
      : limits === TEACHING_MATERIAL_LIMITS
        ? limitsForMaterialScope('teaching', hasTopicPackScope(container) ? 'topic' : 'default')
        : limits;
  return buildPromptFriendlyMaterials(
    resolvePromptMaterialPacks(container),
    effectiveLimits,
    window,
    preferredSectionOrder,
    coverageQuota
  );
}

/**
 * 轻量投影：把单份中途追加的 C 端个人资料直接转成课堂级 PromptMaterial（同步、零 LLM、无额外跨域依赖）。
 */
export function buildLightweightExtraTeachingMaterial(
  record: {
    id: string;
    name: string;
    anchors?: Array<{ heading?: string; preview?: string }>;
  },
  markdown: string,
  limits: PromptMaterialLimits = TEACHING_MATERIAL_LIMITS
): PromptMaterial | null {
  const title = String(record.name || '').replace(/\.[^.]+$/, '').trim() || String(record.name || '').trim() || null;
  const sourceUrl = `attachment://${encodeURIComponent(String(record.name || '未命名附件'))}`;
  const anchors = Array.isArray(record.anchors) ? record.anchors : [];
  const sections: PromptMaterialSection[] = [];
  const seenTitles = new Set<string>();
  for (const anchor of anchors) {
    const heading = normalizeString(anchor?.heading);
    if (!heading || heading === '（无标题）' || seenTitles.has(heading)) continue;
    seenTitles.add(heading);
    sections.push({ id: `s-${sections.length + 1}`, title: heading.slice(0, 60) });
    if (sections.length >= limits.maxSections) break;
  }
  const keyPoints: PromptMaterialKeyPoint[] = [];
  const seenCites = new Set<string>();
  for (const anchor of anchors) {
    const preview = normalizeString(anchor?.preview);
    if (!preview) continue;
    const cite = preview.slice(0, 160);
    if (seenCites.has(cite)) continue;
    seenCites.add(cite);
    keyPoints.push({ text: cite, cite });
    if (keyPoints.length >= limits.maxKeyPoints) break;
  }
  if (keyPoints.length === 0) {
    for (const rawLine of String(markdown || '').split(/\r?\n/)) {
      const line = rawLine.trim();
      if (line.length < 12 || /^#{1,6}\s/.test(line)) continue;
      const cite = line.slice(0, 160);
      if (seenCites.has(cite)) continue;
      seenCites.add(cite);
      keyPoints.push({ text: cite, cite });
      if (keyPoints.length >= limits.maxKeyPoints) break;
    }
  }
  if (!sections.length && !keyPoints.length) return null;
  const tldr = normalizeString(markdown)?.slice(0, limits.maxTldrChars) || null;
  return {
    title,
    sourceUrl,
    materialId: record.id,
    publisher: null,
    sourceTier: 'unknown',
    origin: 'upload',
    materialRole: 'learner_extra',
    tldr,
    sections,
    keyPoints,
    publishedAt: null,
    brief: null,
  };
}
