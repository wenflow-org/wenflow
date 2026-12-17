/**
 * 从 frontend/src/views/admin/VirtualProfile.vue 拆出（2026-12-14 结构拆分）。
 * 职责边界：「运行预算」页签的单实例表单状态——画像级持久配置（LLM 重试 + 回合上限 + 默认对抗度），
 * 新会话创建时作为初始值；表单回填（脏检保护）、校验（与后端 clamp 同档）、保存与回刷。
 * 接口与报错文案与拆分前逐字一致。
 */
import { ref, watch, type Ref } from 'vue'
import { subPage } from '@/views/admin/store'
import { errMsg } from '@/views/admin/live'
import { adminVirtualLearnersApi } from '@/api/adminApi'
import { toast } from '@/utils/toast'
import type { Detail } from '@/views/admin/virtual-profile/types'

export interface UseVirtualProfileBudgetDeps {
  liveDetail: Ref<Detail | null>
  loadDetail: (id?: string, quiet?: boolean) => Promise<void>
}

export function useVirtualProfileBudget(deps: UseVirtualProfileBudgetDeps) {
  const { liveDetail, loadDetail } = deps

  /* ===== 运行预算（画像 tab 常驻卡片；画像级持久，新会话创建时作为初始值） ===== */
  const budgetForm = ref({
    maxRetriesPerStep: 8,
    maxRetriesTotal: 600,
    turnCapPerLesson: 40,
    frictionBudget: 'normal'
  })
  const budgetErrors = ref<{ maxRetriesPerStep?: string; maxRetriesTotal?: string; turnCapPerLesson?: string }>({})
  const budgetSaving = ref(false)
  const budgetSavedAt = ref('')
  /** 表单脏标记：用户改过之后，轮询/刷新不再回填覆盖（避免编辑中被 30s 静默轮询重置） */
  const budgetDirty = ref(false)
  function fillBudgetForm() {
    if (budgetDirty.value) return
    const b = liveDetail.value?.simulationBudget
    const rp = liveDetail.value?.runtimePrefs
    /* 成本护栏双键兼容（2026-10-31 三轮评审 P1 根因）：画像/派生链路写 costCeiling，
       本表单历史键是 maxRetriesTotal——只读后者时，派生画像（costCeiling 1500）会显示
       兜底 600，与座舱额度条（同一 resolveSessionBudget 单源解析）当屏打架。
       现优先读 costCeiling；两者皆缺时才是 600 兜底。 */
    const ceiling = Number(b?.costCeiling ?? b?.maxRetriesTotal ?? 600)
    budgetForm.value = {
      maxRetriesPerStep: b?.maxRetriesPerStep ?? 8,
      maxRetriesTotal: Number.isFinite(ceiling) && ceiling > 0 ? ceiling : 600,
      turnCapPerLesson: rp?.turnCapPerLesson ?? 40,
      frictionBudget: rp?.frictionBudget || 'normal'
    }
    budgetErrors.value = {}
  }
  watch(liveDetail, () => fillBudgetForm())
  async function saveBudget() {
    const id = subPage.value?.id
    if (!id || budgetSaving.value) return
    budgetErrors.value = {}
    const perStep = Math.round(Number(budgetForm.value.maxRetriesPerStep))
    const total = Math.round(Number(budgetForm.value.maxRetriesTotal))
    if (!Number.isFinite(perStep) || perStep < 1 || perStep > 20) {
      budgetErrors.value.maxRetriesPerStep = '单步重试须为 1–20 的整数'
      return
    }
    // 上限与后端 clamp 对齐：virtual-learners.ts 的 clampBudgetValue(x, 600, 1, 1000)——
    // 此前前端拦 500 而文案/输入框 max/后端都是 1000，输入 501-1000 会被误判为非法
    if (!Number.isFinite(total) || total < 1 || total > 1000) {
      budgetErrors.value.maxRetriesTotal = '总重试预算须为 1–1000 的整数'
      return
    }
    // 每课回合上限：此前越界（清空/输 500）被静默 clamp 成 1/100 后保存，与同卡另两字段
    // 的报错口径不一致——改为同款校验（审核 2026-10-06 低 [94]）
    const turnCap = Math.round(Number(budgetForm.value.turnCapPerLesson))
    if (!Number.isFinite(turnCap) || turnCap < 1 || turnCap > 100) {
      budgetErrors.value.turnCapPerLesson = '每课回合上限须为 1–100 的整数'
      return
    }
    budgetSaving.value = true
    try {
      await adminVirtualLearnersApi.updateVirtualLearner(id, {
        /* 双键同写（2026-10-31 三轮评审 P1）：resolveSessionBudget 优先读 costCeiling
           （派生画像已带该键），只写 maxRetriesTotal 会被旧 costCeiling 压住、改动静默失效 */
        simulationBudget: { maxRetriesPerStep: perStep, maxRetriesTotal: total, costCeiling: total },
        runtimePrefs: {
          turnCapPerLesson: turnCap,
          frictionBudget: budgetForm.value.frictionBudget
        }
      })
      budgetDirty.value = false
      await loadDetail(id, true)
      budgetSavedAt.value = new Date().toLocaleTimeString('zh-CN', { hour12: false })
      toast.success('默认运行预算已保存')
    } catch (e) {
      toast.error(`保存失败：${errMsg(e)}`)
    } finally {
      budgetSaving.value = false
    }
  }

  return {
    budgetForm,
    budgetErrors,
    budgetSaving,
    budgetSavedAt,
    budgetDirty,
    saveBudget
  }
}
