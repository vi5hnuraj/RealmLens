# Architecture

## Request flow for one transaction

```
GET /api/transaction?hash=...&network=mainnet
  │
  ├─ hash.ts        normalize base64 / hex / base64url / gnoweb link → 32-byte hash
  ├─ rate-limiter   sliding window (Redis optional)
  ├─ cache          memory (5 min) → Redis (optional)
  │
  ├─ rpc.tx           exact hash lookup → tx_result + raw tx
  ├─ rpc.status       chain id, tip, tx_index flag (warning if off)
  ├─ tx-decoder       raw std.Tx → messages, fee, gas, signers
  ├─ logs             tx_result.Log → per-message lines
  ├─ errors           ResponseBase.Error + Log → typed error
  ├─ rpc.block        header time, proposer, tx count
  ├─ rpc.block_results  only if tx_result had no events
  ├─ queries.bank     balances at h-1 and h for signers + transfer parties
  ├─ queries.auth     account number / sequence
  ├─ queries.qpkg     realm named values + render availability
  │
  └─ GnoTransaction   → execution tree, balances, warnings
```

Every step after the `tx` lookup is optional. If `block` or a state query
fails, the transaction still renders and a warning is added.

## Why the chain view is not a call tree

A standard node does not report nesting. Tendermint2 / Gno logs look like this:

```
msg:0,success:true,log:,events:[]
```

There is one line per message, no depth, and no per-realm entry/exit markers. The events carry `pkg_path` and
`func` for realm events, which is evidence of a call but not of nesting.

So `GnoExecutionNode` has four kinds — `transaction`, `message`, `event`,
`log` — and each carries an `evidence` field (`signed-tx`, `tx-result`,
`block`, `query`). The UI prints that note under the tree. `hasCallTrace` is
always `false` today and is part of the API so a future instrumented node can
set it.

## Decoding

`std.Tx` is Amino binary, which is protobuf-compatible for the subset used:

- field 1: repeated `Any` (`type_url`, `value`)
- field 2: `Fee` (`gas_wanted` varint, `gas_fee` coins string)
- field 3: repeated signature

Message bodies (field numbers are positional in Amino):

| Message | Fields |
| --- | --- |
| `/vm.m_call` | 1 caller, 2 send, 3 max deposit, 4 pkg path, 5 func, 6 args |
| `/vm.m_addpkg` | 1 creator, 2 package, 3 send |
| `/vm.m_run` | 1 caller, 2 send, 3 max deposit, 4 package |
| `/bank.MsgSend` | 1 from, 2 to, 3 amount |

Unknown types keep the type URL and readable strings; `partial` is set. The
decoder never throws on bad bytes: it returns what it could read.

## State reads

`abci_query` is the only way to read state, and it answers HTTP 200 for both
success and failure. `rpc.abciQuery` turns `response.ResponseBase.Error` into a
`QUERY_FAILED` error, because a client that only checks the HTTP status would
read a failure as an empty success.

Balance queries pass `height: h-1` and `height: h`. A node with pruning may
refuse the older height; that row is then reported with `source: bank-tip` and
the note says the before-state is missing.

## Caching

- Transaction: 5 minutes in memory and Redis. Blocks are immutable, but height
  queries can change with pruning, so the TTL is short.
- Diagnosis: 24 hours.
- No cache on errors.

## Failure modes

| Condition | Behaviour |
| --- | --- |
| Unknown hash | `404 TX_NOT_FOUND`, page shows a "not found" state with a hint about mempool/other network. |
| Node 5xx / timeout | Retried twice, then `503 RPC_UNAVAILABLE`. |
| Node 429 | `429 RATE_LIMITED`. |
| Bad block data | Transaction renders, warning added. |
| Bad state query | Row shows `unavailable`, warning added, transaction still renders. |
| No AI key | `/api/diagnose` returns a rule-based diagnosis, `fallback: true`. |
| Model returns junk | Same fallback, with the reason in `technicalDetail`. |

## Trace pipeline (gnolens)

RPC and the VM trace are separate paths on purpose. Nothing on the RPC path
claims to know about nested calls.

```
Gno package (.gno files)
      |
      |  gnolens: parse with the real Gno parser
      v
 SourceIndex (file -> function line spans)
      |
      |  second run: package init, then main
      v
 GnoVM Machine  --- every operation --->  Machine.Debug()
      |                                      |
      |  println / events                   | debugger hook answers "s"
      v                                      v
 outputRouter  ------------------------>  Tracer.observe()
      |                                      |  frames -> file, line, function
      |                                      |  block  -> scalar locals
      v                                      v
  log by file+line                   TraceStep tree (trace schema)
                                             |
                                             v
                              realmlens-traces/<tx>_<ix>_<pkg>_<depth>.json
                              realmlens-traces/<tx>_<ix>_<pkg>_error.json  (on failure)
                              realmlens-traces/<tx>_<ix>_<pkg>_ops.json    (with -ops)
                              realmlens-traces/<tx>_<ix>_<pkg>_diff.json   (state change)
                                             |
                                             v
                              trace-store -> /api/trace -> /trace/<id>
```

Rules that keep the trace honest:

1. **Sections.** One top-level run writes one file, keyed by the outermost
   frame's package. A call into another package or realm is a nested node, not
   a separate file. `realm` on a step records the frame's package, which the UI
   uses for the cross-realm badge and for source lookup.
2. **Logs.** A `println` attaches to the step that produced it. The LOG node
   keeps the trace encoding: `file ""`, `line 0`, text in `function`.
3. **Locals.** Only scalar values are printed. `TypedValue.Sprint` calls `Eval`,
   which runs Gno code and re-enters the tracer; the tracer also has a
   re-entrancy guard. A composite value shows its type instead.
4. **Source.** `/api/trace-code` serves a file only if the trace contains it and
   it resolves inside a known root. Roots come from `realmlens-sources.json`
   (written by gnolens, one entry per traced package and dependency), or from
   `REALMLENS_TRACE_SOURCE_ROOTS`. The realm on the step picks the right root,
   so a file named `main.gno` in two packages resolves correctly.
5. **Failures.** A VM panic is recovered at the Go boundary and becomes the
   ERROR node, with the same text in the CLI result. A package that does not
   compile returns an error before the trace starts.

## Trace comparison

`gnolens/trace/compare.go` holds the comparison engine. It aligns two operation
records with a longest-common-subsequence, compares locations, functions, stack
depth and gas, and compares per-realm state changes.

Two clients use it:

- `gnolens diff` prints the report on the command line.
- `GET /api/trace-compare?a=&b=` spawns the same Go engine and returns its JSON.

The web page `/compare` only renders that JSON. It does not compute a
difference, so the page and the command line cannot disagree.

Sequences longer than 8000 operations on either side are compared by digest.
The report sets `digestOnly: true`; counts and the first divergence stay exact,
but no row table exists for that pair. Large fixtures and their numbers are in
`docs/ENGINE-AUDIT.md`.

## Analysis UI and hosted engine (Phase 3)

```
/trace/<id>?tab=gas|state|security|diagnosis
  │  active tab only, so the page does not fetch reports the user did not open
  ├─ /api/trace/<id>                 trace tree, calls, operations, run metadata
  └─ /api/analysis/{gas,state,security,diagnosis,suggest-fix}
                                      └─ shared handler → gnolens analyze → JSON
/compare?a=&b=
  ├─ /api/trace-compare              operation diff (Go trace engine)
  └─ /api/analysis/{compare-calls,compare-state,gas}
```

All numbers come from the Go engine. TypeScript only filters, sorts, formats
and groups returned rows (`src/lib/analysis/report.ts`). Gas projection helpers
show deltas only when both reports are metered. The gas flame graph sizes blocks
from the measured realm and function shares; it does not split gas by call path
because that split is not recorded. State call-boundary snapshots link to the
call event's recorded source line, not an exact write operation.

Local and hosted engines:

| Environment | Engine path | Behaviour |
| --- | --- | --- |
| Local dev / local production | `GNOLENS_BIN`, `gnolens` on PATH, or `go run ./cmd/gnolens` | Analysis tabs work; engine only reads trace files, never runs user code |
| Hosted build without Go | none | Routes return `503 engine-missing`; analysis tabs show an explicit unavailable panel; trace overview and execution still work |
| Separate analysis service (not implemented) | would need a container with the binary, HTTPS auth, rate limits, timeouts, health check and bounded trace transfer | The web app does not call a remote engine yet |

`/api/analysis/**` is included in Next output file tracing so a deployment that
chooses to bundle traces has them; this does not add a Go runtime.

## Interactive debugger (Phase 4)

```text
Browser /debug
  │  same-origin fetch with X-Debug-Token
  ▼
Next.js /api/debug/* routes (Node runtime)
  │  loopback Host check and forwarded-header check
  │  one lazy child process held on globalThis
  ▼
gnolens debug-daemon  (stdio JSON-lines control channel)
  │  SessionManager (max 4 sessions, idle cleanup, random id and token)
  ▼
debugger.Session
  │  one goroutine per session running the real Gno machine
  │  Gno Debugger.Enable(reader, writer, sourceLookup)
  ▼
gnovm/pkg/gnolang Machine (own store per session; no chain, no RPC)
```

The daemon is a local child process with no network listener. It exits when
stdin closes. The routes return `503 debug-engine-missing` when no Go toolchain
or binary exists.

The browser sends package ids from the safe catalog. Imports that match another
catalog package load as dependencies. Source requests are served from the
session source map, not from the filesystem.

The daemon uses Gno's `s` command at every debugger callback. Session code
adds pause rules based on real frame depth and location. Pause and Stop take
effect at the next source-line boundary. Stop raises a private sentinel panic
that is recovered at the session boundary.

All debug routes are loopback-only. Session tokens are 256-bit random values and
are checked in constant time. The hosted build shows an unavailable state.

## Node-tree comparison

Source execution trees can be compared, but not at the same precision as the
operation record. The tree merges repeated identical steps, so a loop of 300
turns is a few nodes. Two runs that differ inside a merged node show the same
tree. The operation record does not merge, so it is the source of the exact
first divergence. The comparison engine therefore uses operations and state,
not node trees. This is a documented limit, not a missing feature.
