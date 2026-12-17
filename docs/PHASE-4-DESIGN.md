# Phase 4 design — Interactive local GnoVM debugger

## 1. What exists before Phase 4

- `gnolens/vm` runs a local package with `test.Machine` (Gno v1.8.1). It
  enables the real hook `Machine.Debugger.Enable(reader, writer, sourceLookup)`.
  The GnoVM calls `Machine.Debug()` before every VM operation when the debugger
  is enabled (`gnovm/pkg/gnolang/machine.go`, `runOnce`).
- In `debugger.go`, Gno's debugger is a small command loop. `Enable` stores the
  reader, writer and source helper. On `DebugAtCmd` it reads one line from the
  reader. The line `s` (the `step` command) asks the machine to return to
  `DebugAtCmd` at the next source-line change; `n`, `si`, `so`, `c`, `b` and
  `clear` are other commands in the same loop.
- `gnolens/vm` already uses this hook for tracing: its `Read` always answers
  `s`, and its `Write` snapshots the paused machine. That is why traces show
  real source lines and frame data.
- The Gno debugger struct fields (`breakpoints`, `call`, `blocks`, `loc`) are
  private. Only `Enable`, `Disable` and the command stream are exported.
  `Machine.Debugger.Serve(addr)` would open a TCP listener and accept one raw
  debugger connection; Phase 4 does not use it because it has no authentication,
  no loopback restriction and no session model.

## 2. What can be controlled safely with Gno v1.8.1 APIs

| Capability | Real API or data | Notes |
| --- | --- | --- |
| Pause at entry | `Debugger.Enable`, reader callback | VM is paused inside `Debug()` before the first `main` operation. Package load and `init` finish first, as in `vm.Run`. |
| Step Into | Gno debugger command `s` | `s` makes `Debug()` stop at the next source-line change (`loc != prevLoc && File != ""`), the same command `gno run -debug` uses. |
| Step Over | Gno debugger command `s` plus real call depth | Session records frame depth at the pause. At each source-line pause it keeps issuing `s` until real depth is `<=` start depth and the location is not the start location. This matches Gno's `next` rule without changing VM internals. |
| Step Out | Gno debugger command `s` plus real call depth | Keeps issuing `s` until real frame depth is `<` start depth. |
| Continue | Gno debugger command `s` plus session breakpoint check | Auto-issues `s` at each source-line pause until a breakpoint, a pause request, program end or error. This keeps Pause responsive; Gno's own `c` command cannot be interrupted because it never calls the reader while running. |
| Pause while running | Session flag checked at the next source-line pause | Takes effect at the next source-line boundary, not in the middle of one operation. |
| Source breakpoints | Session list of `{pkgPath, file, line}` validated against loaded source | Checked against the real VM location at each source-line pause. Removing a breakpoint removes it from the list; it does not change VM state. |
| Source location | Gno debugger output header `> func pkg/file:line:col` parsed from `Session.Write`, with fallback to `Machine.LastBlock()`, block source location, `Exprs`, `Stmts` | Gno keeps its exact `Debugger.loc` private and prints it at each command point. Parsing that header gives the real VM location (including the call line when a frame returns). The fallback is the same algorithm as `vm.Tracer.location` and Gno `debugUpdateLocation`. |
| Call stack | `Machine.Frames` | Named function frames (`Func != nil`) from the live stack, top first; `Func.GetSource(m.Store)` gives declaration path; `Frame.Source.GetLine()` gives the call site for outer frames. |
| Locals and values | `Machine.LastBlock()` / active frame blocks, block `Source.GetBlockNames`, `GetLocalIndex` | Rendered by the existing safe `vm.renderValue` reader: no Gno code runs, bounded depth/items/nodes, cycle check. Function, package and stored-reference values show an explicit unavailable note. |
| Panic and VM errors | Go panic from `RunMain`, formatted by existing `vm.panicText` | Session status becomes `failed`, with the VM error text, last location, stack and logs. |
| Stop | Local sentinel panic raised from the debugger reader, recovered at the session goroutine boundary | Gno has no cancel API on `Machine`. Unwinding at the next debugger callback stops the VM; the throwaway store is discarded. Stop takes effect at the next source-line pause (immediate while paused). |

Gno also has `print`/`up`/`down` commands and `debugEvalExpr`. Phase 4 does not
expose expression evaluation or variable mutation because Gno's evaluator can
run guest code and the task only asks for inspection. Setting a variable,
changing execution, reverse execution, and attaching to an already running VM
are not supported by Gno v1.8.1's exported debugger API and are not simulated.

## 3. Architecture

```
Browser /debug
  │  same-origin fetch with X-Debug-Token header
  ▼
Next.js /api/debug/* routes (Node runtime)
  │  loopback Host check; token forwarded, not logged
  │  one lazy child process held on globalThis
  ▼
gnolens debug-daemon  (stdio JSON-lines control channel)
  │  SessionManager (max 4 sessions, idle cleanup, random id + token)
  ▼
debugger.Session
  │  one goroutine per session running the real Gno machine
  │  Gno Debugger.Enable(reader, writer, sourceLookup)
  ▼
gnovm/pkg/gnolang Machine (own store per session; no chain, no RPC)
```

The daemon is a local child process, not a network listener. Its stdin/stdout
are the control channel; Next starts it with `GNOLENS_BIN`, `gnolens` on PATH,
or `go run ./cmd/gnolens debug-daemon`. The child exits when its stdin closes
(Next exits or restarts), and the Next client also kills it on process exit.
If no Go toolchain or binary exists, routes return `503 debug-engine-missing`
and the UI shows an unavailable state. No hosted execution endpoint is added.

### Package access

`debug-daemon -root DIR` exposes only direct child directories of `DIR` that
contain `.gno` files. Package paths come from each directory's `gnomod.toml`
(or a derived `gno.land/r/demo/<dir>` path). The browser sends a package **id**
from the catalog, never a filesystem path. Imports that match another catalog
package are loaded as dependencies, in dependency order, before the main
package. All source endpoints look up files in the session's loaded source map;
request paths are never joined to the filesystem.

Default root: `<repo>/gnolens/testdata`. Override with
`REALMLENS_DEBUG_ROOT` for another fixture directory. No request parameter can
change the root.

## 4. Session lifecycle and state machine

Statuses:

- `starting`: machine is loading package/deps before the debugger is enabled.
- `paused`: VM goroutine is blocked inside the Gno debugger reader, with a
  snapshot of location, frames, locals and logs published.
- `running`: a command is in progress: continue, step, or a resume between
  source-line pauses in auto-continue.
- `finished`: `RunMain` returned normally.
- `failed`: Gno panic or execution error; error text is set. A debugger step
  limit also ends here with a clear message.
- `stopped`: Stop/Delete was requested and the VM unwound.
- `stopping` is not a stored state; Delete waits for the session done channel.

Transitions:

```
create → paused(entry)
paused --stepInto/stepOver/stepOut/continue--> running → paused | finished | failed
running --pause--> paused(by request) | finished | failed
paused/running --stop/delete--> stopped
finished/failed --delete--> removed
```

Each pause publishes one immutable state snapshot and bumps `revision`.
Requests only read snapshots; they never touch the machine while it is running.
The VM goroutine publishes snapshots while it is blocked in `Read`, so no lock
is held on the machine by another goroutine.

### Command channel

1. Gno's scanner calls `Session.Read` at a debugger command point.
2. `Read` computes the real location and frame depth. If the current mode says
   pause, it captures frames/locals/logs, sets `paused` and waits on a condition
   variable for a command.
3. A command sets the pending command, changes status to `running`, broadcasts,
   and waits up to 300 ms for the session to settle back to `paused`,
   `finished` or `failed`. Pause requests wait up to 5 seconds.
4. If the timeout expires first (for example `continue` with no breakpoint in a
   long loop), the request returns the `running` snapshot. The UI then polls
   `GET state` at 500 ms only while `running` and stops polling as soon as the
   state is settled. Stepping commands normally settle immediately.

Breakpoints are replaced atomically by `PUT breakpoints`. They are validated
against the real line count of a loaded source file. IDs are assigned by the
session. A breakpoint matches `loc.File` (base name), `loc.Line` and, when set,
`loc.PkgPath`. Breakpoints work while paused or running.

## 5. Concurrency, safety and cleanup

- One goroutine runs the machine. All machine reads happen only in that
  goroutine at a debugger pause or in the panic defer after `RunMain` exits.
- Session state, snapshots, logs, breakpoints and command fields use one mutex.
  Waiters use a broadcast channel that is closed and replaced on every state
  change, so timed waits cannot miss a change.
- Stop sets `stopRequested` and broadcasts. Paused readers wake and panic with
  the private stop sentinel; running auto-continue hits the next `Read` and
  panics there. The session goroutine recovers the sentinel as `stopped`; a
  real Gno panic becomes `failed`. The store is local and discarded.
- A debug step limit (default 5,000,000 source-line checkpoints per session)
  stops accidental infinite auto-continue loops with a clear error.
- Idle sessions expire after 15 minutes (configurable for tests). A janitor
  goroutine sweeps; `Manager.Close` stops it and stops all sessions.
- Maximum 4 live sessions. Excess creates return `too-many-sessions` (HTTP 409).
- Session ids and tokens are 128-bit and 256-bit random values from
  `crypto/rand`. Token checks use constant-time compare. A missing session id
  and a wrong token both fail without exposing whether another session exists
  (wrong token returns `unauthorized`, 403; unknown id returns `invalid-session`,
  404).
- Logs are bounded (200 chunks, 500 bytes each). Frame snapshots are bounded
  (32 frames, 16 locals per frame, existing value tree limits). Source files
  are capped at 512 KiB for serving.
- Existing tracing is unchanged: when no debugger session is used,
  `Debugger.Enable` is not called by the new code, and `vm.Run` code paths are
  untouched except for an exported wrapper around existing value/panic
  helpers.

## 6. API surface

All routes check loopback (`Host` must be a loopback address such as `127.0.0.1`,
`localhost` or `[::1]`). A request is rejected if `X-Forwarded-For`,
`X-Forwarded-Host`, `X-Real-IP` or `Forwarded` carries a non-loopback value or
if `Forwarded` is present. Next adds loopback `X-Forwarded-*` values to its own
local requests, so only loopback values are accepted. Session routes require
`X-Debug-Token`.

| Method and path | Purpose |
| --- | --- |
| `GET /api/debug/packages` | List safe fixture packages under the root. |
| `POST /api/debug/sessions` | Create a session with `{packageId, breakpoints?}`. Returns `{sessionId, token, state}`. |
| `GET /api/debug/sessions/:id` | Read the current state snapshot. |
| `POST /api/debug/sessions/:id/command` | `{action}`: `continue`, `pause`, `stepInto`, `stepOver`, `stepOut`. |
| `PUT /api/debug/sessions/:id/breakpoints` | Replace breakpoints with `{breakpoints:[{pkgPath?, file, line}]}`. |
| `GET /api/debug/sessions/:id/source?pkgPath=&file=` | Read one loaded source file. |
| `DELETE /api/debug/sessions/:id` | Stop the VM safely and remove the session. |

All responses are JSON. Errors use `{error, code, message}` with status 400,
403, 404, 409, 429, 500, 503 or 504.

## 7. UI

New page `/debug` (linked from the home page) keeps the existing RealmLens
dark theme and layout:

- package picker and Start button, with unavailable and empty states;
- toolbar with Continue, Pause, Step Into, Step Over, Step Out and Stop;
- status pill, pause reason, session id, error banner and VM output;
- source editor panel with line numbers, clickable breakpoint gutter, current
  line highlight, file tabs and an explicit unavailable-source panel;
- call stack list with frame selection and per-frame variables using the
  existing expandable `ValueTree`;
- desktop two-column layout and single-column 390 px mobile layout; code scrolls
  inside its own panel so the page never scrolls sideways.

Existing trace, analysis, comparison, security, diagnosis and MCP features are
not changed.

## 8. Testing plan

- Go tests drive real GnoVM fixtures (`debugstep`, `debugpanic`, `debugloop`,
  plus existing `execerror`) through `Manager`/`Session`: entry pause, step in,
  step over, step out with nested calls, breakpoint hit/remove, loop, panic,
  execution error, locals and composite values, unsupported function value,
  multiple independent sessions, stop and idle cleanup, step limit, invalid ids,
  wrong tokens, protocol method validation and source lookup errors.
- Race detector run: `go test -race ./debugger ./vm`.
- Frontend Vitest tests cover debug API routes (loopback guard, token header,
  validation, error mapping) and pure UI state helpers (control availability,
  breakpoint toggle, state application/revision ordering).
- Browser verification with Chrome headless against the production build:
  create a real session, set a breakpoint by clicking the gutter, Continue to
  hit it, inspect frames/variables, Step Into/Over/Out, Pause/Continue, stop,
  panic fixture, unavailable state, mobile layout, accessibility and existing
  routes. Screenshots and `docs/PHASE-4.md` follow.

## 9. Known limitations

- Pause and Stop take effect at the next source-line boundary, because Gno
  exposes control only through the debugger command callback. A single VM
  operation that never returns cannot be interrupted safely by Go.
- Auto-continue uses Gno's line-step command at each source line under the hood
  so Pause and Stop remain responsive; it is slower than native `continue`.
  Normal trace runs without debugging have no extra debugger overhead.
- The Gno debugger's own source listing runs inside the hook and its output is
  discarded; source display comes from our indexed source map.
- Variables are read from active blocks of each frame. Locals hidden in
  optimized compiler temporaries, package globals and stored on-chain objects
  are not shown. Function values, package values and stored references show an
  explicit "not inspected" note.
- Breakpoints are line-based. Column, conditional and watchpoint breakpoints
  are not supported.
- Source files come from loaded package directories and are read without
  syntax highlighting; no optional dependency is added.
- Debugger sessions are local-only, single-user, memory-only, and lost when
  the daemon process exits or after the idle timeout. Tokens live in page
  memory and are not written to storage or URLs.
