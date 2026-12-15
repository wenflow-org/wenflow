/**
 * 链路级回归（task-13 F1）：service 形状入参携带 topicScope 经 executeSkill →
 * runGoalConversationAgent → goalConversationAgentHandler → buildGoalPromptSpec 后，
 * 最终传给 callPrompt 的 user payload 必须带专题边界注记与 title/audience/exclude。
 *
 * 此前 `buildGoalConversationUserPayload` 已支持 topicScope，但 runGoalConversationAgent
 * 未声明/未透传该参数 → 整段是死代码，Goal 层「跳过泛化澄清、尊重 exclude」从未生效。
 * callPrompt 被 mock（用 spec.buildUserPayload 重建 payload，不真调 LLM）。
 */
jest.mock('../../../composers/prompt-composer', () => ({
  __esModule: true,
  callPrompt: jest.fn(async (spec: { buildUserPayload: (input: unknown) => string }, input: unknown) => ({
    success: true,
    output: {
      reply: 'ok',
      quickReplies: [],
      stage: 'understanding',
      confidence: 0.5,
      state: { stage: 'understanding', confidence: 0.5, understanding: {} },
      done: false,
    },
    runtimeEnvelope: { contract: { businessState: { defaultPhase: 'understanding', terminalPhases: [] } } },
    debug: { attempts: [], userPayload: spec.buildUserPayload(input) },
  })),
}));

import { executeSkill } from '../../../skills';
import { callPrompt } from '../../../composers/prompt-composer';
import { goalConversationAgentDefinition, buildGoalConversationUserPayload } from '../index';

const callPromptMock = callPrompt as jest.Mock;

const TOPIC_SCOPE = {
  id: 'pack-1',
  slug: 'account-sop',
  title: '客户问题处理专题',
  audience: '新入职运营',
  include: ['客户问题处理', '工单流转'],
  exclude: ['销售话术'],
};

const SERVICE_SHAPE_INPUT = {
  input: '我想系统学习客户问题处理流程',
  userId: 'user_probe',
  conversationHistory: [],
  previousUnderstanding: { surface_goal: '客户问题处理' },
  previousStage: 'understanding',
  previousState: { stage: 'understanding', confidence: 0.4, understanding: { surface_goal: '客户问题处理' } },
  maxFormatRetries: 2,
  confirmProposal: false,
  uploadedMaterials: [],
  topicScope: TOPIC_SCOPE,
};

type ParsedPayload = {
  topicScopeNote?: string;
  topicScope?: { title?: string; audience?: string; exclude?: string[]; include?: string[] };
};

function lastPayload(): ParsedPayload {
  const calls = callPromptMock.mock.calls;
  const [spec, input] = calls[calls.length - 1];
  const payload: string = spec.buildUserPayload(input);
  return JSON.parse(payload.substring(payload.indexOf('{'))) as ParsedPayload;
}

describe('goal 链路：topicScope 进入 prompt userPayload（task-13 F1）', () => {
  beforeEach(() => callPromptMock.mockClear());

  it('service 形状入参的 topicScope 穿透 executeSkill 全链，出现在最终 userPayload', async () => {
    await executeSkill(goalConversationAgentDefinition, SERVICE_SHAPE_INPUT).catch(() => undefined);
    expect(callPromptMock.mock.calls.length).toBeGreaterThan(0);
    const parsed = lastPayload();
    expect(parsed.topicScopeNote).toContain('专题预设');
    // 只投影 title/audience/exclude；include（运营范围说明）不得进提示词
    expect(parsed.topicScope).toEqual({
      title: '客户问题处理专题',
      audience: '新入职运营',
      exclude: ['销售话术'],
    });
  });

  it('无 topicScope 时 payload 不出现 topicScopeNote/topicScope（普通会话零影响）', async () => {
    const without: Record<string, unknown> = { ...SERVICE_SHAPE_INPUT };
    delete without.topicScope;
    await executeSkill(goalConversationAgentDefinition, without).catch(() => undefined);
    expect(callPromptMock.mock.calls.length).toBeGreaterThan(0);
    const parsed = lastPayload();
    expect(parsed.topicScopeNote).toBeUndefined();
    expect(parsed.topicScope).toBeUndefined();
  });

  it('buildGoalConversationUserPayload 直接入参同样包含边界（纯函数回归）', () => {
    const payload = buildGoalConversationUserPayload({ userInput: '我想学', topicScope: TOPIC_SCOPE });
    expect(payload).toContain('topicScopeNote');
    expect(payload).toContain('销售话术');
    expect(payload).not.toContain('"include"');
  });
});