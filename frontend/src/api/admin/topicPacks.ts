// Admin 管理 API — 平台方向（开放专题包）
// 方向 CRUD / 三源资料池 / 入口口令 / 验课 / 导入导出。
import { adminAxios } from './client';
// 共享 DTO 单源在 @wenflow/contracts；本模块只保留请求封装，类型同名重导出保持调用方 import 不变。
import type {
  TopicPackListQuery,
  TopicPackSyncMcpRequest,
  TopicPackStartValidationRequest,
} from '@wenflow/contracts';

export type {
  TopicPackListQuery,
  TopicPackSyncMcpRequest,
  TopicPackStartValidationRequest,
  TopicPackAtlasSummary,
  TopicPackValidationScenarioRole,
  TopicPackValidationPersonaResult,
  TopicPackValidationSummary,
  TopicPackValidationRun,
} from '@wenflow/contracts';

/**
 * 开放专题包管理（运营中心 → 平台方向）
 *
 * 资料三源：upload（后台直传）/ localDir（服务器目录挂载 + 重扫）/ mcp（知识库同步快照）。
 * 所有同步端点返回 `{ added, updated, removed, failed[] }`，前端按此展示逐文件结果。
 */
export const adminTopicPacksApi = {
  list: async (params: TopicPackListQuery = {}) => {
    return adminAxios.get('/admin/topic-packs', { params });
  },
  stats: async () => {
    return adminAxios.get('/admin/topic-packs/stats');
  },
  sourceCapabilities: async () => {
    return adminAxios.get('/admin/topic-packs/source-capabilities');
  },
  detail: async (id: string) => {
    return adminAxios.get(`/admin/topic-packs/${encodeURIComponent(id)}`);
  },
  create: async (data: Record<string, unknown>) => {
    return adminAxios.post('/admin/topic-packs', data);
  },
  update: async (id: string, data: Record<string, unknown>) => {
    return adminAxios.put(`/admin/topic-packs/${encodeURIComponent(id)}`, data);
  },
  remove: async (id: string) => {
    return adminAxios.delete(`/admin/topic-packs/${encodeURIComponent(id)}`);
  },
  setAccessCode: async (id: string, code: string) => {
    return adminAxios.put(`/admin/topic-packs/${encodeURIComponent(id)}/access-code`, { code });
  },
  materials: async (id: string) => {
    return adminAxios.get(`/admin/topic-packs/${encodeURIComponent(id)}/materials`);
  },
  uploadMaterials: async (id: string, files: File[]) => {
    const form = new FormData();
    for (const file of files) form.append('files', file, file.name);
    // 解析在服务端（officeparser + 文本层闸门），大文件给足时间
    return adminAxios.post(`/admin/topic-packs/${encodeURIComponent(id)}/materials/upload`, form, {
      timeout: 120_000,
    });
  },
  syncLocalDir: async (id: string, path: string) => {
    return adminAxios.post(`/admin/topic-packs/${encodeURIComponent(id)}/materials/sync-local`, { path }, {
      timeout: 120_000,
    });
  },
  syncMcp: async (id: string, data: TopicPackSyncMcpRequest) => {
    return adminAxios.post(`/admin/topic-packs/${encodeURIComponent(id)}/materials/sync-mcp`, data, {
      timeout: 120_000,
    });
  },
  detachMaterial: async (id: string, materialId: string) => {
    return adminAxios.delete(
      `/admin/topic-packs/${encodeURIComponent(id)}/materials/${encodeURIComponent(materialId)}`
    );
  },
  reorderMaterials: async (id: string, materialIds: string[]) => {
    return adminAxios.put(`/admin/topic-packs/${encodeURIComponent(id)}/materials/order`, { materialIds });
  },
  /** 手动触发重建 L0 专题全景地图与离线索引（Brief + 向量侧车）。 */
  reindex: async (id: string) => {
    return adminAxios.post(`/admin/topic-packs/${encodeURIComponent(id)}/reindex`);
  },
  sessions: async (id: string) => {
    return adminAxios.get(`/admin/topic-packs/${encodeURIComponent(id)}/sessions`);
  },
  /** 启动验课（异步）：立即返回 runId，随后用 validationRun 轮询。 */
  startValidation: async (id: string, data: TopicPackStartValidationRequest = {}) => {
    return adminAxios.post(`/admin/topic-packs/${encodeURIComponent(id)}/validate`, data);
  },
  validationRun: async (id: string, runId: string) => {
    return adminAxios.get(
      `/admin/topic-packs/${encodeURIComponent(id)}/validate/${encodeURIComponent(runId)}`
    );
  },
  validations: async (id: string, limit = 10) => {
    return adminAxios.get(`/admin/topic-packs/${encodeURIComponent(id)}/validations`, { params: { limit } });
  },
  /** 导出：声明 + 资料正文 + 校验和。 */
  exportPack: async (id: string) => {
    return adminAxios.get(`/admin/topic-packs/${encodeURIComponent(id)}/export`, { timeout: 120_000 });
  },
  /** 导入：总是建新包（draft），返回 packId 与逐份结果。 */
  importPack: async (bundle: unknown) => {
    return adminAxios.post('/admin/topic-packs/import', bundle, { timeout: 120_000 });
  },
};
