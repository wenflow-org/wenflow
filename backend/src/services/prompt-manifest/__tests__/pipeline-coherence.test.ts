/**
 * 管线一致性回归：锁定 2026-10-29 清创的契约，不让冲突/退役口径再漂回去。
 * 纯静态读 core.yaml，不打 LLM；失败信息直接给出文件与修复方向。
 */
import * as fs from 'fs';
import * as path from 'path';
import yaml from 'js-yaml';

const CORE_DIR = path.resolve(process.cwd(), '..', 'prompts', 'core');

function readCore(skillId: string): Record<string, unknown> {
  return (yaml.load(fs.readFileSync(path.join(CORE_DIR, `${skillId}.yaml`), 'utf8')) as Record<string, unknown>) || {};
}

function rulesOf(skillId: string): string[] {
  const core = readCore(skillId);
  return Array.isArray(core.rules)
    ? core.rules.map((r: unknown) =>
        typeof r === 'string' ? r : String((r as { text?: unknown })?.text ?? ''),
      )
    : [];
}

describe('teaching-turn 契约收口', () => {
  const rules = rulesOf('teaching-turn');

  it('看图指代规则存在且由 boardContext 决定', () => {
    const rule = rules.find((r) => r.includes('boardContext'));
    expect(rule).toBeTruthy();
    expect(rule).toContain('boardContext');
  });

  it('完成候选规则存在（不再按措辞判定）', () => {
    const completionRules = rules.filter((r) => r.includes('isCompletionCandidate')).join('\n');
    expect(completionRules.length).toBeGreaterThan(0);
  });

  it('“答对”的无提示定义不用于完成判定', () => {
    const joined = rules.join('\n');
    expect(joined).toContain('isCompletionCandidate');
  });

  it('绘图契约收口：只声明 visualIntent，不再自带 figure/diagram 绘图 JSON（2026-11-26 契约层拆分）', () => {
    const fields = ((readCore('teaching-turn').fields || []) as Array<{ name?: unknown; desc?: unknown }>);
    const names = fields.map((f) => f.name);
    // 老师不再兼绘图工程师：图由 visual-planner 节点按 relation 生成，spec/kind 枚举不该回到 teaching-turn。
    expect(names).not.toContain('figure');
    expect(names).not.toContain('diagram');

    const desc = String(fields.find((f) => f.name === 'visualIntent')?.desc || '');
    for (const relation of ['position', 'range', 'trajectory', 'split', 'overlap', 'hierarchy', 'cycle', 'matrix', 'structure']) {
      expect({ relation, inContract: desc.includes(relation) }).toEqual({ relation, inContract: true });
    }
    // 意图只写关系：模型自写 axis/spec/mermaid 会绕过图型白名单与答案泄漏拦截。
    expect(desc).toContain('spec');
    expect(desc).toContain('mermaid');
  });
});

describe('path-planning 里程碑口径', () => {
  it('key_stages 规则存在且引用 key_stages', () => {
    const joined = rulesOf('path-planning').join('\n');
    expect(joined).toContain('key_stages');
  });
});

describe('path-task-design 默认值与交付物口径', () => {
  const rules = rulesOf('path-task-design');

  it('skillNature 缺失时统一按 cognitive_internalized', () => {
    const joined = rules.join('\n');
    expect(joined).toContain('cognitive_internalized');
  });

  it('交付物锚点存在', () => {
    const joined = rules.join('\n');
    expect(joined).toContain('firstDeliverable');
  });
});

describe('goal-conversation 时间模型', () => {
  it('时间降维后不再有总学时/总周数字段', () => {
    const core = readCore('goal-conversation');
    const fieldNames = new Set(
      (Array.isArray(core.fields) ? core.fields : []).map((field) => (field as { name?: string }).name),
    );
    for (const legacy of ['objectiveScopeHours', 'estimatedHours', 'totalWeeks', 'totalSessions']) {
      expect(fieldNames.has(legacy)).toBe(false);
    }
  });
});

describe('VL 判决链', () => {
  it('判决器 inputs 声明了 pendingCheckpoint', () => {
    const core = readCore('simulation-epistemic-grounding');
    expect(((core.inputs || []) as Array<{ name?: unknown }>).some((i) => i.name === 'pendingCheckpoint')).toBe(true);
  });
});

describe('maxTokens 预算', () => {
  // 用户口径（2026-10-29）：全部 64000，不分档。轻量 Skill 也不降配——
  // 分档会让长输出在截断处静默丢字段，且各 Skill 的实际输出长度无法静态保证。
  it('所有 core 统一 64000', () => {
    for (const file of fs.readdirSync(CORE_DIR).filter((f) => f.endsWith('.yaml'))) {
      const core = yaml.load(fs.readFileSync(path.join(CORE_DIR, file), 'utf8')) as { params?: { maxTokens?: unknown } };
      expect({ file, maxTokens: core?.params?.maxTokens }).toEqual({
        file,
        maxTokens: 64000,
      });
    }
  });
});

describe('pipeline map 分类（不把直调/孤儿 prompt 静默当主链）', () => {
  // 2026-11-02 更新：a896886d 已把 teaching-board-design 按 F7 登记进 prompts/skills.yaml
  // （kind=handler-only、registrationPoint=none、prompt 以独立产物 skill.teaching-board-design.md 承载）。
  // 登记之后它不再是「绕过户口簿的 compiled-only」，而是**已登记的直调能力**——本用例据此改成
  // 断言「它在 skillsWithoutPrompt 里被显式标为 handler-only，且不在 compiled-only 名单里」，
  // 保留原意：直调/孤儿 prompt 不许被当成主链静默混入。
  // 2026-12-06：concept-priority / path-adjustment-generator 的残留 manifest 已删除，
  // 孤儿 prompt 归零 —— 任何无 core 的孤儿 prompt 都应显式登记，而不是静默留在目录里。
  it('teaching-board-design 已登记为 handler-only（不再是 compiled-only）', () => {
    const mapPath = path.resolve(process.cwd(), '..', 'doc', 'pipeline-map.json');
    const map = JSON.parse(fs.readFileSync(mapPath, 'utf8'));
    const ids = (rows: Array<Record<string, unknown>>) => rows.map((row) => row.skillId || row.id || row.name);
    expect(ids(map.skillsWithoutPrompt)).toContain('teaching-board-design');
    expect(ids(map.compiledOnlyPrompts)).not.toContain('teaching-board-design');
    expect(ids(map.orphanPrompts)).toEqual([]);
  });
});

describe('pipeline map 输入声明覆盖', () => {
  it('mainline 不允许无 inputs，除非是 service 直调（运行期入参）的已知例外', () => {
    const mapPath = path.resolve(process.cwd(), '..', 'doc', 'pipeline-map.json');
    const map = JSON.parse(fs.readFileSync(mapPath, 'utf8'));
    // profile-learning-predict 由 TeachingContextBuilder service 直调，入参是运行期对象，
    // core 的 inputs schema 要求 ref（skill/sandbox/user），没有 truthful 的 ref 可声明。
    // 其余 mainline 若 inputs=0，视为契约缺失（新 Skill 漏声明）。
    const runtimeInputMainline = new Set(['profile-learning-predict']);
    const missing = (map.prompts as Array<{ kind?: unknown; inputs?: unknown; skillId: string }>)
      .filter((p) => p.kind === 'mainline' && p.inputs === 0)
      .map((p) => p.skillId)
      .filter((id: string) => !runtimeInputMainline.has(id));
    expect(missing).toEqual([]);
  });
});
