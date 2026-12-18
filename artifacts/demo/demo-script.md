# Demo Script — RealmLens Hackathon Video

## Overall Duration: 2 minutes 48 seconds (168 seconds)

### Video Flow

| Segment | Time | Description |
|---------|------|-------------|
| Title card | 0:00–0:05 | RealmLens title card with project name and tagline |
| Home page | 0:05–0:15 | Transaction hash input, navigation to mainnet |
| Main transaction overview | 0:15–0:35 | Transaction hash displayed, success badge, signer verification "not verified" |
| Messages & evidence tab | 0:35–0:45 | Decoded m_call message, events, balance changes |
| Source tab | 0:45–0:55 | Source provenance, SHA-256 digests, verified-transaction-height badge |
| Reconstruction tab | 0:55–1:15 | LOCAL REPRODUCTION readiness, "Run local reproduction" button, record completion |
| Trace page (Execution tab) | 1:15–1:30 | LOCAL REPRODUCTION badge, mode display, backlink to transaction |
| Comparison page | 1:30–1:50 | Historical evidence vs local reconstruction, source: different badge, gas: partial |
| Gas profiler, State inspector, Security, Diagnosis tabs | 1:50–2:10 | Each tab shown briefly with key data |
| Debugger scene | 2:10–2:30 | Real local GnoVM debugger: breakpoints, step into, variable inspection, call stack |
| Architecture & conclusion | 2:30–2:48 | GitHub link, live application link, mainnet & testnet realms, closing tagline |

### Narration Key Points

- Emphasize that chain view is RPC-derived; source view is local GnoVM execution
- Clearly distinguish LOCAL REPRODUCTION from historical replay
- Explain that signer addresses are decoded but not locally verified
- Explain that gas is metered locally and not equivalent to chain gas
- Show that missing historical state is explicit, never fabricated
- End with: "Open source, mainnet and testnet live, understand every Gno transaction"

### Visual Requirements

- All frames are real screenshots of the running application
- Dark theme throughout
- No API keys, secrets, or private data visible
- Screen resolution: 1536×864 at 2× scale (3072×1728 capture, scaled to 1920×1080 in video)