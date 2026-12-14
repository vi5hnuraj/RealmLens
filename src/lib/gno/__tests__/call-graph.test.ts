import { describe, expect, it } from 'vitest'
import { buildCallGraph } from '../call-graph'
import type { TraceFile, TraceNode } from '@/types/trace'

const step = (realm: string | undefined, call: boolean, fn: string | null) => ({
  file: 'main.gno',
  line: 7,
  call,
  function: fn,
  ...(realm ? { realm } : {}),
})

const node = (realm: string | undefined, call: boolean, fn: string | null, children: TraceNode[] = []): TraceNode => ({
  instruction: 0,
  step: step(realm, call, fn),
  children,
})

const file = (program: string, nodes: TraceNode[]): TraceFile => ({
  filename: `${program}_0.json`,
  traceId: 'tx',
  instructionNumber: 0,
  program,
  depth: 0,
  nodes,
})

describe('buildCallGraph', () => {
  it('records one real boundary per crossed realm call', () => {
    const graph = buildCallGraph([
      file('gno.land~r~demo~rlmain', [
        node('gno.land/r/demo/rlmain', true, 'depositTwice', [
          node('gno.land/r/demo/rlbank', true, 'Deposit'),
          node('gno.land/r/demo/rlbank', true, 'Deposit'),
        ]),
      ]),
    ])
    expect(graph.edges).toEqual([
      {
        from: 'gno.land/r/demo/rlmain',
        to: 'gno.land/r/demo/rlbank',
        calls: 2,
        file: 'main.gno',
        line: 7,
      },
    ])
    expect(graph.nodes.map((n) => n.realm)).toEqual([
      'gno.land/r/demo/rlbank',
      'gno.land/r/demo/rlmain',
    ])
    expect(graph.entry).toEqual(['gno.land/r/demo/rlmain'])
  })

  it('does not invent an edge inside one package', () => {
    const graph = buildCallGraph([
      file('gno.land~r~demo~a', [
        node('gno.land/r/demo/a', true, 'main', [node('gno.land/r/demo/a', false, 'bump')]),
      ]),
    ])
    expect(graph.edges).toEqual([])
    expect(graph.nodes).toHaveLength(1)
    expect(graph.nodes[0]?.realm).toBe('gno.land/r/demo/a')
  })
})
