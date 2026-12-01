import { createStore } from 'zustand/vanilla';
import { useStore } from 'zustand';
import type { ApiMessage, AgentConfig, FinalMessage } from './api';
import type { Attachment } from './tools/types';
import { DEFAULT_MODEL } from './spec';

// ---------------------------------------------------------------------------
// State of the AI panel. Conversations are kept as two parallel records: the
// exact, append-only API transcript (`api`, replayed verbatim to the model so
// prompt caching and thinking continuity hold) and a UI transcript (`messages`)
// rendered in the panel. Streaming mutates message parts in place and bumps
// `rev` once per animation frame.
// ---------------------------------------------------------------------------

export interface PlanStep {
  text: string;
  status: string;
}

export type Part =
  | { kind: 'text'; text: string }
  /** Reasoning / progress-update blocks: text holds the progress note (if any). */
  | { kind: 'thinking'; text: string; started: number; ms: number; active: boolean }
  | {
      kind: 'tool';
      id: string;
      name: string;
      status: 'pending' | 'running' | 'done' | 'error' | 'skipped';
      input?: Record<string, unknown>;
      summary?: string;
      error?: string;
      result?: unknown;
      image?: string;
      started?: number;
      ms?: number;
    }
  | { kind: 'web'; id: string; name: string; status: 'running' | 'done' | 'error'; input: string; summary?: string }
  | { kind: 'plan'; steps: PlanStep[] }
  | { kind: 'notice'; level: 'info' | 'warn' | 'error'; text: string };

export interface ContextChip {
  key: string;
  label: string;
  kind: string;
}

export interface UserMsg {
  kind: 'user';
  id: string;
  text: string;
  attachments: { id: string; name: string; kind: Attachment['kind']; size: number; thumb?: string }[];
  chips: ContextChip[];
  /** Checkpoint id: the design as it was before this message. */
  checkpoint: string | null;
  at: number;
}

export interface AssistantMsg {
  kind: 'assistant';
  id: string;
  parts: Part[];
  at: number;
  model: string;
  done: boolean;
  stopped?: boolean;
}

export type ChatMsg = UserMsg | AssistantMsg;

export interface Usage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  /** Prompt size of the last request (context in use). */
  lastPrompt: number;
  /** Estimated spend in USD (list prices). */
  cost?: number;
}

export interface Conversation {
  id: string;
  docId: string;
  title: string;
  created: number;
  updated: number;
  model: string;
  messages: ChatMsg[];
  api: ApiMessage[];
  attachments: Attachment[];
  usage: Usage;
}

export interface ConvMeta {
  id: string;
  title: string;
  updated: number;
}

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface AgentUi {
  open: boolean;
  width: number;
  conv: Conversation | null;
  history: ConvMeta[];
  showHistory: boolean;
  running: boolean;
  /** What the agent is doing right now ("Thinking…", "Running Extrude…"). */
  status: string;
  model: string;
  effort: Effort;
  mode: 'agent' | 'ask';
  config: AgentConfig | null;
  configError: string | null;
  draft: string;
  draftAttachments: Attachment[];
  /** Selection chips the user removed from the next message. */
  excludedChips: string[];
  /** Highlight the agent's pending changes in the viewport. */
  showDiff: boolean;
  /** Bumped when conversation contents change (in-place streaming updates). */
  rev: number;
  /** Bumped when the change set changes. */
  txnRev: number;
}

const SETTINGS_KEY = 'cadgod.agent.settings';

function loadSettings(): Partial<AgentUi> {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

const saved = typeof localStorage !== 'undefined' ? loadSettings() : {};

export const agentStore = createStore<AgentUi>()(() => ({
  open: saved.open ?? false,
  width: Math.min(720, Math.max(320, saved.width ?? 400)),
  conv: null,
  history: [],
  showHistory: false,
  running: false,
  status: '',
  model: saved.model ?? DEFAULT_MODEL,
  effort: saved.effort ?? 'high',
  mode: saved.mode ?? 'agent',
  config: null,
  configError: null,
  draft: '',
  draftAttachments: [],
  excludedChips: [],
  showDiff: saved.showDiff ?? true,
  rev: 0,
  txnRev: 0,
}));

agentStore.subscribe((s, p) => {
  if (s.open === p.open && s.width === p.width && s.model === p.model && s.effort === p.effort && s.mode === p.mode && s.showDiff === p.showDiff) return;
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ open: s.open, width: s.width, model: s.model, effort: s.effort, mode: s.mode, showDiff: s.showDiff }));
  } catch {
    /* ignore */
  }
});

export const agent = () => agentStore.getState();
export const setAgent = agentStore.setState;
export function useAgent<T>(sel: (s: AgentUi) => T): T {
  return useStore(agentStore, sel);
}

let raf = 0;
/** Re-render the transcript (coalesced to one update per frame). */
export function touch() {
  if (raf) return;
  const flush = () => {
    raf = 0;
    agentStore.setState((s) => ({ rev: s.rev + 1 }));
  };
  raf = typeof requestAnimationFrame !== 'undefined' ? requestAnimationFrame(flush) : (setTimeout(flush, 16) as unknown as number);
}

export const emptyUsage = (): Usage => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, lastPrompt: 0 });

export function addUsage(u: Usage, m: FinalMessage['usage'], price?: { input: number; output: number; cacheRead: number; cacheWrite: number }) {
  if (!m) return;
  if (price) u.cost = (u.cost ?? 0) + ((m.input_tokens ?? 0) * price.input + (m.output_tokens ?? 0) * price.output + (m.cache_read_input_tokens ?? 0) * price.cacheRead + (m.cache_creation_input_tokens ?? 0) * price.cacheWrite) / 1e6;
  u.input += m.input_tokens ?? 0;
  u.output += m.output_tokens ?? 0;
  u.cacheRead += m.cache_read_input_tokens ?? 0;
  u.cacheWrite += m.cache_creation_input_tokens ?? 0;
  u.lastPrompt = (m.input_tokens ?? 0) + (m.cache_read_input_tokens ?? 0) + (m.cache_creation_input_tokens ?? 0);
}
