/**
 * 从 frontend/src/views/admin/VirtualProfile.vue 拆出（2026-12-14 结构拆分）。
 * 职责边界：「编辑画像」弹窗的单实例表单状态——回填、名称校验、保存并回刷详情。
 * 弹窗的 DOM/遮罩/Esc/焦点管理随弹窗子组件一起迁出，这里只留数据与动作。
 */
import { ref, watch, type Ref } from 'vue'
import { subPage } from '@/views/admin/store'
import { errMsg } from '@/views/admin/live'
import { adminVirtualLearnersApi } from '@/api/adminApi'
import { toast } from '@/utils/toast'
import type { Detail, ProfileEditForm } from '@/views/admin/virtual-profile/types'

export interface UseVirtualProfilePersonaDeps {
  liveDetail: Ref<Detail | null>
  loadDetail: (id?: string, quiet?: boolean) => Promise<void>
}

export function useVirtualProfilePersona(deps: UseVirtualProfilePersonaDeps) {
  const { liveDetail, loadDetail } = deps

  const editOpen = ref(false)
  const editForm = ref<ProfileEditForm>({ name: '', goal: '', level: 'beginner', notes: '' })
  const editErrors = ref<{ name?: string }>({})
  const saving = ref(false)

  /* 编辑画像 */
  function openEdit() {
    if (!liveDetail.value) return
    editForm.value = {
      name: liveDetail.value.name,
      goal: liveDetail.value.goal,
      level: liveDetail.value.level,
      notes: liveDetail.value.notes || liveDetail.value.story
    }
    editErrors.value = {}
    editOpen.value = true
  }

  async function saveProfile() {
    const id = subPage.value?.id
    if (!id || saving.value) return
    editErrors.value = {}
    if (!editForm.value.name.trim()) {
      editErrors.value.name = '请填写画像名称'
      return
    }
    saving.value = true
    try {
      await adminVirtualLearnersApi.updateVirtualLearner(id, {
        name: editForm.value.name.trim(),
        learningGoal: editForm.value.goal.trim(),
        knowledgeLevel: editForm.value.level,
        notes: editForm.value.notes.trim()
      })
      await loadDetail(id, true)
      editOpen.value = false
      toast.success('画像已保存')
    } catch (e) {
      toast.error(`保存失败：${errMsg(e)}`)
    } finally {
      saving.value = false
    }
  }
  watch(editOpen, (v) => v && openEdit())

  return {
    editOpen,
    editForm,
    editErrors,
    saving,
    openEdit,
    saveProfile
  }
}
