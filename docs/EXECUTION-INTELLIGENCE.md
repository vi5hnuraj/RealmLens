# Execution intelligence — the five gaps, closed or bounded

This document records what changed in RealmLens to close the five known
limitations, what the real GnoVM supports, and what remains. Every number here
was measured on this machine with the commands shown.

## 1. Call record: entry, exit, nesting and realm boundaries

**Gap.** Nested calls were only visible through the trace tree; a reader could
not list function entry and exit as events, and remote node data has no VM
stack.

**What the GnoVM gives.** `Machine.Frames` is the live call stack. Each frame
holds the callee (`Frame.Func`) and the call expression (`Frame.Source`), so the
caller site, the callee package and the depth are all real values. No realm
event is needed.

**Implementation.**

- `Tracer.trackCalls` compares the frame stack at each pause with the previous
  one. A larger stack is an entry, a smaller stack is an exit.
- `trace.CallEvent` records: sequence, kind (`enter`/`exit`), depth, function,
  realm, declaration file and line, caller function, caller file and line,
  whether the callee is native, and whether it crosses a realm boundary.
- Written as `{tx}_{instr}_{program}_calls.json` and read by the UI panel
  **Call record**.
- Local execution data is labelled as local. The chain view still says that an
  RPC node has no VM stack; nothing is drawn as if the node sent it.

**Measured** on `testdata/rlmain` with `rlbank`: 7 events, 4 entries, 2 exits,
2 cross-realm entries. Example:

```
0 enter 0 main          realm gno.land/r/demo/rlmain
1 enter 1 depositTwice  caller main
2 enter 2 Deposit       caller depositTwice  realm gno.land/r/demo/rlbank  cross-realm
3 exit  2 Deposit
```

**Tests.** `TestCallRecordHasEntryExitAndCrossRealm`; TS: call record parse,
load and damaged-record tests.

**Remaining limit.** The record is sampled at debugger pauses. A function that
enters and returns between two pauses leaves no event. With `-ops` the pause is
every operation, so the record is dense. Fully solved for local runs; remote
RPC stack recovery stays impossible by design.

## 2. Gas metering

**Gap.** Every local run was unmetered, and 0 could be read as "no cost".

**What the GnoVM gives.** `gno.Machine.GasMeter` is a `store.GasMeter` from
`tm2/pkg/store/types`. `test.Machine` accepts one, the VM charges CPU gas via
`chargeCPUGas(m.GasMeter, ...)`, and `GasConsumed`, `IsOutOfGas` and `Limit`
report the meter state.

**Implementation.**

- `gnolens -meter` installs `storetypes.NewGasMeter(limit)`; `-gas-limit N`
  caps it (0 means `NewInfiniteGasMeter`).
- `OpStep.Gas` already read `m.GasMeter.GasConsumed()`; it is now non-zero only
  in a metered run.
- `{tx}_{instr}_{program}_run.json` records `metered`, `gasUsed`, `gasLimit`,
  `outOfGas`, `steps`, `sections` and the panic text.
- The UI shows "metered run, N gas used" from that metadata. Without it, the
  page says "unmetered run" and never presents 0 as a measurement.

**Measured** on `testdata/execclean`:

| Run | metered | gasUsed | limit | steps |
| --- | --- | --- | --- | --- |
| `-ops -meter -gas-limit 50000000` | true | 18415 | 50000000 | 21 |
| `-ops` (default) | false | 0 | 0 | 21 |

Per-operation readings in the metered run: 89 ops, first 2356, last 18246.
`testdata/bigloop` with a 50,000 limit stops with the VM out-of-gas error and
`outOfGas: true`.

**Tests.** `TestMeteredRunReportsRealGas`, `TestUnmeteredRunSaysSo`,
`TestMeteredRunCanRunOutOfGas`; TS: run metadata schema and metered flag.

**Remaining limit.** Gas is the VM's own CPU charge in a local machine; it is
not a chain estimate and not a storage deposit. Unmetered runs still show 0,
now labelled as an absent meter.

## 3. Large trace comparison

**Gap.** Comparison above 8,000 operations per side fell back to a whole-run
digest with no rows and no field detail.

**Implementation.**

- Up to `120,000,000` compared cells (about 10,900 x 10,900) the alignment is
  an exact LCS with **Hirschberg**: linear memory, exact rows, prefix and
  suffix trim.
- Above that, `windowedPairs` walks both streams and realigns after an edit
  with a 64-operation lookahead window. A skip is a real insertion or removal,
  so same, changed, inserted and removed counts stay exact.
- The report carries `strategy: "exact" | "windowed" | "digest"`.
- Above 300,000 operations per side the report is digest-only and says so. No
  row-level claim is made there.
- Rows are still capped at 2,000 for display; the counts are not.

**Measured** (`go test ./trace -bench Compare`):

| Case | Before | Now |
| --- | --- | --- |
| 9,000 x 9,000 identical | digest only | exact, 9000 same, 0 changes |
| 12,000 with one insertion | digest only | windowed, inserted 1, removed 0, same 12000 |
| 12,000 with one removal | digest only | inserted 0, removed 1, same 11999 |
| 100,000 x 100,000 | digest only | windowed, 1.8 ms/op, 1.98 MB/op, 8 allocs |
| 300,001 per side | digest only | digest only, `strategy: "digest"` |

**Tests.** `TestCompareLongSequencesAreExact`,
`TestCompareLongSequencesCountOneInsertion`,
`TestCompareLongSequencesCountOneRemoval`, `TestCompareDigestOnlyAboveHardCap`,
`BenchmarkCompareWindowed20000`, `BenchmarkCompareWindowed100000`.

**Remaining limit.** The windowed path is a greedy realignment, not an optimal
LCS. For streams that differ everywhere, paired rows are a positional
comparison. The `strategy` field tells a reader which path ran.

## 4. Composite frame locals

**Gap.** Only scalars were rendered; a struct, slice, map or pointer showed its
type only.

**Implementation.** `vm.renderValue` walks guest memory directly and never calls
`Sprint`, `Eval` or a Gno method, so no guest code runs:

- structs (field names from the struct type, including named types),
- arrays and slices (byte arrays as text; a slice backed by a stored reference
  is reported as unavailable, not guessed),
- maps (key as the child label),
- pointers (`*` child; `nil` is shown as nil),
- stored references (shown as a reference, not followed),
- nested composites,
- functions and packages shown as unavailable with the reason.

Limits: depth 4, 40 children per container, 400 nodes per local, cycle guard on
pointer, slice, map and struct identity. A limit sets a `note` ("depth limit
reached", "cycle: this value is already shown above"), never a value. Floats run
through `scalarText`, the same path as before.

Each local is a JSON tree in `_error.json`:

```json
{"kind":"struct","type":"...values.Item","children":[
  {"kind":"scalar","type":"string","text":"vault","key":"Name"}]}
```

The trace page renders it with **ValueTree**: expandable rows, type shown,
notes as badges. Older scalar dumps still render.

**Measured** on `testdata/values`:

| Local | Kind | Nodes |
| --- | --- | --- |
| `item` | struct | 6 |
| `items` | slice of structs | 12 |
| `byName` | map | 3 |
| `ptr` | pointer to struct | 7 |
| `nested` | slice of map of slice | 6 |

**Tests.** `TestCompositeLocalsAreStructured`, `TestScalarLocalStillRendered`.

**Remaining limit.** Interface values and stored references are not expanded.
Pointers are followed one value deep. Cycle tracking is per local.

## 5. Registry realm and trace references

**Gap.** The realm stored text summaries only, and wording could suggest it
stored traces.

**What the realm is.** A Gno realm stores only what it is given. It cannot read
a local file, run a VM trace, or know whether a claim about gas is true.

**Implementation.**

- `Report` gains `TraceID`, `TraceDigest`, `Metered`, `Steps`.
- New `PublishTrace(cur realm, realmPath, function, traceID, digest string,
  metered bool, steps int, gasUsed, storageBytes int64, errorSig, note string)`
  stores a report with a trace reference. The existing `Publish` signature is
  unchanged and leaves the reference empty.
- `validateTraceRef` bounds the trace id (80) and digest (64) length and the
  step count.
- `Render` labels each report as a summary, prints the trace id, step count,
  metered flag and SHA-256 digest, and states that the realm does not store or
  execute a VM trace.
- The terms are now used in one way across the app: **on-chain transaction
  metadata** (RPC), **on-chain events and state** (RPC), **local VM trace**
  (`gnolens` files), **local summary** (a report published on chain).

**Tests.** `TestPublishTraceStoresReference`,
`TestPublishTraceRejectsLongDigest`, `TestPublishWithoutTraceLeavesReferenceEmpty`.

**Remaining limit.** The trace file stays local. The realm holds the reference
and digest, so a reader with the file can check it; the realm cannot verify it.
The deploy script still calls `Publish`; using `PublishTrace` needs the trace
digest in the call.

## Verification

| Check | Result |
| --- | --- |
| `gofmt -l .` | clean |
| `go vet ./...` | clean |
| `go test ./...` | pass in `trace` and `vm` |
| `gno test .` | pass |
| `npx tsc --noEmit` | pass |
| `npm run lint` | clean |
| `npx vitest run` | 119 pass, 8 skipped |
| `npm run build` | pass |
