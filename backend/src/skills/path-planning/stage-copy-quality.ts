/**
 * 阶段简介「模板套话」确定性检测（R15，2026-12-22）。
 *
 * 背景：path-planning 模型把「显式复用 hub 概念」写成同一句衔接套话，阶段 2/3/4 的
 * description 反复以「回到/沿着…主线」「在新场景中复用它」开头（实测中国近现代史、
 * 教育学原理等路径），读起来像复制粘贴。提示词已要求每阶段写独有对象/任务/产出；
 * 这里再做一道确定性质量门，只在 softValidate 中使用：命中 → 带具体反馈重试一次；
 * 最后一次仍命中则按当前输出继续，不让文案问题阻断整条路径生成。
 *
 * 只识别「可复核的重复」，不做语义猜测：
 *   1) ≥2 个阶段的 description 含「回到/沿着/承接…主线/脉络/线索/框架/轴」式衔接从句；
 *   2) ≥2 个阶段的 description 共享一段长原文（≥14 字，或 ≥8 字且带模板标记）。
 * 单个阶段偶尔用一次「回到…主线」是正常写法，不会命中。
 */

export type StageDescriptionCopyIssueCode =
  | 'MAINLINE_TEMPLATE_REPEATED'
  | 'SHARED_LONG_PHRASE';

export interface StageDescriptionCopyIssue {
  code: StageDescriptionCopyIssueCode;
  /** 命中的阶段号（1-based，取 milestone.stageNumber，缺失时按数组序回退）。 */
  stageNumbers: number[];
  /** 命中的模板从句或共享长句（截断到 60 字），供重试反馈与遥测引用。 */
  sample: string;
}

export interface StageDescriptionCopyAssessment {
  valid: boolean;
  issues: StageDescriptionCopyIssue[];
  failureReason?: string;
}

/** 阶段简介的「衔接套话」从句：以回到/沿/承接/复用…起头，落到主线/脉络/线索/框架/轴。 */
const MAINLINE_CALLBACK_CLAUSE = new RegExp(
  '^(?:本阶段|这一阶段|该阶段|此阶段)?'
  + '(?:先|再|然后|接着|随后|继续|进一步|最后|再次|重新|并|同时)?'
  + '(?:回到|重回|回看|沿|沿着|顺着|沿用|承接|接回|扣住|围绕|紧接|衔接|循着|循|复用|用|以|从)'
  + '[^，,。；;：:！？!?]{1,40}?'
  + '(?:主线|脉络|线索|框架|轴|轨道|问题链|问题转向)'
  + '[^，,。；;：:！？!?]{0,8}$',
);

const CLAUSE_SPLIT = /[，,；;。！？!?\n]/;
const QUOTES_RE = /[「」『』“”"'‘’（）()《》【】\[\]]/g;
const TEMPLATE_MARKERS = ['主线', '脉络', '线索', '框架', '轨道', '问题转向', '新场景中复用', '复用它', '回到', '沿着', '承接'];

function normalizeClause(value: string): string {
  return value.replace(QUOTES_RE, '').replace(/\s+/g, '').trim();
}

function normalizeDescription(value: string): string {
  return value.replace(/[^\u4e00-\u9fffA-Za-z0-9]/g, '').toLowerCase();
}

function clausesOf(description: string): string[] {
  return description.split(CLAUSE_SPLIT).map(normalizeClause).filter(Boolean);
}

function stageNumberOf(record: Record<string, unknown>, index: number): number {
  const raw = Number(record.stageNumber);
  return Number.isFinite(raw) && raw > 0 ? raw : index + 1;
}

function longestCommonSubstring(a: string, b: string): { length: number; text: string } {
  if (!a || !b) return { length: 0, text: '' };
  let best = 0;
  let end = 0;
  let prev = new Uint16Array(b.length + 1);
  for (let i = 1; i <= a.length; i += 1) {
    const cur = new Uint16Array(b.length + 1);
    for (let j = 1; j <= b.length; j += 1) {
      if (a[i - 1] === b[j - 1]) {
        cur[j] = prev[j - 1] + 1;
        if (cur[j] > best) {
          best = cur[j];
          end = i;
        }
      }
    }
    prev = cur;
  }
  return { length: best, text: a.slice(end - best, end) };
}

function truncateSample(value: string): string {
  return value.length > 60 ? `${value.slice(0, 60)}…` : value;
}

/**
 * 评估一组 milestones 的 description 是否存在复读式模板。
 * 入参允许 raw model 输出/coerce 后形态（未知结构一律当空，不抛错）。
 */
export function assessStageDescriptionCopy(milestones: unknown): StageDescriptionCopyAssessment {
  const list = Array.isArray(milestones) ? milestones : [];
  const entries = list
    .map((item, index) => {
      const record = item && typeof item === 'object' ? item as Record<string, unknown> : {};
      const description = typeof record.description === 'string' ? record.description : '';
      return {
        stage: stageNumberOf(record, index),
        description,
        normalized: normalizeDescription(description),
      };
    })
    .filter((entry) => entry.normalized.length > 0);
  if (entries.length < 2) return { valid: true, issues: [] };

  const issues: StageDescriptionCopyIssue[] = [];

  // 规则 1：≥2 个阶段都含「回到/沿/承接…主线」式衔接从句（同一句模板词换了宾语也算）。
  const callbackStages: number[] = [];
  let callbackSample = '';
  for (const entry of entries) {
    const hit = clausesOf(entry.description).find((clause) => MAINLINE_CALLBACK_CLAUSE.test(clause));
    if (hit) {
      callbackStages.push(entry.stage);
      if (!callbackSample) callbackSample = hit;
    }
  }
  if (callbackStages.length >= 2) {
    issues.push({
      code: 'MAINLINE_TEMPLATE_REPEATED',
      stageNumbers: callbackStages,
      sample: truncateSample(callbackSample),
    });
  }

  // 规则 2：≥2 个阶段共享长段原文（≥14 字；或 ≥8 字且含模板标记）。
  // 健康路径里偶尔共享 8–11 字的领域短语（如「知识类型与认知层级」）不命中。
  const sharedStageSet = new Set<number>();
  let sharedSample = '';
  for (let i = 0; i < entries.length; i += 1) {
    for (let j = i + 1; j < entries.length; j += 1) {
      const { length, text } = longestCommonSubstring(entries[i].normalized, entries[j].normalized);
      const hasTemplateMarker = TEMPLATE_MARKERS.some((marker) => text.includes(marker));
      if (length >= 14 || (length >= 8 && hasTemplateMarker)) {
        sharedStageSet.add(entries[i].stage);
        sharedStageSet.add(entries[j].stage);
        if (text.length > sharedSample.length) sharedSample = text;
      }
    }
  }
  if (sharedStageSet.size >= 2) {
    issues.push({
      code: 'SHARED_LONG_PHRASE',
      stageNumbers: Array.from(sharedStageSet).sort((a, b) => a - b),
      sample: truncateSample(sharedSample),
    });
  }

  if (issues.length === 0) return { valid: true, issues: [] };

  const allStages = Array.from(new Set(issues.flatMap((issue) => issue.stageNumbers))).sort((a, b) => a - b);
  const failureReason = `PATH_PLANNING_STAGE_COPY_TEMPLATE(stages=${allStages.join(',')}; sample=${issues[0].sample})`;
  return { valid: false, issues, failureReason };
}
