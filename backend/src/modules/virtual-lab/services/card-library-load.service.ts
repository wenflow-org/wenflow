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
 *
 * 分诊守门哨兵（2026-12-17）：源 JSON 里有 4 张 `eval.expect=triage` / `story.goalSeed.expectPlan=false`
 * 的守门卡（E10/F97/F99/F100），它们不会生成学习路径，只供 golden-eval / 手工评测。
 * 因此「内置卡库探测 / 加载」只统计与导入非 triage 卡（56 张）；源 JSON 保持 60 张不变，
 * `getBundledCardKeys` 也仍返回全量 60 个 key（stale_bundled 语义不变，哨兵不会被误当退场旧卡）。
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
  /** 可运行卡数（已排除分诊守门哨兵；源文件总张数仍为 60；不可用时为 0） */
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

/** 从内置卡库文档取卡数组：顶层数组或 `{ cards: [...] }`，其它形态返回 null。 */
function readCardsFromDoc(doc: unknown): unknown[] | null {
  if (Array.isArray(doc)) return doc;
  if (doc && typeof doc === 'object' && Array.isArray((doc as { cards?: unknown }).cards)) {
    return (doc as { cards: unknown[] }).cards;
  }
  return null;
}

/**
 * 分诊守门哨兵判据（纯函数）：评测标注 `eval.expect === 'triage'`，或任一故事声明
 * `goalSeed.expectPlan === false`（评测标注与 expectPlan 以更宽的一侧为准）。
 * 源卡（story / stories）与已入库画像（storyPool）两种形态都认。
 */
export function isTriageCard(card: unknown): boolean {
  if (!card || typeof card !== 'object') return false;
  const c = card as Record<string, unknown>;
  const evalField = c.eval;
  if (evalField && typeof evalField === 'object' && (evalField as Record<string, unknown>).expect === 'triage') {
    return true;
  }
  const seed = c.personaSeed && typeof c.personaSeed === 'object' ? (c.personaSeed as Record<string, unknown>) : null;
  const scenario = seed?.scenarioCard && typeof seed.scenarioCard === 'object'
    ? (seed.scenarioCard as Record<string, unknown>)
    : null;
  if (scenario?.expectPlan === false) return true;
  const stories: unknown[] = [
    ...(Array.isArray(c.stories) ? c.stories : []),
    ...(Array.isArray(c.storyPool) ? c.storyPool : []),
    ...(c.story ? [c.story] : []),
  ];
  return stories.some((story) => {
    if (!story || typeof story !== 'object') return false;
    const goalSeed = (story as Record<string, unknown>).goalSeed;
    return !!goalSeed && typeof goalSeed === 'object' && (goalSeed as Record<string, unknown>).expectPlan === false;
  });
}

/** 过滤掉分诊守门哨兵卡（纯函数）：内置卡库计数与导入共用同一判据。 */
export function filterRunnableBundledCards<T>(cards: T[]): T[] {
  return cards.filter((card) => !isTriageCard(card));
}

/** 只读探测：内置卡库是否可用、有多少张可运行卡（分诊哨兵不计）。UI 用它决定空态文案与按钮。 */
export function getBundledCardLibraryInfo(filePath: string = BUNDLED_CARDS_FILE): BundledCardLibraryInfo {
  const { content, reason } = readBundledCards(filePath);
  if (!content) return { available: false, total: 0, reason };
  try {
    const cards = readCardsFromDoc(JSON.parse(content) as unknown);
    // 只统计可运行卡：4 张 triage 守门哨兵仍在源 JSON 里（golden-eval / 手工评测要用），但不算可加载卡。
    return { available: true, total: cards ? filterRunnableBundledCards(cards).length : 0 };
  } catch {
    return { available: false, total: 0, reason: '内置卡库文件解析失败，请改用导入卡' };
  }
}

/**
 * 读取内置卡库里的 cardKey 集合（用于检测历史退场旧卡）；文件缺失时返回空集合。
 * 注意：这里刻意返回全量 key（含 4 张 triage 哨兵）——若只返回可运行卡 key，
 * 已手工导入的哨兵卡会被 stale_bundled 清理误判为「退场旧卡」。
 */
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
 * 只把非 triage 卡交给 importCards（分诊哨兵不入库；源 JSON 保留它们供 golden-eval / 手工评测）。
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
  let importContent = content;
  let excludedTriage = 0;
  try {
    const doc = JSON.parse(content) as unknown;
    const cards = readCardsFromDoc(doc);
    if (cards) {
      const runnable = filterRunnableBundledCards(cards);
      excludedTriage = cards.length - runnable.length;
      // 顶层数组 / { cards } 文档都保形；其它顶层字段（如 version）原样带回
      const filteredDoc = Array.isArray(doc) ? runnable : { ...(doc as Record<string, unknown>), cards: runnable };
      importContent = JSON.stringify(filteredDoc);
    }
  } catch {
    /* JSON 损坏：原样交给 importCards，由它给出既有的 parseError 口径 */
  }
  const report = await importCards(importContent, 'json', { enrich: false, update });
  logger.info('[card-library] 内置卡库加载完成', {
    file: filePath,
    update,
    excludedTriage,
    parseError: report.parseError || null,
    total: report.summary?.total ?? null,
    created: report.summary?.created ?? null,
    updated: report.summary?.updated ?? null,
    skipped: report.summary?.skipped ?? null,
    failed: report.summary?.failed ?? null
  });
  return report;
}
