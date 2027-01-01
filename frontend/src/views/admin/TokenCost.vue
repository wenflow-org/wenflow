<template>
  <div class="mk-page tc-page">
    <!-- 页头：页名 + 动作区（账号范围 / 时间窗 / 统计方式 / 导出）；读数归下方 KPI 卡，页头不复述。 -->
    <MkPageHead title="成本分析" :sub="statsAt ? `统计截至 ${statsAt} · ${appTimeZoneLabel(summary?.timeZone)}` : ''">
      <template #actions>
        <!-- 账号口径（2026-12-05 统一为全站三段器）：真实 / 测试 / 全部，与学习业务五页共用
             ScopeSegmentedControl（明暗差材质、与工具条同档高度）；顺序与其他页一致。 -->
        <ScopeSegmentedControl
          :model-value="scopeSegValue"
          :labels="['真实', '测试', '全部']"
          :title="scopeHint"
          @update:model-value="setScopeSeg"
        />
        <!-- 时间窗口：与执行日志同一控件（维度下拉），按钮本身已写「近 7 天」，不再加前缀。 -->
        <MkSelect
          v-model="rangeSelect"
          aria-label="时间范围"
          :options="rangeOptions"
        />
        <!-- 比例口径（2026-12-05）：整页一个开关，趋势柱与三表同源；只留当前值「按成本」。
             OPS-03：未配置单价时由 useCostFallback 自动回落「按 Token」（用户手动选过不覆盖）。 -->
        <MkSelect
          v-model="shareBySelect"
          aria-label="统计方式"
          :options="shareByOptions"
        />
        <!-- 导出报表：当前窗口三张明细表合一个 CSV，客户端生成 -->
        <button type="button" class="mk-btn mk-btn--sm" :disabled="!summary || summaryEmpty || !bySkill.length" @click="exportCsv">
          导出报表
        </button>
        <!-- 刷新走顶栏广播（liveRefreshSeq → refreshAll），页头不再出第二颗 -->
      </template>
    </MkPageHead>

    <!-- 调用成本已收编进概览 KPI 区（第一张卡）；加载失败态 tone="error" + 重试 actionBusy。 -->
    <MkEmptyState
      v-if="loadFailed && !summary"
      tone="error"
      min
      title="Token 成本数据加载失败"
      description="用量统计加载失败。可更换时间范围重试，或稍后再来。"
      action-text="重试"
      action-busy-text="重试中…"
      :action-busy="loading"
      @action="() => load(true)"
    />

    <!-- 首载骨架：KPI 卡 + 趋势图 + 排行占位（对齐全站 MockSkeleton 语言） -->
    <template v-else-if="!summary && loading">
      <!-- 冷载反馈（F8-3）：全表聚合冷载可达 20s+，8s 后给一句「仍在计算」，避免长时间只有
           骨架被读成卡死（热载命中 5min TTL 缓存 <1s，不会触发） -->
      <p v-if="slowLoad" class="mk-card__note" role="status">正在统计近 {{ days }} 天调用记录，首次可能需数十秒…</p>
      <AdminKpiStrip label="成本读数（加载中）">
        <div v-for="i in 4" :key="i" class="mk-kpi tc-skel-kpi"><MkSkeleton w="60%" :h="26" /><MkSkeleton w="40%" :h="12" /></div>
      </AdminKpiStrip>
      <section class="mk-card">
        <div class="mk-card__head"><MkSkeleton w="180" :h="14" /></div>
        <MkSkeleton class="tc-skel-pad" variant="bars" :count="7" :h="150" :radius="4" />
      </section>
      <section class="mk-card">
        <div class="mk-card__head"><MkSkeleton w="180" :h="14" /></div>
        <MkSkeleton class="tc-skel-pad" variant="rows" :count="4" :h="22" :radius="8" />
      </section>
    </template>

    <!-- 加载完成（含空窗口）：后端 getSummary 恒返回对象，「!summary」整页空态不可达——空窗口
         保留 KPI 摘要带（— / 0）并在下方渲染一次 MkEmptyState，避免整页塌缩成孤立按钮 -->
    <template v-else>
      <template v-if="summaryEmpty">
        <AdminKpiStrip label="成本读数">
          <MkKpi label="调用成本" value="—" tone="muted" :hint="costHintShort" />
          <MkKpi label="已定价调用" value="0 次" tone="muted" />
          <MkKpi label="总 Token" value="0" tone="muted" />
          <MkKpi label="失败" value="0" tone="muted" />
        </AdminKpiStrip>
        <MkEmptyState
          min
          title="这个时间窗没有调用"
          :action-text="days !== 90 ? '看近 90 天' : '去执行日志'"
          @action="days !== 90 ? (days = 90) : goExecLogs()"
        />
      </template>
      <template v-else>
      <!-- 刷新失败但仍有上次结果：不把旧数当新数静默展示（#72 P-47） -->
      <div v-if="loadFailed" class="mk-alert mk-alert--row tc-error" role="alert">
        <span class="mk-alert__msg">成本数据刷新失败，以下为上次加载结果</span>
        <button type="button" class="mk-alert__btn" :disabled="loading" @click="load(true)">{{ loading ? '重试中…' : '重试' }}</button>
      </div>
      <!-- OPS-03：未配置模型单价 → 页级统一提示（KPI 之上）+ 自动回落按 Token；见 tokenCostPricingFallback.ts -->
      <TcPricingNotice v-if="costUnavailable" :switched="shareBy === 'tokens'" @config="goModelConfig" />
      <!-- 概览卡（共享 .mk-kpi-grid + MkKpi）：调用成本 / 已定价调用 / 总 Token / 失败。
           2026-12-04：每卡大数字下补一行副指标（缓存省 / 缓存命中 / 失败率），
           把卡右半边的空洞填成可核对的分母；副指标走 valueNote（行内注记），不新开一行。 -->
      <AdminKpiStrip label="成本读数">
        <MkKpi
          label="调用成本"
          :value="costLoading ? '…' : costFailed ? '加载失败' : costUsd !== null ? `≈ $${fmtCostUsd(costUsd)}` : '—'"
          :value-note="cacheSavedNote"
          :tone="costFailed ? 'warn' : pricingMissing ? 'muted' : ''"
          :hint="costHintShort"
          :clickable="!costLoading && !costFailed"
          @click="goModelConfig()"
        />
        <MkKpi
          label="已定价调用"
          :value="loadFailed && !summary ? '—' : summary ? `${costPricedCalls.toLocaleString()} 次` : '—'"
          :value-note="unpricedCallsNote"
          :note-wrap="unpricedCallsNote.length > 16"
          :tone="loadFailed && !summary ? 'muted' : ''"
          :title="pricedCallsHint"
        />
        <MkKpi
          label="总 Token"
          :value="loadFailed && !summary ? '—' : summary ? fmtTokens(summary.totals.tokens) : '—'"
          :value-note="cacheHitNote"
          :tone="loadFailed && !summary ? 'muted' : ''"
          :hint="loadFailed && !summary ? '数据加载失败，Token 用量暂不可用' : ''"
          :title="summary ? `输入 ${fmtTokens(summary.totals.promptTokens)} · 输出 ${fmtTokens(summary.totals.completionTokens)}（只读读数）` : undefined"
        />
        <MkKpi
          label="失败"
          :value="loadFailed && !summary ? '—' : failedCallsText"
          :value-note="failedPctNote"
          :tone="loadFailed && !summary ? 'muted' : failedCalls > 0 ? 'bad' : ''"
          :hint="loadFailed && !summary ? '数据加载失败，失败数未知' : failedHintShort"
          :clickable="!(loadFailed && !summary) && failedCalls > 0"
          @click="failedCalls > 0 && goFailedLogs()"
        />
      </AdminKpiStrip>

      <!-- 第 2 层（2026-12-04 用户排版重构）：左 62% 趋势图 + 右 38% 模型排行。
           原先四层通栏上下堆叠，7 根柱子横穿 1600px 拉得很散，底部模型排行被挤出首屏、
           又要陪左侧 5 行高的用户排行拉长，下半截空出大片黑底。
           合成一排后：柱子收进 62% 立刻紧致，模型卡高度天然与柱图持平。 -->
      <div class="tc-toprow">
      <section class="mk-card tc-card--trend">
        <div class="mk-card__head">
          <!-- 卡头 = 标题 + 单位；右侧只留跨页跳转。
               零值列的柱顶「·」（OvBars 的零值写法，见该组件的 sparse/num 约定）原先靠卡头一句
               「柱顶『·』表示当天没有 Token 用量」解码——那是给图例找的补丁（2026-11-02 评审）。
               2026-11-03 收进柱自己：零值列的 title 直接写「当天没有 Token 用量」，鼠标悬到哪根柱
               就在哪根上得到答案，卡头不必替图表说话。 -->
          <div class="tc-card-head__main">
            <h3 class="mk-card__title">近 {{ days }} 天用量趋势</h3>
            <span class="mk-card__meta">
              {{ shareBy === 'cost'
                ? '单位：USD · 按模型单价估算（含今天）'
                : '单位：Token · 每日用量（含今天）' }}
            </span>
          </div>
          <div class="tc-head-links">
            <button type="button" class="mk-link" @click="goExecLogs()">逐调用明细 →</button>
          </div>
        </div>
        <!-- 无逐日数据时给一句事实（逐日合计与 KPI 总 Token 同源，不再重复念） -->
        <p v-if="!trend.length" class="mk-card__note tc-card__note">近 {{ days }} 天暂无调用记录。</p>
        <!-- 趋势柱：走全 admin 统一图表语言 OvBars（2026-09-29 自 MkChart/ECharts 换入）。
             2026-12-04：柱宽上限 34px（收进 62% 宽后 64px 会把 7 天排成 7 块板砖），
             数值与日期随列居中，整条柱带不再横穿整卡。 -->
        <!-- 图表区内衬（审核 #130）：OvBars 原直挂 .mk-card 无左右内边距，柱带与「今日」高亮列
             贴到卡片圆角边缘（1px），与同卡卡头 16px / 下方明细表 14px 不同档；包一层与明细表同档内衬 -->
        <p v-if="shareBy === 'cost' && trendCostAllUnknown" class="mk-card__note tc-card__note">
          这个窗口的调用都还没有模型单价，无法按成本展示。
          <button type="button" class="mk-link" @click="goModelConfig">去配置单价 →</button>
        </p>
        <div v-else class="tc-trendbody">
          <!-- 30 日档列宽只有 10~20px：原 show-nums + label-every=4 让 index28 与末列「今日」
               叠字被裁。30 日只稀显 0/10/20/末列日期，柱顶读数交给悬停 title；90 日同理。 -->
          <OvBars
            v-if="trend.length"
            :cols="trendCols"
            :bar-width="days <= 7 ? 34 : days <= 30 ? 18 : 8"
            :bar-max-width="days <= 7 ? 34 : 0"
            :show-nums="days <= 7"
            :label-every="days <= 7 ? 1 : days <= 30 ? 10 : 12"
            :min-bars-height="days <= 7 ? 168 : 150"
            :gridlines="4"
            :y-ticks="costYTicks"
          />
        </div>
        <!-- 趋势卡尾 note（审核 #111）：原由 trend.reduce 求和，与 KPI 的 totals 在非整日窗口
             （窗口头部不足一日的行只进总量）下同屏两值（7 天窗 224218 vs KPI 224298）。
             改为与 KPI 同源的 totals 渲染，全页同一事实只用一个数据源。 -->
      </section>

      <section class="mk-card tc-card--models">
        <div class="mk-card__head">
          <h3 class="mk-card__title">模型用量排行</h3>
          <div class="mk-card__head-right">
            <!-- 采集口径（2026-12-05）：向量 / 决策模型不走 LLM 网关，不落调用日志、
                 也没有 token 列——不在本页统计范围。写清楚，避免被读成漏采。 -->
            <span class="mk-card__meta" title="只统计经 LLM 网关的对话模型调用。向量模型与决策模型不经过该网关，不计入本页">仅对话模型</span>
          </div>
        </div>
        <TcModelList
          v-if="byModel.length"
          :items="byModel"
          :total-tokens="totalTokens"
          :share-by="shareBy"
          :total-usd="costUsd ?? 0"
          @config-pricing="goModelConfig"
        />
        <p v-else class="mk-empty--line">暂无数据。</p>
      </section>
      </div>

      <!-- 按 Skill 成本明细（原型 renderCost 1778-1784：Skill/调用/Token 用量/成本/占比 五列，
           占比 = meter + mono%）。后端 by-skill 条目已带成本桶（usd/pricedCalls/callsMissingPricing），
           故补真实金额列；单价未配置的 Skill 显式写「单价未配置」且不计入占比（不拿 0 冒充金额）。
           2026-10-14 用户评审两处改：① 成本列不再逐行复读「单价未配置」（状态词污染整页），
           行内一律暗灰 —，原因收进行 title 与卡头；② 原五列纯 fr 在宽屏把每个数值摊到
           自己列的最右（实测 996px 卡里 Skill 列 282px 只放 85px 文字），补 prompt/completion/均次
           Token 三列把横向空间填成数据（用户的「要么补列填满、要么别让列间空 500px」）。 -->
      <section class="mk-card tc-card tc-card--skill">
        <div class="mk-card__head">
          <h3 class="mk-card__title">{{ skillTableTitle }}</h3>
          <div class="mk-card__head-right">
            <span class="mk-card__meta" :title="skillScopeHintOf(directorySkillIds, directoryReady)">{{ skillScopeMetaOf(bySkill, directorySkillIds, directoryReady) }}</span>
            <!-- 未配置单价是可执行的配置缺口：与「调用成本」卡同落点，直接去补单价 -->
            <button v-if="skillAllUnpriced" type="button" class="mk-badge mk-badge--muted tc-unpriced" @click="goModelConfig">均未配置单价</button>
            <button v-else-if="skillUnpriced > 0" type="button" class="mk-badge mk-badge--muted tc-unpriced" @click="goModelConfig">{{ skillUnpriced }} 个未配置单价</button>
            <!-- 卡头 meta 已给出总数，展开钮只给动作，不再复读一遍「查看全部 25」 -->
            <button
              v-if="bySkill.length > skillLimit"
              type="button"
              class="tc-more"
              @click="skillAll = !skillAll"
            >
              {{ skillAll ? '收起' : '查看全部' }}
            </button>
          </div>
        </div>
        <div v-if="skillRows.length" class="tc-skilltable" :class="{ 'tc-skilltable--cost': shareBy === 'cost' }" role="table" :aria-label="skillTableTitle">
          <div class="tc-skilltable__head" role="row">
            <span role="columnheader">Skill</span>
            <span role="columnheader" class="tc-th--sortable" :aria-sort="skillAria('calls')" @click="toggleSkillSort('calls')">调用次数<i class="tc-th__caret" :class="skillCaret('calls')"></i></span>
            <span role="columnheader" class="tc-th--sortable" :aria-sort="skillAria('tokens')" @click="toggleSkillSort('tokens')">Token 用量<i class="tc-th__caret" :class="skillCaret('tokens')"></i></span>
            <span role="columnheader">输入</span>
            <!-- 缓存命中独立成列（2026-12-04）：原先「含缓存 X」塞在「输入」格里，
                 和「输出」粘成一串乱码，也让整行读不出命中率。 -->
            <span role="columnheader">缓存命中</span>
            <span role="columnheader">输出</span>
            <span role="columnheader">均次 Token</span>
            <span role="columnheader" class="tc-th--sortable" :aria-sort="skillAria('usd')" @click="toggleSkillSort('usd')">预估成本 (USD)<i class="tc-th__caret" :class="skillCaret('usd')"></i></span>
            <!-- 文案保持「占比」（表格契约锁定），口径由页头「占比口径」统一决定：
                 此前这里是「有成本按成本、无成本退回 Token」，而下面两排按 Token——
                 同页三套口径，多模型混跑时排序与条长互相打脸（2026-12-05 走查）。
                 DOM 文本保持「占比」，口径全称在 aria-label。 -->
            <span class="tc-share-head" role="columnheader" :aria-label="shareLabel">占比</span>
          </div>
          <!-- EG19：整行可点下钻，键盘等价 tabindex + Enter/Space（此前 div role=row 无 tabindex，键盘不可达） -->
          <div
            v-for="r in skillRows"
            :key="r.key"
            class="tc-skilltable__row"
            role="row"
            tabindex="0"
            @click="goSkillLogs(r)"
            @keydown.enter.prevent="goSkillLogs(r)"
            @keydown.space.prevent="goSkillLogs(r)"
          >
            <!-- Skill 列用**英文原名**（注册表 id，2026-11-10 用户要求）：
                 这列是「哪条链」的对号入座，执行日志、字段路由、Prompt 文件里都是这个 id；
                 中文显示名退到 title（需要认读时再看）。 -->
            <span class="tc-st__name" role="cell"><strong class="mono-id" :title="r.display || r.key">{{ r.key }}</strong><span v-if="skillScope(r) === 'out' || skillScope(r) === 'orchestrator'" class="tc-scope-badge" :title="skillScopeTitleOf(r.key, directorySkillIds, directoryReady)">{{ skillScopeLabelOf(r.key, directorySkillIds, directoryReady) }}</span></span>
            <span class="tc-st__num num-tabular" role="cell">{{ r.calls.toLocaleString() }}</span>
            <span class="tc-st__num num-tabular" role="cell">{{ fmtTokens(r.tokens) }}</span>
            <!-- 输入 / 缓存命中 / 输出三列各自独立（2026-12-04）：此前「含缓存」贴在输入格里，
                 和输出粘成「17.9M含缓存 8.2M732.9K」一串。命中率 = 缓存 ÷ 输入，无命中写 —。 -->
            <span class="tc-st__num tc-st__num--dim num-tabular" role="cell">{{ fmtTokens(r.promptTokens ?? 0) }}</span>
            <span class="tc-st__cached num-tabular" role="cell" :title="cachedTitle(r)">
              <template v-if="(r.cachedPromptTokens ?? 0) > 0">
                {{ fmtTokens(r.cachedPromptTokens) }}<em class="tc-st__cached-pct">({{ skillCachedPct(r) }})</em>
              </template>
              <template v-else>—</template>
            </span>
            <span class="tc-st__num tc-st__num--dim num-tabular" role="cell">{{ fmtTokens(r.completionTokens ?? 0) }}</span>
            <span class="tc-st__num tc-st__num--dim num-tabular" role="cell">{{ perCallTokens(r) }}</span>
            <span class="tc-st__cost num-tabular" :class="{ 'tc-st__cost--none': !hasCost(r) }" role="cell" :title="costBreakdownTitle(r)">{{ skillRowCost(r) }}</span>
            <span class="tc-st__share" role="cell">
              <span class="mk-minibar"><span class="mk-minibar__fill" :style="{ width: skillShareW(r) }"></span></span>
              <span class="tc-st__pct num-tabular">{{ skillSharePct(r) }}</span>
            </span>
          </div>
        </div>
        <p v-else class="mk-empty--line">暂无数据。</p>
      </section>

      <!-- 第 3 层（2026-12-04）：全宽用户排行。搜索框从卡内次行移进卡头右组，
           省掉一整行高度；表格与上方 Skill 明细共用同一列骨架（单行、输入/缓存/输出分列）。 -->
      <section class="mk-card tc-card">
        <div class="mk-card__head">
          <h3 class="mk-card__title">用户用量排行</h3>
          <div class="mk-card__head-right">
            <!-- 2026-11-11（困惑测试 #98）：本页不按账号类型过滤（2026-10-21 裁决「撤开关，
                 全部混在一起」），但范围原先只在导出 CSV 首行可见——照总览 R2 判例把
                 「含虚拟学习者」写回可见位；虚拟账号行头像转紫并标「虚拟学习者」。 -->
            <span class="mk-card__meta" :title="scopeHint">{{ scopeMeta }}</span>
            <!-- 2026-11-22 审计 P3：服务端 100 条封顶，命中满额时「匹配 100」会被读成
                 精确总数，改「匹配 100+」 -->
            <span class="mk-card__meta">{{ userMeta }}</span>
            <!-- G8（2026-10-10）：搜索失败静默保留旧列表时的行内 stale 提示——此前失败无任何反馈，
                 meta「匹配 N」仍按输入框实时读数，与表格脱源（N 是旧结果的行数）。对齐 Skills.vue
                 liveSkillsError 行内告警判例：辅助数据失败不弹遮主表的 toast，但必须指认数据来源 -->
            <span v-if="byUserStale" class="mk-card__meta tc-user-stale">
              上次搜索失败，显示的是{{ byUserSource ? `「${byUserSource}」` : '默认用量排行' }}的结果
            </span>
            <!-- 搜索进卡头（2026-12-04）：原先独占卡内次行，与「范围 / 计数 / 查看全部」
                 挤在同一视觉带里各说一句；收进右组后卡头仍是一行，表格直接贴卡头。 -->
            <div class="tc-rank-search">
              <MkFilterSearch v-model="userQuery" placeholder="搜索用户 ID / 昵称 / 邮箱" />
            </div>
            <button
              v-if="byUser.length > userLimit"
              type="button"
              class="tc-more"
              @click="userAll = !userAll"
            >
              {{ userAll ? '收起' : '查看全部' }}
            </button>
          </div>
        </div>
        <TcRankTable
          v-if="byUser.length"
          :items="userRows"
          variant="user"
          :total-tokens="totalTokens"
          :share-by="shareBy"
          :total-usd="costUsd ?? 0"
        />
        <p v-else class="mk-empty--line">{{ userQuery ? `没有匹配「${userQuery}」的用户` : '暂无数据。' }}</p>
      </section>
      </template>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { intent, tokenCostCacheKey, tokenCostFilters } from './store'
import { isPageCacheFresh, markPageFetched, liveRefreshSeq } from './live'
import { adminSkillsApi, adminTokenCostApi } from '@/api/adminApi'
import { directoryIdsFromSkillItems, skillScopeHintOf, skillScopeLabelOf, skillScopeMetaOf, skillScopeOf, skillScopeTitleOf } from './tokenCostSkillScope'
import MkKpi from '@/components/mk/MkKpi.vue'
import OvBars from './OvBars.vue'
import TcRankTable, { type RankRow } from './TcRankTable.vue'
import TcPricingNotice from './TcPricingNotice.vue'
import { useCostFallback } from './tokenCostPricingFallback'
/* 模型排行改用两行紧凑列表（2026-12-04）：右上 38% 窄卡放不下 8 列表格，硬塞会压字 */
import TcModelList from './TcModelList.vue'
import MkEmptyState from '@/components/mk/MkEmptyState.vue'
import MkFilterSearch from '@/components/mk/MkFilterSearch.vue'
import MkPageHead from '@/components/mk/MkPageHead.vue'
import AdminKpiStrip from '@/components/admin/AdminKpiStrip.vue'
import MkSelect from '@/components/mk/MkSelect.vue'
import ScopeSegmentedControl from '@/components/mk/ScopeSegmentedControl.vue'
import MkSkeleton from '@/components/mk/MkSkeleton.vue'
import { toast } from '@/utils/toast'
import { formatUsd, formatTokens as fmtTokens, formatPct } from './costFormat'
import { appClockLabel, appTimeZoneLabel, formatAppDateTime } from './appClock'
import { buildTokenCostTrend } from './tokenCostTrend'
import { buildPricedCallsHint, buildPricedCallsNote, resolveCallComposition } from './costComposition'

/* 成本与占比的算法只在悬停里说一次（2026-10-19 用户走查：不要注释型文案，卡面不摆公式） */

interface Summary {
  days: number
  /** 后端摘要生成时刻/应用时区/今日日键（与 trend 的 date 同一套日界） */
  generatedAt?: string
  todayKey?: string
  timeZone?: string
  totals: {
    tokens: number; promptTokens: number; completionTokens: number; calls: number; failed: number
    /* 成本桶（审核 #110：与 summary 同响应下发，不再单发一次请求；后端 totals 原样携带） */
    usd?: number | null; pricingKnown?: boolean; pricedCalls?: number; callsMissingPricing?: number
    /* 调用构成（R12）：总调用 = 已定价 + 未定价 + 无 Token；failed 是总调用的子集 */
    tokenCalls?: number; nonTokenCalls?: number; tokenFailed?: number; nonTokenFailed?: number
    /* 缓存命中 token 与省下的金额（2026-12-04）：KPI 副指标用；cacheSavedUsd=null 表示没有可计价的缓存命中 */
    cachedPromptTokens?: number; cacheSavedUsd?: number | null
  }
  trend: Array<{
    date: string; tokens: number; calls: number; failed: number
    /** 当日已定价金额（USD）；有调用但全部未定价为 null */
    usd?: number | null
    pricingKnown?: boolean
  }>
}

// 筛选状态存于 store（与金额条同源）；此处以可写计算属性保持既有模板绑定
const days = computed({
  get: () => tokenCostFilters.days,
  set: (v: number) => { tokenCostFilters.days = v }
})

type CostScope = 'all' | 'real' | 'virtual'
/** 账号口径（2026-12-02）：三表与趋势共用一个口径。
 *  2026-12-05 默认从「全部」改为「真实」——与学习业务五页的默认档对齐，
 *  先看真实学习者花了多少；要含仿真再切中间的「仿真」或右边的「全部」。 */
const scope = computed<CostScope>({
  get: () => tokenCostFilters.scope ?? 'real',
  set: (v: CostScope) => { tokenCostFilters.scope = v },
})
/* 三段器 <-> 本页口径的适配：成本页第三档叫「仿真」（virtual），业务页叫「测试」（test）。
   两套枚举只在这一层换名，组件本身不认识业务语义。 */
const scopeSegValue = computed<'real' | 'test' | 'all'>(() =>
  scope.value === 'virtual' ? 'test' : scope.value === 'real' ? 'real' : 'all'
)
function setScopeSeg(v: 'real' | 'test' | 'all') {
  scope.value = v === 'test' ? 'virtual' : v
}

/* 时间窗口 URL 化（2026-10-24）：此前窗口只存在 store，刷新/分享/返回都回默认 7 天；
   执行日志转投过来的旧链接也带着筛选条件。同步 days + scope（三表与趋势共用），
   默认值（7 天 / 全部账号）不写 URL。 */
const route = useRoute()
const router = useRouter()
const COST_DAYS = [7, 30, 90] as const
function readDaysFromQuery(v: unknown): number | null {
  const n = Number(v)
  return (COST_DAYS as readonly number[]).includes(n) ? n : null
}
function readScopeFromQuery(v: unknown): CostScope | null {
  return v === 'real' || v === 'virtual' ? v : null
}
const qDays = readDaysFromQuery(route.query.days)
if (qDays) days.value = qDays
const qScope = readScopeFromQuery(route.query.scope)
if (qScope) scope.value = qScope
watch(
  () => route.query.days,
  (v) => {
    const n = readDaysFromQuery(v)
    if (n && n !== days.value) days.value = n
  }
)
watch(
  () => route.query.scope,
  (v) => {
    const n = readScopeFromQuery(v)
    if (n && n !== scope.value) scope.value = n
  }
)
/* 窗口 / 口径都写 URL（默认值不写），保证刷新、分享、返回后仍是同一读数。 */
watch([days, scope], ([d, sc]) => {
  const q = { ...route.query }
  if (d === 7) delete q.days
  else q.days = String(d)
  if (sc === 'all') delete q.scope
  else q.scope = sc
  if (String(q.tab || '') === 'cost') delete q.tab
  void router.replace({ query: q })
})
const loading = ref(false)
const loadFailed = ref(false)
/** 本次加载完成时刻（后端有 5 分钟缓存，页面必须给出读数时间） */
const statsAt = ref('')
/* 冷载反馈（F8-3）：全表聚合冷载实测 11.6s（7 天）/ 21.7s（90 天），后端缓存预热只在
   20s 后首次进 TTL、且默认 7d 口径——换窗口/冷启动后首访必然吃满一次全表聚合。
   超过阈值仍在加载时给一句「仍在计算」，避免长时间只有骨架被读成卡死。 */
const SLOW_LOAD_HINT_MS = 8000
const slowLoad = ref(false)
let slowTimer: ReturnType<typeof setTimeout> | null = null
function clearSlowTimer() {
  if (slowTimer) { clearTimeout(slowTimer); slowTimer = null }
  slowLoad.value = false
}

const summary = ref<Summary | null>(null)
/* by-skill 条目在后端 RankEntry（= CostBucket）上已带成本字段；
   本地接口补类型，供「按 Skill 成本明细」渲染真实金额列与金额占比。
   缓存命中与三段金额（cachedPromptTokens / *InputUsd / outputUsd / pricing）随 RankRow 一并声明。 */
interface SkillCostRow extends RankRow {
  usd?: number | null
  pricingKnown?: boolean
  pricedCalls?: number
  callsMissingPricing?: number
}
const bySkill = ref<SkillCostRow[]>([])
const byUser = ref<RankRow[]>([])
const byModel = ref<RankRow[]>([])

/* R21：成本明细按真实 LLM 调用方归因，天然含目录外 handler-only/实验/编排器；拉目录后逐行标出。 */
const directorySkillIds = ref<Set<string>>(new Set())
const directoryReady = ref(false)
async function loadSkillDirectory() {
  try {
    const res = await adminSkillsApi.getSkills({ range: '7d' })
    const body = res.data?.data ?? res.data ?? {}
    directorySkillIds.value = directoryIdsFromSkillItems(Array.isArray(body) ? body : body.skills || body.items || [])
    directoryReady.value = true
  } catch { /* 目录拉取失败不阻断成本页；徽标退回「调用方」 */ }
}
const skillScope = (r: SkillCostRow) => skillScopeOf(r.key, directorySkillIds.value, directoryReady.value)

/** Skill 排行默认展示行数；超出可一键展开全部 */
const skillLimit = 6
const skillAll = ref(false)

/** 用户排行默认展示行数（与模型卡等高，避免右列过长失衡）；超出可一键展开全部 */
const userLimit = 5
const userAll = ref(false)

/* D13：by-user 此前只拉 Top-20，中小用户（如 7 天 10 万 token 的测试账号）在任何视图不可见，
   且无按用户搜索/下钻。现拉取上限抬到后端封顶 100，并加按 用户ID/昵称/邮箱 的服务端搜索
   （后端 /by-user 增 q 过滤；列表仍是待复习/用量倒序切片展示）。 */
const userFetchLimit = 100
const userQuery = ref('')
let userSeq = 0
let userQueryTimer: ReturnType<typeof setTimeout> | null = null
/* G8（2026-10-10）：用户排行搜索失败 stale 提示——失败保留旧 byUser 时置位（成功清空），
   卡头渲染「上次搜索失败，显示的是「X」的结果」弱化小字；byUserSource 记录当前列表
   对应的查询（''=默认 Top 榜），供文案如实指认数据来源。 */
const byUserStale = ref(false)
const byUserSource = ref('')

/** by-user 参数装配：q 仅在有关键词时带出（避免空串污染后端过滤） */
function fetchByUser() {
  const params: { days?: number; scope?: CostScope; limit?: number; q?: string } = {
    days: days.value,
    scope: scope.value,
    limit: userFetchLimit,
  }
  const q = userQuery.value.trim()
  if (q) params.q = q
  return adminTokenCostApi.getByUser(params)
}
/** 仅重拉用户排行（搜索变更时，不动 summary/趋势/明细），并丢弃过期响应 */
async function loadByUser() {
  const seq = ++userSeq
  try {
    const res = await fetchByUser()
    if (seq !== userSeq) return
    byUser.value = (res.data?.data?.items ?? []) as RankRow[]
    userAll.value = false
    // G8：成功即清 stale 并记录数据来源（当前查询；''=默认 Top 榜）
    byUserStale.value = false
    byUserSource.value = userQuery.value.trim()
  } catch {
    /* 排行属辅助信息：失败保留旧值，不弹错遮挡主表；但必须置 stale 行内提示——
       此前完全静默，卡头 meta「匹配 N」与表格脱源无感知（G8）。过期响应（已有更新一笔
       在途）不置位，由新一笔的结果决定最终状态 */
    if (seq === userSeq) byUserStale.value = true
  }
}
watch(userQuery, () => {
  if (userQueryTimer) clearTimeout(userQueryTimer)
  userQueryTimer = setTimeout(() => { void loadByUser() }, 300)
})
onBeforeUnmount(() => {
  if (userQueryTimer) clearTimeout(userQueryTimer)
  clearSlowTimer()
})

const rangeOptions = [
  { value: '7', label: '近 7 天' },
  { value: '30', label: '近 30 天' },
  { value: '90', label: '近 90 天' },
]
/** MkPillSelect 只有字符串值：选区仍写回 store 的 number 天数 */
const rangeSelect = computed<string>({
  get: () => String(days.value),
  set: (v) => { days.value = Number(v) },
})

const trend = computed(() => summary.value?.trend || [])
const totalTokens = computed(() => summary.value?.totals.tokens || 0)
/** 占比口径（2026-12-05）：整页一个开关，趋势柱、Skill 明细与两张排行同源同序。
    2026-12-04 默认改「按成本」：Skill 明细本来就按预估成本降序排，最右却画 Token 占比条——
    同一行「排第 1」和「条最长」互相打脸（实测 Token 占 34.7% 的行成本只占 9.3%）。
    窗口内一笔都没配单价时自动回落 Token（否则整列都是「—」，读成坏数据）。 */
type ShareBy = 'tokens' | 'cost'
const shareBy = ref<ShareBy>('cost')
/** OPS-03：用户是否手动改过「统计方式」；改过后自动回落不再覆盖他的选择 */
const manualShareBy = ref(false)
const shareBySelect = computed<string>({
  get: () => shareBy.value,
  set: (v) => { manualShareBy.value = true; shareBy.value = v === 'cost' ? 'cost' : 'tokens' },
})
const shareByOptions = [
  { value: 'cost', label: '按成本 ($)' },
  { value: 'tokens', label: '按 Token' },
]
/* 文案单源：卡标题与成本表的 aria-label 共用一份；统计方式切到「按 Token」时标题跟着变。 */
const skillTableTitle = computed(() => (shareBy.value === 'cost' ? '按 Skill 成本明细' : '按 Skill Token 明细'))
const shareLabel = computed(() => (shareBy.value === 'cost' ? '成本占比' : 'Token 占比'))
/* 空窗口判据：后端 getSummary 恒返回对象（totals 全 0），「!summary」整页空态不可达；
   以 calls === 0 判空，筛选项（时间窗/测试流量）切换后用户仍可换窗自救 */
const summaryEmpty = computed(() => !!summary.value && summary.value.totals.calls === 0)
/** 口径文案单源：卡头、导出、空态共用，避免同一页三种叫法 */
const scopeLabel = computed(() =>
  scope.value === 'real' ? '真实' : scope.value === 'virtual' ? '测试' : '全部'
)
/* 三档判据（2026-12-05 核实后端）：成本域是系统观测，
   `real` = 非虚拟账号（含测试/审计——它们也真花了钱），`virtual` = 虚拟学习者。
   业务页的「真实」连测试一起排除，因为那里的指标会被回归账号摊薄；
   两处标签同为「真实」，含义按域而异，所以这句必须写全，且只在这里写一份。 */
const scopeHint = computed(() =>
  scope.value === 'real'
    ? '真实 = 非虚拟账号的调用，含测试 / 审计账号（它们跑真网关、真扣费）。测试 = 虚拟学习者账号发起的调用。全部 = 不按账号过滤（还含系统 / 未归属账号的调用）。三档同时作用于 KPI、趋势图与三张明细表'
    : scope.value === 'virtual'
      ? '测试 = 虚拟学习者账号发起的调用。真实 = 非虚拟账号（含测试 / 审计账号）。全部 = 不按账号过滤（还含系统 / 未归属账号的调用）'
      : '全部 = 不按账号过滤，除真实 + 测试外还含系统 / 未归属账号的调用。真实 = 非虚拟账号（含测试 / 审计账号）'
)
/* ⚠ 本页三档的判据与业务页**不同**（2026-12-05 核实后端）：成本域是系统观测，
   `real` = 非虚拟账号（含测试/审计——它们也真花了钱），`virtual` = 虚拟学习者。
   业务页的「真实」连测试一起排除，因为那里的指标会被回归账号摊薄。
   两处标签同为「真实」，但含义按域而异，文案必须各自说清，不能互相照抄。 */
const scopeMeta = computed(() =>
  scope.value === 'real'
    ? '真实 · 不含虚拟学习者'
    : scope.value === 'virtual'
      ? '测试 · 虚拟学习者账号'
      : '全部 · 含虚拟学习者'
)
/* 计数口径（2026-12-13 用户：「Top 71 是什么玩意」）：默认列表按用量倒序取前 100 位，
   N=71 就是全部 71 位，不是「第 71 名」，写「Top 71」语义不通；只有满 100 才可能截断。
   搜索态继续用「匹配」，失败保留旧表时明确写「上次结果」。 */
const userMeta = computed(() => {
  const n = byUser.value.length
  if (byUserStale.value) return `上次结果 ${n} 位`
  if (userQuery.value) return n >= userFetchLimit ? `匹配 ${n}+` : `匹配 ${n} 位`
  return n >= userFetchLimit ? `前 ${n} 位` : `共 ${n} 位`
})
/* 2026-11-09 走查：表名叫「按 Skill 成本明细」，行序却是按调用次数——第 5 行金额高于第 4 行、
   却排在后面，且表头无任何排序指示。改为默认按成本降序，三个数值列表头可点切换（aria-sort 同步）。 */
type SkillSortKey = 'calls' | 'tokens' | 'usd'
const skillSortKey = ref<SkillSortKey>('usd')
const skillSortDir = ref<'asc' | 'desc'>('desc')
function toggleSkillSort(k: SkillSortKey) {
  if (skillSortKey.value === k) {
    skillSortDir.value = skillSortDir.value === 'desc' ? 'asc' : 'desc'
  } else {
    skillSortKey.value = k
    skillSortDir.value = 'desc'
  }
}
function skillSortVal(r: SkillCostRow, k: SkillSortKey): number {
  if (k === 'usd') return typeof r.usd === 'number' ? r.usd : Number.NEGATIVE_INFINITY
  if (k === 'tokens') return r.tokens || 0
  return r.calls || 0
}
function skillAria(k: SkillSortKey): 'ascending' | 'descending' | 'none' {
  if (skillSortKey.value !== k) return 'none'
  return skillSortDir.value === 'desc' ? 'descending' : 'ascending'
}
function skillCaret(k: SkillSortKey): string {
  if (skillSortKey.value !== k) return 'tc-th__caret--off'
  return skillSortDir.value === 'desc' ? 'tc-th__caret--desc' : 'tc-th__caret--asc'
}
const skillSorted = computed(() => {
  const dir = skillSortDir.value === 'desc' ? -1 : 1
  return [...bySkill.value].sort(
    (a, b) => (skillSortVal(a, skillSortKey.value) - skillSortVal(b, skillSortKey.value)) * dir
  )
})
const skillRows = computed(() =>
  skillSorted.value.slice(0, skillAll.value ? skillSorted.value.length : skillLimit)
)
const userRows = computed(() => byUser.value.slice(0, userAll.value ? byUser.value.length : userLimit))


/* Skill 明细表占比分母：优先已定价金额合计；全未定价时退回 Token 占比（并在表尾注明） */
const skillCostTotal = computed(() =>
  bySkill.value.reduce((acc, r) => acc + (typeof r.usd === 'number' ? r.usd : 0), 0)
)
function skillRowCost(r: SkillCostRow): string {
  return typeof r.usd === 'number' ? formatUsd(r.usd) : '—'
}
/** 有无已定价金额（决定成本列占位色：无 → 暗灰） */
function hasCost(r: SkillCostRow): boolean {
  return typeof r.usd === 'number'
}
/** 未配置单价的 Skill 数（卡头一句状态。此前逐行打「单价未配置」五个亮白字，
    2026-10-14 用户评审：状态词污染整页——行内一律暗灰 —，原因收进卡头 + 行 title） */
const skillUnpriced = computed(() => bySkill.value.filter((r) => typeof r.usd !== 'number').length)
/** 均次 Token（tokens / calls）：明细此前只有窗口总量，看不出「单次多重」 */
function perCallTokens(r: SkillCostRow): string {
  if (!r.calls || r.tokens <= 0) return '—'
  return fmtTokens(Math.round(r.tokens / r.calls))
}
/** P2（2026-10-04 全站评审）：全部 Skill 均未定价时，成本列整列同词「单价未配置」收敛为
    卡头 meta 一句状态（行内显「—」，表尾 note 已有解释不丢信息）；混合定价时恢复逐行显示。 */
const skillAllUnpriced = computed(() =>
  bySkill.value.length > 0 && bySkill.value.every((r) => typeof r.usd !== 'number')
)
/** 占比数值（2026-12-05）：由页头口径决定。
    - 'tokens'：分母 = 窗口总 Token（原始用量，不依赖单价配置）
    - 'cost'：分母 = 已定价金额合计（skillCostTotal）；
      按成本口径下未定价行没有金额 → 0，由 skillSharePct 显 —（不拿 0% 冒充「没花钱」） */
function skillShareNum(r: SkillCostRow): number {
  if (shareBy.value === 'cost') {
    const total = skillCostTotal.value
    if (!total || typeof r.usd !== 'number') return 0
    return (r.usd / total) * 100
  }
  return totalTokens.value > 0 && r.tokens > 0 ? (r.tokens / totalTokens.value) * 100 : 0
}
function skillShareW(r: SkillCostRow): string {
  const p = skillShareNum(r)
  return `${Math.max(p > 0 ? 3 : 0, p)}%`
}
function skillSharePct(r: SkillCostRow): string {
  // 按成本口径下未定价行：写 — 而不是 0%（否则读成「这个 Skill 没花钱」）
  if (shareBy.value === 'cost' && typeof r.usd !== 'number') return '—'
  return formatPct(skillShareNum(r))
}
/** 明算式（悬停成本列）：把「为什么和拿配置单价手算的结果不一样」当场说清。
    2026-12-05 走查：输入 21.7M × 0.3 + 输出 2.0M × 1.2 = $8.91，页面却是 $5.6773——
    差额来自约 11M 输入走了缓存（0.006 而非 0.3），页面上此前一个字都没提。 */
function costBreakdownTitle(r: SkillCostRow): string {
  if (typeof r.usd !== 'number') {
    return (r.callsMissingPricing ?? 0) > 0
      ? `${r.callsMissingPricing} 次调用未配置模型单价，不计入金额`
      : ''
  }
  const parts: string[] = []
  const uncached = (r.promptTokens ?? 0) - (r.cachedPromptTokens ?? 0)
  if (r.uncachedInputUsd != null) parts.push(`未命中输入 ${fmtTokens(Math.max(0, uncached))} × 输入价 = $${formatUsd(r.uncachedInputUsd)}`)
  if (r.cachedInputUsd != null && (r.cachedPromptTokens ?? 0) > 0) parts.push(`缓存命中 ${fmtTokens(r.cachedPromptTokens!)} × 缓存价 = $${formatUsd(r.cachedInputUsd)}`)
  if (r.outputUsd != null) parts.push(`输出 ${fmtTokens(r.completionTokens ?? 0)} × 输出价 = $${formatUsd(r.outputUsd)}`)
  const formula = parts.length ? `\n${parts.join('\n')}` : ''
  const p = r.pricing
  const rates = p
    ? `\n单价（USD / 1M）：输入 ${p.inputPer1M ?? '—'} / 缓存 ${p.cachedInputPer1M ?? '同输入价'} / 输出 ${p.outputPer1M ?? '—'}`
    : ''
  return `≈ $${formatUsd(r.usd)}${formula}${rates}`
}
/** 缓存命中率（Skill 行，2026-12-04 独立成列）：命中 token ÷ 输入 token。
    没有输入或没有命中时返回空串（模板写占位「—」，不写 0% 冒充「测出来是 0」）。 */
function skillCachedPct(r: SkillCostRow): string {
  const cached = r.cachedPromptTokens ?? 0
  const prompt = r.promptTokens ?? 0
  if (!cached || !prompt) return ''
  return formatPct((cached / prompt) * 100)
}
/** 缓存命中说明（悬停「缓存命中」列）：命中部分的单价与未命中不同，才是手算对不上账的原因。
    一个 Skill / 用户可能跨多个模型，行级没有单一单价（pricing 只有模型行才有），
    此时只讲事实、不编费率——不写「未命中为 —」这种看起来像坏数据的话。 */
function cachedTitle(r: SkillCostRow): string {
  const cached = r.cachedPromptTokens ?? 0
  if (!cached) return (r.promptTokens ?? 0) > 0 ? '这一行的调用没有命中前缀缓存' : ''
  const p = r.pricing
  const head = `其中 ${fmtTokens(cached)} 输入命中前缀缓存（占输入 ${skillCachedPct(r)}）`
  if (!p?.cachedInputPer1M && !p?.inputPer1M) {
    return `${head}，按缓存价而非输入全价计——所以金额低于拿输入全价手算`
  }
  const hit = p?.cachedInputPer1M != null ? `$${p.cachedInputPer1M}` : '同输入价'
  const full = p?.inputPer1M != null ? `$${p.inputPer1M}` : '输入全价'
  return `${head}，按 ${hit} / 1M 计（未命中为 ${full} / 1M）`
}
/* 成本卡副行：状态 + 单价来源（2026-11-11 困惑测试 #99）。
   已配价态原先返回空串——全页对「单价从哪来、在哪改」零线索；口径说明必须常驻（进卡根 title）。
   单价真源：系统设置 → 模型与接入（USD / 1M tokens，ModelEditorDialog），点卡直达。 */
const costHintShort = computed(() => {
  if (costLoading.value) return '金额统计中'
  if (costFailed.value) return '金额统计失败'
  const source = '单价取自系统设置 → 模型与接入（USD / 1M tokens），点此查看 / 修改'
  if (costUsd.value === null) {
    if (costPricedCalls.value === 0 && costMissingCalls.value === 0) return `近 ${days.value} 天无调用`
    const n = missingPricingModels.value.length
    return `待补 ${n} 个模型单价 · ${source}`
  }
  return source
})
/* 2026-10-21：输入/输出拆分与失败率都不再走副行——拆分在 title 与明细表列里，
   失败率升独立卡；副行只留给加载失败态。 */

/* 导出报表（原型 pagehead 动作位真实化）：当前窗口三张明细表合一个 CSV，客户端从
   已加载数据生成；BOM 头保证 Excel 打开中文不乱码；未定价成本如实写「单价未配置」 */
function exportCsv() {
  if (!bySkill.value.length) return
  const esc = (v: unknown) => {
    const s = String(v ?? '')
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  const sharePct = (tokens: number) =>
    totalTokens.value > 0 ? ((tokens / totalTokens.value) * 100).toFixed(1) : '0.0'
  /* 审核 #133：页面 Skill 表「占比」在配了单价时按金额算（skillShareNum），而导出原只有 Token 占比
     却同样叫「占比%」——将来配价后会给出不同数值。现 Skill 段拆成「Token占比%/成本占比%」两列，
     成本占比与页面同源（skillCostTotal 为分母），未定价时写 —（不拿 Token 占比冒充成本占比）。 */
  const costSharePct = (usd: number | null | undefined) =>
    skillCostTotal.value > 0 && typeof usd === 'number' ? ((usd / skillCostTotal.value) * 100).toFixed(1) : '—'
  const lines: string[] = [
    /* R16 时区统一：导出表头也用应用时区（appClock）并标注，不再用浏览器本地 new Date().toLocaleString。 */
    `成本分析 · 近 ${days.value} 天 · ${scopeLabel.value} · 导出于 ${formatAppDateTime(new Date(), { seconds: true })} ${appTimeZoneLabel(summary.value?.timeZone)}`,
    '',
    `[${skillTableTitle.value}]`,
    'Skill,调用,Token,输入,输出,成本USD,Token占比%,成本占比%',
    ...bySkill.value.map((r) =>
      [esc(r.key), r.calls, r.tokens, r.promptTokens ?? '', r.completionTokens ?? '',
        typeof r.usd === 'number' ? r.usd.toFixed(4) : '单价未配置', sharePct(r.tokens), costSharePct(r.usd)].join(',')),
    '',
    '[用户用量排行]',
    /* 表头已改「Token 占比」（成本另列），导出同步写全口径，避免同名列跨表不同义。
       2026-11-22 审计 P3：搜索失败时本段是默认用量排行而非搜索结果——CSV 自带数据来源
       标注，防止「旧结果」被当目标数据带进决策。 */
    ...(byUserStale.value
      ? [`# 注：用户搜索失败，本段为默认用量排行（前 ${byUser.value.length} 位，非搜索结果）`]
      : []),
    '用户,邮箱,调用,Token,成本USD,Token占比%',
    ...byUser.value.map((r) =>
      [esc(r.display), esc(r.email || ''), r.calls, r.tokens,
        typeof r.usd === 'number' ? r.usd.toFixed(4) : '单价未配置', sharePct(r.tokens)].join(',')),
    '',
    '[模型用量排行]',
    '模型,调用,Token,成本USD,Token占比%',
    ...byModel.value.map((r) =>
      [esc(r.display), r.calls, r.tokens,
        typeof r.usd === 'number' ? r.usd.toFixed(4) : '单价未配置', sharePct(r.tokens)].join(',')),
  ]
  const blob = new Blob(['\ufeff' + lines.join('\n')], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  /* 文件名日期与页面「今日」同源（后端 todayKey=应用时区）；旧数据才回退 appClock 本地日。 */
  a.download = `token-cost-${days.value}d-${summary.value?.todayKey || formatAppDateTime(new Date()).slice(0, 10)}.csv`
  a.click()
  URL.revokeObjectURL(url)
  toast.success(`报表已导出（${bySkill.value.length} 个 Skill · 近 ${days.value} 天）`)
}

/* 跨页下钻：本页 → 执行日志。窗口必须带上——执行日志默认「今天」，
   从近 7/30/90 天点进去会落到另一个窗口，看到空表。 */
const EXEC_RANGE = { 7: 'week', 30: 'month', 90: 'all' } as const
function goExecLogs(agentFilter = '') {
  intent.agentFilter = agentFilter
  intent.statusFilter = ''
  intent.errorCategory = ''
  intent.timeRange = EXEC_RANGE[days.value as 7 | 30 | 90] ?? 'week'
  intent.scene = 'execution-logs'
}
/** Skill 明细行点击：key 可能带 skill: 前缀（注册表口径），执行日志行内 agent 是裸名 */
function goSkillLogs(r: SkillCostRow) {
  goExecLogs(String(r.key || '').replace(/^skill:/, ''))
}
/** 失败卡：同窗口、只看失败 */
function goFailedLogs() {
  goExecLogs()
  intent.statusFilter = 'err'
}
/** P1#25：单价未配置 → 直达「系统设置」的模型与接入页签补单价（决策就近） */
function goModelConfig() {
  intent.scene = 'system-settings'
}

const costLoading = ref(false)
const costFailed = ref(false)
const costUsd = ref<number | null>(null)
const costPricingKnown = ref(false)
const costPricedCalls = ref(0)
const costMissingCalls = ref(0)
const missingPricingModels = ref<string[]>([])
/* OPS-03（2027-01-01 B 端审查）：窗口内没有任何已定价调用时，成本口径整体不可用——
   展示口径自动回落到「按 Token」（用户手动选过不覆盖），并把 Skill 明细默认排序从成本让给 Token；
   costUnavailable 同时驱动 KPI 之上的页级提示条 TcPricingNotice。 */
const { costUnavailable } = useCostFallback({
  loading: () => costLoading.value, failed: () => costFailed.value, hasData: () => !!summary.value,
  usd: () => costUsd.value, pricedCalls: () => costPricedCalls.value, manual: () => manualShareBy.value,
  shareBy: () => shareBy.value, setShareBy: (v) => { shareBy.value = v },
  skillSortKey: () => skillSortKey.value, setSkillSortKey: (k) => { skillSortKey.value = k as SkillSortKey },
})

/* P1#25 失败调用活卡（原「缓存命中率」死卡位）：totals.failed 后端已返回，
   失败率 = failed / calls（窗口随 pills），失败信号值得首屏一位 */
const failedCalls = computed(() => summary.value?.totals.failed ?? 0)
const totalCalls = computed(() => summary.value?.totals.calls ?? 0)
const failedPct = computed(() => {
  if (!totalCalls.value) return '—'
  return formatPct((failedCalls.value / totalCalls.value) * 100)
})
// P2（2026-10-04 全站评审）：值只给次数，占比单源留在 hint（此前「4%」卡内念两遍）
const failedCallsText = computed(() =>
  failedCalls.value > 0 ? `${failedCalls.value.toLocaleString()} 次` : '0 次'
)

/* —— KPI 副指标（2026-12-04）——
   四张卡原先只有大数字，右半张卡是空的；补一行可核对的分母 / 分解，
   既填掉空洞，也让「$5.70 是怎么来的」在首屏有线索。全部走 MkKpi 的 valueNote
   （行内注记，不另开一行），没有数据时给空串而不是编个 0。 */
/** 调用成本副行：缓存省下的金额（命中部分按输入全价应付 − 按缓存价实付） */
const cacheSavedNote = computed(() => {
  if (costLoading.value || costFailed.value) return ''
  const saved = summary.value?.totals.cacheSavedUsd
  return saved != null && saved > 0 ? `缓存省 ≈ $${fmtCostUsd(saved)}` : ''
})
/** 已定价调用副行：直接给「未定价多少次」而不是「占比多少」。
    占比（46.8%）分母含 skill 层不带 Token 的行，天然偏低，读者会当成质量指标；
    而「还有 1,230 次没单价」是能当场行动的缺口——补完单价这些调用才开始计钱。 */
const callComposition = computed(() => resolveCallComposition(summary.value?.totals))
const unpricedCallsNote = computed(() => {
  if (!summary.value) return ''
  return buildPricedCallsNote(callComposition.value)
})
/** 总 Token 副行：缓存命中率 = 命中 token ÷ 输入 token */
const cacheHitNote = computed(() => {
  const totals = summary.value?.totals
  if (!totals) return ''
  const cached = totals.cachedPromptTokens ?? 0
  if (!cached) return ''
  return `缓存命中 ${formatPct((cached / Math.max(1, totals.promptTokens)) * 100)}`
})
/** 失败卡副行：**带上分母**（2026-12-05 口径走查）。
    此前只写「失败率 37.2%」，而同排左边那张卡是「已定价调用 125 次」——
    读者自然拿 137 ÷ (125+137) 去验算，得出 52.3%，于是判定「失败率算错了」。
    真正的分母是窗口内全部调用（368），125 是「有单价的那部分」而不是「成功的部分」，
    两个数根本不在同一个坐标系。副行直接写「137 / 368」让卡面自证，不必再去 title 里找口径。 */
const failedPctNote = computed(() => {
  if (!summary.value || !totalCalls.value) return ''
  return `${failedCalls.value.toLocaleString()} / ${totalCalls.value.toLocaleString()} · 失败率 ${failedPct.value}`
})
/** 失败卡副行：同一张卡内给分母，失败率不再另开一张卡。
    统计范围单独说明（2026-11-02 评审）：本卡数是窗口内失败调用，下面三张明细表
    只收产生 Token 用量的网关调用——不加这句，51 次失败在任何明细行上都找不到，
    会被读成「数字对不上」。
    2026-11-11（困惑测试 #97）：平台口径已统一为「失败 = 没成功（含超时）」，
    这里原先的「不含超时」是被取代的旧口径，后端聚合同步放开超时后两页数字自然对齐。 */
const failedHintShort = computed(
  () => `近 ${days.value} 天（今天 + 前 ${days.value - 1} 个本地日）· 共 ${totalCalls.value} 次调用 · ${failedPct.value} · 失败 = 未成功（含超时），与执行日志 / 侧栏同一统计方式 · 三张明细排行只统计产生 Token 用量的网关调用 · ${failedCalls.value > 0 ? '卡片可打开执行日志的失败视图' : '只读读数，当前无失败'}`
)

/** 已定价调用卡口径（2026-11-11 困惑测试 #96）：同一页三种「调用次数」同屏不同义——
    本卡/排行行 = 网关层有 Token 且已配单价的调用；趋势柱与失败卡 = 全部调用（含 skill 层
    不带 Token 的行与未定价行）。此前本卡是全页唯一没有 title 的 KPI。 */
const pricedCallsHint = computed(() => {
  if (loadFailed.value || !summary.value) return '数据加载失败，已定价调用数暂不可用'
  return buildPricedCallsHint(callComposition.value, days.value)
})

/* P1#25 单价未配置 = 决策态：卡可点直达「系统设置」补单价 */
const pricingMissing = computed(
  () => !costLoading.value && !costFailed.value && costUsd.value === null && !(costPricedCalls.value === 0 && costMissingCalls.value === 0)
)

/* P1#25 金额格式：固定 6 位小数改有效数字——固定 6 位对大额是噪音、对微额首屏
   全是 0.000000 读不出量级。2026-11-09 走查统一：成本页三张表 + 调用成本卡共用 formatUsd
   （固定 4 位小数、极小额显 <0.0001），单元格不再重复 ≈ $ 前缀，币种归表头。 */
function fmtCostUsd(v: number): string {
  return formatUsd(v)
}

/* 已加载数据对应的窗口键（D4）：缓存命中只在「同一窗口」时短路。
   切走再切回、或窗口 pill 切换时，旧窗口的 summary/趋势/明细/排行整组不可继续当作新窗口结论
   （旧实现只判 isPageCacheFresh 就 return，导致同屏「窗口标签已变、数值还是上一窗口」双口径）。 */
const loadedKey = ref<string | null>(null)
/** 请求序号（EG3）：快速连续切窗时丢弃过期响应，避免后到的旧结果覆盖新窗口。
    审核 #110：金额字段已并入 load() 的同一 summary 响应，原独立的 loadCostSummary/costSeq 删除。 */
let loadSeq = 0

watch([days, scope], () => {
  const key = tokenCostCacheKey()
  // 切窗：清旧窗口数据进骨架态（loading 由 load 置真）——保证 pills 高亮与卡片数值同一响应驱动
  if (loadedKey.value && loadedKey.value !== key) {
    summary.value = null
    bySkill.value = []
    byUser.value = []
    byModel.value = []
    // G8：列表清空进骨架态，stale 提示一并复位（来源随数据清空，避免空表挂着旧提示）
    byUserStale.value = false
    byUserSource.value = ''
    loadedKey.value = null
    userSeq += 1 // 作废在途的用户搜索响应，避免旧窗口结果覆盖新窗口
    // 金额卡与主数据同一响应驱动（审核 #110）：一并清空，保证数值与窗口标签一致，不留旧窗口读数
    costUsd.value = null
    costPricingKnown.value = false
    costPricedCalls.value = 0
    costMissingCalls.value = 0
    missingPricingModels.value = []
    statsAt.value = ''
  }
  void load()
}, { immediate: true })



/** 顶栏刷新广播：主数据（含金额字段，审核 #110 已并入同一响应）强制重拉。
    2026-10-23 页头独立刷新钮撤除，只留这一入口。 */
function refreshAll() {
  void load(true)
}
watch(liveRefreshSeq, () => { refreshAll() })

async function load(force = false) {
  const key = tokenCostCacheKey()
  // 仅当「同窗口 + 缓存新鲜 + 已有数据」才短路；否则一律重拉（避免旧窗口数据被读成新窗口）
  if (!force && isPageCacheFresh(key) && summary.value && loadedKey.value === key) return
  const seq = ++loadSeq
  const uSeq = userSeq // 用户搜索序号快照：窗口加载期间搜索若已接管，本批 byUser 不得回写覆盖
  loading.value = true
  loadFailed.value = false
  costLoading.value = true
  costFailed.value = false
  clearSlowTimer()
  slowTimer = setTimeout(() => { slowLoad.value = true }, SLOW_LOAD_HINT_MS)
  try {
    const params = { days: days.value, scope: scope.value }
    const [sumRes, skillRes, userRes, modelRes] = await Promise.all([
      adminTokenCostApi.getSummary(params),
      adminTokenCostApi.getBySkill(params),
      fetchByUser(),
      adminTokenCostApi.getByModel(params),
    ])
    if (seq !== loadSeq) return // 窗口已再次切换：丢弃本批过期响应
    const body = sumRes.data?.data ?? sumRes.data ?? null
    summary.value = body
    // 金额字段从同一 summary 响应提取（审核 #110）：不再对 /token-cost/summary 发第二次请求
    const totals = (body as Summary | null)?.totals ?? null
    costUsd.value = totals?.usd ?? null
    costPricingKnown.value = totals?.pricingKnown ?? false
    costPricedCalls.value = totals?.pricedCalls ?? 0
    costMissingCalls.value = totals?.callsMissingPricing ?? 0
    missingPricingModels.value = sumRes.data?.pricingStatus?.missingPricingModels ?? []
    bySkill.value = (skillRes.data?.data?.items ?? []) as SkillCostRow[]
    if (uSeq === userSeq) {
      byUser.value = (userRes.data?.data?.items ?? []) as RankRow[]
      // G8：窗口主数据成功回写 byUser = 新鲜数据，清 stale 并记录来源
      byUserStale.value = false
      byUserSource.value = userQuery.value.trim()
    }
    byModel.value = (modelRes.data?.data?.items ?? []) as RankRow[]
    loadedKey.value = key
    statsAt.value = appClockLabel({ generatedAt: (body as Summary | null)?.generatedAt, timeZone: (body as Summary | null)?.timeZone })
    markPageFetched(key)
    void loadSkillDirectory()
  } catch {
    if (seq !== loadSeq) return
    loadFailed.value = true
    /* 失败时整页同口径：清掉上一轮快照，由整页错误态接管；不再出现「横幅说旧结果、
       KPI 说加载失败、表格继续画旧数」三种结论。错误态本身带重试，不再叠 toast。 */
    costFailed.value = true
    costUsd.value = null
    costPricingKnown.value = false
    summary.value = null
    bySkill.value = []
    byModel.value = []
    byUser.value = []
  } finally {
    if (seq === loadSeq) { loading.value = false; costLoading.value = false; clearSlowTimer() }
  }
}


/** 趋势柱与 Y 轴刻度映射拆到 tokenCostTrend.ts（2026-12-21，控制本文件行数棘轮）；此处保留响应式接线。 */
const todayKey = computed(() => {
  // 与后端 trend 日键同源；缺失（旧数据/测试桩）才回退浏览器本地日。
  if (summary.value?.todayKey) return summary.value.todayKey
  const n = new Date()
  const p = (x: number) => String(x).padStart(2, '0')
  return `${n.getFullYear()}-${p(n.getMonth() + 1)}-${p(n.getDate())}`
})
/** 全部有调用日都未配置单价：成本口径无法成图，给出配置入口而不是画一排「—」 */
const trendCostAllUnknown = computed(() => {
  if (shareBy.value !== 'cost') return false
  // 只看真正有调用的天：空白天是合法 $0，不应把「全未定价」的提示压掉
  const activeDays = trend.value.filter((d) => d.calls > 0 || d.tokens > 0)
  return activeDays.length > 0 && activeDays.every((d) => d.usd == null)
})
const trendModel = computed(() => buildTokenCostTrend({ trend: trend.value, shareBy: shareBy.value, todayKey: todayKey.value }))
const costYTicks = computed(() => trendModel.value.costYTicks)
const trendCols = computed(() => trendModel.value.cols)
</script>

<style scoped>
/* 2026-11-09 走查：成本页内容较长（KPI + 趋势 + 三张明细/排行），最后一张「用户用量排行」
   卡片在窄视口下易贴底被裁。.mk-page 全局已留 48px 呼吸位；这里再兜底一层最小底部留白，
   确保最后一行的 3px 不被视口/外层容器直接截断（不引入二次滚动）。 */
.tc-page { padding-bottom: calc(var(--mk-page-pad-b) + 16px); }
/* 页头动作区等高已上移到 MkPageHead（2026-12-05）：本页原有一条局部 :deep 给页头
   MkSelect 单独压高度，另 5 个带下拉的页头没这条补丁，页头高度照样各说一套。
   现在由 MkPageHead 统一声明 mk-select__trigger / mk-pillselect__trigger / mk-btn 的高度
   （= --mk-ctrl-h），这里不再重复。 */
/* 窗口 pill 随页头动作区排布（2026-10-16）：与「导出报表/刷新」同一行，窄屏由
   MkPageHead__actions 的 flex-wrap 自动折行；不再有独立的描边筛选条。
   2026-12-05：`.tc-stats-at` 与 `.tc-scope` 已随改动删除——统计时刻改走页头 sub
   （MkPageHead 自带样式），账号口径改用 ScopeSegmentedControl（自带材质）。 */
/* 未配置单价是可点动作（与「调用成本」卡同落点），徽章外观 + 手型 */
.tc-unpriced { border: 0; font-family: inherit; cursor: pointer; }
.tc-unpriced:hover { color: var(--mk-blue-text); }
/* KPI 区已改用共享 .mk-kpi-grid（2026-09-29 重设：原私有 .tc-overview
   repeat(4,1fr)/gap14 与全站 KPI 栅格不是同一套；.tc-status--bad 随状态条
   去数字一并退役 → 见下方模板注释 */

/* 趋势图：柱状图 + Y 轴刻度 + 网格线 + 柱顶数值 + 今日高亮（对齐 AntD Chart 语言） */
.tc-head-links {
  display: flex;
  align-items: center;
  gap: var(--wf-space-3);
  margin-left: auto;
}
.tc-head-links .mk-card__meta { margin-left: 0; }
/* 批D：手搓 tc-trend 柱图已换 MkChart（双系列 tokens+failed），原 80 行私有图表 CSS 与 6 处渐变 hex 一并移除 */

/* —— 用量排行 —— */
.tc-card--skill { grid-column: 1 / -1; }
/* 第 2 层（2026-12-04 排版重构）：趋势 62% / 模型 38%。
   原先四层通栏上下堆叠：7 根柱子横穿 1600px 拉稀，模型排行被挤到首屏之外，
   又陪左侧 5 行高的用户排行拉长，下半截空出大片黑底。
   窄屏（<1100）落单列——38% 的模型卡在 900px 内容宽下只剩 340px，两行列表会折成三行。 */
.tc-toprow {
  display: grid;
  grid-template-columns: minmax(0, 62fr) minmax(0, 38fr);
  gap: var(--wf-space-4);
  align-items: stretch;
}
@media (max-width: 1100px) {
  .tc-toprow { grid-template-columns: minmax(0, 1fr); }
}
/* mk-card 是普通 block，stretch 只在 grid 里生效；模型卡要把剩余高度交给
   TcModelList 垂直居中，所以这里显式立成纵向 flex（表头定高、列表吃余量）。 */
.tc-card--models { display: flex; flex-direction: column; }

/* 展开全部 / 收起（Skill 排行） */
.tc-more {
  border: 0;
  background: transparent;
  padding: 2px 8px;
  font: inherit;
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  color: var(--mk-blue-text);
  border-radius: var(--wf-radius-sm);
  cursor: pointer;
  transition: background 0.12s;
}
.tc-more:hover { background: color-mix(in srgb, var(--mk-blue) 8%, transparent); }
/* 触控热区（2026-12-03 多分辨率走查 P2-3）：展开 / 收起在手机上只有 24px 高，低于 36 的地板。
   触控档纵向补内边距到 40px，负外边距抵消增量，文字位置与卡头行高不变。 */
@media (hover: none), (pointer: coarse), (max-width: 1024px) {
  .tc-more {
    padding-block: var(--mk-space-2);
    margin-block: calc(-1 * var(--mk-space-2));
  }
}

/* G8：用户排行 stale 提示（卡头弱化小字）——基类 .mk-card__meta，amber 提示色区分常态读数
   （同 VirtualLearners .vl-truncated 卡头弱告警判例：meta 基类 + 单色强调，不新造告警形态） */
.tc-user-stale { color: var(--mk-amber); font-weight: 600; }

/* 卡头「标题 + 单位副题」成组（原型 .card__head：card__title + card__sub 同排左侧）：
   单独并列时 .mk-card__head > :first-child 会独占剩余宽度把副题推右，故包一层 */
.tc-card-head__main {
  display: flex;
  align-items: baseline;
  gap: var(--wf-space-2);
  min-width: 0;
  /* 2026-12-04：单位副题（「单位：USD · 按模型单价估算（含今天）」）在 375 宽会把
     标题挤成两行（实测「近 7 天用量趋 / 势」）。窄屏把它折到标题下一行，标题保持整行。 */
  flex-wrap: wrap;
}
@media (max-width: 560px) {
  .tc-card-head__main { flex-direction: column; align-items: flex-start; gap: 2px; }
}

/* 趋势图表区内衬（审核 #130）：与下方 .tc-skilltable 同档（padding: 2px 14px 0），
   避免 OvBars 柱带/高亮列贴到卡片圆角边缘；min-width:0 保证窄屏内不溢出 */
.tc-trendbody { padding: 2px 14px 4px; min-width: 0; }

/* 卡内释义行（2026-10-16）：卡头下方的口径说明与 .tc-trendbody/.tc-skilltable 同左内衬（14px），
   不再用 .mk-card__note 默认的 2px——否则贴卡左缘、与标题/表格对不齐，读作掉在卡外 */
.tc-card__note { padding: 2px 14px 8px; }
/* 用户排行：搜索已移进卡头右组（2026-12-04），这里只定它的宽度——
   320px 足以放下占位文本与 12 位用户 ID，再宽会把卡头 meta 挤到第二行。 */
.tc-rank-search { display: flex; align-items: center; }
.tc-rank-search :deep(.mk-search) { width: 100%; }
.tc-rank-search :deep(.mk-filter__input) { width: 100%; max-width: 320px; }

/* —— 按 Skill 成本明细（原型 renderCost 1778-1784 .tbl 五列）—— */
.tc-skilltable {
  display: flex;
  flex-direction: column;
  padding: 2px 14px 0;
  /* 2026-11-04：窄屏八列（最小内容宽实测 709px > 卡内容宽 305px）会溢出卡右缘，
     此前无滚动容器，最右「成本 / 占比」列被 .mk-card 的 overflow:clip 静默裁掉且不可达。
     由表格自身接管横滚（同 .mk-table-scroll / SkillDetail .skd-tablewrap 判例），
     列宽契约不删、数据不删。 */
  overflow-x: auto;
}
.tc-skilltable__head,
.tc-skilltable__row {
  display: grid;
  /* 2026-11-04：行不得压到八列最小内容宽以下（否则数字列互相挤字），
     窄屏溢出交由 .tc-skilltable 的横滚接管；宽屏 min-content 仍低于可用宽，行为不变。 */
  min-width: min-content;
  /* 列宽收敛（2026-10-14 用户评审）：原五列纯 fr（1.4/.5/.9/.8/1）在宽屏把每个数值摊到
     各自列的最右——996px 卡里 Skill 列拿 282px 只装 85px 文字（Skill↔调用 空 197px），
     1480px 卡里更到 ~340px 空转。现按内容给上下限（Skill 是唯一文本列，其余数字列 ~100px），
     补 Prompt/Completion/均次 Token 三列把横向空间填成数据（用户的「要么补列填满、
     要么别让列间空 500px」），余量由末列「占比」吸收——进度条是量表（轨道长度=刻度），
     不制造空转白区。
     下限合计 613 + 7×10 间隙 = 683：admin 最窄档 1280 视口的内容宽 996（表宽 968）富余，
     八列在 ~1024 视口（表宽 ~712）仍不成行溢出（溢出=最右列被 .mk-card overflow:clip 静默裁掉）。
     各列下限不低于表头文字宽（表头右对齐，窄列会让「均次 Token」折行；「调用次数」四字
     下限 70px，2026-10-24 用户「调用次数就写调用次数就可以了」由 44px 上调）。 */
  /* 2026-12-04 用户排版重构：整表 width:100% 撑满卡片（原先按内容定宽，右端「Token 占比」
     停在卡片 60% 处，右侧留出近 40% 死黑）；腾出的宽度给新增的「缓存命中」列。
     Skill 是唯一文本列，吸收全部余量；数字列按内容定宽，占比贴右边缘。
     合计（不含 Skill）：88+100+78+108+78+84+130+226 + 8×10 = 972，1280 档 Skill 仍有 ~220px。 */
  grid-template-columns: minmax(200px, 1fr) 88px 100px 78px 108px 78px 84px 130px 226px;
  justify-content: stretch;
  align-items: center;
  gap: var(--wf-space-2);
  width: 100%;
}
@media (max-width: 1599px) {
  /* 1280 档卡内容宽 968：九列固定宽合计 874 + 8×10 间隙 = 954，Skill 列吃剩下的 ~154，
     整表正好放满、不产生横滚（此前八列定宽 182 时合计 956，同样贴着卡宽）。 */
  .tc-skilltable__head,
  .tc-skilltable__row {
    grid-template-columns: minmax(140px, 1fr) 72px 84px 68px 92px 68px 74px 108px 172px;
  }
}
.tc-skilltable__head {
  padding: 7px 0 6px;
  border-bottom: 1px solid var(--mk-line);
  font-size: var(--mk-admin-fs-aux);
  font-weight: 600;
  letter-spacing: 0.05em;
  color: var(--mk-faint);
}
.tc-skilltable__head > span:not(:first-child) { text-align: right; }
/* 2026-11-09 走查：数值列表头可点排序（默认成本降序），caret 紧跟文字右侧。
   用空 <i> 画三角，不向表头 .text() 注入字符，保证表头文案契约（成本 (USD)）不被破坏。 */
.tc-th--sortable { cursor: pointer; user-select: none; white-space: nowrap; }
.tc-th--sortable:hover { color: var(--mk-faint); }
.tc-th__caret {
  display: inline-block;
  width: 0;
  height: 0;
  margin-left: 4px;
  border-left: 4px solid transparent;
  border-right: 4px solid transparent;
}
.tc-th__caret--off { border-bottom: 5px solid var(--mk-faint); opacity: 0.85; }
.tc-th__caret--desc { border-bottom: 5px solid var(--mk-blue); }
.tc-th__caret--asc { border-top: 5px solid var(--mk-blue); }
/* 占比口径上屏（2026-10-24）：表头 DOM 文案因测试契约保持「占比」，
   用伪元素补出「成本 / Token」，与导出 CSV 的两列同义。 */
.tc-skilltable__head .tc-share-head::before { content: 'Token '; }
.tc-skilltable--cost .tc-skilltable__head .tc-share-head::before { content: '成本'; }
.tc-skilltable__row {
  /* 行高下限（审核 #115）：原 padding 7px 0 → 行高 35.6px < SPEC §3 的 40px；
     改 10px 0（对齐 .mk-table 的 10×16 口径），12.5px×1.65 + 20 + 1 ≈ 41.6px */
  padding: 10px 0;
  border-bottom: 1px solid var(--mk-table-row-line);
  transition: background 0.12s;
  /* P1#25：整行可点 → 执行日志携该 Skill 的 agentFilter 深链（hover 反馈已有，补手型） */
  cursor: pointer;
}
.tc-skilltable__row:last-child { border-bottom: none; }
.tc-skilltable__row:hover { background: var(--mk-table-row-hover-bg); }
/* EG19：行可键盘聚焦，补可见焦点环（与 vl-cell--click:focus-visible 同判例） */
.tc-skilltable__row:focus-visible { outline: 2px solid var(--mk-blue); outline-offset: 1px; }
.tc-st__name { min-width: 0; display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
.tc-st__name strong {
  display: block;
  font-size: var(--mk-admin-fs-body);
  font-weight: 600;
  color: var(--mk-table-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.tc-st__num,
.tc-st__cost,
.tc-st__pct {
  font-family: var(--mk-mono);
  font-variant-numeric: tabular-nums;
  font-size: var(--mk-admin-fs-body);
  font-weight: 400;
  color: var(--mk-table-primary);
  text-align: right;
  white-space: nowrap;
}
/* 输入 / 输出 / 均次 Token 是 Token 总量的拆分与派生，弱一档避免与三个主数值抢层级 */
.tc-st__num--dim { color: var(--mk-table-secondary); font-weight: 400; }
/* 缓存命中列（2026-12-04 独立成列）：命中 token + 命中率括注；
   命中率是解释性读数，比 token 数再淡一档；没有命中时整格是占位「—」。 */
.tc-st__cached {
  font-family: var(--mk-mono);
  font-variant-numeric: tabular-nums;
  font-size: var(--mk-admin-fs-body);
  font-weight: 400;
  color: var(--mk-table-secondary);
  text-align: right;
  white-space: nowrap;
  cursor: help;
}
.tc-st__cached-pct { font-style: normal; margin-left: 2px; color: var(--mk-faint); }
/* 未定价占位：暗灰（2026-10-14 用户评审——此前「单价未配置」五个亮白字逐行复读） */
.tc-st__cost--none { color: var(--mk-table-secondary); font-weight: 400; }
.tc-st__share {
  display: grid;
  /* 2026-12-02：蓝条不再拉满剩余宽度（宽屏曾横跨半张卡）。
     轨道最长 160px，百分比数字槽固定 44px，整组贴右与金额列对齐。 */
  grid-template-columns: minmax(0, 160px) 44px;
  justify-content: end;
  align-items: center;
  gap: var(--wf-space-2);
  /* 与左侧金额列的分隔 = 列间距 10 + 14 = 24px（同一诉求：金额文字不要贴着占比条） */
  padding-left: 14px;
}
.tc-st__pct { color: var(--mk-table-secondary); font-weight: 400; }
/* 4K 档 tc-trend 规则随 MkChart 迁移移除（批D）；MkChart 高度如需 4K 放大走其组件内档位 */
/* 暗色模式（D1 补完）：Token 成本 */
html[data-theme='dark'] {
  /* tc-trend 柱暗色渐变已随 MkChart 迁移移除（批D），图表暗色走 MK_CHART_PALETTES.dark */
  .tc-more:hover { background: rgba(91, 141, 239, 0.14); }
}
/* 首载骨架：KPI 卡 / 趋势图 / 排行行 占位（skeleton shimmer 对齐历史对账面板的骨架手法） */
.tc-skel-kpi { display: grid; gap: var(--wf-space-2); }
/* 刷新失败但保留上次结果时的提示条（#72）：与教学会话页同一形态 */
.tc-error { margin: 0 0 12px; }
/* 骨架内边距（形状由 MkSkeleton 提供） */
.tc-skel-pad { padding: 12px 16px 16px; }
@media (min-width: 3400px) { /* HIGHRES-B-01：20px 字重排，cached 150 / share 260 */
  .tc-skilltable__head, .tc-skilltable__row { grid-template-columns: minmax(200px, 1fr) 108px 128px 105px 164px 105px 112px 160px 260px; }
  .tc-st__share { grid-template-columns: minmax(0, 1fr) 64px; }
}
</style>
<style scoped src="./tokenCostScope.css"></style>
