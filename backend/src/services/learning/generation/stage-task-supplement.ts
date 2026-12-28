/**
 * 阶段补课（2026-09-30 广度跑批实证驱动）：path-task-design 无视 targetSubtasksForStage
 * 下限的代码兜底。
 *
 * 实证（rw-exam5-01，法考 620h 自述）：每阶段锚 30 课（59.2h × 60 / 120min），8 个阶段里
 * 7 个只交付 5-10 课，实交付 129h = 学习者自述预算的 0.18×。链条上半全部健康
 * （预算锚 728h → 守恒夹到 462h → 每阶段锚 30 课），塌点在最后一公里：模型宁可用长课时
 * 顶，也不补课数。提示词规则 30 早写明「targetSubtasksForStage 是下限不是参考」，
 * 但软规则压不住模型惯性（实测 6/8 阶段不听）。
 *
 * 策略：**一次**补课调用（成本可控）+ 严格去重（同阶段换皮复读是评审实证过的副作用）
 * + 缺口留痕（诚实声明，不假装完整）。补不齐的部分不硬塞—— filler 比缺口更伤产品。
 */
import { titleSimilarity } from './stage-filler';

export interface SupplementTask {
  title?: string;
  estimatedMinutes?: number;
  [key: string]: unknown;
}

export interface MergeSupplementOptions {
  /** subtasksPerStageRange[1]：补课后总数不得超过结构上界 */
  upper: number | null;
  /**
   * 判定「重复课」的标题相似度阈值。默认 0.6——比 stage-filler 的同阶段判据（0.7）更严；
   * 补课去重只是安全网，主防线仍是链路后段的 detectStageFiller。
   */
  dupThreshold?: number;
  /**
   * 只补首轮**缺失的动作族**（2026-09-30 评审实证）：实测补课新增课与首轮课字面相似度
   * 中位仅 0.10-0.38（去重闸门形同虚设），但任务类型分布显示新增课把首轮整个认知弧
   * （acquire→deconstruct→diagnose→model→execute→refine→consolidate）原样重跑一遍
   * ——学习者感知到的「同一件事换说法」。设该字段为任务类型键名（通常 'taskType'）时，
   * 只有首轮没有的动作族才被并入；这既是补质量闸，也是「宁少勿换皮」原则的代码化。
   */
  requireTypeNovelty?: string | null;
  /**
   * 开启 requireTypeNovelty 时：未标注类型的补课任务直接拒收（默认 true）。
   * 评审实证（rw-school5-41）：模型用「不带 type 的任务」穿透类型闸——闸门只查已声明
   * type，下游归一化再把默认类型写回库，等于闸门被静默绕过、19 个新增课仅 ~10% 填缺口。
   */
  rejectNoType?: boolean;
}

export interface MergeSupplementResult<T extends SupplementTask> {
  merged: T[];
  added: T[];
  dropped: T[];
  /** 丢弃原因计数：duplicate=标题近似 / typeRepeat=动作族首轮已有 / noType=未声明类型 / invalid=脏数据 */
  dropReasons: { duplicate: number; typeRepeat: number; noType: number; invalid: number };
}

/**
 * 补课触发判据：有锚、已有产出、且不足锚的 70%（留 30% 容差，避免为 1-2 节课烧一次调用）。
 * 双条件与（2026-10-26 外部评审悖论4）：课数不足 **且** 分钟未饱和才补——
 * `stageMinutesBudget` 是阶段分钟「补课饱和度预算」（=锚×1.25，仅本判据消费，不作为硬上限、
 * 不进入提示词），任务总分钟已吃满其 75% 时说明内容已饱和（如预算 60 分钟装了 2×30 分钟的
 * 扎实任务、锚却是 3 课），再按课数强补只会压薄每课分钟或产出凑数任务。分钟预算缺省
 *（无锚）时退回纯课数判据，行为不变。
 */
export function needsLessonSupplement<T extends SupplementTask>(
  tasks: T[],
  targetSubtasksForStage: number | null | undefined,
  stageMinutesBudget: number | null | undefined,
  options: { intentType?: string | null } = {},
): boolean {
  // 与 path-task-design「补课调用」规则对齐（2026-11-19 审计）：补课下限只对 exam 开放；
  // 普通认知/技能路径「课数不足」不构成补课理由（Exit Node 下宁少勿凑）。
  // 只有显式传入 intentType 时才启用门禁，避免旧调用方（测试/脚本）语义漂移。
  if (options.intentType !== undefined && String(options.intentType || '').trim().toLowerCase() !== 'exam') {
    return false;
  }
  const wanted = Number(targetSubtasksForStage);
  if (!Number.isFinite(wanted) || wanted < 2) return false;
  if (!Array.isArray(tasks) || tasks.length === 0) return false;
  if (tasks.length >= Math.ceil(wanted * 0.7)) return false;
  const budget = Number(stageMinutesBudget);
  if (Number.isFinite(budget) && budget > 0) {
    const totalMinutes = tasks.reduce((sum, task) => sum + (Number(task.estimatedMinutes) || 0), 0);
    if (totalMinutes >= budget * 0.75) return false;
  }
  return true;
}

/**
 * 把补课调用返回的新任务并入既有清单。
 * 三道闸（按序）：① 动作族新颖（requireTypeNovelty 开启时，首轮已有的 taskType 不收）
 * ② 标题近似 ≥ 阈值判重丢弃；③ 无标题脏数据丢弃。新任务之间也互相去重。
 * 最终总数不超过 upper（结构上界）。
 */
export function mergeSupplementTasks<T extends SupplementTask>(
  existing: T[],
  incoming: T[],
  options: MergeSupplementOptions,
): MergeSupplementResult<T> {
  // 补课路径的去重阈值比全局同阶段判据（0.7）更严：评审实证「单调性证明的符号推理链骨架」
  // vs「完整推理链框架」只有 ~0.6，却在 0.7 闸门下存活——补课是"明知有复读风险仍要加课"的
  // 场景，宁可少补，不可放过学习者能感知到的同一件事。
  const dupThreshold = options.dupThreshold ?? 0.6;
  const typeField = options.requireTypeNovelty || null;
  const rejectNoType = options.rejectNoType ?? true;
  const existingTypes = new Set(
    existing.map((t) => String(t?.[typeField || 'taskType'] ?? '').trim()).filter(Boolean),
  );
  const kept: T[] = [];
  const dropped: T[] = [];
  const reasons = { duplicate: 0, typeRepeat: 0, noType: 0, invalid: 0 };
  const seen = [...existing];
  for (const task of incoming || []) {
    if (!task || typeof task.title !== 'string' || !task.title.trim()) {
      dropped.push(task); reasons.invalid += 1; continue;
    }
    let type = '';
    if (typeField) {
      type = String(task[typeField] ?? '').trim();
      if (!type) {
        // 未声明类型：无法验证它填补了哪个动作族缺口，拒收（下游归一化会把默认类型写回库，
        // 放行等于让类型闸静默失效——评审实证的穿透路径）
        if (rejectNoType) { dropped.push(task); reasons.noType += 1; continue; }
      } else if (existingTypes.has(type)) {
        dropped.push(task); reasons.typeRepeat += 1; continue;
      }
    }
    // 补课去重保留「≥6 字公共前缀」判据：这里丢的是**新补进来的候选**，误丢的代价是
    // 「这节课没补上」，可逆且不伤已有内容；而跨阶段复读检测（dropCrossStageDuplicates）
    // 面向已生成的课，误删不可逆，那边只观测、不删课（2026-12-07）。
    const title = task.title;
    const duplicate = seen.some((t) => titlesTooClose(t?.title, title, dupThreshold));
    if (duplicate) { dropped.push(task); reasons.duplicate += 1; continue; }
    kept.push(task);
    seen.push(task);
    if (typeField && type) existingTypes.add(type);
  }
  let merged = [...existing, ...kept];
  const upper = Number(options.upper);
  if (Number.isFinite(upper) && upper >= 1 && merged.length > upper) {
    merged = merged.slice(0, Math.floor(upper));
  }
  const added = merged.slice(existing.length);
  return { merged, added, dropped, dropReasons: reasons };
}

export function titlesTooClose(a: string | undefined, b: string, threshold: number): boolean {
  if (!a) return false;
  if (titleSimilarity(a, b) >= threshold) return true;
  // 公共前缀判据（2026-09-30 b2 评审实证）：「搭建单调性证明的符号推理链骨架」vs「完整推理链框架」
  // 相似度只有 0.47，却共用 8 字题干——这类「同一题干+换尾缀」是补课换皮的主要形态，
  // 纯相似度拦不住。≥6 字公共前缀或互为包含即判重复。
  //
  // 只给「可逆动作」用（补课丢候选、同阶段补课的近重复丢弃）。**删已生成课**不要用这条：
  // 见 `sameLessonSameAction`。
  const na = a.replace(/[\s，。、；：:；,.;/／·\-—－()（）[\]【】"'“”‘’]/g, '');
  const nb = b.replace(/[\s，。、；：:；,.;/／·\-—－()（）[\]【】"'“”‘’]/g, '');
  if (na.length < 6 || nb.length < 6) return false;
  let prefix = 0;
  while (prefix < Math.min(na.length, nb.length) && na[prefix] === nb[prefix]) prefix += 1;
  return prefix >= 6 || na.includes(nb) || nb.includes(na);
}

/**
 * 动作词面（与 `stage-cross-stage-action` 的 FAMILY_PATTERNS 同源口径，只取动词/动宾短语本身）。
 *
 * 用途：把标题拆成「动作」与「对象」两层，判断两节课是不是**同一个动作做同一个对象**。
 * 反复核对过三类真实样本的区分度（2026-12-05）：
 *   真复读（应删）：「回放被岔开的对话，定位非谓语动词误用」vs「…复查非谓语动词」→ 共同动作「回放」
 *   合法递进（不该删）：「给这五个分子标出电子给向」vs「…判活化或钝化」→ 动作不重合
 *   合法递进（不该删）：「…回查一篇摘要的结果句」vs「…改写自己的摘要结果句」→ 动作不重合
 * 所以「对象相近」单独不够，必须同时有共同动作才算复读。
 */
const ACTION_VOCAB = [
  '回放', '复查', '回查', '定位', '指认', '认出', '识别', '标出', '逐句', '逐轮', '对上号',
  '找出', '说出', '抽掉', '拿掉', '缺了', '缺哪', '断在', '露馅', '失效', '对比', '差异',
  '设计', '映射', '对应到', '架构', '画图', '画出', '搭建', '配置', '配成', '跑通', '创建',
  '导出', '写成', '成稿', '答辩', '汇报', '讲述', '产出', '新情形', '迁移', '综合实战',
  '自选', '真实场景', '连判', '查看', '执行', '分析', '拆解', '拆分', '核对', '检查',
  '回顾', '整理', '重写', '改写', '应用', '练习', '提炼', '归纳', '复述', '讲解', '标注',
];

function actionTokens(text: string): Set<string> {
  const out = new Set<string>();
  for (const word of ACTION_VOCAB) if (String(text || '').includes(word)) out.add(word);
  return out;
}

function stripActionTokens(text: string): string {
  let out = String(text || '');
  for (const word of ACTION_VOCAB) out = out.split(word).join(' ');
  return out.replace(/[\s，。、；：:；,.;/／·\-—－()（）[\]【】"'“”‘’]/g, '');
}

/**
 * 两节课是否**同一个动作 + 同一个对象**（跨阶段删课的唯一判据）。
 *
 * 与 `titlesTooClose` 的分工：那条是「像不像」（字面），这条是「是不是同一件事」（结构）。
 * 删课不可逆，只认后者——字面相似会把「同一材料上换了判断动作」的两节合法课判成复读
 * （实测：`用共振结构式标出 -SH…` vs `…画出 -NO2 的吸电子路径` 相似度 0.24，
 * 但共享 6 字前缀，旧判据照样删掉）。
 *
 * 判定 = ① 去动作后对象相似度 ≥ objectThreshold；且 ② 至少一个动作词重合。
 * 两者缺一不判：只满足①是「同一对象不同动作」（合法递进），只满足②是「同一动作不同对象」（合法迁移）。
 */
export function sameLessonSameAction(
  a: string | undefined,
  b: string | undefined,
  options: { objectThreshold?: number } = {},
): boolean {
  if (!a || !b) return false;
  const objectThreshold = options.objectThreshold ?? 0.6;
  const shared = [...actionTokens(a)].filter((word) => actionTokens(b).has(word));
  if (shared.length === 0) return false;
  return titleSimilarity(stripActionTokens(a), stripActionTokens(b)) >= objectThreshold;
}

/** 补课调用的输入形状（提示词侧按 supplementRequest 规则消费） */
export interface SupplementRequest {
  /** 还差几节课（锚 - 既有，已按去重前的原始差计） */
  needed: number;
  /** 既有任务标题与类型：补的是「清单之外的新方向」，不是重写 */
  existing: Array<{ title: string; type?: string }>;
  /** 单课时长区间，补课任务同样受约束 */
  minutesRange: [number, number] | null;
  stageNumber: number;
}

export function buildSupplementRequest<T extends SupplementTask>(
  tasks: T[],
  targetSubtasksForStage: number,
  stageNumber: number,
  subtaskMinutesRange: [number, number] | null,
): SupplementRequest {
  return {
    needed: Math.max(1, targetSubtasksForStage - tasks.length),
    existing: tasks.map((t) => ({ title: String(t.title || ''), type: t.type as string | undefined })),
    minutesRange: subtaskMinutesRange,
    stageNumber,
  };
}
