/**
 * 教学上下文 · 策略指引 / 学校锚 / 资料投影与原文窗口（2026-10-24 架构优化批 1 迁出，逐字未改）。
 */
import { getSceneFramingNormalizedInput, resolveNormalizedInputSnapshot, resolvePersistedNormalizedInput } from '../learning/learning.helpers';
import {
  buildLightweightExtraTeachingMaterial,
  extractPathExtraMaterialIds,
  extractPromptMaterials,
  extractTopicPackId,
  resolvePromptMaterialPacks,
  TEACHING_MATERIAL_LIMITS,
  topicMaterialOwnerKey,
  type PromptMaterial,
} from '../materials/material-prompt-projection';
import { extractSectionWindow, type ActiveTaskMaterialExcerpt } from '../materials/material-sections';
import { isMaterialSemanticEnabled, readVectorIndex, recallMaterialChunks } from '../materials/material-semantic.service';
import { findWebRecordBySourceUrl } from '../materials/material-web-ingest.service';
import { listMaterials, readMaterial } from '../materials/material-store';
import { teachingStrategyConfig } from '../../config/pedagogy.config';
import { logger } from '../../utils/logger';
import { parsePathPromptTemplate } from './teaching-context-knowledge';
import type { TeachingScenarioContext } from './teaching-context-types';


export type SoftFrictionBudget = 'green' | 'amber' | 'red';

const SOFT_FRICTION_CONSTRAINTS: Record<SoftFrictionBudget, string> = {
  green: '软摩擦建议（绿区）：事实与基础流程默认低摩擦直给提速，不做机械审讯；若学生连续卡壳或主动深挖可随时升摩擦展开。',
  amber: '软摩擦建议（琥珀区）：核心技能与常规概念采用示范渐隐与变式对比；学生已展现清晰迁移即刻撤支架。',
  red: '软摩擦建议（红区）：高混淆原理与核心边界保留无提示独立判别；若学生首轮已展现完整迁移判断即放行，不重复审讯。',
};

/** 软摩擦等级（纯函数，仅作上游默认值，下游课堂保留完整覆盖权）。 */
export function deriveSoftFrictionBudget(
  knowledgeType?: string | null,
  cognitiveLevel?: string | null,
): SoftFrictionBudget {
  const kt = String(knowledgeType || '').trim().toLowerCase();
  const cl = String(cognitiveLevel || '').trim().toLowerCase();
  if (kt === 'factual' || cl === 'remember') return 'green';
  if (
    (kt === 'conceptual' || kt === 'metacognitive')
    && (cl === 'analyze' || cl === 'evaluate' || cl === 'create')
  ) {
    return 'red';
  }
  return 'amber';
}

export function buildTeachingStrategyGuidance(taskProfile: TeachingScenarioContext['taskProfile']) {  const knowledgeType = taskProfile.knowledgeType;
  const cognitiveLevel = taskProfile.cognitiveLevel;
  const objectiveFocus = taskProfile.learningObjectives.slice(0, 4);
  const coreConcept = taskProfile.coreConcept;
  const frictionBudget = deriveSoftFrictionBudget(knowledgeType, cognitiveLevel);

  const knowledgeGuidance = knowledgeType && teachingStrategyConfig.byKnowledgeType[knowledgeType]
    ? teachingStrategyConfig.byKnowledgeType[knowledgeType]
    : {
        explanationStyle: teachingStrategyConfig.defaults.explanationStyle,
        interactionPattern: teachingStrategyConfig.defaults.interactionPattern,
        preferredStrategies: teachingStrategyConfig.defaults.preferredStrategies,
        responseConstraints: [] as string[],
      };

  const levelGuidance = cognitiveLevel && teachingStrategyConfig.byCognitiveLevel[cognitiveLevel]
    ? teachingStrategyConfig.byCognitiveLevel[cognitiveLevel]
    : {
        targetDepth: teachingStrategyConfig.defaults.targetDepth,
        responseConstraints: [] as string[],
      };

  const frictionConstraints = process.env.TEACHING_ROUTING_V2 !== '0'
    ? [SOFT_FRICTION_CONSTRAINTS[frictionBudget]]
    : [];

  return {
    knowledgeType,
    cognitiveLevel,
    frictionBudget,
    objectiveFocus,
    coreConcept,
    explanationStyle: knowledgeGuidance.explanationStyle,
    interactionPattern: knowledgeGuidance.interactionPattern,
    targetDepth: levelGuidance.targetDepth,
    preferredStrategies: knowledgeGuidance.preferredStrategies,
    responseConstraints: [
      ...knowledgeGuidance.responseConstraints,
      ...levelGuidance.responseConstraints,
      ...frictionConstraints,
    ],
  };
}

/**
 * 学校体系锚（2026-09-30 实测驱动）：教材版本/考纲/在校进度在人设与 goal 提取里给得很具体
 * （「同济版教材，期末闭卷」「统编版教材，考试为新高考卷题型」「第 10 周讲到向量组」），
 * 但教学对话 0 引用——线代 64 回合、语文 25 回合实测均为 0。数据在持久化 normalizedInput
 * 的 learnerProfile 自由文本里，教学层从不读取。
 * 这里随 pathBackgroundContext 进 teaching-turn 载荷（scenario 稳定块，整课恒定、可缓存）。
 * 无数据 → null（提示词里不出现该键，课堂行为与原先完全一致）。
 */
export function resolveSchoolAnchorForTeaching(
  aiPromptTemplate: string | null | undefined,
): { background: string | null; baselineEvidence: string | null } | null {
  const parsed = parsePathPromptTemplate(aiPromptTemplate || null);
  if (!parsed) return null;
  const snapshot = resolveNormalizedInputSnapshot(parsed);
  const candidates: unknown[] = [
    getSceneFramingNormalizedInput(parsed.sceneFraming),
    resolvePersistedNormalizedInput(parsed),
    snapshot,
    snapshot?.normalizedInput,
  ];
  for (const candidate of candidates) {
    const candidateRecord = candidate && typeof candidate === 'object' && !Array.isArray(candidate)
      ? candidate as Record<string, unknown>
      : null;
    const lp = candidateRecord?.learnerProfile;
    if (!lp || typeof lp !== 'object') continue;
    const learnerProfile = lp as {
      backgroundExperience?: unknown;
      currentBaseline?: { evidence?: unknown } | null;
    };
    const background = typeof learnerProfile.backgroundExperience === 'string' && learnerProfile.backgroundExperience.trim()
      ? learnerProfile.backgroundExperience.trim() : null;
    const baselineEvidence = typeof learnerProfile.currentBaseline?.evidence === 'string' && learnerProfile.currentBaseline.evidence.trim()
      ? learnerProfile.currentBaseline.evidence.trim() : null;
    if (background || baselineEvidence) return { background, baselineEvidence };
  }
  return null;
}

/**
 * 起步路径标记：goal 的 `learnerProfile.entryState` 随 normalizedInput 落库，
 * 但教学层此前只投影 pathProgress/taskIntent，课堂拿不到「这条路径是探索起步段」。
 * 这里按与学校锚相同的持久化形态回退读取；无值 → null（课堂行为不变）。
 *
 * 2026-11-22 Phase 4 缝隙：澄清契约存在时定帧层把 entryState 置空（身份标签退场），
 * 落库模板里该键缺席（实测隔离库 6/6 条 2026-11-22 契约路径全部 absent）→ 本函数对
 * 新契约路径恒返回 null，teaching-turn 的起步段例外（Meno 闸豁免/起步段末课）静默失效。
 * 调用方（TeachingContextBuilder）需用 resolvePathTopologyForTeaching 派生兜底：
 * `pathTopology === 'exploratory'` 是契约下课堂唯一的起步段信号。
 */
export function resolveEntryStateForTeaching(
  aiPromptTemplate: string | null | undefined,
): 'focused' | 'exploratory' | null {
  const parsed = parsePathPromptTemplate(aiPromptTemplate || null);
  if (!parsed) return null;
  const snapshot = resolveNormalizedInputSnapshot(parsed);
  const candidates: unknown[] = [
    getSceneFramingNormalizedInput(parsed.sceneFraming),
    resolvePersistedNormalizedInput(parsed),
    snapshot,
    snapshot?.normalizedInput,
  ];
  for (const candidate of candidates) {
    const candidateRecord = candidate && typeof candidate === 'object' && !Array.isArray(candidate)
      ? candidate as Record<string, unknown>
      : null;
    const learnerProfile = candidateRecord?.learnerProfile;
    const value = learnerProfile && typeof learnerProfile === 'object'
      ? (learnerProfile as Record<string, unknown>).entryState
      : undefined;
    if (value === 'focused' || value === 'exploratory') return value;
  }
  return null;
}

/**
 * 路径拓扑读取（与 entryState 同一持久化形态）：path-planning 把 topology 写进模板顶层
 * （promptTemplatePayload.pathTopology，2026-11-22 契约下仍持久化——隔离库实测 6/6 非空）。
 * 契约起步段的 entryState 已退场，拓扑是教学层判定「探索起步段」的权威信号。
 */
export function resolvePathTopologyForTeaching(
  aiPromptTemplate: string | null | undefined,
): 'exploratory' | 'builder' | 'exam' | 'diagnostic' | 'subject' | null {
  const parsed = parsePathPromptTemplate(aiPromptTemplate || null);
  if (!parsed) return null;
  const value = (parsed as { pathTopology?: unknown }).pathTopology;
  return value === 'exploratory' || value === 'builder' || value === 'exam' || value === 'diagnostic' || value === 'subject'
    ? value
    : null;
}

/**
 * 从路径模板（`learning_paths.aiPromptTemplate`）里取回该路径关联的资料，并投影成课堂用的最小集合。
 *
 * 数据位置：`sceneFraming.normalizedInput.resources.materials`（优先），回退持久化快照。
 * 无资料 → null（提示词里不出现该键，课堂行为与原先完全一致）。
 */
export interface TeachingTopicScope {
  title: string;
  audience: string | null;
  exclude: string[];
}

/** 从路径模板解析专题包边界声明（供课堂遵守 exclude 硬边界；无专题包返回 null）。 */
export function resolveTopicScopeForTeaching(aiPromptTemplate: string | null | undefined): TeachingTopicScope | null {
  const parsed = parsePathPromptTemplate(aiPromptTemplate || null);
  if (!parsed) return null;
  const candidate = getSceneFramingNormalizedInput(parsed.sceneFraming)
    || resolveNormalizedInputSnapshot(parsed)
    || resolvePersistedNormalizedInput(parsed);
  const rawScope = (candidate as { topicScope?: unknown } | null | undefined)?.topicScope;
  if (!rawScope || typeof rawScope !== 'object') return null;
  const record = rawScope as Record<string, unknown>;
  const title = typeof record.title === 'string' && record.title.trim() ? record.title.trim() : '';
  const audience = typeof record.audience === 'string' && record.audience.trim() ? record.audience.trim() : null;
  const exclude = Array.isArray(record.exclude)
    ? record.exclude.map((item) => String(item ?? '').trim()).filter(Boolean).slice(0, 20)
    : [];
  if (!title && exclude.length === 0) return null;
  return { title, audience, exclude };
}

export function resolvePathMaterialsForTeaching(
  aiPromptTemplate: string | null | undefined,
  userId?: string | null
): PromptMaterial[] | null {
  const parsed = parsePathPromptTemplate(aiPromptTemplate || null);
  if (!parsed) return null;
  // 持久化形态有三种（历史演进）：sceneFraming.normalizedInput / 顶层 normalizedInput /
  // normalizedInputSnapshot.normalizedInput。逐个尝试，命中即返回（都拿不到 → null）。
  const snapshot = resolveNormalizedInputSnapshot(parsed);
  const candidates: unknown[] = [
    getSceneFramingNormalizedInput(parsed.sceneFraming),
    resolvePersistedNormalizedInput(parsed),
    snapshot,
    snapshot?.normalizedInput,
  ];
  let baseMaterials: PromptMaterial[] | null = null;
  for (const candidate of candidates) {
    const materials = extractPromptMaterials({ normalizedInput: candidate }, TEACHING_MATERIAL_LIMITS);
    if (materials) {
      baseMaterials = materials;
      break;
    }
  }

  // 2026-12-27：并入路径中途追加的 C 端个人额外资料（保底置顶，确保课堂能直接结合学习者个人资料讲解）
  const extraIds = extractPathExtraMaterialIds(parsed);
  const cleanUserId = typeof userId === 'string' ? userId.trim() : '';
  if (!cleanUserId || extraIds.length === 0) return baseMaterials;

  const existingIds = new Set(
    (baseMaterials || [])
      .map((item) => (typeof item.materialId === 'string' ? item.materialId.trim() : ''))
      .filter(Boolean)
  );
  const appended: PromptMaterial[] = [];
  for (const id of extraIds) {
    if (existingIds.has(id)) continue;
    const loaded = readMaterial(cleanUserId, id);
    if (!loaded || loaded.record.origin === 'web' || loaded.record.archivedAt) continue;
    const projected = buildLightweightExtraTeachingMaterial(loaded.record, loaded.markdown, TEACHING_MATERIAL_LIMITS);
    if (projected) {
      appended.push(projected);
      existingIds.add(id);
    }
    if (appended.length >= 2) break;
  }
  if (appended.length === 0) return baseMaterials;
  const maxTotal = extractTopicPackId(parsed) ? 12 : Math.max(TEACHING_MATERIAL_LIMITS.maxMaterials, appended.length + 1);
  return [...appended, ...(baseMaterials || [])].slice(0, maxTotal);
}

/**
 * 当前任务 materialRefs 的章节原文窗口（按章节取回，2026-09-24）。
 *
 * 讲到某条引用时，课堂上下文应能看到**该章节的原文**，而不是只有打包投影里的
 * ≤4 条引文——这是 parent-child 检索的「取大」半边（无向量、标题/引文锚定）。
 * 任一环失败 fail-open：返回 null，课堂行为与原先完全一致。
 */
/**
 * 任务级迷思预判读侧（课前注入半条链，2026-09-26）：从 aiPromptTemplate.misconceptionHints.byTask[taskId]
 * 读回 path-task-design 的课前预判。与 resolveActiveTaskMaterialExcerpts 同款 sidecar 模式；失败 fail-open 返回 null。
 */
export function resolveTaskMisconceptionHints(params: {
  aiPromptTemplate: string | null | undefined;
  taskId: string;
}): Array<{ conceptKey: string; label: string; why: string }> | null {
  try {
    const parsed = parsePathPromptTemplate(params.aiPromptTemplate || null);
    const byTask = parsed?.misconceptionHints && typeof parsed.misconceptionHints === 'object'
      ? (parsed.misconceptionHints as Record<string, unknown>).byTask
      : null;
    const hints: unknown[] = byTask && typeof byTask === 'object' ? ((byTask as Record<string, unknown>)[params.taskId] as unknown[]) || [] : [];
    if (!Array.isArray(hints) || hints.length === 0) return null;
    const rows = hints
      .map((hint) => {
        const record = (hint && typeof hint === 'object' ? hint : {}) as Record<string, unknown>;
        return {
          conceptKey: String(record.conceptKey ?? '').trim(),
          label: String(record.label ?? '').trim(),
          why: String(record.why ?? '').trim(),
        };
      })
      .filter((hint) => hint.conceptKey && hint.label)
      .slice(0, 3);
    return rows.length > 0 ? rows : null;
  } catch {
    return null;
  }
}

/**
 * 台账行（已观察）与课前预判行合成 priorMisconceptions：planned 行带 source='planned'，
 * teaching-turn 据此区分话术（预判=设计诊断性提问；已观察=可引用过往错误）。
 */
export function buildPlannedMisconceptionRows(
  hints: Array<{ conceptKey: string; label: string; why: string }> | null
): Array<{
  conceptKey: string;
  hypothesis: string;
  canonicalLabel: string;
  confidence: number;
  status: string;
  occurrenceCount: number;
  why: string | null;
  source: 'planned';
}> {
  if (!hints || hints.length === 0) return [];
  return hints.map((hint) => ({
    conceptKey: hint.conceptKey,
    hypothesis: hint.label,
    canonicalLabel: hint.label,
    confidence: 25,
    status: 'suspected',
    occurrenceCount: 0,
    why: hint.why || null,
    source: 'planned' as const,
  }));
}

const SEMANTIC_EXCERPT_MIN_RERANK = 0.25;
const SEMANTIC_EXCERPT_MIN_COSINE = 0.35;

function readMaterialAcrossOwners(userId: string, topicOwner: string | null, materialId: string) {
  return readMaterial(userId, materialId) ?? (topicOwner ? readMaterial(topicOwner, materialId) : null);
}

function resolvePathBoundMaterials(parsed: Record<string, unknown> | null): {
  explicitEmpty: boolean;
  materialIds: string[];
} {
  if (!parsed) return { explicitEmpty: false, materialIds: [] };
  const extraIds = extractPathExtraMaterialIds(parsed);
  const candidate = (parsed.sceneFraming as { normalizedInput?: unknown } | undefined)?.normalizedInput
    ?? parsed.normalizedInput
    ?? null;
  const resources = (candidate as { resources?: { materials?: unknown } } | null | undefined)?.resources;
  if (resources && Array.isArray(resources.materials)) {
    const ids = resolvePromptMaterialPacks(candidate)
      .map((item) => {
        const id = (item as { pack?: { materialId?: unknown } } | null | undefined)?.pack?.materialId;
        return typeof id === 'string' && id.trim() ? id.trim() : '';
      })
      .filter(Boolean);
    const merged = [...new Set([...extraIds, ...ids])];
    return { explicitEmpty: resources.materials.length === 0 && extraIds.length === 0, materialIds: merged };
  }
  return { explicitEmpty: false, materialIds: extraIds };
}

export async function resolveActiveTaskMaterialExcerpts(params: {
  aiPromptTemplate: string | null | undefined;
  taskId: string;
  userId: string;
  /** 语义召回的查询词（任务标题/描述）；缺省时不做语义兜底，行为与旧版一致。 */
  query?: string | null;
  maxExcerpts?: number;
  maxCharsPerExcerpt?: number;
}): Promise<ActiveTaskMaterialExcerpt[] | null> {
  const maxExcerpts = params.maxExcerpts ?? 2;
  const maxCharsPerExcerpt = params.maxCharsPerExcerpt ?? 4000;
  try {
    const parsed = parsePathPromptTemplate(params.aiPromptTemplate || null);
    const topicPackId = extractTopicPackId(parsed);
    const topicOwner = topicPackId ? topicMaterialOwnerKey(topicPackId) : null;
    const byTask = parsed?.materialRefs && typeof parsed.materialRefs === 'object'
      ? (parsed.materialRefs as Record<string, unknown>).byTask
      : null;
    const refsValue = byTask && typeof byTask === 'object'
      ? (byTask as Record<string, unknown>)[params.taskId] || []
      : [];
    const refs: unknown[] = Array.isArray(refsValue) ? refsValue : [];

    // 无任何结构化引用：交给语义召回兜底（2026-12-26：显式零资料路径不再全库串味；
    // 路径已绑定资料时仅在路径资料集内召回，且一律过相关性最低阈值）。
    if (!Array.isArray(refs) || refs.length === 0) {
      const bound = resolvePathBoundMaterials(parsed as Record<string, unknown> | null);
      if (bound.explicitEmpty) return null;
      return await resolveSemanticExcerpts({
        userId: params.userId,
        topicOwner,
        allowedMaterialIds: bound.materialIds.length > 0 ? bound.materialIds : undefined,
        query: params.query,
        maxExcerpts,
        maxCharsPerExcerpt,
      });
    }

    const excerpts: ActiveTaskMaterialExcerpt[] = [];
    const seenMaterials = new Set<string>();
    for (const rawRef of refs) {
      if (excerpts.length >= maxExcerpts) break;
      const ref = rawRef && typeof rawRef === 'object'
        ? rawRef as Record<string, unknown>
        : {};
      const sectionTitle = typeof ref.sectionTitle === 'string' ? ref.sectionTitle : null;
      const quote = typeof ref.quote === 'string' ? ref.quote : null;
      let materialId = typeof ref.materialId === 'string' ? ref.materialId : '';
      // 批次 C：联网引用（materialId=null）按 sourceUrl 反查用户库——批次 A 入库/备课补采的
      // 联网资料全文已落库，可像附件一样取章节窗口（存量纯联网路径的引用从此可取回）
      if (!materialId && typeof ref.sourceUrl === 'string' && ref.sourceUrl.trim()) {
        const webRecord = findWebRecordBySourceUrl(params.userId, ref.sourceUrl);
        if (webRecord) materialId = webRecord.id;
      }
      if (!materialId || seenMaterials.has(materialId)) continue;
      seenMaterials.add(materialId);
      const found = readMaterialAcrossOwners(params.userId, topicOwner, materialId);
      if (!found) continue;
      let window = extractSectionWindow(
        found.markdown,
        { sectionTitle: sectionTitle || null, quote: quote || null },
        maxCharsPerExcerpt
      );
      // 结构化取回退化到「全文开头」= 标题/引文都没在这份资料里命中 →
      // 用语义召回在同一份资料里找最相关的块，替代无信息量的头部窗口（fail-open 保留原窗口）
      if (window.anchor === 'none' && params.query && isMaterialSemanticEnabled()) {
        try {
          const semantic = await recallMaterialChunks({
            userId: found.record.userId || params.userId,
            query: params.query,
            materialIds: [materialId],
            topK: 1,
            records: [found.record],
          });
          if (semantic.length > 0 && semantic[0].text.trim()) {
            window = { excerpt: semantic[0].text.slice(0, maxCharsPerExcerpt), anchor: 'semantic' };
            // 可观测性（2026-10-17）：成功路径原本静默，"语义层到底有没有进课堂"只能靠读代码推断。
            // 教学链路的每一次兜底命中都留痕（score 是余弦分，仅作观测）。
            logger.info('[teaching-context] 单资料语义兜底命中', {
              taskId: params.taskId,
              materialId,
              chunkId: semantic[0].chunkId,
              score: Number(semantic[0].score.toFixed(4)),
            });
          }
        } catch (error) {
          // 单份资料的语义兜底失败不能吞掉整批（保留结构化窗口继续）
          logger.warn('[teaching-context] 语义兜底失败（保留头部窗口）', {
            taskId: params.taskId,
            materialId,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      if (!window.excerpt) continue;
      excerpts.push({
        materialId,
        materialName: found.record.name,
        sectionId: typeof ref.sectionId === 'string' && ref.sectionId ? ref.sectionId : null,
        sectionTitle,
        quote,
        anchor: window.anchor,
        excerpt: window.excerpt,
      });
    }
    return excerpts.length ? excerpts : null;
  } catch (error) {
    logger.warn('[teaching-context] 章节原文取回失败（fail-open）', {
      taskId: params.taskId,
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

/**
 * 任务**没有**结构化资料引用时的语义兜底：按任务查询词在该用户资料库里召回最相关的原文块。
 * 每份资料最多取一块（保证跨资料多样），最多 maxExcerpts 块。未启用/无查询/无命中 → null。
 */
async function resolveSemanticExcerpts(params: {
  userId: string;
  topicOwner?: string | null;
  allowedMaterialIds?: string[];
  query?: string | null;
  maxExcerpts: number;
  maxCharsPerExcerpt: number;
}): Promise<ActiveTaskMaterialExcerpt[] | null> {
  const query = String(params.query || '').trim();
  if (!query || !isMaterialSemanticEnabled()) return null;
  const topK = params.maxExcerpts * 2;
  const owners = params.topicOwner && params.topicOwner !== params.userId
    ? [params.userId, params.topicOwner]
    : [params.userId];
  const hitBatches = await Promise.all(owners.map((owner) => recallMaterialChunks({
    userId: owner,
    query,
    ...(params.allowedMaterialIds?.length ? { materialIds: params.allowedMaterialIds } : {}),
    topK,
    // 跨资料候选池较大（≤8 份资料 × 若干块），精排在此有实质增益：
    // 真机抽样 40 份长文档自检，余弦 top3 命中 108/111 → rerank top3 命中 111/111（2026-10-16）
    rerank: true,
  })));
  const rawHits = hitBatches.flat().sort((left, right) => {
    const lr = typeof left.rerankScore === 'number' ? left.rerankScore : left.score;
    const rr = typeof right.rerankScore === 'number' ? right.rerankScore : right.score;
    return rr - lr;
  });
  const hits = rawHits.filter((hit) => (
    typeof hit.rerankScore === 'number'
      ? hit.rerankScore >= SEMANTIC_EXCERPT_MIN_RERANK
      : hit.score >= SEMANTIC_EXCERPT_MIN_COSINE
  ));
  // 可观测性（2026-10-21 research 分支补分数/章节）：只记 hits 条数无法校准语义兜底
  // 的工作点，因此把候选块的余弦分/重排分/章节标题一起留痕。
  logger.info('[teaching-context] 跨资料语义兜底', {
    userId: params.userId,
    rawHits: rawHits.length,
    hits: hits.length,
    scoped: Boolean(params.allowedMaterialIds?.length),
    candidates: hits.map((hit) => ({
      materialId: hit.materialId,
      chunkId: hit.chunkId,
      title: hit.title || null,
      score: Number(hit.score.toFixed(4)),
      ...(typeof hit.rerankScore === 'number' ? { rerankScore: Number(hit.rerankScore.toFixed(4)) } : {}),
    })),
  });
  if (!hits.length) return null;

  const excerpts: ActiveTaskMaterialExcerpt[] = [];
  const seen = new Set<string>();
  for (const hit of hits) {
    if (excerpts.length >= params.maxExcerpts) break;
    if (seen.has(hit.materialId)) continue;
    seen.add(hit.materialId);
    const text = String(hit.text || '').trim();
    if (!text) continue;
    excerpts.push({
      materialId: hit.materialId,
      materialName: hit.materialName,
      sectionId: hit.sectionId ?? null,
      sectionTitle: hit.title || null,
      quote: null,
      anchor: 'semantic',
      excerpt: text.slice(0, params.maxCharsPerExcerpt),
    });
  }
  return excerpts.length ? excerpts : null;
}

/**
 * 课堂快照取数口（#52 P-26 ①）。
 * 常规回合用 getLatest（5 分钟内存 + 10 分钟投影陈旧窗口，避免每回合重建）；
 * 收束终评用 refresh 强制按收束时刻的事实重算，避免复用判完成时的旧快照。
 */

/**
 * 本课课堂材料本体（2026-11-18）：path-task-design 的 materialPayload → aiPromptTemplate.taskMaterials.byTask[subtaskId]。
 * 与列表页 description 分离；缺失时返回 null，课堂退回按 description 组织（与旧行为一致）。
 */
export function resolveTaskMaterialPayloadForTeaching(
  aiPromptTemplate: string | null | undefined,
  taskId: string | null | undefined,
): string | null {
  if (!taskId) return null;
  const parsed = parsePathPromptTemplate(aiPromptTemplate || null);
  const taskMaterials = parsed?.taskMaterials;
  const byTask = taskMaterials && typeof taskMaterials === 'object' && !Array.isArray(taskMaterials)
    ? (taskMaterials as Record<string, unknown>).byTask
    : null;
  const payload = byTask && typeof byTask === 'object' && !Array.isArray(byTask)
    ? (byTask as Record<string, unknown>)[taskId]
    : undefined;
  return typeof payload === 'string' && payload.trim() ? payload.trim().slice(0, 6000) : null;
}

/**
 * 已核验学科事实（可选槽位，2026-12-11）：`taskMaterials.verifiedFactsByTask[taskId]`。
 *
 * 只作为教师/白板的**引用源**，不替代材料，也不强制所有学科都产出；缺失时返回 null，
 * 课堂行为与旧版一致。写入方可以是出题期的确定性脚本、人工核验，或未来的解题器。
 */
export function resolveVerifiedFactsForTeaching(
  aiPromptTemplate: string | null | undefined,
  taskId: string | null | undefined,
): string[] | null {
  if (!taskId) return null;
  const parsed = parsePathPromptTemplate(aiPromptTemplate || null);
  const taskMaterials = parsed?.taskMaterials;
  const verifiedFactsByTask = taskMaterials && typeof taskMaterials === 'object' && !Array.isArray(taskMaterials)
    ? (taskMaterials as Record<string, unknown>).verifiedFactsByTask
    : null;
  const raw = verifiedFactsByTask && typeof verifiedFactsByTask === 'object' && !Array.isArray(verifiedFactsByTask)
    ? (verifiedFactsByTask as Record<string, unknown>)[taskId]
    : undefined;
  if (!Array.isArray(raw)) return null;
  const facts = raw
    .map((item: unknown) => String(item ?? '').trim())
    .filter((item: string) => item.length > 0)
    .slice(0, 12);
  return facts.length ? facts : null;
}

/**
 * 本课的内部判分判据（2026-12-23）：`kcCriteria.byTask[taskId]` = truthCard.criteria。
 *
 * 这些句子是判分细则、本身就带答案，所以**只在课堂判定侧使用**（简答裁判 / 课堂锚），
 * 绝不进 subtasks.acceptanceCriteria——那条会原样出现在学员的路径页「学完本节」。
 * 缺失时返回 null，课堂按无判据处理（与旧路径一致）。
 */
export function resolveKcCriteriaForTeaching(
  aiPromptTemplate: string | null | undefined,
  taskId: string | null | undefined,
): Array<{ id: string; text: string }> | null {
  if (!taskId) return null;
  const parsed = parsePathPromptTemplate(aiPromptTemplate || null);
  const container = parsed?.kcCriteria;
  const byTask = container && typeof container === 'object' && !Array.isArray(container)
    ? (container as Record<string, unknown>).byTask
    : null;
  const raw = byTask && typeof byTask === 'object' && !Array.isArray(byTask)
    ? (byTask as Record<string, unknown>)[taskId]
    : undefined;
  if (!Array.isArray(raw)) return null;
  const criteria = raw
    .map((item: unknown) => {
      const record = item && typeof item === 'object' ? item as Record<string, unknown> : {};
      return {
        id: String(record.id ?? '').trim(),
        text: String(record.text ?? '').trim(),
      };
    })
    .filter((item: { text: string }) => item.text)
    .slice(0, 8);
  return criteria.length ? criteria : null;
}

const TOPIC_TURN_RAG_QUESTION_CUE_RE = /[?？]|怎么|如何|为什么|什么|区别|规则|流程|标准|sop|sla|工单|排查|处理|案例|模板|文档|资料|依据|政策|条件|上限|限制|升级|权限|报错|故障|对比|步骤|指标|话术|清单/i;
const TOPIC_TURN_RAG_MIN_RERANK = 0.30;
const TOPIC_TURN_RAG_MIN_COSINE = 0.45;

/** 判断学习者本轮消息是否值得触发一次专题包跨资料按需检索（简单应答直接短路，零网络开销）。 */
export function shouldTriggerTopicPackTurnRag(message: string): boolean {
  const trimmed = String(message || '').trim();
  if (!trimmed) return false;
  const meaningful = trimmed.replace(/[^\p{L}\p{N}]/gu, '');
  if (meaningful.length < 8) return false;
  return TOPIC_TURN_RAG_QUESTION_CUE_RE.test(trimmed);
}

/**
 * 课内专题包按需跨资料检索（2026-12-26 Topic Pack v2）：
 * 仅在专题路径 + 语义召回开启 + 学生提出实质追问 + 专题包已有离线缓存向量索引时触发；
 * 只检索已有缓存向量的资料（不在课堂关键路径上现算 embedding），排除本课已注入的原文窗口，
 * 命中后以动态 `supplementaryMaterial` 形式附着在回合尾部（不击穿 KV 前缀缓存）。
 * 非专题路径直接返回 null，零开销。
 */
export async function recallTopicPackExcerptsForTurn(params: {
  topicPackId: string | null | undefined;
  query: string;
  excludeMaterialIds?: string[];
  maxExcerpts?: number;
  maxChars?: number;
}): Promise<{ topic: string; source: string; excerpt: string; materialIds: string[] } | null> {
  const topicPackId = typeof params.topicPackId === 'string' ? params.topicPackId.trim() : '';
  if (!topicPackId || !isMaterialSemanticEnabled()) return null;
  if (!shouldTriggerTopicPackTurnRag(params.query)) return null;

  try {
    const owner = topicMaterialOwnerKey(topicPackId);
    const excluded = new Set((params.excludeMaterialIds || []).filter(Boolean));
    const records = listMaterials(owner).filter((record) => {
      if (record.origin === 'web' || excluded.has(record.id)) return false;
      const vec = readVectorIndex(owner, record.id);
      return Boolean(vec && Array.isArray(vec.chunks) && vec.chunks.length > 0);
    });
    if (records.length === 0) return null;

    const maxExcerpts = params.maxExcerpts ?? 2;
    const maxChars = params.maxChars ?? 1200;
    const hits = await recallMaterialChunks({
      userId: owner,
      query: params.query.trim().slice(0, 400),
      materialIds: records.map((r) => r.id),
      records,
      topK: maxExcerpts * 2,
      rerank: true,
    });
    const qualified = hits.filter((hit) => (
      typeof hit.rerankScore === 'number'
        ? hit.rerankScore >= TOPIC_TURN_RAG_MIN_RERANK
        : hit.score >= TOPIC_TURN_RAG_MIN_COSINE
    ));
    if (qualified.length === 0) return null;

    const selected: typeof qualified = [];
    const seenMaterials = new Set<string>();
    for (const hit of qualified) {
      if (selected.length >= maxExcerpts) break;
      if (seenMaterials.has(hit.materialId)) continue;
      seenMaterials.add(hit.materialId);
      selected.push(hit);
    }
    if (selected.length === 0) return null;

    const perBlockMax = Math.max(240, Math.floor(maxChars / selected.length) - 40);
    const blocks = selected.map((hit) => {
      const header = hit.title ? `《${hit.materialName}》· ${hit.title}` : `《${hit.materialName}》`;
      return `${header}\n${String(hit.text || '').trim().slice(0, perBlockMax)}`;
    });
    const excerpt = blocks.join('\n\n').slice(0, maxChars);
    logger.info('[teaching-context] 课内专题包跨资料按需检索命中', {
      topicPackId,
      hits: selected.length,
      materials: selected.map((h) => h.materialId),
    });
    return {
      topic: '专题包跨资料补充检索',
      source: selected.map((h) => h.materialName).join('、'),
      excerpt,
      materialIds: selected.map((h) => h.materialId),
    };
  } catch (error) {
    logger.warn('[teaching-context] 课内专题包跨资料按需检索失败（fail-open）', {
      topicPackId,
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}
