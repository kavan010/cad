// Format detection from file name and content.

export type ImportFormat = 'step' | 'iges' | 'stl' | 'obj' | '3mf' | 'dxf' | 'brep' | 'cadgod' | 'unknown';

export const FORMAT_LABEL: Record<ImportFormat, string> = {
  step: 'STEP',
  iges: 'IGES',
  stl: 'STL',
  obj: 'OBJ',
  '3mf': '3MF',
  dxf: 'DXF',
  brep: 'BREP',
  cadgod: 'CADGOD design',
  unknown: 'Unknown',
};

export const IMPORT_ACCEPT = '.step,.stp,.iges,.igs,.stl,.obj,.3mf,.dxf,.brep,.brp,.cadgod,.json';

const ascii = (b: Uint8Array, n = 2048) => {
  let s = '';
  for (let i = 0; i < Math.min(n, b.length); i++) s += String.fromCharCode(b[i]);
  return s;
};

export function detectFormat(name: string, bytes: Uint8Array): ImportFormat {
  const head = ascii(bytes);
  // content first: extensions lie
  if (/ISO-10303-21/.test(head)) return 'step';
  if (bytes[0] === 0x50 && bytes[1] === 0x4b && /\.3mf$/i.test(name)) return '3mf';
  if (/^\s*\{/.test(head) && /"schema"\s*:\s*1/.test(ascii(bytes, 200000)) && /"features"/.test(ascii(bytes, 200000))) return 'cadgod';
  if (/^DBRep_DrawableShape|CASCADE Topology/m.test(head)) return 'brep';
  if (/^\s*0\s*\r?\n\s*SECTION/.test(head)) return 'dxf';
  // IGES: 80-column records with a section letter in column 73
  const lines = head.split(/\r?\n/).filter((l) => l.length >= 73);
  if (lines.length >= 2 && lines.every((l) => /[SGDPT]/.test(l[72])) && lines[0][72] === 'S') return 'iges';
  const ext = (/\.([a-z0-9]+)$/i.exec(name)?.[1] ?? '').toLowerCase();
  switch (ext) {
    case 'step':
    case 'stp':
      return 'step';
    case 'iges':
    case 'igs':
      return 'iges';
    case 'stl':
      return 'stl';
    case 'obj':
      return 'obj';
    case '3mf':
      return '3mf';
    case 'dxf':
      return 'dxf';
    case 'brep':
    case 'brp':
      return 'brep';
    case 'cadgod':
    case 'json':
      return 'cadgod';
  }
  if (/^\s*solid\b/.test(head) && /facet/.test(head)) return 'stl';
  if (/^\s*(v|vn|vt|f|o|g|#)\s/m.test(head) && /^\s*v\s+[-\d.]/m.test(head)) return 'obj';
  // binary STL: size matches the triangle count
  if (bytes.length >= 84) {
    const n = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(80, true);
    if (84 + n * 50 === bytes.length) return 'stl';
  }
  return 'unknown';
}

/** Turn share links into direct-download URLs where the host allows it. */
export function directUrl(url: string): string {
  try {
    const u = new URL(url);
    // github.com/<o>/<r>/blob/<ref>/<path> -> raw.githubusercontent.com/<o>/<r>/<ref>/<path>
    if (u.hostname === 'github.com') {
      const m = /^\/([^/]+)\/([^/]+)\/(?:blob|raw)\/(.+)$/.exec(u.pathname);
      if (m) return `https://raw.githubusercontent.com/${m[1]}/${m[2]}/${m[3]}`;
    }
    if (u.hostname === 'gitlab.com' && u.pathname.includes('/-/blob/')) return url.replace('/-/blob/', '/-/raw/');
    return url;
  } catch {
    return url;
  }
}

export function fileNameFromUrl(url: string): string {
  try {
    const u = new URL(url);
    const last = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() ?? '');
    return last || u.hostname;
  } catch {
    return 'download';
  }
}
