/**
 * 2026-12-16 按钮级走查 P3（公告条 + 目标规划页顶栏重叠）回归锁：
 * ≤1100 / ≥1101 两套锁高会话态都把 .goal 变成独立滚动容器，V2Nav 的 sticky top
 * 不能再取 --wf-anb-h（会被页内滚动容器再叠一次，1920 时 nav y=84–144；1024 时 y=82–143）。
 * 两处媒体档都必须将页内顶栏贴容器 top:0。
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const RULE = '.goal.goal:not(.goal--entry) > .v2nav-bar { top: 0; }';

function readCss(name: string): string {
  return readFileSync(fileURLToPath(new URL(`../goal-conversation/styles/${name}`, import.meta.url)), 'utf8');
}

describe('目标规划页公告条在场时的顶栏偏移', () => {
  it('≥1101 与 ≤1100 两套锁高滚动容器都覆盖 sticky top 为 0', () => {
    expect(readCss('goal-conversation.part-02.css')).toContain(RULE);
    expect(readCss('goal-conversation.part-03.css')).toContain(RULE);
  });
});
