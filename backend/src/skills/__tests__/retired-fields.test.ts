import { readFileSync } from 'fs';
import { loadPromptFile } from '../../composers/prompt-files/loader';

/**
 * 僵尸字段退役守卫（2026-12-05）。
 *
 * 四个字段曾经「模型产、代码存、 nobody 读」：
 *   · icapLevel   —— path-task-design 逐任务自贴的参与度标签，落库后没有任何运行时读者；
 *   · loadTarget / zpdDistance —— path-planning 自贴的负荷序数标签（装在 loadProfile 里），
 *                    再拿来驱动任务层的概念配额，属于自我指涉；
 *   · loadProfile —— 上面两个标签的载体。
 * 删字段容易，回潮更容易（提示词加一句、编排补一行就悄悄回来了），故按「提示词 + 代码 + 编排 + 库表」
 * 四层做静态锁。首站负荷规则没有消失——改为按阶段位次直接生效，见 path-task-design.yaml「单课概念负荷」。
 */
const prompt = (agentId: string): string => loadPromptFile(agentId)?.systemPrompt ?? '';
const read = (relativePath: string): string => readFileSync(relativePath, 'utf8');

describe('退役字段不得回流：提示词', () => {
  it('path-task-design：不再要求 icapLevel，也不再按 loadTarget 分档配额', () => {
    const taskDesign = prompt('skill:path-task-design');
    expect(taskDesign).not.toContain('icapLevel');
    expect(taskDesign).not.toContain('ICAP');
    expect(taskDesign).not.toContain('loadTarget');
    expect(taskDesign).not.toContain('loadProfile');
    // 防注水的硬约束保留，只是不再挂在标签上
    expect(taskDesign).toContain('「单课概念负荷」');
    expect(taskDesign).toContain('若一个任务必须同时用到两个尚未建立的概念');
    expect(taskDesign).toContain('同一任务并列教授 ≥4 个平级子类');
  });

  it('path-planning：cognitiveCore 不再带 loadProfile / loadTarget / zpdDistance', () => {
    const planning = prompt('skill:path-planning');
    expect(planning).not.toContain('loadProfile');
    expect(planning).not.toContain('loadTarget');
    expect(planning).not.toContain('zpdDistance');
    // 认知负荷递进仍是设计口径（体现在概念密度里），首站材料复杂度规则改为直接生效
    expect(planning).toContain('认知负荷递进（CLT）');
    expect(planning).toContain('首站材料复杂度受限');
  });

  it('path-reviewer：负荷倒挂按阶段位次判，不读 loadTarget', () => {
    const reviewer = prompt('skill:path-reviewer');
    expect(reviewer).not.toContain('loadTarget');
    expect(reviewer).toContain('负荷倒挂');
  });
});

describe('退役字段不得回流：代码与编排', () => {
  it('任务设计输入不再注入 loadTarget / zpdDistance，也不再转挂到 milestone', () => {
    const designWorker = read('src/services/learning/generation/stage-enrichment.design-worker.ts');
    expect(designWorker).not.toMatch(/^\s*(loadTarget|zpdDistance)\s*:/m);
    expect(designWorker).not.toContain('stageLoadDistribution');

    const skill = read('src/skills/path-task-design/index.ts');
    expect(skill).not.toContain('withLoadTargetForMilestone');
    expect(skill).not.toMatch(/^\s*icapLevel\s*:/m);
    expect(skill).not.toContain('item?.icapLevel');
  });

  it('生成落库 / 重排 / 回退快照不再写 icapLevel', () => {
    for (const file of [
      'src/services/learning/generation/stage-enrichment.persist.ts',
      'src/services/learning/replan/path-replan.redesign.ts',
      'src/services/learning/replan/path-replan.service.ts',
      'src/services/learning/replan/path-replan-snapshot.ts',
    ]) {
      expect(read(file)).not.toContain('icapLevel');
    }
  });

  it('cognitiveCore 的生成与读回都不再带 loadProfile', () => {
    for (const file of [
      'src/services/learning/learning.helpers.ts',
      'src/services/learning/learning.types.ts',
      'src/services/learning/generation/path-generation.builders.ts',
    ]) {
      const source = read(file);
      expect(source).not.toMatch(/loadProfile\s*[:?]/);
      expect(source).not.toContain('candidate.loadProfile');
      expect(source).not.toContain('candidate?.loadProfile');
      expect(source).not.toContain('generatedCognitiveDesign as any)?.loadProfile');
    }
  });

  it('编排与库表：字段行、路由行、索引与列都已删除', () => {
    const orchestration = read('../prompts/orchestration/path.yaml');
    expect(orchestration).not.toMatch(/^\s*-?\s*fieldId:\s*subtasks\.icapLevel/m);
    const schema = read('prisma/schema.prisma');
    expect(schema).not.toContain('icapLevel');
    const migration = read('prisma/migrations/20261205120000_drop_subtasks_icap_level/migration.sql');
    expect(migration).toContain('ALTER TABLE "subtasks" DROP COLUMN "icapLevel"');
    expect(migration).toContain('DROP INDEX IF EXISTS "subtasks_icapLevel_idx"');
  });
});
