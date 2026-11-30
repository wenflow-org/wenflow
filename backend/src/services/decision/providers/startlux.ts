/**
 * StartLux Decision 的 SystemOne provider。
 *
 * 端点：POST https://decision.startlux.com/v1/systemone
 * 鉴权：Authorization: Bearer <API Key>
 * 模型：startlux-decision-27b-autothink / startlux-decision-4b-autothink
 *
 * 上游只做选择/概率/评分，不生成对话文本。请求体不接受 `question` 字段，
 * 问题文本统一走 `instructions`（见 shared.postDecision 的 questionMode）。
 */

import { readPluginProviderField, readPluginProviderSecret } from '../../plugin-providers.service';
import type { DecisionCallOptions, DecisionProvider, DecisionProviderResult, DecisionRequest } from '../types';
import { postDecision } from './shared';

const DEFAULT_URL = 'https://decision.startlux.com/v1/systemone';
const DEFAULT_MODEL = 'startlux-decision-27b-autothink';

export interface StartLuxDecisionConfig {
  url: string;
  apiKey: string;
  model: string;
}

export function readStartLuxDecisionConfig(): StartLuxDecisionConfig {
  return {
    url: readPluginProviderField('decision', 'startlux', 'url') || DEFAULT_URL,
    apiKey: readPluginProviderSecret('decision', 'startlux'),
    model: readPluginProviderField('decision', 'startlux', 'model') || DEFAULT_MODEL,
  };
}

export class StartLuxDecisionProvider implements DecisionProvider {
  readonly id = 'startlux' as const;
  private readonly config: StartLuxDecisionConfig;

  constructor(config: StartLuxDecisionConfig = readStartLuxDecisionConfig()) {
    this.config = config;
  }

  isConfigured(): boolean {
    return Boolean(this.config.url) && Boolean(this.config.apiKey);
  }

  async decide(request: DecisionRequest, options: DecisionCallOptions = {}): Promise<DecisionProviderResult> {
    return postDecision(
      {
        url: this.config.url,
        headers: { Authorization: `Bearer ${this.config.apiKey}` },
        model: request.model || this.config.model,
        timeoutMs: options.timeoutMs,
        signal: options.signal,
        questionMode: 'instructions',
      },
      request
    );
  }
}
