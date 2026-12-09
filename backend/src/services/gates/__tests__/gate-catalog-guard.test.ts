import {
  collectGateCatalogGaps,
  formatGateCatalogReport,
  type GateEmitter,
} from '../gate-catalog-guard';
import type { GateCatalogEntry } from '../gate-catalog';

const catalog = (entries: Array<Partial<GateCatalogEntry> & { id: string }>) =>
  entries.map((e) => ({
    id: e.id,
    stage: e.stage ?? 'teaching',
    kind: e.kind ?? 'decision-gate',
    label: e.label ?? e.id,
    description: e.description ?? '',
  })) as GateCatalogEntry[];

const emitters = (...ids: string[]): GateEmitter[] =>
  ids.map((gateId) => ({ gateId, file: `src/${gateId}.ts` }));

describe('collectGateCatalogGaps', () => {
  it('目录与发射点完全对上时不报缺口', () => {
    const report = collectGateCatalogGaps(
      catalog([{ id: 'a' }, { id: 'b' }]),
      emitters('a', 'b'),
    );
    expect(report.violations).toEqual([]);
    expect(report.catalogSize).toBe(2);
    expect(report.emittedSize).toBe(2);
  });

  it('decision-gate 没有发射点即违规（原 id 不一致导致的虚假 idle）', () => {
    const report = collectGateCatalogGaps(catalog([{ id: 'ghost' }]), emitters());
    expect(report.violations).toHaveLength(1);
    expect(report.violations[0]).toMatchObject({
      kind: 'decision-gate-without-emitter',
      gateId: 'ghost',
    });
  });

  it('code-gate 允许没有发射点（确定性路径可以不记遥测）', () => {
    const report = collectGateCatalogGaps(
      catalog([{ id: 'code-only', kind: 'code-gate' }]),
      emitters(),
    );
    expect(report.violations).toEqual([]);
  });

  it('发射点在目录里没有即违规（健康面看不见这个门）', () => {
    const report = collectGateCatalogGaps(
      catalog([{ id: 'a' }]),
      emitters('a', 'unregistered'),
    );
    expect(report.violations).toHaveLength(1);
    expect(report.violations[0]).toMatchObject({
      kind: 'emitted-not-in-catalog',
      gateId: 'unregistered',
    });
    expect(report.violations[0].files).toEqual(['src/unregistered.ts']);
  });

  it('同一 gate 的多个发射点合并成一处缺口的文件列表', () => {
    const report = collectGateCatalogGaps(catalog([]), [
      { gateId: 'x', file: 'src/a.ts' },
      { gateId: 'x', file: 'src/b.ts' },
    ]);
    expect(report.violations).toHaveLength(1);
    expect(report.violations[0].files).toEqual(['src/a.ts', 'src/b.ts']);
    expect(report.emittedSize).toBe(1);
  });

  it('目录 id 重复单独报一类（统计会互相覆盖）', () => {
    const report = collectGateCatalogGaps(catalog([{ id: 'dup' }, { id: 'dup' }]), emitters('dup'));
    expect(report.violations).toHaveLength(1);
    expect(report.violations[0].kind).toBe('catalog-id-duplicate');
  });

  it('按 kind 汇总计数', () => {
    const report = collectGateCatalogGaps(
      catalog([{ id: 'ghost' }, { id: 'dup' }, { id: 'dup' }]),
      emitters('extra'),
    );
    expect(report.byKind).toEqual({
      'catalog-id-duplicate': 1,
      // ghost 与 dup 都确实没有发射点；dup 重名但只按 id 计一次
      'decision-gate-without-emitter': 2,
      'emitted-not-in-catalog': 1,
    });
  });
});

describe('formatGateCatalogReport', () => {
  it('无缺口时只给一行摘要', () => {
    const text = formatGateCatalogReport(collectGateCatalogGaps(catalog([{ id: 'a' }]), emitters('a')));
    expect(text.split('\n')).toHaveLength(1);
    expect(text).toContain('目录 1 条');
  });

  it('缺口里带上定位文件，便于修', () => {
    const text = formatGateCatalogReport(
      collectGateCatalogGaps(catalog([]), emitters('orphan')),
    );
    expect(text).toContain('发射点未登记');
    expect(text).toContain('src/orphan.ts');
  });
});
