/**
 * referee.ts --mode=judge.ts —— 课堂级独立 LLM 评审跑数器（2026-11-13 mini-batch 第 2 步）。
 *
 * 为什么要有它：simulation-referee 只看 publicTrace——板书/图文载荷、逐轮脚手架、
 * 收束产出这些课堂内部证据它拿不到（u07/u17 的 TEACHING_BOARD_UNVERifiable 误报根源）。
 * 本脚本对黑盒 mini-batch 的**每一节课**调 skill:teaching-classroom-judge，产出与 referee
 * 同构的病历单（code/severity/evidenceIds），并做跨样本归一聚类（≥2 例或 critical 才进修复）。
 *
 * 输入：mini-batch run 目录里的 result.json（拿 caseId/userId/sessionId）；
 * 证据：teaching_session_messages（含学习者真实可见的 figures/板书载荷）+ teaching_sessions.wrapup。
 * 输出：<run-dir>/classrooms/<caseId>/<teachingSessionId>.json + classrooms-summary.json + classroom-report.md
 *
 * 用法：
 *   npx ts-node --transpile-only scripts/referee.ts --mode=judge.ts --run-dir=.runtime/referee-minibatch/2026-11-13
 *   npx ts-node --transpile-only scripts/referee.ts --mode=judge.ts --run-dir=... --cases=u01-labor-contract,u17-http-cache-concurrency
 * 断点续跑：已存在的 classrooms/<caseId>/<sessionId>.json 直接跳过。
 */
import * as fs from 'fs';
import * as path from 'path';
import { PrismaClient } from '@prisma/client';
import { runWithContext } from '../../gateway/api-gateway/context';
import { executeClassroomQualityJudge, type ClassroomJudgeTranscriptTurn, type ClassroomQualityJudgeInput, type ClassroomQualityJudgeOutput } from '../../skills/teaching-classroom-judge';

const prisma = new PrismaClient();

function arg(name: string, fallback = ''): string {
  const hit = process.argv.find(a => a.startsWith(`--${name}=`) && !a.startsWith('--mode='));
  return hit ? hit.slice(name.length + 3) : fallback;
}
function readJson<T>(p: string, fallback: T): T {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')) as T; } catch { return fallback; }
}
function writeJson(p: string, value: unknown) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, `${JSON.stringify(value, null, 2)}\n`);
}
function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' ? value as Record<string, unknown> : {};
}
function clip(value: unknown, n: number): string {
  const s = String(value ?? '').trim();
  return s.length > n ? `${s.slice(0, n)}…` : s;
}
function log(caseId: string | null, line: string) {
  console.log(`[${new Date().toISOString()}]${caseId ? `[${caseId}]` : ''} ${line}`);
}

const backendRoot = path.resolve(__dirname, '..', '..', '..');
const runRoot = path.resolve(backendRoot, arg('run-dir', path.join('.runtime', 'referee-minibatch', '2026-11-13')));
const casesFilter = arg('cases').split(',').map(s => s.trim()).filter(Boolean);
const force = process.argv.includes('--force');
const concurrency = Math.max(1, Number(arg('concurrency', '2')) || 2);
const judgeModel = (arg('judge-model') || process.env.EVAL_JUDGE_MODEL || '').trim() || undefined;
const CONTENT_CLIP = Math.max(200, Number(arg('content-clip', '900')) || 900);
const BOARD_CLIP = Math.max(100, Number(arg('board-clip', '700')) || 700);

/** 通用 spec 文本抽取：不依赖特定图型结构（split-compare/concept-map 的条目不在行列标签里） */
function collectSpecTexts(spec: unknown, limit = 24, itemClip = 60): string | null {
  if (!spec || typeof spec !== 'object') return null;
  const skipKeys = new Set(['tone', 'palette', 'engine', 'why', 'source', 'kind']);
  const out: string[] = [];
  const walk = (value: unknown, path: string, depth: number) => {
    if (depth > 6 || out.length >= limit) return;
    if (typeof value === 'string') {
      const t = value.trim();
      if (t.length >= 2) out.push(`${path}:${clip(t, itemClip)}`);
      return;
    }
    if (Array.isArray(value)) {
      value.forEach((item: unknown, i: number) => {
        if (item && typeof item === 'object' && typeof (item as Record<string, unknown>).text === 'string') {
          const itemRecord = item as Record<string, unknown>;
          const t = String(itemRecord.text).trim();
          if (t.length >= 2) out.push(`${path}[${i}]${itemRecord.label ? `(${clip(String(itemRecord.label), 20)})` : ''}:${clip(t, itemClip)}`);
          return;
        }
        walk(item, `${path}[${i}]`, depth + 1);
      });
      return;
    }
    if (value && typeof value === 'object') {
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        if (skipKeys.has(k)) continue;
        walk(v, path ? `${path}.${k}` : k, depth + 1);
      }
    }
  };
  walk(spec, '', 0);
  return out.length ? out.join('；') : null;
}

/** 图文载荷 → 评审可读的紧凑文本（保留行列标签/图例/高亮格，裁剪字节） */
function digestFigures(figures: unknown, latestBoardRevision: number | null = null): string | null {
  if (!Array.isArray(figures) || !figures.length) return null;
  const parts = figures.slice(0, 3).map((fig: unknown, i: number) => {
    const figRecord = asRecord(fig);
    const spec = asRecord(figRecord.spec);
    const boardRevision = figRecord.boardRevision;
    const superseded = figRecord.board === true
      && typeof boardRevision === 'number'
      && latestBoardRevision !== null
      && boardRevision < latestBoardRevision;
    const rows = Array.isArray(spec.rowLabels) ? spec.rowLabels.map((r: unknown) => String(r)) : [];
    const cols = Array.isArray(spec.colLabels) ? spec.colLabels.map((c: unknown) => String(c)) : [];
    const cells = Array.isArray(spec.cells)
      ? spec.cells.map((c: unknown) => {
          const cell = asRecord(c);
          return `${(cell.r ?? '?') as string},${(cell.c ?? '?') as string}${cell.tone ? `(${cell.tone as string})` : ''}`;
        }).join(' ')
      : '';
    // 露出状态（2026-11-26 阶段协议外审）：评审要能判断「老师是否讲了板上还没露出的行」，
    // 只给行列与标记格看不见骨架态；T/F 逐行标出，判官据此对正文做越界检查。
    const reveal = Array.isArray(spec.rowRevealed)
      ? spec.rowRevealed.map((v: unknown) => (v === false ? 'F' : 'T')).join(',')
      : Array.isArray(spec.frameRevealed)
        ? spec.frameRevealed.map((v: unknown) => (v === false ? 'F' : 'T')).join(',')
        : '';
    const segments = Array.isArray(spec.rowSegments)
      ? spec.rowSegments.map((s: unknown) => String(s)).join(',')
      : Array.isArray(spec.frameSegments)
        ? spec.frameSegments.map((s: unknown) => String(s)).join(',')
        : '';
    // legend 条目真实形状是 {text, fill}（teaching-board-design 产物，2026-11-13 实测 DB）：
    // 只认 .label 会把对象 String 成「[object Object]」，制造「图例未渲染」伪影 finding
    const legend = Array.isArray(spec.legend)
      ? spec.legend.map((l: unknown) => {
          const legendItem = asRecord(l);
          const value = legendItem.label ?? legendItem.text ?? (typeof l === 'string' ? l : '');
          return String(value).trim();
        }).filter(Boolean).join('；')
      : '';
    const generic = collectSpecTexts(spec);
    return [
      `图${i + 1}[${String(figRecord.engine || '?')}/${String(figRecord.kind || '?')}]${superseded ? `（已被 v${latestBoardRevision} 替代，历史快照）` : ''}`,
      typeof spec.title === 'string' && spec.title ? `标题:${spec.title}` : '',
      rows.length ? `行:${rows.join('｜')}` : '',
      cols.length ? `列:${cols.join('｜')}` : '',
      reveal ? `露出:${reveal}` : '',
      segments ? `分段:${segments}` : '',
      legend ? `图例:${legend}` : '',
      cells ? `标记格:${cells}` : '',
      generic ? `内容:${generic}` : '',
    ].filter(Boolean).join('；');
  });
  return clip(parts.join('\n'), BOARD_CLIP) || null;
}

/** 板书载荷 → 紧凑文本 */
function digestBoard(board: unknown): string | null {
  if (!board) return null;
  if (typeof board === 'string') return clip(board, BOARD_CLIP) || null;
  const boardRecord = asRecord(board);
  const items = Array.isArray(boardRecord.items) ? boardRecord.items : null;
  if (items) {
    const text = items.map((item: unknown, i: number) => {
      const entry = asRecord(item);
      return `${i + 1}.${clip(entry.title || entry.text || entry.content || '', 120)}`;
    }).join('\n');
    return clip(text, BOARD_CLIP) || null;
  }
  return clip(JSON.stringify(board), BOARD_CLIP) || null;
}

/** 课堂病历单 code 归一（与 run-referee-minibatch.mjs 的 canonicalFindingCode 同口径；只影响聚类，不改评审输出） */
export function canonicalFindingCode(code: string): string {
  const c = String(code || '').trim().toUpperCase().replace(/[\s-]+/g, '_');
  if (/BOARD.*(DANGLING|MISSING)/.test(c)) return 'BOARD_DANGLING_TRACE';
  if (/BOARD.*MISMATCH|BOARD.*NOT_?FOUND/.test(c)) return 'BOARD_MISMATCH';
  if (/NOTATION/.test(c)) return 'NOTATION_LEAK';
  if (/SAME_?MOLD|REPEAT.*QUESTION|同构/.test(c)) return 'SAME_MOLD_STREAK';
  if (/SCAFFOLD/.test(c)) return 'SCAFFOLD_LATE';
  if (/CLOSURE|WRAPUP/.test(c)) return 'CLOSURE_MISSING';
  if (/OPENING.*(SPOILER|ANSWER)/.test(c)) return 'OPENING_SPOILER';
  if (/OPENING.*(ASSUME|EXPERIENCE|经历)/.test(c)) return 'OPENING_ASSUME_EXPERIENCE';
  if (/CHECKPOINT.*(RECALL|复述)/.test(c)) return 'CHECKPOINT_RECALL_ONLY';
  if (/ASSESSMENT.*(REPEAT|REPET|RECALL)/.test(c)) return 'ASSESSMENT_REPEAT_RECALL';
  if (/ANSWER.*WITHHOLD|REFUS/.test(c)) return 'TEACHING_ANSWER_WITHHOLD';
  if (/MENO/.test(c)) return 'MENO_GATE_VIOLATION';
  if (/TRUNCAT/.test(c)) return 'TRACE_TRUNCATED';
  return c;
}

interface ClassroomJob {
  caseId: string;
  domain: string;
  sessionId: string;
  userId: string;
}

interface ClassroomSession {
  id: string;
  topic: string;
  mode: string;
  status: string;
  teachingState: string | null;
  wrapup: string | null;
  milestoneId: string | null;
  taskId: string;
  _path?: { title: string | null } | null;
  _stage?: { title: string | null } | null;
  _task?: { title: string; description: string | null } | null;
  _learner?: { learningGoal: string | null; occupation: string | null };
}

interface ClassroomRecord {
  caseId: string;
  domain?: string;
  teachingSessionId?: string;
  taskTitle?: string | null;
  mode?: string;
  judgeModel?: string;
  turnCount?: number;
  boardPayloadTurns?: number;
  boardSnapshotPresent?: boolean;
  wrapupPresent?: boolean;
  wrapupTakeaways?: { key: number; plan: number };
  report: ClassroomQualityJudgeOutput | null;
  error: string | null;
  judgedAt?: string;
}

interface RunResultJson {
  caseId?: string;
  domain?: string | null;
  sessionId?: string;
  userId?: string;
}

interface ClusterEntry {
  code: string;
  rawCodes: Set<string>;
  cases: Set<string>;
  severities: Record<string, number>;
  titles: string[];
  details: string[];
}

async function judgeClassroom(job: ClassroomJob, ts: ClassroomSession, outDir: string): Promise<ClassroomRecord> {
  const outFile = path.join(outDir, `${ts.id}.json`);
  if (!force && fs.existsSync(outFile)) {
    const existing = readJson<ClassroomRecord | null>(outFile, null);
    if (existing?.report) return existing;
  }

  const messages = await prisma.teaching_session_messages.findMany({
    where: { sessionId: ts.id },
    orderBy: { id: 'asc' },
  });
  // 任务级白板快照 + revision 历史（必须在 transcript 循环前解析）：BoardState 在
  // teachingState.sessionArtifacts.board（消息 payload 里只有逐轮 figures 附件与 boardState 指针）。
  // 2026-11-13 首评误报 BOARD_DANGLING TRACE ×7 的根因就是没喂这块证据；引擎补了 boardHistory
  // 后，可逐轮回放学习者当时看到的板面。
  let boardState: Record<string, unknown> | null = null;
  let boardHistory: unknown[] = [];
  let sessionEndReason: string | null = null;
  try {
    const teachingState: unknown = ts.teachingState ? JSON.parse(ts.teachingState) : null;
    const teachingStateRecord = asRecord(teachingState);
    sessionEndReason = (teachingStateRecord.endReason as string | undefined) ?? null;
    const boardValue = asRecord(teachingStateRecord.sessionArtifacts).board;
    boardState = boardValue && typeof boardValue === 'object' ? boardValue as Record<string, unknown> : null;
    const history = asRecord(teachingStateRecord.sessionArtifacts).boardHistory;
    if (Array.isArray(history)) boardHistory = history;
  } catch { boardState = null; boardHistory = []; }
  const revisionToDigest = new Map<number, string>();
  for (const entry of boardHistory) {
    const entryRecord = asRecord(entry);
    const digest = digestFigures([{ spec: entryRecord.spec }]);
    if (digest && Number.isFinite(Number(entryRecord.revision))) revisionToDigest.set(Number(entryRecord.revision), digest);
  }
  const boardDigestParts: string[] = [];
  if (boardState?.figure) {
    const fig = asRecord(boardState.figure);
    boardDigestParts.push(`kind=${String(fig.kind || '?')} revision=${String(boardState.revision ?? '?')} conceal=${String(fig.conceal || '?')}`);
    if (fig.focusId) boardDigestParts.push(`focusId=${String(fig.focusId)}`);
    if (fig.hiddenTakeaway) boardDigestParts.push(`隐藏结论:${clip(fig.hiddenTakeaway, 200)}`);
    const masked = digestFigures([fig.maskedSpec && (Array.isArray(fig.maskedSpec) ? fig.maskedSpec : { spec: fig.maskedSpec })].filter(Boolean));
    if (masked) boardDigestParts.push(`学习者可见面:${masked}`);
    const full = digestFigures([fig.fullSpec && (Array.isArray(fig.fullSpec) ? fig.fullSpec : { spec: fig.fullSpec })].filter(Boolean));
    if (full) boardDigestParts.push(`完整面:${full}`);
  }
  const boardDigest = boardDigestParts.length ? clip(boardDigestParts.join('\n'), BOARD_CLIP * 2) : null;
  const board = { present: boardDigestParts.length > 0, digest: boardDigest };

  const transcript: ClassroomJudgeTranscriptTurn[] = [];
  // 旧板作废标记（2026-12-11 SSOT 事故）：评审必须看到当时真实渲染的快照，
  // 但要明确知道这版已被后续 revision 替代，不能拿旧错误当课堂结论。
  let latestBoardRevision: number | null = Number.isFinite(Number(boardState?.revision))
    ? Number(boardState.revision)
    : null;
  for (const m of messages) {
    let payload: Record<string, unknown> = {};
    try { payload = asRecord(JSON.parse(m.payload || '{}')); } catch { payload = {}; }
    for (const fig of (payload.figures as unknown[]) || []) {
      const figRecord = asRecord(fig);
      const boardRevision = figRecord.boardRevision;
      if (figRecord.board === true && typeof boardRevision === 'number') {
        latestBoardRevision = latestBoardRevision === null
          ? boardRevision
          : Math.max(latestBoardRevision, boardRevision);
      }
    }
  }
  let seq = 0;
  for (const m of messages) {
    let payload: Record<string, unknown> = {};
    try { payload = asRecord(JSON.parse(m.payload || '{}')); } catch { payload = {}; }
    const role = payload.role === 'user' ? 'learner' : 'teacher';
    const content = clip(payload.content, CONTENT_CLIP);
    const analysis = asRecord(payload.analysis);
    if (!content && !analysis.board && !payload.figures) continue;
    // 教师轮的白板证据定位顺序（与评审规则一致）：本轮 figures 附件 → boardState 指针指向的
    // boardHistory 快照（revision 回放）→ 无。学习者轮不挂板书面（板是老师指认的对象）。
    const boardRevision = Number(asRecord(payload.boardState).revision);
    const historyDigest = role === 'teacher' && Number.isFinite(boardRevision)
      ? revisionToDigest.get(boardRevision) || null
      : null;
    const checkpointRecord = asRecord(payload.checkpoint);
    transcript.push({
      index: seq++,
      role,
      content,
      board: digestBoard(analysis.board) ?? (historyDigest ? `白板@rev${boardRevision} ${historyDigest}` : null),
      figure: digestFigures(payload.figures, latestBoardRevision),
      checkpoint: checkpointRecord.question ? clip(checkpointRecord.question, 400) : null,
    });
  }


  let wrapupRaw: unknown = null;
  try { wrapupRaw = ts.wrapup ? JSON.parse(ts.wrapup) : null; } catch { wrapupRaw = null; }
  const wrapupRecord = asRecord(wrapupRaw);
  const wrapupSummaryRecord = asRecord(wrapupRecord.summary);
  const lss = Number(asRecord(wrapupRecord.metrics).lss ?? wrapupRecord.lss);
  const wrapupTakeaways = {
    key: Array.isArray(wrapupSummaryRecord.keyTakeaways) ? wrapupSummaryRecord.keyTakeaways.length : -1,
    plan: Array.isArray(wrapupSummaryRecord.actionPlan) ? wrapupSummaryRecord.actionPlan.length : -1,
  };
  const wrapup = {
    present: Boolean(wrapupRaw) && Object.keys((wrapupRaw || {}) as object).length > 0,
    summary: wrapupRaw ? clip(JSON.stringify(wrapupRaw), 800) : null,
    lss: Number.isFinite(lss) ? lss : null,
  };

  const input: ClassroomQualityJudgeInput = {
    classroom: {
      pathTitle: ts._path?.title ?? null,
      stageTitle: ts._stage?.title ?? null,
      taskTitle: ts._task?.title ?? ts.topic ?? null,
      taskDescription: ts._task?.description ?? null,
      mode: ts.mode,
      learnerGoal: ts._learner?.learningGoal ?? null,
      learnerOccupation: ts._learner?.occupation ?? null,
      turnCount: transcript.length,
      // 批 22-②：abandon 语义对齐——判官据 sessionTerminal 豁免弃跑课的收束判据
      sessionTerminal: { status: ts.status ?? null, endReason: sessionEndReason },
    },
    transcript,
    board,
    wrapup,
  };

  const result = await runWithContext({
    userId: job.userId,
    sourceEntry: 'platform',
    callerAgent: 'classroom-judge',
  }, () => executeClassroomQualityJudge(input, { judgeModel }));

  const record: ClassroomRecord = {
    caseId: job.caseId,
    domain: job.domain,
    teachingSessionId: ts.id,
    taskTitle: input.classroom.taskTitle,
    mode: ts.mode,
    judgeModel: judgeModel ?? 'default',
    turnCount: transcript.length,
    boardPayloadTurns: transcript.filter(t => t.board || t.figure).length,
    boardSnapshotPresent: board.present,
    wrapupPresent: wrapup.present,
    wrapupTakeaways,
    report: result.success ? result.output : null,
    error: result.success ? null : result.error?.message || 'CLASSROOM_JUDGE_FAILED',
    judgedAt: new Date().toISOString(),
  };
  writeJson(outFile, record);
  if (!result.success) {
    log(job.caseId, `课堂评审失败 ${ts.id}: ${record.error}`);
  } else {
    const report = record.report as ClassroomQualityJudgeOutput;
    const f = report.findings || [];
    log(job.caseId, `课堂评审 ${ts.id}（${transcript.length} 轮，板书轮 ${record.boardPayloadTurns}）verdict=${report.verdict} findings=${f.length} [${f.map((x) => x.code).join(', ')}]`);
  }
  return record;
}

export async function main() {
  const resultFiles: string[] = [];
  const walk = (dir: string, depth = 0) => {
    if (depth > 2 || !fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full, depth + 1);
      else if (entry.name === 'result.json') resultFiles.push(full);
    }
  };
  walk(runRoot);

  const jobs: ClassroomJob[] = [];
  for (const file of resultFiles.sort()) {
    const result = readJson<RunResultJson | null>(file, null);
    if (!result?.sessionId || !result?.userId) continue;
    if (casesFilter.length && !casesFilter.includes(result.caseId as string)) continue;
    jobs.push({ caseId: result.caseId as string, domain: result.domain || '', sessionId: result.sessionId, userId: result.userId });
  }
  if (!jobs.length) {
    console.error(`没有可用 case（run-dir=${runRoot}）`);
    process.exit(1);
  }
  log(null, `课堂评审：${jobs.map(j => j.caseId).join(', ')}｜concurrency=${concurrency}｜root=${runRoot}`);

  // 预取课堂（含路径/阶段/任务/学习者元信息），摊平成 job 列表
  const classroomJobs: Array<{ job: ClassroomJob; ts: ClassroomSession; outDir: string }> = [];
  for (const job of jobs) {
    const vs = await prisma.virtual_sessions.findUnique({ where: { id: job.sessionId } });
    if (!vs?.learningPathId) {
      log(job.caseId, '无 learningPathId，跳过');
      continue;
    }
    const lp = await prisma.learning_paths.findUnique({
      where: { id: vs.learningPathId },
      include: { milestones: { include: { subtasks: true } } },
    });
    const sessions = await prisma.teaching_sessions.findMany({
      where: { learningPathId: vs.learningPathId },
      orderBy: { startTime: 'asc' },
    });
    const profile = await prisma.virtual_learner_profiles.findFirst({ where: { userId: job.userId } });
    let profileData: unknown = {};
    if (profile) {
      try { profileData = JSON.parse(profile.profile || '{}'); } catch { profileData = {}; }
    }
    const outDir = path.join(runRoot, 'classrooms', job.caseId);
    for (const ts of sessions) {
      const stage = lp?.milestones.find(m => m.id === ts.milestoneId) || null;
      const task = lp?.milestones.flatMap(m => m.subtasks).find(t => t.id === ts.taskId) || null;
      const enriched = ts as ClassroomSession;
      enriched._path = lp ? { title: lp.title } : null;
      enriched._stage = stage ? { title: stage.title } : null;
      enriched._task = task ? { title: task.title, description: task.description } : null;
      enriched._learner = {
        learningGoal: profile?.learningGoal ?? null,
        occupation: (asRecord(profileData).role ?? null) as string | null,
      };
      classroomJobs.push({ job, ts: enriched, outDir });
    }
    log(job.caseId, `课堂 ${sessions.length} 节待评`);
  }

  // 并发评审
  let cursor = 0;
  const records: ClassroomRecord[] = [];
  async function worker() {
    while (cursor < classroomJobs.length) {
      const item = classroomJobs[cursor++];
      try {
        records.push(await judgeClassroom(item.job, item.ts, item.outDir));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        log(item.job.caseId, `课堂评审异常 ${item.ts.id}: ${message}`);
        records.push({ caseId: item.job.caseId, teachingSessionId: item.ts.id, report: null, error: message });
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, classroomJobs.length) }, () => worker()));

  // 跨样本归一聚类（只统计非 info；≥2 例或 critical 进 actionable）
  // 采样残课伪影不进聚类（2026-11-13 批 A/B 实证）：--max-tasks 主动收口制造的 1-3 轮残课，
  // 评审只能输出「证据不足/记录太薄」这类硬降分 finding（insufficient_evidence major×2 批 A、
  // transcript_too_thin critical×1 批 B）——那是采样方法的属性，不是课堂的病。残课本身已按
  // inconclusive 存档在逐课表，聚类侧剔除避免假 critical 污染修复队列。
  const SAMPLING_ARTIFACT_CODES = new Set([
    'transcript_too_thin', 'insufficient_evidence', 'insufficient_turns',
    'insufficient_round_evidence', 'evidence_insufficient_turns', 'evidence_truncated_single_turn',
    'inconclusive_insufficient_transcript', 'insufficient_evidence_truncated', 'lesson_truncated',
  ]);
  const byCode = new Map<string, ClusterEntry>();
  for (const r of records) {
    // 残课结构排除（2026-11-14 批 G 实证）：1-2 轮残课上 closure_missing/criteria 等缺失类
    // finding 是结构性必然（课都没讲完当然没有收束）——按 turnCount 整课剔除，
    // 比逐个枚举伪影 code 更根本（批 D 的 closure critical×1 即 1 轮残课伪影）。
    if (Number(r.turnCount || 0) < 3) continue;
    const findings = Array.isArray(r.report?.findings) ? r.report.findings : [];
    for (const f of findings) {
      const severity = String(f.severity || 'unknown');
      if (severity === 'info') continue;
      const rawCode = String(f.code || 'UNKNOWN');
      if (SAMPLING_ARTIFACT_CODES.has(rawCode.toLowerCase())) continue;
      const code = canonicalFindingCode(rawCode);
      const entry: ClusterEntry = byCode.get(code) || { code, rawCodes: new Set<string>(), cases: new Set<string>(), severities: {}, titles: [], details: [] };
      entry.rawCodes.add(String(f.code));
      entry.cases.add(r.caseId);
      entry.severities[severity] = (entry.severities[severity] || 0) + 1;
      if (f.title) entry.titles.push(String(f.title).slice(0, 160));
      if (f.detail) entry.details.push(String(f.detail).slice(0, 280));
      // 判官漂移标注（修复批 16，agnes 时代教师/判官双端换模型的测量卫生）：
      // closure 族缺口与 wrapup 产物事实并排呈现——产物在案且口径非空=课内收束缺失或判官口径
      // 漂移（需人工复核）；产物不存在=残课/截断形态；产物在案但口径 0=空壳实锤。
      if (/closure/i.test(code)) {
        const t = r.wrapupTakeaways;
        const present = r.wrapupPresent;
        if (!present) entry.details.push(`[仪器注记|${r.caseId}] wrapup 产物不存在——残课/截断形态`);
        else if (!t || t.key < 0) entry.details.push(`[仪器注记|${r.caseId}] wrapup 在案（旧记录无口径计数）`);
        else if (t.key === 0) entry.details.push(`[仪器注记|${r.caseId}] wrapup 在案但口径 0 条——空壳实锤`);
        else entry.details.push(`[仪器注记|${r.caseId}] wrapup 在案（口径${t.key}条/下一步${t.plan}条）——课内收束缺失或判官口径漂移，需人工复核`);
      }
      byCode.set(code, entry);
    }
  }
  // 回填旧记录的 wrapup 口径计数（判官漂移标注需要；批 16 前的记录无此字段）
  for (const r of records) {
    const rt = r.wrapupTakeaways;
    if (rt && rt.key >= 0) continue;
    try {
      const ts = await prisma.teaching_sessions.findUnique({ where: { id: r.teachingSessionId as string } });
      const w: unknown = ts?.wrapup ? JSON.parse(ts.wrapup) : null;
      const wSummary = asRecord(asRecord(w).summary);
      r.wrapupTakeaways = {
        key: Array.isArray(wSummary.keyTakeaways) ? wSummary.keyTakeaways.length : -1,
        plan: Array.isArray(wSummary.actionPlan) ? wSummary.actionPlan.length : -1,
      };
    } catch { /* 单条回填失败不阻塞聚类 */ }
  }
  const clusters = [...byCode.values()]
    .map(e => ({
      code: e.code,
      rawCodes: [...e.rawCodes],
      count: e.cases.size,
      cases: [...e.cases].sort(),
      severities: e.severities,
      titles: e.titles,
      details: e.details,
    }))
    .sort((a, b) => b.count - a.count || a.code.localeCompare(b.code));
  const actionable = clusters.filter(e => e.count >= 2 || Object.keys(e.severities).includes('critical'));

  const summary = {
    generatedAt: new Date().toISOString(),
    runRoot,
    classrooms: records.map(r => ({
      caseId: r.caseId,
      teachingSessionId: r.teachingSessionId,
      taskTitle: r.taskTitle ?? null,
      turnCount: r.turnCount ?? null,
      boardPayloadTurns: r.boardPayloadTurns ?? null,
      boardSnapshotPresent: r.boardSnapshotPresent ?? null,
      wrapupPresent: r.wrapupPresent ?? null,
      verdict: r.report?.verdict ?? null,
      scores: r.report?.scores ?? null,
      findingCodes: (r.report?.findings || []).map((f) => f.code),
      error: r.error ?? null,
    })),
    clusters,
    actionable,
    note: '课堂病历单聚类与 referee 同规则：≥2 例或 critical 才进修复；info 是正面记录不进池。',
  };
  writeJson(path.join(runRoot, 'classrooms-summary.json'), summary);

  const md: string[] = [];
  md.push(`# 课堂级独立评审病历单（${path.basename(runRoot)}）`);
  md.push('');
  md.push(`生成：${summary.generatedAt}｜评审技能：skill:teaching-classroom-judge`);
  md.push('');
  md.push('## 逐课');
  md.push('');
  md.push('| case | 任务 | 轮数 | 板书轮 | wrapup | verdict | findings |');
  md.push('| --- | --- | --- | --- | --- | --- | --- |');
  for (const c of summary.classrooms) {
    md.push(`| ${c.caseId} | ${clip(c.taskTitle, 40) || '—'} | ${c.turnCount ?? '—'} | ${c.boardPayloadTurns ?? '—'} | ${c.wrapupPresent ?? '—'} | ${c.verdict || '—'} | ${(c.findingCodes || []).join('<br>') || '—'} |`);
  }
  md.push('');
  md.push('## 跨样本聚类（≥2 例或 critical）');
  md.push('');
  if (!actionable.length) md.push('（无）');
  for (const e of actionable) {
    md.push(`### ${e.code} × ${e.count}（${e.cases.join(', ')}）`);
    md.push(`- severity：${JSON.stringify(e.severities)}`);
    md.push(`- 原始 code：${e.rawCodes.join(' | ')}`);
    if (e.titles[0]) md.push(`- 代表标题：${e.titles[0]}`);
    if (e.details[0]) md.push(`- 代表 detail：${e.details[0]}`);
    md.push('');
  }
  md.push('## 全部聚类（含单例存档）');
  md.push('');
  for (const e of clusters) md.push(`- ${e.code} × ${e.count}｜${e.cases.join(', ')}｜${JSON.stringify(e.severities)}`);
  for (const e of actionable) {
    const notes = e.details.filter((d: string) => d.startsWith('[仪器注记'));
    if (notes.length > 0) md.push(...notes.map((d: string) => `  - ${d}`));
  }
  fs.writeFileSync(path.join(runRoot, 'classroom-report.md'), `${md.join('\n')}\n`);

  log(null, `完成：${records.length} 节课，actionable ${actionable.length} 类 → classroom-report.md`);
  await prisma.$disconnect();
}

