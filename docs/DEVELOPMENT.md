# Development guide

## Requirements

| Tool | Version | Needed for |
| --- | --- | --- |
| Node.js | 20+ | the web app and MCP server |
| Go | 1.24+ | `gnolens/` (VM tracer and CLI) |
| Gno CLI (`gno`, `gnokey`) | v1.8.1 | the realm and deployment |

## Install and run

```bash
npm ci
cp .env.example .env.local
npm run dev
```

The app starts on `http://127.0.0.1:3000`.

## Environment variables

| Variable | Required | Purpose |
| --- | --- | --- |
| `ANTHROPIC_API_KEY` | no | Model-written diagnosis |
| `OPENAI_API_KEY`, `AI_BASE_URL`, `AI_MODEL` | no | OpenAI-compatible model instead |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | no | Shared cache and rate limit |
| `GNO_RPC_URL_MAINNET`, `GNO_RPC_URL_TESTNET`, `GNO_RPC_URL_LOCAL` | no | Override RPC endpoints |
| `GNO_GNOWEB_URL_MAINNET`, `GNO_GNOWEB_URL_TESTNET` | no | Override gnoweb links |
| `REALMLENS_TRACE_DIR` | no | Trace folder (default `<cwd>/realmlens-traces`) |

`.env` and `.env.local` are ignored by Git. Never commit a key or a wallet
password.

## Run a package under the tracer

```bash
cd gnolens
go run ./cmd/gnolens -pkg ./testdata/execpanic \
  -pkgpath gno.land/r/demo/execpanic -tx demoTx
```

Flags:

| Flag | Default | Meaning |
| --- | --- | --- |
| `-pkg` | `.` | package directory |
| `-pkgpath` | derived | Gno package path |
| `-tx` | `local` | id used in trace file names |
| `-out` | `<pkg>/realmlens-traces` | output directory |
| `-dep` | none | dependency as `pkgpath=dir`, repeatable |
| `-instruction` | 0 | message index recorded in the file name |
| `-locals` | true | record scalar locals |
| `-max-steps` | 100000 | step budget |
| `-ops` | false | record every VM operation: opcode, line, function, stack depth, gas |

`gnolens diff -dir realmlens-traces <traceA> <traceB>` compares two recorded
runs: operations, locations, functions, stack depth and state changes. It reads
the files and never re-runs a package.

A run always writes a `_diff.json` when package state changed. The traced
package and every `-dep` package are covered, so a crossed realm shows its own
changes.

Cross-realm call:

```bash
go run ./cmd/gnolens -pkg ./testdata/rlmain -pkgpath gno.land/r/demo/rlmain \
  -dep gno.land/r/demo/rlbank=./testdata/rlbank -tx demomain -out /tmp/rl-traces
```

Set `REALMLENS_TRACE_DIR=/tmp/rl-traces` and open `/trace/demomain`.

### Trace source manifest

Each run writes `realmlens-sources.json` into the output folder. It maps a
package path to its absolute directory, for the traced package and every
`-dep`. The code viewer uses it, so source opens with no extra setting. Entries
merge across runs in one folder. `REALMLENS_TRACE_SOURCE_ROOTS` overrides the
manifest when you need a different root.

## Fixtures

| Fixture | Covers |
| --- | --- |
| `state` | state mutation and printed values |
| `recursion` | recursive frames |
| `execpanic` | runtime error and panic node |
| `execclean` | successful run without a state dump |
| `multipkg` | two packages in one run |
| `rlmain`, `rlbank`, `rlmath` | cross-realm call with a balance transfer |

## Test

```bash
gofmt -l gnolens
cd gnolens && go vet ./... && go test ./...

npx tsc --noEmit
npx vitest run
npm run build

cd gno/realmlens && gno test . && gno -C . lint
```

Live tests: `npm run test:integration` (needs network access to `rpc.gno.land`).
They are skipped unless `REALMLENS_INTEGRATION=1`.

## Repository rules

1. The RPC layer is the only place that calls `fetch` on a node.
2. Tracing logic stays in `gnolens/`. The web app reads trace files, it does not
   run Gno.
3. A fact and an inference never share a field.
4. Do not add a call tree to the chain view. A standard node does not provide one.
