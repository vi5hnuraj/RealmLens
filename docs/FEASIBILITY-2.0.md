# Deep execution engine — feasibility report and roadmap

Date: 2026-12-14. Target: Gno.land hackathon deadlines (GNOT batch Dec 16
01:00 UTC, final Dec 18 01:00 UTC).

This report checks what the Gno VM can really expose, maps each SBF debugger
concept to a Gno equivalent, records what is implemented today, and lists what
is refused because the VM cannot support it.

## 1. What the Gno VM exposes (verified in gnolang/gno v1.8.1)

| Hook | Where | What it gives |
| --- | --- | --- |
| `Machine.Debug()` | `gnovm/pkg/gnolang/machine.go` | Called before every operation. One call is one op. |
| Debugger step mode `si` | `gnovm/pkg/gnolang/debugger.go` | Pauses on every operation, not only on a new line. |
| `Machine.Ops` | `machine.go` | The pending opcode stack. The top entry is the op about to run. `Op` is a `uint8` with a generated `String()`. |
| `Machine.Values` | `machine.go` | The value stack. Gno is a stack machine, so this is the operand stack. |
| `Machine.Frames` | `frame.go` | Real call frames with function, call site, declaration site. |
| `Machine.GasMeter` | `machine.go` | Gas meter, or nil when the machine has none. |
| `Store.GetPackage` | `store.go` | Package value with `FNames` and the package block. |

Consequence: operation-level execution is obtainable without a VM fork. It is
the VM's own callback, not a re-simulation.

## 2. SBF debugger concept to Gno mapping

| SBF debugger (Solana) | Gno reality | Decision |
| --- | --- | --- |
| Opcode and register steps | The VM has opcodes, and a value stack instead of registers. | **Done.** `gnolens -ops` records opcode, line, function, stack depth, gas. Never called "register". |
| Static disassembly | Gno has no bytecode file. A package is source plus an AST, interpreted by opcodes. | **Refused as disassembly.** The honest artifact is the opcode record plus the source listing. |
| Control-flow lifting | Possible from the AST plus the recorded line sequence: blocks, loops, branches that ran. | **Planned**, not started. Needs an AST walk; the op stream alone cannot prove a branch outcome. |
| Symbolic conditions over input bytes | Gno has no SBF bytecode and no Z3 integration. Branches are concrete Go expressions. | **Refused.** A symbolic claim would be fabricated. The honest feature is concrete branch evidence: value and line at the comparison. |
| Historical replay of a chain transaction | Gno RPC gives the transaction, not the pre-state of every realm variable. Local replay works from package source and deps. | **Partly done.** Local replay exists. Remote historical replay is out of scope before Dec 18. |
| State fork and diff | Local run state is real, and the package block is readable. | **Next.** Diff of package-level values before and after a run is implementable and testable. |

## 3. Implemented in this pass

### Operation-level record (`gnolens -ops`)

- New `-ops` flag. The tracer answers the debugger with `si`, so the VM pauses
  on every operation.
- Each step stores: opcode name, source file, line, function, value-stack depth,
  gas meter reading.
- Written as `<tx>_<instruction>_<program>_ops.json` next to the trace.
- The web app parses it (`parseOpSteps`), serves it in the bundle as `opLogs`,
  and shows it in the "VM operation steps" panel on the trace page.
- Gas is labelled unmetered when the meter reads 0 for every step. A local run
  has no gas meter, so the UI says so.

Measured on `gnolens/testdata/execpanic`: 181 operations, 11 distinct opcodes
(`OpBody`, `OpEval`, `OpCall`, `OpPrecall`, `OpAssign`, `OpAdd`, `OpMul`,
`OpDefine`, `OpReturn`, `OpPopResults`, `OpBody`), max stack depth 5.

### Tests

- Go: `TestOpsModeRecordsEveryOperation` checks the file exists, has at least
  100 operations, every opcode name starts with `Op`, every step has a line,
  stack depth is never negative, the gas meter never goes backwards, `OpCall`
  and `OpAssign` are present, and the panic text is still captured.
- TypeScript: `parseTraceFileName` recognises `_ops.json`; bundle loading
  returns `opLogs`; a damaged record is skipped with a warning, never repaired.

## 4. Roadmap to the deadline

Ordered by value per hour, each item testable on the existing fixtures.

| # | Item | Effort | Risk |
| --- | --- | --- | --- |
| 1 | State diff before/after a run from the package block | 4-6 h | Medium |
| 2 | Trace-to-trace diff (`gnolens diff a b`) | 3 h | Low |
| 3 | Cross-realm call graph panel from frame realms | 3 h | Low |
| 4 | Concrete branch evidence at comparison ops | 6 h | Medium |
| 5 | Control-flow view of visited blocks | 8 h | Medium |
| 6 | Patched replay inputs (`-arg`) for main and realm calls | 8 h | High |

Items 1 to 3 fit before Dec 16 if the current tests stay green. Items 4 and 5
are stretch. Item 6 is after the deadline unless time appears.

## 5. Position against SBF debuggers

| Capability | SBF debugger | RealmLens now |
| --- | --- | --- |
| Chain | Solana | Gno.land |
| Opcode record | Yes, with registers | Yes, with stack depth and gas |
| Symbolic analysis | Yes, Z3 concolic engine | No, and not claimed |
| Historical replay of a chain tx | Yes, with a state cache service | No |
| Local replay | Yes | Yes |
| Source navigation | No, bytecode only | Yes, .gno source with the frame's line |
| Web UI | No | Yes |
| Agent tools | Skill file for CLIs | MCP server, 10 tools |
| On-chain component | None | Registry realm, live on Onyx |

RealmLens is not deeper than an SBF debugger on symbolic analysis, and will
not claim to be. It is deeper on Gno because those tools have no Gno support
at all.

## 6. Refused claims

- No register file: Gno has none.
- No static disassembly: Gno has no bytecode binary.
- No symbolic input dependency: no solver, no symbolic VM.
- No gas number for a local run without a meter.
