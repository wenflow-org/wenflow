import fs from 'fs/promises';
import path from 'path';
import { getCanonicalAgentId, getOfficialAgentDefinitionsForUsers } from './agent-manifest.service';
import { logger } from '../../utils/logger';

export type AgentLifecycleStatus = 'draft' | 'staging' | 'published';

export interface AgentDefinition {
  id: string;
  name: string;
  description: string;
  category: string;
}

interface AgentCatalogRecord {
  status: AgentLifecycleStatus;
  updatedAt: string;
  updatedBy?: string;
}

type AgentCatalog = Record<string, AgentCatalogRecord>;

export const OFFICIAL_AGENT_DEFINITIONS: AgentDefinition[] = getOfficialAgentDefinitionsForUsers();

// 目录文件在包根 config/（backend/config/agent-catalog.json）：src/services/agents 与
// dist/services/agents 都要上三级才到 backend；上两级会落到 src/config 或 dist/config（F-02）。
const catalogPath = path.join(__dirname, '../../../config/agent-catalog.json');

function buildDefaultCatalog(): AgentCatalog {
  const now = new Date().toISOString();
  return OFFICIAL_AGENT_DEFINITIONS.reduce((acc, item) => {
    acc[item.id] = {
      status: 'published',
      updatedAt: now,
      updatedBy: 'system'
    };
    return acc;
  }, {} as AgentCatalog);
}

async function readRawCatalog(): Promise<AgentCatalog> {
  let raw: string;
  try {
    raw = await fs.readFile(catalogPath, 'utf-8');
  } catch (error) {
    // 首次启动没有该文件属于正常；其余读取失败必须留痕，不能伪装成「目录为空」
    if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      logger.error('[agent-catalog] 读取目录文件失败，已回退默认目录', error);
    }
    return {};
  }
  try {
    // 历史文件可能带 BOM（Windows 编辑器写入），JSON.parse 会直接失败
    return (JSON.parse(raw.replace(/^\uFEFF/, '')) as AgentCatalog) || {};
  } catch (error) {
    logger.error(`[agent-catalog] 目录文件解析失败（${catalogPath}），已回退默认目录`, error);
    return {};
  }
}

async function writeRawCatalog(catalog: AgentCatalog): Promise<void> {
  await fs.writeFile(catalogPath, JSON.stringify(catalog, null, 2), 'utf-8');
}

export function isOfficialAgent(agentId: string): boolean {
  const canonicalId = getCanonicalAgentId(agentId);
  return OFFICIAL_AGENT_DEFINITIONS.some(agent => agent.id === canonicalId);
}

export async function getAgentCatalog(): Promise<AgentCatalog> {
  const defaults = buildDefaultCatalog();
  const raw = await readRawCatalog();
  const merged = { ...defaults, ...raw };

  for (const key of Object.keys(merged)) {
    if (!merged[key]?.updatedAt) {
      merged[key] = {
        ...merged[key],
        updatedAt: new Date().toISOString()
      };
    }
  }

  return merged;
}

export async function listOfficialAgentCatalog() {
  const catalog = await getAgentCatalog();
  return OFFICIAL_AGENT_DEFINITIONS.map(agent => ({
    ...agent,
    lifecycleStatus: catalog[agent.id]?.status || 'published',
    lifecycleUpdatedAt: catalog[agent.id]?.updatedAt,
    lifecycleUpdatedBy: catalog[agent.id]?.updatedBy || 'system'
  }));
}

export async function getAgentLifecycleStatus(agentId: string): Promise<AgentLifecycleStatus> {
  const catalog = await getAgentCatalog();
  return catalog[agentId]?.status || (isOfficialAgent(agentId) ? 'published' : 'draft');
}

export async function setAgentLifecycleStatus(
  agentId: string,
  status: AgentLifecycleStatus,
  updatedBy?: string
): Promise<AgentCatalogRecord> {
  const catalog = await getAgentCatalog();
  const nextRecord: AgentCatalogRecord = {
    status,
    updatedAt: new Date().toISOString(),
    updatedBy: updatedBy || 'admin'
  };

  catalog[agentId] = nextRecord;
  await writeRawCatalog(catalog);
  return nextRecord;
}
