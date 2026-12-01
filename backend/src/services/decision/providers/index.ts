/**
 * 决策 provider 注册表（顺序即降级链）。
 *
 * 2026-11-30：阿里云 MaaS / Cloudflare Workers AI / Venice / OpenCode Zen 全部下线，
 * 统一使用 StartLux Decision（SystemOne 兼容端点）；custom 保留为自建部署逃生口。
 */

import type { DecisionProvider, DecisionProviderId } from '../types';
import { readPluginChannelOrder } from '../../plugin-providers.service';
import { getInfraModelConfigSync } from '../../embedding/infra-config.service';
import { StartLuxDecisionProvider } from './startlux';
import { CustomDecisionProvider } from './custom';

export const IMPLEMENTED_DECISION_PROVIDERS: readonly DecisionProviderId[] = [
  'startlux',
  'custom',
];

export const DEFAULT_DECISION_PROVIDER_ORDER: readonly DecisionProviderId[] = ['startlux'];

export function createDecisionProviders(): Record<DecisionProviderId, DecisionProvider> {
  return {
    startlux: new StartLuxDecisionProvider(),
    custom: new CustomDecisionProvider(),
  };
}

/**
 * 优先级：`infraModels.decision`（新真源）→ 旧插件通道顺序 → 默认。
 * decision 不做链式降级：新配置可用时只返回选中的那一家。
 */
export function resolveDecisionProviderOrder(): DecisionProviderId[] {
  const runtime = getInfraModelConfigSync();
  const infra = runtime.decision;
  if (infra.endpoint && (infra.provider === 'custom' || infra.apiKey)) {
    return [infra.provider === 'custom' ? 'custom' : 'startlux'];
  }
  // 一旦新配置已落库（source === 'db'），禁止回退读取旧 pluginProviders，避免清空新 key 后复活旧端点。
  if (runtime.source === 'db') {
    return [];
  }
  const configured = readPluginChannelOrder('decision', 'decision').filter(
    (id): id is DecisionProviderId => IMPLEMENTED_DECISION_PROVIDERS.includes(id as DecisionProviderId)
  );
  if (configured.length) return configured;
  return [...DEFAULT_DECISION_PROVIDER_ORDER];
}
