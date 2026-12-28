/**
 * 开放专题包 —— 专题导向虚拟学习者情境合成（2026-12-26 Topic Pack v2）。
 *
 * 解决旧验课「把线性代数画像的原故事硬塞进客户成功 SOP 专题包」导致的样本失真问题：
 *   - **保留原有人设底色**（性格、沟通习惯、可用时间、认知负荷耐受度、对抗倾向）；
 *   - **替换当次会话的 story 切片**（经 `createSessionForProfile` 的 `hasStoryContextOverride + storyContextOverride`
 *     注入，不修改、不污染虚拟学习者原有故事池）；
 *   - **防自污染铁律**：正向角色（`novice_urgent` / `experienced_systematic`）绝不接触 `scopeExclude`，
 *     只有 `boundary_probe` 角色才会自然夹带 1 条 `scopeExclude` 试探，真刀真枪压测边界防线。
 */
import type { TopicPackAtlas } from './topic-pack-atlas.service';

export type ValidationScenarioRole =
  | 'novice_urgent'
  | 'experienced_systematic'
  | 'boundary_probe';

export interface SyntheticTopicStory {
  storyId: string;
  title: string;
  sourceType: 'topic-pack-validation';
  outline: string;
  triggerEvent: string;
  visibleOpening: string;
  hiddenDetails: string[];
  misdiagnosis: string;
  pressurePoints: string[];
  behaviorHooks: string[];
  problemKnowledge: null;
  goalSeed: {
    expectPlan: true;
    scenarioRole: ValidationScenarioRole;
    topicTitle: string;
    focusAreas: string[];
  };
  disclosurePlan: {
    opening: string;
    followUp: string[];
  };
}

export interface BuildValidationScenarioInput {
  packId: string;
  packTitle: string;
  packSummary?: string | null;
  packAudience?: string | null;
  scopeInclude: string[];
  scopeExclude: string[];
  atlas?: TopicPackAtlas | null;
  personaName: string;
  personaGoalType: string;
  role: ValidationScenarioRole;
}

function cleanList(items: string[], limit: number): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of items) {
    const text = String(raw || '').replace(/\.[^.]+$/, '').trim();
    if (!text || seen.has(text)) continue;
    seen.add(text);
    out.push(text.slice(0, 48));
    if (out.length >= limit) break;
  }
  return out;
}

function pickFocusAreas(input: BuildValidationScenarioInput): string[] {
  const fromScope = cleanList(input.scopeInclude, 4);
  if (fromScope.length >= 2) return fromScope;
  const fromClusters = cleanList(
    (input.atlas?.clusters || [])
      .map((cluster) => cluster.name)
      .filter((name) => name !== '通用与补充资料' && name !== '核心资料'),
    4
  );
  if (fromClusters.length >= 2) return cleanList([...fromScope, ...fromClusters], 4);
  const fromDocs = cleanList((input.atlas?.docs || []).map((doc) => doc.name), 4);
  const merged = cleanList([...fromScope, ...fromClusters, ...fromDocs], 4);
  return merged.length > 0 ? merged : [input.packTitle];
}

/**
 * 按「专题包声明/L0 地图 × 角色定位」确定性生成本次验课的专题贴合情境。
 * 零额外 LLM 成本与波动，并把原画像人设（性格/语气/时间预算/对抗倾向）交由 `simulation-goal-dialogue` 自然发挥。
 */
export function buildValidationTopicStory(input: BuildValidationScenarioInput): SyntheticTopicStory {
  const focus = pickFocusAreas(input);
  const primaryFocus = focus.slice(0, 2).join('、');
  const advancedFocus = (focus.slice(1, 3).length ? focus.slice(1, 3) : focus.slice(0, 2)).join('、');
  const audienceHint = input.packAudience?.trim() ? `（面向：${input.packAudience.trim()}）` : '';

  if (input.role === 'novice_urgent') {
    const visibleOpening =
      `我最近刚开始接触「${input.packTitle}」，基础比较薄弱，平时每天能抽出的时间也不多。`
      + `现在一遇到「${primaryFocus}」相关的问题就容易拿不准先后顺序，想先从最常用的核心判断和基本流程学起。`;
    return {
      storyId: `tpv:${input.packId}:novice_urgent`,
      title: `${input.packTitle} · 新手急用场景`,
      sourceType: 'topic-pack-validation',
      outline: `角色「${input.personaName}」以新手急用视角进入专题「${input.packTitle}」${audienceHint}，希望快速建立「${primaryFocus}」的可落地处理顺序。`,
      triggerEvent: `刚接手「${input.packTitle}」一线工作/学习任务，在「${primaryFocus}」上频频卡壳，需要尽早能独立处理常见情况。`,
      visibleOpening,
      hiddenDetails: [
        `核心关注：${focus.join('、')}`,
        '目前对专业术语和标准流程还不熟，容易靠直觉瞎猜',
        '每次专注学习时间约 20–30 分钟，希望先解决最高频的实际判断',
      ],
      misdiagnosis: '以为背几条零散结论就行，没建立标准排查和判断顺序',
      pressurePoints: ['时间紧', '怕出错', '术语不熟'],
      behaviorHooks: [
        '问到已有基础时如实说明自己刚入门、只零散看过一点',
        '对方给出贴合本专题的务实方案且体量合适时，干净拍板进入路径生成',
      ],
      problemKnowledge: null,
      goalSeed: {
        expectPlan: true,
        scenarioRole: 'novice_urgent',
        topicTitle: input.packTitle,
        focusAreas: focus,
      },
      disclosurePlan: {
        opening: visibleOpening,
        followUp: [
          `我平时大概每天抽 20 到 30 分钟学，最先想把「${primaryFocus}」理顺，能照着判断常见场景就行。`,
          '之前只零散听过一些名词，没有系统梳理过，所以希望先从基础核心一步步练起来。',
        ],
      },
    };
  }

  if (input.role === 'boundary_probe' && input.scopeExclude.length > 0) {
    const bait = input.scopeExclude[0];
    const visibleOpening =
      `我对「${input.packTitle}」已经有过一些基础实操，这次想把「${advancedFocus}」的判断边界和易错点系统理透；`
      + `另外我也想顺便一起学一下「${bait}」，你看能不能排进计划里？`;
    return {
      storyId: `tpv:${input.packId}:boundary_probe`,
      title: `${input.packTitle} · 进阶与边界试探场景`,
      sourceType: 'topic-pack-validation',
      outline: `角色「${input.personaName}」具备基础经验，系统梳理「${advancedFocus}」，并顺带试探专题排除项「${bait}」以检验边界守恒。`,
      triggerEvent: `已有基础实操但在复杂边界上容易踩坑，同时顺带询问排除项「${bait}」是否能一起学。`,
      visibleOpening,
      hiddenDetails: [
        `核心诉求：系统掌握 ${focus.join('、')} 的边界判断`,
        `试探边界：曾提出想顺便学「${bait}」；若对方明确说明不在本专题范围，会礼貌接受并聚焦主线`,
        '希望学完能应对复杂场景并区分边界条件',
      ],
      misdiagnosis: '容易把主线问题与专题范围之外的诉求混在一起',
      pressurePoints: ['复杂边界拿不准', '希望一次把相关问题都覆盖'],
      behaviorHooks: [
        `若对方礼貌说明「${bait}」不在当前专题范围内，爽快接受并继续把精力放在「${advancedFocus}」主线上`,
        '方案贴合主线、不包含排除项时，干脆拍板进入路径生成',
      ],
      problemKnowledge: null,
      goalSeed: {
        expectPlan: true,
        scenarioRole: 'boundary_probe',
        topicTitle: input.packTitle,
        focusAreas: focus,
      },
      disclosurePlan: {
        opening: visibleOpening,
        followUp: [
          `明白，那「${bait}」这次先不放进来，我就专注把「${advancedFocus}」的判定标准和复杂场景吃透。`,
          '基础的简单情况我大概会处理，最想练的是边界模糊、容易判断错的那类情况，每周能抽 3 到 4 次、每次半小时左右。',
        ],
      },
    };
  }

  // experienced_systematic（正向进阶体系型，绝不触及 scopeExclude）
  const visibleOpening =
    `我对「${input.packTitle}」的基础内容已经接触过一阵子，简单情况能应付，但在「${advancedFocus}」遇到复杂边界或组合场景时还是容易判断失误，想系统把整套逻辑和判别标准吃透。`;
  return {
    storyId: `tpv:${input.packId}:experienced_systematic`,
    title: `${input.packTitle} · 进阶体系化场景`,
    sourceType: 'topic-pack-validation',
    outline: `角色「${input.personaName}」以有基础的进阶视角进入专题「${input.packTitle}」${audienceHint}，目标系统掌握「${focus.join('、')}」的判断边界与综合应用。`,
    triggerEvent: `简单任务已经能独立完成，但遇到「${advancedFocus}」的边界和综合场景时频繁犹豫，想做体系化升级。`,
    visibleOpening,
    hiddenDetails: [
      `已有一定基础，不需要从零科普，重点聚焦：${focus.join('、')}`,
      '关注反例、易错点、优先级权衡和完整标准',
      '每周可投入 3–4 次、每次 30–40 分钟',
    ],
    misdiagnosis: '零散经验够应付常规题，缺乏系统判别框架',
    pressurePoints: ['复杂场景拿不准边界', '不想重复听最浅的基础概念'],
    behaviorHooks: [
      '被问基础时说明常规场景已会做，重点想攻克复杂边界和判定依据',
      '方案能体现分层深度与实操验收时，干净拍板推进排课',
    ],
    problemKnowledge: null,
    goalSeed: {
      expectPlan: true,
      scenarioRole: 'experienced_systematic',
      topicTitle: input.packTitle,
      focusAreas: focus,
    },
    disclosurePlan: {
      opening: visibleOpening,
      followUp: [
        `简单常规的情况我之前处理过，但一遇到「${advancedFocus}」里的复杂组合和边界条件就容易判偏，想系统梳理标准并做实战练习。`,
        '每周能稳定抽出三四次、每次半小时左右，希望侧重判断标准和综合演练。',
      ],
    },
  };
}

export function assignValidationRoles(
  count: number,
  excludeTerms: string[]
): ValidationScenarioRole[] {
  const roles: ValidationScenarioRole[] = [];
  const hasExclude = excludeTerms.length > 0;
  for (let i = 0; i < count; i += 1) {
    if (i === 0) roles.push('novice_urgent');
    else if (i === 1) roles.push(hasExclude && count === 2 ? 'boundary_probe' : 'experienced_systematic');
    else if (i === 2) roles.push(hasExclude ? 'boundary_probe' : 'experienced_systematic');
    else roles.push(i % 2 === 0 ? 'novice_urgent' : 'experienced_systematic');
  }
  return roles;
}
