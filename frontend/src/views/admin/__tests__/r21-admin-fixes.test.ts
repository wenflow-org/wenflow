/** R21 管理端修复护栏：Tooltip 折词/盖柱、加载前活跃(0)、Skill 数量口径与截断。 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(__dirname, '../../..');
const read = (rel: string) => readFileSync(resolve(root, rel), 'utf8');

describe('R21 管理端 Tooltip 与会话安全', () => {
  it('会话安全：未加载不带 0；email/UA 的空格断点用 word joiner 保护', () => {
    const s = read('views/admin/SessionSecurity.vue');
    expect(s).toContain("loaded.value ? `活跃（${activeCount.value}）` : '活跃'");
    expect(s).toContain("replace(/([./@])/g, '\\u2060$1\\u2060')");
    expect(s).toContain(".filter(Boolean).join('\\n')");
  });
  it('OvBars：最高柱无上方空间时贴列侧，不再退到柱体上；tip 保留两行', () => {
    const s = read('views/admin/OvBars.vue');
    expect(s).toContain('canRight');
    expect(s).toContain('canLeft');
    expect(s).toContain('white-space: pre-line');
  });
  it('成本明细标出目录外/编排器调用方', () => {
    const s = read('views/admin/TokenCost.vue');
    const m = read('views/admin/tokenCostSkillScope.ts');
    expect(s).toContain('tc-scope-badge');
    expect(s).toContain('skillScopeMetaOf');
    expect(m).toContain("skillScopeOf(key, ids, ready) === 'orchestrator' ? '编排器' : '目录外'");
    expect(m).toContain('目录内 ${inCat} 个 · 目录外 ${out} 个调用方');
  });
});

describe('R21 Skill 数量口径与截断', () => {
  it('总览 Top5 与 Skill 目录名称不再用 ellipsis/nowrap 截断', () => {
    const ov = read('views/admin/Overview.vue');
    expect(ov).toMatch(/\.rankrow__name \{[^}]*overflow-wrap: anywhere/);
    expect(ov).not.toMatch(/\.rankrow__name \{[^}]*text-overflow: ellipsis/);
    const sk = read('views/admin/Skills.vue');
    expect(sk).toMatch(/\.sk-name-main \{[^}]*overflow-wrap: anywhere/);
    expect(sk).not.toMatch(/\.sk-name-main \{[^}]*text-overflow: ellipsis/);
  });
  it('编排页头同时给出目录总数，避免把挂载 31 读成全量', () => {
    expect(read('views/admin/Orchestrator.vue')).toContain('（Skill 目录 {{ skillCountRecon.directory }} 个）');
  });
});
