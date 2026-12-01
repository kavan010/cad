import { buildBom, exportBomCsv } from '../state/bom';
import { setState, useApp } from '../state/store';
import { Icon } from './icons';

export function BomDialog() {
  const open = useApp((s) => s.dialog === 'bom');
  const regen = useApp((s) => s.regen);
  if (!open) return null;
  void regen;
  const rows = buildBom();
  const total = rows.reduce((s, r) => s + (r.mass ?? 0) * r.qty, 0);
  return (
    <div className="modal-back" onMouseDown={() => setState({ dialog: null })}>
      <div className="bom-dlg" onMouseDown={(e) => e.stopPropagation()}>
        <div className="imp-head">
          <Icon name="bom" size={17} />
          <b>Bill of materials</b>
          <span className="muted">{rows.reduce((s, r) => s + r.qty, 0)} items · {rows.length} lines</span>
          <span style={{ flex: 1 }} />
          <button className="btn small" onClick={exportBomCsv}>
            <Icon name="download" size={13} /> CSV
          </button>
          <button className="icon-btn" onClick={() => setState({ dialog: null })}>
            <Icon name="close" size={14} />
          </button>
        </div>
        <div className="bom-scroll">
          <table className="bom">
            <thead>
              <tr>
                <th>#</th>
                <th>Qty</th>
                <th>Name</th>
                <th>Manufacturer</th>
                <th>Part number</th>
                <th>Data</th>
                <th>Unit mass</th>
                <th>Link</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.item} title={r.instances.join(', ')}>
                  <td>{r.item}</td>
                  <td>{r.qty}</td>
                  <td>{r.name}</td>
                  <td>{r.manufacturer}</td>
                  <td className="mono">{r.mpn}</td>
                  <td>{r.verification}</td>
                  <td>{r.mass === null ? '—' : `${r.mass.toFixed(r.mass < 10 ? 2 : 1)} g${r.massSource === 'computed' ? '*' : ''}`}</td>
                  <td>
                    {r.datasheet && (
                      <a href={r.datasheet} target="_blank" rel="noreferrer noopener">
                        <Icon name="link" size={13} />
                      </a>
                    )}
                  </td>
                </tr>
              ))}
              {!rows.length && (
                <tr>
                  <td colSpan={8} className="muted">
                    No components or bodies yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <div className="muted small" style={{ padding: '6px 12px' }}>
          Total mass ≈ {total.toFixed(1)} g · * computed from volume × material density
        </div>
      </div>
    </div>
  );
}
