/**
 * path-material-brief 输出归一化钳制单测：规模硬约束（toc≤30 去重 / gist≤40 /
 * overview≤200 / concepts≤10 / divisions≤4）与形状容错不依赖模型自觉。
 */
import { normalizeMaterialBrief } from '../index';

function rawBrief(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    docType: '课程标准',
    subject: '某指南',
    audience: '教师',
    overview: '概'.repeat(500),
    toc: Array.from({ length: 50 }, (_, i) => ({ title: `章节${i + 1}`, gist: `要`.repeat(60) })),
    coreConcepts: Array.from({ length: 20 }, (_, i) => `概念${i + 1}`),
    naturalDivisions: Array.from({ length: 6 }, (_, i) => `维度${i + 1}`),
    ...overrides,
  };
}

describe('normalizeMaterialBrief 钳制', () => {
  it('全部字段按上限收敛', () => {
    const brief = normalizeMaterialBrief(rawBrief());
    expect(brief).not.toBeNull();
    expect(brief!.overview).toHaveLength(200);
    expect(brief!.toc).toHaveLength(30);
    expect(brief!.toc[0].gist).toHaveLength(40);
    expect(brief!.coreConcepts).toHaveLength(10);
    expect(brief!.naturalDivisions).toHaveLength(4);
  });

  it('toc 标题去重、空标题丢弃', () => {
    const brief = normalizeMaterialBrief({
      toc: [
        { title: 'A', gist: 'a' },
        { title: 'A', gist: '重复' },
        { title: '', gist: '空' },
        { title: 'B' },
      ],
    });
    expect(brief!.toc.map((entry) => entry.title)).toEqual(['A', 'B']);
    expect(brief!.toc[1].gist).toBe('');
  });

  it('非对象/null 输入 → 空壳 brief（各字段空值，不抛错）', () => {
    const empty = normalizeMaterialBrief(null);
    expect(empty).not.toBeNull();
    expect(empty!.toc).toEqual([]);
    expect(empty!.subject).toBeNull();
  });

  it('给出文档坐标时：toc 的 id/title 以坐标为准，只按 id 取模型 gist', () => {
    const brief = normalizeMaterialBrief(
      {
        overview: '概览',
        toc: [
          { id: 's-2', gist: '第二章' },
          { id: 's-9', gist: '坐标外的章节' },
          // 模型改了标题也必须被坐标覆盖
          { id: 's-1', title: '被篡改的标题', gist: '第一章' },
        ],
      },
      [
        { id: 's-1', title: '健康领域' },
        { id: 's-2', title: '语言领域' },
      ]
    );

    expect(brief!.toc).toEqual([
      { id: 's-1', title: '健康领域', gist: '第一章' },
      { id: 's-2', title: '语言领域', gist: '第二章' },
    ]);
  });

  it('坐标存在但模型只回标题时：按标题回填 gist', () => {
    const brief = normalizeMaterialBrief(
      { toc: [{ title: '语言领域', gist: '语言表达' }] },
      [
        { id: 's-1', title: '健康领域' },
        { id: 's-2', title: '语言领域' },
      ]
    );
    expect(brief!.toc).toEqual([
      { id: 's-1', title: '健康领域', gist: '' },
      { id: 's-2', title: '语言领域', gist: '语言表达' },
    ]);
  });
});
