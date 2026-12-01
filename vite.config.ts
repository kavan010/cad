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

// Same for the community component submissions (/api/components).
function componentsApi(): Plugin {
  const attach = (server: ViteDevServer | PreviewServer, load: () => Promise<{ componentsHandler: (req: IncomingMessage, res: ServerResponse, env: { url: string; key: string; reviewToken: string }) => Promise<void> }>) => {
    const env = loadEnv('development', process.cwd(), '');
    server.middlewares.use((req, res, next) => {
      if (!req.url?.startsWith('/api/components')) return next();
      load()
        .then((m) => m.componentsHandler(req, res, { url: env.SUPABASE_URL ?? '', key: env.SUPABASE_SECRET_KEY ?? '', reviewToken: env.COMPONENT_REVIEW_TOKEN ?? '' }))
        .catch(next);
    });
  };
  return {
    name: 'cadgod-components-api',
    configureServer(server) {
      attach(server, () => server.ssrLoadModule('/server/components.ts') as never);
    },
    configurePreviewServer(server) {
      attach(server, () => import('./server/components.ts') as never);
    },
  };
}

// CAD agent (/api/agent/*): model calls run server-side with keys from .env.local
// (ANTHROPIC_API_KEY, optional OPENAI_API_KEY / OPENAI_BASE_URL / OPENAI_MODELS).
function agentApi(): Plugin {
  type Handler = { agentHandler: (req: IncomingMessage, res: ServerResponse, env: unknown) => Promise<void> };
  const attach = (server: ViteDevServer | PreviewServer, load: () => Promise<Handler>) => {
    server.middlewares.use((req, res, next) => {
      if (!req.url?.startsWith('/api/agent/')) return next();
      // re-read on every request so a key added to .env.local works without a restart
      const env = loadEnv('development', process.cwd(), '');
      load()
        .then((m) =>
          m.agentHandler(req, res, {
            anthropicKey: env.ANTHROPIC_API_KEY ?? '',
            openaiKey: env.OPENAI_API_KEY ?? '',
            openaiBase: env.OPENAI_BASE_URL || 'https://api.openai.com/v1',
            openaiModels: env.OPENAI_MODELS ?? '',
            accessToken: env.AGENT_ACCESS_TOKEN ?? '',
            allowMock: true,
          }),
        )
        .catch(next);
    });
  };
  return {
    name: 'cadgod-agent-api',
    configureServer(server) {
      attach(server, () => server.ssrLoadModule('/server/agent.ts') as never);
    },
    configurePreviewServer(server) {
      attach(server, () => import('./server/agent.ts') as never);
    },
  };
}

export default defineConfig({
  plugins: [react(), projectsApi(), componentsApi(), agentApi()],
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
