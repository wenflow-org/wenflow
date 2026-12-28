/**
 * 方向包 × C 端额外资料 × 渐进式 Path 统一融合回归测试（2026-12-27）：
 * 1) 三类角色（topic_pack / learner_extra / web_reference）确定性标定；
 * 2) 轨 A 保护：方向包二次 RAG 绝不挤掉 C 端初始与中途追加资料（始终保底置顶）；
 * 3) 轨 B 双路渐进 RAG：previousStageOutcome 缺口信号（prerequisiteGaps/contractGaps）驱动方向包补课文档召回；
 * 4) 自适应切片：多文档方向包/个人场景资料在末阶段不再被三分位窗口切掉开头定义，单本线性教材仍保留三分位窗口；
 * 5) 非专题渐进式路径中途追加 C 端资料后，下一阶段设计与课堂上下文立即可见；
 * 6) 方向包软归档（archiveMaterial）：退出活跃列表与向量索引，但历史正文仍可读防在学路径引用 404。
 */
export {};

import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  archiveMaterial,
  listMaterials,
  readMaterial,
  readRecord,
  writeMaterial,
  VECTOR_SIDECAR_SUFFIX,
  materialPrimaryDir,
  type MaterialRecord,
} from '../material-store';
import { buildPackFromMaterial } from '../material-pack.builder';
import {
  buildPromptFriendlyMaterials,
  extractPathExtraMaterialIds,
  STAGE_MATERIAL_LIMITS,
  topicMaterialOwnerKey,
} from '../material-prompt-projection';
import {
  buildGapRemediationQuery,
  resolveStageMaterialsForMilestone,
} from '../stage-materials-resolver';
import { resolvePathMaterialsForTeaching } from '../../ai-teaching/teaching-context-materials';
import { deriveReplanSignal } from '../../learner/LearnerSnapshotService';
import * as docRetrieval from '../material-doc-retrieval.service';
import * as semanticOrder from '../material-semantic-order';

function makeUuid(n: number): string {
  const hex = String(n).padStart(12, '0');
  return `11111111-2222-3333-4444-${hex}`;
}

function makeRecord(overrides: Partial<MaterialRecord> & { id: string; userId: string; name: string }): MaterialRecord {
  return {
    ext: '.md',
    format: 'text',
    size: 500,
    charCount: 500,
    structure: {
      pageCount: null,
      slideCount: 0,
      sheetCount: 0,
      headingCount: 4,
      tableCount: 0,
      listCount: 0,
      paragraphCount: 4,
      chunkCount: 4,
    },
    anchors: [
      { heading: '第一章 核心定义与前置条件', location: '', preview: `${overrides.name} 的第一章核心定义与判定前置条件说明。` },
      { heading: '第二章 标准排查步骤', location: '', preview: `${overrides.name} 的第二章标准排查步骤与判断依据。` },
      { heading: '第三章 异常边界案例', location: '', preview: `${overrides.name} 的第三章常见边界错误与升级动作。` },
    ],
    warnings: [],
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

describe('方向包 × C 端额外资料 × 渐进式 Path 统一融合', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wenflow-fusion-'));
  const prevUploadDir = process.env.MATERIAL_UPLOAD_DIR;
  const prevSemanticDisabled = process.env.MATERIAL_SEMANTIC_DISABLED;

  beforeAll(() => {
    process.env.MATERIAL_UPLOAD_DIR = tmpDir;
    process.env.MATERIAL_SEMANTIC_DISABLED = '1';
  });

  afterAll(() => {
    if (prevUploadDir === undefined) delete process.env.MATERIAL_UPLOAD_DIR;
    else process.env.MATERIAL_UPLOAD_DIR = prevUploadDir;
    if (prevSemanticDisabled === undefined) delete process.env.MATERIAL_SEMANTIC_DISABLED;
    else process.env.MATERIAL_SEMANTIC_DISABLED = prevSemanticDisabled;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('确定性标定三类融合角色：topic_pack / learner_extra / web_reference', () => {
    const topicRec = makeRecord({ id: makeUuid(1), userId: topicMaterialOwnerKey('cs-pack'), name: '工单SLA规范.md' });
    const learnerRec = makeRecord({ id: makeUuid(2), userId: 'u_learner_1', name: '我司真实客诉样本.md' });
    const webRec = makeRecord({
      id: makeUuid(3),
      userId: 'u_learner_1',
      name: 'RFC9111.md',
      origin: 'web',
      sourceUrl: 'https://www.rfc-editor.org/rfc/rfc9111',
    });

    const body = '# 第一章\n\n详细规范正文内容用于校验角色字段透传。';
    expect(buildPackFromMaterial(topicRec, body).pack?.materialRole).toBe('topic_pack');
    expect(buildPackFromMaterial(learnerRec, body).pack?.materialRole).toBe('learner_extra');
    expect(buildPackFromMaterial(webRec, body).pack?.materialRole).toBe('web_reference');
  });

  it('三轨 Stage 融合：C 端初始+中途追加资料保底置顶，方向包按「阶段目标 + 上阶段缺口」双路召回补课文档', async () => {
    const userId = 'u_fusion_prog';
    const topicPackId = 'cs-ops-pack';
    const topicOwner = topicMaterialOwnerKey(topicPackId);

    // 1) 写入 8 份方向包文档（其中 doc 7 专门讲权限范围排查，不在初始规划的前 4 份里）
    const topicRecords: MaterialRecord[] = [];
    for (let i = 1; i <= 8; i += 1) {
      const id = makeUuid(100 + i);
      const name = i === 7
        ? '数据看不到与权限范围判定SOP.md'
        : i === 6
          ? 'P1工单升级与响应SLA规范.md'
          : `方向包常规手册-${i}.md`;
      const rec = makeRecord({ id, userId: topicOwner, name });
      writeMaterial(rec, `# 第一章 核心规则\n\n${name} 的完整核心规则与操作标准正文。`);
      topicRecords.push(rec);
    }

    // 2) 写入 2 份 C 端个人资料（1 份初始挂载，1 份学完 Stage 1 后中途追加）
    const initialLearnerRec = makeRecord({
      id: makeUuid(201),
      userId,
      name: '我的周报客诉复盘.md',
    });
    writeMaterial(initialLearnerRec, '# 客户投诉记录\n\n客户反馈登录正常但看不到华东区营收看板。');

    const midPathExtraRec = makeRecord({
      id: makeUuid(202),
      userId,
      name: '本周新增真实工单导出.md',
    });
    writeMaterial(midPathExtraRec, '# 新增工单\n\n工单 #8821：大客户要求 15 分钟内给出 P1 升级答复并核查权限。');

    // Mock 文档级检索：主路命中 SLA 规范（doc 6），补缺路命中权限范围 SOP（doc 7）
    jest.spyOn(docRetrieval, 'rankMaterialsForQuery').mockImplementation(async ({ records, query, topK }) => {
      const scored = records.map((record) => {
        let score = 0.2;
        if (query.includes('SLA') && record.name.includes('SLA')) score = 0.98;
        if (query.includes('权限范围') && record.name.includes('权限范围')) score = 0.97;
        return {
          record,
          score,
          lexicalScore: score,
          semanticScore: null,
          rerankScore: null,
          topChunkTitle: null,
        };
      });
      scored.sort((a, b) => b.score - a.score);
      return scored.slice(0, topK ?? 6);
    });
    jest.spyOn(semanticOrder, 'buildSectionSemanticOrder').mockResolvedValue(null);

    // 初始规划快照只带了 1 份个人资料 + 前 4 份方向包资料
    const initialPacks = [
      buildPackFromMaterial(initialLearnerRec, '# 客户投诉记录\n\n客户反馈登录正常但看不到华东区营收看板。'),
      ...topicRecords.slice(0, 4).map((r) => buildPackFromMaterial(r, `# 第一章 核心规则\n\n${r.name} 正文。`)),
    ];

    const normalizedInput = {
      topicPackId,
      resources: { materials: initialPacks },
    };

    const stage2Materials = await resolveStageMaterialsForMilestone({
      normalizedInput,
      milestone: {
        id: 'ms-2',
        stageNumber: 2,
        title: '工单升级与响应 SLA 实战判定',
        goal: '掌握 P1/P2 工单升级判定与 SLA 响应规范',
      },
      stageCount: 3,
      userId,
      pathExtraMaterialIds: [midPathExtraRec.id],
      previousStageOutcome: {
        prerequisiteGaps: ['权限范围判定与角色数据隔离'],
        contractGaps: ['数据看不到时的权限核验顺序'],
      },
    });

    expect(stage2Materials).not.toBeNull();
    const list = stage2Materials!;

    // 断言 1：两份 C 端个人资料（中途追加 + 初始挂载）都保底置顶，未被方向包二次 RAG 挤出
    expect(list[0].materialId).toBe(midPathExtraRec.id);
    expect(list[0].materialRole).toBe('learner_extra');
    expect(list[1].materialId).toBe(initialLearnerRec.id);
    expect(list[1].materialRole).toBe('learner_extra');

    // 断言 2：方向包主路（SLA 规范）与补缺路（权限范围 SOP）均被动态召回并标为 topic_pack
    const slaDoc = list.find((m) => m.materialId === makeUuid(106));
    const permDoc = list.find((m) => m.materialId === makeUuid(107));
    expect(slaDoc?.materialRole).toBe('topic_pack');
    expect(permDoc?.materialRole).toBe('topic_pack');

    // 断言 3：总份数受控 ≤10
    expect(list.length).toBeLessThanOrEqual(10);
  });

  it('自适应切片：单本线性长教材在末阶段仍走三分位位置窗口，方向包/个人多文档走语义全篇不切掉第 1 节', () => {
    const sections = Array.from({ length: 24 }, (_, idx) => ({
      id: `s-${idx + 1}`,
      title: idx === 0 ? '核心定义与准入标准' : `第${idx + 1}节 进阶细节`,
      summary: '',
    }));
    const keyPoints = Array.from({ length: 24 }, (_, idx) => ({
      text: `要点${idx + 1}`,
      cite: `原文引文${idx + 1}`,
      sourceUrl: 'attachment://doc.md',
    }));
    const basePack = {
      status: 'ok',
      pack: {
        title: '示例文档',
        publisher: null,
        sourceTier: 'unknown',
        sourceUrl: 'attachment://doc.md',
        materialId: makeUuid(301),
        origin: 'upload',
        materialRole: 'topic_pack',
        version: null,
        fetchedAt: '2026-12-27T00:00:00.000Z',
        license: null,
        tldr: '概要',
        sections,
        keyPoints,
      },
      provenance: [],
      coverage: { covered: [], missing: [] },
      notes: [],
    };

    // 1) 线性长教材（默认 window 模式）在 Stage 3/3 → 切到尾部 s-17..s-24
    const linearStage3 = buildPromptFriendlyMaterials(
      [basePack],
      STAGE_MATERIAL_LIMITS,
      { stageNumber: 3, stageCount: 3 }
    )!;
    expect(linearStage3[0].sections[0].id).toBe('s-17');

    // 2) 多文档方向包/个人场景（projectionMode='semantic'）在 Stage 3/3 → 保留第 1 节核心定义（或按语义全篇排序）
    const semanticStage3 = buildPromptFriendlyMaterials(
      [{ ...basePack, projectionMode: 'semantic' }],
      STAGE_MATERIAL_LIMITS,
      { stageNumber: 3, stageCount: 3 }
    )!;
    expect(semanticStage3[0].sections[0].id).toBe('s-1');
    expect(semanticStage3[0].sections[0].title).toBe('核心定义与准入标准');

    // 有语义名次时，从全篇 24 节中直接按语义名次选 Top-8，不受 Stage 3 三分位尾部限制
    const rankMap = new Map<string, number>([
      [`${makeUuid(301)}::s-1`, 0],
      [`${makeUuid(301)}::s-5`, 1],
      [`${makeUuid(301)}::s-20`, 2],
    ]);
    const semanticRankedStage3 = buildPromptFriendlyMaterials(
      [{ ...basePack, projectionMode: 'semantic' }],
      STAGE_MATERIAL_LIMITS,
      { stageNumber: 3, stageCount: 3 },
      rankMap,
      true
    )!;
    expect(semanticRankedStage3[0].sections.slice(0, 3).map((s) => s.id)).toEqual(['s-1', 's-5', 's-20']);
  });

  it('非专题渐进式路径中途追加 C 端资料 → Stage 2 与课堂上下文均可立即读取（3 份初始 + 2 份中途追加不被淘汰）', async () => {
    jest.spyOn(semanticOrder, 'buildSectionSemanticOrder').mockResolvedValue(null);
    const userId = 'u_non_topic_mid';
    const initialRecs = [1, 2, 3].map((i) => {
      const rec = makeRecord({ id: makeUuid(410 + i), userId, name: `初始参考资料-${i}.md` });
      writeMaterial(rec, `# 初始章节 ${i}\n\n这是第 ${i} 份初始资料的常规背景正文内容。`);
      return rec;
    });
    const extraRec1 = makeRecord({ id: makeUuid(401), userId, name: '我的一周真实日程与专注力记录.md' });
    writeMaterial(extraRec1, '# 一周日程记录\n\n周二下午连续被消息打断 6 次，无法进入深度工作。');
    const extraRec2 = makeRecord({ id: makeUuid(402), userId, name: '我的期中错题本.md' });
    writeMaterial(extraRec2, '# 函数单调性错题\n\n复合函数同增异减判断时漏了定义域约束。');

    // 即使相关性排序故意把 3 份初始资料排在前面，中途显式追加的新资料仍必须保底进入紧接的 Stage 2
    jest.spyOn(docRetrieval, 'rankMaterialsForQuery').mockImplementation(async ({ records, topK }) =>
      records.slice(0, topK ?? 3).map((record) => ({
        record,
        score: 0.9,
        lexicalScore: 0.9,
        semanticScore: null,
        rerankScore: null,
        topChunkTitle: null,
      }))
    );

    const template = {
      normalizedInput: {
        resources: {
          materials: initialRecs.map((rec) =>
            buildPackFromMaterial(rec, `# 初始章节\n\n${rec.name} 常规背景正文内容。`)
          ),
        },
      },
      extraMaterials: {
        materialIds: [extraRec1.id, extraRec2.id],
        updatedAt: new Date().toISOString(),
      },
    };
    expect(extractPathExtraMaterialIds(template)).toEqual([extraRec1.id, extraRec2.id]);

    // 1) Stage 2 渐进设计：2 份中途新挂资料保底置顶，且 3 份初始资料一并保留（非方向包放宽至 5 槽）
    const stageMaterials = await resolveStageMaterialsForMilestone({
      normalizedInput: template.normalizedInput,
      milestone: { id: 'ms-2', stageNumber: 2, title: '时间块防打断实战', goal: '建立抗打断工作流' },
      stageCount: 4,
      userId,
      pathExtraMaterialIds: extractPathExtraMaterialIds(template),
    });
    expect(stageMaterials).toHaveLength(5);
    expect(stageMaterials![0].materialId).toBe(extraRec1.id);
    expect(stageMaterials![0].materialRole).toBe('learner_extra');
    expect(stageMaterials![1].materialId).toBe(extraRec2.id);
    expect(stageMaterials![1].materialRole).toBe('learner_extra');

    // 2) 课堂上下文也可立即读到该中途追加资料
    const teachingMaterials = resolvePathMaterialsForTeaching(JSON.stringify(template), userId);
    expect(teachingMaterials).not.toBeNull();
    expect(teachingMaterials![0].materialId).toBe(extraRec1.id);
    expect(teachingMaterials![0].materialRole).toBe('learner_extra');
  });

  it('方向包软归档 archiveMaterial：退出活跃列表与向量侧车，但历史正文仍可读防渐进式在学路径引用 404', () => {
    const topicOwner = topicMaterialOwnerKey('archive-safety-pack');
    const rec = makeRecord({ id: makeUuid(501), userId: topicOwner, name: '旧版升级流程SOP.md' });
    writeMaterial(rec, '# 旧版升级流程\n\n历史阶段 1 曾引用本节内容。');
    const sidecarPath = path.join(materialPrimaryDir(topicOwner), `${rec.id}${VECTOR_SIDECAR_SUFFIX}`);
    fs.writeFileSync(sidecarPath, JSON.stringify({ model: 'test', chunks: [] }), 'utf-8');

    expect(listMaterials(topicOwner).some((item) => item.id === rec.id)).toBe(true);
    expect(fs.existsSync(sidecarPath)).toBe(true);

    // 软归档
    expect(archiveMaterial(topicOwner, rec.id)).toBe(true);

    // 活跃列表不再出现 & 向量侧车已清理
    expect(listMaterials(topicOwner).some((item) => item.id === rec.id)).toBe(false);
    expect(listMaterials(topicOwner, { includeArchived: true }).some((item) => item.id === rec.id)).toBe(true);
    expect(fs.existsSync(sidecarPath)).toBe(false);

    // 但历史在学路径通过 readRecord / readMaterial 回看原文仍 100% 成功（不 404）
    const historicalRecord = readRecord(topicOwner, rec.id);
    const historicalContent = readMaterial(topicOwner, rec.id);
    expect(historicalRecord?.archivedAt).toBeTruthy();
    expect(historicalContent?.markdown).toContain('历史阶段 1 曾引用本节内容');
  });

  it('buildGapRemediationQuery：剥离固定先修外壳与空泛标签，只保留真实概念词并去重', () => {
    const q = buildGapRemediationQuery({
      prerequisitePatches: [
        '先修缺口（本课补课额度已用完）',
        '先修：“一手来源”和“转述来源”有什么区别',
        '先修缺口：账号角色继承模型',
      ],
      prerequisiteGaps: ['权限范围判定'],
      contractGaps: ['权限范围判定', 'SLA 分级时限'],
      stillLearning: ['工单升级模板'],
    });
    expect(q).toBe('“一手来源”和“转述来源”有什么区别；账号角色继承模型；权限范围判定；SLA 分级时限；工单升级模板');
    expect(buildGapRemediationQuery({ prerequisitePatches: ['先修缺口（本课补课额度已用完）'] })).toBe('');
  });

  it('2026-12-27 审计修复：渐进式路径仅完成 Stage 1（2/2 任务但 1/6 里程碑）不误报 path_completed，且不吞掉 fatigue_high 降速建议', () => {
    const signal = deriveReplanSignal({
      dynamicState: {
        metrics: { lss: 4, ktl: 5, lf: 9.2, lsb: -4 },
        fatigueRisk: 'high',
        recentTrend: 'steady',
        recommendedPacing: 'slow_down',
        recommendedInteraction: { hintTiming: 'early', encouragement: 'high', challenge: 'low' },
      } as never,
      learningControlState: { paceMode: 'recover' } as never,
      knowledgeMemory: {
        globalSignals: { fragileConcepts: [], strugglingConcepts: [], severeStrugglingConcepts: [] },
        globalBackground: { blockedFoundations: [] },
        currentPath: {
          learningPathId: 'lp_prog_1',
          pathTitle: 'AI 思维方向包',
          progress: {
            totalMilestones: 6,
            completedMilestones: 1,
            totalTasks: 2,
            completedTasks: 2,
          },
          prerequisiteGaps: [],
        },
      } as never,
    });
    expect(signal.reasonCodes).not.toContain('path_completed');
    expect(signal.reasonCodes).toContain('fatigue_high');
    expect(signal.recommendation).toBe('slow_down');
    expect(signal.shouldSuggest).toBe(true);
  });
});
