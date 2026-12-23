<template>
  <div class="demo">
    <p class="demo__tagline">说说你最近想解决的事，几轮对话后，得到今天就能开始的第一步。</p>

    <div class="demo__chat">
      <!-- 演示用例：纯文本模型可完整教学与检验的通用阅读理解场景 -->
      <div class="demo__msg demo__msg--user anim-msg" style="--d: 400ms">每周要读三篇英文论文，单词都认识，可一段摘要看完还是抓不住重点</div>
      <div class="demo__msg demo__msg--ai anim-msg" style="--d: 900ms">
        <span class="demo__avatar"><img :src="isDark ? '/favicon-dark.png' : '/favicon.png'" alt="问流" /></span>
        <div>
          <p>先看你卡在哪一步——是长难句拆不开，还是分不清作者在「引述前人」还是「亮自己结论」？</p>
          <div class="demo__chips">
            <span class="demo__chip demo__chip--on">分不清论证结构</span>
            <span class="demo__chip">长难句拆不开</span>
          </div>
        </div>
      </div>
    </div>

    <div class="demo__panel">
      <div class="demo__panel-head">
        <strong>目标信息</strong>
        <span>已收集 {{ doneCount }} / {{ totalCount }}</span>
      </div>
      <div
        class="demo__panel-bar"
        role="progressbar"
        :aria-label="`目标信息已收集 ${doneCount} / ${totalCount}`"
        :aria-valuenow="doneCount"
        aria-valuemin="0"
        :aria-valuemax="totalCount"
      >
        <i :style="{ '--demo-bar': progressPercent + '%' }"></i>
      </div>
      <ul>
        <li
          v-for="field in fields"
          :key="field.key"
          class="demo__field anim-field"
          :class="{ 'demo__field--done': field.state === 'done', 'demo__field--asking': field.state === 'asking' }"
          :style="{ '--d': field.delay }"
        >
          <i v-if="field.state === 'done'" class="mark mark--done"><Check :size="10" :stroke-width="3" aria-hidden="true" /></i>
          <i v-else-if="field.state === 'asking'" class="mark mark--asking"></i>
          <i v-else class="mark"></i>
          <div>
            <small>{{ field.label }}</small>
            <strong :class="{ dim: field.state !== 'done' }">{{ field.value }}</strong>
          </div>
        </li>
      </ul>
    </div>
  </div>
</template>

<script setup lang="ts">
/* 认证页右侧产品演示（目标对话两轮 + 目标信息收集）：登录/注册/重置（V2AuthLayout）
   与管理端登录（admin-redesign/Login）共用同一套——2026-10-14 用户拍板「保持用户侧一样」，
   管理端此前的自创「安全机制」三条面板（审核 #26）整层退役。
   样式自包含：宿主只负责 aside 的底色/边框/内边距。 */
import { Check } from 'lucide-vue-next';
import { useIsDark } from '@/composables/useIsDark';

const isDark = useIsDark();

/* 面板计数/进度必须从可见字段推出，禁止再手写「3 / 6」：
   真实学情画像 GOAL_FIELD_DEFS 共 7 个槽位（想解决的问题 / 学习动机 / 背景经验 / 过往卡点 /
   期望周期 / 可用时间 / 成功标准），认证页演示展示其中 5 项 = 3 已收集 + 1 正在聊 + 1 待补充。 */
const fields = [
  { key: 'real_problem', label: '想解决的问题', value: '英文论文摘要读完抓不住核心论证', state: 'done', delay: '1300ms' },
  { key: 'motivation', label: '学习动机', value: '每周组会前要快速消化三篇文献', state: 'done', delay: '1900ms' },
  { key: 'background_experience', label: '背景经验', value: '词汇量够用，缺段落结构拆解方法', state: 'done', delay: '2200ms' },
  { key: 'time_horizon', label: '期望周期', value: '正在聊…', state: 'asking', delay: '2500ms' },
  { key: 'time_per_session', label: '可用时间', value: '待补充', state: 'todo', delay: '2600ms' }
] as const;

const totalCount = fields.length;
const doneCount = fields.filter((field) => field.state === 'done').length;
const progressPercent = Math.round((doneCount / totalCount) * 100);
</script>

<style scoped>
.demo { display: grid; gap: var(--wf-space-4); }
.demo__tagline {
  margin: 0;
  font-size: calc(14.5px * var(--mk-fs-scale));
  font-weight: 600;
  line-height: 1.7;
  color: var(--ink);
  /* 30ch → 30em：ch 在中文下只有汉字的 0.58 倍，原值实际只放 17 字 */
  max-width: 30em;
}

.demo__chat { display: grid; gap: 10px; }
.demo__msg { font-size: calc(13px * var(--mk-fs-scale)); line-height: 1.6; }
.demo__msg--user {
  justify-self: end;
  /* 原注释（走查 2026-09-27 P3）：渐变浅端混 20% 深蓝是因为纯 --blue 偏浅、白字对比度不足。
     现在改回纯色 --blue 仍达标——#2f6ae0 上白字对比度约 4.9:1（AA 需 4.5:1），
     渐变随之退役；下方 22% 蓝色发光投影也一并删掉。 */
  background: var(--blue);
  color: var(--wf-text-on-primary);
  padding: 9px 13px;
  border-radius: var(--wf-radius-xl) var(--wf-radius-xl) var(--wf-radius-xs) var(--wf-radius-xl);
  max-width: 88%;
}
.demo__msg--ai { display: flex; gap: 9px; align-items: flex-start; }
.demo__msg--ai > div {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--wf-radius-xs) var(--wf-radius-xl) var(--wf-radius-xl) var(--wf-radius-xl);
  padding: 9px 12px;
}
.demo__msg--ai p { margin: 0; color: var(--ink); }
.demo__avatar {
  width: 24px; height: 24px; border-radius: var(--wf-radius-md);
  background: var(--surface); border: 1px solid var(--line);
  display: grid; place-items: center; flex: 0 0 auto;
}
.demo__avatar img { width: 16px; height: 16px; object-fit: contain; }
.demo__chips { display: flex; gap: 6px; margin-top: 8px; flex-wrap: wrap; }
.demo__chip {
  font-size: calc(12px * var(--mk-fs-scale)); font-weight: 600; color: var(--muted);
  border: 1px solid var(--line); background: var(--surface);
  padding: 4px 10px; border-radius: var(--wf-radius-pill);
}
.demo__chip--on {
  color: var(--blue-deep);
  border-color: color-mix(in srgb, var(--blue) 40%, transparent);
  background: color-mix(in srgb, var(--blue) 7%, transparent);
}

.demo__panel {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--wf-radius-lg); /* 圆角阶梯：面板 */
  padding: 13px 15px;
  display: grid; gap: 9px;
}
.demo__panel-head { display: flex; align-items: center; justify-content: space-between; font-size: calc(12px * var(--mk-fs-scale)); }
.demo__panel-head span { font-size: calc(12px * var(--mk-fs-scale)); font-weight: 800; color: var(--blue-deep); font-variant-numeric: tabular-nums; }
.demo__panel-bar { height: 5px; border-radius: var(--wf-radius-pill); background: var(--bar-track); overflow: hidden; }
 .demo__panel-bar i { display: block; width: var(--demo-bar, 0%); height: 100%; border-radius: var(--wf-radius-pill); background: var(--blue); }
.demo__panel ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 7px; }
.demo__field { display: grid; grid-template-columns: 16px 1fr; gap: var(--wf-space-2); align-items: start; }
.demo__field small { display: block; font-size: calc(12px * var(--mk-fs-scale)); color: var(--faint); font-weight: 700; }
.demo__field strong { display: block; font-size: calc(12px * var(--mk-fs-scale)); font-weight: 600; }
.demo__field strong.dim { color: var(--faint); font-weight: 500; }
.mark {
  width: 16px; height: 16px; border-radius: 50%;
  border: 2px dashed color-mix(in srgb, var(--blue) 15%, var(--line));
  display: grid; place-items: center;
}
.mark > svg { display: block; }
.mark--done { background: var(--mk-green-fill); border: 0; color: var(--wf-text-on-primary); }
.mark--asking { border: 2px solid var(--blue); }
.demo__field--asking {
  background: color-mix(in srgb, var(--blue) 6%, transparent);
  border-radius: var(--wf-radius-md);
  margin: -3px -6px;
  padding: 3px 6px;
}

/* ---------- 入场动画 ---------- */
.anim-msg {
  opacity: 0;
  transform: translateY(10px) scale(0.98);
  animation: auth-rise 0.5s cubic-bezier(0.22, 0.9, 0.32, 1) forwards;
  animation-delay: var(--d, 0ms);
}
.anim-field {
  /* U-03：字段首帧即可见（不再 opacity:0 等 1.3–2.6s 才显形），避免登录页右栏在首屏
     只剩「标题 + 进度条」的空白面板；仍保留轻微位移与由暗到亮的入场动画。 */
  opacity: 1;
  transform: none;
  animation: auth-field-in 0.4s ease both;
  animation-delay: var(--d, 0ms);
}
.anim-field .mark--done {
  animation: auth-pop 0.35s cubic-bezier(0.34, 1.56, 0.64, 1) forwards;
  animation-delay: calc(var(--d, 0ms) + 100ms);
  transform: scale(0.4);
}
@keyframes auth-rise { to { opacity: 1; transform: translateY(0) scale(1); } }
@keyframes auth-field-in {
  from { opacity: 0.72; transform: translateX(-4px); }
  to { opacity: 1; transform: translateX(0); }
}
@keyframes auth-pop { to { transform: scale(1); } }

/* 整卡入场：上浮回正 + 进度条充能（reduced-motion 下瞬显）。
   呼吸脉冲删除（2026-11-26 AU-02）：进度条充到「已收集 3/5 = 60%」后，
   原 alternate 循环会让它先退回再涨回去——装饰动画反而像进度回退。
   充能终点走 --demo-bar（模板按字段计算），别再写死百分比。 */
.demo__panel-bar i {
  animation: auth-bar-fill 1.6s cubic-bezier(0.16, 1, 0.3, 1) 0.5s both;
}
@keyframes auth-bar-fill {
  from { width: 0; }
  to { width: var(--demo-bar, 0%); }
}
.demo__field--asking .mark--asking {
  /* 同上：限 3 次后停（走查 2026-09-27 P3） */
  animation: auth-ask 2.2s ease-in-out 2.4s 3;
}
@keyframes auth-ask {
  0%, 100% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--blue) 30%, transparent); }
  50% { box-shadow: 0 0 0 5px color-mix(in srgb, var(--blue) 0%, transparent); }
}
@media (prefers-reduced-motion: reduce) {
  .anim-msg, .anim-field, .anim-field .mark--done { animation: none; opacity: 1; transform: none; }
  .demo__panel-bar i,
  .demo__field--asking .mark--asking { animation: none; }
}

/* ---------- 移动端 ---------- */
@media (max-width: 900px) {
  .demo__tagline { font-size: calc(13px * var(--mk-fs-scale)); }
}

/* ---------- 桌面基线（≥1101）：演示面板字级与表单侧同档起步 ----------
   表单侧在 v2.css 有 ≥1101 抬档（「1080p 不太清楚」），演示面板此前唯一放大档是
   2000+——1920 下同一张卡里左边 22px 标题、右边 10.5px 字段/9px 勾选圈
   （走查 2026-09-27 P1）。2000+ 档在下方保持原有更大值，不受本块影响。 */
@media (min-width: 1101px) {
  .demo__tagline { font-size: calc(15px * var(--mk-fs-scale)); }
  .demo__msg { font-size: calc(14px * var(--mk-fs-scale)); }
  .demo__chip { font-size: calc(12px * var(--mk-fs-scale)); }
  .demo__panel-head { font-size: calc(13px * var(--mk-fs-scale)); }
  .demo__panel-head span { font-size: calc(12px * var(--mk-fs-scale)); }
  .demo__field small { font-size: calc(12px * var(--mk-fs-scale)); }
  .demo__field strong { font-size: calc(13.5px * var(--mk-fs-scale)); }
  .mark { font-size: calc(12px * var(--mk-fs-scale)); }
}

/* ---------- 超大屏（2K）：演示同步放大；2800+ 交由 v2.css zoom 机制 ---------- */
@media (min-width: 2000px) and (max-width: 2799px) {
  .demo__tagline { font-size: calc(17px * var(--mk-fs-scale)); }
  .demo__msg { font-size: calc(15px * var(--mk-fs-scale)); }
  .demo__avatar { width: 28px; height: 28px; }
  .demo__chip { font-size: calc(12px * var(--mk-fs-scale)); }
  .demo__panel { padding: 16px 18px; }
  .demo__panel-head { font-size: calc(13.5px * var(--mk-fs-scale)); }
  .demo__field small { font-size: calc(12px * var(--mk-fs-scale)); }
  .demo__field strong { font-size: calc(14px * var(--mk-fs-scale)); }
}

/* ---------- 暗色模式：芯片/底色直引 var(--surface) 随主题翻转，只有勾选圈边框需覆写 ---------- */
[data-theme='dark'] .mark { border-color: var(--line); }
</style>
