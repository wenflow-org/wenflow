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

import {
  DEFAULT_DECISION_MODEL,
  DEFAULT_DECISION_URL,
} from '../../embedding/infra-config';
import { getInfraModelConfigSync } from '../../embedding/infra-config.service';
import type { DecisionCallOptions, DecisionProvider, DecisionProviderResult, DecisionRequest } from '../types';
import { postDecision } from './shared';

export interface StartLuxDecisionConfig {
  url: string;
  apiKey: string;
  model: string;
}

/**
 * 运行时真源：`infraModels.decision`（provider = startlux）。
 */
export function readStartLuxDecisionConfig(): StartLuxDecisionConfig {
  const runtime = getInfraModelConfigSync();
  const infra = runtime.decision;
  const active = infra.provider === 'startlux';
  const authoritative = active && runtime.source === 'db';
  return {
    url: authoritative
      ? infra.endpoint
      : (active ? infra.endpoint : '') || DEFAULT_DECISION_URL,
    apiKey: authoritative
      ? infra.apiKey
      : (active ? infra.apiKey : ''),
    model: authoritative
      ? infra.model
      : (active ? infra.model : '') || DEFAULT_DECISION_MODEL,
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
