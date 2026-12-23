/**
 * 字段流转画布的浅色可读性（2026-12-11 走查）。
 *
 * 画布本身是白底，节点卡也是白底，而卡片描边用的是全局发丝线色 #e6ebf4
 * （白底对比 1.16:1）——实测三张主干卡、两张底座卡的侧边与圆角几乎消失，
 * 分区虚框也淡到断开。连线本身（主干蓝 / 底座绿虚线 / 旁路紫虚线）是全透明度，不受影响。
 *
 * 修法只落在本画布：描边混入 muted 墨色、分区虚框抬到 40%，不改全局 --mk-line。
 * 另一套字段血缘画布（DataFlowGraph）的折叠分组连线同理：quiet 边原来是
 * 发丝线色 + 0.45 透明度，白底上整段消失，现在用 muted 墨色 + 0.8。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const orchestrator = readFileSync(resolve(here, '../Orchestrator.vue'), 'utf8');
import { readDataFlowGraphSource } from '../../../test-utils/dataFlowGraphSource';
const dataFlow = readDataFlowGraphSource();

describe('字段流转画布：浅色下结构与描边可读', () => {
  it('节点卡描边不再直接用发丝线色，混入 muted 墨色', () => {
    expect(orchestrator).toMatch(
      /\.orch-node \{[\s\S]*?border: 1px solid color-mix\(in srgb, var\(--mk-muted\) 34%, var\(--mk-line\)\)/
    );
  });

  it('分区虚框抬到 40%，不再是 26% 的白底淡影', () => {
    expect(orchestrator).toContain('border: 1px dashed color-mix(in srgb, var(--mk-role-trunk) 40%, var(--mk-line));');
    expect(orchestrator).not.toContain('var(--mk-role-trunk) 26%');
  });

  it('血缘画布的折叠分组连线用 muted 墨色，默认 0.8 可见', () => {
    expect(dataFlow).toContain('--dfg-edge-quiet: var(--mk-muted);');
    expect(dataFlow).toMatch(/const baseOp = edgeFaded(?:\.value)? \? \(quiet \? 0\.8 : 0\.55\) : 0/);
    expect(dataFlow).toMatch(/op: 0\.8, dotOp: 0\.9, highlight: false, dimmed: false, quiet: true/);
  });
});
