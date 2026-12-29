/**
 * 平台逻辑别名覆盖（platform_api_configs.chatModels / reasoningModels / lightModels）的
 * 唯一解析入口。
 *
 * 此前 router / model-registry / seed-skill-model-configs / api-config.service 各写一份 JSON 解析，
 * 坏值处理（强转字符串 vs 过滤非字符串）与告警策略不一致；现统一在此解析并过滤掉非字符串成员。
 */

export const PLATFORM_ALIAS_NAMES = ['chat', 'reasoning', 'light'] as const;
export type PlatformAliasName = typeof PLATFORM_ALIAS_NAMES[number];

export type PlatformAliasColumn = 'chatModels' | 'reasoningModels' | 'lightModels';

export interface PlatformAliasOverrideColumns {
  chatModels?: string | null;
  reasoningModels?: string | null;
  lightModels?: string | null;
}

export type PlatformAliasOverrides = Record<PlatformAliasName, string[]>;

const COLUMN_BY_ALIAS: Record<PlatformAliasName, PlatformAliasColumn> = {
  chat: 'chatModels',
  reasoning: 'reasoningModels',
  light: 'lightModels',
};

/**
 * 解析三类别名覆盖列；坏 JSON / 非数组返回空数组（视为未覆盖），非字符串成员直接丢弃。
 * `onInvalid` 供需要告警的调用方（如 api-config）传入，保持原有日志口径。
 */
export function parsePlatformAliasOverrides(
  record?: PlatformAliasOverrideColumns | null,
  onInvalid?: (column: PlatformAliasColumn, raw: string, error: unknown) => void,
): PlatformAliasOverrides {
  const result: PlatformAliasOverrides = { chat: [], reasoning: [], light: [] };
  for (const alias of PLATFORM_ALIAS_NAMES) {
    const column = COLUMN_BY_ALIAS[alias];
    const raw = record?.[column];
    if (typeof raw !== 'string' || !raw.trim()) continue;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        result[alias] = parsed.filter((item): item is string => typeof item === 'string');
      }
    } catch (error) {
      onInvalid?.(column, raw, error);
    }
  }
  return result;
}
