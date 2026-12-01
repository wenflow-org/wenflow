/**
 * 决策 provider 启动自检（P1-3）。
 *
 * 守卫四件事：
 * 1. 未配置时启动日志必须给出可执行配置路径（否则 decision-gate fail-open 完全静默）；
 * 2. 旧 provider / 旧环境变量 / 平台旧顺序必须报迁移提示，且不输出密钥值；
 * 3. DECISION_DISABLED=1 是主动停用，不应误报「未配置」；
 * 4. 自检只读配置，不发起任何上游请求。
 */

jest.mock('../decision.service', () => ({
  isDecisionEnabled: jest.fn(),
  isDecisionConfigured: jest.fn(),
}));
jest.mock('../providers', () => ({
  IMPLEMENTED_DECISION_PROVIDERS: ['startlux', 'custom'],
  resolveDecisionProviderOrder: jest.fn(),
}));
jest.mock('../../plugin-providers.service', () => ({
  readRawPluginChannelOrder: jest.fn(),
  readPluginProviderField: jest.fn(),
}));
jest.mock('../../embedding/infra-config.service', () => ({
  getInfraModelConfigSync: jest.fn(),
}));

import { isDecisionConfigured, isDecisionEnabled } from '../decision.service';
import { resolveDecisionProviderOrder } from '../providers';
import { readPluginProviderField, readRawPluginChannelOrder } from '../../plugin-providers.service';
import { getInfraModelConfigSync } from '../../embedding/infra-config.service';
import { collectDecisionStartupInspection, inspectDecisionStartup } from '../decision-startup-check';

const mockEnabled = isDecisionEnabled as jest.Mock;
const mockConfigured = isDecisionConfigured as jest.Mock;
const mockOrder = resolveDecisionProviderOrder as jest.Mock;
const mockRawOrder = readRawPluginChannelOrder as jest.Mock;
const mockField = readPluginProviderField as jest.Mock;
const mockInfra = getInfraModelConfigSync as jest.Mock;

beforeEach(() => {
  jest.clearAllMocks();
  mockEnabled.mockReturnValue(true);
  mockConfigured.mockReturnValue(true);
  mockOrder.mockReturnValue(['startlux']);
  mockRawOrder.mockReturnValue([]);
  mockField.mockReturnValue('legacy-model');
  mockInfra.mockReturnValue({
    decision: { provider: 'startlux', model: 'startlux-decision-27b-autothink' },
    source: 'db',
  });
});

describe('inspectDecisionStartup', () => {
  it('已配置：info 就绪，明确自检不触网', () => {
    const res = inspectDecisionStartup({
      disabled: false,
      configured: true,
      providerOrder: ['startlux'],
      activeModel: 'startlux-decision-27b-autothink',
      env: {},
    });

    expect(res.state).toBe('ready');
    expect(res.level).toBe('info');
    expect(res.message).toContain('决策 provider 就绪：startlux');
    expect(res.message).toContain('startlux-decision-27b-autothink');
    expect(res.message).toContain('不发起上游请求');
    expect(res.message).toContain('npm run decision:check');
  });

  it('未配置：warn 并给出管理台 / 环境变量 / 自建端点三条路径', () => {
    const res = inspectDecisionStartup({
      disabled: false,
      configured: false,
      providerOrder: ['startlux'],
      env: {},
    });

    expect(res.state).toBe('not_configured');
    expect(res.level).toBe('warn');
    expect(res.message).toContain('决策 provider 未配置');
    expect(res.message).toContain('fail-open');
    expect(res.message).toContain('基础设施模型 → 决策模型');
    expect(res.message).toContain('STARTLUX_DECISION_API_KEY');
    expect(res.message).toContain('DECISION_CUSTOM_URL');
    expect(res.message).toContain('npm run decision:check');
  });

  it('主动停用：info 说明 fail-open，不误报未配置', () => {
    const res = inspectDecisionStartup({
      disabled: true,
      configured: false,
      providerOrder: ['startlux'],
      env: {},
    });

    expect(res.state).toBe('disabled');
    expect(res.level).toBe('info');
    expect(res.message).toContain('DECISION_DISABLED=1');
    expect(res.message).toContain('fail-open');
    expect(res.message).not.toContain('决策 provider 未配置');
  });

  it('旧 provider + 平台旧顺序：报迁移，并说明平台旧顺序已被忽略', () => {
    const res = inspectDecisionStartup({
      disabled: false,
      configured: true,
      providerOrder: ['startlux'],
      storedOrder: ['cloudflare'],
      env: { DECISION_PROVIDER: 'alibaba' },
    });

    expect(res.state).toBe('migration');
    expect(res.level).toBe('warn');
    expect(res.legacyProviders).toEqual(['alibaba']);
    expect(res.savedLegacyProviders).toEqual(['cloudflare']);
    expect(res.message).toContain('阿里云 MaaS（alibaba）');
    expect(res.message).toContain('Cloudflare Workers AI（cloudflare）');
    expect(res.message).toContain('已自动忽略');
    expect(res.message).toContain('只支持 startlux');
    expect(res.message).toContain('custom');
  });

  it('旧环境变量：只报变量名，不把值写进日志', () => {
    const res = inspectDecisionStartup({
      disabled: false,
      configured: true,
      providerOrder: ['startlux'],
      env: {
        DECISION_PROVIDER: 'startlux',
        DASHSCOPE_API_KEY: 'sk-secret-value',
        VENICE_API_KEY: '   ',
        SYSTEMONE_API_KEY: 'public',
      },
    });

    expect(res.state).toBe('migration');
    expect(res.legacyEnvVars).toEqual(['DASHSCOPE_API_KEY', 'SYSTEMONE_API_KEY']);
    expect(res.message).toContain('DASHSCOPE_API_KEY');
    expect(res.message).toContain('值未输出');
    expect(res.message).not.toContain('sk-secret-value');
    expect(JSON.stringify(res)).not.toContain('sk-secret-value');
  });

  it('未知 provider：报未实现值并说明运行时已忽略', () => {
    const res = inspectDecisionStartup({
      disabled: false,
      configured: false,
      providerOrder: ['startlux'],
      env: { DECISION_PROVIDER: 'bing' },
    });

    expect(res.state).toBe('migration');
    expect(res.unknownProviders).toEqual(['bing']);
    expect(res.message).toContain('未实现值：bing');
    expect(res.message).toContain('运行时已忽略');
    expect(res.message).toContain('当前决策 provider 仍未配置');
  });

  it('停用 + 旧配置：迁移提示优先，同时保留停用说明', () => {
    const res = inspectDecisionStartup({
      disabled: true,
      configured: true,
      providerOrder: ['startlux'],
      env: { DECISION_PROVIDER: 'opencode' },
    });

    expect(res.state).toBe('migration');
    expect(res.level).toBe('warn');
    expect(res.message).toContain('OpenCode Zen（opencode）');
    expect(res.message).toContain('DECISION_DISABLED=1');
  });
});

describe('collectDecisionStartupInspection', () => {
  it('从运行时顺序、平台原样顺序与当前模型汇总状态', () => {
    mockOrder.mockReturnValue(['custom']);
    mockRawOrder.mockReturnValue(['venice']);
    mockInfra.mockReturnValue({
      decision: { provider: 'custom', model: 'laya-systemone' },
      source: 'db',
    });

    const res = collectDecisionStartupInspection({ DECISION_PROVIDER: 'venice' });

    expect(mockRawOrder).toHaveBeenCalledWith('decision', 'decision');
    expect(res.activeProvider).toBe('custom');
    expect(res.activeModel).toBe('laya-systemone');
    expect(res.savedLegacyProviders).toEqual(['venice']);
    expect(res.legacyProviders).toEqual(['venice']);
    expect(res.state).toBe('migration');
  });
});
