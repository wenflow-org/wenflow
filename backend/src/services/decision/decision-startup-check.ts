/**
 * 决策 provider 启动自检（2026-12-01）。
 *
 * 背景：决策通道在 2026-11-30 收敛为 startlux + custom，移除 alibaba / cloudflare /
 * venice / opencode。旧部署常见三种残留：
 *   1) .env 还写着 DECISION_PROVIDER=alibaba —— 运行时静默回落到 startlux；
 *   2) 平台里还存着旧 provider 顺序 —— hydrate 时被 normalizeOrder 静默丢掉；
 *   3) 旧 provider 的环境变量还有值 —— 运行时决策 provider 已经不再读取。
 * 三种情况下 decision-gate 都会 fail-open（资料质量闸门按放行处理），
 * 如果不主动提示，运营只会看到「质量闸门好像没生效」，很难定位到是密钥没迁。
 *
 * 因此启动时做一次**纯配置自检**：只读配置，不发起任何上游请求（避免拖慢启动/产生费用）。
 * 真正的连通性验证仍由 `npm run decision:check` 负责。
 */

import {
  IMPLEMENTED_DECISION_PROVIDERS,
  resolveDecisionProviderOrder,
} from './providers';
import {
  readPluginProviderField,
  readRawPluginChannelOrder,
} from '../plugin-providers.service';
import { getInfraModelConfigSync } from '../embedding/infra-config.service';
import { isDecisionConfigured, isDecisionEnabled } from './decision.service';

export type DecisionStartupState = 'ready' | 'not_configured' | 'disabled' | 'migration';

export interface DecisionStartupInspectionInput {
  disabled: boolean;
  configured: boolean;
  /** 运行时实际生效的顺序（已过滤未知 id，single 通道只留第一个） */
  providerOrder: readonly string[];
  /** 平台里原样保存的顺序（含已下线 provider；用于迁移提示） */
  storedOrder?: readonly string[];
  /** 当前生效 provider 的模型（仅用于日志，不参与判定） */
  activeModel?: string;
  env?: NodeJS.ProcessEnv;
}

export interface DecisionStartupInspection {
  state: DecisionStartupState;
  level: 'info' | 'warn';
  message: string;
  disabled: boolean;
  configured: boolean;
  providerOrder: string[];
  activeProvider: string | null;
  activeModel: string;
  /** DECISION_PROVIDER 里仍写着的已下线 provider */
  legacyProviders: string[];
  /** 平台保存顺序里仍存在的已下线 provider */
  savedLegacyProviders: string[];
  /** 目录里不存在 / 尚未实现的 provider id */
  unknownProviders: string[];
  /** 仍有值、但运行时决策 provider 已不再读取的旧环境变量（只报变量名，不输出值） */
  legacyEnvVars: string[];
}

const LEGACY_DECISION_PROVIDER_LABELS: Readonly<Record<string, string>> = {
  alibaba: '阿里云 MaaS',
  cloudflare: 'Cloudflare Workers AI',
  venice: 'Venice',
  opencode: 'OpenCode Zen',
  jev: '旧 JEV 通道',
};

/**
 * 2026-11-30 收敛前的决策 provider 环境变量。
 * 只用于启动提示：这些变量仍有值不代表配置可用，运行时决策 provider 已经不读它们（离线评测脚本除外）。
 */
const LEGACY_DECISION_ENV_VARS: readonly string[] = [
  'DASHSCOPE_API_KEY',
  'DASHSCOPE_DECISION_URL',
  'DASHSCOPE_DECISION_MODEL',
  'CF_ACCOUNT_ID',
  'CF_ACCT',
  'CF_TOKEN',
  'CF_AI_BASE_URL',
  'CF_DECISION_MODEL',
  'VENICE_API_KEY',
  'VENICE_DECISION_URL',
  'VENICE_DECISION_MODEL',
  'SYSTEMONE_BASE_URL',
  'SYSTEMONE_API_KEY',
  'SYSTEMONE_MODEL',
  'JEV_API_KEY',
  'JEV_DECISION_URL',
  'JEV_DECISION_MODEL',
];

const IMPLEMENTED = new Set<string>(IMPLEMENTED_DECISION_PROVIDERS);
const LEGACY = new Set(Object.keys(LEGACY_DECISION_PROVIDER_LABELS));

function unique(values: readonly string[]): string[] {
  return [...new Set(values.filter(Boolean))];
}

function providerTokens(raw: unknown): string[] {
  if (typeof raw !== 'string') return [];
  return raw
    .split(',')
    .map((id) => id.trim().toLowerCase())
    .filter(Boolean);
}

function describeLegacyProviders(ids: readonly string[]): string {
  return ids
    .map((id) => (LEGACY_DECISION_PROVIDER_LABELS[id] ? `${LEGACY_DECISION_PROVIDER_LABELS[id]}（${id}）` : id))
    .join('、');
}

function readLegacyEnvVars(env: NodeJS.ProcessEnv): string[] {
  const found: string[] = [];
  for (const key of LEGACY_DECISION_ENV_VARS) {
    const value = env[key];
    if (typeof value === 'string' && value.trim()) found.push(key);
  }
  return found;
}

const MIGRATION_GUIDE =
  '2026-11-30 起决策通道只支持 startlux（默认，StartLux Decision）与 custom（自建 SystemOne 兼容端点）；' +
  '旧 provider 已下线，运行时决策 provider 不再读取对应环境变量（离线评测脚本除外）。请把 DECISION_PROVIDER 改为 startlux 或 custom，' +
  '并在管理台「模型与接入 → 接入与模型 → 基础设施模型 → 决策模型」或 .env 迁好密钥；改完运行 npm run decision:check 验证。';

const CONFIGURE_GUIDE =
  '配置方式：① 管理台「模型与接入 → 接入与模型 → 基础设施模型 → 决策模型」填 StartLux 密钥；' +
  '② .env 设置 STARTLUX_DECISION_API_KEY（控制台 https://decision.startlux.com/portal/api-keys）；' +
  '③ 自建 SystemOne 兼容端点设置 DECISION_CUSTOM_URL。改完运行 npm run decision:check 验证。';

export function inspectDecisionStartup(input: DecisionStartupInspectionInput): DecisionStartupInspection {
  const env = input.env ?? process.env;
  const providerOrder = unique(input.providerOrder.map((id) => String(id).trim().toLowerCase()));
  const activeProvider = providerOrder[0] ?? null;

  const envTokens = providerTokens(env.DECISION_PROVIDER);
  const storedTokens = unique((input.storedOrder ?? []).map((id) => String(id).trim().toLowerCase()));

  const legacyProviders = unique(envTokens.filter((id) => LEGACY.has(id) && !IMPLEMENTED.has(id)));
  const savedLegacyProviders = unique(storedTokens.filter((id) => LEGACY.has(id) && !IMPLEMENTED.has(id)));
  const unknownProviders = unique([
    ...envTokens.filter((id) => !IMPLEMENTED.has(id) && !LEGACY.has(id)),
    ...storedTokens.filter((id) => !IMPLEMENTED.has(id) && !LEGACY.has(id)),
  ]);
  const legacyEnvVars = readLegacyEnvVars(env);

  const hasMigration =
    legacyProviders.length > 0 ||
    savedLegacyProviders.length > 0 ||
    unknownProviders.length > 0 ||
    legacyEnvVars.length > 0;

  let state: DecisionStartupState;
  let level: 'info' | 'warn';
  let message: string;

  if (hasMigration) {
    state = 'migration';
    level = 'warn';
    const parts = ['检测到旧决策配置：'];
    if (legacyProviders.length) {
      parts.push(`DECISION_PROVIDER 仍指向已下线 provider：${describeLegacyProviders(legacyProviders)}。`);
    }
    if (savedLegacyProviders.length) {
      parts.push(`平台保存的决策顺序仍含已下线 provider：${describeLegacyProviders(savedLegacyProviders)}（已自动忽略）。`);
    }
    if (unknownProviders.length) {
      parts.push(`DECISION_PROVIDER / 平台顺序含未实现值：${unknownProviders.join('、')}（运行时已忽略）。`);
    }
    if (legacyEnvVars.length) {
      parts.push(`以下旧环境变量仍有值，但运行时决策 provider 已不再读取（离线评测脚本可能仍用）：${legacyEnvVars.join('、')}（值未输出）。`);
    }
    parts.push(MIGRATION_GUIDE);
    if (input.disabled) {
      parts.push('当前决策能力已停用（DECISION_DISABLED=1），decision-gate 调用会 fail-open。');
    } else if (!input.configured) {
      parts.push('当前决策 provider 仍未配置，decision-gate 会 fail-open（资料质量闸门按放行处理）。');
    } else {
      parts.push(`当前已按 ${providerOrder.join(' → ') || '默认'} 配置可用；清理旧配置后建议再跑一次决策冒烟。`);
    }
    message = parts.join('');
  } else if (input.disabled) {
    state = 'disabled';
    level = 'info';
    message =
      '决策能力已停用（DECISION_DISABLED=1）：decision-gate 调用会 fail-open，资料质量闸门按放行处理。' +
      '如需恢复，去掉该变量并配置 startlux / custom。';
  } else if (!input.configured) {
    state = 'not_configured';
    level = 'warn';
    message =
      `决策 provider 未配置（当前顺序 ${providerOrder.join(' → ') || '（空）'}）：` +
      `decision-gate 会 fail-open（资料质量闸门按放行处理）。${CONFIGURE_GUIDE}`;
  } else {
    state = 'ready';
    level = 'info';
    const modelText = input.activeModel ? `（模型 ${input.activeModel}）` : '';
    message =
      `决策 provider 就绪：${activeProvider ?? '未知'}${modelText}。` +
      '启动自检只校验配置，不发起上游请求；连通性验证请运行 npm run decision:check。';
  }

  return {
    state,
    level,
    message,
    disabled: input.disabled,
    configured: input.configured,
    providerOrder,
    activeProvider,
    activeModel: input.activeModel ?? '',
    legacyProviders,
    savedLegacyProviders,
    unknownProviders,
    legacyEnvVars,
  };
}

function readActiveModel(provider: string | null): string {
  // 新平台模型能力是运行时真源；旧插件字段只作迁移前回退。
  const infra = getInfraModelConfigSync().decision;
  if (provider && infra.provider === provider && infra.model) return infra.model;
  if (provider === 'startlux') return readPluginProviderField('decision', 'startlux', 'model');
  if (provider === 'custom') return readPluginProviderField('decision', 'custom', 'model');
  return '';
}

/** 读取运行时真实状态并做自检（同步；启动阶段调用，不触网）。 */
export function collectDecisionStartupInspection(env: NodeJS.ProcessEnv = process.env): DecisionStartupInspection {
  const providerOrder = resolveDecisionProviderOrder();
  return inspectDecisionStartup({
    disabled: !isDecisionEnabled(),
    configured: isDecisionConfigured(),
    providerOrder,
    storedOrder: readRawPluginChannelOrder('decision', 'decision'),
    activeModel: readActiveModel(providerOrder[0] ?? null),
    env,
  });
}

export interface DecisionStartupLogMeta {
  state: DecisionStartupState;
  configured: boolean;
  disabled: boolean;
  providerOrder: string[];
  legacyProviders: string[];
  savedLegacyProviders: string[];
  unknownProviders: string[];
  legacyEnvVars: string[];
}

export function decisionStartupLogMeta(inspection: DecisionStartupInspection): DecisionStartupLogMeta {
  return {
    state: inspection.state,
    configured: inspection.configured,
    disabled: inspection.disabled,
    providerOrder: inspection.providerOrder,
    legacyProviders: inspection.legacyProviders,
    savedLegacyProviders: inspection.savedLegacyProviders,
    unknownProviders: inspection.unknownProviders,
    legacyEnvVars: inspection.legacyEnvVars,
  };
}
