import type { V2, V3 } from '../core/math';
import type { ComponentGeometry } from '../doc/types';

// ---------------------------------------------------------------------------
// Component data model.
//
// A ComponentSpec is the self-contained, plain-JSON description of a real
// part: identity, provenance, published dimensions, geometry recipe and its
// engineering interfaces (mounting holes, connectors, shafts...). Specs are
// snapshotted into the document when a component is inserted, so a design
// keeps working (and stays portable between projects) even when the library
// changes.
//
// Rule: every dimension carries its source and a verification status. The
// library never presents an estimated number as manufacturer data.
// ---------------------------------------------------------------------------

/** How trustworthy a value is. */
export type Verification =
  /** Read from the manufacturer's own drawing / datasheet. */
  | 'manufacturer'
  /** Defined by a published standard (ISO, DIN, NEMA, IEC...). */
  | 'standard'
  /** Approximated (scaled from a drawing, typical value, simplified envelope). */
  | 'estimated'
  /** Contributed by a user; not reviewed against a primary source. */
  | 'community'
  /** Geometry imported from a file supplied by the user (exact, but unverified metadata). */
  | 'imported';

export const VERIFICATION_LABEL: Record<Verification, string> = {
  manufacturer: 'Manufacturer verified',
  standard: 'Standard',
  estimated: 'Estimated',
  community: 'Community',
  imported: 'Imported file',
};

/** Lower = more trustworthy. */
export const VERIFICATION_RANK: Record<Verification, number> = { manufacturer: 0, standard: 1, estimated: 2, imported: 3, community: 4 };

export interface SourceRef {
  id: string;
  title: string;
  url?: string;
  kind: 'manufacturer' | 'standard' | 'distributor' | 'community' | 'derived';
  /** Section / page / table the values came from. */
  where?: string;
}

export type DimUnit = 'mm' | 'g' | 'kg' | 'kg/m' | 'V' | 'A' | 'mA' | 'W' | 'deg' | 'N' | 'N·m' | 'kgf·cm' | 'g·cm' | 'kN' | 'Hz' | 'rpm' | 'mAh' | 'Ω' | 'mm²' | 'pcs' | '';

export interface Dim {
  key: string;
  label: string;
  value: number | string;
  unit?: DimUnit;
  /** Source id (see ComponentSpec.sources). */
  src?: string;
  status: Verification;
  note?: string;
}

// ---------- geometry recipe (evaluated by the kernel into B-rep solids) ----------

export type Axis = 'x' | 'y' | 'z' | '-x' | '-y' | '-z';

/** 2D shapes for extrusions. Coordinates in the profile plane (u, v). */
export type Shape2 =
  /** Rectangle with min corner (x, y), or centred on (x, y) when `c`. Optional corner radius. */
  | { k: 'rect'; w: number; h: number; x?: number; y?: number; c?: boolean; r?: number }
  | { k: 'circle'; d: number; x?: number; y?: number }
  /** Regular hexagon by width across flats, flats parallel to the u axis. */
  | { k: 'hex'; af: number; x?: number; y?: number }
  | { k: 'poly'; pts: V2[] };

export type Solid =
  /** Box with its min corner at `at`. */
  | { k: 'box'; s: V3; at?: V3 }
  /** Cylinder with its base centre at `at`, along +axis. */
  | { k: 'cyl'; d: number; h: number; at?: V3; ax?: Axis }
  /** Truncated cone (d1 at the base, d2 at the top). */
  | { k: 'cone'; d1: number; d2: number; h: number; at?: V3; ax?: Axis }
  | { k: 'sphere'; d: number; at?: V3 }
  /** Planar profile (with holes) at `at`, extruded `h` along +axis. */
  | { k: 'ext'; p: Shape2; holes?: Shape2[]; h: number; at?: V3; ax?: Axis }
  /** Lathe profile: closed polygon of (radius, height) points revolved about the axis through `at`. */
  | { k: 'lathe'; pts: V2[]; at?: V3; ax?: Axis }
  | { k: 'union'; of: Solid[] }
  | { k: 'cut'; from: Solid; of: Solid[] }
  | { k: 'common'; of: Solid[] }
  /** Copies of a solid at the given offsets (disjoint copies are kept as a compound). */
  | { k: 'copies'; s: Solid; at: V3[] }
  /** Rigid move: rotate (degrees about the axis through the origin), then translate. */
  | { k: 'move'; s: Solid; t?: V3; rot?: { ax: Axis; deg: number } };

export interface PartRecipe {
  name: string;
  /** Display colour (#rrggbb). */
  color?: string;
  /** Physical material id (doc/materials). */
  material?: string;
  solid: Solid;
}

// ---------- engineering interfaces (component-local coordinates, mm) ----------

export interface HoleIF {
  id: string;
  label: string;
  /** Hole centre on the entry face. */
  p: V3;
  /** Drilling direction (into the material). */
  axis: V3;
  d: number;
  depth?: number;
  thread?: string;
  kind: 'mounting' | 'through' | 'threaded' | 'bore';
  /** Recommended fastener, e.g. "M2.5". */
  fastener?: string;
  status: Verification;
  src?: string;
}

export interface ConnectorIF {
  id: string;
  label: string;
  /** e.g. "USB-C", "USB-B", "DC barrel 5.5x2.1", "2.54 mm header 2x20". */
  type: string;
  /** Mating face centre. */
  p: V3;
  /** Direction a mating plug / cable approaches from (pointing out of the part). */
  dir: V3;
  pins?: number;
  pitch?: number;
  status: Verification;
  src?: string;
}

export interface ShaftIF {
  id: string;
  label: string;
  /** Base centre of the shaft (where it leaves the part). */
  p: V3;
  axis: V3;
  d: number;
  length: number;
  /** D-flat: distance across the flat. */
  flat?: number;
  status: Verification;
  src?: string;
}

export interface MountFaceIF {
  id: string;
  label: string;
  /** Point on the face and its outward normal. */
  p: V3;
  n: V3;
  /** Human-readable pattern ("31 mm square, M3"). */
  pattern?: string;
  status: Verification;
  src?: string;
}

export interface ClearanceIF {
  id: string;
  label: string;
  /** Axis-aligned keep-out box in component coordinates. */
  min: V3;
  max: V3;
  reason: string;
  status: Verification;
  src?: string;
}

export interface ElectricalIF {
  key: string;
  label: string;
  value: number | string;
  unit?: DimUnit;
  src?: string;
  status: Verification;
}

export interface ComponentInterfaces {
  holes?: HoleIF[];
  connectors?: ConnectorIF[];
  shafts?: ShaftIF[];
  mounts?: MountFaceIF[];
  clearances?: ClearanceIF[];
  electrical?: ElectricalIF[];
}

export interface LicenseInfo {
  /** SPDX id or short name of the license that applies to this *data / model*. */
  id: string;
  name: string;
  url?: string;
  attribution?: string;
  /** May the generated geometry be redistributed with designs? */
  redistributable: boolean;
}

export interface ComponentLinks {
  datasheet?: string;
  product?: string;
  /** Official CAD download page (linked, never mirrored). */
  cad?: string;
}

/** Geometry fidelity, independent from data verification. */
export type Fidelity = 'envelope' | 'simplified' | 'detailed' | 'exact';

export interface ComponentSpec {
  /** Library-qualified id, e.g. "builtin:arduino-uno-r3". */
  ref: string;
  /** Spec format/version of the library entry (bumped when data changes). */
  version: number;
  name: string;
  category: string;
  manufacturer: string;
  mpn: string;
  description?: string;
  tags?: string[];
  /** Variant parameters that produced this spec (e.g. { size: 'M3', length: 12 }). */
  variant?: Record<string, string | number>;
  verification: Verification;
  fidelity: Fidelity;
  dims: Dim[];
  /** Mass in grams (published weight preferred over computed). */
  mass?: { value: number; status: Verification; src?: string };
  materials?: string[];
  links: ComponentLinks;
  sources: SourceRef[];
  license: LicenseInfo;
  /** Free-form notes on simplifications. */
  notes?: string[];
  parts: PartRecipe[];
  interfaces: ComponentInterfaces;
}

// ---------- library families (code side: parametric generators) ----------

export interface VariantParam {
  key: string;
  label: string;
  options: (string | number)[];
  unit?: DimUnit;
  default: string | number;
}

export interface ComponentFamily {
  /** Stable id within its provider. */
  id: string;
  name: string;
  /** Slash-separated category path ("Electronics/Microcontrollers"). */
  category: string;
  manufacturer: string;
  /** Representative part number (or pattern) for search. */
  mpn: string;
  description: string;
  tags: string[];
  /** Other names people search for ("Uno", "ATmega328P board"). */
  aliases?: string[];
  params?: VariantParam[];
  /** Ids of related families (mates / accessories). */
  related?: string[];
  /** Ids of drop-in or functional alternatives. */
  alternatives?: string[];
  /** Popularity weight for ranking (0..1). */
  popularity?: number;
  build(variant: Record<string, string | number>): ComponentSpec;
  /** Geometry source; omitted = generated from the spec's part recipes. */
  geometry?(variant: Record<string, string | number>): ComponentGeometry;
  /** Variant implied by a free-text query ("m3x12" -> { size: 'M3', length: 12 }). */
  matchVariant?(query: string): Record<string, string | number> | null;
}

export interface ComponentProvider {
  id: string;
  name: string;
  description: string;
  /** Families are available synchronously once loaded. */
  families(): ComponentFamily[];
}
