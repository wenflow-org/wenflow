<template>
  <div class="mk-page mk-page--fill ss-host">
    <!-- 页头只留页名（2026-11-03 用户「最右上角那个多余的按钮…移入运维工具或合并处理，
         保持顶部干净」）：原「刷新注册表」重读的是模型注册表文件，属「模型与接入」那一张卡，
         已收进该卡右上的图标钮——它只在那张卡里有意义，挂在全局页头会让每个页签都看着有个
         与己无关的动作。顶栏的全局刷新广播刷「模型与接入 / 会话安全 / 访问与注册」三个
         有读数的面板；数据导出页签无自动读数，广播为空操作（2026-11-22 审计核对后如实标注）。 -->
    <MkPageHead title="系统设置">
      <template v-if="tab === 'api'" #actions>
        <button
          type="button"
          class="mk-btn mk-btn--sm"
          title="逐项实测已配置的对话、向量、重排与决策模型，确认平台可正常开课"
          @click="apiRef?.runFullSelfCheck?.()"
        >全链路自检</button>
        <button
          type="button"
          class="mk-btn mk-btn--sm"
          title="通过纯文本 YAML 批量导入、导出或修改整套模型配置"
          @click="apiRef?.openConfigText?.()"
        >YAML 快配</button>
      </template>
    </MkPageHead>

    <div class="tabs" role="tablist" aria-label="系统设置视图切换" @keydown="onTabKeydown">
      <button
        v-for="(t, i) in SS_TABS"
        :key="t.key"
        type="button"
        class="tab"
        role="tab"
        :id="`ss-tab-${t.key}`"
        :ref="(el) => setTabRef(el, i)"
        :tabindex="tab === t.key ? 0 : -1"
        :aria-controls="`ss-panel-${t.key}`"
        :aria-selected="tab === t.key"
        @click="switchTab(t.key)"
      >{{ t.label }}</button>
    </div>

    <!-- 模型与接入：懒挂载 + v-show 常驻。
         它有未保存改动的离开守卫（onBeforeRouteLeave），但切页签只改 ?tab=、不换 route record，
         那条守卫根本不会触发——用 v-else-if 切走就等于把没保存的模型配置静默丢掉。
         访问与注册在同一宿主里早就因为同样的理由这么做了，这里是同一个判例。 -->
    <ApiConfig
      v-if="apiMounted"
      v-show="tab === 'api'"
      id="ss-panel-api"
      role="tabpanel"
      aria-labelledby="ss-tab-api"
      ref="apiRef"
      :active="tab === 'api'"
      embedded
    />

    <!-- 其余三个无编辑态，切走即销毁。
         **必须是独立的 v-if，不能接在上一段的 v-else-if 链上**（2026-11-02 修）：上一段是
         `v-if="apiMounted" v-show="tab === 'api'"`，而 apiMounted 一旦为真就再不变假，
         v-else-if 只在链头为假时才求值——于是这些页签在「先看过模型与接入」之后全部空白，
         且不报任何错（2026-11-02 用户「这怎么没内容啊」）。条件由同一个 tab 值互斥，
         拆成独立 v-if 与原来的语义等价。 -->
    <DataExportPanel
      v-if="tab === 'export'"
      id="ss-panel-export"
      role="tabpanel"
      aria-labelledby="ss-tab-export"
    />
    <!-- 三个页签一律单列通栏（2026-11-07 用户撤回左右分栏：「会话安全 访问与注册的双栏
         不要了，换成之前的」）。此前的「左说明 + 右表单」只给会话安全/访问与注册做过，
         实测左侧说明列把可用宽度压掉 30%，卡片反而更窄，不如通栏。 -->
    <SessionSecurity
      v-if="tab === 'security'"
      id="ss-panel-security"
      role="tabpanel"
      aria-labelledby="ss-tab-security"
      ref="securityRef"
      embedded
    />
    <AccessControl
      v-if="tab === 'access'"
      id="ss-panel-access"
      role="tabpanel"
      aria-labelledby="ss-tab-access"
      ref="accessRef"
      embedded
    />
    <!-- 运维工具（2026-12-17）：从「观测排查」侧栏收起，暂放系统设置最后一个低频页签。
         面板自己 watch liveRefreshSeq 重拉队列；embedded 时不渲染自己的页头。 -->
    <OpsTools
      v-if="tab === 'tools'"
      id="ss-panel-tools"
      role="tabpanel"
      aria-labelledby="ss-tab-tools"
      embedded
    />
  </div>
</template>

<script setup lang="ts">
/* 系统设置（2026-11-01）：模型与接入 + 运营中心原「系统运维」三页签合并成一个宿主。
   页签键沿用旧页签名（export / security / access），老深链的含义原样保留；
   首页签用 api 而不是 api-config，因为它只是本页的一格视图，不再是独立场景。
   2026-11-11：运维工具页签一度下线，事件投递处置并入健康中心；2026-12-17 用户要求
   把运维工具从侧栏收起、暂放回本页（?tab=tools，旧 /admin/ops-tools 与 /admin/devtools
   在路由层改投 ?tab=tools），因此 tools 重新成为合法成员。
   2026-12-18（B-F2）：已下线的插件页签 ?tab=addons 与其它未知/缺失值同样收敛为 ?tab=api，
   并改写地址栏（不再「页面是 api、URL 还留着 addons」）；合法页签键表与规范化函数
   抽到 ./systemSettingsTabs.ts，路由守卫与本页共用一份。 */
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useTablistKeyboard } from '@/composables/useTablistKeyboard'
import MkPageHead from '@/components/mk/MkPageHead.vue'
import ApiConfig from './ApiConfig.vue'
import DataExportPanel from './DataExportPanel.vue'
import SessionSecurity from './SessionSecurity.vue'
import AccessControl from './AccessControl.vue'
import OpsTools from './OpsTools.vue'
import { liveRefreshSeq } from './live'
import {
  DEFAULT_SYSTEM_SETTINGS_TAB,
  SYSTEM_SETTINGS_PATH,
  SYSTEM_SETTINGS_TABS as SS_TABS,
  SYSTEM_SETTINGS_TAB_KEYS as TAB_KEYS,
  canonicalSystemSettingsTab,
  isSystemSettingsPath,
  type SystemSettingsTab as SsTab
} from './systemSettingsTabs'

/** 页签顺序即渲染顺序：接入配置在前（本页最常来的目的），运维与安全收在最后；运维工具最低频，放末位 */
const DEFAULT_TAB: SsTab = DEFAULT_SYSTEM_SETTINGS_TAB

const route = useRoute()
const router = useRouter()
const tab = ref<SsTab>(DEFAULT_TAB)

const apiRef = ref<{ refresh?: () => void; openConfigText?: () => void; runFullSelfCheck?: () => void } | null>(null)
const securityRef = ref<{ refresh?: () => void } | null>(null)
const accessRef = ref<{ reload?: () => void } | null>(null)
/* 模型与接入懒挂载：首次进入才挂载，之后常驻（v-show）以保留未保存的接入配置编辑 */
const apiMounted = ref(false)

const { setTabRef, onTabKeydown } = useTablistKeyboard(TAB_KEYS, tab, switchTab)

/* URL → tab + 规范化回写（2026-12-18 B-F2）：
   - 合法页签 api | export | security | access | tools 原样保留；
   - 已下线的插件页签 ?tab=addons 及任何未知值、缺失 ?tab= 一律收敛为 ?tab=api；
   - 用 replace 把规范值写回地址（保留 focus / user / sessionId 等其他 query 与 hash）；
     条件用「raw 还不是规范值」判断：写回后下一次触发 raw === canonical，不会自激/回环；
   - 只在 route 真正落在本页时才改写（2026-11-02 修）：本组件挂载可能早于导航落定，
     不带 path 的 replace 会把 ?tab= 写到上一页。 */
function syncTabFromRoute() {
  if (!route || !router) return
  const raw = route.query?.tab
  const canonical = canonicalSystemSettingsTab(raw)
  if (canonical !== tab.value) tab.value = canonical
  if (!isSystemSettingsPath(route.path)) return
  if (raw === canonical && route.path === SYSTEM_SETTINGS_PATH) return
  const query = { ...route.query, tab: canonical }
  void router.replace({ path: SYSTEM_SETTINGS_PATH, query, hash: route.hash })
}
watch(() => [route?.path, route?.query?.tab] as const, syncTabFromRoute, { immediate: true })

/* 懒挂载锁：任一进入路径（点页签 / ?tab= 深链 / 路由改投）到达即永久挂载 */
watch(tab, (t) => { if (t === 'api') apiMounted.value = true }, { immediate: true })

/** 切页签：push 保留后退历史（与运营中心同一判例），幂等去抖 */
function switchTab(t: SsTab) {
  tab.value = t
  if (route && router && route.query.tab !== t) void router.push({ query: { ...route.query, tab: t } })
}

/* 顶栏刷新广播：刷当前页签面板。本页没有页级读数带，所以不重拉任何汇总。 */
const refreshing = ref(false)
watch(liveRefreshSeq, () => { void refreshActive() })
async function refreshActive() {
  if (refreshing.value) return
  refreshing.value = true
  try {
    if (tab.value === 'api') apiRef.value?.refresh?.()
    else if (tab.value === 'security') securityRef.value?.refresh?.()
    else if (tab.value === 'access') accessRef.value?.reload?.()
  } finally {
    refreshing.value = false
  }
}

const pageLabel = computed(() => SS_TABS.find((t) => t.key === tab.value)?.label || '系统设置')
defineExpose({ pageLabel })
</script>

<style scoped>
/* ================= 宿主布局 =================
   三种根节点都要在宿主 flex 列里吃掉剩余高度，各自方式不同：
   ① 带 .mk-page--fill 的（会话安全 / 访问与注册嵌入态）——由它自己的 flex 撑开；
   ② 普通 div 根的（数据导出 .exp-body）——宿主给高度并让它自管内滚；
   ③ 模型与接入（.ac-host 嵌入态）——由它自己的 .ac-tab-body 内滚，宿主只给高度。
   少任何一条，对应面板在高屏下都会退化成整页滚动或直接被裁。 */
.ss-host > .mk-page--fill { flex: 1 1 auto; min-height: 0; }
.ss-host > .exp-body,
.ss-host > .ot-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
}

/* 设置页恢复全宽（2026-11-29 用户走查）：系统设置和其它后台页一样吃满内容区。
   此前收成 1120px 居中，宽屏下页头/页签与面包屑脱节、两侧两块死灰，还把「会话安全」
   表格右侧的状态/操作列挤掉了。表单过长不再靠缩整页解决，改为在各面板内部
   分列（访问与安全 30/70、向量/重排两栏、对话模型四列表格）。 */

/* 窄屏：面板内部滚动会缩成一条缝，退回内容高度交给页面滚 */
@media (max-width: 900px) {
  .ss-host > .mk-page--fill,
  .ss-host > .exp-body,
  .ss-host > .ot-body,
  .ss-host > .acl-host--embedded { flex: none; min-height: 0; overflow: visible; }
}
</style>
