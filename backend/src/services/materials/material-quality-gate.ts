/**
 * 资料质量闸门（入库前文档分流）。
 *
 * 为什么要它：生产入库闸门（ingestWebMaterial）只拒「切不出任何块」的正文。
 * 2026-10-18 用 46 份真实抓取实测：15 份垃圾（拦截页/乱码/纯导航/无字幕视频页/整本 PDF 转储）
 * **全部放行**，且它们贡献了资料库 65.3% 的块。
 *
 * 一次决策模型调用判缺陷类型、体裁、可用性、主题一致性与成段正文，按**缺陷类型/体裁**分流，
 * 而不是卡单一可用性阈值。
 * （2026-10-22 注释对齐：初版设想的「确定性规则层（长度/中文占比/控制字符/URL）」
 * 最终没有落在本文件——对应的离线评测脚本已退役；本文件只有空文本判断 + 决策模型，
 * 别按旧注释找不存在的代码。）
 *
 * 实测（同一批 46 份，以启发式标签为参照）：
 *   现状（只拒切不出块）        垃圾拦截 0/15，干净误杀 0/31
 *   usable < 0.5               垃圾拦截 8/15，干净误杀 0/31
 *   defect != ok               垃圾拦截 12/15，干净误杀 1/31（那份是 29k 字的权威指南，本就该限量收录）
 *
 * 策略（默认阈值可用 MATERIAL_GATE_* 覆盖）：
 *   defect ∈ {bot_wall, navigation_only, mojibake, video_page} → reject（不入库）
 *   defect = dump                                              → cap（入库但限量、标注「仅收录部分」）
 *   genre ∈ {pedagogy_paper, meta_commentary}                  → reject（面向教师/研究者，默认可用 MATERIAL_GATE_REJECT_GENRES 覆盖）
 *   has_prose < 0.5                                             → reject（无成段正文，默认可用 MATERIAL_GATE_PROSE_MIN 覆盖）
 *   usable < 0.5                                               → reject
 *   topic_match < 0.3                                          → reject（版本错配 / 同名不同主题）
 *   其余                                                        → accept
 *
 * fail-open：未配置决策 provider、超时、异常都返回 null，调用方按「放行并发 note」处理，
 * 绝不因为闸门故障阻塞路径生成。MATERIAL_QUALITY_GATE_DISABLED=1 一键关闭。
 */

import { logger } from '../../utils/logger';
import {
  isJudgeGatewayConfigured,
  isJudgeGatewayConfiguredSync,
  registerJudge,
  runJudge,
  type DecisionAnswer,
  type DecisionCallOptions,
  type DecisionQuestion,
  type DecisionRequest,
  type JudgeDefinition,
  type JudgeResponseLike,
} from '../decision';
import { gateVerdict, recordGateTelemetry } from '../gates';

/** 缺陷类型枚举（对应的离线评测脚本已退役）。 */
export type MaterialDefect =
  | 'ok'
  | 'bot_wall'
  | 'navigation_only'
  | 'mojibake'
  | 'video_page'
  | 'dump';

export type MaterialGateAction = 'accept' | 'reject' | 'cap';

/**
 * 资料体裁（2026-12-01）。
 *
 * `pedagogy_paper` / `meta_commentary` 是「写给老师/研究者看的教材对比、教学评论、教研论文」，
 * 不是学生学习材料。此前它们很容易被归进 reference/notes 放行，是 P0 元凶；这里显式拆出来，
 * 默认在自动选材链拒收（显式挂载仍可用，见 path.coordinator 的 explicit 分支）。
 */
export type MaterialGenre =
  | 'textbook'
  | 'exam'
  | 'notes'
  | 'slides'
  | 'reference'
  | 'exercise'
  | 'pedagogy_paper'
  | 'meta_commentary'
  | 'other';

export const MATERIAL_GENRES: readonly MaterialGenre[] = [
  'textbook', 'exam', 'notes', 'slides', 'reference', 'exercise',
  'pedagogy_paper', 'meta_commentary', 'other',
];

/** 默认拒收的体裁：面向教师/研究者的分析文章，不是学生学习材料。 */
export const DEFAULT_REJECT_GENRES: readonly MaterialGenre[] = ['pedagogy_paper', 'meta_commentary'];

export interface MaterialGateVerdict {
  action: MaterialGateAction;
  usable: number | null;
  defect: MaterialDefect | null;
  genre: MaterialGenre | null;
  topicMatch: number | null;
  /** 是否存在成段连续正文（0~1）；阿里云部署上这是比 usable 更有区分度的信号 */
  hasProse: number | null;
  reason: string;
  /** 命中该结论的 provider（alibaba / cloudflare / custom …），便于排障 */
  provider?: string;
  /**
   * 主题级覆盖判定（2026-12-07）：调用方传了 `expectedTopics` 才有。
   * 语义判定的「正文覆盖了哪几条期望主题」，供采集链的 coverage/准入使用——
   * 替代原先「检索词与章节标题做子串匹配」的脆弱口径。
   */
  topicCoverage?: MaterialTopicCoverage | null;
}

/** 期望主题的覆盖/缺口（两边都取自调用方给的 expectedTopics，单位一致）。 */
export interface MaterialTopicCoverage {
  covered: string[];
  missing: string[];
}

export interface MaterialGateInput {
  /** 目标主题（人话，如「HTTP 缓存」） */
  topic: string;
  title: string;
  url: string;
  text: string;
  /**
   * 期望覆盖的主题（可选；如 need.queries）。给出时闸门额外判一次主题级覆盖，
   * 结果落在 verdict.topicCoverage；不给则 verdict.topicCoverage 为 null。
   */
  expectedTopics?: string[] | null;
}

const REJECT_DEFECTS: readonly MaterialDefect[] = ['bot_wall', 'navigation_only', 'mojibake', 'video_page'];
/** 闸门里最多判几条期望主题（need.queries 约定 1-3 条，这里留余量但限制载荷膨胀）。 */
const MAX_GATE_TOPICS = 6;
const DEFECT_CRITERIA: Record<string, string> = {
  ok: '成段的实质正文，学习者能正常阅读并获得知识',
  bot_wall: '机器人验证、访问拦截、要求开启 JavaScript 的中间页',
  navigation_only: '页面主体是导航、目录、页脚、版权声明、评论区或下载按钮，没有成段正文',
  mojibake: '编码损坏，中文显示为乱码或问号方块，无法阅读',
  video_page: '视频播放页，正文只有标题与简介，没有字幕或讲稿',
  dump: '整本标准/手册/PDF 转储，体量远超单份学习材料所需',
};

const GENRE_CRITERIA: Record<MaterialGenre, string> = {
  textbook: '教材/教科书正文，按章节系统讲解知识',
  exam: '试卷、真题、题库或考试说明',
  notes: '学习笔记、课堂笔记、知识点整理',
  slides: '课件、讲义、演示稿',
  reference: '工具书、规范、标准、百科式参考资料',
  exercise: '练习册、习题集、作业题',
  pedagogy_paper: '教研论文、教学研究、教材教法分析——读者是教师/研究者，不是学生',
  meta_commentary: '教材对比、教学评论、课程综述、编者按——讨论“怎么教/怎么编”，不是学习内容本身',
  other: '无法归入以上体裁',
};

/** 环境变量覆盖拒收体裁；显式设为空串/none 表示不按体裁拒收。 */
function rejectGenresFromEnv(): readonly MaterialGenre[] {
  const raw = process.env.MATERIAL_GATE_REJECT_GENRES;
  if (raw === undefined) return DEFAULT_REJECT_GENRES;
  const value = raw.trim();
  if (!value || value.toLowerCase() === 'none') return [];
  const allowed = new Set<string>(MATERIAL_GENRES);
  return value.split(',').map((item) => item.trim()).filter((item): item is MaterialGenre => allowed.has(item));
}

function num(value: unknown, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function threshold(name: string, fallback: number): number {
  return num(process.env[name], fallback);
}

export function isMaterialQualityGateEnabled(): boolean {
  // 单测默认不触网：jest 里 resolveDeps 会注入真实 gateMaterial，若 .env 配了决策 provider
  // 就会把假夹具送去真打上游。JEST_WORKER_ID 与 NODE_ENV 双保险——有套件会把 NODE_ENV 改成
  // production 后未还原（runInBand 共享进程），只判 NODE_ENV 会让后续套件误开闸门（实测
  // path-material-collect 三套件在全量跑时被真判上游、单跑却通过）。需要覆盖时设 MATERIAL_QUALITY_GATE_FORCE=1。
  const inTestRuntime = process.env.NODE_ENV === 'test' || Boolean(process.env.JEST_WORKER_ID);
  if (inTestRuntime && process.env.MATERIAL_QUALITY_GATE_FORCE !== '1') return false;
  return process.env.MATERIAL_QUALITY_GATE_DISABLED !== '1' && isJudgeGatewayConfiguredSync();
}

/** 首/中/尾采样：只看开头会把「27 万字转储」误判成正常文档。 */
export function sampleForGate(text: string, budget = 7000): string {
  if (text.length <= budget) return text;
  const headLen = Math.floor(budget * 0.4);
  const midLen = Math.floor(budget * 0.2);
  const tailLen = budget - headLen - midLen;
  const middleStart = Math.max(0, Math.floor(text.length / 2) - midLen);
  return [
    text.slice(0, headLen),
    '[…中间省略…]',
    text.slice(middleStart, middleStart + midLen),
    '[…尾部…]',
    text.slice(-tailLen),
  ].join('\n\n');
}

/**
 * 纯策略函数：把决策模型的答案映射成动作。抽出来是为了单测不触网。
 *
 * 顺序即优先级：缺陷类型 > 体裁 > 成段正文 > 可用性 > 主题一致性。
 * - 先判缺陷类型：整本转储（cap）与乱码/导航页（reject）处置不同，单看分数会把它们压在同一档；
 * - `has_prose` 排在 `usable` 前：实测（2026-10-18）阿里云的 usable 分数几乎恒定在 0.87~0.99，
 *   对垃圾页没有区分度；而「是否存在成段连续论述」这个更客观的问法能拦 13/15 垃圾、只误伤 3/31。
 */
export function classifyMaterialVerdict(
  answers: Record<string, DecisionAnswer> | null | undefined,
  options: {
    usableMin?: number;
    topicMin?: number;
    proseMin?: number;
    rejectGenres?: readonly MaterialGenre[];
  } = {}
): Omit<MaterialGateVerdict, 'provider'> {
  const usable = typeof answers?.usable?.noul === 'number' ? answers.usable.noul : null;
  const defectRaw = answers?.defect?.choice;
  const defect = typeof defectRaw === 'string' && defectRaw in DEFECT_CRITERIA
    ? (defectRaw as MaterialDefect)
    : null;
  const genreRaw = answers?.genre?.choice;
  const genre = typeof genreRaw === 'string' && (MATERIAL_GENRES as readonly string[]).includes(genreRaw)
    ? (genreRaw as MaterialGenre)
    : null;
  const topicMatch =
    typeof answers?.topic_match?.noul === 'number' ? answers.topic_match.noul : null;
  const hasProse = typeof answers?.has_prose?.noul === 'number' ? answers.has_prose.noul : null;

  const usableMin = options.usableMin ?? 0.5;
  const topicMin = options.topicMin ?? 0.3;
  const proseMin = options.proseMin ?? 0.5;
  const rejectGenres = options.rejectGenres ?? DEFAULT_REJECT_GENRES;
  const base = { usable, defect, genre, topicMatch, hasProse };

  if (defect && REJECT_DEFECTS.includes(defect)) {
    return { ...base, action: 'reject', reason: `缺陷类型 ${defect}` };
  }
  if (defect === 'dump') {
    return { ...base, action: 'cap', reason: '超大体量文档，限量收录' };
  }
  // 体裁优先于「有没有正文」：教材对比/教研论文正文再完整，也不是学生学习材料。
  if (genre && rejectGenres.includes(genre)) {
    return { ...base, action: 'reject', reason: `体裁 ${genre}（面向教师/研究者，不适合直接作为学生学习材料）` };
  }
  if (hasProse !== null && hasProse < proseMin) {
    return { ...base, action: 'reject', reason: `无成段正文 ${hasProse.toFixed(2)} < ${proseMin}` };
  }
  if (usable !== null && usable < usableMin) {
    return { ...base, action: 'reject', reason: `可用性 ${usable.toFixed(2)} < ${usableMin}` };
  }
  if (topicMatch !== null && topicMatch < topicMin) {
    return { ...base, action: 'reject', reason: `主题一致性 ${topicMatch.toFixed(2)} < ${topicMin}` };
  }
  return { ...base, action: 'accept', reason: '通过' };
}

/**
 * 主题级覆盖：`topic_<i>` 的 noul 概率 ≥ 阈值即算覆盖。
 * 任一主题缺答（provider 少回/回错 key）时返回空覆盖集合，调用方据此回退字面口径，
 * 不把「判不了」当成「没覆盖」。
 */
export function classifyTopicCoverage(
  answers: Record<string, DecisionAnswer> | null | undefined,
  expectedTopics: readonly string[],
  coveredMin = 0.5
): MaterialTopicCoverage | null {
  if (!expectedTopics.length) return null;
  const covered: string[] = [];
  const missing: string[] = [];
  for (let index = 0; index < expectedTopics.length; index += 1) {
    const probability = answers?.[`topic_${index}`]?.noul;
    if (typeof probability !== 'number') return null;
    (probability >= coveredMin ? covered : missing).push(expectedTopics[index]);
  }
  return { covered, missing };
}

export interface MaterialQualityJudgeInput extends MaterialGateInput {
  expectedTopics: string[];
}

export interface MaterialQualityJudgeOutput {
  verdict: Omit<MaterialGateVerdict, 'provider' | 'topicCoverage'>;
  topicCoverage: MaterialTopicCoverage | null;
}

function buildMaterialQualityRequest(input: MaterialQualityJudgeInput): DecisionRequest {
  const expectedTopics = input.expectedTopics ?? [];
  const topicQuestions: Record<string, DecisionQuestion> = {};
  expectedTopics.forEach((topic, index) => {
    topicQuestions[`topic_${index}`] = {
      type: 'noul',
      question: `这段正文是否实质覆盖了主题「${topic}」？`,
      instructions: '只有正文里存在围绕该主题展开的论述（不是出现同名词）才给高概率；只是在标题/导航/目录里被提到给低概率。',
    };
  });
  return {
    state: {
      目标主题: input.topic,
      页面标题: input.title,
      来源URL: input.url,
      正文节选: sampleForGate(String(input.text || '')),
      ...(expectedTopics.length ? { 期望覆盖主题: expectedTopics } : {}),
    },
    questions: {
      usable: {
        type: 'noul',
        instructions:
          '这份正文是否可以提供给学习者作为学习材料？拦截页、纯导航页、乱码、无字幕视频页、超大体量转储都给低概率；成段且可读的正文给高概率。',
      },
      defect: {
        type: 'choice',
        instructions: '这份正文最主要的缺陷类型是什么？',
        criteria: DEFECT_CRITERIA,
      },
      genre: {
        type: 'choice',
        instructions:
          '这份材料的主要体裁是什么？如果它是写给老师/研究者看的教材对比、教学评论、课程综述或教研论文，必须选 pedagogy_paper / meta_commentary，不要归到 reference 或 notes。',
        criteria: GENRE_CRITERIA,
      },
      topic_match: {
        type: 'noul',
        instructions:
          '这份正文的内容是否与目标主题一致？同名文件的不同版本、主题相近但讲别的事都给低概率。',
      },
      has_prose: {
        type: 'noul',
        instructions:
          '这段正文里是否存在成段的连续论述（至少连续两三百字围绕同一主题展开，而不是导航项、短句堆叠、按钮文字、列表或评论区）？存在给高概率，只有碎片式页面元素给低概率。',
      },
      ...topicQuestions,
    },
  };
}

const materialQualityJudge: JudgeDefinition<MaterialQualityJudgeInput, MaterialQualityJudgeOutput> = {
  id: 'material-quality',
  label: '资料可用性质检',
  stage: 'path',
  description: '判定上传/抓取资料是否成篇、切题、可被正文引用；不可用即不入库。',
  policy: { timeoutMs: 8_000, failMode: 'open' },
  buildRequest: buildMaterialQualityRequest,
  parse(response: JudgeResponseLike, input: MaterialQualityJudgeInput): MaterialQualityJudgeOutput {
    const verdict = classifyMaterialVerdict(response.answers, {
      usableMin: threshold('MATERIAL_GATE_USABLE_MIN', 0.5),
      topicMin: threshold('MATERIAL_GATE_TOPIC_MIN', 0.3),
      proseMin: threshold('MATERIAL_GATE_PROSE_MIN', 0.5),
      rejectGenres: rejectGenresFromEnv(),
    });
    const topicCoverage = classifyTopicCoverage(
      response.answers,
      input.expectedTopics ?? [],
      threshold('MATERIAL_GATE_TOPIC_COVER_MIN', 0.5)
    );
    return { verdict, topicCoverage };
  },
};

registerJudge(materialQualityJudge);

async function isMaterialQualityGateRunnable(decideImpl?: unknown): Promise<boolean> {
  if (decideImpl) return true;
  const inTestRuntime = process.env.NODE_ENV === 'test' || Boolean(process.env.JEST_WORKER_ID);
  if (inTestRuntime && process.env.MATERIAL_QUALITY_GATE_FORCE !== '1') return false;
  if (process.env.MATERIAL_QUALITY_GATE_DISABLED === '1') return false;
  return isJudgeGatewayConfigured('material-quality');
}

export async function gateMaterialDocument(
  input: MaterialGateInput,
  options: {
    timeoutMs?: number;
    signal?: AbortSignal;
    /** 测试注入；缺省走统一判定层（systemone → chat）。 */
    decideImpl?: (
      request: DecisionRequest,
      callOptions?: DecisionCallOptions
    ) => Promise<JudgeResponseLike>;
  } = {}
): Promise<MaterialGateVerdict | null> {
  if (!(await isMaterialQualityGateRunnable(options.decideImpl))) return null;
  const text = String(input?.text || '');
  if (!text.trim()) {
    return { action: 'reject', usable: null, defect: null, genre: null, topicMatch: null, hasProse: null, reason: '正文为空' };
  }

  try {
    // 主题级覆盖（2026-12-07）：每个期望主题一问，避免 choice 只能单选导致的丢标签。
    // 上限 6 条：采集链的 need.queries 声明就是 1-3 条，留余量但不让闸门载荷膨胀。
    const expectedTopics = (input.expectedTopics ?? [])
      .map((item) => String(item || '').trim())
      .filter(Boolean)
      .slice(0, MAX_GATE_TOPICS);

    const outcome = await runJudge<MaterialQualityJudgeInput, MaterialQualityJudgeOutput>(
      'material-quality',
      { ...input, expectedTopics },
      { timeoutMs: options.timeoutMs, signal: options.signal, decideImpl: options.decideImpl }
    );

    if (!outcome.ok || !outcome.value) {
      if (outcome.reason === 'observe' || outcome.reason === 'off') return null;
      const fallback = outcome.reason === 'timeout'
        ? 'timeout'
        : outcome.reason === 'disabled'
          ? 'disabled'
          : outcome.reason === 'not-configured'
            ? 'not-configured'
            : 'error';
      logger.warn('[material-quality-gate] 判定失败（fail-open，按放行处理）', {
        url: input?.url,
        reason: outcome.reason,
        error: outcome.error instanceof Error ? outcome.error.message : String(outcome.error ?? ''),
      });
      recordGateTelemetry(gateVerdict({
        gate: 'material-quality',
        action: 'pass',
        confidence: 0,
        reason: `material-quality-${outcome.reason || 'error'}-fail-open`,
        fallback,
        latencyMs: outcome.latencyMs,
      }), { log: 'always' });
      return null;
    }

    const { verdict, topicCoverage } = outcome.value;
    recordGateTelemetry(gateVerdict({
      gate: 'material-quality',
      action: verdict.action === 'accept' ? 'pass' : verdict.action === 'cap' ? 'cap' : 'drop',
      confidence: 1,
      reason: verdict.reason,
      provider: outcome.provider,
      model: outcome.model,
      latencyMs: outcome.latencyMs,
      evidence: {
        genre: verdict.genre,
        defect: verdict.defect,
        usable: verdict.usable,
        topicMatch: verdict.topicMatch,
        hasProse: verdict.hasProse,
        topicCoverage: topicCoverage
          ? { covered: topicCoverage.covered.length, missing: topicCoverage.missing.length }
          : null,
      },
    }), { log: 'anomaly' });
    return { ...verdict, provider: outcome.provider, topicCoverage };
  } catch (error) {
    logger.warn('[material-quality-gate] 判定失败（fail-open，按放行处理）', {
      url: input?.url,
      error: error instanceof Error ? error.message : String(error),
    });
    recordGateTelemetry(gateVerdict({
      gate: 'material-quality',
      action: 'pass',
      confidence: 0,
      reason: 'material-quality-error-fail-open',
      fallback: /timeout|timed out|abort/i.test(String((error as Error)?.message || error)) ? 'timeout' : 'error',
    }), { log: 'always' });
    return null;
  }
}
