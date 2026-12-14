# Test report

## Current results (2026-12-14, release pass)

Verified in this workspace after the final release pass. Commands are exact.

| Check | Command | Result |
| --- | --- | --- |
| Go format | `gofmt -l` in `gnolens/` | no output |
| Go vet | `go vet ./...` | clean |
| Go tests | `go test ./...` | pass, 30 top-level tests (`trace`, `vm`) |
| Realm tests | `gno test .` in `gno/realmlens` | ok, 6 tests |
| Realm lint | `gno lint .` | clean |
| Type check | `npx tsc --noEmit` | pass |
| Install | `npm ci` | exit 0 |
| Frontend unit tests | `npx vitest run` | 113 pass, 8 skipped (13 files passed, 1 skipped) |
| Lint | `npm run lint` | clean |
| Production build | `npm run build` | pass, 14 app routes + `/not-found` + icon |
| MCP tools | `tools/list` | 13 tools, all called |

Of the 113 frontend tests, 103 passed before this release pass and 10 are new
tests for the compare API rate limit. The 8 skipped tests are the live
integration suite, which needs `REALMLENS_INTEGRATION=1` and live RPC.

The sections below are the earlier run of 2026-12-13. They are kept as a
historical record; where they show 89 frontend tests and 10 MCP tools, those
were the correct numbers on that date.


## 1. Go tracer (`gnolens/`)

```bash
cd gnolens
go vet ./...        # clean
go test ./...       # ok, 19 tests
gofmt -l .          # no output
```

| Test | Covers |
| --- | --- |
| `trace.TestBuildTraceTree` and friends | Tree building, log interpolation (pc and line forms), file naming |
| `vm.TestRunCapturesRealGnoTrace` | Real 27-step run: CALL/LOG/ERROR nodes, source lines cross-checked against the Gno AST |
| `vm.TestRunRecursion` | 75 steps, factorial/fib frames repeated at depth, log text `factorial 4 = 24` |
| `vm.TestRunMultiplePackages` | 1 section, 31 steps spanning `gno.land/p/demo/rlmath` and the caller |
| `vm.TestRunInterRealm` | 1 section, 23 steps, 2 `Deposit` calls into another realm, logs `total 5` and `total 10` |
| `vm.TestRunStateAndRecoveredPanic` | Three `println` logs, state mutation, recovered panic, no error reported |
| `vm.TestRunExecutionError` | `slice index out of bounds: 7` in the trace and in the `_error.json` dump |
| `vm.TestRunReportsPackageInitErrors` | A package that does not compile returns an error instead of a Go panic |
| `trace.TestLogNodeInstruction` | A log node carries the message index, not a hardcoded 0 |

## 2. Frontend

```bash
npx tsc --noEmit    # pass
npx vitest run      # 9 files passed, 1 skipped; 89 tests passed, 8 skipped
npm run build       # pass
```

The 8 skipped tests are the live integration suite, which only runs with
`REALMLENS_INTEGRATION=1`.

Built routes: `/`, `/realm/[...path]`, `/trace/[hash]`, `/transaction/[hash]`,
`/api/diagnose`, `/api/health`, `/api/networks`, `/api/realm`,
`/api/trace/[hash]`, `/api/trace-code`, `/api/transaction`.

## 3. Live network checks

### Onyx testnet (`onyx-1`)

- `status` answered: chain `onyx-1`, height 1835730 at check time.
- Transaction `YYic5PLY4VRlvjvrqmoZ1kPR63Bu+SGPl7irRIzcg2E=` (block 1835723):
  status success, gas 13135689/25000000, 2 events, balance
  41757601 → 41656500 ugnot.
- `vm/qpkg_json` answered for `gno.land/r/gnoswap/order/dca`.
- The node reports `tx_index: off`; lookups are by exact hash only.

### Mainnet (`gnoland-1`)

- Transaction `4FjW3GQ9K51IkX6Fv5PWQEpztQp8mVsJmL2wNWjH1PE=` (block 2260286):
  two `/vm.m_call` messages to `gno.land/r/gnoswap/order/dca`, 2 events.
- `vm/qpkg_json` for the same path returned named values.
- `vm/qrender` for that path returned `vm.NoRenderDeclError`; the realm page
  shows that error instead of an empty render.

## 4. MCP server over stdio

`initialize`, `tools/list` and every tool call were exercised by a Node client
against the running app (`REALMLENS_API_URL=http://127.0.0.1:3111`):

| Tool | Observed |
| --- | --- |
| `inspect_transaction` | Onyx transaction above, with `vmTrace.available=false` |
| `get_execution_trace` | `demotx` → 27 call nodes; `nosuchtrace` → `available=false` plus the gnolens command |
| `get_execution_logs` | Node logs/events and local trace logs in separate fields |
| `inspect_state_changes` | Balance delta `-101101`, plus failing-frame variables when a trace exists |
| `inspect_realm` | Named values for `gno.land/r/gnoswap/order/dca` |

## 5. Browser

Pages loaded from `next start` on `127.0.0.1:3111` and returned HTTP 200:
`/`, `/transaction/<mainnet hash>`, `/realm/gno.land/r/gnoswap/order/dca`,
`/trace/demomain`.

Screenshots: `docs/images/transaction-page.png`, `trace-page.png`,
`realm-page.png`. The trace screenshot shows the `realm rlbank` badge on both
crossing `Deposit` calls.

Source lookup was checked for the ambiguous case: line 8 of `main.gno` returns
`Total = Total + n` for `gno.land/r/demo/rlbank` and
`first := rlbank.Deposit(cross(cur), n)` for `gno.land/r/demo/rlmain`.

## 6. Gno packages (official CLI)

The Gno CLI and `gnokey` were installed from `github.com/gnolang/gno v1.8.1`
with `go install`.

```
gno test ./gno/realmlens   -> ok . 0.68s, 6 tests passed
gno lint ./gno/realmlens   -> clean
gno test (fixtures)        -> state, recursion, execerror, execpanic, execclean compile
```

## 7. Clean installation

A fresh copy without `node_modules`, `.next` or `.git` was built and started on
`127.0.0.1:3122`:

- `npm ci` ok, `npm run build` compiled.
- `go build ./...` in `gnolens/` ok.
- Go tracer run produced the 23-step cross-realm trace.
- `/`, both transaction pages, the realm page, `/trace/demomain` and
  `/trace/demoerr` all returned 200.
- MCP: the five required tools passed assertions over stdio
  (`MCP_OK tools=5 traceCalls=3 logs=1 balances=1 realmNames=95`).
- `trace-code` for line 9 of `main.gno` returned `Total = Total + n` for
  `rlbank` and the caller line for `rlmain`.

## 8. Deployment (Onyx testnet)

Measured on 2026-12-14 with gnoweb and RPC.

| Item | Result |
| --- | --- |
| `addpkg` | `jyPKJeRfnsekg0dTDyzjgdO8woScKlbpCG5aGllwMrw=`, height 1837209 |
| Package status | `inert` for about one day, then `live` with no action from us |
| `vm/qrender` | registry page, `* Reports: 0 / 200` |
| `vm/qfuncs` | `Publish`, `Render`, `Reports`, `Count` |
| gnoweb page | 200 |
| `Publish` call | `5Plz5xskRwu9DZM7aktmIn9lbxibVTQO4dDwifgCFLY=`, height 1852675 |
| Gas used | 2,290,835 of 3,000,000 wanted |
| Storage | +1,209 bytes, fee 120,900 ugnot |
| Total tx cost | 1,120,900 ugnot |
| Report count | 0 → 1 (`Count()` returns `(1 int)`) |
| Rendered entry | `gno.land/r/demo/counter`, `Increment`, gas 42000, 128 bytes, no error |
| Balance after | 95.859500 GNOT |

The chain runs `code_submission_policy = "inert"`. A new package is parked until
an approver sends `MsgEnablePackage`. Plan for a wait after `addpkg`; do not
redeploy over the path.

## 9. Not tested

- Mainnet deployment (needs GNOT; the address has no mainnet balance).
- MCP from a third-party client; the protocol exchange was tested directly.
