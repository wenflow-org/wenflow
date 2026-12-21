<script setup lang="ts">
/**
 * A10 课后采纳卡：学习者在课后总结页决定是否把「课堂补充发现」纳入接下来的学习。
 * - 仅在传入 pathId 时挂载（页面侧按 route.query.pathId 门控）；拉取为空 / 失败 / 接口缺失 → 整卡不渲染。
 * - 勾选 pending → 点「纳入接下来的学习」→ learner-accept 成功后才标 accepted（不可重复点）。
 * - 不阻塞页面：所有请求失败都 fail-open，只在卡内给失败提示。
 */
import { ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { toast } from '@/utils/toast';
import EmergentAdoptionList from './EmergentAdoptionList.vue';
import { useEmergentCandidateAdoption } from './useEmergentCandidateAdoption';

const props = defineProps<{ pathId: string }>();
const router = useRouter();
const adoption = useEmergentCandidateAdoption(() => props.pathId, { autoLoad: true });
const { items, pendingItems, acceptedItems, selectedIds, accepting } = adoption;

const notice = ref<'' | 'success' | 'error'>('');
watch(() => props.pathId, () => { notice.value = ''; });

async function acceptSelected() {
  if (accepting.value || !selectedIds.value.length) return;
  notice.value = '';
  const outcome = await adoption.acceptSelected();
  if (outcome.ok && outcome.accepted.length) {
    notice.value = 'success';
    toast.success('已纳入待采用；下次调整学习路径时生效');
  } else {
    notice.value = 'error';
    toast.error('纳入课堂补充发现失败，请稍后再试');
  }
}

/** 跳路径详情并直接尝试打开 AI 诊断（沿用页面既有 ?adjust=ai 入口）。 */
function goAdjustPath() {
  if (!props.pathId) return;
  void router.push({ path: `/learning-path/${props.pathId}`, query: { adjust: 'ai' } });
}
</script>

<template>
  <section v-if="items.length" class="ea-card" aria-labelledby="ea-card-title">
    <header class="ea-card__head">
      <div class="ea-card__intro">
        <p class="ea-card__kicker">课堂补充发现</p>
        <h2 id="ea-card-title" class="ea-card__title">这些发现，要纳入接下来的学习吗？</h2>
        <p class="ea-card__desc">
          课堂里出现、还没纳入本课的新理解或问题。它们只是待验证的线索，是否纳入由你决定；纳入后会在下次调整学习路径时生效。
        </p>
      </div>
      <span v-if="pendingItems.length" class="ea-card__count">{{ pendingItems.length }} 条待决定</span>
    </header>

    <EmergentAdoptionList
      :items="items"
      :selected-ids="selectedIds"
      :disabled="accepting"
      id-prefix="eval-emergent"
      @toggle="adoption.toggle"
    />

    <p v-if="notice === 'success'" class="ea-card__notice ea-card__notice--ok" role="status">
      已纳入待采用；下次调整学习路径时生效
    </p>
    <p v-else-if="notice === 'error'" class="ea-card__notice ea-card__notice--error" role="alert">
      暂时没能纳入，请稍后重试
    </p>
    <p v-else-if="acceptedItems.length" class="ea-card__notice ea-card__notice--muted">
      已纳入待采用的补充发现，会在下次调整学习路径时生效。
    </p>

    <div class="ea-card__actions">
      <button
        v-if="pendingItems.length"
        type="button"
        class="btn-primary ea-card__accept"
        :disabled="!selectedIds.length || accepting"
        @click="acceptSelected"
      >
        <span v-if="accepting" class="spinner spinner--sm" aria-hidden="true"></span>
        {{ accepting ? '正在纳入…' : '纳入接下来的学习' }}
      </button>
      <span v-if="selectedIds.length" class="ea-card__picked">已选 {{ selectedIds.length }} 条</span>
      <button type="button" class="btn-ghost ea-card__path" :disabled="accepting" @click="goAdjustPath">
        去调整学习路径 →
      </button>
    </div>
  </section>
</template>

<style scoped>
.ea-card {
  display: grid;
  gap: var(--wf-space-3);
  margin: 16px 0;
  padding: 18px 20px;
  border: 1px solid color-mix(in srgb, var(--blue) 24%, var(--line));
  border-radius: var(--wf-radius-xl);
  background: var(--surface);
  min-width: 0;
}
.ea-card__head { display: flex; align-items: flex-start; justify-content: space-between; gap: var(--wf-space-3); flex-wrap: wrap; }
.ea-card__intro { min-width: 0; }
.ea-card__kicker {
  margin: 0 0 6px;
  color: var(--blue-deep);
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 700;
  letter-spacing: 0.04em;
}
.ea-card__title { margin: 0; color: var(--ink); font-size: calc(18px * var(--mk-fs-scale)); font-weight: 700; line-height: 1.4; }
.ea-card__desc { margin: 6px 0 0; color: var(--muted); font-size: calc(12.5px * var(--mk-fs-scale)); line-height: 1.65; overflow-wrap: anywhere; }
.ea-card__count {
  flex: none;
  display: inline-flex; align-items: center;
  min-height: 24px; padding: 0 var(--wf-space-2);
  border: 1px solid color-mix(in srgb, var(--blue) 18%, var(--line));
  border-radius: var(--wf-radius-pill);
  background: color-mix(in srgb, var(--blue) 5%, var(--surface));
  color: var(--blue-deep);
  font-size: calc(12px * var(--mk-fs-scale)); font-weight: 600;
  white-space: nowrap;
}
.ea-card__notice { margin: 0; padding: 8px 10px; border-radius: var(--wf-radius-md); font-size: calc(12.5px * var(--mk-fs-scale)); line-height: 1.55; }
.ea-card__notice--ok { color: var(--green-ink, var(--green)); background: color-mix(in srgb, var(--green) 9%, transparent); }
.ea-card__notice--error { color: var(--red-ink, var(--red)); background: color-mix(in srgb, var(--red) 9%, transparent); }
.ea-card__notice--muted { color: var(--muted); background: color-mix(in srgb, var(--blue) 5%, transparent); }
.ea-card__actions { display: flex; align-items: center; flex-wrap: wrap; gap: var(--wf-space-2); }
.ea-card__accept { display: inline-flex; align-items: center; gap: var(--wf-space-1); }
.ea-card__picked { color: var(--muted); font-size: calc(12px * var(--mk-fs-scale)); }
.ea-card__path { margin-left: auto; }
@media (max-width: 640px) {
  .ea-card { padding: 14px 14px 16px; }
  .ea-card__path { margin-left: 0; }
}
</style>
