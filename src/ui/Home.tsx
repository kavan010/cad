import { useEffect, useMemo, useState } from 'react';
import { cloudAvailable, cloudDelete, cloudList, cloudLoad } from '../state/cloud';
import { createNewDocument, openDocument } from '../state/doc';
import { deleteDocument, listRecent, loadDocument } from '../state/persist';
import { setPrefs, setState, toast, useApp } from '../state/store';
import { runCommand } from './commands';
import { Icon } from './icons';

interface Card {
  id: string;
  name: string;
  modified: number;
  features: number;
  thumb?: string;
  local: boolean;
}

function ago(t: number) {
  const s = (Date.now() - t) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)} d ago`;
  return new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

export function Mark({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinejoin="round" aria-hidden="true">
      <path d="M12 2.8 20 7.4v9.2L12 21.2 4 16.6V7.4z" />
      <path d="M4 7.4 12 12l8-4.6M12 12v9.2" />
    </svg>
  );
}

export function Home() {
  const [cards, setCards] = useState<Card[] | null>(null);
  const [q, setQ] = useState('');
  const [offline, setOffline] = useState(false);
  const theme = useApp((s) => s.prefs.theme);
  const current = useApp((s) => s.doc);

  const refresh = async () => {
    const [cloud, local] = await Promise.all([cloudList(), listRecent().catch(() => [])]);
    setOffline(cloud === null || !cloudAvailable());
    const byId = new Map<string, Card>();
    for (const c of cloud ?? []) if (c && typeof c.id === 'string') byId.set(c.id, { ...c, name: String(c.name ?? 'Untitled'), modified: Number(c.modified) || 0, local: false });
    for (const l of local) if (!byId.has(l.id)) byId.set(l.id, { id: l.id, name: l.name, modified: l.modified, features: l.features, thumb: l.thumb, local: true });
    setCards([...byId.values()].sort((a, b) => b.modified - a.modified));
  };
  useEffect(() => {
    void refresh();
  }, []);

  const shown = useMemo(() => (cards ?? []).filter((c) => !q.trim() || c.name.toLowerCase().includes(q.trim().toLowerCase())), [cards, q]);

  const open = async (c: Card) => {
    const d = (c.local ? null : await cloudLoad(c.id)) ?? (await loadDocument(c.id));
    if (!d) {
      toast('That design could not be loaded', 'error');
      return;
    }
    openDocument(d);
  };

  const remove = async (c: Card) => {
    if (!confirm(`Delete "${c.name}" for everyone? This cannot be undone.`)) return;
    if (!c.local) await cloudDelete(c.id);
    await deleteDocument(c.id);
    void refresh();
  };

  return (
    <div className="home">
      <header className="home-bar">
        <div className="home-brand">
          <Mark />
          <span>CADGOD</span>
        </div>
        <div style={{ flex: 1 }} />
        <button className="icon-btn" title="Toggle theme" onClick={() => setPrefs({ theme: theme === 'dark' ? 'light' : 'dark' })}>
          <Icon name={theme === 'dark' ? 'sun' : 'moon'} size={16} />
        </button>
      </header>
      <main className="home-main">
        <section className="home-hero">
          <Mark size={40} />
          <h1>CADGOD</h1>
          <p>Parametric B-rep CAD in your browser — sketch, constrain, extrude, fillet, export STEP.</p>
          <div className="home-actions">
            <button className="btn primary big" onClick={() => createNewDocument()}>
              <Icon name="plus" size={16} /> New design
            </button>
            <button className="btn big" onClick={() => runCommand('file.import')}>
              <Icon name="upload" size={16} /> Open design file…
            </button>
          </div>
          {current && (
            <button className="resume" onClick={() => setState({ showHome: false })}>
              <Icon name="chevronLeft" size={14} />
              <span>
                Back to <b>{current.name}</b>
              </span>
            </button>
          )}
        </section>
        <div className="home-section">Getting started</div>
        <div className="steps">
          <div className="step">
            <b>
              <Icon name="sketch" size={15} /> 1. Sketch
            </b>
            Press <kbd>S</kbd>, pick a plane, then draw with <kbd>L</kbd> line, <kbd>R</kbd> rectangle or <kbd>C</kbd> circle.
          </div>
          <div className="step">
            <b>
              <Icon name="dimension" size={15} /> 2. Constrain
            </b>
            Press <kbd>D</kbd> to dimension. Blue geometry can move; it turns solid when fully constrained.
          </div>
          <div className="step">
            <b>
              <Icon name="extrude" size={15} /> 3. Extrude
            </b>
            Press <kbd>E</kbd>, drag the arrow or type a distance, Enter to confirm. Works on sketch profiles and model faces.
          </div>
          <div className="step">
            <b>
              <Icon name="fillet" size={15} /> 4. Refine
            </b>
            Select edges and press <kbd>F</kbd> to fillet. Double-click any timeline feature to change it later.
          </div>
        </div>
        <div className="home-section row">
          <span>Recent designs</span>
          <label className="home-search">
            <Icon name="search" size={14} />
            <input placeholder="Search" value={q} onChange={(e) => setQ(e.target.value)} />
          </label>
        </div>
        {offline && <div className="home-note">Showing designs saved in this browser — the shared gallery is not reachable.</div>}
        {cards === null ? (
          <div className="home-grid">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="doc-card skeleton">
                <div className="thumb" />
                <div className="meta">
                  <div className="n">&nbsp;</div>
                </div>
              </div>
            ))}
          </div>
        ) : shown.length ? (
          <div className="home-grid">
            {shown.map((c) => (
              <div key={c.id} className="doc-card" onClick={() => void open(c)}>
                <div className="thumb">{c.thumb ? <img src={c.thumb} alt="" draggable={false} /> : <Mark size={34} />}</div>
                <div className="meta">
                  <div className="n" title={c.name}>
                    {c.name}
                  </div>
                  <div className="d">
                    {ago(c.modified)} · {c.features} feature{c.features === 1 ? '' : 's'}
                    {c.local && <span className="tag">This browser</span>}
                  </div>
                </div>
                <button
                  className="icon-btn del"
                  title="Delete"
                  onClick={(e) => {
                    e.stopPropagation();
                    void remove(c);
                  }}
                >
                  <Icon name="trash" size={14} />
                </button>
              </div>
            ))}
          </div>
        ) : (
          <div className="empty-state">
            <div className="empty-title">{q ? 'No matching designs' : 'No designs yet'}</div>
            {!q && <div className="empty-hint">Create one to get started — designs are saved automatically.</div>}
          </div>
        )}
      </main>
    </div>
  );
}
