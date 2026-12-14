# 字段方向评测夹具

一个夹具 = 一个 skill 的一次真实业务场景。评测脚本 `tools/experiments/eval-field-direction.ts`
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
npx ts-node --transpile-only tools/experiments/eval-field-direction.ts --skill=teaching-turn --dry

# 实跑（默认 runs=2、判官开启）
npx ts-node --transpile-only tools/experiments/eval-field-direction.ts --skill=teaching-turn --runs=2

# 单轮超时保护（默认 360s）：provider 卡住时该轮直接判失败，继续下一轮
npx ts-node --transpile-only tools/experiments/eval-field-direction.ts --skill=teaching-turn --timeout-ms=120000

# 有字段不稳定时退出码 1
npx ts-node --transpile-only tools/experiments/eval-field-direction.ts --skill=goal-conversation --strict

# 清理评测写入的遥测（按 traceId 精确删除，不碰业务行）
npx ts-node --transpile-only tools/experiments/eval-field-direction.ts --clean
```

判据：同一个字段在**每一次 run** 都通过（结构核对 + 判官语义判定）才算 `STABLE`。
只在部分 run 通过 → `UNSTABLE`，说明提示词或上下文还不足以让模型稳定走对方向，应改提示词，
而不是加门禁拦截输出。

默认温度与 maxTokens 取自 core 的 `params`（与线上同一预算）；夹具里写 `temperature` / `maxTokens`
才覆盖。评测调用统一带 `traceId=eval-field-direction` 落遥测，`--clean` 按该标记整批删除；
不清理会污染 `payload-prefix` 稳定性门禁（它读最近 30 条真实调用的键序）。

## 历史翻车 case（2026-12-07 迁移）

原先 `src/skills/__tests__/prompt-realism-guards.test.ts` 用 `toContain('某句话')`
检查提示词正文。这种断言只证明「这句话还写在源码里」，不证明模型行为正确，也会在提示词
瘦身时把旧债当真理锁死。该测试已删除；其中真正值钱的历史事故改为下面的行为夹具：

| 夹具 | 历史事故 |
|---|---|
| `goal-conversation.exit-signal.json` | 用户说「先去忙」后仍被追问/复述，模拟学习者被拖出多轮告别 |
| `goal-conversation.not-judgeable.json` | 游泳/物理动作目标先给方案，确认时又被硬拒 |
| `goal-conversation.topic-only.json` | 只给「我想学股票」就出方案或泛泛列书目，没有先补基线证据 |
| `goal-conversation.work-background.json` | 把「后端开发想搞懂大模型幻觉」改写成做一个产品方案 |
| `goal-conversation.offline-deliverable.json` | 把每天打卡/拍照发群/线下买材料当成 `first_deliverable` |

跑法（发版前或大改提示词后，按需挑几条）：

```bash
npx ts-node --transpile-only tools/experiments/eval-field-direction.ts \
  --skill=goal-conversation \
  --fixture=eval-fixtures/field-direction/goal-conversation.exit-signal.json \
  --runs=3 --strict
```

**清理口径**：静态测试只查编译器与接线（YAML/字段/枚举/条件表达式引用/编排注入），
不再查自然语言文案；行为正确性由确定性代码单测与这里的真实模型评测负责。
