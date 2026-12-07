# 字段方向评测夹具

一个夹具 = 一个 skill 的一次真实业务场景。评测脚本 `src/scripts/eval-field-direction.ts`
用它跑真实模型，验证「给这段上下文 + 该 skill 的 core 编译产物，字段能否稳定产出、方向是否对」。

## 为什么是行为评测

提示词里写了「必须输出 X」，不等于模型每次都输出 X。字段验收不看提示词文本长什么样，
看模型拿到上下文后的实际产出：**每次都有该字段、内容方向符合字段描述 = 通过**。

## 文件格式

```json
{
  "skillId": "teaching-turn",
  "note": "这个场景测什么（一句话）",
  "runs": 2,
  "payload": { "……": "贴近真实业务的上下文；键名对齐 core「使用通道 / 输入契约」的载荷形状" },
  "expect": {
    "reply": {
      "direction": "该字段内容应往哪个方向写（给判官的语义要求，不是关键词）",
      "forbid": ["出现即判失败的字样（只用于明确禁止项，如泄题、报总账）"]
    },
    "visualIntent": {
      "allowAbsent": true,
      "direction": "本轮按规则不应出现该字段"
    }
  }
}
```

字段名规则：

- 顶层字段直接用名字，如 `reply`、`shouldEnd`；
- 嵌套子字段用点路径，如 `confirmedProposal.scope_size`、`learnerState.readyToProceed`；
- 夹具里的字段必须能在 `prompts/core/<skillId>.yaml` 的字段表里找到，`--dry` 会先校验。

## 跑法

```bash
# 只校验夹具与 core 字段对齐（不调模型）
npx ts-node --transpile-only src/scripts/eval-field-direction.ts --skill=teaching-turn --dry

# 实跑（默认 runs=2、判官开启）
npx ts-node --transpile-only src/scripts/eval-field-direction.ts --skill=teaching-turn --runs=2

# 单轮超时保护（默认 360s）：provider 卡住时该轮直接判失败，继续下一轮
npx ts-node --transpile-only src/scripts/eval-field-direction.ts --skill=teaching-turn --timeout-ms=120000

# 有字段不稳定时退出码 1
npx ts-node --transpile-only src/scripts/eval-field-direction.ts --skill=goal-conversation --strict

# 清理评测写入的遥测（按 traceId 精确删除，不碰业务行）
npx ts-node --transpile-only src/scripts/eval-field-direction.ts --clean
```

判据：同一个字段在**每一次 run** 都通过（结构核对 + 判官语义判定）才算 `STABLE`。
只在部分 run 通过 → `UNSTABLE`，说明提示词或上下文还不足以让模型稳定走对方向，应改提示词，
而不是加门禁拦截输出。

默认温度与 maxTokens 取自 core 的 `params`（与线上同一预算）；夹具里写 `temperature` / `maxTokens`
才覆盖。评测调用统一带 `traceId=eval-field-direction` 落遥测，`--clean` 按该标记整批删除；
不清理会污染 `payload-prefix` 稳定性门禁（它读最近 30 条真实调用的键序）。
