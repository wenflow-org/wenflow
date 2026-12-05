/**
 * jest 的 globalTeardown：整个 run 结束后清扫隔离库临时目录。
 *
 * 为什么需要它（2026-12-05）：jest-isolate-db.js 只在**首次认领**目录时清扫，而每个 worker 进程
 * 都会认领自己的目录，并且 worker 退出时没人删——于是每跑一次全量，%TEMP% 就攒下 maxWorkers 个
 * `wenflow-jest-<pid>` 目录（单轮实测 16 个 / 25MB）。改在 run 结束时扫一次最省事：此刻所有 worker
 * 都已退出，它们的 PID 不再存活，一次就能全清掉。
 *
 * 为什么只 require 纯逻辑：jest-isolate-db.js 末尾会无条件执行 applyDatabaseEnv()，主进程 require 它
 * 会顺手认领一个目录。见 scripts/lib/sweep-jest-db-tmp.js 的头部注释。
 */
const os = require('os');

const { sweepStaleDirs } = require('./lib/sweep-jest-db-tmp');

module.exports = function globalTeardown() {
  sweepStaleDirs(os.tmpdir());
};
