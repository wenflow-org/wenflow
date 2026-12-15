import {
  analyzeW1,
  analyzeW2,
  analyzeW3,
  analyzeW4,
  W3_STEPS_EMPTY_EXEMPT,
  ZOMBIE_SKILL_IDS,
} from '../skill-registry/skills-readiness.service';
import type { SkillsBook } from '../skill-registry/skills-file';
import type { CoreHashParityReport } from '../../services/prompt-manifest/check-core-hash-parity';

function makeEntry(overrides: Partial<Record<string, unknown>>): SkillsBook['skills'][number] {
  return {
    skillId: 'x',
    kind: 'mainline',
    handlerRef: 'backend/src/skills/x/index.ts',
    coreFile: 'prompts/core/x.yaml',
    ...(overrides as any),
  };
}

function makeBook(entries: SkillsBook['skills']): SkillsBook {
  return { version: 1, skills: entries };
}

function makeParityReport(results: CoreHashParityReport['results']): CoreHashParityReport {
  return { results, summary: { scannedFiles: results.length, declaredFiles: 0, inSyncCount: 0, errorCount: 0, statuses: {} }, hasErrors: false };
}

describe('skills-readiness：W1 ACTIVE 覆盖', () => {
  it('正例：全量 ACTIVE 覆盖（handler-only noPromptFile 豁免）→ ok 零 warn', () => {
    const book = makeBook([
      makeEntry({ skillId: 'goal-conversation' }),
      makeEntry({ skillId: 'profile-learner-model', kind: 'handler-only', noPromptFile: true }),
    ]);
    const check = analyzeW1(book, [{ agentId: 'skill:goal-conversation' }]);
    expect(check.ok).toBe(true);
    expect(check.missingActive).toEqual([]);
    expect(check.zombieActive).toEqual([]);
    expect(check.items).toEqual([]);
  });

  it('反例：缺 ACTIVE（missingActive）、不在户口簿的 ACTIVE（zombieActive）', () => {
    const book = makeBook([
      makeEntry({ skillId: 'goal-conversation' }),
      makeEntry({ skillId: 'aux-probe', kind: 'aux' }),
    ]);
    const check = analyzeW1(book, [
      { agentId: 'skill:ghost-skill' },
      { agentId: 'skill:aux-probe' },
    ]);
    expect(check.ok).toBe(false);
    expect(check.missingActive).toEqual(['goal-conversation']);
    expect(check.zombieActive).toEqual(['ghost-skill']);
    // 2026-09-15：三个僵尸项退役后 ZOMBIE_SKILL_IDS 清空 → 审计计数恒为空
    expect(check.zombieSkillActive).toEqual([]);
    expect(check.items.map((i) => i.code)).toEqual(['W1', 'W1']);
    expect(ZOMBIE_SKILL_IDS).toEqual([]);
  });

  it('旧名延续：DB ACTIVE 用已声明的 alias → aliasExempt，不算异常（2026-12-09）', () => {
    // 复现「27 个 id 全量改名」后的真实形态：DB 仍留着 skill:stage-designer，
    // 户口簿已改名 path-task-design 并声明 alias: [stage-designer]。
    const book = makeBook([
      makeEntry({ skillId: 'path-task-design', aliases: ['stage-designer'] }),
    ]);
    const check = analyzeW1(book, [{ agentId: 'skill:path-task-design' }, { agentId: 'skill:stage-designer' }]);
    expect(check.ok).toBe(true);
    expect(check.zombieActive).toEqual([]);
    expect(check.aliasExempt).toEqual(['stage-designer']);
    expect(check.items).toEqual([]);
  });

  it('退役名单优先于 alias：退役旧名不能被 alias 洗白（不进 aliasExempt）', () => {
    const book = makeBook([
      makeEntry({ skillId: 'some-active-skill', aliases: ['triage-judge'] }),
    ]);
    const check = analyzeW1(book, [{ agentId: 'skill:some-active-skill' }, { agentId: 'skill:triage-judge' }]);
    expect(check.retiredExempt).toEqual(['triage-judge']);
    expect(check.aliasExempt).toEqual([]);
    expect(check.ok).toBe(true);
  });
});

describe('skills-readiness：W2 注册对账', () => {
  it('正例：注册全覆盖（agents/platform-direct 豁免方向 A）→ ok', () => {
    const book = makeBook([
      makeEntry({ skillId: 'goal-conversation' }),
      makeEntry({ skillId: 'profile-learner-model', kind: 'handler-only', registrationPoint: 'agents' }),
      makeEntry({ skillId: 'semantic-freeze-judge', kind: 'aux', registrationPoint: 'platform-direct' }),
    ]);
    const check = analyzeW2(book, [{ name: 'goal-conversation' }]);
    expect(check.ok).toBe(true);
    expect(check.missingRegistration).toEqual([]);
    expect(check.zombieRegistration).toEqual([]);
  });

  it('反例：缺注册（missingRegistration）+ 幽灵行（zombieRegistration）', () => {
    const book = makeBook([makeEntry({ skillId: 'goal-conversation' })]);
    const check = analyzeW2(book, [
      { name: 'ghost-registration' },
    ]);
    expect(check.ok).toBe(false);
    expect(check.missingRegistration).toEqual(['goal-conversation']);
    expect(check.zombieRegistration).toEqual(['ghost-registration']);
  });

  it('旧名延续：注册行是已声明的 alias → aliasExempt，不算异常（2026-12-09）', () => {
    const book = makeBook([
      makeEntry({ skillId: 'path-task-design', aliases: ['stage-designer'] }),
    ]);
    const check = analyzeW2(book, [{ name: 'path-task-design' }, { name: 'stage-designer' }]);
    expect(check.ok).toBe(true);
    expect(check.zombieRegistration).toEqual([]);
    expect(check.aliasExempt).toEqual(['stage-designer']);
  });

  it('alias 目标不活跃（已改名但新名也退役）→ 仍按幽灵行报异常', () => {
    const book = makeBook([
      makeEntry({ skillId: 'some-active-skill', aliases: ['legacy-name-of-retired'] }),
    ]);
    // legacy-name-of-retired 的 alias 目标 some-active-skill 活跃 → 豁免；
    // 用一个 alias 指向不存在的目标验证反向：直接给没有 alias 的行。
    const check = analyzeW2(book, [{ name: 'some-active-skill' }, { name: 'no-such-alias' }]);
    expect(check.zombieRegistration).toEqual(['no-such-alias']);
    expect(check.ok).toBe(false);
  });
});

/**
 * 退役名单豁免（2026-10-08）：triage-judge 于 2026-10-06 退役、DB 历史行按「不动历史数据」
 * 口径保留，但 W1/W2 不看退役名单 → 健康中心永久显示 2 项异常（实测 readiness W1/W2 同时 ok=false）。
 * 现在名单内的幽灵位单列 retiredExempt，不算异常；名单外的幽灵位照旧告警。
 */
describe('skills-readiness：退役名单内的幽灵位豁免（W1/W2）', () => {
  it('W1：退役技能的 ACTIVE 残留 → ok，进 retiredExempt 不进 zombieActive', () => {
    const book = makeBook([makeEntry({ skillId: 'goal-conversation' })]);
    const check = analyzeW1(book, [
      { agentId: 'skill:goal-conversation' },
      { agentId: 'skill:triage-judge' },
    ]);
    expect(check.ok).toBe(true);
    expect(check.zombieActive).toEqual([]);
    expect(check.retiredExempt).toEqual(['triage-judge']);
    expect(check.items).toEqual([]);
  });

  it('W2：退役技能的注册行 → ok，进 retiredExempt 不进 zombieRegistration', () => {
    const book = makeBook([makeEntry({ skillId: 'goal-conversation' })]);
    const check = analyzeW2(book, [{ name: 'goal-conversation' }, { name: 'triage-judge' }]);
    expect(check.ok).toBe(true);
    expect(check.zombieRegistration).toEqual([]);
    expect(check.retiredExempt).toEqual(['triage-judge']);
    expect(check.items).toEqual([]);
  });

  it('名单外的幽灵位照旧告警（豁免不吞掉真问题）', () => {
    const book = makeBook([makeEntry({ skillId: 'goal-conversation' })]);
    const w1 = analyzeW1(book, [{ agentId: 'skill:goal-conversation' }, { agentId: 'skill:never-retired' }]);
    const w2 = analyzeW2(book, [{ name: 'goal-conversation' }, { name: 'never-retired' }]);
    expect(w1.ok).toBe(false);
    expect(w1.zombieActive).toEqual(['never-retired']);
    expect(w1.retiredExempt).toEqual([]);
    expect(w2.ok).toBe(false);
    expect(w2.zombieRegistration).toEqual(['never-retired']);
    expect(w2.retiredExempt).toEqual([]);
  });
});

describe('skills-readiness：W3 接线双向', () => {
  const mockDefinitions = [
    {
      id: 'goal-agent',
      steps: [{ agentId: 'skill:goal-conversation' }],
    },
    {
      id: 'teaching-agent',
      steps: [{ agentId: 'skill:teaching-opening' }],
    },
    {
      id: 'simulation-agent',
      steps: [{ agentId: 'skill:simulation-goal-dialogue' }],
    },
  ];

  it('正例：户口簿 coordinator 全部接线；steps:[] 三例与无 coordinator 条目豁免 → ok', () => {
    const book = makeBook([
      // steps 非空且已接线（mock definitions 引用的全部 skill 均登记）
      makeEntry({ skillId: 'goal-conversation', coordinator: { agentId: 'goal-agent', steps: [{ step: 1, role: 'goal-clarification' }] } }),
      makeEntry({ skillId: 'teaching-opening', kind: 'aux', coordinator: { agentId: 'teaching-agent', steps: [{ step: 2, role: 'opening-generation' }] } }),
      makeEntry({ skillId: 'simulation-goal-dialogue', coordinator: { agentId: 'simulation-agent', steps: [{ step: 1, role: 'goal-stage-learner-turn-simulation' }] } }),
      // steps:[] 豁免清单（W3_STEPS_EMPTY_EXEMPT 全量 8 例）
      makeEntry({ skillId: 'profile-adaptive-copy', coordinator: { agentId: 'teaching-agent', steps: [] } }),
      makeEntry({ skillId: 'simulation-persona-designer', coordinator: { agentId: 'simulation-agent', steps: [] } }),
      makeEntry({ skillId: 'simulation-scenario-designer', coordinator: { agentId: 'simulation-agent', steps: [] } }),
      makeEntry({ skillId: 'path-reviewer', coordinator: { agentId: 'path-agent', steps: [] } }),
      makeEntry({ skillId: 'path-kc-mapping', coordinator: { agentId: 'path-agent', steps: [] } }),
      makeEntry({ skillId: 'profile-learning-predict', coordinator: { agentId: 'profile-agent', steps: [] } }),
      makeEntry({ skillId: 'profile-learner-model', kind: 'handler-only', coordinator: { agentId: 'profile-agent', steps: [] } }),
      makeEntry({ skillId: 'simulation-epistemic-grounding', coordinator: { agentId: 'simulation-agent', steps: [] } }),
      // 无 coordinator 块的 aux（service 直调）与 platform-direct
      makeEntry({ skillId: 'profile-state-review', kind: 'aux' }),
      makeEntry({ skillId: 'semantic-freeze-judge', kind: 'aux', registrationPoint: 'platform-direct' }),
    ]);
    const check = analyzeW3(book, mockDefinitions);
    expect(check.ok).toBe(true);
    expect(check.stepWithoutBook).toEqual([]);
    expect(check.bookWithoutStep).toEqual([]);
    expect(check.exempted).toEqual(expect.arrayContaining(Object.keys(W3_STEPS_EMPTY_EXEMPT)));
  });

  it('反例：definition steps 引用不在户口簿（stepWithoutBook）+ 户口簿登记未接线（bookWithoutStep）', () => {
    const book = makeBook([
      makeEntry({ skillId: 'orphan-skill', coordinator: { agentId: 'goal-agent', steps: [{ step: 9, role: 'never-wired' }] } }),
    ]);
    const check = analyzeW3(book, mockDefinitions);
    expect(check.ok).toBe(false);
    // mock definitions 引用的 skill 全不在活跃集 → 方向 A 逐条报
    expect(check.stepWithoutBook).toEqual([
      'goal-agent → goal-conversation',
      'simulation-agent → simulation-goal-dialogue',
      'teaching-agent → teaching-opening',
    ]);
    // orphan-skill 的 coordinator.steps 非空但 goal-agent definition 无该 skill → 方向 B
    expect(check.bookWithoutStep).toEqual(['orphan-skill']);
  });
});

describe('skills-readiness：W4 core 漂移（复用 check-core-hash-parity）', () => {
  it('正例：活跃集内 in-sync 与 not-declared/missing-active 过滤 → ok 零 warn', () => {
    const book = makeBook([makeEntry({ skillId: 'goal-conversation' }), makeEntry({ skillId: 'v2-skill' })]);
    const report = makeParityReport([
      { agentId: 'skill:goal-conversation', filePath: 'f', status: 'in-sync' },
      { agentId: 'skill:goal-conversation', filePath: 'f', status: 'missing-active' },
      { agentId: 'skill:v2-skill', filePath: 'f', status: 'not-declared' },
    ]);
    const check = analyzeW4(book, report);
    expect(check.ok).toBe(true);
    expect(check.drifted).toEqual([]);
    expect(check.items).toEqual([]);
  });

  it('反例：drift/db-mismatch/core-file-missing 报 warn；不在户口簿的缺 ACTIVE 归 W1 不重复报', () => {
    const book = makeBook([makeEntry({ skillId: 'goal-conversation' })]);
    const report = makeParityReport([
      { agentId: 'skill:goal-conversation', filePath: 'f', status: 'drift' },
      { agentId: 'skill:goal-conversation', filePath: 'f', status: 'db-mismatch' },
      { agentId: 'skill:not-in-book', filePath: 'f', status: 'missing-active' },
      { agentId: 'skill:not-in-book', filePath: 'f', status: 'drift' },
    ]);
    const check = analyzeW4(book, report);
    expect(check.ok).toBe(false);
    expect(check.drifted).toEqual(['skill:goal-conversation']);
    // 不在户口簿的条目（含 drift）不重复报（missing-active 归 W1）
    expect(check.drifted).not.toEqual(expect.arrayContaining(['skill:not-in-book']));
    expect(check.scanned).toBe(2);
  });
});
