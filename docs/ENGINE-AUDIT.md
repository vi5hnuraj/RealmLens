# Core engine audit and capability report

Date: 2026-12-14. Scope: the local Gno VM engine (`gnolens/`), its trace format,
the trace reader and the trace page.

## 1. Audit of the engine before this pass

| Area | State found | Weakness |
| --- | --- | --- |
| Instrumentation | Debugger hook with the `s` (step) command, one record per new source line | No operation-level record |
| Opcodes | Not read | The VM exposes them; nothing captured them |
| Stack | Not read | Stack depth is real evidence and was unused |
| Gas | Not read | The meter was never sampled |
| Frames | Read: function, call site, declaration | Good; kept |
| Source mapping | Interval tree over .gno files | Good; kept |
| Nested calls | Frames give the chain; every node carries its package | Call relationships were not shown |
| State | Only the failing frame's locals, only on error | No before/after view of package state |
| Realm calls | `cross(cur)` frames appear in the tree | No graph, no per-realm summary |
| Serialization | Three file kinds, no version, no integrity record | A damaged or stale file could pass unnoticed |
| Reproducibility | Local run from source plus deps | Good; kept |
| MCP | 10 tools over the HTTP API | No tool for state or the call graph |

## 2. Capabilities added in this pass

### 2.1 Operation record (`gnolens -ops`)

Uses the VM's own per-operation pause (`si`). Each record has the opcode name,
source file, line, function, value-stack depth and the gas meter reading.

Measured on `testdata/execpanic`: 181 operations, 11 distinct opcodes, max stack
depth 5. The record is a separate file, so the tree format does not change.
`-ops` and the source tree are recorded in the same run, so both views describe
the same execution.

### 2.2 Package state diff

The tracer reads the package block before and after the run, for the traced
package and every dependency, and writes one `_diff.json` per package that
changed.

Measured on `testdata/state`: `Counter` 0 → 3, `Total` 0 → 3.
Measured across realms (`rlmain` calls `rlbank`): `rlbank.Total` 0 → 10, so a
crossed realm's own state is visible even though it was never the traced package.

Values are printed with the same safe printer the locals use: scalars read
directly from the heap box, composites shown as their type. A `String()` method
is never called, so reading state cannot run Gno code.

### 2.3 Cross-realm call graph

Built from the recorded frames in the browser. An edge exists only when a call
node's package differs from its caller's package. Each edge carries the call
count and the first call site.

### 2.4 Web UI

- "VM operation steps" panel: opcode table with location, function, stack.
- "State changes" panel: realm, name, before, after, kind.
- "Realm call graph" panel: caller, callee, boundary count, first call site.
  Repeated identical steps collapse in the tree, so a count is boundary nodes,
  not invocations. `-ops` keeps the full per-operation order.
- Every panel labels its source: local VM, not RPC.

## 3. Benchmarks (Apple silicon, Go 1.24, `-benchtime 20x`)

| Benchmark | Result |
| --- | --- |
| `BenchmarkRunSourceSteps` (`state` fixture) | 1.63 ms/op |
| `BenchmarkRunOperationSteps` (same fixture, `-ops`) | 1.48 ms/op |
| `BenchmarkBuildTraceTree` (5000 steps) | 0.43 ms/op |
| `BenchmarkSaveTrace` (5000 nodes) | 0.24 ms/op |

Setup dominates a run this small, so the two run numbers are equal within noise.
The operation record is not a measurable cost on this fixture. A larger fixture
is needed to measure the real per-operation cost; that is listed as remaining
work, not claimed as a win.

## 4. Security review

| Risk | Status |
| --- | --- |
| State read runs Gno code | No. Only scalar field reads, no `Sprint`, no `String()` call. |
| Trace path traversal | Trace ids are validated; source reads are scoped to a trace id and a known root. |
| Reading a damaged file | Each file kind has a schema check; a mismatch is skipped with a warning, never repaired. |
| Fabricated data | No value is derived when the VM does not provide it. Gas without a meter reads 0 and the UI says "unmetered". |
| Untrusted HTML | All panels render text nodes only. |

## 5. Comparison with SBF debuggers, backed by the tests above

| Capability | Solana SBF debugger | RealmLens (Gno) |
| --- | --- | --- |
| Operation-level record | Yes, with registers | Yes, with stack depth and gas sample |
| State diff across a call | Yes, account diffs | Yes, package-level values, including a crossed realm |
| Symbolic conditions | Yes, Z3 concolic engine | No, and not claimed |
| Static disassembly | Yes, SBF listing | Not applicable: Gno has no bytecode |
| Historical replay of a chain tx | Yes, with state cache | No, out of scope |
| Source navigation | No | Yes, .gno line from the frame |
| Agent access | Skill file for CLIs | MCP server |

## 5a. Trace comparison (`gnolens diff`)

`gnolens diff -dir <dir> <traceA> <traceB>` reads both operation records and
both sets of state diffs from disk and prints one JSON report. Nothing is
re-run.

- Alignment is a longest-common-subsequence over opcode names, with prefix and
  suffix fast paths. Sequences over 8000 steps are compared by digest instead,
  and the report says so.
- It reports: steps on each side, aligned identical steps, inserted, removed,
  changed, the first divergence index, and the fields that differ at the first
  changed step (`op`, `location`, `function`, `stack`, `gas`).
- Gas is compared only when both sides are metered. A local run has no meter,
  so gas is not reported as a difference.
- State changes are compared per realm: same value movement is ignored,
  different movement is `differs`, and one-sided names are `only-in-a` or
  `only-in-b`.

Measured: two identical `state` runs → 265 aligned, 0 changes, first divergence
-1. `state` against `execclean` → 87 changed, 178 removed, first divergence 0.

## 5b. Integrity and versioning

Every run now writes `realmlens-manifest.json` with format version 2 and one
SHA-256 per file. The reader verifies each digest, warns on a mismatch, and
still loads a directory without a manifest. Schema history is in
`docs/TRACE-FORMAT.md`.

## 5c. Exact invocation counts

The tree collapses repeated identical steps, so a graph count is a count of
boundary nodes. The operation record gives a better answer: the VM records the
pending call twice, so adjacent identical `OpCall` records are collapsed to one
call. Counting these per (function, file, line) gives exact invocation counts
for that call site.

Proven on the cross-realm fixture: `Deposit` is called twice (lines 9 and 10),
`depositTwice` once, `println` three times. The UI labels these numbers
"counted from the opcode record"; they are shown only when an operation record
exists.

## 5d. Larger-fixture benchmarks

Fixture `testdata/bigloop`: 300 loop turns, 3317 operations, real logs.

Five runs each, `-benchtime 2x -count 5 -benchmem`:

| Mode | Median | Range | Allocations |
| --- | --- | --- | --- |
| Source tree | 36.8 ms | 36.1–40.1 ms | 440k |
| Source tree + operations | 36.2 ms | 35.3–36.7 ms | 202k |

The median times are within 2 percent. This fixture does not show a cost for
the operation record; it shows that the record fits in the same run time here.
Memory per run is about 30 MB for the source tree and 36 MB with operations, so
the operation record costs about 6 MB on this fixture.

These numbers are from one machine and one fixture. They are not a general
claim.

## 6. Remaining work, in order

1. MCP tools for state diff, call graph and comparison.
2. Concrete branch evidence at comparison opcodes.
3. Compare the node trees too, not only the operation records.
4. A user-facing diff view in the web app.

## 7. Limitations

- Gas is only real when the machine has a meter; a local run has none.
- Only package-level names are diffed; realm-owned objects inside maps and
  slices are shown as types.
- A panic stops the run; the diff covers what changed before the panic.
- The operation record is bounded by `-max-steps`.
