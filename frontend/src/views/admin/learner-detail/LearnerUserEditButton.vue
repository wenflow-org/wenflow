<template>
  <button
    v-if="userId"
    type="button"
    class="mk-btn lue-btn"
    title="编辑该用户的用户名 / 邮箱 / 角色，或重置密码、解除登录锁定"
    @click="open = true"
  >编辑用户</button>
  <UserFormDialog
    v-if="userId"
    v-model:open="open"
    :user="editable"
    @saved="onSaved"
  />
</template>

<script setup lang="ts">
/**
 * 用户详情页头的「编辑用户」入口（SYS-03，2027-01-01）。
 * 详情页原先只能回列表行内编辑；这里复用账号列表同一份 UserFormDialog，保存后
 * 刷新账号 / 学习者列表并通知父级重载详情，避免昵称、邮箱、角色停在旧值。
 */
import { computed, ref } from 'vue'
import UserFormDialog, { type EditableUser } from '../UserFormDialog.vue'
import { refreshLiveLearners, refreshLiveUsers } from '../live'

const props = defineProps<{
  userId: string
  name: string
  email: string
  admin: boolean
}>()

const emit = defineEmits<{
  (e: 'saved', payload: { mode: 'create' } | { mode: 'edit'; id: string; name: string; email: string; admin: boolean }): void
}>()

const open = ref(false)
const editable = computed<EditableUser>(() => ({
  id: props.userId,
  name: props.name,
  email: props.email,
  admin: props.admin,
}))

async function onSaved(payload: { mode: 'create' } | { mode: 'edit'; id: string; name: string; email: string; admin: boolean }): Promise<void> {
  // 详情页头账户事实读 liveUsers / liveLearners（角色、邮箱、姓名都来自这两份列表）：
  // 保存后先刷新列表，再让父级 soft 重载详情，否则改完仍显示旧姓名 / 旧角色。
  await Promise.allSettled([refreshLiveUsers(), refreshLiveLearners()])
  emit('saved', payload)
}
</script>

<style scoped>
.lue-btn { flex: none; }
</style>
