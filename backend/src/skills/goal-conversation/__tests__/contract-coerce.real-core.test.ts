/**
 * 真实 core 文件 + 真实严格校验器的端到端回归（2026-12-09 P0）。
 *
 * 用 12-07→12-09 生产日志里实际触发重试的三种形态作为夹具，断言：
 *   `coerceGoalContractParsed` → `validateSkillOutputFields` 之后不再判失败。
 *
 * 这是「声明与模型写法不一致」类问题的正反向保险：改 coerce 会红灯，改 core 声明也会红灯。
 */
import { loadCoreFile } from '../../../services/prompt-lab/core-file-loader';
import { validateSkillOutputFields, loadCoreFieldDeclarations } from '../../../services/skill-registry/skill-output-validator';
import { coerceGoalContractParsed } from '../contract-coerce';

const SKILL_AGENT_ID = 'skill:goal-conversation';

interface GoalContractPayload {
  reply?: string;
  state?: Record<string, unknown>;
  understanding?: Record<string, unknown>;
  nextAction?: string;
  quickReplies?: string[];
  clarification?: {
    core: { question: string; evidence: string[] };
    baseline: { known: string[]; unknown: string[]; misconceptions: string[]; evidence: string[] };
    stopping: { kind: string; scope: string; evidence: string; statement: string };
    constraints: { environment: string[] };
    assumptions: unknown[];
    blockingNeed: string;
    unknowns: Array<{
      id: string;
      question: string;
      planImpact: string;
      discriminates: string | string[];
    }>;
  };
  [key: string]: unknown;
}

function payloadWith(overrides: Partial<GoalContractPayload> = {}): GoalContractPayload {
  return {
    reply: '明白了，那你平时主要看日线还是分钟线？',
    state: { stage: 'understanding', confidence: 0.4 },
    understanding: {
      primary_block_type: 'capability',
      recurrence: 'recurring',
    },
    nextAction: 'ask',
    quickReplies: ['看日线为主', '看分钟线为主'],
    clarification: {
      core: { question: '你是想看懂量价背离，还是想解决追高被套？', evidence: ['总是追高被套'] },
      baseline: { known: ['能看懂均线'], unknown: [], misconceptions: [], evidence: ['做过两年短线复盘'] },
      stopping: { kind: 'decide', scope: 'class', evidence: 'self', statement: '能独立挑出 3 个假突破' },
      constraints: { environment: ['只能用手机'] },
      assumptions: [],
      blockingNeed: 'none',
      unknowns: [
        {
          id: 'u1',
          question: '你主要看日线还是分钟线？',
          planImpact: 'first-station',
          discriminates: ['日线按波段拆', '分钟线按日内拆'],
        },
      ],
    },
    ...overrides,
  };
}

describe('goal core 契约：真实严格校验器下的等价形态回归', () => {
  it('core 文件当前确实在严格路径上（否则本文件失去意义）', async () => {
    const fields = await loadCoreFieldDeclarations('goal-conversation');
    expect(fields).not.toBeNull();
    // 结构化声明存在 = 严格路径启用（resolveStrictSchemaActivation 的同一判据）
    expect(loadCoreFile('goal-conversation')!.core!.fields.some(
      (field) => (field.properties?.length ?? 0) > 0 || (field.enumValues?.length ?? 0) > 0
    )).toBe(true);
  });

  it('① discriminates 写成字符串：收敛后通过，不触发重试', async () => {
    const payload = payloadWith();
    payload.clarification!.unknowns[0].discriminates = '日线按波段拆；分钟线按日内拆';

    const before = await validateSkillOutputFields(SKILL_AGENT_ID, payload);
    expect(before?.valid).toBe(false);
    expect(before?.issues.some((issue) => issue.code === 'nested-type-mismatch')).toBe(true);

    const after = await validateSkillOutputFields(SKILL_AGENT_ID, coerceGoalContractParsed(payload));
    expect(after?.issues ?? []).toEqual([]);
    expect(after?.valid).toBe(true);
  });

  it('② needsMaterial 写成空对象：声明放宽后直接通过', async () => {
    const payload = payloadWith({
      understanding: {
        primary_block_type: 'capability',
        recurrence: 'recurring',
        needsMaterial: {},
      },
    });

    const result = await validateSkillOutputFields(SKILL_AGENT_ID, coerceGoalContractParsed(payload));
    expect(result?.issues ?? []).toEqual([]);
    expect(result?.valid).toBe(true);
  });

  it('③ quickReplies 整键省略：收敛为空数组后通过', async () => {
    const payload = payloadWith();
    delete payload.quickReplies;

    const before = await validateSkillOutputFields(SKILL_AGENT_ID, payload);
    expect(before?.valid).toBe(false);
    expect(before?.issues.some((issue) => issue.field === 'quickReplies' && issue.code === 'missing-required')).toBe(true);

    const after = await validateSkillOutputFields(SKILL_AGENT_ID, coerceGoalContractParsed(payload));
    expect(after?.issues ?? []).toEqual([]);
    expect(after?.valid).toBe(true);
  });

  it('三者同时出现（真实日志中的混合形态）也能一次通过', async () => {
    const payload = payloadWith({ understanding: { needsMaterial: {} } });
    payload.clarification!.unknowns[0].discriminates = '日线按波段拆';
    delete payload.quickReplies;

    const result = await validateSkillOutputFields(SKILL_AGENT_ID, coerceGoalContractParsed(payload));
    expect(result?.issues ?? []).toEqual([]);
    expect(result?.valid).toBe(true);
  });

  it('反例守卫：真实缺字段（无 reply；非 delta 模式下无 clarification）仍必须判失败', async () => {
    const noReply = payloadWith();
    delete noReply.reply;
    const isDelta = loadCoreFile('goal-conversation')?.core?.deltaOutput === true;
    const brokenCases = [noReply];
    if (!isDelta) {
      const noClarification = payloadWith();
      delete noClarification.clarification;
      brokenCases.push(noClarification);
    }

    for (const broken of brokenCases) {
      const result = await validateSkillOutputFields(SKILL_AGENT_ID, coerceGoalContractParsed(broken));
      expect(result?.valid).toBe(false);
    }
  });
});
