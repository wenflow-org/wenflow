/**
 * 回合后段阶段提示（2026-12-24）：把后端粗粒度 progress.stage 翻译成一句状态文案；
 * 未知/非回合后段 stage 返回 null（补充材料进度仍由既有文案处理）。纯函数，不改业务状态。
 */
export type TeachingTurnStageHint = 'guarding' | 'peer' | 'board';

export function teachingTurnStageHintOf(stage: unknown): string | null {
  switch (String(stage || '')) {
    case 'guarding': return '正在梳理并校验老师这句回复…';
    case 'peer': return '同学正在想怎么接这句话…';
    case 'board': return '正在把本节重点画到板书上…';
    default: return null;
  }
}