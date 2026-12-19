// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { graphLabelFontSize, parseFsScale } from '../graphTypography';

describe('graphTypography（HIGHRES-C-02 图谱标签字号）', () => {
  it('解析全站字号阶梯：12 / 12.5 / 13 / 14 / 17 与 --mk-fs-scale 逐档一致', () => {
    expect(graphLabelFontSize('1')).toBe(12);
    expect(graphLabelFontSize('calc(12.5 / 12)')).toBe(12.5);
    expect(graphLabelFontSize('calc(13 / 12)')).toBe(13);
    expect(graphLabelFontSize('calc(14 / 12)')).toBe(14);
    expect(graphLabelFontSize('calc(17 / 12)')).toBe(17);
  });
  it('异常/缺失回退到 12px，不产生 NaN', () => {
    expect(parseFsScale('')).toBe(1);
    expect(parseFsScale(undefined)).toBe(1);
    expect(parseFsScale('calc(0 / 12)')).toBe(1);
    expect(graphLabelFontSize(null)).toBe(12);
  });
});
