import { Component, type ReactNode } from 'react';

// Last-resort error screen: a crash must never leave a blank page.

async function resetLocalData() {
  if (!confirm('Clear CADGOD preferences and designs saved in this browser? Designs in the shared gallery are not affected.')) return;
  try {
    for (const k of Object.keys(localStorage)) if (k.startsWith('cadgod')) localStorage.removeItem(k);
    sessionStorage.clear();
    await new Promise<void>((res) => {
      const r = indexedDB.deleteDatabase('keyval-store');
      r.onsuccess = r.onerror = r.onblocked = () => res();
    });
  } finally {
    location.href = location.pathname;
  }
}

export function CrashScreen({ error }: { error: unknown }) {
  const msg = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  const stack = error instanceof Error ? (error.stack ?? '') : '';
  return (
    <div style={{ position: 'fixed', inset: 0, display: 'grid', placeItems: 'center', background: '#16181c', color: '#e6e8eb', font: '13px Inter, system-ui, sans-serif', padding: 24 }}>
      <div style={{ maxWidth: 640, width: '100%' }}>
        <h2 style={{ margin: '0 0 8px', fontSize: 18 }}>CADGOD could not start</h2>
        <p style={{ margin: '0 0 12px', color: '#9aa1ab' }}>Something went wrong while loading. The details below help fix it.</p>
        <pre style={{ whiteSpace: 'pre-wrap', background: '#0e0f12', border: '1px solid #2b2f36', borderRadius: 6, padding: 12, maxHeight: 260, overflow: 'auto', fontSize: 11.5, userSelect: 'text' }}>
          {msg}
          {stack ? '\n\n' + stack : ''}
        </pre>
        <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
          <button style={btn(true)} onClick={() => location.reload()}>
            Reload
          </button>
          <button style={btn(false)} onClick={() => void resetLocalData()}>
            Reset saved data in this browser
          </button>
        </div>
      </div>
    </div>
  );
}

const btn = (primary: boolean) => ({
  height: 30,
  padding: '0 14px',
  borderRadius: 4,
  border: primary ? '0' : '1px solid #3a3f47',
  background: primary ? '#3d8bfd' : '#23262c',
  color: '#fff',
  cursor: 'pointer',
});

export class ErrorBoundary extends Component<{ children: ReactNode }, { error: unknown }> {
  state = { error: null as unknown };
  static getDerivedStateFromError(error: unknown) {
    return { error };
  }
  componentDidCatch(error: unknown) {
    console.error('[cadgod] crashed', error);
  }
  render() {
    return this.state.error ? <CrashScreen error={this.state.error} /> : this.props.children;
  }
}
