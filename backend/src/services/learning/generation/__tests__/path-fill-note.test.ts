/**
 * 学时类说明的拼接与交付对账单测。
 *
 * 学时降维（2026-12-05）后保留两件事：【时间预算提示】的拼接（只提示、不裁剪）与交付对账
 * （budgetConservation.delivery）。【课时说明】与【课时容量提示】两段文案随守恒机制退役。
 * 末尾的源码守卫锁住「写库链路里不再有任何学时改写」。
 */
import { readFileSync } from 'fs';
import {
  appendDescriptionNote,
  PATH_FILL_NOTE_MARKER,
  reconcileDeliveryConservation,
} from '../path-fill-note';

describe('appendDescriptionNote', () => {
  it('无说明时不产生描述（调用方不写库）', () => {
    expect(appendDescriptionNote('原描述', null)).toBeNull();
    expect(appendDescriptionNote('原描述', '   ')).toBeNull();
  });

  it('空描述时说明自包含；已有描述时以空行追加、原描述保留在前', () => {
    expect(appendDescriptionNote('', '说明')).toBe('说明');
    expect(appendDescriptionNote(null, '说明')).toBe('说明');
    expect(appendDescriptionNote('原描述', '说明')).toBe('原描述\n\n说明');
  });

  it('多次追加按先后顺序叠加，原描述保留', () => {
    const first = '【时间预算提示】排不完';
    const second = '【其它说明】';
    const once = appendDescriptionNote('原描述', first) as string;
    const twice = appendDescriptionNote(once, second) as string;
    expect(twice.indexOf(first)).toBeLessThan(twice.indexOf(second));
    expect(twice).toContain('原描述');
  });

  it('历史标记字面量保留给审计侧识别存量路径（该说明已退役）', () => {
    expect(PATH_FILL_NOTE_MARKER).toBe('【课时说明】');
  });
});

interface ReconciledConservation {
  target?: number;
  after?: number;
  capacitySum?: number;
  delivery: {
    hours: number;
    vsPlanned: number | null;
    declaration: string;
    declared: boolean;
    recordedAt: string;
  };
}

describe('reconcileDeliveryConservation', () => {
  it('保留 target/after/capacitySum，追加 delivery 对账块（记录声明层级）', () => {
    const now = new Date('2026-10-18T09:00:00.000Z');
    const merged = reconcileDeliveryConservation({
      conservation: { target: 240, after: 127.5, capacitySum: 150 },
      deliveredHours: 62.1,
      declaration: 'none',
      now,
    }) as unknown as ReconciledConservation;
    expect(merged.target).toBe(240);
    expect(merged.after).toBe(127.5);
    expect(merged.capacitySum).toBe(150);
    expect(merged.delivery).toEqual({
      hours: 62.1,
      vsPlanned: 0.487,
      declaration: 'none',
      declared: false,
      recordedAt: '2026-10-18T09:00:00.000Z',
    });
  });

  it('存量的 path / stage 档仍如实记录（审计侧据此区分已声明/静默）', () => {
    const merged = reconcileDeliveryConservation({
      conservation: { target: 100, after: 100 },
      deliveredHours: 80,
      declaration: 'stage',
      now: new Date('2026-10-18T00:00:00.000Z'),
    }) as unknown as ReconciledConservation;
    expect(merged.delivery.declaration).toBe('stage');
    expect(merged.delivery.declared).toBe(true);
  });

  it('after 缺失时 vsPlanned 为 null（不当成 0 或 1）', () => {
    const merged = reconcileDeliveryConservation({
      conservation: { target: 100 },
      deliveredHours: 30,
      declaration: 'none',
      now: new Date('2026-10-18T00:00:00.000Z'),
    }) as unknown as ReconciledConservation;
    expect(merged.delivery.vsPlanned).toBeNull();
    expect(merged.delivery.declared).toBe(false);
  });

  it('无对账对象时不乱造结构（返回 null）', () => {
    expect(reconcileDeliveryConservation({ conservation: null, deliveredHours: 10, declaration: 'none' })).toBeNull();
    expect(reconcileDeliveryConservation({ conservation: [], deliveredHours: 10, declaration: 'none' })).toBeNull();
    expect(reconcileDeliveryConservation({ conservation: 'x', deliveredHours: 10, declaration: 'none' })).toBeNull();
  });
});

describe('学时写库链路（源码守卫）：只提示、不改写', () => {
  const persist = readFileSync('src/services/learning/generation/stage-enrichment.persist.ts', 'utf8');
  const designWorker = readFileSync('src/services/learning/generation/stage-enrichment.design-worker.ts', 'utf8');
  const core = readFileSync('src/services/learning/generation/path-generation.core.ts', 'utf8');
  const helpers = readFileSync('src/services/learning/learning.helpers.ts', 'utf8');
  const writeChain = persist + '\n' + designWorker + '\n' + core;

  it('超出显式可用时间的提示只拼接进 description，幂等，不参与任何裁剪', () => {
    expect(persist).toContain('【时间预算提示】');
    expect(persist).toContain('appendDescriptionNote(existingDescription, overloadDeclaration)');
    expect(persist).toContain('descriptionWithNotes');
  });

  it('写库链路里没有学时改写：终局夹、核心夹、阶段分钟预算夹均已退役', () => {
    for (const gone of ['finalTargetHours', 'clampMilestonesWithLog', 'clampStageMinutesToBudget', 'path-budget-final-clamp']) {
      expect(writeChain).not.toContain(gone);
    }
    // 退役的两段学习者文案不再由写库链路产出
    expect(writeChain).not.toContain('buildPathFillNote(');
    expect(writeChain).not.toContain('buildCapacityDeficitNote(');
  });

  it('对账结果写回 aiPromptTemplate.budgetConservation（审计可读），且只在全路径生成时写', () => {
    expect(persist).toContain('reconcileDeliveryConservation({');
    expect(persist).toContain('const reconciledConservation = fullPathRun');
    expect(persist).toContain("declaration: 'none'");
    expect(persist).toContain('budgetConservation: reconciledConservation');
  });

  it('展示学时 = 任务分钟如实累加（一位小数），不向上取整', () => {
    expect(helpers).toContain('Math.max(0.1, Math.round((totalMinutes / 60) * 10) / 10)');
    expect(helpers).not.toContain('Math.ceil(totalMinutes / 60)');
  });
});
