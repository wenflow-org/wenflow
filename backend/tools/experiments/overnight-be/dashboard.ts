/**
 * E3：离线指标看板（HTML + Markdown 生成，纯函数）。
 *
 * 这是内部评审看板（静态文件），不是产品前端页面，不改产品代码。
 * 数据源：压力校准评估 JSON、旧/新课回放 JSON、DB teaching_sessions 汇总、E2 队列 JSON。
 */
import { E1_MIN_PAIRS } from './pressure-schema';
import type { PressureEvaluationResult } from './pressure-calibration';
import type { DelayedVerificationQueue } from './delayed-verification';
import type { LessonSummary, ReplayView } from './replay';

export interface RetentionProbeSummary { pending: number; expired: number; answered: number; other: number; total: number }
export interface E1Status { enrolledPairs: number; requiredPairs: number; topics: number; executed: boolean }

export interface DashboardModel {
  generatedAt: string;
  calibration: PressureEvaluationResult | null;
  calibration24: PressureEvaluationResult | null;
  calibrationDataset: string;
  replay: ReplayView | null;
  lessonSummary: LessonSummary | null;
  delayedQueue: DelayedVerificationQueue | null;
  retentionProbe: RetentionProbeSummary | null;
  e1Status: E1Status;
  selftestAvailable: boolean;
}

export function buildDashboardModel(partial: Partial<DashboardModel> & { generatedAt: string }): DashboardModel {
  return {
    generatedAt: partial.generatedAt,
    calibration: partial.calibration ?? null,
    calibration24: partial.calibration24 ?? null,
    calibrationDataset: partial.calibrationDataset ?? 'dev.db（默认排除 virtual/admin）',
    replay: partial.replay ?? null,
    lessonSummary: partial.lessonSummary ?? null,
    delayedQueue: partial.delayedQueue ?? null,
    retentionProbe: partial.retentionProbe ?? null,
    e1Status: partial.e1Status ?? { enrolledPairs: 0, requiredPairs: E1_MIN_PAIRS, topics: 0, executed: false },
    selftestAvailable: partial.selftestAvailable ?? false,
  };
}

export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const fmt = (n: number | null | undefined, digits = 3): string => (n === null || n === undefined || !Number.isFinite(n) ? '—' : n.toFixed(digits));
const pct = (n: number | null | undefined): string => (n === null || n === undefined ? '—' : `${(n * 100).toFixed(1)}%`);
const esc = escapeHtml;

function calibrationStatusLabel(status: string): string {
  return status === 'insufficient_data' ? '数据不足（insufficient_data）' : '仅描述（min_sample_met_descriptive_only）';
}

// ── Markdown ─────────────────────────────────────────────────────────────────
export function renderDashboardMarkdown(model: DashboardModel): string {
  const lines: string[] = [];
  lines.push('# Wenflow 夜间效果/评估看板（E3，离线生成）');
  lines.push('');
  lines.push(`> 生成时间：${model.generatedAt} ｜ 静态内部看板（非产品前端）｜ 数据：${model.calibrationDataset}`);
  lines.push('> 口径：只评估、不调参；不改 LSS/KTL/LF/LSB/ACWR 公式/阈值；虚拟学习者与合成夹具不作为人类校准证据；旧/新课回放非随机 N=3，不是 A/B。');
  lines.push('');

  lines.push('## A. 压力/疲劳校准（B1）');
  lines.push('');
  const cal = model.calibration;
  if (!cal) {
    lines.push('- 尚无校准评估结果（先运行 `collect-pressure.ts` + `evaluate-pressure.ts`）。');
  } else {
    lines.push(`- 预注册：\`${cal.preregId}\`；主分析窗口 ${cal.horizonHours}h；最低样本 ${cal.minSample}（learner 级）`);
    lines.push(`- **gate = \`${cal.gate.status}\` / \`${cal.gate.verdict}\`；canChangeFormula = ${String(cal.gate.canChangeFormula)}**`);
    lines.push(`- 主分析 learner 级 n=${cal.gate.primaryN} / ${cal.gate.minSample}；events=${cal.primary.events}；闭合窗口=${cal.coverage.outcomesClosed}/${cal.coverage.outcomesForHorizon}；eligible 快照=${cal.coverage.snapshotsEligible}/${cal.coverage.snapshotsTotal}；冷启动快照=${cal.coverage.coldStartRows}`);
    for (const r of cal.gate.reasons) lines.push(`  - gate reason：${r}`);
    lines.push('');
    lines.push('| 分数（主分析） | 角色 | n | events | AUROC | 95% CI | n≥门槛 |');
    lines.push('|---|---|---:|---:|---:|---|---|');
    for (const s of cal.primary.scores) lines.push(`| ${s.label} | ${s.role === 'existing_state' ? '现有' : '朴素基线'} | ${s.n} | ${s.events} | ${fmt(s.auroc)} | ${s.ci95 ? `[${fmt(s.ci95[0])}, ${fmt(s.ci95[1])}]` : '—'} | ${s.minSampleMet ? '是' : '否'} |`);
    lines.push('');
    lines.push('| fatigueRisk 档 | n | events | 发生率 | 95% CI | n≥门槛 |');
    lines.push('|---|---:|---:|---:|---|---|');
    for (const b of cal.primary.byFatigueBand) lines.push(`| ${b.band} | ${b.n} | ${b.events} | ${pct(b.rate)} | ${b.ci95 ? `${pct(b.ci95[0])}–${pct(b.ci95[1])}` : '—'} | ${b.sufficient ? '是' : '否'} |`);
    lines.push('');
    if (cal.earlyHorizon) lines.push(`- 24h 早期描述性副结局（learner 级）：n=${cal.earlyHorizon.learnerLatest.n}，events=${cal.earlyHorizon.learnerLatest.events}，status=${model.calibration24?.gate.status ?? '—'}`);
    lines.push(`- 详细报告：\`pressure-calibration.md\`（24h：\`pressure-calibration-24h.md\`）；合成夹具自检：\`${model.selftestAvailable ? 'data/selftest/（明确标注 SYNTHETIC-FIXTURE-NOT-EVIDENCE）' : '未运行'}\``);
  }
  lines.push('');

  lines.push('## B. 旧/新课回放（E3）');
  lines.push('');
  const replay = model.replay;
  if (!replay) {
    lines.push('- 未找到回放产物（`course-reform-comparison.json`）。');
  } else {
    lines.push(`- 来源：\`p1-human-browser/course-reform-comparison.json\`（at=${replay.at ?? '—'}）；**noteIsRandomizedAb=false**（非随机 N=3，不是 A/B）。`);
    if (replay.note) lines.push(`- 原说明：${replay.note}`);
    lines.push('');
    lines.push('| 会话 | evidenceMode | met | independent / required | dialogueEvidence | covered / missing | 回合 | 时长(min) | awaiting@closure | flags |');
    lines.push('|---|---|---|---:|---:|---:|---:|---:|---|---|');
    for (const s of replay.sessions) lines.push(`| ${s.label} | **${s.evidenceMode}** | ${s.met === null ? '—' : String(s.met)} | ${s.independentCount ?? '—'} / ${s.requiredIndependent ?? '—'} | ${s.dialogueEvidenceCount ?? '—'} | ${s.coveredCount} / ${s.missingCount} | ${s.teachingTurns ?? '—'} | ${s.durationMin ?? '—'} | ${s.awaitingAtClosure === null ? '—' : String(s.awaitingAtClosure)} | ${s.flags.length ? s.flags.join(', ') : '—'} |`);
    lines.push('');
    lines.push(`- task20 自动核对：${replay.checksPassed}/${replay.checksTotal} PASS`);
    for (const c of replay.checks) lines.push(`  - [${c.pass ? 'PASS' : 'FAIL'}] ${c.name}`);
  }
  lines.push('');

  lines.push('## C. evidenceMode 可见性（DB teaching_sessions）');
  lines.push('');
  const ls = model.lessonSummary;
  if (!ls) {
    lines.push('- 未读取 DB 会话汇总。');
  } else {
    lines.push(`- 总会话 ${ls.total}；按状态：${Object.entries(ls.byStatus).map(([k, v]) => `${k}=${v}`).join('，')}`);
    lines.push(`- evidenceMode：v2=${ls.byEvidenceMode.v2}，未标记/unset=${ls.byEvidenceMode.unset}（历史未分配统一记 unset，不伪称 legacy）；completed 中 v2=${ls.completedByEvidenceMode.v2}，unset=${ls.completedByEvidenceMode.unset}；涉及 learner（v2）=${ls.learnersWithV2}`);
    if (ls.v2Sessions.length > 0) {
      lines.push('');
      lines.push('| v2 会话（短引用） | 状态 | 开始时间 |');
      lines.push('|---|---|---|');
      for (const s of ls.v2Sessions) lines.push(`| ${s.sessionRef} | ${s.status} | ${s.startAt} |`);
    }
    lines.push('');
    lines.push('- 说明：当前 evidenceMode 落于 `teachingState.sessionArtifacts.lessonReport.evidenceMode`（兼容顶层 `teachingState.evidenceMode`）；本看板让它在离线汇总中可见，未新增产品前端页面。');
  }
  lines.push('');

  lines.push('## D. 7 天延迟迁移验证队列（E2）');
  lines.push('');
  const q = model.delayedQueue;
  if (!q) {
    lines.push('- 尚未生成延迟验证队列（运行 `e2-queue.ts`）。');
  } else {
    lines.push(`- 队列口径：首次独立正确迁移证据后 **${q.delayDays} 天**（+${q.windowDays} 天窗口）；writeback=not_applied（回写掌握待 C6/C3 定义）；**与 24–72h retention-probe 分开统计**。`);
    lines.push(`- 扫描 evidence ${q.counts.evidenceRowsScanned} 行；qualifying=${q.counts.qualifyingEvidence}；candidates=${q.counts.candidates}（upcoming=${q.counts.upcoming}，due=${q.counts.due}，missed=${q.counts.missed}；skippedNotQualifying=${q.counts.skippedNotQualifying}，skippedMissingConcept=${q.counts.skippedMissingConcept}）`);
    if (q.candidates.length > 0) {
      lines.push('');
      lines.push('| candidate | concept | learnedAt | dueAt | bucket |');
      lines.push('|---|---|---|---|---|');
      for (const c of q.candidates) lines.push(`| ${c.candidateId} | ${c.conceptKey ?? c.conceptRef} | ${c.learnedAt} | ${c.dueAt} | ${c.bucket} |`);
    }
    lines.push('');
    lines.push(`- 对照：既有 retention-probe（24–72h，非 7 天）共 ${model.retentionProbe ? model.retentionProbe.total : '—'} 条：${model.retentionProbe ? `pending=${model.retentionProbe.pending}，expired=${model.retentionProbe.expired}，answered=${model.retentionProbe.answered}` : '—'}`);
  }
  lines.push('');

  lines.push('## E. 预注册与执行状态');
  lines.push('');
  lines.push(`- B3 建议层实验预注册：\`prereg/PREREG-PRESSURE-B3-20261220.md\`（未启动：需真实数据与人工金标）。`);
  lines.push(`- E1 多主题配对 A/B：预注册 \`prereg/PREREG-AB-E1-20261220.md\`；执行：enrolledPairs=${model.e1Status.enrolledPairs}/${model.e1Status.requiredPairs}，topics=${model.e1Status.topics}，executed=${String(model.e1Status.executed)} → **未执行（0 入组；不伪造）**。`);
  lines.push('- E2 设计：`prereg/E2-7DAY-VERIFICATION-DESIGN.md`；B2 设计原型：`prereg/UX-B2-DESIGN.md` + `ux-b2-prototype.html`。');
  lines.push('');
  return lines.join('\n');
}

// ── HTML ─────────────────────────────────────────────────────────────────────
const CSS = [
  ':root{--bg:#f5f7fa;--card:#fff;--ink:#1c2430;--muted:#5b6778;--line:#dde3ea;--accent:#2457a6;--warn:#b45309;--bad:#b91c1c;--ok:#15803d;--chip:#eef3fb}',
  '*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font-family:system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif;line-height:1.55}',
  'main{max-width:1180px;margin:0 auto;padding:28px 20px 56px}h1{font-size:25px;margin:0 0 6px}h2{font-size:18px;margin:30px 0 10px;padding-bottom:6px;border-bottom:2px solid var(--line)}h3{font-size:15px;margin:18px 0 8px}',
  '.meta{color:var(--muted);font-size:13px}.banner{background:#fff7ed;border:1px solid #fed7aa;border-radius:10px;padding:12px 14px;margin:14px 0;font-size:13px;color:#7c2d12}',
  '.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:10px;margin:12px 0}.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:10px 12px}.card .k{font-size:12px;color:var(--muted)}.card .v{font-size:21px;font-weight:650;margin-top:2px}',
  '.pill{display:inline-block;border-radius:999px;padding:2px 10px;font-size:12px;font-weight:600;background:var(--chip);color:var(--accent)}.pill.warn{background:#fef3c7;color:#92400e}.pill.bad{background:#fee2e2;color:var(--bad)}.pill.ok{background:#dcfce7;color:var(--ok)}',
  'table{width:100%;border-collapse:collapse;background:var(--card);border:1px solid var(--line);border-radius:8px;font-size:13px;margin:8px 0 14px;overflow:hidden}th,td{padding:7px 9px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}th{background:#f0f4f9;font-weight:600;font-size:12px}td.num,th.num{text-align:right;font-variant-numeric:tabular-nums}tr:last-child td{border-bottom:none}',
  '.flag{display:inline-block;background:#fef3c7;color:#92400e;border-radius:5px;padding:1px 6px;margin:1px 3px 1px 0;font-size:11px;font-family:ui-monospace,Consolas,monospace}.note{font-size:12.5px;color:var(--muted)}',
  'ul{padding-left:20px;margin:6px 0}code{background:#eef1f5;border-radius:4px;padding:1px 5px;font-size:12px;font-family:ui-monospace,Consolas,monospace}.ok{color:var(--ok)}.bad{color:var(--bad)}',
  'footer{margin-top:34px;font-size:12px;color:var(--muted);border-top:1px solid var(--line);padding-top:10px}',
].join('');

export function renderDashboardHtml(model: DashboardModel): string {
  const h: string[] = [];
  h.push('<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">');
  h.push('<title>Wenflow 夜间效果/评估看板（离线）</title>');
  h.push(`<style>${CSS}</style></head><body><main>`);
  h.push('<h1>Wenflow 夜间效果 / 评估看板</h1>');
  h.push(`<div class="meta">生成时间：${esc(model.generatedAt)} ｜ 离线静态看板（非产品前端）｜ 数据：${esc(model.calibrationDataset)}</div>`);
  h.push('<div class="banner"><b>口径：</b>只评估、不调参；不改 LSS/KTL/LF/LSB/ACWR 公式或阈值。虚拟学习者与合成夹具不作为人类校准证据（合成夹具自检在单独的 <code>data/selftest/</code>，不进入本看板数字）。旧/新课回放为非随机 N=3，<b>不是 A/B</b>。任何压力信号都不得恢复为学习硬闸。</div>');

  // A. Pressure calibration
  h.push('<h2>A. 压力 / 疲劳校准（B1）</h2>');
  const cal = model.calibration;
  if (!cal) {
    h.push('<p class="note">尚无校准评估结果。先运行 <code>collect-pressure.ts</code> 与 <code>evaluate-pressure.ts</code>。</p>');
  } else {
    const insufficient = cal.gate.status === 'insufficient_data';
    h.push(`<p><span class="pill ${insufficient ? 'bad' : 'ok'}">${esc(calibrationStatusLabel(cal.gate.status))}</span> &nbsp;<span class="pill">${esc(cal.gate.verdict)}</span> &nbsp;<span class="pill">canChangeFormula=${esc(String(cal.gate.canChangeFormula))}</span></p>`);
    h.push('<div class="cards">');
    h.push(`<div class="card"><div class="k">主分析 learner 级 n</div><div class="v">${cal.gate.primaryN} / ${cal.gate.minSample}</div></div>`);
    h.push(`<div class="card"><div class="k">主结局 events</div><div class="v">${cal.primary.events}</div></div>`);
    h.push(`<div class="card"><div class="k">${cal.horizonHours}h 闭合窗口</div><div class="v">${cal.coverage.outcomesClosed} / ${cal.coverage.outcomesForHorizon}</div></div>`);
    h.push(`<div class="card"><div class="k">eligible 快照</div><div class="v">${cal.coverage.snapshotsEligible} / ${cal.coverage.snapshotsTotal}</div></div>`);
    h.push(`<div class="card"><div class="k">冷启动快照</div><div class="v">${cal.coverage.coldStartRows}</div></div>`);
    h.push('</div>');
    if (cal.gate.reasons.length > 0) {
      h.push('<ul>' + cal.gate.reasons.map((r) => `<li>${esc(r)}</li>`).join('') + '</ul>');
    }
    h.push('<h3>主分析：区分度与朴素基线（learner 级，每 learner 最新可用快照）</h3>');
    h.push('<table><thead><tr><th>分数</th><th>角色</th><th class="num">n</th><th class="num">events</th><th class="num">AUROC</th><th>95% CI</th><th>n≥门槛</th></tr></thead><tbody>');
    for (const s of cal.primary.scores) {
      h.push(`<tr><td>${esc(s.label)}</td><td>${s.role === 'existing_state' ? '现有状态' : '朴素基线'}</td><td class="num">${s.n}</td><td class="num">${s.events}</td><td class="num">${fmt(s.auroc)}</td><td>${s.ci95 ? `[${fmt(s.ci95[0])}, ${fmt(s.ci95[1])}]` : '—'}</td><td>${s.minSampleMet ? '是' : '否'}</td></tr>`);
    }
    h.push('</tbody></table>');
    h.push('<h3>按现有 fatigueRisk 档的结局发生率（Wilson 95% CI）</h3>');
    h.push('<table><thead><tr><th>档</th><th class="num">n</th><th class="num">events</th><th class="num">发生率</th><th>95% CI</th><th>n≥门槛</th></tr></thead><tbody>');
    for (const b of cal.primary.byFatigueBand) {
      h.push(`<tr><td>${esc(b.band)}</td><td class="num">${b.n}</td><td class="num">${b.events}</td><td class="num">${pct(b.rate)}</td><td>${b.ci95 ? `${pct(b.ci95[0])}–${pct(b.ci95[1])}` : '—'}</td><td>${b.sufficient ? '是' : '否'}</td></tr>`);
    }
    h.push('</tbody></table>');
    h.push(`<p class="note">档位单调性：${cal.primary.bandMonotonic === null ? '—（三档均需 n≥' + cal.minStratum + '，当前样本不足）' : cal.primary.bandMonotonic ? '单调' : '非单调（评审失效信号）'}；high vs 非 high：${pct(cal.primary.highVsNonHigh.high.rate)} vs ${pct(cal.primary.highVsNonHigh.nonHigh.rate)}（riskRatio=${fmt(cal.primary.highVsNonHigh.riskRatio)}）。</p>`);
    if (cal.earlyHorizon) {
      h.push(`<h3>24h 早期描述性副结局（不与 72h 主结局混算）</h3><p class="note">learner 级 n=${cal.earlyHorizon.learnerLatest.n}，events=${cal.earlyHorizon.learnerLatest.events}，gate=${esc(model.calibration24?.gate.status ?? '—')}。${esc(cal.earlyHorizon.note)}</p>`);
    }
    h.push('<p class="note">详细：<code>data/pressure-calibration.md</code> / <code>data/pressure-calibration-24h.md</code>；24h 与 72h 均不改变公式/阈值。' + (model.selftestAvailable ? ' 合成夹具自检：<code>data/selftest/</code>（标注 SYNTHETIC-FIXTURE-NOT-EVIDENCE，不进本看板数字）。' : '') + '</p>');
  }

  // B. Replay
  h.push('<h2>B. 旧 / 新课回放（E3）</h2>');
  const replay = model.replay;
  if (!replay) {
    h.push('<p class="note">未找到回放产物 <code>course-reform-comparison.json</code>。</p>');
  } else {
    h.push(`<div class="banner"><b>不是随机 A/B：</b>${esc(replay.note || '非随机 N=3；教材、阶段、KC 不同，学员回答为脚本模拟。')}</div>`);
    h.push('<table><thead><tr><th>会话</th><th>evidenceMode</th><th>met</th><th class="num">independent / required</th><th class="num">dialogueEvidence</th><th class="num">covered / missing</th><th class="num">回合</th><th class="num">时长 min</th><th>awaiting@closure</th><th>flags</th></tr></thead><tbody>');
    for (const s of replay.sessions) {
      h.push(`<tr><td>${esc(s.label)}</td><td><b>${esc(s.evidenceMode)}</b></td><td>${s.met === null ? '—' : String(s.met)}</td><td class="num">${s.independentCount ?? '—'} / ${s.requiredIndependent ?? '—'}</td><td class="num">${s.dialogueEvidenceCount ?? '—'}</td><td class="num">${s.coveredCount} / ${s.missingCount}</td><td class="num">${s.teachingTurns ?? '—'}</td><td class="num">${s.durationMin ?? '—'}</td><td>${s.awaitingAtClosure === null ? '—' : String(s.awaitingAtClosure)}</td><td>${s.flags.map((f) => `<span class="flag">${esc(f)}</span>`).join('') || '—'}</td></tr>`);
    }
    h.push('</tbody></table>');
    h.push(`<p>task20 自动核对：<b>${replay.checksPassed}/${replay.checksTotal} PASS</b></p><ul>` + replay.checks.map((c) => `<li><span class="${c.pass ? 'ok' : 'bad'}">[${c.pass ? 'PASS' : 'FAIL'}]</span> <code>${esc(c.name)}</code></li>`).join('') + '</ul>');
  }

  // C. evidenceMode visibility
  h.push('<h2>C. evidenceMode 可见性（DB teaching_sessions 汇总）</h2>');
  const ls = model.lessonSummary;
  if (!ls) {
    h.push('<p class="note">未读取 DB 会话汇总。</p>');
  } else {
    h.push('<div class="cards">');
    h.push(`<div class="card"><div class="k">会话总数</div><div class="v">${ls.total}</div></div>`);
    h.push(`<div class="card"><div class="k">evidenceMode=v2</div><div class="v">${ls.byEvidenceMode.v2}</div></div>`);
    h.push(`<div class="card"><div class="k">未标记 / unset</div><div class="v">${ls.byEvidenceMode.unset}</div></div>`);
    h.push(`<div class="card"><div class="k">涉及 learner（v2）</div><div class="v">${ls.learnersWithV2}</div></div>`);
    h.push('</div>');
    h.push(`<p class="note">按状态：${Object.entries(ls.byStatus).map(([k, v]) => `<code>${esc(k)}</code>=${v}`).join('，')}。completed 中 v2=${ls.completedByEvidenceMode.v2}、unset=${ls.completedByEvidenceMode.unset}。历史未分配统一记 unset，不伪称 legacy。</p>`);
    if (ls.v2Sessions.length > 0) {
      h.push('<table><thead><tr><th>v2 会话（短引用）</th><th>状态</th><th>开始时间</th></tr></thead><tbody>' + ls.v2Sessions.map((s) => `<tr><td><code>${esc(s.sessionRef)}</code></td><td>${esc(s.status)}</td><td>${esc(s.startAt)}</td></tr>`).join('') + '</tbody></table>');
    }
    h.push('<p class="note">说明：当前 evidenceMode 落于 <code>teachingState.sessionArtifacts.lessonReport.evidenceMode</code>（兼容顶层 <code>teachingState.evidenceMode</code>）；本看板只做离线展示，未改产品前端。</p>');
  }

  // D. Delayed verification queue
  h.push('<h2>D. 7 天延迟迁移验证队列（E2）</h2>');
  const q = model.delayedQueue;
  if (!q) {
    h.push('<p class="note">尚未生成延迟验证队列（运行 <code>e2-queue.ts</code>）。</p>');
  } else {
    h.push(`<p class="note">口径：首次独立正确迁移证据后 <b>${q.delayDays} 天</b>（+${q.windowDays} 天窗口）；<code>writeback=not_applied</code>（回写掌握待 C6/C3 定义）；与 24–72h retention-probe 分开统计，不合并。</p>`);
    h.push('<div class="cards">');
    h.push(`<div class="card"><div class="k">candidates</div><div class="v">${q.counts.candidates}</div></div>`);
    h.push(`<div class="card"><div class="k">upcoming / due / missed</div><div class="v">${q.counts.upcoming} / ${q.counts.due} / ${q.counts.missed}</div></div>`);
    h.push(`<div class="card"><div class="k">qualifying evidence</div><div class="v">${q.counts.qualifyingEvidence} / ${q.counts.evidenceRowsScanned}</div></div>`);
    h.push('</div>');
    if (q.candidates.length > 0) {
      h.push('<table><thead><tr><th>candidate</th><th>concept</th><th>learnedAt</th><th>dueAt</th><th>bucket</th></tr></thead><tbody>' + q.candidates.map((c) => `<tr><td><code>${esc(c.candidateId)}</code></td><td>${esc(c.conceptKey ?? c.conceptRef)}</td><td>${esc(c.learnedAt)}</td><td>${esc(c.dueAt)}</td><td>${esc(c.bucket)}</td></tr>`).join('') + '</tbody></table>');
    }
    const rp = model.retentionProbe;
    h.push(`<p class="note">对照（不同口径）：既有 24–72h retention-probe 共 ${rp ? rp.total : '—'} 条${rp ? `（pending=${rp.pending}，expired=${rp.expired}，answered=${rp.answered}）` : ''}。</p>`);
  }

  // E. Prereg status
  h.push('<h2>E. 预注册与执行状态</h2>');
  h.push('<ul>');
  h.push('<li><b>B3 建议层实验预注册</b>：<code>prereg/PREREG-PRESSURE-B3-20261220.md</code>（未启动；需真实数据 + 人工金标）。</li>');
  h.push(`<li><b>E1 多主题配对 A/B</b>：<code>prereg/PREREG-AB-E1-20261220.md</code>；执行：enrolledPairs=<b>${model.e1Status.enrolledPairs}/${model.e1Status.requiredPairs}</b>，topics=${model.e1Status.topics}，executed=<b>${String(model.e1Status.executed)}</b> → 未执行（不伪造）。</li>`);
  h.push('<li><b>E2 设计</b>：<code>prereg/E2-7DAY-VERIFICATION-DESIGN.md</code>；<b>B2 设计原型</b>：<code>prereg/UX-B2-DESIGN.md</code> + <code>prereg/ux-b2-prototype.html</code>。</li>');
  h.push('</ul>');
  h.push('<footer>离线看板由 <code>backend/tools/experiments/overnight-be/e3-dashboard.ts</code> 生成；源文件：<code>pressure-calibration*.json</code>、<code>e2-queue.json</code>、<code>course-reform-comparison.json</code>、dev.db（只读）。非产品前端；不写库；不改公式/阈值。</footer>');
  h.push('</main></body></html>');
  return h.join('\n');
}
