/**
 * Path 阶段联网搜索 + 文档解析优化回归测试（2026-12-26）：
 * 1) 联网采集分段抓取（先 Top-3 再回落）、快速直入库跳过冗余抽取 LLM、并发 queries/needs、AbortSignal 透传；
 * 2) 向量索引单飞去重（ensureMaterialVectorIndex 并发只调一次 embedTexts）；
 * 3) findWebRecordByTitle 短词误命中修复；
 * 4) 课件型 PDF 放行 vs 扫描件 PDF 拒收、PDF 页眉脚清洗与中文断行修复、.txt 章节结构恢复、超长文档自适应分块。
 */
export {};

import fs from 'fs';
import os from 'os';
import path from 'path';
import type { FetchContentItem, FetchResponse } from '../../fetch/types';
import type { SearchResponse, SearchResultItem } from '../../search/types';
import {
  classifySourceTier,
  collectMaterialForGoal,
  collectMaterialPack,
  isLikelyBotWallPage,
  passesDeterministicFastIngestGuard,
  rankSources,
  topicMatchesHaystack,
  type MaterialCollectorProviderDeps,
} from '../../../skills/path-material-collect';
import {
  cleanPdfExtractedMarkdown,
  evaluateTextLayer,
  isProseTextLine,
  parseDocument,
} from '../document-parser';
import { chunkMaterialMarkdown, MAX_MATERIAL_CHUNKS } from '../material-chunker';
import { buildSectionCoordinate } from '../material-section-coordinate';
import { sanitizeWebMaterialText } from '../material-web-clean';
import { normalizeWebTextStructure } from '../material-web-structure';
import { findWebRecordByTitle, ingestWebMaterial } from '../material-web-ingest.service';
import * as embeddingService from '../../embedding';
import { ensureMaterialVectorIndex } from '../material-semantic.service';
import { writeMaterial, type MaterialRecord } from '../material-store';

function makeSearchItem(index: number, url: string, title = `指南来源 ${index}`): SearchResultItem {
  return {
    position: index,
    title,
    url,
    snippet: '正文摘要',
    provider: 'tinyfish',
  };
}

function makeContentItem(url: string, text: string, title = '权威学习指南'): FetchContentItem {
  return {
    url,
    title,
    text,
    provider: 'tinyfish',
  };
}

describe('Path 阶段联网搜索优化（分段抓取 / 快速直入库 / 并发 / AbortSignal）', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wenflow-opt-web-'));
  const prevUploadDir = process.env.MATERIAL_UPLOAD_DIR;

  beforeAll(() => {
    process.env.MATERIAL_UPLOAD_DIR = tmpDir;
  });

  afterAll(() => {
    if (prevUploadDir === undefined) delete process.env.MATERIAL_UPLOAD_DIR;
    else process.env.MATERIAL_UPLOAD_DIR = prevUploadDir;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('分段抓取：5 条候选且前 3 条已命中可用正文 → fetchWeb 只发 1 次（仅前 3 条），不浪费抓后 2 条', async () => {
    const urls = [
      'https://a.gov.cn/1',
      'https://b.gov.cn/2',
      'https://c.gov.cn/3',
      'https://d.edu.cn/4',
      'https://e.edu.cn/5',
    ];
    const fetchWeb = jest.fn(async (req: { urls: string[] }): Promise<FetchResponse> => ({
      results: [makeContentItem(req.urls[0], '健康领域包含身心状况、动作发展与生活习惯三部分核心内容。')],
      errors: [],
      provider: 'tinyfish',
      attempts: ['tinyfish'],
      latencyMs: 5,
    }));
    const extract = jest.fn(async () => ({
      title: '《学习指南》',
      keyPoints: [{ text: '健康领域三部分', cite: '健康领域包含身心状况、动作发展与生活习惯三部分核心内容' }],
    }));
    const deps: Partial<MaterialCollectorProviderDeps> = {
      searchWeb: jest.fn(async (): Promise<SearchResponse> => ({
        query: 'q',
        provider: 'tinyfish',
        attempts: ['tinyfish'],
        latencyMs: 1,
        page: 0,
        results: urls.map((u, i) => makeSearchItem(i, u)),
      })),
      fetchWeb,
      extract,
      gateMaterial: jest.fn(async () => null),
    };

    const result = await collectMaterialPack({ title: '《学习指南》', queries: ['q1'] }, { deps });
    expect(result.status).toBe('partial'); // 1 usable < 3 attempted
    expect(fetchWeb).toHaveBeenCalledTimes(1);
    expect(fetchWeb.mock.calls[0][0].urls).toEqual(urls.slice(0, 3));
  });

  it('分段抓取回落：前 3 条全失败时自动补抓第 4–5 条候选', async () => {
    const urls = [
      'https://a.gov.cn/1',
      'https://b.gov.cn/2',
      'https://c.gov.cn/3',
      'https://d.edu.cn/4',
      'https://e.edu.cn/5',
    ];
    const fetchWeb = jest.fn()
      .mockResolvedValueOnce({
        results: [],
        errors: urls.slice(0, 3).map((url) => ({ url, code: 'TIMEOUT', message: 'timeout' })),
        provider: 'tinyfish',
        attempts: ['tinyfish'],
        latencyMs: 5,
      })
      .mockResolvedValueOnce({
        results: [makeContentItem(urls[3], '第四条来源包含完整章节：账号锁定排查流程与 SLA 响应标准。')],
        errors: [],
        provider: 'tinyfish',
        attempts: ['tinyfish'],
        latencyMs: 5,
      });
    const deps: Partial<MaterialCollectorProviderDeps> = {
      searchWeb: jest.fn(async (): Promise<SearchResponse> => ({
        query: 'q',
        provider: 'tinyfish',
        attempts: ['tinyfish'],
        latencyMs: 1,
        page: 0,
        results: urls.map((u, i) => makeSearchItem(i, u)),
      })),
      fetchWeb,
      extract: jest.fn(async () => ({
        title: '排查指南',
        keyPoints: [{ text: '排查流程', cite: '账号锁定排查流程与 SLA 响应标准' }],
      })),
      gateMaterial: jest.fn(async () => null),
    };

    const result = await collectMaterialPack({ title: '排查指南', queries: ['q1'] }, { deps });
    expect(fetchWeb).toHaveBeenCalledTimes(2);
    expect(fetchWeb.mock.calls[0][0].urls).toEqual(urls.slice(0, 3));
    expect(fetchWeb.mock.calls[1][0].urls).toEqual(urls.slice(3));
    expect(result.pack?.sourceUrl).toBe(urls[3]);
  });

  it('快速直入库：质量闸门已放行且入库成功（未传自定义 extract）→ 直接产出带 materialId 的资料包，跳过重抽取 LLM', async () => {
    const longMarkdown = [
      '第一章 登录失败排查流程',
      '',
      '遇到客户反馈无法登录系统时，首先核对账号状态与密码过期策略，确认是否触发连续输错锁定机制。',
      '',
      '第二章 工单升级 SLA 标准',
      '',
      'P1 级别核心故障工单必须在 15 分钟内首次响应，并按升级模板同步值班工程师处理。',
    ].join('\n');
    const deps: Partial<MaterialCollectorProviderDeps> = {
      searchWeb: jest.fn(async (): Promise<SearchResponse> => ({
        query: 'q',
        provider: 'tinyfish',
        attempts: ['tinyfish'],
        latencyMs: 1,
        page: 0,
        results: [makeSearchItem(0, 'https://docs.example.gov.cn/sop', '客成排查 SOP')],
      })),
      fetchWeb: jest.fn(async (): Promise<FetchResponse> => ({
        results: [makeContentItem('https://docs.example.gov.cn/sop', longMarkdown, '客成排查 SOP')],
        errors: [],
        provider: 'tinyfish',
        attempts: ['tinyfish'],
        latencyMs: 3,
      })),
      gateMaterial: jest.fn(async () => ({
        action: 'accept' as const,
        usable: 0.92,
        defect: 'ok' as const,
        genre: 'reference' as const,
        topicMatch: 0.95,
        hasProse: 0.9,
        reason: '通过',
        topicCoverage: { covered: ['登录失败排查'], missing: [] },
      })),
      ingestWebMaterial: (input) => ingestWebMaterial(input),
    };

    const result = await collectMaterialPack(
      { title: '客成排查 SOP', queries: ['登录失败排查'] },
      { deps, userId: 'u_fast_ingest' }
    );
    expect(result.status).toBe('ok');
    expect(result.pack?.materialId).toBeTruthy();
    expect(result.pack?.sections.length).toBeGreaterThanOrEqual(2);
    expect(result.pack?.keyPoints.length).toBeGreaterThanOrEqual(2);
    expect(result.notes.join(' ')).toContain('跳过冗余重抽取 LLM');
  });

  it('AbortSignal 透传给 gateMaterial 与 extract，多 need 并发采集保持原始顺序', async () => {
    const controller = new AbortController();
    const seenGateSignals: Array<AbortSignal | undefined> = [];
    const seenExtractSignals: Array<AbortSignal | undefined> = [];

    const deps: Partial<MaterialCollectorProviderDeps> = {
      searchWeb: jest.fn(async (q): Promise<SearchResponse> => ({
        query: q.query,
        provider: 'tinyfish',
        attempts: ['tinyfish'],
        latencyMs: 1,
        page: 0,
        results: [makeSearchItem(0, `https://example.gov.cn/${encodeURIComponent(q.query)}`, q.query)],
      })),
      fetchWeb: jest.fn(async (req): Promise<FetchResponse> => ({
        results: [makeContentItem(req.urls[0], `正文包含核心知识点：${req.urls[0]} 详细说明与操作步骤。`)],
        errors: [],
        provider: 'tinyfish',
        attempts: ['tinyfish'],
        latencyMs: 1,
      })),
      gateMaterial: jest.fn(async (_input, opts) => {
        seenGateSignals.push(opts?.signal);
        return null;
      }),
      extract: jest.fn(async (req, opts) => {
        seenExtractSignals.push(opts?.signal);
        return {
          title: req.need.title,
          keyPoints: [{ text: req.need.title, cite: '详细说明与操作步骤' }],
        };
      }),
    };

    const results = await collectMaterialForGoal(
      [
        { title: '第一份资料', queries: ['a'] },
        { title: '第二份资料', queries: ['b'] },
      ],
      { deps, signal: controller.signal }
    );
    expect(results.map((r) => r.pack?.title)).toEqual(['第一份资料', '第二份资料']);
    expect(seenGateSignals.every((s) => s === controller.signal)).toBe(true);
    expect(seenExtractSignals.every((s) => s === controller.signal)).toBe(true);
  });

  it('findWebRecordByTitle：精确/高覆盖命中，短词不再误命中无关长标题', () => {
    const userId = 'u_title_match';
    const uuid = '11111111-2222-3333-4444-555555555555';
    const rec: MaterialRecord = {
      id: uuid,
      userId,
      name: 'HTTP/2 协议与前端性能优化实战手册',
      ext: '.md',
      format: 'web',
      size: 500,
      charCount: 500,
      structure: { pageCount: null, slideCount: 0, sheetCount: 0, headingCount: 1, tableCount: 0, listCount: 0, paragraphCount: 1, chunkCount: 1 },
      anchors: [],
      warnings: [],
      createdAt: new Date().toISOString(),
      origin: 'web',
      sourceUrl: 'https://example.com/http2',
    };
    writeMaterial(rec, '# HTTP/2\n\n详细内容说明。'.repeat(10));

    // 短词 "HTTP" 占比过低，不应误命中
    expect(findWebRecordByTitle(userId, 'HTTP')).toBeNull();
    // 完整或高重合标题正常命中
    expect(findWebRecordByTitle(userId, '《HTTP/2 协议与前端性能优化实战》')?.id).toBe(uuid);
  });

  it('ensureMaterialVectorIndex 单飞去重：同文档并发调用只发起一次 embedTexts', async () => {
    const userId = 'u_vec_singleflight';
    const uuid = '22222222-2222-3333-4444-555555555555';
    const rec: MaterialRecord = {
      id: uuid,
      userId,
      name: '单飞测试.md',
      ext: '.md',
      format: 'text',
      size: 300,
      charCount: 300,
      structure: { pageCount: null, slideCount: 0, sheetCount: 0, headingCount: 1, tableCount: 0, listCount: 0, paragraphCount: 1, chunkCount: 1 },
      anchors: [{ heading: '第一章', location: '', preview: '核心内容' }],
      warnings: [],
      createdAt: new Date().toISOString(),
    };
    const markdown = '# 第一章\n\n这是一段用于验证并发单飞嵌入去重的测试正文内容。'.repeat(6);
    const embedSpy = jest.spyOn(embeddingService, 'embedTexts').mockImplementation(async (req) => {
      await new Promise((r) => setTimeout(r, 30));
      const inputs = Array.isArray(req.input) ? req.input : [req.input];
      return {
        model: 'test-embed-model',
        dimensions: 3,
        provider: 'bge' as const,
        attempts: ['bge' as const],
        latencyMs: 30,
        vectors: inputs.map((_, index) => ({ index, embedding: [0.1, 0.2, 0.3] })),
      };
    });
    const modelSpy = jest.spyOn(embeddingService, 'resolveEmbeddingModelId').mockReturnValue('test-embed-model');
    try {
      const [first, second] = await Promise.all([
        ensureMaterialVectorIndex(rec, markdown),
        ensureMaterialVectorIndex(rec, markdown),
      ]);
      expect(first).not.toBeNull();
      expect(second).not.toBeNull();
      expect(embedSpy).toHaveBeenCalledTimes(1);
    } finally {
      embedSpy.mockRestore();
      modelSpy.mockRestore();
    }
  });
});

describe('文档解析优化（课件型 PDF / PDF 清洗 / .txt 结构恢复 / 超长文档自适应分块）', () => {
  it('课件型 PDF（多数页 40-90 字）通过文本层闸门，扫描件 PDF（多数空页）仍被拒收', () => {
    // 10 页 PPT 导出 PDF，每页 65 字，共 650 字
    const slideCounts = [65, 70, 55, 80, 60, 75, 50, 65, 70, 60];
    const slideVerdict = evaluateTextLayer({ charCount: 650, pageCount: 10, pageCharCounts: slideCounts });
    expect(slideVerdict.ok).toBe(true);
    expect(slideVerdict.isSlidePdf).toBe(true);

    // 10 页扫描件 PDF，只有封面和目录有少量文字，其余 8 页几乎为空
    const scanCounts = [180, 150, 5, 0, 10, 0, 8, 0, 0, 5];
    const scanVerdict = evaluateTextLayer({ charCount: 358, pageCount: 10, pageCharCounts: scanCounts });
    expect(scanVerdict.ok).toBe(false);
    expect(scanVerdict.reason).toBe('no_text_layer');
  });

  it('cleanPdfExtractedMarkdown：剥离重复页眉/页脚与孤立页码，并修复中文句中硬断行', () => {
    const rawPdfMd = [
      '企业客户成功作业手册（内部版）',
      '第一章 登录问题排查',
      '当客户连续五次输入错误密码后系统会自动触发安全',
      '锁定机制并且需要十五分钟后才能自动解除限制。',
      '- 1 -',
      '企业客户成功作业手册（内部版）',
      '第二章 工单升级规范',
      '高优先级工单需要值班工程师在十五分钟内响应。',
      '第 2 页',
      '企业客户成功作业手册（内部版）',
      '第 3 页',
      '企业客户成功作业手册（内部版）',
      '第 4 页',
    ].join('\n');

    const cleaned = cleanPdfExtractedMarkdown(rawPdfMd);
    expect(cleaned.strippedLines).toBeGreaterThanOrEqual(7);
    expect(cleaned.joinedBreaks).toBe(1);
    expect(cleaned.text).not.toContain('企业客户成功作业手册（内部版）');
    expect(cleaned.text).not.toContain('- 1 -');
    expect(cleaned.text).not.toContain('第 2 页');
    expect(cleaned.text).toContain('触发安全锁定机制并且需要十五分钟后才能自动解除限制。');
  });

  it('.txt 纯文本恢复中文结构化章节锚点，但不把 `# 注释` 误当 Markdown 标题', async () => {
    const txt = [
      '# 这是代码或配置注释，不应成为标题',
      '',
      '第一章 账户权限基础',
      '企业管理员可以为不同岗位的成员分配只读、编辑或审批权限，确保数据安全隔离。',
      '',
      '第二章 数据看板排障',
      '当客户看不到数据看板指标时，首先核对时间筛选范围与角色可见字段配置。',
    ].join('\n');
    const parsed = await parseDocument(Buffer.from(txt, 'utf-8'), 'sop.txt');
    expect(parsed.status).toBe('ok');
    expect(parsed.anchors.map((a) => a.heading)).toEqual([
      '第一章 账户权限基础',
      '第二章 数据看板排障',
    ]);
  });

  it('超长文档（30 万字）触发自适应块预算，200 块内覆盖至文档末尾不静默截断', () => {
    const body = '这是一段用于模拟超长教材正文的完整知识论述，包含概念定义与例题分析。'.repeat(9000); // ≈ 297,000 字
    const longDoc = `# 第一章 开篇\n\n${body}\n\n# 终章 压轴总结\n\nFINAL_TAIL_ANCHOR_MARKER_2026 完整保留至末尾。`;
    const chunks = chunkMaterialMarkdown(longDoc);
    expect(chunks.length).toBeLessThanOrEqual(MAX_MATERIAL_CHUNKS);
    expect(chunks[chunks.length - 1].text).toContain('FINAL_TAIL_ANCHOR_MARKER_2026');
  });
});

describe('真实压测暴露的 6 项质量修复回归（2026-12-26）', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wenflow-live-fix-'));
  const prevUploadDir = process.env.MATERIAL_UPLOAD_DIR;

  beforeAll(() => {
    process.env.MATERIAL_UPLOAD_DIR = tmpDir;
  });

  afterAll(() => {
    if (prevUploadDir === undefined) delete process.env.MATERIAL_UPLOAD_DIR;
    else process.env.MATERIAL_UPLOAD_DIR = prevUploadDir;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('topicMatchesHaystack：多词中英文检索串（含 3-6 vs 3～6 标点差异与「领域」后缀）命中即判覆盖，无关文档仍判未覆盖', () => {
    const cnHaystack = '3～6岁儿童学习与发展指南一、健\u3000康（一）身心状况动作发展生活习惯与生活能力';
    expect(topicMatchesHaystack('3-6岁儿童学习与发展指南 健康领域 身心状况', cnHaystack)).toBe(true);
    expect(topicMatchesHaystack('量子力学 薛定谔方程 哈密顿算符', cnHaystack)).toBe(false);

    const enHaystack = 'httpcachingcache-controlmax-ageandno-cachedirectivesinbrowsercaches'.toLowerCase();
    expect(topicMatchesHaystack('MDN HTTP caching Cache-Control max-age no-cache', enHaystack)).toBe(true);
    expect(topicMatchesHaystack('Kubernetes Ingress TLS Secret', enHaystack)).toBe(false);
  });

  it('isLikelyBotWallPage：拦截 Scribd/Cloudflare 验证页，不误杀正常技术长文档', () => {
    expect(isLikelyBotWallPage('# Client Challenge\n\nPlease verify you are a human to continue.')).toBe(true);
    expect(isLikelyBotWallPage('Checking your browser before accessing the site. Cloudflare Ray ID: abc123')).toBe(true);
    expect(isLikelyBotWallPage('HTTP Cache-Control max-age directive specifies freshness lifetime.'.repeat(60))).toBe(false);
  });

  it('权威域名分级与反爬付费墙黑名单：unicef.cn / developer.mozilla.org → authority，scribd.com 被丢弃', () => {
    expect(classifySourceTier('https://www.unicef.cn/media/9576/file/guide.pdf')).toBe('authority');
    expect(classifySourceTier('https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/Caching')).toBe('authority');
    expect(classifySourceTier('https://www.rfc-editor.org/rfc/rfc9111')).toBe('standard');

    const ranked = rankSources([
      makeSearchItem(0, 'https://www.scribd.com/document/12345', '人教版高中物理'),
      makeSearchItem(1, 'https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/Caching', 'HTTP caching - MDN'),
    ]);
    expect(ranked.map((r) => r.url)).toEqual([
      'https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/Caching',
    ]);
  });

  it('buildSectionCoordinate(stratified=true)：40 节文档在 limit=24 下均匀覆盖首/中/尾章节并保留全篇编号', () => {
    const anchors = Array.from({ length: 40 }, (_, i) => ({
      heading: i === 34 ? 'Validation and ETag 304' : `Section ${i + 1}`,
      location: '',
      preview: `Preview ${i + 1}`,
    }));
    const stratified = buildSectionCoordinate(anchors, { limit: 24, stratified: true });
    expect(stratified).toHaveLength(24);
    expect(stratified[0].id).toBe('s-1');
    expect(stratified[stratified.length - 1].id).toBe('s-40');
    expect(stratified.some((entry) => Number(entry.id.slice(2)) >= 30)).toBe(true);
  });

  it('清洗 PDF 控制字符、全角空格目录行，并拒绝长前言句被误识别为小标题', () => {
    const dirty = '（一）身心状况\u3000\u3000\u3000\u30004\n正文\x01包含\x07控制字符\u3000\u3000正常内容。';
    expect(isProseTextLine('（一）身心状况\u3000\u3000\u3000\u30004')).toBe(false);

    const pdfCleaned = cleanPdfExtractedMarkdown('正文\x01保留\x02汉字。');
    expect(pdfCleaned.text).toBe('正文保留汉字。');

    const webCleaned = sanitizeWebMaterialText(dirty);
    expect(webCleaned.text).not.toContain('（一）身心状况');
    expect(webCleaned.text.includes('\x01')).toBe(false);
    expect(webCleaned.text.includes('\x07')).toBe(false);
    expect(webCleaned.text).toContain('正文包含控制字符 正常内容。');

    const prefaceText = [
      '说明',
      '一、为深入贯彻《国家中长期教育改革和发展规划纲要（2010—2020年）》指导幼儿园和家庭实施科学的保育和教育',
      '一、健康',
      '（一）身心状况',
      '目标1 具有健康的体态。',
    ].join('\n');
    const structured = normalizeWebTextStructure(prefaceText);
    expect(structured.markdown).not.toContain('#### 一、为深入贯彻');
    expect(structured.markdown).toContain('#### 一、健康');
  });

  it('无决策模型时确定性直入库守卫：匹配主题直入库跳过抽取，错版本不直入库且整批失败后自动补抓第 4-5 条备选源', async () => {
    const urls = [
      'https://a.example.org/wrong-edition',
      'https://b.example.org/bot-wall',
      'https://c.example.org/empty',
      'https://d.example.org/renjiao-physics',
      'https://e.example.org/backup',
    ];
    const wrongEditionBody = '教科版高中物理必修第一册 匀变速直线运动速度与时间的关系。'.repeat(60);
    const rightEditionBody = [
      '第一章 人教版高中物理必修第一册 匀变速直线运动的研究',
      '本节系统推导匀变速直线运动的速度与时间的关系公式 v = v0 + at，并结合位移与时间的关系解析自由落体运动规律。'.repeat(30),
      '第二章 自由落体运动',
      '物体只在重力作用下从静止开始下落的运动称为自由落体运动，其加速度为重力加速度 g。'.repeat(20),
    ].join('\n\n');

    const fetchWeb = jest.fn()
      .mockResolvedValueOnce({
        results: [
          makeContentItem(urls[0], wrongEditionBody, '教科版高中物理必修第一册'),
          makeContentItem(urls[1], 'Client Challenge — Please verify you are a human', 'Challenge'),
        ],
        errors: [{ url: urls[2], code: 'TIMEOUT', message: 'timeout' }],
        provider: 'tinyfish',
        attempts: ['tinyfish'],
        latencyMs: 10,
      })
      .mockResolvedValueOnce({
        results: [
          makeContentItem(urls[3], rightEditionBody, '人教版高中物理必修第一册 匀变速直线运动'),
        ],
        errors: [],
        provider: 'tinyfish',
        attempts: ['tinyfish'],
        latencyMs: 10,
      });

    // 自定义 extract 模拟第一批教科版被抽取器拒收后，触发第二批补抓；
    // 同时再单测一次无 extract 的确定性直入库通道
    const extract = jest.fn()
      .mockResolvedValueOnce({ status: 'not_found', notes: ['版本为教科版，非人教版'], keyPoints: [] })
      .mockResolvedValueOnce({
        title: '人教版高中物理必修第一册',
        keyPoints: [{ text: '速度与时间关系', cite: '速度与时间的关系公式 v = v0 + at' }],
      });

    const fallbackRes = await collectMaterialPack(
      {
        title: '人教版高中物理必修第一册 匀变速直线运动',
        queries: ['匀变速直线运动 速度与时间的关系'],
      },
      {
        deps: {
          searchWeb: jest.fn(async (): Promise<SearchResponse> => ({
            query: 'q',
            provider: 'tinyfish',
            attempts: ['tinyfish'],
            latencyMs: 1,
            page: 0,
            results: urls.map((u, i) => makeSearchItem(i, u, `来源 ${i}`)),
          })),
          fetchWeb,
          extract,
          gateMaterial: jest.fn(async () => null),
        },
      }
    );
    expect(fetchWeb).toHaveBeenCalledTimes(2);
    expect(extract).toHaveBeenCalledTimes(2);
    expect(fallbackRes.pack?.sourceUrl).toBe(urls[3]);

    // 验证无决策模型（gateMaterial 返回 null）且未传 extract 时，权威/教材 tier 正确版本走确定性快速直入库，
    // 而社区百科（如 baike.baidu.com）不会被确定性直入库放行
    const textbookUrl = 'https://physics.pep.edu.cn/renjiao-physics';
    const fastRes = await collectMaterialPack(
      {
        title: '人教版高中物理必修第一册 匀变速直线运动',
        queries: ['匀变速直线运动 速度与时间的关系', '自由落体运动'],
      },
      {
        userId: 'u_det_fast_ingest',
        deps: {
          searchWeb: jest.fn(async (): Promise<SearchResponse> => ({
            query: 'q',
            provider: 'tinyfish',
            attempts: ['tinyfish'],
            latencyMs: 1,
            page: 0,
            results: [makeSearchItem(0, textbookUrl, '人教版高中物理必修第一册')],
          })),
          fetchWeb: jest.fn(async (): Promise<FetchResponse> => ({
            results: [makeContentItem(textbookUrl, rightEditionBody, '人教版高中物理必修第一册 匀变速直线运动')],
            errors: [],
            provider: 'tinyfish',
            attempts: ['tinyfish'],
            latencyMs: 5,
          })),
          gateMaterial: jest.fn(async () => null),
          ingestWebMaterial: (input) => ingestWebMaterial(input),
        },
      }
    );
    expect(fastRes.status).toBe('ok');
    expect(fastRes.pack?.materialId).toBeTruthy();
    expect(fastRes.coverage.covered).toHaveLength(2);
    expect(fastRes.coverage.missing).toHaveLength(0);
    expect(fastRes.notes.join(' ')).toContain('跳过冗余重抽取 LLM');

    // 社区百科页（community tier）无决策模型时绝不走确定性直入库，避免百度百科简介页绕过抽取器污染资料包
    expect(passesDeterministicFastIngestGuard(
      makeContentItem('https://baike.baidu.com/item/physics-book', rightEditionBody, '人教版高中物理必修第一册'),
      { title: '人教版高中物理必修第一册 匀变速直线运动' },
      ['匀变速直线运动 速度与时间的关系'],
      'community'
    )).toBe(false);
    expect(passesDeterministicFastIngestGuard(
      makeContentItem('https://www.unicef.cn/media/guide.pdf', rightEditionBody, '人教版高中物理必修第一册'),
      { title: '人教版高中物理必修第一册 匀变速直线运动' },
      ['匀变速直线运动 速度与时间的关系'],
      'authority'
    )).toBe(true);
  });
});
