-- 僵尸字段清理（2026-12-05）：删除 subtasks.icapLevel（ICAP 参与度标签）及其索引。
--
-- 该列自建表（20260717000000_main_baseline）起只有写入方、没有读取方：
--   - 写入：path-task-design 逐任务自贴 active|constructive，生成（stage-enrichment.persist）与
--     重排（path-replan.redesign / 回退快照）原样落库；
--   - 读取：课堂、复习、画像、评审、前端都不读它；索引 subtasks_icapLevel_idx 也从未参与任何查询。
-- 2026-11-22 把四档收成两档后信息量进一步归零（passive 永不产出）。
-- 保留它只会让模型每节课多产出一个无人消费的字段，并让「参与度被管住了」的错觉延续。
--
-- SQLite：DROP COLUMN 要求没有索引/约束依赖该列，先删索引再删列（SQLite 3.35+）。
DROP INDEX IF EXISTS "subtasks_icapLevel_idx";
ALTER TABLE "subtasks" DROP COLUMN "icapLevel";
