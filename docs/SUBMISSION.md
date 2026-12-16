# Hackathon submission checklist

Deadline: **2026-12-18 01:00 UTC**. Mainnet deployment is done and live.

RealmLens is an original Gno.land transaction debugger and execution
inspector. Every source file in this repository was written for this project.
It uses one MIT license (`LICENSE`) and carries no third-party notices.

## 1. What is ready

| Requirement | Status | Evidence |
| --- | --- | --- |
| Public code repository | **Done** | https://github.com/vi5hnuraj/RealmLens (public, branch `main`) |
| Genuine Gno component | Ready | `gno/realmlens`, a registry realm |
| Realm compiles and tests pass | Verified | `/tmp/gno test .` → `ok . 0.72s` (Gno CLI v1.8.1) |
| README with usage | Ready | `README.md`, `docs/DEMO.md` |
| Analysis app (RPC + local traces) | Working | `docs/TEST-REPORT.md` |
| MCP tools | Tested over stdio and MCP Inspector | 13 tools: 5 required, 5 more, 3 trace tools |
| Demo video | **Done, narrated** | YouTube: <https://youtu.be/r_mnQVI9FHc>; local copy `docs/demo-video.mp4`, 1:50, 1080p, subtitles in `docs/demo-video.srt` |
| Clean install | Verified | fresh copy, `npm ci`, `npm run build`, Go build, server on 127.0.0.1:3122 |
| Testnet deployment | **Live** | `gno.land/r/g18es7vkw75yg7ykyfvfk7junjl8d7rzs9wp49wn/realmlens`, `Count()` = 1 |
| Mainnet deployment | **Live** | `gno.land/r/g18es7vkw75yg7ykyfvfk7junjl8d7rzs9wp49wn/realmlens`, GPAS `pass`, `Count()` = 1, report tx `1YSxmUamSYf+n4XD5pg7R7pXYP7KWbnrrMtsiWKjFdU=` |
| Tests | Pass | Vitest 120 pass + 8 skipped, 48 Go, 9 Gno (2026-12-16); lint and build clean |


The project name "RealmLens" does not use the "Gno" prefix.

## 1b. Deployment status (measured 2026-12-14)

- Address: `g18es7vkw75yg7ykyfvfk7junjl8d7rzs9wp49wn`
- Balance: 95.859500 GNOT (1 GNOT per deploy, 1.02 GNOT deposit on enable, 1.12 GNOT for the `Publish` call)
- Path: `gno.land/r/g18es7vkw75yg7ykyfvfk7junjl8d7rzs9wp49wn/realmlens`
- Deploy tx 1: `PKS1TS9gf33OjlBzYQkoilmz573y41l1VTQ1ASE5MQ0=` (height 1837027, included a test file)
- Deploy tx 2: `jyPKJeRfnsekg0dTDyzjgdO8woScKlbpCG5aGllwMrw=` (height 1837209, production files only)
- `vm/qpkgmeta_json`: `{"status":"live"}` (enabled 2026-12-14; was `inert` for ~1 day)
- `vm/qfuncs`: returns `Publish`, `Render`, `Reports`, `Count`
- Publish tx: `5Plz5xskRwu9DZM7aktmIn9lbxibVTQO4dDwifgCFLY=` (height 1852675, gas 2,290,835, +1,209 bytes)
- `vm/qrender`: registry page, "* Reports: **1** / 200", entry for `gno.land/r/demo/counter`

### Mainnet (measured 2026-12-16)

- Path: `gno.land/r/g18es7vkw75yg7ykyfvfk7junjl8d7rzs9wp49wn/realmlens`
- Deploy tx: `mxmNJnd4ePbP6Pc0RjECMEyGi7xUsoZAIpx3lCQ3OSs=` (height 2326570, gas 14,223,174)
- GPAS: `pass`, enabled at 2026-12-16T14:23:10Z
- Report tx: `1YSxmUamSYf+n4XD5pg7R7pXYP7KWbnrrMtsiWKjFdU=` (height 2329913, gas 2,446,848, +1,462 bytes)
- `vm/qeval` `Count()`: `(1 int)`
- gnoweb page returns 200 and shows "Reports: 1 / 200" with the report
- Report: realm path `gno.land/r/g18es7vkw75yg7ykyfvfk7junjl8d7rzs9wp49wn/realmlens`, function `Publish`, gas 100, storage 10, error `none`, note `mainnet verification report`
- Mainnet path is permanent. Do not redeploy.

Onyx runs `code_submission_policy = "inert"`. The chain stores a new package
parked, and an approver (`pkg_approvers`, usually the gpao oracle) must send
`MsgEnablePackage`. Until that happens, `vm/qrender` answers "package not found"
and gnoweb shows nothing.

Measured here: the package stayed `inert` for about one day after the deploy,
then became `live` without any action from us. Other builders reported the same
wait. Plan for a delay between deploy and first call.

Do not redeploy over the path while a package is parked. A redeploy replaces
the submission and restarts the wait.

## 1c. GPAS and GNOT schedule (checked 2026-12-14; completed 2026-12-16)

- GPAS result: `{"status":"pass","line":"passed","at":"2026-12-13T19:13:36Z","first_seen":"2026-12-13T19:05:05Z"}`
  (lookup: `https://gpas.onyx.testnets.gno.land/api/packages?path=<realm path>`)
- Mainnet balance: 0 GNOT at block 2,277,633. The first GNOT batch did not include this address.
- Second and final GNOT batch: sent by 2026-12-16 13:00 UTC to builds that pass GPAS and
  screening by 2026-12-16 01:00 UTC. This build passed GPAS on 2026-12-13 19:13 UTC.
- After GNOT arrives: deploy mainnet with the same key, then add to the DoraHacks build
  Details: "Mainnet deployment link: <gnoweb URL>" and "Mainnet realm or package path: gno.land/r/<addr>/realmlens".
- Done 2026-12-16: 50 GNOT received on mainnet, realm deployed, GPAS `pass`, live at 14:23:10 UTC,
  one report published. The two mainnet lines are at the top of the DoraHacks Details.

## 2. Deploy runbook

The deploy needs a funded key. This repository does not hold keys, so run these
commands yourself.

```bash
# 0. Gno tools (v1.8.1 or newer)
go install github.com/gnolang/gno/gnovm/cmd/gno@v1.8.1
go install github.com/gnolang/gno/gno.land/cmd/gnokey@v1.8.1

# 1. One key for both networks. The second GNOT batch goes to the testnet
#    deployer address, so do not use a different key on mainnet.
gnokey add realmlens

# 2. Testnet first. Fund the address at https://faucet.gno.land (Onyx).
cd gno
./deploy.sh <your-g1-address> testnet realmlens

# 3. Check the realm on gnoweb:
#    https://onyx.testnets.gno.land/r/<your-g1-address>/realmlens
#    The realm renders a Markdown page. Publish one report to prove it works.

# 4. Mainnet, same key and same path.
./deploy.sh <your-g1-address> mainnet realmlens
#    https://gno.land/r/<your-g1-address>/realmlens
```

`deploy.sh` rewrites `gnomod.toml` to `gno.land/r/<address>/realmlens`, runs
`gno test`, then broadcasts `addpkg` with `-max-deposit` (default cap
100 GNOT). Override with `GNO_MAX_DEPOSIT`, `GNO_GAS_FEE` or
`GNO_GAS_WANTED` if the node asks for more.

Mainnet package paths are permanent. Check the address before step 4.

### Storage deposit and gas

The chain charges **100 ugnot per stored byte**
(`storagePriceDefault = "100ugnot"`). Measured with `vm/qstorage` on mainnet:

- `gno.land/r/gnoswap/order/dca`: 97,847 bytes → 9,784,700 ugnot (9.78 GNOT)
- `gno.land/r/gnoland/blog`: 13,047,170 bytes → 1,304,717,000 ugnot (1,304.7 GNOT)

The RealmLens realm source is 10,594 bytes, so the deposit is about
**1.06 GNOT** plus package overhead. The script caps it at 100 GNOT
(`GNO_MAX_DEPOSIT`) so the transaction fails instead of locking more.

Gas: the official example uses `-gas-wanted 8000000` and reports about 6.3M
used for a small realm. The script asks for 20M and a 1 GNOT fee
(`GNO_GAS_WANTED`, `GNO_GAS_FEE`).

Check the path before deploying (it must answer "package not found"):

```bash
gnokey query vm/qpkg_json -remote https://rpc.gno.land:443 \
  -data 'gno.land/r/<your-address>/realmlens'
```

## 3. Details text for DoraHacks

Put these two lines at the top of **My BUIDLs → Gnome Tavern build → Edit →
Details** (done and saved on DoraHacks):

```
Mainnet deployment link: https://gno.land/r/<your-g1-address>/realmlens
Mainnet realm or package path: gno.land/r/<your-g1-address>/realmlens
```

Also include the testnet link:

```
Testnet deployment link: https://onyx.testnets.gno.land/r/<your-g1-address>/realmlens
```

## 4. Demo video

`docs/DEMO-VIDEO.md` has a shot list and all commands. Record:

1. `gnolens` writing a trace for the cross-realm fixture (23 steps).
2. `/trace/demomain`: call tree, source lines, `realm rlbank` badges.
3. `/trace/demoerr`: ERROR node and variable dump.
4. A live mainnet transaction and the Onyx transaction.
5. A realm lookup.
6. One MCP tool call.

## 5. Clean install result

A fresh copy without `node_modules`, `.next` or `.git` was built and started:

```bash
npm ci            # ok
npm run build     # compiled
cd gnolens && go build ./...
next start -p 3122
```

Checks against that server: `/`, both transaction pages, the realm page and
both trace pages returned 200. The five MCP tools passed assertions over stdio
(`MCP_OK tools=5`). Source lookup returned the right package for the ambiguous
`main.gno` case.

## 5b. Execution intelligence pass

`docs/EXECUTION-INTELLIGENCE.md` lists the five gaps that were closed and the
limits that remain, with the measured numbers.

## 6. What the judges can run without a key

Everything in `docs/DEMO.md` except the deployment. The realm can be reviewed
at the deployed paths above.

## 7. Honest limits

- The RPC has no VM call trace; the trace views use `gnolens` runs. A local run
  records function entry, exit, nesting and realm boundaries from the frame
  stack, and saves it as `_calls.json`.
- Gas is metered only with `gnolens -meter`; an unmetered run is labelled as
  such and is never shown as zero cost.
- Trace comparison is exact to about 10,900 operations per side and windowed to
  300,000; above that it is digest-only and says so.
- Frame locals expand structs, arrays, slices, maps and pointers within depth,
  item and node limits.
- The realm stores text summaries and an optional trace reference (id, SHA-256
  digest, metered flag, step count). It does not store or execute a VM trace.
  `Publish` keeps its old signature; `PublishTrace` adds the reference.
- The registry is open to writes; size and count caps are the spam control.
