"use client"

import { useState } from "react"
import { ChevronDown, ChevronRight } from "lucide-react"
import type { ValueNode } from "@/types/trace"

/**
 * Expandable tree for frame locals.
 *
 * gnolens writes each local as a small tree: scalars carry text, composites
 * carry children, and a value the renderer could not read carries a note
 * instead. Older traces wrote plain scalars, and those still render.
 */

const KINDS = new Set([
  "scalar",
  "struct",
  "array",
  "slice",
  "map",
  "pointer",
  "ref",
  "unavailable",
])

/** Turns a stored JSON value into a node, or null when it is not one. */
export function asValueNode(value: unknown): ValueNode | null {
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return { kind: "scalar", text: String(value) }
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  if (typeof record.kind !== "string" || !KINDS.has(record.kind)) return null
  const node: ValueNode = { kind: record.kind }
  if (typeof record.type === "string") node.type = record.type
  if (typeof record.text === "string") node.text = record.text
  if (typeof record.key === "string") node.key = record.key
  if (typeof record.note === "string") node.note = record.note
  if (Array.isArray(record.children)) {
    const children: ValueNode[] = []
    for (const child of record.children) {
      const parsed = asValueNode(child)
      if (parsed) children.push(parsed)
    }
    node.children = children
  }
  return node
}

function summaryOf(node: ValueNode): string {
  if (node.kind === "scalar") return JSON.stringify(node.text ?? "")
  if (node.children && node.children.length > 0) {
    return `<${node.type ?? node.kind}> (${node.children.length})`
  }
  return `<${node.type ?? node.kind}>`
}

function ValueRow({ node, depth }: { node: ValueNode; depth: number }) {
  const [open, setOpen] = useState(depth < 1)
  const children = node.children ?? []
  const hasChildren = children.length > 0
  const label = node.key ? `${node.key}: ` : ""

  return (
    <div className="font-mono text-xs leading-relaxed">
      <div className="flex items-start gap-1">
        {hasChildren ? (
          <button
            type="button"
            aria-expanded={open}
            aria-label={open ? "Collapse value" : "Expand value"}
            onClick={() => setOpen(!open)}
            className="mt-0.5 text-muted-foreground hover:text-foreground"
          >
            {open ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
          </button>
        ) : (
          <span className="mt-0.5 inline-block h-3 w-3" />
        )}
        <span className="break-all">
          <span className="text-muted-foreground">{label}</span>
          {node.kind === "scalar" ? (
            <span className="text-foreground">
              {node.type === "string" ? JSON.stringify(node.text ?? "") : (node.text ?? "")}
            </span>
          ) : (
            <span className="text-foreground">{summaryOf(node)}</span>
          )}
          {node.note && (
            <span className="ml-2 inline-block rounded bg-secondary px-1 py-0.5 text-[10px] text-muted-foreground break-normal whitespace-normal">
              {node.note}
            </span>
          )}
        </span>
      </div>
      {open && hasChildren && (
        <div className="ml-4 border-l border-border/50 pl-2">
          {children.map((child, index) => (
            <ValueRow key={child.key ?? index} node={child} depth={depth + 1} />
          ))}
        </div>
      )}
    </div>
  )
}

/** Renders one local variable dump: a map of name to value tree. */
export function ValueTree({ data }: { data: Record<string, unknown> }) {
  const entries = Object.entries(data)
  if (entries.length === 0) {
    return <p className="text-xs text-muted-foreground">No frame values were captured.</p>
  }
  return (
    <div className="space-y-1">
      {entries.map(([name, value]) => {
        const node = asValueNode(value)
        if (!node) {
          return (
            <div key={name} className="font-mono text-xs text-muted-foreground">
              {name}: {JSON.stringify(value)} (not a value tree)
            </div>
          )
        }
        return <ValueRow key={name} node={{ ...node, key: name }} depth={0} />
      })}
    </div>
  )
}
