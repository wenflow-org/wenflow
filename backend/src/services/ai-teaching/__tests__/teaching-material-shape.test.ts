import { extractTaskMaterialExcerpt, looksLikeNumericTaskMaterial } from '../teaching-material-shape';

describe('extractTaskMaterialExcerpt · 编号清单不得吞掉非多数字条目', () => {
  // 2026-12-19 真课（offer 决策 case）：dataRows 启发式只留 ≥2 个数字的行，
  // 把「2) 年终奖目标 3 个月」和「5) 补充公积金」丢掉，屏上只剩 1/3/4 的跳号。
  const OFFER = [
    '1) 月薪 25,000 元，税前，12 个月。',
    '2) 年终奖：目标 3 个月月薪，按公司当年业绩与个人绩效发放，不保证。',
    '3) 签字费 30,000 元，入职满 6 个月后一次性发放，提前离职需退还。',
    '4) 期权：授予 40,000 股，行权价 2 元/股，分 4 年归属，每年归属 25%，入职满 1 年起开始归属；公司未上市，离职后 90 天内未行权则失效。',
    '5) 补充公积金按当地上限缴纳。',
  ].join('\n');

  it('混合编号条款 1–5 全部保留，不能出现 1/3/4 跳号', () => {
    expect(looksLikeNumericTaskMaterial(OFFER)).toBe(true);
    const excerpt = extractTaskMaterialExcerpt(OFFER);
    expect(excerpt).toContain('1) 月薪 25,000');
    expect(excerpt).toContain('2) 年终奖');
    expect(excerpt).toContain('3) 签字费');
    expect(excerpt).toContain('4) 期权');
    expect(excerpt).toContain('5) 补充公积金');
  });

  it('几乎全是多数字数据行时仍走数据行抽取（保持原有收窄行为）', () => {
    const rows = Array.from({ length: 25 }, (_, i) => `${i + 1}. 指标 ${i + 1}：数值 ${i + 10} 与 ${i + 20}`).join('\n');
    const excerpt = extractTaskMaterialExcerpt(rows);
    expect(excerpt.split('\n')).toHaveLength(20);
    expect(excerpt).not.toContain('21. 指标 21');
  });
});
