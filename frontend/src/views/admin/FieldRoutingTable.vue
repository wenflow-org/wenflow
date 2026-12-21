<template>
  <!-- 单一根节点：Vue 3 模板只允许一个根（`v-if` 表格 + Teleport 弹窗是两个兄弟，
       必须包一层）。宿主模式下表格不渲染，这层容器只剩零高度的空壳。 -->
  <div class="frt-root">
  <div v-if="!orchestrationOnly" class="frt">
    <!-- 搜索 / 角色过滤 -->
    <div class="mk-filter frt__filter">
      <MkFilterSearch v-model="keyword" type="search" placeholder="搜索字段 / 含义 / 角色 / 移交" />
      <MkSelect
        v-model="roleFilter"
        :options="roleFilterOptions"
        aria-label="按角色过滤"
      />
      <MkSelect
        v-model="sortKey"
        :options="SORT_OPTIONS"
        aria-label="组内排序字段"
      />
      <!-- 2026-11-11（困惑测试 #61）：默认顺序下方向无意义（useTableSort 无 key 不翻转），
           但按钮仍显示「升序」且 disabled 吞掉 title——读作坏按钮。未选字段时标签写「默认顺序」，
           并在包裹层给可感知的禁用原因（disabled 按钮本身不弹 tooltip）。 -->
      <span
        class="frt__dirwrap"
        :title="sortKey ? '切换排序方向（升序 / 降序）' : '默认顺序按编排文件列出行。先在排序下拉选一个字段，才能切升 / 降序'"
      >
        <button
          type="button"
          class="mk-btn mk-btn--sm"
          :disabled="!sortKey"
          @click="toggleDir"
        >{{ sortKey ? (sortDir === 'asc' ? '升序' : '降序') : '默认顺序' }}</button>
      </span>
      <span v-if="filterActive" class="frt__filter-count">命中 {{ filteredTotal }} / {{ routings.length }} 行</span>
    </div>

    <!-- 分组视角（2026-11-11 困惑测试 #60）2026-11-29 正文降噪：整段从正文收进卡头 title。 -->
    <MkLoading v-if="loading" />
    <MkEmptyState v-else-if="error" tone="error" :title="error" action-text="重试" compact @action="loadStage" />
    <template v-else>
      <!-- 空态带 CTA（原型 .empty）：本阶段无任何 Agent 分组 -->
      <MkEmptyState
        v-if="!agents.length"
        title="该阶段暂无字段路由"
        action-text="重试"
        @action="loadStage"
      />
      <template v-else>
        <!-- 整表无命中（2026-11-02 评审）：此前每个 Agent 分组各渲染一份「无匹配行 + 清除筛选」，
             五个分组 = 五份同样的空态 + 五颗同款按钮，一屏被空卡拉到 1600px。筛选是整表的事，
             空态也只该有一份（筛选态下没有命中的分组本身也不再渲染） -->
        <MkEmptyState
          v-if="filterActive && !filteredTotal"
          title="无匹配行"
          description="当前筛选在全部 Agent 分组里都没有命中。"
          action-text="清除筛选"
          compact
          @action="clearFilter"
        />
        <div v-for="agent in visibleAgents" :key="agent.agentId" class="mk-card frt__agent">
          <!-- 原型 .card__head：title（agent）+ sub（描述）+ 右侧行数（mk-badge--muted） -->
          <div
            class="mk-card__head frt__agenthead"
            title="卡片按 agent / Skill 分组：同一字段会先后出现在产出 Skill 卡（→ 桥接 agent）与桥接 agent 卡（→ 下一阶段），是同一段旅程的两条腿，不是重复记录。"
          >
            <h4 class="mk-card__title frt__agentname mono">{{ agent.agentId }}</h4>
            <span class="mk-card__meta frt__agentdesc">{{ agent.description }}</span>
            <span class="mk-badge mk-badge--muted">{{ filteredOf(agent.agentId).length }}<template v-if="filterActive"> / {{ routingsOf(agent.agentId).length }}</template> 行</span>
          </div>
          <div v-if="filteredOf(agent.agentId).length" class="frt__scroll">
            <!-- 2026-12-01 用户「去掉组内单条分页，改成紧凑表行」：字段路由是扫读表，
                 不再一行占三行高度；字段 / 角色 / 类型 / 流向 / 说明 单行横向排开，组内全量展示。 -->
            <table class="mk-table mk-table--dense mk-table--nowrap mk-table--click frt__table">
              <thead>
                <tr>
                  <th scope="col">字段</th>
                  <th scope="col">角色</th>
                  <th scope="col">类型</th>
                  <th scope="col">流向</th>
                  <th scope="col" class="frt__th-wrap">说明</th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="row in filteredOf(agent.agentId)"
                  :key="row.id"
                  class="frt__row"
                  tabindex="0"
                  :title="`查看 ${row.fieldId} 的跨阶段影响范围`"
                  @click="emit('inspect', row.fieldId)"
                  @keydown.enter.prevent="emit('inspect', row.fieldId)"
                  @keydown.space.prevent="emit('inspect', row.fieldId)"
                >
                  <td class="frt__fieldcell">
                    <span class="mono frt__field" :title="fieldTitle(row)">{{ row.fieldId }}</span>
                  </td>
                  <td>
                    <span
                      v-if="roleMetaOf(row.fieldId)"
                      class="mk-badge"
                      :class="`mk-badge--role-${roleMetaOf(row.fieldId)!.id}`"
                      :title="`${roleMetaOf(row.fieldId)!.label}（${roleMetaOf(row.fieldId)!.id}） · ${roleMetaOf(row.fieldId)!.hint}`"
                    >{{ roleMetaOf(row.fieldId)!.label }}</span>
                    <span v-else class="mk-na">—</span>
                  </td>
                  <td class="mono">{{ typeOf(row.fieldId) }}</td>
                  <td>
                    <span class="frt__flowwrap">
                      <span v-if="formatHandoff(row.handoff)" class="mono frt__handoff" :title="handoffTitle(row)">移交 → {{ formatHandoff(row.handoff) }}</span>
                      <span v-else class="mk-na">—</span>
                      <span
                        class="mk-badge"
                        :class="`mk-badge--render-${row.render}`"
                        :title="renderHint(row)"
                      >{{ renderText(row.render) }}</span>
                      <span v-if="row.internal" class="mk-badge frt__flag frt__flag--internal" title="内部字段：仅供平台内部使用，不对外交付">内部</span>
                      <span v-if="row.accumulate" class="mk-badge frt__flag frt__flag--accum" title="累积进学习者状态">累积</span>
                      <span
                        v-if="persistKeyOf(row) !== row.fieldId"
                        class="frt__alias"
                        :title="`值实际保存到 ${persistKeyOf(row)}`"
                      >存为 {{ persistKeyOf(row) }}</span>
                      <span
                        v-if="row.locks?.level === 'system-locked' || row.locks?.level === 'structure-locked'"
                        class="mk-badge frt__lockchip"
                        :class="`mk-badge--lock-${row.locks?.level}`"
                        :title="`平台锁定：${row.locks?.level === 'system-locked' ? '平台自动生成，需改编排文件' : '结构约束锁定，修改需谨慎'}`"
                      >{{ lockLabel(row.locks?.level) }}</span>
                    </span>
                  </td>
                  <td class="frt__meaningcell" :title="meaningTitle(row)">
                    <template v-if="displayDesc(row.fieldId)">{{ displayDesc(row.fieldId) }}</template>
                    <span v-else class="mk-na">—</span>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <!-- 空态：分组本身没有任何路由行时只说明；「筛选无命中」的清除入口已上移到整表空态 -->
          <MkEmptyState
            v-else
            compact
            title="该 Agent 没有字段的路由记录"
          />
        </div>
      </template>
    </template>
  </div>

    <!-- 编排文件（只读查看；修改走仓库 / AI）
         2026-12-05 收尾：本组件在「字段路由」页签撤除后仍被 Orchestrator 挂载一次，
         只担任这个弹窗的宿主（:orchestration-only）。弹窗留在 Teleport 里，
         不受上面那个 v-if 的容器限制。 -->
    <Teleport to="body">
    <div v-if="orchOpen" ref="orchMaskRef" class="mk-modal">
      <div ref="orchPanelRef" class="mk-modal__panel mk-modal__panel--wide frt__orch-panel" role="dialog" aria-label="查看编排文件">
        <div class="mk-modal__head">
          <h3 class="mk-modal__title">编排文件</h3>
          <button type="button" class="mk-modal__close" aria-label="关闭" @click="closeOrchestration"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" style="display:block"><path d="M18 6 6 18M6 6l12 12" /></svg></button>
        </div>
        <div class="mk-modal__body">
          <div class="frt__orch-summary">
            <span class="mono">prompts/orchestration/{{ stage }}.yaml</span>
            <span>契约 {{ orchSummary.contractCount }} · 字段 {{ orchSummary.fieldCount }} · 路由 {{ orchSummary.routingCount }}</span>
          </div>
          <!-- 值域速查：默认折叠，要对照时点开，默认把高度让给 YAML。 -->
          <details class="note note--info frt__orch-quick">
            <summary class="frt__orch-quick-title">值域速查</summary>
            <div class="frt__orch-quick-grid">
              <span class="frt__orch-quick-item frt__orch-quick-item--roles">
                <b>字段角色</b>
                <template v-if="roleMeta.length">
                  <span
                    v-for="m in roleMeta"
                    :key="m.id"
                    class="frt__orch-role"
                    :title="m.hint"
                  >{{ m.id }}（{{ m.label }}）</span>
                </template>
                <template v-else>{{ roleNames }}</template>
              </span>
              <span class="frt__orch-quick-item"><b>对外可见性</b>可见 / 隐藏</span>
              <span class="frt__orch-quick-item"><b>流转去向</b>阶段名 / agent / skill:&lt;id&gt;</span>
              
            </div>
          </details>
          
          <div class="frt__orch-code">
            <pre class="frt__orch-pre mono"><code v-html="orchHighlighted"></code></pre>
          </div>
        </div>
        <div class="mk-modal__foot">
          <button type="button" class="mk-btn" @click="copyOrchPath">复制路径</button>
          <button type="button" class="mk-btn" @click="copyOrchContract">复制契约片段</button>
          <button type="button" class="mk-btn mk-btn--primary" @click="closeOrchestration">关闭</button>
        </div>
      </div>
    </div>
    </Teleport>
  </div>
</template>

<script setup lang="ts">
import { onMounted, ref, computed, watch } from 'vue';
import hljs from 'highlight.js/lib/core';
import yaml from 'highlight.js/lib/languages/yaml';
import 'highlight.js/styles/github-dark.css';
import { adminFieldRoutingsApi } from '@/api/adminApi';
import { useEscape } from './useEscape';
import { useOverlay, useMaskClose } from './useOverlay';
import { toast } from '@/utils/toast';
import { errMsg } from './live';
import MkFilterSearch from '@/components/mk/MkFilterSearch.vue';
import MkSelect from '@/components/mk/MkSelect.vue';
import { useTableSort } from './useTableSort';
import { STAGE_LABELS, STAGE_ORDER } from './dataFlow';
import MkLoading from '@/components/mk/MkLoading.vue';
import MkEmptyState from '@/components/mk/MkEmptyState.vue';

interface FieldItem {
  fieldId: string;
  valueType?: string;
  promptRole?: string;
  description?: string | null;
  enumValues?: unknown;
  locks?: { level?: string };
  pathInRawOutput?: string | null;
  persistKey?: string | null;
}
interface AgentItem { agentId: string; description?: string }

/* 可见性释义单源（R6 复读单源化）：行悬停提示 renderHint 用 */
const RENDER_VISIBLE_HINT = '可见：会出现在对外交付（用户 / 界面）'
const RENDER_HIDDEN_HINT = '隐藏：仅内部流转，不对外展示'
interface RoutingItem {
  id: string;
  agentId: string;
  fieldId: string;
  render: string;
  handoff: string | string[] | null;
  internal: boolean;
  accumulate: boolean;
  locks?: { level?: string };
  notes?: string | null;
  visibilityPreset?: string | null;
}

/** promptRole 人话：后端 yaml-vocabulary 单源下发（getStageDetail 响应 promptRoleMeta），前端不再各写一份 */
interface RoleMeta { id: string; label: string; hint: string }

hljs.registerLanguage('yaml', yaml);

const props = defineProps<{
  stage: string
  /** 从 Skill 详情「查看全部 N 项」跳进来时带 ?skill=<id>：自动把搜索框预填成该 Skill，
      读者落地即命中那批字段，不用再从 46 行里手动找（2026-12-05 走查）。 */
  focusSkill?: string
  /** 只当编排文件弹窗的宿主，不渲染表格也不加载路由数据（2026-12-05 收尾：
      「字段路由」页签撤除后，Orchestrator 仍需一个能调起弹窗的实例）。 */
  orchestrationOnly?: boolean
}>();
/** 行点击 → 宿主打开字段追踪抽屉（2026-12-03：字段路由升为默认视图后，查字段只需 1 次点击） */
const emit = defineEmits<{ (e: 'inspect', fieldId: string): void }>();

const roleMeta = ref<RoleMeta[]>([]);
const roleMetaLoading = ref(false);
const roleMetaError = ref('');

const fields = ref<FieldItem[]>([]);
const agents = ref<AgentItem[]>([]);
const routings = ref<RoutingItem[]>([]);
const loading = ref(false);
const error = ref('');
const keyword = ref('');
const roleFilter = ref('');
const roleFilterOptions = computed(() => [
  { value: '', label: '全部角色' },
  ...roleMeta.value.map((m) => ({ value: m.id, label: `${m.label}（${m.id}）` }))
]);
const SORT_OPTIONS = [
  { value: '', label: '默认顺序' },
  { value: 'field', label: '字段名' },
  { value: 'role', label: '角色' },
  { value: 'render', label: '可见性' },
  { value: 'type', label: '类型' },
  { value: 'meaning', label: '含义' }
];

/* 组内排序：数据完整（一次拉取本阶段全部路由行 → 按 agent 分组 → 本地分页），
   默认保持后端编排顺序（promptRole/fieldId 升序），下拉选字段 + 升/降按钮切换。
   本表列窄（badge 64px）不适合表头箭头，故用下拉式而非可排序表头。 */
const { sortKey, sortDir, toggleDir, sortRows } = useTableSort<RoutingItem>({
  accessors: {
    field: (r) => r.fieldId,
    meaning: (r) => descOf(r.fieldId),
    type: (r) => typeOf(r.fieldId),
    role: (r) => roleMetaOf(r.fieldId)?.label || '',
    render: (r) => r.render,
    persist: (r) => persistKeyOf(r),
    lock: (r) => r.locks?.level || ''
  },
  defaultDir: 'asc',
  storageKey: 'wf_field_routing_sort'
});

/* ============ 组内全量展示（2026-12-01：单条分页删掉） ============ */

/** fieldId → 字段声明映射：computed 缓存（原函数式每次调用重建 Map，逐行渲染即重建 N 次） */
const fieldMap = computed(() => new Map(fields.value.map((f) => [f.fieldId, f])));

function typeOf(fieldId: string) { return fieldMap.value.get(fieldId)?.valueType || '—'; }
function descOf(fieldId: string) { return fieldMap.value.get(fieldId)?.description || ''; }
/** 含义列展示层归一（2026-11-11 困惑测试 #62）：声明层 description 里带 markdown 强调
 *  （`**不选档位**`）与开发备注，原样直出像源码。这里只去标记，原文仍在 meaningTitle 悬停里。 */
function displayDesc(fieldId: string) { return descOf(fieldId).replace(/\*\*|__|`/g, '').trim(); }
function roleOf(fieldId: string) { return fieldMap.value.get(fieldId)?.promptRole || ''; }
function roleMetaOf(fieldId: string) {
  const role = roleOf(fieldId);
  if (!role) return undefined;
  const meta = roleMeta.value.find((m) => m.id === role);
  return meta || { id: role, label: role, hint: role };
}
function routingsOf(agentId: string) { return routings.value.filter((r) => r.agentId === agentId); }

const filterActive = computed(() => Boolean(keyword.value.trim() || roleFilter.value));
function clearFilter() {
  keyword.value = '';
  roleFilter.value = '';
}
const filteredTotal = computed(() => routings.value.filter(matches).length);

/** 弹窗速查条：promptRole 词表未加载时的占位（加载中 / 失败原因 / 无数据）。
    词表加载成功后按项渲染成不可断行的角色片，避免长 id 在连字符处被拆成两行。 */
const roleNames = computed(() => {
  if (roleMetaLoading.value) return '加载中…';
  if (roleMetaError.value) return `加载失败（${roleMetaError.value}）`;
  return '—';
});

async function ensureRoleMeta() {
  if (roleMeta.value.length || roleMetaLoading.value) return;
  roleMetaLoading.value = true;
  roleMetaError.value = '';
  try {
    const res = await adminFieldRoutingsApi.getRoleMeta();
    roleMeta.value = res.data?.data?.promptRoleMeta || [];
  } catch (e: any) {
    roleMetaError.value = errMsg(e);
  } finally {
    roleMetaLoading.value = false;
  }
}

function matches(r: RoutingItem) {
  if (roleFilter.value && roleOf(r.fieldId) !== roleFilter.value) return false;
  const kw = keyword.value.trim().toLowerCase();
  if (!kw) return true;
  const meta = roleMetaOf(r.fieldId);
  const hay = [
    r.fieldId,
    /* 产出方 Agent（如 skill:goal-conversation）：2026-12-05 Skill 详情「查看全部 N 项」
       带 ?routingSkill=skill:<id> 跳进来，靠这一项把表收窄到该 Skill——
       此前检索范围不含 agentId，按 Skill 搜必然 0 命中（实测「命中 0 / 75 行」）。 */
    r.agentId,
    descOf(r.fieldId),
    meta?.label || '',
    meta?.hint || '',
    r.render,
    r.visibilityPreset || '',
    formatHandoff(r.handoff),
    /* 移交原值（英文阶段 id / skill: 前缀）也进检索：展示层已换算成中文，
       但拿着编排文件对的人仍会按 teaching 这种原值搜 */
    handoffList(r.handoff).join(' '),
    lockLabel(r.locks?.level),
    r.notes || '',
    pathOf(r.fieldId),
    persistKeyOf(r),
  ].join(' ').toLowerCase();
  return hay.includes(kw);
}

function filteredOf(agentId: string) {
  return sortRows(routingsOf(agentId).filter(matches));
}

/** 筛选态下只渲染有命中的分组（2026-11-02 评审）：没命中的分组留着就是一排「无匹配行」空卡。
 *  未筛选时保持全部分组，空分组「该 Agent 没有字段的路由记录」本身是要看的信息。 */
const visibleAgents = computed(() =>
  filterActive.value ? agents.value.filter((a) => filteredOf(a.agentId).length) : agents.value
);

/** 移交去向的展示标识（2026-11-02 评审）：原先直出编排文件里的原值——阶段写英文 id（teaching），
 *  和同一句里的 skill:xxx / <stage>-agent 混在一起，读不出「交给谁」。
 *  这里只做展示层归一，不动编排文件：阶段 → 中文阶段名（与页签、画布列头同名）；
 *  skill / agent 标识原样保留（编排文件里本就是带前缀的统一形态，不另造写法）。 */
function handoffTargetLabel(target: string) {
  if ((STAGE_ORDER as readonly string[]).includes(target)) return `${STAGE_LABELS[target] || target}阶段`;
  return target;
}
/** 移交去向的原始列表（编排文件里可能是数组 / JSON 串 / 单值三种形态）：展示换算与检索共用一份解析 */
function handoffList(raw: string | string[] | null) {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.map(String);
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.map(String) : [String(raw)];
  } catch {
    return [String(raw)];
  }
}
function formatHandoff(raw: string | string[] | null) {
  return handoffList(raw).map((t) => handoffTargetLabel(t)).join(', ');
}
function handoffTitle(row: RoutingItem) {
  const parts: string[] = [];
  if (row.handoff) parts.push(`移交 → ${formatHandoff(row.handoff)}`);
  if (row.visibilityPreset) parts.push(`可见性预设：${row.visibilityPreset}`);
  if (row.notes) parts.push(`备注：${row.notes}`);
  return parts.join('\n');
}
function meaningTitle(row: RoutingItem) {
  const parts: string[] = [];
  const desc = descOf(row.fieldId);
  if (desc) parts.push(desc);
  const ev = fieldMap.value.get(row.fieldId)?.enumValues;
  if (Array.isArray(ev) && ev.length) parts.push(`取值：${ev.join(' / ')}`);
  const path = pathOf(row.fieldId);
  if (path) parts.push(`抽取路径（pathInRawOutput）：${path}`);
  if (row.notes) parts.push(`备注：${row.notes}`);
  return parts.join('\n');
}

/** 落库键：编排声明了 persistKey 用 persistKey，否则默认与 fieldId 一致 */
function persistKeyOf(row: RoutingItem) {
  const k = fieldMap.value.get(row.fieldId)?.persistKey;
  return k || row.fieldId;
}
/** 字段值在产出方原始输出里的物理抽取路径（pathInRawOutput，可空） */
function pathOf(fieldId: string) {
  return fieldMap.value.get(fieldId)?.pathInRawOutput || '';
}
/** 字段名 tooltip：嵌套字段补原始抽取路径；路径与字段名相同时不重复 */
function fieldTitle(row: RoutingItem) {
  const path = pathOf(row.fieldId);
  return path && path !== row.fieldId ? `${row.fieldId}\n抽取路径：${path}` : row.fieldId;
}
/** render 枚举 → 中文（原始值保留在 title 的 renderHint）；未知取值回显原值，避免被误标为「可见」 */
function renderText(render: string) {
  if (render === 'hidden') return '隐藏'
  if (render === 'visible') return '可见'
  return render
}

function renderHint(row: RoutingItem) {
  const base = row.render === 'hidden'
    ? RENDER_HIDDEN_HINT
    : row.render === 'visible'
      ? RENDER_VISIBLE_HINT
      : `可见性取值不在可选值列表：${row.render}`;
  return row.visibilityPreset ? `${base}\n可见性预设：${row.visibilityPreset}` : base;
}
function lockLabel(level?: string) {
  if (level === 'system-locked') return '平台锁定';
  if (level === 'structure-locked') return '平台锁定';
  return '可编辑';
}

async function loadStage() {
  if (!props.stage) return;
  loading.value = true;
  error.value = '';
  try {
    const res = await adminFieldRoutingsApi.getStageDetail(props.stage);
    fields.value = res.data?.data?.fields || [];
    agents.value = res.data?.data?.agents || [];
    routings.value = res.data?.data?.routings || [];
    roleMeta.value = res.data?.data?.promptRoleMeta || [];
  } catch (e: any) {
    // 人话化走全站单源 errMsg（此前直出 e?.message，网关/限流黑话管理员看不懂）
    error.value = errMsg(e);
  } finally {
    loading.value = false;
  }
}
// ============ 编排文件（只读查看；修改走仓库 / AI） ============

const orchOpen = ref(false);
const orchContent = ref('');
const orchSummary = ref({ contractCount: 0, fieldCount: 0, routingCount: 0 });
const orchPanelRef = ref<HTMLElement | null>(null);
const orchMaskRef = ref<HTMLElement | null>(null);

const orchHighlighted = computed(() => {
  if (!orchContent.value) return '';
  try {
    return hljs.highlight(orchContent.value, { language: 'yaml', ignoreIllegals: true }).value;
  } catch {
    return orchContent.value.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c] || c);
  }
});

function closeOrchestration() {
  orchOpen.value = false;
}

useEscape(() => orchOpen.value, closeOrchestration);
useOverlay(orchOpen, orchPanelRef);
useMaskClose(orchMaskRef, closeOrchestration);

function errOf(e: any) {
  return e?.response?.data?.error?.message || e?.message || '操作失败';
}

function legacyCopy(text: string): boolean {
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '0';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}
async function copyText(text: string, okMsg: string) {
  let ok = false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      ok = true;
    }
  } catch {
    ok = false;
  }
  if (!ok) ok = legacyCopy(text);
  if (ok) toast.success(okMsg);
  else toast.error('复制失败，请手动复制');
}
function copyOrchPath() {
  void copyText(`prompts/orchestration/${props.stage}.yaml`, '已复制编排文件路径');
}
/** 契约片段：文件 + 计数 + 每个 agent 的字段清单，贴给 AI 足够定位。 */
function copyOrchContract() {
  const lines = [
    `# prompts/orchestration/${props.stage}.yaml`,
    `# 契约：${orchSummary.value.contractCount} · 字段：${orchSummary.value.fieldCount} · 路由：${orchSummary.value.routingCount}`,
  ];
  // 宿主模式下没加载路由数据，agents 为空——此时只给文件与计数（仍能定位到文件）
  for (const agent of agents.value) {
    const fields = filteredOf(agent.agentId).map((r) => r.fieldId);
    if (fields.length) lines.push(`# ${agent.agentId}：${fields.join(', ')}`);
  }
  void copyText(lines.join('\n'), '已复制契约片段');
}

async function openOrchestration() {
  void ensureRoleMeta();
  try {
    const res = await adminFieldRoutingsApi.getOrchestrationFile(props.stage);
    const data = res.data?.data || {};
    orchContent.value = data.content || '';
    orchSummary.value = data.parsed || { contractCount: 0, fieldCount: 0, routingCount: 0 };
    orchOpen.value = true;
  } catch (e: any) {
    toast.error(errOf(e));
  }
}

onMounted(() => {
  // 只当弹窗宿主时不拉路由数据（表格没渲染，拉了也是白花一次请求）
  if (props.orchestrationOnly) return
  applyFocusSkill()
  void loadStage()
});
watch(() => props.stage, () => {
  if (props.orchestrationOnly) return
  applyFocusSkill()
  void loadStage()
});
watch(() => props.focusSkill, () => applyFocusSkill());

/** 预填搜索框：focusSkill 用 agentId 前缀匹配（编排里 Skill 写作 `skill:<id>`，
    而字段路由行按 agentId 分组），命中与否都由关键词搜兜底。 */
function applyFocusSkill() {
  const f = String(props.focusSkill || '').trim()
  if (f) keyword.value = f
}

/** 编排文件弹窗的宿主在阶段页签行（Orchestrator），由它经 ref 调起 */
defineExpose({ openOrchestration });
</script>

<style scoped>
/* 原型 .note：说明/提示行（surface-2 底 + muted 小字；--info 走品牌蓝底） */
.note {
  margin: 0 0 14px;
  padding: 10px 12px;
  border-radius: var(--wf-radius-md);
  background: var(--mk-surface-2);
  color: var(--mk-muted);
  font-size: var(--mk-fs-micro);
  line-height: 1.55;
}
.note--info { background: var(--mk-blue-bg); color: var(--mk-blue-text); }
/* 暗色对比度（2026-10-06 复核）：--mk-blue(#5b8def) 压在 --mk-blue-bg(16% 蓝 tint，合成 #293244)
   上仅 3.98:1 < 4.5。暗色覆写文字色为同族提亮档 --mk-badge-info-fg(#9db8f5，实测 6.49:1)，底色不动。 */
html[data-theme='dark'] .note--info { color: var(--mk-badge-info-fg); }

/* ========== 搜索 / 过滤 ========== */
.frt__filter { margin-bottom: 12px; }
.frt__filter-count { font-size: var(--mk-fs-micro); color: var(--mk-faint); font-weight: 600; font-variant-numeric: tabular-nums; }
/* 禁用方向按钮的包裹层只负责挂 title（disabled 按钮不弹 tooltip） */
.frt__dirwrap { display: inline-flex; }

.frt__orch-summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wf-space-2);
  flex-wrap: wrap;
  padding: 0 0 8px;
  border: 0;
  border-bottom: 1px solid var(--mk-line);
  border-radius: 0;
  background: transparent;
  color: var(--mk-muted);
  font-size: var(--mk-fs-micro);
}
.frt__orch-summary .mono { color: var(--mk-blue-text); font-weight: 600; }
/* 只读 YAML：深色代码块，弹窗 body 让代码区吃掉剩余高度 */
.frt__orch-code {
  flex: 1 1 auto;
  min-height: 320px;
  border: 1px solid var(--mk-code-border, #1c2a40);
  border-radius: var(--wf-radius-xl);
  background: var(--mk-code-bg, #0d1420);
  overflow: hidden;
}
.frt__orch-pre {
  margin: 0;
  height: 100%;
  min-height: 320px;
  padding: 12px 12px 26px;
  overflow: auto;
  background: var(--mk-code-bg);
  color: var(--mk-code-fg);
  font-size: var(--mk-fs-micro);
  line-height: 1.6;
  white-space: pre;
}

/* flex-shrink: 0 —— 拆回独立 tab 后 .frt 被外层 fill 容器约束高度，
   无 shrink:0 时 flex 子项按比例压扁（仿真 10 卡只剩 5-11px 细条），
   改为不收缩 + 外层 .frt 容器自身滚动。
   卡体走全局 .mk-card（描边/圆角/底/阴影统一），本类只留堆叠与表格圆角裁切 */
.frt__agent { flex-shrink: 0; margin-bottom: 18px; overflow: hidden; }
/* 卡头走全局 .mk-card__head（title + sub）；本类不再覆写底色/描边/内边距 */
.frt__agenthead { gap: var(--wf-space-2); }
.frt__agentname { font-weight: 700; }
/* 描述作为 sub：单行截断，不与右侧行数徽章抢位 */
.frt__agentdesc { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.frt__scroll { overflow: visible; }
/* 紧凑表行（2026-12-01）：字段 / 角色 / 类型 / 流向 / 说明 单行扫读，组内全量展示 */
.frt__table { width: 100%; }
.frt__table th.frt__th-wrap { white-space: normal; min-width: 220px; }
.frt__fieldcell { min-width: 210px; max-width: 340px; }
.frt__field {
  display: block;
  min-width: 0;
  color: var(--mk-ink);
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.frt__flowwrap { display: inline-flex; align-items: center; gap: var(--wf-space-1); flex-wrap: wrap; min-width: 0; }
.frt__meaningcell {
  max-width: 520px;
  color: var(--mk-muted);
  font-size: var(--mk-fs-micro);
  line-height: 1.5;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.frt__alias { color: var(--mk-amber); background: var(--mk-amber-bg); border-radius: var(--wf-radius-sm); padding: 0 5px; }
.frt__lockchip { font-size: var(--mk-fs-micro); padding: 0 5px; line-height: 1.5; }
.frt__handoff { min-width: 0; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* 搜索框宽度（2026-11-02 评审）：占位文案「搜索字段 / 含义 / 角色 / 移交」实测 196px，
   而 .mk-filter 语境只给 180px 下限、输入框自然宽 197px（内容盒 173px）→ 占位被裁成
   「…角色 / 角」。本工具条按占位全文给下限（196 + 左右内衬 24 = 220，取 230 留余量）。 */
.frt__filter :deep(.mk-filter__input) { min-width: 230px; }

/* 属性旗标（内部 / 累积）：与可见性徽章同一列并排，靠色相区分——紫=内部信令、琥珀=累积，
   与画布字段卡的「内 / 累」、抽屉的「内部字段 / 累积进学习者状态」同一套色彩语言 */
.frt__flag { font-size: var(--mk-fs-micro); padding: 0 5px; line-height: 1.5; }
.frt__flag--internal { background: var(--mk-graph-flag-purple-bg); color: var(--mk-graph-flag-purple-ink); }
.frt__flag--accum { background: var(--mk-amber-bg); color: var(--mk-amber); }

/* 编排弹窗值域速查条：视觉走 .note--info，本类只留排版 */
.frt__orch-quick { margin: 0; padding: 8px 12px; color: var(--mk-muted); }
.frt__orch-quick > summary { cursor: pointer; font-weight: 800; color: var(--mk-blue-text); }
.frt__orch-quick > summary::marker { color: var(--mk-blue-text); }
.frt__orch-quick-grid { display: flex; flex-wrap: wrap; align-items: center; gap: 4px var(--wf-space-3); margin-top: 6px; }
.frt__orch-quick-item b { margin-right: 4px; color: var(--mk-ink); }
/* 字段角色一长串：按角色项换行，项内 nowrap（2026-12-12 走查：control-signal 曾在连字符处断开） */
.frt__orch-quick-item--roles { display: inline-flex; flex-wrap: wrap; align-items: baseline; gap: 0 12px; }
.frt__orch-role { white-space: nowrap; }
/* 编排弹窗：YAML 是主体，给足宽高；body 纵向 flex 让代码区吃掉剩余高度 */
.frt__orch-panel { width: min(1100px, 96vw); height: min(90vh, 960px); }
.frt__orch-panel .mk-modal__body { display: flex; flex-direction: column; gap: var(--wf-space-2); }

@media (min-width: 2000px) {
  .frt__filter-count { font-size: var(--mk-fs-micro); }
  .frt__orch-summary { font-size: var(--mk-fs-micro); }
  .frt__orch-pre { font-size: var(--mk-fs-micro); padding: 14px; }
  .frt__orch-quick { font-size: var(--mk-fs-micro); }
  .frt__agentdesc { font-size: var(--mk-fs-micro); }
  }

@media (min-width: 2800px) {
  .frt__filter-count { font-size: var(--mk-fs-micro); }
  .frt__orch-summary { font-size: var(--mk-fs-micro); }
  .frt__orch-pre { font-size: var(--mk-fs-micro); padding: 17px; }
  .frt__orch-quick { font-size: var(--mk-fs-micro); }
  .frt__agentdesc { font-size: var(--mk-fs-micro); }
}

/* 暗色模式：色值全部走 --mk-* token（surface/line/blue-bg/faint/bg 随主题自动翻转），
   原先的亮色硬编码 + 暗色补丁段已删（无残留规则）。 */
</style>
