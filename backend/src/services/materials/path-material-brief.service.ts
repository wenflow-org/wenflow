/**
 * path-material-brief 惰性编排（Document Summary Index 摘要节点的确定性编排层）。
 *
 * 设计：brief 是「附加知识堆」的一次性结构化理解——**首次被消费时生成一次**，
 * 持久化到资料记录（MaterialRecord.brief），此后 goal/path 零成本复用。
 *
 * 关键行为：
 * - 惰性 + 在途去重：同资料的并发请求共享同一次生成；超时/失败不落盘（下次可重试）。
 * - 截断采样：输入正文上限 BRIEF_INPUT_CHARS，超长附截断标记（Prompt 侧声明只就所给部分理解）。
 * - fail-open：任何异常返回 null，调用方降级为元信息清单，绝不阻塞 goal 对话 / path 生成。
 * - deadline 语义：collectWithDeadline 让调用方限定等待预算；到点未完成的生成**继续在后台跑**，
 *   落盘后由下一次消费自然拾取（不会白烧 LLM）。
 */
import { logger } from '../../utils/logger';
import { generateMaterialBriefDraft } from '../../skills/path-material-brief';
import type { MaterialBrief, MaterialBriefSectionInput } from '../../skills/path-material-brief/types';
import { chunkMaterialMarkdown } from './material-chunker';
import { buildSectionCoordinate } from './material-section-coordinate';
import { readMaterial, updateRecord, type MaterialRecord } from './material-store';
import { selectRepresentativeText } from './material-semantic.service';

/** brief 生成的输入正文上限（超出采样并附截断标记）。 */
const BRIEF_INPUT_CHARS = 24_000;
/**
 * 已由代码直出章节坐标时的正文预算（2026-12-07）：目录不再靠模型通读全文，
 * 只需覆盖 overview/coreConcepts 的语义面，12k 足够且明显省 token。
 */
const BRIEF_INPUT_CHARS_WITH_SECTIONS = 12_000;
/** 传给模型写 gist 的每章代表片段长度。 */
const BRIEF_SECTION_EXCERPT_CHARS = 320;
/** brief 目录上限（与 prompt 的 toc≤30 对齐）。 */
const BRIEF_MAX_SECTIONS = 30;
/** 单份 brief 生成的超时硬上限。 */
const BRIEF_TIMEOUT_MS = 45_000;
/** 代表采样（嵌入）的等待预算——超出即退回头部截断，不挤占 brief 的 LLM 预算。 */
const BRIEF_SAMPLE_TIMEOUT_MS = 15_000;

const inflight = new Map<string, Promise<MaterialBrief | null>>();

/**
 * 文档级章节坐标 + 每章代表片段（确定性，无 LLM）：
 * 标题与 id 来自解析层 anchors，片段来自同一套切块坐标的首块正文。
 * anchors 缺失（纯 txt / 旧记录）→ 返回空数组，prompt 走旧的「模型自抄目录」口径。
 */
function buildBriefSections(record: MaterialRecord, markdown: string): MaterialBriefSectionInput[] {
  const coordinate = buildSectionCoordinate(record.anchors, { limit: BRIEF_MAX_SECTIONS });
  if (coordinate.length === 0) return [];
  let excerptById = new Map<string, string>();
  try {
    const chunks = chunkMaterialMarkdown(markdown, { maxChunks: 400, sectionCoordinate: coordinate });
    excerptById = new Map();
    for (const chunk of chunks) {
      if (!chunk.sectionId || excerptById.has(chunk.sectionId)) continue;
      const text = String(chunk.text || '')
        .replace(/^#{1,6}\s*/, '')
        .trim();
      if (text) excerptById.set(chunk.sectionId, text.slice(0, BRIEF_SECTION_EXCERPT_CHARS));
    }
  } catch (error) {
    logger.warn('[path-material-brief] 章节片段抽取失败（只带标题，不带片段）', {
      materialId: record.id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
  return coordinate.map((section) => ({
    id: section.id,
    title: section.title,
    excerpt: excerptById.get(section.id) || section.preview || '',
  }));
}

/**
 * 超长正文的 brief 输入组装：优先**语义代表采样**（选与原文档各主题最相关的块，
 * 避免"开头是目录/前言 → 只理解到目录"），采样不可用（未启用/嵌入失败）时退回头部截断。
 * 两条路都保证输入 ≤ budget 量级（采样按预算拼、截断按字切）。
 */
async function composeBriefInput(record: MaterialRecord, markdown: string, budgetChars: number): Promise<string> {
  if (markdown.length <= budgetChars) return markdown;
  try {
    const sampled = await selectRepresentativeText(record, markdown, budgetChars, {
      timeoutMs: BRIEF_SAMPLE_TIMEOUT_MS,
    });
    if (sampled && sampled.trim()) return sampled;
  } catch (error) {
    logger.warn('[path-material-brief] 代表采样失败，退回头部截断', {
      userId: record.userId,
      materialId: record.id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
  return `${markdown.slice(0, budgetChars)}\n\n（已截断：仅提供前 ${budgetChars} 字）`;
}

/** brief 是否含可用于下游的语义（空壳不落盘：目录坐标由代码填，gist 全空等于没理解）。 */
function hasBriefSubstance(brief: MaterialBrief | null): brief is MaterialBrief {
  if (!brief) return false;
  return Boolean(
    brief.overview
    || brief.coreConcepts.length > 0
    || brief.toc.some((entry) => entry.gist)
  );
}

function inflightKey(userId: string, id: string): string {
  return `${userId}::${id}`;
}

function sleep(ms: number): Promise<null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    // deadline 定时器不阻止进程退出（到点前进程要退就退，race 对端自然兜底）
    if (typeof timer.unref === 'function') timer.unref();
  });
}

/** 记录上已持久化的 brief（无则 null）。 */
export function readBriefFromRecord(record: MaterialRecord): MaterialBrief | null {
  return record.brief ?? null;
}

/**
 * 取资料的 brief：已持久化直接返回；否则生成一次并落盘。
 * 失败/超时返回 null（fail-open），调用方降级为元信息清单。
 */
export async function getOrGenerateMaterialBrief(record: MaterialRecord): Promise<MaterialBrief | null> {
  if (record.brief) return record.brief;
  const key = inflightKey(record.userId, record.id);
  const existing = inflight.get(key);
  if (existing) return existing;

  const task = (async (): Promise<MaterialBrief | null> => {
    try {
      const { markdown } = readMaterial(record.userId, record.id) ?? { markdown: '' };
      if (!markdown.trim()) return null;
      // 章节坐标由代码直出（anchors）；有坐标时目录不再依赖模型通读全文，输入预算也收紧。
      const sections = buildBriefSections(record, markdown);
      const inputText = await composeBriefInput(
        record,
        markdown,
        sections.length > 0 ? BRIEF_INPUT_CHARS_WITH_SECTIONS : BRIEF_INPUT_CHARS
      );
      const result = await Promise.race([
        generateMaterialBriefDraft({ name: record.name, markdown: inputText, sections }),
        sleep(BRIEF_TIMEOUT_MS),
      ]);
      if (!result) {
        logger.warn('[path-material-brief] brief 生成超时（fail-open；在途任务继续，落盘后下次拾取）', {
          userId: record.userId,
          materialId: record.id,
        });
        return null;
      }
      if (result.status !== 'ok' || !result.brief) {
        logger.info('[path-material-brief] not_found，不生成 brief', {
          userId: record.userId,
          materialId: record.id,
          notes: result.notes,
        });
        return null;
      }
      // 空壳 brief（overview/gist/concepts 全空）不落盘：下游会把「有 brief」当成「已理解」，
      // 落一个只有坐标、没有语义的对象比 null 更误导。
      if (!hasBriefSubstance(result.brief)) {
        logger.info('[path-material-brief] 空壳 brief，不落盘（下次消费重试）', {
          userId: record.userId,
          materialId: record.id,
          notes: result.notes,
        });
        return null;
      }
      updateRecordQuietly(record, result.brief);
      return result.brief;
    } catch (error) {
      logger.warn('[path-material-brief] brief 生成失败（fail-open，下次消费重试）', {
        userId: record.userId,
        materialId: record.id,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    } finally {
      inflight.delete(key);
    }
  })();

  inflight.set(key, task);
  return task;
}

function updateRecordQuietly(record: MaterialRecord, brief: MaterialBrief): void {
  try {
    updateRecord(record.userId, record.id, { brief, briefGeneratedAt: new Date().toISOString() });
  } catch (error) {
    logger.warn('[path-material-brief] brief 落盘失败（不影响本次消费）', {
      userId: record.userId,
      materialId: record.id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * 上传后异步预热 brief（不 await、失败静默；与 getOrGenerateMaterialBrief 共用 inflight 去重表）：
 * 让学习者确认目标进入 Path 阶段时直接命中已落盘 brief，免去关键路径干等。
 * 单测环境默认跳过，避免无 mock 测试意外触达模型网关。
 */
export function warmMaterialBrief(record: MaterialRecord): void {
  if (!record || record.brief) return;
  if (process.env.MATERIAL_BRIEF_WARM_DISABLED === '1') return;
  const inTestRuntime = process.env.NODE_ENV === 'test' || Boolean(process.env.JEST_WORKER_ID);
  if (inTestRuntime && process.env.MATERIAL_BRIEF_WARM_FORCE !== '1') return;
  void getOrGenerateMaterialBrief(record).catch(() => undefined);
}

/**
 * 为一组资料确保 brief，受总等待预算约束：
 * 所有缺失的 brief **同时开始生成**，调用方最多等 deadlineMs；
 * 到点未完成的返回 null（生成仍在后台继续并落盘，下次消费拾取）。
 */
export async function collectBriefsWithDeadline(
  records: MaterialRecord[],
  deadlineMs: number
): Promise<Array<MaterialBrief | null>> {
  if (!records.length) return [];
  const tasks = records.map((record) => getOrGenerateMaterialBrief(record));
  const deadline = sleep(deadlineMs);
  return Promise.all(tasks.map((task) => Promise.race([task, deadline])));
}
