import { get, set } from 'idb-keyval';
import {
  AmbientLight,
  BufferAttribute,
  BufferGeometry,
  DirectionalLight,
  DoubleSide,
  Group,
  HemisphereLight,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshStandardMaterial,
  OrthographicCamera,
  Scene,
  SRGBColorSpace,
  Vector3,
  WebGLRenderer,
} from 'three';
import type { V3 } from '../core/math';
import type { BodyMesh } from '../kernel/protocol';

// Component thumbnails: rendered once from the kernel's B-rep meshes with a
// shared offscreen renderer, cached in memory and IndexedDB.

const SIZE = 160;
const VERSION = 3;

let renderer: WebGLRenderer | null = null;
const mem = new Map<string, string>();
const pending = new Map<string, Promise<string | null>>();
let chain: Promise<unknown> = Promise.resolve();

function getRenderer(): WebGLRenderer | null {
  if (renderer) return renderer;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = SIZE;
    renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(1);
    renderer.setSize(SIZE, SIZE, false);
    renderer.outputColorSpace = SRGBColorSpace;
    renderer.setClearColor(0x000000, 0);
    return renderer;
  } catch {
    return null;
  }
}

export interface PreviewParts {
  parts: { mesh: BodyMesh; color: string | null }[];
  bbox: [V3, V3];
}

/** Build a three.js group for preview meshes (shared by thumbnails and the 3D preview). */
export function previewGroup(p: PreviewParts, edgeColor = 0x1c1f24): Group {
  const g = new Group();
  for (const part of p.parts) {
    const geom = new BufferGeometry();
    geom.setAttribute('position', new BufferAttribute(part.mesh.positions, 3));
    geom.setAttribute('normal', new BufferAttribute(part.mesh.normals, 3));
    geom.setIndex(new BufferAttribute(part.mesh.indices, 1));
    const mat = new MeshStandardMaterial({ color: part.color ?? '#aab2bd', roughness: 0.48, metalness: 0.15, side: DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
    g.add(new Mesh(geom, mat));
    if (part.mesh.edgePositions.length) {
      const eg = new BufferGeometry();
      eg.setAttribute('position', new BufferAttribute(part.mesh.edgePositions, 3));
      g.add(new LineSegments(eg, new LineBasicMaterial({ color: edgeColor, transparent: true, opacity: 0.55 })));
    }
  }
  return g;
}

/** Isometric-ish camera framing a bounding box. */
export function frameCamera(cam: OrthographicCamera, bbox: [V3, V3], dir = new Vector3(1, -1.25, 0.95).normalize(), margin = 1.12) {
  const c = new Vector3((bbox[0][0] + bbox[1][0]) / 2, (bbox[0][1] + bbox[1][1]) / 2, (bbox[0][2] + bbox[1][2]) / 2);
  const r = Math.max(1e-3, new Vector3(bbox[1][0] - bbox[0][0], bbox[1][1] - bbox[0][1], bbox[1][2] - bbox[0][2]).length() / 2);
  const h = r * margin;
  cam.left = -h;
  cam.right = h;
  cam.top = h;
  cam.bottom = -h;
  cam.near = 0.01 * r;
  cam.far = 100 * r;
  cam.up.set(0, 0, 1);
  cam.position.copy(c).addScaledVector(dir, r * 4);
  cam.lookAt(c);
  cam.updateProjectionMatrix();
}

export function lights(scene: Scene) {
  scene.add(new HemisphereLight(0xffffff, 0x445566, 1.4));
  scene.add(new AmbientLight(0xffffff, 0.25));
  const key = new DirectionalLight(0xffffff, 1.6);
  key.position.set(-1, -2, 3);
  const rim = new DirectionalLight(0xdfe8ff, 0.6);
  rim.position.set(2, 1, -1);
  scene.add(key, rim);
}

function render(p: PreviewParts): string | null {
  const r = getRenderer();
  if (!r) return null;
  const scene = new Scene();
  lights(scene);
  const g = previewGroup(p);
  scene.add(g);
  const cam = new OrthographicCamera();
  frameCamera(cam, p.bbox);
  r.render(scene, cam);
  const url = r.domElement.toDataURL('image/webp', 0.85);
  g.traverse((o) => {
    const m = o as Mesh;
    m.geometry?.dispose();
    (m.material as { dispose?: () => void } | undefined)?.dispose?.();
  });
  return url;
}

export function cachedThumb(key: string): string | undefined {
  return mem.get(key);
}

/**
 * Thumbnail for a component (memory → IndexedDB → render). `load` produces
 * the preview meshes when a render is needed. Renders are serialised.
 */
export function thumbnail(key: string, load: () => Promise<PreviewParts>): Promise<string | null> {
  const hit = mem.get(key);
  if (hit) return Promise.resolve(hit);
  let p = pending.get(key);
  if (p) return p;
  const idbKey = `cthumb:${VERSION}:${key}`;
  p = (async () => {
    try {
      const stored = await get<string>(idbKey);
      if (stored) {
        mem.set(key, stored);
        return stored;
      }
    } catch {
      /* no IndexedDB */
    }
    const job = chain.then(async () => {
      const parts = await load();
      return render(parts);
    });
    chain = job.catch(() => null);
    const url = await job.catch(() => null);
    if (url) {
      mem.set(key, url);
      set(idbKey, url).catch(() => {});
    }
    return url;
  })();
  pending.set(key, p);
  p.finally(() => pending.delete(key));
  return p;
}
