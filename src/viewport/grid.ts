import { Color, DoubleSide, Matrix4, Mesh, PlaneGeometry, ShaderMaterial, Vector3 } from 'three';
import type { Frame } from '../core/math';
import type { CameraController } from './camera';

// Adaptive infinite grid drawn in a plane (world XY or the active sketch plane).

const vert = /* glsl */ `
varying vec2 vP;
uniform float uExtent;
uniform vec2 uCenter;
void main() {
  vP = position.xy * uExtent + uCenter;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(vP, 0.0, 1.0);
}`;

const frag = /* glsl */ `
varying vec2 vP;
uniform float uMinor;
uniform float uMajor;
uniform float uMinorAlpha;
uniform vec3 uMinorColor;
uniform vec3 uMajorColor;
uniform vec3 uXColor;
uniform vec3 uYColor;
uniform float uExtent;
uniform vec2 uCenter;
uniform float uOpacity;
uniform float uAxes;
float lineMask(vec2 p, float s, float w) {
  vec2 c = p / s;
  vec2 d = fwidth(c);
  vec2 g = abs(fract(c - 0.5) - 0.5) / (d * w);
  float l = 1.0 - min(min(g.x, g.y), 1.0);
  // lines denser than a few pixels (grazing angles) fade out instead of aliasing
  float dens = max(d.x, d.y);
  return l * (1.0 - smoothstep(0.12, 0.35, dens));
}
void main() {
  float minor = lineMask(vP, uMinor, 1.0) * uMinorAlpha;
  float major = lineMask(vP, uMajor, 1.0);
  vec2 d = fwidth(vP);
  float ax = (1.0 - min(abs(vP.y) / (d.y * 1.3), 1.0)) * uAxes;
  float ay = (1.0 - min(abs(vP.x) / (d.x * 1.3), 1.0)) * uAxes;
  vec4 col = vec4(uMinorColor, minor * 0.5);
  col = mix(col, vec4(uMajorColor, 0.75), major);
  col = mix(col, vec4(uXColor, 1.0), ax);
  col = mix(col, vec4(uYColor, 1.0), ay);
  float r = length(vP - uCenter) / uExtent;
  col.a *= (1.0 - smoothstep(0.25, 0.85, r)) * uOpacity;
  if (col.a < 0.004) discard;
  gl_FragColor = col;
}`;

export class Grid {
  readonly mesh: Mesh;
  readonly mat: ShaderMaterial;
  private frame: Frame | null = null;

  constructor() {
    this.mat = new ShaderMaterial({
      vertexShader: vert,
      fragmentShader: frag,
      transparent: true,
      depthWrite: false,
      side: DoubleSide,
      uniforms: {
        uMinor: { value: 1 },
        uMajor: { value: 10 },
        uMinorAlpha: { value: 1 },
        uMinorColor: { value: new Color(0x3a3f47) },
        uMajorColor: { value: new Color(0x4a5059) },
        uXColor: { value: new Color(0xd9534f) },
        uYColor: { value: new Color(0x4caf50) },
        uExtent: { value: 1000 },
        uCenter: { value: { x: 0, y: 0 } },
        uOpacity: { value: 1 },
        uAxes: { value: 1 },
      },
      extensions: {} as never,
    });
    this.mesh = new Mesh(new PlaneGeometry(2, 2), this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -10;
    this.setFrame(null);
  }

  setTheme(dark: boolean) {
    const u = this.mat.uniforms;
    (u.uMinorColor.value as Color).set(dark ? 0x3b4048 : 0xd3d8de);
    (u.uMajorColor.value as Color).set(dark ? 0x4f5660 : 0xb9c0c8);
    (u.uXColor.value as Color).set(dark ? 0xd9534f : 0xd23f3a);
    (u.uYColor.value as Color).set(dark ? 0x4caf50 : 0x2e9a41);
  }

  /** Grid plane: null = world XY. */
  setFrame(f: Frame | null) {
    this.frame = f;
    const m = new Matrix4();
    if (f) {
      m.makeBasis(new Vector3(...f.x), new Vector3(...f.y), new Vector3(...f.n));
      m.setPosition(new Vector3(...f.o));
    }
    this.mesh.matrixAutoUpdate = false;
    this.mesh.matrix.copy(m);
    this.mesh.matrixWorldNeedsUpdate = true;
  }

  setAxesVisible(v: boolean) {
    this.mat.uniforms.uAxes.value = v ? 1 : 0;
  }

  /** Recompute spacing / extent for the current camera. */
  update(cam: CameraController): { minor: number; major: number } {
    const f = this.frame;
    const o = new Vector3(...(f?.o ?? [0, 0, 0]));
    const n = new Vector3(...(f?.n ?? [0, 0, 1]));
    const x = new Vector3(...(f?.x ?? [1, 0, 0]));
    const y = new Vector3(...(f?.y ?? [0, 1, 0]));
    // centre: projection of the camera target onto the plane
    const t = cam.target.clone();
    const dn = t.clone().sub(o).dot(n);
    t.addScaledVector(n, -dn);
    const local = { x: t.clone().sub(o).dot(x), y: t.clone().sub(o).dot(y) };
    const wpp = cam.worldPerPixel(t);
    const minRaw = wpp * 18;
    const minor = Math.pow(10, Math.ceil(Math.log10(minRaw)));
    const major = minor * 10;
    const minorPx = minor / wpp;
    const u = this.mat.uniforms;
    u.uMinor.value = minor;
    u.uMajor.value = major;
    u.uMinorAlpha.value = Math.min(1, Math.max(0, (minorPx - 14) / 30));
    const extent = Math.max(cam.distance * 2.6, cam.sceneRadius * 3, major * 4);
    u.uExtent.value = extent;
    u.uCenter.value = { x: Math.round(local.x / major) * major, y: Math.round(local.y / major) * major };
    // fade out when viewing the plane edge-on
    const view = cam.viewDir();
    const facing = Math.abs(view.dot(n));
    u.uOpacity.value = cam.useOrtho ? Math.min(1, facing * 3) : Math.min(1, 0.25 + facing * 2);
    return { minor, major };
  }
}
