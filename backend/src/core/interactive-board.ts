/**
 * 声明式交互白板契约（interactive-board/v1）与校验/摘要派生。
 *
 * 借鉴 OpenBlocks UI「组件原语 + 共享状态」思路：
 * - 4 大教学高频原语：param-explorer / case-switcher / step-stepper / hypothesis-toggle；
 * - 模型只输出轻量声明式 JSON，无需手写几千字 HTML/JS；
 * - 内置安全算术求值器（纯递归下降，零 eval / new Function）；
 * - fallback HTML 渲染器拆分至 `./interactive-board-render.ts`。
 */

export interface InteractiveControl {
  id: string;
  label: string;
  min: number;
  max: number;
  step: number;
  value: number;
  unit?: string;
}

export interface InteractiveOutput {
  id: string;
  label: string;
  expr: string;
  unit?: string;
  precision?: number;
}

export interface InteractiveChartSpec {
  xControlId: string;
  yOutputId: string;
  xLabel?: string;
  yLabel?: string;
}

export interface InteractiveParamExplorerBoard {
  schema: 'interactive-board/v1';
  kind: 'param-explorer';
  title: string;
  controls: InteractiveControl[];
  outputs: InteractiveOutput[];
  chart?: InteractiveChartSpec;
}

export interface InteractiveCaseMetric {
  label: string;
  value: string;
  tone?: 'neutral' | 'accent' | 'warm' | 'ok';
}

export interface InteractiveCaseItem {
  id: string;
  label: string;
  metrics: InteractiveCaseMetric[];
  notes?: string[];
}

export interface InteractiveCaseSwitcherBoard {
  schema: 'interactive-board/v1';
  kind: 'case-switcher';
  title: string;
  cases: InteractiveCaseItem[];
}

export interface InteractiveStepVar {
  label: string;
  value: string;
}

export interface InteractiveStepItem {
  id: string;
  label: string;
  summary: string;
  vars?: InteractiveStepVar[];
}

export interface InteractiveStepStepperBoard {
  schema: 'interactive-board/v1';
  kind: 'step-stepper';
  title: string;
  steps: InteractiveStepItem[];
}

export interface InteractiveToggleItem {
  id: string;
  label: string;
  defaultOn: boolean;
}

export interface InteractiveHypothesisOutcome {
  when: Record<string, boolean>;
  metrics: InteractiveCaseMetric[];
  observation?: string;
}

export interface InteractiveHypothesisToggleBoard {
  schema: 'interactive-board/v1';
  kind: 'hypothesis-toggle';
  title: string;
  toggles: InteractiveToggleItem[];
  outcomes: InteractiveHypothesisOutcome[];
}

export interface InteractiveCriteriaItem {
  id: string;
  label: string;
  hint?: string;
}

export interface InteractiveSampleItem {
  id: string;
  label: string;
  text: string;
  cues?: Record<string, string>;
}

export interface InteractiveCriteriaMatrixBoard {
  schema: 'interactive-board/v1';
  kind: 'criteria-matrix';
  title: string;
  criteria: InteractiveCriteriaItem[];
  samples: InteractiveSampleItem[];
  selfCheck?: boolean;
}

export interface InteractiveAnatomyRole {
  id: string;
  label: string;
  tone?: 'neutral' | 'accent' | 'warm' | 'ok';
}

export interface InteractiveAnatomySegment {
  text: string;
  roleId?: string;
}

export interface InteractiveAnatomyBlock {
  id: string;
  heading?: string;
  segments: InteractiveAnatomySegment[];
}

export interface InteractiveTextAnatomyBoard {
  schema: 'interactive-board/v1';
  kind: 'text-anatomy';
  title: string;
  roles: InteractiveAnatomyRole[];
  blocks: InteractiveAnatomyBlock[];
}

export interface InteractiveViewpointSide {
  id: string;
  label: string;
  stance: string;
  reasons: string[];
}

export interface InteractiveViewpointClashBoard {
  schema: 'interactive-board/v1';
  kind: 'viewpoint-clash';
  title: string;
  question?: string;
  sides: InteractiveViewpointSide[];
}

export type InteractiveBoardV1 =
  | InteractiveParamExplorerBoard
  | InteractiveCaseSwitcherBoard
  | InteractiveStepStepperBoard
  | InteractiveHypothesisToggleBoard
  | InteractiveCriteriaMatrixBoard
  | InteractiveTextAnatomyBoard
  | InteractiveViewpointClashBoard;

export { renderInteractiveBoardHtml } from './interactive-board-render';

const ID_RE = /^[a-zA-Z_][a-zA-Z0-9_]{0,23}$/;
const SAFE_EXPR_CHARS_RE = /^[0-9a-zA-Z_+\-*/^().,\s]+$/;
const ALLOWED_FUNCS = new Set(['min', 'max', 'abs', 'sqrt', 'round', 'pow']);
const MAX_EXPR_LEN = 160;
const MAX_TITLE_LEN = 36;

function clampText(raw: unknown, max: number): string {
  return String(raw ?? '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, max);
}

function parseMetrics(rawMetrics: unknown, limit = 6): InteractiveCaseMetric[] {
  if (!Array.isArray(rawMetrics)) return [];
  const metrics: InteractiveCaseMetric[] = [];
  for (const mItem of rawMetrics.slice(0, limit)) {
    if (!mItem || typeof mItem !== 'object') continue;
    const m = mItem as Record<string, unknown>;
    const ml = clampText(m.label, 20);
    const mv = clampText(m.value, 28);
    if (!ml || !mv) continue;
    const tone = m.tone === 'accent' || m.tone === 'warm' || m.tone === 'ok' ? m.tone : 'neutral';
    metrics.push({ label: ml, value: mv, tone });
  }
  return metrics;
}

/**
 * 纯确定性安全算术求值器（递归下降）：
 * 仅支持数字、变量名、`+ - * / ^ ( )` 以及 `min/max/abs/sqrt/round/pow`。
 */
export function evaluateSafeMathExpr(expr: string, vars: Record<string, number>): number | null {
  const src = String(expr ?? '').trim();
  if (!src || src.length > MAX_EXPR_LEN || !SAFE_EXPR_CHARS_RE.test(src)) return null;

  let pos = 0;
  const skipWs = () => {
    while (pos < src.length && /\s/.test(src[pos])) pos += 1;
  };
  const peek = () => {
    skipWs();
    return src[pos] || '';
  };

  function parseExpr(): number {
    let left = parseTerm();
    while (true) {
      const ch = peek();
      if (ch === '+') { pos += 1; left += parseTerm(); }
      else if (ch === '-') { pos += 1; left -= parseTerm(); }
      else break;
    }
    return left;
  }

  function parseTerm(): number {
    let left = parsePower();
    while (true) {
      const ch = peek();
      if (ch === '*') { pos += 1; left *= parsePower(); }
      else if (ch === '/') {
        pos += 1;
        const denom = parsePower();
        left = denom === 0 ? NaN : left / denom;
      } else break;
    }
    return left;
  }

  function parsePower(): number {
    let base = parseUnary();
    if (peek() === '^') {
      pos += 1;
      const exp = parsePower();
      base = Math.pow(base, exp);
    }
    return base;
  }

  function parseUnary(): number {
    const ch = peek();
    if (ch === '+') { pos += 1; return parseUnary(); }
    if (ch === '-') { pos += 1; return -parseUnary(); }
    return parsePrimary();
  }

  function parsePrimary(): number {
    skipWs();
    const ch = src[pos];
    if (ch === '(') {
      pos += 1;
      const val = parseExpr();
      if (peek() !== ')') throw new Error('missing-paren');
      pos += 1;
      return val;
    }
    const numMatch = src.slice(pos).match(/^(?:\d+\.\d*|\.\d+|\d+)/);
    if (numMatch) {
      pos += numMatch[0].length;
      return Number(numMatch[0]);
    }
    const idMatch = src.slice(pos).match(/^[a-zA-Z_][a-zA-Z0-9_]*/);
    if (idMatch) {
      const name = idMatch[0];
      pos += name.length;
      if (peek() === '(') {
        if (!ALLOWED_FUNCS.has(name)) throw new Error('forbidden-func');
        pos += 1;
        const args: number[] = [];
        if (peek() !== ')') {
          args.push(parseExpr());
          while (peek() === ',') {
            pos += 1;
            args.push(parseExpr());
          }
        }
        if (peek() !== ')') throw new Error('missing-paren');
        pos += 1;
        if (name === 'min') return args.length ? Math.min(...args) : NaN;
        if (name === 'max') return args.length ? Math.max(...args) : NaN;
        if (name === 'abs') return args.length === 1 ? Math.abs(args[0]) : NaN;
        if (name === 'sqrt') return args.length === 1 ? Math.sqrt(args[0]) : NaN;
        if (name === 'round') return args.length === 1 ? Math.round(args[0]) : NaN;
        if (name === 'pow') return args.length === 2 ? Math.pow(args[0], args[1]) : NaN;
      }
      if (!Object.prototype.hasOwnProperty.call(vars, name)) throw new Error('unknown-var');
      const v = vars[name];
      return typeof v === 'number' && Number.isFinite(v) ? v : NaN;
    }
    throw new Error('unexpected-token');
  }

  try {
    const val = parseExpr();
    skipWs();
    if (pos !== src.length || !Number.isFinite(val)) return null;
    return val;
  } catch {
    return null;
  }
}

export function validateInteractiveBoard(
  raw: unknown,
): { ok: true; board: InteractiveBoardV1 } | { ok: false; reason: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, reason: 'interactive-board-not-object' };
  }
  const obj = raw as Record<string, unknown>;
  if (obj.schema !== 'interactive-board/v1') {
    return { ok: false, reason: 'interactive-board-bad-schema' };
  }
  const title = clampText(obj.title, MAX_TITLE_LEN);
  if (!title) return { ok: false, reason: 'interactive-board-missing-title' };

  if (obj.kind === 'param-explorer') {
    if (!Array.isArray(obj.controls) || obj.controls.length < 1 || obj.controls.length > 3) {
      return { ok: false, reason: 'interactive-board-bad-controls' };
    }
    const controls: InteractiveControl[] = [];
    const seenIds = new Set<string>();
    const sampleVars: Record<string, number> = {};
    for (const item of obj.controls) {
      if (!item || typeof item !== 'object') return { ok: false, reason: 'interactive-board-bad-control-item' };
      const c = item as Record<string, unknown>;
      const id = String(c.id ?? '').trim();
      const label = clampText(c.label, 20);
      const min = Number(c.min);
      const max = Number(c.max);
      const step = Number(c.step);
      const value = Number(c.value);
      if (!ID_RE.test(id) || seenIds.has(id) || !label) return { ok: false, reason: 'interactive-board-bad-control-id' };
      if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) return { ok: false, reason: 'interactive-board-bad-range' };
      const safeStep = Number.isFinite(step) && step > 0 ? step : (max - min) / 20;
      const safeVal = Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : min;
      const unit = clampText(c.unit, 10);
      seenIds.add(id);
      sampleVars[id] = safeVal;
      controls.push({ id, label, min, max, step: safeStep, value: safeVal, ...(unit ? { unit } : {}) });
    }

    if (!Array.isArray(obj.outputs) || obj.outputs.length < 1 || obj.outputs.length > 4) {
      return { ok: false, reason: 'interactive-board-bad-outputs' };
    }
    const outputs: InteractiveOutput[] = [];
    for (const item of obj.outputs) {
      if (!item || typeof item !== 'object') return { ok: false, reason: 'interactive-board-bad-output-item' };
      const o = item as Record<string, unknown>;
      const id = String(o.id ?? '').trim();
      const label = clampText(o.label, 20);
      const expr = String(o.expr ?? '').trim();
      if (!ID_RE.test(id) || !label || !expr) return { ok: false, reason: 'interactive-board-bad-output-field' };
      const testVal = evaluateSafeMathExpr(expr, sampleVars);
      if (testVal === null) return { ok: false, reason: `interactive-board-bad-expr:${id}` };
      const unit = clampText(o.unit, 10);
      const precision = Number.isInteger(o.precision) ? Math.max(0, Math.min(4, Number(o.precision))) : 1;
      outputs.push({ id, label, expr, precision, ...(unit ? { unit } : {}) });
    }

    let chart: InteractiveChartSpec | undefined;
    if (obj.chart && typeof obj.chart === 'object' && !Array.isArray(obj.chart)) {
      const ch = obj.chart as Record<string, unknown>;
      const xControlId = String(ch.xControlId ?? '').trim();
      const yOutputId = String(ch.yOutputId ?? '').trim();
      if (controls.some((c) => c.id === xControlId) && outputs.some((o) => o.id === yOutputId)) {
        const xLabel = clampText(ch.xLabel, 18);
        const yLabel = clampText(ch.yLabel, 18);
        chart = { xControlId, yOutputId, ...(xLabel ? { xLabel } : {}), ...(yLabel ? { yLabel } : {}) };
      }
    }

    return {
      ok: true,
      board: { schema: 'interactive-board/v1', kind: 'param-explorer', title, controls, outputs, ...(chart ? { chart } : {}) },
    };
  }

  if (obj.kind === 'case-switcher') {
    if (!Array.isArray(obj.cases) || obj.cases.length < 2 || obj.cases.length > 4) {
      return { ok: false, reason: 'interactive-board-bad-cases' };
    }
    const cases: InteractiveCaseItem[] = [];
    const seen = new Set<string>();
    for (const item of obj.cases) {
      if (!item || typeof item !== 'object') return { ok: false, reason: 'interactive-board-bad-case-item' };
      const cs = item as Record<string, unknown>;
      const id = String(cs.id ?? '').trim();
      const label = clampText(cs.label, 18);
      if (!ID_RE.test(id) || seen.has(id) || !label) return { ok: false, reason: 'interactive-board-bad-case-id' };
      seen.add(id);
      const metrics = parseMetrics(cs.metrics, 6);
      if (!metrics.length) return { ok: false, reason: 'interactive-board-case-no-metrics' };
      const notes = Array.isArray(cs.notes)
        ? cs.notes.map((n) => clampText(n, 48)).filter(Boolean).slice(0, 3)
        : undefined;
      cases.push({ id, label, metrics, ...(notes?.length ? { notes } : {}) });
    }
    return { ok: true, board: { schema: 'interactive-board/v1', kind: 'case-switcher', title, cases } };
  }

  if (obj.kind === 'step-stepper') {
    if (!Array.isArray(obj.steps) || obj.steps.length < 2 || obj.steps.length > 6) {
      return { ok: false, reason: 'interactive-board-bad-steps' };
    }
    const steps: InteractiveStepItem[] = [];
    const seen = new Set<string>();
    for (const item of obj.steps) {
      if (!item || typeof item !== 'object') return { ok: false, reason: 'interactive-board-bad-step-item' };
      const st = item as Record<string, unknown>;
      const id = String(st.id ?? '').trim();
      const label = clampText(st.label, 24);
      const summary = clampText(st.summary, 120);
      if (!ID_RE.test(id) || seen.has(id) || !label || !summary) return { ok: false, reason: 'interactive-board-bad-step-field' };
      seen.add(id);
      const vars = Array.isArray(st.vars)
        ? st.vars.slice(0, 6).map((v) => {
            if (!v || typeof v !== 'object') return null;
            const vr = v as Record<string, unknown>;
            const vl = clampText(vr.label, 18);
            const vv = clampText(vr.value, 24);
            return vl && vv ? { label: vl, value: vv } : null;
          }).filter((x): x is InteractiveStepVar => Boolean(x))
        : undefined;
      steps.push({ id, label, summary, ...(vars?.length ? { vars } : {}) });
    }
    return { ok: true, board: { schema: 'interactive-board/v1', kind: 'step-stepper', title, steps } };
  }

  if (obj.kind === 'hypothesis-toggle') {
    if (!Array.isArray(obj.toggles) || obj.toggles.length < 2 || obj.toggles.length > 4) {
      return { ok: false, reason: 'interactive-board-bad-toggles' };
    }
    const toggles: InteractiveToggleItem[] = [];
    const seen = new Set<string>();
    for (const item of obj.toggles) {
      if (!item || typeof item !== 'object') return { ok: false, reason: 'interactive-board-bad-toggle-item' };
      const t = item as Record<string, unknown>;
      const id = String(t.id ?? '').trim();
      const label = clampText(t.label, 20);
      if (!ID_RE.test(id) || seen.has(id) || !label) return { ok: false, reason: 'interactive-board-bad-toggle-id' };
      seen.add(id);
      toggles.push({ id, label, defaultOn: t.defaultOn === true });
    }
    if (!Array.isArray(obj.outcomes) || obj.outcomes.length < 2 || obj.outcomes.length > 16) {
      return { ok: false, reason: 'interactive-board-bad-outcomes' };
    }
    const outcomes: InteractiveHypothesisOutcome[] = [];
    for (const item of obj.outcomes) {
      if (!item || typeof item !== 'object') continue;
      const o = item as Record<string, unknown>;
      const rawWhen = o.when && typeof o.when === 'object' && !Array.isArray(o.when)
        ? (o.when as Record<string, unknown>)
        : null;
      if (!rawWhen) continue;
      const when: Record<string, boolean> = {};
      for (const k of Object.keys(rawWhen)) {
        if (seen.has(k)) when[k] = rawWhen[k] === true;
      }
      if (Object.keys(when).length === 0) continue;
      const metrics = parseMetrics(o.metrics, 6);
      if (!metrics.length) continue;
      const observation = clampText(o.observation, 90);
      outcomes.push({ when, metrics, ...(observation ? { observation } : {}) });
    }
    if (outcomes.length < 2) return { ok: false, reason: 'interactive-board-insufficient-outcomes' };
    return { ok: true, board: { schema: 'interactive-board/v1', kind: 'hypothesis-toggle', title, toggles, outcomes } };
  }

  if (obj.kind === 'criteria-matrix') {
    if (!Array.isArray(obj.criteria) || obj.criteria.length < 2 || obj.criteria.length > 5) {
      return { ok: false, reason: 'interactive-board-bad-criteria' };
    }
    const criteria: InteractiveCriteriaItem[] = [];
    const seenCrit = new Set<string>();
    for (const item of obj.criteria) {
      if (!item || typeof item !== 'object') return { ok: false, reason: 'interactive-board-bad-criteria-item' };
      const cr = item as Record<string, unknown>;
      const id = String(cr.id ?? '').trim();
      const label = clampText(cr.label, 20);
      if (!ID_RE.test(id) || seenCrit.has(id) || !label) return { ok: false, reason: 'interactive-board-bad-criteria-id' };
      seenCrit.add(id);
      const hint = clampText(cr.hint, 48);
      criteria.push({ id, label, ...(hint ? { hint } : {}) });
    }
    if (!Array.isArray(obj.samples) || obj.samples.length < 2 || obj.samples.length > 6) {
      return { ok: false, reason: 'interactive-board-bad-samples' };
    }
    const samples: InteractiveSampleItem[] = [];
    const seenSamp = new Set<string>();
    for (const item of obj.samples) {
      if (!item || typeof item !== 'object') return { ok: false, reason: 'interactive-board-bad-sample-item' };
      const sp = item as Record<string, unknown>;
      const id = String(sp.id ?? '').trim();
      const label = clampText(sp.label, 20);
      const text = clampText(sp.text, 120);
      if (!ID_RE.test(id) || seenSamp.has(id) || !label || !text) return { ok: false, reason: 'interactive-board-bad-sample-field' };
      seenSamp.add(id);
      const cues: Record<string, string> = {};
      if (sp.cues && typeof sp.cues === 'object' && !Array.isArray(sp.cues)) {
        for (const [k, v] of Object.entries(sp.cues as Record<string, unknown>)) {
          if (seenCrit.has(k)) {
            const cv = clampText(v, 36);
            if (cv) cues[k] = cv;
          }
        }
      }
      samples.push({ id, label, text, ...(Object.keys(cues).length ? { cues } : {}) });
    }
    return {
      ok: true,
      board: {
        schema: 'interactive-board/v1',
        kind: 'criteria-matrix',
        title,
        criteria,
        samples,
        selfCheck: obj.selfCheck !== false,
      },
    };
  }

  if (obj.kind === 'text-anatomy') {
    if (!Array.isArray(obj.roles) || obj.roles.length < 2 || obj.roles.length > 5) {
      return { ok: false, reason: 'interactive-board-bad-roles' };
    }
    const roles: InteractiveAnatomyRole[] = [];
    const seenRole = new Set<string>();
    for (const item of obj.roles) {
      if (!item || typeof item !== 'object') return { ok: false, reason: 'interactive-board-bad-role-item' };
      const rl = item as Record<string, unknown>;
      const id = String(rl.id ?? '').trim();
      const label = clampText(rl.label, 18);
      if (!ID_RE.test(id) || seenRole.has(id) || !label) return { ok: false, reason: 'interactive-board-bad-role-id' };
      seenRole.add(id);
      const tone = rl.tone === 'accent' || rl.tone === 'warm' || rl.tone === 'ok' ? rl.tone : 'neutral';
      roles.push({ id, label, tone });
    }
    if (!Array.isArray(obj.blocks) || obj.blocks.length < 1 || obj.blocks.length > 4) {
      return { ok: false, reason: 'interactive-board-bad-blocks' };
    }
    const blocks: InteractiveAnatomyBlock[] = [];
    const seenBlock = new Set<string>();
    for (const item of obj.blocks) {
      if (!item || typeof item !== 'object') return { ok: false, reason: 'interactive-board-bad-block-item' };
      const bl = item as Record<string, unknown>;
      const id = String(bl.id ?? '').trim();
      if (!ID_RE.test(id) || seenBlock.has(id)) return { ok: false, reason: 'interactive-board-bad-block-id' };
      seenBlock.add(id);
      const heading = clampText(bl.heading, 28);
      const rawSegs = Array.isArray(bl.segments) ? bl.segments.slice(0, 16) : [];
      const segments: InteractiveAnatomySegment[] = [];
      for (const sItem of rawSegs) {
        if (!sItem || typeof sItem !== 'object') continue;
        const sg = sItem as Record<string, unknown>;
        const text = clampText(sg.text, 80);
        if (!text) continue;
        const roleId = typeof sg.roleId === 'string' && seenRole.has(sg.roleId.trim()) ? sg.roleId.trim() : undefined;
        segments.push({ text, ...(roleId ? { roleId } : {}) });
      }
      if (!segments.length) return { ok: false, reason: 'interactive-board-block-no-segments' };
      blocks.push({ id, ...(heading ? { heading } : {}), segments });
    }
    return { ok: true, board: { schema: 'interactive-board/v1', kind: 'text-anatomy', title, roles, blocks } };
  }

  if (obj.kind === 'viewpoint-clash') {
    if (!Array.isArray(obj.sides) || obj.sides.length !== 2) {
      return { ok: false, reason: 'interactive-board-bad-sides' };
    }
    const sides: InteractiveViewpointSide[] = [];
    const seenSide = new Set<string>();
    for (const item of obj.sides) {
      if (!item || typeof item !== 'object') return { ok: false, reason: 'interactive-board-bad-side-item' };
      const sd = item as Record<string, unknown>;
      const id = String(sd.id ?? '').trim();
      const label = clampText(sd.label, 24);
      const stance = clampText(sd.stance, 140);
      if (!ID_RE.test(id) || seenSide.has(id) || !label || !stance) {
        return { ok: false, reason: 'interactive-board-bad-side-field' };
      }
      seenSide.add(id);
      const rawReasons = Array.isArray(sd.reasons) ? sd.reasons.slice(0, 3) : [];
      const reasons = rawReasons.map((r) => clampText(r, 80)).filter(Boolean);
      if (!reasons.length) return { ok: false, reason: 'interactive-board-side-no-reasons' };
      sides.push({ id, label, stance, reasons });
    }
    const question = clampText(obj.question, 80);
    return {
      ok: true,
      board: {
        schema: 'interactive-board/v1',
        kind: 'viewpoint-clash',
        title,
        ...(question ? { question } : {}),
        sides,
      },
    };
  }

  return { ok: false, reason: 'interactive-board-unknown-kind' };
}

export function deriveInteractiveBoardSummary(board: InteractiveBoardV1): string {
  if (board.kind === 'param-explorer') {
    const vars: Record<string, number> = {};
    const ctrls = board.controls.map((c) => {
      vars[c.id] = c.value;
      return `${c.label}=${c.value}${c.unit || ''}`;
    });
    const outs = board.outputs.map((o) => {
      const v = evaluateSafeMathExpr(o.expr, vars);
      return `${o.label}=${v === null ? '?' : v.toFixed(o.precision ?? 1)}${o.unit || ''}`;
    });
    return `可交互参数板「${board.title}」：控件 ${ctrls.join('、')}；联动指标 ${outs.join('、')}。学生可拖动滑块观察变化。`.slice(0, 360);
  }
  if (board.kind === 'case-switcher') {
    const labels = board.cases.map((c) => c.label).join(' / ');
    return `可交互情境对照板「${board.title}」：含 ${board.cases.length} 个可切换情境（${labels}）。学生可点击切换查看对照指标。`.slice(0, 360);
  }
  if (board.kind === 'step-stepper') {
    const labels = board.steps.map((s) => s.label).join(' → ');
    return `可交互步骤推演板「${board.title}」：共 ${board.steps.length} 步（${labels}）。学生可逐帧点击推进观察变量变化。`.slice(0, 360);
  }
  if (board.kind === 'criteria-matrix') {
    const critLabels = board.criteria.map((c) => c.label).join('、');
    const sampLabels = board.samples.map((s) => s.label).join(' / ');
    return `标尺-样本对照板「${board.title}」：标尺（${critLabels}），全量展开 ${board.samples.length} 个样本（${sampLabels}）。`.slice(0, 360);
  }
  if (board.kind === 'text-anatomy') {
    const roleLabels = board.roles.map((r) => r.label).join('、');
    return `原文/结构解剖板「${board.title}」：角色标注（${roleLabels}），含 ${board.blocks.length} 段完整材料。`.slice(0, 360);
  }
  if (board.kind === 'viewpoint-clash') {
    const labels = board.sides.map((s) => s.label).join(' vs ');
    return `双观点交锋卡「${board.title}」：并列呈现 ${labels}。学生可选边或指出击穿其中一方的证据。`.slice(0, 360);
  }
  const labels = board.toggles.map((t) => t.label).join('、');
  return `可交互控制变量实验板「${board.title}」：开关条件（${labels}），共 ${board.outcomes.length} 组结果对照。`.slice(0, 360);
}
