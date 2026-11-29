import {
  BoxGeometry,
  CanvasTexture,
  EdgesGeometry,
  Group,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshBasicMaterial,
  OrthographicCamera,
  Quaternion,
  Raycaster,
  Scene,
  SRGBColorSpace,
  Vector2,
  Vector3,
  WebGLRenderer,
} from 'three';

// Navigation cube (Z-up). Faces, edges and corners are clickable (26 views).

const LABELS = ['RIGHT', 'LEFT', 'TOP', 'BOTTOM', 'FRONT', 'BACK'];

function labelTexture(text: string, dark: boolean): CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d')!;
  g.fillStyle = dark ? '#3a3f47' : '#eef0f3';
  g.fillRect(0, 0, 256, 256);
  g.strokeStyle = dark ? '#5a616b' : '#b9bfc8';
  g.lineWidth = 6;
  g.strokeRect(3, 3, 250, 250);
  g.fillStyle = dark ? '#d6dae0' : '#3b4048';
  g.font = '600 46px Inter, "Segoe UI", system-ui, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(text, 128, 132);
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

export class ViewCube {
  readonly canvas: HTMLCanvasElement;
  private renderer: WebGLRenderer;
  private scene = new Scene();
  private camera = new OrthographicCamera(-0.95, 0.95, 0.95, -0.95, 0.1, 10);
  private cube: Mesh;
  private edges: LineSegments;
  private hl: Mesh;
  private hlGroup = new Group();
  private ray = new Raycaster();
  private hover: Vector3 | null = null;
  private quat = new Quaternion();
  private dark = true;

  constructor(
    container: HTMLElement,
    private onPick: (dir: Vector3) => void,
    size = 112,
  ) {
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'viewcube';
    container.appendChild(this.canvas);
    this.renderer = new WebGLRenderer({ canvas: this.canvas, antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(size, size);
    this.renderer.outputColorSpace = SRGBColorSpace;
    const mats = LABELS.map((l) => new MeshBasicMaterial({ map: labelTexture(l, true) }));
    this.cube = new Mesh(new BoxGeometry(1, 1, 1), mats);
    this.cube.rotation.x = Math.PI / 2; // Y-up box -> Z-up labels
    this.edges = new LineSegments(new EdgesGeometry(new BoxGeometry(1, 1, 1)), new LineBasicMaterial({ color: 0x8a919b }));
    this.hl = new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial({ color: 0x3d8bfd, transparent: true, opacity: 0.55, depthTest: false }));
    this.hl.visible = false;
    this.hl.renderOrder = 2;
    this.hlGroup.add(this.hl);
    this.scene.add(this.cube, this.edges, this.hlGroup);
    this.canvas.addEventListener('pointermove', (e) => this.onMove(e));
    this.canvas.addEventListener('pointerleave', () => this.setHover(null));
    this.canvas.addEventListener('click', (e) => {
      const d = this.regionAt(e);
      if (d) this.onPick(d.clone().normalize());
    });
  }

  setTheme(dark: boolean) {
    if (dark === this.dark) return;
    this.dark = dark;
    const mats = this.cube.material as MeshBasicMaterial[];
    mats.forEach((m, i) => {
      m.map?.dispose();
      m.map = labelTexture(LABELS[i], dark);
      m.needsUpdate = true;
    });
    (this.edges.material as LineBasicMaterial).color.set(dark ? 0x8a919b : 0x8f969f);
    this.render();
  }

  sync(q: Quaternion) {
    this.quat.copy(q);
    const dir = new Vector3(0, 0, 1).applyQuaternion(q);
    this.camera.position.copy(dir.multiplyScalar(3));
    this.camera.quaternion.copy(q);
    this.camera.updateMatrixWorld();
    this.render();
  }

  render() {
    this.renderer.render(this.scene, this.camera);
  }

  private regionAt(e: PointerEvent | MouseEvent): Vector3 | null {
    const r = this.canvas.getBoundingClientRect();
    const ndc = new Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    this.ray.setFromCamera(ndc, this.camera);
    const hit = this.ray.intersectObject(this.cube, false)[0];
    if (!hit) return null;
    const p = hit.point;
    const band = 0.5 - 0.17;
    const s = (v: number) => (Math.abs(v) > band ? Math.sign(v) : 0);
    const d = new Vector3(s(p.x), s(p.y), s(p.z));
    return d.lengthSq() ? d : null;
  }

  private onMove(e: PointerEvent) {
    this.setHover(this.regionAt(e));
  }

  private setHover(d: Vector3 | null) {
    if ((d && this.hover && d.equals(this.hover)) || (!d && !this.hover)) return;
    this.hover = d;
    if (d) {
      const sz = (v: number) => (v === 0 ? 0.66 : 0.17);
      const pos = (v: number) => (v === 0 ? 0 : v * (0.5 - 0.17 / 2 + 0.006));
      this.hl.scale.set(sz(d.x), sz(d.y), sz(d.z));
      this.hl.position.set(pos(d.x), pos(d.y), pos(d.z));
      this.hl.visible = true;
      this.canvas.style.cursor = 'pointer';
    } else {
      this.hl.visible = false;
      this.canvas.style.cursor = 'default';
    }
    this.render();
  }

  dispose() {
    this.renderer.dispose();
    this.canvas.remove();
  }
}
