import { runModelRegistryPreflight, type PreflightProbeInput } from '../model-preflight.service';
import systemPrisma from '../../../config/system-database';
import { getAgentOfSkill, listAgentManifest } from '../../../core/agent-manifest';
import { getAPIGateway } from '../../../gateway/api-gateway';

jest.mock('../../../config/system-database', () => ({
  __esModule: true,
  default: {
    skill_model_configs: {
      findMany: jest.fn(),
    },
  },
}));

jest.mock('../../../core/agent-manifest', () => ({
  listAgentManifest: jest.fn(),
  getAgentOfSkill: jest.fn(),
}));

jest.mock('../../../gateway/api-gateway', () => ({
  getAPIGateway: jest.fn(),
}));

describe('runModelRegistryPreflight', () => {
  const secretKeyA = 'test-fake-cred-alpha-0001';
  const secretKeyB = 'test-fake-cred-beta-0002';

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('deduplicates identical (endpoint, model, apiKey) targets, classifies errors, isolates config errors, and never leaks apiKey', async () => {
    (listAgentManifest as jest.Mock).mockReturnValue([
      { id: 'teaching-opening', kind: 'skill' },
      { id: 'teaching-turn', kind: 'skill' },
      { id: 'teaching-wrapup', kind: 'skill' },
      { id: 'broken-config-skill', kind: 'skill' },
      { id: 'teaching-agent', kind: 'agent' },
    ]);
    (getAgentOfSkill as jest.Mock).mockImplementation((skillId: string) => {
      if (skillId.startsWith('teaching-')) return { id: 'teaching-agent' };
      return undefined;
    });
    (systemPrisma.skill_model_configs.findMany as jest.Mock).mockResolvedValue([
      { skillId: 'db-only-skill' },
    ]);

    const resolveRoute = jest.fn(async ({ skillId }: { skillId: string }) => {
      if (skillId === 'broken-config-skill') {
        throw new Error('缺少可用模型通道');
      }
      if (skillId === 'teaching-wrapup' || skillId === 'db-only-skill') {
        return {
          endpoint: 'https://api.example.com/v1',
          model: 'bad-model',
          apiKey: secretKeyB,
          providerId: 'custom-b',
          modelExplicit: true,
        };
      }
      return {
        endpoint: 'https://api.example.com/v1',
        model: 'deepseek-v4.1-flash',
        apiKey: secretKeyA,
        providerId: 'platform',
        modelExplicit: false,
      };
    });
    (getAPIGateway as jest.Mock).mockReturnValue({ resolveRoute });

    const probeCalls: PreflightProbeInput[] = [];
    const probeTarget = jest.fn(async (input: PreflightProbeInput) => {
      probeCalls.push(input);
      if (input.model === 'bad-model') {
        return {
          ok: false,
          statusCode: 503,
          errorCode: 'MODEL_NOT_FOUND',
          errorMessage: `no available channel for bad-model (key ${secretKeyB})`,
          latencyMs: 42,
        };
      }
      return {
        ok: true,
        statusCode: 200,
        errorCode: null,
        errorMessage: null,
        latencyMs: 18,
      };
    });

    const report = await runModelRegistryPreflight({ probeTarget });

    // Only 2 unique targets probed despite 4 resolved skills
    expect(probeCalls).toHaveLength(2);
    expect(report.summary.totalSkills).toBe(5);
    expect(report.summary.okSkills).toBe(2);
    expect(report.summary.failedSkills).toBe(3);
    expect(report.summary.uniqueTargets).toBe(2);

    const bySkill = new Map(report.skills.map((s) => [s.skillId, s]));
    expect(bySkill.get('teaching-opening')).toMatchObject({
      ok: true,
      status: 'ok',
      agentId: 'teaching-agent',
      model: 'deepseek-v4.1-flash',
      latencyMs: 18,
    });
    expect(bySkill.get('teaching-turn')).toMatchObject({
      ok: true,
      status: 'ok',
      model: 'deepseek-v4.1-flash',
    });
    expect(bySkill.get('teaching-wrapup')).toMatchObject({
      ok: false,
      status: 'probe_failed',
      errorCode: 'MODEL_NOT_FOUND',
    });
    expect(bySkill.get('db-only-skill')).toMatchObject({
      ok: false,
      status: 'probe_failed',
      errorCode: 'MODEL_NOT_FOUND',
    });
    expect(bySkill.get('broken-config-skill')).toMatchObject({
      ok: false,
      status: 'config_error',
      errorCode: 'ROUTE_CONFIG_ERROR',
    });

    // No raw API key leaked anywhere in serialized report
    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain(secretKeyA);
    expect(serialized).not.toContain(secretKeyB);
  });
});
