/**
 * path-material-brief 类型定义（Document Summary Index 模式的每资料摘要节点）。
 *
 * brief 是「附加知识堆」的一次性结构化理解产物：持久化在资料记录上，
 * goal 对话（澄清全面 vs 重点）、path 生成（分段意图）处处复用；
 * 正文深内容由按章节取回机制解决，brief 不搬运大段原文。
 */

export interface MaterialBriefTocEntry {
  /** 文档级章节坐标（s-N）。由代码从解析层 anchors 统一分配；旧版模型自抄目录时可能缺省。 */
  id?: string;
  /** 章节标题（照抄原文，不改写）。 */
  title: string;
  /** 该章节一句话内容概括（≤40 字）。 */
  gist: string;
}

/** brief 输入里的章节坐标：代码已从 anchors 定好 id/title，模型只负责填 gist。 */
export interface MaterialBriefSectionInput {
  /** 文档级章节坐标（s-1、s-2…） */
  id: string;
  /** 章节标题（原文措辞） */
  title: string;
  /** 该章代表性正文片段（代码确定性抽取，供模型写 gist；可空） */
  excerpt?: string | null;
}

export interface MaterialBrief {
  /** 文档类型（课程标准/教材/讲义/规范/论文/笔记/报告…），无法判断为 null。 */
  docType: string | null;
  /** 一句话主题。 */
  subject: string | null;
  /** 目标读者/适用对象，无法判断为 null。 */
  audience: string | null;
  /** 全文浓缩概括（≤200 字，只基于正文）。 */
  overview: string | null;
  /** 目录（≤30 条，title 照抄原文）。 */
  toc: MaterialBriefTocEntry[];
  /** 核心概念/关键术语（≤10 个）。 */
  coreConcepts: string[];
  /** 文档本身的组织维度（≤4 条，客观描述，如「按五大领域」「按年龄段」）；不给教学切分建议。 */
  naturalDivisions: string[];
}

export interface MaterialBriefRequest {
  /** 资料名（原始文件名）。 */
  name: string;
  /** 解析后的正文（超长由编排侧采样并附截断标记）。 */
  markdown: string;
  /**
   * 文档级章节坐标（2026-12-07）：代码从解析层 anchors 直出，toc 的 id/title 由它决定。
   * 给出时模型只填各章 gist，不再输出/改写目录标题；缺失（纯 txt / 旧记录）时回退旧口径。
   */
  sections?: MaterialBriefSectionInput[] | null;
}

export interface MaterialBriefResult {
  status: 'ok' | 'not_found';
  brief: MaterialBrief | null;
  notes: string[];
}
