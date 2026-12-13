/**
 * PC 目标规划布局回归（2026-12-11）。
 *
 * 走查实测：
 *  - 入口态输入卡 135px 高，占位文字在上沿、回形针/发送在下沿，三者不在一条中线；
 *  - 方案确认弹窗 620px 居中在视口，输入框 760px 居中在右侧聊天列，左右各差 154px。
 *
 * 两处都只在 ≥1101 生效；移动端保持原有「多行输入 + 底部动作区」。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const page = readFileSync(resolve(here, '../V2GoalConversation.vue'), 'utf8');

describe('PC 目标规划：输入卡与确认面板对齐', () => {
  it('入口输入卡在桌面档改成单行，文字/附件/发送垂直居中', () => {
    expect(page).toMatch(/@media \(min-width: 1101px\) \{[\s\S]*?\.entry \.composer--entry \.composer__box \{[\s\S]*?flex-wrap: nowrap;[\s\S]*?align-items: center;[\s\S]*?min-height: 68px;/);
    expect(page).toMatch(/\.entry \.composer--entry \.composer__textarea \{[\s\S]*?order: 1;[\s\S]*?min-height: 44px;/);
  });

  it('确认面板与输入框同宽，仍保持视口居中（不再右移贴聊天列）', () => {
    expect(page).toMatch(/\.overlay \.proposal\.proposal--confirm \{[\s\S]*?--gc-proposal-w: 760px;[\s\S]*?width: min\(var\(--gc-proposal-w\), calc\(100vw - 48px\)\);/);
    expect(page).not.toMatch(/\.overlay \.proposal\.proposal--confirm \{[^}]*left: 154px/);
    expect(page).toMatch(/@media \(min-width: 1800px\) \{[\s\S]*?--gc-proposal-w: 900px/);
    expect(page).toMatch(/@media \(min-width: 2200px\) \{[\s\S]*?--gc-proposal-w: 960px/);
    expect(page).toMatch(/@media \(min-width: 2800px\) \{[\s\S]*?--gc-proposal-w: 1040px/);
  });

  it('「学习方案 · 待确认」条与输入框同宽，不再用左右 16px 吃满父列', () => {
    expect(page).toMatch(/\.proposal-invite \{[\s\S]*?width: 100%;[\s\S]*?max-width: 760px;[\s\S]*?margin: 0 auto;/);
    expect(page).toMatch(/@media \(min-width: 2800px\) \{ \.proposal-invite \{ max-width: 1040px; \} \}/);
  });

  it('面板根节点带 proposal--confirm 标记', () => {
    expect(page).toMatch(/<GoalProposalPanel[\s\S]*?class="proposal--confirm"/);
  });
});
