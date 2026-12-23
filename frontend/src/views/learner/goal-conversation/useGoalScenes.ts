/**
 * 目标规划入口态的示例方向池。
 *
 * 2026-12-14 从 V2GoalConversation.vue 抽出：池子只服务入口态，默认展示前 3 个，
 * 「换一批」从全部场景中随机抽 3 个不重复。
 */
import { computed, ref } from 'vue';

export interface GoalScene {
  title: string;
  desc: string;
  seed: string;
  bg: string;
  ink: string;
  icon: string;
}

const SCENE_BATCH_SIZE = 3;

/**
 * 场景池：前 3 条是默认 starter（学习台空态与目标规划入口共用），其余通过「换一批」抽取。
 *
 * 选例口径（长学习 · 认知升级 · 纯文本零物理交互）：
 *  - 长学习：需要多阶段、系统化推进的长期能力建设，剔除一次性应急/单节考点；
 *  - 提升认知：聚焦底层思维模型、分析框架、系统认知与思想脉络；
 *  - 拒收 one-shot 任务：如 Excel 操作技巧、考驾照、单幅美术/绘画等学完即止的技能，
 *    即使热门也不作为 case；首句开场须是持续学习的意图，而不是一次性交付物；
 *  - 零物理交互：不涉及线下口头表达/紧张、亲子沟通、音频通勤收听或外部软件操作，
 *    全部可通过纯文本对话、阅读、推理、建模与写作训练闭环。
 *  - 结构分布：前 9 条为系统长学习样本，后 3 条（宏观经济 / 西方哲学 / 王阳明心学）为开放探索进入态样本。
 */
const scenePool: GoalScene[] = [
  {
    title: '系统训练逻辑与论证分析',
    desc: '前提识别、隐含假设与谬误拆解，写清复杂观点',
    seed: '我常常能感觉到一个观点不对劲，却说不出漏洞在哪。想把逻辑与论证分析当成一项长期训练，系统理解前提、推理与论证结构，逐步做到能拆解复杂观点，也能把自己的判断写清楚、说严密',
    bg: 'color-mix(in srgb, var(--amber) 14%, transparent)', ink: 'var(--amber-ink)',
    icon: '<svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M6 2h9l5 5v15a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zm8 1.5V8h4.5L14 3.5zM7 12h10v2H7v-2zm0 4h10v2H7v-2z"/></svg>'
  },
  {
    title: '认识行为经济学与认知偏差',
    desc: '双系统、前景理论与启发式，看清思维盲区',
    seed: '我发现自己做判断时，常被直觉、从众和「已经投入这么多」带着走。想持续学习行为经济学与认知科学，理解这些偏差为什么会系统出现，并在真实决策里反复练习识别和校正',
    bg: 'color-mix(in srgb, var(--green) 12%, transparent)', ink: 'var(--green-ink)',
    icon: '<svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M20 12 12 4H4v8l8 8 8-8zM7 8a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3z"/></svg>'
  },
  {
    title: '建立概率与贝叶斯思维',
    desc: '基率、先验更新与因果推断，识破直觉偏差',
    seed: '我看数据、新闻和别人的结论时，容易把相关当因果、被小样本带偏。想用几个月持续建立概率与贝叶斯思维，学会区分先验与证据、在不确定性中更新判断，并把它变成长期的思考习惯',
    bg: 'color-mix(in srgb, var(--green) 12%, transparent)', ink: 'var(--green-ink)',
    icon: '<svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M12 3c4.4 0 8 1.3 8 3s-3.6 3-8 3-8-1.3-8-3 3.6-3 8-3zm8 6.5V12c0 1.7-3.6 3-8 3s-8-1.3-8-3V9.5c1.6 1.2 4.6 2 8 2s6.4-.8 8-2zm0 5V17c0 1.7-3.6 3-8 3s-8-1.3-8-3v-2.5c1.6 1.2 4.6 2 8 2s6.4-.8 8-2z"/></svg>'
  },
  {
    title: '从原理理解大语言模型',
    desc: '注意力机制、对齐与能力边界，超越工具用法',
    seed: '我日常高频使用 AI，但对它为什么会涌现、为什么会产生幻觉一直停留在科普层面。不想只学提示词技巧，想从原理上系统理解大语言模型的训练、推理机制与能力边界',
    bg: 'color-mix(in srgb, var(--cyan) 14%, transparent)', ink: 'var(--wf-color-secondary-dark)',
    icon: '<svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M12 2a7 7 0 0 0-7 7c0 2.5 1.3 4.7 3.3 5.9L9 20h6l.7-5.1C17.7 13.7 19 11.5 19 9a7 7 0 0 0-7-7zm-1 15v-3.5l-2-2 1.4-1.4 1.6 1.6 1.6-1.6 1.4 1.4-2 2V17h-2z"/></svg>'
  },
  {
    title: '拆解学术论文的论证骨架',
    desc: '研究问题、方法边界与逻辑链，读透英文文献',
    seed: '我需要长期阅读英文学术文献，单词都认识，但很难快速看穿作者的问题定义、论证链条和结论边界，想系统建立拆解与批判性阅读论文的方法框架',
    bg: 'color-mix(in srgb, var(--accent) 13%, transparent)', ink: 'var(--purple-ink)',
    icon: '<svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M18 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2zm0 18H6V4h2v8l2.5-1.5L13 12V4h5v16z"/></svg>'
  },
  {
    title: '读懂历史演进与制度因果',
    desc: '财政、官僚与社会结构，摆脱碎片背诵',
    seed: '我看历史书总是记住一堆零散事件和年份，串不成规律。想以中国历代制度演变为线索系统学习，理解财政、权力结构与社会变迁之间的深层因果关系',
    bg: 'color-mix(in srgb, var(--accent) 13%, transparent)', ink: 'var(--purple-ink)',
    icon: '<svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M13 3a9 9 0 1 0 9 9h-2a7 7 0 1 1-7-7V3zm-1 4v6l5 3 1-1.7-4-2.3V7h-2z"/></svg>'
  },
  {
    title: '非技术背景建立架构思维',
    desc: '分层、并发、一致性与权衡，真正读懂技术方案',
    seed: '我不是程序员，但工作里经常要评估技术方案。不想学写代码，想系统建立分布式与软件架构的底层认知，真正理解缓存、异步、一致性和扩展性背后的取舍逻辑',
    bg: 'color-mix(in srgb, var(--cyan) 14%, transparent)', ink: 'var(--wf-color-secondary-dark)',
    icon: '<svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M14.6 16.6 19.2 12l-4.6-4.6 1.4-1.4L22 12l-5.9 5.9-1.5-1.3zm-5.2 0L7.8 18l-5.8-6 5.8-6 1.6 1.4L4.8 12l4.6 4.6z"/></svg>'
  },
  {
    title: '读懂公司财报与基本面',
    desc: '利润、现金流与商业模式，建立独立分析框架',
    seed: '我想系统学会看懂上市公司财报，不只是背几个财务指标，而是能从利润表、资产负债表和现金流量表的勾稽关系里，判断一家公司的商业模式和真实盈利质量',
    bg: 'color-mix(in srgb, var(--blue) 12%, transparent)', ink: 'var(--blue-deep)',
    icon: '<svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M4 20V4h2v14h14v2H4zm4-3V9h2v8H8zm4 0V5h2v12h-2zm4 0v-6h2v6h-2z"/></svg>'
  },
  {
    title: '用博弈论看清策略与激励',
    desc: '激励相容、承诺与信息不对称，升级决策视角',
    seed: '我平时看商业竞争和制度设计总停留在表面现象，想系统学习博弈论和机制设计的核心框架，学会从参与方激励、信息结构和均衡演化的角度分析复杂决策问题',
    bg: 'color-mix(in srgb, var(--amber) 14%, transparent)', ink: 'var(--amber-ink)',
    icon: '<svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M12 2 3 6.5v2h18v-2L12 2zm-7 9v7H3v2h18v-2h-2v-7h-2v7h-4v-7h-2v7H7v-7H5z"/></svg>'
  },
  {
    title: '看懂宏观经济与货币周期',
    desc: '利率、通胀、信用扩张与周期传导逻辑',
    seed: '每次看财经新闻里的降息、通胀、汇率波动都像看碎片信息，想系统学习宏观经济学与货币银行学的核心逻辑，建立一套能把政策变化和经济周期串起来的分析框架',
    bg: 'color-mix(in srgb, var(--red) 12%, transparent)', ink: 'var(--red-ink)',
    icon: '<svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M3 4h18v11H3V4zm2 2v7h14V6H5zm5 11h4v2h-4v-2z"/></svg>'
  },
  {
    title: '西方哲学思想史从哪读起',
    desc: '不用先懂流派：先看不同时代的人在追问什么，拿一张思想地图',
    seed: '我想系统了解西方哲学的主要脉络，看看不同时代的哲学家是怎么追问世界、知识与价值的，暂时没想好从哪一派切入，想先建立一张整体地图',
    bg: 'color-mix(in srgb, var(--blue) 12%, transparent)', ink: 'var(--blue-deep)',
    icon: '<svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M12 3a9 9 0 1 0 4.6 16.7L21 21l-1.3-4.4A9 9 0 0 0 12 3zm0 2a7 7 0 0 1 5.7 10.9l.7 2.4-2.4-.7A7 7 0 1 1 12 5zm-1 3h2v5h-2V8zm0 6h2v2h-2v-2z"/></svg>'
  },
  {
    title: '系统研读王阳明心学',
    desc: '从《传习录》的几段原文出发，弄懂「知行合一」到底在说什么',
    seed: '我想系统研读王阳明心学，不为了考试。想弄明白心即理、知行合一、致良知在思想史里的来龙去脉，最终能自己读懂并分析《传习录》里的核心选段',
    bg: 'color-mix(in srgb, var(--amber) 14%, transparent)', ink: 'var(--amber-ink)',
    icon: '<svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M12 21s-7-4.5-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 11c0 5.5-7 10-7 10z"/></svg>'
  }
];


/** 学习台空态与目标规划入口共用的三条 starter（title/seed 同源，避免两处口径漂移）。 */
export const GOAL_STARTERS = scenePool.slice(0, SCENE_BATCH_SIZE).map((s) => ({ text: s.title, seed: s.seed }));

/** 全部场景池（只读；入口「换一批」与行为测试按 title→seed 核对用）。 */
export const GOAL_SCENE_POOL: readonly GoalScene[] = scenePool;

/** 场景展示：默认展示前 3 个，点「换一批」从全部场景中随机抽 3 个不重复 */
export function useGoalScenes() {
  const shuffledScenes = ref<GoalScene[] | null>(null);
  const displayScenes = computed(() => shuffledScenes.value ?? scenePool.slice(0, SCENE_BATCH_SIZE));

  function shuffleScenes() {
    shuffledScenes.value = [...scenePool].sort(() => Math.random() - 0.5).slice(0, SCENE_BATCH_SIZE);
  }

  return { displayScenes, shuffleScenes };
}
