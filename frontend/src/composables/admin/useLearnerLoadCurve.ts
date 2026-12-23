/**
 * 学习者详情「学习压力趋势」派生（来源：views/admin/LearnerDetail.vue，2026-12 拆分）。
 *
 * 职责：learning_metrics 日记录 → 固定跨度轴（7 / 42 / 90 天）、当前档位与图例状态。
 * ECharts option 仍留在主 SFC：源码契约测试读取主文件里的参考线配色字面量。
 */
import { computed, type Ref } from 'vue'
import type { LoadCurvePoint } from '@/views/admin/live'
import type { MkChartPalette } from '@/components/mk/chartPalette'
import type { LoadPoint } from './learnerDetailShared'

export type LoadSeriesKey = 'lss' | 'ktl' | 'lf' | 'lsb'

/**
 * 学习压力趋势四线 ↔ 图例圆点共用的固定系列色（2026-12-21 用户走查）。
 * 此前折线按阈值 visualMap 逐段着色：LSS/KTL/LF/LSB 都落在健康档时四条全绿，
 * 与图例的绿/琥珀/红/蓝对不上，也分不清哪条是哪条。现在一指标一色，图例和 series
 * 取同一个值；健康/警戒语义仍由上方读数卡与 LSB 胶囊承担。
 */
export function loadSeriesColors(pal: MkChartPalette): Record<LoadSeriesKey, string> {
  return { lss: pal.success, ktl: pal.warn, lf: pal.danger, lsb: pal.primary }
}

/**
 * 纵轴窗口（2026-12-22 R18：42 天首屏 Y 轴 0 与负数刻度重叠）。
 * 旧版把 min/max 取成 25 的整数倍、interval 交给 ECharts 自动：lo=-25 / hi=100 时
 * 自动步长 30 在 min/max 外侧补出 -25 与 100 两个「不对齐」刻度，和相邻的 0 / 90
 * 只差 10~25 单位（200px 图上贴/叠）。现在 min/max 都扩到步长的整数倍并显式传
 * interval，刻度等距、无额外刻度；span/interval<=5 保证最多 6 个刻度（~31px 间距）。
 */
export function loadYAxisWindow(values: Array<number | null | undefined>): { min: number; max: number; interval: number } {
  const vals = values.filter((v): v is number => v != null && Number.isFinite(v))
  const lo = Math.min(0, ...(vals.length ? vals : [0]))
  const hi = Math.max(50, ...(vals.length ? vals : [0]))
  const span = Math.max(1, hi - lo)
  const interval = [10, 20, 25, 50, 100, 200].find((s) => span / s <= 5) ?? 500
  return { min: Math.floor(lo / interval) * interval, max: Math.ceil(hi / interval) * interval, interval }
}

/**
 * X 轴日期标签下标（2026-12-22 R18：42 天首屏 X 轴日期叠字）。
 * 固定挑「首、尾 + 等距中间」最多 4 个：42 天→[0,14,28,41]、90 天→[0,30,60,89]、
 * 7 天→[0,2,4,6]。旧版 interval=floor(n/8) + hideOverlap 依赖 ECharts 事后隐藏：
 * 切换动画里旧标签会穿过新标签位置，最终还把窗口首/尾日期藏掉（看不到起止日）。
 * 390 宽下 plot≈242px、每标签 61px，相邻标签间距 ≥82px，不依赖隐藏兜底。
 */
export function loadXAxisLabelIndexes(count: number): number[] {
  if (count <= 1) return count === 1 ? [0] : []
  const stride = Math.max(1, Math.ceil((count - 1) / 3))
  const minTailGap = Math.ceil(stride * 0.75)
  const out = [0]
  for (let i = stride; i < count - 1; i += stride) {
    if (count - 1 - i >= minTailGap) out.push(i)
  }
  out.push(count - 1)
  return out
}

export function useLearnerLoadCurve(options: {
  loadCurveRaw: Ref<LoadCurvePoint[]>
  loadRange: Ref<7 | 42 | 90>
}) {
  const { loadCurveRaw, loadRange } = options

  /** 最新一条学习压力日记录：读数行与曲线共用它，避免快照与日记录各四舍五入出两个数。
   *  曲线按日期升序返回，但这里不依赖顺序，取 date 最大的一条。 */
  const latestLoadPoint = computed<LoadCurvePoint | null>(() => {
    let latest: LoadCurvePoint | null = null
    for (const p of loadCurveRaw.value) {
      if (!latest || String(p.date) > String(latest.date)) latest = p
    }
    return latest
  })

  const loadSeries = computed<LoadPoint[]>(() => {
    const days = loadRange.value
    const fmtKey = (d: Date) =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    const map = new Map(loadCurveRaw.value.map((p) => [p.date, p]))
    const hasVal = (p?: { lss: number | null; ktl: number | null; lf: number | null; lsb: number | null }) =>
      !!p && (p.lss != null || p.ktl != null || p.lf != null || p.lsb != null)
    if (!loadCurveRaw.value.some(hasVal)) return []
    /* 42/90 保持固定跨度（2026-10-13 用户拍板「切了没作用」）：x 轴宽度恒等于档位。
       2026-12-01 用户走查：近 7 天只有两天有记录时，左侧 5 天全是空白坐标。
       右端锚点 = max(真实今天, 曲线里最新有值日)：跨日模拟下 learning_metrics 的业务日期
       （calculatedAt）可落在真实今天之后，锚在真实今天会把模拟日整条丢出窗口。 */
    let endKey = fmtKey(new Date())
    for (const p of loadCurveRaw.value) {
      if (hasVal(p) && p.date > endKey) endKey = p.date
    }
    const end = new Date(endKey + 'T00:00:00')
    let startOffset = days - 1
    if (days === 7) {
      const cutoff = new Date(end)
      cutoff.setDate(cutoff.getDate() - (days - 1))
      const cutoffKey = fmtKey(cutoff)
      let earliestInWindow = ''
      for (const p of loadCurveRaw.value) {
        if (!hasVal(p) || p.date > endKey || p.date < cutoffKey) continue
        if (!earliestInWindow || p.date < earliestInWindow) earliestInWindow = p.date
      }
      if (earliestInWindow) {
        const diff = Math.round((end.getTime() - new Date(earliestInWindow + 'T00:00:00').getTime()) / 86400000)
        startOffset = Math.max(0, Math.min(days - 1, diff))
      }
    }
    const out: LoadPoint[] = []
    for (let i = startOffset; i >= 0; i--) {
      const d = new Date(end)
      d.setDate(d.getDate() - i)
      const key = fmtKey(d)
      const p = map.get(key)
      out.push({
        date: key,
        dateText: key,
        label: `${d.getMonth() + 1}月${d.getDate()}日`,
        lss: p?.lss ?? null,
        ktl: p?.ktl ?? null,
        lf: p?.lf ?? null,
        lsb: p?.lsb ?? null,
      })
    }
    return out
  })
  const hasLoad = computed(() => loadSeries.value.some((p) => p.lss != null || p.ktl != null || p.lf != null || p.lsb != null))
  const loadDisplayDay = computed(() => loadSeries.value[loadSeries.value.length - 1] ?? null)

  /** 压力语义：LF 高 = 疲劳高；LSB = KTL-LF，负 = 状态不佳。
   *  2026-11-01 外部评审 P0：阈值原为 LF ≥ 6、LSB ≥ −3——那是**内部 0–10 口径**，
   *  而这条曲线读 learning_metrics（0–100，同一张卡的警戒线就画在 60）。
   *  这里统一到 0–100 口径（LF 警戒 60、LSB 分档 ±30）。 */
  function loadZoneOf(p: LoadPoint): 'fresh' | 'optimal' | 'risk' {
    if (p.lsb == null) return p.lf != null && p.lf >= 60 ? 'risk' : 'optimal'
    if (p.lsb >= 0) return 'fresh'
    if (p.lsb >= -30) return 'optimal'
    return 'risk'
  }
  const loadZoneCls = (z: 'fresh' | 'optimal' | 'risk') => (z === 'fresh' ? '--fresh' : z === 'optimal' ? '--optimal' : '--risk')

  /* 2026-11-01 外部评审 P1：这里原先按档位直接下**指令式**结论（fresh→「状态良好」、
     optimal→「需要休息」、risk→「高风险」），于是 LSB = −7.2（落在 optimal 档）时图上写着
     「需要休息」，而同卡上方写着「疲劳：低（12.3，警戒 ≥ 60）」——同一张卡里前后建议相反。
     现在胶囊只陈述 LSB 轴自己的事实，并把判据差异写进悬停说明。 */
  const loadZoneChip = computed(() => {
    const z = loadDisplayDay.value ? loadZoneOf(loadDisplayDay.value) : 'fresh'
    /* 档位词里**不出现「疲劳」**：页头那颗胶囊与「趋势与建议」里的「疲劳风险」都按 ACWR 相对量
       判（实测「疲劳：低」），本胶囊只看 LSB 绝对量。 */
    const text = z === 'fresh' ? 'LSB 平衡' : z === 'optimal' ? 'LSB 略偏负' : 'LSB 明显偏负'
    return {
      text,
      cls: loadZoneCls(z),
      title: 'LSB 状态平衡 = 学习负荷 − 学习疲劳，本档位只看这一条轴：≥ 0 平衡、−30 ~ 0 疲劳略偏高、< −30 疲劳明显偏高。'
        + '\n数据源里「疲劳风险 / 建议节奏」两行按相对量（学习疲劳 ÷ 学习负荷）另判，两者判据不同，可以同时出现。',
    }
  })

  return { latestLoadPoint, loadSeries, hasLoad, loadDisplayDay, loadZoneOf, loadZoneCls, loadZoneChip }
}
