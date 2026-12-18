/**
 * 路径页三件套（2026-11-18 方向三/五）：
 * ① 渐进式课表：未来阶段只有骨架 → 阶段体只留一行「学完上一阶段后自动生成」，
 *   阶段头以锁图标表达锁定（不再叠「课表待解锁」/进度「待解锁」）；
 * ② KC 胶囊：每节课标题下透出 path-kc-mapping 算出的能力单元；
 * ③ 极速模式 + 终局交付物卡：flexible 课可隐藏，成果锚点常驻。
 *
 * 这里锁的是模板入口与数据字段名——字段由 path-views.queries 注入（kcs/adjustability/firstDeliverable/pathTopology），
 * 改名不锁会静默退化成「空胶囊」。
 */
import { describe, expect, it } from 'vitest';
import { pathDetailBundle } from '../../../test-utils/pathDetailBundle';

const { source } = pathDetailBundle;

describe('V2LearningPathDetail 渐进式课表与 KC 胶囊', () => {
  it('空任务的未来阶段只留一行解锁条件，不再叠「课表待解锁」与进度「待解锁」', () => {
    expect(source).toContain('v-if="!stageTasks(stage).length"');
    expect(source).toContain('学完上一阶段后自动生成');
    // 旧模板字面量已删（注释里仍会提到旧文案，所以锁字符串字面量而不是裸词）
    expect(source).not.toContain("'课表待解锁'");
    expect(source).not.toContain(": '待解锁'");
    // 折叠态仍能看出锁定：阶段头用锁图标 + 读屏文字「待解锁」，不靠可见文字复读
    expect(source).toContain('class="stage__prog-lock"');
    expect(source).toContain('<span v-else-if="si > 0" class="visually-hidden">待解锁</span>');
  });

  it('空课表占位用图标槽 + 单行解锁提示，文字起点与任务标题对齐', () => {
    expect(source).toContain('class="stage__pending-icon"');
    expect(source).toContain('class="stage__pending-copy"');
    expect(source).toContain('学完上一阶段后自动生成');
    // 图标槽 24px + 间距 11px，和任务行「24px 图标 + 11px 间距」同一栅格
    expect(source).toMatch(/grid-template-columns: 24px minmax\(0, 1fr\); align-items: center; gap: 11px/);
  });

  it('任务行渲染 KC 胶囊（kcs[].name），超过 3 个折叠成 +N', () => {
    expect(source).toContain('class="task__kcs"');
    expect(source).toContain('v-for="kc in task.kcs.slice(0, 3)"');
    expect(source).toContain('{{ kc.name }}');
    expect(source).toContain('task__kc--more');
  });

  it('待解锁阶段默认折叠：空课表阶段不自动展开（避免多条重复解锁说明）', () => {
    // load() 里的默认展开候选只有「有课表」的阶段；待解锁阶段（任务未生成）留给用户手动展开
    expect(source).toContain('filter((i) => stageTasks(stages.value[i]).length > 0)');
    expect(source).not.toContain('[Math.max(0, idx - 1), idx];');
  });

  it('折叠态仍保留 1 行概要（编号 + 标题 + 一行说明 + 待解锁）', () => {
    expect(source).toContain('.stage:not(.stage--open) .stage__title > small');
    expect(source).toContain('-webkit-line-clamp: 1');
  });

  it('课程安排展示全部阶段与任务（不设隐藏选修的假筛选开关）', () => {
    expect(source).not.toContain('v-model="coreOnly"');
    expect(source).toContain('v-for="task in stageTasks(stage)"');
    expect(source).toContain('课程安排');
  });

  it('终局交付物卡与拓扑徽标使用后端字段', () => {
    expect(source).toContain('class="hero__deliverable"');
    expect(source).toContain('finalDeliverable');
    expect(source).toContain('学完这条路径');
    // 任务级验收标签是本节口径，不能再复用「完成本路径」；4 字也刚好放进标签列
    expect(source).toContain('>学完本节<');
    expect(source, '「完成本路径后」的可见标签又回来了').not.toContain('>完成本路径后<');
    // 标签列随字号档放大，否则 4K 档 4 个字仍会折成 2+2
    expect(source).toContain('calc(62px * var(--mk-fs-scale))');
    expect(source).toMatch(/\.task__goal-label \{[^}]*white-space: nowrap/);
    expect(source).toContain('TOPOLOGY_LABELS');
    expect(source).toContain('topologyLabel');
  });

});
