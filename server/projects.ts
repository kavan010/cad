import type { IncomingMessage, ServerResponse } from 'node:http';

// Public project storage backed by Supabase Storage. Runs server-side only
// (Vercel function / Vite dev middleware) so the secret key never reaches the
// browser. Layout in the private "projects" bucket:
//   docs/<id>.json  full design document
//   meta/<id>.json  { id, name, modified, features, thumb } for the gallery

export interface StoreEnv {
  url: string;
  key: string;
}

export interface ProjectMeta {
  id: string;
  name: string;
  modified: number;
  features: number;
  thumb?: string;
}

const BUCKET = 'projects';
const ID_RE = /^[a-z0-9]{6,40}$/;
const MAX_BODY = 4 * 1024 * 1024;

export function envFromProcess(): StoreEnv {
  return { url: process.env.SUPABASE_URL ?? '', key: process.env.SUPABASE_SECRET_KEY ?? '' };
}

function sb(env: StoreEnv, path: string, init: RequestInit = {}) {
  return fetch(`${env.url}/storage/v1/${path}`, {
    ...init,
    headers: { apikey: env.key, Authorization: `Bearer ${env.key}`, ...(init.headers ?? {}) },
  });
}

let bucketReady = false;
async function ensureBucket(env: StoreEnv) {
  if (bucketReady) return;
  const r = await sb(env, `bucket/${BUCKET}`);
  if (r.status !== 200) {
    await sb(env, 'bucket', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: BUCKET, name: BUCKET, public: false, file_size_limit: 20 * 1024 * 1024 }),
    });
  }
  bucketReady = true;
}

async function putJson(env: StoreEnv, path: string, data: unknown) {
  const r = await sb(env, `object/${BUCKET}/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-upsert': 'true', 'cache-control': 'no-cache' },
    body: JSON.stringify(data),
  });
  if (!r.ok) throw new Error(`storage write failed (${r.status})`);
}

async function getJson<T>(env: StoreEnv, path: string): Promise<T | null> {
  const r = await sb(env, `object/${BUCKET}/${path}`, { headers: { 'cache-control': 'no-cache' } });
  if (r.status === 404 || r.status === 400) return null;
  if (!r.ok) throw new Error(`storage read failed (${r.status})`);
  return (await r.json()) as T;
}

async function listMeta(env: StoreEnv, limit = 120): Promise<ProjectMeta[]> {
  const r = await sb(env, `object/list/${BUCKET}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prefix: 'meta', limit, sortBy: { column: 'updated_at', order: 'desc' } }),
  });
  if (!r.ok) throw new Error(`storage list failed (${r.status})`);
  const items = (await r.json()) as { name: string }[];
  const metas = await Promise.all(items.filter((i) => i.name.endsWith('.json')).map((i) => getJson<ProjectMeta>(env, `meta/${i.name}`).catch(() => null)));
  return metas.filter((m): m is ProjectMeta => !!m).sort((a, b) => b.modified - a.modified);
}

function readBody(req: IncomingMessage): Promise<string> {
  const pre = (req as IncomingMessage & { body?: unknown }).body;
  if (pre !== undefined) return Promise.resolve(typeof pre === 'string' ? pre : JSON.stringify(pre));
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) reject(new Error('Project too large'));
      else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function send(res: ServerResponse, status: number, body: unknown) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

/** Routes: GET /api/projects, GET|PUT|DELETE /api/projects/:id */
export async function projectsHandler(req: IncomingMessage, res: ServerResponse, env: StoreEnv) {
  try {
    if (!env.url || !env.key) return send(res, 503, { error: 'Cloud storage is not configured (SUPABASE_URL / SUPABASE_SECRET_KEY)' });
    const path = (req.url ?? '').split('?')[0].replace(/\/+$/, '');
    const m = path.match(/\/api\/projects(?:\/([^/]+))?$/);
    if (!m) return send(res, 404, { error: 'Not found' });
    const id = m[1] ? decodeURIComponent(m[1]) : null;
    if (id !== null && !ID_RE.test(id)) return send(res, 400, { error: 'Invalid project id' });
    await ensureBucket(env);
    const method = req.method ?? 'GET';
    if (!id) {
      if (method !== 'GET') return send(res, 405, { error: 'Method not allowed' });
      return send(res, 200, { projects: await listMeta(env) });
    }
    if (method === 'GET') {
      const doc = await getJson(env, `docs/${id}.json`);
      return doc ? send(res, 200, doc) : send(res, 404, { error: 'Project not found' });
    }
    if (method === 'PUT') {
      const body = JSON.parse(await readBody(req)) as { doc?: { id?: string; schema?: number; name?: string; modified?: number; features?: unknown[] }; thumb?: string };
      const doc = body.doc;
      if (!doc || doc.schema !== 1 || doc.id !== id || !Array.isArray(doc.features)) return send(res, 400, { error: 'Invalid design document' });
      const thumb = typeof body.thumb === 'string' && body.thumb.startsWith('data:image/') && body.thumb.length < 300_000 ? body.thumb : undefined;
      const prev = thumb ? null : await getJson<ProjectMeta>(env, `meta/${id}.json`);
      const meta: ProjectMeta = {
        id,
        name: String(doc.name ?? 'Untitled').slice(0, 120),
        modified: Number(doc.modified) || Date.now(),
        features: doc.features.length,
        thumb: thumb ?? prev?.thumb,
      };
      await putJson(env, `docs/${id}.json`, doc);
      await putJson(env, `meta/${id}.json`, meta);
      return send(res, 200, { ok: true, meta: { ...meta, thumb: undefined } });
    }
    if (method === 'DELETE') {
      await sb(env, `object/${BUCKET}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prefixes: [`docs/${id}.json`, `meta/${id}.json`] }),
      });
      return send(res, 200, { ok: true });
    }
    return send(res, 405, { error: 'Method not allowed' });
  } catch (e) {
    return send(res, 500, { error: e instanceof Error ? e.message : 'Server error' });
  }
}
