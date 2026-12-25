<template>
  <div class="dash v2-page">
    <V2Nav />

    <!-- dash--empty：新手态（无任何路径）的语义钩子；两栏等高在 ≥1024 档对所有状态生效。 -->
    <main class="dash__main" :class="{ 'dash--empty': pageState === 'empty' }">
      <!-- 问候栏：日期行 + 页面名（2026-11-29 用户定稿）。
           页头不再把服务端 headline（常是单门课的阶段名）当整页主标题——同一个页面上
           会和「今日行动」「进行中路径」把同一门课强调多遍；这里只做标准页名，
           具体学什么收进「今日行动」卡片。 -->
      <div v-if="!loadError" class="greet">
        <!-- 眉题行（2026-11-29 定稿）：只留日期。原先右上角挂「状态」与「连续 N 天」
             两颗彩色胶囊，与整页灰白+主蓝的克制配色相比反而成了视觉噪点：
             连续天数并进「近 7 天节奏」汇总行，状态收成卡片底部的浅灰文字链接。 -->
        <div class="greet__eyebrow">
          <span class="greet__date">{{ dateText }}</span>
        </div>
        <div class="greet__main">
          <!-- P3-39（设计评审）：视觉主标题原是无语义 strong，h1 挂在今日行动卡 14px 任务标题上
               （大纲与视觉权重倒挂）——页头升 h1（读屏大纲恢复页面结构）。
               2026-11-29 用户定稿：主标题固定为「学习台」，不再用服务端 headline
               （它常是单门课的阶段名，会和行动卡/路径条把同一门课强调三遍）。 -->
          <h1 class="greet__headline">学习台</h1>
        </div>
      </div>

      <!-- AI 提示条（warningCopy/paceHint 回填，按状态分级）：Sparkles 紫标注=AI 生成，全站 AI 要素统一语言 -->
      <div v-if="!loadError && tipText && !tipDismissed" class="tip" :class="`tip--${tipTone}`">
        <span class="tip__icon">
          <Sparkles :size="15" :stroke-width="1.75" />
        </span>
        <p>{{ tipText }}</p>
        <button type="button" class="tip__close" title="知道了" @click="tipDismissed = true">×</button>
      </div>

      <!-- 加载 -->
      <div v-if="loading" class="dash__loading">
        <SkeletonLoader variant="dashboard" />
      </div>

      <!-- 整页加载失败：整屏终态（原型 wf-error 形态，走统一结果组件，与 paths 页同一用法） -->
      <V2ResultState
        v-else-if="loadError"
        tone="error"
        title="学习台加载失败"
        :description="loadErrorDescription"
        action-text="重试"
        @action="loadAll"
      />

      <template v-else>
        <!-- 主区左栏：今日行动 + 路径进度 + 今日安排（2026-11-06 双栏重构：
             原来「今日行动」独占 2 等分栅格的一格、右半屏空着；现在左栏整栈放 60%，
             右栏 40% 放「近 7 天节奏」，PC 首屏一屏读完「近 7 天节奏」。 -->
        <div class="dash__left">
          <!-- 进行中：今日行动卡 -->
          <section v-if="pageState === 'active'" class="card action">
              <!-- 阶段标签挪到 head 右侧单行（原型 wf-action__tag）；「来自路径」是 Vue 多出的
                   出处说明，仍留在 eyebrow 左侧、排不下时省略 -->
              <div class="action__eyebrow">
                <span>今日行动</span>
                <span class="action__from">来自路径「{{ primaryPath?.title }}」</span>
                <span class="action__tag">{{ actionTag }}</span>
              </div>
              <h2 class="action__title">{{ actionTitle }}</h2>
              <p v-if="actionDesc" class="action__desc action__desc--task">{{ actionDesc }}</p>
              <p v-if="actionReason && !tipVisible" class="action__reason">
                <Sparkles :size="13" :stroke-width="1.75" />
                <span>{{ actionReason }}</span>
              </p>
              <!-- 课前复习提醒（2026-11-29 用户定稿）：原「今日安排」独立成卡，
                   文案自己写着「不用额外安排」，还让左右两栏底边不齐；现在收成
                   行动卡内一行轻量提示，不占独立入口、不架第二张卡。 -->
              <p v-if="todayTask && reviewHint" class="action__review">
                <BookOpen :size="13" :stroke-width="1.75" aria-hidden="true" />
                <span>{{ reviewHint }}</span>
              </p>
              <!-- 2026-11-25 去时间化：这里原先用任务估算分钟做「今日目标 25 分钟」，
                   把生成期的猜测变成用户当天的硬目标。现在只报真实已学分钟，
                   进度条改按今日任务状态（未开始/进行中/已完成），不再有假目标。 -->
              <div class="action__foot">
                <div class="action__today">
                  <!-- 2026-12-20 P1：今日任务只给离散三态（未开始/进行中/已完成）的带标状态签+真实已学分钟。
                       此前 in_progress 画 50% 蓝条、下方又写「整体 N%」（路径总进度），两条同色读数
                       无标签、同屏并排，用户把 50% 蓝条当成路径完成度，与「整体 0%」当面打架。
                       没有今日目标/分母就不画百分比填充条；路径完成度只由底栏「路径总进度 N%」承担。 -->
                  <span
                    v-if="todayTask"
                    class="action__today-state"
                    :class="`action__today-state--${todayTaskStateKey}`"
                    :aria-label="`今日任务状态：${todayTaskStateLabel}`"
                  >今日任务 · {{ todayTaskStateLabel }}</span>
                  <span :title="todayProgressTitle">{{ todayProgressText }}</span>
                </div>
                <!-- 调控提醒位（2026-09-27）：有待确认的调整建议时在行动卡就地露头，
                     不用进学习状态页才能发现；点击进入该页调控区处理 -->
                <router-link v-if="pendingControl" to="/learning-state" class="action__control">
                  <svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path fill="currentColor" d="M12 2 1 21h22L12 2zm0 6 7 12H5l7-12zm-1 4v3h2v-3h-2zm0 4v2h2v-2h-2z"/></svg>
                  <span class="action__control-text">AI 建议调整「{{ pendingControl.pathTitle || primaryPath?.title || '当前路径' }}」的后续安排</span>
                  <b>去处理</b>
                </router-link>
                <div class="action__actions">
                  <!-- 主 CTA 独大（2026-09-27 信噪比重设计）：学习台的职责是分发「现在做什么」，
                       导览出口（学习状态/成就/全部路径）各有导航与快捷入口，不再挤主 CTA 的位置 -->
                  <template v-if="skillActions.length">
                    <router-link :to="skillActions[0].to" class="btn-primary">
                      <svg viewBox="0 0 24 24" width="14" height="14"><path fill="currentColor" d="M8 5v14l11-7z"/></svg>
                      {{ skillActions[0].label }}
                    </router-link>
                  </template>
                  <template v-else>
                    <button v-if="todayTask" type="button" class="btn-primary" @click="goLearn">
                      <svg viewBox="0 0 24 24" width="14" height="14"><path fill="currentColor" d="M8 5v14l11-7z"/></svg>
                      {{ todayTaskStatus === 'in_progress' ? '继续学习' : '开始学习' }}
                    </button>
                    <router-link v-else :to="allPathDone ? '/user/learning-history' : '/learning-paths'" class="btn-primary">{{ allPathDone ? '查看学习记录' : '查看全部路径' }}</router-link>
                  </template>
                </div>
              </div>
              <!-- 路径归属（2026-11-05 屏效比）：原独立的右栏路径进度卡（含标题/阶段/进度/详情链）
                   与行动卡讲的是同一条路径同一阶段，合并为行动卡底部一条分隔栏。
                   2026-11-24：路径名已在卡头「来自路径」出现，底栏不再复读，只留进度与详情入口。 -->
              <div v-if="primaryPath" class="action__path">
                <span class="action__path-pct">路径总进度 {{ primaryPath.percent }}%</span>
                <router-link :to="`/learning-path/${primaryPath.id}`" class="action__path-link">路径详情 ›</router-link>
              </div>
          </section>

          <!-- 隔日小测：延迟保持探针的到期题。折叠入口 + 一次一题 + 来源课程，避免把周节奏栏拉出空洞。 -->
          <RetentionProbeCard v-if="pageState !== 'attention'" />

          <!-- 路径读取失败：与「真的没有路径」分开呈现。旧实现把失败读成空态，
               有路径的用户会看到新手引导卡，误以为自己还没规划过。 -->
          <section v-if="!primaryPath && sourceFailed.paths" class="card action action--alert" role="alert">
            <div class="action__eyebrow action__eyebrow--alert">
              <span>数据读取失败</span>
            </div>
            <h2 class="action__title">学习路径暂时没读到</h2>
            <p class="action__desc">稍后重试即可，已保存的目标与进度不会丢。</p>
            <div class="action__footer">
              <button type="button" class="btn-primary" @click="loadAll">重试</button>
              <router-link to="/learning-paths" class="link-muted">去学习路径页看看</router-link>
            </div>
          </section>

          <section v-if="pageState === 'attention'" class="card action action--alert">
            <div class="action__eyebrow action__eyebrow--alert">
              <span>需要先处理</span>
              <span class="action__from">路径「{{ primaryPath?.title }}」</span>
            </div>
            <h2 class="action__title">{{ retryCopy.title }}</h2>
            <p class="action__desc">{{ retryCopy.reason }}</p>
            <div class="action__footer">
              <button type="button" class="btn-primary" :disabled="retrying" :class="{ 'btn-primary--off': retrying }" @click="doRetry">
                <span v-if="retrying" class="spinner spinner--sm"></span>
                {{ retrying ? retryCopy.pending : retryCopy.action }}
              </button>
              <router-link :to="`/learning-path/${primaryPath?.id}`" class="btn-ghost">查看详情</router-link>
              <router-link to="/goal-conversation" class="link-muted">先修改目标</router-link>
            </div>
          </section>

          <!-- 生成中：等待态（区别于失败红卡，禁用重试）。
               状态只在标题讲一次：原眉标「路径生成中」+ 标题「路径正在生成」+ 青色 tag「正在生成」
               是三处同义（2026-10-29 全站副文审计）；眉标只留来源路径。 -->
          <section v-if="pageState === 'generating'" class="card action action--gen">
            <div class="action__eyebrow">
              <span class="action__from">来自路径「{{ primaryPath?.title }}」</span>
            </div>
            <h2 class="action__title">路径正在生成，稍等一下</h2>
            <!-- 生成期只有一颗禁用态按钮，用户不知道「等多久 / 要不要守在这」。
                 删掉原句「生成完成后，这里会直接出现今日行动」（是在讲渲染流程）后，
                 补一句真实的期望管理——不是机制解说，是「你可以先走」。 -->
            <p class="action__desc">可以先去别处，生成好再回来。</p>
            <div class="action__footer">
              <span class="btn-primary btn-primary--off" title="路径生成中，暂不可重试">
                <span class="spinner spinner--sm"></span>
                正在生成…
              </span>
              <router-link :to="`/learning-path/${primaryPath?.id}`" class="btn-ghost">查看详情</router-link>
              <router-link to="/learning-paths" class="link-muted">查看全部路径</router-link>
            </div>
          </section>

          <!-- 新手态：引导卡（占满双列——原右侧「还没有学习路径」占位卡与这里同屏
               说两遍同一件事，走查 2026-09-27 冗余项，合并为一处，行动留给本卡）。
               只在「路径接口成功且确实 0 条」时出现：读取失败走上方失败卡。 -->
          <section v-if="pageState === 'empty' && !sourceFailed.paths" class="card action action--empty">
            <!-- 图标盘与标题同行（2026-11-07 用户走查 图3/图4）：原 66px 图标盘独占一整行，
                 右侧 90% 全空，卡片顶部白吃 64px。收到 40px 挪到标题左侧，与「标题 + 副标题」
                 组成一行（flex items-center gap-3 那一档）。 -->
            <div class="action__head">
              <span class="action__art" aria-hidden="true"><Box :size="20" :stroke-width="1.7" /></span>
              <div class="action__head-text">
                <h2 class="action__title">先说说想解决的事</h2>
                <p class="action__desc">{{ guidanceEmptyText }}</p>
              </div>
            </div>
            <!-- R14：示例目标必须「一眼可点」——带边框浅蓝底的芯片 + 圆形箭头 + 「点一个示例试试」说明；
                 底层仍是原生 <a href="/goal-conversation?seed=...">（新标签/中键可用），不是 JS 假按钮。 -->
            <div class="action__examples" role="group" aria-labelledby="dash-examples-label">
              <p id="dash-examples-label" class="action__examples-label">试试这些：</p>
              <div class="action__examples-list">
                <router-link v-for="e in examples" :key="e.text" :to="{ path: '/goal-conversation', query: { seed: e.seed } }" class="example">
                  <span class="example__text">{{ e.text }}</span>
                  <span class="example__go" aria-hidden="true"><ArrowRight :size="13" :stroke-width="2.4" /></span>
                </router-link>
              </div>
            </div>
            <!-- 2026-12-22 R13：有「上次规划」本地记录时，空态卡给回访入口——不再让已有
                 会话的用户只看到全新引导（/goal-conversation 的最近会话/恢复卡同源）。
                 只在 empty 态出现，已有路径的行动/生成/异常态布局与信息不变。 -->
            <router-link
              v-if="recentGoal"
              :to="{ name: 'V2GoalConversation', params: { conversationId: recentGoal.id } }"
              class="action__resume"
              :aria-label="`上次规划：${recentGoal.preview}，继续规划`"
            >
              <span class="action__resume-tag">上次规划</span>
              <span class="action__resume-text">{{ recentGoal.preview }}</span>
              <span class="action__resume-go" aria-hidden="true">继续规划 ›</span>
            </router-link>
            <div class="action__footer">
              <router-link to="/goal-conversation" class="btn-primary">开始规划</router-link>
            </div>
          </section>

          <!-- 路径进度条卡（2026-09-27 信噪比重设计）：5 阶段全量标题是路径详情页的内容，
               学习台只保留「当前位置 + 一句话 + 去向」；阶段全量列表与预估投入见详情页 -->
          <!-- 路径进度条卡已并入行动卡页脚（2026-11-05 屏效比）：两卡同讲一条路径同一阶段，
               合并后移动端省一整张卡；此 aside 仅保留给「无今日任务」等边界场景 -->
          <aside v-if="primaryPath && pageState !== 'active'" class="card path">
            <div class="path__head">
              <div class="path__title">
                <strong>{{ primaryPath.title }}</strong>
                <span class="path__sub">{{ pathStageSummary }}</span>
              </div>
              <span class="badge" :class="pathBadge.cls">{{ pathBadge.text }}</span>
            </div>
            <div class="path__foot">
              <div class="path__progress"><i :style="{ width: primaryPath.percent + '%' }"></i></div>
              <div class="path__nums">
                <span class="path__nums-pct">路径总进度 {{ primaryPath.percent }}%</span>
                <span v-if="currentStageNote" class="path__nums-note">{{ currentStageNote }}</span>
              </div>
              <router-link :to="`/learning-path/${primaryPath.id}`" class="path__detail-link">路径详情 ›</router-link>
            </div>
          </aside>
        </div>

        <!-- 快捷入口整块移除（2026-09-27 信噪比重设计）：学习状态/全部路径/成就
             三项与主导航重复（学习状态、学习路径在导航条；成就在个人中心），
             且每个数字在各自页面重复展示。学习台的信息职责回归「今天做什么」。 -->

        <!-- 学习节奏常显（2026-09-27）：信噪比重设计后主区已收敛，折叠开关失去存在
             意义——藏内容的成本（一次点击+预期管理）高于滚动成本，近 7 天节奏直接展开。 -->
        <section class="card week">
            <div class="card-head">
              <strong>{{ RECENT_WINDOW_LABEL }}节奏</strong>
              <!-- 全页唯一的历史入口（2026-11-29 定稿）：日期格与这里都只做
                   「跳去学习历史」，归档本身只在个人中心维护。 -->
              <router-link to="/user/learning-history" class="link-muted">全部历史 ›</router-link>
            </div>
            <div v-if="sourceFailed.week" class="dash__source-fail" role="alert">学习记录加载失败，节奏暂不可用。<button type="button" class="dash__source-retry" @click="loadAll">重试</button></div>
            <!-- 7 天打卡条常驻（2026-11-07 用户走查 图3/图4）：原先 0 分钟时整条日历被
                 换成「完成第一次学习后，这里会显示每日时长」的虚线空框——今天依然是
                 11月7日周六，把日历藏起来只让首页像个没数据的毛坯房，还让 PC 双栏的
                 左卡高、右卡矮、底边不齐。现在永远渲染真实日历：无记录的日子显示「—」，
                 今天显示「今天」并带蓝色描边，一眼就能看出「这一格是今天」。 -->
            <!-- 边界（2026-11-29 用户定稿）：「行动归学习台、归档归学习历史」。
                 学习台只留 7 天横条，不再展开整月；整月热力、按日流水都在个人中心
                 「学习历史」一处维护。点日期直接带 ?date= 跳过去。 -->
            <div v-else class="cal">
              <div class="cal__wks" aria-hidden="true">
                <span v-for="d in weekCells" :key="d.date">{{ d.label }}</span>
              </div>
              <div class="cal__grid">
                <button
                  v-for="d in weekCells"
                  :key="d.date"
                  type="button"
                  class="cal__cell"
                  :class="[`cal__cell--h${d.level}`, { 'cal__cell--today': d.isToday }]"
                  :title="dayCellTitle(d)"
                  :aria-label="dayCellTitle(d)"
                  @click="openDayHistory(d.date)"
                ><b>{{ d.dayNum }}</b><span class="cal__min">{{ d.minutes ? d.minutes + '分' : (d.isToday ? '今天' : '—') }}</span></button>
              </div>
            </div>
            <!-- 节奏汇总（2026-11-29 定稿）：连续天数从页头胶囊并进来，与近 7 天分钟、
                 有学习天数同一行；三项都是同一组节奏指标，不再拆两颗彩色胶囊。 -->
            <div v-if="(hasAnyMinutes || streakDays > 0) && !sourceFailed.week" class="week__stats">
              <template v-if="hasAnyMinutes">
                <!-- C-07（2026-12-18 文案去重）：窗口词已在卡题「近 7 天节奏」，读数不再重复前缀。 -->
                <span><b>{{ weekTotalParts.value }}</b> {{ weekTotalParts.unit }}</span>
                <span><b>{{ weekActiveDays }}</b> 天有学习</span>
              </template>
              <span v-if="streakDays > 0">连续 <b>{{ streakDays }}</b> 天</span>
            </div>
            <div v-if="!sourceFailed.week && ((streakNote && streakDays === 0) || nearestAchievement)" class="week__notes">
              <p v-if="streakNote && streakDays === 0" class="week__note">
                <span>{{ streakNote }}</span>
              </p>
              <router-link
                v-if="nearestAchievement"
                to="/user/achievements"
                class="week__note week__note--achv week__note--link"
                :aria-label="`查看成就「${nearestAchievement.name}」`"
              >
                <Medal :size="14" :stroke-width="1.75" aria-hidden="true" />
                <span class="week__note-text">成就「{{ nearestAchievement.name }}」<template v-if="nearestAchievement.achieved">即将解锁</template><template v-else><span v-if="nearestAchievement.goal" class="week__note-goal">{{ nearestAchievement.goal }}</span><span class="week__note-progress">{{ nearestAchievement.progress }}</span></template></span>
              </router-link>
            </div>
            <!-- 状态正常时不挂牌强调（导航已有「学习状态」）：只留一行浅灰文字链，
                 既是弱入口也把右卡底部的留白填满；疲劳过高/建议减量时由上方通栏承接。 -->
            <router-link
              v-if="stateTag"
              to="/learning-state"
              class="week__state"
              :title="`查看学习状态：${stateTag.label}`"
            >当前状态：{{ stateTag.label }} ›</router-link>
          </section>

        <!-- 进行中路径（2026-11-29 用户定稿）：顶层只留「今日行动 + 近 7 天节奏」两卡，
             多条并行路径收进底部全宽 3 列条；每条直接进各自当前任务。 -->
        <section v-if="pathRail.length > 1" class="card pathrail" :class="{ 'pathrail--fill': pathRail.length >= 12 }">
          <div class="card-head">
            <strong>进行中路径</strong>
            <router-link to="/learning-paths" class="link-muted">全部路径 ›</router-link>
          </div>
          <!-- 列数按实际条数取 1–3：2 条路径时两卡各占一半，不留空列 -->
          <div class="pathrail__list" :style="{ '--rail-cols': String(Math.min(pathRail.length, 3)) }">
            <router-link
              v-for="(p, pi) in pathRail" :key="p.id" :to="p.to"
              class="pathrail__item" :class="{ 'pathrail__item--on': p.current, 'pathrail__item--extra': pi >= 6 }"
            >
              <span class="pathrail__main">
                <span class="pathrail__title" :title="p.title">{{ p.title }}</span>
                <span class="pathrail__task">{{ p.taskTitle || '查看路径' }}</span>
              </span>
              <span class="pathrail__pct">{{ p.percent }}%</span>
              <span class="pathrail__bar"><i :style="{ width: p.percent + '%' }"></i></span>
            </router-link>
          </div>
        </section>
      </template>
    </main>


    <!-- AI 生成提示：置于页面底部、靠近页脚 -->
    <!-- AI 生成提示：位于页脚上方，紧贴页脚（两者作为整体沉底） -->
    <div class="dash__foot">
      <div v-if="pageState !== 'empty'" class="dash__ai-note">
        <AiContentNote />
      </div>
      <V2Footer />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { Box, Medal, Sparkles, BookOpen, ArrowRight } from 'lucide-vue-next';
import request from '@/utils/api';
import { learningAPI } from '@/api/learning';
import { toast } from '@/utils/toast';
import { localStorageSafe } from '@/utils/storage';
import { useUserStore } from '@/stores/user';
import V2Nav from './V2Nav.vue';
import V2Footer from './V2Footer.vue';
import AiContentNote from '@/components/AiContentNote.vue';
import SkeletonLoader from '@/components/ui/SkeletonLoader.vue';
import V2ResultState from '@/components/ui/V2ResultState.vue';
import RetentionProbeCard from './learning/RetentionProbeCard.vue';
import { localDateKey, localDateKeyFromIso } from '@/utils/date';
import { RECENT_WINDOW_DAYS, RECENT_WINDOW_LABEL, recentDays } from '@/utils/recentWindow';
import { loadRecentGoalsForUser } from '@/utils/recentGoals';
import { describeRequestError } from '@/utils/httpError';
import { computeStreakDays } from './streak';
import { calendarSessionParams } from './sessionWindow';
import { clientTimeZoneParams } from '@/utils/clientTimeZone';
import { buildGenerationRetryCopy, isDesignPollingActive } from './learningPathProgress';
import { resolvePathDisplayTitle } from './learningPathCardModel';
import { pickCurrentTask, useCurrentTask } from '@/composables/useCurrentTask';
import { useSafePolling } from '@/composables/useSafePolling';
import { unwrapArray } from './unwrap';
import { GOAL_STARTERS } from './goal-conversation/useGoalScenes';

const router = useRouter();
const userStore = useUserStore();

/* ================= 基础状态 ================= */
const loading = ref(true);
const tipDismissed = ref(false);
const retrying = ref(false);
/* 最近一次目标规划（localStorage，按 userId 隔离；与 /goal-conversation 的「上次规划」同源）：
   只在 empty 态渲染恢复入口，已有路径的行动/生成/异常态布局不受影响。 */
const recentGoal = ref<{ id: string; preview: string } | null>(null);
function syncRecentGoal() {
  recentGoal.value = loadRecentGoalsForUser(userStore.user?.id ?? null)[0] ?? null;
}
watch(() => userStore.user?.id, syncRecentGoal, { immediate: true });

const stats = ref<Record<string, any> | null>(null);
const paths = ref<Array<Record<string, any>>>([]);
const guidance = ref<Record<string, any> | null>(null);
const sessions = ref<Array<Record<string, any>>>([]);
const achievements = ref<Array<Record<string, any>>>([]);

const dateText = computed(() => {
  const d = new Date();
  return `${d.getMonth() + 1}月${d.getDate()}日 ${['周日', '周一', '周二', '周三', '周四', '周五', '周六'][d.getDay()]}`;
});

/* 起步示例：与目标规划入口共用同一份精选 starter（持续学习 / 认知升级口径同源） */
const examples = GOAL_STARTERS;;

/* ================= 数据加载 ================= */
const reviewDue = ref<Array<{ conceptKey: string; label: string; retention: number; reason: string; estimatedMinutes: number }>>([]);
/**
 * 课内温故计划（记忆层 · 认知负担动态调整）：今天课上实际会接几个、还有多少在排队。
 * 后端按「负担预算」裁剪（复合概念吃更多预算），比 due 列表的接口上限（20）更能代表真实工作量。
 */
const reviewPlan = ref<{
  items: Array<{ conceptKey: string; label: string; retention: number }>;
  backlogCount: number;
  budget: number;
  /** 当日额度（跨会话共享）与明日预告 */
  daily?: { date: string; limitLoad: number; usedLoad: number; remainingLoad: number };
  tomorrowCount?: number;
} | null>(null);
/** 课前复习提醒（2026-11-29 定稿）：原先独立成「今日安排」卡，正文自己写着
    「不用额外安排」，却把左右两栏撑得不等高；现在只做行动卡里的一行轻提示。
    数量口径：优先课内温故计划（本节实际会接的），拿不到时回退到期清单。 */
const reviewHint = computed(() => {
  const planned = reviewPlan.value?.items?.length ?? 0;
  if (planned > 0) return `本节开头含 ${planned} 个旧知识点复习`;
  const weak = reviewDue.value.filter((item) => item.reason === 'below-threshold').length;
  if (weak > 0) return `本节开头先复习 ${weak} 个偏弱知识点`;
  if (reviewDue.value.length > 0) return `本节开头会带 ${reviewDue.value.length} 个到期知识点复习`;
  return '';
});
const loadError = ref(false);
/** 整页失败原因：429 明说限流并给等待秒数，不再一律写成“网络不稳定” */
const NETWORK_FALLBACK = '暂时无法连接服务，请稍后重试。';
const loadErrorDescription = ref(NETWORK_FALLBACK);
/** 各数据源失败标记：区块级降级提示（不整页失败，也不伪装成空态） */
const sourceFailed = ref<Record<string, boolean>>({
  week: false,
  /** 路径列表读取失败：用于区分「真的没有路径」与「读不到路径」 */
  paths: false
});
/**
 * SWR 快照（模块级，跨导航存活）：进入学习台先立即渲染上一次数据（无骨架屏），
 * 随后静默刷新；月历仅在快照与当前月份一致时才复用，避免闪现错月数据。
 */
function buildDashboardSnapshot() {
  return {
    userId: userStore.user?.id ?? null,
    stats: stats.value,
    paths: paths.value,
    sessions: sessions.value,
    achievements: achievements.value,
    reviewDue: reviewDue.value,
    reviewPlan: reviewPlan.value
  };
}
let dashboardSnapshot: ReturnType<typeof buildDashboardSnapshot> | null = null;

async function loadAll() {
  const currentUserId = userStore.user?.id ?? null;
  const snap = dashboardSnapshot && dashboardSnapshot.userId === currentUserId ? dashboardSnapshot : null;
  if (snap) {
    // 先渲快照（loading 不置 true → 不出骨架屏），随后静默刷新
    stats.value = snap.stats;
    paths.value = snap.paths;
    achievements.value = snap.achievements;
    reviewDue.value = snap.reviewDue;
    reviewPlan.value = snap.reviewPlan;
    // 会话窗口固定为「最近 500 条」，快照与实时刷新同窗，复用不会闪现错窗数据
    sessions.value = snap.sessions;
  } else {
    loading.value = true;
    loadError.value = false;
    sourceFailed.value = { week: false, paths: false };
  }
  loadErrorDescription.value = NETWORK_FALLBACK;
  const fastGroup = await Promise.allSettled([
    learningAPI.getStats(),
    learningAPI.getPaths(),
    fetchSessions(),
    // 成就连击按浏览器本地日切分，与同页 streakDays 的 localDateKey 同源
    request.get('/achievements/all', { params: clientTimeZoneParams() }),
    request.get('/ai-teaching/review/due'),
    request.get('/ai-teaching/review/plan')
  ]);
  // 所有数据源全部失败 → 整页加载失败态（避免误渲染成新手空态）；
  // 有快照时保留旧内容静默失败（不闪错误态，下一次进入再重试）
  if (fastGroup.every((r) => r.status === 'rejected')) {
    if (!snap) {
      // 取第一个失败原因：429 显示「请求过于频繁 + Retry-After」，5xx 显示服务不可用，
      // 只有真正的传输层错误才保留“网络不稳定”的措辞。
      const firstRejected = fastGroup.find(
        (r): r is PromiseRejectedResult => r.status === 'rejected'
      );
      loadErrorDescription.value = describeRequestError(firstRejected?.reason);
      loading.value = false;
      loadError.value = true;
    }
    return;
  }
  const [statsR, pathsR, sessionsR, achR, dueR, planR] = fastGroup;
  if (statsR.status === 'fulfilled') stats.value = statsR.value as Record<string, any>;
  if (pathsR.status === 'fulfilled') { paths.value = pathsR.value as unknown as Array<Record<string, any>>; sourceFailed.value.paths = false; } else sourceFailed.value.paths = true; // 路径失败不得被读成「没有路径」
  if (sessionsR.status === 'fulfilled') { sessions.value = sessionsR.value; sourceFailed.value.week = false; } else sourceFailed.value.week = true; // 近 7 天节奏依赖 sessions
  if (achR.status === 'fulfilled') achievements.value = unwrapArray(achR.value);
  /* 复习数据失败不再单区块报错：提醒已收成行动卡一行，取不到就安静地不显示 */
  if (dueR.status === 'fulfilled') {
    const body = dueR.value?.data ?? dueR.value ?? {};
    reviewDue.value = Array.isArray(body.items) ? body.items : [];
  }
  if (planR.status === 'fulfilled') {
    const body = planR.value?.data ?? planR.value ?? {};
    reviewPlan.value = body && Array.isArray(body.items) ? body : null;
  }
  loading.value = false;
  dashboardSnapshot = buildDashboardSnapshot();
  // AI 引导文案独立异步：慢（模型生成可达数秒）也不阻塞首屏，失败静默降级
  learningAPI.getAdaptiveGuidance()
    .then((body) => { guidance.value = body as Record<string, any> | null; })
    .catch(() => { /* 引导缺失不影响首屏 */ });
}

/* 会话窗口：最近 500 条（与学习状态页/账户页同一口径；2026-12-01 P2）。
   原实现给学习台单独加「近 90 天」日期窗，超过 90 天的连续学习记录会被截断——
   同一账号学习台显示 90 天、学习状态/个人中心（limit=500 无日期窗）可能更多。
   现在三页都只传 limit=500 + fields=calendar：streak / 近 7 天节奏共用同一份近期数据，
   响应仍是几十 KB（calendar 只取日期/时长/次数），不按日期再收窄。 */
async function fetchSessions() {
  const response = await request.get('/users/me/sessions', {
    params: calendarSessionParams()
  });
  const raw: unknown = response.data ?? response;
  return (Array.isArray(raw) ? raw : []) as Array<Record<string, any>>;
}

/* ================= 页面状态推导 ================= */
interface StageView { title: string; status: 'done' | 'current' | 'todo' | 'blocked'; note: string; taskCount: number }
interface PathView {
  id: string; title: string; sub: string; percent: number; hours?: number;
  stages: StageView[]; completed: boolean; failed: boolean; generating: boolean; retryType: string | null; errorText: string;
}

const primaryPath = computed<PathView | null>(() => {
  if (!paths.value.length) return null;
  /* 主路径必须和页面标题/今日行动同源（2026-11-29 用户走查）：
     headline、subtitle、todayActions 都来自 adaptive-guidance 的 summary.path，
     而这里此前按 paths 数组顺序挑「第一条可学路径」——两条并行路径时会出现
     「标题是物理课、今日行动是行为经济学」的同屏打架。
     先认 guidance 指定的 pathId，找不到才回退原来的挑选规则。 */
  const guidedId = String(guidance.value?.summary?.path?.pathId || '');
  const guided = guidedId ? paths.value.find((x) => x.id === guidedId) : undefined;
  // 渐进式路径在「后续阶段设计」时 phase 可能仍是 stage_design，但 canStartLearning=true：
  // 这类路径必须继续作为主路径展示（不能被当成还在生成而让看板停在 generating/attention）。
  // 2026-12-19：guidance 读取失败时不能按数组/创建时间乱挑第一条（会把「今日行动」换成另一条旧路径），
  // 回退到最近有变动（updatedAt 最新）的可学路径；没有 updatedAt 时保持原数组顺序。
  const candidates = paths.value.filter((x) => {
    const lc = x.generationLifecycle;
    return x.status !== 'completed' && (lc?.canStartLearning === true || lc?.phase === 'ready');
  });
  const mostRecent = [...candidates].sort((a, b) => {
    const ta = Date.parse(String(a.updatedAt || ''));
    const tb = Date.parse(String(b.updatedAt || ''));
    return (Number.isFinite(tb) ? tb : 0) - (Number.isFinite(ta) ? ta : 0);
  })[0];
  const p = guided ?? mostRecent ?? paths.value[0];
  return toPathView(p);
});

function toPathView(p: Record<string, any>): PathView {
  const lc = p.generationLifecycle;
  // 只有「不可学」的失败/生成态才占据看板主状态；后续设计进行中但已有阶段可学仍按 active。
  const failed = !!lc && lc.phase !== 'ready' && lc.canStartLearning !== true
    && (lc.status === 'failed' || lc.status === 'stale');
  const generating = !!lc && lc.phase !== 'ready' && !failed && lc.canStartLearning !== true;
  const weeks = p.milestones || p.weeks || [];
  let total = 0;
  let done = 0;
  const stages: StageView[] = weeks.map((w: Record<string, any>, i: number) => {
    const tasks = w.subtasks || w.tasks || [];
    const doneCount = tasks.filter((t: Record<string, any>) => t.status === 'completed').length;
    total += tasks.length;
    done += doneCount;
    return {
      title: w.title || `阶段 ${i + 1}`,
      status: tasks.length && doneCount === tasks.length ? 'done' : 'todo',
      note: tasks.length ? `${doneCount}/${tasks.length} 任务` : (w.goal || ''),
      taskCount: tasks.length
    };
  });
  const firstOpen = stages.findIndex((s) => s.status !== 'done');
  stages.forEach((s, i) => {
    if (s.status !== 'done') s.status = i === firstOpen ? (failed ? 'blocked' : 'current') : 'todo';
  });
  /* R15：生成中/失败行占位 title → goalTitle/目标主题（与列表、详情同源）；正式标题原样保留。 */
  const title = (generating || failed)
    ? resolvePathDisplayTitle(p, failed ? 'failed' : 'generating')
    : (p.title || p.name || '未命名路径');
  const completed = p.status === 'completed';
  const progress = p.learningProgress ?? lc?.learningProgress;
  const progressPercent = typeof progress?.percent === 'number'
    ? Math.round(progress.percent)
    : (total ? Math.round((done / total) * 100) : 0);
  const percent = completed ? 100 : Math.max(0, Math.min(99, progressPercent));
  return {
    id: p.id,
    title,
    sub: p.deadlineText ? `目标 ${p.deadlineText}` : (p.subject || ''),
    percent,
    hours: p.estimatedHours,
    stages,
    completed,
    failed,
    generating,
    retryType: lc?.retryType ?? null,
    errorText: lc?.errorMessage || ''
  };
}

const pageState = computed<'active' | 'attention' | 'generating' | 'empty'>(() => {
  if (!primaryPath.value) return 'empty';
  if (primaryPath.value.failed) return 'attention';
  if (primaryPath.value.generating) return 'generating';
  return 'active';
});

/* 进行中路径（2026-11-29 用户走查）：宽屏下半屏只有「最近学习」一张卡，
   多条并行路径却只能去学习路径页换课。这里补一条紧凑入口，直接落到
   该路径当前任务（没有可学任务就落路径详情），不再多一跳。 */
const pathRail = computed(() => {
  if (paths.value.length < 2) return [];
  return paths.value
    .map((raw) => ({ raw, view: toPathView(raw) }))
    .filter(({ view }) => !view.completed && !view.failed)
    .map(({ raw, view }) => {
      const tasks: Array<{ id?: string; title?: string; status?: string }> = (
        raw.milestones || raw.weeks || []
      ).flatMap((w: Record<string, any>) => w.subtasks || w.tasks || []);
      const task = pickCurrentTask(tasks);
      return {
        id: view.id,
        title: view.title,
        percent: view.percent,
        taskTitle: task?.title || '',
        to: task?.id
          ? `/learn/${task.id}?pathId=${encodeURIComponent(view.id)}`
          : `/learning-path/${view.id}`,
        current: view.id === primaryPath.value?.id
      };
    })
    // 当前正在推进的那条排最前：切换条默认从「你现在的课」开始读。
    .sort((a, b) => Number(b.current) - Number(a.current))
    // 常规档只露 6 条；≥1800×1150 的大屏放出第 7–15 条，并让路径栏吃掉剩余高度。
    .slice(0, 15);
});

/* 生成中轮询（2026-09-27 修复）：生成卡与提示条一直承诺「完成后自动刷新」，
   但此前没有任何轮询兑现——用户在卡前干等永远不更新。现按承诺用 useSafePolling
   每 25s 拉一次 getPaths：phase 离开 generating（ready/failed）即停轮询并 loadAll
   刷新全量（失败态走手动重试卡，不再轮询）；skipWhenHidden 页面隐藏时跳过，
   连续失败有退避+断路器兜底。失败态点「重新生成」成功后 loadAll 把状态推回
   generating，这里同样接管后续轮询。 */
/**
 * 轮询判据是「确实有 queued/processing 的生成/设计 run」，不是 pageState：
 * 渐进式路径后续阶段设计时 pageState 仍是 active（可学），但新阶段完成后页面需要刷新。
 * 失败/暂停/就绪都不再轮询，避免空转。
 */
const pathsNeedPolling = computed(() => paths.value.some((p) => {
  const lc = p.generationLifecycle;
  if (!lc) return false;
  if (isDesignPollingActive(lc)) return true;
  return lc.phase === 'core' && (lc.status === 'queued' || lc.status === 'processing');
}));
const generationPolling = useSafePolling(
  async () => {
    paths.value = (await learningAPI.getPaths()) as unknown as Array<Record<string, any>>;
    if (!pathsNeedPolling.value) {
      // 到达终态：fn 内 stop 避免再调度（composable 约定的业务终止方式），再刷全量
      generationPolling.stop();
      await loadAll();
    }
  },
  { interval: 25000, skipWhenHidden: true }
);
watch(pathsNeedPolling, (needs) => {
  if (needs) generationPolling.start();
  else generationPolling.stop();
}, { immediate: true });

/* ================= 今日任务 ================= */
/* 用共享 pickCurrentTask/useCurrentTask（与路径详情页 currentTask 同一算法）：
   原实现按周遍历、首个有未完成任务的周就返回——周1 有 todo、周2 有 in_progress 时
   会选成周1 的旧任务，与详情页「开始学习」指向不同课（2026-09-25 收口）。
   标题用任务本名：guidance 的 taskTitle 是同一节课的另一种说法，覆盖后会与课堂页
   标题不一致（决策链要求「今日行动 → 课堂」同一个任务）。 */
const allPathTasks = computed<Array<Record<string, any>>>(() => {
  if (pageState.value !== 'active' || !primaryPath.value) return [];
  const out: Array<Record<string, any>> = [];
  for (const w of rawWeeksOf(primaryPath.value.id)) {
    for (const t of w.subtasks || w.tasks || []) out.push(t);
  }
  return out;
});
const todayTask = useCurrentTask(allPathTasks);

function rawWeeksOf(pathId: string) {
  const p = paths.value.find((x) => x.id === pathId);
  return p?.milestones || p?.weeks || [];
}

const stageInfo = computed(() => {
  if (!primaryPath.value) return '—';
  const idx = primaryPath.value.stages.findIndex((s) => s.status === 'current' || s.status === 'blocked');
  return `${(idx >= 0 ? idx : 0) + 1} / ${primaryPath.value.stages.length || '?'}`;
});

/* 卡片头阶段标签（2026-11-11 走查）：原文「阶段 1 / 2 · 任务」——kind 缺省时只剩一个「任务」，
   读作半句。现在改报本阶段真实任务数；整条路径已学完时直接报「已完成 · 共 N 个任务」，
   与列表徽章 / 详情页状态同一口径。 */
const totalTaskCount = computed(() =>
  (primaryPath.value?.stages ?? []).reduce((sum, stage) => sum + stage.taskCount, 0)
);
const allPathDone = computed(() => primaryPath.value?.completed === true);
const currentStageTaskCount = computed(() => {
  const stages = primaryPath.value?.stages ?? [];
  const current = stages.find((s) => s.status === 'current' || s.status === 'blocked') ?? stages[stages.length - 1];
  return current?.taskCount ?? 0;
});
const actionTag = computed(() => {
  const stages = primaryPath.value?.stages ?? [];
  if (pageState.value !== 'active' || !stages.length) return '';
  if (allPathDone.value) return `已完成 · 共 ${totalTaskCount.value} 个任务`;
  return currentStageTaskCount.value
    ? `阶段 ${stageInfo.value} · 本阶段 ${currentStageTaskCount.value} 个任务`
    : `阶段 ${stageInfo.value}`;
});
/* 标题只在「没有待办」时才需要换一种说法：整条路径已完成时说清是「学完了」，
   不再用「今天没有待办任务」这种像死胡同的状态句。 */
const actionTitle = computed(() => {
  if (todayTask.value?.title) return todayTask.value.title;
  if (allPathDone.value) return `这条路径的 ${totalTaskCount.value} 个任务都已完成`;
  return '今天没有待办任务';
});

/* 起步预期固定说明：聊清目标后确认方案并生成路径。 */
const guidanceEmptyText = '聊清起点与时间，确认后生成路径。';

/* skill 今日行动（todayActions 语义跳转解析） */
interface SkillAction { label: string; to: string; primary: boolean }
const ACTION_LABEL_BY_TO: Record<string, string> = {
  'continue-learning': '继续学习',
  'learning-state': '查看学习状态',
  achievements: '查看成就',
  'create-goal': '规划新目标',
  'path-detail': '查看路径'
};
const skillActions = computed<SkillAction[]>(() => {
  const list = guidanceCopy.value?.todayActions;
  if (!Array.isArray(list) || !list.length) return [];
  const resolve = (to?: string): string => {
    switch (to) {
      case 'continue-learning':
        // 与 goLearn 同口径带 pathId：评估页「返回学习路径」据此回详情页（2026-09-25）
        if (todayTask.value?.id) {
          return primaryPath.value ? `/learn/${todayTask.value.id}?pathId=${primaryPath.value.id}` : `/learn/${todayTask.value.id}`;
        }
        return primaryPath.value ? `/learning-path/${primaryPath.value.id}` : '/learning-paths';
      case 'learning-state':
        return '/learning-state';
      case 'achievements':
        return '/user/achievements';
      case 'create-goal':
        return '/goal-conversation';
      case 'path-detail':
        return primaryPath.value ? `/learning-path/${primaryPath.value.id}` : '/learning-paths';
      default:
        return '/learning-paths';
    }
  };
  return list.slice(0, 1).map((item: Record<string, any>) => {
    /* 2026-11-11 走查：没有待办任务时，skill 仍可能给「继续」——按钮却只能落到
       路径详情 / 列表，读作「有事可继续」但实际无事可做。此时把动作与去向一起改说：
       整条路径学完 → 查看学习记录；否则 → 查看路径详情。 */
    if (!todayTask.value && item.to === 'continue-learning') {
      return {
        label: allPathDone.value ? '查看学习记录' : (primaryPath.value ? '查看路径详情' : '查看全部路径'),
        to: allPathDone.value ? '/user/learning-history' : resolve('path-detail'),
        primary: true
      };
    }
    /* 2026-11-29 用户走查：服务端 todayActions 的动作常写「继续」，但任务还没开始时
       卡片下方写着「这节课还没开始」，按钮却仍是「继续」，两句话当场打架。
       主 CTA 的动词统一由任务状态决定：进行中 → 继续学习，否则 → 开始学习。 */
    if (item.to === 'continue-learning') {
      return {
        label: todayTaskStatus.value === 'in_progress' ? '继续学习' : '开始学习',
        to: resolve(item.to),
        primary: true
      };
    }
    return {
      label: item.action || item.title || ACTION_LABEL_BY_TO[item.to] || '去学习',
      to: resolve(item.to),
      primary: true
    };
  });
});

/* 路径条卡（2026-09-27 信噪比重设计）：阶段全量标题归路径详情页，
   这里只给「第 N/M 阶段 · 当前阶段进度」一句话 */
const currentStage = computed(() => primaryPath.value?.stages.find((s) => s.status === 'current') ?? null);
const pathStageSummary = computed(() => {
  const stages = primaryPath.value?.stages ?? [];
  if (!stages.length) return primaryPath.value?.sub || '';
  const idx = stages.findIndex((s) => s === currentStage.value);
  return idx >= 0 ? `第 ${idx + 1} / ${stages.length} 阶段 · ${currentStage.value?.title ?? ''}` : `共 ${stages.length} 个阶段`;
});
const currentStageNote = computed(() => {
  const note = currentStage.value?.note;
  return note ? `本阶段 ${note}` : '';
});

const todayTaskStatus = computed(() => todayTask.value?.status || null);
const todayTaskDone = computed(() => todayTaskStatus.value === 'completed');
/* 今日任务只报离散三态，不再画 0/50/100% 的填充条（2026-12-20 P1）：
   那个 50% 没有真实分母，且与底栏「路径总进度 N%」同屏同色，被读成同一种完成度。
   状态签只表达「未开始 / 进行中 / 已完成」，真正的进度百分比只有路径总进度一处。 */
const todayTaskStateKey = computed<'todo' | 'doing' | 'done' | ''>(() => {
  if (!todayTask.value) return '';
  if (todayTaskDone.value) return 'done';
  return todayTaskStatus.value === 'in_progress' ? 'doing' : 'todo';
});
const todayTaskStateLabel = computed(() => {
  if (!todayTask.value) return '';
  if (todayTaskDone.value) return '已完成';
  return todayTaskStatus.value === 'in_progress' ? '进行中' : '未开始';
});
/* 进度文案只报真实已学分钟；今日任务状态单独说，不再造「今日目标 25 分钟」。 */
const todayProgressText = computed(() => {
  if (sourceFailed.value.week) {
    const suffix = !todayTask.value ? '' : todayTaskDone.value ? ' · 今天这个任务已完成' : todayTaskStatus.value === 'in_progress' ? ' · 继续上次进度' : ' · 这个任务还没开始';
    return `今日学习时长暂时无法读取${suffix}`;
  }
  const done = todayMinutes.value;
  const learned = `今日已学 ${done} 分钟`;
  if (!todayTask.value) return learned;
  if (todayTaskDone.value) return `今天这个任务已完成 · ${learned}`;
  if (todayTaskStatus.value === 'in_progress') return `${learned} · 继续上次进度`;
  return `${learned} · 这个任务还没开始`;
});
const todayProgressTitle = computed(() => todayProgressText.value);

/* 今日行动描述：标题已说清任务，desc 只保留「怎么做」的首句 / 首个分句，
   其余进课堂页看完整说明（2026-09-27 信噪比重设计：原 98 字含后段心理按摩）。
   长度不再按字数硬切、只由 CSS 两行截断兜底：按 32 字切会把
   「…（带时间戳、级别、进程号、消息体的那一…」切在半截、连括号都不闭合
   （2026-10-08 用户侧视觉检查报出，390/1440 两档都可见）。 */
const actionDesc = computed(() => {
  const desc = todayTask.value?.desc?.trim();
  if (!desc || desc === todayTask.value?.title) return '';
  const firstSentence = desc.split(/(?<=[。！？!?])/)[0] || desc;
  // 提示条在场时只留首个分句（纯操作说明，2026-09-27 去重规则）：
  // 提示条已承担「今天先做最小的那一步」的语义，卡片不再复述判断入口那半句
  if (tipVisible.value) return firstSentence.split(/[，；]/)[0];
  return firstSentence;
});

/* 带上 pathId 进课堂：评估页的「返回学习路径」靠它回详情页（缺省只能回列表），
   上课页也会把它透传到评估 URL（2026-09-25 断链修复） */
function goLearn() {
  if (!todayTask.value?.id) return;
  const pathId = primaryPath.value?.id;
  router.push(pathId ? { path: `/learn/${todayTask.value.id}`, query: { pathId } } : `/learn/${todayTask.value.id}`);
}

/* ================= 提示条（skill: profile-adaptive-copy 回填 + 分级） ================= */
const guidanceCopy = computed(() => guidance.value?.copy || null);
const guidanceSummary = computed(() => guidance.value?.summary || null);

/* 调控提醒位（2026-09-27）：快照 decisions 里第一条待确认的 path-adjust。
   忽略记录与学习状态页共用同一按 userId 隔离的 localStorage 键——在那边「保持原计划」过的不再来。 */
const DISMISSED_ADVISORIES_KEY = 'learning_state_dismissed_advisories';
const pendingControl = computed<Record<string, any> | null>(() => {
  const list = Array.isArray(guidance.value?.decisions) ? guidance.value.decisions : [];
  const uid = userStore.user?.id;
  const key = uid ? `${DISMISSED_ADVISORIES_KEY}:${uid}` : DISMISSED_ADVISORIES_KEY;
  let dismissed: string[] = [];
  try { dismissed = JSON.parse(localStorageSafe.getItem(key) || '[]'); } catch { /* ignore */ }
  return list.find((d: Record<string, any>) => d?.kind === 'path-adjust' && !dismissed.includes(d?.id)) || null;
});

/* 今日行动依据：为什么是这节课（来自学习者快照的推荐动作，无信号则不显示）。
   提示条在场时不再显示：两者常来自同一 slow-down/varning 信号，会变成同屏两条 AI「今天减量」建议。 */
const actionReason = computed(() => {
  if (!todayTask.value) return '';
  const rec = guidanceSummary.value?.path?.recommendedAction;
  if (rec === 'review-prerequisites') return '前面的任务发现有前置缺口，这个任务先补基础再推进';
  if (rec === 'slow-down') return '最近节奏偏紧，今天先稳住这一个任务';
  if (todayTask.value.status === 'in_progress') return '接着上次的进度继续';
  return '';
});

const tipTone = computed(() => {
  if (pageState.value === 'attention') return 'attention';
  if (pageState.value === 'generating') return 'normal';
  /* 状态建议优先：optimal/normal 是正面状态，不该因为 global.hasWarnings（info 级）
     被抬成暖橙告警。只有 warning/critical 才进异常条幅。 */
  const sugLevel = (stats.value?.suggestion as { level?: unknown } | null | undefined)?.level;
  if (sugLevel === 'critical') return 'recover';
  if (sugLevel === 'warning') return 'warn';
  if (sugLevel === 'optimal' || sugLevel === 'normal') return 'normal';
  const level = guidanceSummary.value?.global?.stateLevel;
  if (level === 'recover') return 'recover';
  if (guidanceSummary.value?.global?.hasWarnings || guidanceSummary.value?.global?.warningLevel === 'critical') return 'warn';
  return 'normal';
});

const BENIGN_PACE_HINTS = new Set([
  '当前节奏稳定，继续保持。',
  '当前节奏正常，可以继续推进。',
]);

/** 正面状态文案（上游把「状态极佳」也塞进了 warning 通道）：不当告警上屏 */
const POSITIVE_STATE_RE = /学习状态(极佳|充沛|良好|平稳|不错)|状态(极佳|很好|不错)|精力充沛/;

const tipText = computed(() => {
  // 空态 / 失败 / 生成中的说明已由「今日行动」卡或引导页承载，提示条不复读
  if (pageState.value === 'empty' || pageState.value === 'generating' || pageState.value === 'attention') {
    return '';
  }
  const copy = guidanceCopy.value;
  const warning = copy?.warningCopy;
  let text = '';
  if (warning && warning !== '当前没有明显风险。') {
    text = warning;
  } else {
    /* 「状态正在建立」这类 normal 级只是状态，不是行动；有 action 时直接给可执行建议，
       让提示条回答「现在怎么做」，而不是再复述一遍状态。 */
    const sug = stats.value?.suggestion as { message?: unknown; action?: unknown; level?: unknown } | null | undefined;
    if (sug?.message) {
      const action = typeof sug.action === 'string' ? sug.action.trim() : '';
      text = sug.level === 'normal' && action ? action : String(sug.message);
    } else if (!(typeof copy?.warningCopy === 'string' && !copy.warningCopy.trim() && tipTone.value === 'normal')) {
      if (copy?.paceHint && !BENIGN_PACE_HINTS.has(copy.paceHint)) text = copy.paceHint;
    }
  }
  if (!text) return '';
  /* 通栏只承接真正的异常（建议减量 / 风险 / 系统公告）：正面状态收进右上角轻量标签，
     不再用暖橙 Alert 占一条通栏（2026-11-29 用户走查）。 */
  if (tipTone.value === 'normal') return '';
  if (POSITIVE_STATE_RE.test(text)) return '';
  // 2026-12-20：压力/疲劳读数只作节奏建议，不再作为学习入口的封锁条件。
  if (tipTone.value === 'recover') text = `${text}（仅作节奏建议，不限制继续学习）`;
  return text;
});

/* 提示条在场判定（2026-09-27 去重规则共用）：与模板 v-if="tipText && !tipDismissed" 同条件。
   副标与提示条二选一、卡片描述收成纯操作说明，都以此为界 */
const tipVisible = computed(() => !!tipText.value && !tipDismissed.value);

/** 右上角轻量状态签：只在没有异常条幅时出现，点击去学习状态页看依据 */
const stateTag = computed<{ label: string } | null>(() => {
  if (tipVisible.value) return null;
  // 还没有负荷读数（新号/首日）时不冒充「状态平稳」
  const state = stats.value?.state as { ktl?: unknown } | null | undefined;
  if (!state || typeof state.ktl !== 'number' || state.ktl <= 0) return null;
  const sugLevel = (stats.value?.suggestion as { level?: unknown } | null | undefined)?.level;
  if (sugLevel === 'optimal') return { label: '充沛' };
  if (sugLevel === 'normal') return { label: '平稳' };
  const level = guidanceSummary.value?.global?.stateLevel;
  if (level === 'strong') return { label: '充沛' };
  if (level === 'balanced') return { label: '平稳' };
  return null;
});

/* ================= 重试 ================= */
const retryCopy = computed(() => buildGenerationRetryCopy(primaryPath.value?.retryType, primaryPath.value?.errorText));
async function doRetry() {
  if (retrying.value || !primaryPath.value || primaryPath.value.generating) return;
  retrying.value = true;
  try {
    if (primaryPath.value.retryType === 'stage_design') {
      await learningAPI.retryPathEnrichment(primaryPath.value.id);
    } else {
      await learningAPI.retryPathGeneration(primaryPath.value.id);
    }
    toast.info(retryCopy.value.submitted);
    await loadAll();
  } catch {
    toast.error(retryCopy.value.submitError);
  } finally {
    retrying.value = false;
  }
}

/* ================= 路径徽章 ================= */
const pathBadge = computed(() => {
  if (!primaryPath.value) return { text: '', cls: '' };
  if (primaryPath.value.failed) return { text: '需要处理', cls: 'badge--red' };
  if (primaryPath.value.generating) return { text: '生成中', cls: 'badge--cyan' };
  if (primaryPath.value.completed) return { text: '已完成', cls: 'badge--green' };
  return { text: '进行中', cls: 'badge--blue' };
});

const nearestAchievement = computed(() => {
  const locked = achievements.value.filter((a) => !a.unlocked && a.progress);
  if (!locked.length) return null;
  const nearest = locked.sort((a, b) => (b.progress?.percentage ?? 0) - (a.progress?.percentage ?? 0))[0];
  const fmt = (n: number) => (Number.isInteger(n) ? String(n) : (Math.round(n * 10) / 10).toString());
  /* P3-38（设计评审）：「掌握 5 个知识点（4/5）」目标与进度无缝拼接，读作两个互相矛盾的数字——
     补衔接词分家：「目标 <描述> · 进度 c/t」（description 缺失时只说进度） */
  const prog = `${fmt(nearest.progress?.current ?? 0)}/${fmt(nearest.progress?.total ?? 1)}`;
  return {
    iconUrl: typeof nearest.icon === 'string' && nearest.icon.startsWith('http') ? nearest.icon : '',
    name: nearest.name,
    achieved: (nearest.progress?.current ?? 0) >= (nearest.progress?.total ?? 1),
    // 成就条件由服务端提供可直接展示的中文描述；掌握类自 2026-10-23 起为知识点数，
    // 不再含 KTL 缩写，无需在前端二次展开。
    // 2026-11-24：目标与进度拆成两个 span——320 下原来整句在「·」后断行，
    // 第二行只剩「进度 4/5」；现在分隔点跟着进度整体换行。
    // 2026-11-25 走查：320 实测换行后「· 进度 4/5」以句号起行，孤零零一个点；
    // 两段本来就靠 8px 间距分家，分隔符是多余标点，去掉。
    goal: nearest.description || '',
    progress: `进度 ${prog}`
  };
});

// 本地时区日期键（口径与实现统一到 @/utils/date；此前是各页面各写一份）
/** 会话归属的本地日期键（与 minutesByDate 同口径；勿用 toISOString，UTC+8 凌晨会前移一天） */
function sessionLocalDate(s: { startTime?: string | null }): string {
  return localDateKeyFromIso(s.startTime);
}
const todayStr = localDateKey(new Date());

/** 激励行：空态不写占位说明（2026-12-17 用户走查）；有学习记录时才给行动建议 */
const streakNote = computed(() => {
  if (sourceFailed.value.week) return '';
  if (streakDays.value > 0) return todayMinutes.value > 0 ? '连续学习已保持' : '今日尚未记录 · 学习后即可延续连续学习';
  if (pageState.value === 'empty') return '';
  /* R15：只有主路径真正可学（active）才说「随时可以开始」；生成中/待处理态明确尚未就绪。 */
  if (pageState.value === 'generating') return '路径还在生成，生成完成后才能开始第一个任务';
  if (pageState.value === 'attention') return '路径尚未就绪，处理完成后才能开始第一个任务';
  if ((primaryPath.value?.percent ?? 0) > 0 || pathRail.value.length > 1) {
    return '最近暂未继续学习，接着上次进度推进即可';
  }
  /* 连续天数只是读数副产品，不是任务；不断言近 7 天无记录（断档 ≠ 无记录）。R15 统一单位「任务」。 */
  return '还没开始学习，随时可以从第一个任务切入';
});
/* P1-6（2026-10-04）：「还剩约 N 分钟」句尾已撤（0/30 镜像复读且 nowrap 下把「去处理」推出视口），
   todayRemaining 计算随之退役 */

const minutesByDate = computed(() => {
  const map = new Map<string, number>();
  for (const s of sessions.value) {
    if (!s.startTime) continue;
    const date = localDateKey(new Date(s.startTime));
    map.set(date, (map.get(date) ?? 0) + (s.durationMinutes ?? 0));
  }
  return map;
});

const todayMinutes = computed(() => minutesByDate.value.get(todayStr) ?? 0);

/* P1-1（2026-10-04 全站评审）：「连续 N 天」全站统一为客户端推算（views/learner/streak.ts），
   不再优先读 users.streakDays 库字段快照——该字段无实时刷新机制，与学习状态页的
   实时推算跨页打架（同账号同天一处 1 一处 0）。 */
const streakDays = computed(() => computeStreakDays(minutesByDate.value));

/**
 * 热力等级 0-3（背景表示学习强度）。
 * 具体颜色走 CSS class（浅/暗各一套），不再用内联 `var(--x, 浅色回退)`：
 * 一旦变量没解析成功，回退值是浅色底 + 深色字，在暗色主题下会把格子渲染成"白底黑字"。
 */
function heatLevel(m: number): 0 | 1 | 2 | 3 {
  if (m <= 0) return 0;
  if (m < 30) return 1;
  if (m <= 60) return 2;
  return 3;
}

/** 每日学习次数：日历格悬浮提示用（日期 · 总时长 · 次数） */
const sessionCountByDate = computed(() => {
  const map = new Map<string, number>();
  for (const s of sessions.value) {
    const key = sessionLocalDate(s);
    map.set(key, (map.get(key) ?? 0) + 1);
  }
  return map;
});

function fmtDuration(minutes: number) {
  if (minutes < 60) return `${minutes} 分钟`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h} 小时 ${m} 分` : `${h} 小时`;
}

/** 日历格悬浮提示：日期 · 总时长 · 次数（同一天不再维护第二套明细列表） */
function dayCellTitle(d: { date: string; minutes: number }): string {
  if (d.minutes <= 0) return `${d.date} · 未学习`;
  const count = sessionCountByDate.value.get(d.date) ?? 0;
  return `${d.date} · ${fmtDuration(d.minutes)}${count ? ` · ${count} 次` : ''}`;
}

/** 日历格点击的唯一去向：学习历史按天筛选（明细只在一处维护） */
function openDayHistory(date: string) {
  void router.push({ path: '/user/learning-history', query: { date } });
}

/* 近 7 天条——与学习状态/运营看板共用 rolling 窗口（含今天，不按自然周重置） */
const weekDays = computed(() =>
  recentDays(RECENT_WINDOW_DAYS).map(({ date, weekday, dayNum, isToday }) => {
    const minutes = minutesByDate.value.get(date) ?? 0;
    const count = sessionCountByDate.value.get(date) ?? 0;
    return { label: weekday, dayNum, date, minutes, count, isToday, level: heatLevel(minutes) };
  })
);

const hasAnyMinutes = computed(() => [...minutesByDate.value.values()].some((m) => m > 0));
const weekTotal = computed(() => weekDays.value.reduce((s, d) => s + d.minutes, 0));
const weekActiveDays = computed(() => weekDays.value.filter((d) => d.minutes > 0).length);
/* 周视图格子（2026-11-08）：与月视图同一个网格组件，所以统一成 cal__cell 的形状
   （日号 + 分钟/今天），周几由共用表头承担，不再每格左上角各印一个「一/二/三」 */
const weekCells = computed(() => weekDays.value);

/* 分钟 → 展示单位（2026-11-29 用户走查）：≥120 分钟改用小时，与学习状态页
   「18.4 近 7 天小时」同口径；否则满屏「1102 分钟」要读者自己心算。 */
function minutesParts(minutes: number): { value: string; unit: string } {
  return minutes >= 120
    ? { value: (minutes / 60).toFixed(1), unit: '小时' }
    : { value: String(minutes), unit: '分钟' };
}
const weekTotalParts = computed(() => minutesParts(weekTotal.value));

onMounted(() => {
  void loadAll();
});
</script>

<style scoped>
/* ---------- 布局 ---------- */
/* 页面宽度对齐原型：≥1024 档 1140、≥1440 档 1260（newui 921-935） */
.dash__main {
  max-width: 1140px; margin: 0 auto;
  padding: 22px 28px 40px;
  display: grid; gap: var(--wf-space-4);
}
@media (min-width: 1440px) {
  .dash__main { max-width: 1260px; }
}
/* 问候行：两行结构（12.5px 日期行 + 21px 页名），右侧不再挂状态/连续天数胶囊。
   2026-11-24 全站对齐：去掉左右 2px 内衬，标题与下方卡片同一条左轨（390 实测 16 vs 14）。 */
.greet { display: grid; gap: 3px; padding: 2px 0 0; }
/* 眉题行：2026-11-29 起只放日期（状态与连续天数已收进「近 7 天节奏」卡） */
.greet__eyebrow { display: flex; align-items: center; gap: var(--wf-space-2); min-width: 0; }
.greet__main { display: grid; gap: 3px; min-width: 0; }
/* 页面主标题（P3-39 升 h1）：h1 默认 margin 清零，字号字重沿用原 21px/800。
   2026-11-29 起标题固定为「学习台」，不再随服务端 headline 变化。 */
.greet__main .greet__headline {
  margin: 0; font-size: calc(21px * var(--mk-fs-scale)); font-weight: 800; letter-spacing: -0.01em; color: var(--ink);
}
.greet__date {
  font-size: calc(12.5px * var(--mk-fs-scale)); color: var(--faint);
  min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}

/* ---------- AI 提示条 ---------- */
/* 底改纯色（原型 wf-tip 319-333）：蓝→青渐变底退役，1px 蓝弱边 + 6% 蓝底 */
/* 2026-11-04 走查：flex-start 是给两行文本钉首行用的，但关闭钮 44px 热区只收了上边距，
   把行高撑到 36px——单行文本被钉在顶上（上留白 11px / 下留白 27px）。改垂直居中。 */
.tip {
  display: flex; align-items: center; gap: var(--wf-space-2);
  /* 11/12 → 8/12（2026-11-05 屏效比）：单行小字横幅，AI 声明行高度对齐 */
  padding: 8px 12px;
  border-radius: var(--wf-radius-lg);
  border: 1px solid color-mix(in srgb, var(--blue) 16%, transparent);
  background: color-mix(in srgb, var(--blue) 6%, transparent);
}
/* 图标：去掉白色阴影盒，直接着紫（v2 的紫 token 别名是 --accent = --mk-purple） */
.tip__icon { color: var(--accent); flex: none; display: grid; place-items: center; }
.tip p { margin: 0; flex: 1; min-width: 0; font-size: calc(12px * var(--mk-fs-scale)); line-height: 1.5; color: var(--ink); }
/* 关闭钮：视觉 28px（原型 wf-tip__close）；padding 8 把点击热区扩到 44×44，
   四边 -8 负边距把外占位收回 28px（随 align-items:center 居中），热区仍是 44×44，
   background-clip 让 hover 底只画在 28px 内容盒里 */
.tip__close {
  box-sizing: content-box; width: 28px; height: 28px; padding: 8px;
  background-clip: content-box;
  border: 0; background-color: transparent;
  display: grid; place-items: center;
  margin: -8px -8px -8px 0;
  color: var(--faint); font-size: calc(19px * var(--mk-fs-scale)); line-height: 1; cursor: pointer;
  border-radius: var(--wf-radius-md);
}
.tip__close:hover { background-color: color-mix(in srgb, var(--line) 55%, transparent); }

/* ---------- AI 提示（页脚上方） ---------- */
/* wrapper 用 margin-top:auto 沉底；内部是普通 block 流，footer 的 margin-top:auto 不生效 */
.dash__foot {
  margin-top: auto;
}
.dash__ai-note {
  display: flex; justify-content: center;
  padding: 10px 28px 4px;
}
/* 走查 2026-10-08 #53：原来在这行 12px 灰字上又叠了 opacity:0.75，把 --faint(#5f6f8c)
   抬成有效色 rgb(133,145,168)，对页面底 #f7f8fa 只有 2.99:1（深色档 3.93:1），低于
   AA 4.5:1。去掉这层透明度即回到 --faint 原色（浅色档 ≈4.77:1），字号维持 12px 下限。 */
.dash__ai-note :deep(.ai-note) { font-size: calc(12px * var(--mk-fs-scale)); }

/* ---------- 卡片基座 ---------- */
.card {
  background: var(--surface);
  /* 2026-12-16 1.2 一致性：C 端卡片统一平面白/炭灰底 + 1px solid var(--line)、0 阴影；
     原 2026-11-30 的「学习端弥散阴影」退出，与成就页/后台同一材质语言。 */
  border: 1px solid var(--line);
  border-radius: var(--wf-radius-xl);
  box-shadow: none;
}
.card-head { display: flex; align-items: center; justify-content: space-between; font-size: calc(14px * var(--mk-fs-scale)); }
/* 进行中路径：一条紧凑横栏，宽屏最多 3 列（2026-11-29 用户走查：原 auto-fit 在 1440
   挤成 5–6 列，标题只剩七八个字就被截断）；列数由 --rail-cols 按条数取 1–3。
   窄屏按 190px 自动减列，390 下为单列 */
.pathrail { padding: 14px 18px; display: grid; gap: 10px; }
.pathrail__list {
  display: grid;
  grid-template-columns: repeat(var(--rail-cols, 3), minmax(0, 1fr));
  gap: var(--wf-space-2);
}
.pathrail__item {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 3px 8px;
  padding: 9px 11px;
  border: 1px solid color-mix(in srgb, var(--line) 40%, transparent);
  border-radius: var(--wf-radius-lg);
  background: color-mix(in srgb, var(--blue) 3%, var(--surface));
  color: var(--ink);
  text-decoration: none;
  transition: border-color var(--wf-duration-fast) ease, background var(--wf-duration-fast) ease;
}
.pathrail__item:hover {
  border-color: color-mix(in srgb, var(--blue) 30%, var(--line));
  background: color-mix(in srgb, var(--blue) 5%, var(--surface));
}
.pathrail__item--on {
  border-color: color-mix(in srgb, var(--blue) 42%, var(--line));
  background: color-mix(in srgb, var(--blue) 6%, var(--surface));
}
.pathrail__main { min-width: 0; display: grid; gap: 1px; }
.pathrail__title {
  font-size: calc(13px * var(--mk-fs-scale));
  font-weight: 700;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pathrail__task {
  font-size: calc(12px * var(--mk-fs-scale));
  color: var(--muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pathrail__pct {
  align-self: center;
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 700;
  color: var(--blue-deep);
  font-variant-numeric: tabular-nums;
}
.pathrail__bar {
  grid-column: 1 / -1;
  height: 4px;
  overflow: hidden;
  border-radius: var(--wf-radius-pill);
  background: color-mix(in srgb, var(--line) 60%, transparent);
}
.pathrail__bar i { display: block; height: 100%; background: var(--blue); }
/* .link-muted 全页唯一基础定义：多个 router-link 渲染成 <a>，须自带去下划线。
   走查 2026-10-08 #54：基础样式此前只有 padding 5px 0（内容高约 29.5px），桌面档
   可点热区不足 36px；手机档靠 ≤1100 的 min-height:40 兜底，两档标准不一（桌面更差）。
   把 min-height:36 + inline-flex 居中提进基础样式，桌面/手机口径一致（手机仍由
   后面的 40px 档覆盖）。 */
.link-muted { font-size: calc(13px * var(--mk-fs-scale)); font-weight: 600; color: var(--faint); cursor: pointer; text-decoration: none; padding: 5px 0; min-height: 36px; display: inline-flex; align-items: center; transition: color 0.15s ease; }
.link-muted:hover { color: var(--blue-deep); }

/* ---------- 主区 ----------
   2026-11-29 定稿：顶层只留「今日行动（左）+ 近 7 天节奏（右）」1 对 1 两卡，
   两卡在 ≥1024 档拉伸到同高；「今日安排」已并入行动卡一行提示，「最近学习」整块删除
   （同一节课在行动卡与路径条里都已出现，历史归个人中心）。
   窄屏退化为单列：行动 → 周节奏 → 路径条。 */
.dash__left { display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--wf-space-4);
  align-items: start;
}
.action {
  padding: 16px;
  display: flex; flex-direction: column; gap: 10px;
  position: relative; overflow: hidden;
}
/* 新手空态卡：占满双列（右侧占位卡已删，走查 2026-09-27 冗余项）；
   紧凑化，避免空态内容把页脚挤出首屏 */
.action--empty {
  grid-column: 1 / -1;
  padding: 16px;
  gap: 9px;
}
/* 空态图标盘 + 标题同行（2026-11-07 用户走查）：原 66px 盘独占一行、30px 图标，
   卡片顶部 64px 只有一块灰方块。收到 40px 与标题并排。
   圆角用 12px 而不是 10px：本仓圆角阶梯只有 4/6/8/12/16/999（规则 14 棘轮），10px 会当场
   记一枚档外值。 */
.action__head { display: flex; align-items: center; gap: var(--wf-space-3); }
.action__head-text { display: grid; gap: var(--wf-space-1); min-width: 0; }
.action__art {
  width: 40px; height: 40px;
  flex: none;
  border-radius: var(--wf-radius-lg); /* 圆角阶梯：图标底（40px 盘收一档） */
  display: grid; place-items: center;
  background: color-mix(in srgb, var(--surface) 92%, var(--ink));
  color: var(--blue);
}
/* 2026-12-22 R13：撤掉 .action::before 左缘短竖条——left:0/top:16px 正压在 16px 圆角上，
   经 .action 的 overflow:hidden 裁切后只剩左上圆角一截悬空蓝线（空态 cyan、常规蓝、告警红同病）。
   状态色由 eyebrow / badge / CTA 已表达，不再留这条装饰线。 */
.action__eyebrow {
  display: flex; align-items: center; gap: 10px;
  font-size: calc(12px * var(--mk-fs-scale)); font-weight: 800; letter-spacing: 0.06em; color: var(--blue-deep);
}
.action__eyebrow--alert { color: var(--red-ink); }
/* 出处说明（Vue 多于原型）：留在 eyebrow 左侧，排不下时省略 */
.action__from {
  font-weight: 600; letter-spacing: 0; color: var(--faint);
  min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
/* 阶段标签挪到 head 右侧单行（原型 wf-action__tag 339 / 1573） */
.action__tag {
  margin-left: auto; flex: none;
  font-size: calc(12px * var(--mk-fs-scale)); font-weight: 600; color: var(--faint);
  white-space: nowrap; font-variant-numeric: tabular-nums;
}
.action__title { margin: 0; font-size: calc(19px * var(--mk-fs-scale)); line-height: 1.35; letter-spacing: -0.01em; }
/* 描述性正文（任务单 §4）：常规字重 400 + 行高 1.5，不靠加粗表达层级；
   标题与关键数值才用 semibold/bold */
.action__desc { margin: 0; font-size: calc(14px * var(--mk-fs-scale)); font-weight: 400; line-height: 1.5; color: var(--muted); max-width: 56em; }
/* 今日行动的说明可能很长（用户自己的任务描述），封顶截断：
   只在这一处夹，状态类文案（生成中/失败/空态）不夹，别把「你也可以先去别的页面看看」切掉。
   2026-11-04：两行封顶会在列举中途（如「…现价 / 昨收 / 涨跌幅）：1) 现价 10.50」）被 clip
   收尾且无省略号，读起来像半句断掉；放宽到三行并显式给 text-overflow:ellipsis，溢出时以「…」收尾。 */
.action__desc--task {
  display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical;
  overflow: hidden; text-overflow: ellipsis;
}
/* 行动卡提示行：原型 wf-action__note 纯文字行（图标 + 12.5px 蓝字），无底无框 */
.action__reason {
  display: flex; align-items: flex-start; gap: 6px;
  margin: 2px 0 0;
  font-size: calc(12.5px * var(--mk-fs-scale)); line-height: 1.5;
  color: var(--blue-deep);
}
.action__reason svg { width: 13px; height: 13px; flex: none; margin-top: 2px; }
.action__reason span { min-width: 0; }
/* 课前复习提示（2026-11-29）：原「今日安排」卡压成一行，弱于 AI 建议（蓝）——
   灰字 + 书页图标，告诉用户本节开头会带旧知识点，不需要任何额外操作 */
.action__review {
  display: flex; align-items: center; gap: 6px;
  margin: 0;
  font-size: calc(12.5px * var(--mk-fs-scale)); line-height: 1.5;
  color: var(--muted);
}
.action__review svg { width: 13px; height: 13px; flex: none; color: var(--faint); }
.action__review span { min-width: 0; }
/* 状态小签（2026-11-06 去肥胖化）：原 5/11 内边距 + 全圆胶囊 + 1px 描边，
   读作「能点的药丸」而它们是纯状态说明。统一为紧凑方签：22px 高 / 1px 6px 内边距 /
   6px 圆角 / 无描边，只靠柔和半透明底色区分——与 v2.css 的全局 `.v2-page .tag`
   同一组数值，避免两条规则谁后注入谁赢时视觉跳档。 */
.tag {
  display: inline-flex; align-items: center;
  height: 22px; padding: 1px 6px;
  border: 0; border-radius: var(--wf-radius-sm);
  background: color-mix(in srgb, var(--line) 60%, transparent);
  font-size: calc(12px * var(--mk-fs-scale)); font-weight: 600; line-height: 1; color: var(--muted);
  white-space: nowrap; flex-shrink: 0;
}
.tag--blue { background: color-mix(in srgb, var(--blue) 10%, transparent); color: var(--blue-deep); }
.action__footer { display: flex; align-items: center; gap: var(--wf-space-3); margin-top: auto; flex-wrap: wrap; }
/* 行动卡 foot（原型 wf-action__foot 345-349）：grid，今日进度行在按钮行**上方**。
   P1-6（2026-10-04）：轨道必须显式 minmax(0,1fr)——隐式 auto 轨道按子项 max-content
   定尺，今日进度行的 nowrap 文案会把轨道撑到 465px 溢出 390 视口（「去处理」随之
   落到屏外不可点），子项的收缩/省略在无约束轨道下永远不触发。 */
.action__foot { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--wf-space-3); margin-top: auto; }
.action__actions { display: flex; align-items: center; gap: var(--wf-space-3); flex-wrap: wrap; }
/* 行动卡底栏「所属路径 … 路径详情 ›」（2026-11-05 屏效比：原独立路径卡并入） */
.action__path {
  display: flex; align-items: center; justify-content: space-between; gap: 10px;
  margin-top: auto;
  padding-top: 9px;
  border-top: 1px solid var(--line);
  font-size: calc(12px * var(--mk-fs-scale)); color: var(--faint);
  min-width: 0;
}
/* R15：「路径总进度 N%」永不折行——它是读数不是句子；窄宽下由右侧链接/说明收缩。 */
.action__path-pct { color: var(--muted); flex: 0 0 auto; white-space: nowrap; font-variant-numeric: tabular-nums; }
.action__path-link { flex: none; color: var(--blue-deep); font-weight: 700; text-decoration: none; }
.action__path-link:hover { text-decoration: underline; }
/* 触控热区（2026-12-03 多分辨率走查 P2-3）：入口实测 56×18，低于 36 的触控地板，手指点不中。
   触控档把底栏行抬到 36px（文字仍垂直居中）。不用上下负外边距外扩：上方 12px 就是主按钮行，
   外扩会把按钮的点击抢走。 */
@media (hover: none), (pointer: coarse), (max-width: 1024px) {
  .action__path-link { min-height: 36px; }
}
/* 卡内主按钮（任务单 §1 内嵌按钮口径，2026-11-06）：原 11/22 内边距 + 16px 圆角，
   在 16px 圆角卡里是「肥大的圆角块」。收到 32px 高 / 8px 圆角 / 13px 字，
   与卡片 16px 圆角成同心圆角阶梯；移动端仍由 v2.css 的 44px min-height 兜触控。 */
.btn-primary {
  display: inline-flex; align-items: center; justify-content: center; gap: 7px;
  height: 32px; padding: 0 14px; border-radius: var(--wf-radius-md);
  /* 实色主按钮：蓝渐变与 30% 蓝色发光投影一并退役（按钮不承担层级，用留白表达） */
  background: var(--blue);
  /* 深色模式下品牌蓝底的文字必须是纯白：显式钉 token，不靠继承翻转 */
  color: var(--text-on-primary); font-size: calc(13px * var(--mk-fs-scale)); font-weight: 700;
  cursor: pointer;
  transition: transform 0.18s ease, background 0.18s ease;
}
.btn-primary:not(:disabled):active { transform: scale(0.98); }
.action__today { display: flex; align-items: center; gap: 10px; min-width: 0; }
/* P1-6（2026-10-04）：span 须可收缩（flex-shrink+min-width:0+ellipsis），否则 nowrap 文案
   在 390 视口把整行撑出屏（实测溢出 107px、「去处理」按钮落在屏外不可点） */
.action__today span { font-size: calc(12px * var(--mk-fs-scale)); color: var(--faint); white-space: nowrap; font-variant-numeric: tabular-nums; flex-shrink: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
/* 今日任务状态签：与「路径总进度」分属两种读数，单独一枚带标 chip 区分（2026-12-20 P1） */
.action__today .action__today-state {
  flex: none; overflow: visible; text-overflow: clip;
  padding: 1px 7px; border-radius: var(--wf-radius-sm);
  font-size: calc(12px * var(--mk-fs-scale)); font-weight: 700; line-height: 1.5;
  color: var(--muted); background: color-mix(in srgb, var(--ink) 6%, transparent);
}
.action__today .action__today-state--doing { color: var(--blue-deep); background: color-mix(in srgb, var(--blue) 11%, transparent); }
.action__today .action__today-state--done { color: var(--green-ink); background: color-mix(in srgb, var(--green) 12%, transparent); }
/* 调控提醒位（2026-09-27）：有要拍板的调整时在行动卡就地露头，蓝色弱底不抢主 CTA */
.action__control {
  display: flex; align-items: center; gap: 7px;
  max-width: 100%;
  padding: 9px 12px;
  border: 1px solid color-mix(in srgb, var(--blue) 28%, transparent);
  border-radius: var(--wf-radius-md);
  background: color-mix(in srgb, var(--blue) 6%, transparent);
  font-size: calc(12.5px * var(--mk-fs-scale)); color: var(--muted);
  text-decoration: none;
  transition: border-color 0.15s ease, background 0.15s ease;
}
.action__control:hover { border-color: color-mix(in srgb, var(--blue) 50%, transparent); background: color-mix(in srgb, var(--blue) 10%, transparent); }
.action__control > svg { color: var(--amber-ink); flex: 0 0 auto; }
/* 两行截断（2026-10-08 用户侧走查）：单行时 390 档这项只有 239px，「去处理」占掉右侧后
   路径名被切在中间（「AI 建议调整「PyTorch 图像分类论…」」）—— 路径名恰是这句话的信息核心。
   按「宁可多占一行，也不要把文案压到读不全」的口径放宽到两行，行高随内容长。 */
.action__control-text {
  flex: 1; min-width: 0; overflow: hidden;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
}
.action__control b { color: var(--blue-deep); font-weight: 800; white-space: nowrap; }
.action__examples { display: grid; gap: 8px; }
.action__examples-label { margin: 0; font-size: calc(12.5px * var(--mk-fs-scale)); font-weight: 600; line-height: 1.5; color: var(--muted); }
.action__examples-list { display: flex; flex-wrap: wrap; gap: 8px; min-width: 0; }
/* R14：取代 R13 下划线文字链——浅蓝底 + 1px 蓝边 + 圆形箭头，一眼像可点控件；仍是原生 <a href="…?seed=…">。
   40px 高（36–44 热区档），文案变长时换行并撑高热区；≤560 一列满宽 44px 更好点。 */
.example {
  display: inline-flex; align-items: center; justify-content: space-between; gap: 8px;
  min-height: 40px; max-width: 100%; min-width: 0; padding: 7px 9px 7px 12px;
  border: 1px solid color-mix(in srgb, var(--blue) 50%, var(--line)); border-radius: var(--wf-radius-md);
  background: color-mix(in srgb, var(--blue) 8%, var(--surface));
  color: var(--blue-deep); font-size: calc(13px * var(--mk-fs-scale)); font-weight: 600; line-height: 1.35;
  text-decoration: none; cursor: pointer; transition: background 0.16s ease, border-color 0.16s ease, box-shadow 0.16s ease;
}
.example__text { min-width: 0; overflow-wrap: anywhere; }
.example__go { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 22px; height: 22px; border-radius: 50%; background: color-mix(in srgb, var(--blue) 12%, transparent); color: var(--blue-deep); transition: background 0.16s ease, color 0.16s ease, transform 0.16s ease; }
.example:hover { border-color: color-mix(in srgb, var(--blue) 85%, var(--line)); background: color-mix(in srgb, var(--blue) 14%, var(--surface)); box-shadow: var(--wf-shadow-raised); }
.example:hover .example__go { background: var(--blue); color: var(--text-on-primary); transform: translateX(2px); }
.example:active { background: color-mix(in srgb, var(--blue) 18%, var(--surface)); }
.example:focus-visible { outline: 2px solid var(--blue); outline-offset: 2px; border-color: color-mix(in srgb, var(--blue) 85%, var(--line)); background: color-mix(in srgb, var(--blue) 14%, var(--surface)); }
@media (max-width: 560px) { .action__examples-list { display: grid; grid-template-columns: minmax(0, 1fr); } .example { min-height: 44px; } }
/* 上次规划回访条（R13）：与 /goal-conversation 恢复卡同一视觉语言：弱蓝边 + 标签 + 摘要 + 去路。 */
.action__resume {
  display: flex; align-items: center; gap: 10px;
  min-width: 0; min-height: 44px; padding: 8px 12px;
  border: 1px solid color-mix(in srgb, var(--blue) 26%, var(--line));
  border-radius: var(--wf-radius-lg); background: var(--surface);
  text-decoration: none; transition: background .15s ease, border-color .15s ease;
}
.action__resume:hover { border-color: color-mix(in srgb, var(--blue) 48%, transparent); background: color-mix(in srgb, var(--blue) 4%, var(--surface)); }
.action__resume-tag { flex: none; display: inline-flex; align-items: center; height: 22px; padding: 0 7px; border-radius: var(--wf-radius-sm); background: color-mix(in srgb, var(--blue) 10%, transparent); color: var(--blue-deep); font-size: calc(12px * var(--mk-fs-scale)); font-weight: 700; white-space: nowrap; }
.action__resume-text { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: calc(13px * var(--mk-fs-scale)); font-weight: 600; color: var(--ink); }
.action__resume-go { flex: none; font-size: calc(13px * var(--mk-fs-scale)); font-weight: 700; color: var(--blue-deep); white-space: nowrap; }

/* ---------- 路径进度卡 ---------- */
/* 双列等高：右侧路径卡随左卡拉齐底边，避免下方留 100px+ 凹陷（2026-10-29 外部评审）。
   卡内用 space-between 把尾部动作压到底部，空白集中在中段而不是页面上。 */
.path { padding: 16px; display: flex; flex-direction: column; gap: 14px; align-self: stretch; justify-content: space-between; }
.path__head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
.path__title strong { font-size: calc(16px * var(--mk-fs-scale)); }
.path__sub { display: block; margin-top: 3px; font-size: calc(12px * var(--mk-fs-scale)); color: var(--faint); }
/* 路径状态签（进行中 / 已完成 / 生成中）：同样是纯状态说明而非按钮，
   2026-11-06 去肥胖化到 22px 高 / 6px 圆角 / 无描边的紧凑方签；
   数值与 v2.css 全局 `.v2-page .badge` 保持同一组（谁后注入都不跳档）。 */
.badge {
  display: inline-flex; align-items: center; flex: none;
  height: 22px; padding: 1px 6px;
  border: 0; border-radius: var(--wf-radius-sm);
  font-size: calc(12px * var(--mk-fs-scale)); font-weight: 600; line-height: 1; white-space: nowrap;
}
.badge--blue { color: var(--blue-deep); background: color-mix(in srgb, var(--blue) 10%, transparent); }
.badge--red { color: var(--red-ink); background: color-mix(in srgb, var(--wf-color-danger) 12%, transparent); }
/* 页脚吸底：.path 已用 align-self:start 按内容定高（走查 2026-10-08 #73），正常情况下
   margin-top:auto 无余量可吸；保留它作为「若哪天去掉 align-self、卡片又被拉伸」时的兜底，
   避免分隔线+进度条重新悬在半空。 */
.path__foot { border-top: 1px solid var(--line); padding-top: 12px; display: grid; gap: var(--wf-space-2); margin-top: auto; }
.path__progress { height: 8px; border-radius: var(--wf-radius-pill); background: color-mix(in srgb, var(--line) 55%, transparent); overflow: hidden; }
.path__progress i { display: block; height: 100%; border-radius: var(--wf-radius-pill); background: linear-gradient(90deg, var(--blue), var(--cyan)); transition: width var(--wf-duration-slow) var(--wf-ease-out); }
/* R15：长阶段说明可能挤折「路径总进度 0%」→ 读数 nowrap，说明收缩换行。 */
.path__nums { display: flex; justify-content: space-between; align-items: flex-start; gap: 10px; font-size: calc(12px * var(--mk-fs-scale)); color: var(--muted); }
.path__nums-pct { flex: 0 0 auto; white-space: nowrap; font-variant-numeric: tabular-nums; }
.path__nums-note { min-width: 0; text-align: right; overflow-wrap: anywhere; }
</style>

<style scoped>
/* ---------- 近 7 天节奏 ---------- */
/* 基础卡样式必须在 ≥1024 的等高规则之前声明：媒体块里同优先级的 align-content
   若被后面的基础规则覆盖，周节奏会贴顶、卡底留一大块空白。 */
.week { padding: 16px 20px; display: grid; gap: var(--wf-space-3); align-content: start; }
/* PC 双栏一屏（2026-11-29 定稿）：≥1024 左 61% = 今日行动，右 39% = 近 7 天节奏，
   两卡拉伸到同高——行动卡靠 foot 的 margin-top:auto 把动作区沉底，周节奏用
   space-between 把成就提示压到卡底，中段不再出现某一列提前结束的空白。
   窄屏（≤1023）一列全宽流：行动 → 周节奏 → 路径条。 */
@media (min-width: 1024px) {
  .dash__main {
    display: grid;
    grid-template-columns: minmax(0, 1.55fr) minmax(340px, 1fr);
    gap: var(--wf-space-4);
    align-items: start;
  }
  /* 兜底：页头/提示条等直接子块仍满宽 */
  .dash__main > * { grid-column: 1 / -1; }
  /* 双栏两列显式落位：行动与周节奏同起一行。
     不写行号的话，auto-placement 会把提示条排到周节奏之下（实测掉到页面中段）。 */
  .greet { grid-row: 1; }
  .tip { grid-row: 2; }
  .dash__left { grid-column: 1; grid-row: 3; align-self: stretch; align-items: stretch; }
  .week { grid-column: 2; grid-row: 3; align-self: start; align-content: start; }
  .pathrail { grid-column: 1 / -1; grid-row: 4; }
}

/* ---------- 日历：学习台只留 7 天横条 ----------
   整月热力与按日流水归个人中心「学习历史」；这里点日期直接带 ?date= 跳过去。 */
.cal { display: grid; gap: 6px; }
.cal__wks {
  display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 5px;
  font-size: calc(12px * var(--mk-fs-scale)); font-weight: 700; color: var(--faint); text-align: center;
}
.cal__grid { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 5px; }
.cal__cell {
  display: grid; place-items: center; gap: 2px;
  min-height: 46px; padding: 5px 2px;
  border: 1px solid transparent; border-radius: var(--wf-radius-lg);
  background: color-mix(in srgb, var(--line) 45%, transparent);
  color: var(--muted); font: inherit; font-size: calc(12px * var(--mk-fs-scale)); font-weight: 700;
  cursor: pointer;
  transition: background 0.14s ease, border-color 0.14s ease, color 0.14s ease;
}
.cal__cell b { font-size: calc(13px * var(--mk-fs-scale)); font-weight: 800; font-variant-numeric: tabular-nums; }
.cal__min {
  max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  font-size: calc(12px * var(--mk-fs-scale)); font-weight: 400; color: var(--faint); font-variant-numeric: tabular-nums;
} /* 脏数据（如单日 1622 分）不破格 */
.cal__cell:hover { border-color: color-mix(in srgb, var(--blue) 30%, transparent); }
.cal__cell--today { border-color: color-mix(in srgb, var(--blue) 45%, transparent); }
/* 热力色阶（原型 394-396）：h1 14% / h2 32% / h3 实色蓝；h0 = 无记录仍给可读灰 */
.cal__cell--h0 { color: color-mix(in srgb, var(--muted) 85%, transparent); }
.cal__cell--h0 b { color: var(--muted); }
.cal__cell--h1 { background: color-mix(in srgb, var(--blue) 14%, transparent); color: var(--blue-deep); }
.cal__cell--h2 { background: color-mix(in srgb, var(--blue) 32%, transparent); color: var(--blue-deep); }
.cal__cell--h3 { background: var(--blue); color: var(--text-on-primary); }
.cal__cell--h3 .cal__min { color: var(--text-on-primary); opacity: 0.85; }
/* 区块级数据源失败提示（区别于空态：失败可见，不伪装成无数据） */
.dash__source-fail {
  padding: 14px 16px;
  font-size: calc(12.5px * var(--mk-fs-scale)); font-weight: 400; line-height: 1.5;
  color: var(--muted);
  background: color-mix(in srgb, var(--amber) 8%, transparent);
  border: 1px dashed color-mix(in srgb, var(--amber) 35%, transparent);
  border-radius: var(--wf-radius-lg);
}
.dash__source-retry {
  margin-left: 8px; padding: 0 10px; height: 30px;
  font-size: calc(12px * var(--mk-fs-scale)); font-weight: 600; color: var(--blue-deep);
  background: none; border: 1px solid color-mix(in srgb, var(--blue) 35%, transparent);
  border-radius: var(--wf-radius-md); cursor: pointer;
}
.dash__source-retry:hover { background: color-mix(in srgb, var(--blue) 8%, transparent); }
.week__stats { display: flex; gap: 18px; font-size: calc(12px * var(--mk-fs-scale)); color: var(--muted); flex-wrap: wrap; }
.week__stats b { color: var(--ink); }

/* ---------- 激励小卡 ---------- */
/* 激励行（批17）：原 side-stack 两张 mini 卡压平为周节奏卡内的两行提示 */
.week__notes { display: grid; gap: 6px; border-top: 1px dashed var(--line); padding-top: 10px; }
.week__note {
  margin: 0; display: flex; align-items: center; gap: var(--wf-space-2);
  font-size: calc(12.5px * var(--mk-fs-scale)); color: var(--muted);
}
.week__note svg { flex-shrink: 0; color: var(--amber); }
.week__note--achv svg { color: var(--accent); }
/* R13：成就提示可点 → /user/achievements（整行链接；hover 变蓝 + 下划线加深，不增占位高度）。 */
.week__note--link { color: var(--muted); text-decoration: none; border-radius: var(--wf-radius-sm); transition: color .15s ease; min-height: 36px; display: inline-flex; align-items: center; }
.week__note--link:hover { color: var(--blue-deep); }
.week__note--link:hover .week__note-text { text-decoration: underline; text-underline-offset: 3px; text-decoration-color: color-mix(in srgb, var(--blue) 45%, transparent); }
/* 成就提示分三段（名称 / 条件 / 进度）：窄屏只在段边界折行，「进度 4/5」整体带走；
   两段之间靠 8px 间距分家，不再用「·」——它在 320 会成为新行的第一个字符。 */
.week__note-text { min-width: 0; }
.week__note-goal { margin-left: 8px; }
.week__note-progress { white-space: nowrap; margin-left: 8px; }
/* 状态弱入口（2026-11-29）：纯灰字链接，不抢周节奏的读数；36px 触控带保留 */
.week__state {
  align-self: start;
  display: inline-flex; align-items: center;
  min-height: 36px; padding: 0;
  font-size: calc(12px * var(--mk-fs-scale)); color: var(--faint);
  text-decoration: none;
  transition: color 0.15s ease;
}
.week__state:hover { color: var(--blue-deep); }

/* ---------- 响应式 ---------- */
/* 断点取 1023：与 PC 双栏（min-width: 1024）严丝合缝。若仍留在 1100，
   1024~1100 之间会同时吃到「双栏」与「单列 + 移动端内边距」两套规则，
   卡片左缘轨道在这种半宽档会跳一档。 */
@media (max-width: 1023px) {
  /* 单列轨道用 minmax(0,1fr) 而非 1fr：1fr = minmax(auto,1fr)，下限仍是内容 min-content，
     折叠区里的 nowrap 内容会顺着这条链把整页顶宽（展开态 390→538px、居中按钮被迫右移）。 */
  .dash__left { grid-template-columns: minmax(0, 1fr); }
  /* 进行中路径：窄屏按 190px 自动减列（390 单列、平板 2–3 列），不再固定 3 列硬挤 */
  .pathrail__list { grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); }
  /* 卡内标题按基线收到 14px——16px 比路径页卡标题（用户点过名的 15.5px 档）还大一档 */
  .action__title { font-size: calc(14px * var(--mk-fs-scale)); line-height: 1.4; }
  .dash__main { padding: 16px 14px 32px; }
  /* 眉题行在窄屏保持同行（原 .greet{flex-direction:column} 把日期与药丸拆成两行，
     白吃 ~40px）；日期优先省略，药丸 flex:none 不缩 */
  .greet { gap: 2px; }
}
/* 1024–1100：路径/状态/个人中心在这一档都收到 14px 内衬；学习台若留在 28px，
   切页时卡片左右各缩进 14px（1024 实测 69 vs 55）。只收横向，纵向密度不变。 */
@media (min-width: 1024px) and (max-width: 1100px) {
  .dash__main { padding-left: 14px; padding-right: 14px; }
}
</style>

<style scoped>
/* ---------- 交互补充 ---------- */
a.btn-primary { text-decoration: none; }

</style>

<style scoped>
/* R13：骨架占满 .dash__main 内容列（原先 justify-items:center 把 SkeletonLoader 缩成 120px 居中窄条，
   加载完再弹到 1125px 全宽）。上下 padding 也撤掉，骨架与最终内容同一起跑线。 */
.dash__loading { display: grid; width: 100%; min-width: 0; }
.badge--green { color: var(--green-ink); background: color-mix(in srgb, var(--wf-color-success) 12%, transparent); }
.badge--cyan { color: var(--cyan-ink); background: color-mix(in srgb, var(--cyan) 14%, transparent); }
/* 原型 wf-pathcard__foot .wf-btn--link（361）：左对齐的纯文字 link，
   分隔线只由 .path__foot 提供一条，本元素不再自带 border-top */
.path__detail-link {
  font-size: calc(12.5px * var(--mk-fs-scale)); font-weight: 700; color: var(--blue-deep);
  text-decoration: none; justify-self: start;
}
.path__detail-link:hover { text-decoration: underline; }
.pathrail__item--extra { display: none; }

/* 2026-11-30 大屏验收：常规档仍只露 6 条；≥1800×1150 放出第 7–15 条。 */
@media (min-width: 1800px) and (min-height: 1150px) {
  .pathrail__item--extra { display: grid; }
  .dash__main { row-gap: var(--wf-space-5); padding-top: 28px; }
  .pathrail { padding: 16px 20px; }
}

/* 2K/4K@150（≈2560×1300~1440）高视口：路径够多时让「进行中路径」吃掉剩余高度，
   页脚继续吸底。这样既没有页脚悬空，也不会在路径条与页脚之间留下大峡谷。
   4K@100（≥1900 高）不拉伸：15 条自然高度已够，强行铺满会让单卡过高。 */
@media (min-width: 1800px) and (min-height: 1150px) and (max-height: 1600px) {
  .dash__main {
    grid-template-rows: auto auto auto minmax(0, 1fr);
  }
  .pathrail--fill {
    align-self: stretch;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }
  .pathrail--fill .pathrail__list {
    flex: 1;
    grid-auto-rows: minmax(48px, 1fr);
  }
}
.dash__main { width: 100%; }

</style>

<style scoped>
/* 分级底色（Vue 多于原型的部分）：与 .tip 一致走纯色，不再用渐变 */
.tip--recover { border-color: color-mix(in srgb, var(--accent) 28%, transparent); background: color-mix(in srgb, var(--accent) 8%, transparent); }
.tip--recover .tip__icon { color: var(--accent); }
.tip--warn { border-color: color-mix(in srgb, var(--amber) 30%, transparent); background: color-mix(in srgb, var(--amber) 9%, transparent); }
.tip--warn .tip__icon { color: var(--amber); }
.tip--attention { border-color: color-mix(in srgb, var(--red) 25%, transparent); background: color-mix(in srgb, var(--red) 7%, transparent); }
.tip--attention .tip__icon { color: var(--red-ink); }
</style>

<style scoped>
/* 超长机器生成标题：两行截断（.pcard__title/.hero h1 是旧版遗留选择器，已随卡片退役） */
.path__title strong {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
</style>


<style scoped>
/* 移动端防横向溢出 */
.action__eyebrow { flex-wrap: wrap; row-gap: var(--wf-space-1); }
.action__from { min-width: 0; overflow-wrap: anywhere; }
/* 2026-11-24：390 实测眉标排不下，出处会被挤到第二行独占一排（阶段标签再行）。
   窄屏收起行动卡的次要出处（卡底已有「路径详情」），只留「今日行动 + 阶段标签」一行；
   失败/生成卡的出处是唯一眉标，保留。 */
@media (max-width: 640px) {
  .action:not(.action--alert):not(.action--gen) .action__from { display: none; }
}
@media (max-width: 1100px) {
  /* greet__sub 已降级成日期行里的 inline 续写（.greet__date 承担 nowrap 省略号），
     原「独占一行 + line-clamp」的移动端覆写随之退役——父级是 inline span，
     display:-webkit-box 会在 nowrap 行里另起一块，反而把日期行撑破 */
  .action__title { overflow-wrap: anywhere; }
}
</style>

<style scoped>
/* 移动端：近 7 天条 7 列收缩适配窄屏
   节奏区改常显（2026-09-27）后 .day 进入 mobile:spec 口径：375 下 7 列每格
   只有 ~44px 宽，格子高度不足 44——按「日历格子属次级交互」的分级口径补
   min-height ≥44 并垂直铺满（手势目标=整格），格子视觉（28px 数字块）不变。 */
@media (max-width: 1100px) {
  .week { padding: 16px 14px; }
  .cal__grid { gap: 5px; }
  .cal__cell { padding: 6px 2px 8px; min-height: 44px; align-content: space-between; }
}
</style>

<style scoped>
/* ---------- 暗色模式覆写 ----------
   底色类元素（进度条轨道 / zone 空档 / chip）已直引 var(--line)/var(--canvas) 等令牌，
   随主题自动翻转，原 rgba(230,237,247,…) 暗色覆写整块退役。 */
</style>

<style scoped>
/* ===== 移动端密度（2026-09-24）=====
   判据：卡片内边距 12–16px、大留白（空态/加载）≤32px、移动端规则不写 <12px。
   实测 390 下：.action 22×26（首屏最大一块，403px 高）、.path 20×22（542px）、加载态 64px。
   必须放在文件末尾：同权重下后出现者胜，写进前面那个移动块会被它后面的基础规则吃掉。
   断点取 1100，与底部 tab 条一致（见 v2.css 里 901~1100 段的说明）。
   不动的：.badge/.quick__body small 这类桌面本来就是 11–11.5px 的微标签——单方面放大后
   手机上同一个元素比桌面还大，而且卡片会变高，与密度目标相反。 */
@media (max-width: 1100px) {
  /* 卡内节奏同步收：内边距基座已是 16（横向再由下面的「归一」规则锁 16），移动端
     余下的开销只有 gap（行动卡 10 / 路径卡 14）与页脚按钮行的 12 */
  .action { gap: var(--wf-space-2); }
  .action--empty { padding: 14px 16px; }
  .action__footer { gap: var(--wf-space-2); }
  /* 调控提醒行是触屏上的跳转入口，抬到 44 触控带（mobile:spec lt44 口径） */
  .action__control { min-height: 44px; }
  .path { padding: 14px 16px; gap: var(--wf-space-3); }
  .path__title strong { font-size: calc(14px * var(--mk-fs-scale)); }
  /* 列间距 5→3：375 下七列每格从 40.6 放到 42.3，格内文字多留 2px。
     2026-11-25：今日格文案由「待点亮」收成「今天」——320 下格子内宽只有 29px，
     三字 36px 会被省略成「待…」；两字在任何一档都完整。 */
  .cal__grid { column-gap: 3px; }
  .cal__wks { column-gap: 3px; }
}

/* ---------- ≤1100 密度补齐（2026-09-25 移动框架批8） ---------- */
@media (max-width: 1100px) {
  /* ── 卡内边距归一（2026-09-26 用户侧对齐走查）─────────────────────────
     .card 基座（1414 行）只给背景/边框/圆角/阴影，内边距一直是每张卡自己写，
     移动块再各覆盖一次：.action 18 / .path 16。同宽全宽卡堆在同一列里，
     内容左缘落在不同轨道上——眼睛看到的不是「某张卡留白不对」，
     而是「这几张卡没对齐」，比差 8px 更刺眼。
     统一到 16（本页多数派，也落在「大卡 16」的密度口径内），只动横向：竖向内边距
     是行间节奏、不是对齐轨道，不动。 */
  .dash__main .card,
  .dash__main .tip {
    padding-left: 16px;
    padding-right: 16px;
  }

  /* ── 手势目标补齐到 40px（LY17：下两处 375 实测 36–38）──────────────────
     只加最小高度与居中，不动字号与视觉。 */
  .link-muted {
    min-height: 40px;
    display: inline-flex;
    align-items: center;
  }
  .path__detail-link {
    min-height: 40px;
    display: flex;
    align-items: center;
    justify-content: center;
  }
}

</style>
