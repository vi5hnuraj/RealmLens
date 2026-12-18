# Scene Breakdown — RealmLens Hackathon Video

| Time | Scene | What to demonstrate |
|------|-------|---------------------|
| 0:00–0:05 | Title | RealmLens, problem, and solution |
| 0:05–0:15 | Home | Any hash on mainnet, testnet or local |
| 0:15–0:35 | Mainnet transaction | Messages, events, gas, balances; chain has no VM trace |
| 0:35–0:45 | Messages & evidence | Decoded m_call message, events, balance delta -10 |
| 0:45–0:55 | Source | Source provenance, SHA-256 digest, provenance: qfile-tx-height |
| 0:55–1:15 | Local reconstruction | Run local reproduction, LOCAL REPRODUCTION badge, completed record |
| 1:15–1:30 | Trace page | Execution tab, metered gas 12504, LOCAL REPRODUCTION |
| 1:30–1:50 | Comparison | Historical evidence vs local reproduction, source: different, gas: partial |
| 1:50–2:10 | Analysis tabs | Gas profiler, state inspector, security, diagnosis |
| 2:10–2:30 | Debugger | Real GnoVM session, breakpoints, step into, variable inspection, call stack |
| 2:30–2:48 | Architecture | Go engine, Next.js app, 18 read-only MCP tools, GitHub and live links |
| 2:48–2:55 | Closing | GitHub.com/vi5hnuraj/RealmLens, realmlens.vercel.app, mainnet & testnet realms |

## Voice-over Narration Highlights

- Confident but not exaggerated technical explanations
- Short sentences, one idea per sentence
- Synchronized with screen actions
- Explain problem each feature solves
- Explain why GnoVM-native execution tracing is important
- Distinguish historical chain evidence from local execution
- Do not claim signature verification unless implemented
- Do not claim local gas equals chain gas