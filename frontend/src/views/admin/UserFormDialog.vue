<template>
  <Teleport to="body">
    <div v-if="open" ref="maskRef" class="mk-modal">
      <div ref="panelRef" class="mk-modal__panel" role="dialog" :aria-label="user ? '编辑用户' : '新建用户'" @keydown.enter="onEnterSubmit">
        <div class="mk-modal__head">
          <h3 class="mk-modal__title">{{ user ? `编辑用户 · ${user.name}` : '新建用户' }}</h3>
          <button type="button" class="mk-modal__close" aria-label="关闭" @click="close"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" style="display:block"><path d="M18 6 6 18M6 6l12 12" /></svg></button>
        </div>
        <div class="mk-modal__body">
          <!-- 提交失败错误条（P32：POST /api/admin/users 403 时此前只发 4s toast，
               截图取证时已消失，管理员只看到弹窗原样不动＝静默失败。
               改为弹窗内常驻错误条直出后端 message，与 ModelEditor/ProviderEditor 弹窗同款。 -->
          <div v-if="submitError" class="mk-alert mk-alert--row" role="alert">
            <span class="mk-alert__msg">{{ submitError }}</span>
          </div>
          <label class="mk-field" :class="{ 'mk-field--error': errors.name }">
            <span class="mk-field__label">用户名 <em class="mk-field__req">*</em></span>
            <input v-model="form.name" class="mk-field__input" placeholder="例如：陈晓" />
            <!-- name 同时是登录用户名与忘记密码的输入项。当前后端只在改密时递增 tokenVersion /
                 吊销会话（admin/users.ts），改 name 不会踢下线；旧提示来自 2026-11-28 的旧行为，现按当前实现说明。 -->
            <span v-if="user && form.name !== user.name" class="mk-field__hint">同时用于登录和找回密码；改名后旧用户名不能再登录，当前会话不受影响，仍可用邮箱登录</span>
            <span v-if="errors.name" class="mk-field__err">{{ errors.name }}</span>
          </label>
          <label class="mk-field" :class="{ 'mk-field--error': errors.email }">
            <span class="mk-field__label">邮箱 <em class="mk-field__req">*</em></span>
            <input v-model="form.email" class="mk-field__input" placeholder="name@example.com" />
            <span v-if="errors.email" class="mk-field__err">{{ errors.email }}</span>
          </label>
          <label v-if="isLive" class="mk-field" :class="{ 'mk-field--error': errors.password }">
            <span class="mk-field__label">{{ user ? '重置密码' : '初始密码' }} <em v-if="!user" class="mk-field__req">*</em></span>
            <input
              v-model="form.password"
              type="password"
              class="mk-field__input"
              :aria-describedby="user ? 'ufd-password-hint' : undefined"
              :placeholder="user ? '留空则不修改' : '至少 8 位，含字母和数字'"
            />
            <!-- 占位符已写「留空则不修改」，这里只补校验规则（2026-11-29 用户：
                 两行都在说「留空」，重复）。 -->
            <span v-if="user" id="ufd-password-hint" class="mk-field__hint">需 ≥8 位并含字母和数字；保存后该用户所有设备退出，需用新密码重新登录</span>
            <span v-if="errors.password" class="mk-field__err">{{ errors.password }}</span>
          </label>
          <label v-if="isLive && !user" class="mk-field" :class="{ 'mk-field--error': errors.confirmPassword }">
            <span class="mk-field__label">确认密码 <em class="mk-field__req">*</em></span>
            <input v-model="form.confirmPassword" type="password" class="mk-field__input" placeholder="再输入一次" />
            <span v-if="errors.confirmPassword" class="mk-field__err">{{ errors.confirmPassword }}</span>
          </label>
          <label class="mk-field">
            <span class="mk-field__label">角色 <em class="mk-field__req">*</em></span>
            <MkSelect
              v-model="form.admin"
              :options="ROLE_OPTIONS"
              aria-label="角色"
              block
            />
            <!-- 角色变更后果只在改动时出现：后端 admin 中间件每次查库，降级立即失去管理后台访问；
                 升级仍需走管理员登录换取 admin 会话。 -->
            <span v-if="user && form.admin !== user.admin" class="mk-field__hint">
              {{ form.admin ? '保存后需重新进行管理员登录。' : '保存后该账号会立即失去管理后台访问权限。' }}
            </span>
          </label>
          <!-- 登录锁定解除（2026-12-01）：连续输错触发 429 后，运营原先只能等窗口过期。 -->
          <div v-if="user" class="mk-field">
            <span class="mk-field__label">登录状态</span>
            <div class="ufd-lock">
              <span class="ufd-lock__state" :class="{ 'is-locked': lockBlocked }">{{ lockStatusText }}</span>
              <button
                v-if="!lockStatusLoading && !lockStatusError && lockBlocked"
                type="button"
                class="mk-btn"
                :disabled="unlocking"
                title="清除该账号的登录失败限流并写入审计标记"
                @click="unlockLogin"
              >
                {{ unlocking ? '解除中…' : '解除登录锁定' }}
              </button>
              <button
                v-else-if="lockStatusError"
                type="button"
                class="mk-btn"
                :disabled="lockStatusLoading"
                @click="fetchLockStatus"
              >重新查询</button>
            </div>
            <span v-if="lockStatus && !lockBlocked" class="mk-field__hint">当前没有生效的登录锁定，无需解除。</span>
            <span v-else-if="lockStatusError" class="mk-field__hint">暂时无法确认锁定状态；不会把未知当作未锁定。</span>
            <span v-else-if="lockStatus && lockStatus.nameIpLocked && !lockStatus.accountLocked" class="mk-field__hint">只影响曾连续失败的来源 IP，不代表整账号被锁；解除后可清掉这些桶。</span>
          </div>
        </div>
        <div class="mk-modal__foot">
          <button type="button" class="mk-btn" @click="close">取消</button>
          <button type="button" class="mk-btn mk-btn--primary" :disabled="saving" @click="save">
            {{ saving ? '保存中…' : user ? '保存修改' : '创建' }}
          </button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { isLive } from './store'
import { liveCreateUser, errMsg } from './live'
import { adminUsersApi } from '@/api/adminApi'
import { useOverlay, useMaskClose } from './useOverlay'
import { useEscape } from './useEscape'
import { askConfirm } from './useConfirm'
import { toast } from '@/utils/toast'
import MkSelect from '@/components/mk/MkSelect.vue'

/** 新建 / 编辑用户共用的表单弹窗：账号列表行内「编辑」与详情「账号与许可」卡头「编辑」打开同一份。 */
export interface EditableUser {
  id: string
  name: string
  email: string
  admin: boolean
}

interface LoginLockoutStatus {
  locked: boolean
  accountLocked: boolean
  nameIpLocked: boolean
  remainingSeconds: number
  scopes: string[]
  checkedAt?: string
}

const props = defineProps<{ open: boolean; user?: EditableUser | null }>()
const emit = defineEmits<{
  (e: 'update:open', value: boolean): void
  (e: 'saved', payload: { mode: 'create' } | { mode: 'edit'; id: string; name: string; email: string; admin: boolean }): void
}>()

const PASSWORD_RULE = /^(?=.*[A-Za-z])(?=.*\d).{8,}$/
const PASSWORD_RULE_MSG = '密码至少 8 位，且同时包含字母和数字'

/** 角色下拉：值为 boolean（与旧原生 select 的 :value 绑定一致） */
const ROLE_OPTIONS: Array<{ value: boolean; label: string }> = [
  { value: false, label: '用户' },
  { value: true, label: '管理员' }
]

const saving = ref(false)
const unlocking = ref(false)
/* 登录锁定状态：打开弹窗时读取，未锁时不再无条件摆一颗「解除登录锁定」。 */
const lockStatus = ref<LoginLockoutStatus | null>(null)
const lockStatusLoading = ref(false)
const lockStatusError = ref('')
let lockStatusSeq = 0
const form = ref({ name: '', email: '', password: '', confirmPassword: '', admin: false })
/** 打开时的表单快照：关闭前据此判断有没有未保存改动（2026-11-11 可用性） */
const initialForm = ref({ ...form.value })
/** 有未保存改动（密码只在填写后才算改动：编辑态空密码 = 不修改） */
const formDirty = computed(() => JSON.stringify(form.value) !== JSON.stringify(initialForm.value))
const errors = ref<{ name?: string; email?: string; password?: string; confirmPassword?: string }>({})
/** 提交失败（请求层）错误：区别于 errors（字段校验），直出后端 message，常驻弹窗内（P32） */
const submitError = ref('')

const panelRef = ref<HTMLElement | null>(null)
const maskRef = ref<HTMLElement | null>(null)
useOverlay(computed(() => props.open), panelRef)
useMaskClose(maskRef, close)
useEscape(() => props.open, close)

function close() {
  if (saving.value) return
  if (!formDirty.value) {
    emit('update:open', false)
    return
  }
  /* 有未保存改动：Esc / 遮罩 / 取消 / ✕ 走同一条确认（与公告、通知表单同判例）。
     保存成功后由 save() 直接关窗，不经过这里，所以不会在成功时反问。 */
  void (async () => {
    const ok = await askConfirm({
      title: '放弃未保存的用户修改',
      message: props.user
        ? `用户「${props.user.name}」的用户名 / 邮箱 / 角色 / 密码改动尚未保存。`
        : '新建用户的用户名 / 邮箱 / 密码尚未保存。',
      confirmText: '放弃修改',
      danger: true
    })
    if (ok) emit('update:open', false)
  })()
}

/** Enter 提交：输入框里回车即可保存；按钮 / 下拉 / 文本域保持原生行为 */
function onEnterSubmit(e: KeyboardEvent) {
  if (e.isComposing) return
  const el = e.target as HTMLElement | null
  if (!el || el.closest('button, textarea, select, [role="combobox"], [role="listbox"], .mk-select')) return
  if (saving.value) return
  e.preventDefault()
  void save()
}

function resetForm() {
  const u = props.user
  form.value = u
    ? { name: u.name, email: u.email, password: '', confirmPassword: '', admin: u.admin }
    : { name: '', email: '', password: '', confirmPassword: '', admin: false }
  initialForm.value = { ...form.value }
  errors.value = {}
  submitError.value = ''
}

const lockBlocked = computed(() => !!lockStatus.value && (lockStatus.value.accountLocked || lockStatus.value.nameIpLocked))
function remainingText(seconds: number): string {
  const s = Math.max(0, Math.ceil(Number(seconds) || 0))
  if (!s) return '即将解除'
  const m = Math.floor(s / 60)
  const r = s % 60
  return m ? (r ? `${m} 分 ${r} 秒` : `${m} 分钟`) : `${r} 秒`
}
const lockStatusText = computed(() => {
  if (lockStatusLoading.value) return '查询登录状态中…'
  if (lockStatusError.value) return '登录状态读取失败'
  const s = lockStatus.value
  if (!s) return '尚未查询'
  if (s.accountLocked) return `已锁定 · 约 ${remainingText(s.remainingSeconds)}后自动解除`
  if (s.nameIpLocked) return `未锁定整个账号 · 有来源 IP 被限流（约 ${remainingText(s.remainingSeconds)}后解除）`
  return '未锁定'
})

function resetLockStatus() {
  lockStatusSeq += 1
  lockStatus.value = null
  lockStatusError.value = ''
  lockStatusLoading.value = false
}

async function fetchLockStatus() {
  const u = props.user
  if (!u) return
  const seq = ++lockStatusSeq
  lockStatusLoading.value = true
  lockStatusError.value = ''
  lockStatus.value = null
  try {
    const res = await adminUsersApi.getLoginLockoutStatus(u.id)
    if (seq !== lockStatusSeq) return
    const body = (res?.data?.data ?? res?.data ?? null) as LoginLockoutStatus | null
    lockStatus.value = body && typeof body === 'object' ? body : null
  } catch (e) {
    if (seq !== lockStatusSeq) return
    lockStatusError.value = errMsg(e) || '请求失败'
  } finally {
    if (seq === lockStatusSeq) lockStatusLoading.value = false
  }
}

watch(() => [props.open, props.user?.id], () => {
  if (!props.open) return
  resetForm()
  if (props.user) void fetchLockStatus()
  else resetLockStatus()
}, { immediate: true })

/** 解除登录锁定（2026-12-01）：只清该账号的失败桶，不改密码/角色，不影响当前登录态。 */
async function unlockLogin() {
  if (!props.user || unlocking.value || !lockBlocked.value) return
  unlocking.value = true
  try {
    await adminUsersApi.unlockLogin(props.user.id)
    toast.success(`已解除「${props.user.name}」的登录锁定`)
    await fetchLockStatus()
  } catch (e) {
    toast.error(errMsg(e))
  } finally {
    unlocking.value = false
  }
}

async function save() {
  if (saving.value) return
  errors.value = {}
  submitError.value = ''
  if (!form.value.name.trim()) errors.value.name = '请输入用户名'
  if (!form.value.email.trim()) errors.value.email = '请输入邮箱'
  else if (!/^\S+@\S+\.\S+$/.test(form.value.email.trim())) errors.value.email = '邮箱格式不正确'
  const target = props.user
  if (isLive.value && (!target || form.value.password) && !PASSWORD_RULE.test(form.value.password)) {
    errors.value.password = PASSWORD_RULE_MSG
  }
  if (isLive.value && !target && form.value.confirmPassword !== form.value.password) {
    errors.value.confirmPassword = '两次输入的密码不一致'
  }
  if (Object.keys(errors.value).length) {
    // 错误定位（2026-11-11 表单审计）：校验失败不只标红字段，把焦点送到第一个错误处，
    // 长弹窗里不用自己找哪一项没填。
    void nextTick(() => {
      const el = panelRef.value?.querySelector<HTMLElement>('.mk-field--error input, .mk-field--error textarea')
      if (!el) return
      el.focus()
      try { el.scrollIntoView({ block: 'center' }) } catch { /* jsdom / 无滚动容器时忽略 */ }
    })
    return
  }

  saving.value = true
  try {
    if (target) {
      await adminUsersApi.updateUser(target.id, {
        name: form.value.name.trim(),
        email: form.value.email.trim(),
        isAdmin: form.value.admin,
        ...(form.value.password ? { password: form.value.password } : {})
      })
      toast.success(form.value.password ? '用户已更新，密码已重置，该用户所有设备已退出' : '用户已更新')
      emit('saved', {
        mode: 'edit',
        id: target.id,
        name: form.value.name.trim(),
        email: form.value.email.trim(),
        admin: form.value.admin
      })
    } else {
      await liveCreateUser({
        name: form.value.name.trim(),
        email: form.value.email.trim(),
        password: form.value.password,
        admin: form.value.admin
      })
      toast.success('用户已创建')
      emit('saved', { mode: 'create' })
    }
    emit('update:open', false)
  } catch (e) {
    // P32：不再只发 4s toast（实测取证时已消失＝静默失败）；错误条常驻弹窗内，弹窗保持打开
    submitError.value = errMsg(e)
  } finally {
    saving.value = false
  }
}
</script>

<style scoped>
.ufd-lock { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
.ufd-lock__state { color: var(--mk-muted); font-size: var(--mk-fs-body); }
.ufd-lock__state.is-locked { color: var(--mk-red); font-weight: 600; }
</style>
