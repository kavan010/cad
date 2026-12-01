// Browser client for /api/agent/* (the server holds the provider keys).

export interface StreamEvent {
  type: 'meta' | 'block_start' | 'delta' | 'block_stop' | 'done' | 'error';
  index?: number;
  block?: { type: string; id?: string; name?: string };
  kind?: 'text' | 'thinking' | 'input';
  text?: string;
  model?: string;
  message?: FinalMessage;
  error?: string;
  status?: number;
  retryable?: boolean;
}

export type ContentBlock = { type: string; [k: string]: unknown };
export interface ApiMessage {
  role: 'user' | 'assistant';
  content: ContentBlock[];
}

export interface FinalMessage {
  content: ContentBlock[];
  stop_reason: string | null;
  stop_details: { category?: string | null; explanation?: string } | null;
  usage: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number } | null;
  model: string;
}

export class AgentApiError extends Error {
  constructor(
    message: string,
    public retryable: boolean,
    public status?: number,
  ) {
    super(message);
  }
}

export interface AgentConfig {
  anthropic: boolean;
  openai: string[];
  mock: boolean;
  tokenRequired: boolean;
}

const token = () => {
  try {
    return localStorage.getItem('cadgod.agent.token') ?? '';
  } catch {
    return '';
  }
};

const headers = (): Record<string, string> => ({ 'Content-Type': 'application/json', ...(token() ? { 'x-agent-token': token() } : {}) });

export async function fetchConfig(): Promise<AgentConfig> {
  const r = await fetch('/api/agent/config', { headers: headers() });
  if (!r.ok) throw new AgentApiError(r.status === 404 ? 'The agent API is not available on this server' : `Agent API error ${r.status}`, false, r.status);
  return r.json();
}

/** Run one model turn; `onEvent` receives the live stream, the promise the final message. */
export async function streamTurn(body: { model: string; effort: string; messages: ApiMessage[] }, onEvent: (ev: StreamEvent) => void, signal: AbortSignal): Promise<FinalMessage> {
  let r: Response;
  try {
    r = await fetch('/api/agent/turn', { method: 'POST', headers: headers(), body: JSON.stringify(body), signal });
  } catch (e) {
    if (signal.aborted) throw e;
    throw new AgentApiError('Could not reach the agent server', true);
  }
  if (!r.ok || !r.body) {
    const j = (await r.json().catch(() => ({}))) as { error?: string };
    throw new AgentApiError(j.error ?? `Agent API error ${r.status}`, r.status >= 500 || r.status === 429, r.status);
  }
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let final: FinalMessage | null = null;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let sep: number;
    while ((sep = buf.indexOf('\n\n')) >= 0) {
      const chunk = buf.slice(0, sep);
      buf = buf.slice(sep + 2);
      for (const line of chunk.split('\n')) {
        if (!line.startsWith('data:')) continue;
        let ev: StreamEvent;
        try {
          ev = JSON.parse(line.slice(5).trim());
        } catch {
          continue;
        }
        if (ev.type === 'error') throw new AgentApiError(ev.error ?? 'Model error', !!ev.retryable, ev.status);
        if (ev.type === 'done') final = ev.message!;
        onEvent(ev);
      }
    }
  }
  if (!final) throw new AgentApiError('The model stream ended unexpectedly', true);
  return final;
}
