import { useEffect, useMemo, useState } from 'react';
import type { ComponentNode } from '../doc/types';
import { FORMAT_LABEL } from '../exchange/detect';
import { assemblies, previewMeshes } from '../state/components';
import { closeImport, importSession, MESH_UNIT_MM, onImportChange, patchItem, patchSession, requestOf, runImport, type ImportItem, type MeshUnit } from '../state/importer';
import { useApp } from '../state/store';
import { Icon } from './icons';
import { PartPreview } from './PartPreview';

function useImport() {
  const [, force] = useState(0);
  useEffect(() => onImportChange(() => force((n) => n + 1)), []);
  return importSession();
}

const kb = (n: number) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

function Tree({ node, depth = 0 }: { node: ComponentNode; depth?: number }) {
  const [open, setOpen] = useState(depth < 2);
  return (
    <div className="itree">
      <div className="itree-row" style={{ paddingLeft: depth * 14 }} onClick={() => setOpen(!open)}>
        {node.children.length ? <Icon name={open ? 'chevronDown' : 'chevronRight'} size={11} /> : <span style={{ width: 11 }} />}
        <Icon name={node.children.length ? 'assembly' : 'component'} size={13} />
        <span>{node.name}</span>
        {node.meta?.partNumber && <span className="muted"> · {node.meta.partNumber}</span>}
      </div>
      {open && node.children.map((c, i) => <Tree key={i} node={c} depth={depth + 1} />)}
    </div>
  );
}

function Preview({ it, parent }: { it: ImportItem; parent: string | null }) {
  const req = useMemo(() => (it.status === 'ready' && it.format !== 'dxf' ? requestOf(it, parent) : null), [it.id, it.status, it.meshUnit]);
  if (!req) return <div className="imp-nopreview">{it.format === 'dxf' ? 'DXF geometry goes into a sketch' : it.status === 'reading' ? 'Reading…' : 'No preview'}</div>;
  return <PartPreview load={() => previewMeshes(req)} deps={[it.id, it.meshUnit]} height={240} />;
}

export function ImportDialog() {
  const s = useImport();
  const hasDoc = useApp((x) => !!x.doc && !x.showHome);
  if (!s) return null;
  const sel = s.items.find((x) => x.id === s.selected) ?? s.items[0];
  const ready = s.items.filter((x) => x.include && x.status === 'ready');
  const reading = s.items.some((x) => x.status === 'reading');
  const asms = assemblies();
  return (
    <div className="modal-back" onMouseDown={() => !s.busy && closeImport()}>
      <div className="import-dlg" onMouseDown={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
        <div className="imp-head">
          <Icon name="importFile" size={18} />
          <b>Import {s.items.length > 1 ? `${s.items.length} files` : 'file'}</b>
          <span style={{ flex: 1 }} />
          <button className="icon-btn" onClick={closeImport} title="Cancel">
            <Icon name="close" size={14} />
          </button>
        </div>
        <div className="imp-body">
          <div className="imp-files">
            {s.items.map((it) => (
              <div key={it.id} className={`imp-file${it.id === sel?.id ? ' on' : ''}${it.status === 'error' ? ' err' : ''}`} onClick={() => patchSession({ selected: it.id })}>
                <input type="checkbox" checked={it.include} disabled={it.status !== 'ready'} onChange={(e) => patchItem(it.id, { include: e.target.checked })} onClick={(e) => e.stopPropagation()} />
                <div className="grow">
                  <div className="imp-name">
                    <span className={`fmt ${it.format}`}>{it.status === 'reading' ? '…' : FORMAT_LABEL[it.format]}</span>
                    {it.name}
                  </div>
                  <div className="imp-sum">{it.status === 'error' ? it.error : it.summary}</div>
                </div>
                <span className="muted">{it.size ? kb(it.size) : ''}</span>
              </div>
            ))}
          </div>
          {sel && (
            <div className="imp-detail">
              <Preview it={sel} parent={s.parent} />
              {sel.status === 'error' && (
                <div className="msg err">
                  <Icon name="error" size={15} />
                  <div>{sel.error}</div>
                </div>
              )}
              {sel.warnings.map((w, i) => (
                <div key={i} className="msg warn">
                  <Icon name="warning" size={15} />
                  <div>{w}</div>
                </div>
              ))}
              {sel.meshes && (
                <div className="field">
                  <label>Units in file</label>
                  <div className="seg">
                    {(Object.keys(MESH_UNIT_MM) as MeshUnit[]).map((u) => (
                      <button key={u} className={sel.meshUnit === u ? 'on' : ''} onClick={() => patchItem(sel.id, { meshUnit: u })}>
                        {u}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {sel.step && (
                <div className="imp-meta">
                  {sel.step.structure.header.originatingSystem && <div>Created with: {sel.step.structure.header.originatingSystem}</div>}
                  {sel.step.structure.header.schema && <div>Schema: {sel.step.structure.header.schema}</div>}
                  <div>Units: {sel.step.structure.unitMm === 1 ? 'millimetre' : sel.step.structure.unitMm === 25.4 ? 'inch (converted to mm)' : `${sel.step.structure.unitMm} mm`}</div>
                </div>
              )}
              {sel.tree && (
                <div className="imp-tree">
                  <div className="spec-h">Assembly structure (names and nesting are kept)</div>
                  <Tree node={sel.tree} />
                </div>
              )}
              {sel.url && (
                <div className="imp-meta">
                  Source:{' '}
                  <a href={sel.url} target="_blank" rel="noreferrer noopener">
                    {sel.url}
                  </a>
                </div>
              )}
            </div>
          )}
        </div>
        <div className="imp-foot">
          <div className="seg">
            <button className={s.mode === 'insert' ? 'on' : ''} disabled={!hasDoc} onClick={() => patchSession({ mode: 'insert' })}>
              Insert into this design
            </button>
            <button className={s.mode === 'newDesign' ? 'on' : ''} onClick={() => patchSession({ mode: 'newDesign' })}>
              Open as new design{ready.length > 1 ? 's' : ''}
            </button>
          </div>
          {s.mode === 'insert' && asms.length > 0 && (
            <select value={s.parent ?? ''} onChange={(e) => patchSession({ parent: e.target.value || null })}>
              <option value="">Top level</option>
              {asms.map((a) => (
                <option key={a.id} value={a.id}>
                  Into {a.name}
                </option>
              ))}
            </select>
          )}
          {s.mode === 'insert' && ready.length > 1 && (
            <label className="toggle">
              <input type="checkbox" checked={s.arrange} onChange={(e) => patchSession({ arrange: e.target.checked })} />
              Arrange side by side
            </label>
          )}
          <span style={{ flex: 1 }} />
          <button className="btn" onClick={closeImport}>
            Cancel
          </button>
          <button className="btn primary" disabled={!ready.length || reading || s.busy} onClick={() => void runImport()}>
            <Icon name="check" size={15} />
            {s.busy ? 'Importing…' : s.mode === 'insert' && ready.length === 1 && !ready[0].tree && ready[0].format !== 'dxf' ? 'Place' : `Import ${ready.length || ''}`}
          </button>
        </div>
      </div>
    </div>
  );
}

export function UrlImportPrompt({ onClose }: { onClose: () => void }) {
  const [url, setUrl] = useState('');
  return (
    <div className="modal-back" onMouseDown={onClose}>
      <div className="url-dlg" onMouseDown={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
        <div className="imp-head">
          <Icon name="globe" size={17} />
          <b>Import from URL</b>
        </div>
        <input
          autoFocus
          className="vinput"
          placeholder="https://… direct link to a .step / .stl / .3mf / .obj / .iges / .dxf file"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && url.trim()) {
              onClose();
              void import('../state/importer').then((m) => m.importFromUrl(url));
            }
            if (e.key === 'Escape') onClose();
          }}
        />
        <div className="muted small">GitHub and GitLab file pages are converted to raw downloads automatically. Sites that block cross-origin downloads need the file to be downloaded first.</div>
        <div className="btn-row">
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn primary"
            disabled={!url.trim()}
            onClick={() => {
              onClose();
              void import('../state/importer').then((m) => m.importFromUrl(url));
            }}
          >
            Import
          </button>
        </div>
      </div>
    </div>
  );
}
