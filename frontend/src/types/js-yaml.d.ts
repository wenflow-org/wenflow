declare module 'js-yaml' {
  /** 解析 YAML 文本；JSON 是其子集，可直接复用。 */
  export function load(input: string, options?: unknown): unknown
  /** 序列化为 YAML 文本。 */
  export function dump(obj: unknown, options?: unknown): string
}
