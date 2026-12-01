import '@fontsource-variable/inter';
import './styles/app.css';
import { createRoot } from 'react-dom/client';
import { kernel } from './engine/kernelClient';
import { openDocument, scheduleRegen } from './state/doc';
import { loadDocument } from './state/persist';
import { cloudLoad } from './state/cloud';
import { setState } from './state/store';
import { App } from './ui/App';
import { CrashScreen, ErrorBoundary } from './ui/Crash';
import { loadUserLibrary } from './library/userLibrary';
import { loadCommunityLibrary } from './library/community';

// Boot: start the geometry kernel immediately (it compiles ~23 MB of WASM),
// restore the last design, then render.

const t0 = performance.now();
kernel()
  .readyPromise.then((ms) => {
    setState({ kernelState: 'ready', kernelMessage: `Geometry kernel ready (${Math.round(ms)} ms)` });
    console.info(`[cadgod] OpenCascade ready in ${Math.round(performance.now() - t0)} ms`);
    scheduleRegen();
  })
  .catch((e: Error) => {
    setState({ kernelState: 'error', kernelMessage: `The geometry kernel failed to load: ${e.message}` });
  });

async function restore() {
  const params = new URLSearchParams(location.search);
  // shared link: ?p=<project id> opens that project from the public gallery
  const shared = params.get('p');
  if (shared) {
    const d = (await cloudLoad(shared)) ?? (await loadDocument(shared).catch(() => null));
    if (d) return openDocument(d);
  }
}

void loadUserLibrary();
void loadCommunityLibrary();

const root = createRoot(document.getElementById('root')!);
let mounted = false;
const mount = () => {
  if (mounted) return;
  mounted = true;
  try {
    root.render(
      <ErrorBoundary>
        <App />
      </ErrorBoundary>,
    );
  } catch (e) {
    root.render(<CrashScreen error={e} />);
  }
};
// never wait forever on storage / network before showing the app
setTimeout(mount, 4000);
void restore()
  .catch((e) => console.error('[cadgod] restore failed', e))
  .finally(mount);
