import { agentStore, setAgent } from './state';
import { accept, newChat, reject, restoreCheckpoint, sendMessage, stop } from './runtime';
import { executeTool } from './tools';
import { beginTxn, changeSet, hasPending, viewportDiff } from './txn';

// window.__cadgod.agent — drives the agent from end-to-end tests (and the
// console) through the app's own module instances.

export const agentDebug = {
  state: () => agentStore.getState(),
  set: setAgent,
  send: sendMessage,
  stop,
  accept,
  reject,
  newChat,
  restoreCheckpoint,
  changeSet,
  hasPending,
  viewportDiff,
  /** Run one tool exactly as the agent would (inside the review change set). */
  tool: async (name: string, input: unknown) => {
    beginTxn('Scripted tools');
    const r = await executeTool(name, input, { signal: new AbortController().signal, attachments: new Map(), setPlan: () => undefined }, { readOnly: false });
    return r.ok ? { ok: true, summary: r.output!.summary, result: r.output!.result, images: r.output!.images?.length ?? 0 } : { ok: false, error: r.error };
  },
};
