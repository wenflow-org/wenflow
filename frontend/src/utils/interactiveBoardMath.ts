/**
 * 声明式交互白板（interactive-board/v1）前端类型与安全算术求值器。
 * 纯递归下降解析，零 eval / new Function，与后端 `backend/src/core/interactive-board.ts` 同源。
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

export interface InteractiveViewpointSide {
  id: string;
  label: string;
  stance: string;
  reasons: string[];
}

export type InteractiveBoardV1 =
  | { schema: 'interactive-board/v1'; kind: 'param-explorer'; title: string; controls: InteractiveControl[]; outputs: InteractiveOutput[]; chart?: InteractiveChartSpec }
  | { schema: 'interactive-board/v1'; kind: 'case-switcher'; title: string; cases: InteractiveCaseItem[] }
  | { schema: 'interactive-board/v1'; kind: 'step-stepper'; title: string; steps: InteractiveStepItem[] }
  | { schema: 'interactive-board/v1'; kind: 'hypothesis-toggle'; title: string; toggles: InteractiveToggleItem[]; outcomes: InteractiveHypothesisOutcome[] }
  | { schema: 'interactive-board/v1'; kind: 'criteria-matrix'; title: string; criteria: InteractiveCriteriaItem[]; samples: InteractiveSampleItem[]; selfCheck?: boolean }
  | { schema: 'interactive-board/v1'; kind: 'text-anatomy'; title: string; roles: InteractiveAnatomyRole[]; blocks: InteractiveAnatomyBlock[] }
  | { schema: 'interactive-board/v1'; kind: 'viewpoint-clash'; title: string; question?: string; sides: InteractiveViewpointSide[] };

const SAFE_EXPR_CHARS_RE = /^[0-9a-zA-Z_+\-*/^().,\s]+$/;
const ALLOWED_FUNCS = new Set(['min', 'max', 'abs', 'sqrt', 'round', 'pow']);

export function evaluateSafeMathExpr(expr: string, vars: Record<string, number>): number | null {
  const src = String(expr ?? '').trim();
  if (!src || src.length > 160 || !SAFE_EXPR_CHARS_RE.test(src)) return null;
  let pos = 0;
  const skipWs = () => { while (pos < src.length && /\s/.test(src[pos])) pos += 1; };
  const peek = () => { skipWs(); return src[pos] || ''; };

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
      else if (ch === '/') { pos += 1; const d = parsePower(); left = d === 0 ? NaN : left / d; }
      else break;
    }
    return left;
  }
  function parsePower(): number {
    let base = parseUnary();
    if (peek() === '^') { pos += 1; base = Math.pow(base, parsePower()); }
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
    if (src[pos] === '(') {
      pos += 1;
      const val = parseExpr();
      if (peek() !== ')') throw new Error('missing-paren');
      pos += 1;
      return val;
    }
    const nm = src.slice(pos).match(/^(?:\d+\.\d*|\.\d+|\d+)/);
    if (nm) { pos += nm[0].length; return Number(nm[0]); }
    const im = src.slice(pos).match(/^[a-zA-Z_][a-zA-Z0-9_]*/);
    if (im) {
      const name = im[0];
      pos += name.length;
      if (peek() === '(') {
        if (!ALLOWED_FUNCS.has(name)) throw new Error('forbidden-func');
        pos += 1;
        const args: number[] = [];
        if (peek() !== ')') {
          args.push(parseExpr());
          while (peek() === ',') { pos += 1; args.push(parseExpr()); }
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
      return Number.isFinite(vars[name]) ? vars[name] : NaN;
    }
    throw new Error('unexpected-token');
  }
  try {
    const val = parseExpr();
    skipWs();
    return pos === src.length && Number.isFinite(val) ? val : null;
  } catch {
    return null;
  }
}

export function isInteractiveBoardV1(raw: unknown): raw is InteractiveBoardV1 {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const o = raw as Record<string, unknown>;
  return o.schema === 'interactive-board/v1'
    && (
      o.kind === 'param-explorer'
      || o.kind === 'case-switcher'
      || o.kind === 'step-stepper'
      || o.kind === 'hypothesis-toggle'
      || o.kind === 'criteria-matrix'
      || o.kind === 'text-anatomy'
      || o.kind === 'viewpoint-clash'
    );
}
