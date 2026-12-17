# RealmLens

**Source-level execution debugging and realm inspection for Gno.land.**

RealmLens shows what a Gno call really did. Paste a transaction hash and see the
messages inside the signed transaction, the result of each message, events, gas,
the balance change per address, and the realm state behind it. Run a realm
locally and see the real VM call tree, line by line, with the values that each
frame produced.

Live on Gno.land testnet and mainnet:

- Testnet: [`gno.land/r/g18es7vkw75yg7ykyfvfk7junjl8d7rzs9wp49wn/realmlens`](https://onyx.testnets.gno.land/r/g18es7vkw75yg7ykyfvfk7junjl8d7rzs9wp49wn/realmlens)
- Mainnet: [`gno.land/r/g18es7vkw75yg7ykyfvfk7junjl8d7rzs9wp49wn/realmlens`](https://gno.land/r/g18es7vkw75yg7ykyfvfk7junjl8d7rzs9wp49wn/realmlens)

Live web app: [realmlens.vercel.app](https://realmlens.vercel.app)

![Transaction view](docs/images/transaction-page.png)
![Execution trace](docs/images/trace-page.png)
![Realm inspection](docs/images/realm-page.png)

## Demo video

[Watch the demo on YouTube](https://youtu.be/r_mnQVI9FHc) ·
[local copy](docs/demo-video.mp4) · [subtitles](docs/demo-video.srt).
The script, timestamps and how it was made are
in [docs/DEMO-VIDEO.md](docs/DEMO-VIDEO.md).

## 1. What RealmLens is

Two views of one problem: "why did this call do that?"

| View | Data source | What you get |
| --- | --- | --- |
| **Chain view** | Gno RPC (`tx`, `block`, `abci_query`) | Messages, results, events, gas, balances, account state, realm values |
| **Source view** | A local GnoVM run with the debugger hook | Real call tree, file and line per step, logs, panic node, frame locals |

The chain view works for any transaction on mainnet, Onyx testnet, or a local
`gnodev` node. The source view works for code you have on disk.

## 2. The problem it solves

A failed Gno call returns a hash, an error string, and a log line. That is not
enough to find the line that broke. RealmLens keeps the evidence and the
inference separate:

- Facts come from the node, verbatim, with the query path shown.
- A missing call stack is reported as missing, not drawn.
- A model-written explanation is labelled as inference and falls back to rules.

## 3. How it works

```
Browser ──► Next.js route ──► Gno RPC ──► tx, block, block_results, abci_query
                  │
                  ├── std.Tx decoder (Amino) ──► messages, fee, signers
                  ├── log and event parser   ──► per-message lines, events
                  ├── state queries          ──► balances, account, realm
                  └── builder                ──► one GnoTransaction model
                                                     │
                                      execution view, logs, state, AI hint
```

Separately, for code on disk:

```
.gno files ──► Gno parser ──► source index (file, function, line spans)
                                   │
package run ──► GnoVM Machine ──► debugger hook ──► tracer ──► trace files
                                                              │
                                        /api/trace, /api/trace-code, /trace/<id>
```

## 4. Gno VM integration

`gnolens/` is a Go module that imports `gnolang/gno` directly. It compiles the
package with the real Gno parser, runs it in a real `GnoVM.Machine`, and answers
the VM's `Debug()` hook on every operation. No RPC node is involved, and no
data is simulated.

The tracer records:

- the call tree from `Machine.Frames`
- function, file and line for each step
- `println` output and realm events, attached to the step that produced them
- scalar locals of the current frame
- the panic node with the VM error text

## 5. Supported functionality

- Transaction lookup by base64, base64url or hex hash, and by gnoweb link.
- Message decoding for `/vm.m_call`, `/vm.m_addpkg`, `/vm.m_run`, `/bank.MsgSend`.
- Per-message success, log lines, events, gas used and wanted.
- Balance change at `h-1` and `h`, account number and sequence.
- Realm named values, render output, and a realm page at `/realm/<path>`.
- Local VM traces: nested calls, recursion, cross-realm calls, logs, recovered
  panic, runtime error, and a state dump for failing runs.
- Call record: every function entry and exit, with depth, realm, caller file and
  line.
- Frame locals as a bounded value tree: structs, maps, slices, arrays, pointers.
  Rendering never runs guest code.
- Per-operation gas readings, stack depth and source location.
- State diff of package values, plus a SHA-256 manifest of every run file.
- Source viewer that resolves a trace step to the right file in the right package.
- Error explanation with a model (optional) or rule-based hints (always).
- Trace workspace at `/trace/<id>` with tabs: Overview, Execution, Gas
  Profiler, State Inspector, Call Graph, Comparison, Security and Diagnosis.
- Advanced comparison at `/compare`: operation differences, function-call
  comparison, state-diff comparison and metered gas delta. Exact LCS to 120M
  cells, windowed above, digest only above 300k operations. See
  [docs/PHASE-3.md](docs/PHASE-3.md) and `docs/images/phase3/`.
- Interactive local GnoVM debugger at `/debug`: real breakpoints, Continue,
  Pause, Step Into, Step Over, Step Out, Stop, current source location, call
  stack, frame selection and inspect-only variables. See
  [docs/PHASE-4.md](docs/PHASE-4.md) and `docs/images/phase4/`.
- MCP server with 18 read-only tools (13 trace/chain tools + 5 analysis tools).
- A companion registry realm for verified debug reports.
- Go analysis layer (`gnolens/analysis`): gas breakdown by function, realm and
  top operations; call-boundary state grouping (`-callstates`); call and
  state-diff comparison; static and trace-based security rules; evidence-backed
  failure diagnosis and suggestions. Exposed through `gnolens analyze`,
  `/api/analysis/*` routes, 5 MCP tools and the trace workspace tabs in the web
  app. See [docs/ANALYSIS.md](docs/ANALYSIS.md) and
  [docs/PHASE-3.md](docs/PHASE-3.md).

## 6. Architecture

| Layer | Path | Rule |
| --- | --- | --- |
| Transport | `src/lib/gno/rpc.ts` | Only module that talks HTTP to a node |
| Parsing | `src/lib/gno/{amino,tx-decoder,logs,errors,hash}.ts` | Pure functions, no network |
| State | `src/lib/gno/queries.ts` | `abci_query` reads only |
| Model | `src/lib/gno/transaction-builder.ts` | Only place that joins sources |
| API | `src/app/api/*` | Validation, cache, rate limit, HTTP errors |
| UI | `src/app/*`, `src/components/*` | Presentation only |
| VM tracer | `gnolens/vm`, `gnolens/trace` | Real GnoVM execution: frames, opcodes, stack, state diff |
| Analysis | `gnolens/analysis` | Derived reports from recorded traces: gas, state grouping, call/state compare, security rules, diagnosis, suggestions |
| Analysis API | `src/lib/analysis/engine.ts`, `src/app/api/analysis/*` | Validates requests, runs `gnolens analyze`, returns JSON with evidence |
| Debugger | `gnolens/debugger`, `gnolens/cmd/gnolens debug-daemon`, `src/app/api/debug/*`, `src/components/debug` | Real local GnoVM sessions, loopback-only daemon bridge, source viewer and controls |
| CLI | `gnolens/cmd/gnolens` | Runs a package, writes trace files and, with `-ops`, every VM operation; `diff` compares two runs |
| MCP | `mcp/server.mjs` | Thin client over the HTTP API |
| Realm | `gno/realmlens` | Registry of published debug reports |

Full detail: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## 7. Installation

```bash
git clone https://github.com/vi5hnuraj/RealmLens.git
cd RealmLens
npm ci
cp .env.example .env.local     # optional keys
npm run dev                    # http://127.0.0.1:3000
```

Needs Node.js 20 or later. Go 1.24 or later is needed only for `gnolens/`.
The Gno CLI (`gno`, `gnokey`) is needed only for the realm.

## 8. Local development

```bash
npm run dev        # Next dev server
npm run build      # production build
npm start          # production server
npm run lint       # ESLint
```

The trace directory defaults to `<cwd>/realmlens-traces`. Set
`REALMLENS_TRACE_DIR` to read traces from another folder.

Run a realm under the tracer:

```bash
cd gnolens
go run ./cmd/gnolens -pkg ./testdata/execpanic -ops \
  -pkgpath gno.land/r/demo/execpanic -tx demoTx

# Metered run: installs the chain gas meter on the machine
go run ./cmd/gnolens -pkg ./testdata/execclean -ops -meter -gas-limit 50000000 \
  -pkgpath gno.land/r/demo/execclean -tx demoTx

go run ./cmd/gnolens -pkg ./testdata/rlmain -pkgpath gno.land/r/demo/rlmain \
  -dep gno.land/r/demo/rlbank=./testdata/rlbank -tx demomain -out /tmp/rl-traces
```

Then open `/trace/demoTx`. Detail: [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).

Interactive debugger:

```bash
cd gnolens
go build -o /tmp/gnolens-p4 ./cmd/gnolens
cd ..
GNOLENS_BIN=/tmp/gnolens-p4 npm run dev
```

Open `http://127.0.0.1:3000/debug` and choose `debugstep`, `debugpanic` or
`debugloop`. The daemon starts automatically. Run the app on `127.0.0.1` only;
debugger control is loopback-only.

## 9. Tests

| Check | Command | Result (2026-12-17) |
| --- | --- | --- |
| Go format | `gofmt -l gnolens` | no output |
| Go vet | `cd gnolens && go vet ./...` | clean |
| Go tests | `cd gnolens && go test ./...` | 128 pass (trace 25, vm 23, analysis 56, debugger 11, cmd/gnolens 13) |
| Realm tests | `cd gno/realmlens && gno test .` | 9 pass, `gno lint` clean |
| Type check | `npx tsc --noEmit` | pass |
| Unit tests | `npx vitest run` | 164 pass, 8 skipped |
| Browser audit (Chrome, desktop + 390 px mobile) | Phase 4 debugger workspace | 18 audits, 0 overflow, 0 unnamed controls, 0 console errors |
| Lint | `npm run lint` | clean |
| Build | `npm run build` | pass |
| Browser audit (Chrome, desktop + 390 px mobile) | trace and compare pages | 34 page states, 0 overflow, 0 console errors |
| Live tests | `npm run test:integration` | 8 tests against `rpc.gno.land` |

Measured deployment evidence is in [docs/TEST-REPORT.md](docs/TEST-REPORT.md).

## 10. MCP integration

`mcp/server.mjs` speaks MCP over stdio and calls the local HTTP API. Read-only:
no tool signs or broadcasts a transaction.

```json
{
  "mcpServers": {
    "realmlens": {
      "command": "node",
      "args": ["/absolute/path/to/realmlens/mcp/server.mjs"],
      "env": { "REALMLENS_API_URL": "http://127.0.0.1:3000" }
    }
  }
}
```

Required tools: `inspect_transaction`, `get_execution_trace`, `inspect_realm`,
`get_execution_logs`, `inspect_state_changes`. Extra tools: `get_transaction`,
`get_status`, `get_execution_errors`, `diagnose_transaction`, `list_networks`,
`compare_traces`, `inspect_trace_state`, `inspect_trace_call_graph`.
Analysis tools: `explain_failure`, `gas_hotspots`, `state_changes_detailed`,
`security_findings`, `suggest_fix`.
Full reference: [docs/MCP.md](docs/MCP.md).

## 10b. Analysis API

| Route | Query | Purpose |
| --- | --- | --- |
| `/api/analysis/gas` | `traceId`, `top?` | Gas hotspots by function and realm |
| `/api/analysis/state` | `traceId` | State changes grouped by call |
| `/api/analysis/compare-calls` | `a`, `b` | Call comparison |
| `/api/analysis/compare-state` | `a`, `b` | State-diff comparison |
| `/api/analysis/security` | `traceId`, `realm?` | Security findings |
| `/api/analysis/diagnosis` | `traceId` | Evidence-backed failure diagnosis |
| `/api/analysis/suggest-fix` | `traceId` | Recommendations, not verified fixes |

Example: `GET /api/analysis/diagnosis?traceId=demoerr` returns the recorded
panic `campaign vault is short by 10` for the old demo trace and cites the
trace error node as its evidence. Each response has `evidence`,
`evidenceTotal` and `evidenceTruncated`. The same reports are available from
the CLI with `gnolens analyze -kind ...`; the web UI calls the routes from the
trace tabs (`?tab=gas`, `state`, `calls`, `compare`, `security`, `diagnosis`)
and the `/compare` page. Detail and the evidence model are in
[docs/ANALYSIS.md](docs/ANALYSIS.md); the UI and hosted-engine behaviour are in
[docs/PHASE-3.md](docs/PHASE-3.md).

## 10a. Compare two recorded runs

1. Capture two runs with different trace ids:
   `gnolens -pkg ./testdata/state -pkgpath gno.land/r/demo/state -tx before -ops -out realmlens-traces`
   `gnolens -pkg ./testdata/recursion -pkgpath gno.land/r/demo/recursion -tx after -ops -out realmlens-traces`
2. Start the app: `npm run dev`.
3. Open `http://localhost:3000/compare`, pick the two ids and press Compare.

The page calls `GET /api/trace-compare?a=<id>&b=<id>`. That route runs the Go
comparison engine and returns its JSON. Set `GNOLENS_BIN` to a built binary, or
put `gnolens` on `PATH`, or keep the Go toolchain available for `go run`.

The command line gives the same report:
`gnolens diff -dir realmlens-traces before after`

## 11. Deployments

Onyx testnet and mainnet both run the same realm at the same path:

| Item | Value |
| --- | --- |
| Path | `gno.land/r/g18es7vkw75yg7ykyfvfk7junjl8d7rzs9wp49wn/realmlens` |
| Testnet | live, GPAS `pass`, page renders, `Count()` returns 1 |
| Testnet deploy tx | `jyPKJeRfnsekg0dTDyzjgdO8woScKlbpCG5aGllwMrw=` (height 1837209) |
| Testnet first report tx | `5Plz5xskRwu9DZM7aktmIn9lbxibVTQO4dDwifgCFLY=` (height 1852675) |
| Mainnet | live, GPAS `pass`, page renders, `Count()` returns 1 |
| Mainnet deploy tx | `mxmNJnd4ePbP6Pc0RjECMEyGi7xUsoZAIpx3lCQ3OSs=` (height 2326570) |
| Mainnet report tx | `1YSxmUamSYf+n4XD5pg7R7pXYP7KWbnrrMtsiWKjFdU=` (height 2329913) |

The chain parks every new package as `inert` until an approver enables it.
On mainnet the enable happened at 14:23:10 UTC on 2026-12-16.

Mainnet deployment steps are in [docs/MAINNET-DEPLOY.md](docs/MAINNET-DEPLOY.md).

Deploy with your own key:

```bash
cd gno
./deploy.sh <your-g1-address> testnet <key-name>
```

The chain parks every new package as `inert` until an approver enables it. Plan
for a delay after `addpkg`. Runbook: [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)
and [gno/README.md](gno/README.md).

## 12. Known limitations

1. **No VM call stack over RPC.** A standard node gives per-message results and
   events only. A local run records every function entry and exit from the live
   frame stack in the Call record, with caller, callee and realm boundary. The
   chain view still does not draw a stack that the node did not send.
2. **Source traces are local.** They cover a package tree that you run with
   `gnolens`, not the state of the chain at an old height.
3. **No `tx_search`.** Lookup is by exact hash. A node with `tx_index: off`
   cannot serve search.
4. **Amino decoding is partial by design.** Unknown message types show their
   type URL and raw bytes, never invented fields.
5. **Old balances can be pruned.** The row then shows the current balance and
   says the before-state is missing.
6. **AI output is inference.** With no key, rule-based hints are used.
7. **Trace locals have limits.** Structs, arrays, slices, maps and pointers
   expand in an interactive tree, up to depth 4, 40 items per container and 400
   nodes per local. A value that is not read safely shows why.
8. **Mainnet enable delay.** Mainnet keeps a new package `inert` for about one
   hour. The realm was deployed on 2026-12-16, enabled at 14:23:10 UTC, and
   GPAS returned `pass`.
9. **Analysis needs recorded data.** Gas breakdown needs a metered operation
   record; call-boundary state grouping needs `gnolens -callstates`; security
   source rules are heuristic patterns and can be wrong. Old traces still load
   but have no realm field on operations. See [docs/ANALYSIS.md](docs/ANALYSIS.md).
10. **Analysis tabs need the local Go engine.** A hosted build without Go shows
    an explicit unavailable state on analysis tabs; overview, execution and call
    graph still work. The flame graph shows measured realm and function totals,
    not a per-call gas split, and state snapshots link to the recorded call
    event source line, not an exact write opcode. See [docs/PHASE-3.md](docs/PHASE-3.md).
11. **The interactive debugger is local-only.** It needs a local Go toolchain or
    a built `gnolens` binary. Hosted builds show an unavailable state. Sessions
    are memory-only and expire after 15 minutes. See
    [docs/PHASE-4.md](docs/PHASE-4.md).

## 13. Project layout

```
src/            Next.js app, Gno models, trace reader, API routes
gnolens/        Go module: GnoVM tracer, trace tree, CLI
gno/            Registry realm, tests, deploy and publish scripts
mcp/            MCP server over stdio
docs/           Architecture, guides, test report, submission notes
public/         Logo and screenshots used by the README
```

## 14. License

RealmLens is released under the MIT License. See [LICENSE](LICENSE).
