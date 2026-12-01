import { useEffect, useMemo, useRef, useState } from 'react';
import { IDENTITY_PLACEMENT } from '../core/xform';
import { formatLength } from '../core/units';
import { cleanVariant, entries, onLibraryChange, type LibEntry } from '../library/registry';
import { manufacturers, relatedOf, searchComponents, type SearchHit } from '../library/search';
import { cachedThumb, thumbnail } from '../library/thumbs';
import { VERIFICATION_LABEL, type ComponentSpec, type Dim, type Verification } from '../library/types';
import { boosts, favorites, isFavorite, onLibraryUserChange, recent, toggleFavorite } from '../library/userState';
import { deleteUserComponent } from '../library/userLibrary';
import { assemblies, beginPlacement, insertComponent, previewMeshes, requestFromEntry } from '../state/components';
import { getState, setState, toast, useApp } from '../state/store';
import { CommunityDesigns } from './Community';
import { ReviewQueue } from './CommunitySubmit';
import { Icon } from './icons';
import { PartPreview } from './PartPreview';

// Component library: search, filter, preview and insert real-world parts.

type Tab = 'all' | 'favorites' | 'recent' | 'mine' | 'community';

const TOP_CATEGORIES = ['Electronics', 'Motors and motion', 'Mechanical hardware'];

/** Remembered between openings of the panel. */
const memo: { q: string; tab: Tab; cat: string | null; selKey: string | null; parent: string | null } = { q: '', tab: 'all', cat: null, selKey: null, parent: null };

export function VerificationBadge({ v, small }: { v: Verification; small?: boolean }) {
  return (
    <span className={`vbadge ${v}${small ? ' small' : ''}`} title={VERIFICATION_TIPS[v]}>
      {v === 'manufacturer' || v === 'standard' ? <Icon name="verified" size={small ? 11 : 13} /> : null}
      {VERIFICATION_LABEL[v]}
    </span>
  );
}

export const VERIFICATION_TIPS: Record<Verification, string> = {
  manufacturer: 'Key dimensions read from the manufacturer’s own drawing or datasheet',
  standard: 'Dimensions defined by a published standard (ISO, NEMA, IEC…)',
  estimated: 'Some dimensions are approximations — check the dimension list before manufacturing',
  community: 'Contributed by a user and not yet verified against a primary source',
  imported: 'Geometry from an imported file; metadata supplied by you',
};

function sizeText(size: [number, number, number] | null, units: string) {
  if (!size) return '';
  return size.map((v) => formatLength(v, units as never, false)).join(' × ') + ` ${units}`;
}

function Thumb({ hit, size = 52 }: { hit: { entry: LibEntry; variant: Record<string, string | number>; spec: ComponentSpec }; size?: number }) {
  const key = `${hit.entry.key}|${JSON.stringify(hit.variant)}|${hit.spec.version}`;
  const [url, setUrl] = useState<string | undefined>(() => cachedThumb(key));
  useEffect(() => {
    let alive = true;
    const c = cachedThumb(key);
    if (c) {
      setUrl(c);
      return;
    }
    setUrl(undefined);
    const req = requestFromEntry(hit.entry, hit.variant);
    thumbnail(key, () => previewMeshes(req)).then((u) => alive && u && setUrl(u));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return <div className="lthumb" style={{ width: size, height: size }}>{url ? <img src={url} alt="" draggable={false} /> : <div className="lthumb-load" />}</div>;
}

export function LibraryPanel() {
  const open = useApp((s) => s.libraryOpen);
  if (!open) return null;
  return <LibraryInner />;
}

function LibraryInner() {
  const handoff = useApp((s) => s.libraryQuery);
  const units = useApp((s) => s.doc?.units ?? 'mm');
  const [q, setQ] = useState(handoff || memo.q);
  const [tab, setTab] = useState<Tab>(memo.tab);
  const [cat, setCat] = useState<string | null>(memo.cat);
  const [mfr, setMfr] = useState<string | null>(null);
  const [verified, setVerified] = useState(false);
  const [fits, setFits] = useState<{ x?: number; y?: number; z?: number }>({});
  const [showFilters, setShowFilters] = useState(false);
  const [selKey, setSelKey] = useState<string | null>(memo.selKey);
  const [variants, setVariants] = useState<Record<string, Record<string, string | number>>>({});
  const [parent, setParent] = useState<string | null>(memo.parent);
  const [gen, setGen] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const a = onLibraryChange(() => setGen((g) => g + 1));
    const b = onLibraryUserChange(() => setGen((g) => g + 1));
    inputRef.current?.focus();
    inputRef.current?.select();
    if (handoff) setState({ libraryQuery: '' });
    // default insert target: a selected assembly
    const sel = getState().selection.find((x) => x.kind === 'feature');
    if (sel && assemblies().some((a) => a.id === (sel as { id: string }).id)) setParent((sel as { id: string }).id);
    return () => {
      a();
      b();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    Object.assign(memo, { q, tab, cat, selKey, parent });
  }, [q, tab, cat, selKey, parent]);

  const fitsIn = fits.x || fits.y || fits.z ? fits : null;
  const hits: SearchHit[] = useMemo(() => {
    void gen;
    const base = { category: cat, manufacturer: mfr, verifiedOnly: verified, fitsIn };
    if (tab === 'favorites') return searchComponents(q, { ...base, favorites: favorites() }, { boost: boosts() });
    if (tab === 'mine') return searchComponents(q, { ...base, provider: 'user' });
    if (tab === 'community') return searchComponents(q, { ...base, provider: 'community' });
    if (tab === 'recent') {
      const rec = recent();
      const all = searchComponents(q, base);
      const order = new Map(rec.map((r, i) => [r.key, i]));
      return all.filter((h) => order.has(h.entry.key)).sort((a, b) => order.get(a.entry.key)! - order.get(b.entry.key)!);
    }
    return searchComponents(q, base, { boost: boosts(), limit: 200 });
  }, [q, tab, cat, mfr, verified, fitsIn?.x, fitsIn?.y, fitsIn?.z, gen]);

  const selIdx = Math.max(0, hits.findIndex((h) => h.entry.key === selKey));
  const sel = hits[selIdx] ?? null;
  const variantOf = (h: SearchHit) => cleanVariant(h.entry.family, { ...h.variant, ...(variants[h.entry.key] ?? {}) });
  const selVariant = sel ? variantOf(sel) : {};
  const selHit = sel ? { ...sel, variant: selVariant, spec: sel.entry.family.build(selVariant) } : null;

  useEffect(() => {
    listRef.current?.querySelector('.lrow.on')?.scrollIntoView({ block: 'nearest' });
  }, [selIdx, hits.length]);

  const close = () => setState({ libraryOpen: false });
  const insert = (h: SearchHit | null, atOrigin = false) => {
    if (!h) return;
    const v = variantOf(h);
    const req = requestFromEntry(h.entry, v, parent);
    if (atOrigin) {
      insertComponent(req, { pos: [...IDENTITY_PLACEMENT.pos], rot: [...IDENTITY_PLACEMENT.rot] });
      toast(`Inserted ${req.spec.name} at the origin`, 'success');
      return;
    }
    close();
    beginPlacement(req);
  };

  const onKey = (e: React.KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const n = Math.min(hits.length - 1, Math.max(0, selIdx + (e.key === 'ArrowDown' ? 1 : -1)));
      if (hits[n]) setSelKey(hits[n].entry.key);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      insert(sel, e.ctrlKey || e.metaKey);
    } else if (e.key === 'Escape') {
      if (q) setQ('');
      else close();
    }
  };

  const catChips = TOP_CATEGORIES;
  const subCats = cat ? [...new Set(entries().map((e) => e.family.category).filter((c) => c.startsWith(cat.split('/')[0] + '/')))] : [];

  return (
    <div className="library" onMouseDown={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
      <div className="lib-head">
        <Icon name="library" size={16} />
        <b>Components</b>
        <div className="lib-tabs">
          {(['all', 'favorites', 'recent', 'mine', 'community'] as Tab[]).map((t) => (
            <button key={t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>
              {t === 'all' ? 'All' : t === 'favorites' ? 'Favourites' : t === 'recent' ? 'Recent' : t === 'mine' ? 'My parts' : 'Community'}
            </button>
          ))}
        </div>
        <span style={{ flex: 1 }} />
        <button className="icon-btn" title="Close (Esc)" onClick={close}>
          <Icon name="close" size={14} />
        </button>
      </div>
      <div className="lib-search">
        <Icon name="search" size={15} />
        <input ref={inputRef} value={q} placeholder="Search parts, part numbers or sizes — e.g. Arduino, A000066, m3x12, 608, MGN12H" onChange={(e) => setQ(e.target.value)} onKeyDown={onKey} spellCheck={false} />
        {q && (
          <button className="icon-btn" title="Clear" onClick={() => setQ('')}>
            <Icon name="close" size={12} />
          </button>
        )}
        <button className={`icon-btn${showFilters || mfr || verified || fitsIn ? ' active' : ''}`} title="Filters" onClick={() => setShowFilters(!showFilters)}>
          <Icon name="filter" size={14} />
        </button>
      </div>
      <div className="lib-cats">
        <button className={!cat ? 'on' : ''} onClick={() => setCat(null)}>
          All
        </button>
        {catChips.map((c) => (
          <button key={c} className={cat?.split('/')[0] === c ? 'on' : ''} onClick={() => setCat(cat === c ? null : c)}>
            {c}
          </button>
        ))}
      </div>
      {cat && subCats.length > 1 && (
        <div className="lib-cats sub">
          {subCats.map((c) => (
            <button key={c} className={cat === c ? 'on' : ''} onClick={() => setCat(cat === c ? c.split('/')[0] : c)}>
              {c.split('/').slice(1).join(' / ')}
            </button>
          ))}
        </div>
      )}
      {showFilters && (
        <div className="lib-filters">
          <label>
            Manufacturer
            <select value={mfr ?? ''} onChange={(e) => setMfr(e.target.value || null)}>
              <option value="">Any</option>
              {manufacturers().map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </label>
          <label className="toggle">
            <input type="checkbox" checked={verified} onChange={(e) => setVerified(e.target.checked)} />
            Verified dimensions only
          </label>
          <div className="fits">
            <span>Fits within</span>
            {(['x', 'y', 'z'] as const).map((k) => (
              <input key={k} type="number" min={0} placeholder={k === 'x' ? 'L' : k === 'y' ? 'W' : 'H'} value={fits[k] ?? ''} onChange={(e) => setFits({ ...fits, [k]: e.target.value ? Number(e.target.value) : undefined })} />
            ))}
            <span className="muted">mm</span>
          </div>
        </div>
      )}
      {tab === 'community' && <ReviewQueue />}
      {tab === 'community' && <CommunityDesigns query={q} parent={parent} onInserted={close} />}
      {tab === 'community' && <div className="lib-sec">Community parts</div>}
      <div className="lib-list" ref={listRef}>
        {hits.map((h, i) => {
          const fav = isFavorite(h.entry.key);
          const v = variantOf(h);
          return (
            <div key={h.entry.key} className={`lrow${i === selIdx ? ' on' : ''}`} onClick={() => setSelKey(h.entry.key)} onDoubleClick={() => insert(h)} title="Double-click or Enter to insert">
              <Thumb hit={{ ...h, variant: v, spec: h.entry.family.build(v) }} />
              <div className="lrow-main">
                <div className="lrow-name">{h.entry.family.build(v).name}</div>
                <div className="lrow-sub">
                  {h.entry.family.manufacturer}
                  {h.spec.mpn ? ` · ${h.spec.mpn}` : ''}
                </div>
                <div className="lrow-meta">
                  <VerificationBadge v={h.spec.verification} small />
                  <span className="muted">{sizeText(h.size, units)}</span>
                  {h.match && <span className="lmatch">{h.match}</span>}
                </div>
              </div>
              <button
                className={`star${fav ? ' on' : ''}`}
                title={fav ? 'Remove from favourites' : 'Add to favourites'}
                onClick={(e) => {
                  e.stopPropagation();
                  toggleFavorite(h.entry.key);
                }}
              >
                <Icon name="star" size={15} />
              </button>
            </div>
          );
        })}
        {!hits.length && tab !== 'community' && (
          <div className="lib-empty">
            {tab === 'favorites' ? 'Star parts to keep them here.' : tab === 'recent' ? 'Parts you insert appear here.' : tab === 'mine' ? 'Save a placed component or a selection of bodies with “Save to My parts”.' : `No parts match “${q}”.`}
          </div>
        )}
      </div>
      {selHit && <PartDetails hit={selHit} units={units} parent={parent} setParent={setParent} onVariant={(k, val) => setVariants({ ...variants, [selHit.entry.key]: { ...selVariant, [k]: val } })} onInsert={(atOrigin) => insert(selHit, atOrigin)} onPick={(e) => {
            setQ('');
            setCat(null);
            setTab('all');
            setSelKey(e.key);
          }} />}
    </div>
  );
}

function DimRow({ d, spec, units }: { d: Dim; spec: ComponentSpec; units: string }) {
  const src = spec.sources.find((s) => s.id === d.src);
  const val = typeof d.value === 'number' && d.unit === 'mm' ? formatLength(d.value, units as never) : `${d.value}${d.unit ? ' ' + d.unit : ''}`;
  return (
    <tr>
      <td>{d.label}</td>
      <td className="val">{val}</td>
      <td>
        <span className={`sdot ${d.status}`} title={`${VERIFICATION_LABEL[d.status]}${src ? ` — ${src.title}${src.where ? ` (${src.where})` : ''}` : ''}${d.note ? `\n${d.note}` : ''}`} />
      </td>
    </tr>
  );
}

/** Only http(s) links are rendered (specs may come from users). */
export const safeHref = (u?: string) => (u && /^https?:\/\/[^\s]+$/i.test(u) ? u : undefined);

export function SpecDetails({ spec: raw, units, compact }: { spec: ComponentSpec; units: string; compact?: boolean }) {
  const spec: ComponentSpec = {
    ...raw,
    links: { datasheet: safeHref(raw.links?.datasheet), product: safeHref(raw.links?.product), cad: safeHref(raw.links?.cad) },
    sources: (raw.sources ?? []).map((s) => ({ ...s, url: safeHref(s.url) })),
    license: { ...raw.license, url: safeHref(raw.license?.url) },
  };
  const ifs = spec.interfaces ?? {};
  const holes = ifs.holes ?? [];
  const mounting = holes.filter((h) => h.kind === 'mounting');
  return (
    <div className="spec">
      <table className="dims">
        <tbody>
          {spec.dims.map((d) => (
            <DimRow key={d.key} d={d} spec={spec} units={units} />
          ))}
          {spec.mass && (
            <tr>
              <td>Mass</td>
              <td className="val">{spec.mass.value} g</td>
              <td>
                <span className={`sdot ${spec.mass.status}`} title={VERIFICATION_LABEL[spec.mass.status]} />
              </td>
            </tr>
          )}
        </tbody>
      </table>
      {(holes.length > 0 || (ifs.connectors?.length ?? 0) > 0 || (ifs.shafts?.length ?? 0) > 0) && (
        <div className="spec-sec">
          <div className="spec-h">Interfaces</div>
          {mounting.length > 0 && (
            <div className="ifrow">
              <Icon name="hole" size={13} /> {mounting.length} mounting hole{mounting.length > 1 ? 's' : ''}: Ø{[...new Set(mounting.map((h) => h.d))].join(' / ')} mm
              {mounting[0].fastener ? ` (${mounting[0].fastener})` : ''}
            </div>
          )}
          {holes
            .filter((h) => h.kind !== 'mounting')
            .slice(0, compact ? 3 : 8)
            .map((h) => (
              <div key={h.id} className="ifrow">
                <Icon name="hole" size={13} /> {h.label}: Ø{h.d}
                {h.thread ? ` ${h.thread}` : ''}
              </div>
            ))}
          {(ifs.connectors ?? []).slice(0, compact ? 4 : 12).map((c) => (
            <div key={c.id} className="ifrow">
              <Icon name="link" size={13} /> {c.label}
              <span className="muted"> · {c.type}</span>
            </div>
          ))}
          {(ifs.shafts ?? []).map((s) => (
            <div key={s.id} className="ifrow">
              <Icon name="axis" size={13} /> {s.label}: Ø{s.d} × {+s.length.toFixed(2)}
            </div>
          ))}
          {(ifs.mounts ?? []).filter((m) => m.pattern).map((m) => (
            <div key={m.id} className="ifrow">
              <Icon name="plane" size={13} /> {m.label}: {m.pattern}
            </div>
          ))}
          {(ifs.clearances ?? []).map((c) => (
            <div key={c.id} className="ifrow">
              <Icon name="warning" size={13} /> Keep-out: {c.label} <span className="muted">— {c.reason}</span>
            </div>
          ))}
        </div>
      )}
      {(ifs.electrical?.length ?? 0) > 0 && (
        <div className="spec-sec">
          <div className="spec-h">Electrical</div>
          <table className="dims">
            <tbody>
              {ifs.electrical!.map((e) => (
                <tr key={e.key}>
                  <td>{e.label}</td>
                  <td className="val">
                    {e.value}
                    {e.unit ? ` ${e.unit}` : ''}
                  </td>
                  <td>
                    <span className={`sdot ${e.status}`} title={VERIFICATION_LABEL[e.status]} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {(spec.links.datasheet || spec.links.product || spec.links.cad) && (
        <div className="spec-links">
          {spec.links.datasheet && (
            <a href={spec.links.datasheet} target="_blank" rel="noreferrer noopener">
              <Icon name="file" size={13} /> Datasheet
            </a>
          )}
          {spec.links.product && (
            <a href={spec.links.product} target="_blank" rel="noreferrer noopener">
              <Icon name="globe" size={13} /> Product page
            </a>
          )}
          {spec.links.cad && (
            <a href={spec.links.cad} target="_blank" rel="noreferrer noopener" title="Official CAD downloads (linked, not mirrored — import the STEP here for full detail)">
              <Icon name="download" size={13} /> Official CAD
            </a>
          )}
        </div>
      )}
      {!compact && spec.notes?.length ? (
        <div className="spec-sec">
          <div className="spec-h">Notes</div>
          {spec.notes.map((n, i) => (
            <div key={i} className="note">
              {n}
            </div>
          ))}
        </div>
      ) : null}
      <div className="spec-sec">
        <div className="spec-h">Sources & licence</div>
        {spec.sources.map((s) => (
          <div key={s.id} className="srcrow">
            <span className={`sdot ${s.kind === 'standard' ? 'standard' : s.kind === 'manufacturer' ? 'manufacturer' : s.kind === 'community' ? 'community' : 'estimated'}`} />
            {s.url ? (
              <a href={s.url} target="_blank" rel="noreferrer noopener">
                {s.title}
              </a>
            ) : (
              <span>{s.title}</span>
            )}
            {s.where && <span className="muted"> · {s.where}</span>}
          </div>
        ))}
        <div className="srcrow muted">
          {spec.license.url ? (
            <a href={spec.license.url} target="_blank" rel="noreferrer noopener">
              {spec.license.name}
            </a>
          ) : (
            spec.license.name
          )}
          {spec.license.attribution ? ` — ${spec.license.attribution}` : ''}
        </div>
      </div>
    </div>
  );
}

function PartDetails({
  hit,
  units,
  parent,
  setParent,
  onVariant,
  onInsert,
  onPick,
}: {
  hit: { entry: LibEntry; variant: Record<string, string | number>; spec: ComponentSpec };
  units: string;
  parent: string | null;
  setParent: (p: string | null) => void;
  onVariant: (k: string, v: string | number) => void;
  onInsert: (atOrigin: boolean) => void;
  onPick: (e: LibEntry) => void;
}) {
  const f = hit.entry.family;
  const spec = hit.spec;
  const rel = relatedOf(hit.entry);
  const asms = assemblies();
  const fav = isFavorite(hit.entry.key);
  const req = useMemo(() => requestFromEntry(hit.entry, hit.variant), [hit.entry, JSON.stringify(hit.variant)]);
  return (
    <div className="lib-detail">
      <PartPreview load={() => previewMeshes(req)} deps={[hit.entry.key, JSON.stringify(hit.variant)]} />
      <div className="ld-title">
        <div className="grow">
          <div className="ld-name">{spec.name}</div>
          <div className="ld-sub">
            {spec.manufacturer}
            {spec.mpn ? ` · ${spec.mpn}` : ''}
          </div>
        </div>
        <button className={`star${fav ? ' on' : ''}`} title="Favourite" onClick={() => toggleFavorite(hit.entry.key)}>
          <Icon name="star" size={16} />
        </button>
      </div>
      <div className="ld-badges">
        <VerificationBadge v={spec.verification} />
        <span className="fbadge" title="Geometric detail of the generated model">
          {spec.fidelity === 'exact' ? 'Exact geometry' : spec.fidelity === 'detailed' ? 'Detailed model' : spec.fidelity === 'simplified' ? 'Simplified model' : 'Envelope model'}
        </span>
        <span className="muted">{f.category.replace('/', ' › ')}</span>
      </div>
      {spec.description && <div className="ld-desc">{spec.description}</div>}
      {(f.params ?? []).length > 0 && (
        <div className="ld-params">
          {f.params!.map((p) => (
            <label key={p.key}>
              {p.label}
              <select value={String(hit.variant[p.key])} onChange={(e) => onVariant(p.key, p.options.find((o) => String(o) === e.target.value) ?? e.target.value)}>
                {p.options.map((o) => (
                  <option key={String(o)} value={String(o)}>
                    {o}
                    {p.unit ? ` ${p.unit}` : ''}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </div>
      )}
      <div className="ld-insert">
        <button className="btn primary" onClick={() => onInsert(false)} title="Place in the viewport (Enter)">
          <Icon name="place" size={15} /> Insert
        </button>
        <button className="btn" onClick={() => onInsert(true)} title="Insert at the origin (Ctrl+Enter)">
          At origin
        </button>
        <select value={parent ?? ''} onChange={(e) => setParent(e.target.value || null)} title="Assembly to insert into">
          <option value="">Top level</option>
          {asms.map((a) => (
            <option key={a.id} value={a.id}>
              {'  '.repeat(a.depth)}Into {a.name}
            </option>
          ))}
        </select>
        {hit.entry.provider.id === 'user' && (
          <button
            className="icon-btn"
            title="Delete from My parts"
            onClick={() => {
              if (confirm(`Delete “${spec.name}” from My parts?`)) void deleteUserComponent(f.id);
            }}
          >
            <Icon name="trash" size={14} />
          </button>
        )}
      </div>
      <SpecDetails spec={spec} units={units} />
      {(rel.related.length > 0 || rel.alternatives.length > 0) && (
        <div className="spec-sec">
          {rel.related.length > 0 && (
            <>
              <div className="spec-h">Goes well with</div>
              <div className="chips">
                {rel.related.map((e) => (
                  <button key={e.key} onClick={() => onPick(e)}>
                    {e.family.name}
                  </button>
                ))}
              </div>
            </>
          )}
          {rel.alternatives.length > 0 && (
            <>
              <div className="spec-h">Alternatives</div>
              <div className="chips">
                {rel.alternatives.map((e) => (
                  <button key={e.key} onClick={() => onPick(e)}>
                    {e.family.name}
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
