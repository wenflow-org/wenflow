/**
 * write-text-preserving-eol 性质测试（fast-check）
 *
 * #11 行尾噪音：写回时若把 CRLF 统一成 LF，`git diff` 为空但 `git status` 报 M。
 * 这里的性质是「写回不制造行尾噪音」的一般化：对任意文本、任意目标行尾，
 *  - 归一是幂等的（写两次与写一次相同）；
 *  - 归一后的文本只含目标行尾这一种换行；
 *  - 行结构不变（每一行的内容一致）；
 *  - 行尾统一的文件按自己探测出的行尾写回，字节不变。
 *
 * 修复记录（2026-12-05）：性质测试用 `'\r\r\n'` 反例抓到「孤立 CR 不参与归一」——`withEol('\r\r\n','\n')`
 * 得到 `'\r\n'`，再归一一次才得到 `'\n'`，与其注释声称的幂等矛盾。已改为先把 `/\r\n?/` 统一折成 `\n`，
 * 所以下面四条性质现在对**任意**文本成立，不再限定「CR 都属于 CRLF」。
 */
import fc from 'fast-check';
import { detectEol, withEol, type Eol } from '../write-text-preserving-eol';

const textOf = (chars: string, constraints: { maxLength?: number }) =>
  fc.string({ unit: fc.constantFrom(...chars), ...constraints });

/** 任意文本（含孤立 CR——修复后也应满足下面每一条） */
const anyText = textOf('a中 \n\r\t.。\r\n', { maxLength: 60 });
const targetEol = fc.constantFrom<Eol>('\n', '\r\n');
const lines = fc.array(textOf('a中 .。', { maxLength: 8 }), { maxLength: 8 });

/** 行拆分按「三种换行都算换行」——修复后孤立 CR 也是换行，行结构要按同一口径比 */
const splitLines = (text: string): string[] => text.split(/\r\n|\r|\n/);

describe('withEol · 性质', () => {
  it('幂等：写两次与写一次相同', () => {
    fc.assert(
      fc.property(anyText, targetEol, (text, eol) => {
        expect(withEol(withEol(text, eol), eol)).toBe(withEol(text, eol));
      }),
      { numRuns: 500 },
    );
  });

  it('归一后只含目标行尾这一种换行', () => {
    fc.assert(
      fc.property(anyText, (text) => {
        const lf = withEol(text, '\n');
        const crlf = withEol(text, '\r\n');
        expect(lf.includes('\r')).toBe(false);
        // CRLF 文本里不存在「前面不是 \r 的 \n」
        expect(/(?<!\r)\n/.test(crlf)).toBe(false);
      }),
      { numRuns: 500 },
    );
  });

  it('行结构不变：行数一致，每一行的内容一致', () => {
    fc.assert(
      fc.property(anyText, targetEol, (text, eol) => {
        const out = withEol(text, eol);
        expect(splitLines(out)).toEqual(splitLines(text));
      }),
      { numRuns: 500 },
    );
  });

  it('行尾统一的文本按自己探测出的行尾写回，字节不变（#11 的直接目标）', () => {
    fc.assert(
      fc.property(lines, targetEol, (parts, eol) => {
        const text = parts.join(eol);
        expect(withEol(text, detectEol(text))).toBe(text);
      }),
      { numRuns: 500 },
    );
  });
});

describe('withEol · 修复回归', () => {
  it('孤立 \\r 也参与归一，不再破坏幂等', () => {
    // 修复前的反例：'\r\r\n'（一个孤立 CR + 一个 CRLF = 两个换行）第一次只得到 '\r\n'，
    // 要第二次才收敛；修复后一次就是两个换行。
    expect(withEol('\r\r\n', '\n')).toBe('\n\n');
    expect(withEol(withEol('\r\r\n', '\n'), '\n')).toBe('\n\n');
    // 孤立 CR 单独出现时也归一成目标行尾
    expect(withEol('\r', '\n')).toBe('\n');
    expect(withEol('a\rb', '\r\n')).toBe('a\r\nb');
  });
});
