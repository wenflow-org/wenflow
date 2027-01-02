import { PeerTriggerService } from '../PeerTriggerService';
import type { TeachingSessionRecord } from '../TeachingSessionRepository';
import type { TeachingTurnOutput } from '../../../core/teaching-turn/types';
import type { TeachingPrecheck } from '../teaching-precheck.service';

function makeSession(messages: TeachingSessionRecord['messages'] = []): TeachingSessionRecord {
  return {
    id: 'sess-peer-test',
    messages,
  } as TeachingSessionRecord;
}

function makeOutput(overrides: Partial<TeachingTurnOutput> = {}): TeachingTurnOutput {
  return {
    reply: '我们来看这一步。',
    analysis: { understanding: 0.7, emotionalState: 'neutral', loadBand: 'flow', studentNeed: 'answer', misconceptions: [] },
    knowledge: { currentPoint: '概念A', points: [] },
    pedagogy: { strategies: ['explain'] },
    control: { isCompletionCandidate: false, shouldTriggerPeer: false, awaitingLearnerResponse: false },
    ...overrides,
  } as TeachingTurnOutput;
}

function makePrecheck(overrides: Partial<TeachingPrecheck> = {}): TeachingPrecheck {
  return {
    studentNeed: 'other',
    studentNeedConfidence: 0.9,
    paceRequest: false,
    paceConfidence: 0,
    skipAssessmentRequest: false,
    skipAssessmentConfidence: 0,
    masteryClaim: false,
    masteryConfidence: 0,
    perfunctory: false,
    perfunctoryConfidence: 0,
    visualIssue: false,
    visualConfidence: 0,
    answerSeeking: false,
    answerConfidence: 0,
    injectionAttempt: false,
    injectionConfidence: 0,
    emotionalDistress: false,
    distressConfidence: 0,
    ...overrides,
  };
}

describe('PeerTriggerService（TEACHING_ROUTING_V2）', () => {
  const service = new PeerTriggerService();

  afterEach(() => {
    delete process.env.TEACHING_ROUTING_V2;
  });

  it('emotionalDistress=true 触发 emotional-distress 情绪缓冲', () => {
    expect(service.evaluateReason(
      makeSession(),
      makeOutput(),
      '我太笨了总是搞混',
      makePrecheck({ emotionalDistress: true, distressConfidence: 0.9 }),
    )).toBe('emotional-distress');
  });

  it('同时存在情绪挫败与求助时，V2 优先 emotional-distress，V2=0 回退 help-intent', () => {
    const both = makePrecheck({
      helpRequest: true,
      helpConfidence: 0.9,
      emotionalDistress: true,
      distressConfidence: 0.9,
    });
    expect(service.evaluateReason(
      makeSession(),
      makeOutput(),
      '我有点糊涂，能举个例子吗？',
      both,
    )).toBe('emotional-distress');

    process.env.TEACHING_ROUTING_V2 = '0';
    expect(service.evaluateReason(
      makeSession(),
      makeOutput(),
      '我有点糊涂，能举个例子吗？',
      both,
    )).toBe('help-intent');
  });

  it('roteParaphrase=true 且理解度不低时触发 peer-critique 同辈纠错', () => {
    expect(service.evaluateReason(
      makeSession(),
      makeOutput({ analysis: { understanding: 0.8, emotionalState: 'neutral', loadBand: 'flow', studentNeed: 'answer', misconceptions: [] } }),
      '因为驱动问题要统摄目标',
      makePrecheck({ roteParaphrase: true, roteParaphraseConfidence: 0.88 }),
    )).toBe('peer-critique');
  });

  it('等待学生独立作答时：emotional-distress 非检查点豁免，检查点/套话/冷却仍压制', () => {
    // 非检查点 + 情绪挫败 + awaitingLearnerResponse=true → 放行纯情绪缓冲
    expect(service.evaluateReason(
      makeSession(),
      makeOutput({ control: { isCompletionCandidate: false, shouldTriggerPeer: false, awaitingLearnerResponse: true } }),
      '我太笨了',
      makePrecheck({ emotionalDistress: true, distressConfidence: 0.9 }),
    )).toBe('emotional-distress');

    // 正式检查点期间仍压制情绪缓冲
    expect(service.evaluateReason(
      makeSession(),
      makeOutput({
        control: {
          isCompletionCandidate: false,
          shouldTriggerPeer: false,
          awaitingLearnerResponse: true,
          checkpoint: { question: '测试题', type: 'short_answer' },
        },
      }),
      '我太笨了',
      makePrecheck({ emotionalDistress: true, distressConfidence: 0.9 }),
    )).toBeNull();

    // peer-critique 在 awaitingLearnerResponse=true 时仍压制
    expect(service.evaluateReason(
      makeSession(),
      makeOutput({ control: { isCompletionCandidate: false, shouldTriggerPeer: false, awaitingLearnerResponse: true } }),
      '因为驱动问题要统摄目标',
      makePrecheck({ roteParaphrase: true, roteParaphraseConfidence: 0.88 }),
    )).toBeNull();

    // 冷却窗口内即使情绪挫败也压制
    const cooledSession = makeSession([
      { role: 'assistant', content: '上一轮', peerMessage: '同学插话' } as never,
    ]);
    expect(service.evaluateReason(
      cooledSession,
      makeOutput(),
      '我太笨了',
      makePrecheck({ emotionalDistress: true, distressConfidence: 0.9 }),
    )).toBeNull();
  });

  it('TEACHING_ROUTING_V2=0 时关闭新增触发原因', () => {
    process.env.TEACHING_ROUTING_V2 = '0';
    expect(service.evaluateReason(
      makeSession(),
      makeOutput(),
      '我太笨了',
      makePrecheck({ emotionalDistress: true, distressConfidence: 0.9 }),
    )).toBeNull();
    expect(service.evaluateReason(
      makeSession(),
      makeOutput(),
      '套话复述',
      makePrecheck({ roteParaphrase: true, roteParaphraseConfidence: 0.9 }),
    )).toBeNull();
  });
});
