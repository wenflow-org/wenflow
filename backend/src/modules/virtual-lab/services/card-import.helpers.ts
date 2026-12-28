import { createHash } from 'node:crypto';
import yaml from 'js-yaml';
import { findProfileUserIdById, findProfileJsonById, updateProfileFields } from './virtual-learner-profile.repo';
import { writeMaterial, listMaterials, readMaterial, type MaterialRecord } from '../../../services/materials/material-store';
import { cardOwnerKey } from './card-owner-key';
import { CARD_KEY_RE } from './card-display-name';
import type { DocumentAnchor } from '../../../services/materials/document-parser.types';
import { logger } from '../../../utils/logger';

export interface LearnerCardMaterial {
  /** book=某本书 / course=某门课 / syllabus=考纲大纲 / note=笔记资料 */
  kind?: 'book' | 'course' | 'syllabus' | 'note';
  title: string;
  /** 资料来源链接（可选，溯源用） */
  sourceRef?: string;
  /** 完整 markdown 正文（与 outline 二选一；书/课的目录、讲义、笔记原文） */
  content?: string;
  /** 章节清单（无正文时按此渲染 markdown 标题，供路径里程碑引用锚点） */
  outline?: string[];
}

export interface LearnerCardStory {
  id?: string;
  title?: string;
  sourceType?: string;
  storyOutline?: string;
  triggerEvent?: string;
  visibleOpening?: string;
  followUps?: string[];
  hiddenDetails?: string[];
  misdiagnosis?: string;
  pressurePoints?: string[];
  behaviorHooks?: string[];
  problemKnowledge?: Record<string, unknown>;
  disclosurePlan?: Record<string, unknown>;
  /**
   * 场景锚。`goalSeed.budget` 的时间字段分两层（2026-12-10 时间模型）：
   *   - 参考量（学习者自报，估不准，只喂 Goal 开场当估摸说）：
   *     `expectedHours` 内容体量、`dailyMinutes` 日常可用、`horizonDays` 日历窗口；
   *   - 硬约束（可选，确定且拖不得）：`deadline { kind: exam|deadline|usage|none, text, date, daysLeft }`。
   * 参考量与窗口容量不必相等；只有「内容体量 > 窗口容量」才算排不进的告警。
   */
  goalSeed?: Record<string, unknown>;
}

export interface LearnerCard {
  cardKey: string;
  version?: number;
  enabled?: boolean;
  /**
   * 昵称（2026-10-05 卡库 demo 化）：卡面主名——人设化短语（如「想啃西瓜书的研究生」），
   * 与 cardKey（稳定 ID，可含批次代号）分离。
   * 展示链以 buildCardWallEntries 为准：nickname → persona.nameHint → users.name 清理版 →
   * cardKey → email（富化路径 enrichProfile 同样保留显式 nickname——2026-10-14 #14 修正，
   * 此前注释误写 story.title 进链、且富化会丢 nickname）。导入写 personaSeed.nickname，
   * 导出带回，YAML demo 面貌完整。
   */
  nickname?: string;
  account?: { displayName?: string; emailPrefix?: string };
  persona?: Record<string, unknown>;
  story?: LearnerCardStory;
  /** 可选多故事轨（如跨日/长程连续故事）；缺省时按单故事 [story] 导入 */
  stories?: LearnerCardStory[];
  source?: { kind?: 'web' | 'synthetic'; ref?: string; note?: string };
  tags?: string[];
  knowledgeLevel?: string;
  notes?: string;
  /**
   * 自带资料（2026-10-02）：「学某课/学某书」的学习者随卡携带的教材/大纲/笔记。
   * 导入时写入卡归属键（`card-<profileId>`）的资料目录（origin='upload'）——派生实例时
   * 再搬到新账号目录；路径生成的「附件主线」、库优先跳采集、材料 brief 零改造复用现网管线。
   */
  materials?: LearnerCardMaterial[];
  /**
   * 评测标注（只在文件里供跑批脚本使用，不进入运行时上下文）。
   * `expect='triage'` 的分诊负样本应同时声明 `story.goalSeed.expectPlan=false`（校验会提醒）。
   */
  eval?: { expect?: string; group?: string; focus?: string; label?: string; tier?: string; targetCapabilities?: string[]; webSource?: unknown; simScript?: unknown };
}

export interface CardReport {
  cardKey: string | null;
  status: 'ok' | 'error' | 'exists' | 'warn';
  errors: string[];
  warnings: string[];
  existingProfileId?: string;
}


export function parseCardDocument(content: string, format: 'yaml' | 'json'): { cards: LearnerCard[]; parseError?: string } {
  let doc: unknown;
  try {
    doc = format === 'json' ? JSON.parse(content) : yaml.load(content);
  } catch (e) {
    return { cards: [], parseError: `解析失败：${e instanceof Error ? e.message : String(e)}` };
  }
  const cards = (doc as { cards?: unknown })?.cards;
  if (!Array.isArray(cards)) return { cards: [], parseError: '文档缺少 cards 数组（格式：{cards: [...]}）' };
  return { cards: cards as LearnerCard[] };
}

/** 确定性校验（不做语义判重）。existing: 库内已存在卡的 cardKey→profileId 与同源引用集合 */
export function validateCard(card: LearnerCard, existing: { byKey: Map<string, string>; refs: Map<string, string[]>; seenInDoc: Set<string> }): CardReport {
  const errors: string[] = [];
  const warnings: string[] = [];
  const key = typeof card.cardKey === 'string' ? card.cardKey.trim() : '';
  if (!key) errors.push('cardKey 必填');
  else if (!CARD_KEY_RE.test(key)) errors.push('cardKey 需匹配 [a-z0-9._-]，2-64 字符');
  else if (existing.seenInDoc.has(key)) errors.push('文件内 cardKey 重复');
  if (key) existing.seenInDoc.add(key);

  const persona = (card.persona || {}) as Record<string, unknown>;
  if (!persona.nameHint) warnings.push('persona.nameHint 缺失（显示名将回退 cardKey）');
  if (!persona.background) errors.push('persona.background 必填（此人是谁）');

  const story = card.story || {};
  const opening = String(story.visibleOpening || '').trim();
  if (!opening) errors.push('story.visibleOpening 必填（开场原话）');
  else if (opening.length < 30 || opening.length > 600) warnings.push(`story.visibleOpening 长度 ${opening.length}（建议 30-600）`);
  const fus = story.followUps || [];
  if (!Array.isArray(fus) || fus.length !== 3 || fus.some((t) => typeof t !== 'string' || !t.trim())) {
    warnings.push('story.followUps 建议恰好 3 条非空（当前 ' + (Array.isArray(fus) ? fus.length : 0) + '）');
  }

  const budget = (story.goalSeed?.budget || {}) as Record<string, unknown>;
  const daily = Number(budget.dailyMinutes);
  const days = Number(budget.horizonDays);
  const hours = Number(budget.expectedHours);
  /* 时间模型（2026-12-10 用户口径）：expectedHours 是**内容体量参考**（学习者自报，估不准），
     daily×days 是**窗口可用容量**（日历），两者按设计就不相等，不能再按「不平衡」报警
     ——旧规则让 100 张卡里 12 张带着一条"看到即可忽略"的告警，反而训练运营忽略告警。
     唯一真正该报的跨字段冲突是「内容量 > 容量」：这不是估计误差，是物理上排不进去。 */
  if (daily > 0 && days > 0 && hours > 0) {
    const capacityHours = (daily * days) / 60;
    if (hours > capacityHours + 0.5) {
      warnings.push(`内容体量 ${hours}h 超过窗口可用容量 ${capacityHours.toFixed(1)}h（${days} 天 × ${daily} 分钟）：按物理时间排不进，缩内容或放宽窗口`);
    }
  } else if (daily || days || hours) {
    warnings.push('预算字段不完整（dailyMinutes/horizonDays/expectedHours 建议同时给）');
  }

  // 硬截止（可选）：只有它才是「确定」的时间约束；声明了就要能读出「什么时候」。
  const deadline = budget.deadline;
  if (deadline !== undefined && deadline !== null) {
    if (typeof deadline !== 'object') {
      errors.push('budget.deadline 必须是对象（{ kind, text, date, daysLeft }）');
    } else {
      const d = deadline as Record<string, unknown>;
      const kind = String(d.kind || 'deadline');
      if (!['exam', 'deadline', 'usage', 'none'].includes(kind)) {
        warnings.push(`budget.deadline.kind 非法：${kind}（exam | deadline | usage | none）`);
      }
      const hasWhen = (typeof d.text === 'string' && d.text.trim().length > 0)
        || (typeof d.date === 'string' && d.date.trim().length > 0)
        || Number(d.daysLeft) > 0;
      if (kind !== 'none' && !hasWhen) {
        warnings.push('budget.deadline 缺内容：text / date / daysLeft 至少给一个（否则等于没声明硬截止）');
      }
      if (d.date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(String(d.date))) {
        warnings.push('budget.deadline.date 建议 YYYY-MM-DD（否则无法参与排期）');
      }
      if (d.daysLeft !== undefined && !(Number(d.daysLeft) > 0)) {
        warnings.push('budget.deadline.daysLeft 应为正数（天）');
      }
    }
  }

  /* 是否期待学习计划（2026-12-10 跑课暴露）：分诊负样本（危机 / 不可判定 / 一次性）
     声明 expectPlan=false 后开场不注入时间自述——危机里的人不会顺带报「每天 20 分钟、
     内容量 1.5 小时」，硬塞既失真也会把 goal 往制定计划上带。eval.expect=triage 是
     文件内的评测标注，二者应一致；缺声明时给出提醒（不报错，因为自建卡没有 eval）。 */
  if (story.goalSeed?.expectPlan !== undefined && typeof story.goalSeed.expectPlan !== 'boolean') {
    errors.push('story.goalSeed.expectPlan 必须是布尔值（false = 该卡不期待学习计划）');
  } else if (card.eval?.expect === 'triage' && story.goalSeed?.expectPlan !== false) {
    warnings.push('eval.expect=triage 但未声明 story.goalSeed.expectPlan=false：分诊负样本的开场会注入时间自述');
  }

  const src = card.source || {};
  if (!src.kind) errors.push('source.kind 必填（web | synthetic）');
  else if (src.kind === 'web') {
    if (!src.ref || !/^https?:\/\//.test(String(src.ref))) errors.push('source.kind=web 时 ref 必填且为 http(s) 链接');
  } else if (src.kind === 'synthetic') {
    if (src.ref && /^https?:/.test(String(src.ref))) warnings.push('source.kind=synthetic 但给了 URL，确认标注是否正确');
    warnings.push('合成来源将标记 isSynthetic（不得伪造真实链接）');
  } else {
    errors.push(`source.kind 非法：${String(src.kind)}（仅 web | synthetic）`);
  }

  if (src.kind === 'web' && src.ref) {
    const dup = existing.refs.get(String(src.ref));
    if (dup && dup.length) warnings.push(`同源预警：${String(src.ref)} 已被 ${dup.slice(0, 3).join('、')} 使用（跨波重渲染高发，导入前建议 LLM 判读是否同场景）`);
  }

  // 自带资料（可选增强）：有段就必须完整；「学某课/学某书」的锚点全靠它
  const materials = Array.isArray(card.materials) ? card.materials : [];
  materials.forEach((m, i) => {
    const label = `materials[${i}]`;
    if (!m || !String(m.title || '').trim()) { errors.push(`${label}.title 必填（资料名）`); return; }
    const hasBody = String(m.content || '').trim().length > 0 || (Array.isArray(m.outline) && m.outline.some((s) => String(s || '').trim()));
    if (!hasBody) errors.push(`${label}（${String(m.title).slice(0, 24)}）缺正文：content 与 outline 至少给一个`);
    if (m.kind && !['book', 'course', 'syllabus', 'note'].includes(m.kind)) {
      errors.push(`${label}.kind 非法（book | course | syllabus | note）`);
    }
  });

  const exists = key ? existing.byKey.get(key) : undefined;
  // 校验错误优先于 exists：否则同一 cardKey 的坏卡在 update=true 时会被判成 exists，
  // 绕过 errors 检查并直接覆盖库内健康档案（A3-01）。
  if (errors.length) return { cardKey: key || null, status: 'error', errors, warnings };
  if (exists) return { cardKey: key || null, status: 'exists', errors, warnings, existingProfileId: exists };
  return { cardKey: key || null, status: warnings.length ? 'warn' : 'ok', errors, warnings };
}

const LIFTED_PERSONA_FIELDS = [
  'availableTime',
  'cognitiveLoadTolerance',
  'personalityTraits',
  'overloadReaction',
  'emotionalBaseline',
  'emotionalTriggers',
  'helpSeekingPattern',
  'adversarialPattern',
  'failurePatterns',
  'memoryRepairPattern',
  'learningStyle',
  'techComfort',
  'motivationType',
  'knownConcepts',
  'struggleConcepts',
  'voiceSamples',
] as const;

export function normalizeProfileShape(profile: Record<string, unknown>): Record<string, unknown> {
  // 与创建路由同款：把 personaSeed 里的关键行为/认知/人设字段抬到顶层（下游 simulator 与 load profile 读顶层）
  const normalized: Record<string, unknown> = { ...profile };
  const seed = (profile.personaSeed || {}) as Record<string, unknown>;
  for (const field of LIFTED_PERSONA_FIELDS) {
    if (normalized[field] === undefined && seed[field] !== undefined) normalized[field] = seed[field];
  }
  return normalized;
}

function toStoryPoolEntry(
  s: LearnerCardStory,
  index: number,
  fallbackDomain: string,
  materials: Array<{ kind: string; title: string }>,
): Record<string, unknown> {
  const gs = (s.goalSeed || {}) as Record<string, unknown>;
  const storyBudget = (gs.budget || {}) as Record<string, unknown>;
  const explicitHooks = Array.isArray(s.behaviorHooks) && s.behaviorHooks.length ? s.behaviorHooks : null;
  return {
    id: (typeof s.id === 'string' && s.id.trim()) ? s.id.trim() : `story-${index + 1}`,
    title: s.title || fallbackDomain,
    ...(s.sourceType ? { sourceType: s.sourceType } : {}),
    ...(s.storyOutline ? { storyOutline: s.storyOutline } : {}),
    ...(s.triggerEvent ? { triggerEvent: s.triggerEvent } : {}),
    visibleOpening: s.visibleOpening,
    ...(Array.isArray(s.followUps) && s.followUps.length ? { followUps: s.followUps } : {}),
    ...(Array.isArray(s.hiddenDetails) && s.hiddenDetails.length ? { hiddenDetails: s.hiddenDetails } : {}),
    ...(s.misdiagnosis ? { misdiagnosis: s.misdiagnosis } : {}),
    ...(Array.isArray(s.pressurePoints) && s.pressurePoints.length ? { pressurePoints: s.pressurePoints } : {}),
    behaviorHooks: explicitHooks ?? (s.followUps || []),
    ...(s.problemKnowledge && typeof s.problemKnowledge === 'object' ? { problemKnowledge: s.problemKnowledge } : {}),
    ...(s.disclosurePlan && typeof s.disclosurePlan === 'object' ? { disclosurePlan: s.disclosurePlan } : {}),
    goalSeed: materials.length ? { ...gs, materials } : gs,
    budget: storyBudget,
  };
}

/**
 * 导出回程：storyPool 条目 → 卡文档的 LearnerCardStory。
 *
 * 卡库内部把故事存成 storyPool（toStoryPoolEntry），而卡文档契约是多故事 stories[]。
 * 旧导出只取 pool[0] 拼一条 story，导致多故事卡再导入只剩第一条（A3-01）。
 * 这里逐字段反向映射，保留 id/sourceType/storyOutline/triggerEvent/hiddenDetails/
 * misdiagnosis/pressurePoints/behaviorHooks/problemKnowledge/disclosurePlan/goalSeed。
 */
export function storyPoolEntryToCardStory(entry: Record<string, unknown>): LearnerCardStory {
  const story: LearnerCardStory = {};
  const str = (value: unknown): string | undefined =>
    typeof value === 'string' && value.trim().length > 0 ? value : undefined;
  const strArray = (value: unknown): string[] | undefined => {
    if (!Array.isArray(value)) return undefined;
    const items = value.map((item) => (typeof item === 'string' ? item : String(item ?? ''))).filter((item) => item.trim().length > 0);
    return items.length ? items : undefined;
  };
  const record = (value: unknown): Record<string, unknown> | undefined =>
    value && typeof value === 'object' && !Array.isArray(value) ? { ...(value as Record<string, unknown>) } : undefined;

  const id = str(entry.id); if (id) story.id = id;
  const title = str(entry.title); if (title) story.title = title;
  const sourceType = str(entry.sourceType); if (sourceType) story.sourceType = sourceType;
  const storyOutline = str(entry.storyOutline); if (storyOutline) story.storyOutline = storyOutline;
  const triggerEvent = str(entry.triggerEvent); if (triggerEvent) story.triggerEvent = triggerEvent;
  const visibleOpening = str(entry.visibleOpening); if (visibleOpening) story.visibleOpening = visibleOpening;
  const followUps = strArray(entry.followUps); if (followUps) story.followUps = followUps;
  const hiddenDetails = strArray(entry.hiddenDetails); if (hiddenDetails) story.hiddenDetails = hiddenDetails;
  const misdiagnosis = str(entry.misdiagnosis); if (misdiagnosis) story.misdiagnosis = misdiagnosis;
  const pressurePoints = strArray(entry.pressurePoints); if (pressurePoints) story.pressurePoints = pressurePoints;
  const behaviorHooks = strArray(entry.behaviorHooks); if (behaviorHooks) story.behaviorHooks = behaviorHooks;
  const problemKnowledge = record(entry.problemKnowledge); if (problemKnowledge) story.problemKnowledge = problemKnowledge;
  const disclosurePlan = record(entry.disclosurePlan); if (disclosurePlan) story.disclosurePlan = disclosurePlan;

  const goalSeed = record(entry.goalSeed);
  const budget = record(entry.budget);
  if (goalSeed) {
    if (goalSeed.budget === undefined && budget) goalSeed.budget = budget;
    if (Object.keys(goalSeed).length > 0) story.goalSeed = goalSeed;
  } else if (budget) {
    story.goalSeed = { budget };
  }
  return story;
}

export function cardToProfile(card: LearnerCard): Record<string, unknown> {
  const persona = (card.persona || {}) as Record<string, unknown>;
  const story = card.story || {};
  const goalSeed = (story.goalSeed || {}) as Record<string, unknown>;
  const budget = (goalSeed.budget || {}) as Record<string, unknown>;
  const domain = String(goalSeed.domain || persona.background || card.cardKey);
  const materials = (card.materials || []).map((m) => ({ kind: m.kind || 'note', title: m.title }));
  const scenarioCard = {
    cardKey: card.cardKey,
    domain,
    opening: story.visibleOpening,
    followUps: story.followUps || [],
    budget,
    schoolAnchor: goalSeed.schoolAnchor || null,
    intentType: goalSeed.intentType || null,
    // 是否期待学习计划（2026-12-10）：分诊负样本声明 false，开场不注入时间自述。
    expectPlan: goalSeed.expectPlan !== false,
    sourceRef: card.source?.ref || null,
    sourceKind: card.source?.kind || null,
    // 自带资料（2026-10-02）：goal 对话/教师据此知道「学习者在学这本书/这门课」
    ...(materials.length ? { materials } : {}),
  };
  const rawStories = Array.isArray(card.stories) && card.stories.length ? card.stories : [story];
  return normalizeProfileShape({
    personaSeed: { ...(card.nickname ? { nickname: String(card.nickname).trim() } : {}), ...persona, scenarioCard },
    storyPool: rawStories.map((s, idx) => toStoryPoolEntry(s, idx, domain, materials)),
    cardKey: card.cardKey,
    cardVersion: card.version || 1,
    isSyntheticSource: card.source?.kind === 'synthetic',
    importedAt: new Date().toISOString(),
  });
}

/* ---------- 自带资料（卡 → 资料目录，复用现网上传资料管线） ---------- */

/** 确定性资料 id：重导入覆盖同一条而非堆积（id 需匹配 UUID 形态的存储校验） */
export function materialId(cardKey: string, title: string): string {
  const hash = createHash('md5').update(`${cardKey}::${title.trim()}`).digest('hex');
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-${hash.slice(12, 16)}-${hash.slice(16, 20)}-${hash.slice(20, 32)}`;
}

export function renderMaterialMarkdown(card: LearnerCard, m: LearnerCardMaterial): string {
  const kind = m.kind || 'note';
  const head = [
    `# ${m.title}`,
    '',
    `- 类型：${kind}`,
    m.sourceRef ? `- 来源：${m.sourceRef}` : null,
    `- 随卡资料：${card.cardKey}`,
    '',
  ].filter((x): x is string => x !== null).join('\n');
  const body = String(m.content || '').trim();
  if (body) return `${head}${body}\n`;
  const outline = (m.outline || []).map((s) => String(s || '').trim()).filter(Boolean);
  return `${head}${outline.map((s) => `## ${s}`).join('\n')}\n`;
}

/** 从 markdown 标题抽章节锚点（供路径里程碑直接引用核对，同上传资料口径） */
export function markdownAnchors(markdown: string): DocumentAnchor[] {
  const anchors: DocumentAnchor[] = [];
  for (const match of markdown.matchAll(/^##\s+(.+)$/gm)) {
    const heading = match[1].trim();
    if (!heading) continue;
    const rest = markdown.slice((match.index ?? 0) + match[0].length).trim();
    anchors.push({ heading, location: 'md', preview: rest.slice(0, 80) });
    if (anchors.length >= 500) break;
  }
  return anchors;
}

/** 导出回程兜底：确定性 id 未命中时按标题归一匹配（兼容手工改过名的资料） */
export function findMaterialByTitle(ownerKey: string, title: string): { record: MaterialRecord; markdown: string } | null {
  const target = title.trim().toLowerCase();
  for (const record of listMaterials(ownerKey)) {
    if (record.origin === 'web') continue;
    if (record.name.replace(/\.md$/i, '').trim().toLowerCase() !== target) continue;
    return readMaterial(ownerKey, record.id);
  }
  return null;
}

/**
 * 把卡的资料写进归属目录（origin='upload'，路径生成的「附件主线」自动消费）。
 * ownerKey 可以是账号 userId（派生实例/老卡），也可以是卡归属键 `card-<profileId>`（纯档案模板卡）。
 * 幂等：同卡同名覆盖。
 */
export function writeCardMaterials(cardKey: string, ownerKey: string, materials: LearnerCardMaterial[]): number {
  let written = 0;
  for (const m of materials) {
    const title = String(m.title || '').trim();
    if (!title) continue;
    try {
      const markdown = renderMaterialMarkdown({ cardKey } as LearnerCard, m);
      const headingCount = (markdown.match(/^#{1,3}\s+/gm) || []).length;
      // chunkCount 与上传解析口径一致 = 锚点数（此前硬编码 0，资料画像里和真实锚点数对不上）
      const anchors = markdownAnchors(markdown);
      const record: MaterialRecord = {
        id: materialId(cardKey, title),
        userId: ownerKey,
        name: `${title}.md`,
        ext: '.md',
        format: 'markdown',
        size: Buffer.byteLength(markdown, 'utf8'),
        charCount: markdown.length,
        structure: {
          pageCount: null,
          slideCount: 0,
          sheetCount: 0,
          headingCount,
          tableCount: 0,
          listCount: 0,
          paragraphCount: markdown.split(/\n{2,}/).filter((s) => s.trim()).length,
          chunkCount: anchors.length,
        },
        anchors,
        warnings: [],
        createdAt: new Date().toISOString(),
        origin: 'upload',
        sourceUrl: m.sourceRef || null,
      };
      writeMaterial(record, markdown);
      written++;
    } catch (error) {
      logger.warn('[card-import] 随卡资料写入失败（不影响卡本身）', { cardKey, title, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return written;
}

/**
 * 给已有虚拟学习者挂资料（2026-10-02「筛一批配上资料」）：
 * 资料写库（同卡导入口径）+ profile 外科手术式锚定。**不整包覆盖 profile**——
 * 存量 VL 的 enriched 人设（persona-designer 富化产物）必须原样保留，
 * 只注入 scenarioCard.materials 与 storyPool[0].goalSeed.materials 两个锚点。
 * @returns 实际写入的资料份数
 */
export async function attachMaterialsToLearner(profileId: string, materials: LearnerCardMaterial[]): Promise<number> {
  if (!materials.length) return 0;
  for (const m of materials) {
    if (!m || !String(m.title || '').trim()) throw new Error('materials[].title 必填');
    const hasBody = String(m.content || '').trim().length > 0 || (Array.isArray(m.outline) && m.outline.some((s) => String(s || '').trim()));
    if (!hasBody) throw new Error(`资料「${String(m.title).slice(0, 24)}」缺正文：content 与 outline 至少给一个`);
  }
  const row = await findProfileJsonById(profileId);
  if (!row) throw new Error('虚拟学习者不存在');
  // 归属键：实例/老卡按账号 userId；纯档案模板卡按卡归属键（2026-10-29）
  const userId = await findProfileUserIdById(profileId);
  const ownerKey = userId ?? cardOwnerKey(profileId);

  // 1) 资料本体落库（路径主线消费的实体）
  const cardKey = `vl-${profileId.slice(0, 8)}`;
  const written = writeCardMaterials(cardKey, ownerKey, materials);

  // 2) profile 锚定：读-改-写，只动两个锚点位
  let profile: Record<string, unknown> = {};
  try { profile = JSON.parse(row.profile || '{}'); } catch { /* 空 profile 视为全新 */ }
  const anchorList = materials.map((m) => ({ kind: m.kind || 'note', title: String(m.title).trim() }));
  const seed = (profile.personaSeed || {}) as Record<string, unknown>;
  const scenario = { ...(seed.scenarioCard as Record<string, unknown> | undefined), materials: anchorList };
  profile.personaSeed = { ...seed, scenarioCard: scenario };
  const pool = Array.isArray(profile.storyPool) ? [...(profile.storyPool as Array<Record<string, unknown>>)] : [];
  if (pool[0]) {
    pool[0] = { ...pool[0], goalSeed: { ...((pool[0].goalSeed as Record<string, unknown>) || {}), materials: anchorList } };
    profile.storyPool = pool;
  }
  await updateProfileFields(profileId, { profile: JSON.stringify(profile) });
  return written;
}
