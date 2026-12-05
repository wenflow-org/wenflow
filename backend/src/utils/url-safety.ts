/**
 * 学生消息里 URL 的安全闸（2026-11-23 学生贴链接通道配套）。
 *
 * 与搜索链路的区别：搜索返回的 URL 至少经过搜索引擎筛查，而**学生手贴的 URL 是不可信输入**——
 * 在丢给外部 fetch Provider 前必须先验：
 *   ① 仅 http/https 协议（file/javascript/data 一律拒）；
 *   ② 拒 localhost / 内网 / 保留段 IP 字面量（SSRF：防把内网地址交给第三方抓取、防探测）；
 *   ③ 拒带 userinfo 的 URL（http://user:pass@host 形态）。
 * 不做 DNS 解析级校验（fetch 由外部 Provider 执行，不在本机出网；URL 字面量检查已挡住
 * 常规探测面），保持零依赖。
 */

export type UnsafeUrlCode = 'insecure-protocol' | 'private-host' | 'localhost' | 'credentials';

export interface UrlSafetyVerdict {
  ok: boolean;
  code?: UnsafeUrlCode;
}

/** 消息文本里的 http(s) URL 抽取：去重、保序、默认最多取前 3 条。 */
export function extractHttpUrls(text: string, max = 3): string[] {
  // max<=0 就是「一条都不要」：先前是先 push 再判上限，max=0 会漏出 1 条（性质测试抓到）
  if (!(max > 0)) return [];
  // 结束字符：空白、ASCII 标点、中英文引号/括号/逗号/句号/分号/冒号/问号/叹号、破折号。
  // 全角分号与全角冒号此前不在类里，`a.com；b.com` 会粘成一条（中文里常用全角分号分隔多个链接）；
  // 破折号 `—` 同理——它是中文行文里常见的连接符，不是 URL 的合法字符。
  const matches = String(text || '').match(/https?:\/\/[^\s<>"'）】」）,，。;；:：!！?？—\u3000]+/gi) || [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of matches) {
    const trimmed = raw.replace(/[.,;:!?)]+$/g, '');
    // 去重键按「host 小写 + path 去尾斜杠 + query」归一——example.com/a 与 Example.com/A/ 视为同一页
    let key = trimmed.toLowerCase();
    try {
      const u = new URL(trimmed);
      key = `${u.protocol}//${u.hostname.toLowerCase()}${u.pathname.replace(/\/+$/, '') || '/'}${u.search}`;
    } catch {
      // 非法 URL 保留原样键
    }
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
    if (out.length >= max) break;
  }
  return out;
}

/** IPv4 字面量是否落在私有/保留段（SSRF 常规探测面）。 */
function isPrivateIPv4(host: string): boolean {
  const parts = host.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return false;
  const [a, b] = parts;
  if (a === 10 || a === 127 || a === 0) return true; // 私有 / 环回 / 未指定
  if (a === 169 && b === 254) return true; // 链路本地
  if (a === 172 && b >= 16 && b <= 31) return true; // 私有
  if (a === 192 && b === 168) return true; // 私有
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  return false;
}

const MAX_HEX_GROUP = 0xffff;

/** 把 IPv6 字面量（URL 已去掉方括号）拆成 8 段 16 位整数；含内嵌 IPv4 点分时按末两段展开。 */
function parseIpv6Groups(host: string): number[] | null {
  let text = host.toLowerCase();
  // 去掉 zone id（fe80::1%eth0）
  const zoneIndex = text.indexOf('%');
  if (zoneIndex !== -1) text = text.slice(0, zoneIndex);

  // 末段内嵌 IPv4（::ffff:127.0.0.1 / ::127.0.0.1）：换成两段十六进制
  const lastColon = text.lastIndexOf(':');
  const tail = text.slice(lastColon + 1);
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(tail)) {
    const parts = tail.split('.').map((p) => Number(p));
    if (parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return null;
    const high = (parts[0] << 8) | parts[1];
    const low = (parts[2] << 8) | parts[3];
    text = `${text.slice(0, lastColon + 1)}${high.toString(16)}:${low.toString(16)}`;
  }

  const halves = text.split('::');
  if (halves.length > 2) return null;
  const parseGroups = (part: string): number[] | null => {
    if (!part) return [];
    const groups: number[] = [];
    for (const group of part.split(':')) {
      if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
      groups.push(parseInt(group, 16));
    }
    return groups;
  };
  const head = parseGroups(halves[0]);
  const rest = halves.length === 2 ? parseGroups(halves[1]) : [];
  if (!head || !rest) return null;
  if (halves.length === 1) return head.length === 8 ? head : null;
  const zeros = 8 - head.length - rest.length;
  if (zeros < 1) return null;
  return [...head, ...new Array(zeros).fill(0), ...rest];
}

/**
 * IPv6 字面量是否落在环回 / 未指定 / ULA / 链路本地 / IPv4 映射（且映射后仍是私有段）。
 * 之前的实现只看前缀字符串（`::1` / `::` / fc / fd / fe8），
 * `::ffff:127.0.0.1` 这类 IPv4 映射地址因此漏过（2026-12-05 性质测试抓到）。
 */
function isIpv6LocalOrPrivate(host: string): boolean {
  const groups = parseIpv6Groups(host);
  if (!groups) return false;
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups;
  const isZeroPrefix = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0;
  // :: / ::1（未指定 / 环回）
  if (isZeroPrefix && g5 === 0 && g6 === 0 && (g7 === 0 || g7 === 1)) return true;
  // IPv4 映射 ::ffff:a.b.c.d（g5 = 0xffff）
  if (isZeroPrefix && g5 === MAX_HEX_GROUP) {
    // 映射到公网（::ffff:8.8.8.8）本身无害；映射到私有/保留段才构成绕过
    return isPrivateIPv4(`${g6 >> 8}.${g6 & 0xff}.${g7 >> 8}.${g7 & 0xff}`);
  }
  // IPv4 兼容 ::a.b.c.d（已废弃，但仍是环回/内网的等价写法）
  if (isZeroPrefix && g5 === 0 && (g6 !== 0 || g7 > 1)) {
    return isPrivateIPv4(`${g6 >> 8}.${g6 & 0xff}.${g7 >> 8}.${g7 & 0xff}`);
  }
  // ULA fc00::/7、链路本地 fe80::/10
  if ((g0 & 0xfe00) === 0xfc00) return true;
  if ((g0 & 0xffc0) === 0xfe80) return true;
  return false;
}

/**
 * 单条 URL 的安全判定。ok=false 时 code 说明原因（可直接映射为学生可理解的降级文案）。
 */
export function isSafePublicHttpUrl(url: string): UrlSafetyVerdict {
  let parsed: URL;
  try {
    parsed = new URL(String(url || ''));
  } catch {
    return { ok: false, code: 'insecure-protocol' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, code: 'insecure-protocol' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, code: 'credentials' };
  }
  // 去方括号；末尾的点（FQDN 绝对写法 localhost.）要一并去掉——
  // 否则 `localhost.` 绕过下面的等值与后缀判断（性质测试抓到）
  const host = parsed.hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '');
  if (!host) return { ok: false, code: 'private-host' };
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    return { ok: false, code: 'localhost' };
  }
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
    // 只判 SSRF 相关的私有/环回/保留段；文档示例段（198.51.100/24 等）与组播段不在探测面内，放行
    if (isPrivateIPv4(host)) return { ok: false, code: 'private-host' };
    return { ok: true };
  }
  if (host.includes(':') && isIpv6LocalOrPrivate(host)) {
    return { ok: false, code: 'private-host' };
  }
  return { ok: true };
}
