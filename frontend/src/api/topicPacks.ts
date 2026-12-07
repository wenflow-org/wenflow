// 开放专题包（C 端只读入口）：专题名/边界/资料数。
// B 端配置在运营中心「专题与资料」，这里只取安全子集。
import api from '@/utils/api';

export interface PublicTopicPack {
  id: string;
  slug: string;
  title: string;
  summary: string | null;
  audience: string | null;
  scopeInclude: string[];
  scopeExclude: string[];
  materialCount: number;
}

export interface PublicTopicPackMaterial {
  id: string;
  name: string;
  ext: string;
  charCount: number;
}

function topicQuery(accessCode?: string): string {
  const code = String(accessCode || '').trim();
  return code ? `?code=${encodeURIComponent(code)}` : '';
}

/**
 * 专题入口元信息。
 * 404 = 不存在 / 未启用 / 入口已关；403 = 需要口令或口令不正确。
 * 失败时 reject 的错误对象带 status 与后端中文 message（供页面区分两种情形）。
 */
export async function getPublicTopicPack(slug: string, accessCode?: string): Promise<PublicTopicPack> {
  const response = (await api.get(
    `/topic-packs/${encodeURIComponent(slug)}${topicQuery(accessCode)}`
  )) as unknown as { success: boolean; data: PublicTopicPack };
  return response.data;
}

export async function getPublicTopicPackMaterials(
  slug: string,
  accessCode?: string
): Promise<{ pack: { id: string; slug: string; title: string }; materials: PublicTopicPackMaterial[] }> {
  const response = (await api.get(
    `/topic-packs/${encodeURIComponent(slug)}/materials${topicQuery(accessCode)}`
  )) as unknown as { success: boolean; data: { pack: { id: string; slug: string; title: string }; materials: PublicTopicPackMaterial[] } };
  return response.data;
}
