export interface ModelPreflightTargetResult {
  targetKey: string;
  endpoint: string;
  model: string;
  providerId: string;
  ok: boolean;
  statusCode: number | null;
  errorCode: string | null;
  errorMessage: string | null;
  latencyMs: number;
  skillCount: number;
}

export interface ModelPreflightSkillResult {
  skillId: string;
  agentId: string | null;
  model: string | null;
  endpoint: string | null;
  providerId: string | null;
  modelExplicit: boolean;
  ok: boolean;
  status: 'ok' | 'probe_failed' | 'config_error';
  errorCode: string | null;
  errorMessage: string | null;
  latencyMs: number | null;
}

export interface ModelPreflightReport {
  checkedAt: string;
  summary: {
    totalSkills: number;
    okSkills: number;
    failedSkills: number;
    uniqueTargets: number;
    totalDurationMs: number;
  };
  targets: ModelPreflightTargetResult[];
  skills: ModelPreflightSkillResult[];
}
