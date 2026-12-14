# Final review (2026-12-14)

## Current results (release pass, 2026-12-14)

Verified after the final release pass. These numbers replace the earlier
snapshot below.

| Check | Command | Result |
| --- | --- | --- |
| Go format, vet, tests | `gofmt -l`, `go vet ./...`, `go test ./...` | clean, pass, 30 tests |
| Realm tests and lint | `gno test .`, `gno lint .` | ok, 6 tests, clean |
| Type check | `npx tsc --noEmit` | pass |
| Install | `npm ci` | exit 0 |
| Frontend unit tests | `npx vitest run` | 113 pass, 8 skipped |
| Lint | `npm run lint` | clean |
| Production build | `npm run build` | pass, 14 app routes |
| MCP server | `tools/list` through MCP Inspector and a stdio client | 13 tools, all called |

103 of the 113 frontend tests passed before this pass. The other 10 test the
compare API rate limit. The 8 skipped tests are the live integration suite.

The tables from section 2 down are the earlier snapshot of the same day (89
frontend tests, 10 MCP tools). They are historical and are kept unchanged.
The rest of this file describes that earlier pass.

## 1. Fixes made in that pass

| Problem | Fix |
| --- | --- |
| 6 ESLint errors from `react-hooks/set-state-in-effect` | The four data pages derive `loading`, data and error from a request key, so no effect sets state synchronously. The two `localStorage` reads run after the first paint. |
| 1 ESLint warning: `<img>` for the logo | Now `next/image` with fixed width and height. |
| Logo was invisible in the dark theme (black on black) | Filter changed to `dark:invert`. Confirmed in the browser. |
| Trace rows were clickable `div`s, invisible to keyboard and screen readers | Each row is a real `<button>` with `aria-expanded` and an accessible label. Non-code rows are disabled. |
| Source viewer said "Source is not available" for a correct trace | `gnolens` now writes `realmlens-sources.json` next to the traces, mapping package path to directory. The reader uses it before any environment fallback. Entries merge across runs. Verified for two packages. |
| "Found Transactions" list could never fill | Each search is saved to `localStorage`; the label is now "Recent searches". Verified: entry appears after a search. |
| 404 was the default Next.js page | Added a branded `not-found.tsx` with links home and to a sample trace. |

## 2. Passed

| Check | Command | Result |
| --- | --- | --- |
| Go format | `gofmt -l gnolens` | no output |
| Go vet | `go vet ./...` | clean |
| Go tests | `go test ./...` | 19 pass (`trace`, `vm`) |
| Go build | `go build ./...` | pass |
| Realm tests | `gno test .` in `gno/realmlens` | ok, 6 tests |
| Realm lint | `gno lint .` | clean |
| Type check | `npx tsc --noEmit` | pass |
| Unit tests | `npx vitest run` | 89 pass, 8 skipped |
| Lint | `npm run lint` | clean, 0 errors, 0 warnings |
| Production build | `npm run build` | pass, 13 routes + `/not-found` |
| Deploy scripts | `bash -n gno/deploy.sh`, `publish-report.sh` | ok |
| MCP stdio | scripted client, 10 tools | `MCP_OK tools=10 traceCalls=3 realmNames=95 nodeLogs=2 nodeEvents=2 balances=1 msgs=2` |
| Route HTTP | `/`, `/realm/...`, `/transaction/...`, `/trace/demoerr`, `/trace/demomain`, `/trace/doesnotexist`, 404 | 200, 200, 200, 200, 200, 200, 404 |
| Browser: home | shelf | logo visible, search box, network select, recent searches |
| Browser: transaction | mainnet tx | status, block, gas, fee, 2 messages, 2 events, 1 balance row |
| Browser: realm | live registry realm | 19 named values, rendered Markdown with `Reports: 1 / 200` |
| Browser: trace | `demoerr`, `demomain` | tree, LOG and ERROR nodes, cross-realm badge, source viewer opens the right file and highlights the line |
| Browser: empty and error states | `/trace/doesnotexist`, `/nope` | clear message, no invented data |
| Browser: mobile 390×844 | home, transaction | no horizontal overflow (`scrollWidth` = 390), layout stacks |
| Search flow | type hash, press Enter | navigates to `/transaction/...`, history saved |
| Onyx realm | `vm/qpkgmeta_json`, `vm/qeval Count()` | `live`, `(1 int)`, balance 95.8595 GNOT — unchanged |

## 3. Failed

None in the final runs.

## 4. Skipped

| Item | Why |
| --- | --- |
| 8 live integration tests (`vitest`) | They need `REALMLENS_INTEGRATION=1` and live RPC; they were skipped by design in the unit run. |
| AI diagnosis with a real model key | No key is configured in this workspace. The rule-based fallback is exercised by the app; model output is untested here. |

## 5. Untested

| Item | Note |
| --- | --- |
| Mainnet deployment | Not done. The address holds 0 mainnet GNOT. No approval given. |
| Other browsers and real mobile devices | Reviewed only in the bundled Chromium at 1280×900 and 390×844. |
| Screen-reader output | Rows are real buttons with labels; not tested with a screen reader. |
| MCP from a third-party client | The protocol exchange was scripted directly over stdio. |
| Redis-backed cache and rate limit | Not configured here; the memory path is used. |
| Narrated demo video | The recording is silent. |

## 6. Branding and legal

| Check | Result |
| --- | --- |
| Product name in UI, metadata, docs | RealmLens only |
| Third-party project names in code and docs | None |
| License files | One MIT `LICENSE`, with no third-party notices |
| Secrets | No key, password or `.env` file in the tree |

## 7. Deployment safety

| Check | State |
| --- | --- |
| Realm path | unchanged `gno.land/r/g18es7vkw75yg7ykyfvfk7junjl8d7rzs9wp49wn/realmlens` |
| Package status | `live` |
| Published reports | `Count()` = 1 |
| Publish tx | `5Plz5xskRwu9DZM7aktmIn9lbxibVTQO4dDwifgCFLY=` (height 1852675) |
| Balance | 95.859500 GNOT |
| Transactions sent in this pass | none |
| GNOT spent | none |
