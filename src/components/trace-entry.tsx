"use client"

import { useState } from "react"
import { ChevronDown, ChevronRight } from "lucide-react"

/**
 * One row of a Gno execution. The markup, spacing and badges follow the
 * local trace entry exactly; only the data changes:
 *   file/line -> realm path
 *   function  -> realm function (or event type)
 *   CALL/LOG/ERROR keep their meaning.
 */
export interface GnoTraceEntry {
  kind: "message" | "event" | "log"
  realmPath: string
  label: string
  args?: string
  status: "success" | "failed" | "unknown"
  children?: GnoTraceEntry[]
}

interface TraceEntryProps {
  entry: GnoTraceEntry
  depth: number
  /** Realm path badge, shown on the first row of a message. */
  realmBadge?: string
  isFirstInProgram?: boolean
}

export function TraceEntryComponent({ entry, depth, realmBadge, isFirstInProgram }: TraceEntryProps) {
  const [isOpen, setIsOpen] = useState(entry.status === "failed")

  const hasChildren = Boolean(entry.children && entry.children.length > 0)
  const canExpand = hasChildren
  const isError = entry.status === "failed"
  const isMessage = entry.kind === "message"

  const functionOrLine = entry.label ? entry.label : "-"

  return (
    <div className="font-mono text-sm">
      <div
        className={`flex items-start gap-2 py-1 px-2 rounded ${
          canExpand ? "hover:bg-secondary/50 cursor-pointer" : ""
        }`}
        style={{ paddingLeft: `${depth * 1.5 + 0.5}rem` }}
        onClick={() => canExpand && setIsOpen(!isOpen)}
      >
        <div className="flex items-center gap-1 flex-shrink-0 pt-0.5">
          {canExpand && (
            <span className="text-muted-foreground">
              {isOpen ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
            </span>
          )}
          {!canExpand && <span className="w-3" />}
        </div>

        <div className="flex-1 min-w-0 flex items-start justify-between gap-2">
          <div className="flex items-center gap-2 flex-wrap min-w-0">
            {entry.realmPath && (
              <span className={`break-all ${isMessage ? "text-foreground" : "text-muted-foreground"}`}>
                {entry.realmPath}:
              </span>
            )}

            {isMessage && !isError && (
              <span className="inline-flex items-center px-1.5 py-0.5 rounded text-xs font-medium bg-accent/20 text-accent border border-accent/30 flex-shrink-0">
                CALL
              </span>
            )}
            {entry.kind === "event" && (
              <span className="inline-flex items-center px-1.5 py-0.5 rounded text-xs font-medium bg-primary/20 text-primary border border-accent/30 flex-shrink-0">
                EVENT
              </span>
            )}
            {entry.kind === "log" && (
              <span className="inline-flex items-center px-1.5 py-0.5 rounded text-xs font-medium bg-primary/20 text-primary border border-accent/30 flex-shrink-0">
                LOG
              </span>
            )}
            {isError && (
              <span className="inline-flex items-center px-1.5 py-0.5 rounded text-xs font-medium bg-destructive/20 text-destructive border border-destructive/20 flex-shrink-0">
                ERROR
              </span>
            )}

            <span className="inline-flex items-center px-1.5 py-0.5 rounded text-xs bg-muted text-muted-foreground border border-border flex-shrink-0">
              {functionOrLine}
            </span>

            {entry.args && (
              <span className="text-xs text-muted-foreground break-all min-w-0">
                {entry.args}
              </span>
            )}
          </div>

          {isFirstInProgram && realmBadge && (
            <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-primary/10 text-primary border border-primary/20 flex-shrink-0 ml-auto">
              {realmBadge}
            </span>
          )}
        </div>
      </div>

      {isOpen &&
        entry.children?.map((child, index) => (
          <TraceEntryComponent
            key={index}
            entry={child}
            depth={depth + 1}
            realmBadge={realmBadge}
            isFirstInProgram={false}
          />
        ))}
    </div>
  )
}
