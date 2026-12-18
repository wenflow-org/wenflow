# B/C 共享设计语法契约

> 类型：活规范（B/C 共享的圆角、控件原语、卡片层级与 C 端文案红线）｜索引见 [doc/README.md](../README.md)。
> 摘要：C 端与管理端共用的设计硬标准：圆角阶梯、按钮/输入/分段器/页签/勾选框归位、平面卡片与 C 端去游戏化文案。

本规范是 2026-12-16 设计评审确认的首批硬标准，面向 C 端与管理端（B/C）的所有页面。B 端既有细节见 [ADMIN_VISUAL_LAYER_SPEC.md](../admin/ADMIN_VISUAL_LAYER_SPEC.md)；令牌唯一真源为 `frontend/src/styles/tokens.css`（规范名为 `--wf-*`，`--mk-*` 只是历史别名）。改任何页面前先对齐本页。

## 1. 令牌与圆角阶梯

圆角只允许 4 / 6 / 8 / 12 / 16 / 999 / 50%（圆形），全站统一直接引用 `--wf-radius-*`。2026-12-16 半径族旧令牌已全量退场：`--mk-radius-*` 7 个别名定义删除，180 个文件 / 1066 处引用改为直连（原 `--mk-radius-modal` → `--wf-radius-overlay`）；其余 `--mk-*` 族仍按页面渐进迁移，不新造新别名。

| 用途 | Token | 值 | 说明 |
|---|---|---|---|
| 状态标签 / 徽章 / 计数 / 复选框方框 | `--wf-radius-xs` | 4px | `.uc-badge` 不再用胶囊 |
| 行内小芯片 | `--wf-radius-sm` | 6px | 轻量标签、筛选 chip |
| 按钮 / 输入框 / 下拉框 / 分段器项 | `--wf-radius-md` | 8px | `.uc-btn`、`.uc-field__input`、登录输入、主 CTA 等 |
| 次级面板 / 分段器外轨 | `--wf-radius-lg` | 12px | 紧凑分段器的外轨、次级面板 |
| 卡片 / 弹窗 / 抽屉 | `--wf-radius-xl` | 16px | 平面 1px 边框，卡片 0 阴影 |
| 真胶囊 / 圆形 | `--wf-radius-pill` | 999px | 仅限头像、开关轨道、进度条、≤28px 高轻量筛选 tag、圆形指示/图标；不得用于主操作按钮、文本输入框、页签或分段器项 |

- 强制规则：主操作按钮、文本输入框、下拉触发器、分段器项一律 8px；禁止 `999px` 大胶囊按钮和药丸输入框。
- 页内二级导航统一用下划线页签（`MkSubTabs` 风格）或左对齐 fit-content 紧凑分段器（高 36px；外轨 12px、分段项 8px）；禁止整行 100% 撑满的巨型分段条。
- 例外：头像、开关轨道、进度条、spinner/圆点与 ≤28px 的轻量 tag/chip 保留胶囊或圆形；小型圆形图标按钮保留圆形，主 CTA 不得圆形化。

## 2. 控件原语与归位

- 下拉选择：全站使用 `MkSelect.vue`（或同族 `MkPillSelect`）；禁止裸原生 `<select>`。2026-12-16 核对时全前端已无真实 `<select>` 标签。
- 复选框：C 端交互统一用 `frontend/src/components/mk/MkCheckbox.vue`（保留真实原生 `input` 以保键盘/读屏，外观 18px、4px 圆角、主色勾选态）。管理端表格批量勾选暂不在本批迁移。
- 开关：开/关型配置用 `MkSwitch.vue`；不要把并排双按钮当开关。
- 卡片与提示：平面白底/炭灰底 + `1px solid var(--line)`；禁止左侧粗彩色竖条装饰、禁止无图标的灰底纯文字占位方块。状态标签（如危险提示）如保留语义色条，应按状态语义而非装饰处理。
- 数字排版：统计数值、时长、百分比统一 `font-variant-numeric: tabular-nums`。
- 阴影：卡片 0 阴影；弹层/模态/Toast 仍按既有阴影阶梯（`--wf-shadow-*`）。路径详情两个 Teleport 模态（`.detail-portal .side-modal.card`、`.adjust-dialog.card`）显式保留 `--wf-shadow-modal`，不参与卡片平面化。
- 例外（锁定语义）：未解锁成就卡保留 `1px dashed var(--line)` 以区分未解锁状态（仍 0 阴影）；其余卡片统一 `1px solid var(--line)`。

## 3. C 端文案红线

C 端主界面禁用以下游戏化表达：

- `Lv.1` 等等级、`XP` / 经验值奖励文案；
- `知识小成`、`知识大成`、`知识宗师`、`学习达人`、`月度冠军` 等称号；
- 火焰表情符号与「点亮连续记录」式催办表达。

替代语境是「严肃的个人认知工作台」：用学习天数、本周/近 7 天时长、已掌握概念、学习里程碑、今日建议来组织信息。后端成就定义改名时保留旧 id 与旧解锁记录（按稳定记录 id 兼容），不做重复发放。

补充口径（2026-12-16 后续批）：

- C 端不直出模型公式、阈值与量纲。学习状态页只讲三档人话（精力充沛 / 最优训练区 / 需要减量）与当天安排建议；`疲劳÷负荷`、0.85/1.15 阈值与 −100~+100 / 0–100 量纲只留代码与注释，图例、指标提示与读屏 `aria-label` 同步收口。
- 管理端面向运营的积分/奖励统一称「成长值」（原「XP / 经验值」）：`OpsAchievements` 表头/排序/发放弹窗与按钮、`Users` 列头与悬停、CSV 表头及导出说明。底层字段 `xp` / `xpReward` 与代码类名不改；C 端仍禁 `XP`。

补充口径（2026-12-18 用户定调：结构已表达的不再写文案解读）：

- **不复述控件/结构已经说明的事**：分段条 + 完整阶段列表已表达范围与起点，不再加「从第 N 阶段起，到路径末尾重新安排」；横轴已收紧、图内只有单日读数，不再在卡面写「横轴已按实际范围收紧」「状态折线需要相邻 2 天…」；路径详情阶段快捷条已统一不显示，不再用文案解释它为什么时有时无。
- **解释放 ⓘ / 帮助，不放主画面**：口径、算法边界、数据不足时的说明收进标题旁 `ⓘ` 或操作手册，默认不展开；卡面保留字段名、选项、单位、必要状态与操作反馈。
- **空态/错误态只说结论 + 下一步出口**，不写背景说明长句；操作后给可见反馈，不重复解释按钮含义。
- **验收**：全站真实浏览器走查把「多余解释文案」按缺陷登记（位置、原句、为何结构已表达），见 `FULLSITE_BROWSER_QA_FRAMEWORK.md`；新增/改动页面按此复核。

## 4. 当前落地与守卫

- 首批范围（2026-12-16）：C 端账户/认证/营销页与学习页的主控件圆角、`CapabilityShell`/学习页/资料库分段与页签、C 端 checkbox 原语、Profile 的 Lv/XP 与成就页 XP 文案、五个成就称号及后端旧记录兼容。
- 设计守卫：`frontend/src/styles/__tests__/c-design-contract.test.ts`（圆角/控件/禁词/A11y 静态断言）；`MkCheckbox` 行为测试 `frontend/src/components/mk/__tests__/MkCheckbox.test.ts`。
- 2026-12-16 后续批（已落地）：
  - 大 CSS 拆包：`views/learner/learning/V2LearningPage.css`（约 163KB / 3200 行）→ 入口仅 `@import` + 6 片（26–29KB）；`views/learner/goal-conversation/goal-conversation.css`（约 104KB）→ 入口 + 4 片；`styles/mk-primitives.css`（约 151KB）→ 入口 + 5 片。分片按原顶层规则顺序内联，级联等价；需要整表文本的测试/工具统一用 `frontend/src/test-utils/cssBundle.ts` 的 `readCssBundle` 展开 `@import`。
  - 旧令牌退场：从 `styles/main.css` 删除 60 个零引用 `--mk-*`（99 行，含暗色重复定义），从 `styles/design-system.css` 删除 `--color-primary-light` / `--text-disabled`（3 行）；共 62 个令牌名、102 行，退役清单锁在 `c-design-contract.test.ts` 契约 5。`--wf-*` 唯一真源与既有在用 `--mk-*` 不动。
  - 学习状态页口径人话化、管理端「成长值」称谓见 §3 补充口径。
- 2026-12-16 第二批（已落地）：
  - 剩余大 CSS 拆包：`views/admin/learner-detail/learner-detail.css`（约 71KB / 1291 行）→ 入口 + 3 片；`views/learner/path-detail/path-detail.css`（约 67KB / 1300 行）→ 入口 + 3 片；`views/learner/v2.css`（约 53KB / 1137 行）→ 入口 + 2 片。至此 6 份超长 CSS（累计 23 片）均为入口仅 `@import` + 顺序分片，入口与单片均 < 50KB；读取继续统一走 `readCssBundle`。
  - 半径族旧令牌全量退场：全前端 180 个文件 / 1066 处 `var(--mk-radius-*)` → `var(--wf-radius-*)`（`--mk-radius-modal` → `--wf-radius-overlay`），并删除 `styles/main.css` 中的 7 个 `--mk-radius-*` 别名定义；`design-system.css` 的 `--radius-sm/md/lg/full` 改为直连 `--wf-radius-*`。契约 5 守卫禁止 `--mk-radius-*` 回流。
- 2026-12-16 第三批（已落地）：**B 端管理壳侧栏去严肃化 / 呼吸感改版**（`views/admin/Shell.vue`）——侧栏宽 `clamp(212px, 14vw, 236px)`，品牌加「教学运营工作台」副标，组名去微缩大写并加品牌蓝圆点，裸线性图标着柔和品牌蓝，顶部加 7% 品牌蓝渐变暖场；展开态行高/组间距按视口高度分档（行高 36/34/32/28/26/24，900/1000 档不再为「一屏硬塞」压到 25px），折叠轨 72/80/96 与移动抽屉、暗色均保持可用；9 个常用视口实测 18 项无滚动条、无裁切。规范同步 `doc/admin/ADMIN_VISUAL_LAYER_SPEC.md` §2.5。
- 2026-12-16 第四批（已落地）：**阴影 / 动效旧令牌全量退场**——全前端 77 个文件 / 628 处 `--mk-shadow-sm/pop/drawer/modal`、`--mk-dur-fast/dur/ease-out` 改为直连 `--wf-shadow-raised/overlay/modal`、`--wf-duration-fast/normal`、`--wf-ease-out`（drawer 并入 overlay，慢档直接用 `--wf-duration-slow`）；删除 `styles/main.css` 9 个别名定义，契约守卫禁止回流；`ADMIN_VISUAL_LAYER_SPEC` 阴影阶梯表同步规范名。
- 2026-12-16 1.2/1.3 核对与收口（分支 `fix/c-controls-12-audit`，独立于 Phase 3）：
  - 已核实达标：全前端生产源码无裸 `<select>`（仅注释/文档提及）；10 个 C 端页面真实 DOM 审计未见整行 100% 撑满的巨型分段条（`CapabilityShell` 分段器为 321px fit-content / 36px / 外轨 12+项 8，资料库为 `MkSubTabs`）；C 端主界面禁用词 `Lv./XP/五个旧称号/火焰表情/点亮连续记录` 全 0；学习状态页橙色左竖边已撤；成就卡不再有无图标的「掌握/里程/连续/完成」灰底文字块（现为带图标的色块 + 标题/描述）。
  - 已修缺口：1. `main.css` 的 `body` 增加 `font-variant-numeric: tabular-nums` 继承（此前 10 页 DOM 审计命中 45 处数字文本节点，其中约 39 处为统计/时长/百分比/进度读数、其余为日期/时间/用户名；修后 10 页全部 0，契约守卫禁止 normal/proportional 关回）；2. 成就页 `.card` 显式 `box-shadow: none`——原先本地规则只写 border、未清阴影，被 `.v2-page .card` 的 `--shadow-sm` 实机命中（旧测试只查本地规则而假绿），现补实并改断言；3. 删除 3 处粗彩色左竖条：评测降级提示 4px amber、伴学插话 3px blue、学习反馈错误条 3px red，改平面 1px 边 + 淡底；新增契约 1.2 守卫（`c-design-contract.test.ts` 18→20 tests）。
  - 已收口（2026-12-16 1.2 一致性，同分支追加）：C 端全部卡片统一为平面白底/炭灰底 + `1px solid var(--line)` + 0 阴影——撤除 `.v2-page .card` 的 `--shadow-sm`（含暗色块）、学习台 `.card` / 学习状态 `.card` / 路径列表 `.pcard` / 路径详情 `.card` / 首页 `.hn-stage`·`.hn-panel` 的 `--wf-shadow-learn` 与软边框、认证卡 `.auth__card`、引导卡 `.ob__card`、目标对话 `.goal .panel`·`.chat`、学习页 `.oscene`·`.stage-card`（含手机档/终态/暗色）、用户中心 `CapabilityShell` 面板、设置状态条 `.settings-status` 与 `.metric-card:hover` 的投影；`--wf-shadow-learn` 与 `--wf-card-border-soft` 两个学习端旧材质令牌（明/暗定义）一并删除。验证：10 页 DOM 审计卡片阴影 0（改前：成就 12、路径详情 5、学习状态 4、学习台 2、历史 2、路径 1），额外走查首页/认证/引导/目标对话/学习页 0 违规；契约新增 3 条守卫。2px 引文/目标细引线（blockquote、开场复盘引文、开场问题、goal-detail、history 子列表）属排版引线保留。
  - 未变项（已核对，非卡片问题）：分段器——学习状态 26px 日期范围切换、知识图谱 34px/圆角 6px 的筛选条是控件级过滤，不是页内二级导航；下拉原语并存 `MkSelect`（43 个生产文件）/ `MkPillSelect`（28）/ `AdminFilterSelect`（7）/ `ScopeSegmentedControl`（7），若「全站只用 MkSelect」按字面收口需另开合并；1.3 旧称号只存在于后端兼容映射、测试与管理端导出列头 `XP`（`backend/src/routes/admin/export.ts`，非 C 端主界面，待术语批次）。
- 2026-12-16 Phase 3 首步（独立分支 `refactor/phase3-css-transition-exit`）：`styles/admin-surface.css` 与 `styles/admin-theme.css` 的现行规则吸收进 `styles/main.css`（前者在顶部 import 之后、后者在文件末尾），两文件删除；`main.ts` 不再单独 import `admin-theme.css`；`scripts/wf-token-probe.mjs` 级联模型同步，吸收前后令牌快照 0 变化（亮色 464 项 / 暗色 467 项）。2026-12-17：因吸收后 `main.css` 达 1388 行、触发前端 500 行体积棘轮，已按原顺序拆为 `styles/main/part-01..03.css` 三个连续模块，`main.css` 入口只保留 `@import`；令牌快照仍 0 变化。

- 不在本批：其余 `--mk-*`（间距/字号/色彩/表面等）/ `--ink` / `.uc-*` 全面退场；`V2LearningState.vue`（约 166KB，含多段 scoped 内联样式）、`V2Dashboard.vue`、`LearningEvaluationPage.vue` 等大 SFC 的样式抽取与拆包；`main.css`（约 57KB）拆包；管理端原生 checkbox 批量迁移；营销页整体视觉重做。

---

## 相关文档

- [ADMIN_VISUAL_LAYER_SPEC.md](../admin/ADMIN_VISUAL_LAYER_SPEC.md)：管理端视觉语言、令牌、共享原语与表格契约
- [ADMIN_TERMINOLOGY.md](../admin/ADMIN_TERMINOLOGY.md)：管理端术语规范与禁用叫法
- [设计文档索引](../README.md)：全量文档导航与格式约定
