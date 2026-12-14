/**
 * 目标规划页阶段导航：阶段状态字与三步面包屑。
 *
 * 2026-12-14 从 V2GoalConversation.vue 抽出，判据与文案逐字不变。
 */
import { computed, type Ref } from 'vue';
import type { useGoalLive } from '@/views/learner/useGoalLive';

type GoalPhase = 'preview' | 'generating' | 'done';

export function useGoalStageNav(
  live: ReturnType<typeof useGoalLive>,
  phase: Ref<GoalPhase>
) {
  const stageLabel = computed(() => {
    /* generating 与 stageIndex 无关：stageIndex 只在 stage 落库时翻转（proposing→ready），
       而「确认，生成我的路径」按下时 stageIndex 仍是 3 —— 此时面板顶还写「可生成路径」，
       与屏幕上正在转的生成浮层互相矛盾，读起来像还停在「等你点确认」。 */
    if (phase.value === 'generating') return '生成中…';
    /* 终态优先：stageIndex 在 completed 时也返回 3，旧口径会让已创建路径的会话
       永远挂着「可生成路径」，像还在等用户点确认（2026-12-11 走查）。 */
    if (live.stage === 'completed' || live.isCompleted) {
      return live.learningPath ? '路径已创建' : '本次未生成路径';
    }
    if (live.stageIndex === 3) return '可生成路径';
    if (live.stageIndex === 2) return '方案确认中';
    /* 澄清期状态字由三态清单推导（2026-11-17）：
       只把「还没聊到」算作还差；系统默认/推断项单独提示待校准，不再算成已收集。 */
    if (live.missingCount > 0 && live.defaultCount > 0) return `还差 ${live.missingCount} 项 · ${live.defaultCount} 项默认`;
    if (live.missingCount > 0) return `还差 ${live.missingCount} 项关键信息`;
    if (live.defaultCount > 0) return `${live.defaultCount} 项默认待校准`;
    return '关键信息已收齐';
  });

  /** 面包屑步标（2026-11-05 极简进度条）：已完成=✓（文字压暗不抢焦点）、
      进行中=空串（CSS 渲染呼吸蓝点）、未开始=序号（暗灰不催促） */
  /** 终态（completed）在 stageIndex 里仍算第 3 步，于是「已生成路径」的会话
     第 3 步一直显示进行中的呼吸点，与侧栏「路径已创建」互相打架（2026-12-12 复查）。
     有路径 = 三步全部走完；确认后被拒（硬阻断）= 第 3 步打叉，不再伪装进行中。 */
  const flowDone = computed(() => live.stage === 'completed' && !!live.learningPath);
  const flowRejected = computed(() => live.stage === 'completed' && !live.learningPath);
  function stageMark(i: number) {
    if (flowDone.value) return '✓';
    if (flowRejected.value && i === 3) return '×';
    if (live.stageIndex > i) return '✓';
    if (live.stageIndex === i) return '';
    return String(i);
  }

  /** 阶段标题拆两档（2026-11-05 用户裁定「全篇粗体显笨重」）：
      「拆题：把题目场景翻译成…」里冒号前是短标签（重）、冒号后是描述（常规）。
      没有冒号时整句按描述走，不再整句加粗。 */
  function stageCls(i: number) {
    if (flowDone.value) return { 'stage-nav__item--done': true };
    if (flowRejected.value && i === 3) return { 'stage-nav__item--failed': true };
    return {
      'stage-nav__item--current': live.stageIndex === i,
      'stage-nav__item--done': live.stageIndex > i
    };
  }

  return { stageLabel, flowDone, flowRejected, stageMark, stageCls };
}
