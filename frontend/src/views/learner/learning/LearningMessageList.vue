<template>
  <!-- 2026-11-25 学生端减法：顶部常驻的 3 个知识点胶囊撤除。
       知识点入口保留在页头右侧「知识点 N/M」浮窗里，首屏只留开场白。 -->
  <!-- 消息空态（批20）：开场卡收起或会话被清空时不再是纯白滚动区 -->
  <div v-if="!msgs.length" class="tutor__empty">
    <strong>准备开始</strong>
  </div>
  <template v-for="(m, mi) in msgs" :key="m.id">
    <div v-if="m.role === 'user'" :data-msg-id="m.id" class="msg msg--user" :class="{ 'msg--editing': editingMsgId === m.id, 'msg--pulse': highlightedMsgId === m.id }">
      <!-- 编辑态：textarea 替换气泡 -->
      <div v-if="editingMsgId === m.id" class="msg__edit">
        <textarea
          v-model="editingText"
          class="msg__edit-input"
          rows="2"
          maxlength="800"
          @keydown.enter.exact.prevent="emit('save-edit', m)"
          @keydown.esc="emit('cancel-edit')"
        ></textarea>
        <div class="msg__edit-actions">
          <span class="msg__edit-hint">原消息保留，作为新一轮发送</span>
          <span class="msg__edit-save" role="button" tabindex="0" @click="emit('save-edit', m)" @keydown.enter="emit('save-edit', m)" @keydown.space.prevent="emit('save-edit', m)">修正后重发</span>
          <span class="msg__edit-cancel" role="button" tabindex="0" @click="emit('cancel-edit')" @keydown.enter="emit('cancel-edit')" @keydown.space.prevent="emit('cancel-edit')">取消</span>
        </div>
      </div>
      <template v-else>
        <!-- 用户随消息发的图片（视觉通道）：缩略图行贴右（与气泡同侧），点击放大
             （复用教学配图的 visualmodal 放大层）；加载失败显示占位，不静默烂掉 -->
        <div v-if="m.images && m.images.length" class="msg__visuals msg__visuals--user">
          <template v-for="(img, ii) in m.images" :key="ii">
            <button
              v-if="!isImgBroken(m.id, ii)"
              type="button"
              class="msg__pic"
              :aria-label="`放大查看图片${ii + 1}`"
              @click="emit('open-visual-zoom', img)"
            >
              <img :src="img.url" alt="我发送的图片" loading="lazy" referrerpolicy="no-referrer" @error="emit('mark-img-broken', m.id, ii)" />
            </button>
            <span v-else class="msg__pic-broken" role="img" aria-label="图片加载失败">图片加载失败</span>
          </template>
        </div>
        <!-- 只发图不打字：text 允许为空，此时不再渲染空蓝泡 -->
        <div v-if="m.text" class="msg__bubble">{{ m.text }}</div>
      </template>
      <!-- 单条时间戳撤除（2026-11-06 走查），meta 行只在有编辑入口时存在 -->
      <div v-if="canEditMessage(m)" class="msg__meta">
        <!-- 编辑入口归 meta 行（与 AI 操作条同一语言）：不再悬浮在气泡外遮字 -->
        <button
          type="button"
          class="msg__edit-btn"
          title="修正后重发"
          aria-label="修正后重发这条消息"
          @click="emit('start-edit', m)"
        ><svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path fill="currentColor" d="M3 17.25V21h3.75L17.8 9.94l-3.75-3.75L3 17.25zM20.71 7.04a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"/></svg></button>
      </div>
    </div>
    <div v-else :data-msg-id="m.id" class="msg msg--ai" :class="{ 'msg--pulse': highlightedMsgId === m.id }">
      <!-- AI 头像撤除（2026-11-06 走查）：30px 圆 + 10px gap 把气泡整体右推 40px，
           而下方的卡点标签 / 本回合提示 / 小测卡都贴最左——左侧出现三条不同的边界线。
           去掉头像后气泡与它们共用同一条左缘（与目标规划页同口径）。 -->
      <div class="msg__content msg__content--actions"
        @mouseenter="emit('bubble-enter', m.id || '')"
        @mouseleave="emit('bubble-leave')"
      >
        <div class="msg__bubble msg__bubble--html msg__bubble--relative" v-html="htmlFor(m)" @click="emit('code-copy', $event)"></div>
        <!-- 本课材料卡（2026-11-27）：短靶子（≤320 字）直接亮出；长材料在开场默认折叠，避免信息墙压垮首屏，进入正文后完整常驻左栏。
             2026-12-05 走查：宽屏左栏已经常驻「本课材料」，气泡里再贴一遍同一段（而且还被
             deferMaterialForBoard 截成「…（其余内容课上继续展开）」）就成了同屏两份、且两份
             还不一致。左栏在显示材料时这里整块不出，材料只以一个地方为准。 -->
        <template v-if="mi === 0 && openingMaterial && !railShowsMaterial">
          <div v-if="isShortOpeningMaterial || openingMaterialExpanded" class="msg__material">
            <div class="msg__material-head">
              <span>{{ openingMaterial.title || '本课材料' }}</span>
              <button
                v-if="!isShortOpeningMaterial"
                type="button"
                class="msg__material-collapse"
                @click="openingMaterialExpanded = false"
              >收起</button>
            </div>
            <div
              class="msg__material-scroll"
              :tabindex="isLongOpeningMaterial ? 0 : undefined"
              :role="isLongOpeningMaterial ? 'region' : undefined"
              :aria-label="isLongOpeningMaterial ? `${openingMaterial.title || '本课材料'}正文，可滚动阅读` : undefined"
            >
              <pre class="msg__material-body">{{ openingMaterial.text }}</pre>
            </div>
          </div>
          <button
            v-else
            type="button"
            class="msg__material-toggle"
            @click="openingMaterialExpanded = true"
          >展开查看本节完整材料</button>
        </template>
        <!-- 教学配图（owner 口径：图片是一种特殊的文字）——由老师给的一段文字生成，内联在回复里；
             文本仍自洽：不看图也能继续。 -->
        <div v-if="m.images && m.images.length" class="msg__visuals">
          <figure v-for="(img, ii) in m.images" :key="ii" class="msg__visual">
            <button type="button" class="msg__visual-btn" :aria-label="`放大查看${img.caption || '教学配图'}`" @click="emit('open-visual-zoom', img)">
              <img :src="img.url" :alt="img.caption || '教学配图'" loading="lazy" referrerpolicy="no-referrer" />
            </button>
            <figcaption v-if="img.caption">{{ img.caption }}</figcaption>
          </figure>
        </div>
        <!-- 课堂结构图（2026-09-27 双通道重构）——老师给的 mermaid 源码，前端确定性渲染；
             图内中文标签就是教学信息，文本仍自洽（不看图也能继续）。 -->
        <TeachingDiagram
          v-for="(d, di) in m.diagrams"
          :key="'d' + di"
          :code="d.code"
          :caption="d.caption"
        />
        <!-- 位置线图（Scope B）：非板书图直接内联；板书图在宽屏下固定走左栏，
             手机/窄屏内联位置收成轻量入口卡（点击开全屏弹层完整查看，避免 316px 气泡裁切 583px 白板）。 -->
        <TeachingFigure
          v-for="(f, fi) in inlineFigures(m, mi).filter((item) => !item.board)"
          :key="'f' + fi"
          :figure="f"
          :focus-segment="null"
        />
        <button
          v-if="inlineFigures(m, mi).some((item) => item.board)"
          type="button"
          class="board-inline board-inline-card"
          @click="emit('open-board')"
        >
          <span class="board-inline-card__badge">本课板书</span>
          <span class="board-inline-card__title">{{ currentSegmentTitle || inlineFigures(m, mi).find((item) => item.board)?.caption || '查看结构板书' }}</span>
          <span class="board-inline-card__cta">打开完整板书 ›</span>
        </button>
        <!-- 教师补充材料卡片（批次 E）：主线之外的公开网络资料，点开看原文窗口 -->
        <button
          v-if="m.supplement?.materialId"
          type="button"
          class="msg__supplement"
          @click="emit('open-supplement', m.supplement)"
        >
          <span class="msg__supplement-tag">补充资料</span>
          <span class="msg__supplement-title">{{ m.supplement.title }}</span>
          <span class="msg__supplement-topic">关于「{{ m.supplement.topic }}」</span>
          <!-- 发布时间（切口④）：Provider 给了才显示，抓取时间不冒充发布时间 -->
          <span v-if="m.supplement.publishedAt" class="msg__supplement-topic">发布于 {{ supplementPublishedLabel(m.supplement.publishedAt) }}</span>
        </button>
        <!-- streaming 复用为「不可重答」口径：MessageActions 以 streaming 隐藏「再回答一次」，
             非最后一条 AI 消息一律不可重答（追加语义下只在最新一轮回复上开放） -->
        <MessageActions
          :show="hoveredMsgId === m.id"
          :streaming="((typing || checkpointStreaming) && streamingBubbleIndex === mi) || mi !== lastAiIndex"
          :copy-handler="() => copyHandler(m.text)"
          @regenerate="emit('regenerate', m)"
          @feedback="(up) => emit('feedback', m, up)"
        />
        <span v-if="confusionDeltas[mi]?.length" class="msg__chip msg__chip--confuse">
          <svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true"><path fill="currentColor" d="M13 2 4 14h6l-1 8 9-12h-6l1-8z"/></svg>
          发现卡点：「{{ confusionDeltas[mi]?.join('、') }}」
        </span>
        <!-- 单条时间戳撤除（2026-11-06 走查）：「问流导师 · 17:54」每句底下一行、
             白吃 ~28px，把相邻气泡越推越远。meta 行只留真正可操作的东西（失败重试）。 -->
        <div v-if="m.failed" class="msg__meta">
          <button
            type="button"
            class="msg__retry"
            :disabled="typing || finalizing"
            @click="emit('retry-last')"
          >重试</button>
        </div>
      </div>
    </div>
  </template>
</template>

<script setup lang="ts">
import MessageActions from '@/components/chat/MessageActions.vue';
import TeachingDiagram from '@/components/TeachingDiagram.vue';
import TeachingFigure from '@/components/TeachingFigure.vue';
import type { ChatMsg, ChatSupplement, TeachingFigure as TeachingFigurePayload } from '@/views/learner/learningChat';

type InlineFigure = TeachingFigurePayload & { board?: boolean; caption?: string | null };

defineProps<{
  msgs: ChatMsg[];
  editingMsgId: string | null;
  highlightedMsgId: string | null;
  hoveredMsgId: string | null;
  openingMaterial: { title?: string; text: string } | null;
  railShowsMaterial: boolean;
  isShortOpeningMaterial: boolean;
  isLongOpeningMaterial: boolean;
  currentSegmentTitle: string;
  typing: boolean;
  checkpointStreaming: boolean;
  streamingBubbleIndex: number;
  lastAiIndex: number;
  finalizing: boolean;
  confusionDeltas: string[][];
  canEditMessage: (m: ChatMsg) => boolean;
  isImgBroken: (id: string | undefined, index: number) => boolean;
  htmlFor: (m: ChatMsg) => string;
  inlineFigures: (m: ChatMsg, index: number) => InlineFigure[];
  supplementPublishedLabel: (value: string) => string;
}>();

const editingText = defineModel<string>('editingText', { required: true });
const openingMaterialExpanded = defineModel<boolean>('openingMaterialExpanded', { required: true });

const emit = defineEmits<{
  (e: 'start-edit', m: ChatMsg): void;
  (e: 'save-edit', m: ChatMsg): void;
  (e: 'cancel-edit'): void;
  (e: 'open-visual-zoom', img: { url: string; caption?: string | null }): void;
  (e: 'mark-img-broken', id: string | undefined, index: number): void;
  (e: 'bubble-enter', id: string): void;
  (e: 'bubble-leave'): void;
  (e: 'code-copy', event: MouseEvent): void;
  (e: 'open-board'): void;
  (e: 'open-supplement', supplement: ChatSupplement): void;
  (e: 'copy-message', text: string): void;
  (e: 'regenerate', m: ChatMsg): void;
  (e: 'feedback', m: ChatMsg, up: boolean): void;
  (e: 'retry-last'): void;
}>();

function copyHandler(text: string): boolean {
  emit('copy-message', text);
  return true;
}
</script>
