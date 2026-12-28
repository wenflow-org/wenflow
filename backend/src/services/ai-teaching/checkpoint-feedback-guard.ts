/**
 * 检查点反馈硬门（拍板 #5 切口1，2026-10-08）。
 *
 * 背景（DECISION-BRIEF-2026-10-08 #5）：老师反馈话术与判分脱钩——库内存证
 * 「同概念最后一次 code 判错 → 终态 mastered」83 会话；影响链实测（仓库自带 FSRS-6 引擎）：
 * 一次虚高在第二次复习就把间隔抬 ~99 天。b52576b4 已把代码裁决注入教学输入（提示词软约束），
 * 但从未度量。本模块把「judgedBy=code & passed=false 的回合，回复不得出现肯定语」
 * 落成代码可检出的确定性约束（与 A3 答案泄漏筛查同一思路：命中即剥离，绝不阻塞课堂）。
 *
 * 设计（精度优先，误剥伤害大于漏剥）：
 * - 只在**句子级**操作（按 。！!？?\n 切分，保留分隔符），不跨句重组、不动非命中句；
 * - 命中肯定语模式的句子，若含疑问/否定/转折/接近语（吗？/差一点/但/不过…）则跳过——
 *   「差一点就对了」「答对了吗」这类非肯定句不误杀；「不错」是肯定语
 *   （做得不错/回答得不错），blocklist 里的「错」用 (?<!不) 负向断言与它区分；
 * - 全部句子都被命中、或剥离后残余过短（< REPLY_FLOOR_CHARS）时**不剥**——
 *   回复不能被剥空，只返回命中清单供遥测（flagged-only）。
 *
 * 返回 { reply, stripped, applied }：stripped=命中句子（遥测样本），applied=是否实际改写。
 * 遥测口径（切口2 判分-反馈一致性落库计数）：stripped.length>0 即记一次
 * MODEL_AFFIRMATION_MISMATCH——分子=该事件数，分母=learner_evidence 里
 * judgedBy in ('code', 'model-rubric') 且 passed=false 的 checkpoint:result 行。
 * 口径分离（2026-12-28）：回复改写硬门仍只对 code 选择题生效（简答的细致分析不能被正则改写）；
 * model-rubric 只进观测分母，用来发现「简答判错但反馈仍肯定」的盲区，不参与改写。
 */

/** 剥离后回复的最短存活长度（字符）：低于它宁可整句不剥，只打遥测 */
const REPLY_FLOOR_CHARS = 10;

/**
 * 肯定语模式（句子级命中即剥）。
 * 直接夸赞词收窄到对学生作答的夸法（很棒/满分…），不收「厉害/漂亮」这类
 * 也会形容方法/思路的教学语，避免误剥教学内容。
 */
const AFFIRMATION_PATTERNS: RegExp[] = [
  // 作答判对：答对了/回答正确/选对了/判断正确
  /(?:答|回答|选|判断|填)(?:对|正确)(?:了|啦)/,
  // 「得/的」称赞结构：答得对/做得不错/回答得非常好/理解得到位
  /(?:答|回答|选|做|说|填|理解|思路)(?:得|的)(?:完全|非常|十分|很|太|挺|相当)?(?:对|正确|不错|好|棒|到位|准确|清楚|完整)/,
  // 强化肯定：完全正确/完全对/非常正确
  /(?:完全|非常|十分)(?:正确|对)/,
  // 直接夸赞（对学生）
  /(?:很棒|真棒|太棒|棒极了|好样的|干得漂亮|满分|优秀)/,
  // 肯定语开头的短句（很好，我们继续 → 同样在给错误答案盖章）：逗号前段即命中
  /^(?:很好|非常好|真棒|很棒|太棒了?|不错|好极了|对的|正确)[，,、]/,
  // 独句短夸（归一去列表符与尾标点后整段匹配）：很好！/非常好。/不错！
  /^(?:很好|非常好|太好了|真棒|很棒|太棒了|不错|对的|正确|好极了)[！!。～~]*$/,
  // 进展断言（#84 实证：「好的，这一关你走通了」——不在上述夸赞词里但从语境看就是给错答盖章）：
  // 「还没走通/没过关」由 BLOCKLIST（还没/没答/没写…）拦住，不误剥。
  /(?:走通|过关|搞定|拿下)了/,
];

/** 否决词：句子含任一则不算肯定语（疑问/否定/转折/接近语），不剥 */
const AFFIRMATION_SENTENCE_BLOCKLIST =
  /[？?]|[吗呢么]\s*[?？!！。]*$|差一点|就差|接近|几乎|还差|不够|不太|还没|没答|没写|漏了|少了|缺了|有误|不对|(?<!不)错|再想想|再试|重新|但是|不过|可是|然而|其实|虽然|可惜|下次|要注意|需要再/;
// 「不错」是肯定语（做得不错），(?<!不)错 的负向断言保证它不被误当否定——该正则语义由单测钉死。

/** 去列表符/序号与首尾空白（模式匹配用；不改写原文） */
function normalizeForMatch(sentence: string): string {
  return sentence
    .trim()
    .replace(/^[\s\-—•·*>#]+\s*(?:\d+[.、)）])?\s*/, '');
}

function isAffirmativeSentence(sentence: string): boolean {
  if (!sentence.trim()) return false;
  if (AFFIRMATION_SENTENCE_BLOCKLIST.test(sentence)) return false;
  const normalized = normalizeForMatch(sentence);
  if (!normalized) return false;
  return AFFIRMATION_PATTERNS.some((pattern) => pattern.test(normalized));
}

export interface AffirmationStripResult {
  /** 处理后的回复（applied=false 时与入参同值） */
  reply: string;
  /** 命中肯定语、被（或本应被）剥离的句子（遥测样本） */
  stripped: string[];
  /** 是否实际改写了回复（false=只命中不剥：整句全中/残余过短，保底放行原文） */
  applied: boolean;
}

/**
 * 子句切分（保留分隔符；含破折号）。
 *
 * 为什么需要细到子句：真课实录里被判错的回合，模型写的是
 *   「对，这题答对了——你把两步连成一条链说清了：先点明「小计」…所以得数偏大。」
 * 整句删除会把「为什么错/对在哪一步」这段**唯一有教学价值的内容**一起删掉，
 * 学生收到的是一句空的「不对」。只删含肯定语的子句，其余保留。
 */
function splitIntoClauses(sentence: string): string[] {
  return String(sentence).split(/(?<=[，,、；;：:—\n])/).filter((part) => part !== '');
}

/** 子句被剔除后，若整段只剩标点/连接词，视为无可保留内容 */
const CLAUSE_ONLY_PUNCTUATION_RE = /^[\s，,、；;：:—\-。！!？?～~…]*$/;

/**
 * 对「code 判错」回合的老师回复做肯定语处理（纯函数，供单测）。
 *
 * 2026-12-05 改为**子句级**：只剥掉承载肯定语的那个子句，同句里的解释与下一步动作保留。
 * 此前是整句剥离——实测把「答对了——因为你把两步连起来了」整句删光，学生只剩「不对」，
 * 既不知道错在哪，也丢掉了老师讲对的那部分理解（该轮学生其实过程对、结论错）。
 * 输入非字符串/空白回复一律原样返回（applied=false）。
 */
export function stripAffirmationsOnFailedVerdict(reply: unknown): AffirmationStripResult {
  const value = typeof reply === 'string' ? reply : '';
  if (!value.trim()) return { reply: value, stripped: [], applied: false };
  // 句子切分：lookbehind 保留分隔符；列表符/序号随命中句一起消失（教学回复不依赖编号连续性）
  const parts = value.split(/(?<=[。！!？?\n])/);
  const kept: string[] = [];
  const stripped: string[] = [];
  for (const part of parts) {
    if (!isAffirmativeSentence(part)) {
      kept.push(part);
      continue;
    }
    // 整句就是肯定语（没有可保留的子句）→ 与旧行为一致：整句丢弃
    const clauses = splitIntoClauses(part);
    const keptClauses = clauses.filter((clause) => !isAffirmativeSentence(clause));
    const salvage = keptClauses.join('').trim();
    if (CLAUSE_ONLY_PUNCTUATION_RE.test(salvage) || salvage.length < REPLY_FLOOR_CHARS) {
      stripped.push(part.trim());
      continue;
    }
    stripped.push(part.trim());
    kept.push(salvage);
  }
  if (stripped.length === 0) return { reply: value, stripped, applied: false };
  const remaining = kept.join('').replace(/\n{3,}/g, '\n\n').trim();
  if (remaining.length < REPLY_FLOOR_CHARS) {
    return { reply: value, stripped, applied: false };
  }
  return { reply: remaining, stripped, applied: true };
}

/** 概念名归一（与 code 负证据仲裁同一口径：trim + lower）。 */
function normalizeConceptName(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

/**
 * 代码判对、模型却否定作答的护栏（2026-10-28 f3 实拍）。
 *
 * 实测：checkpoint 答案键是 A，学生选 A，`checkpointHistory.passed=true`，
 * 但模型回复「这道不对——A 还是没答到点上」，随后逼学生重写三行。
 * 这不是判卷出错，是模型没遵守 passed=true 的裁决；提示词软约束压不住，
 * 命中即整段换成确定性确认（保留原回复里最后一个问句，维持推进）。
 */
const NEGATIVE_VERDICT_OPENING =
  /^[\s「"“]*(?:(?:这道|这题|这一题|这次|这个)(?:题|答案|选项)?|答案|选项)?\s*(?:不对|错了|答错|选错|填错|没答对|没答到|没选对)/;
// 句中否决（P2，独立评审）：实测模型常先垫一句「好的/明白了，这道题不对——」，
// 开头锚定会漏修。改为只看首句（到第一个句末标点），且首句本身是问句时不修
// （「答错了吗？」是提问，不是给已判对的答案盖章）。
// 否定词前有「没/不/未」时不算否决：「你没答错」「这次没选错」是肯定。
// 「不对」加结构边界，避免未锚定子串误杀：
//   - (?<!对) 排除「对不(对)?」设问（「这道题的答案对不对…」里的「不对」是子串）；
//   - (?!了) 排除「…不对了」让步/条件（「如果这道选 C 就不对了…」不是对作答的否决）。
// 纯结构匹配，不引入语义判断；「这道题不对/答案不对」等真否决仍命中。
// 2026-11-26 补中文自然否定的变体：实录里模型写「这块还没对上——你选的是…」，词表里没有「还没对上」，
// 代码判对（passed=true）的作答被原样放行否定，学生被告知自己错了。穷举词表永远追不上措辞，
// 所以对称方向另有一道「首句必须明确给裁决」的兜底（见 ensureVerdictOpening）。
const NEGATIVE_VERDICT_IN_SENTENCE =
  /(?:(?:这道|这题|这一题|这次|这个)(?:题|答案|选项)?|答案|选项)?\s*(?:(?<!对)不对(?!了)|(?<!没)(?<!不)(?<!未)错了|(?<!没)(?<!不)(?<!未)答错|(?<!没)(?<!不)(?<!未)选错|(?<!没)(?<!不)(?<!未)填错|没答对|没答到|没选对|还没对上|没对上|没走到|没接住|没答上|(?:还)?差一步|答偏了|选偏了|走偏了)/;

/** 首句（含句末标点）；无标点时整段即首句。 */
function leadingSentence(text: string): string {
  const match = text.match(/^[\s\S]*?[。！!？?\n]/);
  return match ? match[0] : text;
}

export function repairContradictedPassedVerdict(reply: unknown): string {
  if (typeof reply !== 'string') return reply as string;
  const value = reply;
  const text = value.trim();
  if (!text) return value;
  const head = leadingSentence(text);
  // 首句（head）以问号结尾即视为问句，不开头否定裁决——与文件注释「首句是问句时不修」一致。
  // 该豁免对 OPENING 与 IN_SENTENCE 两路都生效，避免「这道题不对吗？」被替换成自相矛盾回复。
  const isQuestionHead = /[？?]\s*$/.test(head);
  const contradicted = (NEGATIVE_VERDICT_OPENING.test(text) && !isQuestionHead)
    || (NEGATIVE_VERDICT_IN_SENTENCE.test(head) && !isQuestionHead);
  if (!contradicted) return value;
  const questions = [...text.matchAll(/[^。！？\n]{0,80}[？?]/g)];
  const question = questions.length ? questions[questions.length - 1][0].trim() : '';
  return question
    ? `对，这道答对了。${question}`
    : '对，这道答对了。说说你判断的依据，我们往下走。';
}

/** 首句里明确的「答对」表述（代码判对回合，反馈首句必须与裁决同向） */
const PASSED_VERDICT_IN_HEAD =
  /答对了|答得对|选对了|选得对|填对了|判断得?对|做对了|说对了|说得到位|回答得?(?:很|非常|十分|挺|相当)?(?:对|正确|准确|到位|好)|(?:完全|非常|十分)正确|没错|对(?:的|啊|呀)[，,。！!]|这(?:题|道题|步|一步|个答案|个判断)(?:是)?对(?:的|了)?|就是(?:它|这个|这样)|正是如此|答到点上|说到点子上|判对了/;
/** 首句里明确的「没答对」表述 */
const FAILED_VERDICT_IN_HEAD = new RegExp(`${NEGATIVE_VERDICT_IN_SENTENCE.source}|还没|未答|没有答|偏了|漏了|少了|不完整|差一点|差一些|没中|走偏|答偏|不是[^，。！？?]{0,8}答案`);

/**
 * 代码裁决回合：反馈首句必须明确给出与裁决同向的结论（纯函数，供单测）。
 *
 * 两道既有硬门（判错剥肯定语 / 判对换掉否定开头）都是「命中才修」，模型只要**不写裁决句**就都放行——
 * 实录里学生看到作答处标红，老师却说「你选的是 A，我们来看看 B 为什么…」，通篇没说对错。
 * 学生对「我到底对不对」的稳定感，只能来自反馈与判分处处一致。这里不替换模型的话术，只在
 * 首句没有裁决时补一句确定性裁决；首句是问句时也补（问句不是裁决）。
 */
export function ensureVerdictOpening(reply: unknown, passed: boolean): string {
  const value = typeof reply === 'string' ? reply : '';
  const text = value.trim();
  if (!text) return value;
  const head = leadingSentence(text);
  const hasVerdict = /[？?]\s*$/.test(head) ? false : (passed ? PASSED_VERDICT_IN_HEAD : FAILED_VERDICT_IN_HEAD).test(head);
  if (hasVerdict) return value;
  return `${passed ? '这题答对了。' : '这题还没对。'}${text}`;
}

/**
 * 未共享答案键时，回复里「指认正确答案」的声明（2026-12-04 外部深测 P0-1）。
 *
 * 病历单：代码判错（答案键 B），老师回复却写「…才是该拦的类型错误，对应的是 C」——
 * 判定与解释用了两套推理，学员看到的就是「说选 C 对，却判我 C 错」。
 *
 * 根因：`controls.checkpointVerdict.correctAnswer` 只在「答对 / 重答次数已用完」时才注入；
 * 学员还能重答的回合里，模型手里根本没有答案键，它说的任何「正确答案是 X」都是猜测。
 * 猜错的后果比不说更严重（自相矛盾 + 契约锁死），猜对则提前泄题。
 *
 * 口径（纯函数，句子级）：
 * - 只在 `passed=false` 且未共享答案键时启用；
 * - 命中「正确/答案/应该选/对应的是/就是 + 选项字母」或「某选项原文 + 肯定词」的句子 → 剥离；
 * - 假设/否定/排除句（如果/假如/不是/排除…）不当作声明；
 * - 剥离后剩余过短 → 整段换成确定性失败反馈（只复述题面，不给答案）。
 */
const ANSWER_CLAIM_PATTERN
  = /(?:正确(?:的)?(?:答案|选项)|正确答案|答案|应(?:该|当)?选|应该?是|应当?是|要选|得选|对应(?:的)?(?:是|选项)?|就是|正是|才是|正确的是)\s*[:：]?\s*(?:选项\s*)?([A-Za-z])(?![A-Za-z])/;
const ANSWER_CLAIM_HYPOTHETICAL_BLOCK = /(?:如果|假如|若|要是|就算|即使|假设|万一)/;
const ANSWER_CLAIM_NEGATIVE_BLOCK = /(?:不是|不对|错了|错在|排除|不该|不能选|并非|而不是|显然不|不选)/;
/**
 * 非字母答案泄题（简答要点 / 选项核心子句 / 直接给出完整改写）的显式揭晓框定词：
 * 必须配合答案键实质命中且非问句/非假设/非否定句，避免误伤正常的最小线索提示。
 */
const ANSWER_REVEAL_FRAMING_RE =
  /(?:正确(?:写法|答案|改写|做法|公式|结果|思路)|答案(?:是|为|应该)|应该?(?:改成|改写|写成|换成|填|答)|应当?(?:改成|改写|写成|换成|填|答)|直接(?:改成|改写|写成|换成)|其实(?:就是|应该|是)|本质上?(?:就是|是)|标准(?:写法|答案|改法)|改为[:：]?\s*[`「"'])/;

function normalizeAnswerCompare(value: unknown): string {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[\s，,。！？!?;；:："'「」『』（）()[\]【】`]/g, '');
}

export interface UngroundedAnswerClaimGuardResult {
  reply: string;
  /** 命中「指认答案」的句子（遥测样本） */
  stripped: string[];
  /** 是否实际改写了回复 */
  applied: boolean;
  /** 命中的声明是否与答案键不一致（true=自相矛盾；false=提前说出正确键） */
  contradicted: boolean;
  /** 被指认的选项 id（能解析时） */
  claimedOptionId: string | null;
}

/** 把回复里的选项字母解析成选项 id：优先按 id 精确匹配，否则按 A/B/C 位置 */
function resolveClaimedOptionId(
  letter: string,
  options: Array<{ id?: unknown; text?: unknown }>,
): string | null {
  if (!Array.isArray(options) || options.length === 0) return null;
  const upper = letter.toUpperCase();
  const byId = options.find((option) => String(option?.id ?? '').trim().toUpperCase() === upper);
  if (byId) return String(byId.id);
  const index = upper.charCodeAt(0) - 65;
  if (index < 0 || index >= options.length) return null;
  const option = options[index];
  return option && typeof option.id === 'string' ? option.id : null;
}

/** 句子是否在指认某个选项（字母或选项原文 + 肯定词）。返回命中的选项 id / 文本片段。 */
function detectAnswerClaim(
  sentence: string,
  checkpoint: { options?: Array<{ id?: unknown; text?: unknown }>; correctOptionIds?: string[] },
): { claimedOptionId: string | null; snippet: string } | null {
  const text = String(sentence ?? '');
  if (!text.trim()) return null;
  if (ANSWER_CLAIM_HYPOTHETICAL_BLOCK.test(text)) return null;
  const options = Array.isArray(checkpoint.options) ? checkpoint.options : [];

  // 字母声明：正则本身已要求肯定措辞（答案/应该选/对应的是/就是…），否定式（答案不是 C）
  // 不会命中，因此这里不再用整句否定词否决——否则「这题不对，正确的是 B」会被漏掉。
  const letterMatch = text.match(ANSWER_CLAIM_PATTERN);
  if (letterMatch) {
    const claimedOptionId = resolveClaimedOptionId(letterMatch[1], options);
    if (claimedOptionId) return { claimedOptionId, snippet: text.trim().slice(0, 120) };
  }

  // 选项原文声明（「1200 写在明细列、金额列放文字」才是该拦的）：只在句子带肯定词时认。
  // 原文归一后至少 6 字，避免把「金额」「序号」这类通用词当声明。
  if (!ANSWER_CLAIM_NEGATIVE_BLOCK.test(text)
    && /(?:才是|就是|正是|对应|正确|该拦|应该|应当|选)/.test(text)) {
    const hit = options.find((option) => {
      const normalized = String(option?.text ?? '').replace(/\s+/g, '').toLowerCase();
      if (normalized.length < 6) return false;
      const hay = text.replace(/\s+/g, '').toLowerCase();
      return hay.includes(normalized) && typeof option.id === 'string';
    });
    if (hit) return { claimedOptionId: String(hit.id), snippet: text.trim().slice(0, 120) };
  }
  return null;
}

/** 确定性失败反馈（未共享答案键时使用）：只复述题面，不透露正确选项。 */
export function buildGroundedFailedCheckpointReply(
  checkpoint: { question?: unknown } | null | undefined,
): string {
  const question = String(checkpoint?.question ?? '').trim().replace(/[。！？?!\s]+$/, '');
  const stem = question
    ? `先回到题面：${question.length > 140 ? `${question.slice(0, 140)}…` : question}。`
    : '先回到题面，把题目要求再看一遍。';
  return `这题还没对。${stem}按板书的口径逐项排除，改好后再提交一次。`;
}

/**
 * 未共享答案键时的「非字母答案泄题」检测（防泄题 Phase 1）：
 * 覆盖两类旧正则漏网场景：
 * 1) 简答题（expectedKeywords）：句子带显式揭晓框定词（非问句/非假设/非否定），且命中
 *    ≥2 组不同要点（每组 ≥3 字）或 ≥1 条 ≥6 字长要点/改写式（题干原词除外）；
 * 2) 选择题核心子句：正确选项的独占子句（≥6 字，未出现在题干或干扰项中）配合显式揭晓词被直接说出。
 */
function detectNonLetterAnswerLeak(
  sentence: string,
  checkpoint: {
    question?: unknown;
    options?: Array<{ id?: unknown; text?: unknown }>;
    correctOptionIds?: string[];
    expectedKeywords?: string[];
  },
): { claimedOptionId: string | null; snippet: string } | null {
  const text = String(sentence ?? '').trim();
  if (!text || /[？?]\s*$/.test(text)) return null;
  if (ANSWER_CLAIM_HYPOTHETICAL_BLOCK.test(text) || ANSWER_CLAIM_NEGATIVE_BLOCK.test(text)) return null;
  if (!ANSWER_REVEAL_FRAMING_RE.test(text)) return null;

  const hay = normalizeAnswerCompare(text);
  const stem = normalizeAnswerCompare(checkpoint.question);
  if (!hay) return null;

  // 1) 简答题 expectedKeywords 命中
  const keywords = Array.isArray(checkpoint.expectedKeywords) ? checkpoint.expectedKeywords : [];
  if (keywords.length > 0) {
    let matchedGroups = 0;
    let hasLongExactHit = false;
    for (const rawGroup of keywords) {
      const variants = String(rawGroup ?? '')
        .split('|')
        .map((v) => normalizeAnswerCompare(v))
        .filter((v) => v.length >= 3 && (!stem || !stem.includes(v)));
      const hits = variants.filter((v) => hay.includes(v));
      if (hits.length > 0) {
        matchedGroups += 1;
        if (hits.some((v) => v.length >= 6)) hasLongExactHit = true;
      }
    }
    if (hasLongExactHit || matchedGroups >= 2) {
      return { claimedOptionId: null, snippet: text.slice(0, 120) };
    }
  }

  // 2) 选择题正确选项独占子句（≥6 字）命中
  const options = Array.isArray(checkpoint.options) ? checkpoint.options : [];
  const correctIds = new Set(
    (Array.isArray(checkpoint.correctOptionIds) ? checkpoint.correctOptionIds : [])
      .map((id) => String(id).trim().toLowerCase())
      .filter(Boolean),
  );
  if (options.length > 0 && correctIds.size > 0) {
    const distractorCorpus = options
      .filter((opt) => !correctIds.has(String(opt?.id ?? '').trim().toLowerCase()))
      .map((opt) => normalizeAnswerCompare(opt?.text))
      .join(' ');
    for (const opt of options) {
      const optId = String(opt?.id ?? '').trim();
      if (!optId || !correctIds.has(optId.toLowerCase())) continue;
      const clauses = String(opt?.text ?? '')
        .split(/[，,；;：:。、]/)
        .map((c) => normalizeAnswerCompare(c))
        .filter((c) => c.length >= 6 && (!stem || !stem.includes(c)) && !distractorCorpus.includes(c));
      if (clauses.some((clause) => hay.includes(clause))) {
        return { claimedOptionId: optId, snippet: text.slice(0, 120) };
      }
    }
  }
  return null;
}

/**
 * 收集回复里对「正确答案」的指认（纯函数内部件）：返回非指认句 / 指认句 / 是否与答案键冲突。
 */
function collectAnswerClaims(
  reply: string,
  checkpoint: {
    question?: unknown;
    options?: Array<{ id?: unknown; text?: unknown }>;
    correctOptionIds?: string[];
    expectedKeywords?: string[];
  },
  options: { includeNonLetterLeak?: boolean } = {},
): { kept: string[]; stripped: string[]; contradicted: boolean; claimedOptionId: string | null } {
  const key = new Set((Array.isArray(checkpoint.correctOptionIds) ? checkpoint.correctOptionIds : [])
    .map((id) => String(id).trim().toLowerCase())
    .filter(Boolean));
  const kept: string[] = [];
  const stripped: string[] = [];
  let contradicted = false;
  let claimedOptionId: string | null = null;
  for (const part of reply.split(/(?<=[。！!？?\n])/)) {
    const claim = detectAnswerClaim(part, checkpoint)
      ?? (options.includeNonLetterLeak ? detectNonLetterAnswerLeak(part, checkpoint) : null);
    if (!claim) {
      kept.push(part);
      continue;
    }
    stripped.push(claim.snippet);
    claimedOptionId = claimedOptionId ?? claim.claimedOptionId;
    if (claim.claimedOptionId && key.size > 0 && !key.has(claim.claimedOptionId.toLowerCase())) {
      contradicted = true;
    }
  }
  return { kept, stripped, contradicted, claimedOptionId };
}

/**
 * 未共享答案键的判错回合：剥离回复里对「正确答案」的指认（纯函数，供单测）。
 *
 * @param answerKeyShared 本轮是否已把 correctAnswer 交给模型（答对 / 重答次数用完）
 */
export function stripUngroundedAnswerClaims(
  reply: unknown,
  checkpoint: {
    question?: unknown;
    options?: Array<{ id?: unknown; text?: unknown }>;
    correctOptionIds?: string[];
    expectedKeywords?: string[];
  } | null | undefined,
  params: { passed: boolean; answerKeyShared: boolean },
): UngroundedAnswerClaimGuardResult {
  const value = typeof reply === 'string' ? reply : '';
  const unchanged: UngroundedAnswerClaimGuardResult = {
    reply: value,
    stripped: [],
    applied: false,
    contradicted: false,
    claimedOptionId: null,
  };
  if (!value.trim() || !checkpoint || params.passed || params.answerKeyShared) return unchanged;
  const { kept, stripped, contradicted, claimedOptionId } = collectAnswerClaims(value, checkpoint, {
    includeNonLetterLeak: true,
  });
  if (stripped.length === 0) return unchanged;
  const remaining = kept.join('').replace(/\n{3,}/g, '\n\n').trim();
  const applied = remaining.length >= REPLY_FLOOR_CHARS;
  return {
    reply: applied ? remaining : buildGroundedFailedCheckpointReply(checkpoint),
    stripped,
    applied: true,
    contradicted,
    claimedOptionId,
  };
}

/**
 * 已共享答案键的回合（答对 / 重答次数用完 / 课末终检）：核对回复里的答案指认是否与答案键一致。
 *
 * 课末终检的正确选项本就随 controls 交给模型；模型仍可能写出另一种解释（实录里
 * 「对应的是 C」与答案键冲突）。这类自相矛盾必须整段换成确定性失败反馈——保留模型的
 * 错误解释比不说更糟。
 */
export function repairContradictedAnswerClaims(
  reply: unknown,
  checkpoint: {
    question?: unknown;
    options?: Array<{ id?: unknown; text?: unknown }>;
    correctOptionIds?: string[];
  } | null | undefined,
  passed: boolean,
): UngroundedAnswerClaimGuardResult {
  const value = typeof reply === 'string' ? reply : '';
  const unchanged: UngroundedAnswerClaimGuardResult = {
    reply: value,
    stripped: [],
    applied: false,
    contradicted: false,
    claimedOptionId: null,
  };
  if (!value.trim() || !checkpoint || passed) return unchanged;
  const { stripped, contradicted, claimedOptionId } = collectAnswerClaims(value, checkpoint);
  if (!contradicted) return unchanged;
  return {
    reply: buildGroundedFailedCheckpointReply(checkpoint),
    stripped,
    applied: true,
    contradicted: true,
    claimedOptionId,
  };
}

/** 给老师看的正确答案文本：选择题「B. 选项原文」，简答题给要点。没有可用答案键时 null。 */
export function describeCorrectAnswer(
  checkpoint: {
    type?: string;
    options?: Array<{ id: string; text: string }>;
    correctOptionIds?: string[];
    expectedKeywords?: string[];
  } | null | undefined,
): string | null {
  if (!checkpoint) return null;
  const ids = Array.isArray(checkpoint.correctOptionIds) ? checkpoint.correctOptionIds.filter(Boolean) : [];
  if (ids.length > 0) {
    const lines = ids.map((id) => {
      const option = (checkpoint.options || []).find((item) => item.id === id);
      return option ? `${id}. ${option.text}` : String(id);
    });
    return lines.join('；');
  }
  const keywords = Array.isArray(checkpoint.expectedKeywords) ? checkpoint.expectedKeywords.filter(Boolean) : [];
  return keywords.length > 0 ? keywords.join('；') : null;
}
