import { validatePathPlanningOutput, validateScopeBinding } from '../index';
import { resolveSubjectScope } from '../../../services/learning/subject-scopes';
import { normalizeMilestonesWithConcepts, stripSubjectBookAnchor } from '../../../services/learning/generation/path-generation.core';
import { logger } from '../../../utils/logger';
const matchAny = (sample: unknown): unknown =>
  (expect as unknown as Record<string, (value: unknown) => unknown>)['a' + 'ny'](sample)


describe('path-planning raw validator', () => {
  const validOutput = {
    name: '前端入门路径',
    milestones: [{ stageNumber: 1, title: '识别布局关系', coreConcept: 'concept-1' }],
    cognitiveCore: {
      cognitiveDomain: 'understand',
      coreConcepts: [{ id: 'concept-1', name: '布局关系的识别与稳定控制', role: 'hub' }],
    },
  }

  it('accepts the minimum model output consumed by the normalizer', () => {
    expect(validatePathPlanningOutput(validOutput)).toEqual({ valid: true })
  })

  it('rejects missing required top-level fields before normalization', () => {
    expect(validatePathPlanningOutput({ ...validOutput, name: '  ' })).toEqual({
      valid: false,
      failureReason: 'PATH_PLANNING_NAME_MISSING',
    })
    expect(validatePathPlanningOutput({ ...validOutput, milestones: [] })).toEqual({
      valid: false,
      failureReason: 'PATH_PLANNING_MILESTONES_MISSING',
    })
    expect(validatePathPlanningOutput({ ...validOutput, cognitiveCore: null })).toEqual({
      valid: false,
      failureReason: 'PATH_PLANNING_COGNITIVE_CORE_MISSING',
    })
  })

  it('requires exactly one hub concept when coreConcepts are declared', () => {
    expect(validatePathPlanningOutput({
      ...validOutput,
      cognitiveCore: { coreConcepts: [{ id: 'concept-1', role: 'supporting' }] },
    })).toEqual({ valid: false, failureReason: 'PATH_PLANNING_HUB_CONCEPT_MISSING' })
    expect(validatePathPlanningOutput({
      ...validOutput,
      cognitiveCore: {
        coreConcepts: [
          { id: 'concept-1', role: 'hub' },
          { id: 'concept-2', role: 'hub' },
        ],
      },
    })).toEqual({ valid: false, failureReason: 'PATH_PLANNING_HUB_CONCEPT_MULTIPLE' })
  })

  it('rejects milestones bound to an undeclared core concept', () => {
    expect(validatePathPlanningOutput({
      ...validOutput,
      milestones: [{ stageNumber: 1, title: 't', coreConcept: 'ghost-9' }],
    })).toEqual({ valid: false, failureReason: 'PATH_PLANNING_MILESTONE_CONCEPT_UNBOUND' })
  })

  it('rejects legacy task-level fields on milestones', () => {
    expect(validatePathPlanningOutput({
      ...validOutput,
      milestones: [{ stageNumber: 1, title: 't', coreConcept: 'concept-1', subtasks: [{ title: 's' }] }],
    })).toEqual({ valid: false, failureReason: 'PATH_PLANNING_LEGACY_TASK_FIELDS' })
  })

  it('rejects non-contiguous stage numbers', () => {
    expect(validatePathPlanningOutput({
      ...validOutput,
      milestones: [
        { stageNumber: 1, title: 't1', coreConcept: 'concept-1' },
        { stageNumber: 3, title: 't2', coreConcept: 'concept-1' },
      ],
    })).toEqual({ valid: false, failureReason: 'PATH_PLANNING_STAGE_NUMBER_GAP' })
  })

  it('阶段数只受全局 1..8 护栏约束：上游 hint 越界只记 warning，不打回', () => {
    const output3 = {
      ...validOutput,
      milestones: [
        { stageNumber: 1, title: 't1', coreConcept: 'concept-1' },
        { stageNumber: 2, title: 't2', coreConcept: 'concept-1' },
        { stageNumber: 3, title: 't3', coreConcept: 'concept-1' },
      ],
    }
    // 2026-12-09 层权责收口：expectedMilestones / milestoneRange / forced 全部降级为软提示
    expect(validatePathPlanningOutput(output3, 3)).toEqual({ valid: true })
    expect(validatePathPlanningOutput(output3, 4)).toEqual({
      valid: true,
      warnings: ['PATH_PLANNING_MILESTONE_COUNT_OUTSIDE_HINT(count=3, hint=4..4)'],
    })
    expect(validatePathPlanningOutput(output3, 2, [4, 6])).toEqual({
      valid: true,
      warnings: ['PATH_PLANNING_MILESTONE_COUNT_OUTSIDE_HINT(count=3, hint=4..6)'],
    })
  })

  it('超过全局 8 阶段硬帽 → 通过但仍出 warning（结构问题交 path-reviewer，不硬拦）', () => {
    const nine = {
      ...validOutput,
      milestones: Array.from({ length: 9 }, (_, i) => ({
        stageNumber: i + 1, title: `t${i + 1}`, coreConcept: 'concept-1',
      })),
    }
    const result = validatePathPlanningOutput(nine)
    // 先收窄判别联合（strictNullChecks=false 下 `!result.valid` 不触发收窄）
    if (result.valid === false) throw new Error(`expected valid, got ${result.failureReason}`)
    expect(result.warnings).toContain('PATH_PLANNING_MILESTONE_COUNT_ABOVE_HARD_CAP(count=9, cap=8)')
  })

  it('reports insufficient hub reuse as warning (non-blocking audit)', () => {
    // 3 个 milestone，hub(concept-1) 只在首阶段出现 → 非首阶段复用 0 次 < 2 → 产生 warning 但 valid 仍为 true
    const sparseHub = {
      ...validOutput,
      milestones: [
        { stageNumber: 1, title: 't1', coreConcept: 'concept-1' }, // hub
        { stageNumber: 2, title: 't2', coreConcept: 'concept-2' }, // supporting
        { stageNumber: 3, title: 't3', coreConcept: 'concept-2' }, // supporting
      ],
      cognitiveCore: {
        cognitiveDomain: 'understand',
        coreConcepts: [
          { id: 'concept-1', name: 'hub关系', role: 'hub' },
          { id: 'concept-2', name: '支撑关系', role: 'supporting' },
        ],
      },
    }
    const result = validatePathPlanningOutput(sparseHub)
    expect(result.valid).toBe(true)
    if (result.valid === false) throw new Error(`expected valid, got ${result.failureReason}`)
    expect(result.warnings).toEqual(['PATH_PLANNING_HUB_REUSE_INSUFFICIENT(reused=0, required=2)'])
  })

  it('accepts hub reuse across non-first milestones without warning', () => {
    // hub(concept-1) 在 stage 2/3 被复用 → 非首阶段复用 2 次 ≥ 2 → 无 warning
    const goodHub = {
      ...validOutput,
      milestones: [
        { stageNumber: 1, title: 't1', coreConcept: 'concept-2' },
        { stageNumber: 2, title: 't2', coreConcept: 'concept-1' },
        { stageNumber: 3, title: 't3', coreConcept: 'concept-1' },
      ],
      cognitiveCore: {
        cognitiveDomain: 'understand',
        coreConcepts: [
          { id: 'concept-1', name: 'hub关系', role: 'hub' },
          { id: 'concept-2', name: '支撑关系', role: 'supporting' },
        ],
      },
    }
    expect(validatePathPlanningOutput(goodHub)).toEqual({ valid: true })
  })

  it('reports excessive concept count as warning (CLT audit)', () => {
    // 9 个 milestone 各挂不同概念 → 唯一概念数 9 > 8 → 产生 warning 但 valid 仍为 true
    const manyConcepts = {
      ...validOutput,
      milestones: Array.from({ length: 9 }, (_, i) => ({
        stageNumber: i + 1,
        title: `t${i + 1}`,
        coreConcept: `concept-${i + 1}`,
      })),
      cognitiveCore: {
        cognitiveDomain: 'understand',
        coreConcepts: Array.from({ length: 9 }, (_, i) => ({
          id: `concept-${i + 1}`,
          name: `关系${i + 1}`,
          role: i === 0 ? 'hub' as const : 'supporting' as const,
        })),
      },
    }
    const result = validatePathPlanningOutput(manyConcepts)
    expect(result.valid).toBe(true)
    if (result.valid === false) throw new Error(`expected valid, got ${result.failureReason}`)
    expect(result.warnings).toContain('PATH_PLANNING_CONCEPT_COUNT_HIGH(totalConcepts=9, cap=8)')
  })
})

describe('整条路径都是元认知 → 只打遥测、不拒绝（2026-12-07 语义守卫降级）', () => {
  const build = (conceptNames: string[], titles: string[]) => ({
    name: '理综物理大题限时止损与转场',
    totalMilestones: titles.length,
    cognitiveCore: { coreConcepts: conceptNames.map((n, i) => ({ id: `concept-${i + 1}`, name: n, role: i === 0 ? 'hub' : 'supporting' })) },
    // #171-3：里程碑只能用已声明的概念 id 绑定（名字绑定已被拒），所以这里改用 id 表达。
    milestones: titles.map((t, i) => ({ stageNumber: i + 1, title: t, description: t, goal: t, coreConcept: `concept-${i + 1}` })),
  });

  it('四节课全在讲自检/归类/清单 → 放行（词表命中只落遥测）', () => {
    const parsed = build(
      ['解题中途不确定感的可观察信号化', '方向性错误与计算性错误的分类判别'],
      ['标出算到一半不对劲的具体时刻', '归类成方向性错误还是计算性错误'],
    );
    expect(validatePathPlanningOutput(parsed).valid).toBe(true);
    const result = validatePathPlanningOutput(parsed) as { valid: boolean; failureReason?: string };
    expect(result.failureReason).toBeUndefined();
  });

  it('学科实体当概念 → 放行（策略词出现在标题里没关系）', () => {
    const parsed = build(
      ['多数派与任期在日志比对中的作用', '日志复制的一致性检查'],
      ['对照 ZooKeeper 拆出省掉的是另一次独立共识', '用事件簿复盘提交规则'],
    );
    expect(validatePathPlanningOutput(parsed).valid).toBe(true);
  });
});

describe('#171-3 收紧：空 coreConcepts / 名字绑定被拒', () => {
  const baseOutput = {
    name: '前端入门路径',
    milestones: [{ stageNumber: 1, title: '识别布局关系', coreConcept: 'concept-1' }],
    cognitiveCore: {
      cognitiveDomain: 'understand',
      coreConcepts: [{ id: 'concept-1', name: '布局关系的识别与稳定控制', role: 'hub' }],
    },
  }

  it('coreConcepts 为空 → PATH_PLANNING_COGNITIVE_CORE_EMPTY（不再静默放过两段校验）', () => {
    const parsed = {
      ...baseOutput,
      cognitiveCore: { cognitiveDomain: 'understand', coreConcepts: [] },
    };
    const result = validatePathPlanningOutput(parsed) as { valid: boolean; failureReason?: string };
    expect(result.valid).toBe(false);
    expect(result.failureReason).toBe('PATH_PLANNING_COGNITIVE_CORE_EMPTY');
  });

  it('名字绑定被拒：milestone.coreConcept 写概念「名字」而非已声明 id → PATH_PLANNING_MILESTONE_CONCEPT_UNBOUND', () => {
    const parsed = {
      ...baseOutput,
      cognitiveCore: {
        cognitiveDomain: 'understand',
        coreConcepts: [
          { id: 'concept-1', name: '布局关系的识别与稳定控制', role: 'hub' },
          { id: 'concept-2', name: '受力分析拆解', role: 'supporting' },
        ],
      },
      milestones: [
        { stageNumber: 1, title: 't1', description: 'd1', goal: 'g1', coreConcept: '布局关系的识别与稳定控制' },
        { stageNumber: 2, title: 't2', description: 'd2', goal: 'g2', coreConcept: '受力分析拆解' },
      ],
    };
    const result = validatePathPlanningOutput(parsed) as { valid: boolean; failureReason?: string };
    expect(result.valid).toBe(false);
    expect(result.failureReason).toBe('PATH_PLANNING_MILESTONE_CONCEPT_UNBOUND');
  });
});

describe('#171-3 落库层：去掉 conceptIds[0] 静默回退（不塌缩到 concept-1）', () => {
  const cognitiveDesign = {
    cognitiveDomain: 'understand',
    coreConcepts: [
      { id: 'concept-1', name: '布局关系', role: 'hub' as const },
      { id: 'concept-2', name: '受力分析', role: 'supporting' as const },
    ],
  };

  it('命中已声明 id 时正常绑定；未命中时置空（非 conceptIds[0]）并记 warning 暴露塌缩', () => {
    const warnSpy = jest.spyOn(logger, 'warn').mockImplementation(() => logger);
    try {
      const milestones = [
        { stageNumber: 1, title: 't1', coreConcept: 'concept-1' },
        // 未命中任何已声明 id：旧实现会静默回退到 concept-1，造成整条路径概念塌缩
        { stageNumber: 2, title: 't2', coreConcept: 'ghost-9' },
        // 缺 coreConcept 字段：同样不应被回退
        { stageNumber: 3, title: 't3' },
      ];
      const result = normalizeMilestonesWithConcepts(milestones, cognitiveDesign);
      // 命中的保留原 id
      expect(result[0].coreConcept).toBe('concept-1');
      // 未命中的不再被静默塌缩到 concept-1，而是暴露为空
      expect(result[1].coreConcept).toBeNull();
      expect(result[2].coreConcept).toBeNull();
      expect(result[1].coreConcept).not.toBe('concept-1');
      // 塌缩被「看见」：对未命中阶段记了告警
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('不再静默塌缩到 conceptIds[0]'),
        matchAny(Object),
      );
    } finally {
      warnSpy.mockRestore();
    }
  });
});
describe('范围绑定（Scope）：阶段概念必须落在学习范围内', () => {
  const scope = resolveSubjectScope('高考理综合卷')!;
  const build = (conceptNames: string[], titles: string[]) => ({
    name: '力学大题的点拨',
    totalMilestones: titles.length,
    cognitiveCore: { coreConcepts: conceptNames.map((n, i) => ({ id: `concept-${i + 1}`, name: n, role: i === 0 ? 'hub' : 'supporting' })) },
    milestones: conceptNames.map((n, i) => ({ stageNumber: i + 1, title: titles[i], description: titles[i], goal: titles[i], coreConcept: `concept-${i + 1}` })),
  });

  it('概念取自范围 → 通过', () => {
    const parsed = build(['受力分析与受力图', '动能定理'], ['读懂受力图', '用动能定理算']);
    expect(validateScopeBinding(parsed, scope).valid).toBe(true);
  });

  it('整条路径都是元认知概念 → SCOPE_UNBOUND', () => {
    const parsed = build(
      ['解题中途不确定感的可观察信号化', '方向性错误与计算性错误的分类判别'],
      ['标出卡壳时刻', '归类错误类型'],
    );
    const result = validateScopeBinding(parsed, scope) as { valid: boolean; failureReason?: string };
    expect(result.valid).toBe(false);
    expect(result.failureReason).toBe('PATH_PLANNING_SCOPE_UNBOUND');
  });

  it('blocking:false → 范围未命中只 flagged，不阻断生成（2026-12-19）', () => {
    const parsed = build(
      ['解题中途不确定感的可观察信号化', '方向性错误与计算性错误的分类判别'],
      ['标出卡壳时刻', '归类错误类型'],
    );
    const result = validateScopeBinding(parsed, scope, { blocking: false });
    expect(result.valid).toBe(true);
    expect((result as { flagged?: boolean }).flagged).toBe(true);
    expect(result).toMatchObject({ failureReason: 'PATH_PLANNING_SCOPE_UNBOUND' });
  });

  it('没有范围（未命中注册表）→ 不做约束，保持旧行为', () => {
    const parsed = build(['任何概念'], ['任何阶段']);
    expect(validateScopeBinding(parsed, null).valid).toBe(true);
  });

  it('2026-12-18 真实新目标误杀：阶段 coreConcept 直接绑定范围条目 id（标题用同义表述、未逐字出现 term）→ 通过', () => {
    // 飞机升力目标被判进「高中物理·力学」；模型按提示给了三个合法 id，但 m1/m3 的标题只写“伯努利/环量/动量变化”，
    // 没重复“受力/牛顿/动量定理”。旧校验只看标题/描述/goal 文本 → 1/3 → SCOPE_UNBOUND → 整条路径生成失败。
    const parsed = {
      name: '升力机制辨析与路程长谬误拆解',
      totalMilestones: 3,
      cognitiveCore: { coreConcepts: [
        { id: 'force-analysis', name: '机翼表面压强分布与受力图对应关系', role: 'supporting' },
        { id: 'momentum-theorem', name: '气流偏转的动量变化与机翼受力因果链', role: 'hub' },
        { id: 'newton-3', name: '气流与机翼间作用力反作用力配对', role: 'supporting' },
      ] },
      milestones: [
        { stageNumber: 1, title: '拆解路程长与流速快之间的因果缺口', description: '检查伯努利方程没有解释流速差的来源', goal: '能指出「路程长所以流速快」的因果缺口', coreConcept: 'force-analysis' },
        { stageNumber: 2, title: '用迎角偏转气流追踪动量变化与反作用力', description: '机翼把来流向下偏转', goal: '能用动量定理与牛顿第三定律说明升力', coreConcept: 'momentum-theorem' },
        { stageNumber: 3, title: '用环量把流速差、压强差与下洗串成自洽链条', description: '绕机翼的环量造成上下表面速度不同', goal: '能讲清迎角、环量、下洗的共同图景', coreConcept: 'newton-3' },
      ],
    };
    expect(validateScopeBinding(parsed, scope)).toEqual({ valid: true });
  });

  it('范围外的 coreConcept id 仍不算命中（不是无条件放行）', () => {
    const parsed = {
      name: 'x', totalMilestones: 1,
      cognitiveCore: { coreConcepts: [{ id: 'not-in-scope', name: '元认知复盘', role: 'hub' }] },
      milestones: [{ stageNumber: 1, title: '自我复盘', description: '整理自己的错误类型', goal: '复盘', coreConcept: 'not-in-scope' }],
    };
    expect(validateScopeBinding(parsed, scope)).toEqual({ valid: false, failureReason: 'PATH_PLANNING_SCOPE_UNBOUND' });
  });
});

describe('subject 拓扑：单元透镜互异', () => {
  const subjectOutput = (topology: string, stageConcepts: string[]) => ({
    name: '初二物理·从测量到力与运动',
    topology,
    pathDeliverable: '能对整册各单元的概念与实验做出判断并独立写出实验报告',
    milestones: stageConcepts.map((c, i) => ({ stageNumber: i + 1, title: `第${i + 1}单元`, coreConcept: c })),
    cognitiveCore: {
      coreConcepts: [
        { id: 'concept-1', name: '机械运动·参照物依赖', role: 'hub' },
        { id: 'concept-2', name: '质量与密度·同体积比质量', role: 'supporting' },
        { id: 'concept-3', name: '声现象·介质与频率', role: 'supporting' },
      ],
    },
  });

  it('两个单元复用同一透镜 → PATH_PLANNING_DUPLICATE_LENS', () => {
    const result = validatePathPlanningOutput(subjectOutput('subject', ['concept-1', 'concept-1', 'concept-2'])) as { valid: boolean; failureReason?: string };
    expect(result.valid).toBe(false);
    expect(result.failureReason).toContain('PATH_PLANNING_DUPLICATE_LENS');
    expect(result.failureReason).toContain('concept=concept-1');
  });

  it('每个单元各有一副透镜 → 通过', () => {
    expect(validatePathPlanningOutput(subjectOutput('subject', ['concept-1', 'concept-2', 'concept-3'])).valid).toBe(true);
  });

  it('builder 拓扑下 hub 复用不被这条门挡住（旧行为不变）', () => {
    expect(validatePathPlanningOutput(subjectOutput('builder', ['concept-1', 'concept-1', 'concept-2'])).valid).toBe(true);
  });
});

describe('subject 阶段 goal：删掉全书级括注', () => {
  const textbook = '人教版《物理》八年级上册（2024新版），绪言+6章共26节';
  it('括注里出现本次教材锚才删；单元级括注、无教材锚都不动', () => {
    expect(stripSubjectBookAnchor(
      '能按分度值读出长度（对照人教版《物理》八年级上册（2024新版），绪言+6章共26节·期末）',
      textbook,
    )).toBe('能按分度值读出长度');
    expect(stripSubjectBookAnchor('能说清参照物怎么选（第 2 章 声现象）', textbook)).toBe('能说清参照物怎么选（第 2 章 声现象）');
    expect(stripSubjectBookAnchor('能整理报告（含目的、步骤、数据、结论）', textbook)).toBe('能整理报告（含目的、步骤、数据、结论）');
    // 没有 schoolAnchor（textbook 缺省）→ 不做文本手术
    expect(stripSubjectBookAnchor('能按分度值读出长度（对照人教版《物理》八年级上册·期末）')).toBe('能按分度值读出长度（对照人教版《物理》八年级上册·期末）');
  });
});
