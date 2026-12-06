import { findArithmeticMismatches, describeMismatchesForRepair } from '../teaching-arithmetic-guard';

describe('findArithmeticMismatches（教学回复算式复算）', () => {
  it('真实缺陷样本：728÷26 写 130（宽域 A 轨 P0）', () => {
    const ms = findArithmeticMismatches('我们用 728 ÷ 26 = 130 来演示回乘。');
    expect(ms).toHaveLength(1);
    expect(ms[0]).toMatchObject({ stated: 130, actual: 28 });
    expect(ms[0].expr).toContain('728');
  });

  it('正确算式不报', () => {
    expect(findArithmeticMismatches('先算 728 ÷ 26 = 28，再看商的每一位。')).toHaveLength(0);
    expect(findArithmeticMismatches('12 × 15 = 180，也就是 12 * 15 = 180。')).toHaveLength(0);
    expect(findArithmeticMismatches('3 + 4 = 7，全角加号也一样：3 ＋ 4 ＝ 7')).toHaveLength(0);
    expect(findArithmeticMismatches('总价 120 ÷ 4 = 30 元每份')).toHaveLength(0);
  });

  it('≈/约 的诚实近似不判', () => {
    expect(findArithmeticMismatches('总数约为 728 ÷ 26 ≈ 28')).toHaveLength(0);
    expect(findArithmeticMismatches('人口 728 ÷ 26 ≈ 28（万）')).toHaveLength(0);
  });

  it('不整除的除法不判（余数/舍入写法多样）', () => {
    expect(findArithmeticMismatches('10 ÷ 3 = 3.33（四舍五入）')).toHaveLength(0);
    expect(findArithmeticMismatches('10 ÷ 3 = 3 余 1')).toHaveLength(0);
  });

  it('日期/区间不误报（减号不收）', () => {
    expect(findArithmeticMismatches('今天是 2026-10-08，第 3-5 人一组，分成了 90-120 = 两批同学')).toHaveLength(0);
    expect(findArithmeticMismatches('区间 3-5 天，共 2026 天 = 不可能的说法也只按非减号算式处理')).toHaveLength(0);
  });

  it('日期与变量名不误报', () => {
    expect(findArithmeticMismatches('参考 2026-10-08 的记录，见 0x1F 与 3x4 表格列')).toHaveLength(0);
    expect(findArithmeticMismatches('2026 年 10 月 8 日，版本 v2 = ok')).toHaveLength(0);
  });

  it('容差内不算错（整数四舍五入、小数截断）', () => {
    expect(findArithmeticMismatches('约 99 ÷ 3 = 33')).toHaveLength(0);
    expect(findArithmeticMismatches('面积 3.14159 × 2 = 6.28')).toHaveLength(0);
  });

  it('乘号 x 必须两侧留白才判（0x1F 不是乘法）', () => {
    expect(findArithmeticMismatches('偏移量 0x10 x 每项 4 = 64')).toHaveLength(0);
    expect(findArithmeticMismatches('每箱 6 x 4 = 24 瓶，写法等价于 6 × 4 = 24')).toHaveLength(0);
  });

  it('真的算错了要报（乘法与加法）', () => {
    const ms = findArithmeticMismatches('每个 15 元，7 个就是 15 × 7 = 115 元。');
    expect(ms).toHaveLength(1);
    expect(ms[0].actual).toBe(105);
  });

  it('空/无算式文本零命中', () => {
    expect(findArithmeticMismatches('')).toHaveLength(0);
    expect(findArithmeticMismatches(null)).toHaveLength(0);
    expect(findArithmeticMismatches('我们来看这一步的含义。')).toHaveLength(0);
  });

  it('真实误报样本（2026-12-06 回放）：连式被截成末两项去复算', () => {
    // 11-30 11:14:45 → 旧实现报「640+1580=8050」
    expect(findArithmeticMismatches('逐笔七笔加起来 1200+860+1550+980+1240+640+1580=8050，正好等于合计那格')).toHaveLength(0);
    // 11-30 12:40:38 / 12:44:23 → 旧实现报「950+300=2450」
    expect(findArithmeticMismatches('公式甲那边 1200+950+300=2450。')).toHaveLength(0);
    expect(findArithmeticMismatches('手工挑 A店 是 1200+950+300 = 2450；公式乙 出来的是 0 + C3 + C6')).toHaveLength(0);
    // 11-21 17:46:54 → 旧实现报「2.0 + 6.0 = 10.0」，修复重调把算对的式子删了
    expect(findArithmeticMismatches('它是前三笔加起来的结果——2.0 + 2.0 + 6.0 = 10.0，一分不差。')).toHaveLength(0);
    // 11-20 02:16:25 → 旧实现报「0.0005×5 = 500」（带单位的更长式子的尾巴）
    expect(findArithmeticMismatches('对，这道答对了。20万×0.05%×5天 = 20万×0.0005×5 = 500元。')).toHaveLength(0);
  });

  it('连式真的算错仍要报，且按先乘除后加减', () => {
    const ms = findArithmeticMismatches('逐笔加起来 1200+860+1550+980+1240+640+1580=8500');
    expect(ms).toHaveLength(1);
    expect(ms[0]).toMatchObject({ stated: 8500, actual: 8050 });
    expect(ms[0].expr).toBe('1200+860+1550+980+1240+640+1580=8500');
    expect(findArithmeticMismatches('一共 2 + 3 × 4 = 20')).toEqual([expect.objectContaining({ stated: 20, actual: 14 })]);
    expect(findArithmeticMismatches('先乘后加 2 + 3 × 4 = 14')).toHaveLength(0);
    expect(findArithmeticMismatches('200000 × 0.0005 × 5 = 500')).toHaveLength(0);
  });

  it('连式里有判不了的除法（非整除）→ 整条不判', () => {
    expect(findArithmeticMismatches('均摊 10 ÷ 3 + 5 = 9')).toHaveLength(0);
    expect(findArithmeticMismatches('先除后加 100 ÷ 4 + 10 = 35')).toHaveLength(0);
  });

  it('边界不清不判：头部是更长式子/记号的尾巴，或等号右边又是式子的开头', () => {
    // 带千分位的式子头部截不全（「1,200+860」会被看成「200+860」）→ 不判，算错了也不报
    expect(findArithmeticMismatches('合计 1,200+860 = 2,600')).toHaveLength(0);
    // 旧实现会把「= 2060，1550+…」里逗号后面的下一个数吃进声称值；现在这种边界不清的式子整条不判
    expect(findArithmeticMismatches('1200+860=2060，1550+980=2530')).toHaveLength(0);
    expect(findArithmeticMismatches('1200+860=2060,1550+980=2530')).toHaveLength(0);
  });

  it('首个操作数是负数 → 不判（负号不参与求值，按正数复算会误报）', () => {
    for (const reply of [
      '零下 3 度再升 5 度：-3 + 5 = 2',
      '−3 + 5 = 2',
      '－3 + 5 = 2',
      '10 - 3 + 5 = 12',
      '-4 × 6 = -24',
    ]) {
      expect(findArithmeticMismatches(reply)).toHaveLength(0);
    }
    // 声称值为负数照常判
    expect(findArithmeticMismatches('3 + 5 = -2')).toEqual([expect.objectContaining({ stated: -2, actual: 8 })]);
  });

  it('真实误报样本（全语料回放，10-09～12-05）：结果复述一遍接着算、等号右边又是式子', () => {
    // 10-23 16:34:15 → 旧实现声称值取成「146，146」
    expect(findArithmeticMismatches('48 + 52 + 46 = 146，146 ÷ 3 ≈ 48.7，大约 49。')).toHaveLength(0);
    // 10-23 13:09:27 → 旧实现式子开头取成「189，189」
    expect(findArithmeticMismatches('420 的四成 168 加半成 21 得 189，189 ÷ 3 = 63。')).toHaveLength(0);
    // 10-23 17:04:44 → 等号右边又把式子写了一遍
    expect(findArithmeticMismatches('15 人，对。45×3÷9 = 45×3÷9 = 15。第一格走通了。')).toHaveLength(0);
    // 10-23 17:36:48 → 两条式子用逗号连写，后一条照常判
    expect(findArithmeticMismatches('90÷2=45，35÷1=35，三天变成一个更合理的对比。')).toHaveLength(0);
  });

  it('全语料里唯一一次真算错仍然报（10-22 16:14:53：300 + 1800 + 600 写成 3000）', () => {
    const ms = findArithmeticMismatches('配平这一步你自己补回来了。300 + 1800 + 600 = 3000，总量没动，只是内部重新分配。');
    expect(ms).toEqual([expect.objectContaining({ stated: 3000, actual: 2700 })]);
  });

  it('describeMismatchesForRepair 产出可读修复指令正文', () => {
    const ms = findArithmeticMismatches('728 ÷ 26 = 130');
    const text = describeMismatchesForRepair(ms);
    expect(text).toContain('728');
    expect(text).toContain('正确结果应为 28');
  });
});
