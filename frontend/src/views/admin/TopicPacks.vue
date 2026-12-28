<template>
  <div :class="embedded ? 'mk-page--fill tp-embedded' : 'mk-page'">
    <MkPageHead v-if="!embedded" title="平台方向">
      <template #actions>
        <button type="button" class="mk-btn mk-btn--sm" :disabled="importing" @click="pickImportFile">
          {{ importing ? '导入中…' : '导入方向' }}
        </button>
        <!-- 有行时只有一个新建出口：独立页归页头、嵌入态归卡头；空态归空态 CTA。 -->
        <button v-if="rows.length" type="button" class="mk-btn mk-btn--sm mk-btn--primary" @click="openCreate">新建方向</button>
      </template>
    </MkPageHead>
    <!-- 导入入口的文件选择框：页头、列表工具栏和工作区顶栏的「导入方向」都触发它（共建包是 JSON 文件） -->
    <input ref="importInputEl" class="tp-hidden" type="file" accept="application/json,.json" @change="onImportFile" />

    <TopicPacksMainbar v-if="!inWorkspace && (mainState === 'ready' || (mainState === 'none' && rows.length))"
      :ready="mainState === 'ready'" :slug="stats.defaultTopicSlug" @open="backToMain" />
    <div v-if="!inWorkspace && mainState === 'missing'" class="mk-alert mk-alert--row" role="alert">
      <span class="mk-alert__msg">主方向配置指向 <code>{{ stats.defaultTopicSlug }}</code>，但没有找到这个方向（可能已被删除或改名）。请检查部署配置 <code>DEFAULT_TOPIC_PACK_SLUG</code>。</span>
    </div>
    <div v-else-if="!inWorkspace && mainState === 'unknown'" class="mk-alert mk-alert--row" role="alert">
      <span class="mk-alert__msg">读数加载失败，无法确定主方向。</span>
      <span class="mk-alert__act"><button type="button" class="mk-alert__btn" @click="loadStats">重试</button></span>
    </div>

    <MockSkeletonTable v-if="mainState === 'loading'" :cols="4" />
    <TopicPacksStart
      v-else-if="!inWorkspace && !loading && !loadError && !rows.length && !hasListFilter"
      :importing="importing"
      :show-import="embedded"
      :main-unset="mainState === 'none'"
      @create="openCreate"
      @import="pickImportFile"
    />
    <div v-else-if="!inWorkspace" class="mk-card mk-card--fill">
      <div class="mk-card__head">
        <div class="mk-filter">
          <MkPillSelect
            v-model="statusFilter"
            label="状态"
            aria-label="按状态筛选"
            :options="statusOptions"
            :active="!!statusFilter"
            @update:model-value="reload(1)"
          />
        </div>
        <span class="mk-card__head-right">
          <MkFilterSearch v-model="keyword" placeholder="搜索名称 / 标识 / 简介" @update:model-value="onSearch" />
          <!-- 嵌入在运营中心时没有页头，导入入口只能挂在这里；独立页由页头给，不重复 -->
          <button v-if="embedded" type="button" class="mk-btn mk-btn--sm" :disabled="importing" @click="pickImportFile">
            {{ importing ? '导入中…' : '导入方向' }}
          </button>
          <button v-if="embedded && rows.length" type="button" class="mk-btn mk-btn--sm mk-btn--primary" @click="openCreate">新建方向</button>
        </span>
      </div>

      <MockSkeletonTable v-if="loading && !rows.length" :cols="6" />
      <MkEmptyState
        v-else-if="loadError"
        min
        tone="error"
        title="方向加载失败"
        description="方向列表加载失败，请重试。"
        action-text="重试"
        action-busy-text="重试中…"
        :action-busy="loading"
        @action="reload()"
      />
      <MkEmptyState
        v-else-if="!rows.length"
        min
        title="没有符合条件的方向"
        description="换个状态或关键词再试试。"
        action-text="清空筛选"
        @action="clearListFilters"
      />
      <div v-else class="mk-table-scroll tp-list">
        <!-- 状态一格两行：生命周期徽章 + 对学习者的实际效果。原先「状态」「入口」各占一列，
             读者要自己把两格拼成一句「启用但没开放」；「最近同步」与更新时间几乎相同，合并掉。 -->
        <table class="mk-table mk-table--nowrap mk-table--click">
          <thead>
            <tr>
              <th scope="col">方向</th>
              <th scope="col">受众</th>
              <th scope="col">资料</th>
              <th scope="col">状态</th>
              <th scope="col">更新时间</th>
              <th scope="col" class="tp-col-go" aria-hidden="true"></th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="row in rows"
              :key="row.id"
              class="tp-row"
              tabindex="0"
              @click="openFromList(row.id)"
              @keydown.enter.prevent="openFromList(row.id)"
              @keydown.space.prevent="openFromList(row.id)"
            >
              <td>
                <div class="mk-cell-main">{{ row.title }}</div>
                <!-- 主方向标记放副行：徽章挤到标题行会吃掉标题宽度（同 mk-cell-subline 的口径） -->
                <div class="tp-sub tp-row__sub">
                  <span class="tp-row__slug">{{ row.slug }}</span>
                  <span v-if="row.id === mainId" class="mk-badge mk-badge--info mk-badge--sm">主方向</span>
                </div>
              </td>
              <td>
                <span v-if="row.audience">{{ row.audience }}</span>
                <span v-else class="mk-na">—</span>
              </td>
              <td>{{ row.materialCount }} 份</td>
              <td class="tp-row__state">
                <span class="mk-badge" :class="statusBadgeClass(row.status)">{{ statusText(row.status) }}</span>
                <span class="tp-row__effect" :class="{ 'tp-row__effect--on': row.entryEnabled && row.status === 'active' }">{{ entryEffectText(row) }}</span>
              </td>
              <td>{{ formatTime(row.updatedAt) }}</td>
              <td class="tp-col-go" aria-hidden="true">›</td>
            </tr>
          </tbody>
        </table>
      </div>
      <Pagination
        :page="page"
        :page-size="pageSize"
        :total="total"
        :loading="loading"
        unit="个"
        @update:page="(next: number) => { page = next; reload() }"
        @update:page-size="(next: number) => { pageSize = next; reload(1) }"
      />
    </div>

    <!-- 新建 / 编辑弹层 -->
    <Teleport to="body">
      <div v-if="formOpen" ref="maskRef" class="mk-modal" role="dialog" aria-modal="true" aria-label="方向信息">
        <div ref="panelRef" class="mk-modal__panel tp-modal">
          <header class="mk-modal__head">
            <h3 class="mk-modal__title">{{ editingId ? '编辑方向' : '新建方向' }}</h3>
            <button type="button" class="mk-modal__close" aria-label="关闭" @click="closeForm"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" style="display:block"><path d="M18 6 6 18M6 6l12 12" /></svg></button>
          </header>
          <div class="mk-modal__body tp-form">
            <label class="tp-field">
              <span class="tp-field__label">方向名称 <span class="tp-req" aria-hidden="true">*</span></span>
              <input v-model="form.title" class="mk-input" maxlength="80" placeholder="如：初三数学 · 二次函数" />
            </label>
            <label class="tp-field">
              <span class="tp-field__label">入口标识 <span v-if="!editingId" class="tp-req" aria-hidden="true">*</span></span>
              <input
                v-model="form.slug"
                class="mk-input"
                maxlength="64"
                placeholder="如：quadratic-functions"
                :disabled="!!editingId"
              />
            </label>
            <label class="tp-field">
              <span class="tp-field__label">简介</span>
              <textarea v-model="form.summary" class="mk-input tp-textarea" rows="2" maxlength="300" placeholder="一句话说明这个方向教什么" />
            </label>
            <label class="tp-field">
              <span class="tp-field__label">适用对象</span>
              <input v-model="form.audience" class="mk-input" maxlength="120" placeholder="如：初三学生 / 新入职销售" />
            </label>
            <label class="tp-field">
              <span class="tp-field__label">本轮覆盖范围</span>
              <textarea
                v-model="form.scopeIncludeText"
                class="mk-input tp-textarea"
                rows="3"
                placeholder="每行一条，如：二次函数图像与性质"
              />
            </label>
            <label class="tp-field">
              <span class="tp-field__label">排除项</span>
              <textarea
                v-model="form.scopeExcludeText"
                class="mk-input tp-textarea"
                rows="3"
                placeholder="每行一条，如：竞赛题、三角函数"
              />
            </label>
            <p v-if="formError" class="tp-form__error">{{ formError }}</p>
          </div>
          <footer class="mk-modal__foot">
            <span v-if="formMissing.length" class="tp-form__missing">还缺：{{ formMissing.join('、') }}</span>
            <button type="button" class="mk-btn mk-btn--sm" @click="closeForm">取消</button>
            <button type="button" class="mk-btn mk-btn--sm mk-btn--primary" :disabled="formSaving || formMissing.length > 0" @click="saveForm">
              {{ formSaving ? '保存中…' : '保存' }}
            </button>
          </footer>
        </div>
      </div>
    </Teleport>

    <!-- 方向工作台。进入页签默认落在主方向上，从列表里点开其它方向也在这里看。
         结构：顶栏（返回 / 导入 / 新建）→ 页头（身份、读数、状态与入口开关）→ 上线检查（仅草稿）
         → 三个分区页签（资料池 / 验课 / 范围与入口）。一次只展开一个分区、占满整行，
         替掉原先「左栏声明+入口、右栏资料池+验课」的长页：左栏总比右栏短一截，底下空出一大块。
         页签外壳是固定高度的 fill 布局，整块在容器内滚动；不放页级读数带（2026-12-05 方案 A）。 -->
    <div v-if="inWorkspace" class="tp-workspace" :aria-label="detail?.title || '方向加载中'">
      <div class="tp-topbar">
        <div class="tp-topbar__nav">
          <button type="button" class="mk-btn mk-btn--sm" title="回到全部方向的列表" @click="leaveWorkspace">
            <span aria-hidden="true">←</span> 全部方向<span class="tp-count">{{ total }}</span>
          </button>
          <button v-if="detail && !isMain && mainState === 'ready'" type="button" class="mk-btn mk-btn--sm" @click="backToMain">回到主方向</button>
        </div>
        <div v-if="embedded" class="tp-topbar__actions">
          <button type="button" class="mk-btn mk-btn--sm" :disabled="importing" @click="pickImportFile">
            {{ importing ? '导入中…' : '导入方向' }}
          </button>
          <button type="button" class="mk-btn mk-btn--sm mk-btn--primary" @click="openCreate">新建方向</button>
        </div>
      </div>

      <MkDetailHero
        v-if="detail"
        :avatar="detail.title.charAt(0)"
        :title="detail.title"
        :sub="heroSub"
        :desc="detail.summary || undefined"
      >
        <template #pills>
          <span v-if="isMain" class="mk-badge mk-badge--info">主方向</span>
          <span class="mk-badge" :class="statusBadgeClass(detail.status)" :title="statusTitle">{{ statusText(detail.status) }}</span>
        </template>
        <template #facts>
          <div v-for="f in heroFacts" :key="f.label" class="tp-hero-fact">
            <dt>{{ f.label }}</dt>
            <dd>{{ f.value }}</dd>
          </div>
        </template>
        <template #actions>
          <!-- 状态与入口都在页头：入口是开关（主方向开着 = 全平台学习者新发起的会话都归到它；
               其它方向 = 专属链接能不能进），旁边是生命周期按钮。原先生命周期按钮埋在「声明」卡的
               定义列表里，两处状态各说各话。 -->
          <MkSwitch
            :model-value="detail.entryEnabled"
            :label="isMain ? '对全平台学习者生效' : '通过专属链接开放'"
            :state-text="entrySwitchState"
            :tone="detail.entryEnabled && detail.status !== 'active' ? 'warn' : 'default'"
            :disabled="!detail.entryEnabled && detail.status !== 'active'"
            :busy="statusSaving"
            :title="entrySwitchTitle"
            @update:model-value="setEntry"
          />
          <span class="tp-hero__divider" aria-hidden="true"></span>
          <!-- 状态机：草稿 → 启用 → 下线；已下线只能先回到草稿再启用（后端不允许已归档直接启用）。 -->
          <button
            v-if="detail.status === 'draft'"
            type="button"
            class="mk-btn mk-btn--sm"
            :class="{ 'mk-btn--primary': readyToEnable }"
            :disabled="statusSaving"
            @click="setStatus('active')"
          >启用</button>
          <button
            v-else-if="detail.status === 'active'"
            type="button"
            class="mk-btn mk-btn--sm"
            :disabled="statusSaving"
            @click="setStatus('archived')"
          >下线</button>
          <button
            v-else
            type="button"
            class="mk-btn mk-btn--sm"
            :disabled="statusSaving"
            title="已下线的方向先回到草稿，才能重新编辑并启用"
            @click="setStatus('draft')"
          >回到草稿</button>
          <!-- 导出 / 删除是低频动作，收进 ⋯ 菜单，不与状态按钮同权平铺 -->
          <div class="mk-menu tp-more">
            <button
              type="button"
              class="mk-menu__btn"
              aria-label="更多操作"
              aria-haspopup="menu"
              :aria-expanded="menuOpen"
              title="导出、删除"
              @click.stop="toggleMenu('pack')"
            >⋯</button>
            <div v-if="menuOpen" class="mk-menu__pop" role="menu" aria-label="更多操作" :style="popStyle" @click.stop>
              <button type="button" class="mk-menu__item" role="menuitem" :disabled="exporting" @click="exportFromMenu">
                {{ exporting ? '导出中…' : '导出方向' }}
              </button>
              <div class="mk-menu__sep" role="separator"></div>
              <button type="button" class="mk-menu__item mk-menu__item--danger" role="menuitem" :disabled="deleting" @click="removeFromMenu">
                {{ deleting ? '删除中…' : '删除方向' }}
              </button>
            </div>
          </div>
        </template>
      </MkDetailHero>
      <MockSkeletonTable v-else flat :cols="4" />

      <!-- 上线检查（仅草稿）：把「建好之后还要做什么」排成一行，第一个没完成的步骤给动作 -->
      <div v-if="detail && detail.status === 'draft'" class="tp-readiness" role="status" aria-label="上线检查">
        <span class="tp-readiness__label">上线检查</span>
        <span
          v-for="step in readinessSteps"
          :key="step.key"
          class="mk-badge"
          :class="step.done ? 'mk-badge--ok' : step.next ? 'mk-badge--warn' : 'mk-badge--muted'"
        >{{ step.label }}</span>
        <button v-if="readinessAction" type="button" class="mk-btn mk-btn--sm" @click="readinessAction.run">{{ readinessAction.label }}</button>
      </div>

      <div v-if="detail" class="tp-body">
        <MkSubTabs v-model="activeTab" id-base="tp-section" :tabs="sectionTabs" />

        <!-- ===== 分区一：资料池 ===== -->
        <section
          v-if="activeTab === 'materials'"
          id="tp-section-panel-materials"
          role="tabpanel"
          aria-labelledby="tp-section-tab-materials"
          class="mk-card tp-panel"
          aria-label="资料池"
        >
          <div class="mk-card__head">
            <h3 class="mk-card__title">资料池</h3>
            <span class="mk-card__head-right">
              <span class="mk-card__meta">{{ detail.materialCount }} / {{ TOPIC_PACK_MATERIAL_LIMIT }} 份</span>
              <input ref="fileInputEl" type="file" class="tp-hidden" multiple accept=".pdf,.docx,.pptx,.xlsx,.txt,.md,.markdown,.csv" @change="onPickFiles" />
              <button type="button" class="mk-btn mk-btn--sm" :disabled="syncing" @click="fileInputEl?.click()">上传资料</button>
              <button
                type="button"
                class="mk-btn mk-btn--sm"
                :class="{ 'mk-btn--ghost': sourcePanel === 'local' }"
                :aria-expanded="sourcePanel === 'local'"
                @click="toggleSourcePanel('local')"
              >本地目录</button>
              <button
                type="button"
                class="mk-btn mk-btn--sm"
                :class="{ 'mk-btn--ghost': sourcePanel === 'mcp' }"
                :aria-expanded="sourcePanel === 'mcp'"
                @click="toggleSourcePanel('mcp')"
              >MCP 知识库</button>
            </span>
          </div>
          <!-- 上传常驻，本地目录 / MCP 按需展开一行，不再三条输入通栏铺开。 -->
          <div v-if="sourcePanel" class="tp-source tp-card__body tp-card__body--tight">
            <template v-if="sourcePanel === 'local'">
              <div class="tp-source__row">
                <input v-model="localDirPath" class="mk-input tp-source__input" placeholder="服务器白名单内的子目录，如 topics/linear-algebra" />
                <button
                  type="button"
                  class="mk-btn mk-btn--sm"
                  :disabled="syncing || !capabilities.localDir"
                  :title="capabilities.localDir ? '按内容哈希新增/更新/摘除' : '未配置允许挂载目录，该来源不可用'"
                  @click="syncLocalDir"
                >重扫</button>
              </div>
              <p v-if="!capabilities.localDir" class="tp-source__hint">
                本地目录来源未启用：需要在服务端配置 <code>TOPIC_PACK_ALLOWED_ROOTS</code>。
              </p>
            </template>
            <div v-else class="tp-source__row">
              <input v-model="mcpToolId" class="mk-input tp-source__input" placeholder="知识库工具，如 kb-server:search" title="填 服务名:工具名，取自已配置的 MCP 服务器" />
              <input v-model="mcpQuery" class="mk-input tp-source__input" placeholder="查询参数，如 query=二次函数" />
              <button type="button" class="mk-btn mk-btn--sm" :disabled="syncing || !mcpToolId.trim()" @click="syncMcp">同步</button>
            </div>
          </div>
          <div v-if="syncMessage || syncFailed.length" class="tp-card__body tp-card__body--tight">
            <p v-if="syncMessage" class="tp-sync-msg" :class="{ 'tp-sync-msg--bad': syncFailed.length > 0 }">
              {{ syncMessage }}
              <!-- 资料变了，上一次验课就不能代表现在的资料池：给一步到位的入口 -->
              <button v-if="showValidateHint" type="button" class="mk-link tp-sync__go" @click="activeTab = 'validation'">去验课 ›</button>
            </p>
            <ul v-if="syncFailed.length" class="tp-sync-failed">
              <li v-for="item in syncFailed" :key="item.name">{{ item.name }}：{{ item.reason }}</li>
            </ul>
          </div>

          <TopicPackAtlasBar
            :atlas="detail.atlas"
            :reindexing="reindexing"
            @reindex="reindexPack"
          />

          <div v-if="materials.length" class="mk-table-scroll">
            <table class="mk-table mk-table--nowrap mk-table--dense tp-mat-table">
              <thead>
                <tr>
                  <th scope="col">资料</th>
                  <th scope="col">来源</th>
                  <th scope="col">字数</th>
                  <th scope="col">章节</th>
                  <th scope="col">加入时间</th>
                  <th scope="col" class="tp-col-act"><span class="tp-sr">操作</span></th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="(m, index) in materials" :key="m.materialId" class="tp-mat">
                  <td>
                    <div class="mk-cell-main" :title="m.sourceRef || undefined">{{ m.displayName }}</div>
                  </td>
                  <td>
                    <span class="mk-badge mk-badge--muted" :title="m.sourceRef || undefined">{{ sourceText(m.sourceKind) }}</span>
                  </td>
                  <td>{{ m.charCount }}</td>
                  <td>{{ m.headingCount }}</td>
                  <td>{{ formatTime(m.createdAt) }}</td>
                  <td class="tp-col-act">
                    <button
                      v-if="materials.length > 1"
                      type="button"
                      class="mk-btn mk-btn--sm mk-btn--ghost tp-mat-move"
                      aria-label="上移"
                      title="上移（提高优先次序）"
                      :disabled="syncing || reordering || index === 0"
                      @click="moveMaterial(index, -1)"
                    >↑</button>
                    <button
                      v-if="materials.length > 1"
                      type="button"
                      class="mk-btn mk-btn--sm mk-btn--ghost tp-mat-move"
                      aria-label="下移"
                      title="下移（降低优先次序）"
                      :disabled="syncing || reordering || index === materials.length - 1"
                      @click="moveMaterial(index, 1)"
                    >↓</button>
                    <!-- 摘除是危险且低频的动作：平时不显形，行悬停 / 键盘聚焦到行内才出现，不逐行抢视线 -->
                    <button type="button" class="mk-btn mk-btn--sm mk-btn--danger-ghost tp-mat-remove" :disabled="syncing" @click="detach(m.materialId)">摘除</button>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <p v-else-if="materialsError" class="tp-sec__empty tp-sec__empty--error tp-card__body">资料加载失败，请刷新重试（不要据此判断方向里没有资料）。</p>
          <p v-else class="mk-empty--line tp-card__body">还没有资料。上传文件、挂载目录或从 MCP 同步都可以。</p>
        </section>

        <!-- ===== 分区二：验课 ===== -->
        <TopicPackValidationSection
          v-else-if="activeTab === 'validation'"
          :validation-run="validationRun"
          :starting="validationStarting"
          :poll-stopped="validationPollStopped"
          :max-poll-failures="VALIDATION_POLL_MAX_FAILURES"
          :material-count="detail.materialCount"
          :pack-status="detail.status"
          :format-time="formatTime"
          @start="startValidation"
          @retry-poll="retryValidationPolling"
        />

        <!-- ===== 分区三：范围与入口 ===== -->
        <div
          v-else
          id="tp-section-panel-scope"
          role="tabpanel"
          aria-labelledby="tp-section-tab-scope"
          class="tp-scope-grid"
        >
          <section class="mk-card" aria-label="范围与边界">
            <div class="mk-card__head">
              <h3 class="mk-card__title">范围与边界</h3>
              <span class="mk-card__head-right">
                <button type="button" class="mk-btn mk-btn--sm" @click="openEdit">编辑</button>
              </span>
            </div>
            <dl class="tp-kv tp-card__body">
              <dt>受众</dt>
              <dd>
                <span v-if="detail.audience">{{ detail.audience }}</span>
                <span v-else class="mk-na">—</span>
              </dd>
              <dt>覆盖范围</dt>
              <dd>{{ detail.scopeInclude.length ? detail.scopeInclude.join('、') : '未声明' }}</dd>
              <dt>排除项</dt>
              <dd>
                <span v-if="detail.scopeExclude.length" class="tp-exclude">{{ detail.scopeExclude.join('、') }}</span>
                <span v-else class="mk-na">—</span>
              </dd>
            </dl>
          </section>

          <!-- 入口：对主方向来说是全平台开关（在页头），对其它方向是专属链接 + 口令。 -->
          <section class="mk-card" aria-label="入口">
            <div class="mk-card__head">
              <h3 class="mk-card__title">入口</h3>
              <span class="mk-card__meta">{{ isMain ? '全平台生效' : '仅专属链接' }}</span>
            </div>
            <div class="tp-entry tp-card__body">
              <div class="tp-entry__link">
                <span class="tp-entry__url" :title="entryLink">{{ entryLink }}</span>
                <button type="button" class="mk-btn mk-btn--sm" @click="copyEntryLink">复制</button>
              </div>
              <div class="tp-entry__code">
                <input v-model="accessCode" class="mk-input tp-source__input" placeholder="访问口令（可选，至少 4 位）" />
                <button type="button" class="mk-btn mk-btn--sm" :disabled="statusSaving" @click="saveAccessCode">设置口令</button>
                <button
                  v-if="detail.hasAccessCode"
                  type="button"
                  class="mk-btn mk-btn--sm"
                  :disabled="statusSaving"
                  @click="clearAccessCode"
                >清除口令</button>
              </div>
              <p class="tp-source__hint">{{ accessCodeHint }}</p>
            </div>
          </section>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
/**
 * 方向管理页（运营中心 → 平台方向）。界面上统一叫「方向」；代码、接口与设计文档里的专题包（topic pack）是同一个东西。
 *
 * 页面只围绕一个主方向组织：进页签直接落在主方向的工作台（顶栏 / 页头 / 上线检查 / 资料池 · 验课 · 范围与入口三个分区），
 * 其余方向收在「全部方向」列表里，只通过专属链接开放。主方向由部署配置
 * `DEFAULT_TOPIC_PACK_SLUG` 指定，这里只读展示，不改部署配置。
 *
 * 语义：一个方向 = 一份范围声明（名称/受众/覆盖/排除）+ 一套私有资料池；
 * 资料三源：后台上传 / 本地目录重扫 / MCP 知识库同步，统一落 `topic-<packId>` 归属目录。
 * 入口：/goal-conversation?topic=<slug>，可选访问口令。
 */
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { adminTopicPacksApi } from '@/api/adminApi'
import MkPageHead from '@/components/mk/MkPageHead.vue'
import MkDetailHero from '@/components/mk/MkDetailHero.vue'
import MkSwitch from '@/components/mk/MkSwitch.vue'
import MkSubTabs from '@/components/mk/MkSubTabs.vue'
import MkFilterSearch from '@/components/mk/MkFilterSearch.vue'
import MkPillSelect from '@/components/mk/MkPillSelect.vue'
import MkEmptyState from '@/components/mk/MkEmptyState.vue'
import MockSkeletonTable from './SkeletonTable.vue'
import Pagination from './Pagination.vue'
import TopicPacksStart from './TopicPacksStart.vue'
import TopicPacksMainbar from './TopicPacksMainbar.vue'
import TopicPackAtlasBar from './topic-packs/TopicPackAtlasBar.vue'
import TopicPackValidationSection from './topic-packs/TopicPackValidationSection.vue'
import {
  STATUS_OPTIONS,
  TOPIC_PACK_MATERIAL_LIMIT,
  entryEffectText as formatEntryEffectText,
  entryStateText,
  errorMessage,
  formatTime,
  scopeValidationError,
  sourceText,
  splitLines,
  statusBadgeClass,
  statusText,
  type PackDetail,
  type PackRow,
} from './topic-packs/topicPackHelpers'
import { VALIDATION_POLL_MAX_FAILURES, useTopicPackValidation } from './topic-packs/useTopicPackValidation'
import { useTopicPackImportExport } from './topic-packs/useTopicPackImportExport'
import { useTopicPackMaterials } from './topic-packs/useTopicPackMaterials'
import { useEscape } from './useEscape'
import { useOverlay, useMaskClose } from './useOverlay'
import { useRowMenu } from './useRowMenu'
import { askConfirm, doneConfirm, failConfirm } from './useConfirm'
import { toast } from '@/utils/toast'
import { copyText } from '@/utils/clipboard'
import { liveRefreshSeq } from './live'

withDefaults(defineProps<{ embedded?: boolean }>(), { embedded: false })

const statusOptions = STATUS_OPTIONS

const rows = ref<PackRow[]>([])
const total = ref(0)
const page = ref(1)
const pageSize = ref(20)
const statusFilter = ref('')
const keyword = ref('')
const loading = ref(false)
const loadError = ref(false)
const hasListFilter = computed(() => !!statusFilter.value || !!keyword.value.trim())
const stats = reactive({ total: 0, active: 0, entryOpen: 0, materialTotal: 0, defaultTopicSlug: '' })
const capabilities = reactive({ upload: true, localDir: false, localRoots: [] as string[], mcp: true })

const detail = ref<PackDetail | null>(null)
const sessionStats = reactive({ total: 0, withPath: 0 })
const accessCode = ref('')
/** 本次页面会话里刚设置的口令明文：只用于把口令带进入口链接（后端只存哈希、不回读）。
 *  刷新/切到别的方向即丢；没有它时链接不带 code，需运营手动追加。 */
const linkCode = ref('')
const statusSaving = ref(false)
const deleting = ref(false)

/** 页面只围绕一个主方向组织（部署配置 DEFAULT_TOPIC_PACK_SLUG，学习者端无感）。
 *  loading = 读数未回；none = 未配置；missing = 配置指向的方向不存在；unknown = 读数失败；ready = 已定位。 */
type MainState = 'loading' | 'none' | 'missing' | 'unknown' | 'ready'
const mainState = ref<MainState>('loading')
const mainId = ref('')
/** 列表里被主动点开的方向：主方向解析回来时不抢它的位置。 */
const pickedId = ref('')
/** 运营应当留在列表上（删除之后）。读数一刷新，主方向解析就会把页面带回工作台，这里明确拦住。 */
const stayOnList = ref(false)
/** direction = 方向工作台（进页面默认落在主方向上）；list = 全部方向列表。 */
const view = ref<'direction' | 'list'>('list')
const inWorkspace = computed(() => view.value === 'direction')
/** 工作台里展开的分区：资料池 / 验课 / 范围与入口。换一个方向时回到资料池。 */
type SectionTab = 'materials' | 'validation' | 'scope'
const activeTab = ref<SectionTab>('materials')
/** 页头 ⋯ 菜单（导出 / 删除）：复用全站行菜单，点击别处与 Esc 自动收起。 */
const { menuOpen, popStyle, toggleMenu, closeMenu } = useRowMenu()
const isMain = computed(() => !!detail.value && detail.value.id === mainId.value)
const entryEffectText = (pack: { status: string; entryEnabled: boolean; id?: string }) =>
  formatEntryEffectText(pack, mainId.value)

const {
  materials,
  materialsError,
  localDirPath,
  mcpToolId,
  mcpQuery,
  syncing,
  reindexing,
  reordering,
  syncMessage,
  syncFailed,
  fileInputEl,
  materialsChanged,
  sourcePanel,
  toggleSourcePanel,
  loadMaterials,
  onPickFiles,
  syncLocalDir,
  syncMcp,
  reindexPack,
  moveMaterial,
  detach,
} = useTopicPackMaterials({
  detail,
  openDetailRefresh: () => openDetailRefresh(),
  loadStats: () => loadStats(),
})

const {
  validationRun,
  validationStarting,
  validationPollStopped,
  validationTabCount,
  stopValidationPolling,
  resetValidationPollState,
  retryValidationPolling,
  pollValidation,
  loadLatestValidation,
  startValidation,
} = useTopicPackValidation({
  detail,
  isValidationTabActive: () => activeTab.value === 'validation',
})

const {
  exporting,
  importing,
  importInputEl,
  pickImportFile,
  onImportFile,
  exportFromMenu,
} = useTopicPackImportExport({
  detail,
  syncMessage,
  syncFailed,
  reload: (p) => reload(p),
  openFromList: (id) => openFromList(id),
  closeMenu,
})

// 口令只拦得住「按链接进入」。主方向不带链接也会被绑定，口令在它身上拦不住任何人，说明里要讲清楚。
const accessCodeHint = computed(() => {
  if (isMain.value) {
    return detail.value?.hasAccessCode
      ? '已设置口令，但主方向不需要：不带链接的会话也会归到它，口令拦不住任何人。'
      : '未设口令：主方向不需要口令，学习者不带链接也会归到它。'
  }
  return detail.value?.hasAccessCode
    ? linkCode.value
      ? '链接已带上刚才设置的口令（仅本次页面内有效；口令只存哈希，刷新后需手动在链接后追加 &code=口令）。'
      : '已设置口令：学习者端没有口令输入框，入口链接必须自带 ?code=口令（口令只存哈希、不回读，请手动在链接后追加 &code=口令）。'
    : '未设口令：登录用户点链接即进入，页面上不出现任何方向提示。'
})

/** 页头事实行：这个方向自己的读数，取代原先的四格读数带。 */
const heroFacts = computed(() => {
  const d = detail.value
  if (!d) return []
  const run = validationRun.value
  const s = run?.summary
  // 批级失败（run.error、无 summary）也要写「失败」，不能因为没读数就退回「—」当成没验过
  const validation = run?.status === 'running'
    ? (validationPollStopped.value ? '刷新停止' : '跑批中')
    : run?.status === 'failed'
      ? '失败'
      : s ? `${s.pathReady} / ${s.personaCount} 就绪` : '—'
  return [
    { label: '资料', value: `${d.materialCount} / ${TOPIC_PACK_MATERIAL_LIMIT} 份` },
    { label: '会话', value: `${sessionStats.total} 条` },
    { label: '已出路径', value: `${sessionStats.withPath} 条` },
    { label: '最近验课', value: validation },
    { label: '更新', value: formatTime(d.updatedAt) },
  ]
})
/** 页头身份行：只写标识和身份（主方向 / 仅专属链接）。生效范围说明放悬停，不在页名下铺解释句。 */
const heroSub = computed(() => {
  const slug = detail.value?.slug || ''
  return isMain.value ? `${slug} · 主方向` : `${slug} · 仅专属链接`
})
/** 状态徽章的悬停说明：三种生命周期各自意味着什么。 */
const statusTitle = computed(() => {
  const status = detail.value?.status
  if (status === 'draft') return '草稿：配置中，学习者看不到这个方向'
  if (status === 'archived') return '已下线：入口立即失效，资料与数据保留；回到草稿后可重新启用'
  return '已启用：可以开放入口'
})
const sectionTabs = computed(() => [
  { key: 'materials', label: '资料池', count: detail.value?.materialCount ?? 0 },
  { key: 'validation', label: '验课', count: validationTabCount.value },
  { key: 'scope', label: '范围与入口' },
])

/**
 * 上线检查（仅草稿）：建好之后还要做什么，排成四步。判定全在前端：
 * 范围看是否填了覆盖范围，资料看份数，验课看最近一次是否跑完、全部就绪且边界零命中。
 */
const readinessSteps = computed(() => {
  const d = detail.value
  if (!d) return []
  const run = validationRun.value
  const s = run?.summary
  const validated = run?.status === 'completed' && !!s && s.canaryHits === 0 && s.pathReady === s.personaCount
  let validationLabel = '未验课'
  if (run?.status === 'running') validationLabel = '验课进行中'
  else if (run?.status === 'failed') validationLabel = '验课失败'
  else if (run?.status === 'completed') {
    validationLabel = validated ? '验课通过' : s?.canaryHits ? '验课有边界命中' : '验课未全部就绪'
  }
  const steps = [
    { key: 'scope', label: d.scopeInclude.length ? '范围已声明' : '范围未声明', done: d.scopeInclude.length > 0 },
    { key: 'materials', label: d.materialCount ? `资料 ${d.materialCount} 份` : '还没有资料', done: d.materialCount > 0 },
    { key: 'validation', label: validationLabel, done: validated },
    { key: 'enable', label: '待启用', done: false },
  ]
  const nextKey = steps.find((step) => !step.done)?.key
  return steps.map((step) => ({ ...step, next: step.key === nextKey }))
})
/** 检查行末尾的动作：带人去第一个没完成的步骤。启用不在这里重复给，页头已有「启用」。 */
const readinessAction = computed(() => {
  const next = readinessSteps.value.find((step) => step.next)
  if (!next || next.key === 'enable') return null
  if (next.key === 'scope') return { label: '补全范围', run: () => { activeTab.value = 'scope' } }
  if (next.key === 'materials') return { label: '去加资料', run: () => { activeTab.value = 'materials' } }
  return { label: next.label === '验课进行中' ? '查看进度' : '去验课', run: () => { activeTab.value = 'validation' } }
})
/** 前三步都齐了：页头的「启用」升为主按钮。 */
const readyToEnable = computed(() => readinessSteps.value.every((step) => step.done || step.key === 'enable'))
/** 同步结果旁的「去验课」：这次打开后资料动过、且这轮同步没有失败才给。 */
const showValidateHint = computed(() => materialsChanged.value && !!syncMessage.value && syncFailed.value.length === 0)

/** 页头的总开关状态词。 */
const entrySwitchState = computed(() => {
  const d = detail.value
  return d ? entryStateText(d) : '未开放'
})
const entrySwitchTitle = computed(() => (
  isMain.value
    ? '开着：学习者新发起的会话都归到这个方向。关掉：新会话回到普通对话，已开始的会话不受影响。'
    : '开着：带专属链接的学习者会进入这个方向。关掉：链接立即失效，已开始的会话不受影响。'
))

const formOpen = ref(false)
const editingId = ref('')
const formSaving = ref(false)
const formError = ref('')
const form = reactive({
  title: '',
  slug: '',
  summary: '',
  audience: '',
  scopeIncludeText: '',
  scopeExcludeText: '',
})

const entryLink = computed(() => {
  const slug = detail.value?.slug || ''
  if (!slug) return ''
  const base = `${window.location.origin}/goal-conversation?topic=${encodeURIComponent(slug)}`
  return linkCode.value ? `${base}&code=${encodeURIComponent(linkCode.value)}` : base
})

async function loadStats() {
  try {
    const res = await adminTopicPacksApi.stats()
    const data = res?.data?.data || res?.data || {}
    Object.assign(stats, {
      total: Number(data.total) || 0,
      active: Number(data.active) || 0,
      entryOpen: Number(data.entryOpen) || 0,
      materialTotal: Number(data.materialTotal) || 0,
      defaultTopicSlug: typeof data.defaultTopicSlug === 'string' ? data.defaultTopicSlug : '',
    })
    await resolveMainDirection()
  } catch {
    if (mainState.value === 'loading') mainState.value = 'unknown'
  }
}

/** 定位主方向，并决定进页面时落在哪里。 */
async function resolveMainDirection() {
  const slug = stats.defaultTopicSlug
  if (!slug) {
    mainState.value = 'none'
    mainId.value = ''
    return
  }
  try {
    const res = await adminTopicPacksApi.list({ page: 1, limit: 1, slug })
    const payload = res?.data?.data || res?.data || {}
    const hit = (Array.isArray(payload.items) ? payload.items : []).find((row: PackRow) => row.slug === slug) as PackRow | undefined
    if (!hit) {
      mainState.value = 'missing'
      mainId.value = ''
      return
    }
    mainId.value = hit.id
    mainState.value = 'ready'
    if (!detail.value && !pickedId.value && !stayOnList.value) {
      view.value = 'direction'
      await openDetail(hit.id)
    } else if (detail.value?.id === hit.id) {
      await openDetailRefresh()
    }
  } catch {
    if (mainState.value === 'loading') mainState.value = 'unknown'
  }
}

async function loadCapabilities() {
  try {
    const res = await adminTopicPacksApi.sourceCapabilities()
    const data = res?.data?.data || res?.data || {}
    capabilities.upload = data.upload !== false
    capabilities.localDir = data.localDir === true
    capabilities.localRoots = Array.isArray(data.localDirRoots) ? data.localDirRoots : []
    capabilities.mcp = data.mcp !== false
  } catch {
    capabilities.localDir = false
  }
}

async function reload(targetPage?: number) {
  if (typeof targetPage === 'number') page.value = targetPage
  loading.value = true
  loadError.value = false
  try {
    const res = await adminTopicPacksApi.list({
      page: page.value,
      limit: pageSize.value,
      status: statusFilter.value || undefined,
      keyword: keyword.value.trim() || undefined,
    })
    const payload = res?.data?.data || res?.data || {}
    rows.value = Array.isArray(payload.items) ? payload.items : []
    total.value = Number(payload.pagination?.total) || rows.value.length
  } catch {
    loadError.value = true
    rows.value = []
    total.value = 0
  } finally {
    loading.value = false
  }
}

function clearListFilters() {
  statusFilter.value = ''
  keyword.value = ''
  void reload(1)
}

let searchTimer: number | undefined
function onSearch() {
  if (searchTimer) window.clearTimeout(searchTimer)
  searchTimer = window.setTimeout(() => reload(1), 260)
}

async function openDetail(id: string) {
  syncMessage.value = ''
  syncFailed.value = []
  accessCode.value = ''
  localDirPath.value = ''
  mcpToolId.value = ''
  mcpQuery.value = ''
  sourcePanel.value = ''
  const switching = detail.value?.id !== id
  if (switching) {
    detail.value = null
    materials.value = []
    materialsError.value = false
    sessionStats.total = 0
    sessionStats.withPath = 0
    activeTab.value = 'materials'
    materialsChanged.value = false
    linkCode.value = ''
  }
  closeMenu()
  stopValidationPolling()
  validationRun.value = null
  resetValidationPollState()
  try {
    const res = await adminTopicPacksApi.detail(id)
    const next = res?.data?.data || res?.data || null
    if (!next) {
      toast.error('方向详情加载失败')
      if (detail.value?.id !== id) view.value = 'list'
      return
    }
    detail.value = next
    await Promise.all([loadMaterials(id), loadSessions(id), loadLatestValidation(id)])
  } catch (error) {
    toast.error(errorMessage(error, '方向详情加载失败'))
    if (detail.value?.id !== id) view.value = 'list'
  }
}

function closeDetail() {
  stopValidationPolling()
  detail.value = null
  materials.value = []
  materialsError.value = false
  validationRun.value = null
  resetValidationPollState()
}

function openFromList(id: string) {
  pickedId.value = id
  stayOnList.value = false
  view.value = 'direction'
  return openDetail(id)
}

function backToMain() {
  pickedId.value = ''
  stayOnList.value = false
  if (mainState.value !== 'ready' || !mainId.value) {
    view.value = 'list'
    return
  }
  view.value = 'direction'
  void openDetail(mainId.value)
}

function leaveWorkspace() {
  stopValidationPolling()
  resetValidationPollState()
  closeMenu()
  view.value = 'list'
}

async function loadSessions(id: string = detail.value?.id || '') {
  if (!id) return
  try {
    const res = await adminTopicPacksApi.sessions(id)
    if (detail.value?.id !== id) return
    const data = res?.data?.data || res?.data || {}
    sessionStats.total = Number(data.total) || 0
    sessionStats.withPath = Number(data.withPath) || 0
  } catch {
    if (detail.value?.id !== id) return
    sessionStats.total = 0
    sessionStats.withPath = 0
  }
}

function openCreate() {
  editingId.value = ''
  form.title = ''
  form.slug = ''
  form.summary = ''
  form.audience = ''
  form.scopeIncludeText = ''
  form.scopeExcludeText = ''
  formError.value = ''
  formOpen.value = true
}

function openEdit() {
  if (!detail.value) return
  editingId.value = detail.value.id
  form.title = detail.value.title
  form.slug = detail.value.slug
  form.summary = detail.value.summary || ''
  form.audience = detail.value.audience || ''
  form.scopeIncludeText = detail.value.scopeInclude.join('\n')
  form.scopeExcludeText = detail.value.scopeExclude.join('\n')
  formError.value = ''
  formOpen.value = true
}

function closeForm() {
  formOpen.value = false
  formError.value = ''
}

useEscape(() => formOpen.value, closeForm)
const panelRef = ref<HTMLElement | null>(null)
const maskRef = ref<HTMLElement | null>(null)
useOverlay(computed(() => formOpen.value), panelRef)
useMaskClose(maskRef, closeForm)

const formMissing = computed(() => {
  const missing: string[] = []
  if (!form.title.trim()) missing.push('方向名称')
  if (!editingId.value && !form.slug.trim()) missing.push('入口标识')
  return missing
})

async function saveForm() {
  const title = form.title.trim()
  if (!title) {
    formError.value = '方向名称不能为空'
    return
  }
  if (!editingId.value) {
    const slug = form.slug.trim().toLowerCase()
    if (!/^[a-z0-9](?:[a-z0-9-]{1,62})[a-z0-9]$/.test(slug)) {
      formError.value = '入口标识需为 3–64 位小写字母/数字/连字符'
      return
    }
  }
  const scopeInclude = splitLines(form.scopeIncludeText)
  const scopeExclude = splitLines(form.scopeExcludeText)
  const scopeError = scopeValidationError('覆盖范围', scopeInclude)
    || scopeValidationError('排除项', scopeExclude)
  if (scopeError) {
    formError.value = scopeError
    return
  }
  formSaving.value = true
  formError.value = ''
  const payload = {
    title,
    summary: form.summary.trim() || null,
    audience: form.audience.trim() || null,
    scopeInclude,
    scopeExclude,
  }
  let createdId = ''
  try {
    if (editingId.value) {
      await adminTopicPacksApi.update(editingId.value, payload)
      toast.success('方向已更新')
    } else {
      const res = await adminTopicPacksApi.create({ ...payload, slug: form.slug.trim().toLowerCase() })
      const created = res?.data?.data || res?.data || null
      createdId = typeof created?.id === 'string' ? created.id : ''
      toast.success('方向已创建')
    }
    formOpen.value = false
    if (createdId) { pickedId.value = createdId; stayOnList.value = false }
    await Promise.all([reload(), loadStats()])
    if (editingId.value && detail.value?.id === editingId.value) {
      await openDetail(editingId.value)
    } else if (createdId) await openFromList(createdId)
  } catch (error) {
    formError.value = errorMessage(error, '保存失败')
  } finally {
    formSaving.value = false
  }
}

async function setStatus(status: 'active' | 'archived' | 'draft') {
  if (!detail.value) return
  if (status === 'archived') {
    const ok = await askConfirm({
      title: isMain.value ? '下线主方向' : '下线方向',
      message: isMain.value
        ? '下线后，学习者新发起的会话回到普通对话；已经开始的会话不受影响，会带着这个方向走完。之后可以从草稿重新启用。'
        : '下线后，专属链接立即失效；已经开始的会话不受影响。之后可以从草稿重新启用。',
      confirmText: '下线',
      danger: true,
    })
    if (!ok) return
  }
  statusSaving.value = true
  try {
    await adminTopicPacksApi.update(detail.value.id, { status })
    if (status === 'archived') doneConfirm()
    toast.success(status === 'active' ? '方向已启用' : status === 'draft' ? '方向已回到草稿' : '方向已下线')
    await Promise.all([openDetail(detail.value.id), reload(), loadStats()])
  } catch (error) {
    if (status === 'archived') failConfirm()
    toast.error(errorMessage(error, '状态切换失败'))
  } finally {
    statusSaving.value = false
  }
}

async function setEntry(enabled: boolean) {
  const current = detail.value
  if (!current || current.entryEnabled === enabled) return
  if (!enabled) {
    const ok = await askConfirm({
      title: isMain.value ? '关闭主方向' : '关闭入口',
      message: isMain.value
        ? '关闭后，学习者新发起的会话回到普通对话；已经开始的会话不受影响，会带着这个方向走完。'
        : '关闭后，专属链接立即失效；已经开始的会话不受影响。',
      confirmText: '关闭',
      danger: true,
    })
    if (!ok) return
  }
  statusSaving.value = true
  try {
    await adminTopicPacksApi.update(current.id, { entryEnabled: enabled })
    doneConfirm()
    toast.success(enabled ? '入口已开启' : '入口已关闭')
    await Promise.all([openDetail(current.id), reload(), loadStats()])
  } catch (error) {
    failConfirm()
    toast.error(errorMessage(error, '入口切换失败'))
  } finally {
    statusSaving.value = false
  }
}

async function saveAccessCode() {
  if (!detail.value) return
  const code = accessCode.value.trim()
  if (code && code.length < 4) {
    toast.error('访问口令至少 4 位')
    return
  }
  if (!code && detail.value.hasAccessCode) {
    const ok = await askConfirm({
      title: '清除访问口令',
      message: '清除后，任何拿到该方向入口链接的人都能直接进入，不再需要口令。口令只存哈希，清除后无法恢复。',
      confirmText: '清除口令',
      danger: true,
    })
    if (!ok) return
  }
  statusSaving.value = true
  try {
    await adminTopicPacksApi.setAccessCode(detail.value.id, code)
    toast.success(code ? '口令已设置' : '口令已清除')
    linkCode.value = code
    accessCode.value = ''
    await openDetail(detail.value.id)
  } catch (error) {
    toast.error(errorMessage(error, '口令设置失败'))
  } finally {
    statusSaving.value = false
  }
}

async function clearAccessCode() {
  accessCode.value = ''
  await saveAccessCode()
}

async function copyEntryLink() {
  const link = entryLink.value
  if (!link) return
  const copied = await copyText(link)
  if (!copied) {
    toast.error('复制失败，请手动选择链接')
    return
  }
  if (detail.value?.hasAccessCode) {
    toast.success(linkCode.value
      ? '已复制入口链接（含口令）'
      : '已复制入口链接（不含口令，请手动在链接后追加 &code=口令）')
  } else {
    toast.success('已复制入口链接')
  }
}

async function openDetailRefresh() {
  if (!detail.value) return
  try {
    const res = await adminTopicPacksApi.detail(detail.value.id)
    const next = res?.data?.data || res?.data || null
    if (next) detail.value = next
  } catch {
    // 保留旧详情
  }
}

useEscape(() => formOpen.value, closeForm)
useEscape(() => view.value === 'direction', leaveWorkspace)

async function removePack() {
  if (!detail.value) return
  const ok = await askConfirm({
    title: '删除方向',
    message: `删除「${detail.value.title}」会连同其资料、索引与会话归属一起移除。${detail.value.id === mainId.value ? '这是主方向：删除后学习者发起的会话将回到普通对话。' : ''}`,
    confirmText: '删除',
    danger: true,
  })
  if (!ok) return
  deleting.value = true
  try {
    const id = detail.value.id
    await adminTopicPacksApi.remove(id)
    doneConfirm()
    toast.success('方向已删除')
    stayOnList.value = true
    closeDetail()
    pickedId.value = ''
    view.value = 'list'
    await Promise.all([reload(), loadStats()])
  } catch (error) {
    failConfirm()
    toast.error(errorMessage(error, '删除失败'))
  } finally {
    deleting.value = false
  }
}

function removeFromMenu() {
  closeMenu()
  void removePack()
}

onMounted(() => {
  void loadStats()
  void loadCapabilities()
  void reload(1)
})

// 切走验课分区立即停表（在途回调也由代数失效）；切回来且仍在跑时再续。停表失败态不自动清，
// 必须由用户点「重试刷新」明确恢复。
watch(activeTab, (tab) => {
  if (tab !== 'validation') {
    stopValidationPolling()
    return
  }
  const run = validationRun.value
  if (run?.status === 'running' && run.id && !validationPollStopped.value) {
    resetValidationPollState()
    void pollValidation(run.id)
  }
})

// 离页停轮询并清理全部定时器：验课跑批在服务端继续，页面不再持有定时器。
onBeforeUnmount(() => {
  stopValidationPolling()
  if (searchTimer) {
    window.clearTimeout(searchTimer)
    searchTimer = undefined
  }
})

watch(liveRefreshSeq, () => {
  void Promise.all([loadStats(), reload(), detail.value ? openDetailRefresh() : Promise.resolve()])
})

defineExpose({ refresh: () => Promise.all([loadStats(), reload()]) })
</script>

<style scoped>
.tp-sub {
  font-size: var(--mk-admin-fs-aux, 12px);
  color: var(--mk-muted);
}
/* 列表副行：标识 + 「主方向」标记 */
.tp-row__sub {
  display: flex;
  align-items: center;
  gap: var(--wf-space-1);
  min-width: 0;
}
.tp-row__slug {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
/* 状态格两行：徽章在上，对学习者的效果在下（小字、不抢徽章） */
.tp-row__state {
  display: grid;
  justify-items: start;
  gap: var(--wf-space-1);
}
.tp-row__effect {
  font-size: var(--mk-admin-fs-aux, 12px);
  color: var(--mk-muted);
  white-space: nowrap;
}
.tp-row__effect--on {
  color: var(--mk-green);
}
/* 行尾箭头：这一行能点。触屏没有悬停，箭头常驻而不是悬停才出现 */
.tp-col-go {
  width: 28px;
  color: var(--mk-faint);
  font-size: var(--mk-admin-fs-body, 13px);
  text-align: right;
}
/* 资料表操作列：窄列，表头文字只给读屏 */
.tp-col-act {
  width: 92px;
  text-align: right;
  white-space: nowrap;
}
.tp-sr {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}
.tp-sec__meta {
  font-size: var(--mk-admin-fs-aux, 12px);
  color: var(--mk-muted);
}
.tp-sec__empty {
  margin: 6px 0 0;
  font-size: var(--mk-admin-fs-aux, 12px);
  color: var(--mk-muted);
}
/* 加载失败要看得出来是失败，不是「空」——用危险色，不与普通空态同外观。 */
.tp-sec__empty--error {
  color: var(--mk-danger, #b42318);
}

/* ===== 方向工作台：详情页形态（页头 + 卡片）。页签外壳是固定高度的 fill 布局，
   整块在容器内滚动（同 .mk-card--fill > .mk-table-scroll 的口径）。 ===== */
.tp-workspace {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: var(--wf-space-4);
}
/* 页签上方已有「运营中心」页名：方向名降一档，同一屏不出现两个页名级标题；
   头像盘与动作区对齐到名字这一行（默认垂直居中会被下面的事实行压到中间） */
.tp-workspace :deep(.mk-hero) {
  align-items: flex-start;
}
.tp-workspace :deep(.mk-hero__title) {
  font-size: var(--mk-admin-fs-page);
}
.tp-hero-fact {
  display: inline-flex;
  align-items: baseline;
  gap: var(--wf-space-1);
  white-space: nowrap;
}
.tp-hero-fact dt {
  color: var(--mk-faint);
}
.tp-hero-fact dd {
  margin: 0;
  color: var(--mk-muted);
  font-variant-numeric: tabular-nums;
}
.tp-count {
  margin-left: var(--wf-space-1);
  color: var(--mk-muted);
  font-variant-numeric: tabular-nums;
}
/* 总开关与导航按钮之间一道细分隔；窄屏动作区折行时分隔没有意义 */
.tp-hero__divider {
  width: 1px;
  height: var(--wf-space-5);
  background: var(--mk-line);
}
@media (max-width: 1100px) {
  .tp-hero__divider {
    display: none;
  }
}
/* 顶栏：返回是常驻出口；嵌入形态下右侧补导入 / 新建（独立页这两颗在页头，不重复给） */
.tp-topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wf-space-2);
  flex-wrap: wrap;
}
.tp-topbar__nav,
.tp-topbar__actions {
  display: flex;
  align-items: center;
  gap: var(--wf-space-2);
  flex-wrap: wrap;
}
/* 上线检查：一行徽章 + 一个动作，只在草稿时出现 */
.tp-readiness {
  display: flex;
  align-items: center;
  gap: var(--wf-space-2);
  flex-wrap: wrap;
  padding: var(--wf-space-2) var(--wf-space-4);
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-lg);
  background: var(--mk-surface);
}
.tp-readiness__label {
  font-size: var(--mk-admin-fs-aux, 12px);
  font-weight: 600;
  color: var(--mk-muted);
}
/* 分区页签 + 当前分区。一次只展开一个分区、占满整行 */
.tp-body {
  display: grid;
  gap: var(--wf-space-3);
  min-width: 0;
}
.tp-panel {
  min-width: 0;
}
/* 「范围与入口」分区：范围占宽的一侧，入口窄一些 */
.tp-scope-grid {
  display: grid;
  grid-template-columns: minmax(0, 3fr) minmax(0, 2fr);
  gap: var(--wf-space-4);
  align-items: start;
}
@media (max-width: 1100px) {
  .tp-scope-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
.tp-card__body {
  padding: var(--wf-space-4);
}
.tp-card__body--tight {
  padding: var(--wf-space-3) var(--wf-space-4);
}
.tp-card__body > :first-child {
  margin-top: 0;
}
.tp-card__body > :last-child {
  margin-bottom: 0;
}
.tp-kv {
  display: grid;
  grid-template-columns: 84px minmax(0, 1fr);
  gap: 6px 12px;
  margin: 0;
  font-size: var(--mk-admin-fs-body, 13px);
}
.tp-kv dt {
  color: var(--mk-muted);
}
.tp-kv dd {
  margin: 0;
  min-width: 0;
  overflow-wrap: anywhere;
}
/* 徽章 + 动作并排的一行（状态） */
.tp-kv__row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--wf-space-2);
}
.tp-exclude {
  color: var(--mk-amber);
}
.tp-source {
  display: grid;
  gap: 8px;
}
.tp-source__row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.tp-source__input {
  flex: 1 1 180px;
  min-width: 140px;
}
.tp-source__hint {
  margin: 0;
  font-size: var(--mk-admin-fs-aux, 12px);
  color: var(--mk-muted);
}
.tp-hidden {
  display: none;
}
.tp-sync-msg {
  margin: 0;
  font-size: var(--mk-admin-fs-aux, 12px);
  color: var(--mk-green);
}
.tp-sync-msg--bad {
  color: var(--mk-amber);
}
.tp-sync-failed {
  margin: var(--wf-space-2) 0 0;
  padding-left: 18px;
  font-size: var(--mk-admin-fs-aux, 12px);
  color: var(--mk-red);
  max-height: 120px;
  overflow: auto;
}
/* 资料表行高收到 48px：内容最高是 32px 的摘除按钮，加上下各 8px 内边距 */
.tp-mat-table {
  --mk-list-row-h: 32px;
}
/* 摘除平时不显形：行悬停或键盘聚焦到行内才出现。触屏没有悬停，常驻显示 */
.tp-mat-remove {
  visibility: hidden;
}
.tp-mat:hover .tp-mat-remove,
.tp-mat:focus-within .tp-mat-remove {
  visibility: visible;
}
@media (hover: none) {
  .tp-mat-remove {
    visibility: visible;
  }
}
/* 同步结果后的「去验课」 */
.tp-sync__go {
  margin-left: var(--wf-space-2);
  font-size: var(--mk-admin-fs-aux, 12px);
  font-weight: 600;
}
/* 页头 ⋯ 菜单：与状态按钮之间留一格 */
.tp-more {
  margin-left: var(--wf-space-1);
}
.tp-entry {
  display: grid;
  gap: 10px;
}
.tp-entry__link {
  display: flex;
  align-items: center;
  gap: var(--wf-space-2);
}
/* 入口链接整条展示：窄栏里折行也不丢尾部的标识（只读输入框会把 ?topic=… 截掉）。
   外观对齐 .mk-input，但它是可读文本而不是控件。 */
.tp-entry__url {
  flex: 1 1 auto;
  min-width: 0;
  padding: var(--wf-space-2) 11px;
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-sm);
  background: var(--mk-surface);
  color: var(--mk-ink);
  font-family: var(--mk-mono);
  font-size: var(--mk-admin-fs-aux, 12px);
  line-height: 1.5;
  overflow-wrap: anywhere;
  user-select: all;
}
.tp-entry__link .mk-btn {
  flex: 0 0 auto;
  white-space: nowrap;
}
.tp-entry__code {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.tp-field {
  display: grid;
  gap: 4px;
}
.tp-field__label {
  font-size: var(--mk-admin-fs-aux, 12px);
  color: var(--mk-muted);
}
.tp-field__hint { font-size: var(--mk-admin-fs-aux, 12px); color: var(--mk-amber); }
.tp-form__hint { margin: -4px 0 0; font-size: var(--mk-admin-fs-aux, 12px); color: var(--mk-amber); }
.tp-req { color: var(--mk-red); margin-left: 2px; }
.tp-form__missing { margin-right: auto; font-size: var(--mk-admin-fs-aux, 12px); color: var(--mk-faint); }
.tp-form { display: grid; gap: 12px; max-height: calc(100vh - 200px); overflow-y: auto; }
.tp-form__error { margin: 0; font-size: var(--mk-admin-fs-aux, 12px); color: var(--mk-red); }
.tp-textarea {
  resize: vertical;
  min-height: 56px;
}
.tp-modal {
  width: min(560px, 92vw);
  max-height: calc(100vh - 64px);
}
.tp-danger {
  color: var(--mk-red);
}
.tp-validate-error {
  margin: 0 0 var(--wf-space-3);
  font-size: var(--mk-admin-fs-body, 13px);
  line-height: 1.5;
  overflow-wrap: anywhere;
}
/* 轮询连续失败停表：明确告诉用户在等什么、后台还在跑，并给唯一明确恢复动作 */
.tp-poll-stopped {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--wf-space-2) var(--wf-space-3);
  margin-top: var(--wf-space-2);
  padding: 9px 11px;
  border: 1px solid color-mix(in srgb, var(--mk-red) 28%, transparent);
  border-radius: var(--wf-radius-lg);
  background: color-mix(in srgb, var(--mk-red) 5%, transparent);
}
.tp-poll-stopped p {
  margin: 0;
  font-size: var(--mk-admin-fs-body, 13px);
  line-height: 1.5;
}
/* Token 明细跟在读数行下面，与第一格读数左对齐 */
.tp-validate-tokens {
  margin: var(--wf-space-2) 0 0;
}
/* 验课结果逐画像列表：一行读完，长标题截断不撑破卡片 */
.tp-validate-list {
  display: grid;
  gap: 6px;
  margin: var(--wf-space-3) 0 0;
  padding: 0;
  list-style: none;
  font-size: var(--mk-admin-fs-aux, 12px);
}
.tp-validate-list li {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}
</style>
