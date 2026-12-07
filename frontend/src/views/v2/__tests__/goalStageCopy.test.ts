// @vitest-environment node
/**
 * goal 入口条文案（2026-11-08 两修后口径）。
 *
 * 确认入口必须在场（2026-11-08 用户裁定）：模型 proposing 文本指引「你点确认」，入口条若只给
 * 「查看方案」，确认按钮被藏进面板，用户看不到确认入口、只好打字说「方案可行」——可他连方案
 * 全文都还没看过。打字裁决是对话流的次通道，入口条「查看并确认」→ 面板内确认按钮是主通道。
 * 静态前置自测退役后，入口条不再有「未答自测」动态提示。
 */
import { describe, expect, it } from 'vitest';
import { proposalEntryCopy } from '../goalStageCopy';

describe('proposalEntryCopy：确认入口恒定在场', () => {
  it('无提示句，按钮表达「看完即可确认」的动作闭环', () => {
    const copy = proposalEntryCopy();
    expect(copy.hint).toBe('');
    expect(copy.button).toBe('查看并确认');
  });
});