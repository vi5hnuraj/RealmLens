"use client"

import { useState } from "react"
import { ChevronDown, ChevronRight } from "lucide-react"
import type { TraceNode } from "@/types/trace"
import { CodeViewer } from "./code-viewer"

/**
 * One row of the local VM trace tree, with its children.
 *
 * A step shows a file, a line and a function or a line number. A cross-realm
 * call carries the package of its frame.
 *
 * Log and error nodes use an empty file and line 0, so they render with a LOG
 * or ERROR badge and never try to open a file.
 */
interface TraceTreeProps {
  entry: TraceNode
  traceId: string
  depth: number
  programLabel?: string
  isFirstInProgram?: boolean
  /** Package path of the section, so a call into another package stands out. */
  sectionRealm?: string
}

export function TraceTree({
  entry,
  traceId,
  depth,
  programLabel,
  isFirstInProgram,
  sectionRealm,
}: TraceTreeProps) {
  const [isCodeOpen, setIsCodeOpen] = useState(false)

  const call = entry.step.call
  const line = entry.step.line
  const file = entry.step.file
  const isLog = line === 0 && !call
  const isError = line === 0 && call
  const canShowCode = line > 0 && file !== ""

  const functionOrLine = entry.step.function ? entry.step.function : `${line}`
  const hasChildren = entry.children.length > 0
  const realm = entry.step.realm
  const crossRealm = Boolean(realm && sectionRealm && realm !== sectionRealm)
  const realmLabel = realm ? realm.split("/").filter(Boolean).pop() ?? realm : ""

  return (
    <div className="font-mono text-sm">
      <button
        type="button"
        disabled={!canShowCode}
        aria-expanded={canShowCode ? isCodeOpen : undefined}
        aria-label={canShowCode ? `Show source for ${file} line ${line}` : undefined}
        className={`w-full text-left flex items-start gap-2 py-1 px-2 rounded disabled:opacity-100 ${
          canShowCode ? "hover:bg-secondary/50 cursor-pointer" : "cursor-default"
        }`}
        style={{ paddingLeft: `${depth * 1.5 + 0.5}rem` }}
        onClick={() => canShowCode && setIsCodeOpen(!isCodeOpen)}
      >
        <div className="flex items-center gap-1 flex-shrink-0 pt-0.5">
          {canShowCode ? (
            <span className="text-muted-foreground">
              {isCodeOpen ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
            </span>
          ) : (
            <span className="w-3" />
          )}
        </div>

        <div className="flex-1 min-w-0 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 flex-wrap min-w-0">
            {file !== "" && (
              <span className={`break-all ${canShowCode ? "text-foreground" : "text-muted-foreground"}`}>
                {file}:
              </span>
            )}

            {isLog && (
              <span className="inline-flex items-center px-1.5 py-0.5 rounded text-xs font-medium bg-primary/20 text-primary border border-accent/30 flex-shrink-0">
                LOG
              </span>
            )}
            {call && line > 0 && (
              <span className="inline-flex items-center px-1.5 py-0.5 rounded text-xs font-medium bg-accent/20 text-accent border border-accent/30 flex-shrink-0">
                CALL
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

            {crossRealm && (
              <span
                className="inline-flex items-center px-1.5 py-0.5 rounded text-xs font-medium bg-accent/10 text-accent border border-accent/30 flex-shrink-0"
                title={realm}
              >
                realm {realmLabel}
              </span>
            )}
          </div>

          {isFirstInProgram && programLabel && (
            <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-primary/10 text-primary border border-primary/20 flex-shrink-0 ml-auto">
              {programLabel}
            </span>
          )}
        </div>
      </button>

      {isCodeOpen && canShowCode && (
        <CodeViewer traceId={traceId} file={file} line={line} depth={depth} realm={entry.step.realm} />
      )}

      {hasChildren &&
        entry.children.map((child, index) => (
          <TraceTree
            key={index}
            entry={child}
            traceId={traceId}
            depth={depth + 1}
            programLabel={programLabel}
            isFirstInProgram={false}
            sectionRealm={sectionRealm}
          />
        ))}
    </div>
  )
}
