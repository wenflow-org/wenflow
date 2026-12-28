<template>
  <div :class="{ 'mk-page': !embedded }">
    <!-- 状态条（嵌入编排图时隐藏，编排页已有自己的状态栏） -->
    <div v-if="!embedded" class="mk-status" :class="cores.some((c) => c.status === 'pending-compile') ? 'mk-status--warn' : syncedCount ? 'mk-status--ok' : 'mk-status--muted'">
      <span class="mk-status__dot"></span>
      <strong class="mk-status__title">Skill 工作台</strong>
      <span class="mk-status__sep"></span>
      <!-- 三态合计口径：此前全量 no-prompt 时只显示「同步 0 / 待编译发布 0」，
           与「核心文件 N」对不上，用户以为数据没加载 -->
      <span class="mk-status__meta">核心文件 {{ cores.length }}</span>
      <span class="mk-status__meta pw-ok">同步 {{ syncedCount }}</span>
      <span class="mk-status__meta pw-warn">待编译发布 {{ pendingCount }}</span>
      <span v-if="noPromptCount" class="mk-status__meta pw-na">无 Prompt {{ noPromptCount }}</span>
      <!-- 2026-10-23：顶栏已有刷新（liveRefreshSeq → loadList），状态条不再重复一颗；
           取数失败时行内 alert 与空态仍带「重试」 -->
    </div>

    <section class="mk-card">
      <div class="mk-card__head">
        <h3 class="mk-card__title">核心文件</h3>
      </div>
      <!-- 刷新失败但已有清单（2026-10-06 审核 #139）：保留已渲染表格，行内 alert 说明数据可能过期 + 重试入口；
           无数据（首载失败）时才由下方 MkEmptyState 走整页错误态（口径同 MemoryReview / DayTimeline） -->
      <div v-if="loadError && cores.length" class="mk-alert mk-alert--row" role="alert">
        <span class="mk-alert__msg">{{ loadError }}（下表仍为上次成功加载的数据，可能已过期）</span>
        <button type="button" class="mk-alert__btn" :disabled="loading" @click="loadList">{{ loading ? '重试中…' : '重试' }}</button>
      </div>
      <div class="mk-table-scroll">
      <!-- 首载骨架屏（对齐全站「骨架替代空白」约定；此前整表无占位） -->
      <AdminSkeletonTable v-if="loading && !cores.length" :cols="6" :rows="8" flat />
      <!-- 原型 .tbl 口径：自动布局 + 单元格 nowrap（不用 fixed+colgroup 定宽），
           宽度随内容自适应、横向滚动由 .mk-table-scroll 兜底 -->
      <table v-else-if="cores.length" class="mk-table mk-table--click mk-table--nowrap pw-table">
        <thead>
          <tr>
            <th scope="col">Skill</th>
            <th scope="col">结构</th>
            <th scope="col">输出</th>
            <th title="核心文件哈希" scope="col">核心哈希</th>
            <th scope="col">状态</th>
            <th class="mk-th--right mk-c-act" scope="col">操作</th>
          </tr>
        </thead>
        <tbody>
          <!-- 键盘契约（2026-10-06 审核 #138）：本行操作列已有原生 <button>，若整行再挂
               role="button" + tabindex 会构成「按钮套按钮」的嵌套交互体（键鼠/读屏语义冲突）。
               故行保留 tr 原生语义、不聚焦：整行点击只留给指针（cursor 由 .mk-table--click 提供），
               键盘入口下沉到行内原生按钮（Tab 可达、Enter/Space 原生激活、aria-label 带 skillId 消歧）。 -->
          <tr
            v-for="item in pagedCores"
            :key="item.skillId"
            @click="openDesign(item.skillId)"
          >
            <td><code class="mono" :title="item.skillId">{{ item.skillId }}</code></td>
            <td class="mk-na">{{ item.fields }} 字段 · {{ item.channels.length }} 通道</td>
            <td class="mk-na">{{ item.outputMedia }}<template v-if="item.deltaOutput"> · delta</template></td>
            <td><code class="mono pw-hash" :title="item.coreHash">{{ shortHash(item.coreHash) }}</code></td>
            <td>
              <span class="mk-badge" :class="statusBadge(item.status)">{{ statusLabel(item.status) }}</span>
            </td>
            <td>
              <div class="mk-actions">
                <button type="button" class="mk-link" :aria-label="`指令与字段 / 发布：${item.skillId}`" @click.stop="openDesign(item.skillId)">指令与字段 / 发布 →</button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
      </div>
      <!-- 分页（标准件 · 卡脚）：清单全量在客户端，页码器切片渲染 -->
      <Pagination
        v-if="cores.length"
        v-model:page="page"
        v-model:pageSize="pageSize"
        :total="cores.length"
      />
      <MkEmptyState
        v-if="!cores.length && !loading"
        :tone="loadError ? 'error' : 'neutral'"
        :title="loadError ? '清单加载失败' : '未发现核心文件'"
        :description="loadError || ''"
        :action-text="loadError ? '重试' : ''"
        @action="loadList"
      />
    </section>
  </div>
</template>

<script setup lang="ts">
defineProps<{ embedded?: boolean }>()
import { computed, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { adminPromptWorkbenchApi } from '@/api/adminApi';
import MkEmptyState from '@/components/mk/MkEmptyState.vue';
import { errMsg, liveRefreshSeq } from './live'
import { detailPathOf } from './admin-shell/detailPaths'
import { toast } from '@/utils/toast'
import Pagination from './Pagination.vue';
import AdminSkeletonTable from './SkeletonTable.vue';

interface CoreListItem {
  skillId: string;
  fields: number;
  channels: string[];
  stateAdvance: boolean;
  deltaOutput: boolean;
  outputMedia: string;
  coreHash: string;
  publishedHash: string | null;
  status: 'synced' | 'pending-compile' | 'no-prompt';
}

const router = useRouter();
const cores = ref<CoreListItem[]>([]);
const loading = ref(false);
const loadError = ref('');

/* 滚动修复 #8：核心文件表 15 行/页（2026-10-07 由累积式「加载更多」改标准页码器：
   数据全量在客户端，页码器只切片渲染） */
const page = ref(1);
const pageSize = ref(15);
const pagedCores = computed(() => cores.value.slice((page.value - 1) * pageSize.value, page.value * pageSize.value));

const syncedCount = computed(() => countBy('synced'));
const pendingCount = computed(() => countBy('pending-compile'));
const noPromptCount = computed(() => countBy('no-prompt'));


function countBy(status: string) {
  return cores.value.filter((c) => c.status === status).length;
}

function shortHash(hash?: string | null) {
  return hash ? `${hash.slice(0, 10)}…` : '—';
}

function statusLabel(status: string) {
  if (status === 'synced') return '已同步';
  if (status === 'pending-compile') return '待编译发布';
  return '无 Prompt';
}

function statusBadge(status: string) {
  if (status === 'synced') return 'mk-badge--ok';
  if (status === 'pending-compile') return 'mk-badge--warn';
  return 'mk-badge--muted';
}

/** 编辑统一入口：Skill 详情页「协议」页签（2026-10-15 设计页平铺进详情页，落详情路径 + ?skdTab=protocol） */
function openDesign(skillId: string) {
  void router.push({ path: detailPathOf('skills', 'skill', skillId), query: { skdTab: 'protocol' } });
}

async function loadList() {
  loading.value = true;
  loadError.value = '';
  try {
    const res = await adminPromptWorkbenchApi.getCoreList();
    cores.value = res.data?.items || [];
  } catch (e) {
    /* 错误人话化走全站单源 errMsg（此前直抛 e.message，管理员会看到
       "Request failed with status code 500" 之类的原始英文）。
       刷新失败不得清空已渲染清单（2026-10-06 审核 #139，与 DayTimeline「操作失败不顶掉已渲染内容」
       同口径）：有旧数据 → 保留表格、行内 alert 提示可能过期；无数据（首载失败）→ 才走 MkEmptyState 整页错误态。 */
    loadError.value = `清单加载失败：${errMsg(e)}`;
    toast.error(loadError.value);
  } finally {
    loading.value = false;
  }
}

// ============ 新建 Skill（scaffold）已迁出管理台 ============
// 定位收敛（2026-09 拍板）：管理台只做轻运营调整（改已有 prompt/参数/发布/回滚/试跑）；
// 从 0 新建是代码级动作（scaffold 只出片段，还需 manifest/skills/index.ts/coordinator
// 三处手工接线），统一走 CLI：backend/scripts/scaffold-skill.ts（同一服务层 scaffoldSkill）。

onMounted(async () => {
  await loadList();
});
/* 顶栏刷新广播：与旧状态条刷新钮同一入口（嵌入编排图时编排页已订阅，重复触发只是多拉一次，幂等） */
watch(liveRefreshSeq, () => { void loadList() });
</script>

<style scoped>
.pw-ok { color: var(--mk-green); }
.pw-warn { color: var(--mk-amber); }
.pw-na { color: var(--mk-faint); }
.pw-hash { font-size: var(--mk-fs-micro); }
.mk-table--click tbody tr { cursor: pointer; }

/* 首列 skill id 超长时省略号截断（完整 id 挂 title）。nowrap 走表级 .mk-table--nowrap */
.pw-table td:first-child code {
  display: inline-block;
  max-width: 280px;
  overflow: hidden;
  text-overflow: ellipsis;
  vertical-align: bottom;
}

/* HIGHRES-B-04（2026-12-19）：≥3400 字级档（--mk-admin-fs-body 20px）下，20px 等宽字体把
   profile-concept-consolidate 等 skill id 撑到 316px，超过 280px 上限被截成单省略号。
   首列列宽 ~984px 有大量余量，本档解除 max-width 上限，完整显示 skill id（≤3399 不变）。 */
@media (min-width: 3400px) {
  .pw-table td:first-child code {
    max-width: none;
  }
}

/* ========== 大屏/4K 适配（全站 mk 体系档位：≥2000px 字号放大；zoom 档 ≥2800px→1.15、≥3600px→1.3） ========== */
@media (min-width: 2000px) {
    .pw-hash { font-size: var(--mk-fs-micro); }
}
@media (min-width: 2800px) {
    .pw-hash { font-size: var(--mk-fs-micro); }
}
@media (min-width: 3600px) {
  /* 4K（zoom 1.3 档）：字号继续放大，与表格正文对齐 */
    .pw-hash { font-size: var(--mk-fs-body); }
}
</style>
