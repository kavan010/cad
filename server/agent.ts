import type { IncomingMessage, ServerResponse } from 'node:http';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import Anthropic from '@anthropic-ai/sdk';
import { MODEL_OPTIONS, SYSTEM_PROMPT, toolsForModel } from '../src/agent/spec.js';
import { mockTurn } from './agentMock.js';

// ---------------------------------------------------------------------------
// CAD agent API (server side only — provider keys never reach the browser).
//
//   GET  /api/agent/config   which providers/models are configured
//   POST /api/agent/turn     run ONE model turn and stream it back as SSE
//   POST /api/agent/fetch    download a CAD file for import (SSRF-guarded)
//
// The agent loop itself runs in the browser: the tools act on the live CAD
// document there. Each loop iteration posts the append-only conversation here;
// the server adds the system prompt + tool definitions, calls the provider and
// relays a normalised event stream:
//   {type:'meta', model}
//   {type:'block_start', index, block:{type, id?, name?}}
//   {type:'delta', index, kind:'text'|'thinking'|'input', text}
//   {type:'block_stop', index}
//   {type:'done', message:{content, stop_reason, stop_details, usage, model}}
//   {type:'error', error, status?, retryable}
// ---------------------------------------------------------------------------

export interface AgentEnv {
  anthropicKey: string;
  openaiKey: string;
  /** OpenAI-compatible base URL (OpenAI, OpenRouter, a local server…). */
  openaiBase: string;
  /** Comma-separated model ids offered for the OpenAI-compatible provider. */
  openaiModels: string;
  /** Optional shared secret: when set, requests must send x-agent-token. */
  accessToken: string;
  /** Enable the scripted offline provider (tests). */
  allowMock: boolean;
}

export function agentEnvFromProcess(): AgentEnv {
  const e = process.env;
  return {
    anthropicKey: e.ANTHROPIC_API_KEY ?? '',
    openaiKey: e.OPENAI_API_KEY ?? '',
    openaiBase: e.OPENAI_BASE_URL ?? 'https://api.openai.com/v1',
    openaiModels: e.OPENAI_MODELS ?? '',
    accessToken: e.AGENT_ACCESS_TOKEN ?? '',
    allowMock: e.AGENT_ALLOW_MOCK === '1' || e.NODE_ENV !== 'production',
  };
}

export type Emit = (ev: Record<string, unknown>) => void;

export interface TurnRequest {
  model: string;
  effort?: string;
  messages: unknown[];
}

const MAX_BODY = 40 * 1024 * 1024;

function readBody(req: IncomingMessage, limit = MAX_BODY): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('Request too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function openaiModels(env: AgentEnv): string[] {
  return env.openaiModels
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function providerOf(model: string, env: AgentEnv): 'anthropic' | 'openai' | 'mock' | null {
  if (model === 'mock') return env.allowMock ? 'mock' : null;
  if (MODEL_OPTIONS.some((m) => m.id === model && m.provider === 'anthropic')) return 'anthropic';
  if (openaiModels(env).includes(model)) return 'openai';
  return null;
}

export async function agentHandler(req: IncomingMessage, res: ServerResponse, env: AgentEnv): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const path = url.pathname.replace(/\/+$/, '');
  if (env.accessToken && req.headers['x-agent-token'] !== env.accessToken) return json(res, 401, { error: 'Agent access token required' });
  try {
    if (path === '/api/agent/config' && req.method === 'GET') {
      return json(res, 200, {
        anthropic: !!env.anthropicKey,
        openai: env.openaiKey ? openaiModels(env) : [],
        mock: env.allowMock,
        tokenRequired: !!env.accessToken,
      });
    }
    if (path === '/api/agent/turn' && req.method === 'POST') {
      const body = JSON.parse(await readBody(req)) as TurnRequest;
      return await streamTurn(req, res, env, body);
    }
    if (path === '/api/agent/fetch' && req.method === 'POST') {
      const body = JSON.parse(await readBody(req, 64 * 1024)) as { url?: string };
      return await proxyFetch(res, String(body.url ?? ''));
    }
    return json(res, 404, { error: 'Not found' });
  } catch (e) {
    if (!res.headersSent) json(res, 400, { error: e instanceof Error ? e.message : String(e) });
    else res.end();
  }
}

// ---------------------------------------------------------------------------
// One model turn, streamed as SSE.
// ---------------------------------------------------------------------------

async function streamTurn(req: IncomingMessage, res: ServerResponse, env: AgentEnv, body: TurnRequest) {
  const provider = providerOf(body.model, env);
  if (!provider) return json(res, 400, { error: `Model "${body.model}" is not available on this server` });
  if (provider === 'anthropic' && !env.anthropicKey) return json(res, 400, { error: 'ANTHROPIC_API_KEY is not set on the server. Add it to .env.local (the dev server reads it on the next request; on Vercel, set it in the project environment).' });
  if (provider === 'openai' && !env.openaiKey) return json(res, 400, { error: 'OPENAI_API_KEY is not set on the server.' });
  if (!Array.isArray(body.messages) || !body.messages.length) return json(res, 400, { error: 'messages must be a non-empty array' });

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders?.();
  const ctrl = new AbortController();
  // `res` closes when the browser aborts (Stop button) or the turn finished
  res.on('close', () => {
    if (!res.writableFinished) ctrl.abort();
  });
  const emit: Emit = (ev) => {
    if (!res.writableEnded) res.write(`data: ${JSON.stringify(ev)}\n\n`);
  };
  // long thinking phases send nothing: keep proxies from timing the stream out
  const beat = setInterval(() => !res.writableEnded && res.write(': keep-alive\n\n'), 15000);
  try {
    if (provider === 'anthropic') await anthropicTurn(env, body, emit, ctrl.signal);
    else if (provider === 'openai') await openaiTurn(env, body, emit, ctrl.signal);
    else await mockTurn(body, emit, ctrl.signal);
  } catch (e) {
    if (!ctrl.signal.aborted) emit(errorEvent(e));
  } finally {
    clearInterval(beat);
    res.end();
  }
}

function errorEvent(e: unknown): Record<string, unknown> {
  if (e instanceof Anthropic.APIError) {
    const status = e.status ?? 0;
    const retryable = status === 408 || status === 409 || status === 429 || status >= 500 || status === 0;
    let msg = e.message;
    if (e instanceof Anthropic.AuthenticationError) msg = 'The Anthropic API key was rejected (401). Check ANTHROPIC_API_KEY in .env.local.';
    else if (e instanceof Anthropic.PermissionDeniedError) msg = `Permission denied by the API: ${e.message}`;
    else if (e instanceof Anthropic.RateLimitError) msg = 'Rate limited by the API (429). Wait a moment and retry.';
    else if (e instanceof Anthropic.BadRequestError) msg = `The API rejected the request: ${e.message}`;
    return { type: 'error', error: msg, status, retryable };
  }
  const msg = e instanceof Error ? e.message : String(e);
  // the SDK raises plain errors for unparseable streamed tool JSON: re-issue the turn
  const badJson = /JSON/i.test(msg);
  return { type: 'error', error: msg, retryable: badJson, kind: badJson ? 'invalid_tool_json' : 'other' };
}

// ---------- Anthropic (Messages API, streaming, client tools + web tools) ----------

/** Models whose between-tool progress notes come back as thinking blocks (display "updates"). */
const UPDATES_MODELS = new Set(['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-fable-5-2']);
/** Models with server-side refusal fallbacks ("default" routing). */
const FALLBACK_MODELS = new Set(['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-fable-5-2']);

let anthropicClient: { key: string; client: Anthropic } | null = null;
function anthropic(key: string): Anthropic {
  if (!anthropicClient || anthropicClient.key !== key) anthropicClient = { key, client: new Anthropic({ apiKey: key }) };
  return anthropicClient.client;
}

async function anthropicTurn(env: AgentEnv, body: TurnRequest, emit: Emit, signal: AbortSignal) {
  const model = body.model;
  const opt = MODEL_OPTIONS.find((m) => m.id === model)!;
  const effort = (opt.efforts as string[]).includes(body.effort ?? '') ? (body.effort as 'low' | 'medium' | 'high' | 'xhigh' | 'max') : 'high';
  const updates = UPDATES_MODELS.has(model);
  const fallback = FALLBACK_MODELS.has(model);
  const betas: Anthropic.Beta.AnthropicBeta[] = ['thinking-binding-controls-2026-08-01'];
  if (updates) betas.push('thinking-display-updates-2026-08-18');
  if (fallback) betas.push('server-side-fallback-2026-07-01');

  const tools: Anthropic.Beta.BetaToolUnion[] = [
    // custom tools: inputs stream eagerly; the browser validates every input before running it
    ...toolsForModel().map((t) => ({ ...t, input_schema: t.input_schema as Anthropic.Beta.BetaTool.InputSchema, eager_input_streaming: true })),
    { type: 'web_search_20260209', name: 'web_search', max_uses: 8 },
    { type: 'web_fetch_20260209', name: 'web_fetch', max_uses: 12, max_content_tokens: 25000 },
  ];

  const stream = anthropic(env.anthropicKey).beta.messages.stream(
    {
      model,
      max_tokens: 64000,
      // stable prefix first (tools -> system), then the append-only conversation
      system: [{ type: 'text', text: SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } }],
      tools,
      messages: body.messages as Anthropic.Beta.BetaMessageParam[],
      // automatic caching of the growing conversation prefix
      cache_control: { type: 'ephemeral' },
      thinking: {
        type: 'adaptive',
        display: updates ? 'updates' : 'summarized',
        // a resumed conversation may predate a tool/prompt change: drop stale thinking instead of failing
        block_binding: { prefix_mismatch_behavior: 'drop_block' },
      },
      output_config: { effort },
      ...(fallback ? { fallbacks: 'default' as const } : {}),
      betas,
    },
    { signal },
  );

  emit({ type: 'meta', model });
  for await (const ev of stream) {
    switch (ev.type) {
      case 'content_block_start': {
        const b = ev.content_block as { type: string; id?: string; name?: string };
        emit({ type: 'block_start', index: ev.index, block: { type: b.type, ...(b.id ? { id: b.id } : {}), ...(b.name ? { name: b.name } : {}) } });
        break;
      }
      case 'content_block_delta': {
        const d = ev.delta as { type: string; text?: string; thinking?: string; partial_json?: string };
        if (d.type === 'text_delta') emit({ type: 'delta', index: ev.index, kind: 'text', text: d.text });
        else if (d.type === 'thinking_delta') emit({ type: 'delta', index: ev.index, kind: 'thinking', text: d.thinking });
        else if (d.type === 'input_json_delta') emit({ type: 'delta', index: ev.index, kind: 'input', text: d.partial_json });
        break;
      }
      case 'content_block_stop':
        emit({ type: 'block_stop', index: ev.index });
        break;
      default:
        break;
    }
  }
  const msg = await stream.finalMessage();
  emit({
    type: 'done',
    message: { content: msg.content, stop_reason: msg.stop_reason, stop_details: msg.stop_details ?? null, usage: msg.usage, model: msg.model },
  });
}

// ---------- OpenAI-compatible (Chat Completions, streaming tool calls) ----------

type Block = Record<string, unknown> & { type: string };
type Msg = { role: string; content: string | Block[] };

/** Convert the Anthropic-format conversation to Chat Completions messages. */
function toOpenAI(messages: Msg[]): unknown[] {
  const out: unknown[] = [{ role: 'system', content: SYSTEM_PROMPT }];
  for (const m of messages) {
    const blocks: Block[] = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content;
    if (m.role === 'assistant') {
      const text = blocks.filter((b) => b.type === 'text').map((b) => String(b.text)).join('');
      const calls = blocks.filter((b) => b.type === 'tool_use').map((b) => ({ id: b.id, type: 'function', function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) } }));
      out.push({ role: 'assistant', content: text || null, ...(calls.length ? { tool_calls: calls } : {}) });
      continue;
    }
    const parts: unknown[] = [];
    const images: unknown[] = [];
    for (const b of blocks) {
      if (b.type === 'tool_result') {
        const inner = (Array.isArray(b.content) ? b.content : [{ type: 'text', text: String(b.content ?? '') }]) as Block[];
        const text = inner.filter((x) => x.type === 'text').map((x) => String(x.text)).join('\n');
        out.push({ role: 'tool', tool_call_id: b.tool_use_id, content: (b.is_error ? 'ERROR: ' : '') + text });
        for (const x of inner) if (x.type === 'image') images.push(imagePart(x));
      } else if (b.type === 'text') parts.push({ type: 'text', text: b.text });
      else if (b.type === 'image') parts.push(imagePart(b));
      else if (b.type === 'document') parts.push({ type: 'text', text: '[A PDF was attached; this model provider cannot read PDFs here.]' });
    }
    // tool messages cannot carry images: show rendered views in a follow-up user message
    if (images.length) out.push({ role: 'user', content: [{ type: 'text', text: 'Rendered view(s) from the last tool call:' }, ...images] });
    if (parts.length) out.push({ role: 'user', content: parts });
  }
  return out;
}

function imagePart(b: Block) {
  const src = b.source as { type: string; media_type?: string; data?: string; url?: string };
  return { type: 'image_url', image_url: { url: src.type === 'base64' ? `data:${src.media_type};base64,${src.data}` : src.url } };
}

async function openaiTurn(env: AgentEnv, body: TurnRequest, emit: Emit, signal: AbortSignal) {
  const r = await fetch(`${env.openaiBase.replace(/\/+$/, '')}/chat/completions`, {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.openaiKey}` },
    body: JSON.stringify({
      model: body.model,
      stream: true,
      stream_options: { include_usage: true },
      messages: toOpenAI(body.messages as Msg[]),
      tools: toolsForModel().map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input_schema } })),
    }),
  });
  if (!r.ok || !r.body) {
    const text = await r.text().catch(() => '');
    emit({ type: 'error', error: `OpenAI-compatible API error ${r.status}: ${text.slice(0, 400)}`, status: r.status, retryable: r.status === 429 || r.status >= 500 });
    return;
  }
  emit({ type: 'meta', model: body.model });
  let text = '';
  let textOpen = false;
  const calls: { id: string; name: string; args: string; index: number }[] = [];
  let finish = 'stop';
  let usage: Record<string, number> | null = null;
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') continue;
      let chunk: { choices?: { delta?: { content?: string; tool_calls?: { index: number; id?: string; function?: { name?: string; arguments?: string } }[] }; finish_reason?: string }[]; usage?: Record<string, number> };
      try {
        chunk = JSON.parse(data);
      } catch {
        continue;
      }
      if (chunk.usage) usage = chunk.usage;
      const ch = chunk.choices?.[0];
      if (!ch) continue;
      if (ch.delta?.content) {
        if (!textOpen) {
          emit({ type: 'block_start', index: 0, block: { type: 'text' } });
          textOpen = true;
        }
        text += ch.delta.content;
        emit({ type: 'delta', index: 0, kind: 'text', text: ch.delta.content });
      }
      for (const tc of ch.delta?.tool_calls ?? []) {
        let c = calls.find((x) => x.index === tc.index);
        if (!c) {
          c = { id: tc.id ?? `call_${tc.index}`, name: tc.function?.name ?? '', args: '', index: tc.index };
          calls.push(c);
          emit({ type: 'block_start', index: 1 + tc.index, block: { type: 'tool_use', id: c.id, name: c.name } });
        }
        if (tc.function?.arguments) {
          c.args += tc.function.arguments;
          emit({ type: 'delta', index: 1 + tc.index, kind: 'input', text: tc.function.arguments });
        }
      }
      if (ch.finish_reason) finish = ch.finish_reason;
    }
  }
  if (textOpen) emit({ type: 'block_stop', index: 0 });
  const content: Block[] = [];
  if (text) content.push({ type: 'text', text });
  for (const c of calls) {
    emit({ type: 'block_stop', index: 1 + c.index });
    let input: unknown = {};
    try {
      input = c.args ? JSON.parse(c.args) : {};
    } catch {
      input = { INVALID_JSON: c.args };
    }
    content.push({ type: 'tool_use', id: c.id, name: c.name, input });
  }
  const stop = finish === 'tool_calls' || calls.length ? 'tool_use' : finish === 'length' ? 'max_tokens' : 'end_turn';
  emit({
    type: 'done',
    message: { content, stop_reason: stop, stop_details: null, usage: usage ? { input_tokens: usage.prompt_tokens ?? 0, output_tokens: usage.completion_tokens ?? 0 } : null, model: body.model },
  });
}

// ---------------------------------------------------------------------------
// Download proxy for CAD files (browser CORS rules block most hosts).
// Refuses private / loopback / link-local targets and follows redirects
// manually so every hop is re-checked.
// ---------------------------------------------------------------------------

const FETCH_LIMIT = 25 * 1024 * 1024;

function privateAddress(ip: string): boolean {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v = ip.toLowerCase();
  if (v.startsWith('::ffff:')) return privateAddress(v.slice(7));
  return v === '::1' || v === '::' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80');
}

async function assertPublic(u: URL) {
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('Only http(s) links can be downloaded');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const addrs = isIP(host) ? [{ address: host }] : await lookup(host, { all: true });
  if (!addrs.length || addrs.some((a) => privateAddress(a.address))) throw new Error('That address is not reachable from the agent (private network)');
}

async function proxyFetch(res: ServerResponse, raw: string) {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return json(res, 400, { error: 'Invalid URL' });
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 45000);
  try {
    let r: Response | null = null;
    for (let hop = 0; hop < 6; hop++) {
      await assertPublic(u);
      r = await fetch(u, { redirect: 'manual', signal: ctrl.signal, headers: { 'User-Agent': 'CADGOD-agent/1.0 (+CAD file import)', Accept: '*/*' } });
      if (r.status >= 300 && r.status < 400 && r.headers.get('location')) {
        u = new URL(r.headers.get('location')!, u);
        continue;
      }
      break;
    }
    if (!r) throw new Error('No response');
    if (!r.ok || !r.body) return json(res, 502, { error: `Download failed (${r.status} ${r.statusText})` });
    const len = Number(r.headers.get('content-length') ?? 0);
    if (len > FETCH_LIMIT) return json(res, 413, { error: `File too large (${(len / 1048576).toFixed(1)} MB; limit 25 MB)` });
    const chunks: Uint8Array[] = [];
    let size = 0;
    const reader = r.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > FETCH_LIMIT) {
        ctrl.abort();
        return json(res, 413, { error: 'File too large (limit 25 MB)' });
      }
      chunks.push(value);
    }
    const buf = Buffer.concat(chunks);
    res.writeHead(200, {
      'Content-Type': r.headers.get('content-type') ?? 'application/octet-stream',
      'Content-Length': String(buf.length),
      'X-Final-Url': u.toString(),
      ...(r.headers.get('content-disposition') ? { 'X-Content-Disposition': r.headers.get('content-disposition')! } : {}),
      'Cache-Control': 'no-store',
    });
    res.end(buf);
  } catch (e) {
    json(res, 502, { error: e instanceof Error ? e.message : String(e) });
  } finally {
    clearTimeout(timer);
  }
}
