<template>
  <!-- 注册设置（2026-11-29 从「用户账号」页头迁入 系统设置 → 访问与安全）：
       它和入站/出站放在同一页，构成「谁能进管理台 / 谁能建号 / 后端能连哪」三块；
       两项都是保存即生效，不参与页面底部「保存策略」的整域提交。 -->
  <div class="rs-panel">
    <div v-if="settingsUnknown" class="mk-alert mk-alert--row" role="alert">
      <span class="mk-alert__msg">注册设置读取失败，开关状态未知</span>
      <button type="button" class="mk-alert__btn" @click="retrySettings">重试</button>
    </div>
    <div class="rs-row">
      <div class="rs-row__text">
        <b title="允许访客在登录页自行注册账号。">新用户注册</b>
      </div>
      <MkSwitch
        :model-value="registrationEnabled === true"
        :busy="registrationBusy"
        :disabled="settingsUnknown"
        :tone="registrationTemporaryUnavailable ? 'warn' : 'default'"
        aria-label="新用户注册"
        :state-text="settingsUnknown ? '读取失败' : registrationStateText"
        @update:model-value="setRegistration"
      />
    </div>

    <div class="rs-row">
      <div class="rs-row__text">
        <b title="按 IP 限制每日注册数，防止脚本批量注册。">{{ IP_QUOTA_TITLE }}</b>
        <!-- 配额关闭时不显示「每日上限 / 当前不限制」这行灰字；开关打开后再展开输入框。 -->
        <label v-if="registerIpQuotaEnabled || settingsUnknown" class="rs-quota">
          <span class="mk-field__label">每日上限</span>
          <template v-if="registerIpQuotaEnabled">
            <input
              type="number"
              class="mk-field__input"
              min="1"
              max="100"
              :value="quotaInput"
              :disabled="quotaBusy"
              @change="onQuotaInput"
            />
            <em>个 / IP</em>
          </template>
          <span v-else class="rs-quota__off">读取失败</span>
        </label>
        <button
          v-if="registerIpQuotaEnabled && quotaDirty"
          type="button"
          class="mk-btn mk-btn--sm mk-btn--primary"
          :disabled="quotaBusy"
          @click="saveQuota(registerIpQuotaEnabled === true, quotaInput)"
        >保存上限</button>
      </div>
      <MkSwitch
        :model-value="registerIpQuotaEnabled === true"
        :busy="quotaBusy"
        :disabled="settingsUnknown"
        :aria-label="IP_QUOTA_TITLE"
        :state-text="settingsUnknown ? '读取失败' : (registerIpQuotaEnabled === true ? '已开启' : '已关闭')"
        @update:model-value="setQuotaEnabled"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import MkSwitch from '@/components/mk/MkSwitch.vue'
import { authAPI } from '@/api/auth'
import { toast } from '@/utils/toast'
import { errMsg, loadLiveData, registrationEnabled, registerIpQuotaEnabled, registerIpDailyQuota, updateRegistrationSetting, updateRegisterIpQuotaSetting } from './live'
import { askConfirm } from './useConfirm'

const IP_QUOTA_TITLE = '单 IP 每日注册配额'

/** 未加载/读取失败时两个开关的值都是 null：不能按 false 渲染成「关闭 / 不限制」 */
const settingsUnknown = computed(() => registrationEnabled.value === null || registerIpQuotaEnabled.value === null)
function retrySettings(): void {
  void loadLiveData()
}

/* ---------- 注册开关（高风险，二次确认） ---------- */
const registrationBusy = ref(false)
/** 生效值：配置开但核心学习服务阻断时注册实际不可用（auth.ts registration-status） */
const registrationTemporaryUnavailable = ref(false)
async function loadRegistrationStatus(): Promise<void> {
  try {
    const s = await authAPI.getRegistrationStatus()
    registrationTemporaryUnavailable.value = s.temporaryUnavailable === true
  } catch {
    registrationTemporaryUnavailable.value = false
  }
}
const registrationStateText = computed(() => {
  const base = registrationEnabled.value === true ? '已开启' : '已关闭'
  // 配置开着但核心学习服务阻断时仍写「已开启 · 暂不可用」：开关真实值 + 生效性两件事都要说
  return registrationTemporaryUnavailable.value ? `${base} · 暂不可用` : base
})
async function setRegistration(target: boolean): Promise<void> {
  if (registrationBusy.value || registrationEnabled.value === null) return
  if (target === registrationEnabled.value) return
  const ok = await askConfirm({
    title: target ? '开放注册' : '关闭注册',
    message: target
      ? '确认开放新用户自助注册？\n任何人都能通过注册页创建账号。'
      : '确认关闭新用户自助注册？\n关闭后新账号只能由管理员手动创建。',
    confirmText: target ? '开放注册' : '关闭注册',
    danger: target,
  })
  if (!ok) return
  registrationBusy.value = true
  try {
    await updateRegistrationSetting(target)
    await loadRegistrationStatus()
    toast.success(target ? '注册已开放' : '注册已关闭，新账号只能由管理员创建')
  } catch (e) {
    registrationEnabled.value = !target
    toast.error(`切换失败：${errMsg(e)}`)
  } finally {
    registrationBusy.value = false
  }
}

/* ---------- 单 IP 每日注册配额（默认关，避免误伤同一出口的正常注册） ---------- */
const quotaBusy = ref(false)
const quotaInput = ref(5)
/** 已落盘的限额：状态词只报它，改数字未保存时屏幕上不出现新值 */
const quotaSaved = ref(5)
watch(
  () => registerIpDailyQuota.value,
  (v) => {
    if (typeof v === 'number' && v >= 1 && v <= 100) {
      quotaInput.value = v
      quotaSaved.value = v
    }
  },
  { immediate: true },
)
const quotaDirty = computed(() => quotaInput.value !== quotaSaved.value)
/** 配额输入只在 change 时校验：清空/非法值回退最近一次有效值（Number('')=0 会被钳到 1 静默改值） */
function onQuotaInput(e: Event): void {
  const input = e.target as HTMLInputElement
  const raw = input.value.trim()
  const v = Number(raw)
  if (!raw || !Number.isInteger(v) || v < 1) {
    input.value = String(quotaInput.value)
    return
  }
  quotaInput.value = Math.min(100, Math.max(1, v))
}
async function setQuotaEnabled(enabled: boolean): Promise<void> {
  if (quotaBusy.value) return
  if (enabled && !registerIpQuotaEnabled.value) {
    const ok = await askConfirm({
      title: '启用单 IP 每日注册配额',
      message: `开启后，同一 IP 24 小时内最多注册 ${quotaInput.value} 个账号。\n若您所在网络有多个真实用户共享出口 IP，可能误伤正常注册。`,
      confirmText: '启用配额',
      danger: false,
    })
    if (!ok) return
  }
  await saveQuota(enabled, quotaInput.value)
}
async function saveQuota(enabled: boolean, quota: number): Promise<void> {
  if (quotaBusy.value) return
  quotaBusy.value = true
  try {
    await updateRegisterIpQuotaSetting(enabled, quota)
    quotaSaved.value = quota
    toast.success(enabled ? `配额已启用：每 IP 每日 ${quota} 个` : '配额已关闭，注册不再限制数量')
  } catch (e) {
    quotaInput.value = quotaSaved.value
    toast.error(`保存失败：${errMsg(e)}`)
  } finally {
    quotaBusy.value = false
  }
}

/* 常驻面板：挂载即问一次「注册实际可用吗」 */
onMounted(() => { void loadRegistrationStatus() })
</script>

<style scoped>
.rs-panel {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
}
.rs-panel > .mk-alert {
  grid-column: 1 / -1;
  margin: 12px 20px 0;
}
.rs-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wf-space-6);
  padding: 14px 20px;
}
.rs-row + .rs-row { border-left: 1px solid var(--mk-line); }
@media (max-width: 959.98px) {
  .rs-panel { grid-template-columns: minmax(0, 1fr); }
  .rs-row { padding: 12px 16px; }
  .rs-row + .rs-row { border-left: 0; border-top: 1px solid var(--mk-line); }
}
.rs-row__text { display: grid; gap: var(--wf-space-1); min-width: 0; }
/* 状态词与轨道固定不压缩：390 下「单 IP 每日注册配额」文字再长，也只让左侧文字换行 */
.rs-row > .mk-switch { flex: none; }
.rs-row__text b { font-size: var(--mk-fs-body); color: var(--mk-ink); }
.rs-quota { display: inline-flex; align-items: center; gap: var(--wf-space-2); margin-top: 4px; }
.rs-quota .mk-field__input { width: 88px; }
.rs-quota em { font-style: normal; font-size: var(--mk-fs-micro); color: var(--mk-muted); }
.rs-quota__off { font-size: var(--mk-fs-micro); color: var(--mk-muted); }
</style>
