import { useEffect, useState } from 'react';
import { deleteDocument, listRecent, loadDocument, type RecentEntry } from '../state/persist';
import { createNewDocument, openDocument } from '../state/doc';
import { setPrefs, setState, toast, useApp } from '../state/store';
import { runCommand } from './commands';
import { Icon } from './icons';

function ago(t: number) {
  const s = (Date.now() - t) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(t).toLocaleDateString();
}

export function Home() {
  const [recent, setRecent] = useState<RecentEntry[] | null>(null);
  const theme = useApp((s) => s.prefs.theme);
  const hasDoc = useApp((s) => !!s.doc);
  const refresh = () => void listRecent().then(setRecent);
  useEffect(refresh, []);
  const open = async (id: string) => {
    const d = await loadDocument(id);
    if (!d) {
      toast('That design could not be loaded', 'error');
      refresh();
      return;
    }
    openDocument(d);
  };
  return (
    <div className="home">
      <div className="home-inner">
        <div className="home-head">
          <div className="logo">
            <Icon name="body" size={22} />
          </div>
          <div style={{ flex: 1 }}>
            <h1>CADGOD</h1>
            <p>Parametric B-rep CAD in your browser — sketch, constrain, extrude, fillet, export STEP.</p>
          </div>
          <button className="icon-btn" title="Toggle theme" onClick={() => setPrefs({ theme: theme === 'dark' ? 'light' : 'dark' })}>
            <Icon name={theme === 'dark' ? 'sun' : 'moon'} />
          </button>
        </div>
        <div className="home-actions">
          <button className="btn primary" onClick={() => createNewDocument()}>
            <Icon name="plus" size={16} /> New design
          </button>
          <button className="btn" onClick={() => runCommand('file.import')}>
            <Icon name="upload" size={16} /> Open design file…
          </button>
          {hasDoc && (
            <button className="btn ghost" onClick={() => setState({ showHome: false })}>
              <Icon name="chevronLeft" size={16} /> Back to current design
            </button>
          )}
        </div>
        <div className="home-section">Getting started</div>
        <div className="steps">
          <div className="step">
            <b>
              <Icon name="sketch" size={16} /> 1. Sketch
            </b>
            Press <kbd>S</kbd>, pick a plane, then draw with <kbd>L</kbd> line, <kbd>R</kbd> rectangle or <kbd>C</kbd> circle.
          </div>
          <div className="step">
            <b>
              <Icon name="dimension" size={16} /> 2. Constrain
            </b>
            Press <kbd>D</kbd> to dimension. Blue geometry can move; it turns solid when fully constrained.
          </div>
          <div className="step">
            <b>
              <Icon name="extrude" size={16} /> 3. Extrude
            </b>
            Press <kbd>E</kbd>, drag the arrow or type a distance, Enter to confirm. Cut, join or create bodies.
          </div>
          <div className="step">
            <b>
              <Icon name="fillet" size={16} /> 4. Refine
            </b>
            Select edges and press <kbd>F</kbd> to fillet. Double-click any timeline feature to change it later.
          </div>
        </div>
        <div className="home-section">Recent designs</div>
        {recent && !recent.length && <div className="empty-state">No designs yet. Create one to get started — designs are saved automatically in this browser.</div>}
        <div className="home-grid">
          {recent?.map((r) => (
            <div key={r.id} className="doc-card" onClick={() => void open(r.id)}>
              <div className="thumb">{r.thumb ? <img src={r.thumb} alt="" /> : <Icon name="body" size={40} />}</div>
              <div className="meta">
                <div className="n">{r.name}</div>
                <div className="d">
                  {ago(r.modified)} · {r.features} feature{r.features === 1 ? '' : 's'}
                </div>
              </div>
              <button
                className="icon-btn del"
                title="Delete design"
                onClick={(e) => {
                  e.stopPropagation();
                  if (confirm(`Delete "${r.name}"? This cannot be undone.`)) void deleteDocument(r.id).then(refresh);
                }}
              >
                <Icon name="trash" size={15} />
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
