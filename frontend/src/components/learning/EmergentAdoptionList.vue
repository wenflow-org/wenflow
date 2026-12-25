<script setup lang="ts">
/**
 * A10 课堂补充发现的展示/勾选列表（课后采纳卡与路径调整弹窗共用）。
 * - pending：勾选框 + 待验证；accepted：只读展示「✓ 已纳入待采用」，不再给勾选框（不可重复点）。
 * - 只做展示与选择，不自己发请求；状态与 learner-accept 由 useEmergentCandidateAdoption 管理。
 */
import { computed } from 'vue';
import type { AdoptableEmergentCandidate } from '@/api/aiTeaching';

const props = withDefaults(defineProps<{
  items: AdoptableEmergentCandidate[];
  selectedIds?: string[];
  disabled?: boolean;
  /** 勾选框 id 前缀：同页多个列表并存时避免重复 id */
  idPrefix?: string;
}>(), { selectedIds: () => [], disabled: false, idPrefix: 'emergent' });

const emit = defineEmits<{ (e: 'toggle', candidateId: string): void }>();

const KIND_LABEL: Record<string, string> = { new_knowledge_point: '新知识点', open_question: '开放问题' };

const pending = computed(() => props.items.filter((item) => item.state !== 'accepted'));
const accepted = computed(() => props.items.filter((item) => item.state === 'accepted'));
const ordered = computed(() => [...pending.value, ...accepted.value]);

function kindLabel(kind: string): string {
  return KIND_LABEL[kind] || kind || '';
}

/**
 * R20：claim / quote 来自模型或学习者原话，常带 **加粗** 标记；该列表按纯文本展示，
 * 不把星号原样露给学员。2026-12-24 真人走查：引用（老师原话）同样漏了星号，
 * 「快系统/慢系统」那句在课后补充发现里直接带 ** 显示——引用是证据原文，只收标记不改词。
 */
function plainClaim(text: string): string {
  return String(text || '').replace(/\*\*([^*]+)\*\*/g, '$1');
}

/** 锚点展示口径与候选图谱面板一致：只有 anchorNodeId 非空才算已挂接；未命中的 anchorKc 只作弱提示。 */
function anchorText(item: AdoptableEmergentCandidate): string {
  if (item.anchorNodeId && item.anchorNodeLabel) return `锚点：${item.anchorNodeLabel}`;
  if (item.anchorNodeId) return '已挂接现有概念';
  if (item.anchorKc) return `模型提出锚点：${item.anchorKc}（未匹配现有概念）`;
  return '未挂接现有概念';
}
</script>

<template>
  <div class="eac">
    <ul class="eac__items" :aria-label="pending.length ? '课堂补充发现列表' : '已纳入待采用的补充发现'">
      <li
        v-for="item in ordered"
        :key="item.candidateId"
        class="eac-item"
        :class="item.state === 'accepted' ? 'eac-item--accepted' : 'eac-item--pending'"
        :data-state="item.state"
      >
        <div v-if="item.state === 'accepted'" class="eac-item__head">
          <span class="eac-item__label">{{ item.label }}</span>
          <span class="eac-tag eac-tag--accepted">✓ 已纳入待采用</span>
        </div>
        <label v-else class="eac-item__head eac-item__pick">
          <input
            :id="`${idPrefix}-${item.candidateId}`"
            class="eac-item__checkbox"
            type="checkbox"
            :checked="selectedIds.includes(item.candidateId)"
            :disabled="disabled"
            @change="emit('toggle', item.candidateId)"
          />
          <span class="eac-item__label">{{ item.label }}</span>
          <span class="eac-tag eac-tag--pending">待验证</span>
        </label>
        <p v-if="item.claim" class="eac-item__claim">{{ plainClaim(item.claim) }}</p>
        <blockquote v-if="item.quote" class="eac-item__quote">“{{ plainClaim(item.quote) }}”</blockquote>
        <p class="eac-item__meta">
          <span v-if="kindLabel(item.kind)" class="eac-tag">{{ kindLabel(item.kind) }}</span>
          <span class="eac-item__anchor" :class="{ 'is-loose': !item.anchorNodeId }">{{ anchorText(item) }}</span>
        </p>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.eac { min-width: 0; }
.eac__items { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--wf-space-2); }
.eac-item {
  display: grid;
  gap: var(--wf-space-1);
  min-width: 0;
  padding: var(--wf-space-3);
  border: 1px solid var(--line);
  border-radius: var(--wf-radius-lg);
  background: color-mix(in srgb, var(--surface) 82%, var(--canvas));
}
.eac-item--accepted {
  border-style: dashed;
  border-color: color-mix(in srgb, var(--green) 32%, var(--line));
  background: color-mix(in srgb, var(--green) 5%, var(--surface));
}
.eac-item__head { display: flex; align-items: flex-start; flex-wrap: wrap; gap: var(--wf-space-1) var(--wf-space-2); min-width: 0; }
.eac-item__pick { cursor: pointer; align-items: center; }
.eac-item__checkbox { flex: none; width: 16px; height: 16px; margin: 0; accent-color: var(--blue); cursor: pointer; }
.eac-item__checkbox:focus-visible { outline: 2px solid var(--blue); outline-offset: 2px; }
.eac-item__checkbox:disabled { cursor: default; }
.eac-item__label { min-width: 0; font-size: calc(13.5px * var(--mk-fs-scale)); font-weight: 700; line-height: 1.5; color: var(--ink); overflow-wrap: anywhere; }
.eac-item__claim { margin: 0; font-size: calc(12.5px * var(--mk-fs-scale)); line-height: 1.65; color: var(--muted); overflow-wrap: anywhere; }
.eac-item__quote {
  margin: 0;
  padding: var(--wf-space-1) var(--wf-space-2);
  border-left: 2px solid color-mix(in srgb, var(--blue) 35%, transparent);
  border-radius: var(--wf-radius-xs);
  background: color-mix(in srgb, var(--blue) 5%, transparent);
  color: var(--ink);
  font-size: calc(12.5px * var(--mk-fs-scale));
  line-height: 1.65;
  overflow-wrap: anywhere;
}
.eac-item__meta {
  display: flex; flex-wrap: wrap; align-items: center;
  gap: var(--wf-space-1) var(--wf-space-2);
  margin: 0;
  font-size: calc(12px * var(--mk-fs-scale)); line-height: 1.5; color: var(--muted);
}
.eac-item__anchor { overflow-wrap: anywhere; }
.eac-item__anchor.is-loose { font-style: italic; color: var(--muted); }
.eac-tag {
  display: inline-flex; align-items: center; flex: none;
  padding: 0 var(--wf-space-2);
  border-radius: var(--wf-radius-xs);
  background: var(--wf-bg-muted);
  color: var(--muted);
  font-size: calc(11.5px * var(--mk-fs-scale)); font-weight: 600; line-height: 1.7;
  white-space: nowrap;
}
.eac-tag--pending { border: 1px dashed var(--muted); background: transparent; }
.eac-tag--accepted {
  border: 1px solid color-mix(in srgb, var(--green) 35%, var(--line));
  background: color-mix(in srgb, var(--green) 12%, transparent);
  color: var(--green-ink, var(--green));
}
</style>
