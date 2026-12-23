/** R15：teaching-opening 的 figure 走教学图同一套白名单/字段上限归一化；estimatedMinutes 进载荷。 */
const mockCallPrompt = jest.fn();

jest.mock('../../composers/prompt-composer', () => ({ callPrompt: mockCallPrompt }));

import { auxSkillHandlers } from '../v4-aux-skills';

interface CapturedSpec {
  buildUserPayload(): unknown;
  normalizeOutput(parsed: unknown, input: unknown): { figure?: { kind: string; spec?: Record<string, unknown> } };
}

async function capturedSpec(input: Record<string, unknown> = {}): Promise<CapturedSpec> {
  mockCallPrompt.mockResolvedValue({
    success: true,
    output: { message: '开场', question: '', quickReplies: [], mode: 'example-first' },
    runtimeEnvelope: { stub: true },
    debug: { attempts: [{ attempt: 1, status: 'success' }] },
  });
  await auxSkillHandlers['teaching-opening']({ subject: 's', topic: 't', openingMode: 'example-first', ...input });
  return mockCallPrompt.mock.calls[0][0] as unknown as CapturedSpec;
}

describe('R15 teaching-opening figure / estimatedMinutes 契约', () => {
  beforeEach(() => jest.clearAllMocks());

  it('合法 state-strip figure 通过归一化保留，并受字段上限约束', async () => {
    const spec = await capturedSpec({ estimatedMinutes: 25 });
    const out = spec.normalizeOutput({
      message: 'm',
      quickReplies: [],
      figure: { kind: 'state-strip', spec: { title: '三段材料速览', frames: [{ label: '片段A', items: ['乙：哦，好吃吗？'] }, { label: '片段B', items: ['乙：我最近在减肥。'] }] } },
    }, { openingMode: 'example-first' });
    expect(out.figure?.kind).toBe('state-strip');
    expect(JSON.stringify(out.figure?.spec)).toContain('片段A');
  });

  it('退役/非法图型被丢弃，不影响开场 message 返回', async () => {
    const spec = await capturedSpec();
    const out = spec.normalizeOutput({ message: 'm', quickReplies: [], figure: { kind: 'compare', spec: { left: {}, right: {} } } }, { openingMode: 'example-first' });
    expect(out.figure).toBeUndefined();
    expect(out).toMatchObject({ message: 'm' });
  });

  it('buildUserPayload 把真实 estimatedMinutes 传给模型（无值不造）', async () => {
    const withMins = await capturedSpec({ estimatedMinutes: 25 });
    expect(withMins.buildUserPayload()).toMatchObject({ estimatedMinutes: 25 });
    mockCallPrompt.mockClear();
    const without = await capturedSpec();
    expect(without.buildUserPayload()).not.toHaveProperty('estimatedMinutes');
  });
});
