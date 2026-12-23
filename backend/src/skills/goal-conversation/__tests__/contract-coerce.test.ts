/**
 * 契约前置收敛（coerceParsedForContract）单测。
 *
 * 回归背景（2026-12-09 P0 归因）：严格 schema 生效后，两类「等价写法」被判定为
 * validation_failed 并整轮重试，占失败尝试 74%：
 *  - `clarification.unknowns[].discriminates` 写成字符串（声明 string[]）；
 *  - `quickReplies` 整键省略（规则要求「留空」，不是「必须出键」）。
 */
import { coerceGoalContractParsed } from '../contract-coerce';
import { normalizeGoalConversationModelPayload } from '../goal-conversation.parser';

type UnknownNode = {
  id?: string;
  question?: string;
  planImpact?: string;
  discriminates?: unknown;
  extra?: unknown;
  [key: string]: unknown;
};

type ClarificationLike = {
  core: { question?: unknown; evidence?: unknown; [key: string]: unknown };
  baseline: {
    known?: unknown;
    unknown?: unknown;
    misconceptions?: unknown;
    evidence?: unknown;
    [key: string]: unknown;
  };
  stopping: Record<string, unknown>;
  assumptions: unknown;
  blockingNeed?: string;
  unknowns: UnknownNode[];
  [key: string]: unknown;
};

type PayloadState = {
  stage: string;
  confidence: number;
  done?: boolean;
  clarification?: ClarificationLike;
  understanding?: Record<string, unknown>;
  nextAction?: string;
  quickReplies?: unknown;
  motivation_signal?: unknown;
  mi_frames?: unknown;
  [key: string]: unknown;
};

type ContractPayload = {
  reply: string;
  state: PayloadState;
  understanding: Record<string, unknown>;
  nextAction: string;
  quickReplies?: unknown;
  clarification: ClarificationLike;
  goalConversation?: { clarification?: ClarificationLike; [key: string]: unknown };
  confidence?: number;
  done?: boolean;
  motivation_signal?: unknown;
  [key: string]: unknown;
};

function basePayload(overrides: Partial<ContractPayload> = {}): ContractPayload {
  return {
    reply: '好的',
    state: { stage: 'understanding', confidence: 0.4 },
    understanding: {},
    nextAction: 'ask',
    quickReplies: [],
    clarification: {
      core: { question: 'q', evidence: ['e'] },
      baseline: { known: ['k'], unknown: [], misconceptions: [], evidence: ['e'] },
      stopping: { kind: 'do', scope: 'class', evidence: 'self', statement: 's' },
      assumptions: [],
      blockingNeed: 'none',
      // 空数组默认推成 never[]，而本套件正是要写入「字符串而非 string[]」的违规形状
      unknowns: [] as UnknownNode[],
    },
    ...overrides,
  };
}

describe('coerceGoalContractParsed：discriminates 字符串 → 单元素数组', () => {
  it('字符串收敛为数组（含去空白）', () => {
    const payload = basePayload();
    payload.clarification.unknowns = [
      {
        id: 'u1',
        question: 'q',
        planImpact: 'first-station',
        discriminates: ' 不同答案分别把路径带到第一站  ',
      },
    ];
    const coerced = coerceGoalContractParsed(payload);
    expect(coerced.clarification.unknowns[0].discriminates).toEqual(['不同答案分别把路径带到第一站']);
  });

  it('空串收敛为空数组，数组原样保留', () => {
    const payload = basePayload();
    payload.clarification.unknowns = [
      { id: 'u1', question: 'q', planImpact: 'first-station', discriminates: '' },
      { id: 'u2', question: 'q2', planImpact: 'stopping', discriminates: ['a', 'b'] },
    ];
    const coerced = coerceGoalContractParsed(payload);
    expect(coerced.clarification.unknowns[0].discriminates).toEqual([]);
    expect(coerced.clarification.unknowns[1].discriminates).toEqual(['a', 'b']);
  });

  it('state / goalConversation 里的 clarification 同样收敛', () => {
    const payload = {
      reply: 'x',
      state: { stage: 'understanding', confidence: 0.3, clarification: {
        unknowns: [{ id: 'u', question: 'q', planImpact: 'first-station', discriminates: '单条' }],
      } },
      goalConversation: { clarification: {
        unknowns: [{ id: 'u', question: 'q', planImpact: 'first-station', discriminates: '单条' }],
      } },
    } as unknown as ContractPayload;
    const coerced = coerceGoalContractParsed(payload);
    expect(coerced.state.clarification.unknowns[0].discriminates).toEqual(['单条']);
    expect(coerced.goalConversation.clarification.unknowns[0].discriminates).toEqual(['单条']);
  });

  it('clarification 的其它 string[] 字段同样容错（assumptions / evidence / baseline.*）', () => {
    const payload = basePayload();
    payload.clarification.assumptions = '按每次 25 分钟';
    payload.clarification.core.evidence = '用户原话';
    payload.clarification.baseline = {
      known: '已知项', unknown: '未知项', misconceptions: '误解', evidence: '证据',
    };
    const coerced = coerceGoalContractParsed(payload);
    expect(coerced.clarification.assumptions).toEqual(['按每次 25 分钟']);
    expect(coerced.clarification.core.evidence).toEqual(['用户原话']);
    expect(coerced.clarification.baseline).toEqual({
      known: ['已知项'], unknown: ['未知项'], misconceptions: ['误解'], evidence: ['证据'],
    });
  });
});

describe('coerceGoalContractParsed：quickReplies 缺省/字符串', () => {
  it('整键省略 → 空数组；null → 空数组', () => {
    const payload = basePayload();
    delete payload.quickReplies;
    expect(coerceGoalContractParsed(payload).quickReplies).toEqual([]);
    expect(coerceGoalContractParsed({ ...basePayload(), quickReplies: null }).quickReplies).toEqual([]);
  });

  it('单个字符串 → 单元素字符串数组（core 声明是 string[]）', () => {
    expect(coerceGoalContractParsed({ ...basePayload(), quickReplies: '换一个方向' }).quickReplies)
      .toEqual(['换一个方向']);
  });

  it('{ text } 对象形态 → 收敛为字符串数组，空 text 丢弃', () => {
    const quickReplies = [{ text: '换一个方向', icon: 'x' }, { text: '  ' }, '再来一版'];
    expect(coerceGoalContractParsed({ ...basePayload(), quickReplies }).quickReplies)
      .toEqual(['换一个方向', '再来一版']);
  });

  it('已是字符串数组时保持内容不变', () => {
    const quickReplies = ['看日线为主', '看分钟线为主'];
    expect(coerceGoalContractParsed({ ...basePayload(), quickReplies }).quickReplies).toEqual(quickReplies);
  });
});

describe('coerceGoalContractParsed：平台专有键清理（done / confidence）', () => {
  it('state.done 与 state.confidence 被删除，stage 保留', () => {
    const coerced = coerceGoalContractParsed({
      ...basePayload(),
      state: { stage: 'understanding', confidence: 0.4, done: false },
    });
    expect('done' in coerced.state).toBe(false);
    // confidence 自 v22 起由平台按 stage 档位派生，模型回写不再采用
    expect('confidence' in coerced.state).toBe(false);
    expect(coerced.state.stage).toBe('understanding');
  });

  it('顶层 done / confidence 同样清掉（解析归一有 ...topLevel 展开）', () => {
    const coerced = coerceGoalContractParsed({
      ...basePayload(),
      confidence: 0.9,
      done: true,
    });
    expect('confidence' in coerced).toBe(false);
    expect('done' in coerced).toBe(false);
  });

  it('同层透传键（motivation_signal / mi_frames）必须保留：它们有真实消费者', () => {
    const coerced = coerceGoalContractParsed({
      ...basePayload(),
      state: {
        stage: 'understanding',
        confidence: 0.4,
        done: false,
        motivation_signal: { autonomy: 'high' },
        mi_frames: { change_talk: ['我可以先试一周'] },
      },
    });
    expect(coerced.state.motivation_signal).toEqual({ autonomy: 'high' });
    expect(coerced.state.mi_frames).toEqual({ change_talk: ['我可以先试一周'] });
  });

  it('清理后进入解析归一：normalizeGoalConversationModelPayload 不再带 done / confidence', () => {
    // 清理点要覆盖到 collectedData 的入口——解析归一有 `...state` / `...topLevel` 展开
    const payload = { ...basePayload(), confidence: 0.8, state: { stage: 'understanding', confidence: 0.4, done: true } };
    const normalized = normalizeGoalConversationModelPayload(coerceGoalContractParsed(payload));
    expect('done' in normalized).toBe(false);
    expect('confidence' in normalized).toBe(false);
    expect(normalized.stage).toBe('understanding');
  });

  it('不修改入参：原对象里的 done / confidence 仍在', () => {
    const payload = { ...basePayload(), state: { stage: 'understanding', confidence: 0.4, done: false } };
    coerceGoalContractParsed(payload);
    expect(payload.state.done).toBe(false);
    expect(payload.state.confidence).toBe(0.4);
  });
});

describe('coerceGoalContractParsed：包装层上提', () => {
  it('clarification / understanding / nextAction / quickReplies 只写在 state 里 → 上提到顶层', () => {
    const payload = {
      reply: 'x',
      state: {
        stage: 'understanding',
        confidence: 0.3,
        clarification: {
          core: { question: 'q', evidence: ['e'] },
          baseline: { known: [], unknown: [], misconceptions: [], evidence: ['e'] },
          stopping: { kind: 'do', scope: 'class', evidence: 'self', statement: 's' },
          assumptions: [],
          blockingNeed: 'none',
          unknowns: [],
        },
        understanding: { surface_goal: '想学 K 线' },
        nextAction: 'ask',
        quickReplies: ['看日线', '看分钟线'],
      },
    } as unknown as ContractPayload;
    const coerced = coerceGoalContractParsed(payload);
    expect(coerced.clarification.core.question).toBe('q');
    expect(coerced.understanding.surface_goal).toBe('想学 K 线');
    expect(coerced.nextAction).toBe('ask');
    expect(coerced.quickReplies).toEqual(['看日线', '看分钟线']);
    // 原包装层不动
    expect(coerced.state.clarification.core.question).toBe('q');
  });

  it('顶层已有值时不被包装层覆盖（优先级 topLevel 优先）', () => {
    const payload = basePayload({
      state: { stage: 'understanding', confidence: 0.3, nextAction: 'close' },
    });
    expect(coerceGoalContractParsed(payload).nextAction).toBe('ask');
  });
});

describe('coerceGoalContractParsed：无副作用与透传', () => {
  it('不修改入参对象', () => {
    const payload = basePayload();
    payload.clarification.unknowns = [
      { id: 'u', question: 'q', planImpact: 'first-station', discriminates: '单条' },
    ];
    const snapshot = JSON.stringify(payload);
    coerceGoalContractParsed(payload);
    expect(JSON.stringify(payload)).toBe(snapshot);
  });

  it('非对象输入原样返回（防御）', () => {
    expect(coerceGoalContractParsed(null)).toBeNull();
    expect(coerceGoalContractParsed('text')).toBe('text');
  });

  it('表外键与未涉及字段原样透传（不删时间维度/动机信号等透传键）', () => {
    const payload = basePayload({
      understanding: {
        time_dimensions: { sessionsLengthMin: 45, sessionsLengthSource: 'explicit' },
        needsMaterial: {},
      },
      motivation_signal: { autonomy: 'high' },
    });
    payload.clarification.unknowns = [
      { id: 'u', question: 'q', planImpact: 'first-station', discriminates: '单条', extra: 1 },
    ];
    const coerced = coerceGoalContractParsed(payload);
    expect(coerced.understanding.time_dimensions).toEqual({
      sessionsLengthMin: 45, sessionsLengthSource: 'explicit',
    });
    expect(coerced.understanding.needsMaterial).toEqual({});
    expect(coerced.motivation_signal).toEqual({ autonomy: 'high' });
    expect(coerced.clarification.unknowns[0].extra).toBe(1);
  });
});
