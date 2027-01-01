<template>
  <div class="paths v2-page">
    <V2Nav />

    <main class="paths__main">
      <!-- 顶部全宽蓝色横幅已删（2026-11-06 走查）：正下方第一张卡就是这条正在生成的路径，
           横幅是同一句「生成中」的第四遍；「页面会自动刷新」又和卡里那颗手动「刷新状态」
           按钮互相打架（一个说自动、一个让手动）。状态只说一次 = 卡片自己说。 -->

      <!-- 页头（2026-11-07 恢复）：2026-11-05 曾整块撤除（理由：顶栏已写「学习路径」，
           页内 h2「我的学习路径」是同一句复读），但空态页因此顶部只剩一块居中图标，
           与「知识图谱」空态并排看时本页秃一截（用户「我喜欢图谱的空态设计，上面有点文案」）。
           现按图谱模板恢复，且只留 h1 = 页名 + 一行副标题，不再出现「我的学习路径」
           这种复读式 h2；「新目标」仍只在下方控制栏，页头不放按钮。
           「新建目标」每屏只保留一个入口（2026-10-09 用户反馈：空态 CTA、列表尾虚线条
           与页头短钮三处并存是重复）——空态显示居中「规划第一个目标」，有路径后本按钮
           是唯一入口（原列表尾 wf-newpath 虚线条已随本次反馈移除）。 -->
      <header class="paths__head">
        <div>
          <h1>学习路径</h1>
          <p>目标拆成的阶段、任务与完成进度</p>
        </div>
      </header>

      <!-- 加载 -->
      <div v-if="loading" class="paths__loading">
        <SkeletonLoader variant="list" :count="4" />
      </div>

      <!-- 失败：整页终态走统一结果组件（newui/home wf-error 形态：图标盘 + 标题 + 重试） -->
      <V2ResultState
        v-else-if="loadError"
        tone="error"
        title="路径加载失败"
        description="网络或服务暂时不可用。"
        action-text="重试"
        @action="load"
      />

      <template v-else>
        <!-- 工具栏（2026-11-06 §2 顶栏一行化）：左「状态切换芯片」+ 右「搜索 / 排序 / 新目标」。
             原先独立的「共 X 条路径」一行已删——左侧「全部 N」芯片写着同一个数字，再报一次是同屏复读。
             ≥1024 左状态右操作同一条基准线；≤1023 芯片行收进「全部状态 ▾」弹层，
             搜索 + 新目标一行、排序与筛选落到第二行。
             无任何路径时整区隐藏：空态下五个「0」芯片是噪音（2026-09-24 全新账号走查发现） -->
        <div v-if="cards.length" class="paths__toolbar">
          <div class="filters" role="group" aria-label="按状态筛选">
            <!-- aria-pressed（2026-12-05 矩阵探针）：这组按钮是单选语义，却只有
                 `.filter--active` 这个纯视觉标记——读屏用户听不到「当前选中哪个」。
                 补 pressed 状态，视觉与语义同源（都读 filter === f.key）。 -->
            <button
              v-for="f in filterList"
              :key="f.key"
              type="button"
              class="filter"
              :class="{ 'filter--active': filter === f.key }"
              :aria-pressed="filter === f.key"
              @click="filter = f.key"
            >
              {{ f.label }} <b>{{ f.count }}</b>
            </button>
          </div>

          <div class="paths__tools">
            <label class="paths__search">
              <Search :size="15" :stroke-width="1.75" aria-hidden="true" />
              <input
                v-model="search"
                type="search"
                placeholder="搜索路径标题或内容"
                aria-label="搜索学习路径"
              />
              <button v-if="search" type="button" class="paths__search-clear" aria-label="清空搜索" @click="search = ''">×</button>
            </label>
            <button type="button" class="paths__new-goal" @click="router.push('/goal-conversation')">
              <Plus :size="15" :stroke-width="2" aria-hidden="true" />
              新目标
            </button>
            <label class="paths__sort">
              <div class="paths__sort-select">
                <MkSelect v-model="sort" :options="SORT_OPTIONS" aria-label="排序方式" borderless />
              </div>
            </label>
            <!-- 窄屏筛选入口（批13）：显示当前状态，≤1023 才出现（桌面用左侧芯片行） -->
            <button
              type="button"
              class="paths__filter-btn"
              :aria-expanded="filterSheetOpen ? 'true' : 'false'"
              @click="filterSheetOpen = true"
            >
              {{ filter === 'all' ? '全部状态' : activeFilterLabel }} ▾
            </button>
          </div>
        </div>

        <!-- 窄屏筛选弹层（批13）：≤1023 芯片行收进「全部状态 ▾」（在工具栏右组里）
             单选即点即生效并收起。 -->
        <div v-if="filterSheetOpen" class="paths__filter-mask" @click.self="filterSheetOpen = false">
          <div class="paths__filter-sheet" role="dialog" aria-label="筛选路径">
            <div class="paths__filter-head">
              <strong>筛选路径</strong>
              <button type="button" class="paths__filter-close" aria-label="关闭" @click="filterSheetOpen = false">×</button>
            </div>
            <button
              v-for="f in filterList"
              :key="f.key"
              type="button"
              class="paths__filter-opt"
              :class="{ 'is-active': filter === f.key }"
              @click="filter = f.key; filterSheetOpen = false"
            >
              <span>{{ f.label }}</span>
              <b>{{ f.count }}</b>
              <i v-if="filter === f.key" class="paths__filter-tick" aria-hidden="true">✓</i>
            </button>
          </div>
        </div>

        <!-- 卡片列表 -->
        <div v-if="visibleCards.length" class="cards">
          <article
            v-for="card in visibleCards" :key="card.id" class="pcard" :class="`pcard--${card.kind}`"
            @click="openPath(card)" @mouseenter="prefetchPathDetail(card.id).catch(() => {})" @focusin="prefetchPathDetail(card.id).catch(() => {})" @pointerdown="prefetchPathDetail(card.id).catch(() => {})"
          >
            <div class="pcard__head">
              <div class="pcard__head-main">
                <h3 class="pcard__title" :title="card.title">
                  <!-- 标题是真链接：键盘 Tab/读屏由此进入详情（整卡点击只是鼠标便利，批18）；HOME-08 按标点/空格插 <wbr> 断行 -->
                  <router-link :to="'/learning-path/' + card.id" @click.stop><template v-for="(seg, si) in titleSegments(card.title)" :key="si">{{ seg }}<wbr v-if="si < titleSegments(card.title).length - 1"></template></router-link>
                </h3>
                <!-- 置顶标记：列表已按置顶优先排好，这里再给一个可读状态，避免「为什么它在最前」无从判断 -->
                <p v-if="card.pinned" class="pcard__pinned">
                  <Pin :size="12" aria-hidden="true" />已置顶
                </p>
                <!-- 副行按原型 wf-pathitem__sub（12px faint）：课时 · 时长；后端没有目标日期字段，不编造 -->
                <p v-if="card.sub" class="pcard__sub">{{ card.sub }}</p>
                <!-- 时间锚点（2026-11-11 走查）：四张卡都写「已完成 / 100%」时分不出新旧。
                     可见文案用相对时间，title 给绝对时间与创建时间，需要精确核对时可直接看。 -->
                <p v-if="card.anchorText" class="pcard__anchor" :title="card.anchorTitle">{{ card.anchorText }}</p>
                <!-- 只在已有阶段可学的渐进式卡上出现（生成中整卡不显示这句，否则尚无「已就绪部分」）；
                     长句允许换行，1440 三栏下不再被单行 ellipsis 截成「已就绪部分可继…」。 -->
                <p v-if="card.designActive && card.kind !== 'generating'" class="pcard__anchor pcard__anchor--note">后续课程准备中，已就绪部分可继续学习</p>
              </div>
              <div class="pcard__head-right">
                <!-- HOME-08：状态徽章移出标题行（已完成卡标题 224→284）：已完成进 foot、生成中进 phaseText 行、待重试进 actions 行 -->
                <PathCardMenu
                  :card="card"
                  @retry="doRetry(card)"
                  @pin="togglePin(card)"
                  @rename="openRename(card)"
                  @archive="askArchive(card)"
                  @delete="askDelete(card)"
                />
              </div>
            </div>

            <!-- ready/completed：原型 wf-pathcard__foot 两段式——分隔线 + 8px 进度条 + 两端数字 -->
            <template v-if="card.kind === 'ready' || card.kind === 'completed'">
              <div class="pcard__foot">
                <div class="pcard__bar"><i :style="{ width: card.percent + '%' }"></i></div>
                <div class="pcard__nums">
                  <span>整体 {{ card.percent }}%</span>
                  <span class="pcard__nums-right">
                    <span v-if="card.kind === 'completed'" class="pcard__badge" :class="badgeCls(card)">{{ statusLabel(card) }}</span>
                    <span v-if="card.stages">第 {{ Math.max(1, Math.min(card.stageDone + 1, card.stages)) }} / {{ card.stages }} 阶段</span>
                    <router-link :to="`/learning-path/${card.id}`" class="pcard__resume" @click.stop>{{ card.kind === 'completed' ? '查看 →' : '继续 →' }}</router-link>
                  </span>
                </div>
              </div>
            </template>

            <!-- generating：生成中（不做假骨架填高：真实信息只有 phaseText 与刷新，2026-09-23 批18） -->
            <template v-else-if="card.kind === 'generating'">
              <div class="pcard__generating">
                <span class="pcard__badge" :class="badgeCls(card)">{{ statusLabel(card) }}</span>
                <span class="spinner--sm spinner" style="border-color: color-mix(in srgb, var(--cyan) 30%, transparent); border-top-color: var(--cyan);"></span>
                <span>{{ card.phaseText }}</span>
              </div>
            </template>

            <!-- failed：待重试 -->
            <template v-else>
              <div class="pcard__fail-reason">{{ failReasonText(card) }}</div>
              <div class="pcard__actions">
                <span class="pcard__badge" :class="badgeCls(card)">{{ statusLabel(card) }}</span>
                <button type="button" class="btn-primary" :class="{ 'btn-primary--off': retrying === card.id }" @click.stop="doRetry(card)">
                  <span v-if="retrying === card.id" class="spinner spinner--sm"></span>
                  {{ retrying === card.id ? buildGenerationRetryCopy(card.retryType).pending : card.retryLabel }}
                </button>
              </div>
            </template>
          </article>
        </div>

        <!-- 页面级空态（2026-11-06 走查「空态设计不一样」）：与图谱/学习历史同一套
             V2ResultState——66px 图标盘 + 标题 + 说明 + 主动作。
             说明句 2026-11-07 改写：原句 23 字在 36ch（≈21 个汉字）的说明列上折成
             「…学习路 / 径。」，末行只剩一个字（孤字）；新句 31 字折成 20/11 两行，
             且不再与下方按钮「规划第一个目标」重复同一句开头。 -->
        <V2ResultState
          v-else-if="cards.length === 0"
          tone="empty"
          title="还没有学习路径"
          action-text="开始规划"
          @action="router.push('/goal-conversation')"
        />

        <!-- 筛选/搜索空态：同样并入统一结果组件（图标盘 + 标题 + 说明 + 动作）。
             原先这里自绘三条灰胶囊 + 一行小字，与「知识图谱」的空态不是一套
             （2026-11-06 0 部署 UI 检查）。 -->
        <V2ResultState
          v-else
          tone="empty"
          :title="emptyText"
          :description="emptyHint"
          :action-text="emptyActionText"
          @action="onEmptyAction"
        />
      </template>
    </main>

    <PathRenameDialog
      :open="!!renameTarget"
      :initial-title="renameTarget?.title ?? ''"
      :busy="renameBusy"
      :error="renameError"
      @submit="submitRename"
      @cancel="closeRename(true)"
    />

    <!-- 删除 / 归档确认弹窗：挂在页面级（Teleport to body），避免撑高卡片破坏列表对齐 -->
    <PathInlineConfirm
      v-if="confirmDialog"
      :key="`${confirmDialog.kind}:${confirmDialog.card.id}`"
      :kind="confirmDialog.kind"
      :card-id="confirmDialog.card.id"
      :title="confirmDialog.card.title"
      :lessons="confirmDialog.card.lessons"
      :stages="confirmDialog.card.stages"
      :busy="confirmDialog.busy"
      :message="confirmDialog.kind === 'archive' ? CONFIRM_ARCHIVE_PATH_MSG : undefined"
      @confirm="confirmDialog.kind === 'delete' ? doDelete(confirmDialog.card) : doArchive(confirmDialog.card)"
      @cancel="confirmDialog.kind === 'delete' ? cancelDelete(confirmDialog.card.id) : cancelArchive(confirmDialog.card.id)"
    />

    <!-- AI 生成提示 + 页脚：一起沉底 -->
    <div class="paths__foot">
      <!-- R13：0 条路径（空态/加载/失败）时页面没有 AI 生成内容，声明随之隐藏；
           有路径卡片才挂「内容由 AI 生成」。 -->
      <div v-if="!loading && !loadError && cards.length" class="paths__ai-note">
        <AiContentNote />
      </div>
      <V2Footer />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { Pin, Plus, Search } from 'lucide-vue-next';
import request, { AI_REQUEST_TIMEOUT } from '@/utils/api';
import { toast } from '@/utils/toast';
import { learningAPI } from '@/api/learning';
import { updateLearningPath } from '@/api/learningPathActions';
import { prefetchPathDetail } from './path-detail/pathDetailCache';
import V2Nav from './V2Nav.vue';
import AiContentNote from '@/components/AiContentNote.vue';
import V2Footer from './V2Footer.vue';
import SkeletonLoader from '@/components/ui/SkeletonLoader.vue';
import V2ResultState from '@/components/ui/V2ResultState.vue';
import MkSelect from '@/components/mk/MkSelect.vue';
import PathCardMenu from './PathCardMenu.vue';
import PathRenameDialog from './PathRenameDialog.vue';
import PathInlineConfirm from './PathInlineConfirm.vue';
import { normalizePathCard, phaseTextOf, titleSegments, type CardKind, type PathCard } from './learningPathCardModel';
import { buildGenerationRetryCopy, isDesignPollingActive } from './learningPathProgress';
import { focusAfterPathRemoved, focusPathActionsTrigger } from './pathInlineConfirm';

/* 复读单源化：生成结果 toast 在轮询/手动刷新两条路径各一份；归档确认文案由确认条组件渲染 */
const CONFIRM_ARCHIVE_PATH_MSG = '归档后将从你的路径列表移除，无法继续学习；学习记录会保留，暂不支持自助恢复，如需恢复请联系管理员。';
const GEN_DONE_TAIL = '已生成，可以开始了';

const route = useRoute();
const router = useRouter();
const cards = ref<PathCard[]>([]);
const loading = ref(true);
const loadError = ref(false);
type FilterKey = 'all' | 'ready' | 'completed' | 'generating' | 'failed';
const FILTER_KEYS: FilterKey[] = ['all', 'ready', 'completed', 'generating', 'failed'];
/* 筛选态入 URL（?filter=）：返回/刷新/分享都不丢（此前存组件 ref，返回列表重置回「全部」）。
   all 时删键保持 URL 干净；replace 不清 from=goal 等同页既有 query。 */
const filter = ref<FilterKey>(
  FILTER_KEYS.includes(route.query.filter as FilterKey) ? (route.query.filter as FilterKey) : 'all'
);
/* 搜索（q 入 URL，与 filter 同口径：返回/刷新不丢）与排序（运行态，不入 URL） */
const search = ref(typeof route.query.q === 'string' ? route.query.q : '');
type PathSortKey = 'default' | 'progress';
const SORT_OPTIONS: ReadonlyArray<{ value: PathSortKey; label: string }> = [
  { value: 'default', label: '默认' },
  { value: 'progress', label: '按进度' }
];
const sort = ref<PathSortKey>('default');
const retrying = ref('');
const deleting = ref('');
/** 生成状态轮询连续失败计数（超过阈值停止空转） */
const pollFailCount = ref(0);

const deleteBusy = ref(false);
/** 归档确认/提交状态 */
const archiving = ref('');
const archiveBusy = ref(false);
/** 置顶乐观更新在途卡 id（防连点/并发） */
const pinning = ref('');
/** 重命名弹层状态（标题草稿/焦点圈定在 PathRenameDialog 内） */
const renameTarget = ref<PathCard | null>(null);
const renameError = ref('');
const renameBusy = ref(false);

/** 拉取最新列表并归一为卡片（不切 loading/loadError）；供首屏、轮询与卡片操作后刷新共用 */
async function refreshCards(): Promise<boolean> {
  try {
    const list = await learningAPI.getPaths();
    cards.value = (list as unknown as Array<Record<string, any>>).map(normalizePathCard);
    schedulePolling();
    return true;
  } catch {
    return false;
  }
}

async function load() {
  loading.value = true;
  loadError.value = false;
  try {
    if (!(await refreshCards())) loadError.value = true;
  } finally {
    loading.value = false;
  }
}

/* ---------- 生成中轮询 ---------- */
let pollTimer = 0;
function schedulePolling() {
  window.clearTimeout(pollTimer);
  // 生成中的整卡 + 可学但后续设计在跑的卡都要轮询：前者等挂载完成，后者等新阶段设计完成。
  if (!cards.value.some((c) => c.kind === 'generating' || c.designActive)) return;
  pollTimer = window.setTimeout(pollOnce, 5000);
}

async function pollOnce() {
  const generating = cards.value.filter((c) => c.kind === 'generating' || c.designActive);
  if (!generating.length) return;
  type PollStatus = {
    card: (typeof generating)[number];
    lc: Awaited<ReturnType<typeof learningAPI.getPathGenerationStatus>>;
  };
  // 多卡并行查状态:原先串行 for 循环,N 张卡 = 每轮 N 个串行 RTT
  const results = await Promise.allSettled(
    generating.map(async (c): Promise<PollStatus> => ({ card: c, lc: await learningAPI.getPathGenerationStatus(c.id) }))
  );
  const settled = results.filter(
    (r): r is Extract<(typeof results)[number], { status: 'fulfilled' }> => r.status === 'fulfilled'
  );
  // 生成卡：phase ready / failed / stale 即收口；可学卡：设计 run 离开 queued/processing 即收口。
  const finished = settled.filter(({ value: { card, lc } }) => (
    card.kind === 'generating'
      ? (lc.phase === 'ready' || lc.status === 'failed' || lc.status === 'stale')
      : !isDesignPollingActive(lc)
  ));
  if (finished.length) {
    for (const r of finished) {
      // 可学卡的后台设计收口不弹「整条路径生成完成」的 toast——它本来就能学，
      // 新阶段会随 load() 静默出现；只有整卡生成/失败才提示。
      if (r.value.card.kind !== 'generating') continue;
      if (r.value.lc.phase === 'ready') toast.success(`「${r.value.card.title}」${GEN_DONE_TAIL}`);
      else toast.error(`「${r.value.card.title}」${buildGenerationRetryCopy(r.value.lc.retryType).title}，可重试`);
    }
    await load();
    return;
  }
  // core 完成后后端才把占位名「个性化学习路径」换成正式标题并写入阶段；阶段一推进就静默重拉列表，
  // 别让卡片顶着旧标题等到整条 ready（也不能走 load()：那会闪整页骨架）。
  const phaseAdvanced = settled.some(({ value: { card, lc } }) => (
    card.kind === 'generating' && (
      (!!card.lifecyclePhase && !!lc.phase && card.lifecyclePhase !== lc.phase)
      // R15：标题仍是无目标兜底「你的学习路径」时，每次轮询都静默重拉——后端 goalTitle 投影或
      // core 落库的正式标题到位后立刻接住，不把空洞兜底名留在卡上。
      || card.title === '你的学习路径'
    )
  ));
  if (phaseAdvanced) {
    if (!(await refreshCards())) schedulePolling();
    return;
  }
  for (const r of settled) {
    const { card, lc } = r.value;
    // 与首屏 normalize 共用同一处文案（走查 #15：两处各写一份时轮询会吞掉时长承诺）
    // 整卡生成中（尚无阶段可学）不置 designActive：避免挂出「后续课程准备中，已就绪部分可继续学习」。
    card.designActive = card.kind === 'generating' ? false : isDesignPollingActive(lc);
    if (card.kind === 'generating') card.phaseText = phaseTextOf(lc);
  }
  const failCount = results.length - settled.length;
  // 单条失败静默累计;连续失败过多说明状态接口异常,停止空转轮询
  if (failCount > 0 && failCount >= generating.length && pollFailCount.value >= 6) {
    toast.warning('生成状态查询失败，请手动刷新');
    return;
  }
  if (failCount >= generating.length) {
    pollFailCount.value += 1;
  } else {
    pollFailCount.value = 0;
  }
  schedulePolling();
}

async function doRetry(card: PathCard) {
  if (retrying.value) return;
  // 手动重试：重置断路器计数（用户主动重试应重新计数）
  pollFailCount.value = 0;
  retrying.value = card.id;
  try {
    if (card.retryType === 'stage_design') {
      await learningAPI.retryPathEnrichment(card.id);
    } else {
      await learningAPI.retryPathGeneration(card.id);
    }
    const copy = buildGenerationRetryCopy(card.retryType);
    toast.info(copy.submitted);
    const idx = cards.value.findIndex((c) => c.id === card.id);
    if (idx >= 0) cards.value[idx] = { ...cards.value[idx], kind: 'generating', phaseText: copy.submitted };
    schedulePolling();
  } catch {
    toast.error(buildGenerationRetryCopy(card.retryType).submitError);
  } finally {
    retrying.value = '';
  }
}

function askDelete(card: PathCard) {
  archiving.value = '';
  deleting.value = card.id;
}

/* 关闭确认后取消按钮/ Esc 的落点：卡片还在，焦点还给该卡的 ⋯ 触发器（由确认条 onMounted 聚焦取消） */
function cancelDelete(cardId: string) {
  if (deleteBusy.value) return;
  deleting.value = '';
  void nextTick(() => focusPathActionsTrigger(cardId));
}

async function doDelete(card: PathCard) {
  if (deleteBusy.value) return;
  const index = visibleCards.value.findIndex((c) => c.id === card.id);
  deleteBusy.value = true;
  let removed = false;
  try {
    await request.delete(`/learning/paths/${card.id}`, { timeout: AI_REQUEST_TIMEOUT });
    cards.value = cards.value.filter((c) => c.id !== card.id);
    removed = true;
    toast.success(`已删除「${card.title}」`);
  } catch {
    toast.error('删除失败，请稍后再试');
  } finally {
    deleteBusy.value = false;
    deleting.value = '';
    await nextTick();
    /* 成功：卡片没了，焦点落到原位置的下一条 ⋯（无卡则页面标题）；失败：卡片还在，回触发器 */
    if (removed) focusAfterPathRemoved(index);
    else focusPathActionsTrigger(card.id);
  }
}

/* ---------- 置顶 / 重命名 / 归档（PATCH /learning/paths/:pathId） ---------- */

function apiErrorMessage(error: unknown, fallback: string): string {
  const message = (error as { message?: unknown } | null)?.message;
  return typeof message === 'string' && message.trim() ? message.trim() : fallback;
}

function patchCard(id: string, patch: Partial<Pick<PathCard, 'title' | 'pinned'>>) {
  cards.value = cards.value.map((c) => (c.id === id ? { ...c, ...patch } : c));
}

async function togglePin(card: PathCard) {
  if (pinning.value) return;
  const nextPinned = !card.pinned;
  pinning.value = card.id;
  // 乐观更新：先落置顶标记给即时反馈；失败还原并提示，成功后按服务端顺序刷新列表。
  patchCard(card.id, { pinned: nextPinned });
  try {
    await updateLearningPath(card.id, { pinned: nextPinned });
    toast.success(nextPinned ? `已置顶「${card.title}」` : `已取消置顶「${card.title}」`);
    if (!(await refreshCards())) toast.warning('操作已保存，但列表刷新失败，请稍后刷新页面');
  } catch (error) {
    patchCard(card.id, { pinned: !nextPinned });
    toast.error(apiErrorMessage(error, nextPinned ? '置顶失败，请稍后再试' : '取消置顶失败，请稍后再试'));
  } finally {
    pinning.value = '';
  }
}

function openRename(card: PathCard) {
  archiving.value = '';
  deleting.value = '';
  renameError.value = '';
  renameTarget.value = card;
}

async function closeRename(restoreFocus: boolean) {
  if (renameBusy.value) return;
  const cardId = renameTarget.value?.id ?? '';
  renameTarget.value = null;
  renameError.value = '';
  if (restoreFocus && cardId) {
    await nextTick();
    focusPathActionsTrigger(cardId);
  }
}

async function submitRename(title: string) {
  const card = renameTarget.value;
  if (!card || renameBusy.value) return;
  renameBusy.value = true;
  renameError.value = '';
  try {
    const updated = await updateLearningPath(card.id, { title });
    const savedTitle = updated?.title || title;
    patchCard(card.id, { title: savedTitle });
    toast.success(`已重命名为「${savedTitle}」`);
    renameBusy.value = false;
    await closeRename(true);
    if (!(await refreshCards())) toast.warning('重命名已保存，但列表刷新失败，请稍后刷新页面');
  } catch (error) {
    renameBusy.value = false;
    // 失败不关闭弹层、不改本地标题：原值保留，错误在弹层内 + toast 同时提示。
    const message = apiErrorMessage(error, '重命名失败，请稍后再试');
    renameError.value = message;
    toast.error(message);
  }
}

function askArchive(card: PathCard) {
  deleting.value = '';
  archiving.value = card.id;
}

function cancelArchive(cardId: string) {
  if (archiveBusy.value) return;
  archiving.value = '';
  void nextTick(() => focusPathActionsTrigger(cardId));
}

async function doArchive(card: PathCard) {
  if (archiveBusy.value) return;
  archiveBusy.value = true;
  const before = cards.value;
  const index = visibleCards.value.findIndex((c) => c.id === card.id);
  // 乐观隐藏：确认后立刻从列表消失；失败用服务端/原快照还原并提示。
  cards.value = cards.value.filter((c) => c.id !== card.id);
  archiving.value = '';
  await nextTick();
  focusAfterPathRemoved(index);
  try {
    await updateLearningPath(card.id, { archived: true });
    toast.success(`已归档「${card.title}」，已移出列表且无法继续学习；如需恢复请联系管理员`);
    if (!(await refreshCards())) toast.warning('归档已保存，但列表刷新失败，请稍后刷新页面');
  } catch (error) {
    if (!(await refreshCards())) cards.value = before;
    await nextTick();
    focusPathActionsTrigger(card.id);
    toast.error(apiErrorMessage(error, '归档失败，请稍后再试'));
  } finally {
    archiveBusy.value = false;
  }
}

const confirmDialog = computed(() => {
  const id = deleting.value || archiving.value;
  const card = id ? cards.value.find((c) => c.id === id) : undefined;
  if (!card) return null;
  const kind = deleting.value ? ('delete' as const) : ('archive' as const);
  return { kind, card, busy: kind === 'delete' ? deleteBusy.value : archiveBusy.value };
});

watch([renameTarget, confirmDialog], ([rename, confirm]) => {
  document.body.style.overflow = rename || confirm ? 'hidden' : '';
});

const countOf = (k: CardKind) => cards.value.filter((c) => c.kind === k).length;

/** 整卡可点击：进入路径详情页。卡片 hover/focus/pointerdown 已预热详情缓存（见模板）；
    路由守卫还会兜底 await 一次预取；两者命中同一缓存，点开即完整内容、不闪整页 loading。 */
function openPath(card: PathCard) {
  router.push(`/learning-path/${card.id}`);
}

const filterList = computed(() => [
  { key: 'all' as const, label: '全部', count: cards.value.length },
  { key: 'ready' as const, label: '进行中', count: countOf('ready') },
  { key: 'completed' as const, label: '已完成', count: countOf('completed') },
  { key: 'generating' as const, label: '生成中', count: countOf('generating') },
  { key: 'failed' as const, label: '待重试', count: countOf('failed') }
]);

/* 移动端筛选弹层（批13）：Esc 关闭 + 开启时锁页面滚动 */
const filterSheetOpen = ref(false);
const activeFilterLabel = computed(() => filterList.value.find((f) => f.key === filter.value)?.label || '全部');
function onFilterSheetKey(e: KeyboardEvent) {
  if (e.key === 'Escape') filterSheetOpen.value = false;
}
watch(filterSheetOpen, (open) => {
  if (open) {
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', onFilterSheetKey);
  } else {
    document.body.style.overflow = '';
    window.removeEventListener('keydown', onFilterSheetKey);
  }
});

/** §7 空态微文案：≤20 字、去机制解释；三种空态各一句，不再补第二句因果或说明 */
const emptyText = computed(() => {
  if (search.value) return '没有匹配的路径';
  if (cards.value.length === 0) return '还没有学习路径';
  return '该状态下还没有路径';
});

/** 空态补一句「下一步能做什么」（标题保持 ≤20 字，说明行给动作指向） */
const emptyHint = computed(() => {
  if (search.value) return '换个关键词试试。';
  return '';
});
const emptyActionText = computed(() => {
  if (cards.value.length === 0) return '开始规划';
  return search.value ? '清除搜索' : '查看全部';
});
function onEmptyAction() {
  if (cards.value.length === 0) {
    router.push('/goal-conversation');
    return;
  }
  if (search.value) search.value = '';
  else filter.value = 'all';
}

const visibleCards = computed(() => {
  let list = cards.value;
  if (filter.value !== 'all') list = list.filter((c) => c.kind === filter.value);
  const kw = search.value.trim().toLowerCase();
  if (kw) list = list.filter((c) => (c.title + ' ' + c.desc).toLowerCase().includes(kw));
  if (sort.value === 'progress') list = [...list].sort((a, b) => b.percent - a.percent);
  return list;
});

/* 筛选态 ↔ URL 双向同步：点芯片 replace 进 query（不产生历史项）；
   浏览器返回/前进时从 query 恢复筛选（filterSheetOpen/sort 等运行态不进 URL） */
watch(filter, (v) => {
  const q = { ...route.query };
  if (v === 'all') delete q.filter;
  else q.filter = v;
  void router.replace({ query: q }).catch(() => {});
});
watch(
  () => route.query.filter,
  (v) => {
    const next: FilterKey = FILTER_KEYS.includes(v as FilterKey) ? (v as FilterKey) : 'all';
    if (filter.value !== next) filter.value = next;
  }
);
watch(search, (v) => {
  const q = { ...route.query };
  if (v) q.q = v;
  else delete q.q;
  void router.replace({ query: q }).catch(() => {});
});
watch(
  () => route.query.q,
  (v) => {
    const next = typeof v === 'string' ? v : '';
    if (search.value !== next) search.value = next;
  }
);

function statusLabel(card: PathCard) {
  if (card.kind === 'completed') return '已完成';
  if (card.kind === 'ready') return '进行中';
  if (card.kind === 'generating') return '生成中';
  return buildGenerationRetryCopy(card.retryType).title;
}

/** 旧接口的通用失败兜底也按真实重试类型展示；具体错误原因原样保留。 */
function failReasonText(card: PathCard): string {
  return buildGenerationRetryCopy(card.retryType, card.errorText).reason;
}
function badgeCls(card: PathCard) {
  if (card.kind === 'completed') return 'pcard__badge--green';
  if (card.kind === 'ready') return 'pcard__badge--blue';
  if (card.kind === 'generating') return 'pcard__badge--cyan';
  return 'pcard__badge--red';
}

onMounted(() => {
  load();
});

onBeforeUnmount(() => {
  filterSheetOpen.value = false;
  window.clearTimeout(pollTimer);
  document.body.style.overflow = '';
});
</script>

<style scoped>
.paths__main {
  max-width: 1080px; margin: 0 auto;
  padding: 24px 28px 48px;
  display: grid; gap: 18px;
}
/* 页头（2026-11-07 恢复，解剖对齐 V2KnowledgeMap 的 .km__head）：
   h1 是文档里唯一可见的一级标题，主 Tab 切换时本页顶边与学习状态/知识图谱同一条线。
   副标题只讲本页独有的东西（阶段/任务/进度），不复述页名。 */
.paths__head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: var(--wf-space-3);
  padding-bottom: 2px;
}
.paths__head h1 { margin: 0; font-size: calc(22px * var(--mk-fs-scale)); font-weight: 800; color: var(--ink); }
.paths__head p { margin: 3px 0 0; font-size: calc(13px * var(--mk-fs-scale)); color: var(--muted); }
/* ghost「新目标」＝原型 wf-btn--ghost（surface 底 + line 描边 + muted 字）
   高度收敛 36（§1 工具栏控件 34–36 档）：与搜索框 / 排序触发器同一条基准线 */
.paths__new-goal {
  display: inline-flex; align-items: center; gap: 6px;
  min-height: 36px; padding: 0 14px;
  /* 16 → 8（2026-11-05 去肥胖化）：工具条里与搜索框同档控件圆角 */
  border: 1px solid var(--line); border-radius: var(--wf-radius-md);
  background: var(--surface); color: var(--muted);
  font-family: inherit; font-size: calc(13px * var(--mk-fs-scale)); font-weight: 700;
  cursor: pointer;
  /* 防折行/防压缩（2026-11-06 走查 图2）：窄屏 2×2 网格里 auto 轨道可被压到 min-content，
     中文的 min-content 是 1 个字 →「新目标」被挤成竖排三行、按钮变窄高方块。
     nowrap 同时把 min-content 抬回整句宽度，轨道再也压不动它。 */
  white-space: nowrap; flex: 0 0 auto;
  transition: border-color 0.15s ease, color 0.15s ease, background-color 0.15s ease;
}
.paths__new-goal:hover {
  border-color: color-mix(in srgb, var(--blue) 35%, transparent);
  color: var(--blue-deep);
}
/* 工具栏（2026-11-06 §2 一行化）：左「状态切换芯片」、右「搜索 + 排序 + 新目标主按钮」
   同一条基准线（≥1024 基准成立，≤1023 由文件末尾媒体块改纵向 + 收弹层）。
   「共 X 条路径」独立占行已删——左芯片「全部 N」写着同一个数字。 */
.paths__toolbar { display: flex; align-items: center; gap: var(--wf-space-4); min-width: 0; }
.paths__tools { display: flex; align-items: center; gap: 10px; margin-left: auto; min-width: 0; }
.paths__search {
  flex: 1 1 220px; max-width: 420px;
  display: flex; align-items: center; gap: var(--wf-space-2);
  padding: 0 12px; min-height: 36px;
  /* 胶囊 → 8px 控件圆角、描边弱化（2026-11-05 去肥胖化）：成熟 UI 的输入框是小圆角矩形，
     全圆胶囊把搜索框读成"按钮"；描边降为发丝（--line 本色已是低对比，这里不再加粗） */
  background: var(--surface); border: 1px solid var(--line); border-radius: var(--wf-radius-md);
  color: var(--faint);
  transition: border-color var(--wf-duration-fast, 120ms) ease, box-shadow var(--wf-duration-fast, 120ms) ease;
}
.paths__search:focus-within {
  border-color: var(--blue);
  box-shadow: var(--mk-focus-ring); /* 全站唯一一圈 */
}
.paths__search input {
  flex: 1; min-width: 0; min-height: 36px; border: 0; background: none; font: inherit; font-size: calc(13px * var(--mk-fs-scale));
  color: var(--ink); outline: none;
}
.paths__search input::placeholder { color: var(--faint); }
.paths__search-clear { border: 0; background: none; padding: 4px; font-size: calc(15px * var(--mk-fs-scale)); color: var(--faint); cursor: pointer; line-height: 1; }
.paths__search-clear:hover { color: var(--ink); }
.paths__sort { display: flex; align-items: center; gap: 6px; font-size: calc(13px * var(--mk-fs-scale)); color: var(--muted); }
/* 排序与「全部状态」同为轻量下拉：把 MkSelect 的 12px 淡箭头抬到 14px/--muted，
   避免手机档只剩「默认」两个字、看不出可展开（2026-12-11 C 端移动走查）。 */
.paths__sort :deep(.mk-select__trigger > svg) { width: 14px; height: 14px; color: var(--muted); }
/* 包裹层只定位，按钮视觉由 MkSelect 承担（2026-10-27 自绘下拉） */
.paths__sort-select { flex: 0 0 auto; }
/* wrapper 沉底：AI 提示与页脚一起贴近底部 */
.paths__foot { margin-top: auto; }
.paths__ai-note {
  display: flex; justify-content: center;
  padding: 10px 28px 4px;
}
/* 走查 2026-10-08 #14：这行 12px 灰字是 .pcard__sub 的邻座（同一屏底部的元信息行），
   原来又叠了 opacity .75，把 --faint(#5f6f8c) 抬成有效色 rgb(133,145,168)，
   对页面底 #f7f8fa 只有 2.98:1（本会话探针 lp-fixcheck 实测同值）——低于 AA 正文 4.5:1。
   与学习状态页同一处修法（V2LearningState.vue 的 #8）：去掉透明度，回到 --faint 本色 4.77:1。 */
.paths__ai-note :deep(.ai-note) { font-size: calc(12px * var(--mk-fs-scale)); }
.kicker {
  font-size: calc(12px * var(--mk-fs-scale)); font-weight: 800; letter-spacing: .06em;
  color: var(--blue-deep);
}
/* 按钮基座单源：v2.css 的 .v2-page .btn-primary / .btn-ghost（32px 高 / 0 14px 内衬 /
   --wf-radius-md / 13px 字）。本页原有一份 10~11px 竖内衬 + 16px 圆角的旧副本
   （2026-11-06 UI 排查 §1），与全局同优先级 (0,2,0) 而后加载——实机上一直是这份旧值在赢。
   删除后由全局统一定档，本页只留自己的变体（如 .proposal__foot 的定宽比例）。 */

/* 状态筛选 chip 行（Vue 侧新增功能）：视觉压到原型 chip 语言——
   1px line 描边 + surface 底 + muted 字；选中态 border 透明 + blue 12% 底 + blue-deep 字。
   2026-12-16 设计契约：36px 高可点筛选钮超过 ≤28px 轻量 tag 例外 → 走 8px 控件档（不再 pill）。 */
.filters { display: flex; gap: var(--wf-space-2); flex-wrap: wrap; }
.filter {
  min-height: 36px; padding: 7px 14px;
  border: 1px solid var(--line); background: var(--surface);
  border-radius: var(--wf-radius-md);
  font: inherit; font-size: calc(13px * var(--mk-fs-scale)); font-weight: 600; color: var(--muted);
  cursor: pointer; transition: color 0.14s ease, background 0.14s ease, border-color 0.14s ease;
}
.filter b { margin-left: 4px; color: var(--faint); }
.filter:hover { background: color-mix(in srgb, var(--blue) 6%, transparent); color: var(--blue-deep); }
.filter--active {
  border-color: transparent;
  background: color-mix(in srgb, var(--blue) 12%, transparent);
  color: var(--blue-deep);
}
.filter--active b { color: var(--blue-deep); }

/* 卡片网格（2026-12-09 4K 走查修复）：最小轨道宽度跟随全局字号档一起放大。
   此前是硬编码 minmax(320px, 1fr)：≥1440 起标题字号按 --mk-fs-scale 涨到 17.5/20px，
   而卡片仍是 320 起、实测落在 360，一行能容的字反而变少——
   「乡土社会结构：概念界定与篇目共读」在 1477/1920/2363 都是一行，到 2954/3840
   被迫折成「乡土社会结构：概 / 念界定与篇目共读」（8 + 10 字），首行断在词中间。
   乘上 --mk-fs-scale 后：2954 落 4 列 454px、3840 同档 4 列 454px，上述标题恢复单行。 */
.cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(calc(320px * var(--mk-fs-scale, 1)), 1fr)); gap: var(--wf-space-4); min-width: 0; }
/* 卡片＝原型两段式窄列表卡（wf-pathcard / wf-pathitem）：16px 内边距、16 圆角、无缩略图方块、
   无描述段落、无 hover 抬升（原型 wf-card 只靠光标示意可点，状态由常驻徽章承担） */
.pcard {
  position: relative;
  min-width: 0; /* MOBILE360-BC-01：360 生成中卡 min-content 撑宽 352；pcard 可收缩后长提示句走省略号 */
  background: var(--surface);
  /* 2026-12-16 1.2 一致性：卡片统一平面 1px solid var(--line) + 0 阴影；
     hover 只变边框色，不再投影/抬升。 */
  border: 1px solid var(--line);
  border-radius: var(--wf-radius-xl);
  padding: 16px;
  display: flex; flex-direction: column; gap: var(--wf-space-3);
  box-shadow: none;
  cursor: pointer;
  transition: border-color var(--wf-duration-fast, 120ms) ease;
}
/* 宽屏多给 4px 呼吸；移动端档位在下方覆盖回 14/16 */
@media (min-width: 1280px) {
  .pcard { padding: 20px; }
}
.pcard:hover { border-color: color-mix(in srgb, var(--blue) 32%, var(--line)); }
/* 生成中/失败是原型没有的两种状态：只留极淡底色与描边提示，颜色全部走 token */
.pcard--generating { background: linear-gradient(180deg, color-mix(in srgb, var(--cyan) 4%, transparent), var(--surface) 55%); }
.pcard--failed { border-color: color-mix(in srgb, var(--red) 30%, transparent); }
/* head 顶对齐：标题+副行在左，状态徽章与「⋯」在右（原型 wf-pathcard__head / wf-pathitem__row） */
.pcard__head { display: flex; align-items: flex-start; gap: var(--wf-space-3); }
.pcard__head-main { flex: 1; min-width: 0; }
.pcard__head-right { display: flex; align-items: center; gap: 6px; flex: 0 0 auto; }
/* 状态徽章＝原型 wf-badge（216-238 / 301-304）：4×10 内边距、999 圆角、12px/800 */
/* 状态标签（2026-11-05 去肥胖化 / 2026-11-06 §1 两处补齐）：原 4/10 内边距 + 全圆胶囊，
   视觉面积压过标题。改紧凑小方签、无描边（只留 11–14% 底色），「进行中」不再冒充按钮。
   数值与学习台「路径状态签」(.badge)、v2.css 全局 .v2-page .badge 取同一组
   ——22px 高 / 1px 6px / --wf-radius-sm：同一枚「进行中」在两页必须一样大，
   20px + 4px 圆角是本页自己的旧值（终审 2026-11-06 比对两页时发现）。
   字号固定 12px，不用 --mk-fs-micro（≥1440 档会是 12.5px，见 v2.css:690 的说明）。 */
.pcard__badge {
  display: inline-flex; align-items: center;
  height: 22px; padding: 1px 6px; border-radius: var(--wf-radius-sm);
  font-size: calc(12px * var(--mk-fs-scale)); font-weight: 800; line-height: 1; flex: 0 0 auto;
  border: 0;
}
.pcard__badge--green { color: var(--green-ink); background: color-mix(in srgb, var(--green) 12%, transparent); }
.pcard__badge--blue { color: var(--blue-deep); background: color-mix(in srgb, var(--blue) 11%, transparent); }
/* 走查 2026-10-08 #13：「生成中」徽章原先用通用墨色 --cyan-ink（cyan 75% 混 ink），
   浅色档实测 fg rgb(57,143,179) 对徽章底 rgb(222,240,247) 只有 3.11:1，12px/800 属小字
   （本仓判据 ADMIN_VISUAL_LAYER_SPEC §7.5：小字按 AA 正文 4.5:1），比同排「进行中」蓝徽章
   （5.52:1）还弱——而状态正是这张卡第一顺位要传达的信息。
   同行的蓝徽章（下一行）刻意不用 --blue-ink 而用最深的 --blue-deep 才拿到 5.52；cyan 没有
   对应深档，故这里把 ink 混合比提到 58%（cyan 42%）：浅色 5.6:1、深色 8.9:1，与蓝徽章同档。
   不动 v2.css 的 --cyan-ink 本体：它另有 5 处消费（V2Dashboard/V2LearningPathDetail/
   V2Achievements），那是各自屏幕的走查项，避免一次改动波及无关页面。 */
.pcard__badge--cyan { color: color-mix(in srgb, var(--cyan) 42%, var(--ink)); background: color-mix(in srgb, var(--cyan) 14%, transparent); }
/* 暗色下「生成中」的 14% cyan 底几乎融进卡面，12px 字只剩一团浅色：
   前景再向 ink 提亮、底色加到 22%（2026-12-11 C 端移动走查）。 */
[data-theme='dark'] .pcard__badge--cyan {
  color: color-mix(in srgb, var(--cyan) 55%, var(--ink));
  background: color-mix(in srgb, var(--cyan) 22%, transparent);
}
.pcard__badge--red { color: var(--red-ink); background: color-mix(in srgb, var(--red) 12%, transparent); }
.pcard__title {
  margin: 0; font-size: calc(15px * var(--mk-fs-scale)); font-weight: 700; line-height: 1.4;
  min-width: 0;
  /* HOME-08（2027-01-01）：balance 会把「伯努利」折成「伯努 / 利」；改为模板 <wbr> 只在标点/空格后断行，
     keep-all 保词完整，anywhere 仅作超长无标点标题的兜底。徽章移出标题行后盒宽 224→284。 */
  word-break: keep-all;
  overflow-wrap: anywhere;
  display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
}
/* 2026-12-18 BC 视觉走查：多列首行被第 3 张 2 行标题撑高（186 vs 164），其余卡 foot 的 auto 上边距堆出空带 → 桌面/平板统一预留 2 行标题 */ @media (min-width: 1024px) { .pcard__title { min-height: 2.8em; } }
.pcard__title a {
  color: inherit; text-decoration: none;
  /* 负边距外扩触诊区（视觉不变、不占布局）；不能用 min-height 撑 44——
     单行标题会被撑出一行空白，就是卡头中间那道「鸿沟」 */
  display: block; padding: 8px 10px; margin: -8px -10px;
  transition: color var(--wf-duration-fast, 120ms) ease;
}
.pcard__title a:hover { color: var(--blue-deep); }
/* 副行＝原型 wf-pathitem__sub（12px faint）：单行省略，窄卡不换行 */
.pcard__sub {
  margin: 3px 0 0; font-size: calc(12px * var(--mk-fs-scale)); line-height: 1.5; color: var(--faint);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
/* 置顶标记（P2 路径卡片菜单）：紧随标题的 12px 蓝字，不抢状态徽章的位置 */
.pcard__pinned {
  margin: 3px 0 0; display: inline-flex; align-items: center; gap: 3px;
  font-size: calc(12px * var(--mk-fs-scale)); font-weight: 700; line-height: 1.5; color: var(--blue-deep);
}
/* 时间锚点：与副行同档 12px，单独一行，窄卡单行省略；精确时间在 title 里 */
.pcard__anchor {
  margin: 2px 0 0; font-size: calc(12px * var(--mk-fs-scale)); line-height: 1.5; color: var(--muted);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  font-variant-numeric: tabular-nums;
}
/* 渐进式「后续课程准备中…」是完整信息句，不是可截断的元信息：允许换行、不裁切 */
.pcard__anchor--note { white-space: normal; overflow: visible; text-overflow: clip; }

/* foot＝原型 wf-pathcard__foot（359-360）：分隔线 + 7px 间隔 + 进度条 + 两端数字；
   进度条按 wf-bar--lg（267-269）：8px 高、99px 胶囊、轨道 color-mix(line 60%)、填充 blue→cyan */
.pcard__foot {
  margin-top: auto;
  border-top: 1px solid var(--line);
  padding-top: 11px;
  display: grid; gap: 7px;
}
.pcard__bar { height: 8px; border-radius: var(--wf-radius-pill); background: color-mix(in srgb, var(--line) 60%, transparent); overflow: hidden; }
.pcard__bar i { display: block; height: 100%; border-radius: var(--wf-radius-pill); background: linear-gradient(90deg, var(--blue), var(--cyan)); transition: width .4s ease; }
.pcard__nums {
  display: flex; justify-content: space-between; gap: 10px;
  font-size: calc(12px * var(--mk-fs-scale)); color: var(--muted);
  font-variant-numeric: tabular-nums;
}
.pcard__actions { display: flex; justify-content: flex-end; margin-top: auto; }
/* 卡内嵌按钮（2026-11-06 §1 同心圆角）：外卡 16px 圆角 → 内按钮统一 8px（--wf-radius-md）、
   高 32、13px 字，替掉原先 11/22 内边距 + 16px 圆角的大按钮（「重新生成路径 / 刷新状态」）。
   ≤1100 由媒体块抬到 36px 触控下沿（mobile:spec lt36 硬门禁）。 */
.pcard__actions .btn-primary,
.pcard__actions .btn-ghost {
  min-height: 32px; padding: 0 14px;
  border-radius: var(--wf-radius-md);
  font-size: calc(13px * var(--mk-fs-scale));
}

.pcard__generating {
  display: flex; align-items: center; gap: 9px;
  font-size: calc(13px * var(--mk-fs-scale)); color: var(--blue-deep); font-weight: 600;
}
/* 生成中不再用假骨架填高（批18）：真实信息只有 phaseText 与刷新动作 */

.pcard__fail-reason {
  font-size: calc(12.5px * var(--mk-fs-scale)); line-height: 1.6; color: var(--red);
  background: color-mix(in srgb, var(--red) 7%, transparent);
  border: 1px dashed color-mix(in srgb, var(--red) 35%, transparent);
  border-radius: var(--wf-radius-lg); padding: 9px 12px;
}
/* 失败：原因区弹性拉伸，重试按钮压底（与 ready 卡内容高度对齐） */
.pcard--failed .pcard__fail-reason { flex: 1; display: grid; align-content: center; }


/* .toast/.toast__icon 与 toast-enter/leave 过渡类已随顶部横幅一并删除（2026-11-06 走查）：
   全局 toast 由 utils/toast 独立渲染，本组件不再挂任何 toast 形态的元素 */

@media (max-width: 1100px) {
  .paths__main { padding: 16px 14px 32px; }
  /* 触诊/单列规则挪到 ≤1023（移动总档）：≥1024 是桌面档，工具栏控件统一 34–36px、
     卡片回 auto-fill 多列（v2.css 断点刻度；§2「解决单列硬拉宽」） */
}
</style>

<style scoped>
.paths__loading { display: grid; color: var(--faint); font-size: calc(13px * var(--mk-fs-scale)); }
.paths__main { width: 100%; }
</style>

<style scoped>
/* 超长机器生成标题：两行截断 */
.pcard__title, .hero h1, .path__title strong {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
</style>

<style scoped>
/* ===== 移动端密度（2026-09-24）=====
   判据：卡片内边距 12–16px、空态/加载留白 ≤32px。
   实测 390 下 .pcard 16px（原型 wf-card 同档）、.empty 56px + min-height 52vh、加载态 64px。
   放在文件末尾：同权重下后出现者胜。 */
@media (max-width: 1100px) {
  /* 筛选 chip：390 下 5 个收进两行——字 12.5 + 内边距 6×12，
     高度由基座 min-height:36px 兜底（chip 语言下沿）＋ 间距 8→6；页内节奏 18→14。 */
  .filters { gap: 6px; }
  .filter { font-size: calc(12.5px * var(--mk-fs-scale)); padding: 6px 12px; }
  .paths__main { gap: 14px; }
  /* 卡标题 15 → 14：用户指着 15.5px 的路径卡标题说「这些就是大了」 */
  .pcard__title { font-size: calc(14px * var(--mk-fs-scale)); }
  .pcard { padding: 14px 16px; gap: 10px; }
}

/* ---------- 移动端筛选入口（批13）：≤1023 芯片行收进按钮 + 底部弹层 ----------
   视觉统一压到原型 chip 语言：surface 底 + muted 字 + 8px 圆角；
   选中态 border 透明 + blue 12% 底 + blue-deep 字（与桌面 .filter--active 同一口径） */
.paths__filter-btn {
  display: none;
  align-items: center; gap: 6px;
  min-height: 36px; padding: 7px 12px;
  /* 胶囊 → 8px（2026-11-05 去肥胖化）：筛选与排序同为「轻量文字下拉」，不再套大胶囊 */
  border: 1px solid var(--line); border-radius: var(--wf-radius-md);
  background: var(--surface); color: var(--muted);
  font-size: calc(13px * var(--mk-fs-scale)); font-weight: 600; font-family: inherit; cursor: pointer;
  transition: background 0.14s ease, color 0.14s ease, border-color 0.14s ease;
}
.paths__filter-btn:hover {
  background: color-mix(in srgb, var(--blue) 6%, transparent);
  border-color: color-mix(in srgb, var(--blue) 35%, transparent);
  color: var(--blue-deep);
}

/* ---------- 移动模式（≤1023，v2.css 的移动总档）----------
   状态芯片行收进「全部状态 ▾」弹层；工具栏改 2×2 网格（不靠 flex 折行猜宽度）：
   第一行 搜索 + 新目标，第二行 排序 + 筛选入口（右对齐）——桌面 ≥1024 是左芯片 / 右操作的单行。 */
@media (max-width: 1023px) {
  .filters { display: none; }
  .paths__toolbar { display: block; }
  .paths__tools {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    gap: 10px 8px;
    margin-left: 0;
  }
  /* 第一行：搜索吃满剩余宽（解除基座 420 上限），新目标按内容宽贴右 */
  .paths__search { grid-area: 1 / 1; max-width: none; min-height: 44px; }
  /* 窄屏把「新目标」抬到 44：它是本页唯一主操作，mobile:spec 分级口径要求主操作 ≥44
     （旁边的排序/筛选是无边框文字档，留在 36–40 紧凑带） */
  .paths__new-goal { grid-area: 1 / 2; min-height: 44px; }
  /* 第二行：排序贴左、筛选贴右——原先两枚都贴右，390 下第二行左半屏空着，
     读作「搜索下面一块空白」。现在两端分开，第二行成为完整工具带。 */
  .paths__sort { grid-area: 2 / 1; justify-self: start; }
  .paths__search input { min-height: 44px; }
  /* 单列卡片：375 下一列读得完，不硬拉两列窄条 */
  .cards { grid-template-columns: 1fr; }
  /* 卡内嵌按钮的 8px 同心圆角保留，高度回到 36 触控下沿（mobile:spec lt36 硬门禁） */
  .pcard__actions .btn-primary,
  .pcard__actions .btn-ghost { min-height: 36px; }
  /* 触控下沿 36（mobile:spec lt36 硬下沿，与旁边 MkSelect --borderless 同高）：
     外观降为纯文字 + ▾，与「默认 ▾」并排像同一组轻量下拉，不再一盒一字 */
  .paths__filter-btn {
    grid-area: 2 / 2;
    justify-self: end;
    display: inline-flex;
    padding: 0 6px;
    border-color: transparent; background: transparent;
    color: var(--mk-muted, var(--muted));
    font-size: var(--mk-fs-micro, 12px); font-weight: 600;
    white-space: nowrap; overflow: hidden;
  }
  .paths__filter-btn:hover {
    background: color-mix(in srgb, var(--ink) 6%, transparent);
    border-color: transparent; color: var(--ink);
  }
}
.paths__filter-mask {
  position: fixed; inset: 0; z-index: 60;
  background: color-mix(in srgb, var(--ink) 45%, transparent);
  display: flex; align-items: flex-end;
}
.paths__filter-sheet {
  width: 100%;
  background: var(--surface);
  border-radius: var(--wf-radius-overlay) var(--wf-radius-overlay) 0 0;
  padding: 14px 14px calc(14px + env(safe-area-inset-bottom, 0px));
  display: grid; gap: var(--wf-space-2);
  box-shadow: var(--wf-shadow-overlay); /* 弹层档（上抛第四档已并入 pop，规范 §0.5） */
}
@media (prefers-reduced-motion: no-preference) {
  .paths__filter-mask { animation: paths-mask-in 0.16s ease both; }
  .paths__filter-sheet { animation: paths-sheet-in 0.2s var(--wf-ease-out, ease) both; }
}
@keyframes paths-mask-in {
  from { opacity: 0; }
  to { opacity: 1; }
}
@keyframes paths-sheet-in {
  from { transform: translateY(100%); }
  to { transform: none; }
}
.paths__filter-head {
  display: flex; align-items: center; justify-content: space-between;
  padding: 2px 2px 6px;
}
.paths__filter-head strong { font-size: calc(15px * var(--mk-fs-scale)); }
.paths__filter-close {
  width: 44px; height: 44px;
  display: grid; place-items: center;
  border: 0; background: none;
  color: var(--muted); font-size: calc(22px * var(--mk-fs-scale));
  cursor: pointer; border-radius: var(--wf-radius-md); font-family: inherit;
}
.paths__filter-opt {
  min-height: 44px;
  display: flex; align-items: center; gap: 10px;
  padding: 7px 14px;
  /* 2026-12-16 设计契约：底部筛选面板的选项是整行 44px 操作项 → 8px（顶部 .filter 筛选钮同档收紧）。 */
  border: 1px solid var(--line); border-radius: var(--wf-radius-md);
  background: var(--surface);
  font-size: calc(13.5px * var(--mk-fs-scale)); font-weight: 600; font-family: inherit;
  color: var(--muted);
  cursor: pointer; text-align: left;
  transition: background 0.14s ease, color 0.14s ease, border-color 0.14s ease;
}
.paths__filter-opt b { margin-left: auto; color: var(--faint); font-size: calc(12px * var(--mk-fs-scale)); }
.paths__filter-opt.is-active {
  border-color: transparent;
  background: color-mix(in srgb, var(--blue) 12%, transparent);
  color: var(--blue-deep);
}
.paths__filter-tick { margin-left: auto; font-style: normal; color: var(--blue); font-weight: 800; }
.paths__filter-opt.is-active b { margin-left: 0; color: var(--blue-deep); }

/* PC 工具栏一行（2026-11-06 §2）：≥1024（v2.css 桌面档）左状态筛选芯片 +
   右「搜索 → 排序 → 新目标主按钮」，同一条基准线。工具栏本身就是 flex 行（见基座规则），
   这里只调右组的顺序与搜索宽度，不再动 .paths__main 的 grid 布局——
   原先用 grid-column 摆位的写法会把 loading/失败态/生成横幅挤进半幅列（空态与加载态布局破）。 */
@media (min-width: 1024px) {
  .paths__search { order: 1; flex: 0 1 300px; max-width: 300px; }
  .paths__sort { order: 2; }
  /* 新建＝本页唯一主操作：PC 用蓝底白字主按钮（窄屏保持 ghost——那里它贴在搜索框右手，
     同一行已有搜索这个强控件，再放一颗实色主按钮会打架） */
  .paths__new-goal { order: 3; border-color: transparent; background: var(--blue); color: var(--text-on-primary); }
  .paths__new-goal:hover { border-color: transparent; background: var(--blue-deep); color: var(--text-on-primary); }
}
@media (min-width: 3400px) { .paths__new-goal { min-height: var(--mk-ctrl-h); } } /* HIGHRES-C-07：3400/3840 新目标按钮跟 46 令牌 */
</style>
