/**
 * 2026-12-13 修复：路径层「提示词投影」与「materialRefs 逐字核对」必须同档。
 *
 * 背景：path-planning 的核对侧曾固定用默认 3 份档，而提示词侧专题包已按 12 份投影。
 * 模型引用第 4–12 份资料时，quote 在 3 份里匹配不到 → 被静默丢弃。
 * 实测 10 份资料的专题包，路径只落下 1 份（其余引文被吞）。
 */
import { resolvePathPromptMaterials } from '../path-planning.helpers';
import { normalizeMaterialRefs } from '../../../services/materials/material-refs';

function pack(index: number) {
  return {
    status: 'ok',
    pack: {
      materialId: `m-${index}`,
      title: `资料${index}`,
      sourceUrl: `attachment://doc-${index}.md`,
      tldr: `摘要${index}`,
      sections: [{ id: 's-1', title: `第${index}份的章节` }],
      keyPoints: [{ text: `要点${index}`, cite: `原文${index}`, sourceUrl: `attachment://doc-${index}.md` }],
    },
    provenance: [],
    coverage: { covered: [], missing: [] },
    notes: [],
  };
}

const TEN = Array.from({ length: 10 }, (_, i) => pack(i + 1));

describe('resolvePathPromptMaterials · 专题包 12 份档', () => {
  it('无专题标记时保持既有 3 份档（存量零变化）', () => {
    const materials = resolvePathPromptMaterials({ resources: { materials: TEN } })!;
    expect(materials).toHaveLength(3);
    expect(materials.map((m) => m.materialId)).toEqual(['m-1', 'm-2', 'm-3']);
  });

  it('带 topicPackId 时投影到 12 份档，10 份全部保留', () => {
    const materials = resolvePathPromptMaterials({
      resources: { materials: TEN, topicPackId: 'pack-1' },
    })!;
    expect(materials).toHaveLength(10);
    expect(materials[9].materialId).toBe('m-10');
  });

  it('第 10 份资料的引文能被逐字核对保留（修复前会被静默丢弃）', () => {
    const topicMaterials = resolvePathPromptMaterials({
      resources: { materials: TEN, topicPackId: 'pack-1' },
    });
    const kept = normalizeMaterialRefs(
      [{ packIndex: 9, sectionId: 's-1', quote: '原文10' }],
      topicMaterials
    );
    expect(kept).toHaveLength(1);
    expect(kept[0].materialId).toBe('m-10');

    // 反证：默认 3 份档下同一条引用核对不到（这正是修复前的行为）
    const legacyMaterials = resolvePathPromptMaterials({ resources: { materials: TEN } });
    const dropped = normalizeMaterialRefs(
      [{ packIndex: 9, sectionId: 's-1', quote: '原文10' }],
      legacyMaterials
    );
    expect(dropped).toHaveLength(0);
  });
});
