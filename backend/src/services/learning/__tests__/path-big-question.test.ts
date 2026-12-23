/**
 * P1 路径锚：cognitiveCore.bigQuestion / skeleton。
 *
 * 两者是可选字段：新生成路径带上（供开场/路径页直接引用），旧路径与旧输出缺省时
 * 不造空壳键、校验也不得因此拒绝。读回入口 parsePathCognitiveDesign 是白名单，
 * 漏字段会让 stage-enrichment / replan 侧拿不到锚。
 */
import {
  normalizeCognitiveDesign,
  buildPathCognitiveDesign,
} from '../generation/path-generation.builders';
import { parsePathCognitiveDesign } from '../learning.helpers';
import {
  PATH_OUTPUT_SKELETON,
  renderPreviousPlanForPrompt,
  validatePathPlanningOutput,
} from '../../../skills/path-planning/path-planning.helpers';
import type { GeneratePathData, PathCognitiveDesign } from '../learning.types';

const baseCore: PathCognitiveDesign = {
  cognitiveDomain: '用属加种差判断教育边界',
  coreConcepts: [
    { id: 'concept-1', name: '教育本质的属加种差界定', role: 'hub' },
    { id: 'concept-2', name: '社会活动不等于多人组织', role: 'supporting' },
  ],
};

const bigQuestion = '教育是什么，为什么海豚顶球不算教育？';
const skeleton = ['教育是有目的地培养人的社会活动。', '社会活动不等于多人或组织。'];

const generateData = { userId: 'u1', description: '教育本质' } as GeneratePathData;

describe('path bigQuestion + skeleton（P1）', () => {
  it('normalizeCognitiveDesign 保留 trim 后的 bigQuestion / skeleton，并丢掉空项', () => {
    const design = normalizeCognitiveDesign({
      ...baseCore,
      bigQuestion: `  ${bigQuestion}  `,
      skeleton: [`  ${skeleton[0]}  `, '', '   ', skeleton[1]],
    }, 'fallback');

    expect(design.bigQuestion).toBe(bigQuestion);
    expect(design.skeleton).toEqual(skeleton);
  });

  it('旧数据缺省时 normalizeCognitiveDesign 不注入空壳键', () => {
    const design = normalizeCognitiveDesign({ ...baseCore }, 'fallback');
    expect(design.bigQuestion).toBeUndefined();
    expect(design.skeleton).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(design, 'bigQuestion')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(design, 'skeleton')).toBe(false);
  });

  it('空白 bigQuestion / 全空 skeleton 视同缺省', () => {
    const design = normalizeCognitiveDesign({
      ...baseCore,
      bigQuestion: '   ',
      skeleton: ['', '   '],
    }, 'fallback');
    expect(Object.prototype.hasOwnProperty.call(design, 'bigQuestion')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(design, 'skeleton')).toBe(false);
  });

  it('buildPathCognitiveDesign 从 analysis.cognitiveCore 透传两者', () => {
    const design = buildPathCognitiveDesign(generateData, {
      cognitiveCore: { ...baseCore, bigQuestion: `  ${bigQuestion}  `, skeleton: [` ${skeleton[0]} `, skeleton[1]] },
    });

    expect(design.bigQuestion).toBe(bigQuestion);
    expect(design.skeleton).toEqual(skeleton);
  });

  it('buildPathCognitiveDesign 兼容旧 cognitiveDesign 别名，旧数据不带锚时仍可构建', () => {
    const aliased = buildPathCognitiveDesign(generateData, {
      cognitiveDesign: { ...baseCore, bigQuestion, skeleton },
    });
    expect(aliased.bigQuestion).toBe(bigQuestion);
    expect(aliased.skeleton).toEqual(skeleton);

    const legacy = buildPathCognitiveDesign(generateData, { cognitiveCore: { ...baseCore } });
    expect(legacy.cognitiveDomain).toBe(baseCore.cognitiveDomain);
    expect(legacy.bigQuestion).toBeUndefined();
    expect(legacy.skeleton).toBeUndefined();
  });

  it('parsePathCognitiveDesign（落库读回白名单）保留两者；旧模板不凭空造键', () => {
    const design = parsePathCognitiveDesign(JSON.stringify({
      cognitiveCore: { ...baseCore, bigQuestion: `  ${bigQuestion}  `, skeleton: [` ${skeleton[0]} `, '', skeleton[1]] },
    }));
    expect(design?.bigQuestion).toBe(bigQuestion);
    expect(design?.skeleton).toEqual(skeleton);

    const legacy = parsePathCognitiveDesign(JSON.stringify({ cognitiveCore: { ...baseCore } }));
    expect(legacy?.cognitiveDomain).toBe(baseCore.cognitiveDomain);
    expect(legacy?.bigQuestion).toBeUndefined();
    expect(legacy?.skeleton).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(legacy, 'bigQuestion')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(legacy, 'skeleton')).toBe(false);
  });

  it('validatePathPlanningOutput 不拒绝旧输出，也接受带锚的新输出', () => {
    const legacyOutput = {
      name: '教育本质与目的判断',
      totalMilestones: 1,
      cognitiveCore: { ...baseCore },
      milestones: [{
        stageNumber: 1,
        title: '用属加种差判断教育边界',
        goal: '能判断新案例是否属于教育',
        coreConcept: 'concept-1',
      }],
    };
    expect(validatePathPlanningOutput(legacyOutput)).toMatchObject({ valid: true });
    expect(validatePathPlanningOutput({
      ...legacyOutput,
      cognitiveCore: { ...baseCore, bigQuestion, skeleton },
    })).toMatchObject({ valid: true });
  });

  it('replan 渲染原路径时带上锚；旧路径不追加这两行', () => {
    const withAnchors = renderPreviousPlanForPrompt({
      name: '教育本质与目的判断',
      cognitiveCore: { ...baseCore, bigQuestion, skeleton },
      milestones: [],
    });
    expect(withAnchors).toContain(`原路径大问题：${bigQuestion}`);
    expect(withAnchors).toContain('1. ' + skeleton[0]);
    expect(withAnchors).toContain('2. ' + skeleton[1]);

    const legacy = renderPreviousPlanForPrompt({ name: '旧路径', cognitiveCore: { ...baseCore } });
    expect(legacy).not.toContain('原路径大问题');
    expect(legacy).not.toContain('原答案骨架');
  });

  it('校验修复骨架包含 bigQuestion / skeleton 字段提示', () => {
    expect(PATH_OUTPUT_SKELETON).toContain('"bigQuestion"');
    expect(PATH_OUTPUT_SKELETON).toContain('"skeleton"');
  });
});
