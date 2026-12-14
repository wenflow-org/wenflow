/**
 * url-safety 性质测试（fast-check）
 *
 * 学生贴链接通道的安全闸（2026-11-23）。例子测试已覆盖具体样例，这里断言对任意输入都成立的性质：
 *  - extractHttpUrls：结果条数不超过 max、保序、按归一键去重、每一项都是原文子串；
 *  - isSafePublicHttpUrl：私有 / 保留段 IPv4 一律拒收，公网 IPv4 一律放行，
 *    非 http(s) 协议、带 userinfo 的 URL 一律拒收。
 *
 * 修复记录（2026-12-05，性质测试发现后已修，对应断言见文末「回归」）：
 *  - 主机名尾点（`http://localhost./`）会绕过 `host === 'localhost'` 的等值判断 —— 已先去尾点；
 *  - IPv4 映射的 IPv6（`http://[::ffff:127.0.0.1]/`）未被识别为环回 —— 已按 8 段解析后判定；
 *  - `extractHttpUrls(text, 0)` 返回 1 条 —— 已改为先判上限；
 *  - 全角分号 / 全角冒号 / 破折号不能分隔两条链接 —— 已加入结束字符类。
 */
import fc from 'fast-check';
import { extractHttpUrls, isSafePublicHttpUrl } from '../url-safety';

const octet = fc.nat({ max: 255 });

// 从给定字符集里取字符拼成的字符串
const textOf = (chars: string, constraints: { minLength?: number; maxLength?: number }) =>
  fc.string({ unit: fc.constantFrom(...chars), ...constraints });

const scheme = fc.constantFrom('http', 'https');
const host = textOf('abcdefghijklmnopqrstuvwxyz0123456789-', { minLength: 1, maxLength: 12 });
const path = textOf('abcdefghijklmnopqrstuvwxyz/-_0123456789', { maxLength: 20 });
const url = fc.tuple(scheme, host, path).map(([s, h, p]) => `${s}://${h}.com/${p}`);
// 分隔符：空白与中英文标点（含全角分号/冒号、破折号——2026-12-05 修复后都能切分）
// 注意不含 `「`：它是**开**引号，出现在链接前而不是链接后，不构成结束符（`」` 才是）。
const separator = fc.constantFrom(' ', '\n', '，', '。', '；', '：', '！', '？', '」', '）', '—');

const dedupeKey = (item: string): string => {
  const parsed = new URL(item);
  return `${parsed.protocol}//${parsed.hostname.toLowerCase()}${parsed.pathname.replace(/\/+$/, '') || '/'}${parsed.search}`;
};

describe('extractHttpUrls · 性质', () => {
  it('条数不超过 max，且等于「去重后的前 max 条」；保序；每一项都是原文子串', () => {
    fc.assert(
      fc.property(fc.array(url, { maxLength: 12 }), fc.array(separator, { maxLength: 12 }), fc.integer({ min: 1, max: 12 }), (urls, seps, max) => {
        const text = urls.map((item, index) => (index === 0 ? item : `${seps[index % seps.length] || ' '}${item}`)).join('');
        const result = extractHttpUrls(text, max);

        const expected: string[] = [];
        for (const item of urls) {
          if (!expected.some((kept) => dedupeKey(kept) === dedupeKey(item))) expected.push(item);
        }

        expect(result).toEqual(expected.slice(0, max));
        for (const item of result) expect(text.includes(item)).toBe(true);
      }),
      { numRuns: 500 },
    );
  });
});

describe('isSafePublicHttpUrl · 性质', () => {
  // 私有 / 保留段：10/8、127/8、0/8、169.254/16、172.16/12、192.168/16、100.64/10
  // 各分支的 tuple 字面量元组类型不同，显式收敛为四元组，chain 才有统一返回类型。
  // fixed(n) 用 number 入参把 fc.constant 的 T 收敛为 number（否则是字面量类型，Arbitrary 不变型）。
  const fixed = (n: number) => fc.constant(n);
  const privateIpv4: fc.Arbitrary<[number, number, number, number]> = fc.nat({ max: 6 }).chain((kind) => {
    switch (kind) {
      case 0: return fc.tuple(fixed(10), octet, octet, octet);
      case 1: return fc.tuple(fixed(127), octet, octet, octet);
      case 2: return fc.tuple(fixed(0), octet, octet, octet);
      case 3: return fc.tuple(fixed(169), fixed(254), octet, octet);
      case 4: return fc.tuple(fixed(172), fc.integer({ min: 16, max: 31 }), octet, octet);
      case 5: return fc.tuple(fixed(192), fixed(168), octet, octet);
      default: return fc.tuple(fixed(100), fc.integer({ min: 64, max: 127 }), octet, octet);
    }
  });

  // 公网：首位不在 {0, 10, 100, 127, 169, 172, 192} 里（避开上面每一段，也避开它们只被部分保留的麻烦）
  const publicFirstOctet = fc.integer({ min: 1, max: 223 }).filter((a) => ![10, 100, 127, 169, 172, 192].includes(a));
  const publicIpv4 = fc.tuple(publicFirstOctet, octet, octet, octet);

  const portAndPath = fc.tuple(fc.integer({ min: 1, max: 65535 }), path).map(([port, p]) => `:${port}/${p}`);

  it('私有 / 保留段 IPv4 字面量一律拒收（private-host）', () => {
    fc.assert(
      fc.property(privateIpv4, scheme, portAndPath, (parts, s, tail) => {
        expect(isSafePublicHttpUrl(`${s}://${parts.join('.')}${tail}`)).toEqual({ ok: false, code: 'private-host' });
      }),
      { numRuns: 500 },
    );
  });

  it('公网 IPv4 字面量一律放行', () => {
    fc.assert(
      fc.property(publicIpv4, scheme, portAndPath, (parts, s, tail) => {
        expect(isSafePublicHttpUrl(`${s}://${parts.join('.')}${tail}`)).toEqual({ ok: true });
      }),
      { numRuns: 500 },
    );
  });

  it('带 userinfo 的 URL 一律拒收（credentials）', () => {
    fc.assert(
      fc.property(host, host, scheme, (user, pass, s) => {
        expect(isSafePublicHttpUrl(`${s}://${user}:${pass}@example.com/x`)).toEqual({ ok: false, code: 'credentials' });
      }),
      { numRuns: 200 },
    );
  });

  it('非 http(s) 协议一律拒收（insecure-protocol）', () => {
    fc.assert(
      fc.property(fc.constantFrom('file', 'ftp', 'ws', 'wss', 'gopher'), host, (s, h) => {
        expect(isSafePublicHttpUrl(`${s}://${h}.com/x`)).toEqual({ ok: false, code: 'insecure-protocol' });
      }),
      { numRuns: 100 },
    );
    expect(isSafePublicHttpUrl('javascript:alert(1)')).toEqual({ ok: false, code: 'insecure-protocol' });
    expect(isSafePublicHttpUrl('data:text/plain,hi')).toEqual({ ok: false, code: 'insecure-protocol' });
  });
});

describe('url-safety · 修复回归', () => {
  it('主机名尾点不再绕过 localhost 判断', () => {
    expect(isSafePublicHttpUrl('http://localhost./')).toEqual({ ok: false, code: 'localhost' });
    expect(isSafePublicHttpUrl('http://a.localhost./')).toEqual({ ok: false, code: 'localhost' });
    expect(isSafePublicHttpUrl('http://localhost/')).toEqual({ ok: false, code: 'localhost' });
    expect(isSafePublicHttpUrl('http://a.localhost/')).toEqual({ ok: false, code: 'localhost' });
  });

  it('IPv4 映射 / 兼容的 IPv6 按映射后的 IPv4 判定', () => {
    // 映射到私有段 → 拒
    expect(isSafePublicHttpUrl('http://[::ffff:127.0.0.1]/')).toEqual({ ok: false, code: 'private-host' });
    expect(isSafePublicHttpUrl('http://[::ffff:10.0.0.1]/')).toEqual({ ok: false, code: 'private-host' });
    expect(isSafePublicHttpUrl('http://[::ffff:192.168.1.1]/')).toEqual({ ok: false, code: 'private-host' });
    // 映射到公网 → 放行（映射本身不构成 SSRF）
    expect(isSafePublicHttpUrl('http://[::ffff:8.8.8.8]/')).toEqual({ ok: true });
    // 环回 / ULA / 链路本地照旧拒
    expect(isSafePublicHttpUrl('http://[::1]/')).toEqual({ ok: false, code: 'private-host' });
    expect(isSafePublicHttpUrl('http://[::]/')).toEqual({ ok: false, code: 'private-host' });
    expect(isSafePublicHttpUrl('http://[fd00::1]/')).toEqual({ ok: false, code: 'private-host' });
    expect(isSafePublicHttpUrl('http://[fe80::1]/')).toEqual({ ok: false, code: 'private-host' });
  });

  it('max<=0 返回空数组', () => {
    expect(extractHttpUrls('https://a.com https://b.com', 0)).toEqual([]);
    expect(extractHttpUrls('https://a.com https://b.com', -1)).toEqual([]);
  });

  it('全角分号 / 全角冒号 / 破折号能分隔两条链接', () => {
    expect(extractHttpUrls('https://a.com；https://b.com', 5)).toEqual(['https://a.com', 'https://b.com']);
    expect(extractHttpUrls('https://a.com：https://b.com', 5)).toEqual(['https://a.com', 'https://b.com']);
    expect(extractHttpUrls('https://a.com——https://b.com', 5)).toEqual(['https://a.com', 'https://b.com']);
    // 对照：全角逗号 / 句号 / 问号 / 叹号 / 括号 / 引号照旧能切分
    expect(extractHttpUrls('https://a.com，https://b.com', 5)).toEqual(['https://a.com', 'https://b.com']);
    expect(extractHttpUrls('https://a.com。https://b.com', 5)).toEqual(['https://a.com', 'https://b.com']);
    expect(extractHttpUrls('「https://a.com」', 5)).toEqual(['https://a.com']);
  });
});
