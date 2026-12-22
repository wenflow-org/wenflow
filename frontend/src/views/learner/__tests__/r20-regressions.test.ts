/**
 * R20 回归护栏：反馈页回看使用 MarkdownRenderer（不是课堂气泡的 sanitize 入口），
 * 以及教学图放大层关闭按钮与公告横幅的叠放问题。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const srcRoot = resolve(__dirname, '../../..');
const read = (rel: string) => readFileSync(resolve(srcRoot, rel), 'utf8');

describe('R20 反馈页回看与板书放大层', () => {
  it('MarkdownRenderer 也走中文标点加粗边界归一（第2课第5轮回看不再露 **）', () => {
    const md = read('components/MarkdownRenderer.vue');
    expect(md).toContain("import { normalizeCjkBoldBoundary } from '@/utils/sanitize'");
    expect(md).toContain('normalizeCjkBoldBoundary(normalizePipeTables');
  });

  it('教学图放大层遮罩更实，关闭键落在公告横幅下缘以下', () => {
    const fig = read('components/TeachingFigure.vue');
    expect(fig).toContain('rgba(15, 23, 42, 0.94)');
    expect(fig).toContain('top: calc(16px + var(--wf-anb-h, 0px));');
    expect(read('components/AnnouncementBanner.vue')).toContain('body:has(.figure-zoom) .anb');
  });
})
