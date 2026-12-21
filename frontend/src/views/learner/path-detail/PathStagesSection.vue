<template>
  <div class="stages-col">
    <div class="stages">
      <!-- 手动微调模式（2026-11-30）：删除/插入单条任务从常规学习态收进这里，
           常规态任务行只保留标题、属性和「开始学习」。 -->
      <div v-if="structuralEditMode" class="structural-edit-bar">
        <span>正在逐条微调：可删除或插入单条任务，整体规划不变。</span>
        <button type="button" class="structural-edit-bar__done" @click="emit('exit-structural-edit')">完成</button>
      </div>
      <!-- 极速模式（2026-11-18 方向五）：只显示 core 骨干课；进度仍按全部任务计算。
           2026-11-20：工具条并入「课程安排」标题行，开关靠右，不再独占一条空行。 -->
      <div v-if="stages.length" class="stages__toolbar">
        <span class="stages__toolbar-title">
          课程安排
          <small>共 {{ stages.length }} 个阶段</small>
        </span>
        <!-- 2026-12-17 展开 / 折叠态优化：工具条给出全局「全部展开 / 全部收起」，
             与单张阶段头共用 openStages；逐条微调时隐藏，避免与微调时强制展开冲突。 -->
        <button
          v-if="stages.length > 1 && !structuralEditMode"
          type="button"
          class="stages__toggle-all"
          :aria-label="allStagesOpen ? '全部收起阶段' : '全部展开阶段'"
          @click="emit('toggle-all-stages')"
        >
          {{ allStagesOpen ? '全部收起' : '全部展开' }}
          <span class="stages__toggle-chev" :class="{ 'stages__toggle-chev--open': allStagesOpen }" aria-hidden="true">▾</span>
        </button>
      </div>
      <section v-if="!stages.length" class="stages__empty card">
        <!-- 空态按 lifecycle 分口径：生成中给正向进度说明（不写「还没有阶段与任务」这种失败/空结论）；
             失败态只补「尚未生成 + 可重试」，主失败横幅与重试按钮仍由 PathGenerationBar 承担；
             其余（无 lifecycle / ready 空路径）保留中性空态。 -->
        <span class="kicker">{{ emptyCopy.kicker }}</span>
        <strong>{{ emptyCopy.title }}</strong>
        <p v-if="emptyCopy.hint">{{ emptyCopy.hint }}</p>
      </section>
      <section v-for="(stage, si) in stages" :id="`stage-${si}`" :key="stage.id || si" class="stage card" :class="[`stage--${stageStatus(stage, si)}`, { 'stage--open': openStages.includes(si) }]">
        <button type="button" class="stage__head" :aria-expanded="openStages.includes(si)" :aria-controls="`stage-body-${si}`" @click="emit('toggle-stage', si)">
          <span class="stage__no" :class="`stage__no--${stageStatus(stage, si)}`">
            <svg v-if="stageStatus(stage, si) === 'done'" viewBox="0 0 24 24" width="13" height="13"><path fill="currentColor" d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z"/></svg>
            <template v-else>{{ stageNo(stage, si) }}</template>
          </span>
          <span class="stage__title">
            <strong><span class="stage__title-prefix">阶段 {{ stageNo(stage, si) }} · </span>{{ stage.title }}</strong>
            <small>{{ stageSubtitle(stage) }}</small>
          </span>
          <!-- C-04（2026-12-18 文案去重）：进度只在有课表时给数字；锁定阶段用锁图标表达，
               「待解锁」只留给读屏器，不再和阶段体提示、任务行逐条重复。 -->
          <span class="stage__prog">
            <svg
              v-if="stageStatus(stage, si) === 'todo' || stageLocked(stage)"
              class="stage__prog-lock"
              viewBox="0 0 24 24" width="11" height="11" aria-hidden="true"
            ><path fill="currentColor" d="M12 17a2 2 0 1 0 0-4 2 2 0 0 0 0 4zm6-6h-1V9a5 5 0 0 0-10 0v2H6a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7a2 2 0 0 0-2-2zM9 9a3 3 0 0 1 6 0v2H9V9z"/></svg>
            <template v-if="stageTasks(stage).length">{{ stageDoneCount(stage) }} / {{ stageTasks(stage).length }}</template>
            <span v-else-if="si > 0" class="visually-hidden">待解锁</span>
          </span>
          <span class="stage__chev" :class="{ 'stage__chev--open': openStages.includes(si) }" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="14" height="14"><path fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" d="m6 9 6 6 6-6"></path></svg>
          </span>
        </button>

        <div :id="`stage-body-${si}`" class="stage__body" :class="{ 'stage__body--open': openStages.includes(si) }">
          <div class="stage__body-inner">
            <ul v-if="objectivesOf(stage).length" class="objectives">
              <li v-for="(o, oi) in objectivesOf(stage)" :key="oi">{{ o }}</li>
            </ul>
            <!-- 阶段级「本阶段依据资料：[📄 公文种类]」整行删除（2026-11-06 二次走查）：
                 它与每个任务自己的引用签是同一批（实测阶段 1 的 2 个任务都挂同一个「公文种类」），
                 同屏读作上下复读机；引用已经挂在任务行上，阶段头再报一遍没有新增信息。 -->
            <!-- 渐进式课表（2026-11-18 方向三）：未来阶段只出骨架，课表等上一阶段学完再生成。
                 第 1 阶段没有「上一阶段」（单阶段路径更是如此，2026-12-05 起合法）：空课表只说正在准备。
                 2026-12-18 C-04：未来阶段只留一行解锁条件（锁图标承接状态），不再叠「课表待解锁」
                 与进度「待解锁」；准备中的阶段仍保留两行说明。 -->
            <div v-if="!stageTasks(stage).length" class="stage__pending" :class="{ 'stage__pending--preparing': si === 0 }">
              <span class="stage__pending-icon" aria-hidden="true">
                <svg v-if="si === 0" viewBox="0 0 24 24" width="13" height="13"><path fill="currentColor" d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm1 10.6V6h-2v7.4l5.2 3.1 1-1.7-4.2-2.2z"/></svg>
                <svg v-else viewBox="0 0 24 24" width="12" height="12"><path fill="currentColor" d="M12 17a2 2 0 1 0 0-4 2 2 0 0 0 0 4zm6-6h-1V9a5 5 0 0 0-10 0v2H6a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7a2 2 0 0 0-2-2zM9 9a3 3 0 0 1 6 0v2H9V9z"/></svg>
              </span>
              <span class="stage__pending-copy">
                <template v-if="si === 0">
                  <strong>课表正在准备</strong>
                  <small>稍后回来即可开始</small>
                </template>
                <strong v-else>学完上一阶段后自动生成</strong>
              </span>
            </div>
            <!-- 已有课表但整阶段锁定（C-04）：解锁条件只在阶段级说一次；下面锁定任务行
                 只留锁图标，原因仍以 visually-hidden 的 .task__lock-label 留给读屏器。 -->
            <div v-else-if="stageLocked(stage)" class="stage__lock-hint">
              <span class="stage__lock-hint-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="12" height="12"><path fill="currentColor" d="M12 17a2 2 0 1 0 0-4 2 2 0 0 0 0 4zm6-6h-1V9a5 5 0 0 0-10 0v2H6a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7a2 2 0 0 0-2-2zM9 9a3 3 0 0 1 6 0v2H9V9z"/></svg>
              </span>
              <span>完成上一阶段后开放</span>
            </div>
            <template v-for="task in stageTasks(stage)" :key="task.id">
            <div
              class="task"
              :class="`task--${taskCls(task)}`"
            >
            <span class="task__icon">
              <svg v-if="task.status === 'completed'" viewBox="0 0 24 24" width="12" height="12"><path fill="currentColor" d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z"/></svg>
              <svg v-else-if="taskCls(task) === 'locked'" viewBox="0 0 24 24" width="11" height="11"><path fill="currentColor" d="M12 17a2 2 0 1 0 0-4 2 2 0 0 0 0 4zm6-6h-1V9a5 5 0 0 0-10 0v2H6a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7a2 2 0 0 0-2-2zM9 9a3 3 0 0 1 6 0v2H9V9z"/></svg>
              <i v-else></i>
            </span>
            <div class="task__body">
              <strong>{{ task.title || task.displayLabel }}</strong>
              <!-- 本课要解决（预览一行）：展开「看本课目标」后隐去——展开区里的
                   「本课说明」是同一段话的完整正文，预览行留着就是同一段读两遍
                   （2026-12-05 走查）。收起时预览承担「不点也能看个大概」。 -->
              <p
                v-if="taskCls(task) === 'current' && taskGoalPreview(task) && !expandedTaskGoalIds.has(task.id)"
                class="task__goal-preview"
              >
                本课要解决：{{ taskGoalPreview(task) }}
              </p>
              <!-- 知识组件胶囊（2026-11-18 方向五）：这节课点亮哪些能力单元。
                   2026-11-25 走查：待解锁任务不再挂 KC 标签，避免满屏蓝胶囊比任务标题还抢眼；
                   当前任务仍保留（低对比度），让「开始学习」成为唯一焦点。 -->
              <div v-if="task.kcs && task.kcs.length && taskCls(task) !== 'locked'" class="task__kcs">
                <span v-for="kc in task.kcs.slice(0, 3)" :key="kc.kcId || kc.name || ''" class="task__kc">{{ kc.name }}</span>
                <!-- 卡片密度：一节课挂 5–6 个能力单元时整排胶囊比任务标题还长，只留前 3 个 -->
                <span
                  v-if="task.kcs.length > 3"
                  class="task__kc task__kc--more"
                  :title="task.kcs.slice(3).map((kc) => kc.name).join('、')"
                >+{{ task.kcs.length - 3 }}</span>
              </div>
            </div>
            <!-- 任务行（2026-11-06 二次走查·三行压两行）：左「类型 · 资料签」、
                 右「操作按钮」同一行两端对齐。2026-11-25 去时间化：不再展示猜测的单课分钟。 -->
            <div class="task__line">
              <span class="task__meta">
                {{ taskKindText(task) }}
                <button
                  v-if="hasTaskGoalDetail(task) && taskCls(task) !== 'locked'"
                  type="button"
                  class="task__goal-toggle"
                  :class="{ 'task__goal-toggle--open': expandedTaskGoalIds.has(task.id) }"
                  :aria-expanded="expandedTaskGoalIds.has(task.id)"
                  @click="emit('toggle-task-goal', task.id)"
                >{{ expandedTaskGoalIds.has(task.id) ? '收起本课目标' : '查看本课目标' }}<span class="task__goal-chev" aria-hidden="true">▾</span></button>
                <!-- 引用签（v-for 走 materialRefsOf：后端按 sectionId|quote 去重，
                     同一章节的不同引文会并存 → 不去重就连排三颗同名签） -->
                <!-- 待解锁任务不展示资料签：锁着却亮着「答案与提示」会误导点击 -->
                <template v-if="taskCls(task) !== 'locked'">
                  <button
                    v-for="(ref, ri) in visibleRefs(task)"
                    :key="ri"
                    type="button"
                    class="material-ref material-ref--inline"
                    :disabled="!refClickable(ref)"
                    :title="refTitle(ref)"
                    @click="emit('open-material-ref', ref)"
                  ><svg viewBox="0 0 24 24" width="11" height="11" aria-hidden="true"><path fill="currentColor" d="M6 2h9l5 5v13a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zm8 1.5V8h4.5L14 3.5zM8 12h8v1.5H8V12zm0 4h8v1.5H8V16z"/></svg>{{ refLabel(ref) }}</button>
                  <!-- 同一节课引用多段原文时，任务行只留前两条；其余条数悬浮可看标题 -->
                  <span
                    v-if="hiddenRefs(task).length"
                    class="material-ref material-ref--more"
                    :title="hiddenRefs(task).map((ref) => refLabel(ref)).join('、')"
                  >+{{ hiddenRefs(task).length }}</span>
                </template>
              </span>
              <div class="task__ops">
              <!-- 逐条微调中不给「开始学习 / 继续学习」（2026-12-05 走查）：
                 编辑态的主操作是「排课」，此时留一颗进入课堂的按钮，点一下就会带着
                 未保存的编辑意图跳出本页。改用一条静态说明，退出编辑后按钮自动回来。
                 2026-12-05 视觉复核：这条说明此前无条件顶掉课次自身状态，右侧四条
                 课次一律写「微调中」——其中三条是锁定课次，实际一个微调入口都没有，
                 学生反而看不到「完成当前课次后开放」这条唯一可用的进度线索。
                  现在只在「常规态本来会给进入课堂按钮」的行上替换，锁定/已完成照旧。
                  2026-12-18 C-04：锁定行不再渲染可见的逐任务原因（阶段级已说一次），只保留
                  锁图标与读屏可读的 .task__lock-label（visually-hidden）。 -->
            <span
              v-if="structuralEditMode && canLearn && task.status !== 'completed' && taskCls(task) !== 'locked'"
              class="task__edit-lock"
            >微调中</span>
            <button type="button" v-else-if="task.id === currentTask?.id && canLearn" class="task__cta" @click="emit('start-learning', task.id)">
              {{ task.status === 'in_progress' || hasProgress ? '继续学习' : '开始学习' }}
            </button>
            <button type="button" v-else-if="task.status === 'completed'" class="task__done-label" @click="emit('view-feedback', task)">查看反馈</button>
            <span v-else-if="taskCls(task) === 'locked'" class="task__lock-label visually-hidden">{{ taskLockReason(task) }}</span>
            <!-- 未锁且未完成的课次都得有入口（2026-11-03 真人走查根因修复）：
                 此前只给「当前任务」一颗 CTA，其余未完成课次落到不可点的「未开始」文案上——
                 一门已解锁、未开始的课在路径页没有任何进入方式。
                 2026-12-04 名词一致：与 B 端任务状态「未开始」同词，不再写「待开始」。 -->
            <button v-else-if="canLearn" type="button" class="task__cta" @click="emit('start-learning', task.id)">
              {{ task.status === 'in_progress' ? '继续学习' : '开始学习' }}
            </button>
            <span v-else class="task__todo-label">未开始</span>
            <button
              v-if="canEditTask(task) && structuralEditMode"
              type="button"
              class="task__edit"
              :aria-expanded="editingTaskId === task.id"
              @click="emit('toggle-task-editor', task.id)"
            >{{ editingTaskId === task.id ? '收起 ▴' : '微调' }}</button>
            </div>
            </div>
            <div v-if="expandedTaskGoalIds.has(task.id) && hasTaskGoalDetail(task)" class="task__goal-detail">
              <div v-if="task.coreConcept" class="task__goal-row">
                <span class="task__goal-label">核心概念</span>
                <p class="task__goal-value">{{ task.coreConcept }}</p>
              </div>
              <!-- 本课说明（2026-12-05 走查）：上方「本课要解决」是这句话的前 72 字预览，
                   展开后再原样重打一遍整段等于同一段话读两次。改为「原地续读」——
                   展开时预览行隐去，这里给出完整正文；收起时反之。既不复读也不丢尾段。 -->
              <div v-if="task.description" class="task__goal-row">
                <span class="task__goal-label">本课说明</span>
                <p class="task__goal-value">{{ task.description }}</p>
              </div>
              <div v-if="taskObjectivesOf(task).length" class="task__goal-row">
                <span class="task__goal-label">学习目标</span>
                <ul class="task__goal-list">
                  <li v-for="(obj, oi) in taskObjectivesOf(task)" :key="oi">{{ obj }}</li>
                </ul>
              </div>
              <div v-if="task.acceptanceCriteria" class="task__goal-row">
                <span class="task__goal-label">学完本节</span>
                <p class="task__goal-value">{{ task.acceptanceCriteria }}</p>
              </div>
            </div>
            <!-- #64 P-39：手动结构编辑（时长步进 / 插 / 删）。顺序权威=subtasks.order，保存后静默刷新。
                 2026-11-06 二次走查：面板从「卡片外的虚线框」收进任务卡内部
                 （同一张高亮卡、底部一条细分割线），并把三类操作拆成上下两行——
                 此前 6 个控件挤一排，红色「删除」与「插入」只隔 6px，手一抖就删错任务。 -->
            <div v-if="editingTaskId === task.id && structuralEditMode" class="task-edit" role="group" aria-label="任务微调">
              <!-- 第一行：删除（独立在右端，远离下面的插入键）。2026-11-25 去时间化：
                   单课分钟不再由用户微调，避免继续强化「每节课必须撑够 N 分钟」的暗示。 -->
              <div v-if="task.status === 'todo'" class="task-edit__row task-edit__row--split">
                <button
                  type="button"
                  class="task-edit__danger"
                  :disabled="structuralEditBusy"
                  @click="emit('delete-task', task)"
                >
                  <svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true"><path fill="currentColor" d="M9 3h6l1 2h4v2H4V5h4l1-2zM6 8h12l-1 12a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2L6 8zm3 3v8h2v-8H9zm4 0v8h2v-8h-2z"/></svg>
                  删除此任务
                </button>
              </div>
              <!-- 第二行：插入新任务（输入框吃满整行，插入键内嵌右端） -->
              <div class="task-edit__insert">
                <span class="task-edit__plus" aria-hidden="true">+</span>
                <input
                  v-model="insertTitle"
                  class="task-edit__input"
                  maxlength="120"
                  placeholder="在此之后插入一个新任务…"
                  aria-label="插入新任务的内容"
                  @keyup.enter="emit('insert-task-after', stage, task)"
                />
                <button
                  type="button"
                  class="task-edit__submit"
                  :disabled="structuralEditBusy || !insertTitle.trim()"
                  @click="emit('insert-task-after', stage, task)"
                >插入</button>
              </div>
            </div>
            </div>
            </template>
            <!-- 阶段末尾「插入任务」（2026-12-05 走查）：逐条微调横幅承诺「可删除或插入单条任务」，
                 但此前插入入口只藏在「微调」面板里——而「微调」只挂在未锁的 todo 任务上，
                 于是整页找不到任何加号，末几节待解锁课次又全被锁死。现在每个可编辑阶段
                 底部各给一条常驻插入行（无需先点进某条任务）。 -->
            <div v-if="structuralEditMode && canEditStage(stage)" class="stage-insert">
              <span class="stage-insert__plus" aria-hidden="true">+</span>
              <input
                v-model="stageInsertTitle[stageKey(stage, si)]"
                class="stage-insert__input"
                maxlength="120"
                :placeholder="stageTasks(stage).length ? '在本阶段末尾插入一个新任务…' : '为这个阶段插入第一个任务…'"
                :aria-label="`在阶段 ${stageNo(stage, si)} 末尾插入新任务`"
                @keyup.enter="emit('insert-task-at-stage-end', stage, si)"
              />
              <button
                type="button"
                class="stage-insert__submit"
                :disabled="structuralEditBusy || !(stageInsertTitle[stageKey(stage, si)] || '').trim()"
                @click="emit('insert-task-at-stage-end', stage, si)"
              >插入</button>
            </div>
            <p v-else-if="structuralEditMode" class="stage-insert__locked">
              {{ stageHasRunningTask(stage) ? '这个阶段有课堂正在进行，先结束课堂再调整。' : '这个阶段还没解锁，学到这里才能调整。' }}
            </p>
          </div>
        </div>
      </section>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import {
  hasTaskGoalDetail,
  objectivesOf,
  stageDoneCount,
  stageLockedOfStage,
  stageNo,
  stageSubtitle,
  stageTasks,
  taskCls as taskClsOf,
  taskGoalPreview,
  taskKindText,
  taskLockReason as taskLockReasonOf,
  taskObjectivesOf,
  stageStatus as stageStatusOf,
  type TaskVisualClass,
} from './pathDetailView';
import type { PathMaterialRef, PathStageRow, PathTaskRow } from './types';

const insertTitle = defineModel<string>('insertTitle', { default: '' });
const stageInsertTitle = defineModel<Record<string, string>>('stageInsertTitle', { default: () => ({}) });

const props = defineProps<{
  stages: PathStageRow[];
  openStages: number[];
  currentTask: PathTaskRow | null;
  canLearn: boolean;
  structuralEditMode: boolean;
  editingTaskId: string | null;
  structuralEditBusy: boolean;
  expandedTaskGoalIds: Set<string>;
  canEditTask: (task: PathTaskRow) => boolean;
  canEditStage: (stage: PathStageRow) => boolean;
  stageHasRunningTask: (stage: PathStageRow) => boolean;
  /** 整卡生成中（尚无阶段可学） */
  lifecyclePreparing: boolean;
  /** 生成失败/陈旧（含无阶段可学） */
  lifecycleFailed: boolean | null;
  visibleRefs: (task: PathTaskRow) => PathMaterialRef[];
  hiddenRefs: (task: PathTaskRow) => PathMaterialRef[];
  refLabel: (ref: PathMaterialRef) => string;
  refClickable: (ref: PathMaterialRef) => boolean;
  refTitle: (ref: PathMaterialRef) => string;
}>();

const emit = defineEmits<{
  (e: 'toggle-stage', si: number): void;
  (e: 'toggle-all-stages'): void;
  (e: 'toggle-task-goal', taskId: string): void;
  (e: 'start-learning', taskId: string): void;
  (e: 'view-feedback', task: PathTaskRow): void;
  (e: 'open-material-ref', ref: PathMaterialRef): void;
  (e: 'exit-structural-edit'): void;
  (e: 'toggle-task-editor', taskId: string): void;
  (e: 'insert-task-after', stage: PathStageRow, task: PathTaskRow): void;
  (e: 'insert-task-at-stage-end', stage: PathStageRow, si: number): void;
  (e: 'delete-task', task: PathTaskRow): void;
}>();

function stageStatus(stage: PathStageRow, si: number) {
  return stageStatusOf(props.stages, stage, si);
}

function stageLocked(stage: PathStageRow): boolean {
  return stageLockedOfStage(stage);
}

const allTasks = computed(() => props.stages.flatMap((stage) => stageTasks(stage)));
/** 路径已有学习痕迹（完成过 / 正在学）：当前课次的按钮说「继续学习」，不再从零开始。 */
const hasProgress = computed(() => allTasks.value.some((t) => t.status === 'completed' || t.status === 'in_progress'));
const allStagesOpen = computed(() => props.stages.length > 0 && props.stages.every((_, i) => props.openStages.includes(i)));

/** 无阶段时的说明：生成中正向可理解、失败不冒充「准备中」、其余保留原空态。 */
const emptyCopy = computed(() => {
  if (props.lifecycleFailed) {
    return {
      kicker: '路径准备未完成',
      title: '阶段与课程尚未生成',
      hint: '可以点击上方按钮重试，已完成的进度会保留。',
    };
  }
  if (props.lifecyclePreparing) {
    return {
      kicker: '路径准备中',
      title: '正在根据你的目标安排阶段与课程',
      hint: '通常 1–2 分钟，完成后会自动显示，无需刷新。',
    };
  }
  return { kicker: '路径准备中', title: '还没有阶段与任务', hint: '' };
});

function taskCls(task: PathTaskRow): TaskVisualClass {
  return taskClsOf(task, {
    canLearn: props.canLearn,
    stages: props.stages,
    currentTask: props.currentTask,
    allTasks: allTasks.value,
  });
}

function taskLockReason(task: PathTaskRow): string {
  return taskLockReasonOf(props.stages, task);
}

function stageKey(stage: PathStageRow, si: number) {
  return String(stage.id || `stage-${si}`);
}
</script>
