import { createHash } from 'crypto';
import { logger } from '../../utils/logger';
import { normalizeConceptKey } from '../memory/memory-trace.service';
import {
  MIN_CONFIDENCE,
  MIN_LEXICAL_SIMILARITY,
  type ConceptCandidate,
  type ConceptMergeProposal,
} from './concept-consolidator.types';

/** 比较用归一：去空白/引号/标点，压低大小写与常见虚词差异 */
function normalizeForCompare(text: string): string {
  return String(text || '')
    .replace(/\s+/g, '')
    .replace(/[「」『』“”‘’"'（）()【】[\]]/g, '')
    .replace(/[。．.，,、；;：:！!？?~～\-—…=＝→]/g, '')
    .toLowerCase();
}

function bigrams(text: string): Set<string> {
  const grams = new Set<string>();
  for (let i = 0; i < text.length - 1; i += 1) grams.add(text.slice(i, i + 2));
  if (text.length === 1) grams.add(text);
  return grams;
}

/**
 * 词面相似度（0-1）：包含关系 → 按长度比例给高分；否则用 bigram Dice 系数。
 * 只用于「能不能自动执行」的保守闸门，不用于替代语义判断。
 */
export function lexicalSimilarity(a: string, b: string): number {
  const x = normalizeForCompare(a);
  const y = normalizeForCompare(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  if (x.includes(y) || y.includes(x)) {
    const short = x.length <= y.length ? x : y;
    const long = x.length <= y.length ? y : x;
    return Math.round(Math.min(0.99, 0.6 + 0.4 * (short.length / long.length)) * 100) / 100;
  }
  const gx = bigrams(x);
  const gy = bigrams(y);
  let shared = 0;
  for (const gram of gx) if (gy.has(gram)) shared += 1;
  const dice = (2 * shared) / (gx.size + gy.size);
  return Math.round(dice * 100) / 100;
}

/** 候选指纹：用于节流（同指纹 + 窗口内不重复调 LLM） */
export function candidateFingerprint(candidates: ConceptCandidate[]): string {
  const basis = candidates.map((item) => item.conceptKey).sort().join('\u0001');
  return createHash('sha256').update(basis).digest('hex').slice(0, 32);
}

/**
 * 确定性同形键（outlet 双档/预闸门的「同形」判定，2026-10-07 拍板口径）：
 * `normalizeConceptKey`（写路径机械归一：空白压缩/去引号/去冒号从句/去尾标点）
 * 之后再吃掉**纯字形差异**——大小写、全半角、剩余空白。与 normalizeConceptKey 的分工：
 * 后者是写路径归一（保守，语义字符一个不动）；本函数只回答「这两行是不是同一个词的
 * 两种写法」，判定更宽但仍不碰语义字符（内部顿号/加减号等语义差异不归并，留给 LLM 建议与人审）。
 */
export function conceptFormKey(raw: unknown): string {
  return normalizeConceptKey(raw)
    .toLowerCase()
    // 全角 ASCII 区（！＂＃…ａｚ０９（）等）折回半角；全角空格由下方 \s 吸收
    .replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
    .replace(/\s+/g, '');
}

export interface SameFormGroup {
  /** 同形族键（conceptFormKey） */
  family: string;
  /** 族内互不相同的原始键（≥2 = 确定性残余） */
  variants: string[];
  /** 供确定性胜出者选择用的证据量（每变体：出现次数 + 最近出现） */
  members: Array<{ conceptKey: string; occurrences: number; lastSeenAt: string | null }>;
}

/**
 * 找出同形残余：conceptFormKey 相同、原始键却不同的候选组。
 * 预闸门（D）据此在 LLM observe 之前做确定性归并——残余清零才允许调 LLM。
 */
export function findSameFormGroups(candidates: Array<Pick<ConceptCandidate, 'conceptKey' | 'occurrences' | 'lastSeenAt'>>): SameFormGroup[] {
  const byFamily = new Map<string, SameFormGroup>();
  for (const item of candidates) {
    const key = String(item.conceptKey || '').trim();
    if (!key) continue;
    const family = conceptFormKey(key);
    if (!family) continue;
    const group = byFamily.get(family) ?? { family, variants: [], members: [] };
    if (!group.variants.includes(key)) {
      group.variants.push(key);
      group.members.push({ conceptKey: key, occurrences: Number(item.occurrences || 0), lastSeenAt: item.lastSeenAt ?? null });
    }
    byFamily.set(family, group);
  }
  return Array.from(byFamily.values()).filter((group) => group.variants.length > 1);
}

/**
 * 确定性胜出者（同形族里哪个原始键活下来）：提取次数多者 → 最近出现者 → 更短者
 * （更接近 normalizeConceptKey 的主干形式）→ 字典序。全序、可重放、不依赖 LLM。
 */
export function pickDeterministicWinner(group: SameFormGroup): string {
  return group.members.slice().sort((a, b) => {
    const byCount = b.occurrences - a.occurrences;
    if (byCount !== 0) return byCount;
    const byRecency = new Date(b.lastSeenAt || 0).getTime() - new Date(a.lastSeenAt || 0).getTime();
    if (byRecency !== 0) return byRecency;
    if (a.conceptKey.length !== b.conceptKey.length) return a.conceptKey.length - b.conceptKey.length;
    return a.conceptKey.localeCompare(b.conceptKey);
  })[0].conceptKey;
}

export type ProposalTrack = 'auto' | 'review';

/**
 * 双档分类（C，任务书拍板）：高置信自动档 = proposal.autoApplicable 且名称完全同形
 * （conceptFormKey 归一后相等）→ 自动执行，不等人工；其余（近形/语义近义，需人判断）
 * 一律进人审队列。ambiguous/dropCandidates 恒为人审项（它们本来就是 LLM 拿不准的）。
 */
export function classifyProposals(proposals: ConceptMergeProposal[]): Array<ConceptMergeProposal & { track: ProposalTrack }> {
  return (proposals ?? []).map((proposal) => {
    const canonicalForm = conceptFormKey(proposal.canonical);
    const sameForm = (proposal.aliases ?? []).length > 0
      && (proposal.aliases ?? []).every((alias) => conceptFormKey(alias) === canonicalForm);
    return { ...proposal, track: (proposal.autoApplicable && sameForm ? 'auto' : 'review') as ProposalTrack };
  });
}

function strongerEvidenceRow(a: TraceRow, b: TraceRow): TraceRow {
  // 证据强度全序（确定性）：提取次数多者 → masteryScore 高者 → lastSeenAt 新者
  const countA = Number(a.extractionCount || 0);
  const countB = Number(b.extractionCount || 0);
  if (countA !== countB) return countA > countB ? a : b;
  const masteryA = Number(a.masteryScore || 0);
  const masteryB = Number(b.masteryScore || 0);
  if (masteryA !== masteryB) return masteryA > masteryB ? a : b;
  return timeOf(a.lastSeenAt || 0) >= timeOf(b.lastSeenAt || 0) ? a : b;
}

function fsrsQuadOwner(fromRow: TraceRow, toRow: TraceRow): TraceRow | null {
  // FSRS 四元组同生同灭（lapses/reps 是 stability 的判据，不能与 stability 分家——见 buildMergedFields）
  const fromS = Number(fromRow.fsrsStability);
  const toS = Number(toRow.fsrsStability);
  const fromOk = Number.isFinite(fromS);
  const toOk = Number.isFinite(toS);
  if (!fromOk && !toOk) return null;
  if (!fromOk) return toRow;
  if (!toOk) return fromRow;
  return fromS > toS ? fromRow : toRow;
}

/**
 * key 级归并的字段语义（A：memory_traces 双行并一行，任务书拍板 2026-10-07，见 KEY_MERGE_SURFACE_DOC）：
 * - masteryScore / stability 取**证据更强一方**（与 mastery 同侧，label 语义不倒退）；
 * - extractionCount **求和**（两键是同一概念被拆开计数，都是真实提取；
 *   注意与 legacy `buildMergedFields` 的取 max 不同——那条口径只服务旧破坏性 merge 的回滚）；
 * - lastSeenAt 取最新；**dueAt 重排取最早**（宁可早捞，不可漏捞）；
 * - FSRS 四元组取 **stability 大者整组**（stability/difficulty/lapses/reps 不可拆分携带）；
 * - ktMasteryEma 按观测数（extractionCount 作代理）加权；
 * - conceptKey 收敛到目标键；label/source/pathId 保留目标行原文。
 */
export function buildKeyMergeFields(fromRow: TraceRow, toRow: TraceRow, toKey: string): TraceRow {
  const stronger = strongerEvidenceRow(fromRow, toRow);
  const fields: TraceRow = {
    conceptKey: toKey,
    masteryScore: Number(stronger.masteryScore ?? toRow.masteryScore ?? 0),
    stability: stronger.stability ?? toRow.stability ?? 'developing',
    extractionCount: Number(fromRow.extractionCount || 0) + Number(toRow.extractionCount || 0),
    lastSeenAt: maxDateOf([fromRow.lastSeenAt, toRow.lastSeenAt]) ?? toRow.lastSeenAt ?? null,
    dueAt: minDateOf([fromRow.dueAt, toRow.dueAt]) ?? toRow.dueAt ?? null,
  };
  const fsrs = fsrsQuadOwner(fromRow, toRow);
  if (fsrs) {
    fields.fsrsStability = fsrs.fsrsStability;
    fields.fsrsDifficulty = fsrs.fsrsDifficulty ?? null;
    fields.fsrsLapses = fsrs.fsrsLapses ?? null;
    fields.fsrsReps = fsrs.fsrsReps ?? null;
  }
  let ktWeighted = 0;
  let ktWeights = 0;
  for (const member of [fromRow, toRow]) {
    const kt = Number(member.ktMasteryEma);
    if (!Number.isFinite(kt)) continue;
    const weight = Number(member.extractionCount) > 0 ? Number(member.extractionCount) : 1;
    ktWeighted += kt * weight;
    ktWeights += weight;
  }
  if (ktWeights > 0) fields.ktMasteryEma = Math.round((ktWeighted / ktWeights) * 1000) / 1000;
  return fields;
}

export type MisconceptionStatus = 'suspected' | 'confirmed' | 'addressed';

const MISCONCEPTION_STATUSES: ReadonlySet<string> = new Set<MisconceptionStatus>(['suspected', 'confirmed', 'addressed']);

/**
 * 同一误解的多条台账行并入后的状态（概念归并的冲突行并入、misconception-ledger 的同哈希归并共用）。
 *
 * 「已消除」只在每一条都已消除时才成立：只要还有一条仍活跃，并入后的这一条就必须保持活跃。
 * 2026-12-06 修正：此前概念归并这边按 `MISCONCEPTION_STATUS_RANK` 取「更重的一档」，而那个序把
 * addressed 排在最上面——一条已消除 + 一条仍 confirmed 的误区，并入后直接被结案；之后它既不再
 * 注入课堂，也不再压低 FSRS，等于合并重复行时顺手把活跃误解静默销案。
 */
export function mergeMisconceptionStatuses(...statuses: unknown[]): MisconceptionStatus {
  const valid = statuses
    .map((status) => String(status ?? ''))
    .filter((status): status is MisconceptionStatus => MISCONCEPTION_STATUSES.has(status));
  if (valid.length === 0) return 'suspected';
  if (valid.every((status) => status === 'addressed')) return 'addressed';
  return valid.some((status) => status === 'confirmed') ? 'confirmed' : 'suspected';
}

/**
 * 信念条目并入（learner_projections scope='beliefs' 的 payload.beliefs）：
 * pKnowL 按观测数加权、observations 求和、lastObservedAt 取新（ISO 字符串序）、tier 取非空。
 */
type BeliefEntryLike = {
  observations?: unknown;
  pKnowL?: unknown;
  lastObservedAt?: unknown;
  tier?: unknown;
};

export function mergeBeliefEntries(from: unknown, to: unknown): Record<string, unknown> {
  const source = from as BeliefEntryLike | null | undefined;
  const target = to as BeliefEntryLike | null | undefined;
  const obsFrom = Number(source?.observations || 0);
  const obsTo = Number(target?.observations || 0);
  const observations = obsFrom + obsTo;
  const pFrom = Number(source?.pKnowL);
  const pTo = Number(target?.pKnowL);
  const pKnowL = observations > 0 && Number.isFinite(pFrom) && Number.isFinite(pTo)
    ? Math.round(((pTo * obsTo + pFrom * obsFrom) / observations) * 1000) / 1000
    : (Number.isFinite(pTo) ? pTo : pFrom);
  const lastFrom = String(source?.lastObservedAt || '');
  const lastTo = String(target?.lastObservedAt || '');
  const tier = target?.tier ?? source?.tier;
  return {
    pKnowL,
    observations,
    lastObservedAt: (lastTo >= lastFrom ? lastTo : lastFrom) || target?.lastObservedAt || source?.lastObservedAt,
    ...(tier ? { tier } : {}),
  };
}

/**
 * 校验模型建议：① canonical/aliases 必须来自候选 ② 把握度闸门 ③ 词面闸门（决定能否自动执行）
 * ④ 已执行 canonical 过滤（P1-17）。
 *
 * - 词面闸门（P2-24 修复）：yaml rule 7 声明「字面高度接近才给 merges」——此前只赋给 autoApplicable、
 *   不决定 merges 成员资格 → 语义远距的猜测凭 confidence>0.8 留在建议里（DB pcl_4f95acb2）。
 *   现在 lexicalSimilarity < MIN_LEXICAL_SIMILARITY 的建议**降级进 ambiguous**（与 confidence 闸门并列），
 *   merges 成员资格与 yaml 声明对齐。
 * - `appliedCanonicals`（P1-17）：上一次已执行（apply）的 canonical，本轮不再重复建议——
 *   服务注释原称「whitelist 已写入 payload 防重复建议」但代码里没有这层过滤，此处补上。
 */
interface ParsedMergeSuggestion {
  canonical?: unknown;
  aliases?: unknown;
  confidence?: unknown;
  rationale?: unknown;
}

interface ParsedAmbiguousPair {
  a?: unknown;
  b?: unknown;
  reason?: unknown;
}

interface ParsedDropCandidate {
  conceptKey?: unknown;
  reason?: unknown;
}

export function validateConsolidation(input: {
  candidates: ConceptCandidate[];
  parsed: {
    merges?: ParsedMergeSuggestion[];
    ambiguous?: ParsedAmbiguousPair[];
    dropCandidates?: ParsedDropCandidate[];
  } | null | undefined;
  /** 已执行的 canonical（不再重复建议） */
  appliedCanonicals?: Iterable<string>;
  /** outlet(R7)：人审驳回的 canonical（与已执行同样不再重复建议，理由文案区分） */
  rejectedCanonicals?: Iterable<string>;
  /** outlet(R7 复核)：人审驳回的 ambiguous 对（任一方向同形匹配都算同一对，不再重复给出） */
  rejectedPairs?: Array<{ a: string; b: string }>;
  /** outlet(R7 复核)：已在人审队列的 ambiguous 对——不再重复提出，也不得转正为 auto 建议 */
  pendingAmbiguousPairs?: Array<{ a: string; b: string }>;
  /** outlet(R7)：人审驳回的散键清理（dropCandidates 不再重复给出） */
  rejectedDrops?: Iterable<string>;
}): {
  proposals: ConceptMergeProposal[];
  ambiguous: Array<{ a: string; b: string; reason: string }>;
  dropCandidates: Array<{ conceptKey: string; reason: string }>;
} {
  const known = new Set(input.candidates.map((item) => item.conceptKey));
  const applied = new Set<string>(
    Array.from(input.appliedCanonicals ?? []).map((item) => String(item || '').trim()).filter(Boolean),
  );
  const rejectedKeys = new Set<string>(
    Array.from(input.rejectedCanonicals ?? []).map((item) => String(item || '').trim()).filter(Boolean),
  );
  const rejectedDropKeys = new Set<string>(
    Array.from(input.rejectedDrops ?? []).map((item) => String(item || '').trim()).filter(Boolean),
  );
  const pairKeyOf = (a: string, b: string): string => {
    const fa = conceptFormKey(a);
    const fb = conceptFormKey(b);
    return fa && fb ? (fa < fb ? `${fa}\u0001${fb}` : `${fb}\u0001${fa}`) : '';
  };
  const rejectedPairKeys = new Set<string>(
    (input.rejectedPairs ?? []).map((pair) => pairKeyOf(pair.a, pair.b)).filter(Boolean),
  );
  const queuedPairKeys = new Set<string>(
    (input.pendingAmbiguousPairs ?? []).map((pair) => pairKeyOf(pair.a, pair.b)).filter(Boolean),
  );
  const ambiguous: Array<{ a: string; b: string; reason: string }> = [];
  const proposals: ConceptMergeProposal[] = [];

  for (const raw of Array.isArray(input.parsed?.merges) ? input.parsed!.merges! : []) {
    const canonical = String(raw?.canonical || '').trim();
    const aliasValues: string[] = (Array.isArray(raw?.aliases) ? raw.aliases : [])
      .map((item: unknown) => String(item || '').trim())
      .filter((item: string) => !!item && item !== canonical);
    const aliases: string[] = Array.from(new Set<string>(aliasValues));
    if (!canonical || aliases.length === 0) continue;
    if (!known.has(canonical) || !aliases.every((alias) => known.has(alias))) {
      logger.warn('[profile-concept-consolidate] 丢弃越界建议（概念名不在候选里）', { canonical, aliases });
      continue;
    }
    // P1-17：已执行的 canonical 不再重复建议（whitelist 过滤的代码落点）
    if (applied.has(canonical)) {
      ambiguous.push({ a: canonical, b: aliases[0], reason: '该规范键已执行过归并，本轮不重复建议' });
      continue;
    }
    // outlet(R7)：人审驳回的 canonical 同样不再重复建议（留痕见 audit.rejected）
    if (rejectedKeys.has(canonical)) {
      ambiguous.push({ a: canonical, b: aliases[0], reason: '该规范键已被人审驳回，本轮不重复建议' });
      continue;
    }
    // outlet(R7 复核)：已在人审队列的对（任一方向同形匹配）不再提出——队列里已有，等人工
    // apply/reject；不滤掉会以 auto 档重新出现并被误当可自动执行项。
    const notQueuedAliases = aliases.filter((alias) => !queuedPairKeys.has(pairKeyOf(canonical, alias)));
    if (notQueuedAliases.length === 0) continue;
    const confidence = typeof raw?.confidence === 'number' ? Math.max(0, Math.min(1, raw.confidence)) : 0;
    const rationale = String(raw?.rationale || '').trim();
    const lexical = notQueuedAliases.reduce((max, alias) => Math.max(max, lexicalSimilarity(canonical, alias)), 0);

    if (confidence < MIN_CONFIDENCE) {
      ambiguous.push({ a: canonical, b: notQueuedAliases[0], reason: `把握度 ${confidence} 低于阈值（${rationale || '未说明'}）` });
      continue;
    }
    // P2-24：词面闸门决定 merges 成员资格（与 yaml rule 7 对齐），不再只影响 autoApplicable
    if (lexical < MIN_LEXICAL_SIMILARITY) {
      ambiguous.push({ a: canonical, b: notQueuedAliases[0], reason: `词面相似度 ${lexical} 低于阈值（语义远距，需人工确认；${rationale || '未说明'}）` });
      continue;
    }
    proposals.push({
      canonical,
      aliases: notQueuedAliases,
      confidence,
      rationale,
      lexicalSimilarity: lexical,
      autoApplicable: true,
    });
  }

  for (const raw of Array.isArray(input.parsed?.ambiguous) ? input.parsed!.ambiguous! : []) {
    const a = String(raw?.a || '').trim();
    const b = String(raw?.b || '').trim();
    if (!a || !b || !known.has(a) || !known.has(b)) continue;
    // outlet(R7 复核)：人审驳回过的对（任一方向同形匹配）不再重复给出——否则 LLM 下轮
    // 再提出同一对会重新进队列，reject 的「不再重复给出」承诺不成立。
    const pairKey = pairKeyOf(a, b);
    if (rejectedPairKeys.has(pairKey)) continue;
    // 已在人审队列的对不再直通映射（previous.ambiguous 已随审计滚动携带，重复入队会膨胀）
    if (queuedPairKeys.has(pairKey)) continue;
    ambiguous.push({ a, b, reason: String(raw?.reason || '').trim() });
  }

  const dropCandidates = (Array.isArray(input.parsed?.dropCandidates) ? input.parsed!.dropCandidates! : [])
    .map((raw) => ({ conceptKey: String(raw?.conceptKey || '').trim(), reason: String(raw?.reason || '').trim() }))
    .filter((item: { conceptKey: string }) => item.conceptKey && known.has(item.conceptKey))
    // outlet(R7)：人审驳回过的散键清理不再重复给出
    .filter((item: { conceptKey: string }) => !rejectedDropKeys.has(item.conceptKey));

  return { proposals, ambiguous, dropCandidates };
}

export type TraceRow = Record<string, unknown>;

export interface MergeExecutionPlan {
  canonical: string;
  aliases: string[];
  winnerId: string;
  /** 并合后要写进胜出者的字段（保留信息，不制造倒退） */
  mergedFields: TraceRow;
  /** 胜出者合并前整行（回滚用） */
  winnerBefore: TraceRow | null;
  /** 被删除行的整行快照（回滚用） */
  deletedRows: TraceRow[];
}

function maxOf(values: number[], fallback: number): number {
  const finite = values.filter((value) => Number.isFinite(value));
  return finite.length > 0 ? Math.max(...finite) : fallback;
}

function timeOf(value: unknown): number {
  return new Date(value as string | number).getTime();
}

export function minDateOf(values: Array<unknown>): Date | null {
  const times = values
    .map((value) => (value ? timeOf(value) : NaN))
    .filter((time) => Number.isFinite(time));
  return times.length > 0 ? new Date(Math.min(...times)) : null;
}

export function maxDateOf(values: Array<unknown>): Date | null {
  const times = values
    .map((value) => (value ? timeOf(value) : NaN))
    .filter((time) => Number.isFinite(time));
  return times.length > 0 ? new Date(Math.max(...times)) : null;
}

/**
 * 并合字段：**不是删掉多余行就算了**——被删那条更早的排期、更高的掌握度、知识状态 EMA
 * 都必须并进胜出者，否则「合并」等于让记忆状态倒退。
 * - dueAt 取最早（宁可早捞，不可漏捞）
 * - masteryScore 取最高；extractionCount 取最大（该字段语义已脏，求和会放大噪声）
 * - ktMasteryEma 按观测数（extractionCount 作代理）加权
 * - FSRS 状态取最稳固的那条（无法定义"并合"两个调度状态，取信息量最大的）
 * - label 保留胜出者原文（不改用户看到的名字）；conceptKey 收敛到规范键
 */
export function buildMergedFields(members: TraceRow[], winner: TraceRow, canonical: string): TraceRow {
  let ktWeighted = 0;
  let ktWeights = 0;
  for (const member of members) {
    const kt = Number(member.ktMasteryEma);
    if (!Number.isFinite(kt)) continue;
    const weight = Number(member.extractionCount) > 0 ? Number(member.extractionCount) : 1;
    ktWeighted += kt * weight;
    ktWeights += weight;
  }
  const withFsrs = members.filter((member) => Number.isFinite(Number(member.fsrsStability)));
  const bestFsrs = withFsrs.length > 0
    ? withFsrs.reduce((best, current) => (Number(current.fsrsStability) > Number(best.fsrsStability) ? current : best))
    : null;

  const merged: TraceRow = {
    conceptKey: canonical,
    label: winner.label || canonical,
    masteryScore: maxOf(members.map((member) => Number(member.masteryScore)), Number(winner.masteryScore) || 0),
    extractionCount: maxOf(members.map((member) => Number(member.extractionCount)), Number(winner.extractionCount) || 0),
    lastSeenAt: maxDateOf(members.map((member) => member.lastSeenAt)) ?? winner.lastSeenAt ?? null,
    dueAt: minDateOf(members.map((member) => member.dueAt)) ?? winner.dueAt ?? null,
  };
  if (ktWeights > 0) merged.ktMasteryEma = Math.round((ktWeighted / ktWeights) * 1000) / 1000;
  if (bestFsrs) {
    merged.fsrsStability = bestFsrs.fsrsStability;
    merged.fsrsDifficulty = bestFsrs.fsrsDifficulty ?? null;
    // 失误次数随稳定性的同一成员一起带走（Relearning 判据，不能与 stability 分家）
    merged.fsrsLapses = bestFsrs.fsrsLapses ?? null;
    // 复习次数同理（口径是"FSRS 调度过的复习"，与 extractionCount 不同）
    merged.fsrsReps = bestFsrs.fsrsReps ?? null;
  }
  return merged;
}

/**
 * 合并执行计划：优先保留「名字已等于规范键」的那条（避免改键撞唯一约束），
 * 否则按 extractionCount → masteryScore → lastSeenAt 选胜出者；其余删除但留整行快照。
 */
export function planMerge(rows: TraceRow[], canonical: string, aliases: string[]): MergeExecutionPlan | null {
  const family = new Set([canonical, ...aliases].map((key) => normalizeConceptKey(key)));
  const members = rows.filter((row) => family.has(normalizeConceptKey(String(row.conceptKey || ''))));
  if (members.length < 2) return null;

  const exact = members.find((row) => row.conceptKey === canonical);
  const winner = exact ?? members.slice().sort((a, b) => {
    const byCount = Number(b.extractionCount || 0) - Number(a.extractionCount || 0);
    if (byCount !== 0) return byCount;
    const byMastery = Number(b.masteryScore || 0) - Number(a.masteryScore || 0);
    if (byMastery !== 0) return byMastery;
    return new Date((b.lastSeenAt || 0) as string | number | Date).getTime() - new Date((a.lastSeenAt || 0) as string | number | Date).getTime();
  })[0];

  return {
    canonical,
    aliases,
    winnerId: winner.id as string,
    mergedFields: buildMergedFields(members, winner, canonical),
    winnerBefore: { ...winner },
    deletedRows: members.filter((row) => row.id !== winner.id).map((row) => ({ ...row })),
  };
}
