# Demo video script

Length: about 3 minutes. Record the terminal and the browser side by side. All
commands and numbers here were run in this workspace.

## Before recording

```bash
cd realmlens
npm install
cd gnolens && go build ./... && cd ..
```

Build the fixtures into `/tmp/rl-traces`:

```bash
cd realmlens/gnolens
go build -o /tmp/gnolens ./cmd/gnolens
/tmp/gnolens -pkg ./testdata/rlmain -pkgpath gno.land/r/demo/rlmain \
  -dep gno.land/r/demo/rlbank=./testdata/rlbank -tx demomain -out /tmp/rl-traces
/tmp/gnolens -pkg ./testdata/execerror -pkgpath gno.land/r/demo/execerror \
  -tx demoerr -out /tmp/rl-traces
/tmp/gnolens -pkg ./testdata/state -pkgpath gno.land/r/demo/state \
  -tx demostat -out /tmp/rl-traces
```

Start the app:

```bash
REALMLENS_TRACE_DIR=/tmp/rl-traces \
REALMLENS_TRACE_SOURCE_ROOTS="gno.land/r/demo/rlmain=$PWD/gnolens/testdata/rlmain:gno.land/r/demo/rlbank=$PWD/gnolens/testdata/rlbank" \
npm run dev
```

Open these tabs before recording so nothing loads on camera:

- `http://127.0.0.1:3000/`
- `/trace/demomain`
- `/trace/demoerr`
- `/transaction/4FjW3GQ9K51IkX6Fv5PWQEpztQp8mVsJmL2wNWjH1PE%3D?network=mainnet`
- `/transaction/YYic5PLY4VRlvjvrqmoZ1kPR63Bu%2BSGPl7irRIzcg2E%3D?network=testnet`

## Shot list

| Time | Show | Say |
| --- | --- | --- |
| 0:00 | Home page | "RealmLens shows what a Gno transaction really did." |
| 0:10 | Terminal: `gnolens -tx demomain` | "This runs a real realm in the GnoVM with the debugger hook on. It writes trace files for the source view." |
| 0:25 | Output: 23 steps, 1 section, three log lines | "The run called another realm twice. The VM printed three log lines. The trace keeps all of it." |
| 0:40 | `/trace/demomain` | "The tree is the call tree from `Machine.Frames`. Each row is a real source line. `realm rlbank` marks the crossing calls." |
| 1:00 | Click a CALL row to open code | "The code window comes from the parsed package source, not from a guess." |
| 1:15 | `/trace/demoerr` | "This one fails: slice index out of bounds. The ERROR node carries the VM text, and the variable dump is the failing frame." |
| 1:35 | `/transaction/<mainnet hash>` | "For a live transaction, the app reads `tx`, `block` and `abci_query`. Two messages, events, gas, and the balance change." |
| 1:55 | Point at the "No local VM trace" line | "The node does not return a call trace. RealmLens says so. It does not draw a fake stack." |
| 2:05 | `/transaction/<onyx hash>?network=testnet` | "The same view on the Onyx testnet: chain onyx-1, two events, gas, balance delta." |
| 2:20 | `/realm/gno.land/r/gnoswap/order/dca` | "Realm lookup returns the named values and the rendered Markdown." |
| 2:35 | Terminal: MCP call `inspect_transaction` | "The MCP server exposes the same read-only data to an agent. Five tools, all tested over stdio." |
| 2:50 | Close | "No keys, no signing, no invented execution data. RealmLens states what it cannot see." |

## Capture

The Local browser panel can record a tab: start the recording, walk through the
tabs, stop it, and export the WebM. If you record the desktop instead, keep the
browser at 1280x1000 and zoom 100%.

After recording, add the file as `docs/demo-video.webm` or upload it and put the
link in the README.
