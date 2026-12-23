import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { nextTick, ref, type Ref } from 'vue';

const state = vi.hoisted(() => ({ online: null as unknown as Ref<boolean> }));
const toastSuccess = vi.hoisted(() => vi.fn());
vi.mock('@/composables/useOnline', () => ({ useOnline: () => ({ online: state.online }) }));
vi.mock('@/utils/toast', () => ({ toast: { success: toastSuccess } }));

import OfflineBanner from '../ui/OfflineBanner.vue';

describe('全站断网提示（OfflineBanner）', () => {
  beforeEach(() => {
    state.online = ref(true);
    toastSuccess.mockClear();
  });

  it('断网时顶部显示唯一一条全站提示，恢复后隐藏并提示网络已恢复', async () => {
    const w = mount(OfflineBanner);
    expect(w.find('.offline-bar').exists()).toBe(false);

    state.online.value = false;
    await nextTick();
    expect(w.find('.offline-bar').exists()).toBe(true);
    expect(w.find('.offline-bar').text()).toContain('网络已断开，页面可能不是最新内容');
    expect(w.find('.offline-bar').attributes('role')).toBe('status');

    state.online.value = true;
    await nextTick();
    expect(w.find('.offline-bar').exists()).toBe(false);
    expect(toastSuccess).toHaveBeenCalledWith('网络已恢复');
    w.unmount();
  });
});
