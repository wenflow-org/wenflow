/**
 * P1-9 源码守卫：除模块入口与 handler 注册外，结课入队点也必须受 ENABLE_VIRTUAL_LAB 门控。
 * 行为侧（helper 不入队 / handler 不注册、不执行 / followup 泳道不领取）见 services/jobs 测试。
 */
import * as fs from 'fs';
import * as path from 'path';

const BACKEND_SRC = path.resolve(__dirname, '../..');

function read(rel: string): string {
  return fs.readFileSync(path.join(BACKEND_SRC, rel), 'utf8');
}

describe('virtual-lab 开关隔离源码守卫（P1-9）', () => {
  it('teaching-session-end 入队 story-chapter 前有 isVirtualLabEnabled() 门控', () => {
    const source = read('services/ai-teaching/teaching-session-end.ts');
    const guardAt = source.indexOf('if (isVirtualLabEnabled()) {');
    const enqueueAt = source.indexOf('enqueueStoryChapterJob({');

    expect(guardAt).toBeGreaterThan(-1);
    expect(enqueueAt).toBeGreaterThan(guardAt);
    // 只保留一个入队点，且必须位于门控之后 600 字符内（防后续误挪出门控）
    expect(source.split('enqueueStoryChapterJob(').length - 1).toBe(1);
    expect(enqueueAt - guardAt).toBeLessThan(600);
  });

  it('followup worker 按 ENABLE_VIRTUAL_LAB 动态过滤 virtual-lab.* 领取范围', () => {
    const worker = read('services/jobs/background-job.worker.ts');
    expect(worker).toContain('includeJobTypes: () => resolveFollowupJobTypes()');
    const lanes = read('services/jobs/background-job.lanes.ts');
    expect(lanes).toContain("VIRTUAL_LAB_BACKGROUND_JOB_PREFIX = 'virtual-lab.'");
    expect(lanes).toContain('isVirtualLabEnabled(env)');
  });
});
