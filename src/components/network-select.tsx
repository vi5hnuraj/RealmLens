"use client"

import { useEffect, useState } from "react"
import type { GnoNetworkId } from "@/types/gno"

const NETWORKS: Array<{ id: GnoNetworkId; label: string }> = [
  { id: "mainnet", label: "Mainnet" },
  { id: "testnet", label: "Testnet" },
  { id: "local", label: "Local" },
]

const KEY = "realmlens:network"

export function NetworkSelect({ className = "" }: { className?: string }) {
  const [network, setNetwork] = useState<GnoNetworkId>("mainnet")

  useEffect(() => {
    // Read after the first paint so server and client markup match.
    const saved = window.localStorage.getItem(KEY)
    if (saved === "mainnet" || saved === "testnet" || saved === "local") {
      queueMicrotask(() => setNetwork(saved))
    }
  }, [])

  return (
    <select
      aria-label="Gno network"
      value={network}
      onChange={(event) => {
        const next = event.target.value as GnoNetworkId
        setNetwork(next)
        window.localStorage.setItem(KEY, next)
      }}
      className={`h-9 rounded-md border border-input bg-secondary px-2 text-sm font-mono text-foreground outline-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] ${className}`}
    >
      {NETWORKS.map((entry) => (
        <option key={entry.id} value={entry.id}>
          {entry.label}
        </option>
      ))}
    </select>
  )
}

export function getStoredNetwork(): GnoNetworkId {
  if (typeof window === "undefined") return "mainnet"
  const value = window.localStorage.getItem(KEY)
  return value === "testnet" || value === "local" ? value : "mainnet"
}
