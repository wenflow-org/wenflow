<template>
  <!-- 2026-10-05：整卡折叠退役（details 包壳）——唯一挂载点是健康中心的「对账」页签，
       页签已承担分区，卡头回归常驻；?recon=1 深链保留自动滚动定位 -->
  <section ref="recPanelRef" class="mk-card sk-rec">
    <div class="mk-card__head">
      <div class="sk-rec__title">
        <h3 class="mk-card__title">技能一致性核查</h3>
        <button v-if="recDiff" type="button" class="mk-link sk-rec__clear" @click="clearRecDiff">清除差集定位</button>
      </div>
      <MkLoading v-if="recLoading" inline />
      <template v-else-if="recReport">
        <!-- 口径 pill（中性 mk-pill）+ 异常计数（mk-badge 语气，替代自造色块）
             2026-11-11 困惑测试 #106：异常徽章接上差集定位（点击只看该异常行并滚到表格），
             否则「未注册 1」与首屏 15 行对不上，异常行要翻页才看得到。 -->
        <div class="sk-rec__pills">
          <span class="mk-badge mk-badge--muted" :title="`已上线数 / 登记册全量（登记册含外部能力，多于 Skill 目录）`">已上线 {{ recReport.summary.byStatus.live || 0 }} / {{ recReport.summary.total }}</span>
          <span
            v-if="recReport.items.length"
            class="sk-rec__scope"
            title="Skill 目录只列主线技能。插件与纯函数只在登记册里，所以两边总数不同"
          >主线 {{ registryScope.mainline }} · 插件 {{ registryScope.aux }} · 纯函数 {{ registryScope.handlerOnly }}</span>
          <button
            v-if="recReport.summary.unregistered"
            type="button"
            class="mk-badge mk-badge--bad sk-rec__pillbtn"
            title="登记册里有、运行时注册表里没有。点击只看这些行"
            @click="focusRecDiff('unregistered')"
          >未注册 {{ recReport.summary.unregistered }}</button>
          <button
            v-if="recReport.summary.activeMissing"
            type="button"
            class="mk-badge mk-badge--warn sk-rec__pillbtn"
            :title="`${ACTIVE_MISSING_HINT}。点击只看这些行`"
            @click="focusRecDiff('active-missing')"
          >无生效版本 {{ recReport.summary.activeMissing }}</button>
          <button
            v-if="recReport.summary.orphanRegistrations"
            type="button"
            class="mk-badge mk-badge--bad sk-rec__pillbtn"
            title="技能注册表里已没有它，但数据库注册记录仍残留。点击跳到表末残留清单"
            @click="scrollToOrphans"
          >失效注册 {{ recReport.summary.orphanRegistrations }}</button>
          <span v-else class="mk-pill" :title="recReport.summary.orphanRetiredExempt ? `无失效注册。退役技能另有 ${recReport.summary.orphanRetiredExempt} 项注册行按「不动历史数据」保留、不计异常` : '无失效注册'">
            失效注册 0
          </span>
        </div>
        <!-- 常驻手刷钮撤（审核 #83）：对账数据不随 60s 轮询，进入本页签即挂载重拉；
             轮询家族规则「轮询页不放刷新钮」，失败/空态仍保留重试逃生动作 -->
      </template>
    </div>

    <MkEmptyState
      v-if="recError" tone="error"
      title="一致性核查数据加载失败"
      :description="recError"
      action-text="重试"
      @action="refresh"
    />
    <!-- 行列表骨架（形状走 MkSkeleton，本类只保留卡片内边距） -->
    <MkSkeleton
      v-else-if="recLoading && !recReport"
      class="sk-rec__skeleton"
      variant="rows"
      :count="8"
      :h="26"
    />
    <template v-else-if="recReport">
      <div class="sk-rec-tools">
        <MkPillSelect
          v-model="recFilterSelect"
          label="范围"
          aria-label="按异常范围筛选"
          :options="recFilterOptions"
          :active="recFilter !== 'all'"
        />
      </div>
      <div class="mk-table-scroll">
        <table v-if="recReport.items.length && recPageRows.length" class="mk-table mk-table--click sk-table sk-rec-table mk-table--fixed">
          <colgroup>
            <!-- Skill 列宽收敛（2026-10-14 用户评审「中间三列全是孤零零的小绿勾、像撒芝麻」）：
                 原首尾两列都吃 --mk-col-text（372px 起），实测名称列 355px 只装 ~150px 文字，
                 首个 ✓ 落在 x=616、与名称末端隔 205px 空转，视线接不上。改取 --mk-cell-main-max
                 （260px，与主行 id 自身的截断上限同值——不多截任何一个 id）。 -->
            <col style="width:var(--mk-cell-main-max)">
            <col style="width:var(--mk-col-badge)">
            <col style="width:var(--mk-col-badge)">
            <col style="width:var(--mk-col-badge)">
            <col style="width:var(--mk-col-badge)">
            <!-- 差集列也给宽度（2026-10-18 用户走查「右边空那么大」）：此前不写宽度 +
                 整表 width:auto 让表收齐内容，结果卡内右侧留出 500px 空地，行带也跟着断在半途。
                 现在六列都有声明宽、表取 100%，余量按列宽比例摊给各列（实测 Skill 497 / 勾列 122 /
                 差集 172），行带随之铺满卡片。 -->
            <col style="width:var(--mk-col-badge)">
          </colgroup>
          <thead>
            <tr>
              <th scope="col">Skill</th>
              <th scope="col" title="是否在配置文件中声明">配置声明</th>
              <th scope="col" title="是否已在系统运行中注册">运行注册</th>
              <th scope="col" title="线上生效 Prompt：是否有生效版本">生效版本</th>
              <th scope="col">完成度</th>
              <th scope="col" title="只列未注册 / 无生效版本两类异常，失效注册残留在表末单独列出">差集</th>
            </tr>
          </thead>
          <tbody>
            <template v-for="(e, i) in recPageRows" :key="e.kind === 'group' ? `g-${e.group.parentAgent}-${i}` : e.row.skillId">
              <tr v-if="e.kind === 'group'" class="sk-rec-group">
                <td colspan="6">
                  <span class="sk-rec-group__name">{{ e.group.parentAgent }}</span>
                  <span class="sk-rec-group__meta">下辖 {{ e.group.items.length }} 条</span>
                  <span class="sk-rec-group__meta">已上线 {{ e.group.liveCount }} / {{ e.group.items.length }}</span>
                </td>
              </tr>
              <tr
                v-else
                class="sk-row"
                :class="{
                  'sk-rec-flash': recDiff && e.row.diff === recDiff,
                  /* 异常行整行弱告警底（2026-10-14 用户评审）：全表最有价值的信息 = 那几行 ✗，
                     此前混在一大片绿「已上线」胶囊里（实测 profile-learner-model 行与健康行同底色）。 */
                  'sk-rec-row--flagged': recRowFlagged(e.row),
                }"
                tabindex="0"
                @click="$emit('openSkill', e.row.skillId)"
                @keydown.enter.prevent="$emit('openSkill', e.row.skillId)"
              >
                <td>
                  <div class="sk-cell">
                    <span class="sk-dot" :class="`sk-dot--${recDotTone(e.row)}`"></span>
                    <div class="mk-cell-main">
                      <strong class="sk-id-main" :title="e.row.skillId">{{ e.row.skillId }}</strong>
                      <span class="sk-name-desc" :title="e.row.displayName || recKindText(e.row.kind)">{{ e.row.displayName || recKindText(e.row.kind) }}<template v-if="e.row.stage"> · {{ e.row.stage }}</template></span>
                    </div>
                  </div>
                </td>
                <td>
                  <!-- 2026-10-31 外部评审：豁免类缺项不是错误——带豁免徽章的格子画灰色 —，
                       不再用红 ✗ 报异常（✗ 只留给真异常） -->
                  <span :class="['sk-rec-yn', e.row.manifest ? 'sk-rec-yn--ok' : e.row.kind === 'aux' ? 'sk-rec-yn--na' : 'sk-rec-yn--no']">{{ e.row.manifest ? '✓' : e.row.kind === 'aux' ? '—' : '✗' }}</span>
                  <span v-if="e.row.kind === 'aux' && !e.row.manifest" class="mk-badge mk-badge--muted sk-rec-tag" title="辅助技能（aux）不要求配置声明，缺声明不算异常">免注册</span>
                </td>
                <td>
                  <span :class="['sk-rec-yn', e.row.registered ? 'sk-rec-yn--ok' : e.row.registrationExempt ? 'sk-rec-yn--na' : 'sk-rec-yn--no']">{{ e.row.registered ? '✓' : e.row.registrationExempt ? '—' : '✗' }}</span>
                  <span
                    v-if="e.row.registrationExempt"
                    class="mk-badge mk-badge--muted sk-rec-tag"
                    :title="`注册点为「${e.row.registrationPoint || '—'}」：该注册点本就不写入技能注册表，属预期豁免而不是漏注册`"
                  >豁免</span>
                </td>
                <td>
                  <span :class="['sk-rec-yn', e.row.active ? 'sk-rec-yn--ok' : e.row.noPromptFile ? 'sk-rec-yn--na' : 'sk-rec-yn--no']">{{ e.row.active ? '✓' : e.row.noPromptFile ? '—' : '✗' }}</span>
                  <span v-if="e.row.noPromptFile" class="mk-badge mk-badge--muted sk-rec-tag" title="没有提示词文件：逻辑在代码 handler 里，不常驻 Prompt 版本">纯函数</span>
                </td>
                <td>
                  <span class="mk-badge" :class="`mk-badge--rec-${e.row.completion.status}`" :title="recGateDetail(e.row.completion)">{{ recStatusText(e.row.completion.status) }}</span>
                </td>
                <td>
                  <span v-if="e.row.diff === 'unregistered'" class="mk-badge mk-badge--bad">未注册</span>
                  <span v-else-if="e.row.diff === 'active-missing'" class="mk-badge mk-badge--warn" :title="ACTIVE_MISSING_HINT">无生效版本</span>
                  <span v-else class="mk-na">—</span>
                </td>
              </tr>
            </template>
          </tbody>
        </table>
        <!-- EG21：筛选后 0 行时表体不再空白——落共享空态 MkEmptyState（compact 档，
             一句现状结论），而非手写 .mk-empty（设计守卫规则 4）。 -->
        <MkEmptyState
          v-else-if="recReport.items.length"
          compact
          :title="recEmptyText"
        />
      </div>
      <!-- 分页（标准件）：表行/页；total 与页脚「登记册口径 N 条」同源（字段表头不计入条数） -->
      <Pagination
        v-if="recRowEntries.length"
        v-model:page="recPage"
        v-model:pageSize="recPageSize"
        :total="recRowEntries.length"
        title="共 N 条 = 登记册全量，字段表头不计入条数，跨页不重复计"
      />
      <div v-if="recReport.orphanRegistrations.length" class="sk-rec-orphans">
        <strong title="登记册已删除/不存在，但注册记录仍残留">失效注册残留</strong>
        <span v-for="orphan in recReport.orphanRegistrations" :key="orphan.name" class="mk-badge mk-badge--bad">{{ orphan.name }}</span>
      </div>
      <div class="sk-rec-legend">
        <span v-for="s in recStatusOrder" :key="s" class="sk-rec-legend__item">
          <i class="mk-badge" :class="`mk-badge--rec-${s}`"></i>{{ recStatusText(s) }}
        </span>
        <span class="mk-card__meta">技能登记册共 {{ recReport.summary.total }} 条 · {{ recReport.generatedAt ? '核查于 ' + fmtMinute(recReport.generatedAt) : '' }}</span>
      </div>
    </template>
    <MkEmptyState
      v-else
      title="暂无一致性核查数据"
      description="技能尚未登记，或一致性核查报告暂不可用。"
      action-text="刷新"
      :action-busy="recLoading"
      action-busy-text="刷新中…"
      @action="refresh"
    />
  </section>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { isLive } from "./store";
import { errMsg, liveRefreshSeq } from "./live";
import { completionMetaOf } from "./glossaryMeta";
import Pagination from "./Pagination.vue";
import MkEmptyState from "@/components/mk/MkEmptyState.vue";
import MkLoading from "@/components/mk/MkLoading.vue";
import MkSkeleton from "@/components/mk/MkSkeleton.vue";
import MkPillSelect from '@/components/mk/MkPillSelect.vue'
import { adminSkillsApi, type SkillCompletion, type SkillReconciliationReport } from "@/api/adminApi";
// adminSkillsApi 仍被自取模式（无 report prop）使用

const props = defineProps<{ report?: SkillReconciliationReport | null; error?: string | null }>();
const emit = defineEmits<{ (e: "openSkill", id: string): void; (e: "refresh"): void }>();

/* 文案单源（R6 复读单源化）：口径 pill 与明细行两种视图的「无生效版本」悬停释共用一份 */
const ACTIVE_MISSING_HINT = "缺少线上生效 Prompt";

/** 筛选档：全部 / 核查异常（差集行）/ 完成度未达标 */
type RecFilter = "all" | "abnormal" | "unmet";
const REC_FILTERS: Array<{ id: RecFilter; label: string }> = [
  { id: "all", label: "全部" },
  { id: "abnormal", label: "仅看异常" },
  { id: "unmet", label: "仅看未达标" },
];
/** 卡头「范围」下拉的字符串代理（recFilter 是 RecFilter 联合） */
const recFilterSelect = computed({
  get: () => recFilter.value,
  set: (v: string) => {
    recFilter.value = (v as RecFilter);
    /* 手点筛选：清掉 URL 上的差集定位，否则地址栏与屏幕上的筛选互相矛盾 */
    if (recDiff.value) recDiff.value = "";
    if (route.query.diff || route.query.recon) {
      const query = { ...route.query };
      delete query.diff;
      delete query.recon;
      void router.replace({ query });
    }
  }
});
const recFilterOptions = REC_FILTERS.map((f) => ({ value: f.id, label: f.label }));

const ownReport = ref<SkillReconciliationReport | null>(null);
const ownError = ref("");
/** 宿主（Skills 目录表）是唯一拉取方并经 prop 下发（避免同屏双请求）；prop 缺省（独立挂载/测试）时自取。
    报告与错误都用 computed 收敛两条来源，下游 watch/模板无需感知差别（失败态仍走「重试」→ 事件回流宿主） */
const recReport = computed<SkillReconciliationReport | null>(() =>
  props.report !== undefined ? props.report : ownReport.value
);
const recError = computed<string>(() => (props.error !== undefined ? props.error || "" : ownError.value));
/** 登记册构成（2026-12-01）：Skill 目录只列主线技能；插件与纯函数只在这里出现。
    把 41 vs 32 的差值拆成可见的三段，避免运营把两个总数当成同一集合。 */
const registryScope = computed(() => {
  const items = recReport.value?.items ?? [];
  return {
    mainline: items.filter((item) => item.kind === "mainline").length,
    aux: items.filter((item) => item.kind === "aux").length,
    handlerOnly: items.filter((item) => item.kind === "handler-only").length,
  };
});
const recLoading = ref(false);
const recFilter = ref<RecFilter>("all");
const route = useRoute();
const router = useRouter();
const recDiff = ref("");
const recPanelRef = ref<HTMLElement | null>(null);
let recDeepLinked = false;

function applyRecQuery() {
  const recon = String(route.query.recon || "");
  const diff = typeof route.query.diff === "string" ? route.query.diff : "";
  if (diff === "unregistered" || diff === "active-missing" || diff === "abnormal") recFilter.value = "abnormal";
  else if (diff === "unmet") recFilter.value = "unmet";
  else if (diff === "all") recFilter.value = "all";
  recDeepLinked = recon === "1" || recon === "true" || diff === "unmet" || diff === "unregistered" || diff === "active-missing" || diff === "abnormal";
  recDiff.value = diff === "unregistered" || diff === "active-missing" || diff === "live" ? diff : "";
}
function clearRecDiff() { recDiff.value = ""; }
/** 卡头异常徽章 → 表内定位（#106）：与 ?diff= 深链同一套机制（「仅看异常」+ 差集高亮），
    点完滚到表格，免得用户以为总数与首屏行数对不上。 */
function focusRecDiff(diff: "unregistered" | "active-missing") {
  recFilter.value = "abnormal";
  recDiff.value = diff;
  recPage.value = 1;
  void nextTick(() => {
    recPanelRef.value?.querySelector(".mk-table-scroll")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  });
}
function scrollToOrphans() {
  void nextTick(() => {
    recPanelRef.value?.querySelector(".sk-rec-orphans")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  });
}

watch(recReport, async (report) => {
  if (!report || !recDeepLinked) return;
  await nextTick();
  recPanelRef.value?.scrollIntoView({ behavior: "smooth", block: "start" });
});

async function refresh() {
  // prop 模式下数据归宿主所有 → 事件回流请宿主重拉，避免出现两份各自为政的报告状态
  if (props.report !== undefined) {
    emit("refresh");
    return;
  }
  recLoading.value = true;
  ownError.value = "";
  try {
    const res = await adminSkillsApi.getReconciliation();
    ownReport.value = res.data?.data ?? null;
  } catch (e) {
    ownError.value = errMsg(e);
    ownReport.value = null;
  } finally {
    recLoading.value = false;
  }
}

// isLive 翻转的刷新节奏由宿主承担（prop 模式），仅自取模式在此响应
watch(isLive, () => { if (props.report === undefined) refresh(); });
// 顶栏刷新：本组件自取报告时跟着重拉（宿主健康中心不代它拉）
watch(liveRefreshSeq, () => { if (props.report === undefined) refresh(); });
watch(() => route.query.diff, () => { applyRecQuery(); });
onMounted(() => { applyRecQuery(); refresh(); });

const recStatusOrder = ["draft", "handler-ready", "core-ready", "fields-synced", "live"] as const;
const recStatusText = (status: string) => completionMetaOf(status)?.label || status;
/** 绝对时间统一 YYYY-MM-DD HH:mm（全站口径；toLocaleString 会随系统区域变化） */
function fmtMinute(iso?: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

const REC_AGENT_ORDER = ["goal-agent", "path-agent", "teaching-agent", "profile-agent", "simulation-agent"];
type RecRow = SkillReconciliationReport["items"][number];
interface RecGroup { parentAgent: string; items: RecRow[]; liveCount: number; }
type RecEntry = { kind: "group"; group: RecGroup } | { kind: "row"; row: RecRow };

const recGroups = computed<RecGroup[]>(() => {
  if (!recReport.value) return [];
  const groups = new Map<string, RecRow[]>();
  for (const row of recReport.value.items) {
    const key = row.parentAgent || "未归属";
    const list = groups.get(key) || [];
    list.push(row);
    groups.set(key, list);
  }
  const keys = [...groups.keys()].sort((a, b) => {
    const ai = REC_AGENT_ORDER.indexOf(a), bi = REC_AGENT_ORDER.indexOf(b);
    return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi) || a.localeCompare(b);
  });
  return keys.map((parentAgent) => {
    const items = groups.get(parentAgent)!;
    return { parentAgent, items, liveCount: items.filter((r) => r.completion.status === "live").length };
  });
});

function matchesRecFilter(row: RecRow): boolean {
  if (recFilter.value === "abnormal" && !isRecAbnormal(row)) return false;
  if (recFilter.value === "unmet" && row.completion.status === "live") return false;
  if (recDiff.value === "unregistered") return row.diff === "unregistered";
  if (recDiff.value === "active-missing") return row.diff === "active-missing";
  if (recDiff.value === "live") return row.completion.status === "live";
  return true;
}
/** 核查异常口径：未注册 / 无生效版本（row.diff）+ 失效注册残留（表下残留块，无户口簿行可挂）。
    完成度非 live 由「仅看未达标」单列，不并进本档。 */
function isRecAbnormal(row: RecRow): boolean { return row.diff !== null; }

const recFlat = computed<RecEntry[]>(() => {
  const out: RecEntry[] = [];
  const filtering = recFilter.value !== "all" || !!recDiff.value;
  for (const g of recGroups.value) {
    const items = filtering ? g.items.filter(matchesRecFilter) : g.items;
    if (filtering && !items.length) continue;
    out.push({ kind: "group", group: { ...g, items, liveCount: items.filter((r) => r.completion.status === "live").length } });
    for (const row of items) out.push({ kind: "row", row });
  }
  return out;
});
/* 分页（2026-10-07：累积式「加载更多」→ 标准页码器）。分页单位 = 表行，不含字段表头：
   页码器「共 N 条」与页脚「技能登记册口径 N 条」同源——若把字段表头也算进条数，
   同一屏会出现「共 37 条」对「登记册口径 34 条」两套数（分组数随归属而变）。
   字段表头不进分页，由 recPageRows 按需注入——跨页的行也带着自己的归属头。 */
const recRowEntries = computed<RecEntry[]>(() => recFlat.value.filter((e) => e.kind === "row"));
const recPage = ref(1);
const recPageSize = ref(15);
const recShown = computed<RecEntry[]>(() =>
  recRowEntries.value.slice((recPage.value - 1) * recPageSize.value, recPage.value * recPageSize.value)
);
/** 筛选/差集定位变化 → 回第 1 页（数据缩水导致的越界由 Pagination 自身收敛） */
watch([recFilter, recDiff], () => { recPage.value = 1; });

const recPageRows = computed<RecEntry[]>(() => {
  const seen = new Set<string>();
  const out: RecEntry[] = [];
  for (const e of recShown.value) {
    if (e.kind === "group") { seen.add(e.group.parentAgent); out.push(e); }
    else {
      const key = e.row.parentAgent || "未归属";
      if (!seen.has(key)) {
        const found = recFlat.value.find((x) => x.kind === "group" && x.group.parentAgent === key);
        if (found?.kind === "group") { out.push(found); seen.add(key); }
      }
      out.push(e);
    }
  }
  return out;
});

/** 筛选后 0 行的空态文案（EG21）：把「空表体」换成可读结论——「无异常技能：N 项全部对账一致」等。
    F6-3：失效注册残留无户口簿行、不在表内，空态必须如实披露（否则与卡头「失效注册 N」pill 打架） */
const recEmptyText = computed<string>(() => {
  const total = recReport.value?.summary.total ?? 0;
  if (recDiff.value === "unregistered") return "无未注册 Skill：全部已声明";
  if (recDiff.value === "active-missing") return "无缺生效版本的 Skill：全部已生效";
  if (recDiff.value === "live") return "无完成度已上线的 Skill";
  if (recFilter.value === "unmet") return "无未达标 Skill：全部已上线";
  const orphans = recReport.value?.orphanRegistrations.length ?? 0;
  if (orphans > 0) return `无异常技能：${total} 项全部核查一致，另有 ${orphans} 条失效注册残留`;
  return `无异常技能：${total} 项全部核查一致`;
});

const recKindText = (kind: string) => ({ mainline: "主线", aux: "辅助", "handler-only": "纯函数" })[kind] || kind;
function recDotTone(row: RecRow) {
  if (row.diff === "unregistered") return "error";
  if (row.completion.status === "live") return "ok";
  return "idle";
}
/** 行级异常判据（2026-10-14）：三源任一为 ✗ 即整行弱告警底——与三列 ✓/✗ 的取值同源，
    避免「列上有红 ✗ 但整行看着跟健康行一样」。
    2026-10-31 外部评审：豁免类缺项不算异常——aux 无 manifest（免注册）、
    registrationExempt（豁免）、noPromptFile（纯函数不常驻）不参与标记，
    整行不再泛红（profile-learner-model 行此前被误报成告警行） */
function recRowFlagged(row: RecRow): boolean {
  if (!row.manifest && row.kind !== 'aux') return true
  if (!row.registered && !row.registrationExempt) return true
  if (!row.active && !row.noPromptFile) return true
  return false
}
function recGateDetail(completion: SkillCompletion): string {
  const gates: Array<[string, string]> = [
    // #108：这一门只查 handler 文件是否存在（注册另有「运行注册」列），叫「handler 注册」会与邻列打架
    ["draft", "技能登记册"], ["handlerReady", "handler 文件"], ["coreReady", "core 文件"],
    ["fieldsSynced", "字段路由"], ["live", "ACTIVE prompt"],
  ];
  for (const [key, label] of gates) {
    const gate = completion.gates[key as keyof typeof completion.gates];
    if (!gate?.ok) return `${label}：${gate?.detail || "未通过"}`;
  }
  // 全过时把后端逐门槛 detail 透出来：豁免档（handler-only / 无 Prompt 文件）的信息只在 detail 里
  const notes = gates
    .map(([key, label]) => {
      const detail = completion.gates[key as keyof typeof completion.gates]?.detail
      return detail ? `${label}：${detail}` : ""
    })
    .filter(Boolean)
  return notes.length ? `全部门槛通过（${notes.join("；")}）` : "全部门槛通过"
}

// 2026-10-05：整卡折叠退役后 openPanel/recOpen 不再有意义（唯一挂载点=健康中心「对账」页签，
// 页签即展开态）；refresh/recDiff 仍暴露给潜在宿主
defineExpose({ refresh, recReport, recDiff });
</script>
<style scoped>
.sk-rec { margin-top: 0; }
.sk-rec-tools { display: flex; align-items: center; gap: var(--wf-space-2); flex-wrap: wrap; padding: 10px 14px 4px; }
.sk-rec__title { display: flex; flex-direction: column; gap: 2px; }
.sk-rec__clear { width: fit-content; }
.sk-rec-flash { animation: sk-rec-flash 1.4s ease 2; }
/* 差集定位闪烁：琥珀底走 token（暗色自动翻转，亮色档硬编码与暗色补丁已删） */
@keyframes sk-rec-flash { 0%,100% { background: transparent; } 50% { background: var(--mk-amber-bg); } }

/* 异常行弱告警底（2026-10-14）：三源任缺一项即整行染色——用户实测该行与健康行同底色，
   ✗ 只躲在三列 ✓ 中间。用 alpha 合成（不新造 token），hover 底色仍由 .mk-table 的
   tr:hover 覆盖在上；不额外加左色条（判例 47c66bc2「色条撤销」）。 */
.sk-rec-row--flagged { background: color-mix(in srgb, var(--mk-red) 6%, transparent); }

.sk-rec__pills { display: inline-flex; gap: var(--wf-space-1); margin-left: auto; flex-wrap: wrap; align-items: center; }
/* 登记册口径说明（2026-12-01）：Skill 目录徽标少于这里的登记总数，差值来自外部能力与 handler-only，
   把差值原因放在同一行，避免运营把两边当成同一集合。 */
.sk-rec__scope { font-size: var(--mk-fs-micro); color: var(--mk-faint); }
/* #106：异常徽章改成按钮后要保住徽章的观感（去 UA 按钮底色/字体差），只加可点的手感 */
.sk-rec__pillbtn { cursor: pointer; }
.sk-rec__pillbtn:hover { text-decoration: underline; }
/* 2026-11-05 去胶囊化：这一行原先把「已上线 X/Y」借 .mk-pill 当形状（那是筛选触发器），
   再靠下面这条覆盖把胶囊与徽章压成同一档高度——两个不同语义的元素硬对齐。
   现在整行都是 .mk-badge（中性读数走 --muted、异常走 --bad/--warn），形状由徽章自带，
   覆盖行整条撤除。 */
.sk-rec__skeleton { padding: 12px; }
.sk-rec-table th, .sk-rec-table td { text-align: left; }
/* 四个布尔列（配置声明/运行注册/生效版本/完成度）与差集列取居中：铺满卡片后每列 128px，
   左对齐的小绿勾会散在列左缘各处；居中后每个勾正落在自己的列头下方，列读起来是一列而不是散点。 */
.sk-rec-table th:not(:first-child), .sk-rec-table td:not(:first-child) { text-align: center; }
/* 表宽铺满卡片（2026-10-18 用户走查「右边空那么大」）。
   沿革：2026-10-14 曾把余量全归差集列（~990px 空列比勾列更刺眼）→ 2026-10-15 改 width:auto
   整表贴内容（空白从表内挪到卡内右侧，行带断在半途）→ 今日回到 100%，但余量按六列的声明宽
   比例摊开：没有哪一列独自吃掉空白，勾列间距从 83px 均匀放到 122px，卡片右侧不再留洞。 */
.sk-rec-table { width: 100%; }
.sk-rec-yn { font-weight: 700; font-size: var(--mk-fs-body); }
.sk-rec-yn--ok { color: var(--mk-green); }
.sk-rec-yn--no { color: var(--mk-red); }
/* 豁免类缺项（免注册/豁免/纯函数）：中性灰 —，不参与红绿语义（2026-10-31 外部评审） */
.sk-rec-yn--na { color: var(--mk-faint); font-weight: 400; }
/* 免注册 / 豁免 / 纯函数：语气归 mk-badge--muted，本类只留与 ✓/✗ 的间距 */
.sk-rec-tag { margin-left: 4px; vertical-align: 1px; }
.sk-rec-orphans { display: flex; align-items: center; gap: var(--wf-space-2); flex-wrap: wrap; padding: 10px 14px; border-top: 1px dashed var(--mk-line); font-size: var(--mk-fs-micro); color: var(--mk-muted); }
.sk-rec-orphans .mk-badge { margin-left: 0; }
/* 分组行不覆写内边距：单行小字单元格曾因 6px 纵向内边距落到 37px，低于 SPEC §3 的 40px 行高下限。
   跟随 .mk-table td 的档位节奏（9px 起，≥2800 档 14px）后为 43px 且随档位增长。 */
.sk-rec-group td { background: var(--mk-surface-2); border-bottom: 1px solid var(--mk-line); }
/* 分组行组名（审核 #80）：--mk-blue 在 --mk-surface-2 底上亮色仅 4.39:1（<4.5:1），
   换同色系深档 --mk-accent-deep（亮 5.68:1 / 暗 5.92:1），字号档位不动 */
.sk-rec-group__name { font-family: var(--mk-mono); font-size: var(--mk-fs-micro); font-weight: 700; color: var(--mk-accent-deep); }
.sk-rec-group__meta { font-size: var(--mk-fs-micro); color: var(--mk-faint); margin-left: 10px; }
.sk-rec-legend { display: flex; align-items: center; gap: var(--wf-space-2); flex-wrap: wrap; padding: 10px 14px; border-top: 1px solid var(--mk-line); font-size: var(--mk-fs-micro); }
.sk-rec-legend__item { display: inline-flex; align-items: center; gap: var(--wf-space-1); }
.sk-rec-legend .mk-card__meta { margin-left: auto; }

/* ===== 目录行基础样式（复制自宿主 Skills.vue 的 scoped CSS） =====
   这些类（.sk-row/.sk-cell/.sk-id-main/.sk-name-desc/.sk-dot）此前只存在于宿主
   scoped style，跨组件不生效 → 对账行健康点不可见、样式全丢。scoped 隔离机制
   不动，改为本组件自带同款声明（保持与宿主目录表视觉一致）。 */
/* 行可点由表级 .mk-table--click 承担（cursor + 键盘焦点描边），本组件不再私持 cursor */
.sk-cell { display: flex; align-items: center; gap: var(--wf-space-2); }
.sk-id-main {
  font-family: var(--mk-mono);
  font-weight: 700;
  max-width: var(--mk-cell-main-max);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.sk-name-desc {
  font-size: var(--mk-fs-micro);
  color: var(--mk-faint);
  line-height: 1.5;
  font-family: inherit;
  overflow: hidden;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  max-width: var(--mk-cell-main-max);
}
.sk-dot { width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0; }
.sk-dot--ok { background: var(--mk-green); }
.sk-dot--idle { background: var(--mk-faint); }
.sk-dot--error { background: var(--mk-red); animation: sk-blink 1.2s ease infinite; }
@keyframes sk-blink { 50% { opacity: 0.3; } }

/* 大屏档位与宿主同款（mk 体系：2000 ≈×1.15，2800 ≈×1.17，3600 ≈×1.3） */
@media (min-width: 2000px) {
  .sk-dot { width: 10px; height: 10px; }
  .sk-id-main { font-size: var(--mk-fs-micro); }
  .sk-name-desc { font-size: var(--mk-fs-micro); }
}
@media (min-width: 2800px) {
  .sk-dot { width: 12px; height: 12px; }
  .sk-id-main { font-size: var(--mk-fs-micro); }
  .sk-name-desc { font-size: var(--mk-fs-micro); }
}
@media (min-width: 3600px) {
  .sk-dot { width: 14px; height: 14px; }
  .sk-id-main { font-size: var(--mk-fs-emphasis); }
  .sk-name-desc { font-size: var(--mk-fs-body); }
}

/* 暗色模式：色值全部走 --mk-* token（surface/amber-bg/faint 随主题自动翻转），
   原先的亮色硬编码 + 暗色补丁段已删（无残留规则）。 */
</style>
