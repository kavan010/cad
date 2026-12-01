import { BackSide, Color, Mesh, MeshBasicMaterial, PlaneGeometry, PMREMGenerator, Scene, ShaderMaterial, SphereGeometry, type Texture, type WebGLRenderer } from 'three';

// Procedural "photo studio" environment for image-based lighting: a soft
// vertical gradient dome plus large rectangular softboxes. Pre-filtered with
// PMREM it gives the smooth reflections and gentle falloff of CAD viewports.

function dome(top: Color, horizon: Color, bottom: Color): Mesh {
  const mat = new ShaderMaterial({
    side: BackSide,
    depthWrite: false,
    uniforms: { top: { value: top }, horizon: { value: horizon }, bottom: { value: bottom } },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() { vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */ `
      uniform vec3 top; uniform vec3 horizon; uniform vec3 bottom;
      varying vec3 vDir;
      void main() {
        float h = vDir.z;
        vec3 c = h > 0.0 ? mix(horizon, top, pow(h, 0.55)) : mix(horizon, bottom, pow(-h, 0.45));
        gl_FragColor = vec4(c, 1.0);
      }`,
  });
  return new Mesh(new SphereGeometry(50, 48, 24), mat);
}

function softbox(w: number, h: number, intensity: number, pos: [number, number, number]): Mesh {
  const m = new Mesh(new PlaneGeometry(w, h), new MeshBasicMaterial({ color: new Color(intensity, intensity, intensity), side: 2 }));
  m.position.set(...pos);
  m.lookAt(0, 0, 0);
  return m;
}

export function studioEnvironment(renderer: WebGLRenderer, dark: boolean): Texture {
  const scene = new Scene();
  scene.add(
    dark
      ? dome(new Color(0.78, 0.8, 0.84), new Color(0.4, 0.41, 0.44), new Color(0.2, 0.205, 0.215))
      : dome(new Color(1.0, 1.0, 1.0), new Color(0.62, 0.64, 0.67), new Color(0.34, 0.35, 0.37)),
  );
  // key (top, slightly front-right), fill (left), rim (back), floor bounce
  scene.add(softbox(26, 16, 4.0, [12, -16, 34]));
  scene.add(softbox(14, 30, 1.6, [-38, -10, 12]));
  scene.add(softbox(30, 8, 2.4, [8, 40, 18]));
  scene.add(softbox(8, 30, 1.2, [40, 4, 6]));
  scene.add(softbox(50, 5, 0.5, [0, -42, -6]));
  // studio floor sweep: vertical and downward-facing metal faces reflect it
  scene.add(softbox(70, 40, 0.75, [0, -8, -40]));
  const pm = new PMREMGenerator(renderer);
  const rt = pm.fromScene(scene, 0.035);
  pm.dispose();
  scene.traverse((o) => {
    const m = o as Mesh;
    m.geometry?.dispose();
    (m.material as { dispose?: () => void })?.dispose?.();
  });
  return rt.texture;
}
