import fs from 'fs';
import path from 'path';

/**
 * prompts 根目录解析（共享原语，已下沉至 core）。
 *
 * - 容器/自定义部署：优先 PROMPTS_DIR；只给 CORE_FILES_DIR 时取它的父目录。
 * - 仓库内源码与编译产物：`backend/{src,dist}/core` 向上三级即仓库根（`prompts/` 与 backend 同级）。
 *
 * 不能只写死相对路径回退：Docker 镜像把 backend 内容摊平到 /app，编译产物在
 * `/app/dist/core`，向上三级会得到 `/`（见 2026-12-11 全新部署体检：health-center/summary
 * 报 `/prompts/manifests` 不存在）；容器部署需要像 docker-compose 那样提供 PROMPTS_DIR
 * 或 CORE_FILES_DIR。仓库内 `backend/src/core` 与 `backend/dist/core` 向上三级均命中仓库根 prompts/。
 */
const REPO_PROMPTS_DIR = path.resolve(__dirname, '../../../prompts');

export const PROMPTS_ROOT = (() => {
  if (process.env.PROMPTS_DIR) return path.resolve(process.env.PROMPTS_DIR);
  if (process.env.CORE_FILES_DIR) return path.resolve(process.env.CORE_FILES_DIR, '..');
  return REPO_PROMPTS_DIR;
})();

function resolvePromptsChild(rel: string): string {
  const fromRoot = path.join(PROMPTS_ROOT, rel);
  if (fs.existsSync(fromRoot)) return fromRoot;
  const fromRepo = path.join(REPO_PROMPTS_DIR, rel);
  if (fs.existsSync(fromRepo)) return fromRepo;
  return fromRoot;
}

export const MANIFESTS_DIR = path.join(PROMPTS_ROOT, 'manifests');
export const CORE_FILES_DIR = process.env.CORE_FILES_DIR
  ? path.resolve(process.env.CORE_FILES_DIR)
  : resolvePromptsChild('core');
export const ORCHESTRATION_DIR = process.env.ORCHESTRATION_DIR
  ? path.resolve(process.env.ORCHESTRATION_DIR)
  : resolvePromptsChild('orchestration');
export const SKILLS_FILE_PATH = process.env.SKILLS_FILE
  ? path.resolve(process.env.SKILLS_FILE)
  : resolvePromptsChild('skills.yaml');
