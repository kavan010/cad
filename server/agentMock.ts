import type { Emit, TurnRequest } from './agent.js';

// ---------------------------------------------------------------------------
// Scripted, offline "model" for end-to-end tests of the agent pipeline
// (streaming, tool execution, change review, failure recovery) without an API
// key. It replays a fixed sequence of tool calls chosen by a keyword in the
// user's message, reading ids from earlier tool results like a model would.
// Enabled outside production only.
// ---------------------------------------------------------------------------

type Block = { type: string; [k: string]: unknown };
type Msg = { role: string; content: string | Block[] };
type Step = { text?: string; tools?: { name: string; input: Record<string, unknown> }[] };
type Ctx = { step: number; last: Record<string, unknown> | null; lastError: boolean; results: Record<string, unknown>[] };

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((res, rej) => {
    const t = setTimeout(res, ms);
    signal.addEventListener('abort', () => {
      clearTimeout(t);
      rej(new Error('aborted'));
    });
  });

const SCRIPTS: Record<string, (c: Ctx) => Step | null> = {
  plate: (c) => {
    const sk = c.results.find((r) => r.sketch && r.frame)?.sketch as string | undefined;
    switch (c.step) {
      case 0:
        return { text: 'Creating a 100 × 60 × 3 mm plate with four M3 clearance holes 5 mm from each corner.', tools: [{ name: 'get_document', input: {} }] };
      case 1:
        return {
          tools: [
            { name: 'update_plan', input: { steps: [{ text: 'Sketch 100×60 rectangle on XY', status: 'active' }, { text: 'Extrude 3 mm', status: 'pending' }, { text: 'Drill four M3 holes', status: 'pending' }, { text: 'Validate', status: 'pending' }] } },
            { name: 'create_sketch', input: { plane: 'XY', name: 'Plate outline' } },
          ],
        };
      case 2:
        return { tools: [{ name: 'sketch_add', input: { sketch: sk, items: [{ type: 'rect', center: [0, 0], width: 100, height: 60 }], dimension: 'size' } }] };
      case 3:
        return { tools: [{ name: 'extrude', input: { sketch: sk, distance: 3, operation: 'new', name: 'Plate' } }] };
      case 4:
        return {
          tools: [
            { name: 'update_plan', input: { steps: [{ text: 'Sketch 100×60 rectangle on XY', status: 'done' }, { text: 'Extrude 3 mm', status: 'done' }, { text: 'Drill four M3 holes', status: 'active' }, { text: 'Validate', status: 'pending' }] } },
            { name: 'hole', input: { face: { body: 'Plate', direction: '+Z' }, world_positions: [[-45, -25, 3], [45, -25, 3], [45, 25, 3], [-45, 25, 3]], diameter: 3.4, through_all: true, name: 'M3 holes' } },
          ],
        };
      case 5:
        return { tools: [{ name: 'validate_design', input: {} }] };
      case 6:
        return null;
    }
    return null;
  },
  thicker: (c) => {
    switch (c.step) {
      case 0:
        return { text: 'Making the plate thicker.', tools: [{ name: 'get_document', input: {} }] };
      case 1: {
        const feats = (c.last?.features ?? []) as { id: string; type: string }[];
        const ex = feats.find((f) => f.type === 'extrude');
        return { tools: [{ name: 'edit_feature', input: { feature: ex?.id ?? 'Plate', params: { distance: 8 } } }] };
      }
      default:
        return null;
    }
  },
  fail: (c) => {
    switch (c.step) {
      case 0:
        return { text: 'Rounding the plate edges.', tools: [{ name: 'fillet', input: { edges: { body: 'Plate', parallel_to: 'Z' }, radius: 40 } }] };
      case 1:
        // the 40 mm fillet cannot fit a 60 mm wide plate corner pair: retry smaller
        return c.lastError ? { text: 'That radius is too large for the plate; retrying with 5 mm.', tools: [{ name: 'fillet', input: { edges: { body: 'Plate', parallel_to: 'Z' }, radius: 5 } }] } : null;
      default:
        return null;
    }
  },
  component: (c) => {
    switch (c.step) {
      case 0:
        return { text: 'Looking up a NEMA 17 motor.', tools: [{ name: 'search_library', input: { query: 'nema 17' } }] };
      case 1: {
        const hits = (c.last?.results ?? []) as { key: string }[];
        return { tools: [{ name: 'insert_component', input: { key: hits[0]?.key ?? 'builtin:nema17', position: [0, 0, 20], name: 'Motor' } }] };
      }
      case 2:
        return { tools: [{ name: 'get_component', input: { component: 'Motor' } }, { name: 'check_interference', input: {} }] };
      default:
        return null;
    }
  },
  view: (c) => (c.step === 0 ? { tools: [{ name: 'view_model', input: { views: ['iso', 'top'] } }] } : null),
  slow: (c) => (c.step < 30 ? { text: `Step ${c.step + 1}.`, tools: [{ name: 'get_document', input: {} }] } : null),
};

function textOf(m: Msg): string {
  if (typeof m.content === 'string') return m.content;
  return m.content
    .filter((b) => b.type === 'text')
    .map((b) => String(b.text))
    .join('\n');
}

function context(messages: Msg[]): { script: string | null; ctx: Ctx } {
  // the current run starts at the last user message that has text (not only tool results)
  let start = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === 'user' && (typeof m.content === 'string' || m.content.some((b) => b.type === 'text'))) {
      start = i;
      break;
    }
  }
  const prompt = textOf(messages[start]).toLowerCase();
  const script = Object.keys(SCRIPTS).find((k) => new RegExp(`\\btest[: ]+${k}\\b`).test(prompt)) ?? null;
  const results: Record<string, unknown>[] = [];
  let last: Record<string, unknown> | null = null;
  let lastError = false;
  let step = 0;
  for (const m of messages.slice(start + 1)) {
    if (m.role === 'assistant') step++;
    if (m.role === 'user' && Array.isArray(m.content)) {
      for (const b of m.content) {
        if (b.type !== 'tool_result') continue;
        const inner = Array.isArray(b.content) ? (b.content as Block[]) : [{ type: 'text', text: String(b.content ?? '') }];
        const t = inner.find((x) => x.type === 'text')?.text as string | undefined;
        lastError = !!b.is_error;
        try {
          last = t ? JSON.parse(t) : null;
        } catch {
          last = null;
        }
        if (last) results.push(last);
      }
    }
  }
  return { script, ctx: { step, last, lastError, results } };
}

export async function mockTurn(body: TurnRequest, emit: Emit, signal: AbortSignal) {
  const { script, ctx } = context(body.messages as Msg[]);
  emit({ type: 'meta', model: 'mock' });
  const step: Step | null = script ? SCRIPTS[script](ctx) : { text: 'Scripted test model: start a message with "test: plate", "test: thicker", "test: fail", "test: component", "test: view" or "test: slow".' };
  const content: Block[] = [];
  let index = 0;
  const text = step ? (step.text ?? '') : ctx.step > 0 ? 'Done. The changes are ready for review.' : '';
  if (text) {
    emit({ type: 'block_start', index, block: { type: 'text' } });
    for (const w of text.match(/\S+\s*/g) ?? []) {
      await sleep(12, signal);
      emit({ type: 'delta', index, kind: 'text', text: w });
    }
    emit({ type: 'block_stop', index });
    content.push({ type: 'text', text });
    index++;
  }
  for (const t of step?.tools ?? []) {
    const id = `toolu_mock_${Math.random().toString(36).slice(2, 10)}`;
    emit({ type: 'block_start', index, block: { type: 'tool_use', id, name: t.name } });
    await sleep(20, signal);
    emit({ type: 'block_stop', index });
    content.push({ type: 'tool_use', id, name: t.name, input: t.input });
    index++;
  }
  emit({ type: 'done', message: { content, stop_reason: step?.tools?.length ? 'tool_use' : 'end_turn', stop_details: null, usage: { input_tokens: 0, output_tokens: 0 }, model: 'mock' } });
}
