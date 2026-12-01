import type { V3 } from '../core/math';
import { entry } from '../library/registry';
import { copySelection } from '../state/clipboard';
import { assemblies, componentFeature, componentOfBody, endTransform, repositionComponent, rotateComponent, setComponentParent, setComponentPlacement, setComponentVariant, startTransform } from '../state/components';
import { deleteFeature } from '../state/model';
import { saveSelectionToMyParts } from '../state/mylib';
import { getState, setState, useApp, type SelItem } from '../state/store';
import { Field, ValueInput } from './controls';
import { Icon } from './icons';
import { SpecDetails, VerificationBadge } from './Library';
import { openSubmit } from './CommunitySubmit';

/** The single component a selection refers to (feature item or its bodies), if any. */
export function selectedComponent(items: SelItem[]): string | null {
  const ids = new Set<string>();
  for (const it of items) {
    if (it.kind === 'feature') {
      const f = componentFeature(it.id);
      if (f) ids.add(f.id);
      else return null;
    } else if (it.kind === 'body' || it.kind === 'face' || it.kind === 'edge' || it.kind === 'vertex') {
      const c = componentOfBody(it.body);
      if (!c) return null;
      ids.add(c.id);
    } else return null;
  }
  return ids.size === 1 ? [...ids][0] : null;
}

export function ComponentPanel({ id }: { id: string }) {
  const doc = useApp((s) => s.doc);
  const units = doc?.units ?? 'mm';
  const status = useApp((s) => s.regen?.status[id]);
  const transforming = useApp((s) => s.transforming);
  const f = componentFeature(id);
  if (!f) return null;
  const spec = f.spec;
  const pos = f.placement.pos;
  const rot = f.placement.rot;
  const setPos = (k: number, v: number) => setComponentPlacement(id, { pos: pos.map((x, i) => (i === k ? v : x)) as V3, rot: [...rot] as V3 });
  const setRot = (k: number, v: number) => setComponentPlacement(id, { pos: [...pos] as V3, rot: rot.map((x, i) => (i === k ? v : x)) as V3 });
  const lib = f.origin.kind === 'library' ? entry(`${f.origin.provider}:${f.origin.family}`) : null;
  const variant = f.origin.kind === 'library' ? (f.origin.variant ?? {}) : {};
  const asms = assemblies().filter((a) => a.id !== id);
  const isGroup = f.geometry.kind === 'group';
  const origin =
    f.origin.kind === 'file' ? `Imported from ${f.origin.fileName}` : f.origin.kind === 'design' ? `Design “${f.origin.name}” (${f.origin.source})` : f.origin.kind === 'clipboard' ? `Pasted from “${f.origin.fromName}”` : f.origin.kind === 'library' ? `Library · ${f.origin.provider === 'builtin' ? 'CADGOD' : f.origin.provider}` : 'Assembly';
  return (
    <div className="props comp-panel">
      <div className="ptitle">
        <Icon name={isGroup ? 'assembly' : 'component'} size={16} /> {f.name}
      </div>
      {!isGroup && (
        <div className="ld-badges">
          <VerificationBadge v={spec.verification} small />
          {spec.manufacturer && <span className="muted">{spec.manufacturer}</span>}
          {spec.mpn && <span className="mono muted">{spec.mpn}</span>}
        </div>
      )}
      <div className="muted small">{origin}</div>
      {status?.state === 'error' && <div className="msg err"><Icon name="error" size={15} /><div>{status.message}</div></div>}
      {status?.state === 'warning' && <div className="msg warn"><Icon name="warning" size={15} /><div>{status.message}</div></div>}
      {!isGroup && (
        <>
          <div className="spec-h">Placement</div>
          <div className="xyz">
            {(['X', 'Y', 'Z'] as const).map((a, k) => (
              <Field key={a} label={a}>
                <ValueInput value={pos[k]} kind="length" onCommit={(v) => setPos(k, v)} />
              </Field>
            ))}
          </div>
          <div className="xyz">
            {(['X', 'Y', 'Z'] as const).map((a, k) => (
              <Field key={a} label={`∠${a}`}>
                <ValueInput value={rot[k]} kind="angle" onCommit={(v) => setRot(k, v)} />
              </Field>
            ))}
          </div>
          <div className="btn-row wrap">
            <button className={`btn small${transforming === id ? ' primary' : ''}`} onClick={() => (transforming === id ? endTransform() : startTransform(id))} title="Drag arrows / rings on the part (T)">
              <Icon name="move" size={13} /> {transforming === id ? 'Done' : 'Move / Rotate'}
            </button>
            <button className="btn small" onClick={() => repositionComponent(id)} title="Pick a new spot in the viewport">
              <Icon name="place" size={13} /> Reposition
            </button>
            {(['x', 'y', 'z'] as const).map((a) => (
              <button key={a} className="btn small" onClick={() => rotateComponent(id, a)} title={`Rotate 90° about ${a.toUpperCase()}`}>
                ⟳ {a.toUpperCase()}
              </button>
            ))}
          </div>
          <div className="muted small">Mate it to other parts with Joint (J) — faces, holes and shafts snap together.</div>
        </>
      )}
      <Field label="Assembly">
        <select className="vinput" value={f.parent ?? ''} onChange={(e) => setComponentParent(id, e.target.value || null)}>
          <option value="">Top level</option>
          {asms.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
      </Field>
      {lib && (lib.family.params ?? []).length > 0 && (
        <>
          <div className="spec-h">Variant</div>
          <div className="ld-params">
            {lib.family.params!.map((p) => (
              <label key={p.key}>
                {p.label}
                <select value={String(variant[p.key] ?? p.default)} onChange={(e) => setComponentVariant(id, { [p.key]: p.options.find((o) => String(o) === e.target.value) ?? e.target.value })}>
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
        </>
      )}
      {!isGroup && <SpecDetails spec={spec} units={units} compact />}
      <div className="btn-row wrap" style={{ marginTop: 8 }}>
        <button
          className="btn small"
          onClick={() => {
            setState({ selection: [{ kind: 'feature', id }, ...((getState().regen?.bodies ?? []).filter((b) => b.comp?.split(':')[0] === id).map((b) => ({ kind: 'body' as const, body: b.id })))] });
            void copySelection();
          }}
        >
          <Icon name="copy" size={13} /> Copy
        </button>
        {!isGroup && (
          <button className="btn small" onClick={() => void saveSelectionToMyParts()}>
            <Icon name="star" size={13} /> Save to My parts
          </button>
        )}
        {!isGroup && f.origin.kind !== 'library' && f.geometry.kind !== 'design' && (
          <button className="btn small" onClick={openSubmit} title="Share with the community (reviewed before listing)">
            <Icon name="globe" size={13} /> Share…
          </button>
        )}
        <button className="btn small" onClick={() => setState({ dialog: 'bom' })}>
          <Icon name="bom" size={13} /> BOM
        </button>
        <button className="btn small danger" onClick={() => deleteFeature(id)}>
          <Icon name="trash" size={13} /> Delete
        </button>
      </div>
    </div>
  );
}
