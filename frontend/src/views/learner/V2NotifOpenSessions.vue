<template>
  <div v-if="sessions.length" class="ncs">
    <div v-if="current.length" class="nc__section">
      <div class="nc__section-label">可继续的课堂</div>
      <button
        v-for="s in visibleCurrent"
        :key="s.sessionId"
        type="button"
        class="nc__task nc__task--link"
        :disabled="openingId === s.sessionId"
        :aria-label="'继续课堂：' + (s.topic || s.subject || '未命名课堂')"
        @click="openSession(s)"
      >
        <div class="nc__task-content">
          <div class="nc__task-row">
            <strong>{{ s.topic || s.subject || '未命名课堂' }}</strong>
            <span class="nc__session-status" :class="'nc__session-status--' + sessionStatusTone(s.status)">{{ openSessionStatus(s) }}</span>
          </div>
          <span class="nc__task-detail">{{ sessionDetail(s) }}</span>
        </div>
        <span class="nc__task-go" aria-hidden="true">›</span>
      </button>
      <button v-if="extraCurrent > 0" type="button" class="nc__more nc__more--wide" @click="showAllCurrent = true">
        展开其余 {{ extraCurrent }} 条可继续的课堂
      </button>
    </div>

    <div v-if="timedOut.length" class="nc__section" :class="{ 'nc__section--border': current.length }">
      <div class="nc__section-head">
        <div class="nc__section-label">最近的课堂 · 已超时 {{ timedOut.length }} 条</div>
        <button type="button" class="nc__more nc__toggle" :aria-expanded="timeoutExpanded" @click="toggleTimeout">
          {{ timeoutExpanded ? '收起' : '展开' }}
        </button>
      </div>
      <template v-if="timeoutExpanded">
        <button
          v-for="s in timedOut"
          :key="s.sessionId"
          type="button"
          class="nc__task nc__task--link"
          :disabled="openingId === s.sessionId"
          :aria-label="'继续课堂：' + (s.topic || s.subject || '未命名课堂')"
          @click="openSession(s)"
        >
          <div class="nc__task-content">
            <div class="nc__task-row">
              <strong>{{ s.topic || s.subject || '未命名课堂' }}</strong>
              <span class="nc__session-status" :class="'nc__session-status--' + sessionStatusTone(s.status)">{{ openSessionStatus(s) }}</span>
            </div>
            <span class="nc__task-detail">{{ sessionDetail(s) }}</span>
          </div>
          <span class="nc__task-go" aria-hidden="true">›</span>
        </button>
      </template>
    </div>

    <div class="nc__section-foot">
      <router-link to="/user/learning-history" class="nc__all-links">查看全部课堂 ›</router-link>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import { useRouter } from 'vue-router';
import { aiTeachingAPI, type ActiveSessionInfo } from '@/api/aiTeaching';
import { toast } from '@/utils/toast';
import { teachingSessionStatusLabel } from '@/utils/teachingSessionStatus';
import { sessionDetail } from './v2NotifCenter.helpers';

const props = defineProps<{ sessions: ActiveSessionInfo[] }>();
const emit = defineEmits<{ (e: 'close'): void }>();
const router = useRouter();

/** 可继续（进行中/已暂停/旧数据未知状态）先露 3 条；已超时另成一档 */
const OPEN_LIMIT = 3;
const showAllCurrent = ref(false);
const openingId = ref('');
const timeoutOverride = ref<boolean | null>(null);

function isTimeout(s: ActiveSessionInfo): boolean {
  return String(s.status || '').toLowerCase() === 'timeout';
}
const current = computed(() => props.sessions.filter((s) => !isTimeout(s)));
const timedOut = computed(() => props.sessions.filter(isTimeout));
const visibleCurrent = computed(() => (showAllCurrent.value ? current.value : current.value.slice(0, OPEN_LIMIT)));
const extraCurrent = computed(() => current.value.length - visibleCurrent.value.length);
/** 已超时 ≤2 条时默认展开（少量时不藏），更多时默认折叠，避免把运行中/已完成挤出首屏 */
const timeoutExpanded = computed(() => timeoutOverride.value ?? timedOut.value.length <= 2);
function toggleTimeout(): void {
  timeoutOverride.value = !timeoutExpanded.value;
}

/** 状态徽章文案：只认服务端 status（与学习历史/后台同一字典） */
function openSessionStatus(s: ActiveSessionInfo): string {
  return teachingSessionStatusLabel(s.status) || '状态未知';
}
/** 状态徽章色调（仅视觉分组，不改词）：进行中蓝 / 已暂停琥珀 / 已超时红 / 其它中性 */
function sessionStatusTone(status?: string): 'active' | 'paused' | 'timeout' | 'muted' {
  const key = String(status || '').toLowerCase();
  if (key === 'active' || key === 'in_progress') return 'active';
  if (key === 'paused') return 'paused';
  if (key === 'timeout') return 'timeout';
  return 'muted';
}

/**
 * 进入课堂：活跃会话接口只给 sessionId，学习页以 taskId 寻址（/learn/:taskId）。
 * 点击时按需取会话详情解析 taskId（一次点击一次小请求）；解析不到就落到学习历史，
 * 不把用户留在「点了没反应」的死行上。
 */
async function openSession(s: ActiveSessionInfo): Promise<void> {
  if (openingId.value) return;
  openingId.value = s.sessionId;
  try {
    let taskId: string | undefined;
    if (typeof aiTeachingAPI.getSessionDetail === 'function') {
      const detail = await aiTeachingAPI.getSessionDetail(s.sessionId);
      taskId = detail?.taskId || undefined;
    }
    emit('close');
    await router.push(taskId ? '/learn/' + taskId : '/user/learning-history');
  } catch {
    toast.error('无法打开课堂，请稍后重试');
  } finally {
    openingId.value = '';
  }
}
</script>

<style scoped>
.ncs { min-width: 0; }
.nc__section { padding: 10px 8px; }
.nc__section--border { border-top: 1px solid var(--line); }
.nc__section-label {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 2px 6px 6px;
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 800;
  letter-spacing: 0.04em;
  color: var(--faint);
}
.nc__section-head { display: flex; align-items: center; justify-content: space-between; gap: var(--wf-space-2); }
.nc__toggle { flex: none; }
/* 全部课堂出口：做成带分隔线的整行底栏（ACC-03 二次优化）。
   原先是右对齐孤行，正好落在「最近的课堂 … 展开」下方，读起来像属于已超时分组，
   且 390 下该行左侧空出约 250px。整行底栏让它明确收束在课堂分组末尾。 */
.nc__section-foot {
  display: flex;
  justify-content: center;
  margin-top: 2px;
  padding: 4px 8px;
  border-top: 1px solid var(--line);
}
.nc__all-links {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 2px;
  width: 100%;
  min-height: 36px;
  padding: 0 8px;
  border-radius: var(--wf-radius-md);
  font-size: calc(12.5px * var(--mk-fs-scale));
  font-weight: 700;
  color: var(--blue-deep);
  text-decoration: none;
  transition: background var(--wf-duration-fast, 120ms) ease;
}
.nc__all-links:hover { text-decoration: none; background: color-mix(in srgb, var(--blue) 7%, transparent); }
.nc__all-links:focus-visible { outline: 2px solid var(--blue); outline-offset: -2px; }

/* 行按钮：整行可点，按下态与焦点环齐备 */
.nc__task {
  display: flex;
  gap: 10px;
  width: 100%;
  padding: 9px 8px;
  border: 0;
  border-radius: var(--wf-radius-lg);
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  align-items: center;
  cursor: pointer;
  transition: background var(--wf-duration-fast, 120ms) ease;
}
.nc__task:hover { background: color-mix(in srgb, var(--ink) 5%, transparent); }
.nc__task:disabled { opacity: 0.6; cursor: progress; }
.nc__task:focus-visible { outline: 2px solid var(--blue); outline-offset: -2px; }
.nc__task-content { position: relative; flex: 1; min-width: 0; display: grid; gap: 2px; }
.nc__task-row { display: flex; align-items: center; gap: var(--wf-space-2); min-width: 0; }
.nc__task-row strong { font-size: calc(13px * var(--mk-fs-scale)); font-weight: 700; color: var(--ink); }
.nc__task-detail { font-size: calc(12px * var(--mk-fs-scale)); color: var(--muted); }
.nc__task-go { flex: none; font-size: calc(15px * var(--mk-fs-scale)); line-height: 1.2; color: var(--faint); }
.nc__task:hover .nc__task-go { color: var(--blue-deep); }

/* 课堂状态徽章（与学习历史/后台教学会话同一套词） */
.nc__session-status {
  flex: none;
  margin-left: auto;
  font-size: calc(11.5px * var(--mk-fs-scale));
  font-weight: 700;
  line-height: 1.5;
  padding: 1px 8px;
  border-radius: var(--wf-radius-pill);
  border: 1px solid var(--line);
  color: var(--muted);
  background: var(--surface);
  white-space: nowrap;
}
.nc__session-status--active { color: var(--blue-deep); border-color: color-mix(in srgb, var(--blue) 38%, var(--line)); background: color-mix(in srgb, var(--blue) 9%, transparent); }
.nc__session-status--paused { color: var(--amber-ink); border-color: color-mix(in srgb, var(--amber) 42%, var(--line)); background: color-mix(in srgb, var(--amber) 10%, transparent); }
.nc__session-status--timeout { color: var(--red-ink); border-color: color-mix(in srgb, var(--red) 42%, var(--line)); background: color-mix(in srgb, var(--red) 9%, transparent); }

.nc__more {
  border: 0;
  background: transparent;
  color: var(--blue-deep);
  font: inherit;
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 700;
  cursor: pointer;
  padding: 4px 6px;
  min-height: 36px;
  border-radius: var(--wf-radius-sm);
  transition: background var(--wf-duration-fast, 120ms) ease;
}
.nc__more:hover { background: color-mix(in srgb, var(--blue) 8%, transparent); }
.nc__more--wide { margin: 2px 6px 0; min-height: 36px; }

@media (max-width: 640px) {
  .nc__task-row { flex-wrap: wrap; row-gap: 2px; }
}
@media (max-width: 1100px) {
  .nc__more, .nc__all-links { min-height: 44px; }
}
[data-theme='dark'] .nc__task:hover { background: color-mix(in srgb, var(--ink) 6%, transparent); }
[data-theme='dark'] .nc__more:hover { background: color-mix(in srgb, var(--blue) 14%, transparent); }
</style>
