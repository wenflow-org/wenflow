/**
 * 课堂底部反馈条（收束确认 / 结算门禁 / 缺口反馈）与输入区的间距护栏（2027-01-02）：
 * 用户「出现了元素重叠，反馈和对话叠起来了」——三条反馈原先 margin-bottom 0，
 * 条底边与 .composer 的 border-top 叠在同一条像素线上，看起来像压在输入框上。
 * 这里锁死底部至少留 8px 间隙；移动端窄屏同样保留。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(resolve(here, rel), 'utf8').replace(/\r\n/g, '\n');

describe('课堂反馈条与输入区不叠线', () => {
  it('ReadyBanner：底部留 8px（不再 margin-bottom 0 贴住输入区 border-top）', () => {
    const src = read('../learning/ReadyBanner.vue');
    expect(src).toContain('margin: 8px 16px 8px;');
    expect(src).toContain('@media (max-width: 900px) { .ready { margin: 8px 14px 8px; } }');
    expect(src).not.toContain('margin: 8px 16px 0;');
  });

  it('结算门禁 .gate：桌面与窄屏都保留底部 8px', () => {
    const desktop = read('../learning/styles/V2LearningPage.part-04.css');
    const mobile = read('../learning/styles/V2LearningPage.part-06.css');
    expect(desktop).toMatch(/\.learn \.gate \{[\s\S]*?margin: 8px 14px 8px;/);
    expect(mobile).toContain('.learn .gate { margin: 8px 10px 8px; flex-wrap: wrap; }');
  });

  it('收束确认卡 .closure：底部留 8px', () => {
    const src = read('../learning/ClosureCard.vue');
    expect(src).toContain('margin: 8px 14px 8px;');
    expect(src).not.toContain('margin: 8px 14px 0;');
  });
});
