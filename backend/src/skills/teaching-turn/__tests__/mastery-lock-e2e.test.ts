/**
 * 口头掌握锁的**端到端**接线（2026-12-09 切 on 模式后补）。
 *
 * 背景：`masteryClaim` 是 turn-move 三个硬闸里**唯一会改变学习者知识点状态**的一个——
 * 学生一句「我懂了/继续」而没有可核对产出时，本轮不得把任何知识点晋升成 mastered。
 *
 * 链路共有四段，此前每段各自有测试，但没有一条测试把它们串起来：
 *   ① precheck.masteryClaim=true
 *   ② turn-move → hardGates.lockMasteryPromotion=true        (arbiter-equivalence 覆盖)
 *   ③ buildTeachingTurnInput → controls.lockMasteryPromotion  (teaching-turn-shared)
 *   ④ normalizeOutput → enforceMasteryPromotionLock 压回 learning
 *
 * 真课首轮 on 实测暴露过风险：判定全超时 → precheck=null → 锁不生效 → 「我懂了」照样晋升。
 * 本测试钉住 ②→④ 这段：只要 controls.lockMasteryPromotion 传进来，mastered 就必须被压回，
 * 且 progress 封顶 75；同时**不得**误伤本轮之前已经 mastered 的点。
 */
const mockCallPrompt = jest.fn();

jest.mock('../../../composers/prompt-composer', () => ({ callPrompt: mockCallPrompt }));

import {
  teachingTurnAgentHandler,
  type TeachingTurnInput,
  type TeachingTurnKnowledgePoint,
  type TeachingTurnOutput,
} from '../index';

const LEARNER_UTTERANCE = '我懂了，这些核心内容我已经掌握了，可以继续了';

const baseInput: TeachingTurnInput = {
  messages: [{ role: 'user', content: LEARNER_UTTERANCE }],
  learner: {} as TeachingTurnInput['learner'],
  scenario: {
    subject: 'TypeScript',
    topic: '泛型约束',
    taskTitle: '读泛型声明',
    taskDescription: '读出 K extends keyof T 的约束方向',
    taskType: 'practice',
  },
  // 本轮之前：kc-0 已经是 mastered（不该被动），kc-1 尚在 learning（本轮想冲 mastered）
  knowledge: {
    points: [
      { kcId: 'kc-0', name: '识别尖括号参数', status: 'mastered', progress: 100 },
      { kcId: 'kc-1', name: '识别约束方向', status: 'learning', progress: 60 },
    ],
  },
};

/** 模型本轮：声称两个点都 mastered——kc-1 是「口头宣称就晋升」的典型越权 */
const basePayload = {
  reply: '既然你觉得掌握了，那我们先往下走。',
  analysis: {
    cognitiveLevel: 'understand',
    levelScore: 2,
    understanding: 0.8,
    confusionPoints: [],
    engagement: 0.8,
    emotionalState: 'positive',
    loadIndex: 0.4,
    loadBasis: 'semantic',
  },
  knowledge: {
    currentPoint: '识别约束方向',
    points: [
      { kcId: 'kc-0', name: '识别尖括号参数', status: 'mastered', progress: 100 },
      { kcId: 'kc-1', name: '识别约束方向', status: 'mastered', progress: 95 },
    ],
  },
  pedagogy: { strategies: ['explain'] },
  control: { isCompletionCandidate: false, shouldTriggerPeer: false },
};

async function run(payload: unknown, input: TeachingTurnInput): Promise<TeachingTurnOutput> {
  mockCallPrompt.mockReset();
  mockCallPrompt.mockImplementation(async (spec: { normalizeOutput: (parsed: unknown, input: TeachingTurnInput) => TeachingTurnOutput }) => ({
    success: true,
    output: spec.normalizeOutput(payload, input),
    runtimeEnvelope: null,
    debug: {},
  }));
  const output = await teachingTurnAgentHandler(input);
  return output.internal?.ext?.teaching as TeachingTurnOutput;
}

/** 归一化后的知识点数组（与真课落库位置一致：internal.ext.teaching.knowledge.points） */
function pointsOf(teaching: TeachingTurnOutput): TeachingTurnKnowledgePoint[] {
  return teaching?.knowledge?.points ?? [];
}

describe('masteryClaim 硬闸端到端（precheck → controls → normalize）', () => {
  it('controls.lockMasteryPromotion=true：本轮新增的 mastered 被压回 learning，progress 封顶 75', async () => {
    const teaching = await run(basePayload, {
      ...baseInput,
      controls: { ...(baseInput.controls ?? {}), lockMasteryPromotion: true },
    });
    const points = pointsOf(teaching);

    expect(points.length).toBeGreaterThan(0);
    const kc1 = points.find((p) => p.name === '识别约束方向' || p.kcId === 'kc-1');
    expect(kc1).toBeDefined();
    expect(kc1!.status).toBe('learning');
    expect(Number(kc1!.progress)).toBeLessThanOrEqual(75);
  });

  it('锁不误伤：本轮之前已 mastered 的点保持 mastered', async () => {
    const teaching = await run(basePayload, {
      ...baseInput,
      controls: { ...(baseInput.controls ?? {}), lockMasteryPromotion: true },
    });
    const points = pointsOf(teaching);

    const kc0 = points.find((p) => p.name === '识别尖括号参数' || p.kcId === 'kc-0');
    expect(kc0).toBeDefined();
    expect(kc0!.status).toBe('mastered');
  });

  it('没有锁时（判定缺席 / 非 masteryClaim 回合）模型自己的 mastered 结论不被动', async () => {
    const teaching = await run(basePayload, baseInput);
    const points = pointsOf(teaching);

    expect(points.length).toBeGreaterThan(0);
    const kc1 = points.find((p) => p.name === '识别约束方向' || p.kcId === 'kc-1');
    expect(kc1).toBeDefined();
    // 对照组：确认上面两条的差异确实来自锁，而不是归一化本来就压 mastered
    expect(kc1!.status).toBe('mastered');
  });
});
