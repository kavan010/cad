import { useRef, useState } from 'react';
import { activeCount } from '../doc/types';
import { editFeature } from '../state/feature';
import { moveFeature, select, setMarker } from '../state/model';
import { selKey, setState, useApp } from '../state/store';
import { FEATURE_ICONS, Icon } from './icons';
import { featureMenu } from './menus';

export function Timeline() {
  const doc = useApp((s) => s.doc);
  const status = useApp((s) => s.regen?.status);
  const selection = useApp((s) => s.selection);
  const editing = useApp((s) => s.sketch?.id ?? (s.feature?.mode === 'edit' ? s.feature.draft.id : null));
  const [drag, setDrag] = useState<{ id: string; over: number | null } | null>(null);
  const [markerDrag, setMarkerDrag] = useState<number | null>(null);
  const track = useRef<HTMLDivElement>(null);
  if (!doc) return <div className="timeline" />;
  const n = doc.features.length;
  const marker = markerDrag ?? activeCount(doc);
  const selKeys = new Set(selection.map(selKey));

  const markerFromX = (clientX: number) => {
    const items = [...(track.current?.querySelectorAll<HTMLElement>('.tl-item') ?? [])];
    let idx = 0;
    for (let i = 0; i < items.length; i++) {
      const r = items[i].getBoundingClientRect();
      if (clientX > r.left + r.width / 2) idx = i + 1;
    }
    return idx;
  };

  const startMarkerDrag = (e: React.PointerEvent) => {
    e.preventDefault();
    const move = (ev: PointerEvent) => setMarkerDrag(markerFromX(ev.clientX));
    const up = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      setMarkerDrag(null);
      setMarker(markerFromX(ev.clientX));
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const items: React.ReactNode[] = [];
  doc.features.forEach((f, i) => {
    if (i === marker) items.push(<div key="marker" className="tl-marker" onPointerDown={startMarkerDrag} title="Drag to roll back the history" />);
    const st = status?.[f.id];
    const inactive = i >= marker;
    const cls = [
      'tl-item',
      inactive ? 'inactive' : '',
      f.suppressed ? 'suppressed' : '',
      st?.state === 'error' ? 'error' : st?.state === 'warning' ? 'warning' : '',
      selKeys.has(`feature:${f.id}`) || selKeys.has(`sketch:${f.id}`) ? 'sel' : '',
      editing === f.id ? 'editing' : '',
      drag?.over === i ? 'dragover-left' : '',
    ].join(' ');
    items.push(
      <div
        key={f.id}
        className={cls}
        draggable
        title={`${f.name}${st?.message ? ` — ${st.message}` : ''}${st?.ms !== undefined ? ` (${st.ms.toFixed(1)} ms)` : ''}\nDouble-click to edit`}
        onClick={(e) => select(f.type === 'sketch' ? { kind: 'sketch', sketch: f.id } : { kind: 'feature', id: f.id }, e.shiftKey || e.ctrlKey ? 'toggle' : 'replace')}
        onDoubleClick={() => editFeature(f.id)}
        onContextMenu={(e) => {
          e.preventDefault();
          setState({ contextMenu: { x: e.clientX, y: e.clientY, items: featureMenu(f.id) } });
        }}
        onDragStart={(e) => {
          e.dataTransfer.effectAllowed = 'move';
          setDrag({ id: f.id, over: null });
        }}
        onDragOver={(e) => {
          if (!drag) return;
          e.preventDefault();
          const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
          const over = e.clientX < r.left + r.width / 2 ? i : i + 1;
          if (over !== drag.over) setDrag({ ...drag, over });
        }}
        onDrop={(e) => {
          e.preventDefault();
          if (drag && drag.over !== null) moveFeature(drag.id, drag.over);
          setDrag(null);
        }}
        onDragEnd={() => setDrag(null)}
      >
        <Icon name={FEATURE_ICONS[f.type]} size={17} />
        <span className="tname">{f.name}</span>
        {(st?.state === 'error' || st?.state === 'warning') && <span className={`badge ${st.state}`} />}
      </div>,
    );
  });
  if (marker >= n) items.push(<div key="marker" className="tl-marker" onPointerDown={startMarkerDrag} title="Drag to roll back the history" />);

  return (
    <div className="timeline">
      <div className="tl-controls">
        <button className="icon-btn" title="Roll to start" disabled={!n || marker === 0} onClick={() => setMarker(0)}>
          <Icon name="skipBack" size={15} />
        </button>
        <button className="icon-btn" title="Step back" disabled={!n || marker === 0} onClick={() => setMarker(marker - 1)}>
          <Icon name="stepBack" size={15} />
        </button>
        <button className="icon-btn" title="Step forward" disabled={!n || marker >= n} onClick={() => setMarker(marker + 1)}>
          <Icon name="stepFwd" size={15} />
        </button>
        <button className="icon-btn" title="Roll to end" disabled={!n || marker >= n} onClick={() => setMarker(null)}>
          <Icon name="skipFwd" size={15} />
        </button>
      </div>
      <div className="tl-track" ref={track} onDragOver={(e) => drag && e.preventDefault()}>
        {n ? items : <span className="tl-empty">The feature history appears here. Every feature stays editable — double-click to change it.</span>}
      </div>
    </div>
  );
}
