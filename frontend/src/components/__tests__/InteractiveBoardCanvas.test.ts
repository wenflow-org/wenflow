import { mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it } from 'vitest';
import InteractiveBoardCanvas from '@/components/interactive-board/InteractiveBoardCanvas.vue';
import { clearBoardInteraction, consumeBoardInteraction } from '@/utils/boardTelemetry';

describe('InteractiveBoardCanvas', () => {
  beforeEach(() => clearBoardInteraction());

  it('updates param-explorer metrics live and records telemetry on slider drag', async () => {
    const wrapper = mount(InteractiveBoardCanvas, {
      props: {
        board: {
          schema: 'interactive-board/v1',
          kind: 'param-explorer',
          title: '需求价格与总收益',
          controls: [{ id: 'p', label: '价格', min: 20, max: 100, step: 10, value: 60, unit: '元' }],
          outputs: [{ id: 'q', label: '销量', expr: '120 - p', precision: 0, unit: '杯' }],
          chart: { xControlId: 'p', yOutputId: 'q', xLabel: '价格', yLabel: '销量' },
        },
      },
    });
    expect(wrapper.find('[data-wf-metric="销量"]').text()).toBe('60 杯');
    expect(wrapper.find('.wfi-send-state').exists()).toBe(false);
    await wrapper.find('input[data-wf-ctrl="p"]').setValue('40');
    expect(wrapper.find('[data-wf-metric="销量"]').text()).toBe('80 杯');
    expect(wrapper.find('.wfi-send-state').exists()).toBe(true);
    expect(consumeBoardInteraction()).toContain('价格=40元');
  });

  it('switches cases and emits telemetry in case-switcher', async () => {
    const wrapper = mount(InteractiveBoardCanvas, {
      props: {
        board: {
          schema: 'interactive-board/v1',
          kind: 'case-switcher',
          title: '工作负载对比',
          cases: [
            { id: 'cpu', label: 'CPU 密集', metrics: [{ label: '吞吐', value: '180 req/s' }] },
            { id: 'lock', label: '高锁竞争', metrics: [{ label: '吞吐', value: '95 req/s' }] },
          ],
        },
      },
    });
    await wrapper.findAll('button.wfi-tab')[1].trigger('click');
    expect(wrapper.text()).toContain('95 req/s');
    expect(consumeBoardInteraction()).toContain('高锁竞争');
  });

  it('advances steps in step-stepper', async () => {
    const wrapper = mount(InteractiveBoardCanvas, {
      props: {
        board: {
          schema: 'interactive-board/v1',
          kind: 'step-stepper',
          title: '二分查找',
          steps: [
            { id: 's1', label: '初始化', summary: '设左右边界' },
            { id: 's2', label: '取中点', summary: '计算 mid', vars: [{ label: 'mid', value: '4' }] },
          ],
        },
      },
    });
    await wrapper.findAll('button.wfi-btn')[1].trigger('click');
    expect(wrapper.text()).toContain('计算 mid');
    expect(consumeBoardInteraction()).toContain('第 2/2 步');
  });

  it('toggles conditions and updates matched outcome in hypothesis-toggle', async () => {
    const wrapper = mount(InteractiveBoardCanvas, {
      props: {
        board: {
          schema: 'interactive-board/v1',
          kind: 'hypothesis-toggle',
          title: '控制变量实验',
          toggles: [
            { id: 'a', label: '条件A', defaultOn: true },
            { id: 'b', label: '条件B', defaultOn: false },
          ],
          outcomes: [
            { when: { a: true, b: false }, metrics: [{ label: '现象', value: '无变化' }] },
            { when: { a: true, b: true }, metrics: [{ label: '现象', value: '明显反应' }], observation: '两者同时满足' },
          ],
        },
      },
    });
    expect(wrapper.text()).toContain('无变化');
    await wrapper.find('input[data-wf-toggle="b"]').setValue(true);
    expect(wrapper.text()).toContain('明显反应');
    expect(consumeBoardInteraction()).toContain('条件B=开');
  });

  it('cycles self-check marks and emits telemetry in criteria-matrix', async () => {
    const wrapper = mount(InteractiveBoardCanvas, {
      props: {
        board: {
          schema: 'interactive-board/v1',
          kind: 'criteria-matrix',
          title: '教育本质对照',
          criteria: [
            { id: 'purpose', label: '有目的' },
            { id: 'social', label: '社会活动' },
          ],
          samples: [
            { id: 'a', label: 'A', text: '这孩子真没教育，见人也不打招呼。' },
            { id: 'd', label: 'D', text: '动物园的科普展板也是一种教育。' },
          ],
          selfCheck: true,
        },
      },
    });
    expect(wrapper.text()).toContain('这孩子真没教育');
    expect(wrapper.text()).toContain('动物园的科普展板');
    await wrapper.find('[data-wf-mark="a:purpose"]').trigger('click');
    expect(wrapper.find('[data-wf-mark="a:purpose"]').text()).toContain('✓');
    expect(consumeBoardInteraction()).toContain('具备');
  });

  it('highlights matching role segments without hiding text in text-anatomy', async () => {
    const wrapper = mount(InteractiveBoardCanvas, {
      props: {
        board: {
          schema: 'interactive-board/v1',
          kind: 'text-anatomy',
          title: '条件概率题干拆解',
          roles: [
            { id: 'given', label: '已知', tone: 'accent' },
            { id: 'target', label: '待求', tone: 'warm' },
          ],
          blocks: [
            {
              id: 'b1',
              heading: '第 1 条',
              segments: [
                { text: '已知阳性', roleId: 'given' },
                { text: '求患病率', roleId: 'target' },
              ],
            },
          ],
        },
      },
    });
    await wrapper.find('[data-wf-role="given"]').trigger('click');
    expect(wrapper.text()).toContain('已知阳性');
    expect(wrapper.text()).toContain('求患病率');
    expect(consumeBoardInteraction()).toContain('聚焦角色「已知」');
  });

  it('renders both sides and records pick-side interaction in viewpoint-clash', async () => {
    const wrapper = mount(InteractiveBoardCanvas, {
      props: {
        board: {
          schema: 'interactive-board/v1',
          kind: 'viewpoint-clash',
          title: '本原争鸣',
          question: '哪一条证据能击穿其中一方？',
          sides: [
            { id: 'water', label: '泰勒斯：水为本原', stance: '万物源自水。', reasons: ['生命离不开水', '水能变气与冰'] },
            { id: 'apeiron', label: '阿那克西曼德：无定', stance: '本原无固定形态。', reasons: ['单一元素不能生对立物'] },
          ],
        },
      },
    });
    expect(wrapper.text()).toContain('哪一条证据能击穿其中一方？');
    expect(wrapper.text()).toContain('泰勒斯：水为本原');
    expect(wrapper.text()).toContain('阿那克西曼德：无定');
    const critiqueBtn = wrapper.find('[data-wf-side="water"] .wfi-clash__btn--critique');
    await critiqueBtn.trigger('click');
    expect(consumeBoardInteraction()).toContain('挑漏洞「泰勒斯：水为本原」');
  });
});
