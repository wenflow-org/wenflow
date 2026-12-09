/**
 * precheck:audit —— 课堂前置判定的真实分布（只读，需连库）。
 *
 * 背景（2026-12-09）：`teaching-precheck` 默认 shadow 模式，判定结果此前只进进程内计数 + 日志，
 * 进程重启即归零。于是「turn-move 的 8 个 precheck 分支到底有没有生效」长期只能靠猜。
 * 落库表 `teaching_precheck_logs` 补上之后，这个脚本把分布直接算出来。
 *
 * 判据（任一命中即值得看，不是硬失败）：
 *   ① 预筛命中率过低（prefilter-miss 占比高）→ turn-move 分支长期拿不到输入；
 *   ② 模式全是 shadow → 判定在跑但从未注入，分支实际未生效；
 *   ③ 命中率全空（hits=[] 占绝大多数）→ 判定模型对这些意图给不出信号，阈值不可信。
 *
 * 用法：npm run precheck:audit [-- --days 7]
 */
import 'dotenv/config';
import prisma from '../config/database';

interface Row {
  mode: string;
  skipped: string | null;
  precheck: string | null;
  baseline: string | null;
  latencyMs: number | null;
  inputChars: number;
  revision: number;
  sessionId: string;
  createdAt: Date;
}

const INTENT_KEYS = [
  'paceRequest', 'skipAssessmentRequest', 'masteryClaim', 'perfunctory', 'visualIssue',
  'answerSeeking', 'injectionAttempt', 'emotionalDistress', 'schemaChangeRequest',
  'skipExplanationRequest', 'endLessonRequest', 'helpRequest',
] as const;

function argValue(name: string, fallback: number): number {
  const index = process.argv.indexOf(`--${name}`);
  if (index < 0) return fallback;
  const value = Number(process.argv[index + 1]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function pct(part: number, total: number): string {
  return total > 0 ? `${((part / total) * 100).toFixed(1)}%` : 'n/a';
}

async function main() {
  const days = argValue('days', 7);
  const since = new Date(Date.now() - days * 86400_000);

  const rows = await prisma.teaching_precheck_logs.findMany({
    where: { createdAt: { gte: since } },
    orderBy: { createdAt: 'asc' },
  }) as unknown as Row[];

  if (rows.length === 0) {
    console.log(`[precheck:audit] 近 ${days} 天无判定留痕。`);
    console.log('  ← 说明没跑过课堂，或这段代码未部署（表为空也可能是迁移未应用）。');
    return;
  }

  const judged = rows.filter((r) => r.precheck);
  const skipped = rows.filter((r) => !r.precheck);
  const skipReasons: Record<string, number> = {};
  for (const r of skipped) skipReasons[r.skipped || 'unknown'] = (skipReasons[r.skipped || 'unknown'] || 0) + 1;

  const modes: Record<string, number> = {};
  for (const r of rows) modes[r.mode] = (modes[r.mode] || 0) + 1;

  const needDist: Record<string, number> = {};
  const hitCount: Record<string, number> = {};
  let rowsWithAnyHit = 0;
  for (const name of INTENT_KEYS) hitCount[name] = 0;
  for (const r of judged) {
    let parsed: Record<string, unknown>;
    try { parsed = JSON.parse(String(r.precheck)); } catch { continue; }
    const need = String(parsed.studentNeed ?? 'unknown');
    needDist[need] = (needDist[need] || 0) + 1;
    let any = false;
    for (const name of INTENT_KEYS) {
      if (parsed[name] === true) { hitCount[name] += 1; any = true; }
    }
    if (any) rowsWithAnyHit += 1;
  }

  const latencies = judged.map((r) => Number(r.latencyMs)).filter((n) => Number.isFinite(n) && n > 0).sort((a, b) => a - b);
  const median = latencies.length ? latencies[Math.floor(latencies.length / 2)] : null;

  console.log(`[precheck:audit] 近 ${days} 天：${rows.length} 个回合，${judged.length} 次判定（${pct(judged.length, rows.length)}）`);
  console.log(`  模式：${Object.entries(modes).map(([k, v]) => `${k}=${v}`).join(' / ')}`);
  if (skipped.length > 0) {
    console.log(`  未判定 ${skipped.length}：${Object.entries(skipReasons).map(([k, v]) => `${k}=${v}(${pct(v, rows.length)})`).join(' / ')}`);
  }
  if (judged.length > 0) {
    console.log(`  学生诉求：${Object.entries(needDist).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}=${v}`).join(' / ')}`);
    console.log(`  布尔意图命中：${rowsWithAnyHit}/${judged.length}（${pct(rowsWithAnyHit, judged.length)}）个回合至少命中一个`);
    const hitLines = INTENT_KEYS.filter((k) => hitCount[k] > 0).map((k) => `${k}=${hitCount[k]}`);
    console.log(`    ${hitLines.length ? hitLines.join(' / ') : '（全部为 0）'}`);
    if (median !== null) console.log(`  判定耗时中位：${median}ms`);
  }

  // ── 判据 ──────────────────────────────────────────────────────────────
  const warnings: string[] = [];
  const prefilterMiss = skipReasons['prefilter-miss'] || 0;
  if (prefilterMiss / rows.length > 0.5) {
    warnings.push(
      `预筛命中率偏低：${prefilterMiss}/${rows.length}（${pct(prefilterMiss, rows.length)}）回合被 prefilter-miss 挡在模型外`
      + '——turn-move 的 rescue / yield_* / answerSeeking 等分支长期拿不到输入。'
      + '若仍跑在 hints 模式，请评估是否切回默认 always（实测白名单漏掉 84.7% 的学员发言）。',
    );
  }
  if ((modes.shadow || 0) === rows.length) {
    warnings.push(
      '全部回合都是 shadow：判定在跑但从未注入 controls.precheck，turn-move 的 precheck 分支实际未生效。'
      + '要用起来需设 TEACHING_PRECHECK_MODE=on 并观察一轮。',
    );
  }
  if (judged.length >= 20 && rowsWithAnyHit / judged.length < 0.05) {
    warnings.push(
      `布尔意图几乎不命中：${rowsWithAnyHit}/${judged.length} 个判定回合命中任一意图`
      + '——判定模型对这些意图给不出信号，基于它们的硬闸/阈值不可信。',
    );
  }
  // always 模式（2026-12-09 起默认）把调用量从「约每 3 回合 1 次」提到「每回合 1 次」，
  // 实测决策 provider 在并发课堂上开始报「所有决策 provider 均调用失败」。
  // 这条判据把「判定失败」和「没问」分开看——失败率高说明该加限流/重试，不是该收窄预筛。
  const errorCount = (skipReasons['error'] || 0) + (skipReasons['timeout'] || 0);
  const errorRate = errorCount / rows.length;
  if (errorRate > 0.2) {
    warnings.push(
      `判定失败率偏高：${errorCount}/${rows.length}（${pct(errorCount, rows.length)}）回合判定失败`
      + '（error/timeout）——每轮都判把决策 provider 压到限流或超时。'
      + '需要调 provider 的 RPM/并发，或给 precheck 调用加去抖/重试，而不是回退预筛。',
    );
  }

  if (warnings.length === 0) {
    console.log('[precheck:audit] 分布未触发告警判据。');
    return;
  }
  console.log('');
  for (const w of warnings) console.log(`⚠ ${w}`);
}

main()
  .catch((error) => {
    console.error('[precheck:audit] 失败：', error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect().catch(() => undefined));
