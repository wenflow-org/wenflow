<template>
  <div class="fdp">
    <!-- 漂移报告 -->
    <details class="mk-card fdp__box" open>
      <summary class="mk-card__head mk-section__summary">
        <span class="mk-card__title">不一致报告</span>
        <!-- 卡头读数随状态给（2026-11-02 评审）：原先恒显「文件与线上不一致」，与卡片正中的
             「✓ 无不一致」在同一屏里互相打架——一句说的是这一分区查的是什么，另一句说的是
             这次查出来什么，两句得像同一个人说的 -->
        <span
          class="mk-card__meta"
          :title="'文件 = 编排 YAML 的声明，线上 = 数据库里的生效值，逐项比对。出现不一致时每条会带「打开编排文件」入口：到字段路由页改 YAML 后点「同步到 DB」。'"
        >{{ driftMeta }}</span>
      </summary>
      <div v-if="driftLoading" class="fdp__loading"><MkLoading text="不一致检测中…" inline /></div>
      <MkEmptyState
        v-else-if="driftFailed"
        tone="error"
        title="不一致检测失败"
        description="无法连接字段路由服务，请稍后重试。"
        action-text="重试"
        compact
        @action="loadDrift"
      />
      <!-- 一致（正向后空态）：原型 .empty 词表，图标 + 结论 -->
      <!-- 2026-11-11（困惑测试 #65）：「文件 / 线上」这对词此前零解释，出现不一致时去哪改也没说。 -->
      <MkEmptyState
        v-else-if="drift.items.length === 0"
        title="无不一致"
        description="逐项比对一致。"
        compact
      />
      <template v-else>
        <ul class="fdp__drift-list">
          <li v-for="(d, i) in drift.items" :key="i" class="fdp__drift-item">
            <span class="mk-badge mk-badge--warn fdp__drift-kind">{{ kindLabel(d.kind) }}</span>
            <span class="mono fdp__drift-key">{{ d.key }}</span>
            <span class="fdp__drift-field">{{ d.field }}</span>
            <span class="fdp__drift-val fdp__drift-val--seed">声明=<span class="mono">{{ stringify(d.seedValue) }}</span></span>
            <span class="fdp__drift-val fdp__drift-val--db">数据库=<span class="mono">{{ stringify(d.dbValue) }}</span></span>
            <button type="button" class="mk-link fdp__drift-act" @click="emit('open-orchestration')">打开编排文件</button>
          </li>
        </ul>
        <p v-if="drift.totalDriftCount > drift.items.length" class="mk-card__note">（共 {{ drift.totalDriftCount }} 项，当前筛选显示 {{ drift.items.length }}）</p>
      </template>
    </details>

    <!-- 审计 -->
    <details class="mk-card fdp__box">
      <summary class="mk-card__head mk-section__summary">
        <span class="mk-card__title">最近变更</span>
        <span v-if="changes.length" class="mk-card__meta">{{ changes.length }} 条</span>
      </summary>
      <MkLoading v-if="changesLoading && !changes.length" inline text="读取变更记录…" />
      <ul v-else-if="changes.length" class="fdp__changes-list">
        <li v-for="(c, i) in changes" :key="i" class="fdp__change">
          <span class="mk-badge mk-badge--muted fdp__change-kind">{{ changeTypeText(c.changeType) }}</span>
          <span class="fdp__change-target">{{ targetTableText(c.targetTable) }}</span>
          <span class="mono">{{ String(c.targetId || '') }}</span>
          <span class="fdp__change-time mono" :title="changeTimeFull(c.createdAt)">{{ changeTime(c.createdAt) }}</span>
          <span class="fdp__change-actor" :title="actorTitle(c)">{{ actorText(c) }}</span>
        </li>
      </ul>
      <MkEmptyState
        v-else-if="changesFailed"
        tone="error"
        title="变更记录加载失败"
        description="无法连接审计服务，请稍后重试。"
        compact
      />
      <!-- 空态不再挂「刷新」动作（2026-11-02 评审）：空列表里那颗主按钮是整页唯一的强调色块，
           而「刷新」是列表动作、不是空态结论。动作移到下面的列表脚，与「在审计日志看全部」并列。 -->
      <!-- 2026-11-11（困惑测试 #66）：空态原只写「暂无变更记录」，不说是当前阶段、最近 10 条，
           分不清「确实没变更」还是「没接上数据」；来源入口也只在有数据时出现。 -->
      <MkEmptyState
        v-else
        :title="`${scopeLabel}暂无编排 / 路由变更`"
        :description="`显示${props.stage ? '本阶段' : '全平台'}最近 ${CHANGE_LIMIT} 条；变更来自编排文件保存、字段路由修改、孤儿行清理等治理动作。`"
        compact
      />
      <div class="fdp__changes-foot">
        <RouterLink class="mk-link" :to="{ path: '/admin/audit-logs' }">在审计日志看全部</RouterLink>
        <button type="button" class="mk-btn mk-btn--sm" @click="loadChanges">刷新</button>
      </div>
    </details>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { RouterLink } from 'vue-router';
import { adminFieldRoutingsApi } from '@/api/adminApi';
import { TERMS } from './terms';
import MkEmptyState from '@/components/mk/MkEmptyState.vue';
import MkLoading from '@/components/mk/MkLoading.vue';

/** stage 缺省 = 全局口径（2026-11-29 治理上提为一级页签后不再依赖阶段） */
const props = defineProps<{ stage?: string }>();
const emit = defineEmits<{ 'open-orchestration': [] }>();
const scopeLabel = computed(() => (props.stage ? `${props.stage} 阶段` : '全局'));

const drift = ref<{ items: Array<Record<string, unknown>>; totalDriftCount: number }>({ items: [], totalDriftCount: 0 });
const driftLoading = ref(false);
const driftFailed = ref(false);
const changes = ref<Array<Record<string, unknown>>>([]);
const changesLoading = ref(false);
const changesFailed = ref(false);
/** 变更记录窗口：请求参数与空态说明共用（2026-11-11 困惑测试 #66） */
const CHANGE_LIMIT = 10;

/** 不一致报告卡头读数：说清这次查出来的结果（术语仍取 terms.ts 单源）。
    三态与卡体的加载/失败/空态一一对应，不再恒显「文件与线上不一致」。 */
const driftMeta = computed(() => {
  if (driftLoading.value) return '核查中…';
  if (driftFailed.value) return '核查未完成';
  return drift.value.items.length
    ? `${TERMS.driftContractQualified} ${drift.value.items.length} 项`
    : '文件与线上已一致';
});

function stringify(value: unknown) {
  if (value === null || value === undefined) return 'null';
  if (Array.isArray(value) || typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

/* drift kind 中文映射（未知值原样展示） */
const driftKindLabels: Record<string, string> = { contract: '契约', field: '字段', routing: '路由' };
function kindLabel(kind: unknown) {
  return driftKindLabels[String(kind || '')] || String(kind || '');
}

/* 变更动作与对象：后端 changeType / targetTable 是内部枚举与下划线表名，直出运营读不懂 */
const CHANGE_TYPE_LABELS: Record<string, string> = {
  'routing-patch': '修改字段路由',
  'orchestration-save': '保存编排文件',
  'orchestration-prune': '清理孤儿行',
  'field-routing-bootstrap-reconcile': '字段路由对账',
  'health-fix': '健康修复',
  'skill-field-delete': '删除字段',
};
const changeTypeText = (v: unknown) => CHANGE_TYPE_LABELS[String(v || '')] || String(v || '—');
const TARGET_TABLE_LABELS: Record<string, string> = {
  agent_field_routings: '字段路由',
  field_definitions: '字段定义',
  agent_contracts: '字段契约',
  node_config_changes: '配置变更',
};
const targetTableText = (v: unknown) => TARGET_TABLE_LABELS[String(v || '')] || String(v || '');

/* 审计行时间/操作人（审核 #81）：接口逐行带 createdAt/actorId/actorRole/reason。
   时间统一 YYYY-MM-DD HH:mm（全站绝对时间口径；不再用「今天 / M/D」两套写法），
   秒级完整值与原因挂 title；操作人缺省时退回角色或「—」 */
function changeTime(iso: unknown): string {
  const ts = typeof iso === 'string' ? new Date(iso).getTime() : NaN;
  if (!Number.isFinite(ts)) return '—';
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
function changeTimeFull(iso: unknown): string {
  const ts = typeof iso === 'string' ? new Date(iso).getTime() : NaN;
  if (!Number.isFinite(ts)) return '时间未知';
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
function actorText(c: Record<string, unknown>): string {
  const id = c.actorId != null && String(c.actorId).trim() ? String(c.actorId) : '';
  if (id) return id;
  const role = c.actorRole != null && String(c.actorRole).trim() ? String(c.actorRole) : '';
  return role || '—';
}
function actorTitle(c: Record<string, unknown>): string {
  const parts: string[] = [`操作人：${actorText(c)}`];
  if (c.actorRole) parts.push(`角色：${String(c.actorRole)}`);
  if (c.reason) parts.push(`原因：${String(c.reason)}`);
  return parts.join(' · ');
}

async function loadDrift() {
  driftLoading.value = true;
  driftFailed.value = false;
  try {
    const res = await adminFieldRoutingsApi.getDrift(props.stage ? { stage: props.stage } : {});
    drift.value = res.data?.data || { items: [], totalDriftCount: 0 };
  } catch {
    driftFailed.value = true;
    drift.value = { items: [], totalDriftCount: 0 };
  } finally {
    driftLoading.value = false;
  }
}

async function loadChanges() {
  changesLoading.value = true;
  changesFailed.value = false;
  try {
    const c = await adminFieldRoutingsApi.getChanges({
      ...(props.stage ? { stage: props.stage } : {}),
      limit: CHANGE_LIMIT,
    });
    changes.value = Array.isArray(c.data?.data) ? c.data.data : (c.data?.data?.changes || []);
  } catch {
    changesFailed.value = true;
    changes.value = [];
  } finally {
    changesLoading.value = false;
  }
}

defineExpose({ reload: () => Promise.all([loadDrift(), loadChanges()]) });

onMounted(() => {
  void loadDrift();
  void loadChanges();
});

// 切换阶段时刷新（传 stage 时按阶段过滤；全局档 stage 不变则不会触发）
watch(() => props.stage, () => {
  void loadDrift();
  void loadChanges();
});
</script>

<style scoped>
/* 卡皮走全局 .mk-card（原型 .card 201-215）；此处只留本页间距。
   卡头 .mk-card__head 自带 border-bottom，折叠时 summary 即卡底 —— 复位避免双线。 */
.fdp__box { margin-bottom: 12px; }
.fdp__box[open] > .mk-section__summary { border-bottom: 1px solid var(--mk-line); }
.fdp__box:not([open]) > .mk-card__head { border-bottom: 0; }
.fdp__loading { display: flex; justify-content: center; padding: 20px 0; }
.fdp__drift-list { margin: 0; padding: 6px 14px 12px; list-style: none; }
/* 漂移条目：原型 .note--warn 语义（soft 琥珀底 + 圆角，不再自搓描边盒）——原型 .note 438-439 */
.fdp__drift-item {
  display: flex;
  gap: 8px;
  align-items: baseline;
  padding: 8px 12px;
  margin-top: 6px;
  border: 0;
  border-radius: var(--mk-radius-md);
  background: var(--mk-amber-bg);
  font-size: var(--mk-fs-micro);
  flex-wrap: wrap;
}
/* 类别徽章走全局 .mk-badge 胶囊（自搓 pill 已删）；本类只保留行内布局位 */
.fdp__drift-kind { flex-shrink: 0; }
.fdp__drift-key { font-weight: 700; color: var(--mk-ink); }
.fdp__drift-field { color: var(--mk-faint); }
.fdp__drift-val { font-size: var(--mk-fs-micro); min-width: 0; overflow-wrap: anywhere; }
.fdp__drift-val--seed { color: var(--mk-muted); }
.fdp__drift-val--db { color: var(--mk-blue); font-weight: 600; }
.fdp__drift-act { margin-left: auto; font-size: var(--mk-fs-micro); }
.fdp__changes-list { margin: 0; padding: 2px 14px 8px; list-style: none; }
/* 审计行：原型 .rankrow/.vrow 分隔线列表（行间 1px 底线、末行不画，不再逐条描边盒）297-302 */
.fdp__change {
  display: flex;
  align-items: baseline;
  gap: 8px;
  padding: 9px 0;
  border-bottom: 1px solid var(--mk-line);
  font-size: var(--mk-fs-micro);
  flex-wrap: wrap;
}
.fdp__change:last-child { border-bottom: 0; }
.fdp__change-kind { flex-shrink: 0; }
.fdp__change-target { color: var(--mk-muted); }
/* 时间列等宽数字防跳动；操作人弱化，完整原因/角色在 title（审核 #81） */
.fdp__change-time { color: var(--mk-faint); font-variant-numeric: tabular-nums; white-space: nowrap; }
.fdp__change-actor { color: var(--mk-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 220px; }
.fdp__changes-foot { display: flex; align-items: center; justify-content: flex-end; gap: 10px; padding: 4px 14px 12px; }
/* 分区空态收口（2026-11-02 评审）：合计 48px 上下留白 + 46px 图标块让一行结论占掉约 300px，
   在折叠区展开后就是一大片空白。分区内空态只留「一句结论」，留白收到列表行级别。 */
.fdp__box .mk-empty { padding: 18px 16px; }

@media (min-width: 2000px) {
  .fdp__drift-item { font-size: var(--mk-fs-micro); padding: 9px 14px; }
  .fdp__drift-val { font-size: var(--mk-fs-micro); }
  .fdp__change { font-size: var(--mk-fs-micro); padding: 10px 0; }
}

@media (min-width: 2800px) {
  .fdp__drift-item { font-size: var(--mk-fs-micro); padding: 10px 15px; }
  .fdp__drift-val { font-size: var(--mk-fs-micro); }
  .fdp__change { font-size: var(--mk-fs-micro); padding: 11px 0; }
}
</style>
