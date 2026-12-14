# Demo video

Length: 1 minute 50 seconds. Resolution 1920×1080. Narrated.

- YouTube: <https://youtu.be/r_mnQVI9FHc>
- Video: [`demo-video.mp4`](demo-video.mp4) (3.6 MB)
- Subtitles: [`demo-video.srt`](demo-video.srt)

Every frame is a real screenshot of this app. The chain view uses a real
mainnet transaction. The trace, graph, state and compare frames use the local
recordings in `realmlens-traces/`. The realm frame is the live Onyx testnet
realm. No image is a mock.

## What the video shows

| Time | Scene | Point |
| --- | --- | --- |
| 0:00 | Title | The problem: a transaction result does not show the execution |
| 0:09 | Home | Any hash on mainnet, testnet or local |
| 0:20 | Mainnet transaction | Messages, events, gas, balances; the page says the chain has no VM trace |
| 0:33 | Local trace | Real GnoVM frames, calls, logs, cross-realm badge, manifest check |
| 0:44 | Graph and state | Realm boundary, exact call counts, `Total` 0 → 10 |
| 0:56 | CLI | Operation record, state diff, SHA-256 manifest, `gnolens diff` |
| 1:07 | Compare page | Side by side, first divergence, state difference, source link |
| 1:19 | MCP | 13 read-only tools for AI agents |
| 1:30 | Realm | Registry realm live on Onyx testnet |
| 1:39 | Close | Tested, open source, mainnet step named honestly |

## Narration script

00:00 Every Gno transaction gives you a result. It does not tell you how the
machine got there. RealmLens opens the engine, so you can see the execution
itself.

00:09 Start with any transaction hash. RealmLens reads the chain directly and
turns it into messages, events, gas, balances and readable errors. No guesswork.

00:20 This is a real mainnet transaction. Two realm calls into GnoSwap, gas
used, events decoded. The chain tells you what happened. It cannot tell you how.
RealmLens says so, and points to the local VM trace.

00:33 For a package you run locally, gnolens executes the real GnoVM with its
debugger enabled. Every frame, every call and every log line is recorded.
Cross-realm calls get their own badge.

00:44 It also records package state before and after the run. Here the rlbank
total moves from zero to ten. The call graph shows the realm boundary, and exact
invocation counts come from the opcode record.

00:56 The command line writes the same evidence. An operation record, a state
diff, and a manifest with a SHA-256 for every file. The diff command compares
two runs with the same Go engine.

01:07 The compare page puts two runs side by side. Identical, changed, inserted
and removed operations, the first divergence, and the state difference. Click
any row to open that line of source.

01:19 Thirteen MCP tools expose the same evidence to any AI agent, including
trace comparison, state inspection and call graphs. Every tool is read only. No
tool signs or spends.

01:30 The Gno side is real. The RealmLens registry realm is live on Onyx
testnet, and it serves verified debug reports to anyone who asks.

01:39 The engine is tested, documented and open source. Mainnet deployment is
the last step and needs the deployer key. RealmLens: understand every Gno
transaction.

## How the video was made

1. Screenshots of the running production build at 1440×900, saved at 2×.
2. One card per section for the terminal, MCP and closing frames.
3. Narration with the macOS `say` voice "Samantha" at 178 words per minute.
4. Assembly with `ffmpeg`: 1920×1080, 30 fps, H.264, AAC, fades between scenes.
5. Timed captions exported as `demo-video.srt`.

To rebuild the video, take new screenshots of the same pages, record the narration
again and feed the scene list to `ffmpeg`. The recording is silent-free: the
audio track is the narration.

## Honest notes

- The video says mainnet deployment is pending. Deploy first, then replace the
  closing narration with the mainnet link.
- The compare example uses two local recordings, not two chain transactions.
- The MCP frame is a card made from real tool output.
