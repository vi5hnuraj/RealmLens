// Captures real screenshots of the running RealmLens app for the demo video.
// Usage: node artifacts/demo/capture.mjs [baseUrl]
import { chromium } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'

const const BASE = process.argv[2] ?? 'http://127.0.0.1:3010'
const OUT = process.env.DEMO_FRAMES ?? '/tmp/realmlens-demo-frames'
const HASH = 'tzxUHiUwvlT3Rq44OZJFshjw8vWVD9ZTq3vb/Am2Gdo='
const RECON = '9414bc8d41766830a6cb46a6458de240'
const TRACE = 'tx-b73c541e2530be54-m0'
// REALM defined inline for scene descriptions only

fs.mkdirSync(OUT, { recursive: true })

const browser = await chromium.launch()
const context = await browser.newContext({
  viewport: { width: 1536, height: 864 },
  deviceScaleFactor: 2,
  colorScheme: 'dark',
})
const page = await context.newPage()
page.setDefaultTimeout(30000)

const consoleErrors = []
page.on('console', (m) => {
  if (m.type() === 'error') consoleErrors.push(m.text())
})

async function installCursor() {
  await page.evaluate(() => {
    if (document.getElementById('__demo_cursor')) return
    const style = document.createElement('style')
    style.textContent = `
      #__demo_cursor { position: fixed; width: 22px; height: 22px; border-radius: 50%;
        background: rgba(56,189,248,0.35); border: 2px solid #7dd3fc;
        box-shadow: 0 0 0 4px rgba(56,189,248,0.18), 0 2px 8px rgba(0,0,0,0.5);
        z-index: 2147483647; pointer-events: none; transform: translate(-50%,-50%);
        transition: left 180ms ease-out, top 180ms ease-out; }
      nextjs-portal { display: none !important; }
    `
    document.head.appendChild(style)
    const dot = document.createElement('div')
    dot.id = '__demo_cursor'
    dot.style.left = '50%'
    dot.style.top = '50%'
    document.body.appendChild(dot)
  })
}

async function moveCursor(locator) {
  const box = await locator.boundingBox()
  if (!box) return
  await page.evaluate(
    ({ x, y }) => {
      const dot = document.getElementById('__demo_cursor')
      if (dot) {
        dot.style.left = `${x}px`
        dot.style.top = `${y}px`
      }
    },
    { x: box.x + box.width / 2, y: box.y + box.height / 2 },
  )
  await page.waitForTimeout(260)
}

async function shot(name) {
  await page.waitForTimeout(350)
  await page.screenshot({ path: path.join(OUT, `${name}.png`) })
  console.log('shot', name)
}

async function click(locator) {
  await moveCursor(locator)
  await locator.click()
  await page.waitForTimeout(500)
}

// ---------- Scene 1: Home ----------
await page.goto(`${BASE}/`, { waitUntil: 'networkidle' })
await installCursor()
await shot('s1-home')

// ---------- Scene 2: Interactive debugger (real local GnoVM) ----------
await page.goto(`${BASE}/debug?reconstruction=${RECON}`, { waitUntil: 'networkidle' })
await installCursor()
await page.getByText('LOCAL REPRODUCTION context').waitFor()
await shot('s2-debug-context')

// Use plain debugger for the debugstep package demo.
await page.goto(`${BASE}/debug`, { waitUntil: 'networkidle' })
await installCursor()
const select = page.getByLabel('Package')
await select.waitFor()
await click(select)
await select.selectOption('debugstep')
await page.waitForTimeout(400)
await shot('s2-debug-picker')

const startBtn = page.getByRole('button', { name: 'Start debugging' })
await click(startBtn)
await page.getByText('paused').first().waitFor()
await page.waitForTimeout(700)
await shot('s2-debug-paused')

// Add breakpoint at line 20 (sum := add(x, y))
await page.getByText('func main()').waitFor()
await page.waitForTimeout(600)
const bp = page.getByLabel('Add breakpoint at line 20')
await bp.waitFor({ state: 'attached' })
await bp.evaluate((el) => el.scrollIntoView({ block: 'center' }))
await page.waitForTimeout(300)
await moveCursor(bp)
await bp.evaluate((el) => el.click())
await page.waitForTimeout(700)
await shot('s2-debug-breakpoint-set')

await click(page.getByRole('button', { name: 'Continue' }))
await page.waitForTimeout(900)
await shot('s2-debug-breakpoint-hit')

await click(page.getByRole('button', { name: 'Step Into' }))
await page.waitForTimeout(800)
await shot('s2-debug-step-inside-main')
await click(page.getByRole('button', { name: 'Step Into' }))
await page.waitForTimeout(900)
await shot('s2-debug-step-into')

// Show a composite variable if present, or select frame 1.
const frameBtn = page.locator('button', { hasText: /add/ }).first()
if (await frameBtn.count()) {
  await click(frameBtn)
  await shot('s2-debug-frame-vars')
}

// Stop and close the session.
const stopBtn = page.getByRole('button', { name: /^(Stop|Close session)$/ })
if (await stopBtn.count()) {
  await stopBtn.first().click().catch(() => {})
  await page.waitForTimeout(600)
}

// ---------- Scene 3: Transaction intelligence ----------
await page.goto(`${BASE}/transaction/${encodeURIComponent(HASH)}?network=mainnet`, {
  waitUntil: 'networkidle',
})
await installCursor()
await page.getByRole('heading', { name: 'Transaction intelligence' }).waitFor()
await page.getByText('signer verification: not verified').waitFor()
await shot('s3-tx-overview')

await click(page.getByRole('tab', { name: /Messages & evidence/ }))
await page.getByText('Decoded messages').waitFor()
await shot('s3-tx-messages')

await click(page.getByRole('tab', { name: 'Source' }))
await page.waitForTimeout(1200)
await shot('s3-tx-source')

const viewBtn = page.getByRole('button', { name: 'View source' }).first()
if (await viewBtn.count()) {
  await click(viewBtn)
  await page.waitForTimeout(700)
  await shot('s3-tx-source-viewer')
  const closeBtn = page.getByRole('button', { name: /Close|Hide/i }).first()
  if (await closeBtn.count()) await closeBtn.click().catch(() => {})
}

// ---------- Scene 4: Local reconstruction ----------
await click(page.getByRole('tab', { name: 'Reconstruction' }))
await page.getByTestId('reconstruction-panel').waitFor()
await page.waitForTimeout(1000)
await shot('s4-recon-readiness')

const runBtn = page.getByRole('button', { name: 'Run local reproduction' })
await runBtn.scrollIntoViewIfNeeded()
await click(runBtn)
await page.waitForTimeout(1200)
await shot('s4-recon-running')
const traceLink = page.getByRole('link', { name: /Open trace in Phase 3 analysis tabs/ })
await traceLink.waitFor({ timeout: 90000 })
await page.waitForTimeout(1000)
const recordEl = page.getByTestId('reconstruction-record')
await recordEl.scrollIntoViewIfNeeded()
await page.waitForTimeout(500)
await shot('s4-recon-record')
await traceLink.scrollIntoViewIfNeeded()
await moveCursor(traceLink)
await shot('s4-recon-trace-link')
await click(traceLink)
await page.waitForURL(`**/trace/${TRACE}`)
await page.waitForTimeout(1600)
await shot('s4-trace-overview')

const execTab = page.getByRole('link', { name: 'Execution', exact: true })
if (await execTab.count()) {
  await click(execTab)
  await page.waitForTimeout(1200)
  await shot('s4-trace-execution')
}

// ---------- Scene 5: Comparison and analysis ----------
await page.goto(
  `${BASE}/transaction/${encodeURIComponent(HASH)}?network=mainnet&tab=comparison`,
  { waitUntil: 'networkidle' },
)
await installCursor()
await page.getByTestId('comparison-panel').waitFor()
await page.getByText('Historical evidence vs local reproduction').waitFor()
await page.waitForTimeout(1000)
await shot('s5-comparison')

for (const [tab, name] of [
  ['gas', 's5-trace-gas'],
  ['state', 's5-trace-state'],
  ['security', 's5-trace-security'],
  ['diagnosis', 's5-trace-diagnosis'],
]) {
  await page.goto(`${BASE}/trace/${TRACE}?tab=${tab}`, { waitUntil: 'networkidle' })
  await installCursor()
  await page.waitForTimeout(2200)
  await shot(name)
}

// Legacy demo trace for analysis content with metered gas.
await page.goto(`${BASE}/trace/demomain`, { waitUntil: 'networkidle' })
await installCursor()
await page.waitForTimeout(1200)
await shot('s5-legacy-trace')

// ---------- Scene 6: Architecture card (real URLs + real feature facts) ----------
await page.setContent(`<!doctype html><html><body style="margin:0;background:#0a0f1a;color:#e5edf7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;height:100vh;display:flex;flex-direction:column;justify-content:center;padding:0 90px;box-sizing:border-box">
  <div style="font-size:20px;letter-spacing:.25em;text-transform:uppercase;color:#38bdf8;font-weight:700">RealmLens architecture</div>
  <h1 style="font-size:54px;margin:18px 0 40px;line-height:1.1">GnoVM-native evidence, end to end</h1>
  <div style="display:flex;gap:22px;align-items:stretch">
    ${[
      ['Go engine', 'gnolens', ['Real GnoVM tracer', 'Local call-mode reconstruction', 'Gas · state · security analysis', 'Interactive debugger daemon']],
      ['Next.js app', 'src/', ['Transaction intelligence', 'Source provenance · SHA-256', 'Historical vs local comparison', 'Trace workspace · debugger UI']],
      ['Interfaces', 'API · MCP', ['REST API routes', '18 read-only MCP tools', 'CLI: gnolens run/analyze/diff', 'Realm registry on gno.land']],
    ]
      .map(
        ([title, sub, items]) => `<div style="flex:1;background:#111a2b;border:1px solid #24344f;border-radius:18px;padding:28px">
          <div style="font-size:28px;font-weight:700">${title}</div>
          <div style="font-family:ui-monospace,monospace;color:#7dd3fc;margin:6px 0 18px">${sub}</div>
          ${items.map((i) => `<div style="font-size:20px;color:#b9c8dc;margin:10px 0;display:flex;gap:10px"><span style="color:#38bdf8">▸</span>${i}</div>`).join('')}
        </div>`,
      )
      .join('')}
  </div>
  <div style="margin-top:44px;display:flex;gap:48px;font-size:22px;color:#b9c8dc">
    <span><b style="color:#e5edf7">GitHub</b> github.com/vi5hnuraj/RealmLens</span>
    <span><b style="color:#e5edf7">Live</b> realmlens.vercel.app</span>
  </div>
</body></html>`)
await page.waitForTimeout(500)
await shot('s6-architecture')

// Closing card
await page.setContent(`<!doctype html><html><body style="margin:0;background:radial-gradient(circle at 50% 35%,#13233d,#070b13 70%);color:#e5edf7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center">
  <div style="font-size:96px;font-weight:800;letter-spacing:-2px">RealmLens</div>
  <div style="font-size:34px;color:#7dd3fc;margin-top:14px">Understand every Gno transaction</div>
  <div style="margin-top:44px;font-size:22px;color:#b9c8dc">Open source · Mainnet &amp; Onyx testnet · 18 read-only MCP tools</div>
  <div style="margin-top:26px;font-size:22px;color:#e5edf7">github.com/vi5hnuraj/RealmLens &nbsp;·&nbsp; realmlens.vercel.app</div>
</body></html>`)
await page.waitForTimeout(500)
await shot('s6-closing')

// ---------- Title card for the opening ----------
await page.setContent(`<!doctype html><html><body style="margin:0;background:radial-gradient(circle at 50% 30%,#12253d,#060a12 72%);color:#e5edf7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center">
  <div style="font-size:20px;letter-spacing:.3em;text-transform:uppercase;color:#38bdf8;font-weight:700">Gno.land native execution debugging</div>
  <div style="font-size:104px;font-weight:800;letter-spacing:-2px;margin-top:18px">RealmLens</div>
  <div style="font-size:34px;color:#b9c8dc;margin-top:16px">Understand every Gno transaction</div>
</body></html>`)
await page.waitForTimeout(400)
await shot('s0-title')

// Thumbnail: home page with a bold title band.
await page.goto(`${BASE}/`, { waitUntil: 'networkidle' })
await installCursor()
await page.evaluate(() => {
  const band = document.createElement('div')
  band.style.cssText =
    'position:fixed;left:0;right:0;bottom:0;padding:38px 64px;background:linear-gradient(transparent,rgba(4,8,16,.96) 40%);z-index:999999;display:flex;justify-content:space-between;align-items:end;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif'
  band.innerHTML =
    '<div><div style="font-size:66px;font-weight:800;color:#fff;letter-spacing:-2px">RealmLens</div><div style="font-size:26px;color:#7dd3fc;margin-top:6px">Understand every Gno transaction</div></div><div style="font-size:20px;color:#cbd5e1;text-align:right">GnoVM execution debugging<br/>Transaction intelligence · Local reconstruction</div>'
  document.body.appendChild(band)
})
await page.waitForTimeout(400)
await page.screenshot({ path: path.join(OUT, 'thumbnail.png') })
console.log('shot thumbnail')

console.log('console errors:', consoleErrors.length ? consoleErrors : 'none')
await browser.close()
