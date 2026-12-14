<!--
  目标规划会话态左栏：学情画像清单（窄屏折叠为顶栏）。

  2026-12-14 从 V2GoalConversation.vue 模板分区抽出，分组、计数与文案逐字不变。
-->
<template>
  <aside class="panel" :class="{ 'panel--collapsed': !panelExpanded }">
    <button type="button" class="panel__head" :aria-expanded="panelExpanded" @click="togglePanel">
      <!-- 「学情」+可折叠「画像」（2026-11-05 用户裁定）：这 7 项是给规划用的背景信息
           （想解决的问题 / 动机 / 经验 / 卡点 / 周期 / 时间 / 成功标准），不是 7 个学习目标；
           旧文案「目标 6/7」会让用户读成「我有 7 个目标」。
           2026-11-06 审计 §4：窄屏那行只留「画像」二字（桌面仍是「学情画像」）——
           右上角读作「画像 6/7」，与审计要求的措辞一致；字数不变，不挤占
           与阶段导航共享的那一行。 -->
      <strong><span class="panel__head-lead">已了解</span><span class="panel__head-ext">的情况</span></strong>
      <span
        class="panel__count"
        :title="live.defaultCount ? '平台先按默认填了几项，尚未经你确认。可直接在对话里改' : undefined"
      ><span class="panel__count-k">{{ live.filledCount }}</span><span class="panel__count-total">/{{ live.totalFields }}</span></span>
      <span class="panel__caret" aria-hidden="true">{{ panelExpanded ? '▾' : '▸' }}</span>
    </button>
    <!-- 面板背后的遮罩（2026-11-05 用户裁定）：窄屏面板是悬浮层，直接浮在聊天字上，
         右边还露出半截气泡的边角；压暗一层让面板成为唯一焦点，点遮罩即收起 -->
    <div v-if="panelOpen" class="panel__mask" aria-hidden="true" @click="togglePanel"></div>
    <div class="panel__body">
      <!-- 内容整体包进 .panel__scroll（2026-11-05）：窄屏面板内部滚动时半颗「开始新规划」
           被滚动视口硬切在底边。滚动发生在内层，底缘渐隐 mask 才能只作用于内容、
           不把面板自己的描边/圆角/投影一起淡掉（sticky 伪元素钉不进 padding 区，已试无效） -->
      <div class="panel__scroll">
      <!-- 进度条把「已确认」与「系统默认」都算作已填：2/7 + 3 默认只显示 28% 会让用户
           在方案已成形时以为还差一大半。默认段用中性灰，不抢已确认的蓝。 -->
      <!-- 灰段图例（2026-12-09）：卡头计数只写「已确认/总数」，而这条把「系统默认」也
           算进去，5/7 的宽度配 2/7 的文字是同屏两个读数打架——原先靠卡头那半句
           「N 项由导师安排」解释，正文删掉后图例改挂在条上（口径进 title，不占版面）。 -->
      <div
        class="panel__bar"
        role="progressbar"
        :title="live.defaultCount ? `蓝色 ${live.filledCount} 项已确认，灰色 ${live.defaultCount} 项由导师先按默认填` : `${live.filledCount} 项已确认`"
        :aria-valuenow="live.filledCount + live.defaultCount"
        :aria-valuemin="0"
        :aria-valuemax="live.totalFields"
      >
        <i class="panel__bar-done" :style="{ width: (live.filledCount / live.totalFields) * 100 + '%' }"></i>
        <i class="panel__bar-default" :style="{ width: (live.defaultCount / live.totalFields) * 100 + '%' }"></i>
      </div>
      <div class="panel__confidence">{{ stageLabel }}</div>

      <!-- 按状态分组（2026-11-06 走查「斑马纹」）：已收集的排上面、各成独立圆角浅灰块；
           待补充的收拢到底部，2 列紧凑小标签（不再每项占两行高） -->
      <ul class="checklist">
        <li
          v-for="f in doneFields"
          :key="f.key"
          class="field field--done"
          :class="{ 'field--fresh': f.fresh }"
        >
          <!-- 原型 .wf-field__mark：done = 绿 18% 浅底 + 绿字勾 -->
          <span class="field__mark">
            <svg viewBox="0 0 24 24" width="11" height="11"><path fill="currentColor" d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z"/></svg>
          </span>
          <div class="field__body">
            <div class="field__label">{{ f.label }}</div>
            <div v-if="f.value" class="field__value" :title="f.value">{{ f.value }}</div>
          </div>
        </li>
      </ul>
      <!-- 系统默认/推断项（2026-11-17）：不再打成绿勾混进「已收集」，单独成组，
           让用户一眼看出「哪些是平台按默认在规划、还没校准」。
           2026-11-18 视觉降噪：去掉黄色圆标与黄底，改中性虚线卡；
           同日用户反馈不要每张卡重复「默认 · 待校准」标签——组状态只由
           虚线卡与面板头的「N 默认」承担。 -->
      <div v-if="defaultFields.length" class="todo">
        <div class="todo__head">由导师为你安排（{{ defaultFields.length }}）</div>
        <ul class="checklist checklist--default">
          <li
            v-for="f in defaultFields"
            :key="f.key"
            class="field field--default"
          >
            <span class="field__mark field__mark--default" aria-hidden="true">·</span>
            <div class="field__body">
              <div class="field__label">{{ f.label }}</div>
              <div v-if="f.value" class="field__value" :title="f.value">{{ f.value }}</div>
            </div>
          </li>
        </ul>
      </div>
      <div v-if="todoFields.length && live.entryState !== 'exploratory'" class="todo">
        <div class="todo__head">{{ todoHeadLabel }}（{{ todoFields.length }}）</div>
        <ul class="todo__tags">
          <li v-for="f in todoFields" :key="f.key" class="todo__tag"><span class="todo__o">○</span>{{ f.label }}</li>
        </ul>
      </div>
      </div>
      <!-- 移动端开始新规划入口（2026-11-05 UX 审计）：唯一入口 .chat__clear 在 ≤1100px
           被 display:none 后移动端无任何替代入口。窄屏头部一行已被阶段导航+学情画像
           药丸占满，这里收进悬浮面板底部（点「学情 6/7」两步可达）；
           桌面端仍走头部按钮，不重复。
           2026-11-05 二次调整：从滚动层里挪出来钉在面板底部——之前它在滚动层末尾，
           静止时整颗溶进底缘渐隐带里，用户以为按钮没了（本次反馈）；钉死后永远可见，
           滚动层里只剩清单本身，配合渐隐带也不会再出现半颗按钮 -->
      <button type="button" class="panel__clear" @click="doReset">开始新规划</button>
    </div>
  </aside>
</template>

<script setup lang="ts">
import type { LiveField, useGoalLive } from '@/views/learner/useGoalLive';

defineProps<{
  live: ReturnType<typeof useGoalLive>;
  panelExpanded: boolean;
  panelOpen: boolean;
  togglePanel: () => void;
  stageLabel: string;
  doneFields: LiveField[];
  defaultFields: LiveField[];
  todoFields: LiveField[];
  todoHeadLabel: string;
  doReset: () => void;
}>();
</script>
