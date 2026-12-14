"use client"

import type React from "react"
import { useEffect, useState } from "react"
import Link from "next/link"
import { useParams, useRouter, useSearchParams } from "next/navigation"
import { ArrowLeft, CheckCircle2, ExternalLink, Loader2, Search, XCircle } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { getNetwork, gnowebRealmUrl, resolveNetwork } from "@/lib/gno/networks"
import { getStoredNetwork } from "@/components/network-select"
import type { GnoNetworkId, GnoTransaction } from "@/types/gno"

function shortAddress(value: string): string {
  return value.length > 16 ? `${value.slice(0, 10)}…${value.slice(-4)}` : value
}

function coinText(coins: Array<{ amount: string; denom: string }>): string {
  if (!coins.length) return "0"
  return coins.map((coin) => `${coin.amount}${coin.denom}`).join(", ")
}

export default function TransactionPage() {
  const params = useParams()
  const search = useSearchParams()
  const router = useRouter()
  const hash = decodeURIComponent(params.hash as string)
  const explicitNetwork = resolveNetwork(search.get("network"))
  // The selector on the home page stores the choice. Follow it when the URL
  // does not name a network, so the pages agree.
  const [storedNetwork, setStoredNetwork] = useState<GnoNetworkId | null>(null)
  useEffect(() => {
    queueMicrotask(() => setStoredNetwork(getStoredNetwork()))
  }, [])
  const network = explicitNetwork ?? storedNetwork ?? "mainnet"
  const net = getNetwork(network)

  const [request, setRequest] = useState<{
    key: string
    tx: GnoTransaction | null
    error: string | null
  } | null>(null)
  const [searchId, setSearchId] = useState(hash)
  const [traceAvailable, setTraceAvailable] = useState(false)
  const requestKey = `${network}|${hash}`

  useEffect(() => {
    let cancelled = false

    fetch(`/api/transaction?hash=${encodeURIComponent(hash)}&network=${network}`)
      .then(async (response) => {
        const body = await response.json()
        if (!response.ok) throw new Error(body.message ?? `Request failed (${response.status})`)
        return body.data as GnoTransaction
      })
      .then((data) => {
        if (!cancelled) setRequest({ key: requestKey, tx: data, error: null })
      })
      .catch((caught: unknown) => {
        if (!cancelled) {
          setRequest({
            key: requestKey,
            tx: null,
            error: caught instanceof Error ? caught.message : "Could not read the transaction.",
          })
        }
      })

    return () => {
      cancelled = true
    }
  }, [hash, network, requestKey])

  // The request key decides the state: a new key shows the loading view at once,
  // without a synchronous setState inside the effect.
  const loading = request?.key !== requestKey
  const tx = request?.key === requestKey ? request.tx : null
  const error = request?.key === requestKey ? request.error : null
  // gnoweb serves realms, not transactions. Link to the realm the call touched.
  const realmPath = tx?.messages.find((message) => message.realmPath)?.realmPath

  // A local VM trace is a separate artifact. The page says so instead of
  // pretending the node returned one.
  useEffect(() => {
    let cancelled = false
    fetch(`/api/trace/${encodeURIComponent(hash)}`)
      .then((response) => response.json())
      .then((body) => {
        if (!cancelled) setTraceAvailable(Array.isArray(body?.files) && body.files.length > 0)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [hash])

  const handleSearch = (event: React.FormEvent) => {
    event.preventDefault()
    const next = searchId.trim()
    if (next) router.push(`/transaction/${encodeURIComponent(next)}?network=${network}`)
  }

  return (
    <div className="min-h-screen flex flex-col">
      <header className="border-b border-border bg-card sticky top-0 z-10">
        <div className="container mx-auto px-4 py-4">
          <div className="flex items-center justify-between gap-4 flex-wrap">
            <div className="flex items-center gap-4">
              <Button variant="ghost" size="sm" onClick={() => router.push("/")} className="gap-2 hover:bg-secondary">
                <ArrowLeft className="h-4 w-4" />
                Back
              </Button>
              <h1 className="text-xl font-mono font-semibold">Transaction</h1>
            </div>
            <div className="flex items-center gap-2 text-xs">
              <span className="px-2 py-1 rounded border border-border bg-secondary font-mono">{net.label}</span>
              <span className="px-2 py-1 rounded border border-border bg-secondary font-mono">{net.chainId}</span>
            </div>
          </div>
          <form onSubmit={handleSearch} className="mt-4">
            <div className="relative max-w-2xl">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                type="text"
                placeholder="Search another transaction hash..."
                value={searchId}
                onChange={(event) => setSearchId(event.target.value)}
                className="pl-10 font-mono bg-secondary border-border"
              />
            </div>
          </form>
        </div>
      </header>

      <main className="flex-1 container mx-auto px-4 py-8 space-y-6">
        {loading && (
          <div className="flex items-center justify-center py-20">
            <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
          </div>
        )}

        {!loading && error && (
          <div className="rounded-lg border border-destructive/40 bg-destructive/10 p-4 space-y-2">
            <div className="flex items-center gap-2 font-semibold text-destructive">
              <XCircle className="h-4 w-4" />
              Cannot read this transaction
            </div>
            <p className="text-sm text-muted-foreground">{error}</p>
            <p className="text-xs text-muted-foreground">
              RealmLens did not invent a result. Check the hash, the network, and that the node is reachable.
            </p>
          </div>
        )}

        {!loading && tx && (
          <div className="space-y-6">
            <section className="rounded-lg border border-border bg-card p-4 space-y-3">
              <div className="flex items-center gap-2 flex-wrap">
                {tx.status === "success" ? (
                  <span className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium bg-accent/20 text-accent border border-accent/30">
                    <CheckCircle2 className="h-3 w-3" /> success
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium bg-destructive/20 text-destructive border border-destructive/30">
                    <XCircle className="h-3 w-3" /> failed
                  </span>
                )}
                <span className="font-mono text-xs break-all text-muted-foreground">{tx.hash}</span>
              </div>

              <dl className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
                <div>
                  <dt className="text-xs text-muted-foreground">Block</dt>
                  <dd className="font-mono">{tx.block.height > 0 ? tx.block.height : "unavailable"}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Time</dt>
                  <dd className="font-mono text-xs break-all">{tx.block.time ?? "unavailable"}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Gas used / wanted</dt>
                  <dd className="font-mono">
                    {tx.gasUsed ?? "unavailable"} / {tx.gasWanted ?? "unavailable"}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Fee</dt>
                  <dd className="font-mono">{tx.fee.length ? coinText(tx.fee) : "none reported"}</dd>
                </div>
              </dl>

              <div className="flex gap-3 flex-wrap text-xs">
                {realmPath ? (
                  <Link
                    href={gnowebRealmUrl(network, realmPath)}
                    target="_blank"
                    className="inline-flex items-center gap-1 text-primary hover:underline"
                  >
                    Open {realmPath} on gnoweb <ExternalLink className="h-3 w-3" />
                  </Link>
                ) : (
                  <span className="text-muted-foreground">
                    gnoweb has no transaction page, so this transaction is shown here only.
                  </span>
                )}
                {traceAvailable ? (
                  <Link href={`/trace/${encodeURIComponent(tx.hash)}`} className="text-primary hover:underline">
                    Open local VM trace
                  </Link>
                ) : (
                  <span className="text-muted-foreground">
                    No local VM trace for this hash. RPC does not provide one; run gnolens to capture it.
                  </span>
                )}
              </div>
            </section>

            {tx.error && (
              <section className="rounded-lg border border-destructive/40 bg-destructive/10 p-4 space-y-2">
                <h2 className="font-semibold">Execution error</h2>
                <p className="text-sm font-mono break-all">{tx.error.message}</p>
                <p className="text-xs text-muted-foreground">
                  Type: <span className="font-mono">{tx.error.type ?? "not reported"}</span>
                </p>
                <pre className="text-xs whitespace-pre-wrap break-all text-muted-foreground max-h-64 overflow-auto">
                  {tx.error.detail}
                </pre>
              </section>
            )}

            <section className="rounded-lg border border-border bg-card p-4 space-y-3">
              <h2 className="font-semibold">Messages</h2>
              <div className="space-y-2">
                {tx.messages.map((message) => (
                  <div key={message.index} className="rounded border border-border bg-secondary/30 p-3 space-y-1">
                    <div className="flex items-center gap-2 flex-wrap text-xs">
                      <span className="px-1.5 py-0.5 rounded bg-accent/20 text-accent border border-accent/30 font-mono">
                        {message.kind}
                      </span>
                      <span className="font-mono break-all">{message.label}</span>
                    </div>
                    {message.realmPath && (
                      <div className="text-xs text-muted-foreground font-mono break-all">
                        {message.realmPath}
                        {message.functionName ? `.${message.functionName}` : ""}
                      </div>
                    )}
                    {message.args && message.args.length > 0 && (
                      <div className="text-xs text-muted-foreground font-mono break-all">
                        args: {message.args.join(", ")}
                      </div>
                    )}
                    {message.sender && (
                      <div className="text-xs text-muted-foreground font-mono">sender: {shortAddress(message.sender)}</div>
                    )}
                    <div className="text-xs text-muted-foreground font-mono">coins: {coinText(message.coins)}</div>
                    {message.partial && (
                      <div className="text-xs text-destructive">This message was only partly decoded.</div>
                    )}
                  </div>
                ))}
              </div>
            </section>

            <section className="rounded-lg border border-border bg-card p-4 space-y-3">
              <h2 className="font-semibold">Events</h2>
              {tx.events.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  The node returned no events for this transaction. This is a real empty list, not missing data.
                </p>
              ) : (
                <div className="space-y-2">
                  {tx.events.map((event, index) => (
                    <div key={index} className="rounded border border-border bg-secondary/30 p-3 text-xs font-mono space-y-1">
                      <div className="text-foreground">
                        {event.pkgPath}.{event.func}{" "}
                        <span className="text-muted-foreground">({event.type})</span>
                      </div>
                      {event.attrs.map((attr) => (
                        <div key={attr.key} className="text-muted-foreground break-all">
                          {attr.key}: {attr.value}
                        </div>
                      ))}
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="rounded-lg border border-border bg-card p-4 space-y-3">
              <h2 className="font-semibold">Balance changes</h2>
              {tx.balances.length === 0 ? (
                <p className="text-sm text-muted-foreground">No balance change could be computed for this transaction.</p>
              ) : (
                <div className="space-y-2">
                  {tx.balances.map((change, index) => (
                    <div key={index} className="rounded border border-border bg-secondary/30 p-3 text-xs font-mono space-y-1">
                      <div>{shortAddress(change.address)}</div>
                      <div className="text-muted-foreground">
                        {change.denom}: {change.before ?? "unavailable"} → {change.after ?? "unavailable"}{" "}
                        {change.delta ? `(delta ${change.delta})` : ""}
                      </div>
                      <div className="text-muted-foreground">source: {change.source}</div>
                      {change.note && <div className="text-muted-foreground">{change.note}</div>}
                    </div>
                  ))}
                </div>
              )}
            </section>

            {tx.warnings.length > 0 && (
              <section className="rounded-lg border border-border bg-secondary/40 p-4 space-y-1">
                <h2 className="text-sm font-semibold">Limits of this view</h2>
                {tx.warnings.map((warning) => (
                  <p key={warning} className="text-xs text-muted-foreground">
                    {warning}
                  </p>
                ))}
              </section>
            )}
          </div>
        )}
      </main>
    </div>
  )
}
