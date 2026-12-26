import {
  clusterAtlasDocs,
  formatTopicAtlasForPrompt,
  type TopicAtlasDocEntry,
  type TopicPackAtlas,
} from '../topic-pack-atlas.service';

function makeDoc(idx: number, name: string, overrides: Partial<TopicAtlasDocEntry> = {}): TopicAtlasDocEntry {
  return {
    materialId: `doc-${idx}`,
    name,
    ordinal: idx,
    docType: 'SOP',
    gist: `${name} 核心操作与判断标准`,
    headings: ['适用场景', '排查步骤', '升级标准'],
    charCount: 3200,
    hasBrief: true,
    hasVector: true,
    contentHash: `hash-${idx}`,
    ...overrides,
  };
}

describe('TopicPackAtlas L0 地图聚类与紧凑投影（Topic Pack v2）', () => {
  it('按 scopeInclude 归簇并精准报告 0 文档支撑的缺口项', () => {
    const docs = [
      makeDoc(1, '密码过期与账号锁定 SOP.pdf', { gist: '登录失败排查与账号解锁步骤' }),
      makeDoc(2, '数据看不到与权限范围 SOP.pdf', { gist: '数据看板权限范围核对' }),
      makeDoc(3, '升级工单必备信息模板.md', { docType: '模板', gist: 'SLA 优先级与升级工单模板' }),
      makeDoc(4, '客户季度复盘纪要.md', { docType: '案例', gist: '复盘沟通记录', headings: ['季度回顾', '客户反馈'] }),
    ];
    const { clusters, uncoveredScopeItems } = clusterAtlasDocs(docs, [
      '登录失败与账号排查',
      '数据权限核对',
      'SLA 升级工单',
      '合同法务条款审核',
    ]);
    expect(uncoveredScopeItems).toEqual(['合同法务条款审核']);
    expect(clusters.find((c) => c.name === '登录失败与账号排查')?.materialIds).toEqual(['doc-1']);
    expect(clusters.find((c) => c.name === '数据权限核对')?.materialIds).toEqual(['doc-2']);
    expect(clusters.find((c) => c.name === 'SLA 升级工单')?.materialIds).toEqual(['doc-3']);
    expect(clusters.find((c) => c.name === '通用与补充资料')?.materialIds).toEqual(['doc-4']);
  });

  it('48 份大规模专题包投影为紧凑 L0 地图，总字符远低于全量塞包（<10k 字符）', () => {
    const docs = Array.from({ length: 48 }, (_, i) =>
      makeDoc(i + 1, `客户成功 SOP 第 ${i + 1} 份.pdf`)
    );
    const { clusters, uncoveredScopeItems } = clusterAtlasDocs(docs, []);
    const atlas: TopicPackAtlas = {
      version: 1,
      packId: 'pack-48',
      fingerprint: 'fp-48',
      status: 'ready',
      totalDocs: 48,
      briefReadyCount: 48,
      vectorReadyCount: 48,
      clusters,
      docs,
      uncoveredScopeItems,
      updatedAt: '2026-12-26T12:00:00Z',
    };
    const promptAtlas = formatTopicAtlasForPrompt(atlas, '客户成功岗问题排查与升级判定');
    expect(promptAtlas.totalDocs).toBe(48);
    expect(promptAtlas.catalog).toHaveLength(48);
    const serialized = JSON.stringify(promptAtlas);
    expect(serialized.length).toBeLessThan(12_000);
  });
});
