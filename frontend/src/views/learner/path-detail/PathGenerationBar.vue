<template>
  <!-- 已下线：内容治理下架。列表已不返回，旧链接/书签直达时明确表态并禁掉开课 -->
  <section v-if="pathOffline" class="genbar card genbar--muted">
    <div class="genbar__text">
      <strong>该学习路径已下线</strong>
      <p>暂不可继续学习，如需恢复请联系管理员。</p>
    </div>
  </section>
  <!-- 生成中/失败横幅：已下线路径只留离线说明，不再叠加「准备中/失败/重试」动作 -->
  <section v-if="!pathOffline && lifecycle && lifecycle.phase !== 'ready'" class="genbar card" :class="`genbar--${lifecycleFailed ? 'failed' : 'working'}`">
    <template v-if="lifecycleFailed">
      <div class="genbar__text">
        <strong>{{ retryCopy.title }}</strong>
        <p><template v-if="canLearn">已就绪的阶段可以继续学习。</template>{{ retryCopy.reason }}</p>
      </div>
      <button type="button" class="btn-primary" :class="{ 'btn-primary--off': retrying }" @click="emit('retry')">
        <span v-if="retrying" class="spinner spinner--sm"></span>
        {{ retrying ? retryCopy.pending : retryCopy.action }}
      </button>
    </template>
    <template v-else>
      <span class="spinner"></span>
      <div class="genbar__text">
        <strong>{{ genProgress?.primary }}</strong>
        <p>{{ genProgress?.secondary }}</p>
      </div>
    </template>
  </section>

  <!-- KC 降级（2026-12-01）：课程可上，但图谱/复习/证据密度不完整。与生成中横幅互斥，
       避免同一屏两条“准备中/失败”提示打架。
       HOME-03（2027-01-01）：已下线路径不可开课，图谱补全按钮已无意义且与「已下线」自相矛盾 → 隐藏。 -->
  <section
    v-if="!pathOffline && kcDegraded && (!lifecycle || lifecycle.phase === 'ready')"
    class="genbar card genbar--muted"
    role="status"
  >
    <div class="genbar__text">
      <strong>知识图谱尚未完整生成</strong>
      <p>课程已可学习，知识点关联还在补全，不影响已完成的内容。</p>
    </div>
    <button
      type="button"
      class="btn-ghost"
      :disabled="kcRetrying"
      @click="emit('retry-kc')"
    >
      <span v-if="kcRetrying" class="spinner spinner--sm"></span>
      {{ kcRetrying ? '正在补全…' : '补全知识图谱' }}
    </button>
  </section>
  <!-- 渐进式路径横幅已移除：lifecycle.progressive/designedStages/totalPathStages
     不在 GenerationLifecycleDTO（api/learning.ts:20-33）中，normalizeGenerationLifecycle
     从不产出，原分支为不可达死代码（2026-09-25 清理） -->
</template>

<script setup lang="ts">
import type { GenerationLifecycleDTO } from '@/api/learning';

defineProps<{
  pathOffline: boolean;
  lifecycle: GenerationLifecycleDTO | null;
  lifecycleFailed: boolean | null;
  retryCopy: { title: string; reason: string; action: string; pending: string };
  canLearn: boolean;
  retrying: boolean;
  genProgress: { primary: string; secondary: string } | null;
  kcDegraded: boolean;
  kcRetrying: boolean;
}>();

const emit = defineEmits<{
  (e: 'retry'): void;
  (e: 'retry-kc'): void;
}>();
</script>
