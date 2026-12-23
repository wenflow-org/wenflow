/**
 * 从 V2LearningPage.vue 拆出，职责边界：
 * - 课后「延伸学习」模式的状态（?mode=extension 与内存标记双通道）；
 * - 延伸课入口：同步 URL、清场上一课、重开课堂；
 * - 常规/复习/延伸三种开课模式里「是否延伸」的唯一判定。
 * 不负责常规会话启动（boot 仍在主 SFC），也不改任何请求参数与跳转时序。
 */
import { ref, watch, type Ref } from 'vue';
import type { RouteLocationNormalizedLoaded } from 'vue-router';
import { toast } from '@/utils/toast';
import type { ChatMsg } from '@/views/learner/learningChat';

export interface ExtensionChatDeps {
  route: RouteLocationNormalizedLoaded;
  boot: () => Promise<void>;
  resetPeer: () => void;
  actionBusy: Ref<boolean>;
  cancelEvaluationRedirect: () => void;
  msgs: Ref<ChatMsg[]>;
  checkpoint: { value: unknown };
  checkpointPending: Ref<boolean>;
  completed: Ref<boolean>;
  finalizing: Ref<boolean>;
  /** 复用页面已有的 extensionMode（拆分后由状态层单一持有） */
  extensionMode?: Ref<boolean>;
}

export function useExtensionChat(deps: ExtensionChatDeps) {
  const {
    route, boot, resetPeer, actionBusy, cancelEvaluationRedirect,
    msgs, checkpoint, checkpointPending, completed, finalizing,
  } = deps;

  /** 延伸学（#124）：从完成浮层进入，基于已完成的本课做额外学习；不结算任务。用 ref 而非 computed——
   *  进入延伸课时只改 URL 不触发路由重载，刷新后靠 ?mode=extension 恢复。 */
  const extensionMode = deps.extensionMode ?? ref(route.query.mode === 'extension');
  /** 开课请求按「当前 URL + 显式延伸意图」判模式，不只读 ref（2026-12-11 结算后继续练习竞态）：
   *  从总结页 router.push 进来时若组件实例/初始化时序让 ref 落后一帧，会误走常规开课，
   *  服务端把已完成任务回成 completed，又静默退回总结页——用户看到的就是「第一次点了没反应」。
   *  ref 仍保留：课堂内 startExtension() 用 history.replaceState 同步 URL，不一定触发 route 更新。
   *  判定函数留在主 SFC（契约测试逐字断言该行），本文件只维护 extensionMode 与入口动作。 */
  watch(
    () => route.query.mode,
    (mode) => { extensionMode.value = mode === 'extension'; },
  );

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
    } catch (e) {
      const err = e as { message?: string; response?: { data?: { error?: { message?: string } } } };
      toast.error(err?.message || err?.response?.data?.error?.message || '延伸学习暂不可用，请稍后重试');
    } finally {
      actionBusy.value = false;
    }
  }

  return { extensionMode, startExtension };
}
