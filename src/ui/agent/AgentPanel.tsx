import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { uid } from '../../core/ids';
import { toast, useApp } from '../../state/store';
import { selectionChips } from '../../agent/context';
import { loadConfig, newChat, openChat, removeChat, restoreCheckpoint, sendMessage, stop, toolLabel, usageText, accept, reject, syncToDocument } from '../../agent/runtime';
import { MODEL_OPTIONS } from '../../agent/spec';
import { agent, setAgent, useAgent, type AssistantMsg, type Effort, type Part, type UserMsg } from '../../agent/state';
import { changeSet, hasPending, revertFeature, type ChangeSet } from '../../agent/txn';
import type { Attachment } from '../../agent/tools/types';
import { Icon } from '../icons';
import { Markdown } from './Markdown';

// ---------------------------------------------------------------------------
// The AI panel: a right-hand side panel (like Properties) with the chat, the
// agent's live activity, the pending change review and the composer. It never
// opens by itself and makes no unprompted suggestions.
// ---------------------------------------------------------------------------

const CAD_EXT = /\.(step|stp|iges|igs|stl|obj|3mf|brep|brp|dxf|cadgod)$/i;
const MAX_IMAGE_SIDE = 1568;

async function fileToAttachment(f: File): Promise<Attachment | string> {
  const id = 'a' + uid(5);
  const readB64 = (blob: Blob) =>
    new Promise<string>((res, rej) => {
      const r = new FileReader();
      r.onload = () => res(String(r.result).slice(String(r.result).indexOf(',') + 1));
      r.onerror = () => rej(r.error);
      r.readAsDataURL(blob);
    });
  if (f.type.startsWith('image/')) {
    if (f.size > 25 * 1024 * 1024) return `${f.name} is too large (max 25 MB)`;
    // downscale large photos (the model reads ~1.5k px; bigger costs tokens for nothing)
    try {
      const bmp = await createImageBitmap(f);
      const s = Math.min(1, MAX_IMAGE_SIDE / Math.max(bmp.width, bmp.height));
      if (s < 1 || !/^image\/(png|jpeg|gif|webp)$/.test(f.type)) {
        const c = document.createElement('canvas');
        c.width = Math.round(bmp.width * s);
        c.height = Math.round(bmp.height * s);
        c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
        const url = c.toDataURL('image/jpeg', 0.9);
        return { id, name: f.name, kind: 'image', mediaType: 'image/jpeg', size: Math.round((url.length * 3) / 4), data: url.slice(url.indexOf(',') + 1) };
      }
    } catch {
      /* use the original */
    }
    return { id, name: f.name, kind: 'image', mediaType: f.type, size: f.size, data: await readB64(f) };
  }
  if (f.type === 'application/pdf' || /\.pdf$/i.test(f.name)) {
    if (f.size > 30 * 1024 * 1024) return `${f.name} is too large (max 30 MB)`;
    return { id, name: f.name, kind: 'pdf', mediaType: 'application/pdf', size: f.size, data: await readB64(f) };
  }
  if (CAD_EXT.test(f.name)) {
    if (f.size > 24 * 1024 * 1024) return `${f.name} is too large (max 24 MB)`;
    return { id, name: f.name, kind: 'cad', mediaType: f.type || 'application/octet-stream', size: f.size, data: await readB64(f) };
  }
  return `${f.name}: attach images, PDFs (drawings, datasheets) or CAD files (STEP, IGES, STL, OBJ, 3MF, BREP, DXF)`;
}

async function addFiles(files: File[]) {
  const out: Attachment[] = [];
  for (const f of files) {
    const a = await fileToAttachment(f);
    if (typeof a === 'string') toast(a, 'warn', 4000);
    else out.push(a);
  }
  if (out.length) setAgent({ draftAttachments: [...agent().draftAttachments, ...out] });
}

const fmtSize = (n: number) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const fmtMs = (ms: number) => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} s`);

// ---------- parts ----------

function ToolRow({ p }: { p: Extract<Part, { kind: 'tool' }> }) {
  const [open, setOpen] = useState(false);
  const target = useMemo(() => targetOf(p.name, p.input), [p.name, p.input]);
  const icon = p.status === 'done' ? 'check' : p.status === 'error' ? 'error' : p.status === 'skipped' ? 'minus' : null;
  return (
    <div className={`ag-tool ${p.status}`}>
      <button className="ag-tool-head" onClick={() => setOpen(!open)} title="Show details">
        <span className="ag-tool-icon">{icon ? <Icon name={icon} size={13} /> : <span className="ag-spin" />}</span>
        <span className="ag-tool-label">{toolLabel(p.name)}</span>
        {target && <span className="ag-tool-target">{target}</span>}
        <span className="ag-tool-sum">{p.status === 'error' ? p.error : p.summary}</span>
        {p.ms !== undefined && p.ms > 400 && <span className="ag-tool-ms">{fmtMs(p.ms)}</span>}
      </button>
      {p.image && (
        <a className="ag-tool-img" href={p.image} target="_blank" rel="noreferrer" title="Open full size">
          <img src={p.image} alt="Rendered view" />
        </a>
      )}
      {open && (
        <div className="ag-tool-body">
          {p.input && <Json label="Input" v={p.input} />}
          {p.result !== undefined && <Json label="Result" v={p.result} />}
          {p.error && <div className="ag-tool-err">{p.error}</div>}
        </div>
      )}
    </div>
  );
}

function Json({ label, v }: { label: string; v: unknown }) {
  const text = useMemo(() => {
    const s = JSON.stringify(v, null, 1) ?? '';
    return s.length > 6000 ? s.slice(0, 6000) + '\n…' : s;
  }, [v]);
  return (
    <div className="ag-json">
      <div className="ag-json-label">{label}</div>
      <pre>{text}</pre>
    </div>
  );
}

function targetOf(name: string, input: Record<string, unknown> | undefined): string {
  if (!input) return '';
  const v = (k: string) => (input[k] === undefined || typeof input[k] === 'object' ? '' : String(input[k]));
  switch (name) {
    case 'extrude':
      return [input.through_all ? 'through all' : input.distance !== undefined ? `${input.distance} mm` : '', v('operation'), v('direction')].filter(Boolean).join(' · ');
    case 'fillet':
      return `R${v('radius')}`;
    case 'chamfer':
      return `${v('distance')} mm`;
    case 'hole':
      return `⌀${v('diameter')}${input.depth ? ` × ${v('depth')}` : ''}${input.kind && input.kind !== 'simple' ? ` ${v('kind')}` : ''}`;
    case 'shell':
      return `${v('thickness')} mm`;
    case 'search_library':
      return `“${v('query')}”`;
    case 'insert_component':
      return v('name') || v('key').replace(/^builtin:/, '');
    case 'create_part_model':
      return v('name');
    case 'create_sketch':
      return typeof input.plane === 'string' ? `${input.plane}${input.offset ? ` +${input.offset}` : ''}` : 'on face';
    case 'sketch_add':
      return Array.isArray(input.items) ? (input.items as { type: string }[]).map((x) => x.type).join(', ') : '';
    case 'edit_feature':
      return `${v('feature')} ${input.params ? Object.entries(input.params as object).map(([k, x]) => `${k}=${typeof x === 'object' ? '…' : x}`).join(' ') : ''}`;
    case 'inspect_body':
      return v('body');
    case 'inspect_feature':
      return v('feature');
    case 'transform_component':
    case 'get_component':
      return v('component');
    case 'manufacturing_check':
      return v('process').toUpperCase();
    case 'view_model':
      return Array.isArray(input.views) ? (input.views as string[]).join(', ') : 'iso';
    case 'import_cad_url':
      return v('url').replace(/^https?:\/\//, '').slice(0, 48);
    case 'create_joint':
      return v('kind');
    default:
      return v('name');
  }
}

function WebRow({ p }: { p: Extract<Part, { kind: 'web' }> }) {
  let what = '';
  try {
    const j = JSON.parse(p.input || '{}') as { query?: string; url?: string };
    what = j.query ? `“${j.query}”` : j.url ? j.url.replace(/^https?:\/\//, '') : '';
  } catch {
    what = '';
  }
  return (
    <div className={`ag-tool ${p.status === 'running' ? 'running' : p.status}`}>
      <div className="ag-tool-head static">
        <span className="ag-tool-icon">{p.status === 'running' ? <span className="ag-spin" /> : <Icon name="globe" size={13} />}</span>
        <span className="ag-tool-label">{p.name === 'web_fetch' ? 'Read page' : 'Web search'}</span>
        <span className="ag-tool-target">{what}</span>
        <span className="ag-tool-sum">{p.summary}</span>
      </div>
    </div>
  );
}

function Thinking({ p }: { p: Extract<Part, { kind: 'thinking' }> }) {
  if (p.text.trim()) return <div className="ag-note">{p.text.trim()}</div>;
  if (p.active) return <div className="ag-thinking shimmer">Thinking…</div>;
  if (p.ms < 1500) return null;
  return <div className="ag-thinking">Thought for {fmtMs(p.ms)}</div>;
}

function Plan({ steps }: { steps: { text: string; status: string }[] }) {
  const done = steps.filter((s) => s.status === 'done').length;
  return (
    <div className="ag-plan">
      <div className="ag-plan-head">
        Plan <span>{done}/{steps.length}</span>
      </div>
      {steps.map((s, i) => (
        <div key={i} className={`ag-plan-step ${s.status}`}>
          <span className="ag-plan-box">{s.status === 'done' ? <Icon name="check" size={11} /> : s.status === 'active' ? <span className="ag-dot" /> : s.status === 'failed' ? <Icon name="close" size={11} /> : null}</span>
          {s.text}
        </div>
      ))}
    </div>
  );
}

function PartView({ p }: { p: Part }) {
  switch (p.kind) {
    case 'text':
      return p.text ? <Markdown text={p.text} /> : null;
    case 'thinking':
      return <Thinking p={p} />;
    case 'tool':
      // plan updates are shown as the checklist itself
      return p.name === 'update_plan' && p.status !== 'error' ? null : <ToolRow p={p} />;
    case 'web':
      return <WebRow p={p} />;
    case 'plan':
      return <Plan steps={p.steps} />;
    case 'notice':
      return <div className={`ag-notice ${p.level}`}>{p.text}</div>;
  }
}

function Assistant({ m, last }: { m: AssistantMsg; last: boolean }) {
  const status = useAgent((s) => (last && s.running ? s.status : ''));
  // the plan is shown once, where it was first created
  return (
    <div className="ag-assistant">
      {m.parts.map((p, i) => (
        <PartView key={i} p={p} />
      ))}
      {status && (
        <div className="ag-status shimmer">
          <span className="ag-spin" /> {status}
        </div>
      )}
      {m.stopped && <div className="ag-stopped">Stopped</div>}
    </div>
  );
}

function User({ m }: { m: UserMsg }) {
  const running = useAgent((s) => s.running);
  return (
    <div className="ag-user">
      <div className="ag-user-bubble">
        {(m.chips.length > 0 || m.attachments.length > 0) && (
          <div className="ag-chips small">
            {m.chips.map((c) => (
              <span key={c.key} className="ag-chip">
                <Icon name={chipIcon(c.kind)} size={11} />
                {c.label}
              </span>
            ))}
            {m.attachments.map((a) => (
              <span key={a.id} className="ag-chip">
                {a.thumb ? <img src={a.thumb} alt="" /> : <Icon name={a.kind === 'pdf' ? 'file' : 'importFile'} size={11} />}
                {a.name}
              </span>
            ))}
          </div>
        )}
        <div className="ag-user-text">{m.text}</div>
      </div>
      {m.checkpoint && (
        <button className="ag-restore" disabled={running} title="Put the design back to how it was before this message (undoable)" onClick={() => void restoreCheckpoint(m.checkpoint!)}>
          <Icon name="restore" size={12} /> Restore checkpoint
        </button>
      )}
    </div>
  );
}

const chipIcon = (k: string) => (k === 'face' ? 'plane' : k === 'edge' ? 'line' : k === 'body' ? 'body' : k === 'component' ? 'component' : k === 'sketch' || k === 'profile' ? 'sketch' : k === 'plane' ? 'plane' : 'select');

// ---------- transcript ----------

function Transcript() {
  useAgent((s) => s.rev);
  const conv = useAgent((s) => s.conv);
  const ref = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const rev = useAgent((s) => s.rev);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [rev, conv?.id]);
  const msgs = conv?.messages ?? [];
  const lastIdx = msgs.length - 1;
  return (
    <div
      className="ag-scroll"
      ref={ref}
      onScroll={(e) => {
        const el = e.currentTarget;
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
      }}
    >
      {msgs.length === 0 ? <Empty /> : msgs.map((m, i) => (m.kind === 'user' ? <User key={m.id} m={m} /> : <Assistant key={m.id} m={m} last={i === lastIdx} />))}
    </div>
  );
}

function Empty() {
  const config = useAgent((s) => s.config);
  const err = useAgent((s) => s.configError);
  const noModel = config && !config.anthropic && !config.openai.length;
  return (
    <div className="ag-empty">
      <Icon name="sparkle" size={22} />
      {err ? (
        <>
          <div className="ag-empty-title">Agent server unavailable</div>
          <div className="ag-empty-text">{err}</div>
          <button className="ag-btn" onClick={() => void loadConfig()}>
            Retry
          </button>
        </>
      ) : noModel ? (
        <>
          <div className="ag-empty-title">Connect a model</div>
          <div className="ag-empty-text">
            Add your key to <code>.env.local</code> in the project folder:
            <pre>ANTHROPIC_API_KEY=sk-ant-…</pre>
            The key stays on the server; the browser never sees it.
          </div>
          <button className="ag-btn" onClick={() => void loadConfig()}>
            I've added it
          </button>
        </>
      ) : (
        <div className="ag-empty-text">Describe what to build or change. Selected geometry is sent as context; paste images, drawings, links or CAD files.</div>
      )}
    </div>
  );
}

// ---------- history ----------

function History() {
  const list = useAgent((s) => s.history);
  const cur = useAgent((s) => s.conv?.id);
  const rel = (t: number) => {
    const d = (Date.now() - t) / 1000;
    return d < 60 ? 'now' : d < 3600 ? `${Math.round(d / 60)}m` : d < 86400 ? `${Math.round(d / 3600)}h` : `${Math.round(d / 86400)}d`;
  };
  return (
    <div className="ag-history">
      <div className="ag-history-head">Chats in this design</div>
      {!list.length && <div className="ag-empty-text" style={{ padding: 12 }}>No saved chats yet.</div>}
      {list.map((c) => (
        <div key={c.id} className={`ag-history-row${c.id === cur ? ' on' : ''}`} onClick={() => void openChat(c.id)}>
          <span className="grow">{c.title}</span>
          <span className="ag-muted">{rel(c.updated)}</span>
          <button
            className="icon-btn"
            title="Delete chat"
            onClick={(e) => {
              e.stopPropagation();
              void removeChat(c.id);
            }}
          >
            <Icon name="trash" size={13} />
          </button>
        </div>
      ))}
    </div>
  );
}

// ---------- review ----------

function count(cs: ChangeSet) {
  const parts: string[] = [];
  const f = cs.features;
  if (f.added.length) parts.push(`${f.added.length} added`);
  if (f.modified.length) parts.push(`${f.modified.length} modified`);
  if (f.removed.length) parts.push(`${f.removed.length} removed`);
  if (!parts.length && cs.appearance) parts.push(`${cs.appearance} appearance`);
  return parts.join(' · ') || 'changes';
}

function Review() {
  useAgent((s) => s.txnRev);
  useApp((s) => s.regen);
  const running = useAgent((s) => s.running);
  const showDiff = useAgent((s) => s.showDiff);
  const [open, setOpen] = useState(false);
  const cs = hasPending() ? changeSet() : null;
  if (!cs) return null;
  const nFail = cs.failures.filter((x) => x.state === 'error').length;
  return (
    <div className={`ag-review${open ? ' open' : ''}`}>
      <div className="ag-review-bar">
        <button className="ag-review-toggle" onClick={() => setOpen(!open)} title="Review the changes">
          <Icon name={open ? 'chevronDown' : 'chevronRight'} size={13} />
          <span className="ag-review-count">{count(cs)}</span>
          {nFail > 0 && <span className="ag-review-fail">{nFail} failing</span>}
        </button>
        <button className={`icon-btn${showDiff ? ' on' : ''}`} title="Highlight changes in the viewport" onClick={() => setAgent({ showDiff: !showDiff })}>
          <Icon name={showDiff ? 'eye' : 'eyeOff'} size={14} />
        </button>
        <button className="ag-btn ghost" onClick={reject} title="Undo everything the agent changed">
          Reject
        </button>
        <button className="ag-btn primary" onClick={accept} disabled={running} title={running ? 'Wait for the agent to finish' : 'Keep the changes (one undo step)'}>
          Accept
        </button>
      </div>
      {open && (
        <div className="ag-review-body">
          {cs.userEdits && <div className="ag-notice info">You edited the design meanwhile; Reject only reverts what the agent changed.</div>}
          {cs.failures.length > 0 && (
            <Section title="Problems">
              {cs.failures.map((f, i) => (
                <div key={i} className={`ag-rv-row ${f.state}`}>
                  <Icon name={f.state === 'error' ? 'error' : 'warning'} size={12} /> <b>{f.feature}</b> <span className="ag-muted">{f.message}</span>
                </div>
              ))}
            </Section>
          )}
          {cs.features.added.length > 0 && (
            <Section title="Features added">
              {cs.features.added.map((f) => (
                <div key={f.id} className="ag-rv-row add">
                  <span className="ag-rv-sign">+</span>
                  <span className="grow">
                    {f.name} <span className="ag-muted">{f.type}</span>
                    {f.status && <span className="ag-rv-st"> {f.status}</span>}
                  </span>
                  <RevertBtn id={f.id} disabled={running} />
                </div>
              ))}
            </Section>
          )}
          {cs.features.modified.length > 0 && (
            <Section title="Features modified">
              {cs.features.modified.map((f) => (
                <div key={f.id} className="ag-rv-row mod">
                  <span className="ag-rv-sign">~</span>
                  <span className="grow">
                    {f.name} <span className="ag-muted">{f.type}</span>
                    {f.changes.slice(0, 6).map((c) => (
                      <span key={c.key} className="ag-rv-diff">
                        {c.key}: <del>{c.from}</del> → <ins>{c.to}</ins>
                      </span>
                    ))}
                  </span>
                  <RevertBtn id={f.id} disabled={running} />
                </div>
              ))}
            </Section>
          )}
          {cs.features.removed.length > 0 && (
            <Section title="Features removed">
              {cs.features.removed.map((f) => (
                <div key={f.id} className="ag-rv-row del">
                  <span className="ag-rv-sign">−</span>
                  <span className="grow">
                    {f.name} <span className="ag-muted">{f.type}</span>
                  </span>
                  <RevertBtn id={f.id} disabled={running} />
                </div>
              ))}
            </Section>
          )}
          {(cs.bodies.added.length > 0 || cs.bodies.changed.length > 0 || cs.bodies.removed.length > 0) && (
            <Section title="Geometry">
              {cs.bodies.added.map((b) => (
                <div key={b.id} className="ag-rv-row add">
                  <span className="ag-rv-sign">+</span> {b.name} <span className="ag-muted">{b.size.join(' × ')} mm</span>
                </div>
              ))}
              {cs.bodies.changed.map((b) => (
                <div key={b.id} className="ag-rv-row mod">
                  <span className="ag-rv-sign">~</span> {b.name}
                  <span className="ag-rv-diff">
                    <del>{b.size[0].join('×')}</del> → <ins>{b.size[1].join('×')}</ins> mm · vol {pct(b.volume[0], b.volume[1])}
                  </span>
                </div>
              ))}
              {cs.bodies.removed.map((b) => (
                <div key={b.id} className="ag-rv-row del">
                  <span className="ag-rv-sign">−</span> {b.name}
                </div>
              ))}
            </Section>
          )}
          {cs.components.length > 0 && (
            <Section title="Components">
              {cs.components.map((c) => (
                <div key={c.id} className="ag-rv-row">
                  <Icon name="component" size={12} /> {c.name} <span className="ag-muted">{c.what}</span>
                </div>
              ))}
            </Section>
          )}
        </div>
      )}
    </div>
  );
}

const pct = (a: number, b: number) => (a > 0 ? `${b >= a ? '+' : ''}${(((b - a) / a) * 100).toFixed(1)}%` : '—');

function RevertBtn({ id, disabled }: { id: string; disabled: boolean }) {
  return (
    <button className="icon-btn ag-rv-revert" disabled={disabled} title="Revert this change" onClick={() => revertFeature(id)}>
      <Icon name="undo" size={12} />
    </button>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="ag-rv-section">
      <div className="ag-rv-title">{title}</div>
      {children}
    </div>
  );
}

// ---------- composer ----------

function Composer() {
  const draft = useAgent((s) => s.draft);
  const atts = useAgent((s) => s.draftAttachments);
  const running = useAgent((s) => s.running);
  const excluded = useAgent((s) => s.excludedChips);
  const mode = useAgent((s) => s.mode);
  const model = useAgent((s) => s.model);
  const effort = useAgent((s) => s.effort);
  const config = useAgent((s) => s.config);
  const conv = useAgent((s) => s.conv);
  useAgent((s) => s.rev);
  useApp((s) => s.selection);
  const chips = selectionChips();
  const ta = useRef<HTMLTextAreaElement>(null);
  const file = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    const el = ta.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(220, el.scrollHeight)}px`;
  }, [draft]);
  useEffect(() => {
    const focus = () => ta.current?.focus();
    window.addEventListener('cadgod:agent-focus', focus);
    return () => window.removeEventListener('cadgod:agent-focus', focus);
  }, []);
  const opt = MODEL_OPTIONS.find((m) => m.id === model);
  const efforts = opt?.efforts ?? ['low', 'medium', 'high'];
  const canSend = (draft.trim() || atts.length) && config && (config.anthropic || config.openai.length || config.mock);
  const send = () => {
    if (!canSend) return;
    sendMessage(draft);
  };
  return (
    <div className="ag-composer">
      {(chips.length > 0 || atts.length > 0) && (
        <div className="ag-chips">
          {chips.map((c) => {
            const off = excluded.includes(c.key);
            return (
              <button key={c.key} className={`ag-chip${off ? ' off' : ''}`} title={off ? 'Not sent — click to include' : 'Sent as context — click to exclude'} onClick={() => setAgent({ excludedChips: off ? excluded.filter((k) => k !== c.key) : [...excluded, c.key] })}>
                <Icon name={chipIcon(c.kind)} size={11} />
                {c.label}
              </button>
            );
          })}
          {atts.map((a) => (
            <span key={a.id} className="ag-chip att">
              {a.kind === 'image' ? <img src={`data:${a.mediaType};base64,${a.data}`} alt="" /> : <Icon name={a.kind === 'pdf' ? 'file' : 'importFile'} size={11} />}
              {a.name} <span className="ag-muted">{fmtSize(a.size)}</span>
              <button className="ag-chip-x" title="Remove" onClick={() => setAgent({ draftAttachments: atts.filter((x) => x.id !== a.id) })}>
                <Icon name="close" size={10} />
              </button>
            </span>
          ))}
        </div>
      )}
      <textarea
        ref={ta}
        className="ag-input"
        rows={2}
        value={draft}
        placeholder={mode === 'ask' ? 'Ask about the design…' : running ? 'Send to interrupt and redirect…' : 'Build, change or ask anything…'}
        onChange={(e) => setAgent({ draft: e.target.value })}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            send();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            if (running) stop();
            else (e.target as HTMLTextAreaElement).blur();
          }
          e.stopPropagation();
        }}
        onPaste={(e) => {
          const files = [...e.clipboardData.files];
          if (files.length) {
            e.preventDefault();
            void addFiles(files);
          }
        }}
      />
      <div className="ag-composer-foot">
        <select className="ag-select" value={mode} onChange={(e) => setAgent({ mode: e.target.value as 'agent' | 'ask' })} title="Agent edits the design; Ask only answers">
          <option value="agent">Agent</option>
          <option value="ask">Ask</option>
        </select>
        <select className="ag-select model" value={model} onChange={(e) => setAgent({ model: e.target.value })} title="Model">
          {MODEL_OPTIONS.filter((m) => m.provider === 'anthropic').map((m) => (
            <option key={m.id} value={m.id} disabled={!config?.anthropic}>
              {m.label}
            </option>
          ))}
          {(config?.openai ?? []).map((id) => (
            <option key={id} value={id}>
              {id}
            </option>
          ))}
          {config?.mock && <option value="mock">Scripted test model</option>}
        </select>
        {efforts.length > 1 && (
          <select className="ag-select" value={efforts.includes(effort) ? effort : 'high'} onChange={(e) => setAgent({ effort: e.target.value as Effort })} title="Reasoning effort (higher = slower, more thorough)">
            {efforts.map((x) => (
              <option key={x} value={x}>
                {x}
              </option>
            ))}
          </select>
        )}
        <span className="grow ag-usage">{usageText(conv)}</span>
        <input ref={file} type="file" multiple hidden accept="image/*,.pdf,.step,.stp,.iges,.igs,.stl,.obj,.3mf,.brep,.brp,.dxf,.cadgod" onChange={(e) => void addFiles([...(e.target.files ?? [])]).then(() => (e.target.value = ''))} />
        <button className="icon-btn" title="Attach images, drawings (PDF) or CAD files" onClick={() => file.current?.click()}>
          <Icon name="paperclip" size={15} />
        </button>
        {running ? (
          <button className="ag-send stop" title="Stop (Esc)" onClick={stop}>
            <Icon name="stopSquare" size={13} />
          </button>
        ) : (
          <button className="ag-send" disabled={!canSend} title="Send (Enter)" onClick={send}>
            <Icon name="send" size={15} />
          </button>
        )}
      </div>
    </div>
  );
}

// ---------- panel ----------

export function AgentPanel() {
  const open = useAgent((s) => s.open);
  const showHistory = useAgent((s) => s.showHistory);
  const title = useAgent((s) => s.conv?.title ?? 'New chat');
  const config = useAgent((s) => s.config);
  const width = useAgent((s) => s.width);
  const [drag, setDrag] = useState(false);
  useEffect(() => {
    if (open && !config) void loadConfig();
    if (open) void syncToDocument();
  }, [open, config]);
  if (!open) return null;
  const startResize = (e: React.PointerEvent) => {
    e.preventDefault();
    const x0 = e.clientX,
      w0 = width;
    const move = (ev: PointerEvent) => setAgent({ width: Math.min(760, Math.max(320, w0 - (ev.clientX - x0))) });
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  const stopDrag = (e: React.DragEvent) => {
    if (![...e.dataTransfer.types].includes('Files')) return;
    e.preventDefault();
    e.stopPropagation();
  };
  return (
    <div
      className={`ai-panel${drag ? ' dragging' : ''}`}
      onDragEnter={(e) => {
        stopDrag(e);
        setDrag(true);
      }}
      onDragOver={stopDrag}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setDrag(false);
      }}
      onDrop={(e) => {
        stopDrag(e);
        setDrag(false);
        const files = [...e.dataTransfer.files];
        if (files.length) void addFiles(files);
      }}
    >
      <div className="ag-resize" onPointerDown={startResize} title="Drag to resize" />
      <div className="panel-head ag-head">
        <Icon name="sparkle" size={14} />
        <span className="grow ag-title" title={title}>
          {showHistory ? 'History' : title}
        </span>
        <button className="icon-btn" title="New chat" onClick={newChat}>
          <Icon name="plus" size={15} />
        </button>
        <button className={`icon-btn${showHistory ? ' on' : ''}`} title="Chat history" onClick={() => setAgent({ showHistory: !showHistory })}>
          <Icon name="history" size={15} />
        </button>
        <button className="icon-btn" title="Close (Ctrl+L)" onClick={() => setAgent({ open: false })}>
          <Icon name="close" size={14} />
        </button>
      </div>
      {showHistory ? <History /> : <Transcript />}
      <Review />
      <Composer />
      {drag && <div className="ag-drop">Drop to attach</div>}
    </div>
  );
}

/** Floating accept/reject pill over the viewport while AI changes are pending. */
export function AgentDiffBadge() {
  useAgent((s) => s.txnRev);
  const running = useAgent((s) => s.running);
  const open = useAgent((s) => s.open);
  useApp((s) => s.regen);
  const cs = hasPending() ? changeSet() : null;
  if (!cs) return null;
  return (
    <div className="ag-badge">
      <Icon name="sparkle" size={14} />
      <span>
        AI changes: <b>{count(cs)}</b>
      </span>
      {!open && (
        <button className="ag-btn ghost small" onClick={() => setAgent({ open: true })}>
          Review
        </button>
      )}
      <button className="ag-btn ghost small" onClick={reject}>
        Reject
      </button>
      <button className="ag-btn primary small" disabled={running} onClick={accept}>
        Accept
      </button>
    </div>
  );
}

/** Ctrl+L: open the panel and focus its input; again (while focused) closes it. */
export function toggleAgentPanel() {
  const focused = !!document.activeElement?.classList.contains('ag-input');
  if (agent().open && focused) {
    setAgent({ open: false });
    return;
  }
  setAgent({ open: true });
  setTimeout(() => window.dispatchEvent(new Event('cadgod:agent-focus')), 30);
}
