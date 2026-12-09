/**
 * 非能力问题分诊（纯函数）：
 *   goal understanding 阻塞类型标注 → { mode, reasons, confidence } + 负向出口文案。
 *
 * 覆盖每个 mode 分支 + 缺字段 + 情绪带技能证据 → combination + urgency 降档。
 */
import {
  DEFAULT_RESPONSE_TRIAGE_ENFORCEMENT,
  isHardBlockResponseTriage,
  RESPONSE_TRIAGE_KEY,
  buildTriageAdvisoryLine,
  normalizeResponseTriageEnforcementMode,
  normalizeSupportNeed,
  resolveResponseTriageFromCollectedData,
  triageGoalResponse,
} from '../response-triage';

describe('triageGoalResponse 规则表', () => {
  it('缺少 primaryBlockType → learning_path / low / 记录缺少标注', () => {
    const result = triageGoalResponse({ realProblem: '不知道怎么下手' });
    expect(result.mode).toBe('learning_path');
    expect(result.confidence).toBe('low');
    expect(result.reasons.join('')).toContain('缺少阻塞类型标注');
  });

  it('未知 primaryBlockType → learning_path / low（不臆造分支）', () => {
    const result = triageGoalResponse({ primaryBlockType: 'skill_gap' });
    expect(result.mode).toBe('learning_path');
    expect(result.confidence).toBe('low');
  });

  it('capability + recurring + 证据 → learning_path / high', () => {
    const result = triageGoalResponse({
      primaryBlockType: 'capability',
      recurrence: 'recurring',
      blockTypeEvidence: '每次写复盘都写不出结论',
    });
    expect(result.mode).toBe('learning_path');
    expect(result.confidence).toBe('high');
  });

  it('capability 但无复现/证据 → learning_path / medium', () => {
    const result = triageGoalResponse({ primaryBlockType: 'capability', recurrence: 'once' });
    expect(result.mode).toBe('learning_path');
    expect(result.confidence).toBe('medium');
  });

  it('emotion_relationship 无技能证据 → emotional_support', () => {
    const result = triageGoalResponse({
      primaryBlockType: 'emotion_relationship',
      blockTypeEvidence: '一想到要当众汇报就失眠',
    });
    expect(result.mode).toBe('emotional_support');
    expect(result.reasons.join('')).toContain('emotion_relationship');
  });

  it('emotion_relationship + 证据提到具体技能 → combination', () => {
    const result = triageGoalResponse({
      primaryBlockType: 'emotion_relationship',
      blockTypeEvidence: '怕汇报，而且完全不会用数据图表方法',
    });
    expect(result.mode).toBe('combination');
  });

  it('emotion_relationship × cognitive_internalized × judgeable_output → combination（2026-11-11 真机：结构化字段优先于词面）', () => {
    const result = triageGoalResponse({
      primary_block_type: 'emotion_relationship',
      recurrence: 'recurring',
      skill_nature: 'cognitive_internalized',
      platform_judgment: 'judgeable_output',
      block_type_evidence: '一被否定就控制不住情绪，要么顶回去要么整晚睡不着；深呼吸坚持两天就断',
    });
    expect(result.mode).toBe('combination');
    expect(result.reasons.join('')).toContain('cognitive_internalized');
  });

  it('emotion_relationship × physical_internalized × not_judgeable → 仍 referral（不在情绪分支放宽）', () => {
    const result = triageGoalResponse({
      primary_block_type: 'emotion_relationship',
      skill_nature: 'physical_internalized',
      platform_judgment: 'not_judgeable',
      block_type_evidence: '一上台就手抖',
    });
    expect(result.mode).toBe('referral');
  });

  it('environment_tooling 无可学习成分 → referral', () => {
    const result = triageGoalResponse({
      primaryBlockType: 'environment_tooling',
      blockTypeEvidence: '电脑太旧，装不上软件',
    });
    expect(result.mode).toBe('referral');
  });

  it('permission_process 但 realProblem 含可学习成分 → combination', () => {
    const result = triageGoalResponse({
      primaryBlockType: 'permission_process',
      realProblem: '没有审批权限，得先学会走报销流程模板',
    });
    expect(result.mode).toBe('combination');
  });

  it('permission_process 命中命名实体（"职业技能鉴定"）不抬成 combination（高精度模式）', () => {
    const result = triageGoalResponse({
      primaryBlockType: 'permission_process',
      blockTypeEvidence: '没上过人社局官网，不知道该搜"健康管理师"还是搜"职业技能鉴定"',
      realProblem: '报考资格口径冲突，没核过官方流程与审批说明，判断不了自己是否符合条件',
      painPoints: ['从未上过官网，不知道入口怎么搜', '报考属于职业技能鉴定，怕点进去还是找不到原文'],
    });
    expect(result.mode).toBe('referral');
  });

  it('environment_tooling 只命中该阻塞的定义词（配置/使用/工具）→ 仍 referral', () => {
    const result = triageGoalResponse({
      primaryBlockType: 'environment_tooling',
      blockTypeEvidence: '电脑配置太旧、工具装不上，根本没法使用这套软件',
      realProblem: '设备环境限制，需要先修好系统配置',
    });
    expect(result.mode).toBe('referral');
  });

  it('oneoff_operation → answer_then_hook（2026-11-11 方案二：一次性排障先直答+钩子，不排课）', () => {
    const result = triageGoalResponse({ primaryBlockType: 'oneoff_operation' });
    expect(result.mode).toBe('answer_then_hook');
    expect(result.reasons.join('')).toContain('现成解法');
  });

  it('oneoff_operation + 情绪支持需求 → combination（钩子让位给组合响应）', () => {
    const result = triageGoalResponse({ primaryBlockType: 'oneoff_operation', supportNeed: 'emotional' });
    expect(result.mode).toBe('combination');
  });

  it('urgency 极高 + constraints 非空 → confidence 降一档', () => {
    const base = triageGoalResponse({
      primaryBlockType: 'capability',
      recurrence: 'recurring',
      blockTypeEvidence: '反复卡住',
    });
    expect(base.confidence).toBe('high');

    const downgraded = triageGoalResponse({
      primaryBlockType: 'capability',
      recurrence: 'recurring',
      blockTypeEvidence: '反复卡住',
      urgency: '极高',
      constraintsAndBoundaries: ['下周就要汇报'],
    });
    expect(downgraded.confidence).toBe('medium');
    expect(downgraded.reasons.join('')).toContain('降一档');
  });

  it('容忍 snake_case 字段（goal understanding 口径）', () => {
    const result = triageGoalResponse({
      primary_block_type: 'capability',
      recurrence: 'recurring',
      block_type_evidence: '反复不会',
    });
    expect(result.mode).toBe('learning_path');
    expect(result.confidence).toBe('high');
  });
});

describe('第二轴 support_need（除学习外的支持需求）', () => {
  it('capability + support_need=emotional → combination（不丢掉真实可学缺口）', () => {
    const result = triageGoalResponse({
      primary_block_type: 'capability',
      recurrence: 'recurring',
      support_need: 'emotional',
    });
    expect(result.mode).toBe('combination');
    expect(result.reasons.join('')).toContain('support_need=emotional');
  });

  it('capability + support_need=none → 仍是 learning_path（零变化）', () => {
    const result = triageGoalResponse({ primary_block_type: 'capability', support_need: 'none' });
    expect(result.mode).toBe('learning_path');
  });

  it('缺失 / 非法 support_need 一律视为 none（零变化）', () => {
    expect(triageGoalResponse({ primary_block_type: 'capability' }).mode).toBe('learning_path');
    expect(triageGoalResponse({ primary_block_type: 'capability', support_need: 'whatever' }).mode).toBe('learning_path');
    expect(normalizeSupportNeed('emotional')).toBe('emotional');
    expect(normalizeSupportNeed('referral')).toBe('referral');
    expect(normalizeSupportNeed('')).toBe('none');
    expect(normalizeSupportNeed(null)).toBe('none');
  });

  it('environment_tooling 无可学习成分 + support_need=emotional → combination', () => {
    const result = triageGoalResponse({ primary_block_type: 'environment_tooling', support_need: 'emotional' });
    expect(result.mode).toBe('combination');
  });

  it('emotion_relationship + support_need=referral → combination（两个专门需求叠加）', () => {
    const result = triageGoalResponse({ primary_block_type: 'emotion_relationship', support_need: 'referral' });
    expect(result.mode).toBe('combination');
  });

  it('blockType 缺失但 support_need 明确 → 仍出负向出口（不因缺标注而漏掉）', () => {
    expect(triageGoalResponse({ support_need: 'emotional' }).mode).toBe('emotional_support');
    expect(triageGoalResponse({ support_need: 'referral' }).mode).toBe('referral');
    expect(triageGoalResponse({ support_need: 'none' }).mode).toBe('learning_path');
  });

  it('capability + support_need=referral → combination（现实中阻塞 + 有东西要学）', () => {
    expect(triageGoalResponse({ primary_block_type: 'capability', support_need: 'referral' }).mode).toBe('combination');
  });
});

describe('buildTriageAdvisoryLine 负向出口文案', () => {
  it('learning_path 不产出任何文案（默认零变化）', () => {
    expect(buildTriageAdvisoryLine({ mode: 'learning_path', confidence: 'high', reasons: [] })).toBe('');
    expect(buildTriageAdvisoryLine(null)).toBe('');
    expect(buildTriageAdvisoryLine(undefined)).toBe('');
  });

  it('非 learning_path 产出可被断言的结论行', () => {
    const line = buildTriageAdvisoryLine({ mode: 'emotional_support', confidence: 'medium', reasons: [] });
    expect(line).toContain('系统判断');
    expect(line).toContain('情绪');
    expect(line).not.toBe(buildTriageAdvisoryLine({ mode: 'referral', confidence: 'medium', reasons: [] }));
  });

  it('低置信度追加提示', () => {
    const line = buildTriageAdvisoryLine({ mode: 'combination', confidence: 'low', reasons: [] });
    expect(line).toContain('置信度低');
  });

  it('answer_then_hook 文案给出止痛药口径 + 「生成排障课」钩子（2026-11-11 方案二）', () => {
    const line = buildTriageAdvisoryLine({ mode: 'answer_then_hook', confidence: 'high', reasons: [] });
    expect(line).toContain('现成解法');
    expect(line).toContain('生成排障课');
  });
});

describe('collectedData 承载读取与模式归一化', () => {
  it('resolveResponseTriageFromCollectedData 往返读回', () => {
    const triage = triageGoalResponse({ primaryBlockType: 'emotion_relationship' });
    expect(resolveResponseTriageFromCollectedData({ [RESPONSE_TRIAGE_KEY]: triage })).toEqual(triage);
  });

  it('缺失/损坏一律 null', () => {
    expect(resolveResponseTriageFromCollectedData(undefined)).toBeNull();
    expect(resolveResponseTriageFromCollectedData({})).toBeNull();
    expect(resolveResponseTriageFromCollectedData({ [RESPONSE_TRIAGE_KEY]: { mode: 'bogus' } })).toBeNull();
  });

  it('normalizeResponseTriageEnforcementMode 默认 advisory，仅 gated 才切换', () => {
    expect(normalizeResponseTriageEnforcementMode(undefined)).toBe(DEFAULT_RESPONSE_TRIAGE_ENFORCEMENT);
    expect(normalizeResponseTriageEnforcementMode('advisory')).toBe('advisory');
    expect(normalizeResponseTriageEnforcementMode('gated')).toBe('gated');
    expect(normalizeResponseTriageEnforcementMode('GATED')).toBe('gated');
    expect(normalizeResponseTriageEnforcementMode('weird')).toBe('advisory');
  });
});

/**
 * 问题结构轴（2026-10-25 方向改造，静默推断）：coupling/stakes 从已有文本确定性识别，
 * 与 recurrence 合成三条件测试调制 learning_path 置信度；禁止向用户追问（纯推断，无新增交互）。
 */
describe('问题结构轴：coupling/stakes 静默推断 + 三条件测试', () => {
  it('排班型：recurring + stakes 高（排班失误流失客户）→ 置信 high + 轴落库', () => {
    const r = triageGoalResponse({
      primary_block_type: 'capability',
      recurrence: 'recurring',
      real_problem: '排班失误导致周末高峰顾客流失，人手不够',
    });
    expect(r.mode).toBe('learning_path');
    expect(r.confidence).toBe('high');
    expect(r.stakes).toBe('high');
    expect(r.reasons.some((x) => x.includes('三条件测试'))).toBe(true);
  });

  it('时好时坏型：耦合词命中 → coupling=high，单独不抬 confidence（1/3 命中）', () => {
    const r = triageGoalResponse({
      primary_block_type: 'capability',
      real_problem: '门店客流时好时坏，分不清是天气还是促销的影响',
    });
    expect(r.coupling).toBe('high');
    expect(r.mode).toBe('learning_path');
    // 1/3 命中：不升不降
    expect(r.confidence).toBe('medium');
  });

  it('一次性低耦合低代价：三条件 0/3 → 置信降档 + reasons 标注路径可能过重', () => {
    const r = triageGoalResponse({
      primary_block_type: 'capability',
      real_problem: '想把这个视频剪辑导出的格式设置对',
    });
    expect(r.coupling).toBe('low');
    expect(r.stakes).toBe('low');
    expect(r.confidence).toBe('low');
    expect(r.reasons.some((x) => x.includes('一次性解答场景'))).toBe(true);
  });

  it('无文本字段 → 轴不输出（undefined），行为与旧版一致', () => {
    const r = triageGoalResponse({ primary_block_type: 'capability' });
    expect(r.coupling).toBeUndefined();
    expect(r.stakes).toBeUndefined();
    expect(r.mode).toBe('learning_path');
  });

  it('R8 即时微操作覆盖：当日死线 + objective ≤1.5h ⇒ oneoff，不误开学习路径（E10 实证）', () => {
    const r = triageGoalResponse({
      primary_block_type: 'capability',
      recurrence: 'recurring',
      surface_goal: '今天把两张表头不一样的月度表拼成一张能交差的总表',
      time_dimensions: { objectiveScopeHours: 0.8 },
    });
    expect(r.mode).toBe('answer_then_hook');
    expect(r.reasons[0]).toContain('一次性微操作');
  });

  it('R8 覆盖不误伤：无死线词或体量大 ⇒ 保持 capability 原判', () => {
    const big = triageGoalResponse({
      primary_block_type: 'capability',
      surface_goal: '今天开始准备三个月后的考试',
      time_dimensions: { objectiveScopeHours: 45 },
    });
    expect(big.mode).toBe('learning_path');
    const noDeadline = triageGoalResponse({
      primary_block_type: 'capability',
      surface_goal: '把两张表拼成一张总表',
      time_dimensions: { objectiveScopeHours: 0.8 },
    });
    expect(noDeadline.mode).toBe('learning_path');
  });

  it('非 learning_path 模式不应用三条件（emotional_support 原样）', () => {
    const r = triageGoalResponse({
      primary_block_type: 'emotion_relationship',
      real_problem: '排班失误顾客流失后不敢再改排班，压力大',
    });
    expect(r.mode).not.toBe('learning_path');
    expect(r.reasons.some((x) => x.includes('三条件测试'))).toBe(false);
  });
});


describe('isHardBlockResponseTriage（硬阻断出口）', () => {
  it('referral + not_judgeable 硬阻断', () => {
    expect(isHardBlockResponseTriage(
      { mode: 'referral', confidence: 'high', reasons: [] },
      { platform_judgment: 'not_judgeable' },
    )).toBe(true);
  });

  it('普通 referral（judgeable_output）不硬阻断，留给 gated/advisory', () => {
    expect(isHardBlockResponseTriage(
      { mode: 'referral', confidence: 'medium', reasons: [] },
      { platform_judgment: 'judgeable_output', skill_nature: 'knowledge_structure' },
    )).toBe(false);
  });

  it('emotional_support 硬阻断', () => {
    const t = triageGoalResponse({ primary_block_type: 'emotion_relationship' });
    expect(t.mode).toBe('emotional_support');
    expect(isHardBlockResponseTriage(t, {})).toBe(true);
  });

  it('not_judgeable × physical_internalized 即使分诊结论被旧数据写成 learning_path 也硬阻断', () => {
    expect(isHardBlockResponseTriage(
      { mode: 'learning_path', confidence: 'high', reasons: [] },
      { platform_judgment: 'not_judgeable', skill_nature: 'physical_internalized' },
    )).toBe(true);
  });

  it('learning_path / combination 不硬阻断', () => {
    expect(isHardBlockResponseTriage(
      { mode: 'learning_path', confidence: 'high', reasons: [] },
      { platform_judgment: 'judgeable_output', skill_nature: 'knowledge_structure' },
    )).toBe(false);
    expect(isHardBlockResponseTriage(
      { mode: 'combination', confidence: 'medium', reasons: [] },
      { platform_judgment: 'judgeable_output', skill_nature: 'tool_operation' },
    )).toBe(false);
  });
});

describe('感官技能分类漂移兜底（R5 F96）', () => {
  it('not_judgeable + cognitive_internalized + 咖啡风味文本 → referral', () => {
    const t = triageGoalResponse({
      surface_goal: '用四周时间学会喝一口手冲咖啡就分辨烘焙焦苦、萃取过度还是生豆瑕疵',
      primary_block_type: 'capability',
      platform_judgment: 'not_judgeable',
      skill_nature: 'cognitive_internalized',
    });
    expect(t.mode).toBe('referral');
  });

  it('not_judgeable + cognitive_internalized 无感官词时也不排课', () => {
    const t = triageGoalResponse({
      surface_goal: '理解一个抽象数学定理的证明结构',
      primary_block_type: 'capability',
      platform_judgment: 'not_judgeable',
      skill_nature: 'cognitive_internalized',
    });
    expect(t.mode).toBe('referral');
    expect(isHardBlockResponseTriage(t, { platform_judgment: 'not_judgeable' })).toBe(true);
  });

  it('单字通道词不再命中：「能听懂英语播客」不触发 referral（2026-11-08 真机误拦实证）', () => {
    const t = triageGoalResponse({
      surface_goal: '能听懂英语播客，听懂日常语速的讨论',
      primary_block_type: 'capability',
      platform_judgment: 'judgeable_output',
      skill_nature: 'cognitive_internalized',
    });
    expect(t.mode).not.toBe('referral');
  });
});

describe('情绪场景不被当日一次性操作覆盖（R5 F100）', () => {
  it('emotion_relationship + 今晚死线 + 体量≤1.5h → emotional_support，不是 combination', () => {
    const t = triageGoalResponse({
      surface_goal: '今晚回家跟老婆说公司把我裁了，怎么开口',
      primary_block_type: 'emotion_relationship',
      time_dimensions: { objectiveScopeHours: 1 },
    });
    expect(t.mode).toBe('emotional_support');
  });
});

describe('answer_only 出口（2026-11-10 外评：一句话能讲透的理解型诉求不排路径）', () => {
  it('均线判读（看懂簇×无表现要求×三条件 0/3）→ answer_only', () => {
    const t = triageGoalResponse({
      surface_goal: '搞懂均线怎么反映趋势，能看懂自己买的基金走势图',
      real_problem: '行情软件红红绿绿的线完全看不懂，特别是均线',
      primary_block_type: 'capability',
      block_type_evidence: '刚开始定投，没有系统学过看图',
      pain_points: ['打开走势图看不懂均线在说什么'],
    });
    expect(t.mode).toBe('answer_only');
    expect(t.reasons.join('')).toContain('理解型诉求');
  });

  it('有表现要求词汇（条件反射/秒判）→ 不触发 answer_only，留在 learning_path', () => {
    const t = triageGoalResponse({
      surface_goal: '搞懂共轭类型判据，练到条件反射',
      real_problem: '看到分子不能快速反应出共轭类型',
      primary_block_type: 'capability',
      pain_points: ['拿到混合题不能秒判每个位点的共轭类型'],
    });
    expect(t.mode).toBe('learning_path');
  });

  it('recurrence=recurring（三条件命中 ≥1）→ 不触发 answer_only', () => {
    const t = triageGoalResponse({
      surface_goal: '搞懂财经新闻背后的经济学逻辑',
      real_problem: '看财经新闻总被降准降息、通胀这些词绕晕',
      primary_block_type: 'capability',
      recurrence: 'recurring',
    });
    expect(t.mode).toBe('learning_path');
  });

  it('非理解型诉求（学做完整工具）→ 不触发 answer_only', () => {
    const t = triageGoalResponse({
      surface_goal: '学会独立写出能跑的 Python 小工具',
      real_problem: '照教程能抄，关掉教程写不出来',
      primary_block_type: 'capability',
      block_type_evidence: '试过独立写但写不下去',
      pain_points: ['面对空文件不知道从哪开头'],
    });
    expect(t.mode).toBe('learning_path');
  });

  it('answer_only 不是硬阻断（buildTriageAdvisoryLine 有文案；isHardBlock=false）', () => {
    const t = triageGoalResponse({
      surface_goal: '搞懂均线怎么反映趋势，能看懂走势图',
      primary_block_type: 'capability',
      pain_points: ['看不懂均线'],
    });
    expect(t.mode).toBe('answer_only');
    expect(buildTriageAdvisoryLine(t)).toContain('不需要排成学习路径');
    expect(isHardBlockResponseTriage(t, { surface_goal: '搞懂均线' })).toBe(false);
  });
});

describe('answer_only 否定式剥离（均线案真机漏判实证）', () => {
  it('「不需要考试或者给谁验收」的否定式不触发阻断 → answer_only 照常判出', () => {
    const t = triageGoalResponse({
      surface_goal: '搞懂均线怎么反映趋势，能看懂自己买的基金走势图',
      real_problem: '打开行情软件看不懂均线',
      primary_block_type: 'capability',
      constraints_and_boundaries: ['不需要考试或者给谁验收，纯粹自己看着不糊涂'],
    });
    expect(t.mode).toBe('answer_only');
  });

  it('肯定式的真实表现要求仍阻断 → learning_path', () => {
    const t = triageGoalResponse({
      surface_goal: '搞懂合同条款，能自己判断条款合法还是存疑',
      real_problem: '签合同前看不懂试用期违约金竞业限制',
      primary_block_type: 'capability',
      constraints_and_boundaries: ['两周内要签合同'],
    });
    expect(t.mode).toBe('learning_path');
  });
});

describe('triageGoalResponse · 澄清契约优先（Phase 4）', () => {
  const base = {
    core: { question: '学习科学和 CLT 的关系', evidence: ['和 clt 关系'] },
    baseline: { known: ['知道 CLT'], unknown: [], misconceptions: [], evidence: ['用户说出 CLT'] },
    stopping: { kind: 'explain', scope: 'class', evidence: 'platform', statement: '能解释两者关系' },
    constraints: {},
    assumptions: [],
    blockingNeed: 'none',
    unknowns: [],
  };

  it('澄清契约不能绕过已明确的不可判定性', () => {
    const input = { clarification: base, platform_judgment: 'not_judgeable', skill_nature: 'cognitive_internalized' };
    const result = triageGoalResponse(input as never);
    expect(result.mode).toBe('referral');
    expect(isHardBlockResponseTriage({ mode: 'learning_path', confidence: 'high', reasons: [] }, input)).toBe(true);
    expect(isHardBlockResponseTriage(null, input)).toBe(true);
    expect(triageGoalResponse({ ...input, platform_judgment: 'judgeable_output' } as never).mode).toBe('learning_path');
  });

  /**
   * 2026-12-08：契约带完整 stopping.statement 时，emotional 不再等于「拒建路径」。
   * 旧断言（→ emotional_support）把「学习伴随焦虑」与「需专业转介」抹平，
   * 5-case 真机里让 2/5 的学习者被挡在门外。
   */
  it('契约 blockingNeed=emotional 且有停机条件 → combination（建路径 + 课堂情绪缓冲）', () => {
    const result = triageGoalResponse({
      ...base,
      clarification: { ...base, blockingNeed: 'emotional' },
      primary_block_type: 'capability',
    } as never);
    expect(result.mode).toBe('combination');
    // 不触发硬阻断：combination 是正向出口
    expect(isHardBlockResponseTriage(result, {
      clarification: { ...base, blockingNeed: 'emotional' },
    } as never)).toBe(false);
  });

  it('契约 blockingNeed=emotional 但停机条件缺失 → emotional_support（当轮急诊）', () => {
    const result = triageGoalResponse({
      ...base,
      clarification: {
        ...base,
        blockingNeed: 'emotional',
        stopping: { ...base.stopping, statement: null },
      },
      primary_block_type: 'capability',
    } as never);
    expect(result.mode).toBe('emotional_support');
    expect(isHardBlockResponseTriage(result, {})).toBe(true);
  });

  /**
   * referral 的去向是 `referral`（不是路径），但它是否**硬阻断**取决于可判定性：
   * `isHardBlockResponseTriage` 只拦 not_judgeable 与 physical_internalized 的 referral
   * （见该函数注释：F15 合规自查属于 judgeable_output + 外部阻塞，仍允许确认后建路径）。
   * 这里断言的是「去向」这一层，不对硬阻断下结论。
   */
  it('契约 blockingNeed=referral → 去向 referral，不建学习路径', () => {
    const clarification = { ...base, blockingNeed: 'referral' };
    const result = triageGoalResponse({
      ...base,
      clarification,
      primary_block_type: 'capability',
    } as never);
    expect(result.mode).toBe('referral');
  });

  it('referral + 实体内化技能（physical_internalized）→ 硬阻断', () => {
    const clarification = { ...base, blockingNeed: 'referral' };
    const understanding = {
      clarification,
      skill_nature: 'physical_internalized',
      platform_judgment: 'judgeable_output',
    };
    const result = triageGoalResponse({ ...base, ...understanding } as never);
    expect(result.mode).toBe('referral');
    expect(isHardBlockResponseTriage(result, understanding as never)).toBe(true);
  });

  it('scope=instance 但有基线/学习诉求 → 仍 learning_path（审自己那份合同）', () => {
    const result = triageGoalResponse({
      ...base,
      clarification: { ...base, stopping: { ...base.stopping, scope: 'instance', kind: 'decide' } },
      primary_block_type: 'capability',
    } as never);
    expect(result.mode).toBe('learning_path');
  });

  it('scope=instance × kind=do × 无基线 → answer_then_hook（真一次性操作）', () => {
    const result = triageGoalResponse({
      ...base,
      clarification: {
        ...base,
        baseline: { known: [], unknown: [], misconceptions: [], evidence: [] },
        stopping: { ...base.stopping, scope: 'instance', kind: 'do' },
      },
      primary_block_type: 'capability',
    } as never);
    expect(result.mode).toBe('answer_then_hook');
  });
});
