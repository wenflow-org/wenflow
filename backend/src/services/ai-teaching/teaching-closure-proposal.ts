/**
 * 课堂收束确认卡（2026-12-10）。
 *
 * 为什么要它：此前模型给出完成信号后，学习页直接调用 complete_task 自动结算——
 * 学员没有“看一眼这个面板、判断它符不符合我的需要”的机会；虚拟学习者只能靠在对话里
 * 说「老师我下课了」来表达结束，这既不像真人，也让结课变成了话术判断。
 *
 * 现在模型给出完成信号（control.isCompletionCandidate + 契约达标）后，平台下发一张
 * 结构化确认卡：写清这节覆盖了什么、证据到什么程度，学员自己决定「完成并结算」还是
 * 「再练一会儿」。接受动作仍走同一个 finalize 接口；拒绝只是关掉卡片继续上课。
 *
 * 本模块是纯函数：只组装卡片文案，不读环境、不判语义。
 */
import type { LessonReport } from './lesson-contract';

export interface TeachingClosureProposal {
  kind: 'lesson-complete';
  title: string;
  /** 给学员判断“符不符合我需求”的事实清单（不是模型自由文案） */
  lines: string[];
  acceptLabel: string;
  declineLabel: string;
  /** 提出该卡的回合 revision（前端按它去重，避免同一张卡反复弹出） */
  revision: number;
}

export function buildTeachingClosureProposal(input: {
  revision: number;
  lessonReport?: LessonReport | null;
  /** 课末终检状态（未启用/未发题时缺省） */
  exitTicket?: { asked?: boolean; passed?: boolean } | null;
  /** 核心知识点明细缺失时的兜底（看板已掌握项） */
  coveredKcs?: string[] | null;
}): TeachingClosureProposal {
  const report = input.lessonReport || null;
  const covered = (report?.coveredKcs?.length ? report.coveredKcs : (input.coveredKcs || []))
    .map((name) => String(name || '').trim())
    .filter(Boolean)
    .slice(0, 4);
  const independentCount = Number(report?.independentCount) || 0;
  const requiredIndependent = Number(report?.requiredIndependent) || 0;

  const lines: string[] = [];
  if (covered.length > 0) lines.push(`本课覆盖：${covered.join('、')}`);
  if (independentCount > 0) {
    // 达标后独立证据常多于最低要求（如 2/1）：此时写分数会被读成「超额完成/没答满」，
    // 只在尚未达标（正常不会出卡，兜底路径可能出现）时才显示 x/y。
    const evidenceCount = requiredIndependent > 0 && independentCount < requiredIndependent
      ? `${independentCount}/${requiredIndependent}`
      : `${independentCount}`;
    lines.push(`其中 ${evidenceCount} 个核心点由你自己独立答对`);
  }
  if (input.exitTicket?.passed === true) lines.push('课末终检已通过');
  lines.push('确认后会结算本节；如果还想再练，可以继续。');

  return {
    kind: 'lesson-complete',
    title: '这一节可以结了',
    lines,
    acceptLabel: '完成并结算',
    declineLabel: '再练一会儿',
    revision: Math.max(0, Math.floor(Number(input.revision) || 0)),
  };
}
