// Minimal JSON-schema validator for tool inputs (the subset spec.ts uses:
// type, properties, required, additionalProperties, items, minItems, maxItems,
// enum, anyOf). Tool inputs are streamed eagerly by the model API, so every
// input is checked here before a tool touches the document.

type Schema = Record<string, unknown>;

function typeOk(t: string, v: unknown): boolean {
  switch (t) {
    case 'object':
      return !!v && typeof v === 'object' && !Array.isArray(v);
    case 'array':
      return Array.isArray(v);
    case 'string':
      return typeof v === 'string';
    case 'number':
      return typeof v === 'number' && Number.isFinite(v);
    case 'integer':
      return typeof v === 'number' && Number.isInteger(v);
    case 'boolean':
      return typeof v === 'boolean';
    default:
      return true;
  }
}

function check(s: Schema, v: unknown, path: string, out: string[]) {
  if (Array.isArray(s.anyOf)) {
    const ok = (s.anyOf as Schema[]).some((alt) => {
      const tmp: string[] = [];
      check(alt, v, path, tmp);
      return !tmp.length;
    });
    if (!ok) out.push(`${path || 'input'} does not match any allowed form`);
    return;
  }
  if (typeof s.type === 'string' && !typeOk(s.type, v)) {
    out.push(`${path || 'input'} must be ${s.type === 'integer' ? 'an integer' : `a${/^[aeiou]/.test(s.type) ? 'n' : ''} ${s.type}`}`);
    return;
  }
  if (Array.isArray(s.enum) && !s.enum.includes(v as never)) {
    out.push(`${path || 'input'} must be one of ${(s.enum as unknown[]).map((x) => JSON.stringify(x)).join(', ')}`);
    return;
  }
  if (s.type === 'array' && Array.isArray(v)) {
    if (typeof s.minItems === 'number' && v.length < s.minItems) out.push(`${path} needs at least ${s.minItems} item(s)`);
    if (typeof s.maxItems === 'number' && v.length > s.maxItems) out.push(`${path} allows at most ${s.maxItems} item(s)`);
    if (s.items) v.forEach((x, i) => check(s.items as Schema, x, `${path}[${i}]`, out));
  }
  if (s.type === 'object' && v && typeof v === 'object') {
    const props = (s.properties ?? {}) as Record<string, Schema>;
    for (const r of (s.required ?? []) as string[]) if ((v as Record<string, unknown>)[r] === undefined) out.push(`${path ? path + '.' : ''}${r} is required`);
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (x === undefined) continue;
      if (props[k]) check(props[k], x, path ? `${path}.${k}` : k, out);
      else if (s.additionalProperties === false) out.push(`${path ? path + '.' : ''}${k} is not a valid field`);
    }
  }
}

export function validateInput(schema: Schema, input: unknown): string[] {
  const out: string[] = [];
  check(schema, input ?? {}, '', out);
  return out;
}
