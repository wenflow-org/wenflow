/**
 * 下拉弹层贴边（2026-12-12 学习状态走查）。
 *
 * 实测缺陷：学习者详情「证据」页右下角的「全部概念」下拉，弹层按触发器左对齐后
 * 右边界到 1575（视口 1440），选项文字被视口裁掉；同样会发生在表单最右列、
 * 抽屉内选择器等所有贴右边缘的触发器上。
 * 修法：placeMenu 按弹层实际宽度把 left 夹回视口内，并给弹层一个局部坐标系的 max-width。
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const src = readFileSync(resolve(process.cwd(), 'src/components/mk/useListbox.ts'), 'utf8');
const zoomSrc = readFileSync(resolve(process.cwd(), 'src/utils/zoom.ts'), 'utf8');

describe('listbox 弹层贴边夹取', () => {
  it('按可见视口宽度计算，left 不超过 right - menuW - 8', () => {
    expect(src).toContain('visualViewportWidth');
    expect(src).toMatch(/const left = viewportW \? Math\.max\(8, Math\.min\(rawLeft, viewportW \/ scale - menuW - 8\)\)/);
  });

  it('弹层宽度上限按局部坐标系收窄（长概念名也不会撑出视口）', () => {
    expect(src).toMatch(/maxWidth: viewportW \?/);
    expect(src).toContain('viewportW / scale - 16');
  });

  it('视口宽度优先 visualViewport（双指缩放/移动端键盘同口径）', () => {
    expect(zoomSrc).toMatch(/export function visualViewportWidth\(\)[\s\S]*?window\.visualViewport\?\.width \?\? window\.innerWidth/);
  });
});
