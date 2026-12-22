// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { wrapGraphLabel } from '../graphLabel';

describe('知识图谱标签折行', () => {
  it('两行按中文字数折，不在第一行加省略号', () => {
    expect(wrapGraphLabel('核对源表列名口径', 6)).toBe('核对源表列名\n口径');
  });

  it('英文标识符不拆断', () => {
    expect(wrapGraphLabel('读取Excel表对象', 6)).toBe('读取Excel\n表对象');
  });

  it('超过两行才在第二行末尾省略', () => {
    const out = wrapGraphLabel('流水线固定输入输出后的可重复执行与对数', 6);
    const lines = out.split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[0].endsWith('…')).toBe(false);
    expect(lines[1].endsWith('…')).toBe(true);
  });

  it('短标签保持一行', () => {
    expect(wrapGraphLabel('表头口径', 6)).toBe('表头口径');
  });

  it('窄画布四行（2026-12-03 多分辨率走查 P2-9）：18–20 字概念名整条读完，句尾关键词不再被截掉', () => {
    const a = wrapGraphLabel('用however与remains unclear判缺口语步', 6, 4);
    const b = wrapGraphLabel('区分we find that结果句与suggest结论句', 6, 4);
    for (const out of [a, b]) {
      expect(out.split('\n').length).toBeLessThanOrEqual(4);
      expect(out.endsWith('…')).toBe(false);
    }
    expect(a.replace(/\n/g, '')).toBe('用however与remains unclear判缺口语步');
    expect(b.replace(/\n/g, '')).toBe('区分we find that结果句与suggest结论句');
    // 末行孤字并入上一行末字：「suggest结论 / 句」→「suggest结 / 论句」
    expect(b).toBe('区分we find \nthat结果句与\nsuggest结\n论句');
  });

  it('R20：中文按自然词折行，不拆「答案」「中的」——8 节点宽画布 14 字/行', () => {
    expect(wrapGraphLabel('早期本原追问共享同一问题而答案分歧', 14, 2)).toBe('早期本原追问共享同一问题而\n答案分歧')
    expect(wrapGraphLabel('笛卡尔把确定性根基转向怀疑中的我', 14, 2)).toBe('笛卡尔把确定性根基转向怀疑\n中的我')
  })

  it('四行仍装不下才在最后一行省略，前三行不加', () => {
    const lines = wrapGraphLabel('流水线固定输入输出后的可重复执行与对数化核算口径一致性', 6, 4).split('\n');
    expect(lines).toHaveLength(4);
    expect(lines.slice(0, 3).some((l) => l.endsWith('…'))).toBe(false);
    expect(lines[3].endsWith('…')).toBe(true);
  });
});
