/**
 * 隐藏自评信号（selfAssessmentSignal）：从学生本轮原话确定性提取（2026-11-30 源头修复）。
 *
 * 为什么不再让模型产出（全库 7,165 个回合的实测，见
 * doc/local/TEACHING-OBSERVER-SPLIT-PLAN-2026-11-30.md §11）：
 * 旧实现让 teaching-turn 在同一次输出里顺带填这个字段，但填出来的值跟的是模型自己刚判完的
 * understanding / emotionalState，不是学生原话里的自评——
 *   - understanding ≥ 0.8 时 36.6% 给 high；< 0.35 时只有 4.3% 给 high、83.2% 不给
 *   - 学生说「不懂 / 不明白 / 不会」的 143 个回合里，20.3% 被标成 high
 *   - 模型给 high 的 1,548 个回合里，1,272 个（82%）学生原话里没有任何自评表述（「好，明天见」「A」也是 high）
 * 同一个模型在同一次输出里既判理解度又判自评，后者被前者带着走（光环效应），不是改措辞能修的；
 * 挪给只看对话的旁路 observer 也对不上（与 speaker 精确一致 28%，改措辞后 67.5%）。
 *
 * 现在的做法：字段照旧写进 analysis（下游 calibration.service 按会话读它），但改由代码从
 * 学生本轮原话确定性提取——与 confusionPoints 只从有证据的误解派生同一思路：
 * 对一个已被证明不可靠的模型信号，不再保留免检通道。
 *
 * 口径（显式、可审计、可扩展；宁可漏不可错）：
 * - high：第一人称的掌握 / 顿悟表述（我懂了、明白了、原来如此、这个简单、有把握）
 * - low：第一人称的吃力表述（不懂、我不会做、好难、没思路、我卡住了、没底、有点懵）
 * - medium：high 与 low 同现；打了折扣的掌握（有点懂）；对某一点拿不准（不太确定、说不好）；
 *   对自己的答案留了余地（应该是……吧）
 * - 不给：礼貌应答（好的 / 嗯 / 记住了）、对事情而非自己的描述（「卡在那批客户」「不会拖到验收」
 *   「比例看着有点虚」）、让步式（「看着简单，其实……」）、对过去的回顾（「上次没搞懂」）
 *
 * 已知局限：词表抓不到改写（「脑子里转不开」这类要靠同义扩展）；它度量的是「学生有没有说
 * 自评的话」，不是真实掌握度——「懂了」恰恰是常见的高估来源，是否高估要由消费方结合
 * 检查点结果判断（见 calibration.service）。
 */

export type SelfAssessmentSignal = 'high' | 'medium' | 'low';

import { decide, isDecisionConfigured, isDecisionEnabled } from '../decision';
import type { DecisionCallOptions, DecisionRequest, DecisionResponse } from '../decision/types';

export interface SelfAssessmentVerdict {
  signal: SelfAssessmentSignal | null;
  source: 'decision' | 'pattern';
  confidence?: number;
}

export interface SelfAssessmentResolveOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
  decideImpl?: (
    request: DecisionRequest,
    options?: DecisionCallOptions
  ) => Promise<Pick<DecisionResponse, 'answers' | 'model' | 'provider'>>;
}

const SELF_ASSESSMENT_CONFIDENCE_MIN = 0.75;
const SELF_ASSESSMENT_TIMEOUT_MS = 1800;

/**
 * 「过去框架」：命中点前面（同一分句内）是「上次 / 之前 / 当时……」，说明在回顾当时的状态，
 * 不是本轮自评——「之前没搞懂，现在懂了」该算 high，「上次觉得都看懂了，结果忘了」不该算 high。
 */
const PAST_FRAME = /(?:上次|上回|之前|以前|当时|那时候|那会儿|原先|本来|刚才|那一次|过去)[^，,。！？!?；;\n]*$/;
const PAST_FRAME_WINDOW = 16;

function isPastFrame(text: string, index: number): boolean {
  return PAST_FRAME.test(text.slice(Math.max(0, index - PAST_FRAME_WINDOW), index));
}

/** 命中且不在过去框架里（pattern 必须带 g 标志） */
function hitsOutsidePastFrame(text: string, pattern: RegExp): boolean {
  for (const match of text.matchAll(pattern)) {
    if (!isPastFrame(text, match.index ?? 0)) return true;
  }
  return false;
}

function splitSentences(text: string): string[] {
  return text.split(/[。！？!?；;\n]/).map((sentence) => sentence.trim()).filter(Boolean);
}

function splitClauses(sentence: string): string[] {
  return sentence.split(/[，,]/).map((clause) => clause.trim()).filter(Boolean);
}

// ---------- high：掌握 / 顿悟 ----------

/** 懂了 / 明白了 / 看懂了 / 搞懂了；排除 没懂了 / 不太懂了 / 没搞懂了 / 懂了吗 */
const UNDERSTOOD = /(?<!没(?:有|完全)?(?:搞|弄|看|听)?)(?<!不太)(?<!不大)(?:看|听|搞|弄|才|都|全)?(?:懂|明白|理解|想通)了(?![吗么没?？])/g;
/**
 * 「简单」只在学生自己下判断时算 high：「看着简单，其实……」「听着简单但……」是在说它不简单，
 * 「简单说 / 简单口诀 / 简单的模板」是口头语或对工具的描述。
 */
const SIMPLE_POSITIVE = /(?<![不没])(?:挺|很|真|还|更)?(?:这个|这题|这道题)?简单(?!说|讲|化|口诀|模板|方法|口径|的|题|版|式|句|例)/g;
const SIMPLE_CONCESSION = /(?:看着|听起来|听着|似乎|好像|感觉)[^，。！？]{0,4}简单|简单[^。！？]{0,12}(?:其实|但|不过|可是|然而)/;

const HIGH_PATTERNS: RegExp[] = [
  UNDERSTOOD,
  /学会了/g,
  // 「这条我确认会了」；排除「他们会不会……」
  /(?:我|自己)[^，,。！？!?；;\n]{0,4}(?:确认|就|都|也|真)?会了(?![吗么?？])/g,
  /原来(?:如此|是这样|是这样啊|是这样子)/g,
  SIMPLE_POSITIVE,
  /(?<!没)有把握/g,
  /搞得定|没问题，?我(?:能|会|可以)/g,
  /(?:搞|弄|想|理)清楚了|清楚多了/g,
  /有底了/g,
];

function claimsMastery(sentence: string): boolean {
  for (const pattern of HIGH_PATTERNS) {
    if (!hitsOutsidePastFrame(sentence, pattern)) continue;
    if (pattern !== SIMPLE_POSITIVE || !SIMPLE_CONCESSION.test(sentence)) return true;
  }
  return false;
}

// ---------- low：吃力 ----------

/** 不懂 / 不太懂 / 没太听懂 / 没搞懂 / 没完全理解；记不住 / 没记清（对自己的记忆没底） */
const NOT_UNDERSTOOD = /(?:不|没)(?:太|怎么|完全|大|太?听|太?看|太?搞|太?弄|能|有)*(?:太)?(?:懂|明白|理解)|似懂非懂|一知半解|记不(?:清|住|准)|没记(?:清|住|准)/g;
/** 主语是学生自己：前面有「我」，或只有副词（省略主语的自述）；「让我看不懂的符号」「学生听不懂」不算 */
const SELF_BEFORE = /(?<![让叫使])(?:我|自己)[^，,。！？!?；;\n]{0,8}$/;
/** 省略主语的自述：「不太懂」「因为没记清」「怕跟不上」——前面只有称呼、副词、连词 */
const OMITTED_SUBJECT = /^(?:老师)?(?:也|还|完全|根本|其实|真的|还是|就|都|有点|有些|可能|真|得|能|又|一直|老|总|因为|所以|但|不过|只是|就是|是|确实|好像|感觉|觉得|肯定|怕|担心|老是|总是|经常|再)*$/;

const LOW_PATTERNS: RegExp[] = [
  // 「我根本没跟上来」；「副本（缓存）没跟上」是在说系统
  /(?:我|自己)[^，,。！？!?；;\n]{0,4}没(?:有)?跟上/g,
  // 「我可能理解错了 / 我记反了」：承认自己出错
  /(?:我|自己)[^，,。！？!?；;\n]{0,6}(?:可能|好像|似乎|应该|肯定|是)?(?:理解|弄|搞|记|想|算)(?:错|反)了/g,
  // 「我不会做 / 我完全不会」；「不会拖到验收」「不会改成」这类对事情的否定不算
  /(?:我|自己)(?:根本|完全|真的|其实|还是|也|都)?(?:就)?不会(?=[做写算弄填选拆用画举列，,。！!？?]|$)/g,
  // 省略主语的「完全不会」「根本不会用」（规格例句）；「根本不会同意」这类对事情的否定不算
  /^(?:我)?(?:完全|根本|真的|实在|还是|也)(?:就)?不会(?=[做写算弄填选拆用画举列，,。！!？?]|$)/g,
  /(?:我|自己)[^，,。！？!?；;\n]{0,6}不(?:太)?(?:擅长|善于)/g,
  // 好难 / 太难 / 有点难；「很难」只认第一人称或省略主语的（「我很难反驳」），「这段很难算数」是在说事情；
  // 排除「好难缠」「很难受」「有点难以」这类「难 + 另一个字」
  /(?:好难|太难)(?![缠搞受听看写读吃玩伺候相处打发得办点])|(?<=^|[，,])很难(?![缠搞受听看写读吃玩伺候相处打发得办点])|(?:我|自己)[^，,。！？!?；;\n]{0,6}很难(?![缠搞受听看写读吃玩伺候相处打发得办点])|(?:有点|有些|有点儿)难(?!以|[缠搞受听看写读吃玩伺候相处打发得办点])/g,
  // 没思路 / 没头绪 / 没把握 / 没底；排除「有没有思路」「没把握住」「没底线」
  /(?<!有)没(?:有)?(?:思路|头绪|把握(?!住)|底(?!稿|线|座|部|下|层|盘|色|注|限))|没底气/g,
  // 懵 / 晕 / 蒙：第一人称，或「有点懵」「瞎蒙」；排除「头晕」「蒙牛」「内蒙古」
  /(?:我|自己)[^，,。！？!?；;\n]{0,10}(?<![头眼])[懵晕蒙](?!车|船|机|眩|牛|古|版|城|顶|皮|面|尘)|有点儿?[懵晕蒙](?<![头眼])|瞎蒙|直觉蒙|感觉蒙/g,
  // 慌 / 虚：只认第一人称的「我有点慌」「心虚」；「那句太虚了」「比例看着有点虚」是在说事情
  /(?:我|自己)[^，,。！？!?；;\n]{0,10}(?<![不没别])慌|有点慌|心慌|心虚|(?:我|自己)[^，,。！？!?；;\n]{0,6}有点虚|心里有点虚/g,
  /分不清|理不清|没想明白|想不出|没想出来|没概念|脑子(?:一片|一)空白|转不(?:开|过来)|想不起来|看不出来|憋不出|学不(?:进去|会)|看走眼|(?:搞|弄)混(?:了|着)|混着记|记混|嘀咕|有点悬/g,
  // 紧张：只认「心里打鼓」「就慌」这类自述
  /心里[^，,。！？!?；;\n]{0,4}打鼓|有点打鼓|就慌|发毛|脑子(?:还是|有点|有点儿|很|一片)?乱/g,
];

/**
 * 卡住 / 卡在：主语是学生自己（「我卡在第 2 句」「就卡住了」）；「审核卡住了」「卡在那批客户」是在说事情，
 * 「我觉得最该卡在到货这帧」是在分析案例里别人卡在哪——都不算。
 */
const STUCK = /(?<!该)卡(?:住|在)(?!车)/g;
const STUCK_ADVERB_OPENING = /^(?:就|又|还是|直接|老是|总是)(?:会|要|是|得)?卡/;
const STUCK_BARE_OPENING = /^卡(?:住|在)(?:了|这|这儿|这里)?(?:[：:。！!]|$)/;
const STUCK_SELF_BEFORE = /(?:我|自己)[^，,。！？!?；;\n]{0,10}$/;

function reportsStuck(sentence: string): boolean {
  const clauses = splitClauses(sentence);
  for (let clauseIndex = 0; clauseIndex < clauses.length; clauseIndex += 1) {
    const clause = clauses[clauseIndex];
    for (const match of clause.matchAll(STUCK)) {
      const index = match.index ?? 0;
      if (isPastFrame(clause, index)) continue;
      // 「就卡住了」是省略主语的自述；「我就想搞清楚哪一步被卡住」里的「就」只是连词
      if (
        STUCK_ADVERB_OPENING.test(clause)
        || STUCK_SELF_BEFORE.test(clause.slice(0, index))
        || (clauseIndex === 0 && STUCK_BARE_OPENING.test(clause))
      ) {
        return true;
      }
    }
  }
  return false;
}

function reportsNotUnderstanding(sentence: string): boolean {
  for (const clause of splitClauses(sentence)) {
    for (const match of clause.matchAll(NOT_UNDERSTOOD)) {
      const index = match.index ?? 0;
      if (isPastFrame(clause, index)) continue;
      const before = clause.slice(0, index);
      if (SELF_BEFORE.test(before) || OMITTED_SUBJECT.test(before)) return true;
    }
  }
  return false;
}

function reportsStruggle(sentence: string): boolean {
  if (reportsStuck(sentence) || reportsNotUnderstanding(sentence)) return true;
  return LOW_PATTERNS.some((pattern) => hitsOutsidePastFrame(sentence, pattern));
}

// ---------- medium：打折扣 / 拿不准 / 留余地 ----------

/** 「有点懂了 / 懂了一点」：嘴上说懂了但打了折扣 */
const PARTIAL_PATTERNS: RegExp[] = [
  /有点儿?懂了?|懂(?:了)?(?:一点|一些|个大概)|明白(?:了)?(?:一点|一些)/g,
];

/** 对某一点拿不准；排除「不确定范围」「不确定性」这类术语 */
const UNCERTAIN_PATTERNS: RegExp[] = [
  /不太?确定(?![性度范围区间])/g,
  /拿不准(?!的)|说不好|不敢肯定|不敢确定|不敢保证|说不清|说不上来|不太清楚|说不太准/g,
];

/** 对自己的答案留了余地：「应该是……吧？」 */
const HEDGED = /(?:应该|大概|可能|好像|我猜|估计)[^，。！？\n]{0,15}吧[。！？!?]?$/;

const anyHit = (text: string, patterns: RegExp[]): boolean => patterns.some((pattern) => hitsOutsidePastFrame(text, pattern));

/**
 * 从学生本轮原话提取自评信号；没有明确的自评表述时返回 undefined（不落键）。
 * 纯函数、无 IO：同一句话永远给同一个结果，可以直接拿历史消息回放对账。
 */
export function deriveSelfAssessmentSignal(learnerMessage: string | null | undefined): SelfAssessmentSignal | undefined {
  if (typeof learnerMessage !== 'string' || !learnerMessage.trim()) return undefined;
  let high = false;
  let low = false;
  let partial = false;
  let uncertain = false;
  let hedged = false;
  for (const sentence of splitSentences(learnerMessage)) {
    if (!high && claimsMastery(sentence)) high = true;
    if (!low && reportsStruggle(sentence)) low = true;
    if (!partial && anyHit(sentence, PARTIAL_PATTERNS)) partial = true;
    if (!uncertain && anyHit(sentence, UNCERTAIN_PATTERNS)) uncertain = true;
    if (!hedged && HEDGED.test(sentence)) hedged = true;
    if (high && low) break;
  }
  if (low) return high ? 'medium' : 'low';
  if (high) return partial || uncertain ? 'medium' : 'high';
  return partial || uncertain || hedged ? 'medium' : undefined;
}

/** 旧归一化的形状：有信号才落键 */
export function selfAssessmentSignalField(learnerMessage: string | null | undefined): { selfAssessmentSignal?: SelfAssessmentSignal } {
  const signal = deriveSelfAssessmentSignal(learnerMessage);
  return signal ? { selfAssessmentSignal: signal } : {};
}

/**
 * 独立自评信号判别（避开主教学模型同轮光环效应，Strict Fail-Open）：
 * 仅把学生本轮原话送入决策模型 / 限 max_tokens 分类槽位，绝不传入老师回复或 understanding 评分；
 * 仅当 `SELF_ASSESSMENT_DECISION=1` 或显式注入 `options.decideImpl` 时调用决策模型。
 */
export async function resolveSelfAssessmentSignal(
  learnerMessage: string | null | undefined,
  options?: SelfAssessmentResolveOptions,
): Promise<SelfAssessmentVerdict> {
  const fallback = (): SelfAssessmentVerdict => ({
    signal: deriveSelfAssessmentSignal(learnerMessage) ?? null,
    source: 'pattern',
  });

  const text = typeof learnerMessage === 'string' ? learnerMessage.trim() : '';
  if (!text) return fallback();

  const useDecision = Boolean(options?.decideImpl)
    || (process.env.SELF_ASSESSMENT_DECISION === '1' && isDecisionEnabled() && isDecisionConfigured());
  if (!useDecision) return fallback();

  const decideFn = options?.decideImpl ?? decide;
  try {
    const response = await decideFn(
      {
        state: { studentMessage: text.slice(0, 600) },
        questions: {
          self_assessment: {
            type: 'choice',
            question: '学生这句话是否包含对自己当前掌握/理解程度的明确第一人称自评？',
            instructions: '只看学生自己的明确自评：不要把“好的/嗯/继续”或对题目本身的描述当成自评。过去回顾（如“上次没懂，现在懂了”）按当前状态判。',
            criteria: {
              high: '明确表示自己懂了、学会了、有把握',
              medium: '表示一知半解、有点懂但不确定、或同一句话里既说懂又说没懂',
              low: '明确表示自己没听懂、不会、卡住了、没思路',
              none: '没有明确的自我掌握度评价（如纯礼貌应答、直接作答或仅提问）',
            },
          },
        },
      },
      { timeoutMs: options?.timeoutMs ?? SELF_ASSESSMENT_TIMEOUT_MS, signal: options?.signal },
    );

    const ans = response?.answers?.self_assessment;
    const choice = typeof ans?.choice === 'string' ? ans.choice : '';
    const probs = ans?.probabilities && typeof ans.probabilities === 'object'
      ? Object.values(ans.probabilities).map(Number).filter(Number.isFinite)
      : [];
    const confidence = probs.length > 0
      ? Math.max(...probs)
      : (typeof ans?.confidence === 'number' && Number.isFinite(ans.confidence) ? ans.confidence : 0);

    if (
      (choice === 'high' || choice === 'medium' || choice === 'low' || choice === 'none')
      && confidence >= SELF_ASSESSMENT_CONFIDENCE_MIN
    ) {
      return {
        signal: choice === 'none' ? null : choice,
        source: 'decision',
        confidence: Number(confidence.toFixed(3)),
      };
    }
    return fallback();
  } catch {
    return fallback();
  }
}
