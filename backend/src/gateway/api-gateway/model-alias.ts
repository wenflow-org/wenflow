/**
 * 别名解析（逻辑名 → 具体部署）。
 *
 * 设计依据：doc/architecture/MODEL_GATEWAY_DESIGN.md §4.2 / §4.4
 * - 业务只认别名（chat / reasoning / light），绑定由模型层决定 → 「一处切模型」
 * - `requireThinking` 时按能力过滤（`require_parameters` 思路）：只选支持思考的成员；
 *   若没有成员支持，则降级为第一位成员并标记 `degraded`
 *   （请求侧由 thinking-policy 自动裁掉不支持的字段，不会发错参数）
 *
 * 纯函数，不访问 DB。
 */
import { getModelAliasMembers, getModelDefinition, isModelAlias } from '../../config/models.config';
import { PLATFORM_ALIAS_NAMES } from '../../config/platform-alias-overrides';

/** 平台约定的逻辑别名名（即使注册表里没有声明，也应按「别名」处理，而不是当作字面模型 id）。 */
export const PLATFORM_MODEL_ALIASES = PLATFORM_ALIAS_NAMES;

/** 值是否为平台逻辑别名（大小写不敏感）；用于别名缺失时回落默认模型。 */
export function isPlatformModelAlias(value: string): boolean {
  return (PLATFORM_MODEL_ALIASES as readonly string[]).includes(String(value || '').trim().toLowerCase());
}

export interface AliasSelection {
  alias: string;
  /** 选中的具体模型 id */
  model: string;
  /** 该别名的全部可用成员（声明顺序） */
  members: string[];
  /** 是否因能力不匹配而降级（true = 选中成员不满足 requireThinking） */
  degraded: boolean;
}

export interface SelectModelForAliasOptions {
  /** DB 覆盖：别名 → 模型 id 列表（platform_api_configs.chatModels 等） */
  overrides?: Record<string, string[] | null | undefined> | null;
  /** 本次请求是否必须支持思考 */
  requireThinking?: boolean;
}

export interface ResolveConfiguredModelResult {
  model: string;
  /** 配置值是无法解析的平台别名时为原值（调用方据此告警；model 已回落 inheritedModel）。 */
  unresolvedAlias?: string;
}

/**
 * 把 Skill 配置里的模型值落到最终模型：
 * - 空值 → 继承当前默认路由；
 * - 别名可解析 → 用展开后的成员；
 * - 别名在当前目录缺失/成员全部失效 → 回落 inheritedModel，并标记 unresolvedAlias；
 * - 非别名（含未注册的字面 id）→ 原样透传，由上游/护栏给出明确错误。
 */
export function resolveConfiguredModel(
  configured: string | null | undefined,
  inheritedModel: string,
  overrides?: Record<string, string[] | null | undefined> | null
): ResolveConfiguredModelResult {
  const value = String(configured || '').trim();
  if (!value) return { model: inheritedModel };
  const selected = selectModelForAlias(value, { overrides });
  if (selected) return { model: selected.model };
  if (isPlatformModelAlias(value)) return { model: inheritedModel, unresolvedAlias: value };
  return { model: value };
}

/**
 * 把配置里的模型字符串解析为具体模型。
 * 非别名（具体模型 id / 未知值）返回 null，由调用方原样使用。
 */
export function selectModelForAlias(
  value: string,
  options: SelectModelForAliasOptions = {}
): AliasSelection | null {
  const alias = String(value || '').trim().toLowerCase();
  if (!alias || !isModelAlias(alias)) return null;

  const members = getModelAliasMembers(alias, options.overrides);
  if (!members.length) return null;

  if (options.requireThinking) {
    const capable = members.find((id) => getModelDefinition(id)?.supportsThinking);
    if (capable) return { alias, model: capable, members, degraded: false };
    return { alias, model: members[0], members, degraded: true };
  }

  return { alias, model: members[0], members, degraded: false };
}
