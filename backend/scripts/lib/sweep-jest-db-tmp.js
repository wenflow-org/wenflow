/**
 * 隔离库临时目录的清扫规则（无副作用，jest-isolate-db.js 与 jest-sweep-db-tmp.js 共用）。
 *
 * 单独成模块的原因与 middleware/require-user.ts 同理：jest-isolate-db.js 在文件末尾会无条件执行
 * `applyDatabaseEnv()`（它是 setupFiles 的入口），而 globalTeardown 在主进程里 require 它就会顺手
 * 认领一个新目录、白拷两份库。把纯逻辑放在这里，teardown 只拿清扫函数。
 *
 * 判活的两条口径：
 *  ① PID 已不存在 → 目录是已退出进程留下的，删；
 *  ② PID 仍存在但目录很旧 → Windows 会很快复用 PID，`isAlive` 命中的多半是别的进程，
 *     目录实际属于早已退出的 jest worker，删。阈值取得很宽（12 小时），正常 jest 跑不了这么久。
 */
const fs = require('fs');
const path = require('path');

const DIR_PREFIX = 'wenflow-jest-';
/** PID 存活但目录超过这个时长，视为 PID 复用留下的陈货。 */
const STALE_DIR_TTL_MS = 12 * 60 * 60 * 1000;

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

/** 清掉已退出进程留下的临时目录。 */
function sweepStaleDirs(tmpBase, { now = Date.now(), ttlMs = STALE_DIR_TTL_MS } = {}) {
  let names = [];
  try {
    names = fs.readdirSync(tmpBase);
  } catch {
    return;
  }
  const matcher = new RegExp(`^${DIR_PREFIX}(\\d+)$`);
  for (const name of names) {
    const match = matcher.exec(name);
    if (!match) continue;
    const dir = path.join(tmpBase, name);
    const pid = Number(match[1]);
    if (isAlive(pid)) {
      let mtimeMs = now;
      try {
        mtimeMs = fs.statSync(dir).mtimeMs;
      } catch {
        continue; // 已不在：并发清扫删掉了
      }
      if (now - mtimeMs < ttlMs) continue;
    }
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* 仍被占用：留待下次 */
    }
  }
}

module.exports = { DIR_PREFIX, STALE_DIR_TTL_MS, isAlive, sweepStaleDirs };
