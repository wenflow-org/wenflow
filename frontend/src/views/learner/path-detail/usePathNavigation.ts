/**
 * 路径详情页的页面跳转：进入课堂 / 查看当堂评估反馈。
 *
 * 从 V2LearningPathDetail.vue 拆出；带 pathId 进课堂与「无评估记录」降级引导
 * 的文案、去向保持不变。
 */
import { useRouter } from 'vue-router';
import { aiTeachingAPI } from '@/api/aiTeaching';
import { askConfirm } from '@/views/admin/useConfirm';
import type { PathDetailRecord, PathTaskRow } from '@/views/learner/path-detail/types';

export function usePathNavigation(
  pathId: Readonly<{ value: string }>,
  path: Readonly<{ value: PathDetailRecord | null }>,
) {
  const router = useRouter();

  function goLearn(taskId: string) {
    // 带 pathId 进课堂：评估页的「返回学习路径」据此回本页（缺省只能退回列表，2026-09-25）
    const pid = path.value?.id;
    router.push(pid ? { path: `/learn/${taskId}`, query: { pathId: pid } } : `/learn/${taskId}`);
  }

  async function viewFeedback(task: PathTaskRow) {
    try {
      const detail = await aiTeachingAPI.getLatestTaskEvaluation(task.id);
      if (detail?.sessionId) {
        const pathQuery = pathId.value ? `?pathId=${encodeURIComponent(pathId.value)}` : '';
        router.push(`/learn/${task.id}/evaluation/${detail.sessionId}${pathQuery}`);
        return;
      }
    } catch {
      /* 无评估记录或加载失败：走降级引导 */
    }
    // 降级：无当堂评估记录时给出可操作的替代入口（回看历史；或用户自行重新进入任务学习）
    // 2026-12-09 降噪：后一句「你可以回看学习历史，也可以直接打开这个任务重新进入」是对按钮的
    // 二次指路（右下角就是「回看学习历史」），删。但「可能还在结算中」这种尚在处理的判断必须留——
    // 它决定用户是「等一会儿」还是「现在就去历史里找」，删了就只剩一句无可作为的否定。
    const go = await askConfirm({
      title: '暂无当堂评估记录',
      message: '这节课还没有生成学习反馈，可能还在结算中。',
      confirmText: '回看学习历史',
      danger: false,
    });
    if (go) router.push('/user/learning-history');
  }

  return { goLearn, viewFeedback };
}
