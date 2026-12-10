import { computed, ref } from 'vue'
import type { ComputedRef, Ref } from 'vue'

/**
 * 页面取数的三态容器：loading / error / data。
 *
 * 为什么要有它：列表页最省事的写法是 `catch { list = [] }`，于是「加载失败」和
 * 「真的没有数据」在界面上完全一样，且失败不会留下任何痕迹（2026-08~12 的假空态
 * 就是这么反复长出来的）。这里把三件事钉死：
 *
 * 1. **失败不碰 data**：报错时保留上一份成功数据，只置 error，由页面决定显示错误条/重试；
 * 2. **并发有序**：多次 run 只有最后一次能写回，早到的响应不会覆盖新结果；
 * 3. **empty 是派生态**：只在「加载成功且结果为空」时为 true，失败时永远不是 empty。
 *
 * 用法：
 *   const { data, loading, error, isEmpty, run } = usePageData<Item[]>({ initial: [] })
 *   onMounted(() => run(() => api.list()))
 *   模板：v-if="error" → 错误条；v-else-if="loading" → 骨架；v-else-if="isEmpty" → 空态
 */
export interface PageDataOptions<T> {
  /** 初始值；数组页传 []，对象页传 null（默认 undefined） */
  initial?: T
  /** 自定义空判定；默认 null/undefined、空数组、空 Map/Set 视为空 */
  isEmpty?: (data: T) => boolean
}

export interface PageData<T> {
  data: Ref<T>
  loading: Ref<boolean>
  error: Ref<Error | null>
  /** 至少完成过一次成功加载（用于区分「首次骨架」与「刷新中」） */
  loaded: Ref<boolean>
  isEmpty: ComputedRef<boolean>
  /** 执行一次取数；成功返回结果，失败返回 null 且不修改 data */
  run: (loader: () => Promise<T>) => Promise<T | null>
  /** 清空状态并作废在途请求 */
  reset: () => void
}

function defaultIsEmpty(value: unknown): boolean {
  if (value === null || value === undefined) return true
  if (Array.isArray(value)) return value.length === 0
  if (value instanceof Map || value instanceof Set) return value.size === 0
  return false
}

export function usePageData<T>(options: PageDataOptions<T> = {}): PageData<T> {
  const initial = options.initial as T
  const data = ref(initial) as Ref<T>
  const loading = ref(false)
  const error = ref<Error | null>(null)
  const loaded = ref(false)
  let sequence = 0

  const isEmpty = computed(() => {
    // 首次加载前不是「空」，是「未知」；失败也不是空
    if (!loaded.value || error.value) return false
    return options.isEmpty ? options.isEmpty(data.value) : defaultIsEmpty(data.value)
  })

  async function run(loader: () => Promise<T>): Promise<T | null> {
    const token = ++sequence
    loading.value = true
    error.value = null
    try {
      const result = await loader()
      if (token !== sequence) return null // 已有更新的请求，丢弃过期结果
      data.value = result
      loaded.value = true
      return result
    } catch (cause) {
      if (token !== sequence) return null
      error.value = cause instanceof Error ? cause : new Error(String(cause))
      loaded.value = true
      return null
    } finally {
      if (token === sequence) loading.value = false
    }
  }

  function reset(): void {
    sequence += 1
    data.value = initial
    loading.value = false
    error.value = null
    loaded.value = false
  }

  return { data, loading, error, loaded, isEmpty, run, reset }
}
