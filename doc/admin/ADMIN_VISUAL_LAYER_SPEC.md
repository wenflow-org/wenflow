# Admin 视觉层设计规范

> 类型：活规范（管理端视觉语言、令牌、共享原语与表格契约）｜索引见 [doc/README.md](../README.md)。
> 摘要：管理端视觉设计语言、令牌阶梯、核心共享原语、表格列宽与列头契约及自动化守卫规则。

> 本文档定义 WenFlow 管理端（及部分跨端共享控件）的视觉设计语言、令牌阶梯、核心共享原语、表格列宽与列头契约以及自动化守卫规则。索引见 [doc/README.md](../README.md)。

## 1. 设计原则与 Quiet UI 语言

- **平的仪表台**：以中性炭灰表面配合 `1px` 发丝线构建层次，不使用毛玻璃（`backdrop-filter`）、渐变主按钮或彩色光晕投影。
- **色彩克制**：蓝色（`--mk-blue`）专用于可交互、选中与焦点态；绿、琥珀、红专用于语义状态，不做装饰。
- **数字等宽**：所有数据数字统一使用 `font-variant-numeric: tabular-nums`；标识符、耗时与字节数使用等宽字体 `--mk-mono`。
- **页面骨架节奏**：
  - 列表页：`页头 → KPI 带 → 状态条 → 主表卡（工具条 + 表格 + 分页）`。
  - 总览页：`页头 → KPI 带 → 状态条 → 教学闭环 → 动作带 → 趋势图 + 事件流`。
  - 不将 KPI、筛选与表格塞进同一张卡片。
- **通栏布局**：列表、观测台与系统设置页均采用通栏宽度；弹窗与抽屉按视口断点使用 `--mk-modal-w-*` / `--mk-drawer-w-*` 档位（1440px 视口下默认内容卡宽 `1140px`）。

## 2. 令牌阶梯（Tokens）

### 2.1 单一事实源与加载顺序

`frontend/src/styles/tokens.css` 是 `--wf-*` 令牌的唯一事实源，与 `WenFlow-Design-System` 保持一致。`design-system.css`、`main.css`（入口拆包 `main/part-01..03.css`；2026-12-16 吸收原 `admin-surface.css` 的体系 B 兼容映射）与 `mk-primitives.css` 中的 `--mk-*`、`--color-*`、`--neutral-*`、`--radius-*`、`--shadow-*` 均为指向 `--wf-*` 的别名。

`frontend/src/styles/main.css` 顶行导入 `tokens.css`，确保后续样式表的别名引用正确解析。任何包含静态字面量的样式文件均需同时提供 `[data-theme="dark"], .dark` 暗色块以匹配主题切换机制。

### 2.2 色彩与焦点环

- **交互蓝**：亮色 `--mk-blue = #2f6ae0`（hover/pressed `#1f57cc`），暗色 `#5b8def`。
- **暗色表面阶梯**：页面底 `#141415` < 侧栏 `#1b1c1f` < 卡片面 `#202124` < 表头条带 `#282a2e`（KPI 卡与普通卡同面）。
- **焦点环**：全站统一 `--mk-focus-ring`（`0 0 0 3px`，亮色 `rgba(47,106,224,.18)` / 暗色 `rgba(91,141,239,.32)`）；输入类控件使用蓝边 + 焦点环，按钮类使用纯焦点环。
- **状态语义色**（由 `frontend/src/views/admin/statusText.ts` 统一映射）：

| 档位 | Token | 判定条件 |
|---|---|---|
| `ok`（绿） | `--mk-green` | 一切正常，无需运营介入 |
| `warn`（琥珀） | `--mk-amber` | 需关注但不紧急，且运营可行动 |
| `bad`（红） | `--mk-red` | 需立即处理，或数据不可信 |
| `muted`（灰） | `--mk-faint` | 无数据、不适用或不可行动信号 |

加载失败必须落入 `bad` 态并提供显式重试入口，禁止静默归零或伪装为空态。

### 2.3 圆角阶梯（6 档）

| 档位 | Token | 值 | 适用场景 |
|---|---|---|---|
| 内芯 | `--wf-radius-xs` | `4px` | 徽章、计数、状态标签、代码块、图例色块 |
| 芯片 | `--wf-radius-sm` | `6px` | 行内小芯片、类型 tag |
| 控件 | `--wf-radius-md` | `8px` | 按钮、输入框、下拉框、菜单项、筛选触发器 |
| 面板 | `--wf-radius-lg` | `12px` | 次级面板、阶段条容器 |
| 卡片·弹层 | `--wf-radius-xl` | `16px` | 卡片、KPI 瓦片、状态条、菜单弹层、模态框、抽屉 |
| 胶囊 | `--wf-radius-pill` | `999px` | 进度条、开关轨道、头像、批量操作条（圆形可用 `50%`） |

按语义归位：状态/读数标签用 `4–6px`，交互控件用 `8px`，几何圆/真胶囊用 `999px`。4K 断点块内允许按档缩放。

### 2.4 阴影阶梯（平面 + 3 档）

| 档位 | Token | 值 | 适用场景 |
|---|---|---|---|
| 平 | `--wf-shadow-xs` | `none` | 卡片、KPI、状态条、表格 |
| 悬浮 | `--wf-shadow-raised` | `0 1px 2px rgba(15,23,42,.04), 0 1px 3px rgba(15,23,42,.06)` | 吸顶表头、粘性工具条 |
| 浮层 | `--wf-shadow-overlay` | `0 16px 40px rgba(15,23,42,.16)` | 菜单、弹层、Toast、抽屉 |
| 模态 | `--wf-shadow-modal` | `0 24px 64px rgba(15,23,42,.22)` | 模态框、登录壳 |

悬停仅允许改变背景、边框或文字色，禁止位移动画与彩色光晕；`:active` 允许轻微按压缩放（如 `scale(0.98)`）。

### 2.5 字号、断点与间距节奏

文本严格收口为 3 个角色令牌（同一视口 ≤3 档），展示型字号独立定义：

| 视口断点 | `--mk-fs-micro` | `--mk-fs-body` | `--mk-fs-emphasis` | 侧栏宽度 |
|---|---|---|---|---|
| 基准（`<1440px`） | `12px` | `14px` | `15px` | `212px` |
| `≥1440px` | `12.5px` | `14.5px` | `15.5px` | `clamp(212px, 14vw, 236px)` |
| `≥1920px` | `13px` | `15px` | `16px` | `236px` |
| `≥2560px` | `14px` | `16px` | `17.5px` | `236px` |
| `≥3400px` | `16px` | `18px` | `20px` | `clamp(260px, 8vw, 300px)` |

- 断点覆写定义在全局 `frontend/src/styles/main.css` 的 `:root` 中。
- 展示型字号：`--mk-fs-display`（基准 `24px`，页头/Hero 标题）与 `--mk-fs-metric`（基准 `26px`，KPI 数值）。卡片标题使用 `--mk-fs-emphasis`（`700`）。
- **控件高度**：`sm = 28px`（表格行内钮）、`md = 34px`（工具栏按钮与筛选控件）、`lg = 36–40px`（页头主操作、登录主按钮）。
- **页面与表格节奏**：`.mk-page` 内边距 `20 / 20 / 48`（`.mk-page--fill` 底部 `20`）；卡片间距 `16px`；`.mk-card__head` `12×16`；`.mk-status` `9×14`（最小高度 `48px`）；表头高度 `--mk-list-head-h = 44px`，数据行基准高度 `--mk-list-row-h = 64px`；单元格内边距由 `--mk-list-*` 驱动（标准 `10×16`，`≤1599px` 横向 `12px`，`≥2800px` `13/14×20`）。
- **壳层**：顶栏高度 `56px`（不透明 `--mk-surface` + `1px` 底线），右侧放置刷新、术语表与主题切换按钮；侧栏扁平分组导航，选中态使用整行 `--mk-blue-bg` 胶囊 + 主色字 `600`。
- **侧栏呼吸感改版（2026-12-16）**：回应「太严肃、太紧凑」——侧栏宽 `clamp(212px, 14vw, 236px)`；品牌字标下加「教学运营工作台」副标（`aria-hidden`）；组名不再用全大写/0.12em 字距的微缩标签，改为 600/0.04em 并加 5px 品牌蓝圆点；裸线性图标用柔和品牌蓝着色（悬停/选中回主色）；侧栏顶部铺一层 7% 品牌蓝 → 侧栏底的渐淡暖场（暗色同公式）。展开态行高/组间距按**视口高度**分档（行高 36→34→32→28→26→24，字号/图标不缩；900/1000 档不再靠 25px 行硬塞），折叠轨仍 72 起（2560→80 / 4K→96），≤768 抽屉保持完整标签导航；9 个实测视口（1440×720/768/880/900/1000/1061/1080、1536×864、1920×1080）18 项均可一屏放下。
- **间距口径（2026-12-10 决策）**：间距以 4px 为基数、8px 为基线，只允许 `--wf-space-*` 阶梯（4/8/12/16/20/24/32…）。`6px` / `10px` 属于历史半档漂移，**不新增 2px 半档 token**；存量不自动收敛，按页面做视觉评审后逐批改为相邻档位（6→4/8，10→8/12）。管理台 6/10 半档存量已于 2026-12-10 收敛完毕（不含用户 WIP 的 `DataFlowGraph.vue`），`14px` 非阶梯间距也已按上下文收到 12/16（含 `gap: 4px 10px` 这类混合值）；仅保留 3 处与几何/宽度绑定的例外（Overview `.loop` 10、`.loop__valrow` 6、VirtualProfile `.loop` 6），均以源码注释说明。`mk-shared-primitives.css` 同时服务用户侧，不套本口径；用户侧间距待单独定义。
- **截图口径（2026-12-10 修订）**：改前按「CSS 视口宽度 × DPR」矩阵看，不再只说「1440/1920 截图」。布局与间距由 CSS 宽度决定（1440 / 1920 / 2560 / 3400）；1px 发丝线、圆角与文字取整由 `devicePixelRatio` 决定（1 / 1.25 / 1.5 / 2）。4K@150% 与 1440p@100% 的 CSS 视口同为 2560，间距布局相同，差异在栅格化。只在 100% 缩放屏截 1440/1920（DPR=1）不足以代表 HiDPI / 系统缩放；用 `node scripts/ui-audit.mjs --mode=admin --dpr=<n>` 的 Playwright `deviceScaleFactor` 模拟，不依赖物理高分屏。

## 3. 核心共享原语词汇表

共享原语位于 `frontend/src/components/mk/` 与 `frontend/src/styles/mk-primitives.css`：

| 类别 | 原语 / 组件 | 职责与约定 |
|---|---|---|
| 布局与壳层 | `MkPageHead` / `MkDetailHero` / `MkSubTabs` | 列表页头、二级详情页 Hero、下划线二级页签；顶层视图切换统一使用下划线页签 |
| 卡片与状态 | `.mk-card` / `.mk-status` / `.mk-drawer` / `.mk-modal` | 平面卡片（1px 边框 + 16px 圆角）、状态提示条、抽屉与模态框 |
| 指标与图表 | `MkKpi` + `.mk-kpi-grid` / `MkStatStrip` / `chartPalette.ts` | 页级指标统一用 `MkKpi`；`MkStatStrip` 仅用于卡内读数槽；ECharts 配色取自 `chartPalette.ts` |
| 筛选与表单 | `MkPillSelect` / `MkSelect` / `MkModelPicker` / `MkSwitch` / `MkCheckbox` / `.mk-pills` | 卡头维度筛选统一用 `MkPillSelect`，表单/工具栏单选用 `MkSelect`，模型选择用 `MkModelPicker`；布尔开关用 `MkSwitch`，C 端多选/确认用 `MkCheckbox`（真实原生 input + 统一 4px 方框）；`.mk-pill` 仅承载已生效的视图筛选胶囊 |
| 表格与分页 | `.mk-table` / `.mk-table--fixed` / `MkCols` / `Pagination.vue` | 数据表、列显隐菜单（入口文案固定「列」）、分页器 |
| 空态与占位 | `MkEmptyState` / `.mk-empty--line` / `.mk-na` | 整页空态、卡内一行式空态；空值占位统一用 `.mk-na`（仅用于 `null / undefined / ''`，`0` 不视为空值） |
| 行内操作 | `.mk-actions` / `.mk-link` / `.mk-link--hold` | 右对齐操作列；主动作使用 `.mk-link`，低频或危险动作收入 `⋯` 菜单；`.mk-link--hold` 防止忙碌态文案变化导致邻居位移 |

**跨端一致性**：主按钮纯色无投影、材质平面无毛玻璃、卡片与按钮悬停不位移三条规则同时适用于 Admin 侧与用户侧。C 端与管理端共享的圆角阶梯、控件原语与文案红线见 [DESIGN_SYSTEM_CONTRACT.md](../guides/DESIGN_SYSTEM_CONTRACT.md)。

## 4. 表格列宽、对齐契约与列头语义

### 4.1 固定布局契约与列宽 Token

`.mk-table--fixed`（`table-layout: fixed; width: 100%`）下，每列必须通过 `<colgroup>` 或 `<th>` 宽度类声明基准宽；容器余量按各列基准占比等比摊分，基准合计须不超过 1440px 视口下的卡宽（`1140px`）。

列宽令牌由 `frontend/src/styles/main.css`（`:root` 基准）与 `frontend/src/styles/mk-primitives.css`（`@media (min-width: 2000px)` 大屏档）两处同步维护：

| Token | 基准 | `≥2000px` | 用途 |
|---|---:|---:|---|
| `--mk-col-id` | `128` | `148` | ID / 短码 |
| `--mk-col-time` | `72` | `84` | 纯时刻 `HH:mm:ss` |
| `--mk-col-time-full` | `110` | `128` | 相对时间 / 短日期戳 |
| `--mk-col-datetime` | `176` | `205` | 完整日期时间（等宽） |
| `--mk-col-text-sm` | `168` | `195` | 短文本（阶段、类别等） |
| `--mk-col-text` | `320` | `372` | 长文本列基准 |
| `--mk-col-badge` | `64` | `76` | 状态徽章（≤3 字） |
| `--mk-col-num` | `56` | `64` | 纯数字列（右对齐） |
| `--mk-col-num-wide` | `108` | `130` | 组合数字列 |
| `--mk-col-model` | `116` | `140` | 模型名 / Skill 名 |
| `--mk-col-model-wide` | `140` | `165` | 长模型名 |
| `--mk-col-actions` | `72` | `84` | 操作列（单动作） |
| `--mk-col-actions-wide` | `120` | `140` | 操作列（多动作 / 含 `⋯` 菜单） |
| `--mk-col-flex-min/max` | `180/720` | `220/840` | 弹性列上下限 |
| `--mk-cell-main-max` | `300` | `340` | `mk-cell-main` 主行截断上限 |

### 4.2 对齐与列头语义

- **对齐**：文本左对齐；数字列 `th` 与 `td` 均加 `.mk-num`（右对齐、`tabular-nums`、`nowrap`）；操作列表头统一 `th.mk-th--right.mk-c-act`（基准 `140px`），单元格用 `.mk-actions`。
- **截断**：长文本使用 `.mk-ellipsis` / `.mk-cell-text` / `.mk-cell-main strong`，并通过 `title` 保留完整内容。
- **语义与排序**：
  - 每个 `<th>` 必须声明 `scope="col"` 或 `scope="row"`。
  - 可排序列使用 `th.mk-th--sortable` + `aria-sort` + 内层 `button.mk-th__btn` + 常驻淡指示器 `span.mk-th__caret`，点击按「升序 → 降序 → 复位」循环。
  - 表格置于 `.mk-table-scroll` 内，吸顶表头由 `.mk-page--fill` + `.mk-card--fill` 统一提供。

## 5. 校验方式

```powershell
npm --prefix frontend run test      # 渲染层测试（mount 后断言 DOM / class / 文案）
npm --prefix frontend run lint      # ESLint
npm --prefix frontend run typecheck # vue-tsc
```

**2026-12-09 起不再有源码文本扫描型守卫。** 原先的 `check-design-system.mjs`、`check-admin-ui-contract.mjs`、`check-admin-typography.mjs`、`check-ui-copy.mjs`（以及 `design-system-baseline.json` / `ui-copy-baseline.json`）都靠正则匹配 `.vue` 源码字符串，只拦「改动本身」而不验证渲染结果——它们挡不住任何真实缺陷，却会把正常的文案压缩与结构改造判成违规。这类门禁与依赖它们的白盒测试已一并移除。

本节列的口径（`<th scope>`、可排序表头三态、`.mk-table-scroll` 吸顶、禁止渐变主按钮 / `backdrop-filter`、圆角与阴影令牌阶梯、`.mk-table--fixed` 的列宽契约）仍然是规范，但由代码评审与渲染层测试负责，不再有自动扫描。

## 6. 已知局限

- Playwright `deviceScaleFactor` 能模拟 DPR 下的布局、小数像素取整与 1px 发丝线，但不能复现物理面板子像素、操作系统字体 hinting 与观看距离；最终验收仍需至少一台真实 HiDPI 设备（或远程真机）。
- 教学图（`TeachingFigure`）内 SVG 标注字号（12.5–15px）按图形坐标固定，不随断点缩放；只有放大层按钮走用户侧 `--mk-fs-scale`。CSS 字号放大只改变字宽高、不改变图元坐标，套用文本档会让标注与刻线/括号错位。
- 卡片内读数（`.mk-stat__value`，18px）是页内读数档，不属于三级文本角色；其 2000px / 3400px / 3600px 覆写由 `MkStatStrip` 自己维护。套用 `--mk-fs-emphasis` 前必须确认该断点档的 emphasis 不小于上一档字面量（2800px 档仍是 17.5px，套用会缩小）；若要扩大阶梯，应补独立读数档 token。
- 暗色主题下主按钮白字（`#fff` on `#5b8def`，3.23:1）与次要文字（3.95:1）低于 WCAG AA 4.5:1，待上游 `WenFlow-Design-System` 补充暗色色阶后统一更新。
- 实心语义按钮当前在 `tokens.css` 中使用 `#15803d`（绿）与 `#d97706`（琥珀）满足 4.5:1 白字对比度，待上游体系包补充 `--wf-color-*-fill` 令牌后替换。

---

## 相关文档

- [ADMIN_TERMINOLOGY.md](./ADMIN_TERMINOLOGY.md)：管理端术语、禁用叫法与术语守卫规则
- [DESIGN_SYSTEM_CONTRACT.md](../guides/DESIGN_SYSTEM_CONTRACT.md)：B/C 共享设计语法契约（圆角、控件原语、卡片层级与 C 端文案红线）
- [ADMIN_OPERATIONS_MANUAL.md](./ADMIN_OPERATIONS_MANUAL.md)：管理后台路由架构、页面职责、运营 SOP、高风险操作与初始管理员配置
- [GATE_REGISTRY.md](../guides/GATE_REGISTRY.md)：门禁登记、状态与执行强度、新增门禁流程与反模式
- [设计文档索引](../README.md)：全量文档导航与格式约定
