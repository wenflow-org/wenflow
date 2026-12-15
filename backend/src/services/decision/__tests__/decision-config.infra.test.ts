/**
 * 决策模型配置迁移回归（2026-12-01）：
 *   `infraModels.decision` 是运行时真源；旧 `pluginProviders.decision` 只作迁移前回退。
 *
 * 重点锁三件事：
 * 1. 新配置已落库时，地址 / 模型 / 密钥都取新配置，不被旧插件值覆盖；
 * 2. 用户在新配置里清空 key 时，旧插件 key 不能复活；
 * 3. 新配置已配置 provider 时，顺序只走这一家（decision 不做链式降级）。
 */
const getInfraModelConfigSync = jest.fn();
const readPluginProviderField = jest.fn();
const readPluginProviderSecret = jest.fn();
const readPluginChannelOrder = jest.fn();

jest.mock('../../embedding/infra-config.service', () => ({
  getInfraModelConfigSync: (...args: unknown[]) => getInfraModelConfigSync(...args),
}));

jest.mock('../../plugins/plugin-providers.service', () => ({
  readPluginProviderField: (...args: unknown[]) => readPluginProviderField(...args),
  readPluginProviderSecret: (...args: unknown[]) => readPluginProviderSecret(...args),
  readPluginChannelOrder: (...args: unknown[]) => readPluginChannelOrder(...args),
}));

import { readStartLuxDecisionConfig } from '../providers/startlux';
import { readCustomDecisionConfig } from '../providers/custom';
import { resolveDecisionProviderOrder } from '../providers';

function runtime(
  decision: Record<string, unknown>,
  source: 'db' | 'env' = 'db',
) {
  return {
    decision: {
      provider: 'startlux',
      connectionMode: 'own',
      endpoint: '',
      model: '',
      models: [],
      labels: {},
      apiKeyEnv: 'STARTLUX_DECISION_API_KEY',
      timeoutMs: 8000,
      batchSize: null,
      dimensions: null,
      authStyle: 'bearer',
      apiKey: '',
      ...decision,
    },
    source,
  };
}

describe('决策模型：infraModels 优先于旧插件配置', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    readPluginProviderField.mockImplementation((_plugin: string, provider: string, key: string) => {
      if (key === 'url') return `https://legacy-${provider}.example/v1/systemone`;
      if (key === 'model') return `legacy-${provider}-model`;
      if (key === 'authStyle') return 'raw';
      return '';
    });
    readPluginProviderSecret.mockReturnValue('legacy-key');
    readPluginChannelOrder.mockReturnValue(['custom']);
  });

  it('StartLux：落库的新配置完全覆盖旧插件值', () => {
    getInfraModelConfigSync.mockReturnValue(runtime({
      provider: 'startlux',
      endpoint: 'https://infra.example/v1/systemone',
      model: 'infra-model',
      apiKey: 'infra-key',
    }));

    expect(readStartLuxDecisionConfig()).toEqual({
      url: 'https://infra.example/v1/systemone',
      model: 'infra-model',
      apiKey: 'infra-key',
    });
    expect(resolveDecisionProviderOrder()).toEqual(['startlux']);
  });

  it('自建端点：落库后没有 key 就保持无鉴权，不复活旧插件 key', () => {
    getInfraModelConfigSync.mockReturnValue(runtime({
      provider: 'custom',
      endpoint: 'http://127.0.0.1:9000/v1/systemone',
      model: 'laya',
      apiKey: '',
      authStyle: 'header',
      apiKeyEnv: 'DECISION_CUSTOM_API_KEY',
    }));

    expect(readCustomDecisionConfig()).toEqual({
      url: 'http://127.0.0.1:9000/v1/systemone',
      model: 'laya',
      apiKey: '',
      authStyle: 'header',
    });
    expect(resolveDecisionProviderOrder()).toEqual(['custom']);
  });

  it('未落库（source=env）且为空时，只回落内置默认，不再读旧插件配置', () => {
    getInfraModelConfigSync.mockReturnValue(runtime({
      provider: 'startlux',
      endpoint: '',
      model: '',
      apiKey: '',
    }, 'env'));

    expect(readStartLuxDecisionConfig()).toEqual({
      url: 'https://decision.startlux.com/v1/systemone',
      model: 'startlux-decision-27b-autothink',
      apiKey: '',
    });
    expect(resolveDecisionProviderOrder()).toEqual(['startlux']);
  });
});
