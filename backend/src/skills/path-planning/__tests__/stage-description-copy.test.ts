import * as fs from 'fs';
import * as path from 'path';
import { assessStageDescriptionCopy } from '../stage-copy-quality';
import { buildPathValidationRepairNotice } from '../path-planning.helpers';

function stages(descriptions: string[]) {
  return descriptions.map((description, index) => ({
    stageNumber: index + 1,
    title: `阶段 ${index + 1}`,
    description,
    goal: `阶段 ${index + 1} 验收`,
  }));
}

describe('R15 阶段简介模板重复检测 assessStageDescriptionCopy', () => {
  it('识别 R15 同构模板：阶段 2/3/4 都以「沿/用问题转向串联哲学史分期的脉络主线」起句', () => {
    const result = assessStageDescriptionCopy(stages([
      '从泰勒斯到亚里士多德的本原追问入手，看清早期希腊哲学如何用自然与目的解释世界。',
      '沿问题转向串联哲学史分期的脉络主线，理清从本体论转向认识论的关键节点。',
      '用问题转向串联哲学史分期的脉络主线，看清康德如何把认识论的边界推到主体一侧。',
      '继续沿问题转向串联哲学史分期的脉络主线，比较黑格尔与马克思如何处理历史与自由。',
    ]));
    expect(result.valid).toBe(false);
    const mainline = result.issues.find((issue) => issue.code === 'MAINLINE_TEMPLATE_REPEATED');
    expect(mainline?.stageNumbers).toEqual([2, 3, 4]);
    expect(result.failureReason).toContain('PATH_PLANNING_STAGE_COPY_TEMPLATE');
    expect(result.failureReason).toContain('stages=2,3,4');
  });

  it('识别换宾语的历史路径复读：「沿着/回到外部冲击与内部回应的主线」', () => {
    const result = assessStageDescriptionCopy(stages([
      '从鸦片战争后的外部压力入手，理清列强冲击如何打破旧秩序并逼出清廷的改革回应。',
      '沿着外部冲击与内部回应的主线，对比洋务改器物、戊戌改制度、辛亥改政体三次尝试。',
      '回到外部冲击与内部回应的主线，看清辛亥革命后中央权威真空如何引出军阀割据。',
      '沿着外部压力与内部回应的主线，看民族危机如何重组各方力量并改变政治格局。',
      '回到秩序重建与力量对比的主线，理清解放战争中力量对比如何变化并走向新中国成立。',
    ]));
    expect(result.valid).toBe(false);
    expect(result.issues.some((issue) => issue.code === 'MAINLINE_TEMPLATE_REPEATED'
      && issue.stageNumbers.join(',') === '2,3,4,5')).toBe(true);
    expect(result.issues.some((issue) => issue.code === 'SHARED_LONG_PHRASE'
      && issue.stageNumbers.includes(2) && issue.stageNumbers.includes(3))).toBe(true);
  });

  it('仅 2 个阶段复用同一句「回到…主线」也会被识别', () => {
    const result = assessStageDescriptionCopy(stages([
      '从请求 Timing 分段入手，看清 DNS、TCP、TLS 与服务端响应各占多少耗时。',
      '回到请求链路主线，看清文件体积与并发数如何放大传输与排队耗时。',
      '回到请求链路主线，对照 Network 时间线把真实加载耗时归到具体环节。',
    ]));
    expect(result.valid).toBe(false);
    expect(result.issues[0]).toMatchObject({ code: 'MAINLINE_TEMPLATE_REPEATED', stageNumbers: [2, 3] });
  });

  it('正常阶段不误伤：每阶段有独有对象/动作/产出的职业选择路径', () => {
    const result = assessStageDescriptionCopy(stages([
      '围绕你手上这份具体 offer，把现金、奖金、期权归属与兑现条件逐项拆开，换算成同一口径的可比总包。',
      '回到这份 offer 的岗位与团队信息，把成长空间和团队文化从感觉判断转成可观察信号：岗位天花板、汇报关系、团队流动与协作痕迹。',
      '沿同一份 offer 的公司与行业信息，判断行业与公司所处阶段，把「稳不稳」落到具体风险来源。',
      '把通勤与家庭代价折算成时间与可承受度纳入整体权衡，在维度冲突时先定底线与权重并给出最终建议。',
    ]));
    expect(result).toEqual({ valid: true, issues: [] });
  });

  it('单阶段偶尔用一次「回到…主线」不误伤', () => {
    const result = assessStageDescriptionCopy(stages([
      '通过日常定价与消费两难场景，看清心理账户和参照点如何悄悄改写人对得失的判断。',
      '用日常消费与风险选择的正反例，对比直觉启发式何时省力有效、何时会因参照点偏移与损失厌恶而系统性误判。',
      '回到教育本质这条主线，看清社会结构如何制约教育，以及教育如何反作用于社会。',
    ]));
    expect(result.valid).toBe(true);
  });

  it('正常阶段不误伤：共享 8–13 字领域短语（无模板标记）不算模板', () => {
    const result = assessStageDescriptionCopy(stages([
      '从「这类知识怎样才算学会」入手，用知识类型与认知层级两个维度把常见方法放到同一张谱系上。',
      '聚焦 PBL 与苏格拉底式提问，看清两者驱动学习的方式不同，适合的目标类型与组织流程也不同。',
      '把前四阶段的知识收拢成一次完整判断，先定位知识类型与认知层级，再选适配方法与评价证据。',
    ]));
    expect(result.valid).toBe(true);
  });

  it('识别无「主线」字样的长句照抄（≥14 字共现）', () => {
    const result = assessStageDescriptionCopy(stages([
      '从一份实际课程大纲入手，标出每个单元的目标、活动与评价方式。',
      '拿同一份大纲做改写，把课程目标转化为可观察的学习表现后再逐条配评价任务。',
      '对照同伴的版本，把课程目标转化为可观察的学习表现作为统一判据，指出两份大纲的差异。',
    ]));
    expect(result.valid).toBe(false);
    expect(result.issues.some((issue) => issue.code === 'SHARED_LONG_PHRASE')).toBe(true);
  });

  it('空输入/单阶段/未知结构不抛错也不误报', () => {
    expect(assessStageDescriptionCopy(undefined).valid).toBe(true);
    expect(assessStageDescriptionCopy([]).valid).toBe(true);
    expect(assessStageDescriptionCopy([{}]).valid).toBe(true);
    expect(assessStageDescriptionCopy(stages(['回到教育本质这条主线，看清教育与社会的关系。'])).valid).toBe(true);
  });

  it('失败原因可映射到针对性的重写提示（只重写重复 description，不改其他字段）', () => {
    const notice = buildPathValidationRepairNotice('PATH_PLANNING_STAGE_COPY_TEMPLATE(stages=2,3,4; sample=沿问题转向…)');
    expect(notice).toContain('只重写这些重复阶段');
    expect(notice).toContain('不要为了差异化删掉阶段递进逻辑');
  });
});

describe('R15 path-planning prompt 契约锁', () => {
  const promptPath = path.resolve(__dirname, '../../../../../prompts/core/path-planning.yaml');
  const prompt = fs.readFileSync(promptPath, 'utf8');

  it('要求每阶段 description 写本阶段独有对象/任务/产出，禁止复读衔接套话', () => {
    expect(prompt).toContain('每阶段的 `description` 必须写明本阶段独有的对象/问题、要做的动作或产出');
    expect(prompt).toContain('禁止把「回到/沿着/继续沿…主线」「在新场景中复用它」「承接上阶段…」这类同一句衔接套话复制到 2 个及以上阶段');
    expect(prompt).toContain('禁止 2 个及以上阶段复用同一句衔接套话/开场模板');
    expect(prompt).toContain('最终自检：逐条默读 2–4 阶段的 `description`');
  });

  it('澄清 hub 复用是内容回扣而非固定开场句', () => {
    expect(prompt).toContain('复用的是概念与解释力，**不是**把「回到/沿着…主线」当成固定开场句复制到每一段');
  });

  it('示例不再示范「回到…主线」开场模板', () => {
    expect(prompt).not.toContain('回到参照点与得失评估主线');
    expect(prompt).toContain('用日常消费与风险选择的正反例，对比直觉启发式何时省力有效');
  });
});
