// Physical materials: density for mass properties plus a default appearance.
// Densities in g/cm³ (typical handbook values).

export interface PhysicalMaterial {
  id: string;
  name: string;
  density: number;
  color: string;
  metalness: number;
  roughness: number;
  clearcoat?: number;
}

export const MATERIALS: PhysicalMaterial[] = [
  { id: 'steel', name: 'Steel', density: 7.85, color: '#8c9198', metalness: 0.85, roughness: 0.38 },
  { id: 'stainless', name: 'Stainless steel', density: 8.0, color: '#b4b9bf', metalness: 0.9, roughness: 0.26 },
  { id: 'aluminium', name: 'Aluminium 6061', density: 2.7, color: '#c3c8ce', metalness: 0.8, roughness: 0.34 },
  { id: 'brass', name: 'Brass', density: 8.5, color: '#c9a55a', metalness: 0.9, roughness: 0.3 },
  { id: 'copper', name: 'Copper', density: 8.96, color: '#c27a52', metalness: 0.9, roughness: 0.3 },
  { id: 'titanium', name: 'Titanium', density: 4.51, color: '#9a9690', metalness: 0.8, roughness: 0.4 },
  { id: 'abs', name: 'ABS plastic', density: 1.04, color: '#e8e6e1', metalness: 0, roughness: 0.55, clearcoat: 0.15 },
  { id: 'pla', name: 'PLA', density: 1.24, color: '#f2f2ef', metalness: 0, roughness: 0.45, clearcoat: 0.3 },
  { id: 'nylon', name: 'Nylon 6', density: 1.14, color: '#e9e4d6', metalness: 0, roughness: 0.6 },
  { id: 'acrylic', name: 'Acrylic', density: 1.18, color: '#d8e6ee', metalness: 0, roughness: 0.08, clearcoat: 1 },
  { id: 'fr4', name: 'FR-4 (PCB laminate)', density: 1.85, color: '#2a6b3a', metalness: 0, roughness: 0.55, clearcoat: 0.2 },
  { id: 'rubber', name: 'Rubber', density: 1.2, color: '#2b2d30', metalness: 0, roughness: 0.85 },
  { id: 'oak', name: 'Oak', density: 0.75, color: '#a27a4f', metalness: 0, roughness: 0.7 },
  { id: 'concrete', name: 'Concrete', density: 2.4, color: '#a6a39d', metalness: 0, roughness: 0.9 },
];

export const materialById = (id: string | null | undefined) => (id ? MATERIALS.find((m) => m.id === id) ?? null : null);

/** Mass in grams of a volume in mm³. */
export const massOf = (volumeMm3: number, m: PhysicalMaterial) => (volumeMm3 / 1000) * m.density;

export function formatMass(g: number): string {
  if (g >= 1000) return `${(g / 1000).toFixed(3)} kg`;
  if (g >= 1) return `${g.toFixed(2)} g`;
  return `${(g * 1000).toFixed(1)} mg`;
}
