import {
  DoubleSide,
  NearestFilter,
  Scene,
  ShaderMaterial,
  UnsignedByteType,
  WebGLRenderTarget,
  type WebGLRenderer,
} from 'three';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import type { CameraController } from './camera';

// GPU picking: pickable objects are rendered with id-encoded colours into a
// tiny render target around the cursor (camera view offset), giving
// pixel-accurate, occlusion-aware picks with a forgiving radius for edges.

export type PickTarget =
  | { kind: 'face'; body: string; index: number }
  | { kind: 'edge'; body: string; index: number }
  | { kind: 'vertex'; body: string; index: number }
  | { kind: 'profile'; sketch: string; region: number }
  | { kind: 'sketch'; sketch: string; entity?: string }
  | { kind: 'plane'; plane: string };

export type PickKind = PickTarget['kind'];

export const PICK_SIZE = 17;

export function encodeId(id: number): [number, number, number] {
  return [(id & 255) / 255, ((id >> 8) & 255) / 255, ((id >> 16) & 255) / 255];
}

const idVert = /* glsl */ `
attribute float pickId;
varying vec3 vId;
#include <common>
#include <logdepthbuf_pars_vertex>
void main() {
  vId = vec3(mod(pickId, 256.0), mod(floor(pickId / 256.0), 256.0), floor(pickId / 65536.0)) / 255.0;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  #include <logdepthbuf_vertex>
}`;
const idFrag = /* glsl */ `
varying vec3 vId;
#include <logdepthbuf_pars_fragment>
void main() {
  #include <logdepthbuf_fragment>
  gl_FragColor = vec4(vId, 1.0);
}`;

export function makeFacePickMaterial(offset = 1): ShaderMaterial {
  return new ShaderMaterial({
    vertexShader: idVert,
    fragmentShader: idFrag,
    side: DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: offset,
    polygonOffsetUnits: offset,
    toneMapped: false,
  });
}

const uniVert = /* glsl */ `
void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const uniFrag = /* glsl */ `
uniform vec3 uId;
void main() { gl_FragColor = vec4(uId, 1.0); }`;

/** Flat id material (profiles, planes). */
export function makeUniformPickMaterial(id: number, offset = -2): ShaderMaterial {
  const [r, g, b] = encodeId(id);
  return new ShaderMaterial({
    vertexShader: uniVert,
    fragmentShader: uniFrag,
    uniforms: { uId: { value: [r, g, b] } },
    side: DoubleSide,
    polygonOffset: offset !== 0,
    polygonOffsetFactor: offset,
    polygonOffsetUnits: offset * 2,
    toneMapped: false,
  });
}

const ptVert = /* glsl */ `
attribute float pickId;
varying vec3 vId;
uniform float uSize;
void main() {
  vId = vec3(mod(pickId, 256.0), mod(floor(pickId / 256.0), 256.0), floor(pickId / 65536.0)) / 255.0;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_Position.z -= 0.0005 * gl_Position.w;
  gl_PointSize = uSize;
}`;

export function makePointPickMaterial(size = 11): ShaderMaterial {
  return new ShaderMaterial({ vertexShader: ptVert, fragmentShader: idFrag, uniforms: { uSize: { value: size } }, toneMapped: false });
}

export function makeLinePickMaterial(width = 9): LineMaterial {
  const m = new LineMaterial({ linewidth: width, vertexColors: true, worldUnits: false, toneMapped: false });
  m.polygonOffset = true;
  m.polygonOffsetFactor = -1;
  m.polygonOffsetUnits = -2;
  return m;
}

export class PickRegistry {
  targets: PickTarget[] = [];
  reset() {
    this.targets = [];
  }
  add(t: PickTarget): number {
    this.targets.push(t);
    return this.targets.length;
  }
  get(id: number): PickTarget | undefined {
    return this.targets[id - 1];
  }
}

export interface PickHit {
  target: PickTarget;
  dist: number;
}

const PRIORITY: Record<PickKind, number> = { vertex: 0, edge: 1, sketch: 1, profile: 2, face: 3, plane: 4 };
const RADIUS: Record<PickKind, number> = { vertex: 6.5, edge: 5.5, sketch: 5.5, profile: 1.5, face: 1.5, plane: 1.5 };

export class GpuPicker {
  readonly scene = new Scene();
  readonly registry = new PickRegistry();
  private rt = new WebGLRenderTarget(PICK_SIZE, PICK_SIZE, {
    minFilter: NearestFilter,
    magFilter: NearestFilter,
    type: UnsignedByteType,
    depthBuffer: true,
  });
  private buf = new Uint8Array(PICK_SIZE * PICK_SIZE * 4);
  readonly lineMaterials = new Set<LineMaterial>();

  constructor() {
    this.scene.matrixWorldAutoUpdate = true;
  }

  pick(renderer: WebGLRenderer, cam: CameraController, x: number, y: number, allowed: (t: PickTarget) => boolean): PickHit | null {
    const S = PICK_SIZE;
    const camera = cam.camera;
    camera.setViewOffset(cam.width, cam.height, Math.round(x - S / 2), Math.round(y - S / 2), S, S);
    camera.updateProjectionMatrix();
    for (const m of this.lineMaterials) m.resolution.set(S, S);
    const prevTarget = renderer.getRenderTarget();
    const prevClear = renderer.getClearAlpha();
    renderer.setRenderTarget(this.rt);
    renderer.setClearColor(0x000000, 0);
    renderer.clear(true, true, true);
    renderer.render(this.scene, camera);
    renderer.readRenderTargetPixels(this.rt, 0, 0, S, S, this.buf);
    renderer.setRenderTarget(prevTarget);
    renderer.setClearAlpha(prevClear);
    camera.clearViewOffset();
    camera.updateProjectionMatrix();
    let best: PickHit | null = null;
    let bestP = 99;
    const c = (S - 1) / 2;
    for (let j = 0; j < S; j++) {
      for (let i = 0; i < S; i++) {
        const o = (j * S + i) * 4;
        const id = this.buf[o] | (this.buf[o + 1] << 8) | (this.buf[o + 2] << 16);
        if (!id) continue;
        const t = this.registry.get(id);
        if (!t || !allowed(t)) continue;
        const d = Math.hypot(i - c, j - c);
        if (d > RADIUS[t.kind]) continue;
        const p = PRIORITY[t.kind];
        if (p < bestP || (p === bestP && best && d < best.dist)) {
          best = { target: t, dist: d };
          bestP = p;
        }
      }
    }
    return best;
  }

  dispose() {
    this.rt.dispose();
  }
}
