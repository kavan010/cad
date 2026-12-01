# AI agent

The agent is a CAD engineer that operates the real application: every change it makes is an ordinary timeline feature (sketch, extrude, hole, fillet, component, joint…) built by the same kernel path as the ribbon commands, and every change is staged for review.

## Using it

- **Open**: the **Agent** button at the top right, or `Ctrl+L` (again, while the input is focused, closes it). The panel sits to the right of Properties and never covers the viewport; drag its left edge to resize. It never opens by itself and makes no unprompted suggestions.
- **Context**: whatever is selected (faces, edges, bodies, components, sketches) is shown as chips above the input and sent with the message. Click a chip to leave it out.
- **Attachments**: paste or drop images (photos, screenshots, sketches), PDFs (drawings, datasheets) and CAD files (STEP, IGES, STL, OBJ, 3MF, BREP, DXF, `.cadgod`). Links in the message are read with web fetch; direct CAD file links are imported.
- **Modes**: *Agent* changes the design; *Ask* only inspects and answers (modifying tools are refused).
- **Review**: changes appear live, tinted green (new) and amber (changed) in the viewport, with red ghosts for removed bodies. The review bar lists added/modified/removed features with parameter diffs, geometry changes and failures. *Accept* turns the whole session into **one undo step**; *Reject* reverts exactly what the agent changed (your own edits made meanwhile are kept). Individual features can be reverted from the list. Follow-up messages keep adding to the same pending change set.
- **Checkpoints**: hover a message → *Restore checkpoint* puts the design back to how it was before that message (undoable).
- **Stop**: the stop button or `Esc` in the input. A new message while the agent runs interrupts and redirects it.
- History is saved per design (IndexedDB) and restored on reload.

## Setup

Keys live on the server only. For local development put them in `.env.local` (re-read on every request, no restart needed):

```
ANTHROPIC_API_KEY=sk-ant-...
# optional, any OpenAI-compatible Chat Completions endpoint:
OPENAI_API_KEY=...
OPENAI_BASE_URL=https://api.openai.com/v1
OPENAI_MODELS=model-a,model-b
# optional: require this token from the browser (localStorage "cadgod.agent.token")
AGENT_ACCESS_TOKEN=...
```

On Vercel set the same variables in the project environment. **The endpoint spends your API credit: before deploying publicly, set `AGENT_ACCESS_TOKEN` or put the app behind authentication.**

## Architecture

```
src/agent/spec.ts        tool contract (JSON schemas) + system prompt + model list — shared with the server
server/agent.ts          /api/agent/config | /turn (one streamed model turn) | /fetch (SSRF-guarded CAD download)
server/agentMock.ts      scripted offline model for end-to-end tests ("test: plate" …), dev only
src/agent/runtime.ts     the agent loop (browser): stream a turn, run tools in order, retries, limits, interrupts
src/agent/api.ts         SSE client for /api/agent/turn
src/agent/tools/*.ts     tool executors: inspect, sketch, model, assembly (+ dfm.ts manufacturing analysis)
src/agent/cad.ts         reference resolution (bodies, faces, edges, planes, axes), commit + rebuild + rollback
src/agent/txn.ts         change set: records each agent step, diff for review, accept / reject / revert
src/agent/context.ts     selection chips and the per-message context block
src/agent/state.ts       panel state; conversations (UI transcript + exact API transcript)
src/agent/persist.ts     conversations and checkpoints in IndexedDB
src/ui/agent/*           panel, review, composer, markdown
```

**Why the loop runs in the browser.** The tools act on the live document and the OpenCascade worker in the page. The server only relays one model turn at a time and adds the system prompt and tool definitions, so the key never reaches the browser and the browser cannot change the prompt or tools.

**Provider layer.** The conversation is stored in Anthropic Messages format. `server/agent.ts` sends it to Claude as is, or converts it for OpenAI-compatible Chat Completions (images in tool results become a follow-up user message; PDFs are not forwarded). Both are normalised into the same event stream: `meta`, `block_start`, `delta`, `block_stop`, `done`, `error`. Adding a provider means adding one function there.

**Claude request.** Messages API, streaming, `claude-opus-5-5` by default (the picker also offers Sonnet 5.5, Haiku 5.5 and Fable 5.2). It uses:

- adaptive thinking with `display: "updates"`, so the agent's progress notes between tool calls are shown;
- `output_config.effort` (picker, default `high`);
- server-side `web_search` / `web_fetch` tools for product pages and datasheets;
- `eager_input_streaming` on client tools, with every input validated against its schema before it runs (`validate.ts`);
- prompt caching: a stable system prompt and tool list, plus automatic caching of the growing conversation;
- server-side refusal fallbacks (`fallbacks: "default"`);
- `block_binding.prefix_mismatch_behavior: "drop_block"`, so a saved chat resumed after a prompt or tool change keeps working.

The transcript is append-only: assistant content (thinking blocks included) is replayed verbatim, and per-message context is appended with the user's text and never edited.

**Transactions.** `cad.change()` commits one step through the normal history (label `AI: …`), waits for the rebuild and checks the features it created. A step whose feature fails, a cut that removes nothing, or holes that miss the part are rolled back without a trace, and the model gets the kernel's message to correct itself. Successful steps are recorded in `txn.ts` against the state before the agent started.

**Limits.** Each user message allows up to 90 model turns and 260 tool calls. Retryable API errors are retried 3 times with backoff. The agent stops before the context exceeds 850k tokens.

## Tools

Inspection: `get_document`, `get_selection`, `inspect_body`, `inspect_feature`, `inspect_sketch`, `measure`, `check_interference`, `measure_clearance`, `validate_design`, `view_model` (renders views the model can see), `manufacturing_check` (wall thickness by ray casting, FDM/SLA overhangs and build volume, CNC internal corners, setups and deep holes, injection draft and uniformity).

Sketch: `create_sketch` (origin planes, faces, construction planes, offsets; returns the frame), `sketch_add` (line, polyline, rect, circle, arc, point, polygon, slot, spline, in sketch or world coordinates; with structural constraints and optional dimensions), `sketch_constrain`, `sketch_modify`.

Modelling: `extrude`, `revolve`, `hole`, `fillet`, `chamfer`, `shell`, `press_pull`, `mirror`, `pattern`, `combine`, `move_bodies`, `offset_plane`, `create_solid` (box or cylinder built from a dimensioned sketch), `loft`, `sweep`, `edit_feature`, `delete_features`, `set_appearance`.

Assembly: `search_library`, `get_library_part`, `insert_component`, `create_part_model` (a purchased part modelled from cited sources; refuses "manufacturer" values without a source), `import_cad_url`, `import_attachment`, `get_component` (interfaces in world coordinates), `transform_component`, `align`, `create_joint`, `create_assembly`.

Selectors: faces are `"selected"`, `{body, index}`, `{body, direction:"+Z"}` or `{body, near:[x,y,z]}`. Edge sets are `"selected"` or `{body, …filters}`, with filters `indices`, `of_face`, `parallel_to`, `type`, `near` and `all`. Bodies can be given by id, by name, or by a component id (meaning all of its bodies).

## Tests

- `tests/agent.test.ts`: the tool contract (names, schemas, one executor per tool), input validation, review diffs and the manufacturing analysis.
- `scripts/e2e-agent.mjs` (Firefox, against a freshly started dev server): every major tool against the real kernel, including failure rollback, world-coordinate sketches, accept/reject/undo and the viewport diff. It then runs the full chat loop through the UI with the scripted model: streaming, tool activity, plan, review, accept, reject from the badge, reject keeping a user edit, interrupt, checkpoint restore and persistence.
