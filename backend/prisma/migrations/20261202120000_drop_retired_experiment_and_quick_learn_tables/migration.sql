-- Drop retired quick-learn and batch-experiment tables (zero production references)
DROP TABLE IF EXISTS "virtual_quick_learn_runs";
DROP TABLE IF EXISTS "batch_experiment_runs";
DROP TABLE IF EXISTS "batch_experiments";
