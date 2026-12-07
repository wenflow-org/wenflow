/**
 * 文档级章节坐标单测：anchors → 稳定、连续、去重的 s-N。
 * 这是 pack.sections / 向量块 sectionId / brief 目录共用的唯一编号来源。
 */
import { buildSectionCoordinate, normalizeSectionTitle } from '../material-section-coordinate';

describe('buildSectionCoordinate', () => {
  it('过滤空标题/无标题、按标题去重、连续编号', () => {
    const coordinate = buildSectionCoordinate([
      { heading: '健康领域', location: '', preview: '身心状况' },
      { heading: '', location: '', preview: '空标题' },
      { heading: '（无标题）', location: '', preview: '占位' },
      { heading: '健康领域', location: '', preview: '重复' },
      { heading: '语言领域', location: '', preview: '倾听与表达' },
    ]);

    expect(coordinate).toEqual([
      { id: 's-1', title: '健康领域', preview: '身心状况' },
      { id: 's-2', title: '语言领域', preview: '倾听与表达' },
    ]);
  });

  it('按 limit 截断（pack 只要前 N 条，向量块可要全文）', () => {
    const anchors = Array.from({ length: 30 }, (_, i) => ({
      heading: `第${i + 1}节`,
      location: '',
      preview: '',
    }));
    expect(buildSectionCoordinate(anchors, { limit: 5 }).map((entry) => entry.id)).toEqual([
      's-1', 's-2', 's-3', 's-4', 's-5',
    ]);
    expect(buildSectionCoordinate(anchors)).toHaveLength(30);
  });

  it('空/缺失 anchors → 空坐标（调用方回退各自的旧口径）', () => {
    expect(buildSectionCoordinate(null)).toEqual([]);
    expect(buildSectionCoordinate([])).toEqual([]);
  });
});

describe('normalizeSectionTitle', () => {
  it('去空白 + 小写，仅用于比对', () => {
    expect(normalizeSectionTitle('  健康 领域 ')).toBe('健康领域');
    expect(normalizeSectionTitle('ABC')).toBe('abc');
  });
});