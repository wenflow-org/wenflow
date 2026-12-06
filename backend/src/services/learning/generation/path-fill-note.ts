/**
 * 学时类说明的拼接与交付对账。
 *
 * 学时降维（2026-12-05）后，学时是展示用粗估（= 任务分钟之和），不再有「计划 → 实际」的
 * 守恒口径。随之退役的两段学习者文案：
 *  - 【课时说明】：实际交付低于守恒计划 70% 时声明「缩水」——拿模型的粗估标签当计划；
 *  - 【课时容量提示】：按已不再执行的结构容量判「装不下」。
 * 两者都是把内部算术印进路径描述，与「一律不承诺总学时」的契约相悖。
 *
 * 保留的两件事：
 *  - `appendDescriptionNote`：把【时间预算提示】拼到描述后面——学习者给出了显式的结构化时间、
 *    路径超出时如实提示（只提示，不裁剪），由 stage-enrichment.persist 调用；
 *  - `reconcileDeliveryConservation`：把实际拆出的任务分钟记进
 *    `aiPromptTemplate.budgetConservation.delivery`，供审计脚本对账「模型粗估 vs 实际」。
 */

/**
 * 存量路径描述里的历史标记：【课时说明】已退役（见文件头），审计侧（delivery-ratio）仍据此
 * 识别旧行的「已声明缩水」，所以字面量保留在这里单一来源。
 */
export const PATH_FILL_NOTE_MARKER = '【课时说明】';

/** 把一段说明追加到既有描述后面；描述或说明为空时返回 `null`（调用方不写库） */
export function appendDescriptionNote(
  existingDescription: string | null | undefined,
  note: string | null | undefined,
): string | null {
  const text = typeof note === 'string' ? note.trim() : '';
  if (!text) return null;
  const existing = typeof existingDescription === 'string' ? existingDescription : '';
  return existing ? `${existing}\n\n${text}` : text;
}

export interface DeliveryReconciliationInput {
  /** `budgetConservation`（未知结构安全读取）；非对象时返回 null */
  conservation: unknown;
  deliveredHours: number;
  /**
   * 声明的层级：path/stage 为存量路径的历史标记（两段课时说明已退役，新生成恒为 none）；
   * 审计据 `delivery.declaration` 把存量真缺口分成已声明/静默。
   */
  declaration: DeliveryDeclaration;
  /** 供测试注入；默认取当前时间 */
  now?: Date;
}

export type DeliveryDeclaration = 'path' | 'stage' | 'none';

/**
 * 把实际交付追加进学时对账对象（保留 target/after/capacitySum 等原始字段）。
 * 返回可直接写回 `aiPromptTemplate.budgetConservation` 的对象；不可读时返回 `null`。
 */
export function reconcileDeliveryConservation(
  input: DeliveryReconciliationInput,
): Record<string, unknown> | null {
  const source = input.conservation;
  if (!source || typeof source !== 'object' || Array.isArray(source)) return null;
  const conservation = source as Record<string, unknown>;
  const delivered = Number(input.deliveredHours);
  if (!Number.isFinite(delivered) || delivered < 0) return null;
  const planned = Number(conservation.after);
  const round3 = (value: number): number => Number(value.toFixed(3));
  const declaration: DeliveryDeclaration = input.declaration === 'path' || input.declaration === 'stage'
    ? input.declaration
    : 'none';
  return {
    ...conservation,
    delivery: {
      hours: round3(delivered),
      vsPlanned: Number.isFinite(planned) && planned > 0 ? round3(delivered / planned) : null,
      declaration,
      declared: declaration !== 'none',
      recordedAt: (input.now ?? new Date()).toISOString(),
    },
  };
}
