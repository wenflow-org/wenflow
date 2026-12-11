/**
 * prompts 路径解析（2026-12-11 全新 Docker 部署体检）。
 *
 * 回归点：容器镜像把 backend 内容摊平到 /app，编译产物位于
 * /app/dist/services/prompt-lab，写死 `../../../../prompts` 会解析到 `/prompts`。
 * health-center/summary 因此报 "manifest 目录不存在：/prompts/manifests" 并 500。
 * 这里锁定：PROMPTS_DIR 优先、CORE_FILES_DIR 兜底、仓库内回退仍指向 prompts/。
 */
import * as fs from 'fs';
import * as path from 'path';

type PromptPaths = typeof import('../prompt-paths');

const ORIGINAL_PROMPTS_DIR = process.env.PROMPTS_DIR;
const ORIGINAL_CORE_FILES_DIR = process.env.CORE_FILES_DIR;

function loadPaths(): PromptPaths {
  jest.resetModules();
  return require('../prompt-paths') as PromptPaths;
}

describe('prompt-paths 目录解析', () => {
  afterEach(() => {
    if (ORIGINAL_PROMPTS_DIR === undefined) delete process.env.PROMPTS_DIR;
    else process.env.PROMPTS_DIR = ORIGINAL_PROMPTS_DIR;
    if (ORIGINAL_CORE_FILES_DIR === undefined) delete process.env.CORE_FILES_DIR;
    else process.env.CORE_FILES_DIR = ORIGINAL_CORE_FILES_DIR;
    jest.resetModules();
  });

  it('PROMPTS_DIR 优先（容器部署）', () => {
    process.env.PROMPTS_DIR = path.resolve('/app/data/prompts');
    delete process.env.CORE_FILES_DIR;
    const { PROMPTS_ROOT, MANIFESTS_DIR } = loadPaths();
    expect(PROMPTS_ROOT).toBe(path.resolve('/app/data/prompts'));
    expect(MANIFESTS_DIR).toBe(path.join(path.resolve('/app/data/prompts'), 'manifests'));
  });

  it('只给 CORE_FILES_DIR 时取父目录（兼容旧部署变量）', () => {
    delete process.env.PROMPTS_DIR;
    process.env.CORE_FILES_DIR = path.resolve('/app/data/prompts/core');
    const { MANIFESTS_DIR } = loadPaths();
    expect(MANIFESTS_DIR).toBe(path.join(path.resolve('/app/data/prompts'), 'manifests'));
  });

  it('仓库内回退仍能命中真实 manifests 目录', () => {
    delete process.env.PROMPTS_DIR;
    delete process.env.CORE_FILES_DIR;
    const { MANIFESTS_DIR } = loadPaths();
    expect(MANIFESTS_DIR.replace(/\\/g, '/')).toMatch(/\/prompts\/manifests$/);
    expect(fs.existsSync(MANIFESTS_DIR)).toBe(true);
  });
});
