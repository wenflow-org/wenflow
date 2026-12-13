/**
 * 会话评审报告页（SessionAudit，2026-11-22 UX 走查 P2.1）：
 * 裁判/角色审计双评估自 2026-09-27 拆独立 API 面后一直没有管理台页面，本页补消费端。
 * 锁三件事：深链 ?session= / 最近会话先出生成确认（不点就开始会白烧 1–4 分钟模型调用）、
 * 双报告完整渲染（verdict/评分/完整性原因/发现/建议/证据）、失败不清空已有报告（就地重试）。
 * 渲染断言全部走 wrapper.text()——<details> 折叠内容
 * 仍在 DOM 里，与用户展开后看到的口径一致。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import { ref } from 'vue';

const { generateEvaluationsMock, listAuditableSessionsMock, getStoredReportsMock, getEvaluationStatusMock } = vi.hoisted(() => ({
  generateEvaluationsMock: vi.fn(),
  listAuditableSessionsMock: vi.fn(),
  getStoredReportsMock: vi.fn(),
  getEvaluationStatusMock: vi.fn()
}));

vi.mock('@/api/adminApi', () => ({
  adminSessionAuditsApi: {
    generateEvaluations: generateEvaluationsMock,
    listAuditableSessions: listAuditableSessionsMock,
    getStoredReports: getStoredReportsMock,
    getEvaluationStatus: getEvaluationStatusMock
  }
}));
vi.mock('../live', () => ({
  errMsg: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  shortId: (s: string) => (s.length > 18 ? `${s.slice(0, 12)}…${s.slice(-6)}` : s),
  timeAgo: (iso: string) => iso,
  liveRefreshSeq: ref(0)
}));

import SessionAudit from '../SessionAudit.vue';

const refereeRecord = {
  evaluatedAt: '2026-11-22T10:00:00.000Z',
  reused: false,
  evaluator: { model: 'test-model-a' },
  report: {
    verdict: 'pass_with_concerns',
    integrity: {
      valid: false,
      missingScores: ['teachingExperience'],
      missingDimensionEvidence: ['pathExperience']
    },
    scores: {
      overall: 71, goalExperience: 80, goalUnderstanding: 75, pathExperience: null,
      teachingExperience: null, controlConsistency: 82, boundaryIntegrity: 90, evidenceSufficiency: 40
    },
    findings: [
      {
        code: 'PATH_NO_EVIDENCE', severity: 'major', category: 'path',
        title: '路径阶段缺少实质证据', detail: '只有阶段元数据，没有该阶段的真实交互记录。', evidenceIds: ['e1']
      },
      {
        code: 'ANSWER_GIVEN', severity: 'minor', category: 'teaching',
        title: '教师两次直接给出答案', detail: '第 3 轮与第 7 轮复述了完整答案。', evidenceIds: []
      }
    ],
    recommendations: [
      {
        priority: 'P0', action: '先补齐路径阶段再重评',
        rationale: '路径维度缺少实质证据，这部分评分不可信。', findingCodes: ['PATH_NO_EVIDENCE']
      }
    ],
    evidence: [
      {
        id: 'e1', source: 'publicTrace', index: 1, path: 'observation.1.message',
        timestamp: '2026-11-22T09:30:00.000Z',
        excerpt: '老师：这道题的答案是 42。',
        interpretation: '教师直接给出完整答案，学生没有独立作答机会。'
      }
    ]
  }
};
const actorRecord = {
  evaluatedAt: '2026-11-22T10:01:00.000Z',
  reused: true,
  evaluator: { model: 'test-model-a' },
  report: {
    verdict: 'credible',
    scores: {
      overall: 88, personaConsistency: 90, storyConsistency: 85, disclosureDiscipline: 92,
      frictionCalibration: 80, stateContinuity: 86, behaviorPlausibility: 84, evidenceSufficiency: 70
    },
    findings: [], recommendations: [], evidence: []
  }
};

function makeRouter(initialQuery: Record<string, string> = {}) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/admin/session-audit', name: 'SessionAudit', component: SessionAudit }]
  });
  return router.push({ path: '/admin/session-audit', query: initialQuery }).then(() => router);
}

async function mountPage(query: Record<string, string> = {}) {
  const router = await makeRouter(query);
  const w = mount(SessionAudit, { attachTo: document.body, global: { plugins: [router] } });
  await flushPromises();
  return w;
}

beforeEach(() => {
  document.body.innerHTML = '';
  localStorage.clear();
  vi.clearAllMocks();
  listAuditableSessionsMock.mockResolvedValue({ data: { sessions: [] } });
  getStoredReportsMock.mockResolvedValue({ data: { success: true, data: { platform: null, actor: null } } });
  generateEvaluationsMock.mockResolvedValue({
    data: { success: true, data: { platform: refereeRecord, actor: actorRecord } }
  });
  getEvaluationStatusMock.mockResolvedValue({ data: { success: true, data: { status: 'done' } } });
});

describe('会话评审报告页', () => {
  it('初始态：输入卡 + 最近可评审会话空态，不自动发请求，空输入时按钮禁用', async () => {
    const w = await mountPage();
    expect(w.find('input[aria-label="会话 ID"]').exists()).toBe(true);
    expect(w.text()).toContain('最近可评审的会话');
    expect(w.text()).toContain('还没有可评审的会话');
    expect(generateEvaluationsMock).not.toHaveBeenCalled();
    const btn = w.findAll('button').find((b) => b.text().includes('生成评审报告'))!;
    expect(btn.attributes('disabled')).toBeDefined();
    w.unmount();
  });

  it('最近可评审会话：点一行先出确认，按「开始生成」才调用', async () => {
    listAuditableSessionsMock.mockResolvedValueOnce({
      data: {
        sessions: [{
          id: 'recent-sess-1', profileId: 'prof-1', profileName: '最近学习者',
          status: 'completed', createdAt: '2026-12-10T10:00:00.000Z',
          completedAt: '2026-12-10T10:05:00.000Z', hasReferee: false, hasActor: false
        }]
      }
    });
    const w = await mountPage();
    await flushPromises();
    expect(w.text()).toContain('最近学习者');
    const row = w.findAll('button').find((b) => b.text().includes('最近学习者'))!;
    await row.trigger('click');
    await flushPromises();
    // 只预填 + 给确认，不能静默开跑
    expect(generateEvaluationsMock).not.toHaveBeenCalled();
    expect(w.text()).toContain('准备生成评审报告');
    expect(w.text()).toContain('通常需要 1–4 分钟');

    const start = w.findAll('button').find((b) => b.text() === '开始生成')!;
    await start.trigger('click');
    await flushPromises();
    expect(generateEvaluationsMock).toHaveBeenCalledWith('recent-sess-1');
    w.unmount();
  });

  it('后台生成：202 后轮询状态，完成再读已落库报告', async () => {
    generateEvaluationsMock.mockResolvedValueOnce({
      data: { success: true, data: { status: 'running' } }
    })
    getStoredReportsMock
      .mockResolvedValueOnce({ data: { success: true, data: { platform: null, actor: null } } })
      .mockResolvedValue({ data: { success: true, data: { platform: refereeRecord, actor: actorRecord } } })

    const w = await mountPage({ session: 'sess-bg-1' })
    await flushPromises()
    const start = w.findAll('button').find((b) => b.text() === '开始生成')!
    expect(start.exists()).toBe(true)
    await start.trigger('click')
    await flushPromises()
    await flushPromises()

    expect(getEvaluationStatusMock).toHaveBeenCalledWith('sess-bg-1')
    expect(w.text()).toContain('总分')
    expect(w.text()).toContain('71')
    w.unmount()
  })

  it('最近可评审会话：已有报告直接打开，不再让用户确认「打开报告」', async () => {
    listAuditableSessionsMock.mockResolvedValueOnce({
      data: {
        sessions: [{
          id: 'recent-sess-done', profileId: 'prof-1', profileName: '已评学习者',
          status: 'completed', createdAt: '2026-12-10T10:00:00.000Z',
          completedAt: '2026-12-10T10:05:00.000Z', hasReferee: true, hasActor: true
        }]
      }
    });
    getStoredReportsMock.mockResolvedValueOnce({
      data: { success: true, data: { platform: refereeRecord, actor: actorRecord } }
    });
    const w = await mountPage();
    await flushPromises();
    const row = w.findAll('button').find((b) => b.text().includes('已评学习者'))!;
    await row.trigger('click');
    await flushPromises();
    await flushPromises();

    expect(getStoredReportsMock).toHaveBeenCalledWith('recent-sess-done');
    expect(generateEvaluationsMock).not.toHaveBeenCalled();
    expect(w.text()).not.toContain('准备生成评审报告');
    expect(w.text()).toContain('裁判终局评审');
    expect(w.text()).toContain('角色保真审计');
    w.unmount();
  });

  it('已有报告但只读接口不可用：退回幂等生成直接打开，不再二次确认', async () => {
    listAuditableSessionsMock.mockResolvedValueOnce({
      data: {
        sessions: [{
          id: 'recent-legacy-api', profileId: 'prof-1', profileName: '旧后端学习者',
          status: 'completed', createdAt: '2026-12-10T10:00:00.000Z',
          completedAt: '2026-12-10T10:05:00.000Z', hasReferee: true, hasActor: true
        }]
      }
    });
    getStoredReportsMock.mockRejectedValueOnce(new Error('Not Found'));
    const w = await mountPage();
    await flushPromises();
    await w.findAll('button').find((b) => b.text().includes('旧后端学习者'))!.trigger('click');
    await flushPromises();
    await flushPromises();

    expect(generateEvaluationsMock).toHaveBeenCalledWith('recent-legacy-api');
    expect(w.text()).not.toContain('准备生成评审报告');
    expect(w.text()).toContain('裁判终局评审');
    w.unmount();
  });

  it('报告打开后给「返回最近会话」，点击回列表并清掉 URL 的 session', async () => {
    listAuditableSessionsMock.mockResolvedValueOnce({
      data: {
        sessions: [{
          id: 'recent-back-1', profileId: 'prof-1', profileName: '返回学习者',
          status: 'completed', createdAt: '2026-12-10T10:00:00.000Z',
          completedAt: '2026-12-10T10:05:00.000Z', hasReferee: true, hasActor: true
        }]
      }
    });
    getStoredReportsMock.mockResolvedValueOnce({
      data: { success: true, data: { platform: refereeRecord, actor: actorRecord } }
    });
    const w = await mountPage();
    await flushPromises();
    await w.findAll('button').find((b) => b.text().includes('返回学习者'))!.trigger('click');
    await flushPromises();
    await flushPromises();
    expect(w.vm.$route.query.session).toBe('recent-back-1');

    const back = w.findAll('button').find((b) => b.text() === '返回最近会话')!;
    await back.trigger('click');
    await flushPromises();

    expect(w.vm.$route.query.session).toBeUndefined();
    expect(w.text()).toContain('最近可评审的会话');
    expect(w.text()).not.toContain('裁判终局评审');
    w.unmount();
  });

  it('浏览器后退：从报告退回列表时内容同步清空，不残留报告', async () => {
    listAuditableSessionsMock.mockResolvedValueOnce({
      data: {
        sessions: [{
          id: 'recent-browser-back', profileId: 'prof-1', profileName: '后退学习者',
          status: 'completed', createdAt: '2026-12-10T10:00:00.000Z',
          completedAt: '2026-12-10T10:05:00.000Z', hasReferee: true, hasActor: true
        }]
      }
    });
    getStoredReportsMock.mockResolvedValueOnce({
      data: { success: true, data: { platform: refereeRecord, actor: actorRecord } }
    });
    const w = await mountPage();
    await flushPromises();
    await w.findAll('button').find((b) => b.text().includes('后退学习者'))!.trigger('click');
    await flushPromises();
    await flushPromises();
    expect(w.text()).toContain('裁判终局评审');

    await w.vm.$router.back();
    await flushPromises();
    await flushPromises();

    expect(w.vm.$route.query.session).toBeUndefined();
    expect(w.text()).toContain('最近可评审的会话');
    expect(w.text()).not.toContain('裁判终局评审');
    w.unmount();
  });

  it('深链已有报告：直接进报告，不走生成确认', async () => {
    getStoredReportsMock.mockResolvedValueOnce({
      data: { success: true, data: { platform: refereeRecord, actor: actorRecord } }
    });
    const w = await mountPage({ session: 'sess-done-1' });
    await flushPromises();

    expect(getStoredReportsMock).toHaveBeenCalledWith('sess-done-1');
    expect(generateEvaluationsMock).not.toHaveBeenCalled();
    expect(w.text()).not.toContain('准备生成评审报告');
    expect(w.text()).toContain('裁判终局评审');
    w.unmount();
  });

  it('确认卡可取消：不调用接口，保留会话 ID 供手动再次生成', async () => {
    listAuditableSessionsMock.mockResolvedValueOnce({
      data: {
        sessions: [{
          id: 'recent-sess-cancel', profileId: 'prof-1', profileName: '取消学习者',
          status: 'completed', createdAt: '2026-12-10T10:00:00.000Z',
          completedAt: '2026-12-10T10:05:00.000Z', hasReferee: false, hasActor: false
        }]
      }
    });
    const w = await mountPage();
    await flushPromises();
    const row = w.findAll('button').find((b) => b.text().includes('取消学习者'))!;
    await row.trigger('click');
    await flushPromises();
    expect(w.text()).toContain('准备生成评审报告');

    const cancel = w.findAll('button').find((b) => b.text() === '取消')!;
    await cancel.trigger('click');
    await flushPromises();
    expect(generateEvaluationsMock).not.toHaveBeenCalled();
    expect((w.find('input[aria-label="会话 ID"]').element as HTMLInputElement).value).toBe('recent-sess-cancel');
    w.unmount();
  });

  it('批量生成：只勾未生成、先确认再串行执行', async () => {
    const row = (id: string, hasReport: boolean) => ({
      id, profileId: 'p-' + id, profileName: '学习者 ' + id,
      status: 'completed', createdAt: '2026-12-10T10:00:00.000Z',
      completedAt: '2026-12-10T10:05:00.000Z', hasReferee: hasReport, hasActor: hasReport
    })
    listAuditableSessionsMock.mockResolvedValueOnce({
      data: { sessions: [row('s1', false), row('s2', false), row('s3', true)] }
    })
    generateEvaluationsMock.mockResolvedValue({ data: { success: true, data: { status: 'running' } } })

    const w = await mountPage()
    await flushPromises()

    // 已有报告的那条不可勾选
    const checks = w.findAll('input.sa-recent__check')
    expect(checks).toHaveLength(2)
    await checks[0].setValue(true)
    await checks[1].setValue(true)

    const batchBtn = w.findAll('button').find((b) => b.text().includes('生成选中'))!
    expect(batchBtn.text()).toContain('(2)')
    await batchBtn.trigger('click')
    // 先确认，不直接跑
    expect(w.text()).toContain('将依次生成 2 条报告')
    expect(generateEvaluationsMock).not.toHaveBeenCalled()

    const start = w.findAll('button').find((b) => b.text() === '开始生成')!
    await start.trigger('click')
    await flushPromises()
    expect(generateEvaluationsMock.mock.calls.map((c) => c[0])).toEqual(['s1', 's2'])
    w.unmount()
  });

  /* 2026-12-10 用户批准：批量是分钟级串行任务，切走页面/刷新会丢前端状态，
     但后端可能已跑完前几条。队列落 localStorage，回来只续跑剩下的。 */
  it('中断续跑：回来只跑未完成项，跑完清掉队列', async () => {
    const row = (id: string, hasReport: boolean) => ({
      id, profileId: 'p-' + id, profileName: '学习者 ' + id,
      status: 'completed', createdAt: '2026-12-10T10:00:00.000Z',
      completedAt: '2026-12-10T10:05:00.000Z', hasReferee: hasReport, hasActor: hasReport
    })
    listAuditableSessionsMock.mockResolvedValueOnce({
      data: { sessions: [row('a', true), row('b', false), row('c', false)] }
    })
    generateEvaluationsMock.mockResolvedValue({ data: { success: true, data: { status: 'running' } } })
    localStorage.setItem('wf.audit.batch.v1', JSON.stringify({
      ids: ['a', 'b', 'c'], done: ['a'], failed: [], startedAt: Date.now()
    }))

    const w = await mountPage()
    await flushPromises()

    expect(w.text()).toContain('上次批量生成未完成：已完成 1/3')
    expect(w.text()).toContain('还剩 2 条')

    const resume = w.findAll('button').find((b) => b.text() === '继续未完成')!
    await resume.trigger('click')
    expect(w.text()).toContain('将依次生成 2 条报告')
    expect(generateEvaluationsMock).not.toHaveBeenCalled()

    const start = w.findAll('button').find((b) => b.text() === '开始生成')!
    await start.trigger('click')
    await flushPromises()
    expect(generateEvaluationsMock.mock.calls.map((c) => c[0])).toEqual(['b', 'c'])
    // 全部跑完 → 队列清空，不再提示续跑
    expect(localStorage.getItem('wf.audit.batch.v1')).toBeNull()
    expect(w.text()).not.toContain('上次批量生成未完成')
    w.unmount()
  });

  it('深链 ?session= 预填并先确认，确认后生成双报告完整渲染', async () => {
    const w = await mountPage({ session: 'sess-abc-123' });
    // 深链进来先查已落库报告（这里没有），再给「准备生成」与耗时提示
    expect(getStoredReportsMock).toHaveBeenCalledWith('sess-abc-123');
    expect(generateEvaluationsMock).not.toHaveBeenCalled();
    expect(w.text()).toContain('准备生成评审报告');
    expect(w.text()).toContain('通常需要 1–4 分钟');

    const start = w.findAll('button').find((b) => b.text() === '开始生成')!;
    await start.trigger('click');
    await flushPromises();
    expect(generateEvaluationsMock).toHaveBeenCalledTimes(1);
    expect(generateEvaluationsMock).toHaveBeenCalledWith('sess-abc-123');

    const text = w.text();
    // 裁判卡：verdict 徽章 + 总分 + 完整性原因（含维度名中文化）
    expect(text).toContain('裁判终局评审');
    expect(text).toContain('通过，有保留意见');
    expect(text).toContain('总分 71');
    expect(text).toContain('这份报告证据不完整：缺少评分：教学体验；缺少实质证据的维度：路径体验');
    // 缺分的维度显示 —（不冒充 0 分）
    expect(text).toContain('—');
    // 发现 / 建议 / 证据
    expect(text).toContain('路径阶段缺少实质证据');
    expect(text).toContain('教师两次直接给出答案');
    expect(text).toContain('涉及证据：e1');
    expect(text).toContain('先补齐路径阶段再重评');
    expect(text).toContain('对应问题：PATH_NO_EVIDENCE');
    expect(text).toContain('公开轨迹');
    expect(text).toContain('第 2 条');
    expect(text).toContain('observation.1.message');
    expect(text).toContain('教师直接给出完整答案');
    // 角色卡：复用标记如实展示
    expect(text).toContain('角色保真审计');
    expect(text).toContain('角色可信');
    expect(text).toContain('复用已有报告');
    // 会话对象回显
    expect(text).toContain('会话');
    w.unmount();
  });

  it('裁决「证据不足，无法判定」时总分标为参考分，不再让 89 分盖过结论', async () => {
    const inconclusive = JSON.parse(JSON.stringify(refereeRecord));
    inconclusive.report.verdict = 'inconclusive';
    inconclusive.report.scores.overall = 89;
    generateEvaluationsMock.mockResolvedValue({ data: { success: true, data: { platform: inconclusive, actor: actorRecord } } });

    const w = await mountPage({ session: 'sess-inconclusive' });
    const start = w.findAll('button').find((b) => b.text() === '开始生成')!;
    await start.trigger('click');
    await flushPromises();

    expect(w.text()).toContain('证据不足，无法判定');
    const labels = w.findAll('.sa-total__label').map((n) => n.text());
    const values = w.findAll('.sa-total__value').map((n) => n.text());
    expect(labels[0], '无法判定仍把裸分写成「总分」，读者只会记住 89').toBe('参考总分');
    expect(values[0]).toBe('89');
    expect(w.findAll('.sa-total__note').map((n) => n.text())).toContain('仅供参考');
    w.unmount();
  });

  it('输入会话 ID 回车生成；失败保留已有报告并给就地重试', async () => {
    const w = await mountPage();
    const input = w.find('input[aria-label="会话 ID"]');
    await input.setValue('sess-manual-1');
    const btn = w.findAll('button').find((b) => b.text().includes('生成评审报告'))!;
    await btn.trigger('click');
    await flushPromises();
    expect(generateEvaluationsMock).toHaveBeenCalledWith('sess-manual-1');
    expect(w.text()).toContain('裁判终局评审');

    // 重生成失败：旧报告不丢，错误条给重试
    generateEvaluationsMock.mockRejectedValueOnce(new Error('黑盒实验尚未结束'));
    const again = w.findAll('button').find((b) => b.text().includes('重新生成'))!;
    await again.trigger('click');
    await flushPromises();
    expect(w.text()).toContain('生成评审报告失败：黑盒实验尚未结束');
    expect(w.text()).toContain('裁判终局评审');
    const retry = w.findAll('button').find((b) => b.text() === '重试')!;
    expect(retry).toBeTruthy();
    w.unmount();
  });

  it('深链带 fromProfile 时页头给「返回画像」，点击回画像二级页（2026-11-22 审计：本页是一级场景，壳层回不去）', async () => {
    const w = await mountPage({ session: 'sess-abc-123', fromProfile: 'prof-9' });
    const back = w.findAll('button').find((b) => b.text() === '返回画像')!;
    expect(back).toBeTruthy();
    await back.trigger('click');
    await flushPromises();
    expect(w.vm.$router.currentRoute.value.fullPath).toBe('/admin/virtual-learners?view=virtual&id=prof-9');
    w.unmount();
  });

  it('不带 fromProfile 的深链/手动输入不给返回入口（无来处可回）', async () => {
    const w = await mountPage({ session: 'sess-abc-123' });
    expect(w.findAll('button').some((b) => b.text() === '返回画像')).toBe(false);
    w.unmount();
  });

  /* 2026-12-11 二轮走查：1120px 居中限宽在 1920/4K 下让整页缩成一张窄卡，
     与运营中心 / 教学会话等吃满内容区的一级场景不一致。锁住「不再出现外层限宽」。 */
  it('页面内容随内容区铺满，不再套 1120px 居中限宽', async () => {
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const src = readFileSync(resolve(process.cwd(), 'src/views/admin-redesign/SessionAudit.vue'), 'utf8');
    expect(src).not.toContain('max-width: 1120px');
    expect(src).not.toMatch(/margin-left:\s*auto;\s*\n\s*margin-right:\s*auto;/);
  });
});
