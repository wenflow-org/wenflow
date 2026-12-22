<script setup lang="ts">
import { appTimeZoneNote } from './appClock'

/** 列表卡头可见的时区口径标注（与 SessionSecurity 的 .ss-tz-note 同文案）。 */
const note = appTimeZoneNote()
</script>

<template>
  <span class="mk-card__meta an-tz-note" :title="note">{{ note }}</span>
</template>
