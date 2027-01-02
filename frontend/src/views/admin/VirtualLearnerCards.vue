<template>
  <div :class="embedded ? 'vlc-embedded' : 'mk-page vlc-page'">
    <!-- 页头（mk-pagehead 标准形态）：标题+口径副文+导出+导入。
         2026-10-05 卡库改版（用户「有卡啊得，导入是功能，卡展示也是，方便从卡库选人到虚拟学习者」）：
         页面主体=卡墙——卡库是身份池/纯档案（2026-10-29：导入只建档案，不建账号），
         卡墙只列身份卡（实例归虚拟学习者）；从卡库派生时才建立账号。
         2026-10-06 二级页化（用户不喜欢抽屉设计）：点卡=卡详情二级页（?view=card&id=<profileId>）、
         导入=卡导入二级页（?view=card-import），本页两个 mk-drawer 全退役，走 SkillDetail/PathDetail
         家族的标准二级页机制（detailComponents 全局渲染，跨 scene 可用）。 -->
    <MkPageHead
      v-if="!embedded"
      title="学习者卡库"
    >
      <template #actions>
        <!-- 操作权重（2026-12-05 用户走查 P0）：此前 4 颗按钮里低频的「导入卡」独占唯一主蓝位，
             而高频的「平台生产」只是次级——一眼看过去主按钮指向的是最少用的动作。
             现在：平台生产 = 主蓝（日常入口），导入卡 = 次级（偶发批量动作），
             加载卡库 = 收进「更多」菜单并按语义改名为「同步预置卡库
             （预置卡已全量入库后常驻顶栏容易误触，而它本质是一次性补缺动作）。
             后端只导出「自建卡」：自建卡为 0 时导出的是一个空文件。 -->
        <button
          type="button"
          class="mk-btn mk-btn--sm mk-btn--primary"
          title="用平台生成一张新的身份卡（人设 + 第一个故事）"
          @click="openProduce"
        ><Plus :size="14" :stroke-width="1.75" />平台生产</button>
        <button type="button" class="mk-btn mk-btn--sm" title="导入 YAML / JSON 卡文档（{cards:[…]}）。同 cardKey 默认跳过，可勾选覆盖" @click="openImport">导入卡</button>
        <button
          v-if="(summary?.custom ?? 0) > 0"
          type="button"
          class="mk-btn mk-btn--sm"
          title="把自建卡（非预置）导出为 YAML 文件。预置卡不在导出范围内"
          :disabled="exporting"
          @click="doExport"
        >
          {{ exporting ? '导出中…' : '导出卡库' }}
        </button>
        <!-- 「同步预置卡库」：2026-12-05 走查要求把它从顶栏主阅读带移走（预置卡已全量入库后
             常驻容易误触，而它本就是一次性补缺动作）。这里没有引入新原语，而是
             ① 语义改名为「同步预置卡库」（它做的是幂等补缺，不是「加载」一整个卡库）；
             ② 降到导出之后、用最低调的文案按钮形态，并与主蓝/次按钮拉开视觉层级。 -->
        <button
          v-if="libraryInfo?.available && libraryNeedsSync"
          type="button"
          class="mk-btn mk-btn--sm mk-btn--quiet"
          :title="`把内置卡库里卡库还缺的 ${libraryInfo.total} 张补齐：已有的跳过，重复点不会产生重复卡`"
          :disabled="libraryLoading"
          @click="doLoadLibrary()"
        >
          <!-- 忙碌态走共用 <MkLoading inline>（规则 5）：按钮内手写「加载中…」会被守卫拦下，
               MkLoading 的根节点是 span，正是为放进 button 承载忙碌态而定的 -->
          <MkLoading v-if="libraryLoading" inline text="同步中…" />
          <template v-else>同步预置卡库</template>
        </button>
        <!-- 低频管理动作收进 ⋯ 更多（2026-12-16）：覆盖刷新内置卡库 / 清理或清空卡表。
             空库时仅在内置库可用时提供入口，有卡时始终可清理旧卡或清表重建。 -->
        <div v-if="wallCards.length || libraryInfo?.available" class="mk-menu vlc-more">
          <button
            type="button"
            class="mk-menu__btn"
            aria-label="卡库维护菜单"
            aria-haspopup="menu"
            :aria-expanded="menuOpen"
            @click.stop="toggleMenu('cards-lib')"
          >⋯</button>
          <div v-if="menuOpen" class="mk-menu__pop" role="menu" aria-label="卡库维护菜单" :style="popStyle" @click.stop>
            <button
              v-if="libraryInfo?.available && wallCards.length"
              type="button"
              class="mk-menu__item"
              role="menuitem"
              :disabled="libraryLoading"
              title="按当前内置卡库覆盖刷新同 cardKey 身份卡的人设、故事池与随卡资料"
              @click="doOverwriteSync"
            >覆盖刷新内置卡库</button>
            <CardCleanupMenuItem v-if="wallCards.length" :candidates="cleanupCandidateCount" @open="openCleanup('all')" />
          </div>
        </div>
      </template>
    </MkPageHead>

    <!-- 卡库构成读数并入工具栏分段筛选（2026-12-03 用户走查）：原先两张 KPI 卡在宽屏下
         只占左侧一小段、右侧整片空着；读数本就是「按来源切片」，直接做成可点的 Tab，
         既省出一整行首屏高度，又把 101 张合成卡的定位入口放在读数旁边。 -->
    <!-- 视图切换（2026-12-09 降噪）：卡片墙 ↔ 表格是整张卡片的视图切换，属页面级，
         按 SkillDetail 判例用 MkSubTabs 直接落页面底，不再在卡头里套一层带灰槽的分段控件。 -->
    <MkSubTabs
      :tabs="VIEW_TABS"
      :model-value="view"
      @update:model-value="onViewChange"
    />

    <!-- 卡墙：全部卡的可视清单；点卡 = 卡详情二级页。
         2026-12-12 用户「三层 tab 真是天才」：此前页面有「卡片/表格」页签、档位页签、
         来源页签三排并列，其中档位 13 项、来源 3 项（读数）各占一行，同一块内容被
         三层 tab 包围。现在只保留页面级的「卡片/表格」；档位与来源改成同一行里的
         两个筛选胶囊（带命中数），「只看已派生」与搜索、批量入口也收在这一行。
         落选方案：把档位继续平铺（2026-12-04 的定位修正）——13 个 tab 在 1280 下换行，
         层级比下拉更难扫；计数仍在下拉选项里逐档可见，没有丢。 -->
    <section class="mk-card">
      <div class="mk-card__head vlc-head" :class="{ 'vlc-head--filters-open': filtersOpen }">
        <div class="vlc-filters" :class="{ 'vlc-filters--open': filtersOpen }">
          <button type="button" class="mk-btn mk-btn--sm vlc-filter-toggle" :aria-expanded="filtersOpen" aria-controls="vlc-filter-panel" @click="filtersOpen = !filtersOpen"
          >筛选<span v-if="activeFilterCount" class="vlc-filter-count">{{ activeFilterCount }}</span></button>
          <div id="vlc-filter-panel" class="vlc-filter-body">
            <MkPillSelect :model-value="tier" label="档位" :options="tierFilterOptions" aria-label="按题材档位筛选" :active="!!tier" @update:model-value="onTierChange" />
            <MkPillSelect :model-value="tab" label="来源" :options="sourceFilterOptions" aria-label="按来源筛选身份卡" :active="!!tab" @update:model-value="onSourceChange" />
            <label class="vlc-derivedonly" :class="{ 'vlc-derivedonly--on': derivedOnly }">
              <input v-model="derivedOnly" type="checkbox" class="vlc-derivedonly__box" /><span>只看已派生</span><span class="vlc-derivedonly__n">{{ derivedOnlyCount }}</span>
            </label>
            <span v-if="keyword" class="mk-card__meta">命中 {{ filtered.length }} / 共 {{ wallCards.length }} 张</span><span v-else-if="summary" class="mk-card__meta">共 {{ summary.total }} 张</span>
          </div>
        </div>
        <div class="mk-card__head-right">
          <MkFilterSearch v-model="keyword" placeholder="搜索名称 / 目标 / 场景" />
          <!-- 批量入口（2026-12-05 走查）：此前「全选本页」常驻卡头，而下方卡片默认不显示勾选框——
               悬空的勾选框指向一个看不见的批量态。现在改成显式「批量选择」开关：
               进入后才给卡片/表格挂勾选框，全选与派生动作收进既有 .mk-batchbar 批量条。
               101 张卡是客户端分页的，「本页」口径在批量条里照旧写明。
               2026-12-08 外部走查 P2-1：批量态下必须留一个常驻退出位。此前按钮在 pickMode 时
               整颗隐藏，唯一退出动作「取消选择」又挂在 `v-if="selected.length"` 的批量条里——
               点开批量选择、一张都不勾，就两条出口同时消失（按钮没了、批量条不出现），
               只能刷新页面。现在同一颗按钮在批量态变成「退出批量」，随时可退。 -->
          <button
            v-if="pagedCards.length"
            type="button"
            class="mk-btn mk-btn--sm"
            :class="{ 'mk-btn--ghost': pickMode }"
            :aria-pressed="pickMode ? 'true' : 'false'"
            @click="pickMode ? exitPickMode() : (pickMode = true)"
          >{{ pickMode ? '退出批量' : '批量选择' }}</button>
        </div>
      </div>

      <!-- 创建成功的持久结果条：单个直接去新学习者，多个去列表；不再让运营再找人 -->
      <div v-if="lastCreatedProfiles.length" class="vlc-created mk-alert mk-alert--ok" role="status">
        <span>已派生 {{ lastCreatedProfiles.length }} 个学习者</span>
        <RouterLink :to="lastCreatedProfiles.length === 1 ? `/admin/virtual-learners/${lastCreatedProfiles[0].profileId}` : '/admin/virtual-learners'" class="mk-link">{{ lastCreatedProfiles.length === 1 ? '查看这个学习者 →' : `查看全部 ${lastCreatedProfiles.length} 个 →` }}</RouterLink>
      </div>
      <!-- 卡库总数多于内置卡库总数时（如老库仍留着 100 张旧卡，现行内置仅 56 张可运行卡），提示可一键清理旧版退场卡并同步 -->
      <div v-if="hasExtraStaleNotice" class="vlc-created mk-alert mk-alert--info" role="status">
        <span>当前库内共 {{ summary?.total }} 张卡，现行内置卡库为 {{ libraryInfo?.total }} 张（可能留有旧版退场卡）。</span>
        <span class="vlc-stale-acts">
          <button type="button" class="mk-link" @click="openCleanup('stale_bundled', true)">一键清理旧卡并同步 →</button>
          <button type="button" class="mk-link vlc-stale-close" @click="staleNoticeDismissed = true">知道了</button>
        </span>
      </div>

      <!-- 卡墙加载态：用 MkSkeleton variant="cards" 原语（表格骨架自带 .mk-card 边框会与
           卡墙 .mk-card 叠成「卡中卡」），并保留 loading && !cards.length 守卫——
           导入成功刷新时不再把整面墙卸载成骨架。 -->
      <div v-if="indexLoading && !cards.length" class="vlc-wall">
        <MkSkeleton variant="cards" :cols="4" :count="8" :h="180" />
      </div>
      <!-- 索引接口失败必须落在持久错误态 + 重试入口：此前只有一次瞬时 toast，
           失败后 cards 仍为 []，命中下面的空态，页面显示「卡库还是空的 / 导入第一张卡」，
           把「没拉到」说成「本来就没有」（ADMIN_VISUAL_LAYER_SPEC §0.5「状态语义色」硬约束 2）。 -->
      <MkEmptyState
        v-else-if="indexError"
        tone="error"
        title="卡库加载失败"
        :description="indexError"
        action-text="重试"
        :action-busy="indexLoading"
        @action="loadIndex()"
      />
      <!-- 池子被派空 ≠ 卡库是空的：卡片还在，只是都变成实例了 -->
      <!-- 判据用 wallCards（身份卡底册），不是 filtered：档位/关键词筛空是「没有命中的卡」，
           不是「池子被派空」——此前用它做判据，筛一下档位就变成「池子已派空」且没有复位入口 -->
      <MkEmptyState
        v-else-if="!wallCards.length && summary?.derived"
        title="身份池已派空"
        action-text="去虚拟学习者"
        @action="goInstances"
      />
      <!-- 2026-12-04 用户拍板「不再预制，以加载 / 导入为主」：启动不再自动播种，
           新库打开就是空的——空态必须把人引到「加载」这条主路上，而不是让他以为卡库坏了。
           有内置卡库文件时主操作=加载卡库（一句话说明是幂等补缺、可重复点），
           精简部署没有该文件时退回导入卡。 -->
      <MkEmptyState
        v-else-if="!wallCards.length"
        title="卡库还是空的"
        :description="libraryInfo?.available ? '' : (libraryInfo?.reason || '')"
        :action-text="libraryInfo?.available ? (libraryLoading ? '同步中…' : `同步预置卡库（${libraryInfo.total} 张）`) : '导入卡'"
        :action-busy="libraryLoading"
        @action="libraryInfo?.available ? doLoadLibrary() : openImport()"
      >
        <button
          v-if="libraryInfo?.available"
          type="button"
          class="mk-link vlc-empty__alt"
          @click="openImport"
        >或导入卡 →</button>
      </MkEmptyState>
      <!-- 筛选后 0 行是「卡内列表」场景，按规范用一行式内联空态（MkEmptyState + --line 修饰）。
           2026-12-12：档位/来源/关键词三个条件现在都收在卡头，组合筛空更容易发生；
           空态从「只有一句没有命中的卡」补成「一句现状 + 清空筛选」，不用逐个去点胶囊上的 ×。
           compact 让组件不再画图标盘（--line 口径本来就不塞图标）。 -->
      <MkEmptyState
        v-else-if="!filtered.length"
        compact
        :class="LINE_EMPTY"
        title="没有命中的卡"
        description="当前档位、来源与关键词的组合没有匹配的卡。"
        action-text="清空筛选"
        action-tone="quiet"
        @action="clearFilters"
      />
      <!-- 表格视图（2026-12-03 百卡检索）：卡墙负责认人，表格负责在一百多张里按来源 /
           档位 / 任务数 / 派生数定位；行点击与卡墙同一条二级页契约。 -->
      <div v-else-if="view === 'table'" class="vlc-table mk-table-scroll">
        <table class="mk-table mk-table--dense mk-table--click" :class="{ 'vlc-table--pick': pickMode }">
          <thead>
            <tr>
              <!-- 勾选列受 pickMode 门控（2026-12-08 外部走查）：卡墙已改成「显式批量
                   选择才浮出勾选框」，表格视图这一列却始终渲染——非批量态点它就会进入
                   「方框都在、但没有任何批量意图」的悬空状态，正是 pickMode 要治的病。
                   两个视图现在同一套门控。 -->
              <th v-if="pickMode" scope="col" class="vlc-c-check">
                <input
                  type="checkbox"
                  :checked="allPicked"
                  :indeterminate="pickIndeterminate"
                  aria-label="全选本页身份卡"
                  @change="togglePickAll"
                />
              </th>
              <th scope="col">身份卡</th>
              <th scope="col" class="vlc-c-source">来源</th>
              <th scope="col" class="vlc-c-tier">档位</th>
              <th scope="col">场景 / 目标</th>
              <th scope="col" class="mk-num vlc-c-num">任务</th>
              <th scope="col" class="mk-num vlc-c-num">已派生</th>
              <th scope="col" class="mk-th--right mk-c-act">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="c in pagedCards"
              :key="c.profileId"
              tabindex="0"
              @click="openCard(c)"
              @keydown.enter.prevent="openCard(c)"
              @keydown.space.prevent="openCard(c)"
            >
              <td v-if="pickMode" class="vlc-c-check" @click.stop>
                <input
                  type="checkbox"
                  :checked="selected.includes(c.profileId)"
                  :aria-label="`选择 ${cardTitle(c)}`"
                  @change="togglePick(c.profileId)"
                  @keydown.stop
                />
              </td>
              <td class="vlc-c-id">
                <span class="vlc-row-name" :title="cardTitle(c)">{{ cardTitle(c) }}</span>
                <span v-if="c.storyGenerationStatus === 'generating'" class="mk-badge mk-badge--info vlc-chip">故事生成中…</span>
                <span v-else-if="c.storyGenerationStatus === 'failed'" class="mk-badge mk-badge--bad vlc-chip">故事生成失败</span>
              </td>
              <td class="vlc-c-source" data-label="来源">
                <span class="mk-badge vlc-chip" :class="sourceChip(c)" :title="sourceTitle(c)">{{ sourceText(c) }}</span>
              </td>
              <td class="vlc-c-tier" data-label="档位">
                <span v-if="tierLabel(resolveCardTier(c))">{{ tierLabel(resolveCardTier(c)) }}</span>
                <span v-else class="mk-na">—</span>
              </td>
              <td class="vlc-row-goal" data-label="场景" :title="goalText(c)">
                <span v-if="goalText(c)">{{ goalText(c) }}</span>
                <span v-else class="mk-na">—</span>
              </td>
              <td class="mk-num vlc-c-num vlc-c-task" data-label="任务">
                <span v-if="c.taskCount != null">{{ c.taskCount }}</span>
                <span v-else class="mk-na">—</span>
              </td>
              <td class="mk-num vlc-c-num vlc-c-derived" data-label="已派生">{{ c.derivedCount || 0 }}</td>
              <td class="mk-c-act" @click.stop>
                <button
                  type="button"
                  class="mk-btn mk-btn--sm vlc-derive-btn"
                  :aria-label="`从「${cardTitle(c)}」派生学习者`"
                  @click="openDeriveFor(c)"
                >派生学习者</button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <div v-else class="vlc-wall">
        <article
          v-for="c in pagedCards"
          :key="c.profileId"
          class="vlc-card mk-choice"
          :class="{ 'mk-choice--on': selected.includes(c.profileId), 'vlc-card--picked': selected.includes(c.profileId) }"
          role="button"
          tabindex="0"
          :title="cardTitle(c)"
          @click="openCard(c)"
          @keydown.enter.prevent="openCard(c)"
          @keydown.space.prevent="openCard(c)"
        >
          <header class="vlc-card__head">
            <!-- 选角勾选框（2026-10-16）：卡整体是 role=button，勾选框必须 @click.stop，
                 否则点它就等于点开卡详情。键盘同样 stop，Enter/Space 才不会既勾选又进详情。
                 2026-12-03：默认隐形，悬停 / 聚焦 / 已选中时才显形——110 张卡常驻空方框太吵。
                 2026-12-05：进入批量态后改为常显（此时批量就是当前意图，不该还要悬停找方框）。 -->
            <label
              class="vlc-card__pick"
              :class="{ 'vlc-card__pick--always': pickMode }"
              @click.stop
              @keydown.stop
            >
              <input
                type="checkbox"
                :checked="selected.includes(c.profileId)"
                :aria-label="`选择 ${cardTitle(c)}`"
                @change="togglePick(c.profileId)"
              />
            </label>
            <!-- 首字头像已撤（2026-11-07 用户「200 张卡片印着 200 个『想』字」）：
                 卡库 name 恒为「想解决 + 目标」，取首字等于给每张卡印同一个字——
                 既没有区分度，又白吃 34px 横向宽度，把标题挤成两行半。
                 色彩区分改由卡脚的来源 / 档位徽标承担。 -->
            <strong class="vlc-card__name" :title="cardTitle(c)">{{ cardTitle(c) }}</strong>
            <!-- 卡头状态区（2027-01-02）：故事生成中/失败 + 已派生收成一组，窄卡整组上移到标题上方
                 （此前只有「已派生」上移，生成中/失败被挤到标题下面单独一行，看起来悬空）。 -->
            <div class="vlc-card__status">
              <!-- 后台故事生成状态（2026-12-01）：生成中/失败是持久状态（profile.storyGeneration）。 -->
              <span
                v-if="c.storyGenerationStatus === 'generating'"
                class="mk-badge mk-badge--info vlc-chip"
                title="首个故事正在后台生成，完成后卡面会自动刷新"
              >故事生成中…</span>
              <span
                v-else-if="c.storyGenerationStatus === 'failed'"
                class="mk-badge mk-badge--bad vlc-chip"
                :title="c.storyGenerationError || '故事生成失败，打开卡详情可以重试'"
              >故事生成失败</span>
              <!-- 已派生标识（2026-10-31 P3 / 2026-12-05 Quiet UI）：低饱和软标 + 小圆点，与全站「圆点 + 文字」一致。 -->
              <span v-if="(c.derivedCount || 0) > 0" class="vlc-derived-soft" title="该卡已派生出虚拟学习者实例（实例在虚拟学习者列表）">
                <i class="vlc-derived-soft__dot" aria-hidden="true"></i>已派生 {{ c.derivedCount }}
              </span>
            </div>
          </header>
          <p v-if="showGoal(c)" class="vlc-card__goal" :title="goalText(c)">{{ goalText(c) }}</p>
          <!-- 首个任务标题（2026-10-27 密度收口）：目标是抽象的（「回本，或者至少别再亏」），
               真正会被开的那节课叫「亏了三万的那只基金」——创建时要勾的就是它，卡面直接给。
               整面墙都是一张一任务的卡时不再重复「1 个任务」，只留标题。
               2026-11-04 评审：卡库里 learningGoal（=goalSeed.domain）与 story.title 同源同值，
               name 又常是「想解决+目标」——三行同义复述；showGoal/showTask 去重。 -->
          <!-- 2026-11-04 修复：v-if 改成函数调用后丢失 firstTaskTitle 的 string|null 窄化，
               :title 需 string|undefined；空值兜底为 undefined（null 渲染为空，等价）。 -->
          <p v-if="showTask(c)" class="vlc-card__task" :title="firstTaskText(c) || undefined">
            <span class="vlc-card__task-k">场景</span>{{ firstTaskText(c) }}
          </p>
          <p v-if="c.opening" class="vlc-card__opening" :title="openingText(c)">{{ openingText(c) }}</p>
          <!-- 底栏一行到底（2026-11-07 用户「标签一行、编号一行、按钮一行，三层台阶占高 56px」）：
               左 = 来源 + 标签 + 卡号 + 读数（有区分度的才印），右 = 卡的唯一动作。
               卡号只有自定义卡才有区分度，「builtin」这类占位值不上卡面（同 internal tag 判例）。 -->
          <footer class="vlc-card__foot">
            <div class="vlc-card__tags">
              <span class="mk-badge vlc-chip" :class="sourceChip(c)" :title="sourceTitle(c)">{{ sourceText(c) }}</span>
              <span v-for="t in wallTags(c)" :key="t.text" class="mk-badge vlc-chip" :title="t.title">{{ t.text }}</span>
              <span v-if="showCardKey(c)" class="vlc-card__key" :title="c.cardKey || ''">{{ shortCardKey(c.cardKey || '') }}</span>
              <!-- 任务数是「派生学习者」时要做的选择（勾几节课），比难度更有决策价值：
                   整面墙难度相同时只留任务数；混级时两者并列 -->
              <span v-if="taskText(c)" class="vlc-card__count">{{ taskText(c) }}</span>
              <span v-if="showLevel" class="vlc-card__level">{{ levelText(c.knowledgeLevel) }}</span>
            </div>
            <!-- 卡面主操作（2026-12-03 Quiet UI）：整面墙几十颗实心亮蓝按钮会把页头真正的主操作
                 压没。默认细线描边、低对比文字；悬停 / 聚焦本卡时才转成主色描边 + 淡蓝底。 -->
            <button
              type="button"
              class="mk-btn mk-btn--sm vlc-derive-btn"
              :aria-label="`从「${cardTitle(c)}」派生学习者`"
              @click.stop="openDeriveFor(c)"
              @keydown.stop
            >派生学习者</button>
          </footer>
        </article>
      </div>
      <!-- 卡墙分页：数据全量在客户端（索引接口一次给全），筛选后按页切片；
           单页容得下时不渲染页码器（≥2 页才出现） -->
      <Pagination
        v-if="filtered.length > pageSize"
        v-model:page="page"
        v-model:pageSize="pageSize"
        :total="filtered.length"
        :showTotal="true"
      />
    </section>

    <!-- 选角批量栏（页面级兄弟节点，选中后底部浮现；与虚拟学习者页同款全局 mk-batchbar 形态）：
         卡库的主操作是「选身份 → 派生学习者」，批量是常态（一次挑几张身份各派生一个实例）。
         2026-12-05：取消选择同时退出批量态——清空选角后若还留着勾选框，界面就又回到
         「方框都在、但没有任何批量意图」的悬空状态。 -->
    <div v-if="selected.length" class="mk-batchbar">
      <span class="mk-batchbar__count">已选 {{ selected.length }} 张身份卡</span>
      <button type="button" class="mk-link mk-batchbar__cancel" @click="exitPickMode">取消选择</button>
      <button
        type="button"
        class="mk-btn mk-btn--danger"
        :disabled="batchDeleting"
        @click="doBatchDelete"
      >{{ batchDeleting ? '删除中…' : '批量删除' }}</button>
      <button
        type="button"
        class="mk-btn mk-btn--primary"
        @click="openDerive"
      >派生学习者</button>
    </div>

    <!-- 平台生产：建卡入库 + 备好第一个故事，完成后回刷本页（本页是建号的唯一入卡口） -->
    <VirtualLearnerCreate ref="produceRef" @produced="onProduced" />
    <!-- 从卡创建虚拟学习者（身份池主操作） -->
    <CardDeriveDialog ref="deriveRef" @created="onDerived" />
    <!-- 卡库清理 / 清空卡表（按范围干跑预览 + 可选重同步） -->
    <CardLibraryCleanupModal ref="cleanupRef" @done="onCleaned" />
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { RouterLink, useRouter } from 'vue-router'
import { Plus } from 'lucide-vue-next'
import MkPageHead from '@/components/mk/MkPageHead.vue'
import MkFilterSearch from '@/components/mk/MkFilterSearch.vue'
import MkPillSelect from '@/components/mk/MkPillSelect.vue'
import type { FilterOption } from '@/components/mk/adminFilterSelect'
import MkEmptyState from '@/components/mk/MkEmptyState.vue'
import MkLoading from '@/components/mk/MkLoading.vue'
import MkSkeleton from '@/components/mk/MkSkeleton.vue'
import MkSubTabs from '@/components/mk/MkSubTabs.vue'
import Pagination from './Pagination.vue'
import VirtualLearnerCreate from './VirtualLearnerCreate.vue'
import CardDeriveDialog from './CardDeriveDialog.vue'
import CardLibraryCleanupModal, { type CardCleanupScope } from './CardLibraryCleanupModal.vue'
import CardCleanupMenuItem from './CardCleanupMenuItem.vue'
import { cardDisplayTitle, shortCardKey, compareTier, isWallHiddenTag, tierLabel, TIER_RE, knowledgeLevelText, resolveCardTier, countCleanupCandidates, tierWallTag } from './cardDisplay'
import { isInternalTag, isPlaceholderCardKey, tagDisplayText } from './cardTags'
import { plainMathText } from './plainText'
import { openSubPage } from './store'
import { errMsg, liveRefreshSeq } from './live'
import { askConfirm } from './useConfirm'
import { useRowMenu } from './useRowMenu'
import { adminVirtualLearnersApi } from '@/api/adminApi'
import { toast } from '@/utils/toast'
import './sim-responsive.css'

/** 一行式内联空态修饰（筛选后 0 行的卡内列表场景）。
    用常量而非模板里的字面类串：design:check 规则 4 的检测正则匹配任何含独立
    「mk-empty」token 的 class 字面量，会把规范指定的 --line 后缀一并误报。 */
const LINE_EMPTY = 'mk-empty--line'

/** 嵌入模式：作为 tab 渲染时隐藏页面外壳（当前为独立场景，保留以对齐同组页面） */
withDefaults(defineProps<{ embedded?: boolean }>(), { embedded: false })

const router = useRouter()
/** 「已派生实例」KPI：实例在虚拟学习者列表，不在卡墙上 */
function goInstances() {
  void router.push('/admin/virtual-learners')
}

interface CardWallEntry {
  profileId: string
  /** 模板卡是纯档案（2026-10-29），没有账号 → null */
  userId: string | null
  cardKey: string | null
  name: string
  goal: string
  opening: string | null
  knowledgeLevel: string
  tags: string[]
  /** 后端索引给出的档位码；旧后端缺省时回退 tags / golden 卡号 */
  tier?: string
  preset: boolean
  sourceKind: string | null
  email: string | null
  /** 来源身份卡名（2026-10-16 卡=身份模板）：非空即本卡是从另一张卡创建的实例 */
  derivedFrom: string | null
  /** 实例标记（后端 instance-scope 同判据）：derivedFrom 或 origin——旧服务端无此字段 */
  isInstance?: boolean
  /** 故事池任务数（2026-10-27）：创建实例时按任务勾选，卡面先答「这张卡能开几节课」 */
  taskCount?: number
  /** 首个任务标题（2026-10-27）：卡面上真正会被开的那节课叫什么 */
  firstTaskTitle?: string | null
  /** 已派生实例数（2026-10-31 三轮评审 P3）：>0 时卡面标「已派生 N」，与从未用过的卡区分 */
  derivedCount?: number
  /** 后台首个故事生成状态（2026-12-01）：入库秒回后由服务端异步生成 */
  storyGenerationStatus?: 'idle' | 'generating' | 'failed'
  storyGenerationError?: string | null
}

/* ===== 卡墙 ===== */
const cards = ref<CardWallEntry[]>([])
const summary = ref<{ total: number; builtin: number; custom: number; derived: number; cleanupCandidates?: number } | null>(null)
const indexLoading = ref(false)
/** 索引拉取失败原因（非空 = 渲染持久错误态 + 重试入口，而不是把失败画成空态） */
const indexError = ref('')
const keyword = ref('')
/** 档位筛选（空串 = 全部）：选项从墙上真实存在的标签里算，不维护固定词表 */
const tier = ref('')
/** 来源分段（2026-12-04）：'' = 全部 / synthetic / custom。
 *  「预置」档随平台预置 VL 退役——卡库只剩加载进来的合成卡与自建卡。
 *  2026-12-05：「已派生」从这一组移出，改为独立开关（derivedOnly），
 *  否则「自建的已派生卡」两个条件无法同时表达。 */
type SourceTab = '' | 'synthetic' | 'custom' | 'preset'
const tab = ref<SourceTab>('')
/** 「只看已派生」独立开关（与来源档可组合） */
const derivedOnly = ref(false)
/** 视图：卡片墙认人、紧凑表格定位（100+ 张合成卡筛选时表格效率高一个量级）。
 *  2026-12-09：升为页面级页签（MkSubTabs），与 SkillDetail 同构。 */
type CardView = 'cards' | 'table'
const VIEW_TABS: Array<{ key: CardView; label: string }> = [
  { key: 'cards', label: '卡片' },
  { key: 'table', label: '表格' }
]
/** 视图写进 URL（SIM-07）：表格进详情再后退/刷新都回到表格；用 cardView 避开旧详情保留键 ?view= */
const view = ref<CardView>(router.currentRoute?.value?.query?.cardView === 'table' ? 'table' : 'cards')
function onViewChange(key: string) {
  const next: CardView = key === 'table' ? 'table' : 'cards'
  view.value = next
  const q = { ...(router.currentRoute?.value?.query || {}) } as Record<string, unknown>
  if (next === 'table') q.cardView = 'table'; else delete q.cardView
  void router.replace?.({ query: q as never })
}
watch(() => router.currentRoute?.value?.query?.cardView, (v) => { view.value = v === 'table' ? 'table' : 'cards' })
/** 移动端筛选面板开关（SIM-09）：默认收起；计数只算面板内三个条件 */
const filtersOpen = ref(false)
const activeFilterCount = computed(() => [tier.value, tab.value, derivedOnly.value].filter(Boolean).length)
/** 档位筛选胶囊（2026-12-12 三层 tab 收口）：从「一排 13 个 tab」改成带计数的下拉。
 *  选项仍从墙上真实存在的标签里算，不维护固定词表；「全部」的计数是卡墙底册张数。 */
const tierFilterOptions = computed<FilterOption[]>(() => {
  const tiers = [...new Set(cards.value.map((c) => resolveCardTier(c)).filter(Boolean))].sort(compareTier)
  return [
    { value: '', label: '全部', count: wallCards.value.length },
    ...tiers.map((t) => ({ value: t, label: tierLabel(t), count: tierCounts.value[t] || 0 }))
  ]
})
/** 顶部档位横条的本档卡数：取卡墙底册，不随搜索/来源筛选变化（回答「这类有多少张可抽」） */
const tierCounts = computed<Record<string, number>>(() => {
  const out: Record<string, number> = {}
  for (const c of cards.value) {
    const t = resolveCardTier(c)
    if (t) out[t] = (out[t] || 0) + 1
  }
  return out
})

/** 卡墙只放身份卡（2026-10-24 层级收口）：实例归「虚拟学习者」。
 *  接口已过滤，这里再挡一次——旧缓存或别处回放的数据里若仍带 derivedFrom，也不进墙。 */
/* 实例判据与后端 instance-scope.INSTANCE_MARKER_KEYS 对齐：
   derivedFrom（身份克隆）或 origin（批量实验建号）任一存在即实例，不进身份池。
   旧服务端没有 isInstance 字段时才退回只看 derivedFrom。 */
const isInstanceCard = (c: CardWallEntry) => c.isInstance ?? !!c.derivedFrom
const wallCards = computed(() => cards.value.filter((c) => !isInstanceCard(c)))

const cleanupCandidateCount = computed(() => countCleanupCandidates(wallCards.value, summary.value?.cleanupCandidates))

/** 来源归类（与卡脚徽章同一口径）：预置 / 合成 / 其余算自建。
 *  2026-12-20 走查：平台预置虽已退役，旧库仍可能留有 preset=true 的记录；此前卡墙把
 *  它们一律写成「自建」，详情/派生弹窗先判 preset 写「预置」——同一条卡两套来源。 */
function cardCategory(c: Pick<CardWallEntry, 'preset' | 'sourceKind'>): 'synthetic' | 'custom' | 'preset' {
  if (c.preset) return 'preset'
  if (c.sourceKind === 'synthetic') return 'synthetic'
  return 'custom'
}
/** 筛选胶囊的取值回调：下拉只回传 string，这里收窄回各自的联合类型。
 *  键盘契约由 AdminFilterSelect（useListbox）自带，不再需要页面级 roving tablist。 */
function onTierChange(v: string) {
  tier.value = v
}
function onSourceChange(v: string) {
  tab.value = v === 'synthetic' || v === 'custom' || v === 'preset' ? v : ''
}
/** 空态里的「清空筛选」：四个条件一起复位（档位 / 来源 / 关键词 / 只看已派生）。 */
function clearFilters() {
  tier.value = ''
  tab.value = ''
  keyword.value = ''
  derivedOnly.value = false
}
/** 来源分段（读数即筛选入口）：全部 / 合成 / 自建 + 「只看已派生」独立开关。
 *  2026-12-04 用户拍板「不再预制，以加载 / 导入为主」：卡库只有加载进来的卡（合成=synthetic）
 *  与自建卡（导入/平台生产），「预置」这一档随平台预置 VL 一并退役。
 *  2026-12-05 走查（P0）三处口径修正：
 *   ① 计数随**当前档位**联动（此前一律取卡墙全量——「选完 A 档后下面仍挂全局 101」，
 *      看起来像筛选没生效）。一个数字只有在「本档还有多少」这个问题上成立才有意义。
 *   ② 「已派生」原本与来源塞在同一组互斥选项里，「自建的已派生卡」无法同时表达。
 *      现在拆成独立开关，与来源筛选可组合。
 *   ③ 分母只跟档位不跟搜索：档位是「在看哪一类」，搜索是临时动作。 */
const sourcedCardsOfTier = computed(() => {
  const kw = keyword.value.trim().toLowerCase()
  return wallCards.value.filter((c) => {
    if (tier.value && resolveCardTier(c) !== tier.value) return false
    if (!kw) return true
    return [
      c.name, c.cardKey, c.goal, c.opening, c.email,
      ...wallTags(c).map((t) => t.text),
      ...c.tags.filter((t) => !isInternalTag(t))
    ]
      .filter(Boolean)
      .some((v) => String(v).toLowerCase().includes(kw))
  })
})
const sourceTabs = computed(() => {
  const base = sourcedCardsOfTier.value
  const count = (fn: (c: CardWallEntry) => boolean) => base.filter(fn).length
  const presetCount = count((c) => cardCategory(c) === 'preset')
  return [
    { key: '' as SourceTab, label: '全部', count: base.length },
    ...(presetCount > 0 ? [{ key: 'preset' as SourceTab, label: '预置', count: presetCount }] : []),
    { key: 'synthetic' as SourceTab, label: '合成', count: count((c) => cardCategory(c) === 'synthetic') },
    { key: 'custom' as SourceTab, label: '自建', count: count((c) => cardCategory(c) === 'custom') }
  ]
})
/** 来源筛选胶囊的选项：读数即筛选入口（原「一排来源 tab」的同一份计数）。 */
const sourceFilterOptions = computed<FilterOption[]>(() =>
  sourceTabs.value.map((t) => ({ value: t.key, label: t.label, count: t.count }))
)
/** 「只看已派生」开关的计数：同样以当前档位为分母。 */
const derivedOnlyCount = computed(() =>
  sourcedCardsOfTier.value.filter((c) => (c.derivedCount || 0) > 0).length
)
/** 档位正序（A → E → F1 → F5B）+ 同档按卡号。默认首屏应是体系主干，
 *  而不是按 cardKey 倒序把 F5B 负样本顶到最前（用户走查：前两排全是分诊负样本，
 *  A·学科体系被压到最底下）。compareTier 已按 A..E / 1000+F… 编好序，此处只做应用。 */
function compareWallCards(a: CardWallEntry, b: CardWallEntry): number {
  const ta = resolveCardTier(a)
  const tb = resolveCardTier(b)
  if (ta || tb) {
    const d = compareTier(ta, tb)
    if (d) return d
  }
  return String(a.cardKey || a.profileId).localeCompare(String(b.cardKey || b.profileId), 'zh-Hans-CN')
}
const filtered = computed(() => {
  const kw = keyword.value.trim().toLowerCase()
  const rows = cards.value.filter((c) => {
    if (isInstanceCard(c)) return false
    if (tab.value && cardCategory(c) !== tab.value) return false
    // 「只看已派生」是独立开关，与来源档可同时生效
    if (derivedOnly.value && !(c.derivedCount || 0)) return false
    if (tier.value && resolveCardTier(c) !== tier.value) return false
    if (!kw) return true
    // 搜索只认卡面能看见的标签（场景 / 目标的中文名 + 自定义卡的原样标签）；
    // preset: / hash: 这些内部标记不上墙，也就不该在搜索里命中（2026-10-24）
    return [
      c.name, c.cardKey, c.goal, c.opening, c.email,
      ...wallTags(c).map((t) => t.text),
      ...c.tags.filter((t) => !isInternalTag(t))
    ]
      .filter(Boolean)
      .some((v) => String(v).toLowerCase().includes(kw))
  })
  return rows.sort(compareWallCards)
})

/* 卡墙分页：数据全量在客户端（索引接口一次给全），筛选后按页切片；
   关键词/数据变化自动回第 1 页（同 VirtualLearners 判例）。 */
const page = ref(1)
const pageSize = ref(30)
const pagedCards = computed(() => {
  const start = (page.value - 1) * pageSize.value
  return filtered.value.slice(start, start + pageSize.value)
})
/* 筛选一变：回第 1 页 + 清空选中（与 VirtualLearners 同一规则——批量条不得继续按
   视口外/筛掉的旧集合执行派生）；数据刷新：回第 1 页 + 按存活 id 收敛选中，
   已删的卡不会留在批量集合里让派生对话框显示 0 张。 */
watch([keyword, tier, tab, derivedOnly], () => {
  page.value = 1
  if (selected.value.length) clearPick()
})
watch(cards, () => {
  page.value = 1
  if (!selected.value.length) return
  const alive = new Set(cards.value.map((c) => c.profileId))
  const next = selected.value.filter((id) => alive.has(id))
  if (next.length !== selected.value.length) selected.value = next
}, { deep: true })
/* 档位下拉随数据变化消失时，把已失效的 tier 复位——否则页面停在「筛空」且没有可复位控件 */
watch(tierFilterOptions, (opts) => {
  if (tier.value && !opts.some((o) => o.value === tier.value)) tier.value = ''
})
/* 页码收敛：改大 pageSize 或数据缩减后 current page 超界时回落（单页时页码器不渲染，
   不能只依赖 Pagination 自带的越界收敛——它被 v-if 卸载后收不到变化） */
watch([filtered, pageSize], () => {
  const max = Math.max(1, Math.ceil(filtered.value.length / pageSize.value))
  if (page.value > max) page.value = max
})

/** 索引请求互斥：后台轮询与手动刷新不叠请求（先到的那个说了算）；
 *  互斥期间又来了一次手动刷新（如建卡后「先回刷、再起故事任务、再回刷」），
 *  在当前请求结束后补一次，避免第二次刷新被丢掉、卡墙错过 generating 状态。 */
let indexFetching = false
let pendingIndexRefresh = false
/**
 * 拉卡库索引。
 * @param quiet 后台轮询：不切骨架、不清错误提示、失败也不弹 toast（避免 4s 一条错误刷屏）
 */
async function loadIndex(quiet = false) {
  if (indexFetching) {
    if (!quiet) pendingIndexRefresh = true
    return
  }
  indexFetching = true
  if (!quiet) {
    indexLoading.value = true
    indexError.value = ''
  }
  try {
    const res = await adminVirtualLearnersApi.cardsIndex()
    const d = (res.data?.data ?? res.data) as { cards: CardWallEntry[]; summary: { total: number; builtin: number; custom: number; derived: number; cleanupCandidates?: number } }
    cards.value = d?.cards ?? []
    summary.value = d?.summary ?? null
  } catch (e) {
    if (!quiet) {
      const msg = errMsg(e) || '卡库加载失败'
      indexError.value = msg
      toast.error(msg)
    }
  } finally {
    indexFetching = false
    if (!quiet) indexLoading.value = false
    if (pendingIndexRefresh) {
      pendingIndexRefresh = false
      void loadIndex()
    }
  }
}

/* ===== 后台故事生成态轮询（2026-12-01）=====
   卡入库是秒回的，首个故事在服务端后台生成。卡墙上有任何一张卡处于 generating 时，
   每 4s 静默回刷一次索引，故事落库后卡面开场白/场景自动出现、徽标自动消失；
   没有生成中的卡就停表。轮询只在页面挂载期间存在，组件卸载即清理。 */
const STORY_POLL_MS = 4000
let storyPollTimer: ReturnType<typeof setInterval> | null = null
const hasGeneratingStory = computed(() =>
  cards.value.some((c) => c.storyGenerationStatus === 'generating')
)
function stopStoryPoll() {
  if (!storyPollTimer) return
  clearInterval(storyPollTimer)
  storyPollTimer = null
}
function ensureStoryPoll() {
  if (!hasGeneratingStory.value || storyPollTimer) return
  storyPollTimer = setInterval(() => { void loadIndex(true) }, STORY_POLL_MS)
}
watch(hasGeneratingStory, (on) => {
  if (on) ensureStoryPoll()
  else stopStoryPoll()
})
onUnmounted(stopStoryPoll)
/* 首次挂载拿到的索引里就可能已有 generating：ensure 在 load 之后由 watch 触发；
   另外，若静默刷新期间状态收敛，watch 会停表。 */

/** 点卡 → 卡详情二级页（?view=card&id=<profileId>；detailComponents 全局渲染，跨 scene 可用。
    2026-10-06 抽屉退役：详情/导入两个 mk-drawer 迁标准二级页 CardDetailPage/CardImportPage） */
function openCard(c: CardWallEntry) {
  /* 面包屑与详情 H1 必须同源（2026-12-05 走查 P0）：详情页 H1 用 cardDisplayTitle(name, goal)
     合并出的整句，而面包屑此前取默认卡名（name 原文，常带「想解决」前缀且不含目标），
     于是同一张卡在面包屑与 H1 上是两个不同的标题。这里显式传 label，两处同一句。 */
  openSubPage('card', c.profileId, { label: cardTitle(c) })
}

/* ===== 加载内置卡库（2026-12-04 用户拍板：不再预制，以加载 / 导入为主）=====
   后端：GET /api/admin/virtual-learners/cards/library 探测可用性与张数；
        POST .../cards/library/load 幂等补缺（已有的卡跳过，不覆盖运营改过的卡）。
   启动期不再自动播种：新库打开是空的，由空态与页头按钮引导这里加载。 */
interface BundledLibraryInfo {
  available: boolean
  total: number
  reason?: string
}
interface BundledLibraryLoadResult {
  results: Array<{ cardKey: string | null; action: 'created' | 'updated' | 'skipped' | 'failed'; reason?: string }>
  summary: { total: number; created: number; updated: number; skipped: number; failed: number } | null
}

const libraryLoading = ref(false)
const libraryInfo = ref<BundledLibraryInfo | null>(null)
const staleNoticeDismissed = ref(false)
/** 预置卡库是否还有缺口（2026-12-05 走查）：库内卡数已达到预置总量时，
 *  「同步预置卡库」常驻顶栏只是误触风险（它做的是幂等补缺，没有缺口就没有意义）。
 *  数量取自索引 summary 的 total（与预置总数同口径：一张卡一行）。 */
const libraryNeedsSync = computed(() => {
  const total = libraryInfo.value?.total ?? 0
  if (!total) return false
  return (summary.value?.total ?? 0) < total
})
/** 库内总数明显超过内置卡库总数（如升级精简后库里还留着老版退场卡）时给出温和梳理提示 */
const hasExtraStaleNotice = computed(() => {
  const total = libraryInfo.value?.total ?? 0
  if (!libraryInfo.value?.available || !total || staleNoticeDismissed.value) return false
  return (summary.value?.total ?? 0) > total
})

const { menuOpen, toggleMenu, closeMenu, popStyle } = useRowMenu()
const cleanupRef = ref<InstanceType<typeof CardLibraryCleanupModal> | null>(null)
function openCleanup(scope: CardCleanupScope = 'all', resyncDefault = false) {
  closeMenu()
  cleanupRef.value?.open(scope, resyncDefault)
}
function onCleaned() {
  exitPickMode()
  void loadIndex()
}

async function doOverwriteSync() {
  closeMenu()
  const total = libraryInfo.value?.total ?? 0
  const ok = await askConfirm({
    title: '覆盖刷新内置卡库',
    message: `将用当前内置卡库（${total} 张）覆盖更新同 cardKey 身份卡的人设、故事池与随卡资料（已有卡若被改过将被覆盖）。`,
    confirmText: '覆盖刷新',
    danger: false,
  })
  if (!ok) return
  await doLoadLibrary(true)
}

async function loadLibraryInfo() {
  try {
    const res = await adminVirtualLearnersApi.cardsLibraryInfo()
    const d = (res.data?.data ?? res.data) as BundledLibraryInfo | undefined
    libraryInfo.value = d ?? null
  } catch {
    // 只读副信息：拿不到就不显示加载按钮，不影响列表
    libraryInfo.value = null
  }
}

async function doLoadLibrary(update = false) {
  libraryLoading.value = true
  try {
    const res = await adminVirtualLearnersApi.cardsLibraryLoad(update ? { update: true } : undefined)
    const d = (res.data?.data ?? res.data) as BundledLibraryLoadResult | undefined
    const s = d?.summary
    const updatedPart = s?.updated ? ` · 更新 ${s.updated}` : ''
    const message = s
      ? `内置卡库已加载：新增 ${s.created}${updatedPart} · 跳过 ${s.skipped}${s.failed ? ` · 失败 ${s.failed}` : ''}`
      : '内置卡库已加载'
    if (s?.failed) toast.warning(message)
    else toast.success(message)
    await loadIndex()
  } catch (e) {
    toast.error(errMsg(e) || '内置卡库加载失败')
  } finally {
    libraryLoading.value = false
  }
}

/** 导入卡 → 卡导入二级页（id 为常量占位；返回卡墙时本组件重挂载自动刷新索引）。
 *  label 覆盖面包屑显示名——'new' 是路由占位不是文案（2026-10-31 二轮评审 P2）。 */
function openImport() {
  openSubPage('card-import', 'new', { label: '导入卡' })
}

/* ===== 平台生产（卡库的第二个入卡口）=====
   生产 = 建卡入库 + 备好第一个故事（建号入口只在卡库，虚拟学习者页只做派生）。
   子组件在建卡后与故事落库后各回调一次（故事决定卡墙的「开场白」），这里只负责回刷。 */
const produceRef = ref<InstanceType<typeof VirtualLearnerCreate> | null>(null)

function openProduce() {
  produceRef.value?.open()
}
function onProduced() {
  void loadIndex()
}

function cardName(c: CardWallEntry): string {
  return c.name || c.cardKey || c.email || '未命名卡'
}
/** 卡面标题（2026-11-07）：name 常是「想解决 + 目标」，goal 是「领域：具体场景」——
  两者取信息更全的一条，避免上下两行同一句话印两遍。
  2026-12-01：先做 LaTeX 纯文本化——卡文档里 `$lg p-h$` / `$phi$` 这类源码会裸露在标题上。 */
function cardTitle(c: CardWallEntry): string {
  return cardDisplayTitle(plainMathText(cardName(c)), plainMathText(c.goal || ''))
}
/** 卡面正文三行（目标/场景/开场白）统一走纯文本化，模板与 show* 判定用同一份值 */
function goalText(c: CardWallEntry): string {
  return plainMathText(c.goal || '')
}
function openingText(c: CardWallEntry): string {
  return plainMathText(c.opening || '')
}
function firstTaskText(c: CardWallEntry): string {
  return plainMathText(c.firstTaskTitle || '')
}
function sourceText(c: Pick<CardWallEntry, 'preset' | 'sourceKind'>): string {
  if (c.preset) return '预置'
  if (c.sourceKind === 'web') return 'web'
  if (c.sourceKind === 'synthetic') return '合成'
  return '自建'
}
/** 来源软胶囊（2026-12-03 Quiet UI）：合成 / 自建共用低饱和 12% 底，
 *  不再用 --info/--ok 这类高对比语义色块把 30 张卡同时点亮。
 *  2026-12-04：预置档退役，只剩合成 / 自建两种来源。 */
function sourceChip(c: Pick<CardWallEntry, 'preset' | 'sourceKind'>): string {
  const category = cardCategory(c)
  if (category === 'synthetic') return 'vlc-chip--synthetic'
  return 'vlc-chip--custom'
}
function sourceTitle(c: Pick<CardWallEntry, 'preset' | 'sourceKind'>): string {
  if (c.preset) return '来源：平台预置卡'
  if (c.sourceKind === 'web') return '来源：网络采集卡'
  if (c.sourceKind === 'synthetic') return '来源：合成生成卡'
  return '来源：后台创建'
}
/* 知识水平译名单源化（2026-11-22 审计 P3）：与画像/创建侧同字段同词表 */
function levelText(level: string): string {
  return knowledgeLevelText(level)
}

/**
 * 卡面标签（2026-10-24 用户「preset:… 是无意义信息，要加就换点数据」）：
 * 预置卡 tags 里的 sourceType / goalType 是英文枚举，转成运营看得懂的中文短标签
 * （词表单源在 cardTags.tagDisplayText，与卡详情页共用）；
 * preset: / hash: / builtin / vN / in_scope 属于内部标记，一律不上卡面。
 * 自定义卡上的其它标签按原样显示（最多两枚），不编造没有的数据。
 */
interface WallTag {
  text: string
  title?: string
}
function wallTags(c: CardWallEntry): WallTag[] {
  const out: WallTag[] = []
  const tt = tierWallTag(c)
  if (tt) out.push(tt)
  for (const tag of c.tags) {
    if (isInternalTag(tag)) continue
    if (isWallHiddenTag(tag)) continue
    // 档位码（A–E / F1–F5B）单独一档：码本身没有语义，印成「F5B · 分诊负样本」
    const tier = String(tag).trim()
    const isTier = TIER_RE.test(tier)
    const text = isTier ? tierLabel(tier) : tagDisplayText(tag)
    if (!out.some((x) => x.text === text)) out.push({ text, title: isTier ? `卡库档位：${tierLabel(tier)}` : undefined })
    if (out.length === 2) break
  }
  return out
}
/** 卡号与内部 profileId 相同、或整面墙都是同一个卡号时，卡号行没有区分度，不渲染。
 *  2026-10-27 再收紧：`builtin` 是预置卡的系统占位值（整面墙 20 张卡全印这两个字），
 *  它既不是卡号也不区分任何两张卡，按内部标记处理。 */
function showCardKey(c: CardWallEntry): boolean {
  const key = (c.cardKey || '').trim()
  if (!key) return false
  if (isPlaceholderCardKey(key)) return false
  // 卡号位不该出现 preset:… / hash:… 这类内部串（2026-12-01：旧卡把内部标记写进 cardKey 时，
  // 长串会横穿卡脚把相邻卡盖住）
  if (isInternalTag(key)) return false
  if (key === c.profileId || key === c.userId) return false
  const wall = cards.value
  return !(wall.length > 1 && wall.every((x) => (x.cardKey || '').trim() === key))
}

/** 任务数文案（2026-10-27）：只标「多任务的卡」——整面墙都是 1 个任务时，
    每张卡印一遍「1 个任务」不区分任何两张卡；真有多任务的卡才是值得注意的那张。
    老接口没有该字段（undefined）同样不占位，不把「不知道」写成「0 个任务」。 */
function taskText(c: CardWallEntry): string {
  const n = c.taskCount
  return typeof n === 'number' && n > 1 ? `${n} 个任务` : ''
}

/* 卡面同义去重（2026-11-04 评审）：卡库里 learningGoal（接口 goal，=goalSeed.domain）与
   firstTaskTitle（=story.title）同源同值，读成「目标 X」+「场景 X」两行同一句话；
   name 又常是「想解决 + 目标」（想解决…/想搞懂…）——三行同义复述，单卡扫视时全是复读。
   与 showLevel / taskText / showCardKey 同一条密度口径：不比卡名多给信息、也不区分任何
   两张卡的行，不上卡面。只去重展示，不改数据。 */
function normText(s: string): string {
  return s.replace(/\s+/g, '').toLowerCase()
}
/** 目标行：卡名里已含目标（如「想解决」+goal）时不重复印 */
function showGoal(c: CardWallEntry): boolean {
  const g = normText(goalText(c))
  if (!g) return false
  return !normText(cardTitle(c)).includes(g)
}
/** 任务行：与卡名 / 目标行同值（story.title 恒等于 goalSeed.domain）时不再复述 */
function showTask(c: CardWallEntry): boolean {
  const t = normText(firstTaskText(c))
  if (!t) return false
  const n = normText(cardTitle(c))
  if (t === n || n.includes(t)) return false
  const g = normText(goalText(c))
  return !(g && (t === g || g.includes(t) || t.includes(g)))
}

/* 难度只在「有区分度」时上卡面（2026-10-27 密度收口）：整面墙 21 张卡全是「入门」时，
   这行字每张都印一遍，既不是读数也不是可操作信息，只是把卡脚垫高。 */
const showLevel = computed(() => {
  const levels = new Set(cards.value.map((c) => c.knowledgeLevel || ''))
  return levels.size > 1
})

/* ===== 选角 → 创建虚拟学习者（2026-10-16 卡=身份模板，卡库即身份池） ===== */
/** 待创建的身份卡 id（卡墙勾选框 v-model） */
const selected = ref<string[]>([])
/** 批量态（2026-12-05）：只有进入批量态才给卡片/表格挂勾选框，
 *  否则「全选本页」指向一个界面上看不见的批量集合（走查：交互意图割裂）。 */
const pickMode = ref(false)
function exitPickMode() {
  pickMode.value = false
  clearPick()
}

/* 一次派生上限 = 后端 cloneCardsToLearners 的 CLONE_MAX_ITEMS（20）。
   超出时后端直接 400「一次最多派生 20 张卡」，前端必须在勾选阶段就挡住，
   而不是让对话框显示「创建 30 个」再失败。 */
const DERIVE_MAX = 20
/** 超限提示只写一处：勾选与全选共用同一句（同一事实不在同屏说两套） */
const DERIVE_MAX_NOTE = `一次最多派生 ${DERIVE_MAX} 张身份卡`

function togglePick(profileId: string) {
  const i = selected.value.indexOf(profileId)
  if (i >= 0) { selected.value.splice(i, 1); return }
  if (selected.value.length >= DERIVE_MAX) {
    toast.info(DERIVE_MAX_NOTE)
    return
  }
  selected.value.push(profileId)
}
function clearPick() {
  selected.value = []
}
/* 全选本页（2026-11-02 评审 R14）：卡面每张都有勾选框，却没有「全选」也没有批量入口的
   交代；给卡头一枚全选，勾完底部批量条才露面（跨页勾选靠逐张点，与虚拟学习者页同一规则）。 */
const allPicked = computed(
  () => pagedCards.value.length > 0 && pagedCards.value.every((c) => selected.value.includes(c.profileId))
)
const pickIndeterminate = computed(
  () => !allPicked.value && pagedCards.value.some((c) => selected.value.includes(c.profileId))
)
function togglePickAll() {
  const ids = pagedCards.value.map((c) => c.profileId)
  if (allPicked.value) {
    const drop = new Set(ids)
    selected.value = selected.value.filter((id) => !drop.has(id))
    return
  }
  const room = DERIVE_MAX - selected.value.length
  if (room <= 0) {
    toast.info(DERIVE_MAX_NOTE)
    return
  }
  const merged = [...new Set([...selected.value, ...ids])]
  if (merged.length > DERIVE_MAX) toast.info(DERIVE_MAX_NOTE)
  selected.value = merged.slice(0, DERIVE_MAX)
}

const deriveRef = ref<InstanceType<typeof CardDeriveDialog> | null>(null)

function openDerive() {
  if (!selected.value.length) return
  deriveRef.value?.openWith([...selected.value])
}

/** 卡面「创建学习者」：单卡一键进同一个面板（不经过勾选队列） */
function openDeriveFor(c: { profileId: string }) {
  deriveRef.value?.openWith([c.profileId])
}

/** 创建成功：清勾选 + 回刷，并在卡墙顶部留一条持久结果条（实例不在卡墙上，
 *  toast 一闪而过后人找不到刚建的去哪了）。 */
const batchDeleting = ref(false)
async function doBatchDelete() {
  const ids = [...selected.value]
  if (!ids.length || batchDeleting.value) return
  const ok = await askConfirm({
    title: '删除选中身份卡',
    message: `确认删除选中的 ${ids.length} 张身份卡？\n仅会删除无账号且未派生实例的卡，随卡资料一并删除，不可撤销。`,
    confirmText: '删除',
    danger: true,
  })
  if (!ok) return
  batchDeleting.value = true
  try {
    const res = await adminVirtualLearnersApi.cardsBatchDelete(ids)
    const d = (res.data?.data ?? res.data ?? {}) as {
      deleted?: string[]
      skipped?: Array<{ profileId: string; reason: string }>
      errors?: Array<{ profileId: string; error: string }>
    }
    const delN = d.deleted?.length ?? 0
    const skipN = d.skipped?.length ?? 0
    const errN = d.errors?.length ?? 0
    const msg = `已删除 ${delN} 张卡${skipN ? ` · 受保护跳过 ${skipN} 张` : ''}${errN ? ` · 失败 ${errN} 张` : ''}`
    if (errN) toast.warning(msg)
    else if (delN > 0) toast.success(msg)
    else toast.info(msg)
    exitPickMode()
    await loadIndex()
  } catch (e) {
    toast.error(errMsg(e) || '批量删除失败')
  } finally {
    batchDeleting.value = false
  }
}

const lastCreatedProfiles = ref<Array<{ profileId: string; name: string }>>([])
function onDerived(created: Array<{ profileId: string; name: string }>) {
  lastCreatedProfiles.value = created
  clearPick()
  void loadIndex()
}

/* ===== 导出（卡库级动作，留在本页）===== */
const exporting = ref(false)

async function doExport() {
  exporting.value = true
  try {
    const res = await adminVirtualLearnersApi.cardsExport()
    const d = res.data?.data ?? res.data
    const content = String(d?.content || '')
    const blob = new Blob([content], { type: 'text/yaml;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `learner-cards-${new Date().toISOString().slice(0, 10)}.yaml`
    document.body.appendChild(a)
    a.click()
    a.remove()
    URL.revokeObjectURL(url)
    toast.success(`已导出 ${d?.count ?? 0} 张卡`)
  } catch (e) {
    toast.error(errMsg(e) || '导出失败')
  } finally {
    exporting.value = false
  }
}

onMounted(() => {
  void loadIndex()
  void loadLibraryInfo()
})
/* 顶栏刷新：Shell 广播 liveRefreshSeq，本页此前只在挂载时拉一次，别人刚导入/加载的卡看不到 */
watch(liveRefreshSeq, () => {
  void loadIndex()
  void loadLibraryInfo()
})
</script>

<style scoped>
/* 2026-11-04：撤掉页面私有的 max-width:720px + grid-template-columns——前者把 KPI 行
   钉成窄列（1920 下只占内容区 44%，右侧空 904px），后者在 .mk-kpi-grid 的 flex 容器上
   本就不生效；KPI 带宽窄交给共享原语的 flex 铺满 + 180px 换行点。 */
/* ===== 卡墙（2026-10-05 卡库改版；2026-12-03 四列收敛）：自适应卡网格 ===== */
/* 工具栏（2026-12-12 三层 tab 收口）：页面只剩「卡片 / 表格」一排页签；
   档位、来源、只看已派生、搜索、批量入口全部收进卡头这一行。
   原先档位 13 项、来源 3 项各占一排下划线页签，同一块内容被三层 tab 包围。
   筛选胶囊走全站统一 AdminFilterSelect（本档/本来源计数在选项里），左组内部允许折行。 */
.vlc-head { gap: var(--wf-space-2); }
.vlc-filters {
  display: flex; flex-wrap: wrap; align-items: center;
  gap: var(--wf-space-2); min-width: 0; flex: 1 1 auto;
}
.vlc-derivedonly__n {
  margin-left: 6px;
  font-variant-numeric: tabular-nums;
  font-weight: 400;
  color: var(--mk-faint);
}

.vlc-wall {
  display: grid;
  /* 2026-12-03：宽屏锁 4 列。此前 minmax(320px) 在 1920 落到 4–5 列、2560 落到 5–6 列，
     `PID 控制参数整定与积分饱和` 这类标题被截成碎片。4 列下每卡≈390–430px，标题能完整读。 */
  grid-template-columns: minmax(0, 1fr);
  gap: var(--wf-space-3);
  padding: 16px;
}
@media (min-width: 680px) {
  .vlc-wall { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (min-width: 1180px) {
  .vlc-wall { grid-template-columns: repeat(3, minmax(0, 1fr)); }
}
@media (min-width: 1500px) {
  .vlc-wall { grid-template-columns: repeat(4, minmax(0, 1fr)); }
}

/* 表格视图：紧凑行（46px），百卡定位优先于呼吸感；仍走 .mk-table 的列宽/对齐原语 */
.vlc-table { --mk-list-row-h: 46px; }
.vlc-table .mk-table { min-width: 980px; }
.vlc-row-name {
  display: block;
  max-width: 360px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 600;
  color: var(--mk-ink);
}
.vlc-row-goal {
  max-width: 420px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--mk-muted);
}
.vlc-c-check { width: 40px; }
.vlc-c-check input { width: 15px; height: 15px; accent-color: var(--mk-blue, #2f6ae0); cursor: pointer; }
.vlc-c-source { width: 92px; }
.vlc-c-tier { width: 150px; }
.vlc-c-num { width: 72px; }
/* 卡面 = 纵向 flex + 底部操作钉底（2026-10-27 用户「高度不一样，信息密度也不高」）：
   同一行的卡被网格拉到等高，但内容按顶部堆叠时，少一行标签的卡按钮会浮在中间、
   多一行的卡按钮落在底部——一排卡里「创建学习者」高低错落，扫视时读不成一条线。
   钉底后按钮恒在同一基线，行高差异只体现为卡内留白。 */
.vlc-card {
  display: flex;
  flex-direction: column;
  gap: var(--wf-space-2);
  padding: 12px;
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-xl);
  cursor: pointer;
  transition: border-color 0.12s ease, background 0.12s ease;
  min-width: 0;
}
/* 默认面 / 选中面走全局 .mk-choice / .mk-choice--on（2026-11-09 收敛）：
   未选中时本类只落默认底色，避免 scoped 压掉原语的选中底色。 */
.vlc-card:not(.mk-choice--on) { border-color: var(--mk-line); background: var(--mk-surface); }
.vlc-card:not(.mk-choice--on):hover { border-color: color-mix(in srgb, var(--mk-blue) 50%, transparent); }
.vlc-card:focus-visible { outline: 2px solid var(--mk-blue); outline-offset: 1px; }
/* grid 子项默认 min-width:auto：hash / cardKey / tag 都是长不可断串，会把网格轨道
   撑出卡宽，内容直接画到卡框外、被下一张卡整块盖住（走查：来源/版本角标被邻卡遮没、
   hash 条横跨到下一列）。卡片是固定网格轨，子项必须允许收缩，再由各自省略号收尾。 */
.vlc-card > * { min-width: 0; }
/* 2026-11-10 用户走查「派生那个 pill 在卡片上的高度都不一致」：卡头原是 center——
   标题折成两行时，右侧「已派生 N」徽章跟着沉到两行中线（57px 卡头里居中 → 比单行卡低 12px），
   一排卡扫过去徽章高低错落。改 flex-start：徽章与勾选框都钉在标题首行，行与行之间才对得齐。
   （标题行高 24.75 / 徽章 23.34，首行内垂直差 <1px，肉眼不可见） */
.vlc-card__head { display: flex; align-items: flex-start; gap: var(--wf-space-2); min-width: 0; }
.vlc-card__name {
  font-size: var(--mk-fs-body);
  color: var(--mk-ink);
  /* 2026-11-04 评审：1920/2560 卡墙列更窄，长概念名（想解决纯情绪宣泄/急…）被压到
     161px 单行省略、标题只剩半句。名称是卡面主标识，允许折到两行、超出再省略——
     不撑破卡片（min-width:0 已收），与下方 .vlc-card__goal 同款换行截断。 */
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  overflow-wrap: anywhere;
  /* 名称是唯一可伸缩项：长标题吃满剩余宽度后自己省略，别去压徽章 */
  flex: 1 1 auto;
  min-width: 0;
}
/* 来源角标可收缩：名字长时 flex:none 的角标会被挤出卡框，允许它收缩并省略 */
.vlc-card__head .mk-badge {
  /* 2026-10-20：原先允许 flex-shrink，4K 卡墙列更窄时长标题会把「预置」压成一条
     只剩圆角边的色块（截图见走查）。徽章固定不缩，名称自己省略；上限 50% 兜住极端
     长来源词（自建 / 预置 这类两字词远达不到），超长时才在徽章内部省略。 */
  flex: 0 0 auto;
  max-width: 50%;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* 卡头状态区（.vlc-card__status）基础样式与窄卡上移规则见 sim-responsive.css
   （本文件已到体积冻结线，只减不增）。 */
.vlc-card__key {
  font-family: var(--mk-mono);
  font-size: var(--mk-fs-micro);
  color: var(--mk-faint);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* 目标文案：只有真的有内容才占位（2026-10-27）。此前恒占两行高（min-height: 2.9em），
   没有目标的卡也留一块空白，卡内密度被这条「空气」拉低。 */
.vlc-card__goal {
  margin: 0;
  font-size: var(--mk-fs-micro);
  color: var(--mk-ink);
  line-height: 1.5;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.vlc-card__opening {
  margin: 0;
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
  line-height: 1.5;
  /* 2026-11-04 评审：开场白是长句（1920 下 715px 挤进 275px 单行），单行省略只剩一小截；
     折到两行再截断，仍是预览不铺满整卡，且不删文本（完整值仍在 title 兜底）。 */
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  overflow-wrap: anywhere;
}
/* 首个任务行：与目标同字号，前面一个弱化的小标签；单行省略（标题通常 8–14 字） */
.vlc-card__task {
  margin: 0;
  font-size: var(--mk-fs-micro);
  color: var(--mk-ink);
  line-height: 1.5;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.vlc-card__task-k {
  margin-right: 5px;
  color: var(--mk-muted);
}
/* 标签 + 卡号同一行：标签左、卡号右对齐吃掉剩余宽度（卡号本身仍可省略） */
.vlc-card__tags {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--wf-space-1);
  min-width: 0;
}
/* 单个 chip 可能就是一整串 preset:…+hash:…，必须能在卡宽内收缩并省略，
   否则超出卡宽后画到邻卡上（走查：标签/hash 被邻卡切断且无省略号） */
.vlc-card__tags .mk-badge {
  max-width: 100%;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.vlc-card__tags .vlc-card__key { max-width: 45%; }
/* 勾选框：卡整体是 role=button，勾选框是它内部唯一的交互子控件，故撑到可点面积（≥24px 触控基准） */
.vlc-card__pick {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  margin-left: -4px;
  flex: none;
  cursor: pointer;
}
.vlc-card__pick input[type='checkbox'] {
  width: 15px;
  height: 15px;
  accent-color: var(--mk-blue, #2f6ae0);
  cursor: pointer;
}
.vlc-card__foot {
  display: flex;
  align-items: center;
  /* 左读数、右动作：标签 / 卡号 / 任务数 / 难度全在左，按钮吃掉剩余宽度靠右 */
  justify-content: space-between;
  gap: var(--wf-space-2);
  /* 钉底（2026-10-27）：卡被同行拉高时，按钮落到卡底同一基线，不再随内容行数浮动 */
  margin-top: auto;
  padding-top: 4px;
  min-width: 0;
}
/* 卡脚左侧的读数（任务数 / 难度）沿着一行排，换行也不新起台阶 */
.vlc-card__count,
.vlc-card__level { font-size: var(--mk-fs-micro); color: var(--mk-muted); }
.vlc-card__count + .vlc-card__level::before { content: '·'; margin-right: 4px; }
/* 来源 / 标签 / 派生读数统一为低饱和软胶囊（2026-12-03 Quiet UI）：
   预置不再用高对比 info 蓝块，合成/自建/已派生都压到 6–12% 底色——
   满屏几十张卡同时亮着实心蓝，会把页头「导入卡」这个唯一主操作压没。
   选择器带 scoped 属性（0,2,0），稳压 .mk-badge--info 等同级原语。 */
.vlc-chip {
  background: color-mix(in srgb, var(--mk-ink) 6%, transparent);
  border-color: transparent;
  color: var(--mk-muted);
  font-weight: 400;
}
.vlc-chip--synthetic { background: color-mix(in srgb, var(--mk-ink) 8%, transparent); }
.vlc-chip--custom { background: color-mix(in srgb, var(--mk-violet-fill) 10%, transparent); color: var(--mk-muted); }
/* 「已派生 N」软标（2026-12-05 Quiet UI）：绿底绿字在满墙卡面里比主操作还跳。
   退成无底色 + 小圆点 + 次级文字，计数仍可读但不抢视线。 */
.vlc-derived-soft {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: var(--mk-admin-fs-aux);
  color: var(--mk-muted);
  white-space: nowrap;
}
.vlc-derived-soft__dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: color-mix(in srgb, var(--mk-green) 55%, var(--mk-faint));
}
/* 卡面唯一动作（2026-12-03 Quiet UI）：默认细线描边 + 低对比文字；
   悬停/聚焦本卡才转主色描边与 6% 淡蓝底，不再满墙实心蓝按钮。 */
.vlc-derive-btn {
  flex: none;
  border-color: var(--mk-line);
  background: transparent;
  color: var(--mk-muted);
  font-weight: 600;
}
.vlc-derive-btn:hover,
.vlc-card:hover .vlc-derive-btn,
.vlc-card:focus-within .vlc-derive-btn {
  border-color: color-mix(in srgb, var(--mk-blue) 44%, var(--mk-line));
  background: var(--mk-blue-bg);
  color: var(--mk-blue-text);
}
/* 勾选框默认隐形（2026-12-03）：110 张卡常驻空方框像一层噪声；
   悬停 / 键盘聚焦 / 已选中时显形，保留 24px 命中面积与可访问名。 */
.vlc-card__pick {
  opacity: 0;
  transition: opacity 0.12s ease;
}
.vlc-card:hover .vlc-card__pick,
.vlc-card:focus-within .vlc-card__pick,
.vlc-card--picked .vlc-card__pick { opacity: 1; }
.vlc-card__pick:focus-within { opacity: 1; }
/* 批量态：勾选框常显（2026-12-05）——此时批量就是当前意图，不该还要逐张悬停找方框 */
.vlc-card__pick--always { opacity: 1; }

/* 「只看已派生」独立开关（2026-12-05）：与来源分段的单选段控区分开——
   它是复选条件，可与「合成 / 自建」同时生效。视觉同高、同左内衬，紧贴分段之后。 */
.vlc-derivedonly {
  display: inline-flex;
  align-items: center;
  gap: var(--wf-space-1);
  margin-left: 10px;
  padding: 0 10px;
  height: 30px;
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-md);
  font-size: var(--mk-admin-fs-aux);
  color: var(--mk-muted);
  cursor: pointer;
  user-select: none;
}
.vlc-derivedonly--on { border-color: var(--mk-blue); color: var(--mk-blue-text); }
.vlc-derivedonly__box { margin: 0; accent-color: var(--mk-blue); }
/* 创建结果条：卡墙顶部常驻，一句结果 + 一个出口 */
.vlc-created {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wf-space-3);
  margin: 0 16px 12px;
}
/* 空态的「或导入自己的卡」次入口：与主按钮上下排开，不与主操作抢视觉重量 */
.vlc-empty__alt {
  margin-top: 4px;
}
.vlc-more { margin-left: 2px; }
.vlc-stale-acts { display: inline-flex; align-items: center; gap: var(--wf-space-3); flex-wrap: wrap; }
.vlc-stale-close { color: var(--mk-muted); }
</style>
