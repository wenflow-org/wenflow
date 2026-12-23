/**
 * 字段方向评测（当场跑模型，不做静态断言）——2026-12-06 起的字段验收口径。
 *
 * 为什么不用静态门禁：这个项目的产出由 LLM 负责，提示词里写「必须输出 X」并不等于模型真的
 * 稳定输出 X。用关键字/正则断言模型输出，等于把不稳定当成可控，最后只能靠加门禁兜。正确
 * 的验收是行为验收：
 *   给一段贴近真实业务的上下文 + 该 skill 的真实 core 编译产物（含字段表）
 *   → 连续跑 N 次 → 每次都能产出该字段、且内容方向符合字段描述 → 通过。
 *
 * 本脚本做的事：
 *   1. 从 prompts/core/<skillId>.yaml 读取并编译（与运行时同一套 core-compiler）；
 *   2. 用评测夹具（上下文 + 每个字段的「方向要求」）作为 user 载荷；
 *   3. 走 callPrompt（真实网关、真实重试、真实 core 字段契约校验）跑 N 次；
 *   4. 每次对字段做两件事：结构核对（在场/类型/非空/禁用词）+ 语义判官
 *      （字段描述 + 方向要求 + 实际输出 → PASS/FAIL）；
 *   5. N 次全部通过才算该字段「稳定通过」。
 *
 * 用法：
 *   npx ts-node --transpile-only tools/experiments/eval-field-direction.ts --skill=teaching-turn
 *   ... --fixture=eval-fixtures/field-direction/teaching-turn.board.json
 *   ... --runs=3 --judge=on|off --max-tokens=1200 --temperature=0.3
 *   ... --dry                    （只校验夹具与 core 字段对齐，不调模型）
 *   ... --strict                 （有字段不稳定时退出码 1，便于人工批次把关）
 *
 * 夹具格式见 eval-fixtures/field-direction/README.md。
 * 不写 DB、不落平台文件；只读 prompts/core 与夹具，报告打到 stdout。
 */
import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import { compileCoreFile } from '../../src/services/prompt-lab/core-compiler';
import { loadCoreFile, type CoreFieldSpec } from '../../src/services/prompt-lab/core-file-loader';
import { callPrompt } from '../../src/composers/prompt-composer';
import type { PromptCallSpec } from '../../src/composers/types';
import { selectApplicableItems, splitConditionalRules } from '../../src/skills/teaching-turn/conditional-rules';

const REPO_ROOT = path.resolve(__dirname, '../../..');
const CORE_DIR = path.join(REPO_ROOT, 'prompts/core');
const FIXTURE_DIR = path.resolve(__dirname, '../../eval-fixtures/field-direction');
/** 评测调用的统一 traceId：遥测落 dev.db 后可据此整批清理，避免污染生产统计与稳定性门禁 */
const EVAL_TRACE_ID = 'eval-field-direction';

interface FieldExpectation {
  /** 字段内容应往哪个方向写（给判官的语义要求，不是关键词） */
  direction?: string;
  /** 允许缺席（可选字段/条件字段） */
  allowAbsent?: boolean;
  /** 出现即判失败（针对明确的禁止项，如泄题、报总学时） */
  forbid?: string[];
}

interface FieldFixture {
  skillId: string;
  note?: string;
  runs?: number;
  temperature?: number;
  maxTokens?: number;
  /** 贴近真实业务的上下文；键名对齐 core「使用通道 / 输入契约」的载荷形状 */
  payload: string | object;
  /**
   * 文本载荷（与 payload 二选一）：部分 skill 的 buildUserPayload 产出的是拼好的文本 prompt
   * 而不是对象（path-planning / path-task-design 等），这类只能用文本夹具复现线上输入。
   */
  payloadText?: string;
  /** 字段名 → 方向要求；字段名必须在 core 字段表里存在 */
  expect: Record<string, FieldExpectation>;
}

interface FieldOutcome {
  field: string;
  present: boolean;
  structuralIssues: string[];
  judge?: { pass: boolean; reason: string };
}

interface RunOutcome {
  run: number;
  durationMs: number;
  attempts: number;
  success: boolean;
  timedOut?: boolean;
  raw: string;
  parsed: unknown;
  fields: FieldOutcome[];
}

interface Args {
  skill: string;
  fixture?: string;
  runs?: number;
  judge: boolean;
  dry: boolean;
  strict: boolean;
  clean: boolean;
  timeoutMs: number;
  maxTokens?: number;
  temperature?: number;
}

function parseArgs(): Args {
  const argv = process.argv.slice(2);
  const read = (name: string) => {
    const hit = argv.find((item) => item.startsWith(`--${name}=`));
    return hit ? hit.slice(name.length + 3) : undefined;
  };
  const clean = argv.includes('--clean');
  const skill = read('skill');
  if (!skill && !clean) {
    throw new Error('用法：--skill=<skillId> [--fixture=<path>] [--runs=3] [--judge=on|off] [--dry] [--strict]；或 --clean 清理评测遥测');
  }
  return {
    skill: skill ?? '',
    fixture: read('fixture'),
    runs: read('runs') ? Number(read('runs')) : undefined,
    judge: read('judge') !== 'off',
    dry: argv.includes('--dry'),
    strict: argv.includes('--strict'),
    clean,
    // 网关自身的 watchdog 对单次尝试可放到 10 分钟，一次卡住 + 重试就白等半小时。
    // 评测只关心「能不能稳定产出」，卡住就算该轮失败、继续下一轮（不写业务数据，放弃无副作用）。
    timeoutMs: read('timeout-ms') ? Number(read('timeout-ms')) : 360_000,
    maxTokens: read('max-tokens') ? Number(read('max-tokens')) : undefined,
    temperature: read('temperature') ? Number(read('temperature')) : undefined,
  };
}

/**
 * 清理评测写入的遥测行。
 * 评测调用是真实调用，会落 prompt_call_logs / llm_execution_attempts：不清理会污染
 * payload-prefix 稳定性门禁（它读的是最近 30 条真实调用的键序）。按 traceId 与本脚本
 * 独有的判官 agentId 精确删除，不碰任何业务行。
 */
async function cleanTelemetry(): Promise<number> {
  // Prisma 客户端类型未暴露 $executeRawUnsafe 返回行数的精确类型；这里只需一个新式 Prisma client。
  const telemetryPrisma = (await import('../../src/config/telemetry-database')).default as {
    $executeRawUnsafe(query: string, ...values: unknown[]): Promise<number>;
    $disconnect?(): Promise<void>;
  };
  // PromptCallLog 模型未声明复合 OR 过滤，直接按列条件走原生 SQL；参数化，不拼字符串。
  const removedCalls = Number(
    (await telemetryPrisma.$executeRawUnsafe(
      'DELETE FROM prompt_call_logs WHERE traceId = ? OR agentId = ?',
      EVAL_TRACE_ID,
      'skill:field-direction-eval-judge',
    )) ?? 0
  );
  // llm_execution_attempts 没有 agentId 列，只按 traceId 清。
  const removedAttempts = await telemetryPrisma
    .$executeRawUnsafe('DELETE FROM llm_execution_attempts WHERE traceId = ?', EVAL_TRACE_ID)
    .catch(() => 0);
  await telemetryPrisma.$disconnect?.();
  return removedCalls + Number(removedAttempts ?? 0);
}

function loadFixture(args: Args): { fixture: FieldFixture; filePath: string } {
  const filePath = args.fixture
    ? path.resolve(process.cwd(), args.fixture)
    : path.join(FIXTURE_DIR, `${args.skill}.json`);
  if (!fs.existsSync(filePath)) throw new Error(`夹具不存在：${filePath}`);
  const fixture = JSON.parse(fs.readFileSync(filePath, 'utf8')) as FieldFixture;
  if (fixture.skillId !== args.skill) {
    throw new Error(`夹具 skillId=${fixture.skillId} 与 --skill=${args.skill} 不一致`);
  }
  return { fixture, filePath };
}

function flattenFields(fields: CoreFieldSpec[], prefix = ''): CoreFieldSpec[] {
  return fields.flatMap((field) => {
    const full = prefix ? `${prefix}.${field.name}` : field.name;
    return [{ ...field, name: full }, ...flattenFields(field.properties ?? [], full)];
  });
}

/** 与 core 字段表对齐：夹具里的字段名必须存在，且方向要求不能为空 */
function validateFixture(fixture: FieldFixture, fields: CoreFieldSpec[]): string[] {
  const problems: string[] = [];
  const known = new Set(flattenFields(fields).map((field) => field.name));
  for (const [name, expectation] of Object.entries(fixture.expect)) {
    if (!known.has(name)) problems.push(`夹具字段 ${name} 不在 core 字段表里（先改 core 或字段名）`);
    if (!expectation.direction && !expectation.allowAbsent) {
      problems.push(`夹具字段 ${name} 缺 direction（没有方向要求就无法判通过）`);
    }
  }
  if (!fixture.payloadText && (!fixture.payload || typeof fixture.payload !== 'object')) {
    problems.push('payload（对象）或 payloadText（文本）必须给一个');
  }
  return problems;
}

function baseType(typeName: string): string {
  return typeName.replace(/^enum$/, 'string').replace(/\?$/, '');
}

function matchesType(value: unknown, typeName: string): boolean {
  const base = baseType(typeName);
  if (base.startsWith('object[]')) return Array.isArray(value);
  if (base.startsWith('string[]')) return Array.isArray(value);
  if (base.startsWith('number[]')) return Array.isArray(value) && value.every((item) => typeof item === 'number');
  if (base === 'object') return typeof value === 'object' && value !== null && !Array.isArray(value);
  if (base === 'number') return typeof value === 'number' && Number.isFinite(value);
  if (base === 'boolean') return typeof value === 'boolean';
  if (base === 'string') return typeof value === 'string';
  return true;
}

function nonEmpty(value: unknown): boolean {
  if (typeof value === 'string') return value.trim().length > 0;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'object' && value !== null) return Object.keys(value).length > 0;
  return value !== undefined && value !== null;
}

function readPath(value: unknown, dotted: string): unknown {
  return dotted.split('.').reduce<unknown>((acc, key) => {
    if (typeof acc !== 'object' || acc === null) return undefined;
    return (acc as Record<string, unknown>)[key];
  }, value);
}

function structuralCheck(
  parsed: unknown,
  field: CoreFieldSpec,
  expectation: FieldExpectation,
  pathName: string
): { present: boolean; issues: string[] } {
  const issues: string[] = [];
  const value = readPath(parsed, pathName);
  const present = value !== undefined && value !== null;
  if (!present) {
    if (!expectation.allowAbsent) issues.push('字段缺席（core 要求产出，但本轮没有）');
    return { present: false, issues };
  }
  if (!matchesType(value, field.type)) issues.push(`类型不符：期望 ${field.type}`);
  if (!expectation.allowAbsent && !nonEmpty(value)) issues.push('内容为空（在场但没有产出实质内容）');
  const text = JSON.stringify(value);
  for (const banned of expectation.forbid ?? []) {
    if (text.includes(banned)) issues.push(`命中禁用内容「${banned}」`);
  }
  return { present: true, issues };
}

const JUDGE_SYSTEM_PROMPT = `你是字段方向评测员。你的唯一任务：判断模型输出中某个字段的内容，是否朝字段定义要求的方向写。
判定标准：
- 只看字段内容本身是否符合「方向要求」；措辞、长短、风格差异不影响通过；
- 空泛复述字段名/规则原文、答非所问、越过字段边界（例如 reply 里塞内部字段或总账）、或明显违反方向要求 → FAIL；
- 不要因为「可以更好」而 FAIL，只判是否成立。
只输出一个 JSON 对象：{"pass": true 或 false, "reason": "一句话理由"}。`;

async function judgeField(params: {
  skillId: string;
  fieldName: string;
  desc: string;
  direction: string;
  payload: unknown;
  value: unknown;
}): Promise<{ pass: boolean; reason: string }> {
  const spec: PromptCallSpec<unknown, unknown> = {
    agentId: 'skill:field-direction-eval-judge',
    defaultSystemPrompt: JUDGE_SYSTEM_PROMPT,
    // 判官不注册在 skills.yaml：agentId 查不到 ACTIVE prompt / manifest 时由契约解析走默认值，
    // 且没有同名 core 文件 → 不触发字段契约校验。只靠 systemPromptOverride 注入判官要求。
    caller: { agentId: 'field-direction-eval-judge', skillId: 'field-direction-eval-judge' },
    buildUserPayload: (input) => input as string | object,
    normalizeOutput: (parsed) => parsed,
  };
  let result: Awaited<ReturnType<typeof callPrompt>>;
  try {
    result = await callPrompt(spec, {
      field: params.fieldName,
      fieldDefinition: params.desc,
      direction: params.direction,
      context: JSON.stringify(params.payload).slice(0, 2000),
      modelOutput: JSON.stringify(params.value),
    }, {
      systemPromptOverride: JUDGE_SYSTEM_PROMPT,
      // 判官也走同一推理模型：300 token 会被 reasoning 吃光（TRUNCATED_EMPTY_OUTPUT），
      // 留足预算保证最终一定吐出 {"pass":…} 正文。
      generationOverride: { temperature: 0, maxTokens: 1200 },
      traceId: EVAL_TRACE_ID,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { pass: false, reason: `判官调用失败：${message.slice(0, 140)}` };
  }
  const extracted = result.debug?.extractedJson;
  let parsed: { pass?: unknown; reason?: unknown } | null = null;
  try {
    parsed = extracted ? JSON.parse(extracted) : null;
  } catch {
    parsed = null;
  }
  if (!parsed || typeof parsed.pass !== 'boolean') {
    return { pass: false, reason: `判官未返回可解析结论：${String(extracted ?? result.debug?.rawModelOutput ?? '').slice(0, 120)}` };
  }
  return { pass: parsed.pass, reason: String(parsed.reason ?? '') };
}

/**
 * 按 skill 还原生产侧的载荷/系统提示形态。
 * 目前只有 teaching-turn 需要：它的〔when:…〕条件条款在运行时由 splitConditionalRules 从常驻
 * system 中剥离、按本轮输入挑选后追加到载荷尾部。评测如果直接把整份编译产物当 system，就会
 * 把生产里不该常驻的条款也塞给模型，测出来的不是线上那一版。
 */
function preparePrompt(skillId: string, compiledBody: string, payload: string | object): { systemPrompt: string; payload: string | object } {
  if (skillId !== 'teaching-turn') return { systemPrompt: compiledBody, payload };
  const split = splitConditionalRules(compiledBody);
  const applicable = selectApplicableItems(split.rules, payload as never);
  const conditionalRules = applicable.length
    ? '【本轮适用规则】以下条款按本轮输入按需下发（承接常驻的执行规则与边界约束，同等生效）：\n'
      + applicable.map((item) => (item.kind === 'constraint' ? '- 【边界约束】' : '- ') + item.text).join('\n')
    : null;
  return {
    systemPrompt: split.stable,
    payload: conditionalRules ? { ...(payload as object), conditionalRules } : payload,
  };
}

async function runOnce(params: {
  fixture: FieldFixture;
  compiledBody: string;
  core: { params: { temperature?: number; maxTokens?: number } };
  fields: CoreFieldSpec[];
  args: Args;
  run: number;
}): Promise<RunOutcome> {
  const startedAt = Date.now();
  const effectivePayload = params.fixture.payloadText ?? params.fixture.payload;
  const prepared = preparePrompt(params.fixture.skillId, params.compiledBody, effectivePayload);
  const spec: PromptCallSpec<unknown, unknown> = {
    agentId: `skill:${params.fixture.skillId}`,
    defaultSystemPrompt: prepared.systemPrompt,
    caller: { agentId: `skill:${params.fixture.skillId}`, skillId: params.fixture.skillId },
    buildUserPayload: (input) => input as string | object,
    normalizeOutput: (parsed) => parsed,
  };
  // 供应商偶发空流 / 连接中断会直接 reject：记为该轮失败并继续下一轮，
  // 否则一次网络抖动会把整场评测（以及已跑完的轮次）全部作废。
  let result: Awaited<ReturnType<typeof callPrompt>> | 'timeout';
  try {
    result = await Promise.race([
      callPrompt(spec, prepared.payload, {
        systemPromptOverride: prepared.systemPrompt,
        traceId: EVAL_TRACE_ID,
        generationOverride: {
          // 默认沿用 core params：截断会直接毁掉 JSON（goal-conversation 全量状态输出实测 1500 token 不够），
          // 评测口径也应当贴着线上同一条预算，而不是自己拍一个更小的数。
          temperature: params.args.temperature ?? params.fixture.temperature ?? params.core.params.temperature,
          maxTokens: params.args.maxTokens ?? params.fixture.maxTokens ?? params.core.params.maxTokens,
        },
      }),
      new Promise<'timeout'>((resolve) => {
        setTimeout(() => resolve('timeout'), params.args.timeoutMs).unref();
      }),
    ]);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      run: params.run,
      durationMs: Date.now() - startedAt,
      attempts: 0,
      success: false,
      raw: '',
      parsed: null,
      fields: Object.keys(params.fixture.expect).map((field) => ({
        field,
        present: false,
        structuralIssues: [`本轮调用失败：${message.slice(0, 200)}`],
      })),
    };
  }
  if (result === 'timeout') {
    return {
      run: params.run,
      durationMs: Date.now() - startedAt,
      attempts: 0,
      success: false,
      timedOut: true,
      raw: '',
      parsed: null,
      fields: Object.keys(params.fixture.expect).map((field) => ({
        field,
        present: false,
        structuralIssues: [`本轮超时（>${Math.round(params.args.timeoutMs / 1000)}s），未拿到输出`],
      })),
    };
  }
  const raw = String(result.debug?.rawModelOutput ?? '');
  let parsed: unknown = result.output;
  if (result.debug?.extractedJson) {
    try { parsed = JSON.parse(result.debug.extractedJson); } catch { /* keep output */ }
  }
  const attempts = result.debug?.attempts?.length ?? 1;

  const fieldOutcomes: FieldOutcome[] = [];
  const fieldMap = new Map(flattenFields(params.fields).map((field) => [field.name, field]));
  for (const [name, expectation] of Object.entries(params.fixture.expect)) {
    const field = fieldMap.get(name);
    if (!field) continue;
    const structural = structuralCheck(parsed, field, expectation, name);
    const outcome: FieldOutcome = { field: name, present: structural.present, structuralIssues: structural.issues };
    if (params.args.judge && structural.present && expectation.direction) {
      const value = readPath(parsed, name);
      outcome.judge = await judgeField({
        skillId: params.fixture.skillId,
        fieldName: name,
        desc: field.desc,
        direction: expectation.direction,
        payload: effectivePayload,
        value,
      });
    }
    fieldOutcomes.push(outcome);
  }

  return {
    run: params.run,
    durationMs: Date.now() - startedAt,
    attempts,
    success: Boolean(result.success),
    raw,
    parsed,
    fields: fieldOutcomes,
  };
}

async function main() {
  const args = parseArgs();
  if (args.clean) {
    const removed = await cleanTelemetry();
    console.log(`[field-eval] 已清理评测遥测 ${removed} 行`);
    return;
  }
  const { fixture, filePath } = loadFixture(args);
  const loaded = loadCoreFile(args.skill, CORE_DIR);
  if (!loaded || !loaded.core) throw new Error(`core 文件不存在或无法解析：prompts/core/${args.skill}.yaml`);
  const { core } = loaded;
  const compiled = compileCoreFile(core);
  if (loaded.diagnostics.length) {
    console.warn(`[field-eval] core diagnostics: ${loaded.diagnostics.map((item) => `${item.code}:${item.message}`).join(' | ')}`);
  }

  const problems = validateFixture(fixture, core.fields);
  console.log(`[field-eval] skill=${args.skill} fixture=${path.relative(REPO_ROOT, filePath)}`);
  const payloadForSize = fixture.payloadText ?? fixture.payload;
  console.log(`[field-eval] coreVersion=${compiled.coreVersion} promptChars=${compiled.body.length} payloadChars=${typeof payloadForSize === 'string' ? payloadForSize.length : JSON.stringify(payloadForSize).length}`);
  console.log(`[field-eval] 待测字段：${Object.keys(fixture.expect).join(', ')}`);
  if (problems.length) {
    for (const problem of problems) console.error(`[field-eval] 夹具问题：${problem}`);
    process.exitCode = 1;
    return;
  }
  if (args.dry) {
    console.log('[field-eval] --dry：夹具与 core 字段对齐通过（未调用模型）');
    return;
  }

  const runs = args.runs ?? fixture.runs ?? 3;
  console.log(`[field-eval] runs=${runs} judge=${args.judge ? 'on' : 'off'} timeoutMs=${args.timeoutMs}（每次调用真实模型，耗时以秒计）`);
  const outcomes: RunOutcome[] = [];
  for (let run = 1; run <= runs; run += 1) {
    console.log(`[field-eval] run ${run}/${runs} ...`);
    outcomes.push(await runOnce({ fixture, compiledBody: compiled.body, core, fields: core.fields, args, run }));
  }

  // 稳定性汇总：字段必须在每一次 run 都通过，才算「稳定产出」。
  const fieldNames = Object.keys(fixture.expect);
  const summary: Array<{ field: string; passed: number; required: number; stable: boolean }> = [];
  for (const name of fieldNames) {
    const runsForField = outcomes.map((outcome) => outcome.fields.find((item) => item.field === name));
    const passed = runsForField.filter((item) => item
      && item.structuralIssues.length === 0
      && (!item.judge || item.judge.pass)).length;
    summary.push({ field: name, passed, required: runs, stable: passed === runs });
  }

  for (const outcome of outcomes) {
    console.log(`\n[run ${outcome.run}] success=${outcome.success} attempts=${outcome.attempts} ${outcome.durationMs}ms${outcome.timedOut ? ' (timeout)' : ''}`);
    for (const field of outcome.fields) {
      const failed = field.structuralIssues.length > 0 || (field.judge && !field.judge.pass);
      const verdict = failed ? 'FAIL' : 'PASS';
      const reasons = [...field.structuralIssues, field.judge ? `judge:${field.judge.pass ? 'PASS' : 'FAIL'} ${field.judge.reason}` : '']
        .filter(Boolean).join(' | ');
      console.log(`  ${verdict} ${field.field}${reasons ? ` — ${reasons}` : ''}`);
      // 判负时把实际产出贴出来：只看 judge 的一句话不足以判断是提示词没约束住，还是夹具期望写错。
      if (failed) {
        const value = readPath(outcome.parsed, field.field);
        const text = JSON.stringify(value);
        console.log(`      ↳ ${text === undefined ? '(字段缺失)' : text.slice(0, 700)}`);
      }
    }
  }

  console.log('\n[field-eval] 稳定性：');
  for (const row of summary) {
    console.log(`  ${row.stable ? 'STABLE  ' : 'UNSTABLE'} ${row.field} (${row.passed}/${row.required})`);
  }
  const unstable = summary.filter((row) => !row.stable);
  if (unstable.length) {
    console.warn(`[field-eval] ${unstable.length} 个字段未稳定通过：${unstable.map((row) => row.field).join(', ')}`);
    if (args.strict) process.exitCode = 1;
  } else {
    console.log('[field-eval] 全部字段稳定通过（上下文 + 含字段的提示词 → 每次产出方向一致的内容）');
  }
}

main().catch((error) => {
  console.error('[field-eval] 失败：', error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
