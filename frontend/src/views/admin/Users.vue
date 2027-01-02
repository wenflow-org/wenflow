<template>
  <div :class="embedded ? 'mk-page--fill u-embedded' : 'mk-page mk-page--fill'">
    <div v-if="!embedded" class="mk-status" :class="users.length ? 'mk-status--ok' : 'mk-status--muted'">
      <span class="mk-status__dot"></span>
      <strong class="mk-status__title">用户</strong>
      <span class="mk-status__sep"></span>
      <!-- 2026-10-10 走查修：可见文字此前直接打 users.length（已载行数）当「共 N 人」，
           后端钳制截断时（曾 200，后修至 1000）真总数只在 title 里，与学习状态页
           「学习者账号 N」可见口径打架（269 vs 200）。现按 LearnerCenter 同款句式：
           截断时显「共 TOTAL 人 · 已载 M」，未截断时维持单数。 -->
      <!-- 2026-12-06 数据复查：本页列全部非虚拟账号（测试/审计照常列、行内标「测试」），
           与平台总览「总用户」（只算真实账号）并存。范围说明放在分页器 note（唯一可见处，
           状态条在宿主 People 页以 embedded 挂载时不渲染），此处不再复读。 -->
      <span class="mk-status__meta" :title="isLive ? (liveUsersTotal > users.length ? '共 ' + liveUsersTotal + ' 人，当前显示前 ' + users.length + ' 人' : '共 ' + liveUsersTotal + ' 人') : undefined">
        共 {{ isLive && liveUsersTotal > users.length ? liveUsersTotal + ' 人 · 当前显示 ' + users.length : users.length }} 人
      </span>
      <span v-if="isLive && pill !== 'deleted'" class="mk-status__meta" :title="`管理员 ${adminCount} · 近 7 天活跃 ${activeToday}${registrationEnabled !== null ? ' · 注册' + (registrationEnabled ? '开放' : '关闭') : ''}。活跃按最后登录时间计，近 7 天登录过即计入（含管理员 / 测试账号）。平台总览的「近 7 天活跃学习者」按当日发起教学会话去重，两数统计方式不同`">
        近 7 天登录活跃 {{ activeToday }}
      </span>
      <span class="mk-status__actions">
        <button type="button" class="mk-status__action mk-status__action--primary" @click="openCreate">新建用户</button>
      </span>
    </div>
    <!-- KPI 带（2026-12-09 用户「用户账户上方加一个 KPI 面板，按 admin 标准设计」）：
         与执行日志 / 审计日志 / 健康中心同构（AdminKpiStrip + MkKpi 四卡）。
         四卡 = 四个可点即筛的档位，与卡头「视图」下拉同谓词、同分母（liveUsers 加载窗口，
         上限 1000）；账号总数取后端 total，被窗口截断时数值行注记「已载 N」。
         口径（含测试 / 审计账号，不含虚拟学习者）随「账号总数」卡 title 提供，不占屏。
         「已删除」是独立后端分页数据源，切过去时这四张卡描述的仍是活跃账号，口径会串——
         故该视图下整条 KPI 带不渲染，已删除读数只留在下拉选项里。 -->
    <AdminKpiStrip v-if="isLive && !isDeletedView" label="用户账号概览" :busy="liveLoading && !users.length">
      <MkKpi
        label="账号总数"
        :value="kpiDisplay(liveUsersTotal || users.length)"
        :value-note="totalTruncatedNote"
        :title="totalKpiTitle"
        :clickable="isFiltered"
        @click="clearFilters"
      />
      <MkKpi
        clickable
        label="管理员"
        :value="kpiDisplay(adminCount)"
        :title="adminKpiTitle"
        :tone="loadFailed ? 'muted' : ''"
        :class="{ 'ul-kpi--on': pill === 'admin' }"
        :aria-pressed="pill === 'admin'"
        @click="togglePill('admin')"
      />
      <MkKpi
        clickable
        label="近 7 天活跃"
        :value="kpiDisplay(activeToday)"
        :value-note="loadFailed ? '' : ' · 按登录'"
        :title="activeKpiTitle"
        :tone="loadFailed ? 'muted' : ''"
        :class="{ 'ul-kpi--on': pill === 'online' }"
        :aria-pressed="pill === 'online'"
        @click="togglePill('online')"
      />
      <MkKpi
        clickable
        label="从未登录"
        :value="kpiDisplay(neverLoginCount)"
        :title="neverKpiTitle"
        :tone="loadFailed ? 'muted' : neverLoginCount ? 'warn' : ''"
        :class="{ 'ul-kpi--on': pill === 'never' }"
        :aria-pressed="pill === 'never'"
        @click="togglePill('never')"
      />
    </AdminKpiStrip>

    <div class="mk-card mk-card--fill">
      <div class="mk-card__head">
        <div class="mk-filter">
          <!-- 列表卡头统一语法（2026-10-05 教学组六页同一槽位序）：
               左 = 快筛 chips；右 = 搜索 → 页级动作 → 列 → 筛选(仅有次级筛选时) → 计数 meta(仅说独有事实时)。
               计数判例（2026-10-11 用户拍板全站统一）：筛选 pill 一律显命中数，唯「全部」不显
               （总数单源=分页器「共 N 条」）——取代旧「KPI 孪生 pill 不显数」判例，忽隐忽现的计数消失。
               本页无次级筛选（口径开关在页头），「筛选」弹层随之退役——搜索回到行内；
               「N / N 人」meta 维持不渲染（与分页器复读）。
               2026-10-17 用户走查「清除筛选没啥意义」：本页先不出；2026-10-27 用户
               「清除筛选我也不太想要」后全站退役——各维度自己复位（下拉选回「全部」、
               chip 再点取消、搜索框 ✕），空态里的「清除筛选 / 显示全部」CTA 保留。 -->
          <MkPillSelect
            v-model="pill"
            label="视图"
            aria-label="按用户视图筛选"
            :options="ulViewOptions"
            :active="pill !== 'all'"
          />
        </div>
        <!-- 批量条（2026-12-09 多分辨率走查）：原先固定在视口底部悬浮，1024/1440/1920 实测
             与分页器重叠 ~15000px²（分页按钮被压住）。与虚拟学习者页同款改为内联档——
             勾选 ≥1 行时在卡头原筛选栏位置原地展开，不再和分页器抢同一条水平线。 -->
        <div v-if="isLive && selected.length" class="mk-batchbar mk-batchbar--inline">
          <!-- 审核 #13（2026-10-06）：手动跨页勾选时批量条如实标注未显示页行数，
               否则「已选 304 人」在只看得见 15 行的屏上会被读成「全在眼前」
               （2026-10-11 起表头全选只管当前页，跨页集合只能来自手动逐个勾） -->
          <span class="mk-batchbar__count">已选 {{ selected.length }} 项<template v-if="selectedOffPage">（含未显示页 {{ selectedOffPage }} 行）</template></span>
          <button type="button" class="mk-link mk-batchbar__cancel" @click="selected = []">取消选择</button>
          <span class="mk-batchbar__sep" aria-hidden="true"></span>
          <button type="button" class="mk-batchbar__btn" :disabled="batchBusy || !selected.length" @click="exportSelected">导出 CSV</button>
          <span class="mk-batchbar__sep" aria-hidden="true"></span>
          <button type="button" class="mk-batchbar__danger" :disabled="batchBusy || !selected.length" @click="batchDelete">
            {{ batchBusy ? '删除中…' : '删除' }}
          </button>
        </div>
        <div v-else class="mk-card__head-right">
          <!-- 搜索槽位统一（2026-10-15 用户拍板全站列表页）：搜索移到右组首位 -->
          <MkFilterSearch v-model="keyword" placeholder="搜索用户名 / 邮箱 / ID" />
          <!-- 2026-11-08 用户走查（图1「已选 0 人 空弹条 / 操作列空白」）：
               ① 删掉卡头「批量操作 / 退出批量」按钮——勾选列 ☐ 现在常驻，无需切换模式；
               ② 选中 ≥1 行时底部命令栏才挂出（已选 0 时彻底隐藏），见下方 .mk-batchbar 的 v-if；
               ③ 右侧「操作」列任何状态下都常驻渲染（不再在批量模式下整列变空白）。 -->
          <MkCols
            :col-defs="ulColDefs"
            storage-key="wf_users_hidden_cols_v6"
            :default-hidden="['created']"
            v-model:hidden="hiddenCols"
          />
          <!-- 卡头不再留「近 7 天活跃 N」读数（2026-12-09）：该读数原先挂在这里，只因它藏在
               「视图」下拉选项里、收起时看不见；现在页级 KPI 带给出同一谓词的常驻读数（且可点即筛），
               同屏两处同一数字属重复入口，撤掉卡头这枚。 -->
        </div>
      </div>

      <!-- 刷新失败但仍有旧行：显式标旧，避免把上一页名单当成当前结果 -->
      <div v-if="!isDeletedView && liveFailures.users && users.length" class="mk-alert mk-alert--row" role="alert">
        <span class="mk-alert__msg">用户列表刷新失败，以下为上次结果</span>
        <button type="button" class="mk-alert__btn" :disabled="liveLoading" @click="retryLoad">{{ liveLoading ? '重试中…' : '重试' }}</button>
      </div>
      <AdminSkeletonTable v-if="(liveLoading && !users.length) || (deletedLoading && !users.length)" :cols="7" flat />
      <MkEmptyState
        v-else-if="isDeletedView && deletedFailed"
        min
        tone="error"
        title="已删除账号加载失败"
        action-text="重试"
        :action-busy="deletedLoading"
        @action="loadDeletedUsers"
      />
      <MkEmptyState
        v-else-if="loadFailed"
        min
        tone="error"
        title="数据加载失败"
        action-text="重试"
        @action="retryLoad"
      />
      <div v-else-if="filtered.length" class="mk-table-scroll ul-tablewrap" :class="{ 'ul-scroll--batch': selected.length > 0 }">
        <p class="ul-swipe-hint" aria-hidden="true">左右滑动查看全部列（操作已固定在右侧）</p>
        <!-- 固定列宽（2026-10-22）：fixed + 逐列表头宽度，翻页不跳动；窄屏列宽/操作列吸右见 users-mobile.css -->
        <table class="mk-table mk-table--click mk-table--nowrap mk-table--fixed ul-table">
          <thead>
            <tr>
              <th v-if="isLive && showCol('check')" scope="col" class="u-c-check">
                <input type="checkbox" aria-label="全选当前页" :indeterminate="headerIndeterminate" :checked="allChecked" @change="toggleAll" />
              </th>
              <th
                scope="col"
                class="mk-th--sortable u-c-user"
                :aria-sort="userSortState('user')"
                @click="toggleUserSort('user')"
              ><button type="button" class="mk-th__btn" @click.stop="toggleUserSort('user')">用户<span class="mk-th__caret" aria-hidden="true"></span></button></th>
              <th v-if="showCol('email')" scope="col" class="u-c-email">邮箱</th>
              <th v-if="showCol('role')" scope="col" class="u-c-role">角色</th>
              <th
                v-if="showCol('paths')"
                scope="col"
                class="mk-th--right mk-th--sortable u-c-paths"
                :aria-sort="userSortState('paths')"
                @click="toggleUserSort('paths')"
              ><button type="button" class="mk-th__btn" title="路径数 / 课堂数（条 / 节）" @click.stop="toggleUserSort('paths')">路径 / 课堂<span class="mk-th__caret" aria-hidden="true"></span></button></th>
              <th
                v-if="showCol('created')"
                scope="col"
                class="mk-th--sortable u-c-created"
                :aria-sort="userSortState('created')"
                @click="toggleUserSort('created')"
              ><button type="button" class="mk-th__btn" @click.stop="toggleUserSort('created')">注册时间<span class="mk-th__caret" aria-hidden="true"></span></button></th>
              <th
                v-if="showCol('lastlogin')"
                scope="col"
                class="mk-th--sortable u-c-lastlogin"
                :aria-sort="userSortState('lastlogin')"
                @click="toggleUserSort('lastlogin')"
              ><button type="button" class="mk-th__btn" @click.stop="toggleUserSort('lastlogin')">最后登录<span class="mk-th__caret" aria-hidden="true"></span></button></th>
              <th scope="col" class="mk-th--right mk-c-act">操作</th>
            </tr>
          </thead>
        <tbody>
          <!-- 行点击进用户详情；键盘等价：tabindex + Enter 触发（对齐 gc-row/oc-row 判例），
               行内控件已 stopPropagation，聚焦自身即可回车，不产生双份焦点停靠 -->
          <!-- 口径透传：测试视角下点虚拟/测试账号，详情接口需按全量口径查询，否则 404（与行点击/详情钮同参） -->
          <tr v-for="u in paged" :key="u.id" class="ul-row" :class="{ 'ul-row--deleted': u.deleted }" tabindex="0" @click="openSubPage('user', u.id)" @keydown.enter="($event.target === $event.currentTarget) && openSubPage('user', u.id)">
            <td v-if="isLive && showCol('check')" @click.stop><input v-model="selected" type="checkbox" :value="u.id" :disabled="u.deleted || isNonRealAccount(u) || isSelf(u)" :title="checkTitle(u)" :aria-label="`选择 ${userName(u)}`" @click.stop /></td>
            <td>
              <div class="ul-user">
                <MkCellAvatar :name="userName(u)" :tone="avaTone(u)" />
                <div class="mk-cell-main">
                  <!-- 2026-11-09 审计 A：徽章此前挂在 .ul-tags（margin-left:auto），被
                       justify-content 推到列右缘，与姓名之间隔着一整段空白，「当前账号」读作
                       一个孤立的浮标。现改为姓名行内紧跟一枚徽章（名字 → 徽章，6px 间隙），
                       身份备注与姓名同读一句；副行（等级）结构不变。 -->
                  <div class="ul-nameline">
                    <!-- 2026-11-11（困惑测试 #13）：姓名是详情入口却零反馈；复用全站 mk-user-link
                         原语（常态正文加粗、hover 变蓝），不整列染蓝。 -->
                    <button
                      type="button"
                      class="mk-user-link ul-nameline__link"
                      :title="`${userName(u)}（打开用户详情）`"
                      @click.stop="openSubPage('user', u.id)"
                    >{{ userName(u) }}</button>
                    <span v-if="u.deleted" class="mk-badge mk-badge--sm mk-badge--deleted" :title="u.deletedAt ? `删除于 ${u.deletedAt}` : undefined">已删除</span>
                    <!-- 2026-10-21 用户拍板「测试只是备注」：不做视角，也不用筛选，行内一枚备注即可 -->
                    <span
                      v-else-if="isNonRealAccount(u) && !isVirtualAccount(u)"
                      class="mk-badge mk-badge--sm mk-badge--test"
                    >测试</span>
                    <!-- 自己那一行（2026-10-19 用户走查「这不就重复了吗」）：原文案「当前管理员」
                         与身份列的「管理员」徽章读作同一个角色标签，实际标的是「这一行是你正在用的
                         账号」（该行 ⋯ 菜单刻意不给「删除」） -->
                    <span
                      v-else-if="isSelf(u)"
                      class="mk-badge mk-badge--sm mk-badge--self"
                    >当前账号</span>
                  </div>
                  <!-- 原型 celluser meta 模式：等级（成长值细节进悬停；2026-12-16 管理端 X 口径统一改称成长值）。
                       2026-10-23 走查：路径条数不再在副行复述——同一读数已在「路径 / 课堂」列
                       给全且可排序，副行只说等级。
                       等级词汇单点（learner-profile.ts）：统一「L2 · 进阶」并存格式 -->
                  <span
                    class="mk-cell-sub"
                    :title="u.admin ? '管理员账号' : (u.xp === 0 ? '尚无成长值' : `${u.xp} 成长值 · 距 L${levelFromXp(u.xp) + 1} 还需 ${xpToNext(u.xp)}`)"
                  >{{ u.admin ? '管理账号' : levelBadgeZh(u.xp, u.currentLevel) }}</span>
                </div>
              </div>
            </td>
            <td v-if="showCol('email')">
              <span class="ul-email" :title="u.email">{{ u.email }}</span>
            </td>
            <td v-if="showCol('role')"><span class="mk-badge" :class="u.admin ? 'mk-badge--info' : 'mk-badge--muted'">{{ u.admin ? '管理员' : '用户' }}</span></td>
            <td v-if="showCol('paths')" class="mk-num">
              <!-- 原型列语言：数字列就是 mono 文本，不加自造可视化（双段条退役）。
                   P2：0 值统一 mk-na 弱化（此前只有会话 0 弱化，路径 0 却实心黑，双标） -->
              <!-- 2026-11-11（困惑测试 #14）：裸「1/6」要回读表头才知道是路径/课堂，量词随读数走。 -->
              <span class="ul-ps" :title="`路径 ${u.paths} 条 · 课堂 ${u.sessions} 节`"><b :class="{ 'mk-na': !u.paths }">{{ u.paths }}</b><i class="ul-ps__unit">条</i><i>/</i><b :class="{ 'mk-na': !u.sessions }">{{ u.sessions }}</b><i class="ul-ps__unit">节</i></span>
            </td>
            <td v-if="showCol('created')"><span :class="u.createdAt === '从未' ? 'mk-na' : ''" :title="fmtAbsolute(u.createdAtRaw)">{{ u.createdAt }}</span></td>
            <td v-if="showCol('lastlogin')"><span :class="u.lastLogin === '从未' ? 'mk-na' : ''" :title="fmtAbsolute(u.lastLoginRaw)">{{ u.lastLogin }}</span></td>
            <td>
              <!-- 2026-11-08 用户走查：操作列任何状态下都渲染（不再在批量模式下整列变空白）。
                   勾选列与行内动作并排是管理台表格常态，优先保证列不为空、表头有「操作」二字下方有内容。 -->
              <div class="mk-actions">
                <!-- 行点击进详情，操作列留给这页唯一的处置动作：编辑（改昵称 / 邮箱 / 角色、重置密码）。
                     已删除行不给编辑（账号不可登录，先恢复再改），恢复直接露出来——
                     此前只在「⋯」里，已删除视图整列只有一个省略号（2026-11-02 评审）。 -->
                <button v-if="!u.deleted" type="button" class="mk-link" @click.stop="openEdit(u)">编辑</button>
                <button v-else-if="isLive" type="button" class="mk-link" :disabled="u.busy" @click.stop="menuRestore(u)">恢复</button>
                <!-- 删除直接露在行内（2026-11-10 用户「三个点没必要单独做一个删除」）：
                     ⋯ 里只有这一项，却要多一次点击、且让每行多出一个入口；改成与「编辑」并排的红字链接。
                     当前账号仍保留这颗按钮（同一列只有自己少一个动作会被读成缺漏），置灰并写明原因。 -->
                <button
                  v-if="isLive && !u.deleted"
                  type="button"
                  class="mk-link mk-link--danger"
                  :disabled="isSelf(u) || u.busy"
                  :title="isSelf(u) ? '当前登录的账号不能删除自己' : undefined"
                  @click.stop="menuDelete(u)"
                >删除</button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
      </div>

      <!-- 整页空态（筛选无匹配 / 无账号 / 无已删除账号）：min 吃掉卡内剩余高度并居中 -->
      <MkEmptyState
        v-else
        min
        :title="isDeletedView ? '暂无已删除账号' : isFiltered ? '当前筛选无用户' : '暂无账号'"
        :description="isDeletedView
          ? '回收站里没有账号。删除的用户会留在这里，可随时恢复。'
          : isFiltered
            ? '当前视图或搜索条件下没有账号，可切换视图或清空搜索。'
            : '还没有账号。可新建用户，或在「系统设置 → 访问与安全」里开放自助注册。'"
        :action-text="isDeletedView || isFiltered ? '显示全部用户' : '新建用户'"
        @action="isDeletedView || isFiltered ? clearFilters() : openCreate()"
      />
      <!-- 客户端分页（P2：37 行长表单页直排 → mk-pagination 统一分页器，15-30-50-100 条/页）。
           已删除视图走后端分页（getDeletedUsers 支持 page/limit），total 用后端真总数。 -->
      <Pagination
        v-if="isDeletedView ? deletedTotal > 0 : filtered.length"
        v-model:page="page"
        v-model:pageSize="pageSize"
        :total="isDeletedView ? deletedTotal : filtered.length"
        :showTotal="true"
        unit="个账号"
      />
    </div>

    <!-- 底部命令栏已上移到卡头内联档（2026-12-09 多分辨率走查），此处不再渲染 -->

    <UserFormDialog v-model:open="dialogOpen" :user="dialogUser" @saved="onSaved" />
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { openSubPage, intent, isLive } from './store'
import { liveUsers, liveDeleteUser, liveUsersTotal, refreshLiveUsers, timeAgo, errMsg, registrationEnabled, liveLoading, liveFailures, loadLiveData } from './live'
import { askConfirm, doneConfirm, failConfirm } from './useConfirm'
import AdminSkeletonTable from './SkeletonTable.vue'
import Pagination from './Pagination.vue'
import AdminKpiStrip from '@/components/admin/AdminKpiStrip.vue'
import MkKpi from '@/components/mk/MkKpi.vue'
import MkFilterSearch from '@/components/mk/MkFilterSearch.vue'
import MkPillSelect from '@/components/mk/MkPillSelect.vue'
import { useTableSort } from './useTableSort'
import { localStorageSafe, sessionStorageSafe, STORAGE_KEYS } from '@/utils/storage'
import MkCols from '@/components/mk/MkCols.vue'
import MkCellAvatar from '@/components/mk/MkCellAvatar.vue'
import { displayNameOf } from '@/components/mk/avatarName'
import MkEmptyState from '@/components/mk/MkEmptyState.vue'
import UserFormDialog, { type EditableUser } from './UserFormDialog.vue'
import { adminAuthApi, adminUsersApi, getDeletedUsers, restoreUser } from '@/api/adminApi'
import { useIsNarrow } from './useIsNarrow'
import './users-mobile.css'
import { toast } from '@/utils/toast'
import { isRealAccountUser, isVirtualLearnerAccount, levelFromXp, levelBadgeZh, useListQueryState } from './learner-profile'

/* ---- 行级设计派生（2026-09-26）：身份 chip 色 / 升级进度 / 登录新鲜度 ---- */
type UlUserLite = { deleted?: boolean; isVirtualLearner?: boolean; isTestAccount?: boolean; name?: string; email?: string; id?: string; xp?: number }
function avaTone(u: UlUserLite): 'default' | 'virtual' | 'test' | 'muted' {
  if (u.deleted) return 'muted'
  // 身份判据单点（learner-profile.ts）：payload 标记 ∪ 命名约定，与 KPI / 构成带同口径
  if (isRealAccountUser(u)) return 'default'
  return isVirtualLearnerAccount(u) ? 'virtual' : 'test'
}
/** 昵称与头像共用同一清洗/降级结果（avatarName.ts）：乱码字符剔除后空 → 邮箱前缀 → 「用」 */
function userName(u: UlUserLite): string {
  return displayNameOf(u.name, u.email)
}
/** 升级进度：等级公式 floor(sqrt(xp/100))+1 → 当前级下限 100·(n-1)²，下一级门槛 100·n² */
function xpProgress(xp: number): { pct: number; toNext: number } {
  const n = levelFromXp(xp)
  const floor = 100 * (n - 1) * (n - 1)
  const ceil = 100 * n * n
  const pct = Math.min(Math.max(Math.round(((xp - floor) / Math.max(ceil - floor, 1)) * 100), 0), 100)
  return { pct, toNext: Math.max(ceil - xp, 0) }
}
function xpToNext(xp: number): number {
  return xpProgress(xp).toNext
}

/** 嵌入模式：作为「用户账号」页渲染（仅去掉外层壳，状态条/列表/弹窗保留）。
    2026-10-04：学习状态 tab 拆出独立页 /admin/learner-state，本组件只剩账号管理单视图 */
withDefaults(defineProps<{ embedded?: boolean }>(), { embedded: false })

/* 当前登录管理员（保护自己不被降级/删除）。
   仅按 id 匹配：昵称/邮箱可能与他人重合（真有昵称叫 admin 的用户会被误判为自己，
   从而无法降级/删除）；读不到 storage 时 id 置空，改用 /admin-auth/me 补一次——
   cookie 会话仍有效但本地 storage 被清掉时（隐私模式、手工清缓存、换标签页登录），
   只认 storage 会让自己的「删除」重新变可点。宁可不保护也不误伤真实用户。 */
function storedAdminId(): string {
  const raw = localStorageSafe.getItem(STORAGE_KEYS.ADMIN_USER) || sessionStorageSafe.getItem(STORAGE_KEYS.ADMIN_USER)
  if (!raw) return ''
  try {
    return String(JSON.parse(raw).id || '')
  } catch {
    return ''
  }
}
const currentAdminId = ref(storedAdminId())
onMounted(async () => {
  if (currentAdminId.value) return
  try {
    const res = await adminAuthApi.getMe()
    currentAdminId.value = String(res.data?.data?.id || '')
  } catch {
    // 取不到身份时保持空：不误禁他人，后端仍会拒绝「删除自己」
  }
})
const isSelf = (u: UserRow) => !!currentAdminId.value && u.id === currentAdminId.value
/** 勾选框禁用原因（2026-11-11）：禁用态此前只有「点不动」，没有一句为什么。
    已删 / 虚拟 / 测试 / 当前账号四类原因分开写，行内悬停即可自证。 */
function checkTitle(u: UserRow): string {
  if (u.deleted) return '已删除账号不参与批量操作；恢复后可勾选'
  if (isSelf(u)) return '当前登录的账号不能加入批量操作'
  if (isNonRealAccount(u)) return isVirtualAccount(u) ? '虚拟学习者不参与批量操作' : '测试账号不参与批量操作'
  return `选择 ${userName(u)}`
}
/** 相对时间列（注册 / 最后登录）的 title：绝对时间按全站 YYYY-MM-DD HH:mm */
function fmtAbsolute(iso?: string | null): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}
/** 虚拟学习者 / 测试账号判定与真实域口径全部走 learner-profile.ts 单点：
    此前这里直接用命名约定正则，漏掉卡库/预置库造出的虚拟学习者（vl-*@cards.local、
    builtin_*@preset.local —— payload 标了 isVirtualLearner=true）——含测试档下这类行既进
    「普通用户」筛选、又能勾选进批量删除/导出（F1-1）。标记优先、正则兜底的口径见该文件。 */
const isVirtualAccount = isVirtualLearnerAccount
/** 非真实账号（虚拟学习者 ∪ 测试/审计）：不参与管理员提升与批量删除（无意义且有风险） */
const isNonRealAccount = (u: UserRow) => !isRealAccountUser(u)

interface UserRow {
  id: string
  name: string
  email: string
  admin: boolean
  online: boolean
  /** 测试/审计备注标记（后端按 isTestAccountUser 判定，行内展示「测试」） */
  isVirtualLearner?: boolean
  isTestAccount?: boolean
  createdAt: string
  lastLogin: string
  /** 原始时间戳（ISO），仅供客户端排序；显示文案见 createdAt / lastLogin */
  createdAtRaw?: string
  lastLoginRaw?: string | null
  paths: number
  sessions: number
  /** 学习态摘要：XP 与等级（等级由 xp 按权威公式推导，L1-L5） */
  xp: number
  currentLevel: string
  /** Phase 2：已软删账号（灰色标记 + 行菜单只保留「恢复」） */
  deleted?: boolean
  deletedAt?: string
  busy?: boolean
}

/** Phase 2：已删除筛选 pill 的独立数据源（后端 status=deleted，与活跃列表隔离）。
    走服务端分页：getDeletedUsers 支持 page / limit / search，超出一页的账号也能翻到。 */
const deletedUsers = ref<UserRow[]>([])
const deletedLoading = ref(false)
const deletedTotal = ref(0)
/** 已删除视图独立的失败态：不能借用活跃用户域的 loadFailed */
const deletedFailed = ref(false)
const isDeletedView = computed(() => pill.value === 'deleted')

function mapDeletedRow(u: Record<string, unknown>): UserRow {
  return {
    id: String(u.id),
    /* 入库即清洗（2026-10-24）：表格、排序、CSV、删除/恢复确认、编辑表单共用同一份
       可渲染昵称，避免头像已降级而弹窗仍显示乱码。 */
    name: displayNameOf(u.name, u.email),
    email: String(u.email || ''),
    admin: !!u.isAdmin,
    online: false,
    createdAt: timeAgo(String(u.createdAt || '')),
    lastLogin: timeAgo(u.lastLoginAt as string | null),
    createdAtRaw: u.createdAt ? String(u.createdAt) : undefined,
    lastLoginRaw: (u.lastLoginAt as string | null) || null,
    paths: Number((u._count as Record<string, number>)?.learning_paths || 0),
    sessions: Number((u._count as Record<string, number>)?.teaching_sessions || 0),
    xp: Number(u.xp || 0),
    currentLevel: String(u.currentLevel || ''),
    deleted: true,
    deletedAt: (u.deletedAt as string) || undefined
  }
}

async function loadDeletedUsers() {
  deletedLoading.value = true
  deletedFailed.value = false
  try {
    const res = await getDeletedUsers({
      page: page.value,
      limit: pageSize.value,
      search: keyword.value.trim() || undefined
    })
    const body = res.data?.data ?? res.data ?? {}
    const items = body.users || body.items || []
    deletedUsers.value = items.map(mapDeletedRow)
    deletedTotal.value = Number(body.pagination?.total ?? items.length)
  } catch {
    // 失败不静默：置空列表会让「已删除」pill 看起来像"没有已删用户"，误导管理员
    deletedUsers.value = []
    deletedTotal.value = 0
    deletedFailed.value = true
  } finally {
    deletedLoading.value = false
  }
}

/** 近 7 天活跃（2026-10-11 与宿主 KPI「近 7 天活跃」同窗同词；原 30 分钟窗口恒 0 无区分度） */
const recentLogin = (t: string | null) => !!t && Date.now() - new Date(t).getTime() < 7 * 86400000
/** 近 7 日新增：createdAt 在 7 天内 */
const isNewIn7d = (u: { createdAt: string }) =>
  !!u.createdAt && Date.now() - new Date(u.createdAt).getTime() < 7 * 86400000

const pill = ref('all')
const keyword = ref('')
/** 客户端分页（P2：替代「加载更多」——统一 mk-pagination 页码器）：
    live 列表全量在客户端，筛选后按页切片；已删除视图把 page/pageSize 下发给后端。 */
const page = ref(1)
const pageSize = ref(15)

const users = computed<UserRow[]>(() => {
  if (isDeletedView.value) return deletedUsers.value
  return liveUsers.value.map((u) => ({
    id: u.id,
    name: displayNameOf(u.name, u.email),
    email: u.email,
    admin: u.isAdmin,
    online: recentLogin(u.lastLoginAt),
    isVirtualLearner: u.isVirtualLearner,
    isTestAccount: u.isTestAccount,
    createdAt: timeAgo(u.createdAt),
    lastLogin: timeAgo(u.lastLoginAt),
    createdAtRaw: u.createdAt || undefined,
    lastLoginRaw: u.lastLoginAt || null,
    paths: u.paths,
    sessions: u.sessions,
    xp: u.xp,
    currentLevel: u.currentLevel
  }))
})

/* 视角开关已退役（2026-10-21 用户拍板「没有测试，测试只是备注」）：
   列表 = 全部非虚拟账号；测试/审计账号照常列出，行内以「测试」备注标识。 */

/* D3 表格增强：列显隐（公共组件 MkCols 接管：菜单 + localStorage 持久化；列可隐藏，用户/操作列固定）。
   2026-11-08 用户走查：勾选列 ☐ 改为**默认常驻**（不再需要「批量操作」按钮进入选择态），
   「注册时间」仍默认隐藏（列菜单可恢复）。存储键升 v6：v5 存下的隐藏集含 check，
   不升版新默认对已访问过的浏览器不生效。页面不私设 v-model 初值——否则 localStorage 已存在时会被双源钉死。 */
const ulColDefs = [
  { key: 'check', label: '选择框（批量操作）' },
  { key: 'email', label: '邮箱' },
  { key: 'role', label: '角色' },
  { key: 'paths', label: '路径（条）/ 课堂（节）' },
  { key: 'created', label: '注册时间' },
  { key: 'lastlogin', label: '最后登录' },
] as const
const hiddenCols = ref<Set<string>>(new Set())

/* 移动端隐藏勾选 / 时间 / 角色：角色并入用户行（管理员行副行已写「管理账号」），避免 390 下角色列被吸右操作列切成半截表头；
   邮箱 / 路径留横滚区（见 users-mobile.css）；中屏（≤1320）再收起「邮箱 / 注册时间」——优先保行内操作可达 */
const isNarrow = useIsNarrow()
const isMedium = useIsNarrow(1320)
const MOBILE_HIDDEN_COLS = new Set(['check', 'created', 'lastlogin', 'role'])
const MEDIUM_HIDDEN_COLS = new Set(['created', 'email'])
const showCol = (key: string) =>
  !hiddenCols.value.has(key) &&
  !(isMedium.value && MEDIUM_HIDDEN_COLS.has(key)) &&
  !(isNarrow.value && MOBILE_HIDDEN_COLS.has(key))

/** 勾选列 ☐ 常驻（2026-11-08 用户走查）：无需「批量操作」模式切换，选中 ≥1 行即弹出底部命令栏，
   取消选择即收起。勾选列显隐由「列」菜单控制（不再默认隐藏）。 */


/** live 用户域拉取失败（且列表为空）→ 错误态；空态只在真正无数据时展示 */
const loadFailed = computed(
  () => !isDeletedView.value && isLive.value && !liveLoading.value && !!(liveFailures.value.users || liveFailures.value.spans) && !liveUsers.value.length
)
function retryLoad() {
  void loadLiveData()
}
/* 宿主刷新联动（用户账号宿主「刷新」按钮 → 重拉 live 用户域） */
/** 外部深链落视图（平台总览「用户活跃」卡 → ?pill=online）：只接受既有档位，未知值忽略 */
function setPill(next: string) {
  const allowed = new Set(['all', 'admin', 'user', 'online', 'new7d', 'never', 'deleted'])
  if (allowed.has(next)) pill.value = next
}
defineExpose({ refresh: () => { void loadLiveData() }, openCreate, setPill })
/* 筛选 pill（角色 / 活跃 / 新增 / 从未登录 / 生命周期；已去掉原「全部角色」下拉，避免与「管理员」pill 语义冲突）。
   计数取自全量 liveUsers（统一判例：除「全部」外一律显命中数）；
   「已删除」为独立数据源（后端分页），切过去才拉取，计数取后端真总数。 */
const pills = computed<Array<{ id: string; label: string; count: number | string | null; title?: string }>>(() => {
  const active = liveUsers.value
  /* 列表即全部非虚拟账号（后端已排除虚拟学习者），计数与筛选同一谓词、无第二套分母。 */
  return [
    { id: 'all', label: '全部', count: active.length },
    { id: 'admin', label: '管理员', count: active.filter((u) => u.isAdmin).length },
    { id: 'user', label: '普通用户', count: active.filter((u) => !u.isAdmin).length },
    { id: 'online', label: '近 7 天活跃', count: active.filter((u) => recentLogin(u.lastLoginAt)).length },
    { id: 'new7d', label: '近 7 日新增', count: active.filter(isNewIn7d).length },
    { id: 'never', label: '从未登录', count: active.filter((u) => !u.lastLoginAt).length },
    { id: 'deleted', label: '已删除', count: deletedTotal.value || null }
  ]
})

/** 卡头「视图」下拉：角色 / 活跃 / 新增 / 生命周期合成一维（与 KPI 同源同计数） */
const ulViewOptions = computed(() => [
  { value: 'all', label: '全部用户' },
  ...pills.value
    .filter((p) => p.id !== 'all')
    .map((p) => ({
      value: p.id,
      label: p.count != null ? `${p.label}（${p.count}）` : p.label,
      /* 2026-11-11（困惑测试 #12）：与总览图表同名不同量法，选项上给口径。 */
      hint: p.id === 'online' ? '按最后登录时间，近 7 天登录过即计入（含管理员 / 测试账号）' : undefined
    }))
])

/* Phase 2：「已删除」是后端分页的独立数据源，取数时机见文件末的 watch（需排在「筛选回第 1 页」之后）。 */

/* 新建 / 编辑用户：表单与校验住 UserFormDialog（详情页「账号与许可」卡头打开同一份） */
const dialogOpen = ref(false)
const dialogUser = ref<EditableUser | null>(null)

/** 行内处置动作（删除 / 恢复）：不再经 ⋯ 菜单，直接执行 */
function menuDelete(u: UserRow) {
  void removeUser(u)
}
function menuRestore(u: UserRow) {
  void restoreUserRow(u)
}

/* intent 快捷动作：直达并打开新建弹窗 */
watch(
  () => intent.quickAction,
  (a) => {
    if (a === 'create-user') {
      intent.quickAction = ''
      openCreate()
    }
  },
  { immediate: true }
)

function openCreate() {
  dialogUser.value = null
  dialogOpen.value = true
}

function openEdit(u: UserRow) {
  dialogUser.value = { id: u.id, name: u.name, email: u.email, admin: u.admin }
  dialogOpen.value = true
}

function onSaved(payload: { mode: 'create' } | { mode: 'edit'; id: string; name: string; email: string; admin: boolean }) {
  if (payload.mode === 'create') {
    // 新建后无条件回第 1 页：否则停在第 3 页时新账号不在眼前，会被读成「没建成」
    pill.value = 'all'
    page.value = 1
    return
  }
  const target = liveUsers.value.find((x) => x.id === payload.id)
  if (target) {
    target.name = payload.name
    target.email = payload.email
    target.isAdmin = payload.admin
  }
}

/* 批量删除（测试/虚拟账号不参与勾选与提交，参照行菜单过滤逻辑） */
const selected = ref<string[]>([])
const batchBusy = ref(false)
/* 表头全选 = 当前页全选（2026-10-11 用户拍板：跨页全量勾选对批量删除这类动作太易误伤）。
   再点一次只清当前页；跨页仍可手动逐个勾（selected 保留），批量条据此标注未显示页行数。 */
/** 当前账号 / 虚拟 / 测试账号不参与批量操作（2026-11-02 评审：自己这一行也能勾进批量删除，
    界面上没有任何置灰提示；2026-11-30：测试账号此前虽不可勾选，却仍被表头全选算作「已全选」，
    出现「6 行只勾 4 行、表头还是 ✓」的观感冲突）。 */
const pageSelectable = computed(() => paged.value.filter((u) => !isNonRealAccount(u) && !u.deleted && !isSelf(u)))
/* 表头勾选态按「当前页所有可见行」判断：只要还有不可勾选的行未被选中，就只能是半选。
   不能只看 pageSelectable——那会把「测试/自己/已删除」行当成不存在，让全选框骗过眼睛。 */
const allChecked = computed(() => paged.value.length > 0 && paged.value.every((u) => selected.value.includes(u.id)))
const headerIndeterminate = computed(() => !allChecked.value && paged.value.some((u) => selected.value.includes(u.id)))
/** 审核 #13（2026-10-06）：已选中但不在当前页的条数——手动跨页勾选时，
    批量条据此如实标注「含未显示页 N 行」 */
const selectedOffPage = computed(() => {
  const onPage = new Set(paged.value.map((u) => u.id))
  return selected.value.filter((id) => !onPage.has(id)).length
})

function toggleAll() {
  const pageIds = pageSelectable.value.map((u) => u.id)
  const allOn = pageIds.length > 0 && pageIds.every((id) => selected.value.includes(id))
  if (allOn) {
    const drop = new Set(pageIds)
    selected.value = selected.value.filter((id) => !drop.has(id))
  } else {
    selected.value = [...new Set([...selected.value, ...pageIds])]
  }
}

async function batchDelete() {
  const ids = selected.value.filter((id) => {
    const u = users.value.find((x) => x.id === id)
    return u ? !isNonRealAccount(u) : false
  })
  if (!ids.length || batchBusy.value) return
  /* 选中 1 个也走批量入口：「批量删除 1 个」读起来像后台作业，改成单数口径 */
  const single = ids.length === 1
  const ok = await askConfirm({
    title: single ? '删除用户' : '批量删除用户',
    message: `确认${single ? '删除该用户' : `批量删除 ${ids.length} 个用户`}？删除后用户将无法登录，历史数据保留，需要恢复时到「视图 → 已删除」里找回。`,
    confirmText: single ? '删除该用户' : `删除 ${ids.length} 个用户`,
    busy: true
  })
  if (!ok) return
  batchBusy.value = true
  try {
    await adminUsersApi.batchDeleteUsers([...ids])
    const removed = new Set(ids)
    liveUsers.value = liveUsers.value.filter((u) => !removed.has(u.id))
    toast.success(`已删除 ${ids.length} 个用户`)
    selected.value = []
    doneConfirm()
  } catch (e) {
    toast.error(`批量删除失败：${errMsg(e)}`)
    failConfirm()
  } finally {
    batchBusy.value = false
  }
}

/** 导出选中用户为 CSV（P1：批量操作标配，导出当前选中；含虚拟/测试标记） */
function exportSelected() {
  const rows = selected.value
    .map((id) => users.value.find((u) => u.id === id))
    .filter((u): u is UserRow => !!u)
  if (!rows.length) return
  const esc = (v: unknown) => {
    let s = String(v ?? '')
    // 防公式注入（CSV）：昵称等用户可控字段以 = + - @ 开头时会被 Excel/WPS 当公式执行，前缀 ' 强制按文本呈现
    if (/^[=+\-@]/.test(s)) s = `'${s}`
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  const header = ['姓名', '邮箱', '角色', '等级/成长值', '路径（条）/课堂（节）', '注册时间', '最后登录', '类型']
  const lines = rows.map((u) =>
    [
      esc(u.name),
      esc(u.email),
      u.admin ? '管理员' : '用户',
      `${levelBadgeZh(u.xp, u.currentLevel)} / ${u.xp}`,
      `${u.paths} 条 / ${u.sessions} 节`,
      esc(u.createdAt || ''),
      esc(u.lastLogin || ''),
      u.deleted ? '已删除' : isVirtualAccount(u) ? '虚拟学习者' : isNonRealAccount(u) ? '测试' : '普通',
    ].join(',')
  )
  const csv = '\uFEFF' + [header.join(','), ...lines].join('\r\n')
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = `wenflow-users-${new Date().toISOString().slice(0, 10)}.csv`
  a.click()
  URL.revokeObjectURL(a.href)
  toast.success(`已导出 ${rows.length} 个用户`)
}

async function removeUser(u: UserRow) {
  const ok = await askConfirm({
    title: '删除用户',
    /* 邮箱独占一行（2026-11-01 外部评审）：和账号名挤在一句里时，确认框宽度不够，
       长邮箱会在连字符处被折断成两行，读起来像两个地址。 */
    message: `确认删除用户「${u.name}」？\n邮箱：${u.email}\n删除后用户将无法登录，历史数据保留，需要恢复时到「视图 → 已删除」里找回。`,
    confirmText: '删除',
    busy: true
  })
  if (!ok) return
  u.busy = true
  try {
    await liveDeleteUser(u.id)
    /* 删除是可逆的软删：toast 顺带给出找回路径——否则「可在后台恢复」只是一句空承诺
       （2026-11-01 外部评审二轮：删完找不到回收站入口） */
    toast.success(`「${u.name}」已删除，可在「视图 → 已删除」恢复`)
    doneConfirm()
  } catch (e) {
    toast.error(`删除失败：${errMsg(e)}`)
    failConfirm()
  } finally {
    u.busy = false
  }
}

/** Phase 2：恢复已软删用户（身份保留策略下无需查重，后端直接清空 deletedAt/deletedBy） */
async function restoreUserRow(u: UserRow) {
  const ok = await askConfirm({
    title: '恢复用户',
    message: `确认恢复用户「${u.name}」？\n邮箱：${u.email}\n恢复后该用户可重新登录，历史数据原样保留。`,
    confirmText: '恢复',
    danger: false
  })
  if (!ok) return
  u.busy = true
  try {
    await restoreUser(u.id)
    toast.success(`「${u.name}」已恢复`)
    // 已删列表是后端分页的一页：本地摘行会让 total 与页码对不上，恢复后按当前页重取
    await loadDeletedUsers()
    // 审核 #10（2026-10-06）：恢复必须同步 live 用户域，否则切回「全部」看不到刚恢复的用户
    // （切回 all 不重拉 live 域）——与 liveDeleteUser 的对称清理成对；重拉失败不静默
    if (isLive.value) {
      await refreshLiveUsers().catch(() => {
        toast.error('用户已恢复，但列表刷新失败，请手动刷新')
      })
    }
  } catch (e) {
    toast.error(`恢复失败：${errMsg(e)}`)
  } finally {
    u.busy = false
  }
}

const adminCount = computed(() => users.value.filter((u) => u.admin).length)
const activeToday = computed(() => users.value.filter((u) => u.online).length)
/** 「从未登录」：active 域里 lastLoginAt 为空的账号（与下拉选项同一谓词；已删除视图另算，不进本带） */
const neverLoginCount = computed(() => liveUsers.value.filter((u) => !u.lastLoginAt).length)

/* ---- 页级 KPI 带（2026-12-09）----
   形制与执行日志 / 审计日志同构（AdminKpiStrip + 四张 MkKpi），语言与本组其他页一致：
   读数只放标签 + 数字，口径说明挂 title（2026-11-01 全站判例：卡内不许有解释文字）。 */
/** 读数格式化：千分位；NaN / 空值显「—」（加载失败与「真的 0」必须分得开） */
function kpiNum(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(Number(n))) return '—'
  return Number(n).toLocaleString('zh-CN')
}
/** 卡面读数：加载失败 / 首载未完成显「—」而不是 0（学习状态页同一判例：
    不让「没人」与「没读到」同版面）。已有的旧值在刷新失败时保留（行内告警另外提示是旧结果）。 */
function kpiDisplay(n: number | null | undefined): string {
  if (loadFailed.value || (liveLoading.value && !liveUsers.value.length)) return '—'
  return kpiNum(n)
}
/** 账号总数被「全量加载上限」截断时的数值行注记（未截断时不给注记：多数页面没有副行） */
const totalTruncatedNote = computed(() =>
  liveUsersTotal.value > liveUsers.value.length ? `已载 ${liveUsers.value.length.toLocaleString('zh-CN')}` : ''
)
const totalKpiTitle = computed(() => {
  const total = liveUsersTotal.value || users.value.length
  const shown = liveUsers.value.length
  const scope = '含测试 / 审计账号（行内标「测试」），不含虚拟学习者。平台总览的「总用户」只算真实账号'
  return total > shown
    ? `全部非虚拟账号 ${total} 个，已载 ${shown} 个（达全量加载上限，读数与下拉计数都基于已载窗口）。${scope}`
    : `全部非虚拟账号 ${total} 个。${scope}`
})
const adminKpiTitle = computed(
  () => `角色为管理员的账号 ${adminCount.value} 个（含测试 / 审计管理员）`
)
/** 近 7 天活跃：与下拉选项、学习者详情「活跃」同谓词（按最后登录时间，近 7 天登录过即计入，含管理员 / 测试账号）。
 *  与平台总览「近 7 天活跃学习者」不是同一个数：那边按当日发起教学会话的真实账号去重。 */
const activeKpiTitle = computed(
  () => `按最后登录时间，近 7 天登录过即计入，共 ${activeToday.value} 个（含管理员 / 测试账号）。平台总览的「近 7 天活跃学习者」按当日发起教学会话的真实账号去重，两数统计方式不同`
)
const neverKpiTitle = computed(
  () => `从未登录过的账号 ${neverLoginCount.value} 个（注册后一直没有登录，多为批量导入或测试残留）`
)
/** KPI 卡 = 筛选入口（与学习状态 / 教学会话 / 技能同一判例）：点开该档，再点同一张卡取消 */
function togglePill(id: string) {
  pill.value = pill.value === id ? 'all' : id
}

/* 客户端排序：数据全量在客户端（live 全量拉取）→ 排序诚实。
   默认保持服务端顺序（注册时间倒序）；点表头切换，状态 localStorage 记忆。 */
const {
  toggle: toggleUserSort, sortState: userSortState, sortRows: sortUserRows,
  sortKey: userSortKey, sortDir: userSortDir
} = useTableSort<UserRow>({
  accessors: {
    user: (u) => u.name || u.email,
    level: (u) => u.xp,
    paths: (u) => u.paths,
    created: (u) => (u.createdAtRaw ? new Date(u.createdAtRaw).getTime() : null),
    lastlogin: (u) => (u.lastLoginRaw ? new Date(u.lastLoginRaw).getTime() : null)
  },
  storageKey: 'wf_users_sort'
})

const filtered = computed(() => {
  /* 已删除视图：一页由后端给出（page/limit/search），本页只排这一页 */
  if (isDeletedView.value) return sortUserRows(users.value)
  return sortUserRows(users.value.filter((u) => {
    /* 2026-10-21：列表已是全部非虚拟账号，角色/活跃 pill 只看该轴本身，不再叠加身份域
       （否则计数含测试账号、筛选又把它滤掉，同屏两套分母）。 */
    if (pill.value === 'admin' && !u.admin) return false
    if (pill.value === 'user' && u.admin) return false
    if (pill.value === 'online' && !u.online) return false
    if (pill.value === 'new7d' && !(u.createdAtRaw && isNewIn7d({ createdAt: u.createdAtRaw }))) return false
    if (pill.value === 'never' && u.lastLoginRaw) return false
    const q = keyword.value.trim().toLowerCase()
    if (q && !`${u.name} ${u.email} ${u.id}`.toLowerCase().includes(q)) return false
    return true
  }))
})

/* 筛选 / 页码 ↔ URL query（F1-2）：进用户详情时本组件被卸载，返回（面包屑 / 浏览器后退）
   后按 URL 还原搜索词、pill 与页码，深链 / 刷新同样还原。组合式单点在 learner-profile.ts。
   必须在下方「筛选变化回第 1 页」的 watch 之前调用：URL 落位要发生在监听建立之前，
   否则挂载时还原出来的筛选会被当成用户改筛选、把还原的页码打回 1。 */
useListQueryState({
  pill,
  keyword,
  page,
  pageSize,
  allowedPills: ['all', 'admin', 'user', 'online', 'new7d', 'never', 'deleted']
})

const paged = computed(() => {
  if (isDeletedView.value) return filtered.value
  const start = (page.value - 1) * pageSize.value
  return filtered.value.slice(start, start + pageSize.value)
})
/* 筛选变化回第 1 页：监听筛选输入而非 filtered 结果（TeachingSessions 判例）——数据域
   首载 / 重拉（含测试切换、详情返回）也会让 filtered 重算，监听结果会把还原的页码打回 1。
   数据缩水导致的越界页码由 Pagination 自带的收敛 watch 处理。 */
watch([pill, keyword, userSortKey, userSortDir], () => {
  page.value = 1
})
/* 已删除视图：pill 切换 / 翻页 / 改每页条数 / 改搜索词都要回后端取（后端分页），
   与 live 视图的客户端切片是两条路。immediate：深链或返回还原到 ?pill=deleted 时，
   pill 在挂载前就已是 deleted，非立即的 watch 等不到这次变化。
   flush: 'post' 让「筛选变化回第 1 页」先落位，一次切换只打一次请求。 */
watch([pill, page, pageSize, keyword], () => {
  if (isDeletedView.value && isLive.value) void loadDeletedUsers()
}, { immediate: true, flush: 'post' })
watch(filtered, () => {
  // 选中集合同步收敛：切 pill / 改搜索后，屏幕上已看不到的行仍留在 selected 里，
  // 批量条却报「已选 N 人」——此时批量删除会删掉不可见的行、导出会静默少导。
  if (!selected.value.length) return
  const visible = new Set(filtered.value.map((u) => u.id))
  const next = selected.value.filter((id) => visible.has(id))
  if (next.length !== selected.value.length) selected.value = next
})

const isFiltered = computed(() => pill.value !== 'all' || !!keyword.value.trim())
function clearFilters() {
  pill.value = 'all'
  keyword.value = ''
}
</script>

<style scoped>
/* 嵌入模式（宿主 People 页 flex 列内）：占满剩余高度，表格区内滚（对齐 oc-embedded 先例）。
   2026-10-14 走查（「这个组件到底部的高度和其他页不一样」）：嵌入分支的根同时挂着
   .mk-page--fill，于是它把**页面**的底部呼吸位又加了一遍——宿主 .pp-host 已给过 16px，
   卡片离底边就成了 32px（实测 1560 视口：People 32 / 学习状态·目标对话·学习路径·教学会话均 16）。
   这层不是页面、只是宿主页内的填充容器，故清掉它的底部内边距；.mk-page--fill 的 flex 列与 gap
   保留（卡片靠它们撑开）。 */
.u-embedded { flex: 1; min-height: 0; overflow: hidden; padding-bottom: 0; }
/* 窄屏：嵌入根不再占剩余高度，随内容增高，滚动手柄交给 People 页（2026-10-21 全 admin 走查） */
@media (max-width: 900px) {
  .u-embedded { flex: none; height: auto; overflow: visible; }
}
/* 可点 KPI 的选中态（2026-12-09）：只改描边，不做位移——与 .lc-kpi--on / .ts-kpi--on /
   .al-kpi--on / .gc-kpi--on 同一判例（全站可点即筛的卡共用一个激活语言） */
.ul-kpi--on { border-color: var(--mk-blue); }
/* 路径/课堂数字列（原型列语言：mono 文本） */
.ul-ps { font-variant-numeric: tabular-nums; }.ul-ps b { font-weight: 600; }
.ul-ps i { font-style: normal; color: var(--mk-faint); margin: 0 2px; }
/* 量词（2026-11-11 困惑测试 #14）：比数字小一档，跟在读数后就地可读 */
.ul-ps .ul-ps__unit { font-size: var(--mk-fs-micro); margin: 0 1px; }
/* 筛选弹层外壳（.mk-adv*）已提升为共享原语：见 styles/mk-primitives.css */
/* 视图页签随学习状态拆页退役（2026-10-04，单视图不再需要 .tabs） */
.ul-row { cursor: pointer; }
/* 表格滚动区底部留白 + 渐隐遮罩（2026-11-09 审计 B，与 LearnerCenter .lc-tablewrap /
   TeachingSessions .ts-table-scroll 同款）：mk-card--fill 固定卡高，最后一行副行
   （「L1 · 入门」）此前被表格底边腰斩。留白 16px 大于遮罩渐隐区 12px，
   渐隐只落在空白区，不裁任何字形；内部滚动保留。遮罩色走 --mk-ink token（无硬编码色）。 */
.ul-tablewrap {
  padding-bottom: 16px;
  -webkit-mask-image: linear-gradient(to bottom, var(--mk-ink) 0, var(--mk-ink) calc(100% - 12px), transparent 100%);
  mask-image: linear-gradient(to bottom, var(--mk-ink) 0, var(--mk-ink) calc(100% - 12px), transparent 100%);
}
/* 横向滚动提示（2026-12-03 多分辨率走查 P2-4）：本表自带底部渐隐，会盖掉 .mk-table-scroll 的
   右缘提示层；这里叠成两层并取交集（mask 多层默认是并集，不取交集就都没有渐隐）。
   右缘那层的位置动画与本页关键帧同名绑定，两层各走各的位置。 */
@supports (animation-timeline: scroll()) {
  .ul-tablewrap {
    -webkit-mask-image:
      linear-gradient(to bottom, var(--mk-ink) 0, var(--mk-ink) calc(100% - 12px), transparent 100%),
      linear-gradient(to right, black calc(100% - 36px), transparent);
    -webkit-mask-composite: source-in;
    mask-image:
      linear-gradient(to bottom, var(--mk-ink) 0, var(--mk-ink) calc(100% - 12px), transparent 100%),
      linear-gradient(to right, black calc(100% - 36px), transparent);
    mask-composite: intersect;
    -webkit-mask-size: 100% 100%, calc(100% + 36px) 100%;
    mask-size: 100% 100%, calc(100% + 36px) 100%;
    animation-name: ul-scroll-hint;
  }
  @keyframes ul-scroll-hint {
    from {
      -webkit-mask-position: 0 0, -36px 0;
      mask-position: 0 0, -36px 0;
    }
  }
}
/* 批量模式下给表格留出浮条的高度（2026-11-02 评审：吸底浮条压穿最后一行，
   把「管理员」标签和表格底边一起盖住） */
.ul-scroll--batch { padding-bottom: 56px; }
/* 键盘可达（对齐 gc-row/oc-row 判例）：行可聚焦，焦点态描边提示当前位置 */
.ul-row:focus-visible { outline: 2px solid var(--mk-blue); outline-offset: -2px; }
/* 已删除行（审核 #8，2026-10-06）：整行 opacity 0.62 会把行内文字压到 AA 之下
   （姓名 4.28 / 已删除徽章 2.99 / 次级行 2.45，正文需 4.5:1）。撤整行透明度，
   降色改元素级：主名/副行降一档到 --mk-muted（同底实测 5.07:1），
   保留 saturate(0.2) 表达「已删除」的灰化语义。 */
.ul-row--deleted { filter: saturate(0.2); }
.ul-row--deleted .mk-cell-main strong { color: var(--mk-muted); }
.ul-row--deleted .mk-cell-sub { color: var(--mk-muted); }

/* ===== 行级设计（2026-09-26）：身份 chip / 等级色阶+升级条 / 登录新鲜度 ===== */
/* 固定列宽（2026-10-22 用户「翻页不同页码时候，列宽怎么还在变呢」）：用户/邮箱两列在
   auto 布局下按当页最长文本分宽，翻页跳动；fixed 后按表头宽度定死，余量按权重摊开。 */
.u-c-check { width: 36px; }
.u-c-user { width: 220px; }
/* 2026-11-01 外部评审（二轮）：邮箱是账号的唯一识别符，却是第一个被截断的列
   （ui-review-demo-…@example.in 尾巴被吃），而「操作」列只有两颗按钮却吃掉 400px。
   邮箱加宽 + 给操作列定宽，余量不再全落到最右列。 */
.u-c-email { width: 280px; }
.u-c-role { width: 96px; }
/* 390 档 fixed 表按比例摊薄列宽，「路径 / 课堂」+ 右缘 caret（绝对定位 -12px）会贴到内衬里；
   112 = 文字 75 + 左右内衬 32 + 余量，窄屏保整词与箭头。
   表头只留「路径 / 课堂」（2026-12-03 多分辨率走查 P1-4）：量词「（条 / 节）」每个单元格
   读数后已经就地写着（「1 条 / 1 节」），表头再复述一遍要 170px，平板竖屏 768 下列被摊薄后
   硬裁成「路径 / 课堂（条 / ⌐」并撞上「最后登录」；口径收进 title。 */
.u-c-paths { width: 112px; min-width: 112px; }
.u-c-created { width: 100px; }
.u-c-lastlogin { width: 100px; }
.ul-user { display: flex; align-items: center; gap: 9px; min-width: 0; }
.ul-user .mk-cell-main { min-width: 0; flex: 1; }
/* 姓名行（2026-11-09 审计 A）：姓名 + 身份徽章同行，徽章紧跟文字右侧 4px。
   此前徽章在 .ul-tags（margin-left:auto）被推到列右缘，与姓名之间空出整段间隙。
   strong 的 max-width 截断（.mk-cell-main strong）不变，徽章 flex:none 不被压扁。 */
.ul-nameline { display: flex; align-items: center; gap: var(--wf-space-1); min-width: 0; }
.ul-nameline strong { min-width: 0; }
/* 姓名入口（2026-11-11 困惑测试 #13）：常态正文加粗，悬停才上蓝——不整列染蓝 */
.ul-nameline__link { padding: 2px 0; margin-block: -2px; border: 0; background: none; font: inherit; font-weight: 700; color: inherit; cursor: pointer; text-align: left; min-width: 0; }
.ul-nameline__link:hover { color: var(--mk-blue-text); text-decoration: underline; }
.ul-nameline .mk-badge { flex: none; }
/* 触控热区（2026-12-03 多分辨率走查 P2-3）：姓名入口在手机 / 平板上只有 23px 高，手指点不中。
   触控档纵向补内边距到 39px（仓库触控地板：任何可点元素不低于 36），负外边距抵消增量，
   文字位置与行高不变。内边距必须与负外边距成对写在这条基础规则后面：上面的 padding: 0
   会压掉同特异性的全局规则，只剩负外边距时盒子比内容矮、姓名上移压住行线。 */
@media (hover: none), (pointer: coarse), (max-width: 1024px) {
  .ul-nameline__link {
    padding-block: var(--mk-space-2);
    margin-block: calc(-1 * var(--mk-space-2));
  }
}

/* 邮箱列（原型独立邮箱列，sub 字级弱于姓名）。
   原型 .tbl 是自动布局：列宽随内容，超长邮箱用 max-width 截断兜底
   （生产昵称/邮箱是 40+ 字符的机名形态，不设上限会独吃列宽）。
   上限 230→320（2026-10-03）：列实际分到 392px，而 36 字邮箱自然宽 248px——
   230 的旧上限比内容还窄 18px，宽列里照样出省略号（浏览器巡检实锤）。 */
.ul-email {
  display: block; min-width: 0; max-width: 320px;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  font-size: var(--mk-fs-micro); color: var(--mk-muted);
}
/* 4K 档（2026-12-13 Batch 3）：字号抬到 17px 后 320px 上限装不下 36 字邮箱，
   整列 15 行里 14 行出省略号；列实际宽 780，上限同步放到 440。 */
@media (min-width: 3400px) {
  .ul-email { max-width: 440px; }
}
.ul-user .mk-cell-main strong {
  display: block; max-width: var(--mk-cell-main-max);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
/* 原型 .tbl td：nowrap（长内容由上面的 max-width 兜底，不换行撑行高）。
   2026-10-05 CM6：收敛为全局修饰类 .mk-table--nowrap（表元素已挂该 class）。 */

@media (min-width: 2000px) {
  .ul-nameline { gap: var(--wf-space-1); }
}
@media (min-width: 2800px) {
  .ul-nameline { gap: 7px; }
}

/* ================= 暗色模式（D1）：用户页局部覆写 ================= */
html[data-theme='dark'] {
  /* 等级 chip 色阶已 token 化（2026-09-26），暗色随 --mk-* 翻转，无需覆写 */
  /* 表格行内复选框：暗色下自定义外观（原生 checkbox 边框过亮） */
  .mk-table input[type='checkbox'] {
    appearance: none;
    width: 14px;
    height: 14px;
    border: 1.5px solid var(--mk-card-line);
    border-radius: var(--wf-radius-xs);
    background: transparent;
    cursor: pointer;
    vertical-align: middle;
    position: relative;
    flex-shrink: 0;
  }
  .mk-table input[type='checkbox']:checked {
    background: var(--mk-blue);
    border-color: var(--mk-blue);
  }
  .mk-table input[type='checkbox']:checked::after {
    content: '';
    position: absolute;
    left: 4px;
    top: 1px;
    width: 4px;
    height: 8px;
    border: solid var(--mk-on-fill);
    border-width: 0 2px 2px 0;
    transform: rotate(45deg);
  }
  /* 上面的 appearance:none 把原生 checkbox 的 :disabled 灰化一起剥掉了，已删除行 /
     虚拟测试账号的勾选框与可选行长得一模一样（「不能勾」只剩点不动这一条线索）。
     补回弱化 + 禁止光标。亮色不设这条：亮色没覆写外观，原生 disabled 样式还在。 */
  .mk-table input[type='checkbox']:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }
}
</style>
