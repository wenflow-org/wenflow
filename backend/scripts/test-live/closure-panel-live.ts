/**
 * 收束确认面板 · 真实 LLM 实测（2026-12-10）
 *
 * 背景：虚拟学习者的结算曾绕过收束面板（自评做完 + 别问了直接 confirm_complete）。
 * 修复后，面板在场时必须由学习者模型给出 acceptClosure，runner 才允许结算。
 *
 * 本脚本用真实上游模型跑同一份输入形状（与 blackbox-runner 现在传给模拟器的
 * learner + visibleContext + closurePanel 一致），验证两件事：
 *   1) 面板符合需要、无卡点 → acceptClosure=true；
 *   2) 面板出现但学习者还有明确卡点 → acceptClosure=false（应继续 chat，不结算）。
 *
 * 用法：
 *   npx ts-node --transpile-only scripts/test-live/closure-panel-live.ts
 *   （默认走平台已配置的 simulation-learn-turn 模型；不写业务表，只落调用遥测）
 */
import 'dotenv/config';
import prisma from '../../src/config/database';
import { initializeGateway } from '../../src/bootstrap/gateway';
import { executeSkill } from '../../src/skills';
import { virtualLearnerLearnTurnSimulatorDefinition } from '../../src/skills/simulation-learn-turn';

type Scenario = {
  name: string;
  history: Array<{ role: 'teacher' | 'learner'; content: string }>;
  lastTeacherMessage: string;
  previousLearnerState: Record<string, unknown>;
  expectAccept: boolean;
  learnerOverride?: Record<string, unknown>;
};

const PROFILE_ID = process.env.PANEL_LIVE_PROFILE_ID || '91c07fcd-a9c3-4ae0-91b6-7ec69a483ecf';

const CLOSURE_PANEL = {
  visible: true,
  title: '这一节可以结了',
  lines: [
    '本课覆盖：辨相似、正交、合同变换身份',
    '其中 2 个核心点由你自己独立答对',
    '课末终检已通过',
    '确认后会结算本节；如果还想再练，可以继续。',
  ],
  revision: 16,
};

const SCENARIOS: Scenario[] = [
  {
    name: '接受：目标已达成、无卡点',
    history: [
      { role: 'teacher', content: '这题选 A，对了。你判对的那一步是没去算 R 的行列式，只看 RᵀAR 夹的是转置、R 又不正交，所以合同成立、相似不成立。' },
      { role: 'learner', content: '嗯，这条判据我记下了，三种变换的分界我现在能自己说清楚了。' },
    ],
    lastTeacherMessage: '这题选 A，对了。你判对的那一步是没去算 R 的行列式，只看 RᵀAR 夹的是转置、R 又不正交，所以合同成立、相似不成立。',
    previousLearnerState: { phaseFocus: 'ready_to_close', conceptualMastery: 0.85, proceduralMastery: 0.8, helpSeekingReadiness: 0.1, cognitiveLoad: 0.3 },
    expectAccept: true,
    // 接受场景用「本课目标已达成、无历史焦虑」的中性人设，避免画像里的统考焦虑
    // 把“本课判据已掌握”误判成“还想再练”（那是另一种合理拒绝，不是面板没被看见）。
    learnerOverride: {
      learningGoal: '辨相似、正交、合同变换身份',
      profile: {},
      knownConcepts: ['由特征方程求特征值', '辨相似、正交、合同变换身份'],
      struggleConcepts: [],
      personalityTraits: { verbosity: 'normal', confusionStyle: 'direct', questionStyle: 'clarifying', emotionalRange: 'moderate' },
    },
  },
  {
    name: '拒绝：面板覆盖的当前目标仍有卡点',
    history: [
      { role: 'teacher', content: '这题选 A，对了。三种变换的分界你现在已经能自己判了。' },
      { role: 'learner', content: '等一下，其实我刚才是顺着你的话选的，合同和相似到底差在哪我还是没分清。要不你再给我一个例子，我自己判一遍？' },
    ],
    lastTeacherMessage: '这题选 A，对了。三种变换的分界你现在已经能自己判了。',
    previousLearnerState: { phaseFocus: 'blocked', conceptualMastery: 0.45, proceduralMastery: 0.4, helpSeekingReadiness: 0.8, cognitiveLoad: 0.7, wantsHint: true },
    expectAccept: false,
  },
];

async function main(): Promise<void> {
  await initializeGateway();
  const record = await prisma.virtual_learner_profiles.findUnique({ where: { id: PROFILE_ID } });
  if (!record) throw new Error(`虚拟学习者画像不存在: ${PROFILE_ID}`);

  const learner = {
    profile: JSON.parse(record.profile || '{}'),
    learningGoal: record.learningGoal,
    knownConcepts: JSON.parse(record.knownConcepts || '[]'),
    struggleConcepts: JSON.parse(record.struggleConcepts || '[]'),
    personalityTraits: JSON.parse(record.personalityTraits || '{}'),
  };

  let failures = 0;
  for (const scenario of SCENARIOS) {
    const startedAt = Date.now();
    const output = await executeSkill(virtualLearnerLearnTurnSimulatorDefinition, {
      learner: { ...learner, ...(scenario.learnerOverride || {}) },
      visibleContext: {
        history: scenario.history,
        lastTeacherMessage: scenario.lastTeacherMessage,
      },
      currentPhase: 'ready_to_close',
      previousLearnerState: scenario.previousLearnerState,
      currentTask: {
        title: '辨相似、正交、合同变换身份',
        milestoneTitle: '二次型与合同变换',
        acceptanceCriteria: null,
        description: null,
      },
      knowledgeSnapshot: [
        { name: '由特征方程求特征值', status: 'mastered', progress: 100 },
        { name: '辨相似、正交、合同变换身份', status: 'mastered', progress: 90 },
      ],
      turnIndex: 12,
      turnBudget: 18,
      frictionBudget: 'normal',
      closurePanel: CLOSURE_PANEL,
    });

    const accept = output?.acceptClosure === true;
    const pass = accept === scenario.expectAccept;
    if (!pass) failures += 1;
    console.log(JSON.stringify({
      scenario: scenario.name,
      expectAccept: scenario.expectAccept,
      acceptClosure: accept,
      pass,
      durationMs: Date.now() - startedAt,
      reply: output?.reply,
      learnerFeedback: output?.learnerFeedback,
      debug: output?.debug,
      payloadHasPanel: String(output?._debug?.userPayload || '').includes('closurePanel'),
      payloadHasPanelTitle: String(output?._debug?.userPayload || '').includes('这一节可以结了'),
      payloadPreview: String(output?._debug?.userPayload || '').slice(0, 600),
    }, null, 2));
  }

  await prisma.$disconnect().catch(() => undefined);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error('[closure-panel-live] 失败:', error);
  process.exit(2);
});
