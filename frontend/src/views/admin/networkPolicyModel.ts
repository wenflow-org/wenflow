import { Globe, Laptop, Network, ShieldCheck, ShieldOff } from 'lucide-vue-next'

/** 入站访问范围（谁能打开管理后台） */
export type AdminMode = 'loopback' | 'private' | 'any'

export const ADMIN_OPTIONS: ReadonlyArray<{ id: AdminMode; label: string; icon: typeof Network; desc: string }> = [
  { id: 'loopback', label: '仅本机', icon: Laptop, desc: '只允许服务器本机访问管理端' },
  { id: 'private', label: '本机与局域网', icon: Network, desc: '内网设备可访问，公网拒绝' },
  { id: 'any', label: '公网开放', icon: Globe, desc: '任意来源可访问；不校验额外放行 IP，生产环境不可用' },
]

/** 出站档位（草稿）：由 allowPrivateNetwork + 白名单推导出「禁止内网」这一显式档 */
export type OutboundMode = 'all' | 'whitelist' | 'deny'

/** 出站三档：图标 + 场景化标签 + 一句影响 + 选中时的警示，键序固定供方向键用。
 *  2026-11-11：标签从「全部放行 / 仅公网」改成场景说法——运营要判断的是
 *  「能不能连局域网里的 Ollama / 本地知识库」，不是抽象的网络档位。 */
export const OUTBOUND_OPTIONS: ReadonlyArray<{
  id: OutboundMode
  label: string
  icon: typeof Network
  desc: string
  warn: string
}> = [
  {
    id: 'all',
    label: '允许内网与本地服务',
    icon: Network,
    desc: '可连接局域网 / 本机的模型与知识库',
    warn: '出站目标可信时才保持这一档',
  },
  {
    id: 'whitelist',
    label: '仅白名单',
    icon: ShieldCheck,
    desc: '公网照常，内网只放行清单里的 Host / IP',
    warn: '',
  },
  {
    id: 'deny',
    label: '仅限公共互联网',
    icon: ShieldOff,
    desc: '禁止向内网 / 本机发请求，公网照常',
    warn: '保存后白名单会清空',
  },
]

/** 回环地址显示成「本机」，避免把 ::1 当成一个陌生 IP */
export function isLoopbackIp(ip: string): boolean {
  return ip === '127.0.0.1' || ip === '::1'
}

/** 本地/内网判定（与后端 isLocalOrPrivateAddress 同口径的常用段；仅用于前端提前警示，
    真正的拦截在后端 PUT，避免前端漏判时保存成功却失联） */
export function isPrivateIp(ip: string): boolean {
  if (isLoopbackIp(ip)) return true
  if (/^10\./.test(ip) || /^192\.168\./.test(ip)) return true
  const m = ip.match(/^172\.(\d+)\./)
  return !!m && Number(m[1]) >= 16 && Number(m[1]) <= 31
}

/** 列表字段按元素比：改回原值（含只增删空行）不算改动 */
export function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i])
}

export function splitLines(s: string): string[] {
  return s.split('\n').map((x) => x.trim()).filter(Boolean)
}
