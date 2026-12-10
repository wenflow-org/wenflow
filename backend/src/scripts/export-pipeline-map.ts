/**
 * 全管线地图导出 CLI：`npm run pipeline:map` / `pipeline:map:check`。
 * 实现见 services/prompt-manifest/pipeline-map.ts（scripts 只留纯运维入口）。
 */
import * as fs from 'fs';
import * as path from 'path';
import { buildPipelineMap, renderPipelineMarkdown, renderPromptsMarkdown } from '../services/prompt-manifest/pipeline-map';

/**
 * 生成物不写代码行号（2026-12-10）。
 *
 * 定义源里的 `file.ts:136` 指针由 `learner.definition.chain.test.ts` 校验真实性，保留精度；
 * 但把它原样写进 doc/ 生成物后，任何人在该文件靠前位置加几行都会让 `pipeline:map:check` 变红
 * （2026-12-10 实际发生过：schedulers.ts 注册点 128→136）。生成物只需要「指到哪个文件」，
 * 行号留在定义源与链测试里查。
 */
function withoutLinePointers(content: string): string {
  return content.replace(/([\w./-]+\.(?:ts|tsx|mts|cts|vue|mjs|js)):\d+(?:-\d+)?/g, '$1');
}

function main(): void {
  const check = process.argv.includes('--check');
  const root = path.resolve(__dirname, '..', '..', '..');
  const markdownPath = path.join(root, 'doc', 'PIPELINE_MAP.md');
  const jsonPath = path.join(root, 'doc', 'pipeline-map.json');
  const promptsPath = path.join(root, 'doc', 'PIPELINE_PROMPTS.md');

  const map = buildPipelineMap();
  const markdown = withoutLinePointers(renderPipelineMarkdown(map));
  const json = withoutLinePointers(JSON.stringify(map, null, 2) + '\n');
  const prompts = withoutLinePointers(renderPromptsMarkdown(map));

  const artifacts: Array<[string, string]> = [
    ['doc/PIPELINE_MAP.md', markdown],
    ['doc/pipeline-map.json', json],
    ['doc/PIPELINE_PROMPTS.md', prompts],
  ];

  if (check) {
    const drift: string[] = [];
    for (const [rel, content] of artifacts) {
      const file = path.join(root, rel);
      const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
      if (current !== content) drift.push(rel);
    }
    if (drift.length) {
      console.error(`[pipeline-map] 生成物已过期：${drift.join('、')}`);
      console.error('[pipeline-map] 运行 npm --prefix backend run pipeline:map 重新生成。');
      process.exit(1);
    }
    console.log('[pipeline-map] 生成物与源一致。');
    return;
  }

  fs.writeFileSync(markdownPath, markdown);
  fs.writeFileSync(jsonPath, json);
  fs.writeFileSync(promptsPath, prompts);
  console.log(`[pipeline-map] 已生成：doc/PIPELINE_MAP.md / doc/pipeline-map.json / doc/PIPELINE_PROMPTS.md`);
  console.log(`[pipeline-map] 共 ${map.stages.length} 阶段 / ${map.prompts.length} 个 Skill 条目，其中 ${map.counts.prompts} 篇提示词正文。`);
}

main();
