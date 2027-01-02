<template>
  <div class="wfta">
    <!-- 语义角色筛选栏 -->
    <div class="wfta__roles" role="group" aria-label="语义角色高亮">
      <button
        type="button"
        class="wfta__role"
        :class="{ 'is-active': activeRoleId === null }"
        :aria-pressed="activeRoleId === null"
        @click="selectRole(null, '全部')"
      >全部</button>
      <button
        v-for="r in board.roles"
        :key="r.id"
        type="button"
        class="wfta__role"
        :class="[`is-tone-${r.tone || 'neutral'}`, { 'is-active': activeRoleId === r.id }]"
        :aria-pressed="activeRoleId === r.id"
        :data-wf-role="r.id"
        @click="selectRole(r.id, r.label)"
      >{{ r.label }}</button>
    </div>

    <!-- 完整原文/语句块：点击角色只高亮，永不隐藏原文 -->
    <div class="wfta__blocks">
      <div v-for="b in board.blocks" :key="b.id" class="wfta__block">
        <div v-if="b.heading" class="wfta__heading">{{ b.heading }}</div>
        <div class="wfta__segs">
          <span
            v-for="(sg, idx) in b.segments"
            :key="idx"
            class="wfta__seg"
            :class="segmentClass(sg.roleId)"
          >{{ sg.text }}</span>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { InteractiveAnatomyBlock, InteractiveAnatomyRole } from '@/utils/interactiveBoardMath';

const props = defineProps<{
  board: {
    kind: 'text-anatomy';
    title: string;
    roles: InteractiveAnatomyRole[];
    blocks: InteractiveAnatomyBlock[];
  };
}>();

const emit = defineEmits<{ (e: 'interact', summary: string): void }>();

const activeRoleId = ref<string | null>(null);
watch(() => JSON.stringify(props.board), () => { activeRoleId.value = null; });

const roleMap = computed(() => {
  const map: Record<string, InteractiveAnatomyRole> = {};
  for (const r of props.board.roles) map[r.id] = r;
  return map;
});

function selectRole(id: string | null, label: string) {
  activeRoleId.value = activeRoleId.value === id ? null : id;
  emit('interact', `聚焦角色「${activeRoleId.value ? label : '全部'}」`);
}

function segmentClass(roleId?: string): string[] {
  if (!roleId) return activeRoleId.value ? ['is-dim'] : [];
  const role = roleMap.value[roleId];
  const tone = role?.tone || 'neutral';
  if (!activeRoleId.value) return ['is-tagged', `is-tone-${tone}`];
  return activeRoleId.value === roleId ? ['is-tagged', 'is-hit', `is-tone-${tone}`] : ['is-dim'];
}
</script>

<style scoped>
.wfta { display: flex; flex-direction: column; gap: var(--wf-space-2); }
.wfta__roles { display: flex; flex-wrap: wrap; gap: var(--wf-space-2); }
.wfta__role {
  font: inherit; font-size: var(--mk-fs-micro); font-weight: 600; padding: var(--wf-space-1) var(--wf-space-3); border-radius: var(--wf-radius-pill);
  border: 1px solid var(--wf-border); background: var(--wf-surface); color: var(--wf-muted); cursor: pointer;
}
.wfta__role.is-active { box-shadow: 0 0 0 2px var(--wf-accent-soft); color: var(--wf-ink); border-color: var(--wf-accent); }
.wfta__role.is-tone-accent.is-active { background: var(--wf-accent-soft); color: var(--blue-deep); border-color: var(--wf-accent); }
.wfta__role.is-tone-warm.is-active { background: var(--wf-warm-soft); color: var(--wf-warm); border-color: var(--wf-warm); }
.wfta__role.is-tone-ok.is-active { border-color: var(--wf-ok); color: var(--wf-ok); }
.wfta__blocks { display: flex; flex-direction: column; gap: var(--wf-space-2); }
.wfta__block { background: var(--wf-surface); border: 1px solid var(--wf-border); border-radius: var(--wf-radius-lg); padding: var(--wf-space-2) var(--wf-space-3); }
.wfta__heading { font-size: var(--mk-fs-micro); font-weight: 700; color: var(--wf-muted); margin-bottom: var(--wf-space-1); }
.wfta__segs { font-size: var(--mk-fs-body); line-height: 1.85; color: var(--wf-ink); }
.wfta__seg { border-radius: var(--wf-radius-xs); padding: 1px 2px; transition: opacity 140ms ease, background 140ms ease; }
.wfta__seg.is-tagged { padding: 1px 4px; margin: 0 1px; font-weight: 600; }
.wfta__seg.is-tone-accent { background: var(--wf-accent-soft); color: var(--blue-deep); }
.wfta__seg.is-tone-warm { background: var(--wf-warm-soft); color: var(--wf-warm); }
.wfta__seg.is-tone-ok { border-bottom: 2px solid var(--wf-ok); color: var(--wf-ok); }
.wfta__seg.is-tone-neutral { background: var(--wf-surface-2); color: var(--wf-ink); }
.wfta__seg.is-hit { outline: 1.5px solid currentColor; }
.wfta__seg.is-dim { opacity: 0.36; }
</style>
