import type { Metadata } from 'next'
import DebugWorkspace from '@/components/debug/debug-workspace'

export const metadata: Metadata = {
  title: 'RealmLens Debugger',
  description: 'Interactive local GnoVM debugging with real breakpoints and stepping',
}

export default function DebugPage() {
  return <DebugWorkspace />
}
