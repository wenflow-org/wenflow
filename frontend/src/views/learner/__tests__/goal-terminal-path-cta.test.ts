/**
 * GOAL-01（2026-12-19 审计）：重进已完成目标会话时，方案入口/确认按钮/结果面板都已收起，
 * 旧 AI 气泡仍在说「点旁边查看并确认」且页面没有「查看我的路径」CTA。
 * 修复：终态且路径已创建时在坞内给常驻「查看我的路径」入口，并在最后一条 AI 历史回复下
 * 补状态注说明确认入口已收起。
 */
import { describe, expect, it } from 'vitest';
import { goalConversationBundle } from '../../../test-utils/goalConversationBundle';
import { useGoalMessageEditing } from '../../../composables/learning/goal-conversation/useGoalMessageEditing';

const source = goalConversationBundle.source;
const styles = goalConversationBundle.styles;

describe('GOAL-01：已完成会话的路径 CTA 与历史回复注', () => {
  it('模板可解析，且 CTA 在坞内、输入区之前（不在消息滚动区）', () => {
    expect(goalConversationBundle.parseErrors).toEqual([]);
    const dockAt = source.indexOf('class="chat__dock"');
    const ctaAt = source.indexOf('class="path-ready"');
    const composerAt = source.indexOf('class="composer"', dockAt);
    expect(dockAt).toBeGreaterThan(-1);
    expect(ctaAt, '缺少终态路径 CTA 条').toBeGreaterThan(dockAt);
    expect(ctaAt).toBeLessThan(composerAt);
    const scrollAt = source.indexOf('class="chat__scroll"');
    expect(ctaAt, 'CTA 不能塞回会滚走的消息区').toBeGreaterThan(scrollAt);
  });

  it('CTA 只在终态且路径已创建、浮层未打开时出现，按钮走既有 goPaths', () => {
    expect(source).toContain('v-if="terminalLocked && live.learningPath && !showProposal" class="path-ready"');
    expect(source).toContain('<strong class="path-ready__title">学习路径已创建</strong>');
    expect(source).toContain('class="btn-primary path-ready__btn" @click="goPaths">查看我的路径</button>');
    // 仍以 terminalLocked（completed/isCompleted + learningPath）为门，不误伤无路径/进行中会话
    expect(source).toContain("const terminalLocked = computed(() => (live.stage === 'completed' || live.isCompleted) && !!live.learningPath)");
  });

  it('最后一条 AI 历史回复带状态注，不再只指一个不存在的「查看并确认」按钮', () => {
    expect(source).toContain('v-if="terminalLocked && km.key === lastAiMessageKey" class="msg__terminal-note"');
    expect(source).toContain('这是确认前的历史回复；确认入口已收起，路径已创建，可查看我的路径继续学习。');
    expect(source).toContain('lastAiMessageKey: editing.lastAiMessageKey');
  });

  it('CTA 样式与输入列同宽（760/900/960/1040）并落在 part-04（不涨 part-03 冻结行数）', () => {
    expect(styles).toContain('.goal .path-ready {');
    expect(styles).toMatch(/\.goal \.path-ready \{[^}]*max-width: 760px;/);
    expect(styles).toContain('@media (min-width: 1800px) { .goal .path-ready { max-width: 900px; } }');
    expect(styles).toContain('@media (min-width: 2200px) { .goal .path-ready { max-width: 960px; } }');
    expect(styles).toContain('@media (min-width: 2800px) { .goal .path-ready { max-width: 1040px; } }');
    expect(styles).toContain('.goal .msg__terminal-note {');
  });

  it('lastAiMessageKey 指向消息列表里最后一条 AI 消息（历史注不会挂到用户气泡/中间轮次）', () => {
    const live = {
      sending: false, isCompleted: true, stage: 'completed', stopped: false,
      messages: [
        { role: 'user', content: '目标', time: 't1', id: 'u1' },
        { role: 'ai', content: '确认没问题就点旁边的「查看并确认」', time: 't2', id: 'a1' },
        { role: 'user', content: '确认并生成路径', time: 't3', id: 'u2' }
      ]
    } as never;
    const editing = useGoalMessageEditing(live);
    expect(editing.lastAiMessageKey.value).toBe('a1');
    const target = editing.keyedMessages.value.find((k) => k.key === editing.lastAiMessageKey.value);
    expect(target?.msg.role).toBe('ai');
    expect(editing.lastAiMessageKey.value).not.toBe('u2');
  });

  it('没有 AI 消息时 lastAiMessageKey 为空，不渲染历史注', () => {
    const live = { sending: false, isCompleted: false, stage: '', stopped: false, messages: [] } as never;
    expect(useGoalMessageEditing(live).lastAiMessageKey.value).toBe('');
  });

  it('GL-02：确认动作历史行不再当作用户气泡，而是系统动作注记，且不可编辑', () => {
    const live = {
      sending: false, isCompleted: false, stage: 'proposing', stopped: false,
      messages: [
        { role: 'user', content: '我想学概率论', time: 't1', id: 'u1' },
        { role: 'ai', content: '方向对的话点查看并确认', time: 't2', id: 'a1' },
        { role: 'user', content: '确认并生成路径', time: 't3', id: 'u2' }
      ]
    } as never;
    const editing = useGoalMessageEditing(live);
    const confirmRow = editing.keyedMessages.value.find((k) => k.key === 'u2');
    expect(confirmRow?.action).toBe(true);
    expect(confirmRow?.actionText).toBe('已确认方案 · 生成学习路径');
    const realUser = editing.keyedMessages.value.find((k) => k.key === 'u1');
    expect(realUser?.action).toBe(false);
    expect(editing.canEditMessage(confirmRow!.msg)).toBe(false);
  });
});
