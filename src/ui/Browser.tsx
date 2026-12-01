import { useState, type ReactNode } from 'react';
import { FEATURE_LABELS, type Feature } from '../doc/types';
import { editFeature, featurePick, featureWants } from '../state/feature';
import { measurePick } from '../state/measure';
import { renameBody, renameFeature, select, setBodyHidden, setOriginVisible, setPlaneVisible, setSketchVisible } from '../state/model';
import { getState, selKey, setState, useApp, type SelItem } from '../state/store';
import { FEATURE_ICONS, Icon } from './icons';
import { bodyMenu, featureMenu, planeMenu } from './menus';
import { ComponentTree } from './ComponentTree';

function Row({
  depth,
  icon,
  label,
  dim,
  open,
  onToggle,
  selected,
  onClick,
  onDouble,
  onContext,
  trailing,
  renaming,
  onRename,
}: {
  depth: number;
  icon?: ReactNode;
  label: string;
  dim?: boolean;
  open?: boolean;
  onToggle?: () => void;
  selected?: boolean;
  onClick?: (e: React.MouseEvent) => void;
  onDouble?: () => void;
  onContext?: (e: React.MouseEvent) => void;
  trailing?: ReactNode;
  renaming?: boolean;
  onRename?: (v: string) => void;
}) {
  const [text, setText] = useState(label);
  return (
    <div
      className={`trow${selected ? ' sel' : ''}`}
      style={{ paddingLeft: 6 + depth * 14 }}
      onClick={onClick}
      onDoubleClick={onDouble}
      onContextMenu={(e) => {
        e.preventDefault();
        onContext?.(e);
      }}
    >
      <span
        className="twist"
        onClick={(e) => {
          e.stopPropagation();
          onToggle?.();
        }}
      >
        {onToggle ? <Icon name={open ? 'chevronDown' : 'chevronRight'} size={12} /> : null}
      </span>
      {icon}
      {renaming ? (
        <input
          className="rename"
          autoFocus
          value={text}
          onChange={(e) => setText(e.target.value)}
          onFocus={(e) => e.currentTarget.select()}
          onBlur={() => {
            onRename?.(text);
            setState({ renaming: null });
          }}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
            if (e.key === 'Escape') {
              setText(label);
              setState({ renaming: null });
            }
          }}
          onClick={(e) => e.stopPropagation()}
        />
      ) : (
        <span className={`tlabel${dim ? ' dim' : ''}`}>{label}</span>
      )}
      {trailing}
    </div>
  );
}

function Eye({ on, onToggle }: { on: boolean; onToggle: () => void }) {
  return (
    <button
      className={`eye${on ? '' : ' off'}`}
      title={on ? 'Hide' : 'Show'}
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
    >
      <Icon name={on ? 'eye' : 'eyeOff'} size={14} />
    </button>
  );
}

function sketchState(id: string): 'ok' | 'free' | 'err' | 'warn' {
  const s = getState();
  const st = s.regen?.status[id];
  if (st?.state === 'error') return 'err';
  const r = s.regen?.sketches[id];
  if (!r) return 'free';
  if (!r.ok || r.broken.length) return 'warn';
  return r.dof === 0 ? 'ok' : 'free';
}

export function Browser() {
  const doc = useApp((s) => s.doc);
  const regen = useApp((s) => s.regen);
  const selection = useApp((s) => s.selection);
  const renaming = useApp((s) => s.renaming);
  const editing = useApp((s) => s.sketch?.id ?? s.feature?.draft.id ?? null);
  const [open, setOpen] = useState<Record<string, boolean>>({ origin: false, bodies: true, sketches: true, planes: true, features: false });
  if (!doc) return null;
  const isSel = (it: SelItem) => selection.some((x) => selKey(x) === selKey(it));
  const pick = (it: SelItem, e: React.MouseEvent) => {
    // while a feature is open, browser items feed its active input (Fusion behaviour)
    if (getState().mode.kind === 'measure') {
      if (it.kind === 'body') measurePick(it);
      return;
    }
    const fs = getState().feature;
    if (fs && it.kind !== 'feature') {
      const w = featureWants(fs);
      const ok = (it.kind === 'sketch' && w.has('sketch')) || (it.kind === 'body' && w.has('body')) || (it.kind === 'plane' && w.has('plane'));
      if (ok) featurePick(it, true);
      return;
    }
    select(it, e.shiftKey || e.ctrlKey || e.metaKey ? 'toggle' : 'replace');
  };
  const toggle = (k: string) => setOpen({ ...open, [k]: !open[k] });
  const sketches = doc.features.filter((f) => f.type === 'sketch');
  const planes = doc.features.filter((f) => f.type === 'plane');
  const others = doc.features.filter((f) => f.type !== 'sketch' && f.type !== 'plane' && f.type !== 'component');
  const inactive = (f: Feature) => {
    const st = regen?.status[f.id]?.state;
    return st === 'inactive' || st === 'suppressed';
  };
  const ctx = (items: ReturnType<typeof bodyMenu>, e: React.MouseEvent) => setState({ contextMenu: { x: e.clientX, y: e.clientY, items } });
  const bodies = (regen?.bodies ?? []).filter((b) => !b.comp);
  return (
    <>
      <div className="panel-head">
        <Icon name="layers" size={14} />
        <span className="grow">Browser</span>
      </div>
      <div className="panel-body tree">
        <Row depth={0} icon={<Icon name="file" size={15} />} label={`${doc.name}`} trailing={<span className="count">{doc.units}</span>} onDouble={() => setState({ renaming: 'doc' })} />
        <Row
          depth={1}
          icon={<Icon name="origin" size={15} />}
          label="Origin"
          open={open.origin}
          onToggle={() => toggle('origin')}
          trailing={<Eye on={doc.originVisible} onToggle={() => setOriginVisible(!doc.originVisible)} />}
        />
        {open.origin &&
          (['XY', 'XZ', 'YZ'] as const).map((p) => (
            <Row
              key={p}
              depth={2}
              icon={<Icon name="plane" size={14} />}
              label={`${p} plane${p === 'XY' ? ' (Top)' : p === 'XZ' ? ' (Front)' : ' (Right)'}`}
              selected={isSel({ kind: 'plane', plane: p })}
              onClick={(e) => pick({ kind: 'plane', plane: p }, e)}
              onContext={(e) => ctx(planeMenu(p), e)}
            />
          ))}
        <ComponentTree depth={1} />
        <Row depth={1} icon={<Icon name="bodies" size={15} />} label="Bodies" open={open.bodies} onToggle={() => toggle('bodies')} trailing={<span className="count">{bodies.length}</span>} />
        {open.bodies &&
          bodies.map((b) => (
            <Row
              key={b.id}
              depth={2}
              icon={<span className="swatch" style={{ background: b.color ?? (getState().prefs.theme === 'dark' ? '#a9b0ba' : '#bfc5cd') }} />}
              label={b.name}
              dim={b.hidden}
              selected={isSel({ kind: 'body', body: b.id })}
              onClick={(e) => pick({ kind: 'body', body: b.id }, e)}
              onDouble={() => setState({ renaming: `body:${b.id}` })}
              onContext={(e) => ctx(bodyMenu(b.id), e)}
              renaming={renaming === `body:${b.id}`}
              onRename={(v) => renameBody(b.id, v)}
              trailing={<Eye on={!b.hidden} onToggle={() => setBodyHidden(b.id, !b.hidden)} />}
            />
          ))}
        {open.bodies && !bodies.length && <Row depth={2} label="No bodies yet" dim />}
        <Row depth={1} icon={<Icon name="sketch" size={15} />} label="Sketches" open={open.sketches} onToggle={() => toggle('sketches')} trailing={<span className="count">{sketches.length}</span>} />
        {open.sketches &&
          sketches.map((f) => {
            if (f.type !== 'sketch') return null;
            const st = sketchState(f.id);
            return (
              <Row
                key={f.id}
                depth={2}
                icon={<span className={`status-dot ${st}`} title={st === 'ok' ? 'Fully constrained' : st === 'free' ? 'Under-constrained' : st === 'err' ? 'Error' : 'Warning'} />}
                label={f.name}
                dim={inactive(f)}
                selected={isSel({ kind: 'sketch', sketch: f.id }) || editing === f.id}
                onClick={(e) => pick({ kind: 'sketch', sketch: f.id }, e)}
                onDouble={() => editFeature(f.id)}
                onContext={(e) => ctx(featureMenu(f.id), e)}
                renaming={renaming === `feature:${f.id}`}
                onRename={(v) => renameFeature(f.id, v)}
                trailing={<Eye on={f.visible} onToggle={() => setSketchVisible(f.id, !f.visible)} />}
              />
            );
          })}
        {planes.length > 0 && <Row depth={1} icon={<Icon name="offsetPlane" size={15} />} label="Construction" open={open.planes} onToggle={() => toggle('planes')} trailing={<span className="count">{planes.length}</span>} />}
        {open.planes &&
          planes.map(
            (f) =>
              f.type === 'plane' && (
                <Row
                  key={f.id}
                  depth={2}
                  icon={<Icon name="plane" size={14} />}
                  label={f.name}
                  dim={inactive(f)}
                  selected={isSel({ kind: 'plane', plane: f.id }) || editing === f.id}
                  onClick={(e) => pick({ kind: 'plane', plane: f.id }, e)}
                  onDouble={() => editFeature(f.id)}
                  onContext={(e) => ctx(featureMenu(f.id), e)}
                  renaming={renaming === `feature:${f.id}`}
                  onRename={(v) => renameFeature(f.id, v)}
                  trailing={<Eye on={f.visible} onToggle={() => setPlaneVisible(f.id, !f.visible)} />}
                />
              ),
          )}
        <Row depth={1} icon={<Icon name="history" size={15} />} label="Features" open={open.features} onToggle={() => toggle('features')} trailing={<span className="count">{others.length}</span>} />
        {open.features &&
          others.map((f) => {
            const st = regen?.status[f.id]?.state;
            return (
              <Row
                key={f.id}
                depth={2}
                icon={<Icon name={FEATURE_ICONS[f.type]} size={14} style={{ color: st === 'error' ? 'var(--err)' : undefined }} />}
                label={`${f.name}`}
                dim={inactive(f)}
                selected={isSel({ kind: 'feature', id: f.id }) || editing === f.id}
                onClick={(e) => pick({ kind: 'feature', id: f.id }, e)}
                onDouble={() => editFeature(f.id)}
                onContext={(e) => ctx(featureMenu(f.id), e)}
                renaming={renaming === `feature:${f.id}`}
                onRename={(v) => renameFeature(f.id, v)}
                trailing={<span className="count">{FEATURE_LABELS[f.type]}</span>}
              />
            );
          })}
      </div>
    </>
  );
}
