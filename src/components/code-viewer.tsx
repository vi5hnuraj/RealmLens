"use client"

import { useEffect, useState } from "react"
import { Loader2 } from "lucide-react"

/**
 * Shows the source around one trace step.
 *
 * It reads eleven lines around the frame through the trace-scoped endpoint and
 * renders plain text, so no syntax-highlighting dependency is needed.
 */
interface CodeViewerProps {
  traceId: string
  file: string
  line: number
  depth: number
  /** Package that owns the frame, so a same-named file in another package is not shown. */
  realm?: string
}

interface Snippet {
  file: string
  line: number
  startLine: number
  lines: string[]
  totalLines: number
}

export function CodeViewer({ traceId, file, line, depth, realm }: CodeViewerProps) {
  const requestKey = `${traceId}|${realm ?? ''}|${file}|${line}`
  const [request, setRequest] = useState<{
    key: string
    snippet: Snippet | null
    error: string | null
  } | null>(null)

  useEffect(() => {
    let cancelled = false

    const query = new URLSearchParams({ tx: traceId, file, line: String(line) })
    if (realm) query.set('realm', realm)
    fetch(`/api/trace-code?${query.toString()}`)
      .then(async (response) => {
        const body = await response.json()
        if (cancelled) return
        if (!response.ok) {
          setRequest({
            key: requestKey,
            snippet: null,
            error: body.message ?? "Source is not available.",
          })
          return
        }
        setRequest({ key: requestKey, snippet: body as Snippet, error: null })
      })
      .catch(() => {
        if (!cancelled) {
          setRequest({ key: requestKey, snippet: null, error: "Source is not available." })
        }
      })

    return () => {
      cancelled = true
    }
  }, [traceId, file, line, realm, requestKey])

  const loading = request?.key !== requestKey
  const snippet = request?.key === requestKey ? request.snippet : null
  const error = request?.key === requestKey ? request.error : null

  if (loading) {
    return (
      <div className="flex items-center gap-2 px-3 py-2 text-xs text-muted-foreground" style={{ marginLeft: `${depth * 1.5}rem` }}>
        <Loader2 className="h-3 w-3 animate-spin" />
        Loading source...
      </div>
    )
  }

  if (error || !snippet) {
    return (
      <div className="px-3 py-2 text-xs text-muted-foreground" style={{ marginLeft: `${depth * 1.5}rem` }}>
        {error ?? "Source is not available for this location."}
      </div>
    )
  }

  return (
    <div
      className="my-1 rounded border border-border bg-card overflow-x-auto"
      style={{ marginLeft: `${depth * 1.5}rem` }}
    >
      <div className="px-3 py-1.5 text-xs text-muted-foreground border-b border-border font-mono">
        {file}:{line}
      </div>
      <pre className="p-3 text-xs leading-relaxed font-mono text-foreground">
        {snippet.lines.map((text, index) => {
          const number = snippet.startLine + index
          const isTarget = number === snippet.line
          return (
            <div
              key={number}
              className={isTarget ? "bg-accent/20 text-foreground" : "text-muted-foreground"}
            >
              <span className="inline-block w-10 select-none text-right mr-3 text-muted-foreground/70">
                {number}
              </span>
              <span>{text}</span>
            </div>
          )
        })}
      </pre>
    </div>
  )
}
