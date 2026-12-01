import { useEffect, useRef, useState } from 'react';
import { useApp } from '../state/store';
import { COMMANDS, CONSTRAINTS, runCommand } from './commands';
import { Icon } from './icons';

function cmd(id: string) {
  return COMMANDS.find((c) => c.id === id)!;
}

function ToolButton({ id, label, active, primary, small }: { id: string; label?: string; active?: boolean; primary?: boolean; small?: boolean }) {
  const c = cmd(id);
  const enabled = useApp((s) => !c.when || c.when(s));
  return (
    <button
      className={`tool${active ? ' active' : ''}${primary ? ' primary' : ''}${small ? ' small' : ''}`}
      disabled={!enabled}
      title={`${c.label}${c.shortcut ? ` (${c.shortcut})` : ''}`}
      onClick={() => runCommand(id)}
    >
      <Icon name={c.icon ?? 'info'} size={small ? 16 : 20} />
      {!small && <span>{label ?? c.label}</span>}
    </button>
  );
}

/** Tool with a dropdown of alternatives (rectangle / circle / arc / pattern). */
function SplitTool({ ids, label, activeId }: { ids: string[]; label: string; activeId: string | null }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const [last, setLast] = useState(ids[0]);
  const openMenu = () => {
    const r = ref.current?.getBoundingClientRect();
    if (r) setPos({ x: r.left, y: r.bottom + 2 });
    setOpen(true);
  };
  const ref = useRef<HTMLDivElement>(null);
  const current = ids.includes(activeId ?? '') ? activeId! : last;
  const c = cmd(current);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [open]);
  return (
    <div ref={ref} style={{ position: 'relative' }}>
      <button
        className={`tool${ids.includes(activeId ?? '') ? ' active' : ''}`}
        title={`${c.label}${c.shortcut ? ` (${c.shortcut})` : ''}`}
        onClick={() => runCommand(current)}
        onContextMenu={(e) => {
          e.preventDefault();
          openMenu();
        }}
      >
        <Icon name={c.icon ?? 'info'} size={20} />
        <span>{label}</span>
        <span
          className="caret"
          onClick={(e) => {
            e.stopPropagation();
            if (open) setOpen(false);
            else openMenu();
          }}
        >
          <Icon name="chevronDown" size={10} />
        </span>
      </button>
      {open && (
        // fixed: the ribbon scrolls horizontally and would clip an absolute menu
        <div className="dropdown" style={{ position: 'fixed', top: pos?.y ?? 0, left: pos?.x ?? 0, zIndex: 1000 }}>
          {ids.map((id) => {
            const x = cmd(id);
            return (
              <div
                key={id}
                className="item"
                onClick={() => {
                  setLast(id);
                  setOpen(false);
                  runCommand(id);
                }}
              >
                <Icon name={x.icon ?? 'info'} size={16} />
                {x.label}
                {x.shortcut && <kbd>{x.shortcut}</kbd>}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function Group({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="rgroup">
      <div className="tools">{children}</div>
      <div className="glabel">{label}</div>
    </div>
  );
}

export function Ribbon() {
  const mode = useApp((s) => s.mode.kind);
  const tool = useApp((s) => (s.sketch ? `sketch.${s.sketch.tool}` : null));
  const featureType = useApp((s) => s.feature?.draft.type ?? null);
  const section = useApp((s) => !!s.section || s.planePick === 'section');
  const inter = useApp((s) => !!s.interference);
  const auto = useApp((s) => s.prefs.autoConstrain);
  const snapGrid = useApp((s) => s.prefs.snapGrid);
  const library = useApp((s) => s.libraryOpen);
  if (mode === 'sketch') {
    const ctool = tool?.startsWith('sketch.constraint:') ? `constraint.${tool.slice(18)}` : null;
    return (
      <div className="ribbon">
        <div className="mode-tab sketch">SKETCH</div>
        <Group label="Create">
          <ToolButton id="sketch.select" label="Select" active={tool === 'sketch.select'} />
          <ToolButton id="sketch.line" label="Line" active={tool === 'sketch.line'} />
          <SplitTool ids={['sketch.rect', 'sketch.centerRect']} label="Rectangle" activeId={tool} />
          <SplitTool ids={['sketch.circle', 'sketch.circle3']} label="Circle" activeId={tool} />
          <SplitTool ids={['sketch.arc3', 'sketch.arc']} label="Arc" activeId={tool} />
          <ToolButton id="sketch.polygon" label="Polygon" active={tool === 'sketch.polygon'} />
          <ToolButton id="sketch.slot" label="Slot" active={tool === 'sketch.slot'} />
          <ToolButton id="sketch.spline" label="Spline" active={tool === 'sketch.spline'} />
          <ToolButton id="sketch.point" label="Point" active={tool === 'sketch.point'} />
        </Group>
        <Group label="Modify">
          <ToolButton id="sketch.trim" label="Trim" active={tool === 'sketch.trim'} />
          <ToolButton id="sketch.extend" label="Extend" active={tool === 'sketch.extend'} />
          <ToolButton id="sketch.offset" label="Offset" active={tool === 'sketch.offset'} />
          <ToolButton id="sketch.mirror" label="Mirror" active={tool === 'sketch.mirror'} />
          <SplitTool ids={['sketch.pattern', 'sketch.rpattern']} label="Pattern" activeId={tool} />
          <SplitTool ids={['sketch.fillet', 'sketch.chamfer']} label="Fillet" activeId={tool} />
        </Group>
        <Group label="Reference">
          <ToolButton id="sketch.project" label="Project" active={tool === 'sketch.project'} />
          <ToolButton id="sketch.construction" label="Construction" />
          <ToolButton id="sketch.importDxf" label="Insert DXF" />
        </Group>
        <Group label="Constraints">
          <div className="cgrid">
            {CONSTRAINTS.map((c) => (
              <ToolButton key={c.type} id={`constraint.${c.type}`} small active={ctool === `constraint.${c.type}`} />
            ))}
          </div>
        </Group>
        <Group label="Dimension">
          <ToolButton id="sketch.dimension" label="Dimension" active={tool === 'sketch.dimension'} />
        </Group>
        <Group label="Options">
          <button className={`tool${auto ? ' active' : ''}`} title="Infer constraints while drawing" onClick={() => runCommand('sketch.autoConstrain')}>
            <Icon name="magnet" size={20} />
            <span>Auto-constrain</span>
          </button>
          <button className={`tool${snapGrid ? ' active' : ''}`} title="Snap to grid" onClick={() => runCommand('sketch.snapGrid')}>
            <Icon name="grid" size={20} />
            <span>Grid snap</span>
          </button>
        </Group>
        <div style={{ flex: 1 }} />
        <Group label="Finish">
          <ToolButton id="sketch.finish" label="Finish Sketch" primary />
        </Group>
      </div>
    );
  }
  return (
    <div className="ribbon">
      <div className="mode-tab">SOLID</div>
      <Group label="Create">
        <ToolButton id="create.sketch" label="Sketch" active={mode === 'pickPlane'} />
        <ToolButton id="create.extrude" label="Extrude" active={featureType === 'extrude'} />
        <ToolButton id="create.revolve" label="Revolve" active={featureType === 'revolve'} />
        <SplitTool ids={['create.sweep', 'create.loft']} label={featureType === 'loft' ? 'Loft' : 'Sweep'} activeId={featureType ? `create.${featureType}` : null} />
        <ToolButton id="create.hole" label="Hole" active={featureType === 'hole'} />
        <SplitTool ids={['create.pattern', 'create.mirror']} label={featureType === 'mirror' ? 'Mirror' : 'Pattern'} activeId={featureType ? `create.${featureType}` : null} />
      </Group>
      <Group label="Modify">
        <ToolButton id="modify.pressPull" label="Press Pull" active={featureType === 'pressPull'} />
        <SplitTool ids={['modify.fillet', 'modify.chamfer']} label={featureType === 'chamfer' ? 'Chamfer' : 'Fillet'} activeId={featureType ? `modify.${featureType}` : null} />
        <ToolButton id="modify.shell" label="Shell" active={featureType === 'shell'} />
        <ToolButton id="modify.combine" label="Combine" active={featureType === 'combine'} />
        <ToolButton id="modify.move" label="Move" active={featureType === 'move'} />
      </Group>
      <Group label="Insert">
        <ToolButton id="insert.component" label="Component" active={library} />
        <ToolButton id="insert.import" label="Import" />
        <ToolButton id="insert.url" label="From URL" />
      </Group>
      <Group label="Assemble">
        <ToolButton id="assemble.joint" label="Joint" active={featureType === 'joint'} />
        <ToolButton id="insert.assembly" label="Assembly" />
      </Group>
      <Group label="Construct">
        <ToolButton id="create.plane" label="Offset Plane" active={featureType === 'plane'} />
      </Group>
      <Group label="Inspect">
        <ToolButton id="inspect.measure" label="Measure" active={mode === 'measure'} />
        <ToolButton id="inspect.section" label="Section" active={section} />
        <ToolButton id="inspect.interference" label="Interference" active={inter} />
        <ToolButton id="view.bom" label="BOM" />
      </Group>
      <Group label="View">
        <ToolButton id="view.fit" label="Fit" />
        <ToolButton id="view.home" label="Home" />
        <ToolButton id="view.projection" label="Projection" />
      </Group>
      <Group label="Export">
        <ToolButton id="export.step" label="STEP" />
        <ToolButton id="export.stl" label="STL" />
        <ToolButton id="export.3mf" label="3MF" />
      </Group>
    </div>
  );
}

