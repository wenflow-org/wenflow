// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { plainMathText } from '../plainText';

/**
 * 卡文档里的数学写法（2026-12-01 走查）：`$hat{R} > 1.05$`、`$lg p-h$`、`$phi$`
 * 会原样裸露在卡墙标题/简介。展示层只做确定性替换，不引数学排版依赖。
 */
describe('plainMathText（卡面 LaTeX 源码 → 纯文本）', () => {
  it('统计量：hat{R} → R̂，保留比较式', () => {
    expect(plainMathText('总是报 $hat{R} > 1.05$，不会看迹图')).toBe('总是报 R\u0302 > 1.05，不会看迹图');
  });

  it('物理量：$lg p-h$ 去定界符后仍是可读缩写', () => {
    expect(plainMathText('制冷系统压焓图（$lg p-h$ 图）')).toBe('制冷系统压焓图（lg p-h 图）');
  });

  it('希腊字母与命令词：phi / alpha / ge / times / text', () => {
    expect(plainMathText('$phi$')).toBe('φ');
    expect(plainMathText('$alpha/r$')).toBe('α/r');
    expect(plainMathText('血 EOS $ge 300text{ cells/}mutext{L}$')).toBe('血 EOS ≥ 300 cells/μL');
    expect(plainMathText('低秩分解矩阵 $B times A$')).toBe('低秩分解矩阵 B × A');
  });

  it('上下标：K_p / K_i / K_d → Kp / Ki / Kd', () => {
    expect(plainMathText('现场全靠瞎凑 $K_p, K_i, K_d$')).toBe('现场全靠瞎凑 Kp, Ki, Kd');
  });

  it('阈值写法与反斜杠数据也能收敛', () => {
    expect(plainMathText('相关系数阈值（如 $<0.4$）')).toBe('相关系数阈值（如 <0.4）');
    expect(plainMathText('$\\hat{R} \\geq 1.05$')).toBe('R\u0302 ≥ 1.05');
  });

  it('单变量与赋值式：$p$ / $p=0.08$ 去定界符，金额不误伤', () => {
    expect(plainMathText('每天实时看 $p$ 值')).toBe('每天实时看 p 值');
    expect(plainMathText('跑了三天 $p=0.08$ 还差一点')).toBe('跑了三天 p=0.08 还差一点');
  });

  it('被截断的单边 $ 片段：$phi… → φ…（卡名截断实况）', () => {
    expect(plainMathText('编译器 SSA（静态单赋值）形式与 $phi…')).toBe('编译器 SSA（静态单赋值）形式与 φ…');
    expect(plainMathText('阈值 $unknown…')).toBe('阈值 $unknown…');
  });

  it('没有数学线索的 $ 片段（金额）原样保留', () => {
    expect(plainMathText('报价 $100 和 $200，各一份')).toBe('报价 $100 和 $200，各一份');
  });

  it('普通文本零改动', () => {
    const s = '高一学生小陈，函数基础薄弱，月考 58 分。';
    expect(plainMathText(s)).toBe(s);
    expect(plainMathText('')).toBe('');
  });
});
