# Component library, import and reuse

How CADGOD finds, inserts, imports, copies and describes real-world parts. For developers extending the library or building on component data.

## What users get

- **Component library** (`Shift+I`, ribbon *Insert › Component*, or type a part into `Ctrl+K`): instant, typo-tolerant search over part names, manufacturers, part numbers and sizes. Queries like `m3x12`, `608`, `mgn12h` or `jst xh 4 pin` select the matching variant. The panel has category, manufacturer, "verified only" and "fits within L×W×H" filters. Tabs cover favourites, recent parts, *My parts* and *Community*. Each result has a thumbnail rendered from the real B-rep. The detail pane has an orbitable 3D preview, variant pickers, dimensions with per-value provenance, interfaces, links, licence and related/alternative parts.
- **Placement**: *Insert* (or Enter) starts a ghost that seats the part's base on the face under the cursor, or on the ground grid. `R`/`Shift+R` rotates 90°, `Tab` changes which side faces down, `[`/`]` rotates by 15°, `Shift`+click places another copy, `Enter` places at the origin and `Esc` cancels. *Insert into* places the part inside an existing assembly.
- **Components are assembly entities**: every insert or import is a `component` timeline feature. It has an identity, an origin, a metadata snapshot, a placement and a parent assembly. Its bodies move together under Move and Joint, and nested sub-assemblies move with their parent. The browser shows the assembly tree, which supports drag-to-reparent and a context menu.
- **Universal import**: STEP, IGES, STL, OBJ, 3MF, DXF, BREP and `.cadgod` files arrive by drag-and-drop (one or many), the file picker, a URL (GitHub/GitLab links are converted to raw downloads) or the clipboard (files, URLs, or pasted STEP/STL/OBJ/DXF text). An import dialog shows the parse result, the assembly tree, warnings and errors, unit choice for unitless meshes, and a live kernel preview.
- **Copy & paste across designs**: components (with sub-assemblies), bodies and sketches. A body is pasted with its feature history when that history builds exactly the copied bodies. Otherwise it is pasted as exact B-rep, as it is with `Ctrl+Shift+V`. Pasted sketch geometry goes into the open sketch when there is one.
- **Reuse**: *Save to My parts* stores any component, or any selection of bodies, as a reusable library entry. Designs from the public gallery or this browser can be inserted as components with their full feature history embedded.
- **Bill of materials** (*Inspect › BOM*, CSV export) and an **interface API** for analysis tools.

## Architecture

```
src/library/types.ts          ComponentSpec, provenance (Verification, SourceRef, Dim), recipe DSL, interfaces
src/library/catalog/*.ts      built-in families (electronics, motion, hardware)
src/library/registry.ts       providers -> entries; specFor() / geometryFor()
src/library/search.ts         index + scoring (fuzzy, part numbers, implied variants, filters)
src/library/placement.ts      seatTransform(): base side + spin onto a surface
src/library/geometry.ts       analytic recipe bounds, world-space interfaces
src/library/userLibrary.ts    "My parts" provider (IndexedDB)
src/library/community.ts      community provider + submit / review client
src/kernel/component.ts       evalComponent(): recipe | file (STEP/BREP/mesh/IGES) | design | group
src/kernel/iges.ts            IGES -> B-rep (trimmed surfaces and manifold solid B-rep objects)
src/kernel/export.ts          writeStepAssembly(): named, nested STEP via XCAF
src/kernel/lineage.ts         features that build a set of bodies (copy with history)
src/exchange/*.ts             codec, format detection, STL/OBJ/3MF, STEP product structure, IGES parser
src/state/components.ts       insert, placement session, editing, assemblies, componentApi
src/state/importer.ts         import sessions (files, URL, clipboard text)
src/state/clipboard.ts        copy / paste payloads
server/components.ts          /api/components (community submissions, review)
```

### Documents

A `ComponentFeature` stores a **snapshot**, so documents stay self-contained and portable even if the library changes:

- `spec`: identity, metadata, provenance, part recipes and interfaces.
- `geometry`: one of
  - `recipe`: built from `spec.parts`.
  - `file`: the encoded file data plus a content hash and, for STEP, the assembly tree.
  - `design`: an embedded feature history.
  - `group`: an empty assembly.
- `origin`: where it came from (library provider and family, file, design or clipboard).
- `placement`: position plus XYZ Euler angles. `R = Rz·Ry·Rx`; see `core/xform.ts`.
- `parent`: the parent assembly, resolved lazily so the timeline order does not matter.

Embedded file data is deflated and base64-encoded with a `z1:` prefix (`exchange/codec.ts`). Regeneration cache keys use the content hash instead of the data.

### Kernel

`evalComponent` builds solids, applies the placement and registers component nodes in `ModelState.comps`. STEP assemblies get one node per product instance. Every body carries `comp` (owning node), `xf` (accumulated transform) and a default colour and material.

`rigidSet()` makes Move and Joint carry whole components and their descendants. A joint whose two snaps lie on the same component is rejected.

`RegenResult.components` exposes each node's world transform and bodies.

### STEP assemblies

On **import**, `exchange/stepStructure.ts` reads PRODUCT, NEXT_ASSEMBLY_USAGE_OCCURRENCE and CONTEXT_DEPENDENT_SHAPE_REPRESENTATION transforms from the file text, following OCCT's rule for reversed representation relationships. OCCT's located solids are then matched to product instances by transform. All solids of one product instance become one body.

On **export**, `writeStepAssembly` writes component bodies in the component frame and places them with the component transform. Sub-assemblies nest, and every product and instance is named. The round trip is covered by `tests/import.test.ts`.

## Provenance rules (enforced by tests)

Every dimension has a `status` and, unless it is an explained estimate, a `src` pointing at an entry in `spec.sources`:

| Status | Meaning |
| --- | --- |
| `manufacturer` | Read from the manufacturer's own drawing or datasheet |
| `standard` | Defined by a published standard (ISO, IEC, NEMA…) |
| `estimated` | Approximation (scaled from a drawing, typical value, simplified envelope). Needs a source or a note |
| `imported` | Geometry from a user's file; metadata unverified |
| `community` | User-contributed; never shown as verified, even after review |

`tests/library.test.ts` fails when a verified dimension has no source, an estimate has no explanation, a related/alternative id dangles, a part builds invalid geometry, or the generated envelope disagrees with the declared size. **Never type a number you have not read in a source; mark it `estimated` with a note instead.** Geometry fidelity (`envelope` / `simplified` / `detailed` / `exact`) is tracked separately from data verification.

## Adding a component family

1. Find a primary source: the manufacturer's drawing or datasheet, or the standard. Record its URL and the section or page.
2. Add a `ComponentFamily` to the matching catalog file:

```ts
const myPart: ComponentFamily = {
  id: 'vendor-part',                         // stable, unique
  name: 'Vendor Part 123',
  category: 'Electronics/Sensors',           // first segment is a top-level tab
  manufacturer: 'Vendor', mpn: 'VP-123',
  description: '…', tags: ['sensor', '…'], aliases: ['…'],
  params: [{ key: 'size', label: 'Size', options: ['A', 'B'], default: 'A' }],  // optional variants
  matchVariant: (q) => /…/.test(q) ? { size: 'B' } : null,                       // optional
  related: ['arduino-uno-r3'], alternatives: ['hc-sr04'],
  build(v) {
    return specOf(this, 1, {
      verification: 'manufacturer', fidelity: 'simplified',
      dims: [dim('size.x', 'Length', 40, 'mm', 'manufacturer', 'ds')],
      sources: [src('ds', 'Vendor VP-123 datasheet rev C', 'manufacturer', 'https://…', 'p. 4')],
      links: { datasheet: 'https://…' },
      parts: [{ name: 'Body', color: COLORS.black, material: 'abs', solid: box(40, 20, 10) }],
      interfaces: { holes: [boardHole('h1', 2.5, 2.5, 1.6, 2.7, 'M2.5', 'manufacturer', 'ds')] },
    });
  },
};
```

3. Use the local frame convention: boards have their origin at the lower-left corner with the PCB bottom at z = 0; screws have the head bearing face at z = 0. Put mounting holes, connectors (`dir` = the direction the mating plug comes from), shafts and keep-out boxes in `interfaces`. Placement, the BOM and analysis tools all read them.
4. Run `npm test`. The library tests build every family, and every variant of every parameter.

New sources (vendor catalogues, an internal parts database) belong in a new `ComponentProvider`, registered with `registerProvider()`. Search, previews, insertion and the BOM pick it up automatically.

## Built-in catalogue sources

| Family | Source |
| --- | --- |
| Arduino UNO R3 / Nano / Mega 2560 | Arduino datasheets A000066 §5.4, A000005 §6, A000067 §6; Arduino Store / docs tech specs |
| Raspberry Pi 4 / 5 / Zero 2 W | Raspberry Pi Ltd mechanical drawings RP-008343, RP-008347, RP-008358; product briefs; Pi 4 datasheet |
| ESP32-WROOM-32E | Espressif datasheet v2.1 §10.1 |
| HC-SR04 | Elecfreaks datasheet (via SparkFun) |
| NHD-0216K1Z 16×2 LCD | Newhaven Display mechanical drawing Rev 1A |
| JST XH headers | JST eXH datasheet |
| Omron B3F-1000 | Omron B3F datasheet |
| Songle SRD relay | Songle SRD datasheet |
| LM7805 (TO-220) | TI LM340 datasheet SNOSBT0L |
| SG90 / MG996R | Tower Pro datasheets |
| 28BYJ-48 | Changzhou Fulling Motor datasheet |
| Pololu micro metal gearmotor | Pololu #2361 specifications |
| HIWIN MGN7/9/12/15 | HIWIN MG series catalogue G99TE24-2410, p. 89 |
| NEMA 17 / 23 frames | NEMA ICS 16 frame interface (body and shaft lengths marked estimated) |
| ISO fasteners, bearings, threads | ISO 4762, 7380, 10642, 4017, 4032, 10511, 7089, 261, 273, 15, 286, 2904, 53 |
| Batteries | IEC 60086-2 sizes; IEC 61960 designation (18650 marked estimated) |
| 2020 / 2040 extrusion | Distributor data only (Electrokit): **estimated**, simplified slot profile |

## Import formats

| Format | Notes |
| --- | --- |
| STEP (AP203/214/242) | Solids, or closed surface models made solid. Assembly names, nesting and positions are kept. Units come from the file |
| IGES 5.x | Trimmed surfaces (144) on 128/108/120/122, and manifold solid B-rep objects (186/514/510/508/504/502) on 190/192/194/196/198 and B-spline surfaces. Faces are sewn with a size-relative tolerance and closed shells become solids |
| STL (ASCII/binary), OBJ, 3MF | Welded meshes become B-rep. Closed meshes become solids, with coplanar triangles merged up to 20k triangles; open meshes stay surfaces. Limit is 150k triangles. 3MF units, components and build transforms are applied. STL/OBJ need a unit choice |
| DXF | Into the open sketch, or a new sketch on XY |
| BREP | OpenCascade native |
| `.cadgod` | Opened as a design, or inserted as a component with its history |

Embedded geometry above 3.5 MB (encoded) still saves locally but is too large for the public gallery, and the user is warned. The hard limit is 24 MB.

## Community components

- `POST /api/components` takes a submission. It is stored as **pending**: input is sanitised, sizes are limited, only `http(s)` links are kept, `verification` is forced to `community`, and the licence and a rights confirmation are required.
- `GET /api/components` lists approved parts. With `?mine=<anonymous browser id>` it also returns that submitter's pending ones.
- Review uses `GET ?status=pending`, `PATCH /api/components/:id {status, notes}` and `DELETE`. These require the `x-review-token` header to equal the server's `COMPONENT_REVIEW_TOKEN`. To review in the UI, set `localStorage['cadgod.reviewToken']`; the queue then appears in the library's Community tab.

Storage is the Supabase bucket `components` (`items/<id>.json`). The server side lives in `server/components.ts`, with the Vite dev middleware and the Vercel functions in `api/components/`.

## Data sources investigated

| Source | What it offers | Status in CADGOD |
| --- | --- | --- |
| Manufacturer datasheets and drawings | Authoritative dimensions | Used: geometry is generated from the published numbers; datasheets and official CAD pages are linked, never mirrored |
| Standards (ISO / IEC / NEMA) | Dimensional tables for generic parts | Used for fasteners, bearings, threads, frames and batteries |
| [KiCad 3D models](https://www.kicad.org/libraries/license/) | STEP models of electronic packages and connectors | Candidate provider. CC-BY-SA 4.0 with an exception that frees designs made with them; redistributing the models *as a collection* must keep the licence and attribution |
| [FreeCAD parts library](https://wiki.freecad.org/Parts_Library_Workbench) | Community mechanical parts | Candidate. Described as CC-BY 3.0; verify the repository's licence files per part before bundling |
| [Nexar / Octopart API](https://nexar.com/api) | Manufacturer, MPN, distributor and lifecycle data (GraphQL, OAuth) | Recommended metadata provider (alternatives, availability). Needs an API key; the free tier is limited |
| [TraceParts API](https://developers.traceparts.com/reference) | Supplier CAD downloads by part number | Partner integration: requires an API key and per-user sign-up for each download. Link out, do not cache |
| [McMaster-Carr CAD](https://www.mcmaster.com/termsandconditions) | CAD for catalogue items | Not usable as a data source: the terms limit use to evaluating purchases. Link only |
| Public gallery designs | Users' CADGOD designs | Insertable as embedded designs; the licence is shown as "no licence stated" and not redistributable |

## Testing

- `npm test` runs the unit and kernel tests. Library, search, import, IGES and assembly behaviour are covered in `tests/library.test.ts`, `search.test.ts`, `import.test.ts` and `iges.test.ts`.
- The UI end-to-end suites need the dev server (`npm run dev`) and Firefox: `scripts/e2e-library.mjs` and `scripts/e2e-import.mjs`.
- Real-world check: a Parasolid/FEMAP "IGES solid" export (PETSc's `nozzle.igs`, 14 faces on planes, cones, tori and B-splines) imports as one valid solid. The file is third-party and not committed.

## Known limitations

- Colours are not written to STEP: the bundled OpenCascade build lacks the `Quantity_Color` enum binding. Names and structure are kept.
- Threads, gear teeth and extrusion slot undercuts are not modelled. They appear as envelopes or plain cylinders and are recorded as interfaces.
- IGES: parameter-space-only boundaries, ruled surfaces (118), offset surfaces (140) and conics (104) are skipped, with a warning.
- URL import depends on the host allowing cross-origin downloads.
