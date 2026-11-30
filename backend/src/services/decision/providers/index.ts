/**
 * 决策 provider 注册表（顺序即降级链）。
 *
 * 2026-11-30：阿里云 MaaS / Cloudflare Workers AI / Venice / OpenCode Zen 全部下线，
 * 统一使用 StartLux Decision（SystemOne 兼容端点）；custom 保留为自建部署逃生口。
 */

import type { DecisionProvider, DecisionProviderId } from '../types';
import { readPluginChannelOrder } from '../../plugin-providers.service';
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

/** 优先级：平台保存的顺序 → 环境变量 → 默认（与联网两通道同判例） */
export function resolveDecisionProviderOrder(): DecisionProviderId[] {
  const configured = readPluginChannelOrder('decision', 'decision').filter(
    (id): id is DecisionProviderId => IMPLEMENTED_DECISION_PROVIDERS.includes(id as DecisionProviderId)
  );
  if (configured.length) return configured;
  return [...DEFAULT_DECISION_PROVIDER_ORDER];
}
