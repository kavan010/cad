import { del, get, set } from 'idb-keyval';
import type { CadDocument } from '../doc/types';
import type { Conversation, ConvMeta } from './state';

// Conversation history and checkpoints, per design, in IndexedDB.

const IDX = (docId: string) => `cadgod.agent.idx.${docId}`;
const CONV = (id: string) => `cadgod.agent.conv.${id}`;
const CKPT = (id: string) => `cadgod.agent.ckpt.${id}`;
const MAX_CHECKPOINTS = 40;

export async function listConversations(docId: string): Promise<ConvMeta[]> {
  try {
    return ((await get<ConvMeta[]>(IDX(docId))) ?? []).sort((a, b) => b.updated - a.updated);
  } catch {
    return [];
  }
}

export async function loadConversation(id: string): Promise<Conversation | null> {
  try {
    return (await get<Conversation>(CONV(id))) ?? null;
  } catch {
    return null;
  }
}

export async function saveConversation(c: Conversation): Promise<void> {
  try {
    await set(CONV(c.id), c);
    const idx = await listConversations(c.docId);
    const meta: ConvMeta = { id: c.id, title: c.title, updated: c.updated };
    await set(IDX(c.docId), [meta, ...idx.filter((x) => x.id !== c.id)].slice(0, 100));
  } catch (e) {
    console.warn('[agent] could not save the conversation', e);
  }
}

export async function deleteConversation(docId: string, id: string): Promise<void> {
  const c = await loadConversation(id);
  await del(CONV(id)).catch(() => undefined);
  for (const m of c?.messages ?? []) if (m.kind === 'user' && m.checkpoint) await del(CKPT(m.checkpoint)).catch(() => undefined);
  const idx = await listConversations(docId);
  await set(IDX(docId), idx.filter((x) => x.id !== id)).catch(() => undefined);
}

// ---------- checkpoints (the design before each user message) ----------

const memory = new Map<string, CadDocument>();
const order: string[] = [];

export function saveCheckpoint(id: string, d: CadDocument) {
  memory.set(id, d);
  order.push(id);
  while (order.length > MAX_CHECKPOINTS) {
    const old = order.shift()!;
    memory.delete(old);
    void del(CKPT(old)).catch(() => undefined);
  }
  void set(CKPT(id), d).catch(() => undefined);
}

export async function loadCheckpoint(id: string): Promise<CadDocument | null> {
  return memory.get(id) ?? (await get<CadDocument>(CKPT(id)).catch(() => undefined)) ?? null;
}
