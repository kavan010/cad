// Constraint glyph icons (14x14, stroke = currentColor).

const svg = (body: string) =>
  `<svg viewBox="0 0 14 14" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;

export const GLYPHS: Record<string, string> = {
  horizontal: svg('<path d="M2 7h10"/>'),
  vertical: svg('<path d="M7 2v10"/>'),
  parallel: svg('<path d="M4 11l4-8M7 11l4-8"/>'),
  perpendicular: svg('<path d="M3 11h8M7 11V3"/>'),
  tangent: svg('<circle cx="7" cy="8" r="3.2"/><path d="M1.5 4.8h11"/>'),
  equal: svg('<path d="M3 5h8M3 9h8"/>'),
  concentric: svg('<circle cx="7" cy="7" r="5"/><circle cx="7" cy="7" r="2"/>'),
  midpoint: svg('<path d="M7 3l4 7H3z"/>'),
  symmetric: svg('<path d="M7 1.5v11M2.5 4l2.5 3-2.5 3M11.5 4L9 7l2.5 3"/>'),
  fix: svg('<rect x="3" y="6.5" width="8" height="5.5" rx="1"/><path d="M5 6.5V4.8a2 2 0 0 1 4 0v1.7"/>'),
  collinear: svg('<path d="M1.5 7h4.5M8 7h4.5"/><circle cx="7" cy="7" r="0.6" fill="currentColor"/>'),
  pointOnCurve: svg('<path d="M2 10c3-6 7-6 10 0"/><circle cx="7" cy="5.5" r="1.6" fill="currentColor"/>'),
  coincident: svg('<circle cx="7" cy="7" r="2.6" fill="currentColor"/>'),
};
