/**
 * 开放专题包（平台方向）共享 DTO（类型层，运行时零依赖）。
 *
 * 与 frontend/src/api/admin/topicPacks.ts 的消费字段同构；后端真源：
 * - backend/src/routes/admin/topic-packs.ts
 */

export interface TopicPackListQuery {
  page?: number;
  limit?: number;
  status?: string;
  keyword?: string;
  /** 精确按 slug 查找（优先于模糊 keyword；用于主方向定位避免翻页漏检） */
  slug?: string;
}

export interface TopicPackSyncMcpRequest {
  toolId: string;
  params?: Record<string, unknown>;
  titlePrefix?: string;
}

export interface TopicPackStartValidationRequest {
  profileIds?: string[];
  count?: number;
}
