<template>
  <CapabilityShell title="账户">
    <div class="profile-page">
      <div v-if="!profileLoading && profileLoadError" class="uc-card">
        <div class="uc-errorbar" role="alert">
          {{ profileLoadError }}
          <button type="button" class="uc-errorbar__retry" @click="loadUserProfile">重新加载</button>
        </div>
      </div>

      <div v-if="profileLoading" class="uc-loading">
        <span class="uc-spinner"></span>
        加载账户信息…
      </div>

      <template v-if="!profileLoading && !profileLoadError">
        <!-- 资料卡（原型 2026-09-30 wf-profile）：头像 + 名字 + 身份行，XP 收进身份行不再单独立卡 -->
        <article class="uc-card profile-hero">
          <div class="profile-identity">
            <span class="profile-avatar" aria-hidden="true">{{ user.name?.charAt(0) || '用' }}</span>
            <div class="profile-identity__main">
              <div class="profile-name-row">
                <template v-if="editingName">
                  <input
                    ref="nameInputEl"
                    v-model="nameDraft"
                    class="uc-field__input profile-name-input"
                    maxlength="64"
                    placeholder="输入新用户名"
                    aria-label="用户名"
                    @keyup.enter="handleSaveName"
                    @keyup.esc="cancelEditName"
                  />
                  <button type="button" class="uc-btn uc-btn--primary uc-btn--sm" :disabled="nameSubmitting" @click="handleSaveName">
                    {{ nameSubmitting ? '保存中…' : '保存' }}
                  </button>
                  <button type="button" class="uc-btn uc-btn--sm" :disabled="nameSubmitting" @click="cancelEditName">取消</button>
                </template>
                <template v-else>
                  <h2>{{ user.name || '未命名用户' }}</h2>
                  <button
                    type="button"
                    class="uc-btn uc-btn--link"
                    aria-label="编辑用户名"
                    title="修改显示名称"
                    @click="startEditName"
                  >编辑</button>
                </template>
              </div>
              <span class="profile-identity__role">学习者 · Lv.{{ user.level || 1 }} · {{ user.xp || 0 }} XP</span>
              <!-- 2026-11-24 走查：邮箱 / 注册 / 最近登录三段各占一行——原来用「·」连成一句，
                   窄屏会在日期中间断行，读起来像一句话被切碎。 -->
              <p class="profile-meta">
                <span class="profile-meta__line">{{ user.email || '未绑定邮箱' }}</span>
                <span class="profile-meta__line">注册于 <span class="profile-meta__date">{{ formatDateShort(user.createdAt) }}</span></span>
                <span class="profile-meta__line">最近登录 <span class="profile-meta__date">{{ formatLastLogin(user.lastLoginAt) }}</span></span>
              </p>
            </div>
          </div>
        </article>

        <!-- 学习概览 KPI（原型 wf-kpis）：连续天数（会话推算，与学习状态页同口径）+ 成就解锁（轻请求）+ 已掌握概念（图谱 stability） -->
        <div class="profile-kpis" role="list" aria-label="学习概览">
          <!-- 弱网骨架（EG25）：三个来源各自异步、失败仍落「—」，出数前给骨架，
               避免「—」停在屏上被读成「无数据」（与学习状态页骨架口径一致） -->
          <template v-if="kpiLoading">
            <div v-for="i in 3" :key="i" class="profile-kpi profile-kpi--loading" role="listitem">
              <SkeletonLoader variant="lines" :count="2" />
            </div>
          </template>
          <template v-else>
            <div class="profile-kpi" role="listitem">
              <strong>{{ kpi.streak ?? '—' }}</strong>
              <span>连续天数</span>
            </div>
            <div class="profile-kpi" role="listitem">
              <strong>{{ kpi.achievements ?? '—' }}</strong>
              <span>已解锁成就</span>
            </div>
            <div class="profile-kpi" role="listitem">
              <strong>{{ kpi.mastery ?? '—' }}</strong>
              <span>已掌握知识点</span>
            </div>
          </template>
        </div>
        <!-- 口径说明：连续天数为 0 时，今天新开始、尚未产生学习时长的任务会让用户误读成
             「今天白学了」（2026-10-15 走查 #42）。给 0 值补一行可见口径，不用悬停提示。 -->
        <p v-if="!kpiLoading && kpi.streak === 0" class="profile-kpis__note">
          产生有效学习时长后计入连续天数。
        </p>
        <!-- 「—」不能既表示 0 又表示没加载出来：失败时给明确说明与重试入口 -->
        <p v-if="!kpiLoading && kpiFailed" class="profile-kpis__note profile-kpis__note--warn" role="status">
          部分统计暂时不可用。
          <button type="button" class="profile-kpis__retry" :disabled="kpiLoading" @click="loadKpis">重试</button>
        </p>

        <!-- 快捷入口列表卡（原型 wf-list 同构） -->
        <section class="uc-card">
          <ul class="profile-menu">
            <li>
              <router-link to="/library" class="profile-menu__item">
                <BookOpen :size="18" :stroke-width="1.75" aria-hidden="true" />
                <span>资料库</span>
                <span class="profile-menu__chev" aria-hidden="true">›</span>
              </router-link>
            </li>
            <li v-if="SHOW_USER_AGENT_LOGS">
              <router-link to="/user/agent-logs" class="profile-menu__item">
                <ScrollText :size="18" :stroke-width="1.75" aria-hidden="true" />
                <span>调用日志</span>
                <span class="profile-menu__chev" aria-hidden="true">›</span>
              </router-link>
            </li>
          </ul>
        </section>

        <!-- 「修改密码」「注销账号」两张卡已整体迁到 views/user/Settings.vue（设置页的
             「账号安全」分区）：原型账户段只有 资料卡 + 3 KPI + 快捷入口三块（2038-2069）。 -->
        </template>
    </div>
  </CapabilityShell>
</template>

<script setup lang="ts">
import { nextTick, onMounted, ref } from 'vue'
import { BookOpen, ScrollText } from 'lucide-vue-next'
import CapabilityShell from '@/components/user/CapabilityShell.vue'
import SkeletonLoader from '@/components/ui/SkeletonLoader.vue'
import { toast } from '@/utils/toast'
import request from '@/utils/api'
import { learningAPI } from '@/api/learning'
import { unwrapArray } from '@/views/learner/unwrap'
import { conceptBandOf } from '@/utils/graphSemantics'
import { computeStreakDays } from '@/views/learner/streak'
import { calendarSessionParams } from '@/views/learner/sessionWindow'
import { localDateKeyFromIso } from '@/utils/date'
import { useUserStore } from '../stores/user'
import { SHOW_USER_AGENT_LOGS } from './user/settings-features'
import '@/components/user/uc.css'

const userStore = useUserStore()

/* ---------- 学习概览 KPI（原型 wf-kpis 三卡） ----------
   连续天数走全站唯一口径 computeStreakDays（views/learner/streak.ts，P1-1 2026-10-04）：
   原先直读 users.streakDays 库字段快照（无实时刷新机制），与学习状态页的实时推算
   跨页打架（同账号同天 1 vs 0），现拉会话按同一算法推算；成就与概念掌握各发一个
   轻请求，失败静默显示「—」，不阻塞资料卡渲染。 */
const kpi = ref<{ streak?: number; achievements?: number; mastery?: number }>({})
/** 三源全部 settle 前显示骨架（失败也算 settle，仍落「—」） */
const kpiLoading = ref(true)
/** 任一统计源失败：给「暂时不可用 + 重试」，避免「—」被读成 0 */
const kpiFailed = ref(false)

async function loadKpis() {
  kpiLoading.value = true
  kpiFailed.value = false
  try {
    const [sessionsRes, achievementsRes, graphRes] = await Promise.allSettled([
      request.get('/users/me/sessions', { params: calendarSessionParams() }),
      request.get('/achievements/all'),
      learningAPI.getConceptGraph(),
    ])

    if (sessionsRes.status === 'fulfilled') {
      const list = unwrapArray<{ startTime?: string; durationMinutes?: number }>(sessionsRes.value)
      const minutesByDate = new Map<string, number>()
      for (const s of list) {
        const key = localDateKeyFromIso(typeof s.startTime === 'string' ? s.startTime : null)
        if (!key) continue
        minutesByDate.set(key, (minutesByDate.get(key) ?? 0) + (typeof s.durationMinutes === 'number' ? s.durationMinutes : 0))
      }
      kpi.value.streak = computeStreakDays(minutesByDate)
    } else {
      kpiFailed.value = true
    }

    if (achievementsRes.status === 'fulfilled') {
      const items = unwrapArray<{ unlocked?: boolean }>(achievementsRes.value)
      kpi.value.achievements = items.filter((a) => a.unlocked).length
    } else {
      kpiFailed.value = true
    }

    if (graphRes.status === 'fulfilled') {
      const graph = graphRes.value as {
        nodes?: Array<{ stability?: string | null; masteryScore?: number | null; extractionCount?: number }>
      } | null
      const nodes = Array.isArray(graph?.nodes) ? graph!.nodes! : []
      /* 与学习状态页/知识图谱同一判据（conceptBandOf）：只认 stability 会让
         「developing + 0.9」这类概念在这里不计数、在图谱里算已掌握 */
      kpi.value.mastery = nodes.filter((n) => conceptBandOf(n) === 'stable').length
    } else {
      kpiFailed.value = true
    }
  } finally {
    kpiLoading.value = false
  }
}

/* ---------- 修改密码 / 注销账号 ----------
   两张卡（含本文件原「账号安全双栏」布局）已整体迁到 views/user/Settings.vue：
   原型账户段（index.html 2038-2069）只保留资料卡 + 3 KPI + 快捷入口。 */

const user = ref({
  name: '',
  email: '',
  xp: 0,
  level: 1,
  role: 'user',
  createdAt: '',
  lastLoginAt: null as string | null
})
const profileLoading = ref(true)
const profileLoadError = ref('')
// 用户名编辑
const editingName = ref(false)
const nameDraft = ref('')
const nameSubmitting = ref(false)
onMounted(async () => {
  await loadUserProfile()
  void loadKpis()
})

function formatDateShort(value?: string | null) {
  if (!value) return '-'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '-'
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

/** 最近登录的空值不是「0」也不是「未知」：没有记录时直接说明，别把 — 留在句尾当标点 */
function formatLastLogin(value?: string | null) {
  const formatted = formatDateShort(value)
  return formatted === '-' ? '暂无记录' : formatted
}

function getErrorMessage(error: any, fallback: string) {
  return error?.response?.data?.error?.message || error?.response?.data?.error || error?.message || fallback
}

async function loadUserProfile() {
  profileLoading.value = true
  profileLoadError.value = ''
  try {
    await userStore.fetchProfile()
    if (!userStore.user) throw new Error('未返回账户信息')
    user.value = {
      name: userStore.user.name,
      email: userStore.user.email,
      xp: userStore.user.xp,
      level: userStore.user.level,
      role: (userStore.user as any).role || 'user',
      createdAt: (userStore.user as any).createdAt || '',
      lastLoginAt: (userStore.user as any).lastLoginAt || null
    }
  } catch (error: any) {
    profileLoadError.value = getErrorMessage(error, '无法读取账户信息，请稍后重试。')
  } finally {
    profileLoading.value = false
  }
}

// ---- 用户名编辑 ----
const nameInputEl = ref<HTMLInputElement | null>(null)
function startEditName() {
  nameDraft.value = user.value.name || ''
  editingName.value = true
  void nextTick(() => {
    nameInputEl.value?.focus()
    nameInputEl.value?.select()
  })
}

function cancelEditName() {
  editingName.value = false
  nameDraft.value = ''
}

async function handleSaveName() {
  const trimmed = nameDraft.value.trim()
  if (!trimmed) {
    toast.error('用户名不能为空')
    return
  }
  if (!/^[\p{L}\p{N}_-]+$/u.test(trimmed)) {
    toast.error('用户名仅支持字母、数字、下划线和连字符')
    return
  }
  nameSubmitting.value = true
  try {
    const updated = await userStore.updateProfile({ name: trimmed })
    user.value.name = updated.name || trimmed
    editingName.value = false
    toast.success('用户名已更新')
  } catch (error: any) {
    toast.error(getErrorMessage(error, '更新用户名失败'))
  } finally {
    nameSubmitting.value = false
  }
}
</script>

<style scoped>
.profile-page {
  display: grid;
  gap: var(--wf-space-4);
  min-width: 0;
  /* 2026-12-05 走查：个人信息卡横跨 1000px+，内容全挤在左侧不到 1/5，右边一整条空带。
     账户页是「读自己资料」的窄内容页，收到 820px 后头卡、KPI、菜单三块自然同宽对齐。 */
  max-width: 820px;
}

.profile-hero {
  padding: 20px 24px;
}

.profile-identity {
  display: flex;
  align-items: center;
  gap: 14px;
}

.profile-avatar {
  /* 原型 wf-profile__av：54px 圆 + blue 12% 底 + blue-deep 字（去旧 96px 大头像盘） */
  width: 54px;
  height: 54px;
  border-radius: 50%;
  background: color-mix(in srgb, var(--blue) 12%, transparent);
  color: var(--blue-deep);
  font-size: calc(21px * var(--mk-fs-scale));
  font-weight: 800;
  /* 2026-12-05 走查：顶栏头像走 uppercase（小写 c 夹在中文界面里读作排版错误），
     账户页头卡没跟上，同一个名字一处大写一处小写。 */
  text-transform: uppercase;
  display: flex;
  align-items: center;
  justify-content: center;
  flex: none;
}

.profile-identity__main {
  min-width: 0;
  flex: 1;
  display: grid;
  gap: 3px;
}

.profile-name-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.profile-name-row h2 {
  margin: 0;
  /* 原型 17px：名字是资料卡身份行，不是页面级展示字 */
  font-size: calc(17px * var(--mk-fs-scale));
  font-weight: 800;
  letter-spacing: -0.01em;
}

.profile-name-input {
  width: 220px;
  max-width: 100%;
}

/* 身份行（原型：学习者 · Lv.4 · 240 XP） */
.profile-identity__role {
  font-size: calc(12.5px * var(--mk-fs-scale));
  color: var(--faint);
}

/* 邮箱/注册时间/最近登录：原型账户段没有这一行（2044 只有身份行），
   属本仓多出的信息——降级为 12px faint 弱化小字，压在身份行下方不抢层级。
   2026-11-24：三段各占一行（原来用「·」串成一句，窄屏会在日期中间折断）。 */
.profile-meta {
  margin: 0;
  display: grid;
  gap: 1px;
  color: var(--faint);
  font-size: calc(12px * var(--mk-fs-scale));
  line-height: 1.55;
}
.profile-meta__line { min-width: 0; overflow-wrap: anywhere; }

/* 日期片段（2026-10-08）整体不可断：窄屏 .profile-meta 放成 normal 后，浏览器会在
   连字符处把日期切成「2026-10-」/「08」两截（2026-10-08 走查 #50）。只锁日期片段，
   行整体仍可正常换行，不会退回省略号截断。 */
.profile-meta__date {
  white-space: nowrap;
}

/* 学习概览 KPI（原型 wf-kpis/wf-kpi 三卡）：
   gap 12 → 9 对齐原型 .wf-kpis 的 gap（原型 748 行） */
.profile-kpis {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 9px;
}

.profile-kpi {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--mk-radius-modal, 16px);
  padding: 13px 8px;
  display: grid;
  justify-items: center;
  gap: 2px;
  text-align: center;
}

.profile-kpi strong {
  font-size: calc(22px * var(--mk-fs-scale));
  font-weight: 800;
  letter-spacing: -0.02em;
  font-variant-numeric: tabular-nums;
  color: var(--ink);
}

.profile-kpi span {
  /* 原型为 11px，本仓门禁下限 12px（--mk-fs-micro 档即 12px 起） */
  font-size: calc(12px * var(--mk-fs-scale));
  color: var(--faint);
}

.profile-kpis__note {
  margin: 8px 2px 0;
  font-size: calc(12px * var(--mk-fs-scale));
  line-height: 1.6;
  color: var(--faint);
}
.profile-kpis__note--warn { color: var(--amber-ink, var(--ink)); }
.profile-kpis__retry {
  display: inline-flex;
  align-items: center;
  min-height: 36px;
  margin-left: 4px;
  padding: 0 6px;
  border: 0;
  border-radius: var(--mk-radius-sm);
  background: none;
  color: var(--blue-deep);
  font: inherit;
  text-decoration: underline;
  cursor: pointer;
  transition: color var(--mk-dur-fast) var(--mk-ease-out), transform var(--mk-dur-fast) var(--mk-ease-out);
}
.profile-kpis__retry:hover:not(:disabled) { color: var(--blue); }
.profile-kpis__retry:active:not(:disabled) { transform: scale(0.98); }
.profile-kpis__retry:disabled { opacity: 0.55; cursor: default; }
.profile-kpis__retry:focus-visible { outline: 2px solid var(--blue); outline-offset: 2px; }

/* 骨架态：保高与出数态一致（避免出数时卡片跳动），骨架撑满卡宽 */
.profile-kpi--loading {
  min-height: 68px;
  align-content: center;
}
.profile-kpi--loading :deep(.skeleton-loader) { width: 100%; }

/* 快捷入口列表（原型 wf-list：行 52px + 行顶分割线 + 尾部 chevron） */
.profile-menu {
  list-style: none;
  margin: 0;
  padding: 4px 18px;
}

.profile-menu__item {
  display: flex;
  align-items: center;
  gap: 11px;
  min-height: 52px;
  padding: 4px 2px;
  border-top: 1px solid var(--line);
  border-radius: var(--mk-radius-md);
  font-size: calc(14px * var(--mk-fs-scale));
  font-weight: 600;
  color: var(--ink);
  text-decoration: none;
  transition: color 0.14s ease, background-color 0.14s ease;
}

.profile-menu li:first-child .profile-menu__item {
  border-top: 0;
}

.profile-menu__item svg {
  color: var(--muted);
  flex: none;
}

.profile-menu__item:hover {
  color: var(--blue-deep);
  background: color-mix(in srgb, var(--blue) 6%, transparent);
}

.profile-menu__item:hover svg,
.profile-menu__item:hover .profile-menu__chev {
  color: var(--blue-deep);
}

@media (prefers-reduced-motion: no-preference) {
  .profile-menu__item:hover .profile-menu__chev {
    transform: translateX(2px);
  }
}

.profile-menu__chev {
  margin-left: auto;
  font-size: calc(18px * var(--mk-fs-scale));
  color: var(--faint);
  transition: color 0.14s ease, transform 0.14s ease;
}

@media (max-width: 1100px) {
  .profile-identity {
    flex-direction: column;
    align-items: flex-start;
  }

  .profile-kpis {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}
</style>

<style scoped>
/* 移动端重新排版（用户："个人中心也是很大，要针对移动端重新设计大小"）。
   390 下资料卡 354px：资料卡改回横向（头像 48 + 姓名行），KPI 三卡保持一行紧凑。
   放文件末尾：基础规则在前面的块里，同权重下后出现者胜。 */
@media (max-width: 1100px) {
  .profile-hero {
    padding: 14px;
  }

  .profile-identity {
    flex-direction: row;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--wf-space-3);
  }

  /* 头像 56 → 48：56px 在 390 下比昵称行还高一头，hero 卡的主要开销 */
  .profile-avatar {
    width: 48px;
    height: 48px;
    font-size: calc(20px * var(--mk-fs-scale));
  }

  .profile-name-row {
    gap: 6px;
  }

  /* 昵称 17 → 16：页标题 h1 已收到 18，昵称再同档分不出主次 */
  .profile-name-row h2 {
    font-size: calc(16px * var(--mk-fs-scale));
  }

  /* 2026-11-24：三段已各占一行，窄屏不再需要改 white-space；行内自然折行。 */
  .profile-meta {
    line-height: 1.6;
  }

  .profile-kpis {
    gap: var(--wf-space-2);
  }

  .profile-kpi {
    padding: 10px 6px;
  }

  .profile-kpi strong {
    font-size: calc(17px * var(--mk-fs-scale));
  }

  /* 资料卡再收一档（2026-09-24 反馈「个人中心五个选项里的内容都偏大」）：
     390 下 hero 卡主要开销是内边距与数字。横向跟 .uc-card 的 14px 对齐
     （2026-09-26 对齐走查）：原来是 12px，同页堆叠时内容左缘比下面几张卡左 2px，
     一列卡看着就是「没对齐」。 */
  .profile-hero { padding: 12px 14px; }
  .profile-kpi { padding: 8px 6px; }
  .profile-kpi strong { font-size: calc(16px * var(--mk-fs-scale)); }
}
</style>
