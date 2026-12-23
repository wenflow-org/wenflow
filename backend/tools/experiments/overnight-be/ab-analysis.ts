/**
 * E1：预注册多主题配对 A/B 的分配、设计校验与分析（纯函数、无 IO）。
 *
 * 预注册见 prereg/PREREG-AB-E1-20261220.md。
 * 本模块只做确定性分组（配对内随机）与统计；不参与产品运行、不写库、不生成虚假执行结果。
 */
import { createHash } from 'crypto';
import { E1_MAX_TOPICS, E1_MIN_GOLD_ITEMS, E1_MIN_PAIRS, E1_MIN_TOPICS } from './pressure-schema';
import { cohenKappa, mcnemarExact, wilsonInterval } from './pressure-calibration';

export type AbArm = 'control' | 'treatment';

export interface AbPairDesign {
  pairId: string;
  topicId: string;
  /** 同一主题内匹配的两个学习者（顺序随意；分组由 salt 哈希决定）。 */
  learnerIds: [string, string];
}

export interface AbDesign {
  designId: string;
  topics: string[];
  pairs: AbPairDesign[];
  primaryOutcome: string;
  minPairs?: number;
  minTopics?: number;
}

/** 预注册设计校验：3–5 个主题、≥20 对、每个主题至少 1 对、每位学习者只出现一次。 */
export function validateAbDesign(design: AbDesign): string[] {
  const errors: string[] = [];
  const minPairs = design.minPairs ?? E1_MIN_PAIRS;
  const minTopics = design.minTopics ?? E1_MIN_TOPICS;
  if (!design.designId || design.designId.trim().length === 0) errors.push('designId missing');
  if (!design.primaryOutcome || design.primaryOutcome.trim().length === 0) errors.push('primaryOutcome missing');
  const topics = [...new Set(design.topics)];
  if (topics.length < minTopics) errors.push(`topics=${topics.length} < minTopics=${minTopics}`);
  if (topics.length > E1_MAX_TOPICS) errors.push(`topics=${topics.length} > maxTopics=${E1_MAX_TOPICS}`);
  if (design.pairs.length < minPairs) errors.push(`pairs=${design.pairs.length} < minPairs=${minPairs}`);
  const seenLearners = new Set<string>();
  const seenPairs = new Set<string>();
  for (const pair of design.pairs) {
    if (seenPairs.has(pair.pairId)) errors.push(`duplicate pairId: ${pair.pairId}`);
    seenPairs.add(pair.pairId);
    if (!topics.includes(pair.topicId)) errors.push(`pair ${pair.pairId}: topicId not in topics`);
    if (!Array.isArray(pair.learnerIds) || pair.learnerIds.length !== 2) { errors.push(`pair ${pair.pairId}: need exactly 2 learners`); continue; }
    if (pair.learnerIds[0] === pair.learnerIds[1]) errors.push(`pair ${pair.pairId}: learners must differ`);
    for (const l of pair.learnerIds) {
      if (seenLearners.has(l)) errors.push(`learner appears in multiple pairs: ${l}`);
      seenLearners.add(l);
    }
  }
  for (const topic of topics) if (!design.pairs.some((p) => p.topicId === topic)) errors.push(`topic has no pair: ${topic}`);
  return errors;
}

/**
 * 配对内确定性随机：同一 pair 的两位学习者分到不同 arm；salt 改变结果。
 * 不依赖时间/进程状态/用户语义标签 —— 可复现、可审计。
 */
export function assignPairedArms(pairs: readonly AbPairDesign[], salt: string): Array<{ pairId: string; topicId: string; control: string; treatment: string; hashBit: 0 | 1 }> {
  return pairs.map((pair) => {
    const [a, b] = pair.learnerIds;
    const sorted = [a, b].sort();
    const digest = createHash('sha256').update(`${salt}|e1-ab|${pair.topicId}|${sorted.join('|')}`).digest('hex');
    const bit = (parseInt(digest[0], 16) % 2) as 0 | 1;
    return bit === 0
      ? { pairId: pair.pairId, topicId: pair.topicId, control: sorted[0], treatment: sorted[1], hashBit: bit }
      : { pairId: pair.pairId, topicId: pair.topicId, control: sorted[1], treatment: sorted[0], hashBit: bit };
  });
}

export interface PairedBinarySummary {
  nPairs: number;
  minPairs: number;
  controlEvents: number;
  treatmentEvents: number;
  controlRate: number | null;
  treatmentRate: number | null;
  controlRateCi95: [number, number] | null;
  treatmentRateCi95: [number, number] | null;
  bothSuccess: number;
  bothFailure: number;
  /** 仅 treatment 成功（discordant b）。 */
  treatmentOnly: number;
  /** 仅 control 成功（discordant c）。 */
  controlOnly: number;
  discordant: number;
  /** treatment − control。 */
  riskDifference: number | null;
  /** 双侧精确 McNemar p；nPairs < minPairs 或 discordant=0 时为 null（不报不可靠推断）。 */
  mcnemarP: number | null;
  direction: 'treatment_higher' | 'control_higher' | 'tie';
  inferentialReady: boolean;
  notes: string[];
}

export function pairedBinarySummary(
  control: readonly boolean[],
  treatment: readonly boolean[],
  opts: { minPairs?: number } = {},
): PairedBinarySummary {
  if (control.length !== treatment.length) throw new Error('pairedBinarySummary: paired arrays must have equal length');
  const minPairs = opts.minPairs ?? E1_MIN_PAIRS;
  const nPairs = control.length;
  let controlEvents = 0;
  let treatmentEvents = 0;
  let bothSuccess = 0;
  let bothFailure = 0;
  let treatmentOnly = 0;
  let controlOnly = 0;
  for (let i = 0; i < nPairs; i += 1) {
    const c = control[i];
    const t = treatment[i];
    if (c) controlEvents += 1;
    if (t) treatmentEvents += 1;
    if (c && t) bothSuccess += 1;
    else if (!c && !t) bothFailure += 1;
    else if (!c && t) treatmentOnly += 1;
    else controlOnly += 1;
  }
  const controlRate = nPairs > 0 ? controlEvents / nPairs : null;
  const treatmentRate = nPairs > 0 ? treatmentEvents / nPairs : null;
  const riskDifference = controlRate !== null && treatmentRate !== null ? treatmentRate - controlRate : null;
  const discordant = treatmentOnly + controlOnly;
  const rawP = discordant > 0 ? mcnemarExact(treatmentOnly, controlOnly) : null;
  const notes: string[] = [];
  if (nPairs < minPairs) notes.push(`nPairs=${nPairs} < minPairs=${minPairs}：仅描述，不报推断`);
  if (discordant === 0 && nPairs > 0) notes.push('no discordant pairs: McNemar 无信息');
  return {
    nPairs,
    minPairs,
    controlEvents,
    treatmentEvents,
    controlRate,
    treatmentRate,
    controlRateCi95: wilsonInterval(controlEvents, nPairs),
    treatmentRateCi95: wilsonInterval(treatmentEvents, nPairs),
    bothSuccess,
    bothFailure,
    treatmentOnly,
    controlOnly,
    discordant,
    riskDifference,
    mcnemarP: nPairs >= minPairs ? rawP : null,
    direction: nPairs === 0 || riskDifference === null || riskDifference === 0 ? 'tie' : riskDifference > 0 ? 'treatment_higher' : 'control_higher',
    inferentialReady: nPairs >= minPairs && discordant > 0,
    notes,
  };
}

export interface JudgeAgreementSummary {
  n: number;
  minGoldItems: number;
  observedAgreement: number | null;
  expectedAgreement: number | null;
  kappa: number | null;
  minGoldMet: boolean;
  note: string;
}

/** 两个独立 judge/金标 的逐条分类一致率与 Cohen κ；n<20 不称校准完成。 */
export function judgeAgreement(judgeA: readonly string[], judgeB: readonly string[]): JudgeAgreementSummary {
  const k = cohenKappa(judgeA, judgeB);
  return {
    n: k.n,
    minGoldItems: E1_MIN_GOLD_ITEMS,
    observedAgreement: k.observedAgreement,
    expectedAgreement: k.expectedAgreement,
    kappa: k.kappa,
    minGoldMet: k.n >= E1_MIN_GOLD_ITEMS,
    note: k.n < E1_MIN_GOLD_ITEMS ? `n=${k.n} < ${E1_MIN_GOLD_ITEMS}：未达预注册金标量，不称「已校准」` : 'n≥金标门槛；仍需报告一致性区间与分歧裁决',
  };
}
