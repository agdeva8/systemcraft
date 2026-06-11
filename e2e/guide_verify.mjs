// Verify the new Guide tab: lands active on session open, renders scenario
// writeup + hands-on commands. Run from repo root: node e2e/guide_verify.mjs
import { chromium } from 'playwright'

const BASE = process.env.UI_URL || 'http://localhost:5174'

const browser = await chromium.launch()
const page = await browser.newPage()
const fail = (msg) => { console.error('FAIL:', msg); process.exitCode = 1 }

try {
  await page.goto(BASE, { waitUntil: 'networkidle' })

  // Launch a concept (first card) — cache-aside / url_shortener
  await page.getByText('Cache-Aside', { exact: false }).first().click()
  console.log('clicked concept card')

  // Concept boot interstitial → Launch Scenario
  await page.getByText('Launch Scenario', { exact: false }).click({ timeout: 20000 })
  console.log('clicked Launch Scenario')

  // Wait for session workspace (Guide tab present)
  await page.waitForSelector('text=Start here', { timeout: 30000 })
  console.log('Guide tab rendered')

  // Guide should be the ACTIVE landing tab → its content visible without clicking
  await page.waitForSelector('text=Your goal:', { timeout: 15000 })
  const about = await page.textContent('body')
  if (!about.includes('bit.ly clone')) fail('scenario about text missing')
  if (!about.includes('Hands-on')) fail('hands-on section missing')
  if (!about.includes('Journey')) fail('journey section missing')
  console.log('Guide content visible as landing tab')

  // Copy buttons present
  const cmds = await page.locator('code').count()
  console.log('command blocks:', cmds)
  if (cmds < 3) fail('expected >=3 command blocks')

  // Journey chips show current state highlighted
  const chips = await page.getByText('Baseline — no cache').count()
  if (chips < 1) fail('journey chip for current state missing')

  await page.screenshot({ path: '/tmp/guide_panel.png', fullPage: false })
  console.log('screenshot /tmp/guide_panel.png')
  console.log(process.exitCode ? 'RESULT: FAIL' : 'RESULT: PASS')
} catch (e) {
  console.error('ERROR:', e.message)
  await page.screenshot({ path: '/tmp/guide_fail.png' }).catch(() => {})
  process.exitCode = 1
} finally {
  await browser.close()
}
