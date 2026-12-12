/**
 * 伴学触发判定单测。
 *
 * 2026-12-10：求助意图与「老师在等学员作答」都只认结构化判定——
 * 前者是决策模型的 `precheck.helpRequest`，后者是 teaching-turn 的
 * `control.awaitingLearnerResponse`。原先的 helpKeywords / awaitingLearnerWorkPatterns
 * 词面判据已全部删除（它们是关键词拦截）。
 */
import { PeerTriggerService } from '../PeerTriggerService';
import type { TeachingSessionRecord } from '../TeachingSessionRepository';

const service = new PeerTriggerService();

type Msg = Partial<TeachingSessionRecord['messages'][number]> & { role: string; content: string };

function sessionWith(messages: Msg[]): TeachingSessionRecord {
  return { id: 'teaching_test', messages } as unknown as TeachingSessionRecord;
}

function output(overrides: Record<string, unknown> = {}) {
  return {
    control: { shouldTriggerPeer: false },
    analysis: { understanding: 0.8, cognitiveLevel: 'understand' },
    ...overrides,
  } as Parameters<PeerTriggerService['shouldTrigger']>[1];
}

/** 决策模型判定「求助」：意图门只认判定。 */
const helpPrecheck = {
  studentNeed: 'continue', studentNeedConfidence: 0.9, helpRequest: true, helpConfidence: 0.9,
} as unknown as NonNullable<Parameters<PeerTriggerService['shouldTrigger']>[3]>;

describe('PeerTriggerService（伴学触发）', () => {
  it('普通提问（含「怎么/为什么」）不再靠词面触发', () => {
    const session = sessionWith([{ role: 'assistant', content: '老师讲解' }]);
    expect(service.shouldTrigger(session, output(), '这个怎么流动？为什么珍珠会沉底？')).toBe(false);
  });

  it('决策模型判定求助 → 触发（即使句子里没有任何求助词）', () => {
    const session = sessionWith([{ role: 'assistant', content: '老师讲解' }]);
    expect(service.shouldTrigger(session, output(), '这步卡住了，不知道从哪下手', helpPrecheck)).toBe(true);
  });

  it('冷却：最近 2 条老师消息已带 peerMessage → 不触发；冷却期过后恢复', () => {
    const inCooldown = sessionWith([
      { role: 'assistant', content: '带插话的老师消息', peerMessage: '小启插话' },
      { role: 'user', content: '学生回应' },
      { role: 'assistant', content: '老师最新讲解' },
    ]);
    expect(service.shouldTrigger(inCooldown, output(), '我搞不懂这一步', helpPrecheck)).toBe(false);

    const cooled = sessionWith([
      { role: 'assistant', content: '带插话的老师消息', peerMessage: '小启插话' },
      { role: 'user', content: '学生回应' },
      { role: 'assistant', content: '老师讲解一' },
      { role: 'user', content: '学生回应' },
      { role: 'assistant', content: '老师讲解二' },
    ]);
    expect(service.shouldTrigger(cooled, output(), '我搞不懂这一步', helpPrecheck)).toBe(true);
  });

  it('model-control 越过冷却（教学模型显式要求）', () => {
    const inCooldown = sessionWith([
      { role: 'assistant', content: '带插话的老师消息', peerMessage: '小启插话' },
      { role: 'assistant', content: '老师最新讲解' },
    ]);
    expect(service.shouldTrigger(inCooldown, output({ control: { shouldTriggerPeer: true } }), '继续')).toBe(true);
  });
});

/**
 * 等作答态让路：老师本轮声明 control.awaitingLearnerResponse=true 时，
 * 自动触发一律让路（连 model-control 也压掉）——学生尚未作答，此时递出的
 * "类比/反例/边界追问"就是解题钥匙。
 */
describe('PeerTriggerService：等待作答态让路', () => {
  it('模型声明等作答 → 真求助也不触发', () => {
    const session = sessionWith([{ role: 'assistant', content: '上一轮老师讲解' }]);
    expect(
      service.shouldTrigger(
        session,
        output({ control: { shouldTriggerPeer: true, awaitingLearnerResponse: true } }),
        '我搞不懂这一步',
        helpPrecheck,
      ),
    ).toBe(false);
  });

  it('老师已给出反馈（不在等作答）时，真求助仍触发', () => {
    const session = sessionWith([{ role: 'assistant', content: '上一轮老师讲解' }]);
    expect(
      service.shouldTrigger(
        session,
        output({ control: { awaitingLearnerResponse: false } }),
        '这里我搞不懂',
        helpPrecheck,
      ),
    ).toBe(true);
  });

  it('等作答时 model-control 也被压掉', () => {
    const session = sessionWith([{ role: 'assistant', content: '上一轮老师讲解' }]);
    expect(
      service.shouldTrigger(
        session,
        output({ control: { shouldTriggerPeer: true, awaitingLearnerResponse: true } }),
        '继续',
      ),
    ).toBe(false);
  });

  it('没有等作答声明 → 不按回复文本猜（哪怕文本里写着「你自己从头写」）', () => {
    const session = sessionWith([{ role: 'assistant', content: '上一轮老师讲解' }]);
    expect(
      service.shouldTrigger(
        session,
        output({
          control: { shouldTriggerPeer: true },
          reply: '下一题我完全不给提示，你自己从头写。直接把你打算写的那几行发给我。',
        }),
        '继续',
      ),
    ).toBe(true);
  });
});

/**
 * 2026-11-01 追加（「不可观测 ≠ 低理解度」走查修复）：
 * 低理解度窗口原先用 `item.understanding || 0` 与裸 `<` 比较——**无读数（null）被当成 0**，
 * 于是「这轮模型看不到学生状态」反而成了「理解度很低，快插话」。锁住：null 不触发、
 * 真低读数仍触发。
 */
describe('PeerTriggerService · 低理解度窗口（不可观测不触发）', () => {
  const lowWindowSession = (understanding: unknown) => sessionWith([
    { role: 'assistant', content: '老师讲解一', analysis: { understanding } },
    { role: 'user', content: '学生回应一' },
    { role: 'assistant', content: '老师讲解二', analysis: { understanding } },
    { role: 'user', content: '学生回应二' },
  ]);

  it('无读数（null）连续两轮 → 不触发（旧实现按 0 计，会触发）', () => {
    const session = lowWindowSession(null);
    const out = output({ analysis: { understanding: null, cognitiveLevel: 'understand' } });
    expect(service.shouldTrigger(session, out, '接着说')).toBe(false);
  });

  it('真的有低读数 → 仍触发（特性未被削弱）', () => {
    const session = lowWindowSession(0.2);
    const out = output({ analysis: { understanding: 0.25, cognitiveLevel: 'understand' } });
    expect(service.shouldTrigger(session, out, '接着说')).toBe(true);
  });

  it('历史无读数但本轮有低读数 → 不触发（历史不可观测不参与均值）', () => {
    const session = lowWindowSession(null);
    const out = output({ analysis: { understanding: 0.1, cognitiveLevel: 'understand' } });
    expect(service.shouldTrigger(session, out, '接着说')).toBe(false);
  });
});

/**
 * 求助意图只由决策模型的前置判定裁决：关键词不参与；不带判定（未启用 / 超时 / 旧夹具）视为没有求助。
 */
describe('PeerTriggerService：求助意图只认判定', () => {
  const session = () => sessionWith([{ role: 'assistant', content: '上一轮老师讲解' }]);
  const outputWith = (understanding: number | null) =>
    output({ reply: '对，这一格按这个口径填。', analysis: { understanding, cognitiveLevel: 'understand' } });
  const precheckWith = (helpRequest: boolean): Parameters<PeerTriggerService['shouldTrigger']>[3] => ({
    studentNeed: 'continue', studentNeedConfidence: 0.9, helpRequest, helpConfidence: helpRequest ? 0.9 : 0.1,
  } as unknown as NonNullable<Parameters<PeerTriggerService['shouldTrigger']>[3]>);

  it('判定为求助：句子里没有关键词也触发', () => {
    expect(service.shouldTrigger(session(), outputWith(0.8), '这步卡住了，不知道从哪下手', precheckWith(true))).toBe(true);
  });

  it('判定不是求助：句子里有关键词也不触发', () => {
    expect(service.shouldTrigger(session(), outputWith(0.3), '这里我搞不懂，帮我讲讲', precheckWith(false))).toBe(false);
  });

  it('判定路径不再过理解度读数', () => {
    expect(service.shouldTrigger(session(), outputWith(0.9), '这个我不会', precheckWith(true))).toBe(true);
  });

  it('不带判定 / 旧判定没有求助字段 → 不触发（没有词面兜底）', () => {
    expect(service.shouldTrigger(session(), outputWith(0.8), '这里我搞不懂，帮我讲讲')).toBe(false);
    const legacy = { studentNeed: 'continue', studentNeedConfidence: 0.9 } as unknown as NonNullable<Parameters<PeerTriggerService['shouldTrigger']>[3]>;
    expect(service.shouldTrigger(session(), outputWith(0.8), '这里我搞不懂，帮我讲讲', legacy)).toBe(false);
    expect(service.shouldTrigger(session(), outputWith(0.8), '这步卡住了，不知道从哪下手', legacy)).toBe(false);
  });
});
