import Anthropic from '@anthropic-ai/sdk'
import type { Diagnosis, DiagnosisEvidence } from '@/types/diagnosis'
import type { GnoTransaction } from '@/types/gno'
import { getErrorHints } from './gno/errors'

/**
 * AI diagnosis.
 *
 * Keys stay on the server. If no model key is configured, or the model fails,
 * the app returns the rule-based hint instead and marks it as a fallback.
 * The model only sees data we already fetched from the chain and is told never
 * to invent hashes, realm paths or error codes.
 */

const SYSTEM_PROMPT = `You are a Gno.land smart-contract debugging expert. You know:
- Gno is an interpreted subset of Go that runs on the Gno.land L1.
- Realms are stateful packages under gno.land/r/..., pure packages under gno.land/p/...
- Transactions are std.Tx with messages: /vm.m_call (realm call), /vm.m_addpkg
  (deploy), /vm.m_run (script), /bank.MsgSend (coin transfer).
- A transaction runs its messages in order and stops at the first failure.
- Errors come from the Gno VM: PanicError (abort), InvalidPkgPathError,
  InvalidArgsError, TypeCheckError, OutOfGasError, InsufficientCoinsError.
- Gas is paid in ugnot (1 GNOT = 1,000,000 ugnot).
- The RPC gives per-message results and events. It does NOT give a VM call stack,
  CPI trees, compute units, or account metas. Never claim those exist.

You receive a JSON object with only real chain data. Respond with ONLY a JSON object:

{
  "rootCause": "one direct sentence",
  "technicalDetail": "2-3 sentences grounded in the given logs",
  "failedRealm": "string or null (must appear in the input)",
  "failedFunction": "string or null (must appear in the input)",
  "errorCode": "string or null (only copy what appears in the input)",
  "suggestedFix": "concrete next step for the developer",
  "codeSnippet": "short Gno snippet or null",
  "docsUrl": "https://docs.gno.land/... or null",
  "severity": "error" | "warning" | "info",
  "confidence": "high" | "medium" | "low"
}

Rules:
- Use only facts present in the input. If something is not there, say so.
- If the transaction succeeded, set severity to "info" and describe what ran.
- If the input has no execution error, do not invent one.
- Keep codeSnippet under 12 lines and write Gno, not Go or Rust.
- Prefer confidence "low" over guessing.`

export function buildEvidence(tx: GnoTransaction): DiagnosisEvidence {
  return {
    hash: tx.hash,
    network: tx.network,
    status: tx.status,
    errorType: tx.error?.type ?? null,
    errorMessage: tx.error?.message ?? null,
    rawLog: (tx.error?.detail ?? '').slice(0, 4000),
    messages: tx.messages.map((message) => ({
      kind: message.kind,
      realmPath: message.realmPath,
      functionName: message.functionName,
      args: message.args?.slice(0, 10),
      sender: message.sender,
    })),
    events: tx.events.slice(0, 20).map((event) => ({
      type: event.type,
      pkgPath: event.pkgPath,
      attrs: event.attrs.slice(0, 10),
    })),
    gasUsed: tx.gasUsed,
    gasWanted: tx.gasWanted,
    balances: tx.balances.slice(0, 12).map((balance) => ({
      address: balance.address,
      denom: balance.denom,
      before: balance.before,
      after: balance.after,
    })),
  }
}

function stripMarkdownFences(text: string): string {
  return text
    .replace(/^\s*```(?:json)?\s*/i, '')
    .replace(/\s*```\s*$/i, '')
    .trim()
}

function normalizeModelOutput(raw: unknown): Omit<Diagnosis, 'generatedAt'> | null {
  if (!raw || typeof raw !== 'object') return null
  const record = raw as Record<string, unknown>

  const rootCause = typeof record.rootCause === 'string' ? record.rootCause.trim() : ''
  const technicalDetail =
    typeof record.technicalDetail === 'string' ? record.technicalDetail.trim() : ''
  const suggestedFix =
    typeof record.suggestedFix === 'string' ? record.suggestedFix.trim() : ''
  if (!rootCause || !suggestedFix) return null

  const severity =
    record.severity === 'warning' || record.severity === 'info' ? record.severity : 'error'
  const confidence =
    record.confidence === 'high' || record.confidence === 'medium'
      ? record.confidence
      : 'low'

  const str = (value: unknown): string | null =>
    typeof value === 'string' && value.trim() ? value.trim() : null

  return {
    rootCause,
    technicalDetail,
    failedRealm: str(record.failedRealm),
    failedFunction: str(record.failedFunction),
    errorCode: str(record.errorCode),
    suggestedFix,
    codeSnippet: str(record.codeSnippet),
    docsUrl: str(record.docsUrl),
    severity,
    confidence,
    inference: true,
  }
}

export function fallbackDiagnosis(tx: GnoTransaction, reason: string): Diagnosis {
  const hints = getErrorHints(tx.error)

  if (hints) {
    return {
      rootCause: hints.summary,
      technicalDetail: [
        tx.error?.type ? `Node error type: ${tx.error.type}.` : '',
        tx.error?.message ? `Node message: ${tx.error.message}` : '',
        reason,
      ]
        .filter(Boolean)
        .join(' '),
      failedRealm: tx.messages.find((m) => m.realmPath)?.realmPath ?? null,
      failedFunction: tx.messages.find((m) => m.functionName)?.functionName ?? null,
      errorCode: tx.error?.type ?? null,
      suggestedFix: hints.nextSteps.join(' '),
      docsUrl: hints.docsUrl,
      severity: tx.status === 'failed' ? 'error' : 'info',
      confidence: 'low',
      inference: true,
      fallback: true,
      generatedAt: new Date().toISOString(),
    }
  }

  return {
    rootCause:
      tx.status === 'failed'
        ? 'The transaction failed and no rule matched this error.'
        : 'The transaction succeeded.',
    technicalDetail: [
      tx.status === 'failed'
        ? `The node reported ${tx.error?.type ?? 'an error'}: ${tx.error?.message ?? 'no message'}.`
        : `Executed ${tx.messages.length} message(s) using ${tx.gasUsed ?? 'unknown'} gas.`,
      reason,
    ].join(' '),
    failedRealm: null,
    failedFunction: null,
    errorCode: tx.error?.type ?? null,
    suggestedFix:
      tx.status === 'failed'
        ? 'Read the raw log in the developer view and reproduce the call on gnodev.'
        : 'No action needed.',
    severity: tx.status === 'failed' ? 'error' : 'info',
    confidence: 'low',
    inference: true,
    fallback: true,
    generatedAt: new Date().toISOString(),
  }
}

export function isModelConfigured(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY || process.env.OPENAI_API_KEY)
}

async function callAnthropic(evidence: DiagnosisEvidence): Promise<unknown> {
  const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY })
  const model = process.env.AI_MODEL || 'claude-sonnet-4-20250514'
  const response = await client.messages.create({
    model,
    max_tokens: 1200,
    temperature: 0,
    system: SYSTEM_PROMPT,
    messages: [{ role: 'user', content: JSON.stringify(evidence, null, 2) }],
  })
  const block = response.content.find((entry) => entry.type === 'text')
  if (!block || block.type !== 'text') throw new Error('empty model response')
  return JSON.parse(stripMarkdownFences(block.text))
}

async function callOpenAiCompatible(evidence: DiagnosisEvidence): Promise<unknown> {
  const baseUrl = (process.env.AI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '')
  const model = process.env.AI_MODEL || 'gpt-4o-mini'
  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
    },
    body: JSON.stringify({
      model,
      temperature: 0,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: JSON.stringify(evidence, null, 2) },
      ],
    }),
    signal: AbortSignal.timeout(45_000),
  })
  if (!response.ok) throw new Error(`model endpoint returned ${response.status}`)
  const data = (await response.json()) as {
    choices?: Array<{ message?: { content?: string } }>
  }
  const text = data.choices?.[0]?.message?.content
  if (!text) throw new Error('empty model response')
  return JSON.parse(stripMarkdownFences(text))
}

export async function generateDiagnosis(tx: GnoTransaction): Promise<Diagnosis> {
  const evidence = buildEvidence(tx)

  if (!isModelConfigured()) {
    return fallbackDiagnosis(tx, 'No AI key is configured on the server, so this is a rule-based hint.')
  }

  try {
    const raw = process.env.ANTHROPIC_API_KEY
      ? await callAnthropic(evidence)
      : await callOpenAiCompatible(evidence)
    const normalized = normalizeModelOutput(raw)
    if (!normalized) throw new Error('model output did not match the schema')

    return {
      ...normalized,
      generatedAt: new Date().toISOString(),
      model: process.env.AI_MODEL || (process.env.ANTHROPIC_API_KEY ? 'claude' : 'openai'),
    }
  } catch (error) {
    const reason =
      error instanceof Error ? `Model call failed: ${error.message}.` : 'Model call failed.'
    return fallbackDiagnosis(tx, reason)
  }
}
