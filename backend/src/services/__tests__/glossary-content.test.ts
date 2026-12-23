/**
 * 运营术语表数据（GET /api/admin/glossary 真源）回归。
 *
 * 2026-12-21 走查：
 * - 旧导航别名「成就管理→成就定义」已失效（成就收进运营中心），需指向现行导航；
 * - 文档卡片此前只有复制路径、不可点，现在 docs 带 GitHub 外链 url；
 * - 运行时漂移有读数按「需关注」计入检查异常，术语口径需同步，不能再说「只读观测不涉及」；
 * - 健康中心 15 项可检查 + 1 项数据库托管覆盖记录（不是 16 项检查）。
 */
import * as fs from 'fs';
import * as path from 'path';
import { GLOSSARY_DOCS, GLOSSARY_TERMS, buildGlossaryPayload } from '../learning/glossary-content';

const REPO_ROOT = path.resolve(__dirname, '../../../..');

describe('运营术语表数据（glossary-content）', () => {
  it('文档链接：本地文件真实存在，url 指向同一路径的 GitHub 文档页（可点外链）', () => {
    const payload = buildGlossaryPayload();
    expect(payload.docs.length).toBeGreaterThan(0);
    for (const doc of payload.docs) {
      expect(fs.existsSync(path.join(REPO_ROOT, doc.path))).toBe(true);
      expect(doc.url).toBe(`https://github.com/wenflow-org/wenflow/blob/main/${doc.path}`);
    }
    // 保留给前端渲染的字段结构：title/path/desc/url 都在
    for (const doc of GLOSSARY_DOCS) {
      expect(typeof doc.title).toBe('string');
      expect(typeof doc.desc).toBe('string');
    }
  });

  it('已掌握知识点的导航别名：指向现行「运营中心 → 成就 → 成就定义」，不残留旧两级路径', () => {
    const term = GLOSSARY_TERMS.find((t) => t.term === '已掌握知识点');
    expect(term?.where).toBe('运营中心 → 成就 → 成就定义');
    expect(JSON.stringify(GLOSSARY_TERMS)).not.toContain('成就管理→成就定义');
  });

  it('运行时漂移术语与新口径一致：有漂移按「需关注」计入异常', () => {
    const drift = GLOSSARY_TERMS.find((t) => t.term === '遥测漂移（运行时漂移）');
    const runtime = GLOSSARY_TERMS.find((t) => t.term === 'runtime-prompt');
    expect(drift?.def).toContain('需关注');
    expect(drift?.def).toContain('计入健康检查异常');
    expect(runtime?.def).toContain('warn');
    const center = GLOSSARY_TERMS.find((t) => t.term === '健康中心');
    expect(center?.def).toContain('15 项可检查项 + 1 项数据库托管覆盖记录');
  });
});
