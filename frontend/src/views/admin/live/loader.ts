/**
 * live 数据层 · 总入口与域级缓存
 * 各域「已就绪」判定、渐进式 boot 加载与 demo 回退。
 * 拆分自 views/admin/live.ts（Phase 3.1.2），仅做物理迁移，行为不变。
 */
import { dataSource, liveOverview, liveSkillStatsMap, liveSpans } from '../store'
import {
  errMsg,
  errRaw,
  liveFailures,
  liveFailureRaw,
  liveFetchAt,
  liveLoading,
  liveRefreshSeq,
  liveDomainFresh
} from './core'
import { fetchLiveOverview } from './overview'
import { fetchLiveSkills } from './skills'
import { fetchLiveLearners, fetchLiveUsers, liveLearners, liveUsers } from './learners'
import {
  fetchLiveVirtualStats,
  fetchLiveVirtuals,
  liveVirtualStatsLoaded,
  liveVirtuals
} from './virtuals'
import { fetchLiveApiConfig, liveApiConfig } from './apiConfig'
import {
  fetchLiveSkillCatalog,
  fetchLiveTopology,
  liveSkillCatalog,
  liveTopoNodes
} from './orchestration'
import {
  fetchLiveAnnouncements,
  fetchLiveHealthAbnormal,
  fetchLiveOpsPending,
  fetchRegistrationSetting,
  liveAnnouncements,
  liveHealthAbnormal,
  liveOpsPending,
  registrationEnabled
} from './platform'
import { fetchLiveSpans, waterfallSpans } from './traces'

/* 2026-10-21 用户拍板「没有测试，测试只是备注」：教学组六页的「真实 / 测试」视角开关退役，
   口径只剩一条——虚拟学习者归自己的域，其余账号一律照常计入。旧的 localStorage 键
   wf_include_virtual 不再读写，留着也不会影响任何页面。 */
/** 各域「已有数据」判定：null 型 ref 以非 null 为准，数组型以非空为准（空列表视为未就绪，下次重拉） */
const liveDomainReady: Record<string, () => boolean> = {
  spans: () => liveSpans.value !== null,
  skills: () => liveSkillStatsMap.value !== null,
  overview: () => liveOverview.value !== null,
  users: () => liveUsers.value.length > 0,
  learners: () => liveLearners.value.length > 0,
  virtuals: () => liveVirtuals.value.length > 0,
  apiConfig: () => liveApiConfig.value !== null,
  topology: () => liveTopoNodes.value.length > 0,
  catalog: () => liveSkillCatalog.value.length > 0,
  registration: () => registrationEnabled.value !== null,
  announcements: () => liveAnnouncements.value.length > 0,
  opsPending: () => liveOpsPending.value.loaded,
  healthSummary: () => liveHealthAbnormal.value !== null,
  virtualStats: () => liveVirtualStatsLoaded.value
}

const liveDomainSkippable = (key: string, force: boolean): boolean =>
  !force && liveDomainFresh(key) && liveDomainReady[key]()

/* ================= 总入口 ================= */
/**
 * 渐进式加载：首屏只等 spans + overview（落地页所需），
 * 其余域（含侧栏角标所需的健康异常 / 虚拟运行中计数）后台并行，页面响应式填充；
 * liveLoading 到全部结束才复位。
 * @param force 显式刷新（Shell 刷新按钮）：true 时绕过域级 TTL 缓存全量重拉
 */
export async function loadLiveData(force = false) {
  if (liveLoading.value) return
  liveLoading.value = true
  liveFailures.value = {}
  liveFailureRaw.value = {}
  /* 显式刷新（Shell 顶栏）广播一次：页面自有域由各自 watch(liveRefreshSeq) 重跑，
     与 boot 域同一入口、同一时刻（见 liveRefreshSeq 注释） */
  if (force) liveRefreshSeq.value++

  const jobs: Record<string, () => Promise<unknown>> = {
    spans: async () => { liveSpans.value = await fetchLiveSpans() },
    skills: async () => { liveSkillStatsMap.value = await fetchLiveSkills() },
    overview: async () => { liveOverview.value = await fetchLiveOverview() },
    users: () => fetchLiveUsers(),
    learners: () => fetchLiveLearners(),
    virtuals: fetchLiveVirtuals,
    apiConfig: fetchLiveApiConfig,
    topology: () => fetchLiveTopology(force),
    catalog: fetchLiveSkillCatalog,
    registration: fetchRegistrationSetting,
    announcements: fetchLiveAnnouncements,
    opsPending: fetchLiveOpsPending,
    healthSummary: fetchLiveHealthAbnormal,
    virtualStats: async () => {
      await fetchLiveVirtualStats()
      liveVirtualStatsLoaded.value = true
    }
  }

  // 首屏门闩两笔并行（性能批 2026-09-30）：spans 与 overview 是两个独立 GET，
  // 「spans 先于 overview」原本只是总览待办从 spans 推导（数据落地后的响应式计算），
  // 与请求先后无关；串行 await 会把两笔耗时求和都算进首帧（实测冷启动 6s+6s）。
  const { spans: _s, overview, ...rest } = jobs
  const spansSkippable = liveDomainSkippable('spans', force)
  const overviewSkippable = liveDomainSkippable('overview', force)

  /* 后台诸域与首屏门闩并发起跑（2026-10-04 性能批四段）：原先串行在门闩之后，
     门闩（周窗 200 行样本）会把其余域整体后推同样时长——浏览器时间线实测执行日志页
     因此白等 ~1.8s。两批无数据依赖；「整体失败换错误页」的判定仍只看门闩两笔，
     后台域各自失败只落 liveFailures（局部降级语义不变）。 */
  const [spansResult, overviewResult] = await Promise.allSettled([
    spansSkippable ? Promise.resolve() : jobs.spans(),
    overviewSkippable ? Promise.resolve() : overview(),
  ])
  // TTL 时间戳只在真实拉取后刷新：命中缓存跳过时保留原时间戳，否则缓存会被无限续期
  if (!spansSkippable) {
    if (spansResult.status === 'fulfilled') {
      liveFetchAt.spans = Date.now()
      /* boot 样本已更新 → 瀑布的初始样本快照作废（仅 null 时同步的对齐语义会把
         Shell 强刷后的新 boot 数据挡在门外），置空强制瀑布下次挂载重新对齐 */
      waterfallSpans.value = null
    }
    else liveFailures.value.spans = errMsg(spansResult.reason)
  }
  if (!overviewSkippable) {
    if (overviewResult.status === 'fulfilled') liveFetchAt.overview = Date.now()
    else liveFailures.value.overview = errMsg(overviewResult.reason)
  }

  // 核心域（日志）失败才算整体失败；其余局部降级。
  // 阶段 0 R1：后端不可用不再自动降级 demo（杜绝假数据静默展示），
  // 由 AdminConsole 全屏错误页承接（可重试）。liveLoading 交还 false 保证「重试」可用；
  // 后台在途请求自然收尾（结果只落各域 ref，错误页不受影响）。
  if (liveFailures.value.spans && !liveSpans.value?.length) {
    liveLoading.value = false
    return
  }

  /* 关键域落定后才发起后台域（2026-12-16 性能）：SQLite 单连接下 12 个后台请求同时抢占
     会让首屏 overview/spans 排队；现在先让首屏两笔跑完，再并行水合其余域与侧栏角标。
     后台域仍并行，页面响应式填充，liveLoading 到全部结束才复位。 */
  const entries = Object.entries(rest)
  const background = Promise.all(
    entries.map(async ([key, fn]) => {
      if (liveDomainSkippable(key, force)) return
      try {
        await fn()
        liveFetchAt[key] = Date.now()
      } catch (e) {
        liveFailures.value[key] = errMsg(e)
        liveFailureRaw.value[key] = errRaw(e)
      }
    })
  ).then(() => {
    liveLoading.value = false
  })

  // 关键域就绪即放行首屏；后台域随后并行推进
  dataSource.value = 'live'
  void background
}

export function backToDemo() {
  // 生产构建禁止回退演示数据（阶段 0 R1）：demo 仅保留为开发态离线预览
  if (import.meta.env.PROD) return
  dataSource.value = 'demo'
}
