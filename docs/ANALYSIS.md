# Go analysis layer

`gnolens/analysis` derives reports from recorded traces. It reads existing
trace files and does not re-run anything. Every report says where its numbers
come from, and a missing measurement is reported as missing.

This package is the Go layer only. No web API, frontend, MCP tool or
interactive debugger uses it yet.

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

- `go test ./analysis`: 33 tests. Positive and negative cases for each
  analysis function and each rule, plus an end-to-end test on a real metered
  cross-realm run (`testdata/rlmain` -> `testdata/rlbank`) and a test that a run
  without `-callstates` writes no call-state file.
- Existing tests are unchanged and pass: 25 in `trace`, 23 in `vm`.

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

## Known limits

- The realm of an operation is known only when the trace was recorded with the
  new `realm` field; old traces need a lookup or get the unknown label.
- Call-boundary snapshots need `-callstates`; existing traces have none.
- Snapshots are taken where the tracer pauses (source lines), so a boundary
  can sit a few operations after the real call instruction. The report says
  this in its note.
- Static rules are patterns. They can miss a guard written another way and can
  miss a bad function that avoids the pattern. Only trace rules are marked
  confirmed.
- Gas attribution is per operation delta, so an error or abort charge on the
  last step is included in that step's cost.
