/**
 * 课后总结槽位单责（2026-12-24 走查）：未答末问由平台写 openQuestion，槽位职责在 prompt 里与读侧一致。
 * 只做文件契约断言（不启动 LLM）；业务写入/迁移见 teaching-closure.ts 与 session-closure-gate.test.ts。
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

describe('teaching-wrapup prompt 槽位单责', () => {
  const yaml = readFileSync(resolve(__dirname, '../../../../../prompts/core/teaching-wrapup.yaml'), 'utf8');

  it('未答末问归平台 openQuestion（不再是 actionPlan 的待验证），且不重复进其它槽位', () => {
    expect(yaml).toContain('独立字段 `openQuestion`');
    expect(yaml).not.toContain('由平台在 `actionPlan` 里以「待验证」留痕');
    expect(yaml).toMatch(/openQuestion`[^\n]*不要重复编入 `actionPlan`、`improvements` 或 `knowledgeItems`/);
  });

  it('三个学员槽位职责写明：improvements=真实失误/待补边界，actionPlan=离堂可做的微动作，keyTakeaways=已掌握收获', () => {
    expect(yaml).toContain('`evaluationHighlights.improvements` 只写本课已发生、指得出证据的真实失误或待补边界');
    expect(yaml).toContain('`actionPlan` 只写离堂可独立执行的 1–3 个微动作');
    expect(yaml).toContain('`keyTakeaways` 只写本节已掌握的收获');
  });
});