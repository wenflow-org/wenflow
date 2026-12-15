/**
 * 专题包投影档位（2026-12-07）：
 * - 无专题时与既有常量**逐字段相等**（存量零变化）；
 * - 有专题时升到 12 份档位；
 * - `extractPromptMaterials` 在容器带 topicPackId 时自动升档。
 */
import {
  PATH_MATERIAL_LIMITS,
  STAGE_MATERIAL_LIMITS,
  TEACHING_MATERIAL_LIMITS,
  TOPIC_PATH_MATERIAL_LIMITS,
  TOPIC_STAGE_MATERIAL_LIMITS,
  TOPIC_TEACHING_MATERIAL_LIMITS,
  extractPromptMaterials,
  hasTopicPackScope,
  limitsForMaterialScope,
  type PromptMaterialLimits,
} from '../material-prompt-projection';

function buildPack(materialId: string, sections: number) {
  return {
    pack: {
      materialId,
      name: `${materialId}.md`,
      tldr: '摘要',
      sections: Array.from({ length: sections }, (_, i) => ({ id: `s${i}`, title: `章节${i}` })),
      keyPoints: Array.from({ length: sections }, (_, i) => ({ text: `要点${i}`, cite: `要点${i}` })),
    },
  };
}

describe('limitsForMaterialScope（档位选择）', () => {
  it('default 与既有常量逐字段相等', () => {
    expect(limitsForMaterialScope('path', 'default')).toEqual(PATH_MATERIAL_LIMITS);
    expect(limitsForMaterialScope('stage', 'default')).toEqual(STAGE_MATERIAL_LIMITS);
    expect(limitsForMaterialScope('teaching', 'default')).toEqual(TEACHING_MATERIAL_LIMITS);
  });

  it('缺省 scope 等同 default（向后兼容）', () => {
    expect(limitsForMaterialScope('path')).toEqual(PATH_MATERIAL_LIMITS);
  });

  it('topic 档位放宽份数到 12、收紧单份载荷', () => {
    for (const limits of [TOPIC_PATH_MATERIAL_LIMITS, TOPIC_STAGE_MATERIAL_LIMITS, TOPIC_TEACHING_MATERIAL_LIMITS]) {
      expect(limits.maxMaterials).toBe(12);
    }
    expect(TOPIC_PATH_MATERIAL_LIMITS.maxSections).toBeLessThan(PATH_MATERIAL_LIMITS.maxSections);
    expect(TOPIC_STAGE_MATERIAL_LIMITS.maxSections).toBeLessThan(STAGE_MATERIAL_LIMITS.maxSections);
  });

  it('档位函数返回值与导出常量同源', () => {
    expect(limitsForMaterialScope('path', 'topic')).toEqual(TOPIC_PATH_MATERIAL_LIMITS);
    expect(limitsForMaterialScope('stage', 'topic')).toEqual(TOPIC_STAGE_MATERIAL_LIMITS);
    expect(limitsForMaterialScope('teaching', 'topic')).toEqual(TOPIC_TEACHING_MATERIAL_LIMITS);
  });
});

describe('hasTopicPackScope', () => {
  it('识别顶层 / resources / normalizedInput 三个位置的 topicPackId', () => {
    expect(hasTopicPackScope({ topicPackId: 'x' })).toBe(true);
    expect(hasTopicPackScope({ resources: { topicPackId: 'x' } })).toBe(true);
    expect(hasTopicPackScope({ normalizedInput: { topicPackId: 'x' } })).toBe(true);
    expect(hasTopicPackScope({ normalizedInput: { resources: { topicPackId: 'x' } } })).toBe(true);
  });

  it('识别 topicScope.id', () => {
    expect(hasTopicPackScope({ topicScope: { id: 'abc' } })).toBe(true);
  });

  it('空值/空串/topicScope 无 id 都判否', () => {
    expect(hasTopicPackScope(null)).toBe(false);
    expect(hasTopicPackScope({})).toBe(false);
    expect(hasTopicPackScope({ topicPackId: '   ' })).toBe(false);
    expect(hasTopicPackScope({ topicScope: {} })).toBe(false);
    expect(hasTopicPackScope({ topicPackId: 123 })).toBe(false);
  });
});

describe('extractPromptMaterials 自动升档', () => {
  const packs = Array.from({ length: 12 }, (_, i) => buildPack(`m${i}`, 30));

  it('无专题：只取 3 份（存量行为不变）', () => {
    const out = extractPromptMaterials({ resources: { materials: packs } }, PATH_MATERIAL_LIMITS);
    expect(out?.length).toBe(3);
  });

  it('带 topicPackId：取到 12 份', () => {
    const out = extractPromptMaterials(
      { topicPackId: '5f0c2b1e-1111', resources: { materials: packs } },
      PATH_MATERIAL_LIMITS
    );
    expect(out?.length).toBe(12);
  });

  it('带 topicPackId 时单份章节数按专题档位收紧', () => {
    const out = extractPromptMaterials(
      { topicPackId: '5f0c2b1e-1111', resources: { materials: packs } },
      PATH_MATERIAL_LIMITS
    );
    expect(out?.[0]?.sections?.length).toBe(TOPIC_PATH_MATERIAL_LIMITS.maxSections);
  });

  it('显式传入自定义 limits 时不被升档覆盖（显式优先）', () => {
    const custom: PromptMaterialLimits = { maxMaterials: 5, maxSections: 3, maxKeyPoints: 2, maxTldrChars: 100 };
    const out = extractPromptMaterials(
      { topicPackId: '5f0c2b1e-1111', resources: { materials: packs } },
      custom
    );
    expect(out?.length).toBe(5);
    expect(out?.[0]?.sections?.length).toBe(3);
  });

  it('teaching 层同样升档到 12 份', () => {
    const out = extractPromptMaterials(
      { topicPackId: '5f0c2b1e-1111', resources: { materials: packs } },
      TEACHING_MATERIAL_LIMITS
    );
    expect(out?.length).toBe(12);
  });
});
