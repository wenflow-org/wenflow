<template>
  <div class="ld-tabpage" id="ld-panel-evidence" role="tabpanel" aria-labelledby="ld-tab-evidence">
    <div v-if="evidenceFailed" class="mk-alert mk-alert--row" role="alert">
      <span class="mk-alert__msg">学习事件读取失败，以下读数可能不完整</span>
      <button type="button" class="mk-alert__btn" @click="emit('retry-evidence')">重试</button>
    </div>
    <!-- 指标卡横排已撤（2026-10-11 用户走查）：LSS/KTL/LF/LSB 与「学习压力记录」曲线同族指标，
         当前值并入曲线卡头部读数行（.ld-load__hits），不再占页宽一整排 -->

    <!-- 概念信号与背景（2026-10-11 用户走查三修）：撤堆条与折叠，三组全部常驻可见——
         组一概念信号（学没学会）、组二教学基础（能不能踩）、组三反复困惑（在哪跌倒，此前只有计数没实体）。
         原始句子无「概念名|诊断」字段结构，标签化方案维持否决 -->
    <section v-if="signalTierRows.some((t) => t.n > 0) || foundations.reusable.length || foundations.blocked.length || recurringConfusions.length" class="mk-card">
      <div class="mk-card__head">
        <h3 class="mk-card__title">概念信号与背景</h3>
        <!-- 作用域纠错（2026-11-02 外部评审 P1）：卡内三组（概念信号 / 教学基础 / 反复困惑）
             全部取自 globalBackground 与 globalSignals，这两份是学习者级、跨全部路径的数据，
             原先卡头挂「当前路径」而数字不随页级开关变，同一页的图谱又确实是路径级，两套概念
             集合并列在同一个词下；作用域改写进可见的卡头文字，不再只藏在悬停里 -->
        <span class="mk-card__meta" :title="conceptScopeTitle">{{ sigHeadMeta }} · {{ conceptScopeMeta }}</span>
      </div>
      <div class="ld-sigbody">
        <!-- 概念与证据轻表格（2026-12-03 用户走查）：一张表回答「谁弱、掌握多少、几条证据」，
             不再用四色胶囊墙占掉首屏；证据数可点，直接筛下方时间线。 -->
        <div v-if="conceptEvidenceRows.length" class="ld-ce">
          <div class="ld-ce__head">
            <span class="ld-ce__title" :title="SIG_TIER_NOTE">概念与证据</span>
            <span class="ld-ce__note">按风险排序 · 点证据条数筛时间线</span>
          </div>
          <!-- 2026-12-12 窄屏走查：五列最小宽约 377px，390 屏上表格右溢被裁且没有滚动条。
               与列表页同原语：窄屏横向滚动 + 右缘渐隐提示，桌面无变化。 -->
          <div class="mk-table-scroll">
          <table class="mk-table mk-table--dense ld-ce__table">
            <thead>
              <tr>
                <th scope="col">概念</th>
                <th scope="col">最近证据</th>
                <th scope="col">状态</th>
                <th scope="col" class="mk-num">掌握度</th>
                <th scope="col" class="mk-num">证据</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="c in conceptRowsVisible" :key="c.label">
                <td><strong :title="c.label">{{ c.label }}</strong></td>
                <td class="ld-ce__time" :title="c.lastSeenAt ? absTime(c.lastSeenAt) : ''">
                  <span v-if="c.lastSeenAt">{{ timeAgo(c.lastSeenAt) }}</span>
                  <span v-else class="mk-na">—</span>
                </td>
                <td>
                  <span class="ld-cstatus" :class="conceptStatusCls(c.statusKey)">{{ c.statusLabel }}</span>
                </td>
                <td class="mk-num" :title="masteryTitle(c)">
                  <span v-if="c.masteryPct === null" class="mk-na">—</span>
                  <span v-else>{{ c.masteryPct }}%</span>
                </td>
                <td class="mk-num">
                  <button
                    v-if="c.count > 0"
                    type="button"
                    class="mk-link ld-ce__ev"
                    :title="evidenceDensityTooltip(c.label, c.count)"
                    @click="filterEvidenceByConcept(c.label)"
                  >{{ c.count }} 条 →</button>
                  <span v-else class="mk-na">{{ '0 条' }}</span>
                </td>
              </tr>
            </tbody>
          </table>
          </div>
          <button
            v-if="conceptEvidenceRows.length > CONCEPT_ROW_PREVIEW"
            type="button"
            class="mk-link ld-ce__more"
            @click="toggleConceptRows"
          >{{ conceptRowsExpanded ? '收起' : `展开全部 ${conceptEvidenceRows.length} 个概念` }}</button>
        </div>

        <!-- 单列 Tab（2026-12-03）：三列窄栏平铺 → 一次只看一组，默认按排查优先级落位。
             2026-12-09 降噪：本页签只管卡内这一组（概念表下方的基础/困惑清单），
             原 .mk-seg 灰底胶囊槽在白卡里叠出第三层（灰页 → 白卡 → 灰子块）。
             改为贴卡的下划线页签：一条 1px 底线即本分区唯一分隔线，选中项 2px 下划线。 -->
        <div v-if="foundations.reusable.length || foundations.blocked.length || recurringConfusions.length" class="ld-sig-block">
          <div class="ld-sig-tabs" role="tablist" aria-label="教学基础与反复出现" @keydown="onSigTabKeydown">
            <button
              v-for="t in sigTabItems"
              :key="t.key"
              type="button"
              role="tab"
              class="ld-sig-tab"
              :aria-selected="activeSigTab === t.key"
              :tabindex="activeSigTab === t.key ? 0 : -1"
              @click="selectSigTab(t.key)"
            >{{ t.label }} ({{ t.count }})</button>
          </div>
          <ul
            v-if="activeSigTab === 'confusion'"
            class="ld-fnd ld-fnd--rc ld-sig-list"
            :class="{ 'ld-sig-list--expanded': sigTabExpanded }"
          >
            <li v-for="rc in sigTabSlice(recurringConfusions)" :key="rc.label" class="ld-fnd__item ld-fnd__item--warn">
              <span class="ld-rc__main">
                <strong class="ld-rc__label">{{ rc.label }}</strong>
                <span class="ld-rc__pattern">{{ rc.pattern }}</span>
              </span>
              <em class="ld-rc__count">{{ rc.count }} 次</em>
            </li>
          </ul>
          <ul
            v-else
            class="ld-fnd ld-sig-list"
            :class="{ 'ld-sig-list--expanded': sigTabExpanded }"
          >
            <li
              v-for="c in sigTabSlice(activeSigList)"
              :key="c"
              class="ld-fnd__item"
              :class="activeSigTab === 'blocked' ? 'ld-fnd__item--bad' : 'ld-fnd__item--ok'"
            >{{ c }}</li>
          </ul>
          <p v-if="activeSigCount === 0" class="ld-sig-empty ld-sig-empty--inline">该分组暂无记录</p>
          <button
            v-if="activeSigCount > SIG_COL_PREVIEW"
            type="button"
            class="mk-link ld-sig-list__more"
            @click="toggleSigTab"
          >{{ sigTabExpanded ? '收起' : `展开全部 ${activeSigCount} 条` }}</button>
        </div>
        <p v-if="signalTierFoot" class="ld-sig-sec__foot">{{ signalTierFoot }}</p>
        <p v-else-if="!conceptEvidenceRows.length && !foundations.reusable.length && !foundations.blocked.length && !recurringConfusions.length" class="ld-sig-empty">暂无可复用基础、被驳基础或反复出现记录</p>
      </div>
    </section>

    <div class="ld-ev-calib">
      <!-- 预测校准：实证命中率 + 校准分布 + 最近预测 vs 实际。
           读取失败显式报错可重试；零样本显式说「尚未产生预测记录」，不再整卡隐身
           （2026-11-22 外部评审 P2.2：失败/空样本此前与 null 一起被 v-if 吞掉） -->
      <section v-if="predictionCalib && predictionCalib.loadError" class="mk-card">
        <div class="mk-card__head">
          <h3 class="mk-card__title">预测校准</h3>
        </div>
        <div class="ld-none" role="alert">
          预测校准数据读取失败
          <span class="ld-none__hint">{{ predictionCalib.loadError }}</span>
          <button type="button" class="mk-btn mk-btn--ghost" @click="emit('reload-prediction')">重试</button>
        </div>
      </section>
      <section v-else-if="predictionCalib && (predictionCalib.stats.total > 0 || predictionCalib.recent.length)" class="mk-card">
        <div class="mk-card__head">
          <h3 class="mk-card__title" :title="CALIB_META_TITLE">预测校准</h3>
        </div>
        <div class="ld-cal">
          <div class="ld-cal__hits">
            <div class="ld-cal__hit">
              <span>卡壳命中率</span>
              <strong :class="calHitCls(predictionCalib?.stats.stallHitRate)">
                {{ predictionCalib?.stats.stallHitRate != null ? `${Math.round(predictionCalib.stats.stallHitRate * 100)}%` : '—' }}
              </strong>
              <!-- 分子分母一起显示：此前只写 n，读者无法知道 9/12 里的 9 是多少 -->
              <em :title="calHitTitle(predictionCalib?.stats.stallHits)">
                {{ predictionCalib?.stats.stallHits ?? 0 }} / {{ predictionCalib?.stats.total ?? 0 }}
                <template v-if="(predictionCalib?.stats.total ?? 0) < 5"> · 样本不足</template>
              </em>
            </div>
            <div class="ld-cal__hit">
              <span>基调命中率</span>
              <strong :class="calHitCls(predictionCalib?.stats.toneHitRate)">
                {{ predictionCalib?.stats.toneHitRate != null ? `${Math.round(predictionCalib.stats.toneHitRate * 100)}%` : '—' }}
              </strong>
              <em :title="calHitTitle(predictionCalib?.stats.toneHits)">
                {{ predictionCalib?.stats.toneHits ?? 0 }} / {{ predictionCalib?.stats.total ?? 0 }}
                <template v-if="(predictionCalib?.stats.total ?? 0) < 5"> · 样本不足</template>
              </em>
            </div>
            <!-- 建议归因可靠性（2026-10-21）：可证伪断言（replan_attribution）的命中率，
                 此前只在 insight-calibration 服务里，管理端无读数。分母不是预测记录数，
                 而是真正产生过可核对建议归因的课次，故与左侧两张卡不同分母。 -->
            <div class="ld-cal__hit">
              <span :title="INSIGHT_RATE_TITLE">建议归因命中率</span>
              <strong :class="calHitCls(insightReliability?.hitRate)">
                {{ insightReliability?.hitRate != null ? `${Math.round(insightReliability.hitRate * 100)}%` : '—' }}
              </strong>
              <em :title="INSIGHT_RATE_TITLE">
                {{ insightReliability?.hits ?? 0 }} / {{ insightReliability?.n ?? 0 }}
                <template v-if="(insightReliability?.n ?? 0) < 5"> · 样本不足</template>
              </em>
            </div>
          </div>
          <details class="ld-cal-details">
            <summary class="mk-section__summary">校准分布与最近预测</summary>
            <div class="ld-cal__grid">
              <section class="ld-cal__panel" aria-label="校准分布">
                <div class="ld-cal__table-head ld-cal__table-head--left">
                  <span>预测风险区间</span><span>实际卡壳率</span><span>样本</span>
                </div>
                <div
                  v-for="b in predictionCalib?.stats.calibration ?? []"
                  :key="b.range"
                  class="ld-cal__bucket"
                  :class="{ 'is-low-sample': b.n > 0 && b.n < 3 }"
                >
                  <span class="ld-cal__range">{{ b.range }}</span>
                  <div class="ld-cal__measure">
                    <span class="ld-cal__track" :title="calBucketTitle(b)">
                      <!-- 期望带 = 该风险桶理论上应落的卡壳区间；空桶只画灰带，不画假条 -->
                      <span class="ld-cal__expected" :style="calExpectedBandStyle(b)"></span>
                      <i
                        v-if="b.n > 0 && b.hardRate != null"
                        class="ld-cal__fill"
                        :class="calBucketFillCls(b)"
                        :style="{ width: calBarWidth(b) }"
                      ></i>
                    </span>
                    <span class="ld-cal__val">{{ b.hardRate != null ? `${Math.round(b.hardRate * 100)}%` : '—' }}</span>
                  </div>
                  <span class="ld-cal__n">
                    {{ b.n }}<em v-if="b.n > 0 && b.n < 3">低样本</em>
                  </span>
                </div>
                <!-- 2026-12-09 文案降噪：原四句把绘图规则（灰带 = 期望卡壳区间、±5pp 按中性、
                     n<3 不判色）整套摆在卡底。上屏只留「这批数从哪来、排除了谁」这一句事实；
                     其余规则进 title（颜色与「低样本」字样本身已自证）。 -->
                <p
                  class="ld-cal__note"
                  title="灰带为期望卡壳区间。偏差 ±5pp 内按中性，样本少于 3 不判色"
                >
                  仅统计已结课样本（n={{ predictionCalib?.stats.total ?? 0 }}，不含待观察）
                </p>
              </section>
              <section class="ld-cal__panel" aria-label="最近预测与实际对照">
                <div class="ld-cal__table-head ld-cal__table-head--right">
                  <span>任务</span><span>预测 · 风险 / 基调 / 深度</span><span>实测</span><span>判定</span>
                </div>
                <div v-if="predictionCalib?.recent?.length" class="ld-cal__recent">
                  <div v-for="p in predictionCalib.recent.slice(0, 5)" :key="p.id" class="ld-cal__row">
                    <!-- 2026-12-02：可读课名优先；任务已删/历史记录缺失时不再暴露内部 ID，悬停 title 里留 ID 排查 -->
                    <span class="ld-cal__task" :title="[p.rationale, p.taskId ? `任务 ID：${p.taskId}` : ''].filter(Boolean).join('\n')">{{ p.taskTitle || '任务已删除' }}</span>
                    <span class="ld-cal__pred">
                      <b>{{ Math.round(p.stallRisk * 100) }}%</b>
                      <span>·</span>{{ calToneZh(p.predictedTone) }}
                      <span>·</span>{{ calDepthZh(p.suggestedDepth) }}
                    </span>
                    <span class="ld-cal__outcome" :class="calOutcomeCls(p.outcome)">
                      <i class="ld-cal__dot"></i>{{ calOutcomeZh(p.outcome) }}
                    </span>
                    <span class="ld-cal__verdict" :class="calVerdictCls(p)">
                      {{ calVerdictZh(p) }}
                    </span>
                  </div>
                </div>
                <p v-else class="ld-cal__empty">最近预测暂未回写结果。</p>
              </section>
            </div>
          </details>
        </div>
      </section>
      <section v-else-if="predictionCalib && !predictionCalib.loadError" class="mk-card">
        <div class="mk-card__head">
          <h3 class="mk-card__title">预测校准</h3>
        </div>
        <div class="ld-none">
          尚未产生预测记录
        </div>
      </section>
    </div>
    <div class="ld-ev-grid">
      <!-- 左栏：证据时间线（主内容） -->
      <section ref="evidenceMainEl" class="mk-card ld-ev-main">
        <div class="mk-card__head">
          <h3 class="mk-card__title">证据时间线</h3>
          <!-- 概念筛选（2026-12-03）：与上方概念表的「N 条 →」同一状态；选项带掌握度与条数，
               选中后只留与该概念关联的事件，不再让右侧密度表成为断链孤岛。
               2026-12-06：校准记录是路径全量、按概念筛不动它，切到该视图时收起这颗筛选，
               并在视图内显式说明（避免「挂着一个概念筛选、列表却全量」的误导）。 -->
          <div v-if="timelineView === 'events'" class="mk-card__head-right ld-ev-tools">
            <MkSelect
              :model-value="evidenceConcept"
              :options="evidenceConceptOptions"
              size="sm"
              borderless
              placeholder="按概念筛选"
              aria-label="按概念筛选证据时间线"
              @update:model-value="(v: string) => emit('update:evidenceConcept', v)"
            />
            <button v-if="evidenceConcept" type="button" class="mk-link" @click="emit('clear-concept')">清除</button>
          </div>
          <!-- 教学域 items 接口侧 limit=20，learner_evidence 域事件全量并入（见 loadDetail 合并处）
               ——渲染条数=响应条数，口径写「教学域仅近 20 条」防「共 N 条」误读（2026-10-11 走查修正：
               域合并后「仅最近 20 条」已失实） -->
          <!-- 卡头 meta 只留图形编码图例——条数/低置信计数归结论行（2026-10-11 用户走查：两处复读）。
               2026-10-23 用户「这文案为什么还在」：图例本身也是在复述图形怎么读，整句撤除——
               圆点色阶与信号档同名（可迁移/待巩固/证据不足），横条长度由行尾读数兜住。 -->
        </div>
        <!-- 2026-11-09 压缩：事件时间线 / 校准记录 改为卡顶分段切换，默认事件时间线；
             两视图各自限高 440px 内滚，消除 30 条校准重复预测刷屏。 -->
        <div class="ld-ev-switch" role="group" aria-label="证据时间线视图">
          <div class="mk-seg">
            <button
              type="button" class="mk-seg__item"
              :class="{ 'mk-seg__item--active': timelineView === 'events' }"
              :aria-pressed="timelineView === 'events'"
              @click="emit('update:timelineView', 'events')"
            >事件时间线 {{ evidence.length }}</button>
            <button
              type="button" class="mk-seg__item"
              :class="{ 'mk-seg__item--active': timelineView === 'calibration' }"
              :aria-pressed="timelineView === 'calibration'"
              @click="emit('update:timelineView', 'calibration')"
            >校准记录 {{ calibrationDetails.length }}</button>
          </div>
        </div>
        <!-- 事件时间线视图 -->
        <template v-if="timelineView === 'events'">
          <!-- T2 硬约束 2「结论与细节分层」：结论行常驻可见，明细折叠。
               结论文字完全取自本卡已有数据（条数 + 卡片里本来就标的「证据不足」），未新增判断。
               P2 口径：「共 N 条」改「最近 N 条」——接口侧 limit=20，列表不是全量。
               2026-10-18 用户走查「这类文案」：两个限定语（教学域截断、低置信仅供参照）从结论行
               移入 title——结论行只报两个读数，悬停仍能看到它们成立的前提。 -->
          <p
            v-if="evidence.length"
            class="mk-section__conclusion"
            :title="EVIDENCE_CONCLUSION_TITLE"
          >
            <template v-if="evidenceConcept">概念「{{ evidenceConcept }}」关联 {{ evidenceFiltered.length }} / {{ evidence.length }} 条<template v-if="evidenceConceptLedgerCount != null">（最近事件窗口，累计 {{ evidenceConceptLedgerCount }} 条）</template></template>
            <template v-else>学习事件 {{ evidence.length }} 条（教学 + 目标 / 路径）</template>
            ，其中
            {{ evidenceFiltered.filter((e) => evidenceLowConfidence(e.score) && !isDomainEvidence(e.title)).length }} 条置信度低于 50%。<MkHint :text="EVIDENCE_CONCLUSION_TITLE" label="学习事件" />
          </p>
          <div class="ld-ev-scroll">
            <!-- 明细常驻（2026-10-11 用户走查「折叠干嘛」）：监控窗改内滚后折叠失去职责——
                 它挡住的正是视口内的滚动容器，结论行本就常驻其上；撤 details 直接渲染。
                 P2：带 sessionId 的行可点下钻只读预览（与教学会话 pane 同一抽屉，可再展开全屏监控）
                 2026-10-31 外部评审 P2-6：校准明细块与事件列表之间原无小标题，校准块只有一两条时
                 下方首行读成「孤立悬空行」——列表补小节标题（同 ld-calib__head 层级）。 -->
            <div v-if="evidenceFiltered.length" class="ld-ev-details">
              <span
                class="ld-calib__head ld-ev-listhead"
                :title="EVIDENCE_LIST_TITLE"
              >事件时间线<MkHint :text="EVIDENCE_LIST_TITLE" label="事件时间线" /></span>
              <div class="ld-evidence">
              <div
                v-for="(e, i) in evidenceFiltered"
                :key="i"
                class="ld-ev"
                :class="{ 'ld-ev--link': !!e.sessionId }"
                :role="e.sessionId ? 'button' : undefined"
                :tabindex="e.sessionId ? 0 : undefined"
                :title="e.sessionId ? '打开该事件的只读详情' : undefined"
                @click="e.sessionId && emit('open-session', e.sessionId)"
                @keydown.enter="e.sessionId && emit('open-session', e.sessionId)"
                @keydown.space.prevent="e.sessionId && emit('open-session', e.sessionId)"
              >
                <span class="ld-ev__rail" aria-hidden="true"></span>
                <span
                  class="ld-ev__dot"
                  :class="`is-${evidenceRowTone(e)}`"
                  :title="evidenceFullTooltip(e.title, e.signal, e.score, { sessionId: e.sessionId, taskId: e.taskId, happenedAt: e.happenedAt })"
                ></span>
                <div class="ld-ev__main">
                  <div class="ld-ev__top">
                    <strong>{{ evidenceTypeZh(e.title) }}</strong>
                    <span class="ld-ev__signal" :class="`is-${evidenceRowTone(e)}`">{{ evidenceRowSignal(e) || '—' }}</span>
                    <span v-if="evidenceRowLowConfidence(e)" class="ld-ev__lack" title="置信度低于 50%，结论仅供参考">证据不足</span>
                    <MkHint
                      class="ld-ev__hint"
                      :text="evidenceFullTooltip(e.title, e.signal, e.score, { sessionId: e.sessionId, taskId: e.taskId, happenedAt: e.happenedAt })"
                      label="事件证据说明"
                      @click.stop
                    />
                  </div>
                  <span v-if="e.detail" class="ld-ev__detail">{{ e.detail }}</span>
                  <!-- 只有教学/评估类事件才有「掌握度置信」这条轴；路径创建/生成的过程完成度
                       不是学习成败，画 100% 绿条会被读成掌握度。 -->
                  <span v-if="!isDomainEvidence(e.title)" class="ld-ev__conf" :title="evidenceFullTooltip(e.title, e.signal, e.score, { sessionId: e.sessionId, taskId: e.taskId, happenedAt: e.happenedAt })">
                    <!-- 2026-12-06：原先条的宽度 = 置信百分比，0% 退化成一颗小点、60% 却是半条，
                         左缘对不齐也读不出「满格是多少」。改成固定轨道 + 内填百分比。 -->
                    <span class="ld-ev__track" aria-hidden="true">
                      <i
                        class="ld-ev__confbar"
                        :class="`is-${evidenceConfidenceTone(e.score)}`"
                        :style="{ width: Math.max(0, Math.round(e.score * 100)) + '%' }"
                      ></i>
                    </span>
                    <em>置信 {{ Math.round(e.score * 100) }}%</em>
                  </span>
                  <span v-if="e.concepts.length" class="ld-chips">
                    <span v-for="c in e.concepts.slice(0, 4)" :key="c" class="ld-chip" :title="c">{{ c }}</span>
                  </span>
                  <span v-if="e.sessionId || e.taskId" class="ld-ev__src">
                    {{ evidenceSource(e) }}
                    <!-- 2026-11-11 第二轮「从证据回到具体课堂」：整行可点原先只有悬停光标提示，
                         键盘用户也看不到入口。补一枚可见的「查看课堂」文案（行本身仍是按钮，
                         文案不单独聚焦，避免 role=button 内再嵌一个交互控件）。 -->
                    <span v-if="e.sessionId" class="ld-ev__go">{{ evidenceOpenText(e.title) }} →</span>
                  </span>
                </div>
                <span class="ld-ev__time" :title="absTime(e.happenedAt) || e.time">{{ e.time }}</span>
              </div>
            </div>
            </div>
            <p v-else-if="evidence.length" class="ld-none ld-ev-filterempty">
              没有与「{{ evidenceConcept }}」关联的证据
              <button type="button" class="mk-link" @click="emit('clear-concept')">查看全部事件</button>
            </p>
            <p v-else class="ld-none">
              {{ '暂无证据记录' }}
            </p>
          </div>
        </template>
        <!-- 校准记录视图（2026-12-06 用户走查：原始日志一行一坨读不出误判）：
             改成标准表：类型 / 预测·调整 / 实测·状态 / 偏差判定 / 依据 / 时间。
             类型筛选把「检查点预测」与「难度调整」分开；偏差判定列把
             「预测 0% 却通过」这类高价值校准样本一秒拎出来。 -->
        <template v-else>
          <div class="ld-ev-scroll">
            <div v-if="calibrationDetails.length" class="ld-calib">
              <div class="ld-calib__bar">
                <span
                  class="ld-calib__head"
                  :title="`校准记录＝判分前预测 · 复习结果（FSRS rating） · 难度调整。接口按发生时间倒序最多取 30 条，当前 ${calibrationDetails.length} 条。与学习事件时间线是两个不相交的集合`"
                >校准记录 {{ calibRows.length }} / {{ calibrationDetails.length }} 条</span>
                <div class="mk-seg ld-calib__seg" role="group" aria-label="按校准类型筛选">
                  <button
                    v-for="t in calibTypeTabs"
                    :key="t.key"
                    type="button"
                    class="mk-seg__item"
                    :class="{ 'mk-seg__item--active': calibTypeFilter === t.key }"
                    :aria-pressed="calibTypeFilter === t.key"
                    @click="emit('update:calibTypeFilter', t.key)"
                  >{{ t.label }} {{ t.count }}</button>
                </div>
              </div>
              <!-- 概念筛选只作用于事件时间线；校准记录是路径全量，切过来时显式说明，
                   不再让上方那颗概念筛选读起来像对整卡生效。 -->
              <p v-if="evidenceConcept" class="ld-calib__scope" role="note">
                校准记录为路径全量视图，不受概念「{{ evidenceConcept }}」筛选影响（概念筛选只作用于事件时间线）
              </p>
              <div v-if="calibRows.length" class="mk-table-scroll">
                <table class="mk-table mk-table--dense ld-calib__table">
                  <colgroup>
                    <col class="ld-calib__col-type" />
                    <col class="ld-calib__col-value" />
                    <col class="ld-calib__col-status" />
                    <col class="ld-calib__col-verdict" />
                    <col />
                    <col class="ld-calib__col-time" />
                  </colgroup>
                  <thead>
                    <tr>
                      <th scope="col">类型</th>
                      <th scope="col">预测 / 调整</th>
                      <th scope="col">实测 / 状态</th>
                      <th scope="col">偏差判定</th>
                      <th scope="col">依据</th>
                      <th scope="col" class="mk-num">时间</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr v-for="(c, i) in calibRows" :key="calibRowKey(c, i)">
                      <td>
                        <span class="mk-badge mk-badge--sm" :class="calibBadgeCls(c.type)">{{ calibTypeText(c.type) }}</span>
                        <span v-if="c.conceptName || c.conceptKey" class="ld-calib__concept" :title="c.conceptKey">{{ c.conceptName || c.conceptKey }}</span>
                      </td>
                      <td class="ld-calib__value">
                        <template v-if="calibKind(c) === 'checkpoint'">
                          <strong>{{ c.predictedPct != null ? `${c.predictedPct}%` : '—' }}</strong>
                          <span v-if="calibSourceShort(c)" class="ld-calib__src">{{ calibSourceShort(c) }}</span>
                        </template>
                        <template v-else-if="calibKind(c) === 'review'">
                          <strong>{{ c.rating ? (CALIB_RATING_ZH[String(c.rating)] || c.rating) : '—' }}</strong>
                        </template>
                        <template v-else>
                          <strong>{{ c.baseline ?? '—' }} → {{ c.adjusted ?? '—' }}</strong>
                          <span class="ld-calib__src">{{ c.direction || '—' }}</span>
                        </template>
                      </td>
                      <td>
                        <template v-if="calibKind(c) === 'checkpoint'">
                          <span class="ld-calib__status" :class="c.passed ? 'is-ok' : 'is-bad'">{{ c.passed ? '通过' : '未通过' }}</span>
                        </template>
                        <template v-else-if="calibKind(c) === 'review'">
                          <span class="ld-calib__status">掌握 {{ c.masteryPct != null ? `${c.masteryPct}%` : '—' }}</span>
                        </template>
                        <template v-else>
                          <span class="ld-calib__status" :class="c.applied ? '' : 'is-muted'">{{ c.applied ? '已生效' : '未生效' }}</span>
                        </template>
                      </td>
                      <td>
                        <span
                          v-if="calibVerdict(c).text"
                          class="ld-calib__verdict"
                          :class="`is-${calibVerdict(c).cls}`"
                          :title="calibVerdict(c).title"
                        >{{ calibVerdict(c).text }}</span>
                        <span v-else class="mk-na">—</span>
                      </td>
                      <td class="ld-calib__basis">
                        <button
                          v-if="calibBasis(c)"
                          type="button"
                          class="ld-calib__basis-btn"
                          :class="{ 'is-expanded': expandedCalibKeys.has(calibRowKey(c, i)) }"
                          :title="calibBasisFull(c)"
                          @click="emit('toggle-calib-basis', calibRowKey(c, i))"
                        >{{ expandedCalibKeys.has(calibRowKey(c, i)) ? calibBasisFull(c) : calibBasis(c) }}</button>
                        <span v-else class="mk-na">—</span>
                      </td>
                      <td class="mk-num ld-calib__time" :title="absTime(c.happenedAt)">{{ timeAgo(c.happenedAt) }}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <p v-else class="ld-none">该类型暂无记录</p>
            </div>
            <p v-else class="ld-none">
              {{ '暂无校准记录' }}
            </p>
          </div>
        </template>
      </section>
    </div>

    <!-- 全路径汇总已撤（2026-12-05 六页签去重）：
         学习压力四读数 + 四线趋势图 → 概览右栏「学习状态汇总」（同一份读数的唯一位）；
         趋势与建议 8 项 → 画像「课程控制」卡（同为调控参数，此前画像写一份、这里又写一份）。
         证据页从此只讲当前路径切片的证据，不再在页底挂一整组学习者级卡片。 -->
  </div>
</template>

<script setup lang="ts">
/**
 * 学习者详情「证据」页签（来源：views/admin/LearnerDetail.vue，2026-12 拆分）。
 * 概念与证据表 / 诊断 Tab / 预测校准 / 事件时间线 / 校准记录表。
 * 数据与筛选状态由主 SFC 持有（单实例），本组件只渲染并抛出变更事件。
 */
import { nextTick, ref } from 'vue'
import type { CalibrationDetailItem, PredictionCalibration } from '@/views/admin/live'
import {
  evidenceConfidenceTone, evidenceDensityTooltip, evidenceFullTooltip,
  evidenceLowConfidence, evidenceTypeZh,
} from '@/views/admin/evidence'
import MkHint from '@/views/admin/MkHint.vue'
import MkSelect from '@/components/mk/MkSelect.vue'
import { timeAgo } from '@/views/admin/live'
import {
  CALIB_META_TITLE, CALIB_RATING_ZH, EVIDENCE_CONCLUSION_TITLE, EVIDENCE_LIST_TITLE,
  INSIGHT_RATE_TITLE, SIG_TIER_NOTE, absTime, calBarWidth, calBucketFillCls, calBucketTitle,
  calDepthZh, calExpectedBandStyle, calHitCls, calOutcomeCls, calOutcomeZh,
  calToneZh, calVerdictCls, calVerdictZh, calibBadgeCls, calibBasis, calibBasisFull,
  calibKind, calibRowKey, calibSourceShort, calibTypeText, calibVerdict,
  conceptStatusCls, evidenceOpenText, evidenceRowLowConfidence, evidenceRowSignal,
  evidenceRowTone, evidenceSourceText, isDomainEvidence, masteryTitle,
  type EvidenceItem, type LdSessionRow,
} from '@/composables/admin/learnerDetailShared'
import {
  useLearnerEvidence, type ConceptEvidenceRow, type ConceptStat,
} from '@/composables/admin/useLearnerEvidence'

const props = defineProps<{
  evidence: EvidenceItem[]
  evidenceFailed: boolean
  calibrationDetails: CalibrationDetailItem[]
  predictionCalib: PredictionCalibration | null
  insightReliability: { n: number; hits: number; misses: number; hitRate: number | null } | null
  timelineView: 'events' | 'calibration'
  calibTypeFilter: 'all' | 'checkpoint' | 'review' | 'difficulty'
  expandedCalibKeys: Set<string>
  evidenceConcept: string
  signalTierRows: Array<{ key: string; label: string; n: number; names: string[] }>
  signalTierFoot: string
  foundations: { reusable: string[]; blocked: string[] }
  recurringConfusions: Array<{ label: string; count: number; pattern: string }>
  conceptStats: ConceptStat[]
  conceptEvidenceRows: ConceptEvidenceRow[]
  sigHeadMeta: string | null
  conceptScopeMeta: string
  conceptScopeTitle: string
  ldSessionRows: LdSessionRow[]
}>()

const emit = defineEmits<{
  (e: 'retry-evidence'): void
  (e: 'reload-prediction'): void
  (e: 'update:timelineView', v: 'events' | 'calibration'): void
  (e: 'update:calibTypeFilter', v: 'all' | 'checkpoint' | 'review' | 'difficulty'): void
  (e: 'update:evidenceConcept', v: string): void
  (e: 'toggle-calib-basis', key: string): void
  (e: 'filter-concept', label: string): void
  (e: 'clear-concept'): void
  (e: 'open-session', id: string): void
}>()

const evidenceMainEl = ref<HTMLElement | null>(null)

const {
  calibTypeTabs, calibRows,
  evidenceConceptOptions, evidenceFiltered, evidenceConceptLedgerCount,
  conceptRowsExpanded, conceptRowsVisible, toggleConceptRows,
  sigTabExpanded, sigTabItems, activeSigTab, activeSigCount, activeSigList,
  selectSigTab, onSigTabKeydown, sigTabSlice, toggleSigTab,
  SIG_COL_PREVIEW, CONCEPT_ROW_PREVIEW,
} = useLearnerEvidence({
  liveEvidence: () => props.evidence,
  calibrationDetails: () => props.calibrationDetails,
  calibTypeFilter: () => props.calibTypeFilter,
  evidenceConcept: () => props.evidenceConcept,
  conceptStats: () => props.conceptStats,
  conceptEvidenceRows: () => props.conceptEvidenceRows,
  recurringConfusions: () => props.recurringConfusions,
  foundations: () => props.foundations,
})

/** 命中数与分母的悬停说明：两张卡只有标签不同，文案共用一份。 */
function calHitTitle(hits: number | null | undefined): string {
  return `命中 ${hits ?? 0} 条 / 已结课 ${props.predictionCalib?.stats.total ?? 0} 条`
}
/** 事件来源改用课名，不再把内部 ID 铺在时间线上。 */
function evidenceSource(e: EvidenceItem): string {
  return evidenceSourceText(e, props.ldSessionRows)
}
/** 点概念表「N 条 →」：切回事件视图并滚动到时间线（与拆分前一致）。 */
function filterEvidenceByConcept(label: string) {
  emit('filter-concept', label)
  emit('update:timelineView', 'events')
  void nextTick(() => {
    const el = evidenceMainEl.value
    if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'start', behavior: 'smooth' })
  })
}
</script>

<style scoped>
/* 校准明细（2026-10-21）：证据页里的一小块「预测 vs 实际 / 复习 rating / 难度调整」 */
/* 校准记录（2026-12-06 用户走查改表）：原先一行一坨纯文本 + 悬在 1200px 外的时间。
   现在标准表：类型筛选条 + 6 列（类型 / 预测·调整 / 实测·状态 / 偏差判定 / 依据 / 时间），
   行分割线与悬停底由 .mk-table 提供，数字列表头右对齐、tabular-nums。 */
.ld-calib { display: grid; gap: var(--wf-space-2); margin: 10px 0 14px; }
.ld-calib__bar { display: flex; align-items: center; justify-content: space-between; gap: var(--wf-space-3); flex-wrap: wrap; padding: 0 16px; }
.ld-calib__seg { justify-self: start; }
.ld-calib__head { font-size: var(--mk-fs-micro); font-weight: 700; color: var(--mk-faint); }
.ld-calib__scope {
  margin: 0; padding: 0 16px;
  font-size: var(--mk-fs-micro); color: var(--mk-muted);
}
/* 校准表列宽走百分比（2026-12-06 高分屏回看）：原先 132/128/96/92/auto/84 是钉死的 px，
   1280 下刚好，但 4K 画布（管理员宽 3540）里类型列仍是 172px——14–16px 的字放不下，
   概念名被截成省略号，而「依据」列独吞 2923px（84%），又回到单列死黑。
   按 17/12/9/9/45/8 分宽：1280 下与旧值几乎一致（176/124/93/93/466/83），
   2560/4K 随画布同比放大，六列一起长、不再出现某一列独占剩余宽度。 */
.ld-calib__table { width: 100%; table-layout: fixed; }
.ld-calib__col-type { width: 17%; }
.ld-calib__col-value { width: 12%; }
.ld-calib__col-status { width: 9%; }
.ld-calib__col-verdict { width: 9%; }
.ld-calib__col-time { width: 8%; }
.ld-calib__concept {
  display: block; max-width: 100%; margin-top: 2px;
  font-size: var(--mk-fs-micro); font-weight: 400; color: var(--mk-faint);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.ld-calib__value { white-space: nowrap; font-variant-numeric: tabular-nums; }
.ld-calib__value strong { font-weight: 600; color: var(--mk-ink); }
.ld-calib__src { margin-left: 6px; font-size: var(--mk-fs-micro); font-weight: 400; color: var(--mk-faint); }
.ld-calib__status { font-size: var(--mk-fs-micro); font-weight: 600; color: var(--mk-muted); white-space: nowrap; }
.ld-calib__status.is-ok { color: var(--mk-green); }
.ld-calib__status.is-bad { color: var(--mk-red); }
.ld-calib__status.is-muted { color: var(--mk-faint); font-weight: 400; }
/* 偏差判定：吻合走中性灰，低估/高估低饱和琥珀，严重档淡红——只提示，不刷实心块。 */
.ld-calib__verdict {
  display: inline-flex; align-items: center;
  font-size: var(--mk-fs-micro); font-weight: 600;
  color: var(--mk-muted);
  white-space: nowrap;
}
.ld-calib__verdict.is-ok { color: var(--mk-muted); }
.ld-calib__verdict.is-warn { color: var(--mk-amber); }
.ld-calib__verdict.is-bad { color: var(--mk-red); }
/* 依据摘要：默认一行省略，点一下原地展开全文（不再把三层括号塞进一列） */
.ld-calib__basis { min-width: 0; }
.ld-calib__basis-btn {
  display: block; width: 100%; padding: 0; border: 0; background: none;
  font: inherit; color: var(--mk-muted); text-align: left; cursor: pointer;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.ld-calib__basis-btn:hover { color: var(--mk-ink); }
.ld-calib__basis-btn.is-expanded { white-space: normal; overflow-wrap: anywhere; color: var(--mk-ink); cursor: zoom-out; }
.ld-calib__basis-btn:focus-visible { outline: 2px solid var(--mk-blue); outline-offset: 2px; border-radius: var(--wf-radius-xs); }
.ld-calib__time { font-size: var(--mk-fs-micro); color: var(--mk-faint); text-align: right; }
/* 事件列表小节标题（2026-10-31 外部评审 P2-6）：与校准明细同级的小标题，随列表滚动区外常驻 */
.ld-ev-listhead { padding: 0 16px 6px; }
.ld-ev-switch { padding: 10px 16px 4px; }
/* 证据时间线卡（2026-11-09 压缩）：分段切换置顶，列表容器限高内滚。
   2026-11-09 二次走查：原为硬性 440px——8 条事件刚过线就出滚动条，第 5 条被切一半，
   而卡框又被右栏拉高、下方留出半屏空白。改成「只有真的长（>80vh 或 >900px）才内滚」：
   8 条事件（≈800px）在 1080 视口内自然展开，30 条校准明细仍然内滚不铺满整屏；
   配合 .ld-ev-grid 的 align-items: start 取消无意义拉伸。 */
.ld-ev-scroll { max-height: min(80vh, 900px); overflow-y: auto; }
.ld-none { margin: 0; padding: 18px 16px; color: var(--mk-faint); font-size: var(--mk-fs-micro); }
.ld-none__hint { display: block; margin-top: 4px; font-size: var(--mk-fs-micro); opacity: 0.9; }
/* 概念信号与背景（证据页签）：三档分段占比条 + 基础清单（清单式降噪，外部评审采纳项） */
.ld-sigbody { padding: 14px 16px 16px; display: grid; gap: var(--wf-space-4); }
/* 三组常驻（2026-10-11 用户走查：撤堆条与折叠）——组标题沿用分区头语法（细线衬底） */
.ld-sig-sec { display: grid; gap: var(--wf-space-2); }
/* 概念与证据轻表格（2026-12-03）：四列一行读完，取代顶部四色胶囊墙；
   默认 6 条、按风险排序，证据数可点下钻。 */
.ld-ce { display: grid; gap: var(--wf-space-2); }
.ld-ce__head { display: flex; align-items: baseline; justify-content: space-between; gap: var(--wf-space-3); }
.ld-ce__title { font-size: var(--mk-fs-micro); font-weight: 700; letter-spacing: 0.06em; color: var(--mk-ink); }
.ld-ce__note { font-size: var(--mk-fs-micro); color: var(--mk-muted); }
/* 表格与容器同宽（2026-12-05 走查）：此前锁 1120px 上限，宽屏下表头只铺到容器
   约 3/4、右侧空出一条空白带，与卡头右端的提示文字错位。现在概念列吃剩余宽度，
   三列读数定宽，任何视口都铺满且右缘与卡头对齐。
   2026-12-06：概念列原吃满剩余宽度，宽屏下概念名与状态列之间空出 60% 死黑；
   补一列「最近证据」（台账 lastSeenAt）并把列宽按内容重排：概念 26%（够最长概念名）→
   最近证据 15% → 状态 18% → 掌握度 16% → 证据 25%（右对齐，贴住表右缘），
   读数不再被甩到最右，空带也不会全堆在概念与状态之间。 */
.ld-ce__table { margin: 0; width: 100%; --mk-list-row-h: 40px; }
@media (min-width: 900px) {
  .ld-ce__table { table-layout: fixed; }
  .ld-ce__table th:nth-child(1) { width: 26%; }
  .ld-ce__table th:nth-child(2) { width: 15%; }
  .ld-ce__table th:nth-child(3) { width: 18%; }
  .ld-ce__table th:nth-child(4) { width: 16%; }
  .ld-ce__table th:nth-child(5) { width: 25%; }
}
.ld-ce__time { font-size: var(--mk-fs-micro); color: var(--mk-muted); white-space: nowrap; }
.ld-ce__ev { font-size: var(--mk-fs-micro); font-variant-numeric: tabular-nums; white-space: nowrap; }
.ld-ce__more { justify-self: start; font-size: var(--mk-fs-micro); }
/* 状态胶囊：只有「记忆薄弱」保留警示色，其余压成低饱和中性底（2026-12-03）。 */
.ld-cstatus {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border-radius: var(--wf-radius-pill);
  background: color-mix(in srgb, var(--mk-ink) 6%, transparent);
  color: var(--mk-muted);
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  line-height: 1.6;
  white-space: nowrap;
}
.ld-cstatus.is-mastered { background: color-mix(in srgb, var(--mk-green) 10%, transparent); }
.ld-cstatus.is-learning { background: color-mix(in srgb, var(--mk-blue) 8%, transparent); }
/* 2026-12-06 降噪：「记忆脆弱」原是一块实心琥珀底，与时间线里三颗高饱和实心标一起抢视线。
   现在与信号徽章同语言——圆点 + 文字，色只落在 6px 点上。 */
.ld-cstatus.is-fragile { background: none; color: var(--mk-amber); padding: 0; gap: 5px; }
.ld-cstatus.is-fragile::before { content: ''; width: 6px; height: 6px; border-radius: 50%; background: currentColor; flex: none; }
/* 单列诊断 Tab：一次只展开一组，默认前 5 条；展开后组内限高内滚。
   2026-12-09 降噪：这三组只在「概念信号与背景」卡内（概念表下方），原 .mk-seg 的
   灰底胶囊槽在白卡里叠出「灰页 → 白卡 → 灰子块」第三层。改下划线式页签：
   一条 1px 底线即本分区唯一分隔线（与卡头同一档发丝线），选中项 2px 下划线，
   不再有外框、圆角块或第二层灰底。 */
.ld-sig-block { display: grid; gap: var(--wf-space-2); }
.ld-sig-tabs {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 0 18px;
  border-bottom: 1px solid var(--mk-line);
}
.ld-sig-tab {
  border: 0;
  background: transparent;
  margin-bottom: -1px;
  padding: 6px 0 7px;
  border-bottom: 2px solid transparent;
  font: inherit;
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  color: var(--mk-muted);
  white-space: nowrap;
  cursor: pointer;
  transition: color 0.14s ease, border-color 0.14s ease;
}
.ld-sig-tab:hover { color: var(--mk-ink); }
.ld-sig-tab[aria-selected='true'] {
  color: var(--mk-blue-text);
  border-bottom-color: var(--mk-blue);
}
.ld-sig-tab:focus-visible { outline: 2px solid var(--mk-blue); outline-offset: 2px; }
.ld-sig-list { max-height: none; overflow: visible; padding-right: 6px; }
.ld-sig-list--expanded { max-height: 300px; overflow-y: auto; }
.ld-sig-list__more { justify-self: start; font-size: var(--mk-fs-micro); }
.ld-sig-empty--inline { margin: 0; }
.ld-sig-list::-webkit-scrollbar { width: 4px; }
.ld-sig-list::-webkit-scrollbar-track { background: transparent; }
.ld-sig-list::-webkit-scrollbar-thumb {
  background: color-mix(in srgb, var(--mk-muted) 45%, transparent);
  border-radius: var(--wf-radius-pill);
}
.ld-sig-list::-webkit-scrollbar-thumb:hover { background: var(--mk-muted); }
/* 脚注（2026-11-02 P1-6）：只在有标签落在卡头概念清单外时出现，点名它们去哪儿了。
   四档加总自检已不印给用户（实现侧的验证，不是读者要的信息） */
.ld-sig-sec__foot { margin: 6px 0 0; font-size: var(--mk-fs-micro); color: var(--mk-muted); }
.ld-sig-empty { margin: 4px 16px 16px; font-size: var(--mk-fs-micro); color: var(--mk-muted); }
/* 反复困惑行（2026-10-11 外部评审二轮）：概念加粗句首、说明降一档灰、频次改右侧轻徽标 */
.ld-fnd--rc .ld-fnd__item { display: flex; align-items: baseline; gap: var(--wf-space-2); }
.ld-fnd__item--warn::before { content: '↻'; color: var(--mk-amber); }
.ld-rc__main { flex: 1; min-width: 0; }
.ld-rc__label { font-weight: 600; color: var(--mk-ink); opacity: 0.9; margin-right: 8px; }
.ld-rc__count {
  flex: none;
  font-style: normal;
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  color: var(--mk-muted);
  background: var(--mk-surface-2);
  border-radius: var(--wf-radius-sm);
  padding: 1px 7px;
  font-variant-numeric: tabular-nums;
}
.ld-rc__pattern { color: var(--mk-faint); }
/* 长句清单双栏排布（multicol，窄屏回退单栏见媒体块）；行条化：长短句参差时裸文本像文字墙，
   微底行条给出扫读节拍 */
/* 基础清单（2026-10-11 外部评审二轮）：单列大栏 + 行分隔线（不再是双栏碎片/行条小卡）；
   悬挂缩进保留——✓/✕ 绝对定位，换行后文字对齐 27px 基线 */
.ld-fnd { margin: 0; padding: 0; list-style: none; }
.ld-fnd__item {
  position: relative;
  padding: 7px 4px 7px 27px;
  break-inside: avoid;
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
  line-height: 1.6;
  border-bottom: 1px solid var(--mk-line);
}
.ld-fnd__item:last-child { border-bottom: 0; }
.ld-fnd__item::before { position: absolute; left: 10px; top: 8px; font-weight: 700; }
.ld-fnd__item--ok::before { content: '✓'; color: var(--mk-green); }
.ld-fnd__item--bad::before { content: '✕'; color: var(--mk-red); }

/* 证据时间线：竖线时间轴 + 信号徽章 + 置信度条 + 来源 */
.ld-evidence { display: grid; }
.ld-ev {
  position: relative;
  display: flex;
  align-items: flex-start;
  gap: var(--wf-space-3);
  padding: 12px 16px 12px 22px;
  border-bottom: 1px solid var(--mk-line);
}
.ld-ev:last-child { border-bottom: none; }
/* P2 可点下钻（带 sessionId 的行 → 会话座舱）：悬停只换背景/光标，不做位移 */
.ld-ev--link { cursor: pointer; }
.ld-ev--link:hover { background: var(--mk-surface-2); }
.ld-ev--link:focus-visible { outline: 2px solid var(--mk-blue); outline-offset: -2px; }
/* 竖线时间轴：贯穿每行左侧；单条时不显示（避免断裂） */
.ld-ev__rail {
  position: absolute;
  left: 15px;
  top: 0;
  bottom: 0;
  width: 2px;
  background: var(--mk-line); /* 原渐隐渐变已退役（材质一律平面），改 1px 发丝线同源实色 */
}
.ld-ev:first-child .ld-ev__rail { top: 50%; }
.ld-ev:last-child .ld-ev__rail { bottom: 50%; }
.ld-ev:only-child .ld-ev__rail { display: none; }
.ld-evidence:has(.ld-ev:only-child) .ld-ev__rail { display: none; }
/* 信号圆点：压在竖线上 */
.ld-ev__dot {
  position: relative;
  z-index: 1;
  width: 10px;
  height: 10px;
  border-radius: 50%;
  flex-shrink: 0;
  margin-top: 4px;
  box-shadow: 0 0 0 3px var(--mk-surface);
}
.ld-ev__dot.is-ok { background: var(--mk-green); }
.ld-ev__dot.is-warn { background: var(--mk-amber); }
.ld-ev__dot.is-bad { background: var(--mk-red); }
.ld-ev__dot.is-muted { background: var(--mk-muted); }
.ld-ev__main { flex: 1; display: grid; gap: 3px; min-width: 0; }
.ld-ev__top { display: flex; align-items: center; gap: var(--wf-space-2); flex-wrap: wrap; }
.ld-ev__main strong { font-size: var(--mk-fs-micro); }
.ld-ev__detail { font-size: var(--mk-fs-micro); color: var(--mk-faint); }
/* 信号徽章（2026-12-06 降噪）：原先是高饱和实心块（记忆脆弱 / 证据不足 / 挣扎 各一大片
   亮橙亮红），与全站 Quiet UI 的低饱和软标口径不一致。现在统一成「圆点 + 文字」，
   色仍语义化，但不再抢标题；行内扫读时色只在 6px 点上出现。 */
.ld-ev__signal {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  padding: 0;
  border-radius: 0;
  background: none;
}
.ld-ev__signal::before {
  content: '';
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex: none;
  background: currentColor;
}
.ld-ev__signal.is-ok { color: var(--mk-green); }
.ld-ev__signal.is-warn { color: var(--mk-amber); }
.ld-ev__signal.is-bad { color: var(--mk-red); }
.ld-ev__signal.is-muted { color: var(--mk-muted); }
/* 证据不足徽章（2026-12-06 降噪：软标 → 圆点文字，不再铺实心琥珀底） */
.ld-ev__lack {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  color: var(--mk-amber);
  background: none;
  padding: 0;
}
.ld-ev__lack::before {
  content: '';
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
  flex: none;
}
/* 置信度迷你条（2026-12-06）：固定轨道 64px + 内填百分比；绿(≥80%) / 蓝(50-79%) / 琥珀(<50%)。
   此前条的宽度本身就是百分比，0% 只剩一小点、60% 半条，左缘对不齐也读不出满格。 */
/* 置信行：轨道定宽 64px 让各行左缘对齐；文字按内容宽度走（2026-12-06 高分屏回看：
   原先整块钉 150px，4K 档字号 16px 时「置信 100%」把内容撑到 151px 顶破容器）。 */
.ld-ev__conf {
  display: flex;
  align-items: center;
  gap: 7px;
  width: max-content;
  max-width: 100%;
  cursor: help;
}
.ld-ev__track {
  display: block;
  width: 64px;
  height: 5px;
  flex: none;
  border-radius: var(--wf-radius-pill);
  background: var(--mk-surface-2);
  overflow: hidden;
}
.ld-ev__confbar {
  display: block;
  height: 100%;
  border-radius: var(--wf-radius-pill);
  transition: width 0.2s var(--mk-ease-out);
}
.ld-ev__confbar.is-ok { background: var(--mk-green); }
.ld-ev__confbar.is-warn { background: var(--mk-amber); }
.ld-ev__confbar.is-info { background: var(--mk-blue); }
.ld-ev__conf em { font-style: normal; font-size: var(--mk-fs-micro); font-weight: 700; color: var(--mk-muted); font-variant-numeric: tabular-nums; white-space: nowrap; }
/* 来源行：会话/任务短 ID + 中文标签混排，走正文无衬线（等宽只给纯 id 串）。
   2026-12-06：原 faint + 0.85 透明度，暗色下几乎读不出是哪节课；提到 muted、去掉透明度。 */
.ld-ev__src {
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
}
/* 可见入口：整行是按钮，这枚文案不单独聚焦（避免交互控件嵌套），但给出明确动作 */
.ld-ev__go { margin-left: 8px; color: var(--mk-blue-text); font-weight: 600; white-space: nowrap; }
.ld-ev--link:hover .ld-ev__go,
.ld-ev--link:focus-visible .ld-ev__go { text-decoration: underline; }
.ld-ev__time { font-size: var(--mk-fs-micro); color: var(--mk-faint); white-space: nowrap; margin-top: 3px; }

/* ---------- 证据页布局（2026-12-01 总/分边界重排）----------
   上半屏只放当前路径切片：概念与证据表 → 预测校准 → 全宽证据时间线。
   学习压力与趋势建议是跨路径的「总」，移到页面最底部独立分组，不再夹在中间；
   切换路径时上半屏整块联动刷新，中段不会出现「毫无反应」的黑洞。 */
.ld-ev-calib { display: grid; gap: var(--wf-space-4); }
/* 时间线独占全宽（2026-12-03 撤右下角密度孤岛） */
.ld-ev-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--wf-space-4);
  align-items: stretch;
}
.ld-ev-calib + .ld-ev-grid { margin-top: 14px; }
/* 两栏等高已撤（2026-12-05 证据页 P0）：`ld-ev-main` 曾被钉在 clamp(420px, 54vh, 640px)，
   时间线内层再吃满剩余高度 = 页面 + 卡内两条滚动条，末行被裁。
   证据时间线现在整块自然展开、只留页面级滚动（见下方 .ld-ev-main .ld-ev-scroll）。 */
/* 证据时间线不再内滚（2026-12-05 走查 P0）：
   原先 `ld-ev-main` 在宽档被钉死 420–640px 高、内层 `.ld-ev-scroll` 再吃满剩余高度，
   于是同一个用户看到两套滚动条——外层页面滚（实测 2194/844），卡里还有一条 335px
   视口的细长内滚，把 25 条事件的末行切在半空。整页本来就是滚动宿主，卡不该再自锁高度：
   列表自然展开，只有一条页面滚动条。
   保留 `flex-direction: column` 让卡头/工具栏/列表纵向排布，但不再吸收高度。 */
.ld-ev-main { min-width: 0; display: flex; flex-direction: column; }
.ld-ev-main .ld-ev-scroll { flex: 0 0 auto; max-height: none; overflow: visible; }
.ld-ev-tools { display: flex; align-items: center; gap: var(--wf-space-2); flex-wrap: wrap; }
.ld-ev-filterempty { display: flex; align-items: center; gap: var(--wf-space-2); flex-wrap: wrap; }

/* 预测校准（实证命中率 + 校准分布 + 最近预测） */
.ld-cal { padding: 12px 14px 14px; display: grid; gap: var(--wf-space-3); }
/* 3 张命中率卡等宽横排（2026-12-01）：原先 2 列，右下必然空一格 */
.ld-cal__hits { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--wf-space-3); }
.ld-cal__hit { display: grid; gap: 2px; padding: 10px 12px; border: 1px solid var(--mk-line); border-radius: var(--wf-radius-xl); background: var(--mk-surface); }
.ld-cal__hit span { font-size: var(--mk-fs-micro); font-weight: 700; color: var(--mk-muted); }
.ld-cal__hit strong { font-size: var(--mk-fs-20); font-variant-numeric: tabular-nums; }
.ld-cal__hit strong.is-good { color: var(--mk-green); }
.ld-cal__hit strong.is-mid { color: var(--mk-amber); }
.ld-cal__hit strong.is-bad { color: var(--mk-red); }
.ld-cal__hit em { font-style: normal; font-size: var(--mk-fs-micro); color: var(--mk-faint); cursor: help; }
.ld-cal-details > summary { cursor: pointer; }
/* 4:6 双栏：左侧校准表（含期望带），右侧单列对账表。窄屏再落单列。 */
.ld-cal__grid {
  display: grid;
  grid-template-columns: minmax(0, 2fr) minmax(0, 3fr);
  gap: 18px;
  padding-top: 10px;
  border-top: 1px dashed var(--mk-line);
}
.ld-cal__panel { min-width: 0; display: grid; align-content: start; gap: var(--wf-space-1); }
/* 两栏是两个独立小表（左：分桶校准，右：逐条预测对账），但表头处在同一基线上、
   中间只有 18px 空隙，读起来像一张 8 列的宽表——左栏的「样本」紧贴右栏的「任务」，
   右栏的「…深度」紧贴「实测」（2026-12-05 走查截图逐字读成「深度实测」）。
   给右栏加一道竖向分隔 + 左内衬，两段表格在视觉上断开。 */
.ld-cal__panel + .ld-cal__panel {
  border-left: 1px solid var(--mk-line);
  padding-left: 18px;
}
.ld-cal__table-head {
  display: grid;
  align-items: center;
  gap: var(--wf-space-2);
  padding-bottom: 4px;
  border-bottom: 1px solid var(--mk-line);
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  color: var(--mk-faint);
  white-space: nowrap;
}
/* 表头文案比数据格宽，列宽按表头定，否则 1440 下会两两压字（2026-12-04 走查截图）。
   「样本」56 → 72：单元格要放下「1 · 低样本」一行（12.5px/700 实测 58px）。
   「预测 · 风险 / 基调 / 深度」实测 139.6px，150px 只剩 10px 余量、距「实测」8px，
   读成一串；给到 168px 留出可辨的列间空隙。 */
.ld-cal__table-head--left { grid-template-columns: 96px minmax(0, 1fr) 72px; }
.ld-cal__table-head--right { grid-template-columns: minmax(0, 1fr) 168px 62px 42px; }
.ld-cal__bucket {
  display: grid;
  grid-template-columns: 96px minmax(0, 1fr) 72px;
  align-items: center;
  gap: var(--wf-space-2);
  padding: 3px 0;
  font-size: var(--mk-fs-micro);
}
.ld-cal__bucket.is-low-sample { opacity: 0.55; }
.ld-cal__range { color: var(--mk-faint); font-variant-numeric: tabular-nums; }
.ld-cal__measure { display: flex; align-items: center; gap: var(--wf-space-2); min-width: 0; }
.ld-cal__track {
  position: relative;
  display: block;
  flex: 0 1 180px;
  width: 180px;
  max-width: 100%;
  height: 10px;
  overflow: hidden;
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-pill);
  background: var(--mk-surface-2);
}
/* 期望区间只做参照：浅中性带（color-mix 随主题走），要比轨道底色更明确一点，
   否则灰带压在灰轨道上等于没画（2026-12-04 亮/暗截图核对）。 */
.ld-cal__expected {
  position: absolute;
  top: 0;
  bottom: 0;
  background: color-mix(in srgb, var(--mk-muted) 28%, transparent);
  border-radius: var(--wf-radius-pill);
}
.ld-cal__fill { position: absolute; top: 0; bottom: 0; left: 0; z-index: 1; background: var(--mk-blue); border-radius: var(--wf-radius-pill); }
.ld-cal__fill.is-warn { background: var(--mk-amber); }
.ld-cal__val { flex: 0 0 38px; text-align: right; color: var(--mk-muted); font-variant-numeric: tabular-nums; }
.ld-cal__n { text-align: right; color: var(--mk-muted); font-variant-numeric: tabular-nums; white-space: nowrap; }
/* 「样本」单元格：数字与「低样本」并排一行（原 em 是 display: block，必然换行）。
   `1 · 低样本` 一行 58px，列宽 72px 放得下；不再把行高从 21px 撑到 41px。 */
.ld-cal__n em { font-style: normal; font-size: var(--mk-fs-micro); color: var(--mk-amber); }
.ld-cal__n em::before { content: ' · '; color: var(--mk-faint); }
.ld-cal__note { margin: 2px 0 0; font-size: var(--mk-fs-micro); line-height: 1.55; color: var(--mk-faint); }
.ld-cal__recent { display: grid; }
.ld-cal__row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 150px 62px 42px;
  align-items: center;
  gap: var(--wf-space-2);
  padding: 5px 0;
  font-size: var(--mk-fs-micro);
  border-bottom: 1px solid var(--mk-line);
}
.ld-cal__row:last-child { border-bottom: none; }
.ld-cal__task { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--mk-ink); cursor: help; }
.ld-cal__pred {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--mk-muted);
  font-variant-numeric: tabular-nums;
}
.ld-cal__pred b { color: var(--mk-ink); font-weight: 700; }
.ld-cal__pred span { color: var(--mk-faint); padding: 0 2px; }
.ld-cal__outcome { display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; color: var(--mk-muted); }
.ld-cal__dot { display: inline-block; width: 6px; height: 6px; border-radius: 50%; background: var(--mk-faint); }
.ld-cal__outcome.is-smooth .ld-cal__dot { background: var(--mk-green); }
.ld-cal__outcome.is-hard .ld-cal__dot { background: var(--mk-red); }
.ld-cal__outcome.is-pending .ld-cal__dot { background: var(--mk-faint); }
.ld-cal__verdict { text-align: right; font-weight: 700; white-space: nowrap; color: var(--mk-muted); }
.ld-cal__verdict.is-high,
.ld-cal__verdict.is-low { color: var(--mk-amber); }
.ld-cal__verdict.is-pending { color: var(--mk-faint); }
.ld-cal__empty { margin: 0; padding: 10px 0; font-size: var(--mk-fs-micro); color: var(--mk-faint); }
@media (max-width: 1100px) {
  .ld-ev-grid { grid-template-columns: 1fr; }
  /* 窄屏同样不锁高度：证据时间线整块展开（2026-12-05 与宽档一致，撤 440px 内滚） */
  .ld-ev-main { height: auto; }
  .ld-ev-main .ld-ev-scroll { max-height: none; overflow: visible; }
  /* 4:6 双栏在窄屏落单列，避免右侧单列对账表被压成两三个字一行 */
  .ld-cal__grid { grid-template-columns: 1fr; gap: var(--wf-space-4); }
}
/* 手机宽度下两列 kv 仍会压邮箱，落单列 */
/* 窄屏落单列后左右两栏是上下关系，竖分隔线要跟着撤掉，否则会变成一道孤立竖线 */
@media (max-width: 1100px) {
  .ld-cal__panel + .ld-cal__panel { border-left: 0; padding-left: 0; }
}
@media (max-width: 560px) {
  .ld-cal__table-head--left,
  .ld-cal__bucket { grid-template-columns: 78px minmax(0, 1fr) 40px; gap: var(--wf-space-1); }
  /* 375 下「样本」列已落 40px、放不下「1 · 低样本」：允许它折回两行（窄屏是必要取舍） */
  .ld-cal__n em::before { content: ''; }
  .ld-cal__n em { display: block; }
  /* 375 下「预测风险区间」6 字宽于 78px 列：允许表头折行，别压到下一列 */
  .ld-cal__table-head { white-space: normal; }
  /* 375 下四列并排必然压字：对账行改成两行（任务独占一行，预测/实测/判定在第二行），
     不再保留宽屏的列头（列头在窄屏没有对齐价值，反而与数据错位）。 */
  .ld-cal__table-head--right { display: none; }
  .ld-cal__row {
    grid-template-columns: minmax(0, 1fr) auto auto;
    row-gap: 2px;
    column-gap: var(--wf-space-2);
    padding: 7px 0;
  }
  .ld-cal__task { grid-column: 1 / -1; white-space: normal; overflow: visible; }
  .ld-cal__pred { grid-column: 1; grid-row: 2; }
  .ld-cal__outcome { grid-column: 2; grid-row: 2; justify-self: end; }
  .ld-cal__verdict { grid-column: 3; grid-row: 2; }
  .ld-cal__hits { grid-template-columns: 1fr; }
}
/* ========== 大屏/4K 适配（全站 mk 体系档位：≥2000px 字号放大） ========== */
@media (min-width: 2000px) {
  .ld-ev__main strong { font-size: var(--mk-fs-body); }
  .ld-ev__main span { font-size: var(--mk-fs-micro); }
  .ld-ev__time { font-size: var(--mk-fs-micro); }
  .ld-ev__signal { font-size: var(--mk-fs-micro); }
  .ld-ev__conf em { font-size: var(--mk-fs-micro); }
  .ld-ev__src { font-size: var(--mk-fs-micro); }
  .ld-none { padding: 21px 19px; }
  .ld-none__hint { font-size: var(--mk-fs-micro); }
  .ld-none { font-size: var(--mk-fs-body); }
  .ld-ev { padding: 12px 18px; gap: var(--wf-space-3); }
  .ld-ev__dot { width: 9px; height: 9px; }
}
@media (min-width: 2800px) {
  .ld-none { font-size: var(--mk-fs-body); }
  .ld-ev__main strong { font-size: var(--mk-fs-body); }
  .ld-ev__main span { font-size: var(--mk-fs-micro); }
  .ld-ev__time { font-size: var(--mk-fs-micro); }
  .ld-ev__signal { font-size: var(--mk-fs-micro); }
  .ld-ev__conf em { font-size: var(--mk-fs-micro); }
  .ld-ev__src { font-size: var(--mk-fs-micro); }
  .ld-none { padding: 25px 22px; }
  .ld-none__hint { font-size: var(--mk-fs-micro); }
  .ld-ev { padding: 14px 21px; gap: var(--wf-space-4); }
  .ld-ev__dot { width: 11px; height: 11px; }
}
@media (min-width: 3600px) {
  .ld-none { font-size: var(--mk-fs-emphasis); }
  .ld-ev__main strong { font-size: var(--mk-fs-emphasis); }
  .ld-ev__main span { font-size: var(--mk-fs-emphasis); }
  .ld-ev__time { font-size: var(--mk-fs-body); }
  .ld-ev__signal { font-size: var(--mk-fs-body); }
  .ld-ev__conf em { font-size: var(--mk-fs-body); }
  .ld-ev__src { font-size: var(--mk-fs-body); }
  .ld-none { padding: 29px 26px; }
  .ld-none__hint { font-size: var(--mk-fs-emphasis); }
  .ld-ev { padding: 16px 25px; gap: 19px; }
  .ld-ev__dot { width: 13px; height: 13px; }
}
/* ================= 暗色模式（D1 补完）：证据页补漏 ================= */
:global(html[data-theme='dark']) .ld-ev__signal.is-muted { border-bottom-color: var(--wf-border-light); }
</style>
