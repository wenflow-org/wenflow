/**
 * 插件外部服务配置的运行时快照（纯读侧，无 IO）。
 *
 * `services/plugins/plugin-providers.service.ts` 负责水合/保存并写入本模块的快照；
 * 搜索 / 抓取 provider 在请求路径上同步读取这里暴露的 getter，
 * 避免 `fetch/search -> plugins` 的跨领域运行时依赖。
 */
import {
  getPluginConfigDef,
  getProviderDef,
  type PluginConfigDef,
  type PluginConfigId,
  type PluginProviderDef,
  type PluginProviderField,
} from '../config/plugin-providers';

export interface RuntimeProvider {
  /** 平台设置里保存的非密钥字段 */
  fields: Record<string, string>;
  apiKey: string;
  keySource: 'db' | 'env' | 'none';
  keyHint: string | null;
}

export type RuntimeConfig = Record<string, Record<string, RuntimeProvider>>;
/** pluginId → channelId → provider 顺序（已按已知 provider 过滤） */
export type StoredOrders = Record<string, Record<string, string[]>>;

let runtime: RuntimeConfig | null = null;
/** 平台里保存的通道顺序（未水合时为空对象 → 各读取处回落环境变量/默认，行为与旧版一致） */
let runtimeOrders: StoredOrders = {};
/**
 * 平台里原样保存的通道顺序（含已下线 provider）。
 *
 * 只给启动迁移自检用：hydrate 时 `normalizeOrder` 会把未知 provider 丢掉，
 * 若只看 runtimeOrders，「旧版本保存过 alibaba」与「从未配置」长得一模一样。
 */
let runtimeRawOrders: StoredOrders = {};

export function getPluginProviderRuntime(): RuntimeConfig | null {
  return runtime;
}

export function setPluginProviderRuntimeState(next: {
  runtime: RuntimeConfig | null;
  orders: StoredOrders;
  rawOrders: StoredOrders;
}): void {
  runtime = next.runtime;
  runtimeOrders = next.orders;
  runtimeRawOrders = next.rawOrders;
}

export function envFirst(names: readonly string[]): string {
  for (const name of names) {
    const value = String(process.env[name] || '').trim();
    if (value) return value;
  }
  return '';
}

export function secretFieldOf(provider: PluginProviderDef): PluginProviderField | null {
  return provider.fields.find((field) => field.secret) ?? null;
}

export function effectiveField(pluginId: string, provider: PluginProviderDef, field: PluginProviderField): string {
  // 内置字段（联网三家上游地址）由代码写死：平台存档不再参与，只留环境变量这一层逃生口。
  if (!field.builtin) {
    const stored = runtime?.[pluginId]?.[provider.id]?.fields?.[field.key];
    if (stored) return stored;
  }
  return envFirst(field.env) || field.fallback || '';
}

/** 运行时读非密钥字段：平台配置 → 环境变量 → 默认值 */
export function readPluginProviderField(
  pluginId: PluginConfigId,
  providerId: string,
  fieldKey: string
): string {
  const provider = getProviderDef(pluginId, providerId);
  const field = provider?.fields.find((f) => f.key === fieldKey);
  if (!provider || !field) return '';
  return effectiveField(pluginId, provider, field);
}

/** 运行时读密钥：平台密文 → 环境变量 → provider 默认（如 opencode 的 public） */
export function readPluginProviderSecret(
  pluginId: PluginConfigId,
  providerId: string,
  envOverride?: readonly string[]
): string {
  const cached = runtime?.[pluginId]?.[providerId];
  if (cached?.apiKey && cached.keySource === 'db') return cached.apiKey;
  const provider = getProviderDef(pluginId, providerId);
  const secretField = provider ? secretFieldOf(provider) : null;
  if (!secretField) return '';
  // 同一 provider 的不同通道可能各有偏好的环境变量（如 TinyFish 的搜索 / 抓取 key）
  if (envOverride?.length) {
    const preferred = envFirst(envOverride);
    if (preferred) return preferred;
  }
  return cached?.apiKey || envFirst(secretField.env) || secretField.fallback || '';
}

export function resolveOrder(
  plugin: PluginConfigDef,
  channel: PluginConfigDef['channels'][number],
): string[] {
  // 固定顺序的通道（联网搜索 / 抓取）不受平台存档与环境变量影响：顺序就是代码里那一行。
  if (channel.orderFixed) return [...channel.defaultOrder];
  const stored = runtimeOrders[plugin.id]?.[channel.id];
  const known = new Set(plugin.providers.map((p) => p.id));
  const raw = String(process.env[channel.orderEnv] || '').trim();
  const envOrder = raw
    ? raw
        .split(',')
        .map((id) => id.trim().toLowerCase())
        .filter((id) => known.has(id))
    : [];
  const resolved = (stored?.length ? [...stored] : (envOrder.length ? envOrder : [...channel.defaultOrder]));
  /* 不做链式降级的通道（搜索 / 决策 2026-11-10，抓取 2026-12-18）：只留第一个。
     这样调用侧拿到的顺序长度恒为 1，失败即报错，不会再自动换下一家。 */
  return channel.single ? resolved.slice(0, 1) : resolved;
}

/**
 * 运行时读取某通道的 provider 顺序（同步：搜索/抓取的请求路径上直接调）。
 * 优先级：平台保存的顺序 → 通道环境变量 → 目录默认。
 */
export function readPluginChannelOrder(pluginId: PluginConfigId, channelId: string): string[] {
  const plugin = getPluginConfigDef(pluginId);
  const channel = plugin.channels.find((c) => c.id === channelId);
  if (!channel) return [];
  return resolveOrder(plugin, channel);
}

/**
 * 读取平台里**原样保存**的通道顺序（不做已知 provider 过滤）。
 *
 * 启动迁移自检专用：旧版本可能把 alibaba / cloudflare 等已下线 provider 存在
 * `pluginProviderOrders` 里；hydrate 会静默丢弃它们，运行时看起来像「从未配置」。
 * 这里把原值取出来，让启动日志能明确提示「平台里还存着旧通道」。
 */
export function readRawPluginChannelOrder(pluginId: PluginConfigId, channelId: string): string[] {
  const raw = runtimeRawOrders[pluginId]?.[channelId];
  if (!Array.isArray(raw)) return [];
  return raw
    .map((id) => String(id ?? '').trim().toLowerCase())
    .filter(Boolean);
}
