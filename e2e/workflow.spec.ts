import { test, expect } from '@playwright/test'
import type { Page, Route } from '@playwright/test'

const HASH = 'tzxUHiUwvlT3Rq44OZJFshjw8vWVD9ZTq3vb/Am2Gdo='
const SENDER = 'g1d8yap89zasfcpfhvr7mrgqlsgve4zyw46pfzau'
const REALM = 'gno.land/r/demo/rlbank'
const RECON_ID = 'a1b2c3d4e5f60718293a4b5c6d7e8f90'
const TRACE_ID = 'tx-abcdef0123456789-m0'
const LOCAL_SECRET_PATH = '/tmp/secret-local-root-do-not-show'

function json(route: Route, body: unknown, status = 200) {
  return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
}

function transaction(overrides: Record<string, unknown> = {}) {
  return {
    hash: HASH,
    hashHex: 'ABCDEF0123456789ABCDEF0123456789',
    network: 'mainnet',
    chainId: 'dev',
    status: 'success',
    block: {
      height: 123,
      time: '2026-01-01T00:00:00Z',
      hash: 'blockhash',
      chainId: 'dev',
      proposerAddress: null,
      numTxs: 1,
      source: 'block',
    },
    index: 0,
    gasWanted: '1000000',
    gasUsed: '250000',
    fee: [{ amount: '1000000', denom: 'ugnot' }],
    signers: [SENDER],
    signerVerification: 'not-verified',
    signatureCount: 1,
    messages: [
      {
        index: 0,
        typeUrl: '/vm.m_call',
        kind: 'call',
        label: 'm_call',
        sender: SENDER,
        realmPath: REALM,
        functionName: 'Deposit',
        args: ['10'],
        coins: [],
        partial: false,
      },
    ],
    events: [{ type: 'Transfer', pkgPath: REALM, func: 'Deposit', attrs: [{ key: 'amount', value: '10' }] }],
    logs: [{ index: 0, kind: 'message', raw: 'msg:0,success:true' }],
    error: null,
    execution: { id: 'tx', kind: 'transaction', label: 'tx', status: 'success', evidence: 'signed-tx', children: [] },
    balances: [
      {
        address: SENDER,
        denom: 'ugnot',
        before: '100',
        after: '90',
        delta: '-10',
        source: 'bank-at-height',
      },
    ],
    accounts: [{ address: SENDER, accountNumber: '1', sequence: '2', source: 'auth-query' }],
    realms: [{ path: REALM, exists: true, source: 'qpkg_json' }],
    rawTxBase64: null,
    rawResult: null,
    memo: null,
    evidence: {
      transaction: 'decoded-tx',
      messages: 'decoded-tx',
      events: 'tx-result',
      block: 'block',
      balances: 'on-chain',
      accounts: 'on-chain',
      realms: 'on-chain',
    },
    warnings: ['Historical chain state is limited.'],
    ...overrides,
  }
}

function sources() {
  return {
    hash: HASH,
    network: 'mainnet',
    checkedAt: '2026-01-01T00:00:00Z',
    traceAvailable: false,
    warnings: [],
    realms: [
      {
        path: REALM,
        roles: ['call'],
        existsOnChain: true,
        namedValues: ['Reserve'],
        functions: ['Deposit'],
        functionSignatures: [
          {
            name: 'Deposit',
            params: [
              { name: 'cur', type: '.uverse.realm' },
              { name: 'amount', type: 'int' },
            ],
          },
        ],
        source: {
          status: 'verified-transaction-height',
          provenance: 'qfile-tx-height',
          checkedHeight: 123,
          attemptedHeights: [123, 122, null],
          mismatchedFiles: [],
          functionLocations: { Deposit: [{ file: 'rlbank.gno', line: 3 }] },
          notes: ['Local source matched vm/qfile queried at the transaction block height.'],
          files: [
            {
              file: 'rlbank.gno',
              localSha256: 'a'.repeat(64),
              chainSha256: 'a'.repeat(64),
              localBytes: 120,
              chainBytes: 120,
              status: 'verified-transaction-height',
              localDir: LOCAL_SECRET_PATH,
              localProvenance: 'default-root',
              checkedHeight: 123,
            },
          ],
        },
      },
    ],
  }
}

function readiness(localAvailable = true) {
  return {
    hash: HASH,
    network: 'mainnet',
    checkedAt: '2026-01-01T00:00:00Z',
    localEngine: {
      available: localAvailable,
      reason: localAvailable
        ? null
        : 'Local GnoVM reconstruction is not available on the hosted build.',
      executionMode: localAvailable ? 'local-child' : 'unavailable',
    },
    messages: [
      {
        messageIndex: 0,
        kind: 'call',
        status: 'reproduction-ready',
        reasonCode: null,
        reason: null,
        canRun: true,
        target: {
          realmPath: REALM,
          functionName: 'Deposit',
          args: ['10'],
          sender: SENDER,
          coins: [],
        },
        assumptions: [
          'LOCAL REPRODUCTION: this run uses the local GnoVM and fixture state, not the historical chain state.',
          'Missing historical state: package storage, prior transactions and bank balances are local defaults, not the state at this block.',
        ],
        missing: [],
      },
    ],
    defaultMessageIndex: 0,
    historicalState: {
      overall: 'partial',
      checks: [
        { dimension: 'source', status: 'available', detail: 'Chain source bytes were queried (qfile-tx-height).' },
        {
          dimension: 'package-state',
          status: 'unavailable',
          detail: 'Full VM storage at the transaction height is not available.',
        },
        { dimension: 'signer-auth', status: 'partial', detail: 'Account number/sequence came from RPC queries.' },
        { dimension: 'call-stack', status: 'unavailable', detail: 'The node does not expose the local call stack.' },
      ],
    },
    assumptions: [
      'LOCAL REPRODUCTION: this run uses the local GnoVM and fixture state, not the historical chain state.',
    ],
    warnings: [],
    latestReconstruction: null,
  }
}

function record(overrides: Record<string, unknown> = {}) {
  return {
    formatVersion: 1,
    reconstructionId: RECON_ID,
    txHash: HASH,
    txHashHex: 'ABCDEF0123456789ABCDEF0123456789',
    network: 'mainnet',
    messageIndex: 0,
    traceId: TRACE_ID,
    status: 'completed',
    resultStatus: 'success',
    source: 'local-reproduction',
    historicalReplay: false,
    executionMode: 'call',
    startedAt: '2026-01-01T00:00:00.000Z',
    finishedAt: '2026-01-01T00:00:01.000Z',
    durationMs: 900,
    inputs: {
      package: REALM,
      function: 'Deposit',
      args: ['10'],
      caller: SENDER,
      callerVerification: 'not-verified',
      coins: [],
      blockHeight: 123,
      blockTimestamp: '2026-01-01T00:00:00Z',
    },
    sourceEvidence: {
      package: REALM,
      provenance: 'qfile-tx-height',
      verification: 'verified-transaction-height',
      checkedHeight: 123,
      files: [
        {
          file: 'rlbank.gno',
          localSha256: 'a'.repeat(64),
          chainSha256: 'a'.repeat(64),
          status: 'verified-transaction-height',
          localProvenance: 'default-root',
        },
      ],
    },
    metered: true,
    gasUsed: 12345,
    gasLimit: 10000000,
    outOfGas: false,
    panicked: false,
    error: null,
    assumptions: [
      'LOCAL REPRODUCTION: this run uses the local GnoVM and fixture state, not the historical chain state.',
      'Missing historical state: package storage is a local default.',
    ],
    limits: { maxSteps: 100000, gasLimit: 10000000, timeoutMs: 45000 },
    traceAvailable: true,
    ...overrides,
  }
}

function comparison(reconstructionId: string | null) {
  const side = (source: string) => ({
    source,
    available: true,
    value: { note: 'fixture value' },
    evidence: [{ type: 'local-vm', ref: 'trace:run-meta', detail: 'fixture evidence' }],
  })
  const item = (dimension: string, result: string, explanation: string) => ({
    dimension,
    result,
    explanation,
    historical: side('decoded-tx'),
    local: side('local-reproduction'),
    method: 'field comparison',
    confidence: 'strong',
    missing: [],
    notes: [],
  })
  return {
    hash: HASH,
    network: 'mainnet',
    traceId: TRACE_ID,
    localAvailable: true,
    localReproduction: true,
    reconstructionId,
    historicalReplay: false,
    missingHistoricalState: ['Full VM storage at the transaction height is not available.'],
    mismatches: [],
    warnings: [],
    items: [
      item('inputs', 'exact', 'Decoded call inputs match recorded local inputs.'),
      item('source', 'exact', 'Source SHA-256 digest matches chain evidence.'),
      item('calls', 'partial', 'Event log and local call record are different evidence kinds.'),
      item('state', 'partial', 'Named values overlap; hidden storage is not available.'),
      item('errors', 'partial', 'Both runs succeeded; historical result evidence is partial.'),
      item('gas', 'partial', 'Local metered gas is not historical gas.'),
    ],
  }
}

function traceBundle(legacy = false) {
  return {
    traceId: legacy ? 'legacy-trace' : TRACE_ID,
    dir: '/tmp/hidden-dir',
    files: [
      {
        filename: 'tx_0_main.json',
        traceId: legacy ? 'legacy-trace' : TRACE_ID,
        instructionNumber: 0,
        program: 'main',
        depth: 0,
        nodes: [
          {
            instruction: 0,
            step: { file: 'rlbank.gno', line: 3, call: true, function: 'Deposit', realm: REALM },
            children: [],
          },
        ],
      },
    ],
    errorData: null,
    errorSource: null,
    opLogs: [],
    stateDiffs: [],
    callEvents: [],
    runMeta: legacy
      ? {
          formatVersion: 1,
          traceId: 'legacy-trace',
          package: REALM,
          instruction: 0,
          metered: false,
          gasLimit: 0,
          gasUsed: 0,
          steps: 1,
          sections: 1,
          engine: 'gnolens',
          version: 'test',
        }
      : {
          formatVersion: 1,
          traceId: TRACE_ID,
          package: REALM,
          instruction: 0,
          metered: true,
          gasLimit: 10000000,
          gasUsed: 12345,
          steps: 1,
          sections: 1,
          engine: 'gnolens',
          version: 'test',
          executionMode: 'call',
          source: 'local-reproduction',
          localReproduction: true,
          historicalReplay: false,
          assumptions: ['LOCAL REPRODUCTION: fixture state, not historical chain state.'],
          txHash: HASH,
          network: 'mainnet',
          reconstructionId: RECON_ID,
        },
    integrity: { manifest: false, formatVersion: 0, verified: 0, mismatched: [] },
    warnings: [],
  }
}

async function mockWorkflow(
  page: Page,
  options: {
    unsupported?: boolean
    localEngineAvailable?: boolean
    comparisonRequests?: string[]
  } = {},
) {
  const tx = options.unsupported
    ? transaction({
        messages: [
          {
            index: 0,
            typeUrl: '/bank.MsgSend',
            kind: 'send',
            label: 'bank send',
            sender: SENDER,
            coins: [{ amount: '10', denom: 'ugnot' }],
            partial: false,
          },
        ],
      })
    : transaction()
  const src = options.unsupported ? { ...sources(), realms: [] } : sources()
  const ready = options.unsupported
    ? {
        ...readiness(true),
        localEngine: { available: true, reason: null, executionMode: 'local-child' },
        messages: [
          {
            messageIndex: 0,
            kind: 'send',
            status: 'unsupported-transaction-type',
            reasonCode: 'bank-send-unsupported',
            reason: 'Bank send messages are not supported by the local GnoVM reconstruction engine. Only m_call is supported.',
            canRun: false,
            target: { realmPath: null, functionName: null, args: null, sender: SENDER, coins: [{ amount: '10', denom: 'ugnot' }] },
            assumptions: ['No local execution was performed for this message.'],
            missing: ['local-execution-unsupported'],
          },
        ],
        historicalState: {
          overall: 'unavailable',
          checks: [{ dimension: 'source', status: 'unavailable', detail: 'No realm source target was identified.' }],
        },
        assumptions: [],
      }
    : readiness(options.localEngineAvailable !== false)

  await page.route(
    (url) => url.pathname === '/api/transaction',
    (route) => json(route, { data: tx, cached: false }),
  )
  await page.route(
    (url) => url.pathname === '/api/transaction/sources',
    (route) => json(route, src),
  )
  await page.route(
    (url) => url.pathname === '/api/transaction/source-file',
    (route) =>
      json(route, {
        realm: REALM,
        file: 'rlbank.gno',
        text: 'package rlbank\n\nfunc Deposit(cur realm, amount int) {\n\tReserve += amount\n}\n',
        bytes: 70,
        source: 'chain',
        provenance: 'qfile-tx-height',
        checkedHeight: 123,
      }),
  )
  let pollCount = 0
  await page.route(
    (url) => url.pathname === '/api/transaction/reconstruction',
    (route) => {
      if (route.request().method() === 'POST') {
        return json(
          route,
          {
            reconstructionId: RECON_ID,
            status: 'queued',
            traceId: TRACE_ID,
            messageIndex: 0,
            record: record({ status: 'queued', resultStatus: 'pending', traceAvailable: false, gasUsed: null, finishedAt: null, durationMs: null }),
          },
          202,
        )
      }
      return json(route, ready)
    },
  )
  await page.route(
    (url) => url.pathname === `/api/transaction/reconstruction/${RECON_ID}`,
    (route) => {
      pollCount += 1
      return json(route, {
        reconstructionId: RECON_ID,
        status: pollCount > 1 ? 'completed' : 'running',
        traceId: TRACE_ID,
        traceAvailable: pollCount > 1,
        record: pollCount > 1 ? record() : record({ status: 'running', resultStatus: 'pending', traceAvailable: false }),
        warnings: [],
      })
    },
  )
  await page.route(
    (url) => url.pathname === '/api/transaction/comparison',
    (route) => {
      options.comparisonRequests?.push(route.request().url())
      return json(route, comparison(route.request().url().includes('reconstructionId=') ? RECON_ID : null))
    },
  )
  await page.route(
    (url) => url.pathname === '/api/debug/packages',
    (route) =>
      json(route, {
        packages: [
          {
            id: 'rlbank',
            pkgPath: REALM,
            files: [{ pkgPath: REALM, file: 'rlbank.gno', lines: 12 }],
          },
        ],
      }),
  )
}

for (const viewport of [
  { name: 'desktop', width: 1280, height: 900 },
  { name: 'mobile', width: 390, height: 844 },
]) {
  test(`complete transaction to reconstruction to comparison workflow (${viewport.name})`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height })
    const comparisonRequests: string[] = []
    await mockWorkflow(page, { comparisonRequests })

    await page.goto(`/transaction/${encodeURIComponent(HASH)}?network=mainnet`)
    await expect(page.getByRole('heading', { name: 'Transaction intelligence' })).toBeVisible()
    await expect(page.getByText('signer verification: not verified')).toBeVisible()
    await expect(page.getByText('decoded from transaction bytes')).toBeVisible()

    await page.getByRole('tab', { name: /Messages & evidence/ }).click()
    await expect(page.getByText(/Transfer gno\.land\/r\/demo\/rlbank\.Deposit/)).toBeVisible()
    await expect(page.getByText(/delta -10/)).toBeVisible()

    await page.getByRole('tab', { name: 'Source' }).click()
    await expect(page.getByText(REALM).first()).toBeVisible()
    await expect(page.getByText('a'.repeat(64)).first()).toBeVisible()
    await expect(page.getByText(LOCAL_SECRET_PATH)).toHaveCount(0)
    await page.getByRole('button', { name: 'View source' }).click()
    await expect(page.getByText('package rlbank')).toBeVisible()
    await expect(page.getByText(/provenance: qfile-tx-height/)).toBeVisible()
    await expect(page.getByText(LOCAL_SECRET_PATH)).toHaveCount(0)
    await page.getByRole('button', { name: 'rlbank.gno:3' }).click()
    await expect(page.getByText('Reserve += amount')).toBeVisible()

    await page.getByRole('tab', { name: 'Reconstruction' }).click()
    await expect(page.getByTestId('reconstruction-panel')).toBeVisible()
    await expect(page.getByText('LOCAL REPRODUCTION').first()).toBeVisible()
    await expect(page.getByText('Full VM storage at the transaction height is not available.')).toBeVisible()
    const runButton = page.getByRole('button', { name: 'Run local reproduction' })
    await expect(runButton).toBeEnabled()
    await runButton.click()

    await expect(page.getByTestId('reconstruction-record')).toBeVisible()
    await expect(page.getByTestId('reconstruction-record').getByText('LOCAL REPRODUCTION', { exact: true })).toBeVisible()
    await expect(page.getByText('completed').first()).toBeVisible({ timeout: 10000 })
    const traceLink = page.getByRole('link', { name: /Open trace in Phase 3 analysis tabs/ })
    await expect(traceLink).toHaveAttribute('href', `/trace/${TRACE_ID}`)
    const debugLink = page.getByRole('link', { name: /Open this reconstruction context in the local debugger/ })
    await expect(debugLink).toHaveAttribute('href', `/debug?reconstruction=${RECON_ID}`)

    await page.getByRole('button', { name: 'View comparison' }).click()
    await expect(page.getByTestId('comparison-panel')).toBeVisible()
    await expect(page.getByText('Historical evidence vs local reproduction')).toBeVisible()
    await expect(page.getByTestId('comparison-reconstruction-id')).toHaveText(RECON_ID)
    await expect(page.getByText('Decoded call inputs match recorded local inputs.')).toBeVisible()
    await expect(page.getByText('Local metered gas is not historical gas.')).toBeVisible()
    await expect(page.getByText('Full VM storage at the transaction height is not available.')).toBeVisible()
    expect(comparisonRequests.some((url) => url.includes(`reconstructionId=${RECON_ID}`))).toBe(true)

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    )
    expect(overflow).toBeLessThanOrEqual(1)

    const comparisonDebugLink = page.getByRole('link', { name: /Open linked reconstruction in debugger/ })
    await expect(comparisonDebugLink).toHaveAttribute('href', `/debug?reconstruction=${RECON_ID}`)
    await comparisonDebugLink.click()
    await expect(page).toHaveURL(new RegExp(`/debug\\?reconstruction=${RECON_ID}`))
    await expect(page.getByText('LOCAL REPRODUCTION context')).toBeVisible()
    await expect(page.getByText(/Target:/)).toContainText(`${REALM}.Deposit`)
    await expect(page.getByLabel('Package')).toHaveValue('rlbank')
    const debugOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    )
    expect(debugOverflow).toBeLessThanOrEqual(1)
  })

  test(`unsupported bank-send state is clear (${viewport.name})`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height })
    await mockWorkflow(page, { unsupported: true })
    await page.goto(`/transaction/${encodeURIComponent(HASH)}?network=mainnet&tab=reconstruction`)
    await expect(page.getByText('unsupported transaction type').first()).toBeVisible()
    await expect(page.getByText(/Bank send messages are not supported/).first()).toBeVisible()
    await expect(page.getByRole('button', { name: 'Run local reproduction' })).toBeDisabled()
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    )
    expect(overflow).toBeLessThanOrEqual(1)
  })
}

test('unavailable local engine shows hosted message and disabled run control', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 800 })
  await mockWorkflow(page, { localEngineAvailable: false })
  await page.goto(`/transaction/${encodeURIComponent(HASH)}?network=mainnet&tab=reconstruction`)
  await expect(page.getByText('local engine unavailable')).toBeVisible()
  await expect(page.getByText(/not available on the hosted build/).first()).toBeVisible()
  await expect(page.getByRole('button', { name: 'Run local reproduction' })).toBeDisabled()
})

test('transaction lookup error does not fabricate a result', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.route(
    (url) => url.pathname === '/api/transaction',
    (route) => json(route, { error: 'TX_NOT_FOUND', message: 'Transaction not found on this network.' }, 404),
  )
  await page.goto(`/transaction/${encodeURIComponent(HASH)}?network=mainnet`)
  await expect(page.getByText('Cannot read this transaction')).toBeVisible()
  await expect(page.getByText('Transaction not found on this network.')).toBeVisible()
  await expect(page.getByText(/RealmLens did not invent a result/)).toBeVisible()
})

test('legacy trace without reconstruction metadata still loads its analysis tabs', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.route(
    (url) => url.pathname === '/api/trace/legacy-trace',
    (route) => json(route, traceBundle(true)),
  )
  await page.goto('/trace/legacy-trace')
  await expect(page.getByText('Execution Trace')).toBeVisible()
  await expect(page.getByText('local GnoVM recording')).toBeVisible()
  await expect(page.getByText('no run metadata')).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Gas Profiler', exact: true })).toBeVisible()
  await expect(page.getByText('LOCAL REPRODUCTION')).toHaveCount(0)
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  )
  expect(overflow).toBeLessThanOrEqual(1)
})

test('reconstruction trace opens Phase 3 tabs and links back to transaction and debugger', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.route(
    (url) => url.pathname === `/api/trace/${TRACE_ID}`,
    (route) => json(route, traceBundle(false)),
  )
  await page.goto(`/trace/${TRACE_ID}`)
  await expect(page.getByText('LOCAL REPRODUCTION').first()).toBeVisible()
  await expect(page.getByText(/Mode:/)).toBeVisible()
  const back = page.getByRole('link', { name: /Back to transaction reconstruction/ }).first()
  await expect(back).toHaveAttribute(
    'href',
    `/transaction/${encodeURIComponent(HASH)}?network=mainnet&tab=reconstruction`,
  )
  const debug = page.getByRole('link', { name: /Open reconstruction in debugger/ })
  await expect(debug).toHaveAttribute('href', `/debug?reconstruction=${RECON_ID}`)
  await expect(page.getByRole('link', { name: 'Gas Profiler', exact: true })).toBeVisible()
})
