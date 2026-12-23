/**
 * 日志负载展示格式化：输入/输出负载多为紧凑单行 JSON（无换行无缩进），
 * 直接塞进 <pre> 排障时要在一眼望不到头的长行里找字段。
 * 这里尝试 JSON.parse，成功且为对象/数组时输出两格缩进的美化版；
 * 原始字符串/数字或解析失败（错误文本、prompt 原文）一律原样返回。
 * 保护：超长负载（>1MB 字符）不格式化——stringify 展开约 2-3 倍，避免大负载卡渲染。
 */
export function prettyPayload(text: unknown): string {
  if (typeof text !== 'string') return ''
  if (!text || text.length > 1_000_000) return text
  const t = text.trim()
  if (!t.startsWith('{') && !t.startsWith('[')) return text
  try {
    const parsed = JSON.parse(t)
    if (parsed && typeof parsed === 'object') return JSON.stringify(parsed, null, 2)
  } catch {
    /* 非 JSON（错误文本 / prompt 原文 / 截断的负载）原样展示 */
  }
  return text
}

/**
 * 截断 / 损坏但以 { 或 [ 开头的 JSON：JSON.parse 失败时给一个不改值的轻量缩进/换行视图。
 * 只在字符串外插换行；字符串/转义原样保留，不猜测补全（绝不因格式化丢字）。
 */
export function prettyTruncatedJson(text: string): string {
  if (typeof text !== 'string' || text.length > 1_000_000) return text
  const t = text.trim()
  if (!t.startsWith('{') && !t.startsWith('[')) return text
  let out = ''
  let depth = 0
  let inString = false
  let escaped = false
  const indent = () => '  '.repeat(Math.max(0, depth))
  for (const ch of t) {
    if (inString) {
      out += ch
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') { inString = true; out += ch; continue }
    if (ch === '{' || ch === '[') {
      out += ch
      depth += 1
      out += `\n${indent()}`
    } else if (ch === '}' || ch === ']') {
      depth = Math.max(0, depth - 1)
      out = out.replace(/[ \t]+$/, '')
      out += `\n${indent()}${ch}`
    } else if (ch === ',') {
      out += `,\n${indent()}`
    } else if (ch === ':') {
      out += ': '
    } else if (ch === ' ' || ch === '\n' || ch === '\r' || ch === '\t') {
      // 结构外空白重排；字符串里的空白已在上面的 inString 分支原样保留
    } else {
      out += ch
    }
  }
  return out.trim() ? out : text
}

/**
 * 遥测瘦身标记（telemetry-writer.service.ts）：成功行超过 4K 的
 * userPayload / rawModelOutput / extractedJson 会被写成
 * `{__slim:true, bytes, sha256, head}`，正文只留前 400 字。
 *
 * 展示层必须把包装拆开：直接把标记对象打印出来，读者看到的是
 * `__slim / bytes / sha256 / head` 四个字段和 head 里满屏的 `\\n`、`\\"`，
 * 真正要读的文本反而埋在 JSON 字符串里。
 */
export interface SlimPayload {
  __slim?: boolean
  /** 兼容旧标记写法（个别历史行只写一个下划线） */
  _slim?: boolean
  bytes?: number
  sha256?: string
  head?: string
}

export interface PayloadView {
  /** 正文：slim 解包后的 head / JSON 美化 / 原文 */
  text: string
  /** 存储里的原始文本（「原始 JSON」开关用；slim 仍保留包装） */
  raw: string
  /** JSON.parse 结果；非 JSON 为 null */
  parsed: unknown
  /** 命中瘦身包装时的元数据 */
  slim: SlimPayload | null
  /** 是否有必要提供「格式化文本 / 原始 JSON」切换 */
  canToggle: boolean
}

function rawString(text: unknown): string {
  if (text == null) return ''
  if (typeof text === 'string') return text
  try {
    return JSON.stringify(text, null, 2) ?? ''
  } catch {
    return String(text)
  }
}

function parseJsonText(text: string): unknown {
  const t = text.trim()
  if (!t.startsWith('{') && !t.startsWith('[')) return null
  if (t.length > 1_000_000) return null
  try {
    return JSON.parse(t)
  } catch {
    return null
  }
}

/** 识别 `{__slim:true, bytes, sha256, head}`；非该形状返回 null。 */
export function parseSlimPayload(text: unknown): SlimPayload | null {
  const parsed = parseJsonText(rawString(text))
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const row = parsed as Record<string, unknown>
  if ((row.__slim !== true && row._slim !== true) || typeof row.head !== 'string') return null
  return row as SlimPayload
}

/** 落库时超过裁剪深度的字段写成 '[max-depth]'；展示层换成一句人话，原始 JSON 视图仍保留原值 */
const DEPTH_CLIPPED_PLACEHOLDER = '「层级过深，未记录」'
function humanizeDepth(text: string): string {
  return text.replace(/"?\[max-depth\]"?/g, DEPTH_CLIPPED_PLACEHOLDER)
}

/** 一次性给出正文 / 原始文本 / 是否 slim，避免模板里反复 parse。 */
export function payloadView(text: unknown): PayloadView {
  const raw = rawString(text)
  const parsed = parseJsonText(raw)
  const slim = parseSlimPayload(raw)
  if (slim) {
    return {
      text: humanizeDepth(slim.head ?? ''),
      raw,
      parsed,
      slim,
      /* slim 的两个视图差异最大：正文是 head 解包后的可读文本，原始是带包装的 JSON */
      canToggle: true
    }
  }
  const jsonLooksTruncated = !parsed && raw.length <= 1_000_000
    && (raw.trim().startsWith('{') || raw.trim().startsWith('['))
  return {
    text: humanizeDepth(jsonLooksTruncated ? prettyTruncatedJson(raw) : prettyPayload(raw)),
    raw,
    parsed,
    slim: null,
    canToggle: !!parsed || jsonLooksTruncated
  }
}

/** 字节数 → 轻量提示文案（例：10752 → "10.5 KB"）。 */
export function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}
