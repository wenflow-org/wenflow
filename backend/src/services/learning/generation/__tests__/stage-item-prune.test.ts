/**
 * 重试不留脏行：pruneSupersededStageItems 契约锁定。
 * 背景见函数注释——重复 stage item 行曾致 74 个「路径×阶段」组合出现互相矛盾的状态。
 */
import { pruneSupersededStageItems } from '../stage-enrichment';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

function fakeClient(count: number | null = 3) {
  const deleteMany = jest.fn(async (_args: unknown) => (count === null ? {} : { count }));
  return { client: { path_generation_stage_items: { deleteMany } }, deleteMany };
}

describe('pruneSupersededStageItems', () => {
  it('replace 模式：按 路径 + 非本轮 run 清理，并回传删除行数', async () => {
    const { client, deleteMany } = fakeClient(7);
    const removed = await pruneSupersededStageItems(client, 'lp_1', 'run_new');
    expect(removed).toBe(7);
    expect(deleteMany).toHaveBeenCalledTimes(1);
    expect(deleteMany).toHaveBeenCalledWith({
      where: { run: { learningPathId: 'lp_1' }, runId: { not: 'run_new' } },
    });
  });

  it('append 模式：一行都不动（既有行是追加记录，不是被取代的尝试）', async () => {
    const { client, deleteMany } = fakeClient();
    const removed = await pruneSupersededStageItems(client, 'lp_1', 'run_new', { appendOnly: true });
    expect(removed).toBe(0);
    expect(deleteMany).not.toHaveBeenCalled();
  });

  it('count 缺失时回传 0（不因适配器形状差异抛错）', async () => {
    const { client } = fakeClient(null);
    await expect(pruneSupersededStageItems(client, 'lp_1', 'run_new')).resolves.toBe(0);
  });

  it('清理条件必须排除本轮 run（否则会删掉正在写的行）', async () => {
    const { client, deleteMany } = fakeClient(0);
    await pruneSupersededStageItems(client, 'lp_2', 'run_keep');
    type PruneArgs = { where: { run: { learningPathId: string }; runId: { not: string } } };
    const args = deleteMany.mock.calls[0][0] as PruneArgs;
    expect(args.where.runId.not).toBe('run_keep');
    expect(args.where.run.learningPathId).toBe('lp_2');
  });

  it('同一 run 重试时 stage item 必须按 (runId, stageNumber) upsert，不再 create 撞唯一键 P2002', () => {
    // 2026-12-19 真实虚拟学习者运行：backend 重启后同 runId 重试，已有 processing 行 →
    // create 抛 P2002，stage-enrichment 三次重试全失败、PATH_ENRICHMENT_FAILED；
    // 改为 upsert 复用同一行并重置 processing 才能续跑（vlab 真实故障回归）。
    const src = readFileSync(resolve(__dirname, '../stage-enrichment.design-worker.ts'), 'utf8');
    expect(src).toContain('where: { runId_stageNumber: { runId, stageNumber: milestone.stageNumber } }');
    expect(src).toContain('prisma.path_generation_stage_items.upsert({');
    expect(src).not.toContain('prisma.path_generation_stage_items.create({');
    // retry 时清掉上一次失败/中断状态，成功路径仍用 stageItem.id 更新为 succeeded
    expect(src).toMatch(/update: \{[\s\S]*?status: 'processing',[\s\S]*?finishedAt: null,[\s\S]*?errorCode: null,/);
    expect(src).toContain('const stageItemId = stageItem.id;');
  });
});
