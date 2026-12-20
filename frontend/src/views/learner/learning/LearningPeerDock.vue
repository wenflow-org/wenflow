<template>
  <!-- 伴学浮窗：问流伴学（平台蓝，独立于导师对话）；不占主对话区，可回复、可收起成悬浮球 -->
  <div v-if="peerOpen" class="peer-backdrop" aria-hidden="true" @click="emit('minimize')"></div>
  <Transition name="peer-pop">
    <div v-if="peerOpen" class="peerdock" role="dialog" aria-label="问流伴学" aria-live="polite">
      <div class="peerdock__head">
        <span class="peerdock__avatar" aria-hidden="true">
          <svg class="peerdock__avatar-icon" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5Z"/>
          </svg>
        </span>
        <div class="peerdock__title">
          <span class="peerdock__name">
            <strong>问流伴学</strong>
          </span>
          <span class="peerdock__status">
            <i class="peerdock__status-dot"></i>
            <!-- 文案必须包一层自己的元素（2026-12-05 课堂走查）：这一行是 flex 容器，
                 `text-overflow: ellipsis` 只对「块级容器自己的行内内容」生效，对 flex 里的
                 匿名文本节点不生效——所以副标题一直是硬裁掉的（「…类比迁」末尾被切），
                 既不折行也没有省略号。给文字一个 span 才接得住 ellipsis。 -->
            <span class="peerdock__status-text">{{ peerHeadline }}</span>
          </span>
        </div>
        <!-- 关闭键换成 ×（2026-12-05 课堂走查）：原来只有一根横线「−」，看起来是装饰而不是
             关闭入口，学生的判断是「这个窗没有关闭按钮，只能一直贴在右下角」——而它其实真的会关。
             语义不变（minimizePeer 收起整窗、留悬浮球当入口），只是把图标换成无歧义的 ×。 -->
        <button type="button" class="peerdock__min" title="关闭" aria-label="关闭伴学窗" @click="emit('minimize')">
          <svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" d="M6 6l12 12M18 6L6 18"/></svg>
        </button>
      </div>
      <div :ref="registerScrollEl" class="peerdock__scroll">
        <div v-if="!peerItems.length && !peerSending" class="peerdock__empty">
          可以问我
        </div>
        <div v-for="(p, i) in peerItems" :key="i" class="peerdock__msg" :class="`peerdock__msg--${p.role}`">
          <div class="peerdock__bubble" v-html="formatMessage(p.text)"></div>
          <template v-if="p.role === 'peer'">
            <div v-if="p.followUps?.length" class="peerdock__follows">
              <button
                v-for="(q, qi) in p.followUps"
                :key="qi"
                type="button"
                class="peerdock__follow"
                :disabled="peerSending"
                @click="emit('send-direct', q)"
              >{{ q }}</button>
            </div>
          </template>
        </div>
        <div v-if="peerSending" class="peerdock__msg peerdock__msg--peer">
          <div class="peerdock__bubble peerdock__bubble--typing"><i></i><i></i><i></i></div>
        </div>
      </div>
      <!-- 输入条与主界面同形（2026-11-06 走查）：原来是外挂一颗咖啡色椭圆「发送」文字钮，
           现在发送键内嵌在输入框右端，圆形成一颗图标钮 -->
      <div class="peerdock__input">
        <input
          v-model="peerInput"
          type="text"
          maxlength="500"
          placeholder="输入你的问题…"
          @keydown.enter.exact.prevent="emit('send')"
        />
        <button
          type="button"
          class="peerdock__send"
          :disabled="!peerInput.trim() || peerSending"
          aria-label="发送"
          title="发送"
          @click="emit('send')"
        >
          <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path fill="currentColor" d="M3 20v-6l8-2-8-2V4l19 8z"/></svg>
        </button>
      </div>
    </div>
  </Transition>
  <!-- 伴学入口常驻（2026-12-04 外部深测 P2-9）：此前只有「伴学已推过消息」才挂 FAB，
       续学会话里学员想主动问一次却找不到入口。dock 自带空态引导，可以随时打开。 -->
  <button
    v-if="!peerOpen && sessionActive && !completed"
    type="button"
    class="peerfab"
    :class="{ 'peerfab--quiz': checkpointActive, 'peerfab--gate': settleActive, 'peerfab--ready': readyActive }"
    aria-label="打开问流伴学"
    @click="emit('open')"
  >
    <svg class="peerfab__icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5Z"/>
    </svg>
    <span class="peerfab__label" aria-hidden="true">伴学</span>
    <i v-if="peerUnread" class="peerfab__dot"></i>
    <span v-if="peerUnread" class="peerfab__hint" role="status">伴学有新消息</span>
  </button>
</template>

<script setup lang="ts">
import type { PeerChatItem } from '@/views/learner/usePeerAssistant';

defineProps<{
  peerOpen: boolean;
  peerItems: PeerChatItem[];
  peerSending: boolean;
  peerHeadline: string;
  peerUnread: boolean;
  sessionActive: boolean;
  completed: boolean;
  checkpointActive: boolean;
  settleActive: boolean;
  readyActive: boolean;
  formatMessage: (text: string) => string;
  registerScrollEl: (el: unknown) => void;
}>();

const peerInput = defineModel<string>('peerInput', { required: true });

const emit = defineEmits<{
  (e: 'minimize'): void;
  (e: 'open'): void;
  (e: 'send'): void;
  (e: 'send-direct', text: string): void;
}>();
</script>

<style scoped>
/* 2026-12-20 P2（r2）：641–1023 时 `.peer-backdrop`（z-index 78，半透明蒙层）原本压在
   `.learn .peerdock`（z-index 60；只有 ≤640 档才改 80）之上——浮窗被 45% 蒙层盖住，
   既显得「背景偏透、下面内容透出来」，点浮窗任何位置还会命中蒙层直接关窗。
   这里只把 641–1023 的浮窗抬到蒙层（78）之上，蒙层仍负责遮住页面内容；不透明度/圆角/
   阴影/尺寸/交互全不动（1440 与 ≤640 原状，浮窗本身一直是 opaque var(--surface)）。
   `.peerdock.peerdock` 提高一级特异性，压过页面懒加载样式里同权重的 `.learn .peerdock`。 */
@media (min-width: 641px) and (max-width: 1023px) {
  .peerdock.peerdock { z-index: 80; }
}
</style>
