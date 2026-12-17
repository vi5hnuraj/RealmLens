"use client"

import type React from "react"

import { useState, useEffect } from "react"
import Image from "next/image"
import { useRouter } from "next/navigation"
import Link from "next/link"
import { Search, Clock } from "lucide-react"
import { Input } from "@/components/ui/input"
import { Button } from "@/components/ui/button"
import { NetworkSelect, getStoredNetwork } from "@/components/network-select"
import { normalizeHash } from "@/lib/gno/hash"

const HISTORY_KEY = "realmlens:history"

interface HistoryEntry {
  hash: string
  network: string
}

function readHistory(): HistoryEntry[] {
  try {
    const raw = window.localStorage.getItem(HISTORY_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as HistoryEntry[]
    return Array.isArray(parsed) ? parsed.slice(0, 8) : []
  } catch {
    return []
  }
}

export default function HomePage() {
  const [txHash, setTxHash] = useState("")
  const [error, setError] = useState("")
  const [history, setHistory] = useState<HistoryEntry[]>([])
  const router = useRouter()

  useEffect(() => {
    // Read after the first paint so server and client markup match.
    queueMicrotask(() => setHistory(readHistory()))
  }, [])

  const handleSearch = (event: React.FormEvent) => {
    event.preventDefault()
    setError("")

    const normalized = normalizeHash(txHash)
    if (!normalized) {
      setError("That is not a Gno transaction hash. Paste the base64 hash or a gnoweb /tx link.")
      return
    }

    const network = getStoredNetwork()
    const entry: HistoryEntry = { hash: normalized.base64, network }
    setHistory((previous) => {
      const next = [entry, ...previous.filter((item) => item.hash !== entry.hash)].slice(0, 8)
      try {
        window.localStorage.setItem(HISTORY_KEY, JSON.stringify(next))
      } catch {
        // A full or blocked storage must not stop the search.
      }
      return next
    })
    router.push(
      `/transaction/${encodeURIComponent(normalized.base64)}?network=${network}`,
    )
  }

  return (
    <div className="min-h-screen flex items-center justify-center px-4 py-12">
      <div className="w-full max-w-3xl space-y-8">
        <div className="text-center space-y-4">
          <div className="flex justify-center">
            <Image
              src="/logo.svg"
              alt="RealmLens"
              width={240}
              height={48}
              priority
              className="h-14 w-auto dark:invert"
            />
          </div>
          <p className="text-sm text-muted-foreground">
            Understand every Gno transaction: messages, events, gas and state.
          </p>
          <p className="text-xs text-muted-foreground">
            Tracing a Gno package? Open a{" "}
            <Link href="/trace/local" className="underline decoration-dotted hover:text-foreground">
              local VM trace
            </Link>{" "}
            or start the{" "}
            <Link href="/debug" className="underline decoration-dotted hover:text-foreground">
              local debugger
            </Link>
            .
          </p>
        </div>

        <form onSubmit={handleSearch} className="space-y-4">
          <div className="relative">
            <Search className="absolute left-4 top-1/2 -translate-y-1/2 h-5 w-5 text-muted-foreground" />
            <Input
              type="text"
              aria-label="Gno transaction hash"
              placeholder="Enter Gno transaction hash..."
              value={txHash}
              onChange={(event) => setTxHash(event.target.value)}
              spellCheck={false}
              className="pl-12 h-14 text-base font-mono bg-secondary border-border"
            />
          </div>
          <div className="flex items-center gap-2">
            <NetworkSelect />
            <Button
              type="submit"
              size="lg"
              className="flex-1 h-12 text-base font-medium"
              disabled={!txHash.trim()}
            >
              Search Transaction
            </Button>
          </div>
          {error && <p className="text-sm text-destructive">{error}</p>}
        </form>

        <div className="flex flex-wrap items-center justify-center gap-2 text-xs text-muted-foreground">
          <span>Try a real mainnet transaction:</span>
          <button
            type="button"
            onClick={() => router.push(`/transaction/${encodeURIComponent("tzxUHiUwvlT3Rq44OZJFshjw8vWVD9ZTq3vb/Am2Gdo=")}?network=mainnet`)}
            className="underline underline-offset-2 hover:text-foreground"
          >
            realm call
          </button>
          <span>·</span>
          <button
            type="button"
            onClick={() => router.push(`/transaction/${encodeURIComponent("qFj+yzI6/7POF23lbq8psVXsewAt2swEt+QG0EEwUP4=")}?network=mainnet`)}
            className="underline underline-offset-2 hover:text-foreground"
          >
            package deploy
          </button>
        </div>

        {history.length > 0 && (
          <div className="space-y-4">
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Clock className="h-4 w-4" />
              <span>Recent searches</span>
            </div>
            <div className="space-y-2">
              {history.map((entry) => (
                <button
                  key={`${entry.hash}-${entry.network}`}
                  onClick={() =>
                    router.push(
                      `/transaction/${encodeURIComponent(entry.hash)}?network=${entry.network}`,
                    )
                  }
                  className="w-full text-left px-4 py-3 rounded-lg border border-border bg-card hover:bg-secondary transition-colors font-mono text-sm"
                >
                  {entry.hash}
                  <span className="ml-2 text-xs text-muted-foreground">{entry.network}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
