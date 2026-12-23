import { checkIsAdmin } from '../../services/admin/admin-access.service';
import {
  getMonitoringGroupMappings,
  isManifestAgent
} from '../../services/agents/agent-manifest.service';

export const AGENT_NAME_TO_IDS: Record<string, string[]> = getMonitoringGroupMappings();

export const MONITORED_AGENT_ORDER = [
  'RequirementCollection',
  'PathPlanning',
  'LearnerOrchestration',
  'Teaching',
  'TeachingOrchestration',
  'LearningCompanion',
  'SessionWrapup'
];

export const AGENT_ID_TO_NAME = Object.entries(AGENT_NAME_TO_IDS).reduce((acc, [name, ids]) => {
  for (const id of ids) {
    acc[id] = name;
  }
  return acc;
}, {} as Record<string, string>);

export const inferRuntimeRole = (agentId: string, type?: string | null) => {
  const typeText = String(type || '').toLowerCase();
  if (agentId.startsWith('skill:')) return 'skill';
  if (isManifestAgent(agentId)) return 'agent';
  if (typeText.includes('skill')) return 'skill';
  if (typeText.includes('agent')) return 'agent';
  if (agentId.endsWith('-agent')) return 'agent';
  return 'skill';
};

export const ensureAdmin = checkIsAdmin;

export const parseLogMetadata = (metadata: string | null): Record<string, unknown> => {
  if (!metadata) return {};
  try {
    const parsed: unknown = JSON.parse(metadata);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {};
  } catch {
    return {};
  }
};

export function errorMessageOf(error: unknown, fallback: string): string {
  if (error && typeof error === 'object') {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string' && message) return message;
  }
  return fallback;
}

export interface TopologyNode {
  id: string;
  type: 'agent' | 'skill';
  label: string;
  description?: string | null;
  monitoringGroup?: string | null;
  memberCount?: number;
  category?: string | null;
  parentAgentId?: string;
  ioContractVersion?: string | null;
  noPromptFile?: boolean;
  modelConfig?: Record<string, unknown> | null;
}

export interface TopologyEdge {
  id: string;
  source: string;
  target: string;
  type: 'membership';
}

/** attempt.metadata 里的思考 token（2026-12-01）：缺失/非法一律 null，前端显示为「未记录」。 */
export function readAttemptReasoningTokens(metadata: string | null): number | null {
  const parsed = parseLogMetadata(metadata);
  const value = parsed?.reasoningTokens;
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/**
 * 服务端截断日志详情大字段（input/output）。
 * 前端 live.ts fetchLogDetail 已按 4000 字符二次兜底截断；后端先截断避免全量传输。
 * 截断后含标记总长 ≤ 4000，不会触发前端二次截断标记。
 */
export const truncateLogPayload = (value: string | null, limit = 4000): { value: string | null; truncated: boolean } => {
  if (!value || value.length <= limit) return { value, truncated: false };
  const marker = `\n…（已截断，共 ${value.length} 字符）`;
  const keep = Math.max(1, limit - marker.length);
  return { value: value.slice(0, keep) + marker, truncated: true };
};

export const isPathGenerationFlowEventMetadata = (metadata: string | null): boolean => {
  const parsed = parseLogMetadata(metadata);
  return parsed.eventType === 'path-generation-stage';
};

export const platformLogsDeps = {
  ensureAdmin,
  parseLogMetadata,
  readAttemptReasoningTokens,
  truncateLogPayload,
  isPathGenerationFlowEventMetadata,
  inferRuntimeRole,
  AGENT_ID_TO_NAME,
  AGENT_NAME_TO_IDS,
  MONITORED_AGENT_ORDER
};
