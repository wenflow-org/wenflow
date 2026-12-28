<template>
  <section class="mk-card">
    <div class="mk-card__head">
      <h3 class="mk-card__title">课堂回合</h3>
    </div>

    <div v-if="!hasSession" class="cp-cardbody">
      <MkSkeleton variant="rows" :count="4" :h="12" :radius="4" />
    </div>

    <div v-else-if="rows.length" class="mk-table-scroll">
      <table class="mk-table cp-turns">
        <thead>
          <tr>
            <th scope="col" class="cp-turns__num">#</th>
            <th scope="col">类型</th>
            <th scope="col" class="cp-turns__wrap">内容</th>
            <th v-if="hasTime" scope="col">时间</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(row, i) in rows" :key="row.key">
            <td class="mono cp-turns__num">{{ i + 1 }}</td>
            <td><span class="mk-badge" :class="row.tone">{{ row.type }}</span></td>
            <td class="cp-turns__wrap">{{ row.content }}</td>
            <td v-if="hasTime" class="mono cp-turns__time">{{ row.time }}</td>
          </tr>
        </tbody>
      </table>
    </div>
    <p v-else class="cp-none cp-turns-empty">本节课堂暂无已记录的对话回合。</p>
  </section>
</template>

<script setup lang="ts">
import MkSkeleton from '@/components/mk/MkSkeleton.vue'

interface TurnRow {
  key: string
  tone: string
  type: string
  content: string
  time?: string
}

defineProps<{
  hasSession: boolean
  rows: TurnRow[]
  hasTime: boolean
}>()
</script>
