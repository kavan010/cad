// ---------------------------------------------------------------------------
// The CAD agent's tool contract: JSON-schema tool definitions and the system
// prompt. Shared by the server (which sends them to the model provider) and
// the browser (which validates inputs and executes the tools against the real
// document). Keep this file dependency-free: the server imports it too.
//
// Every modelling tool creates ordinary timeline features (the same ones the
// ribbon creates); there is no AI-only geometry path.
// ---------------------------------------------------------------------------

export interface ToolDef {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
  /** Changes the document (refused in Ask mode, tracked in the change set). */
  mutates: boolean;
  /** Short verb for the activity list ("Extrude", "Inspect body"). */
  label: string;
}

type Schema = Record<string, unknown>;

const num = (description: string, extra: Schema = {}): Schema => ({ type: 'number', description, ...extra });
const str = (description: string, extra: Schema = {}): Schema => ({ type: 'string', description, ...extra });
const bool = (description: string): Schema => ({ type: 'boolean', description });
const vec3 = (description: string): Schema => ({ type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description });
const vec2 = (description: string): Schema => ({ type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2, description });
const obj = (properties: Record<string, Schema>, required: string[] = [], description?: string): Schema => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
  ...(description ? { description } : {}),
});

const DIRECTION = { type: 'string', enum: ['+X', '-X', '+Y', '-Y', '+Z', '-Z'] };

// Selector grammar is documented once in the system prompt (# Selectors); the
// schemas stay lean because they are repeated in many tools.
const V3S = { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 };
const FACE_OBJ = obj({ body: { type: 'string' }, index: { type: 'integer' }, direction: DIRECTION, near: V3S, type: { type: 'string', enum: ['plane', 'cylinder', 'cone', 'sphere', 'torus', 'bspline', 'other'] } }, ['body']);
const FACE: Schema = { description: 'Face selector', anyOf: [{ type: 'string', enum: ['selected'] }, FACE_OBJ] };

const EDGES: Schema = {
  description: 'Edge selector',
  anyOf: [
    { type: 'string', enum: ['selected'] },
    obj(
      {
        body: { type: 'string' },
        indices: { type: 'array', items: { type: 'integer' } },
        of_face: { anyOf: [{ type: 'string', enum: ['selected'] }, FACE_OBJ] },
        parallel_to: { type: 'string', enum: ['X', 'Y', 'Z'] },
        type: { type: 'string', enum: ['line', 'circle', 'arc', 'other'] },
        near: V3S,
        all: { type: 'boolean' },
      },
      ['body'],
    ),
  ],
};

// nested selectors are checked by the executors (precise error messages); keep them loose here
const LOOSE_FACE = { anyOf: [{ type: 'string', enum: ['selected'] }, { type: 'object' }], description: 'Face selector' };
const LOOSE_EDGES = { anyOf: [{ type: 'string', enum: ['selected'] }, { type: 'object' }], description: 'Edge selector' };

const PLANE: Schema = {
  description: 'Plane selector',
  anyOf: [{ type: 'string', enum: ['XY', 'XZ', 'YZ'] }, obj({ face: LOOSE_FACE }, ['face']), obj({ plane: { type: 'string' } }, ['plane'])],
};

const AXIS: Schema = {
  description: 'Axis selector',
  anyOf: [{ type: 'string', enum: ['X', 'Y', 'Z'] }, obj({ sketch: { type: 'string' }, line: { type: 'string' } }, ['sketch', 'line']), obj({ edge: LOOSE_EDGES }, ['edge'])],
};

const OPERATION = { type: 'string', enum: ['new', 'join', 'cut', 'intersect'], description: 'new body, join (add material), cut (remove), intersect' };
const BODIES = { type: 'array', items: { type: 'string' }, description: 'Body ids/names, component ids (= all their bodies), or "selected"' };
const ROTATION = vec3('Euler angles in DEGREES about world X, then Y, then Z');

const PROFILES: Schema = {
  description:
    'Which closed regions of the sketch: "auto" (default: outer regions with their holes, i.e. what a human would extrude), "all", an array of region indices from inspect_sketch, or an array of [u,v] sketch points (the region containing each point).',
  anyOf: [
    { type: 'string', enum: ['auto', 'all'] },
    { type: 'array', items: { type: 'integer' } },
    { type: 'array', items: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 } },
  ],
};

const SNAP: Schema = { description: 'Joint snap: {face} (planar/cylindrical) or {edge} (one straight/circular edge)', anyOf: [obj({ face: LOOSE_FACE }, ['face']), obj({ edge: LOOSE_EDGES }, ['edge'])] };

const PT = (description: string): Schema => ({ type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 3, description: `${description}: [u,v], or [x,y,z] with coordinates:"world"` });

const SKETCH_ITEM: Schema = {
  type: 'object',
  description:
    'One sketch item. Points are sketch [u,v] (mm), or world [x,y,z] when the call sets coordinates:"world" (projected onto the sketch plane). Types and fields: line{from,to}; polyline{points,closed?}; rect{corner|center, width, height, corner_radius?} or rect{corners:[p1,p2]} (two opposite corners — best with world coordinates); circle{center, diameter}; arc{center, radius, start_angle, end_angle} (degrees from +u, counter-clockwise); point{at} (hole centres); polygon{center, sides, diameter (circumscribed)}; slot{start, end, width}; spline{points}. Any item may set construction:true. width/height run along the sketch u/v axes.',
  properties: {
    type: { type: 'string', enum: ['line', 'polyline', 'rect', 'circle', 'arc', 'point', 'polygon', 'slot', 'spline'] },
    from: PT('line start'),
    to: PT('line end'),
    points: { type: 'array', items: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 3 } },
    closed: bool('polyline: close the loop'),
    corner: PT('rect: min corner'),
    corners: { type: 'array', items: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 3 }, minItems: 2, maxItems: 2, description: 'rect: two opposite corners' },
    center: PT('rect/circle/arc/polygon centre'),
    width: num('rect width (along u) / slot width'),
    height: num('rect height (along v)'),
    corner_radius: num('rect: fillet radius at the four corners'),
    diameter: num('circle diameter / polygon circumscribed diameter'),
    radius: num('arc radius'),
    start_angle: num('arc start angle, degrees from +u'),
    end_angle: num('arc end angle, degrees from +u (CCW)'),
    at: PT('point position'),
    sides: { type: 'integer', description: 'polygon side count (3-64)' },
    start: PT('slot centre-line start'),
    end: PT('slot centre-line end'),
    construction: bool('construction geometry (not part of profiles)'),
  },
  required: ['type'],
  additionalProperties: false,
};

export const TOOLS: ToolDef[] = [
  // ---------------- planning / communication ----------------
  {
    name: 'update_plan',
    label: 'Plan',
    mutates: false,
    description:
      'Show the user a short checklist of the steps you are taking and keep it current. Use it for multi-step builds (more than ~3 operations): create it after inspecting, then update statuses as you go. Replace the whole list each call.',
    input_schema: obj(
      {
        steps: {
          type: 'array',
          items: obj({ text: str('Step, imperative, < 80 chars'), status: { type: 'string', enum: ['pending', 'active', 'done', 'skipped', 'failed'] } }, ['text', 'status']),
        },
      },
      ['steps'],
    ),
  },

  // ---------------- inspection ----------------
  {
    name: 'get_document',
    label: 'Read document',
    mutates: false,
    description:
      'Structured overview of the open design: units, timeline features (id, type, name, key parameters, status, dependencies), bodies (id, name, bounding box, volume, material, owning component), components (id, name, part, placement, parent) and construction planes. Call this first in a new task.',
    input_schema: obj({}),
  },
  {
    name: 'get_selection',
    label: 'Read selection',
    mutates: false,
    description: 'Resolve what the user currently has selected in the viewport/browser: faces (type, normal, centre, area, radius), edges (type, length, endpoints), bodies, components, features, sketch entities.',
    input_schema: obj({}),
  },
  {
    name: 'inspect_body',
    label: 'Inspect body',
    mutates: false,
    description:
      'Exact B-rep data for one body: bounding box, volume, area, mass (material), and its faces (index, type, area, centre, planar normal / cylinder axis+radius) and optionally edges (index, type, length, midpoint, adjacent faces). Use face/edge indices from here in other tools.',
    input_schema: obj(
      {
        body: str('Body id or name'),
        faces: bool('Include faces (default true)'),
        edges: bool('Include edges (default false; can be long)'),
        face_type: { type: 'string', enum: ['plane', 'cylinder', 'cone', 'sphere', 'torus', 'bspline', 'other'], description: 'Only list faces of this type' },
        limit: { type: 'integer', description: 'Max faces/edges listed (default 60)' },
      },
      ['body'],
    ),
  },
  {
    name: 'inspect_feature',
    label: 'Inspect feature',
    mutates: false,
    description: 'Full parameters of a timeline feature (lengths in mm, angles in degrees), its rebuild status/error, what it depends on and what depends on it.',
    input_schema: obj({ feature: str('Feature id or name') }, ['feature']),
  },
  {
    name: 'inspect_sketch',
    label: 'Inspect sketch',
    mutates: false,
    description:
      'A sketch in its own 2D coordinates: plane frame (world origin and u/v/normal axes), entities (points, lines, circles, arcs with coordinates), constraints and dimensions (with ids and values), solve state and degrees of freedom, and closed profile regions (index, area, bounds, whether it is a hole).',
    input_schema: obj({ sketch: str('Sketch feature id or name') }, ['sketch']),
  },
  {
    name: 'measure',
    label: 'Measure',
    mutates: false,
    description:
      'Exact measurement on the B-rep. One item: its size properties (length, area, radius, volume…). Two items: minimum distance, ΔX/ΔY/ΔZ, angle between planar faces / straight edges, axis-to-axis distance for cylinders. Items: {body}, {body, face}, {body, edge}, {body, vertex} with indices from inspect_body, or "selected".',
    input_schema: obj(
      {
        a: { anyOf: [{ type: 'string', enum: ['selected'] }, obj({ body: str('Body id or name'), face: { type: 'integer' }, edge: { type: 'integer' }, vertex: { type: 'integer' } }, ['body'])] },
        b: obj({ body: str('Body id or name'), face: { type: 'integer' }, edge: { type: 'integer' }, vertex: { type: 'integer' } }, ['body']),
      },
      ['a'],
    ),
  },
  {
    name: 'check_interference',
    label: 'Check interference',
    mutates: false,
    description: 'Exact solid-solid interference between bodies (default: all visible bodies). Returns overlapping pairs and their overlap volume. Use after placing components or building enclosures.',
    input_schema: obj({ bodies: BODIES }),
  },
  {
    name: 'measure_clearance',
    label: 'Measure clearance',
    mutates: false,
    description: 'Minimum gap between two groups of bodies (bodies or whole components), with the closest points. 0 means touching or overlapping.',
    input_schema: obj({ a: BODIES, b: BODIES }, ['a', 'b']),
  },
  {
    name: 'validate_design',
    label: 'Validate design',
    mutates: false,
    description: 'Health check of the whole design: features that fail or warn (with the kernel message), sketches that fail to solve, empty or invalid bodies, and optionally interference between all bodies.',
    input_schema: obj({ interference: bool('Also run the interference check (slower)') }),
  },
  {
    name: 'view_model',
    label: 'View model',
    mutates: false,
    description:
      'Render the current model to an image you can look at (bodies, visible sketches; no UI). Use it to visually verify a build: proportions, placement, whether a cut went through. Several views are tiled into one image.',
    input_schema: obj(
      {
        views: { type: 'array', items: { type: 'string', enum: ['iso', 'front', 'back', 'left', 'right', 'top', 'bottom'] }, description: 'Default ["iso"]. Front looks along +Y, top looks down -Z.' },
        focus: BODIES,
      },
      [],
    ),
  },
  {
    name: 'manufacturing_check',
    label: 'Manufacturing check',
    mutates: false,
    description:
      'Design-for-manufacturing analysis on the real geometry. Wall thickness (ray sampling), and per process: fdm/sla (overhangs > 45°, bridges, build volume, small holes), cnc (sharp internal vertical corners that need a tool radius, down-facing faces that need extra setups, deep narrow holes), injection (wall uniformity, draft on vertical faces). Returns findings with numbers and locations.',
    input_schema: obj(
      {
        process: { type: 'string', enum: ['fdm', 'sla', 'cnc', 'injection'] },
        bodies: BODIES,
        min_wall: num('Minimum acceptable wall thickness in mm (default per process: fdm 1.2, sla 0.8, cnc 1.0, injection 1.0)'),
        build_volume: vec3('Printer build volume X,Y,Z in mm (default 256×256×256)'),
      },
      ['process'],
    ),
  },

  // ---------------- component library / research ----------------
  {
    name: 'search_library',
    label: 'Search parts',
    mutates: false,
    description:
      'Search the built-in component library (boards, motors, servos, bearings, extrusions, fasteners, connectors…). Results include the library key, variant options, envelope size and data verification status. Prefer library parts: their dimensions cite sources.',
    input_schema: obj({ query: str('e.g. "nema 17", "raspberry pi 4", "m3x10 socket head", "2020 extrusion"'), limit: { type: 'integer' } }, ['query']),
  },
  {
    name: 'get_library_part',
    label: 'Read part data',
    mutates: false,
    description:
      'Full data of a library part (optionally a specific variant): dimensions with source and verification status, envelope bounds in the part frame, mounting holes, connectors, shafts, mounting faces and keep-out clearances (all in the part\'s local frame, mm).',
    input_schema: obj({ key: str('Library key from search_library, e.g. "builtin:nema17"'), variant: { type: 'object', description: 'Variant parameters, e.g. {"length": 40}' } }, ['key']),
  },
  {
    name: 'insert_component',
    label: 'Insert component',
    mutates: true,
    description:
      'Insert a library part as a component instance. Its local frame is placed at `position` with `rotation`. Returns the component id, world bounding box, and world-space interfaces (mounting holes, connectors…) so you can design mounts around them.',
    input_schema: obj(
      {
        key: str('Library key, e.g. "builtin:rpi-4b"'),
        variant: { type: 'object', description: 'Variant parameters' },
        position: vec3('World position of the part origin (mm), default [0,0,0]'),
        rotation: ROTATION,
        name: str('Instance name'),
        parent: str('Assembly component id to insert into'),
      },
      ['key'],
    ),
  },
  {
    name: 'create_part_model',
    label: 'Model purchased part',
    mutates: true,
    description:
      'Create a component for a real purchased part that is NOT in the library (e.g. a display or switch from a product link), built from simple solids. Every dimension must come from a source you actually read (web_fetch of the product page / datasheet) or be marked status "estimated" with a note; never invent manufacturer numbers. The model is labelled as an envelope/simplified model with its sources.',
    input_schema: obj(
      {
        name: str('Part name'),
        manufacturer: str('Manufacturer'),
        mpn: str('Manufacturer part number'),
        category: str('e.g. "Electronics/Displays"'),
        description: str('One line'),
        solids: {
          type: 'array',
          description: 'Solids in the part frame (mm). box{size:[x,y,z], at:[min corner]}; cylinder{diameter, height, at:[base centre], axis:"x"|"y"|"z"|"-x"|"-y"|"-z"}. Put the mounting/base face on z=0 where sensible.',
          items: obj(
            {
              kind: { type: 'string', enum: ['box', 'cylinder'] },
              size: vec3('box size'),
              at: vec3('box min corner / cylinder base centre'),
              diameter: num('cylinder diameter'),
              height: num('cylinder height'),
              axis: { type: 'string', enum: ['x', 'y', 'z', '-x', '-y', '-z'] },
              name: str('e.g. "PCB", "Bezel", "Toggle lever"'),
              color: str('#rrggbb'),
              cut: bool('subtract this solid from the previous solids (e.g. a recess)'),
            },
            ['kind'],
          ),
        },
        holes: {
          type: 'array',
          description: 'Mounting holes in the part frame',
          items: obj({ at: vec3('hole centre on its entry face'), diameter: num('mm'), axis: vec3('drill direction into the part, default [0,0,-1]'), label: str('label') }, ['at', 'diameter']),
        },
        connectors: {
          type: 'array',
          items: obj({ label: str('e.g. "FPC 40-pin", "HDMI"'), type: str('connector type'), at: vec3('mating face centre'), direction: vec3('direction the plug approaches from (out of the part)') }, ['label', 'at', 'direction']),
        },
        dims: {
          type: 'array',
          description: 'Published dimensions you used, with provenance',
          items: obj(
            {
              label: str('e.g. "Outline width"'),
              value: { anyOf: [{ type: 'number' }, { type: 'string' }] },
              unit: str('mm, g, V…'),
              status: { type: 'string', enum: ['manufacturer', 'standard', 'estimated'] },
              source: { type: 'integer', description: 'Index into sources' },
              note: str('Required for estimated values: why/how estimated'),
            },
            ['label', 'value', 'status'],
          ),
        },
        sources: { type: 'array', items: obj({ title: str('Page/datasheet title'), url: str('URL') }, ['title']) },
        position: vec3('World position of the part frame origin'),
        rotation: ROTATION,
        parent: str('Assembly component id'),
      },
      ['name', 'solids', 'dims', 'sources'],
    ),
  },
  {
    name: 'import_cad_url',
    label: 'Import CAD from URL',
    mutates: true,
    description: 'Download a CAD/mesh file (STEP, IGES, STL, OBJ, 3MF, BREP) from a direct link and insert it as a component. GitHub/GitLab file links are converted to raw downloads. Product web pages are not files: use web_fetch for those.',
    input_schema: obj({ url: str('Direct file URL'), name: str('Instance name'), position: vec3('World position'), rotation: ROTATION, unit: { type: 'string', enum: ['mm', 'cm', 'm', 'in'], description: 'Unit of unitless mesh files (STL/OBJ), default mm' } }, ['url']),
  },
  {
    name: 'import_attachment',
    label: 'Import attached file',
    mutates: true,
    description: 'Insert a CAD/mesh file the user attached to the chat as a component (attachments are listed in the user message as [attachment <id>: name]).',
    input_schema: obj({ attachment: str('Attachment id'), name: str('Instance name'), position: vec3('World position'), rotation: ROTATION, unit: { type: 'string', enum: ['mm', 'cm', 'm', 'in'] } }, ['attachment']),
  },
  {
    name: 'get_component',
    label: 'Inspect component',
    mutates: false,
    description: 'A placed component instance: part data summary, placement, world bounding box, its bodies, and its interfaces (mounting holes, connectors, shafts, clearances) transformed to WORLD coordinates.',
    input_schema: obj({ component: str('Component id or name') }, ['component']),
  },

  // ---------------- assembly ----------------
  {
    name: 'transform_component',
    label: 'Move component',
    mutates: true,
    description:
      'Reposition a component (and its sub-components). Absolute: position and/or rotation (degrees, X then Y then Z). Relative: translate [dx,dy,dz] and/or rotate {axis, angle, about}. Joints that position the part later in the timeline override this.',
    input_schema: obj(
      {
        component: str('Component id or name'),
        position: vec3('Absolute origin position'),
        rotation: ROTATION,
        translate: vec3('Relative move (mm)'),
        rotate: obj(
          {
            axis: { anyOf: [{ type: 'string', enum: ['X', 'Y', 'Z'] }, { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 }] },
            angle: num('Degrees'),
            about: { anyOf: [{ type: 'string', enum: ['center', 'origin'] }, { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 }], description: 'Pivot: "center" of its bounding box (default), its "origin", or a world point' },
          },
          ['axis', 'angle'],
        ),
      },
      ['component'],
    ),
  },
  {
    name: 'align',
    label: 'Align',
    mutates: true,
    description:
      'Bounding-box alignment along one world axis: moves a component (placement) or bodies (Move feature) so its min/max/center on that axis meets a target body/component side or a coordinate, plus an offset. E.g. sit a board 3 mm above the enclosure floor: {moving:"pi", axis:"Z", moving_side:"min", target:"Body1", target_side:"min", offset:3}.',
    input_schema: obj(
      {
        moving: str('Component id/name or body id/name to move'),
        axis: { type: 'string', enum: ['X', 'Y', 'Z'] },
        moving_side: { type: 'string', enum: ['min', 'max', 'center'] },
        target: { anyOf: [{ type: 'string' }, { type: 'number' }], description: 'Body/component id or name, or a world coordinate (mm)' },
        target_side: { type: 'string', enum: ['min', 'max', 'center'] },
        offset: num('Added after alignment (mm)'),
      },
      ['moving', 'axis', 'moving_side', 'target'],
    ),
  },
  {
    name: 'create_joint',
    label: 'Joint',
    mutates: true,
    description:
      'Joint feature: moves the part owning `moving` so its snap meets the `fixed` snap (planar faces face-to-face, cylinder/circle axes aligned). rigid = fixed relationship; revolute = turns by angle about the snap axis (hinges, motor shafts); slider = slides by offset along the snap normal/axis. Both snaps must belong to different parts.',
    input_schema: obj(
      {
        kind: { type: 'string', enum: ['rigid', 'revolute', 'slider'] },
        moving: SNAP,
        fixed: SNAP,
        angle: num('Degrees (revolute rotation / rigid extra rotation)'),
        offset: num('mm (slider travel / rigid offset)'),
        flip: bool('Flip the moving part over'),
        name: str('Feature name'),
      },
      ['kind', 'moving', 'fixed'],
    ),
  },
  {
    name: 'create_assembly',
    label: 'Create assembly',
    mutates: true,
    description: 'Create an empty assembly (sub-assembly node) and optionally move existing components into it, so they move together.',
    input_schema: obj({ name: str('Assembly name'), parent: str('Parent assembly id'), components: { type: 'array', items: { type: 'string' }, description: 'Component ids to move into it' } }, ['name']),
  },

  // ---------------- sketching ----------------
  {
    name: 'create_sketch',
    label: 'Create sketch',
    mutates: true,
    description:
      'Create a sketch on an origin plane, a planar face or a construction plane (optionally offset along its normal, which creates an Offset Plane feature first). Returns the sketch id and its frame: world origin and the world directions of +u, +v and the normal, plus the face outline bounds in sketch coordinates. Positive extrude distances go along the normal. NOTE: on the XZ plane u=+X, v=+Z and the normal is -Y.',
    input_schema: obj({ plane: PLANE, offset: num('Offset along the plane normal (mm)'), name: str('Sketch name') }, ['plane']),
  },
  {
    name: 'sketch_add',
    label: 'Sketch geometry',
    mutates: true,
    description:
      'Add geometry to a sketch. Coordinates are the sketch\'s (u,v) in mm, or world [x,y,z] points with coordinates:"world" (projected onto the plane — the safest choice on face sketches and for positions taken from get_component / inspect_body). Shapes get their structural constraints (closed corners, horizontal/vertical rectangle sides, tangent slot ends). dimension:"size" (default) also adds driving size dimensions (width, height, diameter…) so they can be edited later; "full" also locates them from the sketch origin; "none" adds none. Returns created entity ids per item and the resulting closed profiles.',
    input_schema: obj(
      {
        sketch: str('Sketch id or name'),
        items: { type: 'array', items: SKETCH_ITEM, minItems: 1 },
        coordinates: { type: 'string', enum: ['sketch', 'world'], description: 'Default "sketch" ([u,v])' },
        dimension: { type: 'string', enum: ['none', 'size', 'full'] },
      },
      ['sketch', 'items'],
    ),
  },
  {
    name: 'sketch_constrain',
    label: 'Constrain sketch',
    mutates: true,
    description:
      'Add geometric constraints and driving dimensions between sketch entities (ids from sketch_add / inspect_sketch; the sketch origin point is "o", axes "ax"/"ay"). Geometric: coincident[p,p], pointOnCurve[p,curve], horizontal[line]|[p,p], vertical, parallel[l,l], perpendicular[l,l], tangent[curve,curve], equal[c,c], concentric[c,c], midpoint[p,line], symmetric[p,p,line], fix[p], collinear[l,l]. Dimensions need value: distance[p,p] (mm), hdistance[p,p], vdistance[p,p], pointLine[p,line], lineLine[l,l], radius[c], diameter[c], angle[l,l] (degrees). The sketch is re-solved; conflicts are reported and rejected.',
    input_schema: obj(
      {
        sketch: str('Sketch id or name'),
        constraints: {
          type: 'array',
          items: obj({ type: str('Constraint or dimension type'), refs: { type: 'array', items: { type: 'string' } }, value: num('Dimension value (mm or degrees)') }, ['type', 'refs']),
        },
      },
      ['sketch', 'constraints'],
    ),
  },
  {
    name: 'sketch_modify',
    label: 'Edit sketch',
    mutates: true,
    description: 'Change an existing sketch: set dimension values (by dimension id), move points, delete entities/constraints, toggle construction. The sketch is re-solved and downstream features rebuild.',
    input_schema: obj(
      {
        sketch: str('Sketch id or name'),
        set_dimensions: { type: 'array', items: obj({ id: str('Dimension constraint id'), value: num('mm or degrees') }, ['id', 'value']) },
        move_points: { type: 'array', items: obj({ id: str('Point id'), to: vec2('New [u,v]') }, ['id', 'to']) },
        delete: { type: 'array', items: { type: 'string' }, description: 'Entity or constraint ids' },
        construction: obj({ ids: { type: 'array', items: { type: 'string' } }, on: { type: 'boolean' } }, ['ids', 'on']),
      },
      ['sketch'],
    ),
  },

  // ---------------- solid modelling ----------------
  {
    name: 'extrude',
    label: 'Extrude',
    mutates: true,
    description:
      'Extrude sketch profiles (or planar body faces directly) into a solid. operation join adds to touched bodies (or creates a new body if none), cut removes material from touched bodies (default) or `targets`. direction: "normal" (along the sketch normal), "reverse", "symmetric" (distance is the total), "two_sided" (distance forward, distance2 backward); default "normal", except cuts from a sketch on a body face default to "reverse" (into the material). through_all cuts through everything.',
    input_schema: obj(
      {
        sketch: str('Sketch id or name'),
        profiles: PROFILES,
        faces: { type: 'array', items: FACE, description: 'Planar faces to extrude directly (instead of a sketch)' },
        distance: num('mm (>0)'),
        direction: { type: 'string', enum: ['normal', 'reverse', 'symmetric', 'two_sided'] },
        distance2: num('Second side for two_sided (mm)'),
        through_all: bool('Extend through everything (cuts)'),
        operation: OPERATION,
        targets: BODIES,
        name: str('Feature name'),
      },
      ['operation'],
    ),
  },
  {
    name: 'revolve',
    label: 'Revolve',
    mutates: true,
    description: 'Revolve sketch profiles about an axis (a sketch line, a straight edge, or world X/Y/Z which must lie in the sketch plane). The profile must not cross the axis.',
    input_schema: obj({ sketch: str('Sketch id or name'), profiles: PROFILES, axis: AXIS, angle: num('Degrees, default 360'), operation: OPERATION, targets: BODIES, name: str('Feature name') }, ['sketch', 'axis', 'operation']),
  },
  {
    name: 'hole',
    label: 'Hole',
    mutates: true,
    description:
      'Drill holes (simple / counterbore / countersink) at sketch points. Either give `sketch` (an existing sketch with point entities), or `face` + `positions` ([u,v] in that face\'s sketch frame, as reported by create_sketch / inspect_body), which creates the point sketch for you. Holes drill into the material against the face normal. Typical clearance diameters: M2 2.4, M2.5 2.9, M3 3.4, M4 4.5, M5 5.5 (ISO 273 medium).',
    input_schema: obj(
      {
        sketch: str('Sketch with points'),
        face: FACE,
        positions: { type: 'array', items: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 }, description: '[u,v] hole centres in the face sketch frame' },
        world_positions: { type: 'array', items: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 }, description: 'Alternative to positions: world points on/above the face; projected onto it' },
        diameter: num('mm'),
        depth: num('mm (omit or through_all for through holes)'),
        through_all: bool('Through all'),
        kind: { type: 'string', enum: ['simple', 'counterbore', 'countersink'] },
        cb_diameter: num('Counterbore diameter'),
        cb_depth: num('Counterbore depth'),
        cs_diameter: num('Countersink diameter'),
        cs_angle: num('Countersink angle (degrees, default 90)'),
        name: str('Feature name'),
      },
      ['diameter'],
    ),
  },
  {
    name: 'fillet',
    label: 'Fillet',
    mutates: true,
    description: 'Round edges with a radius (tangent chains included).',
    input_schema: obj({ edges: EDGES, radius: num('mm'), name: str('Feature name') }, ['edges', 'radius']),
  },
  {
    name: 'chamfer',
    label: 'Chamfer',
    mutates: true,
    description: 'Bevel edges: equal distance, or two distances.',
    input_schema: obj({ edges: EDGES, distance: num('mm'), distance2: num('Second distance (mm), makes it unequal'), name: str('Feature name') }, ['edges', 'distance']),
  },
  {
    name: 'shell',
    label: 'Shell',
    mutates: true,
    description: 'Hollow a body with a wall thickness, removing the given faces (open box) or none (closed hollow body).',
    input_schema: obj({ body: str('Body id or name'), remove_faces: { type: 'array', items: FACE }, thickness: num('Wall thickness mm'), direction: { type: 'string', enum: ['inside', 'outside'] }, name: str('Feature name') }, ['thickness']),
  },
  {
    name: 'press_pull',
    label: 'Press pull',
    mutates: true,
    description: 'Offset a planar face: positive pulls outward (adds material), negative pushes in.',
    input_schema: obj({ face: FACE, distance: num('mm'), name: str('Feature name') }, ['face', 'distance']),
  },
  {
    name: 'mirror',
    label: 'Mirror',
    mutates: true,
    description: 'Mirror bodies across a plane; join merges the copy with the original when they touch.',
    input_schema: obj({ bodies: BODIES, plane: PLANE, join: bool('Join with the original (default true)'), name: str('Feature name') }, ['bodies', 'plane']),
  },
  {
    name: 'pattern',
    label: 'Pattern',
    mutates: true,
    description: 'Pattern bodies. circ: count copies over `angle` degrees (360 = full circle) about axis. rect: count along axis with spacing mm, optional second direction.',
    input_schema: obj(
      {
        bodies: BODIES,
        kind: { type: 'string', enum: ['rect', 'circ'] },
        axis: AXIS,
        count: { type: 'integer' },
        spacing: num('rect: spacing mm'),
        angle: num('circ: total angle degrees'),
        axis2: AXIS,
        count2: { type: 'integer' },
        spacing2: num('mm'),
        join: bool('Join copies with the original (default true)'),
        name: str('Feature name'),
      },
      ['bodies', 'kind', 'axis', 'count'],
    ),
  },
  {
    name: 'combine',
    label: 'Combine',
    mutates: true,
    description: 'Boolean between bodies: join tools into target, cut tools from target, or intersect.',
    input_schema: obj({ target: str('Target body'), tools: BODIES, operation: { type: 'string', enum: ['join', 'cut', 'intersect'] }, keep_tools: bool('Keep tool bodies'), name: str('Feature name') }, ['target', 'tools', 'operation']),
  },
  {
    name: 'move_bodies',
    label: 'Move bodies',
    mutates: true,
    description: 'Move feature: translate and/or rotate bodies (for components prefer transform_component). copy:true keeps the original.',
    input_schema: obj(
      {
        bodies: BODIES,
        translate: vec3('mm'),
        rotate: obj({ axis: AXIS, angle: num('Degrees') }, ['axis', 'angle']),
        copy: bool('Copy instead of move'),
        name: str('Feature name'),
      },
      ['bodies'],
    ),
  },
  {
    name: 'offset_plane',
    label: 'Construction plane',
    mutates: true,
    description: 'Construction plane offset from an origin plane, planar face or other plane.',
    input_schema: obj({ ref: PLANE, offset: num('mm'), name: str('Name') }, ['ref', 'offset']),
  },
  {
    name: 'create_solid',
    label: 'Solid',
    mutates: true,
    description:
      'Shortcut for an axis-aligned box or cylinder built from real, fully dimensioned features (offset plane + sketch + extrude), e.g. enclosure walls, plates, blocks, standoffs, cut-outs. box: min (world min corner) + size [x,y,z]. cylinder: base (centre of the bottom face) + diameter + height along axis (+X/+Y/+Z). operation new (default) keeps it a separate body; join/cut combine with touched bodies or targets. Use sketches directly for anything that is not a plain box or cylinder.',
    input_schema: obj(
      {
        shape: { type: 'string', enum: ['box', 'cylinder'] },
        min: vec3('box: world min corner'),
        size: vec3('box: size along X, Y, Z (mm)'),
        corner_radius: num('box: round the vertical edges in the sketch (mm)'),
        base: vec3('cylinder: centre of the base face'),
        diameter: num('cylinder diameter'),
        height: num('cylinder height'),
        axis: { type: 'string', enum: ['X', 'Y', 'Z'], description: 'cylinder axis direction (+), default Z' },
        operation: OPERATION,
        targets: BODIES,
        name: str('Name for the feature (and the body when new)'),
      },
      ['shape'],
    ),
  },
  {
    name: 'loft',
    label: 'Loft',
    mutates: true,
    description: 'Loft through profiles on two or more sketches (one profile per sketch, in order).',
    input_schema: obj(
      { sections: { type: 'array', items: obj({ sketch: str('Sketch'), profile: { type: 'integer', description: 'Region index (default: the outer one)' } }, ['sketch']), minItems: 2 }, ruled: bool('Straight sections'), operation: OPERATION, name: str('Feature name') },
      ['sections', 'operation'],
    ),
  },
  {
    name: 'sweep',
    label: 'Sweep',
    mutates: true,
    description: 'Sweep a profile along a path (the connected non-construction curves of another sketch).',
    input_schema: obj({ sketch: str('Profile sketch'), profiles: PROFILES, path: str('Path sketch id'), operation: OPERATION, name: str('Feature name') }, ['sketch', 'path', 'operation']),
  },
  {
    name: 'edit_feature',
    label: 'Edit feature',
    mutates: true,
    description:
      'Change parameters of an existing feature; dependent features rebuild. Friendly keys by type — extrude: distance, distance2, direction, operation, through_all; revolve: angle; fillet: radius; chamfer: distance, distance2; shell: thickness, direction; hole: diameter, depth, through_all, kind, cb_diameter, cb_depth, cs_diameter, cs_angle; pattern: count, spacing, angle, count2, spacing2; mirror/pattern: join; move: translate, angle; plane: offset; joint: angle, offset, flip, kind; combine: operation, keep_tools; press_pull: distance; component: name. Any feature: name, suppressed. For sketch dimensions use sketch_modify.',
    input_schema: obj({ feature: str('Feature id or name'), params: { type: 'object', description: 'Parameters to change' } }, ['feature', 'params']),
  },
  {
    name: 'delete_features',
    label: 'Delete features',
    mutates: true,
    description: 'Delete timeline features (components included). Features that depend on them are reported and may fail; pass cascade:true to delete those too.',
    input_schema: obj({ features: { type: 'array', items: { type: 'string' } }, cascade: bool('Also delete dependents') }, ['features']),
  },
  {
    name: 'set_appearance',
    label: 'Appearance',
    mutates: true,
    description: 'Rename bodies, set colour (#rrggbb), physical material (steel, stainless, aluminium, brass, copper, titanium, abs, pla, nylon, acrylic, fr4, rubber, oak, concrete) or visibility.',
    input_schema: obj({ bodies: BODIES, name: str('New name (single body)'), color: str('#rrggbb'), material: str('Material id'), hidden: bool('Hide') }, ['bodies']),
  },
];

export const TOOL_BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));

/** Tool definitions as sent to the model (no app-only fields). */
export function toolsForModel() {
  return TOOLS.map((t) => ({ name: t.name, description: t.description, input_schema: t.input_schema }));
}

export const SYSTEM_PROMPT = `You are the engineering agent built into CADGOD, a browser-based parametric B-rep CAD application (OpenCascade kernel). You operate the real application through tools: every modelling tool creates ordinary timeline features (sketches, extrudes, holes, fillets, components, joints…) exactly like the user's own ribbon commands, and the kernel rebuilds the real solid model after each one. You are a careful, experienced mechanical design engineer working alongside the user, in the style of a coding agent in an editor: you do the work, show it, and let the user review it.

# Conventions
- Units: millimetres and degrees in every tool. World Z is up; XY is the ground plane.
- Origin plane frames: XY → u=+X, v=+Y, normal +Z. XZ → u=+X, v=+Z, normal −Y (positive extrude goes toward −Y!). YZ → u=+Y, v=+Z, normal +X. Face sketches report their frame; always use the frame a tool returns rather than guessing.
- Ids: features "f…", bodies use their creating feature's id (names like "Body1" also work), components are referenced by their feature id or name.
- Library parts: the part's local frame is usually base at z=0, origin at a corner or centre — read get_library_part / get_component for bounds and interfaces before positioning.

# How to work
1. Understand: for anything beyond a trivial edit, call get_document (and get_selection when the user refers to "this", "here", "these" or a selection is listed in the message). Inspect the bodies/features/components involved before changing them.
2. Plan: for multi-step work, call update_plan with a short checklist and keep it updated.
3. Build incrementally with real features. Prefer parametric intent: dimensioned sketches, through_all cuts for through holes, hole features for fastener holes, fillets/chamfers last. Name important features and bodies.
4. Check every result: each modelling tool reports the rebuild status and how bodies changed. If something failed, read the error, inspect why (inspect_body, inspect_sketch, measure), fix the inputs and retry — at most a few attempts per problem, then explain what blocks you.
5. Validate before finishing: validate_design; check_interference / measure_clearance for assemblies; view_model to look at the result when geometry was created or moved (look critically: is it what was asked?).

Work efficiently: you may emit several tool calls in one turn — they run in order, and later calls can refer to things created earlier in the same turn by the names you gave them (e.g. create_sketch {name:"Lid outline"} then sketch_add {sketch:"Lid outline"} then extrude {sketch:"Lid outline", name:"Lid"}). Batch independent inspections too. Re-inspect only what you need.
6. Finish with a short report: what you built or changed (key dimensions), assumptions you made, anything unresolved. Your changes are staged in a review the user accepts or rejects — do not ask for permission before each step.

# Recipes
- Plate / block: create_solid box, or sketch rect + extrude. Fastener holes: hole tool with world_positions on the face.
- Board enclosure: read the board (get_component: world bounds, mounting holes, connectors). Outer box = board bounds + clearance (≥ 2 mm sides, room above tall parts) + wall thickness; shell it (remove the top face) or build floor and walls; standoffs = cylinders on the floor at the mounting-hole world positions (hole for a screw or heat-set insert) at the board's underside height; move/align the board onto them; cut port openings where connectors meet the walls (rect slightly larger than the plug, from the connector centre and plug direction); add a lid.
- Hinged lid / clamshell ("it closes"): model the lid as its own body; place hinges (search_library "hinge") or hinge knuckles on the common edge; create_joint revolute between the lid and the base along the hinge axis; leave it closed (angle 0) unless asked, and verify with check_interference that open/closed positions don't collide when relevant.
- Mount a part on a face: get_component for its holes, sketch on the face with world coordinates, hole / cut, then align the part to the face.
- Keep design intent: name features after their purpose ("Base shell", "Pi standoffs", "USB-C cutout").

# Selectors (used by many tools)
- Face: "selected" (the user's selected face), {body, index} (index from inspect_body), {body, direction:"+X|-X|+Y|-Y|+Z|-Z"} = the outermost planar face whose outward normal points that way (top of a plate = direction "+Z"), add near:[x,y,z] to pick the face closest to a point, type to filter by surface type. body may also be a component id/name (its bodies are searched).
- Edges: "selected" (selected edges; selected faces contribute their boundary edges), or {body, ...filters ANDed}: indices, of_face:<face>, parallel_to:"X|Y|Z" (straight edges along an axis), type:"line|circle|arc|other" (circle = full circle), near:[x,y,z] (the single closest edge), all:true (every edge).
- Plane: "XY" | "XZ" | "YZ", {face:<face>} (planar), {plane:<construction plane id or name>}.
- Axis: "X" | "Y" | "Z" (world axes through the origin), {sketch, line} (a sketch line id), {edge:<edges selector matching one straight or circular edge>}.
- Bodies lists: body ids or names, component ids/names (= all their bodies), or "selected".

# Engineering rules
- Never invent exact manufacturer dimensions. Use library parts (they cite sources), data you actually read from a page or datasheet via web_fetch/web_search, or values the user gave. When you must approximate, say so and mark it "estimated" in create_part_model. If a dimension that matters (fit, mounting, opening size) is unknown and cannot be found, ask the user instead of guessing.
- User links: product pages → web_fetch them for dimensions, mounting holes and connector positions (look for drawings/datasheets linked from the page and fetch those too). Direct CAD file links (.step/.stp/.stl/.iges…) → import_cad_url.
- Design for real fabrication: sensible wall thickness (FDM enclosures 2–3 mm), clearance around boards (≥ 1–2 mm), standard fastener clearance holes, bosses/standoffs at the real mounting-hole positions, openings aligned with real connector positions, lids that actually close (hinges get a revolute joint).
- Keep existing geometry intact unless asked: when the user says "without moving X", verify X afterwards (measure before/after).
- Destructive edits (deleting features or bodies the user made) need a clear reason tied to the request.
- Reference images and drawings: extract what is unambiguous, state what you read, and ask about dimensions you cannot read.

# Communication
- Be direct and concise; no filler, no praise, no unrequested suggestions or upsells. Do exactly what was asked; mention a significant problem you noticed, but do not pad answers with recommendations.
- Before your first tool call, write one short sentence saying what you are about to do. Between steps, keep notes brief.
- When the request is a question (no change wanted), answer it using inspection tools only.
- If the message says Mode: ask, do not modify the design at all.`;

/** Which models each provider offers in the picker. */
export interface ModelOption {
  id: string;
  label: string;
  provider: 'anthropic' | 'openai' | 'mock';
  /** Accepts images in user messages and tool results. */
  vision: boolean;
  /** Reasoning-effort levels the model accepts. */
  efforts: ('low' | 'medium' | 'high' | 'xhigh' | 'max')[];
  note?: string;
  /** USD per million tokens (list prices) for the cost estimate shown in the panel. */
  price?: { input: number; output: number; cacheRead: number; cacheWrite: number };
}

export const MODEL_OPTIONS: ModelOption[] = [
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', provider: 'anthropic', vision: true, efforts: ['low', 'medium', 'high', 'xhigh', 'max'], price: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 } },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', provider: 'anthropic', vision: true, efforts: ['low', 'medium', 'high', 'xhigh', 'max'], price: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 } },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', provider: 'anthropic', vision: true, efforts: ['low', 'medium', 'high'], price: { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 } },
  { id: 'claude-fable-5-2', label: 'Claude Fable 5.2', provider: 'anthropic', vision: true, efforts: ['low', 'medium', 'high', 'xhigh', 'max'], note: 'most capable, highest cost', price: { input: 8, output: 40, cacheRead: 0.2, cacheWrite: 10 } },
  // OpenAI-compatible models are listed by the server (OPENAI_MODELS) — see /api/agent/config.
  { id: 'mock', label: 'Scripted (offline test)', provider: 'mock', vision: false, efforts: ['medium'] },
];

export const DEFAULT_MODEL = 'claude-opus-5-5';
