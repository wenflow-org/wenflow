/**
 * 设置页 · 账号安全（修改密码 + 停用账号）逻辑。
 *
 * 从 Settings.vue 抽出（该文件在 filesize 基线内冻结，只许减行）：
 *  - ACC-07：停用失败把服务端错误写到危险卡内（deactivateError + role=alert + aria-invalid），
 *    弹窗关闭后保留输入值并把焦点送回密码框，不再只丢一条 4 秒后消失的 toast；
 *  - ACC-08：修改密码的服务端「当前密码不正确」归因到 #pwd-old 字段（红框 + aria-invalid +
 *    aria-describedby），焦点回到当前密码框；其它服务端/网络错误仍走 general 卡内文本。
 */
import { computed, nextTick, reactive, ref } from 'vue';
import { useRouter } from 'vue-router';
import { askConfirm, doneConfirm, failConfirm } from '@/views/admin/useConfirm';
import { toast } from '@/utils/toast';
import request from '@/utils/api';
import { useUserStore } from '@/stores/user';

/** 与原 Profile.vue 的 getErrorMessage 同口径（保留各自的兜底文案） */
const secErrorText = (e: any, fallback: string) =>
  e?.response?.data?.error?.message || e?.response?.data?.error || e?.message || fallback;

export function useSettingsSecurity() {
  const router = useRouter();

  /* ==================== 修改密码 ==================== */
  const pwdForm = reactive({ oldPassword: '', newPassword: '', confirmPassword: '' });
  const pwdSubmitting = ref(false);
  const pwdOldEl = ref<HTMLInputElement | null>(null);
  const pwdNewEl = ref<HTMLInputElement | null>(null);
  const pwdConfirmEl = ref<HTMLInputElement | null>(null);
  const showPwd = reactive({ old: false, new: false, confirm: false });
  /* 校验错误贴在对应字段下（toast 会把「第几个框错了」这件事说丢，错误一多也留不住）。
     general 只接无法归因到某个输入框的服务端/网络失败。 */
  const pwdErrors = reactive({ old: '', new: '', confirm: '', general: '' });
  const pwdCanSubmit = computed(
    () => pwdForm.oldPassword.length > 0 && pwdForm.newPassword.length >= 8 && pwdForm.confirmPassword.length > 0
  );

  function clearPwdError(field: 'old' | 'new' | 'confirm') {
    pwdErrors[field] = '';
    pwdErrors.general = '';
    if (field === 'new') pwdErrors.confirm = '';
  }

  function onPwdInput(field: 'new' | 'confirm') {
    clearPwdError(field);
  }

  const handleChangePassword = async () => {
    if (pwdSubmitting.value) return;
    pwdErrors.old = '';
    pwdErrors.new = '';
    pwdErrors.confirm = '';
    pwdErrors.general = '';

    if (!pwdForm.oldPassword) {
      pwdErrors.old = '请输入当前密码';
      pwdOldEl.value?.focus({ preventScroll: true });
      return;
    }
    if (pwdForm.newPassword.length < 8) {
      pwdErrors.new = '新密码至少 8 位';
      pwdNewEl.value?.focus({ preventScroll: true });
      return;
    }
    if (!/[a-zA-Z]/.test(pwdForm.newPassword) || !/[0-9]/.test(pwdForm.newPassword)) {
      pwdErrors.new = '新密码需同时包含字母和数字';
      pwdNewEl.value?.focus({ preventScroll: true });
      return;
    }
    if (!pwdForm.confirmPassword) {
      pwdErrors.confirm = '请再次输入新密码';
      pwdConfirmEl.value?.focus({ preventScroll: true });
      return;
    }
    if (pwdForm.newPassword !== pwdForm.confirmPassword) {
      pwdErrors.confirm = '两次输入的新密码不一致';
      pwdConfirmEl.value?.focus({ preventScroll: true });
      return;
    }

    pwdSubmitting.value = true;
    try {
      await request.post('/auth/change-password', {
        oldPassword: pwdForm.oldPassword,
        newPassword: pwdForm.newPassword,
      });
      toast.success('密码已更新，所有设备已退出登录，请用新密码重新登录');
      pwdForm.oldPassword = pwdForm.newPassword = pwdForm.confirmPassword = '';
      showPwd.old = showPwd.new = showPwd.confirm = false;
      await useUserStore().logout();
      await router.replace('/login');
    } catch (error: any) {
      const message = secErrorText(error, '修改失败，请稍后再试');
      const code = error?.response?.data?.error?.code;
      /* ACC-08：后端以 400 PASSWORD_MISMATCH /「当前密码不正确」明确指向当前密码框，
         归因到 pwdErrors.old（紧贴 #pwd-old 的字段级错误），不再挂在规则说明下方。 */
      if (code === 'PASSWORD_MISMATCH' || message.includes('当前密码')) {
        pwdErrors.old = message;
        await nextTick();
        pwdOldEl.value?.focus({ preventScroll: true });
      } else {
        // 无法定位到具体字段的服务端/网络失败：保留在卡内可见，并给读屏播报
        pwdErrors.general = message;
      }
    } finally {
      pwdSubmitting.value = false;
    }
  };

  /* ==================== 停用账号 ==================== */
  const deactivatePassword = ref(''); const showDeactivatePwd = ref(false);
  const deactivating = ref(false);
  /** 危险卡内联错误（ACC-07）：弹窗关闭后仍留在卡内，输入框红框 + aria-describedby 指向它 */
  const deactivateError = ref('');
  const deactivateInputEl = ref<HTMLInputElement | null>(null);

  function clearDeactivateError() {
    deactivateError.value = '';
  }

  const handleDeactivate = async () => {
    if (!deactivatePassword.value) {
      toast.error('请输入当前密码以确认停用');
      return;
    }
    deactivateError.value = '';
    const ok = await askConfirm({
      title: '停用账号',
      // 与后端一致：/users/me/deactivate 是软删除（deletedAt + deletedBy），管理员可 restore。
      // 页面卡里已经讲过恢复路径，弹窗只确认这一步，不复读同一句。
      message: '停用后当前账号会立即退出登录；数据保留，需要管理员操作才能恢复。',
      confirmText: '停用',
      danger: true,
      busy: true,
    });
    if (!ok) return;
    deactivating.value = true;
    try {
      await request.post('/users/me/deactivate', { password: deactivatePassword.value });
      // store 在 handler 里取（不在 setup 取）：本页有挂载回归测试且未装 pinia
      await useUserStore().logout();
      deactivatePassword.value = ''; showDeactivatePwd.value = false;
      toast.success('账号已停用');
      await router.replace('/login');
      doneConfirm();
    } catch (error: any) {
      /* ACC-07：失败不丢输入、不清空、不把焦点丢回按钮——弹窗照常关闭（failConfirm），
         错误写进危险卡并聚焦密码框，用户可直接改完重试。 */
      deactivateError.value = secErrorText(error, '停用失败，请稍后重试');
      toast.error(deactivateError.value);
      failConfirm();
      /* 先解除禁用态再聚焦：输入框 :disabled="deactivating"，若等 finally 才解除，
         下面 focus() 会打在仍 disabled 的节点上被浏览器忽略；同时等两拍让弹窗
         的 useOverlay 先把焦点归还触发按钮，再由我们把焦点移到密码框。 */
      deactivating.value = false;
      await nextTick();
      await nextTick();
      deactivateInputEl.value?.focus({ preventScroll: true });
    } finally {
      deactivating.value = false;
    }
  };

  return {
    pwdForm, pwdSubmitting, pwdOldEl, pwdNewEl, pwdConfirmEl, showPwd,
    pwdErrors, pwdCanSubmit, clearPwdError, onPwdInput, handleChangePassword,
    deactivatePassword, showDeactivatePwd, deactivating, deactivateError,
    deactivateInputEl, clearDeactivateError, handleDeactivate,
  };
}
