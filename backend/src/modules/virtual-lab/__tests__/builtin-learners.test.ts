import {
  loadBuiltinLearnerPresets,
  computePresetContentHash,
  deriveBuiltinKnowledgeLevel,
  type BuiltinLearnerPreset,
} from '../builtin-learners/loader';
import {
  buildCreateProfileData,
  buildMergedProfileData,
  buildTags,
  parseTags,
} from '../builtin-learners/profile-data';

describe('builtin-learners 预制虚拟学习者', () => {
  const loaded = loadBuiltinLearnerPresets();

  it('预制文件加载成功且无校验诊断', () => {
    // 2026-10-02「预设收编」（1b24e5a1）把语料收敛为 9 条在役角色（study/work 两类目标），
    // 此前 v4 的 19 条扩测语料整体退役。这里按现役文件断言条数；
    // 新增/退役角色时同步该数字（文件仍是真源，diagnostics 必须为空）。
    expect(loaded.presets.length).toBe(9);
    expect(loaded.diagnostics).toEqual([]);
  });

  it('presetKey 唯一，且每条含 personaSeed.nameHint 与 story.visibleOpening', () => {
    const keys = loaded.presets.map((p) => p.presetKey);
    expect(new Set(keys).size).toBe(keys.length);
    for (const p of loaded.presets) {
      expect(typeof p.personaSeed.nameHint).toBe('string');
      expect(p.personaSeed.nameHint.length).toBeGreaterThan(0);
      expect(typeof p.story.visibleOpening).toBe('string');
      expect(p.story.visibleOpening.length).toBeGreaterThan(0);
    }
  });

  it('sourceType / goalType 都在枚举契约内（不再断言四类全覆盖，收编后为 study/work）', () => {
    const SOURCE_TYPES = new Set(['work', 'life', 'study', 'self_management']);
    const GOAL_TYPES = new Set(['problem_driven', 'foundation_building', 'project_based', 'exam_prep', 'interest_exploration']);
    const sourceTypes = new Set(loaded.presets.map((p) => p.sourceType));
    const goalTypes = new Set(loaded.presets.map((p) => p.goalType));
    for (const value of sourceTypes) expect(SOURCE_TYPES.has(value)).toBe(true);
    for (const value of goalTypes) expect(GOAL_TYPES.has(value)).toBe(true);
  });

  it('内容哈希稳定，且随内容变化', () => {
    const base = loaded.presets[0];
    const recalc = computePresetContentHash(base);
    expect(recalc).toBe(base.contentHash);

    const mutated = computePresetContentHash({
      ...base,
      story: { ...base.story, visibleOpening: `${base.story.visibleOpening}（改）` },
    });
    expect(mutated).not.toBe(base.contentHash);
  });

  it('首次创建：profile 含 persona 字段与单条 storyPool', () => {
    const preset = loaded.presets[0];
    const data = buildCreateProfileData(preset);
    expect(data.nameHint).toBe(preset.personaSeed.nameHint);
    expect(Array.isArray(data.storyPool)).toBe(true);
    expect(data.storyPool).toHaveLength(1);
    expect(data.storyPool[0].visibleOpening).toBe(preset.story.visibleOpening);
  });

  it('版本升级：以定义覆盖 persona，但保留运行时记忆、追加故事与已完成事项', () => {
    const preset = loaded.presets[0];
    const existing = {
      // 运行时记忆（非定义）
      knownConcepts: ['运行时新增概念'],
      struggleConcepts: ['运行时卡点'],
      recentCompleted: [{ taskId: 't1', title: '已完成的任务' }],
      runtimePrefs: { frictionBudget: 'high' },
      selfAssessmentAccuracy: 'overconfident',
      // 运行时追加的故事（非本 preset）
      storyPool: [
        { id: `story_${preset.presetKey}`, title: '旧版预制故事' },
        { id: 'story_runtime_added', title: '运行时追加的故事' },
      ],
    };

    const merged = buildMergedProfileData(preset, existing);

    // 定义字段来自 preset
    expect(merged.nameHint).toBe(preset.personaSeed.nameHint);
    // 运行时记忆被保留（并集）
    expect(merged.knownConcepts).toContain('运行时新增概念');
    expect(merged.struggleConcepts).toContain('运行时卡点');
    expect(merged.recentCompleted).toEqual(existing.recentCompleted);
    expect(merged.runtimePrefs).toEqual({ frictionBudget: 'high' });
    expect(merged.selfAssessmentAccuracy).toBe('overconfident');
    // 预制故事被刷新，运行时追加的故事保留
    const poolIds = merged.storyPool.map((s) => s.id);
    expect(poolIds).toContain(`story_${preset.presetKey}`);
    expect(poolIds).toContain('story_runtime_added');
  });

  it('tags 记录来源/键/版本/哈希，可被 parseTags 还原', () => {
    const preset: BuiltinLearnerPreset = loaded.presets[0];
    const tags = parseTags(buildTags(preset));
    expect(tags).toContain('builtin');
    expect(tags).toContain(`preset:${preset.presetKey}`);
    expect(tags).toContain(`v${preset.presetVersion}`);
    expect(tags.some((t) => t.startsWith('hash:'))).toBe(true);
  });

  it('预制携带会话预算（可复现运行条件）', () => {
    for (const preset of loaded.presets) {
      expect(preset.budget).toBeTruthy();
      expect(preset.budget?.turnChunkPerLesson).toBeGreaterThan(0);
    }
    const data = buildCreateProfileData(loaded.presets[0]);
    expect(data.simulationBudget).toBeTruthy();
    expect(data.simulationBudget.turnChunkPerLesson).toBeGreaterThan(0);
  });

  it('知识水平不再全写 beginner：按 techComfort 推导，沈舟至少是中级；显式字段优先', () => {
    const shen = loaded.presets.find((p) => p.presetKey === 'backend-eng-distributed')!;
    expect(shen.personaSeed.techComfort).toBe('high');
    expect(deriveBuiltinKnowledgeLevel(shen.personaSeed)).toBe('intermediate');
    // 全量：高/中舒适度不再标零基础；低舒适度（苏芮）才保留 beginner
    for (const p of loaded.presets) {
      const level = deriveBuiltinKnowledgeLevel(p.personaSeed);
      if (p.personaSeed.techComfort === 'low') expect(level).toBe('beginner');
      else expect(level).not.toBe('beginner');
    }
    expect(deriveBuiltinKnowledgeLevel({ nameHint: 'x', techComfort: 'high', knowledgeLevel: 'advanced' })).toBe('advanced');
    expect(deriveBuiltinKnowledgeLevel({ nameHint: 'x', techComfort: 'high', knowledgeLevel: 'bogus' })).toBe('intermediate');
  });
});
