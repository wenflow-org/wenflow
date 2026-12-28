import { computed, nextTick, onBeforeUnmount, ref, watch, type ComputedRef, type Ref } from 'vue';
import { feedDesc, isTestAccount, skillLabelOf, type BriefData, type FeedView } from './overviewFormatters';

export function useOverviewFeed(options: {
  data: ComputedRef<BriefData | null>;
  hideTestAccounts: Ref<boolean>;
}) {
  const { data, hideTestAccounts } = options;

  const testFilteredFeed = computed(() => {
    const feed = data.value?.feed || [];
    return hideTestAccounts.value ? feed.filter((f) => !isTestAccount(f.text)) : feed;
  });

  const feedRows = computed<FeedView[]>(() => {
    const out: FeedView[] = [];
    for (const f of testFilteredFeed.value) {
      const last = out[out.length - 1];
      const m = /^执行失败：(.+)（(.+)）$/.exec(f.text);
      const text = m ? `执行失败：${skillLabelOf(f.agentId || m[1])}（${m[2]}）` : f.text;
      if (f.tone === 'bad' && m && last && last.tone === 'bad' && last.count > 0 && last.text.startsWith('执行失败：') && last.desc.startsWith('Skill · ')) {
        last.count += 1;
        const rawName = f.agentId || (m[1] !== '未知节点' ? m[1] : '');
        const name = rawName ? skillLabelOf(rawName) : '';
        if (name && !last.desc.includes(name)) last.desc = `${last.desc}、${name}`;
        continue;
      }
      out.push({ time: f.time, text, desc: feedDesc(f), tone: f.tone, errorCategory: f.errorCategory, count: 1 });
    }
    return out.slice(0, 12);
  });

  /* 底部渐隐只在「确有下文被裁」时挂 */
  const feedRef = ref<HTMLElement | null>(null);
  const feedOverflow = ref(false);

  function measureFeedOverflow() {
    const el = feedRef.value;
    feedOverflow.value = !!el && el.scrollHeight > el.clientHeight + 1;
  }

  let feedRo: ResizeObserver | null = null;
  watch(feedRef, (el) => {
    feedRo?.disconnect();
    feedRo = null;
    if (!el || typeof ResizeObserver === 'undefined') return;
    feedRo = new ResizeObserver(() => measureFeedOverflow());
    feedRo.observe(el);
    measureFeedOverflow();
  });
  watch(feedRows, () => { void nextTick(measureFeedOverflow); });

  onBeforeUnmount(() => {
    feedRo?.disconnect();
    feedRo = null;
  });

  return {
    testFilteredFeed,
    feedRows,
    feedRef,
    feedOverflow,
    measureFeedOverflow,
  };
}
