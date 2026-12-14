# Release readiness

Date: 2026-12-14. Branch `main`, no commits, no deployment in this round.

## Completion matrix

| Area | State | Evidence |
| --- | --- | --- |
| Opcode record, source tree, state diff | Done | Go and Gno tests, demo traces |
| Comparison engine | Done | `gnolens/trace/compare.go`, 7 tests |
| Web comparison page `/compare` | Done | Live page, API returns engine JSON |
| Side-by-side rows, four kinds | Done | Rows from the Go engine, coloured in the page |
| First divergence | Done | Shown as a number and as the first changed row |
| State comparison | Done | Per-realm table, `differs`, `only-in-a`, `only-in-b` |
| Source navigation | Done | Each row links to the run and opens that file at that line |
| Missing or incompatible traces | Done | 404 with a reason, engine missing gives 503 |
| MCP: 10 original tools | Unchanged | Tool list returns 10 of the old 10 |
| MCP: compare, state, call graph | Done | Three tools, called over real stdio |
| Node-tree comparison | Not implemented | Documented in `docs/ARCHITECTURE.md` |
| Large traces | Done with a limit | 19,373 operations use the digest path |
| Corrupted files | Handled | Manifest mismatch warns, parse errors name the file |
| Legacy traces without a manifest | Done | Tested, `manifest: false` |
| Recursive and repeated calls | Done | `testdata/recursion`, cross-realm fixture |

## Known limitations

1. Operation sequences over 8000 on either side use a digest. Counts and the
   first divergence stay exact; there is no row table for that pair.
3. Gas is compared only when both runs are metered. A local run has no meter.
4. The call graph merges repeated steps. Exact call counts come from the opcode
   record and are shown on the trace page, not in the graph.
5. Node trees are not compared. The tree merges steps, so it cannot locate a
   difference inside a loop.
6. The comparison route needs the Go engine: `GNOLENS_BIN`, `gnolens` on PATH,
   or a local Go toolchain. Without it the page shows a clear 503 message.
7. State diffs cover package block values, not every store key.

## Competitive analysis

| Tool | Chain | What it does | RealmLens difference |
| --- | --- | --- | --- |
| SBF debuggers | Solana / SBF | Time-travel debugging for SBF programs | RealmLens targets the GnoVM and its realm model; no Solana code applies |
| Tenderly | EVM | Transaction simulator and debugger | EVM only; Gno execution cannot run there |
| Gnoscan / gnoweb | Gno | Block and realm browsing | Shows results, not opcode-level execution |
| Gnoland node RPC | Gno | Transactions, events, logs | No VM tracing, no state writes, no opcode record |

Gno has no opcode-level debugger in these tools. RealmLens runs the real GnoVM
locally, records the operation record and state, and compares recordings.

## License

RealmLens is original code under one MIT license (`LICENSE`). The GnoVM and the
Gno standard library are used as Go module dependencies under their own
licenses and are not copied into this repository.
