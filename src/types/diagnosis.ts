export interface Diagnosis {
  rootCause: string
  technicalDetail: string
  failedRealm?: string | null
  failedFunction?: string | null
  errorCode?: string | null
  suggestedFix: string
  codeSnippet?: string | null
  docsUrl?: string | null
  severity: 'error' | 'warning' | 'info'
  confidence: 'high' | 'medium' | 'low'
  /** Always true for model output: the UI shows the label next to it. */
  inference?: boolean
  generatedAt: string
  model?: string
  /** Set when the model was unavailable and a rule-based hint was used. */
  fallback?: boolean
}

export interface DiagnosisEvidence {
  hash: string
  network: string
  status: 'success' | 'failed'
  errorType: string | null
  errorMessage: string | null
  rawLog: string
  messages: Array<{
    kind: string
    realmPath?: string
    functionName?: string
    args?: string[]
    sender?: string
  }>
  events: Array<{ type: string; pkgPath: string; attrs: Array<{ key: string; value: string }> }>
  gasUsed: string | null
  gasWanted: string | null
  balances: Array<{ address: string; denom: string; before: string | null; after: string | null }>
}
