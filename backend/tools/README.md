# backend/tools

一次性运维与低频排查脚本目录（当前仅保留 `ops/`）。它们**不参与构建、不随服务启动**，也不在 `tsconfig.build.json` 的编译范围内；需要时用 `ts-node` 直接运行。

- `ops/`：低频运维动作（如 KC 标注维护、记忆维护、清理临时虚拟学习者等）。

运行方式（在 `backend/` 下）：

```bash
npx ts-node --transpile-only tools/ops/kc-maintenance.ts --help
```

类型检查（不产出）：`npm --prefix backend run typecheck:tools`（等价于 `tsc -p tools/tsconfig.json`，经 `audit:tools` → `check:runtime-guards` → `check:quality` 阻断执行）。
目录内的 `__tests__/` 会被 jest 收集（`jest.config.js` 的 roots 含 `<rootDir>/tools`）——脚本移出 `src/` 时测试必须一起移，否则会静默不再执行。

约定：

1. 新的一次性脚本放这里，不要再加进 `src/scripts/`；`src/` 只保留随服务运行或 CI 门禁使用的脚本。
2. 脚本可以 import `src/` 下的服务，但 `src/` 不得反向 import `tools/`。
3. 默认只读；需要写库的脚本必须显式 `--apply` 或等价开关，并写审计。
