# E1 执行报告：多主题配对 A/B（未执行，0 入组）

> 对应预注册：`PREREG-AB-E1-20261220.md`（`e1-ab-multicase-v1-20261220`）。
> 结论：**未执行（not executed）**。没有任何入组，没有产出任何效果数字；不伪造。

## 1. 执行现状
| 项 | 预注册要求 | 现实 | 状态 |
|---|---|---|---|
| 主题数 | 3–5（verified truthCard） | 0 个 verified truthCard 入组 | 未达 |
| 配对数 | ≥20 对（40 名真实学习者） | 0 对；无随机分组通道 | 未达 |
| 人工金标 | ≥20 条 | 0 条（C1/C2 在并行任务中，尚未完成/验收） | 未达 |
| 独立 judge | ≥2 独立 judge（或 1 人 + 1 模型），盲评 | 未组建；同族 judge 不算 | 未达 |
| 7 天回收 | 7–10 天延迟 far transfer | 当前 dev.db 最早样本 2026-12-17，尚无 7 天回收 | 时间未到 |
| 随机化 | 服务端按 learner 分组并落日志 | 产品无随机分组实现；`evidenceMode` 仅白名单 1 条演示路径 | 未达 |

## 2. 为什么「跑一点」也不行
- 现有 `course-reform-comparison.json` 是 **非随机 N=3 工程对比**（旧基线 task-1-0 / 重测 task-1-1 / task-2-0；教材/阶段/KC 不同，学员回答为脚本模拟）。把它当 A/B 会违反 `REFORM-COMPARISON` 自己的声明与 PLAN §6「A/B：P4 才做」。
- 虚拟学习者/脚本学员不是人类校准或效果证据；即使跑 20 对虚拟学习者也不能算 E1。
- 没有 verified truthCard / 人工金标时做弱可控 A/B，会落入 TODO「明确不做：无人工金标时继续扩大弱可控 A/B 或同族 judge 偏好实验——先补金标/独立 judge」。
- 因此本轮「尽可能可行」的交付 = **预注册 + 可执行的分析/分组工具 + 现状审计 + 阻塞清单**，不是出假效果。

## 3. 数据侧证据（dev.db，生成时间 2026-12-21 07:40 CST 复采；会话数随后台并发活动略有增加）
| 事实 | 数字 | 来源 |
|---|---|---|
| `teaching_sessions` 总数 | 62（生成看板时） | `data/dashboard.md` C 区 |
| 带 evidenceMode=v2 的会话 | 6 节 / 1 名 learner（全部是受控演示账号 `u_acwr_acute_demo_20261219`），均在 `teachingState.sessionArtifacts.lessonReport.evidenceMode` | DB 查询 + `data/dashboard.md` |
| `transfer:evidence` 行 | 16 行，**全部**来自同一演示账号 | DB 查询 |
| 其中显式字段合格（independent=true, correct=true, active, verified） | 6 行（3 行 02:52 + 3 行 05:17/05:19），合并为 1 个 7 天候选（due 2026-12-27） | `data/e2-with-demo/e2-queue.json` |
| 真实（非演示）learner 的 transfer:evidence | 0 行 | 同 DB 查询 |
| 真实（非演示）learner 的 evidenceMode=v2 会话 | 0 节 | 同 DB 查询 |
| 24–72h retention-probe | 23 条：pending 8 / expired 15 / answered 0 | DB 查询 |

结论：当前 **没有任何人类 v2 课堂样本**，更无 7 天延迟迁移样本；E1 无法开始入组。

## 4. 已就绪的执行组件（本轮落地）
- `../ab-analysis.ts`：
  - `validateAbDesign`：校验 3–5 主题、≥20 对、每主题有对、无重复学习者；
  - `assignPairedArms`：配对内确定性随机（salt-sha256，与输入顺序无关）；
  - `pairedBinarySummary`：配对二分类风险差、Wilson CI、精确 McNemar（n<20 或 discordant=0 不报 p）；
  - `judgeAgreement`：独立 judge/金标一致率 + Cohen κ（n<20 不称已校准）。
- `../__tests__/e1-e2-e3.test.ts`：设计校验反例、分配确定性/平衡、已知 McNemar 值（b=10,c=2 → p=158/4096）、κ=0.8 等 9 条用例。
- 预注册：`PREREG-AB-E1-20261220.md`（含主结局、盲法、金标、停止规则、执行前检查清单）。

## 5. 解除阻塞需要什么
1. **C1**：至少 3 个主题拿到人工 verified truthCard（reviewedBy/reviewedAt/authorityRefs）——可先做 1 个主题做 pilot，但 pilot 不计入 20 对主分析；
2. **C2**：≥20 条人工金标 + 双 judge 校准报告；judge 盲评 rubric 冻结；
3. **产品**：服务端随机分组 + 臂日志 + 7 天回收任务发放（建议复用 E2 队列思路；需另行设计/评审）；
4. **C9**：确认 met 仍为 advisory；任何情况下不恢复硬闸；
5. **时间**：最早入组后 7–10 天才有主结局；本轮夜间不可能产出效果结论。

## 6. 风险 / 后续
- 风险：如果后续为了出结果拿虚拟学习者/N=3 对比或同族 judge 凑数 → 明确不允许；本预注册可作拒绝依据。
- 后续：C1/C2 落地后，优先做 1 个主题 4–6 对 pilot 检查流程（仍不进主分析）；流程稳定后再 20 对正式分析。
