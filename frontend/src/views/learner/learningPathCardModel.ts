/* eslint-disable @typescript-eslint/no-explicit-any -- 列表响应为后端多版本 DTO 的宽松归一（原 V2LearningPaths 内联逻辑原样迁出） */
// 路径卡片视图模型（从 V2LearningPaths.vue 拆出以控制单文件行数）：
// 列表响应 → 卡片；置顶标记 pinned 由后端 pinnedAt 归一（列表已按置顶优先排好，前端不再重排默认序）。
import { buildGenerationRetryCopy, buildPathActivityAnchor, isDesignPollingActive } from './learningPathProgress';
import { stripPseudoTime } from '@/utils/timeText';

export type CardKind = 'ready' | 'generating' | 'failed' | 'completed';

export interface PathCard {
  id: string;
  title: string;
  desc: string;
  /** 副行（原型 wf-pathitem__sub）：已生成的课数 · 阶段数；只存展示文案，desc 仍供搜索 */
  sub: string;
  kind: CardKind;
  stages: number;
  stageDone: number;
  percent: number;
  /** 已组好的课数（2026-09-29 口径修正：呈现「已生成什么」，不呈现「预计你要投入多少」） */
  lessons?: number;
  retryType: 'core' | 'stage_design' | null;
  retryLabel: string;
  phaseText: string;
  errorText: string;
  status?: string;
  /** 时间锚点（最近学习 / 更新于 / 创建于）：可见相对时间 + 绝对时间 title */
  anchorText?: string;
  anchorTitle?: string;
  /** 渐进式：已有阶段可学，后续阶段设计 run 真正在 queued/processing（继续轮询） */
  designActive?: boolean;
  /** 用户置顶标记（后端 pinnedAt 非空）；置顶卡在列表最前并显示「已置顶」 */
  pinned: boolean;
}

/** 生成中卡片的进度文案（唯一来源）：首屏渲染（normalize）与轮询刷新（pollOnce）必须一字不差。
    2026-10-08 走查 #15：这两处原先各写一份，轮询一跑就把「主结构生成中，一般 1-2 分钟内完成…」
    换成「主结构生成中…」，那句用户最需要的时长承诺整段消失（手机档实测只剩短句，
    且本屏 docH=视口高、没有滚动可达的后半段）。抽成一处后不可能再各自漂移。 */
export const CORE_PHASE_TEXT = '路径生成中…';
export function phaseTextOf(lc: { phase?: string | null; completedStages?: number | null; totalStages?: number | null }) {
  if (lc.phase === 'core') return CORE_PHASE_TEXT;
  // 阶段数已满但整体未 ready：这是「任务正在写入」而不是 100% 卡死（#112）
  const done = lc.completedStages ?? 0;
  const total = lc.totalStages ?? 0;
  if (total > 0 && done >= total) return '课时正在写入…';
  return `课程准备中（${done}/${lc.totalStages ?? '?'}）…`;
}

/** 原型副行（wf-pathitem__sub）：「已生成 24 节课 · 4 个阶段」；
    2026-11-25 去时间化：不再用任务分钟折算「约 N 小时」——那是估算，不是用户给的约束。
    2026-12-12 复查：「已备好」会被读成整条路径的课都排好了，实际后续阶段是随进度生成的；
    只陈述当前已生成的数量。
    数据不全回退「共 N 阶段」，一个字段都没有就留空（不编造「目标日期」——后端无此字段） */
export function buildSub(stages: number, lessons?: number) {
  const parts: string[] = [];
  if (lessons) parts.push(`已生成 ${lessons} 节课`);
  if (stages) parts.push(`${stages} 个阶段`);
  return parts.join(' · ');
}

export function normalizePathCard(p: Record<string, any>): PathCard {
  const lc = p.generationLifecycle;
  const title = p.title || p.name || '未命名路径';
  // AI 生成的简短摘要优先（path-planning summary），旧数据回退用户目标原文；
  // 摘要只剩伪时间时继续回退，避免整段描述被剥空。
  const desc = stripPseudoTime(p.summary) || stripPseudoTime(p.description);
  // 2026-11-04 走查：阶段数以路径自身为准（阶段列表 / totalStages），不再优先 generationLifecycle.totalStages——
  // 后者取自生成 run 的 totalItems（渐进式 core run 恒为 1），会把 4 阶段的路径在列表卡显示成「第 1 / 1 阶段」，
  // 与同 id 详情页 hero 的「1 / 4 当前阶段」自相矛盾（详情页取路径阶段列表长度）。
  const ownStages: number = p.milestones?.length ?? p.weeks?.length ?? 0;
  const stages: number = ownStages || p.totalStages || lc?.totalStages || 0;
  // 设计阶段真正在跑（queued/processing）才需要轮询；失败/暂停/就绪都停。
  const designActive = isDesignPollingActive(lc);
  const pinned = Boolean(p.pinnedAt);

  if (lc && lc.phase !== 'ready') {
    // 只有「不可学」的失败/生成态才占满整张卡。
    // 渐进式后续阶段设计进行中/失败但已有阶段可学 → 继续走下面的学习进度卡，
    // 不能让设计阶段把学习进度（百分比/阶段数）整块盖成 0。
    const canStillLearn = lc.canStartLearning === true && stages > 0;
    if ((lc.status === 'failed' || lc.status === 'stale') && !canStillLearn) {
      return {
        id: p.id, title, desc, sub: buildSub(stages), kind: 'failed', stages, stageDone: lc.completedStages ?? 0,
        percent: 0, retryType: lc.retryType,
        retryLabel: buildGenerationRetryCopy(lc.retryType).action,
        phaseText: '', errorText: lc.errorMessage || '', designActive: false, status: p.status, pinned
      };
    }
    if (!canStillLearn) {
      const phaseText = phaseTextOf(lc);
      return {
        id: p.id, title, desc, sub: buildSub(stages), kind: 'generating', stages, stageDone: lc.completedStages ?? 0,
        percent: 0, retryType: null, retryLabel: '', phaseText, errorText: '', designActive, status: p.status, pinned
      };
    }
  }

  // ready
  const weeks = p.milestones || p.weeks || [];
  let totalTasks = 0;
  let doneTasks = 0;
  let stageDone = 0;
  for (const w of weeks) {
    const tasks = w.subtasks || w.tasks || [];
    let stageAllDone = tasks.length > 0;
    for (const t of tasks) {
      totalTasks += 1;
      if (t.status === 'completed') doneTasks += 1;
      else stageAllDone = false;
    }
    if (stageAllDone) stageDone += 1;
  }
  // 权威学习进度：优先用后端/规范化后的 learningProgress（只数真实任务），
  // 旧数据才回退到前端按任务状态现算。设计进度永远不冒充这里的百分比。
  const learningProgress = lc?.learningProgress ?? p.learningProgress ?? null;
  const lessonCount = learningProgress?.totalTasks ?? totalTasks;
  const percent = learningProgress
    ? Math.max(0, Math.min(100, Math.round(learningProgress.percent)))
    : (totalTasks ? Math.round((doneTasks / totalTasks) * 100) : 0);
  const kind: CardKind = p.status === 'completed' ? 'completed' : 'ready';
  const totalStages = learningProgress?.totalStages || stages || weeks.length;
  const stageDoneCount = learningProgress?.completedStages ?? stageDone;
  /* 时间锚点：完成时间 > 路径更新时间 > 创建时间（口径见 learningPathProgress） */
  const anchor = buildPathActivityAnchor({
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
    tasks: weeks.flatMap((w: Record<string, any>) => w.subtasks || w.tasks || [])
  });
  return {
    id: p.id, title, desc,
    sub: buildSub(totalStages, lessonCount),
    kind, stages: totalStages, stageDone: stageDoneCount,
    percent, lessons: totalTasks, retryType: null, retryLabel: '', phaseText: '', errorText: '', status: p.status,
    anchorText: anchor?.text, anchorTitle: anchor?.title, designActive, pinned
  };
}
