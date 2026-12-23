/**
 * 引擎编排 · 字段流转（2026-12-12 点击走查）。
 *
 * 「查看编排文件」弹窗里的「值域速查 → 字段角色」长期停在「加载中…」：
 * 弹窗宿主是 orchestrationOnly 实例，按设计不拉阶段路由数据，
 * 而 word 表只随 /stages/:stage 下发 —— 没人给它取词。
 * 修法：宿主打开弹窗时单独取一次轻量 /role-meta；取失败要说清楚，不再永远转圈。
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { familyZh } from '../orchestratorCopy';

const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8');

describe('编排文件弹窗：字段角色词表', () => {
  const src = read('src/views/admin/FieldRoutingTable.vue');

  it('打开弹窗时补拉词表（orchestrationOnly 宿主不跑 loadStage）', () => {
    expect(src).toMatch(/async function openOrchestration\(\) \{\s*void ensureRoleMeta\(\);/);
    expect(src).toMatch(/adminFieldRoutingsApi\.getRoleMeta\(\)/);
  });

  it('占位文案分三态：加载中 / 失败原因 / 无数据', () => {
    expect(src).toMatch(/roleMetaLoading\.value\) return '加载中…'/);
    expect(src).toMatch(/roleMetaError\.value\) return `加载失败（\$\{roleMetaError\.value\}）`/);
    expect(src).toMatch(/return '—'/);
  });

  it('词表成功后按项渲染，长 id 不在连字符处断行', () => {
    expect(src).toMatch(/v-for="m in roleMeta"[\s\S]{0,160}class="frt__orch-role"/);
    expect(src).toMatch(/\.frt__orch-role \{ white-space: nowrap; \}/);
  });
});

describe('role-meta 接口', () => {
  it('前后端都挂上了轻量词表端点', () => {
    const api = read('src/api/admin/skills.ts');
    expect(api).toMatch(/getRoleMeta: async \(\) => adminAxios\.get\('\/admin\/prompts\/field-routings\/role-meta'\)/);
    const route = read('../backend/src/routes/admin/field-routings.ts');
    const handlers = read('../backend/src/routes/admin/field-routings.read.handlers.ts');
    expect(route).toMatch(/router\.get\('\/role-meta'/);
    // 2026-12-16 路由拆分：handler 迁入 read.handlers，响应字段仍由词表常量产出
    expect(handlers).toMatch(/promptRoleMeta: PROMPT_ROLE_META/);
  });
});

describe('数据族中文名（筛选下拉 / 图例 / 分组头共用）', () => {
  /* 2026-12-12 实测：01–05 阶段实际出现、但词表缺译的族（用 /stages/:stage 的 fields 扫出） */
  const AUDITED = [
    'proposalAction',
    'conceptKcs', 'dimensions', 'issues', 'kcGraph', 'passed',
    'previousMilestone', 'replanInstructions', 'score', 'taskKcLinks', 'topology',
    'checkpointAnswer', 'consistencyNotes', 'debug', 'emotion', 'epistemicGrounding',
    'evidence', 'findings', 'learnerFeedback', 'learnerState', 'masteredConcepts',
    'memoryDelta', 'personaSeed', 'reaction', 'recommendations', 'scores',
    'selfCalibration', 'selfCalibrationBias', 'struggleConcepts', 'transferEvidence',
    'verdict', 'visibleRequestedChanges',
    'followUpQuestions', 'message', 'visualIntent',
  ];

  it('不再有裸英文族名（与 2026-12-10 的学情口径一致）', () => {
    expect(AUDITED.filter((f) => familyZh(f) === f)).toEqual([]);
  });

  it('未收录的新族仍原样返回，不编造', () => {
    expect(familyZh('brandNewFamily')).toBe('brandNewFamily');
  });
});

describe('「必填性」改称「字段角色」', () => {
  /* 下拉里其实有 7 种 promptRole（必填/可选补充/隐式推断/公开回复/方案产出/派生展示/控制信号），
     用「必填性」概括会让「方案产出」「公开回复」读起来像必填档位。 */
  it('筛选 aria-label 与默认档、表头、帮助文案统一', () => {
    const board = read('src/views/admin/StageFlowBoard.vue');
    expect(board).toMatch(/aria-label="按字段角色筛选"/);
    expect(board).toMatch(/<MkPillSelect[\s\S]{0,220}label="角色"/);
    expect(board).toMatch(/label: '全部'/);
    expect(board).not.toMatch(/<MkSelect/);
    expect(board).toMatch(/产出方、字段角色、类型/);
    const table = read('src/views/admin/StageFieldTable.vue');
    expect(table).toMatch(/>字段角色<\/th>/);
    expect(table).not.toMatch(/必填性/);
  });
});
