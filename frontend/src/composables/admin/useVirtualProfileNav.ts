/**
 * 从 frontend/src/views/admin/VirtualProfile.vue 拆出（2026-12-14 结构拆分）。
 * 职责边界：本页的跨页入口与「冒充该虚拟人」的投影 token 本地生命周期——
 * - 来源卡 / 真实学习者详情 / 账号级记忆与复习 / 故事 → 真实教学对象（投影深链）；
 * - 投影 token 的到期记账与 60s 轮询清理（签发处只透传到期时刻，簿记集中在这里一处）。
 * 路由与 from 契约（面包屑回跳）与拆分前逐字一致。
 */
import { onBeforeUnmount, onMounted, ref, type ComputedRef } from 'vue'
import { openSubPage, subPage } from '@/views/admin/store'
import { errMsg } from '@/views/admin/live'
import { adminVirtualLearnersApi } from '@/api/adminApi'
import { clearProjectionToken, setProjectionToken } from '@/utils/projection'
import { localStorageSafe } from '@/utils/storage'
import { toast } from '@/utils/toast'
import {
  PROJECTION_TOKEN_EXPIRES_KEY,
  PROJECTION_TOKEN_TTL_MS
} from '@/views/admin/virtual-profile/constants'
import type { Detail } from '@/views/admin/virtual-profile/types'

export interface UseVirtualProfileNavDeps {
  d: ComputedRef<Detail | undefined>
}

export function useVirtualProfileNav(deps: UseVirtualProfileNavDeps) {
  const { d } = deps

  /* ===== 投影 token（冒充该虚拟人）的本地生命周期 =====
     为什么：跨页深链（故事 → 真实教学对象）会签发投影 token，与管理员自身凭据同存 localStorage，
     后端 TTL 30m。此前无过期簿记——token 到期后仍躺在存储里并被请求头注入，
     表现为管理员前台会话被反复踢下线（静默 401）。本页复刻 UserDetail.vue 的
     「本地过期记账 + 60s 轮询清理」：签发处只透传到期时刻，簿记与清理集中在这里一处。 */
  /** 当前本地投影 token 的过期时刻（ms）；null = 本地无有效记录 */
  const projectionTokenExpiresAt = ref<number | null>(null)

  /** 投影 token 签发成功回调：落过期时刻（先有 token 后有期限，避免孤儿 token） */
  function recordProjectionTokenExpiry(payload: { token: string; expiresAt: number }) {
    // 服务端给不出可信日期时，按后端 30min TTL 兜底记账（宁可早清也不留无法清理的孤儿 token）
    const exp = Number(payload?.expiresAt)
    const at = Number.isFinite(exp) && exp > 0 ? exp : Date.now() + PROJECTION_TOKEN_TTL_MS
    localStorageSafe.setItem(PROJECTION_TOKEN_EXPIRES_KEY, String(at))
    projectionTokenExpiresAt.value = at
  }

  /** 过期即清两个键：不清理的话，过期 token 会一直躺在同源存储里继续冒充凭据 */
  function purgeExpiredProjectionToken() {
    let exp = projectionTokenExpiresAt.value
    if (exp == null) {
      // ref 为空时以 localStorage 为准（覆盖其他页签/上次会话留下的残留）
      const raw = Number(localStorageSafe.getItem(PROJECTION_TOKEN_EXPIRES_KEY))
      if (!Number.isFinite(raw) || raw <= 0) return
      exp = raw
      projectionTokenExpiresAt.value = raw
    }
    if (Date.now() < exp) return
    clearProjectionToken() // token + context（utils 已封装）
    localStorageSafe.removeItem(PROJECTION_TOKEN_EXPIRES_KEY)
    projectionTokenExpiresAt.value = null
  }

  /** 挂载即清一次 + 每 60s 轮询：其他页签的残留也要在回到本页时被清掉 */
  let projectionExpiryTimer: ReturnType<typeof setInterval> | null = null
  onMounted(() => {
    purgeExpiredProjectionToken()
    projectionExpiryTimer = setInterval(purgeExpiredProjectionToken, 60_000)
  })
  onBeforeUnmount(() => {
    if (projectionExpiryTimer) clearInterval(projectionExpiryTimer)
  })

  /** 从故事跳到真实教学对象（#73）：projection 深链由后端逐故事产出。
      目标是用户侧路由（/goal-conversation、/learning-path、/learn），需要以该虚拟学习者身份
      浏览——先签发投影 token 再新开标签页，否则用户侧守卫会把管理员挡回登录页。 */
  const projectionOpening = ref(false)
  async function openProjection(url?: string | null) {
    const id = subPage.value?.id
    if (!id || !url || projectionOpening.value) return
    /* 先同步占位开窗，再取 token（2026-10-24 用户「对应的功能无法运行」）：
       window.open 放在 await 之后会丢掉用户手势，被浏览器当弹窗拦截——点了菜单没反应。
       空白窗先给占位文案，签发成功后再导航；失败时关掉，不留白页。 */
    const win = window.open('', '_blank')
    if (!win) {
      toast.error('浏览器拦截了新标签页，请允许本站打开新窗口后重试')
      return
    }
    try {
      win.opener = null
      win.document.title = '正在打开真实前台…'
      win.document.body.textContent = '正在验证访问凭据…'
    } catch {
      /* 新窗口同源，理论上可写；个别浏览器限制时不影响后续导航 */
    }
    projectionOpening.value = true
    try {
      const res = await adminVirtualLearnersApi.createProjectionToken(id, { scope: 'dashboard' })
      const body = res.data?.data ?? res.data ?? {}
      const token = String(body?.token || '')
      if (!token) throw new Error('未能取得前台访问凭据')
      setProjectionToken(token, { profileId: id, source: 'virtual-profile-story' })
      recordProjectionTokenExpiry({ token, expiresAt: Date.now() + PROJECTION_TOKEN_TTL_MS })
      win.location.replace(url)
    } catch (e) {
      win.close()
      toast.error(`打开真实前台失败：${errMsg(e)}`)
    } finally {
      projectionOpening.value = false
    }
  }

  /** 查该账号的真实学习者详情（#74）：userId 为学习者详情接口的主键（LearnerDetail 同源）。
   *  from 记画像自身：学习者详情的返回键回到画像，而非掉回一级列表 */
  function goRealLearner() {
    const uid = d.value?.userId
    const cur = subPage.value
    if (uid) {
      openSubPage('learner', uid, {
        includeTest: true,
        // 同一实体的另一种视图（画像 ↔ 学习详情）：from.label 用视图名，避免面包屑「孙浩 / 孙浩」
        from: cur ? { view: cur.view, id: cur.id, label: '画像' } : undefined
      })
    }
  }

  /** 账号级记忆与复习（#74 / 2026-10-24 层级收口）：
   *  此前 router.push 到 /admin/learner-state，导航整页切走——面包屑与来源全丢，且落点是
   *  tab=memory-ops（记忆调度），菜单却写「记忆与复习」。改为 openSubPage：保留来源，
   *  返回回到画像；落点与菜单同名（memory = 记忆与复习）。 */
  function goMemoryReview() {
    const uid = d.value?.userId
    const cur = subPage.value
    if (uid) {
      openSubPage('learner', uid, {
        includeTest: true,
        tab: 'memory',
        from: cur ? { view: cur.view, id: cur.id, label: '画像' } : undefined
      })
    }
  }

  /** 来源卡（双向互链）：派生实例打开 derivedFrom 指向的原卡；身份卡本身打开自己的卡详情。
   *  2026-10-24：此前一律用 subPage.id——克隆实例会打开「自己的卡」，要再点一层才到原卡，
   *  与菜单文案「查看来源卡」不符。from.label 用视图名而非人名（否则拼出「郑凯 / 郑凯」）。 */
  function goSourceCard() {
    const cur = subPage.value
    if (!cur) return
    const cardId = d.value?.sourceCard?.id || cur.id
    openSubPage('card', cardId, { from: { view: cur.view, id: cur.id, label: '画像' } })
  }

  return {
    projectionOpening,
    openProjection,
    recordProjectionTokenExpiry,
    purgeExpiredProjectionToken,
    goRealLearner,
    goMemoryReview,
    goSourceCard
  }
}
