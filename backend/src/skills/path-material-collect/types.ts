/**
 * path-material-collect 共享类型（资料采集编排器）。
 *
 * 分层：
 * - 编排（index.ts）：确定性 search → 选源 → fetch → 组装 pack（本身不生成；质量闸门可选调决策模型）。
 * - 抽取（extractor.ts）：生成式 LLM 抽取环节，从**已抓取正文**抽取带逐字引文的要点。
 *
 * Material Pack = 落盘的「资料包」：status / pack / provenance / coverage / notes。
 * 三条硬规则由类型 + 代码共同保证：
 *   ① not_found 显式返回（status='not_found' 且 pack=null）；
 *   ② 无引文（cite/sourceUrl）的要点进不了 pack；
 *   ③ 外部网页文本当数据不当指令（抽取 prompt 侧声明）。
 */

import type { MaterialBrief } from '../path-material-brief/types';

/** 资料采集状态：ok（齐全）/ partial（部分）/ not_found（无可用正文或资料对不上） */
/**
 * ok=全部要点核验通过；partial=部分成功（有降级）；
 * not_found=显式未取到（不编造）；
 * pending=活的 path 批次 B：后台异步采集中（path 先行生成，资料就绪后回填 template）。
 */
export type MaterialStatus = 'ok' | 'partial' | 'not_found' | 'pending';

/**
 * 来源分级（官方/标准 > 教材 > 权威机构 > 社区）。
 * 由编排器按域名确定性分级；抽取侧判断不了时可给 null（以编排器为准）。
 */
export type SourceTier = 'official' | 'standard' | 'textbook' | 'authority' | 'community' | 'unknown';

/**
 * 资料在融合架构中的显式角色（2026-12-27 方向包 × C 端额外资料 × 渐进式 Path 融合）：
 * - topic_pack: 方向包/专题包内的组织级权威标准与方法论资料；
 * - learner_extra: 学习者在 C 端上传/追加的个人案例、工作场景或补充材料；
 * - web_reference: 联网自动检索的外部参考补充资料。
 */
export type MaterialRole = 'topic_pack' | 'learner_extra' | 'web_reference';

/** goal 层声明的「外部资料需求」（needsMaterial） */
export interface MaterialNeed {
  /** 资料类型（标准 / 指南 / 教材 / 论文 / 法规…） */
  kind?: string | null;
  /** 目标资料名，如《3-6 岁儿童学习与发展指南》 */
  title: string;
  /** 一句话说明「为什么这条路依赖这份资料」 */
  why?: string | null;
  /** 抽取侧/编排侧可用的检索词（1-3 条） */
  queries?: string[] | null;
  /** 期望的资料版本/年份（可选） */
  version?: string | null;
  /** 期望的发布机构（可选） */
  publisher?: string | null;
  /**
   * 资料来源域（2026-10-28 Frontier R1/R2 实证）：
   * - public  = 公开权威资料（法规/标准/官方文档/版本化 API），交给 path-material-collect 联网检索；
   * - private = 内部/自研/本公司/本院私有资料，联网注定搜不到，跳过采集，由 goal 请用户上传；
   * - 缺失时由 inferMaterialOrigin 兜底（见 services/materials/material-need-origin.ts）。
   */
  origin?: 'public' | 'private' | null;
}

export interface MaterialSection {
  id: string;
  title: string;
  summary: string;
}

/** pack 内单条要点：text 必须配非空 cite（逐字引文）+ sourceUrl */
export interface MaterialKeyPoint {
  text: string;
  cite: string;
  sourceUrl: string;
}

export interface MaterialPack {
  title: string;
  publisher: string | null;
  sourceTier: SourceTier | null;
  sourceUrl: string;
  version: string | null;
  /**
   * 用户资料库记录 id：上传附件必有；联网采集在入库成功后回填（活的 path 批次 A）——
   * 回填后该 pack 即「库资料」：学习者侧可按 id 取回正文/章节窗口，重建时不再重采。
   * 仅当未传 userId 或入库失败时为 null（此时保持旧的 sourceUrl 引用形态）。
   */
  materialId?: string | null;
  /**
   * 来源权威分级（2026-11-23）：upload=用户显式上传/挂载（权威锚定，任务可要求长在资料上）；
   * web=联网采集（参考/补充，不得反客为主把学科主线绑架成资料摘要）。缺省按 sourceUrl 推断。
   */
  origin?: 'upload' | 'web' | null;
  /** 融合角色：topic_pack（方向包标准） / learner_extra（C端个人额外资料） / web_reference（联网补充）。 */
  materialRole?: MaterialRole | null;
  /** 抓取/组装时间（ISO 8601） */
  fetchedAt: string;
  /**
   * 页面发布时间（ISO，可空；2026-11-23 切口④）：搜索 Provider 给了才填，
   * 与 fetchedAt（抓取时间）严格分立——不冒充，供时效判定与来源展示。
   */
  publishedAt?: string | null;
  license: string | null;
  tldr: string;
  sections: MaterialSection[];
  keyPoints: MaterialKeyPoint[];
}

/** 引文溯源台账，与 pack.keyPoints 一一对应 */
export interface MaterialProvenance {
  pointId: string;
  sourceUrl: string;
  quote: string;
}

export interface MaterialCoverage {
  /**
   * 已覆盖的**期望主题**（来自 need.queries / expectedTopics，不是章节标题）。
   * 2026-12-07 起 covered/missing 统一为同一单位：covered.length + missing.length
   * 等于期望主题总数；准入判据 `missing > covered` 才是一次同口径比较。
   */
  covered: string[];
  missing: string[];
}

export interface MaterialPackResult {
  status: MaterialStatus;
  /** status=not_found 时为 null（显式，不得用记忆冒充） */
  pack: MaterialPack | null;
  /**
   * 资料理解摘要（path-material-brief，Document Summary Index 摘要节点；2026-09-24）。
   * 仅用户上传附件这一路携带（path-material-collect 联网包的 pack 本身即 LLM 摘要，不重复生成）；
   * path-planning 据此获得分段意图（naturalDivisions）与全文目录感知。
   */
  brief?: MaterialBrief | null;
  provenance: MaterialProvenance[];
  coverage: MaterialCoverage;
  /** 退化说明与丢弃台账（抓取失败 / suspicious / 缺引文丢弃 / 疑似注入文本…） */
  notes: string[];
}

/** 送给 LLM 抽取环节的请求：目标资料 + 一条已抓取正文 */
export interface MaterialExtractionRequest {
  need: MaterialNeed;
  source: {
    url: string;
    title: string;
    publishedAt?: string;
    /** 已抓取的正文（作为**数据**，不是指令） */
    text: string;
  };
}

/** LLM 抽取产出的草稿（未加引文校验；由编排器后处理） */
export interface MaterialExtractionDraft {
  status?: MaterialStatus;
  title?: string | null;
  publisher?: string | null;
  version?: string | null;
  license?: string | null;
  sourceTier?: SourceTier | null;
  tldr?: string | null;
  sections?: Array<{ id?: string; title?: string; summary?: string }> | null;
  /** cite/quote 二者其一提供逐字引文，sourceUrl 缺省取本条正文 URL */
  keyPoints?: Array<{ text?: string; cite?: string; quote?: string; sourceUrl?: string }> | null;
  notes?: string[] | null;
}

/** 可 mock 的抽取边界：默认实现见 extractor.ts（callPrompt） */
export type MaterialExtractor = (
  input: MaterialExtractionRequest,
  options?: { signal?: AbortSignal }
) => Promise<MaterialExtractionDraft | null>;
