<template>
  <div class="learn v2-page" :class="{ 'learn--quiz': !!checkpoint }" :style="vvh ? { '--vvh': `${vvh}px` } : undefined">
    <!-- 沉浸式头部 -->
    <header class="learn__head" :class="{ 'learn__head--with-board': hasSideRail }">
      <!-- 返回改为纯图标钮（2026-11-06 走查）：文字版与右侧两行标题只隔 18px，读成一坨；
           现在 32×32 图标钮 + 右侧一条细竖线，标题有了自己的左边界 -->
      <button type="button" class="learn__back" aria-label="返回路径详情" title="返回路径详情" @click="goBack">
        <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M15 18l-6-6 6-6"/></svg>
      </button>
      <div class="learn__title">
        <strong>{{ taskTitle || '课堂' }}</strong>
        <small>
          <span v-if="pathName" class="learn__pathname">{{ pathName }}<template v-if="stageProgress"> · </template></span>
          <template v-if="stageProgress">第 {{ stageProgress.index }} / {{ stageProgress.total }} 节</template>
        </small>
      </div>
      <div class="learn__head-right">
        <!-- 假设推演态（2026-12-04）：口头许可 vs 板书状态的确定性回执。
             由后端 teachingState.activeHypothetical 驱动（回合后异步判定），
             前端不读任何对话文本、不做关键词判断。 -->
        <span
          v-if="hypotheticalActive"
          class="learn__hypo"
          role="status"
          title="本课基准板书未变更，调整版只用于假设推演"
        >假设推演中 · 板书未变更</span>
        <!-- 结课入口：2026-11-06 走查后成为**唯一**入口（⋯ 菜单里那条同名双行项已撤，
             两者本就是同一个 completeAndSettle）。门槛与撤掉的那条完全对齐
             （有活会话 + 未结算 + 非延伸学习），不再额外要求「已有一轮对话」——
             否则这次合并等于悄悄收窄了可结算的范围。知识点未全掌握时仍可计入进度，
             提示走 title（finishHint）。 -->
        <!-- 结课入口只在本节真正学完（知识点全掌握 / 契约已达标）时出现：
             开课 0/4 就摆「完成」会读成催进度或可随时结课；提前离开用 ⋯ 菜单的
             「结束学习（不计入完成）」，两者语义分开。
             小测挂起时仍保留入口：点下去服务端会以 PENDING_CHECKPOINT 409 拒绝，
             页内门禁卡随即说明「先完成这道小测」——这是 2026-11-01 走查定下的反馈链，
             不能把按钮藏掉让用户猜为什么结不了课。 -->
        <button
          v-if="!initing && canCompleteLesson && !showReadyBanner && !closureVisible && !finalizing"
          type="button"
          class="learn__finishbtn"
          aria-label="完成本节"
          :title="finishHint"
          @click="completeAndSettle()"
        ><span class="learn__finishbtn-full">完成本节</span><span class="learn__finishbtn-short" aria-hidden="true">完成</span></button>
        <!-- 知识点入口：2026-12-12 头部收口——从页头右侧移进阶段条，
             页头只留「标题 + 完成 + ⋯」，顶部从三层大块变「页头 + 一条进度栏」。 -->
        <!-- 顶栏「学习中」裸绿字撤除（2026-11-06 走查）：用户本来就在课堂里，这行绿字
             既不解释状态、又与两侧胶囊/按钮抢宽度。正常态整条让位；只有**异常**（开课失败
             红字 / 锁定课琥珀字）才显形——那是用户必须知道的，藏在 ⋯ 菜单里不合适。 -->
        <span
          v-if="initError || isLocked"
          class="learn__live learn__live--head"
          :class="{ 'learn__live--err': !!initError && !isLocked, 'learn__live--locked': isLocked }"
        >{{ liveState }}</span>
        <!-- ⋯ 菜单瘦身（2026-11-06 走查）：原来 6 项 + 3 个分组标题 + 每项双行解释，
             手机上占掉大半个屏幕，且三处重复——
             ① 「本节课状态 / 学习中」纯占行（用户就在课堂里）；
             ② 「返回路径详情（不结束会话）」与「暂停并离开」都是离开，而左上角本来就有返回钮；
             ③ 「完成并结算任务」与顶栏「完成本节」是同一动作。
             现在只留 3 个单行项 + 已结算时的反馈入口，高度约减半。 -->
        <ImmersiveMenu mask>
          <div class="learn__menu-group">
            <span v-if="!session" class="learn__menu-label">本节尚未开启，请先返回路径详情</span>
            <!-- 未达到完课条件时，完成入口收进 ⋯：不在页头提前催「完成」；
                 点它会走同一套契约门禁，缺什么由页内提示逐条说明。达标后由底部收束条或页头承接，
                 这条自动退场，避免双入口。 -->
            <button
              v-if="session && !completed && !extensionMode && !canCompleteLesson"
              type="button"
              class="learn__menu-item"
              @click="completeAndSettle()"
            >
              <span class="learn__menu-lead">
                <svg class="learn__menu-icon" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="m9 12 2 2 4-4"/></svg>
                <span>完成本节</span>
              </span>
              <span class="learn__menu-meta">先核验再计入</span>
            </button>
            <button type="button" class="learn__menu-item" v-if="session" @click="pauseAndLeave">
              <span class="learn__menu-lead">
                <svg class="learn__menu-icon" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M10 9v6M14 9v6"/></svg>
                <span>暂离本节</span>
              </span>
              <span class="learn__menu-meta">保留进度</span>
            </button>
            <button type="button" class="learn__menu-item" v-if="session && !completed" @click="endSession">
              <span class="learn__menu-lead">
                <svg class="learn__menu-icon" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><rect x="9.5" y="9.5" width="5" height="5" rx="1"/></svg>
                <span>提前结束</span>
              </span>
              <span class="learn__menu-meta">不计完成</span>
            </button>
            <!-- 已结算：不给「说明文字」，给一个真动作（copy:check §6「变控件」） -->
            <button type="button" class="learn__menu-item" v-if="session && completed" @click="goToFeedback">
              <span class="learn__menu-lead">
                <svg class="learn__menu-icon" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h4"/></svg>
                <span>查看学习反馈</span>
              </span>
            </button>
            <!-- 重新开始依赖活会话（2026-11-03 锁课走查）：没开起来时点它只会空转 -->
            <button type="button" class="learn__menu-item learn__menu-item--danger" v-if="session" @click="restart">
              <span class="learn__menu-lead">
                <svg class="learn__menu-icon" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>
                <span>重学本节</span>
              </span>
              <!-- 风险项也要有两端对齐（2026-12-05 课堂走查）：上面三项都是「左动作 + 右浅灰说明」，
                   这一项右边空着，整列到最后一格突然断掉，反而让人以为是个残缺的入口。
                   补一句后果说明，既补齐对齐、又把不可逆这件事讲在点之前。 -->
              <span class="learn__menu-meta">清空本节记录</span>
            </button>
          </div>
          <div class="learn__menu-group learn__menu-group--sep">
            <!-- 联网补充资料开关（2026-11-23 同轮复调配套）：用户级偏好，开课时固化进会话；
                 菜单里改对下一节课生效，不骗「本节立即」。
                 2026-12-05 课堂走查：原来右侧是「已开启 / 已关闭」蓝底胶囊，读起来像只读状态标，
                 不像能点。改成标准 Toggle：轨道 + 滑块 + role="switch"，位置本身就是状态。
                 2026-12-11 走查：状态字并排挤在标题右边，把菜单撑宽到开关溢出弹层；
                 改为标题下第二行「下节生效 · 已开启」，开关独占右侧，状态仍可读字。 -->
            <button
              type="button"
              class="learn__menu-item"
              role="switch"
              :aria-checked="webSupplementAllowed"
              @click="toggleWebSupplement"
            >
              <span class="learn__menu-lead learn__menu-lead--switch">
                <svg class="learn__menu-icon" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg>
                <span class="learn__menu-copy">
                  <span>联网查资料</span>
                  <span class="learn__menu-meta">下节生效 · {{ webSupplementAllowed ? '已开启' : '已关闭' }}</span>
                </span>
              </span>
              <span class="learn__menu-switch" :class="{ 'learn__menu-switch--on': webSupplementAllowed }" aria-hidden="true">
                <i class="learn__menu-switch-knob"></i>
              </span>
            </button>
          </div>
        </ImmersiveMenu>
      </div>
    </header>

    <!-- 初始化中 / 初始化失败 / 正文：三态直接切换，**刻意不套 Vue Transition**。
         原因：Transition 的进入/离开动画靠 requestAnimationFrame 推进，rAF 被节流或不触发时
         （嵌入 webview、长时间后台标签、无合成器的渲染环境）离开动画永不收尾，而 mode="out-in"
         要求旧分支走完才挂新分支 —— 结果是正文永不挂载，页面永久停在「正在准备本节内容…」。
         改用 CSS 关键帧做淡入（见 .learn__stage/.learn__body 的 animation）：CSS 动画即使不执行，
         元素也停在默认的可见状态，不会把关键内容藏起来。 -->
    <div v-if="initing" class="learn__stage learn__stage--loading">
      <div class="stage-card stage-card--loading" role="status" aria-live="polite">
        <!-- 2026-12-14 加载态走查：此前只在卡里放一块板书占位，整屏读成「一张空卡」。
             骨架改为与正文同构：阶段条 + 对话气泡 + 板书栏 + 输入栏，等待期间就能看出
             「课正在搭起来」，而不是一块没有结构的占位。 -->
        <div class="stage-status">
          <span class="spinner"></span>
          <h2>正在准备本节内容…</h2>
          <p v-if="initStuck || initRetrying" class="stage-card__hint">
            {{ initStuck ? '加载时间超出预期' : '正在重试' }}
          </p>
          <!-- 返回常驻（移动端头部返回键被隐藏）；长时间无响应再亮出重试，页面不无出口 -->
          <div class="stage-card__actions">
            <button v-if="initStuck" type="button" class="btn-primary" @click="boot()">重新尝试</button>
            <button type="button" class="btn-ghost" @click="goBack">‹ 返回路径详情</button>
          </div>
        </div>
        <div class="stage-skel" aria-hidden="true">
          <div class="stage-skel__lessonbar">
            <i></i><i></i><i></i><i></i><span></span>
          </div>
          <div class="stage-skel__main">
            <div class="stage-skel__chat">
              <div class="stage-skel__msg stage-skel__msg--ai"><i></i><i></i><i style="width: 56%"></i></div>
              <div class="stage-skel__msg stage-skel__msg--user"><i></i><i style="width: 68%"></i></div>
              <div class="stage-skel__msg stage-skel__msg--ai"><i></i><i></i><i style="width: 46%"></i></div>
            </div>
            <aside class="stage-board">
              <span class="stage-board__eyebrow"></span>
              <span class="stage-board__title"></span>
              <div class="stage-board__canvas">
                <i></i><i></i><i></i>
              </div>
              <div class="stage-board__rows"><i></i><i></i><i></i></div>
            </aside>
          </div>
          <div class="stage-skel__composer"><i></i><b></b></div>
        </div>
      </div>
    </div>

    <!-- 初始化失败 -->
    <div v-else-if="initError" class="learn__stage learn__stage--terminal">
      <div class="stage-card stage-card--terminal">
        <span class="stage-card__warn">!</span>
        <h2>本节暂时开不了课</h2>
        <p>{{ friendlyError }}</p>
        <div class="stage-card__actions">
          <template v-if="isLocked">
            <!-- 锁课分支不给「重新尝试」（2026-11-03 锁课走查实锤）：阶段没解锁时重试不可能成功，
                 点了页面毫无变化，等于给了一个会骗人的按钮。解锁状态变了再从路径页进来即可。 -->
            <button type="button" class="btn-primary" @click="goBack">返回路径详情</button>
            <router-link to="/learning-paths" class="btn-ghost">查看路径列表</router-link>
          </template>
          <template v-else>
            <button type="button" class="btn-primary" @click="boot()">重新尝试</button>
            <button type="button" class="btn-ghost" @click="goBack">返回路径详情</button>
            <router-link to="/learning-paths" class="btn-ghost">查看路径列表</router-link>
          </template>
        </div>
      </div>
    </div>

    <div v-else class="learn__body" :class="{ 'learn__body--with-board': hasSideRail }">
      <!-- 中：导师对话。知识点浮窗相对页头定位，绝对定位不占用对话区高度。 -->
      <section class="tutor" :class="{ 'tutor--phase': !!(lessonPhase || currentBoard) }">
        <div v-if="!online" class="tutor__offline" role="alert">
          <span class="tutor__offline-text">当前网络已断开</span>
        </div>
        <!-- 课堂契约卡（2026-11-19）只留管理端/结算逻辑。
             2026-11-25 学生端撤除：支线额度、已验证券、独立答对数都是内部状态机遥测，
             对来学哲学的人是考核压力，不是课堂内容。 -->

        <!-- 开场景卡片：resumed / 接续 / 重学 / 复习 的结构化开场（取代模板双气泡的空转重复）。
             学员一旦开始互动/进入小测，大卡折叠成 40px 摘要条，把垂直空间还给对话流。 -->
        <!-- 续课（resume）压成一行轻提示（2026-12-05 课堂走查）：
             原来那张六行卡里有三处在复读或剧透——`继续上次` 与 `从上次离开的地方接着学` 同义；
             `本节要解决：…` 照抄顶部大标题；带括号举例的 criteria 既和「本节要点」重复，
             又把答案先说了。真正只有一条信息有用：上次停在哪。 -->
        <div v-if="openingScene && !openingSceneDone && openingScene.kind === 'resume'"
             class="resume-line">
          <span class="resume-line__where">
            <template v-if="resumeWhere">上次停在「{{ resumeWhere }}」</template>
            <template v-else>接着上次继续</template>
          </span>
          <button type="button" class="resume-line__go" :disabled="typing || actionBusy" @click="startFromScene">
            <span v-if="typing" class="spinner spinner--sm"></span>
            {{ scenePrimaryText }}
          </button>
          <button type="button" class="resume-line__restart" :disabled="typing || actionBusy" @click="restart">重新开始</button>
        </div>
        <div v-else-if="openingScene && !openingSceneDone && sceneCollapsed"
             class="oscene oscene--compact" :class="`oscene--${openingScene.kind || 'first'}`">
          <span class="oscene__tag">{{ sceneTag }}</span>
          <span class="oscene__compact-title">{{ openingScene.title || sceneDefaultTitle }}</span>
          <span v-if="sceneUnresolved.length" class="oscene__compact-note">上次待巩固：{{ sceneUnresolved.join('、') }}</span>
          <button type="button" class="oscene__expand" @click="sceneCollapsed = false">展开详情 ▾</button>
        </div>
        <div v-else-if="openingScene && !openingSceneDone"
             class="oscene" :class="`oscene--${openingScene.kind || 'first'}`">
            <div class="oscene__head">
              <div class="oscene__tag">{{ sceneTag }}</div>
              <h3 class="oscene__title">{{ openingScene.title || sceneDefaultTitle }}</h3>
            </div>
            <div v-if="lessonAnchor?.mainQuestion" class="oscene__anchor">
              <p class="oscene__anchor-q"><b>本节要解决：</b>{{ lessonAnchor.mainQuestion }}</p>
              <ul v-if="lessonAnchor.criteria?.length" class="oscene__anchor-list">
                <li v-for="c in lessonAnchor.criteria.slice(0, 3)" :key="c.id">{{ c.text }}</li>
              </ul>
            </div>
            <p v-if="sceneLead" class="oscene__lead">{{ sceneLead }}</p>
            <p v-if="sceneSummary" class="oscene__summary">{{ sceneSummary }}</p>
            <div v-if="sceneUnresolved.length" class="oscene__chips">
              <span class="oscene__chip-label">上次待巩固</span>
              <span v-for="(u, ui) in sceneUnresolved" :key="ui" class="oscene__chip">{{ u }}</span>
            </div>
            <div v-if="sceneMasteryWarn.length" class="oscene__warn">
              <span>前序基础提醒：</span>{{ sceneMasteryWarn }}
            </div>
            <!-- 主行动与弱出口同一行：破坏性的「重新开始」仍降级为文字链接，
                 但不再孤零零掉到卡片左下角（2026-11-20 恢复卡走查）。 -->
            <div class="oscene__actions">
              <button type="button" class="btn-primary" :disabled="typing || actionBusy" @click="startFromScene">
                <span v-if="typing" class="spinner spinner--sm"></span>
                {{ scenePrimaryText }}
              </button>
              <button
                v-if="openingScene.kind === 'resume'"
                type="button"
                class="oscene__restart"
                :disabled="typing || actionBusy"
                @click="restart"
              >重新开始</button>
            </div>
        </div>

        <div ref="scrollEl" class="tutor__scroll" :class="{ 'tutor__scroll--intro': introLayout, 'tutor__scroll--phase': !!(lessonPhase || currentBoard) }" @scroll="updateNearBottom">
          <!-- 2026-11-25 学生端减法：顶部常驻的 3 个知识点胶囊撤除。
               知识点入口保留在页头右侧「知识点 N/M」浮窗里，首屏只留开场白。 -->
          <!-- 课堂阶段条（课堂阶段协议，2026-11-26）：课走到哪一步 + 板书入口。
               板书只随版本变化重发（同一版不重复下发），往下聊几轮就滚出视野——这里给一个常驻入口。 -->
          <div v-if="lessonPhase || currentBoard || sessionMistakes.length || knowledgePoints.length" class="lessonbar">
            <ol v-if="lessonPhase" class="lessonbar__steps" aria-label="课堂进度">
              <li
                v-for="step in phaseSteps"
                :key="step.phase"
                class="lessonbar__step"
                :class="{ 'is-done': step.done, 'is-current': step.current, 'is-skipped': step.skipped, 'is-clickable': step.done || step.current }"
                :aria-current="step.current ? 'step' : undefined"
                :aria-label="step.skipped ? `${step.label}：未进行` : undefined"
                @click="(step.done || step.current) && scrollToPhase(step.phase)"
              >
                <span class="lessonbar__dot" aria-hidden="true"></span>
                <span class="lessonbar__name">{{ step.label }}</span>
                <!-- 当前段标题挂成「学习 2/2」的悬停说明（2026-12-05 课堂走查）：
                     同一句「当前段：说出情绪信号是从哪个词看出来的」原来在左栏标题、
                     阶段条、续课卡各写一遍。全屏只留这一处，且不再常驻占一行——
                     想知道现在在讲哪一段，鼠标停到进度数字上就有。 -->
                <span
                  v-if="step.current && step.detail"
                  class="lessonbar__detail"
                  :title="currentSegmentTitle ? `当前段：${currentSegmentTitle}` : undefined"
                >{{ step.detail }}</span>
              </li>
            </ol>
            <span
              v-if="phaseModeBadge"
              class="lessonbar__badge"
              :title="phaseModeBadge.title"
            >{{ phaseModeBadge.label }}</span>
            <button
              v-if="!completed && !isDialoguePhase && lessonPhase?.gapKcs?.length"
              type="button"
              class="lessonbar__gaps"
              :aria-expanded="gapsOpen"
              :aria-label="`待自测 ${lessonPhase.gapKcs.length} 个：${lessonPhase.gapKcs.join('、')}`"
              :title="lessonPhase.gapKcs.join('、')"
              @click="gapsOpen = !gapsOpen; kpOpen = false"
            >待自测 {{ lessonPhase.gapKcs.length }} 个</button>
            <button
              v-if="sessionMistakes.length"
              type="button"
              class="lessonbar__mistakes"
              :aria-expanded="mistakesOpen"
              @click="mistakesOpen = !mistakesOpen; kpOpen = false"
            >本课错题 ({{ sessionMistakes.length }})</button>
            <button
              v-if="knowledgePoints.length"
              ref="kpBtn"
              type="button"
              class="learn__kpbtn lessonbar__kp"
              :aria-label="`本节要点 ${displayMasteredCount}/${knowledgePoints.length}${gapKcCount ? `，待自测 ${gapKcCount} 个` : ''}，${kpOpen ? '收起' : '打开'}要点面板`"
              :aria-expanded="kpOpen"
              aria-controls="learn-kp-panel"
              :title="gapKcCount ? lessonPhase?.gapKcs?.join('、') : '本节要点进度'"
              @click="toggleKp"
            ><span class="learn__kpbtn-text">要点</span><b>{{ displayMasteredCount }}/{{ knowledgePoints.length }}</b></button>
            <button
              v-if="currentBoard"
              type="button"
              class="lessonbar__board"
              aria-haspopup="dialog"
              aria-label="板书"
              @click="boardOpen = true"
            >
              <svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" d="M4 5.5h16v11H4zM8 20h8M12 16.5V20"/></svg>
              <span class="lessonbar__board-text">板书</span>
            </button>
            <!-- 知识点浮窗：2026-12-12 头部收口后，入口搬进阶段条，浮窗跟着搬进来——
                 阶段条 position:sticky 本身就是定位框，浮窗吊在整条下方、右对齐；
                 宽度按视口收敛，移动端也不会从左侧溢出屏幕。 -->
            <!-- 窄屏遮罩（2026-11-06 走查）：面板浮在聊天气泡上，边缘字压字；点遮罩即收起 -->
            <div v-if="kpOpen" class="kp-mask" aria-hidden="true" @click="toggleKp"></div>
            <aside v-if="knowledgePoints.length" id="learn-kp-panel" ref="kpPanel" class="kp" :class="{ 'kp--open': kpOpen, 'kp--graph': kpView === 'graph' }" :style="kpLeft != null ? { left: `${kpLeft}px` } : undefined">
              <button type="button" class="kp__head" :aria-expanded="kpOpen" @click="toggleKp">
                <span class="kp__head-main">
                  <!-- 标题左侧的空心圆环撤除（2026-11-06 走查）：它和下方每条知识点前的进度圈
                       长得一模一样，标题因此读成「一个列表项」；进度秤已在下面那条进度条里 -->
                  <strong>本节要点</strong>
                </span>
                <span class="kp__head-meta">
                  <!-- 外面按钮已写「本节要点 0/2」；面板里只要纯文字读数，不要胶囊底与 ▾ 三角 -->
                  <span
                    class="kp__chip kp__chip--mastered"
                    :class="{ 'kp__chip--empty': !displayMasteredCount, 'kp__chip--none': !knowledgePoints.length }"
                  >{{ displayMasteredCount }}/{{ knowledgePoints.length }} 已掌握</span>
                </span>
              </button>
              <div class="kp__body">
                <div v-if="lessonAnchor" class="kp__anchor">
                  <span class="kp__anchor-label">本节聚焦</span>
                  <p class="kp__anchor-q">{{ lessonAnchor.mainQuestion }}</p>
                  <ul v-if="lessonAnchor.criteria.length" class="kp__anchor-list">
                    <li v-for="c in lessonAnchor.criteria" :key="c.id">{{ c.text }}</li>
                  </ul>
                </div>
                <div class="kp__bar"><i :style="{ width: weightedProgressPct + '%' }"></i></div>
                <!-- 视图切换：列表（默认）/ 图谱。图谱按需加载——只在切过去时才发请求 -->
                <div class="kp__views" role="tablist" aria-label="知识点视图" @keydown="onKpViewKeydown">
                  <button
                    type="button" role="tab" class="kp__view"
                    :class="{ 'kp__view--on': kpView === 'list' }"
                    :aria-selected="kpView === 'list'"
                    :tabindex="kpView === 'list' ? 0 : -1"
                    @click="kpView = 'list'"
                  >列表</button>
                  <button
                    type="button" role="tab" class="kp__view"
                    :class="{ 'kp__view--on': kpView === 'graph' }"
                    :aria-selected="kpView === 'graph'"
                    :tabindex="kpView === 'graph' ? 0 : -1"
                    @click="switchKpToGraph"
                  >图谱</button>
                </div>
                <!-- 图谱视图（2026-12-14 用户反馈）：上一版把这里降级成「关系列表」，
                     用户明确要的是图。面板在切到图谱时加宽到 540px 再画力导图——
                     380px 里 5 个概念的长标签会压连线，540px 足够铺开；
                     仍保留「查看完整图谱」作为大图出口。 -->
                <template v-if="kpView === 'graph'">
                  <p v-if="graphError" class="kp__hint kp__hint--err">{{ graphError }}</p>
                  <MkLoading v-else-if="graphLoading" inline />
                  <p v-else-if="!graphNodes.length" class="kp__hint">暂无概念图，可先切回「列表」查看。</p>
                  <MkGraph
                    v-else
                    :nodes="graphNodes"
                    :edges="graphEdges"
                    :theme="kpGraphTheme"
                    :highlight-ids="kpHighlightIds"
                    :selected-id="kpSelected?.id ?? null"
                    height="360px"
                    @select="kpSelected = $event"
                  />
                  <p v-if="kpSelected" class="kp__hint kp__hint--sel">
                    {{ kpSelected.label }} ·
                    {{ kpSelected.masteryScore === null || kpSelected.masteryScore === undefined ? '未评估' : Math.round(kpSelected.masteryScore * 100) + '%' }}
                  </p>
                  <p v-if="graphMeta" class="kp__hint">
                    {{ graphMeta.nodeCount }} 个概念 · {{ graphMeta.edgeCount }} 条关系
                    <router-link :to="pathId ? { path: '/knowledge-map', query: { pathId } } : '/knowledge-map'" class="kp__more">查看完整图谱 →</router-link>
                  </p>
                </template>
                <ol v-else class="kp__list">
                  <li v-for="(kp, i) in knowledgePoints" :key="kp.id || i" class="kp__item" :class="kpCls(kp)">
                    <span class="kp__mark">
                      <svg v-if="isMastered(kp)" viewBox="0 0 24 24" width="10" height="10"><path fill="currentColor" d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z"/></svg>
                      <i v-else></i>
                    </span>
                    <div class="kp__name">
                      <strong>{{ kp.name || kp.title }}</strong>
                      <small>
                        {{ kpStatusText(kp) }}
                        <span
                          v-if="!isDialoguePhase && gapKcSet.has(String(kp.name || kp.title || '').trim())"
                          class="kp__need"
                        >待自测</span>
                      </small>
                    </div>
                  </li>
                </ol>
              </div>
            </aside>
          <div v-if="mistakesOpen && sessionMistakes.length" class="mistakes-drawer">
            <div class="mistakes-drawer__head">
              <strong>本课错题回看</strong>
              <button type="button" class="mistakes-drawer__close" @click="mistakesOpen = false">收起</button>
            </div>
            <ul class="mistakes-drawer__list">
              <li v-for="mk in sessionMistakes" :key="mk.checkpointId" class="mistakes-drawer__item">
                <p class="mistakes-drawer__q">{{ mk.question || mk.title }}</p>
                <p class="mistakes-drawer__a">我的作答：{{ mk.userAnswer }}</p>
                <p v-if="mk.explanation" class="mistakes-drawer__e">{{ mk.explanation }}</p>
              </li>
            </ul>
          </div>
          <div v-if="gapsOpen && !completed && !isDialoguePhase && lessonPhase?.gapKcs?.length" class="gaps-drawer">
            <div class="gaps-drawer__head">
              <strong>待自测的要点</strong>
              <button type="button" class="gaps-drawer__close" @click="gapsOpen = false">收起</button>
            </div>
            <ul class="gaps-drawer__list">
              <li v-for="kc in lessonPhase.gapKcs" :key="kc" class="gaps-drawer__chip">{{ kc }}</li>
            </ul>
            <div class="gaps-drawer__actions">
              <button
                v-if="lessonPhase.phase === 'orient' || lessonPhase.phase === 'build'"
                type="button"
                class="gaps-drawer__btn"
                :disabled="typing || finalizing || checkpointPending"
                @click="gapsOpen = false; sendDirect('跳过讲解，直接考我')"
              >跳过讲解，直接考我</button>
              <button
                v-if="(lessonPhase.phase === 'integrate' || lessonPhase.phase === 'transfer' || lessonPhase.phase === 'audit') && !lessonPhase.scaffoldReclaimed"
                type="button"
                class="gaps-drawer__btn"
                :disabled="typing || finalizing || checkpointPending"
                @click="gapsOpen = false; sendDirect('有点乱，你带我一步步理一下')"
              >有点乱，带我理一下</button>
            </div>
          </div>

          </div>
          <!-- 恢复进度提示：2026-12-12 头部收口——不再占页头下第三块卡片，
               改为正文顶部一条细提示，随内容滚走。按钮文案跟会话末尾状态走。 -->
          <div v-if="resumedNotice" class="tutor__resume">
            <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M13 2 4.5 13.5H11L9.5 22 19 9.5h-6.5L13 2z"/></svg>
            <span class="tutor__resume-text" title="已恢复上次学习进度">已恢复进度</span>
            <button type="button" class="tutor__resume-go" :disabled="typing || actionBusy" @click="resumeFromBanner">
              <span v-if="typing" class="spinner spinner--sm"></span>
              {{ resumeBannerLabel }}
            </button>
            <button type="button" class="tutor__resume-restart" @click="restart">重新开始</button>
            <button type="button" class="tutor__resume-close" aria-label="关闭提示" @click="resumedNotice = false">
              <svg viewBox="0 0 24 24" width="10" height="10"><path fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" d="M6 6l12 12M18 6L6 18"/></svg>
            </button>
          </div>
          <!-- 板书灯箱：全页**唯一**的板书放大层（2026-12-05 走查）。
               此前左栏「放大」和板书右下角的「点击放大」各挂一套：
               点「放大」只弹出一张和侧栏差不多窄的竖卡（因为灯箱里又放了一个
               仍带「点击放大」的 TeachingFigure），再点它才在弹窗上叠出第二层
               宽表——两层遮罩套娃、顶层没有明确关闭键。
               现在：灯箱只负责开一层，里面的 TeachingFigure 用 noZoom 关掉它自己的
               放大入口与「点击放大」角标；zoomWidth 让对照表按灯箱可用宽排成完整横表
               （而不是沿用卡内的窄版竖排）。关闭有三条路：右上角按钮 / 遮罩 / Esc。 -->
          <Teleport to="body">
            <div v-if="boardOpen && currentBoard" class="boardmodal" role="dialog" aria-modal="true" aria-labelledby="boardmodal-title" @click.self="boardOpen = false">
              <div class="boardmodal__panel">
                <header class="boardmodal__head">
                  <h2 id="boardmodal-title" class="boardmodal__title">本课板书</h2>
                  <button type="button" class="boardmodal__close" aria-label="关闭板书" @click="boardOpen = false">
                    <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" d="M6 6l12 12M18 6L6 18"/></svg>
                  </button>
                </header>
                <div class="boardmodal__body">
                  <TeachingFigure :figure="currentBoard" :focus-segment="boardFocusSegment" :zoom-width="boardZoomWidth" no-zoom />
                </div>
              </div>
            </div>
          </Teleport>
          <!-- 2026-11-25 学生端减法：顶部常驻的 3 个知识点胶囊撤除。
               知识点入口保留在页头右侧「知识点 N/M」浮窗里，首屏只留开场白。 -->
          <!-- 消息空态（批20）：开场卡收起或会话被清空时不再是纯白滚动区 -->
          <div v-if="!msgs.length" class="tutor__empty">
            <strong>准备开始</strong>
          </div>
          <template v-for="(m, mi) in msgs" :key="m.id">
            <div v-if="m.role === 'user'" :data-msg-id="m.id" class="msg msg--user" :class="{ 'msg--editing': editingMsgId === m.id, 'msg--pulse': highlightedMsgId === m.id }">
              <!-- 编辑态：textarea 替换气泡 -->
              <div v-if="editingMsgId === m.id" class="msg__edit">
                <textarea
                  v-model="editingText"
                  class="msg__edit-input"
                  rows="2"
                  maxlength="800"
                  @keydown.enter.exact.prevent="saveEdit(m)"
                  @keydown.esc="cancelEdit"
                ></textarea>
                <div class="msg__edit-actions">
                  <span class="msg__edit-hint">原消息保留，作为新一轮发送</span>
                  <span class="msg__edit-save" role="button" tabindex="0" @click="saveEdit(m)" @keydown.enter="saveEdit(m)" @keydown.space.prevent="saveEdit(m)">修正后重发</span>
                  <span class="msg__edit-cancel" role="button" tabindex="0" @click="cancelEdit" @keydown.enter="cancelEdit" @keydown.space.prevent="cancelEdit">取消</span>
                </div>
              </div>
              <template v-else>
                <!-- 用户随消息发的图片（视觉通道）：缩略图行贴右（与气泡同侧），点击放大
                     （复用教学配图的 visualmodal 放大层）；加载失败显示占位，不静默烂掉 -->
                <div v-if="m.images && m.images.length" class="msg__visuals msg__visuals--user">
                  <template v-for="(img, ii) in m.images" :key="ii">
                    <button
                      v-if="!isImgBroken(m.id, ii)"
                      type="button"
                      class="msg__pic"
                      :aria-label="`放大查看图片${ii + 1}`"
                      @click="openVisualZoom(img)"
                    >
                      <img :src="img.url" alt="我发送的图片" loading="lazy" referrerpolicy="no-referrer" @error="markImgBroken(m.id, ii)" />
                    </button>
                    <span v-else class="msg__pic-broken" role="img" aria-label="图片加载失败">图片加载失败</span>
                  </template>
                </div>
                <!-- 只发图不打字：text 允许为空，此时不再渲染空蓝泡 -->
                <div v-if="m.text" class="msg__bubble">{{ m.text }}</div>
              </template>
              <!-- 单条时间戳撤除（2026-11-06 走查），meta 行只在有编辑入口时存在 -->
              <div v-if="canEditMessage(m)" class="msg__meta">
                <!-- 编辑入口归 meta 行（与 AI 操作条同一语言）：不再悬浮在气泡外遮字 -->
                <button
                  type="button"
                  class="msg__edit-btn"
                  title="修正后重发"
                  aria-label="修正后重发这条消息"
                  @click="startEdit(m)"
                ><svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path fill="currentColor" d="M3 17.25V21h3.75L17.8 9.94l-3.75-3.75L3 17.25zM20.71 7.04a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"/></svg></button>
              </div>
            </div>
            <div v-else :data-msg-id="m.id" class="msg msg--ai" :class="{ 'msg--pulse': highlightedMsgId === m.id }">
              <!-- AI 头像撤除（2026-11-06 走查）：30px 圆 + 10px gap 把气泡整体右推 40px，
                   而下方的卡点标签 / 本回合提示 / 小测卡都贴最左——左侧出现三条不同的边界线。
                   去掉头像后气泡与它们共用同一条左缘（与目标规划页同口径）。 -->
              <div class="msg__content msg__content--actions"
                @mouseenter="onBubbleEnter(m.id || '')"
                @mouseleave="onBubbleLeave"
              >
                <div class="msg__bubble msg__bubble--html msg__bubble--relative" v-html="htmlFor(m)" @click="onCodeCopy"></div>
                <!-- 本课材料卡（2026-11-27）：短靶子（≤320 字）直接亮出；长材料在开场默认折叠，避免信息墙压垮首屏，进入正文后完整常驻左栏。
                     2026-12-05 走查：宽屏左栏已经常驻「本课材料」，气泡里再贴一遍同一段（而且还被
                     deferMaterialForBoard 截成「…（其余内容课上继续展开）」）就成了同屏两份、且两份
                     还不一致。左栏在显示材料时这里整块不出，材料只以一个地方为准。 -->
                <template v-if="mi === 0 && openingMaterial && !railShowsMaterial">
                  <div v-if="isShortOpeningMaterial || openingMaterialExpanded" class="msg__material">
                    <div class="msg__material-head">
                      <span>{{ openingMaterial.title || '本课材料' }}</span>
                      <button
                        v-if="!isShortOpeningMaterial"
                        type="button"
                        class="msg__material-collapse"
                        @click="openingMaterialExpanded = false"
                      >收起</button>
                    </div>
                    <div
                      class="msg__material-scroll"
                      :tabindex="isLongOpeningMaterial ? 0 : undefined"
                      :role="isLongOpeningMaterial ? 'region' : undefined"
                      :aria-label="isLongOpeningMaterial ? `${openingMaterial.title || '本课材料'}正文，可滚动阅读` : undefined"
                    >
                      <pre class="msg__material-body">{{ openingMaterial.text }}</pre>
                    </div>
                  </div>
                  <button
                    v-else
                    type="button"
                    class="msg__material-toggle"
                    @click="openingMaterialExpanded = true"
                  >展开查看本节完整材料</button>
                </template>
                <!-- 教学配图（owner 口径：图片是一种特殊的文字）——由老师给的一段文字生成，内联在回复里；
                     文本仍自洽：不看图也能继续。 -->
                <div v-if="m.images && m.images.length" class="msg__visuals">
                  <figure v-for="(img, ii) in m.images" :key="ii" class="msg__visual">
                    <button type="button" class="msg__visual-btn" :aria-label="`放大查看${img.caption || '教学配图'}`" @click="openVisualZoom(img)">
                      <img :src="img.url" :alt="img.caption || '教学配图'" loading="lazy" referrerpolicy="no-referrer" />
                    </button>
                    <figcaption v-if="img.caption">{{ img.caption }}</figcaption>
                  </figure>
                </div>
                <!-- 课堂结构图（2026-09-27 双通道重构）——老师给的 mermaid 源码，前端确定性渲染；
                     图内中文标签就是教学信息，文本仍自洽（不看图也能继续）。 -->
                <TeachingDiagram
                  v-for="(d, di) in m.diagrams"
                  :key="'d' + di"
                  :code="d.code"
                  :caption="d.caption"
                />
                <!-- 位置线图（Scope B）：非板书图直接内联；板书图在宽屏下固定走左栏，
                     手机/窄屏内联位置收成轻量入口卡（点击开全屏弹层完整查看，避免 316px 气泡裁切 583px 白板）。 -->
                <TeachingFigure
                  v-for="(f, fi) in inlineFigures(m, mi).filter((item) => !item.board)"
                  :key="'f' + fi"
                  :figure="f"
                  :focus-segment="null"
                />
                <button
                  v-if="inlineFigures(m, mi).some((item) => item.board)"
                  type="button"
                  class="board-inline board-inline-card"
                  @click="boardOpen = true"
                >
                  <span class="board-inline-card__badge">本课板书</span>
                  <span class="board-inline-card__title">{{ currentSegmentTitle || inlineFigures(m, mi).find((item) => item.board)?.caption || '查看结构板书' }}</span>
                  <span class="board-inline-card__cta">打开完整板书 ›</span>
                </button>
                <!-- 教师补充材料卡片（批次 E）：主线之外的公开网络资料，点开看原文窗口 -->
                <button
                  v-if="m.supplement?.materialId"
                  type="button"
                  class="msg__supplement"
                  @click="openSupplement(m.supplement)"
                >
                  <span class="msg__supplement-tag">补充资料</span>
                  <span class="msg__supplement-title">{{ m.supplement.title }}</span>
                  <span class="msg__supplement-topic">关于「{{ m.supplement.topic }}」</span>
                  <!-- 发布时间（切口④）：Provider 给了才显示，抓取时间不冒充发布时间 -->
                  <span v-if="m.supplement.publishedAt" class="msg__supplement-topic">发布于 {{ supplementPublishedLabel(m.supplement.publishedAt) }}</span>
                </button>
                <!-- streaming 复用为「不可重答」口径：MessageActions 以 streaming 隐藏「再回答一次」，
                     非最后一条 AI 消息一律不可重答（追加语义下只在最新一轮回复上开放） -->
                <MessageActions
                  :show="hoveredMsgId === m.id"
                  :streaming="((typing || checkpointStreaming) && streamingBubbleIndex === mi) || mi !== lastAiIndex"
                  :copy-handler="() => copyMessage(m.text)"
                  @regenerate="regenerateMessage(m)"
                  @feedback="(up) => sendMessageFeedback(m, up)"
                />
                <span v-if="confusionDeltas[mi]?.length" class="msg__chip msg__chip--confuse">
                  <svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true"><path fill="currentColor" d="M13 2 4 14h6l-1 8 9-12h-6l1-8z"/></svg>
                  发现卡点：「{{ confusionDeltas[mi]?.join('、') }}」
                </span>
                <!-- 单条时间戳撤除（2026-11-06 走查）：「问流导师 · 17:54」每句底下一行、
                     白吃 ~28px，把相邻气泡越推越远。meta 行只留真正可操作的东西（失败重试）。 -->
                <div v-if="m.failed" class="msg__meta">
                  <button
                    type="button"
                    class="msg__retry"
                    :disabled="typing || finalizing"
                    @click="retryLast"
                  >重试</button>
                </div>
              </div>
            </div>
          </template>

          <div v-if="typing && streamingBubbleIndex === -1" class="msg msg--ai">
            <div class="msg__bubble msg__bubble--typing"><i></i><i></i><i></i></div>
          </div>

          <!-- 本回合未完成提示（2026-11-01 课堂走查）：正文上屏后用户反复翻页找板书，
               而板书等图只随 final 一次下发、流式中途无法区分「会有板书」与「没有板书」，
               因此不承诺板书，只说必然为真的「仍在生成」。讲解文本已开始上屏（流式气泡已建）
               但 final 未到时显示，final 到达（typing 复位）、失败与停止即消失。
               同轮补充材料复调（2026-11-23）：编排层 progress 事件到达时，状态行换成
               「正在查阅外部资料：xxx」——turnstate 单行复用，不并排堆两条。 -->
          <div v-if="typing && streamingBubbleIndex >= 0" class="msg__turnstate" role="status">
            <span class="msg__chip msg__chip--turnstate"><i aria-hidden="true"></i>{{ supplementSearching === '你发来的链接' ? '正在读取你发来的链接…' : (supplementSearching ? `正在查阅外部资料：${supplementSearching}…` : '本回合仍在生成…') }}</span>
          </div>

          <!-- 小测讲解进行中（2026-11-02）：讲解归对话区，所以这条状态行也放对话区底部——
               原先它挂在小测卡的操作行里，读起来像"讲解会留在这个面板"（用户走查原话）。 -->
          <div v-if="checkpointStreaming && !typing" class="msg__turnstate" role="status">
            <span class="msg__chip msg__chip--turnstate"><i aria-hidden="true"></i>导师正在讲解…</span>
          </div>

          <!-- 开场行动线（2026-11-26）：问题与快选紧贴开场气泡，不再沉到输入框上方。
               predict 模式下快选就是问题的候选立场，点一下直接进入讨论；发第一条消息后自动收起。 -->
          <div v-if="(quickReplies.length || openingQuestion) && !typing && !checkpoint" class="opening-line">
            <p v-if="openingQuestion" class="opening-line__question">{{ openingQuestion }}</p>
            <div v-if="quickReplies.length" class="opening-line__row">
              <button
                v-for="q in quickReplies"
                :key="q"
                type="button"
                class="reply"
                :title="q"
                @click="sendDirect(q)"
              >
                <span class="reply__text">{{ replyLabel(q) }}</span>
              </button>
            </div>
          </div>
        </div>

        <!-- 回到底部浮标：用户上翻看旧内容期间显示，点击回到最新消息 -->
        <button
          v-if="!nearBottom && msgs.length > 3 && !checkpoint"
          type="button"
          class="tutor__jump-bottom"
          aria-label="回到底部"
          @click="jumpToBottom"
        >↓ 回到底部</button>

        <!-- 小测答完后的下一步（2026-10-31 用户走查）：小测收起、讲解入流后页面没有任何
             续接提示，用户不知道该继续听讲、再练一道还是完课。给两个最常用的续接动作；
             知识点全掌握时叠加完课提示（完成本节按钮在头部）。 -->
        <div v-if="!typing && !checkpoint && !completed && postQuizReplies.length" class="replies">
          <div class="replies__row">
            <button
              v-for="q in postQuizReplies"
              :key="q"
              type="button"
              class="reply"
              @click="sendDirect(q)"
            >
              <span class="reply__text">{{ q }}</span>
            </button>
          </div>
        </div>

        <!-- 知识点确认（动态行动台）：AI 讲完一个点、给出 confirmCheck 时出现 -->
        <div v-if="shouldAskSelfAssess && confirmCheck" class="kp-actions kp-actions--dynamic">
          <div class="kp-actions__head">
            <span class="kp-actions__kicker">{{ confirmCheck.prompt || '这个点感觉怎么样？' }}</span>
          </div>
          <div class="kp-actions__row kp-actions__row--stack">
            <button
              v-for="(a, ai) in confirmCheck.actions"
              :key="ai"
              type="button"
              class="kp-act"
              :class="`kp-act--${ai === 0 ? 'ok' : 'retry'}`"
              @click="sendDirect(a.message)"
            >
              <span class="kp-act__mark" aria-hidden="true">{{ ai === 0 ? '✓' : '↻' }}</span>
              <span class="kp-act__text">{{ a.label }}</span>
              <span class="kp-act__go" aria-hidden="true">→</span>
            </button>
          </div>
        </div>

        <!-- 收束确认卡（2026-12-10）：模型给出完成信号后不再自动结算，先让学员判断
             「这节覆盖的东西符不符合我的需要」——接受才结算，拒绝就继续练。 -->
        <Transition name="cp">
          <div v-if="closureVisible && closureProposal" class="closure" role="region" aria-label="本节收束确认">
            <div class="closure__head">
              <span class="closure__badge">收束确认</span>
              <strong>{{ closureProposal.title }}</strong>
            </div>
            <ul class="closure__facts">
              <li v-for="(line, i) in closureFacts" :key="i">{{ line }}</li>
            </ul>
            <div class="closure__actions">
              <button type="button" class="btn-primary" :disabled="finalizing" @click="acceptClosure">
                {{ closureProposal.acceptLabel }}
              </button>
              <button type="button" class="btn-ghost" :disabled="finalizing" @click="declineClosure">
                {{ closureProposal.declineLabel }}
              </button>
            </div>
          </div>
        </Transition>

        <!-- 检查点 -->
        <Transition name="cp">
          <div v-if="checkpoint && !completed" ref="checkpointEl" class="checkpoint" :class="{ 'checkpoint--attention': checkpointAttention }">
          <div class="checkpoint__head">
            <!-- 头部一行：左「小测」签 + 右「跳过」（2026-11-06 走查：原来跳过在底部
                 与提交并排另占一行，一张小测卡被上下两条动作行夹住，高度近 40%） -->
            <div class="checkpoint__head-top">
              <span class="checkpoint__badge">你的判断</span>
              <span
                v-if="checkpoint.allowSkip !== false && !checkpointPending && !checkpointSubmitting"
                class="checkpoint__skip"
                role="button"
                tabindex="0"
                @click="skipCheckpoint"
                @keydown.enter="skipCheckpoint"
                @keydown.space.prevent="skipCheckpoint"
              >跳过</span>
            </div>
            <strong v-html="formatMessage(checkpointHeading)"></strong>
            <!-- 服务端下发的 title 是「题干截 20 字 + 省略号」（teaching-turn-engine.ts），
                 与紧随其后的完整题干重复；只在 title 不是题干前缀时才单独渲染（见 checkpointTitlePair）。
                 否则用户第一眼看到的是「日志里秒数写成一位数时（如 14:23:…」这样断了半截的一句话。
                 题干/选项与导师气泡同走 plainMessageHtml，避免 **不能** 这类行内标记原样漏出。 -->
            <p v-if="checkpointDetail" v-html="formatMessage(checkpointDetail)"></p>
            <!-- 空题干兜底（2026-12-04 外部深测 P0-2）：服务端已在下发前后两道拦截，
                 这里只兜底存量/异常形状——不再渲染一张只有输入框、无法作答的卡。 -->
            <p v-if="checkpointUnavailable" class="checkpoint__voided" role="status">
              题面没有取到，已作废，可跳过。
            </p>
          </div>
          <template v-if="checkpointUnavailable"></template>
          <template v-else-if="checkpoint.options?.length">
            <label
              v-for="(opt, oi) in checkpoint.options"
              :key="opt.id"
              class="checkpoint__option"
              :class="{
                'checkpoint__option--on': selectedOptions.includes(opt.id),
                'checkpoint__option--ok': cpOptionMark(opt.id) === 'ok',
                'checkpoint__option--wrong': cpOptionMark(opt.id) === 'wrong',
                'checkpoint__option--lock': checkpointPending || checkpointSubmitting,
              }"
            >
              <input
                :type="checkpoint.type === 'multi_choice' ? 'checkbox' : 'radio'"
                :value="opt.id"
                :checked="selectedOptions.includes(opt.id)"
                :disabled="checkpointPending || checkpointSubmitting"
                @change="toggleOption(opt.id)"
              />
              <span class="checkpoint__key" aria-hidden="true">{{ optionLetter(oi) }}</span>
              <span class="checkpoint__text" v-html="formatMessage(opt.text)"></span>
            </label>
          </template>
          <textarea v-else v-model="answerText" class="checkpoint__input" rows="3" :disabled="checkpointPending || checkpointSubmitting" placeholder="说说你的判断和依据…"></textarea>
          <div
            v-if="checkpointFeedback"
            class="checkpoint__feedback"
            :class="{ 'checkpoint__feedback--ok': checkpointPassed }"
            v-html="checkpointFeedbackHtml"
          ></div>
          <!-- 判分中：只报状态，不写解释文案 -->
          <p v-if="checkpointPending" class="checkpoint__pending" role="status">
            <span class="spinner spinner--sm" aria-hidden="true"></span>
            正在判分…
          </p>
          <div class="checkpoint__actions">
            <span
              v-if="!checkpointSubmitting && !checkpointUnavailable"
              class="btn-primary"
              :class="{ 'btn-primary--off': checkpointPending }"
              role="button"
              :tabindex="checkpointPending ? -1 : 0"
              @click="submitCheckpointFromUi"
              @keydown.enter="submitCheckpointFromUi"
              @keydown.space.prevent="submitCheckpointFromUi"
            >{{ checkpointPending ? '看一下…' : '确认判断' }}</span>
            <span
              v-if="checkpointSubmitting && !checkpointStreaming"
              class="btn-ghost"
              role="button"
              tabindex="0"
              @click="dismissCheckpoint"
              @keydown.enter="dismissCheckpoint"
              @keydown.space.prevent="dismissCheckpoint"
            >{{ checkpointPassed ? '继续 ›' : '明白了，继续' }}</span>
            <button
              v-if="!peerOpen"
              type="button"
              class="checkpoint__peer"
              @click="openPeerByUser"
            >问伴学</button>
          </div>
          <!-- 越过小测的后果说明（2026-11-06）：出题闸门在后端是硬拦
               （teaching-checkpoint.ts「已有 pendingCheckpoint 就不再出题」），
               用户不答直接继续聊 → 本节后面一道新小测都不会再出，而界面原先零提示。
               触发取「有待答小测时用户又发了一条消息」这一确定信号，不引入计时器。 -->
          </div>
        </Transition>

        <!-- 结算门禁：toast 几秒就消失，而「先回答/先作答才能结束课堂」是阻塞信息且用户
             需要照着做——改成常驻页内提示，条件解除（发出回复 / 检查点收起）时自动消失 -->
        <Transition name="gate-pop">
          <div v-if="settleBlock" class="gate" role="alert">
            <span class="gate__icon" aria-hidden="true">!</span>
            <div class="gate__body">
              <strong>{{ settleBlock.title }}</strong>
              <p>{{ settleBlock.message }}</p>
              <p v-if="settleBlock.guide" class="gate__guide">{{ settleBlock.guide }}</p>
              <!-- 点名还差哪几个（2026-12-12）：清单只说「1 个重点/1 个知识点」，
                   学员不知道要补哪一处；阶段状态里已持久化缺口名单，这里直接列出来。 -->
              <p
                v-if="settleBlock.code === 'LESSON_CONTRACT_NOT_MET' && lessonPhase?.gapKcs?.length"
                class="gate__gaps"
              >待自测：{{ lessonPhase.gapKcs.join('、') }}</p>
            </div>
            <div class="gate__actions">
              <button type="button" class="gate__go" @click="jumpToSettleGate">{{ settleBlock.actionLabel }}</button>
              <!-- 活力兜底（2026-11-03 真人走查）：这位老师每轮都以提问收尾，「末问未答」不是学员
                   的动作能满足的状态——连答 4 轮才等到一次不问的回应，期间结算一直被拒。
                   给一颗明确的确认按钮：点了照样结算，那一问会被写进总结的「待验证」清单。
                   只在末问这一类门禁上出现（未答小测/末次检查答错仍硬拦，那些学员自己能解决）。 -->
              <button
                v-if="settleBlock.code === 'FINALIZATION_OPEN_QUESTION'"
                type="button"
                class="gate__still"
                @click="settleAnyway"
              >仍然完成结算</button>
              <!-- 持久出口（2026-11-21）：所有收束门禁都给同一颗「结束学习（不计入完成）」。
                   服务端 end_only 以 allowOpenQuestion 豁免全部收束判据，任何门禁下都可用——
                   不再让「结束学习」只存在于某一类 409 的说明文字里。 -->
              <button
                type="button"
                class="gate__end"
                :disabled="finalizing || actionBusy"
                @click="endSession"
              >{{ END_WITHOUT_FINISH_LABEL }}</button>
              <button type="button" class="gate__close" aria-label="关闭提示" @click="dismissSettleGate">✕</button>
            </div>
          </div>
        </Transition>

        <!-- 结束提示：完成条件已满足时，不让「可以收课了」只藏在页头一颗小按钮里。
             门禁/结算浮层出现时让位，避免同一屏三条指令抢焦点。 -->
        <Transition name="gate-pop">
          <div v-if="showReadyBanner" class="ready" role="region" aria-label="本节完成提示">
            <div class="ready__body">
              <strong>{{ allKpMastered ? '本节知识点已全部掌握' : '本节目标已达成' }}</strong>
            </div>
            <button type="button" class="btn-primary ready__go" @click="completeAndSettle()">完成本节</button>
          </div>
        </Transition>

        <!-- 知识点已学完但契约未过：说明还差课末终检，而不是摆一颗点了必被 409 拒绝的「完成本节」 -->
        <Transition name="gate-pop">
          <div v-if="showFinishBlocked" class="ready ready--blocked" role="region" aria-label="本节完成提示">
            <div class="ready__body">
              <strong>{{ finishBlockedTitle }}</strong>
              <span>{{ finishBlockedText }}</span>
            </div>
            <button type="button" class="btn-ghost ready__go" @click="goAnswerFinishGate">继续练习</button>
          </div>
        </Transition>

        <!-- 结算进度浮层：finalize 含自动关课 + wrapup LLM（实测数十秒），旧实现全程静默，
             用户只能猜点击有没有生效（#115 复测）。阶段文案来自服务端轮询，不是假进度条。 -->
        <Transition name="finish-pop">
          <div v-if="finalizing" class="settle" role="dialog" aria-modal="true" aria-labelledby="settle-title" aria-busy="true">
            <div class="settle__card">
              <span class="settle__ring"><i class="settle__spin"></i></span>
              <h2 id="settle-title">正在完成课堂结算</h2>
              <!-- 副标题「正在关闭课堂并生成本次学习总结。」2026-11-06 撤除：它与步骤列表第 1 项
                   （同名的「关闭课堂并生成本次总结」）只差两个字，标题下方再抄一遍；
                   结算阶段 1→2 的推进本来就由步骤行的 done/active 状态表达。 -->
              <ol class="settle__steps">
                <li
                  v-for="s in settleSteps"
                  :key="s.key"
                  class="settle__step"
                  :class="`settle__step--${s.state}`"
                >
                  <span class="settle__mark" aria-hidden="true">
                    <svg v-if="s.state === 'done'" viewBox="0 0 24 24" width="12" height="12"><path fill="currentColor" d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z"/></svg>
                    <i v-else-if="s.state === 'active'" class="settle__spin settle__spin--sm"></i>
                    <i v-else class="settle__dot"></i>
                  </span>
                  <span class="settle__label">{{ s.label }}</span>
                  <span v-if="s.state === 'active'" class="settle__state">进行中</span>
                </li>
              </ol>
              <p class="settle__meta" role="status">已等待 {{ settleElapsedText }}<template v-if="settleSlowHint"> · {{ settleSlowHint }}</template></p>
            </div>
          </div>
        </Transition>

        <!-- 输入区 -->
        <!-- 小测在场时只保留小测卡自己的作答框（2026-12-13 用户走查：底部再挂一条
             「本节的题还在等你 / 直接提问」仍是第二个输入入口，且是解释文案）。
             判定中/提交中也一并收起，避免判分时同屏出现两个输入框。 -->
        <div v-if="!checkpointTakesComposer" class="composer">
          <!-- 待发图片预览（发送前 chips）：小图 + 删除按钮；send() 即把图片移交 doSend 并清空，
               气泡侧用同一份数据乐观渲染。上限 4 张（视觉通道契约）。 -->
          <div v-if="pendingImages.length" class="composer__pending" role="list" aria-label="待发送图片">
            <span v-for="p in pendingImages" :key="p.id" class="composer__pending-item" role="listitem">
              <img :src="p.url" alt="待发送图片" />
              <button
                type="button"
                class="composer__pending-del"
                title="移除这张图片"
                aria-label="移除这张图片"
                @click="removePendingImage(p.id)"
              >✕</button>
            </span>
            <span class="composer__pending-note">{{ pendingImages.length }} / 4</span>
          </div>
          <!-- #224：本页编辑器与编辑态 textarea 共用 800 上限，后端在
               backend/src/routes/ai-teaching.routes.ts 以 TEACHING_MESSAGE_MAX_CHARS=800
               同口径强制（超限 400）；改一处必须同步改另一处。 -->
          <div class="composer__box">
            <!-- 图片入口（用户发图给 AI 导师，模型支持视觉）：点击选文件，Ctrl+V 粘贴走 onComposerPaste -->
            <button
              type="button"
              class="composer__img-btn"
              title="添加图片（最多 4 张，也可直接 Ctrl+V 粘贴）"
              aria-label="添加图片"
              :disabled="completed || finalizing"
              @click="pickImages"
            ><svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M21 19V5c0-1.1-.9-2-2-2H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2zM8.5 13.5l2.5 3.01L14.5 12l4.5 6H5l3.5-4.5z"/></svg></button>
            <!-- 隐藏文件入口：选完清 value，同一张图可再次选择 -->
            <input
              ref="imageInputEl"
              type="file"
              accept="image/png,image/jpeg,image/webp"
              multiple
              hidden
              @change="onPickImageFiles"
            />
            <!-- 占位文案收短（2026-11-28 移动端走查）：textarea 单行高 ~38px，19 字占位在
                 320/390 的可用宽里会折到第二行并被裁掉半行，读成残句。三个态都压到 11 字内，
                 320px 可用宽 ~200px 下一行放得下。注释必须在标签外——属性区里写 HTML 注释
                 会让 vue compiler 报 Illegal '/' in tags（52da9cba 引入，cc2b80cb 后修正）。 -->
            <textarea
              ref="composerEl"
              v-model="input"
              class="composer__textarea"
              rows="1"
              maxlength="800"
              :disabled="completed || finalizing"
              :placeholder="checkpoint && !completed ? '想聊别的，直接说…' : exitTicket?.status === 'pending' ? '在这里独立作答课末题…' : '写下你的判断或卡点…'"
              @keydown.enter.exact.prevent="send"
              @paste="onComposerPaste"
            ></textarea>
            <!-- 字数只在接近上限时出现（2026-11-06 走查）：没打字时右侧常年顶着「0 / 800」
                 是纯噪音；600 字起渐进显示，够用户在撞 800 之前看到余量 -->
            <span v-if="input.length > 600" class="composer__count">{{ input.length }} / 800</span>
            <!-- 发送/停止 同位置切换：导师流式中变停止（checkpointPending 判定中不可停止，保持禁用） -->
            <span
              v-if="!typing"
              class="composer__send"
              :class="{ 'composer__send--off': (!input.trim() && !pendingImages.length) || checkpointPending || completed }"
              role="button"
              tabindex="0"
              aria-label="发送"
              @click="send"
              @keydown.enter="send"
              @keydown.space.prevent="send"
            >
              <svg viewBox="0 0 24 24" width="19" height="19"><path fill="currentColor" d="M3 20v-6l8-2-8-2V4l19 8z"/></svg>
            </span>
            <span
              v-else
              class="composer__send composer__send--stop"
              role="button"
              tabindex="0"
              title="停止生成"
              @click="stopGeneration"
              @keydown.enter="stopGeneration"
              @keydown.space.prevent="stopGeneration"
            >
              <svg viewBox="0 0 24 24" width="13" height="13"><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor"/></svg>
            </span>
          </div>
          <!-- 提示统一右带（goal 页同款口径）：快捷键与 AI 声明并到一条基线，不再两侧分散 -->
          <div class="composer__hint composer__hint--single">
            <span class="composer__hint-note">Enter 发送 · Shift+Enter 换行</span>
            <AiContentNote />
          </div>
        </div>

        <!-- 完成浮层 -->
        <Transition name="finish-pop">
          <div v-if="completed" class="finish">
          <div class="finish__card">
            <span class="finish__ring">
              <svg viewBox="0 0 24 24" width="26" height="26"><path fill="currentColor" d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z"/></svg>
            </span>
            <h2>{{ finishHeading }}</h2>
            <p v-if="finishAction === 'end_only'" class="finish__notcounted">
              本次不计入完成
            </p>
            <!-- 兜底保留（2026-12-09 复核）：正常路径必然有值，但它是浮层唯一的正文，
                 一旦上游判空就会露出一个空段落——宁可留一句通用收尾。 -->
            <p>{{ wrapupText || '这次学习已经记录。' }}</p>
            <div v-if="finishStats.length" class="finish__stats">
              <span v-for="(s, i) in finishStats" :key="i"><b>{{ s.value }}</b>{{ s.label }}</span>
            </div>
            <!-- 课堂契约报告：主线覆盖/独立证据/停车区（2026-11-19）。
                 2026-12-04 外部深测 P2-10：三个分母并列时各自标注含义，
                 不再让人把「1 个新掌握 / 1/2 个重点 / 1/1 个独立证据」读成同一套计数。 -->
            <p v-if="lessonContract && contractCoreKcs.length" class="finish__contract">
              本课重点：独立完成 {{ contractCoveredCount }}/{{ contractCoreKcs.length }}
              <template v-if="lessonReport"> · 独立证据：{{ independentProgressLabel }}</template>
              <template v-if="contractParkingLot.length"> · 课后待探索 {{ contractParkingLot.length }} 个问题</template>
            </p>
            <!-- 结课卡点名待自测的要点（仅强考核/备考模式展示） -->
            <p v-if="!isDialoguePhase && lessonPhase?.gapKcs?.length" class="finish__gaps">
              待自测：{{ lessonPhase.gapKcs.join('、') }}
            </p>
            <div class="finish__actions">
              <span v-if="evaluationUrl" class="btn-primary" role="button" tabindex="0" @click="goEvaluation" @keydown.enter="goEvaluation" @keydown.space.prevent="goEvaluation">查看学习反馈</span>
              <span v-if="!isReviewMode && !extensionMode" class="btn-ghost" role="button" tabindex="0" @click="startExtension" @keydown.enter="startExtension" @keydown.space.prevent="startExtension">延伸学习</span>
              <span :class="evaluationUrl ? 'btn-ghost' : 'btn-primary'" role="button" tabindex="0" @click="goBack" @keydown.enter="goBack" @keydown.space.prevent="goBack">回到路径详情</span>
            </div>
            <!-- 手动结算成功后自动进入反馈（用户复测：结算完停在原地，误以为没反应）。
                 保留倒计时与「留在此页」，延伸学习等出口不被自动跳转吃掉。 -->
            <p v-if="evaluationRedirectLeft > 0" class="finish__auto" role="status">
              {{ evaluationRedirectLeft }} 秒后自动进入学习反馈
              <button type="button" class="finish__stay" @click="cancelEvaluationRedirect">留在此页</button>
            </p>
          </div>
        </div>
        </Transition>
      </section>
      <!-- 桌面常驻板书区（2026-11-26 空间邻近）：有板书的任务课在宽屏下左板右聊，
           讲解句与它指的行同屏；窄屏仍用阶段条里的「板书」弹层（不挤压对话）。 -->
      <aside v-if="hasSideRail" class="boardrail" aria-label="课堂辅助区">
        <!-- 左栏顶栏收成一行（2026-12-05 课堂走查）：原来是「板书与材料」+ 下一行「材料正文/展开材料」
             上下两行说同一件事，右边还挂一个「当前段：…」——同一句话在左栏标题、右栏阶段条、
             续课卡里各出现一遍。现在一行只放三件可操作的东西：看的是什么、材料开合、放大。
             「当前段」全屏只在阶段条保留一处，左栏不再挂它（板书看的是全课结构，不挂当前段）。 -->
        <div class="boardrail__head">
          <span class="boardrail__title">{{ currentBoard ? '板书' : (openingMaterial?.title || '本课材料') }}</span>
          <div class="boardrail__head-right">
            <button
              v-if="currentBoard && openingMaterial"
              type="button"
              class="boardrail__tab"
              :class="{ 'boardrail__tab--on': materialRailExpanded }"
              :aria-expanded="materialRailExpanded"
              @click="materialRailExpanded = !materialRailExpanded"
            >材料</button>
            <button
              v-if="currentBoard"
              type="button"
              class="boardrail__expand-btn"
              title="放大查看板书"
              @click="boardOpen = true"
            >放大</button>
          </div>
        </div>
        <!-- 材料：没有板书时它就是左栏主体（常显）；有板书时由顶栏「材料」开合，让位给板书 -->
        <div v-if="openingMaterial" class="boardrail__material" :class="{ 'boardrail__material--compact': !!currentBoard }">
          <div
            v-if="!currentBoard || materialRailExpanded"
            class="boardrail__material-scroll"
            :class="{ 'boardrail__material-scroll--cowork': !!currentBoard }"
            :tabindex="isLongOpeningMaterial ? 0 : undefined"
            :role="isLongOpeningMaterial ? 'region' : undefined"
            :aria-label="isLongOpeningMaterial ? `${openingMaterial.title || '本课材料'}正文，可滚动阅读` : undefined"
          >
            <pre class="boardrail__material-body">{{ openingMaterial.text }}</pre>
          </div>
        </div>
        <!-- 下方：常驻白板 -->
        <template v-if="currentBoard">
          <p v-if="boardPhaseHint" class="boardrail__hint">{{ boardPhaseHint }}</p>
          <div class="boardrail__body">
            <div v-if="!!checkpoint && !boardQuizExpanded" class="boardrail__quiz-pause">
              <p>作答中，板书已暂收</p>
              <button type="button" class="boardrail__quiz-btn" @click="boardQuizExpanded = true">展开对照</button>
            </div>
            <template v-else>
              <div v-if="!!checkpoint" class="boardrail__quiz-bar">
                <span>正在对照板书</span>
                <button type="button" class="boardrail__quiz-btn" @click="boardQuizExpanded = false">收起板书</button>
              </div>
              <TeachingFigure :figure="currentBoard" :focus-segment="boardFocusSegment" no-zoom />
            </template>
          </div>
          <!-- 「点条目追问」整块删掉（2026-12-05 课堂走查）：板书本来就是 4 张独立卡片，
               卡片标题就在板上，底下再照抄成 4 颗按钮既占一块版面、又让学生把同一句话读两遍。
               想追问，直接在输入框里说哪一张即可。 -->
        </template>
      </aside>
    </div>

    <!-- 伴学浮窗：问流伴学（平台蓝，独立于导师对话）；不占主对话区，可回复、可收起成悬浮球 -->
    <div v-if="peerOpen" class="peer-backdrop" aria-hidden="true" @click="minimizePeer"></div>
    <Transition name="peer-pop">
      <div v-if="peerOpen" class="peerdock" role="dialog" aria-label="问流伴学" aria-live="polite">
        <div class="peerdock__head">
          <span class="peerdock__avatar" aria-hidden="true">
            <svg class="peerdock__avatar-icon" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5Z"/>
            </svg>
          </span>
          <div class="peerdock__title">
            <span class="peerdock__name">
              <strong>问流伴学</strong>
            </span>
            <span class="peerdock__status">
              <i class="peerdock__status-dot"></i>
              <!-- 文案必须包一层自己的元素（2026-12-05 课堂走查）：这一行是 flex 容器，
                   `text-overflow: ellipsis` 只对「块级容器自己的行内内容」生效，对 flex 里的
                   匿名文本节点不生效——所以副标题一直是硬裁掉的（「…类比迁」末尾被切），
                   既不折行也没有省略号。给文字一个 span 才接得住 ellipsis。 -->
              <span class="peerdock__status-text">{{ peerHeadline }}</span>
            </span>
          </div>
          <!-- 关闭键换成 ×（2026-12-05 课堂走查）：原来只有一根横线「−」，看起来是装饰而不是
               关闭入口，学生的判断是「这个窗没有关闭按钮，只能一直贴在右下角」——而它其实真的会关。
               语义不变（minimizePeer 收起整窗、留悬浮球当入口），只是把图标换成无歧义的 ×。 -->
          <button type="button" class="peerdock__min" title="关闭" aria-label="关闭伴学窗" @click="minimizePeer">
            <svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" d="M6 6l12 12M18 6L6 18"/></svg>
          </button>
        </div>
        <div ref="peerScrollEl" class="peerdock__scroll">
          <div v-if="!peerItems.length && !peerSending" class="peerdock__empty">
            可以问我
          </div>
          <div v-for="(p, i) in peerItems" :key="i" class="peerdock__msg" :class="`peerdock__msg--${p.role}`">
            <div class="peerdock__bubble" v-html="formatMessage(p.text)"></div>
            <template v-if="p.role === 'peer'">
              <div v-if="p.followUps?.length" class="peerdock__follows">
                <button
                  v-for="(q, qi) in p.followUps"
                  :key="qi"
                  type="button"
                  class="peerdock__follow"
                  :disabled="peerSending"
                  @click="sendPeerDirect(q)"
                >{{ q }}</button>
              </div>
            </template>
          </div>
          <div v-if="peerSending" class="peerdock__msg peerdock__msg--peer">
            <div class="peerdock__bubble peerdock__bubble--typing"><i></i><i></i><i></i></div>
          </div>
        </div>
        <!-- 输入条与主界面同形（2026-11-06 走查）：原来是外挂一颗咖啡色椭圆「发送」文字钮，
             现在发送键内嵌在输入框右端，圆形成一颗图标钮 -->
        <div class="peerdock__input">
          <input
            v-model="peerInput"
            type="text"
            maxlength="500"
            placeholder="输入你的问题…"
            @keydown.enter.exact.prevent="sendPeer"
          />
          <button
            type="button"
            class="peerdock__send"
            :disabled="!peerInput.trim() || peerSending"
            aria-label="发送"
            title="发送"
            @click="sendPeer"
          >
            <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path fill="currentColor" d="M3 20v-6l8-2-8-2V4l19 8z"/></svg>
          </button>
        </div>
      </div>
    </Transition>
    <!-- 伴学入口常驻（2026-12-04 外部深测 P2-9）：此前只有「伴学已推过消息」才挂 FAB，
         续学会话里学员想主动问一次却找不到入口。dock 自带空态引导，可以随时打开。 -->
    <button
      v-if="!peerOpen && !!session && !completed"
      type="button"
      class="peerfab"
      :class="{ 'peerfab--quiz': !!checkpoint, 'peerfab--gate': !!settleBlock, 'peerfab--ready': lessonReadyToFinish || showFinishBlocked }"
      aria-label="打开问流伴学"
      @click="openPeerByUser"
    >
      <svg class="peerfab__icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5Z"/>
      </svg>
      <span class="peerfab__label" aria-hidden="true">伴学</span>
      <i v-if="peerUnread" class="peerfab__dot"></i>
      <span v-if="peerUnread" class="peerfab__hint" role="status">伴学有新消息</span>
    </button>
    <!-- 教师补充材料弹层（批次 E） -->
    <div v-if="supplementPreview.open" class="supmodal" @click.self="closeSupplement">
      <div class="supmodal__card" role="dialog" aria-label="补充资料原文">
        <div class="supmodal__head">
          <strong>{{ supplementPreview.title }}</strong>
          <button ref="supCloseBtn" type="button" class="supmodal__close" aria-label="关闭" @click="closeSupplement">✕</button>
        </div>
        <div class="supmodal__body">
          <p v-if="supplementPreview.loading" class="supmodal__loading">正在读取原文…</p>
          <p v-else class="supmodal__text">{{ supplementPreview.text }}</p>
        </div>
      </div>
    </div>
    <!-- 教学配图放大层：窄屏下配图会被列宽压小，点击看原图（与结构图/位置线图的放大口径一致） -->
    <div v-if="visualZoom" class="visualmodal" role="dialog" aria-modal="true" aria-label="查看教学配图" @click.self="visualZoom = null">
      <button type="button" class="visualmodal__close" aria-label="关闭图片" @click="visualZoom = null">✕</button>
      <img :src="visualZoom.url" :alt="visualZoom.caption || '教学配图'" />
      <p v-if="visualZoom.caption" class="visualmodal__caption">{{ visualZoom.caption }}</p>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useIsDark } from '@/composables/useIsDark';
import { ensureMermaidConfig } from '@/utils/mermaidTheme';

const isDark = useIsDark();

/* AI 气泡里的 ```mermaid 由 renderAiMessageHtml 转成 .mermaid 占位；v-html 不会等异步渲染，
   故在消息 DOM 更新后由本页批量跑一次 mermaid.run。模块级单例 + 300ms 防抖：
   流式期间内容不断变化，等稳定后再渲染，避免半截源码反复报错。 */
type MermaidNode = HTMLElement & { __mermaidSrc?: string };
let mermaidPromise: Promise<{ run: (opts: { nodes: HTMLElement[] }) => Promise<void>; initialize: (config: unknown) => void }> | null = null;
let mermaidTimer: number | null = null;
async function loadMermaid() {
  if (!mermaidPromise) {
    mermaidPromise = import('mermaid')
      .then((mod) => mod.default as unknown as { run: (opts: { nodes: HTMLElement[] }) => Promise<void>; initialize: (config: unknown) => void })
      .catch((error) => {
        mermaidPromise = null;
        throw error;
      });
  }
  const mermaid = await mermaidPromise;
  // 深色课堂里 Markdown 图也必须用 dark 主题；否则节点是浅色纸面，和气泡形成白块。
  // 配置签名由 ensureMermaidConfig 统一去重，避免覆盖 TeachingDiagram 的自然尺寸配置。
  ensureMermaidConfig(mermaid, { dark: isDark.value, lightTheme: 'default' });
  return mermaid;
}
/** 课堂里所有 Markdown mermaid 占位（排除 TeachingDiagram 自己管理的结构图） */
function mermaidNodes(): MermaidNode[] {
  if (typeof document === 'undefined') return [];
  const host = document.querySelector('.tutor');
  if (!host) return [];
  return Array.from(host.querySelectorAll<MermaidNode>('.mermaid')).filter((node) => !node.closest('.teaching-diagram'));
}
/** 明暗切换后 Mermaid 不会自己换色：把源码放回占位节点，等下一轮重新 run */
function resetMermaidNodes() {
  for (const node of mermaidNodes()) {
    if (!node.__mermaidSrc) continue;
    node.removeAttribute('data-processed');
    node.textContent = node.__mermaidSrc;
  }
}
async function renderMermaidBubbles() {
  const nodes = mermaidNodes().filter((node) => !node.hasAttribute('data-processed'));
  if (!nodes.length) return;
  for (const node of nodes) {
    if (!node.__mermaidSrc) node.__mermaidSrc = node.textContent || '';
  }
  try {
    const mermaid = await loadMermaid();
    await mermaid.run({ nodes });
  } catch (error) {
    console.warn('Mermaid render failed:', error);
  }
}
function scheduleMermaidRender() {
  if (mermaidTimer) window.clearTimeout(mermaidTimer);
  mermaidTimer = window.setTimeout(() => {
    void nextTick().then(renderMermaidBubbles);
  }, 300);
}
watch(isDark, () => {
  resetMermaidNodes();
  scheduleMermaidRender();
});

/* 菜单项与确认弹窗标题共用同一句，收成单源避免改一处漏一处（与反馈页共用） */
import { END_WITHOUT_FINISH_LABEL, resolveClosureGateCopy, shouldShowFinishGapBanner } from './closureGate';

import * as VueRouter from 'vue-router';
import { useOnline } from '@/composables/useOnline';
import request, { API_BASE_URL } from '@/utils/api';
import { localStorageSafe, sessionStorageSafe } from '@/utils/storage';
import { aiTeachingAPI, createTeachingIdempotencyKey, type TeachingMessageImage, type ExitTicket, type LessonContract, type LessonReport, type LessonPhaseSummary, type LessonPhaseName, type LessonPhaseStatePayload, type TeachingFigurePayload, type TeachingClosureProposal } from '@/api/aiTeaching';
import { readMaterialSection } from '@/api/materials';
import { CHAT_IMAGE_RULES, compressChatImage } from '@/utils/imageCompress';
import AiContentNote from '@/components/AiContentNote.vue';
import ImmersiveMenu from '@/components/ImmersiveMenu.vue';
import { onTabRowKeydown } from '@/utils/rovingTablist';
import MessageActions from '@/components/chat/MessageActions.vue';
import TeachingDiagram from '@/components/TeachingDiagram.vue';
import TeachingFigure from '@/components/TeachingFigure.vue';
import { toast } from '@/utils/toast';
import { resolveVisualScale } from '@/utils/zoom';
import { cachedMessageHtmlWithMermaid, plainMessageHtmlWithMermaid } from '@/utils/messageMarkdown';
/* 代码块语法高亮（原型 .wf-code）：本页 AI 气泡走 htmlFor → renderAiMessageHtml（markdown-it），
   与 MarkdownRenderer 同一套 highlight.js，按需注册教学常用语言（避免全量语言包 ~1MB）。
   样式不引 hljs 主题 CSS——代码面板恒深，token 配色在本文件 :deep 里按原型 --tok-* 上色。 */
import hljs from 'highlight.js/lib/core';
import bash from 'highlight.js/lib/languages/bash';
import c from 'highlight.js/lib/languages/c';
import cpp from 'highlight.js/lib/languages/cpp';
import java from 'highlight.js/lib/languages/java';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import plaintext from 'highlight.js/lib/languages/plaintext';
import python from 'highlight.js/lib/languages/python';
import sql from 'highlight.js/lib/languages/sql';
import typescript from 'highlight.js/lib/languages/typescript';
import xml from 'highlight.js/lib/languages/xml';
import yaml from 'highlight.js/lib/languages/yaml';
import { askConfirm } from '@/views/admin/useConfirm';
import { unwrap } from './unwrap';
import { nowTime, formatMsgTime, isAutoRetryableSendError, type ChatMsg, type ChatSupplement } from './learningChat';
/* 图谱视图（2026-12-14 用户反馈）：恢复 MkGraph 力导图，同时把浮窗在图谱档加宽到 540px。
   组件异步加载：教室首屏不背 echarts，只有真的切到「图谱」页签才拉图组件（图谱数据同样按需取）。 */
import type { MkGraphNode, MkGraphEdge } from '@/components/mk/MkGraph.vue'
const MkGraph = defineAsyncComponent(() => import('@/components/mk/MkGraph.vue'))
import MkLoading from '@/components/mk/MkLoading.vue'
import { learningAPI } from '@/api/learning'
import { isMastered, kpCls, kpStatusText, useKnowledgePanel } from './learningKp';
import { useOpeningSceneViews } from './learningScene';
import { classifyResume, type ResumeAction } from './resumeDispatch';
import { usePeerAssistant } from './usePeerAssistant';
import { useMessageActions } from './useMessageActions';
import { useCheckpointFlow } from './useCheckpointFlow';

/* 空响应占位文案单源（同一句在两条分支复用，同文件复读由 R6 治理） */
const EMPTY_REPLY_TEXT = '（本轮没有收到回复，你可以换个说法再试一次。）';

/** 按需注册（与 MarkdownRenderer.vue 同口径的常用教学语言子集） */
const LEARN_HLJS_LANGS: Array<[string, unknown]> = [
  ['python', python], ['javascript', javascript], ['typescript', typescript],
  ['java', java], ['c', c], ['cpp', cpp], ['bash', bash], ['shell', bash],
  ['json', json], ['yaml', yaml], ['xml', xml], ['sql', sql], ['plaintext', plaintext],
];
for (const [name, def] of LEARN_HLJS_LANGS) hljs.registerLanguage(name, def as never);
hljs.registerAliases(['js', 'jsx', 'mjs', 'node'], { languageName: 'javascript' });
hljs.registerAliases(['ts', 'tsx'], { languageName: 'typescript' });
hljs.registerAliases(['py'], { languageName: 'python' });
hljs.registerAliases(['sh', 'zsh'], { languageName: 'bash' });
hljs.registerAliases(['html', 'xhtml', 'vue', 'svg'], { languageName: 'xml' });
hljs.registerAliases(['yml'], { languageName: 'yaml' });
hljs.registerAliases(['c++', 'hpp'], { languageName: 'cpp' });
hljs.registerAliases(['txt', 'text'], { languageName: 'plaintext' });

const route = VueRouter.useRoute();
const router = VueRouter.useRouter();
const { online } = useOnline();
const taskId = computed(() => String(route.params.taskId || ''));
const isReviewMode = computed(() => route.query.mode === 'review');
/** 延伸学（#124）：从完成浮层进入，基于已完成的本课做额外学习；不结算任务。用 ref 而非 computed——
 *  进入延伸课时只改 URL 不触发路由重载，刷新后靠 ?mode=extension 恢复。 */
const extensionMode = ref(route.query.mode === 'extension');
/** 开课请求按「当前 URL + 显式延伸意图」判模式，不只读 ref（2026-12-11 结算后继续练习竞态）：
 *  从总结页 router.push 进来时若组件实例/初始化时序让 ref 落后一帧，会误走常规开课，
 *  服务端把已完成任务回成 completed，又静默退回总结页——用户看到的就是「第一次点了没反应」。
 *  ref 仍保留：课堂内 startExtension() 用 history.replaceState 同步 URL，不一定触发 route 更新。 */
const wantsExtension = () => extensionMode.value || route.query.mode === 'extension';
watch(
  () => route.query.mode,
  (mode) => { extensionMode.value = mode === 'extension'; },
);

/** 按模式开课：常规 / 复习 / 延伸（三处调用点共用，避免各写一份三元）。 */
function startSessionByMode() {
  if (isReviewMode.value) return aiTeachingAPI.startReviewSession(taskId.value);
  if (wantsExtension()) return aiTeachingAPI.startExtensionSession(taskId.value);
  // 闭卷模式（2026-11-23 同轮复调配套）：用户级偏好存 localStorage，开课时随创建参数下发
  return aiTeachingAPI.startSession(taskId.value, undefined, { allowWebSupplement: webSupplementAllowed.value });
}

/* 联网补充资料开关（闭卷模式，2026-11-23）：默认开；关掉 = 本节课老师不联网查资料，
   只按主线资料与通用知识教学——服务传了自有讲义/红皮书、严禁公网杂音的学习者。
   存 localStorage（'1'/'0'），开课时随 session 创建参数固化进会话；本页 ⋯ 菜单可改，
   改动对**下一节课**生效（当前会话已按开课时设定执行）。 */
const WEB_SUPPLEMENT_KEY = 'wenflow_allow_web_supplement';
const webSupplementAllowed = ref(localStorageSafe.getItem(WEB_SUPPLEMENT_KEY) !== '0');
function toggleWebSupplement(): void {
  webSupplementAllowed.value = !webSupplementAllowed.value;
  localStorageSafe.setItem(WEB_SUPPLEMENT_KEY, webSupplementAllowed.value ? '1' : '0');
  toast.info(webSupplementAllowed.value ? '已开启联网查资料（下节生效）' : '已关闭联网查资料（下节生效）');
}

/* 知识点面板：原型是单列 880 无侧栏 → 头部入口打开非模态浮窗
   （列表/图谱、掌握度、进度条保留；浮窗独立滚动，不压缩消息区） */
const kpOpen = ref(false);
/** 浮窗左缘（相对阶段条）。入口在阶段条里的位置随阶段数/抽屉数量变化：阶段条左侧只剩
    要点时它贴左，进行中时被阶段名推到右侧；固定 left/right 都会让面板离触发点两三百像素。 */
const kpLeft = ref<number | null>(null);
/** 浮窗本体与入口按钮：点外收起要在「点面板/点入口」之外判定，用模板 ref 而不是 document 查询，
    组件未挂到文档树（单测）时同样成立。 */
const kpPanel = ref<HTMLElement | null>(null);
const kpBtn = ref<HTMLElement | null>(null);
/** 收起知识点浮窗并把焦点还给头部入口 */
function closeKp() {
  if (!kpOpen.value) return;
  kpOpen.value = false;
  kpBtn.value?.focus();
}
const KP_PANEL_WIDTH = 380;
/** 图谱档加宽：5 个概念的长标签需要横向展开，380px 内必然压连线 */
const KP_PANEL_GRAPH_WIDTH = 540;

/** 面板贴着触发点展开；靠右时改为右缘对齐，并夹在阶段条内容列内，避免被滚区裁掉。 */
function positionKp() {
  const btn = kpBtn.value;
  const bar = btn?.closest('.lessonbar') as HTMLElement | null;
  if (!btn || !bar) return;
  const btnRect = btn.getBoundingClientRect();
  const barRect = bar.getBoundingClientRect();
  const preferred = kpView.value === 'graph' ? KP_PANEL_GRAPH_WIDTH : KP_PANEL_WIDTH;
  const panelWidth = Math.min(preferred, window.innerWidth - 28);
  const pad = Number.parseFloat(getComputedStyle(bar).paddingLeft) || 14;
  let left = btnRect.left - barRect.left;
  if (left + panelWidth > barRect.width - pad) left = btnRect.right - barRect.left - panelWidth;
  kpLeft.value = Math.max(pad, Math.min(left, barRect.width - panelWidth - pad));
}
function toggleKp() {
  if (kpOpen.value) {
    closeKp();
    return;
  }
  kpOpen.value = true;
  positionKp();
  // 同一条带上的两个抽屉与浮窗互斥，避免三块弹层叠在一起
  gapsOpen.value = false;
  mistakesOpen.value = false;
  // 打开后焦点跟进浮窗头（有列表/图谱两个 tab 与收起键）；浮窗非模态，聊天区照常可用
  void nextTick(() => {
    if (!kpOpen.value) return;
    kpPanel.value?.querySelector<HTMLElement>('.kp__head')?.focus();
  });
}
/* 列表 ↔ 图谱切换会改变面板宽度（watch 放在 kpView 声明之后，见图谱数据区） */
/* 浮窗没有遮罩层了（原抽屉靠 scrim 接外部点击），点入口与浮窗之外自行收起。
   不用 focusout/blur：点聊天输入框也应收起，而输入框获得焦点时 blur 的 relatedTarget 为空。 */
function onKpDocClick(e: MouseEvent) {
  if (!kpOpen.value) return;
  const target = e.target as Node | null;
  if (!target) return;
  if (kpPanel.value?.contains(target)) return;
  if (kpBtn.value?.contains(target)) return;
  kpOpen.value = false;
}


/* ---------- 键盘快捷键 ---------- */
/* Esc 由页面自管 window keydown（不走 useKeyboardShortcuts）：处理器需要拿到事件目标——
   焦点处于输入区（composer/检查点作答/消息编辑框）或弹层时必须直返，
   否则编辑态 Esc 会冒泡误触「停止生成/跳过检查点」（跳过会真调后端计一次跳过）。
   菜单开着时由 ImmersiveMenu 在 document 层 stopPropagation，本处理器收不到。 */
function onPageKeydown(e: KeyboardEvent) {
  if (e.key !== 'Escape') return;
  // 板书放大层在场：Esc 只关它
  if (boardOpen.value) {
    e.preventDefault();
    boardOpen.value = false;
    return;
  }
  // 补充资料弹层在场：Esc 只关弹层
  if (supplementPreview.value.open) {
    e.preventDefault();
    closeSupplement();
    return;
  }
  // 目标守卫：焦点在输入控件内 → 交给元素自身（如编辑框的 @keydown.esc 退出编辑）
  const t = e.target as HTMLElement | null;
  if (t && (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT' || t.isContentEditable)) return;
  // 知识点浮窗开着：Esc 收起（优先于停止生成/跳过检查点这类有副作用的动作）
  if (kpOpen.value) {
    closeKp();
    return;
  }
  // 目标守卫：焦点在任何弹层/菜单弹层内 → 不做全局动作（确认框、伴学窗等自带 Esc 语义）
  if (t && typeof t.closest === 'function' && t.closest('[role="dialog"], .imm-menu__pop')) return;
  if (completed.value) return;
  // 结算浮层在场：Esc 不做任何页面动作（停止生成/跳过检查点都会误触）
  if (finalizing.value) return;
  // 流式生成中：中止
  if (typing.value && streamAbort) {
    stopGeneration();
    return;
  }
  // 检查点可见：已提交（含答错上锁）时 Esc 收起，未提交时才「跳过」
  if (checkpoint.value && checkpointSubmitting.value) {
    dismissCheckpoint();
    return;
  }
  // 必答检查点（allowSkip:false）没有跳过出口：Esc 不绕过（与「跳过」按钮渲染条件同口径）
  if (checkpoint.value && checkpoint.value.allowSkip !== false) {
    skipCheckpoint();
  }
}

/* ---------- 基础 ---------- */
const taskTitle = ref('');
const pathName = ref('');
/** 本节在当前阶段的序号（「第 N / M 节」）。数据来自任务详情自带的 milestones.subtasks，
    不新增请求；拿不到（旧数据/直进课堂）就不渲染，不猜。
    只有 1 节的阶段（2026-12-05 起合法：小目标允许 1 阶段 1–2 节）照常显示「第 1 / 1 节」。 */
const stageProgress = ref<{ index: number; total: number } | null>(null);
function updateStageProgress(task: Record<string, any> | null) {
  const list = task?.milestones?.subtasks
    || task?.milestone?.subtasks
    || task?.week?.subtasks;
  if (!Array.isArray(list) || list.length < 1) {
    stageProgress.value = null;
    return;
  }
  const tid = String(route.params.taskId || '');
  const idx = list.findIndex((s: Record<string, any>) => String(s?.id || '') === tid);
  stageProgress.value = idx >= 0 ? { index: idx + 1, total: list.length } : null;
}
const pathId = ref('');
const session = ref<{ sessionId: string; revision: number } | null>(null);
const initing = ref(true);
const initError = ref('');
/** 409 TEACHING_SESSION_BUSY 的自动续试（2026-12-01）：后台还在启动/结束上一轮，
    不再直接把用户丢进错误页；退避后自动重开。
    2026-12-13 真 C 端走查：一轮教学回合实测 20s+，旧的上限 3 次（约 9s）会在回合结束前
    就放弃，用户只看到「本节暂时开不了课」。放宽到 8 次、单次最长 5s（约 34s 窗口）。 */
const initRetrying = ref(false);
const BUSY_RETRY_LIMIT = 8;
const BUSY_RETRY_BASE_MS = 1500;
const BUSY_RETRY_MAX_MS = 5000;
let bootRetryCount = 0;
/** initing 卡死出口：开课请求可能长时间无响应（弱网/代理挂起），20s 后亮出「重新尝试」；
    「返回」入口常驻——移动端头部返回键 display:none，挂起时页面原本没有任何出口 */
const initStuck = ref(false);
let initStuckTimer = 0;
/** boot 单飞（2026-12-11 结算后继续练习竞态）：延伸课开场 LLM 实测可跑 50s+，
 *  20s 就亮出的「重新尝试」很容易被点第二下；两次 boot 并发时，先返回的旧请求会把
 *  页面 replace 回总结页，后到的正确结果无处落地。这里保证同一时刻只有一个 boot 生效；
 *  到 initStuck 后允许用户重试，旧请求的迟到结果用 runId 丢弃。 */
let bootInFlight = false;
let bootRunId = 0;
/** initing 收尾统一出口：清挂起计时器（try 正常完成与 catch 失败两条路都要走） */
function finishInit() {
  window.clearTimeout(initStuckTimer);
  initRetrying.value = false;
  bootRetryCount = 0;
  initing.value = false;
}
const typing = ref(false);
/** 教学配图放大层：窄屏列宽会把图压到 ~160px，点击看原图 */
const visualZoom = ref<{ url: string; caption?: string | null } | null>(null);
function openVisualZoom(img: { url: string; caption?: string | null }) {
  visualZoom.value = { url: img.url, caption: img.caption ?? null };
}
// 菜单危险动作（结束/重新开始）in-flight 防重
const actionBusy = ref(false);
/** 完课结算 in-flight：finalize 含自动关课+wrapup（LLM，可达数十秒），期间锁发送，
    防止用户在结算窗口发消息打出「面板弹出后教师又回消息」的幽灵回合 */
const finalizing = ref(false);

/* ---------- 结算进度（#115 复测） ----------
   结算链 = 自动关课 + wrapup LLM + 任务结算，实测约 60s。旧实现只有一个静默 Promise：
   没有 loading、没有阶段、没有计时，用户无法区分「正在处理」和「点了没反应」。
   阶段来自 finalizeSessionReliably 的轮询回调（服务端 finalization 状态），不是假进度条。 */
const settleStage = ref<'closure' | 'settle'>('closure')
/** end_only（结束学习、不计入完成）没有任务结算步；模型判定完课不自动进反馈 */
const settleMode = ref<'complete' | 'end'>('complete')
const settleAutoEnter = ref(true)
const settleElapsedSec = ref(0)
let settleTickTimer = 0
const settleElapsedText = computed(() => {
  const s = settleElapsedSec.value
  return s >= 60 ? `${Math.floor(s / 60)} 分 ${s % 60} 秒` : `${s} 秒`
})
const settleSlowHint = computed(() =>
  settleElapsedSec.value >= 60
    ? '仍在处理，请稍候'
    : settleElapsedSec.value >= 30 ? '总结生成中' : ''
)
const settleSteps = computed<Array<{ key: string; label: string; state: 'done' | 'active' | 'pending' }>>(() => {
  const stage = settleStage.value
  const steps: Array<{ key: string; label: string; state: 'done' | 'active' | 'pending' }> = [
    { key: 'closure', label: '关闭课堂并生成本次总结', state: stage === 'closure' ? 'active' : 'done' }
  ]
  // end_only 只关课不结算任务：挂一条「结算任务」会让「不计入完成」的入口自相矛盾
  if (settleMode.value === 'complete') {
    steps.push({ key: 'settle', label: '结算任务与更新路径进度', state: stage === 'closure' ? 'pending' : 'active' })
  }
  return steps
})
function startSettleProgress(mode: 'complete' | 'end', autoEnter: boolean) {
  settleMode.value = mode
  settleAutoEnter.value = autoEnter
  settleStage.value = 'closure'
  settleElapsedSec.value = 0
  window.clearInterval(settleTickTimer)
  settleTickTimer = window.setInterval(() => { settleElapsedSec.value += 1 }, 1000)
}
function stopSettleProgress() {
  window.clearInterval(settleTickTimer)
  settleTickTimer = 0
}
/** 轮询到的服务端状态：taskCompletion=processing/completed 或会话已完结 → 进入第二阶段。
    阶段只前进不回退（轮询偶发拿回旧状态时不把进度倒放）。 */
function onFinalizeProgress(state: {
  session?: { status?: string }
  finalization?: { taskCompletion?: string; sessionClosure?: string } | null
}) {
  if (settleMode.value === 'end' || settleStage.value === 'settle') return
  const taskStep = state.finalization?.taskCompletion
  if (
    taskStep === 'processing' || taskStep === 'completed'
    || state.finalization?.sessionClosure === 'completed'
    || state.session?.status === 'completed'
  ) {
    settleStage.value = 'settle'
  }
}

/* ---------- 结算门禁（409）常驻提示 ----------
   后端 teaching-closure 的三个「现在不能结」错误码原本只落 toast（约 4s 消失）。
   这类信息不是通知而是前置条件，必须留到用户真的做完（发出回复 / 收起检查点）。 */
type SettleGateAction = 'composer' | 'checkpoint' | 'dismiss'
interface SettleGate {
  code: string
  title: string
  message: string
  /** 按 409 原因细分的引导：为什么又被拦 + 现在该做什么（回答 / 等老师讲完这一轮再来结算） */
  guide?: string
  action: SettleGateAction
  actionLabel: string
  /** 服务端 409 亲口拒绝（finish catch）才算 true：这类门禁不能被本地的检查点收卡顺手清掉 */
  server?: boolean
}
const settleBlock = ref<SettleGate | null>(null)
function showSettleGate(code: string, message: string, server = false) {
  const copy = resolveClosureGateCopy(code)
  /* 契约门的服务端原文带 KC / 独立证据 / 教学回合等内部词。页内已经用 learnerReport
     算好了「还差几个重点 / 几次独立作答 / 课末检查」的人话清单（finishMissingItems），
     有清单时优先用它；旧会话或报告还没回来才回退到服务端原文。 */
  const useLearnerChecklist = code === 'LESSON_CONTRACT_NOT_MET' && finishMissingItems.value.length > 0
  settleBlock.value = {
    code,
    title: useLearnerChecklist ? finishBlockedTitle.value : copy.title,
    action: copy.action,
    actionLabel: copy.actionLabel,
    message: useLearnerChecklist ? finishBlockedText.value : (message || '先完成课内问答，再结束课堂。'),
    guide: copy.guide,
    server
  }
}
function dismissSettleGate() {
  settleBlock.value = null
}
/** 门禁提示的去向：老师末问 → 焦点回输入区；检查点 → 滚到卡片并聚焦第一个控件；纯提示类 → 关掉 */
function jumpToSettleGate() {
  const block = settleBlock.value
  if (!block) return
  if (block.action === 'dismiss') {
    dismissSettleGate()
    return
  }
  if (block.action === 'checkpoint') {
    checkpointEl.value?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    const target = checkpointEl.value?.querySelector<HTMLInputElement | HTMLTextAreaElement>('input, textarea')
    target?.focus({ preventScroll: true })
    return
  }
  /* composer 出口（2026-11-28 走查）：只 focus 不滚动——输入框常在视口外，导师的
     课末题又被留在消息流底部，点击后页面纹丝不动，读作「按钮没反应」。复用
     goAnswerFinishGate：把最后一条教师消息带回视野 + 焦点交给输入框，两件事都有可见变化。 */
  goAnswerFinishGate()
}

/** 契约未过时把最后一条教师消息（通常就是课末终检题）带回视野，并把焦点交给输入框 */
function goAnswerFinishGate() {
  const nodes = document.querySelectorAll<HTMLElement>('.tutor__scroll .msg--ai')
  nodes[nodes.length - 1]?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  composerEl.value?.focus({ preventScroll: true })
}

/* ---------- 结算成功后的自动进入反馈 ----------
   用户复测：结算完成后停在「本节完成」浮层，没人点就不知道反馈已经好了。
   自动进入带可见倒计时与「留在此页」——延伸学习等出口不被自动跳转吃掉。 */
const EVALUATION_AUTO_ENTER_SECONDS = 6
const evaluationRedirectLeft = ref(0)
let evaluationRedirectTimer = 0
function cancelEvaluationRedirect() {
  if (evaluationRedirectTimer) window.clearInterval(evaluationRedirectTimer)
  evaluationRedirectTimer = 0
  evaluationRedirectLeft.value = 0
}
function scheduleEvaluationRedirect() {
  cancelEvaluationRedirect()
  evaluationRedirectLeft.value = EVALUATION_AUTO_ENTER_SECONDS
  evaluationRedirectTimer = window.setInterval(() => {
    evaluationRedirectLeft.value -= 1
    if (evaluationRedirectLeft.value > 0) return
    cancelEvaluationRedirect()
    if (evaluationUrl.value) router.replace(evaluationUrl.value)
  }, 1000)
}

const isLocked = computed(() => /尚未解锁|未解锁|前置阶段|locked/i.test(initError.value || ''));

const friendlyError = computed(() => {
  const raw = initError.value || '';
  if (/429|Insufficient|insufficient|余额|额度|quota/i.test(raw)) {
    return 'AI 服务额度暂时不足，恢复后再试。你的任务和进度都还在，也可以先去别的页面看看。';
  }
  if (/not found|不存在|404/i.test(raw)) {
    return '没有找到这个学习任务，它可能已被删除或重建。';
  }
  return raw || '开课失败，请重试。';
});

/* 顶栏连接态（P2-25 附带核查 2026-10-04，评审记为「未稳定复现」的稳定形态）：
   此前 `session ? '学习中' : '连接中'` 与错误态无关——boot 失败（initError）时 session
   恒为 null，正文已是「本节暂时开不了课」而顶栏绿显「连接中」，同屏自相矛盾。
   失败显式（三态纪律）：错误态改红字「连接失败」；点「重新尝试」成功（initError 清空）
   自动回到「连接中/学习中」流转。 */
const liveState = computed(() => {
  if (initError.value) return isLocked.value ? '未解锁' : '连接失败';
  return session.value ? '学习中' : '连接中';
});

const msgs = ref<ChatMsg[]>([]);
// mermaid 占位渲染：等消息内容稳定 300ms 后再跑（见文件上方 scheduleMermaidRender）。
// 必须放在 msgs 声明之后：watch 的 getter 会同步求值，提前注册会撞上 TDZ。
watch(
  () => msgs.value.map((m) => `${m.id}:${String(m.text || '').length}`).join('|'),
  scheduleMermaidRender,
  { flush: 'post' }
);
let msgSeq = 0;
function pushMsg(m: ChatMsg): ChatMsg {
  const withId: ChatMsg = {
    ...m,
    id: m.id ?? `lm_${Date.now().toString(36)}_${++msgSeq}`,
    phase: m.phase ?? lessonPhase.value?.phase,
    segment: m.segment ?? lessonPhase.value?.segment,
  };
  msgs.value.push(withId);
  return withId;
}

/** 教师补充材料弹层（批次 E）：点卡片看原文窗口（章节取回，失败回退摘要）。 */
const supplementPreview = ref<{ open: boolean; loading: boolean; title: string; text: string }>({
  open: false, loading: false, title: '', text: '',
});
const supCloseBtn = ref<HTMLButtonElement | null>(null);
/** 焦点管理：打开前记住触发元素，关闭时归还——键盘用户按 Esc 关掉弹层后不被丢在文档顶部 */
let supplementReturnFocus: HTMLElement | null = null;
async function openSupplement(supplement: ChatSupplement): Promise<void> {
  supplementReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  supplementPreview.value = { open: true, loading: true, title: supplement.title, text: '' };
  // 聚焦关闭键：Esc/Enter 都能立刻关掉弹层（Esc 走页面级 onPageKeydown 的弹层分支）
  await nextTick();
  supCloseBtn.value?.focus();
  try {
    const section = await readMaterialSection(supplement.materialId, {});
    supplementPreview.value.text = String(section?.excerpt || supplement.excerpt || '') || '（正文为空）';
  } catch {
    supplementPreview.value.text = String(supplement.excerpt || '') || '读取失败，请稍后重试。';
  } finally {
    supplementPreview.value.loading = false;
  }
}
function closeSupplement(): void {
  supplementPreview.value.open = false;
  supplementReturnFocus?.focus();
  supplementReturnFocus = null;
}
/**
 * 卡点条只在出现「没见过的新卡点」时展示一次，且只展示新增部分。
 * 后端的 confusionPoints 会逐轮累积/改写，旧口径只和紧邻上一条比对，
 * 内容稍有变化就再挂一条（真课实测：几乎每条老师消息都带，像坏了一样）。
 * 现在与前面**所有**消息的卡点并集比对取差集：差集为空 → 隐藏。
 */
/** 卡点相似度：字符二元组（bigram）Jaccard。措辞级去重会漏掉同义改写
 *  （"时间长度未经校准" vs "时长未确认"零字符串交集但语义相同），
 *  bigram 重叠 ≥0.5 视为同一卡点的改写，不再重复挂 chip（基线 31 格实测连续 4 轮刷屏）。 */
function confusionSimilar(a: string, b: string): boolean {
  const norm = (s: string) => s.replace(/[\s，。、「」『』""''？！?!,.:：;；的了吗呢吧啊地得]/g, '');
  const x = norm(a); const y = norm(b);
  if (!x || !y) return false;
  if (x.includes(y) || y.includes(x)) return true;
  const grams = (s: string) => {
    const set = new Set<string>();
    for (let k = 0; k < s.length - 1; k++) set.add(s.slice(k, k + 2));
    return set;
  };
  const gx = grams(x); const gy = grams(y);
  if (!gx.size || !gy.size) return x === y;
  let inter = 0;
  for (const g of gx) if (gy.has(g)) inter++;
  return inter / (gx.size + gy.size - inter) >= 0.5;
}
/** 卡点增量一次性预计算（下标与 msgs 对齐，空数组 = 无新增不挂 chip）。
 *  旧实现 showConfusionAt/confusionDeltaAt 在模板里逐条调用，每条都要与前面
 *  所有消息的卡点并集做 bigram 相似度比对（O(n²)），流式期间每次重渲染都全量重算。
 *  computed 只在 msgs 变化时算一遍，模板按 v-for 索引直接取用。 */
const confusionDeltas = computed<string[][]>(() => {
  const seen: string[] = [];
  return msgs.value.map((m) => {
    const cur = Array.isArray(m.confusion) ? (m.confusion as string[]).map(String) : [];
    // 当前条目若与历史任一卡点相似 → 视为同一卡点的改写，不计为新增
    const fresh = cur.filter((item) => !seen.some((prev) => confusionSimilar(item, prev)));
    for (const item of cur) seen.push(item);
    return fresh;
  });
});
const quickReplies = ref<string[]>([]);
/** 开场材料卡（2026-11-27）：材料从老师气泡里拆出来，作为独立引用卡渲染。 */
const openingMaterial = ref<{ title?: string; text: string } | null>(null);
/**
 * 快捷回复的显示文案（2026-11-11 实机走查，2026-11-25 再修）：
 * - 服务端旧数据可能把长标签截成「先讲「同一问题下两…」」——带省略号的残词绝不能
 *   原样作为用户消息发出去（实机事故：学生发了「先讲「同一问题下两…」」，而屏幕上
 *   从未出现过这个概念）。展示压成动作名，发送改写成「这一回合」。
 * - 完整但过长的概念名只在展示侧压缩，title 保留原文，发送仍用全文。
 */
function replyLabel(text: string): string {
  const t = String(text || '').trim();
  if (/…|\.{3}/.test(t)) {
    if (/^先讲/.test(t)) return '先讲这一条';
    if (/^拿/.test(t)) return '拿它练一小步';
    if (/^回顾/.test(t)) return '回顾上次的内容';
  }
  const quoted = t.match(/^(先讲|拿|让我先判断)「([^」]+)」(.*)$/);
  if (quoted && quoted[2].length > 8) {
    return `${quoted[1]}「${quoted[2].slice(0, 8)}…」${quoted[3]}`;
  }
  return t;
}

/** 快捷按钮真正发出去的文本：旧数据里的截断残词改写成不带隐藏名字的动作 */
function replySendText(text: string): string {
  const t = String(text || '').trim();
  if (!/…|\.{3}/.test(t)) return t;
  if (/^先讲/.test(t)) return '先讲这一回合';
  if (/^拿/.test(t)) return '拿这一回合试一小步';
  if (/^回顾/.test(t)) return '回顾上次的内容';
  return t.replace(/「[^」]*…[^」]*」/g, '这一回合');
}
/** 开场摸底引导（opening.question 收敛进行动台面板的一行小字，不再单独成待答气泡）；仅在有动作选项时收进面板 */
const openingQuestion = ref('');
/** 开场景卡片（后端 session.scene）：resumed/new 的恢复·接续·重学·复习信息，取代模板双气泡 */
const openingScene = ref<Record<string, any> | null>(null);
/** 学员开始互动/进入小测后，把开场大卡折叠成一行摘要，避免挤压对话与小测 */
const sceneCollapsed = ref(false);
function collapseOpeningScene() {
  if (openingScene.value && !openingSceneDone.value) sceneCollapsed.value = true;
}
/** 卡片已被用户处理（点主按钮/关闭）后不再展示 */
const openingSceneDone = ref(false);
const knowledgePoints = ref<Array<Record<string, any>>>([]);
/** 课堂契约与实时报告（2026-11-19）：最低必须完成集 + 支线预算 + 停车区。 */
const lessonContract = ref<LessonContract | null>(null);
const lessonAnchor = computed(() => lessonContract.value?.anchor ?? null);
const lessonReport = ref<LessonReport | null>(null);
// 假设推演态：后端回合后异步判定的确定性状态（activeHypothetical），
// 只驱动头部状态条，前端不读对话文本。
const hypotheticalActive = ref(false);
const exitTicket = ref<ExitTicket | null>(null);
const branchInfo = ref<{
  kind: string;
  need: string;
  active: string | null;
  remaining: number;
  parkingLot: Array<{ at: string; topic: string; studentWords?: string | null }>;
} | null>(null);
/** 最近一轮讲师点到的知识点名：续接快选据此写具体动作，避免「继续往下讲」这类无内容空话 */
const lastTaughtPoint = ref('');
/**
 * 课堂阶段摘要（课堂阶段协议，2026-11-26）：课的结构由系统定（点名 → 分段建构 → 整合 → 迁移 → 审错 → 收束）。
 * 回合/提交响应带摘要；刷新后从会话详情的 teachingState.lessonPhase 还原。协议未生效的课堂为 null（不显示阶段条）。
 */
const lessonPhase = ref<LessonPhaseSummary | null>(null);
/** 认知对话课（去考场化模式）：不展示「待自测」与「跳过讲解，直接考我」等考场 UI */
const isDialoguePhase = computed(() => lessonPhase.value?.profile === 'dialogue');
/** 还没独立答过的要点：窄屏把它收成「要点」胶囊上的角标，桌面另有单独的待自测入口 */
const gapKcCount = computed(() => (completed.value || isDialoguePhase.value ? 0 : (lessonPhase.value?.gapKcs?.length ?? 0)));
const gapKcSet = computed(() => new Set((lessonPhase.value?.gapKcs ?? []).map((name) => name.trim())));
const gapsOpen = ref(false);
const mistakesOpen = ref(false);
const boardQuizExpanded = ref(false);
const highlightedMsgId = ref<string | null>(null);
let highlightTimer = 0;

function mergeLessonPhase(next: LessonPhaseSummary | null): LessonPhaseSummary | null {
  if (!next) return null;
  const prevSegments = lessonPhase.value?.segments;
  const segments = Array.isArray(next.segments) && next.segments.length ? next.segments : prevSegments;
  const gapKcs = Array.isArray(next.gapKcs) ? next.gapKcs : lessonPhase.value?.gapKcs;
  const segNo = Number(next.segment);
  const derivedTitle = next.currentSegmentTitle
    ?? (Array.isArray(segments) && Number.isInteger(segNo)
      ? segments.find((s) => s.index === segNo)?.title ?? null
      : null);
  return {
    ...next,
    ...(segments ? { segments } : {}),
    ...(gapKcs ? { gapKcs } : {}),
    ...(derivedTitle ? { currentSegmentTitle: derivedTitle } : {}),
  };
}

/** 建构阶段当前段标题（后端 segments[].title 或 currentSegmentTitle） */
const currentSegmentTitle = computed<string>(() => {
  const summary = lessonPhase.value;
  if (!summary) return '';
  if (summary.currentSegmentTitle) return summary.currentSegmentTitle;
  const segNo = Number(summary.segment);
  if (summary.phase === 'build' && Array.isArray(summary.segments) && Number.isInteger(segNo)) {
    return summary.segments.find((s) => s.index === segNo)?.title || '';
  }
  return '';
});

function scrollToPhase(phase: LessonPhaseName) {
  const targetMsg = msgs.value.find((m) => m.phase === phase);
  if (!targetMsg?.id || !scrollEl.value) return;
  const container = scrollEl.value;
  const targetEl = container.querySelector<HTMLElement>(`[data-msg-id="${targetMsg.id}"]`);
  if (!targetEl) return;
  const elRect = container.getBoundingClientRect();
  const rect = targetEl.getBoundingClientRect();
  const scale = resolveVisualScale(container) || 1;
  const top = (rect.top - elRect.top) / scale + container.scrollTop - 12;
  container.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
  highlightedMsgId.value = targetMsg.id;
  window.clearTimeout(highlightTimer);
  highlightTimer = window.setTimeout(() => {
    highlightedMsgId.value = null;
  }, 1500);
}
/** 板书高亮：建构阶段当前段号（1 基）；其它阶段为 null（不亮） */
const boardFocusSegment = computed<number | null>(() => {
  const summary = lessonPhase.value;
  const segment = Number(summary?.segment);
  return summary?.phase === 'build' && Number.isInteger(segment) && segment > 0 ? segment : null;
});
/** 板书上方那行定位提示。
 *  只留「学生该拿板做什么」的行动句（点名看部件 / 审错找环节 / 迁移判新情境 / 完课复盘）。
 *  建构与整合阶段不出提示（2026-12-05 课堂走查）：那两句（「顺着板面骨架把前后关系串起来」
 *  「把各条分线合回同一张完整结构」）是给模型看的心法口径，落在学生眼前就是系统自言自语——
 *  板书在讲哪一段、该看哪一行，已经由板面高亮和上面老师的句子说了，这两句零信息增量，
 *  还会在矮视口上被左栏边缘切掉半截。 */
const boardPhaseHint = computed(() => {
  if (completed.value || lessonReadyToFinish.value || lessonPhase.value?.phase === 'close') {
    return '整课知识骨架复盘，可对照总结回顾';
  }
  const phase = lessonPhase.value?.phase;
  if (phase === 'orient') return '先认清板上核心部件，不用急着记结论';
  if (phase === 'audit') return '对照板面，找出最容易判断错的环节';
  if (phase === 'transfer') return '带着这套骨架，去判断新的情境';
  return '';
});
/** 板书放大层（常驻入口在顶部阶段条） */
const boardOpen = ref(false);
/** 灯箱里对照表的可用宽（px）：让「卡内竖排」的板在放大后回到完整横表。
    96vw 扣掉面板内衬（两侧各 8px）与弹窗边距（16px × 2），再折回 zoom 前逻辑 px。 */
const boardZoomWidth = computed(() => {
  if (typeof window === 'undefined') return 0;
  const zoom = resolveVisualScale(document.querySelector('.v2-page') as HTMLElement | null) || 1;
  return Math.max(320, Math.round((window.innerWidth * 0.96 - 48) / zoom));
});
/** 左栏此刻是否真的在显示「本课材料」（宽屏 ≥1200 时 .boardrail 才 display:flex）。
    用它决定开场气泡里要不要再贴一份——同屏两份同一段材料，且一份完整一份被截。 */
const viewportWidth = ref(typeof window === 'undefined' ? 0 : window.innerWidth);
const railShowsMaterial = computed(() => !!openingMaterial.value && viewportWidth.value >= 1200);
function onWindowResize() {
  viewportWidth.value = window.innerWidth;
  /* 锁高页高只跟 visualViewport 走。个别环境（分屏/桌面缩放/无头视口切换）只发
     window.resize、不发 visualViewport.resize，--vvh 会停在挂载时的高度：整页比视口高，
     输入区被顶到折叠线以下。window.resize 兜底重算一次，值仍取 visualViewport（有键盘时
     拿到的是键盘上方可见高度）。 */
  syncVvh();
}
const PHASE_LABELS: Array<{ phase: LessonPhaseName; label: string }> = [
  { phase: 'orient', label: '进入' },
  { phase: 'build', label: '学习' },
  { phase: 'integrate', label: '梳理' },
  { phase: 'transfer', label: '应用' },
  { phase: 'audit', label: '检查' },
  { phase: 'close', label: '完成' },
];
const DIALOGUE_PHASE_LABELS: Array<{ phase: LessonPhaseName; label: string }> = [
  { phase: 'orient', label: '进入' },
  { phase: 'build', label: '探讨' },
  { phase: 'transfer', label: '迁移' },
  { phase: 'close', label: '收束' },
];
const phaseSteps = computed(() => {
  const current = lessonPhase.value;
  if (!current?.phase) return [];
  // 认知对话课走 4 步自然对话进度；单段小课跳过整合与审错（后端 compact 轨）
  const steps = current.profile === 'dialogue'
    ? DIALOGUE_PHASE_LABELS
    : current.profile === 'compact'
      ? PHASE_LABELS.filter((step) => step.phase !== 'integrate' && step.phase !== 'audit')
      : PHASE_LABELS;
  /* 只有真的结算完（completed）或阶段机自己走到 close，才把终点切到「完成」。
     契约达标（lessonReadyToFinish）只说明可以提前结课，不代表后面的「检查」不会再发生——
     2026-12-12 全程实录：应用小测一过，契约先达标，阶段条把「检查」标成「未进行」、把
     「完成」点亮，下一回合老师却又出了一道检查题，进度条当场自己打脸。 */
  const effectivePhase: LessonPhaseName = (completed.value || current.phase === 'close') && steps.some((s) => s.phase === 'close')
    ? 'close'
    : current.phase;
  const passed = new Set(current.passedPhases || []);
  const currentIndex = steps.findIndex((item) => item.phase === effectivePhase);
  /* 提前结课（phase 还停在应用，completed/readyToFinish 把终点直接切到「完成」）时，
     实际没走过的「检查」不能按 index<currentIndex 打成已完成——那是进度条在替学生编造
     一段没发生的课堂。按真实 phase 划线：走过的打勾，没走的标「未进行」。 */
  const actualIndex = steps.findIndex((item) => item.phase === current.phase);
  const earlyClose = effectivePhase === 'close' && current.phase !== 'close';
  const doneLimit = earlyClose
    ? (actualIndex >= 0 ? actualIndex + 1 : currentIndex)
    : currentIndex;
  return steps.map((step, index) => {
    const done = step.phase !== effectivePhase && (passed.has(step.phase) || index < doneLimit);
    const isCurrent = step.phase === effectivePhase;
    const skipped = earlyClose && index >= doneLimit && index < currentIndex;
    return {
      ...step,
      done,
      skipped,
      current: isCurrent,
      detail: isCurrent && effectivePhase === 'build' && (current.segmentCount || 0) > 1
        // 加「段」：页头已有「第 2/3 节」、要点又有 0/2，裸 3/3 会被读成课次进度
        ? `${current.segment || 1}/${current.segmentCount} 段`
        : '',
    };
  });
});
const phaseModeBadge = computed<{ label: string; title: string } | null>(() => {
  const summary = lessonPhase.value;
  if (!summary) return null;
  if (summary.overloadDowngraded) {
    return { label: '已精简节奏', title: '已为你减轻本课节奏，聚焦核心应用' };
  }
  if (summary.scaffoldReclaimed) {
    return { label: '定点补漏', title: '针对刚暴露的盲区临时微补，补完即回检验' };
  }
  if (summary.scaffoldFaded) {
    return { label: '直测模式', title: '已跳过基础铺垫，直接进入应用检验' };
  }
  return null;
});
/** 会话详情里持久化的阶段状态 → 顶部阶段条用的摘要 */
function phaseFromTeachingState(raw: unknown): LessonPhaseSummary | null {
  const state = raw as LessonPhaseStatePayload | null | undefined;
  const phase = state?.phase;
  if (!phase || !PHASE_LABELS.some((step) => step.phase === phase)) return null;
  const segments = Array.isArray(state?.segments) ? state.segments : [];
  const count = segments.length;
  const segNo = Number(state?.segment);
  const currentSegmentTitle = Number.isInteger(segNo)
    ? segments.find((s) => s.index === segNo)?.title ?? null
    : null;
  return {
    phase,
    profile: state?.profile === 'compact' || count <= 1 ? 'compact' : 'full',
    segment: state?.segment,
    segmentCount: count,
    ...(count ? { segments } : {}),
    ...(currentSegmentTitle ? { currentSegmentTitle } : {}),
    passedPhases: state?.passedPhases || [],
    // 刷新还原时缺口也读回来：只还原阶段条、丢掉「待验证 N 个」会让同一节课两副面孔
    ...(Array.isArray(state?.gapKcs) ? { gapKcs: state.gapKcs } : {}),
    challengesUpheld: state?.challengesUpheld,
    overloadDowngraded: state?.overloadDowngraded === true,
    scaffoldFaded: state?.scaffoldFaded === true,
    scaffoldReclaimed: state?.scaffoldReclaimed === true,
  };
}
/**
 * 整课板书：优先使用后端随回合/详情下发的一等 `board` 状态（保证师生同板）；
 * 若历史会话未下发 `board`，再回退扫描对话流里最后一块 `board: true` 的图。
 */
const currentBoardState = ref<import('./learningChat').TeachingFigure | null>(null);
function boardPayloadToFigure(board: import('@/api/aiTeaching').StudentBoardPayload | null | undefined): import('./learningChat').TeachingFigure | null {
  if (!board || !board.spec || typeof board.spec !== 'object') return null;
  return {
    engine: 'svg',
    kind: board.kind as any,
    ...(board.title ? { caption: board.title } : {}),
    spec: board.spec,
    board: true,
  };
}
const currentBoardIndex = computed(() => {
  for (let i = msgs.value.length - 1; i >= 0; i -= 1) {
    const figures = msgs.value[i].figures;
    if (Array.isArray(figures) && figures.some((f) => f.board === true)) return i;
  }
  return -1;
});
const currentBoard = computed(() => {
  if (currentBoardState.value) return currentBoardState.value;
  const index = currentBoardIndex.value;
  if (index < 0) return null;
  return msgs.value[index].figures?.find((f) => f.board === true) ?? null;
});
const openingMaterialExpanded = ref(false);
const materialRailExpanded = ref(true);
const isShortOpeningMaterial = computed(() => (openingMaterial.value?.text.length ?? 0) <= 320);
/* 旧资料正文（开场材料）可能是整章教材：>320 字时给限高滚动容器 + 可聚焦区域，
   不再在气泡/左栏里无限铺成一面文字墙。 */
const isLongOpeningMaterial = computed(() => !isShortOpeningMaterial.value);
const hasSideRail = computed(() => !!(currentBoard.value || openingMaterial.value));
watch([openingMaterial, currentBoard], ([mat], [prevMat]) => {
  if (mat !== prevMat) {
    openingMaterialExpanded.value = false;
    materialRailExpanded.value = isShortOpeningMaterial.value;
  }
}, { immediate: true });

/* 板书一出现就把材料收起（2026-12-05 走查）：两块同时展开时左栏被上下对半切，
   材料那块被挤成一条窄滚动窗——第一行对话滚没了、末行还半截被切。
   板书才是这一屏的对照物，材料让位；顶栏「材料」一点就回来。 */
watch(currentBoard, (board, prev) => {
  if (board && !prev) materialRailExpanded.value = false;
});
/** 内联到消息下的图：板书只留最新一块，其它图（一次性配图）照常 */
function inlineFigures(m: ChatMsg, mi: number): TeachingFigurePayload[] {
  const figures = Array.isArray(m.figures) ? m.figures : [];
  if (currentBoardIndex.value < 0 || mi === currentBoardIndex.value) return figures;
  return figures.filter((f) => f.board !== true);
}
/**
 * 「快选确认」出现条件：AI 本轮抛出了需要学习者表态的确认点（当前知识点的掌握边界）
 * - 有 checkpoint 客观验证时不出（避免与验证题重复）
 * - 当前点已 mastered 或没有 learning/pending 的点时不出（无需表态）
 * - 开场建议 / 输入中 / 完成态 / 检查点态都不出
 */
const assessTarget = ref<{ name: string } | null>(null); // 待确认知识点名（本轮 AI 讲完的点）
/** teaching-turn 输出的动态确认动作组（讲完一个点让学生表态）；未输出则回退固定双按钮 */
const confirmCheck = ref<{ prompt: string; actions: Array<{ label: string; message: string }> } | null>(null);
const shouldAskSelfAssess = computed(() => {
  // 动态确认动作组（teaching-turn 明确输出 confirmCheck）→ 显示；
  // 模型未输出则视为本轮不需要表态（新版 prompt 已由 AI 自主决定），不再弹固定按钮，
  // 避免"问环境/给操作指令"这类轮次也弹"掌握了/再讲一遍"的过触发。
  if (typing.value || completed.value || checkpoint.value || quickReplies.value.length) return false;
  return !!confirmCheck.value;
});

const completed = ref(false);
/**
 * 结构化收束卡（2026-12-10）：模型给出完成信号后**不再自动结算**，先把卡挂出来让学员判断。
 * 接受才走 finish；拒绝只关卡片继续上课。
 */
const closureProposal = ref<TeachingClosureProposal | null>(null);
/** 学员已经点过「再练一会儿」的回合 revision：同一张卡不再弹回（下一回合模型仍可重新提议） */
const closureDeclinedRevision = ref<number | null>(null);
const closureVisible = computed(() => !!closureProposal.value && !completed.value);
/** 收束卡只列事实；「确认后会结算…」是在解释两颗按钮，按页面铁律不进卡片 */
const closureFacts = computed(() =>
  (closureProposal.value?.lines || []).filter((line) => !String(line).startsWith('确认后会结算本节'))
);
function acceptClosure() {
  if (!closureProposal.value) return;
  const action = isReviewMode.value ? 'complete_review' : 'complete_task';
  closureProposal.value = null;
  void finish(action);
}
function declineClosure() {
  if (closureProposal.value) closureDeclinedRevision.value = closureProposal.value.revision;
  closureProposal.value = null;
}
/** 本次收尾走的动作：end_only 不计入完成，完成浮层不能再说「本节完成」 */
const finishAction = ref<'complete_task' | 'end_only' | 'complete_review' | null>(null);
const finishHeading = computed(() => {
  if (finishAction.value === 'end_only') return '本次学习已结束';
  if (finishAction.value === 'complete_review' || isReviewMode.value) return '复习完成';
  return '本节完成';
});

/* 讲解气泡（2026-11-02 用户定调「讲解归对话区」）：复用与正常发送同一条流式气泡机制——
   首个 delta 建气泡、逐段追加，收尾时用整段正文补齐（覆盖非流式回退、以及流被截断的情况）。
   小测卡从此只报判定；讲解不再在卡里播一遍又归档一遍。 */
function appendExplanationDelta(delta: string) {
  if (!delta) return;
  let m = streamingBubbleIndex.value >= 0 ? msgs.value[streamingBubbleIndex.value] : undefined;
  if (!m || m.role !== 'ai') {
    pushMsg({ role: 'ai', text: '', time: nowTime() });
    streamingBubbleIndex.value = msgs.value.length - 1;
    m = msgs.value[streamingBubbleIndex.value];
  }
  if (!m) return;
  m.text += delta;
  if (nearBottom.value) void scrollDown();
}
function settleExplanation(fullText: string) {
  const text = String(fullText || '');
  const m = streamingBubbleIndex.value >= 0 ? msgs.value[streamingBubbleIndex.value] : undefined;
  if (m?.role === 'ai') {
    // 流式文本短于全文（被截断 / 只走到判定）→ 用全文补齐；不删已有内容
    if (text && m.text.length < text.length) m.text = text;
  } else if (text) {
    pushMsg({ role: 'ai', text, time: nowTime() });
  }
  streamingBubbleIndex.value = -1;
  if (nearBottom.value) void scrollDown();
}

const {
  checkpoint, selectedOptions, answerText, checkpointFeedback, checkpointPassed,
  checkpointPending, checkpointSubmitting, checkpointStreaming, lastSettledReply, lastAnswerEcho,
  sessionMistakes,
  toggleOption, dismissCheckpoint, submitCheckpoint, skipCheckpoint, disposeCheckpoint
} = useCheckpointFlow(session, typing, completed, {
  append: appendExplanationDelta,
  settle: settleExplanation,
}, (state) => {
  /* 小测提交回合的契约四件套（2026-11-22 链路#1 走查实锤）：小测是拿证据的主通道，
     首答即对后契约卡必须当场跳变——此前提交响应不带这四个字段，读数要等下一条
     普通消息或刷新才跟上（库里 lessonReport 已 1/1，页面还挂 0/1）。与 applyTurnResult
     的消息路径同一消费口径；缺席字段不动本地值。 */
  if (state.lessonContract) lessonContract.value = state.lessonContract;
  if (state.lessonReport) lessonReport.value = state.lessonReport;
  if (typeof state.activeHypothetical === 'boolean') hypotheticalActive.value = state.activeHypothetical;
  // 检查点作答会按后端规则结束假设态；提交响应不一定带该字段，补一次拉取纠偏。
  scheduleHypotheticalRefresh();
  if (state.exitTicket) exitTicket.value = state.exitTicket;
  if (state.branch) branchInfo.value = state.branch;
  if (state.lessonPhase !== undefined) lessonPhase.value = mergeLessonPhase(state.lessonPhase);
  if (state.board !== undefined) currentBoardState.value = boardPayloadToFigure(state.board);
  // 挂载提交回合产出的板书/结构图/配图到刚结算的那条导师回复，保证右侧/顶栏「板书」即时更新
  if (state.figures?.length || state.diagrams?.length || state.images?.length) {
    const lastAi = [...msgs.value].reverse().find((m) => m.role === 'ai');
    if (lastAi) {
      if (state.figures?.length) lastAi.figures = state.figures;
      if (state.diagrams?.length) lastAi.diagrams = state.diagrams;
      if (state.images?.length) lastAi.images = state.images;
    }
  }
  if (Array.isArray(state.knowledgePoints) && state.knowledgePoints.length) {
    knowledgePoints.value = state.knowledgePoints;
    if (state.knowledgePoint) lastTaughtPoint.value = String(state.knowledgePoint);
    const cc = state.confirmCheck;
    confirmCheck.value = (!state.reArmed && !state.isCompletion && cc && Array.isArray(cc.actions) && cc.actions.length === 2)
      ? {
          prompt: String(cc.prompt || '').trim(),
          actions: cc.actions
            .filter((a: any) => a && typeof a.label === 'string' && typeof a.message === 'string')
            .map((a: any) => ({ label: a.label, message: a.message })),
        }
      : null;
  }
  if (state.peerTriggered && state.peerMessage) {
    pushPeerItem({
      role: 'peer',
      text: String(state.peerMessage),
      time: nowTime(),
      strategy: state.peerStrategy || null,
      followUps: Array.isArray(state.peerFollowUpQuestions)
        ? state.peerFollowUpQuestions.filter((q: unknown) => typeof q === 'string' && q.trim()).slice(0, 3)
        : [],
    });
    openPeerByTrigger();
  }
  if (!state.reArmed && !state.isCompletion && !completed.value) {
    postQuizReplies.value = buildPostQuizReplies();
  }
  if (state.isCompletion && !extensionMode.value) {
    // 2026-12-10：完成信号不再自动结算——挂结构化收束卡，由学员自己判断。
    const proposal = state.closureProposal || null;
    if (proposal) {
      if (proposal.revision !== closureDeclinedRevision.value) {
        closureProposal.value = proposal;
        void scrollDown();
      }
    } else {
      // 旧载荷（无收束卡字段）保持原行为，避免灰度期卡住
      void finish(isReviewMode.value ? 'complete_review' : 'complete_task');
    }
  }
}, () => reconcileFromServer())
/* checkpoint 由上面的 useCheckpointFlow 解构注入；监听必须放在解构之后，否则 setup 期
   立即求值会命中文档顶部的 TDZ（Cannot access 'checkpoint' before initialization）。 */
watch(() => checkpoint.value?.id, (id) => {
  if (!id) boardQuizExpanded.value = false;
});
/* F-W（2026-10-10 新人走查实锤）：检查点裁决+讲解此前只渲染在卡片内——答对后卡片 3 秒自动收起，
   整段回复（含「下一问」）随之消失，聊天流不追加该回合（刷新才在历史里见到），新人会以为
   答完没反应、也不知道下一问是什么。现于卡片关闭（或仍待落流时被下一个检查点替换）时，
   把本轮导师回复补进聊天流，与刷新后的历史视图一致。跳过/降级提示不入流（lastSettledReply 仅
   成功路径挂起）。 */
watch(checkpoint, (now) => {
  const pending = lastSettledReply.value
  if (!pending) return
  if (now && now.id === pending.checkpointId) return // 同一卡片仍在展示：等真正关闭再落流
  lastSettledReply.value = null
  pushMsg({ role: 'ai', text: pending.text, time: nowTime() })
  /* 小测收起后的下一步（2026-10-31 用户走查）：讲解入流后页面没有任何续接提示，
     用户不知道该继续听讲、再练一道还是完课。给两个最常用的续接动作（点击即发送）；
     知识点全掌握时叠加完课提示。 */
  postQuizReplies.value = buildPostQuizReplies()
})

/* 首屏空洞修复（2026-11-11 实机走查 1280 浅色）：新开课堂只有一条导师开场白，
   消息区顶部一条气泡、底部快捷回复与输入框，中间约 450px 全空，第一眼像没加载完。
   两条措施都不造假数据：
   ① 首屏不再堆知识点胶囊，只留开场白；
   ② 开场白在滚动区里垂直居中，空白变成构图而不是漏渲染。
   学员一开口（msgs > 1）即恢复顶部起排。 */
const introLayout = computed(
  () => msgs.value.length <= 1 && !openingScene.value && !checkpoint.value && !typing.value && !completed.value
);

/**
 * 小测收起后的续接快选（2026-11-02 用户反馈「快选没什么意义」）：
 * 原先是写死的「继续往下讲 / 同类题再练一个」——每节课、每道题后一字不差，
 * 读起来像两个万能按钮，学生看不出选完会发生什么。改为带本轮知识点名的具体动作，
 * 学生只看按钮就知道下一步会讲什么、练什么（点下去仍原样作为学生发言发出）。
 */
function buildPostQuizReplies(): string[] {
  const point = lastTaughtPoint.value.trim();
  if (!point || point.length > 6) return ['换个角度再讲一遍', '再练一道新情境题'];
  return [`换个说法讲「${point}」`, `再出一道「${point}」的题`];
}

/** 小测答完后的续接动作（见 watch(checkpoint) 内注释）；发送任意消息即清 */
const postQuizReplies = ref<string[]>([]);

/* 待答小测被「越过」的标记（2026-11-06 走查）：
   后端出题闸门是硬拦——只要会话里还挂着 pendingCheckpoint，本回合及后续回合都不会再出题
   （teaching-checkpoint.ts checkCheckpointEmission）。所以「不答这道题直接继续聊」的真实后果是
   本节后面再没有小测，而界面此前没有任何提示，用户只会觉得「后面怎么不考了」。
   触发条件取「有待答小测时用户又发出一条消息」：这是唯一确定的「越过」信号，不引入计时器
   （用户在读题时不会误报）。换题或卡片收起即复位。 */
const checkpointWalkedPast = ref(false);
const displayMasteredCount = computed(() => {
  const total = knowledgePoints.value.length;
  if (!total) return 0;
  if (lessonReport.value?.met !== true) return masteredCount.value;
  const indKcs = new Set(lessonReport.value.independentKcs || []);
  let verifiedCount = 0;
  for (const kp of knowledgePoints.value) {
    const name = String(kp?.name || '').trim();
    const id = String(kp?.id || kp?.kcId || '').trim();
    if (kp?.status === 'mastered' || (name && indKcs.has(name)) || (id && indKcs.has(id))) {
      verifiedCount += 1;
    }
  }
  if (verifiedCount === 0 && total === 1) verifiedCount = 1;
  return Math.min(total, Math.max(masteredCount.value, verifiedCount));
});
const allKpMastered = computed(() => knowledgePoints.value.length > 0 && displayMasteredCount.value >= knowledgePoints.value.length);
/* 完课入口不提前摆在页头（2026-11-20 用户走查：0/4 知识点时就给「完成」读作催进度/可随时结课）：
   知识点全部掌握或课堂契约已达标后才出现；想提前离开走 ⋯ 菜单的「结束学习（不计入完成）」，
   两条语义分开——完成=已学完并计入进度，结束=不结算。 */
const canCompleteLesson = computed(() => {
  if (!session.value || completed.value || extensionMode.value) return false
  /* lessonReport 是后端契约的权威口径：它把「课末终检」也算进 met。
     只看知识点会在终检未通过时误放「完成本节」，点下去必被 409 拒绝
     （2026-11-20 用户实测：4/4 知识点 + 终检作答空 → 还差几步才能完成）。 */
  if (lessonReport.value) return lessonReport.value.met === true
  if (knowledgePoints.value.length === 0) return true
  return allKpMastered.value
});
/* 知识点已学完但契约还没过（最常见就是课末终检没作答/没通过）：
   在输入区上方说明还差什么，不能继续摆一颗点了必被拒的「完成本节」。
   2026-12-04 外部深测 P1-6：判据扩到「课堂已进入收束」——老师已收尾（phase=close）
   但知识点停在 1/2、契约缺独立证据时，旧口径不显示任何缺口卡，学员只能去 ⋯ 菜单
   选「结束学习（不计完成）」。缺口卡要把「还差哪几条 + 继续练习」给到学员。 */
const showFinishBlocked = computed(() =>
  shouldShowFinishGapBanner({
    hasLessonReport: !!lessonReport.value,
    contractMet: lessonReport.value?.met,
    checkpointPending: !!checkpoint.value,
    settleBlockVisible: !!settleBlock.value,
    finalizing: finalizing.value,
    allKpMastered: allKpMastered.value,
    lessonPhase: lessonPhase.value?.phase ?? null,
  })
)
/* 完成受阻（2026-11-22 走查）：不再笼统说「检查与证据」，按契约账本列出真实缺口——
   缺哪几类（重点覆盖 / 独立作答 / 课末题）各说各的，学员才知道下一步做什么。 */
const exitTicketUnpassed = computed(() => {
  const et = lessonReport.value?.exitTicket;
  return et?.asked === true && et.passed !== true;
});
const finishMissingItems = computed(() => {
  const items: string[] = [];
  const report = lessonReport.value;
  const coreKcs = lessonContract.value?.coreKcs || [];
  if (coreKcs.length) {
    const covered = new Set(report?.coveredKcs || []);
    const missing = coreKcs.filter((kc) => !covered.has(kc.name)).length;
    if (missing > 0) items.push(`还有 ${missing} 个重点需要练习`);
  }
  const required = report?.requiredIndependent ?? lessonContract.value?.minIndependentEvidence ?? 0;
  const got = report?.independentCount ?? 0;
  if (required > 0 && got < required) items.push(`还需要独立完成 ${required - got} 个知识点`);
  const minTurns = lessonContract.value?.minTurns ?? 0;
  const turns = report?.teachingTurns ?? 0;
  if (minTurns > turns) items.push(`还要完成 ${minTurns - turns} 轮对话`);
  if (exitTicketUnpassed.value) items.push('课末检查还没通过，再试一次');
  return items;
});
const finishBlockedTitle = computed(() =>
  exitTicketUnpassed.value ? '课末检查还没通过' : '本节还差几个练习'
)
const finishBlockedText = computed(() => {
  const items = finishMissingItems.value;
  if (!items.length) return '继续完成课堂要求的检查后即可完成本节。';
  return `${items.join('，')}。完成这些就可以结束本节。`;
})
/* 结束提示（2026-11-20 用户走查）：满足完课条件后只在页头多一颗「完成」，
   对话里没有任何「这节课可以收了」的提示，学员会以为老师还在布置下一步。
   在输入区上方给一条常驻收束条；无知识点的课不提前摆，避免开课即「已达成」。 */
const lessonReadyToFinish = computed(() =>
  canCompleteLesson.value
  && !typing.value
  && !checkpoint.value
  && (knowledgePoints.value.length > 0 || lessonReport.value?.met === true)
)
/** 底部绿色收束条实际在场时，顶栏不再重复摆第二颗「完成本节」。
    2026-12-13 生命周期走查：收束确认卡在场时，底部绿条与页头按钮又各给一颗
    「完成本节」——同一决策三处入口。统一由收束卡承载。 */
const showReadyBanner = computed(() =>
  lessonReadyToFinish.value && !settleBlock.value && !finalizing.value && !closureVisible.value
)

/* 课堂契约卡（2026-11-19）：主线覆盖/独立证据/支线/停车区。契约是“最低必须完成集”，
   不是内容上限——UI 只展示达成度，不把未覆盖的探索内容判成失败。 */
const contractCoreKcs = computed(() => lessonContract.value?.coreKcs || []);
const contractCoveredCount = computed(() => {
  const covered = new Set(lessonReport.value?.coveredKcs || []);
  return contractCoreKcs.value.filter((kc) => covered.has(kc.name)).length;
});
/* 独立答对展示口径（2026-11-22 走查观察）：契约只要求 N 个 KC 有独立证据（requiredIndependent
   可以小于 coreKcs 总数），两个 KC 都独立答对时会读出「2/1」这种像出错的超额分数。
   超额时不写分数、改「达标线」措辞——数据照实（计数不减不藏），只是不再伪装成进度条。 */
const independentProgressLabel = computed(() => {
  const done = lessonReport.value?.independentCount ?? 0;
  const required = lessonReport.value?.requiredIndependent ?? lessonContract.value?.minIndependentEvidence ?? 0;
  return done > required && required > 0
    ? `${done} 个知识点（达标线 ${required}）`
    : `${done}/${required} 个知识点`;
});
const contractParkingLot = computed(() => branchInfo.value?.parkingLot || lessonReport.value?.parkingLot || []);

/* 作答回显（2026-10-31 复验）：提交路径此前从不追加用户气泡，后端却把这条作答落了库
   —— 刷新前看不见、刷新后看得见。成功落库后补一条（文本与后端落库一致，见 useCheckpointFlow）。
   必须 `flush: 'sync'`（2026-12-05 课堂走查 P0 渲染 Bug）：小测反馈的 AI 气泡是在 `onDelta`
   里**同步** push 的，默认 watcher 却攒到下一个 tick 才跑——于是「我的答案」这条用户气泡总是
   排在 AI 反馈气泡**下面**（连续两轮都倒序，时间线读起来是反的）。同步 flush 让回显先入流，
   与「先看到自己答了什么，再看老师怎么说」的直觉一致。 */
watch(lastAnswerEcho, (pending) => {
  if (!pending) return
  lastAnswerEcho.value = null
  pushMsg({ role: 'user', text: pending.text, time: nowTime() })
}, { flush: 'sync' })

/* 结算门禁提示随条件解除：检查点卡片收起（作答 / 跳过 / 已处理）即撤掉，不再要求手动关 */
watch(checkpoint, (cp, prev) => {
  /* 越过标记只跟「同一道题」走：收起（答完/跳过/已处理）或换到另一道题都复位。
     同一 id 的重复下发（服务端不会在有待答时清 pending）必须保留提示，否则每发一条消息
     提示就闪一下又消失。 */
  if (!cp) checkpointWalkedPast.value = false
  else if (prev && prev.id !== cp.id) checkpointWalkedPast.value = false
  if (cp) postQuizReplies.value = [] // 新检查点到达：续接 chips 让位给小测卡
  if (!cp && settleBlock.value?.action === 'checkpoint') {
    /* P25（2026-11-01 走查实锤，后端日志 3×409 + 截图佐证）：小测提交内含一次教学回合（数十秒），
       用户在回合落库前点「完成本节」必吃 409 FINALIZATION_PENDING_CHECKPOINT，横幅刚亮起；
       随后回合落库、卡片按通过态 1.2s 自动收起，这条 watcher 把刚亮的横幅一并抹掉——
       用户再点还是 409，全程零反馈只能干等。服务端亲口拒绝的门禁不随收卡消失：
       小测此刻已提交完成，横幅改述为「可再次结算」，直到结算成功（finish 成功路径清）或用户关闭。 */
    if (settleBlock.value.server) {
      settleBlock.value = {
        code: settleBlock.value.code,
        server: true,
        title: '小测已收起，可再次结算',
        message: '小测当时还没处理完，再点「完成本节」即可继续结算；仍不符合会再次提示原因。',
        action: 'dismiss',
        actionLabel: '知道了'
      }
    } else {
      settleBlock.value = null
    }
  }
  if (cp) collapseOpeningScene()
})
/** 检查点选项前缀（A/B/C/D…）：原型 .wf-cp__opt 里是字母小方块 + 文本两段 */
function optionLetter(i: number): string {
  return String.fromCharCode(65 + Math.max(0, Math.min(25, i)));
}
/**
 * 选项对错态（原型 .wf-cp__opt--ok/--wrong）：
 * 代码裁决到达即 checkpointSubmitting 上锁 + checkpointFeedback 落地（见 useCheckpointFlow.onJudgement），
 * 两者同时成立才算「已判定」，此时按 checkpointPassed 给**被选中的**选项上绿/红；未判定不染色。
 */
function cpOptionMark(id: string): 'ok' | 'wrong' | '' {
  if (!checkpointSubmitting.value || !checkpointFeedback.value) return '';
  if (!selectedOptions.value.includes(id)) return '';
  return checkpointPassed.value ? 'ok' : 'wrong';
}
/**
 * 检查点标题去重（2026-10-08 用户侧走查 #18）：
 * 服务端把题干截到 20 字 + 省略号当 title（teaching-turn-engine.ts），再原样带上完整 question。
 * 只按「完全相同」去重的旧逻辑会让两个版本同时上屏：大标题是断了半截的
 * 「日志里秒数写成一位数时（如 14:23:…」，其下紧接完整题干。改成「title 去掉尾部省略号后
 * 是 question 的前缀」即视为同源，只渲染完整题干；title 确为独立短文案时才分两行。
 *
 * 第二层去重（2026-11-02 走查实锤）：后端 ensureCheckpointQuestionVisible 为保证「刷新后
 * 逐字稿里仍能看到题面」会把题干补进本轮导师气泡；于是卡片抬头再打印一次完整题干，就成了
 * 「导师气泡末尾 + 卡片抬头」同一句话紧挨着出现两遍。题面在气泡里已可见时，卡片只出选项/输入。
 */
function questionAlreadyInLastBubble(question: string): boolean {
  const q = String(question || '').replace(/\s+/g, '');
  if (!q) return false;
  const lastAi = [...msgs.value].reverse().find((m) => m.role === 'ai');
  return !!lastAi?.text && String(lastAi.text).replace(/\s+/g, '').includes(q);
}
function checkpointTitlePair(): { heading: string; detail: string } {
  const cp = checkpoint.value;
  const question = (cp?.question || '').trim();
  const title = (cp?.title || '').trim();
  if (!question) return { heading: title, detail: '' };
  const stem = title.replace(/[.…]+$/, '').trim();
  const titleIsIndependent = !!title && title !== question && !(stem && question.startsWith(stem));
  /* 题面就在上一句气泡里时，「让位」只在卡片**确实还有别的题面**的前提下才成立
     （2026-12-05 课堂走查：同一张卡首次弹和重试弹长成两个样子）。
     实录：首次出题时老师气泡里已带着题干 → 卡片让位成「只有空白输入框」，学员以为卡坏了；
     答错后就地换题重出（reArmed）时上一句气泡还是旧题干、匹配不上 → 卡片又带上完整题干。
     同一组件两种形态跳变。现在让位只在 titleIsIndependent 时生效（卡里还有独立短标题可读），
     否则题干必须留在卡内——一张能作答的卡自带题面，是比「不重复」更硬的要求。 */
  if (questionAlreadyInLastBubble(question) && titleIsIndependent) {
    return { heading: title, detail: '' };
  }
  if (!title || title === question) return { heading: question, detail: '' };
  if (!titleIsIndependent) return { heading: question, detail: '' };
  return { heading: title, detail: question };
}
const checkpointHeading = computed(() => checkpointTitlePair().heading);
const checkpointDetail = computed(() => checkpointTitlePair().detail);
/**
 * 小测在场时输入区完全由小测卡接管（2026-12-13 用户走查：底部那条「直接提问」窄带
 * 仍算第二个输入入口，且是解释文案）。判定中/提交中也不恢复常规输入栏，
 * 直到卡片收起（答对/跳过/换回合清空）。
 */
const checkpointTakesComposer = computed(() => !!checkpoint.value && !completed.value);
/**
 * 不可作答的检查点（2026-12-04 外部深测 P0-2）：没有题干也没有选项时不再渲染输入框，
 * 给一句「已作废，可跳过」的说明。正常出题已被服务端两道闸门拦住，这里只兜底存量。
 */
const checkpointUnavailable = computed(() => {
  const cp = checkpoint.value;
  if (!cp) return false;
  const hasOptions = Array.isArray(cp.options) && cp.options.length > 0;
  const hasStem = !!(cp.question || '').trim() || !!checkpointHeading.value || !!checkpointDetail.value;
  return !hasOptions && !hasStem;
});
/** 判错讲解复用 AI 气泡的 markdown 管线：模型返回的 `\d{2}` / **加粗** 此前按纯文本插值，
 *  反引号与双星号会原样落在关键结论上（2026-10-08 用户侧走查 #19）。 */
const checkpointFeedbackHtml = computed(() => formatMessage(checkpointFeedback.value));
/** 恢复会话提示条：mode=resumed 且回填到历史时显示「已恢复上次进度」，附重新开始出口 */
const resumedNotice = ref(false);

/* ---------- 开场景卡片（resumed / continuation / relearn / review） ---------- */
const {
  sceneTag, scenePrimaryText, sceneDefaultTitle, sceneSummary, sceneLead,
  sceneUnresolved, sceneMasteryWarn
} = useOpeningSceneViews(openingScene)

/**
 * 续课卡上「上次停在 …」的落点（2026-12-05 课堂走查）。
 * 只写课走到哪一步，不写本节要解决什么——后者是顶部大标题已经说过的话，
 * 在恢复卡里再说一遍既占地方、又把学生的注意力从「接着哪儿」拽走。
 * 拿不到分段信息时只说「学习」这一步，不比进度条多编一个数。
 */
const resumeWhere = computed(() => {
  const summary = lessonPhase.value;
  if (!summary?.phase) return '';
  // 恢复条是学员面文案：不能用后端阶段名（build = 「分段建构」这类内部术语），
  // 与阶段条同一套「进入/学习/梳理/应用/检查/完成」（2026-12-12 走查截图直出）。
  const friendly = PHASE_LABELS.find((item) => item.phase === summary.phase)?.label ?? summary.label;
  if (!friendly) return '';
  const seg = boardFocusSegment.value;
  const total = Number(summary.segmentCount) || 0;
  // 「段」是这里唯一没被别的数字占用的量词：课次在页头（第 2/3 节），要点在右侧（0/2）
  return seg && total > 1 ? `${friendly} · 第 ${seg}/${total} 段` : friendly;
});

/**
 * 恢复动作分流（2026-12-05 课堂走查 P0）。
 *
 * 「从这继续」此前是个写死的动作：不管上次停在会话哪一步，都发一次 resume-continue。
 * 实录就是这么出来的两条教师气泡——老师已经回完「评价词 + 追问」，点一下又从同一个
 * 例子生成了一遍，前一条说「正好点到要害」，后一条改口「只说到一半」。
 * 现在按会话末尾的真实状态分流，判定规则见 resumeDispatch.ts。
 */
const resumeAction = computed<ResumeAction>(() => classifyResume({
  messages: msgs.value,
  completed: completed.value,
  finalizing: finalizing.value,
}));

/** 零请求分支：末尾已是完整的教师回复，恢复只是「把上一次的屏还原给你」。 */
function resumeIdle() {
  openingScene.value = null;
  openingSceneDone.value = true;
  resumedNotice.value = false;
  void nextTick(() => {
    void scrollDown();
    composerEl.value?.focus();
  });
}

/**
 * 卡片主按钮：resume（断线续课）= 走无输入续讲回合（不发伪消息）；其余场景 = 把用户"从这继续/开始"作为消息发给导师
 */
function startFromScene() {
  if (typing.value || actionBusy.value || !session.value) return;
  const kind = openingScene.value?.kind;
  openingSceneDone.value = true;
  resumedNotice.value = false;
  /* 接续/重学的开场白由后端开课时就写好（含第一问），点「开始本节」只该把卡片收起、
     把话轮交给学生。此前这里替学生发一条「继续上次进度」，会在开场白之后再生一轮
     「好，接着上次的往下走」，第一屏变成两条教师消息 + 一条不是学生写的用户消息。
     末尾若真有未回复/半截，dispatchResume 会按真实状态续跑/补完，不会空转。 */
  if (kind === 'resume' || kind === 'continuation' || kind === 'relearn') {
    // 开课响应连开场白一起丢了（极端失败）时，至少要有一个真实动作把课推起来
    if (!msgs.value.length) {
      void sendDirect('开始本节');
      return;
    }
    dispatchResume();
    return;
  }
  const quick = quickReplies.value[0];
  const sendText = quick || '开始复习';
  void sendDirect(sendText);
}

/** 短中断条幅的「接着讲」：与 resume 卡主按钮同一条链路，只是入口更轻 */
function resumeFromBanner() {
  if (typing.value || actionBusy.value || !session.value) return;
  resumedNotice.value = false;
  dispatchResume();
}

/** 条幅按钮文案：只有真的要起一轮教师回复时才说「接着讲」，其余情况说的是它实际做的事 */
const resumeBannerLabel = computed(() => {
  switch (resumeAction.value.kind) {
    case 'continue': return '接着讲';
    case 'retry': return '重新发送';
    case 'overwrite': return '补完这一句';
    default: return '回到最新';
  }
});

/** 「从这继续 / 接着讲」的唯一出口：先看会话停在哪儿，再决定要不要动 LLM。 */
function dispatchResume() {
  const action = resumeAction.value;
  // 终态（已结算 / 结算在途）：落回终态视图。续讲只会在结算面板背后打出一轮幽灵回合。
  if (action.kind === 'terminal') {
    openingSceneDone.value = true;
    resumedNotice.value = false;
    return;
  }
  // 完整的教师消息结尾 = 轮到学生了。任何请求都是替他发言。
  if (action.kind === 'idle') {
    resumeIdle();
    return;
  }
  // 上一轮没送达：重发那条学习者消息（复用同一幂等键，服务端若已提交只会重放结果）
  if (action.kind === 'retry') {
    void retryLast();
    return;
  }
  // 末尾是未回复的学习者消息 / 半截教师消息：续跑这一轮。
  // overwrite 把重生成的流写回那条半截气泡本身，不叠第二条。
  void continueFromScene(action.kind === 'overwrite' ? action.index : undefined);
}

/**
 * 恢复续讲（resume-continue）：无学生输入的教学回合。
 * 不 push 用户气泡、不收集交互 meta；流式渲染 AI 接续开场白，响应应用与 doSend 共用。
 *
 * `overwriteIndex`（2026-12-05 课堂走查 P0）：末尾是一条半截的教师消息时，把这一轮的
 * 流直接写回那条气泡本身——它本来就该是这条回复，重生成后原地替换，不新增第二条。
 * 落点只在「流已经有内容」之后才挪过去：请求失败时半截气泡保持原样，不会被清成空白。
 */
async function continueFromScene(overwriteIndex?: number) {
  if (typing.value || actionBusy.value || !session.value) return;
  quickReplies.value = [];
  openingQuestion.value = '';
  confirmCheck.value = null;
  assessTarget.value = null;
  /* 覆盖语义：先记住目标气泡，并把它标成「正在重写」的初始态（内容先留空，等第一个
     delta 落下来再开始长，避免旧半截和新开头在同一条气泡里对不上）。
     目标下标失效（会话在恢复期间被别处改过）就退回追加语义，不猜。 */
  const overwriteMsg = typeof overwriteIndex === 'number' && overwriteIndex >= 0
    ? msgs.value[overwriteIndex]
    : undefined;
  const overwrite = overwriteMsg?.role === 'ai' ? overwriteMsg : undefined;
  typing.value = true;
  scrollDown();
  const s = session.value;
  // P5：续讲 revision 是必填项；缺失/非法时先向服务端拉一次最新 revision，
  // 否则请求必然 409 TEACHING_REVISION_REQUIRED——最需要恢复续讲的时刻反而恢复不了。
  if (!Number.isInteger(s.revision) || s.revision < 0) {
    try {
      const detail = await aiTeachingAPI.getSessionDetail(s.sessionId);
      if (detail && Number.isInteger(detail.revision) && detail.revision >= 0) {
        s.revision = detail.revision;
      }
    } catch {
      /* 拉取失败：沿用原值，由后端返回明确错误 */
    }
  }
  try {
    let r: Record<string, any>;
    try {
      streamAbort = new AbortController();
      r = await aiTeachingAPI.streamContinueSession(s.sessionId, s.revision, {
        signal: streamAbort.signal,
        onDelta: (delta) => {
          // 覆盖语义：第一个 delta 就把半截气泡清空并接管，之后所有增量长在同一条上
          if (overwrite && streamingBubbleIndex.value < 0) {
            overwrite.text = '';
            overwrite.incomplete = false;
            streamingBubbleIndex.value = msgs.value.indexOf(overwrite);
          }
          // 首个 delta 到达时才建 AI 气泡
          let m = streamingBubbleIndex.value >= 0 ? msgs.value[streamingBubbleIndex.value] : undefined;
          if (!m || m.role !== 'ai') {
            pushMsg({ role: 'ai', text: '', time: nowTime() });
            streamingBubbleIndex.value = msgs.value.length - 1;
            m = msgs.value[streamingBubbleIndex.value];
          }
          if (m) {
            m.text += delta;
            if (nearBottom.value) void scrollDown();
          }
        },
        onRestart: () => {
          const m = streamingBubbleIndex.value >= 0 ? msgs.value[streamingBubbleIndex.value] : undefined;
          if (m?.role === 'ai') m.text = '';
        },
      }) as unknown as Record<string, any>;
    } catch (streamError) {
      // 用户离页中止：静默丢弃
      if ((streamError as { cancelled?: boolean })?.cancelled) throw streamError;
      // 传输层失败且未收到任何内容：安全回退非流式 continue
      if (!(streamError as { transport?: boolean })?.transport) throw streamError;
      if (streamingBubbleIndex.value >= 0 && !overwrite) msgs.value.splice(streamingBubbleIndex.value, 1);
      streamingBubbleIndex.value = -1;
      const streamRes = await request.post(`/ai-teaching/sessions/${s.sessionId}/continue`, { revision: s.revision }, { timeout: 120000 });
      r = (streamRes.data?.data || streamRes.data) as unknown as Record<string, any>;
    } finally {
      streamAbort = null;
    }
    session.value.revision = r.revision ?? s.revision + 1;
    const aiMsg = streamingBubbleIndex.value >= 0 ? msgs.value[streamingBubbleIndex.value] : undefined;
    await applyTurnResult(r, aiMsg);
  } catch (e) {
    if ((e as { cancelled?: boolean })?.cancelled) return;
    if (streamingBubbleIndex.value >= 0 && !overwrite) msgs.value.splice(streamingBubbleIndex.value, 1);
    /* 覆盖失败：半截气泡退回原样并标回 incomplete，下次「从这继续」仍会尝试覆盖它，
       而不是在它后面追加第三条。 */
    if (overwrite) overwrite.incomplete = true;
    pushMsg({ role: 'ai', text: '恢复续讲失败了，你可以直接输入消息继续。', time: nowTime(), failed: true });
  } finally {
    streamingBubbleIndex.value = -1;
    typing.value = false;
    scrollDown();
  }
}
const wrapupText = ref('');
const finishStats = ref<Array<{ label: string; value: string | number }>>([]);
const lessonStartedAt = ref(Date.now());
const evaluationUrl = ref('');

const input = ref('');
const scrollEl = ref<HTMLElement | null>(null);
/** 结算门禁提示的去向锚点：输入区 / 检查点卡片 */
const composerEl = ref<HTMLTextAreaElement | null>(null);

/* ---------- composer 图片附件（用户发图给 AI 导师 · 视觉通道） ----------
   入口两个：按钮选文件 + textarea Ctrl+V 粘贴，统一走 addPendingImages
   （上限 4 张、canvas 压缩成 data URL，规则见 utils/imageCompress）。 */
/** 待发送图片（压缩后的 data URL）：send() 移交 doSend 后即清空，气泡侧用同一份数据乐观渲染 */
const pendingImages = ref<Array<{ id: string; url: string }>>([]);
const imageInputEl = ref<HTMLInputElement | null>(null);
let pendingImageSeq = 0;
/** 加载失败的气泡图片（key = 消息id#序号）：渲染占位，不静默烂掉 */
const brokenImages = ref<Record<string, boolean>>({});
const imgBrokenKey = (mid: string | undefined, ii: number) => `${mid || 'm'}#${ii}`;
function isImgBroken(mid: string | undefined, ii: number) {
  return !!brokenImages.value[imgBrokenKey(mid, ii)];
}
function markImgBroken(mid: string | undefined, ii: number) {
  brokenImages.value[imgBrokenKey(mid, ii)] = true;
}
/** 追加待发图片：超出 4 张提示并保留余量；单张压缩失败 toast 后继续，不影响其余 */
async function addPendingImages(files: ArrayLike<File> | null) {
  const list = Array.from(files || []);
  if (!list.length) return;
  const room = CHAT_IMAGE_RULES.maxCount - pendingImages.value.length;
  if (room <= 0) {
    toast.error(`一次最多发 ${CHAT_IMAGE_RULES.maxCount} 张图片`);
    return;
  }
  if (list.length > room) toast.error(`一次最多发 ${CHAT_IMAGE_RULES.maxCount} 张图片，已保留前 ${room} 张`);
  for (const file of list.slice(0, room)) {
    try {
      const url = await compressChatImage(file);
      pendingImages.value.push({ id: `pi_${Date.now().toString(36)}_${++pendingImageSeq}`, url });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '这张图片处理失败，换一张试试');
    }
  }
}
function removePendingImage(id: string) {
  pendingImages.value = pendingImages.value.filter((p) => p.id !== id);
}
/** 打开文件选择器（隐藏 input） */
function pickImages() {
  imageInputEl.value?.click();
}
/** 文件选择回调：选完清 value，同一张图之后还能再次选择 */
function onPickImageFiles(e: Event) {
  const el = e.target as HTMLInputElement;
  void addPendingImages(el.files);
  el.value = '';
}
/** Ctrl+V 直接粘贴图片：剪贴板里有图片时接管这次粘贴，不往文本框插内容 */
function onComposerPaste(e: ClipboardEvent) {
  const files = Array.from(e.clipboardData?.files || []).filter((f) => f.type.startsWith('image/'));
  if (!files.length) return;
  e.preventDefault();
  void addPendingImages(files);
}

const checkpointEl = ref<HTMLElement | null>(null);
const checkpointAttention = ref(false);
let checkpointAttentionTimer = 0;
function pulseCheckpoint() {
  checkpointAttention.value = true;
  window.clearTimeout(checkpointAttentionTimer);
  checkpointAttentionTimer = window.setTimeout(() => { checkpointAttention.value = false; }, 1600);
  checkpointEl.value?.scrollIntoView({ block: 'center', behavior: 'smooth' });
}

/* ---------- 伴学浮窗（角色「伴学」，dock 式不占主对话区） ---------- */
const {
  peerOpen, peerUnread, peerItems, peerInput, peerSending, peerScrollEl,
  peerHeadline, openPeerByUser, openPeerByTrigger, minimizePeer,
  pushPeerItem, sendPeer, sendPeerDirect, resetPeer, restorePeerHistory, abortPeer
} = usePeerAssistant(session)

const formatMessage = (text: string) => plainMessageHtmlWithMermaid(text);

/* 恢复进度横幅只用于「刚续上、还没开始互动」这一小段；用户一旦打字或作答就自动收起，
   避免它长期占据聊天区顶部、还让「重新开始」这类高副作用入口一直可误触。 */
function submitCheckpointFromUi() {
  resumedNotice.value = false
  submitCheckpoint()
}
watch(input, (value) => { if (value.trim()) resumedNotice.value = false })
watch(selectedOptions, () => { resumedNotice.value = false }, { deep: true })

/* ---------- 代码块（原型 .wf-code：语言头 + 复制 + 语法高亮） ----------
   markdown-it 只吐 <pre><code class="language-x">，头部条/复制键/token 上色都在这里补齐：
   消毒后的 HTML 再走一次本地装饰（新增的是我们自己生成的标记，不引入任何外部输入）。
   结果按消息对象缓存——流式期间只有正在增长的那条消息会重算。 */
const codeBlockCache = new WeakMap<object, { text: string; html: string }>();

function decorateCodeBlocks(html: string): string {
  const host = document.createElement('div');
  host.innerHTML = html;
  for (const pre of Array.from(host.querySelectorAll('pre'))) {
    if (pre.parentElement?.classList.contains('codeblock')) continue;
    const code = pre.querySelector('code');
    const langRaw = code?.className.match(/language-([\w+#-]+)/)?.[1] || '';
    const lang = langRaw.toLowerCase();
    if (code && lang && hljs.getLanguage(lang)) {
      try {
        code.innerHTML = hljs.highlight(code.textContent || '', { language: lang, ignoreIllegals: true }).value;
      } catch { /* 高亮失败：保留纯文本 */ }
    }
    const wrap = document.createElement('div');
    wrap.className = 'codeblock';
    const head = document.createElement('div');
    head.className = 'codeblock__head';
    const label = document.createElement('span');
    label.className = 'codeblock__lang';
    label.textContent = lang || 'text';
    const copy = document.createElement('button');
    copy.type = 'button';
    copy.className = 'codeblock__copy';
    copy.setAttribute('aria-label', '复制代码');
    copy.textContent = '复制';
    head.append(label, copy);
    pre.parentElement?.insertBefore(wrap, pre);
    wrap.append(head, pre);
  }
  return host.innerHTML;
}

/** 气泡内点击代理：复制键由 v-html 注入，事件挂在 Vue 绑定的气泡元素上 */
async function onCodeCopy(e: MouseEvent) {
  const btn = (e.target as HTMLElement | null)?.closest?.('.codeblock__copy') as HTMLElement | null;
  if (!btn) return;
  const text = btn.closest('.codeblock')?.querySelector('pre')?.textContent || '';
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    const prev = btn.textContent || '复制';
    btn.textContent = '已复制';
    window.setTimeout(() => { if (btn.isConnected) btn.textContent = prev; }, 1600);
  } catch {
    toast.error('复制失败，可手动选中代码复制');
  }
}

/** 气泡 HTML：消毒渲染 → 代码块装饰（语言头/复制/高亮），按消息对象缓存。
 *  流式渲染记忆化：直接调渲染函数会在每个 delta 触发全列表重渲染 + 全部历史消息重跑
 *  markdown/DOMPurify（50 条消息 × 每秒数十 delta 开销显著）。 */
const htmlFor = (m: { text: string }) => {
  const raw = cachedMessageHtmlWithMermaid(m);
  if (typeof document === 'undefined' || raw.indexOf('<pre') === -1) return raw;
  const hit = codeBlockCache.get(m);
  if (hit && hit.text === m.text) return hit.html;
  const html = decorateCodeBlocks(raw);
  codeBlockCache.set(m, { text: m.text, html });
  return html;
};

/* 贴底跟随：用户上翻看旧内容时暂停自动滚动（避免被持续拽回底部），
   并在滚动到底部时清除「回到底部」浮标 */
const nearBottom = ref(true);
function updateNearBottom() {
  const el = scrollEl.value;
  if (!el) return;
  nearBottom.value = el.scrollTop + el.clientHeight >= el.scrollHeight - 48;
}

async function scrollDown() {
  await nextTick();
  if (scrollEl.value) {
    scrollEl.value.scrollTop = scrollEl.value.scrollHeight;
    nearBottom.value = true;
  }
}

/**
 * 小测出现时不要把上一条教学结构图截成半张：
 * 滚动区高度扣掉小测卡后往往只有 400px 左右，直接钉到底会让 370px 的结构图只剩上半截。
 * 若最后一条 AI 消息带结构图，优先把结构图顶部滚到滚动区顶部（图高 < 视口时可完整显示）；
 * 没有结构图仍按原逻辑贴底。
 */
async function revealLastTeachingBlock() {
  await nextTick();
  // Mermaid 是异步渲染的；等一帧再量高度，避免按占位空节点计算滚动位置。
  await new Promise<void>((resolve) => window.setTimeout(resolve, 320));
  const pin = () => {
    const el = scrollEl.value;
    if (!el) return;
    // 白板图（.teaching-figure，figures 通道）与 mermaid 结构图一样会撑高消息区，
    // 小测卡压短滚动区时都该完整露出（2026-10-31 用户走查：只顾了 mermaid 漏了白板）。
    const visuals = el.querySelectorAll<HTMLElement>('.msg--ai .teaching-diagram, .msg--ai .teaching-figure');
    const visual = visuals[visuals.length - 1];
    if (!visual) {
      el.scrollTop = el.scrollHeight;
      nearBottom.value = true;
      return;
    }
    const elRect = el.getBoundingClientRect();
    const visualRect = visual.getBoundingClientRect();
    /* rect 差值是视觉 px，scrollTop 是逻辑 px：≥1600 视口 .v2-page 有 zoom，
       直接相加会把目标滚过头 (zoom-1)×距离，图顶反而被裁。 */
    const pageZoom = resolveVisualScale(el) || 1;
    const visualTop = (visualRect.top - elRect.top) / pageZoom + el.scrollTop;
    el.scrollTop = Math.max(0, Math.min(visualTop - 8, el.scrollHeight - el.clientHeight));
    nearBottom.value = false;
  };
  await nextTick();
  pin();
  // Mermaid 可能在 320ms 后才把 SVG 高度撑开；高度变化会把刚算好的目标顶偏，再量一次。
  // globalThis 而非 window：900ms 定时器可能在 node 环境的挂载测试收尾后才 resolve，
  // window 直用会以游离 unhandled rejection 打红整轮 vitest（#495 实证）。
  await new Promise<void>((resolve) => globalThis.setTimeout(resolve, 900));
  pin();
}

function jumpToBottom() {
  scrollDown();
}

/* 窄屏课堂（#7）：检查点/快捷块是消息滚动区之后的 flex 兄弟，出现时会压缩滚动区，
   其下边界会把正在讲解的代码块拦腰截断、末行紧贴检查点卡上边框，得手动再滚一次才读全。
   用户本就贴着底读最新内容（被截断的那行就在视野底部 → nearBottom 为真）时，
   优先把最后一张教学结构图完整露出；没有结构图再按原逻辑钉底。 */
watch(checkpoint, (now, prev) => {
  if (now && !prev && nearBottom.value) void revealLastTeachingBlock();
});

/* ---------- 在途消息留痕（#6 流式中途刷新静默丢失） ----------
   教学回合把「用户消息 + 导师回复」一次性原子落库（commitTurnState 单事务，基线 = 快照
   消息条数）；而请求级 abortSignal 绑在 res.close 上（acp-context.middleware），流式中途
   刷新会 abort 底层 LLM 调用 → 回合在落库前被取消 → 刚发出的用户消息与本轮回复双双不在
   服务端历史里，界面也不留任何痕迹（静默丢失）。
   前端在发送时把这条「尚未确认送达」的消息写进 sessionStorage，重启时若服务端历史不含它，
   就恢复用户气泡并给出重发入口；确认送达（收到 final）即清除。
   选前端留痕而非后端「先落用户消息」：回合同样是运营基线写入（messagesBaseCount + revision
   CAS），拆成两段写会破坏基线不变量，风险远大于收益。 */
const INFLIGHT_KEY_PREFIX = 'wf.learn.inflight.';
interface InflightMarker { text: string; revision: number; ts: number; key?: string; imageCount?: number }
function markInflight(sessionId: string, text: string, revision: number, idempotencyKey: string, imageCount = 0) {
  try {
    sessionStorageSafe.setItem(INFLIGHT_KEY_PREFIX + sessionId, JSON.stringify({ text, revision, ts: Date.now(), key: idempotencyKey, imageCount } satisfies InflightMarker));
  } catch { /* 隐私模式/配额不足：留痕失败不阻断发送 */ }
}
function clearInflight(sessionId: string) {
  try { sessionStorageSafe.removeItem(INFLIGHT_KEY_PREFIX + sessionId); } catch { /* ignore */ }
}
function readInflight(sessionId: string): InflightMarker | null {
  try {
    const raw = sessionStorageSafe.getItem(INFLIGHT_KEY_PREFIX + sessionId);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as InflightMarker;
    return parsed && typeof parsed.text === 'string' ? parsed : null;
  } catch { return null; }
}

/* ---------- 启动 ---------- */
async function boot(opts?: { auto?: boolean }) {
  // 单飞：健康请求进行中忽略重复点击；已到 60s 卡死出口时允许重试，旧请求迟到结果由 runId 丢弃。
  if (bootInFlight && !initStuck.value) return;
  const runId = ++bootRunId;
  bootInFlight = true;
  if (!opts?.auto) bootRetryCount = 0;
  initRetrying.value = opts?.auto === true;
  cancelEvaluationRedirect();
  initing.value = true;
  initError.value = '';
  // 开课挂起计时：开场/上下文 LLM 实测可跑 50s+，20s 亮重试会被误点成并发 boot；
  // 放到 60s 再给「重新尝试」，弱网挂起仍有出口。
  initStuck.value = false;
  window.clearTimeout(initStuckTimer);
  initStuckTimer = window.setTimeout(() => { if (initing.value) initStuck.value = true; }, 60000);
  resumedNotice.value = false;
  assessTarget.value = null;
  confirmCheck.value = null;
  openingQuestion.value = '';
  openingMaterial.value = null;
  openingScene.value = null;
  openingSceneDone.value = false;
  sceneCollapsed.value = false;
  /* boot 是「重开这一屏」，必须自带全量重置：此前漏清契约/知识点/阶段条/板书与结算门禁，
     重开或切课时会残留上一局的「本节目标已达成」与旧阶段进度。 */
  msgs.value = [];
  quickReplies.value = [];
  postQuizReplies.value = [];
  knowledgePoints.value = [];
  lastTaughtPoint.value = '';
  lessonContract.value = null;
  lessonReport.value = null;
  exitTicket.value = null;
  branchInfo.value = null;
  lessonPhase.value = null;
  currentBoardState.value = null;
  boardOpen.value = false;
  settleBlock.value = null;
  supplementSearching.value = '';
  finishAction.value = null;
  wrapupText.value = '';
  finishStats.value = [];
  evaluationUrl.value = '';
  // 图片附件状态一并重置（同页重开课时，旧会话的待发图/坏图占位不该带进来）
  pendingImages.value = [];
  brokenImages.value = {};
  checkpoint.value = null;
  checkpointFeedback.value = '';
  checkpointPending.value = false;
  checkpointSubmitting.value = false;
  completed.value = false;
  // 重开/重试期间不能继续拿上一局的 session 驱动头部「完成本节」和 ⋯ 菜单
  session.value = null;
  finalizing.value = false;
  /* pathId 先用 query 兜底落一次（2026-11-03 锁课走查根因修复）：原先只在 startSessionByMode()
     之后才赋值，而「本节暂时开不了课」这条失败路径根本走不到那一行 —— 锁页的「返回路径详情」
     于是在 pathId 为空时退回列表页。失败路径也要知道自己在哪条路径上。 */
  pathId.value = (route.query.pathId as string) || '';
  try {
    const activeTaskId = taskId.value;
    // 任务详情与开课无数据依赖(仅回填标题/路径名),与 LLM 开场生成并行,
    // 省掉开课路径上一个串行 RTT;拿不到任务信息也能上课(原语义)
    const taskPromise = request
      .get(`/learning/tasks/${activeTaskId}`)
      .then((t) => unwrap<Record<string, any>>(t))
      .catch(() => null);
    // 开课请求本身可能等十几秒（LLM）。任务详情并行返回后立刻回填标题，
    // 准备卡就不必再用「本节课」占位——用户刚点的任务名当屏可见
    // （2026-10-08 用户侧走查 #66）。
    void taskPromise.then((task) => {
      if (!initing.value || !task) return;
      taskTitle.value = task?.title || task?.displayLabel || '';
      pathName.value = task?.pathTitle || task?.learningPathTitle || task?.learningPath?.title || '';
      updateStageProgress(task);
    });

    const s = (await startSessionByMode()) as unknown as Record<string, any>;
    // 60s 后用户点了「重新尝试」：旧请求迟到返回时不能再改 UI / 再触发 completed 跳转
    if (runId !== bootRunId) return;

    const task = await taskPromise;
    if (task) {
      taskTitle.value = task?.title || task?.displayLabel || '';
      pathName.value = task?.pathTitle || task?.learningPathTitle || task?.learningPath?.title || '';
      updateStageProgress(task);
    }
    /* pathId 取任务负载，query 兜底：任务负载偶发不带 learningPathId（旧路径/直进场），
       此时入口若带 ?pathId= （学习台 CTA）就靠它把「评估页 → 返回学习路径」接回详情页 */
    pathId.value = (route.query.pathId as string) || task?.learningPathId || task?.pathId || task?.learningPath?.id || '';
    if (s.mode === 'completed') {
      /* 延伸课明确请求了 extension，却回成 completed：不能静默 replace 回总结页
         （用户看到「继续练习点了没反应」）。给错误态 + 重新尝试，服务端下一轮会恢复已建会话。 */
      if (wantsExtension()) {
        throw new Error('延伸课还在准备中，请稍后重新尝试');
      }
      // P3：服务端已把上次「完成并结算」补结算完成（该任务已完成），直接进入学习反馈，不再新建课堂
      // pathId 透传不断：少了它，评估页的「返回学习路径」只能退回列表页（2026-09-25）
      router.replace({
        name: 'LearningEvaluationPage',
        params: { taskId: activeTaskId, sessionId: s.sessionId },
        query: pathId.value ? { pathId: pathId.value } : {},
      });
      return;
    }
    session.value = { sessionId: s.sessionId, revision: s.revision ?? 0 };
    // 开场景卡片数据（scene 驱动；resume/复习/重学/接续的结构化开场）
    const sceneRaw = s?.scene && typeof s.scene === 'object' ? s.scene : null;
    // 首课（first）不需要卡片：AI 真实开场白已足够，避免双重介绍
    openingScene.value = sceneRaw && sceneRaw.kind !== 'first' ? sceneRaw : null;
    openingSceneDone.value = !openingScene.value;
    // 重学卡不再在主舞台挂大蓝色「重新开始本节」：开课响应已经带开场白，
    // 学生看到按钮会以为不点不算开始，一点又起一轮（2026-11-26）。默认折叠成一行，
    // 需要时点「展开详情」再操作；其它场景保持原样（resume 的「从这继续」是必要入口）。
    sceneCollapsed.value = openingScene.value?.kind === 'relearn';
    const openingText = s.opening?.message || s.welcomeMessage;
    openingMaterial.value = s.opening?.material && typeof s.opening.material.text === 'string'
      ? { title: s.opening.material.title, text: s.opening.material.text }
      : null;
    if (s.mode === 'resumed') {
      // 恢复：不再 push 模板双气泡（"已恢复…我们继续"），由场景卡片承接；
      // 快选也由卡片主按钮承担，避免「卡片按钮 + 底部开场建议」两处重复
      quickReplies.value = [];
      openingQuestion.value = '';
    } else {
      // 新开课（含接续/重学/首课）：保留 AI 的真实教学开场白（承接上节/切入本节）
      if (openingText) pushMsg({ role: 'ai', text: openingText, time: nowTime() });
      // 摸底 question 只作面板上一行可选引导，**不再单独成气泡**（2026-12-07 开场割裂修复）：
      // 此前无动作选项时会把 question 再 push 成第二条 AI 消息，而提问往往已写在开场白正文里，
      // 第一屏就成了「两个老师接力」。后端已保证 message 自带开放问题时 question 为空；
      // 这里即使收到 question，也只在正文尚未包含它时补一行，绝不另起一条气泡。
      const qActions = (s.opening?.quickReplies || []).map((q: Record<string, any>) => q.text || q).filter(Boolean);
      if (s.opening?.question) {
        const questionText = String(s.opening.question);
        const alreadyInBody = String(openingText || '').replace(/\s+/g, '').includes(questionText.replace(/\s+/g, ''));
        if (!alreadyInBody) openingQuestion.value = questionText;
      }
      quickReplies.value = qActions;
    }
    if (Array.isArray(s.knowledgePoints) && s.knowledgePoints.length) {
      knowledgePoints.value = s.knowledgePoints;
    }
    // 课堂契约（2026-11-19）：开课响应带契约；恢复会话也带同一份
    if (s.lessonContract) lessonContract.value = s.lessonContract;
    if (s.lessonReport) lessonReport.value = s.lessonReport;
    if (typeof s.activeHypothetical === 'boolean') hypotheticalActive.value = s.activeHypothetical;
    // 会话来源提示：恢复上次课堂 / 已学完重开（避免「从头开始」困惑）
    if (s.mode === 'resumed') {
      // 恢复上下文：回填历史对话与待处理检查点，避免刷新后课堂记忆断裂
      try {
        const detail = await aiTeachingAPI.getSessionDetail(s.sessionId);
        if (detail) {
          let restoredCount = 0;
          if (Array.isArray(detail.messages)) {
            // 主对话历史（user/assistant 非 peer 标记）
            const restored = detail.messages
              .filter((m) => (m.role === 'user' || m.role === 'assistant') && !m.peer)
              .map((m) => pushMsg({
                role: m.role === 'user' ? 'user' : 'ai',
                text: String(m.content || ''),
                // 用后端时间戳（2026-10-31 走查 P1-2）：此前一律 nowTime()，刷新一次全部历史
                // 消息都变成刷新那一刻的钟点，几条消息之间的真实间隔被抹平
                time: formatMsgTime(m.timestamp),
                ...(Array.isArray(m.images) && m.images.length ? { images: m.images } : {}),
                ...(Array.isArray(m.diagrams) && m.diagrams.length ? { diagrams: m.diagrams } : {}),
                ...(Array.isArray(m.figures) && m.figures.length ? { figures: m.figures } : {}),
                ...(m.supplementaryMaterial?.materialId ? { supplement: { ...m.supplementaryMaterial, excerpt: m.supplementaryMaterial.excerpt ?? '' } } : {}),
              }));
            restoredCount = restored.length;
            /* 学员还没开口（历史里只有老师的开场白）时不贴底、停在顶部：续课 / 刷新后滚动区
               若比开场白矮（手机横屏只剩 ~140px），贴底会把第一段话的开头藏到折线以上，
               学员从句子中间读起（2026-12-03 多分辨率走查 P1-3）。有过对话仍贴底看最新一句。 */
            if (restored.some((m) => m.role === 'user')) scrollDown();
            /* 开场引导的恢复对位（2026-11-02）：question/quickReplies 是面板上方那行的原料，
               落库时与开场白分开存（见后端 messages[0].analysis）。只有当学习者还没开口
               （历史里只有那条开场白）时才摆回面板——与直播时的形态逐字一致；
               已经上过课再刷新，动作选项不该重新冒出来。 */
            const nonPeerMessages = detail.messages.filter(
              (m) => (m.role === 'user' || m.role === 'assistant') && !m.peer,
            );
            const firstAssistantAnalysis = nonPeerMessages.find((m) => m.role === 'assistant')
              ?.analysis as Record<string, any> | undefined;
            const restoredMaterial = firstAssistantAnalysis?.openingMaterial;
            openingMaterial.value = restoredMaterial && typeof restoredMaterial.text === 'string'
              ? { title: restoredMaterial.title, text: restoredMaterial.text }
              : null;
            const openingAnalysis = nonPeerMessages.length === 1 && nonPeerMessages[0].role === 'assistant'
              ? (nonPeerMessages[0].analysis as Record<string, any> | undefined)
              : undefined;
            const restoredReplies = (openingAnalysis?.quickReplies || [])
              .map((q: Record<string, any> | string) => (typeof q === 'string' ? q : q?.text))
              .filter(Boolean);
            if (restoredReplies.length) quickReplies.value = restoredReplies;
            if (openingAnalysis?.question) {
              // 与直播同口径（2026-12-07）：question 只进面板，不成第二条气泡；
              // 开场白正文已经包含同一句时不再重复显示。
              const restoredQuestion = String(openingAnalysis.question);
              const firstAssistantText = String(nonPeerMessages.find((m) => m.role === 'assistant')?.content || '');
              const alreadyInBody = firstAssistantText.replace(/\s+/g, '').includes(restoredQuestion.replace(/\s+/g, ''));
              if (!alreadyInBody) openingQuestion.value = restoredQuestion;
            }
            // 伴学历史回填进伴学浮窗（刷新后不丢失）：
            // ① 主动伴学 = peer 标记消息；② 自动触发伴学 = assistant 消息内嵌的 peerMessage
            const peerRestored: Array<{ role: 'me' | 'peer'; text: string; strategy: string | null }> = [];
            for (const m of detail.messages) {
              if (m.peer) {
                peerRestored.push({
                  role: m.role === 'user' ? 'me' : 'peer',
                  text: String(m.content || ''),
                  strategy: m.role === 'assistant' ? m.peerStrategy || null : null,
                });
              } else if (m.role === 'assistant' && m.peerTriggered && m.peerMessage) {
                peerRestored.push({
                  role: 'peer',
                  text: String(m.peerMessage),
                  strategy: m.peerStrategy || null,
                });
              }
            }
            restorePeerHistory(peerRestored);
          }
          // 在途消息恢复（#6）：发送后中途刷新 → 回合在落库前被 abort 取消，服务端历史里
          // 既没有用户消息也没有回复。若留痕仍在且历史不含它，则恢复用户气泡 + 失败提示
          // （附「重试」重发入口），把「静默丢失」变成可感知、可重发；若历史已含该条
          // （刷新落在提交之后）则清除留痕，不重复渲染。
          const inflight = readInflight(s.sessionId);
          if (inflight) {
            const hasText = inflight.text.trim().length > 0;
            const landed = hasText
              ? (Array.isArray(detail.messages)
                  && detail.messages.some((m) => m.role === 'user' && String(m.content || '') === inflight.text))
              : false;
            if (landed) {
              clearInflight(s.sessionId);
            } else if (!hasText && (inflight.imageCount || 0) > 0) {
              clearInflight(s.sessionId);
              pushMsg({
                role: 'ai',
                text: '刚才发送的图片没有送达，请重新选择图片发送。',
                time: nowTime(),
              });
            } else {
              lastUserText = inflight.text;
              // 沿用刷新前的幂等键：服务端若已提交，重试只重放结果；未提交则正常重跑。
              lastSendKey = inflight.key || null;
              lastSendKeyText = inflight.text;
              pushMsg({ role: 'user', text: inflight.text, time: nowTime() });
              pushMsg({
                role: 'ai',
                text: '这条消息没有送达，点「重试」可以重新发送。',
                time: nowTime(),
                failed: true,
              });
            }
          }
          // 恢复提示分级（2026-10-09 用户反馈：刷新/几分钟内重进也弹三选一大卡是纯摩擦）：
          // 短中断（<30min）意图无歧义就是继续——不弹大卡，静默恢复历史走细条幅（附「接着讲」，
          // 不自动触发续讲回合：用户可能只是看看，自动开讲费 token 且可能打断节奏）；
          // 长回归（≥30min）才出重定向卡，recap 那时才有真实价值。取不到最后消息时间时
          // 保持原行为（出卡），不做猜测。
          if (openingScene.value && restoredCount > 0 && Array.isArray(detail.messages)) {
            const RESUME_SILENT_GAP_MS = 30 * 60 * 1000;
            const lastMsg = [...detail.messages].reverse().find((m) => m?.timestamp);
            const gapMs = lastMsg ? Date.now() - new Date(String(lastMsg.timestamp)).getTime() : NaN;
            if (Number.isFinite(gapMs) && gapMs >= 0 && gapMs < RESUME_SILENT_GAP_MS) {
              openingScene.value = null;
            }
          }
          // 有可续历史才显示恢复横幅（附「接着讲」与「重新开始」出口）；全新无历史则不必打扰。
          // 大卡在场时横幅仍让位（长回归场景卡片已含恢复信息与重新开始出口），避免重复提示
          resumedNotice.value = restoredCount > 0 && !openingScene.value;
          if (detail.pendingCheckpoint) {
            checkpoint.value = detail.pendingCheckpoint;
            checkpointFeedback.value = '';
            selectedOptions.value = [];
            answerText.value = '';
            checkpointSubmitting.value = false;
          }
          if (Array.isArray(detail.knowledgePoints) && detail.knowledgePoints.length) {
            knowledgePoints.value = detail.knowledgePoints;
          }
          /* 恢复会话的契约口径（2026-11-20 用户实测）：resumed 响应不一定带
             lessonContract/lessonReport，但 teachingState.sessionArtifacts 里一直有。
             不补这一步，刷新后前端只看到 4/4 就摆「完成本节」，点下去必被
             后端契约门 409 拒绝（课末终检未过）。 */
          const artifacts = (detail.state?.sessionArtifacts || {}) as Record<string, any>;
          if (artifacts.lessonContract) lessonContract.value = artifacts.lessonContract;
          if (artifacts.lessonReport) lessonReport.value = artifacts.lessonReport;
          if (typeof artifacts.activeHypothetical === 'boolean') hypotheticalActive.value = artifacts.activeHypothetical;
          if (artifacts.exitTicket) exitTicket.value = artifacts.exitTicket;
          const bs = artifacts.branchState || (detail.state as Record<string, any> | undefined)?.branchState;
          if (bs && typeof bs === 'object') {
            branchInfo.value = {
              kind: String(bs.active ? 'branch' : 'main'),
              need: '',
              active: bs.active ?? null,
              remaining: Math.max(0, Number(bs.budget || 0) - Number(bs.turnsUsed || 0)),
              parkingLot: Array.isArray(bs.parkingLot) ? bs.parkingLot : [],
            };
          } else if (artifacts.lessonReport?.parkingLot) {
            branchInfo.value = {
              kind: artifacts.lessonReport.branch?.active ? 'branch' : 'main',
              need: '',
              active: artifacts.lessonReport.branch?.active ?? null,
              remaining: 0,
              parkingLot: artifacts.lessonReport.parkingLot,
            };
          }
          // 课堂阶段（课堂阶段协议）：阶段状态持久化在 teachingState.lessonPhase，刷新后据此还原顶部阶段条
          lessonPhase.value = phaseFromTeachingState(detail.state?.lessonPhase);
          /* 收束卡恢复（2026-12-10 真人走查）：卡片出现时刷新，回合响应丢了但
             teachingState.closureProposal 已持久化——不还原就会既不显示卡、又无法确认结算。 */
          const restoredClosure = (detail.state as Record<string, any> | undefined)?.closureProposal as TeachingClosureProposal | null | undefined;
          if (
            restoredClosure
            && (detail.state as Record<string, any> | undefined)?.completionCandidate === true
            && !completed.value
            && restoredClosure.revision !== closureDeclinedRevision.value
          ) {
            closureProposal.value = restoredClosure;
          }
          if (detail.board !== undefined) currentBoardState.value = boardPayloadToFigure(detail.board);
          session.value.revision = typeof detail.revision === 'number' ? detail.revision : session.value.revision;
        }
      } catch { /* 历史回填失败不阻断上课 */ }
    } else if (s.mode === 'new') {
      aiTeachingAPI.getLatestTaskEvaluation(taskId.value)
        .then((latest) => {
          if (latest?.sessionId) toast.info('本课已学过，本次将重新开始');
        })
        .catch(() => {});
    }
    finishInit();
  } catch (e: any) {
    if (runId !== bootRunId) return;
    const code = String(e?.response?.data?.error?.code || e?.response?.data?.error || e?.code || '');
    const busy = e?.response?.status === 409 || code.includes('TEACHING_SESSION_BUSY');
    // 409 BUSY 是可续跑的内部冲突：后台正在启动/结束上一轮，退避后自动重开，不把用户丢到错误页。
    if (busy && bootRetryCount < BUSY_RETRY_LIMIT) {
      bootRetryCount += 1;
      initRetrying.value = true;
      initError.value = '';
      window.clearTimeout(initStuckTimer);
      const delay = Math.min(BUSY_RETRY_MAX_MS, BUSY_RETRY_BASE_MS * bootRetryCount);
      window.setTimeout(() => { void boot({ auto: true }); }, delay);
      return;
    }
    initRetrying.value = false;
    initError.value = e?.message || e?.response?.data?.error?.message || '开课失败，请重试';
    finishInit();
  } finally {
    // 只有最新一次 boot 有权释放单飞锁；旧请求迟到时不能把新请求的锁清掉
    if (runId === bootRunId) bootInFlight = false;
  }
}

/* ---------- 对话 ---------- */
let lastUserText = '';
/** 上一次逻辑发送随文的图片（视觉通道）：手动「重试」时沿用，失败重发不丢图 */
let lastUserImages: TeachingMessageImage[] = [];
/** 上一次逻辑发送的幂等键：手动「重试」同一文本时复用它（同 key = 服务端重放）。 */
let lastSendKey: string | null = null;
let lastSendKeyText = '';
/** 幂等键签发时的课堂 revision：revision 变了说明请求体（含 expectedRevision）已不同，
    复用旧 key 会被服务端判成「同一 key 用于不同请求」而永久 409，此时必须换新 key。 */
let lastSendKeyRevision: number | null = null;
/** 流式发送中的 AbortController：离页/卸载时中止，触发后端 res close 止损上游生成 */
let streamAbort: AbortController | null = null;
/** 用户点了停止（或看门狗中止）：用于区分「主动取消」与「传输失败」，前者绝不回退/重试 */
let stopRequested = false;
/** 本轮被停滞看门狗判死：展示「超时」而不是普通的「失败」 */
let turnTimedOut = false;
/** 停滞判死阈值：流式与回退阶段都算，收到任意 delta/restart/心跳会重置（#128：心跳续命后，
 *  JSON 输出的健康慢回合不再被 90s 误杀；真正无任何传输活动的死流仍在 90s 出局） */
const SEND_STALL_TIMEOUT_MS = 90_000;
/** 单次尝试总闸：心跳只证明传输活着、不证明有进展。若任务在服务端永挂（心跳持续、无 final），
 *  总闸保证 UI 最终给出超时出口而不是无限等待 */
const SEND_TOTAL_TIMEOUT_MS = 300_000;
/** 自动重发次数（仅传输层/5xx/429） */
const SEND_MAX_AUTO_RETRIES = 2;
/** 流失败后的非流式回退超时：旧实现沿用 300s，停止键在中止不了它，等于把卡死延长到 5 分钟 */
const SEND_FALLBACK_TIMEOUT_MS = 90_000;
/**
 * 流式内容气泡下标（-1 = 尚无气泡）：
 * teaching-turn 为 JSON 输出无 delta，期间仅显示 typing 指示器；首个 delta 到达时才建气泡，
 * 避免「空气泡 + typing 指示器」双气泡。
 */
const streamingBubbleIndex = ref(-1);
/** 同轮补充材料进度（2026-11-23）：编排层 progress 事件带来的查阅主题，final/失败即清；
 *  非空时 turnstate 状态行显示「正在查阅外部资料：xxx…」 */
const supplementSearching = ref('');

/** 来源卡发布时间展示（切口④）：只取年月日；空值不渲染（抓取时间不冒充发布时间） */
function supplementPublishedLabel(iso: string): string {
  const at = Date.parse(String(iso || ''));
  return Number.isFinite(at) ? new Date(at).toLocaleDateString('zh-CN') : '';
}

/** 最后一条 AI 消息的下标：「再回答一次」入口只对它开放——追加语义下保留旧答案，
 *  只把对应问题作为新一轮发送；历史中段的消息不开放（避免新回答接到错误位置） */
const lastAiIndex = computed(() => {
  for (let i = msgs.value.length - 1; i >= 0; i--) {
    if (msgs.value[i].role === 'ai') return i;
  }
  return -1;
});
const {
  hoveredMsgId, onBubbleEnter, onBubbleLeave, copyMessage, sendMessageFeedback,
  editingMsgId, editingText, canEditMessage, startEdit, cancelEdit, saveEdit, regenerateMessage
} = useMessageActions({ msgs, typing, completed, session, doSend })

/** 向服务端向前同步 revision（尽力而为）：中止流式生成后，服务端可能已消费该回合并 +1，
 *  本地 revision 落后。doSend 撞 TEACHING_SESSION_STALE 有自愈重发，但 finalize
 *  （finalizeSessionReliably）没有 STALE 自愈——必须在结算前主动拉一次权威 revision。 */
async function syncRevisionFromServer(): Promise<void> {
  if (!session.value) return;
  try {
    const detail = await aiTeachingAPI.getSessionDetail(session.value.sessionId);
    if (detail && Number.isInteger(detail.revision) && session.value) {
      session.value.revision = detail.revision;
    }
  } catch { /* 拉取失败沿用本地值，由后端返回明确错误 */ }
}

/**
 * 以数据库为准的对账（2026-12-01）：回合/开场可能在后台已经落库，但流在 final 前断开、
 * 或被 409 BUSY/看门狗提前判失败，前端于是停在“停止生成/失败”。这里重新拉详情：
 * 服务端消息确实多出 assistant 回复时，直接重建消息区并前移 revision，而不是让用户刷新。
 */
async function reconcileFromServer(): Promise<boolean> {
  const s = session.value;
  if (!s) return false;
  try {
    const detail = await aiTeachingAPI.getSessionDetail(s.sessionId);
    if (!detail || !Array.isArray(detail.messages)) return false;
    const serverMsgs = detail.messages.filter(
      (m: Record<string, any>) => (m.role === 'user' || m.role === 'assistant') && !m.peer,
    );
    const nextRev = Number(detail.revision);
    if (!Number.isFinite(nextRev)) return false;
    if (serverMsgs.length <= msgs.value.length) {
      // 没有新回复：只把 revision 追上（可能只是暂停/恢复推进），不重绘已有消息
      if (nextRev > s.revision) s.revision = nextRev;
      return false;
    }
    msgs.value = [];
    for (const m of serverMsgs) {
      pushMsg({
        role: m.role === 'user' ? 'user' : 'ai',
        text: String(m.content || ''),
        time: formatMsgTime(m.timestamp),
        ...(Array.isArray(m.images) && m.images.length ? { images: m.images } : {}),
        ...(Array.isArray(m.diagrams) && m.diagrams.length ? { diagrams: m.diagrams } : {}),
        ...(Array.isArray(m.figures) && m.figures.length ? { figures: m.figures } : {}),
      });
    }
    s.revision = nextRev;
    if (detail.pendingCheckpoint) {
      checkpoint.value = detail.pendingCheckpoint;
      checkpointFeedback.value = '';
      selectedOptions.value = [];
      answerText.value = '';
      checkpointSubmitting.value = false;
    } else {
      checkpoint.value = null;
    }
    if (Array.isArray(detail.knowledgePoints) && detail.knowledgePoints.length) {
      knowledgePoints.value = detail.knowledgePoints;
    }
    clearInflight(s.sessionId);
    typing.value = false;
    streamingBubbleIndex.value = -1;
    scrollDown();
    return true;
  } catch {
    return false;
  }
}

function stopGeneration() {
  stopRequested = true;
  const hadActive = !!streamAbort;
  /* 半截气泡打标（2026-12-05 课堂走查 P0）：学生点「停止」时流里已经写出了一段，
     这段回复是人为截断的。标成 incomplete 之后，「从这继续」才会走「原地覆盖重生成」
     而不是把它当成老师说完的话、在后面再叠一条。 */
  let gotText = false;
  if (streamingBubbleIndex.value >= 0) {
    const m = msgs.value[streamingBubbleIndex.value];
    if (m?.role === 'ai' && String(m.text || '').trim()) {
      m.incomplete = true;
      gotText = true;
    }
  }
  streamAbort?.abort();
  streamAbort = null;
  // 没有在途请求但 UI 仍卡在「停止生成」（历史挂起态）：直接复位，否则用户只能刷新
  if (!hadActive && typing.value) {
    streamingBubbleIndex.value = -1;
    typing.value = false;
  }
  /* 一个字都没等到就停止：此前聊天流只剩一条用户消息，既没有失败提示、也没有重试入口，
     用户只能改口重打。补一条可重试的失败气泡，与真正的失败分支同一套恢复方式。 */
  if (hadActive && typing.value && !gotText) {
    pushMsg({ role: 'ai', text: '已停止生成', time: nowTime(), failed: true });
  }
  // 中止后立即向前同步：用户「停止 → 完成并结算」是常见路径，不等下一步才补
  void syncRevisionFromServer();
}

async function send(e?: unknown) {
  // IME 组合期守卫：拼音选词回车不发送
  const ke = e as KeyboardEvent | undefined;
  if (ke && (ke.isComposing || ke.keyCode === 229)) return;
  postQuizReplies.value = []; // 用户主动输入即接管续接
  const t = input.value.trim();
  // 图片随文字一起走（视觉通道）：只发图不打字也放行（message 传空字符串，契约允许）
  const imgs: TeachingMessageImage[] = pendingImages.value.map((p) => ({ url: p.url }));
  // 完课后输入即锁：完成候选轮教师常带一个收尾追问，若放行发送，回答会打给已终态化的会话
  // （服务端拒绝、消息不入库、误报失败，且陈旧重试会重复推送同一条用户消息）。
  // 结算中（finalizing）同样锁：finalize 含自动关课+wrapup，期间放行会打出面板后的幽灵教师回合。
  if ((!t && !imgs.length) || typing.value || checkpointPending.value || !session.value || completed.value || finalizing.value) return;
  if (checkpoint.value && !checkpointPassed.value) checkpointWalkedPast.value = true;
  input.value = '';
  // 待发 chips 即刻清空：图片已移交 doSend（气泡侧乐观渲染），失败由「重试」沿用同一份图
  pendingImages.value = [];
  assessTarget.value = null; // 用户已表态/新回合开始，快选确认清除
  confirmCheck.value = null;
  collapseOpeningScene();
  await doSend(t, true, false, undefined, imgs);
}

async function sendDirect(text: string) {
  if (typing.value || !session.value || completed.value || finalizing.value) return;
  if (checkpoint.value && !checkpointPassed.value) checkpointWalkedPast.value = true;
  postQuizReplies.value = []; // 点续接动作即接管
  assessTarget.value = null; // 点击快选确认/开场建议即表态，清除待确认
  collapseOpeningScene();
  await doSend(replySendText(text));
}

/**
 * 发送一回合（流式优先 + 传输失败回退非流式）。抽出来是为了让外层做自动重试与看门狗：
 * 回退请求也持有自己的 AbortController，用户点「停止」能真正中止它（#111：旧实现
 * 在回退阶段 streamAbort 已置空，停止键点了没有任何效果，typing 永久为 true）。
 */
async function sendTurnOnce(
  text: string,
  onActivity: () => void,
  idempotencyKey: string,
  images: TeachingMessageImage[] = []
): Promise<Record<string, any>> {
  if (!session.value) throw Object.assign(new Error('会话不存在'), { cancelled: true });
  try {
    streamAbort = new AbortController();
    const streamCtrl = streamAbort;
    const result = await aiTeachingAPI.streamSendMessage(session.value.sessionId, text, session.value.revision, {
      signal: streamCtrl.signal,
      idempotencyKey,
      // 视觉通道：随消息发给老师的图片（压缩后的 data URL）；为空不携带，body 与旧契约一致
      ...(images.length ? { images } : {}),
      // 服务端心跳注释行也喂看门狗：JSON 输出的健康慢回合（无 delta 但连接活着）不再被误杀
      onActivity: () => onActivity(),
      onDelta: (delta) => {
        // 空文本 delta 不算可见进展：不建气泡、不喂看门狗（#111——若链路上出现空 delta，
        // 喂狗会让「90s 无可见进展即中止」的判定永远不触发，发送键就一直卡在停止生成）。
        if (!delta) return;
        onActivity();
        // 首个 delta 到达时才建 AI 气泡，避免 JSON 输出（无 delta）产生空气泡
        let m = streamingBubbleIndex.value >= 0 ? msgs.value[streamingBubbleIndex.value] : undefined;
        if (!m || m.role !== 'ai') {
          pushMsg({ role: 'ai', text: '', time: nowTime() });
          streamingBubbleIndex.value = msgs.value.length - 1;
          m = msgs.value[streamingBubbleIndex.value];
        }
        if (m) {
          m.text += delta;
          // 仅贴底时自动跟随（用户上翻看旧内容时不打断）
          if (nearBottom.value) void scrollDown();
        }
      },
      onRestart: () => {
        onActivity();
        const m = streamingBubbleIndex.value >= 0 ? msgs.value[streamingBubbleIndex.value] : undefined;
        if (m?.role === 'ai') m.text = '';
      },
      onProgress: (stage, topic) => {
        // 编排层进度（2026-11-23）：searching/fusing=补充材料在查；reading-link=读学生贴的链接。
        // final 到达或回合失败时由下方清空
        onActivity();
        if (stage === 'searching' || stage === 'fusing') supplementSearching.value = topic;
        else if (stage === 'reading-link') supplementSearching.value = '你发来的链接';
      },
    }) as unknown as Record<string, any>;
    supplementSearching.value = '';
    return result;
  } catch (streamError) {
    supplementSearching.value = '';
    // 用户停止 / 看门狗中止：不再走回退（否则会把「已取消」变成一次新请求）
    if (stopRequested || (streamError as { cancelled?: boolean })?.cancelled) {
      throw Object.assign(new Error('已停止'), { cancelled: true });
    }
    // 传输层失败且未收到任何内容：安全回退非流式；业务失败或已收到部分内容交给外层
    if (!(streamError as { transport?: boolean })?.transport) throw streamError;
    if (streamingBubbleIndex.value >= 0) msgs.value.splice(streamingBubbleIndex.value, 1);
    streamingBubbleIndex.value = -1;
    // 回退请求单独持控制器：停止键在回退阶段也必须有效
    streamAbort = new AbortController();
    const fallbackCtrl = streamAbort;
    return await aiTeachingAPI.sendMessage(session.value.sessionId, text, session.value.revision, {
      timeout: SEND_FALLBACK_TIMEOUT_MS,
      signal: fallbackCtrl.signal,
      idempotencyKey,
      ...(images.length ? { images } : {}),
    }) as unknown as Record<string, any>;
  } finally {
    streamAbort = null;
  }
}

async function doSend(text: string, allowStaleRetry = true, skipUserPush = false, retryKey?: string, images: TeachingMessageImage[] = []): Promise<boolean> {
  if (!session.value) return false;
  /* 学员真的推进了一轮 → 恢复横幅的使命结束（2026-11-03 心理课走查实锤）：
     横幅此前只在「输入框有字」（watch(input)）和「勾选小测选项」时收起，而真人常用
     「点快选」推进——那条路走 sendDirect → 这里，没人清，于是答完多轮它仍挂在聊天区顶部，
     与正在推进的内容长期并列。这里是所有发送路径的唯一漏斗，挂在这里一处即全覆盖。 */
  resumedNotice.value = false;
  lastUserText = text;
  // 随文图片（视觉通道）：手动「重试」同一文本时沿用，保证失败重发不丢图
  lastUserImages = images;
  // 同一逻辑发送的所有重试共用一个幂等键（自动退避 / 流式→非流式回退 / 刷新后手动重试）。
  // 丢失响应后的重发因此只会重放服务端已提交的结果，不会重复追加用户消息。
  // 发送新消息或重试前清掉残留的失败占位气泡，避免旧的红色「重试」按钮一直挂在历史消息中间
  msgs.value = msgs.value.filter((m) => !m.failed);
  const sendKey = retryKey || createTeachingIdempotencyKey('msg');
  lastSendKey = sendKey;
  lastSendKeyText = text;
  lastSendKeyRevision = session.value.revision;
  if (!skipUserPush) pushMsg({ role: 'user', text, time: nowTime(), ...(images.length ? { images } : {}) });
  // 发送即留痕（未确认送达）：中途刷新时据此恢复气泡/给重发入口（见 markInflight 注释）
  markInflight(session.value.sessionId, text, session.value.revision, sendKey, images.length);
  quickReplies.value = [];
  openingQuestion.value = '';
  confirmCheck.value = null;
  assessTarget.value = null;
  typing.value = true;
  stopRequested = false;
  scrollDown();
  let autoRetries = 0;
  try {
    let r: Record<string, any> | null = null;
    for (let attempt = 0; attempt <= SEND_MAX_AUTO_RETRIES; attempt += 1) {
      if (attempt > 0) {
        // 退避 0.8s → 2s；等待期间仍可点「停止」
        await new Promise((resolve) => window.setTimeout(resolve, attempt === 1 ? 800 : 2000));
        if (stopRequested || !session.value) return false;
      }
      // 停滞看门狗：流式与回退阶段都算——收到任意 delta/restart/心跳注释行会重置。
      // 90s 无任何传输活动即中止，避免 typing 永久为 true（#111/#113）；心跳续命后
      // 健康慢回合不再被误杀（#128），永挂任务由下方总闸兜底。
      let watchdog = 0;
      const armWatchdog = () => {
        if (watchdog) window.clearTimeout(watchdog);
        watchdog = window.setTimeout(() => {
          turnTimedOut = true;
          stopRequested = true;
          streamAbort?.abort();
          streamAbort = null;
        }, SEND_STALL_TIMEOUT_MS);
      };
      armWatchdog();
      const deadline = window.setTimeout(() => {
        turnTimedOut = true;
        stopRequested = true;
        streamAbort?.abort();
        streamAbort = null;
      }, SEND_TOTAL_TIMEOUT_MS);
      try {
        r = await sendTurnOnce(text, armWatchdog, sendKey, images);
      } catch (err) {
        if (turnTimedOut) throw Object.assign(new Error('回复超时'), { turnTimedOut: true });
        if (stopRequested || (err as { cancelled?: boolean })?.cancelled) throw err;
        if (attempt < SEND_MAX_AUTO_RETRIES && isAutoRetryableSendError(err)) {
          autoRetries += 1;
          if (streamingBubbleIndex.value >= 0) {
            msgs.value.splice(streamingBubbleIndex.value, 1);
            streamingBubbleIndex.value = -1;
          }
          continue;
        }
        throw err;
      } finally {
        if (watchdog) window.clearTimeout(watchdog);
        window.clearTimeout(deadline);
      }
      break;
    }
    if (!r) throw new Error('发送失败');
    session.value.revision = r.revision ?? session.value.revision + 1;
    // 收到 final 即代表服务端已原子落库本轮用户消息（commitTurnState 在 final 前完成）
    // → 送达确认，清除在途留痕，避免下次刷新误报未送达。
    clearInflight(session.value.sessionId);
    const aiMsg = streamingBubbleIndex.value >= 0 ? msgs.value[streamingBubbleIndex.value] : undefined;
    await applyTurnResult(r, aiMsg);
    // 本轮回复已送达：老师末问的结算门禁已回应，常驻提示撤掉（否则用户会以为还没回应）
    if (settleBlock.value?.action === 'composer') settleBlock.value = null;
    return true;
  } catch (e) {
    // 离页/用户停止：静默丢弃，不重发也不展示失败气泡
    if ((e as { cancelled?: boolean })?.cancelled || stopRequested && !turnTimedOut) return false;
    // 流式气泡可能已有部分内容：移除后展示统一失败气泡
    if (streamingBubbleIndex.value >= 0) msgs.value.splice(streamingBubbleIndex.value, 1);
    const raw = e as any;
    const status = Number(raw?.response?.status || 0);
    /* 后台先落库、前端先失败（流断开/看门狗/409 BUSY）：先按数据库对账。
       对上了就重建消息区，不再让用户看到“失败”再自己刷新。 */
    if (!stopRequested || turnTimedOut) {
      if (status === 409) await new Promise((resolve) => window.setTimeout(resolve, 1500));
      if (await reconcileFromServer()) {
        toast.info('已同步最新回复');
        return true;
      }
    }
    if ((e as { turnTimedOut?: boolean })?.turnTimedOut) {
      // 超时中止后清空旧幂等键：用户点「重试」时按新请求重发，与手动重发保持同一逻辑
      lastSendKey = null;
      pushMsg({ role: 'ai', text: '回复超时，已停止等待。你可以点重试或直接继续输入。', time: nowTime(), failed: true });
      return false;
    }
    // 陈旧 revision（多标签页/刷新竞态）：同步最新 revision 后重发一次，避免重试死循环
    const staleCode = raw?.response?.data?.error?.code || raw?.response?.data?.error || raw?.code || '';
    if (String(staleCode).includes('TEACHING_SESSION_STALE') && session.value && allowStaleRetry) {
      try {
        const fresh = (await startSessionByMode()) as unknown as Record<string, any>;
        if (typeof fresh?.revision === 'number') session.value.revision = fresh.revision;
      } catch { /* 同步失败则直接展示失败气泡 */ }
      // 重发不再重复推送用户气泡：首轮已经乐观渲染过，再推一次就是两条同样的「你」
      return await doSend(text, false, true, undefined, images);
    }
    // 服务端明确拒绝（4xx，如图片超限/格式不符 400）：带上原文，用户知道该删图还是改字
    const serverMsg = String(raw?.response?.data?.error?.message || '').trim();
    // 服务端已明确返回失败时清空旧幂等键，保证点红色「重试」与手动重发行为完全一致（不复放失败状态）
    lastSendKey = null;
    pushMsg({
      role: 'ai',
      text: serverMsg
        ? `这条消息没有发出去：${serverMsg}`
        : autoRetries > 0 ? `这次回复失败了（已自动重试 ${autoRetries} 次）。` : '这次回复失败了。',
      time: nowTime(),
      failed: true,
    });
    return false;
  } finally {
    streamingBubbleIndex.value = -1;
    typing.value = false;
    turnTimedOut = false;
    scrollDown();
  }
}

let hypotheticalRefreshTimers: Array<ReturnType<typeof setTimeout>> = [];
/**
 * 假设态是回合后异步判定的：本轮响应里还没有（T2 命中、T3 才随载荷带）。
 * 回合结束后补两次短延迟拉取，只读 state.activeHypothetical；失败静默、不打断课堂。
 */
function scheduleHypotheticalRefresh() {
  hypotheticalRefreshTimers.forEach((timer) => clearTimeout(timer));
  hypotheticalRefreshTimers = [];
  const sessionId = session.value?.sessionId;
  if (!sessionId) return;
  const check = async () => {
    try {
      const detail = await aiTeachingAPI.getSessionDetail(sessionId);
      const active = (detail as any)?.state?.activeHypothetical?.active;
      if (typeof active === 'boolean') hypotheticalActive.value = active;
    } catch {
      /* 概率性状态条：失败保持当前值 */
    }
  };
  hypotheticalRefreshTimers = [2500, 9000].map((delay) => setTimeout(() => { void check(); }, delay));
}

/**
 * 应用一轮教学回合的完整返回（AI 气泡定型 + 卡点 chip + 伴学 + 知识看板 + 确认动作组 + 检查点 + 收束）。
 * doSend 与 continueFromScene（恢复续讲）共用，保证两条通道行为一致。
 */
async function applyTurnResult(r: Record<string, any>, aiMsg?: { role: string; text: string; confusion?: unknown[] } | undefined) {  // 导师回复（附带本轮捕获到的卡点，作为气泡下方的依据 chip）
  // 口径（2026-11-01 走查修复）：只有**有原话证据**的卡点才上 chip。`confusionPoints` 是软通道，
  // 模型可自由给出且无证据要求（实测 51.9% 的回合都有，chip 出现在 32.7% 的回合）——学生会觉得
  // 老师每句话都在「挖卡点」。`confusionEvidenced` 由后端按硬通道（misconceptions 的 evidence
  // 能逐字定位到学生原话）算出；软通道数据仍随 analysis 下发，供遥测与复盘，只是不进 chip。
  const confusion = r.analysis?.confusionEvidenced === true && Array.isArray(r.analysis?.confusionPoints)
    ? r.analysis.confusionPoints.map((p: unknown) => String(p || '').trim()).filter(Boolean).slice(0, 2)
    : [];
  if (aiMsg?.role === 'ai') {
    aiMsg.text = r.aiResponse || aiMsg.text;
    aiMsg.confusion = confusion;
    if (Array.isArray(r.images) && r.images.length) (aiMsg as ChatMsg).images = r.images;
    if (Array.isArray(r.diagrams) && r.diagrams.length) (aiMsg as ChatMsg).diagrams = r.diagrams;
    if (Array.isArray(r.figures) && r.figures.length) (aiMsg as ChatMsg).figures = r.figures;
    // 教师补充材料卡片（批次 E）：承诺的"下轮补充"在本轮送达
    if (r.supplementaryMaterial?.materialId) (aiMsg as ChatMsg).supplement = r.supplementaryMaterial;
  } else if (r.aiResponse) {
    pushMsg({ role: 'ai', text: r.aiResponse, time: nowTime(), confusion, ...(Array.isArray(r.images) && r.images.length ? { images: r.images } : {}), ...(Array.isArray(r.diagrams) && r.diagrams.length ? { diagrams: r.diagrams } : {}), ...(Array.isArray(r.figures) && r.figures.length ? { figures: r.figures } : {}), ...(r.supplementaryMaterial ? { supplement: r.supplementaryMaterial } : {}) });
  }
  // 兜底：AI 全程未返回任何内容（空响应）时给占位气泡，避免本轮「无声消失」
  if (!r.aiResponse && (!aiMsg || !aiMsg.text.trim())) {
    if (aiMsg?.role === 'ai') {
      aiMsg.text = EMPTY_REPLY_TEXT;
    } else {
      pushMsg({ role: 'ai', text: EMPTY_REPLY_TEXT, time: nowTime() });
    }
  }
  // 伴学触发：进独立浮动窗，不占主对话区（平台蓝，和课堂主按钮同色系）。
  // 频控：冷却期（60s）内或用户手动收起过 → 仅累计未读红点，不强制展开，避免打扰循环
  if (r.peerTriggered && r.peerMessage) {
    pushPeerItem({
      role: 'peer',
      text: String(r.peerMessage),
      time: nowTime(),
      strategy: r.peerStrategy || null,
      followUps: Array.isArray(r.peerFollowUpQuestions)
        ? r.peerFollowUpQuestions.filter((q: unknown) => typeof q === 'string' && q.trim()).slice(0, 3)
        : [],
    });
    openPeerByTrigger();
  }
  if (Array.isArray(r.knowledgePoints) && r.knowledgePoints.length) {
    knowledgePoints.value = r.knowledgePoints;
    if (r.knowledgePoint) lastTaughtPoint.value = String(r.knowledgePoint);
    // AI 本轮讲完后：若指向某个当前点且没有客观 checkpoint，则在该点形成待确认边界
    assessTarget.value = !r.checkpoint && r.knowledgePoint
      ? { name: String(r.knowledgePoint) }
      : null;
    // 动态确认动作组（teaching-turn 输出）优先；未输出则回退固定文案
    const cc = r.confirmCheck;
    confirmCheck.value = (cc && Array.isArray(cc.actions) && cc.actions.length === 2)
      ? {
          prompt: String(cc.prompt || '').trim(),
          actions: cc.actions
            .filter((a: any) => a && typeof a.label === 'string' && typeof a.message === 'string')
            .map((a: any) => ({ label: a.label, message: a.message })),
        }
      : null;
  } else {
    assessTarget.value = null;
    confirmCheck.value = null;
  }
  // 完课回合不落检查点：服务端已终态化（提交必 409），卡片只会成为面板后的死入口
  if (r.checkpoint && !r.isCompletion) {
    checkpoint.value = r.checkpoint;
    checkpointFeedback.value = '';
    selectedOptions.value = [];
    answerText.value = '';
    checkpointSubmitting.value = false;
    assessTarget.value = null; // 有客观验证题，不再弹快选确认
    confirmCheck.value = null;
  } else {
    // 服务端本轮没有下发 checkpoint（作废 / 已消费 / 完课回合）：把本地旧卡收起来。
    // 入户实证：模型在正文宣布弃题、话题已推进，但单槽 pendingCheckpoint 让旧卡在屏幕上
    // 继续可点约 65 分钟；服务端撤销后本轮 checkpoint 为 null，这里必须同步收卡，
    // 否则学生点提交只会拿到「理解检查不存在或已处理」。
    checkpoint.value = null;
  }
  // 课堂契约/支线（2026-11-19）：契约稳定；报告与支线每回合更新，契约卡实时显示覆盖度
  if (r.lessonContract) lessonContract.value = r.lessonContract;
  if (r.lessonReport) lessonReport.value = r.lessonReport;
  if (typeof r.activeHypothetical === 'boolean') hypotheticalActive.value = r.activeHypothetical;
  // 假设态由回合后异步判定，本轮响应里还没有（T2 命中、T3 才随载荷带）；补两次短延迟拉取。
  scheduleHypotheticalRefresh();
  if (r.exitTicket !== undefined) exitTicket.value = r.exitTicket;
  if (r.branch) branchInfo.value = r.branch;
  if (r.lessonPhase !== undefined) lessonPhase.value = mergeLessonPhase(r.lessonPhase);
  if (r.board !== undefined) currentBoardState.value = boardPayloadToFigure(r.board);
  if (r.isCompletion) {
    // 延伸课不自动结算（#124）：服务端延伸会话已抑制完成信号，这里再兜一层旧载荷——
    // 延伸段由学习者主动「结束学习」（end_only）收尾。
    if (!extensionMode.value) {
      // 2026-12-10：完成信号 → 结构化收束卡，学员接受才结算。
      const proposal = r.closureProposal || null;
      if (proposal) {
        if (proposal.revision !== closureDeclinedRevision.value) {
          closureProposal.value = proposal;
          void scrollDown();
        }
      } else {
        await finish(isReviewMode.value ? 'complete_review' : 'complete_task');
      }
    }
  }
}

async function retryLast() {
  // 发送中/结算中/已完课不放行重试：防连点竞态与幽灵回合
  if (typing.value || finalizing.value || completed.value) return;
  msgs.value = msgs.value.filter((m) => !m.failed);
  // 只发图不打字的失败回合也要能重试（text 为空但图片仍在）
  if (!lastUserText && !lastUserImages.length) return;
  // 失败回合的用户气泡还留在列表里（过滤只清失败气泡）：重试复用它，不再追加第二条同样的「你」
  const last = msgs.value[msgs.value.length - 1];
  const reuseUserBubble = last?.role === 'user' && last.text === lastUserText;
  // 幂等键只在「同一文本 + 同一 revision」时复用：对账可能把 revision 追到服务端最新值，
  // 这时请求体已变化，再用旧 key 会被判成 key 复用冲突（409），重试永远打不通。
  const reuseSendKey = lastSendKeyText === lastUserText && lastSendKeyRevision === session.value?.revision
    ? lastSendKey || undefined
    : undefined;
  await doSend(lastUserText, true, reuseUserBubble, reuseSendKey, lastUserImages);
}

/* ---------- 结束 ---------- */
async function finish(
  action: 'complete_task' | 'end_only' | 'complete_review',
  opts: { enterEvaluation?: boolean; confirmOpenQuestion?: boolean } = {}
) {
  if (!session.value) return;
  // 本节已结算：不再静默返回（2026-11-03 教室 ⋯ 走查实锤：确认框照样弹、点了「完成并结算」后毫无变化）。
  // 入口侧已按 completed 收起，这里兜其余残留/程序化通道——把"没反应"换成一句说得清的反馈。
  if (completed.value) {
    toast.info('本节已结算，学习反馈里可以看到本次总结。');
    return;
  }
  finalizing.value = true;
  finishAction.value = action;
  startSettleProgress(action === 'end_only' ? 'end' : 'complete', opts.enterEvaluation === true);
  try {
    // 结算前向前同步 revision：complete/end 的入口会先 abort 在途流式（不走 stopGeneration），
    // 同步兜住这条路径的陈旧 revision——finalize 无 STALE 自愈，409 后只能整单失败
    await syncRevisionFromServer();
    const r = await aiTeachingAPI.finalizeSessionReliably(session.value.sessionId, {
      action,
      revision: session.value.revision,
      // 三种 action 的收尾原因统一为 manual-end（task-completed 由后端 task 完成事件单独判定）
      reason: 'manual-end',
      // 学员在门禁卡上明确点了「仍然完成结算」：只放行末问，未答小测仍由服务端硬拦
      ...(opts.confirmOpenQuestion ? { confirmOpenQuestion: true } : {})
    }, onFinalizeProgress) as unknown as Record<string, any>;
    completed.value = true;
    if (r.lessonReport) lessonReport.value = r.lessonReport;
    if (r.exitTicket !== undefined) exitTicket.value = r.exitTicket;
    // 结算成功：此前若残留门禁提示（例如上一轮 409 后用户已补答），一并收掉
    settleBlock.value = null;
    const wrapup = r.wrapup;
    // 收尾寄语兜底链：topicSummary → learningEvaluation → practiceAdvice → knowledgeSummary，
    // 最后才落「这次学习已经记录。」（避免 wrapup 缺字段时干巴巴收尾）
    wrapupText.value =
      wrapup?.summary?.topicSummary ||
      wrapup?.summary?.learningEvaluation ||
      wrapup?.summary?.practiceAdvice ||
      wrapup?.summary?.knowledgeSummary ||
      (knowledgePoints.value.length
        ? `本次课堂已记录：掌握 ${masteredCount.value}/${knowledgePoints.value.length} 个知识点。详细总结可在学习反馈中查看。`
        : '本次课堂已记录，详细总结可在学习反馈中查看。');
    const stats: Array<{ label: string; value: string | number }> = [];
    if (wrapup?.progress?.newlyMastered?.length) stats.push({ label: '新掌握知识点', value: wrapup.progress.newlyMastered.length });
    /* 时长以平台记账（wrapup.duration，扣暂停、封顶 idle）为准；evaluation.duration 是模型
       评估里的自报值，实测同一节课结课卡「1 分钟」、反馈页「54 分钟」，两个口径打架。
       模型值只在平台值缺失时兜底。 */
    const durationMinutes = wrapup?.duration ?? wrapup?.evaluation?.duration;
    if (durationMinutes) stats.push({ label: '分钟', value: Math.round(durationMinutes) });
    if (wrapup?.evaluation?.messageCount) stats.push({ label: '次对话', value: wrapup.evaluation.messageCount });
    // 总结退化/缺失时仍给可用信息：本次停留时长、发言轮次、当前知识点掌握度
    if (!stats.length) {
      const minutes = Math.max(1, Math.round((Date.now() - lessonStartedAt.value) / 60000));
      stats.push({ label: '分钟', value: minutes });
      const userTurns = msgs.value.filter((m) => m.role === 'user').length;
      if (userTurns) stats.push({ label: '轮对话', value: userTurns });
      if (knowledgePoints.value.length) stats.push({ label: '知识点', value: `${masteredCount.value}/${knowledgePoints.value.length}` });
    }
    finishStats.value = stats;
    evaluationUrl.value = `/learn/${taskId.value}/evaluation/${session.value.sessionId}${pathId.value ? `?pathId=${encodeURIComponent(pathId.value)}` : ''}`;
    // 只有用户主动「完成/结束」才自动进反馈；模型判定完课的收尾别把用户从最后一条讲解上拽走
    if (opts.enterEvaluation) scheduleEvaluationRedirect();
  } catch (e: any) {
    // 收束门禁 409（#51 P-25）：不是故障，是「课还没到能结的状态」——检查点未答 /
    // 老师末问未回应 / 末次检查未过。此时重试结算必然再 409，引导进反馈页也只会看到
    // 「课堂还在进行中」（#115 稳定复现的死胡同）。给出后端原因原文，让用户先回应再结算；
    // 该提示常驻到条件解除，避免 4s toast 一闪而过、用户误以为结算没反应。
    const gateCode = String(e?.response?.data?.error?.code || e?.code || '');
    if (gateCode === 'FINALIZATION_PENDING_CHECKPOINT' || gateCode === 'FINALIZATION_OPEN_QUESTION' || gateCode === 'FINALIZATION_LAST_CHECKPOINT_FAILED' || gateCode === 'LESSON_CONTRACT_NOT_MET') {
      // server=true：这是服务端的拒绝，常驻提示不能被本地检查点收卡（见 watch(checkpoint)）顺手清掉
      showSettleGate(gateCode, e?.response?.data?.error?.message || e?.message || '', true);
      return;
    }
    // 结算失败不冒充完成：保留重试入口，用户仍可去学习反馈页查看
    const msg = e?.message || e?.response?.data?.error?.message || '结算失败';
    toast.error(`课堂结算未完成：${msg}`);
    evaluationUrl.value = `/learn/${taskId.value}/evaluation/${session.value.sessionId}${pathId.value ? `?pathId=${encodeURIComponent(pathId.value)}` : ''}`;
    // 会话可能已收束但轮询异常：提供进入反馈页的途径（完成浮层不弹，直接弹全局确认引导，
    // 不再用 setTimeout（此前 timer 未在卸载清理，路由离开后弹窗会出现在下一个页面上））
    if (session.value) {
      const go = await askConfirm({
        title: '结算未完成',
        message: '课堂结算遇到问题。你可以稍后重试，或直接查看学习反馈（反馈可能仍在生成中）。',
        confirmText: '查看学习反馈',
        danger: false,
      });
      if (go && evaluationUrl.value) router.push(evaluationUrl.value);
    }
  } finally {
    // 成功/失败/门禁三条路都收浮层：成功由 completed 接管，失败回对话态解锁发送
    finalizing.value = false;
    stopSettleProgress();
  }
}

/** 门禁卡上的「仍然完成结算」：学员明确确认末问未答也结算（见 SETTLE_GATE_COPY） */
function settleAnyway() {
  settleBlock.value = null;
  void completeAndSettle({ confirmOpenQuestion: true });
}

/** 完成并结算（拍板 2026-08-21 方案 B 主路径）：计入任务/里程碑/路径完成进度 */
async function completeAndSettle(opts: { confirmOpenQuestion?: boolean } = {}) {
  // 延伸课不结算任务（服务端也会 409）；入口在延伸模式下已隐藏，这里防程序化调用
  if (extensionMode.value) return;
  if (actionBusy.value) return;
  // 前端已知还有未作答小测：直接亮页内门禁并定位到小测，不再让用户先走一遍「确认→被拒」的假动作
  if (checkpoint.value && !checkpointPassed.value) {
    showSettleGate('FINALIZATION_PENDING_CHECKPOINT', '还有一道题没有作答，先完成这道题再结束课堂');
    pulseCheckpoint();
    return;
  }
  const ok = await askConfirm({
    /* 弹窗标题跟触发它的那颗按钮同名（顶栏「完成本节」）：入口改名后弹窗还叫旧名，
       用户会以为自己点错了按钮（2026-11-06 走查） */
    title: '完成本节',
    message: '先核验再计入',
    confirmText: '核验并结算',
    danger: false,
  });
  if (!ok) return;
  actionBusy.value = true;
  try {
    // 流式回复或检查点判定 in-flight：先中止在途请求并等待收尾，避免「完成浮层已弹但会话实际未结束」的假完成
    if (typing.value || checkpointPending.value) {
      streamAbort?.abort();
      streamAbort = null;
      for (let i = 0; i < 20 && (typing.value || checkpointPending.value); i++) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    await finish('complete_task', { enterEvaluation: true, confirmOpenQuestion: opts.confirmOpenQuestion });
  } finally {
    actionBusy.value = false;
  }
}

/** 已结算后 ⋯ 菜单的唯一动作：去看本次学习反馈（2026-11-03；取代原来的说明文字，见模板注释） */
function goToFeedback() {
  const sid = session.value?.sessionId;
  if (!sid) return;
  const url = evaluationUrl.value
    || `/learn/${taskId.value}/evaluation/${sid}${pathId.value ? `?pathId=${encodeURIComponent(pathId.value)}` : ''}`;
  // replace 而非 push：本节已是终态，回退不该再回到这间教室（与结算后的自动跳转同口径）
  router.replace(url);
}

async function endSession() {
  if (actionBusy.value) return;
  const ok = await askConfirm({
    title: END_WITHOUT_FINISH_LABEL,
    message: '不计入完成',
    confirmText: '结束学习',
    danger: false,
  });
  if (!ok) return;
  actionBusy.value = true;
  try {
    // 流式回复或检查点判定 in-flight：先中止在途请求并等待收尾，避免「完成浮层已弹但会话实际未结束」的假完成
    if (typing.value || checkpointPending.value) {
      streamAbort?.abort();
      streamAbort = null;
      for (let i = 0; i < 20 && (typing.value || checkpointPending.value); i++) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    // 结束学习（不计入完成）也进总结浮层并给出反馈入口：2026-12-14 E2E 走查发现
    // end_only 结算成功后停在教室、没有任何跳转，用户不知道反馈已生成。
    // 与「完成」一致走 6 秒倒计时自动进反馈，浮层保留「留在此页」可取消。
    await finish('end_only', { enterEvaluation: true });
  } finally {
    actionBusy.value = false;
  }
}

async function pauseAndLeave() {
  if (session.value) {
    try {
      const rev = await aiTeachingAPI.pauseSession(session.value.sessionId, 'manual', session.value.revision);
      if (typeof rev === 'number' && session.value) session.value.revision = rev;
    } catch { /* ignore */ }
  }
  goBack();
}

/**
 * 延伸学（#124）：完成浮层出口——基于已完成的本课继续额外学习。
 * 任务已结算，延伸课不结算任务（服务端 finalize 只放行 end_only）；
 * 学到的东西照常进记忆/画像与负载指标，一期只观测，不触发路径调整。
 */
async function startExtension() {
  if (actionBusy.value) return;
  // 用户明确选择延伸学习：撤掉自动进入反馈的倒计时
  cancelEvaluationRedirect();
  actionBusy.value = true;
  try {
    extensionMode.value = true;
    // URL 同步 ?mode=extension：刷新后仍回到延伸课（服务端凭「本课已有一节常规完结课堂」准入）
    const url = new URL(window.location.href);
    url.searchParams.set('mode', 'extension');
    window.history.replaceState({}, '', url.toString());
    // 清场：延伸段是全新会话，不残留上一课的消息/检查点/伴学内容
    msgs.value = [];
    checkpoint.value = null;
    checkpointPending.value = false;
    completed.value = false;
    finalizing.value = false;
    resetPeer();
    await boot();
  } catch (e: any) {
    toast.error(e?.message || e?.response?.data?.error?.message || '延伸学习暂不可用，请稍后重试');
  } finally {
    actionBusy.value = false;
  }
}

async function restart() {
  resumedNotice.value = false;
  openingSceneDone.value = true;
  assessTarget.value = null;
  confirmCheck.value = null;
  if (actionBusy.value) return;
  if (!session.value) return;
  const ok = await askConfirm({
    title: '重新开始',
    message: '重新开始将清空当前学习进度与消息记录，此操作不可恢复。',
    confirmText: '重新开始',
    danger: true,
  });
  if (!ok) return;
  actionBusy.value = true;
  try {
    // 流式生成或检查点判定 in-flight：先中止并等它收尾再 reset（与 complete/end 同一套等待循环）。
    // 检查点提交 settle 时会把 revision 回写 session（useCheckpointFlow.ts）——不等它就 reset+boot，
    // 旧提交的收尾代码会把旧会话的 revision 写到新开课的 session 上，后续请求必 409 STALE
    streamAbort?.abort();
    streamAbort = null;
    for (let i = 0; i < 20 && (typing.value || checkpointPending.value); i++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const rev = await aiTeachingAPI.resetSession(session.value.sessionId, session.value.revision);
    session.value.revision = typeof rev === 'number' ? rev : session.value.revision + 1;
    msgs.value = [];
    checkpoint.value = null;
    checkpointPending.value = false;
    completed.value = false;
    finalizing.value = false;
    // 伴学窗同步重置（B7：上一会话内容不残留到新开课）
    resetPeer();
    await boot();
  } catch (e: any) {
    toast.error(e?.message || e?.response?.data?.error?.message || '重新开始失败，请稍后重试');
  } finally {
    actionBusy.value = false;
  }
}

/* ---------- 知识点 ---------- */
const {
  masteredCount, weightedProgressPct
} = useKnowledgePanel(knowledgePoints)

/* 完课入口的位置（2026-10-06 用户指令「把完成本课放在这里，不合适吧」）：
   原先在快捷回复之后、composer 之前常驻一颗整宽「完成本课」（原型 #wfFinishLesson 带来的），
   它压在输入流上方、与当前任务（上课）相逆 —— P2-28（2026-10-04 评审）当时已指出
   「主 CTA 与当前任务相逆、压在输入流上方易误触」，但只降了材质（lesson-cta--damped）没动位置。
   2026-10-06 先挪进 ⋯ 菜单；2026-11-06 走查又把菜单里那条撤了 —— 顶栏「完成本节」与它同 handler
   （completeAndSettle），菜单那条属重复入口且双行撑高菜单。完课入口最终只保留顶栏一处。
   2026-11-20：入口改为「可完课才出现」（见 canCompleteLesson），不再在 0/4 时提前摆出。 */
/** 顶栏「完成本节」的 title 副文：入口只在可完课时出现，不再提示「未掌握也可完成」 */
const finishHint = computed(() => '计入进度 · 生成本次学习总结');

/* 头部掌握度小圆环已撤（2026-11-06 走查）：它和每条知识点前的进度圈同形，
   标题因此读成列表项；掌握度读数由「n / N 已掌握」纯文字 + 下方进度条承担。
   kpRingDash / KP_RING_C 随之删除。 */

/* ---------- 知识点图谱（列表/图谱切换；图谱按需加载，只取当前路径） ---------- */
const kpView = ref<'list' | 'graph'>('list')
/* 列表 ↔ 图谱切换会改变面板宽度：开着的时候重新夹一次位置，避免加宽后右缘越界 */
watch(kpView, () => {
  if (kpOpen.value) void nextTick(positionKp);
})
const graphNodes = ref<MkGraphNode[]>([])
const graphEdges = ref<MkGraphEdge[]>([])
const graphMeta = ref<{ nodeCount: number; edgeCount: number; totalConcepts: number; truncated: boolean } | null>(null)
const graphLoading = ref(false)
const graphError = ref('')
/** 画布点选的概念（图谱视图底部补一行掌握度读数） */
const kpSelected = ref<MkGraphNode | null>(null)
const kpGraphTheme = computed<'light' | 'dark'>(() => (isDark.value ? 'dark' : 'light'))
/** 高亮的本节知识点：按概念名匹配图节点（后端 KP 只有 name/status/progress）。 */
const kpHighlightIds = computed(() => {
  const names = new Set(
    knowledgePoints.value
      .map((kp) => String(kp.name || '').replace(/\s+/g, ' ').trim())
      .filter(Boolean)
  )
  if (!names.size) return []
  return graphNodes.value
    .filter((node) => names.has(String(node.label || '').replace(/\s+/g, ' ').trim()))
    .map((node) => node.id)
})
/**
 * 知识点视图两枚页签：方向键在行内切换（图谱按需加载仍走 switchKpToGraph） */
function onKpViewKeydown(e: KeyboardEvent): void {
  onTabRowKeydown(e, (i) => {
    if (i === 0) kpView.value = 'list'
    else void switchKpToGraph()
  })
}

async function switchKpToGraph() {
  kpView.value = 'graph'
  if (graphNodes.value.length || graphLoading.value) return
  graphLoading.value = true
  graphError.value = ''
  try {
    const data = (await learningAPI.getConceptGraph(pathId.value ? { pathId: pathId.value } : undefined)) as {
      nodes?: MkGraphNode[]; edges?: MkGraphEdge[]; meta?: typeof graphMeta.value
    } | null
    graphNodes.value = Array.isArray(data?.nodes) ? data!.nodes! : []
    graphEdges.value = Array.isArray(data?.edges) ? data!.edges! : []
    graphMeta.value = data?.meta ?? null
  } catch {
    graphError.value = '图谱加载失败，请稍后重试。'
  } finally {
    graphLoading.value = false
  }
}

/* ---------- 导航 ---------- */
function goBack() {
  cancelEvaluationRedirect();
  if (pathId.value) router.push(`/learning-path/${pathId.value}`);
  else router.push('/learning-paths');
}
function goEvaluation() {
  cancelEvaluationRedirect();
  if (evaluationUrl.value) router.push(evaluationUrl.value);
}

/* 关闭标签页/整页刷新时 Vue 不会走 onBeforeUnmount，
   用 pagehide + sendBeacon 兜底记暂停，避免时长统计把闲置时间算进去。 */
function onPageHide() {
  streamAbort?.abort();
  abortPeer();
  if (!session.value || completed.value) return;
  const payload = JSON.stringify({ reason: 'pagehide', revision: session.value.revision });
  const blob = new Blob([payload], { type: 'application/json' });
  navigator.sendBeacon?.(`${API_BASE_URL}/ai-teaching/sessions/${session.value.sessionId}/pause`, blob);
}

/* 切换标签页/窗口：隐藏时暂停、切回可见时恢复，学习时长只计页面激活时间。
   pause/resume 返回值（服务端 revision+1 后的新值）写回 session.value.revision，
   避免本地 revision 落后导致 resume/后续请求触发 TEACHING_SESSION_STALE 409 后会话永久卡死。
   操作串行化：先等 pause 落定并回写 revision，再发 resume，杜绝并发导致的 expectedRevision 冲突。 */
let lifecycleChain: Promise<void> = Promise.resolve();

/** resume 失败后的会话恢复：重新 startSession 拿新 revision（服务端会 resume 同一会话），
    无法恢复时明确提示刷新，绝不静默忽略。 */
async function recoverSession(sid: string) {
  const cur = session.value;
  if (!cur || cur.sessionId !== sid || completed.value) return;
  try {
    const s = (await startSessionByMode()) as unknown as Record<string, any>;
    if (!session.value || session.value.sessionId !== sid) return;
    session.value = { sessionId: s.sessionId, revision: s.revision ?? 0 };
    if (s.mode === 'resumed') {
      // 同一会话在后端恢复：本地消息仍有效，仅同步新 revision 与知识点状态
      if (Array.isArray(s.knowledgePoints) && s.knowledgePoints.length) {
        knowledgePoints.value = s.knowledgePoints;
      }
      toast.info('已恢复课堂连接');
    } else {
      // 旧会话已失效、服务端重新开课：清空本地展示并按新开场白初始化
      msgs.value = [];
      checkpoint.value = null;
      checkpointFeedback.value = '';
      checkpointPending.value = false;
      completed.value = false;
      finalizing.value = false;
      openingQuestion.value = '';
      postQuizReplies.value = [];
      assessTarget.value = null;
      confirmCheck.value = null;
      resetPeer();
      quickReplies.value = (s.opening?.quickReplies || []).map((q: Record<string, any>) => q.text || q).filter(Boolean);
      if (Array.isArray(s.knowledgePoints) && s.knowledgePoints.length) {
        knowledgePoints.value = s.knowledgePoints;
      }
      const openingText = s.opening?.message || s.welcomeMessage;
      openingMaterial.value = s.opening?.material && typeof s.opening.material.text === 'string'
        ? { title: s.opening.material.title, text: s.opening.material.text }
        : null;
      if (openingText) pushMsg({ role: 'ai', text: openingText, time: nowTime() });
      // 摸底 question 收进面板作一行可选引导（与 boot 一致）；无动作时仍 push 气泡
      if (s.opening?.question) {
        if (quickReplies.value.length) openingQuestion.value = String(s.opening.question);
        else pushMsg({ role: 'ai', text: String(s.opening.question), time: nowTime() });
      }
      toast.info('已重新开课');
    }
    if (s.lessonContract) lessonContract.value = s.lessonContract;
    if (s.lessonReport) lessonReport.value = s.lessonReport;
    if (typeof s.activeHypothetical === 'boolean') hypotheticalActive.value = s.activeHypothetical;
  } catch {
    toast.error('课堂连接恢复失败，请刷新页面后继续');
  }
}

function onVisibilityChange() {
  if (!session.value || completed.value) return;
  const sid = session.value.sessionId;
  const hidden = document.hidden;
  lifecycleChain = lifecycleChain.then(async () => {
    const s = session.value;
    if (!s || s.sessionId !== sid || completed.value) return;
    try {
      if (hidden) {
        const rev = await aiTeachingAPI.pauseSession(sid, 'hidden', s.revision);
        if (typeof rev === 'number' && session.value?.sessionId === sid) session.value.revision = rev;
      } else {
        try {
          const rev = await aiTeachingAPI.resumeSession(sid, s.revision);
          if (typeof rev === 'number' && session.value?.sessionId === sid) session.value.revision = rev;
        } catch (resumeError) {
          await recoverSession(sid);
        }
        // 回到前台：若后台在本标签不可见期间已落库了新回复/检查点，按数据库补拉一次
        if (await reconcileFromServer()) toast.info('已同步最新回复');
      }
    } catch {
      // pause 失败不致命：会话仍可交互，下次 visible 时由 resume/恢复逻辑兜底
    }
  });
}

/* iOS 键盘 / 双指缩放只改 visualViewport：锁高页按可见高度收缩，输入框不被键盘盖住 */
const vvh = ref(0);
function syncVvh() {
  vvh.value = Math.round(window.visualViewport?.height ?? window.innerHeight);
}
function onVisualViewportResize() {
  syncVvh();
}

function onBeforeUnload(e: BeforeUnloadEvent) {
  if (!finalizing.value) return;
  e.preventDefault();
  e.returnValue = '';
}

let registerBeforeRouteLeave: ((guard: () => Promise<boolean> | boolean) => void) | null = null;
try {
  const candidate = (VueRouter as Record<string, unknown>).onBeforeRouteLeave;
  if (typeof candidate === 'function') {
    registerBeforeRouteLeave = candidate as (guard: () => Promise<boolean> | boolean) => void;
  }
} catch {
  registerBeforeRouteLeave = null;
}
if (registerBeforeRouteLeave) {
  registerBeforeRouteLeave(async () => {
    if (!finalizing.value) return true;
    return Boolean(await askConfirm({
      title: '正在完成课堂结算',
      message: '学习总结仍在生成中，现在离开可能导致总结未能及时展示。',
      confirmText: '仍要离开',
      danger: false,
    }));
  });
}

watch(taskId, (next, prev) => {
  if (!next || next === prev) return;
  taskTitle.value = '';
  pathName.value = '';
  stageProgress.value = null;
  extensionMode.value = route.query.mode === 'extension';
  resetPeer();
  void boot();
});

onMounted(() => {
  boot();
  syncVvh();
  window.visualViewport?.addEventListener('resize', onVisualViewportResize);
  window.visualViewport?.addEventListener('scroll', onVisualViewportResize);
  scheduleMermaidRender();
  window.addEventListener('keydown', onPageKeydown);
  window.addEventListener('resize', onWindowResize);
  window.addEventListener('beforeunload', onBeforeUnload);
  window.addEventListener('pagehide', onPageHide);
  document.addEventListener('visibilitychange', onVisibilityChange);
  document.addEventListener('click', onKpDocClick);
});
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onPageKeydown);
  window.removeEventListener('resize', onWindowResize);
  window.removeEventListener('beforeunload', onBeforeUnload);
  window.visualViewport?.removeEventListener('resize', onVisualViewportResize);
  window.visualViewport?.removeEventListener('scroll', onVisualViewportResize);
  if (mermaidTimer) window.clearTimeout(mermaidTimer);
  window.clearTimeout(initStuckTimer);
  stopSettleProgress();
  cancelEvaluationRedirect();
  streamAbort?.abort();
  abortPeer();
  disposeCheckpoint();
  window.removeEventListener('pagehide', onPageHide);
  document.removeEventListener('visibilitychange', onVisibilityChange);
  document.removeEventListener('click', onKpDocClick);
  if (session.value && !completed.value) {
    aiTeachingAPI.pauseSession(session.value.sessionId, 'pagehide', session.value.revision).catch(() => {});
  }
});
</script>

<style scoped>
/* 锁视口高度：整页不滚动、tutor 内部滚动、composer 常驻底部（原先只有窄屏锁，桌面档 tutor 随内容长高把输入区顶出首屏）。
   flex:0 0 auto 必须显式——.learn 同时带 .v2-page，需压过其全局 flex:1 拉伸，否则 height 会被拉到内容高度。 */
.learn { height: calc((var(--vvh, 100dvh) - var(--wf-anb-h, 0px)) / var(--vp-zoom, 1)); min-height: 0; flex: 0 0 auto; display: flex; flex-direction: column; background: var(--canvas); }

/* ---------- 头部 ---------- */
.learn__head {
  display: grid; grid-template-columns: auto 1fr auto; align-items: center; gap: var(--wf-space-3);
  padding: 12px 24px;
  background: color-mix(in srgb, var(--surface) 94%, transparent);
  border-bottom: 1px solid var(--line);
  /* position+z-index 建立堆叠上下文：若不设会按文档顺序排，位于其后的 .tutor 将盖住「⋯」弹层。显式提升，让头部与菜单弹层始终在对话框之上。 */
  position: relative;
  z-index: 50;
}
/* 返回钮：纯图标 32×32 / 8px（2026-11-06 走查）。原来它是一串「‹ 返回路径详情」文字，
   与右侧两行标题只隔 18px，两条信息黏成一坨；现在是图标 + 标题左侧一条细竖线，
   标题有了明确左边界，页头右侧的三颗控件也统一到 32/8 这一档。 */
.learn__back {
  width: 32px; height: 32px; flex: 0 0 auto;
  display: inline-grid; place-items: center;
  padding: 0;
  border: 1px solid var(--line); border-radius: var(--mk-radius-md);
  background: var(--surface); color: var(--muted);
  cursor: pointer;
  transition: color var(--mk-dur-fast) var(--mk-ease-out), border-color var(--mk-dur-fast) var(--mk-ease-out), background var(--mk-dur-fast) var(--mk-ease-out), transform var(--mk-dur-fast) var(--mk-ease-out);
}
.learn__back:hover { color: var(--blue-deep); border-color: color-mix(in srgb, var(--blue) 35%, var(--line)); background: color-mix(in srgb, var(--blue) 6%, var(--surface)); }
.learn__back:active:not(:disabled) { transform: scale(0.98); }
.learn__title { display: grid; gap: 3px; min-width: 0; border-left: 1px solid var(--line); padding-left: 16px; }
.learn__title strong { font-size: calc(15px * var(--mk-fs-scale)); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.learn__title small { font-size: calc(12px * var(--mk-fs-scale)); color: var(--faint); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.learn__head-right { display: flex; align-items: center; gap: 10px; position: relative; }
.learn__state-link {
  font-size: calc(12px * var(--mk-fs-scale)); font-weight: 700;
  color: var(--muted);
  text-decoration: none;
  padding: 4px 11px; border-radius: var(--mk-radius-pill);
  border: 1px solid var(--line);
  background: var(--surface);
  transition: color 0.14s ease, border-color 0.14s ease, background 0.14s ease;
}
.learn__state-link:hover { color: var(--blue-deep); border-color: color-mix(in srgb, var(--blue) 40%, transparent); background: color-mix(in srgb, var(--blue) 6%, transparent); }
/* 知识点入口（头部精简：原型顶栏没有常驻状态胶囊，侧栏入口收成一颗轻量 chip） */
/* 头部右侧三件套统一成 32 高 / 8px 小圆角矩形（2026-11-06 走查）：
   此前是「深灰圆胶囊 + 蓝圆胶囊 + 绿色裸字 + 44px 大方块」四种长相并排。
   触屏档在 ≤900 的媒体块里统一抬到 36（触控下沿）。 */
.learn__kpbtn {
  display: inline-flex; align-items: center; gap: 6px;
  font: inherit; font-size: calc(12px * var(--mk-fs-scale)); font-weight: 700; line-height: 1.4;
  color: var(--blue-deep);
  background: color-mix(in srgb, var(--blue) 8%, transparent);
  border: 1px solid color-mix(in srgb, var(--blue) 26%, transparent);
  padding: 0 11px; border-radius: var(--mk-radius-md);
  height: 32px;
  cursor: pointer; white-space: nowrap;
  transition: background var(--mk-dur-fast) var(--mk-ease-out), border-color var(--mk-dur-fast) var(--mk-ease-out), transform var(--mk-dur-fast) var(--mk-ease-out);
}
.learn__kpbtn:hover { background: color-mix(in srgb, var(--blue) 14%, transparent); border-color: color-mix(in srgb, var(--blue) 44%, transparent); }
.learn__kpbtn[aria-expanded='true'] {
  background: color-mix(in srgb, var(--blue) 16%, transparent);
  border-color: color-mix(in srgb, var(--blue) 52%, transparent);
}
.learn__kpbtn:active:not(:disabled) { transform: scale(0.98); }
.learn__kpbtn b { font-weight: 800; font-variant-numeric: tabular-nums; }
/* 假设推演态：确定性状态回执，不抢主按钮权重；小屏只留「假设版」 */
.learn__hypo {
  display: inline-flex; align-items: center; gap: var(--wf-space-1);
  font-size: calc(11px * var(--mk-fs-scale)); font-weight: 700; line-height: 1.4;
  color: var(--amber-ink); background: color-mix(in srgb, var(--amber) 14%, transparent);
  border: 1px solid color-mix(in srgb, var(--amber) 38%, transparent);
  border-radius: var(--mk-radius-pill); padding: 0 10px; height: 26px; white-space: nowrap;
}
.learn__hypo::before {
  content: ''; width: 6px; height: 6px; border-radius: 50%;
  background: var(--amber); flex: none;
}
/* 结课入口：常驻头部、低于知识点入口权重；副文案在 title 里给「可计入进度」 */
.learn__finishbtn {
  font: inherit; font-size: calc(12px * var(--mk-fs-scale)); font-weight: 800; line-height: 1.4;
  color: var(--ink); background: var(--surface);
  border: 1px solid var(--line); border-radius: var(--mk-radius-md);
  padding: 0 12px; height: 32px; cursor: pointer; white-space: nowrap;
  transition: color var(--mk-dur-fast) var(--mk-ease-out), border-color var(--mk-dur-fast) var(--mk-ease-out), background var(--mk-dur-fast) var(--mk-ease-out), transform var(--mk-dur-fast) var(--mk-ease-out);
}
.learn__finishbtn:hover { border-color: color-mix(in srgb, var(--blue) 35%, var(--line)); background: color-mix(in srgb, var(--blue) 5%, var(--surface)); color: var(--blue-deep); }
.learn__finishbtn:active:not(:disabled) { transform: scale(0.98); }
/* 窄屏用的短标签；桌面保留完整「完成本节」 */
.learn__finishbtn-short { display: none; }
/* 连接态：降为纯文字（原型顶栏只有一行状态字，不再挂绿胶囊） */
.learn__live {
  font-size: calc(12px * var(--mk-fs-scale)); font-weight: 700; color: var(--green-ink);
}
.learn__head-right :deep(.imm-menu__btn) {
  /* 与左右两颗按钮同档（组件默认 44 是给无标题页面的触控档；本页头部已有 32 档基准线） */
  width: 32px; height: 32px; border-radius: var(--mk-radius-md); font-size: calc(15px * var(--mk-fs-scale)); padding: 0 0 1px;
}
.learn__head-right :deep(.imm-menu__btn:active) { background: color-mix(in srgb, var(--blue) 10%, var(--surface)); transform: scale(.97); }
/* boot 失败态 (P2-25 核查 2026-10-04)：红字显式失败——正文已显「本节暂时开不了课」，
   顶栏不再绿显「连接中」假装还在连接 */
.learn__live--err { color: var(--red-ink); }
.learn__live--locked { color: var(--amber-ink); }
/* ---------- 布局（原型 .wf-screen：单列、gap 14、≥1024 定宽 880 居中） ----------
   原型的课堂屏没有左侧栏：知识点从常驻列降级成「头部入口 + 浮窗」。 */
.learn__body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 14px 16px 18px;
  max-width: 880px;
  width: 100%;
  margin: 0 auto;
}
@media (min-width: 1024px) {
  .learn__body { padding: 22px 30px 36px; }
}

/* ---------- 桌面常驻板书区（2026-11-26 空间邻近 d≈0.79） ----------
   有整课板书的任务课：宽屏「左板右聊」，老师讲哪一行、板上那一行同时亮；
   板书只在聊天流里会往下滚出视野，讲解句与所指对象就分屏了。
   窄屏保持单列，板书入口仍走阶段条里的「板书」弹层（不挤压对话高度）。 */
.boardrail { display: none; }
@media (min-width: 1200px) {
  /* 选择器写满三节：v2.css 的 `.v2-page.learn .learn__body`（≥1280）权重更高，
     否则 1440 的列宽会被旧 1120 帽覆盖（2026-10-29 同类事故）。 */
  .v2-page.learn .learn__body.learn__body--with-board {
    max-width: 1520px;
    display: grid;
    grid-template-columns: 440px minmax(0, 1fr);
    grid-template-rows: minmax(0, 1fr);
    column-gap: var(--wf-space-5);
    align-items: stretch;
  }
  /* 宽屏板书已常驻在左栏：阶段条右侧的「板书」弹层入口是重复动作，
     而且未按状态（空心方框）容易被读成「没勾选」——板课时隐藏。 */
  .learn__body--with-board .lessonbar__board { display: none; }
  /* 阶段条通栏：它自己就是滚动区的顶栏，不能被内容列的 880 上限截成一条缝。 */
  .learn__body--with-board .tutor__scroll > .lessonbar { max-width: none; }
  .learn__body--with-board .tutor { height: 100%; min-height: 0; }
  /* 页头与加宽后的正文列对齐：500 规则按 900 列居中，正文放到 1520 后会左移一截。 */
  .v2-page.learn .learn__head.learn__head--with-board {
    padding-left: max(30px, calc((100% - 1520px) / 2 + 30px));
    padding-right: max(30px, calc((100% - 1520px) / 2 + 30px));
  }
  /* 外宽放到 1520 后，内容列同步放到 880，开场气泡与快选共用同一 880 基线。 */
  .learn__body--with-board .tutor__scroll > *,
  .learn__body--with-board .tutor__scroll--intro .msg--ai,
  .learn__body--with-board .tutor__scroll--intro .replies,
  .learn__body--with-board .composer__box,
  .learn__body--with-board .tutor > .oscene,
  .learn__body--with-board .tutor > .resume-line,
  .learn__body--with-board .tutor > .tutor__offline,
  .learn__body--with-board .tutor__scroll > .tutor__resume,
  .learn__body--with-board .tutor > .replies,
  .learn__body--with-board .tutor > .gate,
  .learn__body--with-board .tutor > .ready,
  .learn__body--with-board .tutor > .checkpoint {
    max-width: 880px;
  }
  .learn__body--with-board .boardrail {
    display: flex;
    flex-direction: column;
    gap: var(--wf-space-2);
    /* 视觉顺序：板书在左、对话在右（DOM 仍保持对话在前，窄屏单列不受影响）。 */
    order: -1;
    position: sticky;
    top: 14px;
    max-height: calc((100dvh - 140px) / var(--vp-zoom, 1));
    min-height: 0;
    padding: 12px 14px 14px;
    border: 1px solid var(--line);
    border-radius: var(--mk-radius-modal);
    background: var(--surface);
    /* 嵌套滚动修复（2026-12-05 课堂走查）：此前这里是 `overflow: auto`，里面材料区和板书区
       又各带一个 `overflow-y: auto`——三层滚动条互相挤压，材料展开后板书标题被外层的滚动
       起点横着切掉半截。外壳不再滚：整栏高度由 max-height 定死，滚动只发生在下面两个
       具名区域里，各自 `overscroll-behavior: contain` 不把滚动传染给页面。 */
    overflow: hidden;
    overscroll-behavior: contain;
  }
  /* 同一块板不在聊天流里重复一次：宽屏以常驻区为准 */
  .learn__body--with-board .board-inline { display: none; }
  /* 宽屏材料已固定在左栏，不在开场聊天气泡里再占一屏 */
  .learn__body--with-board .msg__material,
  .learn__body--with-board .msg__material-toggle { display: none; }
}
.boardrail__head { display: flex; align-items: center; justify-content: space-between; gap: var(--wf-space-2); font-size: calc(12px * var(--mk-fs-scale)); }
.boardrail__head-right { display: inline-flex; align-items: center; gap: 6px; min-width: 0; flex: 1 1 auto; justify-content: flex-end; }
.boardrail__title { font-weight: 700; color: var(--muted); letter-spacing: .02em; flex: none; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* 顶栏「材料」开合（2026-12-05 走查）：与「放大」同为一行的小控件，靠 --on 表示展开态。
   原来这一位是材料条内部的一行二级标题 + 一颗文字链按钮，同一件事占了左栏两行。 */
.boardrail__tab {
  flex: none;
  padding: 2px 8px;
  border-radius: var(--mk-radius-sm);
  border: 1px solid var(--line);
  background: var(--surface);
  color: var(--muted);
  font: inherit;
  font-size: calc(11.5px * var(--mk-fs-scale));
  font-weight: 600;
  cursor: pointer;
  transition: background var(--mk-dur-fast) var(--mk-ease-out), border-color var(--mk-dur-fast) var(--mk-ease-out), color var(--mk-dur-fast) var(--mk-ease-out);
}
.boardrail__tab:hover { background: color-mix(in srgb, var(--blue) 8%, var(--surface)); }
.boardrail__tab--on {
  border-color: color-mix(in srgb, var(--blue) 40%, var(--line));
  background: color-mix(in srgb, var(--blue) 10%, var(--surface));
  color: var(--blue-deep);
}
.boardrail__expand-btn {
  flex: none;
  padding: 2px 8px;
  border-radius: var(--mk-radius-sm);
  border: 1px solid var(--line);
  background: var(--surface);
  color: var(--blue-deep);
  font: inherit;
  font-size: calc(11.5px * var(--mk-fs-scale));
  font-weight: 600;
  cursor: pointer;
}
.boardrail__expand-btn:hover { background: color-mix(in srgb, var(--blue) 8%, var(--surface)); }
.boardrail__hint { margin: 0; font-size: calc(12px * var(--mk-fs-scale)); line-height: 1.45; color: var(--muted); }
/* 2026-12-04 外部深测 P2-12：板书 SVG 不带高度夹取，宽屏下会溢出 body 压住左栏下面的材料条
   （命中测试落在 SVG 上，点其它东西误触发放大浮层）。给 body 限高内滚：SVG 再高也只在自己
   的滚动区里。（2026-12-05 起下方「点条目追问」整块已删，这条限高的作用对象换成材料条。） */
/* 板书区：高度由 flex 分配，不再自带 max-height（2026-12-05 课堂走查）。
   原来这里写死 `max-height: min(52vh, 560px)`，材料区又另写死 `min(24vh, 220px)`——
   两个硬上限在左栏总高不够时打架：外层先截一刀、内层再截一刀，板书标题正好落在
   被截的位置，横着切掉半截而且没有任何滚动提示。现在两者都 `flex: 0 1 auto` /
   `flex: 1 1 auto` + `min-height: 0`，由外壳按剩余空间统一分配，只有一个滚动区在长。 */
.boardrail__body {
  display: flex;
  flex-direction: column;
  min-height: 0;
  flex: 1 1 auto;
  overflow-y: auto;
  overscroll-behavior: contain;
  /* 2026-12-09 去 scrollbar-width: thin（三处同改）：Chromium 里一旦非 auto，
     `::-webkit-scrollbar` 整族失配，v2.css 给 .v2-page * 画的 4px 半透明滑块就落空，
     退回 10px 原生槽；Firefox 由 v2.css 的 @supports(-moz-appearance) 显式 thin。 */
  position: relative;
}
.boardrail__body :deep(.teaching-figure) { margin: 0; padding: 0; border: 0; border-radius: 0; background: transparent; overflow-x: auto; }
.boardrail__body :deep(svg) { max-width: 100%; height: auto; display: block; }
/* 材料容器也是左栏的 flex 子项（2026-12-05 课堂走查）：要能收缩，否则内容一长就顶住
   板书区，把板面挤成一条缝；min-height: 0 是 flex 里允许子项缩到内容以下的前提。 */
.boardrail__material { display: flex; flex-direction: column; gap: var(--wf-space-2); padding: 10px 12px; border-radius: var(--mk-radius-modal); background: color-mix(in srgb, var(--ink) 3%, var(--surface)); border: 1px solid var(--line); min-height: 0; flex: 0 1 auto; }
/* 有板书时材料退成左栏里的裸滚动区（2026-12-05 走查）：一块板已经是张卡，
   材料再套一层描边就成了「卡里的卡」，还把可用高度吃掉两圈内衬。 */
.boardrail__material--compact {
  padding: 0;
  gap: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
}
/* 材料正文滚动区：与板书区按 flex 分配左栏剩余高度（2026-12-05 课堂走查看板 rail 注释）。
   展开材料时它优先拿高度（`flex-basis: auto` 且 `flex-shrink: 1`），板书区见缝插针；
   两者都不会再被外层重复截一刀。 */
.boardrail__material-scroll {
  min-height: 0;
  flex: 1 1 auto;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding-right: 4px;
}
/* 与板书同屏时材料只占三分之一上下（板书才是这一屏的对照物）：用 flex-basis 说比例，
   不再写死 220px 硬上限——硬上限会和板书区的硬上限在矮视口上互相打架。 */
.boardrail__material-scroll--cowork {
  flex: 1 1 34%;
}
.boardrail__material-scroll:focus-visible { outline: 2px solid var(--blue); outline-offset: 2px; }
.boardrail__material-body { margin: 0; font-family: inherit; font-size: calc(13px * var(--mk-fs-scale)); line-height: 1.65; color: var(--ink); white-space: pre-wrap; word-break: break-word; }

/* ---------- 知识点浮窗（锚在阶段条下方，不占对话布局高度） ---------- */
.kp {
  position: absolute;
  top: calc(100% + 8px);
  /* 定位框是阶段条：整条通栏（负边距 + 内边距）。left 只是无 JS 测量时的兜底，
     实际开合时由 kpLeft 贴着入口按钮并夹在阶段条内容列内（2026-12-13 用户截图走查）。 */
  left: var(--tutor-pad-x, 14px);
  z-index: 70;
  width: min(380px, calc(100vw - 28px));
  /* 浮窗挂在滚动容器里，高度还要扣掉页头 + 阶段条（~140），否则矮视口底部会被滚区裁掉 */
  max-height: min(72dvh, 620px, calc(100dvh - 150px));
  display: flex;
  flex-direction: column;
  gap: var(--wf-space-3);
  padding: 14px 16px;
  overflow: auto;
  overscroll-behavior: contain;
  border: 1px solid var(--line);
  border-radius: var(--mk-radius-modal);
  background: var(--surface);
  box-shadow: var(--mk-shadow-modal);
  opacity: 0;
  visibility: hidden;
  transform: translateY(-6px) scale(.985);
  transform-origin: top left;
  pointer-events: none;
  transition: opacity .16s ease, transform .16s ease, visibility 0s linear .16s;
}
.kp.kp--open {
  opacity: 1;
  visibility: visible;
  transform: none;
  pointer-events: auto;
  transition: opacity .16s ease, transform .16s ease, visibility 0s;
}
.kp__head {
  display: flex; align-items: center; justify-content: space-between; gap: var(--wf-space-2);
  /* font 简写必须写在 font-size 之前：它会把字体重置为继承值，写在后面就把字号一起
     打回 16px。这个顺序错误让「本节知识点」按 16px 渲染，需要 80px 而卡头只给 67px，
     折成两行把卡头从 20px 撑到 48px（2026-09-26 用户侧对齐走查）。 */
  font: inherit;
  font-size: calc(13px * var(--mk-fs-scale));
  border: 0; background: transparent; padding: 0; margin: 0;
  color: inherit; text-align: left; cursor: pointer;
}
/* 头部信息组（2026-09-26 用户「0/2已掌握进行中1 太丑，数据平摊着」）：
   左 = 掌握度小圆环 + 标题，右 = 语义色胶囊（掌握绿 / 进行中蓝，全空灰显），
   数据不再是裸文字平铺。 */
.kp__head-main { display: inline-flex; align-items: center; gap: var(--wf-space-2); min-width: 0; }
.kp__head-meta { display: inline-flex; align-items: center; gap: 6px; flex-shrink: 0; }
/* 读数纯文字（2026-11-06 走查）：胶囊底 + ▾ 在「本体按钮已写 0/2」的前提下是第三遍复读 */
.kp__chip {
  font-size: calc(12px * var(--mk-fs-scale)); font-weight: 700; line-height: 1; white-space: nowrap;
  color: var(--muted);
}
.kp__chip--mastered { color: var(--green-ink); }
/* 0 态转蓝（原来靠胶囊底色表达「进行中」，现在靠文字色） */
.kp__chip--mastered.kp__chip--empty { color: var(--blue-ink); }
.kp__chip--mastered.kp__chip--empty.kp__chip--none { color: var(--faint); }
/* 窄屏遮罩：面板 z-index 70，遮罩压在它下面一层 */
.kp-mask { display: none; }
@media (max-width: 1023px) {
  .kp-mask {
    display: block;
    position: fixed; inset: 0; z-index: 69;
    background: var(--wf-overlay);
  }
}
.kp__body { display: flex; flex-direction: column; gap: var(--wf-space-3); min-height: 0; }
.kp__anchor {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 12px;
  border-radius: var(--mk-radius-lg);
  border: 1px solid var(--line);
  background: var(--mk-surface-2);
}
.kp__anchor-label { font-size: calc(11px * var(--mk-fs-scale)); font-weight: 700; color: var(--blue-deep); letter-spacing: .02em; }
.kp__anchor-q { margin: 0; font-size: calc(13px * var(--mk-fs-scale)); font-weight: 700; line-height: 1.45; color: var(--ink); }
.kp__anchor-list { margin: 0; padding-left: 16px; display: grid; gap: var(--wf-space-1); font-size: calc(12px * var(--mk-fs-scale)); line-height: 1.45; color: var(--muted); }
.kp__bar { height: 6px; border-radius: var(--mk-radius-pill); background: var(--bar-track); overflow: hidden; }
.kp__bar i { display: block; height: 100%; border-radius: var(--mk-radius-pill); background: linear-gradient(90deg, var(--blue), var(--cyan)); transition: width .4s ease; }
.kp__need {
  margin-left: 6px;
  padding: 0 5px;
  border-radius: var(--mk-radius-pill);
  background: color-mix(in srgb, var(--amber) 16%, transparent);
  color: var(--amber-ink);
  font-weight: 700;
}
/* 视图切换（列表/图谱）：轻量分段控件，走既有 token（mk token 深浅主题自动跟随，2026-09-25 深色修复） */
.kp__views { display: inline-flex; gap: 2px; padding: 2px; border-radius: var(--mk-radius-pill); background: var(--mk-surface-2); align-self: flex-start; }
.kp__view {
  border: 0; background: transparent; cursor: pointer; padding: 3px 10px; border-radius: var(--mk-radius-pill); font-size: calc(12px * var(--mk-fs-scale)); font-weight: 700; color: var(--faint);
  transition: background var(--mk-dur-fast) var(--mk-ease-out), color var(--mk-dur-fast) var(--mk-ease-out), box-shadow var(--mk-dur-fast) var(--mk-ease-out), transform var(--mk-dur-fast) var(--mk-ease-out);
}
.kp__view:hover:not(.kp__view--on) { color: var(--ink); }
.kp__view:active:not(:disabled) { transform: scale(0.98); }
.kp__view--on { background: var(--surface); color: var(--blue-deep); box-shadow: var(--wf-shadow-raised); }
.kp__hint { margin: 0; font-size: calc(12px * var(--mk-fs-scale)); line-height: 1.5; color: var(--faint); }
.kp__hint--err { color: var(--red-ink); }
.kp__hint--sel { color: var(--ink); }
/* 通向「知识图谱」聚合页的桥：学习页这里只画当前路径，想看全部路径要去聚合页 */
.kp__more { margin-left: 6px; color: var(--mk-blue-text); text-decoration: none; white-space: nowrap; }
.kp__more:hover { text-decoration: underline; }
.kp__list { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--wf-space-1); }
/* 图谱视图：同一张浮窗临时加宽（2026-12-14 用户要求真图）——380px 里 5 个概念的长标签
   会压在连线上，540px 才铺得开；窄屏仍按视口收敛，不会横向溢出。 */
.kp--graph { width: min(540px, calc(100vw - 28px)); }
.kp--graph :deep(.mk-graph) { width: 100%; }
.kp__item {
  display: grid; grid-template-columns: 20px 1fr; gap: 9px;
  padding: 8px;
  border-radius: var(--mk-radius-lg);
  border: 1px solid transparent;
  transition: background var(--mk-dur-fast) var(--mk-ease-out), border-color var(--mk-dur-fast) var(--mk-ease-out);
}
.kp__item--current { background: color-mix(in srgb, var(--blue) 6%, transparent); border-color: color-mix(in srgb, var(--blue) 20%, transparent); }
.kp__mark {
  width: 18px; height: 18px; border-radius: 50%;
  margin-top: 2px;
  border: 2px dashed color-mix(in srgb, var(--blue) 15%, var(--line));
  display: grid; place-items: center;
}
.kp__item--done .kp__mark { background: var(--green); border: 0; color: var(--mk-on-fill); }
.kp__item--current .kp__mark { border: 2px solid var(--blue); border-style: solid; }
.kp__name strong { display: block; font-size: calc(13px * var(--mk-fs-scale)); line-height: 1.45; }
.kp__name small { display: block; margin-top: 2px; font-size: calc(12px * var(--mk-fs-scale)); color: var(--faint); }
.kp__item--current .kp__name small { color: var(--blue-deep); font-weight: 700; }
.kp__time { font-size: calc(12px * var(--mk-fs-scale)); color: var(--faint); border-top: 1px solid var(--line); padding-top: 10px; }

/* ---------- 导师对话 ---------- */
.tutor {
  position: relative;
  display: flex; flex-direction: column;
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--mk-radius-modal);
  overflow: hidden;
  /* 单列布局：tutor 吃掉 .learn__body 的全部高度（2026-10-08 起正文只剩它一个），
     高度由 flex 决定 —— 不再写死 vh 上限。 */
  flex: 1 1 auto;
  min-height: 0;
}
.tutor__scroll {
  --tutor-pad-x: 20px;
  flex: 1; overflow-y: auto;
  padding: 20px var(--tutor-pad-x);
  /* 轮次间距 18 → 13（2026-12-05 课堂走查）：18px 的列表 gap 叠上气泡自身 12px 内衬，
     两段话之间目测 30px 上下，比段落行距宽出一大截——单屏只装得下一两轮，读起来断层、
     得频繁滚屏。13px 与气泡内衬合计约 25px，仍能把「一轮」和「下一轮」分开。 */
  display: flex; flex-direction: column; gap: 13px;
}
/* 有阶段条/板书时，顶部留白交给 .tutor，而不是滚动区自己的 padding：
   sticky 条按 scrollport 顶部吸附，滚动区 padding 会在条上方留一条透明带，
   滚过去的正文就从缝里露出半行字（2026-11-26 目检）。 */
.tutor--phase { padding-top: 10px; }
/* 两节写满：≤640 档的 `.tutor__scroll { padding: 14px }` 在文件后面，单类名压不住它。 */
.tutor .tutor__scroll--phase { padding-top: 0; }
/* 消息从上方开始、向下生长：桌面**刻意不做贴底**（同目标对话页）。
   2026-10-05 曾把窄屏那条贴底规则提到基础档，结果短会话整段对话吊在对话区底部、
   看起来像从下往上长；2026-10-06 用户否掉，回退为窄屏专属（见 ≤1100 档）。 */

/* 消息空态（批20）：居中轻提示，不抢开场卡 */
.tutor__empty {
  margin: auto;
  display: grid;
  justify-items: center;
  gap: 6px;
  text-align: center;
  color: var(--faint);
}
.tutor__empty strong { font-size: calc(15px * var(--mk-fs-scale)); color: var(--muted); }
.tutor__empty p { margin: 0; font-size: calc(13px * var(--mk-fs-scale)); }

/* 首屏开场构图：顶部自然起排并让开场白、材料卡与快选按钮对齐同一阅读列，消除左偏错位。 */
.tutor__scroll--intro { justify-content: flex-start; padding-top: 28px; }
.tutor__scroll--intro .msg--ai,
.tutor__scroll--intro .replies { max-width: 840px; width: 100%; margin-left: auto; margin-right: auto; }
.tutor__scroll--intro .msg--ai .msg__content { width: 100%; }
.tutor__scroll--intro .msg--ai .msg__bubble { width: 100%; max-width: none; }
.msg__material-head { display: flex; align-items: center; justify-content: space-between; gap: var(--wf-space-2); }
.msg__material-collapse { border: 0; background: transparent; color: var(--muted); font-size: calc(12px * var(--mk-fs-scale)); cursor: pointer; padding: 0; }
.msg__material-collapse:hover { color: var(--blue-deep); }
.msg__material-toggle { display: inline-flex; align-items: center; width: fit-content; align-self: flex-start; margin-top: 8px; padding: 5px 12px; border: 1px solid var(--line); border-radius: var(--mk-radius-pill); background: var(--surface); color: var(--muted); font-size: calc(12px * var(--mk-fs-scale)); line-height: 1.4; font-weight: 500; cursor: pointer; transition: border-color .15s, color .15s; }
.msg__material-toggle:hover { border-color: color-mix(in srgb, var(--blue) 40%, var(--line)); color: var(--blue-deep); }

/* 断网提示条：网络断开时固定在对话区顶部 */
.tutor__offline {
  display: flex;
  align-items: center;
  gap: var(--wf-space-2);
  margin: 10px 14px 0;
  padding: 8px 14px;
  border: 1px solid color-mix(in srgb, var(--amber, #d97706) 35%, transparent);
  border-radius: var(--mk-radius-xl);
  /* 2026-12-02 走查：原 transparent 底在消息滚过时会透出正文；吸顶提示条必须不透明。 */
  background: color-mix(in srgb, var(--amber, #d97706) 8%, var(--surface));
  color: var(--amber-ink, #92400e);
  font-size: calc(12.5px * var(--mk-fs-scale));
  font-weight: 600;
  flex: 0 0 auto;
}
.tutor__offline-text { flex: 1; }

/* 恢复进度提示：2026-12-12 头部收口——从页头下的独立大卡降为正文顶部细条，
   随对话滚走，顶部不再有三块堆叠。 */
.tutor__resume {
  display: flex;
  align-items: center;
  gap: var(--wf-space-2);
  margin: 2px 0 6px;
  padding: 4px 2px 8px;
  border: 0;
  border-bottom: 1px dashed color-mix(in srgb, var(--blue) 28%, var(--line));
  border-radius: 0;
  background: transparent;
  color: var(--muted);
  font-size: calc(12.5px * var(--mk-fs-scale));
  flex: 0 0 auto;
}
/* 2026-12-12 390 走查：完整句「已恢复上次学习进度」在窄屏只剩 76px，会折成
   「已恢复上次学 / 习进度」两行；短句 + nowrap 保持一行，完整说法留在 title。 */
.tutor__resume-text { flex: 1; min-width: 0; font-weight: 600; white-space: nowrap; }
@media (max-width: 360px) {
  /* 320 档连短句也放不下：图标 + 两个动作已足够表达，文字让位。 */
  .tutor__resume-text { display: none; }
}
.tutor__resume-go {
  display: inline-flex; align-items: center; gap: 6px;
  border: 0; background: var(--blue); color: var(--text-on-primary);
  font: inherit; font-size: calc(12px * var(--mk-fs-scale)); font-weight: 700;
  padding: 5px 14px; border-radius: var(--mk-radius-pill); cursor: pointer;
  transition: background var(--mk-dur-fast) var(--mk-ease-out), transform var(--mk-dur-fast) var(--mk-ease-out);
}
.tutor__resume-go:hover { background: color-mix(in srgb, var(--blue-deep) 85%, var(--blue)); }
.tutor__resume-go:active:not(:disabled) { transform: scale(0.98); }
.tutor__resume-go:disabled { opacity: 0.6; cursor: default; }
.tutor__resume-restart {
  border: 1px solid color-mix(in srgb, var(--blue) 35%, transparent);
  background: var(--surface);
  color: var(--blue-deep);
  font: inherit; font-size: calc(12px * var(--mk-fs-scale)); font-weight: 700;
  padding: 4px 12px; border-radius: var(--mk-radius-pill); cursor: pointer;
  transition: background var(--mk-dur-fast) var(--mk-ease-out), border-color var(--mk-dur-fast) var(--mk-ease-out), transform var(--mk-dur-fast) var(--mk-ease-out);
}
.tutor__resume-restart:hover { background: color-mix(in srgb, var(--blue) 10%, transparent); }
.tutor__resume-restart:active:not(:disabled) { transform: scale(0.98); }
.tutor__resume-close {
  display: grid; place-items: center;
  width: 44px; height: 44px;
  border: 0; border-radius: var(--mk-radius-sm);
  background: transparent; color: var(--faint);
  cursor: pointer; flex: 0 0 auto;
  transition: background var(--mk-dur-fast) var(--mk-ease-out), color var(--mk-dur-fast) var(--mk-ease-out), transform var(--mk-dur-fast) var(--mk-ease-out);
}
.tutor__resume-close:hover { background: color-mix(in srgb, var(--ink) 6%, transparent); color: var(--muted); }
.tutor__resume-close:active:not(:disabled) { transform: scale(0.98); }
/* 开场景卡片：resumed / 接续 / 重学 / 复习 的结构化开场 */
.finish__contract { margin: 8px 0 0; font-size: calc(12px * var(--mk-fs-scale)); color: var(--muted); }
.finish__gaps { margin: 4px 0 0; font-size: calc(12px * var(--mk-fs-scale)); color: var(--amber-ink); }
/* 结束学习（不计入完成）与「本节完成」共用同一张浮层：必须把「没有计入」写在标题下，
   否则 0/4 知识点 + 绿勾「本节完成」会读成本节已达标（2026-11-20 课堂走查）。 */
.finish__notcounted {
  margin: 2px 0 0;
  padding: 6px 10px;
  border-radius: var(--mk-radius-sm);
  background: var(--canvas);
  color: var(--ink);
  font-size: calc(12.5px * var(--mk-fs-scale));
  font-weight: 600;
  line-height: 1.6;
}

.oscene {
  margin: 10px 14px 0;
  padding: 14px 16px;
  border: 1px solid var(--line);
  border-radius: var(--mk-radius-modal);
  background: var(--surface);
  box-shadow: var(--shadow-sm);
  display: grid; gap: 9px;
  flex: 0 0 auto;
}
.oscene--review { border-color: color-mix(in srgb, var(--blue) 30%, transparent); }
/* 学员已开始互动/进入小测：开场卡折叠为一行摘要，不再挤压对话流 */
.oscene--compact {
  display: flex; align-items: center; gap: var(--wf-space-2);
  min-height: 40px;
  padding: 6px 12px;
  margin: 8px 14px 0;
}
.oscene--compact .oscene__tag { flex: 0 0 auto; }
.oscene__compact-title {
  flex: 0 0 auto; max-width: 42%;
  font-size: calc(13px * var(--mk-fs-scale)); font-weight: 700; color: var(--ink);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.oscene__compact-note {
  flex: 1 1 auto; min-width: 0;
  font-size: calc(12px * var(--mk-fs-scale)); color: var(--faint);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.oscene__expand {
  flex: 0 0 auto; margin-left: auto;
  border: 0; background: none; padding: 4px 2px;
  font: inherit; font-size: calc(12px * var(--mk-fs-scale)); font-weight: 700; color: var(--blue);
  cursor: pointer;
  transition: color var(--mk-dur-fast) var(--mk-ease-out), transform var(--mk-dur-fast) var(--mk-ease-out);
}
.oscene__expand:hover { color: var(--blue-deep); text-decoration: underline; }
.oscene__expand:active:not(:disabled) { transform: scale(0.98); }
/* 续课提示条：一行，净高 ~40px（2026-12-05 课堂走查）。
   原来那张六行卡把聊天区顶下去一大截，内容里三处是复读或剧透；现在只留「上次停在哪」
   加两个出口。左侧信息用常规字号，不加粗、不用强调色——它是读数，不是任务。
   2026-12-12 页头收口：不再画独立圆角卡——页头 / 续课卡 / 阶段条三块并排就是
   「三大块堆在那里」；改成无底无框的一行，与阶段条共用一个视觉组。 */
.resume-line {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 2px 14px 0;
  padding: 2px 0 4px;
  border: 0;
  border-radius: 0;
  background: transparent;
  font-size: calc(12.5px * var(--mk-fs-scale));
  flex: 0 0 auto;
}
.resume-line__where {
  flex: 1 1 auto;
  min-width: 0;
  color: var(--muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.resume-line__go {
  flex: 0 0 auto;
  display: inline-flex; align-items: center; gap: 6px;
  border: 0; background: var(--blue); color: var(--text-on-primary);
  font: inherit; font-size: calc(12px * var(--mk-fs-scale)); font-weight: 700;
  padding: 5px 14px; border-radius: var(--mk-radius-md); cursor: pointer;
  /* 触控下沿 36（2026-12-05 视觉复核）：这行是续课的**主操作**，实测只有 28px 高，
     比项目自己的 lt36=0 硬线还低。用 min-height 抬到 36 而不改 padding——
     视觉密度不变，手指目标达标。 */
  min-height: 36px;
  transition: background var(--mk-dur-fast) var(--mk-ease-out), transform var(--mk-dur-fast) var(--mk-ease-out);
}
.resume-line__go:hover { background: color-mix(in srgb, var(--blue-deep) 85%, var(--blue)); }
.resume-line__go:active:not(:disabled) { transform: scale(0.98); }
.resume-line__go:disabled { opacity: 0.6; cursor: default; }
.resume-line__restart {
  flex: 0 0 auto;
  border: 0; background: none; padding: 4px 6px;
  font: inherit; font-size: calc(12px * var(--mk-fs-scale)); font-weight: 700;
  color: var(--faint); cursor: pointer;
  /* 同上：实测 26px。它是弱出口，但仍是一次真实点击，抬到 36。 */
  min-height: 36px;
  display: inline-flex; align-items: center;
  transition: color var(--mk-dur-fast) var(--mk-ease-out), transform var(--mk-dur-fast) var(--mk-ease-out);
}
.resume-line__restart:hover { color: var(--muted); text-decoration: underline; }
.resume-line__restart:active:not(:disabled) { transform: scale(0.98); }
.resume-line__restart:disabled { opacity: 0.6; cursor: default; }
.oscene__head {
  display: flex; align-items: center; flex-wrap: wrap; gap: var(--wf-space-1) var(--wf-space-2);
  min-width: 0;
}
.oscene__tag {
  flex: 0 0 auto;
  font-size: calc(12px * var(--mk-fs-scale)); font-weight: 800;
  letter-spacing: 0.04em;
  color: var(--blue-deep);
  background: color-mix(in srgb, var(--blue) 10%, transparent);
  border: 1px solid color-mix(in srgb, var(--blue) 30%, transparent);
  padding: 2px 8px; border-radius: var(--mk-radius-pill);
}
.oscene--review .oscene__tag { color: var(--blue-deep); background: color-mix(in srgb, var(--blue) 12%, transparent); border-color: color-mix(in srgb, var(--blue) 32%, transparent); }
.oscene__title {
  margin: 0; flex: 1 1 160px; min-width: 0;
  font-size: calc(15px * var(--mk-fs-scale)); line-height: 1.45; font-weight: 800; color: var(--ink);
}
.oscene__lead { margin: 0; font-size: calc(12.5px * var(--mk-fs-scale)); line-height: 1.65; color: var(--muted); }
/* 上次复盘：读成一段引文，而不是一块灰底故障提示 */
.oscene__summary {
  margin: 0;
  padding: 1px 0 1px 10px;
  border-left: 2px solid color-mix(in srgb, var(--blue) 35%, var(--line));
  font-size: calc(12.5px * var(--mk-fs-scale)); line-height: 1.65;
  color: var(--muted);
}
.oscene__chips { display: flex; flex-wrap: wrap; align-items: center; gap: 5px 6px; }
.oscene__chip-label {
  display: inline-flex; align-items: center; gap: 5px;
  font-size: calc(12px * var(--mk-fs-scale)); font-weight: 700; color: var(--muted);
}
.oscene__chip-label::before {
  content: ''; width: 5px; height: 5px; border-radius: 50%;
  background: var(--amber);
}
.oscene__chip {
  font-size: calc(12px * var(--mk-fs-scale)); font-weight: 600; line-height: 1.5;
  color: var(--ink);
  background: var(--canvas);
  border: 1px solid var(--line);
  padding: 2px 8px; border-radius: var(--mk-radius-pill);
}
.oscene__warn { font-size: calc(12px * var(--mk-fs-scale)); line-height: 1.6; color: var(--amber-ink); }
.oscene__warn span { font-weight: 700; }
.oscene__restart {
  flex: 0 0 auto;
  margin: 0;
  border: 0; background: transparent; color: var(--muted);
  font: inherit; font-size: calc(12px * var(--mk-fs-scale)); font-weight: 600; cursor: pointer;
  padding: 4px 2px;
  transition: color var(--mk-dur-fast) var(--mk-ease-out), transform var(--mk-dur-fast) var(--mk-ease-out);
}
/* 触控热区（2026-12-03 mobile:spec 归零）：实测 48×26，低于 36 的地板。纵向补内边距到 36、
   负外边距抵消增量——文字位置与场景头的行高都不动（横屏窄高时尤其不能白吃高度）。 */
@media (hover: none), (pointer: coarse), (max-width: 1024px) {
  .oscene__restart { padding-block: 9px; margin-block: -9px; }
}
.oscene__restart:hover { color: var(--red-ink); text-decoration: underline; }
.oscene__restart:active:not(:disabled) { transform: scale(0.98); }
.oscene__restart:disabled { opacity: 0.6; cursor: default; }
.oscene__actions { display: flex; align-items: center; gap: 10px 14px; margin-top: 2px; flex-wrap: wrap; }
/* 暗色：底色/描边已全部令牌化，自动翻转，原逐条暗色字面量覆写退役 */
.tutor__jump-bottom {
  /* 锚在输入区上方：原来 bottom:16px 是相对 .tutor 的底部，会压到输入框下方的
     「Enter 发送 · Shift+Enter 换行」提示。2026-11-27：从居中改到右下——居中时
     正好盖在板书图/配图的中轴上，学生看图的最后一眼被按钮挡住。 */
  position: absolute; right: 18px; bottom: 128px;
  /* z-index 5 → 9（2026-11-06 走查）：浮标此前与滚动内容同层，底下的白色气泡文字
     从胶囊上透出来读成重影；抬到消息层之上 + 实色底 + 明确描边/投影，彻底不透字 */
  z-index: 9;
  padding: 7px 14px; border: 1px solid var(--line); border-radius: var(--mk-radius-pill);
  background: var(--surface); color: var(--muted);
  font: inherit; font-size: calc(12px * var(--mk-fs-scale)); font-weight: 700;
  cursor: pointer;
  box-shadow: var(--wf-shadow-overlay);
  animation: v2-jump-in var(--mk-dur-fast) var(--mk-ease-out);
  transition: color 0.15s ease;
}
/* hover 只变色（不再有居中位移，也就不需要保留 transform） */
.tutor__jump-bottom:hover { color: var(--blue); }
/* 2026-12-13 分辨率走查（768 实拍）：浮标与右下角「伴学」球在窄屏重叠，
   回到底部被压住半截。窄屏把浮标左移，让出悬浮球的位置。 */
@media (max-width: 900px) {
  /* 浮动球固定在视口右下，浮标只改 right 会在 390/768 仍与球体交叠；
     统一抬高到球体上方，横向保持贴右。 */
  .tutor__jump-bottom { bottom: 170px; }
}
/* 结束提示条占住输入区上方：回到底部浮标同步抬高，避免压在提示文案上 */
.tutor:has(> .ready) .tutor__jump-bottom { bottom: 214px; }
.msg { display: flex; flex-direction: column; gap: 5px; max-width: 76%; } /* 85→76：与 goal 页同口径收窄对话行（2026-09-27 用户反馈） */
.msg--user { align-self: flex-end; align-items: flex-end; position: relative; }
.msg--user .msg__bubble {
  /* 用户气泡改实色 --blue：蓝→深蓝渐变已随「友好而平」批次退役，
     白字在 #2f6ae0 上对比度约 4.9:1，仍过 AA。 */
  background: var(--blue);
  color: var(--text-on-primary);
  border-radius: var(--mk-radius-xl) var(--mk-radius-xl) var(--mk-radius-xs) var(--mk-radius-xl);
  white-space: pre-wrap;
}
/* 用户消息编辑按钮（hover 显示；触屏常显） */
/* 编辑入口收进 meta 行：你 · 时间（左）… 铅笔（右），hover 消息显现 */
.msg--user .msg__meta { display: inline-flex; align-items: center; gap: 7px; }
.msg--user .msg__edit-btn {
  /* 热区（2026-12-05 视觉复核）：与 V2GoalConversation 对齐到同一口径——桌面档
     20×20 低于本仓 36px 硬线（lt36 预算一律 0），抬到 36 并用负 margin 抵消占位，
     meta 行高度不变；触屏档下面仍是 40。此前两个页面各写一套，课堂页漏了这次对齐。 */
  width: 36px; height: 36px;
  margin: -8px;
  display: inline-grid; place-items: center;
  padding: 0;
  border: 0;
  border-radius: var(--mk-radius-sm);
  background: none;
  color: var(--faint);
  cursor: pointer;
  opacity: 0;
  transition: opacity 0.15s ease, color 0.15s ease;
}
.msg--user:hover .msg__edit-btn { opacity: 1; }
.msg--user .msg__edit-btn:hover { color: var(--blue-deep); }
@media (hover: none) {
  .msg--user .msg__edit-btn {
    opacity: 1;
    /* EG20：触屏触控地板 40（与 AI 操作条 msg-actions 同口径），图标居中 */
    width: 40px;
    height: 40px;
    margin: -10px;
  }
}
/* 编辑态 */
.msg--editing { align-self: flex-end; align-items: flex-end; }
.msg__edit {
  display: grid; gap: 6px;
  min-width: min(320px, 70vw);
}
.msg__edit-input {
  width: 100%;
  border: 1px solid color-mix(in srgb, var(--blue) 40%, transparent);
  border-radius: var(--mk-radius-xl);
  padding: 9px 12px;
  font: inherit; font-size: calc(13.5px * var(--mk-fs-scale)); line-height: 1.6;
  color: var(--ink);
  background: var(--surface);
  resize: vertical;
  outline: none;
  transition: border-color var(--mk-dur-fast) var(--mk-ease-out), box-shadow var(--mk-dur-fast) var(--mk-ease-out);
}
.msg__edit-input:focus {
  border-color: color-mix(in srgb, var(--blue) 55%, transparent);
  box-shadow: var(--mk-focus-ring);
}
.msg__edit-actions { display: flex; gap: var(--wf-space-2); justify-content: flex-end; align-items: center; flex-wrap: wrap; }
/* 追加语义说明（2026-11-21）：让「修正后重发」不再被读成改写历史 */
.msg__edit-hint { margin-right: auto; font-size: calc(12px * var(--mk-fs-scale)); color: var(--muted); }
.msg__edit-save, .msg__edit-cancel {
  font-size: calc(12px * var(--mk-fs-scale)); font-weight: 700;
  padding: 5px 14px;
  border-radius: var(--mk-radius-pill);
  cursor: pointer;
  /* 触控下沿 36（2026-12-05 视觉复核）：编辑态的两个出口实测 28–29px，
     低于本仓 lt36=0 的硬线。它们挂在 span 上（role=button），没有表单控件的
     默认高度，只能显式抬。 */
  min-height: 36px;
  display: inline-flex; align-items: center;
  transition: background var(--mk-dur-fast) var(--mk-ease-out), border-color var(--mk-dur-fast) var(--mk-ease-out), color var(--mk-dur-fast) var(--mk-ease-out), filter var(--mk-dur-fast) var(--mk-ease-out), transform var(--mk-dur-fast) var(--mk-ease-out);
}
.msg__edit-save {
  color: var(--text-on-primary);
  /* 实色主按钮（原蓝渐变退役）；按压反馈用 scale(.98)，替掉原先的 hover 抬升 */
  background: var(--blue);
}
.msg__edit-save:hover { filter: brightness(1.06); }
.msg__edit-save:not(:disabled):active { transform: scale(0.98); }
.msg__edit-cancel {
  color: var(--muted);
  border: 1px solid var(--line);
  background: var(--surface);
}
.msg__edit-cancel:hover { border-color: color-mix(in srgb, var(--blue) 35%, var(--line)); color: var(--ink); background: color-mix(in srgb, var(--ink) 4%, var(--surface)); }
.msg__edit-cancel:active { transform: scale(0.98); }
.msg__bubble {
  padding: 12px 16px;
  /* 2026-11-25 阅读版式：14→14.5、行高 1.65→1.75，段落间距 8→10；
     720px 列宽下中文约 45 字/行，读起来不再像运维日志。 */
  font-size: calc(14.5px * var(--mk-fs-scale)); line-height: 1.75;
  border-radius: var(--mk-radius-xs) var(--mk-radius-xl) var(--mk-radius-xl) var(--mk-radius-xl);
  background: color-mix(in srgb, var(--surface) 72%, var(--blue) 4%); color: var(--ink);
}
.msg--ai .msg__bubble { border: 1px solid color-mix(in srgb, var(--line) 70%, transparent); }
.msg__bubble p { margin: 0 0 10px; }
.msg__bubble p:last-child { margin-bottom: 0; }
.msg--ai { flex-direction: row; align-items: flex-start; gap: 10px; max-width: 94%; }
/* 气泡与紧随其后的「发现卡点」chip 之间 8px（2026-12-05 课堂走查）：chip 是对这一轮的注解，
   不是下一轮，所以要贴得比轮次间距更近——原来 5px 偏挤，chip 像被粘在气泡上，
   看不出它属于哪一轮。 */
.msg--ai .msg__content { display: grid; gap: var(--wf-space-2); min-width: 0; }
/* 教学配图（owner 口径 2026-09-23：图片是一种特殊的文字）——内联在老师回复里的图；
   图只是辅助：文本仍自洽，不看图也能继续。 */
.msg__visuals { display: grid; gap: var(--wf-space-2); }
/* 教师补充材料卡片（批次 E）：轻量、可点、不抢正文视觉 */
.msg__supplement {
  display: grid; gap: 2px; width: 100%; margin-top: 8px; padding: 8px 10px;
  text-align: left; cursor: pointer;
  border: 1px solid var(--line); border-radius: var(--mk-radius-md); /* 圆角阶梯：控件 */
  background: var(--surface); color: inherit;
  transition: border-color var(--mk-dur-fast) var(--mk-ease-out), background var(--mk-dur-fast) var(--mk-ease-out), transform var(--mk-dur-fast) var(--mk-ease-out);
}
.msg__supplement:hover { border-color: var(--blue); background: color-mix(in srgb, var(--blue) 4%, var(--surface)); }
.msg__supplement:active:not(:disabled) { transform: scale(0.98); }
.msg__supplement:focus-visible { outline: 2px solid var(--blue); outline-offset: 2px; }
.msg__supplement-tag {
  justify-self: start; padding: 1px 6px; border-radius: var(--mk-radius-pill);
  background: var(--blue); color: var(--text-on-primary); font-size: calc(12px * var(--mk-fs-scale)); font-weight: 700;
}
.msg__supplement-title { font-size: calc(13px * var(--mk-fs-scale)); font-weight: 700; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.msg__supplement-topic { font-size: calc(12px * var(--mk-fs-scale)); color: var(--muted); }
/* 补充材料弹层 */
.supmodal { position: fixed; inset: 0; z-index: 90; display: flex; align-items: center; justify-content: center; padding: 16px; background: var(--wf-overlay); animation: v2-fade-in var(--mk-dur-fast) var(--mk-ease-out); }
.supmodal__card { width: min(640px, 100%); max-height: calc(80vh / var(--vp-zoom, 1)); display: flex; flex-direction: column; background: var(--surface); border-radius: var(--mk-radius-xl); /* 圆角阶梯：弹层 */ box-shadow: var(--wf-shadow-modal); animation: v2-modal-in var(--mk-dur) var(--mk-ease-out); }
.supmodal__head { display: flex; align-items: center; justify-content: space-between; gap: var(--wf-space-3); padding: 12px 16px; border-bottom: 1px solid var(--line); }
.supmodal__head strong { font-size: calc(14px * var(--mk-fs-scale)); }
.supmodal__close { border: 0; border-radius: var(--mk-radius-sm); background: transparent; font-size: calc(14px * var(--mk-fs-scale)); cursor: pointer; color: var(--muted); transition: background var(--mk-dur-fast) var(--mk-ease-out), color var(--mk-dur-fast) var(--mk-ease-out); }
.supmodal__body { padding: 12px 16px 16px; overflow-y: auto; }
.supmodal__text, .supmodal__loading { margin: 0; font-size: calc(13px * var(--mk-fs-scale)); line-height: 1.7; white-space: pre-wrap; word-break: break-word; color: var(--ink); }
/* 补充资料弹窗已全部令牌化（--surface/--line/--muted/--ink），投影走 --wf-shadow-modal 自动翻转，
   原暗色逐条覆写块退役；仅保留关闭钮 hover 的暗色轻底 */
[data-theme='dark'] .supmodal__close:hover { background: color-mix(in srgb, var(--ink) 8%, transparent); }
.msg__visual { margin: 0; display: grid; gap: var(--wf-space-1); }
.msg__visual-btn {
  display: block; width: 100%; padding: 0; border: 0; background: none;
  cursor: zoom-in; border-radius: var(--mk-radius-md);
}
.msg__visual-btn:focus-visible { outline: 2px solid var(--blue); outline-offset: 2px; }
.msg__visual img {
  display: block; width: auto; height: auto; max-width: 100%; max-height: 320px;
  border: 1px solid var(--mk-line); border-radius: var(--mk-radius-md);
  background: var(--surface);
  transition: border-color var(--mk-dur-fast) var(--mk-ease-out);
}
.msg__visual-btn:hover img, .msg__pic:hover img {
  border-color: color-mix(in srgb, var(--blue) 48%, var(--line));
}
.msg__visual figcaption { font-size: calc(12px * var(--mk-fs-scale)); color: var(--faint); line-height: 1.5; }
/* 用户随消息发的图片（视觉通道 2026-11-12）：缩略图行贴右（与气泡同侧），点击复用
   教学配图的放大层（visualmodal）；图是压缩后的 data URL（≤1280px），缩略图不再放大 */
.msg__visuals--user { display: flex; flex-wrap: wrap; gap: 6px; justify-content: flex-end; }
.msg__pic {
  display: block; padding: 0; border: 0; background: none;
  cursor: zoom-in; border-radius: var(--mk-radius-md);
}
.msg__pic:focus-visible { outline: 2px solid var(--blue); outline-offset: 2px; }
.msg__pic img {
  display: block; width: auto; height: auto; max-width: min(180px, 60vw); max-height: 180px;
  border: 1px solid var(--mk-line); border-radius: var(--mk-radius-md);
  background: var(--surface);
  transition: border-color var(--mk-dur-fast) var(--mk-ease-out);
}
/* 图片加载失败占位（历史图失效等）：不静默烂掉 */
.msg__pic-broken {
  display: inline-flex; align-items: center; padding: 10px 12px;
  font-size: calc(12px * var(--mk-fs-scale)); color: var(--muted);
  border: 1px dashed var(--line); border-radius: var(--mk-radius-md);
  background: var(--mk-surface-2);
}
/* 配图放大层：与结构图/位置线图的放大口径一致，窄屏可看原图 */
.visualmodal {
  position: fixed; inset: 0; z-index: 96; display: flex; flex-direction: column;
  align-items: center; justify-content: center; gap: 10px; padding: 20px;
  background: rgba(15, 23, 42, .78);
  animation: v2-fade-in var(--mk-dur-fast) var(--mk-ease-out);
}
.visualmodal img {
  max-width: calc(94vw / var(--vp-zoom, 1)); max-height: calc(82vh / var(--vp-zoom, 1)); width: auto; height: auto;
  background: var(--surface); border-radius: var(--mk-radius-md); box-shadow: var(--wf-shadow-modal);
  animation: v2-modal-in var(--mk-dur) var(--mk-ease-out);
}
.visualmodal__caption { margin: 0; max-width: 940px; color: var(--text-on-primary); font-size: calc(12.5px * var(--mk-fs-scale)); line-height: 1.5; text-align: center; }
.visualmodal__close {
  position: absolute; top: 14px; right: 14px; width: 36px; height: 36px;
  border: 1px solid color-mix(in srgb, var(--text-on-primary) 35%, transparent); border-radius: 50%;
  background: rgba(15,23,42,.45); color: var(--text-on-primary); font-size: calc(16px * var(--mk-fs-scale)); cursor: pointer;
  transition: background var(--mk-dur-fast) var(--mk-ease-out), border-color var(--mk-dur-fast) var(--mk-ease-out);
}
.visualmodal__close:hover {
  background: rgba(15, 23, 42, 0.72);
  border-color: color-mix(in srgb, var(--text-on-primary) 60%, transparent);
}
/* P3-40（设计评审）：「问流导师 · 00:37」在 73px 窄容器折行断眉标——nowrap 单行；
   时间戳 tabular-nums 定宽不会撑破气泡 */
.msg__meta { font-size: calc(12px * var(--mk-fs-scale)); color: var(--faint); white-space: nowrap; font-variant-numeric: tabular-nums; }

/* 消息入场：新气泡浮出（typing 圆点除外） */
@media (prefers-reduced-motion: no-preference) {
  .msg { animation: msg-in 0.28s cubic-bezier(0.16, 1, 0.3, 1) both; }
  .learn__finishbtn,
  .tutor__offline,
  .tutor__resume,
  .oscene,
  .opening-line,
  .replies,
  .boardrail,
  .composer__pending-item,
  .kp-mask,
  .peer-backdrop { animation: v2-fade-in var(--mk-dur-fast) var(--mk-ease-out); }

  /* 初始化/错误/课堂 三态切换：淡入。
     用 CSS 关键帧而非 Vue Transition —— 关键帧即使不执行，元素也停在默认的可见状态；
     而 Transition 的类是在 rAF 里加的，rAF 不触发会把正文永久留在 opacity:0 / 不挂载。 */
  .learn__stage, .learn__body { animation: stage-fade-in .2s ease; }
  @keyframes stage-fade-in { from { opacity: 0; } }

  /* 检查点：上浮淡入 / 收缩淡出 */
  .cp-enter-active { transition: opacity .25s ease, transform .25s cubic-bezier(0.16, 1, 0.3, 1); }
  .cp-leave-active { transition: opacity .2s ease, transform .2s ease; }
  .cp-enter-from { opacity: 0; transform: translateY(10px); }
  .cp-leave-to { opacity: 0; transform: scale(.98) translateY(-4px); }

  /* 完成浮层：遮罩淡入 + 卡片弹簧弹入 + 对勾弹性 pop */
  .finish-pop-enter-active { transition: opacity .2s ease; }
  .finish-pop-leave-active { transition: opacity .15s ease; }
  .finish-pop-enter-from, .finish-pop-leave-to { opacity: 0; }
  .finish-pop-enter-active .finish__card,
  .finish-pop-enter-active .settle__card { animation: finish-card-in .35s cubic-bezier(0.34, 1.56, 0.64, 1) .05s both; }
  .finish-pop-enter-active .finish__ring svg { animation: finish-check-pop .4s cubic-bezier(0.34, 1.56, 0.64, 1) .2s both; }

  /* 知识点状态过渡：标记底色渐变 + 勾号弹性 pop */
  .kp__mark { transition: background .2s ease, border-color .2s ease; }
  .kp__mark svg { animation: kp-check-pop .25s cubic-bezier(0.34, 1.56, 0.64, 1) both; }

  /* 检查点反馈条：淡入上浮 */
  .checkpoint__feedback { animation: cp-fb-in .2s ease both; }
}
@keyframes msg-in {
  from { opacity: 0; transform: translateY(10px); }
  to { opacity: 1; transform: translateY(0); }
}
@keyframes finish-card-in {
  from { opacity: 0; transform: scale(.92) translateY(10px); }
  to { opacity: 1; transform: none; }
}
@keyframes finish-check-pop {
  from { transform: scale(.4) rotate(-30deg); opacity: 0; }
  to { transform: none; opacity: 1; }
}
@keyframes kp-check-pop {
  from { transform: scale(.4); }
  to { transform: none; }
}
@keyframes cp-fb-in {
  from { opacity: 0; transform: translateY(4px); }
  to { opacity: 1; transform: none; }
}

/* 卡点依据 chip */
.msg__chip {
  display: inline-flex; align-items: center; gap: 5px;
  width: fit-content; max-width: 100%; padding: 4px 10px; border-radius: var(--mk-radius-pill);
  font-size: calc(12px * var(--mk-fs-scale)); font-weight: 700; line-height: 1.5;
  /* chip 放在 grid 布局的 msg__content 里时必须跨全列，否则被挤进窄列竖排 */
  grid-column: 1 / -1;
}
/* 卡点签（2026-11-06 走查）：全圆胶囊 → 6px 小圆角提示条 + 前置 ⚡，
   与同屏的引用微签/小测选项同一套小圆角语言 */
.msg__chip--confuse {
  color: var(--amber-ink);
  background: color-mix(in srgb, var(--wf-color-warning) 12%, transparent);
  border: 1px solid color-mix(in srgb, var(--wf-color-warning) 20%, transparent);
  border-radius: var(--mk-radius-sm);
  margin-top: 6px; margin-bottom: 8px;
}
.msg__chip--confuse svg { flex: none; }

/* 本回合仍在生成（流式中、final 未到）——消息流尾部的轻量状态 chip，诚实口径见模板注释 */
.msg__turnstate { padding: 2px 0 6px; }
.msg__chip--turnstate { color: var(--muted); background: color-mix(in srgb, var(--ink) 5%, transparent); border: 1px solid var(--line); margin-bottom: 8px; font-weight: 600; }
.msg__chip--turnstate i {
  width: 7px; height: 7px; border-radius: 50%;
  background: var(--faint);
  animation: learn-typing 1.2s ease-in-out infinite;
}

/* ---------- 伴学浮窗（问流伴学 · 平台蓝，dock 式不占主对话区） ---------- */
/* 移动端浮窗遮罩：只在小屏出现，盖住主课堂输入区，避免双输入框/双免责声明叠罗汉 */
.peer-backdrop { display: none; }
.peerdock {
  position: fixed; right: 22px; bottom: 132px; z-index: 60;
  /* bottom 抬升避开底部输入区（composer ≈104px + 间距 28px），
     否则 dock 内容高时（长消息）覆盖发送按钮 */
  width: min(340px, calc(100vw - 32px));
  display: grid; grid-template-rows: auto minmax(0, 1fr) auto;
  max-height: 440px;
  background: var(--surface);
  border: 1px solid color-mix(in srgb, var(--blue) 22%, var(--line));
  border-radius: var(--mk-radius-xl); /* 圆角阶梯：弹层 */
  /* 原 0 16px 40px rgba(190,92,26,.14) 是橙色染色投影：按三档中性档改用 overlay
     （悬浮抽屉本就该压住滚动内容，不靠颜色分层）。 */
  box-shadow: var(--wf-shadow-overlay);
  overflow: hidden;
}
.peer-pop-enter-active { transition: opacity 0.28s ease, transform 0.28s cubic-bezier(0.34, 1.56, 0.64, 1); }
.peer-pop-leave-active { transition: opacity 0.18s ease, transform 0.18s ease; }
.peer-pop-enter-from,
.peer-pop-leave-to { opacity: 0; transform: translateY(16px) scale(0.96); }
.peerdock__head {
  display: flex; align-items: center; gap: 10px;
  padding: 11px 14px;
  background: color-mix(in srgb, var(--blue) 5%, var(--surface));
  border-bottom: 1px solid color-mix(in srgb, var(--blue) 14%, var(--line));
}
/* 伴学头像：平台蓝实底 + 白色对话图标，与导师问流同一套品牌色 */
.peerdock__avatar {
  width: 32px; height: 32px; border-radius: 50%; flex: 0 0 auto;
  background: var(--blue);
  display: grid; place-items: center;
}
.peerdock__avatar-icon { color: var(--wf-text-on-primary); }
.peerdock__title { flex: 1; min-width: 0; display: grid; gap: 2px; }
.peerdock__name { display: flex; align-items: center; gap: 6px; min-width: 0; flex: 0 0 auto; white-space: nowrap; }
.peerdock__name strong { font-size: calc(13.5px * var(--mk-fs-scale)); color: var(--ink); white-space: nowrap; }
.peerdock__status {
  display: flex; align-items: center; gap: 5px; min-width: 0;
  font-size: calc(12px * var(--mk-fs-scale)); color: var(--muted);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
/* 副标题一行、超出省略（2026-12-05 课堂走查）：给文字单独一元素接 ellipsis，
   flex 容器上的 text-overflow 对匿名文本不生效，之前是硬裁切。 */
.peerdock__status-text {
  min-width: 0;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.peerdock__status-dot {
  flex: 0 0 auto; width: 6px; height: 6px; border-radius: 50%;
  background: var(--wf-color-success);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--wf-color-success) 18%, transparent);
}
/* 收起键：原生 button（键盘可聚焦、Enter/Space 触发——原 span 无 tabindex，键盘用户
   开窗后只能用鼠标收起）；热区 36px（原 24px 对拇指偏小）。视觉仍是 12px 图标。 */
.peerdock__min {
  flex: 0 0 auto;
  width: 32px; height: 32px; border-radius: 50%;
  display: grid; place-items: center;
  border: 1px solid color-mix(in srgb, var(--blue) 24%, var(--line));
  background: color-mix(in srgb, var(--surface) 70%, transparent);
  padding: 0;
  color: var(--muted); cursor: pointer;
  transition: background var(--mk-dur-fast) var(--mk-ease-out), color var(--mk-dur-fast) var(--mk-ease-out), transform var(--mk-dur-fast) var(--mk-ease-out);
}
.peerdock__min:hover { background: color-mix(in srgb, var(--blue) 10%, transparent); color: var(--ink); }
.peerdock__min:active:not(:disabled) { transform: scale(0.98); }
.peerdock__scroll {
  overflow-y: auto; padding: 14px 12px 12px;
  display: grid; gap: 10px; align-content: start;
  background: var(--canvas);
  /* 顶部 8px 渐隐：滚到底时上一条消息不会被硬切成半截 */
  -webkit-mask-image: linear-gradient(to bottom, transparent 0, #000 18px);
  mask-image: linear-gradient(to bottom, transparent 0, #000 18px);
}
.peerdock__empty {
  padding: 18px 14px;
  font-size: calc(13px * var(--mk-fs-scale)); line-height: 1.6;
  color: var(--muted); text-align: center;
}
.peerdock__msg { display: grid; gap: 3px; justify-items: start; max-width: 100%; }
.peerdock__msg--me { justify-items: end; }
.peerdock__bubble {
  max-width: 100%; padding: 9px 12px;
  font-size: calc(13px * var(--mk-fs-scale)); line-height: 1.6;
  border-radius: var(--mk-radius-xs) var(--mk-radius-xl) var(--mk-radius-xl) var(--mk-radius-xl); /* 圆角阶梯：卡片/弹层 + 内芯尾角 */
  background: color-mix(in srgb, var(--blue) 6%, var(--surface)); color: var(--ink);
  border: 1px solid color-mix(in srgb, var(--blue) 16%, var(--line));
}
.peerdock__msg--me .peerdock__bubble {
  border-radius: var(--mk-radius-xl) var(--mk-radius-xl) var(--mk-radius-xs) var(--mk-radius-xl);
  /* 实色 --blue（原 var(--blue,·)→var(--blue-deep,·) 渐变退役；--blue 挂在 :root，无需 fallback） */
  background: var(--blue);
  color: var(--text-on-primary); border: 0;
}
.peerdock__bubble :deep(p) { margin: 0 0 6px; }
.peerdock__bubble :deep(p:last-child) { margin-bottom: 0; }
.peerdock__bubble--typing { display: inline-flex; gap: var(--wf-space-1); align-items: center; }
.peerdock__bubble--typing i {
  width: 6px; height: 6px; border-radius: 50%; background: var(--faint);
  animation: learn-typing 1.2s ease-in-out infinite;
}
.peerdock__bubble--typing i:nth-child(2) { animation-delay: 0.15s; }
.peerdock__bubble--typing i:nth-child(3) { animation-delay: 0.3s; }
/* .peerdock__meta / .peerdock__strategy / .peerdock__msg > small / .peerdock__ai-note 已删
   （2026-11-06 走查）：伴学策略名已在浮窗副标题「随时找我聊卡点 · 类比迁移」里，每条消息
   再挂一枚琥珀色胶囊 + 「伴学 · 19:31」时间戳是同一信息的三四遍；小窗本就矮，
   一屏的 1/4 被这些重复标签与免责声明吃掉。 */
/* 伴学追问快选：紧凑按钮（2026-11-06 走查）——原来是与气泡同形的大圆角长条，
   分不清「这是消息还是能点的东西」；现在横排、8px 小圆角、带 ↳ 前缀，一眼是按钮 */
.peerdock__follows {
  display: flex; flex-wrap: wrap; align-items: flex-start;
  gap: 6px; margin-top: 4px; padding: 0 2px; width: 100%;
}
.peerdock__follow {
  text-align: left;
  max-width: 100%; padding: 4px 10px;
  font: inherit; font-size: calc(12px * var(--mk-fs-scale)); font-weight: 600; line-height: 1.5; color: var(--blue-deep);
  background: var(--surface);
  border: 1px solid color-mix(in srgb, var(--blue) 28%, var(--line));
  border-radius: var(--mk-radius-md);
  cursor: pointer;
  transition: background var(--mk-dur-fast) var(--mk-ease-out), border-color var(--mk-dur-fast) var(--mk-ease-out), transform var(--mk-dur-fast) var(--mk-ease-out);
}
.peerdock__follow::before { content: '↳'; margin-right: 5px; color: var(--faint); }
[data-theme='dark'] .peerdock__follow {
  background: color-mix(in srgb, var(--blue) 10%, transparent);
  color: var(--blue-ink);
}
.peerdock__follow:hover { background: color-mix(in srgb, var(--blue) 10%, transparent); border-color: color-mix(in srgb, var(--blue) 50%, var(--line)); }
.peerdock__follow:active:not(:disabled) { transform: scale(0.98); }
.peerdock__follow:disabled { opacity: 0.5; cursor: default; }
/* 输入条（2026-11-06 走查）：与主界面同形——发送键内嵌在输入盒右端，圆形成一颗图标钮 */
.peerdock__input {
  display: flex; align-items: center; gap: 6px; padding: 8px 10px;
  border-top: 1px solid var(--line);
  background: var(--surface);
}
.peerdock__input input {
  flex: 1; min-width: 0; height: 38px; padding: 0 12px;
  font: inherit; font-size: calc(13px * var(--mk-fs-scale));
  border: 1px solid var(--line); border-radius: var(--mk-radius-md);
  outline: none;
  background: var(--surface);
  color: var(--ink);
  transition: border-color var(--mk-dur-fast) var(--mk-ease-out), box-shadow var(--mk-dur-fast) var(--mk-ease-out);
}
.peerdock__input input:focus { border-color: color-mix(in srgb, var(--blue) 50%, transparent); box-shadow: var(--mk-focus-ring); }
/* 发送键与主界面同一套材质（2026-12-05 课堂走查）：此前这里是「蓝底 + disabled 时整颗
   opacity: .45」——禁用态还是一颗半透明蓝球，而主输入栏的禁用态是中性灰底浅箭头。
   同一个「发送」动作在两处长得不一样，浮窗看起来像另一个产品。现在两态都对齐
   composer__send：可用 = 平台蓝实底白箭头，不可用 = 中性灰底浅箭头（不再是褪色蓝）。 */
.peerdock__send {
  flex: 0 0 auto;
  width: 32px; height: 32px; padding: 0;
  display: grid; place-items: center;
  border: 0; border-radius: 50%;
  color: var(--text-on-primary); background: var(--blue);
  cursor: pointer;
  transition: background var(--mk-dur-fast) var(--mk-ease-out), color var(--mk-dur-fast) var(--mk-ease-out), filter var(--mk-dur-fast) var(--mk-ease-out), transform var(--mk-dur-fast) var(--mk-ease-out);
}
.peerdock__send:hover:not(:disabled) { filter: brightness(1.06); }
.peerdock__send:active:not(:disabled) { transform: scale(0.98); }
.peerdock__send:disabled {
  background: var(--mk-surface-2);
  color: var(--faint);
  opacity: 1;
  cursor: default;
}
/* 伴学悬浮球：平台蓝，和课堂主按钮同一套品牌色 */
.peerfab {
  position: fixed; right: 22px; bottom: 22px; z-index: 59;
  min-width: 52px; height: 52px; padding: 0 14px 0 12px;
  border: 0; border-radius: var(--mk-radius-pill);
  background: var(--blue);
  /* 原 0 14px 32px rgba(239,125,31,.4) 橙色发光改为 overlay 中性档：
     FAB 常驻压在滚动内容之上，确实需要抬升才能读出来，这是规范允许的例外；
     但颜色必须中性，彩色光晕一律不行。 */
  box-shadow: var(--wf-shadow-overlay);
  display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  cursor: pointer;
  transition: transform 0.18s ease;
}
/* hover 不再抬升也不换投影（两态已无差别），按压反馈留给 :active */
.peerfab:active { transform: scale(0.98); }
.peerfab__icon { color: var(--wf-text-on-primary); flex: 0 0 auto; }
.peerfab__label {
  color: var(--wf-text-on-primary); font-size: calc(12.5px * var(--mk-fs-scale)); font-weight: 800; letter-spacing: 0.02em;
  line-height: 1;
}
.peerfab__dot {
  position: absolute; top: 1px; right: 1px;
  width: 13px; height: 13px; border-radius: 50%;
  background: var(--red); border: 2px solid var(--wf-text-on-primary);
}
.peerfab__hint {
  position: absolute; right: calc(100% + 8px); top: 50%;
  transform: translateY(-50%);
  max-width: 190px;
  padding: 6px 10px;
  border-radius: var(--mk-radius-md);
  background: var(--surface);
  border: 1px solid color-mix(in srgb, var(--blue) 28%, var(--line));
  box-shadow: var(--wf-shadow-raised);
  color: var(--ink); font-size: calc(12px * var(--mk-fs-scale)); font-weight: 700; line-height: 1.4;
  white-space: nowrap;
  pointer-events: none;
}
.peerfab__hint::after {
  content: ''; position: absolute; right: -5px; top: 50%; transform: translateY(-50%) rotate(45deg);
  width: 8px; height: 8px; background: var(--surface);
  border-top: 1px solid color-mix(in srgb, var(--blue) 28%, var(--line));
  border-right: 1px solid color-mix(in srgb, var(--blue) 28%, var(--line));
}
/* 浮窗遮罩：宽度档从 640 提到 1023（2026-11-06 走查）——图 7 那种「伴学直接压在
   蓝色小测卡上、两个亮边框打架」的场景出现在手机宽度，而 641–1023 这档此前完全没有遮罩 */
@media (max-width: 1023px) {
  .peer-backdrop {
    display: block; position: fixed; inset: 0; z-index: 78;
    background: var(--wf-overlay);
  }
}
@media (max-width: 640px) {
  .peerdock {
    left: 10px; right: 10px; bottom: 8px; width: auto; z-index: 80;
    max-height: 64dvh;
    border-radius: var(--mk-radius-xl);
    padding-bottom: env(safe-area-inset-bottom, 0px);
  }
  /* 移动端伴学面板收密度（2026-11-20 用户反馈「UI 太大」）：
     页头和气泡不再按桌面/平板尺寸铺满，头像缩一档、标题与状态并成一行；
     角色标签由悬浮球和标题「问流伴学」承担，窄屏不再重复。 */
  .peerdock__head { padding: 8px 12px; gap: var(--wf-space-2); }
  .peerdock__avatar { width: 28px; height: 28px; }
  .peerdock__title { display: flex; align-items: center; gap: 6px; }
  .peerdock__name strong { font-size: calc(13px * var(--mk-fs-scale)); }
  .peerdock__status { flex: 1 1 auto; min-width: 0; }
  .peerdock__scroll { padding: 10px 10px 8px; gap: var(--wf-space-2); }
  .peerdock__bubble { padding: 7px 10px; font-size: calc(12.5px * var(--mk-fs-scale)); line-height: 1.55; }
  .peerdock__follow { padding: 3px 8px; }
  .peerdock__input { padding: 6px 8px; }
  .peerfab { right: 12px; bottom: calc(104px + env(safe-area-inset-bottom, 0px)); height: 44px; min-width: 44px; padding: 0 12px 0 9px; z-index: 79; }
  /* 小测待答时不再让悬浮球抢卡片宽度：入口收进小测操作行（问伴学），
     卡片恢复满宽，桌面端仍保留右下角浮窗入口 */
  .peerfab--quiz { display: none; }
  /* 结算门禁常驻在输入区上方，右下角悬浮球会压住「继续学习」按钮（2026-11-20 移动端走查）。
     门禁是阻塞操作，收起伴学球；关掉提示后它会自动回来。 */
  .peerfab--gate { display: none; }
  /* 结束提示条同样占据输入区上方，悬浮球原地会压住「完成本节」；
     抬到提示条之上而不是收起——收课后伴学入口仍需可用 */
  .peerfab--ready { bottom: calc(190px + env(safe-area-inset-bottom, 0px)); }
  /* 与「提交」同高（2026-11-20 用户反馈「一大一小」）：
     移动端全局把 .btn-primary 抬到 44 触控档，这里若仍留 36 就会在并排时矮一截。 */
  .checkpoint__actions .checkpoint__peer {
    display: inline-flex; align-items: center; justify-content: center;
    min-height: 44px; padding: 0 14px;
    /* 同卡同色系（2026-11-06 走查）：小测卡已全部转蓝，这颗「问伴学」不再单独用紫 */
    border: 1px solid color-mix(in srgb, var(--blue) 30%, var(--line));
    border-radius: var(--mk-radius-md);
    background: transparent; color: var(--blue-deep);
    font-size: calc(13px * var(--mk-fs-scale)); font-weight: 700; cursor: pointer;
  }
  .checkpoint__actions .checkpoint__peer:active { transform: scale(.98); }
  /* 最后一条消息给右下角伴学球留出空间，避免压住复制键/输入框上沿。
     2026-12-05 视觉复核：这条与 ≤900 档的 `.tutor__scroll { padding: 14px … }` 同权重、
     且被后者（文件位置更靠后）整条覆盖，78px 预留实际从没生效——最后一条消息的
     「复制」键一直压在伴学球下面。两处都按 78px 收口。 */
  .tutor__scroll { padding-bottom: 78px; gap: var(--wf-space-3); }
  /* 触屏操作条常显，40px 点击盒在消息流里会撑出一段空白（2026-11-20 用户反馈「消息间隔太大」）：
     点击盒尺寸不动，用上下负边距把占位收回到 ~28px，图标仍落在气泡下沿外侧。
     选择器带 .tutor 前缀，压过后面基础档的 margin-top: 0。 */
  .tutor .msg__content--actions > .msg-actions { margin-top: -8px; margin-bottom: -8px; }
  .peerfab__hint { max-width: 150px; }
}
/* 平板档（641–1100）伴学球与发送键重叠（2026-12-05 视觉复核实锤）：
   这一档输入区是通栏的，发送键就贴在右端；伴学球用桌面档的 bottom:22px 原地不动，
   于是一整颗 74×52 的球正好扣在 40×40 的发送键上（641/700/768/820 实测命中测试
   均返回 peerfab），点发送实际点开的是伴学窗。≤640 早就把球抬到 104px 避开输入区，
   这一档漏了。按同一思路抬到输入盒之上（板/说话条更高时仍由各自的修饰类再抬）。 */
@media (min-width: 641px) and (max-width: 1100px) {
  .peerfab { bottom: calc(110px + env(safe-area-inset-bottom, 0px)); }
}
/* 窄屏（平板/小窗）：dock 收窄并抬高，避免与底部输入区重叠（长消息上探场景） */
@media (min-width: 641px) and (max-width: 1100px) {
  .peerdock { width: min(300px, calc(100vw - 24px)); right: 12px; bottom: 140px; max-height: 380px; }
}
.msg__code {
  margin: 8px 0 0;
  background: #182338;
  color: #d6e4ff;
  border-radius: var(--mk-radius-lg);
  padding: 12px 14px;
  font-family: var(--mk-mono);
  font-size: calc(12.5px * var(--mk-fs-scale)); line-height: 1.6;
  overflow-x: auto;
}
.msg__bubble--typing { display: inline-flex; gap: 5px; align-items: center; padding: 14px 16px; }
.msg__bubble--typing i {
  width: 7px; height: 7px; border-radius: 50%;
  background: var(--faint);
  animation: learn-typing 1.2s ease-in-out infinite;
}
.msg__bubble--typing i:nth-child(2) { animation-delay: .15s; }
.msg__bubble--typing i:nth-child(3) { animation-delay: .3s; }
@keyframes learn-typing { 0%, 60%, 100% { opacity: .3; transform: translateY(0); } 30% { opacity: 1; transform: translateY(-3px); } }

/* ---------- 知识点操作 ---------- */
.kp-actions {
  padding: 12px 16px;
  border-top: 1px solid var(--line);
  background: color-mix(in srgb, var(--surface) 96%, transparent);
  display: grid; gap: 9px;
}
.kp-actions__label { font-size: calc(12px * var(--mk-fs-scale)); font-weight: 700; color: var(--faint); }
.kp-actions__row { display: flex; gap: 10px; flex-wrap: wrap; }
/* 自我评估二选一：掌握 ✓ 绿实心 / 未理解 ✗ 琥珀描边——语义色一眼可辨 */
.kp-btn {
  display: inline-flex; align-items: center; gap: 6px;
  min-height: 40px; padding: 0 16px;
  border-radius: var(--mk-radius-pill); border: 1px solid transparent;
  font: inherit; font-size: calc(13px * var(--mk-fs-scale)); font-weight: 700;
  cursor: pointer; transition: transform 0.15s ease, background 0.15s ease;
}
/* 原 .kp-btn:hover 的 translateY(-1px) 已删（hover 不得抬升），按压走 :active */
.kp-btn:active { transform: scale(0.98); }
.kp-btn__icon { font-size: calc(14px * var(--mk-fs-scale)); line-height: 1; }
.kp-btn--mastered {
  color: var(--mk-on-fill);
  /* 批次 D：135deg 绿渐变 → 纯色 #15803d。
     不用 --wf-color-success-dark（#28965a，白字 3.75:1 不足 AA）：
     #15803d 对白字 6.13:1 达标，且它就是本仓既有的 --mk-green / --mk-green-fill
     实心绿档（白底文字基线 5.0:1 的那一族），不是新造的颜色。
     掌握态是实心绿本身够醒目，不需要外发光。 */
  background: var(--mk-green-fill);
}
.kp-btn--retry {
  color: var(--amber);
  background: color-mix(in srgb, var(--amber) 10%, transparent);
  border-color: color-mix(in srgb, var(--amber) 32%, transparent);
}
.kp-btn--retry:hover { background: color-mix(in srgb, var(--amber) 18%, transparent); }

/* 动态确认（teaching-turn 输出 confirmCheck）：行动台式卡片按钮，与开场行动台同语言（白卡/蓝主色） */
.kp-actions--dynamic {
  border-top: 1px solid var(--line);
  background: color-mix(in srgb, var(--surface) 96%, transparent);
}
.kp-actions__head { display: flex; align-items: baseline; justify-content: space-between; gap: var(--wf-space-2); padding: 0 2px 9px; }
.kp-actions__kicker { font-size: calc(12px * var(--mk-fs-scale)); font-weight: 800; letter-spacing: 0.04em; color: var(--blue-deep); }
.kp-actions__row--stack { display: grid; grid-template-columns: 1fr; gap: 7px; }
.kp-act {
  display: flex; align-items: center; gap: 10px;
  width: 100%;
  text-align: left;
  padding: 9px 12px;
  border-radius: var(--mk-radius-lg); /* 圆角阶梯：面板 */
  border: 1px solid var(--line);
  background: var(--surface);
  color: var(--ink);
  font: inherit; font-size: calc(13px * var(--mk-fs-scale)); font-weight: 600; line-height: 1.4;
  cursor: pointer;
  transition: border-color 0.16s ease, transform 0.12s ease, box-shadow 0.16s ease;
}
.kp-act__mark {
  flex: 0 0 auto;
  display: grid; place-items: center;
  width: 22px; height: 22px;
  /* 22px 图标底：7px 圆角是档外值（规范最小档 6px），→ --wf-radius-sm；
   批次 D 另把 135deg 绿/橙渐变改为平涂，底色选对白字达 AA 的一档：
   ok #15803d（6.13:1）/ retry #d97706（4.52:1）。
   原渐变起点 --green(#15803d) 与 --amber(#f4aa46) 对白字只有 5.0:1 / 1.97:1，
   后者不达标——22px 方块里的 12px 字按正文标准判。 */
  border-radius: var(--wf-radius-sm);
  font-size: calc(12px * var(--mk-fs-scale)); font-weight: 800;
  color: #fff; /* on-fill 白字：--mk-green-fill/--wf 实底橙族暂无配白令牌（规范缺口 §7.5.2） */
}
.kp-act--ok .kp-act__mark { background: var(--mk-green-fill); }
.kp-act--retry .kp-act__mark { background: #d97706; /* 规范缺口：待 --wf-color-*-fill 补档（§7.5.2 登记） */ }
.kp-act__text { flex: 1; min-width: 0; }
.kp-act__go {
  flex: 0 0 auto;
  color: var(--faint);
  font-weight: 800;
  transition: transform 0.15s ease, color 0.15s ease;
}
.kp-act:hover {
  border-color: color-mix(in srgb, var(--blue) 40%, transparent);
  /* 中性抬升（raised 档）替代原 rgba(23,32,51,.08) 自定义值；抬升的 translateY(-1px) 已删 */
  box-shadow: var(--wf-shadow-raised);
}
.kp-act:hover .kp-act__go { color: var(--blue); transform: translateX(2px); }
.kp-act:active { transform: scale(0.99); }
/* 暗色：底/描边已令牌化（raised 档自动翻转），原逐条字面量覆写退役 */

/* ---------- 检查点（原型 .wf-checkpoint：紫框卡 + 11.5px 标签 + 44px 选项 + 对/错态） ---------- */
/* 小测卡（2026-11-06 走查）：紫 → 品牌蓝。此前外框/选中态用 --accent（紫），
   而卡片里的「提交」是 btn-primary（蓝）——紫框配蓝钮，同屏两套交互色。
   高度同步压缩：内边距 13/14 → 12/14、行距 8 → 6，选项 44 → 36。 */
.checkpoint {
  /* 与上方「发现卡点」chip 留出呼吸位：小测卡紧贴时会把 chip 下沿压掉一截 */
  margin: 8px 14px 0;
  padding: 12px 14px;
  border: 1px solid color-mix(in srgb, var(--blue) 26%, transparent);
  background: color-mix(in srgb, var(--blue) 5%, var(--surface));
  border-radius: var(--mk-radius-modal);
  display: grid; gap: 6px;
}
.checkpoint--attention {
  animation: cp-attention 1.6s ease;
  border-color: color-mix(in srgb, var(--wf-color-warning) 60%, transparent);
}
/* 收束确认卡（2026-12-10）：与小测卡同槽位、同边距；语气是「提议」不是「判定」，
   用品牌蓝细边 + 中性底，让两颗动作（结算/继续）等权，不替学员做决定。 */
.closure {
  margin: 8px 14px 0;
  padding: 12px 14px;
  border: 1px solid color-mix(in srgb, var(--blue) 26%, transparent);
  background: var(--surface);
  border-radius: var(--mk-radius-modal);
  display: grid;
  gap: 8px;
}
.closure__head { display: grid; gap: 4px; }
.closure__head strong { font-size: calc(13.5px * var(--mk-fs-scale)); line-height: 1.5; }
.closure__badge {
  justify-self: start;
  font-size: calc(11.5px * var(--mk-fs-scale));
  font-weight: 600;
  color: var(--blue-deep);
  background: color-mix(in srgb, var(--blue) 10%, transparent);
  border-radius: 999px;
  padding: 2px 8px;
}
.closure__facts {
  margin: 0;
  padding-left: 16px;
  display: grid;
  gap: 3px;
  font-size: calc(12.5px * var(--mk-fs-scale));
  color: var(--muted);
}
.closure__actions { display: flex; gap: 8px; align-items: center; }
@keyframes cp-attention {
  0%, 100% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--wf-color-warning) 0%, transparent); }
  35% { box-shadow: 0 0 0 4px color-mix(in srgb, var(--wf-color-warning) 28%, transparent); }
}
.checkpoint__head { display: grid; gap: 6px; }
/* 头部一行：左「小测」签、右「跳过」——把原来独占一行的跳过收进标题行 */
.checkpoint__head-top { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.checkpoint__skip {
  font-size: calc(12px * var(--mk-fs-scale)); font-weight: 600; color: var(--faint);
  padding: 4px 6px; margin-right: -6px;
  border-radius: var(--mk-radius-sm);
  cursor: pointer;
  transition: color var(--mk-dur-fast) var(--mk-ease-out), background var(--mk-dur-fast) var(--mk-ease-out), transform var(--mk-dur-fast) var(--mk-ease-out);
}
.checkpoint__skip:hover { color: var(--blue-deep); background: color-mix(in srgb, var(--blue) 8%, transparent); }
.checkpoint__skip:active:not(:disabled) { transform: scale(0.98); }
.checkpoint__head strong { font-size: calc(13.5px * var(--mk-fs-scale)); line-height: 1.5; }
.checkpoint__head code { background: color-mix(in srgb, var(--blue) 10%, transparent); color: var(--blue-deep); padding: 1px 6px; border-radius: var(--mk-radius-sm); font-size: calc(12.5px * var(--mk-fs-scale)); }
/* 标签是纯文字（原型 .wf-checkpoint__label 不做胶囊），蓝字 + 字距 */
.checkpoint__voided {
  margin: 6px 0 0;
  font-size: calc(13px * var(--mk-fs-scale)); line-height: 1.5; color: var(--muted);
}
.checkpoint__badge {
  width: fit-content;
  font-size: calc(12px * var(--mk-fs-scale)); font-weight: 800; letter-spacing: .05em;
  color: var(--blue-deep);
  padding: 0; border: 0; background: none;
}
.checkpoint__input {
  border: 1px solid var(--line);
  border-radius: var(--mk-radius-lg);
  padding: 10px 12px;
  /* 学生答题写的是自然语言，跟全站正文；等宽只给代码/ID */
  font-family: var(--mk-sans);
  font-size: calc(13px * var(--mk-fs-scale));
  color: var(--ink);
  resize: none; outline: none;
  background: var(--surface);
  transition: border-color var(--mk-dur-fast) var(--mk-ease-out), box-shadow var(--mk-dur-fast) var(--mk-ease-out);
}
.checkpoint__input:focus {
  border-color: var(--blue);
  box-shadow: var(--mk-focus-ring);
}
.checkpoint__actions { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; }
.checkpoint__peer { display: none; }

/* ---------- 完课入口 ----------
   整宽 .lesson-cta（原型 #wfFinishLesson：快捷回复之后、输入条之前）2026-10-06 退役：
   压在输入流上方。完课入口最终收敛到顶栏「完成本节」一处（.learn__finishbtn）。 */

/* ---------- 输入区（对齐原型 .wf-composer：760 居中收纳盒 + focus-within 光环） ---------- */
.composer {
  display: grid; gap: 6px; justify-items: center;
  padding: 10px 16px calc(10px + env(safe-area-inset-bottom, 0px));
  border-top: 1px solid var(--line);
  background: color-mix(in srgb, var(--surface) 96%, transparent);
}
.composer__box {
  display: flex; align-items: center; gap: var(--wf-space-2);
  width: 100%;
  /* min-width:0（2026-12-12 320px 走查）：它同时是 .composer 网格的直接子项，
     网格项的自动最小尺寸取 min-content——输入框的固有宽度（默认 cols）会把整列撑到
     305px，320 宽下输入盒与提示行一起右溢 10px、发送键被裁掉一角。允许收缩后归位。 */
  min-width: 0;
  max-width: 760px;
  min-height: 54px;
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--mk-radius-xl);
  padding: 6px 6px 6px 16px;
  /* 原 0 6px 20px color-mix(in srgb, var(--ink) 6%, transparent) 是墨色染色投影
     （暗色下会翻成发光），按三档中性档改用 raised 档。 */
  box-shadow: var(--wf-shadow-raised);
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}
/* 聚焦：柔和提示 —— 细蓝边 + 全站唯一一圈（替代原按内容切换的整圈硬蓝边） */
.composer__box:focus-within {
  border-color: color-mix(in srgb, var(--blue) 55%, transparent);
  box-shadow: var(--mk-focus-ring);
}
.composer__textarea {
  flex: 1; border: 0; outline: none; resize: none;
  /* min-width:0（2026-11-28 320px 走查）：flex/grid 子项默认 min-width:auto，长占位/长词
     会把 min-content 撑到超出容器——320 下输入盒与提示行一起溢出 9px。允许收缩后归位。 */
  min-width: 0;
  font: inherit; font-size: calc(14px * var(--mk-fs-scale)); line-height: 1.5;
  color: var(--ink); background: transparent;
  padding: 7px 0; max-height: 120px; align-self: center;
}
.composer__count { font-size: calc(12px * var(--mk-fs-scale)); color: var(--faint); align-self: center; font-variant-numeric: tabular-nums; }
/* 输入框自身的 :focus-visible 硬描边退役（2026-10-08 用户侧走查 #69）：v2.css 的全局焦点环是
   直角 2px outline，套在 16px 圆角输入盒里叠成「两个框」。焦点提示只保留外层
   .composer__box:focus-within 的那一圈 --mk-focus-ring。两级类是为了压过
   .v2-page :is(...):focus-visible 的 (0,3,0)。 */
.composer__box .composer__textarea:focus-visible { outline: none; }
.composer__send {
  /* 32×32 正圆（2026-11-06 走查）：原先 42×42/r12 是「大方块」，生成中的停止态同尺寸但
     显色更重，看起来比盒子还大一圈；发送与停止现在完全同形，只换底色。
     触屏档在 ≤900 媒体块里回到 40（触控下沿）。 */
  width: 32px; height: 32px; border-radius: 50%;
  display: grid; place-items: center;
  /* 实色 --blue（蓝渐变与 28% 发光一并退役） */
  background: var(--blue);
  color: var(--text-on-primary); cursor: pointer;
  flex: 0 0 auto;
  transition: background 0.15s ease, transform 0.15s ease;
}
.composer__send:not(.composer__send--off):hover { filter: brightness(1.06); }
.composer__send:not(.composer__send--off):active { transform: scale(0.98); }
.composer__send--off { background: var(--mk-surface-2); color: var(--faint); cursor: default; }
/* 生成中：同一按钮切换为红色停止态（主流聊天交互，替代原独立 stop-btn）。
   批次 D：红色 28%/36% 两档发光与 135deg 渐变底一并退役 → 纯色危险档。
   取 --wf-color-danger-dark（#d95054）：规范的危险色 #ef757e 对白字仅 3.2:1
   不足 AA，深一档 4.6:1 达标。停止键靠「更深」而非「更亮」表达。 */
/* 停止生成（2026-12-05 走查）：此前是亮珊瑚红实心圆，与目标规划页同一颗突兀的红球——
   停止是「收回一个动作」，不是危险操作，用危险色会把正常等待读成出错。
   改为中性暗灰底 + 白方块（暗色 Quiet UI：不抢眼、不报警）。 */
.composer__send--stop {
  /* 2026-12-12 暗色走查：此前用 --mk-ink 当底色——暗色主题里 ink 近白，
     白箭头/白方块落在近白圆上几乎看不见（截图为证）。与目标规划页同口径：
     ink 26% 混 surface，两个主题都得到可读的中性暗灰。 */
  background: color-mix(in srgb, var(--ink) 26%, var(--surface));
  color: var(--text-on-primary);
}
.composer__send--stop:hover { background: color-mix(in srgb, var(--ink) 36%, var(--surface)); }
.composer__send--stop:active:not(:disabled) { transform: scale(0.98); }
.composer__hint {
  display: flex; align-items: center; justify-content: center;
  gap: var(--wf-space-3); flex-wrap: wrap;
  width: min(100%, 760px);
  font-size: calc(12px * var(--mk-fs-scale)); line-height: 1.5; color: var(--faint);
}
.composer__hint :deep(.ai-note) {
  font-size: calc(12px * var(--mk-fs-scale)); line-height: 1.5;
}
.composer__hint--single { justify-content: center; }
.composer__hint-note { flex: 0 0 auto; }
/* 2026-11-06 走查：这一行原先 flex-end 贴右，读起来既没居中也没贴边（右侧还留着
   与输入盒同宽的 760 上限，于是在宽屏上「偏在右半边」）。与输入盒同宽居中。 */
/* 键盘提示只在有键盘的档位出现（原型 .wf-composer__hint 同款 ≥1024 才显示） */
@media (max-width: 1023px) {
  .composer__hint > .composer__hint-note { display: none; }
}

/* ---------- composer 图片附件（用户发图给 AI 导师 · 视觉通道 2026-11-12） ---------- */
/* 图片入口：与发送键同档 32px 正圆，灰阶幽灵态（次级操作，不与发送抢视觉） */
.composer__img-btn {
  width: 32px; height: 32px; flex: 0 0 auto;
  display: grid; place-items: center; padding: 0;
  border: 0; border-radius: 50%;
  background: none; color: var(--muted); cursor: pointer;
  transition: color 0.15s ease, background 0.15s ease, transform 0.15s ease;
}
.composer__img-btn:hover:not(:disabled) {
  color: var(--blue);
  background: color-mix(in srgb, var(--blue) 8%, transparent);
}
.composer__img-btn:active:not(:disabled) { transform: scale(0.98); }
.composer__img-btn:disabled { color: var(--faint); cursor: default; }
.composer__img-btn:focus-visible { outline: 2px solid var(--blue); outline-offset: 2px; }
/* 待发图片 chips（发送前预览）：与输入盒同宽、贴左排布；小图 + 悬浮删除角标 */
.composer__pending {
  display: flex; flex-wrap: wrap; align-items: center; gap: 10px;
  width: min(100%, 760px);
}
.composer__pending-item { position: relative; display: block; }
.composer__pending-item img {
  display: block; width: 64px; height: 64px; object-fit: cover;
  border: 1px solid var(--line); border-radius: var(--mk-radius-sm);
  background: var(--mk-surface-2);
}
.composer__pending-del {
  position: absolute; top: -6px; right: -6px;
  width: 20px; height: 20px; display: grid; place-items: center;
  padding: 0; border: 1px solid var(--line); border-radius: 50%;
  background: var(--surface); color: var(--muted);
  font-size: var(--mk-fs-micro); line-height: 1; cursor: pointer;
  transition: color 0.15s ease, border-color 0.15s ease, transform 0.15s ease;
}
.composer__pending-del:hover { color: var(--wf-color-danger-dark); border-color: var(--wf-color-danger-dark); }
.composer__pending-del:active:not(:disabled) { transform: scale(0.98); }
.composer__pending-del:focus-visible { outline: 2px solid var(--blue); outline-offset: 2px; }
.composer__pending-note { font-size: calc(12px * var(--mk-fs-scale)); color: var(--faint); font-variant-numeric: tabular-nums; }

/* 按钮基座单源：v2.css 的 .v2-page .btn-primary / .btn-ghost（32px 高 / 0 14px 内衬 /
   --mk-radius-md / 13px 字）。本页原有一份 10~11px 竖内衬 + 16px 圆角的旧副本
   （2026-11-06 UI 排查 §1），与全局同优先级 (0,2,0) 而后加载——实机上一直是这份旧值在赢。
   删除后由全局统一定档，本页只留自己的变体（如 .proposal__foot 的定宽比例）。 */

/* ---------- 完成浮层 ---------- */
.finish {
  position: absolute; inset: 0;
  display: grid; place-items: center;
  padding: 24px;
  /* 批次 D（2026-10-02）：backdrop-filter: blur(2px) 已删，规范材质一律平面。
     遮罩走 var(--canvas) 混色：亮色下浅纱、暗色下暗纱，随主题自动翻转
     （等价原 rgba(244,247,252,.72) / 暗色 rgba(15,22,32,.78) 双写字面量）。 */
  background: color-mix(in srgb, var(--canvas) 76%, transparent);
  z-index: 5;
}
.finish__card {
  width: min(480px, 100%);
  background: var(--surface);
  border: 1px solid color-mix(in srgb, var(--wf-color-success) 30%, transparent);
  border-radius: var(--mk-radius-xl); /* 圆角阶梯：弹层 */
  box-shadow: var(--mk-shadow-modal); /* 模态档 */
  padding: 28px;
  display: grid; gap: 14px; justify-items: center; text-align: center;
}
.finish__ring {
  width: 52px; height: 52px; border-radius: 50%;
  background: var(--wf-color-success-bg);
  color: var(--green);
  display: grid; place-items: center;
  box-shadow: 0 0 0 8px color-mix(in srgb, var(--wf-color-success) 7%, transparent);
}
.finish__card h2 { margin: 0; font-size: calc(20px * var(--mk-fs-scale)); }
.finish__card p { margin: 0; font-size: calc(13.5px * var(--mk-fs-scale)); color: var(--muted); line-height: 1.7; }
.finish__stats { display: flex; gap: 18px; font-size: calc(12px * var(--mk-fs-scale)); color: var(--muted); }
.finish__stats b { color: var(--ink); font-size: calc(15px * var(--mk-fs-scale)); margin-right: 3px; font-variant-numeric: tabular-nums; }
.finish__actions { display: flex; gap: var(--wf-space-3); flex-wrap: wrap; justify-content: center; }
/* 结算成功后自动进入反馈：倒计时常驻可见，且给「留在此页」这个明确出口 */
.finish__auto {
  margin: 0; display: inline-flex; align-items: center; gap: var(--wf-space-2); flex-wrap: wrap;
  justify-content: center; font-size: calc(12.5px * var(--mk-fs-scale)); color: var(--muted);
  font-variant-numeric: tabular-nums;
}
.finish__stay {
  border: 0; background: none; padding: 2px 0;
  font-size: calc(12.5px * var(--mk-fs-scale)); font-weight: 700; color: var(--blue);
  cursor: pointer; text-decoration: underline; text-underline-offset: 2px;
  transition: color var(--mk-dur-fast) var(--mk-ease-out);
}
.finish__stay:hover { color: var(--blue-deep); }

/* ---------- 结算进度浮层（#115：60s 静默 → 可见阶段 + 计时） ---------- */
.settle {
  position: absolute; inset: 0;
  display: grid; place-items: center;
  padding: 24px;
  background: color-mix(in srgb, var(--canvas) 82%, transparent);
  z-index: 6;
}
.settle__card {
  width: min(440px, 100%);
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--mk-radius-xl);
  box-shadow: var(--mk-shadow-modal);
  padding: 26px 26px 24px;
  display: grid; gap: 14px; justify-items: center; text-align: center;
}
.settle__ring {
  width: 48px; height: 48px; border-radius: 50%;
  display: grid; place-items: center;
  background: color-mix(in srgb, var(--blue) 10%, var(--surface));
  color: var(--blue);
}
.settle__spin {
  display: inline-block; width: 22px; height: 22px; border-radius: 50%;
  border: 2.5px solid color-mix(in srgb, var(--blue) 20%, transparent);
  border-top-color: var(--blue);
  animation: settle-spin .7s linear infinite;
}
.settle__spin--sm { width: 12px; height: 12px; border-width: 2px; }
@keyframes settle-spin { to { transform: rotate(360deg); } }
.settle__card h2 { margin: 0; font-size: calc(18px * var(--mk-fs-scale)); }
.settle__steps {
  width: 100%; margin: 2px 0 0; padding: 12px 14px;
  list-style: none; display: grid; gap: 10px;
  border: 1px solid var(--line); border-radius: var(--mk-radius-lg);
  background: color-mix(in srgb, var(--canvas) 45%, var(--surface));
  text-align: left;
}
.settle__step { display: flex; align-items: center; gap: 10px; font-size: calc(13px * var(--mk-fs-scale)); color: var(--muted); transition: color var(--mk-dur-fast) var(--mk-ease-out); }
.settle__step--active { color: var(--ink); font-weight: 600; }
.settle__step--done { color: var(--muted); }
.settle__mark {
  width: 20px; height: 20px; flex: none;
  display: grid; place-items: center; border-radius: 50%;
  border: 1px solid var(--line); background: var(--surface); color: var(--green);
  transition: border-color var(--mk-dur-fast) var(--mk-ease-out), background var(--mk-dur-fast) var(--mk-ease-out);
}
.settle__step--active .settle__mark { border-color: color-mix(in srgb, var(--blue) 40%, var(--line)); }
.settle__step--done .settle__mark { border-color: color-mix(in srgb, var(--green) 38%, var(--line)); background: color-mix(in srgb, var(--green) 10%, var(--surface)); }
.settle__dot { width: 6px; height: 6px; border-radius: 50%; background: var(--line); }
.settle__label { flex: 1 1 auto; min-width: 0; }
.settle__state { font-size: var(--mk-fs-micro); font-weight: 700; color: var(--blue); flex: none; }
.settle__meta { margin: 0; font-size: calc(12.5px * var(--mk-fs-scale)); color: var(--muted); font-variant-numeric: tabular-nums; }
.settle__note {
  margin: 0; padding-top: 10px; border-top: 1px dashed var(--line);
  font-size: calc(12px * var(--mk-fs-scale)); color: var(--muted); line-height: 1.7;
}

/* ---------- 结算门禁常驻提示（替代 4s toast） ---------- */
.gate {
  display: flex; align-items: flex-start; gap: 10px;
  margin: 8px 14px 0; padding: 11px 12px;
  border: 1px solid var(--wf-color-warning-border);
  background: var(--wf-color-warning-bg);
  border-radius: var(--mk-radius-lg);
}
.gate__icon {
  width: 20px; height: 20px; flex: none; margin-top: 1px;
  display: grid; place-items: center; border-radius: 50%;
  background: var(--mk-amber-fill); color: var(--mk-on-fill);
  font-size: calc(12px * var(--mk-fs-scale)); font-weight: 800; line-height: 1;
}
.gate__body { flex: 1 1 auto; min-width: 0; display: grid; gap: 3px; }
.gate__body strong { font-size: calc(13px * var(--mk-fs-scale)); color: var(--ink); }
.gate__body p { margin: 0; font-size: calc(12.5px * var(--mk-fs-scale)); color: var(--muted); line-height: 1.6; }
/* 按 409 原因细分的引导行：比原因原文（muted）略重，指向「现在该做什么」 */
.gate__guide { color: var(--ink); }
/* 缺口名单：短、可核对，不抢主按钮 */
.gate__gaps { color: var(--amber-ink); font-size: calc(12.5px * var(--mk-fs-scale)); font-weight: 600; }
.gate__actions { display: flex; align-items: center; gap: 6px; flex: none; }
.gate__go {
  border: 0; border-radius: var(--mk-radius-pill); padding: 7px 12px;
  background: var(--mk-amber-fill); color: var(--mk-on-fill);
  font-size: calc(12.5px * var(--mk-fs-scale)); font-weight: 700; cursor: pointer;
  transition: filter var(--mk-dur-fast) var(--mk-ease-out), transform var(--mk-dur-fast) var(--mk-ease-out);
}
.gate__go:hover { filter: brightness(1.06); }
.gate__go:active:not(:disabled) { transform: scale(0.98); }
/* 「仍然完成结算」：与「去回答」同域但低一级权重（描边文字钮）——它是一条明确但非首选的出口，
   主路径仍是先回答。与「返回」类次级动作同口径，不用第二颗实心块抢注意力。 */
.gate__still {
  border: 1px solid var(--wf-color-warning-border);
  border-radius: var(--mk-radius-pill); padding: 6px 11px;
  background: transparent;
  color: var(--ink); font-size: calc(12.5px * var(--mk-fs-scale)); font-weight: 600; cursor: pointer;
  transition: background var(--mk-dur-fast) var(--mk-ease-out), transform var(--mk-dur-fast) var(--mk-ease-out);
}
.gate__still:hover { background: color-mix(in srgb, var(--ink) 6%, transparent); }
.gate__still:active:not(:disabled) { transform: scale(0.98); }
/* 持久出口「结束学习（不计入完成）」：所有门禁同一颗，描边中性色，低于「去回答」主路径。 */
.gate__end {
  border: 1px solid var(--line);
  border-radius: var(--mk-radius-pill); padding: 6px 11px;
  background: transparent;
  color: var(--muted); font-size: calc(12.5px * var(--mk-fs-scale)); font-weight: 600; cursor: pointer;
  transition: background var(--mk-dur-fast) var(--mk-ease-out), color var(--mk-dur-fast) var(--mk-ease-out), transform var(--mk-dur-fast) var(--mk-ease-out);
}
.gate__end:hover:not(:disabled) { background: color-mix(in srgb, var(--ink) 6%, transparent); color: var(--ink); }
.gate__end:active:not(:disabled) { transform: scale(0.98); }
.gate__end:disabled { opacity: .55; cursor: default; }
.gate__close {
  width: 26px; height: 26px; border: 0; border-radius: 50%;
  background: transparent; color: var(--muted);
  font-size: calc(12px * var(--mk-fs-scale)); cursor: pointer;
  transition: background var(--mk-dur-fast) var(--mk-ease-out), color var(--mk-dur-fast) var(--mk-ease-out), transform var(--mk-dur-fast) var(--mk-ease-out);
}
.gate__close:hover { background: color-mix(in srgb, var(--ink) 8%, transparent); color: var(--ink); }
.gate__close:active:not(:disabled) { transform: scale(0.98); }
/* 结束提示条：完成条件满足后常驻在输入区上方，用成功色轻提示，不抢小测/门禁 */
.ready {
  margin: 8px 14px 0;
  padding: 9px 12px;
  display: flex; align-items: center; gap: var(--wf-space-3);
  border: 1px solid color-mix(in srgb, var(--green) 32%, var(--line));
  border-radius: var(--mk-radius-lg);
  background: color-mix(in srgb, var(--green) 7%, var(--surface));
  flex: 0 0 auto;
}
.ready__body { flex: 1 1 auto; min-width: 0; display: grid; gap: 2px; }
.ready__body strong { font-size: calc(13px * var(--mk-fs-scale)); color: var(--ink); }
.ready__body span { font-size: calc(12px * var(--mk-fs-scale)); line-height: 1.5; color: var(--muted); }
.ready__go { flex: 0 0 auto; }
/* 契约未过：用暖色说明「还差终检」，但不给会失败的完成动作 */
.ready--blocked {
  border-color: color-mix(in srgb, var(--amber) 35%, var(--line));
  background: color-mix(in srgb, var(--amber) 7%, var(--surface));
}
.ready--blocked .ready__body strong { color: var(--amber-ink); }
.gate-pop-enter-active, .gate-pop-leave-active { transition: opacity .18s ease, transform .18s ease; }
.gate-pop-enter-from, .gate-pop-leave-to { opacity: 0; transform: translateY(4px); }

/* 沉浸学习页无底部导航：v2.css 的移动端 .v2-page { padding-bottom: calc(72px + env()) }
   对本页是纯空白，901~1100 段此前漏覆盖（底部 72px 死空间），提到 ≤1100 统一清零。 */
@media (max-width: 1100px) {
  .learn { padding-bottom: 0; }
}

@media (max-width: 900px) {
  /* 锁定视口高度：整页不滚动，tutor 内部滚动、composer 吸底，消除底部空白。
     flex-grow:0 必须显式置零——.v2-page 全局 flex:1 会把 height:100dvh 拉伸到内容高度。
     2026-12-05 视觉复核：这一档此前只读 --vvh 不扣 --wf-anb-h，而 ≥1024 的基档是扣了的。
     公告条一出现（实测 41px），课堂页就比视口高 41px：整条输入区被推到屏幕外，只剩一颗
     fixed 定位的伴学球还留在视口里，看着像「伴学压住了发送键」。这里与基档同口径扣掉公告条。 */
  .learn { height: calc((var(--vvh, 100dvh) - var(--wf-anb-h, 0px)) / var(--vp-zoom, 1)); min-height: 0; flex: 0 0 auto; padding-bottom: 0; }
  .learn__body {
    flex: 1;
    min-height: 0;
    padding: 8px 10px 10px;
    gap: 10px;
  }
  .oscene__compact-title { max-width: 58%; }
  .oscene__compact-note { display: none; }
  /* 触屏档返回钮 36×36（触控下沿），形状仍是桌面那枚 8px 小圆角方块 —
     不再单独换成圆形（同一颗按钮在两档两种长相，正是本次走查要收的问题） */
  .learn__back {
    width: 36px; height: 36px; padding: 0; flex: 0 0 auto;
    border-radius: var(--mk-radius-md);
  }
  .learn__back:hover { background: color-mix(in srgb, var(--blue) 8%, transparent); }
  /* 移动端 tutor 撑满可用高度：聊天区内部滚动、composer 吸底，消除滚动到底的底部空白 */
  .tutor { max-height: none; min-height: 0; flex: 1 1 auto; }
  /* overscroll-behavior:contain 隔断滚动链——消息列表滚到边缘时不再触发整页橡皮筋
     （本页 height:100dvh 不随文档滚动，iOS 上链式滚动会带动整页回弹） */
  .tutor__scroll { flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain; }
  /* iOS Safari 聚焦 <16px 的输入框会触发视口自动放大，打完字还要 pinch 收回——移动端提到 16px。 */
  .composer__textarea { font-size: calc(16px * var(--mk-fs-scale)); padding: 6px 0; }
  /* 占位符压到 15px（2026-09-26 用户：「随时提问这几个字非常的大」）：textarea 本身必须
     留 16px 防 iOS 聚焦缩放，只能压 placeholder——与目标对话页同款口径。 */
  .composer__textarea::placeholder { font-size: calc(15px * var(--mk-fs-scale)); }
  .composer__attach { margin-top: 4px; }
  .composer__send { width: 44px; height: 44px; } /* 触屏 hit area 44（桌面 32 圆形） */
  .composer__img-btn { width: 44px; height: 44px; } /* 同上：图片入口触屏 hit area 44 */
  /* 顶栏三颗控件视觉仍保持 32/36 的紧凑档，热区外扩到 44：390 下同时放返回、
     标题、完成、知识点、菜单，直接放大盒子会把标题挤没（2026-12-11 C 端移动走查）。 */
  .learn__back,
  .learn__finishbtn,
  .learn__kpbtn,
  .learn__head-right :deep(.imm-menu__btn) { position: relative; }
  .learn__back::before,
  .learn__finishbtn::before,
  .learn__kpbtn::before,
  .learn__head-right :deep(.imm-menu__btn)::before {
    content: '';
    position: absolute;
    inset: -4px;
  }
  /* 触屏没有键盘快捷键提示：这行是「Enter 发送 · Shift+Enter 换行」+ AI 声明，不隐藏的话两者
     在 340px 里折成两行（hint 行 17→33px）。隐藏后只剩声明，居中与入口页 .goal__ai-note 一致。 */
  .composer__hint > .composer__hint-note { display: none; }
  .composer__hint { flex-wrap: nowrap; justify-content: center; }
  /* 移动端头部：单行紧凑 —— 标题占主列可截断，右侧「完成/知识点/⋯」同行 */
  .learn__head {
    grid-template-columns: auto minmax(0, 1fr) auto;
    grid-template-rows: auto;
    gap: 0 var(--wf-space-2);
    padding: 8px 10px;
  }
  /* 窄屏不画竖线（2026-11-06）：一行里已有「返回钮 36 + 标题 + 三颗控件」，
     17px 的分隔内衬只会把任务名再挤掉两个字；桌面留白充裕时才用竖线分栏 */
  .learn__title { grid-column: 2; grid-row: 1; min-width: 0; border-left: 0; padding-left: 0; }
  /* 窄屏标题放宽到两行（2026-10-08 用户侧走查）：单行截断下 24 字任务名实测需要 390px、
     只分到 178px，页头只能读到「解剖自己做过的那个功…」，而页头没有别的完整标题入口。
     用户口径是「宁可多占一行，也不要把文案压到读不全」，故两行后仍读不完才截断。
     代价是头部 61→80px（约 19px 对话区），换来任务名可读。 */
  .learn__title strong {
    white-space: normal;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    line-height: 1.35;
  }
  .learn__title small { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  /* 知识点浮窗仅绝对定位，不占用头部/消息区布局高度；窄屏保持视口内滚动。 */
  .kp { width: min(380px, calc(100vw - 28px)); max-height: min(72dvh, 620px); }
  .learn__head-right { grid-column: 3; grid-row: 1; display: flex; align-items: center; gap: 6px; flex-shrink: 0; position: relative; }
  .learn__live, .learn__state-link { white-space: nowrap; flex-shrink: 0; }
  .learn__live { font-size: calc(12px * var(--mk-fs-scale)); }
  /* 窄屏头部三件套（知识点入口 / 连接态 / ⋯）：入口与状态压到最小占位，⋯ 保持 44 触区 */
  .learn__kpbtn { padding: 4px 9px; }
  /* ⋯ 菜单（ImmersiveMenu）：弹层宽度在窄屏收敛到视口内 */
  .learn__head-right :deep(.imm-menu__pop) { width: min(250px, calc(100vw - 28px)); }
  /* 头部三行（「当前任务」标签 / 任务名 / 路径名）在手机上白占 22px——标签本身只是分类提示，
     去掉后头部 79→57px，全部还给消息区 */
  .learn__title { gap: 1px; }
  /* 消息区贴底（窄屏专属）：首个子项吃满剩余空间，短会话下最新一条与下方快捷块/检查点
     紧贴输入框——手机上的视线与拇指都不用上下跑。桌面不适用：对话要从上往下长。 */
  .tutor__scroll > :first-child { margin-top: auto; }
  /* intro 构图走居中而非贴底：auto 上边距会让「本节要掌握」单独沉到底部 */
  .tutor__scroll--intro > :first-child { margin-top: 0; }
  /* 快捷块瘦身见文件末尾的媒体块：.replies/.reply 的基础规则在本文件靠后的 style 块里，
     同权重下写在这里会被覆盖 */
  /* 弹窗锚定在 ⋯ 按钮正下方、右对齐按钮 */
}

/* 手机页头（2026-11-20 课堂走查）：不写死两行，交给 flex 按当前动作数自动折行——
   有「完成本节」时三颗控件放不下 → 动作整组落到第二行、标题独占首行；
   结算后只剩「知识点 + ⋯」时一行放得下 → 自动收回单行，不再固定留一条空动作行。
   标题 flex-basis 160：390px 两动作可同排，360/320 或三动作时自然换行。 */
@media (max-width: 640px) {
  .learn__head {
    display: flex;
    flex-wrap: nowrap;
    align-items: center;
    gap: 0 var(--wf-space-2);
  }
  .learn__back { order: 0; }
  .learn__title {
    order: 1;
    flex: 1 1 auto;
    min-width: 0;
  }
  .learn__head-right {
    order: 2;
    flex: 0 0 auto;
    flex-wrap: nowrap;
    margin-left: 0;
    gap: var(--wf-space-1);
    justify-content: flex-end;
  }
  /* 三颗动作与标题同排（2026-11-20 二次走查）：窄屏放不下完整标签，
     完成按钮压成「完成」、知识点只留 0/4 读数（aria-label / title 仍给全称）。
     这样页头只有一行，不再单独占一条动作带。 */
  .learn__finishbtn {
    min-width: 50px;
    padding: 0 10px;
    color: var(--blue-deep);
    border-color: color-mix(in srgb, var(--blue) 28%, var(--line));
  }
  .learn__finishbtn-full { display: none; }
  .learn__finishbtn-short { display: inline; }
  /* 知识点入口压成两行小胶囊：上面「知识点」、下面 0/4。
     比只留 0/4 好认，又比横排「知识点 0/4」省 ~25px 宽度。 */
  .learn__kpbtn {
    flex-direction: column;
    gap: 0;
    padding: 0 6px;
    justify-content: center;
  }
  .learn__kpbtn-text {
    display: block;
    font-size: calc(12px * var(--mk-fs-scale));
    line-height: 1.05;
    font-weight: 600;
    color: var(--muted);
  }
  .learn__kpbtn b {
    font-size: calc(12px * var(--mk-fs-scale));
    line-height: 1.1;
  }
  .learn__title strong {
    font-size: calc(13.5px * var(--mk-fs-scale));
    line-height: 1.3;
    /* 26 字任务名两行时避免「…出什么 / 岔子」这种末行只剩两字的孤行 */
    text-wrap: balance;
  }
}
/* 320 档（2026-11-25 走查）：返回钮 + 两颗动作占掉 ~99px，标题区只剩 149px，
   26 字任务名两行仍被截成「…形态错…」。这一档放宽到三行（页头约 +18px）；
   副标题里的路径名在这个宽度必被省略，退回钮已指向路径详情，故只留「第 N / M 节」
   ——节次是这页独有、截掉就找不回来的信息。 */
@media (max-width: 360px) {
  .learn__title strong { -webkit-line-clamp: 3; }
  .learn__title .learn__pathname { display: none; }
}
</style>

<style scoped>
/* .msg__avatar（AI 头像）整套撤除（2026-11-06 走查）：模板已摘，样式一并删除。
   左侧现在只有一条边界线——气泡、卡点签、小测卡共用同一个左缘。 */
</style>

<style scoped>
.learn__init {
  flex: 1; display: grid; place-content: center; justify-items: center; gap: 14px;
  color: var(--faint); font-size: calc(14px * var(--mk-fs-scale)); padding: 80px 20px; text-align: center;
}
.learn__init-error { color: var(--red-ink); font-size: calc(14px * var(--mk-fs-scale)); font-weight: 600; }
/* ⋯ 菜单（2026-11-06 走查压缩）：原来每项 8px 上下内边距 + 双行「主文案 + 解释」，
   4 项就顶到 240px。现在全是单行项，内边距收到 6px，单条约 30px 高。
   .learn__menu-sep / .learn__menu-item-main / .learn__menu-status / .learn__menu-state
   均随双行结构一起删除（模板不再引用）。 */
.learn__menu-group { min-width: 224px; display: grid; gap: 2px; }
.learn__menu-group--sep { margin-top: 4px; padding-top: 4px; border-top: 1px solid var(--line); }
.learn__menu-label {
  padding: 6px 12px 3px;
  font-size: calc(12px * var(--mk-fs-scale)); font-weight: 700; letter-spacing: 0.04em;
  color: var(--faint);
}
.learn__menu-item {
  display: flex; align-items: center; justify-content: space-between; gap: var(--wf-space-4);
  padding: 6px 12px; border-radius: var(--mk-radius-md);
  font-size: calc(13px * var(--mk-fs-scale)); font-weight: 500; line-height: 1.4; color: var(--ink);
  cursor: pointer; white-space: nowrap;
  text-align: left;
  transition: background 0.15s ease, color 0.15s ease;
}
.learn__menu-lead { display: inline-flex; align-items: center; gap: var(--wf-space-2); min-width: 0; }
.learn__menu-lead--switch { align-items: flex-start; }
.learn__menu-lead--switch .learn__menu-icon { margin-top: 2px; }
.learn__menu-copy { display: grid; gap: 1px; min-width: 0; }
.learn__menu-copy .learn__menu-meta { line-height: 1.35; }
.learn__menu-item[role='switch'] { gap: var(--wf-space-3); white-space: normal; }
.learn__menu-icon { flex: none; color: var(--faint); transition: color 0.15s ease; }
.learn__menu-meta { font-size: calc(12px * var(--mk-fs-scale)); font-weight: 400; color: var(--faint); }
/* 标准 Toggle（2026-12-05 课堂走查）：原来是「已开启」蓝底胶囊，读起来像只读状态标。
   现在形状本身承担状态：滑块靠右 = 开。轨道 34×18、滑块 14 圆，落在控件档半径内。
   2026-12-11 走查：状态字与「下节生效」并排塞在标题右侧，把菜单撑到开关溢出弹层；
   改为标题下第二行「下节生效 · 已开启」，开关独占右侧。 */
.learn__menu-switch {
  flex: 0 0 auto;
  position: relative;
  display: inline-block;
  width: 34px; height: 18px;
  border-radius: var(--mk-radius-pill);
  background: var(--mk-surface-2);
  transition: background var(--mk-dur-fast) var(--mk-ease-out);
}
.learn__menu-switch-knob {
  position: absolute;
  top: 2px; left: 2px;
  width: 14px; height: 14px;
  border-radius: 50%;
  background: var(--surface);
  /* 描边档（SPEC §0.5「阴影三档」里的 inset）：滑块靠一圈内描边和轨道分开，
     不用自写投影——彩色/自写投影这条门禁是只降不升的。 */
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--ink) 14%, transparent);
  transition: transform var(--mk-dur-fast) var(--mk-ease-out);
}
.learn__menu-switch--on { background: var(--blue); }
.learn__menu-switch--on .learn__menu-switch-knob { transform: translateX(16px); }
.learn__menu-item:hover { background: color-mix(in srgb, var(--surface) 95%, var(--ink)); color: var(--ink); }
.learn__menu-item:hover .learn__menu-icon { color: var(--ink); }
.learn__menu-item--danger { color: var(--red-ink); }
.learn__menu-item--danger .learn__menu-icon { color: var(--red-ink); }
.learn__menu-item--danger:hover { background: color-mix(in srgb, var(--wf-color-danger) 10%, transparent); color: var(--red-ink); }
.learn__menu-item--danger:hover .learn__menu-icon { color: var(--red-ink); }
.checkpoint__option {
  position: relative;
  display: flex; align-items: center; gap: 10px;
  /* 44 → 36（2026-11-06 走查）：选项是最重复的一块，四个选项就是 176px 直接砍到 144 */
  min-height: 36px; padding: 6px 12px;
  border: 1px solid var(--line);
  border-radius: var(--mk-radius-md);
  font-size: calc(13px * var(--mk-fs-scale)); color: var(--ink);
  background: var(--surface);
  cursor: pointer;
  transition: border-color .14s ease, background .14s ease, color .14s ease, transform .14s ease;
}
.checkpoint__option:not(.checkpoint__option--lock):hover { border-color: color-mix(in srgb, var(--blue) 40%, transparent); }
.checkpoint__option:not(.checkpoint__option--lock):active { transform: scale(0.98); }
.checkpoint__option:focus-within { outline: 2px solid color-mix(in srgb, var(--blue) 55%, transparent); outline-offset: 2px; }
/* 原生 radio/checkbox 保留在 DOM（a11y + 测试），视觉交给字母方块 */
.checkpoint__option input {
  position: absolute; inset: 0;
  width: 100%; height: 100%;
  margin: 0; opacity: 0; cursor: inherit;
}
.checkpoint__key {
  flex: 0 0 auto;
  display: grid; place-items: center;
  width: 22px; height: 22px;
  border-radius: var(--mk-radius-sm);
  font-size: calc(12px * var(--mk-fs-scale)); font-weight: 800; line-height: 1;
  color: var(--blue-deep);
  background: color-mix(in srgb, var(--blue) 12%, transparent);
  border: 1px solid color-mix(in srgb, var(--blue) 24%, transparent);
  transition: background .14s ease, border-color .14s ease, color .14s ease;
}
.checkpoint__text { flex: 1; min-width: 0; line-height: 1.5; }
.checkpoint__option--on {
  border-color: color-mix(in srgb, var(--blue) 55%, transparent);
  background: color-mix(in srgb, var(--blue) 8%, var(--surface));
}
.checkpoint__option--on .checkpoint__key { background: var(--blue); border-color: transparent; color: var(--text-on-primary); }
/* 裁决落地：被选中的那项标绿 / 标红（原型 .is-correct / .is-wrong） */
.checkpoint__option--ok {
  border-color: var(--green);
  background: color-mix(in srgb, var(--green) 9%, var(--surface));
  color: var(--green-ink); font-weight: 700;
}
.checkpoint__option--wrong {
  border-color: var(--red);
  background: color-mix(in srgb, var(--red) 9%, var(--surface));
  color: var(--red-ink); font-weight: 700;
}
.checkpoint__option--ok .checkpoint__key,
.checkpoint__option--wrong .checkpoint__key { background: color-mix(in srgb, currentColor 16%, transparent); border-color: transparent; color: inherit; }
.checkpoint__option--lock { cursor: default; opacity: .92; }
.checkpoint__feedback {
  font-size: calc(13px * var(--mk-fs-scale)); font-weight: 600; color: var(--amber-ink);
  background: color-mix(in srgb, var(--amber) 10%, transparent);
  border-radius: var(--mk-radius-lg); padding: 9px 12px;
}
.checkpoint__feedback--ok { color: var(--green-ink); background: var(--wf-color-success-bg); }
/* 判分进度：与按钮文案「看一下…」配合，说明为什么输入框和跳过都被锁住 */
.checkpoint__pending {
  display: flex; align-items: center; gap: 8px;
  margin: 0; color: var(--muted);
  font-size: calc(12.5px * var(--mk-fs-scale)); line-height: 1.5;
}
/* 反馈正文走 markdown（2026-10-08 用户侧走查 #19）：段/列表间距对齐 AI 气泡，
   行内 code 用 currentColor 淡底（琥珀/绿两态自动跟随），不再把 `\d{2}` 原样露出。 */
.checkpoint__feedback :deep(p) { margin: 0 0 8px; }
.checkpoint__feedback :deep(p:last-child) { margin-bottom: 0; }
.checkpoint__feedback :deep(ul), .checkpoint__feedback :deep(ol) { margin: 4px 0; padding-left: 18px; }
.checkpoint__feedback :deep(code) {
  background: color-mix(in srgb, currentColor 12%, transparent);
  padding: 1px 5px; border-radius: var(--mk-radius-sm); font-size: calc(12.5px * var(--mk-fs-scale));
}
.checkpoint__feedback :deep(strong) { font-weight: 800; }
.msg__retry {
  margin-left: 8px; padding: 2px 8px;
  color: var(--red-ink); font-weight: 800; text-decoration: none;
  cursor: pointer; border: 1px solid color-mix(in srgb, var(--red) 28%, var(--line));
  border-radius: var(--mk-radius-pill);
  background: color-mix(in srgb, var(--red) 7%, transparent);
  font: inherit; font-size: calc(12px * var(--mk-fs-scale));
}
/* 本课材料卡：独立引用，不与老师口述混在同一个气泡里 */
.msg__material {
  margin-top: 6px;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: var(--mk-radius-md);
  background: var(--mk-surface-2);
}
.msg__material-head {
  margin-bottom: 6px;
  color: var(--muted);
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 700;
}
.msg__material-body {
  margin: 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--ink);
  font: inherit;
  font-size: calc(13px * var(--mk-fs-scale));
  line-height: 1.65;
  white-space: pre-wrap;
}
/* 旧资料正文限高滚动：展开后也不再无限拉长气泡（触屏/键盘都能在框内读） */
.msg__material-scroll {
  max-height: min(42vh, 360px);
  overflow-y: auto;
  overscroll-behavior: contain;
  padding-right: 4px;
}
.msg__material-scroll:focus-visible { outline: 2px solid var(--blue); outline-offset: 2px; }
.msg__bubble--html {
  line-height: 1.75;
}
.msg__bubble--html :deep(p) { margin: 0 0 14px; }
.msg__bubble--html :deep(p:last-child) { margin-bottom: 0; }
/* 气泡内的排版层级（2026-12-11 升级：兼顾 Quiet 温度与 3 秒扫读层次——
   核心词轻底纹提亮、短列表与轻引用拉开呼吸感、末尾提问句自动锚定）。 */

/* 结论 / 关键词：字重 600 + 极淡局部强调底纹，0.5 秒跳出视线 */
.msg__bubble--html :deep(strong),
.msg__bubble--html :deep(b) {
  font-weight: 600;
  color: var(--mk-ink);
  background: color-mix(in srgb, var(--blue, #3b82f6) 10%, transparent);
  padding: 0 4px;
  border-radius: 4px;
}
/* 暗色的强调规则必须走 :deep()：v-html 注入的 <strong> 不带 scopeId，
   普通写法编译成 `strong[data-v-x]` 永远匹配不上（这条以前就是这么失效的）。 */
[data-theme='dark'] .msg__bubble--html :deep(strong),
[data-theme='dark'] .msg__bubble--html :deep(b) {
  color: #f8fafc;
  font-weight: 600;
  background: rgba(96, 165, 250, 0.16);
}

/* 斜体：中文没有真斜体，靠字重与色阶表达，不硬用 oblique（会把汉字挤成歪的） */
.msg__bubble--html :deep(em),
.msg__bubble--html :deep(i) {
  font-style: normal;
  font-weight: 500;
  color: var(--muted);
}

/* 短列表（2–3 条并列对比）：项间距 6px、段前后 12px，清晰分点扫读 */
.msg__bubble--html :deep(ul),
.msg__bubble--html :deep(ol) {
  margin: 12px 0;
  padding-left: 20px;
}
.msg__bubble--html :deep(li) { margin: 0 0 6px; }
.msg__bubble--html :deep(li:last-child) { margin-bottom: 0; }
.msg__bubble--html :deep(ul > li) { list-style: disc outside; }
.msg__bubble--html :deep(ol > li) { list-style: decimal outside; }
.msg__bubble--html :deep(li::marker) { color: color-mix(in srgb, var(--blue, #3b82f6) 65%, var(--faint)); }

/* 轻引用：引用材料原句 / 学生原话。强调左线 + 极淡底色，一眼区隔素材与老师讲解 */
.msg__bubble--html :deep(blockquote) {
  margin: 12px 0;
  padding: 6px 12px;
  border-left: 2.5px solid color-mix(in srgb, var(--blue, #3b82f6) 55%, var(--line));
  background: color-mix(in srgb, var(--line) 24%, transparent);
  border-radius: 0 6px 6px 0;
  color: var(--muted);
}
[data-theme='dark'] .msg__bubble--html :deep(blockquote) {
  background: rgba(148, 163, 184, 0.08);
  border-left-color: rgba(96, 165, 250, 0.55);
}
.msg__bubble--html :deep(blockquote p) { margin: 0 0 6px; }
.msg__bubble--html :deep(blockquote p:last-child) { margin-bottom: 0; }

/* 末尾「轮到你了」提问/行动收束段：轻分隔线 + 左侧强调竖线，让学生 0.5 秒锁定作答目标 */
.msg__bubble--html :deep(p.wf-turn-ask) {
  margin-top: 16px;
  padding: 8px 12px;
  border-left: 2.5px solid var(--blue, #3b82f6);
  background: color-mix(in srgb, var(--blue, #3b82f6) 7%, transparent);
  border-radius: 0 8px 8px 0;
  color: var(--mk-ink);
  font-weight: 500;
}
[data-theme='dark'] .msg__bubble--html :deep(p.wf-turn-ask) {
  border-left-color: #60a5fa;
  background: rgba(96, 165, 250, 0.11);
  color: #f1f5f9;
}

/* 分隔线：提示词里禁用了，这里兜住存量历史消息——细且淡，不抢视线 */
.msg__bubble--html :deep(hr) {
  margin: 12px 0;
  border: 0;
  border-top: 1px solid color-mix(in srgb, var(--line) 70%, transparent);
}

/* 标题：提示词禁用 ###，但历史消息里可能有。压到段落字号、只靠字重区分，
   避免老消息顶着「AI 报告」的大标题视觉。 */
.msg__bubble--html :deep(h1),
.msg__bubble--html :deep(h2),
.msg__bubble--html :deep(h3),
.msg__bubble--html :deep(h4) {
  margin: 14px 0 6px;
  font-size: inherit;
  font-weight: 700;
  line-height: 1.6;
  color: var(--mk-ink);
}
.msg__bubble--html :deep(h1:first-child),
.msg__bubble--html :deep(h2:first-child),
.msg__bubble--html :deep(h3:first-child),
.msg__bubble--html :deep(h4:first-child) { margin-top: 0; }
.msg__bubble--html :deep(code) {
  background: color-mix(in srgb, var(--blue) 10%, transparent); color: var(--blue-deep);
  padding: 1px 6px; border-radius: var(--mk-radius-sm); font-size: calc(12.5px * var(--mk-fs-scale));
}
/* ---------- 代码面板（原型 .wf-code） ----------
   恒深不随主题切换：底/字/描边与 --tok-* 逐值搬运自原型 :root（任务清单第 1 条要求与原型
   同款调色板，故这组十六进制是原型 token 的等价搬运，不改用主题 token，避免暗色下换底）。 */
.msg__bubble--html {
  --code-bg: #1c2233;
  --code-fg: #e8eefc;
  --code-head: color-mix(in srgb, #ffffff 7%, transparent);
  --tok-kw: #c792ea;
  --tok-fn: #82aaff;
  --tok-str: #c3e88d;
  --tok-num: #f78c6c;
  --tok-var: #e8eefc;
  --tok-comment: #7b8399;
}
/* mermaid 由宿主在消息 DOM 更新后异步替换为 SVG：窄屏横向滚动，不撑破气泡 */
.msg__bubble--html :deep(.mermaid) {
  margin: 8px 0;
  overflow-x: auto;
  text-align: center;
}
.msg__bubble--html :deep(.mermaid svg) {
  display: block;
  max-width: 100%;
  height: auto;
  margin: 0 auto;
}
.msg__bubble--html :deep(pre) {
  margin: 0;
  background: var(--code-bg);
  color: var(--code-fg);
  border-radius: var(--mk-radius-xs); padding: 10px 12px; /* 圆角阶梯：代码块 = 内芯档 */
  font-family: var(--mk-mono);
  font-size: calc(12.5px * var(--mk-fs-scale)); line-height: 1.7;
  overflow-x: auto; white-space: pre; tab-size: 2;
}
.msg__bubble--html :deep(pre code) { background: transparent; color: inherit; padding: 0; font-size: inherit; }
/* 深色下内联 code 的蓝底规则会盖过上面那条（选择器多一层属性）：面板内再钉一次 */
.msg__bubble--html :deep(.codeblock pre code) { background: transparent; color: inherit; padding: 0; font-size: inherit; }
/* 装饰壳：语言头 + 复制键（由 decorateCodeBlocks 包出来，见 <script>） */
.msg__bubble--html :deep(.codeblock) {
  margin: 10px 0 0;
  border-radius: var(--mk-radius-xs); /* 圆角阶梯：代码块 = 内芯档 */
  overflow: hidden;
  background: var(--code-bg);
  color: var(--code-fg);
  border: 1px solid color-mix(in srgb, #ffffff 8%, transparent);
}
.msg__bubble--html :deep(.codeblock pre) { margin: 0; border-radius: 0; border: 0; }
.msg__bubble--html :deep(.codeblock__head) {
  display: flex; align-items: center; justify-content: space-between; gap: var(--wf-space-2);
  padding: 4px 6px 4px 11px;
  background: var(--code-head);
  /* font 简写：与原型 .wf-code__head 同款 600/12px 头条字（含语言名与复制键；11px 已收口到 12 下限） */
  font: 600 calc(12px * var(--mk-fs-scale))/1.4 "PingFang SC", "Microsoft YaHei", Inter, system-ui, sans-serif;
  letter-spacing: .03em;
  color: color-mix(in srgb, #ffffff 60%, transparent);
}
.msg__bubble--html :deep(.codeblock__lang) { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.msg__bubble--html :deep(.codeblock__copy) {
  border: 0; background: none; cursor: pointer; color: inherit;
  font: 600 calc(12px * var(--mk-fs-scale))/1 "PingFang SC", "Microsoft YaHei", Inter, system-ui, sans-serif;
  padding: 5px 8px; border-radius: var(--mk-radius-sm); min-height: 26px;
  transition: background .14s ease, color .14s ease;
}
.msg__bubble--html :deep(.codeblock__copy:hover) { background: color-mix(in srgb, #ffffff 12%, transparent); color: var(--mk-on-fill); }
/* 语法高亮 token（highlight.js 类名 → 原型 --tok-* 四色） */
.msg__bubble--html :deep(.hljs-keyword),
.msg__bubble--html :deep(.hljs-selector-tag),
.msg__bubble--html :deep(.hljs-literal),
.msg__bubble--html :deep(.hljs-type),
.msg__bubble--html :deep(.hljs-doctag),
.msg__bubble--html :deep(.hljs-name) { color: var(--tok-kw); }
.msg__bubble--html :deep(.hljs-built_in),
.msg__bubble--html :deep(.hljs-title),
.msg__bubble--html :deep(.hljs-title.class_),
.msg__bubble--html :deep(.hljs-title.function_),
.msg__bubble--html :deep(.hljs-section),
.msg__bubble--html :deep(.hljs-selector-class),
.msg__bubble--html :deep(.hljs-selector-id),
.msg__bubble--html :deep(.hljs-attr),
.msg__bubble--html :deep(.hljs-attribute),
.msg__bubble--html :deep(.hljs-property),
.msg__bubble--html :deep(.hljs-variable),
.msg__bubble--html :deep(.hljs-template-variable),
.msg__bubble--html :deep(.hljs-params) { color: var(--tok-fn); }
.msg__bubble--html :deep(.hljs-string),
.msg__bubble--html :deep(.hljs-addition),
.msg__bubble--html :deep(.hljs-regexp),
.msg__bubble--html :deep(.hljs-meta .hljs-string) { color: var(--tok-str); }
.msg__bubble--html :deep(.hljs-number),
.msg__bubble--html :deep(.hljs-symbol),
.msg__bubble--html :deep(.hljs-bullet),
.msg__bubble--html :deep(.hljs-link),
.msg__bubble--html :deep(.hljs-meta) { color: var(--tok-num); }
.msg__bubble--html :deep(.hljs-comment),
.msg__bubble--html :deep(.hljs-quote) { color: var(--tok-comment); font-style: italic; }
.msg__bubble--html :deep(.hljs-emphasis) { font-style: italic; }
.msg__bubble--html :deep(.hljs-strong) { font-weight: 700; }
/* MessageActions 定位容器 */
.msg__content--actions { position: relative; }
/* meta 行与操作条同行（左 meta / 右操作条），配合组件的 visibility 占位隐藏：
   hover 出现/消失时布局零跳动 */
.msg__content--actions {
  grid-template-columns: minmax(0, 1fr) auto;
  grid-auto-flow: dense;
}
.msg__content--actions > .msg__bubble,
.msg__content--actions > .msg__replies,
/* 教学配图/结构图/位置线图/补充材料必须跨满两列：
   否则会落进 minmax(0,1fr) 的第一列，在窄屏被挤成 159px（2026-10-18 实测） */
.msg__content--actions > .msg__visuals,
.msg__content--actions > .teaching-diagram,
.msg__content--actions > .teaching-figure,
.msg__content--actions > .msg__supplement { grid-column: 1 / -1; }
.msg__content--actions > .msg-actions {
  grid-column: 2;
  align-self: center;
  margin-top: 0;
}
.msg__content--actions > .msg__meta { grid-column: 1; align-self: center; }

.msg__bubble--relative { position: relative; }

/* ---------- 快捷回复（原型 .wf-replies：裸按钮列表，无白面板、无面板头） ---------- */
.replies {
  display: flex; flex-direction: column; gap: var(--wf-space-2);
  margin: 8px 14px 0;
  padding: 0;
  border: 0;
  background: none;
  box-shadow: none;
}
/* 开场行动线（2026-11-26）：question 与快选紧贴开场气泡，跟着消息流走；
   不再挂在输入框上方（那里看起来像格式说明，且和开场白隔了半屏）。 */
.opening-line { display: grid; gap: var(--wf-space-2); margin-top: -6px; }
.opening-line__question {
  margin: 0;
  padding: 2px 0 2px 10px;
  font-size: calc(13px * var(--mk-fs-scale)); line-height: 1.7;
  color: var(--muted);
  border-left: 2px solid color-mix(in srgb, var(--blue) 30%, transparent);
}
.opening-line__row { display: flex; flex-wrap: wrap; gap: var(--wf-space-2); }
/* 暗色：底/字已令牌化自动翻转，原字面量覆写退役 */
/* 快捷选项回归横向紧凑排（2026-11-06 走查）：此前是 width:100% 的竖排长条——
   3 个 8 字选项各占一条近 1000px 的整行，右侧 85% 全是空，光这一块就吃掉 ~160px 高度。
   现在与「目标规划」页同一套写法：flex-wrap 的短签，一行排得下就一行。 */
.replies__row { display: flex; flex-direction: row; flex-wrap: wrap; gap: var(--wf-space-2); }
.reply {
  display: inline-flex; align-items: center;
  width: fit-content; max-width: 100%;
  min-height: 32px;
  text-align: left;
  padding: 0 14px;
  border-radius: var(--mk-radius-md);
  border: 1px solid color-mix(in srgb, var(--blue) 28%, transparent);
  background: color-mix(in srgb, var(--blue) 5%, transparent);
  color: var(--blue-deep);
  font: inherit; font-size: calc(12.5px * var(--mk-fs-scale)); font-weight: 600; line-height: 1.4;
  cursor: pointer;
  transition: background .14s ease, border-color .14s ease, transform var(--mk-dur-fast) var(--mk-ease-out);
}
/* 蓝点前缀与下划线感一并撤除（用户点名）：短签本身就是按钮，不需要再画一个项目符号 */
.reply__text { min-width: 0; }
.reply:hover {
  background: color-mix(in srgb, var(--blue) 11%, transparent);
  border-color: color-mix(in srgb, var(--blue) 46%, transparent);
}
.reply:active:not(:disabled) { transform: scale(0.98); }
.reply:disabled { cursor: default; opacity: .55; }
</style>

<style scoped>
/* 开课准备/失败：与正文同列的全高状态页（2026-12-11 走查）
   原来是一张 560px 小卡飘在整屏空灰里，1920 下像弹窗没关干净。现在状态页吃满
   与课堂正文相同的 880/960 列宽和高度，视觉上就是「课堂正在打开」，不是浮层。 */
.learn__stage {
  flex: 1;
  min-height: 0;
  width: 100%;
  max-width: 880px;
  margin: 0 auto;
  display: flex;
  padding: 14px 16px 0;
}
@media (min-width: 1024px) {
  .learn__stage { padding: 22px 30px 0; }
}
@media (min-width: 1280px) {
  .learn__stage { max-width: 960px; }
}
.stage-card {
  flex: 1;
  width: 100%;
  min-height: 0;
  background: var(--surface);
  border: 1px solid var(--line);
  border-bottom: 0;
  border-radius: var(--mk-radius-xl) var(--mk-radius-xl) 0 0; /* 圆角阶梯：卡片 */
  box-shadow: none;
  padding: 44px 40px;
  display: grid;
  align-content: center;
  justify-items: center;
  gap: 14px;
  text-align: center;
  overflow: auto;
}
/* 加载态：顶部状态行 + 与正文同构的课堂骨架（阶段条 / 气泡 / 板书 / 输入栏） */
.stage-card--loading {
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: auto minmax(0, 1fr);
  align-content: stretch;
  justify-items: stretch;
  gap: 20px;
  text-align: left;
}
.stage-status {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 10px 14px;
  min-width: 0;
  text-align: left;
}
.stage-status .spinner {
  width: 28px;
  height: 28px;
  border-width: 3px;
  flex: 0 0 auto;
}
.stage-status h2 {
  margin: 0;
  font-size: calc(17px * var(--mk-fs-scale));
  font-weight: 600;
}
.stage-card--loading .stage-card__actions {
  justify-content: flex-start;
  margin-top: 0;
  margin-left: auto;
}
/* 骨架三行：阶段条 / 主区（气泡 + 板书）/ 输入栏 */
.stage-skel {
  display: grid;
  grid-template-rows: auto minmax(0, 1fr) auto;
  gap: 14px;
  min-height: 0;
}
.stage-skel__lessonbar { display: flex; align-items: center; gap: 10px; }
.stage-skel__lessonbar i { width: 74px; height: 10px; border-radius: var(--mk-radius-pill); }
.stage-skel__lessonbar i:nth-child(1) { width: 46px; }
.stage-skel__lessonbar span {
  width: 92px; height: 22px; margin-left: auto;
  border-radius: var(--mk-radius-pill);
}
.stage-skel__main {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(220px, 300px);
  gap: 18px;
  min-height: 0;
}
.stage-skel__chat {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
  padding: 2px 0;
}
.stage-skel__msg {
  display: grid;
  gap: 8px;
  width: min(88%, 520px);
  padding: 14px 16px;
  border: 1px solid var(--line);
  border-radius: var(--mk-radius-md) var(--mk-radius-xl) var(--mk-radius-xl) var(--mk-radius-xl);
  background: color-mix(in srgb, var(--surface) 55%, transparent);
}
.stage-skel__msg--user {
  align-self: flex-end;
  width: min(60%, 340px);
  border-radius: var(--mk-radius-xl) var(--mk-radius-xl) var(--mk-radius-xs) var(--mk-radius-xl);
  background: color-mix(in srgb, var(--blue) 6%, var(--surface));
}
.stage-skel__msg i { height: 10px; border-radius: var(--mk-radius-sm); }
.stage-skel__composer { display: flex; align-items: center; gap: 10px; }
.stage-skel__composer i {
  flex: 1;
  height: 42px;
  border: 1px solid var(--line);
  border-radius: var(--mk-radius-pill);
  background: color-mix(in srgb, var(--surface) 62%, transparent);
}
.stage-skel__composer b { width: 42px; height: 42px; border-radius: var(--mk-radius-md); }
.stage-board {
  align-self: stretch;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px;
  border: 1px solid var(--line);
  border-radius: var(--mk-radius-lg);
  background: var(--canvas);
}
.stage-skel__lessonbar i,
.stage-skel__lessonbar span,
.stage-skel__msg i,
.stage-skel__composer b,
.stage-board__eyebrow,
.stage-board__title,
.stage-board__rows i {
  border-radius: var(--mk-radius-sm);
  background: linear-gradient(90deg, var(--mk-surface-2) 25%, var(--surface) 50%, var(--mk-surface-2) 75%);
  background-size: 200% 100%;
  animation: stage-shimmer 1.4s ease infinite;
}
.stage-board__eyebrow { width: 44px; height: 8px; border-radius: var(--mk-radius-sm); }
.stage-board__title { width: 72%; height: 14px; border-radius: var(--mk-radius-sm); }
.stage-board__canvas {
  flex: 1;
  min-height: 120px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  border: 1px dashed color-mix(in srgb, var(--line) 82%, var(--blue) 18%);
  border-radius: var(--mk-radius-lg);
  background: color-mix(in srgb, var(--surface) 62%, transparent);
}
.stage-board__canvas i {
  width: 44px;
  height: 44px;
  border-radius: 50%;
  border: 1px solid color-mix(in srgb, var(--line) 70%, var(--blue) 30%);
  background: color-mix(in srgb, var(--blue) 4%, var(--surface));
}
.stage-board__canvas i:nth-child(2) { width: 56px; height: 56px; }
.stage-board__rows { display: grid; gap: 8px; }
.stage-board__rows i { height: 8px; }
.stage-board__rows i:nth-child(2) { width: 78%; }
.stage-board__rows i:nth-child(3) { width: 56%; }
/* 终态（失败/锁课）：回到一张完整四边描边的居中卡，不假装课堂已经搭好 */
.learn__stage--terminal { justify-content: center; align-items: center; padding-bottom: 22px; }
.stage-card--terminal {
  flex: 0 1 auto;
  width: min(640px, 100%);
  border-bottom: 1px solid var(--line);
  border-radius: var(--mk-radius-xl);
  box-shadow: var(--wf-shadow-raised);
  padding: 32px 28px;
}
.stage-card h2 { margin: 0; font-size: calc(20px * var(--mk-fs-scale)); }
.stage-card p { margin: 0; font-size: calc(13.5px * var(--mk-fs-scale)); color: var(--muted); line-height: 1.7; max-width: 44em; }
.stage-card__hint { max-width: 36em; }
.stage-card__warn {
  width: 44px; height: 44px; border-radius: 50%;
  background: color-mix(in srgb, var(--amber) 14%, transparent);
  color: var(--amber-ink);
  font-size: calc(22px * var(--mk-fs-scale)); font-weight: 800;
  display: grid; place-items: center;
  border: 1px solid color-mix(in srgb, var(--amber) 35%, transparent);
}
@keyframes stage-shimmer { 0% { background-position: 200% 0; } 100% { background-position: -200% 0; } }
.stage-card__actions { display: flex; gap: 10px; flex-wrap: wrap; justify-content: center; margin-top: 4px; }
</style>

<style scoped>
/* 暗色模式适配 */
/* 暗色底只给 AI 气泡（2026-11-06 走查）：原选择器是 [data-theme='dark'] .msg__bubble，
   与 .msg--user .msg__bubble（同为 0,2,0）同权重且源码在后 —— 暗色下用户气泡的
   品牌蓝被整条覆盖成 surface 混色，于是「人说的」和「AI 说的」在深色里长得一模一样。
   收窄到 .msg--ai 后用户气泡在任何主题都保持蓝底白字。 */
[data-theme='dark'] .msg--ai .msg__bubble {
  background: color-mix(in srgb, var(--surface) 72%, var(--blue) 4%);
  color: var(--ink);
}
/* 注意：这里不能写成 `[data-theme='dark'] .msg--ai .msg__bubble strong`。
   气泡正文是 v-html 注入的，<strong> 上没有 scopeId 属性，scoped 编译出来的
   `strong[data-v-x]` 永远匹配不上——这条规则自加入起就没生效过（暗色下强调字一直
   和正文同色）。强调色的暗色档统一放在上方 .msg__bubble--html 那组里，走 :deep()。 */
[data-theme='dark'] .msg__bubble--html :deep(code) {
  background: color-mix(in srgb, var(--blue) 15%, transparent);
  color: var(--blue-deep);
}
/* 代码面板恒深（原型 --code-bg 不随主题切换），深色下不再单独换底：见本文件代码面板块 */
/* 暗色下头像/悬浮钮/菜单的底与描边已令牌化自动翻转；阴影走令牌暗色档，字面量影退役 */
[data-theme='dark'] .kp-bar {
  background: var(--surface);
  border-color: var(--line);
}
/* kp__bar 轨道已引 var(--bar-track)、send--off 已引 var(--mk-surface-2)、menu hover 已 color-mix：
   均随主题自动翻转，暗色字面量覆写退役 */
</style>

<style scoped>
/* 移动端收尾（必须放在文件最后：.replies / .reply 的基础规则在本文件靠后的 style 块里，
   同权重下先出现的会被覆盖）。原型快捷回复没有移动端变体，这里只收紧间距与外边距，
   不再给它套白面板（基础规则已是裸按钮列表）。 */
@media (max-width: 900px) {
  .replies { margin: 8px 14px 0; }
  .replies__row { gap: 6px; }
  /* 触屏档：短签抬到 36 高（触控下沿），仍按内容宽横排 */
  .reply { height: 36px; min-height: 36px; padding: 0 12px; }
  /* 头部三件套在触屏档抬到 36 / ⋯ 回到 40（桌面是统一的 32/8px 档） */
  .learn__kpbtn, .learn__finishbtn { height: 36px; }
  .learn__head-right :deep(.imm-menu__btn) { width: 40px; height: 40px; }
  /* 阶段条板书按钮同步抬到 36 高（触控下沿）。
     特异性要压过第二个 <style scoped> 块里后注入的基础 min-height:28px——
     同为 (0,1,0) 时后注入者胜（2026-11-28 走查实测 390 下仍是 28px），挂上父级 .lessonbar 抬到 (0,2,0)。 */
  .lessonbar .lessonbar__board { min-height: 36px; }
  /* 小测选项在触屏档回到 44（桌面 36）：选项是这一屏最常点的一类目标 */
  .checkpoint__option { min-height: 44px; padding: 10px 12px; }
}
</style>

<style scoped>
/* ===== 移动端密度（2026-09-24）=====
   判据：卡片内边距 12–16px、弹层 16–20px、整页留白 ≤40px、移动端规则不写 <12px。
   实测 390 下：.oscene 16×18（开场卡）、.learn__live 10.5px（桌面 11px，移动块自己压低了）。
   其余几块只在对应状态下出现（开课准备 .stage-card 36×32、完成浮层 .finish__card 28、
   初始化 .learn__init 80×20），登录态巡检量不到，按基线推导。
   放在文件末尾：同权重下后出现者胜。 */
@media (max-width: 900px) {
  /* 手机档状态卡回到卡片的四边完整描边；桌面才是贴底的工作台面板 */
  .stage-card {
    padding: 24px 18px;
    border-radius: var(--mk-radius-modal);
    border-bottom: 1px solid var(--line);
    box-shadow: var(--wf-shadow-raised);
  }
  .stage-card--loading {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: auto minmax(0, 1fr);
    gap: 16px;
    text-align: left;
  }
  .stage-status { justify-content: flex-start; }
  .stage-card--loading .stage-card__actions { flex-basis: 100%; margin-left: 0; }
  .stage-skel__main { grid-template-columns: minmax(0, 1fr); }
  .stage-board { display: none; }
  /* 状态卡标题收档：占位卡/完成卡是页级标题 → 18px 档；续读卡是卡内标题 → 14px 档
     （2026-09-24 课堂移动端走查；.stage-card__warn 的「!」是装饰字形不动） */
  .stage-card h2 { font-size: calc(18px * var(--mk-fs-scale)); }
  .finish__card h2 { font-size: calc(18px * var(--mk-fs-scale)); }
  .oscene__title { font-size: calc(14.5px * var(--mk-fs-scale)); }
  /* 窄屏：标签与标题仍并排；主按钮吃掉剩余宽度，弱出口留在同一行末尾 */
  .oscene__head { gap: 4px 7px; }
  .oscene__actions { flex-wrap: nowrap; gap: 10px; }
  .oscene__restart { padding: 4px 0; }
  .learn__stage { padding: 28px 16px; }
  .finish { padding: 16px; }
  .finish__card { padding: 20px; border-radius: var(--mk-radius-modal); }
  /* 结算浮层与门禁提示：窄屏留边收窄；门禁动作行换到第二行，标题/原因不被按钮挤成竖排 */
  .settle { padding: 14px; }
  .settle__card { padding: 20px 18px; }
  .gate { margin: 8px 10px 0; flex-wrap: wrap; }
  .gate__actions { width: 100%; justify-content: flex-end; }
  .learn__init { padding: 48px 16px; }
  .tutor__scroll { --tutor-pad-x: 14px; padding: 14px var(--tutor-pad-x) 78px; }
  .oscene { padding: 12px 14px; }
  .learn__live { font-size: calc(12px * var(--mk-fs-scale)); }
  /* 续课卡主按钮收小（2026-09-26 用户「从这继续按钮还很大」）：
     非页级主 CTA，按触诊分级取紧凑档 40；align-items:center 防 flex stretch。
     2026-11-20 起「重新开始」回到同一行动行末尾，仍是弱文字出口，不抢主按钮。 */
  .oscene__actions { align-items: center; }
  .oscene__actions .btn-primary { flex: 1 1 auto; min-width: 0; padding: 8px 15px; font-size: calc(13px * var(--mk-fs-scale)); min-height: 40px; }
}
</style>

<style scoped>
/* ===== 课堂布局重排（2026-09-28 对齐真源原型 newui/用户侧/index.html 学习屏）=====
   单列 880：.learn__body 不再是 280+1fr 双列网格 —— 原型 .wf-screen 没有侧栏，
   知识点由常驻列降级为「头部入口 + 浮窗」，正文只剩对话卡一列
   （2026-10-08 起连进度卡也去掉，正文唯一内容就是对话）。 */
@media (max-width: 900px) {
  /* 知识点浮窗绝对定位，不占用头部/消息区布局高度；对话卡无需预留单独头部带。 */
  .composer { gap: var(--wf-space-1); padding: 10px 14px calc(10px + env(safe-area-inset-bottom, 0px)); }
  /* 窄屏头部不再藏状态字（2026-11-06 走查）：「学习中」常驻绿字已整条撤除，
     顶栏只剩异常态（开课失败 / 锁课）才渲染它——那种话是用户必须看到的，
     再塞进 ⋯ 菜单等于把报错藏起来。2026-10-08 那条「收进菜单」的规则随之退役。 */
  /* 知识点入口的 36px 命中区在窄屏同样保留——窄屏 padding 4px 9px 只能给到 26px 高
     （2026-10-08 用户侧走查 #17/#21）。 */
  .learn__kpbtn { padding: 4px 9px; min-height: 36px; }
}

/* 桌面阅读宽度：>1100（全局列宽收窄不生效的区段）把消息/卡片限在 ~720px 居中。
   2026-11-25 学生端走查：1000px 下一行四五十个汉字，读起来像运维日志；收到 720 后
   中文约 32-36 字/行，接近纸书；移动端 ≤1100 由 v2.css 列宽收窄覆盖。 */
@media (min-width: 1101px) {
  .tutor__scroll > * { max-width: 720px; width: 100%; margin-left: auto; margin-right: auto; }
  .composer__box { max-width: 720px; width: 100%; margin-left: auto; margin-right: auto; }
  /* 滚动区之外的「行动台」同属这一列内容，必须与消息同宽：它们不是 .tutor__scroll 的孩子，
     拿不到上面那条 720 上限——否则检查点/快捷引导会铺满整张聊天卡，同一屏两套宽度。 */
  .tutor > .oscene,
  .tutor > .resume-line,
  .tutor > .tutor__offline,
  .tutor__scroll > .tutor__resume,
  .tutor > .replies,
  .tutor > .gate,
  .tutor > .ready,
  .tutor > .closure,
  .tutor > .checkpoint {
    width: calc(100% - 28px);
    max-width: 720px;
    margin-left: auto;
    margin-right: auto;
  }
  .tutor > .kp-actions {
    padding-left: max(16px, calc((100% - 720px) / 2));
    padding-right: max(16px, calc((100% - 720px) / 2));
  }
}
/* 1024–1279：正文列封顶 880（含 30px 内边距），页头仍按 24px 贴视口，导致标题比正文
   左移约 80–100px。页头内边距按正文内容列反算，两边回到同一条竖线；≥1280 的阅读列
   规则随后覆盖。 */
@media (min-width: 1024px) and (max-width: 1279px) {
  .learn__head {
    padding-left: max(24px, calc((100% - 820px) / 2));
    padding-right: max(24px, calc((100% - 820px) / 2));
  }
}
/* ≥1280：整张课堂卡收到 960，消息/小测/输入盒 720 居中。
   2026-11-25 学生端走查：此前把阅读列拉到 1000px，一行四五十字，像运维日志；
   课堂不是数据表，宁可两侧留白。 */
@media (min-width: 1280px) {
  .learn__head {
    /* 用 100%（父级布局宽度）而不是 100vw：1600–1999 档全局 zoom:1.08 下 vw 不随 zoom
       缩放，按 100vw 算出来的内边距比 .learn__body 的实际左缘多出约 76px（1920 实测
       顶栏内容 464 / 正文列 388）。100% 与正文列满宽一致，两边才对得齐。 */
    padding-left: max(24px, calc((100% - 900px) / 2));
    padding-right: max(24px, calc((100% - 900px) / 2));
  }
  .learn__body { max-width: 960px; }
  .tutor__scroll > *,
  .composer__box { max-width: 720px; }
  .tutor > .oscene,
  .tutor > .resume-line,
  .tutor > .tutor__offline,
  .tutor__scroll > .tutor__resume,
  .tutor > .replies,
  .tutor > .gate,
  .tutor > .ready,
  .tutor > .closure,
  .tutor > .checkpoint {
    max-width: 720px;
  }
  .tutor > .kp-actions {
    padding-left: max(16px, calc((100% - 720px) / 2));
    padding-right: max(16px, calc((100% - 720px) / 2));
  }
  /* 知识点浮窗是浮层，展开时不挤压会话列：此前给 tutor 扣 420px，宽屏下聊天列被压成
     一条 200px 的窄带、面板仍压在气泡上，整页会“跳”一下（2026-12-13 截图走查）。
     浮窗本身带阴影与层级，盖住正文是浮层的正常代价，关掉即恢复。 */
  .peerdock { width: min(360px, calc(100vw - 32px)); max-height: 560px; }
}
/* ≥1680：全局把课堂外壳拓到 1120（v2.css），页头这里还按 900 反算，标题/返回会比
   正文内容列右偏 80px——用户截图里页头像是另一条独立工具栏（2026-12-13 走查）。
   同步按 1120 - 2×30 的正文内容列重算；有板书时仍由 --with-board 的 1520 规则接管。 */
@media (min-width: 1680px) {
  .learn__head {
    padding-left: max(24px, calc((100% - 1060px) / 2));
    padding-right: max(24px, calc((100% - 1060px) / 2));
  }
}
/* 小测出现后消息区被小测卡压短，移动端整幅结构图比可视区高，底部分支节点会被截在小测卡上沿。
   缩到 80% 后图高约降 20%，df.columns / df.head 两个节点能完整落在小测卡上方；桌面不受影响。 */
@media (max-width: 640px) {
  .learn--quiz :deep(.msg--ai .teaching-diagram__canvas svg) {
    width: 80%;
    max-width: 80%;
    margin-left: auto;
    margin-right: auto;
  }
  /* 缩放后右上角的「点击放大」会压住第 3 列节点顶边；小测态下让图面保持干净，
     小测卡本身已占据触屏主视线，放大入口不是这一屏的主操作。 */
  .learn--quiz :deep(.teaching-diagram__hint) { display: none; }
}
</style>

<style scoped>
/* 课堂阶段条（课堂阶段协议，2026-11-26）：对话区顶部常驻——课走到哪一步 + 板书入口。
   它只陈述系统已经定下的进度，不新增任何需要学生处理的动作。 */
.lessonbar {
  position: sticky;
  top: 0;
  z-index: 3;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  /* 整行通栏（2026-11-27 目检）：胶囊条只有 880 宽且带圆角，滚动时正文从两侧和圆角
     缝里透出来，读成「气泡从阶段条里渗出来」。改成通栏 + 实色底 + 下边框；下沿留白
     放在条内（padding），外面不再留透明 gap，正文不会从条下钻出来。 */
  margin: 0 calc(var(--tutor-pad-x, 20px) * -1);
  padding: 6px var(--tutor-pad-x, 20px) 10px;
  background: var(--surface);
  border: 0;
  border-bottom: 1px solid var(--line);
  border-radius: 0;
}
/* 覆盖 .tutor__scroll > * 的 720px/width:100% 限制：阶段条需贴齐滚区左右边，不能被缩窄或左移 */
.tutor__scroll > .lessonbar {
  width: auto;
  max-width: none;
}
.lessonbar__steps {
  display: flex;
  align-items: center;
  gap: 2px;
  min-width: 0;
  margin: 0;
  padding: 0;
  list-style: none;
  overflow-x: auto;
  scrollbar-width: none;
}
.lessonbar__steps::-webkit-scrollbar { display: none; }
.lessonbar__step {
  display: flex;
  align-items: center;
  gap: var(--wf-space-1);
  padding: 3px 6px;
  border-radius: var(--mk-radius-pill);
  color: var(--faint);
  font-size: calc(12px * var(--mk-fs-scale));
  line-height: 1.2;
  white-space: nowrap;
  transition: color var(--mk-dur-fast) var(--mk-ease-out), background var(--mk-dur-fast) var(--mk-ease-out);
}
.lessonbar__dot {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--line);
  transition: background var(--mk-dur-fast) var(--mk-ease-out);
}
.lessonbar__step.is-done {
  color: var(--muted);
}
.lessonbar__step.is-done .lessonbar__dot {
  background: var(--green);
}
/* 未进行：提前结课时没走到的阶段，空心虚线点、不置灰到底——它是「没发生」，不是「失败」 */
.lessonbar__step.is-skipped {
  color: color-mix(in srgb, var(--faint) 70%, var(--surface));
}
.lessonbar__step.is-skipped .lessonbar__dot {
  background: transparent;
  box-shadow: inset 0 0 0 1px var(--line);
}
.lessonbar__step.is-current {
  color: var(--blue-deep);
  background: color-mix(in srgb, var(--blue) 12%, transparent);
  font-weight: 600;
}
.lessonbar__step.is-current .lessonbar__dot {
  background: var(--blue);
}
.lessonbar__detail {
  color: var(--muted);
  font-weight: 400;
  font-variant-numeric: tabular-nums;
}
.lessonbar__board {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: var(--wf-space-1);
  min-height: 28px;
  padding: 3px 10px;
  border: 1px solid var(--line);
  border-radius: var(--mk-radius-pill);
  background: var(--surface);
  color: var(--ink);
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 600;
  cursor: pointer;
  transition: border-color var(--mk-dur-fast) var(--mk-ease-out), background var(--mk-dur-fast) var(--mk-ease-out), color var(--mk-dur-fast) var(--mk-ease-out), transform var(--mk-dur-fast) var(--mk-ease-out);
}
.lessonbar__board:hover {
  border-color: var(--blue);
  background: color-mix(in srgb, var(--blue) 5%, var(--surface));
  color: var(--blue-deep);
}
.lessonbar__board:active:not(:disabled) { transform: scale(0.98); }
/* 本节要点：2026-12-12 从页头移进阶段条，与「板书」同档 28px；
   窄屏只留数字（0/2），标签让位给阶段名。 */
.lessonbar__kp {
  flex: none;
  display: inline-flex;
  /* ≤640 的页头规则把 .learn__kpbtn 压成竖排两行（标签 / 读数）——
     移进阶段条后必须显式掰回横排，否则 28px 胶囊里文字上下叠着。 */
  flex-direction: row;
  align-items: center;
  gap: 4px;
  height: 28px;
  min-height: 28px;
  padding: 0 9px;
  border: 1px solid var(--line);
  border-radius: var(--mk-radius-pill);
  background: var(--surface);
  color: var(--muted);
  font-size: calc(11.5px * var(--mk-fs-scale));
}
.lessonbar__kp b { color: var(--blue-deep); font-size: calc(11.5px * var(--mk-fs-scale)); line-height: 1.2; }
.lessonbar__kp .learn__kpbtn-text {
  display: inline;
  font-size: inherit;
  line-height: 1.2;
  font-weight: 600;
  color: var(--muted);
}
/* 320 档不再藏「要点」二字：脱离页头后，孤零零的 0/2 会被读成阶段进度
   （和左边「学习 3/3」撞语义）；阶段条本身可横向滚动，让标签留着。 */
@media (max-width: 640px) {
  .lessonbar {
    gap: 6px;
    padding: 4px var(--tutor-pad-x, 14px);
  }
  .lessonbar__step {
    gap: 3px;
    padding: 3px 4px;
  }
}
/* 2026-12-12 走查：原规则挂在 ≤640 里，630 宽（平板/分栏）明明有 605px 可用，
   却只显示「进入 + 学习」，后面 4 个阶段全被藏掉，阶段条看起来像缺了一半。
   6 个短标签 + 待验证 + 板书在 ~470px 内能放下，收窄到 ≤520 才让位。 */
@media (max-width: 520px) {
  /* 2026-12-13 视觉回顾：390 宽时阶段步、待自测、要点、板书挤在同一行，
     最后一步「梳理」被截成半个字。让阶段步独占一行、状态胶囊换到下一行。 */
  .lessonbar { flex-wrap: wrap; row-gap: 4px; }
  .lessonbar__steps { flex: 1 1 100%; }
  /* 未来阶段不可点，也不再占一行小字：手机档只留「已完成 + 当前」，
     把 7 个 12px 标签的密度降下来（2026-12-11 C 端移动走查）。 */
  .lessonbar__step:not(.is-done):not(.is-current) { display: none; }
  /* 段号在页头已有「第 2/3 节」；这里再挤一个「2/3 段」既重复又被截半截
     （2026-12-12 用户截图：进入/学习/待自测/要点/板书 全挤在一行）。 */
  .lessonbar__detail { display: none; }
}
@media (max-width: 360px) {
  /* 320 档：再让「板书」二字让位给图标（aria-label 仍在），把待自测与要点完整留下 */
  .lessonbar__board-text { display: none; }
}

/* 板书放大层：教具纸同 TeachingFigure（浅色纸面，暗色主题下不翻转） */
.boardmodal {
  position: fixed;
  inset: 0;
  z-index: 2900;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  background: rgba(15, 23, 42, 0.72);
  animation: v2-fade-in var(--mk-dur-fast) var(--mk-ease-out);
}
/* 板书灯箱（全页唯一放大层，2026-12-05 走查）：标题栏 + 明确关闭键 + 遮罩/Esc 关闭。
   此前面板里没有标题条，关闭键是浮在内容右上角的胶囊，宽表一滚就压在表头上；
   现在标题条固定、内容区独立滚动，关闭键落在标题条右端。 */
.boardmodal__panel {
  position: relative;
  display: flex;
  flex-direction: column;
  width: calc(96vw / var(--vp-zoom, 1));
  max-height: calc(88vh / var(--vp-zoom, 1));
  overflow: hidden;
  background: var(--surface);
  border-radius: var(--mk-radius-xl);
  animation: v2-modal-in var(--mk-dur) var(--mk-ease-out);
}
.boardmodal__head {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wf-space-3);
  padding: 10px 12px 10px 16px;
  border-bottom: 1px solid var(--line);
}
.boardmodal__title {
  margin: 0;
  font-size: calc(13px * var(--mk-fs-scale));
  font-weight: 700;
  color: var(--ink);
}
.boardmodal__body {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  padding: 8px;
}
.boardmodal__close {
  flex: none;
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  padding: 0;
  border: 1px solid var(--line);
  /* 控件档 8px：与全站按钮同圆角（此前是胶囊，弹窗里孤一颗） */
  border-radius: var(--mk-radius-md);
  background: var(--surface);
  color: var(--muted);
  font-size: calc(12px * var(--mk-fs-scale));
  cursor: pointer;
  transition: background var(--mk-dur-fast) var(--mk-ease-out), border-color var(--mk-dur-fast) var(--mk-ease-out), color var(--mk-dur-fast) var(--mk-ease-out);
}
.boardmodal__close:hover {
  border-color: color-mix(in srgb, var(--blue) 35%, var(--line));
  background: color-mix(in srgb, var(--blue) 5%, var(--surface));
  color: var(--blue-deep);
}
.oscene__anchor {
  margin: 8px 0 10px;
  padding: 10px 12px;
  border-radius: var(--mk-radius-lg);
  border: 1px solid color-mix(in srgb, var(--blue) 22%, var(--line));
  background: color-mix(in srgb, var(--blue) 5%, var(--surface));
}
.oscene__anchor-q {
  margin: 0;
  font-size: calc(13.5px * var(--mk-fs-scale));
  line-height: 1.5;
  color: var(--ink);
}
.oscene__anchor-list {
  margin: 6px 0 0 18px;
  padding: 0;
  font-size: calc(12.5px * var(--mk-fs-scale));
  line-height: 1.5;
  color: var(--muted);
}
.lessonbar__step.is-clickable {
  cursor: pointer;
}
.lessonbar__step.is-clickable:hover .lessonbar__name {
  color: var(--blue-deep);
  text-decoration: underline;
}
.board-inline-card {
  display: flex;
  align-items: center;
  gap: var(--wf-space-2);
  width: 100%;
  margin-top: 8px;
  padding: 9px 12px;
  border-radius: var(--mk-radius-lg);
  border: 1px solid color-mix(in srgb, var(--blue) 28%, var(--line));
  background: color-mix(in srgb, var(--blue) 6%, var(--surface));
  color: var(--ink);
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.board-inline-card__badge {
  flex: none;
  font-size: calc(11.5px * var(--mk-fs-scale));
  font-weight: 700;
  color: var(--blue-deep);
}
.board-inline-card__title {
  flex: 1 1 auto;
  min-width: 0;
  font-size: calc(12.5px * var(--mk-fs-scale));
  color: var(--ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.board-inline-card__cta {
  flex: none;
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 600;
  color: var(--blue-deep);
}
.lessonbar__badge,
.lessonbar__gaps {
  flex: none;
  display: inline-flex;
  align-items: center;
  height: 24px;
  padding: 0 8px;
  border-radius: var(--mk-radius-pill);
  border: 1px solid var(--line);
  background: var(--surface);
  color: var(--muted);
  font: inherit;
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 500;
  white-space: nowrap;
}
.lessonbar__gaps {
  cursor: pointer;
}
.lessonbar__gaps:hover {
  border-color: var(--blue);
  color: var(--blue-deep);
}
.lessonbar__badge {
  border-color: color-mix(in srgb, var(--blue) 35%, var(--line));
  background: color-mix(in srgb, var(--blue) 6%, var(--surface));
  color: var(--blue-deep);
}
.gaps-drawer {
  margin: 8px 16px 4px;
  padding: 10px 12px;
  border-radius: var(--mk-radius-lg);
  border: 1px solid color-mix(in srgb, var(--blue) 28%, var(--line));
  background: color-mix(in srgb, var(--blue) 4%, var(--surface));
}
.gaps-drawer__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: calc(12.5px * var(--mk-fs-scale));
  margin-bottom: 8px;
}
.gaps-drawer__close {
  border: 0;
  background: transparent;
  color: var(--muted);
  font: inherit;
  font-size: calc(12px * var(--mk-fs-scale));
  cursor: pointer;
}
.gaps-drawer__list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  list-style: none;
  margin: 0;
  padding: 0;
}
.gaps-drawer__chip {
  padding: 2px 9px;
  border-radius: var(--mk-radius-pill);
  border: 1px solid var(--line);
  background: var(--surface);
  color: var(--ink);
  font-size: calc(12px * var(--mk-fs-scale));
}
.gaps-drawer__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--wf-space-2);
  margin-top: 8px;
}
.gaps-drawer__btn {
  min-height: 28px;
  padding: 3px 10px;
  border-radius: var(--mk-radius-pill);
  border: 1px solid color-mix(in srgb, var(--blue) 35%, var(--line));
  background: var(--surface);
  color: var(--blue-deep);
  font: inherit;
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 500;
  cursor: pointer;
}
.gaps-drawer__btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.lessonbar__mistakes {
  height: 26px;
  padding: 0 9px;
  border: 1px solid color-mix(in srgb, var(--amber, #d97706) 40%, var(--line));
  border-radius: var(--mk-radius-sm);
  background: color-mix(in srgb, var(--amber, #d97706) 8%, var(--surface));
  color: var(--amber, #b45309);
  font: inherit;
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 600;
  cursor: pointer;
}
.mistakes-drawer {
  margin: 8px 16px 4px;
  padding: 10px 12px;
  border-radius: var(--mk-radius-lg);
  border: 1px solid color-mix(in srgb, var(--amber, #d97706) 35%, var(--line));
  background: color-mix(in srgb, var(--amber, #d97706) 4%, var(--surface));
}
.mistakes-drawer__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: calc(12.5px * var(--mk-fs-scale));
  margin-bottom: 8px;
}
.mistakes-drawer__close {
  border: none;
  background: transparent;
  color: var(--blue-deep);
  font: inherit;
  font-size: calc(12px * var(--mk-fs-scale));
  cursor: pointer;
}
.mistakes-drawer__list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: var(--wf-space-2);
}
.mistakes-drawer__item {
  padding: 8px 10px;
  border-radius: var(--mk-radius-md);
  background: var(--surface);
  border: 1px solid var(--line);
  font-size: calc(12.5px * var(--mk-fs-scale));
  line-height: 1.5;
}
.mistakes-drawer__q { margin: 0 0 4px; font-weight: 600; color: var(--ink); }
.mistakes-drawer__a { margin: 0 0 4px; color: var(--red, #dc2626); }
.mistakes-drawer__e { margin: 0; color: var(--muted); }
/* 待自测 / 错题抽屉跟着入口进阶段条后，必须像知识点浮窗一样吊在条下方。
   留在滚动流里时，聊天滚到中段点开，抽屉其实渲染在视口上方（rect.bottom 为负），
   看起来像「点了没反应」（2026-12-12 390 宽实测）。 */
.lessonbar > .gaps-drawer,
.lessonbar > .mistakes-drawer {
  position: absolute;
  top: calc(100% + 8px);
  right: var(--tutor-pad-x, 14px);
  z-index: 71;
  width: min(380px, calc(100vw - 28px));
  max-height: min(60dvh, 430px);
  overflow: auto;
  overscroll-behavior: contain;
  margin: 0;
  box-shadow: var(--mk-shadow-modal);
}
/* 小测作答期间板书暂收：占位块撑满左栏并垂直居中（2026-12-13 视觉回顾：
   旧实现贴顶 20px 内边距，440px 宽左栏下方整片空白，像渲染失败）。 */
.boardrail__quiz-pause {
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  min-height: 180px;
  padding: 20px 14px;
  text-align: center;
  border: 1px dashed var(--line);
  border-radius: var(--mk-radius-lg);
  color: var(--muted);
  font-size: calc(13px * var(--mk-fs-scale));
}
.boardrail__quiz-pause p { margin: 0 0 10px; }
.boardrail__quiz-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
  font-size: calc(12px * var(--mk-fs-scale));
  color: var(--muted);
}
.boardrail__quiz-btn {
  padding: 4px 10px;
  border-radius: var(--mk-radius-sm);
  border: 1px solid var(--line);
  background: var(--surface);
  color: var(--blue-deep);
  font: inherit;
  font-size: calc(12px * var(--mk-fs-scale));
  cursor: pointer;
}
.msg--pulse {
  outline: 2px solid color-mix(in srgb, var(--blue) 45%, transparent);
  outline-offset: 4px;
  border-radius: var(--mk-radius-lg);
  transition: outline-color 0.3s ease;
}

/* 矮视口（高 ≤520，手机横屏 844×390 等；2026-12-03 多分辨率走查 P1-3）：课堂是钉死一屏的
   应用式布局，「页头 + 开场条 + 输入区」占掉约 250px，消息区只剩 ~140px，老师第一段话读不到
   开头。这里只收纯装饰性的纵向留白，把高度还给消息区；字号与控件触控尺寸不动
   （输入盒 48px 仍高于 44 触控下限）。必须放在文件末尾：压过前面 ≤640 档的单类名规则。 */
@media (max-height: 520px) {
  .learn__body { padding-top: 6px; }
  .tutor .oscene { margin-top: 4px; padding-top: 8px; padding-bottom: 8px; }
  .tutor__scroll { padding-top: 10px; padding-bottom: 10px; }
  .composer { gap: var(--wf-space-1); padding-top: 6px; padding-bottom: calc(6px + env(safe-area-inset-bottom, 0px)); }
  .composer__box { min-height: 48px; }
}
</style>
