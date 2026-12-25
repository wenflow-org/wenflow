/**
 * 增量 JSON 顶层字符串字段流式提取器（用于 JSON 输出技能的 reply 逐字透传）。
 *
 * 设计目标：
 * - 在上游 SSE 逐 chunk 到达期间，实时定位顶层（depth === 1）目标字符串键（如 `"reply"`），
 *   边解码 JSON 转义序列边向调用方推送增量文本，不必等待整包 JSON（含所有后台隐藏字段）结束；
 * - 兼容可选前导空白或 Markdown 代码围栏（```json ...```），绝不误匹配嵌套对象里的同名键；
 * - 纯状态机、零外部依赖、支持任意 1 字节切分边界（包括跨 chunk 的 `\"`、`\n`、`\uXXXX`）；
 * - 逻辑重试（attempt > 1）时调用 `reset()` 即可复用。
 */
export class JsonStringFieldStreamer {
  private readonly targetKey: string;
  private depth = 0;
  private inString = false;
  private escaped = false;
  private unicodeBuf: string | null = null;
  private currentKey = '';
  private expectingKey = false;
  private matchedKey = false;
  private awaitingValue = false;
  private capturingValue = false;
  private done = false;
  private emittedChars = 0;

  constructor(fieldName = 'reply') {
    this.targetKey = fieldName;
  }

  /** 本次尝试是否已向客户端吐出过至少 1 个字符。 */
  hasEmitted(): boolean {
    return this.emittedChars > 0;
  }

  /** 目标字段字符串是否已经完整闭合。 */
  isDone(): boolean {
    return this.done;
  }

  /** 逻辑重试时重置状态机。 */
  reset(): void {
    this.depth = 0;
    this.inString = false;
    this.escaped = false;
    this.unicodeBuf = null;
    this.currentKey = '';
    this.expectingKey = false;
    this.matchedKey = false;
    this.awaitingValue = false;
    this.capturingValue = false;
    this.done = false;
    this.emittedChars = 0;
  }

  /**
   * 喂入一段上游流式 chunk；若正处于目标字符串值内，实时解码并回调 `onDelta`。
   */
  feed(chunk: string, onDelta: (text: string) => void): void {
    if (this.done || !chunk) return;
    let out = '';

    for (let i = 0; i < chunk.length; i += 1) {
      const ch = chunk[i];

      if (this.capturingValue) {
        if (this.unicodeBuf !== null) {
          this.unicodeBuf += ch;
          if (this.unicodeBuf.length === 4) {
            const code = parseInt(this.unicodeBuf, 16);
            if (!Number.isNaN(code)) {
              out += String.fromCharCode(code);
            }
            this.unicodeBuf = null;
          }
          continue;
        }
        if (this.escaped) {
          this.escaped = false;
          if (ch === 'n') out += '\n';
          else if (ch === 'r') out += '\r';
          else if (ch === 't') out += '\t';
          else if (ch === 'b') out += '\b';
          else if (ch === 'f') out += '\f';
          else if (ch === 'u') this.unicodeBuf = '';
          else out += ch;
          continue;
        }
        if (ch === '\\') {
          this.escaped = true;
          continue;
        }
        if (ch === '"') {
          this.capturingValue = false;
          this.inString = false;
          this.done = true;
          break;
        }
        out += ch;
        continue;
      }

      if (this.inString) {
        if (this.escaped) {
          this.escaped = false;
          if (this.expectingKey) this.currentKey += ch;
          continue;
        }
        if (ch === '\\') {
          this.escaped = true;
          continue;
        }
        if (ch === '"') {
          this.inString = false;
          if (this.expectingKey) {
            this.matchedKey = this.depth === 1 && this.currentKey === this.targetKey;
            this.expectingKey = false;
            this.currentKey = '';
          }
          continue;
        }
        if (this.expectingKey) this.currentKey += ch;
        continue;
      }

      // JSON 字符串外部状态
      if (ch === '"') {
        if (this.depth === 0) continue; // 忽略顶层 JSON 之前的噪声/围栏文字
        this.inString = true;
        if (this.awaitingValue && this.matchedKey && this.depth === 1) {
          this.capturingValue = true;
          this.awaitingValue = false;
          this.matchedKey = false;
        } else if (this.depth === 1 && !this.awaitingValue) {
          this.expectingKey = true;
          this.currentKey = '';
        }
      } else if (ch === '{' || ch === '[') {
        this.depth += 1;
        if (this.depth === 2 && this.awaitingValue) {
          // 目标字段的值不是 string（例如 object/array），放弃本次匹配
          this.awaitingValue = false;
          this.matchedKey = false;
        }
      } else if (ch === '}' || ch === ']') {
        this.depth = Math.max(0, this.depth - 1);
        if (this.depth <= 1) {
          this.awaitingValue = false;
          this.matchedKey = false;
        }
      } else if (ch === ':' && this.depth === 1 && this.matchedKey) {
        this.awaitingValue = true;
      } else if (ch === ',' && this.depth === 1) {
        this.awaitingValue = false;
        this.matchedKey = false;
      } else if (this.awaitingValue && !/\s/.test(ch)) {
        // 目标字段值为非字符串标量（null / true / false / number），放弃本次匹配
        this.awaitingValue = false;
        this.matchedKey = false;
      }
    }

    if (out) {
      this.emittedChars += out.length;
      onDelta(out);
    }
  }
}

export function isJsonFieldStreamEnabled(raw?: string | null): boolean {
  const value = String(raw ?? process.env.JSON_FIELD_STREAM_DISABLED ?? '0').trim().toLowerCase();
  return !(value === '1' || value === 'true' || value === 'on' || value === 'yes');
}
