import { useEffect, useState } from 'react';
import { cloudList, cloudLoad, type CloudMeta } from '../state/cloud';
import { beginPlacement, designRequest } from '../state/components';
import { listRecent, loadDocument, type RecentEntry } from '../state/persist';
import { getState, toast } from '../state/store';
import { Icon } from './icons';

// Designs from the public gallery and from this browser, insertable as
// components with their feature history embedded.

export function CommunityDesigns({ query, parent, onInserted }: { query: string; parent: string | null; onInserted: () => void }) {
  const [community, setCommunity] = useState<CloudMeta[] | null | 'loading'>('loading');
  const [mine, setMine] = useState<RecentEntry[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    cloudList().then((l) => alive && setCommunity(l));
    listRecent().then((l) => alive && setMine(l));
    return () => {
      alive = false;
    };
  }, []);
  const cur = getState().doc?.id;
  const q = query.trim().toLowerCase();
  const match = (n: string) => !q || n.toLowerCase().includes(q);
  const insert = async (id: string, source: 'community' | 'local') => {
    setBusy(id);
    try {
      const d = source === 'community' ? ((await cloudLoad(id)) ?? (await loadDocument(id))) : ((await loadDocument(id)) ?? (await cloudLoad(id)));
      if (!d) throw new Error('The design could not be loaded');
      if (!d.features.length) throw new Error('The design is empty');
      onInserted();
      beginPlacement(designRequest(d, source, parent));
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error', 5000);
    } finally {
      setBusy(null);
    }
  };
  const row = (id: string, name: string, thumb: string | undefined, sub: string, source: 'community' | 'local') => (
    <div key={source + id} className="lrow" onDoubleClick={() => void insert(id, source)} title="Insert as a component with its feature history">
      <div className="lthumb" style={{ width: 52, height: 52 }}>{thumb ? <img src={thumb} alt="" /> : <Icon name="file" size={22} />}</div>
      <div className="lrow-main">
        <div className="lrow-name">{name}</div>
        <div className="lrow-sub">{sub}</div>
      </div>
      <button className="btn small" disabled={busy === id} onClick={() => void insert(id, source)}>
        {busy === id ? 'Loading…' : 'Insert'}
      </button>
    </div>
  );
  const comm = community === 'loading' || !community ? [] : community.filter((m) => m.id !== cur && match(m.name));
  const local = mine.filter((m) => m.id !== cur && match(m.name));
  return (
    <div className="lib-list community">
      <div className="lib-sec">Community designs (public gallery)</div>
      {community === 'loading' && <div className="lib-empty">Loading the gallery…</div>}
      {community === null && <div className="lib-empty">The public gallery is not reachable right now.</div>}
      {comm.map((m) => row(m.id, m.name, m.thumb, `${m.features} features · ${new Date(m.modified).toLocaleDateString()}`, 'community'))}
      {community !== 'loading' && community && !comm.length && <div className="lib-empty">No community designs match.</div>}
      <div className="lib-sec">My designs (this browser)</div>
      {local.map((m) => row(m.id, m.name, m.thumb, `${m.features} features`, 'local'))}
      {!local.length && <div className="lib-empty">No other designs yet.</div>}
    </div>
  );
}
