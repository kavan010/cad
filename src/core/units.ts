// Unit handling. Internally every length is millimetres and every angle radians.
// User input accepts arithmetic expressions with optional unit suffixes.

export type LengthUnit = 'mm' | 'cm' | 'm' | 'in' | 'ft';
export type QuantityKind = 'length' | 'angle' | 'count' | 'scalar';

export const LENGTH_FACTORS: Record<string, number> = {
  mm: 1,
  cm: 10,
  m: 1000,
  in: 25.4,
  '"': 25.4,
  ft: 304.8,
  "'": 304.8,
};
const ANGLE_FACTORS: Record<string, number> = {
  rad: 1,
  deg: Math.PI / 180,
  '°': Math.PI / 180,
};

type Dim = 'none' | 'len' | 'ang';
interface Q {
  v: number;
  d: Dim;
}

class ExprError extends Error {}

interface Ctx {
  lengthUnit: LengthUnit;
  kind: QuantityKind;
}

const FUNCS: Record<string, (args: Q[], ctx: Ctx) => Q> = {
  sqrt: ([a]) => ({ v: Math.sqrt(a.v), d: a.d }),
  abs: ([a]) => ({ v: Math.abs(a.v), d: a.d }),
  round: ([a]) => ({ v: Math.round(a.v), d: a.d }),
  floor: ([a]) => ({ v: Math.floor(a.v), d: a.d }),
  ceil: ([a]) => ({ v: Math.ceil(a.v), d: a.d }),
  min: (args) => ({ v: Math.min(...args.map((a) => a.v)), d: args[0]?.d ?? 'none' }),
  max: (args) => ({ v: Math.max(...args.map((a) => a.v)), d: args[0]?.d ?? 'none' }),
  sin: ([a]) => ({ v: Math.sin(toRad(a)), d: 'none' }),
  cos: ([a]) => ({ v: Math.cos(toRad(a)), d: 'none' }),
  tan: ([a]) => ({ v: Math.tan(toRad(a)), d: 'none' }),
  asin: ([a]) => ({ v: Math.asin(a.v), d: 'ang' }),
  acos: ([a]) => ({ v: Math.acos(a.v), d: 'ang' }),
  atan: ([a]) => ({ v: Math.atan(a.v), d: 'ang' }),
  atan2: ([a, b]) => ({ v: Math.atan2(a.v, b.v), d: 'ang' }),
};
const toRad = (a: Q) => (a.d === 'ang' ? a.v : (a.v * Math.PI) / 180);

const CONSTS: Record<string, number> = { pi: Math.PI, e: Math.E };

function tokenize(src: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (/[0-9.]/.test(c)) {
      let j = i + 1;
      while (j < src.length && /[0-9.]/.test(src[j])) j++;
      if (j < src.length && /[eE]/.test(src[j]) && /[-+0-9]/.test(src[j + 1] ?? '')) {
        j++;
        if (/[-+]/.test(src[j])) j++;
        while (j < src.length && /[0-9]/.test(src[j])) j++;
      }
      out.push(src.slice(i, j));
      i = j;
      continue;
    }
    if (/[a-zA-Z_]/.test(c)) {
      let j = i + 1;
      while (j < src.length && /[a-zA-Z_0-9]/.test(src[j])) j++;
      out.push(src.slice(i, j));
      i = j;
      continue;
    }
    if ('+-*/^(),°"\''.includes(c)) {
      out.push(c);
      i++;
      continue;
    }
    throw new ExprError(`Unexpected '${c}'`);
  }
  return out;
}

class Parser {
  private p = 0;
  constructor(private toks: string[], private ctx: Ctx) {}
  peek() {
    return this.toks[this.p];
  }
  next() {
    return this.toks[this.p++];
  }
  done() {
    return this.p >= this.toks.length;
  }
  expect(t: string) {
    if (this.next() !== t) throw new ExprError(`Expected '${t}'`);
  }
  expr(): Q {
    let a = this.term();
    while (this.peek() === '+' || this.peek() === '-') {
      const op = this.next();
      const b = this.term();
      a = this.addSub(a, b, op === '+' ? 1 : -1);
    }
    return a;
  }
  private addSub(a: Q, b: Q, s: number): Q {
    // Unit-less operands in additive context take the context default unit.
    const dd = a.d !== 'none' ? a.d : b.d;
    const ca = this.coerce(a, dd);
    const cb = this.coerce(b, dd);
    return { v: ca + s * cb, d: dd };
  }
  private coerce(q: Q, d: Dim): number {
    if (q.d === d || d === 'none') return q.v;
    if (q.d !== 'none') throw new ExprError('Mismatched units');
    if (d === 'len') return q.v * LENGTH_FACTORS[this.ctx.lengthUnit];
    if (d === 'ang') return (q.v * Math.PI) / 180;
    return q.v;
  }
  term(): Q {
    let a = this.power();
    while (this.peek() === '*' || this.peek() === '/') {
      const op = this.next();
      const b = this.power();
      if (op === '*') {
        if (a.d !== 'none' && b.d !== 'none') throw new ExprError('Cannot multiply two quantities with units');
        a = { v: a.v * b.v, d: a.d !== 'none' ? a.d : b.d };
      } else {
        if (b.v === 0) throw new ExprError('Division by zero');
        if (b.d !== 'none') {
          if (a.d !== b.d) throw new ExprError('Mismatched units');
          a = { v: a.v / b.v, d: 'none' };
        } else a = { v: a.v / b.v, d: a.d };
      }
    }
    return a;
  }
  power(): Q {
    const a = this.unary();
    if (this.peek() === '^') {
      this.next();
      const b = this.power();
      if (b.d !== 'none') throw new ExprError('Exponent must be unitless');
      return { v: Math.pow(a.v, b.v), d: a.d };
    }
    return a;
  }
  unary(): Q {
    if (this.peek() === '-') {
      this.next();
      const q = this.unary();
      return { v: -q.v, d: q.d };
    }
    if (this.peek() === '+') {
      this.next();
      return this.unary();
    }
    return this.postfix();
  }
  postfix(): Q {
    const q = this.primary();
    const t = this.peek();
    if (t !== undefined) {
      const lower = t.toLowerCase();
      if (lower in LENGTH_FACTORS && q.d === 'none') {
        this.next();
        return { v: q.v * LENGTH_FACTORS[lower], d: 'len' };
      }
      if (lower in ANGLE_FACTORS && q.d === 'none') {
        this.next();
        return { v: q.v * ANGLE_FACTORS[lower], d: 'ang' };
      }
    }
    return q;
  }
  primary(): Q {
    const t = this.next();
    if (t === undefined) throw new ExprError('Unexpected end');
    if (t === '(') {
      const q = this.expr();
      this.expect(')');
      return q;
    }
    if (/^[0-9.]/.test(t)) {
      const v = Number(t);
      if (!Number.isFinite(v)) throw new ExprError(`Bad number '${t}'`);
      return { v, d: 'none' };
    }
    if (/^[a-zA-Z_]/.test(t)) {
      const name = t.toLowerCase();
      if (this.peek() === '(') {
        const fn = FUNCS[name];
        if (!fn) throw new ExprError(`Unknown function '${t}'`);
        this.next();
        const args: Q[] = [];
        if (this.peek() !== ')') {
          args.push(this.expr());
          while (this.peek() === ',') {
            this.next();
            args.push(this.expr());
          }
        }
        this.expect(')');
        return fn(args, this.ctx);
      }
      if (name in CONSTS) return { v: CONSTS[name], d: 'none' };
      throw new ExprError(`Unknown name '${t}'`);
    }
    throw new ExprError(`Unexpected '${t}'`);
  }
}

export interface EvalResult {
  ok: boolean;
  value: number; // base units (mm / rad / plain)
  error?: string;
}

/**
 * Evaluate a user expression. Lengths return millimetres, angles radians.
 * A bare number is interpreted in the document's length unit (or degrees).
 */
export function evaluate(src: string, kind: QuantityKind, lengthUnit: LengthUnit = 'mm'): EvalResult {
  const text = src.trim();
  if (!text) return { ok: false, value: NaN, error: 'Empty value' };
  try {
    const toks = tokenize(text);
    const parser = new Parser(toks, { lengthUnit, kind });
    const q = parser.expr();
    if (!parser.done()) throw new ExprError(`Unexpected '${parser.peek()}'`);
    let v = q.v;
    if (kind === 'length') {
      if (q.d === 'ang') throw new ExprError('Expected a length');
      if (q.d === 'none') v *= LENGTH_FACTORS[lengthUnit];
    } else if (kind === 'angle') {
      if (q.d === 'len') throw new ExprError('Expected an angle');
      if (q.d === 'none') v = (v * Math.PI) / 180;
    } else if (kind === 'count') {
      if (q.d !== 'none') throw new ExprError('Expected a number');
      v = Math.round(v);
    }
    if (!Number.isFinite(v)) throw new ExprError('Result is not a number');
    return { ok: true, value: v };
  } catch (e) {
    return { ok: false, value: NaN, error: e instanceof Error ? e.message : String(e) };
  }
}

export function lengthToUnit(mm: number, unit: LengthUnit) {
  return mm / LENGTH_FACTORS[unit];
}

function trimNumber(v: number, decimals: number) {
  if (Math.abs(v) < 0.5 * Math.pow(10, -decimals)) v = 0;
  let s = v.toFixed(decimals);
  if (s.includes('.')) s = s.replace(/0+$/, '').replace(/\.$/, '');
  return s === '-0' ? '0' : s;
}

export function unitDecimals(unit: LengthUnit) {
  return unit === 'mm' ? 2 : unit === 'cm' ? 3 : unit === 'm' ? 4 : unit === 'in' ? 3 : 4;
}

/** Format a millimetre length in the given display unit. */
export function formatLength(mm: number, unit: LengthUnit, withUnit = true, decimals = unitDecimals(unit)) {
  const s = trimNumber(lengthToUnit(mm, unit), decimals);
  return withUnit ? `${s} ${unit}` : s;
}

export function formatAngle(rad: number, withUnit = true, decimals = 2) {
  const s = trimNumber((rad * 180) / Math.PI, decimals);
  return withUnit ? `${s}°` : s;
}

export function formatQuantity(v: number, kind: QuantityKind, unit: LengthUnit, withUnit = true) {
  if (kind === 'length') return formatLength(v, unit, withUnit);
  if (kind === 'angle') return formatAngle(v, withUnit);
  if (kind === 'count') return String(Math.round(v));
  return trimNumber(v, 4);
}

export function formatArea(mm2: number, unit: LengthUnit) {
  const f = LENGTH_FACTORS[unit];
  return `${trimNumber(mm2 / (f * f), unitDecimals(unit))} ${unit}²`;
}
export function formatVolume(mm3: number, unit: LengthUnit) {
  const f = LENGTH_FACTORS[unit];
  return `${trimNumber(mm3 / (f * f * f), unitDecimals(unit))} ${unit}³`;
}
