/**
 * 学习业务组 · 点击走查（2026-12-12）。
 *
 * 1) 学习状态「发邀请」走的是邀请支线，发送成功的结果条却写「提醒已发送」；
 * 2) 目标对话「生成/重建路径」是 1–2 分钟的同步请求，进度只在已收起的 ⋯ 菜单里；
 * 3) 复习积压「重新观察」约 10–30 秒，行内同样没有进行中标记。
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8');

describe('学习状态：邀请与提醒的结果条分开表述', () => {
  const src = read('src/views/admin-redesign/LearnerCenter.vue');
  it('结果条按 kind 区分邀请/提醒', () => {
    expect(src).toMatch(/sentTo\.kind === 'invite' \? '邀请已发送' : '提醒已发送'/);
    expect(src).toMatch(/sentTo\.value = \{ id: r\.id, name: r\.name, kind \}/);
  });
});

describe('目标对话：生成路径有行内进度', () => {
  const src = read('src/views/admin-redesign/GoalConversations.vue');
  it('状态列常驻「生成路径中…」徽章，生成中不并列「未生成路径」', () => {
    expect(src).toMatch(/v-if="r\.regenerating"[\s\S]{0,220}生成路径中…/);
    expect(src).toMatch(/v-if="isPathMissingRow\(r\) && !r\.regenerating"/);
  });
});

describe('复习积压：重新观察有行内进度', () => {
  const src = read('src/views/admin-redesign/MemoryReviewOverview.vue');
  it('操作列常驻「观察中…」标记', () => {
    expect(src).toMatch(/v-if="recomputingId === row\.userId"[\s\S]{0,120}观察中…/);
  });
});
