import { describe, expect, it } from 'vitest';
import { MODEL_OPTIONS, SYSTEM_PROMPT, TOOLS, toolsForModel } from '../src/agent/spec';
import { validateInput } from '../src/agent/validate';
import { analyseBody } from '../src/agent/dfm';
import { paramDiff } from '../src/agent/describe';
import { makeExtrude, newDocument } from '../src/doc/factory';
import type { BodyMesh } from '../src/kernel/protocol';

// The agent's tool contract: what the model is offered must be valid, unique,
// stable and executable.

describe('agent tool contract', () => {
  it('has unique, API-valid tool names', () => {
    const names = TOOLS.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const n of names) expect(n).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
  });

  it('declares object schemas with known keywords only', () => {
    const allowed = new Set(['type', 'properties', 'required', 'additionalProperties', 'items', 'minItems', 'maxItems', 'enum', 'anyOf', 'description']);
    const walk = (s: Record<string, unknown>, path: string) => {
      for (const k of Object.keys(s)) expect(allowed.has(k), `${path}.${k}`).toBe(true);
      if (s.properties) for (const [k, v] of Object.entries(s.properties as Record<string, Record<string, unknown>>)) walk(v, `${path}.${k}`);
      if (s.items) walk(s.items as Record<string, unknown>, `${path}[]`);
      if (s.anyOf) (s.anyOf as Record<string, unknown>[]).forEach((a, i) => walk(a, `${path}|${i}`));
      if (s.required) for (const r of s.required as string[]) expect(Object.keys((s.properties ?? {}) as object), `${path} requires ${r}`).toContain(r);
    };
    for (const t of TOOLS) {
      expect(t.input_schema.type).toBe('object');
      walk(t.input_schema, t.name);
      expect(t.description.length).toBeGreaterThan(30);
    }
  });

  it('sends only API fields to the model', () => {
    for (const t of toolsForModel()) expect(Object.keys(t).sort()).toEqual(['description', 'input_schema', 'name']);
  });

  it('every tool has an executor', async () => {
    // the executor registry lists exactly the tools the model is offered
    const src = await import('node:fs').then((fs) => fs.readFileSync(new URL('../src/agent/tools/index.ts', import.meta.url), 'utf8'));
    const block = src.slice(src.indexOf('const EXECUTORS'), src.indexOf('};', src.indexOf('const EXECUTORS')));
    const keys = [...block.matchAll(/^\s+([a-z_]+):/gm)].map((m) => m[1]);
    expect(keys.sort()).toEqual(TOOLS.map((t) => t.name).sort());
  });

  it('keeps the system prompt stable and offers a default model', () => {
    expect(SYSTEM_PROMPT).not.toMatch(/\$\{|Date|\d{4}-\d{2}-\d{2}/); // no volatile content: it is the cached prefix
    expect(MODEL_OPTIONS.find((m) => m.id === 'claude-opus-5-5')).toBeTruthy();
  });
});

describe('tool input validation', () => {
  const schema = TOOLS.find((t) => t.name === 'extrude')!.input_schema;
  it('accepts a valid input', () => {
    expect(validateInput(schema, { sketch: 'Sketch1', distance: 3, operation: 'new' })).toEqual([]);
    expect(validateInput(schema, { sketch: 'Sketch1', profiles: [[0, 0]], distance: 3, operation: 'cut' })).toEqual([]);
  });
  it('rejects wrong types, enums, unknown fields and missing fields', () => {
    expect(validateInput(schema, { sketch: 'S', distance: '3', operation: 'new' })[0]).toMatch(/distance must be a number/);
    expect(validateInput(schema, { sketch: 'S', distance: 3, operation: 'add' })[0]).toMatch(/operation must be one of/);
    expect(validateInput(schema, { sketch: 'S', distance: 3, operation: 'new', depth: 2 })[0]).toMatch(/depth is not a valid field/);
    expect(validateInput(schema, { sketch: 'S', distance: 3 })[0]).toMatch(/operation is required/);
  });
  it('handles anyOf selectors', () => {
    const fillet = TOOLS.find((t) => t.name === 'fillet')!.input_schema;
    expect(validateInput(fillet, { edges: 'selected', radius: 2 })).toEqual([]);
    expect(validateInput(fillet, { edges: { body: 'Body1', parallel_to: 'Z' }, radius: 2 })).toEqual([]);
    expect(validateInput(fillet, { edges: { body: 'Body1', parallel_to: 'W' }, radius: 2 }).length).toBeGreaterThan(0);
  });
});

describe('change review', () => {
  it('describes parameter changes in friendly units', () => {
    const d = newDocument('t');
    const a = makeExtrude(d, { distance: 3 });
    const b = { ...a, distance: 8, name: 'Plate' };
    const diff = paramDiff(a, b, d, d);
    expect(diff).toContainEqual({ key: 'name', from: a.name, to: 'Plate' });
    expect(diff).toContainEqual({ key: 'distance', from: '3', to: '8' });
  });
});

describe('manufacturing analysis', () => {
  // a closed 10 x 10 x 2 box mesh (12 outward triangles), one B-rep face per side
  function boxMesh(sx: number, sy: number, sz: number): BodyMesh {
    const P: number[] = [];
    const N: number[] = [];
    const I: number[] = [];
    const faces: BodyMesh['faces'] = [];
    const quad = (o: number[], u: number[], v: number[], n: number[]) => {
      const base = P.length / 3;
      for (const [a, b] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
        P.push(o[0] + u[0] * a + v[0] * b, o[1] + u[1] * a + v[1] * b, o[2] + u[2] * a + v[2] * b);
        N.push(...n);
      }
      const start = I.length;
      I.push(base, base + 1, base + 2, base, base + 2, base + 3);
      const c = [o[0] + (u[0] + v[0]) / 2, o[1] + (u[1] + v[1]) / 2, o[2] + (u[2] + v[2]) / 2] as [number, number, number];
      faces.push({ name: `f${faces.length}`, start, count: 6, type: 'plane', area: 1, center: c, normal: n as [number, number, number], origin: c });
    };
    quad([0, 0, 0], [0, sy, 0], [sx, 0, 0], [0, 0, -1]);
    quad([0, 0, sz], [sx, 0, 0], [0, sy, 0], [0, 0, 1]);
    quad([0, 0, 0], [sx, 0, 0], [0, 0, sz], [0, -1, 0]);
    quad([0, sy, 0], [0, 0, sz], [sx, 0, 0], [0, 1, 0]);
    quad([0, 0, 0], [0, 0, sz], [0, sy, 0], [-1, 0, 0]);
    quad([sx, 0, 0], [0, sy, 0], [0, 0, sz], [1, 0, 0]);
    return { positions: new Float32Array(P), normals: new Float32Array(N), indices: new Uint32Array(I), faces, edgePositions: new Float32Array(), edges: [], vertices: [] };
  }

  it('measures wall thickness by ray casting', () => {
    const m = boxMesh(10, 10, 2);
    const r = analyseBody(m, { id: 'b', name: 'Box', volume: 200, bbox: [[0, 0, 0], [10, 10, 2]] }, 'fdm', { minWall: 1.2, buildVolume: [256, 256, 256], plateZ: 0 });
    expect(r.wall?.min).toBeCloseTo(2, 2);
    expect(r.findings.find((f) => f.check === 'wall_thickness')).toBeUndefined();
    const thin = analyseBody(m, { id: 'b', name: 'Box', volume: 200, bbox: [[0, 0, 0], [10, 10, 2]] }, 'fdm', { minWall: 3, buildVolume: [256, 256, 256], plateZ: 0 });
    expect(thin.findings.find((f) => f.check === 'wall_thickness')).toBeTruthy();
  });

  it('flags parts larger than the build volume and down-facing faces above the plate', () => {
    const m = boxMesh(300, 10, 10);
    const r = analyseBody(m, { id: 'b', name: 'Bar', volume: 30000, bbox: [[0, 0, 0], [300, 10, 10]] }, 'fdm', { minWall: 1.2, buildVolume: [256, 256, 256], plateZ: 0 });
    expect(r.findings.some((f) => f.check === 'build_volume')).toBe(true);
    // lifted 5 mm off the plate: its bottom face is an overhang
    const lifted = analyseBody(m, { id: 'b', name: 'Bar', volume: 30000, bbox: [[0, 0, 0], [300, 10, 10]] }, 'fdm', { minWall: 1.2, buildVolume: [400, 400, 400], plateZ: -5 });
    expect(lifted.findings.some((f) => f.check === 'overhangs')).toBe(true);
  });
});
