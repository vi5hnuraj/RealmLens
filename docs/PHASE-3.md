# Phase 3 — Advanced execution intelligence UI

Phase 3 adds a trace workspace and an upgraded comparison page on top of the
existing Go analysis engine and Phase 2 `/api/analysis/*` routes. The UI never
recomputes gas, comparisons, security findings or diagnoses in TypeScript. It
calls the Go engine, filters and sorts the returned rows, and shows the engine's
evidence.

No mainnet state was changed and nothing was deployed in this phase.

## 1. Navigation and screens

The trace page at `/trace/<id>` keeps its existing sections and adds tabs
controlled by `?tab=`:

| Tab | What it shows | Data source |
| --- | --- | --- |
| Overview | Trace summary, metering, integrity, warnings, quick links, source focus | `/api/trace/<id>` |
| Execution | Existing trace tree, call record, VM operation steps, failure variable dump | `/api/trace/<id>` |
| Gas Profiler | Flame graph, function/realm tables, hot operations, source viewer, comparable gas report | `/api/analysis/gas` |
| State Inspector | Call-boundary state groups, fallback diff, filters, source viewer, JSON export, nested failure values | `/api/analysis/state` |
| Call Graph | Existing realm graph, invocation counts, call record | `/api/trace/<id>` |
| Comparison | Pick another run and open `/compare?a=<id>&b=<other>` | `/api/traces` |
| Security | Separate confirmed trace observations and heuristic static patterns | `/api/analysis/security` |
| Diagnosis | Failure type, panic text, observations, grouped evidence, gas hotspots, recommended fixes with basis | `/api/analysis/diagnosis` and `/api/analysis/suggest-fix` |

`/compare` now runs four Go reports for a pair: operations
(`/api/trace-compare`), function calls, state diffs and gas. It keeps the old
operation table and adds calls, state deltas, gas delta summary, section links
and a first-difference jump. Sections load independently, so a missing
operation record on one side does not hide the call, state or gas reports.

### Gas Profiler

- Flame graph: realm blocks and function blocks sized by the measured share from
  the Go report. Clicking a block filters or opens the function/realm detail.
- Function table: sortable by function, realm, file, gas, share and operations;
  searchable; realm filter; source opens in an inline `CodeViewer`.
- Realm table and expensive-operation table, each clickable to a recorded
  source file and line or an "Open in Execution" link.
- Gas comparison: pick another trace. Delta totals, realm deltas and function
  deltas appear only when both Go reports are metered. If either side is
  unmetered, the page says it is not comparable and shows no deltas.
- Old traces with no `realm` field on operations show `(unknown realm)`.

The flame graph uses measured function totals from the Go report. A function
row aggregates every call of that function in the run; the call graph and
Execution tabs show the call hierarchy. The engine does not record a per-call
gas split, so the UI does not invent one.

### State Inspector

- With `-callstates` snapshots: groups by call event with sequence, event,
  function, realm, depth and changes (before, after, kind, realm, name, source).
  Each change links to the source location recorded at the call boundary.
- Without snapshots: an explicit explanation that the trace needs
  `gnolens -callstates`, then the package-level diff fallback with no invented
  call or function attribution.
- Search by name/value/function, filter by change kind and realm, collapse
  groups, export the report as JSON.
- Frame values at failure (nested structs, maps, slices, arrays, pointers) use
  the existing bounded `ValueTree` on the recorded error dump.

### Advanced comparison

- Summary cards for operation rows, function calls, state values and gas delta.
- Operations: existing row table with "show only differences", row-kind filter,
  "jump to first difference", windowed and digest-only explanations. A pair
  with an exact comparison unavailable says why.
- Calls: aligned function entries with counts, strategy (`exact`, `windowed`,
  `too-large`), "show matching calls", kind filter, search, depth indentation,
  changed fields and source links for each side. Matched calls are hidden by
  default and can be expanded.
- State: per-realm deltas with A and B before/after values.
- Gas: total and attributed deltas, realm and function delta tables for metered
  pairs; explicit "not comparable" state otherwise.

### Security dashboard

`confirmed` and `heuristic` findings are shown in separate sections. The page
shows rule, title, severity and confidence exactly as recorded by Go, the
message, evidence (realm, function, file:line, call sequence when present), a
source viewer, and a generic investigation prompt per rule. The prompt is
labelled as guidance, not a finding. The page states that confirmed means
observed in the recorded run, not a vulnerability verdict.

### Diagnosis panel

The panel loads diagnosis and suggestions together. It shows:

- failure type, panic text, summary and deterministic observations;
- a legend separating observed facts, analysis results, heuristic warnings and
  unverified recommendations;
- evidence grouped as observed facts, heuristic warnings and analysis
  metadata, with operation index, sequence, function, realm, source line, gas
  measurement, state change and source viewer;
- metered gas hotspots from the diagnosis, or a clear no-meter statement;
- suggestions with the Go label `recommendation, not a verified fix` and every
  basis evidence item linked to its source when one is recorded.

The panel states that no model is called. Missing values are shown as missing.

## 2. Hosted analysis architecture

Local development and a local production server run the Go engine through
`GNOLENS_BIN`, then `gnolens` on `PATH`, then `go run ./cmd/gnolens`. The engine
only reads recorded trace files; it never executes user-supplied code.

A hosted build (for example Vercel) has no Go toolchain, so the analysis routes
return `503 engine-missing` with a hosted message. The UI does not pretend
analysis worked: every analysis tab shows an "Analysis engine unavailable"
panel with the reason and local run steps. Overview, Execution, Call Graph and
existing trace pages still work because they only read trace JSON. This was
verified in Chrome against a server with a missing engine binary.

If a separate analysis service is deployed later, it needs: a container or
runtime that has the built `gnolens` binary; HTTPS with authentication for the
service; per-request rate limits and timeouts; a health endpoint; a bounded
trace-transfer mechanism (trace ids or uploaded files with size limits); and
the same input validation as the routes. It must keep the default local debug
control on `127.0.0.1`. This separate service is not implemented in Phase 3.

`/api/health` remains the health endpoint for the web app. Request validation,
path-traversal checks, rate limiting and 64 MiB engine output limit are the
same as Phase 2; the UI only calls the same-origin API.

## 3. Implementation files

- `src/types/analysis.ts`: response types for the seven analysis routes.
- `src/lib/analysis/report.ts`: pure formatting, filtering, sorting, gas
  comparison and evidence grouping helpers. No analysis calculation is copied
  from Go.
- `src/lib/analysis/__tests__/report.test.ts`: 13 unit tests for those helpers.
- `src/components/analysis/shared.tsx`: panels, badges, metrics, loading,
  empty, error/unavailable, notes, JSON export.
- `src/components/analysis/gas-profiler.tsx`: gas profiler and gas comparison.
- `src/components/analysis/state-inspector.tsx`: state groups and fallback.
- `src/components/analysis/security-dashboard.tsx`: security findings.
- `src/components/analysis/diagnosis-panel.tsx`: diagnosis, evidence and fixes.
- `src/components/analysis/trace-compare-panel.tsx`: comparison entry in trace.
- `src/app/trace/[hash]/page.tsx`: tabbed trace workspace, old sections kept.
- `src/app/compare/page.tsx`: upgraded comparison workbench.
- `src/types/compare.ts`: added optional `strategy` from the Go report.
- `src/app/page.tsx`: added an accessible name to the existing transaction hash
  input (found by the browser accessibility check).
- `next.config.ts`: added `/api/analysis/**` to trace file tracing includes.
- `realmlens-traces/`: added two local metered fixtures, `rlnew` (cross-realm,
  new `realm` field, `-callstates`) and `statemeter` (`-callstates`). Existing
  demo traces are unchanged; the manifest and source manifest gained entries.

## 4. Verification results

### Commands

| Check | Result |
| --- | --- |
| `gofmt -l .` | no output |
| `go vet ./...` | clean |
| `go test ./...` | 117 pass (trace 25, vm 23, analysis 56, cmd/gnolens 13) |
| `npx tsc --noEmit` | pass |
| `npx vitest run` | 150 pass, 8 skipped (18 files: 17 passed, 1 skipped) |
| `npm run lint` | clean |
| `npm run build` | pass |

### Chrome browser audit (2026-12-17)

Built app served on `127.0.0.1` with `GNOLENS_BIN` pointing at the built
`gnolens` binary and `REALMLENS_TRACE_DIR=realmlens-traces`. Chrome headless
was driven over the DevTools Protocol. Each audit checked expected content,
page horizontal overflow (`scrollWidth <= innerWidth`), accessible names for
buttons and form fields, and browser console/page errors.

The main run covered 27 page states, including:

- overview, execution, call graph, comparison tab and source-focus link;
- gas on metered `rlnew`, old `xrealm` (no realm field), unmetered
  `xunmetered`, clicking a function, a hotspot and comparing with `statemeter`;
- state with snapshots (`statemeter`), fallback without snapshots (`statedemo`),
  nested failure values (`xvalues`), search filter and source viewer;
- security on `xrealm` with source viewer;
- diagnosis on old panic trace `demoerr` and metered `rlnew` with suggestions;
- comparison pairs: `rlnew` vs `statemeter` (changed), `xrealm` vs `rlnew`
  (identical operations, gas delta 0), `bigloop` vs `rlnew` (large operation
  record, row cap and unmetered gas), `demoerr` vs `statemeter` (missing
  operations on one side, other sections still render);
- desktop (`1440x1000`) and mobile (`390x844`) layouts for gas, state,
  security, diagnosis, comparison and overview;
- existing routes `/`, `/compare` blank, unknown trace, `/api/health`,
  `/api/traces` and `/api/trace/rlnew`.

A second run used synthetic temporary traces in `/tmp` (not committed) to check
a 11,000-operation pair (`strategy: "windowed"`) and a 300,001-operation pair
(`digestOnly: true`, "digest-only comparison" panel). It also served the app
with `GNOLENS_BIN=/nonexistent/gnolens` to check the explicit unavailable state
on gas, diagnosis and security while overview and execution still worked.

Result: 34 audits passed, 0 horizontal overflow at desktop and mobile widths,
0 unnamed buttons or fields, 0 console exceptions or page errors. The deliberate
404 (missing operations) and 503 (missing engine) requests produce the
browser's own failed-resource console line; those two checks ignore only that
expected network line and still fail on any application error. No other
console errors occurred.

Keyboard and accessibility: tabs are real links with `aria-current`, controls
are native buttons/selects/inputs with labels or `aria-label`, collapsible
sections use `aria-expanded`, selected flame blocks use `aria-pressed`, focus
styles use visible outlines, tables have headers, and no keyboard trap or
positive tabindex was added.

### API latency (local production server, prebuilt `gnolens` binary)

Median of three requests:

| Route | Median | Bytes |
| --- | --- | --- |
| `/api/analysis/gas?traceId=rlnew&top=100` | 33 ms | 41,943 |
| `/api/analysis/gas?traceId=bigloop&top=10` | 61 ms | 622 |
| `/api/analysis/state?traceId=statemeter` | 30 ms | 2,947 |
| `/api/analysis/state?traceId=statedemo` | 29 ms | 1,261 |
| `/api/analysis/security?traceId=xrealm` | 32 ms | 3,482 |
| `/api/analysis/diagnosis?traceId=rlnew` | 31 ms | 5,745 |
| `/api/analysis/suggest-fix?traceId=rlnew` | 31 ms | 4,628 |
| `/api/analysis/compare-calls?a=rlnew&b=statemeter` | 30 ms | 4,567 |
| `/api/analysis/compare-state?a=rlnew&b=statemeter` | 31 ms | 1,376 |
| `/api/trace-compare?a=rlnew&b=statemeter` | 32 ms | 80,958 |
| `/api/trace-compare?a=bigloop&b=rlnew` | 83 ms | 290,319 |
| `/api/trace/rlnew` | 3 ms | 33,776 |

## 5. Screenshots

All screenshots are in `docs/images/phase3/`.

| File | View |
| --- | --- |
| `01-trace-overview-desktop.png` | Trace overview and tab navigation |
| `02-gas-profiler-desktop.png` | Gas profiler with flame graph and tables |
| `03-gas-profiler-selected.png` | Gas profiler with selected function, source and gas comparison |
| `04-state-inspector-desktop.png` | State inspector with call-boundary groups |
| `05-security-dashboard-desktop.png` | Security dashboard |
| `06-diagnosis-panic-desktop.png` | Diagnosis for old panic trace `demoerr` |
| `07-diagnosis-metered-desktop.png` | Diagnosis for metered `rlnew` with suggestions |
| `08-compare-desktop.png` | Comparison workbench, full page |
| `09-compare-state-section.png` | Comparison state section |
| `10-execution-desktop.png` | Existing execution tab preserved |
| `11-gas-profiler-mobile.png` | Gas profiler at 390 px |
| `12-compare-mobile.png` | Comparison at 390 px |
| `13-analysis-unavailable.png` | Hosted/missing-engine unavailable state |

![Gas profiler](images/phase3/02-gas-profiler-desktop.png)
![State inspector](images/phase3/04-state-inspector-desktop.png)
![Comparison](images/phase3/08-compare-desktop.png)
![Diagnosis](images/phase3/06-diagnosis-panic-desktop.png)

## 6. Known limitations

- Analysis tabs need a local or separately deployed Go engine. A hosted build
  without Go shows the unavailable state; it does not run analysis.
- The gas flame graph shows measured realm and function totals, not a per-call
  path split. Per-call gas is not recorded in the operation format.
- State call-boundary snapshots carry the call event's source location, not the
  exact bytecode write operation. The UI links to that recorded source line and
  shows the call-event sequence; it does not invent an operation index.
- Frame value inspection in State uses the failure dump only when the trace has
  one (`xvalues` does; a successful run has no dump).
- Security findings depend on local source availability for static rules. Old
  traces without a realm field on operations show `(unknown realm)` in gas.
- Comparison operation rows are capped by the engine (2000 rows) and the page
  shows the first 500 filtered rows. Call rows show up to 400 filtered rows.
- No historical chain state is replayed by this phase.
