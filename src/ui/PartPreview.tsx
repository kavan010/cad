import { useEffect, useRef, useState } from 'react';
import { OrthographicCamera, Scene, Spherical, Vector3, WebGLRenderer, type Group } from 'three';
import { frameCamera, lights, previewGroup, type PreviewParts } from '../library/thumbs';

/** Small interactive (drag to orbit, wheel to zoom) preview of a component. */
export function PartPreview({ load, deps, height = 190 }: { load: () => Promise<PreviewParts>; deps: unknown[]; height?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [error, setError] = useState('');
  const ctx = useRef<{ r: WebGLRenderer; scene: Scene; cam: OrthographicCamera; group: Group | null; sph: Spherical; center: Vector3; radius: number; zoom: number } | null>(null);

  useEffect(() => {
    const host = ref.current!;
    let r: WebGLRenderer;
    try {
      r = new WebGLRenderer({ antialias: true, alpha: true });
    } catch {
      setState('error');
      setError('3D preview unavailable');
      return;
    }
    r.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    r.setClearColor(0x000000, 0);
    host.appendChild(r.domElement);
    const scene = new Scene();
    lights(scene);
    const cam = new OrthographicCamera();
    ctx.current = { r, scene, cam, group: null, sph: new Spherical(1, 0.95, -0.68), center: new Vector3(), radius: 1, zoom: 1 };
    const resize = () => {
      const w = host.clientWidth || 300;
      r.setSize(w, height, false);
      r.domElement.style.width = '100%';
      r.domElement.style.height = `${height}px`;
      draw();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(host);
    let drag: { x: number; y: number } | null = null;
    const el = r.domElement;
    el.addEventListener('pointerdown', (e) => {
      drag = { x: e.clientX, y: e.clientY };
      el.setPointerCapture(e.pointerId);
    });
    el.addEventListener('pointermove', (e) => {
      const c = ctx.current;
      if (!drag || !c) return;
      c.sph.theta -= (e.clientX - drag.x) * 0.01;
      c.sph.phi = Math.min(Math.PI - 0.05, Math.max(0.05, c.sph.phi - (e.clientY - drag.y) * 0.01));
      drag = { x: e.clientX, y: e.clientY };
      draw();
    });
    el.addEventListener('pointerup', () => (drag = null));
    el.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const c = ctx.current;
        if (!c) return;
        c.zoom = Math.min(8, Math.max(0.3, c.zoom * Math.exp(-e.deltaY * 0.0015)));
        draw();
      },
      { passive: false },
    );
    resize();
    return () => {
      ro.disconnect();
      disposeGroup();
      r.dispose();
      el.remove();
      ctx.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function disposeGroup() {
    const c = ctx.current;
    if (!c?.group) return;
    c.scene.remove(c.group);
    c.group.traverse((o) => {
      const m = o as unknown as { geometry?: { dispose(): void }; material?: { dispose(): void } };
      m.geometry?.dispose();
      m.material?.dispose();
    });
    c.group = null;
  }

  function draw() {
    const c = ctx.current;
    if (!c) return;
    const w = c.r.domElement.width,
      h = c.r.domElement.height;
    const aspect = w / Math.max(1, h);
    // spherical (z up)
    const dir = new Vector3(Math.sin(c.sph.phi) * Math.cos(c.sph.theta), Math.sin(c.sph.phi) * Math.sin(c.sph.theta), Math.cos(c.sph.phi));
    const half = (c.radius * 1.15) / c.zoom;
    c.cam.left = -half * aspect;
    c.cam.right = half * aspect;
    c.cam.top = half;
    c.cam.bottom = -half;
    c.cam.near = 0.01 * c.radius;
    c.cam.far = 100 * c.radius;
    c.cam.up.set(0, 0, 1);
    c.cam.position.copy(c.center).addScaledVector(dir, c.radius * 4);
    c.cam.lookAt(c.center);
    c.cam.updateProjectionMatrix();
    c.r.render(c.scene, c.cam);
  }

  useEffect(() => {
    let alive = true;
    setState('loading');
    load()
      .then((p) => {
        const c = ctx.current;
        if (!alive || !c) return;
        disposeGroup();
        c.group = previewGroup(p);
        c.scene.add(c.group);
        c.center.set((p.bbox[0][0] + p.bbox[1][0]) / 2, (p.bbox[0][1] + p.bbox[1][1]) / 2, (p.bbox[0][2] + p.bbox[1][2]) / 2);
        c.radius = Math.max(1e-3, new Vector3(p.bbox[1][0] - p.bbox[0][0], p.bbox[1][1] - p.bbox[0][1], p.bbox[1][2] - p.bbox[0][2]).length() / 2);
        c.zoom = 1;
        frameCamera(c.cam, p.bbox);
        setState('ready');
        draw();
      })
      .catch((e: Error) => {
        if (!alive) return;
        setState('error');
        setError(e.message);
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  return (
    <div className="part-preview" ref={ref} style={{ height }} title="Drag to orbit · wheel to zoom">
      {state === 'loading' && <div className="pp-msg">Building geometry…</div>}
      {state === 'error' && <div className="pp-msg err">{error}</div>}
    </div>
  );
}
