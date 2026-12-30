/**
 * readonly 模式回归：`--readonly` 绝不 seed/写库，只比较现有 DB 与源文件；
 * 默认模式仍保留原有的 sync + direct seed 兜底行为。
 */
import type { PromptFile } from '../../../composers/prompt-files/loader';
import {
  assertCheckOnlyPromptRuntimeContractParityArgs,
  main,
  parsePromptRuntimeContractParityArgs,
  type PromptRuntimeContractMetadataParityQueryAdapter,
} from '../check-prompt-runtime-contract-metadata-parity';
import { ensureCoreAgentPrompts } from '../seed-core-agent-prompts';

jest.mock('../../../config/system-database', () => ({ __esModule: true, default: {} }));

jest.mock('../seed-core-agent-prompts', () => {
  const actual = jest.requireActual<typeof import('../seed-core-agent-prompts')>('../seed-core-agent-prompts');
  return { ...actual, ensureCoreAgentPrompts: jest.fn() };
});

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

function makeFile(overrides: Partial<PromptFile> = {}): PromptFile {
  return {
    agentId: 'skill:teaching-turn',
    name: 'default-skill-teaching-turn',
    systemPrompt: 'System prompt',
    filePath: 'D:/prompts/skill.teaching-turn.md',
    archetype: 'conversational',
    runtimeContract: validRuntimeContract(),
    ...overrides,
  };
}

interface FakePrisma {
  agent_prompts: {
    findMany: jest.Mock;
    findFirst: jest.Mock;
    create: jest.Mock;
  };
  $transaction: jest.Mock;
  $disconnect: jest.Mock;
}

function createFakePrisma(): FakePrisma {
  return {
    agent_prompts: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      create: jest.fn(),
    },
    $transaction: jest.fn(),
    $disconnect: jest.fn(),
  };
}

function emptyScan() {
  return { files: [], diagnostics: [] };
}

function declaredContractScan() {
  return { files: [makeFile()], diagnostics: [] };
}

function asAdapter(fake: FakePrisma): PromptRuntimeContractMetadataParityQueryAdapter {
  return fake as unknown as PromptRuntimeContractMetadataParityQueryAdapter;
}

describe('prompt runtime-contract parity CLI args', () => {
  it('无参数与 --readonly 均合法，并正确映射 readonly 标志', () => {
    expect(() => assertCheckOnlyPromptRuntimeContractParityArgs([])).not.toThrow();
    expect(() => assertCheckOnlyPromptRuntimeContractParityArgs(['--readonly'])).not.toThrow();
    expect(parsePromptRuntimeContractParityArgs([])).toEqual({ readonly: false });
    expect(parsePromptRuntimeContractParityArgs(['--readonly'])).toEqual({ readonly: true });
  });

  it('拒绝 --apply 与未知参数', () => {
    expect(() => assertCheckOnlyPromptRuntimeContractParityArgs(['--apply'])).toThrow(/--apply/);
    expect(() => assertCheckOnlyPromptRuntimeContractParityArgs(['--watch'])).toThrow(
      /only supports --readonly/
    );
  });
});

describe('runtime-contract parity main --readonly', () => {
  const mockedEnsure = ensureCoreAgentPrompts as jest.MockedFunction<typeof ensureCoreAgentPrompts>;

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('只读模式不调用 ensureCoreAgentPrompts / direct seed / 任何写方法', async () => {
    const fake = createFakePrisma();
    fake.agent_prompts.findMany.mockResolvedValue([]);
    const directSeed = jest.fn(async () => undefined);
    const log = jest.fn();
    const errorLog = jest.fn();
    const setExitCode = jest.fn();

    await main({
      argv: ['--readonly'],
      prisma: asAdapter(fake),
      scan: emptyScan(),
      directSeed,
      log,
      errorLog,
      setExitCode,
    });

    expect(fake.agent_prompts.findMany).toHaveBeenCalledTimes(1);
    expect(mockedEnsure).not.toHaveBeenCalled();
    expect(directSeed).not.toHaveBeenCalled();
    expect(fake.agent_prompts.findFirst).not.toHaveBeenCalled();
    expect(fake.agent_prompts.create).not.toHaveBeenCalled();
    expect(fake.$transaction).not.toHaveBeenCalled();
    expect(setExitCode).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(log.mock.calls[0][0]))).toMatchObject({ hasErrors: false });
    expect(errorLog.mock.calls.flat().join('\n')).toContain('readonly 模式');
  });

  it('只读模式遇到缺 prompt 行：报告 missing-active 并给出修复指引，仍不 seed', async () => {
    const fake = createFakePrisma();
    fake.agent_prompts.findMany.mockResolvedValue([]);
    const directSeed = jest.fn(async () => undefined);
    const log = jest.fn();
    const errorLog = jest.fn();
    const setExitCode = jest.fn();

    await main({
      argv: ['--readonly'],
      prisma: asAdapter(fake),
      scan: declaredContractScan(),
      directSeed,
      log,
      errorLog,
      setExitCode,
    });

    const report = JSON.parse(String(log.mock.calls[0][0]));
    expect(report.results[0].status).toBe('missing-active');
    expect(report.hasErrors).toBe(true);
    expect(setExitCode).toHaveBeenCalledWith(1);
    expect(mockedEnsure).not.toHaveBeenCalled();
    expect(directSeed).not.toHaveBeenCalled();
    expect(fake.agent_prompts.create).not.toHaveBeenCalled();
    const hints = errorLog.mock.calls.flat().join('\n');
    expect(hints).toContain('prompts:sync');
    expect(hints).toContain('prisma:migrate:deploy:all');
    expect(hints).toContain('check:quality');
  });

  it('只读模式遇到缺表：抛出带迁移/seed 指引的清晰错误，且不写库', async () => {
    const fake = createFakePrisma();
    fake.agent_prompts.findMany.mockRejectedValue(
      Object.assign(new Error('The table `main.agent_prompts` does not exist in the current database.'), {
        code: 'P2021',
      })
    );
    const directSeed = jest.fn(async () => undefined);

    await expect(
      main({
        argv: ['--readonly'],
        prisma: asAdapter(fake),
        scan: emptyScan(),
        directSeed,
        log: jest.fn(),
        errorLog: jest.fn(),
        setExitCode: jest.fn(),
      })
    ).rejects.toThrow(/agent_prompts[\s\S]*prisma:migrate:deploy:all[\s\S]*prompts:sync/);

    expect(mockedEnsure).not.toHaveBeenCalled();
    expect(directSeed).not.toHaveBeenCalled();
    expect(fake.agent_prompts.findFirst).not.toHaveBeenCalled();
    expect(fake.agent_prompts.create).not.toHaveBeenCalled();
  });

  it('只读模式不吞掉非缺表型 DB 错误', async () => {
    const fake = createFakePrisma();
    fake.agent_prompts.findMany.mockRejectedValue(new Error('connection refused'));
    await expect(
      main({
        argv: ['--readonly'],
        prisma: asAdapter(fake),
        scan: emptyScan(),
        log: jest.fn(),
        errorLog: jest.fn(),
        setExitCode: jest.fn(),
      })
    ).rejects.toThrow('connection refused');
  });
});

describe('runtime-contract parity main 默认模式', () => {
  const mockedEnsure = ensureCoreAgentPrompts as jest.MockedFunction<typeof ensureCoreAgentPrompts>;

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('默认模式仍先 ensure sync；创建/更新非空时不再 direct seed', async () => {
    const fake = createFakePrisma();
    fake.agent_prompts.findMany.mockResolvedValue([]);
    const ensureSeeds = jest.fn(async () => ({ created: ['skill:teaching-turn'], updated: [] }));
    const directSeed = jest.fn(async () => undefined);
    const log = jest.fn();
    const errorLog = jest.fn();
    const setExitCode = jest.fn();

    await main({
      argv: [],
      prisma: asAdapter(fake),
      scan: emptyScan(),
      ensureSeeds,
      directSeed,
      log,
      errorLog,
      setExitCode,
    });

    expect(ensureSeeds).toHaveBeenCalledWith(fake, 'sync');
    expect(directSeed).not.toHaveBeenCalled();
    expect(fake.agent_prompts.findMany).toHaveBeenCalledTimes(1);
    expect(setExitCode).not.toHaveBeenCalled();
    expect(mockedEnsure).not.toHaveBeenCalled();
  });

  it('默认模式 ensure sync 无变更时仍走 direct seed 兜底', async () => {
    const fake = createFakePrisma();
    fake.agent_prompts.findMany.mockResolvedValue([]);
    const ensureSeeds = jest.fn(async () => ({ created: [], updated: [] }));
    const directSeed = jest.fn(async () => undefined);

    await main({
      argv: [],
      prisma: asAdapter(fake),
      scan: emptyScan(),
      ensureSeeds,
      directSeed,
      log: jest.fn(),
      errorLog: jest.fn(),
      setExitCode: jest.fn(),
    });

    expect(ensureSeeds).toHaveBeenCalledWith(fake, 'sync');
    expect(directSeed).toHaveBeenCalledWith(fake);
  });
});
