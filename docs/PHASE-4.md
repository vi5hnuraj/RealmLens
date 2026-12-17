# Phase 4 — Interactive local GnoVM debugger

Phase 4 adds a dedicated `/debug` workspace that debugs local Gno packages with
the real GnoVM debugger hook. It does not use traces or mocks for stepping.

No mainnet state was changed and nothing was deployed in this phase. Phase 3
commit `5d8a7c1` remains untouched. Phase 5 was not started.

## 1. Files changed

### Go backend

- `gnolens/debugger/types.go`: status, error, breakpoint, source, package, location,
  frame, state and source-content types.
- `gnolens/debugger/catalog.go`: safe package catalog and source loading.
- `gnolens/debugger/session.go`: one real GnoVM session per goroutine.
- `gnolens/debugger/manager.go`: manager, limits, idle cleanup and janitor.
- `gnolens/debugger/protocol.go`: stdio JSON-lines daemon protocol.
- `gnolens/cmd/gnolens/debug_daemon.go`: `debug-daemon -root DIR` command.
- `gnolens/cmd/gnolens/main.go`: dispatch for `debug-daemon`.
- `gnolens/vm/locals.go`: exported `RenderValue`.
- `gnolens/vm/run.go`: exported `PanicText`.
- `gnolens/testdata/debugstep/main.gno` and `gnomod.toml`.
- `gnolens/testdata/debugpanic/main.gno` and `gnomod.toml`.
- `gnolens/testdata/debugloop/main.gno` and `gnomod.toml`.
- `gnolens/debugger/debugger_test.go` and `protocol_test.go`.

### Web backend and UI

- `src/types/debug.ts`: debug API types.
- `src/lib/debug/server.ts`: daemon spawn, JSON bridge, local-only guard, token
  handling, body and breakpoint parsing.
- `src/lib/debug/session.ts`: pure UI state helpers.
- `src/lib/debug/__tests__/session.test.ts`: helper tests.
- `src/app/api/debug/packages/route.ts`: package catalog route.
- `src/app/api/debug/sessions/route.ts`: create session route.
- `src/app/api/debug/sessions/[id]/route.ts`: read and delete session routes.
- `src/app/api/debug/sessions/[id]/command/route.ts`: Continue/Pause/Step actions.
- `src/app/api/debug/sessions/[id]/breakpoints/route.ts`: replace breakpoints.
- `src/app/api/debug/sessions/[id]/source/route.ts`: read one loaded source file.
- `src/app/api/debug/__tests__/routes.test.ts`: route tests.
- `src/components/debug/debug-workspace.tsx`: debugger workspace.
- `src/app/debug/page.tsx`: `/debug` route.
- `src/app/page.tsx`: home link to `/debug`.
- `src/components/value-tree.tsx`: note wrapping fix.
- `src/app/compare/page.tsx`: accessible label while a comparison runs.

### Documentation

- `docs/PHASE-4-DESIGN.md`: design and limitation record, updated with actual
  source-location parsing and loopback-header handling.
- `docs/PHASE-4.md`: this report.
- `README.md`, `docs/ARCHITECTURE.md` and `docs/ANALYSIS.md`: updated Phase 4
  sections.

## 2. Architecture and actual GnoVM APIs

The debugger uses the real exported Gno hook:

```go
Machine.Debugger.Enable(reader, writer, getSrc)
```

`Machine.Debugger.Serve(addr)` was not used because it opens an unauthenticated
TCP listener with no loopback or session model.

Gno keeps the debugger struct fields private (`breakpoints`, `call`, `blocks`,
`loc`). Gno exposes only the command stream. Therefore Phase 4 implements
control from the outside:

- At every debugger callback the session answers the Gno `s` command.
- Step Into pauses at the next source-line change. Same-line column changes are
  skipped.
- Step Over pauses when real frame depth is `<=` the starting depth and the
  location is different from the starting location.
- Step Out pauses when real frame depth is `<` the starting depth.
- Continue auto-issues `s` at each source-line pause until a breakpoint, a pause
  request, program end or error. This keeps Pause responsive. Gno's own `c`
  command cannot be interrupted because it never reads while running.
- Pause and Stop take effect at the next source-line boundary.
- Stop raises a private sentinel panic from the debugger reader. The session
  goroutine recovers it as `stopped`. The local store is discarded.

Source location uses Gno's own debugger output header:

```text
> func pkg/file:line:col
```

`Session.Write` parses this header and stores Gno's exact `loc`. If the header
is missing, the code falls back to `LastBlock`, block source location, `Exprs`
and `Stmts`, the same algorithm as `vm.Tracer.location`.

Call stacks come from `Machine.Frames`. Locals come from active blocks of each
frame and are rendered by `vm.RenderValue`. That renderer runs no guest code and
has bounded depth, item count, node count and cycle detection.

Frames, locals and logs are captured while the VM goroutine is blocked in
`Read`. Requests only read snapshots; they never touch the machine while it
runs.

### Daemon and session model

The Go daemon has no network listener. It speaks JSON lines over stdin/stdout.
Next starts one child lazily with:

1. `GNOLENS_BIN`, if set;
2. `gnolens` on `PATH`;
3. `go run ./cmd/gnolens debug-daemon -root DIR`.

The child exits when stdin closes. Next kills it on process exit.

Session limits:

- Maximum 4 live sessions.
- Idle timeout 15 minutes.
- Janitor sweep every 30 seconds.
- Janitor never expires `starting` or `running` sessions.
- Default debug step limit 5,000,000 source-line checkpoints.
- Logs bounded to 200 chunks of 500 bytes.
- Frames bounded to 32; locals bounded to 16 per frame.
- Source files capped at 512 KiB for serving.

### Package safety

The daemon exposes only direct child directories of the root that contain `.gno`
files. The default root is `<repo>/gnolens/testdata`; override it with
`REALMLENS_DEBUG_ROOT`. The browser sends a package id, never a filesystem
path. Imports that match another catalog package are loaded as dependencies in
dependency order. Source endpoints look up files in the session source map; they
do not join request paths to the filesystem.

### Loopback and token safety

Every `/api/debug/*` route checks loopback:

- `Host` must be a loopback address such as `127.0.0.1`, `localhost` or `[::1]`.
- `X-Forwarded-For`, `X-Forwarded-Host`, `X-Real-IP` and `Forwarded` are
  rejected unless every value they carry is loopback. Next adds loopback
  `X-Forwarded-*` values to its own local requests.
- `Forwarded` is rejected.
- On Vercel, all debug routes return `503 debug-engine-missing`.

Session routes require `X-Debug-Token`. Session ids are 128-bit random values and
tokens are 256-bit random values. Token checks use constant-time comparison.
State responses never include the token.

## 3. Implemented features

- Package selection from the safe catalog.
- Real session creation and deletion.
- Pause at entry.
- Continue, Pause, Step Into, Step Over and Step Out.
- Source breakpoints set and removed by clicking the gutter.
- Current source location and current line highlight.
- Real call stack with frame selection.
- Per-frame scalar, struct, map, slice, array and pointer values in `ValueTree`.
- VM output capture.
- Panic and execution-error status with error text.
- Normal completion status.
- Multiple independent sessions.
- Desktop two-column layout and 390 px mobile layout.
- Unavailable state for a hosted or engine-missing build.
- Existing RealmLens routes remain functional.

## 4. Unsupported capabilities

These are not implemented because Gno v1.8.1 does not expose a safe API for
them. They are not simulated.

- Expression evaluation and variable mutation. Gno's evaluator can run guest
  code; Phase 4 is inspect-only.
- Reverse execution.
- Column, conditional or watchpoint breakpoints. Breakpoints are line-based.
- Attaching to an already running VM.
- Interrupting one VM operation in the middle. Pause and Stop wait for the next
  source-line boundary.
- Gno debugger commands `print`, `up`, `down` and the debugger's own source
  listing. Source display uses the indexed source map.
- Package globals, stored on-chain objects and stored references are not shown.
  Function values, package values and stored references show an explicit
  `not inspected` note.

## 5. API routes

| Method and path | Purpose |
| --- | --- |
| `GET /api/debug/packages` | List safe fixture packages under the root. |
| `POST /api/debug/sessions` | Create a session with `{packageId, breakpoints?}`. Returns `{sessionId, token, state}`. |
| `GET /api/debug/sessions/:id` | Read the current state snapshot. |
| `POST /api/debug/sessions/:id/command` | `{action}`: `continue`, `pause`, `stepInto`, `stepOver`, `stepOut`. |
| `PUT /api/debug/sessions/:id/breakpoints` | Replace breakpoints with `{breakpoints:[{pkgPath?, file, line}]}`. |
| `GET /api/debug/sessions/:id/source?pkgPath=&file=` | Read one loaded source file. |
| `DELETE /api/debug/sessions/:id` | Stop the VM safely and remove the session. |

Errors use `{error, code, message}` with status 400, 403, 404, 409, 500, 503
or 504.

## 6. Local setup

Prerequisites:

- Node.js 20 or later.
- Go 1.24 or later for local debugging.
- A built `gnolens` binary, or the Go toolchain for `go run`.

Commands:

```bash
npm ci
npm run build
GNOLENS_BIN=/tmp/gnolens-p4 npm start
```

Then open `http://127.0.0.1:3000/debug`. The daemon starts automatically on
the first debug request. Run the production server on `127.0.0.1`, not
`0.0.0.0`.

Fixture packages are under `gnolens/testdata`: `debugstep`, `debugpanic` and
`debugloop`. Use `REALMLENS_DEBUG_ROOT` to point at another fixture directory.

## 7. Controls

- **Continue**: run until a breakpoint, pause request, completion or error.
- **Pause**: request a pause at the next source-line boundary.
- **Step Into**: execute to the next source line, entering calls.
- **Step Over**: execute to the next source line in the current frame.
- **Step Out**: run until the current frame returns.
- **Stop**: unwind the VM at the next source-line boundary and remove the
  session.

The source gutter toggles line breakpoints. The call stack selects a frame for
variable inspection. Composite values expand in `ValueTree`.

## 8. Testing and verification

### Commands run

| Check | Result |
| --- | --- |
| `gofmt -l .` | no output |
| `go vet ./...` | clean |
| `go test ./...` | 128 pass: analysis 56, debugger 11, cmd/gnolens 13, trace 25, vm 23 |
| `go test -race ./debugger ./vm` | pass |
| `npx tsc --noEmit` | pass |
| `npx vitest run` | 164 pass, 8 skipped (19 files) |
| `npm run lint` | clean |
| `npm run build` | pass, no Turbopack tracing warning |

### Chrome browser audit

The production build was served on `127.0.0.1` with `GNOLENS_BIN` pointing at
a built `gnolens` binary and `REALMLENS_TRACE_DIR=realmlens-traces`. Chrome
headless was driven over the DevTools Protocol. Each audit checked expected
content, horizontal overflow (`scrollWidth <= innerWidth`), accessible names for
buttons and form fields, and browser console/page errors.

The main audit covered 15 states:

- package picker and session creation;
- breakpoint creation, hit and removal;
- Continue and Pause;
- Step Into, Step Over and Step Out;
- call-stack frame selection;
- variable inspection and value expansion;
- normal completion;
- Stop and cleanup;
- panic fixture and error state;
- variable inspection on a paused frame;
- mobile layout at 390 px;
- home page link to `/debug`;
- existing trace overview;
- existing gas profiler;
- existing compare page;
- hosted unavailable state.

A second audit used two tabs to verify two independent sessions:

- tab A stayed paused on `debugstep` while tab B ran `debugpanic` to failure;
- tab B then ran `debugloop` and was stopped while tab A stayed paused;
- cleanup left the package picker on both tabs.

Result: 18 audits passed, 0 horizontal overflow at desktop and mobile widths,
0 unnamed buttons or fields, 0 console exceptions or page errors. The only
expected network failures were the deliberate 404 and 503 checks.

Screenshots are in `docs/images/phase4/`.

### API latency

Median of 15 state reads and single measurements against a local production
server with a prebuilt `gnolens` binary:

| Operation | Time |
| --- | --- |
| `GET /api/debug/packages` | 68.8 ms |
| Create `debugstep` session | 45.0 ms |
| Continue to breakpoint | 4.1 ms |
| Step Into | 2.2 ms |
| Step Out | 3.6 ms |
| `GET /api/debug/sessions/:id` | 1.6 ms median |
| Delete paused session | 3.7 ms |
| Continue endless loop | 304.3 ms (returns `running`) |
| Pause endless loop | 3.3 ms |
| Delete running session | 2.2 ms |

Hosted checks returned `503 debug-engine-missing` for both packages and session
creation. Non-loopback `Host` returned `403`, and a non-loopback
`X-Forwarded-For` value returned `403`.

## 9. Security and concurrency findings

- No network listener is added. The daemon speaks only over stdin/stdout.
- Loopback checks reject non-loopback hosts and forwarded values.
- Session ids and tokens use `crypto/rand`. Token comparison is constant-time.
- State responses do not include tokens.
- Package ids come from the safe catalog. Breakpoints and source requests are
  validated against loaded files and line counts.
- Source files are capped at 512 KiB. Breakpoints are capped at 64.
- Maximum 4 sessions prevents unbounded resource use.
- Idle sessions expire after 15 minutes. `running` and `starting` sessions are
  not expired.
- One goroutine runs each machine. Machine reads happen only in that goroutine.
- Session state, snapshots, logs, breakpoints and command fields use one mutex.
- `go test -race ./debugger ./vm` passes.
- Go tests include an endless-loop pause/stop case and check goroutine cleanup.
- Stop uses a private sentinel panic recovered at the session boundary. No
  external code can raise it.
- No secrets are written to storage, URLs or logs. Tokens live in page memory.
- The hosted build returns `503 debug-engine-missing`; it never runs the
  debugger.

## 10. Known limitations

- Pause and Stop take effect at the next source-line boundary. A single VM
  operation that never returns cannot be interrupted safely by Go.
- Auto-continue uses Gno's line-step command at each source line under the
  hood, so it is slower than native continue. Normal trace runs without
  debugging have no extra debugger overhead.
- The Gno debugger's own source listing runs inside the hook and its output is
  discarded. Source display comes from the loaded source map.
- Variables are read from active blocks of each frame. Package globals, stored
  references and on-chain objects are not shown. Function values, package values
  and stored references show an explicit `not inspected` note.
- Breakpoints are line-based. Column, conditional and watchpoint breakpoints are
  not supported.
- Source is read-only in the browser. The workspace does not edit package files.
- The panic snapshot is captured from the live VM at the error boundary. In the
  `debugpanic` fixture it can show VM-internal locals such as `exception` and a
  truncated local list because of the 16-local cap.
- Sessions are local-only, single-user, memory-only and lost when the daemon
  exits or after the idle timeout.
- The debugger needs a local Go toolchain or a built `gnolens` binary. A
  hosted build shows the unavailable state.
- There is no syntax highlighting and no optional dependency for it. Code
  scrolls inside its own panel.
- The value tree is limited to depth 4, 40 items per container and 400 nodes
  per value.

## 11. Commit and push status

Phase 4 was committed as one independent commit on `main` and pushed to
`origin/main` after all checks in section 8 passed. Phase 3 commit `5d8a7c1`
remains in history. The commit hash and push confirmation are given in the
Phase 4 completion report. Phase 5 was not started.
