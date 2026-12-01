import { useEffect, useMemo, useState } from 'react';
import type { Draft } from 'immer';
import { formatArea, formatAngle, formatLength, formatVolume, type LengthUnit } from '../core/units';
import {
  FEATURE_LABELS,
  type AxisRef,
  type BooleanOp,
  type ChamferFeature,
  type CombineFeature,
  type ExtrudeFeature,
  type Feature,
  type FilletFeature,
  type HoleFeature,
  type JointFeature,
  type JointSnap,
  type MoveFeature,
  type LoftFeature,
  type MirrorFeature,
  type PatternFeature,
  type PlaneFeature,
  type PlaneRef,
  type PressPullFeature,
  type RevolveFeature,
  type ShellFeature,
  type SweepFeature,
} from '../doc/types';
import { cancelFeature, draftStatus, editFeature, okFeature, pointSketches, setFeatureInput, startFeature, beginCreateSketch, updateDraft } from '../state/feature';
import { deleteFeature, renameBody, renameFeature, setBodyColor, setBodyHidden, setBodyMaterial, setUnits, suppressFeature } from '../state/model';
import { formatMass, massOf, materialById, MATERIALS } from '../doc/materials';
import { arrangementOf } from '../state/regions';
import { constraintName, finishSketch, sketchCommit, sketchData, setSketchSelection, toggleDimensionDriving } from '../state/sketch';
import { getState, setPrefs, useApp, type SelItem } from '../state/store';
import { clearMeasure, exitMeasure } from '../state/measure';
import { closeInterference, runInterference } from '../state/analysis';
import type { V3 } from '../core/math';
import { measureDimension, sketchAccess } from '../sketch/solver';
import { isDimension, REFERENCE_IDS, type SketchData } from '../sketch/types';
import { pointPos } from '../sketch/edit';
import { dimText } from '../viewport/sketchItems';
import { Field, Message, Segmented, TextInput, Toggle, ValueInput } from './controls';
import { FEATURE_ICONS, Icon } from './icons';
import { BODY_COLORS } from './menus';
import { viewport } from './viewportRef';
import { ComponentPanel, selectedComponent } from './ComponentPanel';

// ---------------------------------------------------------------------------

function StatusMessage() {
  const st = useApp(() => draftStatus());
  const busy = useApp((s) => s.regenBusy);
  if (!st) return busy ? <Message kind="info">Computing preview…</Message> : null;
  if (st.state === 'error') return <Message kind="err">{st.message}</Message>;
  if (st.state === 'warning') return <Message kind="warn">{st.message}</Message>;
  return null;
}

function Picker({ label, count, active, onActivate, onClear, empty }: { label: string; count: number; active: boolean; onActivate: () => void; onClear: () => void; empty: string }) {
  return (
    <Field label={label}>
      <div className={`picker${active ? ' active' : ''}`} onClick={onActivate}>
        <Icon name="select" size={14} />
        <span className="grow">{count ? `${count} selected` : empty}</span>
        {count > 0 && (
          <button
            className="icon-btn"
            style={{ width: 20, height: 20 }}
            title="Clear"
            onClick={(e) => {
              e.stopPropagation();
              onClear();
            }}
          >
            <Icon name="close" size={12} />
          </button>
        )}
      </div>
    </Field>
  );
}

function OkCancel() {
  const mode = useApp((s) => s.feature?.mode);
  return (
    <div className="btn-row" style={{ marginTop: 4 }}>
      <button className="btn" onClick={cancelFeature}>
        Cancel
      </button>
      <button className="btn primary" onClick={() => okFeature()}>
        <Icon name="check" size={15} />
        {mode === 'edit' ? 'Update' : 'OK'}
      </button>
    </div>
  );
}

const upd = <T extends Feature>(fn: (d: Draft<T>) => void) => updateDraft((d) => fn(d as Draft<T>));

function ExtrudeEditor({ d, input }: { d: ExtrudeFeature; input: string | null }) {
  const bodies = useApp((s) => s.regen?.bodies.length ?? 0);
  return (
    <>
      <Picker
        label="Profiles"
        count={d.profiles.length + (d.faces?.length ?? 0)}
        active={input === 'profiles'}
        onActivate={() => setFeatureInput('profiles')}
        onClear={() => upd<ExtrudeFeature>((x) => void ((x.profiles = []), (x.faces = [])))}
        empty="Select profiles or faces"
      />
      <Field label="Direction">
        <Segmented
          value={d.side}
          options={[
            { value: 'one', label: 'One side' },
            { value: 'symmetric', label: 'Symmetric' },
            { value: 'two', label: 'Two sides' },
          ]}
          onChange={(v) => upd<ExtrudeFeature>((x) => void (x.side = v))}
        />
      </Field>
      <Field label="Extent">
        <Segmented
          value={d.extent}
          options={[
            { value: 'distance', label: 'Distance' },
            { value: 'all', label: 'Through all' },
          ]}
          onChange={(v) => upd<ExtrudeFeature>((x) => void (x.extent = v))}
        />
      </Field>
      {d.extent === 'distance' && d.side !== 'two' && (
        <Field label={d.side === 'symmetric' ? 'Total length' : 'Distance'}>
          <div style={{ display: 'flex', gap: 4 }}>
            <ValueInput value={d.side === 'symmetric' ? Math.abs(d.distance) : d.distance} kind="length" allowNegative={d.side === 'one'} onCommit={(v) => upd<ExtrudeFeature>((x) => void (x.distance = v))} />
            {d.side === 'one' && (
              <button className="icon-btn" title="Flip direction" onClick={() => upd<ExtrudeFeature>((x) => void (x.distance = -x.distance))}>
                <Icon name="redo" size={15} />
              </button>
            )}
          </div>
        </Field>
      )}
      {d.extent === 'distance' && d.side === 'two' && (
        <>
          <Field label="Side 1">
            <ValueInput value={d.distance} kind="length" onCommit={(v) => upd<ExtrudeFeature>((x) => void (x.distance = v))} />
          </Field>
          <Field label="Side 2">
            <ValueInput value={d.distance2} kind="length" onCommit={(v) => upd<ExtrudeFeature>((x) => void (x.distance2 = v))} />
          </Field>
        </>
      )}
      {d.extent === 'all' && d.side === 'one' && (
        <Field label="Direction">
          <button className="btn small" onClick={() => upd<ExtrudeFeature>((x) => void (x.distance = -(x.distance || 1)))}>
            <Icon name="redo" size={13} /> Flip ({d.distance < 0 ? 'reversed' : 'normal'})
          </button>
        </Field>
      )}
      <Field label="Operation">
        <Segmented
          className="op"
          value={d.op}
          options={[
            { value: 'new', label: 'New' },
            { value: 'join', label: 'Join', cls: 'join' },
            { value: 'cut', label: 'Cut', cls: 'cut' },
            { value: 'intersect', label: 'Intersect' },
          ]}
          onChange={(v) => upd<ExtrudeFeature>((x) => void (x.op = v))}
        />
      </Field>
      {d.op !== 'new' && bodies > 0 && (
        <Field label="Bodies">
          <div className={`picker${input === 'targets' ? ' active' : ''}`} onClick={() => setFeatureInput(input === 'targets' ? 'profiles' : 'targets')}>
            <Icon name="body" size={14} />
            <span className="grow">{d.targets ? `${d.targets.length} selected` : 'Automatic'}</span>
            {d.targets && (
              <button
                className="btn small ghost"
                onClick={(e) => {
                  e.stopPropagation();
                  upd<ExtrudeFeature>((x) => void (x.targets = null));
                  setFeatureInput('profiles');
                }}
              >
                Auto
              </button>
            )}
          </div>
        </Field>
      )}
    </>
  );
}

function EdgesEditor({ d, input, chamfer }: { d: FilletFeature | ChamferFeature; input: string | null; chamfer: boolean }) {
  return (
    <>
      <Picker label="Edges" count={d.edges.length} active={input === 'edges'} onActivate={() => setFeatureInput('edges')} onClear={() => upd<FilletFeature>((x) => void (x.edges = []))} empty="Select edges or faces" />
      {!chamfer && (
        <Field label="Radius">
          <ValueInput value={(d as FilletFeature).radius} kind="length" allowNegative={false} min={1e-4} onCommit={(v) => upd<FilletFeature>((x) => void (x.radius = v))} />
        </Field>
      )}
      {chamfer && (
        <>
          <Field label="Type">
            <Segmented
              value={(d as ChamferFeature).mode}
              options={[
                { value: 'equal', label: 'Equal distance' },
                { value: 'two', label: 'Two distances' },
              ]}
              onChange={(v) => upd<ChamferFeature>((x) => void (x.mode = v))}
            />
          </Field>
          <Field label={(d as ChamferFeature).mode === 'two' ? 'Distance 1' : 'Distance'}>
            <ValueInput value={(d as ChamferFeature).distance} kind="length" allowNegative={false} min={1e-4} onCommit={(v) => upd<ChamferFeature>((x) => void (x.distance = v))} />
          </Field>
          {(d as ChamferFeature).mode === 'two' && (
            <>
              <Field label="Distance 2">
                <ValueInput value={(d as ChamferFeature).distance2} kind="length" allowNegative={false} min={1e-4} onCommit={(v) => upd<ChamferFeature>((x) => void (x.distance2 = v))} />
              </Field>
              <Field label="">
                <Toggle label="Flip sides" checked={(d as ChamferFeature).flip} onChange={(v) => upd<ChamferFeature>((x) => void (x.flip = v))} />
              </Field>
            </>
          )}
        </>
      )}
      <Field label="">
        <Toggle label="Tangent chain" checked={d.tangentChain} onChange={(v) => upd<FilletFeature>((x) => void (x.tangentChain = v))} />
      </Field>
    </>
  );
}

function CombineEditor({ d, input }: { d: CombineFeature; input: string | null }) {
  const bodies = useApp((s) => s.regen?.bodies);
  const name = (id: string | null) => bodies?.find((b) => b.id === id)?.name ?? '';
  return (
    <>
      <Field label="Target body">
        <div className={`picker${input === 'target' ? ' active' : ''}`} onClick={() => setFeatureInput('target')}>
          <Icon name="body" size={14} />
          <span className="grow">{d.target ? name(d.target) || 'Missing body' : 'Select a body'}</span>
        </div>
      </Field>
      <Picker label="Tool bodies" count={d.tools.length} active={input === 'tools'} onActivate={() => setFeatureInput('tools')} onClear={() => upd<CombineFeature>((x) => void (x.tools = []))} empty="Select bodies" />
      <Field label="Operation">
        <Segmented
          className="op"
          value={d.op}
          options={[
            { value: 'join', label: 'Join', cls: 'join' },
            { value: 'cut', label: 'Cut', cls: 'cut' },
            { value: 'intersect', label: 'Intersect' },
          ]}
          onChange={(v) => upd<CombineFeature>((x) => void (x.op = v))}
        />
      </Field>
      <Field label="">
        <Toggle label="Keep tool bodies" checked={d.keepTools} onChange={(v) => upd<CombineFeature>((x) => void (x.keepTools = v))} />
      </Field>
    </>
  );
}

function PlaneEditor({ d, input }: { d: PlaneFeature; input: string | null }) {
  const ref = d.ref.kind === 'origin' ? `${d.ref.plane} plane` : d.ref.kind === 'face' ? 'Planar face' : 'Construction plane';
  return (
    <>
      <Field label="Reference">
        <div className={`picker${input === 'ref' ? ' active' : ''}`} onClick={() => setFeatureInput('ref')}>
          <Icon name="plane" size={14} />
          <span className="grow">{ref}</span>
        </div>
      </Field>
      <Field label="Offset">
        <div style={{ display: 'flex', gap: 4 }}>
          <ValueInput value={d.offset} kind="length" onCommit={(v) => upd<PlaneFeature>((x) => void (x.offset = v))} />
          <button className="icon-btn" title="Flip" onClick={() => upd<PlaneFeature>((x) => void (x.offset = -x.offset))}>
            <Icon name="redo" size={15} />
          </button>
        </div>
      </Field>
    </>
  );
}

// ---------- shared pieces for Phase 2 editors ----------

function OpField({ value, onChange }: { value: BooleanOp; onChange: (v: BooleanOp) => void }) {
  return (
    <Field label="Operation">
      <Segmented
        className="op"
        value={value}
        options={[
          { value: 'new', label: 'New' },
          { value: 'join', label: 'Join', cls: 'join' },
          { value: 'cut', label: 'Cut', cls: 'cut' },
          { value: 'intersect', label: 'Intersect' },
        ]}
        onChange={onChange}
      />
    </Field>
  );
}

function featureName(id: string) {
  return getState().doc?.features.find((f) => f.id === id)?.name ?? 'missing';
}

function axisLabel(a: AxisRef | null): string {
  if (!a) return 'Select an axis';
  if (a.kind === 'world') return `${a.axis} axis`;
  if (a.kind === 'sketchLine') return `Line in ${featureName(a.sketch)}`;
  return 'Edge';
}

function planeLabel(p: PlaneRef | null): string {
  if (!p) return 'Select a plane or planar face';
  if (p.kind === 'origin') return `${p.plane} plane`;
  if (p.kind === 'face') return 'Planar face';
  return featureName(p.id);
}

function AxisField({ label, value, active, onActivate, onWorld }: { label: string; value: AxisRef | null; active: boolean; onActivate: () => void; onWorld: (a: 'X' | 'Y' | 'Z') => void }) {
  return (
    <Field label={label}>
      <div className={`picker${active ? ' active' : ''}`} onClick={onActivate}>
        <Icon name="axis" size={14} />
        <span className="grow ellipsis">{axisLabel(value)}</span>
        {(['X', 'Y', 'Z'] as const).map((k) => (
          <button
            key={k}
            className={`btn small ghost axis-btn${value?.kind === 'world' && value.axis === k ? ' on' : ''}`}
            title={`World ${k} axis`}
            onClick={(e) => {
              e.stopPropagation();
              onWorld(k);
            }}
          >
            {k}
          </button>
        ))}
      </div>
    </Field>
  );
}

function BodiesField({ ids, active, onActivate, onClear }: { ids: string[]; active: boolean; onActivate: () => void; onClear: () => void }) {
  const bodies = useApp((s) => s.regen?.bodies);
  const names = ids.map((id) => bodies?.find((b) => b.id === id)?.name ?? 'missing');
  return (
    <Field label="Bodies">
      <div className={`picker${active ? ' active' : ''}`} onClick={onActivate}>
        <Icon name="body" size={14} />
        <span className="grow">{ids.length ? (ids.length <= 2 ? names.join(', ') : `${ids.length} bodies`) : 'Select bodies'}</span>
        {ids.length > 0 && (
          <button
            className="icon-btn"
            style={{ width: 20, height: 20 }}
            title="Clear"
            onClick={(e) => {
              e.stopPropagation();
              onClear();
            }}
          >
            <Icon name="close" size={12} />
          </button>
        )}
      </div>
    </Field>
  );
}

// ---------- revolve / loft / sweep ----------

function RevolveEditor({ d, input }: { d: RevolveFeature; input: string | null }) {
  return (
    <>
      <Picker label="Profiles" count={d.profiles.length} active={input === 'profiles'} onActivate={() => setFeatureInput('profiles')} onClear={() => upd<RevolveFeature>((x) => void (x.profiles = []))} empty="Select profiles" />
      <AxisField label="Axis" value={d.axis} active={input === 'axis'} onActivate={() => setFeatureInput('axis')} onWorld={(k) => upd<RevolveFeature>((x) => void (x.axis = { kind: 'world', axis: k }))} />
      <Field label="Angle">
        <div style={{ display: 'flex', gap: 4 }}>
          <ValueInput value={d.angle} kind="angle" onCommit={(v) => upd<RevolveFeature>((x) => void (x.angle = Math.max(-2 * Math.PI, Math.min(2 * Math.PI, v))))} />
          <button className="icon-btn" title="Flip direction" onClick={() => upd<RevolveFeature>((x) => void (x.angle = -x.angle))}>
            <Icon name="redo" size={15} />
          </button>
          <button className="btn small" title="Full revolution" onClick={() => upd<RevolveFeature>((x) => void (x.angle = 2 * Math.PI))}>
            360°
          </button>
        </div>
      </Field>
      <OpField value={d.op} onChange={(v) => upd<RevolveFeature>((x) => void (x.op = v))} />
    </>
  );
}

function LoftEditor({ d, input }: { d: LoftFeature; input: string | null }) {
  return (
    <>
      <Field label="Sections">
        <div className={`picker${input === 'profiles' ? ' active' : ''}`} onClick={() => setFeatureInput('profiles')} style={{ flexDirection: 'column', alignItems: 'stretch', gap: 2 }}>
          {d.profiles.length === 0 && <span>Select profiles in order (one per sketch)</span>}
          {d.profiles.map((p, i) => (
            <div key={p.sketch + i} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ color: 'var(--text-3)', width: 14 }}>{i + 1}</span>
              <span className="grow">{featureName(p.sketch)}</span>
              <button
                className="icon-btn"
                style={{ width: 18, height: 18 }}
                title="Remove"
                onClick={(e) => {
                  e.stopPropagation();
                  upd<LoftFeature>((x) => void x.profiles.splice(i, 1));
                }}
              >
                <Icon name="close" size={11} />
              </button>
            </div>
          ))}
        </div>
      </Field>
      <Field label="">
        <Toggle label="Straight (ruled) sections" checked={d.ruled} onChange={(v) => upd<LoftFeature>((x) => void (x.ruled = v))} />
      </Field>
      <OpField value={d.op} onChange={(v) => upd<LoftFeature>((x) => void (x.op = v))} />
    </>
  );
}

function SweepEditor({ d, input }: { d: SweepFeature; input: string | null }) {
  const features = useApp((s) => s.doc?.features);
  const sketches = useMemo(() => (features ?? []).filter((f) => f.type === 'sketch'), [features]);
  return (
    <>
      <Picker label="Profile" count={d.profiles.length} active={input === 'profiles'} onActivate={() => setFeatureInput('profiles')} onClear={() => upd<SweepFeature>((x) => void (x.profiles = []))} empty="Select a profile" />
      <Field label="Path">
        <div style={{ display: 'flex', gap: 4 }}>
          <div className={`picker${input === 'path' ? ' active' : ''}`} style={{ flex: 1 }} onClick={() => setFeatureInput('path')}>
            <Icon name="sketch" size={14} />
            <span className="grow">{d.path ? featureName(d.path) : 'Select a path sketch'}</span>
          </div>
          <select className="vinput" style={{ width: 28 }} value="" title="Choose a sketch" onChange={(e) => e.target.value && upd<SweepFeature>((x) => void (x.path = e.target.value))}>
            <option value="" />
            {sketches
              .filter((f) => !d.profiles.some((p) => p.sketch === f.id))
              .map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
          </select>
        </div>
      </Field>
      <OpField value={d.op} onChange={(v) => upd<SweepFeature>((x) => void (x.op = v))} />
    </>
  );
}

// ---------- hole ----------

function HoleEditor({ d }: { d: HoleFeature }) {
  const features = useApp((s) => s.doc?.features);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const cands = useMemo(() => pointSketches(), [features]);
  return (
    <>
      <Field label="Placement">
        <select className="vinput" value={d.sketch ?? ''} onChange={(e) => upd<HoleFeature>((x) => void (x.sketch = e.target.value || null))}>
          {!d.sketch && <option value="">Select a sketch with points</option>}
          {d.sketch && !cands.some((c) => c.id === d.sketch) && <option value={d.sketch}>{featureName(d.sketch)} (no points)</option>}
          {cands.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name} · {c.count} point{c.count === 1 ? '' : 's'}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Type">
        <select className="vinput" value={d.kind} onChange={(e) => upd<HoleFeature>((x) => void (x.kind = e.target.value as HoleFeature['kind']))}>
          <option value="simple">Simple</option>
          <option value="counterbore">Counterbore</option>
          <option value="countersink">Countersink</option>
        </select>
      </Field>
      <Field label="Diameter">
        <ValueInput value={d.diameter} kind="length" allowNegative={false} min={1e-3} onCommit={(v) => upd<HoleFeature>((x) => void (x.diameter = v))} />
      </Field>
      {d.kind === 'counterbore' && (
        <>
          <Field label="CB diameter">
            <ValueInput value={d.cbDiameter} kind="length" allowNegative={false} min={1e-3} onCommit={(v) => upd<HoleFeature>((x) => void (x.cbDiameter = v))} />
          </Field>
          <Field label="CB depth">
            <ValueInput value={d.cbDepth} kind="length" allowNegative={false} min={1e-3} onCommit={(v) => upd<HoleFeature>((x) => void (x.cbDepth = v))} />
          </Field>
        </>
      )}
      {d.kind === 'countersink' && (
        <>
          <Field label="CS diameter">
            <ValueInput value={d.csDiameter} kind="length" allowNegative={false} min={1e-3} onCommit={(v) => upd<HoleFeature>((x) => void (x.csDiameter = v))} />
          </Field>
          <Field label="CS angle">
            <ValueInput value={d.csAngle} kind="angle" allowNegative={false} onCommit={(v) => upd<HoleFeature>((x) => void (x.csAngle = v))} />
          </Field>
        </>
      )}
      <Field label="Extent">
        <Segmented
          value={d.extent}
          options={[
            { value: 'distance', label: 'Distance' },
            { value: 'all', label: 'Through all' },
          ]}
          onChange={(v) => upd<HoleFeature>((x) => void (x.extent = v))}
        />
      </Field>
      {d.extent === 'distance' && (
        <>
          <Field label="Depth">
            <ValueInput value={d.depth} kind="length" allowNegative={false} min={1e-3} onCommit={(v) => upd<HoleFeature>((x) => void (x.depth = v))} />
          </Field>
          <Field label="Drill point">
            <div style={{ display: 'flex', gap: 4 }}>
              <ValueInput value={d.tipAngle} kind="angle" allowNegative={false} onCommit={(v) => upd<HoleFeature>((x) => void (x.tipAngle = v))} />
              <button className={`btn small${d.tipAngle === 0 ? ' on' : ''}`} title="Flat bottom" onClick={() => upd<HoleFeature>((x) => void (x.tipAngle = x.tipAngle ? 0 : (118 * Math.PI) / 180))}>
                Flat
              </button>
            </div>
          </Field>
        </>
      )}
      <Field label="">
        <Toggle label="Flip direction" checked={d.flip} onChange={(v) => upd<HoleFeature>((x) => void (x.flip = v))} />
      </Field>
    </>
  );
}

// ---------- shell / press pull ----------

function ShellEditor({ d, input }: { d: ShellFeature; input: string | null }) {
  const bodies = useApp((s) => s.regen?.bodies);
  const bodyName = d.body ? bodies?.find((b) => b.id === d.body)?.name ?? 'missing' : null;
  return (
    <>
      <Picker label="Open faces" count={d.faces.length} active={input === 'faces'} onActivate={() => setFeatureInput('faces')} onClear={() => upd<ShellFeature>((x) => void (x.faces = []))} empty="None (hollow body)" />
      {!d.faces.length && (
        <Field label="Body">
          <div className={`picker${input === 'body' ? ' active' : ''}`} onClick={() => setFeatureInput('body')}>
            <Icon name="body" size={14} />
            <span className="grow">{bodyName ?? 'Select a body'}</span>
          </div>
        </Field>
      )}
      <Field label="Thickness">
        <ValueInput value={d.thickness} kind="length" allowNegative={false} min={1e-3} onCommit={(v) => upd<ShellFeature>((x) => void (x.thickness = v))} />
      </Field>
      <Field label="Direction">
        <Segmented
          value={d.direction}
          options={[
            { value: 'inside', label: 'Inside' },
            { value: 'outside', label: 'Outside' },
          ]}
          onChange={(v) => upd<ShellFeature>((x) => void (x.direction = v))}
        />
      </Field>
    </>
  );
}

function PressPullEditor({ d, input }: { d: PressPullFeature; input: string | null }) {
  return (
    <>
      <Field label="Face">
        <div className={`picker${input === 'face' ? ' active' : ''}`} onClick={() => setFeatureInput('face')}>
          <Icon name="plane" size={14} />
          <span className="grow">{d.face ? 'Planar face' : 'Select a planar face'}</span>
        </div>
      </Field>
      <Field label="Distance">
        <div style={{ display: 'flex', gap: 4 }}>
          <ValueInput value={d.distance} kind="length" onCommit={(v) => upd<PressPullFeature>((x) => void (x.distance = v))} />
          <button className="icon-btn" title="Flip (pull / push)" onClick={() => upd<PressPullFeature>((x) => void (x.distance = -x.distance))}>
            <Icon name="redo" size={15} />
          </button>
        </div>
      </Field>
    </>
  );
}

// ---------- mirror / pattern ----------

function MirrorEditor({ d, input }: { d: MirrorFeature; input: string | null }) {
  return (
    <>
      <BodiesField ids={d.bodies} active={input === 'bodies'} onActivate={() => setFeatureInput('bodies')} onClear={() => upd<MirrorFeature>((x) => void (x.bodies = []))} />
      <Field label="Mirror plane">
        <div className={`picker${input === 'plane' ? ' active' : ''}`} onClick={() => setFeatureInput('plane')}>
          <Icon name="plane" size={14} />
          <span className="grow ellipsis">{planeLabel(d.plane)}</span>
          {(['XY', 'XZ', 'YZ'] as const).map((k) => (
            <button
              key={k}
              className={`btn small ghost axis-btn${d.plane?.kind === 'origin' && d.plane.plane === k ? ' on' : ''}`}
              onClick={(e) => {
                e.stopPropagation();
                upd<MirrorFeature>((x) => void (x.plane = { kind: 'origin', plane: k }));
              }}
            >
              {k}
            </button>
          ))}
        </div>
      </Field>
      <Field label="">
        <Toggle label="Join with the original" checked={d.join} onChange={(v) => upd<MirrorFeature>((x) => void (x.join = v))} />
      </Field>
    </>
  );
}

function PatternEditor({ d, input }: { d: PatternFeature; input: string | null }) {
  const circ = d.kind === 'circ';
  return (
    <>
      <Field label="Type">
        <Segmented
          value={d.kind}
          options={[
            { value: 'circ', label: 'Circular' },
            { value: 'rect', label: 'Rectangular' },
          ]}
          onChange={(v) =>
            upd<PatternFeature>((x) => {
              x.kind = v;
              x.spacing = v === 'circ' ? 2 * Math.PI : 20;
              if (v === 'rect' && x.axis.kind === 'world' && x.axis.axis === 'Z') x.axis = { kind: 'world', axis: 'X' };
              if (v === 'circ') x.axis = { kind: 'world', axis: 'Z' };
            })
          }
        />
      </Field>
      <BodiesField ids={d.bodies} active={input === 'bodies'} onActivate={() => setFeatureInput('bodies')} onClear={() => upd<PatternFeature>((x) => void (x.bodies = []))} />
      <AxisField label={circ ? 'Axis' : 'Direction'} value={d.axis} active={input === 'axis'} onActivate={() => setFeatureInput('axis')} onWorld={(k) => upd<PatternFeature>((x) => void (x.axis = { kind: 'world', axis: k }))} />
      <Field label="Count">
        <ValueInput value={d.count} kind="count" allowNegative={false} min={1} onCommit={(v) => upd<PatternFeature>((x) => void (x.count = Math.max(1, Math.round(v))))} />
      </Field>
      <Field label={circ ? 'Total angle' : 'Spacing'}>
        <div style={{ display: 'flex', gap: 4 }}>
          <ValueInput value={d.spacing} kind={circ ? 'angle' : 'length'} onCommit={(v) => upd<PatternFeature>((x) => void (x.spacing = v))} />
          <button className="icon-btn" title="Flip direction" onClick={() => upd<PatternFeature>((x) => void (x.spacing = -x.spacing))}>
            <Icon name="redo" size={15} />
          </button>
        </div>
      </Field>
      {!circ && (
        <>
          <Field label="">
            <Toggle label="Second direction" checked={!!d.dir2} onChange={(v) => upd<PatternFeature>((x) => void (x.dir2 = v ? { kind: 'world', axis: 'Y' } : null))} />
          </Field>
          {d.dir2 && (
            <>
              <AxisField label="Direction 2" value={d.dir2} active={input === 'axis2'} onActivate={() => setFeatureInput('axis2')} onWorld={(k) => upd<PatternFeature>((x) => void (x.dir2 = { kind: 'world', axis: k }))} />
              <Field label="Count 2">
                <ValueInput value={d.count2} kind="count" allowNegative={false} min={1} onCommit={(v) => upd<PatternFeature>((x) => void (x.count2 = Math.max(1, Math.round(v))))} />
              </Field>
              <Field label="Spacing 2">
                <ValueInput value={d.spacing2} kind="length" onCommit={(v) => upd<PatternFeature>((x) => void (x.spacing2 = v))} />
              </Field>
            </>
          )}
        </>
      )}
      <Field label="">
        <Toggle label="Join instances" checked={d.join} onChange={(v) => upd<PatternFeature>((x) => void (x.join = v))} />
      </Field>
    </>
  );
}

// ---------- move / joint ----------

function MoveEditor({ d, input }: { d: MoveFeature; input: string | null }) {
  const axisNames = ['X', 'Y', 'Z'];
  return (
    <>
      <BodiesField ids={d.bodies} active={input === 'bodies'} onActivate={() => setFeatureInput('bodies')} onClear={() => upd<MoveFeature>((x) => void (x.bodies = []))} />
      {[0, 1, 2].map((i) => (
        <Field key={i} label={`Move ${axisNames[i]}`}>
          <ValueInput value={d.translate[i]} kind="length" onCommit={(v) => upd<MoveFeature>((x) => void (x.translate[i] = v))} />
        </Field>
      ))}
      <AxisField label="Rotate about" value={d.axis} active={input === 'axis'} onActivate={() => setFeatureInput('axis')} onWorld={(k) => upd<MoveFeature>((x) => void (x.axis = { kind: 'world', axis: k }))} />
      {d.axis && (
        <Field label="Angle">
          <ValueInput value={d.angle} kind="angle" onCommit={(v) => upd<MoveFeature>((x) => void (x.angle = v))} />
        </Field>
      )}
      <Field label="">
        <Toggle label="Create a copy" checked={d.copy} onChange={(v) => upd<MoveFeature>((x) => void (x.copy = v))} />
      </Field>
    </>
  );
}

function snapLabel(sn: JointSnap | null, empty: string) {
  if (!sn) return empty;
  return sn.kind === 'face' ? 'Face' : 'Edge';
}

function JointEditor({ d, input }: { d: JointFeature; input: string | null }) {
  const [driving, setDriving] = useState(false);
  useEffect(() => {
    if (!driving) return;
    const t0 = performance.now();
    const base = { angle: d.angle, offset: d.offset };
    const range = Math.max(10, Math.abs(d.offset) * 2);
    const id = window.setInterval(() => {
      const t = (performance.now() - t0) / 1000;
      upd<JointFeature>((x) => {
        if (x.kind === 'slider') x.offset = (Math.sin(t * 1.5) * 0.5 + 0.5) * range;
        else x.angle = (base.angle + t * 1.2) % (2 * Math.PI);
      });
    }, 60);
    return () => {
      window.clearInterval(id);
      upd<JointFeature>((x) => {
        x.angle = base.angle;
        x.offset = base.offset;
      });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [driving]);
  return (
    <>
      <Field label="Type">
        <Segmented
          value={d.kind}
          options={[
            { value: 'rigid', label: 'Rigid' },
            { value: 'revolute', label: 'Revolute' },
            { value: 'slider', label: 'Slider' },
          ]}
          onChange={(v) => upd<JointFeature>((x) => void (x.kind = v))}
        />
      </Field>
      <Field label="Moving">
        <div className={`picker${input === 'moving' ? ' active' : ''}`} onClick={() => setFeatureInput('moving')}>
          <Icon name="select" size={14} />
          <span className="grow">{snapLabel(d.moving, 'Face or edge on the moving part')}</span>
        </div>
      </Field>
      <Field label="Attach to">
        <div className={`picker${input === 'fixed' ? ' active' : ''}`} onClick={() => setFeatureInput('fixed')}>
          <Icon name="select" size={14} />
          <span className="grow">{snapLabel(d.fixed, 'Face or edge to attach to')}</span>
        </div>
      </Field>
      {d.kind !== 'slider' && (
        <Field label={d.kind === 'revolute' ? 'Angle (motion)' : 'Angle'}>
          <ValueInput value={d.angle} kind="angle" onCommit={(v) => upd<JointFeature>((x) => void (x.angle = v))} />
        </Field>
      )}
      {d.kind !== 'revolute' && (
        <Field label={d.kind === 'slider' ? 'Distance (motion)' : 'Offset'}>
          <ValueInput value={d.offset} kind="length" onCommit={(v) => upd<JointFeature>((x) => void (x.offset = v))} />
        </Field>
      )}
      <Field label="">
        <Toggle label="Flip direction" checked={d.flip} onChange={(v) => upd<JointFeature>((x) => void (x.flip = v))} />
      </Field>
      {d.kind !== 'rigid' && d.moving && d.fixed && (
        <Field label="Drive">
          <button className={`btn small${driving ? ' on' : ''}`} onClick={() => setDriving(!driving)}>
            <Icon name={driving ? 'suppress' : 'play'} size={13} /> {driving ? 'Stop' : d.kind === 'revolute' ? 'Animate rotation' : 'Animate slide'}
          </button>
        </Field>
      )}
    </>
  );
}

function FeatureEditor() {
  const fs = useApp((s) => s.feature);
  if (!fs) return null;
  const d = fs.draft;
  return (
    <div className="props">
      <div className="ptitle">
        <Icon name={FEATURE_ICONS[d.type]} size={18} />
        {fs.mode === 'edit' ? `Edit ${d.name}` : FEATURE_LABELS[d.type]}
      </div>
      <Field label="Name">
        <TextInput value={d.name} onCommit={(v) => updateDraft((x) => void (x.name = v))} />
      </Field>
      {d.type === 'extrude' && <ExtrudeEditor d={d} input={fs.input} />}
      {d.type === 'fillet' && <EdgesEditor d={d} input={fs.input} chamfer={false} />}
      {d.type === 'chamfer' && <EdgesEditor d={d} input={fs.input} chamfer />}
      {d.type === 'combine' && <CombineEditor d={d} input={fs.input} />}
      {d.type === 'plane' && <PlaneEditor d={d} input={fs.input} />}
      {d.type === 'revolve' && <RevolveEditor d={d} input={fs.input} />}
      {d.type === 'loft' && <LoftEditor d={d} input={fs.input} />}
      {d.type === 'sweep' && <SweepEditor d={d} input={fs.input} />}
      {d.type === 'hole' && <HoleEditor d={d} />}
      {d.type === 'shell' && <ShellEditor d={d} input={fs.input} />}
      {d.type === 'pressPull' && <PressPullEditor d={d} input={fs.input} />}
      {d.type === 'mirror' && <MirrorEditor d={d} input={fs.input} />}
      {d.type === 'pattern' && <PatternEditor d={d} input={fs.input} />}
      {d.type === 'move' && <MoveEditor d={d} input={fs.input} />}
      {d.type === 'joint' && <JointEditor d={d} input={fs.input} />}
      <StatusMessage />
      <OkCancel />
      <div className="section-title">Tips</div>
      <div style={{ color: 'var(--text-3)', fontSize: 11.5, lineHeight: 1.5 }}>
        {d.type === 'extrude' && 'Click profiles in the viewport to add or remove them. Drag the arrow or type a value. Press Enter to confirm, Esc to cancel.'}
        {(d.type === 'fillet' || d.type === 'chamfer') && 'Click edges to toggle them; clicking a face adds all of its edges. Press Enter to confirm.'}
        {d.type === 'combine' && 'Pick the target body first, then the tool bodies.'}
        {d.type === 'plane' && 'Pick an origin plane or a planar face, then set the offset.'}
        {d.type === 'revolve' && 'Pick profiles, then the axis: a sketch line (construction lines are used automatically), a straight or circular edge, or X / Y / Z.'}
        {d.type === 'loft' && 'Pick one profile on each sketch, in order. Sketch on offset planes to stack the sections.'}
        {d.type === 'sweep' && 'Pick the profile, then a sketch whose curves form one connected path.'}
        {d.type === 'hole' && 'Holes are placed at the sketch points of the chosen sketch and drilled into the face the sketch is on. Use the Point tool to place them.'}
        {d.type === 'shell' && 'Click faces to open them. With no open faces the body is hollowed with a closed cavity.'}
        {d.type === 'pressPull' && 'Drag the arrow or type a distance: positive adds material, negative removes it. References to the face follow it.'}
        {d.type === 'mirror' && 'Pick bodies, then a plane: an origin plane, a construction plane or a planar face.'}
        {d.type === 'move' && 'Pick bodies, then type distances or a rotation. References to the moved faces follow them.'}
        {d.type === 'joint' && 'Pick a face or circular edge on the part to move, then one on the part to attach it to. Faces meet face to face; cylinders and circular edges line up on their axes.'}
        {d.type === 'pattern' && 'Circular patterns spread copies evenly over the total angle (360° = full circle). Pick an edge or sketch line to use as the axis.'}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------

function entityInfo(data: SketchData, id: string, units: LengthUnit): [string, string][] {
  const e = data.entities[id];
  if (!e) return [];
  const L = (v: number) => formatLength(v, units);
  switch (e.type) {
    case 'point':
      return [
        ['X', L(e.x)],
        ['Y', L(e.y)],
      ];
    case 'line': {
      const a = pointPos(data, e.p1),
        b = pointPos(data, e.p2);
      return [
        ['Length', L(Math.hypot(b[0] - a[0], b[1] - a[1]))],
        ['Angle', formatAngle(Math.atan2(b[1] - a[1], b[0] - a[0]))],
      ];
    }
    case 'circle':
      return [
        ['Radius', L(e.r)],
        ['Diameter', L(2 * e.r)],
        ['Center', `${formatLength(pointPos(data, e.c)[0], units, false)}, ${formatLength(pointPos(data, e.c)[1], units, false)}`],
      ];
    case 'arc': {
      const c = pointPos(data, e.c);
      const a1 = Math.atan2(pointPos(data, e.p1)[1] - c[1], pointPos(data, e.p1)[0] - c[0]);
      let a2 = Math.atan2(pointPos(data, e.p2)[1] - c[1], pointPos(data, e.p2)[0] - c[0]);
      while (a2 <= a1) a2 += 2 * Math.PI;
      return [
        ['Radius', L(e.r)],
        ['Sweep', formatAngle(a2 - a1)],
      ];
    }
    case 'spline':
      return [['Fit points', String(e.pts.length)]];
  }
}

function SketchPanel() {
  const sk = useApp((s) => s.sketch);
  const doc = useApp((s) => s.doc);
  const prefs = useApp((s) => s.prefs);
  const units = doc?.units ?? 'mm';
  if (!sk || !doc) return null;
  const f = doc.features.find((x) => x.id === sk.id);
  const data = sketchData();
  if (!f || f.type !== 'sketch' || !data) return null;
  const an = sk.analysis;
  const state = !an ? 'free' : !an.ok ? 'err' : an.dof === 0 ? 'ok' : 'free';
  const plane = f.plane.kind === 'origin' ? `${f.plane.plane} plane` : f.plane.kind === 'face' ? 'Planar face' : 'Construction plane';
  const sel = sk.selection.filter((id) => data.entities[id] || data.constraints[id]);
  const related = sel.length === 1 && data.entities[sel[0]] ? Object.values(data.constraints).filter((c) => c.refs.includes(sel[0]) || c.refs.some((r) => (data.entities[r] as { owner?: string })?.owner === sel[0])) : [];
  const selCons = sel.filter((id) => data.constraints[id]).map((id) => data.constraints[id]);
  const removeConstraint = (id: string) => sketchCommit('Delete constraint', (d) => void delete d.constraints[id]);
  return (
    <div className="props">
      <div className="ptitle">
        <Icon name="sketch" size={18} />
        {f.name}
        <span className="sub">on {plane}</span>
      </div>
      <div className="dof">
        <span className={`status-dot ${state}`} />
        {state === 'ok' && (
          <span>
            <b>Fully constrained</b>
          </span>
        )}
        {state === 'free' && (
          <span>
            <b>{an?.dof ?? '?'}</b> degree{an?.dof === 1 ? '' : 's'} of freedom remaining
          </span>
        )}
        {state === 'err' && (
          <span>
            <b>Conflicting constraints</b> ({an?.failed.length})
          </span>
        )}
      </div>
      <div style={{ color: 'var(--text-3)', fontSize: 11.5, lineHeight: 1.5 }}>
        <span style={{ color: '#5aa9ff' }}>Blue</span> geometry can still move · <span style={{ color: 'var(--text)' }}>solid</span> geometry is fully constrained · <span style={{ color: 'var(--err)' }}>red</span> conflicts.
      </div>
      {sel.length > 0 && (
        <div className="section">
          <div className="section-title">Selection</div>
          {sel.length === 1 && data.entities[sel[0]] && (
            <div className="kv">
              <span className="k">Type</span>
              <span className="v">{data.entities[sel[0]].ref ? 'Projected ' : ''}{data.entities[sel[0]].type}{data.entities[sel[0]].construction ? ' (construction)' : ''}</span>
              {entityInfo(data, sel[0], units).map(([k, v]) => (
                <span key={k} style={{ display: 'contents' }}>
                  <span className="k">{k}</span>
                  <span className="v">{v}</span>
                </span>
              ))}
            </div>
          )}
          {sel.length > 1 && <div style={{ color: 'var(--text-2)' }}>{sel.length} items selected</div>}
          {related.length > 0 && (
            <>
              <div className="section-title">Constraints on selection</div>
              <div className="clist">
                {related.map((c) => (
                  <div key={c.id} className={`crow${an?.failed.includes(c.id) ? ' bad' : ''}`} onClick={() => setSketchSelection([c.id])}>
                    <Icon name={isDimension(c) ? 'dimension' : c.type === 'pointOnCurve' ? 'coincident' : c.type} size={14} />
                    <span className="grow">{isDimension(c) ? `${dimText(c.type, measureDimension(sketchAccess(data), c), units)}${c.driving === false ? ' (driven)' : ''}` : constraintName(c.type)}</span>
                    <button
                      className="icon-btn"
                      style={{ width: 20, height: 20 }}
                      title="Delete constraint"
                      onClick={(e) => {
                        e.stopPropagation();
                        removeConstraint(c.id);
                      }}
                    >
                      <Icon name="close" size={12} />
                    </button>
                  </div>
                ))}
              </div>
            </>
          )}
          {selCons.length === 1 && isDimension(selCons[0]) && (
            <div className="btn-row">
              {selCons[0].driving !== false && (
                <button className="btn small" onClick={() => viewport()?.editDimension(selCons[0].id)}>
                  <Icon name="edit" size={13} /> Edit value
                </button>
              )}
              <button className="btn small" onClick={() => toggleDimensionDriving(selCons[0].id)}>
                {selCons[0].driving === false ? 'Make driving' : 'Make driven'}
              </button>
            </div>
          )}
        </div>
      )}
      <div className="section">
        <div className="section-title">Sketch options</div>
        <Toggle label="Auto-constrain while drawing" checked={prefs.autoConstrain} onChange={(v) => setPrefs({ autoConstrain: v })} />
        <Toggle label="Snap to grid" checked={prefs.snapGrid} onChange={(v) => setPrefs({ snapGrid: v })} />
        <Toggle label="Show constraints" checked={prefs.showConstraints} onChange={(v) => setPrefs({ showConstraints: v })} />
        <Toggle label="Show dimensions" checked={prefs.showDimensions} onChange={(v) => setPrefs({ showDimensions: v })} />
        <Toggle label="Show profiles" checked={prefs.showProfiles} onChange={(v) => setPrefs({ showProfiles: v })} />
        <div className="btn-row">
          <button className="btn small" onClick={() => viewport()?.lookAtSketch()}>
            <Icon name="camera" size={13} /> Look at
          </button>
          <button className="btn small" onClick={() => setSketchSelection(Object.keys(data.entities).filter((id) => !REFERENCE_IDS.has(id)))}>
            Select all
          </button>
        </div>
      </div>
      <div className="section">
        <div className="section-title">Profiles</div>
        <div style={{ color: 'var(--text-2)' }}>{arrangementOf(data).regions.length} closed profile(s) ready to extrude</div>
      </div>
      <button className="btn primary" onClick={finishSketch}>
        <Icon name="finish" size={15} /> Finish Sketch
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------------

function SelectionPanel({ items }: { items: SelItem[] }) {
  const s = getState();
  const units = s.doc?.units ?? 'mm';
  const L = (v: number) => formatLength(v, units);
  const it = items[items.length - 1];
  if (items.length > 1) {
    const edges = items.filter((x) => x.kind === 'edge').length;
    const faces = items.filter((x) => x.kind === 'face').length;
    return (
      <div className="props">
        <div className="ptitle">{items.length} items selected</div>
        <div className="kv">
          {faces > 0 && (
            <>
              <span className="k">Faces</span>
              <span className="v">{faces}</span>
            </>
          )}
          {edges > 0 && (
            <>
              <span className="k">Edges</span>
              <span className="v">{edges}</span>
            </>
          )}
        </div>
        {(edges > 0 || faces > 0) && (
          <div className="btn-row">
            <button className="btn" onClick={() => startFeature('fillet')}>
              <Icon name="fillet" size={15} /> Fillet
            </button>
            <button className="btn" onClick={() => startFeature('chamfer')}>
              <Icon name="chamfer" size={15} /> Chamfer
            </button>
          </div>
        )}
        {items.every((x) => x.kind === 'profile') && (
          <button className="btn primary" onClick={() => startFeature('extrude')}>
            <Icon name="extrude" size={15} /> Extrude
          </button>
        )}
        {items.every((x) => x.kind === 'body') && (
          <button className="btn" onClick={() => startFeature('combine')}>
            <Icon name="combine" size={15} /> Combine
          </button>
        )}
      </div>
    );
  }
  if (it.kind === 'body') {
    const b = s.regen?.bodies.find((x) => x.id === it.body);
    if (!b) return null;
    const sz = [0, 1, 2].map((i) => b.bbox[1][i] - b.bbox[0][i]);
    return (
      <div className="props">
        <div className="ptitle">
          <Icon name="body" size={18} /> Body
        </div>
        <Field label="Name">
          <TextInput value={b.name} onCommit={(v) => renameBody(b.id, v)} />
        </Field>
        <Field label="Visible">
          <Toggle label="" checked={!b.hidden} onChange={(v) => setBodyHidden(b.id, !v)} />
        </Field>
        <Field label="Material">
          <select className="vinput" value={b.material ?? ''} onChange={(e) => setBodyMaterial(b.id, e.target.value || null)}>
            <option value="">None</option>
            {MATERIALS.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Appearance">
          <div className="chiplist">
            {BODY_COLORS.map((c) => (
              <button
                key={c.name}
                title={c.name}
                className="swatch"
                style={{ width: 20, height: 20, background: c.color ?? (s.prefs.theme === 'dark' ? '#a9b0ba' : '#bfc5cd'), outline: (b.color ?? null) === c.color ? '2px solid var(--accent)' : 'none', outlineOffset: 1 }}
                onClick={() => setBodyColor(b.id, c.color)}
              />
            ))}
            <input type="color" value={b.color ?? '#a9b0ba'} onChange={(e) => setBodyColor(b.id, e.target.value)} style={{ width: 24, height: 22, padding: 0, border: 0, background: 'transparent' }} title="Custom colour" />
          </div>
        </Field>
        <div className="section-title">Physical</div>
        <div className="kv">
          <span className="k">Volume</span>
          <span className="v">{formatVolume(b.volume, units)}</span>
          {materialById(b.material) && (
            <>
              <span className="k">Mass</span>
              <span className="v">{formatMass(massOf(b.volume, materialById(b.material)!))}</span>
              <span className="k">Density</span>
              <span className="v">{materialById(b.material)!.density} g/cm³</span>
            </>
          )}
          <span className="k">Surface area</span>
          <span className="v">{formatArea(b.area, units)}</span>
          <span className="k">Size (X × Y × Z)</span>
          <span className="v">{sz.map((v) => formatLength(v, units, false)).join(' × ')}</span>
          <span className="k">Faces / edges</span>
          <span className="v">
            {b.mesh.faces.length} / {b.mesh.edges.length}
          </span>
        </div>
        <button className="btn" onClick={() => editFeature(b.creator)}>
          <Icon name="history" size={15} /> Edit creating feature
        </button>
      </div>
    );
  }
  if (it.kind === 'face') {
    const b = s.regen?.bodies.find((x) => x.id === it.body);
    const f = b?.mesh.faces[it.index];
    if (!b || !f) return null;
    return (
      <div className="props">
        <div className="ptitle">
          <Icon name="plane" size={18} /> {f.type === 'plane' ? 'Planar face' : f.type === 'cylinder' ? 'Cylindrical face' : `${f.type[0].toUpperCase()}${f.type.slice(1)} face`}
          <span className="sub">{b.name}</span>
        </div>
        <div className="kv">
          <span className="k">Area</span>
          <span className="v">{formatArea(f.area, units)}</span>
          {f.normal && (
            <>
              <span className="k">Normal</span>
              <span className="v">{f.normal.map((v) => (Math.abs(v) < 1e-9 ? 0 : v).toFixed(3)).join(', ')}</span>
            </>
          )}
          {f.radius !== undefined && (
            <>
              <span className="k">Radius</span>
              <span className="v">{L(f.radius)}</span>
            </>
          )}
        </div>
        <div className="section-title">Actions</div>
        {f.type === 'plane' && (
          <button className="btn primary" onClick={() => beginCreateSketch()}>
            <Icon name="sketch" size={15} /> Create sketch on face
          </button>
        )}
        <div className="btn-row">
          <button className="btn" onClick={() => startFeature('fillet')}>
            <Icon name="fillet" size={15} /> Fillet edges
          </button>
          <button className="btn" onClick={() => startFeature('chamfer')}>
            <Icon name="chamfer" size={15} /> Chamfer
          </button>
        </div>
      </div>
    );
  }
  if (it.kind === 'edge') {
    const b = s.regen?.bodies.find((x) => x.id === it.body);
    const e = b?.mesh.edges[it.index];
    if (!b || !e) return null;
    return (
      <div className="props">
        <div className="ptitle">
          <Icon name="line" size={18} /> {e.curve.type === 'line' ? 'Linear edge' : e.curve.type === 'circle' ? (e.curve.closed ? 'Circular edge' : 'Arc edge') : 'Curved edge'}
          <span className="sub">{b.name}</span>
        </div>
        <div className="kv">
          <span className="k">Length</span>
          <span className="v">{L(e.length)}</span>
          {e.curve.type === 'circle' && (
            <>
              <span className="k">Radius</span>
              <span className="v">{L(e.curve.r)}</span>
              <span className="k">Diameter</span>
              <span className="v">{L(e.curve.r * 2)}</span>
            </>
          )}
        </div>
        <div className="btn-row">
          <button className="btn primary" onClick={() => startFeature('fillet')}>
            <Icon name="fillet" size={15} /> Fillet
          </button>
          <button className="btn" onClick={() => startFeature('chamfer')}>
            <Icon name="chamfer" size={15} /> Chamfer
          </button>
        </div>
      </div>
    );
  }
  if (it.kind === 'profile') {
    const f = s.doc?.features.find((x) => x.id === it.sketch);
    const r = f?.type === 'sketch' ? arrangementOf(f.data).regions[it.region] : undefined;
    return (
      <div className="props">
        <div className="ptitle">
          <Icon name="sketch" size={18} /> Profile <span className="sub">{f?.name}</span>
        </div>
        {r && (
          <div className="kv">
            <span className="k">Area</span>
            <span className="v">{formatArea(r.area, units)}</span>
            <span className="k">Holes</span>
            <span className="v">{r.holes.length}</span>
          </div>
        )}
        <button className="btn primary" onClick={() => startFeature('extrude')}>
          <Icon name="extrude" size={15} /> Extrude
        </button>
        <button className="btn" onClick={() => editFeature(it.sketch)}>
          <Icon name="edit" size={15} /> Edit sketch
        </button>
      </div>
    );
  }
  const fid = it.kind === 'sketch' ? it.sketch : it.kind === 'feature' ? it.id : it.kind === 'plane' ? it.plane : null;
  const f = fid ? s.doc?.features.find((x) => x.id === fid) : undefined;
  if (it.kind === 'plane' && !f) {
    return (
      <div className="props">
        <div className="ptitle">
          <Icon name="plane" size={18} /> {it.plane} origin plane
        </div>
        <button className="btn primary" onClick={() => beginCreateSketch()}>
          <Icon name="sketch" size={15} /> Create sketch on plane
        </button>
        <button className="btn" onClick={() => startFeature('plane')}>
          <Icon name="offsetPlane" size={15} /> Offset plane
        </button>
      </div>
    );
  }
  if (f) {
    const st = s.regen?.status[f.id];
    return (
      <div className="props">
        <div className="ptitle">
          <Icon name={FEATURE_ICONS[f.type]} size={18} /> {f.name}
          <span className="sub">{FEATURE_LABELS[f.type]}</span>
        </div>
        <Field label="Name">
          <TextInput value={f.name} onCommit={(v) => renameFeature(f.id, v)} />
        </Field>
        {st?.state === 'error' && <Message kind="err">{st.message}</Message>}
        {st?.state === 'warning' && <Message kind="warn">{st.message}</Message>}
        {st?.ms !== undefined && <div style={{ color: 'var(--text-3)', fontSize: 11.5 }}>Computed in {st.ms.toFixed(1)} ms</div>}
        <div className="btn-row">
          <button className="btn primary" onClick={() => editFeature(f.id)}>
            <Icon name="edit" size={15} /> Edit
          </button>
          <button className="btn" onClick={() => suppressFeature(f.id, !f.suppressed)}>
            {f.suppressed ? 'Unsuppress' : 'Suppress'}
          </button>
          <button className="btn danger" onClick={() => deleteFeature(f.id)}>
            <Icon name="trash" size={15} />
          </button>
        </div>
      </div>
    );
  }
  return null;
}

function DocumentPanel() {
  const doc = useApp((s) => s.doc);
  const regen = useApp((s) => s.regen);
  if (!doc) return null;
  const vol = (regen?.bodies ?? []).reduce((a, b) => a + b.volume, 0);
  return (
    <div className="props">
      <div className="ptitle">
        <Icon name="file" size={18} /> Design
      </div>
      <Field label="Name">
        <TextInput value={doc.name} onCommit={(v) => import('../state/model').then((m) => m.renameDocument(v))} />
      </Field>
      <Field label="Units">
        <select className="vinput" value={doc.units} onChange={(e) => setUnits(e.target.value as LengthUnit)}>
          <option value="mm">Millimetres (mm)</option>
          <option value="cm">Centimetres (cm)</option>
          <option value="m">Metres (m)</option>
          <option value="in">Inches (in)</option>
          <option value="ft">Feet (ft)</option>
        </select>
      </Field>
      <div className="kv">
        <span className="k">Features</span>
        <span className="v">{doc.features.length}</span>
        <span className="k">Sketches</span>
        <span className="v">{doc.features.filter((f) => f.type === 'sketch').length}</span>
        <span className="k">Bodies</span>
        <span className="v">{regen?.bodies.length ?? 0}</span>
        <span className="k">Total volume</span>
        <span className="v">{formatVolume(vol, doc.units)}</span>
        {regen && (
          <>
            <span className="k">Last rebuild</span>
            <span className="v">{regen.ms.toFixed(0)} ms</span>
          </>
        )}
      </div>
      {!doc.features.length && (
        <>
          <div className="section-title">Get started</div>
          <Message kind="info">
            Press <kbd>S</kbd> or click <b>Sketch</b>, pick a plane, draw a rectangle with <kbd>R</kbd>, then press <kbd>E</kbd> to extrude it.
          </Message>
        </>
      )}
      <div className="section-title">Navigation</div>
      <div className="kv" style={{ fontSize: 11.5 }}>
        <span className="k">Orbit</span>
        <span className="v">Right-drag / left-drag on empty</span>
        <span className="k">Pan</span>
        <span className="v">Middle-drag / Shift+drag</span>
        <span className="k">Zoom</span>
        <span className="v">Wheel (at cursor)</span>
        <span className="k">Fit</span>
        <span className="v">F6 / double-click empty</span>
        <span className="k">Commands</span>
        <span className="v">Ctrl+K</span>
      </div>
    </div>
  );
}

function itemLabel(it: SelItem): string {
  const s = getState();
  const b = 'body' in it ? s.regen?.bodies.find((x) => x.id === it.body) : undefined;
  if (it.kind === 'body') return b?.name ?? 'Body';
  if (it.kind === 'face') {
    const t = b?.mesh.faces[it.index]?.type;
    return t === 'plane' ? 'Planar face' : t === 'cylinder' ? 'Cylindrical face' : 'Face';
  }
  if (it.kind === 'edge') {
    const t = b?.mesh.edges[it.index]?.curve.type;
    return t === 'line' ? 'Straight edge' : t === 'circle' ? 'Circular edge' : 'Edge';
  }
  if (it.kind === 'vertex') return 'Vertex';
  return it.kind;
}

function InterferencePanel() {
  const r = useApp((s) => s.interference);
  const bodies = useApp((s) => s.regen?.bodies);
  const units = useApp((s) => s.doc?.units ?? 'mm');
  if (!r) return null;
  const name = (id: string) => bodies?.find((b) => b.id === id)?.name ?? id;
  return (
    <div className="props">
      <div className="ptitle">
        <Icon name="interference" size={18} /> Interference
      </div>
      {r.busy && <Message kind="info">Checking bodies…</Message>}
      {r.error && <Message kind="err">{r.error}</Message>}
      {!r.busy && !r.error && (
        <>
          <div style={{ color: 'var(--text-2)', fontSize: 12 }}>
            {r.pairs.length ? `${r.pairs.length} interference${r.pairs.length === 1 ? '' : 's'} found between ${r.checked} bodies. Overlaps are shown in red.` : `No interference between ${r.checked} bodies.`}
          </div>
          {r.pairs.length > 0 && (
            <div className="kv">
              {r.pairs.map((p) => (
                <span key={p.a + p.b} style={{ display: 'contents' }}>
                  <span className="k">
                    {name(p.a)} ∩ {name(p.b)}
                  </span>
                  <span className="v">{formatVolume(p.volume, units)}</span>
                </span>
              ))}
            </div>
          )}
        </>
      )}
      <div className="btn-row" style={{ marginTop: 4 }}>
        <button className="btn" onClick={() => void runInterference()}>
          Recheck
        </button>
        <button className="btn primary" onClick={closeInterference}>
          <Icon name="check" size={15} /> Close
        </button>
      </div>
    </div>
  );
}

function MeasurePanel() {
  const m = useApp((s) => s.measure);
  const units = useApp((s) => s.doc?.units ?? 'mm');
  if (!m) return null;
  const fmt = (p: { value: number; kind: string; point?: V3 }) => {
    if (p.kind === 'point' && p.point) return p.point.map((v) => formatLength(v, units, false)).join(', ');
    if (p.kind === 'area') return formatArea(p.value, units);
    if (p.kind === 'volume') return formatVolume(p.value, units);
    if (p.kind === 'angle') return formatAngle(p.value);
    return formatLength(p.value, units);
  };
  return (
    <div className="props">
      <div className="ptitle">
        <Icon name="measure" size={18} /> Measure
      </div>
      <div className="kv">
        {m.items.map((it, i) => (
          <span key={i} style={{ display: 'contents' }}>
            <span className="k">{i === 0 ? 'First' : 'Second'}</span>
            <span className="v">{itemLabel(it)}</span>
          </span>
        ))}
      </div>
      {!m.items.length && <div style={{ color: 'var(--text-3)', fontSize: 12 }}>Pick a face, edge or vertex. Pick a second item for distance and angle. Pick bodies in the browser.</div>}
      {m.error && <Message kind="warn">{m.error}</Message>}
      {m.result && m.items.length > 0 && (
        <>
          <div className="section-title">Results</div>
          <div className="kv">
            {m.result.props.map((p) => (
              <span key={p.label} style={{ display: 'contents' }}>
                <span className="k">{p.label}</span>
                <span className="v" style={{ userSelect: 'text' }}>
                  {fmt(p)}
                </span>
              </span>
            ))}
          </div>
        </>
      )}
      <div className="btn-row" style={{ marginTop: 4 }}>
        <button className="btn" onClick={clearMeasure}>
          Clear
        </button>
        <button className="btn primary" onClick={exitMeasure}>
          <Icon name="check" size={15} /> Close
        </button>
      </div>
    </div>
  );
}

export function Properties() {
  const mode = useApp((s) => s.mode.kind);
  const feature = useApp((s) => s.feature);
  const selection = useApp((s) => s.selection);
  const interference = useApp((s) => s.interference);
  useApp((s) => s.regen);
  useApp((s) => s.doc);
  let body;
  let title = 'Properties';
  if (feature) {
    body = <FeatureEditor />;
    title = feature.mode === 'edit' ? 'Edit Feature' : 'New Feature';
  } else if (interference && mode === 'model') {
    body = <InterferencePanel />;
    title = 'Interference';
  } else if (mode === 'measure') {
    body = <MeasurePanel />;
    title = 'Measure';
  } else if (mode === 'sketch') {
    body = <SketchPanel />;
    title = 'Sketch';
  } else if (selection.length && selectedComponent(selection)) {
    body = <ComponentPanel id={selectedComponent(selection)!} />;
    title = 'Component';
  } else if (selection.length) body = <SelectionPanel items={selection} />;
  else body = <DocumentPanel />;
  return (
    <>
      <div className="panel-head">
        <Icon name="settings" size={14} />
        <span className="grow">{title}</span>
      </div>
      <div className="panel-body">{body}</div>
    </>
  );
}
