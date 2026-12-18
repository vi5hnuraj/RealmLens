# Phase 5: Transaction-to-Source — Transaction Intelligence and Source-Level Execution Reconstruction

Status: approved design. Subphases 5A–5E are implemented uncommitted; 5F has not started. Section 18 records where 5E differs from the original plan.
Verified against: this repository at `9901878` and `github.com/gnolang/gno v1.8.1`
(`gnolens/go.mod`). Date: 2026-12-17.

## 0. Scope

Phase 5 makes RealmLens a transaction investigation tool. A developer enters a
transaction hash and gets:

1. The on-chain facts from RPC (transaction, block, messages, events, gas,
   error, balances, realms).
2. The source that belongs to the touched realm, with provenance and a
   verification status.
3. A truthful readiness assessment for local reproduction.
4. Local execution with the real GnoVM when the inputs and source exist.
5. An evidence-aware comparison of on-chain evidence and local reproduction.
6. Evidence-linked diagnosis.
7. Links into the Phase 3 analysis workspace and the Phase 4 debugger.

Hard rule: on-chain facts and local reproduction are always shown as different
evidence. RealmLens never calls a local run a "historical replay". It never
fills a missing value with a guess.

No mainnet writes, no deployments, no GNOT spending, no Phase 6.

## 1. Technical feasibility assessment

This section records what the code and the Gno v1.8.1 source actually support.
These findings drive the rest of the design.

### 1.1 Can the real GnoVM reproduce a transaction locally?

**Answer: yes for `m_call` with conditions; partially for `m_addpkg` and `m_run`;
no for anything else.**

Evidence from the code:

- The real GnoVM is already used by `gnolens/vm/run.go`. It creates a machine
  with `test.Machine(...)`, loads dependencies with `RunMemPackage`, runs
  package init, then runs `RunMainMaybeCrossing()` with the debugger hook
  enabled. The trace is the VM's own per-operation callback
  (`gnolens/vm/tracer.go`). There is no fake interpreter.
- The chain's own realm-call path is `VMKeeper.Call` in
  `gno.land/pkg/sdk/vm/keeper.go:1341`. It does the following:
  - rejects a function whose first parameter is not `cur realm`
    (crossing function);
  - builds a small synthetic `main` package that binds `pkg` to the target
    package value;
  - parses the expression `pkg.Fn(cross, arg0, arg1, ...)`;
  - replaces the first argument with the compiler sentinel `.origin`;
  - sets `OriginCaller` to the transaction signer, `OriginSend` to the attached
    coins, plus `OriginSendRecipient`, `OriginSendRecipientPath`, height and
    timestamp;
  - converts each decoded string argument to the declared parameter type, then
    calls `m.Eval(expr)` on the real machine.
- All of this is reachable from `gnolens` with public GnoVM APIs. A new local
  runner mode can build the same synthetic call expression, set the same
  execution context fields, and trace it with the existing tracer.
- The needed inputs are all in the raw transaction bytes, which `tx` RPC
  returns: sender, package path, function name, arguments, attached coins.
  Current `src/lib/gno/tx-decoder.ts` already decodes these for `m_call` and
  records `sender`, `realmPath`, `functionName`, `args`, `coins`. The decoder
  does not yet keep the package file bodies for `m_addpkg` / `m_run`, and it
  does not convert arguments to Go/Gno types.
- Required source: the realm package directory and its local dependencies.
  `gnolens` already loads dependencies with `-dep pkgpath=dir` and writes
  `realmlens-sources.json` so the web app can find source again.

Conditions and limits:

- The function must exist in the loaded source and must be a crossing function.
  A non-crossing function cannot be called by `MsgCall` on chain either; that
  case is `unsupported-transaction-type` / `incompatible-execution-context`.
- Local state starts from a fresh package init (and any seeded balances), not
  from chain state at the transaction height. See 1.2.
- `m_call` attached coins can be simulated only if a local bank/context is
  set up. The standard `test.Context` provides a small mock banker; the design
  uses it and labels any balance effect as a local assumption, not chain state.
- Local VM gas is measured only when the local gas meter is installed. The
  chain's `GasUsed` includes transaction overhead (ante handler, signature
  checks, storage deposits), so the two numbers are not equal by construction.
- `m_addpkg` / `m_run` need the full package file bodies. They are in the raw
  tx bytes and the decoder can keep them (bounded), so local reproduction is
  feasible, but code inside those packages may depend on state or imports that
  are not available locally. Readiness must check that.

Current gaps that implementation must close:

- `gnolens/vm.Options` and `cmd/gnolens` have no way to name a target function,
  pass arguments, set the caller or set attached coins. `vm.Run` only runs
  `main()`.
- `gnolens/debugger` sessions only load packages from the debug catalog; they
  cannot run a transaction call context.
- `gnolens` has no single-shot "reconstruct" command that writes a trace plus a
  reconstruction record (status, assumptions, input provenance).
- `tx-decoder.ts` does not preserve package file bodies and does not convert
  argument strings to typed Gno values.

### 1.2 Can exact historical pre-transaction state be recovered?

**Answer: no, not in general. Historical evidence is partially available; exact
pre-state replay is not possible with available infrastructure.**

Evidence from the code:

- `abci_query` accepts a `height` parameter. `BaseApp.Query` in
  `tm2/pkg/sdk/baseapp.go` uses the committed multistore version at
  `req.Height` when the node keeps that version. The store query path can fall
  back or fail when the height is pruned. Public RPC nodes commonly prune old
  versions, so a historical query may work on an archive node and fail on a
  normal node.
- Available historical reads, when the node keeps the height:
  - `vm/qfile` (`handler.go:380`, `keeper.go:2060`): returns the actual `.gno`
    file bytes stored for a package, or the file list when given a directory.
    This is real on-chain source evidence and can be SHA-256 compared with a
    local file. This is the strongest available source-verification mechanism.
  - `vm/qpkg_json` (`keeper.go:2203`): named package variables (values), not
    the full object graph.
  - `bank/balances/<addr>` and `auth/accounts/<addr>`: current or historical
    account/bank state when the node keeps it.
  - `vm/qstorage`, `vm/qpkgmeta_json`, `vm/qdoc`, `vm/qfuncs`, `vm/qrender`.
- There is no RPC that exports the full Gno VM store at a height: all packages,
  types, realm object graphs, package dependency state, storage deposits, and
  in-flight account sequences. Rebuilding that store locally from a few JSON
  queries is not possible without fabricating missing objects.
- `.app/simulate` runs a transaction against the node's current state (and is
  a query), not against the transaction's historical pre-state. It is not a
  replay mechanism and will not be presented as one.
- `tx_search` and subscriptions are not available on standard nodes. Lookup is
  by exact hash only.

Consequence: RealmLens will never claim exact historical replay. The truthful
workflow is:

1. Show the historical on-chain evidence.
2. Show local source and local state separately.
3. Explain exactly which inputs and state are missing.
4. Allow local reproduction only with explicit, visible state assumptions
   (fresh package init; current source unless the node served historical
   source; mock bank; no prior transaction effects).
5. Label every local result as **LOCAL REPRODUCTION**.

### 1.3 Which historical and local dimensions can be compared honestly?

| Dimension | Historical evidence | Local evidence | Honest classification |
|---|---|---|---|
| Inputs (sender, realm, function, args, coins) | Decoded raw tx bytes | Same decoded values used as local input | Exact when decoding is complete; partial if decoder flagged a field |
| Source | `vm/qfile` at tx height (if node keeps state), at height-1, or at tip | Local `.gno` file(s) actually loaded | Exact digest match via SHA-256; verified-transaction-height, verified-prior-height, verified-current, mismatch, or unverified. Querying at transaction height does not prove the bytes were active at execution time. |
| Result status | `tx_result` error presence | Local VM finish/panic | Exact (success/failed) |
| Error text/type | `tx_result.ResponseBase.Error` and log | Local panic/error text | Exact string match or partial; never forced to match |
| Events | `tx_result` events (authoritative) | Local VM event logger output where captured | Partial: compare event type/pkg/func names, not a full equality claim |
| Function calls | Not available from RPC; only realm-emitted events | Local call records (real frame stack) | Not comparable. Show side by side as different evidence |
| State changes | `bank/balances` before/after at height if available; `vm/qpkg_json` at height if available | Local state diff of package variables + mock bank | Partial: compare only values that exist on both sides; otherwise unsupported |
| Gas | `GasUsed`, `GasWanted` from tx result (chain metering) | Local VM gas meter (only with `-meter`; VM ops only) | Not directly comparable. Show both, never claim equality; mark partial with reasons |
| VM call stack / opcodes / locals | Not available from RPC | Local trace | Not comparable. Local only, clearly labelled |

Comparison results carry one of: `exact`, `partial`, `different`,
`unavailable`, `not-comparable`. Matching arguments alone never proves two runs are equivalent.

### 1.4 Confirmed current state of the repository

- `src/lib/gno/rpc.ts` uses only `status`, `tx`, `block`, `block_results`,
  `abci_query` (read-only). Correct, no `tx_search`.
- `src/lib/gno/queries.ts` uses `bank/balances`, `auth/accounts`, `vm/qpkg_json`,
  `vm/qrender`, `vm/qfuncs`-style queries; it does not yet use `vm/qfile`.
- `src/lib/gno/trace-store.ts` + `trace-source.ts` read local trace files and
  serve source only when the file appears in a trace step and resolves inside a
  known source root. Max file 512 KiB.
- `realmlens-traces/realmlens-manifest.json` stores SHA-256 per trace artifact;
  `realmlens-sources.json` stores realm path -> local dir. There is no digest
  for source files in that manifest yet.
- `src/app/transaction/[hash]/page.tsx` already shows status, block, gas, fee,
  messages, events, balances, warnings, and links to `/trace/<hash>` only when a
  local trace with the same hash exists.
- Phase 3 workspace is `/trace/[hash]` with tabs; Phase 4 debugger is `/debug`
  plus loopback-only `/api/debug/*` over a stdin/stdout Go daemon.

## 2. Architecture and data flow

```
Hash input
  -> GET /api/transaction                    (existing, unchanged)
        -> buildGnoTransaction (RPC + tx decode)
        -> on-chain evidence
  -> GET /api/transaction/sources            (new)
        -> realm paths from decoded messages
        -> vm/qfile at tx height (fallback tip) for authoritative source
        -> local source roots (env, manifest, defaults)
        -> SHA-256 compare -> provenance + verification
  -> GET /api/transaction/reconstruction     (new)
        -> decoded inputs + readiness checks
        -> historical-state availability checks
        -> status: ready | missing-source | missing-arguments | ...
  -> POST /api/transaction/reconstruction    (new, local-only)
        -> loopback guard + rate limit
        -> Go daemon (stdin/stdout, no listener)
        -> real GnoVM runs package + call context with tracer
        -> writes trace files + reconstruction record
        -> returns { reconstructionId, traceId, status }
  -> GET /api/transaction/comparison         (new)
        -> on-chain evidence vs local reconstruction/trace
  -> GET /api/transaction/diagnosis          (new)
        -> findings with evidence links and confidence
  -> /trace/<traceId>                        (existing Phase 3 workspace)
  -> /debug?...                              (existing Phase 4 debugger)
```

The local executor is a new `gnolens reconstruct` subcommand inside the
existing local daemon model. It never opens a network listener. Next.js talks
to it over stdin/stdout exactly like the Phase 4 debug daemon. Hosted builds
without a Go toolchain return an explicit unavailable state; RPC-only features
still work.

New trace artifacts are additive. Existing trace formats are unchanged.
Reconstruction metadata is a separate file that old readers ignore, or an
additive field documented in `docs/TRACE-FORMAT.md`. No breaking format change.

## 3. RPC methods and real capabilities

| Method | What it returns | Limits |
|---|---|---|
| `status` | chain ID, latest height, time, moniker, `tx_index` on/off | Node status only |
| `tx` | raw tx bytes, tx_result: gas wanted/used, events, error, log, height, index | No VM stack, no intermediate state; needs tx index for some nodes |
| `block` | header (time, chain ID, proposer), tx list | No per-tx details |
| `block_results` | deliver_tx results for a block | Fallback for events |
| `abci_query` at height | state at that height if the node keeps it | Pruned height fails; cannot export full VM store |
| `abci_query` `vm/qfile` | exact source bytes for a package file, or file list | Historical only if node keeps state; size bounded by node query caps |
| `abci_query` `vm/qpkg_json` | named package variable values | Not the full object graph |
| `abci_query` `bank/balances/<addr>` | balances | Historical if node keeps state |
| `abci_query` `auth/accounts/<addr>` | account number/sequence | Usually tip only |
| `abci_query` `vm/qfuncs` | exported function names | Tip or historical |
| `abci_query` `vm/qrender` | rendered Markdown | Runs realm code; read-only |
| `abci_query` `vm/qstorage` | storage size and deposit | Read-only |
| `abci_query` `vm/qpkgmeta_json` | package status and metadata | Read-only |

Not available from any method: VM call stack, opcodes, local variables,
per-call state snapshots, full historical store export, transaction search.

## 4. Core Feature A — Transaction Intelligence

Build on the existing `buildGnoTransaction`, extending it without removing
fields:

- Metadata: hash (base64 + hex), network, chain ID, height, index, block time
  and its source (`block` header), block hash, proposer, tx count in block,
  status, gas wanted, gas used, fee, memo, signature count.
- Signer information: decoded sender addresses (from signed messages), plus
  account number/sequence when queried. Never derive a signer from a sender
  field without saying it came from the decoded message.
- Messages: type URL, kind (`call`, `add_package`, `run`, `send`, `unknown`),
  sender, target realm/package, function name, decoded args, attached coins,
  package name, file list, `partial` flag. Preserve `rawTxBase64`.
- Explicit decode vs direct: each field carries an evidence tag
  (`decoded-tx`, `tx-result`, `block`, `query`). Existing
  `GnoExecutionNode.evidence` already uses this idea; extend it to the new
  fields.
- Events and logs: `tx_result` authoritative, `block_results` fallback.
- Errors: type, message, detail, signature, plus message-level success from
  logs. Do not infer success from inclusion alone. `status` comes from
  `tx_result`.
- Unavailable states: malformed hash (400 `INVALID_HASH`), not found (404
  `TX_NOT_FOUND`), timeout/unavailable (503 `RPC_UNAVAILABLE`), partial decode
  warning, tx index off warning, missing block warning.
- New field groups: `sources` (see 5), `reconstruction` readiness summary,
  `historicalState` availability summary, `evidence` labels.

Backward compatibility: all existing `GnoTransaction` fields keep their names
and meaning. New fields are additive.

## 5. Core Feature B — Source Intelligence

Realm identification:

- Every `gno.land/r|p|e/...` path in decoded messages is a target.
- Check existence and named values with `vm/qpkg_json` (at height, fallback
  tip). Check exported functions with `vm/qfuncs` to validate the called
  function exists. Do not say a function exists unless the chain or loaded
  source proves it.
- For `m_addpkg` / `m_run`, the package is defined by the transaction itself;
  the source is the decoded package files, not a chain query.

Source discovery:

1. If the transaction deploys/runs a package: source comes from the raw tx
   package files (decoded, bounded).
2. Otherwise: try `vm/qfile` at the transaction height for the realm's file
   list and each `.gno` file. If the node does not serve that height, try tip
   and mark the result as current source, not historical.
3. Look for a local copy in source roots:
   `REALMLENS_TRACE_SOURCE_ROOTS` -> `realmlens-sources.json` manifest ->
   built-in defaults, using the existing `resolveSourceRoots`.
4. Never read a path that is not proven to belong to the realm: local lookup
   is limited to known roots and `.gno` base file names from the chain file
   list or the trace steps. Max 512 KiB per file.

Provenance and verification:

| Status | Meaning |
|---|---|
| `verified-execution-time` | Local file SHA-256 equals package bytes carried in the transaction itself (`m_addpkg` / `m_run`), so the evidence is the source payload used by that message |
| `verified-transaction-height` | Local file SHA-256 equals `vm/qfile` bytes queried at the transaction block height. This is post-block state: it does not prove those bytes were active when this transaction executed, because another transaction in the same block could have changed the package first |
| `verified-prior-height` | Local file SHA-256 equals `vm/qfile` bytes queried at block height-1; it may not match the state at execution time |
| `verified-current` | Local file SHA-256 equals `vm/qfile` bytes at tip; chain state at tx height could not be read |
| `local-capture` | File comes from `realmlens-sources.json` captured with a trace; no on-chain compare was possible |
| `unverified` | Local file found, no authoritative source available (hosted/no qfile/no tx-deploy bytes) |
| `mismatch` | Local file SHA-256 differs from `vm/qfile` bytes |
| `unavailable` | No local file and no chain source; show why |

A realm path match alone never yields `verified`. Verification requires a
digest comparison against `vm/qfile` or the transaction's own package bytes
(for deployments).

Also:

- Function -> file/line resolution: find the function in the verified source
  with a syntax-light scan (or the existing source index in gnolens) and expose
  file/line candidates. Do not claim a line if not found.
- Source-to-trace navigation: link a file/line from the source panel to
  `/trace/<id>?file=...&line=...` (existing focus parameters).
- Source mismatch warning: when local and chain bytes differ, show both hashes
  and a warning that local reproduction uses different source than the chain.
- Manifest extension: record `sha256` per source entry in
  `realmlens-sources.json` going forward. Old manifests without digests still
  load; entries without digest report `local-capture`.

## 6. Core Feature C — Local Execution Reconstruction

### Readiness assessment

Each transaction/message gets one status:

| Status | Meaning |
|---|---|
| `reproduction-ready` | Decoded inputs complete, source found, dependencies resolved, function/params valid, local runner can start |
| `missing-source` | Realm package source not found locally or from chain |
| `missing-arguments` | Decoder marked message partial or args cannot be mapped to the function signature |
| `missing-dependencies` | Source imports a non-stdlib package that is not available locally |
| `missing-historical-state` | Reproduction needs pre-state that is not available (always true for exact chain state; state clearly what is assumed) |
| `incompatible-execution-context` | Function is non-crossing, signature mismatch, or sender/context invalid |
| `unsupported-transaction-type` | Message kind not supported for local run (e.g. bank send, unknown type) |
| `execution-failed` | Local run attempted and ended with an error or panic |
| `execution-completed` | Local run attempted and completed normally |

`missing-historical-state` is not a silent blocker for a clearly labelled
approximate local run. The design reports readiness with assumptions; the user
sees exactly what the local run assumes (fresh init, current source, mock bank)
before starting it. It is never called historical replay.

### Local GnoVM execution (actual VM)

Add a reconstruction mode to `gnolens`:

- New fields on `vm.Options` (additive): `CallFunc`, `CallArgs []string`,
  `Caller`, `CallCoins`, `Height`, `Timestamp`, `Mode` (`main` | `call`).
  Default mode keeps the existing behavior byte-for-byte.
- For `Mode == call`, replicate the chain's `VMKeeper.Call` mechanics with
  public APIs:
  1. Load dependencies and target package (`RunMemPackage`) and run init.
  2. Check the target function exists and is crossing (`cur realm` first
     parameter). If not, stop with `incompatible-execution-context`.
  3. Build the same synthetic expression `pkg.Fn(cross, arg0, ...)`, set the
     `.origin` sentinel for the crossing argument, and convert each string arg
     to the declared parameter type (string, bool, numeric, address; reject
     unsupported types honestly).
  4. Set the VM context: `OriginCaller` = decoded sender, `OriginSend` =
     decoded attached coins, height/timestamp from the transaction block,
     `OriginSendRecipient` = realm package address, and a mock banker seeded
     only with the attached coins.
  5. Install the existing tracer/debugger hook, a real gas meter when asked
     (`-meter`, bounded `-gas-limit`), step bound, and wall-clock timeout.
  6. Run `m.Eval(expr)`, capture panic/error, state diff, call records, ops.
- For `Mode == addpkg` / `run`, run `RunMemPackage` with the decoded package
  files from the transaction, then `main()` for `run`. Label the same way.
- Write a reconstruction record next to the trace:
  `reconstruction.json` (additive file, format version 1):
  `reconstructionId`, `traceId`, `source: local-reproduction`, transaction
  hash/network, message index, inputs used, source digests and provenance,
  assumptions, status, gas meter info, VM version, timestamps, limits hit.
- Never write a reconstruction record with `historical-replay` semantics.

Isolation and limits:

- New `gnolens reconstruct` command runs as a child process over stdio, like
  `debug-daemon`; no network listener.
- Hard bounds: max steps (existing), max gas (`-gas-limit`), wall-clock
  timeout, max args count/length, max source bytes, max sessions, temp-free
  bounded trace output. Reject oversized decoded transactions.
- The command only reads package directories under the configured debug/source
  root and writes traces under `REALMLENS_TRACE_DIR` (or configured out dir).
- Hosted build: endpoint returns explicit `local-engine-unavailable`, no fake
  success.

## 7. Core Feature D — Historical State Intelligence

Availability assessment returned per transaction:

| Requirement | Status |
|---|---|
| Transaction and result | `available` (`tx`) |
| Block header | `available` unless node lacks block |
| Events | `available` (`tx_result`, fallback `block_results`) |
| Historical source (`vm/qfile` at height) | `available` on archive node; `partial` at tip; `unavailable` if pruned/unsupported |
| Historical balances (`bank/balances` at height) | `available` on archive node; `unavailable` if pruned |
| Historical named values (`vm/qpkg_json` at height) | `available` on archive node; `unavailable` if pruned |
| Full pre-transaction VM store | `unavailable` (no RPC) |
| Preceding transactions / ordering | `not-verifiable` (no tx search; only tx index in block) |
| Archive-node access | `available-with-additional-infrastructure` (needs configured archive RPC) |

The assessment runs real `abci_query` checks (bounded count and timeout) and
reports what actually answered. No assumptions from "the node should have it".

Truthful alternative when historical state is missing:

- Show historical on-chain evidence (tx result, events, gas, block).
- Show local source and local state separately with provenance.
- List every missing input and why.
- Offer local reproduction only with visible assumptions.
- Never present it as exact historical replay.

## 8. Core Feature E — Historical vs Local Comparison

Comparison engine compares dimensions from section 1.3. Every comparison item:

```
{
  dimension: "inputs" | "source" | "calls" | "state" | "errors" | "gas",
  result: "exact" | "partial" | "different" | "unavailable" | "not-comparable",
  explanation: string,
  historical: { source, evidence, value, available },
  local: { source, evidence, value, available },
  method: string,          // how the comparison was made
  confidence: "confirmed" | "strong" | "heuristic" | "unverified",
  missing: string[],       // what could not be compared and why
  notes: string[]
}
```

Rules:

- Inputs: compare normalized decoded values; `exact` only if both sides are
  complete and equal.
- Source: compare SHA-256 digests from `vm/qfile` vs local loaded file; exact
  only on equal digest with known provenance.
- Errors: compare status always; compare error text/type and mark exact only
  when both are present and equal after explicit normalization (documented,
  no fuzzy matching presented as fact).
- Calls: local call record exists; historical has only events. If events match
  local call entry names, mark `partial` and say RPC has no call stack.
  Otherwise `not-comparable` with explanation.
- State: compare only same-named values that both sides have (package named
  values, balances). Local diff covers package variables; chain balances cover
  bank. Mark `partial`; never generalize one to the other.
- Gas: two distinct measurements. Always show `GasUsed` (chain, includes
  overhead) and local VM gas (only when metered) with a note. Classification is
  `partial` and never `exact`. Never compare when local run is unmetered or the
  meter differs. Out-of-gas vs not may be discussed as a heuristic only.

Detect and report mismatches explicitly: source mismatch, input mismatch, state
mismatch, execution-context mismatch (e.g. different signer/coins assumed).

## 9. Core Feature F — Evidence-Based Diagnosis

Findings cover: execution failure, panic, missing function, source mismatch,
missing dependency, state mismatch, execution-context mismatch, gas-related
failure, local reproduction failure, decode limitation.

Finding shape:

```
{
  id: string,
  category: string,
  severity: "info" | "warning" | "error",
  title: string,
  description: string,
  confidence: "confirmed" | "strong" | "heuristic" | "unverified",
  evidence: [{ kind, source, ref, detail }],
  file?: string, line?: number, operationIndex?: number,
  nextStep: string
}
```

Confidence rules:

- `confirmed`: direct observation (e.g. tx_result error present, local panic
  text, digest mismatch).
- `strong`: multiple independent evidence pieces agree (e.g. chain error text
  equals local panic).
- `heuristic`: pattern match only (e.g. error looks gas related).
- `unverified`: hypothesis with no direct evidence; clearly labelled as such.

Rules:

- Every finding has at least one evidence entry, or is marked `unverified` and
  has none.
- No finding is presented as a verified root cause unless its confidence is
  `confirmed`.
- No AI-generated text is treated as evidence. Any suggestion is `nextStep`.
- Missing data produces a limitation note, not a finding about the cause.

## 10. Core Feature G — Workspace Integration

Transaction page `/transaction/[hash]` becomes the investigation workspace with
tabs/sections that reuse existing components:

1. **Overview**: metadata, status, gas, block, fee, signers, evidence tags,
   links to gnoweb realm.
2. **Messages & Execution**: decoded messages, args, coins, events, logs,
   errors, execution tree (existing `buildExecutionTree`).
3. **Source**: per-realm source explorer with provenance and verification
   badges, file list, file viewer with line numbers, function jump, mismatch
   warning.
4. **Reconstruction**: readiness status, missing requirements, assumptions,
   decoded inputs, "Run local reproduction" (local-only, disabled with reason
   when not ready), progress/status, result trace link, gas meter label.
5. **Comparison**: historical vs local comparison table with evidence sources
   and confidence; explicit unsupported/partial explanations.
6. **Diagnosis**: findings list with severity, confidence, evidence links,
   file/line and operation links.
7. **Links**: `/trace/<id>` (Phase 3), `/debug` (Phase 4), `/compare`.

Trace page `/trace/[hash]` adds: a badge that the trace is a local capture or
local reproduction, source provenance for loaded files, and a link back to the
transaction when the trace carries a tx hash/network. Phase 3 tabs are
preserved unchanged.

Debugger `/debug` adds: when a reconstruction record references source files
and a call target, a link/action to open the same package locally; reuse the
existing debug workspace and routes. No duplicated debugger.

UI rules: professional developer tool; evidence badges everywhere; responsive;
useful empty/unavailable states; no dead controls; accessible labels and
keyboard navigation; loading and error feedback; no misleading success color
for local reproduction; explicit `LOCAL REPRODUCTION` label.

## 11. API contracts

All routes use Node runtime, `force-dynamic`, rate limiting like
`/api/transaction`, bounded input, typed responses and stable error codes.

| Endpoint | Method | Purpose |
|---|---|---|
| `/api/transaction` | GET | Existing; unchanged fields, additive fields |
| `/api/transaction/sources` | GET | Realm identification, source provenance, verification, mismatch |
| `/api/transaction/reconstruction` | GET | Readiness + historical-state availability + decoded inputs + assumptions |
| `/api/transaction/reconstruction` | POST | Start local reproduction (loopback-only, local engine) |
| `/api/transaction/reconstruction/[id]` | GET | Reconstruction status + trace id + record |
| `/api/transaction/comparison` | GET | Historical vs local comparison for hash + trace/reconstruction |
| `/api/transaction/diagnosis` | GET | Evidence-linked findings for hash (+ optional local trace) |

Error codes: `MISSING_HASH`, `INVALID_HASH`, `TX_NOT_FOUND`,
`INVALID_NETWORK`, `RATE_LIMITED`, `RPC_UNAVAILABLE`, `QUERY_FAILED`,
`INVALID_REQUEST`, `LOCAL_ONLY`, `LOCAL_ENGINE_UNAVAILABLE`,
`RECONSTRUCTION_NOT_READY`, `RECONSTRUCTION_NOT_FOUND`, `TIMEOUT`, `INTERNAL`.

Request validation: hash normalized with existing `normalizeHash`; network with
`resolveNetwork`; IDs with strict regex; body size bounded; booleans/options
allowlisted.

Response types live in `src/types/transaction-intelligence.ts` (new), with
`evidence` and `provenance` unions shared by routes and UI.

## 12. Security boundaries

- Local execution only on loopback, gated with the existing `localOnlyGuard`.
- No new network listeners. Reconstruction uses the same stdin/stdout child
  model as `debug-daemon`; child is killed on server exit.
- No private keys, no signing, no broadcasting. RPC is read-only.
- Source reads limited to configured roots and proven realm files; path
  traversal rejected; symlinks skipped; 512 KiB cap.
- VM execution bounds: max steps, optional gas limit, wall-clock timeout, max
  sessions, max args/source sizes; oversized transactions rejected.
- No arbitrary file write; trace output only under the configured trace dir.
- Session/reconstruction tokens are random, compared in constant time, never
  logged or returned in errors.
- Hosted build shows `LOCAL_ENGINE_UNAVAILABLE`; RPC-only features continue.
- Existing Phase 3/4 security controls and tests remain.

## 13. Implementation plan

Each subphase is independently verifiable and reported before the next.

### 5A — Transaction Foundation
- Harden and extend `tx-decoder.ts` (keep file bodies bounded, complete args,
  memo, signature count, decode flags) and `queries.ts` (`vm/qfile`,
  `vm/qfuncs`, `vm/qstorage`, height option on realm checks).
- Extend `buildGnoTransaction` with evidence tags, signer details, block hash,
  historical-state availability summary, decode limits.
- API schema/validation/tests; fixtures for success, failure, malformed,
  partial decode, missing tx, timeout.
- No UI redesign yet beyond additive fields.

### 5B — Source Intelligence
- New `src/lib/gno/source-intelligence.ts`: realm identification, `vm/qfile`
  fetch at height/tip, local lookup via existing roots, SHA-256 compare,
  provenance/verification status, mismatch detection.
- Extend manifest writer (`gnolens/vm/manifest.go`) to include source file
  digests (additive; old manifests load).
- `/api/transaction/sources` + tests; TypeScript unit tests for every status.
- Source UI panel foundation.

### 5C — Reconstruction Engine
- Extend `gnolens/vm` with call mode (caller, receiver, target function,
  args, coins, height/time, crossing check, typed arg conversion) using the
  real GnoVM; keep default mode unchanged.
- Add `gnolens reconstruct` stdio command + reconstruction record writer;
  add local bridge in `src/lib/debug/` or new `src/lib/reconstruct/` with the
  same loopback/stdio/token model.
- Readiness engine in TypeScript (metadata only, no execution) and tests.
- `/api/transaction/reconstruction` GET/POST/status + tests.
- Go tests: ready run, missing source, missing args, crossing mismatch, panic,
  out-of-gas, step/time limits, concurrency/cleanup, default mode regression.

### 5D — Historical Evidence and Comparison
- Historical availability checks via real height queries with bounded retries.
- Evidence normalization module; comparison engine + tests for every
  classification.
- `/api/transaction/comparison` + tests covering exact/partial/different/
  unavailable/not-comparable and gas rules.
- Comparison UI panel.

### 5E — Diagnosis and Workspace Integration
- Diagnosis engine built from on-chain evidence, source status and local
  reconstruction/comparison; findings with evidence/confidence/next step.
- `/api/transaction/diagnosis` + tests.
- Transaction workspace UI with all sections; trace/debug integration; links;
  badges; responsive and accessible; loading/error/empty states.
- Browser tests and screenshots.

### 5F — Final Hardening
- Security review of new endpoints and runner; concurrency/temp cleanup tests.
- Performance bounds; regression of Phase 3/4 suites.
- Full verification gate (gofmt, go vet, go test, go test -race, tsc, vitest,
  lint, build), production browser verification and screenshots.
- Documentation updates (`docs/PHASE-5.md`, `docs/TRACE-FORMAT.md`,
  `docs/ARCHITECTURE.md`, README as needed).
- One independent Phase 5 commit; push only after all checks pass.

## 14. Testing and acceptance criteria

Go tests:
- Default `vm.Run` output unchanged (regression).
- Call-mode reconstruction of a realm function with args, caller, coins.
- Rejection paths: non-crossing function, wrong arity/type, missing source,
  missing dependency, step limit, gas limit (metered), timeout.
- Panic/error capture and state diff; reconstruction record correctness.
- Trace manifest remains valid; old traces still load.
- Concurrency and cleanup of sessions/reconstructions.

TypeScript tests:
- Decoder: `m_call`, `m_addpkg` with file bodies, `m_run`, `m_send`, unknown,
  malformed/partial.
- Source intelligence: all provenance/verification statuses, mismatch,
  unavailable, path safety.
- Readiness: every status.
- Comparison: every dimension and classification; gas never `exact`.
- Diagnosis: evidence required, confidence mapping, no unsupported claim.
- API routes: validation, error codes, rate limit, local-only guard,
  unavailable engine.

Integration with realistic fixtures:
- Successful on-chain tx, failed tx, malformed tx, missing source, source
  mismatch, missing historical state, failed local reproduction, successful
  local reproduction against a local realm fixture.

Browser:
- Enter hash -> overview -> messages -> source -> reconstruction -> run ->
  comparison -> diagnosis -> trace/debug navigation.
- Loading, error, unavailable, not-ready, local-only disabled states.
- Mobile layout, no horizontal overflow, accessible names, no console errors.

Acceptance:
1. On-chain data comes from real RPC calls; unavailable fields are explicit.
2. Source shows provenance and verification; verification requires digest
   evidence, never path match alone.
3. Local reproduction uses the real GnoVM and is labelled LOCAL REPRODUCTION.
4. Historical replay is never claimed; missing state is explained truthfully.
5. Comparison never claims exactness without matching evidence; gas is never
   compared as equal.
6. Every finding links to evidence; no unverified claim as root cause.
7. Phase 3 and Phase 4 functionality and tests still pass.
8. Full gate passes; screenshots from a production build exist; one Phase 5
   commit is created and pushed after verification.

## 15. Risks and mitigations

| Risk | Mitigation |
|---|---|
| Local call emulation diverges from chain (`keeper.Call` details) | Replicate its exact steps from v1.8.1; test against real fixtures; label local results; list assumptions; never claim historical equality |
| Exact pre-state unavailable | Availability assessment; show evidence separately; never call it replay; explicit assumptions |
| Node prunes historical height | Detect failed height queries; fall back to tip with `verified-current`; report unavailable clearly |
| `vm/qfile` response size or node caps | Bound size; reject/truncate only with explicit notice; never verify a file from partial bytes |
| Gas comparison misleading | Keep chain and local gas separate; require meter; classify partial; state overhead reasons |
| Running arbitrary guest code | Loopback only, stdio child, strict bounds (steps, gas, time, size, sessions), temp/trace dir confinement |
| Decoder gaps for addpkg/run file bodies | Preserve bounded bodies; partial flag; readiness blocks when incomplete |
| Hosted build has no Go engine | Explicit `LOCAL_ENGINE_UNAVAILABLE`; RPC features remain |
| Source mismatch false positive (line endings/path) | Compare exact bytes from `vm/qfile` only; if encoding differs, show hashes and mark mismatch without guessing |
| Trace format break | Additive files/fields only; old readers unchanged; document in TRACE-FORMAT |
| Existing transaction page regressions | Additive fields only; keep current fields and tests; run full suite |

## 16. Non-goals

- No historical replay claim without a full historical store (not available).
- No full VM store export from RPC (not possible).
- No tx search or subscriptions (not available on standard nodes).
- No fake interpreter or approximate execution engine.
- No mainnet writes, deployments, GNOT spending, or private-key handling.
- No Phase 6 features.
- No breaking API or trace-format changes.

## 17. Design acceptance detail

This section is the exact reference for review. It expands sections 1–14.

### 17.1 Exact RPC methods, request parameters and response fields

JSON-RPC 2.0, HTTP POST to `network.rpcUrl`. All calls are read-only.

| RPC method | Params | Response fields used |
|---|---|---|
| `status` | `{}` | `result.node_info.network`, `result.node_info.moniker`, `result.node_info.other.tx_index`, `result.sync_info.latest_block_height`, `result.sync_info.latest_block_time`, `result.sync_info.catching_up` |
| `tx` | `{ "hash": "<base64>" }` | `result.hash`, `result.height`, `result.index` (number), `result.tx` (base64 Amino bytes), `result.tx_result.GasWanted`, `result.tx_result.GasUsed`, `result.tx_result.ResponseBase.Error` (`{ "@type": string, ... }` or null), `.Data`, `.Events` (array), `.Log` (string), `.Info` |
| `block` | `{ "height": "<int>" }` | `result.block.header.time`, `.chain_id`, `.proposer_address`, `result.block.data.txs` (array of base64 strings), `result.block_meta.block_id.hash` |
| `block_results` | `{ "height": "<int>" }` | `result.results.deliver_tx[]` — each entry has the same `ResponseBase`/`GasWanted`/`GasUsed` shape as `tx_result` |
| `abci_query` | `{ "path": string, "data": "<base64 utf8, optional>", "height": "<int, optional>", "prove": false }` | `result.response.ResponseBase.Data` (base64 bytes), `.Log`, `.Error`; `result.response.Height`; `result.response.Key`, `.Value` |

`abci_query` returns HTTP 200 for both success and failure. A query failure lives at
`result.response.ResponseBase.Error`. RealmLens maps it to `QUERY_FAILED` with the
log text as detail.

Query paths used by Phase 5 (all read-only, all through `abci_query`):

| `path` | `data` | Meaning |
|---|---|---|
| `vm/qfile` | `<pkgpath>` | Newline-separated file names of the package (from chain state) |
| `vm/qfile` | `<pkgpath>/<file.gno>` | Exact file bytes (base64 in `Data`) |
| `vm/qpkg_json` | `<pkgpath>` | JSON with `names` (named package variables) |
| `vm/qfuncs` | `<pkgpath>` | Exported function signatures (text) |
| `vm/qrender` | `<pkgpath>:` | Rendered Markdown (executes realm code read-only) |
| `vm/qstorage` | `<pkgpath>` | `storage: <N>, deposit: <N>` text |
| `vm/qpkgmeta_json` | `<pkgpath>` | Package status/metadata JSON |
| `bank/balances/<addr>` | none | JSON coins or plain coin string |
| `auth/accounts/<addr>` | none | JSON account number and sequence |

Height behavior (verified in `tm2/pkg/sdk/baseapp.go` and `gno.land/pkg/sdk/vm/keeper.go`):
- `abci_query` with `height` reads the committed store at that height when the node
  keeps that version. A pruned height returns an error; RealmLens reports it as
  unavailable and never retries silently at a different height.
- `height = 0` or omitted reads the latest state.
- `vm/qfile` at a height returns the source stored in chain state at that height
  (calls to `v1.8.1/gno.land/pkg/sdk/vm/keeper.go:2060`).
- Not available: full VM store export, transaction search, subscriptions, VM call
  stack, opcodes, local variables, per-call state snapshots.

### 17.2 Exact GnoVM functions and additive changes for `m_call`

Existing functions used by `gnolens/vm/run.go`:
- `test.TestStore(gnoenv.RootDir(), io.Discard, nil)` → store.
- `test.Machine(store, writer, pkgPath, false, gasMeter)` → `*gno.Machine`.
- `gno.ReadMemPackage(dir, pkgPath, gno.MPUserProd)` → `*std.MemPackage`.
- `m.RunMemPackage(mpkg, true)` → load package and run init.
- `m.RunMainMaybeCrossing()` / `m.RunMain()` → run `main`.
- `m.Debugger.Enable(tracer, tracer, sourceResolver)` → real per-op hook.
- `gno.NewMachineWithOptions`, `m.Eval(expr)`, `m.MustParseExpr`.

Additive fields on `vm.Options` (zero values keep current behavior exactly):
```go
Mode           string        // "" or "main" (current), "call", "addpkg"
CallFunc       string        // target function for call mode
CallArgs       []string      // decoded string arguments
Caller         string        // bech32 signer from decoded message
CallCoins      string        // attached coins, e.g. "10ugnot"
BlockHeight    int64         // 0 means test default
BlockTimestamp int64         // 0 means test default
Timeout        time.Duration // wall-clock limit for the run
```

New internal function `runCall(m, pkgPath, opts)` in `gnolens/vm` implements the
same steps as `VMKeeper.Call` (`gno.land/pkg/sdk/vm/keeper.go:1341`):
1. Read the package value: `pv := store.GetPackage(pkgPath, false)`.
2. Read the function type: `pn := store.GetBlockNode(gno.PackageNodeLocation(pkgPath)).(*gno.PackageNode)`;
   `ft := pn.GetStaticTypeOf(store, gno.Name(opts.CallFunc)).(*gno.FuncType)`.
   Reject with `incompatible-execution-context` if missing or not a `*gno.FuncType`.
3. Check crossing: `len(ft.Params) > 0 && ft.Params[0].Type.String() == ".uverse.realm"`.
   Reject non-crossing functions with the same message the chain uses.
4. Check arity and convert args (see 17.3). Reject with `missing-arguments` or
   `incompatible-execution-context` with the exact reason.
5. Build the synthetic call exactly as the keeper does:
   - `mpn := gno.NewPackageNode("main", "", nil)`;
   - `mpn.Define("pkg", gno.TypedValue{T: &gno.PackageType{}, V: pv})`;
   - `mpv := mpn.NewPackage(m.Alloc)`;
   - expression string: `pkg.<Fn>(cross)` or `pkg.<Fn>(cross,arg0,arg1,...)`;
   - `xn := m.MustParseExpr(expr)`; `cx := xn.(*gno.CallExpr)`;
   - replace `cx.Args[0]` with `gno.Nx(".origin")`;
   - set each `cx.Args[i+1]` to `&gno.ConstExpr{TypedValue: converted}`;
   - `m.SetActivePackage(mpv)`; then `m.Eval(xn)` inside the recover wrapper.
6. Capture panic/error, state diff, call records, ops, run meta via the existing
   tracer. Existing `Mode == ""` path is untouched.

`Mode == "addpkg"`: run `m.RunMemPackage(decodedMpkg, true)` with the decoded
package files from the transaction. `Mode == "run"`: same, then `m.RunMain()`.
No function call expression is built for these modes.

### 17.3 Transaction argument conversion to typed Gno values

Converted with the exact rules of `convertArgToGno`
(`gno.land/pkg/sdk/vm/convert.go:43`, v1.8.1). A local copy is ported into
`gnolens/vm/convert.go` with tests, because the Gno function is unexported.

| Declared parameter type | Accepted string form |
|---|---|
| `bool` | exactly `true` or `false` |
| `string` | as-is |
| `int`, `int8`, `int16`, `int32`, `int64` | base-10 signed integer in canonical form (`007` and `+1` rejected) |
| `uint`, `uint8`, `uint16`, `uint32`, `uint64` | base-10 unsigned integer in canonical form |
| `float32`, `float64` | finite decimal number, no leading `+`, max 1024 bytes, NaN/Inf rejected |
| `[N]byte` | standard base64 with exact encoded length for `N` bytes |
| `[]byte` | standard base64 |
| any other type | rejected with `argument-type-unsupported`; no guess |

The first parameter `cur realm` is not a decoded argument; it is supplied by the
`.origin` sentinel. Argument count must match the function signature (variadic
functions accept at least `len(Params)-1`; extra args use the slice element type).
A conversion failure marks the message `incompatible-execution-context` with the
parser message, never a silent fallback.

### 17.4 Caller identity, attached coins and execution context

- Sender: `message.sender` from the decoded signed transaction. It is labelled
  `decoded-tx`. RealmLens does not verify signatures locally and does not claim to.
  On chain the keeper already verified the signer. If the sender is missing or
  invalid (not a `g1...` address), readiness is `missing-arguments`.
- Attached coins: `message.coins` decoded from the message body. Passed as the
  context send value. The local `test.Context` banker credits only the package
  address with this send. It does not model the sender's full bank balance or
  prior transfers. This is always listed in `assumptions`.
- Context fields set on the machine context:
  - `OriginCaller = sender` (bech32),
  - `OriginSend = attached coins`,
  - `OriginSendRecipient = gno.DerivePkgBech32Addr(pkgPath)`,
  - `OriginSendRecipientPath = pkgPath`,
  - `Height` and `Timestamp` from the transaction block when known, otherwise
    the test default and stated in assumptions,
  - `ChainID`/`ChainDomain` from the selected network/test default; noted as an
    assumption when it differs from decoded network metadata.
- Account sequence and signature checks are not part of local execution. No
  private keys, no signing, no broadcast. This is an execution-context assumption.

### 17.5 `vm/qfile` source verification

Algorithm:
1. Get the package file list: `abci_query` path `vm/qfile`, data = `<pkgpath>`
   (bytes of the UTF-8 path). Split the returned `Data` on `\n`, keep base names
   ending in `.gno`. Reject names with `/`, `\`, `..`, or an empty name.
2. Fetch each file: `abci_query` path `vm/qfile`, data = `<pkgpath>/<file>`.
   - First try `height = tx height` (state at the transaction's block).
   - On failure, try `height = tx height - 1` (pre-transaction state) once.
   - On failure, try tip (height omitted) once and mark results as current.
   - Record exactly which height answered; never pretend tip is historical.
3. Hash: SHA-256 over the exact decoded `Data` bytes (`createHash('sha256')` in
   TypeScript; the Go side compares the same bytes). Do not re-encode text,
   normalize newlines, or decode UTF-8 before hashing.
4. Local file: read the exact file bytes from the resolved source root, only
   for a file name that appears in the chain file list or the trace steps, and
   only inside a known source root (`resolve(sourceRoots)` containment check,
   no symlink escape). Max 512 KiB per file.
5. Compare lowercase hex digests while preserving the height each query used:
   - equal + query at tx block height → `verified-transaction-height` (post-block
     state; not proof of source active at execution time)
   - equal + query at height-1 → `verified-prior-height`
   - equal + query at tip → `verified-current`
   - unequal → `mismatch` (store both digests and sizes)
   - no local file → `chain-only` / unavailable for local reproduction
   - no chain file → `unverified` or `local-capture` (manifest only)
6. Realm-level status: any mismatch ⇒ `mismatch`; all compared files verified ⇒
   the weakest verified status (tx-height only if every file matched at tx height;
   prior-height if any file needed height-1; current if any file needed tip);
   otherwise unverified. `qfile` response larger than 512 KiB ⇒ unavailable
   (never verify partial bytes).
7. For `m_addpkg` / `m_run`, the authoritative source is the package file bytes
   inside the raw transaction. Hash those bytes the same way and compare with the
   local file; label provenance `tx-package` and status
   `verified-execution-time`. Never use status `verified-execution-time` for
   `m_call`.

Manifest: `realmlens-sources.json` entries gain an optional `sha256` map
`{ "file.gno": "<hex>" }`. Old manifests without it still load; those files
report `local-capture`, never `verified`.

### 17.6 Exact API contracts

Common rules: Node runtime, `force-dynamic`, rate limit per IP like
`/api/transaction`, error envelope `{ "error": CODE, "message": string, "detail"?: string }`.
Hash is validated with `normalizeHash`; network with `resolveNetwork` (default
`mainnet`). All new routes are read-only except the local reproduction POST.

**Existing `GET /api/transaction`** — query: `hash` (or `sig`), `network`.
Response `{ data: GnoTransaction, cached: boolean }`. Unchanged fields and error
codes. Additive optional fields only: `memo`, `signatureCount`, `evidence`
(tag per data group), `historicalState`, `sourcesSummary`,
`reconstructionReadiness`.

**`GET /api/transaction/sources`** — query: `hash`, `network`.
Response 200:
```json
{
  "hash": "<base64>", "network": "mainnet", "checkedAt": "<iso>",
  "realms": [{
    "path": "gno.land/r/demo/counter",
    "roles": ["call"],
    "existsOnChain": true, "namedValues": ["Counter"], "functions": ["Increment"],
    "source": {
      "status": "verified-execution-time|verified-transaction-height|verified-prior-height|verified-current|local-capture|unverified|mismatch|unavailable",
      "provenance": "tx-package|qfile-tx-height|qfile-prior-height|qfile-tip|trace-manifest|env-override|default-root|none",
      "checkedHeight": 123, "attemptedHeights": [123, 122],
      "files": [{
        "file": "counter.gno",
        "localSha256": "<hex|null>", "chainSha256": "<hex|null>",
        "localBytes": 1200, "chainBytes": 1200,
        "status": "verified-execution-time|verified-transaction-height|verified-prior-height|verified-current|mismatch|unverified|local-only|chain-only|unavailable",
        "localDir": "/abs/path" 
      }],
      "mismatchedFiles": [], "notes": []
    }
  }],
  "traceAvailable": false, "warnings": []
}
```
Errors: `MISSING_HASH` 400, `INVALID_HASH` 400, `TX_NOT_FOUND` 404,
`QUERY_FAILED` 503, `RPC_UNAVAILABLE` 503, `RATE_LIMITED` 429.

**`GET /api/transaction/reconstruction`** — query: `hash`, `network`.
Response 200:
```json
{
  "hash": "<base64>", "network": "mainnet",
  "messages": [{
    "messageIndex": 0,
    "kind": "call|add_package|run|send|unknown",
    "status": "reproduction-ready|missing-source|missing-arguments|missing-dependencies|missing-historical-state|incompatible-execution-context|unsupported-transaction-type|execution-failed|execution-completed",
    "reasonCode": "bank-send-unsupported|unknown-message-type|non-crossing-function|wrong-arity|argument-type-unsupported|source-not-found|dependency-not-found|package-partial-decode|node-pruned-height|multiple-messages-select-one|null",
    "reason": "human readable",
    "target": { "realmPath": "...", "functionName": "...", "args": ["1"], "sender": "g1...", "coins": [{"denom":"ugnot","amount":"0"}] },
    "canRun": true,
    "missing": ["historical-state"],
    "assumptions": ["fresh package init state", "mock bank credits only the attached send"],
    "historicalState": {
      "overall": "available|partial|unavailable|not-verifiable|available-with-additional-infrastructure",
      "checks": [{ "name": "historical-source", "requestedHeight": 122, "status": "available|unavailable", "detail": "..." }]
    }
  }],
  "defaultMessage": 0,
  "localEngine": { "available": true, "reason": null },
  "warnings": []
}
```

**`POST /api/transaction/reconstruction`** — local-only guard (`localOnlyGuard`).
Body JSON, max 16 KiB: `{ "hash": string, "network": string, "messageIndex": number, "options": { "ops": boolean, "callstates": boolean } }`.
Only allowlisted option keys; `meter` is always on with a bounded gas limit for
reconstruction. Response 202:
```json
{ "reconstructionId": "<32 hex>", "status": "queued", "traceId": "tx-<hashHex16>-m<index>" }
```
Errors: `INVALID_REQUEST` 400, `LOCAL_ONLY` 403, `LOCAL_ENGINE_UNAVAILABLE` 503,
`RECONSTRUCTION_NOT_READY` 409 (with `status`/`reasonCode`/`missing`),
`RATE_LIMITED` 429, `TX_NOT_FOUND` 404, `TIMEOUT` 504.

**`GET /api/transaction/reconstruction/[id]`** — response 200:
```json
{
  "reconstructionId": "<32 hex>",
  "status": "queued|running|completed|failed|cancelled|expired",
  "traceId": "tx-...", "traceAvailable": true,
  "record": {
    "formatVersion": 1, "source": "local-reproduction", "historicalReplay": false,
    "txHash": "<base64>", "network": "mainnet", "messageIndex": 0,
    "resultStatus": "execution-completed|execution-failed",
    "startedAt": "<iso>", "finishedAt": "<iso>", "durationMs": 12,
    "inputs": { "sender": "...", "realmPath": "...", "functionName": "...", "args": [], "coins": [], "height": 123, "timestamp": 1700000000 },
    "source": { "files": [{"file":"...","sha256":"...","provenance":"..."}], "assumptions": [] },
    "assumptions": ["fresh package init state", "mock bank"],
    "gas": { "metered": true, "gasUsed": 1234, "gasLimit": 10000000, "outOfGas": false },
    "vm": { "engine": "gnolens", "gnoVersion": "v1.8.1" },
    "limits": { "maxSteps": 100000, "timeoutMs": 10000, "hit": [] },
    "error": null
  },
  "warnings": []
}
```
Errors: `INVALID_REQUEST` 400, `RECONSTRUCTION_NOT_FOUND` 404.

**`GET /api/transaction/comparison`** — query: `hash`, `network`, optional
`traceId` or `reconstructionId`. Response 200:
```json
{
  "hash": "<base64>", "network": "mainnet",
  "traceId": "tx-...", "localAvailable": true, "localReproduction": true,
  "historicalReplay": false,
  "missingHistoricalState": ["Exact historical chain state at transaction execution is not available"],
  "items": [{
    "dimension": "inputs|source|calls|state|errors|gas",
    "result": "exact|partial|different|unavailable|not-comparable",
    "explanation": "plain-language reason for the result",
    "historical": { "source": "tx-result|decoded-tx|qfile|bank-query|null", "available": true, "value": {}, "evidence": [{"type":"on-chain","ref":"tx","detail":""}] },
    "local": { "source": "local-reproduction|trace", "available": true, "value": {}, "evidence": [{"type":"local-vm","ref":"trace:...","detail":""}] },
    "method": "sha256-compare|event-overlap|status-compare|string-compare|value-compare|not-comparable",
    "confidence": "confirmed|strong|heuristic|unverified",
    "missing": ["historical-state-pruned"],
    "notes": ["chain gas includes transaction overhead; local gas is VM-only"]
  }],
  "mismatches": [{ "dimension": "source", "detail": "counter.gno local sha256 differs from qfile at height 123" }],
  "warnings": []
}
```
Errors: `INVALID_REQUEST` 400, `TX_NOT_FOUND` 404, `RATE_LIMITED` 429.

**`GET /api/transaction/diagnosis`** — query: `hash`, `network`, optional
`traceId` or `reconstructionId`. Response 200:
```json
{
  "hash": "<base64>", "network": "mainnet", "localAvailable": true,
  "findings": [{
    "id": "tx-failed-panic",
    "category": "execution-failure|panic|missing-function|source-mismatch|missing-dependency|state-mismatch|context-mismatch|gas|reproduction-failure|decode-limit",
    "severity": "info|warning|error",
    "title": "...", "description": "...",
    "confidence": "confirmed|strong|heuristic|unverified",
    "evidence": [{ "type": "on-chain|decoded-tx|historical-source|local-source|local-vm|inferred", "ref": "tx-result|trace:0:12", "detail": "..." }],
    "file": "counter.gno", "line": 42, "operationIndex": 17,
    "nextStep": "Open the local trace at the failing line and compare the source digest."
  }],
  "limitations": ["RPC does not expose a VM call stack"],
  "warnings": []
}
```

### 17.7 Local trace entry into Phase 3 and Phase 4

Phase 3 (existing, unchanged routes):
- Reconstruction writes the normal trace files with a valid `traceId` under
  `REALMLENS_TRACE_DIR`: trace tree, `_calls.json`, `_diff.json`, `_ops.json`,
  `_run.json`, optional `_callstates.json`, `_error.json`.
- `/api/trace/<traceId>` and `/trace/<traceId>` load them with the existing
  parser. `loadTraceBundle`, `parseTraceFileName`, analysis routes and all
  Phase 3 tabs need no change.
- Reconstruction enables the gas meter by default (bounded limit) so Phase 3 gas
  analysis is real; calls and state diffs are always written so call graph and
  state inspection work.
- `_run.json` gains optional keys `source: "local-reproduction"`,
  `txHash`, `network`, `reconstructionId`. `parseRunMeta` ignores unknown keys
  today; the TS type adds these as optional and the trace page shows a
  `LOCAL REPRODUCTION` badge when present. Old traces parse identically.
- Reconstruction record is stored outside the trace-id file pattern (for
  example under `reconstructions/<id>.json`) so `loadTraceBundle` never sees a
  file it would warn about.

Phase 4 (additive only):
- New optional debug daemon method `create` accepts extra fields
  `call: { pkgPath, function, args, caller, coins, height, timestamp, sourceDir }`.
  When absent, behavior and response are identical to today.
- `create` with `call` loads the same already-resolved package directory inside
  the allowed root and runs the same VM call context; it pauses at entry of the
  target function and then uses the existing state/command/breakpoints/source/
  stop routes and token checks.
- `/api/debug/sessions` accepts the same optional `call` body fields after the
  existing validation; loopback guard unchanged.
- `/debug` accepts optional query `?reconstruction=<id>`; it preselects the
  package and prompts to start a call-context session. If the package is not in
  the allowed root or the engine is unavailable, the link is disabled with the
  reason.
- Phase 3/4 routes, response fields and error codes for existing calls do not
  change.

### 17.8 Representation of unsupported types and missing historical state

- Unsupported message types: message-level status `unsupported-transaction-type`
  with `reasonCode` in `{bank-send-unsupported, unknown-message-type}`; `canRun`
  is false; UI shows the reason and does not show a run button.
- Multi-message transactions: each message has its own readiness entry;
  `reasonCode: multiple-messages-select-one`; UI lets the user select one
  message. State from earlier messages is not reproduced and is listed in
  `assumptions`.
- Missing historical state: always present as structured `historicalState` with
  `overall` and per-check statuses. It is shown in the UI as a warning, never as
  a silent pass. A local run is still offered when inputs and source exist, with
  `assumptions` such as `fresh package init state`, `current source at tip`,
  `mock bank credits only the attached send`, `prior transactions not replayed`.
  Every local record carries `historicalReplay: false` and `source:
  "local-reproduction"`.
- Comparison items use `result: "unsupported"` or `"unavailable"` with
  `missing` and `notes`; gas is always `partial` or `unsupported`, never `exact`.

### 17.9 Tests and acceptance criteria per subphase

**5A — Transaction Foundation**
- Go: no Go change in 5A.
- TS unit (`src/lib/gno/__tests__/tx-decoder.test.ts` + fixtures): `m_call` with
  args/coins/memo; `m_addpkg` with bounded file bodies; `m_run`; `m_send`;
  unknown type; truncated body → `partial: true`; oversized body rejected.
- TS unit (`queries.test.ts`): `vm/qfile` list/file at height, tip fallback,
  pruned-height error; `vm/qfuncs`; `vm/qstorage`.
- API (`src/app/api/transaction/__tests__/route.test.ts`): unchanged response
  fields present; new additive fields; malformed hash 400; not found 404;
  timeout 503; partial decode warning; tx index off warning.
- Acceptance: existing transaction page and tests pass; all existing fields
  keep their names and meaning; unavailable data is labelled, never invented.

**5B — Source Intelligence**
- TS unit (`src/lib/gno/__tests__/source-intelligence.test.ts`): all six statuses;
  digest mismatch; pruned historic height → tip → `verified-current`; missing
  local file; path traversal and symlink rejection; 512 KiB cap; `m_addpkg`
  source from tx bytes.
- Go: `vm/manifest_test.go` source digest written; old manifest loads.
- API (`src/app/api/transaction/sources/__tests__/route.test.ts`): request
  validation; provenance and mismatch output; query failure 503; rate limit.
- Acceptance: verification requires SHA-256 equality; path match alone never
  yields `verified`; old `realmlens-sources.json` loads.

**5C — Reconstruction Engine**
- Go (`vm/call_test.go`): happy path with args of each supported type; caller
  and send visible in context; state diff; panic capture; non-crossing function
  rejected; wrong arity; wrong type; missing source; missing dependency;
  step limit; gas limit out-of-gas; timeout; cross-realm call trace; default
  `Mode: ""` output byte-identical to baseline (regression).
- Go (`vm/convert_test.go`): every conversion rule in 17.3 including canonical
  integer forms and byte arrays.
- Go (`vm/reconstruction_test.go`): reconstruction record schema, `source:
  "local-reproduction"`, `historicalReplay: false`, assumptions, limits hit;
  manifest still valid; old traces still load.
- TS readiness (`__tests__/reconstruction-readiness.test.ts`): every readiness
  status and reason code; multi-message selection.
- API (`/api/transaction/reconstruction` tests): GET shape; POST loopback guard,
  validation, 409 not-ready, 202 accepted, status polling, missing engine 503.
- PoC gate before UI: a Go test must prove the real GnoVM runs a decoded
  `m_call` fixture with caller/args/coins and produces a valid trace.
- Acceptance: local run uses the real GnoVM only; all results labelled local;
  no default-mode regression.

**5D — Historical Evidence and Comparison**
- TS unit (`__tests__/comparison.test.ts`): exact inputs; exact source digest;
  source `different`; error exact/partial/different; events vs calls `partial`;
  state only same-named values; gas `partial` with meter and `not-comparable`
  without; missing historical state; pruned height; unsupported transaction kind;
  old traces without reconstruction inputs.
- API (`/api/transaction/comparison` tests): typed items, mismatches, missing
  reasons, 400/404/503.
- Integration fixtures: successful tx, failed tx, source mismatch, missing
  historical state, local reproduction success and failure.
- Acceptance: no dimension is `exact` unless both evidence values exist and the
  method is documented; gas is never `exact`.

**5E — Diagnosis and Workspace Integration**
- TS unit (`__tests__/diagnosis.test.ts`): confirmed/strong/heuristic/unverified
  mapping; every finding has evidence or is `unverified`; missing data produces
  limitations, not causes; gas heuristic; source mismatch; reproduction failure.
- API (`/api/transaction/diagnosis` tests): evidence links, file/line and
  operation index, limitations.
- Browser: hash → overview → messages → source → reconstruction → run →
  comparison → diagnosis → trace → debug; loading/error/not-ready/local-only/
  unsupported states; mobile; accessible names; no console errors.
- Phase 3/4 regression suites still pass.
- Acceptance: all sections work on a demo transaction; unsupported and missing
  states are visible; no dead controls; no fake success indicators.

**5F — Final Hardening**
- Security review: path traversal, symlink, oversized body/source, rate limit,
  local-only guard, token handling, child process cleanup, concurrent sessions.
- Performance: bounded RPC count/timeout, memory caps, trace size caps.
- Full gate: `gofmt`, `go vet`, `go test ./...`, `go test -race ./...`, `tsc`,
  `vitest`, `lint`, production `build`; production browser verification;
  screenshots.
- Acceptance: all checks pass; one independent Phase 5 commit; push only after.

### 17.10 Backward compatibility and rollback

Backward compatibility checklist:
- `GnoTransaction` and `/api/transaction`: existing fields, types, status codes
  and cache behavior unchanged; new fields optional/additive.
- Trace files: existing names and schemas unchanged. Reconstruction writes the
  same files. `_run.json` optional keys are ignored by old readers. The new
  reconstruction record does not use the `<traceId>_*.json` pattern, so the
  existing loader emits no new warnings.
- `realmlens-sources.json`: optional `sha256` map is ignored by old readers;
  old manifests still resolve.
- `vm.Options`: new fields default to zero; `Mode: ""` runs the exact old path.
- `vm/manifest.go`: existing trace manifest behavior unchanged.
- `debugger`: existing daemon methods, params, responses and error codes
  unchanged; new call fields are optional. Existing session routes and tokens
  unchanged.
- Analysis routes (`/api/analysis/*`) and Phase 3 tabs: no code change needed;
  they keep reading trace files the same way.
- Security controls: `localOnlyGuard`, rate limiter, session tokens, size and
  step caps keep working; no new listeners.

Rollback strategy:
- Implementation is additive and has no data migrations. A single Phase 5
  commit means rollback is `git revert <phase5-commit>`.
- Files written by Phase 5 (new trace files, reconstruction records, optional
  manifest digests, optional `_run.json` keys) remain readable and ignored by
  the previous build; no cleanup script is needed.
- If the call-mode engine must be disabled, the local engine reports
  `LOCAL_ENGINE_UNAVAILABLE`; the transaction page still works from RPC.
- Subphase order lets any incomplete subphase be reverted without breaking the
  earlier ones.

### 17.11 Check of proposed changes against existing behavior

Inspected current code to find accidental-change risks and resolutions:
- `parseTraverse` style issue: `parseTraceFileName` warns on unknown suffixes
  that start with `<traceId>_`. Resolution: never add a new trace file suffix;
  use `_run.json` optional keys and a separate `reconstructions/` store.
- `parseRunMeta` builds an explicit object and drops unknown keys. Resolution:
  extend it to read the new optional keys; old files without them return the
  same object as before.
- `trace-source.ts` only serves files that appear in a trace step and resolve
  inside a source root. Resolution: new source verification reuses that rule;
  no broader file access is added.
- `tx-decoder.ts` shapes are consumed by the UI and tests. Resolution: keep
  `messages[].files` with `{name,size}`; add bodies only in a new optional
  bounded field.
- `queries.ts` `getRealmInfo` is cached/used by existing UI. Resolution: add
  new query functions; do not change existing return shapes.
- `vm.Run` is the core of Phase 3 traces. Resolution: add `Mode`; a regression
  test compares default output with baseline; no tracer change needed for
  existing behavior.
- `debugger` `newSession` is used by tests and `Create`. Resolution: add a new
  constructor or optional call config; keep `Create(packageID, breakpoints)`
  signature and behavior unchanged.
- Adding source `sha256` to `realmlens-sources.json`: additive JSON field; the
  TS reader ignores unknown keys. No change to `realmlens-manifest.json`.

## 18. Remaining design issues, blockers and implementation order

### Remaining design issues (handled by the design, not blockers)
1. Exact historical state is unavailable. Handled: historical evidence shown
   separately, explicit assumptions, never called replay.
2. Local mock bank only credits the attached send. Handled: assumption shown;
   bank balance comparisons are `partial`/`unsupported`.
3. Argument conversion is a port of an unexported Gno function. Handled: pinned
   version, exact rules, unit tests; unknown types rejected.
4. Multi-message transactions are reproduced one message at a time. Handled:
   per-message readiness and assumption that earlier messages are not replayed.
5. Historical `vm/qfile` depends on node state retention. Handled: height
   attempts and `verified-current` fallback.
6. Debugger call-context session is additive work. Handled: optional daemon
   method; fallback link only for catalog packages until 5E completes.
7. `create` daemon protocol has no package-dir field today. Handled: new call
   config must resolve inside the allowed debug root; otherwise disabled with
   reason.

### Critical blockers
- None for starting 5A and 5B.
- One technical gate in 5C: the real-VM call-mode proof-of-concept test must
  pass before the UI advertises a run button. If it fails, the design reports
  `unsupported-transaction-type` honestly instead of faking execution.

### Final subphase order
1. 5A Transaction Foundation
2. 5B Source Intelligence
3. 5C Reconstruction Engine (PoC gate first)
4. 5D Historical Evidence and Comparison
5. 5E Diagnosis and Workspace Integration
6. 5F Final Hardening, full gate, screenshots, one Phase 5 commit

### Explicit acceptance criteria
1. Every on-chain value comes from a real RPC response; missing data is shown
   as unavailable with a reason.
2. Source verification uses SHA-256 comparison against `vm/qfile` or tx package
   bytes; realm path match alone is never `verified`.
3. Local reproduction runs the real GnoVM and is labelled `LOCAL REPRODUCTION`
   with `historicalReplay: false`.
4. The system never claims historical replay; missing historical state is
   reported and listed as an assumption.
5. Comparison never marks a dimension `exact` without matching evidence, and
   gas is never `exact`.
6. Every diagnosis finding links to evidence and uses the confidence rules;
   no unverified claim is a root cause.
7. Phase 3 and Phase 4 behavior, routes, trace format and tests keep working.
8. Full verification gate passes; production browser verification and
   screenshots exist; one independent Phase 5 commit is pushed after all checks.

## 18. Subphase 5E implementation notes (as built)

Scope: the approved 5E scope is transaction intelligence UI and end-to-end
integration. Diagnosis API/panel (planned in sections 10 and 11) is not part
of this subphase and remains unimplemented; it is a remaining Phase 5 item.

### Workspace
- `/transaction/[hash]` has five tabs: Overview, Messages & evidence, Source,
  Reconstruction, Comparison. Diagnosis and separate Links tabs were not added;
  trace/debug links are shown in Reconstruction, Comparison and the footer.
- Overview shows metadata, `signer verification: not verified`, decoded signers,
  evidence tags and links to gnoweb. Messages shows decoded messages, events,
  logs, balances and accounts.
- Source shows per-realm provenance, verification, checked/attempted heights,
  local/chain digests, function locations and a bounded source viewer. Raw
  filesystem paths are not rendered by the UI or returned by the new source
  file endpoint.
- Reconstruction shows per-message readiness, missing requirements, explicit
  historical-state checks, local engine availability, assumptions and the
  stored record. Only ready `m_call` messages offer the local-only run control.
- Comparison shows all six dimensions, evidence, explanation, confidence,
  missing historical state, mismatches and limits. A completed reconstruction
  is linked automatically by transaction hash.

### APIs and storage
- Added `GET /api/transaction/source-file` (hash, network, realm, file) with
  safe base-name validation, realm-membership check, bounded chain/local reads
  and no path fields in the response.
- `GET /api/transaction/reconstruction` returns readiness plus
  `latestReconstruction`; POST accepts `{hash, network, messageIndex, options}`
  and returns 202 with a queued record. `callStates` is supported; operation
  recording (`ops: true`) is rejected in call mode because the Gno debugger's
  line lookup panics on the synthetic call package.
- Records are stored under `REALMLENS_RECONSTRUCTION_DIR` (default
  `<traceDir>/reconstructions`) as `<32-hex-id>.json`; ids are random 128-bit
  lowercase hex. Status is `queued | running | completed | failed`; result is
  `pending | success | execution-failed | out-of-gas | failed`.
- Call-mode run metadata now writes optional `txHash`, `network` and
  `reconstructionId` so `/trace/[id]` links back to the transaction and
  debugger. Old traces parse unchanged.
- Comparison resolves a trace from `traceId`, `reconstructionId`, or the newest
  completed reconstruction for the transaction/network. Returned data includes
  optional `reconstructionId`.

### Debugger integration
- `/debug?reconstruction=<id>` loads the record, shows a LOCAL REPRODUCTION
  context banner and preselects the matching fixture package. The existing
  debugger session still starts at the package entry point; call arguments are
  not injected into the debug session. No debug daemon protocol or listener was
  added, and `localOnlyGuard` remains the gate for session control.

### Tests
- Added Vitest readiness and record-store suites, Go reconstruct CLI tests,
  and Playwright browser tests (`npm run test:browser`) covering the complete
  workflow at desktop and mobile widths plus unsupported, unavailable engine,
  lookup error and legacy trace states. Browser tests mock API responses; a
  separate real-RPC mainnet check exercised the backend end to end.
- Real-RPC check uses the local `abt` fixture with a declared source mismatch;
  the run succeeds and the comparison reports source `different` and gas
  `partial`. This is correct evidence behaviour, not a historical replay.
