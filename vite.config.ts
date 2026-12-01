import { defineConfig, loadEnv, type Plugin, type ViteDevServer, type PreviewServer } from 'vite';
import react from '@vitejs/plugin-react';
import type { IncomingMessage, ServerResponse } from 'node:http';

// Serves /api/projects locally with the same handler Vercel deploys from /api,
// reading SUPABASE_URL / SUPABASE_SECRET_KEY from .env.local (never bundled).
function projectsApi(): Plugin {
  const attach = (server: ViteDevServer | PreviewServer, load: () => Promise<{ projectsHandler: (req: IncomingMessage, res: ServerResponse, env: { url: string; key: string }) => Promise<void> }>) => {
    const env = loadEnv('development', process.cwd(), '');
    server.middlewares.use((req, res, next) => {
      if (!req.url?.startsWith('/api/projects')) return next();
      load()
        .then((m) => m.projectsHandler(req, res, { url: env.SUPABASE_URL ?? '', key: env.SUPABASE_SECRET_KEY ?? '' }))
        .catch(next);
    });
  };
  return {
    name: 'cadgod-projects-api',
    configureServer(server) {
      attach(server, () => server.ssrLoadModule('/server/projects.ts') as never);
    },
    configurePreviewServer(server) {
      attach(server, () => import('./server/projects.ts') as never);
    },
  };
}

export default defineConfig({
  plugins: [react(), projectsApi()],
  worker: {
    format: 'es',
  },
  optimizeDeps: {
    // the OpenCascade module locates its .wasm relative to itself
    exclude: ['replicad-opencascadejs'],
  },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 4000,
  },
  server: {
    port: 5173,
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    testTimeout: 60000,
  },
});
