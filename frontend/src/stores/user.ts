// 用户状态管理
import { defineStore } from 'pinia';
import { ref, computed } from 'vue';
import { userAPI, type UserProfile, type UpdateProfileData } from '../api/user';
import { authAPI } from '../api/auth';
import api, { USER_SESSION_KEY, hasUserSession } from '../utils/api';
import {
  clearUserLocalState,
  currentUserId,
  dropLegacyGoalConversationStorage,
  dropLegacyRecentGoalsStorage,
  migrateLegacyGoalConversationStorage,
  removeGoalConversationStorage
} from '../utils/sessionCleanup';
import { localStorageSafe, STORAGE_KEYS } from '../utils/storage';
import { clearPathDetailPrefetch } from '@/views/learner/path-detail/pathDetailCache';
import { toast } from '../utils/toast';

function isNetworkFailure(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const code = (error as { code?: unknown }).code;
  return code === 'ERR_NETWORK' || code === 'ECONNABORTED' || code === 'ETIMEDOUT';
}

function errorStatus(error: unknown): number | null {
  if (typeof error !== 'object' || error === null) return null;
  const e = error as { status?: unknown; response?: { status?: unknown } };
  if (typeof e.status === 'number') return e.status;
  return typeof e.response?.status === 'number' ? e.response.status : null;
}

export const useUserStore = defineStore('user', () => {
  const user = ref<UserProfile | null>(null);
  // token 经 HttpOnly Cookie 下发，JS 侧仅保留"已登录"标记（旧 localStorage token 为兼容读取）
  const hasSession = ref(hasUserSession());
  const loading = ref(false);
  const error = ref<string | null>(null);
  /* 本次页面生命周期内是否已确认过会话：登录成功/重新自举/瞬时故障 fail-open 后为 true。
     有本地档案缓存但没有它时，受保护路由首次进入必须先验一次会话，避免 cookie 已过期仍先挂壳。 */
  let sessionVerified = false;

  const isLoggedIn = computed(() => hasSession.value && !!user.value);
  const userLevel = computed(() => user.value?.level || 1);
  const userXP = computed(() => user.value?.xp || 0);

  function markLoggedIn(profile: Pick<UserProfile, 'id' | 'name'>) {
    // 切号（未登出直接换账号）：清掉上个账号的目标会话缓存，避免新账号看到残留
    const previousId = currentUserId();
    if (previousId && previousId !== profile.id) {
      removeGoalConversationStorage(previousId);
    }
    // 旧版未作用域缓存无法本地核实归属：登录动作一律丢弃，绝不迁移给新账号
    dropLegacyGoalConversationStorage();
    dropLegacyRecentGoalsStorage();
    hasSession.value = true;
    user.value = profile as UserProfile;
    // 会话已确立，撤销 restoreFromCookie 的未登录负缓存（若还挂着会误拦 60s）
    restoreFailedAt = 0;
    sessionVerified = true;
    localStorageSafe.setItem(USER_SESSION_KEY, '1');
    localStorageSafe.setItem(STORAGE_KEYS.USER, JSON.stringify(profile));
  }

  async function login(name: string, password: string, remember = true) {
    loading.value = true;
    error.value = null;

    try {
      const response = await authAPI.login({ name, password, remember });

      // auth 接口当前只返回 id/name 的最简用户信息，随后立即拉取完整档案
      markLoggedIn(response.user);
      await fetchProfile().catch(() => {});

      return response;
    } catch (err: any) {
      error.value = err.message || '登录失败';
      throw err;
    } finally {
      loading.value = false;
    }
  }

  async function register(name: string, password: string, remember = true) {
    loading.value = true;
    error.value = null;

    try {
      const response = await authAPI.register({ name, password, remember });

      markLoggedIn(response.user);
      await fetchProfile().catch(() => {});

      return response;
    } catch (err: any) {
      error.value = err.message || '注册失败';
      throw err;
    } finally {
      loading.value = false;
    }
  }

  async function fetchProfile() {
    if (!hasSession.value) return;

    loading.value = true;
    error.value = null;

    try {
      const profile = await userAPI.getProfile();
      user.value = profile;
      localStorageSafe.setItem(STORAGE_KEYS.USER, JSON.stringify(profile));
      noteProfileFetched();
    } catch (err: any) {
      error.value = err.message || '获取用户信息失败';
      if (err.status === 401) {
        logout();
      }
    } finally {
      loading.value = false;
    }
  }

  /* 档案拉取时间戳：onboardingCompleted=false 的缓存只信一小段窗口（见 ensureProfile），
     登出时随用户域数据一并清除 */
  const PROFILE_FETCHED_AT_KEY = 'user_fetched_at';
  const STALE_FALSE_PROFILE_MS = 5 * 60 * 1000;
  const profileFetchedAt = ref(0);
  function noteProfileFetched() {
    profileFetchedAt.value = Date.now();
    localStorageSafe.setItem(PROFILE_FETCHED_AT_KEY, String(profileFetchedAt.value));
  }

  /* 守卫专用档案读取（审计 #10：路由守卫不再每次导航都请求 profile）。
     缓存命中条件是 onboardingCompleted 已知——markLoggedIn 只写 id/name 部分档案，
     未水合完整档案前不算有效缓存；并发导航共享同一次在途请求。
     时效（走查 2026-09-27）：false 档案永久可信会让「他端已完成引导/后台已改回」
     永远挡在本地旧值后面——连 /login 都被守卫顶回 /onboarding 且不自愈；
     completed 档案长期可信，不增加任何常规流量。 */
  let ensureProfileInFlight: Promise<UserProfile | null> | null = null;
  async function ensureProfile(force = false): Promise<UserProfile | null> {
    if (!hasSession.value) return null;
    if (!force && user.value && user.value.onboardingCompleted !== undefined) {
      const fresh = user.value.onboardingCompleted
        || Date.now() - profileFetchedAt.value < STALE_FALSE_PROFILE_MS;
      if (fresh) return user.value;
    }
    if (ensureProfileInFlight) return ensureProfileInFlight;
    ensureProfileInFlight = (async () => {
      try {
        const profile = await userAPI.getProfile();
        user.value = profile;
        localStorageSafe.setItem(STORAGE_KEYS.USER, JSON.stringify(profile));
        noteProfileFetched();
        return profile;
      } catch {
        // 与守卫原语义一致：获取失败不阻塞导航（401 由 api 实例拦截器统一处理）
        return null;
      } finally {
        ensureProfileInFlight = null;
      }
    })();
    return ensureProfileInFlight;
  }

  /** onboarding 完成回写缓存（页面直连 /users/me/onboarding 后必须调用，否则守卫缓存会把用户拉回引导页） */
  function markOnboardingCompleted() {
    if (!user.value) return;
    user.value = { ...user.value, onboardingCompleted: true };
    localStorageSafe.setItem(STORAGE_KEYS.USER, JSON.stringify(user.value));
  }

  /* ISSUE-12:HttpOnly 会话有效但本地标记/档案丢失(清站点数据、隐私清理)时,
     守卫在首次导航前的自举恢复——探一次档案,成功则恢复会话标记与用户档案。
     单例在途;失败按未登录走原分支(刷新页面可重试)。 */
  let restoreInFlight: Promise<boolean> | null = null;
  /* 未登录负缓存（仅内存）：游客每次导航守卫都会调 restoreFromCookie，
     每次都打一条注定 401 的 /users/me（巡检实测失败请求大头）。失败后 60s 内
     直接按未登录放行，不再重复请求；登录成功经 markLoggedIn 撤销。 */
  const RESTORE_NEGATIVE_TTL_MS = 60 * 1000;
  let restoreFailedAt = 0;
  async function restoreFromCookie(): Promise<boolean> {
    // 有标记≠已校验。首次进受保护路由时用 /users/me 确认一次（它自带 401 静默刷新重试）：
    // 成功才放行；否则等数据接口 401→refresh 失败才跳登录，中间会闪 46–113ms 页面壳。
    if (hasSession.value && sessionVerified) return true;
    if (restoreFailedAt && Date.now() - restoreFailedAt < RESTORE_NEGATIVE_TTL_MS) return false;
    if (!restoreInFlight) {
      restoreInFlight = (async () => {
        try {
          const profile = await userAPI.getProfile();
          markLoggedIn(profile);
          noteProfileFetched();
          return true;
        } catch (err) {
          const status = errorStatus(err);
          // 网络故障/5xx 按既有“瞬时故障不逐出”口径放行：让页面各自展示错误态。
          // 401（且刷新失败）仍走未登录分支，由 api 拦截器清态并写过期 flash。
          // 标记缺失但 Cookie 可能仍有效（清站点数据/换标签页）时同样按网络抖动 fail-open：
          // 守卫注释约定「只有后端明确 401/403 才判失效」，否则应让页面自己显错误态；
          // 若数据接口随后 401，拦截器仍会清态并跳登录。
          // 有本地标记沿用既有「瞬时故障不逐出」口径；标记缺失（清过站点缓存）/新标签页时，
          // 只对明确的网络错误码（ERR_NETWORK/超时）fail-open；普通未知异常仍按未登录处理，
          // 避免把真实 401 模拟成无 status 的 Error 时误放行。
          const transient = status === null ? isNetworkFailure(err) : status !== 401 && status !== 403;
          if ((hasSession.value || transient) && status !== 401 && status !== 403) {
            sessionVerified = true;
            return true;
          }
          if (status === 401 || status === 403) {
            // 拦截器只清了 localStorage；同步内存态，否则守卫下一步仍看到 hasSession=true，
            // 会把 /login 再顶回 /dashboard（登录页 ↔ 受保护页来回改投，最终等整页 replace 才停）。
            hasSession.value = false;
            user.value = null;
          }
          restoreFailedAt = Date.now();
          return false;
        } finally {
          restoreInFlight = null;
        }
      })();
    }
    return restoreInFlight;
  }

  async function updateProfile(data: UpdateProfileData) {
    loading.value = true;
    error.value = null;

    try {
      const updated = await userAPI.updateProfile(data);
      user.value = updated;
      localStorageSafe.setItem(STORAGE_KEYS.USER, JSON.stringify(updated));
      noteProfileFetched();
      return updated;
    } catch (err: any) {
      error.value = err.message || '更新失败';
      throw err;
    } finally {
      loading.value = false;
    }
  }

  /** 登出：本地状态先行清理，后端 Cookie 清除结果以返回值给出（调用方按结果提示） */
  async function logout(): Promise<boolean> {
    // 本地状态先行清理（登出必须清空全部用户域数据，防止下个用户恢复上人对话/投影）
    user.value = null;
    hasSession.value = false;
    sessionVerified = false;
    error.value = null;
    clearUserLocalState();
    clearPathDetailPrefetch(); // 15s 预取缓存不得跨账号/跨会话复用

    // 通知后端清除 HttpOnly Cookie；失败时提示（此时 Cookie 仍有效，避免"假登出"）
    try {
      await api.post('/auth/logout');
      return true;
    } catch {
      toast.error('登出失败，请检查网络后重试');
      return false;
    }
  }

  /**
   * 跨标签页同步登录态（2026-12-10 有登录没登录走查）：
   * 登录/退出只写 localStorage 时，另一个已打开的标签页 store 不会自动更新——
   * 目标规划页会停在旧的登录门禁上，而顶栏通知中心已按 cookie 拉到数据，出现
   * 「顶栏像登录了、正文让你登录」。storage 事件只在“其他标签页”触发，正好由这里消费。
   */
  function syncSessionFromStorage() {
    hasSession.value = hasUserSession();
    sessionVerified = false;
    if (!hasSession.value) {
      user.value = null;
      clearPathDetailPrefetch();
      return;
    }
    const storedUser = localStorageSafe.getItem(STORAGE_KEYS.USER);
    if (!storedUser) return;
    try {
      user.value = JSON.parse(storedUser);
    } catch {
      // 坏缓存留给下一次 ensureProfile 自愈，不在同步路径里删用户数据
    }
  }

  function initFromStorage() {
    // 旧版最近会话键没有账号归属：无论当前是否登录，都只能丢弃，不能迁移。
    dropLegacyRecentGoalsStorage();
    const storedUser = localStorageSafe.getItem(STORAGE_KEYS.USER);
    // 无时间戳（旧版写入/被清理）按 0 处理：false 缓存冷启动即过期，首次导航重拉一次自愈
    profileFetchedAt.value = Number(localStorageSafe.getItem(PROFILE_FETCHED_AT_KEY)) || 0;
    hasSession.value = hasUserSession();
    sessionVerified = false;
    if (storedUser && hasSession.value) {
      try {
        user.value = JSON.parse(storedUser);
        // 升级一次性迁移：启动时无切号动作，残留旧键必属当前登录用户，归到其作用域键
        if (user.value?.id) migrateLegacyGoalConversationStorage(user.value.id);
      } catch (err) {
        localStorageSafe.removeItem(STORAGE_KEYS.USER);
        dropLegacyGoalConversationStorage();
      }
    } else {
      // 未登录：旧版未作用域缓存不再保留，避免下个账号在登录页/页面看到残留
      dropLegacyGoalConversationStorage();
    }
  }

  return {
    user,
    hasSession,
    loading,
    error,
    isLoggedIn,
    userLevel,
    userXP,
    login,
    register,
    fetchProfile,
    ensureProfile,
    restoreFromCookie,
    markOnboardingCompleted,
    updateProfile,
    logout,
    initFromStorage,
    syncSessionFromStorage
  };
});
