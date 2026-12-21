<template>
  <div class="profile-name-editor uc-field" :class="{ 'uc-field--error': !!nameError }">
    <div class="profile-name-editor__row">
      <input
        ref="nameInputEl"
        v-model="nameDraft"
        class="uc-field__input profile-name-input"
        placeholder="输入新用户名"
        aria-label="用户名"
        autocomplete="nickname"
        :aria-invalid="!!nameError"
        :aria-describedby="nameError ? 'profile-name-error' : 'profile-name-hint'"
        @input="onNameInput"
        @blur="onNameBlur"
        @keydown.enter="onNameEnter"
        @keyup.enter="onNameEnter"
        @keydown.esc="cancelEdit"
        @keyup.esc="cancelEdit"
      />
      <button type="button" class="uc-btn uc-btn--primary uc-btn--sm" :disabled="!canSaveName" @click="handleSaveName">
        {{ nameSubmitting ? '保存中…' : '保存' }}
      </button>
      <button type="button" class="uc-btn uc-btn--sm" :disabled="nameSubmitting" @click="cancelEdit">取消</button>
    </div>
    <span v-if="nameError" id="profile-name-error" class="uc-field__error profile-name-error" role="alert">{{ nameError }}</span>
    <span v-else id="profile-name-hint" class="uc-field__hint profile-name-hint">2–64 个字符，支持中英文、数字、下划线和连字符</span>
  </div>
</template>

<script setup lang="ts">
/* 账户页行内改用户名：实时/失焦/提交校验 + 内联错误（role=alert，aria-invalid/describedby）+ 保存门禁。
 * 与后端 services/users/username-policy.ts、注册契约 auth.schema.js 同规则：
 * trim 后 2–64 位、仅 Unicode 字母/数字/下划线/连字符。个人资料更新此前只查非空/字符集，
 * 会放行单字符 a；且无内联错误、保存按钮不看校验/脏值——这里把规则前移到输入框旁。 */
import { computed, nextTick, onMounted, ref } from 'vue'
import { toast } from '@/utils/toast'
import { useUserStore } from '../../stores/user'
import '@/components/user/uc.css'

const props = defineProps<{ name: string }>()
const emit = defineEmits<{ saved: [name: string]; cancel: [] }>()
const userStore = useUserStore()

const USERNAME_MIN_LENGTH = 2
const USERNAME_MAX_LENGTH = 64
const USERNAME_PATTERN = /^[\p{L}\p{N}_-]+$/u
function validateUsername(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return '用户名不能为空'
  if (trimmed.length < USERNAME_MIN_LENGTH) return '用户名至少 2 位'
  if (trimmed.length > USERNAME_MAX_LENGTH) return '用户名最长 64 位'
  if (!USERNAME_PATTERN.test(trimmed)) return '用户名仅支持字母、数字、下划线和连字符'
  return ''
}

const nameInputEl = ref<HTMLInputElement | null>(null)
const nameDraft = ref(props.name || '')
const nameSubmitting = ref(false)
const nameTouched = ref(false)
const nameServerError = ref('')
const nameValidationError = computed(() => validateUsername(nameDraft.value))
const normalizedNameDraft = computed(() => nameDraft.value.trim())
/** 未变更也算无效提交：避免把 trim 后相同的名字当成一次「更新」（保存禁用）。 */
const nameDirty = computed(() => normalizedNameDraft.value !== (props.name || ''))
const nameError = computed(() => (nameTouched.value ? nameValidationError.value : '') || nameServerError.value)
const canSaveName = computed(() => !nameSubmitting.value && !nameValidationError.value && nameDirty.value)

onMounted(() => {
  nameInputEl.value?.focus()
  nameInputEl.value?.select()
})

type ApiErrorShape = { response?: { data?: { error?: string | { message?: string } } }; message?: string }
function getErrorMessage(error: unknown, fallback: string): string {
  const e = (error ?? {}) as ApiErrorShape
  const apiError = e.response?.data?.error
  if (typeof apiError === 'string' && apiError) return apiError
  if (apiError && typeof apiError === 'object' && apiError.message) return apiError.message
  return e.message || fallback
}

function cancelEdit() {
  emit('cancel')
}

// 实时：输入即重算（错误一旦出现就随输入更新/消失）；失焦：确保未输入过也校验一次。
function onNameInput() {
  nameTouched.value = true
  nameServerError.value = ''
}
function onNameBlur() {
  nameTouched.value = true
}
function onNameEnter(event: KeyboardEvent) {
  // 中文输入法确认候选词的那次 Enter 不算提交
  if (event.isComposing || event.keyCode === 229) return
  void handleSaveName()
}

async function handleSaveName() {
  if (nameSubmitting.value) return
  nameTouched.value = true
  nameServerError.value = ''
  if (nameValidationError.value) {
    // Enter/提交时仍按同一校验拦下：把焦点送回输入框，错误由 aria-describedby 关联
    await nextTick()
    nameInputEl.value?.focus()
    return
  }
  if (!nameDirty.value) return
  const trimmed = normalizedNameDraft.value
  nameSubmitting.value = true
  try {
    const updated = await userStore.updateProfile({ name: trimmed })
    emit('saved', updated.name || trimmed)
    toast.success('用户名已更新')
  } catch (error) {
    // 服务端拒绝也落在输入框旁（不只是 toast），并保持可重试
    nameServerError.value = getErrorMessage(error, '更新用户名失败')
    await nextTick()
    nameInputEl.value?.focus()
  } finally {
    nameSubmitting.value = false
  }
}
</script>

<style scoped>
.profile-name-editor {
  flex: 1;
  min-width: 0;
}

.profile-name-editor__row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.profile-name-input {
  width: 220px;
  max-width: 100%;
}

.profile-name-hint,
.profile-name-error {
  display: block;
  line-height: 1.45;
}
</style>
