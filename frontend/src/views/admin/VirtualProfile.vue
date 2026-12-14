<template>
  <div v-if="detailError" class="mk-page vp">
    <MkEmptyState
      title="画像加载失败"
      description="暂时无法获取该虚拟学习者的画像与故事池。"
      action-text="重试"
      @action="loadDetail(subPage?.id)"
    />
  </div>
  <!-- 首次加载（列表缓存还没给出 d）：与 LearnerDetail 同源骨架，不再白屏 -->
  <div v-else-if="!d" class="mk-page vp">
    <div class="vp-skel" aria-hidden="true">
      <MkSkeleton variant="identity" :avatar="52" />
      <MkSkeleton variant="cards" :count="2" :h="220" :cols="2" :radius="12" />
      <MkSkeleton variant="cards" :count="4" :h="96" :cols="4" :radius="10" />
    </div>
  </div>
  <div v-else-if="d" class="mk-page vp">
    <!-- 页头与用户侧详情（LearnerDetail）同一套 MkDetailHero：52px 头像、24px 页名、
         身份副文一行、状态/属性 pills、右侧页面级动作。虚拟学习者头像走 tone=learner 紫
         （与列表 MkCellAvatar tone=virtual 同语义）。返回入口只在壳层顶栏，页内不再重复。 -->
    <MkDetailHero
      :avatar="d.name.slice(0, 1)"
      :title="d.name"
      :sub="d.archetype || '虚拟学习者'"
      tone="learner"
    >
      <template #pills>
        <!-- 生命周期状态（无活动会话/运行中…）：身份信息，与名字同层 -->
        <span v-if="isLive" class="vp-life" :class="`vp-life--${lifeTone}`" :title="lifeHint">
          <span class="vp-life__dot" aria-hidden="true"></span>{{ lifeLabel }}
        </span>
        <span v-if="levelLabel" class="vp-top__level">{{ levelLabel }}</span>
        <span v-if="goalText" class="vp-top__goal" :title="'长期倾向：影响模拟行为与学习需求'">{{ goalText }}</span>
        <!-- 质量徽章已随裁判独立面移除（2026-09-27）：VL 页面不再展示裁判/保真分 -->
      </template>
      <template #actions>
        <!-- 页面级动作归页头右缘（2026-12-06 走查）：跨页与账号级动作统一收在这里，
             Tab 行右端的 ⋯ 菜单撤除（它装着与 Tab 同名的「画像与偏好 / 记忆与复习」，
             还把高频的座舱入口藏成角标）。现在头卡固定三段：
             [发起实验]（全页唯一主蓝，任何 Tab 下都能就近发车） → [进入座舱]（有活跃会话时）
             → [⋯]（学习详情 / 查看来源卡 / 编辑画像 等次级跳转）。
             2026-10-31 R4 的「有活跃会话时主位换座舱」保留语义：座舱始终在次位可点，
             但发起实验不再被挤走——宽屏下鼠标不必再回到最右上角。 -->
        <template v-if="isLive">
          <button
            type="button"
            class="mk-btn mk-btn--primary"
            :disabled="!stories.length"
            :title="stories.length
              ? '发起一次新的实验：选一个故事，建会话并进入座舱（不影响已有会话）'
              : '先生成故事才能发起实验：到「故事池」生成或导入故事'"
            @click="openLaunch()"
          >发起实验</button>
          <button
            v-if="activeSessionId"
            type="button"
            class="mk-btn"
            title="进入当前会话座舱"
            @click="goCockpit()"
          >进入座舱</button>
          <div class="mk-menu vp-hero__more">
            <button
              type="button"
              class="mk-menu__btn"
              aria-label="更多操作"
              aria-haspopup="menu"
              :aria-expanded="openMenu === 'hero'"
              @click.stop="toggleMenu('hero')"
            >⋯</button>
            <div v-if="openMenu === 'hero'" class="mk-menu__pop" :style="popStyle" @click.stop>
              <button
                v-if="d.userId"
                type="button"
                class="mk-menu__item"
                title="同一账号的学习视图"
                @click="closeMenu(); goRealLearner()"
              >学习详情</button>
              <button
                type="button"
                class="mk-menu__item"
                :title="d.sourceCard ? `来源卡：${d.sourceCard.name}` : '本档案自己就是一张身份卡'"
                @click="closeMenu(); goSourceCard()"
              >{{ d.sourceCard ? '查看来源卡' : '查看身份卡' }}</button>
              <button
                type="button"
                class="mk-menu__item"
                title="编辑名称、长期倾向、知识水平与个性特质"
                @click="closeMenu(); editOpen = true"
              >编辑画像</button>
              <!-- 会话生命周期动作（原 Tab 行 ⋯ 里的 暂停/继续/终止 等）：仍归这个账号级菜单 -->
              <template v-if="heroMenuControls.length">
                <div class="mk-menu__sep" aria-hidden="true"></div>
                <button
                  v-for="c in heroMenuControls"
                  :key="c.key"
                  type="button"
                  class="mk-menu__item"
                  :class="{ 'mk-menu__item--danger': c.tone === 'danger' }"
                  :disabled="sessionBusy"
                  :title="c.hint"
                  @click="runLifeAction(c); closeMenu()"
                >{{ c.label }}</button>
              </template>
            </div>
          </div>
        </template>
      </template>
    </MkDetailHero>

    <!-- 页级读数条撤除（2026-11-12，对齐 LearnerDetail 2026-10-11 的同一判例）：
         运行次数与「运行记录」页签角标同值，记忆点与「记忆池」卡头同源；通过率 / 覆盖场景
         已下沉到概览「最近运行」卡脚注，按上下文读，不再在 hero 与页签之间占一条常驻带。 -->

    <!-- 详情接口失败但有列表兜底：区块级降级走共享 .mk-alert--row（自带 role=alert），
         此前是页私有 .vp-fallback + 硬编码 rgba 边框（审核 2026-10-06 低 [97]） -->
    <div v-if="fallbackNotice" class="mk-alert mk-alert--row" role="alert">
      <span class="mk-alert__msg">详情加载失败，正在展示列表缓存数据</span>
      <div class="mk-alert__act">
        <button type="button" class="mk-alert__btn" @click="loadDetail(subPage?.id)">重试</button>
      </div>
    </div>


    <!-- 二级页签（原型 subtabs 下划线式，同 LearnerDetail/UserDetail）：数量即 tab 角标。
         2026-12-06：原右端 ⋯ 菜单撤除——它装着与 Tab 同名的「画像与偏好 / 记忆与复习」，
         还把高频的「进入座舱」藏成角标；跨页动作已统一收进头卡右侧 [⋯]。 -->
    <div class="vp-tabsrow">
      <MkSubTabs v-model="activeTab" :tabs="tabs" />
    </div>

    <!-- 统一操作台：按钮不再散落（头部/卡头/卡片三处），按两类固定槽位集中
         左「视图筛选」当前 tab 的过滤器 | 右「主动作」每个 tab 一个高频动作
         （2026-10-24 用户「筛选在左，操作生成在右」：筛选先定范围、动作再执行，符合阅读顺序）；
         账号级低频操作在 tabs 行右端 ⋯。整行仅在有内容时渲染，无内容的 tab 不占位 -->
    <div v-if="isLive && hasToolbar" class="vp-toolbar">
      <!-- 视图筛选：当前 tab 的过滤器（故事池生命周期 / 运行流水状态） -->
      <div v-if="activeTab === 'stories' && stories.length" class="vp-filters">
        <button
          v-for="opt in storyFilterOptions"
          :key="opt.key"
          type="button"
          class="mk-pill"
          :class="{ 'mk-pill--active': storyFilter === opt.key }"
          @click="storyFilter = opt.key"
        >
          {{ opt.label }} <span class="vp-filter-count">{{ opt.count }}</span>
        </button>
      </div>
      <div v-else-if="activeTab === 'runs'" class="vp-filters">
        <button
          v-for="opt in runFilterOptions"
          :key="opt.key"
          type="button"
          class="mk-pill"
          :class="{ 'mk-pill--active': runsFilter === opt.key }"
          @click="runsFilter = opt.key"
        >
          {{ opt.label }} <span class="vp-filter-count">{{ opt.count }}</span>
        </button>
      </div>

      <span class="vp-toolbar__spacer" aria-hidden="true"></span>

      <template v-if="activeTab === 'stories'">
          <button
            type="button"
            class="mk-status__action"
            :class="{ 'mk-status__action--primary': !stories.length }"
            :disabled="genBusy"
            title="AI 生成故事，生成后进入故事池"
            @click="openGenerate"
          >
          {{ genBusy ? `生成中 ${genProgress.done}/${genProgress.total}…` : '生成故事' }}
        </button>
      </template>
    </div>

    <div class="vp-body">
        <!-- ===== 概览 pane（原型 renderVLearnerDetail overview，index.html 2459-2472）=====
             4 张 metricCard + 「教学闭环定位」五环 + 「画像设定」kv + 「学习状态读数」lsm -->
        <template v-if="activeTab === 'overview'">
          <!-- 与 LearnerDetail 概览同构：左 2fr 放「进行到哪 / 读数」，右 1fr 放「下一步 / 最近动态」。
               原先三张卡等宽自动铺（auto-fit 280px）在 1280 下挤成三列，主次不分。 -->
          <div class="vp-overview">
            <div class="vp-overview__main">
              <section class="mk-card">
                <div class="mk-card__head">
                  <h3 class="mk-card__title">教学闭环定位</h3>
                </div>
                <div class="vp-cardbody">
                  <div class="loop" role="list" aria-label="教学闭环定位">
                    <template v-for="(s, i) in loopStages" :key="s.name">
                      <span v-if="i" class="loop__arrow" aria-hidden="true">→</span>
                      <div class="loop__step" :class="`loop__step--${s.tone}`" role="listitem" :title="s.title">
                        <span class="loop__no">阶段 {{ i + 1 }}</span>
                        <span class="loop__name">{{ s.name }}</span>
                        <span class="loop__meta">{{ s.meta }}</span>
                        <span class="loop__val">{{ s.val }}</span>
                      </div>
                    </template>
                  </div>
                </div>
              </section>

              <section class="mk-card">
                <div class="mk-card__head">
                  <h3 class="mk-card__title">学习状态读数</h3>
                  <span v-if="lsmRows.length" class="mk-card__meta" :title="loadCaliberNote.title">{{ loadCaliberNote.label }}</span>
                </div>
                <div class="vp-cardbody">
                  <div v-if="lsmRows.length" class="lsm lsm--grid">
                    <div v-for="row in lsmRows" :key="row.label" class="lsm__cell">
                      <span class="lsm__label">{{ row.label }}</span>
                      <span class="lsm__value">{{ row.value }}</span>
                      <span class="mk-badge" :class="row.refCls" :title="row.refTitle">{{ row.ref }}</span>
                      <span class="lsm__track"><i :data-tone="row.tone" :style="{ width: row.pct + '%' }"></i></span>
                    </div>
                  </div>
                  <!-- 空态统一（2026-12-05 走查 P1）：本页原先四种空态长出四张脸——
                       运行记录「图居中字贴左」、模拟日程缩成一条贴左裸字、记忆与调度居中图标带大按钮、
                       能力维度居中无图标双行灰字。根因是部分挂 LINE_EMPTY（左对齐一行式）
                       而部分走默认居中形态。这里统一走默认居中形态（不带 LINE_EMPTY），
                       图标/标题/说明/留白一套，--line 只保留给「表格/列表筛选后 0 行」的真内联场景。 -->
                  <MkEmptyState
                    v-else
                    title="暂无学习状态读数"
                    description="完成一次实验运行后，这里会出现该学习者的能力维度读数。"
                    compact
                  />
                </div>
              </section>
            </div>

            <div class="vp-overview__side">
              <!-- 未运行态只留一张引导卡（2026-12-06 走查）：此前「下一步」放一颗
                   「发起一次实验」按钮，紧挨着的「最近运行」空态又写一遍「用『发起实验』
                   开一次模拟即可」——同一句引导拆成两张卡复读，右栏一半是空的。
                   现在：无运行记录 → 下一步 + 就近「发起实验」；有运行记录 → 只显示最近运行。 -->
              <section v-if="!allRuns.length" class="mk-card vp-next">
                <div class="mk-card__head">
                  <h3 class="mk-card__title">下一步</h3>
                </div>
                <div class="vp-cardbody vp-next__body">
                  <p class="vp-next__hint">{{ nextStep.hint }}</p>
                  <!-- 按钮权重（2026-12-05 走查 P2）：页头已经常驻全页唯一主蓝「发起实验」，
                       概览里再挂一颗同亮的按钮会互相抢焦点；这里保持次级细框，但动作就近可达。 -->
                  <button type="button" class="mk-btn mk-btn--sm" @click="nextStep.action">{{ nextStep.label }}</button>
                </div>
              </section>

              <!-- 最近一次运行：概览层回答「上次跑到哪」，读数与运行页签同源同文案。
                   页级读数条撤除后，通过率 / 覆盖场景作为脚注留在这里（有上下文可读）。
                   2026-12-06：这张卡只在确有运行时出现——空态已并入上方引导卡。 -->
              <section v-else class="mk-card">
                <div class="mk-card__head">
                  <h3 class="mk-card__title">最近运行</h3>
                  <span
                    v-if="latestRun"
                    class="mk-card__meta"
                    :title="latestRun.createdAt ? `最近一次运行创建于 ${formatTime(latestRun.createdAt)}` : undefined"
                  >{{ latestRun.time }}</span>
                </div>
                <div class="vp-cardbody">
                  <div v-if="latestRun" class="vp-lastrun">
                    <div class="vp-lastrun__row">
                      <span class="vp-lastrun__story" :title="latestRun.storyTitle || '未关联故事'">{{ latestRun.storyTitle || '未关联故事' }}</span>
                      <RunStateBadge :status="runDisplayState(latestRun)" :label="vlabRunLabel(runDisplayState(latestRun))" :hint="formatRunResult(runDisplayState(latestRun))" :pulse="false" />
                    </div>
                    <span
                      v-if="runReadings(latestRun)"
                      class="vp-lastrun__meta mono"
                      :title="runReadingsTitle(latestRun)"
                    >{{ runReadings(latestRun) }}</span>
                    <span v-if="latestRun.currentTask" class="vp-lastrun__task" :title="latestRun.currentTask">{{ latestRun.currentTask }}</span>
                    <!-- #45：徽章/菜单承诺「可进入座舱查看」后，概览层也要有真实入口 -->
                    <button
                      v-if="latestRun.sessionId"
                      type="button"
                      class="mk-link vp-lastrun__cockpit"
                      title="进入这次运行的座舱"
                      @click="openSessionCockpit(String(latestRun.sessionId))"
                    >进入座舱</button>
                    <p v-if="runSummary" class="vp-lastrun__summary" :title="runSummaryTitle">{{ runSummary }}</p>
                  </div>
                </div>
              </section>
            </div>
          </div>
        </template>

        <template v-if="activeTab === 'profile'">
        <section class="mk-card vp-hero">
          <div class="mk-card__head">
            <h3 class="mk-card__title">人物背景</h3>
            <!-- 来源口径（2026-12-05 走查 P0）：这里写死「由身份卡派生」，而头卡的
                 archetype 兜底值是「自定义样本」——同一份来历在同一屏说了两种。
                 现在两处统一走 d.sourceCard：派生实例报「由身份卡派生」，
                 非派生（自定义 / 导入）报「自定义样本」。 -->
            <span class="mk-card__meta">{{ heroSourceLabel }}</span>
          </div>
          <div class="vp-hero__body">
            <div class="vp-profile-scene">
              <span>主测场景</span>
              <strong>{{ topScene || topSceneEmpty }}</strong>
            </div>
            <!-- 背景清理（2026-12-05 P0，与 CardDetailPage 同一口径）：
                 合成卡背景是机械拼接句「「<学习目标>」诉求的虚拟学习者（<类型>型）。起点与卡点：<原文>」，
                 前半句把学习目标又抄了一遍（页头、故事池都已给），读起来明显是代码拼的。
                 展示层剥掉模板前缀，只留角色背景本身。 -->
            <p class="vp-hero__story">{{ heroStoryText || '暂无人物背景' }}</p>
            <!-- 派生备注（2026-12-05 P0）：备注是「这批实例为什么建」的操作元信息，
                 不是人物背景。此前它被当成背景兜底顶到大段落，原卡背景整段消失；
                 现在单独一行轻量展示，与背景互不占位。 -->
            <p v-if="d.notes" class="vp-hero__notes" :title="d.notes">
              <span class="vp-hero__notes-k">备注</span>{{ d.notes }}
            </p>
            <div v-if="d.traits?.length" class="vp-traits">
              <span v-for="t in d.traits" :key="t" class="vp-trait">{{ t }}</span>
            </div>
            <div class="vp-goal">
              <!-- 「可选」是创建表单的语言，不是读者要的限定：画像页只看值本身（2026-10-23） -->
              <span title="影响模拟行为与学习需求">长期倾向</span>
              <strong>{{ goalText || '由故事产生当次学习需求' }}</strong>
            </div>
          </div>
        </section>

        <!-- 画像字段与能力维度并排：用户侧画像页是多列参数卡，这边原先两张通栏卡
             在 1280 下各留半屏空白（2026-11-12 对齐 LearnerDetail 的 .ld-pf-grid） -->
        <div class="vp-profile-grid">
        <section class="mk-card">
          <div class="mk-card__head">
            <h3 class="mk-card__title">画像字段</h3>
          </div>
          <div class="vp-profile">
            <div v-for="p in d.aiProfile" :key="p.label" class="vp-profile__row">
              <span>{{ p.label }}</span>
              <strong>{{ p.value }}</strong>
            </div>
          </div>
        </section>

        <!-- 能力维度评分（原型 portrait pane，index.html 2416-2421）：meterrow + meter；
             画像接口目前只给身份/偏好类字段（知识水平、性格基线、personalityTraits 枚举），
             没有可计量的数值化维度 → 渲染空态，不硬造评分（红线） -->
        <section class="mk-card">
          <div class="mk-card__head">
            <h3 class="mk-card__title">能力维度评分</h3>
          </div>
          <div class="vp-cardbody">
            <div v-if="abilityDimensions.length" class="lsm">
              <div v-for="row in abilityDimensions" :key="row.label" class="lsm__row">
                <span class="lsm__label">{{ row.label }}</span>
                <span class="lsm__track"><i :data-tone="row.tone" :style="{ width: row.pct + '%' }"></i></span>
                <span class="lsm__end"><span class="lsm__val">{{ row.value }}</span></span>
              </div>
            </div>
            <MkEmptyState
              v-else
              title="暂无能力维度评分"
              compact
            />
          </div>
        </section>
        </div>
        </template>

        <!-- 学习状态读数不再在画像页签重复一份（2026-10-24）：概览页签已渲染同一张卡
             （同 lsmRows / 同口径 meta），两处同屏只差一格滚动，属于原型照搬留下的复读。 -->

        <!-- 运行预算：画像级持久配置（LLM 重试 + 回合上限 + 默认对抗度）；新会话创建时作为初始值，座舱可中途覆盖。
             2026-10-21：从「画像」页签独立成「预算」页签——配置回答"下次跑用什么默认值"，不是这个人是谁。 -->
        <section v-if="activeTab === 'budget' && isLive" class="mk-card">
          <div class="mk-card__head">
            <h3 class="mk-card__title">运行预算</h3>
            <span class="mk-card__meta">新运行默认值</span>
          </div>
          <!-- 表单 + 保存同框（2026-12-06 走查）：原来保存按钮在整卡右下角，
               表单只占左侧 2 栏，按钮和最后一个输入之间隔了半张卡。现在两者同住
               一个 720px 宽的面板，保存贴齐表单右下角。 -->
          <div class="vp-budget-panel">
          <div class="vp-budget">
            <label class="mk-field" :class="{ 'mk-field--error': budgetErrors.maxRetriesPerStep }">
              <span class="mk-field__label">单步最大重试</span>
              <input v-model.number="budgetForm.maxRetriesPerStep" type="number" min="1" max="20" class="mk-field__input" @input="budgetDirty = true" />
              <span v-if="budgetErrors.maxRetriesPerStep" class="mk-field__err">{{ budgetErrors.maxRetriesPerStep }}</span>
              <!-- 提示只留填入这个数要知道的事：单步重试的计数单位由标签与上限表达，
                   不再解释「一个教学回合包含多次调用」这类机制（2026-10-29 冗余副文审计） -->
              <span class="mk-field__hint">每次模型调用失败后的自动重试次数</span>
            </label>
            <label class="mk-field" :class="{ 'mk-field--error': budgetErrors.maxRetriesTotal }">
              <span class="mk-field__label">{{ BUDGET_TOTAL_LABEL }}</span>
              <input v-model.number="budgetForm.maxRetriesTotal" type="number" min="1" max="1000" class="mk-field__input" @input="budgetDirty = true" />
              <span v-if="budgetErrors.maxRetriesTotal" class="mk-field__err">{{ budgetErrors.maxRetriesTotal }}</span>
              <span class="mk-field__hint">单个运行累计 AI 调用（含重试）达到上限即终止。会话实际生效值以座舱额度条为准（故事自带预算优先于画像设置）</span>
            </label>
            <label class="mk-field" :class="{ 'mk-field--error': budgetErrors.turnCapPerLesson }">
              <span class="mk-field__label">每课回合上限</span>
              <input v-model.number="budgetForm.turnCapPerLesson" type="number" min="1" max="100" class="mk-field__input" @input="budgetDirty = true" />
              <span v-if="budgetErrors.turnCapPerLesson" class="mk-field__err">{{ budgetErrors.turnCapPerLesson }}</span>
              <span class="mk-field__hint">每课自动推进的回合预算：座舱「自动推进本课 / 自动驾驶」的默认上限</span>
            </label>
            <label class="mk-field">
              <span class="mk-field__label">默认对抗度</span>
              <MkSelect
                v-model="budgetForm.frictionBudget"
                :options="FRICTION_OPTIONS"
                aria-label="默认对抗度"
                block
                @change="budgetDirty = true"
              />
            </label>
          </div>
          <div class="mk-card__foot">
            <span v-if="budgetSavedAt" class="mk-card__meta">已保存 · {{ budgetSavedAt }}</span>
            <!-- 未改动置灰（2026-10-31 三轮评审 P3）：与「保存策略」同一脏检规则，pristine 不给可点假象 -->
            <button type="button" class="mk-btn mk-btn--primary" :disabled="budgetSaving || !budgetDirty" @click="saveBudget">
              {{ budgetSaving ? '保存中…' : '保存预算' }}
            </button>
          </div>
          </div>
        </section>

        <!-- 记忆池：这个虚拟学习者"记住了什么"——4 列表（知识点/记忆强度/复习到期/来源）+ 记忆保持曲线 + 最近完成事项 -->
        <section v-if="activeTab === 'memory'" class="mk-card">
          <div class="mk-card__head">
            <!-- 2026-12-09 文案降噪：标题原为「记忆与调度 · N 个概念 / 共 M 条」——
                 两个不同量纲的数挤在同一行，且 M 条的口径由下方折行注记解释。
                 标题只留概念数（它是本卡列的对象），痕迹总数在图例/口径里说明。 -->
            <h3 class="mk-card__title">记忆与调度 · {{ memoryPoolRows.length }} 个概念</h3>
            <div class="mk-card__head-right">
              <!-- 账号级记忆与复习（2026-10-24）：本页只列本档案的记忆痕迹，跨路径明细在账号详情。
                   2026-10-31 四轮评审 R8：刷新挪到行尾——插在中间会把「账号级记忆与复习 →」
                   这组词组劈成两半 -->
              <button
                v-if="d.userId"
                type="button"
                class="mk-link"
                title="打开该账号的学习详情 · 记忆与复习：含跨路径概念与到期明细。两处统计方式不同，数字可能不一致"
                @click="goMemoryReview()"
              >账号级记忆与复习 →</button>
              <button
                type="button"
                class="mk-btn mk-btn--sm"
                :disabled="memoryLoading"
                title="重新读取记忆与调度数据"
                @click="loadMemory(true)"
              ><MkLoading v-if="memoryLoading" inline /><template v-else>刷新</template></button>
            </div>
          </div>

          <MkLoading v-if="isLive && memoryLoading && !memoryData" text="正在读取记忆…" />

          <MkEmptyState
            v-else-if="isLive && memoryLoadFailed"
            tone="error"
            title="记忆与调度加载失败"
            description="暂时无法读取该虚拟学习者的记忆数据。"
            action-text="重试"
            compact
            @action="loadMemory(true)"
          />

          <MkEmptyState
            v-else-if="isLive && memoryEmpty"
            title="还没有学到概念"
            description="完成课程后沉淀到这里"
            action-text="去故事池"
            action-tone="quiet"
            compact
            @action="activeTab = 'stories'"
          />

          <template v-else>
            <!-- 表 4 列（原型 VL_MEMORYPOOL 表，index.html 2434-2437）：知识点 / 记忆强度 meter+mono% / 复习到期 / 提取次数。
                 记忆强度＝概念当前保留率（100%）；「保留 N%」文本已按原型换为 meter；数据字段不变（concepts/retention）。
                 第 4 列表头「来源（提取次数）」与列内容一致（后端无来源字段，见 mapMemoryPool 注释）；
                 四个 th 补 scope="col"（审核 2026-10-06 低 [95]） -->
            <div v-if="memoryPoolRows.length" class="mk-table-scroll">
              <table class="mk-table vp-tbl">
                <thead>
                  <tr>
                    <th scope="col">知识点</th>
                    <th scope="col">记忆强度</th>
                    <th scope="col">复习到期</th>
                    <th scope="col">来源（提取次数）</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="row in memoryPoolRows" :key="row.name">
                    <td class="vp-td--strong" :title="row.name">{{ row.name }}</td>
                    <td>
                      <span v-if="row.strength == null" class="mk-na">—</span>
                      <div v-else class="vp-meterrow">
                        <span class="mk-minibar"><i class="mk-minibar__fill" :data-tone="row.tone" :style="{ width: row.strength + '%' }"></i></span>
                        <span class="vp-meterrow__val mono">{{ row.strength }}%</span>
                      </div>
                    </td>
                    <td>{{ row.due }}</td>
                    <td class="vp-td--sub">{{ row.source }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <MkEmptyState
              v-else
              title="还没有学到概念"
              compact
            />

            <!-- 口径披露（#76）：表内只渲染有记忆痕迹的概念（后端按保留率排序截断到 8 条）。
                 2026-12-09：卡头已不再报「共 N 条」（两个量纲挤一行），由本条承担截断披露。 -->
            <p v-if="memoryPoolRows.length && memoryCount > memoryPoolRows.length" class="vp-memory__pool-note">
              仅展示有记忆痕迹的最近 {{ memoryPoolRows.length }} 个概念（共 {{ memoryCount }} 条痕迹），账号级明细见「记忆与复习」
            </p>

            <!-- 记忆保持曲线（Q2/Q8）：到期 / 已掌握概念的保留率随天数衰减 -->
            <div v-if="memoryCurveConcepts.length" class="vp-memory__group">
              <div class="vp-memory__group-head">
                <!-- 坐标轴含义收进卡题 title（2026-11-02 文案清理）：轴刻度只有「第 N 天 / %」，
                     横轴单位与纵轴口径别处没有出口，随卡题悬停给；屏上不再单起一行图例 -->
                <h4 class="vp-memory__group-title" title="横轴为距上次复习天数 · 纵轴为预计还记得的比例">记忆保持曲线</h4>
              </div>
              <div class="vp-memory__curve-legend">
                <span
                  v-for="(item, i) in memoryChartLegend"
                  :key="`mc-${i}-${item.name}`"
                  class="vp-memory__curve-legend-item"
                >
                  <i class="vp-memory__curve-dot" :style="{ background: item.color }" aria-hidden="true"></i>
                  <span class="vp-memory__curve-name" :title="item.name">{{ item.name }}</span>
                  <span class="vp-memory__curve-now" :class="{ 'is-due': item.due }">
                    现在 {{ item.currentPercent }}%<template v-if="item.elapsedDays > 0"> · 已过 {{ item.elapsedDays }} 天</template>
                  </span>
                </span>
              </div>
              <MkChart :option="memoryChartOption" height="240px" />
            </div>

            <!-- 易混淆 / 卡点：已并入上方 4 列表的「记忆强度」列（低强度即卡点），不再单列标签组 -->

            <!-- 最近完成事项（成果物） -->
            <div v-if="memoryCompleted.length" class="vp-memory__group">
              <div class="vp-memory__group-head">
                <h4 class="vp-memory__group-title">最近完成的事</h4>
              </div>
              <div class="vp-memory__completed">
                <div v-for="(c, ci) in memoryCompleted" :key="c.taskId || `mc-${ci}`" class="vp-memory__completed-item">
                  <span class="vp-memory__completed-dot" aria-hidden="true">✓</span>
                  <div class="vp-memory__completed-body">
                    <strong>{{ c.title }}</strong>
                    <span v-if="c.deliverable" class="vp-memory__deliverable">成果：{{ c.deliverable }}</span>
                    <span v-if="c.memoryDelta" class="vp-memory__delta" :title="`自评校准：${c.selfCalibration || '—'}`">
                      记忆：{{ c.memoryDelta }}
                    </span>
                    <span v-if="c.completedAt" class="mk-card__meta">{{ formatMemoryTime(c.completedAt) }}</span>
                  </div>
                </div>
              </div>
            </div>
          </template>
        </section>

        <section v-if="activeTab === 'stories'" class="mk-card">
          <div class="mk-card__head">
            <!-- 计数取池总数（tab 角标同源）；筛选命中数在筛选行与本卡 meta 里另给，
                 避免筛 0 时标题读成「池子里 0 条」而与页签角标打架（2026-12-01 走查）。 -->
            <h3 class="mk-card__title">故事池 · {{ stories.length }}
              <span v-if="storyFilter" class="mk-card__meta">命中 {{ displayStories.length }}</span>
            </h3>
          </div>
          <!-- 2026-12-09 文案降噪：原有一句「故事决定这一轮模拟的学习需求。行内「运行此故事」会预选该故事，
               发起后可在「运行记录」看阶段与结果。」——它把行内按钮的行为与页签去向整段说明了一遍，
               属卡内常驻 E 类。行内按钮文案本身已自明，整句撤除。 -->
          <!-- 批量条（2026-12-01 走查）：全选与复选框同侧，不再甩到卡头最右端跨屏对齐。
               2026-12-05：只有 1 条故事时「全选」没有任何选择意义（勾了也只能得到它本身），
               悬空摆一个全选框反而让人以为还有别的故事没显示。单条时不出批量条。 -->
          <div v-if="isLive && displayStories.length > 1" class="vp-stories__bulk">
            <label class="vp-story-select-all" :title="allStoriesSelected ? '取消全选' : '全选所有故事'">
              <input type="checkbox" :checked="allStoriesSelected" @change="toggleAllStories" aria-label="全选故事" />
              <span>{{ selectedStoryKeys.size ? `已选 ${selectedStoryKeys.size}` : '全选' }}</span>
            </label>
            <template v-if="selectedStoryKeys.size">
              <button type="button" class="mk-btn mk-btn--sm mk-btn--primary" :disabled="running" title="为每个勾选的故事启动一次新的实验运行" @click="batchRunStories">批量发起实验</button>
              <button type="button" class="mk-btn mk-btn--sm" :disabled="storyBusy" title="对勾选故事的最新运行开启自动驾驶（不新建运行，已运行的自动跳过）" @click="batchAutopilotStories('start')">开启自动驾驶</button>
              <button type="button" class="mk-btn mk-btn--sm" :disabled="storyBusy" title="停止勾选故事最新运行的自动驾驶（学习进度保留）" @click="batchAutopilotStories('stop')">停止自动驾驶</button>
              <button type="button" class="mk-btn mk-btn--sm mk-btn--danger" :disabled="storyBusy" title="删除勾选的故事（不可恢复）" @click="batchRemoveStories">批量删除</button>
            </template>
          </div>
          <!-- 故事池三态：加载失败（接口挂了，不是没故事）/ 底层无故事 / 筛选无匹配 -->
          <MkEmptyState
            v-if="isLive && storiesLoadFailed"
            tone="error"
            title="故事池加载失败"
            description="暂时无法读取该虚拟学习者的故事列表，可重试；这不是「没有故事」。"
            action-text="重试"
            compact
            @action="retryStories"
          />
          <MkEmptyState
            v-else-if="isLive && !stories.length"
            title="故事池为空"
            description="还没有为这个虚拟学习者生成故事。"
            compact
          />
          <!-- 卡内列表筛选后 0 行 / 空列表：一行式内联空态（MkEmptyState + --line 修饰），
               不再用页私有 .vp-none（审核 2026-10-06 低 [97]） -->
          <!-- 筛选后 0 行：一行式内联提示（2026-12-01 走查：此前用块级空态承载文案+链接，
               图标被拉去居中、文案贴左边，读作两个残块） -->
          <p
            v-else-if="isLive && !displayStories.length && storyFilter"
            class="mk-empty--line vp-filter-empty"
          >
            当前筛选无匹配
            <button type="button" class="mk-link" @click="storyFilter = ''">查看全部故事</button>
          </p>
          <MkEmptyState v-else-if="!isLive && !displayStories.length" :class="LINE_EMPTY" title="还没有故事。" />
          <div v-if="displayStories.length" class="vp-stories">
            <div
              v-for="(s, i) in displayStories"
              :key="s.id || i"
              class="vp-story"
              :class="{ 'is-selected': selectedStoryId === (s.id || String(i)) }"
            >
              <!-- 列表行（#72）：整行点击已退役（内嵌 checkbox 与按钮，整行 role=button 会把
                   可聚焦后代包进可点区域造成误触，判例见 VirtualLearners 名称格）；入口收敛到
                   标题格 role=button + Enter/Space，checkbox 与操作区不再落在 role=button 之内 -->
              <div class="vp-story__row">
                <label class="vp-story__checkbox" :class="{ 'is-checked': selectedStoryKeys.has(storyKey(s, i)) }" :title="selectedStoryKeys.has(storyKey(s, i)) ? '取消勾选' : '勾选（可批量发起实验 / 删除）'" @click.stop>
                  <input
                    type="checkbox"
                    :checked="selectedStoryKeys.has(storyKey(s, i))"
                    :aria-label="`勾选 ${s.title}`"
                    @change="toggleStorySelect(s, i)"
                  />
                </label>
                <div class="vp-story__main">
                  <div class="vp-story__meta">
                    <strong
                      class="vp-story__title"
                      role="button"
                      tabindex="0"
                      :aria-pressed="selectedStoryId === (s.id || String(i))"
                      :title="s.latestRun?.sessionId ? '进入该故事最新运行座舱' : '选中该故事。还没有运行，可用「运行此故事」开一次实验'"
                      @click="selectStory(s, i)"
                      @keydown.enter.prevent="selectStory(s, i)"
                      @keydown.space.prevent="selectStory(s, i)"
                    >{{ s.title }}</strong>
                    <!-- 故事模板生命周期只在「还没有运行」时出：一旦有 latestRun（哪怕旧数据
                         没带 sessionId），下方 RunStateBadge 就是这一行唯一的状态，
                         避免同一行出现两个一模一样的绿色「✓ 已完成」（走查 2026-11-12 / 2026-12-05）。 -->
                    <span v-if="!s.latestRun && storyStatusMeta(s).text" class="mk-badge" :class="storyStatusMeta(s).cls">
                      {{ storyStatusMeta(s).text }}
                    </span>
                    <span v-if="storyBudgetBadge(s)" class="vp-story__budget-badge" :title="'故事级预算：' + storyBudgetBadge(s) + '。留空字段按角色级取值'">预算自定义</span>
                  </div>
                  <p class="vp-story__outline" :title="s.outline || undefined">
                    {{ s.outline || '还没有概述。' }}
                    <button
                      v-if="isLive && !s.outline"
                      type="button"
                      class="mk-link"
                      @click.stop="openEditStory(i, poolIndex(s, i))"
                    >补充</button>
                  </p>
                  <div class="vp-story__stats">
                    <span v-if="(s.runCount || 0) > 0" class="vp-story__stats-item" title="共运行次数">运行 {{ s.runCount }} 次</span>
                    <span v-if="stageCountsText(s)" class="vp-story__stats-item" title="运行进度：目标对话 / 路径规划 / 教学回合 的累计运行数（0 段省略）">{{ stageCountsText(s) }}</span>
                    <!-- 双轴状态：生命周期徽章（轴 A）+ 阶段条（轴 B）；与一级页同源组件。
                         判据用 latestRun 而不是 sessionId：旧数据里终态运行可能没写会话指针，
                         只看 sessionId 会把它读成「未运行」。 -->
                    <template v-if="s.latestRun">
                      <RunStateBadge :status="storyRunState(s)" :label="vlabRunLabel(storyRunState(s))" :hint="`${formatRunResult(s.latestRun?.status || '')} · ${runTimeTitle(s.latestRun)}`" :pulse="false" />
                      <RunStageBar
                        :stage="s.latestRun?.currentStage || null"
                        :status="storyRunState(s)"
                        :task-progress="null"
                        :show-task-text="false"
                      />
                    </template>
                    <span v-else class="vp-story__latest">未运行</span>
                  </div>
                </div>
                <div class="vp-story__ops">
                  <!-- 2026-12-05 入口收口：故事行不再亮实心蓝主按钮——
                       行内只留「运行此故事」（细线次按钮，预填该故事开抽屉）与
                       「进入座舱」（已有会话时查看进度）。主操作全页唯一，在页头。 -->
                  <button
                    v-if="['running', 'paused'].includes(storyRunState(s)) && s.latestRun?.sessionId"
                    type="button"
                    class="mk-btn mk-btn--sm"
                    :title="storyRunState(s) === 'paused' ? '该故事最新运行已暂停：进入座舱查看进度或继续' : '该故事最新运行仍在进行：进入其座舱查看实时进度'"
                    @click="openSessionCockpit(String(s.latestRun.sessionId))"
                  >进入座舱</button>
                  <button v-else type="button" class="mk-btn mk-btn--sm" :disabled="running" :title="'用这个故事发起一次新实验：抽屉里已预选该故事'" @click="runStory(s, i)">
                    {{ running ? '进行中…' : '运行此故事' }}
                  </button>
                  <!-- 低频操作收进 ⋯ 菜单：卡片只留上面这一颗主操作 -->
                  <div class="mk-menu">
                    <button
                      type="button"
                      class="mk-menu__btn"
                      aria-label="更多故事操作"
                      aria-haspopup="menu"
                      :aria-expanded="openMenu === `story-${storyKey(s, i)}`"
                      @click.stop="toggleMenu(`story-${storyKey(s, i)}`)"
                    >⋯</button>
                    <div v-if="openMenu === `story-${storyKey(s, i)}`" class="mk-menu__pop" :style="popStyle" @click.stop>
                      <button type="button" class="mk-menu__item" :disabled="storyBusy" title="编辑故事：标题、概述、故事级预算（留空按角色级取值）" @click="openEditStory(i, poolIndex(s, i)); closeMenu()">编辑</button>
                      <!-- 场景诊断（#73）：scenario-designer 的隐藏字段此前直接铺在行内（含原始 JSON），
                           每行都多一块噪声；收进弹窗，列表只留标题/概述/运行态 -->
                      <button v-if="hasStoryDiagnostics(s)" type="button" class="mk-menu__item" title="查看场景设计诊断：易误诊、隐藏细节、行为钩子、目标种子与披露计划" @click="openStoryDiag(s); closeMenu()">场景诊断</button>
                      <!-- 深链到真实教学对象（#73）：projection 由后端逐故事产出（真实 Goal/Path/Learn 绑定），
                           此前映射了却不渲染，页面没有「从故事跳到真实教学对象」的入口 -->
                      <button v-if="s.projection?.formal?.goal" type="button" class="mk-menu__item" title="打开该故事最新运行绑定的真实目标对话（以该虚拟学习者身份浏览）" @click="openProjection(s.projection?.formal?.goal)">看真实目标对话</button>
                      <button v-if="s.projection?.formal?.path" type="button" class="mk-menu__item" title="打开该故事最新运行绑定的真实学习路径" @click="openProjection(s.projection?.formal?.path)">看学习路径</button>
                      <button v-if="s.projection?.formal?.learning" type="button" class="mk-menu__item" title="打开该故事最新运行绑定的真实学习任务" @click="openProjection(s.projection?.formal?.learning)">看学习任务</button>
                      <button type="button" class="mk-menu__item mk-menu__item--danger" :disabled="storyBusy" title="删除该故事（不可恢复）" @click="removeStory(poolIndex(s, i), s.title); closeMenu()">删除</button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        <section v-if="activeTab === 'timeline'" class="mk-card">
          <div class="mk-card__head">
            <h3 class="mk-card__title">模拟日程</h3>
            <!-- 计数只在有会话时出：0 个会话时下面已有空态说明，徽章再报一次 0 是重复 -->
            <span v-if="timelineSessionOptions.length" class="mk-badge mk-badge--muted">{{ timelineSessionOptions.length }} 次运行</span>
            <!-- 2026-10-21：选运行从「整行 label + 全宽下拉」收进卡头右组（用户走查「标的地方重新做一下」）。
                 只有一次运行时不出下拉，直接把那次的标签写成 meta（下拉里只有一个选项没有意义）。 -->
            <div v-if="timelineSessionOptions.length" class="mk-card__head-right">
              <span v-if="timelineSessionOptions.length > 1" class="vp-timeline__select">
                <MkSelect
                  v-model="timelineSessionId"
                  :options="timelineSelectOptions"
                  aria-label="选择要看的运行"
                  title="切换运行：日程按会话分别记录，换一条就是另一份日程"
                  size="sm"
                  block
                />
              </span>
              <span v-else class="mk-card__meta" :title="timelineSessionOptions[0].label">{{ timelineSessionOptions[0].shortLabel }}</span>
            </div>
          </div>
          <template v-if="!timelineSessionOptions.length">
            <!-- 空态统一 + 补动作入口（2026-12-05 走查 P1）：原先这里只有一句贴左裸字
               「还没有运行记录」，缩成一条极扁横条。
               模拟日程的前提就是「有一次运行」，所以空态直接给出本页标准动作「发起实验」，
               整块 Tab 不再沦为没有出路的空白占位条。 -->
            <MkEmptyState
              title="还没有运行记录"
              description="模拟日程会按天展开一次运行的实验时钟与行为节律。先发起实验，跑起来后再回来看日程。"
            >
              <button
                type="button"
                class="mk-btn mk-btn--sm"
                @click="openLaunch()"
              >发起实验</button>
            </MkEmptyState>
          </template>
          <template v-else>
            <!-- 2026-11-29 正文降噪：日程读数与调用消耗的说明改由各控件 title 承担，
                 时间线前不再常驻一段读法。 -->
            <!-- 2026-11-09：取消 readonly——这里原来是全站唯一的使用点却传了只读，
                 使后端已有的推进/推进并上课/自动推进/重置全部没有 UI 入口（跨日链路不可达）。
                 @changed 用于推进后立刻重载详情，让画像/指标反映新的模拟日。 -->
            <DayTimeline
              v-if="timelineSessionId"
              :session-id="timelineSessionId"
              :from="0"
              :to="29"
              @changed="onTimelineChanged"
            />
          </template>
        </section>

        <section v-if="activeTab === 'runs'" class="mk-card">
          <div class="mk-card__head">
            <h3 class="mk-card__title">运行记录 · {{ allRuns.length }}</h3>
            <!-- 截断披露（#96）：详情接口最多 200 条，本页只渲染最近 RUNS_TAB_WINDOW 条 -->
            <span
              v-if="runsTruncated"
              class="mk-card__meta"
              :title="`运行记录较多，仅显示最近 ${RUNS_TAB_WINDOW} 次`"
            >显示最近 {{ RUNS_TAB_WINDOW }} 次</span>
          </div>
          <!-- 空态统一（2026-12-05 走查 P1）：此前这里是「图居中、文字贴左」的错位布局——
               MkEmptyState 默认把图标居中，但挂了 LINE_EMPTY 后文字块被改成 text-align:left。
               两个方向相反的规则叠在同一个节点上，就成了半张脸。现在空态一律走默认居中形态。 -->
          <MkEmptyState v-if="!allRuns.length" title="还没有运行记录" description="用「发起实验」开一次模拟，运行过程与结果会出现在这里。" />
          <MkEmptyState v-else-if="!runRows.length" title="当前筛选无运行" description="换一个筛选条件，或查看全部运行记录。">
            <button type="button" class="mk-link" @click="runsFilter = ''">查看全部</button>
          </MkEmptyState>
          <div v-else class="vp-run-flow">
            <div v-for="g in runDayGroups" :key="g.key" class="vp-run-day">
              <div class="vp-run-day__label" :title="g.tip">{{ g.title }}</div>
              <div v-for="(r, i) in g.runs" :key="r.sessionId || `${r.stage}-${r.time}-${i}`" class="vp-run-row">
                <span class="vp-run-row__time mono" :title="r.createdAt ? formatTime(r.createdAt) : undefined">{{ runHm(r.createdAt) }}</span>
                <div class="vp-run-row__main">
                  <span class="vp-run-row__story" :title="r.storyTitle || '未关联故事'">{{ r.storyTitle || '未关联故事' }}</span>
                  <span
                    v-if="runReadings(r)"
                    class="vp-run-row__meta mono"
                    :title="runReadingsTitle(r)"
                  >{{ runReadings(r) }}</span>
                </div>
                <RunStateBadge :status="runDisplayState(r)" :hint="`${formatRunResult(runDisplayState(r))}${r.pathId ? ' · 关联学习路径' : ''}`" :pulse="false" />
                <RunStageBar
                  :stage="r.stage"
                  :status="runDisplayState(r)"
                  :task-progress="null"
                  :show-task-text="false"
                />
                <div v-if="isLive && r.sessionId" class="vp-run-row__ops">
                  <button type="button" class="mk-link" title="进入该次运行的座舱" @click="openSessionCockpit(r.sessionId)">进入座舱</button>
                  <button v-if="isAuditableRun(r)" type="button" class="mk-link" title="打开评审报告" @click="openSessionAudit(r.sessionId)">评审报告</button>
                  <!-- 危险动作收进 ⋯：删除与「进入座舱」只隔 12px 时误点成本太高；
                       运行中禁用（终态才可删），不再把红字常驻在行尾。 -->
                  <details class="vp-run-more" @click.stop>
                    <summary class="vp-run-more__btn" aria-label="更多运行操作" title="更多操作">⋯</summary>
                    <div class="vp-run-more__pop">
                      <button
                        type="button"
                        class="mk-link mk-link--danger"
                        :disabled="sessionBusy || runInFlight(r)"
                        :title="runInFlight(r) ? '运行中的会话不可删除，请先暂停或终止' : '删除该次运行（仅终态可删，不可恢复）'"
                        @click="removeSession(r.sessionId)"
                      >删除</button>
                    </div>
                  </details>
                </div>
              </div>
            </div>
          </div>
        </section>
    </div>

    <!-- 编辑画像 -->
    <Teleport to="body">
    <div v-if="editOpen" ref="maskRef" class="mk-modal">
      <div ref="panelRef" class="mk-modal__panel" role="dialog" aria-label="编辑画像">
        <div class="mk-modal__head">
          <h3 class="mk-modal__title">编辑画像</h3>
          <button type="button" class="mk-modal__close" aria-label="关闭" @click="editOpen = false">✕</button>
        </div>
        <div class="mk-modal__body">
          <label class="mk-field" :class="{ 'mk-field--error': editErrors.name }">
            <span class="mk-field__label">名称</span>
            <input v-model="editForm.name" class="mk-field__input" />
            <span v-if="editErrors.name" class="mk-field__err">{{ editErrors.name }}</span>
          </label>
          <label class="mk-field">
            <span class="mk-field__label">长期倾向（可选，非故事目标）</span>
            <input v-model="editForm.goal" class="mk-field__input" placeholder="留空则沿用故事的学习需求" />
          </label>
          <label class="mk-field">
            <span class="mk-field__label">知识水平</span>
            <MkSelect
              v-model="editForm.level"
              :options="LEVEL_OPTIONS"
              aria-label="知识水平"
              block
            />
          </label>
          <label class="mk-field">
            <span class="mk-field__label">故事 / 备注</span>
            <textarea v-model="editForm.notes" class="mk-field__textarea" rows="4"></textarea>
          </label>
        </div>
        <div class="mk-modal__foot">
          <button type="button" class="mk-btn" @click="editOpen = false">取消</button>
          <button type="button" class="mk-btn mk-btn--primary" :disabled="saving" @click="saveProfile">
            {{ saving ? '保存中…' : '保存' }}
          </button>
        </div>
      </div>
    </div>
    </Teleport>

    <!-- 编辑故事（P2-2 前端化：PUT /:id/stories/:storyIndex） -->
    <Teleport to="body">
    <div v-if="editStoryOpen" ref="storyMaskRef" class="mk-modal">
      <div ref="storyPanelRef" class="mk-modal__panel mk-modal__panel--wide" role="dialog" aria-label="编辑故事">
        <div class="mk-modal__head">
          <h3 class="mk-modal__title">编辑故事 · {{ editStoryForm.title || `故事 ${(editStoryIndex ?? 0) + 1}` }}</h3>
          <button type="button" class="mk-modal__close" aria-label="关闭" @click="editStoryOpen = false">✕</button>
        </div>
        <div class="mk-modal__body">
          <label class="mk-field">
            <span class="mk-field__label">标题</span>
            <input v-model="editStoryForm.title" class="mk-field__input" placeholder="故事标题（启动实验时展示）" />
          </label>
          <label class="mk-field">
            <span class="mk-field__label">场景</span>
            <textarea v-model="editStoryForm.storyOutline" class="mk-field__textarea" rows="3" placeholder="故事发生场景：时间、处境、触发的事件"></textarea>
          </label>
          <label class="mk-field">
            <span class="mk-field__label">触发事件</span>
            <input v-model="editStoryForm.storyTriggerEvent" class="mk-field__input" placeholder="运行开始时描述给学习者的可见开场事件" />
          </label>
          <label class="mk-field">
            <span class="mk-field__label">可见开场</span>
            <textarea v-model="editStoryForm.visibleOpening" class="mk-field__textarea" rows="3" placeholder="学习者可见的开场白"></textarea>
          </label>
          <label class="mk-field">
            <span class="mk-field__label">对抗点（每行一条）</span>
            <textarea v-model="editStoryForm.pressurePoints" class="mk-field__textarea" rows="3" placeholder="压力点列表：每条一行"></textarea>
          </label>
          <div class="vp-pk">
            <span class="mk-field__label">问题知识</span>
            <label class="mk-field">
              <span class="mk-field__label">领域熟悉度</span>
              <MkSelect
                v-model="editStoryForm.problemKnowledge.domainFamiliarity"
                :options="DOMAIN_FAMILIARITY_OPTIONS"
                aria-label="领域熟悉度"
                block
              />
            </label>
            <label class="mk-field">
              <span class="mk-field__label">已知概念（逗号分隔）</span>
              <input v-model="editStoryForm.problemKnowledge.knownConcepts" class="mk-field__input" />
            </label>
            <label class="mk-field">
              <span class="mk-field__label">易混淆概念（逗号分隔）</span>
              <input v-model="editStoryForm.problemKnowledge.struggleConcepts" class="mk-field__input" />
            </label>
            <label class="mk-field">
              <span class="mk-field__label">隐藏盲区（逗号分隔，学习者不自知）</span>
              <input v-model="editStoryForm.problemKnowledge.hiddenGaps" class="mk-field__input" />
            </label>
            <label class="mk-field">
              <span class="mk-field__label">自我评估</span>
              <input v-model="editStoryForm.problemKnowledge.selfAssessment" class="mk-field__input" />
            </label>
          </div>
          <!-- 故事级预算覆盖（可选）：缺省按角色级预算取值 -->
          <div class="vp-pk">
            <span class="mk-field__label">故事级预算</span>
            <label class="mk-field" :class="{ 'mk-field--error': storyBudgetErrors.maxRetriesPerStep }">
              <span class="mk-field__label">单步最大重试</span>
              <input v-model="editStoryForm.budget.maxRetriesPerStep" type="number" min="1" max="20" class="mk-field__input" placeholder="留空按角色级取值（默认 8）" />
              <span v-if="storyBudgetErrors.maxRetriesPerStep" class="mk-field__err">{{ storyBudgetErrors.maxRetriesPerStep }}</span>
            </label>
            <label class="mk-field" :class="{ 'mk-field--error': storyBudgetErrors.maxRetriesTotal }">
              <span class="mk-field__label">{{ BUDGET_TOTAL_LABEL }}</span>
              <input v-model="editStoryForm.budget.maxRetriesTotal" type="number" min="1" max="1000" class="mk-field__input" placeholder="留空按角色级取值（默认 600）" />
              <span v-if="storyBudgetErrors.maxRetriesTotal" class="mk-field__err">{{ storyBudgetErrors.maxRetriesTotal }}</span>
              <span class="mk-field__hint">单个会话累计 AI 调用（含重试）达到上限即终止，防本故事无限跑</span>
            </label>
          </div>
        </div>
        <div class="mk-modal__foot">
          <button type="button" class="mk-btn" @click="editStoryOpen = false">取消</button>
          <button type="button" class="mk-btn mk-btn--primary" :disabled="storySaving" @click="saveStory">
            {{ storySaving ? '保存中…' : '保存故事' }}
          </button>
        </div>
      </div>
    </div>
    </Teleport>

    <!-- 生成故事（2026-10-24 用户「生成故事做的太简单」）：样本 / 方向 / 数量收进一个面板。
         此前只有工具栏一颗按钮 + 两个样本 pill，方向与数量都不可选，生成结果差异只能靠重试。 -->
    <Teleport to="body">
    <div v-if="genOpen" ref="genMaskRef" class="mk-modal">
      <div ref="genPanelRef" class="mk-modal__panel" role="dialog" aria-label="生成故事">
        <div class="mk-modal__head">
          <h3 class="mk-modal__title">生成故事</h3>
          <button type="button" class="mk-modal__close" aria-label="关闭" :disabled="genBusy" @click="genOpen = false">✕</button>
        </div>
        <div class="mk-modal__body">
          <!-- 只留「生成依据」这一条会改变判断的事实；「生成后进入故事池、可立即运行」
               是生成完成后一眼可见的结果，不再预言（2026-10-29 冗余副文审计） -->
          <p class="vp-gen__intro">基于「{{ d?.name }}」的画像、最近运行与学习记忆生成。</p>

          <div class="vp-gen__group" role="radiogroup" aria-label="故事样本">
            <span class="mk-field__label">故事样本</span>
            <div class="vp-gen__cards">
              <button
                type="button"
                role="radio"
                :aria-checked="genForm.sampleType === 'general'"
                class="vp-gen__card"
                :class="{ 'is-active': genForm.sampleType === 'general' }"
                @click="genForm.sampleType = 'general'"
              >
                <strong>通用</strong>
                <span>按画像自由生成，工作、生活、学习情境都可能出现</span>
              </button>
              <button
                type="button"
                role="radio"
                :aria-checked="genForm.sampleType === 'student'"
                class="vp-gen__card"
                :class="{ 'is-active': genForm.sampleType === 'student' }"
                @click="genForm.sampleType = 'student'"
              >
                <strong>传统学生</strong>
                <span>考试节点、课纲内容、作业情境、家长与同伴压力</span>
              </button>
            </div>
          </div>

          <label class="mk-field">
            <!-- 非必填不补「（可选）」：占位符已举出方向示例，留空规则写在下方提示 -->
            <span class="mk-field__label">生成方向</span>
            <input
              v-model="genForm.direction"
              class="mk-field__input"
              maxlength="120"
              placeholder="例如：化学实验误差分析、期末前一周的复习取舍"
            />
            <span class="mk-field__hint">留空则由画像与学习记忆自由发挥。{{ genForm.direction.length }}/120</span>
          </label>

          <div class="vp-gen__group" role="radiogroup" aria-label="生成数量">
            <span class="mk-field__label">生成数量</span>
            <div class="mk-seg">
              <button
                v-for="n in GEN_COUNTS"
                :key="n"
                type="button"
                role="radio"
                :aria-checked="genForm.count === n"
                class="mk-seg__item"
                :class="{ 'mk-seg__item--active': genForm.count === n }"
                @click="genForm.count = n"
              >{{ n }} 个</button>
            </div>
            <span class="mk-field__hint">多个故事依次生成，耗时随数量增加，每个故事单独计一次 AI 调用。</span>
          </div>
        </div>
        <div class="mk-modal__foot">
          <button type="button" class="mk-btn" :disabled="genBusy" @click="genOpen = false">取消</button>
          <button type="button" class="mk-btn mk-btn--primary" :disabled="genBusy" @click="submitGenerate">
            {{ genBusy ? `生成中 ${genProgress.done}/${genProgress.total}…` : '开始生成' }}
          </button>
        </div>
      </div>
    </div>
    </Teleport>

    <!-- 场景诊断（#73）：从故事行内折叠区迁出。列表每行都挂一块「高级诊断 + 原始 JSON」，
         一条故事占三四行高，读起来像调试面板；诊断属于低频深看，收进弹窗。 -->
    <Teleport to="body">
    <div v-if="diagStoryOpen" ref="diagMaskRef" class="mk-modal">
      <div ref="diagPanelRef" class="mk-modal__panel mk-modal__panel--wide" role="dialog" aria-label="场景诊断">
        <div class="mk-modal__head">
          <h3 class="mk-modal__title">场景诊断 · {{ diagStory?.title || '故事' }}</h3>
          <button type="button" class="mk-modal__close" aria-label="关闭" @click="diagStoryOpen = false">✕</button>
        </div>
        <div class="mk-modal__body">
          <div v-if="diagStory" class="vp-diag">
            <p v-if="diagStory.misdiagnosis"><b>易误诊</b>{{ diagStory.misdiagnosis }}</p>
            <p v-if="diagStory.hiddenDetails?.length"><b>隐藏细节</b>{{ diagStory.hiddenDetails.join(' · ') }}</p>
            <p v-if="diagStory.behaviorHooks?.length"><b>行为钩子</b>{{ diagStory.behaviorHooks.join(' · ') }}</p>
            <details v-if="hasDiagRaw(diagStory)" class="vp-diag__raw">
              <summary>目标种子与披露计划（原始结构）</summary>
              <pre v-if="diagStory.goalSeed && Object.keys(diagStory.goalSeed).length">{{ JSON.stringify(diagStory.goalSeed, null, 2) }}</pre>
              <pre v-if="diagStory.disclosurePlan && Object.keys(diagStory.disclosurePlan).length">{{ JSON.stringify(diagStory.disclosurePlan, null, 2) }}</pre>
            </details>
          </div>
        </div>
        <div class="mk-modal__foot">
          <button type="button" class="mk-btn" @click="diagStoryOpen = false">关闭</button>
        </div>
      </div>
    </div>
    </Teleport>

    <!-- 页面级「运行」：复用列表的启动弹窗（选故事 → 建会话并立刻开跑），
         解决「从学习详情反跳进画像后找不到下一步」；启动后回刷本页读数 -->
    <VirtualLearnerLaunch ref="launchRef" @started="onLaunched" />
  </div>

  <div v-else class="mk-page">
    <MkLoading text="正在拉取真实画像…" />
  </div>
</template>

<script lang="ts">
/**
 * 记忆保持曲线（Q2 记忆看板）纯函数：ECharts option 构造器。
 * 放在普通 <script> 块以便单测直接 import（与 AdminConsole.vue 的注册表同法）；
 * 逻辑全部无副作用，空数据返回可渲染的空 option（不抛错）。
 */
import type { EChartsCoreOption } from 'echarts/core'

/** 看板曲线配色：已上移共享模块 components/mk/chartPalette.ts（admin 图表唯一配色来源）；
 *  此处 re-export 维持单测的导入路径（virtual-profile.memory-curve.test.ts）不变。 */
export { MEMORY_CURVE_COLORS, memoryCurveColor } from '@/components/mk/chartPalette';
import { memoryCurveColor as _memoryCurveColor, MK_CHART_PALETTES } from '@/components/mk/chartPalette';

export interface MemoryCurveConcept {
  name: string
  label?: string | null
  bucket?: 'due' | 'mastered' | 'other'
  curve: {
    days: number[]
    retention: number[]
    elapsedDays: number
    currentRetention: number
  }
}

function memoryDayLabel(day: number): string {
  return day === 0 ? '刚复习' : `第${day}天`
}

/** 遗忘曲线 x 轴为采样日 [0,1,3,7,14,30]；y 轴统一 0-1（百分比展示） */
export function buildMemoryRetentionChartOption(
  concepts: MemoryCurveConcept[],
  options: { isDark?: boolean } = {}
): EChartsCoreOption {
  const days = Array.isArray(concepts[0]?.curve?.days) ? concepts[0].curve.days : []
  const labels = days.map(memoryDayLabel)
  // 轴色收敛进 chartPalette 单一来源（批26；此前与本文件内 isDark 三元自持一份同值色板）
  const _palette = MK_CHART_PALETTES[options.isDark ? 'dark' : 'light']
  const axisLine = _palette.axisLine
  const splitLine = _palette.splitLine
  const axisLabelColor = _palette.neutral
  const series = concepts.map((concept, index) => {
    const color = _memoryCurveColor(index)
    return {
      name: concept.label || concept.name || `概念${index + 1}`,
      type: 'line' as const,
      data: Array.isArray(concept.curve?.retention) ? concept.curve.retention : [],
      smooth: true,
      symbol: 'circle',
      symbolSize: 4,
      connectNulls: true,
      lineStyle: { width: 2, color },
      itemStyle: { color }
    }
  })
  return {
    animationDuration: 400,
    grid: { left: 42, right: 16, top: 16, bottom: 26 },
    tooltip: {
      trigger: 'axis',
      confine: true,
      valueFormatter: (value: unknown) => (value == null ? '—' : `${Math.round(Number(value) * 100)}%`)
    },
    legend: { show: false },
    xAxis: {
      type: 'category',
      data: labels,
      boundaryGap: false,
      axisLine: { lineStyle: { color: axisLine } },
      axisTick: { show: false },
      axisLabel: { fontSize: 11 }
    },
    yAxis: {
      type: 'value',
      min: 0,
      max: 1,
      splitLine: { lineStyle: { color: splitLine } },
      axisLabel: {
        color: axisLabelColor,
        fontSize: 11,
        formatter: (value: number) => `${Math.round(value * 100)}%`
      }
    },
    series
  }
}
</script>

<script setup lang="ts">
import { computed, ref, watch, onMounted, onBeforeUnmount } from 'vue'
import { useRouter } from 'vue-router'
import { statusText } from './statusText'
import { subPage, openSubPage, setSubPageLabel, isLive } from './store'
import { liveGetVirtualDetail, liveVirtuals, liveRefreshSeq, timeAgo, errMsg } from './live'
import { formatTime } from './cockpitFormat'
import { personaDisplayName, knowledgeLevelText, stripTemplateBackground } from './cardDisplay'
import { adminVirtualLearnersApi, adminLearnerModelsApi } from '@/api/adminApi'
import { clearProjectionToken, setProjectionToken } from '@/utils/projection'
import { localStorageSafe } from '@/utils/storage'
import { LEARNER_METRICS, LEARNER_METRIC_BAND_HUNDRED, toneOfHundred } from '@/utils/learnerMetrics'
import { loadCaliber } from './opsShared'
import { useEscape } from './useEscape'
import { useOverlay, useMaskClose } from './useOverlay'
import { askConfirm, doneConfirm, failConfirm } from './useConfirm'
import { toast } from '@/utils/toast'
import {
  VS_STATE_META,
  deriveVsLifecycleStateFromRuns,
  vlabControlsFor,
  type VsControlDef,
  type VsControlKey,
  type VsLifecycleState
} from './vlab-controls'
import RunStateBadge from './RunStateBadge.vue'
import RunStageBar from './RunStageBar.vue'
import VirtualLearnerLaunch from './VirtualLearnerLaunch.vue'
import MkSubTabs from '@/components/mk/MkSubTabs.vue'
import MkDetailHero from '@/components/mk/MkDetailHero.vue'
import MkEmptyState from '@/components/mk/MkEmptyState.vue'
import MkSelect from '@/components/mk/MkSelect.vue'
import MkLoading from '@/components/mk/MkLoading.vue'
import MkSkeleton from '@/components/mk/MkSkeleton.vue'
import MkChart from '@/components/mk/MkChart.vue'
import DayTimeline from './DayTimeline.vue'
import { useSafePolling } from '@/composables/useSafePolling'
import { useRowMenu } from './useRowMenu'
import { useIsDark } from '@/composables/useIsDark'
import {
  FRICTION_OPTIONS,
  RUNS_TAB_WINDOW
} from './vlab'

/* ---------- 文案单源（R6 同文件复读治理）：同一句用户可见文案只在此定义一次，模板就地引用 ---------- */
const BUDGET_TOTAL_LABEL = '单次运行 AI 调用上限'

/** 画像编辑：知识水平档位（原 option 文案逐字保留） */
const LEVEL_OPTIONS = [
  { value: 'beginner', label: '零基础' },
  { value: 'elementary', label: '入门' },
  { value: 'intermediate', label: '中级' },
  { value: 'advanced', label: '进阶' }
] as const

/** 故事编辑：问题知识的领域熟悉度档位 */
const DOMAIN_FAMILIARITY_OPTIONS = [
  { value: 'low', label: '低（完全陌生）' },
  { value: 'medium', label: '中（略知一二）' },
  { value: 'high', label: '高（有相关经验）' }
] as const

interface RunItem {
  time: string
  /** 原始创建时间 ISO（会话流水按日期分组用；time 是相对时间文案） */
  createdAt?: string
  stage: string
  result: string
  tone: 'ok' | 'warn' | 'bad'
  paused?: boolean
  /** 实验模式（stageResults.experiment.mode，缺省 assisted）：评审报告入口只给黑盒运行 */
  mode?: string
  sessionId?: string
  storyId?: string | null
  storyTitle?: string | null
  pathId?: string | null
  /** 这次跑到了哪（2026-10-24 用户「虚拟性这边是不是该加上一部分」）：
      运行行只给阶段条与终态看不出进度，这三个读数详情接口本来就带。 */
  taskDone?: number
  taskTotal?: number
  rounds?: number
  /** 从开始到最后一次活动（毫秒）；没有 updatedAt 时缺省 */
  durationMs?: number
  /** 当前任务标题（仅进行中的运行有） */
  currentTask?: string | null
}

interface Detail {
  name: string
  archetype: string
  story: string
  goal: string
  level: string
  notes: string
  /** 绑定的真实账号 userId（#74：跨页进真实学习者详情 / 记忆与复习的深链契约） */
  userId: string
  /** 派生来源（profile.derivedFrom）：本档案是从哪张身份卡克隆出来的。
      非空 → 「查看来源卡」打开源卡；空 → 本档案自己就是身份卡。 */
  sourceCard?: { id: string; name: string } | null
  traits: string[]
  runs: RunItem[]
  /** 详情接口返回的原始会话条数（上限 200）：runs 只取最近 RUNS_TAB_WINDOW 条，
      本值用于卡头披露「已截断」口径（审核 2026-10-06 低 [96]） */
  runsTotal: number
  aiProfile: { label: string; value: string }[]
  /** V3：最近一次黑盒终局评估（裁判 / 保真分）——已随裁判独立面移除（2026-09-27） */
  /** LLM 重试预算（以虚拟学习者为单位）。costCeiling = 成本护栏真值（派生链路键），
      null 表示不限；maxRetriesTotal 为本表单历史键，二者语义相同（resolveSessionBudget 兼容） */
  simulationBudget?: {
    maxRetriesPerStep: number
    maxRetriesTotal: number
    costCeiling?: number | null
    consumedRetries?: number
  }
  /** 运行偏好（画像级持久，新会话创建时作为 simulationConfig 初始值） */
  runtimePrefs?: {
    turnCapPerLesson?: number
    frictionBudget?: string
  }
  /** 学习状态读数（LSS/KTL/LF/LSB，0-10 量纲；来自会话 runtime.knowledgeState.learning.currentState，
      即后端 teachingState。取最近一个含读数的会话；无 → undefined，模板渲染空态） */
  learningState?: {
    lss: number | null
    ktl: number | null
    lf: number | null
    lsb: number | null
  }
  /** 上述读数取自哪次会话（该会话的 createdAt）——与「学习者详情」页的学习者级聚合态不同源，
      数值天然不同，卡头据此标出处，避免两页对照被读成其中一处算错 */
  learningStateAt?: string | null
}

interface StoryLatestRun {
  sessionId: string
  status: string
  currentStage: string
  updatedAt?: string
  createdAt?: string
}

interface StoryProjection {
  formal?: { goal?: string | null; path?: string | null; learning?: string | null }
  test?: { goal?: string | null; path?: string | null; learning?: string | null }
}

interface StoryItem {
  id?: string
  index?: number
  title: string
  outline: string
  status: string
  runCount?: number
  pathId?: string | null
  // 平台视角：Goal → Path → Learn 生命周期计数
  goalCount?: number
  pathCount?: number
  learnCount?: number
  runningCount?: number
  latestRun?: StoryLatestRun | null
  projection?: StoryProjection | null
  // 来自 scenario-designer 的隐藏字段（高级诊断）——保留原始对象用于折叠展示
  hiddenDetails?: string[]
  behaviorHooks?: string[]
  misdiagnosis?: string
  goalSeed?: Record<string, unknown> | null
  disclosurePlan?: Record<string, unknown> | null
  /** 后端故事原始对象（编辑回填：storyTriggerEvent/visibleOpening/pressurePoints/problemKnowledge） */
  raw?: Record<string, unknown>
}

const liveDetail = ref<Detail | null>(null)
/** 画像头卡的来源短标（2026-12-05 P0）：与头卡 archetype 同源，
 *  派生实例 = 「由身份卡派生」，其余 = 「自定义样本」（头卡 archetype 的兜底值）。
 *  同一份来历在同一屏只允许一种说法。 */
const heroSourceLabel = computed(() =>
  d.value?.sourceCard?.id ? '由身份卡派生' : '自定义样本'
)
/** 人物背景正文（剥掉合成卡的模板拼接前缀，与卡详情页同一口径）。
 *  2026-12-05 P0：同一份 background 在卡详情页已清洗，画像页此前原样直出，
 *  同一个学习者在两页看到两种背景写法。 */
const heroStoryText = computed(() => stripTemplateBackground(String(d.value?.story || '')))
/** 主题感知：图表坐标轴/网格线颜色随暗色切换（与 LearnerDetail 负荷曲线同源） */
const isDark = useIsDark()
const stories = ref<StoryItem[]>([])
/** 故事池接口失败（区别于「真的没有故事」）：此前静默兜底会显示「故事池为空」，误导为无故事 */
const storiesLoadFailed = ref(false)
const selectedStoryId = ref<string | null>(null)
/** 故事多选（对齐一级页批量操作）：勾选多个故事后可批量运行/删除；与单选运行目标并存 */
const selectedStoryKeys = ref<Set<string>>(new Set())
function storyKey(s: StoryItem, i: number): string {
  return s.id || String(i)
}
/** 提交给后端的故事池下标：必须用池内真实下标（mapStoryItem 落下的 s.index），
    不能用 displayStories 的遍历下标——storyFilter 生效时两者错位，
    编辑/删除会落到池内另一条故事上（表单与确认框说的是一条、实际改的是另一条）。 */
function poolIndex(s: StoryItem, displayIdx: number): number {
  return typeof s.index === 'number' ? s.index : displayIdx
}
function toggleStorySelect(s: StoryItem, i: number) {
  const k = storyKey(s, i)
  const next = new Set(selectedStoryKeys.value)
  if (next.has(k)) next.delete(k)
  else next.add(k)
  selectedStoryKeys.value = next
}
const allStoriesSelected = computed(() =>
  displayStories.value.length > 0 && displayStories.value.every((s, i) => selectedStoryKeys.value.has(storyKey(s, i)))
)
function toggleAllStories() {
  const next = new Set<string>()
  if (!allStoriesSelected.value) {
    displayStories.value.forEach((s, i) => next.add(storyKey(s, i)))
  }
  selectedStoryKeys.value = next
}
/** 批量运行：为每个勾选的故事启动一个新会话（串行，逐个提示） */
async function batchRunStories() {
  const list = displayStories.value
  const targets = list
    .map((s, i) => ({ s, i: poolIndex(s, i), k: storyKey(s, i) }))
    .filter(({ k }) => selectedStoryKeys.value.has(k))
  if (!targets.length) { toast.error('请先勾选要运行的故事'); return }
  const id = subPage.value?.id
  if (!id || running.value) return
  // 与批量自动驾驶/删除保持一致：批量会话会为每个故事各建一个真实 LLM 会话，
  // 属于高成本、难回滚的操作，先让用户确认数量与预算消耗，避免误点批量勾选
  const ok = await askConfirm({
    title: '批量发起实验',
    message: `将为勾选的 ${targets.length} 个故事各创建一个真实 LLM 运行并自动运行，将消耗 AI 调用预算。`,
    confirmText: '批量发起实验',
    danger: false
  })
  if (!ok) return
  running.value = true
  let okCount = 0
  for (const { s, i } of targets) {
    try {
      const payload = storyPayload(s, i)
      const res = await adminVirtualLearnersApi.startVirtualSession(id, payload)
      const session = res.data?.data ?? res.data ?? {}
      toast.success(`已按「${s.title || '故事'}」启动：${String(session.id || session.sessionId || '').slice(0, 14)}…`)
      okCount++
    } catch (e) {
      toast.error(`「${s.title || '故事'}」启动失败：${errMsg(e)}`)
    }
  }
  running.value = false
  if (okCount > 0) {
    selectedStoryKeys.value = new Set()
    await loadDetail(id, true)
  }
}
/** 批量启动/停止自动驾驶：对勾选故事的最新会话开启/停止 autopilot（不新建会话；已运行/已停止的自动跳过） */
async function batchAutopilotStories(action: 'start' | 'stop') {
  const list = displayStories.value
  const targets = list
    .map((s, i) => ({ s, i, k: storyKey(s, i) }))
    .filter(({ k }) => selectedStoryKeys.value.has(k))
  if (!targets.length) { toast.error('请先勾选要操作的故事'); return }
  const id = subPage.value?.id
  if (!id || storyBusy.value) return

  const withSession = targets.filter((t) => t.s.latestRun?.sessionId)
  const noSession = targets.length - withSession.length
  if (!withSession.length) {
    toast.error(action === 'start' ? '勾选的故事都没有运行，请先「批量发起实验」创建运行' : '勾选的故事都没有运行，无需停止')
    return
  }
  const verb = action === 'start' ? '启动自动驾驶' : '停止自动驾驶'
  const ok = await askConfirm({
    title: `批量${verb}`,
    message: `将${action === 'start' ? '为' : '停止'}勾选的 ${withSession.length} 个故事的最新运行${action === 'start' ? '开启自动驾驶（自动完成路径全部任务），已运行的自动跳过' : '的自动驾驶，学习进度保留'}`,
    confirmText: verb,
    danger: false
  })
  if (!ok) return

  storyBusy.value = true
  let done = 0
  let skipped = 0
  let failed = 0
  for (const { s } of withSession) {
    const sid = String(s.latestRun?.sessionId || '')
    try {
      if (action === 'start') {
        await adminVirtualLearnersApi.autopilotStart(sid, { target: 'final' })
      } else {
        await adminVirtualLearnersApi.autopilotStop(sid)
      }
      done++
    } catch (e) {
      const msg = errMsg(e)
      if (msg.includes('已有全自动运行') || msg.includes('没有正在运行')) { skipped++; continue }
      failed++
      toast.error(`「${s.title || '故事'}」${verb}失败：${msg}`)
    }
  }
  storyBusy.value = false
  if (done > 0 || skipped > 0) {
    toast.success(`已${verb} ${done} 个${skipped ? `（跳过 ${skipped}）` : ''}${noSession ? `（${noSession} 个无运行跳过）` : ''}${failed ? `，失败 ${failed}` : ''}`)
    selectedStoryKeys.value = new Set()
    await loadDetail(id, true)
  }
}
/** 批量删除：确认后逐个删除勾选的故事 */
async function batchRemoveStories() {
  const list = displayStories.value
  const targets = list
    .map((s, i) => ({ s, i: poolIndex(s, i), k: storyKey(s, i) }))
    .filter(({ k }) => selectedStoryKeys.value.has(k))
  if (!targets.length) { toast.error('请先勾选要删除的故事'); return }
  const id = subPage.value?.id
  if (!id || storyBusy.value) return
  const ok = await askConfirm({
    title: '批量删除故事',
    message: `确认删除勾选的 ${targets.length} 个故事${batchStoryNames(targets.map((t) => t.s.title))}？\n仅删除故事本身；仍被运行记录引用的会被拒绝（需先删除对应运行）。该操作不可撤销。`,
    confirmText: '批量删除',
    busy: true
  })
  if (!ok) return
  storyBusy.value = true
  let done = 0
  // 索引随删除变化：必须从后往前删，避免删第 0 个后第 1 个顶上来导致错位
  const indexes = targets.map(({ i }) => i).sort((a, b) => b - a)
  try {
    for (const i of indexes) {
      try {
        await adminVirtualLearnersApi.deleteStory(id, i)
        done++
      } catch (e) {
        toast.error(`删除第 ${i + 1} 个故事失败：${errMsg(e)}`)
      }
    }
    storyBusy.value = false
    if (done > 0) {
      selectedStoryKeys.value = new Set()
      await loadDetail(id, true)
      toast.success(`已删除 ${done} 个故事`)
    }
    doneConfirm()
  } catch (e) {
    storyBusy.value = false
    failConfirm()
    throw e
  }
}
/** 详情加载失败（无列表兜底数据时）→ 明确错误态 + 重试 */
const detailError = ref(false)
/** 详情接口失败但有列表兜底 → 展示兜底数据 + 提示条（区别于 detailError 全失败态） */
const fallbackNotice = ref(false)

/* 分页：概览（原型默认 pane，renderVLearnerDetail t 默认 "overview"）在前，
   故事池是主工作区，记忆池/画像/运行/日程各归其页 */
type ProfileTab = 'overview' | 'stories' | 'runs' | 'timeline' | 'profile' | 'memory' | 'budget'
const activeTab = ref<ProfileTab>('overview')

const storyFilter = ref('')
/** 「进行中」统一判据（计数与筛选共用）：created/queued/running 都算在跑，
 *  自动驾驶停机的算已暂停——与列表页 runPhaseOf 同语义（2026-12-01 走查）。 */
function storyIsRunning(s: StoryItem): boolean {
  if (s.latestRun?.sessionId && pausedSessionIds.value.has(s.latestRun.sessionId)) return false
  const st = String(s.latestRun?.status || '').toLowerCase()
  if (['running', 'created', 'queued'].includes(st)) return true
  return (s.runningCount || 0) > 0
}
const storyFilterOptions = computed(() => {
  const base = stories.value
  const count = (pred: (s: StoryItem) => boolean) => base.filter(pred).length
  const running = count(storyIsRunning)
  /* 2026-10-31 四轮评审 R1：已暂停计数与徽章同判据（autopilot 停机也算） */
  const paused = count((s) => (s.latestRun?.sessionId && pausedSessionIds.value.has(s.latestRun.sessionId))
    || ['paused'].includes(String(s.latestRun?.status || '').toLowerCase()))
  const failed = count((s) => !!s.latestRun && ['failed', 'abandoned', 'timeout'].includes(String(s.latestRun.status || '').toLowerCase()))
  const completed = count((s) => !!s.latestRun && String(s.latestRun.status || '').toLowerCase() === 'completed')
  return [
    { key: '', label: '全部', count: base.length },
    { key: 'running', label: '进行中', count: running },
    { key: 'paused', label: '已暂停', count: paused },
    /* 与运行页签同序（已完成 → 需关注）：两个筛选条是同一控件，顺序不能一个页签一个样 */
    { key: 'completed', label: '已完成', count: completed },
    { key: 'failed', label: '需关注', count: failed },
  ]
})
const displayStories = computed<StoryItem[]>(() => {
  let list = stories.value
  const sf = storyFilter.value
  if (!sf) return list
  /* 谓词必须与 storyFilterOptions 的计数逐字同源（2026-12-01 走查）：
     之前「进行中」计数排除了暂停、列表却按 runningCount 原样收，
     会出现「胶囊写 0、点进去还有一条」的自相矛盾。 */
  if (sf === 'running') return list.filter(storyIsRunning)
  if (sf === 'paused') {
    return list.filter((s) => (s.latestRun?.sessionId && pausedSessionIds.value.has(s.latestRun.sessionId))
      || ['paused'].includes(String(s.latestRun?.status || '').toLowerCase()))
  }
  if (sf === 'failed') return list.filter((s) => !!s.latestRun && ['failed', 'abandoned', 'timeout'].includes(String(s.latestRun.status || '').toLowerCase()))
  if (sf === 'completed') return list.filter((s) => !!s.latestRun && String(s.latestRun.status || '').toLowerCase() === 'completed')
  return list
})

const selectedStory = computed(() => {
  const list = displayStories.value
  if (!list.length) return null
  if (selectedStoryId.value) {
    return list.find((s, i) => (s.id || String(i)) === selectedStoryId.value) || null
  }
  return list.length === 1 ? list[0] : null
})

/** 从二级页进入三级座舱：记忆来源（当前画像），返回时回到本页 */
function openSessionCockpit(sessionId: string) {
  const pid = subPage.value?.id || ''
  openSubPage('session', sessionId, {
    from: { view: 'virtual', id: pid, label: subPage.value?.label }
  })
}

/* 评审报告入口（2026-11-22 P2.1）：双评估拆独立 API 面后管理台无处可看，运行行终态
   （completed/abandoned/failed，与后端可评状态一致）且为黑盒运行（裁判硬性要求
   experiment.mode==='blackbox-api'，assisted 点了必报错）才渲染，落到
   /admin/session-audit?session=<id>&fromProfile=<本画像> 自动生成并带回返回入口。 */
const vpRouter = useRouter()
const AUDITABLE_RUN_STATES = ['completed', 'abandoned', 'failed']
function isAuditableRun(r: Pick<RunItem, 'result' | 'paused' | 'mode'>): boolean {
  return AUDITABLE_RUN_STATES.includes(runDisplayState(r)) && r.mode === 'blackbox-api'
}
function openSessionAudit(sessionId?: string | null) {
  if (!sessionId) return
  const pid = subPage.value?.id || ''
  void vpRouter.push({
    path: '/admin/session-audit',
    query: pid ? { session: sessionId, fromProfile: pid } : { session: sessionId }
  })
}

/* 点击故事行：有会话 → 进入该故事最新会话座舱（核心控制在三级页）；无会话 → 仅选中为运行目标 */
function selectStory(s: StoryItem, index: number) {
  const id = s.id || String(index)
  selectedStoryId.value = id
  if (s.latestRun?.sessionId) {
    openSessionCockpit(s.latestRun.sessionId)
  }
}

function storyPayload(s?: StoryItem | null, index?: number) {
  const target = s || selectedStory.value
  if (!target) return {}
  if (target.id) return { storyId: target.id }
  const idx = typeof index === 'number' ? index : target.index
  if (typeof idx === 'number') return { storyIndex: idx }
  return {}
}

const running = ref(false)
const saving = ref(false)
const storyBusy = ref(false)
const sessionBusy = ref(false)

/* ===== 投影 token（冒充该虚拟人）的本地生命周期 =====
   为什么：跨页深链（故事 → 真实教学对象）会签发投影 token，与管理员自身凭据同存 localStorage，
   后端 TTL 30m。此前无过期簿记——token 到期后仍躺在存储里并被请求头注入，
   表现为管理员前台会话被反复踢下线（静默 401）。本页复刻 UserDetail.vue 的
   「本地过期记账 + 60s 轮询清理」：签发处只透传到期时刻，簿记与清理集中在这里一处。 */
const PROJECTION_TOKEN_TTL_MS = 30 * 60 * 1000
const PROJECTION_TOKEN_EXPIRES_KEY = 'projection_token_expires_at'
/** 当前本地投影 token 的过期时刻（ms）；null = 本地无有效记录 */
const projectionTokenExpiresAt = ref<number | null>(null)

/** 投影 token 签发成功回调：落过期时刻（先有 token 后有期限，避免孤儿 token） */
function recordProjectionTokenExpiry(payload: { token: string; expiresAt: number }) {
  // 服务端给不出可信日期时，按后端 30min TTL 兜底记账（宁可早清也不留无法清理的孤儿 token）
  const exp = Number(payload?.expiresAt)
  const at = Number.isFinite(exp) && exp > 0 ? exp : Date.now() + PROJECTION_TOKEN_TTL_MS
  localStorageSafe.setItem(PROJECTION_TOKEN_EXPIRES_KEY, String(at))
  projectionTokenExpiresAt.value = at
}

/** 过期即清两个键：不清理的话，过期 token 会一直躺在同源存储里继续冒充凭据 */
function purgeExpiredProjectionToken() {
  let exp = projectionTokenExpiresAt.value
  if (exp == null) {
    // ref 为空时以 localStorage 为准（覆盖其他页签/上次会话留下的残留）
    const raw = Number(localStorageSafe.getItem(PROJECTION_TOKEN_EXPIRES_KEY))
    if (!Number.isFinite(raw) || raw <= 0) return
    exp = raw
    projectionTokenExpiresAt.value = raw
  }
  if (Date.now() < exp) return
  clearProjectionToken() // token + context（utils 已封装）
  localStorageSafe.removeItem(PROJECTION_TOKEN_EXPIRES_KEY)
  projectionTokenExpiresAt.value = null
}

/** 挂载即清一次 + 每 60s 轮询：其他页签的残留也要在回到本页时被清掉 */
let projectionExpiryTimer: ReturnType<typeof setInterval> | null = null
onMounted(() => {
  purgeExpiredProjectionToken()
  projectionExpiryTimer = setInterval(purgeExpiredProjectionToken, 60_000)
})
onBeforeUnmount(() => {
  if (projectionExpiryTimer) clearInterval(projectionExpiryTimer)
})

/* ===== 运行预算（画像 tab 常驻卡片；画像级持久，新会话创建时作为初始值） ===== */
const budgetForm = ref({
  maxRetriesPerStep: 8,
  maxRetriesTotal: 600,
  turnCapPerLesson: 40,
  frictionBudget: 'normal'
})
const budgetErrors = ref<{ maxRetriesPerStep?: string; maxRetriesTotal?: string; turnCapPerLesson?: string }>({})
const budgetSaving = ref(false)
const budgetSavedAt = ref('')
/** 表单脏标记：用户改过之后，轮询/刷新不再回填覆盖（避免编辑中被 30s 静默轮询重置） */
const budgetDirty = ref(false)
function fillBudgetForm() {
  if (budgetDirty.value) return
  const b = liveDetail.value?.simulationBudget
  const rp = liveDetail.value?.runtimePrefs
  /* 成本护栏双键兼容（2026-10-31 三轮评审 P1 根因）：画像/派生链路写 costCeiling，
     本表单历史键是 maxRetriesTotal——只读后者时，派生画像（costCeiling 1500）会显示
     兜底 600，与座舱额度条（同一 resolveSessionBudget 单源解析）当屏打架。
     现优先读 costCeiling；两者皆缺时才是 600 兜底。 */
  const ceiling = Number(b?.costCeiling ?? b?.maxRetriesTotal ?? 600)
  budgetForm.value = {
    maxRetriesPerStep: b?.maxRetriesPerStep ?? 8,
    maxRetriesTotal: Number.isFinite(ceiling) && ceiling > 0 ? ceiling : 600,
    turnCapPerLesson: rp?.turnCapPerLesson ?? 40,
    frictionBudget: rp?.frictionBudget || 'normal'
  }
  budgetErrors.value = {}
}
watch(liveDetail, () => fillBudgetForm())
async function saveBudget() {
  const id = subPage.value?.id
  if (!id || budgetSaving.value) return
  budgetErrors.value = {}
  const perStep = Math.round(Number(budgetForm.value.maxRetriesPerStep))
  const total = Math.round(Number(budgetForm.value.maxRetriesTotal))
  if (!Number.isFinite(perStep) || perStep < 1 || perStep > 20) {
    budgetErrors.value.maxRetriesPerStep = '单步重试须为 1–20 的整数'
    return
  }
  // 上限与后端 clamp 对齐：virtual-learners.ts 的 clampBudgetValue(x, 600, 1, 1000)——
  // 此前前端拦 500 而文案/输入框 max/后端都是 1000，输入 501-1000 会被误判为非法
  if (!Number.isFinite(total) || total < 1 || total > 1000) {
    budgetErrors.value.maxRetriesTotal = '总重试预算须为 1–1000 的整数'
    return
  }
  // 每课回合上限：此前越界（清空/输 500）被静默 clamp 成 1/100 后保存，与同卡另两字段
  // 的报错口径不一致——改为同款校验（审核 2026-10-06 低 [94]）
  const turnCap = Math.round(Number(budgetForm.value.turnCapPerLesson))
  if (!Number.isFinite(turnCap) || turnCap < 1 || turnCap > 100) {
    budgetErrors.value.turnCapPerLesson = '每课回合上限须为 1–100 的整数'
    return
  }
  budgetSaving.value = true
  try {
    await adminVirtualLearnersApi.updateVirtualLearner(id, {
      /* 双键同写（2026-10-31 三轮评审 P1）：resolveSessionBudget 优先读 costCeiling
         （派生画像已带该键），只写 maxRetriesTotal 会被旧 costCeiling 压住、改动静默失效 */
      simulationBudget: { maxRetriesPerStep: perStep, maxRetriesTotal: total, costCeiling: total },
      runtimePrefs: {
        turnCapPerLesson: turnCap,
        frictionBudget: budgetForm.value.frictionBudget
      }
    })
    budgetDirty.value = false
    await loadDetail(id, true)
    budgetSavedAt.value = new Date().toLocaleTimeString('zh-CN', { hour12: false })
    toast.success('运行预算已保存')
  } catch (e) {
    toast.error(`保存失败：${errMsg(e)}`)
  } finally {
    budgetSaving.value = false
  }
}

const editOpen = ref(false)
const editForm = ref({ name: '', goal: '', level: 'beginner', notes: '' })
const editErrors = ref<{ name?: string }>({})
useEscape(() => editOpen.value, () => { editOpen.value = false })
const panelRef = ref<HTMLElement | null>(null)
const maskRef = ref<HTMLElement | null>(null)
useOverlay(computed(() => editOpen.value), panelRef)
useMaskClose(maskRef, () => { editOpen.value = false })

/* ===== 故事编辑（P2-2 前端化：复用 PUT /:id/stories/:storyIndex） ===== */
interface StoryEditForm {
  title: string
  storyOutline: string
  storyTriggerEvent: string
  visibleOpening: string
  pressurePoints: string
  problemKnowledge: {
    domainFamiliarity: string
    knownConcepts: string
    struggleConcepts: string
    hiddenGaps: string
    selfAssessment: string
  }
  /** 故事级预算覆盖（可留空 = 按角色级取值） */
  budget: {
    maxRetriesPerStep: string
    maxRetriesTotal: string
  }
}
const editStoryOpen = ref(false)
const editStoryIndex = ref<number | null>(null)
const storySaving = ref(false)
/** 故事级预算字段错误（与角色级预算 budgetErrors 同口径；审核 2026-10-06 低 [94]） */
const storyBudgetErrors = ref<{ maxRetriesPerStep?: string; maxRetriesTotal?: string }>({})
const editStoryForm = ref<StoryEditForm>({
  title: '',
  storyOutline: '',
  storyTriggerEvent: '',
  visibleOpening: '',
  pressurePoints: '',
  problemKnowledge: {
    domainFamiliarity: 'low',
    knownConcepts: '',
    struggleConcepts: '',
    hiddenGaps: '',
    selfAssessment: ''
  },
  budget: {
    maxRetriesPerStep: '',
    maxRetriesTotal: ''
  }
})
const storyPanelRef = ref<HTMLElement | null>(null)
const storyMaskRef = ref<HTMLElement | null>(null)
useEscape(() => editStoryOpen.value, () => { if (!storySaving.value) editStoryOpen.value = false })
useOverlay(computed(() => editStoryOpen.value), storyPanelRef)
useMaskClose(storyMaskRef, () => { if (!storySaving.value) editStoryOpen.value = false })

/**
 * @param displayIdx displayStories 里的遍历下标（用于取回表单回填数据）
 * @param poolIdx    提交给后端的池内真实下标（storyFilter 生效时与 displayIdx 不同）
 */
function openEditStory(displayIdx: number, poolIdx: number = displayIdx) {
  const s = displayStories.value[displayIdx]
  if (!s || storySaving.value) return
  const raw = s.raw || {}
  const pk = (raw.problemKnowledge && typeof raw.problemKnowledge === 'object'
    ? raw.problemKnowledge
    : {}) as Record<string, unknown>
  const b = (raw.budget && typeof raw.budget === 'object' ? raw.budget : {}) as Record<string, unknown>
  editStoryForm.value = {
    title: String(raw.title || s.title || ''),
    storyOutline: String(raw.storyOutline || raw.outline || s.outline || ''),
    storyTriggerEvent: String(raw.storyTriggerEvent || raw.triggerEvent || ''),
    visibleOpening: String(raw.visibleOpening || ''),
    pressurePoints: Array.isArray(raw.pressurePoints)
      ? (raw.pressurePoints as string[]).join('\n')
      : '',
    problemKnowledge: {
      domainFamiliarity: String(pk.domainFamiliarity || 'low'),
      knownConcepts: Array.isArray(pk.knownConcepts) ? (pk.knownConcepts as string[]).join('，') : '',
      struggleConcepts: Array.isArray(pk.struggleConcepts) ? (pk.struggleConcepts as string[]).join('，') : '',
      hiddenGaps: Array.isArray(pk.hiddenGaps) ? (pk.hiddenGaps as string[]).join('，') : '',
      selfAssessment: String(pk.selfAssessment || '')
    },
    budget: {
      maxRetriesPerStep: Number.isFinite(Number(b.maxRetriesPerStep)) ? String(b.maxRetriesPerStep) : '',
      maxRetriesTotal: Number.isFinite(Number(b.maxRetriesTotal)) ? String(b.maxRetriesTotal) : ''
    }
  }
  editStoryIndex.value = poolIdx
  storyBudgetErrors.value = {}
  editStoryOpen.value = true
}

async function saveStory() {
  const id = subPage.value?.id
  if (!id || editStoryIndex.value === null || storySaving.value) return
  const f = editStoryForm.value
  const splitList = (v: string) => v.split(/[\n,，;；]/).map((x) => x.trim()).filter(Boolean)
  const familiarities = ['low', 'medium', 'high']
  // 故事级预算：留空 = 按角色级取值；有值才提交。越界此前被静默 clamp 后保存，
  // 与角色级预算的报错口径不一致——改为报错并中止（审核 2026-10-06 低 [94]）
  const budget: Record<string, number> = {}
  const stepRaw = String(f.budget.maxRetriesPerStep ?? '').trim()
  const totalRaw = String(f.budget.maxRetriesTotal ?? '').trim()
  storyBudgetErrors.value = {}
  if (stepRaw) {
    const v = Math.round(Number(stepRaw))
    if (!Number.isFinite(v) || v < 1 || v > 20) {
      storyBudgetErrors.value.maxRetriesPerStep = '单步重试须为 1–20 的整数（或留空按角色级取值）'
      return
    }
    budget.maxRetriesPerStep = v
  }
  if (totalRaw) {
    const v = Math.round(Number(totalRaw))
    if (!Number.isFinite(v) || v < 1 || v > 1000) {
      storyBudgetErrors.value.maxRetriesTotal = '运行调用上限须为 1–1000 的整数（或留空按角色级取值）'
      return
    }
    budget.maxRetriesTotal = v
  }
  storySaving.value = true
  try {
    await adminVirtualLearnersApi.updateStory(id, editStoryIndex.value, {
      title: f.title.trim() || undefined,
      storyOutline: f.storyOutline.trim() || undefined,
      storyTriggerEvent: f.storyTriggerEvent.trim() || undefined,
      visibleOpening: f.visibleOpening.trim() || undefined,
      pressurePoints: splitList(f.pressurePoints),
      budget,
      problemKnowledge: {
        domainFamiliarity: (familiarities.includes(f.problemKnowledge.domainFamiliarity)
          ? f.problemKnowledge.domainFamiliarity
          : 'low') as 'low' | 'medium' | 'high',
        knownConcepts: splitList(f.problemKnowledge.knownConcepts),
        struggleConcepts: splitList(f.problemKnowledge.struggleConcepts),
        hiddenGaps: splitList(f.problemKnowledge.hiddenGaps),
        selfAssessment: f.problemKnowledge.selfAssessment.trim()
      }
    })
    editStoryOpen.value = false
    editStoryIndex.value = null
    await loadDetail(id, true)
    toast.success('故事已更新')
  } catch (e) {
    toast.error(`保存失败：${errMsg(e)}`)
  } finally {
    storySaving.value = false
  }
}

/** 清洗故事标题：检测乱码（U+FFFD replacement char 或连续 ?）并 fallback 到「故事 N」 */
function sanitizeStoryTitle(raw: unknown, index: number): string {
  const title = String(raw || '')
  if (!title.trim()) return `故事 ${index + 1}`
  // 检测 replacement char（UTF-8 截断产生的 U+FFFD）
  if (title.includes('\uFFFD')) return `故事 ${index + 1}`
  // 检测连续 3+ 个 ? （可能是编码损坏）
  if (/\?{3,}/.test(title)) return `故事 ${index + 1}`
  // 检测末尾截断（标题以非标点/非汉字结尾且过短）
  if (title.length < 4 && !/[\u4e00-\u9fffA-Za-z0-9）」】]/.test(title.slice(-1))) return `故事 ${index + 1}`
  return title
}

function mapStoryItem(s: Record<string, unknown>, index: number): StoryItem {
  const stats = (s.stats || {}) as Record<string, unknown>
  const latestRunRaw = (s.latestRun || null) as Record<string, unknown> | null
  const bindings = ((latestRunRaw?.bindings || {}) as Record<string, unknown>)
  const pathId = bindings.learningPathId ? String(bindings.learningPathId) : null
  const latestRun: StoryLatestRun | null = latestRunRaw && latestRunRaw.sessionId
    ? {
        sessionId: String(latestRunRaw.sessionId),
        status: String(latestRunRaw.status || ''),
        currentStage: String(latestRunRaw.currentStage || ''),
        updatedAt: latestRunRaw.updatedAt ? String(latestRunRaw.updatedAt) : undefined,
        createdAt: latestRunRaw.createdAt ? String(latestRunRaw.createdAt) : undefined
      }
    : null
  const projectionRaw = (s.projection || null) as StoryProjection | null
  return {
    id: String(s.storyId || s.id || s.key || `story-${index}`),
    index: typeof s.index === 'number' ? Number(s.index) : index,
    title: sanitizeStoryTitle(s.storyTitle || s.title, index),
    outline: String(s.storyOutline || s.outline || s.storyTriggerEvent || s.triggerEvent || ''),
    status: String(s.status || 'draft'),
    runCount: Number(stats.totalRuns ?? 0),
    goalCount: Number(stats.goalCount ?? 0),
    pathCount: Number(stats.pathCount ?? (pathId ? 1 : 0)),
    learnCount: Number(stats.learnCount ?? 0),
    runningCount: Number(stats.runningCount ?? 0),
    latestRun,
    projection: projectionRaw && typeof projectionRaw === 'object' ? projectionRaw : null,
    pathId,
    hiddenDetails: Array.isArray(s.hiddenDetails)
      ? s.hiddenDetails.map((item) => String(item)).filter(Boolean) : undefined,
    behaviorHooks: Array.isArray(s.behaviorHooks)
      ? s.behaviorHooks.map((item) => String(item)).filter(Boolean) : undefined,
    misdiagnosis: typeof s.misdiagnosis === 'string' && s.misdiagnosis ? s.misdiagnosis : undefined,
    goalSeed: s.goalSeed && typeof s.goalSeed === 'object'
      ? s.goalSeed as Record<string, unknown> : undefined,
    disclosurePlan: s.disclosurePlan && typeof s.disclosurePlan === 'object'
      ? s.disclosurePlan as Record<string, unknown> : undefined,
    raw: s
  }
}

function parseSessionStory(session: Record<string, unknown>) {
  const direct = session.storyContext as Record<string, unknown> | undefined
  if (direct && typeof direct === 'object') {
    return {
      storyId: direct.storyId ? String(direct.storyId) : null,
      title: direct.title ? String(direct.title) : null
    }
  }
  try {
    const stage = typeof session.stageResults === 'string'
      ? JSON.parse(session.stageResults)
      : (session.stageResults || {})
    const story = (stage as Record<string, unknown>)?.story as Record<string, unknown> | undefined
    if (!story || typeof story !== 'object') return { storyId: null, title: null }
    return {
      storyId: story.storyId ? String(story.storyId) : null,
      title: story.title ? String(story.title) : null
    }
  } catch {
    return { storyId: null, title: null }
  }
}

/** 学习状态读数抽取：sessions[].runtime.knowledgeState.learning.currentState 即后端
    teachingState（lss/ktl/lf/lsb，0-10 量纲，见 backend learning-state.service.ts）。
    取最近一个含该读数的会话；都没有 → undefined（模板渲染空态，不硬造数字）。
    同时回带该会话的时刻（learningStateAt）：这是**单次会话的运行时快照**，与「学习者详情」页
    的学习者级聚合态是两套来源，卡头必须标出处。 */
function toNumOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}
function extractLearningState(sessions: Record<string, unknown>[]): { state: NonNullable<Detail['learningState']>; at: string | null } | undefined {
  for (const s of sessions) {
    const runtime = (s.runtime || {}) as Record<string, unknown>
    const knowledge = (runtime.knowledgeState || {}) as Record<string, unknown>
    const learning = (knowledge.learning || {}) as Record<string, unknown>
    const current = learning.currentState as Record<string, unknown> | null | undefined
    if (!current || typeof current !== 'object') continue
    const lss = toNumOrNull(current.lss)
    const ktl = toNumOrNull(current.ktl)
    const lf = toNumOrNull(current.lf)
    const lsb = toNumOrNull(current.lsb)
    if (lss == null && ktl == null && lf == null && lsb == null) continue
    const at = String(s.createdAt || s.startedAt || '') || null
    return { state: { lss, ktl, lf, lsb }, at }
  }
  return undefined
}

/** 加载序号：quiet 轮询与手动加载竞态时丢弃旧响应（last-wins） */
let loadSeq = 0

/** 故事池重试：只重跑详情加载（quiet 不清屏），失败态可反复点 */
function retryStories() {
  const id = subPage.value?.id
  if (id) void loadDetail(id, true)
}

/** 日期模拟推进/重置后：静默重载详情。
 *  必要性（2026-11-09 跨日核查）：管理端详情的画像与指标读链已按实例模拟钟取数，
 *  推进后必须重拉才能看到新模拟日的四读数/概念状态；不重载会停留在推进前的画面。 */
function onTimelineChanged() {
  const id = subPage.value?.id
  if (id) void loadDetail(id, true)
}

async function loadDetail(id?: string, quiet = false) {
  if (!id) return
  const seq = ++loadSeq
  if (!quiet) {
    liveDetail.value = null
    stories.value = []
    detailError.value = false
    fallbackNotice.value = false
    storiesLoadFailed.value = false
  }
  // 故事接口失败需要与「接口成功但真的没有故事」区分：后者由 storyPool 兜底，
  // 失败时 storiesRes 为 null 且 apiStories 也为 null，此前会被当成空池显示「故事池为空」
  let storiesRequestFailed = false
  try {
    const [raw, storiesRes] = await Promise.all([
      liveGetVirtualDetail(id) as Promise<Record<string, unknown>>,
      adminVirtualLearnersApi.getVirtualLearnerStories(id)
        .catch(() => { storiesRequestFailed = true; return null })
    ])
    if (seq !== loadSeq) return
    const p = (raw.profile as Record<string, unknown>) || {}
    const sessions = (raw.sessions || raw.virtual_sessions || []) as Record<string, unknown>[]
    // 学习状态读数：画像详情不带宽表字段，按绑定 userId 取学习者模型的单次会话快照
    const boundUserId = String(raw.userId || p.userId || '')
    learnerMetrics.value = null
    learnerMetricsAt.value = null
    if (boundUserId) {
      void adminLearnerModelsApi.getDetail(boundUserId, { includeTest: true })
        .then((res) => {
          if (seq !== loadSeq) return
          const body = (res?.data?.data ?? res?.data ?? {}) as Record<string, unknown>
          const ds = (body.dynamicState || {}) as Record<string, unknown>
          const m = (ds.lessonMetrics || ds.metrics || null) as Record<string, number> | null
          if (!m) return
          learnerMetrics.value = m
          const fresh = (body.freshness || {}) as Record<string, unknown>
          learnerMetricsAt.value = String(fresh.generatedAt || '') || null
        })
        .catch(() => { /* 读数取不到就保持空态，不阻断画像主体 */ })
    }
    const traitsRaw = (raw.personalityTraits || p.traits || {}) as Record<string, unknown>

    const storiesBody = storiesRes?.data?.data ?? storiesRes?.data ?? null
    const apiStories = Array.isArray(storiesBody?.stories) ? storiesBody.stories as Record<string, unknown>[] : null
    if (apiStories) {
      stories.value = apiStories.map((s, i) => mapStoryItem(s, i))
      storiesLoadFailed.value = false
    } else {
      const storyPool = (p.storyPool || raw.storyPool || raw.stories || []) as Record<string, unknown>[]
      stories.value = storyPool.map((s, i) => mapStoryItem(s, i))
      // 仅「故事接口确实失败且故事池也空」才算失败态：详情接口给了 storyPool 时列表仍有内容
      storiesLoadFailed.value = storiesRequestFailed && stories.value.length === 0 && !storyPool.length
    }

    /* 2026-12-06：不再自动把唯一一条故事设为「当前运行目标」——它会让满卡唯一的
       卡片天生带蓝色选中轨，与左侧未勾选的复选框读成两种选态。selectedStory 在只有
       一条故事时本来就回落到 list[0]，发起抽屉无需预选也能取到它。 */
    if (selectedStoryId.value && !stories.value.some((s, i) => (s.id || String(i)) === selectedStoryId.value)) {
      selectedStoryId.value = null
    }

    /* 显示名链与「虚拟学习者列表」（live.ts 同一处口径）同源（2026-11-08 二次修正）：
       personaSeed.nickname → nickname → name → nameHint → userName → id，末层再过
       personaDisplayName——合成卡的 nickname 是诉求句（「想解决…」），要在**两处**都
       派生成同一个人名，否则从列表点进详情名字就变了。卡库面向卡池、标题读内容句
       （cardDisplayTitle），是另一批数据行，不在这条链上。 */
    const personaSeed = (p.personaSeed || {}) as Record<string, unknown>
    /* 人物背景的取值口径（2026-12-05 P0，与后端 getCardDetail 同一条链）：
       profile 根级 background（批量导入卡）→ personaSeed.background（卡库导入卡）。
       此前只读 `p.background`，而卡库导入卡的背景落在 personaSeed 里——根级永远为空，
       于是 `|| raw.notes` 把**派生时填的备注**（如「测试」）顶到了人物背景位，
       原卡的背景故事整段消失。备注是独立元信息，绝不能当背景兜底。 */
    const rootBackground = typeof p.background === 'string' ? p.background.trim() : ''
    const seedBackground = typeof personaSeed.background === 'string' ? personaSeed.background.trim() : ''
    liveDetail.value = {
      name: personaDisplayName(String(personaSeed.nickname || p.nickname || p.name || p.nameHint || raw.userName || id)),
      archetype: String(p.occupation || p.archetype || '自定义样本'),
      story: rootBackground || seedBackground || '（未填写故事）',
      goal: String(raw.learningGoal || ''),
      level: String(raw.knowledgeLevel || 'beginner'),
      notes: String(raw.notes || ''),
      // 绑定的真实账号（#74）：详情接口返回 ...profile（含 userId），此前未读取 → 无跨页入口
      userId: String(raw.userId || p.userId || ''),
      // 派生来源：克隆实例的 profile.derivedFrom 指向身份池里的原卡（2026-10-24 层级收口）
      sourceCard: (() => {
        const d = (p.derivedFrom || null) as Record<string, unknown> | null
        const srcId = d?.profileId ? String(d.profileId) : ''
        return srcId ? { id: srcId, name: String(d?.name || '身份卡') } : null
      })(),
      traits: Object.entries(traitsRaw).slice(0, 5).map(([k, v]) => `${k}: ${String(v)}`),
      // 原始会话条数（截断披露口径，[96]）：runs 只映射窗口内前 RUNS_TAB_WINDOW 条
      runsTotal: sessions.length,
      runs: sessions.slice(0, RUNS_TAB_WINDOW).map((s) => {
        const storyMeta = parseSessionStory(s)
        const sessionBindings = (s.bindings || {}) as Record<string, unknown>
        const pathId = sessionBindings.learningPathId ? String(sessionBindings.learningPathId) : s.learningPathId ? String(s.learningPathId) : null
        /* stageResults 只解析一次：paused/mode/durationMs 三处共用（2026-11-22 审计：mode
           供「评审报告」入口判黑盒——裁判硬性要求 experiment.mode==='blackbox-api'，
           默认 assisted 运行挂评审入口点了必 502，不如不渲染） */
        let sr: Record<string, unknown> | null = null
        try { sr = typeof s.stageResults === 'string' ? JSON.parse(s.stageResults || '{}') : (s.stageResults || null) } catch { sr = null }
        const srView = (sr || {}) as {
          autopilot?: { status?: string; heartbeatAt?: string | null } | null
          teaching?: { paused?: boolean } | null
          experiment?: { mode?: string } | null
        }
        /* 旧接口/缓存摘要可能没有 roundCount；logs 里 phase=teaching-reply / virtual-reply
           才是「推进」的真实事件。缺失时按日志回算，不再把已完成运行读成 0 次推进。 */
        const roundCount = Number(s.roundCount ?? 0)
        const logs = Array.isArray(s.logs) ? s.logs as Array<Record<string, unknown>> : []
        const fallbackRounds = logs.filter((log) => {
          const phase = String(log?.phase || '')
          return phase === 'teaching-reply' || phase === 'virtual-reply'
        }).length
        return {
          time: runTimeText(String(s.createdAt || s.startedAt || '')),
          createdAt: String(s.createdAt || s.startedAt || ''),
          stage: String(s.currentStage || s.stage || s.phase || 'goal'),
          result: String(s.status || s.result || 'created'),
          tone: (s.status === 'error' || s.status === 'failed' || s.status === 'timeout'
            ? 'bad'
            : s.status === 'completed' || s.status === 'succeeded'
              ? 'ok'
              : 'warn') as RunItem['tone'],
          paused: (() => {
            /* 2026-10-31 四轮评审 R1：自动驾驶停机（进度保留）也算已暂停——与列表页
               pausedSessionIds 同一判据（live.ts stageResults.autopilot.status==='stopped'），
               否则列表灰点「已暂停」、详情满屏绿「进行中」两套状态打架 */
            if (srView.autopilot?.status === 'stopped') return true
            return !!srView.teaching?.paused
          })(),
          mode: srView.experiment?.mode ? String(srView.experiment.mode) : 'assisted',
          sessionId: String(s.id || s.sessionId || ''),
          storyId: storyMeta.storyId,
          storyTitle: storyMeta.title,
          pathId,
          taskDone: Number(s.completedTasks ?? 0),
          taskTotal: Number(s.totalTasks ?? 0),
          rounds: roundCount || fallbackRounds,
          durationMs: (() => {
            const from = Date.parse(String(s.createdAt || s.startedAt || ''))
            /* 2026-10-31 五轮评审 P2：挂机不计时——推进中/停机的会话以自动驾驶最后心跳为
               活动终点（停机后心跳冻结，暂停 3 小时不再被算进运行时长）；终态会话以最后
               一次落库写（updatedAt）收口（总结/收尾写入晚于最后一次心跳） */
            const ap = srView.autopilot || null
            const hb = Date.parse(String(ap?.heartbeatAt || ''))
            const upd = Date.parse(String(s.updatedAt || ''))
            const terminal = ['completed', 'failed', 'abandoned', 'timeout', 'cancelled', 'incomplete'].includes(String(s.status || '').toLowerCase())
            const to = terminal ? upd : Number.isFinite(hb) ? hb : upd
            return Number.isFinite(from) && Number.isFinite(to) && to >= from ? to - from : undefined
          })(),
          currentTask: s.currentTaskTitle ? String(s.currentTaskTitle) : null
        }
      }),
      aiProfile: [
        { label: '知识水平', value: knowledgeLevelText(String(raw.knowledgeLevel || '')) },
        { label: '性格基线', value: String(p.emotionalBaseline || p.corePersonality || '—') }
      ],
      simulationBudget: (() => {
        const b = (p.simulationBudget || {}) as Record<string, unknown>
        if (!b.maxRetriesPerStep && !b.maxRetriesTotal && b.costCeiling == null) return undefined
        /* costCeiling 双键透传（2026-10-31 三轮评审 P1 根因）：派生画像的成本护栏真值在
           costCeiling（如 1500），此前映射层丢弃该键并伪造 maxRetriesTotal 600，
           表单与座舱额度条（resolveSessionBudget 单源）当屏打架 */
        return {
          maxRetriesPerStep: Number(b.maxRetriesPerStep) || 8,
          maxRetriesTotal: Number(b.maxRetriesTotal) || 600,
          costCeiling: b.costCeiling == null ? null : Number(b.costCeiling),
          consumedRetries: Number(b.consumedRetries) || 0
        }
      })(),
      runtimePrefs: (() => {
        const rp = (p.runtimePrefs || {}) as Record<string, unknown>
        if (rp.turnCapPerLesson === undefined && rp.frictionBudget === undefined) return undefined
        return {
          turnCapPerLesson: Number(rp.turnCapPerLesson) || undefined,
          frictionBudget: rp.frictionBudget ? String(rp.frictionBudget) : undefined
        }
      })(),
      // 学习状态读数（概览/画像 pane 的 lsm 卡）：取最近一个含教学状态读数的会话
      ...(() => {
        const ex = extractLearningState(sessions)
        return ex ? { learningState: ex.state, learningStateAt: ex.at } : { learningState: undefined, learningStateAt: null }
      })()
    }
    // 深链/刷新进入时 subPage 只有 id（label 缺失 → 面包屑退化成裸 ID），加载出名字后回填。
    // id 守卫：seq 只防本页重入，防不住「响应回来时 subPage 已切到别的实体」的跨实体改名。
    if (subPage.value?.id === id) setSubPageLabel(liveDetail.value.name)
  } catch {
    if (seq !== loadSeq) return
    const base = liveVirtuals.value.find((v) => v.id === id)
      if (base) {      fallbackNotice.value = true
      liveDetail.value = {
        name: base.name,
        archetype: '自定义样本',
        story: base.story || '（未填写故事）',
        goal: base.goal,
        level: base.level || 'beginner',
        notes: base.story,
        // 列表兜底数据无 userId（live 列表行不含该字段）→ 跨页入口（#74）在兜底态下隐藏
        userId: '',
        traits: [],
        runsTotal: 0,
        runs: [],
        aiProfile: [{ label: '知识水平', value: base.level || '—' }]
      }
      // 兜底回写同样守 id：响应慢时用户可能已离开本画像
      if (subPage.value?.id === id) setSubPageLabel(base.name)
    } else {
      detailError.value = true
    }
  }
}

/* ===== 记忆池（状态声明必须先于下方 immediate watch：回调在 setup 期同步首跑，
 *  引用后置 ref 会踩 TDZ，异常被 async 回调吞掉后 loadDetail 永不执行 → 画像页永挂加载） ===== */
const memoryData = ref<MemoryData | null>(null)
const memoryLoading = ref(false)
const memoryLoadFailed = ref(false)

watch(
  () => subPage.value?.id,
  async (id) => {
    if (id) {
      // 换虚拟人先清旧记忆池：否则新详情页会短暂渲染上一个人的记忆数据
      memoryData.value = null
      memoryLoadFailed.value = false
      await loadDetail(id)
      void loadMemory(false)
    }
  },
  { immediate: true }
)

/* 顶栏刷新（liveRefreshSeq）：详情与记忆池都重拉，与换人时的加载组合保持一致。
   quiet=true 不撤 liveDetail，避免手动刷新把整页打成骨架。 */
watch(liveRefreshSeq, () => {
  const id = subPage.value?.id
  if (!id) return
  void loadDetail(id, true)
  void loadMemory(true)
})

/** 单条概念的遗忘曲线（后端 retention-series 派生） */
interface MemoryConceptCurve {
  days: number[]
  retention: number[]
  elapsedDays: number
  currentRetention: number
}
/** 单条概念的完整记忆读数（stability 天 / lastSeenAt / extractionCount / 当前 retention + 曲线） */
interface MemoryConcept {
  name: string
  label: string | null
  masteryScore: number
  stability: number
  stabilityLabel?: string | null
  lastSeenAt: string | null
  extractionCount: number
  retention: number
  bucket: 'due' | 'mastered' | 'other'
  curve: MemoryConceptCurve
}
interface MemoryData {
  mastered: Array<{ name: string }>
  dueReview: Array<{ name: string; retention: number }>
  struggling: Array<{ name: string }>
  recentCompleted: Array<{
    taskId: string | null
    title: string
    artifactType: string | null
    deliverable: string | null
    completedAt: string
    memoryDelta?: string | null
    selfCalibration?: string | null
  }>
  counts: { mastered: number; dueReview: number; struggling: number; completed: number }
  /** Q2/Q8：有痕迹概念的遗忘曲线（可空，旧响应兼容） */
  concepts?: MemoryConcept[]
  asOf?: string
}
const memoryMastered = computed(() => memoryData.value?.mastered || [])
const memoryDueReview = computed(() => memoryData.value?.dueReview || [])
const memoryStruggling = computed(() => memoryData.value?.struggling || [])
const memoryCompleted = computed(() => memoryData.value?.recentCompleted || [])
const memoryCounts = computed(() => memoryData.value?.counts || { mastered: 0, dueReview: 0, struggling: 0, completed: 0 })
const memoryCount = computed(() => {
  const c = memoryCounts.value
  return c.mastered + c.dueReview + c.struggling + c.completed
})
const memoryEmpty = computed(() => {
  const c = memoryCounts.value
  return c.mastered + c.dueReview + c.struggling + c.completed === 0
})

/** 看板曲线：到期 / 已掌握概念（后端已按 due→mastered、当前保留率升序排序并截断） */
const memoryCurveConcepts = computed(() =>
  (memoryData.value?.concepts || []).filter(
    (c) =>
      (c.bucket === 'due' || c.bucket === 'mastered') &&
      Array.isArray(c.curve?.retention) &&
      c.curve.retention.length > 0
  )
)
const memoryChartOption = computed<EChartsCoreOption>(() =>
  buildMemoryRetentionChartOption(memoryCurveConcepts.value, { isDark: isDark.value })
)
/** 图例与曲线同序取色（_memoryCurveColor(index)），并给出当前保留率/已过天数 */
const memoryChartLegend = computed(() =>
  memoryCurveConcepts.value.map((c, index) => ({
    name: c.label || c.name,
    color: _memoryCurveColor(index),
    currentPercent: Math.round((c.curve?.currentRetention ?? c.retention ?? 0) * 100),
    elapsedDays: c.curve?.elapsedDays ?? 0,
    due: c.bucket === 'due'
  }))
)

/** 记忆池加载序号：与详情轮询/手动刷新/切换虚拟人竞态时丢弃旧响应（last-wins） */
let memoryLoadSeq = 0

async function loadMemory(force = false) {
  const id = subPage.value?.id
  if (!id) return
  // 忙时不丢弃新加载：记序号直接重跑，旧响应按序号作废（此前 memoryLoading 早退会卡在旧数据）
  const seq = ++memoryLoadSeq
  memoryLoading.value = true
  memoryLoadFailed.value = false
  try {
    const res = await adminVirtualLearnersApi.getVirtualLearnerMemory(id)
    // 竞态守卫：await 期间已切到别的虚拟人（或触发了更新的加载），丢弃本响应
    if (seq !== memoryLoadSeq || subPage.value?.id !== id) return
    const body = res.data?.data ?? res.data ?? null
    const d = body || {}
    memoryData.value = {
      mastered: Array.isArray(d.mastered) ? d.mastered : [],
      dueReview: Array.isArray(d.dueReview) ? d.dueReview : [],
      struggling: Array.isArray(d.struggling) ? d.struggling : [],
      recentCompleted: Array.isArray(d.recentCompleted) ? d.recentCompleted : [],
      counts: d.counts || { mastered: 0, dueReview: 0, struggling: 0, completed: 0 },
      concepts: Array.isArray(d.concepts) ? (d.concepts as MemoryConcept[]) : [],
      asOf: typeof d.asOf === 'string' ? d.asOf : undefined
    }
  } catch {
    if (seq !== memoryLoadSeq || subPage.value?.id !== id) return
    memoryLoadFailed.value = true
    if (!force) memoryData.value = null
  } finally {
    if (seq === memoryLoadSeq) memoryLoading.value = false
  }
}

function formatMemoryTime(value: string): string {
  if (!value) return ''
  // 2026-11-11 全站口径：`YYYY-MM-DD HH:mm`（原 toLocaleDateString 出「2026年11月11日」）
  return formatTime(value)
}

/* 编辑画像 */
function openEdit() {
  if (!liveDetail.value) return
  editForm.value = {
    name: liveDetail.value.name,
    goal: liveDetail.value.goal,
    level: liveDetail.value.level,
    notes: liveDetail.value.notes || liveDetail.value.story
  }
  editErrors.value = {}
  editOpen.value = true
}

async function saveProfile() {
  const id = subPage.value?.id
  if (!id || saving.value) return
  editErrors.value = {}
  if (!editForm.value.name.trim()) {
    editErrors.value.name = '请填写画像名称'
    return
  }
  saving.value = true
  try {
    await adminVirtualLearnersApi.updateVirtualLearner(id, {
      name: editForm.value.name.trim(),
      learningGoal: editForm.value.goal.trim(),
      knowledgeLevel: editForm.value.level,
      notes: editForm.value.notes.trim()
    })
    await loadDetail(id, true)
    editOpen.value = false
    toast.success('画像已保存')
  } catch (e) {
    toast.error(`保存失败：${errMsg(e)}`)
  } finally {
    saving.value = false
  }
}
watch(editOpen, (v) => v && openEdit())

/* 故事池 */
/* 生成故事（2026-10-24 用户「生成故事做的太简单」）：样本 / 方向 / 数量三档。
   数量用「依次调用」实现——后端一次只产 1 个故事；每次调用都会把已有故事池带给
   scenario-designer，后者据此避开重复，所以连续多次比一次生成多个更容易拉开差异。 */
const GEN_COUNTS = [1, 2, 3] as const
interface GenForm { sampleType: 'general' | 'student'; count: number; direction: string }
const genOpen = ref(false)
const genBusy = ref(false)
const genProgress = ref({ done: 0, total: 1 })
const genForm = ref<GenForm>({ sampleType: 'general', count: 1, direction: '' })
useEscape(() => genOpen.value, () => { if (!genBusy.value) genOpen.value = false })
const genPanelRef = ref<HTMLElement | null>(null)
const genMaskRef = ref<HTMLElement | null>(null)
useOverlay(computed(() => genOpen.value), genPanelRef)
useMaskClose(genMaskRef, () => { if (!genBusy.value) genOpen.value = false })
function openGenerate() {
  if (!subPage.value?.id || genBusy.value) return
  genOpen.value = true
}
function draftBody(form: GenForm): { sampleType?: string; direction?: string } | undefined {
  const body: { sampleType?: string; direction?: string } = {}
  if (form.sampleType === 'student') body.sampleType = 'student'
  const direction = form.direction.trim()
  if (direction) body.direction = direction
  return Object.keys(body).length ? body : undefined
}
/** 生成 1 个：画像缺字段（旧样本）时先 AI 补全再重试一次，与旧的单发逻辑同承诺 */
async function draftOne(id: string, form: GenForm) {
  const body = draftBody(form)
  try {
    await adminVirtualLearnersApi.draftVirtualLearnerStories(id, body)
  } catch (e) {
    const msg = errMsg(e)
    if (!(msg.includes('personaSeed') || msg.includes('SCENARIO_OUTPUT_INVALID'))) throw e
    toast.info('画像不完整，正在 AI 补全后重试…')
    const base = liveVirtuals.value.find((v) => v.id === id)
    const g = await adminVirtualLearnersApi.generatePersona({
      ...(form.sampleType === 'student' ? { sampleType: 'student' } : {}),
      existingPersonaSeed: {
        name: base?.name,
        learningGoal: base?.goal,
        notes: base?.story
      }
    })
    const d = g.data?.data ?? g.data ?? {}
    const seed = (d.personaSeed || d) as Record<string, unknown>
    await adminVirtualLearnersApi.updateVirtualLearner(id, { profile: { ...seed } })
    await adminVirtualLearnersApi.draftVirtualLearnerStories(id, body)
  }
}
async function submitGenerate() {
  const id = subPage.value?.id
  if (!id || genBusy.value) return
  const total = genForm.value.count
  genBusy.value = true
  genProgress.value = { done: 0, total }
  let made = 0
  try {
    for (let i = 0; i < total; i++) {
      await draftOne(id, genForm.value)
      made += 1
      genProgress.value = { done: made, total }
    }
    await loadDetail(id, true)
    genOpen.value = false
    toast.success(total > 1 ? `已生成 ${made} 个故事` : '新故事已生成')
  } catch (e) {
    const msg = errMsg(e)
    if (made > 0) {
      await loadDetail(id, true)
      genOpen.value = false
      toast.error(`已生成 ${made} 个，第 ${made + 1} 个失败：${msg}`)
    } else {
      toast.error(`生成失败：${msg}`)
    }
  } finally {
    genBusy.value = false
  }
}

/* 场景诊断弹窗（原故事行内 <details> 迁出） */
const diagStory = ref<StoryItem | null>(null)
const diagStoryOpen = ref(false)
useEscape(() => diagStoryOpen.value, () => { diagStoryOpen.value = false })
const diagPanelRef = ref<HTMLElement | null>(null)
const diagMaskRef = ref<HTMLElement | null>(null)
useOverlay(computed(() => diagStoryOpen.value), diagPanelRef)
useMaskClose(diagMaskRef, () => { diagStoryOpen.value = false })
function openStoryDiag(s: StoryItem) {
  diagStory.value = s
  diagStoryOpen.value = true
}
function hasDiagRaw(s: StoryItem): boolean {
  return !!(s.goalSeed && Object.keys(s.goalSeed).length || s.disclosurePlan && Object.keys(s.disclosurePlan).length)
}

/** 批量危险动作的确认文案：点名前 3 个对象，其余以「等 N 个」收口（BRIEF：危险操作要有对象名） */
function batchStoryNames(titles: string[]): string {
  const names = titles.filter(Boolean)
  if (!names.length) return '（未命名故事）'
  const head = names.slice(0, 3).map((t) => `「${t}」`).join('')
  return names.length > 3 ? `${head}等 ${names.length} 个` : head
}

async function removeStory(index: number, title = '') {
  const id = subPage.value?.id
  if (!id || storyBusy.value) return
  const ok = await askConfirm({
    title: '删除故事',
    message: `确认删除故事${title ? `「${title}」` : `（第 ${index + 1} 个）`}？\n仅删除故事本身；仍被运行记录引用的会被拒绝（需先删除对应运行）。该操作不可撤销。`,
    confirmText: '删除',
    busy: true
  })
  if (!ok) return
  storyBusy.value = true
  try {
    await adminVirtualLearnersApi.deleteStory(id, index)
    await loadDetail(id, true)
    toast.success('故事已删除')
    doneConfirm()
  } catch (e) {
    toast.error(`删除失败：${errMsg(e)}`)
    failConfirm()
  } finally {
    storyBusy.value = false
  }
}

/* 故事行「运行此故事」：不再直接建会话——打开启动抽屉并预选该故事，
   初始条件（模式 / 对抗度）与全人设入口保持一致（2026-12-05 入口收口）。 */
async function runStory(story?: StoryItem, index?: number) {
  const id = subPage.value?.id
  if (!id || running.value) return
  const target = story || selectedStory.value
  if (!target && displayStories.value.length !== 1) {
    toast.error('请先选择一个故事，每个故事对应一套学习任务')
    return
  }
  if (target) selectStory(target, typeof index === 'number' ? index : target.index ?? 0)
  const storyId = target?.id || ''
  launchRef.value?.open(
    { id, name: d.value?.name || '', storyCount: stories.value.length },
    storyId
  )
}

async function removeSession(sessionId: string) {
  if (!sessionId || sessionBusy.value) return
  const ok = await askConfirm({
    title: '删除会话',
    /* F22（2026-10-15）：原文「运行记录将一并清理」超出实现范围，按实际写明删除面与保留面 */
    message: '确认删除该会话？\n将删除该会话及其课堂记录、目标对话与学习路径；该学习者的记忆、误解账本与调用遥测会保留。此操作不可撤销。',
    confirmText: '删除',
    busy: true
  })
  if (!ok) return
  sessionBusy.value = true
  try {
    await adminVirtualLearnersApi.deleteVirtualSession(sessionId)
    const id = subPage.value?.id
    if (id) await loadDetail(id, true)
    toast.success('会话已删除')
    doneConfirm()
  } catch (e) {
    toast.error(`删除失败：${errMsg(e)}`)
    failConfirm()
  } finally {
    sessionBusy.value = false
  }
}

/* ===== 会话状态管理 ===== */
/** 当前活跃会话 ID（进行中或最近失败的） */
const activeSessionId = computed(() => {
  const runs = allRuns.value
  // 优先找 running
  const running = runs.find(r => r.result === 'running' || r.result === 'created')
  if (running?.sessionId) return running.sessionId
  // 其次找最近的 failed
  const failed = runs.find(r => r.tone === 'bad')
  return failed?.sessionId || null
})
/** 会话生命周期状态（统一模型 vlab-controls：状态徽章 + 合法操作，三层共用）
 *  派生本体在 vlab-controls#deriveVsLifecycleStateFromRuns（单一实现，与座舱的单会话版同源）；
 *  本页只负责把会话流水喂进去。failed/abandoned 在 tone=bad 下合并展示。
 *
 *  2026-10-19 运营走查「同屏三处当前状态」：本状态此前在 hero 徽章、概览状态条、画像设定 kv
 *  各渲染一遍（同一个 lifeLabel 三写）。现在只留 hero 徽章一处——它在页签之上，任何页签都在屏；
 *  状态条与 kv 行撤除（复读三遍不增加任何信息）。 */
const lifeState = computed<VsLifecycleState>(() => deriveVsLifecycleStateFromRuns(allRuns.value))
const lifeMeta = computed(() => VS_STATE_META[lifeState.value])
const lifeLabel = computed(() => lifeMeta.value.label)
const lifeTone = computed(() => lifeMeta.value.tone)
const lifeHint = computed(() => lifeMeta.value.hint)
const lifeHandlers: Partial<Record<VsControlKey, () => void>> = {
  pause: pauseSession,
  resume: resumeSession,
  stop: stopSession,
  retry: retrySession,
  cockpit: goCockpit
}
/** 最近一条活动会话的阶段：pause 只在教学阶段可用（后端对其余阶段 409），
 *  画像层也从同一处取值，避免与座舱给出不同的可用操作 */
const lifeStage = computed(() => {
  const live = allRuns.value.find((r) => r.result === 'running' || r.result === 'created')
  return (live || allRuns.value[0])?.stage || null
})
const lifeControls = computed(() =>
  vlabControlsFor(lifeState.value, { stage: lifeStage.value }).filter((c) => lifeHandlers[c.key])
)
/** 头卡 ⋯ 里的会话动作：座舱入口已由头卡次按钮承担（有活跃会话才出现），
   菜单不再重复一条「座舱 →」——这正是原来藏在 Tab 行角标里的那个盲盒入口。 */
const heroMenuControls = computed(() => lifeControls.value.filter((c) => c.key !== 'cockpit'))
function runLifeAction(c: VsControlDef) {
  const fn = lifeHandlers[c.key]
  if (!fn) return
  if (c.confirm) {
    void askConfirm({ title: c.confirm.title, message: c.confirm.message, confirmText: c.confirm.confirmText }).then((ok) => {
      if (ok) fn()
    })
    return
  }
  fn()
}
async function pauseSession() {
  if (!activeSessionId.value) return
  sessionBusy.value = true
  try {
    await adminVirtualLearnersApi.pauseVirtualSession(activeSessionId.value)
    toast.success('会话已暂停')
    void loadDetail(subPage.value?.id, true)
  } catch (e) { toast.error(`暂停失败：${errMsg(e)}`) }
  finally { sessionBusy.value = false }
}
async function resumeSession() {
  if (!activeSessionId.value) return
  sessionBusy.value = true
  try {
    await adminVirtualLearnersApi.resumeVirtualSession(activeSessionId.value)
    toast.success('会话已恢复 · 再次触发自动学习后继续推进')
    void loadDetail(subPage.value?.id, true)
  } catch (e) { toast.error(`恢复失败：${errMsg(e)}`) }
  finally { sessionBusy.value = false }
}
async function stopSession() {
  if (!activeSessionId.value) return
  /* 确认由统一模型执行（vlab-controls stop.confirm）。2026-12-10 启停走查：
     与座舱同步改走会话级终止（dryRun=false 落地）——stop-learning 只对教学阶段生效，
     在目标/路径阶段会留下「manualStop 已置、会话仍 running」的半终止态。 */
  sessionBusy.value = true
  try {
    await adminVirtualLearnersApi.terminateVirtualSessions({
      sessionIds: [activeSessionId.value],
      dryRun: false
    })
    toast.success('会话已终止')
    void loadDetail(subPage.value?.id, true)
  } catch (e) { toast.error(`终止失败：${errMsg(e)}`) }
  finally { sessionBusy.value = false }
}
async function retrySession() {
  if (!activeSessionId.value) return
  // 确认由统一模型执行（vlab-controls retry.confirm），此处只执行动作
  sessionBusy.value = true
  try {
    await adminVirtualLearnersApi.restartVirtualLearning(activeSessionId.value)
    toast.success('学习已重启')
    void loadDetail(subPage.value?.id, true)
  } catch (e) { toast.error(`重启失败：${errMsg(e)}`) }
  finally { sessionBusy.value = false }
}
/** 座舱入口（2026-11-11 困惑测试 #45）：已完成画像没有 running/failed 会话，activeSessionId
 *  为 null 时曾静默空操作。回退到最近一条带 sessionId 的运行；连一条运行都没有才给提示。 */
function goCockpit() {
  const id = activeSessionId.value || allRuns.value.find((r) => !!r.sessionId)?.sessionId || null
  if (id) openSessionCockpit(id)
  else toast.info('该画像还没有可打开的运行会话')
}

/* ===== 跨页入口（#73/#74）===== */

/** 页面级「发起实验」：复用列表的启动抽屉（选择故事 / 模式 / 对抗度） */
const launchRef = ref<InstanceType<typeof VirtualLearnerLaunch> | null>(null)
function openLaunch() {
  const cur = subPage.value
  if (!cur || !d.value) return
  if (!stories.value.length) {
    // 按钮本身已禁用；保留兜底：没有故事时把用户送到能生成故事的地方
    activeTab.value = 'stories'
    return
  }
  launchRef.value?.open({ id: cur.id, name: d.value.name, storyCount: stories.value.length })
}
/** 发起成功：cockpit 档直接进座舱（发车即开车）；background 档留在本页回刷读数。 */
function onLaunched(session: Record<string, unknown>, action: 'cockpit' | 'background' = 'background') {
  void loadDetail(subPage.value?.id, true)
  const sessionId = String(session.id || session.sessionId || '')
  if (action === 'cockpit' && sessionId) openSessionCockpit(sessionId)
}

/** 从故事跳到真实教学对象（#73）：projection 深链由后端逐故事产出。
    目标是用户侧路由（/goal-conversation、/learning-path、/learn），需要以该虚拟学习者身份
    浏览——先签发投影 token 再新开标签页，否则用户侧守卫会把管理员挡回登录页。 */
const projectionOpening = ref(false)
async function openProjection(url?: string | null) {
  const id = subPage.value?.id
  if (!id || !url || projectionOpening.value) return
  /* 先同步占位开窗，再取 token（2026-10-24 用户「对应的功能无法运行」）：
     window.open 放在 await 之后会丢掉用户手势，被浏览器当弹窗拦截——点了菜单没反应。
     空白窗先给占位文案，签发成功后再导航；失败时关掉，不留白页。 */
  const win = window.open('', '_blank')
  if (!win) {
    toast.error('浏览器拦截了新标签页，请允许本站打开新窗口后重试')
    return
  }
  try {
    win.opener = null
    win.document.title = '正在打开真实前台…'
    win.document.body.textContent = '正在验证访问凭据…'
  } catch {
    /* 新窗口同源，理论上可写；个别浏览器限制时不影响后续导航 */
  }
  projectionOpening.value = true
  try {
    const res = await adminVirtualLearnersApi.createProjectionToken(id, { scope: 'dashboard' })
    const d = res.data?.data ?? res.data ?? {}
    const token = String(d?.token || '')
    if (!token) throw new Error('未能取得前台访问凭据')
    setProjectionToken(token, { profileId: id, source: 'virtual-profile-story' })
    recordProjectionTokenExpiry({ token, expiresAt: Date.now() + PROJECTION_TOKEN_TTL_MS })
    win.location.replace(url)
  } catch (e) {
    win.close()
    toast.error(`打开真实前台失败：${errMsg(e)}`)
  } finally {
    projectionOpening.value = false
  }
}

/** 查该账号的真实学习者详情（#74）：userId 为学习者详情接口的主键（LearnerDetail 同源）。
 *  from 记画像自身：学习者详情的返回键回到画像，而非掉回一级列表 */
function goRealLearner() {
  const uid = d.value?.userId
  const cur = subPage.value
  if (uid) {
    openSubPage('learner', uid, {
      includeTest: true,
      // 同一实体的另一种视图（画像 ↔ 学习详情）：from.label 用视图名，避免面包屑「孙浩 / 孙浩」
      from: cur ? { view: cur.view, id: cur.id, label: '画像' } : undefined
    })
  }
}

/** 账号级记忆与复习（#74 / 2026-10-24 层级收口）：
 *  此前 router.push 到 /admin/learner-state，导航整页切走——面包屑与来源全丢，且落点是
 *  tab=memory-ops（记忆调度），菜单却写「记忆与复习」。改为 openSubPage：保留来源，
 *  返回回到画像；落点与菜单同名（memory = 记忆与复习）。 */
function goMemoryReview() {
  const uid = d.value?.userId
  const cur = subPage.value
  if (uid) {
    openSubPage('learner', uid, {
      includeTest: true,
      tab: 'memory',
      from: cur ? { view: cur.view, id: cur.id, label: '画像' } : undefined
    })
  }
}

/** 来源卡（双向互链）：派生实例打开 derivedFrom 指向的原卡；身份卡本身打开自己的卡详情。
 *  2026-10-24：此前一律用 subPage.id——克隆实例会打开「自己的卡」，要再点一层才到原卡，
 *  与菜单文案「查看来源卡」不符。from.label 用视图名而非人名（否则拼出「郑凯 / 郑凯」）。 */
function goSourceCard() {
  const cur = subPage.value
  if (!cur) return
  const cardId = d.value?.sourceCard?.id || cur.id
  openSubPage('card', cardId, { from: { view: cur.view, id: cur.id, label: '画像' } })
}

const tabs = computed(() => {
  const list: Array<{ key: ProfileTab; label: string; count?: number; title?: string }> = [
    { key: 'overview', label: '概览', title: '最近运行、教学闭环与下一步' },
    // 画像紧随概览（2026-12-01 对齐真用户侧「概览 / 画像 / …」）：回答「这个人是谁」，是读故事前的第一层
    { key: 'profile', label: '画像', title: '人物背景、长期倾向与画像字段' },
    // 角标取故事总数，不跟随筛选变化；筛选命中数在故事池的筛选 pills 里单独给
    { key: 'stories', label: '故事池', count: stories.value.length, title: '故事决定这一轮模拟的学习需求' },
    { key: 'runs', label: '运行记录', count: (d.value?.runs || []).length, title: '每次运行的阶段、结果与座舱入口' },
    { key: 'timeline', label: '模拟日程', title: '按模拟日历推进并查看每日负荷' },
    // 与真用户侧「记忆与调度」同名同序（2026-12-01 走查）；角标与卡头同口径（#76）
    { key: 'memory', label: '记忆与调度', count: memoryPoolRows.value.length, title: '这个虚拟学习者记住了什么' },
    /* 运行预算（2026-10-21 用户「不放在画像里面，单独开一个 tab」）：配置是"下次跑用什么默认值"，
       与画像（这个人是谁）不是一件事。已下线虚拟学习者没有可跑的会话，不显示该页签。 */
    ...(isLive.value ? [{ key: 'budget' as const, label: '运行预算', title: '新运行的默认重试、回合与对抗度' }] : [])
  ]
  return list
})
/** 操作台是否有内容：主动作（stories 生成故事 / memory 刷新）或视图筛选（stories 状态 / runs 流水）
    存在的 tab 才渲染整行；日程/画像等无操作 tab 不出现空行（账号级 ⋯ 在 tabs 行右端常驻） */
/* 2026-10-31 三轮评审 P2：memory 不再进工具台——该页签没有筛选器，整行只剩右侧一个
   刷新，读作「空筛选容器」；刷新移入记忆池卡头（mk-card__head-right）。 */
const hasToolbar = computed(() =>
  activeTab.value === 'stories'
  || (activeTab.value === 'runs' && allRuns.value.length > 0)
)
const levelLabel = computed(() => ({
  beginner: '零基础',
  elementary: '入门',
  intermediate: '中级',
  advanced: '进阶'
}[d.value?.level || ''] || d.value?.level || ''))

/* 长期倾向归一化：库里曾以字面量「未设置目标 / 未设置」落盘（无值占位），
   展示层一律按「未设置」处理，避免出现「长期倾向：未设置目标」这种同义反复 */
const goalText = computed(() => {
  const g = String(d.value?.goal || '').trim()
  return !g || g === '未设置目标' || g === '未设置' ? '' : g
})

const d = computed<Detail | undefined>(() => liveDetail.value || undefined)

/** 一行式内联空态修饰（卡内列表筛选后 0 行 / 空列表；共享原语 .mk-empty--line）。
    用常量而非模板里的字面类串：design:check 规则 4 的检测正则匹配任何含独立
    「mk-empty」token 的 class 字面量，会把规范指定的 --line 后缀一并误报。 */
const LINE_EMPTY = 'mk-empty--line'

/* 全部运行 feed（人物级全量运行流）。
   窗口上限 RUNS_TAB_WINDOW；runsTotal 是详情接口给的原始条数（接口上限 200），
   超出窗口时卡头须披露「已截断」（审核 2026-10-06 低 [96]） */
const allRuns = computed<RunItem[]>(() => (d.value?.runs || []).slice(0, RUNS_TAB_WINDOW))

/* 2026-10-31 四轮评审 R1：会话未完结但自动驾驶已停机 = 已暂停（展示态折叠）。
   列表页按 autopilot 停机态画灰点「已暂停」，详情页此前只看 result==='running'
   就画绿「进行中」——同一人两页两种状态。此 helper 是画像页所有运行徽章的单一出口。 */
function runDisplayState(r: Pick<RunItem, 'result' | 'paused'>): string {
  if ((r.result === 'running' || r.result === 'created') && r.paused) return 'paused'
  return String(r.result || 'created')
}
/** 运行中态（含排队/暂停中/恢复中）：删除入口在这些状态下一律禁用，避免误删在跑会话。 */
function runInFlight(r: Pick<RunItem, 'result' | 'paused'>): boolean {
  return ['created', 'queued', 'running', 'active', 'pausing', 'resuming'].includes(runDisplayState(r))
}
/** 自动驾驶已停机的会话 id 集：故事池徽章（latestRun 无 stageResults）跨引用用 */
const pausedSessionIds = computed(() => {
  const ids = new Set<string>()
  for (const r of allRuns.value) {
    if (r.paused && r.sessionId) ids.add(r.sessionId)
  }
  return ids
})
const runsTruncated = computed(() => (d.value?.runsTotal ?? 0) > allRuns.value.length)

/* ===== 概览 pane / 状态条读数（原型 renderVLearnerDetail index.html:2403-2482）=====
   红线：所有数字只能来自本组件已加载的真实数据（Detail.runs / stories / memoryData）；
   无字段的读数（原型「平均耗时」「成本」「QPS」等）一律不显示或不硬造。 */

/** 运行次数 / 通过率（原型 statstrip 2473-2478）：来源 Detail.runs（会话流水窗口，上限 RUNS_TAB_WINDOW）。
    通过率＝终态 completed（tone ok 或 result completed）/ 窗口内运行次数；无运行 → null（模板显示 —）。 */
const runStats = computed(() => {
  const total = allRuns.value.length
  const done = allRuns.value.filter((r) => r.tone === 'ok' || r.result === 'completed').length
  return {
    total,
    done,
    passRate: total ? Math.round((done / total) * 100) : null,
    // 恰好达到窗口上限时可能仍被截断 → 保守标注「加载窗口」
    exact: (d.value?.runs || []).length < RUNS_TAB_WINDOW
  }
})

/** 通过率窗口口径（P1#21，2026-10-02 人类可读性）：卡面「（近 N 次）」小字 +
    title 写明窗口与截断——与主页 KPI「完成率」（全量口径）同名异义问题就地披露 */
const passRateTitle = computed(() => {
  const s = runStats.value
  if (!s.total) return '暂无运行记录，无通过率'
  const win = s.exact
    ? `最近 ${s.total} 次运行`
    : `最近 ${RUNS_TAB_WINDOW} 次运行（加载窗口上限，非全量口径）`
  return `${win}内完成 ${s.done} 次（主页「完成率」为全量统计，范围不同）`
})

/** 覆盖场景：运行记录里出现过的去重故事（storyId/storyTitle），按出现次数降序。
    无故事关联的运行不计入（不是「场景」）；无运行 → []，模板显示 —。 */
const sceneStats = computed(() => {
  const map = new Map<string, { name: string; count: number; done: number }>()
  for (const r of allRuns.value) {
    const key = r.storyId || r.storyTitle || ''
    if (!key) continue
    const row = map.get(key) || { name: r.storyTitle || r.storyId || '', count: 0, done: 0 }
    row.count += 1
    if (r.tone === 'ok' || r.result === 'completed') row.done += 1
    map.set(key, row)
  }
  return [...map.values()].sort((a, b) => b.count - a.count)
})

/** 主测场景：出现最频繁的运行场景（无场景 → 空串，模板用 topSceneEmpty 说明原因） */
const topScene = computed(() => sceneStats.value[0]?.name || '')
/** 无场景分两种：根本没跑过，或跑过但运行没关联故事场景（后者不能写成「还没有运行」） */
const topSceneEmpty = computed(() => (allRuns.value.length ? '运行还没有关联故事场景' : '还没有运行，暂无主测场景'))

/** 最近一次运行（按 createdAt 倒序，与运行页签同口径）：概览「最近运行」卡用。
    运行次数在页头状态条，本卡只回答「上次跑到哪、跑成什么样」。 */
const latestRun = computed<RunItem | null>(() => {
  const runs = allRuns.value
  if (!runs.length) return null
  return runs.slice().sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))[0] || null
})
/** 近 30 天用相对时间，更早直接 `YYYY-MM-DD HH:mm`：live.ts 的 timeAgo 超过 30 天后
 *  回退 `toLocaleDateString('zh-CN')`（会出 2026/10/01），共享文件不在本域内，这里先兜住。 */
function runTimeText(iso?: string | null): string {
  if (!iso) return '从未'
  const t = new Date(iso).getTime()
  if (Number.isNaN(t)) return '从未'
  return Date.now() - t > 30 * 86400000 ? formatTime(iso) : timeAgo(iso)
}

/** 概览的「下一步」：把散在故事池 / 运行 / 座舱三个入口收敛成一张可执行卡 */
const nextStep = computed(() => {
  const latest = latestRun.value
  if (activeSessionId.value) {
    return {
      state: latest?.tone === 'bad' ? '最近运行失败' : '有运行在进行',
      hint: '先去座舱看进度或排障；继续、暂停、终止都在那里。',
      label: '进入座舱',
      action: () => goCockpit()
    }
  }
  if (!stories.value.length) {
    return {
      state: '还没有故事',
      hint: '先为这个画像生成一个故事；故事决定这一轮模拟的学习需求。',
      label: '去故事池',
      action: () => { activeTab.value = 'stories' }
    }
  }
  if (!latest) {
    return {
      state: '未运行',
      hint: '故事已就绪；跑一次后，运行记录、模拟日程与记忆数据会开始积累。',
      label: '发起实验',
      action: () => openLaunch()
    }
  }
  return {
    state: '最近一次已完成',
    hint: '可以换一个故事，或再发起一次对比两次表现。',
    label: '再发起一次',
    action: () => openLaunch()
  }
})

/** 相对时间的主口径保留，但悬停必须能读到绝对时间（BRIEF 全站相对时间规则）。 */
function runTimeTitle(run?: { updatedAt?: string; createdAt?: string; time?: string }): string {
  const stamp = String(run?.updatedAt || run?.createdAt || '')
  const rel = run?.time || runTimeText(stamp)
  const abs = formatTime(stamp)
  return abs && abs !== rel ? `${rel}（${abs}）` : rel
}

/** 当前状态徽章语气：VS_STATE_META.tone（muted/warn/ok/bad）→ mk-badge 修饰类（均已全局定义） */

/** 概览「最近运行」脚注（2026-11-12，对齐 LearnerDetail 撤页级读数条）：
    通过率与覆盖场景下沉到运行上下文里读；运行次数由「运行记录」页签角标承担，
    记忆点由「记忆池」卡头承担，同一屏不再出现两份同义数字。 */
const runSummary = computed(() => {
  if (!allRuns.value.length) return ''
  const rs = runStats.value
  const pass = rs.passRate == null ? '通过率 —' : `通过率 ${rs.passRate}%（近 ${rs.total} 次）`
  const cover = sceneStats.value.length ? `覆盖 ${sceneStats.value.length} 个场景` : '场景未关联'
  return `${pass} · ${cover}`
})
const runSummaryTitle = computed(() => {
  if (!allRuns.value.length) return undefined
  const cover = sceneStats.value.length
    ? `运行记录里出现过的不同场景（故事）数：${sceneStats.value.length}`
    : '运行记录尚未关联故事场景，覆盖数为 0'
  return `${passRateTitle.value}。${cover}。`
})

/** 教学闭环定位（原型 loopStrip index.html:1708-1722，五环）。
    原型读数是平台级「今日吞吐」；本页只有该画像的数据 → 用故事池 counts 与记忆池 counts 真实汇总，
    缺失源（记忆池未加载）显示 —，不套用原型数字。 */
interface LoopStage { name: string; meta: string; val: string; tone: 'active' | 'done' | 'alert' | 'idle'; title: string }
const loopStages = computed<LoopStage[]>(() => {
  const sum = (pick: (s: StoryItem) => number | undefined) => stories.value.reduce((n, s) => n + (pick(s) || 0), 0)
  const goalTotal = sum((s) => s.goalCount)
  const pathTotal = sum((s) => s.pathCount)
  const learnTotal = sum((s) => s.learnCount)
  const mem = memoryData.value
  const due = mem ? mem.counts.dueReview : null
  const completed = mem ? mem.counts.completed : null
  // 当前环：最近一次会话的 currentStage（RunItem.stage），关键词归类到五环
  const latest = allRuns.value
    .slice()
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))[0]
  const stage = String(latest?.stage || '').toLowerCase()
  const currentIdx = stage.includes('goal')
    ? 0
    : stage.includes('path')
      ? 1
      : stage.includes('learn') || stage.includes('teach')
        ? 2
        : stage.includes('wrap') || stage.includes('checkpoint') || stage.includes('evaluat')
          ? 3
          : stage.includes('memor') || stage.includes('review')
            ? 4
            : -1
  /* 路径从未生成时不得把「教学回合」高亮为当前环（2026-10-31 五轮评审 P1）：
     目标确认后状态机可能把 latest.stage 推到 teaching，但 pathTotal=0——钳回「路径规划」 */
  const currentIdx2 = currentIdx >= 2 && pathTotal === 0 ? 1 : currentIdx
  const toneOf = (i: number): LoopStage['tone'] => {
    if (i === 4 && (due ?? 0) > 0) return 'alert'
    /* 零运行：五环都还没走过，全部中性（2026-12-01 走查：此前把阶段 1 点亮成 active，
       0 运行画像第一眼被读成「已经卡在目标对话」）。真正进入某阶段后再亮蓝。 */
    if (!allRuns.value.length) return 'idle'
    /* 指针前 = done、指针 = active、指针后 = idle（2026-10-31 五轮评审 P1：
       原来指针之后也全落 done 绿边，0 教学会话/0 成果被画成已完成） */
    return i < currentIdx2 ? 'done' : i === currentIdx2 ? 'active' : 'idle'
  }
  return [
    { name: '目标对话', meta: '澄清目标与约束', val: `${goalTotal} 会话`, tone: toneOf(0), title: `来源：故事池目标会话合计 ${goalTotal}` },
    { name: '路径规划', meta: '生成阶段化路径', val: `${pathTotal} 路径`, tone: toneOf(1), title: `来源：故事池路径合计 ${pathTotal}` },
    { name: '教学回合', meta: '回合讲解与追问', val: `${learnTotal} 教学会话`, tone: toneOf(2), title: `来源：故事池教学会话合计 ${learnTotal}` },
    { name: '课后评估', meta: '产出与掌握评估', val: completed == null ? '—' : `${completed} 成果`, tone: toneOf(3), title: completed == null ? '记忆数据未加载，暂无完成事项读数' : `来源：最近完成事项（共 ${completed} 项）` },
    { name: '记忆复习', meta: '遗忘曲线复习', val: due == null ? '—' : `${due} 待办`, tone: toneOf(4), title: due == null ? '记忆数据未加载，暂无到期读数' : `来源：到期复习（共 ${due} 条）` }
  ]
})

/** 学习状态读数（原型 learningState index.html:1723-1737 / lsm）
    数据来源：Detail.learningState（会话 runtime 里的 teachingState，0-10 真实量纲）。
    无读数 → []，模板渲染 MkEmptyState；条宽按 0-10 归一（对齐 LearnerDetail，非原型 ktl/320 自造量纲）。
    标签/参考带/色调阈值单点取自 learnerMetrics.ts——此前本页与 LearnerDetail 各写一套
    （参考带一边「参考 4–7」一边「0-10，越高越累」）。 */
interface LsmRow { label: string; pct: number; tone: 'ok' | 'warn' | 'bad'; value: string; ref: string; refTitle: string; refCls: string }
/** 单次会话的四项读数（LSS/KTL/LF/LSB）与取样时刻。
 *  数据来自绑定账号的学习者模型 dynamicState.useLessonMetrics（lessonMetrics 是单次会话快照，
 *  metrics 是全部路径汇总）；画像详情接口本身不返回这两个字段——此前卡里永远空态，
 *  即便会话已经跑完（2026-10-20 跑数时发现）。 */
const learnerMetrics = ref<Record<string, number> | null>(null)
const learnerMetricsAt = ref<string | null>(null)

const lsmRows = computed<LsmRow[]>(() => {
  const m = learnerMetrics.value
  if (!m) return []
  // 全 0 = 该账号还没有学习活动，不是「压力 0 / 疲劳 0」。四条全 0 时按无读数处理，
  // 否则零运行画像会挂出四根 0.0 的条，读起来像真的取样过。
  const hasSignal = LEARNER_METRICS.some((def) => {
    const v = m[def.key]
    return typeof v === 'number' && Number.isFinite(v) && v !== 0
  })
  if (!hasSignal) return []
  /* 刻度兼容（2026-12-01）：同一条读数在不同响应里出现过 0–10（learning_metrics 内部）
     与 0–100（display 契约）两种刻度。>10 视为已经换算；否则按内部 0–10 放大。
     这样 2.59 显示 25.9、25.9 仍显示 25.9，不会把 25.9 再乘 10 画成满格。 */
  const hundredOf = (v: number): number => {
    const hundred = Math.abs(v) > 10 ? v : v * 10
    return Math.max(-100, Math.min(100, hundred))
  }
  const rows: LsmRow[] = []
  for (const def of LEARNER_METRICS) {
    const v = m[def.key]
    if (v == null || !Number.isFinite(v)) continue
    const hundred = hundredOf(v)
    const raw = toneOfHundred(def.key, hundred)
    const tone: LsmRow['tone'] = raw === '' || raw === 'warn' ? 'warn' : raw
    const band = LEARNER_METRIC_BAND_HUNDRED[def.key]
    rows.push({
      label: def.label,
      // LSB 是差值：条宽取绝对值，方向由色调与正负值表达；0 不画条。其余读数负值也不画负宽。
      pct: Math.max(0, Math.min(100, def.key === 'lsb' ? Math.abs(hundred) : hundred)),
      tone,
      value: def.key === 'lsb'
        ? `${hundred > 0 ? '+' : ''}${hundred.toFixed(1)}`
        : hundred.toFixed(1),
      ref: band.band,
      refTitle: band.bandTitle,
      refCls: `mk-badge--${raw || 'muted'}`
    })
  }
  return rows
})

/** 四读数出处（单次会话运行时快照）：与「学习者详情」页的学习者级聚合态不同源，数值天然不同 */
const loadCaliberNote = computed(() => loadCaliber('session-snapshot', learnerMetricsAt.value))

/** 能力维度评分（原型 portrait pane 的 ranklist/meterrow index.html:2416-2421；原型 VL_DIMENSIONS 为假数据）。
    画像接口只有身份/偏好枚举（知识水平、性格基线、personalityTraits），无数值化维度 → 恒为空数组渲染空态（红线）。 */
interface AbilityDim { label: string; pct: number; tone: 'ok' | 'warn' | 'bad'; value: string }
const abilityDimensions = computed<AbilityDim[]>(() => [])

/** 记忆池表行（原型 VL_MEMORYPOOL index.html:2434-2437）：知识点 / 记忆强度 / 复习到期 / 来源。
    数据源＝记忆池 concepts（后端由 memory_traces 派生：retention/stability/lastSeenAt/extractionCount）。
    后端无「来源」字段 → 该列改为真实的「提取 N 次」（extractionCount），不硬造教学回合/测验等来源。 */
interface MemoryPoolRow { name: string; strength: number | null; tone: 'ok' | 'warn' | 'bad' | undefined; due: string; source: string }
const memoryPoolRows = computed<MemoryPoolRow[]>(() => {
  const mem = memoryData.value
  if (!mem) return []
  const toneByRetention = (r: number | null): MemoryPoolRow['tone'] =>
    r == null ? undefined : r >= 0.7 ? 'ok' : r >= 0.4 ? 'warn' : 'bad'
  const dueText = (c: MemoryConcept): string => {
    const stability = Number(c.stability)
    const lastSeen = c.lastSeenAt ? Date.parse(c.lastSeenAt) : NaN
    if (!Number.isFinite(stability) || stability <= 0 || !Number.isFinite(lastSeen)) {
      // 无 FSRS 状态时退回桶分类：due 桶＝确实到期，其余无到期读数
      return c.bucket === 'due' ? '已到期' : '—'
    }
    const now = mem.asOf ? Date.parse(mem.asOf) : Date.now()
    const days = Math.ceil((lastSeen + stability * 86_400_000 - now) / 86_400_000)
    if (days <= 0) return '已到期'
    if (days === 1) return '明天'
    return `${days} 天后`
  }
  const concepts = mem.concepts || []
  if (concepts.length) {
    return concepts.map((c) => {
      const retention = Number.isFinite(c.retention) ? c.retention : null
      return {
        name: c.label || c.name,
        strength: retention == null ? null : Math.round(retention * 100),
        tone: toneByRetention(retention),
        due: dueText(c),
        source: c.extractionCount > 0 ? `提取 ${c.extractionCount} 次` : '—'
      }
    })
  }
  // 兼容旧响应（无 concepts）：仅有名单；到期复习带 retention（真实），其余强度无字段 → —
  return [
    ...memoryDueReview.value.map((r): MemoryPoolRow => ({
      name: r.name,
      strength: Number.isFinite(r.retention) ? Math.round(r.retention * 100) : null,
      tone: toneByRetention(Number.isFinite(r.retention) ? r.retention : null),
      due: '已到期',
      source: '—'
    })),
    ...memoryMastered.value.map((m): MemoryPoolRow => ({ name: m.name, strength: null, tone: undefined, due: '—', source: '—' })),
    ...memoryStruggling.value.map((s): MemoryPoolRow => ({ name: s.name, strength: null, tone: undefined, due: '—', source: '—' }))
  ]
})

/* ---- 日程 tab：日期模拟按天时间线（只读聚合） ---- */
const timelineSessionId = ref('')
const timelineSessionOptions = computed(() =>
  allRuns.value
    .filter((r) => !!r.sessionId)
    .map((r) => ({
      sessionId: String(r.sessionId),
      // 传原始时间 createdAt（RunItem 内 time 已是 timeAgo 文案，再喂 timeAgo 会二次格式化出 Invalid Date）
      /* 2026-10-31 五轮评审 P3：标签读展示态（已暂停），不再与页头徽章打架 */
      label: `${formatRunResult(runDisplayState(r))} · ${r.storyTitle || '未关联故事'} · ${runTimeText(String(r.createdAt || ''))}`,
      // 单条运行卡头只留状态 + 时间：课名已在运行行/故事池，卡头再带一次会被截成「进行中 · 少了…」
      shortLabel: `${formatRunResult(runDisplayState(r))} · ${runTimeText(String(r.createdAt || ''))}`,
    })),
)
/** MkSelect 形态：value = sessionId（v-model 仍是 timelineSessionId） */
const timelineSelectOptions = computed(() =>
  timelineSessionOptions.value.map((o) => ({ value: o.sessionId, label: o.label }))
)
watch(
  () => timelineSessionOptions.value.length,
  () => {
    if (!timelineSessionId.value && timelineSessionOptions.value.length) {
      timelineSessionId.value = timelineSessionOptions.value[0].sessionId
    }
  },
  { immediate: true },
)

/** 行徽章只表达故事生命周期（就绪/草稿），不再兼职「已选」——
    「已选」只属于卡头勾选计数（selectedStoryKeys）；行选中态由 .is-selected
    的行底 + 单选点表达，避免同屏同名不同义（走查 F4-3）。 */
/** 故事生命周期 → 中文 + 徽章档位（后端原样回 completed/pending/draft，
    此前直接透出英文，和「草稿」混在一列）。未知值兜底草稿，不裸透内部枚举。
    2026-10-31 四轮评审 R7：本徽章只表达故事**模板**生命周期（预置/草稿/就绪），
    不用运行态覆盖——运行态属于下方 RunStateBadge。
    2026-11-12：模板徽章只在没有 latestRun 时渲染；有运行后运行态徽章是唯一状态出口，
    否则 completed 故事会在同一行出现两个「已完成」。 */
function storyStatusMeta(s: StoryItem): { text: string; cls: string } {
  /* 故事模板生命周期与「这一行跑没跑过」不是一回事，同行并排就会念两遍同一个状态：
     没有 latestRun 时行尾已经写着「未运行」，再挂「待运行 / 就绪 / 已完成」都是同义词
     （2026-12-05 走查：同一个故事挂着绿色「✓ 已完成」和「未运行」）。
     这里只保留一条运行态说不出来的信息——故事本身生成失败。
     「已完成」是本章学习需求被真实学习推进过的记号，那种故事一定有 latestRun，
     由下方 RunStateBadge 唯一承载（判据见模板上的 v-if）。 */
  if (String(s.status || '') === 'failed') return { text: '生成失败', cls: 'mk-badge--bad' }
  return { text: '', cls: 'mk-badge--muted' }
}

/** 虚拟学习者域的生命周期文案（2026-12-01 术语收口）：
 *  同一状态在列表列/详情 hero/故事行必须是同一个词——running 统一「运行中」，
 *  空状态统一「未运行」；其余状态仍回到 statusText 单源。 */
function vlabRunLabel(status?: string | null): string {
  const st = String(status || '').toLowerCase()
  // created/queued 是目标/路径阶段还没翻 running 的同一段「在跑」，对运营不拆词
  if (st === 'running' || st === 'active' || st === 'created' || st === 'queued') return '运行中'
  if (!st) return '未运行'
  return statusText(st)
}

/** 阶段会话数摘要：只显示有数的段（「路径 0 · 教学 0」是零值噪声，无会话阶段不占位） */
function stageCountsText(s: StoryItem): string {
  const parts: string[] = []
  if ((s.goalCount || 0) > 0) parts.push(`目标 ${s.goalCount}`)
  if ((s.pathCount || 0) > 0) parts.push(`路径 ${s.pathCount}`)
  if ((s.learnCount || 0) > 0) parts.push(`教学 ${s.learnCount}`)
  return parts.join(' · ')
}

/** 高级诊断是否有内容（#73）：任一一格有值才渲染折叠区，空数据不占位 */
function hasStoryDiagnostics(s: StoryItem): boolean {
  return !!(
    s.misdiagnosis
    || s.hiddenDetails?.length
    || s.behaviorHooks?.length
    || (s.goalSeed && Object.keys(s.goalSeed).length)
    || (s.disclosurePlan && Object.keys(s.disclosurePlan).length)
  )
}

/** 故事级预算覆盖徽标文案（无覆盖返回空串） */
function storyBudgetBadge(s: StoryItem): string {
  const b = storyBudgetOf(s)
  if (!b) return ''
  const parts: string[] = []
  if (Number.isFinite(Number(b.maxRetriesPerStep))) parts.push(`单步 ${b.maxRetriesPerStep}`)
  if (Number.isFinite(Number(b.maxRetriesTotal))) parts.push(`总量 ${b.maxRetriesTotal}`)
  return parts.join(' · ')
}
function storyBudgetOf(s: StoryItem): Record<string, unknown> | null {
  const b = (s.raw?.budget || null) as unknown
  return b && typeof b === 'object' ? b as Record<string, unknown> : null
}

function formatRunResult(result: string) {
  const r = String(result || '').toLowerCase()
  // 非 running/created/… 的 goal* 值（如 goal_reached）单独给「Goal」
  if (r.includes('goal') && !['running', 'created', 'completed', 'failed', 'error', 'timeout'].includes(r)) return 'Goal'
  // 状态词一律走全局字典（单源）；字典未覆盖的值不直出英文枚举
  const t = statusText(r)
  return t === r || !t ? '—' : t
}

/**
 * 故事最新会话的合成生命周期状态（轴 A，供 RunStateBadge / RunStageBar 使用）
 * 合成规则：会话终态优先；runningCount>0 且 latestRun running → running；
 * 其余按 latestRun.status 原样（含 paused/failed/completed/abandoned）
 */
function storyRunState(s: StoryItem): string {
  const st = String(s.latestRun?.status || '').toLowerCase()
  /* 终态优先（2026-10-31 四轮评审：停机后被回收为已放弃的会话不得再标「已暂停」） */
  if (['completed', 'incomplete', 'failed', 'abandoned', 'paused', 'timeout', 'cancelled'].includes(st)) return st
  /* 2026-10-31 四轮评审 R1：会话未完结但自动驾驶已停机 = 已暂停——latestRun 自身不带
     stageResults，跨引用画像会话流水的停机 id 集（与列表页同判据） */
  if (s.latestRun?.sessionId && pausedSessionIds.value.has(s.latestRun.sessionId)) return 'paused'
  if ((s.runningCount || 0) > 0 && st === 'running') return 'running'
  if (st === 'running') return 'running'
  return st || 'created'
}

/** 会话流水的日期分组（组内保持时间倒序） */
interface RunDayGroup { key: string; title: string; tip: string; runs: RunItem[] }
/* —— 会话流水（运行 tab）：与故事池互补的两个轴
   故事池 = 按故事看（教材库存视角，卡片自带各故事的最近会话）；
   这里   = 按时间看（会话流水视角：全部会话按时间倒序、按日期分组），
   两个 tab 因此不再是同一数据的重复展示。 */
/* 2026-10-31 五轮评审 P9：筛选维度与隔壁故事池对齐——全部 / 进行中 / 已暂停 / 已完成 / 需关注，
   原「未完成」把已暂停混进终态桶，与故事池的「已暂停」独立胶囊不一致 */
const RUN_FILTERS = [
  { key: '', label: '全部' },
  { key: 'active', label: '进行中' },
  { key: 'paused', label: '已暂停' },
  { key: 'done', label: '已完成' },
  { key: 'bad', label: '需关注' },
] as const
const runsFilter = ref('')
function isRunActive(r: RunItem): boolean {
  /* 2026-10-31 四轮评审 R1：自动驾驶停机不算「进行中」（落「已暂停」桶，行内徽章同词） */
  if (r.paused && (r.result === 'running' || r.result === 'created')) return false
  return r.result === 'running' || r.result === 'created'
}
function isRunDone(r: RunItem): boolean {
  return r.tone === 'ok' || r.result === 'completed'
}
/** 展示态 = 已暂停（含自动驾驶停机折叠，见 runDisplayState） */
function isRunPaused(r: RunItem): boolean {
  return !isRunActive(r) && !isRunDone(r) && runDisplayState(r) === 'paused'
}
/** 需关注 = 系统失败 + 人为终止 + 超时等异常终态（与列表「异常」列同一关注面） */
function isRunBad(r: RunItem): boolean {
  const st = String(r.result || '').toLowerCase()
  return r.tone === 'bad' || ['failed', 'abandoned', 'timeout'].includes(st)
}
const runFilterOptions = computed(() =>
  RUN_FILTERS.map((f) => ({
    key: f.key,
    label: f.label,
    count: f.key === ''
      ? allRuns.value.length
      : f.key === 'active'
        ? allRuns.value.filter(isRunActive).length
        : f.key === 'paused'
          ? allRuns.value.filter(isRunPaused).length
          : f.key === 'done'
            ? allRuns.value.filter(isRunDone).length
            : allRuns.value.filter(isRunBad).length,
  }))
)
/** 时间倒序 + 筛选（与 runFilterOptions 同口径） */
const runRows = computed<RunItem[]>(() => {
  const rows = allRuns.value.slice().sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
  if (runsFilter.value === 'active') return rows.filter(isRunActive)
  if (runsFilter.value === 'paused') return rows.filter(isRunPaused)
  if (runsFilter.value === 'done') return rows.filter(isRunDone)
  if (runsFilter.value === 'bad') return rows.filter(isRunBad)
  return rows
})
/** 会话流水行内时刻 HH:mm（完整日期见日期分组头） */
/** 运行时长：秒 / 分 / 小时三档（278 分 46 秒 读不出是 4 小时 39 分） */
function fmtRunDuration(ms?: number): string {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return ''
  if (ms < 60000) return `${Math.max(1, Math.round(ms / 1000))} 秒`
  const totalMin = Math.round(ms / 60000)
  if (totalMin < 60) return `${totalMin} 分`
  const h = Math.floor(totalMin / 60)
  const m = totalMin % 60
  return m ? `${h} 小时 ${m} 分` : `${h} 小时`
}

/** 运行结果读数（任务 / 回合 / 时长）：空值不占位，全空返回 '' 让模板不渲染第二行 */
function runReadings(r: RunItem): string {
  const parts: string[] = []
  if (r.taskTotal && r.taskTotal > 0) parts.push(`任务 ${r.taskDone ?? 0}/${r.taskTotal}`)
  if (r.rounds && r.rounds > 0) parts.push(`${r.rounds} 次推进`)
  const dur = fmtRunDuration(r.durationMs)
  if (dur) parts.push(dur)
  return parts.join(' · ')
}

/** 读数悬停补充：当前任务（进行中）/ 完整时长口径 */
function runReadingsTitle(r: RunItem): string {
  const lines = [runReadings(r)]
  if (r.currentTask) lines.push(`当前任务：${r.currentTask}`)
  lines.push('时长 = 从开始到最后一次活动')
  /* 2026-10-31 三轮评审 P1：推进 = 自动驾驶步数，与消息条数/发言数不同义——
     此前「6 回合」撞上座舱「学习者发言 5」，同屏数不同名同 */
  lines.push('推进 = 自动驾驶推进步数，与消息条数不同义')
  return lines.filter(Boolean).join(String.fromCharCode(10))
}

function runHm(iso?: string): string {
  const d = iso ? new Date(iso) : null
  if (!d || Number.isNaN(d.getTime())) return '—'
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}`
}
/** 分组头：今天/昨天用相对词（悬停给绝对日期），更早的日期直接 `YYYY-MM-DD`，
 *  不再出 `11-10` 这类缺年份的写法（2026-11-11 全站时间口径）。 */
function dayLabelOf(iso?: string): { key: string; label: string; tip: string } {
  const d = iso ? new Date(iso) : null
  if (!d || Number.isNaN(d.getTime())) return { key: 'unknown', label: '时间未知', tip: '' }
  const p = (n: number) => String(n).padStart(2, '0')
  const full = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
  const now = new Date()
  if (full === `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`) return { key: full, label: '今天', tip: full }
  const yest = new Date(now)
  yest.setDate(now.getDate() - 1)
  if (full === `${yest.getFullYear()}-${p(yest.getMonth() + 1)}-${p(yest.getDate())}`) return { key: full, label: '昨天', tip: full }
  return { key: full, label: full, tip: full }
}
/** 按日期分组（今天/昨天/日期；组内保持时间倒序） */
const runDayGroups = computed<RunDayGroup[]>(() => {
  const groups: RunDayGroup[] = []
  for (const r of runRows.value) {
    const { key, label, tip } = dayLabelOf(r.createdAt)
    const last = groups[groups.length - 1]
    if (last && last.key === key) last.runs.push(r)
    else groups.push({ key, title: label, tip, runs: [r] })
  }
  return groups
})

/* ---- 头部「更多操作」⋯ 菜单（复用行内菜单模型：点击外部/Esc/方向键关闭，fixed 定位防裁切） ---- */
const { openMenu, toggleMenu, closeMenu, popStyle } = useRowMenu()

/* ---- 进行中会话的静默轮询刷新（setTimeout 链 + 并发守卫 + 指数退避） ---- */
const VLAB_POLL_MS = 30_000
const { start: startPolling, stop: stopPolling } = useSafePolling(
  async () => {
    const runningTotal = displayStories.value.reduce((n, s) => n + (s.runningCount || 0), 0)
    if (runningTotal > 0 && subPage.value?.id) await quietReload(subPage.value.id)
  },
  {
    interval: VLAB_POLL_MS,
    maxBackoff: 120000,
    circuitBreakerThreshold: 5,
    skipWhenHidden: true,
  }
)
watch(
  () => subPage.value?.id,
  (id) => {
    if (!id) {
      stopPolling()
      return
    }
    startPolling()
  },
  { immediate: true }
)

/** 静默重拉：走 loadDetail 的 quiet 模式（不清空视图，轮询不闪屏） */
async function quietReload(id: string) {
  await loadDetail(id, true)
}
</script>

<style scoped>
/* 学习日程卡头的运行下拉：卡头右组里的紧凑选择器，不铺满整行 */
.vp-timeline__select { display: inline-flex; width: 300px; max-width: 100%; }

/* 故事编辑弹窗：宽面板 + 问题知识分区（P2-2）；宽度随全站 .mk-modal__panel--wide token */
.vp-pk {
  display: grid;
  gap: var(--wf-space-2);
  padding: 12px 14px;
  border: 1px solid var(--mk-line);
  border-radius: var(--mk-radius-xl);
  background: var(--mk-surface-2);
}
.vp-pk > .mk-field__label { font-size: var(--mk-fs-micro); color: var(--mk-faint); font-weight: 700; }
.vp-pk .mk-field { margin-bottom: 0; }

/* 只覆写区块堆叠节拍；内边距跟随 .mk-page 的 --mk-page-pad-*（基础 20/20/48、
   紧凑 16/16/32、≥2000px 26/32/56）——此前写死 18/22/28 与 1100px 档 16px，
   逐档偏离 token，左右与顶栏 20px 竖线差 2px（审核 2026-10-06 低 [93]） */
.vp {
  gap: var(--wf-space-4);
}
/* 首次加载骨架（列表缓存尚未给出 d）：与 LearnerDetail 的 .ld-skel 同构 */
.vp-skel { display: grid; gap: var(--wf-space-4); }
/* 页头身份区走共享 MkDetailHero（与 LearnerDetail 同源）：52px 圆形头像，tone=learner
   紫色与列表 MkCellAvatar tone=virtual 同一语义色（2026-11-12 由页私有 .mk-entity 切换）。 */
.vp-top__level { font-size: var(--mk-fs-micro); color: var(--mk-faint); font-weight: 700; }
/* 页头主操作走 MkDetailHero 的 #actions（.mk-hero__actions） */
/* 生命周期状态徽章（vlab-controls 唯一语义：进行中/已暂停/已失败/已终止/已完成…）
   语气对齐原型 statusPill（.pill--ok/--warn/--bad/--mute）：tone 底 + currentColor 圆点 */
.vp-life {
  display: inline-flex;
  align-items: center;
  gap: var(--wf-space-1);
  padding: 2px 9px;
  border-radius: var(--mk-radius-sm);
  border: 1px solid transparent;
  background: var(--mk-surface-3);
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  color: var(--mk-muted);
  white-space: nowrap;
}
.vp-life__dot { width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
.vp-life--ok { background: var(--mk-green-bg); color: var(--mk-green); }
.vp-life--warn { background: var(--mk-amber-bg); color: var(--mk-amber); }
.vp-life--bad { background: var(--mk-red-bg); color: var(--mk-red); }
.vp-life--muted { background: var(--mk-surface-3); color: var(--mk-muted); }

/* 故事池空态（与全站空数据态同一语言） */
/* 身份区：长期倾向（随名字走，不再挤统计条） */
.vp-top__goal {
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  color: var(--mk-muted);
  background: var(--mk-surface-2);
  border: 1px solid var(--mk-line);
  border-radius: var(--mk-radius-sm);
  padding: 2px 10px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 420px;
}
/* 工作流指引 */

/* tabs 行右端常驻账号级 ⋯ 操作（页签本体是共享 MkSubTabs 下划线式）。
   与 LearnerDetail 的 .ld-tabbar 同构：页签吃掉剩余宽度，右组不换行挤压页签。 */
.vp-tabsrow { display: flex; flex-wrap: wrap; align-items: center; gap: 8px var(--wf-space-3); }
.vp-tabsrow :deep(.mk-subtabs) { flex: 1 1 auto; min-width: 0; }
/* 2026-12-06：右端 ⋯ 已撤（跨页动作归头卡），__actions/__ops 两条选择器随之删除 */
/* 内联空态已改用共享 .mk-empty--line（审核 2026-10-06 低 [97]）：原 .vp-none 私有基类删除 */

.vp-body { display: grid; gap: var(--wf-space-4); }

/* ===== 概览 pane（原型 renderVLearnerDetail index.html:2403-2482）=====
   版式对齐 LearnerDetail：左 2fr 主内容（闭环 + 读数），右 1fr 侧栏（下一步 + 最近运行）。
   页级读数条已撤（2026-11-12），loop（1708-1722）+ lsm（1723-1737）全部走 --mk-* token。 */

.vp-cardbody { padding: 4px 16px 16px; }
.vp-overview {
  display: grid;
  grid-template-columns: minmax(0, 2fr) minmax(0, 1fr);
  gap: var(--wf-space-4);
  align-items: start;
}
.vp-overview__main,
.vp-overview__side { display: grid; gap: var(--wf-space-4); align-content: start; min-width: 0; }
/* 画像页：人物背景通栏，画像字段与能力维度并排（同 LearnerDetail 的多列参数卡） */
.vp-profile-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--wf-space-4); align-items: stretch; }
/* 拉伸到同高后，卡内内容区也吃掉剩余高度：否则等高只体现在边框上，
   内容仍贴顶，短卡内部一大片空白、长卡把卡撑高——视觉上还是「长短腿」。 */
.vp-profile-grid > .mk-card { display: flex; flex-direction: column; }
.vp-profile-grid > .mk-card > :last-child { flex: 1 1 auto; }
/* 概览「下一步」：一句话 + 一颗动作，替掉原先只复读画像类型的空卡 */
.vp-next__body { display: grid; gap: var(--wf-space-2); justify-items: start; }
.vp-next__hint { margin: 0; color: var(--mk-muted); font-size: var(--mk-fs-body); line-height: 1.55; }
/* 画像页人物背景：先给「主测场景」这个可核对的事实，再读故事与倾向 */
.vp-profile-scene { display: flex; gap: var(--wf-space-2); align-items: baseline; }
.vp-profile-scene span { color: var(--mk-faint); font-size: var(--mk-fs-micro); }
.vp-profile-scene strong { color: var(--mk-ink); font-size: var(--mk-fs-body); font-weight: 600; }

/* 教学闭环条（复刻 Overview.vue 的 .loop，原型 loopStrip index.html:1708-1722）。
   概览左栏约 650px 时要放下 5 环：项可收缩（min-width:0）+ 小间距，
   避免固定 138px 把容器撑到 814px、压到右侧栏下面；实在放不下才横滚。 */
.loop { display: flex; align-items: stretch; gap: 6px; overflow-x: auto; padding: 4px 0; min-width: 0; }
.loop__arrow { display: grid; place-items: center; flex: none; color: var(--mk-faint); font-size: var(--mk-fs-emphasis); }
.loop__step {
  flex: 1 1 0; min-width: 0; display: grid; gap: var(--wf-space-1);
  padding: 10px 11px; border: 1px solid var(--mk-line);
  border-radius: var(--mk-radius-xl); background: var(--mk-surface);
}
.loop__step--active { border-color: var(--mk-blue); background: var(--mk-blue-bg); }
.loop__step--done { border-color: color-mix(in srgb, var(--mk-green) 34%, var(--mk-line)); }
.loop__step--alert { border-color: color-mix(in srgb, var(--mk-amber) 42%, var(--mk-line)); background: var(--mk-amber-bg); }
/* 零运行：待办环用虚线，与「已完成」的绿边区分开 */
.loop__step--idle { border-style: dashed; }
.loop__no { font-size: var(--mk-fs-micro); color: var(--mk-faint); }
.loop__name { font-weight: 700; font-size: var(--mk-fs-emphasis); color: var(--mk-ink); }
.loop__meta { font-size: var(--mk-fs-micro); color: var(--mk-muted); line-height: 1.45; overflow-wrap: anywhere; text-wrap: balance; }
.loop__val { font-variant-numeric: tabular-nums; font-weight: 700; color: var(--mk-ink); }

/* 概览「最近运行」：故事 + 终态徽章一行，读数第二行（文案与运行页签同源） */
.vp-lastrun { display: grid; gap: var(--wf-space-2); min-width: 0; }
.vp-lastrun__row { display: flex; align-items: center; gap: var(--wf-space-2); min-width: 0; }
.vp-lastrun__story {
  min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis;
  font-weight: 600; color: var(--mk-ink);
}
.vp-lastrun__row > .rs-badge { flex: none; }
.vp-lastrun__meta,
.vp-lastrun__task {
  overflow: hidden; white-space: nowrap; text-overflow: ellipsis;
  font-size: var(--mk-fs-micro);
}
.vp-lastrun__meta { color: var(--mk-muted); }
.vp-lastrun__task { color: var(--mk-faint); }
/* #45：座舱入口用 mk-link 的观感，但左对齐成第三行（不跟随右浮动） */
.vp-lastrun__cockpit { justify-self: start; font-size: var(--mk-fs-micro); }
/* 通过率 / 覆盖场景：页级读数条撤除后的落点，以细线与运行详情分档 */
.vp-lastrun__summary {
  margin: 4px 0 0;
  padding-top: 8px;
  border-top: 1px dashed var(--mk-line);
  color: var(--mk-faint);
  font-size: var(--mk-fs-micro);
  font-variant-numeric: tabular-nums;
}

/* 学习状态读数：4 列紧凑指标格（2026-12-01 走查）。
   原先每条一行超宽轨，4 条横条在宽屏拉成 4 条长线；收成与「学习总结」同档的 4 格，
   数值、参考带与细轨同格读完。 */
.lsm { display: grid; gap: var(--wf-space-2); }
.lsm--grid { grid-template-columns: repeat(4, minmax(0, 1fr)); }
.lsm__cell {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: baseline;
  gap: var(--wf-space-1) var(--wf-space-2);
  padding: 9px 10px;
  border: 1px solid var(--mk-line);
  border-radius: var(--mk-radius-lg);
  background: var(--mk-surface);
  min-width: 0;
}
.lsm__label { font-size: var(--mk-fs-micro); color: var(--mk-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.lsm__value { grid-row: 2; font-size: var(--mk-fs-emphasis); font-weight: 700; font-variant-numeric: tabular-nums; color: var(--mk-ink); }
.lsm__cell .mk-badge { grid-row: 1; justify-self: end; font-size: var(--mk-fs-micro); }
.lsm__track {
  grid-column: 1 / -1;
  display: block; height: 4px; border-radius: var(--mk-radius-pill);
  background: var(--mk-minibar-bg); overflow: hidden;
}
.lsm__track i { display: block; height: 100%; border-radius: var(--mk-radius-pill); background: var(--mk-blue); }
.lsm__track i[data-tone='ok'] { background: var(--mk-green); }
.lsm__track i[data-tone='warn'] { background: var(--mk-amber); }
.lsm__track i[data-tone='bad'] { background: var(--mk-red); }
@media (max-width: 1100px) {
  .lsm--grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}

/* 记忆池 4 列表（原型 VL_MEMORYPOOL 表 index.html:2434-2437）：强度＝mk-minibar，来源列次要文字色 */
.vp-tbl { width: 100%; table-layout: fixed; }
.vp-tbl th:nth-child(1) { width: 38%; }
.vp-tbl th:nth-child(2) { width: 28%; }
.vp-tbl th:nth-child(3) { width: 16%; }
.vp-tbl th:nth-child(4) { width: 18%; }
.vp-tbl td, .vp-tbl th { vertical-align: middle; }
.vp-td--strong { font-weight: 700; color: var(--mk-ink); }
.vp-td--sub { font-size: var(--mk-fs-micro); color: var(--mk-muted); }
.vp-meterrow { display: inline-flex; align-items: center; gap: var(--wf-space-2); min-width: 132px; }
.vp-meterrow .mk-minibar { width: 96px; flex: none; }
.vp-meterrow__val { font-size: var(--mk-fs-micro); color: var(--mk-muted); font-variant-numeric: tabular-nums; }

/* 头卡 ⋯：与同排 mk-btn 同高同框（默认 mk-menu__btn 是 28×28 的透明角标，
   放在页头动作区里比旁边的按钮矮一头）。 */
.vp-hero__more .mk-menu__btn {
  width: var(--mk-ctrl-h);
  height: var(--mk-ctrl-h);
  border-color: var(--mk-line);
  border-radius: var(--mk-radius-sm);
  color: var(--mk-muted);
}
.vp-hero__body {
  padding: 18px 20px 20px;
  display: grid;
  gap: var(--wf-space-4);
}
.vp-hero__story {
  margin: 0;
  color: var(--mk-muted);
  font-size: var(--mk-fs-body);
  line-height: 1.8;
}
/* 派生备注：操作元信息，比人物背景轻一档（小字 + 淡色），不抢正文 */
.vp-hero__notes {
  margin: 6px 0 0;
  color: var(--mk-faint);
  font-size: var(--mk-fs-micro);
  line-height: 1.6;
}
.vp-hero__notes-k { margin-right: 6px; color: var(--mk-muted); }
.vp-traits { display: flex; gap: var(--wf-space-2); flex-wrap: wrap; }
/* 特征标签（原型 .chip 词汇：胶囊描边 + surface 底 + muted 字） */
.vp-trait {
  padding: 4px 11px;
  border-radius: var(--mk-radius-sm);
  border: 1px solid var(--mk-line);
  background: var(--mk-surface);
  color: var(--mk-muted);
  font-size: var(--mk-fs-micro);
  font-weight: 600;
}
.vp-goal {
  display: grid;
  gap: var(--wf-space-1);
  padding: 12px 14px;
  border-radius: var(--mk-radius-xl);
  background: var(--mk-blue-bg);
}
.vp-goal span { font-size: var(--mk-fs-micro); color: var(--mk-faint); font-weight: 700; }
/* 2026-10-31 三轮评审 P3：蓝底蓝字读作超链接（「二战上岸」被当成可点）——
   静态陈述回归正文墨色，重点靠加粗与蓝底面板承载，不借链接色 */
.vp-goal strong { color: var(--mk-ink); font-size: var(--mk-fs-body); line-height: 1.45; }

/* 画像字段键值对（原型 dl.kv 词汇：96px 标签列网格、行间不画线、标签 12px muted、值常规字重；
   __row 以 display:contents 透传，模板不动） */
.vp-profile {
  --kv-label: 96px;
  display: grid;
  grid-template-columns: var(--kv-label) minmax(0, 1fr);
  gap: 8px var(--wf-space-3);
  align-items: baseline;
  padding: 14px 16px;
}
.vp-profile__row { display: contents; }
.vp-profile__row span { color: var(--mk-muted); font-size: var(--mk-fs-micro); }
.vp-profile__row strong { font-weight: 400; font-size: var(--mk-fs-body); line-height: 1.55; word-break: break-word; }

/* 运行预算卡片：4 字段网格 + 底部保存操作条。
   2026-12-01 宽屏走查：四个两位数/短值在 4K 下被拉成近 1000px 输入框，表单区收窄到 760px。 */
/* 预算面板：表单与「保存预算」同框，统一 720px 宽（2026-12-06 走查）——
   此前表单 max 760、页脚横跨整卡，保存按钮落在全宽最右侧，与输入区隔了半张卡。 */
.vp-budget-panel { max-width: 720px; }
/* 页脚不再铺一条只到 720px 的灰底横带：保存按钮贴着表单右缘，视觉上仍是同一块表单。 */
.vp-budget-panel .mk-card__foot {
  padding: 10px 18px;
  border-top: 0;
  background: transparent;
}
.vp-budget {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--wf-space-4) 18px;
  padding: 16px 18px;
}
/* 四个控件统一完整矩形框（2026-12-06：输入框与 block 下拉都走 --mk-field-h + 1px 描边，
   防空态/主题覆写回退成单条底边线）。 */
.vp-budget .mk-field__input,
.vp-budget .mk-select--block .mk-select__trigger {
  border: 1px solid var(--mk-line);
  border-radius: var(--mk-radius-sm);
  background: var(--mk-surface);
}
/* 窄屏两栏堆叠（与 LearnerDetail 1100px 断点同档）：主内容在前，侧栏在后 */
@media (max-width: 1100px) {
  .vp-overview { grid-template-columns: 1fr; }
  .vp-profile-grid { grid-template-columns: 1fr; }
}
@media (max-width: 700px) {
  .vp-budget { grid-template-columns: 1fr; }
}
/* .mk-card__foot 基础规则与暗色已提升为全局（见 shared.css）；此处仅保留本页的宽屏内边距档位 */

/* ===== 统一操作台（tabs 下一行；主动作 | 视图筛选 两段固定槽位；账号级 ⋯ 在 tabs 行右端） ===== */
.vp-toolbar {
  display: flex;
  align-items: center;
  gap: var(--wf-space-2);
  flex-wrap: wrap;
  padding: 8px 14px;
  background: var(--mk-surface);
  border: 1px solid var(--mk-line);
  border-radius: var(--mk-radius-xl);
}
.vp-toolbar__spacer { flex: 1 1 auto; min-width: 0; }
/* 批量条：全选与下面的行复选框同一条左基线（2026-12-01 走查） */
.vp-stories__bulk {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--wf-space-2);
  padding: 0 16px 10px;
}
/* 筛选 0 行：一行内联提示 + 复位链接 */
.vp-filter-empty { display: flex; align-items: center; flex-wrap: wrap; gap: var(--wf-space-2); }
/* ===== 故事池：列表（选中 → 运行目标；展开 → 详情区） ===== */
.vp-stories { display: grid; gap: 0; padding: 12px; }
/* 故事池状态过滤 chips（操作台「视图筛选」槽；对齐一级页 vl-filters） */
.vp-filters { display: flex; align-items: center; gap: var(--wf-space-1); flex-wrap: wrap; }
/* 计数继承胶囊文字色即可：原 opacity .75 在激活蓝底上只有 2.96:1，取消透明。 */
.vp-filter-count { font-weight: 700; margin-left: 2px; }

.vp-story {
  position: relative;
  display: grid;
  min-width: 0;
  border-top: 1px solid var(--mk-line);
}
.vp-story:first-child { border-top: 0; }

/* 列表行（#72）：整行点击已退役——行容器不再是可点元素（内嵌 checkbox/按钮，
   整行 pointer 光标是对「点了没反应」的假承诺）；入口收敛到标题格 */
.vp-story__row {
  display: flex;
  align-items: center;
  gap: var(--wf-space-3);
  padding: 12px 14px;
  min-width: 0;
  transition: background 0.12s ease;}
/* 行悬停中性底（原型 .tbl tbody tr:hover 词汇），选中才上蓝。
   选中态此前还画了一个 radio 圈，与左侧批量 checkbox 并排成「两个圆」；
   单选用标题可点 + 行底色表达，圆点撤除（2026-10-24 用户「故事池设计得太乱」）。 */
.vp-story__row:hover { background: var(--mk-hover-surface); }
/* 「当前故事」标记（2026-12-06 走查 P1 二次）：底色与蓝描边全部撤掉，只保留 2px
   左侧蓝轨——「正在看的这一条」是位置标记，「已勾选」是复选框，两种选态不再共用蓝色语言。
   唯一一条故事也不再自动选中（见 loadDetail 里的 selectedStoryId 处理）。 */
.vp-story.is-selected::before {
  content: '';
  position: absolute;
  inset-block: 8px;
  inset-inline-start: 0;
  width: 2px;
  border-radius: var(--mk-radius-xs);
  background: var(--mk-blue);
}
/* 多选 checkbox（对齐一级页批量操作） */
.vp-story__checkbox {
  width: 16px;
  height: 16px;
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}
.vp-story__checkbox input {
  width: 15px;
  height: 15px;
  accent-color: var(--mk-blue, var(--mk-blue-fill));
  cursor: pointer;
}
.vp-story-select-all {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
  cursor: pointer;
  white-space: nowrap;
}
.vp-story-select-all input { width: 14px; height: 14px; accent-color: var(--mk-blue, var(--mk-blue-fill)); cursor: pointer; }
/* 主区：标题行 + 简述 + 统计行 */
.vp-story__main {
  display: grid;
  gap: var(--wf-space-1);
  min-width: 0;
  flex: 1 1 auto;
}
.vp-story__meta {
  display: flex;
  align-items: center;
  gap: var(--wf-space-2);
  min-width: 0;
}
.vp-story__title {
  font-size: var(--mk-fs-body);
  font-weight: 800;
  line-height: 1.4;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  /* 标题格 = 该故事的入口（#72）：可点 + 键盘焦点环 */
  cursor: pointer;
  border-radius: var(--mk-radius-xs);
}
.vp-story__title:hover { color: var(--mk-blue-text); }
.vp-story__title:focus-visible { outline: 2px solid var(--mk-blue); outline-offset: 1px; }
.vp-story__budget-badge {
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  color: var(--mk-amber);
  background: var(--mk-amber-bg);
  border: 1px solid transparent;
  padding: 1px 8px;
  border-radius: var(--mk-radius-sm);
  flex-shrink: 0;
  white-space: nowrap;
}
/* 简述：单行截断，次要文字色 */
.vp-story__outline {
  margin: 0;
  /* 宽屏（2K/4K）下故事概述不再横跨整屏：76ch 是中文约 38 个字的扫读上限 */
  /* 76ch → 76em（ch 在中文下只有汉字的 0.58 倍，原值实际只放 44 字） */
  max-width: 76em;
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
  line-height: 1.5;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* 统计行：运行次数 / 阶段进度（中文术语）/ 最近结果 */
.vp-story__stats {
  display: flex;
  align-items: center;
  gap: var(--wf-space-3);
  flex-wrap: wrap;
  min-width: 0;
}
.vp-story__stats-item {
  font-size: var(--mk-fs-micro);
  color: var(--mk-faint);
  font-weight: 600;
  white-space: nowrap;
}
/* 统计项图标已撤（2026-10-14 用户质询「怎么会有 emoji」）：原 --runs/--stages 两个修饰类只为挂
   时钟 / 折线 emoji 前缀，而文案本身已写明「运行 N 次」与「会话进度」，前缀纯装饰。管理端不用
   emoji（判例 AchIcon：2026-09-14 摘除后端成就图标那批）；修饰类随之从模板摘掉，不留空类。 */
/* 最近结果占位：与运行次数/阶段计数同属统计行，不再 margin-left:auto 甩到最右
   （此前「未运行」浮在运行按钮旁，和左侧统计脱节）。 */
.vp-story__latest {
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  color: var(--mk-faint);
  white-space: nowrap;
  flex-shrink: 0;
}
/* 行内操作 */
.vp-story__ops {
  display: flex;
  align-items: center;
  gap: var(--wf-space-2);
  flex-shrink: 0;
}
.vp-story__ops .mk-link { font-size: var(--mk-fs-micro); }

/* V3 质量徽章样式已随裁判独立面移除（2026-09-27） */

/* 运行 tab：会话流水（按时间倒序 + 日期分组；轴与故事池互补） */
.vp-run-flow { display: grid; gap: var(--wf-space-4); padding: 12px; }
.vp-run-day { display: grid; gap: 0; }
.vp-run-day__label {
  font-size: var(--mk-fs-micro);
  font-weight: 800;
  letter-spacing: 0.06em;
  color: var(--mk-faint);
  padding: 2px 2px 6px;
}
/* 行内五列（时间 / 故事 / 状态 / 阶段 / 操作）只让「故事」吃余量。
   2026-12-10 对齐修复：原状态列与阶段列都写 auto、两条弹性列按行分摊，
   而行尾按钮数各不同（有/无「评审报告」），于是每行重新分配余量——
   状态徽章与阶段条逐行左右漂移。现在右侧三列宽度与单行内容脱钩：
   状态/操作按 micro 字级给下限，阶段条内容恒定，三个锚点每行同 x。 */
.vp-run-row {
  display: grid;
  grid-template-columns:
    52px minmax(0, 1fr)
    minmax(calc(5 * var(--mk-fs-micro) + 24px), max-content)
    max-content
    minmax(calc(8 * var(--mk-fs-micro) + 84px), max-content);
  align-items: center;
  gap: var(--wf-space-2);
  padding: 8px 10px;
  transition: background 0.12s ease;
}
/* 状态徽章是行网格的直接子项：列从 auto 改为定宽后，默认 stretch 会把色底拉满整格，
   这里显式贴左，徽章仍按内容收边。 */
.vp-run-row > .rs-badge { justify-self: start; }
.vp-run-row + .vp-run-row { border-top: 1px solid var(--mk-line); }
.vp-run-row:hover { background: var(--mk-hover-surface); }
.vp-run-row__time { font-size: var(--mk-fs-micro); color: var(--mk-faint); white-space: nowrap; }
/* 运行行主列：标题 + 结果读数两行（任务 / 回合 / 时长），窄屏由 ellipsis 兜住 */
.vp-run-row__main { display: grid; gap: 2px; min-width: 0; }
.vp-run-row__meta {
  font-size: var(--mk-fs-micro);
  color: var(--mk-faint);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.vp-run-row__story {
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  color: var(--mk-ink);
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* 操作组跟设计系统的操作列同口径右对齐（`.mk-actions`）：⋯ 恒在列尾，
   「评审报告」缺失时只让首按钮右移，不在两个按钮之间留空槽。 */
.vp-run-row__ops { display: flex; align-items: center; justify-content: flex-end; gap: var(--wf-space-3); }
.vp-run-row__ops .mk-link { font-size: var(--mk-fs-micro); }
/* 行尾 ⋯：删除不再裸露 */
.vp-run-more { position: relative; }
.vp-run-more__btn {
  list-style: none;
  width: 22px;
  height: 22px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--mk-radius-sm);
  color: var(--mk-muted);
  cursor: pointer;
  font-size: var(--mk-fs-emphasis);
  line-height: 1;
}
.vp-run-more__btn::-webkit-details-marker { display: none; }
.vp-run-more__btn:hover { background: var(--mk-hover-surface); color: var(--mk-ink); }
.vp-run-more__pop {
  position: absolute;
  right: 0;
  top: calc(100% + 4px);
  z-index: 5;
  min-width: 88px;
  padding: 4px;
  border: 1px solid var(--mk-line);
  border-radius: var(--mk-radius-sm);
  background: var(--mk-surface);
  box-shadow: var(--mk-shadow-pop);
}
.vp-run-more__pop .mk-link { display: block; padding: 4px 6px; text-align: left; }

/* 降级提示条已改用共享 .mk-alert--row（审核 2026-10-06 低 [97]）：原 .vp-fallback
   私有实现（含硬编码 rgba 边框）删除 */

/* ===== 生成故事弹窗（样本 / 方向 / 数量） ===== */
.vp-gen__intro {
  margin: 0;
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
  line-height: 1.6;
}
.vp-gen__group { display: grid; gap: var(--wf-space-2); }
.vp-gen__cards {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--wf-space-2);
}
.vp-gen__card {
  display: grid;
  gap: var(--wf-space-1);
  text-align: left;
  padding: 10px 12px;
  border: 1px solid var(--mk-line);
  border-radius: var(--mk-radius-md);
  background: var(--mk-surface);
  color: var(--mk-ink);
  font: inherit;
  cursor: pointer;
  transition: border-color 0.14s ease, background 0.14s ease;
}
.vp-gen__card:hover { border-color: var(--mk-blue); }
.vp-gen__card:focus-visible { outline: none; box-shadow: var(--mk-focus-ring); }
.vp-gen__card.is-active {
  border-color: var(--mk-blue);
  background: var(--mk-blue-bg);
}
.vp-gen__card strong { font-size: var(--mk-fs-body); }
.vp-gen__card span {
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
  line-height: 1.5;
}
@media (max-width: 560px) {
  .vp-gen__cards { grid-template-columns: 1fr; }
}

/* ===== 场景诊断弹窗（原故事行内折叠区迁出） ===== */
.vp-diag {
  display: grid;
  gap: var(--wf-space-2);
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
  line-height: 1.6;
}
.vp-diag p { margin: 0; }
.vp-diag b { margin-right: 6px; color: var(--mk-ink); }
.vp-diag__raw > summary {
  cursor: pointer;
  color: var(--mk-faint);
  font-weight: 600;
  width: fit-content;
}
.vp-diag__raw pre {
  margin: 6px 0 0;
  padding: 8px 10px;
  border: 1px solid var(--mk-line);
  border-radius: var(--mk-radius-sm);
  background: var(--mk-surface-2);
  font-family: var(--mk-mono);
  font-size: var(--mk-fs-micro);
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 220px;
  overflow: auto;
}


/* ========== 大屏/4K 适配（全站 mk 体系档位：≥2000px 字号放大；zoom 档 ≥2800px→1.15、≥3600px→1.3） ========== */
@media (min-width: 2000px) {
  .vp-top__level { font-size: var(--mk-fs-micro); }
  .vp-hero__story { font-size: var(--mk-fs-emphasis); }
  .vp-trait { font-size: var(--mk-fs-body); }
  .vp-goal span { font-size: var(--mk-fs-micro); }
  .vp-goal strong { font-size: var(--mk-fs-emphasis); }
  .vp-story__title { font-size: var(--mk-fs-body); }
  .vp-story__outline { font-size: var(--mk-fs-micro); }
  .vp-story__stats-item { font-size: var(--mk-fs-micro); }
  .vp-story__latest { font-size: var(--mk-fs-micro); }
  .vp-trait { padding: 5px 13px; }
  .vp-goal { padding: 14px 16px; }
  .vp-profile { --kv-label: 112px; padding: 16px 18px; }
  .vp-budget { gap: 16px 21px; padding: 19px 21px; }
  .mk-card__foot { padding: 12px 21px; }
  .vp-stories { gap: var(--wf-space-2); padding: 14px; }
  .vp-story__row { padding: 10px 16px; }
  .vp-run-row { padding: 11px 14px; }
  .vp-run-flow { padding: 14px; }
}
@media (min-width: 2800px) {
  /* zoom 1.15 档：字号升到 2800 级（17px 级） */
  .vp-top__level { font-size: var(--mk-fs-micro); }
  .vp-hero__story { font-size: var(--mk-fs-emphasis); }
  .vp-trait { font-size: var(--mk-fs-body); }
  .vp-goal span { font-size: var(--mk-fs-micro); }
  .vp-goal strong { font-size: var(--mk-fs-emphasis); }
  .vp-story__title { font-size: var(--mk-fs-body); }
  .vp-story__outline { font-size: var(--mk-fs-micro); }
  .vp-story__stats-item { font-size: var(--mk-fs-micro); }
  .vp-story__latest { font-size: var(--mk-fs-micro); }
  .vp-trait { padding: 6px 15px; }
  .vp-goal { padding: 16px 19px; }
  .vp-profile { --kv-label: 128px; padding: 18px 21px; }
  .vp-budget { gap: 19px 24px; padding: 22px 24px; }
  .mk-card__foot { padding: 14px 24px; }
  .vp-stories { gap: var(--wf-space-3); padding: 16px; }
  .vp-story__row { padding: 12px 20px; }
  .vp-run-row { padding: 13px 16px; }
}
@media (min-width: 3600px) {
  /* zoom 1.3 档：4K 屏幕字号继续放大（≈2800 档的 1.17×，对齐 19-20px 级） */
  .vp-top__level { font-size: var(--mk-fs-emphasis); }
  .vp-hero__story { font-size: calc(var(--mk-fs-body) * 1.25); }
  .vp-trait { font-size: var(--mk-fs-emphasis); }
  .vp-goal span { font-size: var(--mk-fs-emphasis); }
  .vp-goal strong { font-size: calc(var(--mk-fs-body) * 1.25); }
  .vp-story__title { font-size: var(--mk-fs-emphasis); }
  .vp-story__outline { font-size: var(--mk-fs-emphasis); }
  .vp-story__stats-item { font-size: var(--mk-fs-emphasis); }
  .vp-story__latest { font-size: var(--mk-fs-body); }
  .vp-trait { padding: 7px 18px; }
  .vp-goal { padding: 19px 22px; }
  .vp-profile { --kv-label: 152px; padding: 21px 25px; }
  .vp-profile__row strong { font-size: var(--mk-fs-emphasis); }
  .vp-budget { gap: 22px 28px; padding: 26px 28px; }
  .mk-card__foot { padding: 16px 28px; }
  .vp-stories { gap: var(--wf-space-3); padding: 19px; }
  .vp-story__row { padding: 15px 24px; }
  .vp-run-row { padding: 15px 19px; }
}

/* ===== 记忆池 ===== */
.vp-memory__group {
  padding: 4px 18px 18px;
}
.vp-memory__group-head {
  display: flex;
  align-items: baseline;
  gap: var(--wf-space-2);
  margin-bottom: 10px;
}
.vp-memory__group-title {
  margin: 0;
  font-size: var(--mk-fs-body);
  font-weight: 700;
  color: var(--mk-ink);
}
.vp-memory__curve-legend {
  display: flex;
  flex-wrap: wrap;
  gap: var(--wf-space-2) var(--wf-space-4);
  margin-bottom: 10px;
}
.vp-memory__curve-legend-item {
  display: inline-flex;
  align-items: center;
  gap: var(--wf-space-1);
  font-size: var(--mk-fs-micro);
  min-width: 0;
}
.vp-memory__curve-dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  flex-shrink: 0;
}
.vp-memory__curve-name {
  font-weight: 700;
  color: var(--mk-ink);
  max-width: 180px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.vp-memory__curve-now {
  color: var(--mk-faint);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.vp-memory__curve-now.is-due { color: var(--mk-amber); font-weight: 700; }
/* 记忆池口径披露（#76）：表内行数 ≠ 卡头四桶合计时说明差别 */
.vp-memory__pool-note {
  margin: 8px 0 0;
  padding: 0 18px;
  font-size: var(--mk-fs-micro);
  color: var(--mk-faint);
  line-height: 1.6;
}
.vp-memory__completed {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--wf-space-2);
}
@media (max-width: 1100px) {
  .vp-memory__completed { grid-template-columns: 1fr; }
}
.vp-memory__completed-item {
  display: flex;
  align-items: flex-start;
  gap: var(--wf-space-2);
  padding: 10px 12px;
  border: 1px solid var(--mk-line);
  border-radius: var(--mk-radius-xl);
  background: var(--mk-surface);
}
.vp-memory__completed-dot {
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: var(--mk-green-bg);
  color: var(--mk-green);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: var(--mk-fs-micro);
  font-weight: 800;
  flex-shrink: 0;
  margin-top: 2px;
}
.vp-memory__completed-body {
  display: grid;
  gap: 3px;
  min-width: 0;
}
.vp-memory__completed-body strong { font-size: var(--mk-fs-body); color: var(--mk-ink); }
.vp-memory__deliverable {
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
}
.vp-memory__delta {
  font-size: var(--mk-fs-micro);
  color: var(--mk-faint);
}

/* ================= 暗色模式（D1 补完）：虚拟画像页 ================= */
html[data-theme='dark'] {
  /* （原 .vp-top/.vp-tab/.vp-tab.is-active 死选择器已删：模板用的是 vp-tabsrow/vp-tabs/vp-tab__count，
     这三条从未命中任何元素）
     （chip/标签/徽章/kv/记忆统计/完成项等已 token 化：--mk-surface/-line/-green-bg 等随主题自适应，
     原逐一覆写已随之删除。）
     2026-12-06：原这里把 is-selected 又铺回蓝底蓝框——深色主题下「复选框没勾、整条发蓝」
     就是从这里来的；选中态现只由左侧 2px 蓝轨表达，无需暗色覆写。 */
}
</style>
