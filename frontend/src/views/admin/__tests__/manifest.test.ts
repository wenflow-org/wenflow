/**
 * Admin 页面注册表完整性（J P0 核心）：
 * manifest.ts（侧栏场景清单）每项都必须有 AdminConsole 注册组件，
 * 且注册表不得残留 manifest 之外的孤儿组件——防止「加菜单忘注册 / 删页面留死组件」。
 */
import { describe, expect, it } from 'vitest';
import { ADMIN_SCENES } from '../manifest';
import { SCENE_COMPONENTS, DETAIL_COMPONENTS } from '../admin-shell/scenes';

describe('AdminConsole 页面注册表', () => {
  it('manifest 每项都有对应注册组件', () => {
    for (const scene of ADMIN_SCENES) {
      expect(
        SCENE_COMPONENTS[scene.id],
        `manifest 场景「${scene.id}」（${scene.label}）缺少注册组件`
      ).toBeDefined();
    }
  });

  it('注册表不残留 manifest 之外的孤儿组件', () => {
    const manifestIds = new Set(ADMIN_SCENES.map((s) => s.id));
    // HIDDEN_SCENE_IDS：有意不在侧栏展示的隐藏场景（深链直达），豁免孤儿检查。
    // skill-workbench = Skill 工作台（PromptWorkbench），历史设计为深链访问的二级页面。
    const HIDDEN_SCENE_IDS = new Set(['skill-workbench']);
    for (const id of Object.keys(SCENE_COMPONENTS)) {
      if (HIDDEN_SCENE_IDS.has(id)) continue;
      expect(manifestIds.has(id), `注册表含孤儿组件「${id}」（manifest 无此场景）`).toBe(true);
    }
  });

  it('manifest 场景 id 唯一、label 非空、分组非空', () => {
    const seen = new Set<string>();
    for (const scene of ADMIN_SCENES) {
      expect(seen.has(scene.id), `场景 id 重复：${scene.id}`).toBe(false);
      seen.add(scene.id);
      expect(scene.label.trim().length, `「${scene.id}」label 为空`).toBeGreaterThan(0);
      expect(scene.group.trim().length, `「${scene.id}」group 为空`).toBeGreaterThan(0);
      expect(scene.glyph.length, `「${scene.id}」glyph 为空`).toBeGreaterThan(0);
    }
  });

  it('导航（2026-12-03 频率重排；2026-12-17 运维工具收进系统设置；2026-12-22 答案暴露日志并入执行日志）：5 分组 + 2 个置顶入口，18 个可见场景与目标 IA 一致', () => {
    // 隐藏场景（hidden: true，如运营术语表）不占侧栏席位：由顶栏帮助按钮跳转，单独断言
    // 2026-12-03：运营中心置顶；用户账号归入系统与安全。2026-12-06 插件页签下线。
    const visible = ADMIN_SCENES.filter((s) => !s.hidden);
    expect(ADMIN_SCENES).toHaveLength(19);
    expect(visible).toHaveLength(18);
    // 分组顺序即侧栏渲染顺序（总览两项 pinned，但仍计入分组集合）
    const groups = visible.map((s) => s.group);
    expect([...new Set(groups)]).toEqual(['总览', '学习业务', '仿真评测', '引擎编排', '观测排查', '系统与安全']);
    const byGroup: Record<string, string[]> = {};
    for (const s of visible) (byGroup[s.group] ||= []).push(s.id);
    expect(byGroup).toEqual({
      // 平台总览 + 运营中心：看全局 → 处理待办
      总览: ['overview', 'ops-hub'],
      // 按学习流程；账号管理归系统与安全，不混进学习流程
      学习业务: ['goal-conversations', 'learning-paths', 'teaching-sessions', 'learner-state', 'memory-review'],
      // 输入（卡库）→ 运行（虚拟学习者）→ 产出（评审报告）
      '仿真评测': ['virtual-learner-cards', 'virtual-learners', 'session-audit'],
      引擎编排: ['orchestrator', 'skills'],
      // 先结论（健康）再下钻（执行日志 / 成本）；答案暴露日志 2026-12-22 并入执行日志页签
      观测排查: ['health-center', 'execution-logs', 'token-cost'],
      系统与安全: ['people', 'audit-logs', 'system-settings']
    });
    expect(ADMIN_SCENES.filter((s) => s.pinned).map((s) => s.id)).toEqual(['overview', 'ops-hub']);
    expect(ADMIN_SCENES.filter((s) => s.hidden).map((s) => s.id)).toEqual(['glossary']);
  });

  it('页面搜索检索词：每项 keywords 可选，填入的必须是可检索的短词（无空串）', () => {
    for (const scene of ADMIN_SCENES) {
      if (scene.keywords === undefined) continue;
      expect(Array.isArray(scene.keywords), `「${scene.id}」keywords 不是数组`).toBe(true);
      for (const k of scene.keywords) {
        expect(typeof k, `「${scene.id}」keywords 含非字符串`).toBe('string');
        expect(k.trim().length, `「${scene.id}」keywords 含空串`).toBeGreaterThan(0);
      }
    }
    // 搜「密钥」命中系统设置（上游密钥 + 外部接入）；插件已不占侧栏独立项
    const hit = ADMIN_SCENES.filter((s) => (s.keywords || []).includes('密钥')).map((s) => s.id);
    expect(hit).toEqual(['system-settings']);
    // 答案暴露日志不再单列场景，但检索词仍落在执行日志，顶栏搜索可直达
    expect(ADMIN_SCENES.filter((s) => (s.keywords || []).includes('答案暴露')).map((s) => s.id)).toEqual(['execution-logs']);
    // 2026-12-17：B-07/B-08 人工处置面收进系统设置 tools 页签；检索词挂在 system-settings，
    // 搜索命中后由 Shell 的 SEARCH_TAB_TARGETS 带 ?tab=tools 直达。
    for (const q of ['运维工具', '后台任务', '任务队列', '重排', '结算', '重试']) {
      const matched = ADMIN_SCENES.filter((s) => (s.keywords || []).includes(q)).map((s) => s.id);
      expect(matched, `搜「${q}」应命中 system-settings`).toContain('system-settings');
    }
    expect(ADMIN_SCENES.some((s) => s.id === 'ops-tools'), '运维工具不再单列侧栏场景').toBe(false);
  });

  it('退役场景（已折入宿主 tab / 已下线）不再出现在侧栏清单', () => {
    const ids = new Set(ADMIN_SCENES.map((s) => s.id));
    // health-center 2026-09-29 回归侧栏（系统组独立场景），故不在退役名单；
    // batch-experiments 2026-10-04 整体下线（运行态并入 virtual-learners、资产输入归卡库，URL 重定向）
    // prompt-eval 2026-11-01 下线（用户「先下线吧，不需要了」）：页面与侧栏项摘除，旧 URL 改投 /admin/skills
    // memory-review 2026-10-12 一度退役，同日恢复跨用户总览（单用户明细在学习者详情页签）——不再列退役
    // ops-center 2026-10-16 解散并入运营中心（运维工具 / 数据导出 / 会话安全三页签），侧栏撤除
    // addons 2026-12-03 并入系统设置页签，重新列入退役名单（旧 URL 仍由 router 改投）
    // ops-tools 2026-12-17 从侧栏收起，改为系统设置 tools 页签（旧 /admin/ops-tools 由 router 改投）
    // answer-exposure-logs 2026-12-22 并入执行日志页签（旧 URL 改投）
    for (const retired of ['feedback', 'ops-achievements', 'messages', 'session-security', 'ops-center', 'batch-experiments', 'prompt-eval', 'addons', 'ops-tools', 'answer-exposure-logs']) {
      expect(ids.has(retired), `退役场景「${retired}」不应在侧栏清单`).toBe(false);
    }
  });

  it('侧栏徽章 / 绿点 key 必须指向存在的场景（防悬空信号）', async () => {
    const { liveNavBadges, liveNavDots, alarmNavBadges, exceptionNavBadges } = await import('../live');
    const ids = new Set(ADMIN_SCENES.map((s) => s.id));
    for (const key of Object.keys(liveNavBadges.value)) {
      expect(ids.has(key), `liveNavBadges 含未注册场景 key「${key}」`).toBe(true);
    }
    for (const key of Object.keys(liveNavDots.value)) {
      expect(ids.has(key), `liveNavDots 含未注册场景 key「${key}」`).toBe(true);
    }
    for (const id of alarmNavBadges) {
      expect(ids.has(id), `alarmNavBadges 含未注册场景 id「${id}」`).toBe(true);
    }
    for (const id of exceptionNavBadges) {
      expect(ids.has(id), `exceptionNavBadges 含未注册场景 id「${id}」`).toBe(true);
    }
  });

  it('详情页注册表（subPage）视图齐全（设计页已平铺进 skill 详情，2026-10-15 无独立 skill-design）', () => {
    expect(DETAIL_COMPONENTS).toMatchObject({
      learner: expect.anything(),
      virtual: expect.anything(),
      user: expect.anything(),
      session: expect.anything(),
      skill: expect.anything()
    });
    // 独立设计页退役：注册表不再有 skill-design 键
    expect(DETAIL_COMPONENTS).not.toHaveProperty('skill-design');
  });
});
