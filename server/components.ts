import type { IncomingMessage, ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import type { StoreEnv } from './projects.js';

// ---------------------------------------------------------------------------
// Community component submissions (Supabase Storage, server-side only).
//   GET    /api/components            approved components (+ ?mine=<client> pending)
//   GET    /api/components?status=pending   review queue (reviewer token)
//   POST   /api/components            submit (always enters as "pending")
//   PATCH  /api/components/:id        approve / reject (reviewer token)
//   DELETE /api/components/:id        remove (reviewer token)
// Reviewers authenticate with COMPONENT_REVIEW_TOKEN. Submissions are never
// listed publicly before review, and every listed item stays labelled
// "community" data in the client.
// ---------------------------------------------------------------------------

const BUCKET = 'components';
const ID_RE = /^[a-z0-9-]{8,40}$/;
const CLIENT_RE = /^[a-z0-9]{6,40}$/;
const MAX_BODY = 3.5 * 1024 * 1024;

export interface ComponentEnv extends StoreEnv {
  reviewToken: string;
}

export interface Submission {
  id: string;
  status: 'pending' | 'approved' | 'rejected';
  submittedAt: number;
  /** Anonymous per-browser id (lets submitters see their pending items). */
  submitter: string;
  note: string;
  spec: Record<string, unknown>;
  geometry: Record<string, unknown>;
  review?: { at: number; notes: string; status: 'approved' | 'rejected' };
}

function sb(env: StoreEnv, path: string, init: RequestInit = {}) {
  return fetch(`${env.url}/storage/v1/${path}`, { ...init, headers: { apikey: env.key, Authorization: `Bearer ${env.key}`, ...(init.headers ?? {}) } });
}

let bucketReady = false;
async function ensureBucket(env: StoreEnv) {
  if (bucketReady) return;
  const r = await sb(env, `bucket/${BUCKET}`);
  if (r.status !== 200) {
    await sb(env, 'bucket', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: BUCKET, name: BUCKET, public: false, file_size_limit: 8 * 1024 * 1024 }) });
  }
  bucketReady = true;
}

async function put(env: StoreEnv, path: string, data: unknown) {
  const r = await sb(env, `object/${BUCKET}/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-upsert': 'true', 'cache-control': 'no-cache' }, body: JSON.stringify(data) });
  if (!r.ok) throw new Error(`storage write failed (${r.status})`);
}

async function getItem(env: StoreEnv, id: string): Promise<Submission | null> {
  const r = await sb(env, `object/${BUCKET}/items/${id}.json`, { headers: { 'cache-control': 'no-cache' } });
  if (r.status === 404 || r.status === 400) return null;
  if (!r.ok) throw new Error(`storage read failed (${r.status})`);
  return (await r.json()) as Submission;
}

async function listItems(env: StoreEnv): Promise<Submission[]> {
  const r = await sb(env, `object/list/${BUCKET}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prefix: 'items', limit: 300, sortBy: { column: 'updated_at', order: 'desc' } }) });
  if (!r.ok) throw new Error(`storage list failed (${r.status})`);
  const files = (await r.json()) as { name: string }[];
  const all = await Promise.all(files.filter((f) => f.name.endsWith('.json')).map((f) => getItem(env, f.name.replace(/\.json$/, '')).catch(() => null)));
  return all.filter((x): x is Submission => !!x);
}

const send = (res: ServerResponse, status: number, body: unknown) => {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
};

function readBody(req: IncomingMessage): Promise<string> {
  const pre = (req as IncomingMessage & { body?: unknown }).body;
  if (pre !== undefined) return Promise.resolve(typeof pre === 'string' ? pre : JSON.stringify(pre));
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) reject(new Error('Submission too large'));
      else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');
const httpUrl = (v: unknown) => (typeof v === 'string' && /^https?:\/\/[^\s]{3,500}$/i.test(v) ? v : undefined);

/** Keep only the fields the client understands, with sane sizes. */
export function sanitizeSubmission(body: { spec?: Record<string, unknown>; geometry?: Record<string, unknown>; note?: unknown }): { spec: Record<string, unknown>; geometry: Record<string, unknown> } {
  const s = body.spec ?? {};
  const g = body.geometry ?? {};
  const name = str(s.name, 120).trim();
  if (!name) throw new Error('A component name is required');
  const category = str(s.category, 120).trim() || 'Community/Uncategorised';
  const parts = Array.isArray(s.parts) ? (s.parts as unknown[]).slice(0, 200) : [];
  const kind = g.kind;
  if (kind !== 'recipe' && kind !== 'file') throw new Error('Geometry must be a recipe or an embedded file');
  if (kind === 'recipe' && !parts.length) throw new Error('Recipe components need at least one part');
  if (kind === 'file') {
    if (!['step', 'brep', 'mesh', 'iges'].includes(String(g.format))) throw new Error('Unsupported geometry format');
    if (typeof g.data !== 'string' || !g.data) throw new Error('Missing geometry data');
  }
  const links = (s.links ?? {}) as Record<string, unknown>;
  const lic = (s.license ?? {}) as Record<string, unknown>;
  if (!str(lic.name, 200)) throw new Error('State the licence of the submitted data');
  const dims = Array.isArray(s.dims)
    ? (s.dims as Record<string, unknown>[]).slice(0, 80).map((d) => ({ key: str(d.key, 40), label: str(d.label, 80), value: typeof d.value === 'number' ? d.value : str(d.value, 80), unit: str(d.unit, 8), status: 'community', ...(d.src ? { src: str(d.src, 40) } : {}), ...(d.note ? { note: str(d.note, 300) } : {}) }))
    : [];
  const sources = Array.isArray(s.sources) ? (s.sources as Record<string, unknown>[]).slice(0, 12).map((x) => ({ id: str(x.id, 40) || 'src', title: str(x.title, 200), kind: 'community', ...(httpUrl(x.url) ? { url: httpUrl(x.url) } : {}), ...(x.where ? { where: str(x.where, 120) } : {}) })) : [];
  return {
    spec: {
      ref: 'community',
      version: 1,
      name,
      category: category.includes('/') ? category : `Community/${category}`,
      manufacturer: str(s.manufacturer, 120),
      mpn: str(s.mpn, 80),
      description: str(s.description, 600),
      tags: Array.isArray(s.tags) ? (s.tags as unknown[]).slice(0, 20).map((t) => str(t, 40)) : [],
      // community data is always labelled as such, whatever the submitter claims
      verification: 'community',
      fidelity: ['envelope', 'simplified', 'detailed', 'exact'].includes(String(s.fidelity)) ? s.fidelity : 'simplified',
      dims,
      links: { ...(httpUrl(links.datasheet) ? { datasheet: httpUrl(links.datasheet) } : {}), ...(httpUrl(links.product) ? { product: httpUrl(links.product) } : {}), ...(httpUrl(links.cad) ? { cad: httpUrl(links.cad) } : {}) },
      sources,
      license: { id: str(lic.id, 40) || 'unspecified', name: str(lic.name, 200), ...(httpUrl(lic.url) ? { url: httpUrl(lic.url) } : {}), ...(lic.attribution ? { attribution: str(lic.attribution, 300) } : {}), redistributable: lic.redistributable === true },
      notes: Array.isArray(s.notes) ? (s.notes as unknown[]).slice(0, 10).map((n) => str(n, 300)) : [],
      parts,
      interfaces: typeof s.interfaces === 'object' && s.interfaces ? s.interfaces : {},
    },
    geometry: kind === 'recipe' ? { kind: 'recipe' } : { kind: 'file', format: g.format, data: g.data, hash: str(g.hash, 64) },
  };
}

export async function componentsHandler(req: IncomingMessage, res: ServerResponse, env: ComponentEnv) {
  try {
    if (!env.url || !env.key) return send(res, 503, { error: 'Community storage is not configured' });
    const url = new URL(req.url ?? '/', 'http://x');
    const m = url.pathname.replace(/\/+$/, '').match(/\/api\/components(?:\/([^/]+))?$/);
    if (!m) return send(res, 404, { error: 'Not found' });
    const id = m[1] ? decodeURIComponent(m[1]) : null;
    if (id !== null && !ID_RE.test(id)) return send(res, 400, { error: 'Invalid id' });
    const reviewer = !!env.reviewToken && req.headers['x-review-token'] === env.reviewToken;
    await ensureBucket(env);
    const method = req.method ?? 'GET';
    if (!id && method === 'GET') {
      const all = await listItems(env);
      const status = url.searchParams.get('status');
      const mine = url.searchParams.get('mine');
      if (status === 'pending') {
        if (!reviewer) return send(res, 403, { error: 'Reviewer token required' });
        return send(res, 200, { components: all.filter((x) => x.status === 'pending') });
      }
      const visible = all.filter((x) => x.status === 'approved' || (mine && CLIENT_RE.test(mine) && x.submitter === mine && x.status === 'pending'));
      return send(res, 200, { components: visible });
    }
    if (!id && method === 'POST') {
      const body = JSON.parse(await readBody(req)) as { spec?: Record<string, unknown>; geometry?: Record<string, unknown>; submitter?: unknown; note?: unknown };
      const clean = sanitizeSubmission(body);
      const submitter = typeof body.submitter === 'string' && CLIENT_RE.test(body.submitter) ? body.submitter : 'anonymous';
      const item: Submission = { id: randomUUID().replace(/-/g, '').slice(0, 20), status: 'pending', submittedAt: Date.now(), submitter, note: str(body.note, 600), ...clean };
      await put(env, `items/${item.id}.json`, item);
      return send(res, 201, { id: item.id, status: item.status });
    }
    if (id && (method === 'PATCH' || method === 'DELETE')) {
      if (!env.reviewToken) return send(res, 403, { error: 'Review is not configured on this server (COMPONENT_REVIEW_TOKEN)' });
      if (!reviewer) return send(res, 403, { error: 'Reviewer token required' });
      const item = await getItem(env, id);
      if (!item) return send(res, 404, { error: 'Not found' });
      if (method === 'DELETE') {
        await sb(env, `object/${BUCKET}`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prefixes: [`items/${id}.json`] }) });
        return send(res, 200, { ok: true });
      }
      const body = JSON.parse(await readBody(req)) as { status?: string; notes?: unknown };
      if (body.status !== 'approved' && body.status !== 'rejected') return send(res, 400, { error: 'status must be approved or rejected' });
      const next: Submission = { ...item, status: body.status, review: { at: Date.now(), notes: str(body.notes, 600), status: body.status } };
      await put(env, `items/${id}.json`, next);
      return send(res, 200, { ok: true, status: next.status });
    }
    return send(res, 405, { error: 'Method not allowed' });
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'Bad request';
    return send(res, /^storage /.test(msg) ? 502 : 400, { error: msg });
  }
}

export function componentEnvFromProcess(): ComponentEnv {
  return { url: process.env.SUPABASE_URL ?? '', key: process.env.SUPABASE_SECRET_KEY ?? '', reviewToken: process.env.COMPONENT_REVIEW_TOKEN ?? '' };
}
