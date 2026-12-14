"use client"

import type React from "react"
import { useEffect, useState } from "react"
import Link from "next/link"
import { useParams, useRouter, useSearchParams } from "next/navigation"
import { ArrowLeft, ExternalLink, Loader2, Search } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { getNetwork, gnowebRealmUrl, resolveNetwork } from "@/lib/gno/networks"
import { getStoredNetwork } from "@/components/network-select"
import type { GnoNetworkId, GnoRealmInfo } from "@/types/gno"

interface RealmResponse {
  info: GnoRealmInfo
  render: { ok: boolean; markdown?: string; error?: string }
}

// A node that cannot be reached is not a realm that does not exist. The two
// cases get different words, so an offline Local node is not read as a missing
// package.
function isUnreachable(text: string | undefined): boolean {
  if (!text) return false
  return /fetch failed|econnrefused|timeout|timed out|unreachable|network/i.test(text)
}

/**
 * Realm inspection.
 *
 * Every field is labelled with its source. `vm/qpkg_json` gives the named
 * values that exist at the queried block; `vm/qrender` gives the realm's
 * Markdown. A failed query is shown as an error, never as an empty realm.
 */
export default function RealmPage() {
  const params = useParams()
  const search = useSearchParams()
  const router = useRouter()
  const segments = (params.path as string[] | undefined) ?? []
  const path = segments.map((part) => decodeURIComponent(part)).join("/")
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
    data: RealmResponse | null
    error: string | null
  } | null>(null)
  const [query, setQuery] = useState(path)
  const requestKey = `${network}|${path}`

  useEffect(() => {
    let cancelled = false

    fetch(`/api/realm?path=${encodeURIComponent(path)}&network=${network}`)
      .then(async (response) => {
        const body = await response.json()
        if (!response.ok) throw new Error(body.message ?? `Request failed (${response.status})`)
        return body as RealmResponse
      })
      .then((body) => {
        if (!cancelled) setRequest({ key: requestKey, data: body, error: null })
      })
      .catch((caught: unknown) => {
        if (!cancelled) {
          setRequest({
            key: requestKey,
            data: null,
            error: caught instanceof Error ? caught.message : "Could not read the realm.",
          })
        }
      })

    return () => {
      cancelled = true
    }
  }, [path, network, requestKey])

  const loading = request?.key !== requestKey
  const data = request?.key === requestKey ? request.data : null
  const error = request?.key === requestKey ? request.error : null

  const handleSearch = (event: React.FormEvent) => {
    event.preventDefault()
    const next = query.trim().replace(/^\/+/, "")
    if (next) router.push(`/realm/${next}?network=${network}`)
  }

  const names = data?.info.names ?? []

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
              <h1 className="text-xl font-mono font-semibold">Realm</h1>
            </div>
            <span className="px-2 py-1 rounded border border-border bg-secondary font-mono text-xs">
              {net.label} · {net.chainId}
            </span>
          </div>
          <form onSubmit={handleSearch} className="mt-4">
            <div className="relative max-w-2xl">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                type="text"
                placeholder="gno.land/r/demo/counter"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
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
            <h2 className="font-semibold text-destructive">Cannot read this realm</h2>
            <p className="text-sm text-muted-foreground">{error}</p>
          </div>
        )}

        {!loading && data && (
          <div className="space-y-6">
            <section className="rounded-lg border border-border bg-card p-4 space-y-2">
              <div className="font-mono break-all">{path}</div>
              <div className="text-xs text-muted-foreground">
                {data.info.exists
                  ? "The node answered vm/qpkg_json for this path."
                  : isUnreachable(data.info.error)
                    ? `The ${net.label} node did not answer (${net.rpcUrl}). Start it, or choose another network. ${data.info.error ?? ""}`
                    : `The node did not find this package. ${data.info.error ?? ""}`}
              </div>
              <div className="flex gap-3 flex-wrap text-xs">
                <Link
                  href={gnowebRealmUrl(network, path)}
                  target="_blank"
                  className="inline-flex items-center gap-1 text-primary hover:underline"
                >
                  Open on gnoweb <ExternalLink className="h-3 w-3" />
                </Link>
                <Link href={`/trace/${encodeURIComponent(path)}`} className="text-primary hover:underline">
                  Look for a local trace
                </Link>
              </div>
            </section>

            <section className="rounded-lg border border-border bg-card p-4 space-y-2">
              <h2 className="font-semibold">Named values</h2>
              <p className="text-xs text-muted-foreground">
                Top-level names reported by <span className="font-mono">vm/qpkg_json</span>. The query does not return
                their values.
              </p>
              {names.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  {data.info.exists
                    ? "This package has no named values."
                    : isUnreachable(data.info.error)
                      ? "Not available, because the node did not answer."
                      : "Not available, because the path was not found."}
                </p>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {names.map((name) => (
                    <span key={name} className="px-2 py-1 rounded bg-secondary border border-border font-mono text-xs">
                      {name}
                    </span>
                  ))}
                </div>
              )}
            </section>

            <section className="rounded-lg border border-border bg-card p-4 space-y-2">
              <h2 className="font-semibold">Rendered realm</h2>
              <p className="text-xs text-muted-foreground">
                Raw Markdown from <span className="font-mono">vm/qrender</span>, unmodified.
              </p>
              {data.render.ok ? (
                <pre className="text-xs whitespace-pre-wrap break-words font-mono max-h-[32rem] overflow-auto rounded bg-secondary/30 p-3">
                  {data.render.markdown || "(the realm rendered an empty string)"}
                </pre>
              ) : (
                <p className="text-sm text-muted-foreground">
                  Render failed: {data.render.error ?? "no reason reported"}.
                </p>
              )}
            </section>
          </div>
        )}
      </main>
    </div>
  )
}
