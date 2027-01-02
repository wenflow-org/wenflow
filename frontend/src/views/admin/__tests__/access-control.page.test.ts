/**
 * 访问与安全页（2026-11-29 从「网络与安全」扩为三块）。
 *
 *  ① 用户注册限制：自助注册开关 + 单 IP 每日配额（保存即生效，不随底部保存策略提交）；
 *  ② 管理后台访问范围（入站）：谁能打开管理后台；
 *  ③ 服务端出站访问：后端主动请求能到达哪些内网地址。
 *
 * 入站曾在 2026-11-11 从界面撤除（避免 Web 自锁），2026-11-29 恢复并加防锁死护栏；
 * 注册设置 2026-11-11 曾迁到「用户账号」，2026-11-29 随访问口径一起收回本页。
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import AccessControl from '../AccessControl.vue';
import { liveApiConfig, liveFailures, registrationEnabled, registerIpQuotaEnabled, registerIpDailyQuota } from '../live';
import { dataSource } from '../store';

const { updateNetworkPolicyMock, askConfirmMock } = vi.hoisted(() => ({
  updateNetworkPolicyMock: vi.fn(),
  askConfirmMock: vi.fn(async (_opts: { title?: string; message?: string; confirmText?: string }) => true),
}));

vi.mock('../useConfirm', () => ({ askConfirm: askConfirmMock }));

vi.mock('@/api/auth', () => ({
  authAPI: {
    getRegistrationStatus: vi.fn(async () => ({ registrationEnabled: true, temporaryUnavailable: false })),
  },
}));

function apiObject(custom?: Record<string, unknown>): Record<string, unknown> {
  return new Proxy(custom || ({} as Record<string, unknown>), {
    get: (_t, prop) => {
      if (typeof prop !== 'string' || prop === 'then') return undefined;
      if (custom && prop in custom) return (custom as Record<string, unknown>)[prop];
      return vi.fn(async () => ({ data: {} }));
    },
  });
}

vi.mock('@/api/adminApi', () => ({
  adminApiConfigApi: apiObject({ updateNetworkPolicy: updateNetworkPolicyMock }),
  adminPlatformSettingsApi: apiObject(),
  adminAuthApi: apiObject(),
  adminSkillsApi: apiObject(),
  adminMcpApi: apiObject(),
  adminGlossaryApi: apiObject(),
  adminAnnouncementsApi: apiObject(),
  adminAuditApi: apiObject(),
  adminFieldRoutingsApi: apiObject(),
  adminPromptWorkbenchApi: apiObject(),
  adminFeedbackApi: apiObject(),
  adminGoalConversationsApi: apiObject(),
  adminRuntimeDefinitionsApi: apiObject(),
  adminPromptOpsApi: apiObject(),
  adminHealthCenterApi: apiObject(),
  adminVirtualLearnersApi: apiObject(),
  adminSessionsApi: apiObject(),
  adminSkillWorkbenchApi: apiObject(),
  adminAgentPromptsApi: apiObject(),
  adminTeachingSessionsApi: apiObject(),
  adminUsersApi: apiObject(),
  adminDashboardApi: apiObject(),
  adminLearnerModelsApi: apiObject(),
  adminAgentsApi: apiObject(),
  adminAgentTopologyApi: apiObject(),
  adminAchievementsApi: apiObject(),
  adminLearningContentApi: apiObject(),
  adminDevtoolsApi: apiObject(),
  adminApi: apiObject(),
  adminAxios: apiObject(),
  clearAdminSession: vi.fn(),
  markAdminSession: vi.fn(),
  hasAdminSession: vi.fn(() => true),
  getUserIncludingDeleted: vi.fn(async () => ({ data: {} })),
  getDeletedUsers: vi.fn(async () => ({ data: {} })),
  restoreUser: vi.fn(async () => ({ data: {} })),
}));

function seedConfig(overrides: Record<string, unknown> = {}) {
  liveApiConfig.value = {
    apiUrl: 'https://api.example.com/v1',
    apiKeyConfigured: true,
    availableModels: ['model-a'],
    defaultModel: 'model-a',
    defaultReasoningModel: 'model-a',
    defaultThinkingMode: 'default',
    defaultReasoningEffort: 'default',
    connectionStatus: 'connected',
    lastCheckedAt: '2026-08-13T09:00:00.000Z',
    networkPolicy: {
      adminAccessMode: 'private',
      adminAllowedIps: ['203.0.113.10'],
      allowPrivateNetwork: true,
      privateNetworkHosts: [],
    },
    ...overrides,
  } as never;
}

async function mountPage() {
  dataSource.value = 'live';
  const wrapper = mount(AccessControl);
  await flushPromises();
  await nextTick();
  await flushPromises();
  return wrapper;
}

function saveButton(w: Awaited<ReturnType<typeof mountPage>>) {
  return w.find('.ac-foot button');
}

describe('访问与安全（注册 / 入站 / 出站）', () => {
  beforeEach(() => {
    updateNetworkPolicyMock.mockReset();
    updateNetworkPolicyMock.mockResolvedValue({ data: { data: {} } });
    askConfirmMock.mockReset();
    askConfirmMock.mockResolvedValue(true);
    liveFailures.value = {};
    registrationEnabled.value = true;
    registerIpQuotaEnabled.value = false;
    registerIpDailyQuota.value = 5;
    seedConfig();
  });

  it('页头只有页名 + 常驻「保存策略」；网络策略与注册限制拆成两张卡', async () => {
    const w = await mountPage();
    expect(w.find('.mk-pagehead__title').text()).toBe('访问与安全');
    expect(w.find('.mk-pagehead__sub').exists()).toBe(false);
    expect(saveButton(w).text()).toBe('保存策略');

    expect(w.findAll('.mk-card__title').map((n) => n.text())).toEqual(['网络访问策略', '用户注册限制']);
    expect(w.findAll('.acl-grid > .mk-card')).toHaveLength(2);
    expect(w.text()).toContain('谁可以打开管理后台')
    expect(w.text()).toContain('平台可以连接哪些外部服务');
    // 当前来源挂在入站标题右侧，不再用补丁小字说明生效方式
    expect(w.find('.ac-current').text()).toContain('当前来源');
    expect(w.text()).not.toContain('保存后立即生效');
    expect(w.text()).not.toContain('新账号入口 · 开关即时生效');
    expect(w.text()).not.toContain('出站 · 只约束后端主动请求');
    expect(w.text()).not.toContain('管理后台访问控制');
    expect(w.text()).toContain('仅本机');
    // 注册两块就地渲染（不是弹层入口）
    expect(w.findAll('.rs-row')).toHaveLength(2);
    expect(w.find('[role="switch"][aria-label="新用户注册"]').exists()).toBe(true);
    expect(w.findAll('.ac-opts')).toHaveLength(2);
    expect(w.findAll('.ac-opts')[0].findAll('.ac-opt')).toHaveLength(3);
    expect(w.findAll('.ac-opts')[1].findAll('.ac-opt')).toHaveLength(3);
    w.unmount();
  });

  it('卡头不再复读入站/出站生效档，只在有改动时显示「未保存」', async () => {
    const w = await mountPage();
    const right = () => w.find('.mk-card__head .mk-card__head-right');
    expect(right().text()).toBe('');
    expect(right().find('.mk-badge').exists()).toBe(false);

    const deny = w.findAll('.ac-opt').find((r) => r.text().includes('仅限公共互联网'))!;
    await deny.trigger('click');
    await nextTick();
    expect(right().text()).toContain('未保存');
    w.unmount();
  });

  it('出站三档用场景说法：每张卡自带「这一档意味着什么」', async () => {
    const w = await mountPage();
    const opts = w.findAll('.ac-opts')[1].findAll('.ac-opt');
    expect(opts.map((o) => o.find('.ac-opt__head b').text())).toEqual([
      '允许内网与本地服务', '仅白名单', '仅限公共互联网',
    ]);
    expect(opts.map((o) => o.find('.ac-opt__desc').text())).toEqual([
      '可连接局域网 / 本机的模型与知识库',
      '公网照常，内网只放行清单里的 Host / IP',
      '禁止向内网 / 本机发请求，公网照常',
    ]);
    expect(w.findAll('.ac-risk')).toHaveLength(0);
    w.unmount();
  });

  it('脏值只在卡头徽章说一次：卡尾只有主操作', async () => {
    const w = await mountPage();
    await w.findAll('.ac-opt').find((o) => o.text().includes('仅限公共互联网'))!.trigger('click');
    await nextTick();
    expect(w.find('.mk-card__head .mk-card__head-right').text()).toContain('未保存');
    expect(w.findAll('.ac-foot > *')).toHaveLength(1);
    expect(w.find('.ac-foot').text()).toBe('保存策略');
    w.unmount();
  });

  it('radio 契约：选中项 aria-checked=true，只有它可 Tab 进入', async () => {
    const w = await mountPage();
    const radios = w.findAll('.ac-opts')[1].findAll('.ac-opt');
    const checked = radios.filter((r) => r.attributes('aria-checked') === 'true');
    expect(checked).toHaveLength(1);
    expect(checked[0].text()).toContain('允许内网与本地服务');
    expect(radios.map((r) => r.attributes('tabindex'))).toEqual(['0', '-1', '-1']);
    w.unmount();
  });

  it('仅限公共互联网：可直接保存；整域提交时回传入站现值，不悄悄改部署层限制', async () => {
    const w = await mountPage();
    expect(saveButton(w).attributes('disabled')).toBeDefined();

    await w.findAll('.ac-opt').find((o) => o.text().includes('仅限公共互联网'))!.trigger('click');
    await nextTick();
    expect(saveButton(w).attributes('disabled')).toBeUndefined();
    await saveButton(w).trigger('click');
    await flushPromises();

    expect(updateNetworkPolicyMock).toHaveBeenCalledWith(expect.objectContaining({
      allowPrivateNetwork: false,
      privateNetworkHosts: [],
      // 入站字段不在本页编辑，但协议是整域提交：必须原样回传服务端现值
      adminAccessMode: 'private',
      adminAllowedIps: ['203.0.113.10'],
    }));
    w.unmount();
  });

  it('公网开放：隐藏额外放行 IP 输入并提示该档不校验；确认框不承诺 IP 白名单，注明生产会拒绝', async () => {
    const w = await mountPage();
    const anyOpt = w.findAll('.ac-opt').find((o) => o.text().includes('公网开放'))!
    expect(anyOpt.find('.ac-opt__desc').text()).toContain('不校验额外放行 IP')
    await anyOpt.trigger('click');
    await nextTick();

    expect(w.find('.ac-ip-toggle').exists()).toBe(false)
    expect(w.find('.ac-subfield').exists()).toBe(false)
    expect(w.text()).toContain('此档不校验「额外放行 IP」')
    expect(w.text()).toContain('生产环境不可用')

    await saveButton(w).trigger('click');
    await flushPromises();
    expect(askConfirmMock).toHaveBeenCalledTimes(1)
    const msg = String((askConfirmMock.mock.calls[0]?.[0] as { message?: string })?.message ?? '')
    expect(msg).toContain('任意来源开放')
    expect(msg).toContain('不校验额外放行 IP')
    expect(msg).toContain('生产环境会拒绝此档')
    expect(updateNetworkPolicyMock).toHaveBeenCalledWith(expect.objectContaining({
      adminAccessMode: 'any',
    }));
    w.unmount();
  });

  it('仅白名单 + 名单为空：禁用保存，并指路「仅限公共互联网」', async () => {
    const w = await mountPage();
    await w.findAll('.ac-opt').find((b) => b.text().includes('仅白名单'))!.trigger('click');
    await nextTick();
    expect(w.text()).toContain('要禁止内网访问，请直接选「仅限公共互联网」');
    expect(saveButton(w).attributes('disabled')).toBeDefined();

    await w.findAll('.ac-textarea')[1].setValue('192.168.1.20');
    await nextTick();
    expect(saveButton(w).attributes('disabled')).toBeUndefined();
    w.unmount();
  });

  it('仅白名单 + 填了清单：保存为不放行全部 + 白名单', async () => {
    const w = await mountPage();
    await w.findAll('.ac-opt').find((b) => b.text().includes('仅白名单'))!.trigger('click');
    await nextTick();
    await w.findAll('.ac-textarea')[1].setValue('192.168.1.20');
    await nextTick();
    await saveButton(w).trigger('click');
    await flushPromises();
    expect(updateNetworkPolicyMock).toHaveBeenCalledWith(expect.objectContaining({
      allowPrivateNetwork: false,
      privateNetworkHosts: ['192.168.1.20'],
    }));
    w.unmount();
  });

  it('读取失败：显式提示「为空不代表未配置」，不把空表单当已配置', async () => {
    liveApiConfig.value = null;
    liveFailures.value = { apiConfig: 'boom' };
    const w = await mountPage();
    expect(w.text()).toContain('网络策略读取失败');
    expect(w.text()).toContain('重试');
    w.unmount();
  });

  it('嵌入系统设置：不出页头，两张卡自带标题，根节点接管页签面板滚动', async () => {
    const w = mount(AccessControl, { props: { embedded: true } });
    await flushPromises();
    await nextTick();
    expect(w.find('.mk-pagehead').exists()).toBe(false);
    expect(w.classes()).toContain('acl-host--embedded');
    expect(w.findAll('.mk-card__title').map((n) => n.text())).toEqual(['网络访问策略', '用户注册限制']);
    expect(w.find('.ac-foot button').text()).toBe('保存策略');
    expect(w.find('.ac-foot button').attributes('disabled')).toBeDefined();
    w.unmount();
  });
});


