'use client'

import type React from 'react'
import { useEffect, useState } from 'react'
import { useParams, useRouter, useSearchParams } from 'next/navigation'
import { ArrowLeft, Search } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { getNetwork, resolveNetwork } from '@/lib/gno/networks'
import { getStoredNetwork } from '@/components/network-select'
import type { GnoNetworkId } from '@/types/gno'
import { TransactionWorkspace } from '@/components/transaction/transaction-workspace'

const TABS = ['overview', 'messages', 'source', 'reconstruction', 'comparison'] as const
type WorkspaceTab = (typeof TABS)[number]

function parseTab(value: string | null): WorkspaceTab {
  return TABS.includes(value as WorkspaceTab) ? (value as WorkspaceTab) : 'overview'
}

export default function TransactionPage() {
  const params = useParams()
  const search = useSearchParams()
  const router = useRouter()
  const hash = decodeURIComponent(params.hash as string)
  const explicitNetwork = resolveNetwork(search.get('network'))
  // The selector on the home page stores the choice. Follow it when the URL
  // does not name a network, so the pages agree.
  const [storedNetwork, setStoredNetwork] = useState<GnoNetworkId | null>(null)
  useEffect(() => {
    queueMicrotask(() => setStoredNetwork(getStoredNetwork()))
  }, [])
  const network = explicitNetwork ?? storedNetwork ?? 'mainnet'
  const net = getNetwork(network)
  const [searchId, setSearchId] = useState(hash)

  const handleSearch = (event: React.FormEvent) => {
    event.preventDefault()
    const next = searchId.trim()
    if (next) router.push(`/transaction/${encodeURIComponent(next)}?network=${network}`)
  }

  return (
    <div className="flex min-h-screen w-full flex-col overflow-x-hidden">
      <header className="sticky top-0 z-20 border-b border-border bg-card">
        <div className="container mx-auto px-4 py-4">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-4">
              <Button variant="ghost" size="sm" onClick={() => router.push('/')} className="gap-2 hover:bg-secondary">
                <ArrowLeft className="h-4 w-4" />
                Back
              </Button>
              <h1 className="text-lg font-mono font-semibold sm:text-xl">Transaction intelligence</h1>
            </div>
            <div className="flex items-center gap-2 text-xs">
              <span className="rounded border border-border bg-secondary px-2 py-1 font-mono">{net.label}</span>
              <span className="rounded border border-border bg-secondary px-2 py-1 font-mono">{net.chainId}</span>
            </div>
          </div>
          <form onSubmit={handleSearch} className="mt-4">
            <div className="relative max-w-2xl">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                type="text"
                placeholder="Search another transaction hash..."
                value={searchId}
                onChange={(event) => setSearchId(event.target.value)}
                className="border-border bg-secondary pl-10 font-mono"
              />
            </div>
          </form>
        </div>
      </header>

      <main className="container mx-auto max-w-full flex-1 space-y-6 px-4 py-6 sm:py-8">
        <TransactionWorkspace hash={hash} network={network} initialTab={parseTab(search.get('tab'))} />
      </main>
    </div>
  )
}
