# Admin 运营台术语规范

> 类型：活规范（管理端术语、禁用叫法与术语守卫规则）｜索引见 [doc/README.md](../README.md)。
> 摘要：管理端运营文案与术语的唯一规范：目标原则、权威术语表、禁用叫法清单与自动化治理规则。

> 本文是 WenFlow 管理端运营文案与术语的单源规范。`frontend/src/views/admin/terms.ts`、`statusText.ts` 与自动化守卫 `backend/src/services/__tests__/terminology-guard.test.ts` 均以本文为准。索引见 [doc/README.md](../README.md)。

## 1. 目标原则

管理端面向非研发的运营人员，界面文案须清晰可读：

- 界面主文案一律使用中文；工程枚举与字段名仅放入括号、`title` 提示或等宽小字中。
- 同一概念在全站保持唯一叫法，不混用中英文或同义词。
- 错误与校验提示采用「现象 → 影响 → 动作」三段式，错误码放入 `title` 或折叠区。
- 枚举值不得直接展示给用户，统一经 `statusText.ts` 映射为中文。

## 2. 权威术语表

| 术语族 | 权威叫法 | 使用说明 |
|---|---|---|
| 不一致族 | 不一致 / 文件与线上不一致 / 哈希不一致（W4：core.yaml 与 DB ACTIVE） / 运行时不一致 | 各含义对应不同维度，不得合并为同一文案 |
| 同步族 | 同步（到 DB） / 同步完成 / 保存到编排文件 / 发布 / 一致性核查 | 文件→数据库生效动作统一使用「同步」 |
| 状态族 | 缺项 / 孤儿 / 字段已同步 | 禁止使用「缺声明」「未路由」「fields-synced」 |
| 健康族 | 健康中心（独立单页） / 健康区（内嵌区） / 今日成功率 | 按页面与指标职责区分命名；健康中心 2026-12-18 起无页签，技能完整对账与完成度归 Skill 目录 |
| 版本族 | `ACTIVE` = 当前生效；`SUPERSEDED` = 已被替代 | 版本域统一使用 `versionStatusText()`，不复用通用状态表 |
| 可见性 | 对外可见性（`render`）：可见 / 隐藏 | 原始枚举值保留在 `title` |
| 成长值族 | 成长值（原「XP / 经验值」） | 管理端面向运营的积分/奖励统一称「成长值」（2026-12-16 起：OpsAchievements 表头/排序/发放、Users 列头与悬停、导出）；底层字段 `xp` / `xpReward` 与代码标识不改；C 端仍禁 XP |

## 3. 禁用叫法清单

以下工程黑话或内部缩写禁止出现在 `frontend/src/views/admin/` 的页面源码中：

```
强制同步 DB、版本不一致、fields-synced ✓、dry-run：、managedByCode=false、
deriveContract(、F3 铁律、check-core-fields-sync、base=file:、
node_config_changes / orchestration-prune、落库对账、合同维度、健康分 = 今日、P4：declared
```

## 4. 自动化治理规则

以下规则由 `backend/src/services/__tests__/terminology-guard.test.ts` 自动守卫：

1. **文案单源**：不一致族与同步族关键页面必须从 `terms.ts` 引入常量，各义常量值互不相同，禁止硬编码重复文案。
2. **禁用叫法扫描**：全量扫描 `frontend/src/views/admin/` 下全部 `.vue` 文件及 `terms.ts`，命中第 3 节任一子串即失败。
3. **禁止枚举直出**：模板文本中不得直出 `degraded`、`visible`、`hidden`、`draft`、`archived`、`published`、`pending`、`offline` 等英文枚举值，必须经 `statusText.ts` 本地化。
4. **表头可读性**：`<th>` 表头文案不得为 camelCase 字段名（仅放行 `IP`、`XP`、`ID`、`ACTIVE`）。
5. **文档引用有效**：源码中引用的 `doc/*.md` 路径必须真实存在。
6. **状态词单源**：`running` 状态的展示词统一为「进行中」（单源定义于 `statusText.ts`），禁止页面私有字典、格式化函数或计数模板将其译为「运行中」。自由文本中的「运行中的 Prompt」、动词进行态「运行中…」以及代码注释不受此限。

---

## 相关文档

- [ADMIN_OPERATIONS_MANUAL.md](./ADMIN_OPERATIONS_MANUAL.md)：管理后台路由架构、页面职责、运营 SOP、高风险操作与初始管理员配置
- [ADMIN_VISUAL_LAYER_SPEC.md](./ADMIN_VISUAL_LAYER_SPEC.md)：管理端视觉语言、令牌、共享原语与表格契约
- [设计文档索引](../README.md)：全量文档导航与格式约定
