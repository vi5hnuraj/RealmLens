# DoraHacks build text — Gnome Tavern Hackathon

Copy each block into the matching field. The mainnet lines are filled and live
on DoraHacks.

Repo: https://github.com/vi5hnuraj/RealmLens
Video: https://youtu.be/r_mnQVI9FHc

## Name of your Build

RealmLens

## Brief description (one line)

See what a Gno transaction really did: chain results, plus the real GnoVM call
tree, line by line.

## Short description (2 to 3 sentences)

RealmLens is a transaction debugger and execution inspector for Gno.land. Paste
a transaction hash to see the messages, results, events, gas and balances behind
it. Run any realm on disk to see the real GnoVM call tree, logs, panic and state
changes, then compare two runs and publish a verified report to an on-chain
registry realm.

## Full description

# RealmLens — see how a Gno transaction really runs

**Gno.land transaction debugger and execution inspector.** One MIT license.
Original code. Live on Onyx testnet and mainnet.

- Repo: https://github.com/vi5hnuraj/RealmLens
- Video (1:50, narrated): https://youtu.be/r_mnQVI9FHc
- Testnet realm: https://onyx.testnets.gno.land/r/g18es7vkw75yg7ykyfvfk7junjl8d7rzs9wp49wn/realmlens
- Mainnet realm: https://gno.land/r/g18es7vkw75yg7ykyfvfk7junjl8d7rzs9wp49wn/realmlens

## The problem

A Gno transaction gives you a hash, a result, an error string and a log line.
That is the end of the story. It does not show you which line ran, which branch
was taken, what the state was before the call, or why one call cost three times
the gas of the same call last week.

A developer then does this: read the source, guess the line, change one thing,
deploy to a testnet, send another transaction, wait, and guess again. Gno has
explorers that show results, but no source-level debugger, no per-operation
record, no state diff per call, and no machine-readable way for an AI agent to
ask "what did this call do?".

The cost is real: hours per bug, blind gas work, weak audit evidence, and
arguments that end with "it works on my machine".

## The solution

RealmLens gives two views of one question: **why did this call do that?**

**1. Chain view — for any transaction on mainnet, testnet or a local node.**
Paste a hash (base64, base64url, hex, or a gnoweb link) and read:

- the messages inside the signed transaction, decoded by type
- the result of each message, with its log lines in order
- events, gas used and gas wanted
- the balance of each address at height `h-1` and `h`
- account number and sequence
- the named values of the realm behind the call, and its rendered page

Every value is shown with the query that produced it. Nothing is invented. If a
height is pruned, the page says the before-state is missing.

**2. Source view — for code you have on disk.**
Run the package under the real GnoVM with the debugger hook enabled, then read
the facts the machine itself reports:

- the call tree, built from the live VM frames
- file and line for every step
- `println` output attached to the step that produced it
- the panic node, with the VM error text
- the frame locals as a bounded value tree: structs, maps, slices, arrays and
  pointers, with depth, child and node limits stated on the value itself
- the call record: every entry and exit, with depth, realm, caller file and
  caller line, read from the live frame stack and not from events
- a real gas meter (`-meter`, `-gas-limit`), so a metered run reports measured
  gas and a run without a meter says it is unmetered instead of showing a zero
- the realm boundary each step belongs to, so a cross-realm call is visible
- the state diff of package-level values before and after the run

No fork of the VM. No simulation. The tracer answers the VM's own `Debug()`
callback, so every file, line and frame is a measurement.

**3. Compare two runs.**
`gnolens diff` and the `/compare` page align two operation records, report the
first divergence, the fields that changed (op, location, function, stack, gas),
and the state names that moved on one side only. Alignment is an exact
longest-common-subsequence over opcodes up to 120 million cells, a bounded
window above that, and a whole-sequence digest above 300,000 steps. The report
names the strategy, so a digest result is never read as a row diff. Counts are
checked against hand-computed ground truth: one insertion, one deletion,
multiple edits, reorder, repeats, 100k steps and both fallbacks.

**4. Prove a run.**
Each run writes a SHA-256 manifest of its files. A changed or damaged file is
reported, never repaired. A published report can be checked again later.

**5. Publish what you found.**
`gno/realmlens` is a Gno realm. It stores debug reports: realm path, function,
gas, size, error signature and note. It also detects a duplicate error signature
so the same failure is not filed twice.

## How it works

```
Browser ──► Next.js API ──► Gno RPC: tx, block, block_results, abci_query
              │
              ├── std.Tx decoder (Amino)  → messages, fee, signers
              ├── log and event parser    → per-message lines, events
              ├── state queries           → balances, account, realm values
              └── builder                 → one GnoTransaction model → UI

.gno source ──► Gno parser ──► source index (file, function, line spans)
package run ──► GnoVM Machine ──► Debug() hook ──► tracer ──► trace files
                                                             │  tree
                                                             │  op record
                                                             │  state diff
                                                             │  SHA-256 manifest
                                        /trace/<id>, /compare, gnolens diff, MCP
```

## How it boots on Gno

- **The VM runs for real.** `gnolens/` is a Go module that imports
  `github.com/gnolang/gno` v1.8.1. It compiles the package with the real Gno
  parser, runs it in a real `gnovm/pkg/gnolang` Machine, and records what the
  machine reports at each pause.
- **The chain is read, not trusted.** The app talks to a node over the public
  RPC only: `tx`, `block`, `block_results`, `abci_query` (`vm/qfuncs`,
  `vm/qrender`, `vm/qeval`, `auth/account`, `bank/balances`).
- **The on-chain part is a Gno realm.** `gno/realmlens` is written in Gno and
  deployed with `gnokey`. It exposes `Publish`, `Count`, `GetReport`, `All`,
  `Latest`, `HasSignature` and `Render`. Size and count caps limit spam. It is
  live on Onyx testnet and holds one published report.
- **It runs anywhere.** `gnodev`, a local node, Onyx testnet and mainnet all
  work through the same read path.

## Key features

| Feature | What it gives you |
| --- | --- |
| Hash lookup | base64, base64url, hex, or gnoweb link |
| Message decode | `/vm.m_call`, `/vm.m_addpkg`, `/vm.m_run`, `/bank.MsgSend` |
| Per-message detail | success or error, log lines, events, gas used and wanted |
| Balance diff | `h-1` against `h`, per address, with a missing-state notice |
| Realm inspection | named values, functions, render output, `/realm/<path>` page |
| VM trace | call tree, line per step, logs, panic, frame locals, realm badges |
| Operation record | opcode, line, function, stack depth, gas sample per operation |
| State diff | package-level values before and after, across realms |
| Trace compare | first divergence, changed fields, one-sided state, digest fallback |
| Integrity | SHA-256 manifest per run, mismatch shown as a warning |
| AI access | MCP server with 13 read-only tools |
| Registry realm | on-chain reports, duplicate detection, Markdown `Render` |

## Use cases

1. **A failed mainnet call.** Paste the hash. Read the exact message that failed
   and its log. Reproduce the package locally and step to the line.
2. **A gas jump.** Run the same realm twice with different input, compare the
   opcode records, and see where the extra operations come from.
3. **A cross-realm bug.** Follow the call into the second realm and read that
   realm's state change, not just the caller's.
4. **Audit evidence.** Capture a run, publish the report on-chain, and give the
   reviewer the manifest so they can re-run and diff it.
5. **AI agent debugging.** An agent calls `inspect_transaction`,
   `get_execution_trace`, `inspect_state_changes` and `compare_traces`, then
   answers with a file and a line instead of a guess.
6. **Teaching and workshops.** A visible call tree, stack depth and state diff
   make the VM understandable in one screen.

## Why this is different

- Gno's public tooling shows results and state; it does not show execution.
  RealmLens records execution from the VM's own hook.
- Other chains have mature trace tools. Those tools cannot read the GnoVM, its
  realm model, or a Gno store.
- Nothing in the app is synthetic. A missing gas meter reads "unmetered". A
  missing stack is reported as missing. A model-written hint is labelled
  inference and falls back to rules.
- It is original code under one MIT license, built for this hackathon.

## Try it in 60 seconds

```bash
git clone https://github.com/vi5hnuraj/RealmLens.git
cd RealmLens && npm ci
npm run dev            # http://127.0.0.1:3000
```

Paste any mainnet or Onyx transaction hash. For the source view:

```bash
cd gnolens
go run ./cmd/gnolens -pkg ./testdata/rlmain \
  -pkgpath gno.land/r/demo/rlmain \
  -dep gno.land/r/demo/rlbank=./testdata/rlbank \
  -ops -tx demomain -out /tmp/rl-traces
```

Open `/trace/demomain`. Then open `/compare` and put two ids side by side.

## Tech stack

- Next.js 16, React 19, TypeScript 5, Tailwind CSS 4
- Go 1.25 module on `github.com/gnolang/gno` v1.8.1
- Gno realm (GnoScript), `gnokey`, `deploy.sh`
- MCP server over stdio (Node.js 20 or later)
- Vitest, ESLint, `tsc`, `gofmt`, `go vet`, `gno test`

## Test results

| Check | Result |
| --- | --- |
| Frontend tests (2026-12-16) | 120 pass, 8 skipped |
| Go tests (2026-12-16) | 48 pass |
| Realm tests (2026-12-16) | 9 pass |
| Types, lint, format | `tsc`, ESLint, `gofmt`, `go vet` clean |
| Build | `npm run build` pass |
| Live checks | pages and API tested against `rpc.gno.land` |

## Hackathon requirements

| Requirement | Status |
| --- | --- |
| Public repository | https://github.com/vi5hnuraj/RealmLens |
| Demo video | https://youtu.be/r_mnQVI9FHc (1:50, narrated) |
| Genuine Gno component | registry realm, live on Onyx testnet |
| README with usage | `README.md`, `docs/` |
| Testnet deployment | live, `Count()` = 1 |
| Mainnet deployment | https://gno.land/r/g18es7vkw75yg7ykyfvfk7junjl8d7rzs9wp49wn/realmlens (live, GPAS pass) |
| Mainnet package path | `gno.land/r/g18es7vkw75yg7ykyfvfk7junjl8d7rzs9wp49wn/realmlens` |
| Name without "Gno" prefix | RealmLens |
| License | MIT |

## Honest limits

- A standard node prints per-message results, not a VM stack. The local source
  view records every function entry and exit from the live frame stack. The
  chain view never draws a stack the node did not send.
- Gas is metered only with `-meter`, which installs the chain gas meter. Without
  it the run is labelled unmetered, never shown as zero cost.
- Comparison is exact to about 10,900 operations per side and windowed to
  300,000. Above that only a whole-run digest is compared.
- Frame locals expand structs, slices, maps and pointers up to set limits.
  Interface values and stored references stay unexpanded.
- The registry realm stores summaries and an optional trace reference with a
  SHA-256 digest. The trace file stays on the machine that ran it.
