# Go analysis layer

`gnolens/analysis` derives reports from recorded traces. It reads existing
trace files and does not re-run anything. Every report says where its numbers
come from, and a missing measurement is reported as missing.

The package is exposed through the `gnolens analyze` CLI subcommand, the
`/api/analysis/*` routes, five MCP tools and the web trace workspace tabs and
`/compare` page. Phase 3 UI details, screenshots and hosted-engine behaviour are
in [PHASE-3.md](PHASE-3.md).

## CLI

```bash
gnolens analyze -kind gas -dir realmlens-traces -id xrealm -top 10
gnolens analyze -kind state -dir realmlens-traces -id statedemo
gnolens analyze -kind calls -dir realmlens-traces -a xrealm -b statedemo
gnolens analyze -kind statediff -dir realmlens-traces -a xrealm -b statedemo
gnolens analyze -kind security -dir realmlens-traces -id xrealm [-realm path]
gnolens analyze -kind diagnosis -dir realmlens-traces -id demoerr
gnolens analyze -kind suggest-fix -dir realmlens-traces -id demoerr [-sources]
```

Flags: `-dir` (default `realmlens-traces`), `-kind`, `-id`, `-a`, `-b`,
`-top` (1..100), `-realm`, `-max-evidence` (default 20), `-sources` (load
manifest sources so static findings can carry `sourceLine`). The JSON answer
has the kind's report, an `evidence` list, `evidenceTotal`,
`evidenceTruncated` and `notes`. Old traces without `-run.json` or `-ops` are
handled: unmetered runs make no gas claim, missing files add a note, and the
error text of a failing old trace is read from its trace error node.

## HTTP API

| Route | Query | Returns |
| --- | --- | --- |
| `GET /api/analysis/gas` | `traceId`, `top?` | Gas by function, realm and hot operations |
| `GET /api/analysis/state` | `traceId` | State changes grouped by call boundary |
| `GET /api/analysis/compare-calls` | `a`, `b` | Call alignment and difference |
| `GET /api/analysis/compare-state` | `a`, `b` | State-diff comparison per realm |
| `GET /api/analysis/security` | `traceId`, `realm?` | Confirmed trace findings and heuristic source rules |
| `GET /api/analysis/diagnosis` | `traceId` | Evidence-backed failure diagnosis |
| `GET /api/analysis/suggest-fix` | `traceId` | Recommendations, each labelled `recommendation, not a verified fix` |

All routes share one handler. They rate limit under the `analysis` bucket,
validate inputs (100..400), return 404 `missing-trace` when the trace is not in
the trace directory, and run the Go engine through `GNOLENS_BIN`, then
`gnolens` on `PATH`, then `go run ./cmd/gnolens`. A hosted build without Go
returns 503 `engine-missing`; a timeout returns 504; another engine error
returns 500 with detail capped at 2000 characters. Existing routes and
response fields are unchanged.

## Evidence model

Every evidence item (`EvidenceRef`) names the `traceId` and its `kind`:
`operation`, `call`, `state-change`, `finding`, `failure`, `gas-meta` or
`state-diff`. It carries only fields that exist in the trace:

- An operation ref has `operationIndex` (the position in the merged
  operation record), `function`, `realm`, `file`, `line`, `gas` and
  `gasMeasurement` (metered, unmetered or meta). It never cites an operation
  index that is not in the record.
- A call ref has the call index, function, realm, file, line and depth.
- A state-change ref has the sequence, realm, key, function and the
  snapshot's file and line.
- A finding ref repeats the rule and adds `sourceLine` only when real source
  text was loaded.
- A failure ref carries only a recorded failure fact; it never invents a
  panic or a location.

Old traces without operation `realm` show `(unknown realm)`. A run without a
meter has `gasMeasurement` set to the unmetered label and no gas numbers.

### Diagnosis and suggestions

`Diagnose` and `SuggestFixes` are deterministic. A failure comes only from
recorded fields: run metadata panic, the out-of-gas flag, the trace error
node, or an error state file. An old failing trace without metadata reports
`failureType: "panic"` with the error-node text, or `failureType: "error"`
when even that text is missing. Each suggestion cites its basis evidence and
has the label `recommendation, not a verified fix`.

### Compatibility

- Old traces load: missing `run.json`, `ops`, `calls`, `diff` and
  `callstates` files produce notes, not errors.
- `-callstates` stays opt-in; existing trace files and tests are unchanged.
- Existing 13 MCP tools keep their names, arguments and outputs. Five tools
  are added: `explain_failure`, `gas_hotspots`, `state_changes_detailed`,
  `security_findings`, `suggest_fix`.

## Inputs

| Input | File | Notes |
| --- | --- | --- |
| Operation record | `*_ops.json` | One `OpStep` per VM operation. New records add an optional `realm` field (the innermost frame's package path). Old records load without it. |
| Call record | `*_calls.json` | Function entries and exits from the live VM frame stack. |
| State diff | `*_diff.json` | Package-level before and after values per package. |
| Call-boundary state | `*_callstates.json` | New, opt-in (`gnolens -callstates`). Real store snapshots at each call event. Runs without the flag write exactly the same files as before. |
| Run metadata | `*_run.json` | Metered flag and meter total. |

All existing file names, schemas and public interfaces are unchanged. The two
additions are optional fields/files: `OpStep.Realm` and `*_callstates.json`.

## Functions

### Gas: `AnalyzeGas(steps, GasOptions) GasReport`

- Groups gas by function, by realm and lists the most expensive operations.
- Cost rule: the meter reading at step `i` is taken before step `i` runs, so
  the growth from reading `i-1` to reading `i` is the cost of step `i-1`. The
  reading before step 0 is charged to step 0; the rest of the meter total is
  charged to the last step. The shares always add up to the meter total.
- A backwards reading is held flat, never counted as a negative cost.
- An unmetered run returns no shares and a note. It is never shown as zero
  cost. An empty record returns no shares.
- Old records without `realm` use a caller-supplied lookup table. A realm that
  is still unknown is labelled `(unknown realm)`, not guessed.

### Call-boundary state grouping: `GroupCallStates(CallStatesFile) StateGroups`

- Each recorded state change is attributed once, to the innermost call active
  between two consecutive call-boundary snapshots.
- A nested call's change does not leak into its caller.
- Cross-realm changes keep the realm that owns the changed value; the call
  that owned the change is also recorded.
- Snapshots are taken at the VM pauses where a call entry or exit is seen, and
  the baseline comes from the state read before the traced run.
- The capture is capped at 5000 snapshots per run; when the cap is hit the
  file says `truncated: true` and the report carries the flag.
- Grouping does not create per-step snapshots. Changes between call
  boundaries are not split by line.

### Call comparison: `CompareCalls(a, b) CallCompareReport`

- Compares function entries only; exits are implied by entries.
- Exact longest-common-subsequence over function names up to 25M cells,
  bounded-window realignment above that, and no alignment at all above 20,000
  calls (the report says `too-large` and gives counts only).
- Matched pairs compare realm, depth, caller site, source location, cross-realm
  flag and native flag. A call that moved to another realm or caller is
  `changed`, not removed plus inserted.
- Rows are capped at 2000; the report sets `truncated`.

### State-diff comparison: `CompareStateDiffs(a, b) StateCompare`

- Compares state changes per realm: `only-in-a`, `only-in-b`, `differs`, and
  a count of identical changes.
- A value that changed the same way in both runs is counted as `same` and not
  listed.

### Security rules

Static rules (`CheckSource(files, realm)`) use the real Gno parser. Every
static finding is `confidence: "heuristic"`:

| Rule | What matched |
| --- | --- |
| `missing-origin-check` | Exported function in a `gno.land/r/` package writes a package variable and no call to a known origin/previous-realm check appears in its body. |
| `recover-in-state-function` | Function calls `recover()` and writes package state. |
| `unbounded-loop` | `for` loop with no init, condition or post. |
| `self-recursion` | Function directly calls itself (informational). |

Trace rules (`CheckTrace(calls, errText, diffs)`) are `confirmed` for the
recorded run:

| Rule | What was observed |
| --- | --- |
| `cross-realm-call` | A recorded entry whose caller package differs from the callee package (informational). |
| `state-change-before-failure` | The run failed and package state changed in the local store (warning; on chain a failed transaction does not commit). |

A parse error in `CheckSource` is returned as an error, not as a finding.

## Tested

- `go test ./analysis`: 56 passing tests (top-level and subtests). Positive
  and negative cases for each analysis function and rule, evidence builders,
  diagnosis and suggestions, plus an end-to-end test on a real metered
  cross-realm run (`testdata/rlmain` -> `testdata/rlbank`) and a test that a run
  without `-callstates` writes no call-state file.
- `go test ./cmd/gnolens`: 13 passing tests that run the real VM, then check
  that every evidence field matches the real operation, state snapshot and
  source line. They cover metered and unmetered runs, missing ops, missing
  callstates, panic diagnosis and suggest-fix, old traces with no metadata,
  security classification, comparisons, the evidence cap and bad input.
- Existing tests are unchanged and pass: 25 in `trace`, 23 in `vm`.
- TypeScript: `routes.test.ts` (10 tests) covers each analysis route,
  validation, missing trace, rate limit, 503 hosted and configured-binary
  paths, timeout, 500 detail cap and a 3000-item response kept intact.
  `mcp/__tests__/server.test.ts` (5 tests) spawns the real MCP server against a
  fake API and checks all 18 tools, the 5 new calls, old tools, bad input and
  a malformed JSON-RPC line. `callstates.test.ts` (2 tests) checks the new
  trace suffix and optional `realm` parsing. Phase 3 added
  `src/lib/analysis/__tests__/report.test.ts` (13 tests) for formatting,
  filtering, gas comparability and evidence grouping. Phase 4 adds
  `src/lib/debug/__tests__/session.test.ts` (8 tests) and
  `src/app/api/debug/__tests__/routes.test.ts` (6 tests). The full suite is now
  164 pass and 8 skipped. Chrome browser checks are recorded in
  [PHASE-3.md](PHASE-3.md).

## Benchmarks (Apple M1, Go 1.25)

```
BenchmarkAnalyzeGas100k-8       69913745 ns/op   48984309 B/op   100061 allocs/op
BenchmarkCompareCalls10k-8       973370 ns/op    4718657 B/op    10018 allocs/op
BenchmarkGroupCallStates5k-8    10741239 ns/op    5157776 B/op    20025 allocs/op
BenchmarkCompareStateDiffs-8      120081 ns/op     290952 B/op       91 allocs/op
BenchmarkCheckSource-8              3497 ns/op       4360 B/op       86 allocs/op
```

`AnalyzeGas` makes one allocation per attributed operation because each
expensive operation is held in a slice before sorting. It is linear and fast
enough for 100k operations, but it is the most allocation-heavy part of this
package. A top-N heap would reduce it if a later phase needs it.

## Interactive debugger (Phase 4)

Phase 4 adds a separate interactive debugger. It runs a selected package in a
live local GnoVM and pauses through the real debugger hook. It does not read
recorded traces and does not call the analysis engine. Analysis remains
trace-only.

The debugger shares two existing safe helpers with the tracer:

- `vm.RenderValue` for bounded value inspection without guest code.
- `vm.PanicText` for formatted VM errors.

The debugger has its own package catalog, session manager, idle cleanup and
loopback-only API routes. See [PHASE-4.md](PHASE-4.md).

## Known limits

- The realm of an operation is known only when the trace was recorded with the
  new `realm` field; old traces need a lookup or get the unknown label.
- Call-boundary snapshots need `-callstates`; existing traces return
  `available: false` with the reason, and fall back to diff evidence.
- Old traces with no run metadata have no meter total; gas is reported as
  unmetered. Their failure text comes from the trace error node, or is
  reported as type `error` when absent.
- Evidence lists are capped (default 20 per response); `evidenceTotal` and
  `evidenceTruncated` state when items were omitted.
- The analysis routes need a local Go engine. A hosted build without Go
  returns 503 `engine-missing`; it does not run analysis.
- Suggestions are recommendations from recorded evidence. They are not
  verified fixes and no tool applies them.
- Snapshots are taken where the tracer pauses (source lines), so a boundary
  can sit a few operations after the real call instruction. The report says
  this in its note.
- Static rules are patterns. They can miss a guard written another way and can
  miss a bad function that avoids the pattern. Only trace rules are marked
  confirmed.
- Gas attribution is per operation delta, so an error or abort charge on the
  last step is included in that step's cost.
