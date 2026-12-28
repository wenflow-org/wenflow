import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { PromptFile } from '../../../composers/prompt-files/loader';

const ORIGINAL_PROMPTS_DIR = process.env.PROMPTS_DIR;

function validRuntimeContract() {
  return {
    version: 'prompt-runtime-contract/v1',
    contextMode: 'thread-context',
    businessState: {
      domain: 'teaching',
      phases: ['turn-generated', 'completed'],
      defaultPhase: 'turn-generated',
      terminalPhases: ['completed'],
      statusValues: ['succeeded', 'partial', 'blocked', 'failed'],
    },
    contextUpdate: { mode: 'thread-state', stateOwner: 'orchestrator' },
    outputEnvelope: 'adapter',
  };
}

/**
 * 2026-12-28 全新 Docker 部署体检回归：
 * 镜像内 PROMPTS_DIR=/app/data/prompts，编译产物在 /app/dist；
 * 任何仍用 __dirname 向上四级解析 prompts 的运行期检查，都会误读 /prompts 导致健康中心红。
 */
describe('prompt-manifest 路径解析跟随 PROMPTS_DIR（容器部署）', () => {
  let tempDir: string;
  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-prompt-path-'));
    process.env.PROMPTS_DIR = tempDir;
    jest.resetModules();
  });
  afterEach(() => {
    if (ORIGINAL_PROMPTS_DIR === undefined) delete process.env.PROMPTS_DIR;
    else process.env.PROMPTS_DIR = ORIGINAL_PROMPTS_DIR;
    jest.resetModules();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('agent-snapshots 目标位于 PROMPTS_DIR 下', () => {
    const mod = require('../generate-agent-snapshots') as typeof import('../generate-agent-snapshots');
    expect(mod.AGENT_SNAPSHOTS_TARGET).toBe(path.join(path.resolve(tempDir), 'agent-snapshots.md'));
  });

  it('契约对账缺少 manifest 时从 PROMPTS_DIR/manifests 读取（不是镜像根的 /prompts）', () => {
    const mod = require('../check-prompt-runtime-contract-metadata-parity') as typeof import('../check-prompt-runtime-contract-metadata-parity');
    const file: PromptFile = {
      agentId: 'skill:path-probe',
      name: 'probe',
      systemPrompt: 'probe',
      filePath: '/tmp/skill.path-probe.md',
      archetype: 'conversational',
      coreHash: 'probe-hash',
      runtimeContract: validRuntimeContract(),
    };
    const report = mod.analyzePromptRuntimeContractMetadataParity({ files: [file], activeRows: [] });
    expect(report.hasErrors).toBe(true);
    const result = report.results.find((item) => item.agentId === 'skill:path-probe');
    expect(result?.detail).toContain(path.join(path.resolve(tempDir), 'manifests', 'path-probe.yaml'));
    expect(result?.detail).not.toContain('/prompts/manifests/path-probe.yaml');
  });
});
