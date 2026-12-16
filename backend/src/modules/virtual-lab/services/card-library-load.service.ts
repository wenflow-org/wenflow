/**
 * 内置卡库显式加载（2026-12-04 用户拍板：不再预制，以加载 / 导入为主）。
 *
 * 背景：卡库曾由启动期 `runLearnerCardsSeed` 自动播种（仅空库），运营看不到「加载」这个动作，
 * 也不知道库里为什么突然有 100 张。改为显式入口后：
 * - 新库打开卡库是空的，页面引导点「加载内置卡库」；
 * - 加载是幂等的（importCards 按 cardKey 去重，`update=false`）：已有卡跳过，只补缺的，
 *   重复点不会产生重复卡，也不会覆盖运营改过的卡。
 *
 * 文件与启动播种同源（`virtual-learners/cards/virtual-learners-200.json`，仓库分发 / File-as-Truth），
 * 只是触发时机从「开机」搬到「运营点击」。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { logger } from '../../../utils/logger';
import { importCards } from './card-import.service';

/** 内置卡库文件（与 seeds 同源；精简部署可能没有，属预期） */
export const BUNDLED_CARDS_FILE = path.resolve(
  __dirname,
  '../../../../../virtual-learners/cards/virtual-learners-200.json'
);

export interface BundledCardLibraryInfo {
  available: boolean;
  /** 文件里声明的卡数（不可用时为 0） */
  total: number;
  /** 不可用的原因（供 UI 说明「为什么没有可加载的卡库」） */
  reason?: string;
}

function readBundledCards(filePath: string): { content: string | null; reason?: string } {
  try {
    return { content: readFileSync(filePath, 'utf8') };
  } catch {
    return {
      content: null,
      reason: '当前部署不包含内置卡库文件（精简部署属预期），请改用导入卡'
    };
  }
}

/** 只读探测：内置卡库是否可用、有多少张。UI 用它决定空态文案与按钮。 */
export function getBundledCardLibraryInfo(filePath: string = BUNDLED_CARDS_FILE): BundledCardLibraryInfo {
  const { content, reason } = readBundledCards(filePath);
  if (!content) return { available: false, total: 0, reason };
  try {
    const doc = JSON.parse(content) as unknown;
    const cards = Array.isArray(doc)
      ? doc
      : (doc && typeof doc === 'object' && Array.isArray((doc as { cards?: unknown }).cards)
        ? (doc as { cards: unknown[] }).cards
        : null);
    return { available: true, total: cards ? cards.length : 0 };
  } catch {
    return { available: false, total: 0, reason: '内置卡库文件解析失败，请改用导入卡' };
  }
}

/** 读取内置卡库里的 cardKey 集合（用于检测历史退场旧卡）；文件缺失时返回空集合。 */
export function getBundledCardKeys(filePath: string = BUNDLED_CARDS_FILE): Set<string> {
  const { content } = readBundledCards(filePath);
  if (!content) return new Set();
  try {
    const doc = JSON.parse(content) as unknown;
    const cards = Array.isArray(doc)
      ? doc
      : (doc && typeof doc === 'object' && Array.isArray((doc as { cards?: unknown }).cards)
        ? (doc as { cards: unknown[] }).cards
        : []);
    const keys = new Set<string>();
    for (const item of cards) {
      const k = item && typeof item === 'object' ? (item as { cardKey?: unknown }).cardKey : null;
      if (typeof k === 'string' && k.trim()) keys.add(k.trim());
    }
    return keys;
  } catch {
    return new Set();
  }
}

/**
 * 加载内置卡库（默认 update=false 幂等补缺；显式传 update=true 时覆盖刷新已存在同 cardKey 卡）。
 * 返回 importCards 的完整结果，前端据此报「新增 / 更新 / 跳过 / 失败」。
 */
export async function loadBundledCardLibrary(
  filePath: string = BUNDLED_CARDS_FILE,
  opts: { update?: boolean } = {},
) {
  const { content, reason } = readBundledCards(filePath);
  if (!content) {
    return { parseError: reason || '未找到内置卡库文件', results: [], summary: null };
  }
  const update = opts.update === true;
  const report = await importCards(content, 'json', { enrich: false, update });
  logger.info('[card-library] 内置卡库加载完成', {
    file: filePath,
    update,
    parseError: report.parseError || null,
    total: report.summary?.total ?? null,
    created: report.summary?.created ?? null,
    updated: report.summary?.updated ?? null,
    skipped: report.summary?.skipped ?? null,
    failed: report.summary?.failed ?? null
  });
  return report;
}
