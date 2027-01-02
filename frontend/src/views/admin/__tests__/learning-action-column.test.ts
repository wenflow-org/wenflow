/**
 * 学习业务五页「操作」列口径护栏（2027-01-02）：
 * 平台规范 ADMIN_VISUAL_LAYER_SPEC §4.2：操作列表头统一 `th.mk-th--right.mk-c-act`（基准 140px），
 * 单元格用 `.mk-actions` 右对齐。2026-12-21 R11 只把目标对话/学习路径两页改成左对齐，
 * 另外三页（教学会话/学习状态/复习积压）没动，导致同一组里两页左、三页右。
 * 这里锁死五页同口径，避免再出现只改一两页的特例。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(resolve(here, rel), 'utf8').replace(/\r\n/g, '\n');

const PAGES = [
  ['目标对话', '../GoalConversations.vue'],
  ['学习路径', '../OpsContent.vue'],
  ['教学会话', '../TeachingSessions.vue'],
  ['学习状态', '../LearnerCenter.vue'],
  ['复习积压', '../MemoryReviewOverview.vue'],
] as const;

describe('学习业务五页「操作」列统一口径', () => {
  it.each(PAGES)('%s：操作列表头走 th.mk-th--right.mk-c-act，单元格用 .mk-actions', (_label, rel) => {
    const src = read(rel);
    expect(src).toContain('<th scope="col" class="mk-th--right mk-c-act">操作</th>');
    expect(src).toContain('<div class="mk-actions">');
  });

  it.each(PAGES)('%s：不再有页面私写的操作列左对齐 / 私有列宽特例', (_label, rel) => {
    const src = read(rel);
    // 页面级覆盖：th.*-c-act 左对齐、.mk-actions 改成 flex-start
    expect(src).not.toMatch(/th\.[a-z-]*c-act\s*\{[^}]*text-align:\s*left/);
    expect(src).not.toMatch(/\.mk-actions\s*\{[^}]*justify-content:\s*(flex-start|center)/);
    // 私有操作列类（oc-c-act 124px 特例）不再出现
    expect(src).not.toMatch(/\b(?:oc|gc|ts|lc|mr)-c-act\b/);
  });
});
