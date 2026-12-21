/**
 * 浏览器存储的唯一入口。
 *
 * 目的：收敛散落各处的 localStorage / sessionStorage 裸调用，统一处理
 * SSR / 非浏览器环境、隐私模式禁用存储、QuotaExceeded 等异常，避免页面流程被打断。
 *
 * 约束：
 * - 不做命名空间前缀、不改任何键名——所有键值与迁移前逐字一致（键名本身承载着
 *   跨版本/跨标签页的兼容语义，改前缀会让旧数据整体失联）。
 * - 读取失败返回 null、删除失败静默；写入失败（如配额满）仅 console.warn，不抛出。
 */

/** 现有静态字符串键（逐字保留原值；动态键仍按原表达式拼接）。 */
export const STORAGE_KEYS = {
  ADMIN_USER: 'admin_user',
  TOKEN: 'token',
  USER: 'user',
  USER_FETCHED_AT: 'user_fetched_at',
  /** 用例夹具键（v2_goal_cid 的按用户作用域形态）。 */
  V2_GOAL_CID_USER_A: 'v2_goal_cid:user-a',
  V2_LAST_USERNAME: 'v2_last_username',
  WENFLOW_SESSION: 'wenflow_session',
  WF_AUDIT_BATCH_V1: 'wf.audit.batch.v1',
  WF_ADMIN_PINNED_TABS: 'wf_admin_pinned_tabs',
  WF_ADMIN_TABS: 'wf_admin_tabs',
  WF_EXEC_HIDDEN_COLS_V2: 'wf_exec_hidden_cols_v2',
  WF_GOAL_HIDDEN_COLS_V3: 'wf_goal_hidden_cols_v3',
  WF_GOAL_RECENT: 'wf_goal_recent',
  WF_LEARNER_HIDDEN_COLS_V3: 'wf_learner_hidden_cols_v3',
  WF_MEMORY_REVIEW_HIDDEN_COLS: 'wf_memory_review_hidden_cols',
  WF_PAGE_SIZE: 'wf_page_size',
  WF_PATHS_HIDDEN_COLS_V2: 'wf_paths_hidden_cols_v2',
  WF_SKILLS_LIST_SORT: 'wf_skills_list_sort',
  WF_TEACHING_HIDDEN_COLS_V3: 'wf_teaching_hidden_cols_v3',
  /** 2026-12-21 R11：开始时间列改为全宽度默认可见，升 v4 避免旧本地配置把 start 继续隐藏 */
  WF_TEACHING_HIDDEN_COLS_V4: 'wf_teaching_hidden_cols_v4',
  WF_TEST_HIDDEN_COLS: 'wf_test_hidden_cols',
  WF_TEST_HIDDEN_COLS_LOCKED_OLD: 'wf_test_hidden_cols_locked_old',
  WF_TEST_SORT: 'wf_test_sort',
  WF_USERS_HIDDEN_COLS_V5: 'wf_users_hidden_cols_v5',
  WF_USERS_HIDDEN_COLS_V6: 'wf_users_hidden_cols_v6',
  WF_VL_HIDDEN_COLS_V2: 'wf_vl_hidden_cols_v2',
  WF_VL_HIDDEN_COLS_V4: 'wf_vl_hidden_cols_v4'
} as const

export type StorageKey = (typeof STORAGE_KEYS)[keyof typeof STORAGE_KEYS]
type StorageKind = 'localStorage' | 'sessionStorage'

export interface SafeStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
  clear(): void
  /** 仅用于遍历键（与原生 Storage.length 语义一致；非浏览器环境为 0）。 */
  readonly length: number
  /** 仅用于遍历键（与原生 Storage.key 语义一致；越界/非浏览器环境为 null）。 */
  key(index: number): string | null
}

/** 取底层 Storage；SSR 或存储被禁用（访问属性即抛）时返回 null。 */
function getWebStorage(kind: StorageKind): Storage | null {
  if (typeof window === 'undefined') return null
  try {
    return window[kind]
  } catch {
    /* 隐私模式/策略禁用：访问 window.localStorage 本身可能抛 SecurityError */
    return null
  }
}

function createSafeStorage(kind: StorageKind): SafeStorage {
  return {
    getItem(key: string): string | null {
      const storage = getWebStorage(kind)
      if (!storage) return null
      try {
        return storage.getItem(key)
      } catch {
        return null
      }
    },
    setItem(key: string, value: string): void {
      const storage = getWebStorage(kind)
      if (!storage) return
      try {
        storage.setItem(key, value)
      } catch (error) {
        // QuotaExceeded 等不应打断页面流程：只告警，绝不向上抛
        console.warn(`[storage] ${kind}.setItem failed for key "${key}"`, error)
      }
    },
    removeItem(key: string): void {
      const storage = getWebStorage(kind)
      if (!storage) return
      try {
        storage.removeItem(key)
      } catch {
        /* 删除失败无需惊动调用方 */
      }
    },
    clear(): void {
      const storage = getWebStorage(kind)
      if (!storage) return
      try {
        storage.clear()
      } catch {
        /* 清空失败无需惊动调用方 */
      }
    },
    get length(): number {
      const storage = getWebStorage(kind)
      if (!storage) return 0
      try {
        return storage.length
      } catch {
        return 0
      }
    },
    key(index: number): string | null {
      const storage = getWebStorage(kind)
      if (!storage) return null
      try {
        return storage.key(index)
      } catch {
        return null
      }
    }
  }
}

export const localStorageSafe: SafeStorage = createSafeStorage('localStorage')
export const sessionStorageSafe: SafeStorage = createSafeStorage('sessionStorage')

/** 读取并解析 JSON；键不存在或解析失败均返回 fallback。 */
export function readJson<T>(key: string, fallback: T): T {
  const raw = localStorageSafe.getItem(key)
  if (raw == null) return fallback
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

/** 序列化并写入 JSON；序列化失败（循环引用等）仅告警，不抛出。 */
export function writeJson(key: string, value: unknown): void {
  let serialized: string
  try {
    serialized = JSON.stringify(value)
  } catch (error) {
    console.warn(`[storage] JSON.stringify failed for key "${key}"`, error)
    return
  }
  localStorageSafe.setItem(key, serialized)
}
