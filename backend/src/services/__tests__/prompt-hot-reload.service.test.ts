import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { OrchestrationStage } from '../field-routing/orchestration-file';
import type { FieldRoutingFullSyncReport } from '../field-routing/field-routing-bootstrap.service';
import type { CoreAgentPromptEnsureResult } from '../prompt-manifest/seed-core-agent-prompts';
import {
  PromptHotReloadService,
  type PromptHotReloadDeps,
} from '../prompt-lab/prompt-hot-reload.service';

function makeStage(stage: string): OrchestrationStage {
  return {
    stage,
    contracts: [],
    fields: [],
    routings: [],
  };
}

function makeSyncResult(overrides: Partial<CoreAgentPromptEnsureResult> = {}): CoreAgentPromptEnsureResult {
  return {
    mode: 'sync',
    totalPromptCountBefore: 1,
    performed: true,
    created: [],
    updated: ['skill:teaching-turn'],
    skipped: [],
    missingBefore: [],
    reason: 'synced-from-code',
    ...overrides,
  };
}

function makeStageReport(stage: string): FieldRoutingFullSyncReport {
  return {
    stage,
    contractsUpdated: 0,
    fieldsUpdated: 0,
    routingsUpdated: 0,
    contractsCreated: 0,
    fieldsCreated: 0,
    routingsCreated: 0,
    createdCount: 0,
    skippedAdminRows: [],
  };
}

describe('PromptHotReloadService', () => {
  const tempDirs: string[] = [];
  const activeServices: PromptHotReloadService[] = [];

  afterEach(() => {
    for (const svc of activeServices.splice(0)) {
      svc.stop();
    }
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  function createMockDeps(overrides: Partial<PromptHotReloadDeps> = {}) {
    // jest.fn 的返回类型与 jest.Mocked 的 MockInstance 交叉类型在 @types/jest 29 下不能直接匹配，
    // 用断言收敛；依赖签名仍由 PromptHotReloadDeps 约束（构造器入参）。
    const deps = {
      syncPrompts: jest.fn(async () => makeSyncResult()),
      loadOrchestration: jest.fn(() => [makeStage('goal'), makeStage('teaching')]),
      syncStage: jest.fn(async (stage: OrchestrationStage) => makeStageReport(stage.stage)),
      clearYamlCache: jest.fn(),
      clearPromptCache: jest.fn(),
      clearAllPromptCaches: jest.fn(),
      clearRoutingCache: jest.fn(),
      resetContractCaches: jest.fn(),
      ...overrides,
    } as unknown as jest.Mocked<PromptHotReloadDeps>;
    return deps;
  }

  it('manual full reload syncs prompts, orchestration stages, and clears all caches', async () => {
    const deps = createMockDeps({
      syncPrompts: jest.fn(async () =>
        makeSyncResult({ created: ['skill:goal-conversation'], updated: ['skill:teaching-turn'] }),
      ),
    });
    const service = new PromptHotReloadService(deps);

    const result = await service.reloadNow('manual');

    expect(result.ok).toBe(true);
    expect(result.promptsSynced).toBe(true);
    expect(result.orchestrationSynced).toBe(true);
    expect(result.promptCreated).toEqual(['skill:goal-conversation']);
    expect(result.promptUpdated).toEqual(['skill:teaching-turn']);
    expect(result.syncedStages).toEqual(['goal', 'teaching']);

    expect(deps.clearYamlCache).toHaveBeenCalledTimes(1);
    expect(deps.syncPrompts).toHaveBeenCalledTimes(1);
    expect(deps.clearPromptCache).toHaveBeenCalledWith('skill:goal-conversation');
    expect(deps.clearPromptCache).toHaveBeenCalledWith('skill:teaching-turn');
    expect(deps.clearAllPromptCaches).toHaveBeenCalledTimes(1);
    expect(deps.loadOrchestration).toHaveBeenCalledTimes(1);
    expect(deps.syncStage).toHaveBeenCalledTimes(2);
    expect(deps.clearRoutingCache).toHaveBeenCalledTimes(1);
    expect(deps.resetContractCaches).toHaveBeenCalledTimes(1);
  });

  it('watcher reload for core/*.yaml only syncs prompts and skips orchestration', async () => {
    const deps = createMockDeps();
    const service = new PromptHotReloadService(deps);

    const result = await service.reloadNow('watcher', ['core/teaching-turn.yaml']);

    expect(result.ok).toBe(true);
    expect(result.promptsSynced).toBe(true);
    expect(result.orchestrationSynced).toBe(false);
    expect(result.syncedStages).toEqual([]);
    expect(deps.clearYamlCache).toHaveBeenCalledTimes(1);
    expect(deps.syncPrompts).toHaveBeenCalledTimes(1);
    expect(deps.clearPromptCache).toHaveBeenCalledWith('skill:teaching-turn');
    expect(deps.clearAllPromptCaches).not.toHaveBeenCalled();
    expect(deps.loadOrchestration).not.toHaveBeenCalled();
    expect(deps.clearRoutingCache).not.toHaveBeenCalled();
    expect(deps.resetContractCaches).not.toHaveBeenCalled();
  });

  it('watcher reload for orchestration/*.yaml only syncs affected stage and clears routing cache', async () => {
    const deps = createMockDeps();
    const service = new PromptHotReloadService(deps);

    const result = await service.reloadNow('watcher', ['orchestration/teaching.yaml']);

    expect(result.ok).toBe(true);
    expect(result.promptsSynced).toBe(false);
    expect(result.orchestrationSynced).toBe(true);
    expect(result.syncedStages).toEqual(['teaching']);
    expect(deps.syncPrompts).not.toHaveBeenCalled();
    expect(deps.loadOrchestration).toHaveBeenCalledTimes(1);
    expect(deps.syncStage).toHaveBeenCalledTimes(1);
    expect(deps.syncStage).toHaveBeenCalledWith(expect.objectContaining({ stage: 'teaching' }));
    expect(deps.clearRoutingCache).toHaveBeenCalledTimes(1);
    expect(deps.resetContractCaches).not.toHaveBeenCalled();
  });

  it('watcher reload for manifests/*.yaml clears contract resolution caches', async () => {
    const deps = createMockDeps();
    const service = new PromptHotReloadService(deps);

    const result = await service.reloadNow('watcher', ['manifests/teaching-turn.yaml']);

    expect(result.ok).toBe(true);
    expect(result.promptsSynced).toBe(true);
    expect(deps.resetContractCaches).toHaveBeenCalledTimes(1);
  });

  it('isolates errors during reload without throwing and records lastError', async () => {
    const deps = createMockDeps({
      syncPrompts: jest.fn(async () => {
        throw new Error('YAML syntax error at line 12');
      }),
    });
    const service = new PromptHotReloadService(deps);

    const result = await service.reloadNow('watcher', ['core/goal-conversation.yaml']);

    expect(result.ok).toBe(false);
    expect(result.error).toContain('YAML syntax error at line 12');
    const status = service.getStatus();
    expect(status.reloadCount).toBe(1);
    expect(status.lastError).toContain('YAML syntax error at line 12');
    expect(status.inProgress).toBe(false);
  });

  it('serializes concurrent reload requests and merges queued files', async () => {
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let callIdx = 0;

    const deps = createMockDeps({
      syncPrompts: jest.fn(async () => {
        callIdx += 1;
        if (callIdx === 1) {
          await firstGate;
        }
        return makeSyncResult();
      }),
    });
    const service = new PromptHotReloadService(deps);

    const p1 = service.reloadNow('watcher', ['core/goal-conversation.yaml']);
    const p2 = service.reloadNow('watcher', ['orchestration/goal.yaml']);
    const p3 = service.reloadNow('watcher', ['core/teaching-turn.yaml']);

    expect(service.getStatus().inProgress).toBe(true);
    releaseFirst();

    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    expect(r3.ok).toBe(true);
    // First run synced core/goal-conversation.yaml; queued run merged orchestration/goal.yaml + core/teaching-turn.yaml
    expect(deps.syncPrompts).toHaveBeenCalledTimes(2);
    expect(deps.syncStage).toHaveBeenCalledTimes(1);
    expect(r2.changedFiles).toEqual(
      expect.arrayContaining(['orchestration/goal.yaml', 'core/teaching-turn.yaml']),
    );
  });

  it('watches temp prompts directory with debounce, ignores temp/generated files, and stops cleanly', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wenflow-hot-reload-'));
    tempDirs.push(tmpRoot);
    fs.mkdirSync(path.join(tmpRoot, 'core'), { recursive: true });
    fs.mkdirSync(path.join(tmpRoot, 'orchestration'), { recursive: true });
    fs.mkdirSync(path.join(tmpRoot, 'manifests'), { recursive: true });

    const deps = createMockDeps();
    const service = new PromptHotReloadService(deps);
    activeServices.push(service);

    const started = service.start({
      enabled: true,
      debounceMs: 60,
      promptsDir: tmpRoot,
    });
    expect(started).toBe(true);
    expect(service.getStatus().watching).toBe(true);
    expect(service.getStatus().watchedDirs.length).toBe(4);

    // Ignored files should not trigger reload
    fs.writeFileSync(path.join(tmpRoot, 'AGENTS_SELF_INTRO.md'), '# ignored');
    fs.writeFileSync(path.join(tmpRoot, 'core', 'draft.yaml.tmp'), 'tmp');
    await new Promise((resolve) => setTimeout(resolve, 140));
    expect(deps.syncPrompts).not.toHaveBeenCalled();

    // Real core YAML change should trigger debounced reload
    fs.writeFileSync(path.join(tmpRoot, 'core', 'teaching-turn.yaml'), 'skillId: teaching-turn\n');
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(deps.syncPrompts).toHaveBeenCalledTimes(1);

    service.stop();
    expect(service.getStatus().watching).toBe(false);
    expect(service.getStatus().watchedDirs).toEqual([]);
  });
});
