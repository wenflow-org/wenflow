# B/C 共享设计语法契约

> 类型：活规范（B/C 共享的圆角、控件原语、卡片层级与 C 端文案红线）｜索引见 [doc/README.md](../README.md)。
> 摘要：C 端与管理端共用的设计硬标准：圆角阶梯、按钮/输入/分段器/页签/勾选框归位、平面卡片与 C 端去游戏化文案。

本规范是 2026-12-16 设计评审确认的首批硬标准，面向 C 端与管理端（B/C）的所有页面。B 端既有细节见 [ADMIN_VISUAL_LAYER_SPEC.md](../admin/ADMIN_VISUAL_LAYER_SPEC.md)；令牌唯一真源为 `frontend/src/styles/tokens.css`（规范名为 `--wf-*`，`--mk-*` 只是历史别名）。改任何页面前先对齐本页。

## 1. 令牌与圆角阶梯

圆角只允许 4 / 6 / 8 / 12 / 16 / 999 / 50%（圆形）。新代码统一引用 `--wf-radius-*`；存量 `--mk-radius-*` 是等值别名，CSS 拆分与旧令牌退场单列，不在本批做。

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
- 阴影：卡片 0 阴影；弹层/模态/Toast 仍按既有阴影阶梯（`--wf-shadow-*`）。

## 3. C 端文案红线

C 端主界面禁用以下游戏化表达：

- `Lv.1` 等等级、`XP` / 经验值奖励文案；
- `知识小成`、`知识大成`、`知识宗师`、`学习达人`、`月度冠军` 等称号；
- `🔥` 与「点亮连续记录」式催办表达。

替代语境是「严肃的个人认知工作台」：用学习天数、本周/近 7 天时长、已掌握概念、学习里程碑、今日建议来组织信息。后端成就定义改名时保留旧 id 与旧解锁记录（按稳定记录 id 兼容），不做重复发放。

## 4. 当前落地与守卫

- 首批范围（2026-12-16）：C 端账户/认证/营销页与学习页的主控件圆角、`CapabilityShell`/学习页/资料库分段与页签、C 端 checkbox 原语、Profile 的 Lv/XP 与成就页 XP 文案、五个成就称号及后端旧记录兼容。
- 设计守卫：`frontend/src/styles/__tests__/c-design-contract.test.ts`（圆角/控件/禁词/A11y 静态断言）；`MkCheckbox` 行为测试 `frontend/src/components/mk/__tests__/MkCheckbox.test.ts`。
- 不在首批：CSS 拆包、`--mk-*`/`--ink` 等旧令牌全面退场、管理端表格原生 checkbox 迁移、营销页整体视觉重做。

---

## 相关文档

- [ADMIN_VISUAL_LAYER_SPEC.md](../admin/ADMIN_VISUAL_LAYER_SPEC.md)：管理端视觉语言、令牌、共享原语与表格契约
- [ADMIN_TERMINOLOGY.md](../admin/ADMIN_TERMINOLOGY.md)：管理端术语规范与禁用叫法
- [设计文档索引](../README.md)：全量文档导航与格式约定
