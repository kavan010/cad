import { uid } from '../core/ids';
import { commit } from '../state/doc';
import { getState, setState, store, toast } from '../state/store';
import { AgentApiError, fetchConfig, streamTurn, type ContentBlock, type StreamEvent } from './api';
import { leaveInteractiveModes } from './cad';
import { contextBlock, selectionChips } from './context';
import { deleteConversation, listConversations, loadCheckpoint, loadConversation, saveCheckpoint, saveConversation } from './persist';
import { MODEL_OPTIONS, TOOL_BY_NAME } from './spec';
import { addUsage, agent, agentStore, emptyUsage, setAgent, touch, type AssistantMsg, type Conversation, type Part, type UserMsg } from './state';
import { executeTool } from './tools';
import type { Attachment, ToolContext } from './tools/types';
import { acceptChanges, beginTxn, hasPending, onTxnChange, rejectChanges, viewportDiff } from './txn';

// ---------------------------------------------------------------------------
// The agent loop. Runs in the browser because the tools act on the live
// document; each model turn goes through the server (/api/agent/turn), which
// holds the API key. The API transcript is append-only: assistant content is
// replayed exactly as received (thinking blocks included), tool results are
// appended as the next user message, and per-message context is appended
// with the user's text — never edited later.
// ---------------------------------------------------------------------------

/** Model turns per user message (a big build needs many). */
export const MAX_TURNS = 90;
/** Tool calls per user message. */
export const MAX_TOOL_CALLS = 260;
/** Stop before the conversation outgrows the context window. */
const MAX_PROMPT_TOKENS = 850_000;
const RETRIES = 3;

let abort: AbortController | null = null;
let loop: Promise<void> | null = null;

const now = () => Date.now();

function newConversation(docId: string): Conversation {
  return { id: uid(12), docId, title: 'New chat', created: now(), updated: now(), model: agent().model, messages: [], api: [], attachments: [], usage: emptyUsage() };
}

// ---------- config / conversation management ----------

export async function loadConfig() {
  try {
    const config = await fetchConfig();
    setAgent({ config, configError: null });
    const s = agent();
    const opt = MODEL_OPTIONS.find((m) => m.id === s.model);
    const available = (id: string) => {
      const o = MODEL_OPTIONS.find((m) => m.id === id);
      return o ? (o.provider === 'anthropic' ? config.anthropic : o.provider === 'mock' ? config.mock : false) : config.openai.includes(id);
    };
    if (!available(s.model) || (!opt && !config.openai.includes(s.model))) {
      const first = MODEL_OPTIONS.find((m) => m.provider === 'anthropic' && config.anthropic)?.id ?? config.openai[0];
      if (first) setAgent({ model: first });
    }
  } catch (e) {
    setAgent({ configError: e instanceof Error ? e.message : String(e) });
  }
}

/** Show the latest conversation of the open design (or a fresh one). */
export async function syncToDocument() {
  const d = getState().doc;
  if (!d) return;
  const cur = agent().conv;
  if (cur?.docId === d.id) return;
  if (agent().running) stop();
  const history = await listConversations(d.id);
  const latest = history[0] ? await loadConversation(history[0].id) : null;
  setAgent({ history, conv: latest ?? newConversation(d.id), showHistory: false });
  touch();
}

export function newChat() {
  const d = getState().doc;
  if (!d) return;
  if (agent().running) stop();
  setAgent({ conv: newConversation(d.id), showHistory: false, draft: '', draftAttachments: [], excludedChips: [] });
  touch();
}

export async function openChat(id: string) {
  if (agent().running) stop();
  const c = await loadConversation(id);
  if (c) setAgent({ conv: c, showHistory: false });
  touch();
}

export async function removeChat(id: string) {
  const d = getState().doc;
  if (!d) return;
  await deleteConversation(d.id, id);
  const history = await listConversations(d.id);
  setAgent({ history });
  if (agent().conv?.id === id) newChat();
}

async function persist(c: Conversation) {
  c.updated = now();
  await saveConversation(c);
  if (getState().doc?.id === c.docId) setAgent({ history: await listConversations(c.docId) });
}

// ---------- sending ----------

export function stop() {
  abort?.abort();
}

export function sendMessage(text: string) {
  const t = text.trim();
  const s = agent();
  if (!t && !s.draftAttachments.length) return;
  const run = async () => {
    if (loop) {
      stop();
      await loop.catch(() => undefined);
    }
    await start(t);
  };
  void run();
}

function attachmentBlocks(atts: Attachment[], vision: boolean): ContentBlock[] {
  const out: ContentBlock[] = [];
  for (const a of atts) {
    if (a.kind === 'image' && vision) out.push({ type: 'image', source: { type: 'base64', media_type: a.mediaType, data: a.data } });
    else if (a.kind === 'pdf' && vision) out.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: a.data }, title: a.name });
  }
  return out;
}

async function start(text: string) {
  const doc = getState().doc;
  if (!doc) return;
  await syncToDocument();
  const s = agent();
  const conv = s.conv ?? newConversation(doc.id);
  const model = MODEL_OPTIONS.find((m) => m.id === s.model);
  const atts = s.draftAttachments;
  const chips = selectionChips().filter((c) => !s.excludedChips.includes(c.key));
  // checkpoint: the design before this message
  const ckpt = uid(10);
  saveCheckpoint(ckpt, doc);
  const user: UserMsg = {
    kind: 'user',
    id: uid(8),
    text,
    attachments: atts.map((a) => ({ id: a.id, name: a.name, kind: a.kind, size: a.size, ...(a.kind === 'image' ? { thumb: `data:${a.mediaType};base64,${a.data}` } : {}) })),
    chips,
    checkpoint: ckpt,
    at: now(),
  };
  const context = contextBlock({ mode: s.mode, excluded: s.excludedChips, attachments: atts });
  conv.api.push({ role: 'user', content: [...attachmentBlocks(atts, model?.vision !== false), { type: 'text', text: `${text}\n\n${context}` }] });
  conv.attachments.push(...atts);
  conv.messages.push(user);
  if (conv.title === 'New chat') conv.title = text.split('\n')[0].slice(0, 70) || 'Chat';
  conv.model = s.model;
  setAgent({ conv, draft: '', draftAttachments: [], excludedChips: [] });
  touch();
  if (s.mode === 'agent') beginTxn(conv.title);
  loop = runLoop(conv).finally(() => {
    loop = null;
  });
  await loop;
}

/** Fallback turns: drop model-internal blocks before the last fallback marker (API echo rule). */
function sanitizeContent(content: ContentBlock[]): ContentBlock[] {
  const last = content.map((b) => b.type).lastIndexOf('fallback');
  if (last < 0) return content;
  const results = new Set(content.filter((b) => typeof b.tool_use_id === 'string').map((b) => b.tool_use_id as string));
  return content.filter((b, i) => {
    if (i >= last) return true;
    if (b.type === 'thinking' || b.type === 'redacted_thinking' || b.type === 'tool_use') return false;
    if (b.type === 'server_tool_use') return results.has(b.id as string);
    return true;
  });
}

export function toolLabel(name: string) {
  return TOOL_BY_NAME.get(name)?.label ?? (name === 'web_search' ? 'Web search' : name === 'web_fetch' ? 'Read web page' : name);
}

async function runLoop(conv: Conversation) {
  const ctrl = new AbortController();
  abort = ctrl;
  const msg: AssistantMsg = { kind: 'assistant', id: uid(8), parts: [], at: now(), model: agent().model, done: false };
  conv.messages.push(msg);
  setAgent({ running: true, status: 'Thinking…' });
  touch();
  const attachments = new Map(conv.attachments.map((a) => [a.id, a]));
  const toolCtx: ToolContext = {
    signal: ctrl.signal,
    attachments,
    setPlan: (steps) => {
      const p = msg.parts.find((x) => x.kind === 'plan');
      if (p && p.kind === 'plan') p.steps = steps;
      else msg.parts.push({ kind: 'plan', steps });
      touch();
    },
  };
  const notice = (level: 'info' | 'warn' | 'error', text: string) => {
    msg.parts.push({ kind: 'notice', level, text });
    touch();
  };
  let turns = 0;
  let toolCalls = 0;
  try {
    leaveInteractiveModes();
    for (;;) {
      if (ctrl.signal.aborted) break;
      if (turns >= MAX_TURNS) {
        notice('warn', `Stopped after ${MAX_TURNS} model steps (safety limit). Send "continue" to keep going.`);
        break;
      }
      if (conv.usage.lastPrompt > MAX_PROMPT_TOKENS) {
        notice('warn', 'This chat is close to the model context limit. Start a new chat to continue (the design keeps all changes).');
        break;
      }
      turns++;
      const s = agent();
      // ---- one model turn (with retries) ----
      let final;
      for (let attempt = 0; ; attempt++) {
        const byIndex = new Map<number, Part>();
        const partsBefore = msg.parts.length;
        try {
          setAgent({ status: turns === 1 && attempt === 0 ? 'Thinking…' : agent().status || 'Thinking…' });
          final = await streamTurn({ model: s.model, effort: s.effort, messages: conv.api }, (ev) => onStreamEvent(msg, byIndex, ev), ctrl.signal);
          break;
        } catch (e) {
          // discard the partial output of the failed attempt
          msg.parts.splice(partsBefore);
          touch();
          if (ctrl.signal.aborted) throw e;
          const retryable = e instanceof AgentApiError && e.retryable;
          if (!retryable || attempt >= RETRIES) throw e;
          const wait = [1500, 4000, 9000][attempt];
          setAgent({ status: `Connection problem — retrying in ${Math.round(wait / 1000)} s…` });
          await new Promise((r) => setTimeout(r, wait));
        }
      }
      conv.api.push({ role: 'assistant', content: sanitizeContent(final.content) });
      addUsage(conv.usage, final.usage, MODEL_OPTIONS.find((m) => m.id === s.model)?.price);
      reconcile(msg, final.content);
      if (final.stop_reason === 'refusal') {
        notice('error', `The model declined to continue${final.stop_details?.category ? ` (${final.stop_details.category})` : ''}. Rephrase the request or start a new chat.`);
        break;
      }
      if (final.stop_reason === 'pause_turn') continue;
      const uses = final.content.filter((b) => b.type === 'tool_use') as { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }[];
      if (!uses.length) {
        if (final.stop_reason === 'max_tokens') notice('warn', 'The reply hit the output limit and was cut off.');
        break;
      }
      // ---- run the tools, in order (CAD operations depend on each other) ----
      const results: ContentBlock[] = [];
      for (const u of uses) {
        const part = msg.parts.find((p) => p.kind === 'tool' && p.id === u.id) as Extract<Part, { kind: 'tool' }> | undefined;
        const setPart = (patch: Partial<Extract<Part, { kind: 'tool' }>>) => {
          if (part) Object.assign(part, patch);
          touch();
        };
        if (ctrl.signal.aborted) {
          results.push({ type: 'tool_result', tool_use_id: u.id, is_error: true, content: 'Interrupted by the user before this ran.' });
          setPart({ status: 'skipped' });
          continue;
        }
        if (final.stop_reason === 'max_tokens') {
          results.push({ type: 'tool_result', tool_use_id: u.id, is_error: true, content: 'Your output was cut off at the token limit, so this tool input may be truncated. It was not run; send it again (split large inputs).' });
          setPart({ status: 'error', error: 'Input cut off' });
          continue;
        }
        if (++toolCalls > MAX_TOOL_CALLS) {
          results.push({ type: 'tool_result', tool_use_id: u.id, is_error: true, content: `Tool budget for this request exhausted (${MAX_TOOL_CALLS} calls). Stop and report progress.` });
          setPart({ status: 'skipped' });
          continue;
        }
        const t0 = now();
        setPart({ status: 'running', started: t0, input: u.input });
        setAgent({ status: `${toolLabel(u.name)}…` });
        const r = await executeTool(u.name, u.input, toolCtx, { readOnly: agent().mode === 'ask' });
        if (r.ok && r.output) {
          const out = r.output;
          setPart({ status: 'done', summary: out.summary, result: out.result, ms: now() - t0, ...(out.images?.[0] ? { image: `data:${out.images[0].media_type};base64,${out.images[0].data}` } : {}) });
          results.push({
            type: 'tool_result',
            tool_use_id: u.id,
            content: [{ type: 'text', text: JSON.stringify(out.result) }, ...(out.images ?? []).map((im) => ({ type: 'image', source: { type: 'base64', media_type: im.media_type, data: im.data } }))],
          });
        } else {
          setPart({ status: 'error', error: r.error, ms: now() - t0 });
          results.push({ type: 'tool_result', tool_use_id: u.id, is_error: true, content: r.error ?? 'Tool failed' });
        }
      }
      conv.api.push({ role: 'user', content: results });
      if (ctrl.signal.aborted) break;
      setAgent({ status: 'Thinking…' });
    }
  } catch (e) {
    if (!ctrl.signal.aborted) {
      const m = e instanceof Error ? e.message : String(e);
      notice('error', m);
    }
  } finally {
    if (ctrl.signal.aborted) {
      msg.stopped = true;
      for (const p of msg.parts) if (p.kind === 'thinking' && p.active) p.active = false;
      for (const p of msg.parts) if (p.kind === 'tool' && (p.status === 'pending' || p.status === 'running')) p.status = 'skipped';
    }
    msg.done = true;
    if (abort === ctrl) abort = null;
    setAgent({ running: false, status: '' });
    touch();
    await persist(conv);
  }
}

function onStreamEvent(msg: AssistantMsg, byIndex: Map<number, Part>, ev: StreamEvent) {
  if (ev.type === 'block_start' && ev.block && ev.index !== undefined) {
    const b = ev.block;
    let part: Part | null = null;
    if (b.type === 'text') part = { kind: 'text', text: '' };
    else if (b.type === 'thinking' || b.type === 'redacted_thinking') part = { kind: 'thinking', text: '', started: now(), ms: 0, active: true };
    else if (b.type === 'tool_use') {
      part = { kind: 'tool', id: b.id ?? uid(6), name: b.name ?? 'tool', status: 'pending' };
      setAgent({ status: `Preparing ${toolLabel(b.name ?? '')}…` });
    } else if (b.type === 'server_tool_use') {
      part = { kind: 'web', id: b.id ?? uid(6), name: b.name ?? 'web', status: 'running', input: '' };
      setAgent({ status: b.name === 'web_fetch' ? 'Reading web page…' : 'Searching the web…' });
    } else if (b.type === 'fallback') part = { kind: 'notice', level: 'info', text: 'Continued on a fallback model' };
    if (part) {
      msg.parts.push(part);
      byIndex.set(ev.index, part);
    }
  } else if (ev.type === 'delta' && ev.index !== undefined) {
    const p = byIndex.get(ev.index);
    if (!p) return;
    if (p.kind === 'text' && ev.kind === 'text') p.text += ev.text ?? '';
    else if (p.kind === 'thinking' && ev.kind === 'thinking') p.text += ev.text ?? '';
    else if (p.kind === 'web' && ev.kind === 'input') p.input += ev.text ?? '';
    if (p.kind === 'thinking' || p.kind === 'text') setAgent({ status: p.kind === 'text' ? 'Writing…' : 'Thinking…' });
  } else if (ev.type === 'block_stop' && ev.index !== undefined) {
    const p = byIndex.get(ev.index);
    if (p?.kind === 'thinking') {
      p.active = false;
      p.ms = now() - p.started;
    }
  }
  touch();
}

/** Align UI parts with the final message (tool inputs, server-tool results). */
function reconcile(msg: AssistantMsg, content: ContentBlock[]) {
  for (const b of content) {
    if (b.type === 'tool_use') {
      const p = msg.parts.find((x) => x.kind === 'tool' && x.id === b.id);
      if (p && p.kind === 'tool') p.input = b.input as Record<string, unknown>;
    }
    if (b.type === 'server_tool_use') {
      const p = msg.parts.find((x) => x.kind === 'web' && x.id === b.id);
      if (p && p.kind === 'web') p.input = JSON.stringify(b.input ?? {});
    }
    if ((b.type === 'web_search_tool_result' || b.type === 'web_fetch_tool_result') && typeof b.tool_use_id === 'string') {
      const p = msg.parts.find((x) => x.kind === 'web' && x.id === b.tool_use_id);
      if (!p || p.kind !== 'web') continue;
      const c = b.content as { type?: string; error_code?: string; url?: string; content?: { title?: string } } | { title?: string; url?: string }[];
      if (Array.isArray(c)) {
        p.status = 'done';
        p.summary = `${c.length} result${c.length === 1 ? '' : 's'}`;
      } else if (c && typeof c === 'object' && 'error_code' in c && c.error_code) {
        p.status = 'error';
        p.summary = String(c.error_code).replace(/_/g, ' ');
      } else {
        p.status = 'done';
        p.summary = (c as { content?: { title?: string } })?.content?.title ?? (c as { url?: string })?.url ?? 'fetched';
      }
    }
  }
  for (const p of msg.parts) if (p.kind === 'web' && p.status === 'running') p.status = 'done';
  touch();
}

// ---------- review ----------

export function accept() {
  acceptChanges();
}

export function reject() {
  if (agent().running) stop();
  rejectChanges();
}

/** Put the design back to how it was before a message (undoable). */
export async function restoreCheckpoint(id: string) {
  const d = await loadCheckpoint(id);
  const cur = getState().doc;
  if (!d || !cur) {
    toast('That checkpoint is no longer available', 'warn');
    return;
  }
  if (d.id !== cur.id) {
    toast('That checkpoint belongs to another design', 'warn');
    return;
  }
  if (agent().running) stop();
  if (hasPending()) rejectChanges();
  commit('Restore AI checkpoint', (x) => {
    x.features = d.features as typeof x.features;
    x.bodies = d.bodies as typeof x.bodies;
    x.marker = d.marker;
    x.name = d.name;
  });
  toast('Design restored to the checkpoint · Ctrl+Z to undo', 'success', 2400);
}

/** Human-readable token usage for the panel footer. */
export function usageText(c: Conversation | null): string {
  if (!c || !c.usage.input && !c.usage.output && !c.usage.cacheRead) return '';
  const k = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));
  const cost = c.usage.cost ? ` · ≈$${c.usage.cost < 0.1 ? c.usage.cost.toFixed(3) : c.usage.cost.toFixed(2)}` : '';
  return `${k(c.usage.lastPrompt)} context · ${k(c.usage.output)} out${cost}`;
}

// keep the panel in sync with the open design and the change set
let lastDocId: string | null = null;
store.subscribe((s) => {
  const id = s.doc && !s.showHome ? s.doc.id : null;
  if (id !== lastDocId) {
    lastDocId = id;
    if (id) void syncToDocument();
  }
});
onTxnChange(() => agentStore.setState((s) => ({ txnRev: s.txnRev + 1 })));

// viewport overlay of the pending change set
function syncDiff() {
  const next = agent().showDiff ? viewportDiff() : null;
  if (!next && !getState().aiDiff) return;
  setState({ aiDiff: next });
}
onTxnChange(syncDiff);
store.subscribe((s, p) => {
  if (s.regen !== p.regen) syncDiff();
});
agentStore.subscribe((s, p) => {
  if (s.showDiff !== p.showDiff) syncDiff();
});
