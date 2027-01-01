<template>
  <!-- OPS-01（2027-01-01 B 端审查）：390 窄屏下反馈 / 执行日志 / 审计日志三张宽表在 .mk-table-scroll
       内横滑 652px 才见关键列与主操作，首屏既无滚动提示、右缘又被硬裁成半截字。
       本组件做两件事（仅 <=900px 生效，桌面不占位、不改版式）：
         1) 一行常显的「左右滑动查看全部列」提示；
         2) 把三张表的最后一列（操作）吸在卡片右缘（sticky right），主操作始终可触达，
            滚动内容从它下方滑过并带左向投影——不再出现「半截字贴卡片边」的观感。 -->
  <p class="mk-scroll-hint" aria-hidden="true">← 左右滑动查看全部列 →</p>
</template>

<script setup lang="ts"></script>

<style>
.mk-scroll-hint { display: none; }
@media (max-width: 900px) {
  .mk-scroll-hint {
    display: block;
    margin: 0;
    padding: 6px 12px;
    font-size: var(--mk-fs-micro);
    line-height: 1.5;
    color: var(--mk-muted);
    text-align: center;
    background: var(--mk-surface-2);
    border-bottom: 1px solid var(--mk-line);
  }
  /* 操作列吸右：三张表共用（.fb-table 反馈 / .exec-table 执行日志 / .al-table 与 .al-login-table 审计）。
     背景取卡面 token，暗色档自动跟随；左向投影提示「右边还有列」。 */
  .fb-table th:last-child,
  .fb-table td:last-child,
  .exec-table th:last-child,
  .exec-table td:last-child,
  .al-table th:last-child,
  .al-table td:last-child,
  .al-login-table th:last-child,
  .al-login-table td:last-child {
    position: sticky;
    right: 0;
    z-index: 2;
    background: var(--mk-surface);
    box-shadow: -10px 0 10px -10px color-mix(in srgb, var(--mk-ink) 30%, transparent);
  }
  .fb-table thead th:last-child,
  .exec-table thead th:last-child,
  .al-table thead th:last-child,
  .al-login-table thead th:last-child {
    z-index: 3;
  }
  /* 行 hover 时吸右格跟随行底色，避免右缘出现一块「没被悬停」的白 */
  .fb-table tbody tr:hover td:last-child,
  .exec-table tbody tr:hover td:last-child,
  .al-table tbody tr:hover td:last-child,
  .al-login-table tbody tr:hover td:last-child {
    background: var(--mk-table-row-hover-bg, var(--mk-surface-2));
  }
  /* 反馈表的操作列在 fixed 布局里吃剩余宽度（实测 140px），吸右后会把「评分 / 评论」整块盖住。
     窄屏把它收到只够放「处理 / 查看」的宽度，首屏仍能看到 学习者 + 评分 + 处理。 */
  .fb-table th:last-child,
  .fb-table td:last-child {
    width: 64px;
    min-width: 64px;
    max-width: 64px;
    padding-inline: 8px;
  }
  /* 执行日志操作列走全局 .mk-c-act 140px；吸右后 348 视口只剩 208px 可视宽，把「状态」列
     硬裁成半截字（OPS-01 二次复核）。窄屏收到 88px（容得下「日志详情」不换行），
     首屏 = 时间 + 状态 + 日志详情，状态完整可读。 */
  .exec-table th:last-child,
  .exec-table td:last-child {
    width: 88px;
    min-width: 88px;
    max-width: 88px;
    padding-inline: 10px;
  }
  /* 审计日志「操作者」列 164px：首屏 282px 可视宽里 时间 173 + 操作者 164 会把邮箱从中间切断。
     窄屏收到 108px：首屏 = 时间 + 操作者 + 详情；system 单行，admin@… 完整折两行，不再被吸右列切断。 */
  .al-table thead th.al-c-admin { width: 108px; }
  .al-table tbody td.log-admin { max-width: 108px; }
  /* 执行日志选中行（行底色为 hover 档）时吸右格同色 */
  .exec-table tbody tr.exec-row--open td:last-child {
    background: var(--mk-table-row-hover-bg, var(--mk-surface-2));
  }
}
</style>
