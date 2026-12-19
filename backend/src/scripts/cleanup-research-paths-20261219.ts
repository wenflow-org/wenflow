/**
 * 一次性清理 2026-12-19 之前/之前的本研究试验路径。默认 dry-run；--apply 才删除。
 * 保留：全部 12-19 10:20 之后新生成/用户路径 + 唯一 completed 的升力路径。
 */
import 'dotenv/config';
import prisma from '../config/database';
import { deleteLearningPath } from '../services/admin/learning-content.repo';

const KEEP = new Set([
  'lp_1797528696078_ku1idi8', // 唯一 completed 的机翼升力（独立对齐 aligned）
  'lp_1797647065346_1cm3vfo', // Web 请求链路诊断（用户新路径）
  'lp_1797647463541_r6r0qun', // 线性代数向量组（用户新路径）
  'lp_1797647667510_h50fdu5', // 反馈对话（非学科）
  'lp_1797648273411_173j3hs', // 保险决策（非学科）
  'lp_1797649231244_nvaxqck', // AI 产品评审六域（非学科六阶段）
]);

async function main() {
  const apply = process.argv.includes('--apply');
  const paths = await prisma.learning_paths.findMany({ select: { id: true, title: true, status: true, createdAt: true }, orderBy: { createdAt: 'asc' } });
  const keep = paths.filter((p) => KEEP.has(p.id));
  const remove = paths.filter((p) => !KEEP.has(p.id));
  console.log(JSON.stringify({ apply, total: paths.length, keep: keep.map((p) => p.id), removeCount: remove.length, remove: remove.map((p) => ({ id: p.id, title: p.title, status: p.status })) }, null, 2));
  if (!apply) return;
  for (const p of remove) {
    await deleteLearningPath(p.id);
    console.log('[cleaned]', p.id, p.title);
  }
  console.log(JSON.stringify({ cleaned: remove.length, remaining: await prisma.learning_paths.count() }));
}

main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(async () => { await prisma.$disconnect(); });