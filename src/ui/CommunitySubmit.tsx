import { useEffect, useState } from 'react';
import { isReviewer, reviewComponent, reviewQueue, submitComponent, type CommunityItem } from '../library/community';
import type { ComponentSpec } from '../library/types';
import { componentFeature } from '../state/components';
import { getState, setState, toast, useApp } from '../state/store';
import { selectedComponent } from './ComponentPanel';
import { Icon } from './icons';

// Share a component with the community (enters a review queue), and the
// reviewer's queue.

const LICENCES = [
  { id: 'CC0-1.0', name: 'CC0 1.0 (public domain dedication)', url: 'https://creativecommons.org/publicdomain/zero/1.0/' },
  { id: 'CC-BY-4.0', name: 'CC BY 4.0', url: 'https://creativecommons.org/licenses/by/4.0/' },
  { id: 'CC-BY-SA-4.0', name: 'CC BY-SA 4.0', url: 'https://creativecommons.org/licenses/by-sa/4.0/' },
];

const safeUrl = (u: string) => (/^https?:\/\/\S+$/i.test(u.trim()) ? u.trim() : '');

export function SubmitDialog() {
  const open = useApp((s) => s.dialog === 'submit');
  const sel = useApp((s) => s.selection);
  const id = open ? selectedComponent(sel) : null;
  const f = id ? componentFeature(id) : null;
  const [form, setForm] = useState({ name: '', category: '', manufacturer: '', mpn: '', description: '', datasheet: '', product: '', srcTitle: '', srcUrl: '', licence: 'CC-BY-4.0', attribution: '', rights: false, note: '' });
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (f) setForm((x) => ({ ...x, name: f.name, category: f.spec.category === 'Imported' ? 'Community/Uncategorised' : f.spec.category, manufacturer: f.spec.manufacturer, mpn: f.spec.mpn, description: f.spec.description ?? '', datasheet: f.spec.links.datasheet ?? '', product: f.spec.links.product ?? '' }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  if (!open) return null;
  const close = () => setState({ dialog: null });
  if (!f) {
    return (
      <div className="modal-back" onMouseDown={close}>
        <div className="url-dlg" onMouseDown={(e) => e.stopPropagation()}>
          <div className="imp-head">
            <b>Share a component</b>
          </div>
          <div className="muted">Select one component (an imported part or one of My parts) first.</div>
          <div className="btn-row">
            <button className="btn" onClick={close}>
              Close
            </button>
          </div>
        </div>
      </div>
    );
  }
  const set = (k: keyof typeof form, v: string | boolean) => setForm({ ...form, [k]: v });
  const lic = LICENCES.find((l) => l.id === form.licence)!;
  const submit = async () => {
    if (!form.rights) {
      toast('Confirm that you may share this data under the chosen licence', 'warn');
      return;
    }
    if (f.geometry.kind === 'design' || f.geometry.kind === 'group') {
      toast('Embedded designs and empty assemblies cannot be shared as parts: save it to My parts first', 'warn', 5000);
      return;
    }
    setBusy(true);
    try {
      const spec: ComponentSpec = {
        ...f.spec,
        name: form.name.trim(),
        category: form.category.includes('/') ? form.category : `Community/${form.category || 'Uncategorised'}`,
        manufacturer: form.manufacturer.trim(),
        mpn: form.mpn.trim(),
        description: form.description.trim(),
        verification: 'community',
        links: { ...(safeUrl(form.datasheet) ? { datasheet: safeUrl(form.datasheet) } : {}), ...(safeUrl(form.product) ? { product: safeUrl(form.product) } : {}) },
        sources: form.srcTitle ? [{ id: 'sub', title: form.srcTitle, kind: 'community', ...(safeUrl(form.srcUrl) ? { url: safeUrl(form.srcUrl) } : {}) }] : f.spec.sources,
        license: { id: lic.id, name: lic.name, url: lic.url, redistributable: true, ...(form.attribution ? { attribution: form.attribution } : {}) },
        dims: f.spec.dims.map((d) => ({ ...d, status: 'community' })),
      };
      const sid = await submitComponent(spec, f.geometry, form.note);
      toast(`Submitted for review (${sid}). It appears in Community once approved.`, 'success', 6000);
      close();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error', 6000);
    } finally {
      setBusy(false);
    }
  };
  const input = (k: keyof typeof form, label: string, ph = '') => (
    <label>
      {label}
      <input className="vinput" value={String(form[k])} placeholder={ph} onChange={(e) => set(k, e.target.value)} />
    </label>
  );
  return (
    <div className="modal-back" onMouseDown={close}>
      <div className="submit-dlg" onMouseDown={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
        <div className="imp-head">
          <Icon name="globe" size={17} />
          <b>Share “{f.name}” with the community</b>
        </div>
        <div className="muted small">Submissions are reviewed before they are listed, and are always labelled as community data. Only share geometry and data you have the right to share — never manufacturers’ CAD files under restrictive terms.</div>
        <div className="submit-grid">
          {input('name', 'Name')}
          {input('category', 'Category', 'Electronics/Sensors')}
          {input('manufacturer', 'Manufacturer')}
          {input('mpn', 'Part number')}
          {input('datasheet', 'Datasheet URL', 'https://…')}
          {input('product', 'Product page URL', 'https://…')}
          {input('srcTitle', 'Where the dimensions come from', 'e.g. Datasheet rev. 3, drawing p. 4')}
          {input('srcUrl', 'Source URL', 'https://…')}
          <label className="span2">
            Description
            <input className="vinput" value={form.description} onChange={(e) => set('description', e.target.value)} />
          </label>
          <label>
            Licence for the data
            <select className="vinput" value={form.licence} onChange={(e) => set('licence', e.target.value)}>
              {LICENCES.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
          </label>
          {input('attribution', 'Attribution (optional)')}
          <label className="span2">
            Note for the reviewer
            <input className="vinput" value={form.note} onChange={(e) => set('note', e.target.value)} />
          </label>
        </div>
        <label className="toggle">
          <input type="checkbox" checked={form.rights} onChange={(e) => set('rights', e.target.checked)} />I made this model / measured the part myself or the source licence allows redistribution under {lic.name}.
        </label>
        <div className="btn-row">
          <button className="btn" onClick={close}>
            Cancel
          </button>
          <button className="btn primary" disabled={busy || !form.name.trim()} onClick={() => void submit()}>
            {busy ? 'Submitting…' : 'Submit for review'}
          </button>
        </div>
      </div>
    </div>
  );
}

export function ReviewQueue() {
  const [items, setItems] = useState<CommunityItem[] | null>(null);
  const [err, setErr] = useState('');
  const load = () =>
    reviewQueue()
      .then(setItems)
      .catch((e: Error) => setErr(e.message));
  useEffect(() => {
    if (isReviewer()) void load();
  }, []);
  if (!isReviewer()) return null;
  const act = async (id: string, status: 'approved' | 'rejected') => {
    const notes = status === 'rejected' ? (window.prompt('Reason (shown to maintainers)') ?? '') : '';
    try {
      await reviewComponent(id, status, notes);
      toast(status === 'approved' ? 'Approved' : 'Rejected', 'success');
      void load();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error');
    }
  };
  return (
    <div className="review">
      <div className="lib-sec">Review queue</div>
      {err && <div className="lib-empty">{err}</div>}
      {items?.map((c) => (
        <div key={c.id} className="review-item">
          <div className="lrow-name">{c.spec.name}</div>
          <div className="lrow-sub">
            {c.spec.manufacturer} {c.spec.mpn} · {c.spec.category} · {c.spec.license?.name}
          </div>
          {c.note && <div className="note">“{c.note}”</div>}
          {c.spec.sources?.map((s) => (
            <div key={s.id} className="srcrow muted">
              {s.title} {s.url && <a href={s.url} target="_blank" rel="noreferrer noopener">source</a>}
            </div>
          ))}
          <div className="btn-row">
            <button className="btn small" onClick={() => void act(c.id, 'rejected')}>
              Reject
            </button>
            <button className="btn small primary" onClick={() => void act(c.id, 'approved')}>
              Approve
            </button>
          </div>
        </div>
      ))}
      {items && !items.length && <div className="lib-empty">Nothing waiting for review.</div>}
    </div>
  );
}

export const openSubmit = () => setState({ dialog: 'submit', selection: getState().selection });
